# RSDW Base Builder (Offline & Modded Desktop Fork)

A fork of **RSDW Base Builder** that turns the browser 3D editor into an **installable offline Windows desktop app** with **GitHub Releases auto-updates**, **AppData offline caching**, and **custom modded building kit extraction, incremental diffing, and `rsdwtools.buildings.v1` JSON export** (while preserving the original Blender add-on and web editor).

## Offline Desktop Editor Features

- **100% Offline Ready:** Three.js 0.184.0, Draco decoders, FBX/OBJ/GLTF loaders, and fonts are vendored locally in `website/vendor/`. Vanilla game models and icons auto-cache into `%APPDATA%\RSDWBaseBuilder\vanilla-cache\` on first use, or can be bulk-synced offline in one click. Strict Offline Mode blocks all outbound network requests.
- **Multi-Source Mod Kit Importer & Extractor:**
  - **UE5 Mod Archives (`.pak` / `.utoc` / `.ucas` / `.zip`):** Native C# CUE4Parse UE 5.6.1 extractor (`tools/ModExtractor/RsdwModExtractor`) extracts `BuildingPieceData`, `BlueprintGeneratedClass`, `ItemData`, `StaticMesh` -> `.glb`/`.gltf` with PBR materials & textures, `DisplayIcon` -> `.png`, and `BuildingSnapComponent` snap sockets.
  - **Local Game Install Scan:** Auto-detects Steam/Xbox *RuneScape: Dragonwilds* installs, `.usmap` mappings, and `Content/Paks/~mods/` archives.
  - **3D Mod Kit Bundles (`.zip` / `.rsdwkit.zip` / folder):** Import `.glb`, `.gltf`, `.fbx`, or `.obj` meshes + textures + icons (with optional `rsdw-kit.json` manifest) and package/export shareable `.rsdwkit.zip` packs.
  - **FModel / UE4SS / RuneSchema JSON Dumps:** Parses exported UE JSON/JSONC definitions + meshes + icons + snap plugs.
- **Incremental Diff & Sync to AppData:** Re-importing an updated mod kit computes per-piece SHA-256 fingerprints, previews exact `+Added`, `~Updated`, `=Unchanged`, and `-Removed` pieces, copies only new/changed meshes & textures, and deletes removed pieces and orphaned files from AppData without touching shared textures.
- **In-App Piece Metadata & Snap Editor:** Edit UE `class_name`, `piece_data_name`, `piece_data_index`, `default_stability`, category, capture 3D thumbnails, and copy snap sockets from any vanilla building piece.
- **Standard Game Export & Native Save/Open:** Modded pieces export directly alongside vanilla pieces in `rsdwtools.buildings.v1` JSON (`pieces`, `items`, `actors`) and save/reopen cleanly in `.rsdwproject.json` project files.
- **Live Game Spawn & Passive Telemetry Bridge (`RSDWBuilderBridge`):** Bundled zero-UI, zero-conflict UE4SS Lua companion mod (`desktop/resources/ue4ss-mod/RSDWBuilderBridge`) auto-deployed by the Windows installer into detected Xbox (`WinGDK`) and Steam (`Win64`) `ue4ss\Mods` folders. Passively streams live player coordinates/yaw without any widgets or `.pak` conflicts, spawns vanilla + modded builds directly in front of the player (or at saved world coordinates, solid or ghost), and captures nearby in-game bases back into the editor.
- **Script Console & Live MCP Server:** Built-in JavaScript scripting console plus a stdio MCP bridge (`desktop/mcp/rsdw-builder-mcp.mjs`) so AI assistants can search pieces, place/edit builds, read live player coordinates, and trigger in-game spawns.
- **GitHub Releases Auto-Updater:** Built with `electron-builder` (NSIS installer) and `electron-updater` tied to `gh0sted5456-us/RSDWBaseBuilder` GitHub Releases (see `.github/workflows/release-desktop.yml`).

### Run & Build Desktop App Locally

```powershell
cd desktop
npm install
npm run build:extractor   # Builds UE 5.6.1 C# CUE4Parse extractor (requires .NET 10 SDK)
node scripts/fetch-usmap.mjs
npm test                  # Runs offline server, diff engine, FModel parser & export tests
npm start                 # Launches the offline desktop editor
npm run dist              # Builds Windows NSIS installer into desktop/dist/
```

To publish a release with auto-update metadata (`latest.yml` + `.exe`), push a semantic version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) and GitHub Actions will build and publish the release automatically.

### Optional Support Packs (`support-paks/`)

Optional community modder packs live in [`support-paks/`](support-paks/) and can be downloaded on demand straight inside **RSDW Base Builder** (**Mod Kits -> Optional Support Packs** or **Prop Builder -> Templates**):

- **Builder's Resource — Smooth Gray Architectural Kit (`support-paks/builders-resource/`)**:
  - **257 smooth-shaded neutral clay-gray Dragonwilds building pieces** (`42°` auto-smooth normals, single `M_BuildersResource_SmoothGray` clay material, exact modular dimensions & `BuildingSnapComponent` sockets) ready for building, carving new pieces in **Prop Builder**, or sculpting in **Blender / UE 5.6**.
  - **In-App Drop-In Pak (`4.7 MB`):** [`RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip`](support-paks/builders-resource/RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip) — installs directly into Standalone Builder Mods (`builder-mods/`) with zero game install required.
  - **Blender / UE 5.6 Modder Archive (`9.7 MB`):** [`RSDW-Builders-Resource-SmoothGray.zip`](support-paks/builders-resource/RSDW-Builders-Resource-SmoothGray.zip) — contains all 257 `.glb` + `.obj` models, `smooth_gray.mtl`, `MEASUREMENTS.md`, and `measurements.json`.
  - **Exact Piece Dimensions & Pivot Guide:** [`support-paks/builders-resource/MEASUREMENTS.md`](support-paks/builders-resource/MEASUREMENTS.md)

---

## Original Blender Add-on Overview

A Blender add-on that lets you design RuneScape: Dragonwilds bases visually
and load them into the game through the RSDW Dev Kit workflow.

Recommended Blender version: 5.0.0 or newer. This is what the local pipeline
builds and tests with.

## What It Does

- Browse generated Dragonwilds assets from Blender's Asset Browser: BP
  visuals, building pieces, and item visuals organized under `BP`,
  `Building Pieces`, and `Items`.
- Drag and drop assets into your scene to design a base.
- Snap building pieces together while you build.
- Save your design as a `.json` file the in-game companion mod reads.
- Load existing base `.json` files and edit them in Blender.

## Install

1. Download the latest `rsdw_base_builder-<version>.zip` from GitHub Releases.
2. Open Blender 5.0 or newer.
3. Go to `Edit > Preferences > Get Extensions > Install from Disk`.
4. Pick the `.zip` file you downloaded.
5. Enable the add-on if Blender does not enable it automatically.

## Quick Start

1. Open Blender.
2. In the 3D viewport, open the sidebar with `N` and choose the `RSDW Base
   Builder` tab.
3. Click `New Basebuilding File` and choose where to save the working file.
4. Open Blender's Asset Browser and choose `RSDW Base Builder` from the asset
   library dropdown.
5. Pick a category under `BP`, `Building Pieces`, or `Items`, then drag assets
   into the viewport.
6. When your base is ready, click `Export Building JSON` in the sidebar.

## Repository Layout

### Local World Builder Preview

The opt-in local browser workspace combines the existing editor with one
read-only whole-world overview and nearby section streaming, project downloads, shared autosave/recovery and
unchanged game JSON export. See [the local testing guide](tools/Web/WORLD_BUILDER_LOCAL.md)
and [Milestone 2 plan](WORLD_BUILDER_MILESTONE_2_PLAN.md). This is not deployed and
does not change the Blender release pipeline.

The [Milestone 3 performance pass](WORLD_BUILDER_MILESTONE_3_PLAN.md) is available
for local 10k testing. Building, persistence and visual regression checks pass;
wide views and move-all are substantially faster, while full-selection rotation
and scale remain performance follow-ups. See the plan for measured limits.

The local [Milestone 4](WORLD_BUILDER_MILESTONE_4_PLAN.md) adds Free Build / World
Build switching, shared Project.v2 saves, old-save migration and whole-build placement.
Game export coordinates remain unchanged. Exact-location in-game delivery and
save/reload acceptance are pending; the verification pack is under ignored
`_build/world-builder-m4/game-verification/`.

### Source and Outputs

The public repo contains reproducible source and small metadata:

- `addon/` contains the Blender extension source, runtime `data/`, and
  `templates/basebuilding.blend`.
- `tools/` contains the repeatable Archive/Model-driven asset-library
  pipeline.
- `CatalogData/` contains small catalog metadata used by the pipeline.

Large local/runtime outputs are ignored by Git:

- `_local/blender-5.0.0-windows-x64/` is the configured portable Blender used
  by the pipeline.
- `_build/extension/` is the disposable staged extension with generated asset
  `.blend` files.
- `dist/` contains local release zips and package reports.
- `PipelineLogs/` and `PipelineRun.json` record local pipeline runs.

## Release Pipeline

The BaseBuilder pipeline consumes completed upstream outputs from
`E:\Github\RSDWArchive` and `E:\Github\RSDWModel`. It does not run those
upstream update pipelines itself.

```powershell
python tools\UpdateAssetLibrary.py --version 0.11.2.2 --mode targets --dry-run
python tools\UpdateAssetLibrary.py --version 0.11.2.2 --mode smoke
python tools\UpdateAssetLibrary.py --version 0.11.2.2 --mode full --package --clean-stage
python tools\UpdateAssetLibrary.py --version 0.11.2.2 --mode package-stage --package
python tools\UpdateAssetLibrary.py --mode sync-portable
```

The pipeline prefers `_local/blender-5.0.0-windows-x64/blender.exe`, then
`BLENDER_EXE`, then installed Blender versions. The release artifact is one
single Blender extension zip in `dist/`; publish that zip through GitHub
Releases rather than committing it to Git.

Use `--sync-portable-extension` on a full/package-stage run, or
`--mode sync-portable` after a successful build, to replace the selected
portable Blender install at
`portable\extensions\user_default\rsdw_base_builder` with `_build\extension`.

Full and legacy `package-current` runs also write an Archive-style Git commit batch
plan to `PipelineLogs\<timestamp>\GitCommitPlan.json` unless
`--skip-git-plan` is supplied. Use `--run-git-plan` to force planning on
targets/smoke runs.

For master orchestration, use `--mode build-local`, `--mode validate-local`,
`--mode package-stage`, `--mode sync-portable`, and `--mode publish --git-mode
plan-only|commit-only|push-each`. The release quality default is
`--quality-policy strict`.

## Development Notes

- Developer pipeline notes live in `DEVELOPERS.md`.
- Do not use Git LFS for this repo.
- Do not commit generated `.blend` assets, `_build/`, `dist/`, `_local/`, or
  pipeline logs.
- The old root asset folders were generated outputs and have been replaced by
  the reproducible asset-library pipeline.
