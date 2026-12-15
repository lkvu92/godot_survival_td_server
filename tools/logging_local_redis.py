"""Resolve the local C277 stream connection without borrowing named scheduler secrets."""
import os
from urllib.parse import quote


def stream_url(worker):
    host, _, port = worker['REDIS_ADDR'].rpartition(':')
    if (host not in ('host.docker.internal', '127.0.0.1', 'localhost')
            or not port.isascii() or not port.isdecimal() or not 0 < int(port) <= 65535):
        raise RuntimeError('C277_LOCAL_REDIS_ENDPOINT_REQUIRED')
    user = os.environ.get('C277_LOCAL_STREAM_USERNAME', '')
    password = os.environ.get('C277_LOCAL_STREAM_PASSWORD')
    named = worker.get('WORKER_REDIS_USERNAME')
    if password is None and not user and not named:
        password = worker['REDIS_PASSWORD']
    if not password or (named and (user == named or password == worker['REDIS_PASSWORD'])):
        raise RuntimeError('C277_SEPARATE_STREAM_CREDENTIALS_REQUIRED')
    return f"redis://{quote(user, safe='')}:{quote(password, safe='')}@127.0.0.1:{port}/15"
