# The test half of windows/visit-proof.sh: proves that it runs on the signed-in, unlocked desktop, then ends the way
# case.txt says. It shows one small window of its own for a moment and changes nothing outside the visit's folder.
$ErrorActionPreference = 'Stop'
$part, $how = (Get-Content -Raw 'case.txt').Trim() -split ' '
if ($part -eq 'test') {
  'ran' | Set-Content -Encoding ascii 'results/test.txt'
  switch ($how) {
    'throw' { throw 'thrown on purpose' }
    'hang' { Start-Process powershell -NoNewWindow -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 300'; Start-Sleep 300; exit 0 }   # with a child, which has to end too
    default { exit [int]$how }
  }
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Proof -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
[DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
[DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool GetUserObjectInformation(IntPtr obj, int index, System.Text.StringBuilder text, int bytes, out int needed);
'@
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$lines = New-Object Collections.Generic.List[string]; $bad = 0
function Check($name, $ok, $detail) {
  $script:lines.Add("$(if ($ok) { 'ok' } else { 'MISSING' }) ${name}: $detail"); if (-not $ok) { $script:bad++ }
}
Check 'session' ($session -ne 0) $session
Check 'explorer in this session' ([bool](Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)) $session
Check 'shell window' ([Proof.Native]::GetShellWindow() -ne [IntPtr]::Zero) 'GetShellWindow'
# The desktop that gets keyboard and mouse: "Default" when signed in; on a locked guest it is Winlogon's, which
# an ordinary process may not open.
$input_ = [Proof.Native]::OpenInputDesktop(0, $false, 1); $name = New-Object Text.StringBuilder 256; $needed = 0
if ($input_ -ne [IntPtr]::Zero) { [void][Proof.Native]::GetUserObjectInformation($input_, 2, $name, 512, [ref]$needed); [void][Proof.Native]::CloseDesktop($input_) }
Check 'input desktop' ("$name" -eq 'Default') "'$name'"
# A window of our own, read back from the screen.
$colour = [Drawing.Color]::FromArgb(255, 18, 180, 90); $seen = 'nothing'
$form = New-Object Windows.Forms.Form -Property @{ FormBorderStyle = 'None'; StartPosition = 'Manual'; TopMost = $true; ShowInTaskbar = $false
  Location = New-Object Drawing.Point 40, 40; Size = New-Object Drawing.Size 120, 120; BackColor = $colour }
$pixel = New-Object Drawing.Bitmap 1, 1; $graphics = [Drawing.Graphics]::FromImage($pixel)
try {
  $form.Show()
  for ($i = 0; $i -lt 50 -and $seen -ne '12B45A'; $i++) {
    [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100
    try { $graphics.CopyFromScreen(100, 100, 0, 0, $pixel.Size); $seen = '{0:X6}' -f ($pixel.GetPixel(0, 0).ToArgb() -band 0xFFFFFF) } catch { $seen = $_.Exception.Message }
  }
} finally { $form.Close(); $graphics.Dispose(); $pixel.Dispose() }
Check 'own window on the screen' ($seen -eq '12B45A') "read back $seen"
$lines | Set-Content -Encoding ascii 'results/test.txt'
$lines
if ($bad) { exit 1 }
exit 0
