param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ArgsList
)
$ErrorActionPreference = "Stop"
$scriptPath = Join-Path $PSScriptRoot "db_lifecycle.py"
& python $scriptPath @ArgsList
exit $LASTEXITCODE
