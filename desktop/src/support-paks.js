const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const AdmZip = require("adm-zip");
const { getActiveBuilderModsDir, loadConfig, readJsonSafe } = require("./appdata");
const { invalidateDropInZipCache } = require("./zip-kits");

const DEFAULT_GH_RAW = "https://raw.githubusercontent.com/gh0sted5456-us/RSDWBaseBuilder/main/support-paks";

const FALLBACK_MANIFEST = {
  schema: "RSDWBaseBuilder.SupportPaks.v1",
  repository: "gh0sted5456-us/RSDWBaseBuilder",
  packs: [
    {
      id: "builders-resource-smoothgray",
      kit_id: "builders-resource-smoothgray",
      name: "Builder's Resource — Smooth Gray Architectural Kit",
      shortName: "Builder's Resource (Smooth Gray)",
      version: "1.0.0",
      pieceCount: 257,
      categoryCount: 13,
      description:
        "257 smooth-shaded neutral clay-gray Dragonwilds architectural building templates stripped of decorative overlays, with exact cm/m measurements and BuildingSnapComponent sockets. Ready for building, carving in Prop Builder, or importing into Blender & UE 5.6.",
      builderZip: {
        fileName: "RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip",
        relPath: "builders-resource/RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip",
        sizeBytes: 4966000,
        downloadUrl: `${DEFAULT_GH_RAW}/builders-resource/RSDW-Builders-Resource-SmoothGray.rsdwbuilder.zip`,
      },
      modderZip: {
        fileName: "RSDW-Builders-Resource-SmoothGray.zip",
        relPath: "builders-resource/RSDW-Builders-Resource-SmoothGray.zip",
        sizeBytes: 10160000,
        downloadUrl: `${DEFAULT_GH_RAW}/builders-resource/RSDW-Builders-Resource-SmoothGray.zip`,
      },
      measurements: {
        fileName: "MEASUREMENTS.md",
        relPath: "builders-resource/MEASUREMENTS.md",
        rawUrl: `${DEFAULT_GH_RAW}/builders-resource/MEASUREMENTS.md`,
        webUrl: "https://github.com/gh0sted5456-us/RSDWBaseBuilder/blob/main/support-paks/builders-resource/MEASUREMENTS.md",
      },
    },
  ],
};

function candidateSupportRoots(envPaths = {}) {
  const roots = [];
  if (envPaths?.repoRoot) roots.push(path.join(envPaths.repoRoot, "support-paks"));
  if (envPaths?.resourcesPath) roots.push(path.join(envPaths.resourcesPath, "support-paks"));
  roots.push(path.resolve(__dirname, "..", "..", "support-paks"));
  return Array.from(new Set(roots.filter(Boolean)));
}

function loadSupportManifest(envPaths = {}) {
  for (const root of candidateSupportRoots(envPaths)) {
    const manifestPath = path.join(root, "manifest.json");
    if (fs.existsSync(manifestPath)) {
      const parsed = readJsonSafe(manifestPath, null);
      if (parsed && Array.isArray(parsed.packs)) {
        return { manifest: parsed, manifestRoot: root };
      }
    }
  }
  return { manifest: FALLBACK_MANIFEST, manifestRoot: "" };
}

