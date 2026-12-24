const fs = require("node:fs");
const path = require("node:path");
const { ensureAppDataDirs, readJsonSafe } = require("./appdata");
const { loadMergedModCatalog } = require("./mod-diff");

function readUeString(buf, off) {
  const n = buf.readInt32LE(off);
  if (n > 0) {
    return { value: buf.subarray(off + 4, off + 4 + n - 1).toString("utf8"), next: off + 4 + n };
  }
  if (n < 0) {
    const byteLen = -n * 2;
    return { value: buf.subarray(off + 4, off + 4 + byteLen - 2).toString("utf16le"), next: off + 4 + byteLen };
  }
  return { value: "", next: off + 4 };
}

function writeUeString(str) {
  const raw = Buffer.from(String(str || ""), "utf8");
  const out = Buffer.alloc(4 + raw.length + 1);
  out.writeInt32LE(raw.length + 1, 0);
  raw.copy(out, 4);
  out[4 + raw.length] = 0;
  return out;
}

/**
 * Locate the exact nested SPUD chunk offsets leading to GlobalBuildingManager -> CUST -> "Pces".
 */
function locateSpudPcesChunk(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error("File is too small to be a valid RuneScape: Dragonwilds .sav file.");
  }
  if (buf.subarray(0, 4).toString("ascii") !== "SAVE") {
    throw new Error("Invalid save magic (expected SPUD 'SAVE' header).");
  }
  const saveLen = buf.readUInt32LE(4);
  if (saveLen + 8 > buf.length) {
    throw new Error(`Corrupt SAVE header length (${saveLen} vs file ${buf.length}).`);
  }

  // Find LVLS top-level chunk
  let off = 8;
  let lvlsOff = -1;
  let lvlsLen = 0;
  while (off + 8 <= buf.length) {
    const tag = buf.subarray(off, off + 4).toString("latin1");
    const len = buf.readUInt32LE(off + 4);
    if (tag === "LVLS") {
      lvlsOff = off;
      lvlsLen = len;
      break;
    }
    if (len > buf.length - off - 8) break;
    off += 8 + len;
  }
  if (lvlsOff < 0) {
    throw new Error("Could not find 'LVLS' chunk in save file (not a world save?).");
  }

  // Walk LEVL chunks inside LVLS to locate L_World (or first level containing GlobalBuildingManager)
  let lp = lvlsOff + 8;
  const lvlsEnd = lvlsOff + 8 + lvlsLen;
  while (lp + 8 <= lvlsEnd) {
    const ltag = buf.subarray(lp, lp + 4).toString("latin1");
    const llen = buf.readUInt32LE(lp + 4);
    if (ltag !== "LEVL" || llen > lvlsEnd - lp - 8) break;
    const lvlEnd = lp + 8 + llen;
    const lvlName = readUeString(buf, lp + 8);
    const metaPos = buf.indexOf("META", lvlName.next);
    if (metaPos > 0 && metaPos < lvlEnd) {
      const metaLen = buf.readUInt32LE(metaPos + 4);
      let ap = metaPos + 8 + metaLen;
      while (ap + 8 <= lvlEnd) {
        const atag = buf.subarray(ap, ap + 4).toString("latin1");
        const alen = buf.readUInt32LE(ap + 4);
        if (alen > lvlEnd - ap - 8) break;
        if (atag === "LATS") {
          const latsStart = ap + 8;
          const latsEnd = latsStart + alen;
          const gbmIdx = buf.indexOf("GlobalBuildingManager", latsStart);
          if (gbmIdx >= 0 && gbmIdx < latsEnd) {
            const propIdx = buf.indexOf("PROP", gbmIdx);
            if (propIdx >= 0 && propIdx < latsEnd) {
              const propLen = buf.readUInt32LE(propIdx + 4);
              const custIdx = propIdx + 8 + propLen;
              if (custIdx + 8 <= latsEnd && buf.subarray(custIdx, custIdx + 4).toString("ascii") === "CUST") {
                const custLen = buf.readUInt32LE(custIdx + 4);
                const custEnd = custIdx + 8 + custLen;
                const custInnerLenOff = custIdx + 8;
                const pcesIdx = buf.indexOf("Pces", custInnerLenOff);
                if (pcesIdx >= 0 && pcesIdx + 8 <= custEnd) {
                  const pcesLen = buf.readUInt32LE(pcesIdx + 4);
                  return {
                    levelName: lvlName.value,
                    saveLenOff: 4,
                    lvlsLenOff: lvlsOff + 4,
                    lvlLenOff: lp + 4,
                    latsLenOff: ap + 4,
                    custLenOff: custIdx + 4,
                    custInnerLenOff,
                    pcesOff: pcesIdx,
                    pcesLenOff: pcesIdx + 4,
                    pcesDataStart: pcesIdx + 8,
                    pcesDataEnd: pcesIdx + 8 + pcesLen,
                    pcesLen,
                  };
                }
              }
            }
          }
        }
        ap += 8 + alen;
      }
    }
    lp = lvlEnd;
  }

  throw new Error("Could not locate GlobalBuildingManager 'Pces' chunk in world save.");
}

