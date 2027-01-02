# updates.ps1 - is Windows installing updates, or waiting for a restart to finish one? Run in the guest by
# win11-dev.sh updates, once for each part, because no single place may ask everything:
#   machine         over SSH: the servicing process and the two registry keys that say a restart is due
#   windows-update  in the signed-in desktop session: Windows Update itself refuses a remote caller with "Access is
#                   denied" (IUpdateSession::CreateUpdateInstaller). Ordinary rights; nothing is raised.
# Answer: one line "updates: WORD (why)" and its exit code. 0 quiet, 10 installing, 11 restart, 12 unknown.
# A question that is refused or fails is "unknown", never "quiet".
param([string]$Part)
$ErrorActionPreference = 'Stop'
$installing = @(); $restart = @(); $unknown = @()
$current = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion'

function Ask([string]$what, [scriptblock]$question) { # true or false, or a note of why there is no answer
  try {
    $answer = & $question
    if ($answer -isnot [bool]) { throw 'no yes or no' }
    return $answer
  } catch { $script:unknown += "${what}: $("$($_.Exception.Message)" -replace '\s+', ' ')"; return $false }
}

switch ($Part) {
  'machine' {
    if (Ask 'the running programs' { @(Get-Process | Where-Object { $_.ProcessName -eq 'TiWorker' }).Count -gt 0 }) { $installing += 'Windows is changing its own parts, TiWorker runs' }
    if (Ask 'the key RebootPending' { Test-Path "$current\Component Based Servicing\RebootPending" -ErrorAction Stop }) { $restart += 'parts of Windows wait for a restart' }
    if (Ask 'the key RebootRequired' { Test-Path "$current\WindowsUpdate\Auto Update\RebootRequired" -ErrorAction Stop }) { $restart += 'an update waits for a restart' }
  }
  'windows-update' {
    if (Ask 'Windows Update' { (New-Object -ComObject Microsoft.Update.Session).CreateUpdateInstaller().IsBusy }) { $installing += 'Windows Update is installing' }
    if (Ask 'Windows Update, restart' { (New-Object -ComObject Microsoft.Update.SystemInfo).RebootRequired }) { $restart += 'Windows Update wants a restart' }
  }
  default { $unknown += "no part called '$Part'" }
}
$word, $code = if ($installing) { 'installing', 10 } elseif ($restart) { 'restart', 11 } elseif ($unknown) { 'unknown', 12 } else { 'quiet', 0 }
$why = @($installing) + @($restart) + @($unknown) -join '; '
Write-Output "updates: $word$(if ($why) { " ($why)" })"
exit $code
