# Fakes for test/desktop.test.mjs: the scheduled tasks, kept in a JSON file. Starting one runs its command.ps1 in
# PowerShell on Linux, with the output where the task's own command line sends it.
function Read-Fake { Get-Content -Raw $env:FAKE_STATE | ConvertFrom-Json -AsHashtable }
function Save-Fake($s) { $s | ConvertTo-Json -Depth 5 | Set-Content $env:FAKE_STATE }
function Set-ExecutionPolicy { }
function Get-CimInstance([string]$ClassName, [string]$Filter) {
  if ($ClassName -ne 'Win32_Process') { return [pscustomobject]@{ UserName = (Read-Fake).console } }
  [pscustomobject]@{ ProcessId = 41; CommandLine = 'cmd.exe /c somebody else' }
  foreach ($x in (Read-Fake).tasks.Values) { [pscustomobject]@{ ProcessId = 42; CommandLine = $x.Action } }
}
function taskkill.exe { $s = Read-Fake; $s.log += "taskkill $args"; Save-Fake $s }
function New-ScheduledTaskAction([string]$Execute, [string]$Argument) { "$Execute $Argument" }
function New-ScheduledTaskPrincipal([string]$UserId, [string]$LogonType, [string]$RunLevel) { "$UserId $LogonType $RunLevel" }
function New-ScheduledTaskSettingsSet([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [int]$Priority, $ExecutionTimeLimit) { }
function Register-ScheduledTask([string]$TaskName, $Action, $Principal, $Settings) {
  $s = Read-Fake; $s.tasks[$TaskName] = @{ State = 'Ready'; Result = 267011; Action = $Action; Principal = $Principal }
  $s.log += "register $Principal"; Save-Fake $s
}
function Start-ScheduledTask([string]$TaskName) {
  $s = Read-Fake; $task = $s.tasks[$TaskName]
  if ($env:FAKE_HANG) { $task.State = 'Running'; $task.Result = 267009; Save-Fake $s; return }
  if ($task.Action -notmatch '-File "([^"]+)" > "([^"]+)" 2>&1') { throw "unexpected action: $($task.Action)" }
  $file = $Matches[1]; $out = $Matches[2]
  & bash -c 'pwsh -NoProfile -NonInteractive -File "$1" > "$2" 2>&1 < /dev/null' x $file $out
  $task.Result = if ($env:FAKE_RESULT) { [long]$env:FAKE_RESULT } else { $LASTEXITCODE }; Save-Fake $s
}
function Get-ScheduledTask { [CmdletBinding()] param([string]$TaskName)
  foreach ($e in (Read-Fake).tasks.GetEnumerator()) { if (-not $TaskName -or $e.Key -eq $TaskName) { [pscustomobject]@{ TaskName = $e.Key; State = $e.Value.State } } } }
function Get-ScheduledTaskInfo { [CmdletBinding()] param([Parameter(ValueFromPipelineByPropertyName)][string]$TaskName)
  process { $x = (Read-Fake).tasks[$TaskName]; [pscustomobject]@{ LastTaskResult = $x.Result; LastRunTime = if ($x.Ran) { [datetime]$x.Ran } else { Get-Date } } } }
function Stop-ScheduledTask { [CmdletBinding()] param([string]$TaskName) }
function Unregister-ScheduledTask { [CmdletBinding()] param([string]$TaskName, [switch]$Confirm)
  $s = Read-Fake; $s.tasks.Remove($TaskName); $s.log += 'unregister'; Save-Fake $s }