function parsePcesRecords(buf, start, end) {
  const pieces = [];
  let o = start;
  let maxPieceId = 0;
  while (o < end) {
    if (o + 8 > end) throw new Error(`Truncated Pces record at offset ${o}`);
    const pieceId = buf.readUInt32LE(o);
    o += 4;
    if (pieceId > maxPieceId) maxPieceId = pieceId;

    const pidStr = readUeString(buf, o);
    o = pidStr.next;

    const x = buf.readDoubleLE(o);
    const y = buf.readDoubleLE(o + 8);
    const z = buf.readDoubleLE(o + 16);
    o += 24;

    const yaw = buf.readFloatLE(o);
    const stability = buf.readFloatLE(o + 4);
    const health = buf.readFloatLE(o + 8);
    o += 12;

    const numRes = buf.readUInt32LE(o);
    o += 4;
    const resourceIds = [];
    for (let i = 0; i < numRes; i++) {
      const r = readUeString(buf, o);
      resourceIds.push(r.value);
      o = r.next;
    }
    const resourceRequired = [];
    for (let i = 0; i < numRes; i++) {
      resourceRequired.push(buf.readInt32LE(o));
      o += 4;
    }
    const resourceSupplied = [];
    for (let i = 0; i < numRes; i++) {
      resourceSupplied.push(buf.readInt32LE(o));
      o += 4;
    }

    const completed = buf.readUInt8(o) !== 0;
    o += 1;

    const numNeighbors = buf.readUInt32LE(o);
    o += 4;
    const neighbors = [];
    for (let i = 0; i < numNeighbors; i++) {
      neighbors.push(buf.readUInt32LE(o));
      o += 4;
    }

    pieces.push({
      pieceId,
      persistenceId: pidStr.value,
      x,
      y,
      z,
      yaw,
      stability,
      health,
      resourceIds,
      resourceRequired,
      resourceSupplied,
      completed,
      neighbors,
    });
  }
  if (o !== end) {
    throw new Error(`Pces parser boundary mismatch (stopped at ${o}, expected ${end}).`);
  }
  return { pieces, maxPieceId };
}

