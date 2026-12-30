const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const {
  ensureAppDataDirs,
  readJsonSafe,
  writeJsonAtomic,
  sha256Buffer,
  sha256File,
  slugifyId,
} = require("./appdata");

const KIT_MANIFEST_SCHEMA = "RSDWBaseBuilder.ModKit.v1";
const mergedCatalogCache = new Map();

function fileStatStamp(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return "0";
  }
}

function invalidateMergedCatalogCache(appDataRoot = "") {
  if (!appDataRoot) {
    mergedCatalogCache.clear();
    return;
  }
  const resolvedRoot = path.resolve(appDataRoot);
  for (const key of Array.from(mergedCatalogCache.keys())) {
    if (key.includes(resolvedRoot)) mergedCatalogCache.delete(key);
  }
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

function normalizeRelPath(rel) {
  return String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

function safeJoinInside(baseDir, relPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, normalizeRelPath(relPath));
  if (!resolvedTarget.startsWith(resolvedBase + path.sep) && resolvedTarget !== resolvedBase) {
    throw new Error(`Unsafe relative path outside kit root: ${relPath}`);
  }
  return resolvedTarget;
}

function kitDirFor(paths, kitId) {
  return safeJoinInside(paths.modsDir, slugifyId(kitId));
}

/**
 * Compute deterministic content hash for a single piece record based on its metadata,
 * snap profile, and every staged asset file (meshes, bins, textures, icon) it depends on.
 */
function computePieceFingerprint(piece, stageRoot, fileHashCache) {
  const fileHashes = {};
  const assetFiles = Array.from(new Set((piece.asset_files || []).map(normalizeRelPath))).sort();
  for (const rel of assetFiles) {
    if (!rel) continue;
    if (!fileHashCache.has(rel)) {
      const fullPath = safeJoinInside(stageRoot, rel);
      fileHashCache.set(rel, fs.existsSync(fullPath) ? sha256File(fullPath) : "MISSING");
    }
    fileHashes[rel] = fileHashCache.get(rel);
  }
  const canonicalPayload = {
    piece_key: piece.piece_key,
    asset_kind: piece.asset_kind || "building_piece",
    asset_stem: piece.asset_stem || "",
    display_name: piece.display_name || "",
    catalog_path: piece.catalog_path || "",
    export: piece.export || {},
    components: (piece.components || []).map((c) => ({
      name: c.name || "primary",
      type: c.type || "BuildingPieceVisual",
      model_ref: c.model_ref || "",
      model_kind: c.model_kind || "SM",
      model_name: c.model_name || "",
      gltf_path: normalizeRelPath(c.gltf_path || ""),
      bin_path: normalizeRelPath(c.bin_path || ""),
      format: c.format || "",
      transform: c.transform || {},
    })),
    icon_rel_path: normalizeRelPath(piece.icon_rel_path || ""),
    snap_class: piece.snap_class || "",
    snap_data: piece.snap_data || null,
    file_hashes: fileHashes,
  };
  return {
    contentHash: sha256Buffer(Buffer.from(stableStringify(canonicalPayload), "utf8")),
    fileHashes,
    assetFiles,
  };
}

/**
 * Build a BaseBuilder WebIndex-compatible target record for a modded piece stored in AppData.
 */
function buildTargetRecord(kitId, kitName, piece) {
  const pieceKey = slugifyId(piece.piece_key || piece.asset_stem || piece.display_name, "piece");
  const targetId = piece.target_id || `mod:${kitId}:${pieceKey}`;
  const assetKind = ["building_piece", "item", "bp"].includes(piece.asset_kind)
    ? piece.asset_kind
    : "building_piece";
  const assetStem = piece.asset_stem || pieceKey;
  const displayName = piece.display_name || assetStem;
  const defaultRoot =
    assetKind === "item"
      ? `Items/Modded/${kitName}`
      : assetKind === "bp"
      ? `BP/Modded/${kitName}`
      : `Building Pieces/Modded/${kitName}`;
  const catalogPath = piece.catalog_path || defaultRoot;
  const modBaseUrl = `/mods/${encodeURIComponent(kitId)}`;

  const components = (piece.components || []).map((comp, idx) => {
    const gltfRel = normalizeRelPath(comp.gltf_path || "");
    const binRel = normalizeRelPath(comp.bin_path || "");
    return {
      name: comp.name || (idx === 0 ? "primary" : `part_${idx}`),
      type: comp.type || (assetKind === "item" ? "ItemVisual" : assetKind === "bp" ? "StaticMeshComponent" : "BuildingPieceVisual"),
      model_ref: comp.model_ref || `Mod/${kitId}/${gltfRel}`,
      model_kind: comp.model_kind || "SM",
      model_name: comp.model_name || assetStem,
      gltf_path: gltfRel,
      bin_path: binRel,
      mod_url: gltfRel ? `${modBaseUrl}/${gltfRel.split("/").map(encodeURIComponent).join("/")}` : "",
      format: comp.format || path.extname(gltfRel).toLowerCase().replace(/^\./, "") || "glb",
      transform: comp.transform || {},
    };
  });

  const exp = { ...(piece.export || {}) };
  if (assetKind === "building_piece") {
    exp.bp_class = exp.bp_class || `${assetStem}_C`;
    exp.class_name =
      exp.class_name ||
      `BlueprintGeneratedClass /Game/Mods/${kitId}/${assetStem}.${assetStem}_C`;
    exp.piece_data_index = Number.isFinite(Number(exp.piece_data_index)) ? Number(exp.piece_data_index) : 0;
    exp.piece_data_name =
      exp.piece_data_name ||
      `BuildingPieceData /Game/Mods/${kitId}/DA_${assetStem}.DA_${assetStem}`;
    exp.source_sm_stem = exp.source_sm_stem || components[0]?.model_name || assetStem;
    exp.catalog_asset_stem = exp.catalog_asset_stem || assetStem;
    exp.default_stability = Number.isFinite(Number(exp.default_stability)) ? Number(exp.default_stability) : 3000;
    exp.is_ghosted = Boolean(exp.is_ghosted);
  } else if (assetKind === "item") {
    exp.actor_class =
      exp.actor_class ||
      "BlueprintGeneratedClass /Game/Gameplay/WorldItems/BP_RuntimeSpawnedWorldItem.BP_RuntimeSpawnedWorldItem_C";
    exp.item_asset_name = exp.item_asset_name || assetStem;
    exp.item_asset_path = exp.item_asset_path || `/Game/Mods/${kitId}/${assetStem}.${assetStem}`;
    exp.item_source = exp.item_source || "ItemData";
    exp.item_count = Number.isFinite(Number(exp.item_count)) ? Number(exp.item_count) : 1;
  } else if (assetKind === "bp") {
    exp.bp_class = exp.bp_class || `${assetStem}_C`;
    exp.actor_class =
      exp.actor_class ||
      `BlueprintGeneratedClass /Game/Mods/${kitId}/${assetStem}.${assetStem}_C`;
    exp.class_path =
      exp.class_path ||
      exp.runtime_path ||
      `/Game/Mods/${kitId}/${assetStem}.${assetStem}_C`;
  }

  const iconRel = normalizeRelPath(piece.icon_rel_path || "");
  const iconModUrl = iconRel
    ? `${modBaseUrl}/${iconRel.split("/").map(encodeURIComponent).join("/")}`
    : "";

  const snapClass = piece.snap_class || (piece.snap_data ? `mod:${kitId}:${exp.bp_class || pieceKey}` : "");

  const searchTokens = [
    assetStem,
    displayName,
    catalogPath,
    kitName,
    kitId,
    "modded",
    "custom",
    exp.class_name || "",
    exp.piece_data_name || "",
    exp.bp_class || "",
    exp.item_asset_name || "",
    exp.actor_class || "",
    exp.class_path || "",
  ]
    .join(" ")
    .toLowerCase();

  return {
    target_id: targetId,
    asset_kind: assetKind,
    asset_stem: assetStem,
    display_name: displayName,
    catalog_path: catalogPath,
    preview_mode: iconModUrl ? "custom_icon" : "generated",
    icon_path: "",
    icon_source_repo: iconModUrl ? "MOD_LOCAL" : "",
    web_preview_path: "",
    mod_icon_url: iconModUrl,
    mod_kit_id: kitId,
    mod_kit_name: kitName,
    is_modded: true,
    components,
    export: exp,
    snap_class: snapClass,
    search_text: searchTokens,
  };
}

/**
 * Compare an incoming staged mod kit against an existing AppData kit manifest.
 */
function computeKitDiff(existingManifest, incomingStage) {
  const kitId = slugifyId(incomingStage.kitId || incomingStage.kitName);
  const existingPieces = new Map();
  for (const row of existingManifest?.pieces || []) {
    existingPieces.set(row.piece_key, row);
  }

  const stageRoot = incomingStage.stageRoot;
  const fileHashCache = new Map();
  const incomingPieces = new Map();

  for (const rawPiece of incomingStage.pieces || []) {
    const pieceKey = slugifyId(rawPiece.piece_key || rawPiece.asset_stem || rawPiece.display_name, "piece");
    const piece = { ...rawPiece, piece_key: pieceKey };
    const fp = computePieceFingerprint(piece, stageRoot, fileHashCache);
    incomingPieces.set(pieceKey, {
      piece,
      contentHash: fp.contentHash,
      fileHashes: fp.fileHashes,
      assetFiles: fp.assetFiles,
    });
  }

  const added = [];
  const modified = [];
  const unchanged = [];
  const removed = [];

  for (const [pieceKey, entry] of incomingPieces.entries()) {
    const prev = existingPieces.get(pieceKey);
    if (!prev) {
      added.push({
        piece_key: pieceKey,
        display_name: entry.piece.display_name || entry.piece.asset_stem || pieceKey,
        asset_kind: entry.piece.asset_kind || "building_piece",
        content_hash: entry.contentHash,
        asset_files: entry.assetFiles,
        piece: entry.piece,
      });
    } else if (prev.content_hash !== entry.contentHash) {
      modified.push({
        piece_key: pieceKey,
        display_name: entry.piece.display_name || entry.piece.asset_stem || pieceKey,
        asset_kind: entry.piece.asset_kind || "building_piece",
        previous_hash: prev.content_hash,
        content_hash: entry.contentHash,
        asset_files: entry.assetFiles,
        previous_files: prev.asset_files || [],
        piece: entry.piece,
      });
    } else {
      unchanged.push({
        piece_key: pieceKey,
        display_name: entry.piece.display_name || prev.display_name || pieceKey,
        asset_kind: entry.piece.asset_kind || prev.asset_kind || "building_piece",
        content_hash: entry.contentHash,
        asset_files: entry.assetFiles,
        piece: entry.piece,
      });
    }
  }

  for (const [pieceKey, prev] of existingPieces.entries()) {
    if (!incomingPieces.has(pieceKey)) {
      removed.push({
        piece_key: pieceKey,
        display_name: prev.display_name || prev.asset_stem || pieceKey,
        asset_kind: prev.asset_kind || "building_piece",
        previous_hash: prev.content_hash,
        previous_files: prev.asset_files || [],
      });
    }
  }

  return {
    kitId,
    kitName: incomingStage.kitName || existingManifest?.kit_name || kitId,
    isUpdate: Boolean(existingManifest),
    previousVersion: existingManifest?.version || "",
    nextVersion: incomingStage.version || "",
    added,
    modified,
    unchanged,
    removed,
    summary: {
      added: added.length,
      modified: modified.length,
      unchanged: unchanged.length,
      removed: removed.length,
      total: incomingPieces.size,
    },
  };
}

function removeEmptyParentDirs(dirPath, stopAtDir) {
  let current = path.resolve(dirPath);
  const stop = path.resolve(stopAtDir);
  while (current !== stop && current.startsWith(stop + path.sep)) {
    try {
      const entries = fs.readdirSync(current);
      if (entries.length === 0) {
        fs.rmdirSync(current);
        current = path.dirname(current);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

/**
 * Apply an incoming staged mod kit import into AppData with incremental diffing:
 * - Copies only new or modified asset files
 * - Removes orphaned asset files from deleted/updated pieces
 * - Updates manifest.json, targets.json, snaps.json, and mods/registry.json
 */
function applyKitImport(incomingStage, { appDataRoot = "", dryRun = false } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const kitId = slugifyId(incomingStage.kitId || incomingStage.kitName);
  const kitName = String(incomingStage.kitName || kitId).trim() || kitId;
  const kitDir = kitDirFor(paths, kitId);
  const manifestFile = path.join(kitDir, "manifest.json");
  const existingManifest = readJsonSafe(manifestFile, null);

  const diff = computeKitDiff(existingManifest, { ...incomingStage, kitId, kitName });
  if (dryRun) {
    return {
      applied: false,
      dryRun: true,
      diff: summarizeDiffForUi(diff),
    };
  }

  fs.mkdirSync(kitDir, { recursive: true });

  // Track which files are required after this import
  const requiredFiles = new Set();
  for (const group of [diff.added, diff.modified, diff.unchanged]) {
    for (const item of group) {
      for (const rel of item.asset_files) requiredFiles.add(rel);
    }
  }

  // Move (zero-copy on same volume for ephemeral staging dirs) or copy files for added & modified pieces
  const moveOrCopy = (src, dst) => {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (incomingStage.moveFromStage) {
      try {
        if (fs.existsSync(dst)) fs.unlinkSync(dst);
        fs.renameSync(src, dst);
        return;
      } catch {}
    }
    fs.copyFileSync(src, dst);
  };

  const copiedFiles = new Set();
  const copyNeeded = [...diff.added, ...diff.modified];
  for (const item of copyNeeded) {
    for (const rel of item.asset_files) {
      if (copiedFiles.has(rel)) continue;
      const src = safeJoinInside(incomingStage.stageRoot, rel);
      const dst = safeJoinInside(kitDir, rel);
      if (fs.existsSync(src)) {
        moveOrCopy(src, dst);
        copiedFiles.add(rel);
      }
    }
  }

  // Repair any missing file for an unchanged piece if user deleted a file manually
  for (const item of diff.unchanged) {
    for (const rel of item.asset_files) {
      const dst = safeJoinInside(kitDir, rel);
      if (!fs.existsSync(dst)) {
        const src = safeJoinInside(incomingStage.stageRoot, rel);
        if (fs.existsSync(src)) {
          moveOrCopy(src, dst);
          copiedFiles.add(rel);
        }
      }
    }
  }

  // Remove orphaned files that belonged to removed or modified pieces and are no longer referenced
  const deletedFiles = [];
  const previousFiles = new Set();
  for (const row of existingManifest?.pieces || []) {
    for (const rel of row.asset_files || []) previousFiles.add(normalizeRelPath(rel));
  }
  for (const rel of previousFiles) {
    if (!requiredFiles.has(rel)) {
      const target = safeJoinInside(kitDir, rel);
      if (fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
          deletedFiles.push(rel);
          removeEmptyParentDirs(path.dirname(target), kitDir);
        } catch {}
      }
    }
  }

  // Build WebIndex targets & snaps
  const targets = [];
  const snaps = {};
  const manifestPieces = [];
  const allActive = [...diff.unchanged, ...diff.modified, ...diff.added].sort((a, b) =>
    a.piece_key.localeCompare(b.piece_key)
  );

  for (const entry of allActive) {
    const target = buildTargetRecord(kitId, kitName, entry.piece);
    targets.push(target);
    if (entry.piece.snap_data && target.snap_class) {
      snaps[target.snap_class] = entry.piece.snap_data;
    }
    manifestPieces.push({
      piece_key: entry.piece_key,
      target_id: target.target_id,
      display_name: target.display_name,
      asset_kind: target.asset_kind,
      asset_stem: target.asset_stem,
      content_hash: entry.content_hash,
      asset_files: entry.asset_files,
      snap_class: target.snap_class,
    });
  }

  const now = new Date().toISOString();
  const nextManifest = {
    schema: KIT_MANIFEST_SCHEMA,
    kit_id: kitId,
    kit_name: kitName,
    version: incomingStage.version || existingManifest?.version || "1.0.0",
    source_type: incomingStage.sourceType || existingManifest?.source_type || "custom",
    source_path: incomingStage.sourcePath || existingManifest?.source_path || "",
    source_stamp: incomingStage.sourceStamp || existingManifest?.source_stamp || "",
    parent_mod_dir: incomingStage.parentModDir || existingManifest?.parent_mod_dir || "",
    pak_stem: incomingStage.pakStem || existingManifest?.pak_stem || "",
    nexus_mod_id: incomingStage.nexusModId || existingManifest?.nexus_mod_id || null,
    nexus_url: existingManifest?.nexus_url || "",
    author: incomingStage.author || existingManifest?.author || "",
    description: incomingStage.description || existingManifest?.description || "",
    enabled: existingManifest?.enabled !== undefined ? Boolean(existingManifest.enabled) : true,
    created_at_utc: existingManifest?.created_at_utc || now,
    updated_at_utc: now,
    piece_count: manifestPieces.length,
    last_diff: {
      at_utc: now,
      added: diff.summary.added,
      modified: diff.summary.modified,
      unchanged: diff.summary.unchanged,
      removed: diff.summary.removed,
    },
    pieces: manifestPieces,
  };

  writeJsonAtomic(manifestFile, nextManifest);
  writeJsonAtomic(path.join(kitDir, "targets.json"), targets);
  writeJsonAtomic(path.join(kitDir, "snaps.json"), snaps);
  if (nextManifest.nexus_mod_id) {
    try {
      fs.writeFileSync(path.join(kitDir, "ID.txt"), `${nextManifest.nexus_mod_id}\n`, "utf8");
    } catch {}
  }

  // Update master registry
  const registry = readJsonSafe(paths.modsRegistryFile, {
    schema: "RSDWBaseBuilder.ModRegistry.v1",
    updated_at_utc: now,
    kits: [],
  });
  const otherKits = (registry.kits || []).filter((k) => k.kit_id !== kitId);
  otherKits.push({
    kit_id: kitId,
    kit_name: kitName,
    version: nextManifest.version,
    source_type: nextManifest.source_type,
    source_path: nextManifest.source_path,
    enabled: nextManifest.enabled,
    piece_count: nextManifest.piece_count,
    updated_at_utc: now,
    last_diff: nextManifest.last_diff,
  });
  otherKits.sort((a, b) => a.kit_name.localeCompare(b.kit_name));
  registry.updated_at_utc = now;
  registry.kits = otherKits;
  writeJsonAtomic(paths.modsRegistryFile, registry);
  invalidateMergedCatalogCache(appDataRoot);

  return {
    applied: true,
    dryRun: false,
    kit: nextManifest,
    copiedFileCount: copiedFiles.size,
    deletedFileCount: deletedFiles.length,
    diff: summarizeDiffForUi(diff),
  };
}

function summarizeDiffForUi(diff) {
  return {
    kitId: diff.kitId,
    kitName: diff.kitName,
    isUpdate: diff.isUpdate,
    previousVersion: diff.previousVersion,
    nextVersion: diff.nextVersion,
    summary: diff.summary,
    added: diff.added.map((x) => ({
      piece_key: x.piece_key,
      display_name: x.display_name,
      asset_kind: x.asset_kind,
    })),
    modified: diff.modified.map((x) => ({
      piece_key: x.piece_key,
      display_name: x.display_name,
      asset_kind: x.asset_kind,
    })),
    unchanged: diff.unchanged.map((x) => ({
      piece_key: x.piece_key,
      display_name: x.display_name,
      asset_kind: x.asset_kind,
    })),
    removed: diff.removed.map((x) => ({
      piece_key: x.piece_key,
      display_name: x.display_name,
      asset_kind: x.asset_kind,
    })),
  };
}

function readKitsFromModsDir(modsDir, registryFile, nexusLinks, { scope = "main", readOnlyInherited = false } = {}) {
  const registry = readJsonSafe(registryFile, { kits: [] });
  const kits = [];
  for (const row of registry.kits || []) {
    const kitDir = safeJoinInside(modsDir, slugifyId(row.kit_id));
    const manifest = readJsonSafe(path.join(kitDir, "manifest.json"), null);
    if (manifest) {
      const nx = nexusLinks[String(manifest.kit_id || "").toLowerCase()] || null;
      kits.push({
        ...manifest,
        ...(nx ? { nexus: nx } : {}),
        profile_scope: scope,
        read_only_inherited: Boolean(readOnlyInherited),
        _kit_dir: kitDir,
      });
    }
  }
  return kits;
}

function listInstalledKits(appDataRoot = "", { includeInherited = true, explicitProfileId = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot, explicitProfileId);
  const nexusLinks = readJsonSafe(path.join(paths.root, "nexus-links.json"), {}) || {};
  const ownScope = paths.isSandbox ? "sandbox" : "main";
  const ownKits = readKitsFromModsDir(paths.modsDir, paths.modsRegistryFile, nexusLinks, {
    scope: ownScope,
    readOnlyInherited: false,
  });

  if (!paths.isSandbox || !paths.inheritMainKits || !includeInherited) {
    return ownKits.map(({ _kit_dir, ...rest }) => rest);
  }

  const mainKits = readKitsFromModsDir(paths.mainModsDir, paths.mainModsRegistryFile, nexusLinks, {
    scope: "main_inherited",
    readOnlyInherited: true,
  });
  const ownIds = new Set(ownKits.map((k) => String(k.kit_id || "").toLowerCase()));
  const mainIds = new Set(mainKits.map((k) => String(k.kit_id || "").toLowerCase()));

  const taggedOwn = ownKits.map(({ _kit_dir, ...rest }) => ({
    ...rest,
    overrides_main_kit: mainIds.has(String(rest.kit_id || "").toLowerCase()),
  }));
  const inheritedOnly = mainKits
    .filter((k) => !ownIds.has(String(k.kit_id || "").toLowerCase()))
    .map(({ _kit_dir, ...rest }) => rest);

  return [...taggedOwn, ...inheritedOnly];
}

function setKitEnabled(kitId, enabled, appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const manifestFile = path.join(kitDir, "manifest.json");
  const manifest = readJsonSafe(manifestFile, null);
  if (!manifest) throw new Error(`Mod kit not found: ${safeId}`);
  manifest.enabled = Boolean(enabled);
  manifest.updated_at_utc = new Date().toISOString();
  writeJsonAtomic(manifestFile, manifest);

  const registry = readJsonSafe(paths.modsRegistryFile, { kits: [] });
  for (const row of registry.kits || []) {
    if (row.kit_id === safeId) row.enabled = manifest.enabled;
  }
  registry.updated_at_utc = manifest.updated_at_utc;
  writeJsonAtomic(paths.modsRegistryFile, registry);
  invalidateMergedCatalogCache(appDataRoot);
  return manifest;
}

function removeKit(kitId, appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  if (fs.existsSync(kitDir)) {
    fs.rmSync(kitDir, { recursive: true, force: true });
  }
  const registry = readJsonSafe(paths.modsRegistryFile, { kits: [] });
  registry.kits = (registry.kits || []).filter((k) => k.kit_id !== safeId);
  registry.updated_at_utc = new Date().toISOString();
  writeJsonAtomic(paths.modsRegistryFile, registry);
  invalidateMergedCatalogCache(appDataRoot);
  return { removed: safeId };
}

function updatePieceMetadata(kitId, targetId, patch, appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const manifestFile = path.join(kitDir, "manifest.json");
  const targetsFile = path.join(kitDir, "targets.json");
  const snapsFile = path.join(kitDir, "snaps.json");

  const manifest = readJsonSafe(manifestFile, null);
  const targets = readJsonSafe(targetsFile, []);
  const snaps = readJsonSafe(snapsFile, {});
  if (!manifest) throw new Error(`Mod kit not found: ${safeId}`);

  const idx = targets.findIndex((t) => t.target_id === targetId);
  if (idx < 0) throw new Error(`Piece not found in kit ${safeId}: ${targetId}`);

  const target = structuredClone(targets[idx]);
  if (typeof patch.display_name === "string" && patch.display_name.trim()) {
    target.display_name = patch.display_name.trim();
  }
  if (typeof patch.catalog_path === "string" && patch.catalog_path.trim()) {
    target.catalog_path = patch.catalog_path.trim();
  }
  if (patch.asset_kind && ["building_piece", "item", "bp"].includes(patch.asset_kind)) {
    target.asset_kind = patch.asset_kind;
  }
  if (patch.export && typeof patch.export === "object") {
    target.export = { ...target.export, ...patch.export };
    if (target.export.piece_data_index !== undefined) {
      target.export.piece_data_index = Number(target.export.piece_data_index) || 0;
    }
    if (target.export.default_stability !== undefined) {
      target.export.default_stability = Number(target.export.default_stability) || 3000;
    }
  }
  if (typeof patch.snap_class === "string") {
    target.snap_class = patch.snap_class.trim();
  }
  if (patch.snap_data && typeof patch.snap_data === "object") {
    const snapKey = target.snap_class || `mod:${safeId}:${target.export.bp_class || target.asset_stem}`;
    target.snap_class = snapKey;
    snaps[snapKey] = patch.snap_data;
  }
  if (typeof patch.icon_data_url === "string" && patch.icon_data_url.startsWith("data:image/")) {
    const match = patch.icon_data_url.match(/^data:image\/(png|webp|jpeg|jpg);base64,(.+)$/i);
    if (match) {
      const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
      const rel = `icons/${slugifyId(target.asset_stem, "icon")}.${ext}`;
      const full = safeJoinInside(kitDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, Buffer.from(match[2], "base64"));
      target.mod_icon_url = `/mods/${encodeURIComponent(safeId)}/${rel.split("/").map(encodeURIComponent).join("/")}`;
      target.preview_mode = "custom_icon";
      target.icon_source_repo = "MOD_LOCAL";
    }
  }

  target.search_text = [
    target.asset_stem,
    target.display_name,
    target.catalog_path,
    manifest.kit_name,
    safeId,
    "modded",
    "custom",
    target.export?.class_name || "",
    target.export?.piece_data_name || "",
    target.export?.bp_class || "",
    target.export?.item_asset_name || "",
    target.export?.actor_class || "",
    target.export?.class_path || "",
  ]
    .join(" ")
    .toLowerCase();

  targets[idx] = target;

  const pieceRow = (manifest.pieces || []).find((p) => p.target_id === targetId);
  if (pieceRow) {
    pieceRow.display_name = target.display_name;
    pieceRow.asset_kind = target.asset_kind;
    pieceRow.snap_class = target.snap_class;
  }
  manifest.updated_at_utc = new Date().toISOString();

  writeJsonAtomic(targetsFile, targets);
  writeJsonAtomic(snapsFile, snaps);
  writeJsonAtomic(manifestFile, manifest);
  invalidateMergedCatalogCache(appDataRoot);

  return target;
}

function loadMergedModCatalog(appDataRoot = "", { explicitProfileId = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot, explicitProfileId);
  const cacheKey = `${path.resolve(paths.root)}|${paths.profileId}|${paths.inheritMainKits ? "1" : "0"}|${path.resolve(paths.modsDir)}`;
  const registryStamp = fileStatStamp(paths.modsRegistryFile);
  const mainRegistryStamp = paths.isSandbox && paths.inheritMainKits ? fileStatStamp(paths.mainModsRegistryFile) : "";
  const nexusStamp = fileStatStamp(path.join(paths.root, "nexus-links.json"));
  const existingCache = mergedCatalogCache.get(cacheKey);
  if (
    existingCache &&
    existingCache.registryStamp === registryStamp &&
    existingCache.mainRegistryStamp === mainRegistryStamp &&
    existingCache.nexusStamp === nexusStamp
  ) {
    let allFresh = true;
    for (const [fPath, prevStamp] of existingCache.kitStamps) {
      if (fileStatStamp(fPath) !== prevStamp) {
        allFresh = false;
        break;
      }
    }
    if (allFresh) return existingCache.result;
  }

  const nexusLinks = readJsonSafe(path.join(paths.root, "nexus-links.json"), {}) || {};
  const ownKits = readKitsFromModsDir(paths.modsDir, paths.modsRegistryFile, nexusLinks, {
    scope: paths.isSandbox ? "sandbox" : "main",
    readOnlyInherited: false,
  });
  const inheritedKits =
    paths.isSandbox && paths.inheritMainKits
      ? readKitsFromModsDir(paths.mainModsDir, paths.mainModsRegistryFile, nexusLinks, {
          scope: "main_inherited",
          readOnlyInherited: true,
        })
      : [];

  const ownIdSet = new Set(ownKits.map((k) => String(k.kit_id || "").toLowerCase()));
  const mainIdSet = new Set(inheritedKits.map((k) => String(k.kit_id || "").toLowerCase()));
  // Load inherited Main kits first as read-only baseline, then overlay Sandbox kits so test changes win cleanly
  const orderedKits = [
    ...inheritedKits.filter((k) => !ownIdSet.has(String(k.kit_id || "").toLowerCase())),
    ...ownKits.map((k) => ({ ...k, overrides_main_kit: mainIdSet.has(String(k.kit_id || "").toLowerCase()) })),
  ];

  const targetsById = new Map();
  const snaps = {};
  const kitStamps = [];

  for (const kit of orderedKits) {
    const kitDir = kit._kit_dir;
    const manifestPath = path.join(kitDir, "manifest.json");
    kitStamps.push([manifestPath, fileStatStamp(manifestPath)]);
    if (!kit.enabled) continue;
    const targetsPath = path.join(kitDir, "targets.json");
    const snapsPath = path.join(kitDir, "snaps.json");
    kitStamps.push([targetsPath, fileStatStamp(targetsPath)]);
    kitStamps.push([snapsPath, fileStatStamp(snapsPath)]);
    const kitTargets = readJsonSafe(targetsPath, []);
    const kitSnaps = readJsonSafe(snapsPath, {});
    const nx = kit.nexus || null;
    for (const target of kitTargets) {
      const prev = targetsById.get(target.target_id);
      const enriched = {
        ...target,
        ...(nx
          ? {
              mod_nexus_id: nx.modId || null,
              mod_nexus_url: nx.url || "",
              mod_nexus_name: nx.name || "",
              mod_nexus_picture_url: nx.pictureUrl || "",
            }
          : {}),
        profile_scope: kit.profile_scope,
        ...(prev && kit.profile_scope === "sandbox" ? { sandbox_overrides_kit: prev.mod_kit_id || prev.mod_kit_name || "main" } : {}),
      };
      targetsById.set(target.target_id, enriched);
    }
    Object.assign(snaps, kitSnaps);
  }

  const kits = [
    ...ownKits.map(({ _kit_dir, ...rest }) => ({
      ...rest,
      overrides_main_kit: mainIdSet.has(String(rest.kit_id || "").toLowerCase()),
    })),
    ...inheritedKits
      .filter((k) => !ownIdSet.has(String(k.kit_id || "").toLowerCase()))
      .map(({ _kit_dir, ...rest }) => rest),
  ];

  const result = {
    kits,
    targets: Array.from(targetsById.values()),
    snaps,
  };
  mergedCatalogCache.set(cacheKey, {
    registryStamp,
    mainRegistryStamp,
    nexusStamp,
    kitStamps,
    result,
  });
  return result;
}

function analyzeProfileImpact(profileId = "", appDataRoot = "") {
  const { extractUeModRoot } = require("./game-bridge");
  const sandboxPaths = ensureAppDataDirs(appDataRoot, profileId);
  const mainPaths = ensureAppDataDirs(appDataRoot, "main");
  const nexusLinks = readJsonSafe(path.join(sandboxPaths.root, "nexus-links.json"), {}) || {};

  const mainKits = readKitsFromModsDir(mainPaths.modsDir, mainPaths.modsRegistryFile, nexusLinks, { scope: "main" });
  const sandboxKits = sandboxPaths.isSandbox
    ? readKitsFromModsDir(sandboxPaths.modsDir, sandboxPaths.modsRegistryFile, nexusLinks, { scope: "sandbox" })
    : [];

  const mainTargetMap = new Map();
  const mainPdnMap = new Map();
  const mainClassMap = new Map();
  const mainMountMap = new Map();
  const mainKitById = new Map(mainKits.map((k) => [String(k.kit_id || "").toLowerCase(), k]));

  for (const mk of mainKits) {
    if (!mk.enabled) continue;
    const tList = readJsonSafe(path.join(mk._kit_dir, "targets.json"), []);
    for (const t of tList || []) {
      mainTargetMap.set(t.target_id, { kit: mk, target: t });
      const pdn = String(t.export?.piece_data_name || t.export?.item_asset_path || "").trim().toLowerCase();
      if (pdn) mainPdnMap.set(pdn, { kit: mk, target: t });
      const cls = String(t.export?.class_name || t.export?.actor_class || "").trim().toLowerCase();
      if (cls && !/\/game\/gameplay\/basebuilding/i.test(cls)) {
        mainClassMap.set(cls, { kit: mk, target: t });
      }
      const root = extractUeModRoot(t.export?.piece_data_name || t.export?.class_name || "");
      if (root) {
        const key = root.toLowerCase();
        if (!mainMountMap.has(key)) mainMountMap.set(key, mk);
      }
    }
  }

  const collisions = [];
  const kitReports = [];
  let addedPieces = 0;
  let overriddenTargetIds = 0;
  let pieceDataCollisions = 0;
  let classCollisions = 0;
  let mountRootOverlaps = 0;
  let missingSnapCount = 0;
  const seenMountPairs = new Set();

  for (const sk of sandboxKits) {
    const tList = readJsonSafe(path.join(sk._kit_dir, "targets.json"), []);
    const sMap = readJsonSafe(path.join(sk._kit_dir, "snaps.json"), {}) || {};
    const mainMatch = mainKitById.get(String(sk.kit_id || "").toLowerCase()) || null;
    let kitAdded = 0;
    let kitCollisions = 0;

    for (const t of tList || []) {
      if (t.asset_kind === "building_piece") {
        const sp = t.snap_class ? sMap[t.snap_class] : null;
        if (!sp || !Array.isArray(sp.plugs) || !sp.plugs.length) missingSnapCount += 1;
      }
      const tidHit = mainTargetMap.get(t.target_id);
      if (tidHit) {
        overriddenTargetIds += 1;
        kitCollisions += 1;
        collisions.push({
          kind: "target_id",
          severity: tidHit.kit.kit_id === sk.kit_id ? "override" : "conflict",
          sandboxKitId: sk.kit_id,
          sandboxKitName: sk.kit_name,
          sandboxPiece: t.display_name || t.target_id,
          mainKitId: tidHit.kit.kit_id,
          mainKitName: tidHit.kit.kit_name,
          mainPiece: tidHit.target.display_name || tidHit.target.target_id,
          value: t.target_id,
        });
      } else {
        addedPieces += 1;
        kitAdded += 1;
      }

      const pdn = String(t.export?.piece_data_name || t.export?.item_asset_path || "").trim().toLowerCase();
      if (pdn) {
        const pdnHit = mainPdnMap.get(pdn);
        if (pdnHit && pdnHit.kit.kit_id !== sk.kit_id) {
          pieceDataCollisions += 1;
          kitCollisions += 1;
          collisions.push({
            kind: "piece_data_name",
            severity: "conflict",
            sandboxKitId: sk.kit_id,
            sandboxKitName: sk.kit_name,
            sandboxPiece: t.display_name || t.target_id,
            mainKitId: pdnHit.kit.kit_id,
            mainKitName: pdnHit.kit.kit_name,
            mainPiece: pdnHit.target.display_name || pdnHit.target.target_id,
            value: t.export?.piece_data_name || t.export?.item_asset_path,
          });
        }
      }

      const cls = String(t.export?.class_name || t.export?.actor_class || "").trim().toLowerCase();
      if (cls && !/\/game\/gameplay\/basebuilding/i.test(cls)) {
        const clsHit = mainClassMap.get(cls);
        if (clsHit && clsHit.kit.kit_id !== sk.kit_id) {
          classCollisions += 1;
          kitCollisions += 1;
          collisions.push({
            kind: "class_name",
            severity: "conflict",
            sandboxKitId: sk.kit_id,
            sandboxKitName: sk.kit_name,
            sandboxPiece: t.display_name || t.target_id,
            mainKitId: clsHit.kit.kit_id,
            mainKitName: clsHit.kit.kit_name,
            mainPiece: clsHit.target.display_name || clsHit.target.target_id,
            value: t.export?.class_name || t.export?.actor_class,
          });
        }
      }

      const root = extractUeModRoot(t.export?.piece_data_name || t.export?.class_name || "");
      if (root) {
        const mk = mainMountMap.get(root.toLowerCase());
        const pairKey = `${sk.kit_id}::${mk?.kit_id}::${root.toLowerCase()}`;
        if (mk && mk.kit_id !== sk.kit_id && !seenMountPairs.has(pairKey)) {
          seenMountPairs.add(pairKey);
          mountRootOverlaps += 1;
          collisions.push({
            kind: "mount_root",
            severity: "warning",
            sandboxKitId: sk.kit_id,
            sandboxKitName: sk.kit_name,
            sandboxPiece: sk.kit_name,
            mainKitId: mk.kit_id,
            mainKitName: mk.kit_name,
            mainPiece: mk.kit_name,
            value: root,
          });
        }
      }
    }

    kitReports.push({
      kit_id: sk.kit_id,
      kit_name: sk.kit_name,
      version: sk.version || "1.0.0",
      enabled: Boolean(sk.enabled),
      piece_count: (tList || []).length,
      replacesMainKit: Boolean(mainMatch),
      previousMainVersion: mainMatch?.version || "",
      addedCount: kitAdded,
      collisionCount: kitCollisions,
    });
  }

  const hasHardConflict = pieceDataCollisions > 0 || classCollisions > 0 || collisions.some((c) => c.severity === "conflict");
  const status = hasHardConflict ? "conflict" : overriddenTargetIds > 0 || mountRootOverlaps > 0 ? "override" : "clean";

  return {
    profile: {
      id: sandboxPaths.profileId,
      name: sandboxPaths.profileName,
      isSandbox: sandboxPaths.isSandbox,
      inheritMainKits: sandboxPaths.inheritMainKits,
    },
    summary: {
      status,
      sandboxKitCount: sandboxKits.length,
      mainKitCount: mainKits.length,
      addedPieces,
      overriddenTargetIds,
      pieceDataCollisions,
      classCollisions,
      mountRootOverlaps,
      missingSnapCount,
    },
    kits: kitReports,
    collisions: collisions.slice(0, 120),
    totalCollisions: collisions.length,
  };
}

function promoteKitToMain(kitId, { fromProfileId = "", appDataRoot = "" } = {}) {
  const srcPaths = ensureAppDataDirs(appDataRoot, fromProfileId);
  if (!srcPaths.isSandbox) {
    throw new Error("Active profile is already Main Workspace.");
  }
  const mainPaths = ensureAppDataDirs(appDataRoot, "main");
  const safeId = slugifyId(kitId);
  const srcKitDir = safeJoinInside(srcPaths.modsDir, safeId);
  const manifest = readJsonSafe(path.join(srcKitDir, "manifest.json"), null);
  if (!manifest) throw new Error(`Sandbox kit not found: ${safeId}`);

  const dstKitDir = safeJoinInside(mainPaths.modsDir, safeId);
  if (fs.existsSync(dstKitDir)) {
    fs.rmSync(dstKitDir, { recursive: true, force: true });
  }
  fs.cpSync(srcKitDir, dstKitDir, { recursive: true });

  const mainReg = readJsonSafe(mainPaths.modsRegistryFile, {
    schema: "RSDWBaseBuilder.ModRegistry.v1",
    kits: [],
  });
  const now = new Date().toISOString();
  const nextRow = {
    kit_id: manifest.kit_id,
    kit_name: manifest.kit_name,
    version: manifest.version || "1.0.0",
    enabled: true,
    piece_count: Number(manifest.piece_count || 0),
    updated_at_utc: now,
  };
  mainReg.kits = [...(mainReg.kits || []).filter((k) => k.kit_id !== safeId), nextRow];
  mainReg.updated_at_utc = now;
  writeJsonAtomic(mainPaths.modsRegistryFile, mainReg);
  invalidateMergedCatalogCache(appDataRoot);
  return { ok: true, kit: manifest, promotedFrom: srcPaths.profileId };
}

function exportKitZip(kitId, outputZipPath, appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const manifest = readJsonSafe(path.join(kitDir, "manifest.json"), null);
  const targets = readJsonSafe(path.join(kitDir, "targets.json"), []);
  const snaps = readJsonSafe(path.join(kitDir, "snaps.json"), {});
  if (!manifest) throw new Error(`Mod kit not found: ${safeId}`);

  const nexusLinks = readJsonSafe(path.join(paths.root, "nexus-links.json"), {}) || {};
  const nx = nexusLinks[safeId.toLowerCase()] || null;
  const nexusModId = nx?.modId || manifest.nexus_mod_id || null;
  const nexusUrl = nx?.url || manifest.nexus_url || "";

  const zip = new AdmZip();
  const portableKit = {
    schema: "RSDWBaseBuilder.PortableKit.v1",
    kit_id: manifest.kit_id,
    kit_name: manifest.kit_name,
    version: manifest.version,
    author: manifest.author || nx?.author || "",
    description: manifest.description || "",
    ...(nexusModId ? { nexus_mod_id: nexusModId } : {}),
    ...(nexusUrl ? { nexus_url: nexusUrl } : {}),
    exported_at_utc: new Date().toISOString(),
    pieces: targets.map((t) => ({
      piece_key: slugifyId(t.target_id.replace(`mod:${safeId}:`, ""), t.asset_stem),
      asset_kind: t.asset_kind,
      asset_stem: t.asset_stem,
      display_name: t.display_name,
      catalog_path: t.catalog_path,
      components: (t.components || []).map((c) => ({
        name: c.name,
        type: c.type,
        model_ref: c.model_ref,
        model_kind: c.model_kind,
        model_name: c.model_name,
        gltf_path: c.gltf_path,
        bin_path: c.bin_path,
        format: c.format,
        transform: c.transform,
      })),
      icon_rel_path: t.mod_icon_url
        ? decodeURIComponent(t.mod_icon_url.replace(`/mods/${encodeURIComponent(safeId)}/`, ""))
        : "",
      export: t.export,
      snap_class: t.snap_class,
      snap_data: t.snap_class && snaps[t.snap_class] ? snaps[t.snap_class] : null,
    })),
  };

  zip.addFile("rsdw-kit.json", Buffer.from(JSON.stringify(portableKit, null, 2) + "\n", "utf8"));
  if (nexusModId && !fs.existsSync(path.join(kitDir, "ID.txt"))) {
    zip.addFile("ID.txt", Buffer.from(`${nexusModId}\n`, "utf8"));
  }

  const stack = [kitDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = normalizeRelPath(path.relative(kitDir, full));
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (
        entry.isFile() &&
        !["manifest.json", "targets.json", "snaps.json"].includes(rel)
      ) {
        zip.addLocalFile(full, path.dirname(rel) === "." ? "" : path.dirname(rel), path.basename(rel));
      }
    }
  }

  fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });
  zip.writeZip(outputZipPath);
  return { outputZipPath, pieceCount: targets.length };
}

function applyKitNexusMetadata(kitId, nexusMod, { appDataRoot = "", gameModDir = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const manifestFile = path.join(kitDir, "manifest.json");
  const manifest = readJsonSafe(manifestFile, null);
  const idTxtPaths = [];

  const modId = Number(nexusMod?.modId || 0) || null;
  const nexusVersion = String(nexusMod?.version || "").trim();
  const nexusAuthor = String(nexusMod?.author || "").trim();
  const nexusUrl = String(nexusMod?.url || "").trim();

  // Always write ID.txt inside the AppData mod kit directory
  if (modId && fs.existsSync(kitDir)) {
    const appDataIdTxt = path.join(kitDir, "ID.txt");
    fs.writeFileSync(appDataIdTxt, `${modId}\n`, "utf8");
    idTxtPaths.push(appDataIdTxt);
  }

  // Also write ID.txt inside the installed game's dedicated mod directory when present
  const candidateGameDir = gameModDir || manifest?.parent_mod_dir || "";
  if (modId && candidateGameDir && fs.existsSync(candidateGameDir)) {
    try {
      if (fs.statSync(candidateGameDir).isDirectory()) {
        const gameIdTxt = path.join(candidateGameDir, "ID.txt");
        fs.writeFileSync(gameIdTxt, `${modId}\n`, "utf8");
        if (!idTxtPaths.some((p) => path.resolve(p).toLowerCase() === path.resolve(gameIdTxt).toLowerCase())) {
          idTxtPaths.push(gameIdTxt);
        }
      }
    } catch {}
  }

  if (!manifest) {
    return { manifest: null, idTxtPaths, versionUpdated: false, previousVersion: "", version: nexusVersion };
  }

  const previousVersion = String(manifest.version || "");
  let versionUpdated = false;
  if (nexusVersion && nexusVersion !== previousVersion) {
    manifest.version = nexusVersion;
    versionUpdated = true;
  }
  if (modId) {
    manifest.nexus_mod_id = modId;
  } else {
    manifest.nexus_mod_id = null;
  }
  manifest.nexus_url = nexusUrl;
  if (nexusAuthor && !manifest.author) {
    manifest.author = nexusAuthor;
  }
  if (candidateGameDir && !manifest.parent_mod_dir) {
    manifest.parent_mod_dir = candidateGameDir;
  }
  manifest.updated_at_utc = new Date().toISOString();
  writeJsonAtomic(manifestFile, manifest);

  // Sync updated version into master mods/registry.json
  const registry = readJsonSafe(paths.modsRegistryFile, { kits: [] });
  for (const row of registry.kits || []) {
    if (row.kit_id === safeId) {
      row.version = manifest.version;
      row.updated_at_utc = manifest.updated_at_utc;
    }
  }
  registry.updated_at_utc = manifest.updated_at_utc;
  writeJsonAtomic(paths.modsRegistryFile, registry);
  invalidateMergedCatalogCache(appDataRoot);

  return {
    manifest,
    idTxtPaths,
    versionUpdated,
    previousVersion,
    version: manifest.version,
  };
}

function applyKitCurseForgeMetadata(kitId, cfMod, { gameModDir = "", appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const manifestFile = path.join(kitDir, "manifest.json");
  const manifest = readJsonSafe(manifestFile, null);
  const cfIdPaths = [];

  const projectId = Number(cfMod?.projectId || 0) || null;
  const slug = String(cfMod?.slug || "").trim();
  const url = String(cfMod?.url || "").trim();
  const cfVersion = String(cfMod?.version || "").trim();
  const cfAuthor = String(cfMod?.author || "").trim();
  const idToken = projectId ? String(projectId) : slug;

  if (idToken && fs.existsSync(kitDir)) {
    const appDataCfTxt = path.join(kitDir, "CF_ID.txt");
    fs.writeFileSync(appDataCfTxt, `${idToken}\n`, "utf8");
    cfIdPaths.push(appDataCfTxt);
  }

  const candidateGameDir = gameModDir || manifest?.parent_mod_dir || "";
  if (idToken && candidateGameDir && fs.existsSync(candidateGameDir)) {
    try {
      if (fs.statSync(candidateGameDir).isDirectory()) {
        const gameCfTxt = path.join(candidateGameDir, "CF_ID.txt");
        fs.writeFileSync(gameCfTxt, `${idToken}\n`, "utf8");
        if (!cfIdPaths.some((p) => path.resolve(p).toLowerCase() === path.resolve(gameCfTxt).toLowerCase())) {
          cfIdPaths.push(gameCfTxt);
        }
      }
    } catch {}
  }

  if (!manifest) {
    return { manifest: null, cfIdPaths, version: cfVersion };
  }

  manifest.curseforge_project_id = projectId;
  manifest.curseforge_slug = slug;
  manifest.curseforge_url = url;
  if (cfVersion && !manifest.version) manifest.version = cfVersion;
  if (cfAuthor && !manifest.author) manifest.author = cfAuthor;
  manifest.updated_at_utc = new Date().toISOString();
  writeJsonAtomic(manifestFile, manifest);
  invalidateMergedCatalogCache(appDataRoot);

  return {
    manifest,
    cfIdPaths,
    version: manifest.version,
  };
}

function getKitUeMountHints(kitId, appDataRoot = "") {
  const { extractUeModRoot, extractUeModLeafName } = require("./game-bridge");
  const paths = ensureAppDataDirs(appDataRoot);
  const safeId = slugifyId(kitId);
  const kitDir = kitDirFor(paths, safeId);
  const targets = readJsonSafe(path.join(kitDir, "targets.json"), []);
  const hints = new Set();
  for (const t of targets || []) {
    const rawPaths = [t.export?.piece_data_name, t.export?.class_name, t.export?.actor_class];
    for (const rp of rawPaths) {
      const root = extractUeModRoot(rp);
      const leaf = extractUeModLeafName(rp);
      if (leaf) hints.add(leaf);
      if (root) hints.add(root);
    }
  }
  return Array.from(hints);
}

module.exports = {
  KIT_MANIFEST_SCHEMA,
  computeKitDiff,
  applyKitImport,
  listInstalledKits,
  setKitEnabled,
  removeKit,
  updatePieceMetadata,
  applyKitNexusMetadata,
  applyKitCurseForgeMetadata,
  getKitUeMountHints,
  loadMergedModCatalog,
  invalidateMergedCatalogCache,
  analyzeProfileImpact,
  promoteKitToMain,
  exportKitZip,
  buildTargetRecord,
  safeJoinInside,
  normalizeRelPath,
};
