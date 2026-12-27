; ============================================================================
; RSDW Base Builder — Stylized Interactive Windows NSIS Setup
; ============================================================================
; * Branded dark-gold sidebar & header graphics (installerSidebar.bmp / Header)
; * Pre-install GitHub version check (skipped on /S silent or --updated):
;     - Checks GitHub Releases for a newer Desktop App installer; offers Yes/No
;       to download & run the newer version instead of installing an older copy.
;     - Checks GitHub Releases for a newer standalone Companion Mod
;       (RSDW-Companion-Mod-v*.zip) so the Companion can update independently!
; * Single Terms & Conditions page (guarded against UAC inner-instance replay
;   so License NEVER appears twice!).
; * Interactive Companion & Bridge Options page with live toggle state,
;   detected Steam / Xbox Game Pass / Settings Menu summary, and pak routing.
; ============================================================================

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  !define COMPANION_BUNDLED_VER "3.0.10"
  !addplugindir /x86-unicode "${PROJECT_DIR}\build\nsis-plugins\x86-unicode"

  ; Reserve Nexus gallery slideshow assets at front of datablock for instant show
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slides.txt"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_01.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_02.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_03.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_04.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_05.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_06.jpg"
  ReserveFile "${PROJECT_DIR}\build\installer-slides\slide_07.jpg"

  ; Stylized MUI2 Welcome, License & Finish copy (MUI_HEADERIMAGE_RIGHT is set by electron-builder)
  !define MUI_WELCOMEPAGE_TITLE "RSDW Base Builder v${VERSION}"
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TEXT "Welcome to the RSDW Base Builder Studio Setup.$\r$\n$\r$\nThis wizard installs the offline 3D Base Builder, mod kit extractor, and optional UE4SS + Settings Menu (F6) Companion Mod for RuneScape: Dragonwilds.$\r$\n$\r$\nClick Next to review the license and configure your install."

  !define MUI_LICENSEPAGE_TEXT_TOP "Review the Legal Notice & MIT License before continuing."
  !define MUI_LICENSEPAGE_TEXT_BOTTOM "You must accept the attribution and license terms to install RSDW Base Builder."
  !define MUI_LICENSEPAGE_RADIOBUTTONS
  !define MUI_LICENSEPAGE_RADIOBUTTONS_TEXT_ACCEPT "I Agree - accept the Legal Notice & MIT License"
  !define MUI_LICENSEPAGE_RADIOBUTTONS_TEXT_DECLINE "I Disagree - cancel installation"

  !define MUI_FINISHPAGE_TITLE "RSDW Base Builder is Ready"
  !define MUI_FINISHPAGE_TEXT "RSDW Base Builder v${VERSION} has been installed.$\r$\n$\r$\nYou can change directories, Companion pak routes, or check for independent Companion Mod updates anytime inside Settings."

  Var BridgePageDialog
  Var ChkInstallBridge
  Var ChkOnlineCompanion
  Var RadioPakSM
  Var RadioPakStandard
  Var LblPakHeader
  Var OptInstallBridge
  Var OptPakModeSM
  Var OptUseOnlineCompanion
  Var DetectedSMCount
  Var DetectedGameCount
  Var GhAppVer
  Var GhAppUrl
  Var GhAppNewer
  Var GhCompVer
  Var GhCompUrl
  Var GhCompNewer
  Var CompanionSrcDir
  Var CompanionPakSrcDir
  Var PrivacyPageDialog
  Var CmbPrivacyRegion
  Var TxtPrivacyNotice
  Var ChkEnableOnline
  Var ChkEnableLan
  Var ChkAckPrivacy
  Var OptEnableOnline
  Var OptEnableLan
  Var OptAckPrivacy
  Var PrivacyRegionCode
  Var DetectedCountryCode
!endif

