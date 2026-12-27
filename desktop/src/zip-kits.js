const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const {
  ensureAppDataDirs,
  loadConfig,
  readJsonSafe,
  writeJsonAtomic,
  slugifyId,
} = require("./appdata");
const { buildTargetRecord, normalizeRelPath } = require("./mod-diff");
const { inspectGameInstall, readIdTxtInDir } = require("./game-detector");
const { parseNexusModId } = require("./nexus");

const DROPIN_ZIP_RE = /(?:^|[._-])(rsdwbuilder|rsdwkit)\.zip$/i;
const MODEL_EXTS = new Set([".glb", ".gltf", ".fbx", ".obj"]);
const IMAGE_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg"]);

// Mtime+size keyed cache of parsed .rsdwbuilder.zip archives so assets serve directly from RAM with zero disk extraction
const zipArchiveCache = new Map();

function isDropInZipFileName(name) {
  return DROPIN_ZIP_RE.test(String(name || ""));
}

function getDropInStatePath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.modsDir, "dropin-state.json");
}

function readDropInState(appDataRoot = "") {
  return readJsonSafe(getDropInStatePath(appDataRoot), { disabled: {} }) || { disabled: {} };
}

function setDropInZipEnabled(kitId, enabled, appDataRoot = "") {
  const safeId = slugifyId(kitId);
  const state = readDropInState(appDataRoot);
  state.disabled = state.disabled || {};
  if (enabled) delete state.disabled[safeId];
  else state.disabled[safeId] = true;
  writeJsonAtomic(getDropInStatePath(appDataRoot), state);
  return { kit_id: safeId, enabled: Boolean(enabled) };
}

function humanizeStem(stem) {
  return (
    String(stem || "Piece")
      .replace(/^(DA_|BP_|SM_|SK_|ITEM_|BUILDPIECE_DA_|BUILDPIECE_)/i, "")
      .replace(/_C$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || String(stem || "Piece")
  );
}

function scanDirForDropInZips(rootDir, { maxDepth = 3, locationLabel = "", out = [], seen = new Set() } = {}) {
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase();
        if ([".git", "node_modules", "saved", "logs", "staging", "cxxheaderdump"].includes(lower)) continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && isDropInZipFileName(entry.name)) {
        const key = path.resolve(full).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ zipPath: path.resolve(full), locationLabel: locationLabel || path.basename(dir) });
        }
      }
    }
  }
  walk(path.resolve(rootDir), 0);
  return out;
}

