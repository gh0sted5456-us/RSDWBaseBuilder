$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..\..")
$buildDir = Join-Path $scriptDir "build"
$outDllDir = Join-Path $repoRoot "desktop\resources\ue4ss-mod\RSDWBuilderBridge\dlls"
$outDll = Join-Path $outDllDir "main.dll"

$ue4ssDllCandidates = @(
  "D:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds\Binaries\WinGDK\ue4ss\UE4SS.dll",
  "C:\Program Files (x86)\Steam\steamapps\common\RuneScape Dragonwilds\RSDragonwilds\Binaries\Win64\ue4ss\UE4SS.dll",
  "D:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds\Binaries\Win64\ue4ss\UE4SS.dll"
)
$ue4ssDll = $ue4ssDllCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $ue4ssDll) { throw "Could not locate UE4SS.dll to generate import library." }

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsRoot = & $vswhere -latest -products * -property installationPath
if (-not $vsRoot) { throw "Visual Studio with MSVC C++ build tools not found." }
$vcvars = Join-Path $vsRoot "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path $vcvars)) { throw "vcvars64.bat not found at $vcvars" }

New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path $outDllDir | Out-Null

# Step 1: Generate UE4SS.def from UE4SS.dll exports (using cmd/vcvars64 so dumpbin & lib are on PATH)
$defPath = Join-Path $buildDir "UE4SS.def"
$libPath = Join-Path $buildDir "UE4SS.lib"
$exportsTxt = Join-Path $buildDir "ue4ss_exports.txt"

$genCmd = "`"$vcvars`" >nul && dumpbin /EXPORTS `"$ue4ssDll`" > `"$exportsTxt`""
cmd.exe /c $genCmd
if ($LASTEXITCODE -ne 0) { throw "dumpbin /EXPORTS failed" }

$defLines = @("LIBRARY UE4SS.dll", "EXPORTS")
foreach ($line in Get-Content $exportsTxt) {
  if ($line -match "^\s*\d+\s+[0-9A-Fa-f]+\s+[0-9A-Fa-f]+\s+(\S+)") {
    $sym = $Matches[1]
    if ($sym -notmatch "^\[") {
      $defLines += "    $sym"
    }
  }
}
Set-Content -Path $defPath -Value $defLines -Encoding ASCII
Write-Host "Generated $defPath with $($defLines.Count - 2) exports from $ue4ssDll"

# Step 2: Build UE4SS.lib & compile main.cpp -> main.dll (Release x64 /MD matching UE4SS Game__Shipping__Win64)
$cppPath = Join-Path $scriptDir "main.cpp"
$objPath = Join-Path $buildDir "main.obj"
$buildCmd = "`"$vcvars`" >nul && lib /nologo /MACHINE:X64 /DEF:`"$defPath`" /OUT:`"$libPath`" && cl /nologo /std:c++20 /O2 /MD /EHsc /W3 /LD `"$cppPath`" /Fo`"$objPath`" /Fe`"$outDll`" /link /nologo `"$libPath`" ws2_32.lib"
cmd.exe /c $buildCmd
if ($LASTEXITCODE -ne 0) { throw "MSVC build failed with exit code $LASTEXITCODE" }
Remove-Item (Join-Path $outDllDir "main.lib"), (Join-Path $outDllDir "main.exp") -ErrorAction SilentlyContinue

Write-Host "Built native zero-polling bridge DLL: $outDll"
Get-Item $outDll | Select-Object FullName, Length, LastWriteTime
