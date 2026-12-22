"""P3.13 scenario sensitivity. Retain two chains and seven days of old versions."""
import json
from statistics import median
from c277_p310_capacity import ROOT, read, simulate, summarize
from c277_p36_lifecycle import propose


def project():
    data = read("P313_PAIRS")["A"]["result"]
    rows = data["rows"]
    if ([r["age"] for r in rows] != [30,90,180,365] or not data["dr"]["verified"]
            or data["restore_label"] != rows[-1]["incr"]["label"] or data["archiver"][1]):
        raise RuntimeError("incomplete backup or PITR evidence")
    old, base = read("P311_CAPACITY"), read("P310_CAPACITY")
    costs = [r["incr_repo_growth_ex_wal"]/r["full"]["bytes"] for r in rows]
    metadata = median(r["incr"]["metadata"]-r["base"]["metadata"] for r in rows)
    profiles = {"weekly_reference":old["profiles"]["block_planning"]["incr"],
                "prior_metadata":old["profiles"]["metadata_stress"]["incr"],
                "fixed_metadata":median(r["ratio"] for r in rows),
                "paired_median":median(costs), "paired_high":max(costs)}
    output = []
    for peak in (200,500,1000):
        for eligible in (0,0.5,1):
            for interval in (7,8,10,14):
                for name,ratio in profiles.items():
                    ratios = dict(full=0.5, wal=0.35, version_window=8,
                                  incr=ratio,full_interval=interval)
                    if name=="fixed_metadata":
                        ratios.update(full_metadata_bytes=metadata,incr_metadata_bytes=metadata)
                    path = simulate(base["rates"]["mixed"],peak,2,eligible,0,ratios,
                                    base["wal_per_attribution_pair"],key_bytes=old["key_bytes"])
                    summary = summarize(path)
                    summary["months"] = [summary["months"][i] for i in (0,11,23)]
                    if interval==7 and name=="weekly_reference":
                        ref=next(r for r in old["rows"] if r["mode"]=="mixed" and r["profile"]=="block_planning"
                                 and r["eligible"]==eligible and r["peak"]==peak and not r["down"])
                        if ref["months"]!=summary["months"]:
                            raise RuntimeError("weekly reference drift")
                    output.append(dict(peak=peak,eligible=eligible,interval=interval,profile=name,**summary))
    return dict(profiles=profiles,metadata_bytes_per_backup=metadata,rows=output,
                proposed_lifecycle=propose({"Rules":[]},"ttl/postgres",7,expired_markers=True))


if __name__=="__main__":
    result=project()
    (ROOT/"C277_P313_CAPACITY.json").write_text(json.dumps(result,indent=2))
    print(result["profiles"])
    for r in result["rows"]:
        if r["eligible"]==0.5 and r["profile"]=="fixed_metadata":
            print(r["peak"],r["profile"],r["interval"],r["ssd_exceed"],r["s3_exceed"],
                  [(round(m["ssd"],1),round(m["peak_s3"],1)) for m in r["months"]])