function discoverDropInZipPaths({ appDataRoot = "", extraScanDirs = [], includeGameInstall = true } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const out = [];
  const seen = new Set();

  // 1. Active profile AppData drop-in folder (mods/*.rsdwbuilder.zip + builder-mods)
  scanDirForDropInZips(paths.modsDir, { maxDepth: 2, locationLabel: paths.isSandbox ? `Sandbox (${paths.profileName})` : "AppData Mods", out, seen });
  if (paths.builderModsDir && fs.existsSync(paths.builderModsDir)) {
    scanDirForDropInZips(paths.builderModsDir, { maxDepth: 3, locationLabel: paths.isSandbox ? `Sandbox Builder Mods` : "Builder Mods", out, seen });
  }

  // 1b. If in a clean isolated sandbox (inheritMainKits === false), skip Main & Game drop-ins completely!
  const allowMainSources = !paths.isSandbox || paths.inheritMainKits;
  if (allowMainSources) {
    if (paths.isSandbox) {
      scanDirForDropInZips(paths.mainModsDir, { maxDepth: 2, locationLabel: "Main Mods (Inherited)", out, seen });
      scanDirForDropInZips(paths.mainBuilderModsDir, { maxDepth: 3, locationLabel: "Main Builder Mods (Inherited)", out, seen });
    }
    try {
      const cfg = loadConfig(appDataRoot);
      const customBuilderDir = cfg.builderModsDir && fs.existsSync(cfg.builderModsDir) ? path.resolve(cfg.builderModsDir) : "";
      if (customBuilderDir && customBuilderDir.toLowerCase() !== path.resolve(paths.builderModsDir).toLowerCase()) {
        scanDirForDropInZips(customBuilderDir, { maxDepth: 3, locationLabel: "Builder Mods (Custom)", out, seen });
      }
    } catch {}
  }

  // 2. Caller-provided scan dirs (tests, custom drop-in folders)
  for (const dir of extraScanDirs || []) {
    if (dir && fs.existsSync(dir)) {
      scanDirForDropInZips(dir, { maxDepth: 3, locationLabel: path.basename(dir), out, seen });
    }
  }

  // 3. Installed RuneScape: Dragonwilds game directories (RuneSchema mods, ~mods, LogicMods, UE4SS Mods)
  if (includeGameInstall && allowMainSources) {
    try {
      const cfg = loadConfig(appDataRoot);
      if (cfg.gameInstallPath && fs.existsSync(cfg.gameInstallPath)) {
        const inst = inspectGameInstall(cfg.gameInstallPath);
        if (inst) {
          for (const rsDir of inst.runeSchemaDirs || []) {
            scanDirForDropInZips(rsDir, { maxDepth: 3, locationLabel: "RuneSchema", out, seen });
          }
          if (inst.modsDir) {
            scanDirForDropInZips(inst.modsDir, { maxDepth: 3, locationLabel: "Content/Paks/~mods", out, seen });
          }
          if (inst.paksDir) {
            scanDirForDropInZips(inst.paksDir, { maxDepth: 2, locationLabel: "Content/Paks", out, seen });
          }
          for (const uDir of inst.ue4ssDirs || []) {
            const uMods = path.join(uDir, "Mods");
            if (fs.existsSync(uMods)) {
              scanDirForDropInZips(uMods, { maxDepth: 2, locationLabel: "UE4SS Mods", out, seen });
            }
          }
        }
      }
    } catch {}
  }

  return out;
}

function rewriteTargetUrlsForZip(target, kitId) {
  const modBaseUrl = `/mods/${encodeURIComponent(kitId)}`;
  const zipBaseUrl = `/mods-zip/${encodeURIComponent(kitId)}`;
  const rewrite = (u) => {
    if (!u) return "";
    if (u.startsWith(`${modBaseUrl}/`)) return `${zipBaseUrl}/${u.slice(modBaseUrl.length + 1)}`;
    return u;
  };
  return {
    ...target,
    mod_icon_url: rewrite(target.mod_icon_url),
    is_dropin_zip: true,
    components: (target.components || []).map((c) => ({
      ...c,
      mod_url: rewrite(c.mod_url),
    })),
  };
}

