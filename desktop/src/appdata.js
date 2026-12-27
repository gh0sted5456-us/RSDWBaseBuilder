const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { classifyPrivacyRegion, detectSystemPrivacyRegion } = require("./privacy-notices");

const DEFAULT_PERFORMANCE = {
  maxHeapMb: 4096, // 2048 | 4096 | 8192 | 16384
  hardwareAcceleration: "auto", // "auto" | "low-power" | "software"
  angleBackend: "auto", // "auto" | "d3d11" | "vulkan" | "gl" | "metal"
  antialias: true,
  pixelRatioCap: 2, // 1 | 1.5 | 2 | 0 (native)
  fpsLimit: 60, // 30 | 60 | 120 | 0 (uncapped)
  meshCacheLimit: 400, // 150 | 400 | 1000 | 0 (unlimited)
  pauseWhenUnfocused: true,
  reducedMotion: false,
};

const DEFAULT_CONFIG = {
  schema: "RSDWBaseBuilder.DesktopConfig.v1",
  offlineMode: false,
  onlineEnabled: true,
  lanDiscoverable: true,
  privacyRegion: "",
  privacyConsentVersion: "",
  privacyConsentUtc: "",
  autoCheckUpdates: true,
  gameInstallPath: "",
  gameInstallPaths: [], // Multi-install list: [{ path, label }]
  builderModsDir: "",
  extraKitFolders: [], // Generic building-kit / project folders: [{ path, label }]
  usmapPath: "",
  ue5EngineDir: "",
  ue5ProjectPath: "",
  lastVanillaSyncUtc: "",
  lastVanillaSyncVersion: "",
  profile: {
    displayName: "",
    nexusProfileUrl: "",
    discordUsername: "",
    youtubeUrl: "",
  },
  discordRichPresence: true,
  bridgePakMode: "auto", // "auto" | "settings_menu" | "standard"
  performance: { ...DEFAULT_PERFORMANCE },
};

function normalizeDirectoryList(entries, legacySingle = "") {
  const seen = new Set();
  const out = [];
  const pushOne = (item) => {
    if (!item) return;
    const rawPath = typeof item === "string" ? item : item.path;
    const cleaned = String(rawPath || "").trim();
    if (!cleaned) return;
    const key = path.resolve(cleaned).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const label =
      typeof item === "object" && item.label && String(item.label).trim()
        ? String(item.label).trim()
        : path.basename(cleaned) || cleaned;
    out.push({ path: cleaned, label });
  };
  if (Array.isArray(entries)) {
    for (const item of entries) pushOne(item);
  }
  if (legacySingle) pushOne(legacySingle);
  return out;
}

function normalizePerformanceConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const maxHeapMb = [2048, 4096, 8192, 16384].includes(Number(src.maxHeapMb))
    ? Number(src.maxHeapMb)
    : DEFAULT_PERFORMANCE.maxHeapMb;
  const hardwareAcceleration = ["auto", "low-power", "software"].includes(src.hardwareAcceleration)
    ? src.hardwareAcceleration
    : DEFAULT_PERFORMANCE.hardwareAcceleration;
  const angleBackend = ["auto", "d3d11", "vulkan", "gl", "metal"].includes(src.angleBackend)
    ? src.angleBackend
    : DEFAULT_PERFORMANCE.angleBackend;
  const pixelRatioCap = [0, 1, 1.5, 2].includes(Number(src.pixelRatioCap))
    ? Number(src.pixelRatioCap)
    : DEFAULT_PERFORMANCE.pixelRatioCap;
  const fpsLimit = [0, 30, 60, 120].includes(Number(src.fpsLimit))
    ? Number(src.fpsLimit)
    : DEFAULT_PERFORMANCE.fpsLimit;
  const meshCacheLimit = [0, 150, 400, 1000].includes(Number(src.meshCacheLimit))
    ? Number(src.meshCacheLimit)
    : DEFAULT_PERFORMANCE.meshCacheLimit;
  return {
    maxHeapMb,
    hardwareAcceleration,
    angleBackend,
    antialias: src.antialias === undefined ? DEFAULT_PERFORMANCE.antialias : Boolean(src.antialias),
    pixelRatioCap,
    fpsLimit,
    meshCacheLimit,
    pauseWhenUnfocused:
      src.pauseWhenUnfocused === undefined
        ? DEFAULT_PERFORMANCE.pauseWhenUnfocused
        : Boolean(src.pauseWhenUnfocused),
    reducedMotion: Boolean(src.reducedMotion),
  };
}

