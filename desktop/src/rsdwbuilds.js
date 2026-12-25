const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const { ensureAppDataDirs, loadConfig, readJsonSafe, writeJsonAtomic } = require("./appdata");
const { normalizeRequiredMods, listPresets, savePreset } = require("./presets");
const { getSavedKitNexusLinks } = require("./nexus");
const { getSavedKitCurseForgeLinks } = require("./curseforge");

const RSDWBUILDS_BASE = "https://rsdwbuilds.com";
const RSDWBUILDS_BUILDS_URL = `${RSDWBUILDS_BASE}/builds/`;
const RSDWBUILDS_PREFABS_URL = `${RSDWBUILDS_BASE}/prefabs/`;
const RSDWBUILDS_SUBMIT_URL = `${RSDWBUILDS_BASE}/submit/`;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

const STOPWORDS = new Set([
  "a", "an", "and", "the", "of", "on", "in", "at", "to", "for", "by",
  "with", "from", "into", "onto", "my", "our", "your", "their", "this",
  "that", "these", "those", "is", "it", "as", "or", "but", "new", "old",
]);

function slugifyRsdw(s) {
  return (
    String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || `build-${Date.now()}`
  );
}

function getRsdwBuildsCachePath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "rsdwbuilds-cache.json");
}

function getRsdwBuildsDownloadsDir(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const dir = path.join(paths.root, "rsdwbuilds-downloads");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveBundledSnapshotPath({ resourcesPath = "", repoRoot = "" } = {}) {
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "rsdwbuilds-snapshot.json") : "",
    repoRoot ? path.join(repoRoot, "desktop", "resources", "rsdwbuilds-snapshot.json") : "",
    path.resolve(__dirname, "..", "resources", "rsdwbuilds-snapshot.json"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return "";
}

function joinRsdwUrl(folderUrl, rel) {
  if (!rel) return "";
  if (/^https?:\/\//i.test(rel)) return rel;
  if (rel.startsWith("/")) return `${RSDWBUILDS_BASE}${rel}`;
  return `${folderUrl}/${rel}`;
}

function normalizeRsdwBuildsEntry(dataset, slug, raw) {
  if (!raw || typeof raw !== "object") return null;
  const ds = dataset === "prefabs" ? "prefabs" : "builds";
  const folderUrl = `${RSDWBUILDS_BASE}/data/${ds}/${encodeURIComponent(slug)}`;
  const authors = Array.isArray(raw.authors) ? raw.authors.map((a) => String(a || "").trim()).filter(Boolean) : [];
  const tags = Array.isArray(raw.tags) ? raw.tags.map((t) => String(t || "").trim()).filter(Boolean) : [];
  const imageRel = raw.image || (Array.isArray(raw.images) ? raw.images[0] : "") || "";
  const images = (Array.isArray(raw.images) ? raw.images : imageRel ? [imageRel] : [])
    .map((img) => joinRsdwUrl(folderUrl, img))
    .filter(Boolean);
  const downloadName = String(raw.download || "").trim();
  const downloadUrl = downloadName ? joinRsdwUrl(folderUrl, downloadName) : "";
  const requiredMods = Array.isArray(raw.required_mods) ? raw.required_mods : [];
  const isModded = Boolean(raw.is_modded || requiredMods.length > 0 || tags.some((t) => /^modded$/i.test(t)));

  return {
    id: `rsdwbuilds:${ds}:${slug}`,
    source: "rsdwbuilds",
    dataset: ds,
    slug,
    bundled: true,
    name: String(raw.name || slug).trim(),
    description: String(raw.description || "").trim(),
    author: authors.join(", ") || "RSDWBuilds Community",
    authors,
    tags,
    cover_url: joinRsdwUrl(folderUrl, imageRel),
    images,
    download_name: downloadName,
    download_url: downloadUrl,
    page_url: ds === "prefabs" ? `${RSDWBUILDS_PREFABS_URL}?q=${encodeURIComponent(slug)}` : `${RSDWBUILDS_BUILDS_URL}?q=${encodeURIComponent(slug)}`,
    youtube: String(raw.youtube || "").trim(),
    nexusmods: String(raw.nexusmods || "").trim(),
    published_unix: Number(raw.published_unix || 0),
    is_modded: isModded,
    required_mods: requiredMods,
    stats: raw.piece_stats || null,
  };
}

async function fetchJsonTimeout(url, fetchImpl = globalThis.fetch, timeoutMs = 10000) {
  const res = await fetchImpl(url, {
    headers: { "User-Agent": "RSDWBaseBuilder/1.0 (+https://github.com/gh0sted5456-us/RSDWBaseBuilder)" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function fetchDatasetEntries(dataset, fetchImpl = globalThis.fetch) {
  const ds = dataset === "prefabs" ? "prefabs" : "builds";
  const manifest = await fetchJsonTimeout(`${RSDWBUILDS_BASE}/data/${ds}/index.json`, fetchImpl);
  const slugs = (manifest && (manifest.entries || manifest[ds])) || [];
  const out = [];
  const BATCH = 12;
  for (let i = 0; i < slugs.length; i += BATCH) {
    const slice = slugs.slice(i, i + BATCH);
    const settled = await Promise.all(
      slice.map(async (slug) => {
        try {
          const raw = await fetchJsonTimeout(`${RSDWBUILDS_BASE}/data/${ds}/${encodeURIComponent(slug)}/build.json`, fetchImpl, 8000);
          return normalizeRsdwBuildsEntry(ds, slug, raw);
        } catch {
          return null;
        }
      })
    );
    for (const item of settled) {
      if (item) out.push(item);
    }
  }
  out.sort((a, b) => (b.published_unix || 0) - (a.published_unix || 0));
  return out;
}

async function listRsdwBuildsCatalog({
  force = false,
  appDataRoot = "",
  envPaths = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = loadConfig(appDataRoot);
  const cachePath = getRsdwBuildsCachePath(appDataRoot);
  const cached = readJsonSafe(cachePath, null);
  const snapshotPath = resolveBundledSnapshotPath(envPaths);
  const bundledSnapshot = snapshotPath ? readJsonSafe(snapshotPath, null) : null;

  const cacheFresh = Boolean(
    cached &&
      Array.isArray(cached.builds) &&
      Array.isArray(cached.prefabs) &&
      Date.now() - Number(cached.fetchedAtMs || 0) < CACHE_TTL_MS
  );

  if (!force && cacheFresh) {
    return {
      builds: cached.builds,
      prefabs: cached.prefabs,
      source: "cache",
      offline: Boolean(cfg.offlineMode),
      fetchedAt: cached.fetchedAt || "",
      urls: { builds: RSDWBUILDS_BUILDS_URL, prefabs: RSDWBUILDS_PREFABS_URL, submit: RSDWBUILDS_SUBMIT_URL },
    };
  }

  if (cfg.offlineMode) {
    const fallback = cached || bundledSnapshot || { builds: [], prefabs: [] };
    return {
      builds: fallback.builds || [],
      prefabs: fallback.prefabs || [],
      source: cached ? "offline-cache" : bundledSnapshot ? "bundled-snapshot" : "offline-empty",
      offline: true,
      fetchedAt: fallback.fetchedAt || "",
      urls: { builds: RSDWBUILDS_BUILDS_URL, prefabs: RSDWBUILDS_PREFABS_URL, submit: RSDWBUILDS_SUBMIT_URL },
    };
  }

  try {
    const [builds, prefabs] = await Promise.all([
      fetchDatasetEntries("builds", fetchImpl),
      fetchDatasetEntries("prefabs", fetchImpl),
    ]);
    const payload = {
      schema: "RSDWBaseBuilder.RSDWBuildsCache.v1",
      fetchedAt: new Date().toISOString(),
      fetchedAtMs: Date.now(),
      builds,
      prefabs,
    };
    writeJsonAtomic(cachePath, payload);
    return {
      builds,
      prefabs,
      source: "live",
      offline: false,
      fetchedAt: payload.fetchedAt,
      urls: { builds: RSDWBUILDS_BUILDS_URL, prefabs: RSDWBUILDS_PREFABS_URL, submit: RSDWBUILDS_SUBMIT_URL },
    };
  } catch (err) {
    const fallback = cached || bundledSnapshot || { builds: [], prefabs: [] };
    return {
      builds: fallback.builds || [],
      prefabs: fallback.prefabs || [],
      source: cached ? "stale-cache" : bundledSnapshot ? "bundled-snapshot" : "error",
      offline: false,
      error: err?.message || "Failed to refresh RSDWBuilds.com catalog",
      fetchedAt: fallback.fetchedAt || "",
      urls: { builds: RSDWBUILDS_BUILDS_URL, prefabs: RSDWBUILDS_PREFABS_URL, submit: RSDWBUILDS_SUBMIT_URL },
    };
  }
}

async function loadRsdwBuildBlueprint({
  dataset,
  slug,
  downloadUrl,
  appDataRoot = "",
  fetchImpl = globalThis.fetch,
} = {}) {
  const ds = dataset === "prefabs" ? "prefabs" : "builds";
  const safeSlug = slugifyRsdw(slug);
  const dlDir = path.join(getRsdwBuildsDownloadsDir(appDataRoot), ds);
  fs.mkdirSync(dlDir, { recursive: true });
  const localPath = path.join(dlDir, `${safeSlug}.json`);

  const cached = readJsonSafe(localPath, null);
  if (cached && cached.schema === "rsdwtools.buildings.v1") {
    return { buildJson: cached, cachedPath: localPath, fromCache: true };
  }

  const cfg = loadConfig(appDataRoot);
  if (cfg.offlineMode) {
    throw new Error("Strict Offline Mode is enabled and this RSDWBuilds.com blueprint has not been downloaded yet.");
  }
  if (!downloadUrl) {
    throw new Error(`No download URL available for ${ds}/${slug}`);
  }
  const buildJson = await fetchJsonTimeout(downloadUrl, fetchImpl, 15000);
  if (!buildJson || typeof buildJson !== "object") {
    throw new Error("Downloaded RSDWBuilds.com file is not valid JSON.");
  }
  writeJsonAtomic(localPath, buildJson);
  return { buildJson, cachedPath: localPath, fromCache: false };
}

function buildSubmissionTags({ dataset, name, authors, requiredMods }) {
  const tags = new Set();
  tags.add(dataset === "prefabs" ? "prefab" : "build");
  const words = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  for (const w of words.slice(0, 6)) tags.add(w);
  for (const a of authors || []) {
    const clean = slugifyRsdw(a);
    if (clean) tags.add(`by-${clean}`);
  }
  if ((requiredMods || []).length > 0) {
    tags.add("modded");
    for (const m of requiredMods) {
      const cleanMod = slugifyRsdw(m.kit_name || m.kit_id || "");
      if (cleanMod) tags.add(cleanMod);
    }
  } else {
    tags.add("vanilla");
  }
  return Array.from(tags);
}

function collectModdedPieceBreakdown(buildJson, requiredMods) {
  const pieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  const byKey = new Map();
  let vanillaCount = 0;
  let moddedCount = 0;

  for (const p of pieces) {
    const rawName = String(p.piece_data_name || p.class_name || "");
    const isMod = /\/Mods\//i.test(rawName) || (rawName.startsWith("/") && !/^\/(Game|Script|Engine)\//i.test(rawName));
    if (!isMod) {
      vanillaCount += 1;
      continue;
    }
    moddedCount += 1;
    const stem = (rawName.split("/").pop() || rawName).split(".").pop() || rawName;
    const matchedMod = (requiredMods || []).find((m) =>
      (m.ue_mount_roots || []).some((r) => rawName.toLowerCase().includes(String(r).toLowerCase()))
    );
    const key = rawName || stem;
    if (!byKey.has(key)) {
      byKey.set(key, {
        piece_data_name: rawName,
        asset_stem: stem,
        kit_id: matchedMod?.kit_id || "",
        kit_name: matchedMod?.kit_name || "Modded Kit",
        nexus_url: matchedMod?.nexus_url || "",
        count: 0,
      });
    }
    byKey.get(key).count += 1;
  }

  return {
    total_pieces: pieces.length,
    vanilla_pieces: vanillaCount,
    modded_pieces: moddedCount,
    modded_piece_entries: Array.from(byKey.values()).sort((a, b) => b.count - a.count),
  };
}

function formatSubmissionModListText({ name, dataset, profile, authors, breakdown, requiredMods }) {
  const lines = [
    `RSDWBuilds.com Submission — ${name} (${dataset === "prefabs" ? "Prefab" : "Build"})`,
    "=".repeat(64),
    `Authors: ${(authors || []).join(", ") || "Unknown"}`,
  ];
  if (profile?.nexusProfileUrl) lines.push(`Creator Nexus Profile: ${profile.nexusProfileUrl}`);
  if (profile?.discordUsername) lines.push(`Creator Discord: ${profile.discordUsername}`);
  if (profile?.youtubeUrl) lines.push(`Creator YouTube: ${profile.youtubeUrl}`);
  lines.push(
    "",
    `Pieces: ${breakdown.total_pieces} total (${breakdown.vanilla_pieces} vanilla, ${breakdown.modded_pieces} modded)`,
    ""
  );
  if (!requiredMods.length) {
    lines.push("Required Mods: None (100% Vanilla)");
  } else {
    lines.push(`Required Mods (${requiredMods.length}):`);
    for (const m of requiredMods) {
      const ver = m.version ? ` v${m.version}` : "";
      const by = m.author ? ` by ${m.author}` : "";
      const link = m.nexus_url || m.curseforge_url || "(local mod)";
      lines.push(`  - ${m.kit_name}${ver}${by} [${m.piece_count || 0} pcs] — ${link}`);
      if (m.ue_mount_roots?.length) {
        lines.push(`    UE Mount: ${m.ue_mount_roots.join(", ")}`);
      }
    }
  }
  if (breakdown.modded_piece_entries.length) {
    lines.push("", `Modded Pieces Breakdown (${breakdown.modded_piece_entries.length} unique types):`);
    for (const mp of breakdown.modded_piece_entries) {
      lines.push(`  - ${mp.count}x ${mp.asset_stem} (${mp.kit_name}) — ${mp.piece_data_name}`);
    }
  }
  return lines.join("\n") + "\n";
}

function packageRsdwBuildsSubmission({
  dataset = "prefabs",
  name = "Untitled Build",
  description = "",
  authors = [],
  profile = {},
  youtube = "",
  nexusmods = "",
  buildJson = null,
  requiredMods: rawRequiredMods = [],
  coverDataUrl = "",
  extraImages = [],
  outputPath = "",
  appDataRoot = "",
} = {}) {
  const ds = dataset === "builds" ? "builds" : "prefabs";
  const cleanName = String(name || "").trim().slice(0, 80);
  if (!cleanName) throw new Error("Build/Prefab name is required.");
  if (!buildJson || typeof buildJson !== "object" || !Array.isArray(buildJson.pieces) || !buildJson.pieces.length) {
    throw new Error("Active build has no pieces to submit.");
  }

  const slug = slugifyRsdw(cleanName);
  const authorList = (Array.isArray(authors) ? authors : String(authors || "").split(","))
    .map((a) => String(a || "").trim())
    .filter(Boolean);
  if (!authorList.length && profile?.displayName) authorList.push(String(profile.displayName).trim());
  if (!authorList.length) authorList.push("Community Builder");

  const savedNexusLinks = getSavedKitNexusLinks(appDataRoot);
  const savedCfLinks = getSavedKitCurseForgeLinks(appDataRoot);
  const requiredMods = normalizeRequiredMods(rawRequiredMods, buildJson, savedNexusLinks, savedCfLinks);
  const breakdown = collectModdedPieceBreakdown(buildJson, requiredMods);
  const tags = buildSubmissionTags({ dataset: ds, name: cleanName, authors: authorList, requiredMods });

  const cleanProfile = {
    display_name: String(profile?.displayName || authorList[0] || "").trim(),
    nexus_profile_url: String(profile?.nexusProfileUrl || "").trim(),
    discord_username: String(profile?.discordUsername || "").trim(),
    youtube_url: String(profile?.youtubeUrl || youtube || "").trim(),
  };

  const primaryNexusUrl =
    String(nexusmods || "").trim() ||
    requiredMods.find((m) => m.nexus_url)?.nexus_url ||
    cleanProfile.nexus_profile_url ||
    "";
  const downloadFileName = `${slug.replace(/-/g, "_")}.json`;

  const imageBuffers = [];
  if (coverDataUrl && typeof coverDataUrl === "string" && coverDataUrl.startsWith("data:image/")) {
    const m = coverDataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
    if (m) {
      const ext = m[1].toLowerCase() === "jpeg" ? ".jpg" : `.${m[1].toLowerCase()}`;
      imageBuffers.push({ name: `cover${ext}`, buf: Buffer.from(m[2], "base64") });
    }
  }
  for (let i = 0; i < (extraImages || []).length; i++) {
    const item = extraImages[i];
    if (item?.dataUrl && item.dataUrl.startsWith("data:image/")) {
      const m = item.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (m) {
        const ext = m[1].toLowerCase() === "jpeg" ? ".jpg" : `.${m[1].toLowerCase()}`;
        imageBuffers.push({ name: `screenshot_${i + 1}${ext}`, buf: Buffer.from(m[2], "base64") });
      }
    }
  }

  const cardJson = {
    name: cleanName,
    description: String(description || "").trim().slice(0, 600) || `${cleanName} submitted from RSDW Base Builder.`,
    authors: authorList,
    author_profile: cleanProfile,
    tags,
    image: imageBuffers[0]?.name || "cover.png",
    images: imageBuffers.map((img) => img.name),
    download: downloadFileName,
    is_modded: requiredMods.length > 0 || breakdown.modded_pieces > 0,
    piece_stats: {
      total_pieces: breakdown.total_pieces,
      vanilla_pieces: breakdown.vanilla_pieces,
      modded_pieces: breakdown.modded_pieces,
    },
    required_mods: requiredMods.map((m) => ({
      kit_id: m.kit_id,
      kit_name: m.kit_name,
      version: m.version,
      author: m.author,
      piece_count: m.piece_count,
      ue_mount_roots: m.ue_mount_roots,
      nexus_mod_id: m.nexus_mod_id || null,
      nexus_url: m.nexus_url || "",
      curseforge_url: m.curseforge_url || "",
    })),
    modded_pieces: breakdown.modded_piece_entries,
  };
  if (cleanProfile.youtube_url) cardJson.youtube = cleanProfile.youtube_url;
  if (primaryNexusUrl) cardJson.nexusmods = primaryNexusUrl;

  const enrichedBuildJson = {
    ...buildJson,
    name: cleanName,
    author: authorList.join(", "),
    author_profile: cleanProfile,
    is_modded: cardJson.is_modded,
    piece_stats: cardJson.piece_stats,
    required_mods: cardJson.required_mods,
    modded_pieces: breakdown.modded_piece_entries,
  };

  const modListText = formatSubmissionModListText({
    name: cleanName,
    dataset: ds,
    profile: cleanProfile,
    authors: authorList,
    breakdown,
    requiredMods,
  });

  const zip = new AdmZip();
  const prefix = `${ds}/${slug}`;
  zip.addFile(`${prefix}/build.json`, Buffer.from(JSON.stringify(cardJson, null, 2) + "\n", "utf8"));
  zip.addFile(`${prefix}/${downloadFileName}`, Buffer.from(JSON.stringify(enrichedBuildJson, null, 2) + "\n", "utf8"));
  zip.addFile(`${prefix}/MOD_LIST.txt`, Buffer.from(modListText, "utf8"));
  for (const img of imageBuffers) {
    zip.addFile(`${prefix}/${img.name}`, img.buf);
  }

  const paths = ensureAppDataDirs(appDataRoot);
  const exportsDir = path.join(paths.root, "exports", "submissions");
  fs.mkdirSync(exportsDir, { recursive: true });
  const zipPath = outputPath
    ? path.resolve(outputPath)
    : path.join(exportsDir, `${ds}_${slug}.zip`);
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  zip.writeZip(zipPath);

  return {
    ok: true,
    dataset: ds,
    slug,
    zipPath,
    defaultFileName: `${ds}_${slug}.zip`,
    bytes: fs.statSync(zipPath).size,
    cardJson,
    modListText,
    submitUrl: RSDWBUILDS_SUBMIT_URL,
  };
}

async function fetchImageDataUrlSafe(url, fetchImpl = globalThis.fetch, timeoutMs = 8000) {
  if (!url || !/^https?:\/\//i.test(url)) return "";
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": "RSDWBaseBuilder/1.0 (+https://github.com/gh0sted5456-us/RSDWBaseBuilder)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    const ct = String(res.headers.get("content-type") || "").toLowerCase();
    const arr = new Uint8Array(await res.arrayBuffer());
    if (!arr.length || arr.length > 8 * 1024 * 1024) return "";
    const mime = ct.includes("png")
      ? "image/png"
      : ct.includes("webp")
        ? "image/webp"
        : ct.includes("svg")
          ? "image/svg+xml"
          : "image/jpeg";
    return `data:${mime};base64,${Buffer.from(arr).toString("base64")}`;
  } catch {
    return "";
  }
}

async function downloadRsdwBuildToLibrary(
  entry = {},
  { envPaths = {}, appDataRoot = "", fetchImpl = globalThis.fetch } = {}
) {
  const dataset = entry?.dataset === "builds" ? "builds" : "prefabs";
  const slug = String(entry?.slug || "").trim();
  const downloadUrl = String(entry?.downloadUrl || entry?.download_url || "").trim();
  const sourceId = String(entry?.id || (slug ? `rsdwbuilds:${dataset}:${slug}` : "")).trim();
  if (!slug && !downloadUrl) {
    throw new Error("Missing build slug or download URL.");
  }

  // Check if already downloaded into local library
  const existing = listPresets({ envPaths, appDataRoot }).find(
    (p) => !p.bundled && sourceId && p.source_id === sourceId
  );

  const loaded = await loadRsdwBuildBlueprint({
    dataset,
    slug,
    downloadUrl,
    appDataRoot,
    fetchImpl,
  });
  const buildJson = loaded?.buildJson;
  if (!buildJson || !Array.isArray(buildJson.pieces) || !buildJson.pieces.length) {
    throw new Error("Downloaded blueprint contains no building pieces.");
  }

  const coverUrl = String(entry?.cover_url || entry?.coverUrl || "").trim();
  const imageDataUrl = coverUrl ? await fetchImageDataUrlSafe(coverUrl, fetchImpl) : "";

  const tags = Array.isArray(entry?.tags) ? [...entry.tags] : [];
  if (!tags.some((t) => /^downloaded$/i.test(t))) tags.push("Downloaded");

  const preset = savePreset(
    {
      id: existing?.id || "",
      name: String(entry?.name || buildJson.name || slug || "Downloaded Prefab").trim(),
      description: String(entry?.description || `Downloaded from RSDWBuilds.com (${dataset})`).trim(),
      author: String(entry?.author || "RSDWBuilds Community").trim(),
      version: "1.0.0",
      tags,
      buildJson,
      imageDataUrl,
      requiredMods: Array.isArray(entry?.required_mods) ? entry.required_mods : buildJson.required_mods || [],
      downloaded: true,
      sourceOrigin: "rsdwbuilds",
      sourceId,
      sourceUrl: String(entry?.page_url || entry?.pageUrl || "").trim(),
    },
    { envPaths, appDataRoot }
  );

  return {
    ok: true,
    preset,
    alreadyDownloaded: Boolean(existing),
    pieceCount: buildJson.pieces.length,
  };
}

module.exports = {
  RSDWBUILDS_BASE,
  RSDWBUILDS_BUILDS_URL,
  RSDWBUILDS_PREFABS_URL,
  RSDWBUILDS_SUBMIT_URL,
  slugifyRsdw,
  listRsdwBuildsCatalog,
  loadRsdwBuildBlueprint,
  downloadRsdwBuildToLibrary,
  collectModdedPieceBreakdown,
  formatSubmissionModListText,
  packageRsdwBuildsSubmission,
};
