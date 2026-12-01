$ErrorActionPreference = 'Stop'
$serverRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$python = Join-Path $serverRoot 'tmp/c277-export-venv/Scripts/python.exe'
$runner = Join-Path $serverRoot 'tools/logging_local_partition_prepare.py'
$report = Join-Path $serverRoot 'tmp/c277-local-ops/partition-status.json'
& $python $runner --weeks 5 --apply --output $report *> $null
exit $LASTEXITCODE
