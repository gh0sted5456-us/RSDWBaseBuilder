# Drop-In `.rsdwbuilder.zip` Specification for Modders

Mod authors can ship a single **`.rsdwbuilder.zip`** file inside their mod release so **RSDW Base Builder** automatically detects and mounts their building pieces **directly from the `.zip` with zero importing or extraction**.

## Where to Place It
Drop `<YourMod>.rsdwbuilder.zip` (or `rsdwbuilder.zip`) in any of these locations:
- **RuneSchema Mod Folder:** `RuneSchema/mods/<YourMod>/rsdwbuilder.zip` (or `<YourMod>.rsdwbuilder.zip`)
- **Traditional Pak Mod Folder:** `Content/Paks/~mods/<YourMod>.rsdwbuilder.zip`
- **Standalone Drop-In Folder:** `%APPDATA%\RSDWBaseBuilder\mods\<YourMod>.rsdwbuilder.zip`

## How to Generate One in 1 Click
1. Import/extract your `.pak` / `.utoc` / `.ucas` once inside **RSDW Base Builder**.
2. Optionally link your Nexus Mods page (automatically writes `ID.txt` & syncs your version).
3. In **Mod Kits**, click **`.rsdwbuilder.zip`** on your kit card.
4. Include the exported `<YourMod>.rsdwbuilder.zip` inside your Nexus/mod archive — players get all your meshes, textures, icons, and snap sockets instantly!

## Archive Layout
```text
MyBuildingKit.rsdwbuilder.zip
├── rsdw-kit.json        # (or rsdwbuilder.json) Manifest with piece metadata + snap sockets
├── ID.txt               # Optional: numeric Nexus Mods ID (e.g. 1067)
├── meshes/
│   ├── SM_MyWall.glb    # GLB/GLTF/OBJ/FBX models (embedded textures recommended)
│   └── SM_MyRoof.glb
└── icons/
    └── T_MyWall.png     # Optional piece preview icons
```

### Minimal `rsdw-kit.json` Example
```json
{
  "schema": "RSDWBaseBuilder.PortableKit.v1",
  "kit_id": "mybuildingkit",
  "kit_name": "My Custom Building Kit",
  "version": "1.2.0",
  "author": "YourName",
  "nexus_mod_id": 1234,
  "nexus_url": "https://www.nexusmods.com/runescapedragonwilds/mods/1234",
  "pieces": [
    {
      "piece_key": "my_wall",
      "asset_kind": "building_piece",
      "asset_stem": "BUILDPIECE_MyWall",
      "display_name": "My Custom Wall",
      "catalog_path": "Building Pieces/Modded/My Custom Building Kit/Walls",
      "icon_rel_path": "icons/T_MyWall.png",
      "components": [
        { "name": "primary", "gltf_path": "meshes/SM_MyWall.glb", "format": "glb" }
      ],
      "export": {
        "bp_class": "BP_MyWall_C",
        "class_name": "BlueprintGeneratedClass /Game/Mods/MyBuildingKit/BP_MyWall.BP_MyWall_C",
        "piece_data_name": "BuildingPieceData /Game/Mods/MyBuildingKit/BUILDPIECE_MyWall.BUILDPIECE_MyWall",
        "piece_data_index": 0,
        "default_stability": 3000
      }
    }
  ]
}
```

> **Zero-Config Mode:** Even without a `rsdw-kit.json` manifest, any `.glb` / `.gltf` / `.obj` / `.fbx` models (and matching `.png`/`.webp` icons) inside a `.rsdwbuilder.zip` are auto-discovered and mounted immediately!
