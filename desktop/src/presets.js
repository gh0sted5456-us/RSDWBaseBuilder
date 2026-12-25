const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const { ensureAppDataDirs, readJsonSafe, writeJsonAtomic } = require("./appdata");
const { getSavedKitNexusLinks, normalizeNexusMod, saveKitNexusLink } = require("./nexus");
const { getSavedKitCurseForgeLinks, normalizeCurseForgeMod, saveKitCurseForgeLink } = require("./curseforge");
const { extractUeModRoot } = require("./game-bridge");

const PRESET_SCHEMA = "RSDWBaseBuilder.Preset.v1";

function getFavoritesFilePath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "favorites.json");
}

const favoritesCache = new Map(); // filePath -> { mtimeMs, size, set }

function loadFavoriteIds(appDataRoot = "") {
  const filePath = getFavoritesFilePath(appDataRoot);
  try {
    const st = fs.statSync(filePath);
    const hit = favoritesCache.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return new Set(hit.set);
    }
    const data = readJsonSafe(filePath, null);
    const list = Array.isArray(data?.ids) ? data.ids : Array.isArray(data) ? data : [];
    const set = new Set(list.map((s) => String(s || "").trim()).filter(Boolean));
    favoritesCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, set });
    return new Set(set);
  } catch {
    return new Set();
  }
}

function toggleFavoriteId(itemId, forceValue = undefined, { appDataRoot = "" } = {}) {
  const cleanId = String(itemId || "").trim();
  if (!cleanId) throw new Error("Item ID is required to toggle favorite.");
  const set = loadFavoriteIds(appDataRoot);
  const nextVal = typeof forceValue === "boolean" ? forceValue : !set.has(cleanId);
  if (nextVal) set.add(cleanId);
  else set.delete(cleanId);
  const ids = [...set];
  const filePath = getFavoritesFilePath(appDataRoot);
  writeJsonAtomic(filePath, {
    schema: "RSDWBaseBuilder.Favorites.v1",
    updated_at_utc: new Date().toISOString(),
    ids,
  });
  favoritesCache.delete(filePath);
  return { ok: true, id: cleanId, favorite: nextVal, ids };
}

function slugifyPresetId(name) {
  const base = String(name || "preset")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `preset-${Date.now()}`;
}

function resolveBundledPresetsDir({ resourcesPath = "", repoRoot = "" } = {}) {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "presets") : "",
    repoRoot ? path.join(repoRoot, "desktop", "resources", "presets") : "",
    path.resolve(__dirname, "..", "resources", "presets"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
  }
  return "";
}