function findLocalSupportFile(relPath, envPaths = {}) {
  if (!relPath) return "";
  for (const root of candidateSupportRoots(envPaths)) {
    const candidate = path.join(root, relPath);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return "";
}

function listOptionalSupportPacks({ appDataRoot = "", envPaths = {} } = {}) {
  const { manifest } = loadSupportManifest(envPaths);
  const builderModsDir = getActiveBuilderModsDir(appDataRoot);

  return (manifest.packs || []).map((pack) => {
    const zipFileName = pack.builderZip?.fileName || `${pack.id}.rsdwbuilder.zip`;
    const installedPath = path.join(builderModsDir, zipFileName);
    const installed = fs.existsSync(installedPath) && fs.statSync(installedPath).isFile();
    const localBuilderZip = findLocalSupportFile(pack.builderZip?.relPath, envPaths);
    const localModderZip = findLocalSupportFile(pack.modderZip?.relPath, envPaths);
    const localMeasurements = findLocalSupportFile(pack.measurements?.relPath, envPaths);
    return {
      ...pack,
      installed,
      installedPath: installed ? installedPath : "",
      installedSizeBytes: installed ? fs.statSync(installedPath).size : 0,
      hasLocalSource: Boolean(localBuilderZip),
      hasLocalModderZip: Boolean(localModderZip),
      hasLocalMeasurements: Boolean(localMeasurements || installed),
      builderModsDir,
    };
  });
}

async function fetchBufferWithFallback({ localPath, remoteUrl, offlineMode = false, fetchImpl = globalThis.fetch, expectedSha256 = "", onProgress = null }) {
  if (localPath && fs.existsSync(localPath)) {
    onProgress?.({ phase: "copying", percent: 50, message: "Installing from local support-paks cache..." });
    const buf = fs.readFileSync(localPath);
    onProgress?.({ phase: "verifying", percent: 90, message: "Verifying package..." });
    return { buffer: buf, source: "local" };
  }
  if (offlineMode) {
    throw new Error("Strict Offline Mode is enabled and no local support-paks copy was found. Disable Offline Mode to download from GitHub.");
  }
  if (!remoteUrl) {
    throw new Error("No download URL configured for this optional support pack.");
  }
  onProgress?.({ phase: "downloading", percent: 15, message: `Downloading from GitHub (${path.basename(remoteUrl)})...` });
  const res = await fetchImpl(remoteUrl, {
    headers: { "User-Agent": "RSDWBaseBuilder-Desktop" },
  });
  if (!res.ok) {
    throw new Error(`GitHub download failed (${res.status} ${res.statusText || ""}) for ${remoteUrl}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  onProgress?.({ phase: "verifying", percent: 90, message: "Verifying ZIP integrity..." });
  if (expectedSha256) {
    const actual = crypto.createHash("sha256").update(buf).digest("hex");
    if (actual.toLowerCase() !== String(expectedSha256).toLowerCase()) {
      throw new Error(`Checksum mismatch while downloading ${path.basename(remoteUrl)} (expected ${expectedSha256.slice(0, 12)}, got ${actual.slice(0, 12)})`);
    }
  }
  return { buffer: buf, source: "github" };
}

async function installOptionalSupportPack(packId, { appDataRoot = "", envPaths = {}, fetchImpl = globalThis.fetch, onProgress = null } = {}) {
  const packs = listOptionalSupportPacks({ appDataRoot, envPaths });
  const pack = packs.find((p) => p.id === packId || p.kit_id === packId);
  if (!pack) {
    throw new Error(`Unknown optional support pack: ${packId}`);
  }
  const cfg = loadConfig(appDataRoot);
  const localPath = findLocalSupportFile(pack.builderZip?.relPath, envPaths);
  const { buffer, source } = await fetchBufferWithFallback({
    localPath,
    remoteUrl: pack.builderZip?.downloadUrl,
    offlineMode: Boolean(cfg.offlineMode),
    fetchImpl,
    expectedSha256: pack.builderZip?.sha256 || "",
    onProgress,
  });

  // Verify valid ZIP containing rsdw-kit.json
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error("Downloaded file is not a valid ZIP archive.");
  }
  const zip = new AdmZip(buffer);
  if (!zip.getEntry("rsdw-kit.json")) {
    throw new Error("Downloaded support pack is missing rsdw-kit.json.");
  }

  const builderModsDir = getActiveBuilderModsDir(appDataRoot);
  fs.mkdirSync(builderModsDir, { recursive: true });
  const destPath = path.join(builderModsDir, pack.builderZip.fileName);
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, destPath);
  invalidateDropInZipCache?.();
  onProgress?.({ phase: "done", percent: 100, message: `Installed ${pack.shortName} (${pack.pieceCount} pieces)` });

  return {
    ok: true,
    packId: pack.id,
    kitId: pack.kit_id,
    name: pack.name,
    pieceCount: pack.pieceCount,
    source,
    installedPath: destPath,
    sizeBytes: buffer.length,
  };
}

function removeOptionalSupportPack(packId, { appDataRoot = "", envPaths = {} } = {}) {
  const packs = listOptionalSupportPacks({ appDataRoot, envPaths });
  const pack = packs.find((p) => p.id === packId || p.kit_id === packId);
  if (!pack) {
    throw new Error(`Unknown optional support pack: ${packId}`);
  }
  const builderModsDir = getActiveBuilderModsDir(appDataRoot);
  const targetPath = path.join(builderModsDir, pack.builderZip.fileName);
  let removed = false;
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
    removed = true;
  }
  invalidateDropInZipCache?.();
  return { ok: true, packId: pack.id, removed, targetPath };
}

async function saveSupportPackModderZip(packId, destPath, { appDataRoot = "", envPaths = {}, fetchImpl = globalThis.fetch } = {}) {
  const packs = listOptionalSupportPacks({ appDataRoot, envPaths });
  const pack = packs.find((p) => p.id === packId || p.kit_id === packId);
  if (!pack || !pack.modderZip) {
    throw new Error(`Modder ZIP not available for support pack: ${packId}`);
  }
  const cfg = loadConfig(appDataRoot);
  const localPath = findLocalSupportFile(pack.modderZip.relPath, envPaths);
  const { buffer, source } = await fetchBufferWithFallback({
    localPath,
    remoteUrl: pack.modderZip.downloadUrl,
    offlineMode: Boolean(cfg.offlineMode),
    fetchImpl,
    expectedSha256: pack.modderZip.sha256 || "",
  });
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buffer);
  return {
    ok: true,
    packId: pack.id,
    source,
    savedPath: destPath,
    sizeBytes: buffer.length,
  };
}

function readSupportPackMeasurements(packId, { appDataRoot = "", envPaths = {} } = {}) {
  const packs = listOptionalSupportPacks({ appDataRoot, envPaths });
  const pack = packs.find((p) => p.id === packId || p.kit_id === packId);
  if (!pack) {
    throw new Error(`Unknown optional support pack: ${packId}`);
  }
  // 1. Local repo or bundled extraResources MEASUREMENTS.md
  const localMd = findLocalSupportFile(pack.measurements?.relPath, envPaths);
  if (localMd) {
    return {
      ok: true,
      packId: pack.id,
      filePath: localMd,
      webUrl: pack.measurements?.webUrl || "",
      markdown: fs.readFileSync(localMd, "utf8"),
    };
  }
  // 2. Embedded inside installed .rsdwbuilder.zip
  if (pack.installed && pack.installedPath) {
    const zip = new AdmZip(pack.installedPath);
    const entry = zip.getEntry("MEASUREMENTS.md");
    if (entry) {
      return {
        ok: true,
        packId: pack.id,
        filePath: pack.installedPath,
        webUrl: pack.measurements?.webUrl || "",
        markdown: entry.getData().toString("utf8"),
      };
    }
  }
  return {
    ok: false,
    packId: pack.id,
    filePath: "",
    webUrl: pack.measurements?.webUrl || "",
    markdown: "",
  };
}

module.exports = {
  listOptionalSupportPacks,
  installOptionalSupportPack,
  removeOptionalSupportPack,
  saveSupportPackModderZip,
  readSupportPackMeasurements,
};
