const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { ensureAppDataDirs, readJsonSafe, writeJsonAtomic } = require("./appdata");

const BRIDGE_MOD_NAME = "RSDWBuilderBridge";
const HEARTBEAT_TTL_SEC = 6;
const NATIVE_BRIDGE_URL = "http://127.0.0.1:47835";
const NATIVE_BRIDGE_GRACE_MS = 12000;
let cachedProcCheck = { ts: 0, result: { running: false, processName: "", pid: 0, platform: "" } };
let inflightProcCheck = null;
let lastNativeCapture = null;
const lastGoodNativeStateByUrl = new Map(); // bridgeUrl -> { ts, payload }
const sha256FileCache = new Map(); // path -> { mtimeMs, size, hash }

async function requestNativeBridge(method, endpoint, bodyObj = null, { bridgeUrl = NATIVE_BRIDGE_URL, timeoutMs = 1200 } = {}) {
  const url = `${bridgeUrl.replace(/\/$/, "")}${endpoint}`;
  const init = {
    method,
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (bodyObj !== null && method !== "GET") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(bodyObj);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    throw new Error(json?.error || `Bridge HTTP ${res.status}`);
  }
  return json;
}

function detectRunningGameProcess({ force = false } = {}) {
  if (!force && Date.now() - cachedProcCheck.ts < 4000) {
    return Promise.resolve(cachedProcCheck.result);
  }
  if (inflightProcCheck) return inflightProcCheck;
  if (process.platform !== "win32") {
    return Promise.resolve({ running: false, processName: "", pid: 0, platform: "" });
  }
  inflightProcCheck = new Promise((resolve) => {
    execFile(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq RSDragonwilds*", "/FO", "CSV", "/NH"],
      { windowsHide: true, timeout: 2500, maxBuffer: 512 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          cachedProcCheck = { ts: Date.now(), result: { running: false, processName: "", pid: 0, platform: "" } };
          inflightProcCheck = null;
          resolve(cachedProcCheck.result);
          return;
        }
        let found = { running: false, processName: "", pid: 0, platform: "" };
        for (const rawLine of String(stdout).split(/\r?\n/)) {
          if (!/RSDragonwilds/i.test(rawLine)) continue;
          const cols = rawLine.match(/"([^"]*)"/g);
          if (!cols || cols.length < 2) continue;
          const procName = cols[0].replace(/"/g, "");
          const pid = Number(cols[1].replace(/"/g, "")) || 0;
          if (/RSDragonwilds.*\.exe$/i.test(procName)) {
            const platform = /WinGDK/i.test(procName) ? "WinGDK" : /Win64/i.test(procName) ? "Win64" : "Windows";
            found = { running: true, processName: procName, pid, platform };
            break;
          }
        }
        cachedProcCheck = { ts: Date.now(), result: found };
        inflightProcCheck = null;
        resolve(found);
      }
    );
  });
  return inflightProcCheck;
}

function evaluateBridgeHealth({ gameProcess, liveState, installStatus }) {
  const proc = gameProcess || { running: false, processName: "", pid: 0, platform: "" };
  const live = liveState || { online: false, inWorld: false, canSpawn: false, playerAgeSec: null, player: null, status: null };
  const targets = installStatus?.targets || [];
  const ue4ssTargets = targets.filter((t) => t.ue4ssFound);
  const installedTargets = ue4ssTargets.filter((t) => t.installed);
  const outdatedTargets = installedTargets.filter((t) => t.needsUpdate);
  const missingTargets = ue4ssTargets.filter((t) => !t.installed);

  let healthState = "game_offline"; // in_world | in_menu | bridge_missing | bridge_no_heartbeat | game_offline | setup_needed
  let severity = "muted";           // ok | warn | error | muted
  let pillLabel = "Game Offline";
  let headline = "RuneScape: Dragonwilds is not running";
  let detail = "";
  let recommendedAction = "none";   // none | install_bridge | update_bridge | restart_game | detect_game

  if (live.inWorld && live.canSpawn) {
    healthState = "in_world";
    severity = "ok";
    pillLabel = "Bridge Live";
    headline = "Connected In-World — Ready to Push Builds";
    detail = `Receiving live coordinates${live.player?.mapName ? ` on ${live.player.mapName}` : ""} (${live.playerAgeSec ?? 0}s ago).`;
  } else if (live.online) {
    healthState = "in_menu";
    severity = "warn";
    pillLabel = "Game In Menu";
    headline = "Bridge Connected — Load Into a World to Push";
    detail = "RSDWBuilderBridge is active and responding; enter a world to enable live spawning.";
  } else if (proc.running) {
    if (ue4ssTargets.length > 0 && installedTargets.length === 0) {
      healthState = "bridge_missing";
      severity = "error";
      pillLabel = "Install Bridge";
      headline = `Game Running (${proc.processName}) — Bridge Mod Not Installed`;
      detail = "Install RSDWBuilderBridge into UE4SS Mods and restart the game to enable live coordinates & Push to Game.";
      recommendedAction = "install_bridge";
    } else if (installedTargets.length > 0) {
      healthState = "bridge_no_heartbeat";
      severity = "warn";
      pillLabel = "No Heartbeat";
      headline = `Game Running (${proc.processName}) — Waiting for UE4SS Heartbeat`;
      detail = "Bridge files are installed, but no live telemetry yet. If you just installed it, restart the game or verify UE4SS is enabled.";
      recommendedAction = "restart_game";
    } else {
      healthState = "bridge_missing";
      severity = "error";
      pillLabel = "UE4SS Needed";
      headline = `Game Running (${proc.processName}) — UE4SS Not Detected`;
      detail = "Install UE4SS in your game's Binaries folder, then click Install Bridge Mod.";
      recommendedAction = "detect_game";
    }
  } else {
    if (installedTargets.length > 0 && outdatedTargets.length === 0) {
      healthState = "game_offline";
      severity = "muted";
      pillLabel = "Bridge Ready";
      headline = "Game Offline — Bridge Mod Installed & Ready";
      detail = `RSDWBuilderBridge v${installedTargets[0].installedVersion || "1.1.0"} is installed in ${installedTargets.length} UE4SS target(s). Launch the game anytime to connect automatically.`;
    } else if (outdatedTargets.length > 0) {
      healthState = "setup_needed";
      severity = "warn";
      pillLabel = "Update Bridge";
      headline = "Bridge Mod Update Available";
      detail = `Update RSDWBuilderBridge to v${installStatus?.bundled?.version || "1.1.0"} before launching the game.`;
      recommendedAction = "update_bridge";
    } else if (missingTargets.length > 0) {
      healthState = "setup_needed";
      severity = "warn";
      pillLabel = "Install Bridge";
      headline = "UE4SS Detected — Bridge Mod Not Yet Installed";
      detail = "Click Install Bridge Mod to deploy the passive zero-UI UE4SS companion mod.";
      recommendedAction = "install_bridge";
    } else {
      healthState = "setup_needed";
      severity = "muted";
      pillLabel = "Setup Bridge";
      headline = "Game Offline — Locate Game / UE4SS to Enable Live Bridge";
      detail = "Open Game & Paks to auto-find your RuneScape: Dragonwilds install.";
      recommendedAction = "detect_game";
    }
  }

  return {
    healthState,
    severity,
    pillLabel,
    headline,
    detail,
    recommendedAction,
    gameProcess: proc,
    ue4ssDetected: ue4ssTargets.length > 0,
    bridgeInstalled: installedTargets.length > 0,
    bridgeNeedsUpdate: outdatedTargets.length > 0,
    installedCount: installedTargets.length,
    missingTargets: missingTargets.map((t) => ({ platform: t.platform, modsDir: t.modsDir })),
    live,
    installs: installStatus || { bundled: null, targets: [] },
  };
}

async function getBridgeHealthReport({ installs = [], envPaths = {}, appDataRoot = "", forceProcessScan = false, bridgeUrl = NATIVE_BRIDGE_URL, pakMode = "auto" } = {}) {
  const gameProcess = await detectRunningGameProcess({ force: forceProcessScan });
  const liveState = await readLiveBridgeStateAsync({
    appDataRoot,
    bridgeUrl,
    skipHttp: !gameProcess.running && !forceProcessScan,
    gameRunning: Boolean(gameProcess.running),
  });
  const installStatus = getUe4ssBridgeInstallStatus(installs, envPaths, { pakMode });
  return evaluateBridgeHealth({ gameProcess, liveState, installStatus });
}

function ensureLiveDir(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const liveDir = path.join(paths.root, "live");
  fs.mkdirSync(liveDir, { recursive: true });
  return liveDir;
}

function resolveBundledBridgePakDir({ resourcesPath = "", repoRoot = "", overrideBridgePakDir = "" } = {}) {
  const candidates = [
    overrideBridgePakDir || "",
    resourcesPath ? path.join(resourcesPath, "bridge-pak") : "",
    repoRoot ? path.join(repoRoot, "desktop", "resources", "bridge-pak") : "",
    path.resolve(__dirname, "..", "resources", "bridge-pak"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "RSDWBuilderBridge_P.utoc"))) return dir;
  }
  return "";
}

