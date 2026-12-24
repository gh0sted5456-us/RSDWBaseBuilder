# RuneScape: Dragonwilds — Builder's Resource Measurements Reference

> **257 Smooth-Gray Architectural Building Pieces** extracted from the complete Gingerbread/Dragonwilds architectural template set, stripped of decorative frosting/candy overlays, unified with a single matte clay-gray material (`M_BuildersResource_SmoothGray`), and auto-smoothed at `42°` crease angle for clean manual sculpting, kitbashing, re-texturing, and Unreal Engine 5.6 cooking.

## Dragonwilds Modular Grid & Pivot Specification

| Standard Module | UE5 Centimeters (cm) | Blender / glTF Meters (m) | Pivot / Alignment Rule |
|---|---:|---:|---|
| **Full Grid Cell (Large)** | `300 × 300 cm` | `3.000 × 3.000 m` | Centered in X & Y (`-150 .. +150 cm`) |
| **Half Grid Cell (Medium)** | `150 × 150 cm` | `1.500 × 1.500 m` | Centered in X & Y (`-75 .. +75 cm`) |
| **Quarter Grid Cell (Small)** | `75 × 75 cm` | `0.750 × 0.750 m` | Centered in X & Y (`-37.5 .. +37.5 cm`) |
| **Standard Wall Height** | `300 cm` (Half: `150 cm`) | `3.000 m` (Half: `1.500 m`) | Base sits at `Z = 0`, top at `Z = +300 cm` |
| **Standard Wall Thickness** | `37.5 cm` | `0.375 m` | Centered in Y (`-18.75 .. +18.75 cm`) |
| **Standard Foundation Depth** | `300 cm` skirt | `3.000 m` | Top walkable surface sits at `Z = 0`, skirt down to `Z = -300 cm` |
| **Standard Floor Slab Thickness** | `37.5 cm` | `0.375 m` | Top walkable surface sits at `Z = 0`, underside at `Z = -37.5 cm` |
| **Triangle Foundation/Floor Depth** | `259.8 cm` (Large) / `129.9 cm` (Med) | `2.598 m` / `1.299 m` | Equilateral triangle (`300 × √3/2 = 259.8 cm`) |
| **Roof Pitches** | Shallow `1:2` (`26.6°`), Diagonal `1:1` (`45°`), Steep `2:1` (`63.4°`) | Same | Centered around local `(0, 0, 0)` so hips/valleys/gables interlock |

### Coordinate System & Blender / UE 5.6 Import Notes
- **`.glb` files** (`glb/<Category>/BR_*.glb`): Standard glTF 2.0 (**Y-Up, Meters**). In **Blender**, use `File → Import → glTF 2.0 (.glb)` at scale `1.0` (a 300 cm wall imports at `3.0 m`).
- **`.obj` files** (`obj/<Category>/BR_*.obj`): Standard Wavefront OBJ (**Y-Up, Meters**) with shared `obj/smooth_gray.mtl`. For direct **UE 5.6** OBJ import at 1:1 scale, set Import Uniform Scale to `100.0`.
- **UE5 Pivot Conversion:** Every measurement table below reports exact **Unreal Engine 5.6 local bounds in centimeters (Z-Up)** where `Width = X`, `Depth = Y`, `Height = Z`, matching Dragonwilds `BuildingSnapComponent` plug coordinates 1:1.
- **Machine-Readable Data:** Full exact vertex bounds AND every `BuildingSnapComponent` snap socket coordinate (`pos_cm` & `rot_quat`) are also saved in [`measurements.json`](./measurements.json).

## Table of Contents

