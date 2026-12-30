const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme } = require("electron");
const {
  ensureAppDataDirs,
  getActiveBuilderModsDir,
  getActiveWorkspaceProfile,
  listWorkspaceProfiles,
  createWorkspaceProfile,
  setActiveWorkspaceProfile,
  updateWorkspaceProfile,
  resetWorkspaceProfile,
  deleteWorkspaceProfile,
  loadConfig,
  saveConfig,
  getStorageStats,
  invalidateStorageStatsCache,
  readJsonSafe,
  writeJsonAtomic,
} = require("./appdata");
const {
  listInstalledKits,
  setKitEnabled,
  removeKit,
  updatePieceMetadata,
  applyKitNexusMetadata,
  applyKitCurseForgeMetadata,
  getKitUeMountHints,
  invalidateMergedCatalogCache,
  analyzeProfileImpact,
  promoteKitToMain,
  exportKitZip,
} = require("./mod-diff");
const { loadDropInZipKits, setDropInZipEnabled } = require("./zip-kits");
const {
  listOptionalSupportPacks,
  installOptionalSupportPack,
  removeOptionalSupportPack,
  saveSupportPackModderZip,
  readSupportPackMeasurements,
} = require("./support-paks");
const {
  detectGameInstalls,
  inspectGameInstall,
  scanBuilderModsDirectory,
  resolveKitSourceInGame,
  resolveMissingModsInGame,
  isStaleStagingPath,
} = require("./game-detector");
const {
  importModSource,
  findUeExtractorExecutable,
  findUsmapFile,
} = require("./importers");
const { createOfflineServer } = require("./offline-server");
const { computeLoadedVsCachedPaksDiff, COMPANION_API_VERSION } = require("./companion-api");
const { ensureWorldMapTexturesExtracted, invalidateWorldMapCache } = require("./world-map");
const {
  listWorldSaves,
  readWorldSaveBuildings,
  implantBuildIntoWorldSave,
  removeBuildingsFromWorldSave,
  getDefaultSaveGamesDir,
} = require("./world-save");
const { createUpdateManager } = require("./updater");
const { checkCompanionUpdate, downloadAndInstallCompanionUpdate, resolveBestCompanionSource } = require("./companion-updater");
const { getForkChangelog } = require("./github-changelog");
const {
  listRsdwBuildsCatalog,
  loadRsdwBuildBlueprint,
  downloadRsdwBuildToLibrary,
  packageRsdwBuildsSubmission,
} = require("./rsdwbuilds");
const {
  listProjects,
  getProject,
  saveProject,
  duplicateProject,
  renameProject,
  deleteProject,
  exportProjectToFile,
} = require("./projects");
const { createDiscordRpcManager } = require("./discord-rpc");
const {
  CoopHostServer,
  CoopLanScanner,
  CoopLanPresence,
  CoopGuestClient,
  DEFAULT_COOP_PORT,
  parseCoopAddress,
  getLocalLanAddresses,
  guessDefaultGateway,
  detectPublicIp,
  testCoopEndpoint,
  downloadCoopKitZip,
} = require("./coop-engine");
const { getPlatformInfo } = require("./platform-info");
const { PRIVACY_NOTICES, getPrivacyNotice } = require("./privacy-notices");
const {
  NATIVE_BRIDGE_URL,
  normalizeBridgePakMode,
  getUe4ssBridgeInstallStatus,
  installUe4ssBridgeMod,
  syncInstalledBridgeMods,
  uninstallUe4ssBridgeMod,
  readLiveBridgeState,
  readLiveBridgeStateAsync,
  getBridgeHealthReport,
  verifyBuildModMounts,
  sendSpawnBuildCommand,
  sendCaptureNearbyCommand,
  readCapturedBuildJson,
  sendDeleteGhostsCommand,
  sendClearPropsCommand,
  sendPurgeAreaCommand,
  sendRetryFailedCommand,
  sendCancelBridgeCommand,
} = require("./game-bridge");
const {
  resolveBundledPresetsDir,
  loadFavoriteIds,
  toggleFavoriteId,
  listPresets,
  loadPresetBuild,
  savePreset,
  deletePreset,
  exportPresetZip,
  importPresetFile,
} = require("./presets");
const {
  searchNexusMods,
  getNexusModById,
  autoResolveKitNexus,
  listNexusCategoryMods,
  saveKitNexusLink,
} = require("./nexus");
const {
  searchCurseForgeMods,
  getCurseForgeMod,
  saveKitCurseForgeLink,
  getSavedKitCurseForgeLinks,
  readCurseForgeMetaFromDir,
} = require("./curseforge");
const { writeRuneSchemaModExport, packageRuneSchemaModZip, sanitizeModId } = require("./runeschema-export");
const { detectUe5Environments, validateUe5EngineDir, runUe5CookForRuneSchemaMod } = require("./ue5-cooker");
const { loadUsmapBuildingSchema } = require("./usmap-schema");

const DEFAULT_BRIDGE_PORT = 47832;

// Apply saved RAM / GPU / ANGLE renderer switches BEFORE Electron initializes Chromium!
const bootPerformanceSnapshot = (() => {
  try {
    const bootCfg = loadConfig();
    const perf = bootCfg?.performance || {};
    const maxHeapMb = Number(perf.maxHeapMb) || 4096;
    if (maxHeapMb >= 1024 && maxHeapMb <= 32768) {
      app.commandLine.appendSwitch("js-flags", `--max-old-space-size=${maxHeapMb}`);
    }
    if (perf.hardwareAcceleration === "software") {
      app.disableHardwareAcceleration();
    } else if (perf.hardwareAcceleration === "low-power") {
      app.commandLine.appendSwitch("force_low_power_gpu");
    }
    if (perf.angleBackend && perf.angleBackend !== "auto") {
      app.commandLine.appendSwitch("use-angle", String(perf.angleBackend));
    }
    return {
      maxHeapMb,
      hardwareAcceleration: perf.hardwareAcceleration || "auto",
      angleBackend: perf.angleBackend || "auto",
      antialias: perf.antialias !== false,
    };
  } catch {
    return { maxHeapMb: 4096, hardwareAcceleration: "auto", angleBackend: "auto", antialias: true };
  }
})();

let mainWindow = null;
let splashWindow = null;
let offlineServer = null;
let serverInfo = null;
let updateManager = null;
let discordRpc = null;
let coopHost = null;
let coopGuest = null;
let coopLanScanner = null;
let coopLanPresence = null;
let vanillaSyncAbort = null;
let rendererBridgeReady = false;
let bridgeFilePath = "";
const pendingBridgeRpcs = new Map();
let cachedGameInstalls = null;
let cachedGameInstallsAt = 0;
let cachedGameInstallsKey = "";

function getCachedGameInstalls(customPath = "", { force = false } = {}) {
  const cfg = loadConfig();
  const savedPaths = Array.isArray(cfg.gameInstallPaths) ? cfg.gameInstallPaths : [];
  const list = [];
  if (Array.isArray(customPath)) list.push(...customPath);
  else if (customPath) list.push(customPath);
  list.push(...savedPaths);
  const key = JSON.stringify(list);
  if (!force && cachedGameInstalls && cachedGameInstallsKey === key && Date.now() - cachedGameInstallsAt < 30000) {
    return cachedGameInstalls;
  }
  const found = detectGameInstalls(list);
  cachedGameInstalls = found;
  cachedGameInstallsKey = key;
  cachedGameInstallsAt = Date.now();
  return found;
}

function invalidateGameInstallsCache() {
  cachedGameInstalls = null;
  cachedGameInstallsAt = 0;
  invalidateWorldMapCache();
}

function getEffectiveBridgeEnvPaths(baseEnv) {
  try {
    const best = resolveBestCompanionSource(baseEnv);
    if (best?.isCachedOverride && best.dir) {
      return {
        ...baseEnv,
        overrideBridgeModDir: best.dir,
        ...(best.pakDir ? { overrideBridgePakDir: best.pakDir } : {}),
      };
    }
  } catch {}
  return baseEnv;
}

function resolvePaths() {
  const isPackaged = app.isPackaged;
  const repoRoot = isPackaged ? "" : path.resolve(__dirname, "..", "..");
  const resourcesPath = isPackaged ? process.resourcesPath : "";
  const websiteDir = isPackaged
    ? path.join(process.resourcesPath, "website")
    : path.join(repoRoot, "website");
  const mcpServerPath = isPackaged
    ? path.join(process.resourcesPath, "mcp", "rsdw-builder-mcp.mjs")
    : path.join(repoRoot, "desktop", "mcp", "rsdw-builder-mcp.mjs");
  const siblingRepoRoot = isPackaged ? "" : path.resolve(repoRoot, "..");
  return { isPackaged, repoRoot, resourcesPath, websiteDir, mcpServerPath, siblingRepoRoot };
}

