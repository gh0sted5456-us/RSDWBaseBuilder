/**
 * Architect Drafting Layouts, Multi-Story Floor Stepper, Smart Fill (Foundations / Walls / Floors / Roof),
 * Construction Paper World Relief toggle, and Collapsible Assets / Selection Side Panels.
 */

const ASSETS_COLLAPSED_KEY = "RSDWBaseBuilder.assetsCollapsed.v1";
const INSPECTOR_COLLAPSED_KEY = "RSDWBaseBuilder.inspectorCollapsed.v1";
const DEFAULT_PITCH_CM = 300;
const STORY_HEIGHT_CM = 300;

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function scorePieceMatch(target, includePatterns, excludePatterns = []) {
  const hay = `${target.display_name || ""} ${target.asset_stem || ""} ${target.catalog_path || ""}`.toLowerCase();
  for (const ex of excludePatterns) {
    if (ex.test(hay)) return -1;
  }
  let score = 0;
  for (let i = 0; i < includePatterns.length; i++) {
    if (includePatterns[i].test(hay)) score += (includePatterns.length - i) * 10;
  }
  return score;
}

function buildKitPalette(bridge) {
  const catalog = bridge.getCatalog?.();
  const targets = (catalog?.targets || []).filter((t) => t.asset_kind === "building_piece");
  const groups = new Map();

  // Group into Vanilla tiers + each installed Mod Kit
  for (const t of targets) {
    let key = "vanilla-all";
    let label = "Vanilla (Standard)";
    if (t.is_modded) {
      key = `mod:${t.mod_kit_id || t.mod_kit_name || "custom"}`;
      label = `Mod: ${t.mod_kit_name || t.mod_kit_id || "Custom Kit"}`;
    } else {
      const cat = String(t.catalog_path || "").toLowerCase();
      if (cat.includes("tier 4") || cat.includes("umbral") || cat.includes("sandstone")) {
        key = "vanilla-t4";
        label = "Vanilla — Tier 4 (Umbral Sands)";
      } else if (cat.includes("tier 3") || cat.includes("fellhollow") || cat.includes("gothic")) {
        key = "vanilla-t3";
        label = "Vanilla — Tier 3 (Fellhollow)";
      } else if (cat.includes("tier 2") || cat.includes("stone") || cat.includes("oak")) {
        key = "vanilla-t2";
        label = "Vanilla — Tier 2 (Stone / Oak)";
      } else {
        key = "vanilla-t1";
        label = "Vanilla — Tier 1 (Timber)";
      }
    }
    if (!groups.has(key)) groups.set(key, { key, label, targets: [] });
    groups.get(key).targets.push(t);
  }

  function pickBest(pool, inc, exc) {
    let best = null;
    let bestScore = 0;
    for (const t of pool) {
      const s = scorePieceMatch(t, inc, exc);
      if (s > bestScore) {
        bestScore = s;
        best = t;
      }
    }
    return best;
  }

  // Strictly exclude lights/torches/props/medium/small pieces when picking core structural tiles
  const STRUCT_EXCL = /torch|sconce|lamp|lantern|mount|bracket|banner|flag|trophy|shelf|rack|mirror|sign|picture|painting|tapestry|decor|plant|flower|candle|brazier|medium|small|tiny|mini|short|quarter|half|tri|wedge|corner|curved|round|stair|step|hatch|trap|rail|fence|balustrade|pillar|post|beam|column|trim|finial/;

  const allPool = targets;
  const palettes = [];
  for (const g of groups.values()) {
    const p = g.targets;
    const foundation =
      p.find((t) => /^square\s+foundation$/i.test(String(t.display_name || "").trim())) ||
      pickBest(p, [/^.*square\s*foundation.*$/, /foundation/], [STRUCT_EXCL]) ||
      pickBest(allPool, [/^square\s*foundation$/, /square\s*foundation/], [STRUCT_EXCL]);
    const wall =
      p.find((t) => /^(wood\s+|timber\s+|stone\s+|brick\s+|sandstone\s+)?wall$/i.test(String(t.display_name || "").trim())) ||
      pickBest(p, [/\bwall\b/], [STRUCT_EXCL, /window|door|arch|gable|slope|angle|double/]) ||
      pickBest(allPool, [/^(wood\s+|timber\s+|stone\s+)?wall$/, /\bwall\b/], [STRUCT_EXCL, /window|door|arch|gable|slope/]);
    const doorway =
      pickBest(p, [/wall\s*with\s*(single\s*)?door\s*frame/, /doorway|door\s*frame|door\s*wall|archway/], [STRUCT_EXCL, /window|double/]) ||
      pickBest(p, [/doorway|door\s*frame|door\s*wall/], [STRUCT_EXCL, /window/]) ||
      wall;
    const windowWall =
      pickBest(p, [/wall\s*with\s*window\s*frame/, /window\s*wall|window\s*frame/], [STRUCT_EXCL, /door|shutter|roof/]) ||
      pickBest(p, [/window/], [STRUCT_EXCL, /door|shutter|roof/]) ||
      wall;
    const floor =
      p.find((t) => /^square\s+(floor|tile)$/i.test(String(t.display_name || "").trim())) ||
      pickBest(p, [/square\s*floor|floor\s*tile|ceiling/, /floor/], [STRUCT_EXCL, /foundation|roof|wall/]) ||
      foundation;
    const roof =
      pickBest(p, [/45.*roof|30.*roof|sloped\s*roof|roof\s*tile/, /roof/], [STRUCT_EXCL, /hip|valley|inverted|ridge|gable|cap/]) ||
      pickBest(p, [/roof/], [STRUCT_EXCL]) ||
      floor;

    if (foundation || wall) {
      palettes.push({
        key: g.key,
        label: g.label,
        count: p.length,
        foundation,
        wall,
        doorway,
        windowWall,
        floor,
        roof,
      });
    }
  }
  palettes.sort((a, b) => a.label.localeCompare(b.label));
  return palettes;
}

