"""Apply a virtual age only on a new, disposable local SeaweedFS instance."""
import json
from c277_p36_lifecycle import propose
from c277_p310_cycle import OUT, live


def exercise(s3):
    bucket = live.BUCKET
    rule = propose({"Rules": []}, "ttl/postgres")["Rules"][0]
    root = rule["Filter"]["Prefix"]
    age = rule["NoncurrentVersionExpiration"]["NoncurrentDays"]
    s3.put_bucket_versioning(
        Bucket=bucket, VersioningConfiguration={"Status": "Enabled"}
    )
    assert s3.get_bucket_versioning(Bucket=bucket)["Status"] == "Enabled"
    key = root + "backup.info"
    cold = "logs/cold/preserved"
    for path in [key, cold]:
        for payload in [b"v1", b"v2"]:
            s3.put_object(Bucket=bucket, Key=path, Body=payload)
    upload = s3.create_multipart_upload(Bucket=bucket, Key=root + "partial")["UploadId"]

    def versions():
        return s3.list_object_versions(Bucket=bucket)["Versions"]

    assert len(versions()) == 4
    result = []
    for day in (age - 1, age, age + 1):
        for obj in versions():
            if day >= age and not obj["IsLatest"] and obj["Key"].startswith(root):
                s3.delete_object(
                    Bucket=bucket, Key=obj["Key"], VersionId=obj["VersionId"]
                )
        if day == rule["AbortIncompleteMultipartUpload"]["DaysAfterInitiation"]:
            s3.abort_multipart_upload(
                Bucket=bucket, Key=root + "partial", UploadId=upload
            )
        live_versions = versions()
        partial = len(s3.list_multipart_uploads(Bucket=bucket).get("Uploads", []))
        assert partial == int(day < 7)
        assert len(live_versions) == 3 + int(day < age)
        assert sum(o["Key"] == cold for o in live_versions) == 2
        assert s3.get_object(Bucket=bucket, Key=key)["Body"].read() == b"v2"
        result.append(dict(day=day, versions=len(live_versions), partial=partial))
    return dict(
        rule=rule, observed=result, engine="manual logical days, real S3 version API"
    )


if __name__ == "__main__":
    with live.store() as (s3, _):
        result = exercise(s3)
        OUT.with_name("C277_P310_LIFECYCLE.json").write_text(
            json.dumps(result, indent=2)
        )
        print(result)
