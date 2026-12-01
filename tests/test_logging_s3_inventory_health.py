"""Verify S3 inventory aggregation and bounded pagination."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))


def main():
    from moto import mock_aws

    with mock_aws():
        verify_inventory()


def verify_inventory():
    import boto3
    from botocore.stub import Stubber
    from logging_s3_inventory_health import observe

    client = boto3.client("s3", region_name="us-east-1")
    bucket = "inventory-fixture"
    prefix = "logs/match/"
    client.create_bucket(Bucket=bucket)
    for key, body in ((prefix + "small", b"12"), (prefix + "boundary", b"123"),
                      ("logs/match-other/excluded", b"1234")):
        client.put_object(Bucket=bucket, Key=key, Body=body)
    expected = {"objects": 2, "bytes": 5, "small_objects": 1,
                "small_object_bytes_exclusive": 3, "complete": True}
    assert observe(client, bucket, prefix, 3, 2) == expected

    first = {"IsTruncated": True, "NextContinuationToken": "next", "Contents": [{"Size": 2}]}
    second = {"IsTruncated": False, "Contents": [{"Size": 3}]}
    request = {"Bucket": bucket, "Prefix": prefix, "MaxKeys": 1000}
    with Stubber(client) as stub:
        stub.add_response("list_objects_v2", first, request)
        assert observe(client, bucket, prefix, 3, 1) == {
            **expected, "objects": 1, "bytes": 2, "complete": False,
        }
    with Stubber(client) as stub:
        stub.add_response("list_objects_v2", first, request)
        stub.add_response("list_objects_v2", second, {**request, "ContinuationToken": "next"})
        assert observe(client, bucket, prefix, 3, 2) == expected
    print("PASS S3 inventory prefix isolation, threshold boundary and bounded pagination")


if __name__ == "__main__":
    main()
