const fs = require("node:fs");
const path = require("node:path");
const { ensureAppDataDirs, readJsonSafe, writeJsonAtomic } = require("./appdata");
const { normalizeRequiredMods, loadFavoriteIds } = require("./presets");

function sanitizeProjectId(value) {
  const cleaned = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || `project-${Date.now()}`;
}

function parseDataUrlImage(dataUrl) {
  const m = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
  return { ext, buffer: Buffer.from(m[2], "base64") };
}

function summarizeProjectPayload(document, buildJson = null) {
  const doc = document && typeof document === "object" ? document : null;
  const b = buildJson && typeof buildJson === "object" ? buildJson : null;

  let pieceCount = 0;
  let mode = "free";
  let requiredMods = [];

  if (doc) {
    if (doc.mode === "world" || doc.workspace_mode === "world" || doc.world?.active) {
      mode = "world";
    }
    if (Array.isArray(doc.build?.placements)) {
      pieceCount = doc.build.placements.length;
    } else if (Array.isArray(doc.placements)) {
      pieceCount = doc.placements.length;
    } else if (Array.isArray(doc.pieces)) {
      pieceCount = doc.pieces.length + (Array.isArray(doc.items) ? doc.items.length : 0) + (Array.isArray(doc.actors) ? doc.actors.length : 0);
    }
    if (Array.isArray(doc.required_mods) && doc.required_mods.length) {
      requiredMods = normalizeRequiredMods(doc.required_mods);
    }
  }

  if (b) {
    const bCount =
      (Array.isArray(b.pieces) ? b.pieces.length : Number(b.count || 0)) +
      (Array.isArray(b.items) ? b.items.length : Number(b.item_count || 0)) +
      (Array.isArray(b.actors) ? b.actors.length : 0);
    if (bCount > pieceCount) pieceCount = bCount;
    if (!requiredMods.length && Array.isArray(b.required_mods) && b.required_mods.length) {
      requiredMods = normalizeRequiredMods(b.required_mods);
    }
  }

  return {
    piece_count: pieceCount,
    mode,
    required_mods: requiredMods,
    is_modded: requiredMods.length > 0,
  };
}

function projectCoverUrl(projectId, coverFile) {
  if (!coverFile) return "";
  return `/projects-data/${encodeURIComponent(projectId)}/${encodeURIComponent(coverFile)}`;
}

const looseProjectCache = new Map(); // filePath -> { size, mtimeMs, meta }

function readLooseProjectFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const cached = looseProjectCache.get(filePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return cached.meta;
    }
    const raw = readJsonSafe(filePath, null);
    if (!raw || typeof raw !== "object") return null;
    if (raw.schema === "RSDWBaseBuilder.PropProject.v1") return null;
    const base = path.basename(filePath, ".json").replace(/\.rsdwproject$/i, "");
    const id = `file__${sanitizeProjectId(base)}`;
    const summary = summarizeProjectPayload(raw);
    const name = String(raw.name || raw.build?.build_name || base).trim() || base;
    const meta = {
      schema: "RSDWBaseBuilder.ProjectMeta.v1",
      id,
      name,
      description: String(raw.description || "").trim(),
      mode: summary.mode,
      piece_count: summary.piece_count,
      required_mods: summary.required_mods,
      is_modded: summary.is_modded,
      cover_file: "",
      cover_url: "",
      source_path: filePath,
      loose_file: true,
      created_at_utc: stat.birthtime ? stat.birthtime.toISOString() : stat.mtime.toISOString(),
      updated_at_utc: stat.mtime.toISOString(),
    };
    looseProjectCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, meta });
    return meta;
  } catch {
    return null;
  }
}