function findCoverFile(dirPath) {
  for (const name of ["preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "preview.svg"]) {
    const full = path.join(dirPath, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return name;
  }
  return "";
}

function normalizeRequiredMods(rawList, buildJson, savedNexusLinks = {}, savedCfLinks = {}) {
  const map = new Map();

  for (const rm of Array.isArray(rawList) ? rawList : []) {
    const key = String(rm.kit_id || rm.kitId || rm.ue_mount_roots?.[0] || rm.kit_name || rm.kitName || "").toLowerCase();
    if (!key) continue;
    const saved = savedNexusLinks[String(rm.kit_id || rm.kitId || "").toLowerCase()] || null;
    const savedCf = savedCfLinks[String(rm.kit_id || rm.kitId || "").toLowerCase()] || null;
    const nexus = normalizeNexusMod({
      modId: rm.nexus_mod_id || rm.nexusModId || saved?.modId || null,
      url: rm.nexus_url || rm.nexusUrl || saved?.url || "",
      name: rm.nexus_name || rm.nexusName || saved?.name || "",
      author: rm.nexus_author || rm.nexusAuthor || saved?.author || "",
      version: rm.nexus_version || rm.nexusVersion || saved?.version || "",
      pictureUrl: rm.nexus_picture_url || rm.nexusPictureUrl || saved?.pictureUrl || "",
      summary: rm.nexus_summary || rm.nexusSummary || saved?.summary || "",
    });
    const cf = normalizeCurseForgeMod({
      projectId: rm.curseforge_project_id || rm.curseforgeProjectId || savedCf?.projectId || null,
      slug: rm.curseforge_slug || rm.curseforgeSlug || savedCf?.slug || "",
      url: rm.curseforge_url || rm.curseforgeUrl || savedCf?.url || "",
      name: rm.curseforge_name || rm.curseforgeName || savedCf?.name || "",
      author: rm.curseforge_author || rm.curseforgeAuthor || savedCf?.author || "",
      version: rm.curseforge_version || rm.curseforgeVersion || savedCf?.version || "",
      pictureUrl: rm.curseforge_picture_url || rm.curseforgePictureUrl || savedCf?.pictureUrl || "",
      summary: rm.curseforge_summary || rm.curseforgeSummary || savedCf?.summary || "",
    });
    map.set(key, {
      kit_id: String(rm.kit_id || rm.kitId || ""),
      kit_name: String(rm.kit_name || rm.kitName || key),
      version: String(rm.version || ""),
      author: String(rm.author || ""),
      ue_mount_roots: [...new Set((rm.ue_mount_roots || rm.ueMountRoots || []).filter(Boolean))],
      piece_count: Number(rm.piece_count || rm.pieceCount || 0),
      nexus_mod_id: nexus?.modId || null,
      nexus_url: nexus?.url || "",
      nexus_name: nexus?.name || "",
      nexus_author: nexus?.author || "",
      nexus_version: nexus?.version || "",
      nexus_picture_url: nexus?.pictureUrl || "",
      nexus_summary: nexus?.summary || "",
      curseforge_project_id: cf?.projectId || null,
      curseforge_slug: cf?.slug || "",
      curseforge_url: cf?.url || "",
      curseforge_name: cf?.name || "",
      curseforge_author: cf?.author || "",
      curseforge_version: cf?.version || "",
      curseforge_picture_url: cf?.pictureUrl || "",
      curseforge_summary: cf?.summary || "",
    });
  }

  // Also scan buildJson.required_mods and raw piece UE paths so no modded source is ever missed
  for (const rm of Array.isArray(buildJson?.required_mods) ? buildJson.required_mods : []) {
    const key = String(rm.kit_id || rm.ue_mount_roots?.[0] || rm.kit_name || "").toLowerCase();
    if (!key || map.has(key)) continue;
    const saved = savedNexusLinks[String(rm.kit_id || "").toLowerCase()] || null;
    const savedCf = savedCfLinks[String(rm.kit_id || "").toLowerCase()] || null;
    map.set(key, {
      kit_id: String(rm.kit_id || ""),
      kit_name: String(rm.kit_name || key),
      version: String(rm.version || ""),
      author: String(rm.author || ""),
      ue_mount_roots: [...new Set((rm.ue_mount_roots || []).filter(Boolean))],
      piece_count: Number(rm.piece_count || 0),
      nexus_mod_id: saved?.modId || null,
      nexus_url: saved?.url || "",
      nexus_name: saved?.name || "",
      nexus_author: saved?.author || "",
      nexus_version: saved?.version || "",
      nexus_picture_url: saved?.pictureUrl || "",
      nexus_summary: saved?.summary || "",
      curseforge_project_id: savedCf?.projectId || null,
      curseforge_slug: savedCf?.slug || "",
      curseforge_url: savedCf?.url || "",
      curseforge_name: savedCf?.name || "",
      curseforge_author: savedCf?.author || "",
      curseforge_version: savedCf?.version || "",
      curseforge_picture_url: savedCf?.pictureUrl || "",
      curseforge_summary: savedCf?.summary || "",
    });
  }

  const pieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  for (const p of pieces) {
    const root = extractUeModRoot(p.piece_data_name || p.class_name || "");
    if (!root) continue;
    let found = false;
    for (const entry of map.values()) {
      if (entry.ue_mount_roots.some((r) => r.toLowerCase() === root.toLowerCase())) {
        found = true;
        break;
      }
    }
    if (!found) {
      const key = root.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          kit_id: "",
          kit_name: root.replace(/^\/Game\/Mods\//i, ""),
          version: "",
          author: "",
          ue_mount_roots: [root],
          piece_count: 1,
          nexus_mod_id: null,
          nexus_url: "",
          nexus_name: "",
          nexus_author: "",
          nexus_version: "",
          nexus_picture_url: "",
          nexus_summary: "",
        });
      } else {
        map.get(key).piece_count += 1;
      }
    }
  }

  return [...map.values()];
}

