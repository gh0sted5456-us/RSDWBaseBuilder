const fs = require("node:fs");
const path = require("node:path");
const { loadConfig, ensureAppDataDirs } = require("./appdata");
const { listInstalledKits } = require("./mod-diff");
const { loadDropInZipKits } = require("./zip-kits");
const { listPresets, loadPresetBuild, savePreset, toggleFavoriteId } = require("./presets");
const { listProjects, getProject, saveProject } = require("./projects");
const { detectGameInstalls, inspectGameInstall, scanBuilderModsDirectory, resolveMissingModsInGame } = require("./game-detector");
const {
  NATIVE_BRIDGE_URL,
  getBridgeHealthReport,
  verifyBuildModMounts,
  sendSpawnBuildCommand,
  sendCaptureNearbyCommand,
  sendDeleteGhostsCommand,
  sendCancelBridgeCommand,
  extractUeModLeafName,
} = require("./game-bridge");

const COMPANION_API_VERSION = "1.0.0";
const PAKS_DIFF_CACHE_TTL_MS = 45000;
const INSTALLS_CACHE_TTL_MS = 60000;
const paksDiffCache = new Map(); // cacheKey -> { ts, value }
const installsCache = new Map(); // cacheKey -> { ts, value }

function invalidateCompanionPaksCache(appDataRoot = "") {
  if (!appDataRoot) {
    paksDiffCache.clear();
    installsCache.clear();
    return;
  }
  for (const key of [...paksDiffCache.keys()]) {
    if (key.startsWith(`${appDataRoot}|`)) paksDiffCache.delete(key);
  }
  for (const key of [...installsCache.keys()]) {
    if (key.startsWith(`${appDataRoot}|`)) installsCache.delete(key);
  }
}

function getCachedInstallsForCompanion(cfg, appDataRoot = "", { force = false } = {}) {
  const configured =
    Array.isArray(cfg?.gameInstallPaths) && cfg.gameInstallPaths.length
      ? cfg.gameInstallPaths
      : cfg?.gameInstallPath || "";
  const cacheKey = `${appDataRoot || "default"}|${JSON.stringify(configured)}`;
  const hit = installsCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.ts < INSTALLS_CACHE_TTL_MS) {
    return hit.value;
  }
  const value = detectGameInstalls(configured);
  installsCache.set(cacheKey, { ts: Date.now(), value });
  return value;
}

function normalizeModKey(raw) {
  return String(raw || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/(_p|_windows|_wingdk|_win64)$/i, "")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
}

/**
 * Computes a complete live diff between:
 *  - Mods/Paks loaded in RuneScape: Dragonwilds (live UE4SS mountedModRoots + scanned game mod folders)
 *  - Building kits cached inside RSDW Base Builder (AppData registry + drop-in .rsdwbuilder.zip kits)
 */
