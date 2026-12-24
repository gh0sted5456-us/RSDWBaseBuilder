/**
 * Offline / Online World Save (.sav) Inspector, Template Extractor & World Edit Mode UI.
 * Lets users:
 *  - Toggle loading buildings from any local or dedicated-server `.sav` onto the 3D World Map & 3D Editor
 *  - Refresh & inspect detected bases/clusters (what pieces they contain and where they sit in the world)
 *  - Highlight any building or custom selection and export it completely offline as a normalized template or preset
 *  - Implant builds directly into `.sav` files (Append or Replace, with automatic `.bak` backup)
 *  - Enable World Edit Mode to surgically remove highlighted pieces or entire bases directly from `.sav` files
 */

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtCoords(pt) {
  if (!Array.isArray(pt) || pt.length < 3) return "—";
  return `X ${Math.round(pt[0]).toLocaleString()} · Y ${Math.round(pt[1]).toLocaleString()} · Z ${Math.round(pt[2]).toLocaleString()} cm`;
}

export function initWorldSaveUi({ api, bridge, openSavePresetModal }) {
  if (!api?.listWorldSaves) return null;

  const state = {
    saves: [],
    selectedPath: "",
    showOverlay: false,
    worldEditMode: false,
    drawerCollapsed: false,
    loading: false,
    error: "",
    statusMsg: "",
    activeSave: null, // result from api.readWorldSave
    implantMode: "append", // "append" | "replace"
    useWorldFocusOffset: false,
  };

  // --- 1. Wire World Map toolbar controls (if present in index.html) ---
  const loadToggle = document.getElementById("ws-load-toggle");
  const saveSelect = document.getElementById("ws-save-select");
  const refreshBtn = document.getElementById("ws-refresh-btn");
  const browseBtn = document.getElementById("ws-browse-btn");
  const editModeToggle = document.getElementById("ws-edit-mode-toggle");

  // --- 2. Create sleek floating World Save Inspector drawer inside #builder-stage ---
  const stageEl = document.getElementById("builder-stage");
  const drawerEl = document.createElement("aside");
  drawerEl.id = "ws-drawer";
  drawerEl.className = "ws-drawer";
  drawerEl.hidden = true;
  if (stageEl) stageEl.appendChild(drawerEl);

  // --- 3. Create sleek floating Selection / World Edit Mode action bar ---
  const selBarEl = document.createElement("div");
  selBarEl.id = "ws-selection-bar";
  selBarEl.className = "ws-selection-bar";
  selBarEl.hidden = true;
  if (stageEl) stageEl.appendChild(selBarEl);

  function syncToolbarControls() {
    if (loadToggle) loadToggle.checked = state.showOverlay;
    if (editModeToggle) {
      editModeToggle.checked = state.worldEditMode;
      editModeToggle.closest("label")?.classList.toggle("is-world-edit-active", state.worldEditMode);
    }
    if (saveSelect) {
      const prev = state.selectedPath;
      saveSelect.innerHTML = "";
      if (!state.saves.length) {
        saveSelect.add(new Option("No .sav found (Browse…)", ""));
      } else {
        for (const s of state.saves) {
          const label = `${s.name} (${s.pieceCount} pc${s.pieceCount === 1 ? "" : "s"})${s.isCustom ? " ★" : ""}`;
          saveSelect.add(new Option(label, s.filePath));
        }
      }
      if (prev && [...saveSelect.options].some((o) => o.value === prev)) {
        saveSelect.value = prev;
      } else if (state.saves.length) {
        const preferred = state.saves.find((s) => s.pieceCount > 0) || state.saves[0];
        state.selectedPath = preferred.filePath;
        saveSelect.value = state.selectedPath;
      }
    }
  }

  async function refreshSavesList({ autoReadIfActive = true } = {}) {
    state.error = "";
    try {
      const res = await api.listWorldSaves();
      state.saves = Array.isArray(res?.saves) ? res.saves : [];
      if (!state.selectedPath && state.saves.length) {
        const preferred = state.saves.find((s) => s.pieceCount > 0) || state.saves[0];
        state.selectedPath = preferred.filePath;
      }
      syncToolbarControls();
      if (autoReadIfActive && state.showOverlay && state.selectedPath) {
        await loadActiveSave({ loadIntoScene: false });
      } else {
        renderDrawer();
      }
    } catch (err) {
      state.error = err?.message || String(err);
      renderDrawer();
    }
    window.dispatchEvent(new CustomEvent("rsdw:world-saves-updated", { detail: { saves: state.saves } }));
    return state.saves;
  }

  async function loadActiveSave({ savPath = "", loadIntoScene = false } = {}) {
    const targetPath = savPath || state.selectedPath;
    if (!targetPath) {
      state.activeSave = null;
      bridge.setWorldSaveOverlay?.([]);
      renderDrawer();
      return null;
    }
    state.selectedPath = targetPath;
    state.loading = true;
    state.error = "";
    renderDrawer();
    try {
      const data = await api.readWorldSave(targetPath);
      state.activeSave = data;
      state.loading = false;
      state.statusMsg = `Loaded ${data.saveName}.sav — ${data.pieceCount} piece(s) in ${data.clusters?.length || 0} structure(s).`;
      syncToolbarControls();
      if (state.showOverlay) {
        bridge.setWorldSaveOverlay?.(data.clusters || []);
      }
      if (loadIntoScene) {
        await loadSaveBuildingsIntoEditor({ clusterId: "" });
      }
      renderDrawer();
      renderSelectionBar();
      return data;
    } catch (err) {
      state.loading = false;
      state.error = err?.message || String(err);
      renderDrawer();
      return null;
    }
  }

  async function loadSaveBuildingsIntoEditor({ clusterId = "", append = false } = {}) {
    if (!state.activeSave) {
      await loadActiveSave({ loadIntoScene: false });
    }
    const save = state.activeSave;
    if (!save) throw new Error("No world save selected.");
    const allResolved = (save.buildJson?.pieces || []);
    const chosenPieces = clusterId
      ? allResolved.filter((p) => p.save_cluster_id === clusterId)
      : allResolved;
    if (!chosenPieces.length) {
      throw new Error(
        save.pieceCount > 0
          ? `Found ${save.pieceCount} piece(s), but none matched installed catalog PersistenceIDs (sync modded kits to resolve modded pieces).`
          : `World save "${save.saveName}.sav" has 0 buildings.`
      );
    }
    const clusterObj = clusterId ? (save.clusters || []).find((c) => c.clusterId === clusterId) : null;
    const payload = {
      schema: "rsdwtools.buildings.v1",
      name: clusterObj ? `${save.saveName} — ${clusterObj.name}` : `${save.saveName} (World Save)`,
      pieces: chosenPieces,
    };
    const imp = await bridge.importBuildJsonData(payload, {
      filename: `${save.saveName}.json`,
      append,
    });
    if (clusterId) {
      bridge.selectSaveCluster?.(clusterId);
    } else {
      bridge.focusCamera?.([]);
    }
    state.statusMsg = `Loaded ${imp.imported} piece(s) from ${save.saveName}.sav into 3D Editor${imp.skipped ? ` (${imp.skipped} unmapped skipped)` : ""}.`;
    bridge.showNotice?.(state.statusMsg);
    renderDrawer();
    renderSelectionBar();
    return imp;
  }

  async function exportHighlightedAsOfflineTemplate() {
    try {
      const sel = bridge.getSelectedPlacements?.();
      if (!sel || !sel.count) {
        bridge.showNotice?.("Highlight one or more pieces first to export as an offline template.");
        return;
      }
      const json = bridge.exportSelectedBuildJson({
        build_name: `${state.activeSave?.saveName || "RSDW"}_Template_${sel.count}pcs`,
        normalizeOrigin: true,
      });
      const defaultName = `${(json.name || "offline_template").replace(/[^a-z0-9_-]+/gi, "_")}.json`;
      const res = await api.saveExportFile(defaultName, json);
      if (!res?.canceled) {
        state.statusMsg = `Exported ${sel.count} highlighted piece(s) offline to ${res.filePath || defaultName}`;
        bridge.showNotice?.(`Exported offline template (${sel.count} pieces)!`);
        renderDrawer();
      }
    } catch (err) {
      state.error = err?.message || String(err);
      bridge.showNotice?.(state.error);
      renderDrawer();
    }
  }

  function saveHighlightedAsPreset() {
    try {
      const sel = bridge.getSelectedPlacements?.();
      if (!sel || !sel.count) {
        bridge.showNotice?.("Highlight one or more pieces first to save as a preset.");
        return;
      }
      const json = bridge.exportSelectedBuildJson({
        build_name: `${state.activeSave?.saveName || "Highlighted"} Base (${sel.count} pcs)`,
        normalizeOrigin: true,
      });
      openSavePresetModal?.({ overrideBuildJson: json });
    } catch (err) {
      bridge.showNotice?.(err?.message || String(err));
    }
  }

  async function exportClusterAsOfflineTemplate(cluster) {
    if (!state.activeSave || !cluster) return;
    const pieces = (state.activeSave.buildJson?.pieces || []).filter((p) => p.save_cluster_id === cluster.clusterId);
    if (!pieces.length) {
      bridge.showNotice?.("This cluster has no resolved catalog pieces to export as a template.");
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    for (const p of pieces) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (p.z < minZ) minZ = p.z;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const normalized = pieces.map((p) => ({
      ...p,
      x: Math.round((p.x - cx) * 100) / 100,
      y: Math.round((p.y - cy) * 100) / 100,
      z: Math.round((p.z - minZ) * 100) / 100,
    }));
    const json = {
      schema: "rsdwtools.buildings.v1",
      name: `${state.activeSave.saveName} - ${cluster.name}`,
      count: normalized.length,
      pieces: normalized,
    };
    const defaultName = `${state.activeSave.saveName}_${cluster.clusterId}.json`.replace(/[^a-z0-9_.-]+/gi, "_");
    const res = await api.saveExportFile(defaultName, json);
    if (!res?.canceled) {
      state.statusMsg = `Exported ${cluster.name} offline (${normalized.length} pcs).`;
      bridge.showNotice?.(state.statusMsg);
      renderDrawer();
    }
  }

  async function removePieceIdsFromWorldSave({ savPath, pieceIds, label, removeFromEditorIds = [] }) {
    if (!state.worldEditMode) {
      bridge.showNotice?.("Enable World Edit Mode first to remove buildings directly from a .sav file.");
      return null;
    }
    const targetPath = savPath || state.selectedPath;
    if (!targetPath) throw new Error("No world save selected.");
    const ok = api.confirmDialog
      ? await api.confirmDialog({
          title: "World Edit Mode — Remove Pieces",
          message: `Permanently remove ${label} (${pieceIds.length} piece${pieceIds.length === 1 ? "" : "s"}) from:\n\n${targetPath}\n\nAn automatic .bak backup will be saved alongside the file.`,
          confirmLabel: "Remove Pieces",
        })
      : true;
    if (!ok) return null;

    state.error = "";
    state.statusMsg = `Removing ${pieceIds.length} piece(s) from world save...`;
    renderDrawer();
    try {
      const res = await api.removeFromWorldSave({
        savPath: targetPath,
        pieceIds,
        backup: true,
      });
      if (removeFromEditorIds.length) {
        bridge.removePieces?.(removeFromEditorIds);
      }
      state.statusMsg = `Removed ${res.removedCount} piece(s) from ${targetPath.split(/[\\/]/).pop()} (${res.remainingPieceCount} remaining; backup created).`;
      bridge.showNotice?.(state.statusMsg);
      await refreshSavesList({ autoReadIfActive: false });
      await loadActiveSave({ savPath: targetPath, loadIntoScene: false });
      return res;
    } catch (err) {
      state.error = err?.message || String(err);
      bridge.showNotice?.(state.error);
      renderDrawer();
      return null;
    }
  }

  async function implantCurrentBuildIntoSave({
    savPath = "",
    mode = state.implantMode,
    offsetCm = null,
    selectedOnly = false,
  } = {}) {
    const targetPath = savPath || state.selectedPath;
    if (!targetPath) throw new Error("Choose or browse for a .sav world save first.");
    const buildJson = selectedOnly
      ? bridge.exportSelectedBuildJson({ normalizeOrigin: false })
      : bridge.exportBuildJson({});
    if (!buildJson?.pieces?.length) {
      throw new Error("Current build has 0 building pieces to implant.");
    }
    const actionWord = mode === "replace" ? "REPLACE ALL existing world buildings with" : "APPEND";
    const ok = api.confirmDialog
      ? await api.confirmDialog({
          title: "Implant into World Save",
          message: `Implant ${buildJson.pieces.length} building piece(s) into:\n\n${targetPath}\n\nMode: ${actionWord} ${buildJson.pieces.length} piece(s).\nAn automatic .bak backup will be created before writing.`,
          confirmLabel: "Implant",
        })
      : true;
    if (!ok) return null;

    state.error = "";
    state.statusMsg = `Implanting ${buildJson.pieces.length} piece(s) into world save...`;
    renderDrawer();
    const res = await api.implantWorldSave({
      savPath: targetPath,
      buildJson,
      mode,
      offsetCm,
      backup: true,
    });
    state.statusMsg = `Implanted ${res.implantedCount} piece(s) into ${targetPath.split(/[\\/]/).pop()} (total ${res.totalPieceCount}${res.skippedCount ? `, ${res.skippedCount} unresolved skipped` : ""}). Backup saved.`;
    bridge.showNotice?.(state.statusMsg);
    await refreshSavesList({ autoReadIfActive: false });
    if (state.showOverlay) {
      await loadActiveSave({ savPath: targetPath, loadIntoScene: false });
    } else {
      renderDrawer();
    }
    return res;
  }

  function renderSelectionBar() {
    const sel = bridge.getSelectedPlacements?.();
    const saveCount = sel?.savePieceIds?.length || 0;
    // Keep the 3D viewport clean when editing a single normal piece; show the selection export bar
    // for multi-piece selections or world-save (.sav) pieces.
    if (!sel || !sel.count || (sel.count < 2 && saveCount === 0)) {
      selBarEl.hidden = true;
      return;
    }
    selBarEl.hidden = false;
    const canDeleteFromSave = state.worldEditMode && saveCount > 0;
    selBarEl.innerHTML = `
      <span class="ws-sel-count"><strong>${sel.count}</strong> selected${saveCount ? ` (${saveCount} from .sav)` : ""}</span>
      <button type="button" class="desktop-btn" id="ws-sel-export-tpl" title="Export only the highlighted building as a normalized offline JSON template">Export Highlighted Template</button>
      <button type="button" class="desktop-btn desktop-btn--accent" id="ws-sel-save-preset" title="Save only the highlighted building into your Preset Library">Save as Preset</button>
      ${
        canDeleteFromSave
          ? `<button type="button" class="desktop-btn desktop-btn--danger" id="ws-sel-delete-sav" title="World Edit Mode: Permanently remove highlighted pieces from the .sav world save">Remove from .sav (${saveCount})</button>`
          : ""
      }
    `;
    selBarEl.querySelector("#ws-sel-export-tpl")?.addEventListener("click", () => exportHighlightedAsOfflineTemplate());
    selBarEl.querySelector("#ws-sel-save-preset")?.addEventListener("click", () => saveHighlightedAsPreset());
    selBarEl.querySelector("#ws-sel-delete-sav")?.addEventListener("click", () => {
      removePieceIdsFromWorldSave({
        savPath: sel.saveFilePath || state.selectedPath,
        pieceIds: sel.savePieceIds,
        label: "the highlighted pieces",
        removeFromEditorIds: sel.items.filter((i) => i.save_piece_id > 0).map((i) => i.id),
      });
    });
  }

  function renderDrawer() {
    if (!state.showOverlay) {
      drawerEl.hidden = true;
      return;
    }
    drawerEl.hidden = false;
    const save = state.activeSave;
    const clusters = save?.clusters || [];
    drawerEl.classList.toggle("is-world-edit", state.worldEditMode);
    drawerEl.classList.toggle("is-collapsed", state.drawerCollapsed);

    drawerEl.innerHTML = `
      <div class="ws-drawer__head">
        <div>
          <div class="ws-drawer__eyebrow">${state.worldEditMode ? "WORLD EDIT MODE • LIVE .SAV" : "WORLD SAVE INSPECTOR"}</div>
          <div class="ws-drawer__title">${save ? `${esc(save.saveName)}.sav` : "Select a World Save"}</div>
        </div>
        <div class="ws-drawer__head-actions">
          <button type="button" class="ws-icon-btn" id="ws-d-refresh" title="Refresh buildings from .sav">↻</button>
          <button type="button" class="ws-icon-btn" id="ws-d-collapse" title="Collapse or expand panel">${state.drawerCollapsed ? "+" : "−"}</button>
          <button type="button" class="ws-icon-btn" id="ws-d-close" title="Hide save buildings overlay">×</button>
        </div>
      </div>
      ${
        state.drawerCollapsed
          ? ""
          : `
      <div class="ws-drawer__body">
        <div class="ws-drawer__controls">
          <select id="ws-d-select" class="desktop-select" aria-label="World save file">
            ${
              state.saves.length
                ? state.saves
                    .map(
                      (s) =>
                        `<option value="${esc(s.filePath)}" ${s.filePath === state.selectedPath ? "selected" : ""}>${esc(s.name)} (${s.pieceCount} pcs)${s.isCustom ? " ★" : ""}</option>`
                    )
                    .join("")
                : `<option value="">No local saves found</option>`
            }
          </select>
          <button type="button" class="desktop-btn" id="ws-d-browse" title="Browse for any offline or dedicated-server .sav">Browse…</button>
        </div>

        <label class="ws-edit-toggle ${state.worldEditMode ? "is-on" : ""}">
          <input type="checkbox" id="ws-d-edit-mode" ${state.worldEditMode ? "checked" : ""} />
          <span><strong>World Edit Mode</strong> — allow removing buildings directly from .sav</span>
        </label>

        ${state.loading ? `<div class="ws-note">Reading world save SPUD records…</div>` : ""}
        ${state.error ? `<div class="ws-error">${esc(state.error)}</div>` : ""}
        ${state.statusMsg ? `<div class="ws-status">${esc(state.statusMsg)}</div>` : ""}

        ${
          save
            ? `
          <div class="ws-meta-bar">
            <span><strong>${save.pieceCount}</strong> pieces</span>
            <span><strong>${save.resolvedCount}</strong> viewable</span>
            <span><strong>${clusters.length}</strong> base${clusters.length === 1 ? "" : "s"}</span>
          </div>
          <div class="ws-quick-row">
            <button type="button" class="desktop-btn desktop-btn--primary" id="ws-d-load-all" ${save.resolvedCount ? "" : "disabled"}>Load All into 3D</button>
            <button type="button" class="desktop-btn desktop-btn--accent" id="ws-d-implant">Implant Build → .sav</button>
          </div>
          <div class="ws-cluster-list">
            ${
              clusters.length
                ? clusters
                    .map(
                      (c) => `
                  <div class="ws-cluster-card" data-cluster-id="${esc(c.clusterId)}">
                    <div class="ws-cluster-card__top">
                      <strong>${esc(c.name)}</strong>
                      <span class="ws-cluster-card__badge">${c.resolvedCount}/${c.pieceCount} mapped</span>
                    </div>
                    <div class="ws-cluster-card__summary">${esc(c.summary || "Building pieces")}</div>
                    <div class="ws-cluster-card__coords">${esc(fmtCoords(c.centerCm))}</div>
                    <div class="ws-cluster-card__actions">
                      <button type="button" class="desktop-btn" data-ws-load-cluster="${esc(c.clusterId)}" ${c.resolvedCount ? "" : "disabled"}>Inspect 3D</button>
                      <button type="button" class="desktop-btn" data-ws-export-cluster="${esc(c.clusterId)}" ${c.resolvedCount ? "" : "disabled"}>Export Template</button>
                      ${
                        state.worldEditMode
                          ? `<button type="button" class="desktop-btn desktop-btn--danger" data-ws-delete-cluster="${esc(c.clusterId)}">Remove from .sav</button>`
                          : ""
                      }
                    </div>
                  </div>`
                    )
                    .join("")
                : `<div class="ws-note">No placed buildings found in ${esc(save.saveName)}.sav yet.</div>`
            }
          </div>
        `
            : `<div class="ws-note">Select a local save or browse for an online/dedicated-server <code>.sav</code> file.</div>`
        }
      </div>`
      }
    `;

    drawerEl.querySelector("#ws-d-refresh")?.addEventListener("click", () => refreshSavesList({ autoReadIfActive: true }));
    drawerEl.querySelector("#ws-d-collapse")?.addEventListener("click", () => {
      state.drawerCollapsed = !state.drawerCollapsed;
      renderDrawer();
    });
    drawerEl.querySelector("#ws-d-close")?.addEventListener("click", () => setShowOverlay(false));
    drawerEl.querySelector("#ws-d-select")?.addEventListener("change", (e) => {
      state.selectedPath = e.target.value;
      syncToolbarControls();
      loadActiveSave({ loadIntoScene: false });
    });
    drawerEl.querySelector("#ws-d-browse")?.addEventListener("click", () => browseForSave());
    drawerEl.querySelector("#ws-d-edit-mode")?.addEventListener("change", (e) => setWorldEditMode(e.target.checked));
    drawerEl.querySelector("#ws-d-load-all")?.addEventListener("click", () => {
      loadSaveBuildingsIntoEditor({ clusterId: "" }).catch((err) => {
        state.error = err?.message || String(err);
        renderDrawer();
      });
    });
    drawerEl.querySelector("#ws-d-implant")?.addEventListener("click", () => {
      implantCurrentBuildIntoSave({ mode: "append" }).catch((err) => {
        state.error = err?.message || String(err);
        bridge.showNotice?.(state.error);
        renderDrawer();
      });
    });

    for (const btn of drawerEl.querySelectorAll("[data-ws-load-cluster]")) {
      btn.addEventListener("click", () => {
        loadSaveBuildingsIntoEditor({ clusterId: btn.dataset.wsLoadCluster }).catch((err) => {
          state.error = err?.message || String(err);
          renderDrawer();
        });
      });
    }
    for (const btn of drawerEl.querySelectorAll("[data-ws-export-cluster]")) {
      btn.addEventListener("click", () => {
        const c = clusters.find((x) => x.clusterId === btn.dataset.wsExportCluster);
        if (c) exportClusterAsOfflineTemplate(c);
      });
    }
    for (const btn of drawerEl.querySelectorAll("[data-ws-delete-cluster]")) {
      btn.addEventListener("click", () => {
        const c = clusters.find((x) => x.clusterId === btn.dataset.wsDeleteCluster);
        if (!c) return;
        removePieceIdsFromWorldSave({
          savPath: save.filePath,
          pieceIds: c.pieceIds,
          label: c.name,
        });
      });
    }
  }

  async function browseForSave() {
    try {
      const res = await api.pickWorldSave();
      if (res?.canceled || !res?.filePath) return null;
      state.selectedPath = res.filePath;
      state.activeSave = res;
      state.showOverlay = true;
      await refreshSavesList({ autoReadIfActive: false });
      bridge.setWorldSaveOverlay?.(res.clusters || []);
      renderDrawer();
      renderSelectionBar();
      return res;
    } catch (err) {
      state.error = err?.message || String(err);
      bridge.showNotice?.(state.error);
      renderDrawer();
      return null;
    }
  }

  async function setShowOverlay(enabled) {
    state.showOverlay = Boolean(enabled);
    syncToolbarControls();
    if (state.showOverlay) {
      if (!state.saves.length) await refreshSavesList({ autoReadIfActive: false });
      if (state.selectedPath) {
        await loadActiveSave({ loadIntoScene: false });
      } else {
        renderDrawer();
      }
    } else {
      bridge.setWorldSaveOverlay?.([]);
      renderDrawer();
    }
  }

  function setWorldEditMode(enabled) {
    state.worldEditMode = Boolean(enabled);
    if (state.worldEditMode && !state.showOverlay) {
      setShowOverlay(true);
    } else {
      syncToolbarControls();
      renderDrawer();
      renderSelectionBar();
    }
  }

  // Bind toolbar events
  loadToggle?.addEventListener("change", () => setShowOverlay(loadToggle.checked));
  saveSelect?.addEventListener("change", () => {
    state.selectedPath = saveSelect.value;
    if (state.showOverlay) loadActiveSave({ loadIntoScene: false });
  });
  refreshBtn?.addEventListener("click", () => refreshSavesList({ autoReadIfActive: true }));
  browseBtn?.addEventListener("click", () => browseForSave());
  editModeToggle?.addEventListener("change", () => setWorldEditMode(editModeToggle.checked));

  // Clicking a glowing 3D base beacon on the World Map loads & highlights that building!
  window.addEventListener("rsdw:save-cluster-click", (e) => {
    const cluster = e.detail;
    if (!cluster) return;
    loadSaveBuildingsIntoEditor({ clusterId: cluster.clusterId }).catch((err) => {
      bridge.showNotice?.(err?.message || String(err));
    });
  });

  // Update floating selection / template / World Edit pill live as user clicks or box-selects
  window.addEventListener("rsdw:selection-changed", () => renderSelectionBar());

  // Initial background scan of local .sav files
  refreshSavesList({ autoReadIfActive: false });

  return {
    getState: () => ({ ...state }),
    refreshSavesList,
    loadActiveSave,
    loadSaveBuildingsIntoEditor,
    browseForSave,
    setShowOverlay,
    setWorldEditMode,
    implantCurrentBuildIntoSave,
    removePieceIdsFromWorldSave,
    exportHighlightedAsOfflineTemplate,
    saveHighlightedAsPreset,
  };
}