!macro DetectWindowsPrivacyRegion
  StrCpy $DetectedCountryCode ""
  StrCpy $PrivacyRegionCode "INTL"
  ReadRegStr $DetectedCountryCode HKCU "Control Panel\International\Geo" "Name"
  ${If} $DetectedCountryCode == ""
    ReadRegStr $0 HKCU "Control Panel\International" "LocaleName"
    ; Extract trailing 2 chars from e.g. en-US, fr-CA, de-DE
    StrLen $1 $0
    ${If} $1 >= 2
      IntOp $2 $1 - 2
      StrCpy $DetectedCountryCode $0 2 $2
    ${EndIf}
  ${EndIf}

  ${If} $DetectedCountryCode == "CA"
    StrCpy $PrivacyRegionCode "CA"
  ${ElseIf} $DetectedCountryCode == "US"
  ${OrIf} $DetectedCountryCode == "MX"
  ${OrIf} $DetectedCountryCode == "PR"
    StrCpy $PrivacyRegionCode "NA"
  ${ElseIf} $DetectedCountryCode == "GB"
  ${OrIf} $DetectedCountryCode == "UK"
  ${OrIf} $DetectedCountryCode == "DE"
  ${OrIf} $DetectedCountryCode == "FR"
  ${OrIf} $DetectedCountryCode == "ES"
  ${OrIf} $DetectedCountryCode == "IT"
  ${OrIf} $DetectedCountryCode == "NL"
  ${OrIf} $DetectedCountryCode == "BE"
  ${OrIf} $DetectedCountryCode == "AT"
  ${OrIf} $DetectedCountryCode == "SE"
  ${OrIf} $DetectedCountryCode == "PL"
  ${OrIf} $DetectedCountryCode == "IE"
  ${OrIf} $DetectedCountryCode == "FI"
  ${OrIf} $DetectedCountryCode == "DK"
  ${OrIf} $DetectedCountryCode == "NO"
  ${OrIf} $DetectedCountryCode == "PT"
  ${OrIf} $DetectedCountryCode == "CZ"
  ${OrIf} $DetectedCountryCode == "HU"
  ${OrIf} $DetectedCountryCode == "RO"
  ${OrIf} $DetectedCountryCode == "BG"
  ${OrIf} $DetectedCountryCode == "GR"
  ${OrIf} $DetectedCountryCode == "HR"
  ${OrIf} $DetectedCountryCode == "SK"
  ${OrIf} $DetectedCountryCode == "SI"
  ${OrIf} $DetectedCountryCode == "LT"
  ${OrIf} $DetectedCountryCode == "LV"
  ${OrIf} $DetectedCountryCode == "EE"
  ${OrIf} $DetectedCountryCode == "LU"
  ${OrIf} $DetectedCountryCode == "MT"
  ${OrIf} $DetectedCountryCode == "CY"
  ${OrIf} $DetectedCountryCode == "IS"
  ${OrIf} $DetectedCountryCode == "LI"
  ${OrIf} $DetectedCountryCode == "CH"
    StrCpy $PrivacyRegionCode "EU"
  ${Else}
    StrCpy $PrivacyRegionCode "INTL"
  ${EndIf}