- [01. Foundations (`11` pieces)](#01-foundations)
- [02. Floors & Circular Discs (`12` pieces)](#02-floors-circular-discs)
- [03. Walls, Doorframes & Openings (`14` pieces)](#03-walls-doorframes-openings)
- [04. Curved Walls (Bend, Round & Turret) (`21` pieces)](#04-curved-walls-bend-round-turret)
- [05. Gables & Inverted Gables (`12` pieces)](#05-gables-inverted-gables)
- [06. Roofs, Domes & Conical Caps (`79` pieces)](#06-roofs-domes-conical-caps)
- [07. Roof Trims, Ridges, Eaves, Verges & Links (`41` pieces)](#07-roof-trims-ridges-eaves-verges-links)
- [08. Beams & Pillars (`21` pieces)](#08-beams-pillars)
- [09. Stairs, Spirals & Bridges (`13` pieces)](#09-stairs-spirals-bridges)
- [10. Fences, Railings & Balustrades (`9` pieces)](#10-fences-railings-balustrades)
- [11. Doors, Gates & Windows (`7` pieces)](#11-doors-gates-windows)
- [12. Fireplaces, Chimneys & Towers (`5` pieces)](#12-fireplaces-chimneys-towers)
- [13. Furniture, Lighting & Interior Props (`12` pieces)](#13-furniture-lighting-interior-props)

## 01. Foundations

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Foundation Bend** | `BR_FoundationBend` | `212.1 × 300 × 303.4` | `2.121 × 3.000 × 3.034` | X[`-106.1..106.1`] Y[`-150..150`] Z[`-300..3.4`] | 1,920 | 10 (BaseBeam×7, Base×3) |
| **Foundation Circle 150** | `BR_FoundationCircle150` | `300 × 300 × 300` | `3.000 × 3.000 × 3.000` | X[`-150..150`] Y[`-150..150`] Z[`-300..0`] | 380 | 9 (Base×5, BaseBeam×4) |
| **Foundation Circle 300** | `BR_FoundationCircle300` | `600 × 600 × 300` | `6.000 × 6.000 × 3.000` | X[`-300..300`] Y[`-300..300`] Z[`-300..0`] | 380 | 17 (Base×9, BaseBeam×8) |
| **Foundation Half Circle 150** | `BR_FoundationHalfCircle150` | `300 × 150 × 300` | `3.000 × 1.500 × 3.000` | X[`-150..150`] Y[`-75..75`] Z[`-300..0`] | 196 | 8 (Base×4, BaseBeam×4) |
| **Foundation Half Circle 300** | `BR_FoundationHalfCircle300` | `600 × 300 × 300` | `6.000 × 3.000 × 3.000` | X[`-300..300`] Y[`-150..150`] Z[`-300..0`] | 196 | 16 (Base×8, BaseBeam×8) |
| **Foundation Large** | `BR_FoundationLarge` | `300 × 300 × 300` | `3.000 × 3.000 × 3.000` | X[`-150..150`] Y[`-150..150`] Z[`-300..0`] | 940 | 16 (BaseBeam×12, Base×4) |
| **Foundation Large Triangle** | `BR_FoundationLargeTriangle` | `300 × 259.8 × 300` | `3.000 × 2.598 × 3.000` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-300..0`] | 8 | 12 (BaseBeam×9, Base×3) |
| **Foundation Medium** | `BR_FoundationMedium` | `150 × 150 × 300` | `1.500 × 1.500 × 3.000` | X[`-75..75`] Y[`-75..75`] Z[`-300..0`] | 940 | 8 (Base×4, BaseBeam×4) |
| **Foundation Medium Triangle** | `BR_FoundationMediumTriangle` | `150 × 129.9 × 300` | `1.500 × 1.299 × 3.000` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-300..0`] | 8 | 6 (Base×3, BaseBeam×3) |
| **Foundation Round** | `BR_FoundationRound` | `300 × 300 × 303.4` | `3.000 × 3.000 × 3.034` | X[`-150..150`] Y[`-150..150`] Z[`-300..3.4`] | 3,840 | 12 (BaseBeam×9, Base×3) |
| **Foundation Turret** | `BR_FoundationTurret` | `150 × 150 × 303.4` | `1.500 × 1.500 × 3.034` | X[`-75..75`] Y[`-75..75`] Z[`-300..3.4`] | 1,288 | 6 (Base×3, BaseBeam×3) |

## 02. Floors & Circular Discs

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Disc 150 Floor** | `BR_Disc150Floor` | `300 × 300 × 37.5` | `3.000 × 3.000 × 0.375` | X[`-150..150`] Y[`-150..150`] Z[`-37.5..0`] | 384 | 9 (Base×5, BaseBeam×4) |
| **Disc 300 Floor** | `BR_Disc300Floor` | `600 × 600 × 37.5` | `6.000 × 6.000 × 0.375` | X[`-300..300`] Y[`-300..300`] Z[`-37.5..0`] | 384 | 17 (Base×9, BaseBeam×8) |
| **Floor Bend** | `BR_FloorBend` | `212.1 × 300 × 39` | `2.121 × 3.000 × 0.390` | X[`-106.1..106.1`] Y[`-150..150`] Z[`-37.5..1.5`] | 1,236 | 10 (BaseBeam×7, Base×3) |
| **Floor Large** | `BR_FloorLarge` | `300 × 300 × 37.5` | `3.000 × 3.000 × 0.375` | X[`-150..150`] Y[`-150..150`] Z[`-37.5..0`] | 188 | 16 (BaseBeam×12, Base×4) |
| **Floor Large Triangle** | `BR_FloorLargeTriangle` | `300 × 259.8 × 37.5` | `3.000 × 2.598 × 0.375` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-37.5..0`] | 8 | 12 (BaseBeam×9, Base×3) |
| **Floor Medium** | `BR_FloorMedium` | `150 × 150 × 37.5` | `1.500 × 1.500 × 0.375` | X[`-75..75`] Y[`-75..75`] Z[`-37.5..0`] | 188 | 8 (Base×4, BaseBeam×4) |
| **Floor Medium Triangle** | `BR_FloorMediumTriangle` | `150 × 129.9 × 37.5` | `1.500 × 1.299 × 0.375` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-37.5..0`] | 8 | 6 (Base×3, BaseBeam×3) |
| **Floor Round** | `BR_FloorRound` | `300 × 300 × 39` | `3.000 × 3.000 × 0.390` | X[`-150..150`] Y[`-150..150`] Z[`-37.5..1.5`] | 2,224 | 12 (BaseBeam×9, Base×3) |
| **Floor Small** | `BR_FloorSmall` | `75 × 75 × 37.5` | `0.750 × 0.750 × 0.375` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-37.5..0`] | 188 | 4 (Base×4) |
| **Floor Turret** | `BR_FloorTurret` | `150 × 150 × 39` | `1.500 × 1.500 × 0.390` | X[`-75..75`] Y[`-75..75`] Z[`-37.5..1.5`] | 1,720 | 6 (Base×3, BaseBeam×3) |
| **Half Disc 150 Floor** | `BR_HalfDisc150Floor` | `300 × 150 × 37.5` | `3.000 × 1.500 × 0.375` | X[`-150..150`] Y[`-75..75`] Z[`-37.5..0`] | 196 | 8 (Base×4, BaseBeam×4) |
| **Half Disc 300 Floor** | `BR_HalfDisc300Floor` | `600 × 300 × 37.5` | `6.000 × 3.000 × 0.375` | X[`-300..300`] Y[`-150..150`] Z[`-37.5..0`] | 196 | 16 (Base×8, BaseBeam×8) |

## 03. Walls, Doorframes & Openings

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Gate Frame Large** | `BR_GateFrameLarge` | `300 × 28 × 300` | `3.000 × 0.280 × 3.000` | X[`-150..150`] Y[`-14..14`] Z[`0..300`] | 940 | 18 (BaseBeam×12, Base×4) |
| **Wall Half** | `BR_WallHalf` | `150 × 37.5 × 150` | `1.500 × 0.375 × 1.500` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..150`] | 188 | 8 (Base×4, BaseBeam×4) |
| **Wall Large** | `BR_WallLarge` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 188 | 16 (BaseBeam×12, Base×4) |
| **Wall Large Arch** | `BR_WallLargeArch` | `299.3 × 44.5 × 299.2` | `2.993 × 0.445 × 2.992` | X[`-149.6..149.6`] Y[`-22.3..22.3`] Z[`0..299.2`] | 3,196 | 16 (BaseBeam×12, Base×4) |
| **Wall Large Arched Doorframe** | `BR_WallLargeArchedDoorframe` | `300 × 55.5 × 296` | `3.000 × 0.555 × 2.960` | X[`-150..150`] Y[`-27.8..27.8`] Z[`0..296`] | 11,856 | 17 (BaseBeam×12, Base×4) |
| **Wall Large Doorframe** | `BR_WallLargeDoorframe` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 564 | 17 (BaseBeam×12, Base×4) |
| **Wall Large Double Doorframe** | `BR_WallLargeDoubleDoorframe` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 564 | 18 (BaseBeam×12, Base×4) |
| **Wall Large Gothic Doorframe** | `BR_WallLargeGothicDoorframe` | `300 × 55.5 × 296` | `3.000 × 0.555 × 2.960` | X[`-150..150`] Y[`-27.8..27.8`] Z[`0..296`] | 9,920 | 18 (BaseBeam×12, Base×4) |
| **Wall Large Narrow Doorframe** | `BR_WallLargeNarrowDoorframe` | `150 × 37.5 × 300` | `1.500 × 0.375 × 3.000` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..300`] | 564 | 13 (BaseBeam×8, Base×4) |
| **Wall Large Narrow Windowframe** | `BR_WallLargeNarrowWindowframe` | `150 × 37.5 × 300` | `1.500 × 0.375 × 3.000` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..300`] | 752 | 13 (BaseBeam×8, Base×4) |
| **Wall Large Windowframe** | `BR_WallLargeWindowframe` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 752 | 17 (BaseBeam×12, Base×4) |
| **Wall Large Windowframe Double 01** | `BR_WallLargeWindowframeDouble01` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 752 | 18 (BaseBeam×12, Base×4) |
| **Wall Narrow** | `BR_WallNarrow` | `150 × 37.5 × 300` | `1.500 × 0.375 × 3.000` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..300`] | 188 | 12 (BaseBeam×8, Base×4) |
| **Wall Quarter** | `BR_WallQuarter` | `75 × 37.5 × 75` | `0.750 × 0.375 × 0.750` | X[`-37.5..37.5`] Y[`-18.8..18.8`] Z[`0..75`] | 188 | 4 (Base×4) |

## 04. Curved Walls (Bend, Round & Turret)

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Bend Entrance** | `BR_BendEntrance` | `225.4 × 119.9 × 300` | `2.254 × 1.199 × 3.000` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..300`] | 276 | 13 (BaseBeam×8, Base×4) |
| **Bend Frame** | `BR_BendFrame` | `225.4 × 119.9 × 300` | `2.254 × 1.199 × 3.000` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..300`] | 352 | 12 (BaseBeam×8, Base×4) |
| **Bend Low** | `BR_BendLow` | `225.4 × 119.9 × 150` | `2.254 × 1.199 × 1.500` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..150`] | 236 | 8 (Base×4, BaseBeam×4) |
| **Bend Low Frame** | `BR_BendLowFrame` | `225.4 × 119.9 × 150` | `2.254 × 1.199 × 1.500` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..150`] | 352 | 8 (Base×4, BaseBeam×4) |
| **Bend Low Window** | `BR_BendLowWindow` | `225.4 × 119.9 × 150` | `2.254 × 1.199 × 1.500` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..150`] | 468 | 8 (Base×4, BaseBeam×4) |
| **Bend Window** | `BR_BendWindow` | `225.4 × 119.9 × 300` | `2.254 × 1.199 × 3.000` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..300`] | 468 | 12 (BaseBeam×8, Base×4) |
| **Round Entrance** | `BR_RoundEntrance` | `318.8 × 318.7 × 300` | `3.188 × 3.187 × 3.000` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..300`] | 516 | 17 (BaseBeam×12, Base×4) |
| **Round Frame** | `BR_RoundFrame` | `318.8 × 318.7 × 300` | `3.188 × 3.187 × 3.000` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..300`] | 708 | 16 (BaseBeam×12, Base×4) |
| **Round Low** | `BR_RoundLow` | `318.8 × 318.7 × 150` | `3.188 × 3.187 × 1.500` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..150`] | 444 | 12 (BaseBeam×8, Base×4) |
| **Round Low Frame** | `BR_RoundLowFrame` | `318.8 × 318.7 × 150` | `3.188 × 3.187 × 1.500` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..150`] | 708 | 12 (BaseBeam×8, Base×4) |
| **Round Low Window** | `BR_RoundLowWindow` | `318.8 × 318.7 × 150` | `3.188 × 3.187 × 1.500` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..150`] | 940 | 12 (BaseBeam×8, Base×4) |
| **Round Window** | `BR_RoundWindow` | `318.8 × 318.7 × 300` | `3.188 × 3.187 × 3.000` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..300`] | 940 | 16 (BaseBeam×12, Base×4) |
| **Turret Entrance** | `BR_TurretEntrance` | `168.8 × 168.7 × 300` | `1.688 × 1.687 × 3.000` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..300`] | 276 | 13 (BaseBeam×8, Base×4) |
| **Turret Frame** | `BR_TurretFrame` | `168.8 × 168.7 × 300` | `1.688 × 1.687 × 3.000` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..300`] | 352 | 12 (BaseBeam×8, Base×4) |
| **Turret Low** | `BR_TurretLow` | `168.8 × 168.7 × 150` | `1.688 × 1.687 × 1.500` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..150`] | 236 | 8 (Base×4, BaseBeam×4) |
| **Turret Low Frame** | `BR_TurretLowFrame` | `168.8 × 168.7 × 150` | `1.688 × 1.687 × 1.500` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..150`] | 352 | 8 (Base×4, BaseBeam×4) |
| **Turret Low Window** | `BR_TurretLowWindow` | `168.8 × 168.7 × 150` | `1.688 × 1.687 × 1.500` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..150`] | 468 | 8 (Base×4, BaseBeam×4) |
| **Turret Window** | `BR_TurretWindow` | `168.8 × 168.7 × 300` | `1.688 × 1.687 × 3.000` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..300`] | 468 | 12 (BaseBeam×8, Base×4) |
| **Wall Bend** | `BR_WallBend` | `225.4 × 119.9 × 300` | `2.254 × 1.199 × 3.000` | X[`-106.1..119.3`] Y[`-62.7..57.2`] Z[`0..300`] | 236 | 12 (BaseBeam×8, Base×4) |
| **Wall Round** | `BR_WallRound` | `318.8 × 318.7 × 300` | `3.188 × 3.187 × 3.000` | X[`-150..168.8`] Y[`-168.7..150`] Z[`0..300`] | 444 | 16 (BaseBeam×12, Base×4) |
| **Wall Turret** | `BR_WallTurret` | `168.8 × 168.7 × 300` | `1.688 × 1.687 × 3.000` | X[`-75..93.8`] Y[`-93.7..75`] Z[`0..300`] | 236 | 12 (BaseBeam×8, Base×4) |

## 05. Gables & Inverted Gables

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Gable Large Diagonal** | `BR_GableLargeDiagonal` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 128 | 12 (BaseBeam×9, Base×3) |
| **Gable Large Diagonal Inverted** | `BR_GableLargeDiagonalInverted` | `300 × 37.5 × 300` | `3.000 × 0.375 × 3.000` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..300`] | 128 | 12 (BaseBeam×9, Base×3) |
| **Gable Large Shallow** | `BR_GableLargeShallow` | `300 × 37.5 × 150` | `3.000 × 0.375 × 1.500` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 10 (BaseBeam×7, Base×3) |
| **Gable Large Shallow Inverted** | `BR_GableLargeShallowInverted` | `300 × 37.5 × 150` | `3.000 × 0.375 × 1.500` | X[`-150..150`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 10 (BaseBeam×7, Base×3) |
| **Gable Large Steep** | `BR_GableLargeSteep` | `150 × 37.5 × 300` | `1.500 × 0.375 × 3.000` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..300`] | 128 | 10 (BaseBeam×7, Base×3) |
| **Gable Large Steep Inverted** | `BR_GableLargeSteepInverted` | `150 × 37.5 × 300` | `1.500 × 0.375 × 3.000` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..300`] | 128 | 10 (BaseBeam×7, Base×3) |
| **Gable Medium Diagonal** | `BR_GableMediumDiagonal` | `150 × 37.5 × 150` | `1.500 × 0.375 × 1.500` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 6 (Base×3, BaseBeam×3) |
| **Gable Medium Diagonal Inverted** | `BR_GableMediumDiagonalInverted` | `150 × 37.5 × 150` | `1.500 × 0.375 × 1.500` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 6 (Base×3, BaseBeam×3) |
| **Gable Medium Shallow** | `BR_GableMediumShallow` | `150 × 37.5 × 75` | `1.500 × 0.375 × 0.750` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..75`] | 128 | 5 (Base×3, BaseBeam×2) |
| **Gable Medium Shallow Inverted** | `BR_GableMediumShallowInverted` | `150 × 37.5 × 75` | `1.500 × 0.375 × 0.750` | X[`-75..75`] Y[`-18.8..18.8`] Z[`0..75`] | 128 | 5 (Base×3, BaseBeam×2) |
| **Gable Medium Steep** | `BR_GableMediumSteep` | `75 × 37.5 × 150` | `0.750 × 0.375 × 1.500` | X[`-37.5..37.5`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 5 (Base×3, BaseBeam×2) |
| **Gable Medium Steep Inverted** | `BR_GableMediumSteepInverted` | `75 × 37.5 × 150` | `0.750 × 0.375 × 1.500` | X[`-37.5..37.5`] Y[`-18.8..18.8`] Z[`0..150`] | 128 | 5 (Base×3, BaseBeam×2) |

## 06. Roofs, Domes & Conical Caps

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Disc 150 Shallow** | `BR_Disc150Shallow` | `340 × 340 × 111.8` | `3.400 × 3.400 × 1.118` | X[`-170..170`] Y[`-170..170`] Z[`-60.9..50.9`] | 384 | 9 (Base×5, BaseBeam×4) |
| **Disc 150 Steep** | `BR_Disc150Steep` | `340 × 340 × 203.9` | `3.400 × 3.400 × 2.039` | X[`-170..170`] Y[`-170..170`] Z[`-112..92`] | 384 | 9 (Base×5, BaseBeam×4) |
| **Disc 300 Shallow** | `BR_Disc300Shallow` | `640 × 640 × 186.8` | `6.400 × 6.400 × 1.868` | X[`-320..320`] Y[`-320..320`] Z[`-98.4..88.4`] | 384 | 17 (Base×9, BaseBeam×8) |
| **Disc 300 Steep** | `BR_Disc300Steep` | `640 × 640 × 353.9` | `6.400 × 6.400 × 3.539` | X[`-320..320`] Y[`-320..320`] Z[`-187..167`] | 384 | 17 (Base×9, BaseBeam×8) |
| **Dome Bend** | `BR_DomeBend` | `221.6 × 314 × 314` | `2.216 × 3.140 × 3.140` | X[`-106.1..115.5`] Y[`-164..150`] Z[`-150..164`] | 4,704 | 10 (BaseBeam×7, Base×3) |
| **Dome Round** | `BR_DomeRound` | `314 × 314 × 314` | `3.140 × 3.140 × 3.140` | X[`-150..164`] Y[`-164..150`] Z[`-150..164`] | 9,408 | 12 (BaseBeam×9, Base×3) |
| **Dome Turret** | `BR_DomeTurret` | `164 × 164 × 164` | `1.640 × 1.640 × 1.640` | X[`-75..89`] Y[`-89..75`] Z[`-75..89`] | 2,784 | 6 (Base×3, BaseBeam×3) |
| **Extended Roof Large** | `BR_ExtendedRoofLarge` | `332 × 300 × 356` | `3.320 × 3.000 × 3.560` | X[`-150..182`] Y[`-150..150`] Z[`-194..162`] | 12 | 16 (BaseBeam×12, Base×4) |
| **Flat Roof Large 01** | `BR_FlatRoofLarge01` | `300 × 300 × 24` | `3.000 × 3.000 × 0.240` | X[`-150..150`] Y[`-150..150`] Z[`-24..0`] | 12 | 16 (BaseBeam×12, Base×4) |
| **Flat Roof Large 02** | `BR_FlatRoofLarge02` | `300 × 300 × 24` | `3.000 × 3.000 × 0.240` | X[`-150..150`] Y[`-150..150`] Z[`-24..0`] | 12 | 16 (BaseBeam×12, Base×4) |
| **Flat Roof Medium 01** | `BR_FlatRoofMedium01` | `150 × 150 × 24` | `1.500 × 1.500 × 0.240` | X[`-75..75`] Y[`-75..75`] Z[`-24..0`] | 12 | 8 (Base×4, BaseBeam×4) |
| **Flat Roof Medium 02** | `BR_FlatRoofMedium02` | `150 × 150 × 24` | `1.500 × 1.500 × 0.240` | X[`-75..75`] Y[`-75..75`] Z[`-24..0`] | 12 | 8 (Base×4, BaseBeam×4) |
| **Half Disc 150 Shallow** | `BR_HalfDisc150Shallow` | `340 × 170 × 111.8` | `3.400 × 1.700 × 1.118` | X[`-170..170`] Y[`-95..75`] Z[`-60.9..50.9`] | 196 | 8 (Base×4, BaseBeam×4) |
| **Half Disc 150 Steep** | `BR_HalfDisc150Steep` | `340 × 170 × 203.9` | `3.400 × 1.700 × 2.039` | X[`-170..170`] Y[`-95..75`] Z[`-112..92`] | 196 | 8 (Base×4, BaseBeam×4) |
| **Half Disc 300 Shallow** | `BR_HalfDisc300Shallow` | `640 × 320 × 186.8` | `6.400 × 3.200 × 1.868` | X[`-320..320`] Y[`-170..150`] Z[`-98.4..88.4`] | 196 | 16 (Base×8, BaseBeam×8) |
| **Half Disc 300 Steep** | `BR_HalfDisc300Steep` | `640 × 320 × 353.9` | `6.400 × 3.200 × 3.539` | X[`-320..320`] Y[`-170..150`] Z[`-187..167`] | 196 | 16 (Base×8, BaseBeam×8) |
| **Roof Large Diagonal** | `BR_RoofLargeDiagonal` | `317.9 × 300 × 317.9` | `3.179 × 3.000 × 3.179` | X[`-157.1..160.9`] Y[`-150..150`] Z[`-157.1..160.9`] | 8,084 | 16 (BaseBeam×12, Base×4) |
| **Roof Large End Diagonal A** | `BR_RoofLargeEndDiagonalA` | `300 × 300 × 324` | `3.000 × 3.000 × 3.240` | X[`-150..150`] Y[`-150..150`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large End Diagonal B** | `BR_RoofLargeEndDiagonalB` | `300 × 300 × 324` | `3.000 × 3.000 × 3.240` | X[`-150..150`] Y[`-150..150`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large End Shallow A** | `BR_RoofLargeEndShallowA` | `300 × 300 × 174` | `3.000 × 3.000 × 1.740` | X[`-150..150`] Y[`-150..150`] Z[`-87..87`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large End Shallow B** | `BR_RoofLargeEndShallowB` | `300 × 300 × 174` | `3.000 × 3.000 × 1.740` | X[`-150..150`] Y[`-150..150`] Z[`-87..87`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large End Steep A** | `BR_RoofLargeEndSteepA` | `150 × 300 × 324` | `1.500 × 3.000 × 3.240` | X[`-75..75`] Y[`-150..150`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large End Steep B** | `BR_RoofLargeEndSteepB` | `150 × 300 × 324` | `1.500 × 3.000 × 3.240` | X[`-75..75`] Y[`-150..150`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large Hip Diagonal** | `BR_RoofLargeHipDiagonal` | `300 × 300 × 330` | `3.000 × 3.000 × 3.300` | X[`-150..150`] Y[`-150..150`] Z[`-162..168`] | 1,312 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Hip Shallow** | `BR_RoofLargeHipShallow` | `300 × 300 × 180` | `3.000 × 3.000 × 1.800` | X[`-150..150`] Y[`-150..150`] Z[`-87..93`] | 1,096 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Hip Steep** | `BR_RoofLargeHipSteep` | `150 × 150 × 324` | `1.500 × 1.500 × 3.240` | X[`-75..75`] Y[`-75..75`] Z[`-162..162`] | 16 | 12 (BaseBeam×8, Base×4) |
| **Roof Large Shallow** | `BR_RoofLargeShallow` | `310.8 × 300 × 174.6` | `3.108 × 3.000 × 1.746` | X[`-154.3..156.5`] Y[`-150..150`] Z[`-84.7..89.9`] | 6,956 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Steep** | `BR_RoofLargeSteep` | `150 × 300 × 324` | `1.500 × 3.000 × 3.240` | X[`-75..75`] Y[`-150..150`] Z[`-162..162`] | 12 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Triangle Diagonal** | `BR_RoofLargeTriangleDiagonal` | `300 × 259.8 × 330` | `3.000 × 2.598 × 3.300` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-162..168`] | 636 | 12 (BaseBeam×9, Base×3) |
| **Roof Large Triangle Diagonal Inverted** | `BR_RoofLargeTriangleDiagonalInverted` | `300 × 259.8 × 330` | `3.000 × 2.598 × 3.300` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-162..168`] | 628 | 12 (BaseBeam×9, Base×3) |
| **Roof Large Triangle Shallow** | `BR_RoofLargeTriangleShallow` | `300 × 259.8 × 180` | `3.000 × 2.598 × 1.800` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-87..93`] | 428 | 12 (BaseBeam×9, Base×3) |
| **Roof Large Triangle Shallow Inverted** | `BR_RoofLargeTriangleShallowInverted` | `300 × 259.8 × 179.4` | `3.000 × 2.598 × 1.794` | X[`-150..150`] Y[`-86.6..173.2`] Z[`-87..92.4`] | 488 | 12 (BaseBeam×9, Base×3) |
| **Roof Large Triangle Steep** | `BR_RoofLargeTriangleSteep` | `150 × 129.9 × 324` | `1.500 × 1.299 × 3.240` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large Triangle Steep Inverted** | `BR_RoofLargeTriangleSteepInverted` | `150 × 129.9 × 324` | `1.500 × 1.299 × 3.240` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-162..162`] | 8 | 10 (BaseBeam×7, Base×3) |
| **Roof Large Valley Diagonal** | `BR_RoofLargeValleyDiagonal` | `300 × 300 × 330` | `3.000 × 3.000 × 3.300` | X[`-150..150`] Y[`-150..150`] Z[`-162..168`] | 1,296 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Valley Shallow** | `BR_RoofLargeValleyShallow` | `300 × 300 × 180` | `3.000 × 3.000 × 1.800` | X[`-150..150`] Y[`-150..150`] Z[`-87..93`] | 1,104 | 16 (BaseBeam×12, Base×4) |
| **Roof Large Valley Steep** | `BR_RoofLargeValleySteep` | `150 × 150 × 324` | `1.500 × 1.500 × 3.240` | X[`-75..75`] Y[`-75..75`] Z[`-162..162`] | 16 | 12 (BaseBeam×8, Base×4) |
| **Roof Medium Diagonal** | `BR_RoofMediumDiagonal` | `167.9 × 150 × 167.9` | `1.679 × 1.500 × 1.679` | X[`-82.1..85.9`] Y[`-75..75`] Z[`-82.1..85.9`] | 2,444 | 8 (BaseBeam×4, Base×4) |
| **Roof Medium End Diagonal A** | `BR_RoofMediumEndDiagonalA` | `150 × 150 × 174` | `1.500 × 1.500 × 1.740` | X[`-75..75`] Y[`-75..75`] Z[`-87..87`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium End Diagonal B** | `BR_RoofMediumEndDiagonalB` | `150 × 150 × 174` | `1.500 × 1.500 × 1.740` | X[`-75..75`] Y[`-75..75`] Z[`-87..87`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium End Shallow A** | `BR_RoofMediumEndShallowA` | `150 × 150 × 99` | `1.500 × 1.500 × 0.990` | X[`-75..75`] Y[`-75..75`] Z[`-49.5..49.5`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium End Shallow B** | `BR_RoofMediumEndShallowB` | `150 × 150 × 99` | `1.500 × 1.500 × 0.990` | X[`-75..75`] Y[`-75..75`] Z[`-49.5..49.5`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium End Steep A** | `BR_RoofMediumEndSteepA` | `75 × 150 × 174` | `0.750 × 1.500 × 1.740` | X[`-37.5..37.5`] Y[`-75..75`] Z[`-87..87`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium End Steep B** | `BR_RoofMediumEndSteepB` | `75 × 150 × 174` | `0.750 × 1.500 × 1.740` | X[`-37.5..37.5`] Y[`-75..75`] Z[`-87..87`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium Hip Diagonal** | `BR_RoofMediumHipDiagonal` | `150 × 150 × 180` | `1.500 × 1.500 × 1.800` | X[`-75..75`] Y[`-75..75`] Z[`-87..93`] | 448 | 8 (Base×4, BaseBeam×4) |
| **Roof Medium Hip Shallow** | `BR_RoofMediumHipShallow` | `150 × 150 × 105` | `1.500 × 1.500 × 1.050` | X[`-75..75`] Y[`-75..75`] Z[`-49.5..55.5`] | 448 | 8 (Base×4, BaseBeam×4) |
| **Roof Medium Hip Steep** | `BR_RoofMediumHipSteep` | `75 × 75 × 174` | `0.750 × 0.750 × 1.740` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-87..87`] | 16 | 6 (Base×4, BaseBeam×2) |
| **Roof Medium Shallow** | `BR_RoofMediumShallow` | `150 × 150 × 105` | `1.500 × 1.500 × 1.050` | X[`-75..75`] Y[`-75..75`] Z[`-49.5..55.5`] | 336 | 8 (BaseBeam×4, Base×4) |
| **Roof Medium Steep** | `BR_RoofMediumSteep` | `75 × 150 × 174` | `0.750 × 1.500 × 1.740` | X[`-37.5..37.5`] Y[`-75..75`] Z[`-87..87`] | 12 | 8 (Base×4, BaseBeam×4) |
| **Roof Medium Triangle Diagonal** | `BR_RoofMediumTriangleDiagonal` | `150 × 129.9 × 180` | `1.500 × 1.299 × 1.800` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-87..93`] | 232 | 6 (Base×3, BaseBeam×3) |
| **Roof Medium Triangle Diagonal Inverted** | `BR_RoofMediumTriangleDiagonalInverted` | `150 × 129.9 × 178.8` | `1.500 × 1.299 × 1.788` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-87..91.8`] | 228 | 6 (Base×3, BaseBeam×3) |
| **Roof Medium Triangle Shallow** | `BR_RoofMediumTriangleShallow` | `150 × 129.9 × 105` | `1.500 × 1.299 × 1.050` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-49.5..55.5`] | 176 | 6 (Base×3, BaseBeam×3) |
| **Roof Medium Triangle Shallow Inverted** | `BR_RoofMediumTriangleShallowInverted` | `150 × 129.9 × 104.4` | `1.500 × 1.299 × 1.044` | X[`-75..75`] Y[`-43.3..86.6`] Z[`-49.5..54.9`] | 200 | 6 (Base×3, BaseBeam×3) |
| **Roof Medium Triangle Steep** | `BR_RoofMediumTriangleSteep` | `75 × 65 × 174` | `0.750 × 0.650 × 1.740` | X[`-37.5..37.5`] Y[`21.7..86.6`] Z[`-87..87`] | 8 | 3 (Base×3) |
| **Roof Medium Triangle Steep Inverted** | `BR_RoofMediumTriangleSteepInverted` | `75 × 65 × 174` | `0.750 × 0.650 × 1.740` | X[`-37.5..37.5`] Y[`21.7..86.6`] Z[`-87..87`] | 8 | 3 (Base×3) |
| **Roof Medium Valley Diagonal** | `BR_RoofMediumValleyDiagonal` | `150 × 150 × 180` | `1.500 × 1.500 × 1.800` | X[`-75..75`] Y[`-75..75`] Z[`-87..93`] | 432 | 8 (Base×4, BaseBeam×4) |
| **Roof Medium Valley Shallow** | `BR_RoofMediumValleyShallow` | `150 × 150 × 105` | `1.500 × 1.500 × 1.050` | X[`-75..75`] Y[`-75..75`] Z[`-49.5..55.5`] | 432 | 8 (Base×4, BaseBeam×4) |
| **Roof Medium Valley Steep** | `BR_RoofMediumValleySteep` | `75 × 75 × 174` | `0.750 × 0.750 × 1.740` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-87..87`] | 16 | 6 (Base×4, BaseBeam×2) |
| **Roof Pitch Bell 150** | `BR_RoofPitchBell150` | `150 × 150 × 145` | `1.500 × 1.500 × 1.450` | X[`-75..75`] Y[`-75..75`] Z[`-52..93`] | 700 | 8 (Base×4, BaseBeam×4) |
| **Roof Pitch Bell 300** | `BR_RoofPitchBell300` | `150 × 300 × 145` | `1.500 × 3.000 × 1.450` | X[`-75..75`] Y[`-150..150`] Z[`-52..93`] | 916 | 12 (BaseBeam×8, Base×4) |
| **Roof Pitch Mansard 150** | `BR_RoofPitchMansard150` | `150 × 150 × 144.6` | `1.500 × 1.500 × 1.446` | X[`-75..75`] Y[`-75..75`] Z[`-89.1..55.5`] | 700 | 8 (Base×4, BaseBeam×4) |
| **Roof Pitch Mansard 300** | `BR_RoofPitchMansard300` | `150 × 300 × 144.6` | `1.500 × 3.000 × 1.446` | X[`-75..75`] Y[`-150..150`] Z[`-89.1..55.5`] | 916 | 12 (BaseBeam×8, Base×4) |
| **Roof Pitch Spire 150** | `BR_RoofPitchSpire150` | `150 × 150 × 257.1` | `1.500 × 1.500 × 2.571` | X[`-75..75`] Y[`-75..75`] Z[`-89.1..168`] | 808 | 8 (Base×4, BaseBeam×4) |
| **Roof Pitch Spire 300** | `BR_RoofPitchSpire300` | `150 × 300 × 257.1` | `1.500 × 3.000 × 2.571` | X[`-75..75`] Y[`-150..150`] Z[`-89.1..168`] | 1,096 | 12 (BaseBeam×8, Base×4) |
| **Roof Shallow Bend** | `BR_RoofShallowBend` | `226.3 × 320 × 193.9` | `2.263 × 3.200 × 1.939` | X[`-106.1..120.2`] Y[`-170..150`] Z[`-98.4..95.4`] | 772 | 10 (BaseBeam×7, Base×3) |
| **Roof Shallow Round** | `BR_RoofShallowRound` | `320 × 320 × 193.9` | `3.200 × 3.200 × 1.939` | X[`-150..170`] Y[`-170..150`] Z[`-98.4..95.4`] | 1,540 | 12 (BaseBeam×9, Base×3) |
| **Roof Shallow Turret** | `BR_RoofShallowTurret` | `170 × 170 × 118.9` | `1.700 × 1.700 × 1.189` | X[`-75..95`] Y[`-95..75`] Z[`-60.9..57.9`] | 660 | 6 (Base×3, BaseBeam×3) |
| **Roof Small Diagonal** | `BR_RoofSmallDiagonal` | `75 × 75 × 105` | `0.750 × 0.750 × 1.050` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-49.5..55.5`] | 132 | 4 (Base×4) |
| **Roof Small Hip Diagonal** | `BR_RoofSmallHipDiagonal` | `75 × 75 × 105` | `0.750 × 0.750 × 1.050` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-49.5..55.5`] | 184 | 4 (Base×4) |
| **Roof Small Hip Shallow** | `BR_RoofSmallHipShallow` | `75 × 75 × 67.5` | `0.750 × 0.750 × 0.675` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-30.8..36.7`] | 184 | 4 (Base×4) |
| **Roof Small Hip Steep** | `BR_RoofSmallHipSteep` | `37.5 × 37.5 × 99` | `0.375 × 0.375 × 0.990` | X[`-18.7..18.8`] Y[`-18.7..18.8`] Z[`-49.5..49.5`] | 16 | 4 (Base×4) |
| **Roof Small Shallow** | `BR_RoofSmallShallow` | `75 × 75 × 67.5` | `0.750 × 0.750 × 0.675` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-30.8..36.7`] | 132 | 4 (Base×4) |
| **Roof Small Steep** | `BR_RoofSmallSteep` | `37.5 × 75 × 99` | `0.375 × 0.750 × 0.990` | X[`-18.7..18.8`] Y[`-37.5..37.5`] Z[`-49.5..49.5`] | 12 | 6 (Base×4, BaseBeam×2) |
| **Roof Small Valley Diagonal** | `BR_RoofSmallValleyDiagonal` | `75 × 75 × 105` | `0.750 × 0.750 × 1.050` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-49.5..55.5`] | 192 | 4 (Base×4) |
| **Roof Small Valley Shallow** | `BR_RoofSmallValleyShallow` | `75 × 75 × 67.5` | `0.750 × 0.750 × 0.675` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-30.8..36.7`] | 192 | 4 (Base×4) |
| **Roof Small Valley Steep** | `BR_RoofSmallValleySteep` | `37.5 × 37.5 × 99` | `0.375 × 0.375 × 0.990` | X[`-18.7..18.8`] Y[`-18.7..18.8`] Z[`-49.5..49.5`] | 16 | 4 (Base×4) |
| **Roof Steep Bend** | `BR_RoofSteepBend` | `226.3 × 320 × 362.6` | `2.263 × 3.200 × 3.626` | X[`-106.1..120.2`] Y[`-170..150`] Z[`-187..175.7`] | 904 | 10 (BaseBeam×7, Base×3) |
| **Roof Steep Round** | `BR_RoofSteepRound` | `320 × 320 × 362.6` | `3.200 × 3.200 × 3.626` | X[`-150..170`] Y[`-170..150`] Z[`-187..175.7`] | 1,804 | 12 (BaseBeam×9, Base×3) |
| **Roof Steep Turret** | `BR_RoofSteepTurret` | `170 × 170 × 212.6` | `1.700 × 1.700 × 2.126` | X[`-75..95`] Y[`-95..75`] Z[`-112..100.7`] | 660 | 6 (Base×3, BaseBeam×3) |

