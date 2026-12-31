# Fakes for test/autologon.test.mjs: a registry kept in a JSON file, accounts, the console user and the LSA calls, so
# windows/autologon.ps1 runs in PowerShell on Linux. Functions win over cmdlets of the same name.
function Read-Fake { Get-Content -Raw $env:FAKE_STATE | ConvertFrom-Json -AsHashtable }
function Save-Fake($s) { $s | ConvertTo-Json -Depth 5 | Set-Content $env:FAKE_STATE }
function Test-Path([string]$LiteralPath) { (Read-Fake).reg.Contains($LiteralPath) }
function Get-Item([string]$LiteralPath) { [pscustomobject]@{ Property = @((Read-Fake).reg[$LiteralPath].Keys) } }
function Get-ItemPropertyValue([string]$LiteralPath, [string]$Name) { (Read-Fake).reg[$LiteralPath][$Name] }
function New-Item([string]$Path, [switch]$Force) { $s = Read-Fake; $s.reg[$Path] = @{}; Save-Fake $s }
function New-ItemProperty([string]$LiteralPath, [string]$Name, $Value, [string]$PropertyType, [switch]$Force) {
  $s = Read-Fake; $s.reg[$LiteralPath][$Name] = $Value; Save-Fake $s
}
function Remove-ItemProperty([string]$LiteralPath, [string]$Name, [switch]$Force) { $s = Read-Fake; $s.reg[$LiteralPath].Remove($Name); Save-Fake $s }
function Remove-Item([string]$LiteralPath, [switch]$Recurse, [switch]$Force) { $s = Read-Fake; $s.reg.Remove($LiteralPath); Save-Fake $s }
function Set-ExecutionPolicy { }
function Get-LocalUser { [CmdletBinding()] param([string]$Name)
  $u = (Read-Fake).users[$Name]; if ($u) { [pscustomobject]$u } else { Write-Error "no user $Name" } }
function Get-CimInstance([string]$ClassName) { [pscustomobject]@{ UserName = (Read-Fake).console } }
function Add-Type([string]$TypeDefinition) {
  Microsoft.PowerShell.Utility\Add-Type -TypeDefinition @'
using System; using System.IO;
namespace IceSuite { public static class Autologon {
  static string F(string n) { return Environment.GetEnvironmentVariable(n); }
  public static uint Store(string p) { if (F("FAKE_LSA_STATUS") != null) return 0xC0000022; File.WriteAllText(F("FAKE_LSA"), p); return 0; }
  public static uint Clear() { File.Delete(F("FAKE_LSA")); return 0; }
  public static bool CanSignIn(string u, string d, string p) { return p == F("FAKE_GOOD"); }
} }
'@
}
