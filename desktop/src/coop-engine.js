const http = require("node:http");
const net = require("node:net");
const dgram = require("node:dgram");
const crypto = require("node:crypto");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { loadMergedModCatalog, listInstalledKits, exportKitZip, safeJoinInside } = require("./mod-diff");
const { loadDropInZipKits } = require("./zip-kits");
const { slugifyId } = require("./appdata");

const DEFAULT_COOP_PORT = 47840;
const DEFAULT_LAN_DISCOVERY_PORT = 47841;
const DEFAULT_LAN_MULTICAST_ADDR = "239.255.77.40";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD_BYTES = 32 * 1024 * 1024;

const PEER_COLORS = [
  "#e6c278",
  "#34d399",
  "#60a5fa",
  "#f472b6",
  "#a78bfa",
  "#fb923c",
  "#2dd4bf",
  "#facc15",
  "#f87171",
  "#818cf8",
];

function pickPeerColor(index = 0) {
  return PEER_COLORS[Math.abs(Number(index) || 0) % PEER_COLORS.length];
}

function hashPin(pin) {
  return crypto.createHash("sha256").update(String(pin || ""), "utf8").digest();
}

function verifyPinSafe(expectedPin, providedPin) {
  if (!expectedPin) return true;
  const a = hashPin(expectedPin);
  const b = hashPin(providedPin);
  return crypto.timingSafeEqual(a, b);
}

function wsAcceptKey(secKey) {
  return crypto.createHash("sha1").update(String(secKey || "").trim() + WS_GUID).digest("base64");
}

function encodeWsFrame(payloadBuf, { opcode = 0x1, mask = false } = {}) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ""), "utf8");
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;
  if (mask) headerLen += 4;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  const maskBit = mask ? 0x80 : 0x00;

  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 65535) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, offset);
    offset += 2;
  } else {
    out[1] = maskBit | 127;
    out.writeBigUInt64BE(BigInt(len), offset);
    offset += 8;
  }

  if (mask) {
    const mkey = crypto.randomBytes(4);
    mkey.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) {
      out[offset + i] = payload[i] ^ mkey[i & 3];
    }
  } else {
    payload.copy(out, offset);
  }
  return out;
}

class WsFrameParser {
  constructor(onFrame, onError) {
    this.buffer = Buffer.alloc(0);
    this.onFrame = onFrame;
    this.onError = onError;
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.fragBytes = 0;
  }

  push(chunk) {
    if (!chunk || !chunk.length) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          this.onError?.(new Error("WebSocket frame exceeds 32MB limit"));
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
        this.onError?.(new Error("WebSocket frame exceeds 32MB limit"));
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameTotal = offset + maskLen + payloadLen;
      if (this.buffer.length < frameTotal) return;

      let payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mkey = this.buffer.subarray(offset, offset + 4);
        const start = offset + 4;
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = this.buffer[start + i] ^ mkey[i & 3];
        }
      } else {
        this.buffer.copy(payload, 0, offset, offset + payloadLen);
      }

      this.buffer = this.buffer.subarray(frameTotal);

      // Control frames (close=8, ping=9, pong=10) are delivered immediately even mid-fragment
      if (opcode >= 0x8) {
        this.onFrame({ opcode, payload });
        continue;
      }

      if (opcode === 0x0) {
        this.fragChunks.push(payload);
        this.fragBytes += payload.length;
        if (this.fragBytes > MAX_WS_PAYLOAD_BYTES) {
          this.onError?.(new Error("Fragmented WebSocket message exceeds 32MB limit"));
          return;
        }
        if (fin) {
          const full = Buffer.concat(this.fragChunks, this.fragBytes);
          const op = this.fragOpcode || 0x1;
          this.fragChunks = [];
          this.fragBytes = 0;
          this.fragOpcode = 0;
          this.onFrame({ opcode: op, payload: full });
        }
      } else if (!fin) {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragBytes = payload.length;
      } else {
        this.onFrame({ opcode, payload });
      }
    }
  }
}

function parseCoopAddress(input, defaultPort = DEFAULT_COOP_PORT) {
  let text = String(input || "").trim();
  if (!text) throw new Error("Enter a host IP or invite link to connect.");

  // Extract optional inline PIN from invite links like:
  //   rsdw://73.42.10.5:47840#4821
  //   73.42.10.5:47840#4821
  //   73.42.10.5:47840 PIN:4821
  let pin = "";
  const hashIdx = text.indexOf("#");
  if (hashIdx >= 0) {
    try { pin = decodeURIComponent(text.slice(hashIdx + 1).trim()); } catch { pin = text.slice(hashIdx + 1).trim(); }
    text = text.slice(0, hashIdx).trim();
  } else {
    const pinMatch = text.match(/(?:\s+|\|)\s*pin\s*[:=]\s*(\S+)/i);
    if (pinMatch) {
      pin = pinMatch[1].trim();
      text = text.slice(0, pinMatch.index).trim();
    }
  }

  const cleaned = text.replace(/^(rsdw-coop|rsdw|ws|wss|http|https):\/\//i, "").replace(/\/.*$/, "").trim();
  if (!cleaned) throw new Error("Invalid Co-Op server address.");

  // IPv6 bracket form [::1]:47840
  const v6 = cleaned.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) {
    const port = v6[2] ? Number(v6[2]) : defaultPort;
    return { host: v6[1], port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : defaultPort, pin };
  }

  const lastColon = cleaned.lastIndexOf(":");
  if (lastColon > 0 && cleaned.indexOf(":") === lastColon) {
    const host = cleaned.slice(0, lastColon).trim();
    const portNum = Number(cleaned.slice(lastColon + 1));
    if (!host) throw new Error("Invalid host name.");
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error("Port must be between 1 and 65535.");
    }
    return { host, port: portNum, pin };
  }
  return { host: cleaned, port: defaultPort, pin };
}

function guessDefaultGateway(lanList = []) {
  const first = lanList?.[0]?.address || "";
  const m = first.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (!m) return "192.168.1.1";
  return `${m[1]}.1`;
}

function ipv4ToInt(ip) {
  const parts = String(ip || "").split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

function intToIpv4(num) {
  const n = num >>> 0;
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

function getLocalLanAddresses() {
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const [name, addrs] of Object.entries(ifaces || {})) {
    for (const info of addrs || []) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue;
      out.push({ name, address: info.address, netmask: info.netmask || "255.255.255.0" });
    }
  }
  // Prefer private RFC1918 LAN addresses first (192.168.*, 10.*, 172.16-31.*)
  out.sort((a, b) => {
    const score = (ip) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") ? 2 : 3);
    return score(a.address) - score(b.address);
  });
  return out;
}

function getLanBroadcastTargets() {
  const targets = new Set(["255.255.255.255", DEFAULT_LAN_MULTICAST_ADDR]);
  for (const iface of getLocalLanAddresses()) {
    const ipInt = ipv4ToInt(iface.address);
    const maskInt = ipv4ToInt(iface.netmask);
    if (ipInt !== null && maskInt !== null) {
      const bcast = (ipInt | ((~maskInt) >>> 0)) >>> 0;
      const bcastIp = intToIpv4(bcast);
      if (bcastIp && bcastIp !== "0.0.0.0" && bcastIp !== iface.address) {
        targets.add(bcastIp);
      }
    }
  }
  return Array.from(targets);
}

function sendUdpMultiTarget(sock, payloadBuf, port, explicitTargets = null) {
  if (!sock) return;
  const targets = Array.isArray(explicitTargets) && explicitTargets.length
    ? explicitTargets
    : getLanBroadcastTargets();
  for (const dest of targets) {
    try {
      sock.send(payloadBuf, 0, payloadBuf.length, port, dest);
    } catch {}
  }
}

async function detectPublicIp({ offlineMode = false, timeoutMs = 3000 } = {}) {
  if (offlineMode) return "";
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch("https://api.ipify.org?format=json", {
      signal: ctrl.signal,
      headers: { "User-Agent": "RSDWBaseBuilder-Coop" },
    });
    clearTimeout(t);
    if (!res.ok) return "";
    const json = await res.json();
    return String(json?.ip || "").trim();
  } catch {
    return "";
  }
}

