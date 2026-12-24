const fs = require("node:fs");
const path = require("node:path");
const { ensureAppDataDirs, loadConfig, readJsonSafe, writeJsonAtomic, slugifyId } = require("./appdata");

const NEXUS_GRAPHQL_URL = "https://api.nexusmods.com/v2/graphql";
const NEXUS_GAME_DOMAIN = "runescapedragonwilds";
const NEXUS_MOD_URL_BASE = `https://www.nexusmods.com/${NEXUS_GAME_DOMAIN}/mods`;
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

function getNexusCachePath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "nexus-cache.json");
}

function getNexusLinksPath(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  return path.join(paths.root, "nexus-links.json");
}

function readNexusCache(appDataRoot = "") {
  return readJsonSafe(getNexusCachePath(appDataRoot), { searches: {}, mods: {} }) || { searches: {}, mods: {} };
}

function writeNexusCache(cache, appDataRoot = "") {
  writeJsonAtomic(getNexusCachePath(appDataRoot), cache);
}

function getSavedKitNexusLinks(appDataRoot = "") {
  return readJsonSafe(getNexusLinksPath(appDataRoot), {}) || {};
}

function saveKitNexusLink(kitId, nexusMod, appDataRoot = "") {
  const key = String(kitId || "").trim().toLowerCase();
  if (!key) return null;
  const links = getSavedKitNexusLinks(appDataRoot);
  if (!nexusMod || (!nexusMod.modId && !nexusMod.url)) {
    delete links[key];
  } else {
    links[key] = normalizeNexusMod(nexusMod);
  }
  writeJsonAtomic(getNexusLinksPath(appDataRoot), links);
  return links[key] || null;
}

function parseNexusModId(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const urlMatch = raw.match(/nexusmods\.com\/[^/]+\/mods\/(\d+)/i);
  if (urlMatch) return Number(urlMatch[1]);
  return null;
}

function normalizeNexusMod(node) {
  if (!node) return null;
  const modId = Number(node.modId || node.nexus_mod_id || parseNexusModId(node.url || node.nexus_url) || 0) || null;
  const url =
    String(node.url || node.nexus_url || "").trim() ||
    (modId ? `${NEXUS_MOD_URL_BASE}/${modId}` : "");
  return {
    modId,
    name: String(node.name || node.nexus_name || "").trim(),
    author: String(node.author || node.nexus_author || "").trim(),
    version: String(node.version || node.nexus_version || "").trim(),
    summary: String(node.summary || node.nexus_summary || "").trim(),
    pictureUrl: String(node.pictureUrl || node.nexus_picture_url || "").trim(),
    endorsements: Number(node.endorsements || 0),
    downloads: Number(node.downloads || 0),
    updatedAt: String(node.updatedAt || ""),
    url,
  };
}

async function graphqlRequest(query, variables) {
  const res = await fetch(NEXUS_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "RSDWBaseBuilder/1.0 (+https://github.com/gh0sted5456-us/RSDWBaseBuilder)",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Nexus GraphQL HTTP ${res.status}`);
  }
  const json = await res.json();
  if (Array.isArray(json.errors) && json.errors.length) {
    throw new Error(json.errors[0].message || "Nexus GraphQL error");
  }
  return json.data || {};
}

async function searchNexusMods(queryText, { limit = 8, appDataRoot = "", force = false } = {}) {
  const q = String(queryText || "").trim();
  if (!q) return { query: "", items: [], fromCache: false };

  const directId = parseNexusModId(q);
  if (directId) {
    const mod = await getNexusModById(directId, { appDataRoot, force });
    return { query: q, items: mod ? [mod] : [], fromCache: false };
  }

  const cache = readNexusCache(appDataRoot);
  const cacheKey = `${q.toLowerCase()}::${limit}`;
  const cached = cache.searches?.[cacheKey];
  const cfg = loadConfig(appDataRoot);

  if (cached && (!force && Date.now() - Number(cached.ts || 0) < CACHE_TTL_MS)) {
    return { query: q, items: cached.items || [], fromCache: true };
  }
  if (cfg.offlineMode) {
    return {
      query: q,
      items: cached?.items || [],
      fromCache: true,
      offline: true,
    };
  }

  const gql = `query SearchRsdwMods($game: String!, $q: String!, $count: Int!) {
    mods(
      filter: {
        gameDomainName: { value: $game, op: EQUALS }
        name: { value: $q, op: WILDCARD }
      }
      count: $count
      sort: { endorsements: { direction: DESC } }
    ) {
      nodes {
        modId
        name
        summary
        author
        version
        pictureUrl
        endorsements
        downloads
        updatedAt
      }
    }
  }`;

  const data = await graphqlRequest(gql, {
    game: NEXUS_GAME_DOMAIN,
    q,
    count: Math.max(1, Math.min(20, Number(limit) || 8)),
  });
  const items = (data?.mods?.nodes || []).map(normalizeNexusMod).filter(Boolean);

  cache.searches = cache.searches || {};
  cache.mods = cache.mods || {};
  cache.searches[cacheKey] = { ts: Date.now(), items };
  for (const item of items) {
    if (item.modId) cache.mods[String(item.modId)] = { ts: Date.now(), mod: item };
  }
  writeNexusCache(cache, appDataRoot);
  return { query: q, items, fromCache: false };
}

async function getNexusModById(modIdOrUrl, { appDataRoot = "", force = false } = {}) {
  const modId = parseNexusModId(modIdOrUrl);
  if (!modId) return null;

  const cache = readNexusCache(appDataRoot);
  const cached = cache.mods?.[String(modId)];
  const cfg = loadConfig(appDataRoot);

  if (cached && (!force && Date.now() - Number(cached.ts || 0) < CACHE_TTL_MS)) {
    return cached.mod || null;
  }
  if (cfg.offlineMode) {
    return cached?.mod || normalizeNexusMod({ modId, name: `Nexus Mod #${modId}` });
  }

  const gql = `query GetRsdwMod($game: String!, $modId: String!) {
    mods(
      filter: {
        gameDomainName: { value: $game, op: EQUALS }
        modId: { value: $modId, op: EQUALS }
      }
      count: 1
    ) {
      nodes {
        modId
        name
        summary
        author
        version
        pictureUrl
        endorsements
        downloads
        updatedAt
      }
    }
  }`;

  const data = await graphqlRequest(gql, { game: NEXUS_GAME_DOMAIN, modId: String(modId) });
  const node = data?.mods?.nodes?.[0];
  if (!node) return null;
  const mod = normalizeNexusMod(node);
  cache.mods = cache.mods || {};
  cache.mods[String(modId)] = { ts: Date.now(), mod };
  writeNexusCache(cache, appDataRoot);
  return mod;
}

