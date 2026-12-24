const os = require("node:os");

function getPlatformInfo({
  platform = process.platform,
  arch = process.arch,
  isPackaged = false,
  env = process.env,
} = {}) {
  const isWin = platform === "win32";
  const isMac = platform === "darwin";
  const isLinux = platform === "linux";

  const osKey = isWin ? "windows" : isMac ? "macos" : isLinux ? "linux" : platform;
  const osName = isWin ? "Windows" : isMac ? "macOS" : isLinux ? "Linux" : platform;
  const archLabel = arch === "arm64" ? "ARM64" : arch === "x64" ? "x64" : arch;
  const isPortable = Boolean(isWin && env && env.PORTABLE_EXECUTABLE_DIR);
  const isAppImage = Boolean(isLinux && env && env.APPIMAGE);

  let packageFormat = "Dev";
  if (isPackaged) {
    if (isWin) packageFormat = isPortable ? "Portable EXE" : "NSIS Installer";
    else if (isLinux) packageFormat = isAppImage ? "AppImage" : "Linux Package";
    else if (isMac) packageFormat = "macOS App";
    else packageFormat = "Packaged";
  }

  const updaterChannelFile = isMac
    ? "latest-mac.yml"
    : isLinux
      ? "latest-linux.yml"
      : "latest.yml";

  const supportsAutoUpdate = Boolean(
    isPackaged && ((isWin && !isPortable) || (isLinux && isAppImage) || isMac)
  );

  const assetExtensions = isWin
    ? [".exe"]
    : isMac
      ? [".dmg", ".zip"]
      : [".AppImage", ".deb", ".tar.gz"];

  return {
    platform,
    arch,
    osKey,
    osName,
    archLabel,
    osLabel: `${osName} (${archLabel})`,
    packageFormat,
    isPortable,
    isAppImage,
    updaterChannelFile,
    supportsAutoUpdate,
    supportsNativeBridge: isWin || isLinux,
    supportsUe5Cook: isWin || isLinux || isMac,
    assetExtensions,
    totalSystemRamMb: Math.round(os.totalmem() / (1024 * 1024)),
    cpuCount: (os.cpus() || []).length || 1,
    release: os.release(),
  };
}

function pickReleaseAssetForPlatform(assets = [], platformInfo = getPlatformInfo()) {
  if (!Array.isArray(assets) || !assets.length) return null;
  const list = assets.filter((a) => a && a.name && a.browser_download_url);
  const { osKey, arch, isPortable } = platformInfo;

  if (osKey === "windows") {
    if (isPortable) {
      const portable = list.find((a) => /portable.*\.exe$/i.test(a.name));
      if (portable) return portable;
    }
    const setup = list.find((a) => /setup.*\.exe$/i.test(a.name));
    if (setup) return setup;
    return list.find((a) => /\.exe$/i.test(a.name)) || null;
  }

  if (osKey === "linux") {
    const appImg = list.find((a) => /\.AppImage$/i.test(a.name));
    if (appImg) return appImg;
    const deb = list.find((a) => /\.deb$/i.test(a.name));
    if (deb) return deb;
    return list.find((a) => /linux.*\.(tar\.gz|zip)$/i.test(a.name)) || null;
  }

  if (osKey === "macos") {
    const archRe = arch === "arm64" ? /(arm64|apple)/i : /(x64|intel|universal)/i;
    const exactDmg = list.find((a) => /\.dmg$/i.test(a.name) && archRe.test(a.name));
    if (exactDmg) return exactDmg;
    const anyDmg = list.find((a) => /\.dmg$/i.test(a.name));
    if (anyDmg) return anyDmg;
    const exactZip = list.find((a) => /mac.*\.zip$/i.test(a.name) && archRe.test(a.name));
    if (exactZip) return exactZip;
    return list.find((a) => /(mac|darwin|osx).*\.zip$/i.test(a.name)) || null;
  }

  return null;
}

module.exports = {
  getPlatformInfo,
  pickReleaseAssetForPlatform,
};