## 07. Roof Trims, Ridges, Eaves, Verges & Links

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Roof Eave 150** | `BR_RoofEave150` | `25.5 × 150 × 51.4` | `0.255 × 1.500 × 0.514` | X[`-6.5..19`] Y[`-75..75`] Z[`-39.4..12`] | 788 | 3 (Base×2, BaseBeam×1) |
| **Roof Eave 300** | `BR_RoofEave300` | `25.5 × 300 × 51.4` | `0.255 × 3.000 × 0.514` | X[`-6.5..19`] Y[`-150..150`] Z[`-39.4..12`] | 1,388 | 5 (BaseBeam×3, Base×2) |
| **Roof Eave 75** | `BR_RoofEave75` | `25.5 × 75 × 51.4` | `0.255 × 0.750 × 0.514` | X[`-6.5..19`] Y[`-37.5..37.5`] Z[`-39.4..12`] | 488 | 2 (Base×2) |
| **Roof Eave Short** | `BR_RoofEaveShort` | `26.1 × 37.5 × 48.9` | `0.261 × 0.375 × 0.489` | X[`-6.5..19.6`] Y[`-18.7..18.8`] Z[`-36.9..12`] | 388 | 2 (Base×2) |
| **Roof Edge Diagonal Corner** | `BR_RoofEdgeDiagonalCorner` | `37.5 × 37.5 × 69.6` | `0.375 × 0.375 × 0.696` | X[`-18.7..18.8`] Y[`-18.7..18.8`] Z[`-32.8..36.7`] | 224 | 4 (Base×4) |
| **Roof Edge Diagonal Lip** | `BR_RoofEdgeDiagonalLip` | `37.5 × 75 × 69.6` | `0.375 × 0.750 × 0.696` | X[`-18.7..18.8`] Y[`-37.5..37.5`] Z[`-32.8..36.7`] | 248 | 4 (Base×4) |
| **Roof Edge Diagonal Quarter** | `BR_RoofEdgeDiagonalQuarter` | `75 × 75 × 107.1` | `0.750 × 0.750 × 1.071` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-51.6..55.5`] | 308 | 4 (Base×4) |
| **Roof Edge Diagonal Slip** | `BR_RoofEdgeDiagonalSlip` | `75 × 37.5 × 107.1` | `0.750 × 0.375 × 1.071` | X[`-37.5..37.5`] Y[`-18.7..18.8`] Z[`-51.6..55.5`] | 260 | 4 (Base×4) |
| **Roof Edge Shallow Corner** | `BR_RoofEdgeShallowCorner` | `37.5 × 37.5 × 51.2` | `0.375 × 0.375 × 0.512` | X[`-18.7..18.8`] Y[`-18.7..18.8`] Z[`-23.8..27.4`] | 224 | 4 (Base×4) |
| **Roof Edge Shallow Lip** | `BR_RoofEdgeShallowLip` | `37.5 × 75 × 51.2` | `0.375 × 0.750 × 0.512` | X[`-18.7..18.8`] Y[`-37.5..37.5`] Z[`-23.8..27.4`] | 248 | 4 (Base×4) |
| **Roof Edge Shallow Quarter** | `BR_RoofEdgeShallowQuarter` | `75 × 75 × 70` | `0.750 × 0.750 × 0.700` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-33.2..36.7`] | 308 | 4 (Base×4) |
| **Roof Edge Shallow Slip** | `BR_RoofEdgeShallowSlip` | `75 × 37.5 × 70` | `0.750 × 0.375 × 0.700` | X[`-37.5..37.5`] Y[`-18.7..18.8`] Z[`-33.2..36.7`] | 260 | 4 (Base×4) |
| **Roof Edge Steep Corner** | `BR_RoofEdgeSteepCorner` | `37.5 × 37.5 × 106.9` | `0.375 × 0.375 × 1.069` | X[`-18.7..18.8`] Y[`-18.7..18.8`] Z[`-51.4..55.5`] | 260 | 4 (Base×4) |
| **Roof Edge Steep Lip** | `BR_RoofEdgeSteepLip` | `37.5 × 75 × 106.9` | `0.375 × 0.750 × 1.069` | X[`-18.7..18.8`] Y[`-37.5..37.5`] Z[`-51.4..55.5`] | 308 | 4 (Base×4) |
| **Roof Edge Steep Quarter** | `BR_RoofEdgeSteepQuarter` | `75 × 75 × 181.9` | `0.750 × 0.750 × 1.819` | X[`-37.5..37.5`] Y[`-37.5..37.5`] Z[`-88.9..93`] | 368 | 4 (Base×4) |
| **Roof Edge Steep Slip** | `BR_RoofEdgeSteepSlip` | `75 × 37.5 × 181.9` | `0.750 × 0.375 × 1.819` | X[`-37.5..37.5`] Y[`-18.7..18.8`] Z[`-88.9..93`] | 296 | 4 (Base×4) |
| **Roof Link Diagonal 150** | `BR_RoofLinkDiagonal150` | `300 × 150 × 332.1` | `3.000 × 1.500 × 3.321` | X[`-150..150`] Y[`-75..75`] Z[`-164.1..168`] | 836 | 12 (BaseBeam×8, Base×4) |
| **Roof Link Diagonal 75** | `BR_RoofLinkDiagonal75` | `300 × 75 × 332.1` | `3.000 × 0.750 × 3.321` | X[`-150..150`] Y[`-37.5..37.5`] Z[`-164.1..168`] | 548 | 10 (BaseBeam×6, Base×4) |
| **Roof Link Shallow 150** | `BR_RoofLinkShallow150` | `300 × 150 × 182.5` | `3.000 × 1.500 × 1.825` | X[`-150..150`] Y[`-75..75`] Z[`-89.5..93`] | 728 | 12 (BaseBeam×8, Base×4) |
| **Roof Link Shallow 75** | `BR_RoofLinkShallow75` | `300 × 75 × 182.5` | `3.000 × 0.750 × 1.825` | X[`-150..150`] Y[`-37.5..37.5`] Z[`-89.5..93`] | 488 | 10 (BaseBeam×6, Base×4) |
| **Roof Link Steep 150** | `BR_RoofLinkSteep150` | `150 × 150 × 331.9` | `1.500 × 1.500 × 3.319` | X[`-75..75`] Y[`-75..75`] Z[`-163.9..168`] | 728 | 8 (Base×4, BaseBeam×4) |
| **Roof Link Steep 75** | `BR_RoofLinkSteep75` | `150 × 75 × 331.9` | `1.500 × 0.750 × 3.319` | X[`-75..75`] Y[`-37.5..37.5`] Z[`-163.9..168`] | 488 | 6 (Base×4, BaseBeam×2) |
| **Roof Ridge 150** | `BR_RoofRidge150` | `54.7 × 150 × 33` | `0.547 × 1.500 × 0.330` | X[`-27.3..27.3`] Y[`-75..75`] Z[`-2.4..30.6`] | 568 | 3 (Base×2, BaseBeam×1) |
| **Roof Ridge 300** | `BR_RoofRidge300` | `54.7 × 300 × 33` | `0.547 × 3.000 × 0.330` | X[`-27.3..27.3`] Y[`-150..150`] Z[`-2.4..30.6`] | 568 | 5 (BaseBeam×3, Base×2) |
| **Roof Ridge 75** | `BR_RoofRidge75` | `54.7 × 75 × 33` | `0.547 × 0.750 × 0.330` | X[`-27.3..27.3`] Y[`-37.5..37.5`] Z[`-2.4..30.6`] | 568 | 2 (Base×2) |
| **Roof Ridge Short** | `BR_RoofRidgeShort` | `54.7 × 37.5 × 33` | `0.547 × 0.375 × 0.330` | X[`-27.3..27.3`] Y[`-18.7..18.8`] Z[`-2.4..30.6`] | 568 | 2 (Base×2) |
| **Roof Valley 150** | `BR_RoofValley150` | `15 × 150 × 15` | `0.150 × 1.500 × 0.150` | X[`-7.5..7.5`] Y[`-75..75`] Z[`11.5..26.5`] | 188 | 3 (Base×2, BaseBeam×1) |
| **Roof Valley 300** | `BR_RoofValley300` | `15 × 300 × 15` | `0.150 × 3.000 × 0.150` | X[`-7.5..7.5`] Y[`-150..150`] Z[`11.5..26.5`] | 188 | 5 (BaseBeam×3, Base×2) |
| **Roof Valley 75** | `BR_RoofValley75` | `15 × 75 × 15` | `0.150 × 0.750 × 0.150` | X[`-7.5..7.5`] Y[`-37.5..37.5`] Z[`11.5..26.5`] | 188 | 2 (Base×2) |
| **Roof Valley Short** | `BR_RoofValleyShort` | `15 × 37.5 × 15` | `0.150 × 0.375 × 0.150` | X[`-7.5..7.5`] Y[`-18.7..18.8`] Z[`11.5..26.5`] | 188 | 2 (Base×2) |
| **Roof Verge Diagonal 150** | `BR_RoofVergeDiagonal150` | `150 × 22 × 189.3` | `1.500 × 0.220 × 1.893` | X[`-75..75`] Y[`-11..11`] Z[`-94.6..94.6`] | 188 | 3 (Base×2, BaseBeam×1) |
| **Roof Verge Diagonal 300** | `BR_RoofVergeDiagonal300` | `300 × 22 × 339.3` | `3.000 × 0.220 × 3.393` | X[`-150..150`] Y[`-11..11`] Z[`-169.6..169.6`] | 188 | 5 (BaseBeam×3, Base×2) |
| **Roof Verge Diagonal 75** | `BR_RoofVergeDiagonal75` | `75 × 22 × 114.3` | `0.750 × 0.220 × 1.143` | X[`-37.5..37.5`] Y[`-11..11`] Z[`-57.1..57.1`] | 188 | 2 (Base×2) |
| **Roof Verge Diagonal Short** | `BR_RoofVergeDiagonalShort` | `37.5 × 22 × 76.8` | `0.375 × 0.220 × 0.768` | X[`-18.7..18.8`] Y[`-11..11`] Z[`-38.4..38.4`] | 188 | 2 (Base×2) |
| **Roof Verge Shallow 150** | `BR_RoofVergeShallow150` | `150 × 22 × 115.4` | `1.500 × 0.220 × 1.154` | X[`-75..75`] Y[`-11..11`] Z[`-57.7..57.7`] | 188 | 3 (Base×2, BaseBeam×1) |
| **Roof Verge Shallow 300** | `BR_RoofVergeShallow300` | `300 × 22 × 190.4` | `3.000 × 0.220 × 1.904` | X[`-150..150`] Y[`-11..11`] Z[`-95.2..95.2`] | 188 | 5 (BaseBeam×3, Base×2) |
| **Roof Verge Shallow 75** | `BR_RoofVergeShallow75` | `75 × 22 × 77.9` | `0.750 × 0.220 × 0.779` | X[`-37.5..37.5`] Y[`-11..11`] Z[`-38.9..38.9`] | 188 | 2 (Base×2) |
| **Roof Verge Shallow Short** | `BR_RoofVergeShallowShort` | `37.5 × 22 × 59.1` | `0.375 × 0.220 × 0.591` | X[`-18.7..18.8`] Y[`-11..11`] Z[`-29.6..29.6`] | 188 | 2 (Base×2) |
| **Roof Verge Steep 150** | `BR_RoofVergeSteep150` | `150 × 22 × 338.8` | `1.500 × 0.220 × 3.388` | X[`-75..75`] Y[`-11..11`] Z[`-169.4..169.4`] | 188 | 3 (Base×2, BaseBeam×1) |
| **Roof Verge Steep 75** | `BR_RoofVergeSteep75` | `75 × 22 × 188.8` | `0.750 × 0.220 × 1.888` | X[`-37.5..37.5`] Y[`-11..11`] Z[`-94.4..94.4`] | 188 | 2 (Base×2) |
| **Roof Verge Steep Short** | `BR_RoofVergeSteepShort` | `37.5 × 22 × 113.8` | `0.375 × 0.220 × 1.138` | X[`-18.7..18.8`] Y[`-11..11`] Z[`-56.9..56.9`] | 188 | 2 (Base×2) |