async function downloadCoopKitZip({
  host,
  port = DEFAULT_COOP_PORT,
  pin = "",
  token = "",
  kitId,
  destDir,
  maxBytes = 512 * 1024 * 1024,
  timeoutMs = 120000,
  onProgress = null,
} = {}) {
  const safeId = slugifyId(kitId);
  if (!safeId) throw new Error("Invalid mod kit ID.");
  if (!destDir) throw new Error("Destination directory is required.");
  fs.mkdirSync(destDir, { recursive: true });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const finalPath = path.join(destDir, `${safeId}.rsdwbuilder.zip`);
  const tmpPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`;

  try {
    const res = await fetch(`http://${host}:${port}/coop/kit-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kitId, pin: String(pin || ""), token: String(token || "") }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(errJson?.error || `Host returned HTTP ${res.status}`);
    }
    const totalBytes = Number(res.headers.get("content-length") || 0);
    if (totalBytes > maxBytes) {
      throw new Error(`Kit archive exceeds ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`);
    }
    const ws = fs.createWriteStream(tmpPath);
    let receivedBytes = 0;
    let firstBytes = Buffer.alloc(0);

    const reader = res.body?.getReader?.();
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        receivedBytes += chunk.length;
        if (receivedBytes > maxBytes) {
          ws.destroy();
          throw new Error(`Kit archive exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
        }
        if (firstBytes.length < 4) {
          firstBytes = Buffer.concat([firstBytes, chunk]).subarray(0, 4);
        }
        ws.write(chunk);
        onProgress?.({
          kitId,
          receivedBytes,
          totalBytes,
          pct: totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : 0,
        });
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      receivedBytes = buf.length;
      firstBytes = buf.subarray(0, 4);
      ws.write(buf);
      onProgress?.({ kitId, receivedBytes, totalBytes: receivedBytes, pct: 100 });
    }

    await new Promise((resolve, reject) => {
      ws.once("error", reject);
      ws.end(() => resolve());
    });

    // Verify ZIP signature (PK\x03\x04 or PK\x05\x06)
    if (firstBytes.length < 2 || firstBytes[0] !== 0x50 || firstBytes[1] !== 0x4b) {
      throw new Error("Downloaded file is not a valid .zip building kit.");
    }

    fs.renameSync(tmpPath, finalPath);
    const kitName = decodeURIComponent(res.headers.get("x-rsdw-kit-name") || "") || kitId;
    return {
      ok: true,
      kitId: safeId,
      kitName,
      zipPath: finalPath,
      bytes: receivedBytes,
    };
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function testCoopEndpoint(host, port, timeoutMs = 4000) {
  const start = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${port}/coop/ping`, { signal: ctrl.signal });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return { ok: false, latencyMs: Date.now() - start, error: data?.error || `HTTP ${res.status}` };
    }
    return { ok: true, latencyMs: Date.now() - start, info: data };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - start, error: err?.name === "AbortError" ? "Connection timed out" : (err?.message || String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

function normalizePlacementRecord(rec = {}) {
  const uid = String(rec.uid || rec.id || crypto.randomUUID());
  const st = rec.state || {};
  return {
    uid,
    target_id: String(rec.target_id || ""),
    state: {
      x: Number(st.x) || 0,
      y: Number(st.y) || 0,
      z: Number(st.z) || 0,
      pitch: Number(st.pitch) || 0,
      yaw: Number(st.yaw) || 0,
      roll: Number(st.roll) || 0,
      scale_x: Number.isFinite(Number(st.scale_x)) && Number(st.scale_x) !== 0 ? Number(st.scale_x) : 1,
      scale_y: Number.isFinite(Number(st.scale_y)) && Number(st.scale_y) !== 0 ? Number(st.scale_y) : 1,
      scale_z: Number.isFinite(Number(st.scale_z)) && Number(st.scale_z) !== 0 ? Number(st.scale_z) : 1,
    },
    metadata: rec.metadata && typeof rec.metadata === "object" ? { ...rec.metadata } : {},
    hidden: Boolean(rec.hidden),
    ui_collection_id: String(rec.ui_collection_id || rec.uiCollectionId || ""),
    updatedBy: String(rec.updatedBy || ""),
  };
}

class CoopRoomState {
  constructor(initialSnapshot = null) {
    this.rev = 0;
    this.buildName = "Co-Op Build";
    this.anchorPieceId = 0;
    this.placements = new Map(); // uid -> placementRecord
    this.uiCollections = [];
    this.locks = new Map(); // uid -> { peerId, name, color }
    this.chat = [];
    if (initialSnapshot) this.loadSnapshot(initialSnapshot);
  }

  loadSnapshot(snap = {}) {
    this.placements.clear();
    this.locks.clear();
    this.buildName = String(snap.build_name || snap.buildName || this.buildName || "Co-Op Build");
    this.anchorPieceId = Number(snap.anchor_piece_id || snap.anchorPieceId || 0);
    this.uiCollections = Array.isArray(snap.ui_collections || snap.uiCollections)
      ? (snap.ui_collections || snap.uiCollections).map((c, idx) => ({
          id: String(c.id || `col_${idx + 1}`),
          name: String(c.name || `Group ${idx + 1}`),
          order: Number.isFinite(Number(c.order)) ? Number(c.order) : idx,
          collapsed: Boolean(c.collapsed),
        }))
      : [];
    for (const row of snap.placements || []) {
      if (!row?.target_id) continue;
      const norm = normalizePlacementRecord(row);
      this.placements.set(norm.uid, norm);
    }
    this.rev += 1;
  }

  exportSnapshot() {
    return {
      rev: this.rev,
      build_name: this.buildName,
      anchor_piece_id: this.anchorPieceId,
      ui_collections: this.uiCollections.map((c) => ({ ...c })),
      placements: Array.from(this.placements.values()),
    };
  }

  setPeerSelection(peer, selectedUids = []) {
    // Clear previous locks owned by this peer
    for (const [uid, lock] of this.locks.entries()) {
      if (lock.peerId === peer.peerId) this.locks.delete(uid);
    }
    const clean = [];
    for (const raw of Array.isArray(selectedUids) ? selectedUids.slice(0, 200) : []) {
      const uid = String(raw || "");
      if (!uid || !this.placements.has(uid)) continue;
      clean.push(uid);
      if (!this.locks.has(uid)) {
        this.locks.set(uid, { peerId: peer.peerId, name: peer.name, color: peer.color });
      }
    }
    peer.selectedUids = clean;
    return this.getLocksObject();
  }

  clearPeerLocks(peerId) {
    for (const [uid, lock] of this.locks.entries()) {
      if (lock.peerId === peerId) this.locks.delete(uid);
    }
    return this.getLocksObject();
  }

  getLocksObject() {
    const obj = {};
    for (const [uid, lock] of this.locks.entries()) obj[uid] = lock;
    return obj;
  }

  pushChat(entry) {
    this.chat.push(entry);
    if (this.chat.length > 80) this.chat.splice(0, this.chat.length - 80);
  }

  applyOp(op, actor = { peerId: "host", name: "Host", role: "host" }) {
    if (!op || typeof op !== "object") return { ok: false, error: "Invalid op payload" };
    if (actor.role === "spectator") {
      return { ok: false, error: "Spectators have read-only access in this room." };
    }

    const applySingle = (item) => {
      const kind = String(item?.kind || "");
      if (kind === "add") {
        if (!item.record?.target_id) return false;
        const norm = normalizePlacementRecord({ ...item.record, updatedBy: actor.name || "" });
        this.placements.set(norm.uid, norm);
        return true;
      }
      if (kind === "update") {
        const uid = String(item.uid || item.record?.uid || "");
        const prev = this.placements.get(uid);
        if (!prev) {
          if (item.record?.target_id) {
            const norm = normalizePlacementRecord({ ...item.record, uid, updatedBy: actor.name || "" });
            this.placements.set(norm.uid, norm);
            return true;
          }
          return false;
        }
        const next = normalizePlacementRecord({
          ...prev,
          ...(item.record || {}),
          uid,
          target_id: item.record?.target_id || prev.target_id,
          state: { ...prev.state, ...(item.state || item.record?.state || {}) },
          metadata: item.metadata || item.record?.metadata ? { ...prev.metadata, ...(item.metadata || item.record?.metadata) } : prev.metadata,
          hidden: item.hidden !== undefined ? Boolean(item.hidden) : (item.record?.hidden !== undefined ? Boolean(item.record.hidden) : prev.hidden),
          ui_collection_id:
            item.ui_collection_id !== undefined
              ? String(item.ui_collection_id)
              : (item.record?.ui_collection_id !== undefined ? String(item.record.ui_collection_id) : prev.ui_collection_id),
          updatedBy: actor.name || prev.updatedBy,
        });
        this.placements.set(uid, next);
        return true;
      }
      if (kind === "remove") {
        const uid = String(item.uid || "");
        if (!uid) return false;
        this.locks.delete(uid);
        return this.placements.delete(uid);
      }
      return false;
    };

    const kind = String(op.kind || "");
    if (kind === "add" || kind === "update" || kind === "remove") {
      applySingle(op);
      this.rev += 1;
      return { ok: true, rev: this.rev };
    }
    if (kind === "batch" && Array.isArray(op.ops)) {
      for (const sub of op.ops) applySingle(sub);
      this.rev += 1;
      return { ok: true, rev: this.rev };
    }
    if (kind === "collections" && Array.isArray(op.ui_collections)) {
      this.uiCollections = op.ui_collections.map((c, idx) => ({
        id: String(c.id || `col_${idx + 1}`),
        name: String(c.name || `Group ${idx + 1}`),
        order: Number.isFinite(Number(c.order)) ? Number(c.order) : idx,
        collapsed: Boolean(c.collapsed),
      }));
      this.rev += 1;
      return { ok: true, rev: this.rev };
    }
    if (kind === "rename") {
      this.buildName = String(op.build_name || "Co-Op Build").slice(0, 120);
      this.rev += 1;
      return { ok: true, rev: this.rev };
    }
    if (kind === "replace_snapshot" && op.snapshot) {
      this.loadSnapshot(op.snapshot);
      return { ok: true, rev: this.rev };
    }
    return { ok: false, error: `Unsupported Co-Op op kind: ${kind}` };
  }
}

function sendHttpJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(buf);
}

function readHttpBodyJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const s = Buffer.concat(chunks).toString("utf8").trim();
        resolve(s ? JSON.parse(s) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

const ASSET_MIMES = {
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
};

class CoopHostServer extends EventEmitter {
  constructor({
    roomName = "RSDW Co-Op Build",
    hostName = "Host",
    port = DEFAULT_COOP_PORT,
    bindHost = "0.0.0.0",
    pin = "",
    maxPlayers = 8,
    defaultRole = "builder",
    lanBroadcast = true,
    lanDiscoveryPort = DEFAULT_LAN_DISCOVERY_PORT,
    appDataRoot = "",
    appVersion = "1.0.13",
    allowedKitIds = null,
    allowKitZipSync = true,
    initialSnapshot = null,
    headless = false,
    autosavePath = "",
    autosaveIntervalMs = 30000,
  } = {}) {
    super();
    this.roomId = crypto.randomUUID();
    this.roomName = String(roomName || "RSDW Co-Op Build").trim().slice(0, 64);
    this.hostName = String(hostName || "Host").trim().slice(0, 40);
    this.port = Number(port) || DEFAULT_COOP_PORT;
    this.bindHost = bindHost || "0.0.0.0";
    this.pin = String(pin || "").trim();
    this.maxPlayers = Math.max(2, Math.min(32, Number(maxPlayers) || 8));
    this.defaultRole = defaultRole === "spectator" ? "spectator" : "builder";
    this.lanBroadcast = Boolean(lanBroadcast);
    this.lanDiscoveryPort = Number(lanDiscoveryPort) || DEFAULT_LAN_DISCOVERY_PORT;
    this.appDataRoot = appDataRoot || "";
    this.appVersion = appVersion || "1.0.13";
    this.allowedKitIds = Array.isArray(allowedKitIds) ? allowedKitIds.map((x) => String(x || "").trim()).filter(Boolean) : null;
    this.allowKitZipSync = allowKitZipSync !== false;
    this.headless = Boolean(headless);
    this.autosavePath = autosavePath || "";
    this.autosaveIntervalMs = Math.max(5000, Number(autosaveIntervalMs) || 30000);

    this.state = new CoopRoomState(initialSnapshot);
    this.peers = new Map(); // peerId -> { peerId, name, color, role, isHost, socket, parser, camera, cursor, selectedUids, joinedAt }
    this.pendingTokens = new Map(); // token -> { name, role, color, createdAt }
    this.colorSeq = 0;

    // Add local host participant unless running headless dedicated server
    if (!this.headless) {
      this.hostPeer = {
        peerId: "host",
        name: this.hostName,
        color: pickPeerColor(this.colorSeq++),
        role: "host",
        isHost: true,
        camera: null,
        cursor: null,
        selectedUids: [],
        joinedAt: Date.now(),
      };
      this.peers.set("host", this.hostPeer);
    } else {
      this.hostPeer = null;
    }

    this.server = null;
    this.lanSocket = null;
    this.lanTimer = null;
    this.pingTimer = null;
    this.autosaveTimer = null;
    this.lastSavedRev = this.state.rev;
  }

  getPublicPeerList() {
    const out = [];
    for (const p of this.peers.values()) {
      out.push({
        peerId: p.peerId,
        name: p.name,
        color: p.color,
        role: p.role,
        isHost: Boolean(p.isHost),
        camera: p.camera || null,
        cursor: p.cursor || null,
        selectedUids: p.selectedUids || [],
      });
    }
    return out;
  }

  getRoomModManifests({ includePaths = false } = {}) {
    if (!this.appDataRoot) return [];
    const allowSet = Array.isArray(this.allowedKitIds)
      ? new Set(this.allowedKitIds.map((x) => String(x).toLowerCase()))
      : null;
    const byId = new Map();
    try {
      const installed = listInstalledKits(this.appDataRoot) || [];
      for (const k of installed) {
        if (!k?.kit_id) continue;
        const idLower = String(k.kit_id).toLowerCase();
        if (allowSet ? !allowSet.has(idLower) : k.enabled === false) continue;
        const nxUrl = k.nexus?.url || k.nexus_url || (k.nexus?.modId || k.nexus_mod_id ? `https://www.nexusmods.com/runescapedragonwilds/mods/${k.nexus?.modId || k.nexus_mod_id}` : "");
        byId.set(idLower, {
          kit_id: k.kit_id,
          kit_name: k.kit_name || k.kit_id,
          version: k.version || "1.0.0",
          author: k.author || "",
          piece_count: Number(k.piece_count || 0),
          nexus_mod_id: Number(k.nexus?.modId || k.nexus_mod_id || 0) || null,
          nexus_url: nxUrl,
          curseforge_url: k.curseforge?.url || k.curseforge_url || "",
          can_sync_zip: Boolean(this.allowKitZipSync),
          is_dropin_zip: false,
          ...(includePaths ? { zip_path: "" } : {}),
        });
      }
    } catch {}
    try {
      const dropins = loadDropInZipKits({ appDataRoot: this.appDataRoot, includeGameInstall: false }) || {};
      for (const k of dropins.kits || []) {
        if (!k?.kit_id) continue;
        const idLower = String(k.kit_id).toLowerCase();
        if (byId.has(idLower)) continue;
        if (allowSet ? !allowSet.has(idLower) : k.enabled === false) continue;
        const nxUrl = k.nexus?.url || k.nexus_url || (k.nexus?.modId || k.nexus_mod_id ? `https://www.nexusmods.com/runescapedragonwilds/mods/${k.nexus?.modId || k.nexus_mod_id}` : "");
        byId.set(idLower, {
          kit_id: k.kit_id,
          kit_name: k.kit_name || k.kit_id,
          version: k.version || "1.0.0",
          author: k.author || "",
          piece_count: Number(k.piece_count || 0),
          nexus_mod_id: Number(k.nexus?.modId || k.nexus_mod_id || 0) || null,
          nexus_url: nxUrl,
          curseforge_url: k.curseforge?.url || k.curseforge_url || "",
          can_sync_zip: Boolean(this.allowKitZipSync && k.zip_path && fs.existsSync(k.zip_path)),
          is_dropin_zip: true,
          ...(includePaths ? { zip_path: k.zip_path || "" } : {}),
        });
      }
    } catch {}
    return Array.from(byId.values());
  }

  setAllowedKits(kitIds, { allowKitZipSync = null } = {}) {
    this.allowedKitIds = Array.isArray(kitIds) ? kitIds.map((x) => String(x || "").trim()).filter(Boolean) : null;
    if (typeof allowKitZipSync === "boolean") this.allowKitZipSync = allowKitZipSync;
    const summary = this.getRoomSummary();
    this.broadcast({ type: "room_mods_updated", roomMods: summary.roomMods, allowKitZipSync: summary.allowKitZipSync });
    this.emit("event", { type: "room_mods_updated", roomMods: summary.roomMods, allowKitZipSync: summary.allowKitZipSync });
    return summary;
  }

  ensureCachedKitZip(kitId) {
    if (!this.allowKitZipSync) throw new Error("Host has disabled building kit .zip sync for this Project Room.");
    const mods = this.getRoomModManifests({ includePaths: true });
    const wanted = mods.find((m) => String(m.kit_id).toLowerCase() === String(kitId || "").toLowerCase());
    if (!wanted) throw new Error(`Mod kit "${kitId}" is not enabled in this Project Room.`);
    if (wanted.is_dropin_zip && wanted.zip_path && fs.existsSync(wanted.zip_path)) {
      return { zipPath: wanted.zip_path, kit: wanted };
    }
    const safeId = slugifyId(wanted.kit_id);
    const safeVer = String(wanted.version || "1.0.0").replace(/[^a-zA-Z0-9._-]+/g, "_");
    const cacheDir = path.join(this.appDataRoot, "staging", "coop-kit-zips");
    fs.mkdirSync(cacheDir, { recursive: true });
    const outZipPath = path.join(cacheDir, `${safeId}-${safeVer}.rsdwbuilder.zip`);
    const manifestPath = path.join(this.appDataRoot, "mods", safeId, "manifest.json");
    let needsBuild = !fs.existsSync(outZipPath);
    if (!needsBuild && fs.existsSync(manifestPath)) {
      try {
        if (fs.statSync(manifestPath).mtimeMs > fs.statSync(outZipPath).mtimeMs) needsBuild = true;
      } catch {}
    }
    if (needsBuild) {
      exportKitZip(wanted.kit_id, outZipPath, this.appDataRoot);
    }
    return { zipPath: outZipPath, kit: wanted };
  }

  broadcastKitZipOffer(kitIds = null) {
    if (!this.allowKitZipSync) return { ok: false, error: "Kit .zip sync is disabled for this room." };
    const mods = this.getRoomModManifests();
    const chosen = Array.isArray(kitIds) && kitIds.length
      ? mods.filter((m) => kitIds.some((id) => String(id).toLowerCase() === String(m.kit_id).toLowerCase()))
      : mods;
    if (!chosen.length) return { ok: false, error: "No mod kits enabled in this Project Room to broadcast." };
    const offer = {
      type: "kit_zip_broadcast",
      fromName: this.hostName,
      roomName: this.roomName,
      kits: chosen,
      ts: Date.now(),
    };
    this.broadcast(offer);
    return { ok: true, count: chosen.length, kits: chosen };
  }

  getRoomSummary() {
    const roomMods = this.getRoomModManifests();
    return {
      ok: true,
      service: "rsdw-coop",
      roomId: this.roomId,
      roomName: this.roomName,
      hostName: this.hostName,
      buildName: this.state.buildName,
      pieceCount: this.state.placements.size,
      rev: this.state.rev,
      port: this.port,
      playerCount: this.peers.size,
      maxPlayers: this.maxPlayers,
      hasPin: Boolean(this.pin),
      defaultRole: this.defaultRole,
      headless: this.headless,
      allowKitZipSync: Boolean(this.allowKitZipSync),
      roomMods,
      moddedKitCount: roomMods.length,
      appVersion: this.appVersion,
    };
  }

  buildStreamableKitsPayload() {
    if (!this.appDataRoot) return { kits: [], targets: [], snaps: {} };
    try {
      const merged = loadMergedModCatalog(this.appDataRoot);
      const allowSet = Array.isArray(this.allowedKitIds)
        ? new Set(this.allowedKitIds.map((x) => String(x).toLowerCase()))
        : null;
      const enabledKits = (merged?.kits || []).filter((k) => {
        if (!k?.kit_id || k.is_dropin_zip) return false;
        return allowSet ? allowSet.has(String(k.kit_id).toLowerCase()) : k.enabled !== false;
      });
      const enabledIds = new Set(enabledKits.map((k) => k.kit_id));
      const rewrite = (url) => {
        if (!url || typeof url !== "string") return url;
        if (url.startsWith("/mods/")) return "/coop-remote/" + url.slice(6);
        return url;
      };
      const targets = (merged?.targets || [])
        .filter((t) => t.mod_kit_id && enabledIds.has(t.mod_kit_id))
        .map((t) => ({
          ...t,
          gltf_url: rewrite(t.gltf_url),
          icon_url: rewrite(t.icon_url),
          mod_icon_url: rewrite(t.mod_icon_url),
          components: Array.isArray(t.components)
            ? t.components.map((c) => ({
                ...c,
                mod_model_url: rewrite(c.mod_model_url),
              }))
            : t.components,
          coop_streamed: true,
        }));
      return {
        kits: enabledKits.map((k) => ({
          kit_id: k.kit_id,
          kit_name: k.kit_name,
          version: k.version || "1.0.0",
          author: k.author || "",
          piece_count: k.piece_count || 0,
        })),
        targets,
        snaps: merged?.snaps || {},
      };
    } catch {
      return { kits: [], targets: [], snaps: {} };
    }
  }

  sendToPeer(peer, msgObj) {
    if (!peer?.socket || peer.socket.destroyed || !peer.socket.writable) return;
    try {
      const frame = encodeWsFrame(JSON.stringify(msgObj), { opcode: 0x1, mask: false });
      peer.socket.write(frame);
    } catch {}
  }

  broadcast(msgObj, { exceptPeerId = "" } = {}) {
    const frame = encodeWsFrame(JSON.stringify(msgObj), { opcode: 0x1, mask: false });
    for (const peer of this.peers.values()) {
      if (peer.isHost || !peer.socket || peer.peerId === exceptPeerId) continue;
      if (peer.socket.destroyed || !peer.socket.writable) continue;
      try {
        peer.socket.write(frame);
      } catch {}
    }
  }

  handleHttpRequest(req, res) {
    const parsed = new URL(req.url || "/", `http://127.0.0.1:${this.port}`);
    const pathname = parsed.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && (pathname === "/coop/ping" || pathname === "/coop/info")) {
      sendHttpJson(res, 200, this.getRoomSummary());
      return;
    }

    if (req.method === "POST" && pathname === "/coop/auth") {
      readHttpBodyJson(req)
        .then((body) => {
          if (this.peers.size >= this.maxPlayers) {
            sendHttpJson(res, 403, { ok: false, error: `Room is full (${this.peers.size}/${this.maxPlayers}).` });
            return;
          }
          if (!verifyPinSafe(this.pin, body?.pin || "")) {
            sendHttpJson(res, 403, { ok: false, error: "Incorrect Room PIN." });
            return;
          }
          const name = String(body?.name || "Builder").trim().slice(0, 40) || "Builder";
          const token = crypto.randomBytes(24).toString("hex");
          const color = String(body?.color || "").match(/^#[0-9a-f]{6}$/i)
            ? body.color
            : pickPeerColor(this.colorSeq++);
          this.pendingTokens.set(token, {
            name,
            color,
            role: this.defaultRole,
            createdAt: Date.now(),
          });
          // Prune tokens older than 5 minutes
          const cutoff = Date.now() - 5 * 60 * 1000;
          for (const [tk, info] of this.pendingTokens.entries()) {
            if (info.createdAt < cutoff && !this.isActiveToken(tk)) this.pendingTokens.delete(tk);
          }
          sendHttpJson(res, 200, {
            ok: true,
            token,
            room: this.getRoomSummary(),
          });
        })
        .catch((err) => sendHttpJson(res, 400, { ok: false, error: err?.message || "Invalid auth request" }));
      return;
    }

    const token = parsed.searchParams.get("token") || "";
    const authed = Boolean(token && (this.pendingTokens.has(token) || this.isActiveToken(token)));

    if (req.method === "POST" && pathname === "/coop/kit-zip") {
      readHttpBodyJson(req)
        .then((body) => {
          if (!this.allowKitZipSync) {
            sendHttpJson(res, 403, { ok: false, error: "Host has disabled building kit .zip sync." });
            return;
          }
          const reqToken = String(body?.token || token || "");
          const tokenOk = Boolean(reqToken && (this.pendingTokens.has(reqToken) || this.isActiveToken(reqToken)));
          const pinOk = verifyPinSafe(this.pin, body?.pin || "");
          if (!tokenOk && !pinOk) {
            sendHttpJson(res, 403, { ok: false, error: "Incorrect Room PIN for kit sync." });
            return;
          }
          const kitId = String(body?.kitId || "").trim();
          if (!kitId) {
            sendHttpJson(res, 400, { ok: false, error: "kitId is required." });
            return;
          }
          const { zipPath, kit } = this.ensureCachedKitZip(kitId);
          const stat = fs.statSync(zipPath);
          res.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Length": stat.size,
            "Content-Disposition": `attachment; filename="${slugifyId(kit.kit_id)}.rsdwbuilder.zip"`,
            "X-RSDW-Kit-Id": kit.kit_id,
            "X-RSDW-Kit-Name": encodeURIComponent(kit.kit_name || kit.kit_id),
          });
          const rs = fs.createReadStream(zipPath);
          rs.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
          rs.pipe(res);
        })
        .catch((err) => sendHttpJson(res, 400, { ok: false, error: err?.message || "Could not prepare kit .zip" }));
      return;
    }

    if (req.method === "GET" && pathname === "/coop/kits") {
      if (!authed) {
        sendHttpJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      sendHttpJson(res, 200, { ok: true, ...this.buildStreamableKitsPayload() });
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/coop/mod-asset/")) {
      if (!authed) {
        sendHttpJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      if (!this.appDataRoot) {
        res.writeHead(404);
        res.end("No mods directory");
        return;
      }
      const rel = decodeURIComponent(pathname.slice("/coop/mod-asset/".length));
      const modsRoot = path.join(this.appDataRoot, "mods");
      let target = "";
      try {
        target = safeJoinInside(modsRoot, rel);
      } catch {
        res.writeHead(400);
        res.end("Invalid path");
        return;
      }
      if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        res.writeHead(404);
        res.end("Asset not found");
        return;
      }
      const ext = path.extname(target).toLowerCase();
      const mime = ASSET_MIMES[ext];
      if (!mime) {
        res.writeHead(403);
        res.end("File type not streamable");
        return;
      }
      const stat = fs.statSync(target);
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": stat.size,
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      fs.createReadStream(target).pipe(res);
      return;
    }

    sendHttpJson(res, 404, { ok: false, error: "Not found" });
  }

  isActiveToken(token) {
    if (!token) return false;
    for (const p of this.peers.values()) {
      if (p.token === token) return true;
    }
    return false;
  }

  handleUpgrade(req, socket, head) {
    const parsed = new URL(req.url || "/", `http://127.0.0.1:${this.port}`);
    if (parsed.pathname !== "/coop/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = parsed.searchParams.get("token") || "";
    const pending = this.pendingTokens.get(token);
    if (!pending) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (this.peers.size >= this.maxPlayers) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = wsAcceptKey(key);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.setNoDelay(true);

    const peerId = crypto.randomUUID();
    const peer = {
      peerId,
      token,
      name: pending.name,
      color: pending.color,
      role: pending.role,
      isHost: false,
      socket,
      camera: null,
      cursor: null,
      selectedUids: [],
      joinedAt: Date.now(),
      lastPongAt: Date.now(),
    };
    this.peers.set(peerId, peer);

    const parser = new WsFrameParser(
      ({ opcode, payload }) => {
        if (opcode === 0x8) {
          this.removePeer(peerId, "disconnected");
          return;
        }
        if (opcode === 0x9) {
          try { socket.write(encodeWsFrame(payload, { opcode: 0xA, mask: false })); } catch {}
          return;
        }
        if (opcode === 0xA) {
          peer.lastPongAt = Date.now();
          return;
        }
        if (opcode === 0x1) {
          let msg = null;
          try { msg = JSON.parse(payload.toString("utf8")); } catch { return; }
          this.handlePeerMessage(peer, msg);
        }
      },
      () => this.removePeer(peerId, "protocol_error")
    );
    peer.parser = parser;

    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("close", () => this.removePeer(peerId, "closed"));
    socket.on("error", () => this.removePeer(peerId, "error"));

    // Send full initial welcome + authoritative snapshot
    const kitsPayload = this.buildStreamableKitsPayload();
    this.sendToPeer(peer, {
      type: "welcome",
      self: { peerId: peer.peerId, name: peer.name, color: peer.color, role: peer.role, isHost: false },
      room: this.getRoomSummary(),
      snapshot: this.state.exportSnapshot(),
      peers: this.getPublicPeerList(),
      locks: this.state.getLocksObject(),
      chat: this.state.chat,
      hostKitsCount: kitsPayload.kits.length,
    });

    const joinChat = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      system: true,
      text: `${peer.name} joined the session (${peer.role}).`,
    };
    this.state.pushChat(joinChat);
    const peerPublic = {
      peerId: peer.peerId,
      name: peer.name,
      color: peer.color,
      role: peer.role,
      isHost: false,
      camera: null,
      cursor: null,
      selectedUids: [],
    };
    this.broadcast({ type: "peer_joined", peer: peerPublic, chat: joinChat }, { exceptPeerId: peerId });
    this.emit("event", { type: "peer_joined", peer: peerPublic, peers: this.getPublicPeerList(), chat: joinChat });
    if (head && head.length) parser.push(head);
  }

  handlePeerMessage(peer, msg) {
    if (!msg || typeof msg !== "object") return;
    const type = String(msg.type || "");

    if (type === "op") {
      const res = this.state.applyOp(msg.op, peer);
      if (!res.ok) {
        this.sendToPeer(peer, { type: "error", opId: msg.opId || "", error: res.error });
        return;
      }
      this.sendToPeer(peer, { type: "op_ack", opId: msg.opId || "", rev: res.rev });
      const outMsg = {
        type: "op",
        rev: res.rev,
        fromPeerId: peer.peerId,
        fromName: peer.name,
        fromColor: peer.color,
        op: msg.op,
      };
      this.broadcast(outMsg, { exceptPeerId: peer.peerId });
      this.emit("event", outMsg);
      return;
    }

    if (type === "presence") {
      peer.camera = msg.camera || null;
      peer.cursor = msg.cursor || null;
      const outMsg = {
        type: "presence",
        peerId: peer.peerId,
        name: peer.name,
        color: peer.color,
        camera: peer.camera,
        cursor: peer.cursor,
      };
      this.broadcast(outMsg, { exceptPeerId: peer.peerId });
      this.emit("event", outMsg);
      return;
    }

    if (type === "peer_color") {
      const cleanHex = String(msg.color || "").trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(cleanHex)) return;
      peer.color = cleanHex;
      for (const lock of this.state.locks.values()) {
        if (lock.peerId === peer.peerId) lock.color = cleanHex;
      }
      const outMsg = {
        type: "peer_color",
        peerId: peer.peerId,
        color: cleanHex,
        peers: this.getPublicPeerList(),
        locks: this.state.getLocksObject(),
      };
      this.broadcast(outMsg);
      this.emit("event", outMsg);
      return;
    }

    if (type === "selection") {
      const locks = this.state.setPeerSelection(peer, msg.selectedUids || []);
      const outMsg = { type: "locks", locks, peerId: peer.peerId, selectedUids: peer.selectedUids };
      this.broadcast(outMsg);
      this.emit("event", outMsg);
      return;
    }

    if (type === "chat") {
      const text = String(msg.text || "").trim().slice(0, 400);
      if (!text) return;
      const entry = {
        id: crypto.randomUUID(),
        ts: Date.now(),
        peerId: peer.peerId,
        name: peer.name,
        color: peer.color,
        text,
      };
      this.state.pushChat(entry);
      const outMsg = { type: "chat", entry };
      this.broadcast(outMsg);
      this.emit("event", outMsg);
      return;
    }

    if (type === "ping_loc" && msg.position) {
      const ping = {
        id: crypto.randomUUID(),
        ts: Date.now(),
        peerId: peer.peerId,
        name: peer.name,
        color: peer.color,
        position: {
          x: Number(msg.position.x) || 0,
          y: Number(msg.position.y) || 0,
          z: Number(msg.position.z) || 0,
        },
        label: String(msg.label || `${peer.name} pinged here`).slice(0, 80),
      };
      const outMsg = { type: "ping_loc", ping };
      this.broadcast(outMsg);
      this.emit("event", outMsg);
    }
  }

  removePeer(peerId, reason = "left") {
    const peer = this.peers.get(peerId);
    if (!peer || peer.isHost) return;
    this.peers.delete(peerId);
    if (peer.token) this.pendingTokens.delete(peer.token);
    try { peer.socket?.destroy(); } catch {}
    const locks = this.state.clearPeerLocks(peerId);
    const leftChat = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      system: true,
      text: `${peer.name} left the session${reason === "kicked" ? " (removed by host)" : ""}.`,
    };
    this.state.pushChat(leftChat);
    const outMsg = { type: "peer_left", peerId, name: peer.name, reason, locks, peers: this.getPublicPeerList(), chat: leftChat };
    this.broadcast(outMsg);
    this.emit("event", outMsg);
  }

  kickPeer(peerId, reason = "Removed by host") {
    const peer = this.peers.get(peerId);
    if (!peer || peer.isHost) return false;
    this.sendToPeer(peer, { type: "kicked", reason });
    try { peer.socket?.write(encodeWsFrame(Buffer.alloc(0), { opcode: 0x8, mask: false })); } catch {}
    this.removePeer(peerId, "kicked");
    return true;
  }

  setPeerRole(peerId, nextRole) {
    const peer = this.peers.get(peerId);
    if (!peer || peer.isHost) return false;
    const role = nextRole === "spectator" ? "spectator" : "builder";
    peer.role = role;
    const note = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      system: true,
      text: `${peer.name} is now a ${role}.`,
    };
    this.state.pushChat(note);
    const outMsg = { type: "peer_role", peerId, role, peers: this.getPublicPeerList(), chat: note };
    this.broadcast(outMsg);
    this.emit("event", outMsg);
    return true;
  }

  // Host-local mutations (applied synchronously in-process and broadcast to all guests!)
  applyHostOp(op) {
    const actor = this.hostPeer || { peerId: "host", name: this.hostName, color: "#e6c278", role: "host" };
    const res = this.state.applyOp(op, actor);
    if (!res.ok) return res;
    this.broadcast({
      type: "op",
      rev: res.rev,
      fromPeerId: actor.peerId,
      fromName: actor.name,
      fromColor: actor.color,
      op,
    });
    return res;
  }

  updateHostPresence({ camera = null, cursor = null } = {}) {
    if (!this.hostPeer) return;
    this.hostPeer.camera = camera;
    this.hostPeer.cursor = cursor;
    this.broadcast({
      type: "presence",
      peerId: this.hostPeer.peerId,
      name: this.hostPeer.name,
      color: this.hostPeer.color,
      camera,
      cursor,
    });
  }

  setHostColor(color) {
    if (!this.hostPeer) return false;
    const cleanHex = String(color || "").trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(cleanHex)) return false;
    this.hostPeer.color = cleanHex;
    for (const lock of this.state.locks.values()) {
      if (lock.peerId === this.hostPeer.peerId) lock.color = cleanHex;
    }
    const outMsg = {
      type: "peer_color",
      peerId: this.hostPeer.peerId,
      color: cleanHex,
      peers: this.getPublicPeerList(),
      locks: this.state.getLocksObject(),
    };
    this.broadcast(outMsg);
    this.emit("event", outMsg);
    return true;
  }

  updateHostSelection(selectedUids = []) {
    if (!this.hostPeer) return;
    const locks = this.state.setPeerSelection(this.hostPeer, selectedUids);
    this.broadcast({ type: "locks", locks, peerId: this.hostPeer.peerId, selectedUids: this.hostPeer.selectedUids });
  }

  sendHostChat(text) {
    const clean = String(text || "").trim().slice(0, 400);
    if (!clean) return null;
    const actor = this.hostPeer || { peerId: "host", name: this.hostName, color: "#e6c278" };
    const entry = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      peerId: actor.peerId,
      name: actor.name,
      color: actor.color,
      text: clean,
    };
    this.state.pushChat(entry);
    const outMsg = { type: "chat", entry };
    this.broadcast(outMsg);
    this.emit("event", outMsg);
    return entry;
  }

  sendHostPing(position, label = "") {
    if (!position) return null;
    const actor = this.hostPeer || { peerId: "host", name: this.hostName, color: "#e6c278" };
    const ping = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      peerId: actor.peerId,
      name: actor.name,
      color: actor.color,
      position: { x: Number(position.x) || 0, y: Number(position.y) || 0, z: Number(position.z) || 0 },
      label: String(label || `${actor.name} pinged here`).slice(0, 80),
    };
    const outMsg = { type: "ping_loc", ping };
    this.broadcast(outMsg);
    this.emit("event", outMsg);
    return ping;
  }

  saveSnapshotToDisk() {
    if (!this.autosavePath) return false;
    try {
      const dir = path.dirname(this.autosavePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.autosavePath}.tmp`;
      const payload = {
        schema: "RSDWBaseBuilder.CoopRoomSave.v1",
        saved_at: new Date().toISOString(),
        room: this.getRoomSummary(),
        snapshot: this.state.exportSnapshot(),
      };
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, this.autosavePath);
      this.lastSavedRev = this.state.rev;
      return true;
    } catch {
      return false;
    }
  }

  startLanBeacon() {
    if (!this.lanBroadcast || this.lanSocket) return;
    try {
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {});
      sock.bind(0, () => {
        try { sock.setBroadcast(true); } catch {}
        try { sock.setMulticastTTL(2); } catch {}
        const emitBeacon = () => {
          if (!this.lanSocket) return;
          const summary = this.getRoomSummary();
          const compactMods = (summary.roomMods || []).slice(0, 8).map((m) => ({
            kit_id: m.kit_id,
            kit_name: m.kit_name,
            version: m.version,
            nexus_url: m.nexus_url || "",
          }));
          const payload = Buffer.from(
            JSON.stringify({
              magic: "RSDW_COOP_V1",
              ...summary,
              roomMods: compactMods,
              hostname: os.hostname(),
              lanIps: getLocalLanAddresses().map((x) => x.address),
              ts: Date.now(),
            }),
            "utf8"
          );
          sendUdpMultiTarget(sock, payload, this.lanDiscoveryPort);
        };
        emitBeacon();
        this.lanTimer = setInterval(emitBeacon, 2500);
        this.lanTimer.unref?.();
      });
      this.lanSocket = sock;
    } catch {}
  }

  async start() {
    if (this.server) return this.getRoomSummary();
    this.server = http.createServer((req, res) => this.handleHttpRequest(req, res));
    this.server.on("upgrade", (req, socket, head) => this.handleUpgrade(req, socket, head));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, this.bindHost, () => {
        const addr = this.server.address();
        if (addr && typeof addr === "object") this.port = addr.port;
        resolve();
      });
    });

    if (this.lanBroadcast) this.startLanBeacon();

    this.pingTimer = setInterval(() => {
      const now = Date.now();
      const pingFrame = encodeWsFrame(Buffer.from("hb"), { opcode: 0x9, mask: false });
      for (const peer of Array.from(this.peers.values())) {
        if (peer.isHost || !peer.socket) continue;
        if (now - (peer.lastPongAt || now) > 45000) {
          this.removePeer(peer.peerId, "timeout");
          continue;
        }
        try { peer.socket.write(pingFrame); } catch {}
      }
    }, 15000);
    this.pingTimer.unref?.();

    if (this.autosavePath) {
      this.autosaveTimer = setInterval(() => {
        if (this.state.rev !== this.lastSavedRev) this.saveSnapshotToDisk();
      }, this.autosaveIntervalMs);
      this.autosaveTimer.unref?.();
    }

    return this.getRoomSummary();
  }

  async stop() {
    if (this.autosavePath && this.state.rev !== this.lastSavedRev) {
      this.saveSnapshotToDisk();
    }
    if (this.autosaveTimer) { clearInterval(this.autosaveTimer); this.autosaveTimer = null; }
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.lanTimer) { clearInterval(this.lanTimer); this.lanTimer = null; }
    if (this.lanSocket) {
      try { this.lanSocket.close(); } catch {}
      this.lanSocket = null;
    }
    for (const peer of Array.from(this.peers.values())) {
      if (peer.isHost) continue;
      this.sendToPeer(peer, { type: "host_closed", reason: "Host ended the Co-Op session." });
      try { peer.socket?.destroy(); } catch {}
    }
    this.peers.clear();
    this.pendingTokens.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      try { srv.closeIdleConnections?.(); } catch {}
      try { srv.closeAllConnections?.(); } catch {}
      await new Promise((resolve) => srv.close(() => resolve()));
    }
  }
}

class CoopLanScanner extends EventEmitter {
  constructor({ discoveryPort = DEFAULT_LAN_DISCOVERY_PORT } = {}) {
    super();
    this.discoveryPort = Number(discoveryPort) || DEFAULT_LAN_DISCOVERY_PORT;
    this.rooms = new Map();
    this.socket = null;
    this.pruneTimer = null;
  }

  getRooms() {
    return Array.from(this.rooms.values()).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  start() {
    if (this.socket) return this.getRooms();
    try {
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {});
      sock.on("message", (msg, rinfo) => {
        let data = null;
        try { data = JSON.parse(msg.toString("utf8")); } catch { return; }
        if (!data || data.magic !== "RSDW_COOP_V1" || !data.roomId) return;
        const hostIp = rinfo?.address || (Array.isArray(data.lanIps) && data.lanIps[0]) || "127.0.0.1";
        this.rooms.set(data.roomId, {
          roomId: data.roomId,
          roomName: data.roomName || "Co-Op Room",
          hostName: data.hostName || "Host",
          buildName: data.buildName || "Build",
          pieceCount: Number(data.pieceCount || 0),
          playerCount: Number(data.playerCount || 1),
          maxPlayers: Number(data.maxPlayers || 8),
          hasPin: Boolean(data.hasPin),
          moddedKitCount: Number(data.moddedKitCount || 0),
          allowKitZipSync: Boolean(data.allowKitZipSync),
          roomMods: Array.isArray(data.roomMods) ? data.roomMods : [],
          host: hostIp,
          port: Number(data.port || DEFAULT_COOP_PORT),
          lastSeen: Date.now(),
        });
        this.emit("rooms", this.getRooms());
      });
      sock.bind(this.discoveryPort, "0.0.0.0", () => {
        try { sock.setBroadcast(true); } catch {}
        try { sock.setMulticastTTL(2); } catch {}
        try { sock.setMulticastLoopback(true); } catch {}
        for (const iface of getLocalLanAddresses()) {
          try { sock.addMembership(DEFAULT_LAN_MULTICAST_ADDR, iface.address); } catch {}
        }
        try { sock.addMembership(DEFAULT_LAN_MULTICAST_ADDR); } catch {}
      });
      this.socket = sock;
      this.pruneTimer = setInterval(() => {
        const cutoff = Date.now() - 8000;
        let changed = false;
        for (const [id, r] of this.rooms.entries()) {
          if (r.lastSeen < cutoff) {
            this.rooms.delete(id);
            changed = true;
          }
        }
        if (changed) this.emit("rooms", this.getRooms());
      }, 3000);
      this.pruneTimer.unref?.();
    } catch {}
    return this.getRooms();
  }

  stop() {
    if (this.pruneTimer) { clearInterval(this.pruneTimer); this.pruneTimer = null; }
    if (this.socket) {
      try { this.socket.close(); } catch {}
      this.socket = null;
    }
    this.rooms.clear();
  }
}

/**
 * Always-on LAN Presence & Radar Service.
 * Broadcasts & discovers ANY computer running RSDW Base Builder on the local network
 * (both idle/building PCs and active Co-Op hosts), responds instantly to active probes,
 * and delivers direct 1-click LAN Co-Op invites between open PCs.
 */
class CoopLanPresence extends EventEmitter {
  constructor({
    discoveryPort = DEFAULT_LAN_DISCOVERY_PORT,
    sendPort = 0,
    instanceId = "",
    hostname = "",
    builderName = "Builder",
    appVersion = "1.0.0",
    discoverable = true,
    beaconIntervalMs = 3500,
    pruneTimeoutMs = 11000,
    explicitTargets = null,
    getHostSummary = null,
  } = {}) {
    super();
    this.discoveryPort = Number(discoveryPort) || DEFAULT_LAN_DISCOVERY_PORT;
    this.sendPort = Number(sendPort) || this.discoveryPort;
    this.instanceId = instanceId || crypto.randomUUID();
    this.hostname = String(hostname || os.hostname() || "PC").slice(0, 64);
    this.builderName = String(builderName || "Builder").slice(0, 48);
    this.appVersion = String(appVersion || "1.0.0");
    this.discoverable = discoverable !== false;
    this.beaconIntervalMs = Math.max(500, Number(beaconIntervalMs) || 3500);
    this.pruneTimeoutMs = Math.max(2000, Number(pruneTimeoutMs) || 11000);
    this.explicitTargets = Array.isArray(explicitTargets) ? explicitTargets : null;
    this.getHostSummary = typeof getHostSummary === "function" ? getHostSummary : null;

    this.meta = { buildName: "", pieceCount: 0 };
    this.peers = new Map(); // instanceId -> peer info
    this.rooms = new Map(); // roomId -> room info
    this.socket = null;
    this.beaconTimer = null;
    this.pruneTimer = null;
    this.started = false;
  }

  getPeers() {
    return Array.from(this.peers.values()).sort((a, b) => {
      if (a.status === "hosting" && b.status !== "hosting") return -1;
      if (b.status === "hosting" && a.status !== "hosting") return 1;
      return (b.lastSeen || 0) - (a.lastSeen || 0);
    });
  }

  getRooms() {
    return Array.from(this.rooms.values()).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }

  getSnapshot() {
    return {
      instanceId: this.instanceId,
      hostname: this.hostname,
      discoverable: this.discoverable,
      peers: this.getPeers(),
      rooms: this.getRooms(),
    };
  }

  updateMeta({ builderName, buildName, pieceCount } = {}) {
    if (typeof builderName === "string" && builderName.trim()) {
      this.builderName = builderName.trim().slice(0, 48);
    }
    if (typeof buildName === "string") {
      this.meta.buildName = buildName.trim().slice(0, 80);
    }
    if (Number.isFinite(Number(pieceCount))) {
      this.meta.pieceCount = Math.max(0, Number(pieceCount));
    }
    if (this.started && this.discoverable) this.broadcastPresence();
  }

  setDiscoverable(enabled) {
    const next = Boolean(enabled);
    if (next === this.discoverable) return this.getSnapshot();
    this.discoverable = next;
    if (this.started) {
      if (this.discoverable) this.broadcastPresence();
      else this.broadcastBye();
    }
    this.emit("update", this.getSnapshot());
    return this.getSnapshot();
  }

  buildPresencePacket() {
    const hostSummary = this.getHostSummary ? this.getHostSummary() : null;
    return Buffer.from(
      JSON.stringify({
        magic: "RSDW_LAN_APP_V1",
        instanceId: this.instanceId,
        hostname: this.hostname,
        builderName: this.builderName,
        appVersion: this.appVersion,
        status: hostSummary ? "hosting" : "online",
        buildName: hostSummary?.buildName || this.meta.buildName || "",
        pieceCount: hostSummary ? Number(hostSummary.pieceCount || 0) : Number(this.meta.pieceCount || 0),
        room: hostSummary
          ? {
              roomId: hostSummary.roomId,
              roomName: hostSummary.roomName,
              port: hostSummary.port,
              hasPin: Boolean(hostSummary.hasPin),
              playerCount: Number(hostSummary.playerCount || 1),
              maxPlayers: Number(hostSummary.maxPlayers || 8),
              moddedKitCount: Number(hostSummary.moddedKitCount || 0),
              allowKitZipSync: Boolean(hostSummary.allowKitZipSync),
              roomMods: (hostSummary.roomMods || []).slice(0, 8).map((m) => ({
                kit_id: m.kit_id,
                kit_name: m.kit_name,
                version: m.version,
                nexus_url: m.nexus_url || "",
              })),
            }
          : null,
        lanIps: getLocalLanAddresses().map((x) => x.address),
        ts: Date.now(),
      }),
      "utf8"
    );
  }

  broadcastPresence(replyTarget = null) {
    if (!this.socket || !this.discoverable) return;
    const buf = this.buildPresencePacket();
    if (replyTarget?.address) {
      try {
        this.socket.send(buf, 0, buf.length, replyTarget.port || this.discoveryPort, replyTarget.address);
      } catch {}
      return;
    }
    sendUdpMultiTarget(this.socket, buf, this.sendPort, this.explicitTargets);
  }

  broadcastBye() {
    if (!this.socket) return;
    const buf = Buffer.from(
      JSON.stringify({ magic: "RSDW_LAN_BYE_V1", instanceId: this.instanceId, ts: Date.now() }),
      "utf8"
    );
    sendUdpMultiTarget(this.socket, buf, this.sendPort, this.explicitTargets);
  }

  probeNow() {
    if (!this.socket) return this.getSnapshot();
    const buf = Buffer.from(
      JSON.stringify({ magic: "RSDW_LAN_PROBE_V1", instanceId: this.instanceId, ts: Date.now() }),
      "utf8"
    );
    sendUdpMultiTarget(this.socket, buf, this.sendPort, this.explicitTargets);
    if (this.discoverable) this.broadcastPresence();
    return this.getSnapshot();
  }

  sendInvite({ targetIp, targetPort = 0, targetInstanceId = "", roomName = "", host = "", port = DEFAULT_COOP_PORT, pin = "", pieceCount = 0, moddedKitCount = 0 } = {}) {
    if (!this.socket || !targetIp) return { ok: false, error: "Target LAN IP is required." };
    const invite = {
      magic: "RSDW_LAN_INVITE_V1",
      inviteId: crypto.randomUUID(),
      fromInstanceId: this.instanceId,
      fromName: this.builderName,
      fromHostname: this.hostname,
      targetInstanceId: String(targetInstanceId || ""),
      roomName: String(roomName || "Co-Op Build").slice(0, 80),
      host: String(host || getLocalLanAddresses()[0]?.address || "127.0.0.1"),
      port: Number(port) || DEFAULT_COOP_PORT,
      pin: String(pin || ""),
      pieceCount: Number(pieceCount || 0),
      moddedKitCount: Number(moddedKitCount || 0),
      ts: Date.now(),
    };
    const buf = Buffer.from(JSON.stringify(invite), "utf8");
    const destPort = Number(targetPort) || this.discoveryPort;
    try {
      this.socket.send(buf, 0, buf.length, destPort, targetIp);
      return { ok: true, inviteId: invite.inviteId };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  handlePacket(msg, rinfo) {
    let data = null;
    try { data = JSON.parse(msg.toString("utf8")); } catch { return; }
    if (!data || typeof data !== "object") return;
    const senderIp = rinfo?.address || (Array.isArray(data.lanIps) && data.lanIps[0]) || "127.0.0.1";

    if (data.magic === "RSDW_LAN_PROBE_V1") {
      if (data.instanceId === this.instanceId) return;
      if (this.discoverable) {
        this.broadcastPresence({ address: senderIp, port: rinfo?.port || this.discoveryPort });
      }
      return;
    }

    if (data.magic === "RSDW_LAN_BYE_V1") {
      if (!data.instanceId || data.instanceId === this.instanceId) return;
      let changed = false;
      const old = this.peers.get(data.instanceId);
      if (old) {
        this.peers.delete(data.instanceId);
        if (old.room?.roomId) this.rooms.delete(old.room.roomId);
        changed = true;
      }
      if (changed) {
        this.emit("rooms", this.getRooms());
        this.emit("update", this.getSnapshot());
      }
      return;
    }

    if (data.magic === "RSDW_LAN_INVITE_V1") {
      if (data.fromInstanceId === this.instanceId) return;
      if (data.targetInstanceId && data.targetInstanceId !== this.instanceId) return;
      this.emit("invite", {
        inviteId: data.inviteId || crypto.randomUUID(),
        fromInstanceId: data.fromInstanceId || "",
        fromName: data.fromName || "Builder",
        fromHostname: data.fromHostname || senderIp,
        roomName: data.roomName || "Co-Op Build",
        host: senderIp || data.host,
        port: Number(data.port || DEFAULT_COOP_PORT),
        pin: String(data.pin || ""),
        pieceCount: Number(data.pieceCount || 0),
        moddedKitCount: Number(data.moddedKitCount || 0),
        receivedAt: Date.now(),
      });
      return;
    }

    if (data.magic === "RSDW_LAN_APP_V1" && data.instanceId) {
      if (data.instanceId === this.instanceId) return;
      const peer = {
        instanceId: String(data.instanceId),
        hostname: String(data.hostname || senderIp),
        builderName: String(data.builderName || "Builder"),
        appVersion: String(data.appVersion || ""),
        status: data.status === "hosting" ? "hosting" : "online",
        buildName: String(data.buildName || ""),
        pieceCount: Number(data.pieceCount || 0),
        host: senderIp,
        udpPort: Number(rinfo?.port || this.discoveryPort),
        lanIps: Array.isArray(data.lanIps) ? data.lanIps : [senderIp],
        room: data.room && typeof data.room === "object" ? { ...data.room, host: senderIp } : null,
        lastSeen: Date.now(),
      };
      this.peers.set(peer.instanceId, peer);
      if (peer.status === "hosting" && peer.room?.roomId) {
        this.rooms.set(peer.room.roomId, {
          roomId: peer.room.roomId,
          roomName: peer.room.roomName || "Co-Op Room",
          hostName: peer.builderName,
          hostname: peer.hostname,
          buildName: peer.buildName || "Build",
          pieceCount: peer.pieceCount,
          playerCount: Number(peer.room.playerCount || 1),
          maxPlayers: Number(peer.room.maxPlayers || 8),
          hasPin: Boolean(peer.room.hasPin),
          moddedKitCount: Number(peer.room.moddedKitCount || 0),
          allowKitZipSync: Boolean(peer.room.allowKitZipSync),
          roomMods: Array.isArray(peer.room.roomMods) ? peer.room.roomMods : [],
          host: senderIp,
          port: Number(peer.room.port || DEFAULT_COOP_PORT),
          lastSeen: Date.now(),
        });
      }
      this.emit("rooms", this.getRooms());
      this.emit("update", this.getSnapshot());
      return;
    }

    if (data.magic === "RSDW_COOP_V1" && data.roomId) {
      const ownHost = this.getHostSummary ? this.getHostSummary() : null;
      if (ownHost && ownHost.roomId === data.roomId) return;
      this.rooms.set(data.roomId, {
        roomId: data.roomId,
        roomName: data.roomName || "Co-Op Room",
        hostName: data.hostName || "Host",
        hostname: data.hostname || senderIp,
        buildName: data.buildName || "Build",
        pieceCount: Number(data.pieceCount || 0),
        playerCount: Number(data.playerCount || 1),
        maxPlayers: Number(data.maxPlayers || 8),
        hasPin: Boolean(data.hasPin),
        moddedKitCount: Number(data.moddedKitCount || 0),
        allowKitZipSync: Boolean(data.allowKitZipSync),
        roomMods: Array.isArray(data.roomMods) ? data.roomMods : [],
        host: senderIp,
        port: Number(data.port || DEFAULT_COOP_PORT),
        lastSeen: Date.now(),
      });
      this.emit("rooms", this.getRooms());
      this.emit("update", this.getSnapshot());
    }
  }

  async start() {
    if (this.socket) return this.getSnapshot();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", () => {});
    sock.on("message", (msg, rinfo) => this.handlePacket(msg, rinfo));

    await new Promise((resolve) => {
      sock.once("error", () => resolve());
      sock.bind(this.discoveryPort, "0.0.0.0", () => {
        try { sock.setBroadcast(true); } catch {}
        try { sock.setMulticastTTL(2); } catch {}
        try { sock.setMulticastLoopback(true); } catch {}
        for (const iface of getLocalLanAddresses()) {
          try { sock.addMembership(DEFAULT_LAN_MULTICAST_ADDR, iface.address); } catch {}
        }
        try { sock.addMembership(DEFAULT_LAN_MULTICAST_ADDR); } catch {}
        resolve();
      });
    });

    this.socket = sock;
    this.started = true;
    this.probeNow();

    this.beaconTimer = setInterval(() => {
      if (this.discoverable) this.broadcastPresence();
    }, this.beaconIntervalMs);
    this.beaconTimer.unref?.();

    this.pruneTimer = setInterval(() => {
      const cutoff = Date.now() - this.pruneTimeoutMs;
      let changed = false;
      for (const [id, p] of this.peers.entries()) {
        if (p.lastSeen < cutoff) { this.peers.delete(id); changed = true; }
      }
      for (const [id, r] of this.rooms.entries()) {
        if (r.lastSeen < cutoff) { this.rooms.delete(id); changed = true; }
      }
      if (changed) {
        this.emit("rooms", this.getRooms());
        this.emit("update", this.getSnapshot());
      }
    }, Math.min(3500, Math.floor(this.pruneTimeoutMs / 2)));
    this.pruneTimer.unref?.();

    return this.getSnapshot();
  }

  stop() {
    if (this.started && this.discoverable) this.broadcastBye();
    this.started = false;
    if (this.beaconTimer) { clearInterval(this.beaconTimer); this.beaconTimer = null; }
    if (this.pruneTimer) { clearInterval(this.pruneTimer); this.pruneTimer = null; }
    if (this.socket) {
      try { this.socket.close(); } catch {}
      this.socket = null;
    }
    this.peers.clear();
    this.rooms.clear();
  }
}

class CoopGuestClient extends EventEmitter {
  constructor() {
    super();
    this.host = "";
    this.port = DEFAULT_COOP_PORT;
    this.token = "";
    this.self = null;
    this.room = null;
    this.peers = [];
    this.locks = {};
    this.chat = [];
    this.remoteKits = { kits: [], targets: [] };
    this.socket = null;
    this.parser = null;
    this.connected = false;
    this.pingTimer = null;
  }

  getAssetBaseUrl() {
    return this.host && this.port ? `http://${this.host}:${this.port}` : "";
  }

  async connect({ host, port = DEFAULT_COOP_PORT, pin = "", name = "Builder", color = "", timeoutMs = 8000 } = {}) {
    await this.disconnect();
    this.host = String(host || "").trim();
    this.port = Number(port) || DEFAULT_COOP_PORT;

    // 1. Authenticate over HTTP to validate PIN & obtain session token
    const authCtrl = new AbortController();
    const authTimer = setTimeout(() => authCtrl.abort(), timeoutMs);
    let authData = null;
    try {
      const authRes = await fetch(`http://${this.host}:${this.port}/coop/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Connection: "close" },
        body: JSON.stringify({ pin: String(pin || ""), name: String(name || "Builder"), color }),
        signal: authCtrl.signal,
      });
      authData = await authRes.json().catch(() => null);
      if (!authRes.ok || !authData?.ok || !authData?.token) {
        throw new Error(authData?.error || `Authentication failed (HTTP ${authRes.status})`);
      }
    } finally {
      clearTimeout(authTimer);
    }

    this.token = authData.token;
    this.room = authData.room || null;

    // 2. Open RFC 6455 WebSocket upgrade and await initial `welcome` snapshot
    const welcome = await new Promise((resolve, reject) => {
      const secKey = crypto.randomBytes(16).toString("base64");
      const expectedAccept = wsAcceptKey(secKey);
      const sock = net.createConnection({ host: this.host, port: this.port });
      let settled = false;
      let upgraded = false;
      let hdrBuf = Buffer.alloc(0);

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { sock.destroy(); } catch {}
          reject(new Error("Timed out waiting for Co-Op room handshake."));
        }
      }, timeoutMs);

      const finishErr = (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          try { sock.destroy(); } catch {}
          reject(err);
        }
      };

      const parser = new WsFrameParser(
        ({ opcode, payload }) => {
          if (opcode === 0x8) {
            this.handleDisconnect("closed");
            return;
          }
          if (opcode === 0x9) {
            try { sock.write(encodeWsFrame(payload, { opcode: 0xA, mask: true })); } catch {}
            return;
          }
          if (opcode === 0xA) return;
          if (opcode === 0x1) {
            let msg = null;
            try { msg = JSON.parse(payload.toString("utf8")); } catch { return; }
            if (msg.type === "welcome" && !settled) {
              clearTimeout(timer);
              settled = true;
              this.connected = true;
              this.self = msg.self;
              this.room = msg.room || this.room;
              this.peers = msg.peers || [];
              this.locks = msg.locks || {};
              this.chat = msg.chat || [];
              resolve(msg);
              return;
            }
            this.handleServerMessage(msg);
          }
        },
        () => this.handleDisconnect("protocol_error")
      );
      this.parser = parser;

      sock.on("connect", () => {
        sock.setNoDelay(true);
        const req =
          `GET /coop/ws?token=${encodeURIComponent(this.token)} HTTP/1.1\r\n` +
          `Host: ${this.host}:${this.port}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${secKey}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n";
        sock.write(req);
      });

      sock.on("data", (chunk) => {
        if (!upgraded) {
          hdrBuf = Buffer.concat([hdrBuf, chunk]);
          const idx = hdrBuf.indexOf("\r\n\r\n");
          if (idx === -1) return;
          const headStr = hdrBuf.subarray(0, idx).toString("utf8");
          const rest = hdrBuf.subarray(idx + 4);
          if (!/^HTTP\/1\.1 101\b/i.test(headStr) || !headStr.includes(expectedAccept)) {
            finishErr(new Error("Server rejected WebSocket upgrade."));
            return;
          }
          upgraded = true;
          this.socket = sock;
          if (rest.length) parser.push(rest);
        } else {
          parser.push(chunk);
        }
      });

      sock.on("error", (err) => {
        if (!settled) finishErr(err);
        else this.handleDisconnect("error", err?.message);
      });
      sock.on("close", () => {
        if (!settled) finishErr(new Error("Co-Op server closed connection during handshake."));
        else this.handleDisconnect("closed");
      });
    });

    // 3. Fetch host's streamable modded kits catalog (non-fatal if empty)
    try {
      const kRes = await fetch(`http://${this.host}:${this.port}/coop/kits?token=${encodeURIComponent(this.token)}`, {
        headers: { Connection: "close" },
      });
      if (kRes.ok) {
        const kd = await kRes.json();
        if (kd?.ok) this.remoteKits = { kits: kd.kits || [], targets: kd.targets || [] };
      }
    } catch {}

    this.pingTimer = setInterval(() => {
      if (this.socket && !this.socket.destroyed && this.socket.writable) {
        try { this.socket.write(encodeWsFrame(Buffer.from("hb"), { opcode: 0x9, mask: true })); } catch {}
      }
    }, 15000);
    this.pingTimer.unref?.();

    return {
      ok: true,
      self: this.self,
      room: this.room,
      snapshot: welcome.snapshot,
      peers: this.peers,
      locks: this.locks,
      chat: this.chat,
      remoteKits: this.remoteKits,
    };
  }

  handleServerMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "presence" && msg.peerId) {
      const target = this.peers.find((p) => p.peerId === msg.peerId);
      if (target) {
        if (msg.camera !== undefined) target.camera = msg.camera;
        if (msg.cursor !== undefined) target.cursor = msg.cursor;
        if (msg.color) target.color = msg.color;
      }
    } else if (msg.type === "peer_color") {
      if (Array.isArray(msg.peers)) {
        const prevById = new Map(this.peers.map((p) => [p.peerId, p]));
        this.peers = msg.peers.map((p) => {
          const prev = prevById.get(p.peerId);
          return prev && !p.camera && prev.camera ? { ...p, camera: prev.camera, cursor: prev.cursor } : p;
        });
      } else if (msg.peerId && msg.color) {
        const target = this.peers.find((p) => p.peerId === msg.peerId);
        if (target) target.color = msg.color;
      }
      if (this.self && msg.peerId === this.self.peerId && msg.color) this.self.color = msg.color;
      if (msg.locks) this.locks = msg.locks;
    } else if (msg.type === "peer_joined" && msg.peer) {
      this.peers = [...this.peers.filter((p) => p.peerId !== msg.peer.peerId), msg.peer];
      if (msg.chat) this.chat.push(msg.chat);
    } else if (msg.type === "peer_left") {
      const prevById = new Map(this.peers.map((p) => [p.peerId, p]));
      const nextList = msg.peers || this.peers.filter((p) => p.peerId !== msg.peerId);
      this.peers = nextList.map((p) => {
        const prev = prevById.get(p.peerId);
        return prev && !p.camera && prev.camera ? { ...p, camera: prev.camera, cursor: prev.cursor } : p;
      });
      if (msg.locks) this.locks = msg.locks;
      if (msg.chat) this.chat.push(msg.chat);
    } else if (msg.type === "peer_role") {
      const prevById = new Map(this.peers.map((p) => [p.peerId, p]));
      const nextList = msg.peers || this.peers;
      this.peers = nextList.map((p) => {
        const prev = prevById.get(p.peerId);
        return prev && !p.camera && prev.camera ? { ...p, camera: prev.camera, cursor: prev.cursor } : p;
      });
      if (this.self && msg.peerId === this.self.peerId) this.self.role = msg.role;
      if (msg.chat) this.chat.push(msg.chat);
    } else if (msg.type === "locks" && msg.locks) {
      this.locks = msg.locks;
    } else if (msg.type === "chat" && msg.entry) {
      this.chat.push(msg.entry);
      if (this.chat.length > 80) this.chat.splice(0, this.chat.length - 80);
    } else if (msg.type === "kicked" || msg.type === "host_closed") {
      this.emit("event", msg);
      this.disconnect();
      return;
    }
    this.emit("event", { ...msg, peers: this.peers, locks: this.locks, self: this.self });
  }

  handleDisconnect(reason, detail = "") {
    if (!this.connected && !this.socket) return;
    this.connected = false;
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.socket) {
      try { this.socket.destroy(); } catch {}
      this.socket = null;
    }
    this.emit("event", { type: "disconnected", reason, detail });
  }

  send(msgObj) {
    if (!this.connected || !this.socket || this.socket.destroyed || !this.socket.writable) return false;
    try {
      this.socket.write(encodeWsFrame(JSON.stringify(msgObj), { opcode: 0x1, mask: true }));
      return true;
    } catch {
      return false;
    }
  }

  sendOp(op, opId = "") {
    return this.send({ type: "op", opId: opId || crypto.randomUUID(), op });
  }

  sendPresence({ camera = null, cursor = null } = {}) {
    return this.send({ type: "presence", camera, cursor });
  }

  sendSelection(selectedUids = []) {
    return this.send({ type: "selection", selectedUids });
  }

  sendChat(text) {
    return this.send({ type: "chat", text: String(text || "").trim().slice(0, 400) });
  }

  sendPing(position, label = "") {
    return this.send({ type: "ping_loc", position, label });
  }

  sendColor(color) {
    const cleanHex = String(color || "").trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(cleanHex)) return false;
    if (this.self) this.self.color = cleanHex;
    return this.send({ type: "peer_color", color: cleanHex });
  }

  async proxyRemoteModAsset(relPath, res) {
    if (!this.connected || !this.host || !this.token) {
      res.writeHead(404);
      res.end("No active Co-Op session");
      return;
    }
    const cleanRel = String(relPath || "").replace(/^\/+/, "");
    const url = `http://${this.host}:${this.port}/coop/mod-asset/${encodeURI(cleanRel)}?token=${encodeURIComponent(this.token)}`;
    try {
      const upstream = await fetch(url);
      if (!upstream.ok) {
        res.writeHead(upstream.status);
        res.end("Remote mod asset unavailable");
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, {
        "Content-Type": upstream.headers.get("content-type") || "application/octet-stream",
        "Content-Length": buf.length,
        "Cache-Control": "public, max-age=3600",
      });
      res.end(buf);
    } catch {
      if (!res.headersSent) {
        res.writeHead(502);
        res.end("Could not stream mod asset from Co-Op host");
      }
    }
  }

  async disconnect() {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.socket) {
      try { this.socket.write(encodeWsFrame(Buffer.alloc(0), { opcode: 0x8, mask: true })); } catch {}
      try { this.socket.destroy(); } catch {}
      this.socket = null;
    }
    this.connected = false;
    this.token = "";
    this.self = null;
    this.room = null;
    this.peers = [];
    this.locks = {};
    this.chat = [];
    this.remoteKits = { kits: [], targets: [] };
  }
}

module.exports = {
  DEFAULT_COOP_PORT,
  DEFAULT_LAN_DISCOVERY_PORT,
  DEFAULT_LAN_MULTICAST_ADDR,
  encodeWsFrame,
  WsFrameParser,
  parseCoopAddress,
  getLocalLanAddresses,
  getLanBroadcastTargets,
  guessDefaultGateway,
  detectPublicIp,
  testCoopEndpoint,
  downloadCoopKitZip,
  CoopRoomState,
  CoopHostServer,
  CoopLanScanner,
  CoopLanPresence,
  CoopGuestClient,
};
