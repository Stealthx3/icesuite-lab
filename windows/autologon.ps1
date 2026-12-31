# autologon.ps1 — Windows' automatic sign-in for the lab account. Run in the guest over SSH by win11-dev.sh autologon.
# Usage: autologon.ps1 check|on|off|status USER COMPUTERNAME
# The password arrives on standard input, for "on" only. It is stored as an LSA secret, never in the registry's
# DefaultPassword value. Keep it out of logs: never give it to a cmdlet or a pipeline (module logging records
# those), never build it into script text (script-block logging), never write out an error raised while handling it.
# No [Parameter()] or [CmdletBinding()] here: an advanced script would report unbound standard input in an error.
param([string]$Action, [string]$User, [string]$Computer)
$ErrorActionPreference = 'Stop'
$winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$saver = 'HKCU:\Control Panel\Desktop'
$saverPolicy = 'HKCU:\Software\Policies\Microsoft\Windows\Control Panel\Desktop'
$saved = 'HKLM:\SOFTWARE\IceSuite\Autologon'   # the idle-lock settings "on" changed, for "off" to put back

function Say($text) { [Console]::Out.WriteLine("autologon: $text") }
function Stop-With($text) { [Console]::Error.WriteLine("autologon: $text"); exit 1 }
function Test-Reg($path, $name) { (Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path).Property -contains $name) }
function Get-Reg($path, $name) { if (Test-Reg $path $name) { Get-ItemPropertyValue -LiteralPath $path -Name $name } }
function Set-Reg($path, $name, $value, $type) {
  if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force | Out-Null }
  New-ItemProperty -LiteralPath $path -Name $name -Value $value -PropertyType $type -Force | Out-Null
}
function Remove-Reg($path, $name) { if (Test-Reg $path $name) { Remove-ItemProperty -LiteralPath $path -Name $name -Force } }

function Import-Lsa {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace IceSuite {
  public static class Autologon {
    [StructLayout(LayoutKind.Sequential)]
    struct LsaString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct LsaAttributes { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
    [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref LsaAttributes attributes, uint access, out IntPtr policy);
    [DllImport("advapi32.dll")] static extern uint LsaStorePrivateData(IntPtr policy, ref LsaString key, IntPtr data);
    [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr policy);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LogonUserW(string user, string domain, string password, int type, int provider, out IntPtr token);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    // Stores the secret Winlogon reads; returns the NTSTATUS (0: stored).
    public static uint Store(string password) { return Write(password); }
    // Deletes it; one that isn't there (STATUS_OBJECT_NAME_NOT_FOUND) counts as deleted.
    public static uint Clear() { uint s = Write(null); return s == 0xC0000034 ? 0 : s; }
    // A network logon: does the password belong to the account?
    public static bool CanSignIn(string user, string domain, string password) {
      IntPtr token;
      if (!LogonUserW(user, domain, password, 3, 0, out token)) return false;
      CloseHandle(token); return true;
    }
    static LsaString Wrap(IntPtr buffer, int chars) {
      LsaString s; s.Buffer = buffer; s.Length = (ushort)(chars * 2); s.MaximumLength = (ushort)(chars * 2 + 2); return s;
    }
    static uint Write(string value) {
      const string name = "DefaultPassword";
      LsaAttributes attributes = new LsaAttributes(); attributes.Length = Marshal.SizeOf(typeof(LsaAttributes));
      IntPtr policy, key = IntPtr.Zero, text = IntPtr.Zero, data = IntPtr.Zero;
      uint status = LsaOpenPolicy(IntPtr.Zero, ref attributes, 0x20 /* POLICY_CREATE_SECRET */, out policy);
      if (status != 0) return status;
      try {
        key = Marshal.StringToHGlobalUni(name); LsaString k = Wrap(key, name.Length);
        if (value != null) {
          text = Marshal.StringToHGlobalUni(value);
          data = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(LsaString)));
          Marshal.StructureToPtr(Wrap(text, value.Length), data, false);
        }
        return LsaStorePrivateData(policy, ref k, data);
      } finally {
        if (text != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(text);
        if (data != IntPtr.Zero) Marshal.FreeHGlobal(data);
        if (key != IntPtr.Zero) Marshal.FreeHGlobal(key);
        LsaClose(policy);
      }
    }
  }
}
'@
}