## 08. Beams & Pillars

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Beam Diagonal** | `BR_BeamDiagonal` | `333.9 × 48 × 333.9` | `3.339 × 0.480 × 3.339` | X[`-167..167`] Y[`-24..24`] Z[`-167..167`] | 28 | 2 (Beam×2) |
| **Beam Horizontal** | `BR_BeamHorizontal` | `300 × 48 × 48` | `3.000 × 0.480 × 0.480` | X[`-150..150`] Y[`-24..24`] Z[`-24..24`] | 28 | 2 (Beam×2) |
| **Beam Shallow** | `BR_BeamShallow` | `321.5 × 48 × 192.9` | `3.215 × 0.480 × 1.929` | X[`-160.7..160.7`] Y[`-24..24`] Z[`-96.5..96.5`] | 28 | 2 (Beam×2) |
| **Beam Steep** | `BR_BeamSteep` | `192.9 × 48 × 321.5` | `1.929 × 0.480 × 3.215` | X[`-96.5..96.5`] Y[`-24..24`] Z[`-160.7..160.7`] | 28 | 2 (Beam×2) |
| **Beam Thick Medium Diagonal** | `BR_BeamThickMediumDiagonal` | `182.3 × 48 × 182.3` | `1.823 × 0.480 × 1.823` | X[`-91.2..91.2`] Y[`-24..24`] Z[`-91.2..91.2`] | 188 | 2 (Beam×2) |
| **Beam Thick Medium Horizontal** | `BR_BeamThickMediumHorizontal` | `150 × 48 × 48` | `1.500 × 0.480 × 0.480` | X[`-75..75`] Y[`-24..24`] Z[`-24..24`] | 188 | 2 (Beam×2) |
| **Beam Thick Medium Shallow** | `BR_BeamThickMediumShallow` | `170.3 × 48 × 116.7` | `1.703 × 0.480 × 1.167` | X[`-85.1..85.1`] Y[`-24..24`] Z[`-58.4..58.4`] | 188 | 2 (Beam×2) |
| **Beam Thick Medium Steep** | `BR_BeamThickMediumSteep` | `116.7 × 48 × 170.3` | `1.167 × 0.480 × 1.703` | X[`-58.4..58.4`] Y[`-24..24`] Z[`-85.1..85.1`] | 188 | 2 (Beam×2) |
| **Beam Thick Medium Vertical** | `BR_BeamThickMediumVertical` | `48 × 48 × 150` | `0.480 × 0.480 × 1.500` | X[`-24..24`] Y[`-24..24`] Z[`-75..75`] | 188 | 2 (Beam×2) |
| **Beam Thin Large Diagonal** | `BR_BeamThinLargeDiagonal` | `314.9 × 23.4 × 314.9` | `3.149 × 0.234 × 3.149` | X[`-157.5..157.5`] Y[`-11.7..11.7`] Z[`-157.5..157.5`] | 188 | 2 (Beam×2) |
| **Beam Thin Large Horizontal** | `BR_BeamThinLargeHorizontal` | `300 × 23.4 × 23.4` | `3.000 × 0.234 × 0.234` | X[`-150..150`] Y[`-11.7..11.7`] Z[`-11.7..11.7`] | 188 | 2 (Beam×2) |
| **Beam Thin Large Shallow** | `BR_BeamThinLargeShallow` | `309.3 × 23.4 × 169.7` | `3.093 × 0.234 × 1.697` | X[`-154.6..154.6`] Y[`-11.7..11.7`] Z[`-84.9..84.9`] | 188 | 2 (Beam×2) |
| **Beam Thin Large Steep** | `BR_BeamThinLargeSteep` | `169.7 × 23.4 × 309.3` | `1.697 × 0.234 × 3.093` | X[`-84.9..84.9`] Y[`-11.7..11.7`] Z[`-154.6..154.6`] | 188 | 2 (Beam×2) |
| **Beam Thin Large Vertical** | `BR_BeamThinLargeVertical` | `23.4 × 23.4 × 300` | `0.234 × 0.234 × 3.000` | X[`-11.7..11.7`] Y[`-11.7..11.7`] Z[`-150..150`] | 188 | 2 (Beam×2) |
| **Beam Thin Medium Diagonal** | `BR_BeamThinMediumDiagonal` | `164.9 × 23.4 × 164.9` | `1.649 × 0.234 × 1.649` | X[`-82.5..82.5`] Y[`-11.7..11.7`] Z[`-82.5..82.5`] | 188 | 2 (Beam×2) |
| **Beam Thin Medium Horizontal** | `BR_BeamThinMediumHorizontal` | `150 × 23.4 × 23.4` | `1.500 × 0.234 × 0.234` | X[`-75..75`] Y[`-11.7..11.7`] Z[`-11.7..11.7`] | 188 | 2 (Beam×2) |
| **Beam Thin Medium Shallow** | `BR_BeamThinMediumShallow` | `159.3 × 23.4 × 94.7` | `1.593 × 0.234 × 0.947` | X[`-79.6..79.6`] Y[`-11.7..11.7`] Z[`-47.4..47.4`] | 188 | 2 (Beam×2) |
| **Beam Thin Medium Steep** | `BR_BeamThinMediumSteep` | `94.7 × 23.4 × 159.3` | `0.947 × 0.234 × 1.593` | X[`-47.4..47.4`] Y[`-11.7..11.7`] Z[`-79.6..79.6`] | 188 | 2 (Beam×2) |
| **Beam Thin Medium Vertical** | `BR_BeamThinMediumVertical` | `23.4 × 23.4 × 150` | `0.234 × 0.234 × 1.500` | X[`-11.7..11.7`] Y[`-11.7..11.7`] Z[`-75..75`] | 188 | 2 (Beam×2) |
| **Beam Vertical** | `BR_BeamVertical` | `54 × 54 × 300` | `0.540 × 0.540 × 3.000` | X[`-27..27`] Y[`-27..27`] Z[`-150..150`] | 28 | 2 (Beam×2) |
| **Fluted Pillar** | `BR_FlutedPillar` | `68 × 68 × 300` | `0.680 × 0.680 × 3.000` | X[`-34..34`] Y[`-34..34`] Z[`-150..150`] | 1,276 | 2 (Beam×2) |

