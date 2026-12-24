const fs = require("node:fs");
const path = require("node:path");
const { ensureAppDataDirs, loadConfig, readJsonSafe, writeJsonAtomic } = require("./appdata");

const CURSEFORGE_API_BASE = "https://api.curseforge.com/v1";
const CURSEFORGE_GAME_SLUG = "runescape-dragonwilds";
const CURSEFORGE_MOD_URL_BASE = `https://www.curseforge.com/${CURSEFORGE_GAME_SLUG}/mods`;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

function getCurseForgeCachePath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "curseforge-cache.json");
}

function getCurseForgeLinksPath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "curseforge-links.json");
}

function readCurseForgeCache(appDataRoot = "") {
  return readJsonSafe(getCurseForgeCachePath(appDataRoot), { searches: {}, mods: {} }) || { searches: {}, mods: {} };
}

function writeCurseForgeCache(cache, appDataRoot = "") {
  writeJsonAtomic(getCurseForgeCachePath(appDataRoot), cache);
}

function getSavedKitCurseForgeLinks(appDataRoot = "") {
  return readJsonSafe(getCurseForgeLinksPath(appDataRoot), {}) || {};
}

function parseCurseForgeInput(input) {
  const raw = String(input || "").trim();
  if (!raw) return { projectId: null, slug: "", url: "" };

  // Pure numeric Project ID (e.g. "1234567")
  if (/^\d{4,12}$/.test(raw)) {
    const projectId = Number(raw);
    return {
      projectId,
      slug: "",
      url: `https://www.curseforge.com/projects/${projectId}`,
    };
  }

  // Full CurseForge URL
  const slugUrl = raw.match(/curseforge\.com\/([^/?#]+)\/mods\/([a-z0-9._-]+)/i);
  if (slugUrl) {
    const gameSlug = slugUrl[1];
    const slug = slugUrl[2].toLowerCase();
    return {
      projectId: null,
      slug,
      url: `https://www.curseforge.com/${gameSlug}/mods/${slug}`,
    };
  }

  const projUrl = raw.match(/curseforge\.com\/projects\/(\d+)/i);
  if (projUrl) {
    const projectId = Number(projUrl[1]);
    return {
      projectId,
      slug: "",
      url: `https://www.curseforge.com/projects/${projectId}`,
    };
  }

  // Bare CurseForge slug (e.g. "wintumber-gingerbread-kit")
  if (/^[a-z0-9][a-z0-9-]{1,80}$/i.test(raw)) {
    const slug = raw.toLowerCase();
    return {
      projectId: null,
      slug,
      url: `${CURSEFORGE_MOD_URL_BASE}/${slug}`,
    };
  }

  return { projectId: null, slug: "", url: /^https?:\/\//i.test(raw) ? raw : "" };
}

function normalizeCurseForgeMod(node) {
  if (!node) return null;
  const parsed = parseCurseForgeInput(node.url || node.curseforge_url || node.slug || node.curseforge_slug || node.projectId || node.curseforge_project_id || "");
  const projectId = Number(node.projectId || node.id || node.curseforge_project_id || parsed.projectId || 0) || null;
  const slug = String(node.slug || node.curseforge_slug || parsed.slug || "").trim().toLowerCase();
  const url =
    String(node.url || node.curseforge_url || node.links?.websiteUrl || "").trim() ||
    (slug ? `${CURSEFORGE_MOD_URL_BASE}/${slug}` : projectId ? `https://www.curseforge.com/projects/${projectId}` : parsed.url || "");
  if (!projectId && !slug && !url) return null;

  const authors = Array.isArray(node.authors)
    ? node.authors.map((a) => a?.name || a).filter(Boolean).join(", ")
    : "";
  const categories = Array.isArray(node.categories)
    ? node.categories.map((c) => (typeof c === "string" ? c : c?.name || "")).filter(Boolean)
    : typeof node.categories === "string"
    ? node.categories.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  return {
    projectId,
    slug,
    name: String(node.name || node.curseforge_name || "").trim(),
    author: String(node.author || node.curseforge_author || authors || "").trim(),
    version: String(node.version || node.curseforge_version || "").trim(),
    summary: String(node.summary || node.curseforge_summary || "").trim(),
    pictureUrl: String(node.pictureUrl || node.curseforge_picture_url || node.logo?.thumbnailUrl || node.logo?.url || "").trim(),
    downloads: Number(node.downloads || node.downloadCount || 0),
    releaseType: String(node.releaseType || "release").trim().toLowerCase(),
    categories,
    updatedAt: String(node.updatedAt || node.dateModified || ""),
    url,
  };
}

function saveKitCurseForgeLink(kitId, cfMod, appDataRoot = "") {
  const key = String(kitId || "").trim().toLowerCase();
  if (!key) return null;
  const links = getSavedKitCurseForgeLinks(appDataRoot);
  const normalized = normalizeCurseForgeMod(cfMod);
  if (!normalized) {
    delete links[key];
  } else {
    links[key] = normalized;
  }
  writeJsonAtomic(getCurseForgeLinksPath(appDataRoot), links);
  return links[key] || null;
}

function readCurseForgeMetaFromDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return null;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const jsonHit = entries.find((e) => e.isFile() && e.name.toLowerCase() === "curseforge.json");
    if (jsonHit) {
      const parsed = readJsonSafe(path.join(dirPath, jsonHit.name), null);
      const norm = normalizeCurseForgeMod(parsed);
      if (norm) return norm;
    }
    const idHit = entries.find((e) => e.isFile() && ["cf_id.txt", "curseforge_id.txt"].includes(e.name.toLowerCase()));
    if (idHit) {
      const raw = fs.readFileSync(path.join(dirPath, idHit.name), "utf8").trim();
      const parsed = parseCurseForgeInput(raw);
      return normalizeCurseForgeMod(parsed);
    }
  } catch {}
  return null;
}

async function cfApiFetch(apiPath, apiKey) {
  const res = await fetch(`${CURSEFORGE_API_BASE}${apiPath}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "x-api-key": apiKey,
      "User-Agent": "RSDWBaseBuilder/1.0 (+https://github.com/gh0sted5456-us/RSDWBaseBuilder)",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`CurseForge API HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchOpenGraphFallback(url) {
  if (!url || !/^https:\/\/www\.curseforge\.com\//i.test(url)) return null;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "RSDWBaseBuilder/1.0 (+https://github.com/gh0sted5456-us/RSDWBaseBuilder)",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const meta = (prop) => {
      const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i");
      const m = html.match(re);
      return m ? m[1].trim() : "";
    };
    const title = meta("og:title").replace(/\s*-\s*CurseForge.*$/i, "").trim();
    const summary = meta("og:description") || meta("description");
    const pictureUrl = meta("og:image");
    const idMatch = html.match(/"projectId"\s*:\s*(\d+)/i) || html.match(/project-id["']?\s*[:=]\s*["']?(\d+)/i);
    return {
      projectId: idMatch ? Number(idMatch[1]) : null,
      name: title,
      summary,
      pictureUrl,
      url,
    };
  } catch {
    return null;
  }
}

async function getCurseForgeMod(idOrUrlOrSlug, { appDataRoot = "", force = false } = {}) {
  const parsed = parseCurseForgeInput(idOrUrlOrSlug);
  if (!parsed.projectId && !parsed.slug && !parsed.url) return null;

  const cache = readCurseForgeCache(appDataRoot);
  const cacheKey = String(parsed.projectId || parsed.slug || parsed.url).toLowerCase();
  const cached = cache.mods?.[cacheKey];
  const cfg = loadConfig(appDataRoot);

  if (cached && !force && Date.now() - Number(cached.ts || 0) < CACHE_TTL_MS) {
    return cached.mod || null;
  }

  const baseMod = normalizeCurseForgeMod({
    projectId: parsed.projectId,
    slug: parsed.slug,
    url: parsed.url,
    name: parsed.slug
      ? parsed.slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : parsed.projectId
      ? `CurseForge Mod #${parsed.projectId}`
      : "",
  });

  if (cfg.offlineMode) {
    return cached?.mod || baseMod;
  }

  const apiKey = String(cfg.curseforgeApiKey || process.env.CURSEFORGE_API_KEY || "").trim();
  if (apiKey && parsed.projectId) {
    try {
      const data = await cfApiFetch(`/mods/${parsed.projectId}`, apiKey);
      const norm = normalizeCurseForgeMod(data?.data);
      if (norm) {
        cache.mods = cache.mods || {};
        cache.mods[cacheKey] = { ts: Date.now(), mod: norm };
        writeCurseForgeCache(cache, appDataRoot);
        return norm;
      }
    } catch {}
  }

  // Lightweight public page OpenGraph fallback (never fails linking even if CF blocks headless scraping)
  const og = await fetchOpenGraphFallback(baseMod?.url || parsed.url);
  const merged = normalizeCurseForgeMod({ ...baseMod, ...(og || {}) });
  if (merged) {
    cache.mods = cache.mods || {};
    cache.mods[cacheKey] = { ts: Date.now(), mod: merged };
    writeCurseForgeCache(cache, appDataRoot);
  }
  return merged;
}

async function searchCurseForgeMods(queryText, { limit = 8, appDataRoot = "", force = false } = {}) {
  const q = String(queryText || "").trim();
  if (!q) return { query: "", items: [], fromCache: false };

  // Direct URL or numeric Project ID works without an API key!
  const direct = parseCurseForgeInput(q);
  if (direct.projectId || /curseforge\.com\//i.test(q)) {
    const mod = await getCurseForgeMod(q, { appDataRoot, force });
    return { query: q, items: mod ? [mod] : [], fromCache: false };
  }

  const cfg = loadConfig(appDataRoot);
  const apiKey = String(cfg.curseforgeApiKey || process.env.CURSEFORGE_API_KEY || "").trim();
  if (cfg.offlineMode) {
    return { query: q, items: [], fromCache: true, offline: true };
  }
  if (!apiKey) {
    return {
      query: q,
      items: [],
      requiresApiKey: true,
      note: "Add an optional CurseForge API key in Settings to search by keyword, or paste any CurseForge URL, slug, or Project ID directly.",
    };
  }

  const cache = readCurseForgeCache(appDataRoot);
  const cacheKey = `${q.toLowerCase()}::${limit}`;
  const cached = cache.searches?.[cacheKey];
  if (cached && !force && Date.now() - Number(cached.ts || 0) < CACHE_TTL_MS) {
    return { query: q, items: cached.items || [], fromCache: true };
  }

  const qs = new URLSearchParams({
    searchFilter: q,
    pageSize: String(Math.max(1, Math.min(20, Number(limit) || 8))),
    sortField: "2",
    sortOrder: "desc",
  });
  const data = await cfApiFetch(`/mods/search?${qs.toString()}`, apiKey);
  const items = (data?.data || []).map(normalizeCurseForgeMod).filter(Boolean);
  cache.searches = cache.searches || {};
  cache.searches[cacheKey] = { ts: Date.now(), items };
  writeCurseForgeCache(cache, appDataRoot);
  return { query: q, items, fromCache: false };
}

module.exports = {
  CURSEFORGE_GAME_SLUG,
  CURSEFORGE_MOD_URL_BASE,
  parseCurseForgeInput,
  normalizeCurseForgeMod,
  readCurseForgeMetaFromDir,
  getSavedKitCurseForgeLinks,
  saveKitCurseForgeLink,
  getCurseForgeMod,
  searchCurseForgeMods,
};
