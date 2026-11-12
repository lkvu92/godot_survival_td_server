# C232 Account identity — Gmail SMTP

Implements verified email registration, restricted legacy verification, Google reauthentication and durable deletion across all servers. See `../../docs/contracts/C232_ACCOUNT_IDENTITY.md`. Source changes do not activate production automatically.

## Public web origin

Set `WEB_CLIENT_URL=https://survival-td-web.truyen24h.workers.dev` in develop (`nakama/.env.local`) and `WEB_CLIENT_URL=https://lkvustudio.com/ttl` in production (`nakama/.env`). Confirmation, reset, receipt, restore and privacy links use this origin. `ACCOUNT_IDENTITY_PUBLIC_URL` remains the identity API origin; do not replace it with the web origin. Known legacy page GET/HEAD routes redirect to WEB_CLIENT_URL while POST/token validation stays here. The proxy must continue denying `/account/internal/`. Without WEB_CLIENT_URL, old API-host links/static pages remain supported. Recreate the identity container after changing its env; no Nakama/database restart is needed for this variable. Only activate a new origin after its account routes are live.

## Gmail settings

Keys are in `../../nakama/.env.example` and `.env.local.example`; missing names and independent random bridge/encryption keys were added to existing ignored `.env` / `.env.local` without displaying credentials. Fill the private env file on the deployment host, never commit it:

```dotenv
ACCOUNT_IDENTITY_ENABLED=true
ACCOUNT_IDENTITY_PUBLIC_URL=https://api.lkvustudio.com
ACCOUNT_IDENTITY_SECRET=<64 hex characters; independent random value>
ACCOUNT_IDENTITY_OUTBOX_KEY=<64 hex characters; independent random value>
GOOGLE_WEB_CLIENT_IDS=<the game's allowed Google WEB OAuth client ID>
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=<your Gmail or Workspace sender account>
SMTP_PASSWORD=<Google App Password>
SMTP_FROM=<same account or a Gmail-authorized Send As alias>
SMTP_REPLY_TO=admin@lkvustudio.com
```

