/**
 * Script Console & Live MCP RPC Handler for RSDW Base Builder Offline Edition.
 * Gives humans (via docked Script Console) and AI agents (via MCP Bridge) a clean
 * async `builder` API for procedural construction with vanilla and modded pieces.
 */

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const SCRIPT_TEMPLATES = {
  modded_platform: {
    label: "3×3 Modded Foundation Platform",
    code: `// Find modded foundations from installed kits (falls back to vanilla)
const found = builder.search("foundation", { modded_only: true, limit: 5 }).items;
const piece = found[0] || builder.search("foundation", { limit: 1 }).items[0];
if (!piece) throw new Error("No foundation piece found");

builder.log("Using piece:", piece.display_name, piece.target_id);
const res = await builder.placeGrid(piece.target_id, {
  cols: 3,
  rows: 3,
  spacingX: 300,
  spacingY: 300,
  z: 0,
  collection: "Scripted Platform",
});
await builder.setAnchor(res.placed[0].id);
builder.focus();
return { piece: piece.display_name, placed: res.count };`,
  },
  circular_tower: {
    label: "Circular Ring / Tower",
    code: `// Build a 2-story circular ring using modded walls (or vanilla)
const walls = builder.search("wall", { modded_only: true, limit: 5 }).items;
const wall = walls[0] || builder.search("wall", { limit: 1 }).items[0];
if (!wall) throw new Error("No wall piece found");

const floor1 = await builder.placeRing(wall.target_id, {
  count: 10,
  radius: 500,
  z: 0,
  faceCenter: true,
  collection: "Scripted Tower",
});
const floor2 = await builder.placeRing(wall.target_id, {
  count: 10,
  radius: 500,
  z: 300,
  faceCenter: true,
  collection: "Scripted Tower",
});
builder.focus();
return { wall: wall.display_name, totalPlaced: floor1.count + floor2.count };`,
  },
  inspect_kits: {
    label: "List Installed Mod Kits & Snaps",
    code: `const kits = builder.kits();
builder.log("Installed Mod Kits:", kits.length);
for (const k of kits) {
  builder.log(\` - \${k.kit_name} (\${k.piece_count} pieces, id=\${k.kit_id})\`);
}
const sample = builder.search("", { modded_only: true, limit: 5 }).items;
if (sample[0]) {
  const info = builder.pieceInfo(sample[0].target_id);
  builder.log("Sample modded piece snaps:", info.snaps?.plugs?.length || 0);
  return { kits: kits.length, sample: info };
}
return { kits };`,
  },
  export_build: {
    label: "Export Current Build JSON",
    code: `const json = builder.exportJson({ build_name: "Scripted Build" });
builder.log(\`Exported \${json.count} building pieces, \${json.item_count} items, \${json.actors.length} actors.\`);
return { schema: json.schema, count: json.count, firstPiece: json.pieces[0] || null };`,
  },
};

