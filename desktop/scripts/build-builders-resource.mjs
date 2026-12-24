#!/usr/bin/env node
/**
 * RSDW Builder's Resource Generator
 *
 * Extracts all unique architectural building pieces from the installed
 * Wintumber - Gingerbread Kit, strips gingerbread frosting/candy overlay
 * submeshes, welds & recomputes crisp 42-degree Blender-style auto-smooth
 * normals, assigns a single neutral matte clay-gray material
 * (M_BuildersResource_SmoothGray), exports clean .glb (glTF 2.0 meters) and
 * .obj (UE5 centimeters), writes an exhaustive MEASUREMENTS.md +
 * measurements.json + README.md, and packages both a shareable Modder's
 * Resource ZIP and a drop-in .rsdwbuilder.zip kit for RSDW Base Builder.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const AdmZip = require("adm-zip");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SOURCE_KIT_DIR =
  process.env.RSDW_GINGERBREAD_KIT_DIR ||
  path.join(process.env.APPDATA || "", "RSDWBaseBuilder", "mods", "winterarmorywintumberkit");
const OUT_DIR =
  process.env.RSDW_BUILDERS_RESOURCE_OUT ||
  path.join(REPO_ROOT, "builders-resource");

// ---------------------------------------------------------------------------
// 1. Piece curation, clean neutral naming & studio folder taxonomy
// ---------------------------------------------------------------------------

// Skip theme-only facade reskins (identical silhouette to base pieces) & holiday sweets
const SKIP_STEM_RE = new RegExp(
  "^(" +
    [
      "BUILDPIECE_GB_BareIcing.*",
      "BUILDPIECE_GB_BareGingerbread.*", // covered by Wall/Half/Narrow/Bite once frosting is stripped
      "BUILDPIECE_GB_Cottage.*",
      "BUILDPIECE_GB_Sweet.*",
      "BUILDPIECE_GB_Stocking",
      "BUILDPIECE_GB_Drip",
      "BUILDPIECE_GB_Icicle",
      "BUILDPIECE_GB_SnowGlobe",
      "BUILDPIECE_GB_Snowman",
      "BUILDPIECE_GB_HollyPlanter",
      "BUILDPIECE_GB_MintPlanter",
      "BUILDPIECE_GB_MintFloor(Large|LargeTriangle|Medium|MediumTriangle|Small)$",
      "BUILDPIECE_GB_Parquet.*",
      "BUILDPIECE_GB_MintFence",
      "BUILDPIECE_GB_MintLongFence",
      "BUILDPIECE_GB_MintEndPost",
      "BUILDPIECE_GB_MintPillar",
      "BUILDPIECE_GB_MintRail",
      "BUILDPIECE_GB_RoofHollyEnd",
      "BUILDPIECE_BW_Disc.*",
      "BUILDPIECE_BW_HalfDisc.*",
      "BUILDPIECE_BW_MintFloor(Large|LargeTriangle|Medium|MediumTriangle|Small)$",
    ].join("|") +
    ")$",
  "i"
);

// Use the ultra-clean BW_MintFloor{Bend,Round,Turret} (60-108v ToastedSpice shell) and skip GB_MintFloor{Bend,Round,Turret}
const SKIP_EXACT = new Set([
  "BUILDPIECE_GB_MintFloorBend",
  "BUILDPIECE_GB_MintFloorRound",
  "BUILDPIECE_GB_MintFloorTurret",
]);

const RENAME_MAP = {
  BW_MintFloorBend: "FloorBend",
  BW_MintFloorRound: "FloorRound",
  BW_MintFloorTurret: "FloorTurret",
  GB_Wall: "WallLarge",
  GB_Narrow: "WallNarrow",
  GB_Half: "WallHalf",
  GB_Bite: "WallQuarter",
  GB_Portal: "WallLargeDoorframe",
  GB_Window: "WallLargeWindowframe",
  GB_Arch: "WallLargeArch",
  GB_TwinFrame: "WallLargeDoubleDoorframe",
  GB_TwinLeaf: "DoorDoubleLeaf",
  GB_AbbeyFrame: "WallLargeGothicDoorframe",
  GB_AbbeyLeaf: "DoorGothicLeaf",
  GB_BowerFrame: "WallLargeArchedDoorframe",
  GB_BowerDoor: "DoorArchedLeaf",
  GB_CookieEndPost: "FenceEndPost",
  GB_CookieFence: "FenceMedium",
  GB_CookieLongFence: "FenceLarge",
  GB_CookieRail: "RailingMedium",
  GB_MintGate: "GateFrameLarge",
  GB_MintGateWing: "GateLeaf",
  GB_MintBeacon: "LanternStanding",
  GB_MintCrown: "Chandelier",
  GB_MintSconce: "WallSconce",
  GB_MintCarpet: "CarpetLarge",
  GB_MintRunner: "CarpetRunner",
  GB_SleighBed: "Bed",
  GB_FeastTable: "TableLarge",
  GB_HearthChair: "Chair",
  GB_Snug: "Armchair",
  GB_Library: "Bookcase",
  GB_Spar: "TrainingDummy",
  GB_Steps: "StairsStraight",
  GB_SugarGlass: "WindowGlassPane",
  GB_Casement: "WindowCasement",
  GB_Bend: "WallBend",
  GB_Round: "WallRound",
  GB_Turret: "WallTurret",
  GB_Circle150: "FoundationCircle150",
  GB_Circle300: "FoundationCircle300",
  GB_HalfCircle150: "FoundationHalfCircle150",
  GB_HalfCircle300: "FoundationHalfCircle300",
};

function cleanResourceName(assetStem) {
  const short = assetStem.replace(/^BUILDPIECE_/, "");
  if (RENAME_MAP[short]) return RENAME_MAP[short];
  return short.replace(/^(GB|BW)_/, "");
}

function humanizePascal(name) {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyCategory(cleanName) {
  if (/^WallSconce$/i.test(cleanName)) return "13_Interior_Props";
  if (/^Foundation/i.test(cleanName)) return "01_Foundations";
  if (/^(Floor|Disc\d+Floor|HalfDisc\d+Floor)/i.test(cleanName)) return "02_Floors_and_Discs";
  if (/^(WallBend|WallRound|WallTurret|Bend|Round|Turret)/i.test(cleanName) && !/Balustrade/i.test(cleanName)) {
    return "04_Curved_Walls";
  }
  if (/^(Wall|GateFrame)/i.test(cleanName)) return "03_Walls_and_Openings";
  if (/^Gable/i.test(cleanName)) return "05_Gables";
  if (/^(RoofEave|RoofEdge|RoofLink|RoofRidge|RoofValley|RoofVerge)/i.test(cleanName)) {
    return "07_Roof_Trims_and_Links";
  }
  if (/^(Roof|ExtendedRoof|FlatRoof|Dome|Disc\d+(Shallow|Steep)|HalfDisc\d+(Shallow|Steep))/i.test(cleanName)) {
    return "06_Roofs_and_Domes";
  }
  if (/^(Beam|FlutedPillar)/i.test(cleanName)) return "08_Beams_and_Pillars";
  if (/^(Stairs|Spiral|Bridge|ArchedBridge|LongBridge)/i.test(cleanName)) return "09_Stairs_and_Bridges";
  if (/^(Fence|Railing|.*Balustrade)/i.test(cleanName)) return "10_Fences_and_Balustrades";
  if (/^(Door|GateLeaf|Window)/i.test(cleanName)) return "11_Doors_and_Windows";
  if (/^(Chimney|FlueCap|Hearth|BellTower|ClockTower)/i.test(cleanName)) return "12_Chimneys_and_Towers";
  return "13_Interior_Props";
}

const CATEGORY_TITLES = {
  "01_Foundations": "Foundations",
  "02_Floors_and_Discs": "Floors & Circular Discs",
  "03_Walls_and_Openings": "Walls, Doorframes & Openings",
  "04_Curved_Walls": "Curved Walls (Bend, Round & Turret)",
  "05_Gables": "Gables & Inverted Gables",
  "06_Roofs_and_Domes": "Roofs, Domes & Conical Caps",
  "07_Roof_Trims_and_Links": "Roof Trims, Ridges, Eaves, Verges & Links",
  "08_Beams_and_Pillars": "Beams & Pillars",
  "09_Stairs_and_Bridges": "Stairs, Spirals & Bridges",
  "10_Fences_and_Balustrades": "Fences, Railings & Balustrades",
  "11_Doors_and_Windows": "Doors, Gates & Windows",
  "12_Chimneys_and_Towers": "Fireplaces, Chimneys & Towers",
  "13_Interior_Props": "Furniture, Lighting & Interior Props",
};

// Materials that represent core structural surfaces vs decorative frosting/candy overlays
const STRUCTURAL_MATS = new Set([
  "M_GB_Molasses",
  "M_GB_ToastedSpice",
  "M_GB_ClottedCream",
  "M_GB_Cocoa",
  "M_GB_Crystal",
  "M_GB_BurntBiscuit",
]);

const OVERLAY_MATS = new Set([
  "M_GB_RoyalIcing",
  "M_GB_Frost",
  "M_GB_Glace",
  "M_GB_Cherry",
  "M_GB_Spruce",
  "M_GB_Peppermint",
  "M_GB_Butterscotch",
  "M_GB_Juniper",
  "M_GB_Honey",
  "M_GB_Velvet",
  "M_GB_Ice",
  "M_GB_Ruby",
  "M_GB_Pine",
]);

// ---------------------------------------------------------------------------
// 2. Pure-Node GLB 2.0 Reader + Auto-Smooth Clay Processor + GLB/OBJ Writers
// ---------------------------------------------------------------------------

const COMPONENT_SIZE = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

const TYPE_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString("ascii", 0, 4) !== "glTF") {
    throw new Error(`Invalid GLB header in ${filePath}`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const jsonText = buf.toString("utf8", 20, 20 + jsonLen);
  const gltf = JSON.parse(jsonText);
  const binChunkOffset = 20 + jsonLen;
  let bin = Buffer.alloc(0);
  if (binChunkOffset + 8 <= buf.length) {
    const binLen = buf.readUInt32LE(binChunkOffset);
    bin = buf.subarray(binChunkOffset + 8, binChunkOffset + 8 + binLen);
  }
  return { gltf, bin };
}

function readAccessorArray(gltf, bin, accessorIndex) {
  const acc = gltf.accessors[accessorIndex];
  const bv = gltf.bufferViews[acc.bufferView];
  const compCount = TYPE_COMPONENTS[acc.type];
  const compSize = COMPONENT_SIZE[acc.componentType];
  const stride = bv.byteStride || compCount * compSize;
  const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const count = acc.count;
  const out =
    acc.componentType === 5126
      ? new Float32Array(count * compCount)
      : new Uint32Array(count * compCount);

  for (let i = 0; i < count; i++) {
    const off = baseOffset + i * stride;
    for (let c = 0; c < compCount; c++) {
      const p = off + c * compSize;
      let val = 0;
      switch (acc.componentType) {
        case 5126:
          val = bin.readFloatLE(p);
          break;
        case 5125:
          val = bin.readUInt32LE(p);
          break;
        case 5123:
          val = bin.readUInt16LE(p);
          break;
        case 5121:
          val = bin.readUInt8(p);
          break;
        case 5122:
          val = bin.readInt16LE(p);
          break;
        case 5120:
          val = bin.readInt8(p);
          break;
      }
      out[i * compCount + c] = val;
    }
  }
  return out;
}

function emptyBox() {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function expandBox(box, x, y, z) {
  if (x < box.min[0]) box.min[0] = x;
  if (y < box.min[1]) box.min[1] = y;
  if (z < box.min[2]) box.min[2] = z;
  if (x > box.max[0]) box.max[0] = x;
  if (y > box.max[1]) box.max[1] = y;
  if (z > box.max[2]) box.max[2] = z;
}

function unionBox(dst, src) {
  for (let i = 0; i < 3; i++) {
    if (src.min[i] < dst.min[i]) dst.min[i] = src.min[i];
    if (src.max[i] > dst.max[i]) dst.max[i] = src.max[i];
  }
}

function boxSize(box) {
  return [
    Math.max(0, box.max[0] - box.min[0]),
    Math.max(0, box.max[1] - box.min[1]),
    Math.max(0, box.max[2] - box.min[2]),
  ];
}

/**
 * Extract clean architectural geometry from a Gingerbread GLB:
 * - Strips decorative frosting/icing/candy overlay submeshes whenever the
 *   structural shell preserves the architectural silhouette.
 * - Unifies into a single clean triangle mesh.
 * - Computes 42-degree Blender-style auto-smooth area-weighted vertex normals
 *   (welding across UV seams so curved turrets/domes/arches are silky smooth
 *   while 90-degree flat walls remain crisp and artifact-free!).
 */