!macroend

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
  !ifndef BUILD_UNINSTALLER
    InitPluginsDir
    StrCpy $OptInstallBridge 1
    StrCpy $OptUseOnlineCompanion 0
    StrCpy $GhAppVer ""
    StrCpy $GhAppUrl ""
    StrCpy $GhAppNewer "0"
    StrCpy $GhCompVer ""
    StrCpy $GhCompUrl ""
    StrCpy $GhCompNewer "0"

    !insertmacro DetectWindowsPrivacyRegion
    ; Strict opt-in defaults for EU/UK (GDPR) and Canada (PIPEDA / Law 25); opt-in checked for NA/INTL
    ${If} $PrivacyRegionCode == "EU"
    ${OrIf} $PrivacyRegionCode == "CA"
      StrCpy $OptEnableOnline 0
    ${Else}
      StrCpy $OptEnableOnline 1
    ${EndIf}
    StrCpy $OptEnableLan 1
    StrCpy $OptAckPrivacy 0

    !insertmacro ProbeAllGamesForSM
    ${If} $DetectedSMCount > 0
      StrCpy $OptPakModeSM 1
    ${Else}
      StrCpy $OptPakModeSM 0
    ${EndIf}

    ; Check GitHub Releases once on interactive, non-updated outer startup (4s timeout, silent offline fallback)
    ${IfNot} ${Silent}
      ${IfNot} ${isUpdated}
        ${IfNot} ${UAC_IsInnerInstance}
          Delete "$TEMP\rsdw_setup_gh.ini"
          FileOpen $R8 "$PLUGINSDIR\gh_check.ps1" w
          FileWrite $R8 "$$ErrorActionPreference='SilentlyContinue'$\r$\n"
          FileWrite $R8 "function CmpVer([string]$$a,[string]$$b){$$pa=($$a -replace '^v','') -split '\.';$$pb=($$b -replace '^v','') -split '\.';for($$i=0;$$i -lt 3;$$i++){$$x=0;$$y=0;[int]::TryParse($$pa[$$i],[ref]$$x)|Out-Null;[int]::TryParse($$pb[$$i],[ref]$$y)|Out-Null;if($$x -gt $$y){return 1};if($$x -lt $$y){return -1}};return 0}$\r$\n"
          FileWrite $R8 "try{$\r$\n"
          FileWrite $R8 "  $$rels=Invoke-RestMethod -Uri 'https://api.github.com/repos/gh0sted5456-us/RSDWBaseBuilder/releases?per_page=12' -Headers @{'User-Agent'='RSDWSetup'} -TimeoutSec 4$\r$\n"
          FileWrite $R8 "  $$av='';$$au='';$$cv='';$$cu=''$\r$\n"
          FileWrite $R8 "  foreach($$r in $$rels){$\r$\n"
          FileWrite $R8 "    if($$r.draft -or $$r.prerelease){continue}$\r$\n"
          FileWrite $R8 "    if($$r.tag_name -match '^v(\d+\.\d+\.\d+)$$'){$\r$\n"
          FileWrite $R8 "      $$v=$$Matches[1];$$a=$$r.assets|Where-Object{$$_.name -like 'RSDW-Base-Builder-Setup-*.exe'}|Select-Object -First 1$\r$\n"
          FileWrite $R8 "      if($$a -and ($$av -eq '' -or (CmpVer $$v $$av) -gt 0)){$$av=$$v;$$au=$$a.browser_download_url}$\r$\n"
          FileWrite $R8 "    }$\r$\n"
          FileWrite $R8 "    $$ca=$$r.assets|Where-Object{$$_.name -match '^RSDW-Companion-Mod-v?(\d+\.\d+\.\d+)\.zip$$'}|Select-Object -First 1$\r$\n"
          FileWrite $R8 "    if($$ca -and $$ca.name -match '(\d+\.\d+\.\d+)'){$\r$\n"
          FileWrite $R8 "      $$v=$$Matches[1]$\r$\n"
          FileWrite $R8 "      if($$cv -eq '' -or (CmpVer $$v $$cv) -gt 0){$$cv=$$v;$$cu=$$ca.browser_download_url}$\r$\n"
          FileWrite $R8 "    }$\r$\n"
          FileWrite $R8 "  }$\r$\n"
          FileWrite $R8 "  $$an=if($$av -and (CmpVer $$av '${VERSION}') -gt 0){'1'}else{'0'}$\r$\n"
          FileWrite $R8 "  $$cn=if($$cv -and (CmpVer $$cv '${COMPANION_BUNDLED_VER}') -gt 0){'1'}else{'0'}$\r$\n"
          FileWrite $R8 "  Set-Content -Path '$TEMP\rsdw_setup_gh.ini' -Value @('[gh]',$\"app_ver=$$av$\",$\"app_url=$$au$\",$\"app_newer=$$an$\",$\"comp_ver=$$cv$\",$\"comp_url=$$cu$\",$\"comp_newer=$$cn$\") -Encoding ASCII$\r$\n"
          FileWrite $R8 "}catch{}$\r$\n"
          FileClose $R8

          nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\gh_check.ps1"'
          Pop $0
          Pop $1

          ReadINIStr $GhAppVer "$TEMP\rsdw_setup_gh.ini" "gh" "app_ver"
          ReadINIStr $GhAppUrl "$TEMP\rsdw_setup_gh.ini" "gh" "app_url"
          ReadINIStr $GhAppNewer "$TEMP\rsdw_setup_gh.ini" "gh" "app_newer"
          ReadINIStr $GhCompVer "$TEMP\rsdw_setup_gh.ini" "gh" "comp_ver"
          ReadINIStr $GhCompUrl "$TEMP\rsdw_setup_gh.ini" "gh" "comp_url"
          ReadINIStr $GhCompNewer "$TEMP\rsdw_setup_gh.ini" "gh" "comp_newer"

          ${If} $GhCompNewer == "1"
            StrCpy $OptUseOnlineCompanion 1
          ${EndIf}

          ${If} $GhAppNewer == "1"
            ${AndIf} $GhAppUrl != ""
            MessageBox MB_YESNO|MB_ICONQUESTION|MB_TOPMOST \
              "A newer version of RSDW Base Builder (v$GhAppVer) is available on GitHub.$\r$\nThis installer is v${VERSION}.$\r$\n$\r$\nDownload and run v$GhAppVer now?$\r$\n(Choose No to continue installing v${VERSION}.)" \
              IDYES dl_newer_app IDNO skip_newer_app
            dl_newer_app:
              FileOpen $R8 "$PLUGINSDIR\gh_dl_app.ps1" w
              FileWrite $R8 "Write-Host 'Downloading RSDW Base Builder v$GhAppVer from GitHub...' -ForegroundColor Yellow$\r$\n"
              FileWrite $R8 "$$dest = Join-Path $$env:TEMP 'RSDW-Base-Builder-Setup-$GhAppVer.exe'$\r$\n"
              FileWrite $R8 "Invoke-WebRequest -Uri '$GhAppUrl' -OutFile $$dest -UseBasicParsing$\r$\n"
              FileWrite $R8 "if(Test-Path $$dest){ Start-Process -FilePath $$dest }$\r$\n"
              FileClose $R8
              ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\gh_dl_app.ps1"'
              Quit
            skip_newer_app:
          ${EndIf}
        ${Else}
          ; Inner elevated UAC instance: inherit cached GitHub companion info without re-fetching or re-prompting!
          ReadINIStr $GhCompVer "$TEMP\rsdw_setup_gh.ini" "gh" "comp_ver"
          ReadINIStr $GhCompUrl "$TEMP\rsdw_setup_gh.ini" "gh" "comp_url"
          ReadINIStr $GhCompNewer "$TEMP\rsdw_setup_gh.ini" "gh" "comp_newer"
          ${If} $GhCompNewer == "1"
            StrCpy $OptUseOnlineCompanion 1
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
!macroend