function hydrateConfig(raw) {
  const base = raw && typeof raw === "object" ? raw : {};
  const gameInstallPaths = normalizeDirectoryList(base.gameInstallPaths, base.gameInstallPath || "");
  const extraKitFolders = normalizeDirectoryList(base.extraKitFolders);
  const offlineMode =
    typeof base.offlineMode === "boolean"
      ? base.offlineMode
      : typeof base.onlineEnabled === "boolean"
        ? !base.onlineEnabled
        : DEFAULT_CONFIG.offlineMode;
  const onlineEnabled = !offlineMode;
  const privacyRegion = base.privacyRegion ? classifyPrivacyRegion(base.privacyRegion) : detectSystemPrivacyRegion();
  return {
    ...DEFAULT_CONFIG,
    ...base,
    offlineMode,
    onlineEnabled,
    lanDiscoverable: base.lanDiscoverable === undefined ? true : Boolean(base.lanDiscoverable),
    privacyRegion,
    gameInstallPath: base.gameInstallPath || gameInstallPaths[0]?.path || "",
    gameInstallPaths,
    extraKitFolders,
    profile: { ...DEFAULT_CONFIG.profile, ...(base.profile && typeof base.profile === "object" ? base.profile : {}) },
    performance: normalizePerformanceConfig(base.performance),
  };
}

function getAppDataRoot(overrideRoot = "") {
  if (overrideRoot) return path.resolve(overrideRoot);
  if (process.env.RSDW_APPDATA_DIR) return path.resolve(process.env.RSDW_APPDATA_DIR);
  const base =
    process.env.APPDATA ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config"));
  return path.join(base, "RSDWBaseBuilder");
}

function getPaths(overrideRoot = "") {
  const root = getAppDataRoot(overrideRoot);
  return {
    root,
    configFile: path.join(root, "config.json"),
    vanillaModelsDir: path.join(root, "vanilla-cache", "models"),
    vanillaArchiveDir: path.join(root, "vanilla-cache", "archive"),
    usmapDir: path.join(root, "usmap"),
    modsDir: path.join(root, "mods"),
    builderModsDir: path.join(root, "builder-mods"),
    modsRegistryFile: path.join(root, "mods", "registry.json"),
    presetsDir: path.join(root, "presets"),
    projectsDir: path.join(root, "projects"),
    stagingDir: path.join(root, "staging"),
  };
}

const ensuredRoots = new Set();
const configCache = new Map(); // configFile -> { mtimeMs, value }
const storageStatsCache = new Map(); // root -> { ts, value }
const STORAGE_STATS_TTL_MS = 45000;