function listProjects({ appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const dir = paths.projectsDir;
  if (!fs.existsSync(dir)) return [];

  const favoriteIds = loadFavoriteIds(appDataRoot);
  const out = [];
  const seenIds = new Set();

  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()));
  for (const ent of entries) {
    if (ent.isDirectory()) {
      const projDir = path.join(dir, ent.name);
      const metaPath = path.join(projDir, "meta.json");
      const docPath = path.join(projDir, "project.json");
      if (!fs.existsSync(metaPath) && !fs.existsSync(docPath)) continue;
      const meta = readJsonSafe(metaPath, null);
      if (meta && meta.id) {
        const id = String(meta.id);
        seenIds.add(id);
        const coverFile = meta.cover_file && fs.existsSync(path.join(projDir, meta.cover_file)) ? meta.cover_file : "";
        out.push({
          ...meta,
          id,
          favorite: favoriteIds.has(id) || Boolean(meta.favorite),
          downloaded: Boolean(meta.downloaded),
          cover_file: coverFile,
          cover_url: coverFile ? `${projectCoverUrl(id, coverFile)}?t=${Date.parse(meta.updated_at_utc || "") || 0}` : "",
          loose_file: false,
        });
      }
    } else if (ent.isFile() && /\.json$/i.test(ent.name)) {
      const loose = readLooseProjectFile(path.join(dir, ent.name));
      const baseSlug = loose ? loose.id.replace(/^file__/, "") : "";
      if (loose && !seenIds.has(loose.id) && !seenIds.has(baseSlug)) {
        seenIds.add(loose.id);
        out.push({
          ...loose,
          favorite: favoriteIds.has(loose.id),
          downloaded: false,
        });
      }
    }
  }

  out.sort((a, b) => String(b.updated_at_utc || "").localeCompare(String(a.updated_at_utc || "")));
  return out;
}

function resolveProjectLocation(projectId, { appDataRoot = "" } = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const id = String(projectId || "").trim();
  if (!id) throw new Error("Project ID is required.");

  if (id.startsWith("file__")) {
    const all = listProjects({ appDataRoot });
    const found = all.find((p) => p.id === id && p.loose_file && p.source_path);
    if (!found) throw new Error(`Project "${id}" was not found.`);
    return { loose: true, filePath: found.source_path, meta: found };
  }

  const safe = sanitizeProjectId(id);
  const projDir = path.join(paths.projectsDir, safe);
  const metaPath = path.join(projDir, "meta.json");
  const docPath = path.join(projDir, "project.json");
  if (!fs.existsSync(projDir) || (!fs.existsSync(metaPath) && !fs.existsSync(docPath))) {
    throw new Error(`Project "${id}" was not found.`);
  }
  const meta = readJsonSafe(metaPath, null);
  return { loose: false, projDir, metaPath, docPath, buildPath: path.join(projDir, "build.json"), meta };
}

function getProject(projectId, { appDataRoot = "" } = {}) {
  const loc = resolveProjectLocation(projectId, { appDataRoot });
  if (loc.loose) {
    const document = readJsonSafe(loc.filePath, null);
    if (!document) throw new Error("Failed to read project JSON file.");
    const kind = document.schema === "rsdwtools.buildings.v1" ? "build" : "project";
    return { project: loc.meta, kind, document, buildJson: kind === "build" ? document : null };
  }
  const document = readJsonSafe(loc.docPath, null);
  const buildJson = fs.existsSync(loc.buildPath) ? readJsonSafe(loc.buildPath, null) : null;
  if (!document && !buildJson) throw new Error(`Project "${projectId}" has no saved data.`);
  const kind = document && document.schema !== "rsdwtools.buildings.v1" ? "project" : "build";
  const coverFile = loc.meta?.cover_file && fs.existsSync(path.join(loc.projDir, loc.meta.cover_file)) ? loc.meta.cover_file : "";
  return {
    project: {
      ...loc.meta,
      cover_file: coverFile,
      cover_url: coverFile ? projectCoverUrl(loc.meta.id, coverFile) : "",
    },
    kind,
    document: document || buildJson,
    buildJson: buildJson || (document?.schema === "rsdwtools.buildings.v1" ? document : null),
  };
}