function parseDropInZipArchive(zipPath, locationLabel = "") {
  const stat = fs.statSync(zipPath);
  const cacheKey = path.resolve(zipPath).toLowerCase();
  const cached = zipArchiveCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries().filter((e) => !e.isDirectory);
  const entryMap = new Map();
  const entryMapLower = new Map();
  for (const e of entries) {
    const rel = normalizeRelPath(e.entryName);
    if (!rel || rel.includes("..")) continue;
    entryMap.set(rel, e);
    entryMapLower.set(rel.toLowerCase(), e);
  }

  // Detect optional single top-level wrapper folder (if manifest sits inside <Wrapper>/rsdw-kit.json)
  let manifestEntry =
    entryMapLower.get("rsdwbuilder.json") ||
    entryMapLower.get("rsdw-kit.json") ||
    entryMapLower.get("kit.json") ||
    entries.find((e) => {
      const rel = normalizeRelPath(e.entryName);
      const parts = rel.split("/");
      return parts.length <= 2 && /^(rsdwbuilder|rsdw-kit|kit-manifest|mod-kit)\.json$/i.test(parts[parts.length - 1]);
    }) ||
    null;

  let prefix = "";
  if (manifestEntry) {
    const rel = normalizeRelPath(manifestEntry.entryName);
    const dir = path.posix.dirname(rel);
    if (dir && dir !== ".") prefix = `${dir}/`;
  }

  const stripPrefix = (rel) => {
    const clean = normalizeRelPath(rel);
    if (prefix && clean.toLowerCase().startsWith(prefix.toLowerCase())) {
      return clean.slice(prefix.length);
    }
    return clean;
  };

  // Build prefix-stripped lookup table for serving /mods-zip/<kitId>/<rel>
  const relLookup = new Map();
  for (const e of entries) {
    const rel = stripPrefix(e.entryName);
    if (!rel) continue;
    relLookup.set(rel.toLowerCase(), e);
  }

  // Read optional ID.txt inside zip OR sibling ID.txt / mod.json in parent folder
  let zipNexusId = null;
  const idEntry = relLookup.get("id.txt") || entryMapLower.get("id.txt");
  if (idEntry) {
    try {
      zipNexusId = parseNexusModId(idEntry.getData().toString("utf8"));
    } catch {}
  }
  const parentDir = path.dirname(zipPath);
  const siblingNexusId = readIdTxtInDir(parentDir);
  const siblingModJson = readJsonSafe(path.join(parentDir, "mod.json"), null);

  const rawBaseName = path
    .basename(zipPath)
    .replace(/\.(rsdwbuilder|rsdwkit)\.zip$/i, "")
    .replace(/\.zip$/i, "");
  const fallbackName =
    (siblingModJson?.name && String(siblingModJson.name).trim()) ||
    (rawBaseName.toLowerCase() === "rsdwbuilder" ? path.basename(parentDir) : rawBaseName);

  let rawManifest = null;
  if (manifestEntry) {
    try {
      const text = manifestEntry.getData().toString("utf8").replace(/^\uFEFF/, "");
      rawManifest = JSON.parse(text);
    } catch {
      rawManifest = null;
    }
  }

  const kitName = String(rawManifest?.kit_name || rawManifest?.name || humanizeStem(fallbackName)).trim();
  const kitId = slugifyId(rawManifest?.kit_id || rawManifest?.id || fallbackName || kitName);
  const version = String(rawManifest?.version || siblingModJson?.version || "1.0.0").trim();
  const author = String(rawManifest?.author || siblingModJson?.author || "").trim();
  const description = String(rawManifest?.description || "").trim();
  const nexusModId =
    parseNexusModId(rawManifest?.nexus_mod_id || rawManifest?.nexus_url || "") ||
    zipNexusId ||
    siblingNexusId ||
    null;
  const nexusUrl =
    String(rawManifest?.nexus_url || "").trim() ||
    (nexusModId ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nexusModId}` : "");

  const targets = [];
  const snaps = {};
  const manifestPieces = [];

  if (rawManifest && Array.isArray(rawManifest.pieces) && rawManifest.pieces.length > 0) {
    for (const rawPiece of rawManifest.pieces) {
      const piece = {
        ...rawPiece,
        piece_key: slugifyId(rawPiece.piece_key || rawPiece.asset_stem || rawPiece.display_name, "piece"),
        icon_rel_path: normalizeRelPath(rawPiece.icon_rel_path || rawPiece.icon || ""),
        components: (rawPiece.components || []).map((c) => ({
          ...c,
          gltf_path: normalizeRelPath(c.gltf_path || c.model_path || ""),
          bin_path: normalizeRelPath(c.bin_path || ""),
        })),
      };
      const built = rewriteTargetUrlsForZip(buildTargetRecord(kitId, kitName, piece), kitId);
      targets.push(built);
      if (piece.snap_data && built.snap_class) {
        snaps[built.snap_class] = piece.snap_data;
      }
      manifestPieces.push({
        piece_key: piece.piece_key,
        target_id: built.target_id,
        display_name: built.display_name,
        asset_kind: built.asset_kind,
        asset_stem: built.asset_stem,
        snap_class: built.snap_class,
      });
    }
  } else {
    // Zero-config fallback: auto-discover every .glb/.gltf/.obj/.fbx inside the .rsdwbuilder.zip!
    const iconsByStem = new Map();
    const modelEntries = [];
    for (const [relLower, entry] of relLookup.entries()) {
      const rel = stripPrefix(entry.entryName);
      const ext = path.posix.extname(relLower);
      const stem = path.posix.basename(rel, path.posix.extname(rel));
      if (IMAGE_EXTS.has(ext)) {
        iconsByStem.set(stem.toLowerCase(), rel);
        const stripped = stem.replace(/^(T_Icon_|Icon_|T_)/i, "").toLowerCase();
        if (!iconsByStem.has(stripped)) iconsByStem.set(stripped, rel);
      } else if (MODEL_EXTS.has(ext)) {
        modelEntries.push({ rel, ext, stem });
      }
    }
    for (const mf of modelEntries) {
      const iconRel =
        iconsByStem.get(mf.stem.toLowerCase()) ||
        iconsByStem.get(mf.stem.replace(/^(SM_|SK_|BP_|DA_)/i, "").toLowerCase()) ||
        "";
      const subFolder = path.posix.dirname(mf.rel);
      const catSuffix =
        subFolder && subFolder !== "." && !/^models?$/i.test(subFolder)
          ? `/${subFolder.replace(/^models?\//i, "")}`
          : "";
      const piece = {
        piece_key: slugifyId(mf.rel.replace(/\.[^.]+$/, ""), mf.stem),
        asset_kind: "building_piece",
        asset_stem: mf.stem,
        display_name: humanizeStem(mf.stem),
        catalog_path: `Building Pieces/Modded/${kitName}${catSuffix}`,
        icon_rel_path: iconRel,
        components: [
          {
            name: "primary",
            type: "BuildingPieceVisual",
            model_ref: `Mod/${kitId}/${mf.rel}`,
            model_kind: "SM",
            model_name: mf.stem,
            gltf_path: mf.rel,
            format: mf.ext.slice(1),
            transform: {},
          },
        ],
        export: {
          bp_class: `BP_${mf.stem}_C`,
          class_name: `BlueprintGeneratedClass /Game/Mods/${kitId}/BP_${mf.stem}.BP_${mf.stem}_C`,
          piece_data_index: 0,
          piece_data_name: `BuildingPieceData /Game/Mods/${kitId}/DA_${mf.stem}.DA_${mf.stem}`,
          source_sm_stem: mf.stem,
          catalog_asset_stem: `DA_${mf.stem}`,
          default_stability: 3000,
          is_ghosted: false,
        },
        snap_class: "",
        snap_data: null,
      };
      const built = rewriteTargetUrlsForZip(buildTargetRecord(kitId, kitName, piece), kitId);
      targets.push(built);
      manifestPieces.push({
        piece_key: piece.piece_key,
        target_id: built.target_id,
        display_name: built.display_name,
        asset_kind: built.asset_kind,
        asset_stem: built.asset_stem,
        snap_class: built.snap_class,
      });
    }
  }

  const manifest = {
    schema: "RSDWBaseBuilder.DropInZipKit.v1",
    kit_id: kitId,
    kit_name: kitName,
    version,
    author,
    description,
    source_type: "dropin_zip",
    source_path: zipPath,
    parent_mod_dir: siblingModJson ? parentDir : "",
    zip_path: zipPath,
    dropin_location: locationLabel || path.basename(parentDir),
    is_dropin_zip: true,
    nexus_mod_id: nexusModId,
    nexus_url: nexusUrl,
    enabled: true,
    piece_count: manifestPieces.length,
    updated_at_utc: new Date(stat.mtimeMs).toISOString(),
    pieces: manifestPieces,
  };

  const record = {
    zipPath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    kitId,
    manifest,
    targets,
    snaps,
    relLookup,
  };
  zipArchiveCache.set(cacheKey, record);
  return record;
}

