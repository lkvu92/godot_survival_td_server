"""Generate an offline S3 lifecycle proposal for the dedicated pgBackRest prefix."""
import argparse
import json
import re


def propose(existing, prefix, days=7, *, expired_markers=False):
    root = prefix.strip("/")
    if not re.fullmatch(r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)+", root) or root.split("/")[0] == "logs":
        raise ValueError("dedicated repository prefix required")
    if not 7 <= days <= 14:
        raise ValueError("version retention must be 7..14 days")
    rules = existing.get("Rules", [])
    if not isinstance(rules, list) or len(rules) >= 1000:
        raise ValueError("invalid rule list")
    target = root + "/"
    proposal = {
        "ID": "C277-pgbackrest-versions",
        "Status": "Enabled",
        "Filter": {"Prefix": target},
        "NoncurrentVersionExpiration": {"NoncurrentDays": days},
        "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 7},
    }
    if expired_markers:
        proposal["Expiration"] = {"ExpiredObjectDeleteMarker": True}
    for rule in rules:
        if rule.get("ID") == proposal["ID"]:
            if expired_markers and rule == {k:v for k,v in proposal.items() if k!="Expiration"}:
                continue
            if rule != proposal:
                raise ValueError("rule ID collision")
            continue
        filt = rule.get("Filter", {})
        prior = filt.get("Prefix", filt.get("And", {}).get("Prefix", rule.get("Prefix", "")))
        if rule["Status"] == "Enabled" and (prior.startswith(target) or target.startswith(prior)):
            raise ValueError("overlapping lifecycle policy requires review")
    if proposal in rules:
        return existing
    return {**existing, "Rules": [r for r in rules if r.get("ID")!=proposal["ID"]] + [proposal]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("existing", type=argparse.FileType("r", encoding="utf-8-sig"))
    parser.add_argument("--prefix", required=True)
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--expired-markers", action="store_true")
    args = parser.parse_args()
    print(json.dumps(propose(json.load(args.existing), args.prefix, args.days, expired_markers=args.expired_markers), indent=2))