export function initArchitectTools({ bridge, getActiveTheme }) {
  // =========================================================================
  // 1. Collapsible & Pop-Out (External Window) Assets & Selection Columns
  // =========================================================================
  const builderShell = document.querySelector(".builder-shell");
  const assetPanel = document.querySelector(".asset-panel");
  const inspectorPanel = document.querySelector(".inspector");
  const workspaceEl = document.querySelector(".workspace");

  let assetsCollapsed = false;
  let inspectorCollapsed = false;
  const popouts = {
    assets: null, // { win, observer, placeholder }
    inspector: null,
  };
  try {
    assetsCollapsed = localStorage.getItem(ASSETS_COLLAPSED_KEY) === "1";
    inspectorCollapsed = localStorage.getItem(INSPECTOR_COLLAPSED_KEY) === "1";
  } catch {}

  function applyPanelCollapse() {
    const assetsOut = Boolean(popouts.assets && !popouts.assets.win?.closed);
    const inspectorOut = Boolean(popouts.inspector && !popouts.inspector.win?.closed);

    document.documentElement.classList.toggle("is-assets-collapsed", assetsCollapsed && !assetsOut);
    document.documentElement.classList.toggle("is-inspector-collapsed", inspectorCollapsed && !inspectorOut);
    document.documentElement.classList.toggle("is-assets-popped", assetsOut);
    document.documentElement.classList.toggle("is-inspector-popped", inspectorOut);

    const leftTab = document.getElementById("dock-tab-assets");
    const rightTab = document.getElementById("dock-tab-inspector");
    if (leftTab) {
      leftTab.hidden = !(assetsCollapsed || assetsOut);
      leftTab.classList.toggle("is-popped", assetsOut);
      leftTab.title = assetsOut ? "Click to dock Assets back into main window" : "Restore Assets column";
      leftTab.innerHTML = assetsOut ? `<span>↙ Dock Assets</span>` : `<span>» Assets</span>`;
    }
    if (rightTab) {
      rightTab.hidden = !(inspectorCollapsed || inspectorOut);
      rightTab.classList.toggle("is-popped", inspectorOut);
      rightTab.title = inspectorOut ? "Click to dock Selection & Placed back into main window" : "Restore Selection & Placed column";
      rightTab.innerHTML = inspectorOut ? `<span>Dock Selection ↙</span>` : `<span>Selection «</span>`;
    }
    try {
      localStorage.setItem(ASSETS_COLLAPSED_KEY, assetsCollapsed ? "1" : "0");
      localStorage.setItem(INSPECTOR_COLLAPSED_KEY, inspectorCollapsed ? "1" : "0");
    } catch {}
    setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
      bridge.markRenderActive?.(600);
    }, 60);
  }

  function syncThemeToPopout(extWin) {
    if (!extWin || extWin.closed) return;
    try {
      const src = document.documentElement;
      const dst = extWin.document.documentElement;
      dst.className = "is-desktop is-popout-window";
      dst.dataset.theme = src.dataset.theme || "dark";
      dst.dataset.themeFamily = src.dataset.themeFamily || "standard";
    } catch {}
  }

  function dockPanel(kind) {
    const entry = popouts[kind];
    const panelEl = kind === "assets" ? assetPanel : inspectorPanel;
    popouts[kind] = null;
    if (entry?.observer) {
      try { entry.observer.disconnect(); } catch {}
    }
    if (panelEl && builderShell) {
      panelEl.classList.remove("is-in-popout");
      if (kind === "assets") {
        if (workspaceEl && workspaceEl.parentNode === builderShell) {
          builderShell.insertBefore(panelEl, workspaceEl);
        } else {
          builderShell.prepend(panelEl);
        }
        assetsCollapsed = false;
      } else {
        builderShell.appendChild(panelEl);
        inspectorCollapsed = false;
      }
    }
    if (entry?.win && !entry.win.closed) {
      try {
        entry.closing = true;
        entry.win.close();
      } catch {}
    }
    applyPanelCollapse();
  }

  function popOutPanel(kind) {
    const panelEl = kind === "assets" ? assetPanel : inspectorPanel;
    if (!panelEl) return false;
    const existing = popouts[kind];
    if (existing?.win && !existing.win.closed) {
      try { existing.win.focus(); } catch {}
      return true;
    }
    const isAssets = kind === "assets";
    const frameName = isAssets ? "rsdw-panel-assets" : "rsdw-panel-inspector";
    const w = isAssets ? 372 : 356;
    const h = Math.max(540, Math.min(920, window.outerHeight || 820));
    const left = Math.max(
      0,
      isAssets
        ? (window.screenX || 80) - w - 12
        : (window.screenX || 80) + (window.outerWidth || 1280) + 12
    );
    const top = Math.max(0, window.screenY || 60);
    const extWin = window.open("", frameName, `width=${w},height=${h},left=${Math.round(left)},top=${Math.round(top)},resizable=yes`);
    if (!extWin) {
      bridge.showNotice?.("Unable to open external panel window.");
      return false;
    }

    const doc = extWin.document;
    doc.open();
    doc.write(`<!doctype html>
<html lang="en" class="is-desktop is-popout-window">
<head>
  <meta charset="utf-8" />
  <base href="${esc(window.location.href)}" />
  <title>${isAssets ? "Assets — RSDW Base Builder" : "Selection & Placed — RSDW Base Builder"}</title>
</head>
<body class="popout-body">
  <header class="popout-topbar">
    <div class="popout-topbar__title">
      <span class="popout-topbar__dot"></span>
      <strong>${isAssets ? "Assets Catalog" : "Selection & Placed"}</strong>
    </div>
    <button type="button" id="popout-dock-btn" class="popout-dock-btn" title="Dock this column back into the main studio window">↙ Dock Back</button>
  </header>
  ${isAssets ? `<div class="popout-hint">Click any piece, then click inside the 3D viewport to place (Wheel rotates · Esc cancels).</div>` : ""}
  <main id="popout-host" class="popout-host"></main>
</body>
</html>`);
    doc.close();

    // Clone all main stylesheets so every theme, sub-theme & component rule renders identically
    for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
      try {
        doc.head.appendChild(doc.importNode(node, true));
      } catch {}
    }

    syncThemeToPopout(extWin);

    // Live-sync theme/sub-theme/family changes from main window
    const observer = new MutationObserver(() => syncThemeToPopout(extWin));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-family"],
    });

    const host = doc.getElementById("popout-host");
    panelEl.classList.add("is-in-popout");
    host.appendChild(panelEl);

    const entry = { win: extWin, observer, closing: false };
    popouts[kind] = entry;

    doc.getElementById("popout-dock-btn")?.addEventListener("click", () => {
      dockPanel(kind);
    });

    const onExternalClose = () => {
      if (entry.closing) return;
      entry.closing = true;
      dockPanel(kind);
    };
    extWin.addEventListener("beforeunload", onExternalClose);
    extWin.addEventListener("pagehide", onExternalClose);

    // Clear collapsed flag on the panel itself so it is fully expanded in the external window
    if (isAssets) assetsCollapsed = false;
    else inspectorCollapsed = false;

    applyPanelCollapse();
    bridge.showNotice?.(`${isAssets ? "Assets" : "Selection & Placed"} opened in external window — viewport expanded.`);
    return true;
  }

  window.addEventListener("beforeunload", () => {
    for (const kind of ["assets", "inspector"]) {
      const entry = popouts[kind];
      if (entry?.win && !entry.win.closed) {
        try {
          entry.closing = true;
          entry.win.close();
        } catch {}
      }
    }
  });

  if (assetPanel) {
    const header = assetPanel.querySelector(".panel-header");
    if (header && !header.querySelector("#btn-collapse-assets")) {
      const actions = document.createElement("div");
      actions.className = "panel-header-actions";

      const popBtn = document.createElement("button");
      popBtn.id = "btn-popout-assets";
      popBtn.type = "button";
      popBtn.className = "panel-collapse-btn panel-popout-btn";
      popBtn.title = "Pop out Assets into an external window";
      popBtn.setAttribute("aria-label", "Pop out Assets into an external window");
      popBtn.innerHTML = `<svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><path d="M5.5 2.5H3a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V8.5M8 2h4v4M12 2 6.5 7.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      popBtn.addEventListener("click", () => popOutPanel("assets"));

      const btn = document.createElement("button");
      btn.id = "btn-collapse-assets";
      btn.type = "button";
      btn.className = "panel-collapse-btn";
      btn.title = "Minimize Assets panel";
      btn.setAttribute("aria-label", "Minimize Assets panel");
      btn.textContent = "«";
      btn.addEventListener("click", () => {
        assetsCollapsed = true;
        applyPanelCollapse();
      });

      actions.appendChild(popBtn);
      actions.appendChild(btn);
      header.appendChild(actions);
    }
  }

  if (inspectorPanel) {
    const header = inspectorPanel.querySelector(".panel-header");
    if (header && !header.querySelector("#btn-collapse-inspector")) {
      const actions = document.createElement("div");
      actions.className = "panel-header-actions";

      const popBtn = document.createElement("button");
      popBtn.id = "btn-popout-inspector";
      popBtn.type = "button";
      popBtn.className = "panel-collapse-btn panel-popout-btn";
      popBtn.title = "Pop out Selection & Placed into an external window";
      popBtn.setAttribute("aria-label", "Pop out Selection & Placed into an external window");
      popBtn.innerHTML = `<svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true"><path d="M5.5 2.5H3a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V8.5M8 2h4v4M12 2 6.5 7.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      popBtn.addEventListener("click", () => popOutPanel("inspector"));

      const btn = document.createElement("button");
      btn.id = "btn-collapse-inspector";
      btn.type = "button";
      btn.className = "panel-collapse-btn";
      btn.title = "Minimize Selection & Placed panel";
      btn.setAttribute("aria-label", "Minimize Selection & Placed panel");
      btn.textContent = "»";
      btn.addEventListener("click", () => {
        inspectorCollapsed = true;
        applyPanelCollapse();
      });

      actions.appendChild(popBtn);
      actions.appendChild(btn);
      header.appendChild(actions);
    }
  }

  if (workspaceEl) {
    const stage = document.getElementById("builder-stage") || workspaceEl;
    if (!document.getElementById("dock-tab-assets")) {
      const tabL = document.createElement("button");
      tabL.id = "dock-tab-assets";
      tabL.type = "button";
      tabL.className = "edge-dock-tab edge-dock-tab--left";
      tabL.title = "Restore Assets column";
      tabL.innerHTML = `<span>» Assets</span>`;
      tabL.hidden = !assetsCollapsed;
      tabL.addEventListener("click", () => {
        if (popouts.assets && !popouts.assets.win?.closed) {
          dockPanel("assets");
        } else {
          assetsCollapsed = false;
          applyPanelCollapse();
        }
      });
      stage.appendChild(tabL);
    }
    if (!document.getElementById("dock-tab-inspector")) {
      const tabR = document.createElement("button");
      tabR.id = "dock-tab-inspector";
      tabR.type = "button";
      tabR.className = "edge-dock-tab edge-dock-tab--right";
      tabR.title = "Restore Selection & Placed column";
      tabR.innerHTML = `<span>Selection «</span>`;
      tabR.hidden = !inspectorCollapsed;
      tabR.addEventListener("click", () => {
        if (popouts.inspector && !popouts.inspector.win?.closed) {
          dockPanel("inspector");
        } else {
          inspectorCollapsed = false;
          applyPanelCollapse();
        }
      });
      stage.appendChild(tabR);
    }
  }

  applyPanelCollapse();

  // =========================================================================
  // 2. Drafting Layout Bar (3D / Top-Down Plan / Front / Side / Iso) + Floor Stepper + Smart Fill Toggle
  // =========================================================================
  const projectWs = document.getElementById("project-workspace");
  let smartFillOpen = false;
  let smartFillPanel = null;
  let selectedKitKey = "";

  if (projectWs && !document.getElementById("architect-layout-bar")) {
    const bar = document.createElement("div");
    bar.id = "architect-layout-bar";
    bar.className = "architect-layout-bar";
    bar.innerHTML = `
      <div class="arch-seg" role="group" aria-label="Drafting view layout">
        <button type="button" data-arch-layout="3d" aria-pressed="true" title="3D Perspective view">3D</button>
        <button type="button" data-arch-layout="top" aria-pressed="false" title="2D Top-Down Floor Plan (Orthographic)">Top Plan</button>
        <button type="button" data-arch-layout="front" aria-pressed="false" title="Front Architectural Elevation">Front</button>
        <button type="button" data-arch-layout="side" aria-pressed="false" title="Side Architectural Elevation">Side</button>
        <button type="button" data-arch-layout="iso" aria-pressed="false" title="Isometric 3D Axonometric">Iso</button>
      </div>
      <div class="arch-floor-stepper" title="Active story height (Plane Z) for Top-Down Floor Plan & Smart Fill">
        <button type="button" id="arch-floor-down" title="Drop 1 story (-300 cm)">−</button>
        <span id="arch-floor-label">Floor 1</span>
        <button type="button" id="arch-floor-up" title="Raise 1 story (+300 cm)">+</button>
      </div>
      <button type="button" id="arch-smart-fill-toggle" class="arch-smart-btn" aria-pressed="false" title="Open Smart Fill for Foundations, Perimeter Walls, Floors & Roofs">Smart Fill</button>
    `;

    // Insert cleanly before #world-workspace
    const worldWs = document.getElementById("world-workspace");
    if (worldWs) projectWs.insertBefore(bar, worldWs);
    else projectWs.appendChild(bar);

    function syncLayoutButtons(layout) {
      for (const b of bar.querySelectorAll("[data-arch-layout]")) {
        b.setAttribute("aria-pressed", String(b.dataset.archLayout === layout));
      }
    }

    function syncFloorLabel() {
      const z = bridge.getFloorHeightCm?.() || 0;
      const story = Math.round(z / STORY_HEIGHT_CM) + 1;
      const lbl = bar.querySelector("#arch-floor-label");
      if (lbl) lbl.textContent = `Floor ${story} (${z}cm)`;
    }

    for (const b of bar.querySelectorAll("[data-arch-layout]")) {
      b.addEventListener("click", () => {
        const next = b.dataset.archLayout;
        bridge.setDraftingLayout?.(next);
        syncLayoutButtons(next);
        bridge.showNotice?.(
          next === "top"
            ? "Top-Down 2D Floor Plan — pan & zoom like blueprint drafting paper"
            : `View Layout: ${b.textContent}`
        );
      });
    }

    bar.querySelector("#arch-floor-down")?.addEventListener("click", () => {
      const cur = bridge.getFloorHeightCm?.() || 0;
      bridge.setFloorHeightCm?.(cur - STORY_HEIGHT_CM);
      syncFloorLabel();
    });
    bar.querySelector("#arch-floor-up")?.addEventListener("click", () => {
      const cur = bridge.getFloorHeightCm?.() || 0;
      bridge.setFloorHeightCm?.(cur + STORY_HEIGHT_CM);
      syncFloorLabel();
    });
    document.getElementById("free-plane-z")?.addEventListener("change", syncFloorLabel);
    window.addEventListener("rsdw:drafting-layout-changed", (e) => {
      syncLayoutButtons(e.detail?.layout || "3d");
    });
    syncFloorLabel();

    // =========================================================================
    // 3. World View "Paper Relief" Checkbox (Construction Paper Hills & Valleys)
    // =========================================================================
    const worldWsEl = document.getElementById("world-workspace");
    if (worldWsEl && !document.getElementById("world-paper-relief-toggle")) {
      const paperLbl = document.createElement("label");
      paperLbl.className = "ws-toolbar-check world-paper-toggle";
      paperLbl.title = "Toggle Construction Paper topographic contour relief (hills, valleys & inked elevation contours)";
      paperLbl.innerHTML = `<input id="world-paper-relief-toggle" type="checkbox" ${getActiveTheme?.() === "architect" ? "checked" : ""} /> Paper Relief`;
      const coords = document.getElementById("world-cursor-coords");
      if (coords) worldWsEl.insertBefore(paperLbl, coords);
      else worldWsEl.appendChild(paperLbl);

      paperLbl.querySelector("input")?.addEventListener("change", (e) => {
        bridge.setWorldPaperTheme?.(e.target.checked);
      });
    }

    // =========================================================================
    // 4. Smart Fill Architect Panel (Foundations / Perimeter Walls / Floors / Roofs)
    // =========================================================================
    const stageEl = document.getElementById("builder-stage");
    smartFillPanel = document.createElement("aside");
    smartFillPanel.id = "arch-smart-fill-panel";
    smartFillPanel.className = "arch-smart-panel";
    smartFillPanel.hidden = true;
    if (stageEl) stageEl.appendChild(smartFillPanel);

    const state = {
      cols: 4,
      rows: 3,
      pitchCm: DEFAULT_PITCH_CM,
      autoDoor: true,
      altWindows: true,
      status: "",
    };

    function getActivePalette() {
      const palettes = buildKitPalette(bridge);
      if (!palettes.length) return { palettes: [], current: null };
      let current = palettes.find((p) => p.key === selectedKitKey) || palettes[0];
      selectedKitKey = current.key;
      return { palettes, current };
    }

    async function runSmartFillFoundations() {
      const { current } = getActivePalette();
      if (!current?.foundation) {
        bridge.showNotice?.("No foundation piece found in the selected kit.");
        return;
      }
      const cols = Math.max(1, Math.min(20, Math.round(Number(state.cols) || 4)));
      const rows = Math.max(1, Math.min(20, Math.round(Number(state.rows) || 3)));
      const pitch = Math.max(100, Math.min(600, Number(state.pitchCm) || DEFAULT_PITCH_CM));
      const baseZ = bridge.getFloorHeightCm?.() || 0;

      // Center grid around origin (or around active selection center if user highlighted a reference)
      let ox = -((cols - 1) * pitch) / 2;
      let oy = -((rows - 1) * pitch) / 2;
      const sel = bridge.getSelectedPlacements?.();
      if (sel?.items?.length === 1) {
        ox = sel.items[0].x;
        oy = sel.items[0].y;
      }

      const specs = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          specs.push({
            target_id: current.foundation.target_id,
            x: Math.round(ox + c * pitch),
            y: Math.round(oy + r * pitch),
            z: baseZ,
            yaw: 0,
            collection: `Smart Fill (${current.label.replace(/^Mod:\s*/i, "")})`,
          });
        }
      }
      const res = await bridge.placePieces(specs, { focus_after: true, recordUndo: true });
      state.status = `Placed ${res.count} foundation(s) (${cols}×${rows}) at Z=${baseZ} cm.`;
      bridge.showNotice?.(state.status);
      renderSmartFillPanel();
    }

    function collectFootprintCells(pitch) {
      const baseZ = bridge.getFloorHeightCm?.() || 0;
      const sel = bridge.getSelectedPlacements?.();
      const listed = bridge.listPlaced?.({ limit: 2000 })?.placements || [];
      const sourcePool = sel?.items?.length ? sel.items : listed;

      // Filter to foundations / floors near the active floor level Z (within +/- 140cm)
      let floorLike = sourcePool.filter((p) => {
        const name = String(p.display_name || "").toLowerCase();
        const isBase = /foundation|floor|tile|deck|slab|platform/.test(name) && !/roof|wall/.test(name);
        return isBase && Math.abs((p.z || 0) - baseZ) <= 140;
      });
      if (!floorLike.length) {
        floorLike = sourcePool.filter((p) => Math.abs((p.z || 0) - baseZ) <= 140);
      }
      if (!floorLike.length) return { cells: new Map(), baseZ };

      // Snap existing pieces to integer grid coordinates relative to the first piece
      const refX = floorLike[0].x || 0;
      const refY = floorLike[0].y || 0;
      const cells = new Map();
      for (const p of floorLike) {
        const gx = Math.round(((p.x || 0) - refX) / pitch);
        const gy = Math.round(((p.y || 0) - refY) / pitch);
        const key = `${gx},${gy}`;
        if (!cells.has(key)) {
          cells.set(key, { gx, gy, x: refX + gx * pitch, y: refY + gy * pitch, z: p.z || baseZ });
        }
      }
      return { cells, baseZ: floorLike[0].z || baseZ };
    }

    async function runSmartFillWalls() {
      const { current } = getActivePalette();
      if (!current?.wall) {
        bridge.showNotice?.("No wall piece found in the selected kit.");
        return;
      }
      const pitch = Math.max(100, Math.min(600, Number(state.pitchCm) || DEFAULT_PITCH_CM));
      const { cells, baseZ } = collectFootprintCells(pitch);
      if (!cells.size) {
        bridge.showNotice?.("Place or highlight foundations on this floor first, then click Auto-Wall Perimeter.");
        return;
      }

      const half = pitch / 2;
      const dirs = [
        { dx: 0, dy: 1, ex: 0, ey: half, yaw: 0, side: "front" },
        { dx: 0, dy: -1, ex: 0, ey: -half, yaw: 180, side: "back" },
        { dx: 1, dy: 0, ex: half, ey: 0, yaw: 90, side: "right" },
        { dx: -1, dy: 0, ex: -half, ey: 0, yaw: 270, side: "left" },
      ];

      const edges = [];
      for (const cell of cells.values()) {
        for (const d of dirs) {
          if (!cells.has(`${cell.gx + d.dx},${cell.gy + d.dy}`)) {
            edges.push({
              x: Math.round(cell.x + d.ex),
              y: Math.round(cell.y + d.ey),
              z: Math.round(baseZ),
              yaw: d.yaw,
              side: d.side,
            });
          }
        }
      }

      if (!edges.length) {
        bridge.showNotice?.("No exposed outer perimeter edges found.");
        return;
      }

      // Pick centered front edge for automatic Doorway if enabled
      let doorIndex = -1;
      if (state.autoDoor && current.doorway) {
        const frontEdges = edges
          .map((e, idx) => ({ e, idx }))
          .filter((o) => o.e.side === "front")
          .sort((a, b) => a.e.x - b.e.x);
        if (frontEdges.length) {
          doorIndex = frontEdges[Math.floor(frontEdges.length / 2)].idx;
        }
      }

      const specs = edges.map((e, idx) => {
        let target = current.wall;
        if (idx === doorIndex && current.doorway) {
          target = current.doorway;
        } else if (state.altWindows && current.windowWall && idx % 2 === 1) {
          target = current.windowWall;
        }
        return {
          target_id: target.target_id,
          x: e.x,
          y: e.y,
          z: e.z,
          yaw: e.yaw,
          collection: `Smart Fill Walls (Z=${baseZ})`,
        };
      });

      const res = await bridge.placePieces(specs, { focus_after: false, recordUndo: true });
      state.status = `Auto-walled ${res.count} perimeter edge(s)${doorIndex >= 0 ? " with front doorway" : ""}.`;
      bridge.showNotice?.(state.status);
      renderSmartFillPanel();
    }

    async function runSmartFillCeiling() {
      const { current } = getActivePalette();
      const target = current?.floor || current?.foundation;
      if (!target) {
        bridge.showNotice?.("No floor or ceiling piece found in the selected kit.");
        return;
      }
      const pitch = Math.max(100, Math.min(600, Number(state.pitchCm) || DEFAULT_PITCH_CM));
      const { cells, baseZ } = collectFootprintCells(pitch);
      if (!cells.size) {
        bridge.showNotice?.("Place or highlight foundations on this floor first.");
        return;
      }
      const ceilZ = Math.round(baseZ + STORY_HEIGHT_CM);
      const specs = [...cells.values()].map((c) => ({
        target_id: target.target_id,
        x: Math.round(c.x),
        y: Math.round(c.y),
        z: ceilZ,
        yaw: 0,
        collection: `Smart Fill Ceiling (Z=${ceilZ})`,
      }));
      const res = await bridge.placePieces(specs, { focus_after: false, recordUndo: true });
      state.status = `Filled ${res.count} ceiling/upper floor tile(s) at Z=${ceilZ} cm.`;
      bridge.showNotice?.(state.status);
      renderSmartFillPanel();
    }

    async function runSmartFillRoof() {
      const { current } = getActivePalette();
      const target = current?.roof || current?.floor;
      if (!target) {
        bridge.showNotice?.("No roof piece found in the selected kit.");
        return;
      }
      const pitch = Math.max(100, Math.min(600, Number(state.pitchCm) || DEFAULT_PITCH_CM));
      const { cells, baseZ } = collectFootprintCells(pitch);
      if (!cells.size) {
        bridge.showNotice?.("Place or highlight foundations first to auto-cap with a roof.");
        return;
      }
      const roofZ = Math.round(baseZ + STORY_HEIGHT_CM);
      const ys = [...cells.values()].map((c) => c.gy);
      const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
      const specs = [...cells.values()].map((c) => ({
        target_id: target.target_id,
        x: Math.round(c.x),
        y: Math.round(c.y),
        z: roofZ,
        yaw: c.gy <= midY ? 180 : 0,
        collection: `Smart Fill Roof (Z=${roofZ})`,
      }));
      const res = await bridge.placePieces(specs, { focus_after: false, recordUndo: true });
      state.status = `Capped footprint with ${res.count} roof piece(s) at Z=${roofZ} cm.`;
      bridge.showNotice?.(state.status);
      renderSmartFillPanel();
    }

    function renderSmartFillPanel() {
      if (!smartFillPanel) return;
      smartFillPanel.hidden = !smartFillOpen;
      const toggleBtn = document.getElementById("arch-smart-fill-toggle");
      if (toggleBtn) toggleBtn.setAttribute("aria-pressed", String(smartFillOpen));
      if (!smartFillOpen) return;

      const { palettes, current } = getActivePalette();
      smartFillPanel.innerHTML = `
        <div class="arch-smart-panel__head">
          <div>
            <div class="arch-smart-panel__eyebrow">ARCHITECT DRAFTING TOOLS</div>
            <div class="arch-smart-panel__title">Smart Fill &amp; Floor Plan</div>
          </div>
          <button type="button" class="ws-icon-btn" id="arch-sf-close" title="Close Smart Fill">×</button>
        </div>
        <div class="arch-smart-panel__body">
          <label class="arch-sf-field">
            <span>Building Kit / Material</span>
            <select id="arch-sf-kit">
              ${palettes
                .map(
                  (p) =>
                    `<option value="${esc(p.key)}" ${p.key === current?.key ? "selected" : ""}>${esc(p.label)} (${p.count})</option>`
                )
                .join("")}
            </select>
          </label>
          <div class="arch-sf-grid3">
            <label class="arch-sf-field">
              <span>Width (Cols)</span>
              <input id="arch-sf-cols" type="number" min="1" max="20" value="${state.cols}" />
            </label>
            <label class="arch-sf-field">
              <span>Depth (Rows)</span>
              <input id="arch-sf-rows" type="number" min="1" max="20" value="${state.rows}" />
            </label>
            <label class="arch-sf-field">
              <span>Grid Pitch</span>
              <input id="arch-sf-pitch" type="number" step="50" min="100" max="600" value="${state.pitchCm}" />
            </label>
          </div>
          <div class="arch-sf-checks">
            <label><input type="checkbox" id="arch-sf-door" ${state.autoDoor ? "checked" : ""} /> Auto Front Doorway</label>
            <label><input type="checkbox" id="arch-sf-win" ${state.altWindows ? "checked" : ""} /> Window Bays</label>
          </div>
          <div class="arch-sf-actions">
            <button type="button" id="arch-sf-found" class="arch-sf-btn arch-sf-btn--primary">Fill Foundations (${state.cols}×${state.rows})</button>
            <button type="button" id="arch-sf-walls" class="arch-sf-btn arch-sf-btn--accent">Auto-Wall Perimeter</button>
            <button type="button" id="arch-sf-ceil" class="arch-sf-btn">Fill Floor / Ceiling</button>
            <button type="button" id="arch-sf-roof" class="arch-sf-btn">Fill Roof Cap</button>
          </div>
          ${
            current
              ? `<div class="arch-sf-summary">
                   <div><strong>Foundation:</strong> ${esc(current.foundation?.display_name || "—")}</div>
                   <div><strong>Wall:</strong> ${esc(current.wall?.display_name || "—")}</div>
                   <div><strong>Door / Window:</strong> ${esc(current.doorway?.display_name || "—")} / ${esc(current.windowWall?.display_name || "—")}</div>
                 </div>`
              : ""
          }
          ${state.status ? `<div class="arch-sf-status">${esc(state.status)}</div>` : ""}
        </div>
      `;

      smartFillPanel.querySelector("#arch-sf-close")?.addEventListener("click", () => {
        smartFillOpen = false;
        renderSmartFillPanel();
      });
      smartFillPanel.querySelector("#arch-sf-kit")?.addEventListener("change", (e) => {
        selectedKitKey = e.target.value;
        renderSmartFillPanel();
      });
      smartFillPanel.querySelector("#arch-sf-cols")?.addEventListener("input", (e) => {
        state.cols = Math.max(1, Math.min(20, Number(e.target.value) || 1));
        const btn = smartFillPanel.querySelector("#arch-sf-found");
        if (btn) btn.textContent = `Fill Foundations (${state.cols}×${state.rows})`;
      });
      smartFillPanel.querySelector("#arch-sf-rows")?.addEventListener("input", (e) => {
        state.rows = Math.max(1, Math.min(20, Number(e.target.value) || 1));
        const btn = smartFillPanel.querySelector("#arch-sf-found");
        if (btn) btn.textContent = `Fill Foundations (${state.cols}×${state.rows})`;
      });
      smartFillPanel.querySelector("#arch-sf-pitch")?.addEventListener("input", (e) => {
        state.pitchCm = Number(e.target.value) || DEFAULT_PITCH_CM;
      });
      smartFillPanel.querySelector("#arch-sf-door")?.addEventListener("change", (e) => {
        state.autoDoor = e.target.checked;
      });
      smartFillPanel.querySelector("#arch-sf-win")?.addEventListener("change", (e) => {
        state.altWindows = e.target.checked;
      });
      smartFillPanel.querySelector("#arch-sf-found")?.addEventListener("click", () => runSmartFillFoundations());
      smartFillPanel.querySelector("#arch-sf-walls")?.addEventListener("click", () => runSmartFillWalls());
      smartFillPanel.querySelector("#arch-sf-ceil")?.addEventListener("click", () => runSmartFillCeiling());
      smartFillPanel.querySelector("#arch-sf-roof")?.addEventListener("click", () => runSmartFillRoof());
    }

    bar.querySelector("#arch-smart-fill-toggle")?.addEventListener("click", () => {
      smartFillOpen = !smartFillOpen;
      renderSmartFillPanel();
    });

    return {
      setSmartFillOpen: (open) => {
        smartFillOpen = Boolean(open);
        renderSmartFillPanel();
      },
      setAssetsCollapsed: (v) => {
        assetsCollapsed = Boolean(v);
        applyPanelCollapse();
      },
      setInspectorCollapsed: (v) => {
        inspectorCollapsed = Boolean(v);
        applyPanelCollapse();
      },
      popOutAssets: () => popOutPanel("assets"),
      dockAssets: () => dockPanel("assets"),
      popOutInspector: () => popOutPanel("inspector"),
      dockInspector: () => dockPanel("inspector"),
      getPopoutState: () => ({
        assetsPopped: Boolean(popouts.assets && !popouts.assets.win?.closed),
        inspectorPopped: Boolean(popouts.inspector && !popouts.inspector.win?.closed),
      }),
      syncPaperToggle: (enabled) => {
        const cb = document.getElementById("world-paper-relief-toggle");
        if (cb) cb.checked = Boolean(enabled);
      },
      runSmartFillFoundations,
      runSmartFillWalls,
      runSmartFillCeiling,
      runSmartFillRoof,
    };
  }
  return null;
}
