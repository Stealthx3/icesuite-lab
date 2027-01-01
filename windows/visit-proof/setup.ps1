# The setup half of windows/visit-proof.sh: records where it ran, then ends the way case.txt says. Changes nothing
# outside the visit's folder.
$ErrorActionPreference = 'Stop'
$part, $how = (Get-Content -Raw 'case.txt').Trim() -split ' '
"session $([Diagnostics.Process]::GetCurrentProcess().SessionId)" | Set-Content -Encoding ascii 'results/setup.txt'
Write-Output 'setup ran'
if ($part -ne 'setup') { exit 0 }
switch ($how) {
  'throw' { throw 'thrown on purpose' }
  'hang' { Start-Sleep 300; exit 0 }
  default { exit [int]$how }
}
