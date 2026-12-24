const { app } = require("electron");
const { loadConfig } = require("./appdata");
const { getPlatformInfo, pickReleaseAssetForPlatform } = require("./platform-info");

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch {
  autoUpdater = null;
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function createUpdateManager({ sendToRenderer, appDataRoot = "" }) {
  const platformInfo = getPlatformInfo({ isPackaged: app.isPackaged });
  let state = {
    status: "idle", // idle | checking | available | not-available | downloading | downloaded | error | offline | dev
    currentVersion: app.getVersion(),
    availableVersion: "",
    releaseNotes: "",
    releaseUrl: "",
    downloadUrl: "",
    downloadAssetName: "",
    percent: 0,
    error: "",
    platform: platformInfo.platform,
    arch: platformInfo.arch,
    osKey: platformInfo.osKey,
    osLabel: platformInfo.osLabel,
    packageFormat: platformInfo.packageFormat,
    updaterChannelFile: platformInfo.updaterChannelFile,
    supportsAutoUpdate: platformInfo.supportsAutoUpdate,
  };

  function broadcast(patch) {
    state = { ...state, ...patch };
    sendToRenderer("rsdw:update-status", state);
    return state;
  }

  if (autoUpdater && platformInfo.supportsAutoUpdate) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on("checking-for-update", () => {
      broadcast({ status: "checking", error: "", percent: 0 });
    });
    autoUpdater.on("update-available", (info) => {
      broadcast({
        status: "available",
        availableVersion: info?.version || "",
        releaseNotes: typeof info?.releaseNotes === "string" ? info.releaseNotes : "",
        releaseUrl: info?.version
          ? `https://github.com/gh0sted5456-us/RSDWBaseBuilder/releases/tag/v${String(info.version).replace(/^v/i, "")}`
          : "",
        error: "",
      });
    });
    autoUpdater.on("update-not-available", () => {
      broadcast({ status: "not-available", availableVersion: "", downloadUrl: "", downloadAssetName: "", error: "" });
    });
    autoUpdater.on("download-progress", (progress) => {
      broadcast({
        status: "downloading",
        percent: Math.round(progress?.percent || 0),
      });
    });
    autoUpdater.on("update-downloaded", (info) => {
      broadcast({
        status: "downloaded",
        availableVersion: info?.version || state.availableVersion,
        percent: 100,
      });
    });
    autoUpdater.on("error", (err) => {
      broadcast({
        status: "error",
        error: err?.message || "Update check failed",
      });
    });
  }

  async function checkGitHubReleasesApiFallback() {
    broadcast({ status: "checking", error: "" });
    try {
      const res = await fetch("https://api.github.com/repos/gh0sted5456-us/RSDWBaseBuilder/releases/latest", {
        headers: { "User-Agent": `RSDWBaseBuilder/${app.getVersion()} (${platformInfo.osLabel})` },
      });
      if (res.status === 404) {
        return broadcast({ status: "not-available", error: "No GitHub releases published yet." });
      }
      if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
      const release = await res.json();
      const tag = String(release.tag_name || "").replace(/^v/i, "");
      const matchedAsset = pickReleaseAssetForPlatform(release.assets || [], platformInfo);
      if (tag && compareSemver(tag, app.getVersion()) > 0) {
        return broadcast({
          status: "available",
          availableVersion: tag,
          releaseNotes: release.body || "",
          releaseUrl: release.html_url || "",
          downloadUrl: matchedAsset?.browser_download_url || release.html_url || "",
          downloadAssetName: matchedAsset?.name || "",
          error: "",
        });
      }
      return broadcast({
        status: "not-available",
        availableVersion: "",
        releaseUrl: release.html_url || "",
        downloadUrl: "",
        downloadAssetName: "",
        error: "",
      });
    } catch (err) {
      return broadcast({ status: "error", error: err.message || "Unable to reach GitHub Releases" });
    }
  }

  async function checkForUpdates({ manual = false } = {}) {
    const cfg = loadConfig(appDataRoot);
    if (cfg.offlineMode) {
      return broadcast({
        status: "offline",
        error: manual ? "Disable Offline Mode to check GitHub for updates." : "",
      });
    }
    if (!platformInfo.supportsAutoUpdate) {
      // Dev builds, Windows Portable, or non-AppImage Linux packages still check GitHub Releases for their exact OS!
      if (!manual && !app.isPackaged) return state;
      return checkGitHubReleasesApiFallback();
    }
    if (!autoUpdater) {
      return checkGitHubReleasesApiFallback();
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      broadcast({ status: "error", error: err?.message || "Update check failed" });
    }
    return state;
  }

  async function downloadUpdate() {
    if (!autoUpdater || !platformInfo.supportsAutoUpdate) {
      return broadcast({
        status: state.status === "available" ? "available" : "error",
        error: state.downloadUrl
          ? `Portable / ${platformInfo.packageFormat} build — click Download for ${platformInfo.osLabel} to open the release asset.`
          : `Auto-download is supported on installed Windows (NSIS), Linux (AppImage), and macOS builds.`,
      });
    }
    try {
      await autoUpdater.downloadUpdate();
    } catch (err) {
      broadcast({ status: "error", error: err?.message || "Download failed" });
    }
    return state;
  }

  function installUpdate() {
    if (autoUpdater && platformInfo.supportsAutoUpdate && state.status === "downloaded") {
      autoUpdater.quitAndInstall(false, true);
    }
  }

  return {
    getState: () => state,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
  };
}

module.exports = {
  createUpdateManager,
  compareSemver,
};