function buildKitSearchCandidates(kitMeta = {}) {
  const candidates = [];
  const add = (val) => {
    const cleaned = String(val || "").replace(/[•·|—–]/g, " ").replace(/\s+/g, " ").trim();
    if (cleaned.length >= 3 && !candidates.some((c) => c.toLowerCase() === cleaned.toLowerCase())) {
      candidates.push(cleaned);
    }
  };
  const name = String(kitMeta.kitName || kitMeta.kit_name || "").trim();
  const id = String(kitMeta.kitId || kitMeta.kit_id || "").trim();
  add(name);
  // Strip common suffixes like "Building Kit", "Kit", "Mod"
  add(name.replace(/\b(building\s*kit|kit|mod|pack|core|build)\b/gi, "").replace(/[-_]+/g, " ").trim());
  // Split dashed / bullet parts (e.g. "Wintumber - Gingerbread Kit" -> "Wintumber", "Gingerbread")
  for (const part of name.split(/[-•·|/:]/)) {
    const trimmed = part.replace(/\b(building\s*kit|kit|mod|pack)\b/gi, "").trim();
    if (trimmed.length >= 4) add(trimmed);
  }
  if (id && id.length >= 4) add(id);
  return candidates.slice(0, 4);
}

function readNexusIdFromDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return null;
  try {
    const hit = fs.readdirSync(dirPath, { withFileTypes: true }).find((e) => e.isFile() && e.name.toLowerCase() === "id.txt");
    if (!hit) return null;
    const raw = fs.readFileSync(path.join(dirPath, hit.name), "utf8").trim();
    return parseNexusModId(raw);
  } catch {
    return null;
  }
}