function loadDropInZipKits({ appDataRoot = "", extraScanDirs = [], includeGameInstall = true, existingKitIds = new Set() } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const state = readDropInState(appDataRoot);
  const disabled = state.disabled || {};
  const nexusLinks = readJsonSafe(path.join(paths.root, "nexus-links.json"), {}) || {};
  const foundZips = discoverDropInZipPaths({ appDataRoot, extraScanDirs, includeGameInstall });

  const kits = [];
  const targets = [];
  const snaps = {};
  const seenKitIds = new Set(Array.from(existingKitIds || []).map((k) => String(k).toLowerCase()));

  for (const { zipPath, locationLabel } of foundZips) {
    try {
      const rec = parseDropInZipArchive(zipPath, locationLabel);
      if (!rec.targets.length) continue;
      if (seenKitIds.has(rec.kitId.toLowerCase())) continue;
      seenKitIds.add(rec.kitId.toLowerCase());

      const enabled = !disabled[rec.kitId];
      const savedNx = nexusLinks[rec.kitId.toLowerCase()] || null;
      const nx =
        savedNx ||
        (rec.manifest.nexus_mod_id || rec.manifest.nexus_url
          ? {
              modId: rec.manifest.nexus_mod_id || null,
              url: rec.manifest.nexus_url || "",
              name: rec.manifest.kit_name,
              author: rec.manifest.author || "",
              version: rec.manifest.version || "",
              pictureUrl: "",
            }
          : null);

      const kitMeta = {
        ...rec.manifest,
        enabled,
        ...(nx ? { nexus: nx } : {}),
      };
      kits.push(kitMeta);

      if (enabled) {
        for (const t of rec.targets) {
          if (nx) {
            targets.push({
              ...t,
              mod_nexus_id: nx.modId || null,
              mod_nexus_url: nx.url || "",
              mod_nexus_name: nx.name || "",
              mod_nexus_picture_url: nx.pictureUrl || "",
            });
          } else {
            targets.push(t);
          }
        }
        Object.assign(snaps, rec.snaps);
      }
    } catch {
      // Skip malformed zip cleanly without breaking catalog load
    }
  }

  return { kits, targets, snaps };
}

