$ErrorActionPreference = 'Stop'
$serverRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$python = Join-Path $serverRoot 'tmp/c277-export-venv/Scripts/python.exe'
$runner = Join-Path $serverRoot 'tools/logging_local_retention.py'
& $python $runner --apply *> $null
exit $LASTEXITCODE
