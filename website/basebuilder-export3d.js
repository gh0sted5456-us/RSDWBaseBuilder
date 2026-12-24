import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

function sanitizeFileSlug(raw, fallback = "rsdw_build") {
  const s = String(raw || "")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return s || fallback;
}

function uint8ToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function textureToPngBase64(tex) {
  if (!tex || !tex.image) return null;
  const img = tex.image;
  const w = Number(img.naturalWidth || img.videoWidth || img.width || 0);
  const h = Number(img.naturalHeight || img.videoHeight || img.height || 0);
  if (!w || !h) return null;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  try {
    if (img.data && (img.data instanceof Uint8Array || img.data instanceof Uint8ClampedArray)) {
      const clamped = img.data instanceof Uint8ClampedArray ? img.data : new Uint8ClampedArray(img.data);
      const imageData = new ImageData(clamped, w, h);
      ctx.putImageData(imageData, 0, 0);
    } else {
      ctx.drawImage(img, 0, 0, w, h);
    }
    const dataUrl = canvas.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    return comma >= 0 ? dataUrl.slice(comma + 1) : null;
  } catch {
    return null;
  }
}

function quickBase64Fingerprint(b64) {
  const len = b64.length;
  let h1 = 2166136261 >>> 0;
  let h2 = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(len / 512));
  for (let i = 0; i < len; i += step) {
    h1 = Math.imul(h1 ^ b64.charCodeAt(i), 16777619) >>> 0;
  }
  for (let i = Math.max(0, len - 256); i < len; i++) {
    h2 = Math.imul(h2 ^ b64.charCodeAt(i), 16777619) >>> 0;
  }
  return `${len}_${h1.toString(16)}_${h2.toString(16)}`;
}

function materialSignature(mat, texFingerprintFn) {
  if (!mat) return "default";
  const c = mat.color ? mat.color.getHexString() : "ffffff";
  const e = mat.emissive ? mat.emissive.getHexString() : "000000";
  const slots = [
    texFingerprintFn(mat.map),
    texFingerprintFn(mat.normalMap),
    texFingerprintFn(mat.roughnessMap),
    texFingerprintFn(mat.metalnessMap),
    texFingerprintFn(mat.emissiveMap),
    texFingerprintFn(mat.aoMap),
    texFingerprintFn(mat.alphaMap),
  ].join("|");
  return `${mat.name || ""}|${c}|${Number(mat.roughness ?? 0.8).toFixed(2)}|${Number(mat.metalness ?? 0).toFixed(2)}|${e}|${Number(mat.opacity ?? 1).toFixed(2)}|${mat.transparent ? 1 : 0}|${mat.alphaTest || 0}|${mat.side || 0}|${slots}`;
}

function isGlassExportMaterial(srcMat) {
  if (!srcMat) return false;
  if (srcMat.userData?.rsdwGlass) return true;
  const n = String(srcMat.name || "").toLowerCase();
  if (/glass|crystal|windowpane|sugarglass|frosted|stained_?glass/.test(n)) return true;
  return Boolean(srcMat.transparent && (srcMat.opacity ?? 1) < 0.96 && (srcMat.roughness ?? 1) <= 0.45);
}

