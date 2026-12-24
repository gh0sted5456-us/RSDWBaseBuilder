const net = require("node:net");
const crypto = require("node:crypto");

const DISCORD_APP_ID = "1059338982065983578";
const DISCORD_PUBLIC_KEY = "ef5c04528bcbeee632045f54da4ae58c8ed9822aef4960796814e009c8b69e85";

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

function encodeDiscordFrame(opcode, payloadObj) {
  const json = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode >>> 0, 0);
  header.writeUInt32LE(json.length >>> 0, 4);
  return Buffer.concat([header, json]);
}

function getDiscordPipePaths() {
  const paths = [];
  if (process.platform === "win32") {
    for (let i = 0; i < 10; i++) {
      paths.push(`\\\\.\\pipe\\discord-ipc-${i}`);
    }
  } else {
    const base =
      process.env.XDG_RUNTIME_DIR ||
      process.env.TMPDIR ||
      process.env.TMP ||
      process.env.TEMP ||
      "/tmp";
    for (let i = 0; i < 10; i++) {
      paths.push(`${base}/discord-ipc-${i}`);
    }
  }
  return paths;
}

function clampRpcString(val, maxLen = 128) {
  const s = String(val || "").trim();
  if (!s) return "";
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function createDiscordRpcManager({ appId = DISCORD_APP_ID, enabled = true, onStatusChange = null } = {}) {
  let isEnabled = Boolean(enabled);
  let socket = null;
  let connected = false;
  let ready = false;
  let connecting = false;
  let destroyed = false;
  let discordUser = null;
  let lastError = "";
  let reconnectTimer = null;
  let throttleTimer = null;
  let lastSentAt = 0;
  let recvBuf = Buffer.alloc(0);
  const sessionStartSec = Math.floor(Date.now() / 1000);

  let currentActivity = {
    details: "RSDW Base Builder Studio",
    state: "Browsing Projects & Building Kits",
    largeImageKey: "rsdw_logo",
    largeImageText: "RSDW Base Builder",
    smallImageKey: "",
    smallImageText: "",
    buttons: [
      { label: "RSDWBuilds.com", url: "https://rsdwbuilds.com/builds/" },
      { label: "GitHub Fork", url: "https://github.com/gh0sted5456-us/RSDWBaseBuilder" },
    ],
  };

  function emitStatus() {
    if (typeof onStatusChange === "function") {
      try {
        onStatusChange(getStatus());
      } catch {}
    }
  }

  function getStatus() {
    return {
      appId,
      publicKey: DISCORD_PUBLIC_KEY,
      enabled: isEnabled,
      connected: Boolean(connected && ready),
      user: discordUser,
      activity: {
        details: currentActivity.details || "",
        state: currentActivity.state || "",
      },
      lastError,
    };
  }

  function scheduleReconnect(delayMs = 15000) {
    if (destroyed || !isEnabled || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
  }

  function teardownSocket(shouldReconnect = false) {
    const wasConnected = connected || ready;
    connected = false;
    ready = false;
    connecting = false;
    recvBuf = Buffer.alloc(0);
    if (socket) {
      try {
        socket.removeAllListeners();
        socket.destroy();
      } catch {}
      socket = null;
    }
    if (wasConnected) emitStatus();
    if (shouldReconnect && isEnabled && !destroyed) {
      scheduleReconnect(15000);
    }
  }

  function handleIncomingData(chunk) {
    recvBuf = Buffer.concat([recvBuf, chunk]);
    while (recvBuf.length >= 8) {
      const op = recvBuf.readUInt32LE(0);
      const len = recvBuf.readUInt32LE(4);
      if (len > 1024 * 1024) {
        teardownSocket(true);
        return;
      }
      if (recvBuf.length < 8 + len) return;
      const bodyBuf = recvBuf.subarray(8, 8 + len);
      recvBuf = recvBuf.subarray(8 + len);
      let msg = null;
      try {
        msg = JSON.parse(bodyBuf.toString("utf8"));
      } catch {
        continue;
      }
      if (op === OP_PING) {
        try {
          socket?.write(encodeDiscordFrame(OP_PONG, msg || {}));
        } catch {}
      } else if (op === OP_CLOSE) {
        lastError = msg?.message || "Discord closed IPC connection";
        teardownSocket(true);
        return;
      } else if (op === OP_FRAME) {
        if (msg?.cmd === "DISPATCH" && msg?.evt === "READY") {
          ready = true;
          lastError = "";
          const u = msg?.data?.user;
          discordUser = u
            ? {
                id: String(u.id || ""),
                username: String(u.global_name || u.username || ""),
                handle: String(u.username || ""),
              }
            : null;
          emitStatus();
          flushActivity(true);
        }
      }
    }
  }

  function tryPipeAt(pipes, idx) {
    if (destroyed || !isEnabled || idx >= pipes.length) {
      connecting = false;
      lastError = "Discord desktop app not detected";
      emitStatus();
      scheduleReconnect(20000);
      return;
    }
    const pipePath = pipes[idx];
    const sock = net.createConnection(pipePath);
    let settled = false;

    const failAndNext = () => {
      if (settled) return;
      settled = true;
      try {
        sock.removeAllListeners();
        sock.destroy();
      } catch {}
      tryPipeAt(pipes, idx + 1);
    };

    sock.once("error", failAndNext);
    sock.setTimeout(1500, failAndNext);

    sock.once("connect", () => {
      if (settled) return;
      settled = true;
      sock.setTimeout(0);
      sock.removeListener("error", failAndNext);
      socket = sock;
      connected = true;
      connecting = false;
      recvBuf = Buffer.alloc(0);

      sock.on("data", handleIncomingData);
      sock.on("close", () => teardownSocket(true));
      sock.on("error", (err) => {
        lastError = err?.message || "Discord IPC socket error";
        teardownSocket(true);
      });

      try {
        sock.write(encodeDiscordFrame(OP_HANDSHAKE, { v: 1, client_id: String(appId) }));
      } catch (err) {
        lastError = err?.message || "Handshake failed";
        teardownSocket(true);
      }
    });
  }

  function connect() {
    if (destroyed || !isEnabled || connected || connecting) return;
    connecting = true;
    tryPipeAt(getDiscordPipePaths(), 0);
  }

  function buildActivityPayload(act) {
    const details = clampRpcString(act.details || "RSDW Base Builder", 128);
    const state = clampRpcString(act.state || "Offline Studio", 128);
    const activity = {
      details,
      state,
      timestamps: { start: sessionStartSec },
      instance: false,
    };
    const assets = {};
    if (act.largeImageKey) assets.large_image = clampRpcString(act.largeImageKey, 128);
    if (act.largeImageText) assets.large_text = clampRpcString(act.largeImageText, 128);
    if (act.smallImageKey) assets.small_image = clampRpcString(act.smallImageKey, 128);
    if (act.smallImageText) assets.small_text = clampRpcString(act.smallImageText, 128);
    if (Object.keys(assets).length) activity.assets = assets;
    if (Array.isArray(act.buttons) && act.buttons.length) {
      const validButtons = act.buttons
        .filter((b) => b && b.label && /^https?:\/\//i.test(String(b.url || "")))
        .slice(0, 2)
        .map((b) => ({ label: clampRpcString(b.label, 32), url: String(b.url) }));
      if (validButtons.length) activity.buttons = validButtons;
    }
    return activity;
  }

  function flushActivity(force = false) {
    if (!isEnabled || !connected || !ready || !socket) return;
    const now = Date.now();
    const minIntervalMs = 4000;
    if (!force && now - lastSentAt < minIntervalMs) {
      if (!throttleTimer) {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          flushActivity(true);
        }, minIntervalMs - (now - lastSentAt) + 50);
      }
      return;
    }
    lastSentAt = now;
    try {
      const frame = encodeDiscordFrame(OP_FRAME, {
        cmd: "SET_ACTIVITY",
        args: {
          pid: process.pid,
          activity: buildActivityPayload(currentActivity),
        },
        nonce: crypto.randomUUID(),
      });
      socket.write(frame);
      emitStatus();
    } catch (err) {
      lastError = err?.message || "Failed to send Discord presence";
      teardownSocket(true);
    }
  }

  function setActivity(patch = {}) {
    currentActivity = {
      ...currentActivity,
      ...patch,
    };
    if (!isEnabled) {
      emitStatus();
      return getStatus();
    }
    if (!connected && !connecting) {
      connect();
    } else if (ready) {
      flushActivity(false);
    }
    return getStatus();
  }

  function clearActivity() {
    if (connected && ready && socket) {
      try {
        socket.write(
          encodeDiscordFrame(OP_FRAME, {
            cmd: "SET_ACTIVITY",
            args: { pid: process.pid, activity: null },
            nonce: crypto.randomUUID(),
          })
        );
      } catch {}
    }
  }

  function setEnabled(next) {
    const flag = Boolean(next);
    if (isEnabled === flag) return getStatus();
    isEnabled = flag;
    if (!isEnabled) {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null; }
      clearActivity();
      teardownSocket(false);
    } else {
      connect();
    }
    emitStatus();
    return getStatus();
  }

  function destroy() {
    destroyed = true;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (throttleTimer) { clearTimeout(throttleTimer); throttleTimer = null; }
    clearActivity();
    teardownSocket(false);
  }

  if (isEnabled) {
    connect();
  }

  return {
    getStatus,
    setActivity,
    clearActivity,
    setEnabled,
    connect,
    destroy,
  };
}

module.exports = {
  DISCORD_APP_ID,
  DISCORD_PUBLIC_KEY,
  encodeDiscordFrame,
  createDiscordRpcManager,
};