function ensureAppDataDirs(overrideRoot = "") {
  const p = getPaths(overrideRoot);
  if (ensuredRoots.has(p.root) && fs.existsSync(p.configFile) && fs.existsSync(p.modsRegistryFile) && fs.existsSync(p.projectsDir)) {
    return p;
  }
  for (const dir of [
    p.root,
    p.vanillaModelsDir,
    p.vanillaArchiveDir,
    p.usmapDir,
    p.modsDir,
    p.builderModsDir,
    p.presetsDir,
    p.projectsDir,
    p.stagingDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const builderReadme = path.join(p.builderModsDir, "README.txt");
  if (!fs.existsSync(builderReadme)) {
    try {
      fs.writeFileSync(
        builderReadme,
        [
          "RSDW Base Builder — Standalone Builder Mods Folder",
          "==================================================",
          "Drop any RuneScape: Dragonwilds building mod here to use it directly inside",
          "RSDW Base Builder WITHOUT needing to install it in your live game directory:",
          "",
          "  - .pak / .utoc / .ucas mod trios (loose or inside a subfolder)",
          "  - RuneSchema mod folders (folder with mod.json + paks/ + buildings/)",
          "  - .rsdwbuilder.zip drop-in kits (auto-loaded with zero importing)",
          "",
          "Open Game & Paks -> Builder Mods in the app to scan, import, or sync.",
        ].join("\r\n") + "\r\n",
        "utf8"
      );
    } catch {}
  }
  if (!fs.existsSync(p.configFile)) {
    writeJsonAtomic(p.configFile, DEFAULT_CONFIG);
  }
  if (!fs.existsSync(p.modsRegistryFile)) {
    writeJsonAtomic(p.modsRegistryFile, {
      schema: "RSDWBaseBuilder.ModRegistry.v1",
      updated_at_utc: new Date().toISOString(),
      kits: [],
    });
  }
  ensuredRoots.add(p.root);
  return p;
}

function writeJsonAtomic(filePath, data, { compact = false } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const text = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2) + "\n";
  fs.writeFileSync(tmpPath, text, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function loadConfig(overrideRoot = "") {
  const p = ensureAppDataDirs(overrideRoot);
  // Apply one-time NSIS installer preferences (e.g. bridgePakMode chosen during Windows Setup)
  const installerPrefsPath = path.join(p.root, "installer-prefs.json");
  if (fs.existsSync(installerPrefsPath)) {
    try {
      const prefs = readJsonSafe(installerPrefsPath, null);
      if (prefs && typeof prefs === "object") {
        const curRaw = readJsonSafe(p.configFile, {});
        const patch = {};
        if (prefs.bridgePakMode && ["auto", "settings_menu", "standard"].includes(prefs.bridgePakMode)) {
          patch.bridgePakMode = prefs.bridgePakMode;
        }
        if (typeof prefs.onlineEnabled === "boolean") {
          patch.onlineEnabled = prefs.onlineEnabled;
          patch.offlineMode = !prefs.onlineEnabled;
        }
        if (typeof prefs.lanDiscoverable === "boolean") {
          patch.lanDiscoverable = prefs.lanDiscoverable;
        }
        if (typeof prefs.privacyRegion === "string" && prefs.privacyRegion.trim()) {
          patch.privacyRegion = classifyPrivacyRegion(prefs.privacyRegion);
        }
        if (typeof prefs.privacyConsentVersion === "string" && prefs.privacyConsentVersion.trim()) {
          patch.privacyConsentVersion = prefs.privacyConsentVersion.trim();
          patch.privacyConsentUtc = prefs.privacyConsentUtc || new Date().toISOString();
        }
        if (Object.keys(patch).length) {
          writeJsonAtomic(p.configFile, { ...DEFAULT_CONFIG, ...(curRaw || {}), ...patch });
          configCache.delete(p.configFile);
        }
      }
      fs.unlinkSync(installerPrefsPath);
    } catch {}
  }
  try {
    const stat = fs.statSync(p.configFile);
    const cached = configCache.get(p.configFile);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return { ...cached.value };
    }
    const raw = readJsonSafe(p.configFile, {});
    const merged = hydrateConfig(raw);
    configCache.set(p.configFile, { mtimeMs: stat.mtimeMs, value: merged });
    return { ...merged };
  } catch {
    const raw = readJsonSafe(p.configFile, {});
    return hydrateConfig(raw);
  }
}

function saveConfig(patch, overrideRoot = "") {
  const p = ensureAppDataDirs(overrideRoot);
  const current = loadConfig(overrideRoot);
  const nextRaw = { ...current, ...patch };
  if (patch && typeof patch.onlineEnabled === "boolean" && typeof patch.offlineMode !== "boolean") {
    nextRaw.offlineMode = !patch.onlineEnabled;
  } else if (patch && typeof patch.offlineMode === "boolean" && typeof patch.onlineEnabled !== "boolean") {
    nextRaw.onlineEnabled = !patch.offlineMode;
  }
  if (patch && patch.performance && typeof patch.performance === "object") {
    nextRaw.performance = normalizePerformanceConfig({ ...current.performance, ...patch.performance });
  }
  if (patch && patch.profile && typeof patch.profile === "object") {
    nextRaw.profile = { ...current.profile, ...patch.profile };
  }
  if (patch && Array.isArray(patch.gameInstallPaths)) {
    nextRaw.gameInstallPaths = normalizeDirectoryList(patch.gameInstallPaths);
    nextRaw.gameInstallPath = nextRaw.gameInstallPaths[0]?.path || "";
  } else if (patch && typeof patch.gameInstallPath === "string" && patch.gameInstallPath.trim()) {
    nextRaw.gameInstallPaths = normalizeDirectoryList(current.gameInstallPaths, patch.gameInstallPath);
  }
  if (patch && Array.isArray(patch.extraKitFolders)) {
    nextRaw.extraKitFolders = normalizeDirectoryList(patch.extraKitFolders);
  }
  const next = hydrateConfig(nextRaw);
  writeJsonAtomic(p.configFile, next);
  try {
    const stat = fs.statSync(p.configFile);
    configCache.set(p.configFile, { mtimeMs: stat.mtimeMs, value: next });
  } catch {
    configCache.delete(p.configFile);
  }
  return { ...next };
}

function sha256Buffer(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(65536);
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function directoryStats(dirPath) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(dirPath)) return { files, bytes };
  const stack = [dirPath];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        files += 1;
        try {
          bytes += fs.statSync(full).size;
        } catch {}
      }
    }
  }
  return { files, bytes };
}

