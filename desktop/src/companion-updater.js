const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const AdmZip = require("adm-zip");
const { ensureAppDataDirs, loadConfig, readJsonSafe, writeJsonAtomic } = require("./appdata");
const {
  BRIDGE_MOD_NAME,
  getBundledBridgeMeta,
  getUe4ssBridgeInstallStatus,
  installUe4ssBridgeMod,
  compareSemver,
} = require("./game-bridge");

const GITHUB_OWNER = "gh0sted5456-us";
const GITHUB_REPO = "RSDWBaseBuilder";
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=15`;

function getCompanionCacheDirs(appDataRoot = "") {
  const root = ensureAppDataDirs(appDataRoot).root;
  const cacheRoot = path.join(root, "companion-cache");
  const latestDir = path.join(cacheRoot, "latest");
  const modDir = path.join(latestDir, BRIDGE_MOD_NAME);
  const pakDir = path.join(modDir, "paks");
  return { root, cacheRoot, latestDir, modDir, pakDir, metaFile: path.join(cacheRoot, "cached-manifest.json") };
}

function getCachedCompanionMeta(appDataRoot = "") {
  const dirs = getCompanionCacheDirs(appDataRoot);
  const dllPath = path.join(dirs.modDir, "dlls", "main.dll");
  if (!fs.existsSync(dllPath)) return null;
  const meta = readJsonSafe(path.join(dirs.modDir, "bridge-meta.json"), {});
  const cachedManifest = readJsonSafe(dirs.metaFile, {});
  return {
    dir: dirs.modDir,
    pakDir: fs.existsSync(path.join(dirs.pakDir, "RSDWBuilderBridge_P.utoc")) ? dirs.pakDir : "",
    version: meta?.version || cachedManifest?.version || "0.0.0",
    bridgeType: "native_dll",
    source: "github_companion_cache",
    downloadedAtUtc: cachedManifest?.downloadedAtUtc || "",
  };
}

/**
 * Returns the newest local Companion source (preferring a newer downloaded standalone
 * companion in AppData/companion-cache over the Desktop App's bundled copy!).
 */
function resolveBestCompanionSource(envPaths = {}, appDataRoot = "") {
  const bundled = getBundledBridgeMeta(envPaths);
  const cached = getCachedCompanionMeta(appDataRoot);
  if (cached && (!bundled || compareSemver(cached.version, bundled.version) > 0)) {
    return {
      ...cached,
      bundledVersion: bundled?.version || "",
      isCachedOverride: true,
    };
  }
  return bundled
    ? {
        ...bundled,
        bundledVersion: bundled.version,
        isCachedOverride: false,
      }
    : null;
}

function parseVersionFromAssetName(name) {
  const m = String(name || "").match(/RSDW-Companion-Mod-v?(\d+\.\d+\.\d+)/i);
  return m ? m[1] : "";
}

/**
 * Queries GitHub Releases for the newest standalone Companion Mod release
 * (checks both dedicated `companion-v*` releases and app releases carrying companion assets).
 */
async function checkCompanionUpdate({
  appDataRoot = "",
  envPaths = {},
  installs = [],
  pakMode = "auto",
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = loadConfig(appDataRoot);
  const bundled = getBundledBridgeMeta(envPaths);
  const cached = getCachedCompanionMeta(appDataRoot);
  const bestLocal = resolveBestCompanionSource(envPaths, appDataRoot);
  const installStatus = getUe4ssBridgeInstallStatus(installs, envPaths, { pakMode: pakMode || cfg.bridgePakMode || "auto" });
  const installedTargets = (installStatus.targets || []).filter((t) => t.ue4ssFound && t.installed);
  const installedVersion = installedTargets.length
    ? installedTargets.map((t) => t.installedVersion || "0.0.0").sort(compareSemver)[0]
    : "";

  const baseResult = {
    ok: true,
    offline: Boolean(cfg.offlineMode),
    installedVersion,
    bundledVersion: bundled?.version || "",
    cachedVersion: cached?.version || "",
    localBestVersion: bestLocal?.version || "",
    latestVersion: bestLocal?.version || "",
    updateAvailable: false,
    installUpdateNeeded: Boolean(installedVersion && bestLocal && compareSemver(bestLocal.version, installedVersion) > 0),
    releaseTag: "",
    releaseUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
    downloadUrl: "",
    assetName: "",
    sha256: "",
    size: 0,
    notes: "",
    checkedAtUtc: new Date().toISOString(),
  };

  if (cfg.offlineMode) {
    return { ...baseResult, status: "offline", message: "Offline Mode is enabled." };
  }

  try {
    const res = await fetchImpl(RELEASES_API_URL, {
      headers: { "User-Agent": "RSDWBaseBuilder-CompanionUpdater/1.0" },
    });
    if (!res.ok) {
      throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
    }
    const releases = await res.json();
    let bestRemote = null;

    for (const rel of Array.isArray(releases) ? releases : []) {
      if (rel.draft) continue;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const manifestAsset = assets.find((a) => /^companion-manifest\.json$/i.test(a.name || ""));
      const zipAsset = assets.find((a) => /^RSDW-Companion-Mod-v?.*\.zip$/i.test(a.name || ""));
      if (!zipAsset) continue;

      let ver = parseVersionFromAssetName(zipAsset.name);
      let manifest = null;
      if (manifestAsset?.browser_download_url) {
        try {
          const mRes = await fetchImpl(manifestAsset.browser_download_url, {
            headers: { "User-Agent": "RSDWBaseBuilder-CompanionUpdater/1.0" },
          });
          if (mRes.ok) {
            manifest = await mRes.json();
            if (manifest?.version) ver = String(manifest.version).trim();
          }
        } catch {}
      }
      if (!ver) continue;
      if (!bestRemote || compareSemver(ver, bestRemote.version) > 0) {
        bestRemote = {
          version: ver,
          tag: rel.tag_name || manifest?.tag || "",
          releaseUrl: rel.html_url || baseResult.releaseUrl,
          downloadUrl: zipAsset.browser_download_url || manifest?.downloadUrl || "",
          assetName: zipAsset.name || manifest?.assetName || "",
          sha256: String(manifest?.sha256 || "").toLowerCase(),
          size: Number(zipAsset.size || manifest?.size || 0),
          notes: manifest?.notes || rel.body || "",
        };
      }
    }

    if (!bestRemote) {
      return {
        ...baseResult,
        status: "up-to-date",
        message: `Companion v${baseResult.localBestVersion || "3.0.4"} is current (no newer standalone release published).`,
      };
    }

    const baseline = installedVersion || bestLocal?.version || "0.0.0";
    const remoteNewerThanLocal = compareSemver(bestRemote.version, bestLocal?.version || "0.0.0") > 0;
    const remoteNewerThanInstalled = compareSemver(bestRemote.version, baseline) > 0;

    return {
      ...baseResult,
      status: remoteNewerThanInstalled ? "available" : "up-to-date",
      latestVersion: bestRemote.version,
      updateAvailable: remoteNewerThanInstalled,
      remoteNewerThanLocal,
      releaseTag: bestRemote.tag,
      releaseUrl: bestRemote.releaseUrl,
      downloadUrl: bestRemote.downloadUrl,
      assetName: bestRemote.assetName,
      sha256: bestRemote.sha256,
      size: bestRemote.size,
      notes: bestRemote.notes,
      message: remoteNewerThanInstalled
        ? `Companion Mod v${bestRemote.version} is available on GitHub (installed: v${baseline}).`
        : `Companion Mod v${baseline} is up to date.`,
    };
  } catch (err) {
    return {
      ...baseResult,
      ok: false,
      status: "error",
      error: err?.message || String(err),
      message: `Companion update check failed: ${err?.message || err}`,
    };
  }
}

/**
 * Downloads a standalone Companion ZIP from GitHub, verifies SHA-256 (if provided),
 * extracts to AppData/companion-cache/latest, and deploys straight into all detected
 * game UE4SS folders without touching or restarting the Desktop App!
 */
async function downloadAndInstallCompanionUpdate({
  appDataRoot = "",
  envPaths = {},
  installs = [],
  pakMode = "auto",
  checkResult = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = loadConfig(appDataRoot);
  const effPakMode = pakMode || cfg.bridgePakMode || "auto";
  const info =
    checkResult && checkResult.downloadUrl
      ? checkResult
      : await checkCompanionUpdate({ appDataRoot, envPaths, installs, pakMode: effPakMode, fetchImpl });

  if (!info.downloadUrl) {
    throw new Error(info.error || "No standalone Companion Mod download URL found on GitHub.");
  }

  const dirs = getCompanionCacheDirs(appDataRoot);
  fs.mkdirSync(dirs.cacheRoot, { recursive: true });

  const resp = await fetchImpl(info.downloadUrl, {
    headers: { "User-Agent": "RSDWBaseBuilder-CompanionUpdater/1.0" },
  });
  if (!resp.ok) {
    throw new Error(`Companion download failed (HTTP ${resp.status})`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
  if (info.sha256 && actualSha !== info.sha256.toLowerCase()) {
    throw new Error(`Companion ZIP checksum mismatch (expected ${info.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`);
  }

  const zipFile = path.join(dirs.cacheRoot, info.assetName || `RSDW-Companion-Mod-v${info.latestVersion || "latest"}.zip`);
  fs.writeFileSync(zipFile, buf);

  // Extract cleanly into companion-cache/latest
  const stageDir = path.join(dirs.cacheRoot, `stage-${Date.now()}`);
  fs.mkdirSync(stageDir, { recursive: true });
  const zip = new AdmZip(zipFile);
  zip.extractAllTo(stageDir, true);

  // Locate extracted RSDWBuilderBridge root inside stageDir
  const candidateA = path.join(stageDir, BRIDGE_MOD_NAME);
  const extractedRoot = fs.existsSync(path.join(candidateA, "dlls", "main.dll"))
    ? candidateA
    : fs.existsSync(path.join(stageDir, "dlls", "main.dll"))
      ? stageDir
      : "";
  if (!extractedRoot) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw new Error("Downloaded Companion ZIP does not contain RSDWBuilderBridge/dlls/main.dll");
  }

  // Promote stageDir -> companion-cache/latest/RSDWBuilderBridge
  fs.rmSync(dirs.latestDir, { recursive: true, force: true });
  fs.mkdirSync(dirs.latestDir, { recursive: true });
  fs.cpSync(extractedRoot, dirs.modDir, { recursive: true });
  fs.rmSync(stageDir, { recursive: true, force: true });

  const extractedMeta = readJsonSafe(path.join(dirs.modDir, "bridge-meta.json"), {});
  const finalVer = extractedMeta?.version || info.latestVersion || "3.0.4";
  writeJsonAtomic(dirs.metaFile, {
    schema: "RSDWCompanion.CachedManifest.v1",
    version: finalVer,
    releaseTag: info.releaseTag || "",
    assetName: info.assetName || "",
    sha256: actualSha,
    downloadedAtUtc: new Date().toISOString(),
  });

  // Deploy to every detected game install using our cached companion folder as source!
  const overrideEnv = {
    ...envPaths,
    overrideBridgeModDir: dirs.modDir,
    overrideBridgePakDir: fs.existsSync(path.join(dirs.pakDir, "RSDWBuilderBridge_P.utoc")) ? dirs.pakDir : "",
  };

  const deployed = [];
  const errors = [];
  for (const inst of installs || []) {
    if (!inst?.gameRoot) continue;
    try {
      const res = installUe4ssBridgeMod(inst.gameRoot, overrideEnv, { pakMode: effPakMode });
      deployed.push(...(res.installedTo || []));
    } catch (err) {
      if (!/No UE4SS Mods directory/i.test(String(err?.message || ""))) {
        errors.push({ gameRoot: inst.gameRoot, error: err?.message || String(err) });
      }
    }
  }

  return {
    ok: true,
    version: finalVer,
    sha256: actualSha,
    cachedDir: dirs.modDir,
    deployed,
    errors,
    message: deployed.length
      ? `Updated Companion Mod to v${finalVer} in ${deployed.length} game install(s).`
      : `Cached Companion Mod v${finalVer} (ready to deploy once UE4SS is detected).`,
  };
}

module.exports = {
  getCompanionCacheDirs,
  getCachedCompanionMeta,
  resolveBestCompanionSource,
  checkCompanionUpdate,
  downloadAndInstallCompanionUpdate,
};
