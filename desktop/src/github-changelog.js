const fs = require("node:fs");
const path = require("node:path");
const { ensureAppDataDirs, loadConfig, readJsonSafe, writeJsonAtomic } = require("./appdata");

const DEFAULT_REPO = "gh0sted5456-us/RSDWBaseBuilder";
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

function getCachePath(appDataRoot = "") {
  const dirs = ensureAppDataDirs(appDataRoot);
  return path.join(dirs.root, "changelog-cache.json");
}

function summarizeBody(body = "", maxLines = 12) {
  const cleaned = String(body || "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!cleaned) return [];
  return cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, maxLines);
}

function normalizeReleases(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((r) => r && !r.draft)
    .map((r) => ({
      id: r.id,
      tag: r.tag_name || r.name || "Release",
      title: r.name || r.tag_name || "Release",
      publishedAt: r.published_at || r.created_at || "",
      prerelease: Boolean(r.prerelease),
      url: r.html_url || `https://github.com/${DEFAULT_REPO}/releases`,
      notes: summarizeBody(r.body, 14),
    }));
}

function normalizeCommits(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((c) => c && c.sha)
    .map((c) => {
      const fullMessage = String(c.commit?.message || "").replace(/\r\n/g, "\n").trim();
      const [subject = "", ...restLines] = fullMessage.split("\n");
      const details = restLines.map((l) => l.trim()).filter(Boolean).slice(0, 4);
      return {
        sha: String(c.sha),
        shortSha: String(c.sha).slice(0, 7),
        subject: subject.trim() || "(no commit message)",
        details,
        author: c.commit?.author?.name || c.author?.login || "Unknown",
        avatarUrl: c.author?.avatar_url || "",
        date: c.commit?.author?.date || c.commit?.committer?.date || "",
        url: c.html_url || `https://github.com/${DEFAULT_REPO}/commit/${c.sha}`,
      };
    });
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ctrl.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "RSDW-Base-Builder-Desktop/1.0",
      },
    });
    if (!res.ok) {
      const err = new Error(`GitHub API ${res.status} ${res.statusText}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getForkChangelog({
  repo = DEFAULT_REPO,
  force = false,
  appDataRoot = "",
  offlineMode = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const cfg = loadConfig(appDataRoot);
  const isOffline = offlineMode !== null ? Boolean(offlineMode) : Boolean(cfg.offlineMode);
  const cachePath = getCachePath(appDataRoot);
  const cached = readJsonSafe(cachePath, null);
  const now = Date.now();
  const cacheFresh = Boolean(
    cached &&
      cached.repo === repo &&
      typeof cached.fetchedAtMs === "number" &&
      now - cached.fetchedAtMs < CACHE_TTL_MS
  );

  if (!force && cacheFresh) {
    return {
      ...cached,
      source: "cache",
      offline: isOffline,
      error: "",
    };
  }

  if (isOffline) {
    if (cached && cached.repo === repo) {
      return {
        ...cached,
        source: "offline-cache",
        offline: true,
        error: "",
      };
    }
    return {
      repo,
      repoUrl: `https://github.com/${repo}`,
      fetchedAt: "",
      fetchedAtMs: 0,
      releases: [],
      commits: [],
      source: "offline-empty",
      offline: true,
      error: "Strict Offline Mode is enabled and no cached GitHub changelog has been saved yet.",
    };
  }

  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch API unavailable for GitHub changelog lookup.");
  }

  try {
    const [releasesRaw, commitsRaw] = await Promise.all([
      fetchJsonWithTimeout(`https://api.github.com/repos/${repo}/releases?per_page=10`, fetchImpl).catch(() => []),
      fetchJsonWithTimeout(`https://api.github.com/repos/${repo}/commits?per_page=15`, fetchImpl),
    ]);

    const payload = {
      repo,
      repoUrl: `https://github.com/${repo}`,
      fetchedAt: new Date(now).toISOString(),
      fetchedAtMs: now,
      releases: normalizeReleases(releasesRaw),
      commits: normalizeCommits(commitsRaw),
    };
    writeJsonAtomic(cachePath, payload);
    return {
      ...payload,
      source: "live",
      offline: false,
      error: "",
    };
  } catch (err) {
    if (cached && cached.repo === repo) {
      return {
        ...cached,
        source: "stale-cache",
        offline: false,
        error: `Showing cached changelog (GitHub unreachable: ${err.message})`,
      };
    }
    return {
      repo,
      repoUrl: `https://github.com/${repo}`,
      fetchedAt: "",
      fetchedAtMs: 0,
      releases: [],
      commits: [],
      source: "error",
      offline: false,
      error: err?.message || "Could not load GitHub changelog.",
    };
  }
}

module.exports = {
  DEFAULT_REPO,
  getForkChangelog,
  normalizeReleases,
  normalizeCommits,
};
