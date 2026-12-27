#!/usr/bin/env node
/**
 * RSDW Base Builder — Stdio MCP Server (Model Context Protocol)
 *
 * Bridges any MCP-compatible AI client (Antigravity, Claude Desktop, Cursor, Codex, etc.)
 * to a running RSDW Base Builder Offline desktop instance over localhost HTTP RPC.
 * Zero external dependencies — pure Node.js ESM JSON-RPC 2.0 over stdio.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SERVER_INFO = {
  name: "rsdw-base-builder",
  version: "1.0.0",
};

const PROTOCOL_VERSION = "2024-11-05";

function getAppDataRoot() {
  if (process.env.RSDW_APPDATA_DIR) return path.resolve(process.env.RSDW_APPDATA_DIR);
  const base =
    process.env.APPDATA ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : path.join(os.homedir(), ".config"));
  return path.join(base, "RSDWBaseBuilder");
}

function getBridgeUrl() {
  if (process.env.RSDW_BRIDGE_URL) return process.env.RSDW_BRIDGE_URL.replace(/\/+$/, "");
  const bridgeFile = path.join(getAppDataRoot(), "bridge.json");
  if (fs.existsSync(bridgeFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
      if (info?.url) return String(info.url).replace(/\/+$/, "");
    } catch {}
  }
  return "http://127.0.0.1:47832";
}

async function callBridgeRpc(method, params = {}) {
  const url = `${getBridgeUrl()}/api/mcp/rpc`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
  } catch (err) {
    throw new Error(
      `Cannot connect to running RSDW Base Builder desktop app at ${getBridgeUrl()}. Launch RSDW Base Builder first. (${err.message})`
    );
  }
  const payload = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || `Bridge RPC "${method}" failed with HTTP ${res.status}`);
  }
  return payload.result;
}

const TOOLS = [
  {
    name: "rsdw_status",
    description: "Check connection to the running RSDW Base Builder desktop app and inspect loaded catalog version, mod kit counts, and current build stats.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_list_mod_kits",
    description: "List all custom modded building kits installed in AppData (name, kit_id, version, enabled state, piece count).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_search_pieces",
    description: "Search vanilla and modded building pieces, items, or BP actors in the live catalog. Returns target_id, display_name, category, export class_name, and whether snaps exist.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search keywords (e.g., 'crypt wall', 'foundation', 'roof', 'pillar'). Leave empty to browse." },
        kind: { type: "string", enum: ["building_piece", "item", "bp", "all"], default: "building_piece" },
        modded_only: { type: "boolean", default: false, description: "Only return custom modded pieces." },
        kit: { type: "string", description: "Filter by mod kit name or kit_id substring (e.g., 'GhostlyCastleBuild')." },
        category: { type: "string", description: "Filter by catalog_path substring (e.g., 'Crypt Walls')." },
        limit: { type: "integer", default: 30, minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: "rsdw_get_piece_info",
    description: "Get full metadata, UE export paths, and BuildingSnapComponent snap plug coordinates/tags for a piece by target_id, asset_stem, or display_name.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "target_id, asset_stem, or display_name of the piece." },
      },
      required: ["target"],
    },
  },
  {
    name: "rsdw_get_scene",
    description: "Inspect the current 3D build scene: placed pieces (IDs, names, UE cm transforms, collections), anchor, bounds, and camera.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", default: 200, minimum: 1, maximum: 2000 },
        collection: { type: "string", description: "Optional collection name filter." },
      },
    },
  },
  {
    name: "rsdw_place_pieces",
    description: "Place one or many vanilla/modded building pieces into the live 3D editor in a single undoable step. Coordinates are in Unreal Engine centimeters (x, y, z; yaw/pitch/roll in degrees).",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "Optional collection name to group placed pieces under." },
        focus_after: { type: "boolean", default: true, description: "Frame the camera on the build after placing." },
        pieces: {
          type: "array",
          description: "Array of piece placements.",
          items: {
            type: "object",
            properties: {
              target: { type: "string", description: "target_id, asset_stem, or display_name." },
              x: { type: "number", default: 0 },
              y: { type: "number", default: 0 },
              z: { type: "number", default: 0 },
              pitch: { type: "number", default: 0 },
              yaw: { type: "number", default: 0 },
              roll: { type: "number", default: 0 },
              scale_x: { type: "number", default: 1 },
              scale_y: { type: "number", default: 1 },
              scale_z: { type: "number", default: 1 },
            },
            required: ["target"],
          },
        },
      },
      required: ["pieces"],
    },
  },
  {
    name: "rsdw_remove_pieces",
    description: "Remove placed objects from the scene by placement IDs (e.g., ['obj_1', 'obj_2']). Undoable.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" } },
      },
      required: ["ids"],
    },
  },
  {
    name: "rsdw_clear_build",
    description: "Clear all placed objects from the live 3D scene (undoable).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_set_anchor",
    description: "Set the structural anchor piece for the build by placement ID (e.g., 'obj_1').",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Placement ID (e.g., 'obj_1')." },
      },
      required: ["id"],
    },
  },
  {
    name: "rsdw_focus_camera",
    description: "Frame the 3D viewport camera on the current build or specific placement IDs.",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Optional placement IDs to focus." },
      },
    },
  },
  {
    name: "rsdw_run_script",
    description: "Execute an async JavaScript script inside the live editor's Script Console with the `builder` API (builder.search, builder.place, builder.placeBatch, builder.placeGrid, builder.placeRing, builder.snaps, builder.clear, builder.focus, builder.exportJson, etc.). Ideal for procedural structures.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "JavaScript code body (supports top-level await and `return` value)." },
      },
      required: ["code"],
    },
  },
  {
    name: "rsdw_export_build",
    description: "Export the live 3D build as standard rsdwtools.buildings.v1 JSON (individual game pieces). Optionally writes the file directly to output_path.",
    inputSchema: {
      type: "object",
      properties: {
        build_name: { type: "string", description: "Optional build name in the exported JSON." },
        output_path: { type: "string", description: "Optional absolute file path to write the exported .json file." },
      },
    },
  },
  {
    name: "rsdw_export_3d",
    description: "Export the live 3D build as a combined self-contained 3D asset (.glb, Blender folder with extracted PNG textures + materials.json + import_into_blender.py, or .obj + .mtl + textures) with all PBR materials & texture dependencies included.",
    inputSchema: {
      type: "object",
      properties: {
        build_name: { type: "string" },
        format: { type: "string", enum: ["glb", "gltf_package", "obj_package"], default: "glb" },
        combine_mode: { type: "string", enum: ["merged", "hierarchy"], default: "merged", description: "merged = single combined multi-material mesh; hierarchy = preserves piece & collection nodes for Blender." },
        center_origin: { type: "boolean", default: true },
        scale_mode: { type: "string", enum: ["meters", "cm"], default: "meters" },
        selected_only: { type: "boolean", default: false },
        output_path: { type: "string", description: "Optional target file (.glb) or folder path." },
      },
    },
  },
  {
    name: "rsdw_capture_viewport",
    description: "Capture a live PNG screenshot of the 3D editor viewport so you can visually inspect the current build.",
    inputSchema: {
      type: "object",
      properties: {
        width: { type: "integer", default: 1024, minimum: 256, maximum: 1920 },
        height: { type: "integer", default: 640, minimum: 256, maximum: 1200 },
      },
    },
  },
  {
    name: "rsdw_get_player_position",
    description: "Read the player's live in-game UE coordinates (x, y, z, yaw, pitch, mapName, buildingCount, mountedModRoots) passively reported by the RSDWBuilderBridge UE4SS mod.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_verify_mod_mounts",
    description: "Pre-flight check verifying that every modded kit required by the current build is actually mounted in the running game (or installed & enabled on disk in RuneSchema / Content/Paks/~mods) before pushing.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_spawn_in_game",
    description: "Push the current 3D build directly to the running RuneScape: Dragonwilds game via RSDWBuilderBridge UE4SS mod (verifies required mods are mounted first unless allow_partial=true).",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["in_front_of_player", "at_player", "saved_world"], default: "in_front_of_player" },
        ghost: { type: "boolean", default: false, description: "Spawn as persistent ghost shells instead of solid structures." },
        free_build: { type: "boolean", default: true, description: "Temporarily clear & restore resource requirements for solid spawns." },
        allow_partial: { type: "boolean", default: false, description: "Allow pushing mounted pieces even if some required mods are missing in-game." },
        forward_cm: { type: "number", default: 400, description: "Distance in cm in front of the player when mode=in_front_of_player." },
        yaw_offset: { type: "number", default: 0 },
      },
    },
  },
  {
    name: "rsdw_list_profiles",
    description: "List all Workspace Profiles (Main Workspace + isolated Testing Sandboxes) and check which profile is currently active.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "rsdw_switch_profile",
    description: "Switch to (or create and activate) an isolated Testing Sandbox profile so building kits, projects, and tests never pollute Main Workspace files. Pass profile_id='main' to return to Main.",
    inputSchema: {
      type: "object",
      properties: {
        profile_id: { type: "string", description: "Target profile slug (e.g. 'main', 'kit-testing', 'agent-sandbox')." },
        name: { type: "string", description: "Display name when creating a new profile." },
        create_if_missing: { type: "boolean", default: true, description: "Auto-create the testing profile if it does not exist yet." },
        inherit_main_kits: { type: "boolean", default: true, description: "When true, includes Main installed kits as read-only baseline so you can test how new pieces affect installed ones. When false, starts completely isolated." },
      },
      required: ["profile_id"],
    },
  },
  {
    name: "rsdw_profile_impact_report",
    description: "Analyze how building kits inside a Testing Sandbox profile affect Main installed kits: reports added pieces, overridden target_ids, piece_data_name/class_name collisions, UE mount root overlaps, and missing snap plugs.",
    inputSchema: {
      type: "object",
      properties: {
        profile_id: { type: "string", description: "Optional testing profile ID (defaults to currently active profile)." },
      },
    },
  },
  {
    name: "rsdw_reset_profile",
    description: "Cleanly wipe all test kits, test projects, and test presets inside a Testing Sandbox profile without touching Main Workspace.",
    inputSchema: {
      type: "object",
      properties: {
        profile_id: { type: "string", description: "Sandbox profile ID to reset (cannot be 'main')." },
      },
    },
  },
  {
    name: "rsdw_promote_kit_to_main",
    description: "Promote a validated building kit from the active Testing Sandbox profile into Main Workspace.",
    inputSchema: {
      type: "object",
      properties: {
        kit_id: { type: "string", description: "The kit_id inside the testing sandbox to promote to Main." },
        profile_id: { type: "string", description: "Optional source sandbox profile ID." },
      },
      required: ["kit_id"],
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "rsdw_status": {
      const [scene, prof] = await Promise.all([
        callBridgeRpc("get_scene", { limit: 1 }),
        callBridgeRpc("list_profiles", {}).catch(() => null),
      ]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                connected: true,
                bridgeUrl: getBridgeUrl(),
                activeProfile: prof?.activeProfile || null,
                ...scene.stats,
              },
              null,
              2
            ),
          },
        ],
      };
    }
    case "rsdw_list_mod_kits": {
      const kits = await callBridgeRpc("list_mod_kits", {});
      return { content: [{ type: "text", text: JSON.stringify(kits, null, 2) }] };
    }
    case "rsdw_search_pieces": {
      const result = await callBridgeRpc("search_assets", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_get_piece_info": {
      const result = await callBridgeRpc("get_piece_info", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_get_scene": {
      const result = await callBridgeRpc("get_scene", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_place_pieces": {
      const result = await callBridgeRpc("place_pieces", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_remove_pieces": {
      const result = await callBridgeRpc("remove_pieces", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_clear_build": {
      const result = await callBridgeRpc("clear_build", {});
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_set_anchor": {
      const result = await callBridgeRpc("set_anchor", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_focus_camera": {
      const result = await callBridgeRpc("focus_camera", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_run_script": {
      const result = await callBridgeRpc("run_script", args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
    case "rsdw_export_build": {
      const data = await callBridgeRpc("export_build", { build_name: args.build_name });
      if (args.output_path) {
        const outPath = path.resolve(args.output_path);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, JSON.stringify(data, null, 2) + "\n", "utf8");
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { savedTo: outPath, count: data.count, item_count: data.item_count, actors: data.actors?.length || 0 },
                null,
                2
              ),
            },
          ],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }
    case "rsdw_export_3d": {
      const res = await callBridgeRpc("export_3d", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_capture_viewport": {
      const shot = await callBridgeRpc("capture_viewport", args);
      const base64 = String(shot?.dataUrl || "").replace(/^data:image\/png;base64,/, "");
      if (!base64) throw new Error("Viewport screenshot returned empty image.");
      return {
        content: [
          { type: "image", data: base64, mimeType: "image/png" },
          { type: "text", text: `Captured ${shot.width}x${shot.height} PNG viewport screenshot.` },
        ],
      };
    }
    case "rsdw_get_player_position": {
      const state = await callBridgeRpc("get_live_player", {});
      return { content: [{ type: "text", text: JSON.stringify(state, null, 2) }] };
    }
    case "rsdw_verify_mod_mounts": {
      const report = await callBridgeRpc("verify_mod_mounts", {});
      return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
    }
    case "rsdw_spawn_in_game": {
      const res = await callBridgeRpc("spawn_in_game", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_list_profiles": {
      const res = await callBridgeRpc("list_profiles", {});
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_switch_profile": {
      const res = await callBridgeRpc("switch_profile", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_profile_impact_report": {
      const res = await callBridgeRpc("profile_impact_report", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_reset_profile": {
      const res = await callBridgeRpc("reset_profile", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    case "rsdw_promote_kit_to_main": {
      const res = await callBridgeRpc("promote_kit_to_main", args);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// Stdio JSON-RPC 2.0 transport (supports newline-delimited JSON per MCP stdio transport)
function sendResponse(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    if (method === "initialize") {
      sendResponse({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }
    if (method === "notifications/initialized" || method === "initialized") {
      return;
    }
    if (method === "ping") {
      if (!isNotification) sendResponse({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      sendResponse({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        sendResponse({ jsonrpc: "2.0", id, result });
      } catch (err) {
        sendResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: err?.message || String(err) }],
          },
        });
      }
      return;
    }
    if (!isNotification) {
      sendResponse({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (!isNotification) {
      sendResponse({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || String(err) },
      });
    }
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  while (true) {
    const newlineIdx = buffer.indexOf("\n");
    if (newlineIdx < 0) break;
    const line = buffer.slice(0, newlineIdx).trim();
    buffer = buffer.slice(newlineIdx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      handleMessage(msg);
    } catch {}
  }
});
