# provision.ps1 — the IceSuite Windows toolchains, run in the guest over SSH by windows/win11-dev.sh provision.
# MSVC (Visual Studio Build Tools, C++ workload with CMake and Ninja), Qt 6 for MSVC (aqtinstall), a JDK and
# Gradle, Rust with the MSVC target, the .NET SDKs. Idempotent: each step skips what is already there.
param(
  [string]$QtVersion = '6.8.3',
  [string]$Jdk = '21',
  [string]$GradleVersion = '8.14.3',
  [string]$DotnetChannels = '10.0,9.0'   # one string: powershell -File turns 10.0,9.0 into numbers
)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$T = 'C:\icesuite-lab\dl'; New-Item -ItemType Directory -Force $T | Out-Null
function Get-File($url, $out) { if (-not (Test-Path $out)) { Invoke-WebRequest -UseBasicParsing $url -OutFile $out } ; $out }
function Add-Path($dir) {
  $p = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (($p -split ';') -notcontains $dir) { [Environment]::SetEnvironmentVariable('Path', "$p;$dir", 'Machine') }
  if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$env:Path;$dir" }
}
function Step($name) { Write-Host "provision: $name" }

Step 'MSVC (Visual Studio 2022 Build Tools, C++ workload)'
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not ((Test-Path $vswhere) -and (& $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath))) {
  $bt = Get-File 'https://aka.ms/vs/17/release/vs_BuildTools.exe' "$T\vs_BuildTools.exe"
  $p = Start-Process -Wait -PassThru $bt -ArgumentList '--quiet','--wait','--norestart','--nocache',
    '--add','Microsoft.VisualStudio.Workload.VCTools','--includeRecommended',
    '--add','Microsoft.VisualStudio.Component.VC.CMake.Project'
  if ($p.ExitCode -notin 0, 3010) { throw "Build Tools installer exit $($p.ExitCode)" }
}

Step 'Python (for aqtinstall)'
if (-not (Test-Path 'C:\Program Files\Python313\python.exe')) {
  # the newest 3.13.x that has a Windows installer
  $idx = (Invoke-WebRequest -UseBasicParsing 'https://www.python.org/ftp/python/').Links.href | Where-Object { $_ -match '^3\.13\.\d+/$' } |
    ForEach-Object { [version]$_.TrimEnd('/') } | Sort-Object -Descending
  $url = $null
  foreach ($v in $idx) { $u = "https://www.python.org/ftp/python/$v/python-$v-amd64.exe"; try { Invoke-WebRequest -UseBasicParsing -Method Head $u | Out-Null; $url = $u; break } catch {} }
  if (-not $url) { throw 'no Python 3.13 installer found' }
  $py = Get-File $url "$T\python.exe"
  Start-Process -Wait $py -ArgumentList '/quiet','InstallAllUsers=1','PrependPath=1','Include_test=0'
}
$python = 'C:\Program Files\Python313\python.exe'

Step "Qt $QtVersion for MSVC 2022 (aqtinstall)"
if (-not (Test-Path "C:\Qt\$QtVersion\msvc2022_64\bin\qmake.exe")) {
  & $python -m pip install --quiet --upgrade aqtinstall
  & $python -m aqt install-qt windows desktop $QtVersion win64_msvc2022_64 --outputdir C:\Qt
}
[Environment]::SetEnvironmentVariable('Qt6_DIR', "C:\Qt\$QtVersion\msvc2022_64", 'Machine')

Step "JDK $Jdk (Microsoft Build of OpenJDK) and Gradle $GradleVersion"
if (-not (Get-ChildItem 'C:\Program Files\Microsoft' -Filter "jdk-$Jdk*" -ErrorAction SilentlyContinue)) {
  $msi = Get-File "https://aka.ms/download-jdk/microsoft-jdk-$Jdk-windows-x64.msi" "$T\jdk.msi"
  Start-Process -Wait msiexec -ArgumentList '/i', $msi, '/quiet', 'ADDLOCAL=FeatureMain,FeatureEnvironment,FeatureJarFileRunWith,FeatureJavaHome'
}
if (-not (Test-Path "C:\Gradle\gradle-$GradleVersion\bin\gradle.bat")) {
  $zip = Get-File "https://services.gradle.org/distributions/gradle-$GradleVersion-bin.zip" "$T\gradle.zip"
  $want = (Get-Content -Raw (Get-File "https://services.gradle.org/distributions/gradle-$GradleVersion-bin.zip.sha256" "$T\gradle.sha256")).Trim()
  if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $want) { throw 'Gradle checksum mismatch' }
  Expand-Archive $zip C:\Gradle -Force
}
Add-Path "C:\Gradle\gradle-$GradleVersion\bin"

Step 'Rust (rustup, x86_64-pc-windows-msvc)'
if (-not (Test-Path "$env:USERPROFILE\.cargo\bin\cargo.exe")) {
  $ri = Get-File 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' "$T\rustup-init.exe"
  Start-Process -Wait $ri -ArgumentList '-y','--default-host','x86_64-pc-windows-msvc','--profile','minimal','--component','clippy,rustfmt'
}
Add-Path "$env:USERPROFILE\.cargo\bin"

$channels = $DotnetChannels -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }
Step ".NET SDKs ($($channels -join ', '))"
$di = Get-File 'https://dot.net/v1/dotnet-install.ps1' "$T\dotnet-install.ps1"
foreach ($ch in $channels) { & $di -Channel $ch -InstallDir 'C:\Program Files\dotnet' | Out-Null }
Add-Path 'C:\Program Files\dotnet'
[Environment]::SetEnvironmentVariable('DOTNET_CLI_TELEMETRY_OPTOUT', '1', 'Machine')

Set-Content C:\icesuite-lab\provision.done (Get-Date -Format o)
Write-Host 'provision: done'
