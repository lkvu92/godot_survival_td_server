param(
    [ValidateSet("up", "down", "status", "backup")]
    [string]$Action = "up",
    [string[]]$Nodes = @("sv1", "sv2")
)

$ErrorActionPreference = "Stop"

# Windows PowerShell 5 does not throw on failed native commands by default.
$NativePrograms = @{}
foreach ($program in @('docker','python','npm','node')) { $NativePrograms[$program] = (Get-Command $program -ErrorAction Stop).Source }
function Invoke-NativeChecked([string]$Program, [string[]]$Arguments) {
    & $NativePrograms[$Program] @Arguments
    if ($LASTEXITCODE -ne 0) { throw "[FAIL] $Program exited with code $LASTEXITCODE; cluster operation stopped." }
}
function Invoke-Docker { Invoke-NativeChecked 'docker' $args }
function Invoke-Python { Invoke-NativeChecked 'python' $args }
function Invoke-Npm { Invoke-NativeChecked 'npm' $args }
function Invoke-Node { Invoke-NativeChecked 'node' $args }

$RepoRoot = Split-Path $PSScriptRoot -Parent
$DataCenterDir = Join-Path $RepoRoot "data_center"
$ServerNakamaDir = Join-Path $PSScriptRoot "nakama"
$GatewayDir = Join-Path $RepoRoot "gateway"
$S3VirtualDir = Join-Path $RepoRoot "S3_vitual"

foreach ($node in $Nodes) {
    if ($node -notmatch '^[a-z][a-z0-9_-]{0,15}$') { throw 'Invalid local node identifier.' }
    if (-not (Test-Path -LiteralPath (Join-Path $ServerNakamaDir ".env.$node.develop"))) {
        throw "Missing env file for node $node; no cluster actions performed."
    }
}

New-Item -ItemType Directory -Force -Path $S3VirtualDir | Out-Null

if ($Action -eq "down") {
    foreach ($node in $Nodes) {
        $envFile = Join-Path $ServerNakamaDir ".env.$node.develop"
        if (Test-Path $envFile) {
            Invoke-Docker compose --project-name "ttl-$node" --env-file $envFile -f (Join-Path $ServerNakamaDir "docker-compose.node.yml") down
        }
    }
    Invoke-Docker compose -f (Join-Path $GatewayDir "docker-compose.yml") down
    Invoke-Docker compose --project-name "ttl-data-dev" --env-file (Join-Path $DataCenterDir ".env.develop") -f (Join-Path $DataCenterDir "docker-compose.yml") -f (Join-Path $DataCenterDir "docker-compose.develop.yml") down
    Write-Output "[OK] Local cluster stopped."
    exit 0
}

if ($Action -eq "status") {
    Invoke-Docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
    exit 0
}

if ($Action -eq "backup") {
    Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") backup-full --develop --env-file (Join-Path $DataCenterDir ".env.develop")
    Write-Output "[OK] Full backup stored in $S3VirtualDir"
    exit 0
}

Write-Output "Checking psycopg dependency (if missing: python -m pip install -r server/nakama/requirements-node.txt)"
Invoke-Python -c 'import psycopg'

Write-Output "=== 1. Starting Local Data Center (PostgreSQL 16 + PgBouncer + Redis + S3_vitual) ==="
Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") render --develop --env-file (Join-Path $DataCenterDir ".env.develop")
Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") build --develop --env-file (Join-Path $DataCenterDir ".env.develop")
Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") up --develop --env-file (Join-Path $DataCenterDir ".env.develop")
Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") health --develop --env-file (Join-Path $DataCenterDir ".env.develop")
Invoke-Python (Join-Path $DataCenterDir "scripts/manage.py") stanza-create --develop --env-file (Join-Path $DataCenterDir ".env.develop")

Write-Output "=== 2. Building Nakama TypeScript Bundle ==="
Push-Location $ServerNakamaDir
try {
    Invoke-Npm run build
    Invoke-Node verify_runtime.cjs
} finally { Pop-Location }

$firstNode = $true
# The migration acknowledgement must describe reality: stop both old writers
# after a successful build, before the first migration is allowed to run.
foreach ($node in $Nodes) {
    $envFile = Join-Path $ServerNakamaDir ".env.$node.develop"
    Invoke-Python (Join-Path $ServerNakamaDir "node_operator.py") stop --develop --project-name "ttl-$node" --state-dir (Join-Path $ServerNakamaDir ".node-state-$node") --env-file $envFile
}
foreach ($node in $Nodes) {
    $envFile = Join-Path $ServerNakamaDir ".env.$node.develop"
    if (-not (Test-Path $envFile)) {
        throw "Missing env file for node ${node}: $envFile"
    }
    Write-Output "=== 3. Starting Nakama Node: $node ==="
    if ($firstNode) {
        Invoke-Python (Join-Path $ServerNakamaDir "node_operator.py") migrate --develop --project-name "ttl-$node" --state-dir (Join-Path $ServerNakamaDir ".node-state-$node") --env-file $envFile --maintenance-confirmed
        $firstNode = $false
    }
    Invoke-Python (Join-Path $ServerNakamaDir "node_operator.py") start --develop --project-name "ttl-$node" --state-dir (Join-Path $ServerNakamaDir ".node-state-$node") --env-file $envFile
    Invoke-Python (Join-Path $ServerNakamaDir "node_operator.py") resume --develop --project-name "ttl-$node" --state-dir (Join-Path $ServerNakamaDir ".node-state-$node") --env-file $envFile
    Invoke-Python (Join-Path $ServerNakamaDir "node_operator.py") workers-start --develop --project-name "ttl-$node" --state-dir (Join-Path $ServerNakamaDir ".node-state-$node") --env-file $envFile
}

Write-Output "=== 4. Starting Local Gateway (http://127.0.0.1:8787/route) ==="
Invoke-Docker compose -f (Join-Path $GatewayDir "docker-compose.yml") up -d --build --wait --wait-timeout 180

Write-Output "[OK] Local multi-node cluster is up! S3 virtual backups at: $S3VirtualDir"