function cloneMaterialForExport(srcMat, cleanName) {
  const isGlass = isGlassExportMaterial(srcMat);
  const opacity = Number.isFinite(srcMat?.opacity) ? srcMat.opacity : isGlass ? 0.42 : 1.0;
  const transparent = Boolean(
    isGlass ||
    srcMat?.transparent ||
    srcMat?.alphaMap ||
    opacity < 0.99
  );
  const common = {
    name: cleanName,
    color: srcMat?.color ? srcMat.color.clone() : new THREE.Color(isGlass ? 0xcce4f0 : 0xc8c0b4),
    roughness: Number.isFinite(srcMat?.roughness) ? srcMat.roughness : isGlass ? 0.12 : 0.78,
    metalness: Number.isFinite(srcMat?.metalness) ? srcMat.metalness : isGlass ? 0.06 : 0.05,
    emissive: srcMat?.emissive ? srcMat.emissive.clone() : new THREE.Color(0x000000),
    emissiveIntensity: Number.isFinite(srcMat?.emissiveIntensity) ? srcMat.emissiveIntensity : 1.0,
    opacity,
    transparent,
    depthWrite: !transparent,
    alphaTest: Number(srcMat?.alphaTest || 0),
    side: isGlass || srcMat?.side === THREE.DoubleSide ? THREE.DoubleSide : THREE.FrontSide,
    map: srcMat?.map || null,
    normalMap: srcMat?.normalMap || null,
    roughnessMap: srcMat?.roughnessMap || null,
    metalnessMap: srcMat?.metalnessMap || null,
    emissiveMap: srcMat?.emissiveMap || null,
    aoMap: srcMat?.aoMap || null,
    alphaMap: srcMat?.alphaMap || null,
  };
  let mat;
  if (isGlass) {
    // MeshPhysicalMaterial emits KHR_materials_transmission + KHR_materials_ior in glTF/GLB
    // so Blender 4+/5+ imports glass directly into Principled BSDF Transmission + IOR 1.5!
    const frosted = /frost|milk|ice/i.test(cleanName || srcMat?.name || "");
    mat = new THREE.MeshPhysicalMaterial({
      ...common,
      transmission: Number.isFinite(srcMat?.transmission) && srcMat.transmission > 0
        ? srcMat.transmission
        : frosted ? 0.35 : Math.max(0.25, Math.min(0.85, 1.0 - opacity * 0.7)),
      ior: Number.isFinite(srcMat?.ior) ? srcMat.ior : 1.5,
      thickness: Number.isFinite(srcMat?.thickness) ? srcMat.thickness : 0.08,
      specularIntensity: 1.0,
    });
  } else {
    mat = new THREE.MeshStandardMaterial(common);
  }
  if (srcMat?.normalScale) mat.normalScale = srcMat.normalScale.clone();
  return mat;
}

function normalizeGeometryForMerge(srcGeo, worldMatrix) {
  if (!srcGeo || !srcGeo.attributes?.position) return null;
  let g = srcGeo.clone();
  if (g.index) {
    const nonIdx = g.toNonIndexed();
    g.dispose();
    g = nonIdx;
  }
  g.applyMatrix4(worldMatrix);
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  // Keep only core glTF/Blender attributes so mergeGeometries never fails on mismatched extra channels
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== "position" && attr !== "normal" && attr !== "uv") {
      g.deleteAttribute(attr);
    }
  }
  g.morphAttributes = {};
  return g;
}

function buildBlenderPythonScript({ assetFileName, buildName, format, scaleMode }) {
  const isObj = format === "obj";
  const importCall = isObj
    ? `bpy.ops.wm.obj_import(filepath=asset_path)`
    : `bpy.ops.import_scene.gltf(filepath=asset_path)`;
  return `"""
RSDW Base Builder — Auto-Generated Blender Import Script
Build: ${buildName}
Asset: ${assetFileName}
Scale: ${scaleMode === "cm" ? "Unreal Centimeters (100x)" : "Meters (glTF / Blender native 1.0)"}

Usage:
  1. Open Blender 4.0+ / 5.0+
  2. Scripting workspace -> Open -> select this file -> Run Script
     OR run headless: blender --python import_into_blender.py
"""
import os
import bpy

script_dir = os.path.dirname(os.path.abspath(__file__))
asset_path = os.path.join(script_dir, ${JSON.stringify(assetFileName)})

if not os.path.exists(asset_path):
    raise FileNotFoundError(f"Asset file not found: {asset_path}")

# Create a dedicated collection for this build
col_name = ${JSON.stringify(buildName || "RSDW_Build")}
collection = bpy.data.collections.new(col_name)
bpy.context.scene.collection.children.link(collection)

before = set(bpy.data.objects)
${importCall}
imported = [obj for obj in bpy.data.objects if obj not in before]

for obj in imported:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    collection.objects.link(obj)

# Pack external textures so the .blend file stays self-contained
try:
    bpy.ops.file.pack_all()
except Exception:
    pass

# Switch 3D viewport to Material Preview so PBR textures appear immediately
for area in bpy.context.screen.areas:
    if area.type == "VIEW_3D":
        for space in area.spaces:
            if space.type == "VIEW_3D":
                space.shading.type = "MATERIAL"

print(f"[RSDW Base Builder] Imported {len(imported)} object(s) from {asset_path} into collection '{col_name}'.")
`;
}