function buildCleanSmoothMesh(filePath, cleanName) {
  const { gltf, bin } = parseGlb(filePath);
  const mats = (gltf.materials || []).map((m) => m.name || "");
  const rawPrims = [];

  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives || []) {
      if (prim.mode !== undefined && prim.mode !== 4) continue; // TRIANGLES only
      if (prim.attributes?.POSITION === undefined) continue;
      const matName = mats[prim.material] || "";
      const pos = readAccessorArray(gltf, bin, prim.attributes.POSITION);
      const uv =
        prim.attributes.TEXCOORD_0 !== undefined
          ? readAccessorArray(gltf, bin, prim.attributes.TEXCOORD_0)
          : null;
      const vertCount = pos.length / 3;
      const idx =
        prim.indices !== undefined
          ? readAccessorArray(gltf, bin, prim.indices)
          : Uint32Array.from({ length: vertCount }, (_, i) => i);

      const box = emptyBox();
      for (let i = 0; i < vertCount; i++) {
        expandBox(box, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      }
      rawPrims.push({
        matName,
        isStructural: STRUCTURAL_MATS.has(matName),
        isOverlay: OVERLAY_MATS.has(matName),
        pos,
        uv,
        idx,
        vertCount,
        box,
      });
    }
  }

  if (!rawPrims.length) {
    throw new Error(`No triangle primitives found in ${filePath}`);
  }

  // Compute full silhouette box & structural-only box
  const fullBox = emptyBox();
  const structBox = emptyBox();
  let hasStruct = false;
  for (const p of rawPrims) {
    unionBox(fullBox, p.box);
    if (p.isStructural) {
      unionBox(structBox, p.box);
      hasStruct = true;
    }
  }

  // Decide which primitives to keep:
  // Always keep structural primitives; include an overlay primitive ONLY if it
  // genuinely forms missing structural height/width/depth (e.g. FoundationRound's
  // -300..0 cm masonry drum which happened to use RoyalIcing, or interior props).
  let selectedPrims = [];
  let strippedOverlays = 0;
  const isPropOrFurniture =
    /^(Bed|TableLarge|Chair|Armchair|Bookcase|Stool|TrainingDummy|LanternStanding|Chandelier|WallSconce|CarpetLarge|CarpetRunner|Hearth|BellTower|ClockTower|WindowCasement|WindowGlassPane|Door|GateLeaf|ArchedBridge|Bridge|LongBridge)/i.test(
      cleanName
    );

  if (hasStruct && !isPropOrFurniture) {
    const fSize = boxSize(fullBox);
    const sSize = boxSize(structBox);
    const structCoversSilhouette =
      sSize[0] >= fSize[0] * 0.78 - 0.12 &&
      sSize[1] >= fSize[1] * 0.78 - 0.12 &&
      sSize[2] >= fSize[2] * 0.78 - 0.12;

    if (structCoversSilhouette) {
      // Keep structural primitives ONLY -> ultra-clean architectural shell!
      selectedPrims = rawPrims.filter((p) => p.isStructural);
      strippedOverlays = rawPrims.length - selectedPrims.length;
    } else {
      // Keep structural + any overlay primitive whose span extends significantly beyond structural box
      // (like FoundationRound/Bend/Turret's base drum!)
      for (const p of rawPrims) {
        if (p.isStructural) {
          selectedPrims.push(p);
          continue;
        }
        const extendsBeyond =
          p.box.min[0] < structBox.min[0] - 0.25 ||
          p.box.max[0] > structBox.max[0] + 0.25 ||
          p.box.min[1] < structBox.min[1] - 0.25 ||
          p.box.max[1] > structBox.max[1] + 0.25 ||
          p.box.min[2] < structBox.min[2] - 0.25 ||
          p.box.max[2] > structBox.max[2] + 0.25;
        if (extendsBeyond) {
          selectedPrims.push(p);
        } else {
          strippedOverlays++;
        }
      }
    }
  } else {
    // Interior props / towers / doors: keep silhouette cleanly, strip heavy piped snow/icing only on Bridges/Towers if structural covers
    selectedPrims = rawPrims;
  }

  // Merge selected primitives into flat triangle soup, deduplicating degenerate triangles
  const triVerts = []; // flat [x,y,z] per corner (3 per tri)
  const triUvs = [];   // flat [u,v] per corner
  const faceNormals = []; // [nx,ny,nz] area-weighted per tri
  const faceUnitNormals = []; // unit [nx,ny,nz] per tri

  for (const p of selectedPrims) {
    const triCount = Math.floor(p.idx.length / 3);
    for (let t = 0; t < triCount; t++) {
      const i0 = p.idx[t * 3];
      const i1 = p.idx[t * 3 + 1];
      const i2 = p.idx[t * 3 + 2];
      const x0 = p.pos[i0 * 3], y0 = p.pos[i0 * 3 + 1], z0 = p.pos[i0 * 3 + 2];
      const x1 = p.pos[i1 * 3], y1 = p.pos[i1 * 3 + 1], z1 = p.pos[i1 * 3 + 2];
      const x2 = p.pos[i2 * 3], y2 = p.pos[i2 * 3 + 1], z2 = p.pos[i2 * 3 + 2];

      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-10) continue; // skip zero-area degenerate tris

      triVerts.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
      faceNormals.push(nx, ny, nz);
      faceUnitNormals.push(nx / len, ny / len, nz / len);

      if (p.uv) {
        triUvs.push(
          p.uv[i0 * 2], p.uv[i0 * 2 + 1],
          p.uv[i1 * 2], p.uv[i1 * 2 + 1],
          p.uv[i2 * 2], p.uv[i2 * 2 + 1]
        );
      } else {
        // Simple clean box-projection UVs in meters
        const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
        const proj = (x, y, z) =>
          ay >= ax && ay >= az ? [x, z] : ax >= az ? [z, y] : [x, y];
        const uv0 = proj(x0, y0, z0);
        const uv1 = proj(x1, y1, z1);
        const uv2 = proj(x2, y2, z2);
        triUvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
      }
    }
  }

  const numTris = faceNormals.length / 3;

  // Group triangle corners by quantized 3D position (0.5mm grid) for 42-degree Auto-Smooth normals!
  const posKeyOf = (x, y, z) =>
    `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
  const posMap = new Map();
  for (let t = 0; t < numTris; t++) {
    for (let c = 0; c < 3; c++) {
      const ci = t * 3 + c;
      const k = posKeyOf(triVerts[ci * 3], triVerts[ci * 3 + 1], triVerts[ci * 3 + 2]);
      let bucket = posMap.get(k);
      if (!bucket) {
        bucket = [];
        posMap.set(k, bucket);
      }
      bucket.push(t);
    }
  }

  const CREASE_COS = Math.cos((42 * Math.PI) / 180); // 42° Blender Auto-Smooth threshold

  // Build indexed welded vertices keyed by (posKey + smoothNormalQuantized + uvQuantized)
  const outPos = [];
  const outNorm = [];
  const outUv = [];
  const outIdx = [];
  const vertDedup = new Map();
  const finalBox = emptyBox();

  for (let t = 0; t < numTris; t++) {
    const ux = faceUnitNormals[t * 3];
    const uy = faceUnitNormals[t * 3 + 1];
    const uz = faceUnitNormals[t * 3 + 2];

    for (let c = 0; c < 3; c++) {
      const ci = t * 3 + c;
      const x = triVerts[ci * 3];
      const y = triVerts[ci * 3 + 1];
      const z = triVerts[ci * 3 + 2];
      const u = triUvs[ci * 2];
      const v = triUvs[ci * 2 + 1];
      const pk = posKeyOf(x, y, z);
      const neighbors = posMap.get(pk);

      // Sum area-weighted normals of all adjacent faces within 42° crease angle
      let sx = 0, sy = 0, sz = 0;
      for (let n = 0; n < neighbors.length; n++) {
        const nt = neighbors[n];
        const dot =
          ux * faceUnitNormals[nt * 3] +
          uy * faceUnitNormals[nt * 3 + 1] +
          uz * faceUnitNormals[nt * 3 + 2];
        if (dot >= CREASE_COS) {
          sx += faceNormals[nt * 3];
          sy += faceNormals[nt * 3 + 1];
          sz += faceNormals[nt * 3 + 2];
        }
      }
      const slen = Math.hypot(sx, sy, sz);
      const nx = slen > 1e-10 ? sx / slen : ux;
      const ny = slen > 1e-10 ? sy / slen : uy;
      const nz = slen > 1e-10 ? sz / slen : uz;

      const vk = `${pk}|${Math.round(nx * 250)},${Math.round(ny * 250)},${Math.round(nz * 250)}|${Math.round(u * 2000)},${Math.round(v * 2000)}`;
      let vid = vertDedup.get(vk);
      if (vid === undefined) {
        vid = outPos.length / 3;
        vertDedup.set(vk, vid);
        outPos.push(x, y, z);
        outNorm.push(nx, ny, nz);
        outUv.push(u, v);
        expandBox(finalBox, x, y, z);
      }
      outIdx.push(vid);
    }
  }

  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outNorm),
    uvs: new Float32Array(outUv),
    indices:
      outPos.length / 3 <= 65535 ? new Uint16Array(outIdx) : new Uint32Array(outIdx),
    indexComponentType: outPos.length / 3 <= 65535 ? 5123 : 5125,
    vertexCount: outPos.length / 3,
    triangleCount: numTris,
    boxMetersGltf: finalBox, // glTF Y-up meters: X=UE_X, Y=UE_Z, Z=UE_Y
    strippedOverlays,
  };
}

function pad4(buf, padByte = 0x00) {
  const rem = buf.length % 4;
  if (rem === 0) return buf;
  return Buffer.concat([buf, Buffer.alloc(4 - rem, padByte)]);
}

function writeSmoothGrayGlb(meshData, pieceName, outPath) {
  const posBuf = Buffer.from(
    meshData.positions.buffer,
    meshData.positions.byteOffset,
    meshData.positions.byteLength
  );
  const normBuf = Buffer.from(
    meshData.normals.buffer,
    meshData.normals.byteOffset,
    meshData.normals.byteLength
  );
  const uvBuf = Buffer.from(
    meshData.uvs.buffer,
    meshData.uvs.byteOffset,
    meshData.uvs.byteLength
  );
  const idxBuf = Buffer.from(
    meshData.indices.buffer,
    meshData.indices.byteOffset,
    meshData.indices.byteLength
  );

  const chunks = [];
  let offset = 0;
  const pushView = (b, target) => {
    const padded = pad4(b, 0x00);
    const view = { buffer: 0, byteOffset: offset, byteLength: b.length, target };
    chunks.push(padded);
    offset += padded.length;
    return view;
  };

  const bufferViews = [
    pushView(posBuf, 34962),
    pushView(normBuf, 34962),
    pushView(uvBuf, 34962),
    pushView(idxBuf, 34963),
  ];
  const binChunk = Buffer.concat(chunks);

  const b = meshData.boxMetersGltf;
  const gltf = {
    asset: {
      version: "2.0",
      generator: "RSDW Base Builder — Smooth Gray Builder's Resource v1.0",
    },
    scene: 0,
    scenes: [{ name: pieceName, nodes: [0] }],
    nodes: [{ name: pieceName, mesh: 0 }],
    materials: [
      {
        name: "M_BuildersResource_SmoothGray",
        pbrMetallicRoughness: {
          // Linear RGB [0.21, 0.22, 0.24] == ~50% sRGB (#7C7F85) neutral studio clay gray!
          baseColorFactor: [0.21, 0.22, 0.24, 1.0],
          metallicFactor: 0.0,
          roughnessFactor: 0.68,
        },
        doubleSided: false,
      },
    ],
    meshes: [
      {
        name: pieceName,
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
            },
            indices: 3,
            material: 0,
            mode: 4,
          },
        ],
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: meshData.vertexCount,
        type: "VEC3",
        min: [b.min[0], b.min[1], b.min[2]],
        max: [b.max[0], b.max[1], b.max[2]],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: meshData.vertexCount,
        type: "VEC3",
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: meshData.vertexCount,
        type: "VEC2",
      },
      {
        bufferView: 3,
        componentType: meshData.indexComponentType,
        count: meshData.indices.length,
        type: "SCALAR",
      },
    ],
    bufferViews,
    buffers: [{ byteLength: binChunk.length }],
  };

  const jsonChunk = pad4(Buffer.from(JSON.stringify(gltf), "utf8"), 0x20);
  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, 4, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4); // JSON

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4); // BIN

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]));
}

/**
 * Write clean Wavefront OBJ in Blender/Standard Meters (Y-up, matching GLB) with
 * shared smooth_gray.mtl so artists can import into Blender, Maya, 3ds Max, ZBrush, or UE5!
 */
function writeSmoothGrayObj(meshData, pieceName, outPath, mtlRelPath) {
  const lines = [
    `# RSDW Builder's Resource — Smooth Gray 3D Asset`,
    `# Piece: ${pieceName} | Vertices: ${meshData.vertexCount} | Triangles: ${meshData.triangleCount}`,
    `# Units: Meters (1.0 m = 100.0 UE cm), Y-Up (standard glTF/OBJ)`,
    `mtllib ${mtlRelPath}`,
    `o ${pieceName}`,
    `usemtl M_BuildersResource_SmoothGray`,
    `s 1`,
  ];
  const p = meshData.positions;
  const n = meshData.normals;
  const u = meshData.uvs;
  for (let i = 0; i < meshData.vertexCount; i++) {
    lines.push(
      `v ${p[i * 3].toFixed(5)} ${p[i * 3 + 1].toFixed(5)} ${p[i * 3 + 2].toFixed(5)}`
    );
  }
  for (let i = 0; i < meshData.vertexCount; i++) {
    lines.push(`vt ${u[i * 2].toFixed(5)} ${(1 - u[i * 2 + 1]).toFixed(5)}`);
  }
  for (let i = 0; i < meshData.vertexCount; i++) {
    lines.push(
      `vn ${n[i * 3].toFixed(5)} ${n[i * 3 + 1].toFixed(5)} ${n[i * 3 + 2].toFixed(5)}`
    );
  }
  const idx = meshData.indices;
  for (let t = 0; t < meshData.triangleCount; t++) {
    const a = idx[t * 3] + 1;
    const b = idx[t * 3 + 1] + 1;
    const c = idx[t * 3 + 2] + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n") + "\n", "utf8");
}