function saveProject(
  {
    id = "",
    name = "Untitled Project",
    description = "",
    document = null,
    buildJson = null,
    imageDataUrl = "",
    sourcePath = "",
    requiredMods = null,
    pieceCount = null,
    mode = "",
  } = {},
  { appDataRoot = "" } = {}
) {
  const paths = ensureAppDataDirs(appDataRoot);
  const cleanName = String(name || "").trim() || "Untitled Project";

  // Resolve target ID (never reuse a loose file__ id — promote into a managed project folder)
  let projectId = id && !String(id).startsWith("file__") ? sanitizeProjectId(id) : "";
  let existingMeta = null;
  if (projectId) {
    const existingMetaPath = path.join(paths.projectsDir, projectId, "meta.json");
    if (fs.existsSync(existingMetaPath)) {
      existingMeta = readJsonSafe(existingMetaPath, null);
    }
  } else {
    const base = sanitizeProjectId(cleanName);
    projectId = base;
    let suffix = 2;
    while (fs.existsSync(path.join(paths.projectsDir, projectId))) {
      projectId = `${base}-${suffix++}`;
    }
  }

  const projDir = path.join(paths.projectsDir, projectId);
  fs.mkdirSync(projDir, { recursive: true });

  const now = new Date().toISOString();
  const docPath = path.join(projDir, "project.json");
  const buildPath = path.join(projDir, "build.json");

  let savedDoc = document;
  if (savedDoc && typeof savedDoc === "object") {
    writeJsonAtomic(docPath, savedDoc, { compact: true });
  } else if (fs.existsSync(docPath)) {
    savedDoc = readJsonSafe(docPath, null);
  }

  let savedBuild = buildJson;
  if (savedBuild && typeof savedBuild === "object") {
    writeJsonAtomic(buildPath, savedBuild, { compact: true });
  } else if (fs.existsSync(buildPath)) {
    savedBuild = readJsonSafe(buildPath, null);
  }

  // Fallback if only buildJson was supplied
  if (!savedDoc && savedBuild) {
    savedDoc = savedBuild;
    writeJsonAtomic(docPath, savedBuild, { compact: true });
  }

  let coverFile = existingMeta?.cover_file || "";
  const parsedImg = parseDataUrlImage(imageDataUrl);
  if (parsedImg) {
    // Remove previous cover if extension changed
    if (coverFile && coverFile !== `cover.${parsedImg.ext}`) {
      try {
        fs.unlinkSync(path.join(projDir, coverFile));
      } catch {}
    }
    coverFile = `cover.${parsedImg.ext}`;
    fs.writeFileSync(path.join(projDir, coverFile), parsedImg.buffer);
  }

  const summary = summarizeProjectPayload(savedDoc, savedBuild);
  const finalMods = Array.isArray(requiredMods) ? normalizeRequiredMods(requiredMods) : summary.required_mods;
  const hasExplicitCount = pieceCount !== null && pieceCount !== undefined && Number.isFinite(Number(pieceCount)) && Number(pieceCount) >= 0;
  const finalPieceCount = hasExplicitCount ? Number(pieceCount) : summary.piece_count;
  const finalMode = mode === "world" || mode === "free" ? mode : summary.mode;

  const meta = {
    schema: "RSDWBaseBuilder.ProjectMeta.v1",
    id: projectId,
    name: cleanName,
    description: String(description ?? existingMeta?.description ?? "").trim(),
    mode: finalMode,
    piece_count: finalPieceCount,
    required_mods: finalMods,
    is_modded: finalMods.length > 0,
    cover_file: coverFile,
    source_path: String(sourcePath || existingMeta?.source_path || ""),
    created_at_utc: existingMeta?.created_at_utc || now,
    updated_at_utc: now,
  };
  writeJsonAtomic(path.join(projDir, "meta.json"), meta);

  return {
    ...meta,
    cover_url: coverFile ? `${projectCoverUrl(projectId, coverFile)}?t=${Date.parse(now)}` : "",
    loose_file: false,
  };
}

