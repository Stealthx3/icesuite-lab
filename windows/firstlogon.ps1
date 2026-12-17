# firstlogon.ps1 — runs once at the lab account's first logon, from the answer-file disc.
# Installs the virtio guest tools, enables OpenSSH Server with the host's public key, keeps the guest awake,
# and writes C:\icesuite-lab\firstlogon.done for windows/win11-dev.sh to wait on.
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force C:\icesuite-lab | Out-Null
Start-Transcript C:\icesuite-lab\firstlogon.log
$me = Split-Path -Parent $MyInvocation.MyCommand.Path
$virtio = Get-PSDrive -PSProvider FileSystem | Where-Object { Test-Path (Join-Path $_.Root 'virtio-win-guest-tools.exe') } | Select-Object -First 1
if ($virtio) { Start-Process -Wait (Join-Path $virtio.Root 'virtio-win-guest-tools.exe') -ArgumentList '/install','/quiet','/norestart' }
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
Set-Service sshd -StartupType Automatic; Start-Service sshd
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -PropertyType String -Force | Out-Null
$keys = 'C:\ProgramData\ssh\administrators_authorized_keys'
Copy-Item (Join-Path $me 'host_key.pub') $keys -Force
icacls $keys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null
if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
}
powercfg /change standby-timeout-ac 0; powercfg /change monitor-timeout-ac 0; powercfg /hibernate off
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS PBUTTONACTION 3; powercfg /setactive SCHEME_CURRENT   # power button = shut down
Set-NetConnectionProfile -NetworkCategory Private -ErrorAction SilentlyContinue
Set-Content C:\icesuite-lab\firstlogon.done (Get-Date -Format o)
Stop-Transcript