function buildMtlContent(materialRecords) {
  const lines = [
    "# RSDW Base Builder — PBR Material Library (.mtl)",
    `# Generated: ${new Date().toISOString()}`,
    "",
  ];
  for (const rec of materialRecords) {
    const c = rec.material.color;
    const e = rec.material.emissive;
    lines.push(`newmtl ${rec.name}`);
    lines.push(`Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`);
    lines.push(`Ka 0.0500 0.0500 0.0500`);
    lines.push(`Ks 0.1500 0.1500 0.1500`);
    lines.push(`Ke ${e.r.toFixed(4)} ${e.g.toFixed(4)} ${e.b.toFixed(4)}`);
    const d = Number(rec.material.opacity ?? 1.0);
    const isGlass = Boolean(rec.material.isMeshPhysicalMaterial || rec.material.transparent);
    lines.push(`Pr ${Number(rec.material.roughness ?? 0.78).toFixed(4)}`);
    lines.push(`Pm ${Number(rec.material.metalness ?? 0.05).toFixed(4)}`);
    lines.push(`d ${d.toFixed(4)}`);
    if (isGlass) {
      lines.push(`Tr ${(1.0 - d).toFixed(4)}`);
      lines.push(`Ni ${Number(rec.material.ior ?? 1.5).toFixed(4)}`);
      lines.push("illum 4");
    } else {
      lines.push("illum 2");
    }
    if (rec.textures.baseColor) lines.push(`map_Kd textures/${rec.textures.baseColor}`);
    if (rec.textures.normal) lines.push(`map_Bump -bm 1.0 textures/${rec.textures.normal}`);
    if (rec.textures.roughness) lines.push(`map_Pr textures/${rec.textures.roughness}`);
    if (rec.textures.metalness) lines.push(`map_Pm textures/${rec.textures.metalness}`);
    if (rec.textures.emissive) lines.push(`map_Ke textures/${rec.textures.emissive}`);
    if (rec.textures.alpha) lines.push(`map_d textures/${rec.textures.alpha}`);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Build a complete, self-contained 3D scene or merged single-object asset from the
 * current placements with all referenced PBR materials & textures preserved.
 */
export async function exportSceneAs3dAsset({
  placements,
  selectedIds = null,
  collections = null,
  buildName = "RSDW Base",
  getVisualTemplate,
  applyObjectTransform,
  format = "glb",          // "glb" | "gltf_package" | "obj_package"
  combineMode = "merged",  // "merged" (single combined object by material) | "hierarchy" (individual piece nodes in one scene)
  centerOrigin = true,
  selectedOnly = false,
  collectionIds = null,    // optional array of collection IDs (and/or "__unassigned__") to export specific parts
  scaleMode = "meters",    // "meters" (glTF/Blender 1.0) | "cm" (Unreal 100x)
  includeBlenderScript = true,
}) {
  const colFilterSet = Array.isArray(collectionIds) && collectionIds.length ? new Set(collectionIds) : null;
  const chosen = [];
  for (const p of placements.values()) {
    if (p.hidden) continue;
    if (selectedOnly && selectedIds && !selectedIds.has(p.id)) continue;
    if (colFilterSet) {
      const cid = p.uiCollectionId || p.collectionId || "__unassigned__";
      if (!colFilterSet.has(cid)) continue;
    }
    chosen.push(p);
  }
  if (!chosen.length) {
    throw new Error(selectedOnly ? "No selected pieces to export." : colFilterSet ? "Selected parts contain 0 visible pieces." : "Current build has no visible pieces to export.");
  }

  // 1. Load visual templates for all distinct targets in parallel
  const distinctTargets = new Map();
  for (const p of chosen) {
    if (p.target && !distinctTargets.has(p.target.target_id)) {
      distinctTargets.set(p.target.target_id, p.target);
    }
  }
  const loadedTemplates = new Map();
  await Promise.all(
    [...distinctTargets.entries()].map(async ([tid, target]) => {
      const tpl = await getVisualTemplate(target);
      loadedTemplates.set(tid, tpl);
    })
  );

  // 2. Stage placed nodes with exact editor world transforms (relative to 0 offset)
  const stagingRoot = new THREE.Group();
  stagingRoot.name = sanitizeFileSlug(buildName, "RSDW_Build");
  const zeroOffset = new THREE.Vector3(0, 0, 0);

  // Deduplicate textures by pixel fingerprint AND materials cleanly across the entire export
  const texUuidToInfo = new Map();
  const texFpToCanonical = new Map();
  const extractedTextures = new Map(); // filename -> base64 PNG

  function canonicalizeTexture(tex, fallbackMatName, slotLabel) {
    if (!tex || !tex.image) return null;
    if (texUuidToInfo.has(tex.uuid)) return texUuidToInfo.get(tex.uuid);
    const pngB64 = textureToPngBase64(tex);
    if (!pngB64) {
      const passthrough = { fp: tex.uuid, tex, fileName: "" };
      texUuidToInfo.set(tex.uuid, passthrough);
      return passthrough;
    }
    const fp = quickBase64Fingerprint(pngB64);
    if (texFpToCanonical.has(fp)) {
      const existing = texFpToCanonical.get(fp);
      texUuidToInfo.set(tex.uuid, existing);
      return existing;
    }
    const base = sanitizeFileSlug(tex.name || `${fallbackMatName}_${slotLabel}`, `${fallbackMatName}_${slotLabel}`);
    let fileName = `${base}.png`;
    let n = 2;
    while (extractedTextures.has(fileName)) {
      fileName = `${base}_${n++}.png`;
    }
    extractedTextures.set(fileName, pngB64);
    const entry = { fp, tex, fileName };
    texFpToCanonical.set(fp, entry);
    texUuidToInfo.set(tex.uuid, entry);
    return entry;
  }

  function texFingerprint(tex) {
    if (!tex) return "";
    const info = canonicalizeTexture(tex, "tex", "slot");
    return info?.fp || tex.uuid || "";
  }

  const materialBySig = new Map();
  const materialRecords = [];
  let matCounter = 1;

  function resolveExportMaterial(srcMat, fallbackBaseName) {
    const sig = materialSignature(srcMat, texFingerprint);
    if (materialBySig.has(sig)) return materialBySig.get(sig);
    const rawName = sanitizeFileSlug(srcMat?.name || fallbackBaseName || `Material_${matCounter}`, `Mat_${matCounter}`);
    let uniqueName = rawName;
    let suffix = 2;
    while (materialRecords.some((r) => r.name === uniqueName)) {
      uniqueName = `${rawName}_${suffix++}`;
    }
    const cleanMat = cloneMaterialForExport(srcMat, uniqueName);
    const textures = {};
    const slotPairs = [
      ["map", "baseColor"],
      ["normalMap", "normal"],
      ["roughnessMap", "roughness"],
      ["metalnessMap", "metalness"],
      ["emissiveMap", "emissive"],
      ["aoMap", "ao"],
      ["alphaMap", "alpha"],
    ];
    for (const [prop, label] of slotPairs) {
      if (cleanMat[prop]) {
        const info = canonicalizeTexture(cleanMat[prop], uniqueName, label);
        if (info) {
          cleanMat[prop] = info.tex;
          if (info.fileName) textures[label] = info.fileName;
        }
      }
    }
    const rec = {
      name: uniqueName,
      material: cleanMat,
      textures,
      sourceKits: new Set(),
    };
    matCounter += 1;
    materialBySig.set(sig, rec);
    materialRecords.push(rec);
    return rec;
  }

  // Group into staged placement wrappers
  const stagedPieces = [];
  const totalBox = new THREE.Box3();
  const tmpBox = new THREE.Box3();

  for (let i = 0; i < chosen.length; i++) {
    const p = chosen[i];
    const tpl = loadedTemplates.get(p.target.target_id);
    if (!tpl) continue;

    const wrapper = new THREE.Group();
    wrapper.name = `${sanitizeFileSlug(p.target.display_name || p.target.asset_stem, "Piece")}_${String(i + 1).padStart(3, "0")}`;
    const clone = tpl.clone(true);
    wrapper.add(clone);
    applyObjectTransform(wrapper, p.state, zeroOffset);
    wrapper.updateMatrixWorld(true);

    tmpBox.setFromObject(wrapper);
    if (!tmpBox.isEmpty()) totalBox.union(tmpBox);

    stagedPieces.push({
      placement: p,
      wrapper,
      kitName: p.target.is_modded ? p.target.mod_kit_name || p.target.mod_kit_id || "Modded" : "Vanilla",
      collectionName:
        (p.uiCollectionId || p.collectionId) && collections?.get?.(p.uiCollectionId || p.collectionId)?.name
          ? collections.get(p.uiCollectionId || p.collectionId).name
          : "",
    });
  }

  // Compute grounding offset if centerOrigin is enabled (centers X/Z and rests bottom on Y=0)
  const shift = new THREE.Vector3(0, 0, 0);
  if (centerOrigin && !totalBox.isEmpty()) {
    const center = totalBox.getCenter(new THREE.Vector3());
    shift.set(-center.x, -totalBox.min.y, -center.z);
  }
  const scaleFactor = scaleMode === "cm" ? 100.0 : 1.0;

  // 3. Build export scene graph: either "merged" (single unified combined mesh by material) or "hierarchy"
  const exportRoot = new THREE.Group();
  exportRoot.name = sanitizeFileSlug(buildName, "RSDW_Base");
  const disposableGeos = [];
  let totalTriangles = 0;

  if (combineMode === "merged") {
    const bucketsByMatName = new Map();
    const combinedGroup = new THREE.Group();
    combinedGroup.name = `${sanitizeFileSlug(buildName, "RSDW_Base")}_Combined`;

    for (const item of stagedPieces) {
      item.wrapper.position.add(shift);
      if (scaleFactor !== 1.0) {
        item.wrapper.position.multiplyScalar(scaleFactor);
        item.wrapper.scale.multiplyScalar(scaleFactor);
      }
      item.wrapper.updateMatrixWorld(true);

      item.wrapper.traverse((node) => {
        if (!node.isMesh || !node.geometry) return;
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        const groups = Array.isArray(node.geometry.groups) && node.geometry.groups.length > 0 && mats.length > 1
          ? node.geometry.groups
          : null;

        if (groups) {
          // Multi-material geometry: split by material group cleanly
          const nonIdx = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry.clone();
          for (const grp of groups) {
            const srcMat = mats[grp.materialIndex] || mats[0];
            const matRec = resolveExportMaterial(srcMat, item.placement.target.asset_stem);
            matRec.sourceKits.add(item.kitName);
            const subGeo = new THREE.BufferGeometry();
            for (const attrName of ["position", "normal", "uv"]) {
              const attr = nonIdx.attributes[attrName];
              if (!attr) continue;
              const itemSize = attr.itemSize;
              const slice = attr.array.slice(grp.start * itemSize, (grp.start + grp.count) * itemSize);
              subGeo.setAttribute(attrName, new THREE.BufferAttribute(slice, itemSize));
            }
            const normalized = normalizeGeometryForMerge(subGeo, node.matrixWorld);
            subGeo.dispose();
            if (normalized) {
              if (!bucketsByMatName.has(matRec.name)) bucketsByMatName.set(matRec.name, { rec: matRec, geos: [] });
              bucketsByMatName.get(matRec.name).geos.push(normalized);
            }
          }
          nonIdx.dispose();
        } else {
          const srcMat = mats[0];
          const matRec = resolveExportMaterial(srcMat, item.placement.target.asset_stem);
          matRec.sourceKits.add(item.kitName);
          const normalized = normalizeGeometryForMerge(node.geometry, node.matrixWorld);
          if (normalized) {
            if (!bucketsByMatName.has(matRec.name)) bucketsByMatName.set(matRec.name, { rec: matRec, geos: [] });
            bucketsByMatName.get(matRec.name).geos.push(normalized);
          }
        }
      });
    }

    for (const { rec, geos } of bucketsByMatName.values()) {
      if (!geos.length) continue;
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) {
        for (const g of geos) g.dispose();
      }
      if (!merged) continue;
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      disposableGeos.push(merged);
      totalTriangles += Math.floor((merged.attributes.position?.count || 0) / 3);
      const mesh = new THREE.Mesh(merged, rec.material);
      mesh.name = `${rec.name}_Mesh`;
      combinedGroup.add(mesh);
    }
    exportRoot.add(combinedGroup);
  } else {
    // Preserve clean Blender collections/piece hierarchy inside one combined file
    const collectionNodes = new Map();
    for (const item of stagedPieces) {
      item.wrapper.position.add(shift);
      if (scaleFactor !== 1.0) {
        item.wrapper.position.multiplyScalar(scaleFactor);
        item.wrapper.scale.multiplyScalar(scaleFactor);
      }
      item.wrapper.updateMatrixWorld(true);

      const pieceNode = new THREE.Group();
      pieceNode.name = item.wrapper.name;
      pieceNode.position.copy(item.wrapper.position);
      pieceNode.quaternion.copy(item.wrapper.quaternion);
      pieceNode.scale.copy(item.wrapper.scale);

      const invWrapper = new THREE.Matrix4().copy(item.wrapper.matrixWorld).invert();
      const localMat = new THREE.Matrix4();

      item.wrapper.traverse((node) => {
        if (!node.isMesh || !node.geometry) return;
        const srcMats = Array.isArray(node.material) ? node.material : [node.material];
        const cleanMats = srcMats.map((sm) => {
          const rec = resolveExportMaterial(sm, item.placement.target.asset_stem);
          rec.sourceKits.add(item.kitName);
          return rec.material;
        });
        localMat.copy(invWrapper).multiply(node.matrixWorld);
        const geo = node.geometry.clone();
        geo.applyMatrix4(localMat);
        if (!geo.attributes.normal) geo.computeVertexNormals();
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        disposableGeos.push(geo);
        totalTriangles += Math.floor((geo.index ? geo.index.count : geo.attributes.position?.count || 0) / 3);
        const mesh = new THREE.Mesh(geo, cleanMats.length === 1 ? cleanMats[0] : cleanMats);
        mesh.name = sanitizeFileSlug(node.name || item.placement.target.asset_stem, "SubMesh");
        pieceNode.add(mesh);
      });

      if (item.collectionName) {
        const colKey = sanitizeFileSlug(item.collectionName, "Collection");
        let colGroup = collectionNodes.get(colKey);
        if (!colGroup) {
          colGroup = new THREE.Group();
          colGroup.name = colKey;
          collectionNodes.set(colKey, colGroup);
          exportRoot.add(colGroup);
        }
        colGroup.add(pieceNode);
      } else {
        exportRoot.add(pieceNode);
      }
    }
  }

  exportRoot.updateMatrixWorld(true);

  const materialManifest = {
    schema: "RSDWBaseBuilder.MaterialsManifest.v1",
    build_name: buildName,
    generated_at_utc: new Date().toISOString(),
    piece_count: stagedPieces.length,
    combine_mode: combineMode,
    scale_mode: scaleMode,
    triangles: totalTriangles,
    texture_count: extractedTextures.size,
    materials: materialRecords.map((r) => ({
      name: r.name,
      shader: "PrincipledBSDF / glTF2_PBRMetallicRoughness",
      source_kits: [...r.sourceKits].sort(),
      base_color_hex: `#${r.material.color.getHexString()}`,
      roughness: Number(r.material.roughness ?? 0.78),
      metalness: Number(r.material.metalness ?? 0.05),
      emissive_hex: `#${r.material.emissive.getHexString()}`,
      opacity: Number(r.material.opacity ?? 1.0),
      double_sided: r.material.side === THREE.DoubleSide,
      textures: r.textures,
    })),
  };

  const slug = sanitizeFileSlug(buildName, "rsdw_build");
  const stats = {
    pieceCount: stagedPieces.length,
    materialCount: materialRecords.length,
    textureCount: extractedTextures.size,
    triangles: totalTriangles,
    combineMode,
    scaleMode,
    format,
  };

  try {
    if (format === "glb") {
      const exporter = new GLTFExporter();
      const glbBuffer = await exporter.parseAsync(exportRoot, {
        binary: true,
        onlyVisible: true,
        embedImages: true,
        includeCustomExtensions: false,
      });
      return {
        format: "glb",
        defaultFileName: `${slug}.glb`,
        binaryBase64: uint8ToBase64(glbBuffer),
        byteLength: glbBuffer.byteLength,
        stats,
        materialManifest,
      };
    }

    if (format === "gltf_package") {
      const exporter = new GLTFExporter();
      const glbBuffer = await exporter.parseAsync(exportRoot, {
        binary: true,
        onlyVisible: true,
        embedImages: true,
      });
      const files = [
        { relPath: `${slug}.glb`, base64: uint8ToBase64(glbBuffer) },
        { relPath: "materials.json", text: JSON.stringify(materialManifest, null, 2) + "\n" },
      ];
      for (const [texName, b64] of extractedTextures.entries()) {
        files.push({ relPath: `textures/${texName}`, base64: b64 });
      }
      if (includeBlenderScript) {
        files.push({
          relPath: "import_into_blender.py",
          text: buildBlenderPythonScript({
            assetFileName: `${slug}.glb`,
            buildName,
            format: "glb",
            scaleMode,
          }),
        });
      }
      return {
        format: "gltf_package",
        defaultFolderName: `${slug}_3d_asset`,
        files,
        stats,
        materialManifest,
      };
    }

    if (format === "obj_package") {
      const objExporter = new OBJExporter();
      const rawObj = objExporter.parse(exportRoot);
      const objWithMtl = `mtllib ${slug}.mtl\n` + rawObj;
      const mtlText = buildMtlContent(materialRecords);
      const files = [
        { relPath: `${slug}.obj`, text: objWithMtl },
        { relPath: `${slug}.mtl`, text: mtlText },
        { relPath: "materials.json", text: JSON.stringify(materialManifest, null, 2) + "\n" },
      ];
      for (const [texName, b64] of extractedTextures.entries()) {
        files.push({ relPath: `textures/${texName}`, base64: b64 });
      }
      if (includeBlenderScript) {
        files.push({
          relPath: "import_into_blender.py",
          text: buildBlenderPythonScript({
            assetFileName: `${slug}.obj`,
            buildName,
            format: "obj",
            scaleMode,
          }),
        });
      }
      return {
        format: "obj_package",
        defaultFolderName: `${slug}_obj_asset`,
        files,
        stats,
        materialManifest,
      };
    }

    throw new Error(`Unsupported 3D export format: ${format}`);
  } finally {
    for (const g of disposableGeos) g.dispose();
    for (const rec of materialRecords) rec.material.dispose();
  }
}
