#!/usr/bin/env node
/**
 * Standalone Headless Dedicated Co-Op Build Server for RSDW Base Builder.
 * Run on any Windows/Linux server box (24/7 collaborative building without Electron GUI):
 *
 *   node desktop/src/coop-cli.js --name "Guild Hall Build" --port 47840 --pin 1234 --save ./guild_hall.coop.json
 */

const fs = require("node:fs");
const path = require("node:path");
const { CoopHostServer, DEFAULT_COOP_PORT, getLocalLanAddresses } = require("./coop-engine");

function parseArgs(argv) {
  const out = {
    name: "RSDW Dedicated Co-Op Room",
    hostName: "Dedicated Server",
    port: DEFAULT_COOP_PORT,
    bind: "0.0.0.0",
    pin: "",
    maxPlayers: 16,
    defaultRole: "builder",
    lan: true,
    save: "",
    appData: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--name" && v) { out.name = v; i += 1; }
    else if (k === "--host-name" && v) { out.hostName = v; i += 1; }
    else if (k === "--port" && v) { out.port = Number(v) || DEFAULT_COOP_PORT; i += 1; }
    else if (k === "--bind" && v) { out.bind = v; i += 1; }
    else if (k === "--pin" && v) { out.pin = v; i += 1; }
    else if (k === "--max-players" && v) { out.maxPlayers = Number(v) || 16; i += 1; }
    else if (k === "--role" && v) { out.defaultRole = v === "spectator" ? "spectator" : "builder"; i += 1; }
    else if (k === "--no-lan") { out.lan = false; }
    else if (k === "--save" && v) { out.save = path.resolve(v); i += 1; }
    else if (k === "--appdata" && v) { out.appData = path.resolve(v); i += 1; }
    else if (k === "--help" || k === "-h") { out.help = true; }
  }
  return out;
}

function printHelp() {
  console.log(`RSDW Base Builder — Standalone Dedicated Co-Op Build Server

Usage:
  node desktop/src/coop-cli.js [options]

Options:
  --name <title>          Room display name (default: "RSDW Dedicated Co-Op Room")
  --host-name <name>      Server host label (default: "Dedicated Server")
  --port <port>           TCP WebSocket/HTTP port (default: ${DEFAULT_COOP_PORT})
  --bind <ip>             Bind interface (default: 0.0.0.0)
  --pin <secret>          Optional room PIN required to join
  --max-players <n>       Maximum simultaneous players (default: 16)
  --role <role>           Default join role: builder | spectator (default: builder)
  --no-lan                Disable LAN UDP auto-discovery beacon
  --save <file.json>      Load & periodically autosave room snapshot JSON
  --appdata <dir>         Optional AppData dir to stream installed mod kits to guests
  -h, --help              Show this help message
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  let initialSnapshot = null;
  if (args.save && fs.existsSync(args.save)) {
    try {
      const raw = JSON.parse(fs.readFileSync(args.save, "utf8"));
      initialSnapshot = raw.snapshot || raw;
      console.log(`[Co-Op Server] Loaded saved room from ${args.save} (${initialSnapshot.placements?.length || 0} pieces)`);
    } catch (err) {
      console.warn(`[Co-Op Server] Could not load ${args.save}: ${err.message}`);
    }
  }

  const srv = new CoopHostServer({
    roomName: args.name,
    hostName: args.hostName,
    port: args.port,
    bindHost: args.bind,
    pin: args.pin,
    maxPlayers: args.maxPlayers,
    defaultRole: args.defaultRole,
    lanBroadcast: args.lan,
    appDataRoot: args.appData,
    initialSnapshot,
    headless: true,
    autosavePath: args.save,
  });

  srv.on("event", (ev) => {
    if (ev.type === "peer_joined") {
      console.log(`[Co-Op Server] + ${ev.peer.name} joined (${ev.peers.length}/${args.maxPlayers})`);
    } else if (ev.type === "peer_left") {
      console.log(`[Co-Op Server] - ${ev.name} left (${ev.peers.length}/${args.maxPlayers})`);
    } else if (ev.type === "chat" && ev.entry && !ev.entry.system) {
      console.log(`[Chat] ${ev.entry.name}: ${ev.entry.text}`);
    }
  });

  const info = await srv.start();
  const ips = getLocalLanAddresses().map((x) => `${x.address}:${info.port}`);
  console.log(`[Co-Op Server] "${info.roomName}" listening on ${args.bind}:${info.port}`);
  if (ips.length) console.log(`[Co-Op Server] LAN addresses: ${ips.join(", ")}`);
  console.log(`[Co-Op Server] PIN protected: ${info.hasPin ? "YES" : "NO"} | Default role: ${info.defaultRole} | LAN beacon: ${args.lan ? "ON" : "OFF"}`);
  if (args.save) console.log(`[Co-Op Server] Autosave enabled -> ${args.save}`);

  const shutdown = async () => {
    console.log("\n[Co-Op Server] Saving & shutting down...");
    await srv.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[Co-Op Server] Fatal:", err);
  process.exit(1);
});