async function computeLoadedVsCachedPaksDiff({
  appDataRoot = "",
  envPaths = {},
  bridgeUrl = NATIVE_BRIDGE_URL,
  liveHealth = null,
  skipBridge = false,
  force = false,
} = {}) {
  const cfg = loadConfig(appDataRoot);
  const mountedKey = Array.isArray(liveHealth?.live?.player?.mountedModRoots)
    ? liveHealth.live.player.mountedModRoots.join(",")
    : skipBridge
      ? "skip"
      : "live";
  const diffCacheKey = `${appDataRoot || "default"}|${bridgeUrl}|${mountedKey}`;
  if (!force) {
    const cached = paksDiffCache.get(diffCacheKey);
    if (cached && Date.now() - cached.ts < PAKS_DIFF_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const installs = getCachedInstallsForCompanion(cfg, appDataRoot, { force });
  const primaryInstall = installs[0] || null;

  const health =
    liveHealth ||
    (skipBridge
      ? null
      : await getBridgeHealthReport({
          installs,
          envPaths,
          appDataRoot,
          bridgeUrl,
          pakMode: cfg.bridgePakMode || "auto",
        }).catch(() => null));

  const mountedModRoots = Array.isArray(health?.live?.player?.mountedModRoots)
    ? health.live.player.mountedModRoots.filter(Boolean)
    : [];

  // Cached kits in RSDW Base Builder
  const regKits = listInstalledKits(appDataRoot) || [];
  const dropIn = loadDropInZipKits({ appDataRoot, includeGameInstall: true });
  const cachedKits = [];
  const cachedByKey = new Map();

  for (const k of regKits) {
    const entry = {
      id: k.id,
      name: k.name || k.id,
      version: k.version || "1.0.0",
      pieceCount: Number(k.pieceCount ?? k.piece_count ?? k.counts?.total ?? 0),
      enabled: k.enabled !== false,
      source: "cached",
      sourcePath: k.sourcePath || k.source_path || "",
      modRoots: Array.isArray(k.modRoots) ? k.modRoots : Array.isArray(k.ue_mount_roots) ? k.ue_mount_roots : [],
      updatedAtUtc: k.updatedAtUtc || k.updated_at_utc || k.importedAtUtc || "",
    };
    cachedKits.push(entry);
    const keys = [
      normalizeModKey(k.id),
      normalizeModKey(k.name),
      ...(entry.modRoots || []).map((r) => normalizeModKey(extractUeModLeafName(r) || r)),
    ].filter(Boolean);
    for (const key of keys) cachedByKey.set(key, entry);
  }
  for (const z of dropIn.kits || []) {
    const entry = {
      id: z.id,
      name: z.name || z.id,
      version: z.version || "1.0.0",
      pieceCount: Number(z.pieceCount || 0),
      enabled: true,
      source: "dropin_zip",
      sourcePath: z.zipPath || "",
      modRoots: [],
      updatedAtUtc: z.updatedAtUtc || "",
    };
    cachedKits.push(entry);
    const k1 = normalizeModKey(z.id);
    const k2 = normalizeModKey(z.name);
    if (k1 && !cachedByKey.has(k1)) cachedByKey.set(k1, entry);
    if (k2 && !cachedByKey.has(k2)) cachedByKey.set(k2, entry);
  }

  // Gather game mods: union of mountedModRoots (from live game) + scanned game install mods (RuneSchema, PakTrios, LogicMods)
  const gameModMap = new Map();
  const skipBuiltIn = new Set(["game", "engine", "rsdragonwilds", "rsdwbuilderbridge", "settingsmenu", "runeschema", "bpmodloadermod"]);

  for (const root of mountedModRoots) {
    const leaf = extractUeModLeafName(root) || String(root).replace(/^\/+/, "");
    const key = normalizeModKey(leaf);
    if (!key || skipBuiltIn.has(key)) continue;
    gameModMap.set(key, {
      key,
      name: leaf,
      mountRoot: root,
      mountedLive: true,
      sourcePath: "",
      kind: "mounted_live",
    });
  }

  if (primaryInstall) {
    const scannedMods = [
      ...(primaryInstall.runeSchemaMods || []).map((m) => ({
        name: m.name || path.basename(m.dir || ""),
        sourcePath: m.dir || "",
        kind: "runeschema",
      })),
      ...(primaryInstall.pakMods || []).map((m) => ({
        name: m.name || m.stem || path.basename(m.path || m.dir || ""),
        sourcePath: m.path || m.dir || "",
        kind: m.kind || "pak",
      })),
    ];
    for (const m of scannedMods) {
      const key = normalizeModKey(m.name);
      if (!key || skipBuiltIn.has(key)) continue;
      const existing = gameModMap.get(key);
      if (existing) {
        if (!existing.sourcePath && m.sourcePath) existing.sourcePath = m.sourcePath;
        if (m.kind && existing.kind === "mounted_live") existing.kind = m.kind;
      } else {
        gameModMap.set(key, {
          key,
          name: m.name,
          mountRoot: "",
          mountedLive: false,
          sourcePath: m.sourcePath,
          kind: m.kind,
        });
      }
    }
  }

  // Try resolving exact file paths for any live-mounted mods lacking a sourcePath
  const unresolvedNames = [...gameModMap.values()].filter((m) => !m.sourcePath).map((m) => m.name);
  if (unresolvedNames.length && primaryInstall) {
    try {
      const resolved = resolveMissingModsInGame({
        missingRows: unresolvedNames.map((n) => ({ piece_data_name: `/${n}/Building` })),
        installs,
        installedKits: regKits,
      });
      for (const act of resolved?.actions || []) {
        const key = normalizeModKey(act.kitName || act.modId || "");
        const rec = gameModMap.get(key);
        if (rec && act.sourcePath) {
          rec.sourcePath = act.sourcePath;
          rec.kind = act.sourceKind || rec.kind;
        }
      }
    } catch {}
  }

  const synced = [];
  const missingInProgram = [];
  const loadedGameMods = [];

  for (const mod of gameModMap.values()) {
    const cached = cachedByKey.get(mod.key) || null;
    const item = {
      id: cached?.id || mod.key,
      name: mod.name,
      mountRoot: mod.mountRoot,
      mountedLive: mod.mountedLive,
      kind: mod.kind,
      sourcePath: mod.sourcePath,
      cached: Boolean(cached),
      cachedKitId: cached?.id || "",
      cachedPieceCount: cached?.pieceCount || 0,
      cachedEnabled: cached ? cached.enabled : false,
    };
    loadedGameMods.push(item);
    if (cached) synced.push(item);
    else missingInProgram.push(item);
  }

  const gameKeySet = new Set(gameModMap.keys());
  const cachedOnly = cachedKits.filter((k) => {
    const keys = [normalizeModKey(k.id), normalizeModKey(k.name), ...(k.modRoots || []).map((r) => normalizeModKey(extractUeModLeafName(r) || r))];
    return !keys.some((key) => gameKeySet.has(key));
  });

  const result = {
    ok: true,
    gameRoot: primaryInstall?.gameRoot || "",
    bridgeOnline: Boolean(health?.live?.online),
    inWorld: Boolean(health?.live?.inWorld),
    mountedModRoots,
    loadedGameMods,
    synced,
    missingInProgram,
    cachedKits,
    cachedOnly,
    summary: {
      gameModsCount: loadedGameMods.length,
      cachedKitsCount: cachedKits.length,
      syncedCount: synced.length,
      missingCount: missingInProgram.length,
    },
  };
  paksDiffCache.set(diffCacheKey, { ts: Date.now(), value: result });
  return result;
}

function summarizeRequiredMods(buildJson) {
  const pieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  const mods = new Set();
  for (const p of pieces) {
    const ref = String(p?.piece_data_name || p?.class_name || "");
    const m = ref.match(/\/([A-Za-z0-9_-]+)\//);
    if (!m) continue;
    const root = m[1];
    if (/^(Game|Engine|Script)$/i.test(root)) continue;
    mods.add(root);
  }
  return [...mods];
}

/**
 * Handles all /api/companion/v1/* HTTP requests for Settings Menu & external mods.
 * Returns true if the request was handled, false otherwise.
 */
async function handleCompanionApiRequest(req, res, pathname, urlObj, ctx) {
  if (!pathname.startsWith("/api/companion/v1")) return false;
  const {
    appDataRoot = "",
    bundledPresetsDir = "",
    envPaths = {},
    serverBaseUrl = "",
    appVersion = "1.0.0",
    bridgeUrl = NATIVE_BRIDGE_URL,
    readBodyJson,
    sendJson,
    onSyncPaks = null,
    onLibraryChanged = null,
  } = ctx;

  // Allow local WebView2 / Settings Menu UI requests cleanly (always send Content-Length so Node never uses chunked encoding!)
  const send = (status, payload) => {
    const buf = Buffer.from(JSON.stringify(payload), "utf8");
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": buf.length,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept",
    });
    res.end(buf);
  };

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept",
    });
    res.end();
    return true;
  }

  const route = pathname.slice("/api/companion/v1".length) || "/";

  try {
    // 1. GET /api/companion/v1/health — Unified Desktop App + Bridge + Settings Menu + Pak Sync summary
    // Note: pass ?skipBridge=1 from the in-game Settings Menu companion app to avoid circular loopback back to 127.0.0.1:47835!
    if (req.method === "GET" && (route === "/" || route === "/health")) {
      const skipBridge =
        urlObj?.searchParams?.get("skipBridge") === "1" ||
        urlObj?.searchParams?.get("skipBridge") === "true";
      const force =
        urlObj?.searchParams?.get("force") === "1" ||
        urlObj?.searchParams?.get("force") === "true";
      const cfg = loadConfig(appDataRoot);
      const installs = getCachedInstallsForCompanion(cfg, appDataRoot, { force });
      const health = skipBridge
        ? null
        : await getBridgeHealthReport({
            installs,
            envPaths,
            appDataRoot,
            bridgeUrl,
            pakMode: cfg.bridgePakMode || "auto",
          });
      const diff = await computeLoadedVsCachedPaksDiff({
        appDataRoot,
        envPaths,
        bridgeUrl,
        liveHealth: health,
        skipBridge,
        force,
      });
      const presets = listPresets({ appDataRoot, envPaths });
      const projects = listProjects({ appDataRoot });
      send(200, {
        ok: true,
        apiVersion: COMPANION_API_VERSION,
        appVersion,
        companionApiUrl: serverBaseUrl ? `${serverBaseUrl}/api/companion/v1` : "",
        nativeBridgeUrl: bridgeUrl,
        bridge: health
          ? {
              healthState: health.healthState,
              pillLabel: health.pillLabel,
              headline: health.headline,
              online: Boolean(health.live?.online),
              inWorld: Boolean(health.live?.inWorld),
              canSpawn: Boolean(health.live?.canSpawn),
              bridgeVersion: health.live?.player?.bridgeVersion || health.installs?.bundled?.version || "",
              player: health.live?.player || null,
              settingsMenuDetected: Boolean(health.installs?.settingsMenuDetected),
              bridgePakMode: cfg.bridgePakMode || "auto",
              targets: (health.installs?.targets || []).map((t) => ({
                platform: t.platform,
                installed: t.installed,
                installedVersion: t.installedVersion,
                settingsMenuDetected: t.settingsMenuDetected,
                effectivePakRoute: t.effectivePakRoute,
                pakDir: t.pakDir,
                pakInstalled: t.pakInstalled,
              })),
            }
          : {
              healthState: "skipped",
              pillLabel: "App Ready",
              headline: "Desktop Companion API Ready",
              online: true,
              inWorld: false,
              canSpawn: false,
              bridgeVersion: "",
              player: null,
              settingsMenuDetected: false,
              bridgePakMode: cfg.bridgePakMode || "auto",
              targets: [],
            },
        paks: diff.summary,
        library: {
          presetsCount: presets.length,
          projectsCount: projects.length,
        },
      });
      return true;
    }

    // 2. GET /api/companion/v1/paks/diff — Live Loaded Game Paks vs Cached Program Paks
    if (req.method === "GET" && route === "/paks/diff") {
      const skipBridge =
        urlObj?.searchParams?.get("skipBridge") === "1" ||
        urlObj?.searchParams?.get("skipBridge") === "true";
      const force =
        urlObj?.searchParams?.get("force") === "1" ||
        urlObj?.searchParams?.get("force") === "true";
      const diff = await computeLoadedVsCachedPaksDiff({
        appDataRoot,
        envPaths,
        bridgeUrl,
        skipBridge,
        force,
      });
      send(200, diff);
      return true;
    }

    // 3. POST /api/companion/v1/paks/sync — In-game -> Desktop App pull/cache request!
    if (req.method === "POST" && route === "/paks/sync") {
      const body = await readBodyJson(req);
      const requestedMods = Array.isArray(body?.modNames)
        ? body.modNames.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      const requestedPaths = Array.isArray(body?.pakPaths)
        ? body.pakPaths.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      const autoDiscoverMissing = body?.autoDiscoverMissing !== false;
      invalidateCompanionPaksCache(appDataRoot);

      if (typeof onSyncPaks === "function") {
        const result = await onSyncPaks({
          modNames: requestedMods,
          pakPaths: requestedPaths,
          autoDiscoverMissing,
        });
        invalidateCompanionPaksCache(appDataRoot);
        send(200, { ok: true, ...result });
        return true;
      }

      // Fallback when running standalone (e.g. unit tests without Electron main handler)
      const diff = await computeLoadedVsCachedPaksDiff({ appDataRoot, envPaths, bridgeUrl, force: true });
      const targets = requestedMods.length
        ? diff.loadedGameMods.filter((m) =>
            requestedMods.some((r) => normalizeModKey(r) === normalizeModKey(m.name) || normalizeModKey(r) === normalizeModKey(m.mountRoot))
          )
        : diff.missingInProgram;
      send(200, {
        ok: true,
        queued: targets.map((t) => ({ name: t.name, sourcePath: t.sourcePath, kind: t.kind })),
        imported: [],
        alreadyCached: diff.synced.map((s) => s.name),
        failed: [],
        message: targets.length
          ? `Identified ${targets.length} mod(s) to sync.`
          : "All loaded game mods are already cached in RSDW Base Builder.",
      });
      return true;
    }

    // 4. GET /api/companion/v1/mods — List all cached mod kits
    if (req.method === "GET" && route === "/mods") {
      const regKits = listInstalledKits(appDataRoot) || [];
      const dropIn = loadDropInZipKits({ appDataRoot, includeGameInstall: true });
      send(200, {
        ok: true,
        kits: regKits.map((k) => ({
          id: k.id,
          name: k.name,
          version: k.version || "1.0.0",
          pieceCount: Number(k.pieceCount ?? k.piece_count ?? k.counts?.total ?? 0),
          enabled: k.enabled !== false,
          source: "cached",
        })),
        dropInKits: (dropIn.kits || []).map((z) => ({
          id: z.id,
          name: z.name,
          version: z.version || "1.0.0",
          pieceCount: Number(z.pieceCount || 0),
          source: "dropin_zip",
        })),
      });
      return true;
    }

    // 5. GET /api/companion/v1/prefabs — List all Presets & Projects for in-game picker (with favorite & downloaded flags!)
    if (req.method === "GET" && route === "/prefabs") {
      const q = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
      const kindFilter = String(urlObj.searchParams.get("kind") || "all").trim().toLowerCase();
      const moddedFilter = String(urlObj.searchParams.get("modded") || "").trim().toLowerCase();
      const favoriteFilter = String(urlObj.searchParams.get("favorite") || "").trim().toLowerCase();
      const downloadedFilter = String(urlObj.searchParams.get("downloaded") || "").trim().toLowerCase();

      const items = [];
      if (kindFilter === "all" || kindFilter === "presets") {
        for (const p of listPresets({ appDataRoot, envPaths })) {
          const reqMods = Array.isArray(p.required_mods) ? p.required_mods : Array.isArray(p.requiredMods) ? p.requiredMods : [];
          items.push({
            id: p.id,
            kind: "preset",
            source: p.bundled ? "bundled" : p.downloaded ? "downloaded" : "user",
            name: p.name || p.id,
            author: p.author || "",
            description: p.description || "",
            pieceCount: Number(p.stats?.total_pieces ?? p.pieceCount ?? 0),
            isModded: Boolean(p.is_modded || p.isModded || reqMods.length > 0),
            favorite: Boolean(p.favorite),
            downloaded: Boolean(p.downloaded),
            sourceOrigin: p.source_origin || "",
            sourceUrl: p.source_url || "",
            requiredMods: reqMods.map((m) => (typeof m === "string" ? m : m.kit_name || m.kit_id || "")).filter(Boolean),
            tags: Array.isArray(p.tags) ? p.tags : [],
            updatedAtUtc: p.updated_at_utc || p.created_at_utc || "",
            previewUrl: p.cover_url || "",
          });
        }
      }
      if (kindFilter === "all" || kindFilter === "projects") {
        for (const pr of listProjects({ appDataRoot })) {
          const reqMods = Array.isArray(pr.required_mods) ? pr.required_mods : Array.isArray(pr.requiredMods) ? pr.requiredMods : [];
          items.push({
            id: pr.id,
            kind: "project",
            source: "project",
            name: pr.name || pr.id,
            author: pr.author || "",
            description: pr.description || "",
            pieceCount: Number(pr.piece_count ?? pr.pieceCount ?? 0),
            isModded: Boolean(pr.is_modded || pr.isModded || reqMods.length > 0),
            favorite: Boolean(pr.favorite),
            downloaded: Boolean(pr.downloaded),
            sourceOrigin: "project",
            sourceUrl: "",
            requiredMods: reqMods.map((m) => (typeof m === "string" ? m : m.kit_name || m.kit_id || "")).filter(Boolean),
            tags: Array.isArray(pr.tags) ? pr.tags : [],
            updatedAtUtc: pr.updated_at_utc || pr.created_at_utc || "",
            previewUrl: pr.cover_url || "",
          });
        }
      }

      const filtered = items.filter((item) => {
        if (moddedFilter === "true" && !item.isModded) return false;
        if (moddedFilter === "false" && item.isModded) return false;
        if (favoriteFilter === "true" && !item.favorite) return false;
        if (downloadedFilter === "true" && !item.downloaded) return false;
        if (q) {
          const hay = `${item.name} ${item.author} ${item.description} ${(item.tags || []).join(" ")} ${(item.requiredMods || []).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      filtered.sort((a, b) => {
        const ta = Date.parse(a.updatedAtUtc || "") || 0;
        const tb = Date.parse(b.updatedAtUtc || "") || 0;
        if (tb !== ta) return tb - ta;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });

      send(200, { ok: true, count: filtered.length, items: filtered });
      return true;
    }

    // 5b. POST /api/companion/v1/prefabs/favorite — Toggle Favorite on any Preset or Project (live sync to Desktop App!)
    if (req.method === "POST" && route === "/prefabs/favorite") {
      const body = await readBodyJson(req);
      const id = String(body?.id || "").trim();
      if (!id) {
        send(400, { ok: false, error: "Missing prefab id" });
        return true;
      }
      const forceVal = typeof body?.favorite === "boolean" ? body.favorite : undefined;
      const resFav = toggleFavoriteId(id, forceVal, { appDataRoot });
      onLibraryChanged?.({
        reason: "companion-favorite",
        id: resFav.id,
        favorite: resFav.favorite,
      });
      send(200, resFav);
      return true;
    }

    // 6. GET /api/companion/v1/prefabs/:id — Full build JSON for a preset or project
    if (req.method === "GET" && route.startsWith("/prefabs/")) {
      const id = decodeURIComponent(route.slice("/prefabs/".length));
      if (!id) {
        send(400, { ok: false, error: "Missing prefab id" });
        return true;
      }
      let loaded = null;
      let kind = "preset";
      try {
        loaded = loadPresetBuild(id, { appDataRoot, envPaths });
      } catch {
        try {
          loaded = getProject(id, { appDataRoot });
          kind = "project";
        } catch {}
      }
      if (!loaded) {
        send(404, { ok: false, error: `Prefab or project not found: ${id}` });
        return true;
      }
      const buildJson = loaded.buildJson || loaded.build || loaded.document?.build || null;
      send(200, {
        ok: true,
        kind,
        meta: loaded.preset || loaded.meta || loaded,
        requiredMods: summarizeRequiredMods(buildJson),
        buildJson,
      });
      return true;
    }

    // 7. POST /api/companion/v1/prefabs/import — Summon a prefab/project directly into the live game!
    if (req.method === "POST" && route === "/prefabs/import") {
      const body = await readBodyJson(req);
      let buildJson = body?.buildJson && typeof body.buildJson === "object" ? body.buildJson : null;
      let label = String(body?.name || "");
      const id = String(body?.id || "").trim();

      if (!buildJson && id) {
        try {
          const p = loadPresetBuild(id, { appDataRoot, envPaths });
          buildJson = p.buildJson || p.build;
          label = label || p.preset?.name || p.meta?.name || id;
        } catch {
          const pr = getProject(id, { appDataRoot });
          buildJson = pr.buildJson || pr.document?.build || null;
          label = label || pr.meta?.name || id;
        }
      }
      const totalObjects =
        (Array.isArray(buildJson?.pieces) ? buildJson.pieces.length : 0) +
        (Array.isArray(buildJson?.items) ? buildJson.items.length : 0) +
        (Array.isArray(buildJson?.actors) ? buildJson.actors.length : 0);
      if (!buildJson || totalObjects <= 0) {
        send(400, { ok: false, error: "Prefab has no building pieces, items, or actors to summon." });
        return true;
      }

      const allowPartial = body?.allowPartial !== false;
      let mountCheck = { ok: true, readyToPush: true, missingMods: [] };
      try {
        const cfg = loadConfig(appDataRoot);
        const installs = detectGameInstalls(cfg.gameInstallPath || "");
        const kits = listInstalledKits(appDataRoot) || [];
        const mc = verifyBuildModMounts({ buildJson, installs, liveState: null, kits });
        if (mc && typeof mc === "object") mountCheck = { ...mc, ok: mc.readyToPush !== false };
      } catch {}
      if (!mountCheck.ok && !allowPartial && Array.isArray(mountCheck.mods) && mountCheck.mods.length) {
        const missing = mountCheck.mods.filter((m) => m.status !== "mounted_live" && m.status !== "installed_on_disk");
        if (missing.length) {
          send(409, {
            ok: false,
            error: `Required mod(s) not mounted in game: ${missing.map((m) => m.kitName || m.kitId).join(", ")}`,
            mountCheck,
          });
          return true;
        }
      }

      const dispatched = await sendSpawnBuildCommand({
        buildJson,
        mode: String(body?.mode || "in_front_of_player"),
        ghost: Boolean(body?.ghost),
        freeBuild: body?.freeBuild !== false,
        allowPartial,
        forwardCm: Number(body?.forwardCm ?? 450),
        yawOffset: Number(body?.yawOffset ?? 0),
        zOffset: Number(body?.zOffset ?? 0),
        appDataRoot,
        bridgeUrl,
      });
      send(200, {
        ok: true,
        name: label || buildJson.name || "Prefab",
        pieceCount: totalObjects,
        ghost: Boolean(body?.ghost),
        dispatched,
        mountCheck,
      });
      return true;
    }

    // 8a. POST /api/companion/v1/buildings/scan — Preview piece count & required mods without saving
    if (req.method === "POST" && route === "/buildings/scan") {
      const body = await readBodyJson(req);
      const captureMode = String(body?.mode || "connected");
      const radiusCm = Number(body?.radiusCm ?? 3500);
      const maxPieces = Number(body?.maxPieces ?? 5000);
      const captured = await sendCaptureNearbyCommand({
        mode: captureMode,
        radiusCm,
        maxPieces,
        appDataRoot,
        bridgeUrl,
      });
      const buildJson = captured?.data;
      const pieceCount = Array.isArray(buildJson?.pieces) ? buildJson.pieces.length : 0;
      const requiredMods = buildJson ? summarizeRequiredMods(buildJson) : [];
      send(200, {
        ok: true,
        count: pieceCount,
        instancedCount: Number(captured?.instanced_count ?? pieceCount),
        actorCount: Number(captured?.actor_count ?? 0),
        mode: captureMode,
        radiusCm,
        isModded: requiredMods.length > 0,
        requiredMods,
      });
      return true;
    }

    // 8. POST /api/companion/v1/buildings/export — Capture live building from game & save directly into Builder!
    if (req.method === "POST" && route === "/buildings/export") {
      const body = await readBodyJson(req);
      const captureMode = String(body?.mode || "connected");
      const radiusCm = Number(body?.radiusCm ?? 3500);
      const maxPieces = Number(body?.maxPieces ?? 5000);
      const saveAs = String(body?.saveAs || "both"); // "both" | "preset" | "project"
      const openInBuilder = Boolean(body?.openInBuilder);

      const captured = await sendCaptureNearbyCommand({
        mode: captureMode,
        radiusCm,
        maxPieces,
        appDataRoot,
        bridgeUrl,
      });
      const buildJson = captured?.data;
      if (!buildJson || !Array.isArray(buildJson.pieces) || !buildJson.pieces.length) {
        send(404, { ok: false, error: "No building pieces captured near the player. Stand closer to a building or try a wider range." });
        return true;
      }

      const cfg = loadConfig(appDataRoot);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16);
      const scopeHint = captureMode === "connected" ? "Building" : radiusCm > 0 ? `${Math.round(radiusCm / 100)}m Area` : "World";
      const name = String(body?.name || "").trim() || `In-Game ${scopeHint} ${stamp}`;
      const author = String(body?.author || cfg.profile?.displayName || "In-Game Export").trim();
      const requiredMods = summarizeRequiredMods(buildJson);
      const reqModObjects = requiredMods.map((r) => ({ kit_name: r }));
      const description = String(
        body?.description ||
          `Exported live from RuneScape: Dragonwilds (${buildJson.pieces.length} pieces${captureMode === "radius" && radiusCm > 0 ? `, ${Math.round(radiusCm / 100)}m radius` : ""})`
      );
      buildJson.name = name;
      if (reqModObjects.length && !Array.isArray(buildJson.required_mods)) {
        buildJson.required_mods = reqModObjects;
      }

      let savedPreset = null;
      let savedProject = null;

      if (saveAs === "preset" || saveAs === "both") {
        savedPreset = savePreset(
          {
            name,
            author,
            description,
            tags: ["in-game-export", ...(requiredMods.length ? ["modded"] : ["vanilla"])],
            requiredMods: reqModObjects,
            buildJson,
          },
          { appDataRoot }
        );
      }
      if (saveAs === "project" || saveAs === "both") {
        savedProject = saveProject(
          {
            name,
            description,
            document: buildJson,
            buildJson,
            requiredMods: reqModObjects,
            pieceCount: buildJson.pieces.length,
            mode: "free",
          },
          { appDataRoot }
        );
      }

      // Optionally pull any uncached modded pieces right away!
      let syncResult = null;
      if (body?.autoSyncMissingPaks && requiredMods.length && typeof onSyncPaks === "function") {
        syncResult = await onSyncPaks({ modNames: requiredMods, autoDiscoverMissing: true }).catch(() => null);
      }

      onLibraryChanged?.({
        name,
        pieceCount: buildJson.pieces.length,
        isModded: requiredMods.length > 0,
        requiredMods,
        saveAs,
        savedPreset,
        savedProject,
        syncResult,
        openInBuilder,
        buildJson: openInBuilder ? buildJson : undefined,
      });
      invalidateCompanionPaksCache(appDataRoot);

      send(200, {
        ok: true,
        name,
        pieceCount: buildJson.pieces.length,
        isModded: requiredMods.length > 0,
        requiredMods,
        saveAs,
        openInBuilder,
        preset: savedPreset,
        project: savedProject,
        syncResult,
      });
      return true;
    }

    // 9. POST /api/companion/v1/notify-changed — Real-time signal from Bridge DLL after direct AppData writes
    if (req.method === "POST" && route === "/notify-changed") {
      const body = await readBodyJson(req);
      const reason = String(body?.reason || "companion-export");
      const name = String(body?.name || "");
      const pieceCount = Number(body?.pieceCount || 0);
      const saveAs = String(body?.saveAs || "both");
      const presetId = String(body?.presetId || "").trim();
      const projectId = String(body?.projectId || "").trim();
      const openInBuilder = Boolean(body?.openInBuilder);
      const requiredMods = Array.isArray(body?.requiredMods)
        ? body.requiredMods.map((s) => String(s || "").trim()).filter(Boolean)
        : [];

      invalidateCompanionPaksCache(appDataRoot);

      let buildJson = undefined;
      if (openInBuilder && (projectId || presetId)) {
        try {
          if (projectId) {
            const pr = getProject(projectId, { appDataRoot });
            buildJson = pr?.buildJson || pr?.document?.build || pr?.document || undefined;
          } else if (presetId) {
            const ps = loadPresetBuild(presetId, { appDataRoot, envPaths });
            buildJson = ps?.buildJson || ps?.build || undefined;
          }
        } catch {}
      }

      let syncResult = null;
      if (body?.autoSyncMissingPaks && requiredMods.length && typeof onSyncPaks === "function") {
        syncResult = await onSyncPaks({ modNames: requiredMods, autoDiscoverMissing: true }).catch(() => null);
      }

      onLibraryChanged?.({
        reason,
        id: String(body?.id || presetId || projectId || ""),
        favorite: typeof body?.favorite === "boolean" ? body.favorite : undefined,
        name,
        pieceCount,
        isModded: requiredMods.length > 0,
        requiredMods,
        saveAs,
        savedPreset: presetId ? { id: presetId, name } : null,
        savedProject: projectId ? { id: projectId, name } : null,
        syncResult,
        openInBuilder,
        buildJson,
      });

      send(200, { ok: true, notified: true, reason, openInBuilder: Boolean(openInBuilder && buildJson) });
      return true;
    }

    // 10. POST /api/companion/v1/buildings/delete-ghosts
    if (req.method === "POST" && route === "/buildings/delete-ghosts") {
      const result = await sendDeleteGhostsCommand(appDataRoot, { bridgeUrl });
      send(200, { ok: true, ...result });
      return true;
    }

    // 10. POST /api/companion/v1/buildings/cancel
    if (req.method === "POST" && route === "/buildings/cancel") {
      const result = await sendCancelBridgeCommand(appDataRoot, { bridgeUrl });
      send(200, { ok: true, ...result });
      return true;
    }

    send(404, { ok: false, error: `Unknown Companion API route: ${route}` });
    return true;
  } catch (err) {
    send(500, { ok: false, error: err?.message || String(err) });
    return true;
  }
}

module.exports = {
  COMPANION_API_VERSION,
  computeLoadedVsCachedPaksDiff,
  invalidateCompanionPaksCache,
  handleCompanionApiRequest,
};