function invalidateStorageStatsCache(overrideRoot = "") {
  if (overrideRoot) {
    storageStatsCache.delete(getAppDataRoot(overrideRoot));
  } else {
    storageStatsCache.clear();
  }
}

function getStorageStats(overrideRoot = "", { force = false } = {}) {
  const p = ensureAppDataDirs(overrideRoot);
  const hit = storageStatsCache.get(p.root);
  if (!force && hit && Date.now() - hit.ts < STORAGE_STATS_TTL_MS) {
    return hit.value;
  }
  const vanillaModels = directoryStats(p.vanillaModelsDir);
  const vanillaArchive = directoryStats(p.vanillaArchiveDir);
  const mods = directoryStats(p.modsDir);
  const value = {
    appDataRoot: p.root,
    vanillaModels,
    vanillaArchive,
    mods,
    totalBytes: vanillaModels.bytes + vanillaArchive.bytes + mods.bytes,
  };
  storageStatsCache.set(p.root, { ts: Date.now(), value });
  return value;
}

function getActiveBuilderModsDir(overrideRoot = "") {
  const p = ensureAppDataDirs(overrideRoot);
  try {
    const cfg = loadConfig(overrideRoot);
    if (cfg.builderModsDir && fs.existsSync(cfg.builderModsDir) && fs.statSync(cfg.builderModsDir).isDirectory()) {
      return path.resolve(cfg.builderModsDir);
    }
  } catch {}
  return p.builderModsDir;
}

function slugifyId(input, fallback = "custom-kit") {
  const cleaned = String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

module.exports = {
  DEFAULT_CONFIG,
  getAppDataRoot,
  getPaths,
  getActiveBuilderModsDir,
  ensureAppDataDirs,
  writeJsonAtomic,
  readJsonSafe,
  loadConfig,
  saveConfig,
  sha256Buffer,
  sha256File,
  directoryStats,
  getStorageStats,
  invalidateStorageStatsCache,
  slugifyId,
};