function sendToRenderer(channel, payload) {
  if (channel === "rsdw:mods-changed") {
    invalidateStorageStatsCache();
    offlineServer?.invalidateCatalogCache?.();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function ensureLanPresenceStarted() {
  if (coopLanPresence) return coopLanPresence;
  const cfg = loadConfig();
  const presence = new CoopLanPresence({
    builderName: cfg.profile?.displayName || "Builder",
    appVersion: app.getVersion(),
    discoverable: cfg.lanDiscoverable !== false,
    getHostSummary: () => (coopHost ? coopHost.getRoomSummary() : null),
  });
  presence.on("update", (snap) => {
    sendToRenderer("rsdw:coop-lan-state", snap);
    sendToRenderer("rsdw:coop-lan-rooms", snap.rooms || []);
  });
  presence.on("invite", (invite) => {
    sendToRenderer("rsdw:coop-lan-invite", invite);
  });
  coopLanPresence = presence;
  await presence.start().catch(() => {});
  return presence;
}

function invokeRendererBridgeRpc(method, params = {}, timeoutMs = 45000) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return Promise.reject(new Error("RSDW Base Builder window is not open."));
  }
  if (!rendererBridgeReady || mainWindow.webContents.isLoadingMainFrame()) {
    return Promise.reject(new Error("RSDW Base Builder is still initializing; retry shortly."));
  }
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingBridgeRpcs.delete(requestId);
      reject(new Error(`Bridge RPC "${method}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    pendingBridgeRpcs.set(requestId, { resolve, reject, timer });
    mainWindow.webContents.send("rsdw:bridge-rpc", { requestId, method, params });
  });
}

let companionApiFilePath = "";

function writeLibraryPathsFile(appDataRoot, bundledPresetsDir = "") {
  try {
    writeJsonAtomic(path.join(appDataRoot, "library-paths.json"), {
      schema: "RSDWBaseBuilder.LibraryPaths.v1",
      appDataRoot,
      bundledPresetsDir: bundledPresetsDir || "",
      appVersion: app.getVersion(),
      updatedAtUtc: new Date().toISOString(),
    });
  } catch {}
}

function writeBridgeDiscoveryFile(appDataRoot, info, bundledPresetsDir = "") {
  bridgeFilePath = path.join(appDataRoot, "bridge.json");
  companionApiFilePath = path.join(appDataRoot, "companion-api.json");
  const nowUtc = new Date().toISOString();
  writeLibraryPathsFile(appDataRoot, bundledPresetsDir);
  writeJsonAtomic(bridgeFilePath, {
    schema: "RSDWBaseBuilder.McpBridge.v1",
    url: info.url,
    port: info.port,
    pid: process.pid,
    appVersion: app.getVersion(),
    startedAtUtc: nowUtc,
  });
  writeJsonAtomic(companionApiFilePath, {
    schema: "RSDWBaseBuilder.CompanionApi.v1",
    apiVersion: COMPANION_API_VERSION,
    url: info.url,
    companionApiUrl: `${info.url}/api/companion/v1`,
    nativeBridgeUrl: NATIVE_BRIDGE_URL,
    bundledPresetsDir: bundledPresetsDir || "",
    port: info.port,
    pid: process.pid,
    appVersion: app.getVersion(),
    startedAtUtc: nowUtc,
  });
}

function removeBridgeDiscoveryFile() {
  for (const fp of [bridgeFilePath, companionApiFilePath]) {
    try {
      if (fp && fs.existsSync(fp)) {
        const current = readJsonSafe(fp, null);
        if (!current || current.pid === process.pid) {
          fs.unlinkSync(fp);
        }
      }
    } catch {}
  }
}

async function runCompanionPaksSync({ modNames = [], pakPaths = [], autoDiscoverMissing = true, envPaths = {} } = {}) {
  const cfg = loadConfig();
  const installs = getCachedGameInstalls(cfg.gameInstallPath || "", { force: true });
  const fallbackGameInfo = installs[0] || null;
  const diff = await computeLoadedVsCachedPaksDiff({ envPaths });

  const requestedKeys = new Set(
    (Array.isArray(modNames) ? modNames : [])
      .map((s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, ""))
      .filter(Boolean)
  );

  const targets = [];
  const seenSrc = new Set();

  for (const p of Array.isArray(pakPaths) ? pakPaths : []) {
    const clean = String(p || "").trim();
    if (clean && fs.existsSync(clean) && !seenSrc.has(clean.toLowerCase())) {
      seenSrc.add(clean.toLowerCase());
      targets.push({ name: path.basename(clean), sourcePath: clean });
    }
  }

  const candidateList = requestedKeys.size
    ? diff.loadedGameMods.filter((m) => {
        const k1 = String(m.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
        const k2 = String(m.mountRoot || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
        return requestedKeys.has(k1) || requestedKeys.has(k2);
      })
    : autoDiscoverMissing
      ? diff.missingInProgram
      : [];

  for (const c of candidateList) {
    if (c.sourcePath && fs.existsSync(c.sourcePath) && !seenSrc.has(c.sourcePath.toLowerCase())) {
      seenSrc.add(c.sourcePath.toLowerCase());
      targets.push({ name: c.name, sourcePath: c.sourcePath, kitId: c.cachedKitId || "" });
    }
  }

  const imported = [];
  const failed = [];
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i];
    try {
      sendToRenderer("rsdw:import-progress", {
        phase: "extract",
        percent: Math.round(((i + 0.15) / Math.max(1, targets.length)) * 90),
        kitName: t.name,
        message: `[Settings Menu Sync ${i + 1}/${targets.length}] Pulling "${t.name}" from game…`,
      });
      const result = await importModSource({
        inputPath: t.sourcePath,
        kitId: t.kitId || "",
        kitName: t.name,
        dryRun: false,
        includeVanilla: false,
        usmapPath: cfg.usmapPath || fallbackGameInfo?.usmapFile || "",
        vanillaPaksDir: fallbackGameInfo?.paksDir || "",
        resourcesPath: envPaths.resourcesPath,
        repoRoot: envPaths.repoRoot,
      });
      if (result?.applied) {
        imported.push({
          kitId: result.diff?.kitId || t.kitId || t.name,
          name: result.diff?.kitName || t.name,
          pieceCount: result.diff?.totalAfter || result.diff?.added?.length || 0,
        });
        sendToRenderer("rsdw:mods-changed", { reason: "companion-sync", kitId: result.diff?.kitId });
      }
    } catch (err) {
      failed.push({ name: t.name, sourcePath: t.sourcePath, error: err?.message || String(err) });
    }
  }
  if (targets.length) {
    sendToRenderer("rsdw:import-progress", {
      phase: "done",
      percent: 100,
      message: `Synced ${imported.length} mod(s) from game${failed.length ? ` (${failed.length} failed)` : ""}.`,
    });
  }
  return {
    imported,
    failed,
    alreadyCached: diff.synced.map((s) => s.name),
    totalRequested: targets.length,
    message: targets.length
      ? `Synced ${imported.length}/${targets.length} game mod(s) into RSDW Base Builder.`
      : "All loaded game mods are already cached in RSDW Base Builder.",
  };
}

function registerIpcHandlers(envPaths) {
  const appDataPaths = ensureAppDataDirs();
  const bundledPresetsDir = resolveBundledPresetsDir(envPaths);
  writeLibraryPathsFile(appDataPaths.root, bundledPresetsDir);

  ipcMain.on("rsdw:bridge-ready", () => {
    rendererBridgeReady = true;
    if (serverInfo && !process.argv.includes("--smoke-test")) {
      writeBridgeDiscoveryFile(appDataPaths.root, serverInfo, bundledPresetsDir);
    }
  });

  ipcMain.on("rsdw:bridge-rpc-reply", (_evt, payload) => {
    const entry = pendingBridgeRpcs.get(payload?.requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingBridgeRpcs.delete(payload.requestId);
    if (payload.ok) entry.resolve(payload.result);
    else entry.reject(new Error(payload.error || "Renderer RPC error"));
  });

  // Frameless window controls
  ipcMain.handle("rsdw:win-minimize", () => {
    mainWindow?.minimize();
  });
  ipcMain.handle("rsdw:win-toggle-maximize", () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle("rsdw:win-close", () => {
    mainWindow?.close();
  });
  ipcMain.handle("rsdw:win-is-maximized", () => Boolean(mainWindow?.isMaximized()));

  function buildSystemStats() {
    const os = require("node:os");
    const mem = process.memoryUsage();
    const platformInfo = getPlatformInfo({ isPackaged: app.isPackaged });
    return {
      processRssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
      externalMb: Math.round(mem.external / (1024 * 1024)),
      systemTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
      systemFreeMb: Math.round(os.freemem() / (1024 * 1024)),
      cpuCount: platformInfo.cpuCount,
      platformInfo,
    };
  }

  ipcMain.handle("rsdw:get-info", () => {
    const cfg = loadConfig();
    const gameInfo = cfg.gameInstallPath ? inspectGameInstall(cfg.gameInstallPath) : null;
    const extractorExe = findUeExtractorExecutable(envPaths);
    const usmapPath = findUsmapFile({
      explicitPath: cfg.usmapPath || gameInfo?.usmapFile || "",
      appDataPaths,
      ...envPaths,
    });
    const indexMeta = readJsonSafe(path.join(envPaths.websiteDir, "basebuilder-index.json"), null);
    const platformInfo = getPlatformInfo({ isPackaged: app.isPackaged });
    return {
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      platformInfo,
      bootPerformance: bootPerformanceSnapshot,
      systemStats: buildSystemStats(),
      catalogVersion: indexMeta?.version || "",
      serverUrl: serverInfo?.url || "",
      bridgePort: serverInfo?.port || 0,
      mcpServerPath: envPaths.mcpServerPath,
      config: cfg,
      privacyNotices: PRIVACY_NOTICES,
      activePrivacyNotice: getPrivacyNotice(cfg.privacyRegion),
      storage: getStorageStats(),
      activeProfile: listWorkspaceProfiles().find((p) => p.active) || getActiveWorkspaceProfile(),
      workspaceProfiles: listWorkspaceProfiles(),
      extractorAvailable: Boolean(extractorExe),
      extractorPath: extractorExe,
      usmapPath,
      updateState: updateManager?.getState() || null,
    };
  });

  ipcMain.handle("rsdw:get-system-stats", () => buildSystemStats());

  ipcMain.handle("rsdw:clear-memory-cache", async () => {
    try {
      await mainWindow?.webContents?.session?.clearCache();
    } catch {}
    try {
      if (typeof global.gc === "function") global.gc();
    } catch {}
    return { ok: true, systemStats: buildSystemStats() };
  });

  ipcMain.handle("rsdw:relaunch-app", () => {
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  ipcMain.handle("rsdw:get-mcp-config", () => {
    const mcpScript = envPaths.mcpServerPath;
    const configSnippet = {
      mcpServers: {
        "rsdw-base-builder": {
          command: "node",
          args: [mcpScript],
        },
      },
    };
    return {
      bridgeUrl: serverInfo?.url || "",
      bridgePort: serverInfo?.port || 0,
      bridgeFile: bridgeFilePath,
      mcpScript,
      configSnippet,
      configJson: JSON.stringify(configSnippet, null, 2),
    };
  });

  ipcMain.handle("rsdw:save-config", (_evt, patch) => {
    const saved = saveConfig(patch || {});
    try {
      if (saved?.theme) {
        nativeTheme.themeSource = saved.theme === "light" ? "light" : "dark";
      }
    } catch {}
    return saved;
  });

  ipcMain.handle("rsdw:open-appdata", () => {
    const p = ensureAppDataDirs();
    return shell.openPath(p.root);
  });

  ipcMain.handle("rsdw:open-mods-folder", () => {
    const p = ensureAppDataDirs();
    return shell.openPath(p.modsDir);
  });

  ipcMain.handle("rsdw:list-profiles", () => {
    const profiles = listWorkspaceProfiles();
    return {
      activeProfile: profiles.find((p) => p.active) || getActiveWorkspaceProfile(),
      profiles,
    };
  });

  ipcMain.handle("rsdw:create-profile", (_evt, opts = {}) => {
    const res = createWorkspaceProfile(opts || {});
    invalidateMergedCatalogCache();
    offlineServer?.invalidateCatalogCache?.();
    if (opts?.activate) {
      sendToRenderer("rsdw:mods-changed", { reason: "profile-switched", profileId: res.activeProfile?.id });
    }
    return res;
  });

  ipcMain.handle("rsdw:switch-profile", (_evt, { profileId = "main" } = {}) => {
    const res = setActiveWorkspaceProfile(profileId);
    invalidateMergedCatalogCache();
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "profile-switched", profileId: res.activeProfile?.id });
    return res;
  });

  ipcMain.handle("rsdw:update-profile", (_evt, { profileId = "", patch = {} } = {}) => {
    const res = updateWorkspaceProfile(profileId, patch || {});
    invalidateMergedCatalogCache();
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "profile-updated", profileId });
    return res;
  });

  ipcMain.handle("rsdw:reset-profile", (_evt, { profileId = "" } = {}) => {
    const res = resetWorkspaceProfile(profileId);
    invalidateMergedCatalogCache();
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "profile-reset", profileId });
    return res;
  });

  ipcMain.handle("rsdw:delete-profile", (_evt, { profileId = "" } = {}) => {
    const res = deleteWorkspaceProfile(profileId);
    invalidateMergedCatalogCache();
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "profile-deleted", profileId, activeProfileId: res.activeProfile?.id });
    return res;
  });

  ipcMain.handle("rsdw:get-profile-impact", (_evt, { profileId = "" } = {}) => {
    return analyzeProfileImpact(profileId || "");
  });

  ipcMain.handle("rsdw:promote-kit-to-main", (_evt, { kitId = "", fromProfileId = "" } = {}) => {
    const res = promoteKitToMain(kitId, { fromProfileId });
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "kit-promoted", kitId });
    return res;
  });

  ipcMain.handle("rsdw:open-profile-folder", (_evt, { profileId = "" } = {}) => {
    const p = ensureAppDataDirs("", profileId || "");
    return shell.openPath(p.profileRoot);
  });

  ipcMain.handle("rsdw:save-export-file", async (_evt, { defaultName = "build.json", data }) => {
    const isProject = String(defaultName || "").toLowerCase().endsWith(".rsdwproject.json");
    const subDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(subDir, { recursive: true });
    const baseName = path.basename(String(defaultName || (isProject ? "build.rsdwproject.json" : "build.json")));
    const res = await dialog.showSaveDialog(mainWindow, {
      title: isProject ? "Export RSDW Project (.rsdwproject.json)" : "Export RSDW Build JSON (.json)",
      defaultPath: path.join(subDir, baseName),
      filters: isProject
        ? [
            { name: "RSDW Project (.rsdwproject.json)", extensions: ["json"] },
            { name: "All Files", extensions: ["*"] },
          ]
        : [
            { name: "RSDW Building JSON (.json)", extensions: ["json"] },
            { name: "All Files", extensions: ["*"] },
          ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    writeJsonAtomic(res.filePath, data);
    return { canceled: false, filePath: res.filePath };
  });

  ipcMain.handle("rsdw:save-binary-file", async (_evt, { defaultName = "rsdw_build.glb", base64 = "", outputPath = "" }) => {
    const exportsDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(exportsDir, { recursive: true });
    let destPath = outputPath ? path.resolve(outputPath) : "";
    if (!destPath) {
      const ext = path.extname(defaultName).replace(".", "") || "glb";
      const res = await dialog.showSaveDialog(mainWindow, {
        title: "Export Combined 3D Asset (.glb)",
        defaultPath: path.join(exportsDir, path.basename(defaultName)),
        filters: [
          { name: `3D Binary Asset (.${ext})`, extensions: [ext] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      destPath = res.filePath;
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const buf = Buffer.from(String(base64 || ""), "base64");
    fs.writeFileSync(destPath, buf);
    return { canceled: false, filePath: destPath, byteLength: buf.length };
  });

  ipcMain.handle("rsdw:save-3d-package", async (_evt, { defaultFolderName = "rsdw_build_3d", files = [], outputDir = "" }) => {
    const exportsDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(exportsDir, { recursive: true });
    let targetDir = outputDir ? path.resolve(outputDir) : "";
    if (!targetDir) {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: "Choose Parent Folder for 3D Asset Package (textures + shaders + Blender script)",
        defaultPath: exportsDir,
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      targetDir = path.join(res.filePaths[0], path.basename(defaultFolderName));
    }
    fs.mkdirSync(targetDir, { recursive: true });
    let totalBytes = 0;
    const writtenFiles = [];
    for (const f of files || []) {
      const rel = String(f.relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!rel || rel.includes("..")) continue;
      const full = path.join(targetDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const buf = typeof f.base64 === "string"
        ? Buffer.from(f.base64, "base64")
        : Buffer.from(String(f.text ?? ""), "utf8");
      fs.writeFileSync(full, buf);
      totalBytes += buf.length;
      writtenFiles.push(rel);
    }
    return { canceled: false, outputDir: targetDir, fileCount: writtenFiles.length, totalBytes, files: writtenFiles };
  });

  ipcMain.handle("rsdw:reveal-in-explorer", (_evt, targetPath) => {
    if (!targetPath || !fs.existsSync(targetPath)) return false;
    if (fs.statSync(targetPath).isDirectory()) {
      shell.openPath(targetPath);
    } else {
      shell.showItemInFolder(targetPath);
    }
    return true;
  });

  ipcMain.handle("rsdw:export-runeschema-mod", async (_evt, payload = {}) => {
    const exportsDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(exportsDir, { recursive: true });
    let targetDir = payload.outputDir ? path.resolve(payload.outputDir) : "";
    if (!targetDir) {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: "Choose Parent Folder for RuneSchema Building Piece Mod",
        defaultPath: exportsDir,
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      const folderName = sanitizeModId(payload.modId || payload.modName, "CustomBaseKit");
      targetDir = path.join(res.filePaths[0], folderName);
    }
    const result = writeRuneSchemaModExport({ ...payload, outputDir: targetDir });
    let zipInfo = null;
    if (payload.packageZip) {
      const zipPath = path.join(path.dirname(targetDir), `${result.modId}_RuneSchema.zip`);
      zipInfo = packageRuneSchemaModZip({ modDir: targetDir, zipPath, modId: result.modId });
    }
    let installedToRuneSchema = "";
    if (payload.installToRuneSchema) {
      const cfg = loadConfig();
      const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
      const rsModsDir = installs.map((i) => i.runeSchemaModsDir).find((d) => d && fs.existsSync(d));
      if (rsModsDir) {
        const dest = path.join(rsModsDir, result.modId);
        fs.cpSync(targetDir, dest, { recursive: true, force: true });
        installedToRuneSchema = dest;
      }
    }
    return { canceled: false, ...result, zipPath: zipInfo?.zipPath || "", zipBytes: zipInfo?.bytes || 0, installedToRuneSchema };
  });

  // Prop Builder: Live .usmap BuildingPieceData schema + 3D mesh/texture pickers & exporters
  ipcMain.handle("rsdw:get-usmap-schema", async (_evt, opts = {}) => {
    const cfg = loadConfig();
    const gameInfo = cfg.gameInstallPath ? inspectGameInstall(cfg.gameInstallPath) : null;
    const extractorExe = findUeExtractorExecutable(envPaths);
    const usmapPath = findUsmapFile({
      explicitPath: opts.usmapPath || cfg.usmapPath || gameInfo?.usmapFile || "",
      appDataPaths,
      ...envPaths,
    });
    return loadUsmapBuildingSchema({
      usmapPath,
      extractorExe,
      gamePaksDir: gameInfo?.paksDir || "",
      cacheDir: appDataPaths.usmapDir,
      websiteDir: envPaths.websiteDir,
    });
  });

  ipcMain.handle("rsdw:prop-pick-mesh", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Import 3D Mesh into Prop Builder",
      properties: ["openFile"],
      filters: [
        { name: "3D Meshes (.glb, .gltf, .obj, .fbx, .stl, .ply)", extensions: ["glb", "gltf", "obj", "fbx", "stl", "ply"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const filePath = res.filePaths[0];
    const ext = path.extname(filePath).toLowerCase().replace(".", "");
    const buf = fs.readFileSync(filePath);
    const dir = path.dirname(filePath);
    const companionFiles = {};
    if (ext === "obj") {
      const mtlPath = path.join(dir, `${path.basename(filePath, path.extname(filePath))}.mtl`);
      if (fs.existsSync(mtlPath)) {
        companionFiles[path.basename(mtlPath)] = fs.readFileSync(mtlPath).toString("base64");
      }
    }
    return {
      canceled: false,
      filePath,
      fileName: path.basename(filePath),
      stem: path.basename(filePath, path.extname(filePath)),
      ext,
      bytes: buf.length,
      base64: buf.toString("base64"),
      companionFiles,
    };
  });

  ipcMain.handle("rsdw:prop-pick-texture", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select PBR Texture Map (PNG / JPG / WebP)",
      properties: ["openFile"],
      filters: [
        { name: "Images (.png, .jpg, .jpeg, .webp)", extensions: ["png", "jpg", "jpeg", "webp"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const filePath = res.filePaths[0];
    const ext = path.extname(filePath).toLowerCase().replace(".", "");
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
    const dataUrl = `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
    return { canceled: false, filePath, fileName: path.basename(filePath), dataUrl };
  });

  ipcMain.handle("rsdw:prop-export-mesh", async (_evt, { defaultName = "custom_prop.glb", format = "glb", base64 = "", text = "" } = {}) => {
    const exportsDir = path.join(appDataPaths.root, "exports", "props");
    fs.mkdirSync(exportsDir, { recursive: true });
    const ext = String(format || "glb").toLowerCase().replace(/[^a-z0-9]/g, "") || "glb";
    const res = await dialog.showSaveDialog(mainWindow, {
      title: `Export Prop 3D Model (.${ext})`,
      defaultPath: path.join(exportsDir, path.basename(defaultName)),
      filters: [
        { name: `3D Model (.${ext})`, extensions: [ext] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const buf = base64 ? Buffer.from(base64, "base64") : Buffer.from(String(text || ""), "utf8");
    fs.writeFileSync(res.filePath, buf);
    return { canceled: false, filePath: res.filePath, bytes: buf.length };
  });

  ipcMain.handle("rsdw:prop-save-project", async (_evt, { defaultName = "custom_prop.rsdwprop.json", data, filePath = "" } = {}) => {
    const propsDir = path.join(appDataPaths.root, "projects", "props");
    fs.mkdirSync(propsDir, { recursive: true });
    let destPath = filePath ? path.resolve(filePath) : "";
    if (!destPath) {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: "Save Prop Builder Project (.rsdwprop.json)",
        defaultPath: path.join(propsDir, path.basename(defaultName)),
        filters: [
          { name: "RSDW Prop Project (.rsdwprop.json)", extensions: ["json"] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      destPath = res.filePath;
    }
    writeJsonAtomic(destPath, data);
    const stat = fs.statSync(destPath);
    return { canceled: false, filePath: destPath, bytes: stat.size };
  });

  ipcMain.handle("rsdw:prop-open-project", async () => {
    const propsDir = path.join(appDataPaths.root, "projects", "props");
    fs.mkdirSync(propsDir, { recursive: true });
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Open Prop Builder Project (.rsdwprop.json)",
      defaultPath: propsDir,
      properties: ["openFile"],
      filters: [
        { name: "RSDW Prop Project (.rsdwprop.json)", extensions: ["json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const data = JSON.parse(fs.readFileSync(res.filePaths[0], "utf8"));
    return { canceled: false, filePath: res.filePaths[0], data };
  });

  ipcMain.handle("rsdw:detect-ue5", () => {
    const cfg = loadConfig();
    return detectUe5Environments({
      configuredEngineDir: cfg.ue5EngineDir || "",
      configuredProjectPath: cfg.ue5ProjectPath || "",
      configuredRetocPath: cfg.retocPath || "",
      repoRoot: envPaths.repoRoot,
      resourcesPath: envPaths.resourcesPath,
    });
  });

  ipcMain.handle("rsdw:pick-ue5-engine", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select Unreal Engine 5.6 Folder (containing Engine/)",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const valid = validateUe5EngineDir(res.filePaths[0]);
    if (!valid) {
      throw new Error("Selected folder does not contain Engine/Binaries/Win64/UnrealEditor-Cmd.exe.");
    }
    saveConfig({ ue5EngineDir: valid.engineDir });
    return { canceled: false, engine: valid };
  });

  ipcMain.handle("rsdw:pick-ue5-project", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select RSDW Unreal Engine .uproject",
      properties: ["openFile"],
      filters: [{ name: "Unreal Project (.uproject)", extensions: ["uproject"] }],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    saveConfig({ ue5ProjectPath: res.filePaths[0] });
    return { canceled: false, uprojectPath: res.filePaths[0] };
  });

  ipcMain.handle("rsdw:run-ue5-cook", async (_evt, payload = {}) => {
    const cfg = loadConfig();
    const env = detectUe5Environments({
      configuredEngineDir: payload.engineDir || cfg.ue5EngineDir || "",
      configuredProjectPath: payload.uprojectPath || cfg.ue5ProjectPath || "",
      configuredRetocPath: payload.retocPath || cfg.retocPath || "",
      repoRoot: envPaths.repoRoot,
      resourcesPath: envPaths.resourcesPath,
    });
    const engineDir = payload.engineDir || env.selectedEngine?.engineDir || "";
    const uprojectPath = payload.uprojectPath || env.selectedProject?.uprojectPath || "";
    const retocPath = payload.retocPath || env.retocPath || "";
    return runUe5CookForRuneSchemaMod({
      engineDir,
      uprojectPath,
      retocPath,
      modOutputDir: payload.modOutputDir,
      modId: payload.modId,
      onProgress: (p) => sendToRenderer("rsdw:ue5-cook-progress", p),
    });
  });

  ipcMain.handle("rsdw:open-project-dialog", async () => {
    const exportsDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(exportsDir, { recursive: true });
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Open / Import RSDW Project, Build JSON, Preset Archive, or Prop Project",
      defaultPath: exportsDir,
      properties: ["openFile"],
      filters: [
        { name: "RSDW Projects, Builds & Presets (.rsdwproject.json, .json, .rsdwpreset.zip)", extensions: ["json", "zip"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const filePath = res.filePaths[0];
    let data = null;
    if (/\.zip$/i.test(filePath)) {
      const AdmZip = require("adm-zip");
      const zip = new AdmZip(filePath);
      const entry =
        zip.getEntries().find((e) => !e.isDirectory && /(^|\/)(project|build)\.json$/i.test(e.entryName)) ||
        zip.getEntries().find((e) => !e.isDirectory && /\.json$/i.test(e.entryName) && !/preset\.json$/i.test(e.entryName));
      if (!entry) throw new Error("ZIP archive does not contain a project.json or build.json file.");
      data = JSON.parse(entry.getData().toString("utf8"));
    } else {
      data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
    const kind =
      data?.schema === "RSDWBaseBuilder.PropProject.v1"
        ? "prop"
        : data?.schema === "rsdwtools.buildings.v1"
        ? "build"
        : "project";
    return { canceled: false, filePath, kind, data };
  });

  ipcMain.handle("rsdw:detect-game", (_evt, customPath = "") => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(customPath || cfg.gameInstallPath, { force: true });
    if (installs.length && !cfg.gameInstallPath) {
      saveConfig({
        gameInstallPath: installs[0].gameRoot,
        ...(installs[0].usmapFile && !cfg.usmapPath ? { usmapPath: installs[0].usmapFile } : {}),
      });
    }
    return installs;
  });

  ipcMain.handle("rsdw:pick-game-folder", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Add RuneScape: Dragonwilds Game Directory (Steam, Game Pass, or Custom)",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const chosen = res.filePaths[0];
    const info = inspectGameInstall(chosen);
    if (!info) {
      throw new Error("Could not find Content/Paks (.pak/.utoc) or RuneSchema mods in the selected folder.");
    }
    const cfgBefore = loadConfig();
    const existing = Array.isArray(cfgBefore.gameInstallPaths) ? cfgBefore.gameInstallPaths : [];
    const nextList = [...existing, { path: info.gameRoot, label: info.platformLabel || path.basename(info.gameRoot) }];
    saveConfig({
      gameInstallPath: cfgBefore.gameInstallPath || info.gameRoot,
      gameInstallPaths: nextList,
      ...(info.usmapFile && !cfgBefore.usmapPath ? { usmapPath: info.usmapFile } : {}),
    });
    invalidateGameInstallsCache();
    try {
      const cfgNow = loadConfig();
      syncInstalledBridgeMods({ installs: [info], envPaths: getEffectiveBridgeEnvPaths(envPaths), installMissing: true, pakMode: cfgNow.bridgePakMode || "auto" });
    } catch {}
    return info;
  });

  ipcMain.handle("rsdw:remove-game-folder", (_evt, targetPath) => {
    const targetLower = path.resolve(String(targetPath || "")).toLowerCase();
    const cfg = loadConfig();
    const nextList = (cfg.gameInstallPaths || []).filter(
      (item) => path.resolve(String(item.path || "")).toLowerCase() !== targetLower
    );
    saveConfig({
      gameInstallPaths: nextList,
      gameInstallPath: nextList[0]?.path || "",
    });
    invalidateGameInstallsCache();
    return {
      ok: true,
      config: loadConfig(),
      installs: getCachedGameInstalls("", { force: true }),
    };
  });

  function buildBuilderModsPayload() {
    const cfg = loadConfig();
    const activeDir = getActiveBuilderModsDir();
    const defaultDir = appDataPaths.builderModsDir;
    const isCustom = path.resolve(activeDir).toLowerCase() !== path.resolve(defaultDir).toLowerCase();
    const extraKitFolders = Array.isArray(cfg.extraKitFolders) ? cfg.extraKitFolders : [];
    return {
      builderModsDir: activeDir,
      defaultBuilderModsDir: defaultDir,
      configuredBuilderModsDir: cfg.builderModsDir || "",
      extraKitFolders,
      isCustom,
      scan: scanBuilderModsDirectory(activeDir, extraKitFolders),
    };
  }

  // Standalone Builder Mods Directory + Generic Building Kit / Project Folders
  ipcMain.handle("rsdw:get-builder-mods", () => buildBuilderModsPayload());

  ipcMain.handle("rsdw:pick-builder-mods-folder", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select Default Standalone Builder Mods Directory",
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const chosen = path.resolve(res.filePaths[0]);
    saveConfig({ builderModsDir: chosen });
    return buildBuilderModsPayload();
  });

  ipcMain.handle("rsdw:reset-builder-mods-folder", () => {
    saveConfig({ builderModsDir: "" });
    return buildBuilderModsPayload();
  });

  ipcMain.handle("rsdw:add-kit-folder", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Add Generic Building Kit / Project Folder (Paks, RuneSchema, ZIPs, or 3D Models)",
      properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const chosen = path.resolve(res.filePaths[0]);
    const cfg = loadConfig();
    const nextFolders = [...(cfg.extraKitFolders || []), { path: chosen, label: path.basename(chosen) || chosen }];
    saveConfig({ extraKitFolders: nextFolders });
    return buildBuilderModsPayload();
  });

  ipcMain.handle("rsdw:remove-kit-folder", (_evt, targetPath) => {
    const targetLower = path.resolve(String(targetPath || "")).toLowerCase();
    const cfg = loadConfig();
    const nextFolders = (cfg.extraKitFolders || []).filter(
      (item) => path.resolve(String(item.path || "")).toLowerCase() !== targetLower
    );
    saveConfig({ extraKitFolders: nextFolders });
    return buildBuilderModsPayload();
  });

  ipcMain.handle("rsdw:open-builder-mods-folder", () => {
    const activeDir = getActiveBuilderModsDir();
    fs.mkdirSync(activeDir, { recursive: true });
    shell.openPath(activeDir);
    return { ok: true, dir: activeDir };
  });

  ipcMain.handle("rsdw:add-mod-to-builder-folder", async (_evt, { mode = "file" } = {}) => {
    const activeDir = getActiveBuilderModsDir();
    fs.mkdirSync(activeDir, { recursive: true });
    const isFolder = mode === "folder";
    const res = await dialog.showOpenDialog(mainWindow, {
      title: isFolder
        ? "Select Mod Folder to Copy into Builder Mods Directory"
        : "Select Mod Archive (.pak / .utoc / .ucas / .rsdwbuilder.zip) to Add to Builder Mods Directory",
      properties: isFolder ? ["openDirectory"] : ["openFile", "multiSelections"],
      filters: isFolder
        ? undefined
        : [
            { name: "Dragonwilds Mod Kits", extensions: ["pak", "utoc", "ucas", "zip"] },
            { name: "All Files", extensions: ["*"] },
          ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const copied = [];
    for (const srcPath of res.filePaths) {
      const st = fs.statSync(srcPath);
      if (st.isDirectory()) {
        const dstDir = path.join(activeDir, path.basename(srcPath));
        fs.cpSync(srcPath, dstDir, { recursive: true, force: true });
        copied.push(dstDir);
      } else {
        const ext = path.extname(srcPath).toLowerCase();
        const dir = path.dirname(srcPath);
        const stem = path.basename(srcPath, ext);
        if ([".pak", ".utoc", ".ucas"].includes(ext)) {
          for (const sibExt of [".pak", ".utoc", ".ucas"]) {
            const sib = path.join(dir, `${stem}${sibExt}`);
            if (fs.existsSync(sib)) {
              const dst = path.join(activeDir, path.basename(sib));
              if (path.resolve(sib).toLowerCase() !== path.resolve(dst).toLowerCase()) {
                fs.copyFileSync(sib, dst);
              }
              if (!copied.includes(dst)) copied.push(dst);
            }
          }
        } else {
          const dst = path.join(activeDir, path.basename(srcPath));
          if (path.resolve(srcPath).toLowerCase() !== path.resolve(dst).toLowerCase()) {
            fs.copyFileSync(srcPath, dst);
          }
          copied.push(dst);
        }
      }
    }
    return {
      canceled: false,
      copied,
      builderModsDir: activeDir,
      scan: scanBuilderModsDirectory(activeDir),
    };
  });

  ipcMain.handle("rsdw:pick-usmap-file", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select UE5 .usmap Mappings File",
      filters: [{ name: "UE Mappings (.usmap)", extensions: ["usmap"] }],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths.length) return "";
    const src = res.filePaths[0];
    const dst = path.join(appDataPaths.usmapDir, path.basename(src));
    fs.copyFileSync(src, dst);
    saveConfig({ usmapPath: dst });
    return dst;
  });

  ipcMain.handle("rsdw:download-usmap", async () => {
    const cfg = loadConfig();
    if (cfg.offlineMode) {
      throw new Error("Disable Offline Mode to download the latest .usmap mappings from RSDWArchive.");
    }
    const indexMeta = readJsonSafe(path.join(envPaths.websiteDir, "basebuilder-index.json"), null);
    const version = indexMeta?.version || "1.1.0.1";
    const apiUrl = `https://api.github.com/repos/RSDWArchive/RSDWArchive/contents/${encodeURIComponent(version)}/usmap`;
    const listRes = await fetch(apiUrl, { headers: { "User-Agent": "RSDWBaseBuilder-Offline" } });
    if (!listRes.ok) throw new Error(`Failed to list RSDWArchive usmap (${listRes.status})`);
    const entries = await listRes.json();
    const usmapEntry = Array.isArray(entries)
      ? entries.find((e) => e.name && e.name.toLowerCase().endsWith(".usmap"))
      : null;
    if (!usmapEntry || !usmapEntry.download_url) {
      throw new Error(`No .usmap found for game version ${version} in RSDWArchive.`);
    }
    const fileRes = await fetch(usmapEntry.download_url);
    if (!fileRes.ok) throw new Error(`Failed to download .usmap (${fileRes.status})`);
    const buf = Buffer.from(await fileRes.arrayBuffer());
    const dst = path.join(appDataPaths.usmapDir, usmapEntry.name);
    fs.writeFileSync(dst, buf);
    saveConfig({ usmapPath: dst });
    return { path: dst, name: usmapEntry.name, bytes: buf.length };
  });

  ipcMain.handle("rsdw:list-kits", () => {
    const extracted = listInstalledKits();
    const existingIds = new Set(extracted.map((k) => k.kit_id));
    const dropIn = loadDropInZipKits({ existingKitIds: existingIds });
    const cfLinks = getSavedKitCurseForgeLinks();
    return [...extracted, ...dropIn.kits]
      .map((k) => {
        const key = String(k.kit_id || "").toLowerCase();
        const cf =
          cfLinks[key] ||
          (k.curseforge_url || k.curseforge_project_id || k.curseforge_slug
            ? {
                projectId: k.curseforge_project_id || null,
                slug: k.curseforge_slug || "",
                url: k.curseforge_url || "",
              }
            : null) ||
          readCurseForgeMetaFromDir(k.parent_mod_dir || "");
        return cf ? { ...k, curseforge: cf } : k;
      })
      .sort((a, b) => a.kit_name.localeCompare(b.kit_name));
  });

  ipcMain.handle("rsdw:set-kit-enabled", (_evt, { kitId, enabled }) => {
    const extracted = listInstalledKits();
    let updated;
    if (extracted.some((k) => k.kit_id === kitId)) {
      updated = setKitEnabled(kitId, enabled);
    } else {
      updated = setDropInZipEnabled(kitId, enabled);
    }
    sendToRenderer("rsdw:mods-changed", { reason: "toggle", kitId });
    return updated;
  });

  ipcMain.handle("rsdw:remove-kit", (_evt, kitId) => {
    const extracted = listInstalledKits();
    let result;
    if (extracted.some((k) => k.kit_id === kitId)) {
      result = removeKit(kitId);
    } else {
      // For a drop-in .rsdwbuilder.zip: delete only if inside AppData/mods, otherwise disable cleanly
      const dropIn = loadDropInZipKits({});
      const hit = dropIn.kits.find((k) => k.kit_id === kitId);
      if (hit?.zip_path && path.resolve(hit.zip_path).toLowerCase().startsWith(path.resolve(appDataPaths.modsDir).toLowerCase() + path.sep)) {
        try { fs.unlinkSync(hit.zip_path); } catch {}
        result = { removed: kitId, deletedZip: hit.zip_path };
      } else {
        setDropInZipEnabled(kitId, false);
        result = { removed: kitId, disabledOnly: true };
      }
    }
    sendToRenderer("rsdw:mods-changed", { reason: "remove", kitId });
    return result;
  });

  ipcMain.handle("rsdw:export-kit-zip", async (_evt, kitId) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Export Drop-In Modder Kit (.rsdwbuilder.zip)",
      defaultPath: `${kitId}.rsdwbuilder.zip`,
      filters: [
        { name: "RSDW Builder Drop-In Kit (.rsdwbuilder.zip)", extensions: ["zip"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    return exportKitZip(kitId, res.filePath);
  });

  ipcMain.handle("rsdw:update-piece", (_evt, { kitId, targetId, patch }) => {
    const updated = updatePieceMetadata(kitId, targetId, patch);
    sendToRenderer("rsdw:mods-changed", { reason: "piece-edit", kitId, targetId });
    return updated;
  });

  ipcMain.handle("rsdw:pick-import-source", async (_evt, mode = "file") => {
    const properties = mode === "folder" ? ["openDirectory"] : ["openFile"];
    const filters =
      mode === "folder"
        ? undefined
        : [
            {
              name: "Mod Archives, Kits & 3D Models",
              extensions: ["pak", "utoc", "ucas", "zip", "glb", "gltf", "fbx", "obj"],
            },
            { name: "UE5 Mod Archives (.pak, .utoc, .ucas)", extensions: ["pak", "utoc", "ucas"] },
            { name: "Zip Archives (.zip, .rsdwkit.zip)", extensions: ["zip"] },
            { name: "3D Models (.glb, .gltf, .fbx, .obj)", extensions: ["glb", "gltf", "fbx", "obj"] },
          ];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: mode === "folder" ? "Select Mod Kit or FModel Export Folder" : "Select Mod Archive, Kit Zip, or 3D Model",
      properties,
      filters,
    });
    if (res.canceled || !res.filePaths.length) return "";
    return res.filePaths[0];
  });

  function resolveInstalledKitSource(kitId, { forceGameScan = false } = {}) {
    const kits = listInstalledKits();
    const kit = kits.find((k) => k.kit_id === kitId);
    if (!kit) return { kit: null, resolved: null, gameInfo: null };
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "", { force: forceGameScan });
    const extraHints = getKitUeMountHints(kit.kit_id);
    const resolved = resolveKitSourceInGame(kit, installs, {
      extraHints,
      builderModsDir: getActiveBuilderModsDir(),
    });
    const gameInfo = installs[0] || (cfg.gameInstallPath ? inspectGameInstall(cfg.gameInstallPath) : null);
    return { kit, resolved, gameInfo, installs };
  }

  ipcMain.handle("rsdw:resolve-kit-source", (_evt, { kitId, force = false } = {}) => {
    const { kit, resolved } = resolveInstalledKitSource(kitId, { forceGameScan: Boolean(force) });
    if (!kit) throw new Error(`Mod kit not found: ${kitId}`);
    return resolved || { found: false, inputPath: "", parentModDir: "", modDir: "", sourceLabel: "" };
  });

  ipcMain.handle("rsdw:sync-kit", async (_evt, { kitId, dryRun = false, skipIfUnchanged = false } = {}) => {
    const { kit, resolved, gameInfo } = resolveInstalledKitSource(kitId, { forceGameScan: true });
    if (!kit) throw new Error(`Mod kit not found: ${kitId}`);
    if (!resolved || !resolved.found || !resolved.inputPath) {
      throw new Error(
        `Could not locate the PakTrio or mod folder for "${kit.kit_name}" in your installed game directory. Check Game & Paks or browse to the mod manually.`
      );
    }
    const cfg = loadConfig();
    const result = await importModSource({
      inputPath: resolved.inputPath,
      kitId: kit.kit_id,
      kitName: kit.kit_name,
      version: resolved.version || kit.nexus?.version || kit.version || "",
      dryRun: Boolean(dryRun),
      skipIfUnchanged: Boolean(skipIfUnchanged),
      includeVanilla: false,
      parentModDir: resolved.parentModDir || kit.parent_mod_dir || "",
      usmapPath: cfg.usmapPath || gameInfo?.usmapFile || "",
      vanillaPaksDir: gameInfo?.paksDir || "",
      resourcesPath: envPaths.resourcesPath,
      repoRoot: envPaths.repoRoot,
      onProgress: (payload) => sendToRenderer("rsdw:import-progress", payload),
    });
    if (result.applied) {
      sendToRenderer("rsdw:mods-changed", {
        reason: "sync",
        kitId: result.diff.kitId,
        diff: result.diff,
      });
    }
    return { ...result, resolvedSource: resolved };
  });

  ipcMain.handle("rsdw:auto-cache-missing-mods", async (_evt, { missingRows = [] } = {}) => {
    const rows = Array.isArray(missingRows) ? missingRows : [];
    if (!rows.length) {
      return { changed: false, reenabledKits: [], importedKits: [], failedKits: [], matchedCount: 0 };
    }
    const cfg = loadConfig();
    const installs = [];
    const seenInst = new Set();
    if (cfg.gameInstallPath) {
      const info = inspectGameInstall(cfg.gameInstallPath);
      if (info) {
        installs.push(info);
        seenInst.add(path.resolve(info.gameRoot || cfg.gameInstallPath).toLowerCase());
      }
    }
    try {
      for (const det of detectGameInstalls()) {
        const key = path.resolve(det?.gameRoot || det?.path || "").toLowerCase();
        if (det && key && !seenInst.has(key)) {
          installs.push(det);
          seenInst.add(key);
        }
      }
    } catch {}

    const activeBuilderModsDir = getActiveBuilderModsDir();
    const builderModsScan = activeBuilderModsDir ? scanBuilderModsDirectory(activeBuilderModsDir) : null;
    const installedKits = listInstalledKits();

    sendToRenderer("rsdw:import-progress", {
      phase: "scan",
      percent: 6,
      message: `Scanning game & Builder Mods folders for ${rows.length} missing modded piece${rows.length === 1 ? "" : "s"}…`,
    });

    const { hints, actions } = resolveMissingModsInGame({
      missingRows: rows,
      installs,
      builderModsScan,
      installedKits,
    });

    if (actions.length) {
      const names = actions.map((a) => a.kitName || a.modId || "Mod").join(", ");
      sendToRenderer("rsdw:import-progress", {
        phase: "plan",
        percent: 12,
        kitTotal: actions.length,
        message: `Found ${actions.length} loaded game mod${actions.length === 1 ? "" : "s"} to pull: ${names}`,
      });
    }

    const reenabledKits = [];
    const importedKits = [];
    const failedKits = [];
    const fallbackGameInfo = installs[0] || null;

    for (let ai = 0; ai < actions.length; ai += 1) {
      const action = actions[ai];
      const basePct = 14 + Math.round((ai / Math.max(1, actions.length)) * 80);
      const spanPct = Math.max(10, Math.round(80 / Math.max(1, actions.length)));
      try {
        if (action.type === "reenable") {
          sendToRenderer("rsdw:import-progress", {
            phase: "reenable",
            percent: Math.min(94, basePct + Math.round(spanPct * 0.5)),
            kitName: action.kitName,
            kitIndex: ai + 1,
            kitTotal: actions.length,
            message: `Re-enabling cached mod kit "${action.kitName}" (${ai + 1}/${actions.length})…`,
          });
          setKitEnabled(action.kitId, true);
          reenabledKits.push({
            kitId: action.kitId,
            kitName: action.kitName,
            action: "reenabled",
          });
          sendToRenderer("rsdw:mods-changed", { reason: "auto-reenable", kitId: action.kitId });
        } else if (action.type === "import" || action.type === "sync") {
          sendToRenderer("rsdw:import-progress", {
            phase: "extract",
            percent: basePct,
            kitName: action.kitName,
            kitIndex: ai + 1,
            kitTotal: actions.length,
            message: `Pulling & caching "${action.kitName}" (${ai + 1}/${actions.length}) from game…`,
          });
          const result = await importModSource({
            inputPath: action.inputPath,
            kitId: action.kitId || "",
            kitName: action.kitName || "",
            version: action.version || "",
            dryRun: false,
            includeVanilla: false,
            parentModDir: action.parentModDir || "",
            usmapPath: cfg.usmapPath || action.usmapFile || fallbackGameInfo?.usmapFile || "",
            vanillaPaksDir: action.vanillaPaksDir || fallbackGameInfo?.paksDir || "",
            resourcesPath: envPaths.resourcesPath,
            repoRoot: envPaths.repoRoot,
            onProgress: (payload) => {
              const innerPct = Math.max(0, Math.min(100, Number(payload?.percent || 0)));
              const mappedPct = Math.min(95, basePct + Math.round((innerPct / 100) * spanPct));
              sendToRenderer("rsdw:import-progress", {
                ...payload,
                percent: mappedPct,
                kitName: action.kitName,
                kitIndex: ai + 1,
                kitTotal: actions.length,
                message: payload?.message
                  ? `[${action.kitName} ${ai + 1}/${actions.length}] ${payload.message}`
                  : `Pulling "${action.kitName}" (${innerPct}%)…`,
              });
            },
          });
          if (result?.applied) {
            importedKits.push({
              kitId: result.diff?.kitId || action.kitId || action.modId,
              kitName: result.diff?.kitName || action.kitName,
              pieceCount: result.diff?.totalAfter || result.diff?.added?.length || 0,
              action: action.type === "sync" ? "synced" : "cached",
            });
            sendToRenderer("rsdw:mods-changed", {
              reason: "auto-cache",
              kitId: result.diff?.kitId,
              diff: result.diff,
            });
          }
        }
      } catch (err) {
        failedKits.push({
          kitName: action.kitName || action.modId || "Mod",
          error: err?.message || String(err),
        });
      }
    }

    const changed = reenabledKits.length > 0 || importedKits.length > 0;
    if (changed) invalidateStorageStatsCache();
    sendToRenderer("rsdw:import-progress", {
      phase: "done",
      percent: 100,
      message: changed
        ? `Cached ${[...importedKits, ...reenabledKits].map((k) => k.kitName || k.kitId).join(", ")}`
        : "Mod scan complete.",
    });
    return {
      changed,
      reenabledKits,
      importedKits,
      failedKits,
      matchedCount: actions.length,
      hints,
    };
  });

  ipcMain.handle("rsdw:import-mod", async (_evt, options) => {
    const cfg = loadConfig();
    const gameInfo = cfg.gameInstallPath ? inspectGameInstall(cfg.gameInstallPath) : null;
    let effectiveInputPath = options.inputPath || "";
    let effectiveParentModDir = options.parentModDir || "";
    let effectiveVersion = options.version || "";

    // If updating an existing kit whose stored source_path is missing or pointed to an old staging dir,
    // automatically resolve the live PakTrio in the installed game directory!
    if (
      options.kitId &&
      (!effectiveInputPath || isStaleStagingPath(effectiveInputPath) || !fs.existsSync(effectiveInputPath))
    ) {
      const { resolved } = resolveInstalledKitSource(options.kitId, { forceGameScan: true });
      if (resolved?.found && resolved.inputPath) {
        effectiveInputPath = resolved.inputPath;
        if (!effectiveParentModDir && resolved.parentModDir) effectiveParentModDir = resolved.parentModDir;
        if (!effectiveVersion && resolved.version) effectiveVersion = resolved.version;
      }
    }

    const result = await importModSource({
      inputPath: effectiveInputPath,
      kitId: options.kitId || "",
      kitName: options.kitName || "",
      version: effectiveVersion,
      dryRun: Boolean(options.dryRun),
      skipIfUnchanged: Boolean(options.skipIfUnchanged),
      includeVanilla: Boolean(options.includeVanilla),
      parentModDir: effectiveParentModDir,
      usmapPath: options.usmapPath || cfg.usmapPath || gameInfo?.usmapFile || "",
      vanillaPaksDir: options.vanillaPaksDir || gameInfo?.paksDir || "",
      resourcesPath: envPaths.resourcesPath,
      repoRoot: envPaths.repoRoot,
      onProgress: (payload) => sendToRenderer("rsdw:import-progress", payload),
    });
    if (result.applied) {
      sendToRenderer("rsdw:mods-changed", {
        reason: "import",
        kitId: result.diff.kitId,
        diff: result.diff,
      });
    }
    return result;
  });

  ipcMain.handle("rsdw:sync-vanilla", async (_evt, { scope = "building_piece" } = {}) => {
    if (vanillaSyncAbort) vanillaSyncAbort.abort();
    vanillaSyncAbort = new AbortController();
    try {
      const summary = await offlineServer.syncVanillaOffline({
        scope,
        signal: vanillaSyncAbort.signal,
        onProgress: (payload) => sendToRenderer("rsdw:vanilla-sync-progress", payload),
      });
      if (!summary.cancelled) {
        saveConfig({
          lastVanillaSyncUtc: new Date().toISOString(),
          lastVanillaSyncVersion: summary.version,
        });
      }
      return summary;
    } finally {
      invalidateStorageStatsCache();
      vanillaSyncAbort = null;
    }
  });

  ipcMain.handle("rsdw:cancel-vanilla-sync", () => {
    if (vanillaSyncAbort) {
      vanillaSyncAbort.abort();
      return { cancelling: true };
    }
    return { cancelling: false };
  });

  ipcMain.handle("rsdw:clear-vanilla-cache", () => {
    const p = ensureAppDataDirs();
    for (const dir of [p.vanillaModelsDir, p.vanillaArchiveDir]) {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
    }
    saveConfig({ lastVanillaSyncUtc: "", lastVanillaSyncVersion: "" });
    invalidateStorageStatsCache();
    return getStorageStats("", { force: true });
  });

  ipcMain.handle("rsdw:update-state", () => updateManager?.getState() || null);
  ipcMain.handle("rsdw:check-updates", () => updateManager?.checkForUpdates({ manual: true }));
  ipcMain.handle("rsdw:download-update", () => updateManager?.downloadUpdate());
  ipcMain.handle("rsdw:install-update", () => updateManager?.installUpdate());
  ipcMain.handle("rsdw:companion-check-update", async () => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
    return checkCompanionUpdate({ envPaths, installs, pakMode: cfg.bridgePakMode || "auto" });
  });
  ipcMain.handle("rsdw:companion-install-update", async (_evt, { checkResult = null } = {}) => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "", { force: true });
    const res = await downloadAndInstallCompanionUpdate({
      envPaths,
      installs,
      pakMode: cfg.bridgePakMode || "auto",
      checkResult,
    });
    invalidateGameInstallsCache();
    return res;
  });
  ipcMain.handle("rsdw:get-changelog", (_evt, { force = false } = {}) => getForkChangelog({ force }));

  // Live UE4SS Game Bridge (zero-polling native C++ HTTP DLL + Settings Menu Companion API)
  ipcMain.handle("rsdw:live-bridge-state", () => readLiveBridgeStateAsync());
  ipcMain.handle("rsdw:live-bridge-health", async (_evt, { force = false } = {}) => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "", { force });
    return getBridgeHealthReport({ installs, envPaths: getEffectiveBridgeEnvPaths(envPaths), forceProcessScan: force, pakMode: cfg.bridgePakMode || "auto" });
  });
  ipcMain.handle("rsdw:companion-api-info", async () => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
    const status = getUe4ssBridgeInstallStatus(installs, getEffectiveBridgeEnvPaths(envPaths), { pakMode: cfg.bridgePakMode || "auto" });
    return {
      ok: true,
      apiVersion: COMPANION_API_VERSION,
      companionApiUrl: serverInfo?.url ? `${serverInfo.url}/api/companion/v1` : "",
      nativeBridgeUrl: NATIVE_BRIDGE_URL,
      discoveryFile: companionApiFilePath || path.join(ensureAppDataDirs().root, "companion-api.json"),
      bridgePakMode: cfg.bridgePakMode || "auto",
      settingsMenuDetected: Boolean(status.settingsMenuDetected),
      targets: status.targets || [],
    };
  });
  ipcMain.handle("rsdw:companion-paks-diff", async () => {
    return computeLoadedVsCachedPaksDiff({ envPaths });
  });
  ipcMain.handle("rsdw:companion-paks-sync", async (_evt, opts = {}) => {
    return runCompanionPaksSync({ ...(opts || {}), envPaths });
  });
  ipcMain.handle("rsdw:set-bridge-pak-mode", (_evt, { pakMode = "auto" } = {}) => {
    const normalized = normalizeBridgePakMode(pakMode);
    const saved = saveConfig({ bridgePakMode: normalized });
    const installs = getCachedGameInstalls(saved.gameInstallPath || "", { force: true });
    const synced = syncInstalledBridgeMods({ installs, envPaths: getEffectiveBridgeEnvPaths(envPaths), installMissing: false, pakMode: normalized });
    invalidateGameInstallsCache();
    return { ok: true, bridgePakMode: normalized, synced };
  });
  ipcMain.handle("rsdw:install-bridge-all", () => {
    const cfg = loadConfig();
    const pakMode = cfg.bridgePakMode || "auto";
    const effEnv = getEffectiveBridgeEnvPaths(envPaths);
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "", { force: true });
    const status = getUe4ssBridgeInstallStatus(installs, effEnv, { pakMode });
    const ue4ssDirs = status.targets.filter((t) => t.ue4ssFound && t.modsDir);
    if (!ue4ssDirs.length) {
      throw new Error("No UE4SS Mods folders detected. Browse to your RuneScape: Dragonwilds install in Game & Paks first.");
    }
    const deployed = [];
    let version = "3.0.11";
    for (const t of ue4ssDirs) {
      const r = installUe4ssBridgeMod(t.modsDir, effEnv, { pakMode });
      version = r.version || version;
      deployed.push(...r.installedTo);
    }
    invalidateGameInstallsCache();
    return { ok: true, version, count: deployed.length, installedTo: deployed, deployed };
  });
  ipcMain.handle("rsdw:live-bridge-verify-mounts", async (_evt, buildJson) => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
    const liveState = await readLiveBridgeStateAsync();
    const kits = listInstalledKits();
    return verifyBuildModMounts({ buildJson, installs, liveState, kits });
  });
  ipcMain.handle("rsdw:live-bridge-installs", () => {
    const cfg = loadConfig();
    const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
    return getUe4ssBridgeInstallStatus(installs, getEffectiveBridgeEnvPaths(envPaths), { pakMode: cfg.bridgePakMode || "auto" });
  });
  ipcMain.handle("rsdw:live-bridge-install", (_evt, targetPath) => {
    const cfg = loadConfig();
    invalidateGameInstallsCache();
    return installUe4ssBridgeMod(targetPath, getEffectiveBridgeEnvPaths(envPaths), { pakMode: cfg.bridgePakMode || "auto" });
  });
  ipcMain.handle("rsdw:live-bridge-uninstall", (_evt, targetPath) => {
    invalidateGameInstallsCache();
    return uninstallUe4ssBridgeMod(targetPath);
  });
  ipcMain.handle("rsdw:live-bridge-spawn", (_evt, opts) => {
    return sendSpawnBuildCommand(opts || {});
  });
  ipcMain.handle("rsdw:live-bridge-capture", (_evt, opts) => {
    return sendCaptureNearbyCommand(opts || {});
  });
  ipcMain.handle("rsdw:live-bridge-read-capture", () => {
    return readCapturedBuildJson();
  });
  ipcMain.handle("rsdw:live-bridge-delete-ghosts", () => {
    return sendDeleteGhostsCommand();
  });
  ipcMain.handle("rsdw:live-bridge-clear-props", (_evt, opts) => {
    return sendClearPropsCommand(opts || {});
  });
  ipcMain.handle("rsdw:live-bridge-purge-area", (_evt, opts) => {
    return sendPurgeAreaCommand(opts || {});
  });
  ipcMain.handle("rsdw:live-bridge-retry-failed", (_evt, opts) => {
    return sendRetryFailedCommand(opts || {});
  });
  ipcMain.handle("rsdw:live-bridge-cancel", () => {
    return sendCancelBridgeCommand();
  });

  // --------------------------------------------------------------------------
  // LAN & Public-IP Co-Op Collaborative Building Session IPC
  // --------------------------------------------------------------------------
  function getCoopStatePayload() {
    if (coopHost) {
      return {
        mode: "host",
        connected: true,
        room: coopHost.getRoomSummary(),
        self: coopHost.hostPeer
          ? { peerId: coopHost.hostPeer.peerId, name: coopHost.hostPeer.name, color: coopHost.hostPeer.color, role: "host", isHost: true }
          : null,
        peers: coopHost.getPublicPeerList(),
        locks: coopHost.state.getLocksObject(),
        chat: coopHost.state.chat,
        lanAddresses: getLocalLanAddresses(),
      };
    }
    if (coopGuest && coopGuest.connected) {
      return {
        mode: "guest",
        connected: true,
        host: coopGuest.host,
        port: coopGuest.port,
        room: coopGuest.room,
        self: coopGuest.self,
        peers: coopGuest.peers,
        locks: coopGuest.locks,
        chat: coopGuest.chat,
        remoteKits: coopGuest.remoteKits,
      };
    }
    return {
      mode: "offline",
      connected: false,
      room: null,
      self: null,
      peers: [],
      locks: {},
      chat: [],
      lanAddresses: getLocalLanAddresses(),
    };
  }

  async function stopAnyActiveCoop() {
    if (coopHost) {
      const h = coopHost;
      coopHost = null;
      await h.stop().catch(() => {});
    }
    if (coopGuest) {
      const g = coopGuest;
      coopGuest = null;
      await g.disconnect().catch(() => {});
    }
  }

  ipcMain.handle("rsdw:coop-state", () => getCoopStatePayload());

  ipcMain.handle("rsdw:coop-ips", async () => {
    const cfg = loadConfig();
    const lan = getLocalLanAddresses();
    const gateway = guessDefaultGateway(lan);
    const publicIp = await detectPublicIp({ offlineMode: Boolean(cfg.offlineMode) });
    return { lan, gateway, publicIp, defaultPort: DEFAULT_COOP_PORT };
  });

  ipcMain.handle("rsdw:coop-test-endpoint", async (_evt, { address = "", host = "", port = DEFAULT_COOP_PORT } = {}) => {
    const target = address ? parseCoopAddress(address, DEFAULT_COOP_PORT) : { host: host || "127.0.0.1", port: Number(port) || DEFAULT_COOP_PORT };
    return testCoopEndpoint(target.host, target.port);
  });

  ipcMain.handle("rsdw:coop-host", async (_evt, opts = {}) => {
    await stopAnyActiveCoop();
    const cfg = loadConfig();
    const host = new CoopHostServer({
      roomName: opts.roomName || "RSDW Co-Op Build",
      hostName: opts.hostName || cfg.profile?.displayName || "Host",
      port: Number(opts.port) || DEFAULT_COOP_PORT,
      bindHost: opts.bindHost || "0.0.0.0",
      pin: opts.pin || "",
      maxPlayers: Number(opts.maxPlayers) || 8,
      defaultRole: opts.defaultRole === "spectator" ? "spectator" : "builder",
      lanBroadcast: opts.lanBroadcast !== false,
      appDataRoot: appDataPaths.root,
      appVersion: app.getVersion(),
      allowedKitIds: Array.isArray(opts.allowedKitIds) ? opts.allowedKitIds : null,
      allowKitZipSync: opts.allowKitZipSync !== false,
      initialSnapshot: opts.initialSnapshot || null,
    });
    host.on("event", (ev) => {
      sendToRenderer("rsdw:coop-event", { ...ev, state: getCoopStatePayload() });
    });
    try {
      await host.start();
      coopHost = host;
      coopLanPresence?.broadcastPresence?.();
      return { ok: true, state: getCoopStatePayload() };
    } catch (err) {
      await host.stop().catch(() => {});
      throw err;
    }
  });

  ipcMain.handle("rsdw:coop-stop", async () => {
    await stopAnyActiveCoop();
    coopLanPresence?.broadcastPresence?.();
    sendToRenderer("rsdw:coop-event", { type: "session_ended", state: getCoopStatePayload() });
    return { ok: true, state: getCoopStatePayload() };
  });

  ipcMain.handle("rsdw:coop-join", async (_evt, opts = {}) => {
    await stopAnyActiveCoop();
    const cfg = loadConfig();
    const target = opts.address
      ? parseCoopAddress(opts.address, DEFAULT_COOP_PORT)
      : { host: String(opts.host || "").trim(), port: Number(opts.port) || DEFAULT_COOP_PORT };
    const guest = new CoopGuestClient();
    guest.on("event", (ev) => {
      if (ev.type === "disconnected" || ev.type === "kicked" || ev.type === "host_closed") {
        if (coopGuest === guest) coopGuest = null;
      }
      sendToRenderer("rsdw:coop-event", { ...ev, state: getCoopStatePayload() });
    });
    try {
      const joined = await guest.connect({
        host: target.host,
        port: target.port,
        pin: opts.pin || target.pin || "",
        name: opts.name || cfg.profile?.displayName || "Builder",
        color: opts.color || "",
      });
      coopGuest = guest;
      return { ok: true, ...joined, state: getCoopStatePayload() };
    } catch (err) {
      await guest.disconnect().catch(() => {});
      throw err;
    }
  });

  ipcMain.handle("rsdw:coop-leave", async () => {
    await stopAnyActiveCoop();
    sendToRenderer("rsdw:coop-event", { type: "session_ended", state: getCoopStatePayload() });
    return { ok: true, state: getCoopStatePayload() };
  });

  ipcMain.handle("rsdw:coop-send-op", (_evt, { op, opId = "" } = {}) => {
    if (coopHost) return coopHost.applyHostOp(op);
    if (coopGuest && coopGuest.connected) return { ok: coopGuest.sendOp(op, opId) };
    return { ok: false, error: "Not in a Co-Op session" };
  });

  ipcMain.handle("rsdw:coop-presence", (_evt, payload = {}) => {
    if (coopHost) { coopHost.updateHostPresence(payload); return { ok: true }; }
    if (coopGuest && coopGuest.connected) { coopGuest.sendPresence(payload); return { ok: true }; }
    return { ok: false };
  });

  ipcMain.handle("rsdw:coop-selection", (_evt, { selectedUids = [] } = {}) => {
    if (coopHost) { coopHost.updateHostSelection(selectedUids); return { ok: true }; }
    if (coopGuest && coopGuest.connected) { coopGuest.sendSelection(selectedUids); return { ok: true }; }
    return { ok: false };
  });

  ipcMain.handle("rsdw:coop-chat", (_evt, { text = "" } = {}) => {
    if (coopHost) return { ok: true, entry: coopHost.sendHostChat(text) };
    if (coopGuest && coopGuest.connected) return { ok: coopGuest.sendChat(text) };
    return { ok: false };
  });

  ipcMain.handle("rsdw:coop-ping", (_evt, { position = null, label = "" } = {}) => {
    if (coopHost) return { ok: true, ping: coopHost.sendHostPing(position, label) };
    if (coopGuest && coopGuest.connected) return { ok: coopGuest.sendPing(position, label) };
    return { ok: false };
  });

  ipcMain.handle("rsdw:coop-kick", (_evt, { peerId = "", reason = "Removed by host" } = {}) => {
    if (!coopHost) return { ok: false, error: "Only the room host can remove peers." };
    return { ok: coopHost.kickPeer(peerId, reason), state: getCoopStatePayload() };
  });

  ipcMain.handle("rsdw:coop-set-role", (_evt, { peerId = "", role = "builder" } = {}) => {
    if (!coopHost) return { ok: false, error: "Only the room host can change roles." };
    return { ok: coopHost.setPeerRole(peerId, role), state: getCoopStatePayload() };
  });

  ipcMain.handle("rsdw:coop-set-color", (_evt, { color = "" } = {}) => {
    if (coopHost) return { ok: coopHost.setHostColor(color), state: getCoopStatePayload() };
    if (coopGuest && coopGuest.connected) return { ok: coopGuest.sendColor(color), state: getCoopStatePayload() };
    return { ok: false, error: "Not in a Co-Op session" };
  });

  ipcMain.handle("rsdw:coop-set-room-mods", (_evt, { allowedKitIds = null, allowKitZipSync = null } = {}) => {
    if (!coopHost) return { ok: false, error: "Only the room host can change Project Room mods." };
    const summary = coopHost.setAllowedKits(allowedKitIds, { allowKitZipSync });
    coopLanPresence?.broadcastPresence?.();
    return { ok: true, room: summary, state: getCoopStatePayload() };
  });

  ipcMain.handle("rsdw:coop-broadcast-kit-zips", (_evt, { kitIds = null } = {}) => {
    if (!coopHost) return { ok: false, error: "Only the room host can broadcast kit .zips." };
    return coopHost.broadcastKitZipOffer(kitIds);
  });

  ipcMain.handle("rsdw:coop-sync-kit-zip", async (_evt, { address = "", host = "", port = DEFAULT_COOP_PORT, pin = "", kitId = "" } = {}) => {
    const parsed = address ? parseCoopAddress(address, DEFAULT_COOP_PORT) : { host: host || "", port: Number(port) || DEFAULT_COOP_PORT, pin: "" };
    const targetHost = parsed.host || (coopGuest?.connected ? coopGuest.host : "");
    const targetPort = parsed.port || (coopGuest?.connected ? coopGuest.port : DEFAULT_COOP_PORT);
    const effectivePin = String(pin || parsed.pin || "");
    const effectiveToken = coopGuest?.connected ? coopGuest.token : "";
    if (!targetHost) throw new Error("Host address is required to sync kit .zip.");
    const res = await downloadCoopKitZip({
      host: targetHost,
      port: targetPort,
      pin: effectivePin,
      token: effectiveToken,
      kitId,
      destDir: appDataPaths.builderModsDir,
      onProgress: (p) => sendToRenderer("rsdw:coop-kit-sync-progress", p),
    });
    invalidateStorageStatsCache();
    offlineServer?.invalidateCatalogCache?.();
    sendToRenderer("rsdw:mods-changed", { reason: "coop-kit-zip-sync", kitId: res.kitId, zipPath: res.zipPath });
    return res;
  });

  ipcMain.handle("rsdw:coop-lan-state", async () => {
    const p = await ensureLanPresenceStarted();
    return { ok: true, ...p.getSnapshot() };
  });

  ipcMain.handle("rsdw:coop-lan-scan", async () => {
    const p = await ensureLanPresenceStarted();
    const snap = p.probeNow();
    return { ok: true, ...snap };
  });

  ipcMain.handle("rsdw:coop-lan-stop", () => {
    // Keep always-on LAN presence active so open PCs remain discoverable; user controls visibility via lanDiscoverable toggle.
    return { ok: true };
  });

  ipcMain.handle("rsdw:coop-lan-discoverable", async (_evt, { enabled = true } = {}) => {
    const flag = Boolean(enabled);
    saveConfig({ lanDiscoverable: flag });
    const p = await ensureLanPresenceStarted();
    return { ok: true, ...p.setDiscoverable(flag) };
  });

  ipcMain.handle("rsdw:coop-lan-meta", async (_evt, meta = {}) => {
    const p = await ensureLanPresenceStarted();
    p.updateMeta(meta || {});
    return { ok: true };
  });

  ipcMain.handle("rsdw:coop-lan-invite", async (_evt, { targetIp = "", targetPort = 0, targetInstanceId = "" } = {}) => {
    if (!coopHost) {
      return { ok: false, error: "Start hosting a Co-Op room first before sending an invite." };
    }
    const p = await ensureLanPresenceStarted();
    const summary = coopHost.getRoomSummary();
    return p.sendInvite({
      targetIp,
      targetPort,
      targetInstanceId,
      roomName: summary.roomName,
      host: getLocalLanAddresses()[0]?.address || "127.0.0.1",
      port: summary.port,
      pin: coopHost.pin || "",
      pieceCount: summary.pieceCount,
      moddedKitCount: summary.moddedKitCount,
    });
  });

  // Offline / Online World Save (.sav) Reader, Implanter & World Edit Mode
  async function ensurePersistenceMapReady() {
    const mapPath = path.join(appDataPaths.root, "world-map", "persistence-map.json");
    if (!fs.existsSync(mapPath)) {
      try {
        await ensureWorldMapTexturesExtracted(appDataPaths.root, envPaths);
      } catch {}
    }
  }

  ipcMain.handle("rsdw:list-world-saves", () => {
    const cfg = loadConfig();
    const customDirs = Array.isArray(cfg.customSaveDirs) ? cfg.customSaveDirs : [];
    const customFiles = Array.isArray(cfg.customSaveFiles) ? cfg.customSaveFiles : [];
    const saves = listWorldSaves(customDirs);
    const seen = new Set(saves.map((s) => s.filePath.toLowerCase()));
    for (const f of customFiles) {
      if (!f || !fs.existsSync(f) || seen.has(path.resolve(f).toLowerCase())) continue;
      try {
        const info = readWorldSaveBuildings(f, { appDataRoot: appDataPaths.root });
        const stat = fs.statSync(f);
        saves.unshift({
          name: info.saveName,
          fileName: path.basename(f),
          filePath: path.resolve(f),
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          levelName: info.levelName,
          pieceCount: info.pieceCount,
          maxPieceId: info.maxPieceId,
          isCustom: true,
        });
        seen.add(path.resolve(f).toLowerCase());
      } catch {}
    }
    return {
      defaultDir: getDefaultSaveGamesDir(),
      saves,
    };
  });

  ipcMain.handle("rsdw:pick-world-save", async () => {
    const defaultDir = getDefaultSaveGamesDir();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Select RuneScape: Dragonwilds World Save (.sav)",
      defaultPath: defaultDir && fs.existsSync(defaultDir) ? defaultDir : undefined,
      properties: ["openFile"],
      filters: [
        { name: "RSDW World Save (.sav)", extensions: ["sav"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const savPath = path.resolve(res.filePaths[0]);
    await ensurePersistenceMapReady();
    const parsed = readWorldSaveBuildings(savPath, { appDataRoot: appDataPaths.root });
    // Remember custom browsed save file (e.g. dedicated server / online save) so it stays in the dropdown
    const cfg = loadConfig();
    const prev = Array.isArray(cfg.customSaveFiles) ? cfg.customSaveFiles : [];
    const next = [savPath, ...prev.filter((p) => path.resolve(p).toLowerCase() !== savPath.toLowerCase())].slice(0, 12);
    saveConfig({ customSaveFiles: next });
    return { canceled: false, filePath: savPath, ...parsed };
  });

  ipcMain.handle("rsdw:read-world-save", async (_evt, savPath) => {
    await ensurePersistenceMapReady();
    return readWorldSaveBuildings(savPath, { appDataRoot: appDataPaths.root });
  });

  ipcMain.handle("rsdw:implant-world-save", async (_evt, opts = {}) => {
    await ensurePersistenceMapReady();
    return implantBuildIntoWorldSave({
      ...opts,
      appDataRoot: appDataPaths.root,
    });
  });

  ipcMain.handle("rsdw:remove-world-save-buildings", (_evt, opts = {}) => {
    return removeBuildingsFromWorldSave(opts || {});
  });

  // Optional GitHub Support Packs (e.g., Smooth-Gray Builder's Resource for building & carving)
  ipcMain.handle("rsdw:support-paks-list", () => {
    return listOptionalSupportPacks({ appDataRoot: appDataPaths.root, envPaths });
  });
  ipcMain.handle("rsdw:support-paks-install", async (_evt, packId) => {
    const res = await installOptionalSupportPack(packId, {
      appDataRoot: appDataPaths.root,
      envPaths,
      onProgress: (p) => sendToRenderer("rsdw:support-pak-progress", { packId, ...p }),
    });
    sendToRenderer("rsdw:mods-changed", { reason: "support-pak-install", packId, kitId: res.kitId });
    return res;
  });
  ipcMain.handle("rsdw:support-paks-remove", (_evt, packId) => {
    const res = removeOptionalSupportPack(packId, { appDataRoot: appDataPaths.root, envPaths });
    sendToRenderer("rsdw:mods-changed", { reason: "support-pak-remove", packId });
    return res;
  });
  ipcMain.handle("rsdw:support-paks-save-modder-zip", async (_evt, packId) => {
    const packs = listOptionalSupportPacks({ appDataRoot: appDataPaths.root, envPaths });
    const pack = packs.find((p) => p.id === packId || p.kit_id === packId);
    const defaultName = pack?.modderZip?.fileName || "RSDW-Builders-Resource-SmoothGray.zip";
    const outDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(outDir, { recursive: true });
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Save Modder 3D Resource Pack (.glb + .obj + MEASUREMENTS.md)",
      defaultPath: path.join(outDir, defaultName),
      filters: [{ name: "ZIP Archive (.zip)", extensions: ["zip"] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const saved = await saveSupportPackModderZip(packId, res.filePath, {
      appDataRoot: appDataPaths.root,
      envPaths,
    });
    return { canceled: false, ...saved };
  });
  ipcMain.handle("rsdw:support-paks-read-measurements", (_evt, packId) => {
    return readSupportPackMeasurements(packId, { appDataRoot: appDataPaths.root, envPaths });
  });

  // Saved Projects Library (AppData/projects)
  ipcMain.handle("rsdw:list-projects", () => {
    return listProjects({ appDataRoot: appDataPaths.root });
  });
  ipcMain.handle("rsdw:get-project", (_evt, projectId) => {
    return getProject(projectId, { appDataRoot: appDataPaths.root });
  });
  ipcMain.handle("rsdw:save-project", (_evt, payload) => {
    const saved = saveProject(payload || {}, { appDataRoot: appDataPaths.root });
    invalidateStorageStatsCache();
    return saved;
  });
  ipcMain.handle("rsdw:duplicate-project", (_evt, { projectId, name = "" } = {}) => {
    const dup = duplicateProject(projectId, { name }, { appDataRoot: appDataPaths.root });
    invalidateStorageStatsCache();
    return dup;
  });
  ipcMain.handle("rsdw:rename-project", (_evt, { projectId, name = "", description = null } = {}) => {
    return renameProject(projectId, { name, description }, { appDataRoot: appDataPaths.root });
  });
  ipcMain.handle("rsdw:delete-project", (_evt, projectId) => {
    const res = deleteProject(projectId, { appDataRoot: appDataPaths.root });
    invalidateStorageStatsCache();
    return res;
  });
  ipcMain.handle("rsdw:export-project-dialog", async (_evt, { projectId, defaultName = "project", format = "project" } = {}) => {
    const outDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(outDir, { recursive: true });
    const safe = String(defaultName || "project").replace(/[^a-z0-9._-]+/gi, "_");
    const extSuffix = format === "build" ? ".json" : ".rsdwproject.json";
    const fileName = safe.endsWith(".json") ? safe : `${safe}${extSuffix}`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: format === "build" ? "Export Build JSON (rsdwtools.buildings.v1)" : "Export Project (.rsdwproject.json)",
      defaultPath: path.join(outDir, fileName),
      filters: [
        { name: "RSDW Project (.rsdwproject.json)", extensions: ["json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const out = exportProjectToFile(projectId, res.filePath, { format, appDataRoot: appDataPaths.root });
    return { canceled: false, ...out };
  });
  ipcMain.handle("rsdw:export-active-project-dialog", async (_evt, { defaultName = "project", payload = null } = {}) => {
    if (!payload) throw new Error("No active project data to export.");
    const outDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(outDir, { recursive: true });
    const safe = String(defaultName || "project").replace(/[^a-z0-9._-]+/gi, "_");
    const fileName = safe.endsWith(".json") ? safe : `${safe}.rsdwproject.json`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Export Active Project (.rsdwproject.json / .json)",
      defaultPath: path.join(outDir, fileName),
      filters: [
        { name: "RSDW Project / Build JSON (.json)", extensions: ["json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.mkdirSync(path.dirname(res.filePath), { recursive: true });
    fs.writeFileSync(res.filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    return { canceled: false, filePath: res.filePath };
  });

  // Preset & Blueprint Library (Prepackaged Starters + AppData User Presets)
  ipcMain.handle("rsdw:list-presets", () => {
    return listPresets({ envPaths });
  });
  ipcMain.handle("rsdw:load-preset", (_evt, presetId) => {
    return loadPresetBuild(presetId, { envPaths });
  });
  ipcMain.handle("rsdw:save-preset", (_evt, payload) => {
    return savePreset(payload || {}, { envPaths });
  });
  ipcMain.handle("rsdw:delete-preset", (_evt, presetId) => {
    return deletePreset(presetId);
  });
  ipcMain.handle("rsdw:export-preset-zip", async (_evt, { presetId, defaultName = "preset.rsdwpreset.zip" }) => {
    const outDir = path.join(appDataPaths.root, "exports");
    fs.mkdirSync(outDir, { recursive: true });
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Export Portable Preset (.rsdwpreset.zip)",
      defaultPath: path.join(outDir, path.basename(defaultName)),
      filters: [{ name: "RSDW Preset Bundle (.rsdwpreset.zip)", extensions: ["zip"] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const out = exportPresetZip(presetId, res.filePath, { envPaths });
    return { canceled: false, ...out };
  });
  ipcMain.handle("rsdw:import-preset-dialog", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Import Preset (.rsdwpreset.zip) or Build JSON",
      properties: ["openFile"],
      filters: [
        { name: "RSDW Presets & Builds (.rsdwpreset.zip, .json)", extensions: ["zip", "json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const preset = importPresetFile(res.filePaths[0], { envPaths });
    return { canceled: false, preset };
  });
  ipcMain.handle("rsdw:pick-preset-image", async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Choose Preset Cover Image",
      properties: ["openFile"],
      filters: [{ name: "Images (PNG, JPG, WebP)", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const filePath = res.filePaths[0];
    const ext = path.extname(filePath).toLowerCase().replace(".", "");
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext || "png"}`;
    const dataUrl = `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
    return { canceled: false, filePath, dataUrl };
  });

  async function linkKitAndSyncNexusMetadata(kitId, nexusMod, { forceRefresh = false } = {}) {
    let resolvedMod = nexusMod;
    if (typeof nexusMod === "string") {
      resolvedMod = await getNexusModById(nexusMod, { force: true });
      if (!resolvedMod) {
        throw new Error(`Could not find a Nexus Mods page for "${nexusMod}".`);
      }
    } else if (nexusMod?.modId && (forceRefresh || !nexusMod.version)) {
      try {
        const fresh = await getNexusModById(nexusMod.modId, { force: forceRefresh });
        if (fresh) resolvedMod = { ...nexusMod, ...fresh };
      } catch {}
    }

    const saved = saveKitNexusLink(kitId, resolvedMod);
    if (!saved) {
      applyKitNexusMetadata(kitId, null);
      sendToRenderer("rsdw:mods-changed", { reason: "nexus-unlink", kitId });
      return { matched: null, idTxtPaths: [], versionUpdated: false, version: "" };
    }

    const { resolved } = resolveInstalledKitSource(kitId, { forceGameScan: false });
    const gameModDir = resolved?.modDir || resolved?.parentModDir || "";
    const metaSync = applyKitNexusMetadata(kitId, saved, { gameModDir });
    sendToRenderer("rsdw:mods-changed", { reason: "nexus-link", kitId, nexus: saved });
    return {
      matched: saved,
      idTxtPaths: metaSync.idTxtPaths,
      versionUpdated: metaSync.versionUpdated,
      previousVersion: metaSync.previousVersion,
      version: metaSync.version,
    };
  }

  // RSDWBuilds.com Community Builds, Prefabs & Submission Packager
  ipcMain.handle("rsdw:rsdwbuilds-catalog", (_evt, { force = false } = {}) => {
    return listRsdwBuildsCatalog({ force: Boolean(force), envPaths });
  });
  ipcMain.handle("rsdw:list-favorites", () => {
    return [...loadFavoriteIds()];
  });
  ipcMain.handle("rsdw:toggle-favorite", (_evt, { id, favorite } = {}) => {
    const res = toggleFavoriteId(id, typeof favorite === "boolean" ? favorite : undefined);
    return res;
  });
  ipcMain.handle("rsdw:rsdwbuilds-load", (_evt, { dataset, slug, downloadUrl } = {}) => {
    return loadRsdwBuildBlueprint({ dataset, slug, downloadUrl });
  });
  ipcMain.handle("rsdw:rsdwbuilds-download-to-library", (_evt, entry = {}) => {
    return downloadRsdwBuildToLibrary(entry, { envPaths });
  });
  ipcMain.handle("rsdw:rsdwbuilds-submit-package", async (_evt, payload = {}) => {
    const cfg = loadConfig();
    const mergedProfile = {
      ...(cfg.profile || {}),
      ...(payload.profile || {}),
    };
    const safeSlug =
      String(payload.name || "build")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "build";
    const ds = payload.dataset === "builds" ? "builds" : "prefabs";
    const defaultName = `${ds}_${safeSlug}.zip`;
    let outPath = payload.outputPath || "";
    if (!outPath && !payload.skipDialog) {
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        title: "Save RSDWBuilds.com Submission Package (.zip)",
        defaultPath: defaultName,
        filters: [{ name: "RSDWBuilds Submission ZIP", extensions: ["zip"] }],
      });
      if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
      outPath = saveRes.filePath;
    }
    const res = packageRsdwBuildsSubmission({
      ...payload,
      profile: mergedProfile,
      outputPath: outPath,
    });
    if (!payload.skipDialog && res.zipPath && fs.existsSync(res.zipPath)) {
      try {
        shell.showItemInFolder(res.zipPath);
      } catch {}
    }
    return { canceled: false, ...res };
  });

  // Discord Rich Presence (native local IPC pipe — zero external dependencies)
  ipcMain.handle("rsdw:discord-rpc-status", () => {
    return discordRpc ? discordRpc.getStatus() : { enabled: false, connected: false, appId: "1059338982065983578" };
  });
  ipcMain.handle("rsdw:discord-rpc-update", (_evt, activity = {}) => {
    if (!discordRpc) return { enabled: false, connected: false };
    return discordRpc.setActivity(activity || {});
  });
  ipcMain.handle("rsdw:discord-rpc-toggle", (_evt, { enabled = true } = {}) => {
    const flag = Boolean(enabled);
    saveConfig({ discordRichPresence: flag });
    if (!discordRpc) return { enabled: flag, connected: false };
    return discordRpc.setEnabled(flag);
  });

  // Live Nexus Mods v2 GraphQL Lookup (no API key required, offline-cached)
  ipcMain.handle("rsdw:nexus-search", (_evt, { query, limit = 8, force = false } = {}) => {
    return searchNexusMods(query, { limit, force });
  });
  ipcMain.handle("rsdw:nexus-get-mod", (_evt, { modIdOrUrl, force = false } = {}) => {
    return getNexusModById(modIdOrUrl, { force });
  });
  ipcMain.handle("rsdw:nexus-category-mods", (_evt, { category = "Buildings", sort = "endorsements", limit = 40, force = false } = {}) => {
    return listNexusCategoryMods(category, { sort, limit, force });
  });
  ipcMain.handle("rsdw:nexus-auto-resolve", async (_evt, kitMeta) => {
    const kitId = kitMeta?.kitId || kitMeta?.kit_id || "";
    const { resolved } = kitId ? resolveInstalledKitSource(kitId, { forceGameScan: false }) : { resolved: null };
    const res = await autoResolveKitNexus(
      {
        ...(kitMeta || {}),
        parentModDir: kitMeta?.parentModDir || resolved?.parentModDir || resolved?.modDir || "",
      },
      { force: Boolean(kitMeta?.force) }
    );
    if (kitId && res?.matched) {
      const synced = await linkKitAndSyncNexusMetadata(kitId, res.matched, { forceRefresh: false });
      return { ...res, ...synced };
    }
    return res;
  });
  ipcMain.handle("rsdw:nexus-save-kit-link", async (_evt, { kitId, nexusMod, modIdOrUrl, forceRefresh = true } = {}) => {
    return linkKitAndSyncNexusMetadata(kitId, modIdOrUrl || nexusMod, { forceRefresh });
  });

  // Optional CurseForge Metadata & Kit Linking
  ipcMain.handle("rsdw:cf-search", (_evt, { query, limit = 8, force = false } = {}) => {
    return searchCurseForgeMods(query, { limit, force });
  });
  ipcMain.handle("rsdw:cf-get-mod", (_evt, { idOrUrlOrSlug, force = false } = {}) => {
    return getCurseForgeMod(idOrUrlOrSlug, { force });
  });
  ipcMain.handle("rsdw:cf-save-kit-link", async (_evt, { kitId, cfMod, idOrUrlOrSlug, forceRefresh = true } = {}) => {
    let resolvedMod = cfMod;
    if (typeof idOrUrlOrSlug === "string" && idOrUrlOrSlug.trim()) {
      resolvedMod = await getCurseForgeMod(idOrUrlOrSlug, { force: forceRefresh });
      if (!resolvedMod) {
        throw new Error(`Could not parse CurseForge URL, slug, or Project ID: "${idOrUrlOrSlug}".`);
      }
    }
    const saved = saveKitCurseForgeLink(kitId, resolvedMod);
    if (!saved) {
      applyKitCurseForgeMetadata(kitId, null);
      sendToRenderer("rsdw:mods-changed", { reason: "curseforge-unlink", kitId });
      return { matched: null, cfIdPaths: [] };
    }
    const { resolved } = resolveInstalledKitSource(kitId, { forceGameScan: false });
    const gameModDir = resolved?.modDir || resolved?.parentModDir || "";
    const metaSync = applyKitCurseForgeMetadata(kitId, saved, { gameModDir });
    sendToRenderer("rsdw:mods-changed", { reason: "curseforge-link", kitId, curseforge: saved });
    return { matched: saved, cfIdPaths: metaSync.cfIdPaths, version: metaSync.version };
  });
  ipcMain.handle("rsdw:confirm-dialog", async (_evt, { title = "Confirm", message = "Are you sure?", confirmLabel = "Confirm", cancelLabel = "Cancel" } = {}) => {
    const res = await dialog.showMessageBox(mainWindow, {
      type: "question",
      title: String(title || "Confirm"),
      message: String(message || "Are you sure?"),
      buttons: [String(confirmLabel || "Confirm"), String(cancelLabel || "Cancel")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    try { mainWindow?.focus(); } catch {}
    return res.response === 0;
  });

  ipcMain.handle("rsdw:open-external-url", (_evt, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    return false;
  });
}

function updateSplash(text, pct) {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safeText = JSON.stringify(String(text || ""));
  const safeVer = JSON.stringify(app.getVersion());
  splashWindow.webContents
    .executeJavaScript(`window.__setSplashStatus && window.__setSplashStatus(${safeText}, ${Number(pct) || 0}, ${safeVer});`)
    .catch(() => {});
}

function setSplashReady() {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safeVer = JSON.stringify(app.getVersion());
  splashWindow.webContents
    .executeJavaScript(`window.__setSplashReady && window.__setSplashReady(${safeVer});`)
    .catch(() => {});
  try {
    splashWindow.focus();
  } catch {}
}

async function createSplashWindow() {
  const splashPath = path.join(__dirname, "splash.html");
  if (!fs.existsSync(splashPath)) return null;
  const win = new BrowserWindow({
    width: 520,
    height: 332,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    center: true,
    show: false,
    skipTaskbar: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "splash-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await win.loadFile(splashPath);
  win.show();
  return win;
}

async function createMainWindow() {
  const envPaths = resolvePaths();
  const appDataPaths = ensureAppDataDirs();

  // Sync Electron nativeTheme with saved studio theme so OS file pickers match Dark/Light
  try {
    const bootCfg = loadConfig();
    nativeTheme.themeSource = bootCfg?.theme === "light" ? "light" : "dark";
  } catch {}

  // Remove native system menu bar so the custom themed header acts as the unified window frame
  Menu.setApplicationMenu(null);

  const isSmokeTest = process.argv.includes("--smoke-test");
  const skipSplashWait = isSmokeTest || process.env.RSDW_SKIP_SPLASH === "1";
  const splashShownAt = Date.now();
  let mainWindowRevealed = false;
  let enterStudioFromSplash = () => {};

  if (!isSmokeTest) {
    splashWindow = await createSplashWindow().catch((err) => {
      console.error("[RSDW] createSplashWindow failed:", err);
      return null;
    });
    updateSplash("Starting offline studio server...", 24);
  }

  offlineServer = createOfflineServer({
    websiteDir: envPaths.websiteDir,
    siblingRepoRoot: envPaths.siblingRepoRoot,
    bundledPresetsDir: resolveBundledPresetsDir(envPaths),
    envPaths,
    appVersion: app.getVersion(),
    onCoopRemoteAsset: async (relPath, res) => {
      if (coopGuest && coopGuest.connected) {
        await coopGuest.proxyRemoteModAsset(relPath, res);
        return;
      }
      res.writeHead(404);
      res.end("No active Co-Op guest session");
    },
    onCompanionSyncPaks: (opts) => runCompanionPaksSync({ ...(opts || {}), envPaths }),
    onCompanionLibraryChanged: (info) =>
      sendToRenderer("rsdw:mods-changed", { reason: info?.reason || "companion-export", ...(info || {}) }),
    onBridgeRpc: async (method, params) => {
      if (method === "capture_window") {
        if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Window not open");
        const img = await mainWindow.webContents.capturePage();
        const size = img.getSize();
        return { dataUrl: img.toDataURL(), width: size.width, height: size.height };
      }
      if (method === "capture_splash") {
        if (!splashWindow || splashWindow.isDestroyed()) return { visible: false, dataUrl: "" };
        const img = await splashWindow.webContents.capturePage();
        const size = img.getSize();
        return { visible: true, dataUrl: img.toDataURL(), width: size.width, height: size.height };
      }
      if (method === "dismiss_splash") {
        enterStudioFromSplash();
        return { dismissed: true, mainWindowRevealed };
      }
      if (method === "get_live_player") {
        return readLiveBridgeStateAsync();
      }
      if (method === "list_profiles") {
        const profiles = listWorkspaceProfiles();
        return {
          activeProfile: profiles.find((p) => p.active) || getActiveWorkspaceProfile(),
          profiles,
        };
      }
      if (method === "switch_profile") {
        const targetId = String(params?.profile_id || params?.profileId || "").trim().toLowerCase();
        const existing = listWorkspaceProfiles().find((p) => p.id === targetId);
        let result;
        if (!existing && params?.create_if_missing !== false && (targetId || params?.name)) {
          result = createWorkspaceProfile({
            id: targetId,
            name: params?.name || targetId || "AI Agent Testing Sandbox",
            kind: params?.kind || "agent",
            description: params?.description || "Isolated profile for testing building kits safely.",
            inheritMainKits: params?.inherit_main_kits !== false,
            activate: true,
          });
        } else {
          result = setActiveWorkspaceProfile(targetId || "main");
        }
        invalidateMergedCatalogCache();
        offlineServer?.invalidateCatalogCache?.();
        sendToRenderer("rsdw:mods-changed", { reason: "profile-switched", profileId: result.activeProfile?.id });
        return result;
      }
      if (method === "profile_impact_report") {
        return analyzeProfileImpact(String(params?.profile_id || params?.profileId || ""));
      }
      if (method === "reset_profile") {
        const targetId = String(params?.profile_id || params?.profileId || getActiveWorkspaceProfile().id || "");
        const res = resetWorkspaceProfile(targetId);
        invalidateMergedCatalogCache();
        offlineServer?.invalidateCatalogCache?.();
        sendToRenderer("rsdw:mods-changed", { reason: "profile-reset", profileId: targetId });
        return res;
      }
      if (method === "promote_kit_to_main") {
        const res = promoteKitToMain(String(params?.kit_id || params?.kitId || ""), {
          fromProfileId: String(params?.profile_id || params?.fromProfileId || ""),
        });
        offlineServer?.invalidateCatalogCache?.();
        sendToRenderer("rsdw:mods-changed", { reason: "kit-promoted", kitId: res.kit?.kit_id });
        return res;
      }
      if (method === "export_3d") {
        const result = await invokeRendererBridgeRpc("export_3d", params || {}, 90000);
        const exportsDir = path.join(appDataPaths.root, "exports");
        fs.mkdirSync(exportsDir, { recursive: true });
        if (result.format === "glb") {
          const dest = params?.output_path
            ? path.resolve(params.output_path)
            : path.join(exportsDir, result.defaultFileName || "rsdw_build.glb");
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const buf = Buffer.from(result.binaryBase64, "base64");
          fs.writeFileSync(dest, buf);
          return {
            ok: true,
            format: "glb",
            filePath: dest,
            byteLength: buf.length,
            stats: result.stats,
            materialCount: result.materialManifest?.materials?.length || 0,
          };
        }
        const outDir = params?.output_path
          ? path.resolve(params.output_path)
          : path.join(exportsDir, result.defaultFolderName || "rsdw_build_3d");
        fs.mkdirSync(outDir, { recursive: true });
        let totalBytes = 0;
        const written = [];
        for (const f of result.files || []) {
          const rel = String(f.relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
          if (!rel || rel.includes("..")) continue;
          const full = path.join(outDir, rel);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          const buf = typeof f.base64 === "string"
            ? Buffer.from(f.base64, "base64")
            : Buffer.from(String(f.text ?? ""), "utf8");
          fs.writeFileSync(full, buf);
          totalBytes += buf.length;
          written.push(rel);
        }
        return {
          ok: true,
          format: result.format,
          outputDir: outDir,
          fileCount: written.length,
          totalBytes,
          files: written,
          stats: result.stats,
        };
      }
      if (method === "verify_mod_mounts") {
        const buildJson =
          params?.build_json ||
          (await invokeRendererBridgeRpc("export_build", { build_name: params?.build_name || "Preflight Check" }));
        const cfg = loadConfig();
        const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
        const liveState = await readLiveBridgeStateAsync();
        const kits = listInstalledKits();
        return verifyBuildModMounts({ buildJson, installs, liveState, kits });
      }
      if (method === "spawn_in_game") {
        const buildJson =
          params?.build_json ||
          (await invokeRendererBridgeRpc("export_build", { build_name: params?.build_name || "Live Spawn" }));
        const cfg = loadConfig();
        const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
        const liveState = await readLiveBridgeStateAsync();
        const kits = listInstalledKits();
        const mountCheck = verifyBuildModMounts({ buildJson, installs, liveState, kits });
        const allowPartial = Boolean(params?.allow_partial);
        if (!mountCheck.readyToPush && !allowPartial) {
          const missingList = mountCheck.mods
            .filter((m) => m.status !== "mounted_live" && m.status !== "installed_on_disk")
            .map((m) => `${m.kitName} (${m.statusLabel})`)
            .join(", ");
          throw new Error(`Push blocked: required mod(s) not mounted in game: ${missingList}. Pass allow_partial=true to skip unmounted pieces.`);
        }
        const dispatched = await sendSpawnBuildCommand({
          buildJson,
          mode: params?.mode || "in_front_of_player",
          ghost: Boolean(params?.ghost),
          freeBuild: params?.free_build !== false,
          allowPartial,
          forwardCm: Number(params?.forward_cm ?? 400),
          yawOffset: Number(params?.yaw_offset ?? 0),
          zOffset: Number(params?.z_offset ?? 0),
        });
        return { ...dispatched, mountCheck };
      }
      return invokeRendererBridgeRpc(method, params);
    },
  });
  const desiredPort = isSmokeTest ? 0 : Number(process.env.RSDW_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
  serverInfo = await offlineServer.start(desiredPort, { fallbackToEphemeral: true });
  updateSplash("Loading catalog, mod kits & preset library...", 58);

  updateManager = createUpdateManager({
    sendToRenderer,
    onBeforeInstall: async () => {
      if (discordRpc) {
        try { discordRpc.destroy(); } catch {}
        discordRpc = null;
      }
      removeBridgeDiscoveryFile();
      if (offlineServer) {
        await offlineServer.stop().catch(() => {});
        offlineServer = null;
      }
    },
  });
  if (!isSmokeTest) {
    const initCfg = loadConfig();
    discordRpc = createDiscordRpcManager({
      enabled: initCfg.discordRichPresence !== false,
      onStatusChange: (status) => sendToRenderer("rsdw:discord-rpc-status-changed", status),
    });
    // Start always-on LAN Presence & Radar so computers on the LAN discover each other automatically
    ensureLanPresenceStarted().catch(() => {});
  }
  registerIpcHandlers(envPaths);

  const iconPath = path.join(envPaths.websiteDir, "shared", "assets", "favicon_io", "android-chrome-512x512.png");
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1120,
    minHeight: 700,
    title: "RSDW Base Builder — Offline & Modded Edition",
    backgroundColor: "#0c0c0f",
    frame: false,
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("maximize", () => sendToRenderer("rsdw:win-maximized-changed", true));
  mainWindow.on("unmaximize", () => sendToRenderer("rsdw:win-maximized-changed", false));

  // Global keyboard shortcuts since native menu bar is hidden
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const ctrl = input.control || input.meta;
    if (ctrl && input.shift && input.key.toLowerCase() === "i") {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    } else if (input.key === "F12") {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    } else if (ctrl && input.key.toLowerCase() === "m") {
      sendToRenderer("rsdw:open-mod-manager", { tab: "kits" });
      event.preventDefault();
    } else if (ctrl && input.key === "`") {
      sendToRenderer("rsdw:toggle-console", {});
      event.preventDefault();
    } else if (ctrl && input.key.toLowerCase() === "r") {
      mainWindow.webContents.reload();
      event.preventDefault();
    } else if (ctrl && !input.shift && input.key.toLowerCase() === "s") {
      sendToRenderer("rsdw:save-project", {});
      event.preventDefault();
    }
  });

  const smokeErrors = [];
  if (isSmokeTest) {
    mainWindow.webContents.on("console-message", (_evt, level, message) => {
      if (level >= 2) smokeErrors.push(message);
    });
    mainWindow.webContents.on("render-process-gone", (_evt, details) => {
      smokeErrors.push(`Renderer crashed: ${details.reason}`);
    });
  }

  mainWindow.webContents.on("did-start-navigation", (_evt, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) rendererBridgeReady = false;
  });

  mainWindow.once("ready-to-show", () => {
    enterStudioFromSplash = () => {
      if (mainWindowRevealed) return;
      mainWindowRevealed = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      if (splashWindow && !splashWindow.isDestroyed()) {
        const sw = splashWindow;
        splashWindow = null;
        sw.close();
      }
      // Pre-warm game installs cache and auto-replace any missing or outdated UE4SS bridge DLLs
      setTimeout(() => {
        try {
          const cfg = loadConfig();
          const installs = getCachedGameInstalls(cfg.gameInstallPath || "");
          const synced = syncInstalledBridgeMods({ installs, envPaths: getEffectiveBridgeEnvPaths(envPaths), installMissing: true, pakMode: cfg.bridgePakMode || "auto" });
          if (synced.updated.length) {
            invalidateGameInstallsCache();
          }
        } catch {}
      }, 400);
    };

    if (!isSmokeTest) {
      if (skipSplashWait || !splashWindow || splashWindow.isDestroyed()) {
        updateSplash("Studio ready!", 100);
        const minSplashMs = 260;
        const delay = Math.max(0, minSplashMs - (Date.now() - splashShownAt));
        setTimeout(() => enterStudioFromSplash(), delay);
      } else {
        // Persistent splash screen: stays visible at 100% until the user presses Enter or clicks Continue
        setSplashReady();
        ipcMain.removeAllListeners("rsdw:splash-enter");
        ipcMain.once("rsdw:splash-enter", () => enterStudioFromSplash());
        splashWindow.once("closed", () => {
          splashWindow = null;
          if (!mainWindowRevealed && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
        });
      }
    }
    const cfg = loadConfig();
    if (!isSmokeTest && cfg.autoCheckUpdates && !cfg.offlineMode) {
      setTimeout(() => updateManager?.checkForUpdates({ manual: false }), 3000);
    }
  });

  const popoutWindows = new Set();

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === "rsdw-panel-assets" || frameName === "rsdw-panel-inspector") {
      const isAssets = frameName === "rsdw-panel-assets";
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          title: isAssets ? "Assets — RSDW Base Builder" : "Selection & Placed — RSDW Base Builder",
          width: isAssets ? 372 : 356,
          height: 820,
          minWidth: 280,
          minHeight: 420,
          autoHideMenuBar: true,
          backgroundColor: "#0e1014",
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
        },
      };
    }
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("did-create-window", (childWin, details) => {
    if (details?.frameName !== "rsdw-panel-assets" && details?.frameName !== "rsdw-panel-inspector") return;
    childWin.setMenuBarVisibility(false);
    popoutWindows.add(childWin);
    childWin.on("closed", () => {
      popoutWindows.delete(childWin);
    });
  });

  mainWindow.on("closed", () => {
    for (const w of popoutWindows) {
      try {
        if (!w.isDestroyed()) w.close();
      } catch {}
    }
    popoutWindows.clear();
  });

  updateSplash("Initializing 3D viewport & live game bridge...", 84);
  await mainWindow.loadURL(`${serverInfo.url}/index.html`);

  if (isSmokeTest) {
    const startMs = Date.now();
    let result = null;
    while (Date.now() - startMs < 20000) {
      result = await mainWindow.webContents.executeJavaScript(`(() => ({
        hasDesktopApi: Boolean(window.rsdwDesktop?.isDesktop),
        hasBridge: Boolean(window.__RSDW_DESKTOP_BRIDGE__),
        hasDesktopUi: Boolean(window.__RSDW_DESKTOP_UI__),
        hasConsole: Boolean(window.__RSDW_CONSOLE__),
        hasWindowControls: Boolean(document.getElementById("desktop-win-close")),
        targetCount: window.__RSDW_DESKTOP_BRIDGE__?.getCatalog?.()?.targets?.length || 0,
        moddedCount: (window.__RSDW_DESKTOP_BRIDGE__?.getCatalog?.()?.targets || []).filter(t => t.is_modded).length,
        modKitsCount: (window.__RSDW_DESKTOP_BRIDGE__?.getModKits?.() || []).length,
        modBtnPresent: Boolean(document.getElementById("desktop-mod-kits-btn")),
        statusText: document.getElementById("asset-status")?.textContent || ""
      }))()`);
      if (result.hasDesktopUi && result.hasConsole && result.targetCount > 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    // Exercise live MCP HTTP RPC end-to-end inside the smoke test!
    let mcpTest = { ok: false };
    try {
      const rpcRes = await fetch(`${serverInfo.url}/api/mcp/rpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "get_scene", params: {} }),
      });
      const rpcJson = await rpcRes.json();
      mcpTest = { ok: Boolean(rpcJson.ok), placements: rpcJson.result?.placements?.length ?? -1 };
    } catch (err) {
      mcpTest = { ok: false, error: err.message };
    }

    // If modded pieces are installed, place one via live MCP RPC, verify export JSON, and clear!
    let moddedPlaceTest = { skipped: true };
    if (result?.moddedCount > 0) {
      try {
        const searchRes = await fetch(`${serverInfo.url}/api/mcp/rpc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ method: "search_assets", params: { modded_only: true, limit: 3 } }),
        }).then((r) => r.json());
        const firstMod = searchRes.result?.items?.[0];
        if (firstMod) {
          const placeRes = await fetch(`${serverInfo.url}/api/mcp/rpc`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              method: "place_pieces",
              params: {
                collection: "SmokeTestModded",
                pieces: [{ target: firstMod.target_id, x: 0, y: 0, z: 0, yaw: 90 }],
              },
            }),
          }).then((r) => r.json());
          const expRes = await fetch(`${serverInfo.url}/api/mcp/rpc`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ method: "export_build", params: { build_name: "Modded Smoke" } }),
          }).then((r) => r.json());
          await fetch(`${serverInfo.url}/api/mcp/rpc`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ method: "clear_build", params: {} }),
          });
          moddedPlaceTest = {
            skipped: false,
            targetName: firstMod.display_name,
            placedCount: placeRes.result?.placed?.length || 0,
            exportedPieces: expRes.result?.count || 0,
            exportedClass: expRes.result?.pieces?.[0]?.class_name || "",
          };
        }
      } catch (err) {
        moddedPlaceTest = { skipped: false, error: err.message };
      }
    }

    const elapsedMs = Date.now() - startMs;
    console.log("SMOKE_RESULT:", JSON.stringify({ ...result, mcpTest, moddedPlaceTest, elapsedMs, errors: smokeErrors }));
    await offlineServer.stop().catch(() => {});
    const ok =
      result?.hasDesktopApi &&
      result?.hasBridge &&
      result?.hasDesktopUi &&
      result?.hasConsole &&
      result?.hasWindowControls &&
      result?.targetCount > 0 &&
      mcpTest.ok &&
      (moddedPlaceTest.skipped || (moddedPlaceTest.placedCount === 1 && moddedPlaceTest.exportedPieces === 1));
    app.exit(ok ? 0 : 1);
    return;
  }

  if (process.argv.includes("--dev")) {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }
}

app.whenReady().then(createMainWindow).catch((err) => {
  console.error("Failed to launch RSDW Base Builder:", err);
  app.quit();
});

app.on("window-all-closed", async () => {
  if (coopLanPresence) {
    try { coopLanPresence.stop(); } catch {}
    coopLanPresence = null;
  }
  if (coopLanScanner) {
    try { coopLanScanner.stop(); } catch {}
    coopLanScanner = null;
  }
  if (coopHost) {
    try { await coopHost.stop(); } catch {}
    coopHost = null;
  }
  if (coopGuest) {
    try { await coopGuest.disconnect(); } catch {}
    coopGuest = null;
  }
  if (discordRpc) {
    try {
      discordRpc.destroy();
    } catch {}
    discordRpc = null;
  }
  removeBridgeDiscoveryFile();
  if (offlineServer) {
    await offlineServer.stop().catch(() => {});
  }
  app.quit();
});