## 09. Stairs, Spirals & Bridges

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Arched Bridge** | `BR_ArchedBridge` | `600 × 300 × 203` | `6.000 × 3.000 × 2.030` | X[`-300..300`] Y[`-150..150`] Z[`-32..171`] | 7,968 | 10 (BaseBeam×6, Base×4) |
| **Bridge** | `BR_Bridge` | `300 × 300 × 132` | `3.000 × 3.000 × 1.320` | X[`-150..150`] Y[`-150..150`] Z[`-32..100`] | 6,580 | 16 (BaseBeam×12, Base×4) |
| **Long Bridge** | `BR_LongBridge` | `600 × 300 × 132` | `6.000 × 3.000 × 1.320` | X[`-300..300`] Y[`-150..150`] Z[`-32..100`] | 11,468 | 24 (BaseBeam×18, Base×6) |
| **Spiral East** | `BR_SpiralEast` | `299 × 299 × 403.6` | `2.990 × 2.990 × 4.036` | X[`-149..150`] Y[`-149..150`] Z[`-170..233.6`] | 5,292 | 6 (Base×4, Beam×2) |
| **Spiral West** | `BR_SpiralWest` | `299 × 299 × 403.6` | `2.990 × 2.990 × 4.036` | X[`-150..149`] Y[`-149..150`] Z[`-170..233.6`] | 5,292 | 6 (Base×4, Beam×2) |
| **Stairs Curved Inner Corner** | `BR_StairsCurvedInnerCorner` | `150 × 150 × 158.2` | `1.500 × 1.500 × 1.582` | X[`-75..75`] Y[`-75..75`] Z[`-83.2..75`] | 920 | 8 (Base×4, Beam×4) |
| **Stairs Curved Outer Corner** | `BR_StairsCurvedOuterCorner` | `150 × 150 × 158.2` | `1.500 × 1.500 × 1.582` | X[`-75..75`] Y[`-75..75`] Z[`-83.2..75`] | 920 | 5 (Base×3, Beam×2) |
| **Stairs Inner Corner** | `BR_StairsInnerCorner` | `150 × 150 × 161.2` | `1.500 × 1.500 × 1.612` | X[`-75..75`] Y[`-75..75`] Z[`-86.2..75`] | 2,820 | 8 (Base×4, Beam×4) |
| **Stairs Narrow Straight** | `BR_StairsNarrowStraight` | `150.6 × 75 × 163.2` | `1.506 × 0.750 × 1.632` | X[`-75.3..75.3`] Y[`-37.5..37.5`] Z[`-88.2..75`] | 1,504 | 6 (Base×4, BaseBeam×2) |
| **Stairs Narrow Straight Shallow** | `BR_StairsNarrowStraightShallow` | `150.6 × 75 × 88.2` | `1.506 × 0.750 × 0.882` | X[`-75.3..75.3`] Y[`-37.5..37.5`] Z[`-50.7..37.5`] | 752 | 5 (Base×4, BaseBeam×1) |
| **Stairs Outer Corner** | `BR_StairsOuterCorner` | `150 × 150 × 161.2` | `1.500 × 1.500 × 1.612` | X[`-75..75`] Y[`-75..75`] Z[`-86.2..75`] | 2,820 | 8 (Base×4, Beam×4) |
| **Stairs Straight** | `BR_StairsStraight` | `150 × 150 × 169.2` | `1.500 × 1.500 × 1.692` | X[`-75..75`] Y[`-75..75`] Z[`-94.2..75`] | 1,504 | 8 (Beam×4, Base×4) |
| **Stairs Straight Shallow** | `BR_StairsStraightShallow` | `150.6 × 150 × 88.2` | `1.506 × 1.500 × 0.882` | X[`-75.3..75.3`] Y[`-75..75`] Z[`-50.7..37.5`] | 752 | 8 (Beam×4, Base×4) |

