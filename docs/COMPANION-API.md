# RSDW Base Builder — Companion API v1 & Settings Menu Integration

RSDW Base Builder exposes a local HTTP REST API (`127.0.0.1`) and native C++ DLL exports on `RSDWBuilderBridge` (`main.dll` v2.7.0) so **Settings Menu (F6)** and any external companion mod can seamlessly:

- Inspect **Bridge Health** and live player coordinates
- Compare **Loaded Game Paks vs. Cached Program Kits**
- Trigger an **in-game → Desktop App pull/sync** of missing or updated building paks
- Browse & search **Prefabs and Projects** and **summon** them (real or ghost) directly in-game
- **Export** live in-game buildings directly into RSDW Base Builder's Preset or Project Library

---

## 1. Discovery (Zero Hardcoding)

1. **Desktop Companion API Discovery File:**
   `%APPDATA%\RSDWBaseBuilder\companion-api.json`
   ```json
   {
     "schema": "RSDWBaseBuilder.CompanionApi.v1",
     "apiVersion": "1.0.0",
     "url": "http://127.0.0.1:47832",
     "companionApiUrl": "http://127.0.0.1:47832/api/companion/v1",
     "nativeBridgeUrl": "http://127.0.0.1:47835",
     "port": 47832
   }
   ```
2. **In-Game Bridge Discovery Endpoint:**
   `GET http://127.0.0.1:47835/companion`
   Returns the live bridge version, active Desktop Companion API URL, and whether the desktop studio is currently running.

---

## 2. Desktop Companion REST API v1 (`http://127.0.0.1:47832/api/companion/v1`)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/health` | Unified health report: desktop studio, live UE4SS bridge, Settings Menu detection, `bridgePakMode`, loaded vs. cached pak summary, library counts |
| `GET` | `/paks/diff` | Detailed diff of **Loaded Game Mods/Paks** vs. **Cached Kits** (`loadedGameMods`, `synced`, `missingInProgram`, `cachedOnly`) |
| `POST` | `/paks/sync` | Pulls & caches requested or missing game mods into RSDW Base Builder (`{ modNames?: string[], pakPaths?: string[], autoDiscoverMissing?: true }`) |
| `GET` | `/prefabs` | Lists saved Presets & Projects (supports `?q=`, `?kind=all\|presets\|projects`, `?modded=true\|false`) |
| `GET` | `/prefabs/:id` | Returns full prefab/project metadata, `requiredMods`, and `buildJson` (`rsdwtools.buildings.v1`) |
| `POST` | `/prefabs/import` | Summons a prefab directly into the live game via `RSDWBuilderBridge` (`{ id, ghost?, mode?, forwardCm?, yawOffset?, zOffset?, allowPartial? }`) |
| `POST` | `/buildings/export` | Captures the player's current in-game building via `RSDWBuilderBridge` and saves it directly into Builder (`{ mode: "connected"\|"radius", radiusCm?, name?, saveAs: "preset"\|"project"\|"both", autoSyncMissingPaks? }`) |
| `POST` | `/buildings/delete-ghosts` | Deletes unfinished ghost pieces via the live bridge |
| `POST` | `/buildings/cancel` | Cancels an active summon job |
| `GET` | `/mods` | Lists all cached & drop-in `.rsdwbuilder.zip` mod kits |

---

## 3. Native C++ Bridge DLL Exports (`RSDWBuilderBridge/dlls/main.dll`)

External C++ UE4SS mods (such as Settings Menu companions) can call straight into the already-loaded `RSDWBuilderBridge\dlls\main.dll` with `GetModuleHandleW` + `GetProcAddress`:

```cpp
extern "C" {
  const char* RSDWBridge_GetVersion();
  int RSDWBridge_GetPort(); // 47835
  int RSDWBridge_GetCompanionApiUrl(char* out_buf, int out_cap);
  int RSDWBridge_RequestJson(const char* method, const char* path, const char* body, char* out_buf, int out_cap);
  // Settings Menu native embedded web app export ("page.open" in sm.json):
  int RSDWBridge_SettingsPage(void* hostWindow, wchar_t* url, uint32_t capacity);
}
```

---

## 4. Built-In Settings Menu (F6) Companion App, Server Authority & Pak Routing

`RSDWBuilderBridge` v2.9.0 ships with `sm.json` (`"pinGate": true`, `"runsOn": "host"`) + `app/index.html` served directly by `main.dll` at `http://127.0.0.1:47835/app` (with transparent `/companion-api/*` and `/companion-asset/*` proxies to the desktop studio):

- **Header Indicator Lights:** Live **Server Authority / Admin Light** (`Host / Solo`, `Host / Admin`, `Server Admin`, `PIN Locked`, or `Guest (PIN Required)`), **In-Game Bridge Light** (`In-World` / `In-Menu`), and **Desktop Program Bridge Light** (`Builder App Linked` / `Builder App Offline`).
- **Settings Menu Server Authority & Admin PIN Integration:** Dynamically resolves `SettingsMenu\dlls\main.dll` (`SettingsMenu_GetRole`, `SettingsMenu_IsAdmin`, `SettingsMenu_HasPin`, `SettingsMenu_CheckPin`, `SettingsMenu_CheatLockedV1`, `SettingsMenu_CheatUnlockedV1`, `SettingsMenu_UnlockHelpyV1`) with zero hard dependency. Exposes `GET /authority` and `POST /authority/unlock` (`{ "pin": "..." }`), includes `"authority"` in `GET /health`, enforces server admin / host / Honest Playthrough PIN checks on `/spawn` and `/delete-ghosts`, and displays an inline Server Admin PIN unlock bar in the companion app whenever PIN authorization is required.
- **Presets & Prefabs Tab:** Visual prefab & project card grid showing each build's cover picture, author, description, piece count, vanilla/modded tag, required mods, and 1-click **Summon** / **Ghost** + **Delete Ghosts** / **Cancel**.
- **Save / Export Build Tab:** Capture live connected or area builds and save directly into RSDW Base Builder's Preset or Project Library (with optional automatic missing-mod pak sync).
- **Health & Paks Sync Tab:** Live telemetry (including Server Authority / Role) + searchable **Loaded Game Paks vs. Cached Builder Kits** diff with 1-click **Pull to App** / **Sync Missing Paks to App**.

### Bridge `/paks` Routing (`bridgePakMode`)
Configurable both during the **Windows NSIS Installer** and anytime inside **Settings → Setup → Settings Menu Plugin & Bridge `/paks` Folder**:
- `auto` (default): places `RSDWBuilderBridge_P.{pak,utoc,ucas}` inside `ue4ss\Mods\RSDWBuilderBridge\paks\` when `ue4ss\Mods\SettingsMenu` is detected, otherwise inside `Content\Paks\~mods\`.
- `settings_menu`: always routes bridge `/paks` into `ue4ss\Mods\RSDWBuilderBridge\paks\`.
- `standard`: always routes bridge `/paks` into `Content\Paks\~mods\` (even if Settings Menu is installed).