; ============================================================================
; Single Welcome + Single License Page (NEVER shown twice on UAC elevation!)
; ============================================================================
!macro customWelcomePage
  !ifndef BUILD_UNINSTALLER
    Function SkipOnInnerOrUpdated
      ${If} ${UAC_IsInnerInstance}
        Abort
      ${EndIf}
      ${If} ${isUpdated}
        Abort
      ${EndIf}
    FunctionEnd

    !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipOnInnerOrUpdated
    !insertmacro MUI_PAGE_WELCOME

    !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipOnInnerOrUpdated
    !insertmacro MUI_PAGE_LICENSE "${PROJECT_DIR}\build\LICENSE.txt"

    Page custom PrivacyOnlinePageCreate PrivacyOnlinePageLeave

    Function UpdatePrivacyNoticeText
      ${NSD_GetText} $CmbPrivacyRegion $0
      ${If} $0 == "Canada (PIPEDA / Quebec Law 25)"
        StrCpy $PrivacyRegionCode "CA"
        SendMessage $TxtPrivacyNotice ${WM_SETTEXT} 0 "STR:CANADA PRIVACY NOTICE (PIPEDA & Quebec Law 25):$\r$\n$\r$\nRSDW Base Builder is a local-first studio with ZERO telemetry, ZERO ads, and ZERO third-party tracking. Your projects and caches remain on your PC.$\r$\n$\r$\nEnabling Online Features (GitHub updates, Nexus/RSDWBuilds feeds, public IP display for Project Rooms) is strictly optional and requires your express opt-in below. You can withdraw consent or disable Online/LAN features anytime in Settings, and delete all local data by removing %APPDATA%\RSDWBaseBuilder."
      ${ElseIf} $0 == "European Union / EEA / UK (GDPR)"
        StrCpy $PrivacyRegionCode "EU"
        SendMessage $TxtPrivacyNotice ${WM_SETTEXT} 0 "STR:EU / UK GDPR PRIVACY NOTICE (Art. 6 & Art. 13):$\r$\n$\r$\nRSDW Base Builder operates locally by default with ZERO telemetry, ZERO cookies, and ZERO tracking servers.$\r$\n$\r$\nUnder GDPR Art. 6(1)(a), optional Online Features (GitHub updates, Nexus/RSDWBuilds catalog, api.ipify.org public IP lookup for Public Project Rooms) remain OFF unless you explicitly check the box below. Direct P2P Project Rooms share only your chosen display name and build data directly with connected peers. Withdraw consent anytime in Settings; uninstall + delete %APPDATA%\RSDWBaseBuilder to erase all local data."
      ${ElseIf} $0 == "United States / North America (CCPA / CPRA)"
        StrCpy $PrivacyRegionCode "NA"
        SendMessage $TxtPrivacyNotice ${WM_SETTEXT} 0 "STR:NORTH AMERICA PRIVACY NOTICE (US CCPA / CPRA):$\r$\n$\r$\nRSDW Base Builder is a local-first desktop app with ZERO telemetry, ZERO analytics, and NO sale or sharing of personal information. Projects, presets, and mod kits are stored locally on your PC.$\r$\n$\r$\nWhen Online Features are enabled, the app connects only on demand to GitHub Releases (updates), Nexus Mods / RSDWBuilds (community catalog), and api.ipify.org (to display your public IP when hosting Public Project Rooms). Toggle Online Features OFF anytime in Settings."
      ${Else}
        StrCpy $PrivacyRegionCode "INTL"
        SendMessage $TxtPrivacyNotice ${WM_SETTEXT} 0 "STR:INTERNATIONAL PRIVACY NOTICE:$\r$\n$\r$\nRSDW Base Builder runs locally on your computer with ZERO telemetry, ZERO ads, and ZERO tracking. Optional Online Features connect only on demand to GitHub Releases, Nexus Mods / RSDWBuilds, and api.ipify.org when enabled, and can be toggled OFF anytime inside Settings."
      ${EndIf}
    FunctionEnd

    Function PrivacyOnlinePageCreate
      ${If} ${UAC_IsInnerInstance}
        Abort
      ${EndIf}
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Regional Privacy Notice & Online Features" "Region-compliant privacy disclosure (NA / CA / EU) and network options."
      nsDialogs::Create 1018
      Pop $PrivacyPageDialog
      ${If} $PrivacyPageDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 0 38% 12u "Detected Region ($DetectedCountryCode):"
      Pop $0
      ${NSD_CreateDropList} 40% 0 60% 60u ""
      Pop $CmbPrivacyRegion
      ${NSD_CB_AddString} $CmbPrivacyRegion "United States / North America (CCPA / CPRA)"
      ${NSD_CB_AddString} $CmbPrivacyRegion "Canada (PIPEDA / Quebec Law 25)"
      ${NSD_CB_AddString} $CmbPrivacyRegion "European Union / EEA / UK (GDPR)"
      ${NSD_CB_AddString} $CmbPrivacyRegion "Other / International"

      ${If} $PrivacyRegionCode == "CA"
        ${NSD_CB_SelectString} $CmbPrivacyRegion "Canada (PIPEDA / Quebec Law 25)"
      ${ElseIf} $PrivacyRegionCode == "EU"
        ${NSD_CB_SelectString} $CmbPrivacyRegion "European Union / EEA / UK (GDPR)"
      ${ElseIf} $PrivacyRegionCode == "NA"
        ${NSD_CB_SelectString} $CmbPrivacyRegion "United States / North America (CCPA / CPRA)"
      ${Else}
        ${NSD_CB_SelectString} $CmbPrivacyRegion "Other / International"
      ${EndIf}
      ${NSD_OnChange} $CmbPrivacyRegion UpdatePrivacyNoticeText

      nsDialogs::CreateControl EDIT ${DEFAULT_STYLES}|${WS_TABSTOP}|${ES_MULTILINE}|${ES_READONLY}|${WS_VSCROLL} ${WS_EX_CLIENTEDGE} 0 18u 100% 64u ""
      Pop $TxtPrivacyNotice
      Call UpdatePrivacyNoticeText

      ${NSD_CreateCheckbox} 0 88u 100% 14u "Enable Online Features (Public Project Rooms, GitHub Updates & Community Catalog)"
      Pop $ChkEnableOnline
      ${If} $OptEnableOnline == 1
        ${NSD_Check} $ChkEnableOnline
      ${EndIf}

      ${NSD_CreateCheckbox} 0 104u 100% 14u "Enable Local LAN Project Room Discovery (local Wi-Fi/LAN only — no internet)"
      Pop $ChkEnableLan
      ${If} $OptEnableLan == 1
        ${NSD_Check} $ChkEnableLan
      ${EndIf}

      ${NSD_CreateCheckbox} 0 122u 100% 14u "I acknowledge the regional Privacy Notice above (changeable anytime in Settings)"
      Pop $ChkAckPrivacy
      ${If} $OptAckPrivacy == 1
        ${NSD_Check} $ChkAckPrivacy
      ${EndIf}

      nsDialogs::Show
    FunctionEnd

    Function PrivacyOnlinePageLeave
      ${NSD_GetState} $ChkEnableOnline $OptEnableOnline
      ${NSD_GetState} $ChkEnableLan $OptEnableLan
      ${NSD_GetState} $ChkAckPrivacy $OptAckPrivacy
      ${If} $OptAckPrivacy != 1
        MessageBox MB_OK|MB_ICONINFORMATION "Please check the acknowledgment box to confirm you have reviewed the regional Privacy Notice before continuing."
        Abort
      ${EndIf}
      ; Save choices to temp INI so elevated inner UAC instance inherits exact selections
      WriteINIStr "$TEMP\rsdw_setup_prefs.ini" "prefs" "online" "$OptEnableOnline"
      WriteINIStr "$TEMP\rsdw_setup_prefs.ini" "prefs" "lan" "$OptEnableLan"
      WriteINIStr "$TEMP\rsdw_setup_prefs.ini" "prefs" "region" "$PrivacyRegionCode"
    FunctionEnd
  !endif