## 10. Fences, Railings & Balustrades

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Bend Balustrade** | `BR_BendBalustrade` | `219.2 × 104.9 × 150` | `2.192 × 1.049 × 1.500` | X[`-106.1..113.1`] Y[`-53.9..51`] Z[`0..150`] | 2,256 | 8 (Base×4, BaseBeam×4) |
| **Fence End Post** | `BR_FenceEndPost` | `27 × 27 × 134` | `0.270 × 0.270 × 1.340` | X[`-13.5..13.5`] Y[`-13.5..13.5`] Z[`0..134`] | 564 | 2 (Beam×2) |
| **Fence Large** | `BR_FenceLarge` | `313.5 × 27 × 134` | `3.135 × 0.270 × 1.340` | X[`-163.5..150`] Y[`-13.5..13.5`] Z[`0..134`] | 3,300 | 8 (Base×4, BaseBeam×4) |
| **Fence Medium** | `BR_FenceMedium` | `163.5 × 27 × 134` | `1.635 × 0.270 × 1.340` | X[`-88.5..75`] Y[`-13.5..13.5`] Z[`0..134`] | 2,120 | 8 (Base×4, BaseBeam×4) |
| **Long Balustrade** | `BR_LongBalustrade` | `300 × 20 × 150` | `3.000 × 0.200 × 1.500` | X[`-150..150`] Y[`-10..10`] Z[`0..150`] | 2,816 | 8 (Base×4, BaseBeam×4) |
| **Railing Medium** | `BR_RailingMedium` | `150 × 25.4 × 144` | `1.500 × 0.254 × 1.440` | X[`-75..75`] Y[`-12.7..12.7`] Z[`3..147`] | 2,292 | 8 (Base×4, BaseBeam×4) |
| **Round Balustrade** | `BR_RoundBalustrade` | `310 × 310 × 150` | `3.100 × 3.100 × 1.500` | X[`-150..160`] Y[`-160..150`] Z[`0..150`] | 4,312 | 12 (BaseBeam×8, Base×4) |
| **Short Balustrade** | `BR_ShortBalustrade` | `150 × 20 × 150` | `1.500 × 0.200 × 1.500` | X[`-75..75`] Y[`-10..10`] Z[`0..150`] | 1,448 | 8 (Base×4, BaseBeam×4) |
| **Turret Balustrade** | `BR_TurretBalustrade` | `160 × 160 × 150` | `1.600 × 1.600 × 1.500` | X[`-75..85`] Y[`-85..75`] Z[`0..150`] | 2,256 | 8 (Base×4, BaseBeam×4) |

