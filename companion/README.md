# RSDW Companion Mod (`RSDWBuilderBridge`) — Standalone Building Kit & F6 App

Standalone UE4SS native C++ bridge + Settings Menu (`F6`) Companion Web App for **RuneScape: Dragonwilds** and **RSDW Base Builder**.

This mod is packaged and released **independently** of the Desktop Studio so companion improvements, UE5 spawn fixes, and F6 UI updates can ship immediately without forcing a full Desktop App download.

## Included Contents
- `RSDWBuilderBridge/dlls/main.dll` — Zero-polling native C++ UE4SS HTTP bridge (`127.0.0.1:47835`) with direct local AppData library, reflected `Server_SpawnBuilding` + `StaticMeshActor` decorative items + ground-trace placement.
- `RSDWBuilderBridge/app/index.html` + `icon.png` — Local-first Settings Menu (`F6`) Companion UI.
- `RSDWBuilderBridge/sm.json`, `bridge-meta.json`, `enabled.txt`, `icon.png` — Settings Menu integration manifest & RSDW card icon.
- `RSDWBuilderBridge/paks/RSDWBuilderBridge_P.{pak,utoc,ucas}` — Optional cooked companion pak trio (routed inside `RSDWBuilderBridge/paks/` for Settings Menu users, or `Content/Paks/~mods/` for standard UE4SS installs).

## Building & Packaging Standalone Release
```bash
node companion/package-companion.mjs
```
Produces:
- `companion/dist/RSDW-Companion-Mod-v<version>.zip`
- `companion/dist/companion-manifest.json`

Push a `companion-v<version>` tag (e.g. `companion-v3.0.4`) or run the **Release Standalone Companion Mod** GitHub Actions workflow to publish a standalone update that both the Windows installer and the Desktop App auto-discover.