!macroend

; ============================================================================
; Interactive Companion Mod & Bridge Options Page
; ============================================================================
!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom BridgeOptionsPageCreate BridgeOptionsPageLeave

    Function OnBridgeCheckboxClick
      ${NSD_GetState} $ChkInstallBridge $OptInstallBridge
      ${If} $OptInstallBridge == 1
        EnableWindow $RadioPakSM 1
        EnableWindow $RadioPakStandard 1
        EnableWindow $LblPakHeader 1
        ${If} $ChkOnlineCompanion != 0
          EnableWindow $ChkOnlineCompanion 1
        ${EndIf}
      ${Else}
        EnableWindow $RadioPakSM 0
        EnableWindow $RadioPakStandard 0
        EnableWindow $LblPakHeader 0
        ${If} $ChkOnlineCompanion != 0
          EnableWindow $ChkOnlineCompanion 0
        ${EndIf}
      ${EndIf}
    FunctionEnd

    Function BridgeOptionsPageCreate
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "In-Game Companion Mod Setup" "Configure RSDWBuilderBridge (UE4SS + F6 Companion) & pak routing."
      nsDialogs::Create 1018
      Pop $BridgePageDialog
      ${If} $BridgePageDialog == error
        Abort
      ${EndIf}

      StrCpy $ChkOnlineCompanion 0

      ${If} $DetectedSMCount > 0
        ${NSD_CreateLabel} 0 0 100% 22u "Detected $DetectedGameCount Dragonwilds UE4SS install(s) with Settings Menu (F6). Settings Menu pak routing is pre-selected."
      ${ElseIf} $DetectedGameCount > 0
        ${NSD_CreateLabel} 0 0 100% 22u "Detected $DetectedGameCount Dragonwilds UE4SS install(s). Standard Content\Paks\~mods routing is pre-selected."
      ${Else}
        ${NSD_CreateLabel} 0 0 100% 22u "No UE4SS folder detected yet. Choose your preferred route now — you can deploy or update the Companion anytime inside the app."
      ${EndIf}
      Pop $0

      ${NSD_CreateCheckbox} 0 28u 100% 14u "Install / Update RSDW Companion Mod (v${COMPANION_BUNDLED_VER} bundled)"
      Pop $ChkInstallBridge
      ${If} $OptInstallBridge == 1
        ${NSD_Check} $ChkInstallBridge
      ${EndIf}
      ${NSD_OnClick} $ChkInstallBridge OnBridgeCheckboxClick

      ${NSD_CreateLabel} 0 48u 100% 12u "Companion Pak Route (RSDWBuilderBridge_P):"
      Pop $LblPakHeader

      ${NSD_CreateRadioButton} 10u 63u 95% 14u "Settings Menu Route — ue4ss\Mods\RSDWBuilderBridge\paks\"
      Pop $RadioPakSM
      ${NSD_CreateRadioButton} 10u 79u 95% 14u "Standard Route — Content\Paks\~mods\"
      Pop $RadioPakStandard

      ${If} $OptPakModeSM == 1
        ${NSD_Check} $RadioPakSM
      ${Else}
        ${NSD_Check} $RadioPakStandard
      ${EndIf}

      ${If} $GhCompNewer == "1"
        ${AndIf} $GhCompUrl != ""
        ${NSD_CreateCheckbox} 0 102u 100% 16u "Download newer Companion Mod v$GhCompVer from GitHub (instead of bundled v${COMPANION_BUNDLED_VER})"
        Pop $ChkOnlineCompanion
        ${If} $OptUseOnlineCompanion == 1
          ${NSD_Check} $ChkOnlineCompanion
        ${EndIf}
      ${Else}
        ${NSD_CreateLabel} 0 104u 100% 14u "Standalone Companion Mod updates can be installed anytime without updating the Desktop App."
        Pop $0
      ${EndIf}

      Call OnBridgeCheckboxClick
      nsDialogs::Show
    FunctionEnd

    Function BridgeOptionsPageLeave
      ${NSD_GetState} $ChkInstallBridge $OptInstallBridge
      ${NSD_GetState} $RadioPakSM $OptPakModeSM
      ${If} $ChkOnlineCompanion != 0
        ${NSD_GetState} $ChkOnlineCompanion $OptUseOnlineCompanion
      ${EndIf}
    FunctionEnd

    ; ========================================================================
    ; Smooth Crossfade Nexus Gallery Slideshow on MUI_PAGE_INSTFILES
    ; ========================================================================
    Function InstFilesShowSlideshow
      ${IfNot} ${Silent}
        InitPluginsDir
        Push $0
        StrCpy $0 $OUTDIR
        CreateDirectory "$PLUGINSDIR\slides"
        SetOutPath "$PLUGINSDIR\slides"
        File "${PROJECT_DIR}\build\installer-slides\slides.txt"
        File "${PROJECT_DIR}\build\installer-slides\slide_01.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_02.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_03.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_04.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_05.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_06.jpg"
        File "${PROJECT_DIR}\build\installer-slides\slide_07.jpg"
        SetOutPath $0
        Pop $0
        rsdw_slideshow::Start "$PLUGINSDIR\slides"
      ${EndIf}
    FunctionEnd

    Function InstFilesLeaveSlideshow
      rsdw_slideshow::Stop
    FunctionEnd

    !define MUI_PAGE_CUSTOMFUNCTION_SHOW InstFilesShowSlideshow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstFilesLeaveSlideshow
  !endif