## 11. Doors, Gates & Windows

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Door** | `BR_Door` | `123 × 31.6 × 247` | `1.230 × 0.316 × 2.470` | X[`-124..-1`] Y[`-15.8..15.8`] Z[`-148.5..98.5`] | 1,140 | 1 (Hinge×1) |
| **Door Arched Leaf** | `BR_DoorArchedLeaf` | `123 × 24 × 266` | `1.230 × 0.240 × 2.660` | X[`-124..-1`] Y[`-12..12`] Z[`-148..118`] | 5,764 | 1 (Hinge×1) |
| **Door Double Leaf** | `BR_DoorDoubleLeaf` | `123.6 × 17 × 247` | `1.236 × 0.170 × 2.470` | X[`-124.3..-0.7`] Y[`-8.5..8.5`] Z[`-148.5..98.5`] | 564 | 1 (Hinge×1) |
| **Door Gothic Leaf** | `BR_DoorGothicLeaf` | `122.7 × 24 × 267` | `1.227 × 0.240 × 2.670` | X[`-123.7..-1`] Y[`-12..12`] Z[`-148..119`] | 5,764 | 1 (Hinge×1) |
| **Gate Leaf** | `BR_GateLeaf` | `122 × 15 × 212` | `1.220 × 0.150 × 2.120` | X[`-123.5..-1.5`] Y[`-7.5..7.5`] Z[`-136.5..75.5`] | 2,068 | 1 (Hinge×1) |
| **Window Casement** | `BR_WindowCasement` | `123 × 16 × 123` | `1.230 × 0.160 × 1.230` | X[`-61.5..61.5`] Y[`-8..8`] Z[`-61.5..61.5`] | 1,360 | 1 (Hinge×1) |
| **Window Glass Pane** | `BR_WindowGlassPane` | `123 × 15 × 123` | `1.230 × 0.150 × 1.230` | X[`-61.5..61.5`] Y[`-7.5..7.5`] Z[`-61.5..61.5`] | 2,320 | 1 (Hinge×1) |