function findGamePaksModsDirFromUe4ss(modsDir) {
  let cur = path.resolve(modsDir);
  for (let i = 0; i < 6; i++) {
    const paks = path.join(cur, "Content", "Paks");
    if (fs.existsSync(paks) && fs.statSync(paks).isDirectory()) {
      return path.join(paks, "~mods");
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return "";
}

function detectSettingsMenuInModsDir(modsDir) {
  if (!modsDir || !fs.existsSync(modsDir)) return false;
  const smDir = path.join(modsDir, "SettingsMenu");
  if (!fs.existsSync(smDir)) return false;
  return (
    fs.existsSync(path.join(smDir, "dlls", "main.dll")) ||
    fs.existsSync(path.join(smDir, "Scripts", "main.lua")) ||
    fs.existsSync(path.join(smDir, "scripts", "main.lua")) ||
    fs.existsSync(path.join(smDir, "enabled.txt"))
  );
}

function normalizeBridgePakMode(raw) {
  const v = String(raw || "auto").trim().toLowerCase();
  if (v === "settings_menu" || v === "standard") return v;
  return "auto";
}

function resolveBridgePakDestination(modsDir, pakMode = "auto") {
  const mode = normalizeBridgePakMode(pakMode);
  const settingsMenuDetected = detectSettingsMenuInModsDir(modsDir);
  const effectiveRoute = mode === "auto" ? (settingsMenuDetected ? "settings_menu" : "standard") : mode;
  const bridgePaksDir = path.join(modsDir, BRIDGE_MOD_NAME, "paks");
  const standardPaksDir = findGamePaksModsDirFromUe4ss(modsDir);
  if (effectiveRoute === "settings_menu") {
    return {
      pakMode: mode,
      settingsMenuDetected,
      effectiveRoute: "settings_menu",
      targetDir: bridgePaksDir,
      cleanupDir: standardPaksDir,
    };
  }
  return {
    pakMode: mode,
    settingsMenuDetected,
    effectiveRoute: "standard",
    targetDir: standardPaksDir,
    cleanupDir: bridgePaksDir,
  };
}

function resolveBundledBridgeModDir({ resourcesPath = "", repoRoot = "", overrideBridgeModDir = "" } = {}) {
  const candidates = [
    overrideBridgeModDir || "",
    resourcesPath ? path.join(resourcesPath, "ue4ss-mod", BRIDGE_MOD_NAME) : "",
    repoRoot ? path.join(repoRoot, "desktop", "resources", "ue4ss-mod", BRIDGE_MOD_NAME) : "",
    path.resolve(__dirname, "..", "resources", "ue4ss-mod", BRIDGE_MOD_NAME),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "dlls", "main.dll")) ||
      fs.existsSync(path.join(dir, "scripts", "main.lua"))
    ) {
      return dir;
    }
  }
  return "";
}

function fileSha256Safe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "";
    const stat = fs.statSync(filePath);
    const cached = sha256FileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.hash;
    }
    const hash = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
    sha256FileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
    return hash;
  } catch {
    return "";
  }
}

function getBundledBridgeMeta(envPaths = {}) {
  const dir = resolveBundledBridgeModDir(envPaths);
  if (!dir) return null;
  const meta = readJsonSafe(path.join(dir, "bridge-meta.json"), {});
  const dllPath = path.join(dir, "dlls", "main.dll");
  const hasDll = fs.existsSync(dllPath);
  return {
    dir,
    version: meta?.version || (hasDll ? "2.0.0" : "1.0.0"),
    bridgeType: hasDll ? "native_dll" : "legacy_lua",
    dllSha256: hasDll ? fileSha256Safe(dllPath) : "",
    name: meta?.name || "RSDW Base Builder Live Bridge",
    description: meta?.description || "",
  };
}

function findUe4ssModsDirs(gameRoot) {
  if (!gameRoot || !fs.existsSync(gameRoot)) return [];
  const results = [];
  const seen = new Set();

  function addIfUe4ss(modsDir, platformLabel) {
    const norm = path.resolve(modsDir).toLowerCase();
    if (seen.has(norm)) return;
    if (fs.existsSync(modsDir) && fs.statSync(modsDir).isDirectory()) {
      seen.add(norm);
      results.push({ modsDir: path.resolve(modsDir), platform: platformLabel });
    }
  }

  // Scan <gameRoot>/Binaries/<Platform>/ue4ss/Mods (WinGDK, Win64, etc.)
  const binariesDir = path.join(gameRoot, "Binaries");
  if (fs.existsSync(binariesDir)) {
    for (const entry of fs.readdirSync(binariesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const platDir = path.join(binariesDir, entry.name);
      addIfUe4ss(path.join(platDir, "ue4ss", "Mods"), entry.name);
      addIfUe4ss(path.join(platDir, "Mods"), entry.name);
    }
  }
  // Also handle if caller passed a folder one level above RSDragonwilds
  const nestedBin = path.join(gameRoot, "RSDragonwilds", "Binaries");
  if (fs.existsSync(nestedBin)) {
    for (const entry of fs.readdirSync(nestedBin, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const platDir = path.join(nestedBin, entry.name);
      addIfUe4ss(path.join(platDir, "ue4ss", "Mods"), entry.name);
      addIfUe4ss(path.join(platDir, "Mods"), entry.name);
    }
  }
  return results;
}

function copyFileWithLockFallback(src, dst) {
  try {
    fs.copyFileSync(src, dst);
    return;
  } catch (err) {
    if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES") && fs.existsSync(dst)) {
      // On Windows, overwriting a loaded .dll fails with EBUSY, but renaming on the same volume succeeds
      // so the updated .dll is staged immediately for the next game launch!
      const stalePath = `${dst}.old.${Date.now()}`;
      try {
        fs.renameSync(dst, stalePath);
        fs.copyFileSync(src, dst);
        return;
      } catch {}
    }
    throw err;
  }
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  // Best-effort cleanup of previous .old.* renamed DLL backups when unlocked
  try {
    for (const existing of fs.readdirSync(dstDir)) {
      if (/\.dll\.old\.\d+$/i.test(existing)) {
        try {
          fs.unlinkSync(path.join(dstDir, existing));
        } catch {}
      }
    }
  } catch {}
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(src, dst);
    } else if (entry.isFile()) {
      copyFileWithLockFallback(src, dst);
    }
  }
}

