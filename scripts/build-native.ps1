param([string]$OutputDirectory = "build/native")
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$compiler = if ($env:CXX) { $env:CXX } elseif (Get-Command g++ -ErrorAction SilentlyContinue) { 'g++' } elseif (Test-Path 'D:/mingw64/bin/g++.exe') { 'D:/mingw64/bin/g++.exe' } else { throw 'Install x64 MinGW-w64 and add g++ to PATH, or set CXX.' }
if (Test-Path $compiler) { $env:Path = (Split-Path $compiler) + ';' + $env:Path }
New-Item -Force -ItemType Directory $OutputDirectory | Out-Null
& $compiler -std=c++17 -O2 -Wall -municode -static packages/native-windows/audio.cpp -o (Join-Path $OutputDirectory lianbo-audio.exe) -lole32 -luuid -lmmdevapi -lpropsys -ldwmapi -lpdh
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $compiler -std=c++17 -O2 -Wall -municode -static packages/native-windows/video.cpp -o (Join-Path $OutputDirectory lianbo-video.exe) -ld3d11 -ldxgi -lruntimeobject -lole32 -luuid
exit $LASTEXITCODE