function computeBuildStats(buildJson) {
  const pieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  const items = Array.isArray(buildJson?.items) ? buildJson.items : [];
  const actors = Array.isArray(buildJson?.actors) ? buildJson.actors : [];
  let vanillaCount = 0;
  let moddedCount = 0;
  for (const p of pieces) {
    if (extractUeModRoot(p.piece_data_name || p.class_name || "")) moddedCount += 1;
    else vanillaCount += 1;
  }
  for (const it of items) {
    if (extractUeModRoot(it.item_asset_path || it.actor_class || "")) moddedCount += 1;
    else vanillaCount += 1;
  }
  for (const ac of actors) {
    if (extractUeModRoot(ac.class_path || ac.actor_class || "")) moddedCount += 1;
    else vanillaCount += 1;
  }
  return {
    total_pieces: pieces.length + items.length + actors.length,
    building_pieces: pieces.length,
    items: items.length,
    actors: actors.length,
    vanilla_count: vanillaCount,
    modded_count: moddedCount,
  };
}

function readPresetFromDir(dirPath, { bundled = false, savedNexusLinks = {}, savedCfLinks = {}, favoriteIds = null } = {}) {
  const metaPath = path.join(dirPath, "preset.json");
  const buildPath = path.join(dirPath, "build.json");
  if (!fs.existsSync(metaPath) || !fs.existsSync(buildPath)) return null;
  const meta = readJsonSafe(metaPath, null);
  if (!meta) return null;
  const id = String(meta.id || path.basename(dirPath));
  const coverFile = findCoverFile(dirPath);
  const scope = bundled ? "bundled" : "user";
  const requiredMods = normalizeRequiredMods(meta.required_mods, null, savedNexusLinks, savedCfLinks);
  const isFav = favoriteIds ? favoriteIds.has(id) : Boolean(meta.favorite);

  return {
    schema: PRESET_SCHEMA,
    id,
    name: String(meta.name || id),
    description: String(meta.description || ""),
    author: String(meta.author || (bundled ? "RSDW Base Builder" : "Local Builder")),
    version: String(meta.version || "1.0.0"),
    tags: Array.isArray(meta.tags) ? meta.tags.map(String).filter(Boolean) : [],
    bundled,
    downloaded: Boolean(meta.downloaded),
    favorite: Boolean(isFav),
    source_origin: String(meta.source_origin || (bundled ? "bundled" : meta.downloaded ? "downloaded" : "user")),
    source_id: String(meta.source_id || ""),
    source_url: String(meta.source_url || ""),
    created_at_utc: meta.created_at_utc || "",
    updated_at_utc: meta.updated_at_utc || meta.created_at_utc || "",
    cover_file: coverFile,
    cover_url: coverFile ? `/presets-data/${scope}/${encodeURIComponent(id)}/${encodeURIComponent(coverFile)}?v=${encodeURIComponent(meta.updated_at_utc || "1")}` : "",
    stats: meta.stats || { total_pieces: 0, vanilla_count: 0, modded_count: 0 },
    required_mods: requiredMods,
    is_modded: Boolean(requiredMods.length > 0 || (meta.stats?.modded_count || 0) > 0),
    dir_path: dirPath,
  };
}