function serializePcesRecord(rec) {
  const pidBuf = writeUeString(rec.persistenceId);
  const resIds = Array.isArray(rec.resourceIds) ? rec.resourceIds : [];
  const resBufs = resIds.map(writeUeString);
  const resReq = Array.isArray(rec.resourceRequired) ? rec.resourceRequired : resIds.map(() => 0);
  const resSup = Array.isArray(rec.resourceSupplied) ? rec.resourceSupplied : resIds.map(() => 0);
  const neighbors = Array.isArray(rec.neighbors) ? rec.neighbors : [];

  const headerBuf = Buffer.alloc(4);
  headerBuf.writeUInt32LE(Number(rec.pieceId) >>> 0, 0);

  const transformBuf = Buffer.alloc(24 + 12 + 4);
  transformBuf.writeDoubleLE(Number(rec.x || 0), 0);
  transformBuf.writeDoubleLE(Number(rec.y || 0), 8);
  transformBuf.writeDoubleLE(Number(rec.z || 0), 16);
  transformBuf.writeFloatLE(Number(rec.yaw || 0), 24);
  transformBuf.writeFloatLE(Number.isFinite(Number(rec.stability)) ? Number(rec.stability) : 3000.0, 28);
  transformBuf.writeFloatLE(Number.isFinite(Number(rec.health)) ? Number(rec.health) : 1.0, 32);
  transformBuf.writeUInt32LE(resIds.length >>> 0, 36);

  const resIntBuf = Buffer.alloc(resIds.length * 8);
  for (let i = 0; i < resIds.length; i++) {
    resIntBuf.writeInt32LE(Number(resReq[i] || 0) | 0, i * 4);
  }
  for (let i = 0; i < resIds.length; i++) {
    resIntBuf.writeInt32LE(Number(resSup[i] || 0) | 0, (resIds.length + i) * 4);
  }

  const tailBuf = Buffer.alloc(1 + 4 + neighbors.length * 4);
  tailBuf.writeUInt8(rec.completed === false ? 0 : 1, 0);
  tailBuf.writeUInt32LE(neighbors.length >>> 0, 1);
  for (let i = 0; i < neighbors.length; i++) {
    tailBuf.writeUInt32LE(Number(neighbors[i]) >>> 0, 5 + i * 4);
  }

  return Buffer.concat([headerBuf, pidBuf, transformBuf, ...resBufs, resIntBuf, tailBuf]);
}

const persistenceLookupCache = new Map(); // root -> { sig, value }
const worldSaveSummaryCache = new Map(); // lowerPath -> { mtimeMs, size, summary }

function fileStampSafe(p) {
  try {
    if (!p || !fs.existsSync(p)) return "0";
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "0";
  }
}

function loadPersistenceLookup(appDataRoot = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const mapPath = path.join(paths.root, "world-map", "persistence-map.json");
  const sig = `${fileStampSafe(mapPath)}|${fileStampSafe(paths.modsRegistryFile)}`;
  const cached = persistenceLookupCache.get(paths.root);
  if (cached && cached.sig === sig) {
    return cached.value;
  }

  const base = readJsonSafe(mapPath, { byPersistenceId: {}, byStem: {}, byBpClass: {} }) || {
    byPersistenceId: {},
    byStem: {},
    byBpClass: {},
  };

  const byPersistenceId = { ...(base.byPersistenceId || {}) };
  const byStem = {};
  const byBpClass = {};
  for (const [k, v] of Object.entries(base.byStem || {})) byStem[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(base.byBpClass || {})) byBpClass[k.toLowerCase()] = v;

  // Merge modded kits' extracted persistence_id fields as well!
  try {
    const modCatalog = loadMergedModCatalog(appDataRoot);
    for (const t of modCatalog.targets || []) {
      const pid = t?.export?.persistence_id;
      if (!pid) continue;
      byPersistenceId[pid] = {
        persistence_id: pid,
        stem: t.asset_stem || "",
        display_name: t.display_name || t.asset_stem || "",
        piece_data_name: t.export?.piece_data_name || "",
        bp_class: t.export?.bp_class || "",
        class_name: t.export?.class_name || "",
      };
      if (t.asset_stem) byStem[t.asset_stem.toLowerCase()] = pid;
      if (t.export?.bp_class) byBpClass[t.export.bp_class.toLowerCase()] = pid;
    }
  } catch {}

  const value = { byPersistenceId, byStem, byBpClass };
  persistenceLookupCache.set(paths.root, { sig, value });
  return value;
}

