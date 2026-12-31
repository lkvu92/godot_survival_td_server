"""Sync local dev C379 permissions from the two running Nakama nodes."""
import json
import subprocess
from uuid import UUID


def configured(node):
    config = json.loads(subprocess.check_output(["docker", "inspect", node]))[0]["Config"]
    values = {arg.split("=", 1)[1] for arg in config["Env"] + (config["Cmd"] or [])
              if arg.startswith("CONFIG_ADMIN_USER_ID=")}
    if len(values) != 1:
        raise RuntimeError("Missing or ambiguous admin configuration")
    return {str(UUID(value.strip())) for value in values.pop().split(",") if value.strip()}


def sync():
    ids = configured("ttl-sv1-nakama-1")
    if not ids or ids != configured("ttl-sv2-nakama-1"):
        raise RuntimeError("Expected matching, nonempty dev admin lists")
    actors = ",".join(f"('{uid}'::uuid)" for uid in sorted(ids))
    sql = f"""
    BEGIN;
    CREATE TEMP TABLE configured(actor uuid PRIMARY KEY) ON COMMIT DROP;
    INSERT INTO configured VALUES {actors};
    CREATE TABLE IF NOT EXISTS c379.dev_managed_admins(actor uuid PRIMARY KEY);
    LOCK TABLE c379.staff IN SHARE ROW EXCLUSIVE MODE;
    DELETE FROM c379.staff WHERE actor IN (SELECT actor FROM c379.dev_managed_admins)
      AND actor NOT IN (SELECT actor FROM configured);
    DELETE FROM c379.dev_managed_admins WHERE actor NOT IN (SELECT actor FROM configured);
    INSERT INTO c379.dev_managed_admins SELECT actor FROM configured
      WHERE actor NOT IN (SELECT actor FROM c379.staff) ON CONFLICT DO NOTHING;
    INSERT INTO c379.staff(actor,permissions)
      SELECT actor, ARRAY['read','force','preview','approve','reject','cancel','apply']
      FROM c379.dev_managed_admins
      ON CONFLICT(actor) DO UPDATE SET permissions=excluded.permissions
        WHERE c379.staff.permissions IS DISTINCT FROM excluded.permissions;
    SELECT 'configured',count(*),'existing users',count(u.id),'full permissions',
      count(*) FILTER (WHERE s.permissions @> ARRAY['read','force','preview','approve','reject','cancel','apply'])
      FROM configured c LEFT JOIN public.users u ON u.id=c.actor LEFT JOIN c379.staff s USING(actor);
    COMMIT;
    """
    subprocess.run(["docker","exec","-i","ttl-data-dev-postgres-1","psql","-XqAt",
                    "-v","ON_ERROR_STOP=1","-U","nakama","-d","nakama"],input=sql.encode(),check=True)


if __name__ == "__main__":
    sync()
