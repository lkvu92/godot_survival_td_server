$ErrorActionPreference = 'Stop'
$serverRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$python = Join-Path $serverRoot 'tmp/c277-export-venv/Scripts/python.exe'
$configPath = Join-Path $serverRoot 'tmp/c277-local-ops/config.private.json'
$config = Get-Content -Raw -Path $configPath | ConvertFrom-Json
foreach ($prop in $config.environment.PSObject.Properties) {
    [Environment]::SetEnvironmentVariable($prop.Name, [string]$prop.Value, 'Process')
}
if (-not $env:C277_COMPACTION_DSN -and $env:C277_EXPORT_DSN) {
    $env:C277_COMPACTION_DSN = $env:C277_EXPORT_DSN
}
$runner = Join-Path $serverRoot 'tools/logging_compaction_worker.py'
$staging = Join-Path $serverRoot 'tmp/c277-local-ops/compaction-staging'
$today = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
$fromDay = (Get-Date).ToUniversalTime().AddDays(-30).ToString('yyyy-MM-dd')
& $python $runner `
    --bucket 'c277-local-archive' `
    --prefix 'logs/ledger' `
    --staging $staging `
    --from-day $fromDay `
    --through-day $today `
    --max-jobs 5 `
    --min-age-seconds 3600 `
    --lease-seconds 300 `
    --disk-bytes 268435456 `
    --file-bytes 67108864 `
    --max-objects 10000 *> $null
exit $LASTEXITCODE
