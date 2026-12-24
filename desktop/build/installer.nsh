; ============================================================================
; RSDW Base Builder — Windows NSIS Installer Custom Bridge & Settings Menu Page
; ============================================================================
; * Auto-detects RuneScape: Dragonwilds (Steam Win64 & Xbox WinGDK) installs
;   and detects whether Settings Menu (ue4ss\Mods\SettingsMenu) is installed.
; * Lets the user choose during Setup:
;     1) Whether to install/update RSDWBuilderBridge (native C++ DLL + sm.json)
;     2) Pak Route:
;        - Settings Menu Route: include bridge /paks inside
;          ue4ss\Mods\RSDWBuilderBridge\paks  (default when SettingsMenu found)
;        - Standard Route: install bridge /paks into Content\Paks\~mods
;          (default when SettingsMenu not found; also selectable anytime)
; * Persists choice to %APPDATA%\RSDWBaseBuilder\installer-prefs.json so the
;   desktop app keeps the exact setting (changeable anytime in Live Game).
; ============================================================================

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  !define MUI_LICENSEPAGE_RADIOBUTTONS
  !define MUI_LICENSEPAGE_RADIOBUTTONS_TEXT_ACCEPT "I Agree — accept the Legal Notice & MIT License terms"
  !define MUI_LICENSEPAGE_RADIOBUTTONS_TEXT_DECLINE "I Disagree — do not accept"
  Var BridgePageDialog
  Var ChkInstallBridge
  Var RadioPakSM
  Var RadioPakStandard
  Var OptInstallBridge
  Var OptPakModeSM
  Var DetectedSMCount
  Var DetectedGameCount
!endif

!macro ProbeGameAndSM GAME_ROOT PLAT
  ${If} ${FileExists} "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\*.*"
    IntOp $DetectedGameCount $DetectedGameCount + 1
    ${If} ${FileExists} "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\SettingsMenu\dlls\main.dll"
      IntOp $DetectedSMCount $DetectedSMCount + 1
    ${ElseIf} ${FileExists} "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\SettingsMenu\enabled.txt"
      IntOp $DetectedSMCount $DetectedSMCount + 1
    ${EndIf}
  ${EndIf}
!macroend

!macro ProbeAllGamesForSM
  StrCpy $DetectedGameCount 0
  StrCpy $DetectedSMCount 0
  !insertmacro ProbeGameAndSM "C:\Program Files (x86)\Steam\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "D:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "E:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "F:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "G:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "H:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "C:\Program Files (x86)\Steam\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "D:\Program Files (x86)\Steam\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "D:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "E:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "F:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64"
  !insertmacro ProbeGameAndSM "C:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
  !insertmacro ProbeGameAndSM "D:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
  !insertmacro ProbeGameAndSM "E:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
  !insertmacro ProbeGameAndSM "F:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
  !insertmacro ProbeGameAndSM "G:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
  !insertmacro ProbeGameAndSM "H:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK"
!macroend

!macro customInit
  StrCpy $OptInstallBridge 1
  !insertmacro ProbeAllGamesForSM
  ${If} $DetectedSMCount > 0
    StrCpy $OptPakModeSM 1
  ${Else}
    StrCpy $OptPakModeSM 0
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom BridgeOptionsPageCreate BridgeOptionsPageLeave

    Function BridgeOptionsPageCreate
      !insertmacro MUI_HEADER_TEXT "Live Game Bridge & Settings Menu Options" "Choose how RSDWBuilderBridge and its companion /paks are installed."
      nsDialogs::Create 1018
      Pop $BridgePageDialog
      ${If} $BridgePageDialog == error
        Abort
      ${EndIf}

      ${If} $DetectedSMCount > 0
        ${NSD_CreateLabel} 0 0 100% 24u "Settings Menu mod was detected in your RuneScape: Dragonwilds UE4SS folder. Including bridge /paks inside the UE4SS mod folder is recommended (you can still choose Standard Paks below or change this later inside the app)."
      ${ElseIf} $DetectedGameCount > 0
        ${NSD_CreateLabel} 0 0 100% 24u "UE4SS was detected, and Settings Menu was not found. Installing bridge /paks into standard Content\Paks\~mods is recommended (you can switch routes anytime inside the app)."
      ${Else}
        ${NSD_CreateLabel} 0 0 100% 24u "Choose your preferred Live Game Bridge pak route. You can also configure or change this anytime in Live Game -> Bridge Settings."
      ${EndIf}
      Pop $0

      ${NSD_CreateCheckbox} 0 32u 100% 14u "Install / Update RSDWBuilderBridge UE4SS mod (native DLL + Settings Menu F6 companion)"
      Pop $ChkInstallBridge
      ${If} $OptInstallBridge == 1
        ${NSD_Check} $ChkInstallBridge
      ${EndIf}

      ${NSD_CreateLabel} 0 54u 100% 12u "Bridge Pak Install Route (RSDWBuilderBridge_P.pak / .utoc / .ucas):"
      Pop $0

      ${NSD_CreateRadioButton} 10u 70u 95% 14u "Settings Menu Route — place /paks inside ue4ss\Mods\RSDWBuilderBridge\paks\"
      Pop $RadioPakSM
      ${NSD_CreateRadioButton} 10u 88u 95% 14u "Standard Route — place /paks inside Content\Paks\~mods\"
      Pop $RadioPakStandard

      ${If} $OptPakModeSM == 1
        ${NSD_Check} $RadioPakSM
      ${Else}
        ${NSD_Check} $RadioPakStandard
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function BridgeOptionsPageLeave
      ${NSD_GetState} $ChkInstallBridge $OptInstallBridge
      ${NSD_GetState} $RadioPakSM $OptPakModeSM
    FunctionEnd
  !endif