# The two settings that lock an idle session (the guest never sleeps: firstlogon.ps1). Each is changed only if it
# would lock the session, and what it was is kept for "off".
function Disable-IdleLock {
  $changed = $false
  $limit = Get-Reg $policy 'InactivityTimeoutSecs'
  if ($limit -gt 0) {
    Set-Reg $saved 'InactivityTimeoutSecs' $limit 'DWord'
    Set-Reg $policy 'InactivityTimeoutSecs' 0 'DWord'
    Say "idle lock turned off: the machine inactivity limit was $limit s"; $changed = $true
  }
  $effective = @{}; $from = @{}   # a policy value wins over the account's own
  foreach ($name in 'ScreenSaveActive', 'ScreenSaverIsSecure', 'ScreenSaveTimeOut', 'SCRNSAVE.EXE') {
    $from[$name] = if (Test-Reg $saverPolicy $name) { $saverPolicy } else { $saver }
    $effective[$name] = Get-Reg $from[$name] $name
  }
  if ($effective['ScreenSaveActive'] -eq '1' -and $effective['ScreenSaverIsSecure'] -eq '1' -and
      $effective['SCRNSAVE.EXE'] -and [int]$effective['ScreenSaveTimeOut'] -gt 0) {
    Set-Reg $saved 'ScreenSaverPath' $from['ScreenSaverIsSecure'] 'String'
    Set-Reg $from['ScreenSaverIsSecure'] 'ScreenSaverIsSecure' '0' 'String'
    Say "idle lock turned off: the screen saver locked the session after $($effective['ScreenSaveTimeOut']) s"; $changed = $true
  }
  if (-not $changed) { Say 'idle lock: nothing would lock the session, left as it is' }
}
function Restore-IdleLock {   # only where the value is still the one "on" set
  $limit = Get-Reg $saved 'InactivityTimeoutSecs'
  if ($limit -and (Get-Reg $policy 'InactivityTimeoutSecs') -eq 0) {
    Set-Reg $policy 'InactivityTimeoutSecs' $limit 'DWord'; Say "idle lock put back: the machine inactivity limit, $limit s"
  }
  $path = Get-Reg $saved 'ScreenSaverPath'
  if ($path -and (Get-Reg $path 'ScreenSaverIsSecure') -eq '0') {
    Set-Reg $path 'ScreenSaverIsSecure' '1' 'String'; Say 'idle lock put back: the screen saver locks the session'
  }
  if (Test-Path -LiteralPath $saved) { Remove-Item -LiteralPath $saved -Recurse -Force }
}

try {
  if ('check', 'on', 'off', 'status' -notcontains $Action) { Stop-With 'usage: autologon.ps1 check|on|off|status USER COMPUTERNAME' }
  if ($env:COMPUTERNAME -ne $Computer) { Stop-With "refused: this is $env:COMPUTERNAME, not $Computer" }
  $account = Get-LocalUser -Name $User -ErrorAction SilentlyContinue
  if (-not $account -or "$($account.PrincipalSource)" -ne 'Local') { Stop-With "refused: $User is not a local account of $Computer" }
  if (-not $account.Enabled) { Stop-With "refused: the account $User is disabled" }

  if ($Action -eq 'on') {
    Import-Lsa
    $result = 'failed'
    try {
      # The caller's $input, taken into $AutologonLines, if PowerShell read standard input itself; else read it here.
      $password = if ($AutologonLines) { [string]$AutologonLines[0] } else { [Console]::In.ReadLine() }
      if (-not $password) { $result = 'empty' }
      elseif (-not [IceSuite.Autologon]::CanSignIn($User, $Computer, $password)) { $result = 'wrong' }
      else { $status = [IceSuite.Autologon]::Store($password); $result = if ($status -eq 0) { 'stored' } else { 'status' } }
    } catch { $result = 'failed' } finally { $password = $null; $AutologonLines = $null }
    switch ($result) {
      'empty' { Stop-With 'no password arrived on standard input; nothing changed' }
      'wrong' { Stop-With "the kept password does not sign $User in; nothing changed" }
      'status' { Stop-With ('Windows refused to store the secret (NTSTATUS 0x{0:X8}); nothing changed' -f $status) }
      'failed' { Stop-With 'storing the secret failed; automatic sign-in not turned on' }
    }
    Remove-Reg $winlogon 'DefaultPassword'
    Remove-Reg $winlogon 'AutoLogonCount'
    Set-Reg $winlogon 'DefaultUserName' $User 'String'
    Set-Reg $winlogon 'DefaultDomainName' $Computer 'String'
    Set-Reg $winlogon 'AutoAdminLogon' '1' 'String'
    Disable-IdleLock
    Say "on: $Computer\$User is signed in at every start, from the next one (password kept as an LSA secret)"
  }
  if ($Action -eq 'off') {
    Set-Reg $winlogon 'AutoAdminLogon' '0' 'String'
    Restore-IdleLock
    Import-Lsa
    $status = [IceSuite.Autologon]::Clear()
    if ($status -ne 0) { Stop-With ('automatic sign-in is off, but Windows did not delete the secret (NTSTATUS 0x{0:X8})' -f $status) }
    Say 'off: automatic sign-in turned off, the LSA secret deleted (a session signed in now stays signed in)'
  }
  if ($Action -eq 'status') {
    $on = (Get-Reg $winlogon 'AutoAdminLogon') -eq '1'
    Say "automatic sign-in: $(if ($on) { 'on' } else { 'off' })"
    Say "account: $(Get-Reg $winlogon 'DefaultDomainName')\$(Get-Reg $winlogon 'DefaultUserName')"
    Say "plain DefaultPassword in the registry: $(if (Test-Reg $winlogon 'DefaultPassword') { 'yes' } else { 'no' })"
    $console = (Get-CimInstance -ClassName Win32_ComputerSystem).UserName
    Say "signed in at the console now: $(if ($console) { $console } else { 'nobody' })"
  }
} catch { Stop-With "$Action failed: $($_.Exception.Message)" }
exit 0