Use a Google **App Password** with 2-Step Verification, not the normal Google password. [Google instructions](https://support.google.com/mail/answer/185833?hl=en). Workspace/admin policy may prohibit App Passwords. `SMTP_FROM` is a plain email address, not `Name <address>`; display name is set by the service. Gmail may rewrite an unauthorized sender; contact email does not automatically authorize sending as that address.

Port 587 requires STARTTLS and valid certificates; 465 uses implicit TLS. There is no insecure TLS flag. Service starts only with valid secret/mail configuration. Successful request acceptance means queued, not confirmed inbox delivery. SMTP failures retry for the remaining link lifetime and redact expired payloads. A final deployment smoke must verify delivery/spam and replies using an address owned by the operator; do not bulk-send to players as a test.

SMTP credentials only enter the identity container. Only the separate bridge secret enters Nakama through `configure_runtime.py`; changing Docker env alone does not update Nakama `ctx.env` until private runtime config is regenerated and Nakama restarted. Outbox uses AES-256-GCM; rotate the encryption key only after draining/redacting pending mail. Rotating bridge secret also changes derived deletion recovery receipts; preserve it during active deletion requests.

Test TLS/auth without sending an email, using private Compose env (after building the image):

```powershell
docker compose -f docker-compose.local.yml --env-file .env.local --profile identity run --rm --no-deps account-identity node src/verify-smtp.js
```

`EAUTH`/535 means Gmail rejected authentication. Check that SMTP_USER is the actual Gmail/Workspace login and SMTP_PASSWORD is its permitted App Password. Do not paste the password into chat or command arguments.

## Run / reverse proxy

Normal VPS deployment from the `server` repository uses `./deploy.sh deploy`.
It builds and starts identity automatically when `nakama/.env` contains
`ACCOUNT_IDENTITY_ENABLED=true`, then checks health and SMTP authentication.
VPS does **not** read `.env.local`. Configure the Gmail settings above privately
on the VPS; a local SMTP configuration is not transferred by a git pull.
An explicitly disabled identity configuration prints a warning.

To update identity on an existing stack without publishing/seeding game data:

```bash
./deploy.sh identity
./deploy.sh logs account-identity
```

The identity command validates configuration before mutations, regenerates the
private runtime config, recreates Nakama to reload the bridge key, builds/starts
identity and checks health/SMTP authentication without sending mail. Deploy the
current runtime build with normal `deploy` when TypeScript also changes.
It fails with instructions if identity is disabled. Configure the `/account/`
proxy described below as well; container health alone does not verify the proxy.

For local development use `./deploylocal.ps1 start` from `server`, which reads
`nakama/.env.local` and selects the identity profile in the same way.

From `server/nakama` (production values must already exist privately):

```powershell
python configure_runtime.py
docker compose --profile identity up -d --build
```

Local equivalent:

```powershell
python configure_runtime.py --compose-file docker-compose.local.yml --env-file .env.local --output runtime.local.secret.yml
docker compose -f docker-compose.local.yml --env-file .env.local --profile identity up -d --build
```

Compose includes both production and local services, loopback port `18083` by default. Production joins the existing proxy network as `survival-td-account-identity`. Proxy **all `/account/` paths**, unchanged, to `http://survival-td-account-identity:8080`; other Nakama paths keep their current upstream. Browser public base URL must match the configured origin. Permit HTTPS POST bodies; do not cache, log request bodies, Authorization headers or fragments/tokens. Service uses socket IP and does not trust forwarded-IP headers by default; requests behind a shared proxy share its IP rate bucket. Adjust edge rate limits for production traffic; do not simply trust arbitrary client X-Forwarded-For.

Example Nginx locations inside the existing HTTPS virtual host (adapt to its existing configuration, not a replacement server block):

```nginx
location ^~ /account/internal/ { return 404; }
location /account/ {
    proxy_pass http://survival-td-account-identity:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    client_max_body_size 16k;
}
```

Nakama accesses internal Google verification routes directly through the Docker service name, not through this public proxy. Internal routes require the separate bridge secret and do not share public IP throttling.

Client defaults to the stable gateway origin derived from `nakama/{environment}_gateway_url`: production `https://gateway.lkvustudio.com/account`, development `http://127.0.0.1:8787/account`. Overrides must also target a stable gateway. Override origin with project setting `account_identity/production_url` or `account_identity/develop_url` when necessary. Confirmation pages use the same origin. Static policy/deletion pages are mounted read-only at `/account/privacy-policy/` and `/account/delete-account/`.

Do not enable enforcement until SMTP/proxy/backend/client are ready. With the flag disabled, old email authentication behavior remains; the new client registration path still requires this service. Do not ship the new client before preparing the backend.

## Support and operational recovery

Device-only/lost-access users can email `admin@lkvustudio.com` without reinstalling the game. Verify ownership with established evidence, document the support case, and use the operator CLI from an authorized host with private PG environment. A display name, screenshot, newly supplied email or device ID alone is not sufficient proof.

```text
node src/operator.js --user=<account UUID> --confirm=<same UUID> --case=<verified-case-reference>
```

This command schedules policy-governed soft deletion across every server and must only run after verification. It is not an HTTP endpoint and is never invoked automatically by this change. Record the job ID/case reference in the restricted support system, pass the status receipt to the requester securely, and retain no credentials in the case notes.

Worker retries every 30 seconds after failures; repeated failure moves the job to `manual_review`. Inspect data/FK failures and active account leases. Do not reset `active_requests` blindly: first ensure the process holding the lease is gone and no mutation can still commit. After fixing the cause, authorized operators may retry only an authorized v2 job while preserving its archive, deadline, snapshot and hold; never reset it to legacy queued to retry; never mark completed by hand. Logs omit recipient, password, token and SQL payload.

Identity proof links expire after 15 minutes. Expired challenge rows are purged after one day; sent/expired outbox bodies are redacted promptly. Internal abandoned creation markers reconcile after one hour. A pending address is never reserved. Receipt hashes, job user IDs/tombstones and minimal purchase replay records remain restricted for restoration/replay protection; the operator must establish a justified production retention schedule. No arbitrary financial/backup deletion deadline is claimed.

On backup restore keep service closed, restore the current deletion/tombstone ledger from its protected backup, reapply completed deletions (including alias accounts), reconcile identity markers, and audit before opening login. Restoring an old DB alone is insufficient. Keep the ledger backup independent of the restored snapshot. Email verification does not constitute legal consent to unrelated processing.

## Transactional email design

`src/mail-template.js` renders five purpose-specific account mails (`renderAccountMail`) plus the deletion-received / archived notices (`renderDeletionNotice`) as HTML + plain text. v2 matches the web UI: jade gradient header with gold italic wordmark and category pill, double gold filigree frame, parchment info cards, gold-bordered pill CTA, jade footer. 600px presentation tables, inline styles only; no remote images/fonts, trackers, scripts or forms. Outlook VML button fallback and visible copyable URL accompany the CTA. Expiry is the challenge's actual timestamp in GMT+7. Deletion email opens a review page and never implies a click immediately deletes an account.

Automated contrast checks cover every authored text/background pair at WCAG AA 4.5:1. Browser previews check 760px and 375px layouts and the matching confirmation page. These checks do not certify every inbox client or forced dark-mode transformation; final acceptance must include Gmail mobile/web and the Outlook versions in the supported device matrix.

Generate and inspect local dummy-link previews (no SMTP):

```powershell
node tools/build-mail-preview.js
node tools/check-mail-browser.js
```

Open `../../docs/reports/account_mail_preview/index.html`. The optional browser checker uses installed Windows Edge; set `EDGE_EXE` for a different executable location. It emits screenshots and geometry checks alongside the preview. Preview links are deliberately invalid. Mail is delivered as multipart HTML/text through the existing authenticated SMTP transport; automatic-message headers suppress reply loops. No unsubscribe/marketing features are added to these account-security messages.

References: [Gmail supported CSS](https://developers.google.com/workspace/gmail/design/css), [W3C minimum text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum).

## Validation commands

```powershell
# Rebuild runtime first from server/nakama: npm run build
docker compose -p c232-test -f test/compose.yml up -d --wait
$env:C232_INTEGRATION='true'
npm test
docker compose -p c232-test -f test/compose.yml down
```

The isolated compose stack uses ephemeral PostgreSQL on `25433` and actual Nakama 3.24.2 on `27350`. Tests inject a mail transport (no external delivery) and Google verifier (real production code uses Google's library/audience/freshness verification). Neither Gmail delivery nor Android Google account selection is certified by these tests; verify those with configured credentials/device before release. Never point these fixture tests at a real player database.

## C232 v2 (supersedes older deletion behavior)

Accepted requests enter soft_deleted for system.account_deletion.soft_delete_days (local14), retaining canonical email/provider/profile/phone reservations. Before restore_until, fresh email link+password or subject-bound Google proof can cancel and invalidate the login generation. Receipt alone only reads status. After deadline, a separate ACCOUNT_RETENTION_KEY encrypts the owner/alias profile archive before authorization; the current policy, archive, hold and deadline are rechecked by runtime. Missing key/config defers; legacy jobs require manual_review. Completed means operational deletion, with restricted retention/replay records remaining. Archive auto-expiry, key rotation, full hold RBAC/audit and backup restore certification remain open. See client/docs/standards/g2-registration/implementation/retention/B6/system.md from workspace root. No production rollout or compliance acceptance.

## Planned v3 lifecycle — not implemented

The agreed successor keeps a14-day restoration window, releases credentials/identity reservations only when archive commits, and retains isolated gameplay for3 calendar months after archived_at before a daily cleanup. Minimal user and billing/transaction records have separate retention policies. Runtime remains v2.0; do not publish schema2 or treat current tests as v3 evidence. See ../../docs/ACCOUNT_ARCHIVE_LIFECYCLE.md and B6 archive-policy.md in the client documentation.

## Current implementation v3.0.1 — supersedes older sections

Local schema2 policy is live. archive.js validates policy/key ID/native schema3.24.2 and archives/detaches credentials/releases canonical identity in one PostgreSQL transaction; no native accountDeleteId. Retains user tombstones and financial ownership/payloads. archive-v3.sql supplies gameplay-only cleanup after3 calendar months; daily persisted scheduler drains batches, retries failed atomic account checkpoints. Old delete_tick is disabled. Raw native API hooks also reject archived/stale sessions.

ACCOUNT_RETENTION_KEY_ID must match policy/snapshot; key value remains in private env. Host-only archive-operator supports --action=hold|release|retry --job=UUID --confirm=sameUUID --case=REF, with --scope for hold/--hold UUID for release. Actor comes from host, PG access is the authorization boundary, not certified production RBAC. No public archive access. Schema mismatch/missing key/hold safely defers; no rollback to v2 worker.

Integration uses25433/27350, real DB/Nakama, mock SMTP/Google/OTP.13 package tests and static/UI evidence recorded under client/docs/standards/g2-registration/evidence/retention/B6/phase-v3. Future full migration, identity/archive expiry, financial retention, key rotation/recovery, backup restore, RBAC/MFA and Android/email live remain pending. No production rollout or regulatory compliance claim.
