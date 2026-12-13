$ErrorActionPreference = 'Stop'
$runner = (Resolve-Path (Join-Path $PSScriptRoot '../../tools/logging_receipt_prune_task.py')).Path
$pythonw = (Get-Command pythonw.exe -ErrorAction Stop).Source
$action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$runner`" --apply"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -StartWhenAvailable
Register-ScheduledTask -TaskName 'TTL-C277-ReceiptPrune' -Action $action -Trigger $trigger -Settings $settings -Description 'C277 guarded local-dev receipt pruning, max 1000 per pass' -Force | Out-Null
Write-Output 'Installed TTL-C277-ReceiptPrune (5m, bounded, no overlap).'