## 12. Fireplaces, Chimneys & Towers

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Bell Tower** | `BR_BellTower` | `226 × 226 × 781` | `2.260 × 2.260 × 7.810` | X[`-113..113`] Y[`-113..113`] Z[`0..781`] | 8,272 | 1 (Surface×1) |
| **Chimney** | `BR_Chimney` | `77 × 77 × 150` | `0.770 × 0.770 × 1.500` | X[`-38.5..38.5`] Y[`-38.5..38.5`] Z[`0..150`] | 188 | 2 (Beam×2) |
| **Clock Tower** | `BR_ClockTower` | `226 × 226 × 481` | `2.260 × 2.260 × 4.810` | X[`-113..113`] Y[`-113..113`] Z[`0..481`] | 5,400 | 1 (Surface×1) |
| **Flue Cap** | `BR_FlueCap` | `100 × 100 × 48` | `1.000 × 1.000 × 0.480` | X[`-50..50`] Y[`-50..50`] Z[`0..48`] | 564 | 1 (Beam×1) |
| **Hearth** | `BR_Hearth` | `229 × 110 × 150` | `2.290 × 1.100 × 1.500` | X[`-114.5..114.5`] Y[`-55..55`] Z[`0..150`] | 1,576 | 1 (Beam×1) |

## 13. Furniture, Lighting & Interior Props

| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |
|---|---|---:|---:|---|---:|---|
| **Armchair** | `BR_Armchair` | `88 × 86.5 × 123` | `0.880 × 0.865 × 1.230` | X[`-44..44`] Y[`-44.5..42`] Z[`0..123`] | 2,352 | 1 (Surface×1) |
| **Bed** | `BR_Bed` | `112 × 207 × 98.7` | `1.120 × 2.070 × 0.987` | X[`-56..56`] Y[`-103.5..103.5`] Z[`0..98.7`] | 1,792 | 1 (Surface×1) |
| **Bookcase** | `BR_Bookcase` | `156 × 58 × 234.9` | `1.560 × 0.580 × 2.349` | X[`-78..78`] Y[`-29..29`] Z[`0..234.9`] | 2,492 | 1 (Surface×1) |
| **Carpet Large** | `BR_CarpetLarge` | `170.3 × 248 × 5.1` | `1.703 × 2.480 × 0.051` | X[`-85..85.3`] Y[`-124..124`] Z[`0..5.1`] | 12,448 | 1 (Surface×1) |
| **Carpet Runner** | `BR_CarpetRunner` | `100.3 × 312 × 4.1` | `1.003 × 3.120 × 0.041` | X[`-50..50.3`] Y[`-156..156`] Z[`0..4.1`] | 10,128 | 1 (Surface×1) |
| **Chair** | `BR_Chair` | `48 × 50.5 × 102.5` | `0.480 × 0.505 × 1.025` | X[`-24..24`] Y[`-26.5..24`] Z[`0..102.5`] | 1,272 | 1 (Surface×1) |
| **Chandelier** | `BR_Chandelier` | `111.9 × 111.9 × 92` | `1.119 × 1.119 × 0.920` | X[`-56..56`] Y[`-56..56`] Z[`-92..0`] | 2,592 | 0 |
| **Lantern Standing** | `BR_LanternStanding` | `50 × 50 × 130.3` | `0.500 × 0.500 × 1.303` | X[`-25..25`] Y[`-25..25`] Z[`0..130.3`] | 940 | 0 |
| **Stool** | `BR_Stool` | `40 × 40 × 42.5` | `0.400 × 0.400 × 0.425` | X[`-20..20`] Y[`-20..20`] Z[`0..42.5`] | 940 | 1 (Surface×1) |
| **Table Large** | `BR_TableLarge` | `213 × 106 × 86` | `2.130 × 1.060 × 0.860` | X[`-106.5..106.5`] Y[`-53..53`] Z[`0..86`] | 3,572 | 1 (Surface×1) |
| **Training Dummy** | `BR_TrainingDummy` | `168 × 106 × 235` | `1.680 × 1.060 × 2.350` | X[`-84..84`] Y[`-53..53`] Z[`0..235`] | 4,852 | 1 (Surface×1) |
| **Wall Sconce** | `BR_WallSconce` | `40 × 48 × 77.9` | `0.400 × 0.480 × 0.779` | X[`-20..20`] Y[`0..48`] Z[`-2.5..75.4`] | 780 | 0 |

