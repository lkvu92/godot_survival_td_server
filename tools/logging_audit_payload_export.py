"""Export committed C277 audit payloads with byte-for-byte readback."""
import argparse
import json
import os

import boto3
import psycopg
from botocore.config import Config

from logging_export_worker import ExportError, ObjectStore, sha


def export_pending(conn, store, limit):
    rows = conn.execute("SELECT * FROM log_economy.pending_audit_payloads(%s)", (limit,)).fetchall()
    for operation, payload, expected in rows:
        data = payload.encode("utf-8")
        if not data or len(data)>16384 or sha(data)!=expected:
            raise ExportError("audit_payload_hash")
        key = f"audit-payloads/{expected}.json"
        store.put(key,data)
        if store.get(key,16384)!=data:
            raise ExportError("audit_object_readback")
        confirmed = conn.execute("SELECT log_economy.confirm_audit_payload(%s,%s,%s,%s)",
                                 (operation,expected,store.bucket,key)).fetchone()[0]
        if not confirmed:
            raise ExportError("audit_confirmation_conflict")
    return {"status": "verified" if rows else "idle", "confirmed": len(rows)}


def read_verified(conn,store,operation):
    reference = conn.execute("SELECT * FROM log_economy.verified_audit_reference(%s)",
                             (operation,)).fetchone()
    if reference is None:
        raise ExportError("audit_reference_unavailable")
    bucket,key,expected,verified_at = reference
    if bucket!=store.bucket or key!=f"audit-payloads/{expected}.json":
        raise ExportError("audit_reference_conflict")
    data = store.get(key,16384)
    if sha(data)!=expected:
        raise ExportError("audit_payload_hash")
    payload = json.loads(data)
    if not isinstance(payload,dict):
        raise ExportError("audit_payload_type")
    return {"status":"verified","operation_id":operation,"verified_at":verified_at.isoformat(),
            "payload":payload}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bucket",required=True)
    parser.add_argument("--limit",type=int,choices=range(1,101),default=20)
    parser.add_argument("--read-operation",help="Read an already verified audit payload by operation ID")
    args = parser.parse_args()
    try:
        client = boto3.client("s3",endpoint_url=os.environ.get("C277_S3_ENDPOINT"),
                              config=Config(connect_timeout=5,read_timeout=15,retries={"max_attempts":2}))
        options="-c statement_timeout=10000"
        if args.read_operation:
            options+=" -c default_transaction_read_only=on"
        with psycopg.connect("",autocommit=True,connect_timeout=5,options=options) as conn:
            store=ObjectStore(client,args.bucket)
            result=(read_verified(conn,store,args.read_operation) if args.read_operation
                    else export_pending(conn,store,args.limit))
    except Exception as error:
        result = {"status":"failed","code":str(error) if isinstance(error,ExportError) else "audit_export_failed"}
    print(json.dumps(result))
    return 1 if result["status"]=="failed" else 0


if __name__=="__main__":
    raise SystemExit(main())