function resolvePiecePersistenceId(piece, lookup) {
  if (typeof piece?.persistence_id === "string" && piece.persistence_id.trim()) {
    return piece.persistence_id.trim();
  }
  const candidates = [];
  if (piece?.piece_data_name) {
    const tail = String(piece.piece_data_name).split("/").pop() || "";
    const stem = tail.split(".")[0];
    if (stem) candidates.push(stem);
  }
  if (piece?.catalog_asset_stem) candidates.push(String(piece.catalog_asset_stem));
  if (piece?.source_sm_stem) candidates.push(String(piece.source_sm_stem));

  for (const c of candidates) {
    const k = c.toLowerCase();
    if (lookup.byStem[k]) return lookup.byStem[k];
    if (k.startsWith("da_") && lookup.byStem[`buildpiece_${k}`]) return lookup.byStem[`buildpiece_${k}`];
    if (k.startsWith("buildpiece_da_") && lookup.byStem[k.replace(/^buildpiece_/, "")]) {
      return lookup.byStem[k.replace(/^buildpiece_/, "")];
    }
  }

  const bpCandidates = [];
  if (piece?.bp_class) bpCandidates.push(String(piece.bp_class));
  if (piece?.class_name) {
    const tail = String(piece.class_name).split("/").pop() || "";
    const cls = tail.split(".").pop() || "";
    if (cls) bpCandidates.push(cls);
  }
  for (const bc of bpCandidates) {
    const k = bc.toLowerCase();
    if (lookup.byBpClass[k]) return lookup.byBpClass[k];
    if (k.endsWith("_c") && lookup.byBpClass[k.slice(0, -2)]) return lookup.byBpClass[k.slice(0, -2)];
  }
  return "";
}

function getDefaultSaveGamesDir() {
  const localAppData = process.env.LOCALAPPDATA || "";
  if (!localAppData) return "";
  return path.join(localAppData, "RSDragonwilds", "Saved", "SaveGames");
}

