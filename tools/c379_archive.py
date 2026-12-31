"""C379 encrypted evidence export. Run outside Nakama with a dedicated DB role and archive volume."""
import argparse
import hashlib
import json
import os
import tempfile
import uuid
from pathlib import Path

from cryptography.fernet import Fernet


def validate(blob, stream, revision):
    obj = json.loads(blob)
    if (obj.get("format"), obj.get("stream"), obj.get("revision")) != (1, str(stream), revision):
        raise ValueError("Archive identity mismatch")
    if not obj["snapshots"] or any(not s["seal"] for s in obj["snapshots"]):
        raise ValueError("Missing sealed snapshots")
    ids = [e["seq"] for e in obj["events"] or []]
    if ids != [h["seq"] for h in obj["chain"] or []] or ids != [o["event_id"] for o in obj["outbox"] or []]:
        raise ValueError("Incomplete audit")
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate event")
    return hashlib.sha256(blob).hexdigest()


def recover(path, key, stream, revision, expected_digest):
    """Return authenticated bytes in memory only. Never issue a gameplay mutation."""
    raw = Fernet(key).decrypt(path.read_bytes())
    if validate(raw, stream, revision) != expected_digest:
        raise ValueError("Archive digest mismatch")
    return raw


def export(root, key, stream, revision, payload):
    stream = uuid.UUID(str(stream))
    digest = validate(payload, stream, revision)
    target = root / f"{stream}.{revision}.c379"
    if not target.exists():
        # Atomic no-replace publication. Retry after a crash must verify the same object.
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as handle:
            stage = Path(handle.name)
            try:
                handle.write(Fernet(key).encrypt(payload))
                handle.flush()
                os.fsync(handle.fileno())
            except BaseException:
                handle.close()
                stage.unlink(missing_ok=True)
                raise
        try:
            try:
                os.link(stage, target)
            except FileExistsError:
                pass
        finally:
            stage.unlink(missing_ok=True)
    if os.name == "posix":
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    recover(target, key, stream, revision, digest)
    return target, digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--verify", nargs=3, metavar=("STREAM", "REVISION", "SHA256"))
    args = parser.parse_args()
    root = args.directory.resolve(strict=True)
    key = os.environ["C379_ARCHIVE_KEY"].encode("ascii")
    if args.verify:
        stream, revision, digest = args.verify
        stream, revision = uuid.UUID(stream), int(revision)
        recover(root / f"{stream}.{revision}.c379", key, stream, revision, digest)
        print("Verified", stream, revision)
        return
    import psycopg
    with psycopg.connect(os.environ["C379_ARCHIVE_DSN"], autocommit=True) as db:
        for stream, revision in db.execute("SELECT * FROM c379.pending_exports()").fetchall():
            row = db.execute("SELECT c379.archive_document(%s,%s)", (stream, revision)).fetchone()
            _, digest = export(root, key, stream, revision, row[0].encode("utf8"))
            db.execute("SELECT c379.acknowledge_export(%s,%s,%s)", (stream, revision, digest))
            print("Verified", stream, revision, digest)


if __name__ == "__main__":
    main()