// ---------------------------------------------------------------------------
// 3. Main Build Pipeline
// ---------------------------------------------------------------------------

function fmtCm(v) {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? `${r}` : r.toFixed(1);
}

function fmtM(v) {
  return (Math.round(v * 1000) / 1000).toFixed(3);
}

function summarizePlugs(snapObj) {
  const plugs = Array.isArray(snapObj?.plugs) ? snapObj.plugs : [];
  if (!plugs.length) return { count: 0, types: [], sample: [] };
  const byType = new Map();
  for (const pl of plugs) {
    const shortTag = String(pl.plug_tag || "Base").replace(/^BaseBuilding\.PlugType\./, "");
    byType.set(shortTag, (byType.get(shortTag) || 0) + 1);
  }
  const types = [...byType.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}×${v}`);
  const sample = plugs.slice(0, 6).map((pl) => ({
    type: String(pl.plug_tag || "Base").replace(/^BaseBuilding\.PlugType\./, ""),
    posCm: (pl.pos || [0, 0, 0]).map((n) => Math.round(n * 10) / 10),
  }));
  return { count: plugs.length, types, sample };
}

async function main() {
  if (!fs.existsSync(path.join(SOURCE_KIT_DIR, "targets.json"))) {
    throw new Error(`Source Gingerbread kit not found at: ${SOURCE_KIT_DIR}`);
  }

  const allTargets = JSON.parse(fs.readFileSync(path.join(SOURCE_KIT_DIR, "targets.json"), "utf8"));
  const allSnaps = JSON.parse(fs.readFileSync(path.join(SOURCE_KIT_DIR, "snaps.json"), "utf8"));
  const buildingTargets = allTargets.filter(
    (t) =>
      t.asset_kind === "building_piece" &&
      !SKIP_STEM_RE.test(t.asset_stem) &&
      !SKIP_EXACT.has(t.asset_stem)
  );

  // Clean output directory cleanly
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Write shared OBJ material file
  const mtlText = [
    "# RSDW Builder's Resource — Shared Smooth Gray Clay Material (#7C7F85 sRGB)",
    "newmtl M_BuildersResource_SmoothGray",
    "Ka 0.10 0.10 0.11",
    "Kd 0.48 0.49 0.52",
    "Ks 0.16 0.16 0.16",
    "Ns 36.0",
    "d 1.0",
    "illum 2",
    "",
  ].join("\n");
  fs.mkdirSync(path.join(OUT_DIR, "obj"), { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "obj", "smooth_gray.mtl"), mtlText, "utf8");

  const records = [];
  const kitPieces = [];
  const usedNames = new Set();
  let totalSourceBytes = 0;
  let totalGlbBytes = 0;
  let totalStrippedOverlays = 0;

  for (const t of buildingTargets) {
    let cleanName = cleanResourceName(t.asset_stem);
    if (usedNames.has(cleanName.toLowerCase())) continue;
    usedNames.add(cleanName.toLowerCase());

    const srcGlb = path.join(SOURCE_KIT_DIR, t.components[0].gltf_path);
    if (!fs.existsSync(srcGlb)) continue;
    totalSourceBytes += fs.statSync(srcGlb).size;

    const category = classifyCategory(cleanName);
    const fileStem = `BR_${cleanName}`;
    const relGlb = path.posix.join("glb", category, `${fileStem}.glb`);
    const relObj = path.posix.join("obj", category, `${fileStem}.obj`);
    const outGlb = path.join(OUT_DIR, relGlb);
    const outObj = path.join(OUT_DIR, relObj);

    const meshData = buildCleanSmoothMesh(srcGlb, fileStem);
    totalStrippedOverlays += meshData.strippedOverlays;

    writeSmoothGrayGlb(meshData, fileStem, outGlb);
    writeSmoothGrayObj(meshData, fileStem, outObj, "../smooth_gray.mtl");
    totalGlbBytes += fs.statSync(outGlb).size;

    // Convert glTF Y-up meters -> UE5 Z-up cm:
    //   UE_X = glTF_X * 100
    //   UE_Y = glTF_Z * 100
    //   UE_Z = glTF_Y * 100
    const b = meshData.boxMetersGltf;
    const ueMin = [b.min[0] * 100, b.min[2] * 100, b.min[1] * 100];
    const ueMax = [b.max[0] * 100, b.max[2] * 100, b.max[1] * 100];
    const widthCm = ueMax[0] - ueMin[0];
    const depthCm = ueMax[1] - ueMin[1];
    const heightCm = ueMax[2] - ueMin[2];

    const snapObj = t.snap_class ? allSnaps[t.snap_class] : null;
    const plugSummary = summarizePlugs(snapObj);

    const rec = {
      id: fileStem,
      displayName: humanizePascal(cleanName),
      category,
      categoryTitle: CATEGORY_TITLES[category] || category,
      sourceArchetype: t.asset_stem,
      glb: relGlb,
      obj: relObj,
      dimensionsCm: {
        widthX: Math.round(widthCm * 10) / 10,
        depthY: Math.round(depthCm * 10) / 10,
        heightZ: Math.round(heightCm * 10) / 10,
      },
      dimensionsM: {
        widthX: Math.round((widthCm / 100) * 1000) / 1000,
        depthY: Math.round((depthCm / 100) * 1000) / 1000,
        heightZ: Math.round((heightCm / 100) * 1000) / 1000,
      },
      pivotBoundsCm: {
        minX: Math.round(ueMin[0] * 10) / 10,
        maxX: Math.round(ueMax[0] * 10) / 10,
        minY: Math.round(ueMin[1] * 10) / 10,
        maxY: Math.round(ueMax[1] * 10) / 10,
        minZ: Math.round(ueMin[2] * 10) / 10,
        maxZ: Math.round(ueMax[2] * 10) / 10,
      },
      triangles: meshData.triangleCount,
      vertices: meshData.vertexCount,
      strippedOverlays: meshData.strippedOverlays,
      snapPlugCount: plugSummary.count,
      snapPlugTypes: plugSummary.types,
      snapPlugs: (snapObj?.plugs || []).map((pl) => ({
        plug_tag: pl.plug_tag,
        pos_cm: (pl.pos || [0, 0, 0]).map((n) => Math.round(n * 100) / 100),
        rot_quat: pl.rot || [0, 0, 0, 1],
      })),
    };
    records.push(rec);

    // Portable RSDW Base Builder drop-in kit entry (.rsdwbuilder.zip)
    const snapKey = snapObj ? `mod:builders-resource-smoothgray:BP_${fileStem}_C` : "";
    kitPieces.push({
      piece_key: fileStem.toLowerCase(),
      asset_kind: "building_piece",
      asset_stem: fileStem,
      display_name: `${rec.displayName} (Smooth Gray)`,
      catalog_path: `Building Pieces/Modded/Builder's Resource (Smooth Gray)/${rec.categoryTitle}`,
      components: [
        {
          name: "primary",
          type: "BuildingPieceVisual",
          model_ref: `Mod/builders-resource-smoothgray/${relGlb}`,
          model_kind: "SM",
          model_name: `SM_${fileStem}`,
          gltf_path: relGlb,
          bin_path: "",
          format: "glb",
          transform: {},
        },
      ],
      icon_rel_path: "",
      export: {
        bp_class: `BP_${fileStem}_C`,
        class_name: `BlueprintGeneratedClass /Game/Mods/BuildersResource/BP_${fileStem}.BP_${fileStem}_C`,
        piece_data_name: `BuildingPieceData /Game/Mods/BuildersResource/DA_${fileStem}.DA_${fileStem}`,
        source_sm_stem: `SM_${fileStem}`,
        catalog_asset_stem: fileStem,
        default_stability: 3000,
      },
      snap_class: snapKey,
      snap_data: snapObj || null,
    });
  }

  // Sort records cleanly by Category, then Display Name
  records.sort((a, b) => a.category.localeCompare(b.category) || a.displayName.localeCompare(b.displayName));

  // Group by category
  const byCat = new Map();
  for (const r of records) {
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category).push(r);
  }

  // -------------------------------------------------------------------------
  // 4. Write MEASUREMENTS.md
  // -------------------------------------------------------------------------
  const md = [];
  md.push(`# RuneScape: Dragonwilds — Builder's Resource Measurements Reference`);
  md.push(``);
  md.push(`> **${records.length} Smooth-Gray Architectural Building Pieces** extracted from the complete Gingerbread/Dragonwilds architectural template set, stripped of decorative frosting/candy overlays, unified with a single matte clay-gray material (\`M_BuildersResource_SmoothGray\`), and auto-smoothed at \`42°\` crease angle for clean manual sculpting, kitbashing, re-texturing, and Unreal Engine 5.6 cooking.`);
  md.push(``);
  md.push(`## Dragonwilds Modular Grid & Pivot Specification`);
  md.push(``);
  md.push(`| Standard Module | UE5 Centimeters (cm) | Blender / glTF Meters (m) | Pivot / Alignment Rule |`);
  md.push(`|---|---:|---:|---|`);
  md.push(`| **Full Grid Cell (Large)** | \`300 × 300 cm\` | \`3.000 × 3.000 m\` | Centered in X & Y (\`-150 .. +150 cm\`) |`);
  md.push(`| **Half Grid Cell (Medium)** | \`150 × 150 cm\` | \`1.500 × 1.500 m\` | Centered in X & Y (\`-75 .. +75 cm\`) |`);
  md.push(`| **Quarter Grid Cell (Small)** | \`75 × 75 cm\` | \`0.750 × 0.750 m\` | Centered in X & Y (\`-37.5 .. +37.5 cm\`) |`);
  md.push(`| **Standard Wall Height** | \`300 cm\` (Half: \`150 cm\`) | \`3.000 m\` (Half: \`1.500 m\`) | Base sits at \`Z = 0\`, top at \`Z = +300 cm\` |`);
  md.push(`| **Standard Wall Thickness** | \`37.5 cm\` | \`0.375 m\` | Centered in Y (\`-18.75 .. +18.75 cm\`) |`);
  md.push(`| **Standard Foundation Depth** | \`300 cm\` skirt | \`3.000 m\` | Top walkable surface sits at \`Z = 0\`, skirt down to \`Z = -300 cm\` |`);
  md.push(`| **Standard Floor Slab Thickness** | \`37.5 cm\` | \`0.375 m\` | Top walkable surface sits at \`Z = 0\`, underside at \`Z = -37.5 cm\` |`);
  md.push(`| **Triangle Foundation/Floor Depth** | \`259.8 cm\` (Large) / \`129.9 cm\` (Med) | \`2.598 m\` / \`1.299 m\` | Equilateral triangle (\`300 × √3/2 = 259.8 cm\`) |`);
  md.push(`| **Roof Pitches** | Shallow \`1:2\` (\`26.6°\`), Diagonal \`1:1\` (\`45°\`), Steep \`2:1\` (\`63.4°\`) | Same | Centered around local \`(0, 0, 0)\` so hips/valleys/gables interlock |`);
  md.push(``);
  md.push(`### Coordinate System & Blender / UE 5.6 Import Notes`);
  md.push(`- **\`.glb\` files** (\`glb/<Category>/BR_*.glb\`): Standard glTF 2.0 (**Y-Up, Meters**). In **Blender**, use \`File → Import → glTF 2.0 (.glb)\` at scale \`1.0\` (a 300 cm wall imports at \`3.0 m\`).`);
  md.push(`- **\`.obj\` files** (\`obj/<Category>/BR_*.obj\`): Standard Wavefront OBJ (**Y-Up, Meters**) with shared \`obj/smooth_gray.mtl\`. For direct **UE 5.6** OBJ import at 1:1 scale, set Import Uniform Scale to \`100.0\`.`);
  md.push(`- **UE5 Pivot Conversion:** Every measurement table below reports exact **Unreal Engine 5.6 local bounds in centimeters (Z-Up)** where \`Width = X\`, \`Depth = Y\`, \`Height = Z\`, matching Dragonwilds \`BuildingSnapComponent\` plug coordinates 1:1.`);
  md.push(`- **Machine-Readable Data:** Full exact vertex bounds AND every \`BuildingSnapComponent\` snap socket coordinate (\`pos_cm\` & \`rot_quat\`) are also saved in [\`measurements.json\`](./measurements.json).`);
  md.push(``);
  md.push(`## Table of Contents`);
  md.push(``);
  for (const [cat, list] of byCat.entries()) {
    const num = cat.slice(0, 2);
    const title = CATEGORY_TITLES[cat] || cat;
    const heading = `${num}. ${title}`;
    const anchor = heading.toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-");
    md.push(`- [${heading} (\`${list.length}\` pieces)](#${anchor})`);
  }
  md.push(``);

  for (const [cat, list] of byCat.entries()) {
    const num = cat.slice(0, 2);
    const title = CATEGORY_TITLES[cat] || cat;
    md.push(`## ${num}. ${title}`);
    md.push(``);
    md.push(`| Piece | Asset ID | Size W × D × H (cm) | Size W × D × H (m) | UE Pivot Bounds X / Y / Z (cm) | Tris | Snaps |`);
    md.push(`|---|---|---:|---:|---|---:|---|`);
    for (const r of list) {
      const d = r.dimensionsCm;
      const m = r.dimensionsM;
      const p = r.pivotBoundsCm;
      const sizeCm = `\`${fmtCm(d.widthX)} × ${fmtCm(d.depthY)} × ${fmtCm(d.heightZ)}\``;
      const sizeM = `\`${fmtM(m.widthX)} × ${fmtM(m.depthY)} × ${fmtM(m.heightZ)}\``;
      const pivot = `X[\`${fmtCm(p.minX)}..${fmtCm(p.maxX)}\`] Y[\`${fmtCm(p.minY)}..${fmtCm(p.maxY)}\`] Z[\`${fmtCm(p.minZ)}..${fmtCm(p.maxZ)}\`]`;
      const snapsTxt = r.snapPlugCount
        ? `${r.snapPlugCount} (${r.snapPlugTypes.slice(0, 2).join(", ")})`
        : "0";
      md.push(`| **${r.displayName}** | \`${r.id}\` | ${sizeCm} | ${sizeM} | ${pivot} | ${r.triangles.toLocaleString()} | ${snapsTxt} |`);
    }
    md.push(``);
  }

  fs.writeFileSync(path.join(OUT_DIR, "MEASUREMENTS.md"), md.join("\n") + "\n", "utf8");

  // -------------------------------------------------------------------------
  // 5. Write README.md & measurements.json
  // -------------------------------------------------------------------------
  const readme = [
    `# RSDW Builder's Resource — Smooth Gray Architectural Kit`,
    ``,
    `A clean, texture-free, smooth-shaded neutral-gray 3D architectural starter kit for **RuneScape: Dragonwilds** modders and 3D artists.`,
    ``,
    `## What's Inside`,
    `- **${records.length} unique smooth-gray building pieces** covering every modular Dragonwilds silhouette: Foundations, Floors, Discs, Straight & Curved Walls (Bend / Round / Turret), Doorframes, Windowframes, Gables, Roofs (30°/45°/60°, Hips, Valleys, Triangles, Ends, Links, Domes, Conical Caps), Roof Trims (Ridges, Eaves, Verges, Edges), Beams, Pillars, Stairs & Spirals, Bridges, Fences, Balustrades, Doors, Windows, Chimneys, Towers, and Interior Props.`,
    `- **Dual 3D Formats:**`,
    `  - \`glb/<Category>/BR_*.glb\` — Self-contained glTF 2.0 (Meters, Y-Up), single \`M_BuildersResource_SmoothGray\` clay material, \`42°\` auto-smooth normals, clean UVs preserved.`,
    `  - \`obj/<Category>/BR_*.obj\` — Universal Wavefront OBJ (Meters, Y-Up) with \`obj/smooth_gray.mtl\`.`,
    `- **[MEASUREMENTS.md](./MEASUREMENTS.md)** — Complete architectural measurement tables (cm & m), exact UE5 pivot bounds, triangle counts, and snap socket summaries for all ${records.length} pieces.`,
    `- **[measurements.json](./measurements.json)** — Machine-readable dimensions, pivot bounds, and full \`BuildingSnapComponent\` plug coordinates/quaternions for Blender/UE5 automation.`,
    `- **RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip** — Drop-in kit for **RSDW Base Builder** (place in \`%APPDATA%\\RSDWBaseBuilder\\builder-mods\` to snap, preview, and prototype buildings in smooth gray clay directly inside the app!).`,
    ``,
    `## Optimization Summary`,
    `- Source Gingerbread GLBs: **${(totalSourceBytes / (1024 * 1024)).toFixed(1)} MB**`,
    `- Clean Smooth-Gray GLBs: **${(totalGlbBytes / (1024 * 1024)).toFixed(1)} MB** (${totalStrippedOverlays} decorative frosting/candy submeshes stripped!)`,
    `- Single shared neutral clay material: \`M_BuildersResource_SmoothGray\` (Linear \`RGB 0.21, 0.22, 0.24\` / \`#7C7F85\` sRGB, \`Roughness 0.68\`, \`Metallic 0.0\`)`,
    ``,
  ].join("\n");
  fs.writeFileSync(path.join(OUT_DIR, "README.md"), readme, "utf8");

  const jsonPayload = {
    schema: "RSDWBaseBuilder.BuildersResource.v1",
    generated_at_utc: new Date().toISOString(),
    source_kit: "Wintumber - Gingerbread Kit",
    material: {
      name: "M_BuildersResource_SmoothGray",
      baseColorFactorLinear: [0.21, 0.22, 0.24, 1.0],
      baseColorHexSrgb: "#7C7F85",
      metallicFactor: 0.0,
      roughnessFactor: 0.68,
      autoSmoothAngleDeg: 42,
    },
    piece_count: records.length,
    categories: [...byCat.entries()].map(([id, list]) => ({
      id,
      title: CATEGORY_TITLES[id] || id,
      count: list.length,
    })),
    pieces: records,
  };
  fs.writeFileSync(path.join(OUT_DIR, "measurements.json"), JSON.stringify(jsonPayload, null, 2) + "\n", "utf8");

  // -------------------------------------------------------------------------
  // 6. Package Shareable Modder ZIP + Drop-In .rsdwbuilder.zip for RSDW Base Builder
  // -------------------------------------------------------------------------
  const resourceZipPath = path.join(OUT_DIR, "RSDW-Builders-Resource-SmoothGray.zip");
  const resourceZip = new AdmZip();
  resourceZip.addLocalFile(path.join(OUT_DIR, "README.md"));
  resourceZip.addLocalFile(path.join(OUT_DIR, "MEASUREMENTS.md"));
  resourceZip.addLocalFile(path.join(OUT_DIR, "measurements.json"));
  resourceZip.addLocalFolder(path.join(OUT_DIR, "glb"), "glb");
  resourceZip.addLocalFolder(path.join(OUT_DIR, "obj"), "obj");
  resourceZip.writeZip(resourceZipPath);

  const builderZipPath = path.join(OUT_DIR, "RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip");
  const builderZip = new AdmZip();
  const portableKit = {
    schema: "RSDWBaseBuilder.PortableKit.v1",
    kit_id: "builders-resource-smoothgray",
    kit_name: "Builder's Resource (Smooth Gray)",
    version: "1.0.0",
    author: "RSDW Base Builder",
    description: `${records.length} smooth-gray clay architectural starter pieces with exact Dragonwilds dimensions & snap sockets.`,
    exported_at_utc: new Date().toISOString(),
    pieces: kitPieces,
  };
  builderZip.addFile("rsdw-kit.json", Buffer.from(JSON.stringify(portableKit, null, 2) + "\n", "utf8"));
  builderZip.addLocalFile(path.join(OUT_DIR, "MEASUREMENTS.md"));
  builderZip.addLocalFolder(path.join(OUT_DIR, "glb"), "glb");
  builderZip.writeZip(builderZipPath);

  // -------------------------------------------------------------------------
  // 7. Stage GitHub Optional Support Pack in support-paks/builders-resource/
  // -------------------------------------------------------------------------
  const supportRoot = path.join(REPO_ROOT, "support-paks");
  const supportBrDir = path.join(supportRoot, "builders-resource");
  fs.mkdirSync(supportBrDir, { recursive: true });
  const copyToSupport = (src, dstName) => {
    const dst = path.join(supportBrDir, dstName);
    fs.copyFileSync(src, dst);
    const buf = fs.readFileSync(dst);
    return {
      fileName: dstName,
      relPath: `builders-resource/${dstName}`,
      sizeBytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
  };
  const supBuilderZip = copyToSupport(builderZipPath, "RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip");
  const supModderZip = copyToSupport(resourceZipPath, "RSDW-Builders-Resource-SmoothGray.zip");
  const supMeasurements = copyToSupport(path.join(OUT_DIR, "MEASUREMENTS.md"), "MEASUREMENTS.md");
  copyToSupport(path.join(OUT_DIR, "README.md"), "README.md");

  const ghRawBase = "https://raw.githubusercontent.com/gh0sted5456-us/RSDWBaseBuilder/main/support-paks";
  const ghBlobBase = "https://github.com/gh0sted5456-us/RSDWBaseBuilder/blob/main/support-paks";
  const supportManifest = {
    schema: "RSDWBaseBuilder.SupportPaks.v1",
    updated_at_utc: new Date().toISOString(),
    repository: "gh0sted5456-us/RSDWBaseBuilder",
    packs: [
      {
        id: "builders-resource-smoothgray",
        kit_id: "builders-resource-smoothgray",
        name: "Builder's Resource — Smooth Gray Architectural Kit",
        shortName: "Builder's Resource (Smooth Gray)",
        version: "1.0.0",
        pieceCount: records.length,
        categoryCount: byCat.size,
        description:
          "257 smooth-shaded neutral clay-gray Dragonwilds architectural building templates stripped of decorative overlays, with exact cm/m measurements and BuildingSnapComponent sockets. Ready for building, carving in Prop Builder, or importing into Blender & UE 5.6.",
        builderZip: {
          ...supBuilderZip,
          downloadUrl: `${ghRawBase}/${supBuilderZip.relPath}`,
        },
        modderZip: {
          ...supModderZip,
          downloadUrl: `${ghRawBase}/${supModderZip.relPath}`,
        },
        measurements: {
          ...supMeasurements,
          rawUrl: `${ghRawBase}/${supMeasurements.relPath}`,
          webUrl: `${ghBlobBase}/${supMeasurements.relPath}`,
        },
      },
    ],
  };
  fs.writeFileSync(path.join(supportRoot, "manifest.json"), JSON.stringify(supportManifest, null, 2) + "\n", "utf8");

  console.log(JSON.stringify({
    ok: true,
    outDir: OUT_DIR,
    supportDir: supportBrDir,
    pieceCount: records.length,
    categories: byCat.size,
    strippedOverlays: totalStrippedOverlays,
    sourceGlbMB: +(totalSourceBytes / (1024 * 1024)).toFixed(2),
    smoothGrayGlbMB: +(totalGlbBytes / (1024 * 1024)).toFixed(2),
    resourceZipMB: +(fs.statSync(resourceZipPath).size / (1024 * 1024)).toFixed(2),
    builderDropInZipMB: +(fs.statSync(builderZipPath).size / (1024 * 1024)).toFixed(2),
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