async function autoResolveKitNexus(kitMeta = {}, { appDataRoot = "", force = false } = {}) {
  const kitKey = String(kitMeta.kitId || kitMeta.kit_id || "").trim().toLowerCase();
  const paths = ensureAppDataDirs(appDataRoot);

  // 1. Check explicit nexusModId or ID.txt in the kit's AppData or game mod directory first
  const explicitId =
    parseNexusModId(kitMeta.nexusModId || kitMeta.nexus_mod_id || kitMeta.nexusUrl || "") ||
    (kitKey ? readNexusIdFromDir(path.join(paths.modsDir, slugifyId(kitKey))) : null) ||
    readNexusIdFromDir(kitMeta.parentModDir || kitMeta.parent_mod_dir || kitMeta.modDir || "");

  if (explicitId) {
    try {
      const mod = await getNexusModById(explicitId, { appDataRoot, force });
      if (mod) {
        if (kitKey) saveKitNexusLink(kitKey, mod, appDataRoot);
        return { matched: mod, source: "id_txt" };
      }
    } catch {}
  }

  const savedLinks = getSavedKitNexusLinks(appDataRoot);
  if (!force && kitKey && savedLinks[kitKey]) {
    return { matched: savedLinks[kitKey], source: "saved" };
  }
  if (force && kitKey && savedLinks[kitKey]?.modId) {
    try {
      const refreshed = await getNexusModById(savedLinks[kitKey].modId, { appDataRoot, force: true });
      if (refreshed) {
        saveKitNexusLink(kitKey, refreshed, appDataRoot);
        return { matched: refreshed, source: "live_refresh" };
      }
    } catch {}
  }

  const candidates = buildKitSearchCandidates(kitMeta);
  for (const term of candidates) {
    try {
      const res = await searchNexusMods(term, { limit: 5, appDataRoot, force });
      if (res.items.length) {
        // Prefer match whose author matches or whose name contains the search term
        const authorHint = String(kitMeta.author || "").toLowerCase();
        const best =
          res.items.find((it) => authorHint && it.author.toLowerCase().includes(authorHint.slice(0, 3))) ||
          res.items[0];
        if (kitKey && best) saveKitNexusLink(kitKey, best, appDataRoot);
        return { matched: best, source: res.fromCache ? "cache" : "live", queryUsed: term };
      }
    } catch {
      // Try next candidate
    }
  }
  return { matched: null, source: "none" };
}

const NEXUS_CATEGORY_URL_BASE = `https://www.nexusmods.com/games/${NEXUS_GAME_DOMAIN}/mods`;

async function listNexusCategoryMods(
  categoryName = "Buildings",
  { sort = "endorsements", limit = 40, appDataRoot = "", force = false } = {}
) {
  const cat = String(categoryName || "Buildings").trim() || "Buildings";
  const sortKey = ["endorsements", "downloads", "updatedAt"].includes(sort) ? sort : "endorsements";
  const count = Math.max(1, Math.min(50, Number(limit) || 40));
  const categoryUrl = `${NEXUS_CATEGORY_URL_BASE}?categoryName=${encodeURIComponent(cat)}`;

  const cache = readNexusCache(appDataRoot);
  const cacheKey = `${cat.toLowerCase()}::${sortKey}::${count}`;
  const cached = cache.categories?.[cacheKey];
  const cfg = loadConfig(appDataRoot);

  if (cached && !force && Date.now() - Number(cached.ts || 0) < CACHE_TTL_MS) {
    return {
      category: cat,
      categoryUrl,
      sort: sortKey,
      totalCount: Number(cached.totalCount || cached.items?.length || 0),
      items: cached.items || [],
      fromCache: true,
      offline: Boolean(cfg.offlineMode),
    };
  }
  if (cfg.offlineMode) {
    return {
      category: cat,
      categoryUrl,
      sort: sortKey,
      totalCount: Number(cached?.totalCount || cached?.items?.length || 0),
      items: cached?.items || [],
      fromCache: true,
      offline: true,
    };
  }

  const sortBlock =
    sortKey === "downloads"
      ? "{ downloads: { direction: DESC } }"
      : sortKey === "updatedAt"
        ? "{ updatedAt: { direction: DESC } }"
        : "{ endorsements: { direction: DESC } }";

  const gql = `query ListRsdwCategoryMods($game: String!, $category: String!, $count: Int!) {
    mods(
      filter: {
        gameDomainName: { value: $game, op: EQUALS }
        categoryName: { value: $category, op: EQUALS }
      }
      count: $count
      sort: ${sortBlock}
    ) {
      totalCount
      nodes {
        modId
        name
        summary
        author
        version
        pictureUrl
        endorsements
        downloads
        updatedAt
      }
    }
  }`;

  const data = await graphqlRequest(gql, {
    game: NEXUS_GAME_DOMAIN,
    category: cat,
    count,
  });
  const totalCount = Number(data?.mods?.totalCount || 0);
  const items = (data?.mods?.nodes || []).map(normalizeNexusMod).filter(Boolean);

  cache.categories = cache.categories || {};
  cache.mods = cache.mods || {};
  cache.categories[cacheKey] = { ts: Date.now(), totalCount, items };
  for (const item of items) {
    if (item.modId) cache.mods[String(item.modId)] = { ts: Date.now(), mod: item };
  }
  writeNexusCache(cache, appDataRoot);
  return {
    category: cat,
    categoryUrl,
    sort: sortKey,
    totalCount: totalCount || items.length,
    items,
    fromCache: false,
    offline: false,
  };
}

module.exports = {
  NEXUS_GAME_DOMAIN,
  NEXUS_MOD_URL_BASE,
  NEXUS_CATEGORY_URL_BASE,
  parseNexusModId,
  normalizeNexusMod,
  readNexusIdFromDir,
  getSavedKitNexusLinks,
  saveKitNexusLink,
  searchNexusMods,
  getNexusModById,
  autoResolveKitNexus,
  listNexusCategoryMods,
};
