"""Isolated 500 WS trials with identical maintenance and separate databases."""
import argparse
import hashlib
from pathlib import Path

from c277_p393 import GUARD, gc_sample
from c277_p394_cpu import configure, live, BUNDLE


def run(
    db,
    cid,
    seed,
    s3,
    sid,
    output,
    actors,
    dedicated,
    setup=configure,
    bounded=False,
    generator_threads=None,
    pooled=False,
    nakama_image=None,
    capture_vm_wait=False,
    js_vm_count=4,
):
    result = live.execute(
        db,
        cid,
        seed,
        s3,
        sid,
        rounds=6,
        interval=12,
        configure=lambda path: setup(db, path),
        gc_sample=gc_sample,
        pending_path=output.with_suffix(".pending.json"),
        keep_pending=True,
        recover_transport=True,
        cpu_limit=2,
        backup_guard=GUARD.read_text(encoding="utf8"),
        dedicated=dedicated,
        generator_threads=generator_threads,
        pooled=pooled,
        memory_limit="2600m" if bounded else ("4g" if dedicated else None),
        go_memory="1800MiB" if bounded else None,
        fixed_actors=actors,
        tiers=(500,),
        nakama_image=nakama_image,
        capture_vm_wait=capture_vm_wait,
        js_vm_count=js_vm_count,
    )
    result["bundle_sha256"] = hashlib.sha256(BUNDLE.read_bytes()).hexdigest()
    return result


def mock_seed():
    # All synthetic accounts use one loopback IP. Scope only to mock OTP in the disposable seed.
    return (
        live.catalog()
        + b"""
UPDATE public.remote_config_releases
SET snapshot = jsonb_set(snapshot, '{system,compliance_policy,otp_rate_ip_max}', '100'::jsonb)
WHERE snapshot #>> '{system,compliance_policy,provider}' = 'mock';
"""
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--actors", type=int, nargs="+", choices=(30, 50, 100), default=[50, 100]
    )
    parser.add_argument("--directory", type=Path, default=live.REPORT.parent)
    parser.add_argument("--dedicated", action="store_true")
    parser.add_argument("--bounded", action="store_true")
    parser.add_argument("--generator-threads", type=int, default=None)
    parser.add_argument("--pooled", action="store_true")
    parser.add_argument('--raw', action='store_true', help='Use uninstrumented runtime bundle')
    args = parser.parse_args()
    live.bench.EXTENDED = True
    seed = mock_seed()
    for actors in args.actors:
        suffix = (
            ("_dedicated" if args.dedicated else "")
            + ("_bounded" if args.bounded else "")
            + (
                "_threads" + str(args.generator_threads)
                if args.generator_threads
                else ""
            )
        )
        if args.raw:
            suffix += "_raw"
        if args.pooled:
            suffix += "_pooled"
        output = args.directory / f"C277_P395_{actors}{suffix}.json"
        if output.exists() or output.with_suffix(".pending.json").exists():
            raise FileExistsError(output)
        print("Starting", actors, flush=True)
        with live.store() as (s3, sid):
            live.main(
                lambda db, cid: run(
                    db,
                    cid,
                    seed,
                    s3,
                    sid,
                    output,
                    actors,
                    args.dedicated,
                    setup=lambda db, path: configure(db, path, raw=args.raw),
                    bounded=args.bounded,
                    generator_threads=args.generator_threads,
                    pooled=args.pooled,
                ),
                output,
                f"P395: {actors} Legend accounts, 6 x 12s, 500 WS, 2 CPUs per Nakama, dedicated={args.dedicated}, pooled={args.pooled}, raw={args.raw}, bounded={args.bounded}",
                postgres_args=live.ARGS,
                labels=("A",),
            )
            # Only remove the recovery checkpoint once main has persisted the report.
            output.with_suffix(".pending.json").unlink(missing_ok=True)
