"""Measure current S3 object volume under an explicit archive prefix."""

import argparse
import json
import os

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError


def observe(client, bucket, prefix, small_bytes, max_pages):
    if not prefix or prefix.startswith("/") or not prefix.endswith("/"):
        raise ValueError("invalid_prefix")
    if not 1 <= max_pages <= 100 or small_bytes < 1:
        raise ValueError("invalid_limits")
    request = {"Bucket": bucket, "Prefix": prefix, "MaxKeys": 1000}
    objects = size = small = 0
    for _ in range(max_pages):
        page = client.list_objects_v2(**request)
        for entry in page.get("Contents", []):
            objects += 1
            size += entry["Size"]
            small += entry["Size"] < small_bytes
        if not page["IsTruncated"]:
            break
        token = page["NextContinuationToken"]
        if not token or token == request.get("ContinuationToken"):
            raise ValueError("invalid_continuation")
        request["ContinuationToken"] = token
    return {"objects": objects, "bytes": size, "small_objects": small,
            "small_object_bytes_exclusive": small_bytes, "complete": not page["IsTruncated"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--prefix", required=True)
    parser.add_argument("--small-bytes", required=True, type=int)
    parser.add_argument("--max-pages", type=int, default=10)
    parser.add_argument("--max-small-objects", type=int)
    args = parser.parse_args()
    try:
        if args.max_small_objects is not None and args.max_small_objects < 0:
            raise ValueError("invalid_threshold")
        client = boto3.client("s3", endpoint_url=os.environ.get("C277_S3_ENDPOINT"),
                              config=Config(connect_timeout=3, read_timeout=5,
                                            retries={"total_max_attempts": 1}))
        metrics = observe(client, args.bucket, args.prefix, args.small_bytes, args.max_pages)
        alerts = [] if metrics["complete"] else ["inventory_incomplete"]
        if args.max_small_objects is not None and metrics["small_objects"] > args.max_small_objects:
            alerts.append("small_object_count_above_limit")
        print(json.dumps({"status": "attention" if alerts else "observed", "metrics": metrics, "alerts": alerts}))
        return 2 if alerts else 0
    except (BotoCoreError, ClientError, KeyError, ValueError):
        print(json.dumps({"status": "unavailable", "code": "s3_inventory_failed"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