!macroend

!macro DeployBridgeToGameRoot GAME_ROOT PLAT TAG
  ${If} $OptInstallBridge == 1
    ; 1. Deploy UE4SS Native C++ Bridge DLL + Settings Menu sm.json into <GAME_ROOT>/Binaries/<PLAT>/ue4ss/Mods/RSDWBuilderBridge
    IfFileExists "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\*.*" 0 skip_dll_${TAG}
      RMDir /r "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\scripts"
      Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls\main.dll"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\app"
      CopyFiles /SILENT /FILESONLY "$INSTDIR\resources\ue4ss-mod\RSDWBuilderBridge\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge"
      CopyFiles /SILENT /FILESONLY "$INSTDIR\resources\ue4ss-mod\RSDWBuilderBridge\dlls\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls"
      CopyFiles /SILENT /FILESONLY "$INSTDIR\resources\ue4ss-mod\RSDWBuilderBridge\app\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\app"

      ; 2. Route bridge /paks cleanly according to installer choice (Settings Menu UE4SS /paks vs Standard Content/Paks/~mods)
      ${If} $OptPakModeSM == 1
        CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.ucas"
        CopyFiles /SILENT /FILESONLY "$INSTDIR\resources\bridge-pak\RSDWBuilderBridge_P.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks"
        ; Remove stale duplicate from Content\Paks\~mods if present
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.ucas"
      ${Else}
        ; Remove stale duplicate from UE4SS bridge /paks if present
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.ucas"
      ${EndIf}
    skip_dll_${TAG}:

    ; Standard route: deploy passive cooked plain pak trio into <GAME_ROOT>/Content/Paks/~mods
    ${If} $OptPakModeSM != 1
      IfFileExists "${GAME_ROOT}\Content\Paks\*.*" 0 skip_pak_${TAG}
        CreateDirectory "${GAME_ROOT}\Content\Paks\~mods"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.ucas"
        CopyFiles /SILENT /FILESONLY "$INSTDIR\resources\bridge-pak\RSDWBuilderBridge_P.*" "${GAME_ROOT}\Content\Paks\~mods"
      skip_pak_${TAG}:
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; Persist the chosen bridgePakMode so RSDW Base Builder inherits the exact installer choice
  CreateDirectory "$APPDATA\RSDWBaseBuilder"
  FileOpen $R9 "$APPDATA\RSDWBaseBuilder\installer-prefs.json" w
  ${If} $OptPakModeSM == 1
    FileWrite $R9 '{"bridgePakMode":"settings_menu"}$\r$\n'
  ${Else}
    FileWrite $R9 '{"bridgePakMode":"standard"}$\r$\n'
  ${EndIf}
  FileClose $R9

  ; Steam installs (Win64) — both "RuneScape Dragonwilds" and "RSDragonwilds" folder names across C:-H:
  !insertmacro DeployBridgeToGameRoot "C:\Program Files (x86)\Steam\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_c"
  !insertmacro DeployBridgeToGameRoot "D:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_d"
  !insertmacro DeployBridgeToGameRoot "E:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_e"
  !insertmacro DeployBridgeToGameRoot "F:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_f"
  !insertmacro DeployBridgeToGameRoot "G:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_g"
  !insertmacro DeployBridgeToGameRoot "H:\SteamLibrary\steamapps\common\RuneScape Dragonwilds\RSDragonwilds" "Win64" "steam_h"
  !insertmacro DeployBridgeToGameRoot "C:\Program Files (x86)\Steam\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64" "steam_rs_c"
  !insertmacro DeployBridgeToGameRoot "D:\Program Files (x86)\Steam\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64" "steam_rs_d1"
  !insertmacro DeployBridgeToGameRoot "D:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64" "steam_rs_d2"
  !insertmacro DeployBridgeToGameRoot "E:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64" "steam_rs_e"
  !insertmacro DeployBridgeToGameRoot "F:\SteamLibrary\steamapps\common\RSDragonwilds\RSDragonwilds" "Win64" "steam_rs_f"

  ; Xbox Game Pass installs (WinGDK) across C:-H:
  !insertmacro DeployBridgeToGameRoot "C:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_c"
  !insertmacro DeployBridgeToGameRoot "D:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_d"
  !insertmacro DeployBridgeToGameRoot "E:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_e"
  !insertmacro DeployBridgeToGameRoot "F:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_f"
  !insertmacro DeployBridgeToGameRoot "G:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_g"
  !insertmacro DeployBridgeToGameRoot "H:\XboxGames\RuneScape- Dragonwilds\Content\RSDragonwilds" "WinGDK" "xbox_h"
!macroend
