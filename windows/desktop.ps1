# desktop.ps1 — run a PowerShell command in the lab account's signed-in desktop session, wait for it, and return its
# output and exit code. Run in the guest over SSH by win11-dev.sh desktop: SSH itself is session 0, without a desktop.
# Usage: desktop.ps1 USER COMPUTERNAME SECONDS COMMAND (COMMAND: base64 of UTF-8 text)
# Exit: the command's code; 124 out of time; 125 the command could not be run (nobody signed in, say).
# The scheduled task runs only while the account is logged on, with its ordinary (not elevated) rights, and is removed
# whatever happens.
param([string]$User, [string]$Computer, [int]$Seconds, [string]$Command)
$ErrorActionPreference = 'Stop'
$prefix = 'icesuite-desktop-'
$noResult = 267009, 267011   # the task still runs; the task has not run yet
function Tell($text) { [Console]::Error.WriteLine("desktop: $text") }

$name = $null; $dir = $null; $code = 125
try {
  if ($env:COMPUTERNAME -ne $Computer) { throw "refused: this is $env:COMPUTERNAME, not $Computer" }
  $console = (Get-CimInstance -ClassName Win32_ComputerSystem).UserName
  if (-not $console) { throw "nobody is signed in at the desktop: run 'win autologon on', then 'win down' and 'win up', or sign in at the guest's console" }
  if ($console -ne "$Computer\$User") { throw "refused: $console is signed in at the desktop, not $Computer\$User" }

  # What a run whose connection broke left behind: a finished task nobody has collected for an hour, and its folder.
  foreach ($old in @(Get-ScheduledTask | Where-Object { $_.TaskName -like "$prefix*" -and "$($_.State)" -eq 'Ready' })) {
    if (($old | Get-ScheduledTaskInfo).LastRunTime -lt (Get-Date).AddHours(-1)) {
      Unregister-ScheduledTask -TaskName $old.TaskName -Confirm:$false
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path ([IO.Path]::GetTempPath()) $old.TaskName)
    }
  }

  $name = $prefix + [guid]::NewGuid().ToString('N')
  $dir = Join-Path ([IO.Path]::GetTempPath()) $name
  New-Item -ItemType Directory -Path $dir | Out-Null
  $script = Join-Path $dir 'command.ps1'; $out = Join-Path $dir 'output'
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Command))
  # The exit code: the last program's, else 1 if the last command failed.
  [IO.File]::WriteAllText($script, "[Console]::OutputEncoding = New-Object Text.UTF8Encoding(`$false)`r`n$text`r`n" +
    "`$ok = `$?; if (`$LASTEXITCODE) { exit `$LASTEXITCODE }; if (-not `$ok) { exit 1 }; exit 0`r`n", (New-Object Text.UTF8Encoding($true)))

  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/d /c `"powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" > `"$out`" 2>&1 < nul`""
  $principal = New-ScheduledTaskPrincipal -UserId "$Computer\$User" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 4 -ExecutionTimeLimit (New-TimeSpan -Seconds ($Seconds + 60))
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
  Start-ScheduledTask -TaskName $name

  $clock = [Diagnostics.Stopwatch]::StartNew(); $result = $null
  while ($true) {
    $state = "$((Get-ScheduledTask -TaskName $name).State)"
    $last = (Get-ScheduledTaskInfo -TaskName $name).LastTaskResult
    if ($state -eq 'Ready' -and $noResult -notcontains $last) { $result = [long]$last; break }
    if ($last -eq 267011 -and $state -ne 'Running' -and $clock.Elapsed.TotalSeconds -gt 30) { throw 'Windows did not start the task within 30 s (is the account still signed in?)' }
    if ($clock.Elapsed.TotalSeconds -gt $Seconds) { break }
    Start-Sleep -Milliseconds 500
  }
  if ($null -eq $result) {
    # Stopping the task would leave running what its command started, so the whole process tree ends first.
    Get-CimInstance -ClassName Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { "$($_.CommandLine)".Contains($script) } |
      ForEach-Object { taskkill.exe /T /F /PID $_.ProcessId | Out-Null }
    Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    Tell "stopped after $Seconds s; the output so far:"; $code = 124
  } elseif ($result -ge 0 -and $result -le 255) { $code = [int]$result }
  else { Tell ('the command ended with exit code 0x{0:X8}; ssh carries 0 to 255 only, so this is 1' -f ($result -band 0xFFFFFFFFL)); $code = 1 }
  if (Test-Path -LiteralPath $out) {
    $file = New-Object IO.FileStream($out, 'Open', 'Read', 'ReadWrite')
    try { $stdout = [Console]::OpenStandardOutput(); $file.CopyTo($stdout); $stdout.Flush() } finally { $file.Close() }
  }
} catch { Tell $_.Exception.Message; $code = 125 } finally {
  if ($name) {
    Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Tell "could not remove the scheduled task $name; remove it by hand" }
  }
  if ($dir) { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $dir }
}
exit $code