function readDropInZipAsset(kitId, relPath, { appDataRoot = "", extraScanDirs = [], includeGameInstall = true } = {}) {
  const safeId = slugifyId(kitId);
  const cleanRel = normalizeRelPath(relPath).toLowerCase();
  if (!cleanRel || cleanRel.includes("..")) return null;

  // Check cache first for instant sub-millisecond reads
  for (const rec of zipArchiveCache.values()) {
    if (rec.kitId !== safeId) continue;
    if (!fs.existsSync(rec.zipPath)) continue;
    const entry = rec.relLookup.get(cleanRel);
    if (entry) return entry.getData();
  }

  // Cache miss (e.g. cold request before catalog scan): discover & populate cache
  const foundZips = discoverDropInZipPaths({ appDataRoot, extraScanDirs, includeGameInstall });
  for (const { zipPath, locationLabel } of foundZips) {
    try {
      const rec = parseDropInZipArchive(zipPath, locationLabel);
      if (rec.kitId !== safeId) continue;
      const entry = rec.relLookup.get(cleanRel);
      if (entry) return entry.getData();
    } catch {}
  }
  return null;
}

function invalidateDropInZipCache() {
  zipArchiveCache.clear();
}

module.exports = {
  isDropInZipFileName,
  discoverDropInZipPaths,
  parseDropInZipArchive,
  loadDropInZipKits,
  readDropInZipAsset,
  setDropInZipEnabled,
  invalidateDropInZipCache,
};
