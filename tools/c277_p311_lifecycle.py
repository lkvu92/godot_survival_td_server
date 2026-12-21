"""Disposable S3 marker exercise. Never submit a lifecycle configuration."""
import json
from c277_p310_lifecycle import exercise, live, OUT
from c277_p36_lifecycle import propose


if __name__ == "__main__":
    with live.store() as (client, _):
        data = exercise(client)
        policy = propose(
            {"Rules": [data["rule"]]}, "ttl/postgres", expired_markers=True
        )
        assert propose(policy, "ttl/postgres", expired_markers=True) == policy
        assert policy["Rules"][0]["Expiration"] == {"ExpiredObjectDeleteMarker": True}
        bucket = live.BUCKET
        key = "ttl/postgres/archive/expired-wal"
        current = "ttl/postgres/archive/retained-wal"
        client.put_object(Bucket=bucket, Key=current, Body=b"required")
        version = client.put_object(Bucket=bucket, Key=key, Body=b"expired")[
            "VersionId"
        ]
        client.delete_object(Bucket=bucket, Key=key)

        def inventory():
            items = client.list_object_versions(Bucket=bucket, Prefix=key)
            return items.get("Versions", []), items.get("DeleteMarkers", [])

        versions, markers = inventory()
        assert len(versions) == len(markers) == 1
        client.delete_object(Bucket=bucket, Key=key, VersionId=version)
        versions, markers = inventory()
        if not versions and len(markers) == 1 and markers[0]["IsLatest"]:
            client.delete_object(
                Bucket=bucket, Key=key, VersionId=markers[0]["VersionId"]
            )
        assert inventory() == ([], [])
        assert (
            client.get_object(Bucket=bucket, Key=current)["Body"].read() == b"required"
        )
        data.update(
            policy=policy, expired_marker_removed=True, retained_wal_verified=True
        )
        OUT.with_name("C277_P311_LIFECYCLE.json").write_text(json.dumps(data, indent=2))
        print("PASS lifecycle")
