"""Select the socket key for the shared local cluster before redeploying it."""
import argparse
import re
import secrets
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("profile", choices=["develop", "test", "sandbox"])
profile = parser.parse_args().profile
root = Path(__file__).resolve().parents[1]
nakama = root / "nakama"
client = root.parent / "client/tools/nakama.debug.cfg"
nodes = [nakama / (".env." + node + ".develop") for node in ("sv1", "sv2")]
field = re.compile(rb"(?m)^NAKAMA_SERVER_KEY=([^\r\n]+)")
updates = {}
keys = {}
for env in ("develop", "test", "sandbox"):
    path = nakama / (".env.local" if env == "develop" else ".env.local." + env + ".socket")
    if not path.exists() and env != "develop":
        updates[path] = b"NAKAMA_SERVER_KEY=" + secrets.token_hex(32).encode() + b"\n"
    data = updates[path] if path in updates else path.read_bytes()
    value, = field.findall(data)
    if not re.fullmatch(rb"[a-zA-Z0-9_-]{32,128}", value):
        raise SystemExit("Invalid socket key in " + path.name)
    keys[env] = value
prod, = field.findall((nakama / ".env").read_bytes())
if len(set([prod, *keys.values()])) != 4:
    raise SystemExit("Socket keys must be distinct")
for node in nodes:
    data = node.read_bytes()
    if not re.search(rb"(?m)^APP_ENVIRONMENT=develop\r?$", data) or len(field.findall(data)) != 1:
        raise SystemExit("Expected a develop node")
    updates[node] = field.sub(b"NAKAMA_SERVER_KEY=" + keys[profile], data)
data = (client if client.exists() else client.with_suffix(".example")).read_bytes()
keys["production"] = prod
for env, value in keys.items():
    name = env + "_server_key"
    data, count = re.subn(rb"(?m)^" + name.encode() + rb"=[^\r\n]*", name.encode() + b'="' + value + b'"', data)
    if count != 1:
        raise SystemExit("Missing or duplicate client setting " + name)
updates[client] = data
for path, data in updates.items():
    path.write_bytes(data)
print("Selected", profile, "for the next cluster deployment only. Select the client mode in project.godot")
