const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { ensureAppDataDirs, loadConfig, readJsonSafe } = require("./appdata");
const { loadMergedModCatalog, safeJoinInside } = require("./mod-diff");
const { loadDropInZipKits, readDropInZipAsset } = require("./zip-kits");
const {
  buildWorldDatasetPayload,
  buildSectionPayload,
  generateTileGlbBuffer,
  ensureZone3dExtracted,
} = require("./world-map");
const { handleCompanionApiRequest } = require("./companion-api");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".fbx": "application/octet-stream",
  ".obj": "text/plain; charset=utf-8",
  ".mtl": "text/plain; charset=utf-8",
  ".hdr": "application/octet-stream",
  ".webmanifest": "application/manifest+json",
};

function sendJson(res, statusCode, payload) {
  const buf = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

function streamFile(req, res, filePath, { immutable = false, maxAgeSeconds = 0 } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const cacheControl = immutable
    ? "public, max-age=31536000, immutable"
    : maxAgeSeconds > 0
      ? `public, max-age=${maxAgeSeconds}, must-revalidate`
      : "public, max-age=0, must-revalidate";
  fs.promises.stat(filePath).then((stat) => {
    const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    if (req?.headers?.["if-none-match"] === etag) {
      res.writeHead(304, {
        ETag: etag,
        "Cache-Control": cacheControl,
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      ETag: etag,
      "Cache-Control": cacheControl,
    });
    fs.createReadStream(filePath, { highWaterMark: 256 * 1024 }).pipe(res);
  }).catch(() => {
    if (!res.headersSent) {
      res.writeHead(404);
      res.end("Not found");
    }
  });
}

function readBodyJson(req, limitBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function createOfflineServer({
  websiteDir,
  appDataRoot = "",
  siblingRepoRoot = "",
  bundledPresetsDir = "",
  envPaths = {},
  extraZipScanDirs = [],
  includeGameZipScan = true,
  onBridgeRpc = null,
  onCompanionSyncPaks = null,
  onCompanionLibraryChanged = null,
  onCoopRemoteAsset = null,
  appVersion = "1.0.0",
  bridgeUrl = undefined,
}) {
  let boundBaseUrl = "";
  const getLivePaths = () => ensureAppDataDirs(appDataRoot);
  const initialPaths = getLivePaths();
  const catalogIndexMeta = readJsonSafe(path.join(websiteDir, "basebuilder-index.json"), { version: "1.1.0.1" });
  const catalogVersion = String(catalogIndexMeta?.version || "1.1.0.1");
  const dataConfig = readJsonSafe(path.join(websiteDir, "data.config.json"), {
    modelRepoOwner: "RSDWArchive",
    modelRepoName: "RSDWModel",
    modelRepoBranch: "main",
    archiveRepoOwner: "RSDWArchive",
    archiveRepoName: "RSDWArchive",
    archiveRepoBranch: "main",
  });
  const inflightDownloads = new Map();
  let cachedCatalog = { sig: "", bodyBuf: null, gzipBuf: null, etag: "" };
  let cachedWorldMap = null;

  async function fetchAndCache(remoteUrl, cacheFilePath) {
    if (inflightDownloads.has(cacheFilePath)) {
      return inflightDownloads.get(cacheFilePath);
    }
    const task = (async () => {
      const response = await fetch(remoteUrl);
      if (!response.ok) {
        const err = new Error(`Upstream returned ${response.status}`);
        err.statusCode = response.status;
        throw err;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true });
      const tmp = `${cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, cacheFilePath);
      return cacheFilePath;
    })();
    inflightDownloads.set(cacheFilePath, task);
    try {
      return await task;
    } finally {
      inflightDownloads.delete(cacheFilePath);
    }
  }

  async function serveCachedUpstream(req, res, { cacheRoot, siblingBase, remoteBase, relPath }) {
    const cleanRel = relPath.replace(/^\/+/, "");
    let cacheFile;
    try {
      cacheFile = safeJoinInside(cacheRoot, cleanRel);
    } catch {
      res.writeHead(400);
      res.end("Invalid path");
      return;
    }

    // 1. Check AppData offline cache first (instant local SSD hit)
    if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).isFile()) {
      streamFile(req, res, cacheFile, { immutable: true });
      return;
    }

    // 2. Check sibling local RSDWModel / RSDWArchive repo if present
    if (siblingBase && fs.existsSync(siblingBase)) {
      try {
        const siblingFile = safeJoinInside(siblingBase, cleanRel);
        if (fs.existsSync(siblingFile) && fs.statSync(siblingFile).isFile()) {
          streamFile(req, res, siblingFile, { immutable: true });
          return;
        }
      } catch {}
    }

    // 3. Respect strict Offline Mode
    const cfg = loadConfig(appDataRoot);
    if (cfg.offlineMode) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not cached locally (Offline Mode enabled)");
      return;
    }

    // 4. Read-through fetch from GitHub raw -> save permanently into AppData cache
    const encodedRel = cleanRel.split("/").map(encodeURIComponent).join("/");
    const remoteUrl = `${remoteBase}/${encodedRel}`;
    try {
      await fetchAndCache(remoteUrl, cacheFile);
      streamFile(req, res, cacheFile, { immutable: true });
    } catch (err) {
      res.writeHead(err.statusCode || 502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Offline cache miss and upstream fetch failed: ${err.message}`);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const paths = getLivePaths();
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = decodeURIComponent(reqUrl.pathname);

      // API: Merged Mod Kits catalog (extracted AppData kits + direct-mounted drop-in .rsdwbuilder.zip kits)
      if (pathname === "/api/mods/catalog") {
        let regStamp = "0";
        try {
          const rs = fs.statSync(paths.modsRegistryFile);
          regStamp = `${rs.size}:${rs.mtimeMs}`;
        } catch {}
        let mainRegStamp = "0";
        if (paths.isSandbox && paths.inheritMainKits) {
          try {
            const mrs = fs.statSync(paths.mainModsRegistryFile);
            mainRegStamp = `${mrs.size}:${mrs.mtimeMs}`;
          } catch {}
        }
        let cfgStamp = "0";
        try {
          const cs = fs.statSync(paths.configFile);
          cfgStamp = `${cs.size}:${cs.mtimeMs}`;
        } catch {}
        let dropStamp = "0";
        try {
          const ds = fs.statSync(path.join(paths.modsDir, "dropin-state.json"));
          dropStamp = `${ds.size}:${ds.mtimeMs}`;
        } catch {}
        const catSig = `${paths.profileId}|${paths.inheritMainKits ? "1" : "0"}|${regStamp}|${mainRegStamp}|${cfgStamp}|${dropStamp}`;
        if (!cachedCatalog.bodyBuf || cachedCatalog.sig !== catSig) {
          const extracted = loadMergedModCatalog(appDataRoot);
          const existingIds = new Set((extracted.kits || []).map((k) => k.kit_id));
          const dropIn = loadDropInZipKits({
            appDataRoot,
            extraScanDirs: extraZipScanDirs,
            includeGameInstall: includeGameZipScan,
            existingKitIds: existingIds,
          });
          const bodyBuf = Buffer.from(
            JSON.stringify({
              kits: [...extracted.kits, ...dropIn.kits].sort((a, b) => a.kit_name.localeCompare(b.kit_name)),
              targets: [...extracted.targets, ...dropIn.targets],
              snaps: { ...extracted.snaps, ...dropIn.snaps },
            }),
            "utf8"
          );
          const gzipBuf = bodyBuf.length >= 2048 ? zlib.gzipSync(bodyBuf, { level: 6 }) : null;
          const hash = crypto.createHash("sha1").update(bodyBuf).digest("hex").slice(0, 16);
          cachedCatalog = {
            sig: catSig,
            bodyBuf,
            gzipBuf,
            etag: `W/"cat-${bodyBuf.length.toString(16)}-${hash}"`,
          };
        }
        if (req.headers["if-none-match"] === cachedCatalog.etag) {
          res.writeHead(304, {
            ETag: cachedCatalog.etag,
            "Cache-Control": "no-cache",
            Vary: "Accept-Encoding",
          });
          res.end();
          return;
        }
        const acceptsGzip = cachedCatalog.gzipBuf && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
        const outBuf = acceptsGzip ? cachedCatalog.gzipBuf : cachedCatalog.bodyBuf;
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": outBuf.length,
          ...(acceptsGzip ? { "Content-Encoding": "gzip" } : {}),
          ETag: cachedCatalog.etag,
          "Cache-Control": "no-cache",
          Vary: "Accept-Encoding",
        });
        res.end(outBuf);
        return;
      }

      // API: Offline World Map (Ashenfall + Dowdun Underground + auto-discovered Modded Regions)
      if (pathname.startsWith("/api/world-map/")) {
        const sub = pathname.slice("/api/world-map/".length);
        if (sub === "WorldIndex.json" || sub === "WorldShared.json") {
          const regMtime = (() => {
            try { return fs.statSync(paths.modsRegistryFile).mtimeMs; } catch { return 0; }
          })();
          const wmSig = `${catalogVersion}:${regMtime}`;
          if (!cachedWorldMap || cachedWorldMap.sig !== wmSig) {
            const ds = buildWorldDatasetPayload({ catalogVersion, appDataRoot });
            const idxBuf = Buffer.from(JSON.stringify(ds.index), "utf8");
            const shBuf = Buffer.from(JSON.stringify(ds.shared), "utf8");
            cachedWorldMap = {
              sig: wmSig,
              index: {
                buf: idxBuf,
                gz: idxBuf.length >= 2048 ? zlib.gzipSync(idxBuf, { level: 6 }) : null,
                etag: `W/"wmi-${idxBuf.length.toString(16)}-${Math.trunc(regMtime).toString(16)}"`,
              },
              shared: {
                buf: shBuf,
                gz: shBuf.length >= 2048 ? zlib.gzipSync(shBuf, { level: 6 }) : null,
                etag: `W/"wms-${shBuf.length.toString(16)}-${Math.trunc(regMtime).toString(16)}"`,
              },
            };
          }
          const entry = sub === "WorldIndex.json" ? cachedWorldMap.index : cachedWorldMap.shared;
          if (req.headers["if-none-match"] === entry.etag) {
            res.writeHead(304, { ETag: entry.etag, "Cache-Control": "no-cache", Vary: "Accept-Encoding" });
            res.end();
            return;
          }
          const useGz = entry.gz && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
          const out = useGz ? entry.gz : entry.buf;
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": out.length,
            ...(useGz ? { "Content-Encoding": "gzip" } : {}),
            ETag: entry.etag,
            "Cache-Control": "no-cache",
            Vary: "Accept-Encoding",
          });
          res.end(out);
          return;
        }
        if (sub === "spanning.json") {
          sendJson(res, 200, []);
          return;
        }
        if (sub === "regions") {
          const { index, moddedRegions } = buildWorldDatasetPayload({ catalogVersion, appDataRoot });
          sendJson(res, 200, {
            ok: true,
            version: catalogVersion,
            realms: index.realms,
            sectionCount: index.sections.length,
            moddedRegions: moddedRegions.map((m) => ({
              id: m.id,
              title: m.title,
              biome: m.biome,
              modId: m.modId,
              modAuthor: m.modAuthor,
              gateAddress: m.gateAddress,
              hasMapImage: Boolean(m.imagePath),
              landing: m.landing,
              boundsMin: m.boundsMin,
              boundsMax: m.boundsMax,
            })),
          });
          return;
        }
        if (sub.startsWith("sections/") && sub.endsWith(".json")) {
          const secId = sub.slice("sections/".length, -".json".length);
          const payload = buildSectionPayload(secId, { catalogVersion, appDataRoot });
          if (!payload) {
            sendJson(res, 404, { error: `Unknown world section: ${secId}` });
            return;
          }
          sendJson(res, 200, payload);
          return;
        }
        if (sub.startsWith("zone/")) {
          const zoneId = decodeURIComponent(sub.slice("zone/".length));
          const cx = reqUrl.searchParams.has("cx") ? Number(reqUrl.searchParams.get("cx")) : null;
          const cy = reqUrl.searchParams.has("cy") ? Number(reqUrl.searchParams.get("cy")) : null;
          const cz = reqUrl.searchParams.has("cz") ? Number(reqUrl.searchParams.get("cz")) : null;
          const radius = reqUrl.searchParams.has("radius") ? Number(reqUrl.searchParams.get("radius")) : 0;
          const wholeRegion = reqUrl.searchParams.get("whole") === "1";
          const force = reqUrl.searchParams.get("force") === "1";
          try {
            const payload = await ensureZone3dExtracted({
              zoneId,
              centerCm: cx !== null && cy !== null ? [cx, cy, cz ?? -2500] : null,
              radiusCm: radius || undefined,
              wholeRegion,
              appDataRoot,
              envPaths,
              force,
            });
            sendJson(res, 200, payload);
          } catch (err) {
            sendJson(res, 500, { error: err?.message || String(err) });
          }
          return;
        }
        if (sub === "landmass.jpg") {
          const imgPath = path.join(paths.root, "world-map", "ashenfall_landmass.jpg");
          if (!fs.existsSync(imgPath)) {
            res.writeHead(404);
            res.end("Landmass map not found");
            return;
          }
          streamFile(req, res, imgPath, { immutable: true });
          return;
        }
        if (sub.startsWith("zones/")) {
          const rel = decodeURIComponent(sub.slice("zones/".length)).replace(/^\/+/, "");
          const zonesRoot = path.join(paths.root, "world-map", "zones");
          const full = safeJoinInside(zonesRoot, rel);
          if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
            res.writeHead(404);
            res.end("Zone file not found");
            return;
          }
          const isZoneGlb = full.toLowerCase().endsWith(".glb");
          streamFile(req, res, full, { immutable: false, maxAgeSeconds: isZoneGlb ? 3600 : 0 });
          return;
        }
        if (sub.startsWith("zone-meshes/")) {
          const rel = decodeURIComponent(sub.slice("zone-meshes/".length)).replace(/^\/+/, "");
          const meshRoot = path.join(paths.root, "world-map", "zone-meshes");
          const full = safeJoinInside(meshRoot, rel);
          if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
            res.writeHead(404);
            res.end("Zone mesh not found");
            return;
          }
          streamFile(req, res, full, { immutable: true });
          return;
        }
        if (sub.startsWith("tiles/") && sub.endsWith(".glb")) {
          const tileId = sub.slice("tiles/".length, -".glb".length);
          const glb = await generateTileGlbBuffer(tileId, { appDataRoot, envPaths });
          if (!glb) {
            res.writeHead(404);
            res.end(`Unknown world map tile: ${tileId}`);
            return;
          }
          const etag = `W/"${tileId}-${glb.length.toString(16)}"`;
          if (req.headers["if-none-match"] === etag) {
            res.writeHead(304, { ETag: etag, "Cache-Control": "public, max-age=300" });
            res.end();
            return;
          }
          res.writeHead(200, {
            "Content-Type": "model/gltf-binary",
            "Content-Length": glb.length,
            ETag: etag,
            "Cache-Control": "public, max-age=300",
          });
          res.end(glb);
          return;
        }
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      // API: Desktop runtime capabilities/status
      if (pathname === "/api/desktop/status") {
        const cfg = loadConfig(appDataRoot);
        sendJson(res, 200, {
          desktop: true,
          offlineMode: Boolean(cfg.offlineMode),
          appDataRoot: paths.root,
          mcpBridgeReady: typeof onBridgeRpc === "function",
        });
        return;
      }

      // API: Settings Menu & External Companion Mod REST API v1 (/api/companion/v1/*)
      if (pathname.startsWith("/api/companion/v1")) {
        const handled = await handleCompanionApiRequest(req, res, pathname, reqUrl, {
          appDataRoot,
          bundledPresetsDir,
          envPaths,
          serverBaseUrl: boundBaseUrl,
          appVersion,
          bridgeUrl,
          readBodyJson,
          sendJson,
          onSyncPaks: onCompanionSyncPaks,
          onLibraryChanged: onCompanionLibraryChanged,
        });
        if (handled) return;
      }

      // API: MCP Bridge health check
      if (pathname === "/api/mcp/health") {
        sendJson(res, 200, {
          ok: true,
          bridgeReady: typeof onBridgeRpc === "function",
          appDataRoot: paths.root,
          pid: process.pid,
        });
        return;
      }

      // API: MCP Bridge RPC entrypoint (127.0.0.1 only)
      if (pathname === "/api/mcp/rpc" && req.method === "POST") {
        if (typeof onBridgeRpc !== "function") {
          sendJson(res, 503, { ok: false, error: "Live editor bridge is not connected." });
          return;
        }
        try {
          const body = await readBodyJson(req);
          const method = String(body?.method || "");
          const params = body?.params && typeof body.params === "object" ? body.params : {};
          if (!method) {
            sendJson(res, 400, { ok: false, error: "Missing RPC method" });
            return;
          }
          const result = await onBridgeRpc(method, params);
          sendJson(res, 200, { ok: true, result });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
        return;
      }

      // Serve preset cover images from bundled resources or AppData: /presets-data/<bundled|user>/<presetId>/<file>
      if (pathname.startsWith("/presets-data/")) {
        const rest = pathname.slice("/presets-data/".length);
        const parts = rest.split("/").filter(Boolean);
        if (parts.length < 3) {
          res.writeHead(400);
          res.end("Invalid preset asset path");
          return;
        }
        const [scope, rawId, ...fileParts] = parts;
        const presetId = decodeURIComponent(rawId);
        const relFile = fileParts.map((p) => decodeURIComponent(p)).join("/");
        const baseRoot =
          scope === "bundled"
            ? bundledPresetsDir || path.resolve(__dirname, "..", "resources", "presets")
            : paths.presetsDir;
        const targetFile = safeJoinInside(path.join(baseRoot, presetId), relFile);
        if (!fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
          res.writeHead(404);
          res.end("Preset asset not found");
          return;
        }
        streamFile(req, res, targetFile, { immutable: false });
        return;
      }

      // Serve saved project cover images from AppData: /projects-data/<projectId>/<file>
      if (pathname.startsWith("/projects-data/")) {
        const rest = pathname.slice("/projects-data/".length);
        const parts = rest.split("/").filter(Boolean);
        if (parts.length < 2) {
          res.writeHead(400);
          res.end("Invalid project asset path");
          return;
        }
        const [rawId, ...fileParts] = parts;
        const projectId = decodeURIComponent(rawId);
        const relFile = fileParts.map((p) => decodeURIComponent(p)).join("/");
        const targetFile = safeJoinInside(path.join(paths.projectsDir, projectId), relFile);
        if (!fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
          res.writeHead(404);
          res.end("Project asset not found");
          return;
        }
        streamFile(req, res, targetFile, { immutable: false });
        return;
      }

      // Serve direct-mounted drop-in .rsdwbuilder.zip assets from RAM (zero disk extraction!): /mods-zip/<kitId>/<relPath>
      if (pathname.startsWith("/mods-zip/")) {
        const rest = pathname.slice("/mods-zip/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx <= 0) {
          res.writeHead(400);
          res.end("Invalid drop-in zip mod asset path");
          return;
        }
        const kitId = decodeURIComponent(rest.slice(0, slashIdx));
        const rel = rest
          .slice(slashIdx + 1)
          .split("/")
          .map((seg) => decodeURIComponent(seg))
          .join("/");
        const buf = readDropInZipAsset(kitId, rel, {
          appDataRoot,
          extraScanDirs: extraZipScanDirs,
          includeGameInstall: includeGameZipScan,
        });
        if (!buf) {
          res.writeHead(404);
          res.end("Drop-in zip mod asset not found");
          return;
        }
        const ext = path.extname(rel).toLowerCase();
        const zipHash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 14);
        const zipEtag = `W/"zip-${buf.length.toString(16)}-${zipHash}"`;
        if (req.headers["if-none-match"] === zipEtag) {
          res.writeHead(304, {
            ETag: zipEtag,
            "Cache-Control": "public, max-age=60, must-revalidate",
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Content-Length": buf.length,
          ETag: zipEtag,
          "Cache-Control": "public, max-age=60, must-revalidate",
        });
        res.end(buf);
        return;
      }

      // Stream host's extracted modded kit assets for Co-Op guests: /coop-remote/<kitId>/<relPath>
      if (pathname.startsWith("/coop-remote/")) {
        if (typeof onCoopRemoteAsset === "function") {
          const rel = pathname.slice("/coop-remote/".length);
          await onCoopRemoteAsset(rel, res);
          return;
        }
        res.writeHead(404);
        res.end("Co-Op asset proxy inactive");
        return;
      }

      // Serve modded kit files from AppData (active profile first, fallback to Main if sandbox inherits Main kits): /mods/<kitId>/<relPath>
      if (pathname.startsWith("/mods/")) {
        const rest = pathname.slice("/mods/".length);
        const slashIdx = rest.indexOf("/");
        if (slashIdx <= 0) {
          res.writeHead(400);
          res.end("Invalid mod asset path");
          return;
        }
        const kitId = rest.slice(0, slashIdx);
        const rel = rest.slice(slashIdx + 1);
        let kitFile = safeJoinInside(path.join(paths.modsDir, kitId), rel);
        if ((!fs.existsSync(kitFile) || !fs.statSync(kitFile).isFile()) && paths.isSandbox && paths.inheritMainKits) {
          kitFile = safeJoinInside(path.join(paths.mainModsDir, kitId), rel);
        }
        if (!fs.existsSync(kitFile) || !fs.statSync(kitFile).isFile()) {
          res.writeHead(404);
          res.end("Mod asset not found");
          return;
        }
        streamFile(req, res, kitFile, { immutable: false, maxAgeSeconds: 60 });
        return;
      }

      // Read-through offline cache for vanilla models: /offline-cache/models/<version>/WebAssets/<rel>
      if (pathname.startsWith("/offline-cache/models/")) {
        const rel = pathname.slice("/offline-cache/models/".length);
        const remoteBase = `https://raw.githubusercontent.com/${dataConfig.modelRepoOwner}/${dataConfig.modelRepoName}/${dataConfig.modelRepoBranch}`;
        const siblingBase = siblingRepoRoot ? path.join(siblingRepoRoot, "RSDWModel") : "";
        await serveCachedUpstream(req, res, {
          cacheRoot: paths.vanillaModelsDir,
          siblingBase,
          remoteBase,
          relPath: rel,
        });
        return;
      }

      // Read-through offline cache for vanilla archive icons/usmap: /offline-cache/archive/<version>/<rel>
      if (pathname.startsWith("/offline-cache/archive/")) {
        const rel = pathname.slice("/offline-cache/archive/".length);
        const remoteBase = `https://raw.githubusercontent.com/${dataConfig.archiveRepoOwner}/${dataConfig.archiveRepoName}/${dataConfig.archiveRepoBranch}`;
        const siblingBase = siblingRepoRoot ? path.join(siblingRepoRoot, "RSDWArchive") : "";
        await serveCachedUpstream(req, res, {
          cacheRoot: paths.vanillaArchiveDir,
          siblingBase,
          remoteBase,
          relPath: rel,
        });
        return;
      }

      // Static website files
      const cleanPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = safeJoinInside(websiteDir, cleanPath);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const isVendor = cleanPath.startsWith("vendor/") || cleanPath.startsWith("previews/");
      streamFile(req, res, filePath, { immutable: isVendor });
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(error.message || "Internal Server Error");
    }
  });

  async function start(port = 0, { fallbackToEphemeral = true } = {}) {
    const tryListen = (p) =>
      new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once("error", onError);
        server.listen(p, "127.0.0.1", () => {
          server.removeListener("error", onError);
          resolve();
        });
      });

    try {
      await tryListen(port);
    } catch (err) {
      if (port !== 0 && fallbackToEphemeral && err?.code === "EADDRINUSE") {
        await tryListen(0);
      } else {
        throw err;
      }
    }
    const addr = server.address();
    boundBaseUrl = `http://127.0.0.1:${addr.port}`;
    return {
      port: addr.port,
      url: boundBaseUrl,
    };
  }

  async function stop() {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  /**
   * Bulk-sync vanilla building pieces (or all targets) into AppData cache for 100% offline use.
   */
  async function syncVanillaOffline({ scope = "building_piece", concurrency = 12, signal = null, onProgress = null } = {}) {
    const paths = getLivePaths();
    const indexPath = path.join(websiteDir, "basebuilder-index.json");
    const indexData = readJsonSafe(indexPath, null);
    if (!indexData || !Array.isArray(indexData.targets)) {
      throw new Error("Could not read website/basebuilder-index.json");
    }
    const version = indexData.version || "1.1.0.1";
    const modelRemoteBase = `https://raw.githubusercontent.com/${dataConfig.modelRepoOwner}/${dataConfig.modelRepoName}/${dataConfig.modelRepoBranch}/${version}/WebAssets`;
    const archiveRemoteBase = `https://raw.githubusercontent.com/${dataConfig.archiveRepoOwner}/${dataConfig.archiveRepoName}/${dataConfig.archiveRepoBranch}/${version}`;

    const modelJobs = new Map();
    const archiveJobs = new Map();

    const filteredTargets =
      scope === "all"
        ? indexData.targets
        : indexData.targets.filter((t) => t.asset_kind === scope);

    for (const target of filteredTargets) {
      if (target.icon_path) {
        const rel = target.icon_path.replace(/^\/+/, "");
        const dst = safeJoinInside(path.join(paths.vanillaArchiveDir, version), rel);
        if (!fs.existsSync(dst)) {
          archiveJobs.set(dst, `${archiveRemoteBase}/${rel.split("/").map(encodeURIComponent).join("/")}`);
        }
      }
      for (const comp of target.components || []) {
        for (const key of ["gltf_path", "bin_path"]) {
          if (!comp[key]) continue;
          const rel = comp[key].replace(/^\/+/, "");
          const dst = safeJoinInside(path.join(paths.vanillaModelsDir, version, "WebAssets"), rel);
          if (!fs.existsSync(dst)) {
            modelJobs.set(dst, {
              url: `${modelRemoteBase}/${rel.split("/").map(encodeURIComponent).join("/")}`,
              isGltf: key === "gltf_path",
              rel,
            });
          }
        }
      }
    }

    const queue = [
      ...Array.from(archiveJobs.entries()).map(([dst, url]) => ({ dst, url, isGltf: false, rel: "" })),
      ...Array.from(modelJobs.entries()).map(([dst, info]) => ({ dst, ...info })),
    ];

    const totalInitial = queue.length;
    let completed = 0;
    let failed = 0;
    const textureQueue = new Map();

    async function downloadOne(item) {
      if (signal?.aborted) return;
      try {
        await fetchAndCache(item.url, item.dst);
        if (item.isGltf && fs.existsSync(item.dst)) {
          // Discover referenced textures inside the glTF so textures are also cached offline!
          try {
            const gltf = JSON.parse(fs.readFileSync(item.dst, "utf8"));
            const gltfDir = path.posix.dirname(item.rel);
            for (const img of gltf.images || []) {
              if (!img.uri || /^data:|^https?:\/\//i.test(img.uri)) continue;
              const texRel = path.posix.normalize(path.posix.join(gltfDir, decodeURIComponent(img.uri)));
              const texDst = safeJoinInside(path.join(paths.vanillaModelsDir, version, "WebAssets"), texRel);
              if (!fs.existsSync(texDst) && !textureQueue.has(texDst)) {
                textureQueue.set(texDst, `${modelRemoteBase}/${texRel.split("/").map(encodeURIComponent).join("/")}`);
              }
            }
          } catch {}
        }
      } catch {
        failed += 1;
      } finally {
        completed += 1;
        if (completed % 15 === 0 || completed === totalInitial) {
          onProgress?.({ phase: "models", completed, total: totalInitial, failed });
        }
      }
    }

    async function runPool(items, phaseLabel) {
      let cursor = 0;
      let done = 0;
      const total = items.length;
      const workers = Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, async () => {
        while (cursor < total && !signal?.aborted) {
          const item = items[cursor++];
          if (phaseLabel === "models") {
            await downloadOne(item);
          } else {
            try {
              await fetchAndCache(item.url, item.dst);
            } catch {
              failed += 1;
            } finally {
              done += 1;
              if (done % 15 === 0 || done === total) {
                onProgress?.({ phase: phaseLabel, completed: done, total, failed });
              }
            }
          }
        }
      });
      await Promise.all(workers);
    }

    onProgress?.({ phase: "models", completed: 0, total: totalInitial, failed: 0 });
    await runPool(queue, "models");

    if (!signal?.aborted && textureQueue.size > 0) {
      const texItems = Array.from(textureQueue.entries()).map(([dst, url]) => ({ dst, url }));
      onProgress?.({ phase: "textures", completed: 0, total: texItems.length, failed });
      await runPool(texItems, "textures");
    }

    return {
      version,
      scope,
      cancelled: Boolean(signal?.aborted),
      downloadedModelsAndIcons: totalInitial,
      downloadedTextures: textureQueue.size,
      failed,
    };
  }

  function invalidateCatalogCache() {
    cachedCatalog = { sig: "", body: "", etag: "" };
  }

  server.keepAliveTimeout = 15000;
  server.headersTimeout = 16000;

  return {
    server,
    start,
    stop,
    syncVanillaOffline,
    invalidateCatalogCache,
  };
}

module.exports = {
  createOfflineServer,
};