function listWorldSaves(customDirs = []) {
  const dirs = [getDefaultSaveGamesDir(), ...(Array.isArray(customDirs) ? customDirs : [])]
    .filter((d) => d && fs.existsSync(d) && fs.statSync(d).isDirectory());
  const seen = new Set();
  const saves = [];

  for (const dir of dirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.sav$/i.test(entry.name)) continue;
      if (/^JBBM_/i.test(entry.name)) continue; // skip character preset saves
      const fullPath = path.resolve(dir, entry.name);
      const key = fullPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      try {
        const stat = fs.statSync(fullPath);
        const cached = worldSaveSummaryCache.get(key);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          if (cached.summary) saves.push(cached.summary);
          continue;
        }
        const buf = fs.readFileSync(fullPath);
        const loc = locateSpudPcesChunk(buf);
        const parsed = parsePcesRecords(buf, loc.pcesDataStart, loc.pcesDataEnd);
        const summary = {
          name: entry.name.replace(/\.sav$/i, ""),
          fileName: entry.name,
          filePath: fullPath,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          levelName: loc.levelName,
          pieceCount: parsed.pieces.length,
          maxPieceId: parsed.maxPieceId,
        };
        worldSaveSummaryCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
        saves.push(summary);
      } catch {
        // Not a world save with GlobalBuildingManager (e.g., player/settings save)
        try {
          const stat = fs.statSync(fullPath);
          worldSaveSummaryCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, summary: null });
        } catch {}
      }
    }
  }
  return saves.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function clusterWorldSaveBuildings(pieces, clusterRadiusCm = 2400) {
  if (!Array.isArray(pieces) || !pieces.length) return [];
  const r2 = clusterRadiusCm * clusterRadiusCm;
  const visited = new Uint8Array(pieces.length);
  const clusters = [];

  for (let i = 0; i < pieces.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const members = [];
    while (queue.length) {
      const cur = queue.shift();
      const a = pieces[cur];
      members.push(a);
      for (let j = 0; j < pieces.length; j++) {
        if (visited[j]) continue;
        const b = pieces[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (dx * dx + dy * dy <= r2) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const typeCounts = new Map();
    for (const m of members) {
      if (m.x < minX) minX = m.x;
      if (m.y < minY) minY = m.y;
      if (m.z < minZ) minZ = m.z;
      if (m.x > maxX) maxX = m.x;
      if (m.y > maxY) maxY = m.y;
      if (m.z > maxZ) maxZ = m.z;
      const label = m.resolved ? m.display_name : "Modded/Unknown Piece";
      typeCounts.set(label, (typeCounts.get(label) || 0) + 1);
    }

    const topTypes = [...typeCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, cnt]) => `${name} ×${cnt}`)
      .join(", ");

    const cid = `cluster-${clusters.length + 1}`;
    for (const m of members) {
      m.save_cluster_id = cid;
    }

    clusters.push({
      clusterId: cid,
      name: `Structure #${clusters.length + 1} (${members.length} pcs)`,
      pieceCount: members.length,
      resolvedCount: members.filter((m) => m.resolved).length,
      unresolvedCount: members.filter((m) => !m.resolved).length,
      pieceIds: members.map((m) => m.piece_id),
      centerCm: [
        Math.round((minX + maxX) / 2),
        Math.round((minY + maxY) / 2),
        Math.round((minZ + maxZ) / 2),
      ],
      boundsCm: {
        min: [Math.round(minX), Math.round(minY), Math.round(minZ)],
        max: [Math.round(maxX), Math.round(maxY), Math.round(maxZ)],
      },
      summary: topTypes,
    });
  }

  clusters.sort((a, b) => b.pieceCount - a.pieceCount);
  // Re-number names cleanly in descending size order
  clusters.forEach((c, idx) => {
    c.index = idx + 1;
    c.name = `Base #${idx + 1} (${c.pieceCount} pc${c.pieceCount === 1 ? "" : "s"})`;
  });
  return clusters;
}

function readWorldSaveBuildings(savPath, { appDataRoot = "" } = {}) {
  const resolved = path.resolve(savPath);
  const buf = fs.readFileSync(resolved);
  const loc = locateSpudPcesChunk(buf);
  const parsed = parsePcesRecords(buf, loc.pcesDataStart, loc.pcesDataEnd);
  const lookup = loadPersistenceLookup(appDataRoot);

  const pieces = parsed.pieces.map((p) => {
    const meta = lookup.byPersistenceId[p.persistenceId] || null;
    return {
      piece_id: p.pieceId,
      save_piece_id: p.pieceId,
      save_file_path: resolved,
      persistence_id: p.persistenceId,
      display_name: meta?.display_name || p.persistenceId,
      piece_data_name: meta?.piece_data_name || "",
      class_name: meta?.class_name || (meta?.buildable_actor ? `BlueprintGeneratedClass ${meta.buildable_actor}` : ""),
      bp_class: meta?.bp_class || "",
      catalog_asset_stem: meta?.stem || "",
      x: p.x,
      y: p.y,
      z: p.z,
      pitch: 0,
      yaw: p.yaw,
      roll: 0,
      scale_x: 1,
      scale_y: 1,
      scale_z: 1,
      stability: p.stability,
      is_ghosted: !p.completed,
      resolved: Boolean(meta),
    };
  });

  const clusters = clusterWorldSaveBuildings(pieces);

  return {
    ok: true,
    filePath: resolved,
    saveName: path.basename(resolved, ".sav"),
    levelName: loc.levelName,
    pieceCount: pieces.length,
    resolvedCount: pieces.filter((p) => p.resolved).length,
    unresolvedCount: pieces.filter((p) => !p.resolved).length,
    maxPieceId: parsed.maxPieceId,
    clusters,
    buildJson: {
      schema: "rsdwtools.buildings.v1",
      name: `${path.basename(resolved, ".sav")} (World Save)`,
      pieces: pieces.filter((p) => p.resolved),
    },
    pieces,
  };
}

/**
 * Surgically remove specific buildings (by uint32 PieceID) or all buildings directly from a `.sav` world save!
 * Cleans dangling neighbor references, updates all 7 nested SPUD chunk lengths, verifies integrity, and writes a `.bak` backup.
 */
function removeBuildingsFromWorldSave({
  savPath,
  pieceIds = [],
  removeAll = false,
  backup = true,
} = {}) {
  const resolved = path.resolve(savPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`World save file not found: ${resolved}`);
  }
  const removeSet = new Set((Array.isArray(pieceIds) ? pieceIds : []).map((id) => Number(id) >>> 0).filter((n) => n > 0));
  if (!removeAll && !removeSet.size) {
    throw new Error("No PieceIDs specified to remove from world save.");
  }

  const origBuf = fs.readFileSync(resolved);
  const loc = locateSpudPcesChunk(origBuf);
  const existing = parsePcesRecords(origBuf, loc.pcesDataStart, loc.pcesDataEnd);

  const kept = [];
  let removedCount = 0;
  for (const rec of existing.pieces) {
    if (removeAll || removeSet.has(rec.pieceId >>> 0)) {
      removedCount += 1;
      continue;
    }
    const cleanNeighbors = Array.isArray(rec.neighbors)
      ? rec.neighbors.filter((nid) => !removeSet.has(nid >>> 0))
      : [];
    kept.push({ ...rec, neighbors: cleanNeighbors });
  }

  if (removedCount === 0) {
    return {
      ok: true,
      filePath: resolved,
      backupPath: "",
      previousPieceCount: existing.pieces.length,
      removedCount: 0,
      remainingPieceCount: existing.pieces.length,
      sizeDeltaBytes: 0,
    };
  }

  const newPcesPayload = Buffer.concat(kept.map(serializePcesRecord));
  const delta = newPcesPayload.length - loc.pcesLen;

  const outBuf = Buffer.concat([
    origBuf.subarray(0, loc.pcesDataStart),
    newPcesPayload,
    origBuf.subarray(loc.pcesDataEnd),
  ]);

  const patchLen = (offset) => {
    const oldVal = origBuf.readUInt32LE(offset);
    outBuf.writeUInt32LE((oldVal + delta) >>> 0, offset);
  };
  patchLen(loc.saveLenOff);
  patchLen(loc.lvlsLenOff);
  patchLen(loc.lvlLenOff);
  patchLen(loc.latsLenOff);
  patchLen(loc.custLenOff);
  patchLen(loc.custInnerLenOff);
  patchLen(loc.pcesLenOff);

  const verifyLoc = locateSpudPcesChunk(outBuf);
  const verifyParsed = parsePcesRecords(outBuf, verifyLoc.pcesDataStart, verifyLoc.pcesDataEnd);
  if (verifyParsed.pieces.length !== kept.length) {
    throw new Error("Internal verification failed: remaining piece count mismatch after removal.");
  }
  if (outBuf.readUInt32LE(4) + 8 !== outBuf.length) {
    throw new Error("Internal verification failed: outer SAVE length mismatch after removal.");
  }

  let backupPath = "";
  if (backup) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${resolved}.rsdwbuilder-${stamp}.bak`;
    fs.copyFileSync(resolved, backupPath);
  }

  const tmpPath = `${resolved}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, outBuf);
  fs.renameSync(tmpPath, resolved);

  return {
    ok: true,
    filePath: resolved,
    backupPath,
    previousPieceCount: existing.pieces.length,
    removedCount,
    remainingPieceCount: kept.length,
    sizeDeltaBytes: delta,
  };
}