function duplicateProject(projectId, { name = "" } = {}, { appDataRoot = "" } = {}) {
  const loaded = getProject(projectId, { appDataRoot });
  const srcMeta = loaded.project;
  const newName = String(name || "").trim() || `${srcMeta.name} (Copy)`;
  const paths = ensureAppDataDirs(appDataRoot);

  // Copy image data URL if cover exists on disk
  let imageDataUrl = "";
  if (!srcMeta.loose_file && srcMeta.cover_file) {
    const coverPath = path.join(paths.projectsDir, sanitizeProjectId(srcMeta.id), srcMeta.cover_file);
    if (fs.existsSync(coverPath)) {
      const ext = path.extname(coverPath).toLowerCase().replace(".", "") || "png";
      const mime = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
      imageDataUrl = `data:${mime};base64,${fs.readFileSync(coverPath).toString("base64")}`;
    }
  }

  // Deep-clone document and update internal build name if present
  const docClone = loaded.document ? JSON.parse(JSON.stringify(loaded.document)) : null;
  if (docClone) {
    if (docClone.build && typeof docClone.build === "object") docClone.build.build_name = newName;
    if (typeof docClone.name === "string") docClone.name = newName;
  }
  const buildClone = loaded.buildJson ? JSON.parse(JSON.stringify(loaded.buildJson)) : null;
  if (buildClone && typeof buildClone.name === "string") buildClone.name = newName;

  return saveProject(
    {
      id: "",
      name: newName,
      description: srcMeta.description || "",
      document: docClone,
      buildJson: buildClone,
      imageDataUrl,
      requiredMods: srcMeta.required_mods || [],
      pieceCount: srcMeta.piece_count,
      mode: srcMeta.mode || "free",
    },
    { appDataRoot }
  );
}

function renameProject(projectId, { name = "", description = null } = {}, { appDataRoot = "" } = {}) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Project name cannot be empty.");
  const loc = resolveProjectLocation(projectId, { appDataRoot });
  if (loc.loose) {
    // Promote loose file into a managed project folder with the new name
    const loaded = getProject(projectId, { appDataRoot });
    const saved = saveProject(
      {
        id: "",
        name: cleanName,
        description: description !== null ? String(description) : loaded.project.description || "",
        document: loaded.document,
        buildJson: loaded.buildJson,
        sourcePath: loc.filePath,
        requiredMods: loaded.project.required_mods,
        pieceCount: loaded.project.piece_count,
        mode: loaded.project.mode,
      },
      { appDataRoot }
    );
    try {
      fs.unlinkSync(loc.filePath);
    } catch {}
    return saved;
  }

  const now = new Date().toISOString();
  const nextMeta = {
    ...loc.meta,
    name: cleanName,
    description: description !== null ? String(description).trim() : String(loc.meta?.description || ""),
    updated_at_utc: now,
  };
  writeJsonAtomic(loc.metaPath, nextMeta);

  // Keep internal document name aligned
  const doc = readJsonSafe(loc.docPath, null);
  if (doc && typeof doc === "object") {
    if (doc.build && typeof doc.build === "object") doc.build.build_name = cleanName;
    if (typeof doc.name === "string") doc.name = cleanName;
    writeJsonAtomic(loc.docPath, doc, { compact: true });
  }
  if (fs.existsSync(loc.buildPath)) {
    const bj = readJsonSafe(loc.buildPath, null);
    if (bj && typeof bj === "object") {
      bj.name = cleanName;
      writeJsonAtomic(loc.buildPath, bj, { compact: true });
    }
  }

  return {
    ...nextMeta,
    cover_url: nextMeta.cover_file ? `${projectCoverUrl(nextMeta.id, nextMeta.cover_file)}?t=${Date.parse(now)}` : "",
    loose_file: false,
  };
}

function deleteProject(projectId, { appDataRoot = "" } = {}) {
  const loc = resolveProjectLocation(projectId, { appDataRoot });
  if (loc.loose) {
    looseProjectCache.delete(loc.filePath);
    fs.unlinkSync(loc.filePath);
    return { ok: true, id: projectId };
  }
  fs.rmSync(loc.projDir, { recursive: true, force: true });
  return { ok: true, id: projectId };
}

function exportProjectToFile(projectId, outPath, { format = "project", appDataRoot = "" } = {}) {
  const loaded = getProject(projectId, { appDataRoot });
  const payload = format === "build" && loaded.buildJson ? loaded.buildJson : loaded.document || loaded.buildJson;
  if (!payload) throw new Error("Nothing to export for this project.");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return {
    filePath: outPath,
    format,
    name: loaded.project.name,
    piece_count: loaded.project.piece_count,
  };
}

module.exports = {
  sanitizeProjectId,
  listProjects,
  getProject,
  saveProject,
  duplicateProject,
  renameProject,
  deleteProject,
  exportProjectToFile,
};
