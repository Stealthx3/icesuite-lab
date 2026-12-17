# check.ps1 — WS1 gate: each toolchain builds a hello-world. Run in the guest over SSH by win11-dev.sh check.
# Prints one line per toolchain, "ok" or "FAIL", and exits 1 if any failed.
param([string]$QtVersion = '6.8.3')
$ErrorActionPreference = 'Continue'
# sshd keeps the PATH it started with: read the current one from the registry
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$W = 'C:\icesuite-lab\hello'; Remove-Item -Recurse -Force $W -ErrorAction SilentlyContinue; New-Item -ItemType Directory -Force $W | Out-Null
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -products * -latest -property installationPath
$vcvars = "$vs\VC\Auxiliary\Build\vcvars64.bat"
function InVs($cmd) { cmd /c "`"$vcvars`" >nul && $cmd" }
$results = [ordered]@{}

# MSVC
Set-Content "$W\hello.c" '#include <stdio.h>
int main(void){puts("hello");return 0;}'
Push-Location $W; InVs 'cl /nologo hello.c >nul' | Out-Null; $results['msvc'] = ((& "$W\hello.exe") -eq 'hello'); Pop-Location

# Qt 6 (CMake + Ninja from the Build Tools)
New-Item -ItemType Directory -Force "$W\qt" | Out-Null
Set-Content "$W\qt\CMakeLists.txt" 'cmake_minimum_required(VERSION 3.21)
project(hello LANGUAGES CXX)
find_package(Qt6 REQUIRED COMPONENTS Core)
add_executable(hello main.cpp)
target_link_libraries(hello PRIVATE Qt6::Core)'
Set-Content "$W\qt\main.cpp" '#include <QCoreApplication>
#include <cstdio>
int main(int c,char**v){QCoreApplication a(c,v);std::puts("hello");return 0;}'
InVs "cmake -S $W\qt -B $W\qt\b -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH=C:\Qt\$QtVersion\msvc2022_64 >nul && cmake --build $W\qt\b >nul" | Out-Null
$env:Path = "C:\Qt\$QtVersion\msvc2022_64\bin;$env:Path"
$results['qt6'] = ((& "$W\qt\b\hello.exe") -eq 'hello')

# JDK + Gradle
New-Item -ItemType Directory -Force "$W\java\src\main\java" | Out-Null
Set-Content "$W\java\settings.gradle" "rootProject.name = 'hello'"
Set-Content "$W\java\build.gradle" "plugins { id 'application' }`napplication { mainClass = 'Hello' }"
Set-Content "$W\java\src\main\java\Hello.java" 'public class Hello { public static void main(String[] a) { System.out.println("hello"); } }'
Push-Location "$W\java"; $o = gradle -q --no-daemon run 2>$null; Pop-Location
$results['jdk+gradle'] = ($o -contains 'hello')

# Rust (MSVC target)
Push-Location $W; cargo new -q rusthello 2>$null; Pop-Location
Push-Location "$W\rusthello"; $o = cargo run -q 2>$null; Pop-Location
$results['rust-msvc'] = (($o -eq 'Hello, world!') -and ((rustc -vV | Select-String 'host:') -match 'msvc'))

# .NET
Push-Location $W; dotnet new console -o dn -n dn --force 2>$null | Out-Null; Pop-Location
$o = dotnet run --project "$W\dn" 2>$null
$results['dotnet'] = ($o -eq 'Hello, World!')

$bad = 0
foreach ($k in $results.Keys) { $v = if ($results[$k]) { 'ok' } else { $bad++; 'FAIL' }; Write-Output ("{0,-12} {1}" -f $k, $v) }
Write-Output ("windows {0}, build {1}" -f (Get-CimInstance Win32_OperatingSystem).Caption, [Environment]::OSVersion.Version.Build)
exit [int]($bad -gt 0)
