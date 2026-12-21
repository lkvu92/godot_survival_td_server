"""P3.9.2 long mixed load. Only use the disposable PostgreSQL and Nakama probe."""
from pathlib import Path
import hashlib
import re
import subprocess
import c277_p37_live as live
from c277_p385 import trace, ROOT, PACK, ROADMAP

COMMAND = ROOT / "migrations/371_start_command_returning.sql"
CARDS = ROOT / "deployment/log-worker/p385-prewarm-cards.sql"
BUNDLE = ROOT / "nakama/data/build/index.js"
REPORT = live.REPORT.with_name("C277_P392_LIVE.json")


def gc_sample(peers):
    result = []
    for peer in peers:
        logs = subprocess.check_output(["docker","logs",peer], stderr=subprocess.STDOUT)
        groups = re.findall(rb"(?m)^gc (\d+) @[^:]+: ([0-9.e+-]+?)\+[0-9.e+-]+?\+([0-9.e-]+) ms clock",logs)
        if not groups:
            raise RuntimeError("GC trace unavailable")
        result.append((int(groups[-1][0]),sum(float(a)+float(b) for _,a,b in groups)))
    return result


def run(db,cid,seed,s3,sid,recover_transport=False):
    digest=hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    def configure(path):
        for file in (PACK,COMMAND,ROADMAP,CARDS):
            db.execute(file.read_text(encoding="utf8"))
        trace(path,BUNDLE)
    r = live.execute(db,cid,seed,s3,sid,rounds=18,interval=12,configure=configure,
                     gc_sample=gc_sample,recover_transport=recover_transport,pending_path=REPORT.with_suffix(".pending.json"))
    r["bundle_sha256"]=digest
    return r


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--retry-transport",action="store_true")
    parser.add_argument("--output",type=Path,help="New JSON report path")
    args=parser.parse_args()
    if args.retry_transport:
        REPORT=REPORT.with_name("C277_P392_RETRY.json")
    if args.output:
        REPORT=args.output
    if REPORT.exists() or REPORT.with_suffix(".pending.json").exists():
        raise FileExistsError(REPORT)
    live.bench.EXTENDED=True
    seed=live.catalog()
    with live.store() as (s3,sid):
        live.main(lambda db,cid:run(db,cid,seed,s3,sid,args.retry_transport),REPORT,
            "P392: 18 x 12s per tier, PG, NK, NK, SeaweedFS. pgBackRest local encrypted repo.",
            postgres_args=live.ARGS, labels=("A",))