function formatConsoleArg(val) {
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

export function initBuilderConsole(bridge) {
  const api = window.rsdwDesktop;
  if (!api?.isDesktop || !bridge) return null;

  let drawerOpen = false;
  let mcpInfo = null;
  const outputEntries = [];

  function appendLog(level, text) {
    outputEntries.push({
      ts: new Date().toLocaleTimeString(),
      level,
      text: String(text),
    });
    if (outputEntries.length > 200) outputEntries.shift();
    renderLog();
  }

  // Create the ergonomic `builder` scripting API
  function createBuilderApi(logCollector = null) {
    const emitLog = (level, ...args) => {
      const msg = args.map(formatConsoleArg).join(" ");
      appendLog(level, msg);
      if (logCollector) logCollector.push({ level, text: msg });
    };

    const builder = {
      log: (...args) => emitLog("info", ...args),
      kits: () => bridge.getModKits(),
      search: (query = "", opts = {}) => bridge.searchAssets({ query, ...opts }),
      pieceInfo: (target) => bridge.getPieceInfo(target),
      snaps: (target) => bridge.getPieceInfo(target).snaps,
      scene: (opts = {}) => bridge.listPlaced(opts),
      stats: () => bridge.getSceneStats(),
      place: async (target, opts = {}) => {
        const res = await bridge.placePieces([{ target, ...opts }], {
          collection: opts.collection || "",
          focus_after: opts.focus_after ?? false,
        });
        return res.placed[0];
      },
      placeBatch: (pieces, opts = {}) => bridge.placePieces(pieces, opts),
      placeGrid: async (
        target,
        { cols = 3, rows = 3, spacingX = 300, spacingY = 300, origin = [0, 0], z = 0, yaw = 0, collection = "Scripted Grid", focus_after = false } = {}
      ) => {
        const ox = Number(origin?.[0] || 0);
        const oy = Number(origin?.[1] || 0);
        const items = [];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            items.push({
              target,
              x: ox + c * spacingX,
              y: oy + r * spacingY,
              z,
              yaw,
            });
          }
        }
        return bridge.placePieces(items, { collection, focus_after });
      },
      placeRing: async (
        target,
        { count = 8, radius = 450, center = [0, 0], z = 0, faceCenter = true, yawOffset = 0, collection = "Scripted Ring", focus_after = false } = {}
      ) => {
        const cx = Number(center?.[0] || 0);
        const cy = Number(center?.[1] || 0);
        const items = [];
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2;
          const x = cx + Math.cos(angle) * radius;
          const y = cy + Math.sin(angle) * radius;
          const deg = (angle * 180) / Math.PI;
          const yaw = (faceCenter ? deg + 90 : deg) + yawOffset;
          items.push({ target, x, y, z, yaw });
        }
        return bridge.placePieces(items, { collection, focus_after });
      },
      remove: (ids) => bridge.removePieces(ids),
      clear: () => bridge.clearBuild(),
      undo: () => bridge.undo(),
      select: (ids) => bridge.selectIds(ids),
      setAnchor: (id) => bridge.setAnchor(id),
      createCollection: (name) => bridge.createCollection(name),
      focus: (ids = []) => bridge.focusCamera(ids),
      exportJson: (opts = {}) => bridge.exportBuildJson(opts),
      export3d: (opts = {}) => bridge.export3dAsset(opts),
      screenshot: (opts = {}) => bridge.captureViewportScreenshot(opts),
    };

    const scriptConsole = {
      log: (...args) => emitLog("info", ...args),
      info: (...args) => emitLog("info", ...args),
      warn: (...args) => emitLog("warn", ...args),
      error: (...args) => emitLog("error", ...args),
    };

    return { builder, scriptConsole };
  }

  async function executeScript(code, { source = "console" } = {}) {
    const logs = [];
    const { builder, scriptConsole } = createBuilderApi(logs);
    const started = performance.now();
    try {
      const fn = new AsyncFunction("builder", "console", code);
      const returnValue = await fn(builder, scriptConsole);
      const elapsedMs = Math.round(performance.now() - started);
      if (returnValue !== undefined) {
        appendLog("ok", `[${source} ${elapsedMs}ms] => ${formatConsoleArg(returnValue)}`);
      } else {
        appendLog("ok", `[${source} ${elapsedMs}ms] Completed.`);
      }
      return { ok: true, elapsedMs, logs, result: returnValue ?? null };
    } catch (err) {
      const msg = err?.stack || err?.message || String(err);
      appendLog("error", `[${source}] ${msg}`);
      throw err;
    }
  }

  // Wire live MCP RPC channel from Electron main process -> live editor
  api.onBridgeRpc(async ({ requestId, method, params }) => {
    try {
      let result;
      switch (method) {
        case "list_mod_kits":
          result = { kits: bridge.getModKits() };
          break;
        case "search_assets":
          result = bridge.searchAssets(params || {});
          break;
        case "get_piece_info":
          result = bridge.getPieceInfo(params?.target);
          break;
        case "get_scene":
          result = bridge.listPlaced(params || {});
          break;
        case "place_pieces":
          result = await bridge.placePieces(params?.pieces || [], {
            collection: params?.collection || "",
            focus_after: params?.focus_after ?? true,
          });
          appendLog("info", `[MCP] Placed ${result.count} piece(s).`);
          break;
        case "remove_pieces":
          result = bridge.removePieces(params?.ids || []);
          appendLog("info", `[MCP] Removed ${result.removed} piece(s).`);
          break;
        case "clear_build":
          result = bridge.clearBuild();
          appendLog("info", `[MCP] Cleared ${result.cleared} piece(s).`);
          break;
        case "set_anchor":
          result = bridge.setAnchor(params?.id);
          break;
        case "focus_camera":
          result = bridge.focusCamera(params?.ids || []);
          break;
        case "run_script":
          result = await executeScript(String(params?.code || ""), { source: "MCP" });
          break;
        case "export_build":
          result = bridge.exportBuildJson({ build_name: params?.build_name || "" });
          break;
        case "export_3d":
          result = await bridge.export3dAsset({
            buildName: params?.build_name || "",
            format: params?.format || "glb",
            combineMode: params?.combine_mode || "merged",
            centerOrigin: params?.center_origin !== false,
            selectedOnly: Boolean(params?.selected_only),
            scaleMode: params?.scale_mode || "meters",
            includeBlenderScript: params?.include_blender_script !== false,
          });
          break;
        case "capture_viewport":
          result = bridge.captureViewportScreenshot(params || {});
          break;
        default:
          throw new Error(`Unknown MCP bridge method: ${method}`);
      }
      api.sendBridgeRpcReply(requestId, { ok: true, result });
    } catch (err) {
      api.sendBridgeRpcReply(requestId, { ok: false, error: err?.message || String(err) });
    }
  });
  api.signalBridgeReady?.();

  // Mount docked bottom Script Console & MCP Bridge drawer
  const drawer = document.createElement("section");
  drawer.id = "rsdw-console-drawer";
  drawer.className = "rsdw-console-drawer";
  drawer.hidden = true;
  drawer.setAttribute("aria-label", "Script Console and MCP Bridge");
  drawer.innerHTML = `
    <header class="rsdw-console__header">
      <div class="rsdw-console__title-row">
        <span class="rsdw-console__eyebrow">Script Console &amp; MCP Bridge</span>
        <span id="rsdw-mcp-status-pill" class="rsdw-source-tag rsdw-source-tag--runeschema">MCP Bridge Active</span>
      </div>
      <div class="rsdw-btn-row">
        <select id="rsdw-console-template" class="rsdw-console__select" aria-label="Load script template">
          <option value="">Load Template...</option>
          ${Object.entries(SCRIPT_TEMPLATES)
            .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
            .join("")}
        </select>
        <button id="rsdw-console-run" type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Run Script (Ctrl+Enter)</button>
        <button id="rsdw-console-export" type="button" class="rsdw-btn rsdw-btn--sm">Save Build JSON</button>
        <button id="rsdw-console-copy-mcp" type="button" class="rsdw-btn rsdw-btn--sm">Copy MCP Config</button>
        <button id="rsdw-console-clear-log" type="button" class="rsdw-btn rsdw-btn--sm">Clear Log</button>
        <button id="rsdw-console-close" type="button" class="rsdw-modal__close" aria-label="Close Console">&times;</button>
      </div>
    </header>
    <div class="rsdw-console__split">
      <div class="rsdw-console__editor-pane">
        <textarea id="rsdw-console-code" class="rsdw-console__textarea" spellcheck="false" placeholder="// Write async JS using the \`builder\` API (Ctrl+Enter to run)...">${SCRIPT_TEMPLATES.modded_platform.code}</textarea>
      </div>
      <div class="rsdw-console__output-pane">
        <div class="rsdw-console__output-head">
          <span>Output &amp; Live MCP Activity</span>
          <span id="rsdw-mcp-url-label" class="rsdw-muted rsdw-mono"></span>
        </div>
        <div id="rsdw-console-log" class="rsdw-console__log"></div>
      </div>
    </div>
  `;
  document.body.appendChild(drawer);

  const codeEl = drawer.querySelector("#rsdw-console-code");
  const logEl = drawer.querySelector("#rsdw-console-log");
  const templateEl = drawer.querySelector("#rsdw-console-template");
  const mcpUrlLabel = drawer.querySelector("#rsdw-mcp-url-label");
  const mcpStatusPill = drawer.querySelector("#rsdw-mcp-status-pill");

  function renderLog() {
    if (!logEl) return;
    logEl.innerHTML = outputEntries
      .map(
        (e) =>
          `<div class="rsdw-console__line rsdw-console__line--${e.level}"><span class="rsdw-console__ts">${e.ts}</span><pre>${e.text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")}</pre></div>`
      )
      .join("");
    logEl.scrollTop = logEl.scrollHeight;
  }

  async function loadMcpStatus() {
    try {
      mcpInfo = await api.getMcpConfig();
      if (mcpUrlLabel) mcpUrlLabel.textContent = mcpInfo?.bridgeUrl ? `${mcpInfo.bridgeUrl}/api/mcp/rpc` : "";
      if (mcpStatusPill && mcpInfo?.bridgePort) {
        mcpStatusPill.textContent = `MCP Online :${mcpInfo.bridgePort}`;
      }
    } catch {}
  }

  function setOpen(open) {
    drawerOpen = Boolean(open);
    drawer.hidden = !drawerOpen;
    document.documentElement.classList.toggle("is-console-open", drawerOpen);
    window.dispatchEvent(new CustomEvent("rsdw-console-toggled", { detail: { open: drawerOpen } }));
    if (drawerOpen) {
      loadMcpStatus();
      codeEl?.focus();
    }
  }

  templateEl?.addEventListener("change", () => {
    const key = templateEl.value;
    if (key && SCRIPT_TEMPLATES[key] && codeEl) {
      codeEl.value = SCRIPT_TEMPLATES[key].code;
    }
    templateEl.value = "";
  });

  async function runCurrentCode() {
    const code = codeEl?.value || "";
    if (!code.trim()) return;
    try {
      await executeScript(code, { source: "Console" });
    } catch {}
  }

  drawer.querySelector("#rsdw-console-run")?.addEventListener("click", runCurrentCode);
  drawer.querySelector("#rsdw-console-clear-log")?.addEventListener("click", () => {
    outputEntries.length = 0;
    renderLog();
  });
  drawer.querySelector("#rsdw-console-close")?.addEventListener("click", () => setOpen(false));
  drawer.querySelector("#rsdw-console-export")?.addEventListener("click", async () => {
    const data = bridge.exportBuildJson({});
    const res = await api.saveExportFile("scripted_build.json", data);
    if (!res?.canceled) {
      appendLog("ok", `Saved build JSON (${data.count} pieces) to ${res.filePath}`);
      bridge.showNotice("Exported Build JSON");
    }
  });
  drawer.querySelector("#rsdw-console-copy-mcp")?.addEventListener("click", async () => {
    if (!mcpInfo) await loadMcpStatus();
    if (!mcpInfo?.configJson) return;
    try {
      await navigator.clipboard.writeText(mcpInfo.configJson);
      appendLog("ok", `Copied MCP server config to clipboard:\n${mcpInfo.configJson}`);
      bridge.showNotice("Copied MCP Server Config");
    } catch {
      appendLog("info", `MCP server config:\n${mcpInfo.configJson}`);
    }
  });

  codeEl?.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      runCurrentCode();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const start = codeEl.selectionStart;
      const end = codeEl.selectionEnd;
      codeEl.value = codeEl.value.slice(0, start) + "  " + codeEl.value.slice(end);
      codeEl.selectionStart = codeEl.selectionEnd = start + 2;
    }
  });

  api.onToggleConsole?.(() => setOpen(!drawerOpen));

  loadMcpStatus();
  appendLog("info", "Script Console & MCP Bridge ready. Press Ctrl+Enter to run scripts or connect an MCP client.");

  const controller = {
    isOpen: () => drawerOpen,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!drawerOpen),
    run: (code) => executeScript(code, { source: "API" }),
  };
  window.__RSDW_CONSOLE__ = controller;
  return controller;
}