function updateModsTxt(modsDir, enable) {
  const modsTxtPath = path.join(modsDir, "mods.txt");
  if (!fs.existsSync(modsTxtPath)) return false;
  const raw = fs.readFileSync(modsTxtPath, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const filtered = lines.filter((line) => !/^\s*RSDWBuilderBridge\s*:/i.test(line));

  if (enable) {
    // Insert cleanly before "; Built-in keybinds" or "Keybinds :" so UE4SS Keybinds stays last
    let insertIdx = filtered.findIndex((line) => /^\s*;\s*Built-in keybinds/i.test(line) || /^\s*Keybinds\s*:/i.test(line));
    if (insertIdx < 0) insertIdx = filtered.length;
    filtered.splice(insertIdx, 0, `${BRIDGE_MOD_NAME} : 1`);
  }

  fs.writeFileSync(modsTxtPath, filtered.join(eol), "utf8");
  return true;
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b || "0.0.0").split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

function getUe4ssBridgeInstallStatus(installs = [], envPaths = {}, { pakMode = "auto" } = {}) {
  const bundled = getBundledBridgeMeta(envPaths);
  const rows = [];
  for (const inst of installs) {
    const targets = findUe4ssModsDirs(inst.gameRoot);
    if (!targets.length) {
      rows.push({
        gameRoot: inst.gameRoot,
        platform: "No UE4SS detected",
        ue4ssFound: false,
        modsDir: "",
        settingsMenuDetected: false,
        pakMode: normalizeBridgePakMode(pakMode),
        effectivePakRoute: "standard",
        installed: false,
        installedVersion: "",
        bundledVersion: bundled?.version || "2.7.0",
        needsUpdate: false,
      });
      continue;
    }
    for (const t of targets) {
      const modDir = path.join(t.modsDir, BRIDGE_MOD_NAME);
      const dllPath = path.join(modDir, "dlls", "main.dll");
      const dllExists = fs.existsSync(dllPath);
      const luaExists = fs.existsSync(path.join(modDir, "scripts", "main.lua"));
      const payloadExists = dllExists || luaExists;
      const enabledExists = fs.existsSync(path.join(modDir, "enabled.txt"));
      const smJsonPath = path.join(modDir, "sm.json");
      const bundledSmJson = bundled?.dir ? path.join(bundled.dir, "sm.json") : "";
      const smJsonMissingOrStale = Boolean(
        bundledSmJson &&
          fs.existsSync(bundledSmJson) &&
          (!fs.existsSync(smJsonPath) || fileSha256Safe(smJsonPath) !== fileSha256Safe(bundledSmJson))
      );
      const meta = payloadExists ? readJsonSafe(path.join(modDir, "bridge-meta.json"), {}) : null;
      const installedVersion = meta?.version || (payloadExists ? "0.0.0" : "");
      const installedType = dllExists ? "native_dll" : luaExists ? "legacy_lua" : "";
      const bundledType = bundled?.bridgeType || "native_dll";
      const installedDllHash = dllExists && bundled?.dllSha256 ? fileSha256Safe(dllPath) : "";
      const binaryMismatch = Boolean(dllExists && bundled?.dllSha256 && installedDllHash !== bundled.dllSha256);
      const installedIsNewer = Boolean(dllExists && !luaExists && bundled && compareSemver(installedVersion, bundled.version) > 0);
      const bundledPakDir = resolveBundledBridgePakDir(envPaths);
      const route = resolveBridgePakDestination(t.modsDir, pakMode);
      const pakUtocPath = route.targetDir ? path.join(route.targetDir, "RSDWBuilderBridge_P.utoc") : "";
      const pakInstalled = Boolean(pakUtocPath && fs.existsSync(pakUtocPath));
      const staleAltPak = Boolean(route.cleanupDir && fs.existsSync(path.join(route.cleanupDir, "RSDWBuilderBridge_P.utoc")));
      const pakMissingOrStale = Boolean(
        bundledPakDir &&
          route.targetDir &&
          (!pakInstalled ||
            staleAltPak ||
            fileSha256Safe(pakUtocPath) !== fileSha256Safe(path.join(bundledPakDir, "RSDWBuilderBridge_P.utoc")))
      );
      rows.push({
        gameRoot: inst.gameRoot,
        platform: t.platform,
        ue4ssFound: true,
        modsDir: t.modsDir,
        modDir,
        settingsMenuDetected: route.settingsMenuDetected,
        pakMode: route.pakMode,
        effectivePakRoute: route.effectiveRoute,
        pakDir: route.targetDir,
        pakInstalled,
        smJsonInstalled: fs.existsSync(smJsonPath),
        installed: payloadExists && enabledExists,
        installedType,
        installedVersion,
        bundledVersion: bundled?.version || "2.7.0",
        needsUpdate: Boolean(
          payloadExists &&
            bundled &&
            !installedIsNewer &&
            (installedVersion !== bundled.version ||
              binaryMismatch ||
              pakMissingOrStale ||
              smJsonMissingOrStale ||
              (bundledType === "native_dll" && (!dllExists || luaExists)))
        ),
      });
    }
  }
  return {
    bundled,
    pakMode: normalizeBridgePakMode(pakMode),
    settingsMenuDetected: rows.some((r) => r.settingsMenuDetected),
    targets: rows,
  };
}

function installUe4ssBridgeMod(targetModsDirOrGameRoot, envPaths = {}, { pakMode = "auto" } = {}) {
  const bundled = getBundledBridgeMeta(envPaths);
  if (!bundled) {
    throw new Error("Bundled RSDWBuilderBridge UE4SS mod files were not found.");
  }

  let modsDirs = [];
  const resolved = path.resolve(targetModsDirOrGameRoot);
  if (path.basename(resolved).toLowerCase() === "mods" && fs.existsSync(resolved)) {
    modsDirs = [{ modsDir: resolved, platform: path.basename(path.dirname(path.dirname(resolved))) }];
  } else {
    modsDirs = findUe4ssModsDirs(resolved);
  }
  if (!modsDirs.length) {
    throw new Error(`No UE4SS Mods directory found under: ${resolved}`);
  }

  const installedTo = [];
  for (const t of modsDirs) {
    const destDir = path.join(t.modsDir, BRIDGE_MOD_NAME);
    // Clean legacy polling scripts/ when deploying the native zero-polling DLL mod
    if (bundled.bridgeType === "native_dll") {
      const legacyScripts = path.join(destDir, "scripts");
      if (fs.existsSync(legacyScripts)) {
        fs.rmSync(legacyScripts, { recursive: true, force: true });
      }
    }
    copyDirRecursive(bundled.dir, destDir);
    updateModsTxt(t.modsDir, true);

    // Deploy the passive cooked plain pak trio into either ue4ss/Mods/RSDWBuilderBridge/paks (Settings Menu route)
    // OR standard Content/Paks/~mods, and remove any duplicate copy from the alternate folder!
    let pakDeployedTo = "";
    const bundledPakDir = resolveBundledBridgePakDir(envPaths);
    const route = resolveBridgePakDestination(t.modsDir, pakMode);
    if (bundledPakDir && route.targetDir) {
      fs.mkdirSync(route.targetDir, { recursive: true });
      for (const ext of [".pak", ".utoc", ".ucas"]) {
        const srcPak = path.join(bundledPakDir, `RSDWBuilderBridge_P${ext}`);
        if (fs.existsSync(srcPak)) {
          copyFileWithLockFallback(srcPak, path.join(route.targetDir, `RSDWBuilderBridge_P${ext}`));
        }
      }
      pakDeployedTo = route.targetDir;
      if (route.cleanupDir && route.cleanupDir !== route.targetDir && fs.existsSync(route.cleanupDir)) {
        for (const ext of [".pak", ".utoc", ".ucas"]) {
          const stale = path.join(route.cleanupDir, `RSDWBuilderBridge_P${ext}`);
          if (fs.existsSync(stale)) {
            try { fs.unlinkSync(stale); } catch {}
          }
        }
      }
    }

    installedTo.push({
      modsDir: t.modsDir,
      modDir: destDir,
      pakDir: pakDeployedTo,
      effectivePakRoute: route.effectiveRoute,
      settingsMenuDetected: route.settingsMenuDetected,
      platform: t.platform,
      version: bundled.version,
      bridgeType: bundled.bridgeType,
    });
  }
  // Clean stale legacy Lua polling files in AppData/live so old Lua errors never reappear
  if (bundled.bridgeType === "native_dll") {
    try {
      const liveDir = ensureLiveDir();
      for (const f of ["status.json", "player.json", "command.json", "payload_build.json"]) {
        const fp = path.join(liveDir, f);
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
    } catch {}
  }
  return { ok: true, version: bundled.version, bridgeType: bundled.bridgeType, installedTo };
}

function syncInstalledBridgeMods({ installs = [], envPaths = {}, installMissing = true, pakMode = "auto" } = {}) {
  const status = getUe4ssBridgeInstallStatus(installs, envPaths, { pakMode });
  const updated = [];
  const locked = [];
  const upToDate = [];

  for (const t of status.targets || []) {
    if (!t.ue4ssFound || !t.modsDir) continue;
    const shouldDeploy = t.needsUpdate || (installMissing && !t.installed);
    if (!shouldDeploy) {
      upToDate.push({ modsDir: t.modsDir, platform: t.platform, version: t.installedVersion, effectivePakRoute: t.effectivePakRoute });
      continue;
    }
    try {
      const res = installUe4ssBridgeMod(t.modsDir, envPaths, { pakMode });
      updated.push(...res.installedTo);
    } catch (err) {
      // File may be locked (EBUSY/EPERM) if the game is currently running with main.dll loaded
      locked.push({
        modsDir: t.modsDir,
        platform: t.platform,
        error: err?.message || String(err),
      });
    }
  }
  return {
    ok: locked.length === 0,
    bundledVersion: status.bundled?.version || "",
    pakMode: status.pakMode,
    settingsMenuDetected: status.settingsMenuDetected,
    updated,
    upToDate,
    locked,
  };
}

function uninstallUe4ssBridgeMod(targetModsDirOrGameRoot) {
  const resolved = path.resolve(targetModsDirOrGameRoot);
  let modsDirs = [];
  if (path.basename(resolved).toLowerCase() === "mods" && fs.existsSync(resolved)) {
    modsDirs = [{ modsDir: resolved }];
  } else {
    modsDirs = findUe4ssModsDirs(resolved);
  }
  const removed = [];
  for (const t of modsDirs) {
    const destDir = path.join(t.modsDir, BRIDGE_MOD_NAME);
    if (fs.existsSync(destDir)) {
      fs.rmSync(destDir, { recursive: true, force: true });
      removed.push(destDir);
    }
    updateModsTxt(t.modsDir, false);
    const tildeMods = findGamePaksModsDirFromUe4ss(t.modsDir);
    if (tildeMods && fs.existsSync(tildeMods)) {
      for (const ext of [".pak", ".utoc", ".ucas"]) {
        const fp = path.join(tildeMods, `RSDWBuilderBridge_P${ext}`);
        if (fs.existsSync(fp)) {
          try { fs.unlinkSync(fp); } catch {}
        }
      }
    }
  }
  return { ok: true, removed };
}

function formatLiveBridgePayload(raw, { liveDir = "", bridgeType = "legacy_lua", ageSec = null, statusFallback = null } = {}) {
  const online = bridgeType === "native_dll" ? Boolean(raw && raw.ok !== false) : Boolean(raw && ageSec !== null && ageSec <= HEARTBEAT_TTL_SEC);
  return {
    liveDir,
    bridgeType,
    online,
    inWorld: Boolean(online && raw?.in_world),
    canSpawn: Boolean(online && raw?.can_spawn),
    spawnFnSig: String(raw?.spawn_fn_sig || ""),
    playerAgeSec: ageSec,
    player: raw
      ? {
          x: Number(raw.x || 0),
          y: Number(raw.y || 0),
          z: Number(raw.z || 0),
          pitch: Number(raw.pitch || 0),
          yaw: Number(raw.yaw || 0),
          roll: Number(raw.roll || 0),
          mapName: String(raw.map_name || ""),
          buildingCount: Number(raw.building_count || 0),
          loadedPieceDataCount: Number(raw.loaded_piece_data_count || 0),
          mountedModRoots: Array.isArray(raw.mounted_mod_roots)
            ? raw.mounted_mod_roots.map((r) => String(r || "").trim()).filter(Boolean)
            : [],
          bridgeVersion: String(raw.bridge_version || ""),
          timestampUnix: Number(raw.timestamp_unix || 0),
        }
      : null,
    status: raw?.status || statusFallback || { state: "idle", message: "Waiting for game bridge..." },
  };
}

function readLiveBridgeState(appDataRoot = "") {
  const liveDir = ensureLiveDir(appDataRoot);
  const playerPath = path.join(liveDir, "player.json");
  const statusPath = path.join(liveDir, "status.json");
  const player = readJsonSafe(playerPath, null);
  const status = readJsonSafe(statusPath, null);

  const nowSec = Math.floor(Date.now() / 1000);
  const playerAgeSec = player?.timestamp_unix ? Math.max(0, nowSec - Number(player.timestamp_unix)) : null;
  const statusAgeSec = status?.updated_unix ? Math.max(0, nowSec - Number(status.updated_unix)) : null;
  const freshStatus =
    status && (statusAgeSec === null || statusAgeSec <= 60) && (playerAgeSec !== null && playerAgeSec <= 60)
      ? status
      : null;
  return formatLiveBridgePayload(player, {
    liveDir,
    bridgeType: "legacy_lua",
    ageSec: playerAgeSec,
    statusFallback: freshStatus,
  });
}

async function readLiveBridgeStateAsync({
  appDataRoot = "",
  bridgeUrl = NATIVE_BRIDGE_URL,
  skipHttp = false,
  gameRunning = false,
  timeoutMs = 2200,
  graceMs = NATIVE_BRIDGE_GRACE_MS,
} = {}) {
  const liveDir = ensureLiveDir(appDataRoot);
  const key = String(bridgeUrl || NATIVE_BRIDGE_URL).replace(/\/$/, "");
  if (skipHttp) {
    lastGoodNativeStateByUrl.delete(key);
    return readLiveBridgeState(appDataRoot);
  }

  try {
    const data = await requestNativeBridge("GET", "/health", null, { bridgeUrl: key, timeoutMs });
    if (data && data.ok !== false) {
      const payload = formatLiveBridgePayload(data, {
        liveDir,
        bridgeType: "native_dll",
        ageSec: 0,
        statusFallback: data.status || null,
      });
      lastGoodNativeStateByUrl.set(key, { ts: Date.now(), payload });
      return payload;
    }
    if (data && data.ok === false) {
      // Bridge HTTP server IS alive (e.g. engine still initializing or brief game-thread hitch)
      const cached = lastGoodNativeStateByUrl.get(key);
      if (cached && Date.now() - cached.ts <= graceMs) {
        return {
          ...cached.payload,
          playerAgeSec: Math.max(0, Math.round((Date.now() - cached.ts) / 1000)),
        };
      }
      const initPayload = formatLiveBridgePayload(
        {
          ok: true,
          in_world: false,
          can_spawn: false,
          bridge_version: data.bridge_version || "",
          status: { state: "initializing", message: String(data.error || "Game engine initializing...") },
        },
        { liveDir, bridgeType: "native_dll", ageSec: 0 }
      );
      lastGoodNativeStateByUrl.set(key, { ts: Date.now(), payload: initPayload });
      return initPayload;
    }
  } catch {
    // Transient /health timeout or hitch — verify lightweight /ping before dropping offline
    try {
      const ping = await requestNativeBridge("GET", "/ping", null, { bridgeUrl: key, timeoutMs: 700 });
      if (ping && ping.ok !== false) {
        const cached = lastGoodNativeStateByUrl.get(key);
        if (cached && Date.now() - cached.ts <= graceMs) {
          return {
            ...cached.payload,
            playerAgeSec: Math.max(0, Math.round((Date.now() - cached.ts) / 1000)),
          };
        }
        const pingPayload = formatLiveBridgePayload(
          {
            ok: true,
            in_world: false,
            can_spawn: false,
            bridge_version: ping.bridge_version || "",
            status: {
              state: ping.engine_ticked ? "busy" : "initializing",
              message: ping.engine_ticked ? "Bridge alive (game loading)..." : "Game engine initializing...",
            },
          },
          { liveDir, bridgeType: "native_dll", ageSec: 0 }
        );
        lastGoodNativeStateByUrl.set(key, { ts: Date.now(), payload: pingPayload });
        return pingPayload;
      }
    } catch {
      // Both /health and /ping failed — apply short grace window only while game process is running
      const cached = lastGoodNativeStateByUrl.get(key);
      if (gameRunning && cached && Date.now() - cached.ts <= graceMs) {
        return {
          ...cached.payload,
          playerAgeSec: Math.max(0, Math.round((Date.now() - cached.ts) / 1000)),
        };
      }
    }
  }
  return readLiveBridgeState(appDataRoot);
}

const UE_MOD_CONTAINER_SEGMENTS = new Set([
  "buildingkit",
  "buildingkits",
  "building_kit",
  "building_kits",
  "buildkit",
  "buildkits",
  "kits",
  "sets",
  "packs",
  "weapons",
  "armor",
  "armors",
  "items",
  "props",
  "furniture",
  "decor",
  "decorations",
  "world",
  "worlds",
  "realms",
  "regions",
  "structures",
  "cosmetics",
  "crafting",
  "stations",
]);

const UE_ASSET_SUBFOLDER_SEGMENTS = new Set([
  "blueprints",
  "blueprint",
  "bp",
  "data",
  "dataassets",
  "dataasset",
  "da",
  "meshes",
  "staticmeshes",
  "sm",
  "skeletalmeshes",
  "sk",
  "materials",
  "material",
  "mat",
  "textures",
  "texture",
  "tex",
  "icons",
  "icon",
  "ui",
  "audio",
  "sounds",
  "vfx",
  "fx",
  "walls",
  "floors",
  "floor",
  "roofs",
  "roof",
  "foundations",
  "foundation",
  "beams",
  "pillars",
  "stairs",
  "doors",
  "windows",
  "assets",
  "prefabs",
  "art",
  "content",
  "maps",
  "levels",
]);

function extractUeModRoot(rawPath) {
  const s = String(rawPath || "").trim().replace(/\\/g, "/");
  if (!s) return "";
  const sp = s.indexOf(" ");
  const objPath = sp >= 0 ? s.slice(sp + 1).trim() : s;
  const gameModMatch = objPath.match(/^\/Game\/Mods\/(.+)$/i);
  if (gameModMatch) {
    // Strip trailing asset name (file.Object) so we only inspect directory segments
    const relNoObj = gameModMatch[1].split(".")[0];
    const segs = relNoObj.split("/").filter(Boolean);
    if (!segs.length) return "";
    // Walk past nested category/container directories (e.g. /Game/Mods/BuildingKit/{modname}/...)
    let idx = 0;
    while (
      idx < segs.length - 1 &&
      UE_MOD_CONTAINER_SEGMENTS.has(segs[idx].toLowerCase()) &&
      !UE_ASSET_SUBFOLDER_SEGMENTS.has(segs[idx + 1].toLowerCase())
    ) {
      idx += 1;
    }
    return `/Game/Mods/${segs.slice(0, idx + 1).join("/")}`;
  }
  const top = objPath.match(/^(\/[^/\s.]+)/);
  if (top && !/^\/(Game|Script|Engine)$/i.test(top[1])) return top[1];
  return "";
}

function extractUeModLeafName(rawPath) {
  const root = extractUeModRoot(rawPath);
  if (!root) return "";
  const parts = root.split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

function normalizeModToken(val) {
  const raw = String(val || "").trim().replace(/\\/g, "/");
  const stripped = raw.replace(/^\/Game\/Mods\//i, "").replace(/^\//, "");
  const segs = stripped.split("/").filter(Boolean);
  // If nested under a container (e.g. BuildingKit/TudorKit), normalize against the leaf mod name
  let idx = 0;
  while (idx < segs.length - 1 && UE_MOD_CONTAINER_SEGMENTS.has(segs[idx].toLowerCase())) {
    idx += 1;
  }
  return (segs[idx] || stripped).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function verifyBuildModMounts({ buildJson, installs = [], liveState = null, kits = [] } = {}) {
  const pieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  const items = Array.isArray(buildJson?.items) ? buildJson.items : [];
  const actors = Array.isArray(buildJson?.actors) ? buildJson.actors : [];
  const kitById = new Map();
  for (const k of kits || []) {
    if (k?.kit_id) kitById.set(String(k.kit_id).toLowerCase(), k);
  }

  // Group required mods from both explicit required_mods metadata and raw UE paths
  const modGroups = new Map();
  let vanillaCount = 0;
  let moddedCount = 0;

  if (Array.isArray(buildJson?.required_mods)) {
    for (const rm of buildJson.required_mods) {
      const key = String(rm.kit_id || rm.ue_mount_roots?.[0] || rm.kit_name || "").toLowerCase();
      if (!key) continue;
      const kitMeta = kitById.get(String(rm.kit_id || "").toLowerCase()) || null;
      modGroups.set(key, {
        kitId: rm.kit_id || kitMeta?.kit_id || "",
        kitName: kitMeta?.kit_name || rm.kit_name || key,
        version: kitMeta?.version || rm.version || "",
        author: kitMeta?.author || rm.author || "",
        sourcePath: kitMeta?.source_path || "",
        ueMountRoots: new Set((rm.ue_mount_roots || []).filter(Boolean)),
        pieceCount: Number(rm.piece_count || 0),
        _fromMeta: true,
      });
    }
  }

  const allEntries = [
    ...pieces.map((p) => p.piece_data_name || p.class_name || ""),
    ...items.map((it) => it.item_asset_path || it.actor_class || ""),
    ...actors.map((ac) => ac.class_path || ac.actor_class || ""),
  ];
  for (const rawPath of allEntries) {
    const root = extractUeModRoot(rawPath);
    if (!root) {
      vanillaCount += 1;
      continue;
    }
    moddedCount += 1;
    // Match to an existing required_mods group by UE mount root, or create one
    let matched = null;
    for (const grp of modGroups.values()) {
      for (const r of grp.ueMountRoots) {
        if (r.toLowerCase() === root.toLowerCase()) {
          matched = grp;
          break;
        }
      }
      if (matched) break;
    }
    if (!matched) {
      const key = root.toLowerCase();
      matched = modGroups.get(key);
      if (!matched) {
        // Try matching to an installed AppData kit by normalized token
        const rootTok = normalizeModToken(root);
        let kitMeta = null;
        for (const k of kits || []) {
          const kt = normalizeModToken(k.kit_id);
          const kn = normalizeModToken(k.kit_name);
          if (kt && (kt === rootTok || kt.includes(rootTok) || rootTok.includes(kt) || kn.includes(rootTok))) {
            kitMeta = k;
            break;
          }
        }
        matched = {
          kitId: kitMeta?.kit_id || "",
          kitName: kitMeta?.kit_name || extractUeModLeafName(root) || root.replace(/^\/Game\/Mods\//i, ""),
          version: kitMeta?.version || "",
          author: kitMeta?.author || "",
          sourcePath: kitMeta?.source_path || "",
          ueMountRoots: new Set([root]),
          pieceCount: 0,
          _fromMeta: false,
        };
        modGroups.set(key, matched);
      }
    }
    matched.ueMountRoots.add(root);
    if (!matched._fromMeta) matched.pieceCount += 1;
  }

  const liveOnline = Boolean(liveState?.inWorld);
  const liveRoots = new Set((liveState?.player?.mountedModRoots || []).map((r) => String(r).toLowerCase()));
  const liveHasMountTelemetry = Boolean(liveOnline && liveState?.player && Array.isArray(liveState.player.mountedModRoots));

  // Build disk-installed mod lookup from detected game installs (RuneSchema mods + Content/Paks mods + Pak trios)
  const diskMods = [];
  for (const inst of installs || []) {
    for (const m of inst.runeSchemaMods || []) {
      diskMods.push({
        kind: "RuneSchema",
        name: m.displayName || m.name || "",
        folderName: path.basename(m.inputPath || ""),
        inputPath: m.inputPath || "",
        enabled: m.enabled !== false,
        tokens: new Set([
          normalizeModToken(m.name),
          normalizeModToken(m.displayName),
          normalizeModToken(path.basename(m.inputPath || "")),
          ...((m.files || []).map((f) => normalizeModToken(path.basename(f, path.extname(f))))),
        ]),
      });
    }
    for (const m of inst.modPaks || []) {
      diskMods.push({
        kind: "Content/Paks",
        name: m.name || "",
        folderName: path.basename(m.path || ""),
        inputPath: m.path || "",
        enabled: true,
        tokens: new Set([normalizeModToken(m.name), normalizeModToken(path.basename(m.path || "", path.extname(m.path || "")))]),
      });
    }
    for (const t of inst.pakTrios || []) {
      if (t.bucket === "base") continue;
      diskMods.push({
        kind: t.sourceLabel || "Pak Trio",
        name: t.name || "",
        folderName: path.basename(t.parentModDir || t.inputPath || ""),
        inputPath: t.parentModDir || t.inputPath || "",
        enabled: t.enabled !== false,
        tokens: new Set([
          normalizeModToken(t.name),
          normalizeModToken(path.basename(t.parentModDir || "")),
        ]),
      });
    }
  }

  const mods = [];
  let hasMissing = false;
  let hasDisabled = false;

  for (const grp of modGroups.values()) {
    const roots = [...grp.ueMountRoots].sort();
    const matchTokens = new Set([
      normalizeModToken(grp.kitId),
      normalizeModToken(grp.kitName),
      normalizeModToken(path.basename(grp.sourcePath || "")),
      ...roots.map((r) => normalizeModToken(r)),
    ]);
    matchTokens.delete("");

  // 1. Check live game UE5 runtime mount status (supports both exact nested root & parent container telemetry)
    const missingLiveRoots = liveHasMountTelemetry
      ? roots.filter((r) => {
          const rl = r.toLowerCase();
          if (liveRoots.has(rl)) return false;
          for (const lr of liveRoots) {
            if (rl.startsWith(lr + "/") || lr.startsWith(rl + "/")) return false;
          }
          return true;
        })
      : [];
    const mountedLive = liveHasMountTelemetry && roots.length > 0 && missingLiveRoots.length === 0;

    // 2. Check disk game install status
    let diskMatch = null;
    for (const dm of diskMods) {
      if (grp.sourcePath && dm.inputPath && path.resolve(grp.sourcePath).toLowerCase() === path.resolve(dm.inputPath).toLowerCase()) {
        diskMatch = dm;
        break;
      }
      for (const tok of matchTokens) {
        if (!tok) continue;
        for (const dtok of dm.tokens) {
          if (!dtok) continue;
          if (dtok === tok || (tok.length >= 5 && (dtok.includes(tok) || tok.includes(dtok)))) {
            diskMatch = dm;
            break;
          }
        }
        if (diskMatch) break;
      }
      if (diskMatch) break;
    }

    let status = "missing_on_disk";
    let statusLabel = "Not Found in Game";
    if (liveHasMountTelemetry) {
      if (mountedLive) {
        status = "mounted_live";
        statusLabel = "Mounted in Game";
      } else if (diskMatch && !diskMatch.enabled) {
        status = "disabled_on_disk";
        statusLabel = "Disabled in RuneSchema";
        hasDisabled = true;
        hasMissing = true;
      } else {
        status = "missing_live";
        statusLabel = "Not Mounted in Game";
        hasMissing = true;
      }
    } else if (diskMatch) {
      if (diskMatch.enabled) {
        status = "installed_on_disk";
        statusLabel = `Installed (${diskMatch.kind})`;
      } else {
        status = "disabled_on_disk";
        statusLabel = "Disabled in RuneSchema";
        hasDisabled = true;
        hasMissing = true;
      }
    } else {
      status = "missing_on_disk";
      statusLabel = "Missing in Game Install";
      hasMissing = true;
    }

    mods.push({
      kitId: grp.kitId,
      kitName: grp.kitName,
      version: grp.version,
      author: grp.author,
      sourcePath: grp.sourcePath,
      ueMountRoots: roots,
      missingLiveRoots,
      pieceCount: grp.pieceCount,
      status,
      statusLabel,
      mountedLive,
      installedOnDisk: Boolean(diskMatch && diskMatch.enabled),
      diskKind: diskMatch?.kind || "",
      diskPath: diskMatch?.inputPath || "",
    });
  }

  return {
    totalPieces: allEntries.length,
    vanillaCount,
    moddedCount,
    liveVerified: liveHasMountTelemetry,
    readyToPush: !hasMissing && !hasDisabled,
    hasMissing,
    hasDisabled,
    mods,
  };
}

function sendBridgeCommand(command, params = {}, appDataRoot = "") {
  const liveDir = ensureLiveDir(appDataRoot);
  const requestId = crypto.randomUUID();
  const cmdPayload = {
    request_id: requestId,
    command,
    created_unix: Math.floor(Date.now() / 1000),
    ...params,
  };
  writeJsonAtomic(path.join(liveDir, "command.json"), cmdPayload);
  return { ok: true, requestId, liveDir };
}

async function sendSpawnBuildCommand({
  buildJson,
  mode = "in_front_of_player",
  ghost = false,
  freeBuild = true,
  allowPartial = false,
  overrideModCheck = false,
  modRootOverrides = null,
  forwardCm = 400,
  yawOffset = 0,
  zOffset = 0,
  appDataRoot = "",
  bridgeUrl = NATIVE_BRIDGE_URL,
  preferFileFallback = false,
}) {
  const totalObjects =
    (Array.isArray(buildJson?.pieces) ? buildJson.pieces.length : 0) +
    (Array.isArray(buildJson?.items) ? buildJson.items.length : 0) +
    (Array.isArray(buildJson?.actors) ? buildJson.actors.length : 0);
  if (!buildJson || totalObjects <= 0) {
    throw new Error("Current build has no building pieces, items, or actors to spawn.");
  }
  const requestId = crypto.randomUUID();
  if (!preferFileFallback) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await requestNativeBridge(
          "POST",
          "/spawn",
          {
            request_id: requestId,
            build_name: String(buildJson?.name || "").trim(),
            mode,
            ghost: Boolean(ghost),
            free_build: Boolean(freeBuild),
            allow_partial: Boolean(allowPartial),
            override_mod_check: Boolean(overrideModCheck),
            ...(modRootOverrides && typeof modRootOverrides === "object" ? { mod_root_overrides: modRootOverrides } : {}),
            forward_cm: Number(forwardCm) || 400,
            yaw_offset: Number(yawOffset) || 0,
            z_offset: Number(zOffset) || 0,
            build: buildJson,
          },
          { bridgeUrl, timeoutMs: 15000 }
        );
        if (res && res.ok === false) {
          throw new Error(res.error || "Native bridge rejected spawn request.");
        }
        return {
          ok: true,
          transport: "native_dll_http",
          requestId: res?.request_id || requestId,
          total: res?.total || totalObjects,
          piecesTotal: res?.pieces_total ?? (Array.isArray(buildJson.pieces) ? buildJson.pieces.length : 0),
          extrasTotal: res?.extras_total ?? (totalObjects - (Array.isArray(buildJson.pieces) ? buildJson.pieces.length : 0)),
          remapped: res?.remapped || 0,
          totalWaves: res?.total_waves || 0,
          batchSize: res?.batch_size || 0,
          batchIntervalMs: res?.batch_interval_ms || 0,
          waveSettleMs: res?.wave_settle_ms || 0,
          etaSeconds: res?.eta_seconds || 0,
          spawnFnSig: res?.spawn_fn_sig || "",
        };
      } catch (err) {
        lastErr = err;
        const isTransient = /fetch failed|ECONNREFUSED|AbortError|timeout|ECONNRESET/i.test(
          String(err?.cause?.code || err?.message || "")
        );
        if (!isTransient || attempt === 1) break;
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    const detail = lastErr?.cause?.code || lastErr?.message || "Connection failed";
    throw new Error(
      `Push failed — could not reach in-game RSDWBuilderBridge (${bridgeUrl}): ${detail}. Make sure RuneScape: Dragonwilds is running and loaded into a world.`
    );
  }
  const liveDir = ensureLiveDir(appDataRoot);
  const payloadPath = path.join(liveDir, "payload_build.json");
  writeJsonAtomic(payloadPath, buildJson);
  return sendBridgeCommand(
    "spawn_build",
    {
      payload_path: payloadPath,
      mode,
      ghost: Boolean(ghost),
      free_build: Boolean(freeBuild),
      allow_partial: Boolean(allowPartial),
      forward_cm: Number(forwardCm) || 400,
      yaw_offset: Number(yawOffset) || 0,
      z_offset: Number(zOffset) || 0,
    },
    appDataRoot
  );
}

async function sendCaptureNearbyCommand({
  radiusCm = 5000,
  mode = "connected",
  includeGhosts = false,
  appDataRoot = "",
  bridgeUrl = NATIVE_BRIDGE_URL,
  preferFileFallback = false,
} = {}) {
  if (!preferFileFallback) {
    try {
      const res = await requestNativeBridge(
        "POST",
        "/capture",
        {
          mode: String(mode || "connected"),
          radius_cm: Number(radiusCm) >= 0 ? Number(radiusCm) : 5000,
          include_ghosts: Boolean(includeGhosts),
        },
        { bridgeUrl, timeoutMs: 15000 }
      );
      if (res && res.ok === false) throw new Error(res.error || "Capture failed");
      if (res?.data && res.data.schema === "rsdwtools.buildings.v1") {
        lastNativeCapture = res.data;
        const liveDir = ensureLiveDir(appDataRoot);
        const capturedPath = path.join(liveDir, "captured_build.json");
        writeJsonAtomic(capturedPath, res.data);
        return {
          ok: true,
          transport: "native_dll_http",
          count: res.count ?? res.data.count ?? res.data.pieces?.length ?? 0,
          instancedCount: res.instanced_count ?? 0,
          actorCount: res.actor_count ?? 0,
          mode: res.mode || mode,
          filePath: capturedPath,
          data: res.data,
        };
      }
    } catch (err) {
      const detail = err?.cause?.code || err?.message || "Connection failed";
      throw new Error(
        `Capture failed — could not reach in-game RSDWBuilderBridge (${bridgeUrl}): ${detail}. Make sure RuneScape: Dragonwilds is running and loaded into a world.`
      );
    }
  }
  return sendBridgeCommand("capture_nearby", { radius_cm: Number(radiusCm) || 5000, mode: String(mode || "connected") }, appDataRoot);
}

function readCapturedBuildJson(appDataRoot = "") {
  if (lastNativeCapture && lastNativeCapture.schema === "rsdwtools.buildings.v1" && !appDataRoot) {
    return { filePath: "native-http-capture", data: lastNativeCapture };
  }
  const liveDir = ensureLiveDir(appDataRoot);
  const capturedPath = path.join(liveDir, "captured_build.json");
  if (!fs.existsSync(capturedPath)) {
    throw new Error("No captured build file found yet.");
  }
  const data = readJsonSafe(capturedPath, null);
  if (!data || data.schema !== "rsdwtools.buildings.v1") {
    throw new Error("Captured build file is invalid or empty.");
  }
  return { filePath: capturedPath, data };
}

async function sendDeleteGhostsCommand(appDataRoot = "", { bridgeUrl = NATIVE_BRIDGE_URL } = {}) {
  try {
    const res = await requestNativeBridge("POST", "/delete-ghosts", {}, { bridgeUrl, timeoutMs: 5000 });
    return { ok: true, transport: "native_dll_http", deleted: res?.deleted || 0 };
  } catch {
    return sendBridgeCommand("delete_ghosts", {}, appDataRoot);
  }
}

async function sendClearPropsCommand({ radiusCm = 5000, bridgeUrl = NATIVE_BRIDGE_URL } = {}) {
  const res = await requestNativeBridge(
    "POST",
    "/clear-props",
    { radius_cm: Number.isFinite(Number(radiusCm)) ? Number(radiusCm) : 5000 },
    { bridgeUrl, timeoutMs: 10000 }
  );
  if (res && res.ok === false) {
    throw new Error(res.error || "Bridge rejected clear-props request.");
  }
  return {
    ok: true,
    transport: "native_dll_http",
    deleted: res?.deleted || 0,
    propsDeleted: res?.props_deleted || 0,
    worldItemsDeleted: res?.world_items_deleted || 0,
    radiusCm: res?.radius_cm ?? radiusCm,
    message: res?.message || `Cleared ${res?.deleted || 0} decorative prop(s).`,
  };
}

async function sendPurgeAreaCommand({
  radiusCm = 1500,
  includeBuildings = true,
  includeDecorations = true,
  includeGhosts = true,
  dryRun = false,
  bridgeUrl = NATIVE_BRIDGE_URL,
} = {}) {
  const res = await requestNativeBridge(
    "POST",
    "/purge-area",
    {
      radius_cm: Number.isFinite(Number(radiusCm)) ? Number(radiusCm) : 1500,
      include_buildings: Boolean(includeBuildings),
      include_decorations: Boolean(includeDecorations),
      include_ghosts: Boolean(includeGhosts),
      dry_run: Boolean(dryRun),
    },
    { bridgeUrl, timeoutMs: 18000 }
  );
  if (res && res.ok === false) {
    throw new Error(res.error || "Bridge rejected purge-area request.");
  }
  return {
    ok: true,
    transport: "native_dll_http",
    dryRun: Boolean(res?.dry_run ?? dryRun),
    radiusCm: res?.radius_cm ?? radiusCm,
    buildingsCount: res?.buildings_count || 0,
    actorsCount: res?.actors_count || 0,
    propsCount: res?.props_count || 0,
    worldItemsCount: res?.world_items_count || 0,
    ghostsCount: res?.ghosts_count || 0,
    buildingsDeleted: res?.buildings_deleted || 0,
    actorsDeleted: res?.actors_deleted || 0,
    propsDeleted: res?.props_deleted || 0,
    worldItemsDeleted: res?.world_items_deleted || 0,
    ghostsDeleted: res?.ghosts_deleted || 0,
    total: res?.total || 0,
    deleted: res?.deleted || 0,
    destroyFnSig: res?.destroy_fn_sig || "",
    message: res?.message || "",
  };
}

async function sendRetryFailedCommand({ zLiftCm = 0.5, bridgeUrl = NATIVE_BRIDGE_URL } = {}) {
  const res = await requestNativeBridge(
    "POST",
    "/retry-failed",
    { z_lift_cm: Number.isFinite(Number(zLiftCm)) ? Number(zLiftCm) : 0.5 },
    { bridgeUrl, timeoutMs: 10000 }
  );
  if (res && res.ok === false) {
    throw new Error(res.error || "Bridge rejected retry-failed request.");
  }
  return {
    ok: true,
    transport: "native_dll_http",
    requestId: res?.request_id || "",
    total: res?.total || 0,
  };
}

async function sendCancelBridgeCommand(appDataRoot = "", { bridgeUrl = NATIVE_BRIDGE_URL } = {}) {
  try {
    await requestNativeBridge("POST", "/cancel", {}, { bridgeUrl, timeoutMs: 3000 });
    return { ok: true, transport: "native_dll_http" };
  } catch {
    return sendBridgeCommand("cancel", {}, appDataRoot);
  }
}

module.exports = {
  BRIDGE_MOD_NAME,
  NATIVE_BRIDGE_URL,
  compareSemver,
  ensureLiveDir,
  resolveBundledBridgeModDir,
  getBundledBridgeMeta,
  findUe4ssModsDirs,
  detectSettingsMenuInModsDir,
  normalizeBridgePakMode,
  resolveBridgePakDestination,
  getUe4ssBridgeInstallStatus,
  installUe4ssBridgeMod,
  syncInstalledBridgeMods,
  uninstallUe4ssBridgeMod,
  readLiveBridgeState,
  readLiveBridgeStateAsync,
  requestNativeBridge,
  detectRunningGameProcess,
  evaluateBridgeHealth,
  getBridgeHealthReport,
  extractUeModRoot,
  extractUeModLeafName,
  UE_MOD_CONTAINER_SEGMENTS,
  verifyBuildModMounts,
  sendSpawnBuildCommand,
  sendCaptureNearbyCommand,
  readCapturedBuildJson,
  sendDeleteGhostsCommand,
  sendClearPropsCommand,
  sendPurgeAreaCommand,
  sendRetryFailedCommand,
  sendCancelBridgeCommand,
};
