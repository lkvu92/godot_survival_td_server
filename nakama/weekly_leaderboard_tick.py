"""Run every minute from the server scheduler; uses existing runtime HTTP-key auth."""
import os
import sys
import argparse
import signal
import threading
from seed_all import SeedError, invoke_rpc
from redis_leader import WorkerLeader, LeaseError


def tick():
    if not os.environ.get("NAKAMA_HTTP_KEY") or not os.environ.get("NAKAMA_URL"):
        raise SeedError("Set NAKAMA_URL and NAKAMA_HTTP_KEY for the scheduler")
    result = invoke_rpc("weekly_leaderboard_tick", {})
    if result.get("success") is not True:
        raise SeedError("Weekly leaderboard tick rejected")
    print("[OK] Weekly leaderboard finalization/recovery complete")


def main():
    """Keep the existing one-shot interface, protected in production as well."""
    try:
        with WorkerLeader.from_env("weekly-leaderboard") as leader:
            if not leader.allowed():
                raise SeedError("Weekly scheduler skipped: another leader owns the lease")
            tick()
    except (ValueError, LeaseError) as error:
        raise SeedError(str(error)) from None


def daemon():
    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    try:
        with WorkerLeader.from_env("weekly-leaderboard") as leader:
            while not stop.is_set():
                try:
                    if leader.allowed():
                        tick()
                except (SeedError, LeaseError) as error:
                    print(str(error), file=sys.stderr, flush=True)
                stop.wait(30)
    except ValueError as error:
        raise SeedError(str(error)) from None


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--daemon", action="store_true")
        parser.add_argument("--once", action="store_true")
        args = parser.parse_args()
        if args.daemon and args.once:
            parser.error("Choose --daemon or --once")
        daemon() if args.daemon else main()
    except SeedError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