function listPresets({ envPaths = {}, appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const savedNexusLinks = getSavedKitNexusLinks(appDataRoot);
  const savedCfLinks = getSavedKitCurseForgeLinks(appDataRoot);
  const favoriteIds = loadFavoriteIds(appDataRoot);
  const userPresets = [];
  const bundledPresets = [];
  const seenIds = new Set();

  if (fs.existsSync(paths.presetsDir)) {
    for (const entry of fs.readdirSync(paths.presetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const p = readPresetFromDir(path.join(paths.presetsDir, entry.name), { bundled: false, savedNexusLinks, savedCfLinks, favoriteIds });
      if (p) {
        userPresets.push(p);
        seenIds.add(p.id.toLowerCase());
      }
    }
  }

  const bundledDir = resolveBundledPresetsDir(envPaths);
  if (bundledDir && fs.existsSync(bundledDir)) {
    for (const entry of fs.readdirSync(bundledDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const p = readPresetFromDir(path.join(bundledDir, entry.name), { bundled: true, savedNexusLinks, savedCfLinks, favoriteIds });
      if (p && !seenIds.has(p.id.toLowerCase())) {
        bundledPresets.push(p);
      }
    }
  }

  userPresets.sort((a, b) => String(b.updated_at_utc || "").localeCompare(String(a.updated_at_utc || "")));
  bundledPresets.sort((a, b) => a.name.localeCompare(b.name));
  return [...userPresets, ...bundledPresets];
}

function findPresetDir(presetId, { envPaths = {}, appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const cleanId = path.basename(String(presetId || ""));
  if (!cleanId) return null;

  const userDir = path.join(paths.presetsDir, cleanId);
  if (fs.existsSync(path.join(userDir, "preset.json"))) {
    return { dir: userDir, bundled: false };
  }
  const bundledDir = resolveBundledPresetsDir(envPaths);
  if (bundledDir) {
    const bDir = path.join(bundledDir, cleanId);
    if (fs.existsSync(path.join(bDir, "preset.json"))) {
      return { dir: bDir, bundled: true };
    }
  }
  return null;
}

function loadPresetBuild(presetId, { envPaths = {}, appDataRoot = "" } = {}) {
  const found = findPresetDir(presetId, { envPaths, appDataRoot });
  if (!found) throw new Error(`Preset not found: ${presetId}`);
  const savedNexusLinks = getSavedKitNexusLinks(appDataRoot);
  const savedCfLinks = getSavedKitCurseForgeLinks(appDataRoot);
  const preset = readPresetFromDir(found.dir, { bundled: found.bundled, savedNexusLinks, savedCfLinks });
  const buildJson = readJsonSafe(path.join(found.dir, "build.json"), null);
  if (!buildJson || buildJson.schema !== "rsdwtools.buildings.v1") {
    throw new Error(`Preset "${presetId}" has an invalid build.json file.`);
  }
  return { preset, buildJson };
}

function writeCoverImage(presetDir, { imageDataUrl = "", imageFilePath = "" } = {}) {
  const removeOldCovers = () => {
    for (const f of ["preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "preview.svg"]) {
      const p = path.join(presetDir, f);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  };

  if (imageDataUrl && /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(imageDataUrl)) {
    const m = imageDataUrl.match(/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,(.+)$/i);
    if (m) {
      const extMap = { png: "png", jpeg: "jpg", jpg: "jpg", webp: "webp", "svg+xml": "svg" };
      const ext = extMap[m[1].toLowerCase()] || "png";
      removeOldCovers();
      const buf = Buffer.from(m[2], "base64");
      fs.writeFileSync(path.join(presetDir, `preview.${ext}`), buf);
      return `preview.${ext}`;
    }
  }

  if (imageFilePath && fs.existsSync(imageFilePath)) {
    const ext = path.extname(imageFilePath).toLowerCase().replace(".", "");
    const safeExt = ["png", "jpg", "jpeg", "webp", "svg"].includes(ext) ? (ext === "jpeg" ? "jpg" : ext) : "png";
    removeOldCovers();
    fs.copyFileSync(imageFilePath, path.join(presetDir, `preview.${safeExt}`));
    return `preview.${safeExt}`;
  }

  return findCoverFile(presetDir);
}

function savePreset(
  {
    id = "",
    name = "Untitled Preset",
    description = "",
    author = "Local Builder",
    version = "1.0.0",
    tags = [],
    buildJson = null,
    imageDataUrl = "",
    imageFilePath = "",
    requiredMods = null,
    downloaded = undefined,
    favorite = undefined,
    sourceOrigin = "",
    sourceId = "",
    sourceUrl = "",
  },
  { envPaths = {}, appDataRoot = "" } = {}
) {
  const paths = ensureAppDataDirs(appDataRoot);
  const cleanName = String(name || "").trim() || "Untitled Preset";
  let presetId = id ? path.basename(String(id)) : slugifyPresetId(cleanName);

  // Avoid overwriting an existing unrelated preset when creating a new one without explicit id
  if (!id) {
    let candidate = presetId;
    let suffix = 2;
    while (fs.existsSync(path.join(paths.presetsDir, candidate))) {
      candidate = `${presetId}-${suffix++}`;
    }
    presetId = candidate;
  }

  const presetDir = path.join(paths.presetsDir, presetId);
  fs.mkdirSync(presetDir, { recursive: true });

  const existingMeta = readJsonSafe(path.join(presetDir, "preset.json"), null);
  const existingBuild = readJsonSafe(path.join(presetDir, "build.json"), null);
  const finalBuild = buildJson || existingBuild;
  if (!finalBuild || finalBuild.schema !== "rsdwtools.buildings.v1") {
    throw new Error("A valid rsdwtools.buildings.v1 build is required to save a preset.");
  }

  const savedLinks = getSavedKitNexusLinks(appDataRoot);
  const savedCfLinks = getSavedKitCurseForgeLinks(appDataRoot);
  const normalizedMods = normalizeRequiredMods(
    requiredMods !== null ? requiredMods : existingMeta?.required_mods,
    finalBuild,
    savedLinks,
    savedCfLinks
  );

  // Persist any Nexus / CurseForge links provided by the user so future presets auto-populate them!
  for (const rm of normalizedMods) {
    if (rm.kit_id && (rm.nexus_mod_id || rm.nexus_url)) {
      saveKitNexusLink(
        rm.kit_id,
        {
          modId: rm.nexus_mod_id,
          url: rm.nexus_url,
          name: rm.nexus_name,
          author: rm.nexus_author,
          version: rm.nexus_version,
          pictureUrl: rm.nexus_picture_url,
          summary: rm.nexus_summary,
        },
        appDataRoot
      );
    }
    if (rm.kit_id && (rm.curseforge_project_id || rm.curseforge_slug || rm.curseforge_url)) {
      saveKitCurseForgeLink(
        rm.kit_id,
        {
          projectId: rm.curseforge_project_id,
          slug: rm.curseforge_slug,
          url: rm.curseforge_url,
          name: rm.curseforge_name,
          author: rm.curseforge_author,
          version: rm.curseforge_version,
          pictureUrl: rm.curseforge_picture_url,
          summary: rm.curseforge_summary,
        },
        appDataRoot
      );
    }
  }

  const stats = computeBuildStats(finalBuild);
  const nowUtc = new Date().toISOString();
  writeCoverImage(presetDir, { imageDataUrl, imageFilePath });

  const normalizedTags = (Array.isArray(tags) ? tags : String(tags || "").split(","))
    .map((t) => String(t || "").trim())
    .filter(Boolean)
    .slice(0, 12);

  const isDownloaded = downloaded !== undefined ? Boolean(downloaded) : Boolean(existingMeta?.downloaded);
  const meta = {
    schema: PRESET_SCHEMA,
    id: presetId,
    name: cleanName,
    description: String(description || "").trim(),
    author: String(author || "").trim() || "Local Builder",
    version: String(version || "1.0.0").trim() || "1.0.0",
    tags: normalizedTags,
    downloaded: isDownloaded,
    source_origin: String(sourceOrigin || existingMeta?.source_origin || (isDownloaded ? "downloaded" : "user")),
    source_id: String(sourceId || existingMeta?.source_id || ""),
    source_url: String(sourceUrl || existingMeta?.source_url || ""),
    created_at_utc: existingMeta?.created_at_utc || nowUtc,
    updated_at_utc: nowUtc,
    stats,
    required_mods: normalizedMods,
  };

  if (typeof favorite === "boolean") {
    toggleFavoriteId(presetId, favorite, { appDataRoot });
  }

  // Embed enriched required_mods directly into build.json too so standalone exports carry Nexus links
  const buildToWrite = {
    ...finalBuild,
    name: cleanName,
    ...(normalizedMods.length > 0 ? { required_mods: normalizedMods } : {}),
  };

  writeJsonAtomic(path.join(presetDir, "build.json"), buildToWrite);
  writeJsonAtomic(path.join(presetDir, "preset.json"), meta);

  return readPresetFromDir(presetDir, {
    bundled: false,
    savedNexusLinks: getSavedKitNexusLinks(appDataRoot),
    savedCfLinks: getSavedKitCurseForgeLinks(appDataRoot),
    favoriteIds: loadFavoriteIds(appDataRoot),
  });
}

function deletePreset(presetId, { appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const cleanId = path.basename(String(presetId || ""));
  const presetDir = path.join(paths.presetsDir, cleanId);
  if (!fs.existsSync(presetDir)) {
    throw new Error("Preset does not exist or is a read-only prepackaged starter.");
  }
  fs.rmSync(presetDir, { recursive: true, force: true });
  return { ok: true, id: cleanId };
}

function exportPresetZip(presetId, destZipPath, { envPaths = {}, appDataRoot = "" } = {}) {
  const found = findPresetDir(presetId, { envPaths, appDataRoot });
  if (!found) throw new Error(`Preset not found: ${presetId}`);
  const zip = new AdmZip();
  for (const name of fs.readdirSync(found.dir)) {
    const full = path.join(found.dir, name);
    if (fs.statSync(full).isFile()) {
      zip.addLocalFile(full);
    }
  }
  fs.mkdirSync(path.dirname(destZipPath), { recursive: true });
  zip.writeZip(destZipPath);
  return { ok: true, filePath: destZipPath };
}

function importPresetFile(filePath, { envPaths = {}, appDataRoot = "" } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const lower = filePath.toLowerCase();

  if (lower.endsWith(".zip")) {
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    const metaEntry = entries.find((e) => !e.isDirectory && path.basename(e.entryName).toLowerCase() === "preset.json");
    const buildEntry = entries.find((e) => !e.isDirectory && path.basename(e.entryName).toLowerCase() === "build.json");
    const jsonFallback = !buildEntry
      ? entries.find((e) => !e.isDirectory && e.entryName.toLowerCase().endsWith(".json"))
      : null;
    const rawBuildEntry = buildEntry || jsonFallback;
    if (!rawBuildEntry) {
      throw new Error("Preset archive does not contain a build.json file.");
    }
    const buildJson = JSON.parse(rawBuildEntry.getData().toString("utf8"));
    const meta = metaEntry ? JSON.parse(metaEntry.getData().toString("utf8")) : {};

    let imageDataUrl = "";
    const imgEntry = entries.find((e) =>
      !e.isDirectory && /\.(png|jpe?g|webp|svg)$/i.test(path.basename(e.entryName))
    );
    if (imgEntry) {
      const ext = path.extname(imgEntry.entryName).toLowerCase().replace(".", "");
      const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
      imageDataUrl = `data:${mime};base64,${imgEntry.getData().toString("base64")}`;
    }

    return savePreset(
      {
        name: meta.name || buildJson.name || path.basename(filePath).replace(/\.rsdwpreset\.zip$|\.zip$/i, ""),
        description: meta.description || "",
        author: meta.author || "Imported Preset",
        version: meta.version || "1.0.0",
        tags: meta.tags || ["Downloaded"],
        buildJson,
        imageDataUrl,
        requiredMods: meta.required_mods || buildJson.required_mods || [],
        downloaded: true,
        sourceOrigin: "imported",
      },
      { envPaths, appDataRoot }
    );
  }

  // Raw rsdwtools.buildings.v1 JSON file
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || raw.schema !== "rsdwtools.buildings.v1") {
    throw new Error("Unsupported file format. Choose a .rsdwpreset.zip or rsdwtools.buildings.v1 .json file.");
  }
  return savePreset(
    {
      name: raw.name || path.basename(filePath, path.extname(filePath)),
      description: `Imported from ${path.basename(filePath)}`,
      author: "Imported Build",
      version: "1.0.0",
      tags: ["Downloaded"],
      buildJson: raw,
      requiredMods: raw.required_mods || [],
      downloaded: true,
      sourceOrigin: "imported",
    },
    { envPaths, appDataRoot }
  );
}

module.exports = {
  PRESET_SCHEMA,
  normalizeRequiredMods,
  resolveBundledPresetsDir,
  loadFavoriteIds,
  toggleFavoriteId,
  listPresets,
  loadPresetBuild,
  savePreset,
  deletePreset,
  exportPresetZip,
  importPresetFile,
};
