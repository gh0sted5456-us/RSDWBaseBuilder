param(
  [string]$UE = "D:\Program Files\Epic Games\UE_5.6",
  [string]$Retoc = "F:\Projects\TudorBuildingKit\Tools\ThirdParty\retoc\retoc.exe"
)
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..\..")
$outPakDir = Join-Path $repoRoot "desktop\resources\bridge-pak"

# Use physical F:\ work dir for UE 5.6 DDC/Cook scratch (avoids slow/junctioned C: paths)
$workRoot = "F:\BuildCache\RSDWBridgePakCook"
$projDir = Join-Path $workRoot "Proj"
$work = Join-Path $workRoot "work"
foreach ($d in @($projDir, "$projDir\Config", "$projDir\Content\Mods\RSDWBuilderBridge", "$work\temp", "$work\DDC", "$work\user", "$work\shaders", "$work\AppData", "$work\Local", "$work\Zen", "$work\cache", "$work\Cook", "$work\IoInput", $outPakDir)) {
  New-Item -ItemType Directory -Force -Path $d | Out-Null
}

@"
[BridgeLocal]
MinimumDaysToKeepFile=7
Root=(Type=KeyLength, Length=120, Inner=AsyncPut)
AsyncPut=(Type=AsyncPut, Inner=Hierarchy)
Hierarchy=(Type=Hierarchical, Inner=Boot, Inner=Local)
Boot=(Type=Boot, Filename="%GAMEDIR%DerivedDataCache/Boot.ddc", MaxCacheSize=128)
Local=(Type=FileSystem, ReadOnly=false, Clean=false, Flush=false, PurgeTransient=true, DeleteUnused=true, UnusedFileAge=17, FoldersToClean=-1, Path="$($work -replace '\\','/')/DDC")
"@ | Set-Content -Path (Join-Path $projDir "Config\DefaultEngine.ini") -Encoding ASCII

Copy-Item (Join-Path $scriptDir "RSDWBridgeCook.uproject") (Join-Path $projDir "RSDWBridgeCook.uproject") -Force
Copy-Item (Join-Path $scriptDir "create_bp.py") (Join-Path $projDir "create_bp.py") -Force

$env:TEMP = $env:TMP = $env:TMPDIR = "$work\temp"
$env:LOCALAPPDATA = "$work\Local"
$env:APPDATA = "$work\AppData"
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:PYTHONPYCACHEPREFIX = "$work\cache"
$env:UE_SHADER_WORKING_DIR = "$work\shaders"
${env:UE-LocalDataCachePath} = "$work\DDC"
${env:UE-SharedDataCachePath} = "None"
${env:UE-ZenDataPath} = "$work\Zen"

$editor = Join-Path $UE "Engine\Binaries\Win64\UnrealEditor-Cmd.exe"
if (!(Test-Path $editor)) { throw "UnrealEditor-Cmd.exe not found at $editor" }
if (!(Test-Path $Retoc)) { throw "retoc.exe not found at $Retoc" }

$uproj = Join-Path $projDir "RSDWBridgeCook.uproject"
$flags = @(
  "-NoP4", "-nullrhi", "-unattended", "-nosplash", "-NoSound", "-NoAnalytics",
  "-NoCrashDialog", "-NoShaderWorkerDebugInfo", "-NoZenAutoLaunch", "-ddc=BridgeLocal",
  "-UserDir=$work\user", "-stdout", "-FullStdOutLogOutput"
)

Write-Host "[1/3] Creating passive BPFL_RSDWBuilderBridge & BP_RSDWBuilderBridge in UE 5.6.1..."
& $editor $uproj -run=pythonscript "-script=$projDir\create_bp.py" -NoShaderCompile @flags "-AbsLog=$work\create.log" *> "$work\create-console.log"
if ($LASTEXITCODE -ne 0 -or !(Select-String -Path "$work\create-console.log" -Pattern "BRIDGE_BP_CREATE_OK" -Quiet)) {
  Get-Content "$work\create-console.log" -Tail 40
  throw "UE 5.6 Blueprint creation failed (exit $LASTEXITCODE)"
}

Write-Host "[2/3] Cooking /Game/Mods/RSDWBuilderBridge packages for Windows..."
$pkgs = "/Game/Mods/RSDWBuilderBridge/BPFL_RSDWBuilderBridge+/Game/Mods/RSDWBuilderBridge/BP_RSDWBuilderBridge"
& $editor $uproj -run=Cook -TargetPlatform=Windows "-PACKAGE=$pkgs" -cooksinglepackagenorefs -CookSkipRequests -SkipHardReferences -SkipSoftReferences "-OutputDir=$work\Cook\[Platform]" @flags "-AbsLog=$work\cook.log" *> "$work\cook-console.log"
if ($LASTEXITCODE -ne 0) {
  Get-Content "$work\cook-console.log" -Tail 40
  throw "UE 5.6 Cook failed (exit $LASTEXITCODE)"
}

$cookedSrc = "$work\Cook\Windows\RSDWBridgeCook\Content\Mods\RSDWBuilderBridge"
if (!(Test-Path "$cookedSrc\BPFL_RSDWBuilderBridge.uasset")) {
  throw "Expected cooked asset missing at $cookedSrc"
}

Write-Host "[3/3] Packing IoStore .pak/.utoc/.ucas via retoc.exe (UE5_6)..."
$ioMount = "$work\IoInput\RSDragonwilds\Content\Mods\RSDWBuilderBridge"
if (Test-Path "$work\IoInput") { Remove-Item "$work\IoInput" -Recurse -Force }
New-Item -ItemType Directory -Force -Path $ioMount | Out-Null
Copy-Item "$cookedSrc\*" $ioMount -Force

$outUtoc = Join-Path $outPakDir "RSDWBuilderBridge_P.utoc"
& $Retoc to-zen --version UE5_6 "$work\IoInput" $outUtoc
if ($LASTEXITCODE -ne 0) { throw "retoc to-zen failed" }

& $Retoc verify $outUtoc
if ($LASTEXITCODE -ne 0) { throw "retoc verify failed" }

Write-Host "=== Cooked & Verified Plain Pak Trio ==="
& $Retoc list --path $outUtoc
Get-ChildItem $outPakDir -Filter "RSDWBuilderBridge_P.*" | Select-Object Name, Length, LastWriteTime
