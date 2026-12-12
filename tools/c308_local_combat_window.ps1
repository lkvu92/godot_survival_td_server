# Local operator-only test window. Requires TTL_TEST_ACCOUNT_PASSWORD in the process environment.
$ErrorActionPreference = 'Stop'
if (-not $env:TTL_TEST_ACCOUNT_PASSWORD) { throw 'TTL_TEST_ACCOUNT_PASSWORD is required' }
$paths = @(
  (Join-Path $PSScriptRoot '../nakama/runtime.sv1.secret.yml'),
  (Join-Path $PSScriptRoot '../nakama/runtime.sv2.secret.yml')
)
$original = @{}
foreach ($path in $paths) { $original[$path] = [System.IO.File]::ReadAllText($path) }
function Restart-LocalNakama {
  docker restart ttl-sv1-nakama-1 ttl-sv2-nakama-1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Nakama restart failed' }
  for ($attempt = 0; $attempt -lt 45; $attempt++) {
    $states = @(docker inspect ttl-sv1-nakama-1 ttl-sv2-nakama-1 --format '{{.State.Health.Status}}')
    if ($LASTEXITCODE -eq 0 -and $states.Count -eq 2 -and @($states | Where-Object { $_ -eq 'healthy' }).Count -eq 2) { return }
    Start-Sleep -Seconds 2
  }
  throw 'Nakama did not become healthy'
}
$activated = $false
try {
  foreach ($path in $paths) {
    $config = $original[$path] | ConvertFrom-Json
    $envRows = @($config.runtime.env | Where-Object { $_ -notlike 'THIEN_DAO_COMBAT_READY=*' })
    $config.runtime.env = @($envRows + 'THIEN_DAO_COMBAT_READY=true')
    [System.IO.File]::WriteAllText($path,($config | ConvertTo-Json -Depth 100))
  }
  Restart-LocalNakama
  node (Join-Path $PSScriptRoot 'c308_local_e2e_accounts.cjs') activate
  if ($LASTEXITCODE -ne 0) { throw 'Boss activation failed' }
  $activated = $true
  node (Join-Path $PSScriptRoot 'c308_local_e2e_accounts.cjs') combat
  if ($LASTEXITCODE -ne 0) { throw 'Concurrent combat failed' }
} finally {
  if ($activated) {
    node (Join-Path $PSScriptRoot 'c308_local_e2e_accounts.cjs') pause
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Boss pause failed; inspect local boss state' }
  }
  foreach ($path in $paths) { [System.IO.File]::WriteAllText($path,$original[$path]) }
  Restart-LocalNakama
  Write-Output 'C308 local combat readiness restored to its prior state'
}
