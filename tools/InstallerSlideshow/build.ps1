$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)
$outDir = Join-Path $repoRoot 'desktop\build\nsis-plugins\x86-unicode'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw "Visual Studio C++ tools not found" }
$vcvars = Join-Path $vsPath 'VC\Auxiliary\Build\vcvars32.bat'
$src = Join-Path $scriptDir 'rsdw_slideshow.cpp'
$outDll = Join-Path $outDir 'rsdw_slideshow.dll'
$objDir = Join-Path $scriptDir 'build'
New-Item -ItemType Directory -Path $objDir -Force | Out-Null

$cmd = "`"$vcvars`" && cl.exe /nologo /std:c++17 /O2 /MT /W3 /EHsc /DUNICODE /D_UNICODE /LD `"$src`" /Fo`"$objDir\\`" /Fe:`"$outDll`" /link /DLL /OPT:REF /OPT:ICF user32.lib gdi32.lib gdiplus.lib"
cmd.exe /c $cmd
if ($LASTEXITCODE -ne 0) { throw "Build failed with exit code $LASTEXITCODE" }

# Clean up import lib/exp next to DLL so only the clean plugin DLL ships in desktop/build/nsis-plugins
foreach ($ext in @('.lib', '.exp')) {
  $f = [System.IO.Path]::ChangeExtension($outDll, $ext)
  if (Test-Path $f) { Remove-Item $f -Force }
}
$info = Get-Item $outDll
Write-Host ("Built {0} ({1:N0} bytes)" -f $info.FullName, $info.Length)
