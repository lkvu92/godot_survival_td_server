"""C274 bounded Redis leases for schedulers, not exactly-once execution.

Every Redis operation uses a fresh, timeout-bounded connection. Never print
socket/auth exceptions: they may contain endpoint or credential information.
An independent heartbeat renews while a synchronous HTTP tick is in flight.
The receiving RPC must still provide idempotency/DB leases after lease loss.
"""
import os
import secrets
import socket
import threading
import time


RENEW_SCRIPT = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end"
RELEASE_SCRIPT = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end"


class LeaseError(RuntimeError):
    pass


class RedisClient:
    def __init__(self, address, password="", timeout=2):
        try:
            if address.startswith("["):
                host, port = address[1:].split("]:", 1)
            else:
                host, port = address.rsplit(":", 1)
            self.host, self.port = host.strip(), int(port)
            if not self.host or not 0 < self.port < 65536:
                raise ValueError()
        except (ValueError, AttributeError):
            raise ValueError("Invalid REDIS_ADDR; use host:port") from None
        self.password = password
        self.timeout = timeout

    @staticmethod
    def _encode(parts):
        values = [str(part).encode("utf-8") for part in parts]
        return b"*%d\r\n" % len(values) + b"".join(
            b"$%d\r\n" % len(value) + value + b"\r\n" for value in values
        )

    @staticmethod
    def _read(stream):
        line = stream.readline(4097)
        if not line.endswith(b"\r\n") or len(line) > 4096:
            raise LeaseError("Invalid Redis lease response")
        kind, value = line[:1], line[1:-2]
        if kind == b"+":
            return value.decode("utf-8")
        if kind == b":":
            return int(value)
        if kind == b"$":
            length = int(value)
            if length == -1:
                return None
            if length < 0 or length > 1048576:
                raise LeaseError("Invalid Redis lease response")
            body = stream.read(length + 2)
            if len(body) != length + 2 or body[-2:] != b"\r\n":
                raise LeaseError("Invalid Redis lease response")
            return body[:-2].decode("utf-8")
        raise LeaseError("Redis lease command rejected")

    def command(self, *parts):
        try:
            with socket.create_connection((self.host, self.port), self.timeout) as connection:
                connection.settimeout(self.timeout)
                with connection.makefile("rb") as stream:
                    if self.password:
                        connection.sendall(self._encode(("AUTH", self.password)))
                        if self._read(stream) != "OK":
                            raise LeaseError("Redis lease authentication failed")
                    connection.sendall(self._encode(parts))
                    return self._read(stream)
        except (OSError, ValueError, UnicodeError, LeaseError):
            raise LeaseError("Redis coordination unavailable") from None


class WorkerLeader:
    """A per-process, per-job renewable lease with conservative local expiry.

    A missing Redis address is permitted only outside APP_ENVIRONMENT=production.
    Local development without Redis is deliberately a no-op for legacy tooling.
    """
    def __init__(self, client, key, node_id, ttl_sec=60, renew_sec=15, clock=time.monotonic):
        if ttl_sec <= 0 or not 0 < renew_sec < ttl_sec / 2:
            raise ValueError("Invalid worker lease timing")
        self.client, self.key, self.node_id = client, key, node_id
        self.ttl_ms, self.renew_sec = int(ttl_sec * 1000), renew_sec
        self.clock = clock
        self._token = None
        self._deadline = 0
        self._mutex = threading.Lock()
        self._stop = threading.Event()
        self._thread = None

    @classmethod
    def from_env(cls, job):
        address = os.environ.get("REDIS_ADDR", "").strip()
        production = os.environ.get("APP_ENVIRONMENT", "").strip().lower() == "production"
        if not address:
            if production:
                raise ValueError("Production scheduler requires Redis coordination")
            return cls(None, "", "local")
        node_id = os.environ.get("NODE_ID", "").strip()
        if not node_id:
            raise ValueError("Scheduler Redis coordination requires NODE_ID")
        key = os.environ.get("WORKER_LOCK_KEY", "lock:worker:" + job).strip()
        if not key or any(char in key for char in "\r\n"):
            raise ValueError("Invalid worker lock key")
        if production and not os.environ.get("REDIS_PASSWORD"):
            raise ValueError("Production scheduler requires REDIS_PASSWORD")
        return cls(RedisClient(address, os.environ.get("REDIS_PASSWORD", "")), key, node_id)

    def __enter__(self):
        if self.client is not None:
            self._thread = threading.Thread(target=self._heartbeat, name="worker-lease", daemon=True)
            self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=10)
        with self._mutex:
            token, self._token = self._token, None
            if token:
                try:
                    self.client.command("EVAL", RELEASE_SCRIPT, 1, self.key, token)
                except LeaseError:
                    pass  # Expiry releases it; never delete an unowned lock.

    def allowed(self):
        if self.client is None:
            return True
        with self._mutex:
            if self._stop.is_set():
                return False
            now = self.clock()
            if self._token and now < self._deadline:
                return True
            self._token = None
            token = self.node_id + ":" + secrets.token_hex(24)
            try:
                acquired = self.client.command("SET", self.key, token, "NX", "PX", self.ttl_ms)
                if acquired != "OK" or self.clock() >= now + self.ttl_ms / 1000:
                    return False
            except LeaseError:
                raise LeaseError("Scheduler skipped: Redis coordination unavailable") from None
            self._token, self._deadline = token, now + self.ttl_ms / 1000
            return True

    def renew(self):
        if self.client is None:
            return True
        with self._mutex:
            now = self.clock()
            if not self._token or now >= self._deadline:
                self._token = None
                return False
            try:
                renewed = self.client.command("EVAL", RENEW_SCRIPT, 1, self.key, self._token, self.ttl_ms)
            except LeaseError:
                renewed = 0
            if renewed != 1 or self.clock() >= now + self.ttl_ms / 1000:
                self._token = None
                return False
            self._deadline = now + self.ttl_ms / 1000
            return True

    def _heartbeat(self):
        while not self._stop.wait(self.renew_sec):
            self.renew()
