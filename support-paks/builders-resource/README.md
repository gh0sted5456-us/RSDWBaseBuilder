# RSDW Builder's Resource — Smooth Gray Architectural Kit

A clean, texture-free, smooth-shaded neutral-gray 3D architectural starter kit for **RuneScape: Dragonwilds** modders and 3D artists.

## What's Inside
- **257 unique smooth-gray building pieces** covering every modular Dragonwilds silhouette: Foundations, Floors, Discs, Straight & Curved Walls (Bend / Round / Turret), Doorframes, Windowframes, Gables, Roofs (30°/45°/60°, Hips, Valleys, Triangles, Ends, Links, Domes, Conical Caps), Roof Trims (Ridges, Eaves, Verges, Edges), Beams, Pillars, Stairs & Spirals, Bridges, Fences, Balustrades, Doors, Windows, Chimneys, Towers, and Interior Props.
- **Dual 3D Formats:**
  - `glb/<Category>/BR_*.glb` — Self-contained glTF 2.0 (Meters, Y-Up), single `M_BuildersResource_SmoothGray` clay material, `42°` auto-smooth normals, clean UVs preserved.
  - `obj/<Category>/BR_*.obj` — Universal Wavefront OBJ (Meters, Y-Up) with `obj/smooth_gray.mtl`.
- **[MEASUREMENTS.md](./MEASUREMENTS.md)** — Complete architectural measurement tables (cm & m), exact UE5 pivot bounds, triangle counts, and snap socket summaries for all 257 pieces.
- **[measurements.json](./measurements.json)** — Machine-readable dimensions, pivot bounds, and full `BuildingSnapComponent` plug coordinates/quaternions for Blender/UE5 automation.
- **RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip** — Drop-in kit for **RSDW Base Builder** (place in `%APPDATA%\RSDWBaseBuilder\builder-mods` to snap, preview, and prototype buildings in smooth gray clay directly inside the app!).

## Optimization Summary
- Source Gingerbread GLBs: **532.5 MB**
- Clean Smooth-Gray GLBs: **12.2 MB** (490 decorative frosting/candy submeshes stripped!)
- Single shared neutral clay material: `M_BuildersResource_SmoothGray` (Linear `RGB 0.21, 0.22, 0.24` / `#7C7F85` sRGB, `Roughness 0.68`, `Metallic 0.0`)