/**
 * Surgically implant a `rsdwtools.buildings.v1` build directly into a RuneScape: Dragonwilds `.sav` world save!
 * Creates a timestamped `.bak` backup before writing and validates exact byte-level SPUD integrity before replacing.
 */
function implantBuildIntoWorldSave({
  savPath,
  buildJson,
  mode = "append", // "append" | "replace"
  offsetCm = null, // optional { x, y, z } world offset to shift build to a target region/spot
  backup = true,
  appDataRoot = "",
  extraPersistenceMap = null,
} = {}) {
  const resolved = path.resolve(savPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`World save file not found: ${resolved}`);
  }
  const inputPieces = Array.isArray(buildJson?.pieces) ? buildJson.pieces : [];
  if (!inputPieces.length) {
    throw new Error("Build contains 0 building pieces to implant.");
  }

  const origBuf = fs.readFileSync(resolved);
  const loc = locateSpudPcesChunk(origBuf);
  const existing = parsePcesRecords(origBuf, loc.pcesDataStart, loc.pcesDataEnd);

  const lookup = loadPersistenceLookup(appDataRoot);
  if (extraPersistenceMap && typeof extraPersistenceMap === "object") {
    for (const [k, v] of Object.entries(extraPersistenceMap)) {
      lookup.byStem[String(k).toLowerCase()] = String(v);
      lookup.byBpClass[String(k).toLowerCase()] = String(v);
    }
  }

  const keepPieces = mode === "replace" ? [] : existing.pieces;
  let nextPieceId = mode === "replace" ? 1 : existing.maxPieceId + 1;

  const dx = Number(offsetCm?.x || 0);
  const dy = Number(offsetCm?.y || 0);
  const dz = Number(offsetCm?.z || 0);

  const addedRecords = [];
  const unresolved = [];
  for (const piece of inputPieces) {
    const pid = resolvePiecePersistenceId(piece, lookup);
    if (!pid) {
      unresolved.push(piece.piece_data_name || piece.class_name || piece.catalog_asset_stem || "unknown");
      continue;
    }
    addedRecords.push({
      pieceId: nextPieceId++,
      persistenceId: pid,
      x: Number(piece.x || 0) + dx,
      y: Number(piece.y || 0) + dy,
      z: Number(piece.z || 0) + dz,
      yaw: Number(piece.yaw || 0),
      stability: Number.isFinite(Number(piece.stability)) ? Number(piece.stability) : 3000.0,
      health: 1.0,
      resourceIds: [],
      resourceRequired: [],
      resourceSupplied: [],
      completed: !piece.is_ghosted,
      neighbors: [],
    });
  }

  if (!addedRecords.length) {
    throw new Error(
      `None of the ${inputPieces.length} piece(s) could be resolved to a BuildingPieceData PersistenceID. Open World Map once to index game PersistenceIDs (unresolved sample: ${unresolved.slice(0, 3).join(", ")}).`
    );
  }

  // Re-encode the Pces payload cleanly
  const finalRecords = [...keepPieces, ...addedRecords];
  const newPcesPayload = Buffer.concat(finalRecords.map(serializePcesRecord));
  const delta = newPcesPayload.length - loc.pcesLen;

  // Splice new Pces payload into the exact SPUD buffer and update all 6 enclosing chunk lengths
  const outBuf = Buffer.concat([
    origBuf.subarray(0, loc.pcesDataStart),
    newPcesPayload,
    origBuf.subarray(loc.pcesDataEnd),
  ]);

  const patchLen = (offset) => {
    const oldVal = origBuf.readUInt32LE(offset);
    outBuf.writeUInt32LE((oldVal + delta) >>> 0, offset);
  };
  patchLen(loc.saveLenOff);
  patchLen(loc.lvlsLenOff);
  patchLen(loc.lvlLenOff);
  patchLen(loc.latsLenOff);
  patchLen(loc.custLenOff);
  patchLen(loc.custInnerLenOff);
  patchLen(loc.pcesLenOff);

  // Verify the newly built save buffer parses back 100% cleanly before touching disk!
  const verifyLoc = locateSpudPcesChunk(outBuf);
  const verifyParsed = parsePcesRecords(outBuf, verifyLoc.pcesDataStart, verifyLoc.pcesDataEnd);
  if (verifyParsed.pieces.length !== finalRecords.length) {
    throw new Error("Internal verification failed: implanted piece count mismatch.");
  }
  if (outBuf.readUInt32LE(4) + 8 !== outBuf.length) {
    throw new Error("Internal verification failed: outer SAVE length mismatch.");
  }

  let backupPath = "";
  if (backup) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = `${resolved}.rsdwbuilder-${stamp}.bak`;
    fs.copyFileSync(resolved, backupPath);
  }

  const tmpPath = `${resolved}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, outBuf);
  fs.renameSync(tmpPath, resolved);

  return {
    ok: true,
    filePath: resolved,
    backupPath,
    mode,
    previousPieceCount: existing.pieces.length,
    implantedCount: addedRecords.length,
    skippedCount: unresolved.length,
    unresolvedSample: [...new Set(unresolved)].slice(0, 8),
    totalPieceCount: finalRecords.length,
    newMaxPieceId: verifyParsed.maxPieceId,
    sizeDeltaBytes: delta,
  };
}

module.exports = {
  locateSpudPcesChunk,
  parsePcesRecords,
  serializePcesRecord,
  loadPersistenceLookup,
  resolvePiecePersistenceId,
  clusterWorldSaveBuildings,
  getDefaultSaveGamesDir,
  listWorldSaves,
  readWorldSaveBuildings,
  implantBuildIntoWorldSave,
  removeBuildingsFromWorldSave,
};
