"""Add disposable VM acquisition timing to the exact Nakama v3.24.2 source.

Usage: python tools/c277_p3121_patch_nakama.py <unpacked-nakama-source>
The patched binary is for isolated diagnostics only and is not a deployment artifact.
"""
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
mod = (root / "go.mod").read_text(encoding="utf8")
if "module github.com/heroiclabs/nakama/v3" not in mod or "go 1.23.2" not in mod:
    raise SystemExit("Expected Nakama v3.24.2 source")
path = root / "server/runtime_javascript.go"
source = path.read_text(encoding="utf8")
anchor = """func (rp *RuntimeProviderJS) Rpc(ctx context.Context, id string, headers, queryParams map[string][]string, userID, username string, vars map[string]string, expiry int64, sessionID, clientIP, clientPort, lang, payload string) (string, error, codes.Code) {
\tr, err := rp.Get(ctx)
"""
replacement = anchor.replace("\tr, err := rp.Get(ctx)\n", """\tvmWaitStart := time.Now()
\tr, err := rp.Get(ctx)
\tif id == "start_stage" || id == "award_stage_progression" {
\t\trp.logger.Info("C277_VM_WAIT", zap.String("rpc", id), zap.Int64("wait_ns", time.Since(vmWaitStart).Nanoseconds()))
\t}
""")
if source.count(anchor) != 1:
    raise SystemExit("Nakama RPC VM acquisition anchor missing or already patched")
path.write_text(source.replace(anchor, replacement), encoding="utf8")
print("Patched", path)
