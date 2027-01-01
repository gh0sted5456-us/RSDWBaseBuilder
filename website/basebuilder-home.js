function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const HOME_ICONS = {
  plus: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  cube: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M12 12 4 7.5M12 12l8-4.5M12 12v9"/></svg>`,
  search: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  refresh: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6L20 9"/><path d="M20 4v5h-5"/></svg>`,
  star: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17.4l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>`,
  starFill: `<svg class="rsdw-ico rsdw-ico--sm rsdw-ico--filled" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17.4l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>`,
  download: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 19h16"/></svg>`,
  check: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`,
  bolt: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 10-12h-7z"/></svg>`,
  dots: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18" cy="12" r="1.5" fill="currentColor"/></svg>`,
  chevron: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  copy: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  edit: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/></svg>`,
  export: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 19h16"/></svg>`,
  trash: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/></svg>`,
  external: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M10 14 20 4"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`,
};

export function initHomeHub({
  api,
  bridge,
  onOpenBuilder,
  onOpenLiveBridge,
  onOpenTab,
  onInstallBridgeAll,
  getInstalledKits,
  getLiveState,
  getBridgeHealth,
  getProfile,
  onStateChange,
}) {
  const ACTIVE_PROJECT_KEY = "rsdw.desktop.activeProjectId.v1";
  let presets = [];
  let projects = [];
  let favoriteIds = new Set();
  let downloadingIds = new Set();
  let activeProjectId = "";
  try {
    activeProjectId = window.localStorage.getItem(ACTIVE_PROJECT_KEY) || "";
  } catch {}
  let rsdwCatalog = { builds: [], prefabs: [], loaded: false, loading: false, source: "" };
  let filterMode = "all"; // projects | favorites | downloaded | all | user | bundled | rsdw_builds | rsdw_prefabs | nexus_buildings
  let modFilter = "all"; // all | modded | vanilla
  let pageLimit = 24;
  let searchText = "";
  let searchDebounce = 0;
  let isOpen = false;
  let statusNotice = "";
  let statusError = "";

  function setActiveProjectId(nextId) {
    activeProjectId = String(nextId || "");
    try {
      if (activeProjectId) window.localStorage.setItem(ACTIVE_PROJECT_KEY, activeProjectId);
      else window.localStorage.removeItem(ACTIVE_PROJECT_KEY);
    } catch {}
  }

  function formatProjectTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  let nexusBuildings = {
    loading: false,
    loaded: false,
    sort: "endorsements",
    items: [],
    totalCount: 0,
    categoryUrl: "https://www.nexusmods.com/games/runescapedragonwilds/mods?categoryName=Buildings",
    fromCache: false,
    offline: false,
    error: "",
  };

  async function loadHomeNexusBuildings({ force = false, sort = nexusBuildings.sort } = {}) {
    if (typeof api.listNexusCategoryMods !== "function") return;
    const sortChanged = sort !== nexusBuildings.sort;
    nexusBuildings.sort = sort;
    if (nexusBuildings.loading) return;
    if (!force && !sortChanged && nexusBuildings.loaded && !nexusBuildings.error) return;
    nexusBuildings.loading = true;
    nexusBuildings.error = "";
    if (isOpen && filterMode === "nexus_buildings") renderHome();
    try {
      const res = await api.listNexusCategoryMods({ category: "Buildings", sort: nexusBuildings.sort, limit: 40, force });
      nexusBuildings = {
        ...nexusBuildings,
        loading: false,
        loaded: true,
        items: res?.items || [],
        totalCount: Number(res?.totalCount || res?.items?.length || 0),
        categoryUrl: res?.categoryUrl || nexusBuildings.categoryUrl,
        fromCache: Boolean(res?.fromCache),
        offline: Boolean(res?.offline),
        error: "",
      };
    } catch (err) {
      nexusBuildings.loading = false;
      nexusBuildings.error = err?.message || String(err);
    }
    if (isOpen && filterMode === "nexus_buildings") renderHome();
  }

  // 1. Mount full-canvas Home Page view right below the 54px titlebar
  const homeView = document.createElement("section");
  homeView.id = "desktop-home-view";
  homeView.className = "rsdw-home";
  homeView.hidden = true;
  homeView.setAttribute("aria-label", "RSDW Base Builder Home");
  document.body.appendChild(homeView);

  // 2. Mount Save / Edit Preset Modal
  const saveBackdrop = document.createElement("div");
  saveBackdrop.id = "desktop-save-preset-modal";
  saveBackdrop.className = "rsdw-modal-backdrop rsdw-modal-backdrop--full";
  saveBackdrop.hidden = true;
  saveBackdrop.innerHTML = `
    <section class="rsdw-modal rsdw-modal--preset" role="dialog" aria-modal="true" aria-label="Save Build Preset">
      <header class="rsdw-modal__header">
        <div>
          <p id="sp-eyebrow" class="rsdw-modal__eyebrow">Preset &amp; Blueprint Library</p>
          <h2 id="sp-title" class="rsdw-modal__title">Save Build as Preset</h2>
          <p class="rsdw-modal__subtitle">Attach cover artwork, description, authorship, and live Nexus Mods links for any modded kits included in this build.</p>
        </div>
        <button id="sp-close" class="rsdw-modal__close" type="button" aria-label="Close">&times;</button>
      </header>
      <div id="sp-body" class="rsdw-modal__body"></div>
    </section>
  `;
  document.body.appendChild(saveBackdrop);

  const spBody = saveBackdrop.querySelector("#sp-body");
  const spTitle = saveBackdrop.querySelector("#sp-title");
  saveBackdrop.querySelector("#sp-close")?.addEventListener("click", closeSaveModal);
  // Only close on backdrop click when BOTH pointerdown AND click began directly on the backdrop
  // (prevents drag-highlighting text inside an input and releasing outside from closing the modal!)
  let saveBackdropPointerDown = false;
  saveBackdrop.addEventListener("pointerdown", (e) => {
    saveBackdropPointerDown = e.target === saveBackdrop;
  });
  saveBackdrop.addEventListener("click", (e) => {
    if (saveBackdropPointerDown && e.target === saveBackdrop) closeSaveModal();
    saveBackdropPointerDown = false;
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !saveBackdrop.hidden) {
      e.preventDefault();
      closeSaveModal();
    }
  });

  async function loadPresetsList() {
    if (typeof api.listFavorites === "function") {
      try {
        const favs = (await api.listFavorites()) || [];
        favoriteIds = new Set(favs.map((s) => String(s || "").trim()).filter(Boolean));
      } catch {}
    }
    if (typeof api.listProjects === "function") {
      try {
        projects = (await api.listProjects()) || [];
        if (activeProjectId && !projects.some((p) => p.id === activeProjectId)) {
          setActiveProjectId("");
        }
      } catch (err) {
        statusError = err?.message || String(err);
      }
    }
    if (typeof api.listPresets === "function") {
      try {
        presets = (await api.listPresets()) || [];
      } catch (err) {
        statusError = err?.message || String(err);
      }
    }
    if (!rsdwCatalog.loaded && !rsdwCatalog.loading && typeof api.listRsdwBuildsCatalog === "function") {
      rsdwCatalog.loading = true;
      api
        .listRsdwBuildsCatalog({ force: false })
        .then((res) => {
          rsdwCatalog = {
            builds: res?.builds || [],
            prefabs: res?.prefabs || [],
            loaded: true,
            loading: false,
            source: res?.source || "",
          };
          if (isOpen) renderHome();
        })
        .catch(() => {
          rsdwCatalog.loading = false;
        });
    }
    if (isOpen) renderHome();
    return presets;
  }

  async function saveActiveWorkspaceToProjects({ asCopy = false, overrideName = "", description = null } = {}) {
    if (typeof api.saveProject !== "function") {
      throw new Error("Project saving API is not available.");
    }
    const meta = bridge.getActiveBuildMeta?.() || {};
    let document = null;
    try {
      document = await bridge.captureProjectDocument?.();
    } catch {}
    let buildJson = null;
    try {
      buildJson = bridge.exportBuildJson?.({ build_name: overrideName || meta.buildName || "My Project" });
    } catch {}
    if (!document && !buildJson) {
      throw new Error("Could not capture the active workspace.");
    }
    let imageDataUrl = "";
    try {
      const shot = bridge.captureViewportScreenshot?.({ width: 960, height: 600 });
      if (shot?.dataUrl) imageDataUrl = shot.dataUrl;
    } catch {}

    const linked = !asCopy && activeProjectId ? projects.find((p) => p.id === activeProjectId) : null;
    const baseName =
      String(overrideName || "").trim() ||
      (asCopy
        ? `${linked?.name || meta.buildName || "My Project"} (Copy)`
        : linked?.name || meta.buildName || "My Dragonwilds Project");

    const saved = await api.saveProject({
      id: asCopy ? "" : linked?.id || "",
      name: baseName,
      description: description !== null ? description : linked?.description || "",
      document,
      buildJson,
      imageDataUrl,
      requiredMods: buildJson?.required_mods || meta.requiredMods || [],
      pieceCount: meta.placedCount ?? undefined,
      mode: meta.mode || "free",
    });
    if (!asCopy) {
      setActiveProjectId(saved.id);
      bridge.setBuildName?.(saved.name);
    }
    await loadPresetsList();
    return saved;
  }

  async function openSavedProjectIntoEditor(projectId) {
    statusError = "";
    statusNotice = "";
    try {
      const loaded = await api.getProject(projectId);
      if (!loaded) throw new Error("Project could not be loaded.");
      if (loaded.kind === "build" || loaded.document?.schema === "rsdwtools.buildings.v1") {
        await bridge.importBuildJsonData(loaded.document || loaded.buildJson, {
          filename: `${loaded.project.name}.json`,
          append: false,
        });
      } else {
        await bridge.openProjectDocument(loaded.document, { confirm: false });
      }
      setActiveProjectId(loaded.project.id);
      bridge.setBuildName?.(loaded.project.name);
      bridge.focusCamera?.([]);
      closeHome();
      onOpenBuilder?.();
      bridge.showNotice?.(`Opened project "${loaded.project.name}" (${loaded.project.piece_count || 0} pieces)`);
    } catch (err) {
      statusError = err?.message || String(err);
      renderHome();
    }
  }

  function openRenameProjectModal({ project = null, isActiveUnsaved = false } = {}) {
    saveDraft = null;
    const activeMeta = bridge.getActiveBuildMeta?.() || {};
    const initialName = project?.name || activeMeta.buildName || "My Dragonwilds Project";
    const initialDesc = project?.description || "";
    const spEyebrow = saveBackdrop.querySelector("#sp-eyebrow");
    const spSub = saveBackdrop.querySelector(".rsdw-modal__subtitle");
    if (spEyebrow) spEyebrow.textContent = "Project Details";
    if (spTitle) spTitle.textContent = isActiveUnsaved ? "Save Active Project" : `Rename Project: ${initialName}`;
    if (spSub) spSub.textContent = isActiveUnsaved
      ? "Give your active workspace build a name and optional notes to save it in My Projects."
      : "Update this project's name and notes. All placed pieces, collections, and transforms stay intact.";
    saveBackdrop.hidden = false;
    spBody.innerHTML = `
      <div class="rsdw-form-grid">
        <label class="rsdw-field rsdw-field--full">
          <span>Project Name</span>
          <input id="rp-name" type="text" value="${escapeHtml(initialName)}" placeholder="e.g. Tudor Cathedral" autocomplete="off" />
        </label>
        <label class="rsdw-field rsdw-field--full">
          <span>Notes / Description (Optional)</span>
          <textarea id="rp-desc" rows="3" placeholder="Build notes, realm location, or kit list...">${escapeHtml(initialDesc)}</textarea>
        </label>
      </div>
      <div id="rp-error" class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:8px;" hidden></div>
      <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:12px;">
        <button type="button" id="rp-cancel" class="rsdw-btn">Cancel</button>
        <button type="button" id="rp-save" class="rsdw-btn rsdw-btn--primary">${isActiveUnsaved ? "Save to My Projects" : "Save Changes"}</button>
      </div>
    `;
    const nameEl = spBody.querySelector("#rp-name");
    const descEl = spBody.querySelector("#rp-desc");
    const errEl = spBody.querySelector("#rp-error");
    requestAnimationFrame(() => {
      nameEl?.focus();
      nameEl?.select();
    });
    spBody.querySelector("#rp-cancel")?.addEventListener("click", closeSaveModal);
    const submitRename = async () => {
      const nextName = String(nameEl?.value || "").trim();
      const nextDesc = String(descEl?.value || "").trim();
      if (!nextName) {
        if (errEl) { errEl.textContent = "Please enter a project name."; errEl.hidden = false; }
        return;
      }
      try {
        if (isActiveUnsaved) {
          const saved = await saveActiveWorkspaceToProjects({ asCopy: false, overrideName: nextName, description: nextDesc });
          statusNotice = `Saved "${saved.name}" (${saved.piece_count.toLocaleString()} pcs) to My Projects.`;
        } else if (project) {
          const updated = await api.renameProject(project.id, { name: nextName, description: nextDesc });
          if (activeProjectId === project.id) {
            setActiveProjectId(updated.id);
            bridge.setBuildName?.(updated.name);
          }
          statusNotice = `Updated project "${updated.name}".`;
          await loadPresetsList();
        }
        closeSaveModal();
        renderHome();
      } catch (err) {
        if (errEl) { errEl.textContent = err?.message || String(err); errEl.hidden = false; }
      }
    };
    spBody.querySelector("#rp-save")?.addEventListener("click", submitRename);
    nameEl?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitRename();
      }
    });
  }

  function filteredProjectsList() {
    const q = searchText.trim().toLowerCase();
    return projects.filter((p) => {
      if (modFilter === "modded" && !p.is_modded) return false;
      if (modFilter === "vanilla" && p.is_modded) return false;
      if (!q) return true;
      const hay = [
        p.name,
        p.description,
        p.mode || "",
        ...(p.required_mods || []).map((m) => `${m.kit_name} ${m.nexus_name}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function renderProjectCardsHtml(list) {
    if (!list.length) return "";
    return list
      .map((p) => {
        const isActive = Boolean(activeProjectId && p.id === activeProjectId);
        const pcs = Number(p.piece_count || 0);
        const coverHtml = p.cover_url
          ? `<img src="${escapeHtml(p.cover_url)}" alt="${escapeHtml(p.name)}" loading="lazy" decoding="async" />`
          : `<div class="rsdw-preset-card__placeholder"><span>${escapeHtml((p.name || "PR").slice(0, 2).toUpperCase())}</span></div>`;
        const updatedLabel = formatProjectTime(p.updated_at_utc);
        const isFav = favoriteIds.has(p.id) || Boolean(p.favorite);
        return `
          <article class="rsdw-preset-card rsdw-project-card ${isActive ? "is-active-project" : ""}" data-project-id="${escapeHtml(p.id)}">
            <div class="rsdw-preset-card__media">
              ${coverHtml}
              <div class="rsdw-preset-card__badges">
                ${isActive ? `<span class="rsdw-source-tag rsdw-source-tag--active">Active</span>` : ""}
                ${p.mode === "world" ? `<span class="rsdw-source-tag rsdw-source-tag--base">World</span>` : ""}
                ${p.is_modded ? `<span class="rsdw-source-tag rsdw-source-tag--paks">Modded</span>` : !isActive ? `<span class="rsdw-source-tag rsdw-source-tag--base">Vanilla</span>` : ""}
              </div>
              <button type="button" class="rsdw-fav-btn ${isFav ? "is-fav" : ""}" data-toggle-fav="${escapeHtml(p.id)}" title="${isFav ? "Remove from Favorites" : "Add to Favorites"}" aria-label="Toggle favorite">${isFav ? HOME_ICONS.starFill : HOME_ICONS.star}</button>
              <span class="rsdw-preset-card__count">${pcs.toLocaleString()} pc${pcs === 1 ? "" : "s"}</span>
            </div>
            <div class="rsdw-preset-card__body">
              <div class="rsdw-preset-card__head">
                <h3 title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</h3>
                <span class="rsdw-preset-card__author">${escapeHtml(updatedLabel || "Saved Project")}</span>
              </div>
              <p class="rsdw-preset-card__desc">${escapeHtml(p.description || (p.loose_file ? "Imported from local projects JSON." : "Saved local project."))}</p>
              ${renderModChipsHtml(p.required_mods)}
            </div>
            <footer class="rsdw-preset-card__actions">
              <div class="rsdw-preset-card__actions-left">
                <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-proj-open="${escapeHtml(p.id)}">${isActive ? "Resume" : "Open"}</button>
                ${
                  isActive
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-proj-save-active="${escapeHtml(p.id)}" title="Overwrite this project with your latest Builder edits">Save</button>`
                    : ""
                }
              </div>
              <details class="rsdw-card-more">
                <summary class="rsdw-btn rsdw-btn--sm" title="Project actions" aria-label="More project actions">${HOME_ICONS.dots}</summary>
                <div class="rsdw-card-more__menu" role="menu">
                  <button type="button" data-proj-copy="${escapeHtml(p.id)}">${HOME_ICONS.copy}<span>Duplicate</span></button>
                  <button type="button" data-proj-rename="${escapeHtml(p.id)}">${HOME_ICONS.edit}<span>Rename &amp; Notes</span></button>
                  <button type="button" data-proj-export="${escapeHtml(p.id)}">${HOME_ICONS.export}<span>Export File…</span></button>
                  <div class="desktop-menu-divider"></div>
                  <button type="button" class="is-danger" data-proj-delete="${escapeHtml(p.id)}">${HOME_ICONS.trash}<span>Delete Project</span></button>
                </div>
              </details>
            </footer>
          </article>
        `;
      })
      .join("");
  }

  function combinedCatalogItems() {
    return [
      ...presets,
      ...(rsdwCatalog.builds || []),
      ...(rsdwCatalog.prefabs || []),
    ];
  }

  function isKitInstalledLocally(rm) {
    const kits = getInstalledKits?.() || [];
    const wantId = String(rm.kit_id || "").toLowerCase();
    const wantName = String(rm.kit_name || "").toLowerCase();
    return kits.some((k) => {
      if (!k.enabled) return false;
      const kid = String(k.kit_id || "").toLowerCase();
      const kname = String(k.kit_name || "").toLowerCase();
      return (wantId && kid === wantId) || (wantName && kname === wantName);
    });
  }

  function isItemFavorite(item) {
    return Boolean(item && (favoriteIds.has(item.id) || item.favorite));
  }

  function filteredPresets() {
    const q = searchText.trim().toLowerCase();
    const allItems = combinedCatalogItems();
    return allItems.filter((p) => {
      if (filterMode === "favorites" && !isItemFavorite(p)) return false;
      if (filterMode === "downloaded" && !p.downloaded) return false;
      if (filterMode === "user" && p.bundled) return false;
      if (filterMode === "bundled" && !p.bundled) return false;
      if (filterMode === "rsdw_builds" && !(p.source === "rsdwbuilds" && p.dataset === "builds")) return false;
      if (filterMode === "rsdw_prefabs" && !(p.source === "rsdwbuilds" && p.dataset === "prefabs")) return false;
      if (modFilter === "modded" && !p.is_modded) return false;
      if (modFilter === "vanilla" && p.is_modded) return false;
      if (!q) return true;
      const hay = [
        p.name,
        p.description,
        p.author,
        p.dataset || "",
        ...(p.tags || []),
        ...(p.required_mods || []).map((m) => `${m.kit_name} ${m.nexus_name} ${m.nexus_author}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function renderModChipsHtml(requiredMods) {
    if (!Array.isArray(requiredMods) || !requiredMods.length) {
      return `<div class="rsdw-preset-mods"><span class="rsdw-mod-pill rsdw-mod-pill--vanilla">100% Vanilla &bull; No Mods Required</span></div>`;
    }
    const items = requiredMods
      .map((m) => {
        const installed = isKitInstalledLocally(m);
        const label = m.nexus_name || m.kit_name || "Mod Kit";
        const statusDot = `<span class="rsdw-mod-pill__dot ${installed ? "is-ok" : "is-warn"}" title="${installed ? "Installed locally in AppData" : "Not installed locally"}"></span>`;
        const nxIconBadge = m.nexus_url
          ? `<button type="button" class="rsdw-nx-icon-chip" data-open-url="${escapeHtml(m.nexus_url)}" title="Open ${escapeHtml(label)} on Nexus Mods${m.nexus_mod_id ? ` (#${m.nexus_mod_id})` : ""}">
               ${m.nexus_picture_url ? `<img src="${escapeHtml(m.nexus_picture_url)}" alt="Nexus" loading="lazy" />` : `<span class="rsdw-nx-badge__n">N</span>`}
             </button>`
          : "";
        const nexusTag = m.nexus_url
          ? `<button type="button" class="rsdw-mod-pill__nexus" data-open-url="${escapeHtml(m.nexus_url)}" title="Open ${escapeHtml(label)} on Nexus Mods">${m.nexus_mod_id ? `#${m.nexus_mod_id}` : "Nexus"} &#8599;</button>`
          : "";
        const cfTag = m.curseforge_url
          ? `<button type="button" class="rsdw-mod-pill__cf" data-open-url="${escapeHtml(m.curseforge_url)}" title="Open ${escapeHtml(m.curseforge_name || label)} on CurseForge">${m.curseforge_project_id ? `CF #${m.curseforge_project_id}` : "CF"} &#8599;</button>`
          : "";
        return `<div class="rsdw-mod-pill ${installed ? "is-installed" : "is-missing"}">
          ${nxIconBadge || statusDot}
          ${nxIconBadge ? statusDot : ""}
          <span class="rsdw-mod-pill__name" title="${escapeHtml(m.kit_name)} (${m.piece_count || 0} pcs)">${escapeHtml(label)}</span>
          ${nexusTag}
          ${cfTag}
        </div>`;
      })
      .join("");
    return `<div class="rsdw-preset-mods">${items}</div>`;
  }

  function renderHome() {
    const kits = (getInstalledKits?.() || []).filter((k) => k.enabled);
    const live = getLiveState?.() || null;
    const bh = getBridgeHealth?.() || null;
    const stats = bridge.getSceneStats?.() || { placedCount: 0 };
    const activeMeta = bridge.getActiveBuildMeta?.() || {
      buildName: "Untitled Project",
      placedCount: stats.placedCount || 0,
      mode: "free",
      isModded: false,
      requiredMods: [],
    };
    const linkedActiveProject = activeProjectId ? projects.find((p) => p.id === activeProjectId) || null : null;
    const hasUnsavedActiveBuild = activeMeta.placedCount > 0 && !linkedActiveProject;
    const totalUserProjects = projects.length + (hasUnsavedActiveBuild ? 1 : 0);
    const visibleProjects = filteredProjectsList();
    const totalCatalogTargets = bridge.getCatalog?.()?.targets?.length || stats.totalTargets || 0;
    const allCombined = combinedCatalogItems();
    const visibleAll = filteredPresets();
    const visible = visibleAll.slice(0, pageLimit);
    const hasMoreCards = visibleAll.length > visible.length;
    const userCount = presets.filter((p) => !p.bundled).length;
    const downloadedCount = presets.filter((p) => p.downloaded).length;
    const favoriteProjects = visibleProjects.filter((p) => isItemFavorite(p));
    const favoritesTotalCount =
      projects.filter((p) => isItemFavorite(p)).length + allCombined.filter((p) => isItemFavorite(p)).length;
    const downloadedSourceIds = new Set(presets.filter((p) => p.source_id).map((p) => p.source_id));
    const bundledCount = allCombined.filter((p) => p.bundled).length;
    const rsdwBuildsCount = (rsdwCatalog.builds || []).length;
    const rsdwPrefabsCount = (rsdwCatalog.prefabs || []).length;
    const moddedCount = allCombined.filter((p) => p.is_modded).length;
    const vanillaCount = allCombined.filter((p) => !p.is_modded).length;

    const activeWorkspaceCardHtml =
      activeMeta.placedCount > 0 || linkedActiveProject
        ? `<section class="rsdw-active-project-bar" aria-label="Active workspace project">
             <div class="rsdw-active-project-bar__info">
               <span class="rsdw-active-project-bar__dot" title="Active in Builder"></span>
               <div class="rsdw-active-project-bar__text">
                 <div class="rsdw-active-project-bar__title-row">
                   <strong>${escapeHtml(linkedActiveProject?.name || activeMeta.buildName || "Active Workspace")}</strong>
                   <span class="rsdw-source-tag rsdw-source-tag--active">Active in Editor</span>
                   <span class="rsdw-source-tag ${linkedActiveProject ? "rsdw-source-tag--runeschema" : "rsdw-source-tag--paks"}">${linkedActiveProject ? "Saved in Projects" : "Unsaved Workspace"}</span>
                   ${activeMeta.isModded ? `<span class="rsdw-source-tag rsdw-source-tag--paks">Modded</span>` : `<span class="rsdw-source-tag rsdw-source-tag--base">Vanilla</span>`}
                 </div>
                 <div class="rsdw-active-project-bar__meta">
                   <span><strong>${activeMeta.placedCount.toLocaleString()}</strong> placed piece${activeMeta.placedCount === 1 ? "" : "s"}</span>
                   <span>&bull;</span>
                   <span>${activeMeta.mode === "world" ? "World Build" : "Free Build"}</span>
                   ${
                     linkedActiveProject?.updated_at_utc
                       ? `<span>&bull;</span><span>Last saved ${escapeHtml(formatProjectTime(linkedActiveProject.updated_at_utc))}</span>`
                       : `<span>&bull;</span><span>Click <strong>Save</strong> to store this build in My Projects</span>`
                   }
                 </div>
               </div>
             </div>
             <div class="rsdw-active-project-bar__actions">
               <button type="button" id="active-proj-resume" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Resume</button>
               <button type="button" id="active-proj-save" class="rsdw-btn rsdw-btn--sm" title="Save active workspace into My Projects">${linkedActiveProject ? "Save" : "Save Project"}</button>
               <details class="rsdw-home-more">
                 <summary class="rsdw-btn rsdw-btn--sm" title="More active project actions">&hellip; &#9662;</summary>
                 <div class="rsdw-home-more__menu">
                   <button type="button" id="active-proj-copy">Save Copy to Projects</button>
                   <button type="button" id="active-proj-preset">Save as Shareable Preset…</button>
                   <button type="button" id="active-proj-export">Export Project File…</button>
                   <div class="desktop-menu-divider"></div>
                   <button type="button" id="active-proj-clear" style="color:#fca5a5;">Clear Workspace</button>
                 </div>
               </details>
             </div>
           </section>`
        : "";

    const showSetupStrip = Boolean(bh && bh.recommendedAction && bh.recommendedAction !== "none");
    const setupActionBtn =
      bh?.recommendedAction === "install_bridge" || bh?.recommendedAction === "update_bridge"
        ? `<button type="button" id="home-setup-install-bridge" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">${bh.recommendedAction === "update_bridge" ? "Update Bridge Mod" : "Install Bridge Mod"}</button>`
        : bh?.recommendedAction === "detect_game"
        ? `<button type="button" id="home-setup-open-game" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Locate Game Folder</button>`
        : `<button type="button" id="home-setup-open-live" class="rsdw-btn rsdw-btn--sm">Inspect Live Bridge</button>`;

    const setupStripHtml = showSetupStrip
      ? `<div class="rsdw-home-setup-strip is-${escapeHtml(bh.severity || "warn")}">
           <div class="rsdw-home-setup-strip__copy">
             <strong>${escapeHtml(bh.headline || "Live Bridge Setup")}</strong>
             <span class="rsdw-muted">${escapeHtml(bh.detail || "")}</span>
           </div>
           <div class="rsdw-btn-row">
             ${setupActionBtn}
             <button type="button" id="home-setup-open-settings" class="rsdw-btn rsdw-btn--sm">Guided Setup</button>
           </div>
         </div>`
      : "";

    const cardsHtml = visible.length
      ? visible
          .map((p) => {
            const isRsdw = p.source === "rsdwbuilds";
            const isFav = isItemFavorite(p);
            const isAlreadyDownloaded = isRsdw && downloadedSourceIds.has(p.id);
            const isDownloadingNow = isRsdw && downloadingIds.has(p.id);
            const totalPcs = p.stats?.total_pieces || 0;
            const coverHtml = p.cover_url
              ? `<img src="${escapeHtml(p.cover_url)}" alt="${escapeHtml(p.name)}" loading="lazy" decoding="async" />`
              : `<div class="rsdw-preset-card__placeholder"><span>${escapeHtml(p.name.slice(0, 2).toUpperCase())}</span></div>`;
            const tagsHtml = (p.tags || [])
              .slice(0, 4)
              .map((t) => `<span class="rsdw-preset-tag">${escapeHtml(t)}</span>`)
              .join("");

            return `
              <article class="rsdw-preset-card" data-preset-id="${escapeHtml(p.id)}">
                <div class="rsdw-preset-card__media">
                  ${coverHtml}
                  <div class="rsdw-preset-card__badges">
                    ${
                      isRsdw
                        ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">${p.dataset === "prefabs" ? "Prefab" : "Build"}</span>`
                        : p.downloaded
                          ? `<span class="rsdw-source-tag rsdw-source-tag--downloaded">Downloaded</span>`
                          : `<span class="rsdw-source-tag ${p.bundled ? "rsdw-source-tag--base" : "rsdw-source-tag--runeschema"}">${p.bundled ? "Template" : "Preset"}</span>`
                    }
                    ${p.is_modded ? `<span class="rsdw-source-tag rsdw-source-tag--paks">Modded</span>` : ""}
                  </div>
                  <button type="button" class="rsdw-fav-btn ${isFav ? "is-fav" : ""}" data-toggle-fav="${escapeHtml(p.id)}" title="${isFav ? "Remove from Favorites" : "Add to Favorites"}" aria-label="Toggle favorite">${isFav ? HOME_ICONS.starFill : HOME_ICONS.star}</button>
                  ${totalPcs ? `<span class="rsdw-preset-card__count">${totalPcs.toLocaleString()} pc${totalPcs === 1 ? "" : "s"}</span>` : ""}
                </div>
                <div class="rsdw-preset-card__body">
                  <div class="rsdw-preset-card__head">
                    <h3 title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</h3>
                    <span class="rsdw-preset-card__author">by ${escapeHtml(p.author || "Unknown")}</span>
                  </div>
                  <p class="rsdw-preset-card__desc">${escapeHtml(p.description || "No description provided.")}</p>
                  ${tagsHtml ? `<div class="rsdw-preset-tags">${tagsHtml}</div>` : ""}
                  ${isRsdw && !p.is_modded ? "" : renderModChipsHtml(p.required_mods)}
                </div>
                <footer class="rsdw-preset-card__actions">
                  <div class="rsdw-preset-card__actions-left">
                    <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-preset-open="${escapeHtml(p.id)}">Open</button>
                    ${
                      isRsdw
                        ? `<button type="button" class="rsdw-btn rsdw-btn--sm ${isAlreadyDownloaded ? "rsdw-btn--success" : "rsdw-btn--info"}" data-rsdw-download="${escapeHtml(p.id)}" ${isDownloadingNow ? "disabled" : ""} title="Download into your local Downloaded list so it shows up offline and in the in-game F6 Companion">${isDownloadingNow ? "Saving…" : isAlreadyDownloaded ? `${HOME_ICONS.check}<span>In List</span>` : `${HOME_ICONS.download}<span>Save</span>`}</button>`
                        : `<button type="button" class="rsdw-btn rsdw-btn--sm" data-preset-push="${escapeHtml(p.id)}">${HOME_ICONS.bolt}<span>Push</span></button>`
                    }
                  </div>
                  <details class="rsdw-card-more">
                    <summary class="rsdw-btn rsdw-btn--sm" title="More actions" aria-label="More actions">${HOME_ICONS.dots}</summary>
                    <div class="rsdw-card-more__menu" role="menu">
                      ${
                        isRsdw
                          ? `<button type="button" data-preset-push="${escapeHtml(p.id)}">${HOME_ICONS.bolt}<span>Open &amp; Push to Game</span></button>
                             <button type="button" data-open-url="${escapeHtml(p.page_url || "https://rsdwbuilds.com/")}">${HOME_ICONS.external}<span>View on RSDWBuilds</span></button>`
                          : `<button type="button" data-preset-export="${escapeHtml(p.id)}">${HOME_ICONS.export}<span>Export Preset (.zip)</span></button>
                             ${
                               !p.bundled
                                 ? `<button type="button" data-preset-edit="${escapeHtml(p.id)}">${HOME_ICONS.edit}<span>Edit Details</span></button>
                                    <div class="desktop-menu-divider"></div>
                                    <button type="button" class="is-danger" data-preset-delete="${escapeHtml(p.id)}">${HOME_ICONS.trash}<span>Delete Preset</span></button>`
                                 : ""
                             }`
                      }
                    </div>
                  </details>
                </footer>
              </article>
            `;
          })
          .join("")
      : `<div class="rsdw-home-empty">
           <h3>No Matching Presets</h3>
           <p class="rsdw-muted">Try another filter or import a <code>.rsdwpreset.zip</code> / <code>rsdwtools.buildings.v1</code> build JSON.</p>
         </div>`;

    const nonEmptyKits = kits
      .filter((k) => Number(k.piece_count || 0) > 0)
      .slice()
      .sort((a, b) => Number(b.piece_count || 0) - Number(a.piece_count || 0) || String(a.kit_name || "").localeCompare(String(b.kit_name || "")));

    const featuredKits = nonEmptyKits.slice(0, 5);
    const buildGroupedKitsHtml = () => {
      const groups = new Map();
      const addTo = (gName, kit, shortLabel) => {
        if (!groups.has(gName)) groups.set(gName, []);
        groups.get(gName).push({ kit, shortLabel });
      };
      // Detect shared prefix/suffix families (e.g. "Stained Glass | ..." or "... | Decorations")
      const prefixCounts = new Map();
      const suffixCounts = new Map();
      for (const k of nonEmptyKits) {
        const parts = String(k.kit_name || "").split(/\s*\|\s*/).filter(Boolean);
        if (parts.length >= 2) {
          prefixCounts.set(parts[0], (prefixCounts.get(parts[0]) || 0) + 1);
          const tail = parts[parts.length - 1];
          suffixCounts.set(tail, (suffixCounts.get(tail) || 0) + 1);
        }
      }
      for (const k of nonEmptyKits) {
        const name = String(k.kit_name || "");
        const parts = name.split(/\s*\|\s*/).filter(Boolean);
        if (parts.length >= 2 && (prefixCounts.get(parts[0]) || 0) >= 2) {
          addTo(parts[0], k, parts.slice(1).join(" · "));
        } else if (parts.length >= 2 && (suffixCounts.get(parts[parts.length - 1]) || 0) >= 2) {
          addTo(parts[parts.length - 1], k, parts.slice(0, -1).join(" · "));
        } else {
          addTo("Building Kits", k, name);
        }
      }
      const orderedGroups = [...groups.entries()].sort((a, b) => {
        if (a[0] === "Building Kits") return -1;
        if (b[0] === "Building Kits") return 1;
        return a[0].localeCompare(b[0]);
      });
      return orderedGroups
        .map(
          ([gName, rows]) => `
            <div class="rsdw-kits-popover__group" data-kit-group>
              <div class="rsdw-kits-popover__group-title">${escapeHtml(gName)} (${rows.length})</div>
              <div class="rsdw-kits-popover__grid">
                ${rows
                  .map(
                    ({ kit, shortLabel }) => `
                      <button type="button" class="rsdw-kits-popover__item" data-home-open-kit="${escapeHtml(kit.kit_name)}" data-kit-search="${escapeHtml(`${kit.kit_name} ${gName}`.toLowerCase())}" title="Open Builder filtered to ${escapeHtml(kit.kit_name)}">
                        <span class="rsdw-kits-popover__item-name">${escapeHtml(shortLabel)}</span>
                        <span class="rsdw-kits-popover__item-count">${Number(kit.piece_count || 0).toLocaleString()}</span>
                      </button>`
                  )
                  .join("")}
              </div>
            </div>`
        )
        .join("");
    };

    const kitChipsHtml = nonEmptyKits.length
      ? `<div class="rsdw-home-kits-row rsdw-home-kits-row--clean">
           <span class="rsdw-home-kits-strip__label">Kits</span>
           <div class="rsdw-home-kits-inline">
             <button type="button" class="rsdw-chip" data-home-open-kit="">All <span style="opacity:0.65;">${totalCatalogTargets.toLocaleString()}</span></button>
             ${featuredKits
               .map(
                 (k) =>
                   `<button type="button" class="rsdw-chip rsdw-chip--kit" data-home-open-kit="${escapeHtml(k.kit_name)}">${escapeHtml(k.kit_name)} <span style="opacity:0.65;">${Number(k.piece_count || 0).toLocaleString()}</span></button>`
               )
               .join("")}
           </div>
           ${
             nonEmptyKits.length > featuredKits.length
               ? `<details class="rsdw-kits-popover">
                    <summary title="Browse all ${nonEmptyKits.length} installed mod kits"><span>All ${nonEmptyKits.length} Kits</span>${HOME_ICONS.chevron}</summary>
                    <div class="rsdw-kits-popover__panel">
                      <input type="search" id="home-kits-popover-search" class="rsdw-kits-popover__search" placeholder="Filter ${nonEmptyKits.length} kits…" autocomplete="off" />
                      <div class="rsdw-kits-popover__list">
                        ${buildGroupedKitsHtml()}
                      </div>
                    </div>
                  </details>`
               : ""
           }
         </div>`
      : "";

    homeView.innerHTML = `
      <div class="rsdw-home__inner">
        <header class="rsdw-home-hero rsdw-home-hero--clean">
          <div class="rsdw-home-hero__copy">
            <h1>Projects &amp; Library</h1>
            <div class="rsdw-home-summary">
              <button type="button" id="home-stat-projects" class="rsdw-home-summary__link" title="View your saved projects">${totalUserProjects} Project${totalUserProjects === 1 ? "" : "s"}</button>
              <span class="rsdw-home-summary__sep">&middot;</span>
              <span>${kits.length} Mod Kit${kits.length === 1 ? "" : "s"}</span>
              <span class="rsdw-home-summary__sep">&middot;</span>
              <span>${totalCatalogTargets.toLocaleString()} Pieces</span>
              <span class="rsdw-home-summary__sep">&middot;</span>
              <button type="button" id="home-stat-bridge" class="rsdw-home-summary__link" title="${escapeHtml(bh?.headline || "Open Live Game Bridge")}">
                <span class="desktop-status-dot desktop-status-dot--live ${bh?.severity === "ok" || live?.online ? "is-online" : bh?.severity === "warn" || bh?.severity === "error" ? "is-warn" : ""}"></span>
                ${escapeHtml(bh?.pillLabel || (live?.inWorld ? "Live In-World" : live?.online ? "Game Running" : "Game Offline"))}
              </button>
            </div>
          </div>
          <div class="rsdw-home-hero__actions">
            <button type="button" id="home-resume-builder" class="rsdw-btn">${HOME_ICONS.cube}<span>${stats.placedCount > 0 ? `Resume (${stats.placedCount})` : "Open Builder"}</span></button>
            <details class="rsdw-home-more">
              <summary class="rsdw-btn"><span>More</span>${HOME_ICONS.chevron}</summary>
              <div class="rsdw-home-more__menu">
                <div class="desktop-menu-section">Files</div>
                <button type="button" id="home-open-project">Open Project File…</button>
                <button type="button" id="home-import-preset">Import Build / Preset…</button>
                <button type="button" id="home-save-current" ${stats.placedCount === 0 ? "disabled" : ""}>Save Active as Preset…</button>
                <div class="desktop-menu-divider"></div>
                <div class="desktop-menu-section">Connect &amp; Share</div>
                <button type="button" id="home-capture-game">Capture Base from Live Game</button>
                <button type="button" id="home-submit-build">Submit Build / Prefab to RSDWBuilds</button>
              </div>
            </details>
            <button type="button" id="home-new-build" class="rsdw-btn rsdw-btn--primary">${HOME_ICONS.plus}<span>New Project</span></button>
          </div>
        </header>

        ${setupStripHtml}
        ${activeWorkspaceCardHtml}
        ${statusNotice ? `<div class="rsdw-status-banner rsdw-status-banner--ok">${escapeHtml(statusNotice)}</div>` : ""}
        ${statusError ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(statusError)}</div>` : ""}

        <section class="rsdw-home-controls rsdw-home-controls--clean" aria-label="Filter projects and kits">
          <div class="rsdw-home-tabs-bar">
            <div class="rsdw-home-tabs" role="tablist">
              <button type="button" class="rsdw-home-tab ${filterMode === "projects" ? "is-active" : ""}" data-home-filter="projects">My Projects <span class="rsdw-home-tab__count">${totalUserProjects}</span></button>
              <button type="button" class="rsdw-home-tab ${["all", "user", "bundled", "rsdw_builds", "rsdw_prefabs"].includes(filterMode) ? "is-active" : ""}" data-home-filter="all">Library <span class="rsdw-home-tab__count">${allCombined.length}</span></button>
              <button type="button" class="rsdw-home-tab ${filterMode === "downloaded" ? "is-active" : ""}" data-home-filter="downloaded">${HOME_ICONS.download}<span>Downloaded</span> <span class="rsdw-home-tab__count">${downloadedCount}</span></button>
              <button type="button" class="rsdw-home-tab ${filterMode === "favorites" ? "is-active" : ""}" data-home-filter="favorites">${HOME_ICONS.star}<span>Favorites</span> <span class="rsdw-home-tab__count">${favoritesTotalCount}</span></button>
              <button type="button" class="rsdw-home-tab ${filterMode === "nexus_buildings" ? "is-active" : ""}" data-home-filter="nexus_buildings">Nexus${nexusBuildings.totalCount ? ` <span class="rsdw-home-tab__count">${nexusBuildings.totalCount}</span>` : ""}</button>
            </div>
            <div class="rsdw-home-tools">
              ${
                ["all", "user", "bundled", "rsdw_builds", "rsdw_prefabs"].includes(filterMode)
                  ? `<select id="home-source-filter" class="rsdw-console__select" aria-label="Filter library source">
                       <option value="all" ${filterMode === "all" ? "selected" : ""}>All Sources (${allCombined.length})</option>
                       <option value="user" ${filterMode === "user" ? "selected" : ""}>My Presets (${userCount})</option>
                       <option value="bundled" ${filterMode === "bundled" ? "selected" : ""}>Templates (${bundledCount})</option>
                       <option value="rsdw_builds" ${filterMode === "rsdw_builds" ? "selected" : ""}>RSDW Builds (${rsdwBuildsCount})</option>
                       <option value="rsdw_prefabs" ${filterMode === "rsdw_prefabs" ? "selected" : ""}>RSDW Prefabs (${rsdwPrefabsCount})</option>
                     </select>`
                  : ""
              }
              ${
                filterMode === "nexus_buildings"
                  ? ""
                  : `<select id="home-mod-filter" class="rsdw-console__select" aria-label="Filter by modded or vanilla">
                       <option value="all" ${modFilter === "all" ? "selected" : ""}>All Types</option>
                       <option value="vanilla" ${modFilter === "vanilla" ? "selected" : ""}>Vanilla (${vanillaCount})</option>
                       <option value="modded" ${modFilter === "modded" ? "selected" : ""}>Modded (${moddedCount})</option>
                     </select>`
              }
              <label class="rsdw-search-box">
                ${HOME_ICONS.search}
                <input id="home-search-input" class="rsdw-scanner-search" type="search" value="${escapeHtml(searchText)}" placeholder="${filterMode === "nexus_buildings" ? "Search Nexus mods…" : "Search builds & projects…"}" />
              </label>
              <button type="button" id="home-refresh-library" class="rsdw-btn rsdw-btn--sm rsdw-btn--icon" title="Reload Projects, Presets, Downloaded &amp; Favorites" aria-label="Refresh library">${HOME_ICONS.refresh}</button>
            </div>
          </div>
          ${filterMode === "nexus_buildings" ? "" : kitChipsHtml}
        </section>

        ${
          filterMode === "nexus_buildings"
            ? (() => {
                const nb = nexusBuildings;
                const q = searchText.trim().toLowerCase();
                const installedIds = new Set(kits.map((k) => Number(k.nexus?.modId || 0)).filter(Boolean));
                const installedNames = new Set(
                  kits.map((k) => String(k.kit_name || "").toLowerCase().replace(/[^a-z0-9]/g, "")).filter((x) => x.length >= 4)
                );
                const matchesInstalled = (m) => {
                  if (m.modId && installedIds.has(Number(m.modId))) return true;
                  const clean = String(m.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                  if (clean.length >= 4) {
                    for (const n of installedNames) if (clean.includes(n) || n.includes(clean)) return true;
                  }
                  return false;
                };
                const list = (nb.items || []).filter((m) => !q || `${m.name || ""} ${m.author || ""} ${m.summary || ""}`.toLowerCase().includes(q));
                const body =
                  nb.loading && !nb.items.length
                    ? `<div class="rsdw-home-empty"><h3>Loading Building Mods from Nexus Mods...</h3><p class="rsdw-muted">Fetching the live RuneScape: Dragonwilds Buildings category.</p></div>`
                    : list.length
                    ? `<div class="rsdw-nexus-grid">
                        ${list
                          .map((m) => {
                            const inst = matchesInstalled(m);
                            const img = m.pictureUrl
                              ? `<img src="${escapeHtml(m.pictureUrl)}" alt="${escapeHtml(m.name)}" loading="lazy" />`
                              : `<div class="rsdw-nexus-card__placeholder">${escapeHtml((m.name || "BM").slice(0, 2).toUpperCase())}</div>`;
                            return `
                              <article class="rsdw-nexus-card">
                                <div class="rsdw-nexus-card__media">
                                  ${img}
                                  <div class="rsdw-nexus-card__badges">
                                    <span class="rsdw-source-tag rsdw-source-tag--paks">Buildings</span>
                                    ${inst ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">Installed</span>` : ""}
                                  </div>
                                  ${m.version ? `<span class="rsdw-nexus-card__ver">v${escapeHtml(m.version)}</span>` : ""}
                                </div>
                                <div class="rsdw-nexus-card__body">
                                  <h4 title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</h4>
                                  <div class="rsdw-nexus-card__author">by ${escapeHtml(m.author || "Community Author")}</div>
                                  <p class="rsdw-nexus-card__summary">${escapeHtml(m.summary || "Building mod on Nexus Mods.")}</p>
                                </div>
                                <footer class="rsdw-nexus-card__foot">
                                  <div class="rsdw-nexus-card__stats">
                                    <span>&#9733; ${Number(m.endorsements || 0).toLocaleString()}</span>
                                    <span>&#8595; ${Number(m.downloads || 0).toLocaleString()}</span>
                                  </div>
                                  <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" data-open-url="${escapeHtml(m.url)}">View on Nexus &#8599;</button>
                                </footer>
                              </article>
                            `;
                          })
                          .join("")}
                      </div>`
                    : `<div class="rsdw-home-empty">
                         <h3>${nb.offline ? "Offline Mode Active" : "No Building Mods Found"}</h3>
                         <p class="rsdw-muted">${escapeHtml(nb.error || "Click Open Nexus Buildings to browse on Nexus Mods directly.")}</p>
                       </div>`;
                return `
                  <div class="rsdw-card" style="margin-bottom:12px;">
                    <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
                      <div>
                        <strong>RuneScape: Dragonwilds &mdash; Building Mods (Nexus Mods)</strong>
                        <div class="rsdw-muted" style="font-size:0.76rem;">
                          Live Buildings category feed from Nexus Mods${nb.fromCache ? " (cached)" : ""}. Download a building kit to your game or Builder Mods folder and import it right into your builds.
                        </div>
                      </div>
                      <div class="rsdw-btn-row">
                        <select id="home-nb-sort" class="rsdw-console__select" aria-label="Sort Nexus building mods">
                          <option value="endorsements" ${nb.sort === "endorsements" ? "selected" : ""}>Most Endorsed</option>
                          <option value="downloads" ${nb.sort === "downloads" ? "selected" : ""}>Most Downloaded</option>
                          <option value="updatedAt" ${nb.sort === "updatedAt" ? "selected" : ""}>Recently Updated</option>
                        </select>
                        <button type="button" id="home-nb-refresh" class="rsdw-btn rsdw-btn--sm" ${nb.loading ? "disabled" : ""}>${nb.loading ? "Syncing..." : "Refresh"}</button>
                        <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-open-url="${escapeHtml(nb.categoryUrl)}">Open on Nexus &#8599;</button>
                      </div>
                    </div>
                  </div>
                  ${body}
                `;
              })()
            : filterMode === "favorites"
            ? (() => {
                if (!favoriteProjects.length && !visibleAll.length) {
                  return `<div class="rsdw-home-empty">
                    <h3>No Favorites Yet</h3>
                    <p class="rsdw-muted">Click the <strong>&#9733;</strong> star on any Project, Preset, or Downloaded Prefab to pin it here and in your in-game F6 Companion.</p>
                  </div>`;
                }
                return `${
                  favoriteProjects.length
                    ? `<div class="rsdw-home-section-head"><h2>Favorite Projects <span>(${favoriteProjects.length})</span></h2></div>
                       <div class="rsdw-preset-grid" style="margin-bottom:18px;">${renderProjectCardsHtml(favoriteProjects)}</div>`
                    : ""
                }${
                  visibleAll.length
                    ? `<div class="rsdw-home-section-head"><h2>Favorite Presets &amp; Prefabs <span>(${visibleAll.length})</span></h2></div>
                       <div class="rsdw-preset-grid">${cardsHtml}</div>`
                    : ""
                }`;
              })()
            : filterMode === "downloaded"
            ? (() => {
                if (!visibleAll.length) {
                  return `<div class="rsdw-home-empty">
                    <h3>No Downloaded Prefabs Yet</h3>
                    <p class="rsdw-muted">Click <strong>&#8595; Add to List</strong> on any community Build or Prefab (or import a <code>.rsdwpreset.zip</code> / <code>.json</code>) and it will appear here and in your in-game F6 Companion right away.</p>
                  </div>`;
                }
                return `<div class="rsdw-preset-grid">${cardsHtml}</div>`;
              })()
            : filterMode === "projects"
            ? (() => {
                if (!visibleProjects.length) {
                  return `<div class="rsdw-home-empty">
                    <h3>${projects.length ? "No Matching Saved Projects" : "No Saved Projects Yet"}</h3>
                    <p class="rsdw-muted">${
                      activeMeta.placedCount > 0
                        ? `Your active build (${activeMeta.placedCount.toLocaleString()} pieces) is shown above — click <strong>Save Project</strong> to store it permanently in <strong>My Projects</strong>, or start a new project.`
                        : `Click <strong>+ New Project</strong> or <strong>Open Project</strong> to create and manage your builds here with 1-click Copy, Rename, Export, and Delete.`
                    }</p>
                  </div>`;
                }
                return `<div class="rsdw-preset-grid">${renderProjectCardsHtml(visibleProjects)}</div>`;
              })()
            : `${
                filterMode === "all" && visibleProjects.length
                  ? `<div class="rsdw-home-section-head">
                       <h2>Your Saved Projects <span>(${visibleProjects.length})</span></h2>
                       <button type="button" class="rsdw-link-btn" data-home-filter="projects">View All Projects &rarr;</button>
                     </div>
                     <div class="rsdw-preset-grid" style="margin-bottom:18px;">${renderProjectCardsHtml(visibleProjects.slice(0, 6))}</div>
                     <div class="rsdw-home-section-head">
                       <h2>Templates, Community Builds &amp; Prefabs <span>(${visibleAll.length})</span></h2>
                     </div>`
                  : ""
              }<div class="rsdw-preset-grid">${cardsHtml}</div>
               ${
                 hasMoreCards
                   ? `<div class="rsdw-btn-row" style="justify-content:center;margin-top:14px;">
                        <button type="button" id="home-load-more-cards" class="rsdw-btn">Show More (${visibleAll.length - visible.length} remaining)</button>
                      </div>`
                   : ""
               }`
        }
      </div>
    `;

    // Bind hero & setup strip actions
    homeView.querySelector("#home-stat-projects")?.addEventListener("click", () => {
      filterMode = "projects";
      pageLimit = 24;
      renderHome();
    });
    homeView.querySelector("#home-stat-bridge")?.addEventListener("click", () => {
      onOpenLiveBridge?.();
    });

    // Active Workspace Bar actions
    homeView.querySelector("#active-proj-resume")?.addEventListener("click", () => {
      closeHome();
      onOpenBuilder?.();
    });
    homeView.querySelector("#active-proj-save")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      if (linkedActiveProject) {
        try {
          const saved = await saveActiveWorkspaceToProjects({ asCopy: false });
          statusNotice = `Saved "${saved.name}" (${saved.piece_count.toLocaleString()} pcs) to My Projects.`;
          renderHome();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      } else {
        openRenameProjectModal({ isActiveUnsaved: true });
      }
    });
    homeView.querySelector("#active-proj-copy")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      try {
        const saved = await saveActiveWorkspaceToProjects({ asCopy: true });
        statusNotice = `Saved copy "${saved.name}" (${saved.piece_count.toLocaleString()} pcs) to My Projects.`;
        renderHome();
      } catch (err) {
        statusError = err?.message || String(err);
        renderHome();
      }
    });
    homeView.querySelector("#active-proj-preset")?.addEventListener("click", () => {
      openSavePresetModal({});
    });
    homeView.querySelector("#active-proj-export")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      try {
        const doc = (await bridge.captureProjectDocument?.()) || bridge.exportBuildJson?.({});
        const res = await api.exportActiveProjectDialog?.({
          defaultName: linkedActiveProject?.name || activeMeta.buildName || "project",
          payload: doc,
        });
        if (res && !res.canceled) {
          statusNotice = `Exported active project to ${res.filePath}`;
          renderHome();
        }
      } catch (err) {
        statusError = err?.message || String(err);
        renderHome();
      }
    });
    homeView.querySelector("#active-proj-clear")?.addEventListener("click", async () => {
      const ok = api.confirmDialog
        ? await api.confirmDialog({
            title: "Clear Active Workspace",
            message: `Clear all ${activeMeta.placedCount.toLocaleString()} placed pieces from the active Builder workspace? Saved projects in My Projects are not affected.`,
            confirmLabel: "Clear Workspace",
          })
        : true;
      if (!ok) return;
      await bridge.startNewProject?.({ name: "Untitled Project", mode: "free" });
      setActiveProjectId("");
      statusNotice = "Cleared active workspace.";
      renderHome();
    });

    // Saved Project card actions
    for (const btn of homeView.querySelectorAll("[data-proj-open]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.projOpen;
        if (id && id === activeProjectId) {
          closeHome();
          onOpenBuilder?.();
        } else {
          await openSavedProjectIntoEditor(id);
        }
      });
    }
    for (const btn of homeView.querySelectorAll("[data-proj-save-active]")) {
      btn.addEventListener("click", async () => {
        statusError = "";
        statusNotice = "";
        try {
          const saved = await saveActiveWorkspaceToProjects({ asCopy: false });
          statusNotice = `Saved latest changes to "${saved.name}" (${saved.piece_count.toLocaleString()} pcs).`;
          renderHome();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
    for (const btn of homeView.querySelectorAll("[data-proj-copy]")) {
      btn.addEventListener("click", async () => {
        statusError = "";
        statusNotice = "";
        try {
          const dup = await api.duplicateProject(btn.dataset.projCopy, {});
          statusNotice = `Copied project to "${dup.name}" (${(dup.piece_count || 0).toLocaleString()} pcs).`;
          await loadPresetsList();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
    for (const btn of homeView.querySelectorAll("[data-proj-rename]")) {
      btn.addEventListener("click", () => {
        const proj = projects.find((x) => x.id === btn.dataset.projRename);
        if (proj) openRenameProjectModal({ project: proj });
      });
    }
    for (const btn of homeView.querySelectorAll("[data-proj-export]")) {
      btn.addEventListener("click", async () => {
        statusError = "";
        statusNotice = "";
        const proj = projects.find((x) => x.id === btn.dataset.projExport);
        try {
          const res = await api.exportProjectDialog?.({
            projectId: btn.dataset.projExport,
            defaultName: proj?.name || "project",
            format: "project",
          });
          if (res && !res.canceled) {
            statusNotice = `Exported "${proj?.name || "project"}" to ${res.filePath}`;
            renderHome();
          }
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
    for (const btn of homeView.querySelectorAll("[data-proj-delete]")) {
      btn.addEventListener("click", async () => {
        const proj = projects.find((x) => x.id === btn.dataset.projDelete);
        if (!proj) return;
        const ok = api.confirmDialog
          ? await api.confirmDialog({
              title: "Delete Project",
              message: `Permanently delete saved project "${proj.name}" (${(proj.piece_count || 0).toLocaleString()} pcs)?`,
              confirmLabel: "Delete Project",
            })
          : true;
        if (!ok) return;
        try {
          await api.deleteProject(proj.id);
          if (activeProjectId === proj.id) setActiveProjectId("");
          statusNotice = `Deleted project "${proj.name}".`;
          await loadPresetsList();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
    homeView.querySelector("#home-setup-open-game")?.addEventListener("click", () => {
      onOpenTab?.("game");
    });
    homeView.querySelector("#home-setup-open-live")?.addEventListener("click", () => {
      onOpenLiveBridge?.();
    });
    homeView.querySelector("#home-setup-open-settings")?.addEventListener("click", () => {
      onOpenTab?.("offline");
    });
    homeView.querySelector("#home-setup-install-bridge")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      try {
        const res = await onInstallBridgeAll?.();
        statusNotice = `Installed RSDWBuilderBridge v${res?.version || "1.1.0"} into ${res?.installedTo?.length || 1} UE4SS Mods directory(s).`;
      } catch (err) {
        statusError = err?.message || String(err);
      }
      renderHome();
    });
    homeView.querySelectorAll(".rsdw-home-more__menu button, .rsdw-card-more__menu button").forEach((b) => {
      b.addEventListener("click", () => {
        const det = b.closest("details");
        if (det) det.open = false;
      });
    });
    homeView.querySelectorAll("details.rsdw-card-more").forEach((det) => {
      det.addEventListener("toggle", () => {
        if (!det.open) return;
        homeView.querySelectorAll("details.rsdw-card-more[open]").forEach((other) => {
          if (other !== det) other.open = false;
        });
      });
    });
    homeView.querySelector("#home-new-build")?.addEventListener("click", () => {
      openStartProjectModal();
    });
    for (const btn of homeView.querySelectorAll("[data-home-open-kit]")) {
      btn.addEventListener("click", async () => {
        const det = btn.closest("details");
        if (det) det.open = false;
        const kitName = btn.dataset.homeOpenKit || "";
        closeHome();
        await onOpenBuilder?.({ mode: "free" });
        if (kitName) {
          bridge.selectModCategory?.(kitName);
        } else {
          bridge.setModOnlyFilter?.(false);
        }
      });
    }
    const kitsPopoverSearch = homeView.querySelector("#home-kits-popover-search");
    kitsPopoverSearch?.addEventListener("input", () => {
      const q = kitsPopoverSearch.value.trim().toLowerCase();
      const panel = kitsPopoverSearch.closest(".rsdw-kits-popover__panel");
      if (!panel) return;
      for (const grp of panel.querySelectorAll("[data-kit-group]")) {
        let visibleInGrp = 0;
        for (const item of grp.querySelectorAll("[data-kit-search]")) {
          const ok = !q || (item.dataset.kitSearch || "").includes(q);
          item.hidden = !ok;
          if (ok) visibleInGrp++;
        }
        grp.hidden = visibleInGrp === 0;
      }
    });
    homeView.querySelector("details.rsdw-kits-popover")?.addEventListener("toggle", (ev) => {
      if (ev.currentTarget.open) {
        requestAnimationFrame(() => kitsPopoverSearch?.focus());
      }
    });
    homeView.querySelector("#home-open-project")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      try {
        const res = await api.openProjectDialog?.();
        if (res && !res.canceled && res.data) {
          if (res.kind === "prop" || res.data?.schema === "RSDWBaseBuilder.PropProject.v1") {
            closeHome();
            await window.__RSDW_DESKTOP_UI__?.propBuilder?.openPropProjectDocument(res.data, { filePath: res.filePath });
            return;
          }
          if (res.data.schema === "rsdwtools.buildings.v1") {
            await bridge.importBuildJsonData(res.data, { filename: res.filePath.split(/[\\/]/).pop(), append: false });
          } else {
            await bridge.openProjectDocument(res.data, { confirm: false });
          }
          const openedName =
            String(res.data?.name || res.data?.build?.build_name || res.filePath.split(/[\\/]/).pop().replace(/(\.rsdwproject)?\.json$/i, "")).trim() ||
            "Imported Project";
          bridge.setBuildName?.(openedName);
          try {
            const saved = await saveActiveWorkspaceToProjects({ asCopy: true, overrideName: openedName });
            setActiveProjectId(saved.id);
          } catch {}
          bridge.focusCamera?.([]);
          closeHome();
          onOpenBuilder?.();
          bridge.showNotice?.(`Opened project: ${openedName}`);
        }
      } catch (err) {
        statusError = err?.message || String(err);
        renderHome();
      }
    });
    homeView.querySelector("#home-resume-builder")?.addEventListener("click", () => {
      closeHome();
      onOpenBuilder?.();
    });
    homeView.querySelector("#home-submit-build")?.addEventListener("click", () => {
      onOpenTab?.("submitBuild");
    });
    homeView.querySelector("#home-load-more-cards")?.addEventListener("click", () => {
      pageLimit += 24;
      renderHome();
    });
    homeView.querySelector("#home-save-current")?.addEventListener("click", () => {
      openSavePresetModal({});
    });
    homeView.querySelector("#home-capture-game")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      const liveNow = getLiveState?.() || null;
      if (!liveNow?.inWorld) {
        onOpenLiveBridge?.();
        return;
      }
      statusNotice = "Capturing your live in-game build from RuneScape: Dragonwilds...";
      renderHome();
      try {
        const capRes = await api.captureInGame({ mode: "connected", radiusCm: 5000, includeGhosts: false });
        const data = capRes?.data || (await api.readCapturedBuild())?.data;
        if (!data || !Array.isArray(data.pieces) || !data.pieces.length) {
          throw new Error("No building pieces found within 10m of your character. Open Live Game Bridge to choose a wider capture radius.");
        }
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
        data.name = `In-Game Base (${stamp})`;
        await bridge.importBuildJsonData(data, { filename: "InGame_Capture.json", append: false });
        closeHome();
        onOpenBuilder?.();
        await new Promise((r) => setTimeout(r, 950));
        openSavePresetModal({});
      } catch (err) {
        statusNotice = "";
        statusError = err?.message || String(err);
        renderHome();
      }
    });
    homeView.querySelector("#home-import-preset")?.addEventListener("click", async () => {
      statusError = "";
      statusNotice = "";
      try {
        const res = await api.importPresetDialog();
        if (res && !res.canceled && res.preset) {
          statusNotice = `Imported preset "${res.preset.name}" (${res.preset.stats?.total_pieces || 0} pieces).`;
          await loadPresetsList();
        }
      } catch (err) {
        statusError = err?.message || String(err);
        renderHome();
      }
    });

    // Filters & search
    for (const chip of homeView.querySelectorAll("[data-home-filter]")) {
      chip.addEventListener("click", () => {
        filterMode = chip.dataset.homeFilter;
        pageLimit = 24;
        renderHome();
        if (filterMode === "nexus_buildings") {
          loadHomeNexusBuildings({ force: false });
        }
      });
    }
    homeView.querySelector("#home-refresh-library")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.style.opacity = "0.55";
      try {
        await loadPresetsList();
        statusNotice = "Reloaded local Projects, Presets, Downloaded & Favorites from disk.";
        renderHome();
      } catch (err) {
        statusError = err?.message || String(err);
        renderHome();
      }
    });
    homeView.querySelector("#home-nb-refresh")?.addEventListener("click", () => loadHomeNexusBuildings({ force: true }));
    homeView.querySelector("#home-nb-sort")?.addEventListener("change", (e) => loadHomeNexusBuildings({ force: false, sort: e.target.value }));
    homeView.querySelector("#home-source-filter")?.addEventListener("change", (e) => {
      filterMode = e.target.value || "all";
      pageLimit = 24;
      renderHome();
    });
    homeView.querySelector("#home-mod-filter")?.addEventListener("change", (e) => {
      modFilter = e.target.value || "all";
      pageLimit = 24;
      renderHome();
    });
    const searchEl = homeView.querySelector("#home-search-input");
    searchEl?.addEventListener("input", () => {
      searchText = searchEl.value;
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        renderHome();
        const refocus = homeView.querySelector("#home-search-input");
        if (refocus) {
          refocus.focus();
          refocus.setSelectionRange(searchText.length, searchText.length);
        }
      }, 110);
    });

    // External Nexus links
    for (const linkBtn of homeView.querySelectorAll("[data-open-url]")) {
      linkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        api.openExternalUrl?.(linkBtn.dataset.openUrl);
      });
    }

    // Favorite star toggle (syncs to favorites.json & F6 Companion in real time)
    for (const favBtn of homeView.querySelectorAll("[data-toggle-fav]")) {
      favBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = favBtn.dataset.toggleFav;
        if (!id || typeof api.toggleFavorite !== "function") return;
        try {
          const res = await api.toggleFavorite(id);
          if (res?.favorite) favoriteIds.add(id);
          else favoriteIds.delete(id);
          for (const p of presets) if (p.id === id) p.favorite = Boolean(res?.favorite);
          for (const pr of projects) if (pr.id === id) pr.favorite = Boolean(res?.favorite);
          renderHome();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }

    // Download community RSDWBuilds prefab/build into local Downloaded library (immediately visible in F6 Companion!)
    for (const dlBtn of homeView.querySelectorAll("[data-rsdw-download]")) {
      dlBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = dlBtn.dataset.rsdwDownload;
        const rsdwItem = [...(rsdwCatalog.builds || []), ...(rsdwCatalog.prefabs || [])].find((x) => x.id === id);
        if (!rsdwItem || typeof api.downloadRsdwBuildToLibrary !== "function") return;
        statusError = "";
        downloadingIds.add(id);
        renderHome();
        try {
          const res = await api.downloadRsdwBuildToLibrary(rsdwItem);
          downloadingIds.delete(id);
          statusNotice = res.alreadyDownloaded
            ? `Updated "${res.preset?.name || rsdwItem.name}" (${res.pieceCount} pcs) in Downloaded — ready in F6 Companion!`
            : `Downloaded "${res.preset?.name || rsdwItem.name}" (${res.pieceCount} pcs) to your Downloaded list — now live in F6 Companion!`;
          bridge.showNotice?.(statusNotice);
          await loadPresetsList();
        } catch (err) {
          downloadingIds.delete(id);
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }

    // Card actions
    for (const btn of homeView.querySelectorAll("[data-preset-open]")) {
      btn.addEventListener("click", async () => {
        await openPresetIntoEditor(btn.dataset.presetOpen, { openPushAfter: false });
      });
    }
    for (const btn of homeView.querySelectorAll("[data-preset-push]")) {
      btn.addEventListener("click", async () => {
        await openPresetIntoEditor(btn.dataset.presetPush, { openPushAfter: true });
      });
    }
    for (const btn of homeView.querySelectorAll("[data-preset-export]")) {
      btn.addEventListener("click", async () => {
        statusError = "";
        statusNotice = "";
        const preset = presets.find((x) => x.id === btn.dataset.presetExport);
        const safe = String(preset?.id || "preset").replace(/[^a-z0-9_-]+/gi, "_");
        try {
          const res = await api.exportPresetZip(btn.dataset.presetExport, `${safe}.rsdwpreset.zip`);
          if (res && !res.canceled) {
            statusNotice = `Exported portable preset archive to ${res.filePath}`;
            renderHome();
          }
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
    for (const btn of homeView.querySelectorAll("[data-preset-edit]")) {
      btn.addEventListener("click", async () => {
        const preset = presets.find((x) => x.id === btn.dataset.presetEdit);
        if (preset) openSavePresetModal({ existingPreset: preset });
      });
    }
    for (const btn of homeView.querySelectorAll("[data-preset-delete]")) {
      btn.addEventListener("click", async () => {
        const preset = presets.find((x) => x.id === btn.dataset.presetDelete);
        if (!preset) return;
        const ok = api.confirmDialog
          ? await api.confirmDialog({ title: "Delete Preset", message: `Delete saved preset "${preset.name}" from your library?`, confirmLabel: "Delete" })
          : true;
        if (!ok) return;
        try {
          await api.deletePreset(preset.id);
          statusNotice = `Deleted preset "${preset.name}".`;
          await loadPresetsList();
        } catch (err) {
          statusError = err?.message || String(err);
          renderHome();
        }
      });
    }
  }

  async function openPresetIntoEditor(presetId, { openPushAfter = false } = {}) {
    statusError = "";
    try {
      const rsdwItem = [...(rsdwCatalog.builds || []), ...(rsdwCatalog.prefabs || [])].find((x) => x.id === presetId);
      let preset = null;
      let buildJson = null;
      if (rsdwItem) {
        statusNotice = `Loading "${rsdwItem.name}" from RSDWBuilds.com…`;
        renderHome();
        const loaded = await api.loadRsdwBuildBlueprint({
          dataset: rsdwItem.dataset,
          slug: rsdwItem.slug,
          downloadUrl: rsdwItem.download_url,
        });
        preset = rsdwItem;
        buildJson = loaded.buildJson;
        statusNotice = "";
      } else {
        const loaded = await api.loadPreset(presetId);
        preset = loaded.preset;
        buildJson = loaded.buildJson;
      }
      const res = await bridge.importBuildJsonData(buildJson, {
        filename: `${preset.name}.json`,
        append: false,
      });
      bridge.focusCamera?.([]);
      closeHome();
      onOpenBuilder?.();
      bridge.showNotice?.(`Loaded "${preset.name}" (${res.imported} pieces${res.skipped ? `, ${res.skipped} skipped` : ""})`);
      if (openPushAfter) {
        onOpenLiveBridge?.();
      }
    } catch (err) {
      statusNotice = "";
      statusError = err?.message || String(err);
      renderHome();
    }
  }

  // -------------------------------------------------------------------------
  // Save / Edit Preset Modal with Live Nexus Mods GraphQL Lookup
  // -------------------------------------------------------------------------
  let saveDraft = null;

  async function openSavePresetModal({ existingPreset = null, overrideBuildJson = null } = {}) {
    const kits = getInstalledKits?.() || [];
    const kitById = new Map(kits.map((k) => [String(k.kit_id || "").toLowerCase(), k]));

    let buildJson = null;
    let initialCoverDataUrl = "";
    let initialCoverUrl = existingPreset?.cover_url || "";
    let requiredMods = [];

    if (existingPreset) {
      try {
        const loaded = await api.loadPreset(existingPreset.id);
        buildJson = loaded.buildJson;
      } catch {
        buildJson = null;
      }
      requiredMods = (existingPreset.required_mods || []).map((m) => ({
        ...m,
        _searchQuery: m.nexus_name || m.kit_name || "",
        _searchResults: [],
        _searching: false,
        _searchError: "",
      }));
    } else {
      buildJson = overrideBuildJson || bridge.exportBuildJson?.({});
      if (!buildJson || (!buildJson.count && !buildJson.item_count && !(buildJson.actors || []).length)) {
        bridge.showNotice?.("Place at least one piece in the builder before saving a preset.");
        return;
      }
      // Capture a crisp 3D viewport snapshot automatically!
      const shot = bridge.captureViewportScreenshot?.({ width: 960, height: 600 });
      if (shot?.dataUrl) initialCoverDataUrl = shot.dataUrl;

      requiredMods = (buildJson.required_mods || []).map((rm) => {
        const km = kitById.get(String(rm.kit_id || "").toLowerCase()) || null;
        return {
          kit_id: rm.kit_id || km?.kit_id || "",
          kit_name: km?.kit_name || rm.kit_name || rm.ue_mount_roots?.[0] || "Custom Mod",
          version: km?.version || rm.version || "",
          author: km?.author || rm.author || "",
          ue_mount_roots: rm.ue_mount_roots || [],
          piece_count: Number(rm.piece_count || 0),
          nexus_mod_id: rm.nexus_mod_id || null,
          nexus_url: rm.nexus_url || "",
          nexus_name: rm.nexus_name || "",
          nexus_author: rm.nexus_author || "",
          nexus_version: rm.nexus_version || "",
          nexus_picture_url: rm.nexus_picture_url || "",
          nexus_summary: rm.nexus_summary || "",
          curseforge_project_id: rm.curseforge_project_id || null,
          curseforge_slug: rm.curseforge_slug || "",
          curseforge_url: rm.curseforge_url || "",
          curseforge_name: rm.curseforge_name || "",
          curseforge_author: rm.curseforge_author || "",
          curseforge_version: rm.curseforge_version || "",
          curseforge_picture_url: rm.curseforge_picture_url || "",
          curseforge_summary: rm.curseforge_summary || "",
          _cfInput: rm.curseforge_url || (rm.curseforge_project_id ? String(rm.curseforge_project_id) : rm.curseforge_slug || ""),
          _searchQuery: km?.kit_name || rm.kit_name || "",
          _searchResults: [],
          _searching: false,
          _searchError: "",
        };
      });
    }

    saveDraft = {
      id: existingPreset?.id || "",
      name: existingPreset?.name || buildJson?.name || "My Dragonwilds Base",
      author: existingPreset?.author || getProfile?.()?.displayName || "Local Builder",
      version: existingPreset?.version || "1.0.0",
      tags: (existingPreset?.tags || (requiredMods.length ? ["Modded"] : ["Vanilla"])).join(", "),
      description: existingPreset?.description || "",
      buildJson,
      imageDataUrl: initialCoverDataUrl,
      coverPreviewUrl: initialCoverDataUrl || initialCoverUrl,
      requiredMods,
      saving: false,
      error: "",
    };

    const spEyebrow = saveBackdrop.querySelector("#sp-eyebrow");
    const spSub = saveBackdrop.querySelector(".rsdw-modal__subtitle");
    if (spEyebrow) spEyebrow.textContent = "Preset & Blueprint Library";
    if (spTitle) spTitle.textContent = existingPreset ? `Edit Preset: ${existingPreset.name}` : "Save Build as Preset";
    if (spSub) spSub.textContent = "Attach cover artwork, description, authorship, and live Nexus Mods links for any modded kits included in this build.";
    saveBackdrop.hidden = false;
    renderSaveModal();

    // Auto-resolve Nexus Mods links in the background for any unlinked modded kits!
    if (requiredMods.some((m) => !m.nexus_url)) {
      autoResolveAllDraftMods();
    }
  }

  async function autoResolveAllDraftMods() {
    if (!saveDraft || typeof api.autoResolveKitNexus !== "function") return;
    let changed = false;
    for (const mod of saveDraft.requiredMods) {
      if (mod.nexus_url) continue;
      mod._searching = true;
      renderSaveModal();
      try {
        const res = await api.autoResolveKitNexus({
          kitId: mod.kit_id,
          kitName: mod.kit_name,
          author: mod.author,
        });
        if (res?.matched) {
          applyNexusToMod(mod, res.matched);
          changed = true;
        }
      } catch {}
      mod._searching = false;
    }
    if (changed || saveDraft) renderSaveModal();
  }

  function applyNexusToMod(mod, nx) {
    mod.nexus_mod_id = nx?.modId || null;
    mod.nexus_url = nx?.url || "";
    mod.nexus_name = nx?.name || "";
    mod.nexus_author = nx?.author || "";
    mod.nexus_version = nx?.version || "";
    mod.nexus_picture_url = nx?.pictureUrl || "";
    mod.nexus_summary = nx?.summary || "";
    mod._searchResults = [];
    mod._searchError = "";
  }

  function closeSaveModal() {
    saveBackdrop.hidden = true;
    saveDraft = null;
  }

  function openStartProjectModal() {
    saveDraft = null;
    const spEyebrow = saveBackdrop.querySelector("#sp-eyebrow");
    const spSub = saveBackdrop.querySelector(".rsdw-modal__subtitle");
    if (spEyebrow) spEyebrow.textContent = "Project Workspace";
    if (spTitle) spTitle.textContent = "Start New Project";
    if (spSub) spSub.textContent = "Start from a blank canvas, a saved template, or import your live in-game base directly from RuneScape: Dragonwilds.";
    saveBackdrop.hidden = false;
    const starterOptions = [
      `<option value="">Blank Canvas (Empty Workspace)</option>`,
      `<option value="__live_game__">Live In-Game Capture (Import Base from Running Game)</option>`,
      ...presets.map(
        (p) => `<option value="${escapeHtml(p.id)}">${p.bundled ? "[Starter] " : "[Saved] "}${escapeHtml(p.name)} (${p.stats?.total_pieces || 0} pcs)</option>`
      ),
    ].join("");
    spBody.innerHTML = `
      <div class="rsdw-form-grid">
        <label class="rsdw-field rsdw-field--full">
          <span>Project Name</span>
          <input id="np-name" type="text" value="My Dragonwilds Project" placeholder="e.g. Wintumber Castle Kit" autocomplete="off" />
        </label>
        <label class="rsdw-field">
          <span>Workspace Mode</span>
          <select id="np-mode">
            <option value="free" selected>Free Build (Centered Grid — Ideal for Prefabs, 3D Models &amp; Cooking)</option>
            <option value="world">World Build (Map Terrain &amp; Exact World Coordinates)</option>
          </select>
        </label>
        <label class="rsdw-field">
          <span>Starting Source / Template</span>
          <select id="np-template">${starterOptions}</select>
        </label>
      </div>
      <div id="np-live-opts" class="rsdw-card" style="margin-top:10px;" hidden>
        <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
          <div>
            <strong>Live In-Game Capture Settings</strong>
            <div class="rsdw-muted" style="font-size:0.75rem;">Pulls your structural building pieces &amp; decorations straight from <code>RSDWBuilderBridge</code>.</div>
          </div>
          <div class="rsdw-btn-row">
            <select id="np-live-scope" class="rsdw-console__select">
              <option value="connected" selected>Connected Build (Standing In/Next To)</option>
              <option value="radius:2500">25m Radius</option>
              <option value="radius:5000">50m Radius</option>
              <option value="radius:15000">150m Radius</option>
              <option value="radius:0">Entire Loaded World</option>
            </select>
            <label class="mod-filter-toggle">
              <input id="np-live-ghosts" type="checkbox" />
              <span>Ghosts</span>
            </label>
          </div>
        </div>
      </div>
      <div id="np-error" class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:8px;" hidden></div>
      <p class="rsdw-muted" style="margin-top:8px;">Tip: Organize sections into <strong>Collections</strong> in the right Inspector so you can later export or cook individual parts or the entire project.</p>
      <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:12px;">
        <button type="button" id="np-cancel" class="rsdw-btn">Cancel</button>
        <button type="button" id="np-import-live-quick" class="rsdw-btn rsdw-btn--info" title="Start this project by capturing your current in-game build">Import from Live Game</button>
        <button type="button" id="np-create" class="rsdw-btn rsdw-btn--primary">Create &amp; Open in Builder</button>
      </div>
    `;

    const nameInput = spBody.querySelector("#np-name");
    const tplSelect = spBody.querySelector("#np-template");
    const liveOptsBox = spBody.querySelector("#np-live-opts");
    const errBox = spBody.querySelector("#np-error");
    const createBtn = spBody.querySelector("#np-create");
    const quickLiveBtn = spBody.querySelector("#np-import-live-quick");

    const syncLiveOptsVisibility = () => {
      if (liveOptsBox) liveOptsBox.hidden = tplSelect?.value !== "__live_game__";
    };
    tplSelect?.addEventListener("change", syncLiveOptsVisibility);
    syncLiveOptsVisibility();

    // Ensure the Project Name input gets clean keyboard focus immediately when opened
    requestAnimationFrame(() => {
      if (nameInput) {
        nameInput.focus();
        nameInput.select();
      }
    });

    async function submitStartProject({ forceLiveGame = false } = {}) {
      const name = (nameInput?.value || "").trim() || "New Project";
      const mode = spBody.querySelector("#np-mode")?.value || "free";
      const templateId = forceLiveGame ? "__live_game__" : (tplSelect?.value || "");
      if (errBox) { errBox.hidden = true; errBox.textContent = ""; }
      if (createBtn) createBtn.disabled = true;
      if (quickLiveBtn) quickLiveBtn.disabled = true;
      try {
        if (templateId === "__live_game__") {
          const scope = String(spBody.querySelector("#np-live-scope")?.value || "connected");
          const capMode = scope === "connected" ? "connected" : "radius";
          const radiusCm = scope.startsWith("radius:") ? Number(scope.slice(7)) : 5000;
          const includeGhosts = Boolean(spBody.querySelector("#np-live-ghosts")?.checked);
          bridge.showImportProgress?.({
            active: true,
            title: `Importing "${name}" from Live Game`,
            phase: "Capturing",
            stage: 0,
            percent: 4,
            message: "Reading placed vanilla & modded pieces from RuneScape: Dragonwilds…",
          });
          const capRes = await api.captureInGame({ mode: capMode, radiusCm, includeGhosts });
          let capturedData = capRes?.data || null;
          if (!capturedData) {
            const loaded = await api.readCapturedBuild?.();
            capturedData = loaded?.data || null;
          }
          if (!capturedData || !Array.isArray(capturedData.pieces) || !capturedData.pieces.length) {
            throw new Error("Live game capture returned 0 pieces. Make sure the game is running and you are in a world near a build.");
          }
          await bridge.startNewProject?.({ name, mode });
          const impRes = await bridge.importBuildJsonData({ ...capturedData, name }, { filename: `${name}.json`, append: false });
          bridge.focusCamera?.([]);
          try {
            const saved = await saveActiveWorkspaceToProjects({ asCopy: true, overrideName: name });
            setActiveProjectId(saved.id);
          } catch {}
          closeSaveModal();
          closeHome();
          await onOpenBuilder?.({ mode });
          const cachedNote = impRes?.autoCachedKits?.length
            ? ` • auto-cached ${impRes.autoCachedKits.map((k) => k.kitName || k.kitId).join(", ")}`
            : "";
          bridge.showNotice?.(`Started "${name}" from live game (${impRes.imported} pieces${cachedNote})`);
          return;
        }
        await bridge.startNewProject?.({ name, mode });
        if (templateId) {
          const { buildJson } = await api.loadPreset(templateId);
          await bridge.importBuildJsonData({ ...buildJson, name }, { filename: `${name}.json`, append: false });
          bridge.focusCamera?.([]);
        }
        try {
          const saved = await saveActiveWorkspaceToProjects({ asCopy: true, overrideName: name });
          setActiveProjectId(saved.id);
        } catch {}
        closeSaveModal();
        closeHome();
        await onOpenBuilder?.({ mode });
        bridge.showNotice?.(`Started project "${name}"`);
      } catch (err) {
        if (errBox) {
          errBox.textContent = err?.message || String(err);
          errBox.hidden = false;
        }
      } finally {
        if (createBtn) createBtn.disabled = false;
        if (quickLiveBtn) quickLiveBtn.disabled = false;
      }
    }

    nameInput?.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        submitStartProject({ forceLiveGame: false });
      }
    });
    spBody.querySelector("#np-cancel")?.addEventListener("click", closeSaveModal);
    createBtn?.addEventListener("click", () => submitStartProject({ forceLiveGame: false }));
    quickLiveBtn?.addEventListener("click", () => {
      if (tplSelect) tplSelect.value = "__live_game__";
      syncLiveOptsVisibility();
      submitStartProject({ forceLiveGame: true });
    });
  }

  function syncDraftFieldsFromDom() {
    if (!saveDraft) return;
    const nameEl = spBody.querySelector("#sp-name");
    const authorEl = spBody.querySelector("#sp-author");
    const verEl = spBody.querySelector("#sp-version");
    const tagsEl = spBody.querySelector("#sp-tags");
    const descEl = spBody.querySelector("#sp-desc");
    if (nameEl) saveDraft.name = nameEl.value;
    if (authorEl) saveDraft.author = authorEl.value;
    if (verEl) saveDraft.version = verEl.value;
    if (tagsEl) saveDraft.tags = tagsEl.value;
    if (descEl) saveDraft.description = descEl.value;
    saveDraft.requiredMods.forEach((m, idx) => {
      const qEl = spBody.querySelector(`#sp-nx-q-${idx}`);
      if (qEl) m._searchQuery = qEl.value;
      const cfEl = spBody.querySelector(`#sp-cf-q-${idx}`);
      if (cfEl) m._cfInput = cfEl.value;
    });
  }

  function renderSaveModal() {
    if (!saveDraft) return;
    const d = saveDraft;

    const modsHtml = d.requiredMods.length
      ? d.requiredMods
          .map((m, idx) => {
            const linkedHtml = m.nexus_url
              ? `<div class="rsdw-nx-linked">
                   ${m.nexus_picture_url ? `<img class="rsdw-nx-linked__thumb" src="${escapeHtml(m.nexus_picture_url)}" alt="" />` : ""}
                   <div class="rsdw-nx-linked__info">
                     <strong>${escapeHtml(m.nexus_name || `Nexus Mod #${m.nexus_mod_id}`)}</strong>
                     <div class="rsdw-muted">${m.nexus_author ? `by ${escapeHtml(m.nexus_author)} &bull; ` : ""}<span class="rsdw-mono">${escapeHtml(m.nexus_url)}</span></div>
                   </div>
                   <div class="rsdw-btn-row">
                     <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-open-url="${escapeHtml(m.nexus_url)}">Open &#8599;</button>
                     <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-clear-nx="${idx}">Unlink</button>
                   </div>
                 </div>`
              : `<div class="rsdw-muted" style="font-size:0.78rem;">No Nexus Mods link attached yet — search live Nexus Mods or paste a Nexus URL / Mod ID below.</div>`;

            const resultsHtml = m._searchResults.length
              ? `<div class="rsdw-nx-results">
                   ${m._searchResults
                     .map(
                       (r, rIdx) => `
                     <button type="button" class="rsdw-nx-result-row" data-sp-pick-nx="${idx}:${rIdx}">
                       ${r.pictureUrl ? `<img src="${escapeHtml(r.pictureUrl)}" alt="" />` : `<div class="rsdw-nx-result-ph">#${r.modId}</div>`}
                       <div class="rsdw-nx-result-meta">
                         <strong>${escapeHtml(r.name)}</strong>
                         <span>by ${escapeHtml(r.author || "Unknown")} &bull; #${r.modId} &bull; ${Number(r.downloads || 0).toLocaleString()} DLs</span>
                       </div>
                       <span class="rsdw-source-tag rsdw-source-tag--runeschema">Link</span>
                     </button>`
                     )
                     .join("")}
                 </div>`
              : "";

            return `
              <div class="rsdw-kit-card">
                <div class="rsdw-card__row" style="margin-bottom:6px;">
                  <div>
                    <strong>${escapeHtml(m.kit_name)}</strong>
                    <span class="rsdw-muted"> &bull; ${m.piece_count} pc${m.piece_count === 1 ? "" : "s"}${m.ue_mount_roots?.length ? ` &bull; <span class="rsdw-mono">${escapeHtml(m.ue_mount_roots.join(", "))}</span>` : ""}</span>
                  </div>
                  ${m._searching ? `<span class="rsdw-source-tag rsdw-source-tag--paks">Querying Nexus...</span>` : ""}
                </div>
                ${linkedHtml}
                <div class="rsdw-btn-row" style="margin-top:8px;">
                  <input id="sp-nx-q-${idx}" class="rsdw-scanner-search" style="flex:1;" type="text" value="${escapeHtml(m._searchQuery)}" placeholder="Search Nexus Mods or paste nexusmods.com/.../mods/ID..." />
                  <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-search-nx="${idx}" ${m._searching ? "disabled" : ""}>Search Nexus</button>
                </div>
                ${m._searchError ? `<div class="rsdw-muted" style="color:#ffb199;margin-top:4px;">${escapeHtml(m._searchError)}</div>` : ""}
                ${resultsHtml}
                <div class="rsdw-btn-row" style="margin-top:6px;">
                  <input id="sp-cf-q-${idx}" class="rsdw-scanner-search" style="flex:1;" type="text" value="${escapeHtml(m._cfInput || m.curseforge_url || "")}" placeholder="Optional CurseForge URL, slug, or Project ID..." />
                  <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-link-cf="${idx}">Link CF</button>
                  ${m.curseforge_url ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-open-url="${escapeHtml(m.curseforge_url)}">CF &#8599;</button><button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-clear-cf="${idx}">&times;</button>` : ""}
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="rsdw-muted">This build uses 100% vanilla Dragonwilds pieces — no external Nexus Mods required.</div>`;

    spBody.innerHTML = `
      <div class="rsdw-preset-editor-top">
        <div class="rsdw-preset-cover-box">
          ${
            d.coverPreviewUrl
              ? `<img src="${escapeHtml(d.coverPreviewUrl)}" alt="Preset Cover" />`
              : `<div class="rsdw-preset-card__placeholder"><span>No Cover</span></div>`
          }
          <div class="rsdw-btn-row" style="margin-top:8px;justify-content:center;">
            <button type="button" id="sp-capture-3d" class="rsdw-btn rsdw-btn--sm">Capture 3D Viewport</button>
            <button type="button" id="sp-pick-img" class="rsdw-btn rsdw-btn--sm">Choose Image...</button>
          </div>
        </div>
        <div class="rsdw-form-grid" style="flex:1;">
          <label class="rsdw-field rsdw-field--full">
            <span>Preset Name</span>
            <input id="sp-name" type="text" value="${escapeHtml(d.name)}" placeholder="e.g. Wintumber Gingerbread Manor" />
          </label>
          <label class="rsdw-field">
            <span>Author</span>
            <input id="sp-author" type="text" value="${escapeHtml(d.author)}" placeholder="Your name or handle" />
          </label>
          <label class="rsdw-field">
            <span>Version</span>
            <input id="sp-version" type="text" value="${escapeHtml(d.version)}" placeholder="1.0.0" />
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>Tags (comma-separated)</span>
            <input id="sp-tags" type="text" value="${escapeHtml(d.tags)}" placeholder="Gingerbread, Crypt, Starter, Castle" />
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>Description</span>
            <textarea id="sp-desc" rows="3" placeholder="Describe your build, placement notes, or inspiration...">${escapeHtml(d.description)}</textarea>
          </label>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>Included Mod Kits &amp; Live Nexus Mods Links</h3>
            <p class="rsdw-muted">Pulls live metadata from Nexus Mods (<code>runescapedragonwilds</code>) — saved automatically into the preset and portable <code>.rsdwpreset.zip</code>.</p>
          </div>
          ${
            d.requiredMods.length
              ? `<button type="button" id="sp-auto-nexus" class="rsdw-btn rsdw-btn--sm">Auto-Find on Nexus</button>`
              : ""
          }
        </div>
        <div class="rsdw-kit-list">${modsHtml}</div>
      </div>

      ${d.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(d.error)}</div>` : ""}

      <div class="rsdw-btn-row" style="justify-content:flex-end;">
        <button type="button" id="sp-cancel" class="rsdw-btn">Cancel</button>
        <button type="button" id="sp-submit" class="rsdw-btn rsdw-btn--primary" ${d.saving ? "disabled" : ""}>${d.saving ? "Saving..." : d.id ? "Update Preset" : "Save to Home Library"}</button>
      </div>
    `;

    spBody.querySelector("#sp-capture-3d")?.addEventListener("click", () => {
      syncDraftFieldsFromDom();
      const shot = bridge.captureViewportScreenshot?.({ width: 960, height: 600 });
      if (shot?.dataUrl) {
        saveDraft.imageDataUrl = shot.dataUrl;
        saveDraft.coverPreviewUrl = shot.dataUrl;
        renderSaveModal();
      }
    });
    spBody.querySelector("#sp-pick-img")?.addEventListener("click", async () => {
      syncDraftFieldsFromDom();
      const picked = await api.pickPresetImage?.();
      if (picked && !picked.canceled && picked.dataUrl) {
        saveDraft.imageDataUrl = picked.dataUrl;
        saveDraft.coverPreviewUrl = picked.dataUrl;
        renderSaveModal();
      }
    });
    spBody.querySelector("#sp-auto-nexus")?.addEventListener("click", () => {
      syncDraftFieldsFromDom();
      autoResolveAllDraftMods();
    });
    spBody.querySelector("#sp-cancel")?.addEventListener("click", closeSaveModal);

    for (const btn of spBody.querySelectorAll("[data-sp-open-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.spOpenUrl));
    }
    for (const btn of spBody.querySelectorAll("[data-sp-clear-nx]")) {
      btn.addEventListener("click", () => {
        syncDraftFieldsFromDom();
        const mod = saveDraft.requiredMods[Number(btn.dataset.spClearNx)];
        if (mod) {
          applyNexusToMod(mod, null);
          renderSaveModal();
        }
      });
    }
    for (const btn of spBody.querySelectorAll("[data-sp-search-nx]")) {
      btn.addEventListener("click", async () => {
        syncDraftFieldsFromDom();
        const idx = Number(btn.dataset.spSearchNx);
        const mod = saveDraft.requiredMods[idx];
        if (!mod) return;
        const query = (mod._searchQuery || "").trim();
        if (!query) return;
        mod._searching = true;
        mod._searchError = "";
        renderSaveModal();
        try {
          const res = await api.searchNexusMods({ query, limit: 6 });
          mod._searchResults = res?.items || [];
          if (!mod._searchResults.length) {
            mod._searchError = res?.offline
              ? "Offline Mode is enabled and no cached Nexus results were found."
              : `No Nexus Mods found matching "${query}". Try a shorter keyword or paste a Nexus Mod ID / URL.`;
          }
        } catch (err) {
          mod._searchError = err?.message || String(err);
        } finally {
          mod._searching = false;
          renderSaveModal();
        }
      });
    }
    for (const btn of spBody.querySelectorAll("[data-sp-pick-nx]")) {
      btn.addEventListener("click", () => {
        syncDraftFieldsFromDom();
        const [mIdx, rIdx] = btn.dataset.spPickNx.split(":").map(Number);
        const mod = saveDraft.requiredMods[mIdx];
        const picked = mod?._searchResults?.[rIdx];
        if (mod && picked) {
          applyNexusToMod(mod, picked);
          renderSaveModal();
        }
      });
    }

    for (const btn of spBody.querySelectorAll("[data-sp-link-cf]")) {
      btn.addEventListener("click", async () => {
        syncDraftFieldsFromDom();
        const idx = Number(btn.dataset.spLinkCf);
        const mod = saveDraft.requiredMods[idx];
        const raw = String(mod?._cfInput || "").trim();
        if (!mod || !raw) return;
        try {
          const cf = await api.getCurseForgeMod?.({ idOrUrlOrSlug: raw, force: true });
          if (cf) {
            mod.curseforge_project_id = cf.projectId || null;
            mod.curseforge_slug = cf.slug || "";
            mod.curseforge_url = cf.url || "";
            mod.curseforge_name = cf.name || "";
            mod.curseforge_author = cf.author || "";
            mod.curseforge_version = cf.version || "";
            mod.curseforge_picture_url = cf.pictureUrl || "";
            mod.curseforge_summary = cf.summary || "";
            mod._cfInput = cf.url || raw;
          }
        } catch {}
        renderSaveModal();
      });
    }
    for (const btn of spBody.querySelectorAll("[data-sp-clear-cf]")) {
      btn.addEventListener("click", () => {
        syncDraftFieldsFromDom();
        const mod = saveDraft.requiredMods[Number(btn.dataset.spClearCf)];
        if (mod) {
          mod.curseforge_project_id = null;
          mod.curseforge_slug = "";
          mod.curseforge_url = "";
          mod.curseforge_name = "";
          mod.curseforge_author = "";
          mod.curseforge_version = "";
          mod.curseforge_picture_url = "";
          mod.curseforge_summary = "";
          mod._cfInput = "";
          renderSaveModal();
        }
      });
    }

    spBody.querySelector("#sp-submit")?.addEventListener("click", async () => {
      syncDraftFieldsFromDom();
      saveDraft.saving = true;
      saveDraft.error = "";
      renderSaveModal();
      try {
        const cleanMods = saveDraft.requiredMods.map((m) => ({
          kit_id: m.kit_id,
          kit_name: m.kit_name,
          version: m.version,
          author: m.author,
          ue_mount_roots: m.ue_mount_roots,
          piece_count: m.piece_count,
          nexus_mod_id: m.nexus_mod_id,
          nexus_url: m.nexus_url,
          nexus_name: m.nexus_name,
          nexus_author: m.nexus_author,
          nexus_version: m.nexus_version,
          nexus_picture_url: m.nexus_picture_url,
          nexus_summary: m.nexus_summary,
          curseforge_project_id: m.curseforge_project_id || null,
          curseforge_slug: m.curseforge_slug || "",
          curseforge_url: m.curseforge_url || "",
          curseforge_name: m.curseforge_name || "",
          curseforge_author: m.curseforge_author || "",
          curseforge_version: m.curseforge_version || "",
          curseforge_picture_url: m.curseforge_picture_url || "",
          curseforge_summary: m.curseforge_summary || "",
        }));
        const saved = await api.savePreset({
          id: saveDraft.id || "",
          name: saveDraft.name,
          author: saveDraft.author,
          version: saveDraft.version,
          tags: saveDraft.tags,
          description: saveDraft.description,
          buildJson: saveDraft.buildJson,
          imageDataUrl: saveDraft.imageDataUrl,
          requiredMods: cleanMods,
        });
        statusNotice = `Saved preset "${saved.name}" to your Home Library.`;
        closeSaveModal();
        await loadPresetsList();
        bridge.showNotice?.(`Saved preset "${saved.name}"!`);
      } catch (err) {
        saveDraft.saving = false;
        saveDraft.error = err?.message || String(err);
        renderSaveModal();
      }
    });
  }

  function openHome() {
    isOpen = true;
    homeView.hidden = false;
    document.documentElement.classList.add("is-home-open");
    loadPresetsList();
    onStateChange?.();
  }

  function closeHome() {
    if (!isOpen) return;
    isOpen = false;
    homeView.hidden = true;
    document.documentElement.classList.remove("is-home-open");
    bridge?.markRenderActive?.(800);
    onStateChange?.();
  }

  async function notifyExternalChange(noticeText = "") {
    statusError = "";
    if (noticeText) statusNotice = String(noticeText);
    await loadPresetsList();
  }

  return {
    openHome,
    closeHome,
    isOpen: () => isOpen,
    refresh: loadPresetsList,
    notifyExternalChange,
    openSavePresetModal,
    openStartProjectModal,
    saveActiveProject: saveActiveWorkspaceToProjects,
    getPresets: () => presets,
    getProjects: () => projects,
  };
}