!macroend

!macro DeployBridgeToGameRoot GAME_ROOT PLAT TAG
  ${If} $OptInstallBridge == 1
    IfFileExists "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\*.*" 0 skip_dll_${TAG}
      RMDir /r "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\scripts"
      Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls\main.dll"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls"
      CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\app"
      CopyFiles /SILENT /FILESONLY "$CompanionSrcDir\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge"
      CopyFiles /SILENT /FILESONLY "$CompanionSrcDir\dlls\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\dlls"
      CopyFiles /SILENT /FILESONLY "$CompanionSrcDir\app\*.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\app"

      ${If} $OptPakModeSM == 1
        CreateDirectory "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.ucas"
        CopyFiles /SILENT /FILESONLY "$CompanionPakSrcDir\RSDWBuilderBridge_P.*" "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.ucas"
      ${Else}
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Binaries\${PLAT}\ue4ss\Mods\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.ucas"
      ${EndIf}
    skip_dll_${TAG}:

    ${If} $OptPakModeSM != 1
      IfFileExists "${GAME_ROOT}\Content\Paks\*.*" 0 skip_pak_${TAG}
        CreateDirectory "${GAME_ROOT}\Content\Paks\~mods"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.pak"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.utoc"
        Delete "${GAME_ROOT}\Content\Paks\~mods\RSDWBuilderBridge_P.ucas"
        CopyFiles /SILENT /FILESONLY "$CompanionPakSrcDir\RSDWBuilderBridge_P.*" "${GAME_ROOT}\Content\Paks\~mods"
      skip_pak_${TAG}:
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; Default to bundled Companion Mod & paks
  StrCpy $CompanionSrcDir "$INSTDIR\resources\ue4ss-mod\RSDWBuilderBridge"
  StrCpy $CompanionPakSrcDir "$INSTDIR\resources\bridge-pak"

  ; If a newer standalone Companion Mod was detected on GitHub and selected, fetch & stage it now!
  ${If} $OptInstallBridge == 1
    ${AndIf} $OptUseOnlineCompanion == 1
    ${AndIf} $GhCompUrl != ""
    DetailPrint "Downloading newer Companion Mod v$GhCompVer from GitHub..."
    FileOpen $R8 "$PLUGINSDIR\gh_dl_comp.ps1" w
    FileWrite $R8 "try{$\r$\n"
    FileWrite $R8 "  $$z='$PLUGINSDIR\companion.zip';$$d='$PLUGINSDIR\online_companion'$\r$\n"
    FileWrite $R8 "  Invoke-WebRequest -Uri '$GhCompUrl' -OutFile $$z -UseBasicParsing -TimeoutSec 20$\r$\n"
    FileWrite $R8 "  Expand-Archive -Path $$z -DestinationPath $$d -Force$\r$\n"
    FileWrite $R8 "}catch{}$\r$\n"
    FileClose $R8
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "$PLUGINSDIR\gh_dl_comp.ps1"'
    Pop $0
    Pop $1
    ${If} ${FileExists} "$PLUGINSDIR\online_companion\RSDWBuilderBridge\dlls\main.dll"
      StrCpy $CompanionSrcDir "$PLUGINSDIR\online_companion\RSDWBuilderBridge"
      ${If} ${FileExists} "$PLUGINSDIR\online_companion\RSDWBuilderBridge\paks\RSDWBuilderBridge_P.utoc"
        StrCpy $CompanionPakSrcDir "$PLUGINSDIR\online_companion\RSDWBuilderBridge\paks"
      ${EndIf}
      DetailPrint "Deploying downloaded Companion Mod v$GhCompVer..."
    ${EndIf}
  ${EndIf}

  ; Inherit interactive Privacy/Online preferences across UAC elevation if present
  ${If} ${FileExists} "$TEMP\rsdw_setup_prefs.ini"
    ReadINIStr $0 "$TEMP\rsdw_setup_prefs.ini" "prefs" "online"
    ${If} $0 != ""
      StrCpy $OptEnableOnline $0
    ${EndIf}
    ReadINIStr $0 "$TEMP\rsdw_setup_prefs.ini" "prefs" "lan"
    ${If} $0 != ""
      StrCpy $OptEnableLan $0
    ${EndIf}
    ReadINIStr $0 "$TEMP\rsdw_setup_prefs.ini" "prefs" "region"
    ${If} $0 != ""
      StrCpy $PrivacyRegionCode $0
    ${EndIf}
    Delete "$TEMP\rsdw_setup_prefs.ini"
  ${EndIf}

  ; Persist chosen installer preferences so Desktop App matches setup choices on launch
  CreateDirectory "$APPDATA\RSDWBaseBuilder"
  StrCpy $0 "standard"
  ${If} $OptPakModeSM == 1
    StrCpy $0 "settings_menu"
  ${EndIf}
  StrCpy $1 "false"
  ${If} $OptEnableOnline == 1
    StrCpy $1 "true"
  ${EndIf}
  StrCpy $2 "false"
  ${If} $OptEnableLan == 1
    StrCpy $2 "true"
  ${EndIf}
  ${If} $PrivacyRegionCode == ""
    StrCpy $PrivacyRegionCode "INTL"
  ${EndIf}
  FileOpen $R9 "$APPDATA\RSDWBaseBuilder\installer-prefs.json" w
  FileWrite $R9 '{"bridgePakMode":"$0","onlineEnabled":$1,"lanDiscoverable":$2,"privacyRegion":"$PrivacyRegionCode","privacyConsentVersion":"2026-1"}$\r$\n'
  FileClose $R9

  ; Steam installs (Win64) across C:-H:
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
  Delete "$TEMP\rsdw_setup_gh.ini"
!macroend
