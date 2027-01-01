/**
 * Desktop Offline & Mod Kit Manager UI for RSDW Base Builder.
 * Unifies the top navigation bar, Game/RuneSchema/Paks scanner, diff importer,
 * piece metadata & snap editor, offline cache sync, and GitHub auto-updater.
 */

import { initBuilderConsole } from "./basebuilder-console.js";
import { initHomeHub } from "./basebuilder-home.js";
import { initWorldSaveUi } from "./basebuilder-world-save-ui.js";
import { initArchitectTools } from "./basebuilder-architect.js";
import { initPropBuilder } from "./basebuilder-prop-builder.js";
import { initCoopUi } from "./basebuilder-coop.js";

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const TAB_META = {
  kits: {
    eyebrow: "Mods Studio",
    title: "Mod Kits",
    subtitle: "Enable, update, or export extracted building kits.",
  },
  nexusBuildings: {
    eyebrow: "Mods Studio",
    title: "Nexus Building Mods",
    subtitle: "Browse Dragonwilds building mods on Nexus.",
  },
  submitBuild: {
    eyebrow: "Share",
    title: "Submit to RSDWBuilds",
    subtitle: "Package your build with cover art and mod list.",
  },
  profile: {
    eyebrow: "Settings",
    title: "Profile & Discord",
    subtitle: "Creator attribution and Discord Rich Presence.",
  },
  game: {
    eyebrow: "Mods Studio",
    title: "Game & Paks",
    subtitle: "Scan Dragonwilds installs, RuneSchema, and mod folders.",
  },
  import: {
    eyebrow: "Mods Studio",
    title: "Import Mod Source",
    subtitle: "Import .pak/.utoc, .zip kits, 3D folders, or JSON dumps.",
  },
  importHub: {
    eyebrow: "Import",
    title: "Import",
    subtitle: "Pull from the live game, a file, or a mod kit.",
  },
  offline: {
    eyebrow: "Settings",
    title: "Settings",
    subtitle: "Directories, performance, appearance, and updates.",
  },
  live: {
    eyebrow: "Live Game",
    title: "Live Game & Companion",
    subtitle: "Push builds, capture bases, purge areas, edit .sav files, and manage the Companion mod.",
  },
  coop: {
    eyebrow: "Multiplayer Studio",
    title: "Project Rooms & Co-Op",
    subtitle: "Browse all hosted Project Rooms on your LAN, host your active project, or look up any broadcasted room by code or IP.",
  },
  about: {
    eyebrow: "About",
    title: "About RSDW Base Builder",
    subtitle: "Community-built offline & modded desktop studio.",
  },
  export: {
    eyebrow: "Share & Export",
    title: "Export Build / 3D",
    subtitle: "Export game JSON, combined 3D assets, or RuneSchema pieces.",
  },
};

export async function initDesktopUi(bridge) {
  const rawApi = window.rsdwDesktop;
  if (!rawApi?.isDesktop || !bridge) return;

  // Theme-matched in-app confirmation modal (replaces Electron's native OS white dialog box)
  let confirmDialogEl = null;
  let activeConfirmResolve = null;

  function ensureConfirmDialogEl() {
    if (confirmDialogEl && document.body.contains(confirmDialogEl)) return confirmDialogEl;
    confirmDialogEl = document.createElement("div");
    confirmDialogEl.id = "rsdw-confirm-dialog";
    confirmDialogEl.className = "rsdw-modal-backdrop rsdw-modal-backdrop--full rsdw-confirm-backdrop";
    confirmDialogEl.hidden = true;
    confirmDialogEl.innerHTML = `
      <section class="rsdw-modal rsdw-modal--confirm" role="alertdialog" aria-modal="true" aria-labelledby="rsdw-confirm-title" aria-describedby="rsdw-confirm-message">
        <header class="rsdw-modal__header">
          <div>
            <p id="rsdw-confirm-eyebrow" class="rsdw-modal__eyebrow">Confirmation</p>
            <h2 id="rsdw-confirm-title" class="rsdw-modal__title">Confirm</h2>
          </div>
          <button id="rsdw-confirm-close" class="rsdw-modal__close" type="button" aria-label="Cancel">&times;</button>
        </header>
        <div class="rsdw-modal__body rsdw-confirm-body">
          <p id="rsdw-confirm-message" class="rsdw-confirm-message"></p>
          <div class="rsdw-btn-row rsdw-confirm-actions">
            <button id="rsdw-confirm-cancel" type="button" class="rsdw-btn">Cancel</button>
            <button id="rsdw-confirm-ok" type="button" class="rsdw-btn rsdw-btn--primary">Confirm</button>
          </div>
        </div>
      </section>
    `;
    document.body.appendChild(confirmDialogEl);

    const finish = (accepted) => {
      if (!confirmDialogEl || confirmDialogEl.hidden) return;
      confirmDialogEl.hidden = true;
      const res = activeConfirmResolve;
      activeConfirmResolve = null;
      res?.(Boolean(accepted));
    };

    let backdropDown = false;
    confirmDialogEl.addEventListener("pointerdown", (e) => {
      backdropDown = e.target === confirmDialogEl;
    });
    confirmDialogEl.addEventListener("click", (e) => {
      if (backdropDown && e.target === confirmDialogEl) finish(false);
      backdropDown = false;
    });
    confirmDialogEl.querySelector("#rsdw-confirm-close")?.addEventListener("click", () => finish(false));
    confirmDialogEl.querySelector("#rsdw-confirm-cancel")?.addEventListener("click", () => finish(false));
    confirmDialogEl.querySelector("#rsdw-confirm-ok")?.addEventListener("click", () => finish(true));
    confirmDialogEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === "Enter" && document.activeElement?.id !== "rsdw-confirm-cancel" && document.activeElement?.id !== "rsdw-confirm-close") {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    });
    return confirmDialogEl;
  }

  function showThemedConfirmDialog({
    eyebrow = "Confirmation",
    title = "Confirm",
    message = "Are you sure?",
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    danger = null,
  } = {}) {
    if (activeConfirmResolve) {
      try { activeConfirmResolve(false); } catch {}
      activeConfirmResolve = null;
    }
    const el = ensureConfirmDialogEl();
    const isDanger =
      danger !== null
        ? Boolean(danger)
        : /\b(delete|remove|clear|purge|replace|destroy|wipe|reset)\b/i.test(`${title} ${confirmLabel}`);
    const eyebrowEl = el.querySelector("#rsdw-confirm-eyebrow");
    const titleEl = el.querySelector("#rsdw-confirm-title");
    const msgEl = el.querySelector("#rsdw-confirm-message");
    const cancelBtn = el.querySelector("#rsdw-confirm-cancel");
    const okBtn = el.querySelector("#rsdw-confirm-ok");
    if (eyebrowEl) eyebrowEl.textContent = String(eyebrow || (isDanger ? "Confirm Action" : "Confirmation"));
    if (titleEl) titleEl.textContent = String(title || "Confirm");
    if (msgEl) msgEl.textContent = String(message || "Are you sure?");
    if (cancelBtn) cancelBtn.textContent = String(cancelLabel || "Cancel");
    if (okBtn) {
      okBtn.textContent = String(confirmLabel || "Confirm");
      okBtn.classList.toggle("rsdw-btn--danger", isDanger);
      okBtn.classList.toggle("rsdw-btn--primary", !isDanger);
    }
    el.hidden = false;
    requestAnimationFrame(() => {
      (isDanger ? cancelBtn : okBtn)?.focus();
    });
    return new Promise((resolve) => {
      activeConfirmResolve = resolve;
    });
  }

  window.__RSDW_CONFIRM_DIALOG__ = showThemedConfirmDialog;
  const api = Object.assign({}, rawApi, { confirmDialog: showThemedConfirmDialog });

  document.documentElement.classList.add("is-desktop");

  // Permanently strip legacy web-only header menus/links from DOM so they can never appear in desktop mode
  document.querySelectorAll(".rsdw-header > .mode-nav, .rsdw-actions > .rsdw-menu, .rsdw-actions > a.rsdw-iconbtn").forEach((el) => el.remove());

  const THEME_STORAGE_KEY = "rsdw_desktop_theme_v1";
  const THEME_FAMILY_STORAGE_KEY = "rsdw_desktop_theme_family_v1";
  const VALID_THEME_FAMILIES = ["standard", "architect"];
  const FAMILY_LABELS = { standard: "Standard", architect: "Architect Paper" };
  const VALID_THEMES = ["glass", "dark", "light"];
  const THEME_LABELS = { glass: "Glass", dark: "Dark", light: "Light" };
  let activeThemeFamily = "standard";
  let activeTheme = "glass";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (VALID_THEMES.includes(stored)) activeTheme = stored;
    const storedFamily = localStorage.getItem(THEME_FAMILY_STORAGE_KEY);
    if (VALID_THEME_FAMILIES.includes(storedFamily)) activeThemeFamily = storedFamily;
  } catch {}
  document.documentElement.dataset.theme = activeTheme;
  document.documentElement.dataset.themeFamily = activeThemeFamily;

  let appInfo = await api.getInfo();
  if (VALID_THEMES.includes(appInfo?.config?.theme)) {
    activeTheme = appInfo.config.theme;
    document.documentElement.dataset.theme = activeTheme;
    try { localStorage.setItem(THEME_STORAGE_KEY, activeTheme); } catch {}
  }
  if (VALID_THEME_FAMILIES.includes(appInfo?.config?.themeFamily)) {
    activeThemeFamily = appInfo.config.themeFamily;
    document.documentElement.dataset.themeFamily = activeThemeFamily;
    try { localStorage.setItem(THEME_FAMILY_STORAGE_KEY, activeThemeFamily); } catch {}
  }
  bridge.setViewportTheme?.(activeTheme, activeThemeFamily);
  let installedKits = await api.listKits();
  let supportPacks = (await api.listSupportPacks?.().catch(() => [])) || [];
  let supportPackBusyId = "";
  let supportPackNotice = "";
  let supportPackMeasurementsView = null;
  let detectedInstalls = [];
  let selectedInstallIndex = 0;
  let activeTab = "kits";
  let liveSubTab = "push"; // push | purge | saves | bridge
  let exportSubTab = "game"; // game | 3d | runeschema
  let aboutViewMode = "split"; // split | fork | main
  let settingsSubTab = "setup"; // setup | performance | appearance | updates
  let nexusBuildingsState = {
    loading: false,
    sort: "endorsements",
    search: "",
    items: [],
    totalCount: 0,
    categoryUrl: "https://www.nexusmods.com/games/runescapedragonwilds/mods?categoryName=Buildings",
    fromCache: false,
    offline: false,
    error: "",
    loaded: false,
  };
  let discordRpcState = {
    enabled: appInfo?.config?.discordRichPresence !== false,
    connected: false,
    appId: "1059338982065983578",
    user: null,
    activity: { details: "", state: "" },
    lastError: "",
  };
  let submitDraft = {
    dataset: "prefabs",
    name: "",
    authors: "",
    description: "",
    youtube: "",
    nexusmods: "",
    coverDataUrl: "",
    extraImages: [],
    busy: false,
    error: "",
    result: null,
  };
  let kitsViewMode = (() => {
    try { return localStorage.getItem("rsdw_kits_view_mode") || "placard"; } catch { return "placard"; }
  })();
  let kitsSearch = "";
  let scannerFilter = "all"; // all | kits | runeschema | ue4ss | paks | builder | base
  let scannerSearch = "";
  let scannerAuthorFilter = "";
  let scannerStatusFilter = "all"; // all | unimported | imported
  let scannerSort = "name"; // name | author | size | status
  let scannerSkipUnchanged = true;
  let scannerSetupExpanded = false;
  const scannerSelectedKeys = new Set();
  let scannerLastCheckedIdx = -1;
  let scannerDiffPreview = null;
  let pendingImport = {
    inputPath: "",
    kitId: "",
    kitName: "",
    version: "1.0.0",
    diff: null,
    busy: false,
    progressText: "",
    error: "",
    success: "",
  };
  let vanillaSync = {
    running: false,
    phase: "",
    completed: 0,
    total: 0,
    failed: 0,
    message: "",
  };
  let updateState = appInfo.updateState || {
    status: "idle",
    currentVersion: appInfo.appVersion,
    availableVersion: "",
    percent: 0,
    error: "",
  };
  let companionUpdateState = {
    status: "idle", // idle | checking | available | up-to-date | installing | installed | error | offline
    installedVersion: "",
    bundledVersion: "",
    latestVersion: "",
    updateAvailable: false,
    downloadUrl: "",
    releaseUrl: "",
    message: "",
    error: "",
    raw: null,
  };
  let liveState = null;
  let bridgeInstalls = null;
  let architectTools = null;
  let propBuilder = null;
  let bridgeHealth = null;
  let liveMountCheck = null;
  let changelogState = { loading: false, data: null, error: "" };
  let export3dOpts = {
    scopeMode: "all", // "all" | "parts" | "selected"
    selectedPartIds: new Set(),
    format: "glb",
    combineMode: "merged",
    centerOrigin: true,
    scaleMode: "meters",
    includeBlenderScript: true,
    busy: false,
    resultMsg: "",
    resultPath: "",
    errorMsg: "",
  };
  let ue5EnvInfo = null;
  let runeSchemaExpOpts = {
    open: false,
    modId: "CustomBaseKit",
    modName: "Custom Base Building Kit",
    author: "Local Builder",
    version: "1.0.0",
    collectionName: "Custom Builds",
    pageIndex: 4,
    splitByCollection: false,
    unlockByDefault: true,
    stabilityProfile: "Prop",
    placementProfile: "FloorPropProfile",
    zeroStabilityLoss: false,
    iconDataUrl: "",
    busy: false,
    cookLog: "",
    resultMsg: "",
    resultPath: "",
    errorMsg: "",
  };
  let liveUiOpts = {
    mode: "in_front_of_player",
    ghost: false,
    allowPartial: true,
    forwardCm: 400,
    yawOffset: 0,
    captureRadiusCm: 5000,
    busyMsg: "",
    errorMsg: "",
  };
  let livePollTimer = 0;

  // 1. Clean & unify the top navigation bar
  const brandTitle = document.querySelector(".rsdw-brand__title");
  if (brandTitle && !brandTitle.querySelector(".rsdw-brand__tag")) {
    const tag = document.createElement("span");
    tag.className = "rsdw-brand__tag";
    tag.textContent = "Offline";
    brandTitle.appendChild(tag);
  }
  const brandLink = document.querySelector(".rsdw-brand");
  if (brandLink) {
    brandLink.addEventListener("click", (e) => {
      e.preventDefault();
      closeManager();
      homeHub?.openHome();
    });
  }

  const consoleCtrl = initBuilderConsole(bridge);
  const coopCtrl = initCoopUi({
    api,
    bridge,
    getProfile: () => appInfo?.config?.profile || {},
    getOnlineEnabled: () => !appInfo?.config?.offlineMode,
    onSetOnlineEnabled: async (enabled) => {
      await api.saveConfig({ onlineEnabled: Boolean(enabled), offlineMode: !enabled });
      await refreshState({ force: true });
    },
    onStatusChange: (st) => {
      const dot = document.getElementById("desktop-coop-dot");
      const lanCount = Number(st?.lanTotal || 0);
      if (dot) {
        dot.classList.toggle("is-online", Boolean(st?.connected));
        dot.classList.toggle("is-warn", !st?.connected && lanCount > 0);
      }
      if (coopPillBtn && coopPillText) {
        const active = Boolean(st?.connected) || lanCount > 0;
        coopPillBtn.hidden = !active;
        coopPillBtn.classList.toggle("is-ok", Boolean(st?.connected));
        coopPillBtn.classList.toggle("is-warn", !st?.connected && lanCount > 0);
        coopPillBtn.classList.toggle("is-muted", !active);
        coopPillText.textContent = st?.connected
          ? `Co-Op · ${st.playerCount || 1}`
          : lanCount > 0
            ? `Co-Op · ${lanCount} LAN`
            : "Co-Op";
      }
    },
    onOpenBuilder: () => {
      closeManager();
      homeHub?.closeHome?.();
      propBuilder?.close?.();
      activateWorkspaceView("builder");
    },
  });

  // Slim 44px Titlebar breadcrumb & rail toggle
  const headerEl = document.querySelector(".rsdw-header");
  const railCollapsedKey = "rsdw_desktop_rail_collapsed_v1";
  let railCollapsed = false;
  try {
    railCollapsed = localStorage.getItem(railCollapsedKey) === "1";
  } catch {}
  document.documentElement.classList.toggle("is-rail-collapsed", railCollapsed);

  const navBreadcrumb = document.createElement("span");
  navBreadcrumb.id = "desktop-header-breadcrumb";
  navBreadcrumb.className = "desktop-header-breadcrumb";
  navBreadcrumb.textContent = "Home";
  if (brandLink && brandLink.parentNode) {
    const railToggleHeaderBtn = document.createElement("button");
    railToggleHeaderBtn.id = "desktop-rail-toggle-top";
    railToggleHeaderBtn.type = "button";
    railToggleHeaderBtn.className = "desktop-rail-burger";
    railToggleHeaderBtn.title = "Collapse or expand navigation sidebar";
    railToggleHeaderBtn.setAttribute("aria-label", "Toggle navigation sidebar");
    railToggleHeaderBtn.innerHTML = `<svg viewBox="0 0 18 18" aria-hidden="true"><line x1="2.5" y1="4.5" x2="15.5" y2="4.5"/><line x1="2.5" y1="9" x2="15.5" y2="9"/><line x1="2.5" y1="13.5" x2="15.5" y2="13.5"/></svg>`;
    brandLink.parentNode.insertBefore(railToggleHeaderBtn, brandLink);
    brandLink.insertAdjacentElement("afterend", navBreadcrumb);
  }

  // Streamlined Collapsible Left Navigation Rail (6 clean primary workspaces + Settings)
  const desktopNav = document.createElement("aside");
  desktopNav.id = "desktop-left-rail";
  desktopNav.className = "desktop-left-rail";
  desktopNav.setAttribute("aria-label", "Workspace navigation");
  desktopNav.innerHTML = `
    <nav class="desktop-rail__group">
      <div class="desktop-rail__section">Workspace</div>
      <button id="desktop-nav-home" type="button" class="desktop-rail__btn is-active" data-nav="home" title="Projects, Presets &amp; Community Builds (Alt+1)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V20a1.5 1.5 0 0 1-1.5 1.5H15v-6h-6v6H4.5A1.5 1.5 0 0 1 3 20z"/></svg>
        <span class="desktop-rail__label">Projects</span>
      </button>
      <button id="desktop-nav-builder" type="button" class="desktop-rail__btn" data-nav="builder" title="3D Kit Builder (Alt+2)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 3.5 7v10L12 21.5l8.5-4.5V7L12 2.5z"/><path d="M12 12 3.5 7M12 12l8.5-5M12 12v9.5"/></svg>
        <span class="desktop-rail__label">Builder</span>
      </button>
      <button id="desktop-nav-world" type="button" class="desktop-rail__btn" data-nav="world" title="3D World View &amp; World Save Editor (Alt+3)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18"/></svg>
        <span class="desktop-rail__label">World</span>
      </button>
      <div class="desktop-rail__divider"></div>
      <div class="desktop-rail__section">Connect</div>
      <button id="desktop-mod-kits-btn" type="button" class="desktop-rail__btn" data-nav="kits" title="Mods Studio — Installed Kits, Game &amp; Paks, Import (Alt+4)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.8"/><rect x="13" y="3" width="8" height="8" rx="1.8"/><rect x="3" y="13" width="8" height="8" rx="1.8"/><path d="M17 13v8M13 17h8"/></svg>
        <span class="desktop-rail__label">Mods</span>
        <span id="desktop-mod-kits-count" class="desktop-badge">0</span>
      </button>
      <button id="desktop-nav-coop" type="button" class="desktop-rail__btn" data-nav="coop" title="LAN &amp; Public-IP Co-Op Project Rooms (Alt+5)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9.5" r="2.5"/><path d="M16.5 14.5a5 5 0 0 1 5 5"/></svg>
        <span class="desktop-rail__label">Co-Op</span>
        <span id="desktop-coop-dot" class="desktop-status-dot"></span>
      </button>
      <button id="desktop-nav-live" type="button" class="desktop-rail__btn" data-nav="live" title="Live Game Bridge — Push, Capture, Purge &amp; Companion (Alt+6)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 10-12h-7l0-8z"/></svg>
        <span class="desktop-rail__label">Live Game</span>
        <span id="desktop-live-dot" class="desktop-status-dot desktop-status-dot--live"></span>
      </button>
    </nav>
    <div class="desktop-rail__spacer"></div>
    <nav class="desktop-rail__group desktop-rail__group--bottom">
      <button id="desktop-offline-btn" type="button" class="desktop-rail__btn" data-nav="offline" title="Settings, Profiles, Themes, Updates &amp; About (Ctrl+,)">
        <svg class="desktop-rail__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span id="desktop-offline-label" class="desktop-rail__label">Settings</span>
        <span id="desktop-offline-dot" class="desktop-status-dot"></span>
      </button>
      <button id="desktop-rail-collapse" type="button" class="desktop-rail__btn desktop-rail__btn--collapse" title="Collapse or expand navigation">
        <svg class="desktop-rail__icon desktop-rail__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>
        <span class="desktop-rail__label">Minimize Rail</span>
      </button>
    </nav>
  `;
  document.body.appendChild(desktopNav);

  function toggleLeftRail() {
    railCollapsed = !railCollapsed;
    document.documentElement.classList.toggle("is-rail-collapsed", railCollapsed);
    try {
      localStorage.setItem(railCollapsedKey, railCollapsed ? "1" : "0");
    } catch {}
    // Resize Three.js canvas cleanly after rail transition
    setTimeout(() => window.dispatchEvent(new Event("resize")), 180);
  }
  document.getElementById("desktop-rail-toggle-top")?.addEventListener("click", toggleLeftRail);
  desktopNav.querySelector("#desktop-rail-collapse")?.addEventListener("click", toggleLeftRail);

  // Double-click empty drag bar area to maximize/restore window
  headerEl?.addEventListener("dblclick", (e) => {
    if (e.target === headerEl) {
      api.windowControls?.toggleMaximize();
    }
  });

  // Keep titlebar ultra-clean: Theme Cycle Pill + Bridge Health Pill + Update Pill (when available) + Frameless Window Controls
  const actionsBar = document.querySelector(".rsdw-actions");
  let updateBtn = null;
  let updateLabel = null;
  let healthPillBtn = null;
  let healthPillDot = null;
  let healthPillText = null;
  let coopPillBtn = null;
  let coopPillText = null;
  let themeMenuEl = null;
  let themePillBtn = null;
  let themePillText = null;
  let profileMenuEl = null;
  let profilePillBtn = null;
  let profilePillLabel = null;
  let profilePopoverBody = null;
  let profileImpactReport = null;
  let profileNotice = "";
  let profileError = "";
  let cmdPaletteBtn = null;

  function themeIconSvg(sub) {
    if (sub === "light") {
      return `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;
    }
    if (sub === "dark") {
      return `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.8 6.8 0 0 0 11 11z"/></svg>`;
    }
    return `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 4.6L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>`;
  }

  function syncThemeMenuUi(sub, fam) {
    if (themePillText) {
      const subLbl = THEME_LABELS[sub] || "Glass";
      themePillText.textContent = fam === "architect" ? `Paper · ${subLbl}` : subLbl;
    }
    const icoWrap = themePillBtn?.querySelector(".desktop-theme-pill__ico");
    if (icoWrap) icoWrap.innerHTML = themeIconSvg(sub);
    if (themeMenuEl) {
      for (const b of themeMenuEl.querySelectorAll("[data-quick-theme]")) {
        b.classList.toggle("is-active", b.dataset.quickTheme === sub);
      }
      const paperChk = themeMenuEl.querySelector("#desktop-quick-paper-toggle");
      if (paperChk) paperChk.checked = fam === "architect";
      themePillBtn?.classList.toggle("is-paper", fam === "architect");
    }
  }

  function applyTheme(nextTheme, { family = null, persist = true } = {}) {
    if (nextTheme === "architect") {
      family = "architect";
      nextTheme = activeTheme;
    } else if (nextTheme === "standard") {
      family = "standard";
      nextTheme = activeTheme;
    }
    const resolvedSub = VALID_THEMES.includes(nextTheme) ? nextTheme : activeTheme;
    const resolvedFam = family && VALID_THEME_FAMILIES.includes(family) ? family : activeThemeFamily;
    activeTheme = resolvedSub;
    activeThemeFamily = resolvedFam;
    document.documentElement.dataset.theme = resolvedSub;
    document.documentElement.dataset.themeFamily = resolvedFam;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, resolvedSub);
      localStorage.setItem(THEME_FAMILY_STORAGE_KEY, resolvedFam);
    } catch {}
    syncThemeMenuUi(resolvedSub, resolvedFam);
    bridge.setViewportTheme?.(resolvedSub, resolvedFam);
    architectTools?.syncPaperToggle?.(resolvedFam === "architect");
    propBuilder?.syncTheme?.();
    if (persist) {
      api.saveConfig?.({ theme: resolvedSub, themeFamily: resolvedFam }).catch(() => {});
    }
    if (!managerBackdrop.hidden && activeTab === "offline") {
      renderOfflineTab();
    }
  }

  if (actionsBar) {
    healthPillBtn = document.createElement("button");
    healthPillBtn.id = "desktop-health-pill";
    healthPillBtn.type = "button";
    healthPillBtn.className = "desktop-health-pill is-muted";
    healthPillBtn.title = "Live Game & UE4SS Bridge Health — Click for push, purge & diagnostics";
    healthPillBtn.innerHTML = `<span class="desktop-health-pill__dot"></span><span class="desktop-health-pill__label">Bridge</span>`;
    healthPillDot = healthPillBtn.querySelector(".desktop-health-pill__dot");
    healthPillText = healthPillBtn.querySelector(".desktop-health-pill__label");
    healthPillBtn.addEventListener("click", () => openManager("live"));
    actionsBar.prepend(healthPillBtn);

    coopPillBtn = document.createElement("button");
    coopPillBtn.id = "desktop-coop-pill";
    coopPillBtn.type = "button";
    coopPillBtn.className = "desktop-health-pill is-muted";
    coopPillBtn.hidden = true;
    coopPillBtn.title = "LAN & Public-IP Co-Op Collaborative Building";
    coopPillBtn.innerHTML = `<span class="desktop-health-pill__dot"></span><span class="desktop-health-pill__label">Co-Op</span>`;
    coopPillText = coopPillBtn.querySelector(".desktop-health-pill__label");
    coopPillBtn.addEventListener("click", () => openManager("coop"));
    actionsBar.prepend(coopPillBtn);

    // Unified compact Theme Popover with smooth theme icon
    themeMenuEl = document.createElement("details");
    themeMenuEl.id = "desktop-theme-menu";
    themeMenuEl.className = "desktop-theme-menu";
    themeMenuEl.innerHTML = `
      <summary id="desktop-theme-pill" class="desktop-theme-pill" title="Switch Theme Surface or Architect Paper Mode">
        <span class="desktop-theme-pill__ico">${themeIconSvg(activeTheme)}</span>
        <span id="desktop-theme-pill-label">${activeThemeFamily === "architect" ? `Paper · ${THEME_LABELS[activeTheme] || "Glass"}` : THEME_LABELS[activeTheme] || "Glass"}</span>
        <svg class="rsdw-ico rsdw-ico--sm desktop-theme-pill__caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </summary>
      <div class="desktop-theme-popover" role="menu">
        <div class="desktop-menu-section">Surface</div>
        <div class="desktop-theme-popover__row">
          <button type="button" data-quick-theme="glass" class="${activeTheme === "glass" ? "is-active" : ""}">Glass</button>
          <button type="button" data-quick-theme="dark" class="${activeTheme === "dark" ? "is-active" : ""}">Dark</button>
          <button type="button" data-quick-theme="light" class="${activeTheme === "light" ? "is-active" : ""}">Light</button>
        </div>
        <label class="desktop-theme-popover__toggle">
          <input id="desktop-quick-paper-toggle" type="checkbox" ${activeThemeFamily === "architect" ? "checked" : ""} />
          <span>Architect Paper Mode</span>
        </label>
        <div class="desktop-menu-divider"></div>
        <button type="button" id="desktop-quick-theme-settings" class="desktop-theme-popover__link">Appearance Settings…</button>
      </div>
    `;
    themePillBtn = themeMenuEl.querySelector("#desktop-theme-pill");
    themePillText = themeMenuEl.querySelector("#desktop-theme-pill-label");
    for (const btn of themeMenuEl.querySelectorAll("[data-quick-theme]")) {
      btn.addEventListener("click", () => {
        const next = btn.dataset.quickTheme;
        applyTheme(next);
        bridge.showNotice?.(`Theme: ${FAMILY_LABELS[activeThemeFamily]} · ${THEME_LABELS[next]}`);
      });
    }
    themeMenuEl.querySelector("#desktop-quick-paper-toggle")?.addEventListener("change", (e) => {
      const nextFam = e.target.checked ? "architect" : "standard";
      applyTheme(activeTheme, { family: nextFam });
      bridge.showNotice?.(`Theme: ${FAMILY_LABELS[nextFam]} · ${THEME_LABELS[activeTheme]}`);
    });
    themeMenuEl.querySelector("#desktop-quick-theme-settings")?.addEventListener("click", () => {
      themeMenuEl.open = false;
      settingsSubTab = "appearance";
      openManager("offline");
    });
    actionsBar.prepend(themeMenuEl);

    // Compact Workspace Profile / Testing Sandbox Switcher Pill
    profileMenuEl = document.createElement("details");
    profileMenuEl.id = "desktop-profile-menu";
    profileMenuEl.className = "desktop-theme-menu desktop-profile-menu";
    profileMenuEl.innerHTML = `
      <summary id="desktop-profile-pill" class="desktop-theme-pill desktop-profile-pill" title="Switch Workspace Profile or Kit Testing Sandbox (keeps test kits & projects separate from Main)">
        <span class="desktop-profile-pill__dot"></span>
        <span id="desktop-profile-pill-label">Main</span>
        <svg class="rsdw-ico rsdw-ico--sm desktop-theme-pill__caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </summary>
      <div id="desktop-profile-popover" class="desktop-theme-popover desktop-profile-popover" role="menu"></div>
    `;
    profilePillBtn = profileMenuEl.querySelector("#desktop-profile-pill");
    profilePillLabel = profileMenuEl.querySelector("#desktop-profile-pill-label");
    profilePopoverBody = profileMenuEl.querySelector("#desktop-profile-popover");
    actionsBar.prepend(profileMenuEl);

    // Compact Ctrl+K Quick-Jump Command Palette trigger
    cmdPaletteBtn = document.createElement("button");
    cmdPaletteBtn.id = "desktop-cmd-palette-btn";
    cmdPaletteBtn.type = "button";
    cmdPaletteBtn.className = "desktop-cmd-btn";
    cmdPaletteBtn.title = "Quick Jump & Command Palette (Ctrl+K)";
    cmdPaletteBtn.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6"/><line x1="10.4" y1="10.4" x2="14" y2="14"/></svg><span>Jump</span><kbd>Ctrl+K</kbd>`;
    cmdPaletteBtn.addEventListener("click", () => openCommandPalette());
    actionsBar.prepend(cmdPaletteBtn);

    updateBtn = document.createElement("button");
    updateBtn.id = "desktop-update-btn";
    updateBtn.type = "button";
    updateBtn.className = "desktop-update-pill";
    updateBtn.hidden = true;
    updateBtn.innerHTML = `<span id="desktop-update-label">Update Available</span><span id="desktop-update-dismiss" class="desktop-update-dismiss" role="button" tabindex="0" title="Dismiss update notification for this session" aria-label="Dismiss update notification">&times;</span>`;
    updateLabel = updateBtn.querySelector("#desktop-update-label");
    actionsBar.prepend(updateBtn);

    // Themed frameless window controls (Minimize / Maximize / Close)
    const winControls = document.createElement("div");
    winControls.className = "desktop-win-controls";
    winControls.setAttribute("aria-label", "Window controls");
    winControls.innerHTML = `
      <button id="desktop-win-min" type="button" class="desktop-win-btn" title="Minimize" aria-label="Minimize">
        <svg viewBox="0 0 12 12" aria-hidden="true"><line x1="2" y1="6" x2="10" y2="6"/></svg>
      </button>
      <button id="desktop-win-max" type="button" class="desktop-win-btn" title="Maximize" aria-label="Maximize">
        <svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/></svg>
      </button>
      <button id="desktop-win-close" type="button" class="desktop-win-btn desktop-win-btn--close" title="Close" aria-label="Close">
        <svg viewBox="0 0 12 12" aria-hidden="true"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>
      </button>
    `;
    actionsBar.appendChild(winControls);

    const maxBtn = winControls.querySelector("#desktop-win-max");
    const syncMaxIcon = (isMax) => {
      if (!maxBtn) return;
      maxBtn.title = isMax ? "Restore" : "Maximize";
      maxBtn.setAttribute("aria-label", isMax ? "Restore" : "Maximize");
      maxBtn.innerHTML = isMax
        ? `<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="3.4" y="1.8" width="6.8" height="6.8" rx="1"/><rect x="1.8" y="3.4" width="6.8" height="6.8" rx="1" fill="#141419"/></svg>`
        : `<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1"/></svg>`;
    };
    winControls.querySelector("#desktop-win-min")?.addEventListener("click", () => api.windowControls?.minimize());
    maxBtn?.addEventListener("click", async () => {
      const isMax = await api.windowControls?.toggleMaximize();
      syncMaxIcon(Boolean(isMax));
    });
    winControls.querySelector("#desktop-win-close")?.addEventListener("click", () => api.windowControls?.close());
    api.windowControls?.isMaximized?.().then(syncMaxIcon);
    api.windowControls?.onMaximizedChange?.(syncMaxIcon);
  }

  // Enable sidebar Modded Only bar
  const modFilterBar = document.getElementById("mod-filter-bar");
  const modOnlyCheckbox = document.getElementById("mod-only-checkbox");
  const sidebarOpenModBtn = document.getElementById("sidebar-open-mod-manager");
  if (modFilterBar) modFilterBar.hidden = false;
  modOnlyCheckbox?.addEventListener("change", () => {
    bridge.setModOnlyFilter(modOnlyCheckbox.checked);
  });
  sidebarOpenModBtn?.addEventListener("click", () => openManager("game"));

  // 2. Mount unified Mod Manager & Piece Editor modal shells
  const managerBackdrop = document.createElement("div");
  managerBackdrop.className = "rsdw-modal-backdrop";
  managerBackdrop.hidden = true;
  managerBackdrop.innerHTML = `
    <section class="rsdw-modal" role="dialog" aria-modal="true" aria-label="Mod Kits and Offline Manager">
      <header class="rsdw-modal__header">
        <div>
          <p id="rsdw-modal-eyebrow" class="rsdw-modal__eyebrow">AppData Mod Library</p>
          <h2 id="rsdw-modal-title" class="rsdw-modal__title">Installed Mod Kits</h2>
          <p id="rsdw-modal-subtitle" class="rsdw-modal__subtitle"></p>
        </div>
        <button id="rsdw-manager-close" class="rsdw-modal__close" type="button" aria-label="Return to Builder">&times;</button>
      </header>
      <div id="rsdw-manager-body" class="rsdw-modal__body"></div>
    </section>
  `;
  document.body.appendChild(managerBackdrop);

  const pieceBackdrop = document.createElement("div");
  pieceBackdrop.className = "rsdw-modal-backdrop rsdw-modal-backdrop--full";
  pieceBackdrop.hidden = true;
  pieceBackdrop.innerHTML = `
    <section class="rsdw-modal rsdw-modal--compact" role="dialog" aria-modal="true" aria-label="Edit Modded Piece">
      <header class="rsdw-modal__header">
        <div>
          <p class="rsdw-modal__eyebrow">Custom Piece Configuration</p>
          <h2 class="rsdw-modal__title">Edit Modded Piece</h2>
          <p id="rsdw-piece-subtitle" class="rsdw-modal__subtitle">Configure UE export class paths, category, thumbnail, and snapping.</p>
        </div>
        <button id="rsdw-piece-close" class="rsdw-modal__close" type="button" aria-label="Close">&times;</button>
      </header>
      <div id="rsdw-piece-body" class="rsdw-modal__body"></div>
    </section>
  `;
  document.body.appendChild(pieceBackdrop);

  const managerBody = document.getElementById("rsdw-manager-body");
  const modalEyebrow = document.getElementById("rsdw-modal-eyebrow");
  const modalTitle = document.getElementById("rsdw-modal-title");
  const modalSubtitle = document.getElementById("rsdw-modal-subtitle");
  const pieceBody = document.getElementById("rsdw-piece-body");
  const countBadge = document.getElementById("desktop-mod-kits-count");
  const liveDot = document.getElementById("desktop-live-dot");
  const offlineDot = document.getElementById("desktop-offline-dot");
  const offlineLabel = document.getElementById("desktop-offline-label");

  async function installBridgeEverywhere() {
    if (typeof api.installBridgeAll !== "function") {
      throw new Error("Bridge auto-installer IPC is unavailable.");
    }
    const res = await api.installBridgeAll();
    await pollLiveBridge({ force: true });
    bridge.showNotice?.(`Installed RSDWBuilderBridge v${res.version} into ${res.installedTo?.length || 1} UE4SS folder(s)`);
    return res;
  }

  // Mount Home Page & Preset Hub
  const homeHub = initHomeHub({
    api,
    bridge,
    onOpenBuilder: (opts = {}) => {
      const targetView = opts?.mode === "world" ? "world" : "builder";
      return activateWorkspaceView(targetView);
    },
    onOpenLiveBridge: () => {
      openManager("live");
    },
    onOpenTab: (tab) => {
      openManager(tab || "offline");
    },
    onInstallBridgeAll: installBridgeEverywhere,
    getInstalledKits: () => installedKits,
    getLiveState: () => liveState,
    getBridgeHealth: () => bridgeHealth,
    getProfile: () => appInfo?.config?.profile || {},
    onStateChange: () => syncNavHighlight(),
  });

  // Streamline Builder Toolbar with consistent left-to-right placement:
  //   Left:  Project ▾ | Import | Save Preset | More ▾
  //   Right: 26 placed · No anchor | Export Build | Push to Game (Primary CTA)
  const exportBtn = document.getElementById("export-json");
  if (exportBtn && exportBtn.parentNode && !document.getElementById("toolbar-send-to-game")) {
    const toolbarEl = document.querySelector(".workspace > .toolbar");
    const leftGroup = exportBtn.parentNode;
    const importBtn = document.getElementById("import-json");

    // Move "Project ▾" menu into the left group of the main toolbar for unified file/project actions
    const projectMenu = document.querySelector("#project-workspace > details.project-menu");
    if (projectMenu && importBtn) {
      leftGroup.insertBefore(projectMenu, importBtn);
    }

    // Close open toolbar/home/card/kits/titlebar dropdown menus cleanly on outside click
    document.addEventListener("click", (e) => {
      for (const det of document.querySelectorAll("details.project-menu[open], details.rsdw-home-more[open], details.rsdw-card-more[open], details.rsdw-kits-popover[open], details.desktop-theme-menu[open], details.desktop-profile-menu[open]")) {
        if (!det.contains(e.target)) det.open = false;
      }
    });

    // Upgrade Project ▾ menu items to unified single-dialog native Save / Export / Import flows
    let saveActionInFlight = false;

    async function saveBuilderProjectNative({ saveCopy = false } = {}) {
      if (saveActionInFlight) return;
      saveActionInFlight = true;
      try {
        const saved = await homeHub?.saveActiveProject?.({ asCopy: saveCopy });
        if (saved) {
          const st = document.getElementById("project-save-status");
          if (st) st.textContent = "Saved";
          bridge.showNotice?.(
            saveCopy
              ? `Saved copy "${saved.name}" (${(saved.piece_count || 0).toLocaleString()} pcs) to My Projects`
              : `Saved "${saved.name}" (${(saved.piece_count || 0).toLocaleString()} pcs) to My Projects`
          );
        }
      } catch (err) {
        bridge.showNotice?.(`Save failed: ${err?.message || err}`);
      } finally {
        saveActionInFlight = false;
      }
    }

    async function exportBuilderProjectFile({ format = "project" } = {}) {
      if (saveActionInFlight) return;
      saveActionInFlight = true;
      try {
        const meta = bridge.getActiveBuildMeta?.() || {};
        const cleanSlug = String(meta.buildName || "rsdw_project").replace(/[^a-zA-Z0-9_-]+/g, "_");
        const payload =
          format === "build"
            ? bridge.exportBuildJson?.({ build_name: meta.buildName || "rsdw_build" })
            : await bridge.captureProjectDocument?.();
        if (!payload) throw new Error("Nothing to export.");
        const fileName = format === "build" ? `${cleanSlug}.json` : `${cleanSlug}.rsdwproject.json`;
        const res = await api.saveExportFile(fileName, payload);
        if (res && !res.canceled) {
          bridge.showNotice?.(`Exported ${format === "build" ? "Build JSON" : "Project"}: ${res.filePath.split(/[\\/]/).pop()}`);
        }
      } catch (err) {
        bridge.showNotice?.(`Export failed: ${err?.message || err}`);
      } finally {
        saveActionInFlight = false;
      }
    }

    async function openBuilderProjectNative() {
      if (saveActionInFlight) return;
      saveActionInFlight = true;
      try {
        const res = await api.openProjectDialog?.();
        if (!res || res.canceled || !res.data) return;
        if (res.kind === "prop" || res.data?.schema === "RSDWBaseBuilder.PropProject.v1") {
          closeManager();
          homeHub?.closeHome();
          await propBuilder?.openPropProjectDocument(res.data, { filePath: res.filePath });
          return;
        }
        const fileBase = res.filePath.split(/[\\/]/).pop();
        if (res.data.schema === "rsdwtools.buildings.v1") {
          await bridge.importBuildJsonData(res.data, { filename: fileBase, append: false });
        } else {
          await bridge.openProjectDocument(res.data, { confirm: false });
        }
        const openedName =
          String(res.data?.name || res.data?.build?.build_name || fileBase.replace(/(\.rsdwproject|\.rsdwpreset)?\.(json|zip)$/i, "")).trim() ||
          "Imported Project";
        bridge.setBuildName?.(openedName);
        try {
          await homeHub?.saveActiveProject?.({ asCopy: true, overrideName: openedName });
        } catch {}
        bridge.focusCamera?.([]);
        await activateWorkspaceView("builder");
        bridge.showNotice?.(`Opened project: ${openedName}`);
      } catch (err) {
        bridge.showNotice?.(`Open failed: ${err?.message || err}`);
      } finally {
        saveActionInFlight = false;
      }
    }

    const closeProjMenu = () => {
      if (projectMenu) projectMenu.open = false;
    };
    document.getElementById("project-open")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        openBuilderProjectNative();
      },
      true
    );
    document.getElementById("project-save")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        saveBuilderProjectNative({ saveCopy: false });
      },
      true
    );
    document.getElementById("project-copy")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        saveBuilderProjectNative({ saveCopy: true });
      },
      true
    );
    document.getElementById("project-export-file")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        exportBuilderProjectFile({ format: "project" });
      },
      true
    );
    document.getElementById("project-export-build")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        exportBuilderProjectFile({ format: "build" });
      },
      true
    );
    document.getElementById("project-new")?.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeProjMenu();
        homeHub?.openStartProjectModal?.();
      },
      true
    );

    // Wire Ctrl+S global shortcut from main process to active studio (Prop Builder or Kit Builder)!
    api.onSaveProject?.(() => {
      if (propBuilder?.isOpen?.()) {
        propBuilder.savePropProject({ saveAs: false });
      } else {
        saveBuilderProjectNative({ saveCopy: false });
      }
    });

    const tbIco = {
      project: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
      import: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 19h16"/></svg>`,
      save: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-7H7v7M7 3v5h8"/></svg>`,
      export: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 19h16"/></svg>`,
      push: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 10-12h-7z"/></svg>`,
      more: `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18" cy="12" r="1.5" fill="currentColor"/></svg>`,
    };
    const projSummary = projectMenu?.querySelector("summary");
    if (projSummary) projSummary.innerHTML = `${tbIco.project}<span>Project</span>`;
    if (importBtn) importBtn.innerHTML = `${tbIco.import}<span>Import</span>`;
    exportBtn.innerHTML = `${tbIco.export}<span>Export</span>`;

    const savePresetBtn = document.createElement("button");
    savePresetBtn.id = "toolbar-save-preset";
    savePresetBtn.type = "button";
    savePresetBtn.innerHTML = `${tbIco.save}<span>Save Preset</span>`;
    savePresetBtn.title = "Save current build to the Home Preset Library with thumbnail, description, author & Nexus links";
    savePresetBtn.addEventListener("click", () => homeHub.openSavePresetModal({}));

    const sendBtn = document.createElement("button");
    sendBtn.id = "toolbar-send-to-game";
    sendBtn.type = "button";
    sendBtn.innerHTML = `${tbIco.push}<span>Push to Game</span>`;
    sendBtn.title = "Verify mounted mods and push current build directly into RuneScape: Dragonwilds via RSDWBuilderBridge";
    sendBtn.addEventListener("click", () => openManager("live"));

    leftGroup.appendChild(savePresetBtn);

    // Intercept toolbar Import button in capture phase to open our Guided Import Studio
    if (importBtn) {
      importBtn.addEventListener(
        "click",
        (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          openManager("importHub");
        },
        true
      );
    }

    // Intercept toolbar Export button in capture phase to open our unified Export Studio (Game JSON + Combined 3D / Blender)
    exportBtn.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        openManager("export");
      },
      true
    );

    // Tuck secondary buttons into clean, sectioned "More ▾" menu
    if (toolbarEl && !document.getElementById("toolbar-build-menu")) {
      const moreMenu = document.createElement("details");
      moreMenu.id = "toolbar-build-menu";
      moreMenu.className = "project-menu desktop-more-menu";
      moreMenu.innerHTML = `<summary>${tbIco.more}<span>More</span></summary><div class="project-menu-actions"></div>`;
      const menuBody = moreMenu.querySelector(".project-menu-actions");

      const addSectionHeader = (title) => {
        const hdr = document.createElement("div");
        hdr.className = "desktop-menu-section";
        hdr.textContent = title;
        menuBody.appendChild(hdr);
      };
      const addDivider = () => {
        const div = document.createElement("div");
        div.className = "desktop-menu-divider";
        menuBody.appendChild(div);
      };

      addSectionHeader("Canvas & Anchor");
      for (const id of ["import-reference", "set-anchor", "clear-anchor", "clear-build"]) {
        const el = document.getElementById(id);
        if (el) {
          menuBody.appendChild(el);
          el.addEventListener("click", () => {
            moreMenu.open = false;
          });
        }
      }
      addDivider();
      addSectionHeader("Studios & Tools");
      const extraMore = [
        { label: "Prop Builder (3D Meshes)", fn: () => { closeManager(); homeHub?.closeHome(); propBuilder?.open(); } },
        { label: "World Edit (.sav Implanter)", fn: () => activateWorkspaceView("world-edit") },
        { label: "Script Console / MCP", fn: () => { closeManager(); homeHub?.closeHome(); consoleCtrl?.toggle(); } },
        { divider: true },
        { header: "Share" },
        { label: "Submit Build to RSDWBuilds", fn: () => openManager("submitBuild") },
        { label: "Quick Jump Palette (Ctrl+K)", fn: () => openCommandPalette() },
      ];
      for (const item of extraMore) {
        if (item.divider) { addDivider(); continue; }
        if (item.header) { addSectionHeader(item.header); continue; }
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = item.label;
        b.addEventListener("click", () => {
          moreMenu.open = false;
          item.fn();
        });
        menuBody.appendChild(b);
      }
      leftGroup.appendChild(moreMenu);

      // Tidy World View toolbar: tuck the multi-control .sav overlay bar into a clean "World Saves ▾" popover
      const worldWs = document.getElementById("world-workspace");
      const wsGroup = worldWs?.querySelector(".ws-toolbar-group");
      if (worldWs && wsGroup && !document.getElementById("world-saves-menu")) {
        const savesMenu = document.createElement("details");
        savesMenu.id = "world-saves-menu";
        savesMenu.className = "project-menu world-saves-menu";
        savesMenu.innerHTML = `<summary>Saves (.sav)</summary><div class="project-menu-actions world-saves-menu__body"></div>`;
        const savesBody = savesMenu.querySelector(".world-saves-menu__body");
        wsGroup.parentNode.insertBefore(savesMenu, wsGroup);
        savesBody.appendChild(wsGroup);
      }

      // Right-aligned output & commit group (status + Export + Push to Game)
      const rightGroup = document.createElement("div");
      rightGroup.className = "toolbar-group toolbar-group--right";
      const metaEl = toolbarEl.querySelector(".toolbar-meta");
      if (metaEl) rightGroup.appendChild(metaEl);
      rightGroup.appendChild(exportBtn);
      rightGroup.appendChild(sendBtn);
      toolbarEl.appendChild(rightGroup);

      // Hide any now-empty secondary toolbar-group
      for (const grp of toolbarEl.querySelectorAll(".toolbar-group")) {
        if (!grp.querySelector("button, select, details, .toolbar-meta")) grp.hidden = true;
      }
    }

    // Add Orbit / Fly Camera Navigation segmented toggle + 3D Highlight selector into workspace bar
    const workspaceBar = document.getElementById("project-workspace");
    if (workspaceBar && !document.getElementById("desktop-camera-modes")) {
      const camGroup = document.createElement("div");
      camGroup.id = "desktop-camera-modes";
      camGroup.className = "workspace-modes desktop-camera-modes";
      camGroup.setAttribute("role", "group");
      camGroup.setAttribute("aria-label", "Camera Navigation Mode");
      camGroup.innerHTML = `
        <button type="button" id="desktop-cam-orbit" data-cam-mode="orbit" aria-pressed="true" title="Orbit Camera (V): MMB Orbit, RMB Pan, Wheel Zoom">Orbit</button>
        <button type="button" id="desktop-cam-fly" data-cam-mode="fly" aria-pressed="false" title="Fly Camera (V): Hold RMB to Look, WASD + Q/E to Fly, Shift Boost, Wheel Speed">Fly</button>
      `;
      const existingModes = workspaceBar.querySelector(".workspace-modes");
      if (existingModes && existingModes.nextSibling) {
        workspaceBar.insertBefore(camGroup, existingModes.nextSibling);
      } else {
        workspaceBar.prepend(camGroup);
      }
      const syncCameraModeUi = (detail) => {
        const state = detail || bridge.getCameraNavMode?.() || { mode: "orbit", speed: 12 };
        const isFly = state.mode === "fly";
        const orbitBtn = document.getElementById("desktop-cam-orbit");
        const flyBtn = document.getElementById("desktop-cam-fly");
        orbitBtn?.setAttribute("aria-pressed", String(!isFly));
        flyBtn?.setAttribute("aria-pressed", String(isFly));
        if (flyBtn) flyBtn.textContent = isFly ? `Fly (${Math.round(state.speed || 12)}m/s)` : "Fly";
        const flyHud = document.getElementById("desktop-fly-hud");
        if (flyHud) {
          flyHud.hidden = !isFly;
          const sp = flyHud.querySelector("#desktop-fly-speed");
          if (sp) sp.textContent = `${(state.speed || 12).toFixed(1)} m/s`;
        }
      };
      camGroup.querySelector("#desktop-cam-orbit")?.addEventListener("click", () => {
        bridge.setCameraNavMode?.("orbit");
      });
      camGroup.querySelector("#desktop-cam-fly")?.addEventListener("click", () => {
        bridge.setCameraNavMode?.("fly");
      });
      window.addEventListener("rsdw-camera-mode-changed", (ev) => syncCameraModeUi(ev.detail));
      syncCameraModeUi();
    }

    if (workspaceBar && !document.getElementById("desktop-highlight-wrap")) {
      const hlWrap = document.createElement("div");
      hlWrap.id = "desktop-highlight-wrap";
      hlWrap.className = "desktop-highlight-wrap";
      hlWrap.innerHTML = `
        <label class="desktop-highlight-label">
          <span>Highlight</span>
          <select id="desktop-highlight-select" aria-label="Highlight vanilla or modded pieces in 3D">
            <option value="none">Off</option>
            <option value="vanilla">Vanilla</option>
            <option value="modded">All Modded</option>
          </select>
        </label>
        <button id="desktop-highlight-select-btn" type="button" class="desktop-highlight-action" title="Select all pieces matching current highlight" hidden>Select</button>
      `;
      const saveStatus = document.getElementById("project-save-status");
      if (saveStatus && saveStatus.parentNode === workspaceBar) {
        workspaceBar.insertBefore(hlWrap, saveStatus);
      } else {
        workspaceBar.appendChild(hlWrap);
      }
    }
  }

  let lastHighlightOptSig = "";
  let highlightRefreshHandle = 0;

  function refreshHighlightOptionsNow() {
    highlightRefreshHandle = 0;
    const sel = document.getElementById("desktop-highlight-select");
    const selectBtn = document.getElementById("desktop-highlight-select-btn");
    if (!sel) return;
    const currentVal = bridge.getSourceHighlight?.() || sel.value || "none";
    const sceneSrc = bridge.getSceneSources?.() || { vanillaCount: 0, moddedCount: 0, kits: [] };
    const kitChoices = new Map();
    for (const k of installedKits || []) {
      if (k.enabled) kitChoices.set(String(k.kit_id).toLowerCase(), { kitId: k.kit_id, kitName: k.kit_name, count: 0 });
    }
    for (const sk of sceneSrc.kits || []) {
      const key = String(sk.kitId).toLowerCase();
      const prev = kitChoices.get(key) || { kitId: sk.kitId, kitName: sk.kitName, count: 0 };
      prev.count = sk.count;
      kitChoices.set(key, prev);
    }
    const entries = [...kitChoices.values()];
    const sig = `${sceneSrc.vanillaCount}|${sceneSrc.moddedCount}|${entries.map((k) => `${k.kitId}:${k.count}`).join(",")}|${currentVal}`;
    if (sig === lastHighlightOptSig) return;
    lastHighlightOptSig = sig;
    const opts = [
      `<option value="none">Off</option>`,
      `<option value="vanilla">Vanilla (${sceneSrc.vanillaCount})</option>`,
      `<option value="modded">All Modded (${sceneSrc.moddedCount})</option>`,
      ...entries.map(
        (k) => `<option value="kit:${escapeHtml(k.kitId)}">Mod: ${escapeHtml(k.kitName)} (${k.count})</option>`
      ),
    ];
    sel.innerHTML = opts.join("");
    const validVals = new Set(Array.from(sel.options).map((o) => o.value));
    sel.value = validVals.has(currentVal) ? currentVal : "none";
    sel.classList.toggle("is-active", sel.value !== "none");
    if (selectBtn) selectBtn.hidden = sel.value === "none";
  }

  function refreshHighlightOptions() {
    if (highlightRefreshHandle) return;
    highlightRefreshHandle = window.requestAnimationFrame(refreshHighlightOptionsNow);
  }

  document.getElementById("desktop-highlight-select")?.addEventListener("change", (e) => {
    const mode = e.target.value || "none";
    const res = bridge.setSourceHighlight?.(mode);
    const selectBtn = document.getElementById("desktop-highlight-select-btn");
    e.target.classList.toggle("is-active", mode !== "none");
    if (selectBtn) selectBtn.hidden = mode === "none";
    if (mode !== "none" && res) {
      const label = e.target.selectedOptions?.[0]?.textContent || mode;
      bridge.showNotice?.(`Highlighting ${label} (${res.matchCount} in scene)`);
    }
  });
  document.getElementById("desktop-highlight-select-btn")?.addEventListener("click", () => {
    const res = bridge.selectBySourceHighlight?.();
    if (res?.count) bridge.showNotice?.(`Selected ${res.count} highlighted piece(s)`);
  });
  window.addEventListener("rsdw-scene-changed", refreshHighlightOptions);

  async function refreshLiveMountCheck() {
    if (typeof api.verifyBuildMounts !== "function") return null;
    try {
      const buildJson = bridge.exportBuildJson?.({});
      liveMountCheck = await api.verifyBuildMounts(buildJson);
    } catch {
      liveMountCheck = null;
    }
    return liveMountCheck;
  }

  let lastLivePollSig = "";
  let lastHomeHealthSig = "";

  function syncHealthPill() {
    if (!healthPillBtn) return;
    const bh = bridgeHealth;
    const sev = bh?.severity || "muted";
    healthPillBtn.classList.remove("is-ok", "is-warn", "is-error", "is-muted");
    healthPillBtn.classList.add(`is-${sev}`);
    if (healthPillText) {
      healthPillText.textContent = bh?.pillLabel || (liveState?.inWorld ? "Live In-World" : liveState?.online ? "Game Running" : "Game Offline");
    }
    if (bh?.headline) {
      healthPillBtn.title = `${bh.headline}\n${bh.detail || ""}`.trim();
    }
    if (liveDot) {
      liveDot.classList.toggle("is-online", Boolean(bh?.healthState === "in_world" || bh?.healthState === "in_menu" || liveState?.online));
      liveDot.classList.toggle("is-warn", Boolean(bh?.severity === "warn" || bh?.severity === "error"));
    }
  }

  async function pollLiveBridge({ force = false } = {}) {
    if (document.hidden && !force) return;
    try {
      let nextHealth = null;
      let nextLive = null;
      if (typeof api.getBridgeHealth === "function") {
        nextHealth = await api.getBridgeHealth({ force });
        nextLive = nextHealth?.live || null;
        if (nextHealth?.installs) bridgeInstalls = nextHealth.installs;
      } else if (typeof api.getLiveBridgeState === "function") {
        nextLive = await api.getLiveBridgeState();
      }
      if (nextHealth) bridgeHealth = nextHealth;
      if (nextLive) liveState = nextLive;
      syncHealthPill();

      const sig = JSON.stringify([
        bridgeHealth?.healthState || "",
        bridgeHealth?.gameProcess?.running || false,
        bridgeHealth?.gameProcess?.pid || 0,
        bridgeHealth?.installedCount || 0,
        bridgeHealth?.bridgeNeedsUpdate || false,
        Boolean(liveState?.online),
        Boolean(liveState?.inWorld),
        Math.round(liveState?.player?.x || 0),
        Math.round(liveState?.player?.y || 0),
        Math.round(liveState?.player?.z || 0),
        Math.round(liveState?.player?.yaw || 0),
        liveState?.player?.buildingCount || 0,
        liveState?.player?.mountedModRoots?.length || 0,
        liveState?.status?.state || "",
        liveState?.status?.dispatched || 0,
        liveState?.status?.message || "",
      ]);
      const homeSig = JSON.stringify([
        bridgeHealth?.healthState || "",
        bridgeHealth?.recommendedAction || "",
        bridgeHealth?.pillLabel || "",
        bridgeHealth?.installedCount || 0,
      ]);

      if (sig !== lastLivePollSig) {
        lastLivePollSig = sig;
        if (!managerBackdrop.hidden && activeTab === "live") {
          await refreshLiveMountCheck();
          renderLiveTab();
        } else if (!managerBackdrop.hidden && activeTab === "offline") {
          renderOfflineTab();
        }
      }
      if (homeSig !== lastHomeHealthSig) {
        lastHomeHealthSig = homeSig;
        if (homeHub?.isOpen()) homeHub.refresh();
      }
      syncLivePollLifecycle();
    } catch {}
  }
  // Zero idle polling: NO background timer runs while idle!
  // Only poll while the Live Game modal is actively open OR a live spawn job is in progress;
  // otherwise bridge communication is strictly on-demand push/request and immediately goes quiet.
  function syncLivePollLifecycle() {
    const liveModalOpen = !managerBackdrop.hidden && activeTab === "live";
    const activelySpawning = liveState?.status?.state === "spawning" || liveState?.status?.state === "purging";
    const shouldPoll = Boolean((liveModalOpen || activelySpawning) && !document.hidden);
    if (shouldPoll && !livePollTimer) {
      livePollTimer = window.setInterval(() => {
        const stillOpen = !managerBackdrop.hidden && activeTab === "live";
        const stillSpawning = liveState?.status?.state === "spawning" || liveState?.status?.state === "purging";
        if (!stillOpen && !stillSpawning) {
          clearInterval(livePollTimer);
          livePollTimer = 0;
          return;
        }
        pollLiveBridge({ force: false });
      }, 2500);
    } else if (!shouldPoll && livePollTimer) {
      clearInterval(livePollTimer);
      livePollTimer = 0;
    }
  }
  document.addEventListener("visibilitychange", () => syncLivePollLifecycle());
  window.addEventListener("focus", () => {
    if (!managerBackdrop.hidden && activeTab === "live") {
      pollLiveBridge({ force: false });
    }
    syncLivePollLifecycle();
  });
  // Single one-shot check on launch to detect install/bridge status, then completely quiet
  pollLiveBridge({ force: true });

  let activeWorkspaceView = "builder"; // "builder" | "world" | "world-edit"

  function syncNavHighlight() {
    const activeKey = !managerBackdrop.hidden
      ? activeTab
      : propBuilder?.isOpen()
      ? "prop-builder"
      : homeHub?.isOpen()
      ? "home"
      : activeWorkspaceView;
    const railKey =
      activeKey === "game" || activeKey === "nexusBuildings" || activeKey === "import"
        ? "kits"
        : activeKey === "prop-builder"
          ? "builder"
          : activeKey === "world-edit"
            ? "world"
            : activeKey === "profile" || activeKey === "about" || activeKey === "export" || activeKey === "submitBuild"
              ? "offline"
              : activeKey;
    for (const btn of desktopNav.querySelectorAll("[data-nav]")) {
      if (btn.dataset.nav === "console") {
        btn.classList.toggle("is-active", Boolean(consoleCtrl?.isOpen()));
      } else {
        btn.classList.toggle("is-active", btn.dataset.nav === railKey);
      }
    }
    const settingsSubLabels = {
      setup: "General",
      integrations: "General",
      profiles: "Sandboxes",
      appearance: "Themes",
      performance: "Performance",
      updates: "Updates",
    };
    const liveSubLabels = {
      push: "Push & Capture",
      purge: "Purge Area",
      saves: "World Saves",
      bridge: "Companion",
    };
    const exportSubLabels = {
      game: "Game JSON",
      "3d": "3D Model",
      runeschema: "RuneSchema Mod",
    };
    const crumbLabels = {
      home: "Projects",
      builder: "Kit Builder",
      "prop-builder": "Builder › Prop Builder",
      world: "World View",
      "world-edit": "World › Save Editor",
      kits: "Mods › Installed Kits",
      nexusBuildings: "Mods › Nexus Mods",
      submitBuild: "Export › Submit Build",
      profile: "Settings › Profile",
      game: "Mods › Game & Paks",
      import: "Mods › Manual Import",
      importHub: "Import",
      live: `Live Game › ${liveSubLabels[liveSubTab] || "Bridge"}`,
      coop: "Co-Op Rooms",
      export: `Export › ${exportSubLabels[exportSubTab] || "Build"}`,
      offline: `Settings › ${settingsSubLabels[settingsSubTab] || "General"}`,
      about: "Settings › About",
    };
    if (navBreadcrumb) {
      navBreadcrumb.textContent = crumbLabels[activeKey] || "Kit Builder";
    }
    syncDiscordPresence();
  }

  let lastDiscordSig = "";
  function syncDiscordPresence({ force = false } = {}) {
    if (typeof api.updateDiscordPresence !== "function") return;
    const isModalOpen = !managerBackdrop.hidden;
    const isHome = Boolean(homeHub?.isOpen?.());
    const isProp = Boolean(propBuilder?.isOpen?.());
    const stats = bridge.getSceneStats?.() || { placedCount: 0, buildName: "" };
    const sceneSrc = bridge.getSceneSources?.() || { vanillaCount: 0, moddedCount: 0, kits: [] };
    const activeKitNames = (sceneSrc.kits || [])
      .map((k) => k.kit_name || k.kit_id)
      .filter(Boolean);
    const modSuffix = activeKitNames.length
      ? activeKitNames.slice(0, 3).join(", ") + (activeKitNames.length > 3 ? ` +${activeKitNames.length - 3}` : "")
      : installedKits.length
        ? `${installedKits.length} Mod Kit${installedKits.length === 1 ? "" : "s"} Ready`
        : "Vanilla";

    let details = "RSDW Base Builder Studio";
    let state = "Browsing Projects & Prefabs";
    let smallImageText = modSuffix;

    if (isModalOpen) {
      const tabDetails = {
        kits: ["Managing Mod Kits", `${installedKits.length} Installed Kit${installedKits.length === 1 ? "" : "s"}`],
        nexusBuildings: ["Browsing Nexus Building Mods", "RuneScape: Dragonwilds — Buildings"],
        submitBuild: ["Submitting Build to RSDWBuilds.com", activeKitNames.length ? `Mods: ${modSuffix}` : `${stats.placedCount || 0} pieces`],
        profile: ["Editing Builder Profile", appInfo?.config?.profile?.displayName || "Community Builder"],
        game: ["Scanning Game & Paks", "RuneSchema & Building Kits"],
        live: ["Live Game Bridge", liveState?.inWorld ? "Connected In-World" : "Push / Capture / Sync"],
        importHub: ["Importing Build / Kit", modSuffix],
        export: ["Exporting 3D / RuneSchema Mod", activeKitNames.length ? `Mods: ${modSuffix}` : `${stats.placedCount || 0} pieces`],
        offline: ["Studio Settings", appInfo?.config?.offlineMode ? "Strict Offline Mode" : "Online Sync Ready"],
        about: ["Viewing About & Changelog", "Community Desktop Studio"],
      };
      const pair = tabDetails[activeTab] || ["RSDW Base Builder Studio", modSuffix];
      details = pair[0];
      state = pair[1];
    } else if (isHome) {
      details = "Browsing Projects & Prefabs";
      state = `${installedKits.length} Mod Kit${installedKits.length === 1 ? "" : "s"} • RSDWBuilds.com`;
    } else if (isProp) {
      details = "Prop Builder Studio";
      state = "3D Mesh Sculpting & RuneSchema Export";
    } else if (activeWorkspaceView === "world") {
      details = "3D World View";
      state = stats.placedCount ? `Placing ${stats.placedCount} pcs • ${modSuffix}` : "Exploring Ashenfall & Modded Realms";
    } else if (activeWorkspaceView === "world-edit") {
      details = "World Save Editor (.sav)";
      state = "Inspecting & Editing World Buildings";
    } else {
      const bName = (stats.buildName || "").trim();
      details = bName && bName !== "Browser Base" ? `Building: ${bName}` : "Building in 3D Studio";
      state = stats.placedCount
        ? `${stats.placedCount.toLocaleString()} pcs • ${activeKitNames.length ? activeKitNames.slice(0, 2).join(", ") : "Vanilla"}`
        : modSuffix;
    }

    const sig = `${details}||${state}||${smallImageText}`;
    if (!force && sig === lastDiscordSig) return;
    lastDiscordSig = sig;
    api.updateDiscordPresence({
      details,
      state,
      largeImageKey: "rsdw_logo",
      largeImageText: `RSDW Base Builder v${appInfo?.appVersion || "1.0.0"}`,
      smallImageText,
      buttons: [
        { label: "RSDWBuilds.com", url: "https://rsdwbuilds.com/builds/" },
        { label: "GitHub Fork", url: "https://github.com/gh0sted5456-us/RSDWBaseBuilder" },
      ],
    }).catch(() => {});
  }

  function updateDiscordDot() {
    const dot = document.getElementById("desktop-discord-dot");
    if (!dot) return;
    dot.classList.toggle("is-online", Boolean(discordRpcState?.connected));
    dot.classList.toggle("is-warn", Boolean(discordRpcState?.enabled && !discordRpcState?.connected));
  }

  api.onDiscordRpcStatus?.((st) => {
    if (!st) return;
    discordRpcState = { ...discordRpcState, ...st };
    updateDiscordDot();
    // If Discord connects and user hasn't filled their Discord handle in Profile yet, pre-fill it seamlessly
    const handle = st.user?.handle ? `@${st.user.handle.replace(/^@/, "")}` : "";
    if (handle && appInfo?.config && !(appInfo.config.profile?.discordUsername || "").trim()) {
      const nextProf = { ...(appInfo.config.profile || {}), discordUsername: handle };
      appInfo.config.profile = nextProf;
      api.saveConfig?.({ profile: nextProf }).catch(() => {});
    }
    if (!managerBackdrop.hidden && activeTab === "profile") renderProfileTab();
  });
  api.getDiscordRpcStatus?.().then((st) => {
    if (st) {
      discordRpcState = { ...discordRpcState, ...st };
      updateDiscordDot();
    }
  }).catch(() => {});
  window.addEventListener("rsdw-scene-changed", () => syncDiscordPresence());
  window.addEventListener("rsdw-console-toggled", syncNavHighlight);

  let dismissedUpdateVersion = "";
  function compareSemverClient(a, b) {
    const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
    const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
    return 0;
  }

  function syncHeader() {
    const enabledCount = installedKits.filter((k) => k.enabled).length;
    if (countBadge) countBadge.textContent = String(enabledCount);
    const offline = Boolean(appInfo?.config?.offlineMode);
    if (offlineLabel) offlineLabel.textContent = offline ? "Settings (Offline)" : "Settings";
    offlineDot?.classList.toggle("is-offline", offline);
    refreshHighlightOptions();

    if (updateBtn && updateLabel) {
      const availVer = String(updateState?.availableVersion || "").replace(/^v/i, "").trim();
      const curVer = String(appInfo?.appVersion || updateState?.currentVersion || "").replace(/^v/i, "").trim();
      const isNewer = Boolean(availVer && (!curVer || compareSemverClient(availVer, curVer) > 0));
      const dismissEl = updateBtn.querySelector("#desktop-update-dismiss");
      if (updateState?.status === "available" && isNewer && dismissedUpdateVersion !== availVer) {
        updateBtn.hidden = false;
        updateLabel.textContent = `Update v${availVer}`;
        if (dismissEl) dismissEl.hidden = false;
      } else if (updateState?.status === "downloading") {
        updateBtn.hidden = false;
        updateLabel.textContent = `Downloading ${updateState.percent || 0}%`;
        if (dismissEl) dismissEl.hidden = true;
      } else if (updateState?.status === "downloaded" && isNewer) {
        updateBtn.hidden = false;
        updateLabel.textContent = "Restart to Update";
        if (dismissEl) dismissEl.hidden = true;
      } else {
        updateBtn.hidden = true;
      }
    }
    syncProfileMenuUi();
    syncNavHighlight();
  }

  async function switchWorkspaceProfileUi(profileId) {
    if (!api.profiles?.switch) return;
    try {
      const res = await api.profiles.switch(profileId);
      profileImpactReport = null;
      await refreshState({ reloadCatalog: true, force: true });
      await homeHub?.refresh?.();
      const ap = res?.activeProfile || appInfo?.activeProfile;
      bridge.showNotice?.(
        ap?.isSandbox
          ? `Switched to Testing Sandbox "${ap.name}" (Main projects & kits are isolated)`
          : "Switched back to Main Workspace"
      );
      if (profileMenuEl) profileMenuEl.open = false;
    } catch (err) {
      bridge.showNotice?.(`Could not switch profile: ${err?.message || err}`);
    }
  }

  async function quickCreateSandboxUi({ name = "", inheritMainKits = true } = {}) {
    if (!api.profiles?.create) return;
    const profName = String(name || "").trim() || `Kit Sandbox ${(appInfo?.workspaceProfiles?.length || 1)}`;
    try {
      const res = await api.profiles.create({
        name: profName,
        kind: "sandbox",
        inheritMainKits: Boolean(inheritMainKits),
        activate: true,
      });
      profileImpactReport = null;
      await refreshState({ reloadCatalog: true, force: true });
      await homeHub?.refresh?.();
      bridge.showNotice?.(`Created & switched to Testing Sandbox "${res?.profile?.name || profName}"`);
      if (profileMenuEl) profileMenuEl.open = false;
    } catch (err) {
      bridge.showNotice?.(`Could not create sandbox: ${err?.message || err}`);
    }
  }

  function syncProfileMenuUi() {
    const activeProf = appInfo?.activeProfile || { id: "main", name: "Main Workspace", isSandbox: false, inheritMainKits: false };
    const profiles = Array.isArray(appInfo?.workspaceProfiles) && appInfo.workspaceProfiles.length
      ? appInfo.workspaceProfiles
      : [activeProf];
    const isSandbox = Boolean(activeProf.isSandbox || (activeProf.id && activeProf.id !== "main"));
    document.documentElement.classList.toggle("is-sandbox-profile", isSandbox);
    if (profilePillBtn) {
      profilePillBtn.classList.toggle("is-sandbox", isSandbox);
    }
    if (profilePillLabel) {
      profilePillLabel.textContent = isSandbox ? `Sandbox · ${activeProf.name}` : "Main";
    }
    if (!profilePopoverBody) return;
    const rowsHtml = profiles
      .map((p) => {
        const act = p.id === activeProf.id;
        return `
          <button type="button" class="desktop-profile-popover__item ${act ? "is-active" : ""}" data-quick-profile="${escapeHtml(p.id)}">
            <span class="desktop-profile-popover__dot ${p.isSandbox ? "is-sandbox" : ""}"></span>
            <span class="desktop-profile-popover__name">${escapeHtml(p.name)}</span>
            <span class="desktop-profile-popover__meta">${Number(p.kitCount || 0)}k · ${Number(p.projectCount || 0)}p</span>
          </button>`;
      })
      .join("");
    profilePopoverBody.innerHTML = `
      <div class="desktop-menu-section">Workspace Profiles</div>
      <div class="desktop-profile-popover__list">${rowsHtml}</div>
      <div class="desktop-menu-divider"></div>
      <button type="button" id="desktop-quick-new-sandbox" class="desktop-theme-popover__link">+ New Testing Sandbox</button>
      ${
        isSandbox
          ? `<button type="button" id="desktop-quick-impact" class="desktop-theme-popover__link">View Kit Impact Report…</button>
             <button type="button" id="desktop-quick-return-main" class="desktop-theme-popover__link">Return to Main Workspace</button>`
          : ""
      }
      <button type="button" id="desktop-quick-manage-profiles" class="desktop-theme-popover__link">Manage Profiles &amp; Sandboxes…</button>
    `;
    for (const btn of profilePopoverBody.querySelectorAll("[data-quick-profile]")) {
      btn.addEventListener("click", () => switchWorkspaceProfileUi(btn.dataset.quickProfile));
    }
    profilePopoverBody.querySelector("#desktop-quick-new-sandbox")?.addEventListener("click", () => {
      quickCreateSandboxUi({ inheritMainKits: true });
    });
    profilePopoverBody.querySelector("#desktop-quick-impact")?.addEventListener("click", async () => {
      if (profileMenuEl) profileMenuEl.open = false;
      settingsSubTab = "profiles";
      profileImpactReport = await api.profiles?.getImpact?.(activeProf.id).catch(() => null);
      openManager("offline");
    });
    profilePopoverBody.querySelector("#desktop-quick-return-main")?.addEventListener("click", () => {
      switchWorkspaceProfileUi("main");
    });
    profilePopoverBody.querySelector("#desktop-quick-manage-profiles")?.addEventListener("click", () => {
      if (profileMenuEl) profileMenuEl.open = false;
      settingsSubTab = "profiles";
      openManager("offline");
    });
  }

  let builderModsInfo = null;
  async function refreshBuilderModsInfo() {
    if (typeof api.getBuilderMods !== "function") return null;
    try {
      builderModsInfo = await api.getBuilderMods();
    } catch {}
    return builderModsInfo;
  }

  let lastStateRefreshAt = 0;
  let lastStateSig = "";
  async function refreshState({ reloadCatalog = false, force = false } = {}) {
    const now = Date.now();
    if (!force && !reloadCatalog && appInfo && now - lastStateRefreshAt < 8000) {
      syncHeader();
      return;
    }
    [appInfo, installedKits, supportPacks] = await Promise.all([
      api.getInfo(),
      api.listKits(),
      api.listSupportPacks?.().catch(() => []) || Promise.resolve([]),
    ]);
    lastStateRefreshAt = Date.now();
    if (appInfo.updateState) updateState = appInfo.updateState;
    if (appInfo?.config?.performance) {
      bridge.applyRendererSettings?.(appInfo.config.performance);
    }
    if (reloadCatalog) await bridge.reloadModCatalog({ notify: false });
    const sig = JSON.stringify([
      Boolean(appInfo?.config?.offlineMode),
      appInfo?.storage?.totalBytes || 0,
      updateState?.status || "",
      updateState?.availableVersion || "",
      installedKits.map((k) => `${k.kit_id}:${k.enabled}:${k.piece_count}:${k.version}:${k.nexus?.modId || ""}`),
    ]);
    syncHeader();
    if (!managerBackdrop.hidden && (sig !== lastStateSig || reloadCatalog || force)) {
      lastStateSig = sig;
      renderActiveTab();
    } else {
      lastStateSig = sig;
    }
  }

  function openManager(tab = "kits") {
    activeTab = tab;
    managerBackdrop.hidden = false;
    document.documentElement.classList.add("is-manager-open");
    const meta = TAB_META[activeTab] || TAB_META.kits;
    if (modalEyebrow) modalEyebrow.textContent = meta.eyebrow;
    if (modalTitle) modalTitle.textContent = meta.title;
    if (modalSubtitle) modalSubtitle.textContent = meta.subtitle;
    syncNavHighlight();
    if (tab === "submitBuild") {
      initSubmitBuildDraft();
    }
    // Instant optimistic render from cached state (0ms modal open!)
    renderActiveTab();
    if (tab === "game") {
      if (!detectedInstalls.length) {
        api.detectGameInstalls().then((found) => {
          detectedInstalls = found || [];
          if (!managerBackdrop.hidden && activeTab === "game") renderActiveTab();
        });
      }
      refreshBuilderModsInfo().then(() => {
        if (!managerBackdrop.hidden && activeTab === "game") renderActiveTab();
      });
    }
    if (tab === "live") {
      syncLivePollLifecycle();
      const prevSig = lastLivePollSig;
      Promise.all([
        pollLiveBridge({ force: false }).catch(() => null),
        refreshLiveMountCheck(),
        refreshCompanionApiState(),
      ]).then(() => {
        if (!managerBackdrop.hidden && activeTab === "live") {
          renderLiveTab();
        }
      });
    }
    if (tab === "offline") {
      if (!detectedInstalls.length) {
        api.detectGameInstalls?.().then((found) => {
          detectedInstalls = found || [];
          if (!managerBackdrop.hidden && activeTab === "offline") renderOfflineTab();
        }).catch(() => {});
      }
      pollLiveBridge({ force: false }).catch(() => null);
    }
    if (tab === "about") {
      loadGithubChangelog({ force: false });
    }
    if (tab === "nexusBuildings") {
      loadNexusBuildingMods({ force: false });
    }
    if (tab === "profile") {
      api.getDiscordRpcStatus?.().then((st) => {
        if (st) {
          discordRpcState = { ...discordRpcState, ...st };
          updateDiscordDot();
          if (!managerBackdrop.hidden && activeTab === "profile") renderProfileTab();
        }
      }).catch(() => {});
    }
    if (tab === "export" && !ue5EnvInfo && typeof api.detectUe5 === "function") {
      api.detectUe5().then((info) => {
        ue5EnvInfo = info;
        if (!managerBackdrop.hidden && activeTab === "export") renderExportTab();
      }).catch(() => {});
    }
    if (tab === "kits" || tab === "offline" || !appInfo) {
      refreshState({ force: !appInfo });
    }
  }

  function closeManager() {
    if (activeTab === "coop") coopCtrl?.closeTab?.();
    managerBackdrop.hidden = true;
    document.documentElement.classList.remove("is-manager-open");
    bridge.markRenderActive?.(600);
    syncLivePollLifecycle();
    syncNavHighlight();
  }

  function syncWorldViewClasses(view) {
    const html = document.documentElement;
    html.classList.toggle("is-world-view", view === "world" || view === "world-edit");
    html.classList.toggle("is-world-edit", view === "world-edit");
    if (view === "builder") {
      html.classList.remove("is-world-palette-open");
      if (window.__RSDW_ZONE3D__?.isActive?.()) {
        window.__RSDW_ZONE3D__.hideZone?.();
      }
      html.classList.remove("is-zone3d-active", "is-zone3d-placing");
      document.body.classList.remove("world-map-view");
    }
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }

  window.__RSDW_WORLD_PALETTE_TOGGLE__ = () => {
    const open = document.documentElement.classList.toggle("is-world-palette-open");
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    return open;
  };

  async function activateWorkspaceView(view) {
    activeWorkspaceView = view;
    closeManager();
    homeHub.closeHome();
    propBuilder?.close();
    syncWorldViewClasses(view);
    if (view === "builder") {
      if (worldSaveUi?.getState?.()?.worldEditMode) {
        worldSaveUi.setWorldEditMode(false);
      }
      if (worldSaveUi?.getState?.()?.showOverlay) {
        worldSaveUi.setShowOverlay(false);
      }
      if (typeof bridge.setWorkspaceMode === "function") {
        await bridge.setWorkspaceMode("free").catch(() => {
          document.querySelector('[data-workspace-mode="free"]')?.click();
        });
      } else {
        document.querySelector('[data-workspace-mode="free"]')?.click();
      }
      syncWorldViewClasses("builder");
    } else if (view === "world") {
      if (typeof bridge.setWorkspaceMode === "function") {
        await bridge.setWorkspaceMode("world").catch(() => {
          document.querySelector('[data-workspace-mode="world"]')?.click();
        });
      } else {
        document.querySelector('[data-workspace-mode="world"]')?.click();
      }
      if (worldSaveUi?.getState?.()?.worldEditMode) {
        worldSaveUi.setWorldEditMode(false);
      }
    } else if (view === "world-edit") {
      if (typeof bridge.setWorkspaceMode === "function") {
        await bridge.setWorkspaceMode("world").catch(() => {
          document.querySelector('[data-workspace-mode="world"]')?.click();
        });
      } else {
        document.querySelector('[data-workspace-mode="world"]')?.click();
      }
      if (worldSaveUi) {
        await worldSaveUi.setShowOverlay(true);
        worldSaveUi.setWorldEditMode(true);
      }
    }
    syncNavHighlight();
  }

  for (const btn of desktopNav.querySelectorAll("[data-nav]")) {
    btn.addEventListener("click", () => {
      const target = btn.dataset.nav;
      if (target === "home") {
        closeManager();
        propBuilder?.close();
        homeHub.openHome();
      } else if (target === "prop-builder") {
        closeManager();
        homeHub.closeHome();
        propBuilder?.open();
      } else if (target === "builder" || target === "world" || target === "world-edit") {
        activateWorkspaceView(target);
      } else if (target === "console") {
        closeManager();
        homeHub.closeHome();
        consoleCtrl?.toggle();
      } else if (!managerBackdrop.hidden && activeTab === target) {
        closeManager();
      } else {
        openManager(target);
      }
    });
  }

  updateBtn?.addEventListener("click", (e) => {
    if (e.target?.closest?.("#desktop-update-dismiss")) {
      e.preventDefault();
      e.stopPropagation();
      dismissedUpdateVersion = String(updateState?.availableVersion || "").replace(/^v/i, "").trim();
      syncHeader();
      return;
    }
    if (updateState?.status === "downloaded") {
      api.installUpdate();
    } else {
      settingsSubTab = "updates";
      openManager("offline");
    }
  });
  document.getElementById("rsdw-manager-close")?.addEventListener("click", closeManager);
  let managerBackdropPointerDown = false;
  managerBackdrop.addEventListener("pointerdown", (e) => {
    managerBackdropPointerDown = e.target === managerBackdrop;
  });
  managerBackdrop.addEventListener("click", (e) => {
    if (managerBackdropPointerDown && e.target === managerBackdrop) closeManager();
    managerBackdropPointerDown = false;
  });

  document.getElementById("rsdw-piece-close")?.addEventListener("click", () => {
    pieceBackdrop.hidden = true;
  });
  let pieceBackdropPointerDown = false;
  pieceBackdrop.addEventListener("pointerdown", (e) => {
    pieceBackdropPointerDown = e.target === pieceBackdrop;
  });
  pieceBackdrop.addEventListener("click", (e) => {
    if (pieceBackdropPointerDown && e.target === pieceBackdrop) pieceBackdrop.hidden = true;
    pieceBackdropPointerDown = false;
  });
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (cmdPaletteBackdrop && !cmdPaletteBackdrop.hidden) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ",") {
      e.preventDefault();
      if (!managerBackdrop.hidden && activeTab === "offline") closeManager();
      else openManager("offline");
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const targetTag = (e.target?.tagName || "").toLowerCase();
      if (targetTag !== "input" && targetTag !== "textarea" && targetTag !== "select") {
        if (e.key === "1") { e.preventDefault(); closeManager(); propBuilder?.close(); homeHub.openHome(); return; }
        if (e.key === "2") { e.preventDefault(); activateWorkspaceView("builder"); return; }
        if (e.key === "3") { e.preventDefault(); activateWorkspaceView("world"); return; }
        if (e.key === "4") { e.preventDefault(); openManager("kits"); return; }
        if (e.key === "5") { e.preventDefault(); openManager("coop"); return; }
        if (e.key === "6") { e.preventDefault(); openManager("live"); return; }
      }
    }
    if (e.key === "Escape") {
      if (confirmDialogEl && !confirmDialogEl.hidden) {
        confirmDialogEl.querySelector("#rsdw-confirm-cancel")?.click();
      } else if (cmdPaletteBackdrop && !cmdPaletteBackdrop.hidden) closeCommandPalette();
      else if (!pieceBackdrop.hidden) pieceBackdrop.hidden = true;
      else if (!managerBackdrop.hidden) closeManager();
    }
  });

  // Ctrl+K Quick-Jump Command Palette
  const cmdPaletteBackdrop = document.createElement("div");
  cmdPaletteBackdrop.id = "rsdw-cmd-backdrop";
  cmdPaletteBackdrop.className = "rsdw-cmd-backdrop";
  cmdPaletteBackdrop.hidden = true;
  cmdPaletteBackdrop.innerHTML = `
    <section class="rsdw-cmd-dialog" role="dialog" aria-modal="true" aria-label="Quick Jump Command Palette">
      <div class="rsdw-cmd-input-row">
        <input id="rsdw-cmd-input" type="search" placeholder="Jump to workspace, studio, tool, or theme..." autocomplete="off" />
        <kbd>Esc</kbd>
      </div>
      <div id="rsdw-cmd-list" class="rsdw-cmd-list" role="listbox"></div>
    </section>
  `;
  document.body.appendChild(cmdPaletteBackdrop);
  let cmdSelectedIdx = 0;
  let cmdFilteredItems = [];

  function getCommandPaletteItems() {
    return [
      { title: "Projects & Community Hub", group: "Workspace", shortcut: "Alt+1", keys: "home projects presets builds prefabs", run: () => { closeManager(); propBuilder?.close(); homeHub?.openHome(); } },
      { title: "3D Kit Builder", group: "Workspace", shortcut: "Alt+2", keys: "builder 3d editor free build", run: () => activateWorkspaceView("builder") },
      { title: "Prop Builder (3D Mesh Sculpting)", group: "Workspace", keys: "prop builder mesh custom", run: () => { closeManager(); homeHub?.closeHome(); propBuilder?.open(); } },
      { title: "3D World View", group: "Workspace", shortcut: "Alt+3", keys: "world map terrain zone", run: () => activateWorkspaceView("world") },
      { title: "World Edit Mode (.sav)", group: "Workspace", keys: "world edit sav remove buildings", run: () => activateWorkspaceView("world-edit") },
      { title: "Mods Studio: Installed Mod Kits", group: "Mods", shortcut: "Alt+4", keys: "mods kits enable disable", run: () => openManager("kits") },
      { title: "Mods Studio: Scan Game & Paks", group: "Mods", keys: "scan game paks runeschema ue4ss fast import", run: () => openManager("game") },
      { title: "Mods Studio: Browse Nexus Building Mods", group: "Mods", keys: "nexus mods buildings browse", run: () => openManager("nexusBuildings") },
      { title: "Co-Op Collaborative Building (LAN / Public IP)", group: "Connect", shortcut: "Alt+5", keys: "coop multiplayer lan server host join", run: () => openManager("coop") },
      { title: "Live Game: Push & Capture Build", group: "Live Game", shortcut: "Alt+6", keys: "live push spawn capture sync bridge", run: () => { liveSubTab = "push"; openManager("live"); } },
      { title: "Live Game: Purge Area & Phantom Props", group: "Live Game", keys: "purge clear delete props ghost radius", run: () => { liveSubTab = "purge"; openManager("live"); } },
      { title: "Live Game: World Saves (.sav) Implanter", group: "Live Game", keys: "sav save implant backup", run: () => { liveSubTab = "saves"; openManager("live"); } },
      { title: "Live Game: Bridge Health & Companion Mod", group: "Live Game", keys: "ue4ss bridge health f6 companion install", run: () => { liveSubTab = "bridge"; openManager("live"); } },
      { title: "Guided Import (Game / JSON / Mod Kit)", group: "File", keys: "import load file blueprint", run: () => openManager("importHub") },
      { title: "Export: Game JSON (rsdwtools.buildings.v1)", group: "Export", keys: "export json game build", run: () => { exportSubTab = "game"; openManager("export"); } },
      { title: "Export: Combined 3D Model (.GLB / Blender / OBJ)", group: "Export", keys: "export 3d glb obj blender fbx", run: () => { exportSubTab = "3d"; openManager("export"); } },
      { title: "Export: RuneSchema Building Piece Mod & UE5 Cook", group: "Export", keys: "runeschema cook ue5 pak mod", run: () => { exportSubTab = "runeschema"; openManager("export"); } },
      { title: "Submit Build / Prefab to RSDWBuilds.com", group: "Share", keys: "submit share rsdwbuilds", run: () => openManager("submitBuild") },
      { title: "Toggle Script Console / MCP", group: "Tools", keys: "console script mcp terminal", run: () => { closeManager(); homeHub?.closeHome(); consoleCtrl?.toggle(); } },
      { title: "Settings: General, Directories & Storage", group: "Settings", shortcut: "Ctrl+,", keys: "settings directories gamepass steam storage offline", run: () => { settingsSubTab = "setup"; openManager("offline"); } },
      { title: "Workspace Profiles & Kit Testing Sandboxes", group: "Settings", keys: "profile sandbox testing buildkit isolated agent impact collision", run: () => { settingsSubTab = "profiles"; openManager("offline"); } },
      { title: "Settings: Themes & Appearance", group: "Settings", keys: "themes glass dark light architect paper", run: () => { settingsSubTab = "appearance"; openManager("offline"); } },
      { title: "Settings: RAM & Renderer Performance", group: "Settings", keys: "performance ram gpu fps vulkan d3d11", run: () => { settingsSubTab = "performance"; openManager("offline"); } },
      { title: "Settings: Builder Profile & Discord RPC", group: "Settings", keys: "profile discord author nexus", run: () => openManager("profile") },
      { title: "Settings: App & Companion Updates", group: "Settings", keys: "updates github version download", run: () => { settingsSubTab = "updates"; openManager("offline"); } },
      { title: "About & Changelog", group: "Settings", keys: "about changelog version credits", run: () => openManager("about") },
      { title: "Toggle Architect Paper Mode", group: "Theme", keys: "architect paper drafting toggle", run: () => { const next = activeThemeFamily === "architect" ? "standard" : "architect"; applyTheme(activeTheme, { family: next }); bridge.showNotice?.(`Theme: ${FAMILY_LABELS[next]} · ${THEME_LABELS[activeTheme]}`); } },
      { title: "Toggle Left Navigation Rail", group: "View", keys: "rail sidebar collapse expand minimize", run: () => toggleLeftRail() },
    ];
  }

  function renderCommandPaletteList() {
    const input = cmdPaletteBackdrop.querySelector("#rsdw-cmd-input");
    const listEl = cmdPaletteBackdrop.querySelector("#rsdw-cmd-list");
    if (!listEl) return;
    const q = String(input?.value || "").trim().toLowerCase();
    const all = getCommandPaletteItems();
    cmdFilteredItems = q
      ? all.filter((it) => `${it.title} ${it.group} ${it.keys}`.toLowerCase().includes(q))
      : all;
    if (cmdSelectedIdx >= cmdFilteredItems.length) cmdSelectedIdx = 0;
    if (cmdSelectedIdx < 0) cmdSelectedIdx = Math.max(0, cmdFilteredItems.length - 1);
    listEl.innerHTML = cmdFilteredItems.length
      ? cmdFilteredItems
          .map(
            (it, idx) => `
          <button type="button" class="rsdw-cmd-item ${idx === cmdSelectedIdx ? "is-selected" : ""}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === cmdSelectedIdx}">
            <span class="rsdw-cmd-item__title">${escapeHtml(it.title)}</span>
            <span class="rsdw-cmd-item__right">
              ${it.shortcut ? `<kbd class="rsdw-cmd-item__kbd">${escapeHtml(it.shortcut)}</kbd>` : ""}
              <span class="rsdw-cmd-item__group">${escapeHtml(it.group)}</span>
            </span>
          </button>`
          )
          .join("")
      : `<div class="rsdw-muted" style="padding:14px;text-align:center;">No matching commands.</div>`;
    for (const btn of listEl.querySelectorAll("[data-cmd-idx]")) {
      btn.addEventListener("click", () => {
        const item = cmdFilteredItems[Number(btn.dataset.cmdIdx)];
        closeCommandPalette();
        item?.run?.();
      });
    }
    listEl.querySelector(".rsdw-cmd-item.is-selected")?.scrollIntoView({ block: "nearest" });
  }

  function openCommandPalette() {
    if (themeMenuEl) themeMenuEl.open = false;
    cmdSelectedIdx = 0;
    cmdPaletteBackdrop.hidden = false;
    const input = cmdPaletteBackdrop.querySelector("#rsdw-cmd-input");
    if (input) {
      input.value = "";
      renderCommandPaletteList();
      requestAnimationFrame(() => input.focus());
    }
  }

  function closeCommandPalette() {
    cmdPaletteBackdrop.hidden = true;
  }

  cmdPaletteBackdrop.addEventListener("click", (e) => {
    if (e.target === cmdPaletteBackdrop) closeCommandPalette();
  });
  cmdPaletteBackdrop.querySelector("#rsdw-cmd-input")?.addEventListener("input", () => {
    cmdSelectedIdx = 0;
    renderCommandPaletteList();
  });
  cmdPaletteBackdrop.querySelector("#rsdw-cmd-input")?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx + 1) % Math.max(1, cmdFilteredItems.length);
      renderCommandPaletteList();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx - 1 + Math.max(1, cmdFilteredItems.length)) % Math.max(1, cmdFilteredItems.length);
      renderCommandPaletteList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = cmdFilteredItems[cmdSelectedIdx];
      closeCommandPalette();
      item?.run?.();
    }
  });

  function createDefaultImportStages() {
    return {
      buildingPieces: { label: "Building Pieces", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
      items: { label: "Items & Props", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
      worldspaces: { label: "Worldspaces", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
      cache: { label: "AppData Cache", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
    };
  }

  function renderImportStagesHtml(stages) {
    if (!stages) return "";
    const keys = ["buildingPieces", "items", "worldspaces", "cache"];
    return `
      <div class="rsdw-import-stages" id="import-stages-panel">
        ${keys
          .map((k) => {
            const st = stages[k] || { label: k, status: "pending", pct: 0, count: 0, detail: "Waiting..." };
            const pct = Math.max(0, Math.min(100, Math.round(Number(st.pct) || 0)));
            return `
              <div class="rsdw-import-stage" data-stage-key="${k}" data-status="${escapeHtml(st.status || "pending")}">
                <div class="rsdw-import-stage__head">
                  <span class="rsdw-import-stage__title"><span class="rsdw-import-stage__dot"></span>${escapeHtml(st.label || k)}</span>
                  <span class="rsdw-import-stage__meta">${pct}%</span>
                </div>
                <div class="rsdw-import-stage__bar"><div class="rsdw-import-stage__fill" style="width:${pct}%"></div></div>
                <div class="rsdw-import-stage__detail">${escapeHtml(st.detail || "")}</div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  function updateImportStagesDom(stages) {
    if (!stages) return;
    const panel = managerBody.querySelector("#import-stages-panel");
    if (!panel) return;
    for (const [key, st] of Object.entries(stages)) {
      const row = panel.querySelector(`[data-stage-key="${key}"]`);
      if (!row || !st) continue;
      const pct = Math.max(0, Math.min(100, Math.round(Number(st.pct) || 0)));
      row.dataset.status = st.status || "pending";
      const meta = row.querySelector(".rsdw-import-stage__meta");
      const fill = row.querySelector(".rsdw-import-stage__fill");
      const detail = row.querySelector(".rsdw-import-stage__detail");
      if (meta) meta.textContent = `${pct}%`;
      if (fill) fill.style.width = `${pct}%`;
      if (detail) detail.textContent = st.detail || "";
    }
  }

  // Live IPC event subscriptions
  api.onImportProgress((payload) => {
    pendingImport.progressText = payload?.message || "";
    if (payload?.stages) {
      pendingImport.stages = payload.stages;
    }
    if (!managerBackdrop.hidden && (activeTab === "import" || activeTab === "game")) {
      const el = managerBody.querySelector("#import-progress-text");
      if (el) el.textContent = pendingImport.progressText;
      if (payload?.stages) updateImportStagesDom(payload.stages);
    }
  });

  api.onVanillaSyncProgress((payload) => {
    vanillaSync = {
      ...vanillaSync,
      running: true,
      phase: payload.phase || "sync",
      completed: payload.completed || 0,
      total: payload.total || 0,
      failed: payload.failed || 0,
    };
    if (!managerBackdrop.hidden && activeTab === "offline") renderActiveTab();
  });

  api.onUpdateStatus((state) => {
    updateState = state || updateState;
    syncHeader();
    if (!managerBackdrop.hidden && activeTab === "offline") renderActiveTab();
  });

  api.onModsChanged(async (payload = {}) => {
    if (payload?.reason === "companion-favorite") {
      await homeHub?.refresh?.();
      return;
    }
    if (payload?.reason === "companion-export") {
      const hasImportedMods = Array.isArray(payload?.syncResult?.imported) && payload.syncResult.imported.length > 0;
      if (hasImportedMods) {
        await refreshState({ reloadCatalog: true, force: true });
      }
      const where =
        payload.saveAs === "preset"
          ? "Presets"
          : payload.saveAs === "project"
            ? "Projects"
            : "Presets & Projects";
      const label = payload.name || payload.savedPreset?.name || payload.savedProject?.name || "In-Game Build";
      const pcs = Number(payload.pieceCount || 0);
      const notice = `Live export from F6 Companion: "${label}" (${pcs} pcs) added to ${where}!`;
      await homeHub?.notifyExternalChange?.(notice);
      bridge.showNotice?.(notice);
      if (payload.openInBuilder && payload.buildJson) {
        try {
          await bridge.importBuildJsonData?.(payload.buildJson, {
            filename: `${label}.json`,
            append: false,
          });
          bridge.setBuildName?.(label);
          bridge.focusCamera?.([]);
          homeHub?.closeHome?.();
          closeManager();
          syncNavHighlight();
        } catch {}
      }
      return;
    }
    await refreshState({ reloadCatalog: true });
    await homeHub?.refresh?.();
  });

  api.onOpenModManager?.(({ tab } = {}) => {
    openManager(tab || "kits");
  });

  api.onUe5CookProgress?.((payload) => {
    runeSchemaExpOpts.cookLog = payload?.message || "";
    if (!managerBackdrop.hidden && activeTab === "export") {
      const logEl = managerBody.querySelector("#rs-cook-progress");
      if (logEl) logEl.textContent = runeSchemaExpOpts.cookLog;
    }
  });

  function renderStudioSubnavBar() {
    const existing = managerBackdrop.querySelector("#rsdw-studio-subnav");
    if (existing) existing.remove();
    const header = managerBackdrop.querySelector(".rsdw-modal__header");
    if (!header) return;

    let tabs = null;
    if (["kits", "game", "nexusBuildings", "import"].includes(activeTab)) {
      tabs = [
        { id: "kits", label: `Mod Kits (${installedKits.length})` },
        { id: "game", label: "Game & Paks" },
        { id: "nexusBuildings", label: "Nexus Mods" },
        { id: "import", label: "Import" },
      ];
    } else if (activeTab === "live") {
      tabs = [
        { id: "live:push", label: "Push & Capture", active: liveSubTab === "push" },
        { id: "live:purge", label: "Purge Area", active: liveSubTab === "purge" },
        { id: "live:saves", label: "World Saves (.sav)", active: liveSubTab === "saves" },
        { id: "live:bridge", label: "Bridge & Companion", active: liveSubTab === "bridge" },
      ];
    } else if (["submitBuild", "export"].includes(activeTab)) {
      tabs = [
        { id: "export:game", label: "Game JSON", active: activeTab === "export" && exportSubTab === "game" },
        { id: "export:3d", label: "3D Model", active: activeTab === "export" && exportSubTab === "3d" },
        { id: "export:runeschema", label: "RuneSchema Mod", active: activeTab === "export" && exportSubTab === "runeschema" },
        { id: "submitBuild", label: "Submit Build", active: activeTab === "submitBuild" },
      ];
    } else if (["offline", "profile", "about"].includes(activeTab)) {
      tabs = [
        { id: "offline:setup", label: "General", active: activeTab === "offline" && (settingsSubTab === "setup" || settingsSubTab === "integrations") },
        { id: "offline:profiles", label: "Sandboxes", active: activeTab === "offline" && settingsSubTab === "profiles" },
        { id: "offline:appearance", label: "Themes", active: activeTab === "offline" && settingsSubTab === "appearance" },
        { id: "offline:performance", label: "Performance", active: activeTab === "offline" && settingsSubTab === "performance" },
        { id: "profile", label: "Profile", active: activeTab === "profile" },
        { id: "offline:updates", label: "Updates", active: activeTab === "offline" && settingsSubTab === "updates" },
        { id: "about", label: "About", active: activeTab === "about" },
      ];
    }
    if (!tabs) return;

    const nav = document.createElement("div");
    nav.id = "rsdw-studio-subnav";
    nav.className = "rsdw-studio-subnav";
    nav.setAttribute("role", "tablist");
    nav.innerHTML = tabs
      .map((t) => {
        const isAct = typeof t.active === "boolean" ? t.active : activeTab === t.id;
        return `<button type="button" role="tab" class="${isAct ? "is-active" : ""}" data-studio-subtab="${escapeHtml(t.id)}" aria-selected="${isAct}">${escapeHtml(t.label)}</button>`;
      })
      .join("");
    for (const btn of nav.querySelectorAll("[data-studio-subtab]")) {
      btn.addEventListener("click", () => {
        const id = btn.dataset.studioSubtab;
        if (id.startsWith("offline:")) {
          settingsSubTab = id.slice(8);
          if (activeTab !== "offline") openManager("offline");
          else {
            renderStudioSubnavBar();
            renderOfflineTab();
            syncNavHighlight();
          }
        } else if (id.startsWith("live:")) {
          liveSubTab = id.slice(5);
          renderStudioSubnavBar();
          renderLiveTab();
          syncNavHighlight();
        } else if (id.startsWith("export:")) {
          exportSubTab = id.slice(7);
          if (activeTab !== "export") openManager("export");
          else {
            renderStudioSubnavBar();
            renderExportTab();
            syncNavHighlight();
          }
        } else {
          openManager(id);
        }
      });
    }
    header.insertAdjacentElement("afterend", nav);
  }

  function renderActiveTab() {
    if (activeTab !== "coop") coopCtrl?.closeTab?.();
    renderStudioSubnavBar();
    if (activeTab === "kits") renderKitsTab();
    else if (activeTab === "nexusBuildings") renderNexusBuildingsTab();
    else if (activeTab === "submitBuild") renderSubmitBuildTab();
    else if (activeTab === "profile") renderProfileTab();
    else if (activeTab === "import") renderImportTab();
    else if (activeTab === "importHub") renderImportHubTab();
    else if (activeTab === "game") renderGameTab();
    else if (activeTab === "live") renderLiveTab();
    else if (activeTab === "coop") coopCtrl?.openTab?.(managerBody);
    else if (activeTab === "offline") renderOfflineTab();
    else if (activeTab === "about") renderAboutTab();
    else if (activeTab === "export") renderExportTab();
  }

  function renderImportHubTab() {
    const kitsCount = installedKits.length;
    managerBody.innerHTML = `
      <div class="rsdw-guide-grid">
        <article class="rsdw-guide-card">
          <div class="rsdw-guide-card__top">
            <span class="rsdw-source-tag rsdw-source-tag--runeschema">Live Bridge &bull; In-Game</span>
            <h3>Import Live from Game</h3>
            <p class="rsdw-muted">Capture your in-game structures &amp; furniture straight from <em>RuneScape: Dragonwilds</em>, or sync only added/removed pieces into your active project.</p>
          </div>
          <div class="rsdw-btn-row" style="flex-wrap:wrap;">
            <select id="hub-live-scope" class="rsdw-console__select" style="max-width:190px;">
              <option value="connected" selected>Connected Build</option>
              <option value="radius:2500">25m Radius</option>
              <option value="radius:5000">50m Radius</option>
              <option value="radius:15000">150m Radius</option>
              <option value="radius:0">Entire Loaded World</option>
            </select>
            <button type="button" id="hub-imp-live-sync" class="rsdw-btn rsdw-btn--emerald">Sync Changes</button>
            <button type="button" id="hub-imp-live-replace" class="rsdw-btn rsdw-btn--primary">Import from Game</button>
            <button type="button" id="hub-imp-live-bridge" class="rsdw-btn">Live Bridge</button>
          </div>
        </article>

        <article class="rsdw-guide-card">
          <div class="rsdw-guide-card__top">
            <span class="rsdw-source-tag rsdw-source-tag--base">Step 1 &bull; Blueprint</span>
            <h3>Import Build JSON</h3>
            <p class="rsdw-muted">Load a <code>rsdwtools.buildings.v1</code> build file exported from RSDWTools, Blender, or another player (replace or append to your current workspace).</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="hub-imp-build-json" class="rsdw-btn rsdw-btn--primary">Choose Build .JSON...</button>
            <button type="button" id="hub-imp-open-project" class="rsdw-btn rsdw-btn--info">Open Project File...</button>
          </div>
        </article>

        <article class="rsdw-guide-card">
          <div class="rsdw-guide-card__top">
            <span class="rsdw-source-tag rsdw-source-tag--runeschema">Modded Kits (${kitsCount} installed)</span>
            <h3>Import / Update Modded Building Kit</h3>
            <p class="rsdw-muted">Extract meshes, textures, and snap sockets from <code>.pak/.utoc</code>, <code>.zip</code>, or RuneSchema mod folders with automatic add/update/remove diffing.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="hub-imp-mod-source" class="rsdw-btn rsdw-btn--success">Import Mod File / Folder</button>
            <button type="button" id="hub-imp-scan-game" class="rsdw-btn rsdw-btn--info">Scan Game &amp; Paks</button>
          </div>
        </article>

        <article class="rsdw-guide-card">
          <div class="rsdw-guide-card__top">
            <span class="rsdw-source-tag rsdw-source-tag--paks">Portable Archive</span>
            <h3>Import Preset Bundle</h3>
            <p class="rsdw-muted">Add a shareable <code>.rsdwpreset.zip</code> (blueprint + cover artwork + author + Nexus Mods dependency links) into your Home Preset Library.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="hub-imp-preset-zip" class="rsdw-btn rsdw-btn--accent">Import .rsdwpreset.zip...</button>
            <button type="button" id="hub-imp-open-home" class="rsdw-btn">Browse Home Library</button>
          </div>
        </article>

        <article class="rsdw-guide-card">
          <div class="rsdw-guide-card__top">
            <span class="rsdw-source-tag rsdw-source-tag--base">3D Viewport Guide</span>
            <h3>Import 3D Reference / Floorplan</h3>
            <p class="rsdw-muted">Overlay a reference <code>.glb/.gltf/.obj</code> mesh or image inside the 3D scene to trace terrain, ruins, or architectural layouts.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="hub-imp-reference" class="rsdw-btn rsdw-btn--info">Choose Reference File...</button>
          </div>
        </article>
      </div>
      <div id="hub-imp-feedback"></div>
    `;

    managerBody.querySelector("#hub-imp-live-bridge")?.addEventListener("click", () => openManager("live"));
    const runHubLiveCapture = async (updateMode) => {
      const fb = managerBody.querySelector("#hub-imp-feedback");
      if (fb) fb.innerHTML = `<div class="rsdw-status-banner">Capturing live pieces from RuneScape: Dragonwilds...</div>`;
      try {
        const scope = String(managerBody.querySelector("#hub-live-scope")?.value || "connected");
        const mode = scope === "connected" ? "connected" : "radius";
        const radiusCm = scope.startsWith("radius:") ? Number(scope.slice(7)) : 5000;
        const capRes = await api.captureInGame({ mode, radiusCm, includeGhosts: false });
        let capturedData = capRes?.data || null;
        if (!capturedData) {
          const loaded = await api.readCapturedBuild?.();
          capturedData = loaded?.data || null;
        }
        if (!capturedData || !Array.isArray(capturedData.pieces) || !capturedData.pieces.length) {
          throw new Error("Capture returned 0 building pieces. Ensure the game is running and you are near a build.");
        }
        if (updateMode && typeof bridge.syncBuildJsonData === "function") {
          const syncRes = await bridge.syncBuildJsonData(capturedData, { filename: "InGame_LiveSync.json" });
          if (syncRes?.autoCachedKits?.length) await refreshState({ reloadCatalog: false, force: true });
        } else {
          const res = await bridge.importBuildJsonData(capturedData, { filename: "InGame_Capture.json", append: false });
          if (res?.autoCachedKits?.length) await refreshState({ reloadCatalog: false, force: true });
          const cachedNote = res?.autoCachedKits?.length
            ? ` (auto-cached ${res.autoCachedKits.map((k) => k.kitName || k.kitId).join(", ")})`
            : "";
          bridge.showNotice?.(`Imported ${res.imported} live piece(s) from game${cachedNote}`);
        }
        await activateWorkspaceView("builder");
      } catch (err) {
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    };
    managerBody.querySelector("#hub-imp-live-replace")?.addEventListener("click", () => runHubLiveCapture(false));
    managerBody.querySelector("#hub-imp-live-sync")?.addEventListener("click", () => runHubLiveCapture(true));

    managerBody.querySelector("#hub-imp-build-json")?.addEventListener("click", async () => {
      await activateWorkspaceView("builder");
      document.getElementById("file-input")?.click();
    });
    managerBody.querySelector("#hub-imp-open-project")?.addEventListener("click", async () => {
      try {
        const res = await api.openProjectDialog?.();
        if (res && !res.canceled && res.data) {
          if (res.data.schema === "rsdwtools.buildings.v1") {
            await bridge.importBuildJsonData(res.data, { filename: res.filePath.split(/[\\/]/).pop(), append: false });
          } else {
            await bridge.openProjectDocument(res.data, { confirm: false });
          }
          bridge.focusCamera?.([]);
          await activateWorkspaceView("builder");
          bridge.showNotice?.(`Opened ${res.filePath.split(/[\\/]/).pop()}`);
        }
      } catch (err) {
        const fb = managerBody.querySelector("#hub-imp-feedback");
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    });
    managerBody.querySelector("#hub-imp-mod-source")?.addEventListener("click", () => openManager("import"));
    managerBody.querySelector("#hub-imp-scan-game")?.addEventListener("click", () => openManager("game"));
    managerBody.querySelector("#hub-imp-open-home")?.addEventListener("click", () => {
      closeManager();
      homeHub?.openHome();
    });
    managerBody.querySelector("#hub-imp-preset-zip")?.addEventListener("click", async () => {
      const fb = managerBody.querySelector("#hub-imp-feedback");
      try {
        const res = await api.importPresetDialog?.();
        if (res && !res.canceled && res.preset) {
          closeManager();
          await homeHub?.refresh?.();
          homeHub?.openHome();
          bridge.showNotice?.(`Imported preset "${res.preset.name}"`);
        }
      } catch (err) {
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    });
    managerBody.querySelector("#hub-imp-reference")?.addEventListener("click", async () => {
      await activateWorkspaceView("builder");
      document.getElementById("reference-file-input")?.click();
    });
  }

  function renderDiffHtml(diff) {
    if (!diff) return "";
    const s = diff.summary;
    const rows = [
      ...diff.added.map((x) => `<div class="rsdw-diff-item rsdw-diff-item--add"><span>+ ${escapeHtml(x.display_name)}</span><span>${escapeHtml(x.asset_kind)}</span></div>`),
      ...diff.modified.map((x) => `<div class="rsdw-diff-item rsdw-diff-item--mod"><span>~ ${escapeHtml(x.display_name)}</span><span>Updated</span></div>`),
      ...diff.removed.map((x) => `<div class="rsdw-diff-item rsdw-diff-item--rem"><span>- ${escapeHtml(x.display_name)}</span><span>Removed</span></div>`),
    ];
    return `
      <div class="rsdw-diff-box">
        <div class="rsdw-card__row">
          <strong>${diff.isUpdate ? `Diff Preview for "${escapeHtml(diff.kitName)}"` : `New Kit Preview: "${escapeHtml(diff.kitName)}"`}</strong>
          <div class="rsdw-diff-pills">
            <span class="rsdw-diff-pill rsdw-diff-pill--add">+${s.added} Added</span>
            <span class="rsdw-diff-pill rsdw-diff-pill--mod">~${s.modified} Updated</span>
            <span class="rsdw-diff-pill rsdw-diff-pill--same">=${s.unchanged} Unchanged</span>
            <span class="rsdw-diff-pill rsdw-diff-pill--rem">-${s.removed} Removed</span>
          </div>
        </div>
        ${rows.length ? `<div class="rsdw-diff-list">${rows.join("")}</div>` : `<div class="rsdw-muted">All ${s.unchanged} pieces match what is already stored in AppData.</div>`}
      </div>
    `;
  }

  function getKitArtworkUrl(kit) {
    if (kit.nexus?.pictureUrl) return kit.nexus.pictureUrl;
    if (kit.curseforge?.logoUrl) return kit.curseforge.logoUrl;
    if (kit.cover_url) return kit.cover_url;
    const targets = bridge.getCatalog?.()?.targets || [];
    const hit = targets.find((t) => t.mod_kit_id === kit.kit_id && t.mod_icon_url);
    return hit?.mod_icon_url || "";
  }

  function kitInitials(name) {
    const words = String(name || "MK").replace(/[^a-zA-Z0-9\s]+/g, " ").trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return (words[0] || "MK").slice(0, 2).toUpperCase();
  }

  function renderKitsTab() {
    const qSpec = parseSmartImportQuery(kitsSearch);
    const filteredKits = installedKits.filter((kit) => {
      if (!kitsSearch.trim()) return true;
      const author = String(kit.author || kit.nexus?.author || kit.curseforge?.author || "unknown author").toLowerCase();
      const hay = [
        kit.kit_name,
        kit.kit_id,
        kit.version,
        author,
        kit.description,
        kit.source_path,
        kit.is_dropin_zip ? "dropin zip" : "extracted",
        kit.enabled ? "enabled active" : "disabled",
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      for (const a of qSpec.authors) if (!author.includes(a)) return false;
      for (const p of qSpec.phrases) if (!hay.includes(p)) return false;
      for (const t of qSpec.terms) if (!hay.includes(t)) return false;
      for (const ex of qSpec.exclude) if (hay.includes(ex)) return false;
      return true;
    });

    const renderKitCard = (kit) => {
      const ld = kit.last_diff;
      const diffBadge = ld ? `+${ld.added} / ~${ld.modified} / -${ld.removed}` : "";
      const nx = kit.nexus || null;
      const isDropIn = Boolean(kit.is_dropin_zip);
      const author = String(kit.author || nx?.author || kit.curseforge?.author || "").trim();
      const artUrl = getKitArtworkUrl(kit);
      const isIconArt = artUrl && !nx?.pictureUrl && !kit.curseforge?.logoUrl;
      const cf =
        kit.curseforge ||
        (kit.curseforge_url || kit.curseforge_project_id || kit.curseforge_slug
          ? { projectId: kit.curseforge_project_id, slug: kit.curseforge_slug, url: kit.curseforge_url }
          : null);
      const nxBadgeHtml = nx?.url
        ? `<button type="button" class="rsdw-nx-badge" data-kit-open-url="${escapeHtml(nx.url)}" title="Open ${escapeHtml(nx.name || kit.kit_name)} on Nexus Mods (#${nx.modId || ""})">
             ${nx.pictureUrl ? `<img src="${escapeHtml(nx.pictureUrl)}" alt="Nexus" />` : `<span class="rsdw-nx-badge__n">N</span>`}
             <span>${nx.modId ? `#${nx.modId}` : "Nexus"} &#8599;</span>
           </button>`
        : "";
      const cfBadgeHtml = cf?.url
        ? `<button type="button" class="rsdw-cf-badge" data-kit-open-url="${escapeHtml(cf.url)}" title="Open ${escapeHtml(cf.name || kit.kit_name)} on CurseForge${cf.projectId ? ` (#${cf.projectId})` : ""}">
             <span class="rsdw-cf-badge__c">CF</span>
             <span>${cf.projectId ? `#${cf.projectId}` : cf.slug || "CurseForge"} &#8599;</span>
           </button>`
        : "";
      const isInheritedMain = Boolean(kit.read_only_inherited || kit.profile_scope === "main_inherited");
      const isSandboxKit = kit.profile_scope === "sandbox";
      const scopeBadgeHtml = isInheritedMain
        ? `<span class="rsdw-source-tag rsdw-source-tag--base" title="Inherited read-only from Main Workspace for compatibility testing">Main (RO)</span>`
        : isSandboxKit
          ? `<span class="rsdw-source-tag rsdw-source-tag--paks" title="${kit.overrides_main_kit ? "Sandbox test kit overriding Main kit of same ID" : "Isolated inside active Testing Sandbox"}">${kit.overrides_main_kit ? "Overrides Main" : "Sandbox"}</span>`
          : "";
      const dropInBadgeHtml = isDropIn
        ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema" title="Loaded directly from ${escapeHtml(kit.zip_path || "")}">Drop-In</span>`
        : "";

      const kitMenuDots = `<svg class="rsdw-ico rsdw-ico--sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18" cy="12" r="1.5" fill="currentColor"/></svg>`;
      const renderKitOverflowMenu = () => `
        <details class="rsdw-card-more">
          <summary class="rsdw-btn rsdw-btn--sm" title="More kit actions" aria-label="More kit actions">${kitMenuDots}</summary>
          <div class="rsdw-card-more__menu" role="menu">
            <button type="button" data-kit-highlight="${escapeHtml(kit.kit_id)}">Highlight in 3D</button>
            ${
              !isInheritedMain && !isDropIn
                ? `<button type="button" data-kit-update="${escapeHtml(kit.kit_id)}">Update from Archive…</button>
                   <button type="button" data-kit-export="${escapeHtml(kit.kit_id)}">Export .rsdwbuilder.zip</button>`
                : ""
            }
            ${!isInheritedMain ? `<button type="button" data-kit-link-nexus="${escapeHtml(kit.kit_id)}">${nx?.url || cf?.url ? "Manage Nexus / CF Links" : "Link Nexus / CurseForge"}</button>` : ""}
            ${!isInheritedMain ? `<div class="desktop-menu-divider"></div><button type="button" class="is-danger" data-kit-remove="${escapeHtml(kit.kit_id)}">Remove Kit</button>` : ""}
          </div>
        </details>`;

      if (kitsViewMode === "placard") {
        return `
          <article class="rsdw-kit-placard ${kit.enabled ? "" : "is-disabled"}" data-kit-id="${escapeHtml(kit.kit_id)}">
            <div class="rsdw-kit-placard__art ${isIconArt ? "is-icon" : ""}">
              ${
                artUrl
                  ? `<img src="${escapeHtml(artUrl)}" alt="${escapeHtml(kit.kit_name)}" loading="lazy" />`
                  : `<div class="rsdw-kit-placard__placeholder"><span>${escapeHtml(kitInitials(kit.kit_name))}</span></div>`
              }
              <div class="rsdw-kit-placard__art-top">
                <div class="rsdw-btn-row" style="gap:4px;">
                  <span class="rsdw-kit-placard__pill">v${escapeHtml(kit.version || "1.0.0")}</span>
                  ${scopeBadgeHtml}
                  ${dropInBadgeHtml}
                </div>
                ${
                  isInheritedMain
                    ? `<span class="rsdw-kit-placard__pill">Read-Only</span>`
                    : `<label class="rsdw-kit-placard__toggle" title="Enable or disable this kit in Builder">
                         <input type="checkbox" data-kit-toggle="${escapeHtml(kit.kit_id)}" ${kit.enabled ? "checked" : ""} />
                         <span>${kit.enabled ? "On" : "Off"}</span>
                       </label>`
                }
              </div>
              <div class="rsdw-kit-placard__art-bot">
                <span class="rsdw-kit-placard__count">${Number(kit.piece_count || 0).toLocaleString()} pieces</span>
                ${nxBadgeHtml}${cfBadgeHtml}
              </div>
            </div>
            <div class="rsdw-kit-placard__body">
              <div class="rsdw-kit-placard__head">
                <h3 class="rsdw-kit-placard__title" title="${escapeHtml(kit.kit_name)}">${escapeHtml(kit.kit_name)}</h3>
                <div class="rsdw-kit-placard__author">${author ? `by ${escapeHtml(author)}` : `<span class="rsdw-muted">Local Mod Kit</span>`}${diffBadge ? ` &bull; ${escapeHtml(diffBadge)}` : ""}</div>
              </div>
              <div class="rsdw-kit-placard__actions">
                <div class="rsdw-kit-placard__actions-left">
                  <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-kit-browse="${escapeHtml(kit.kit_name)}">Catalog</button>
                  ${
                    isInheritedMain
                      ? ""
                      : isDropIn
                        ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-kit-reveal="${escapeHtml(kit.zip_path || "")}">Show ZIP</button>`
                        : isSandboxKit
                          ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--success" data-kit-promote="${escapeHtml(kit.kit_id)}" title="Promote this validated sandbox kit to Main Workspace">Promote</button>`
                          : `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--emerald" data-kit-sync="${escapeHtml(kit.kit_id)}" title="Sync from game PakTrio">Sync</button>`
                  }
                </div>
                ${renderKitOverflowMenu()}
              </div>
            </div>
          </article>
        `;
      }

      // Horizontal compact row layout (clean primary actions + overflow menu)
      return `
        <div class="rsdw-kit-card rsdw-kit-row ${kit.enabled ? "" : "is-disabled"}" data-kit-id="${escapeHtml(kit.kit_id)}">
          <div class="rsdw-kit-row__thumb ${isIconArt ? "is-icon" : ""}">
            ${
              artUrl
                ? `<img src="${escapeHtml(artUrl)}" alt="${escapeHtml(kit.kit_name)}" loading="lazy" />`
                : `<span>${escapeHtml(kitInitials(kit.kit_name))}</span>`
            }
          </div>
          <div class="rsdw-kit-row__main">
            <div class="rsdw-btn-row" style="gap:6px;margin-bottom:2px;flex-wrap:wrap;">
              <h3>${escapeHtml(kit.kit_name)} <span class="rsdw-muted">v${escapeHtml(kit.version || "1.0.0")}</span></h3>
              ${author ? `<span class="rsdw-kit-row__author">by ${escapeHtml(author)}</span>` : ""}
              ${dropInBadgeHtml}
              ${nxBadgeHtml}
              ${cfBadgeHtml}
            </div>
            <div class="rsdw-muted" style="font-size:0.75rem;">
              ${Number(kit.piece_count || 0).toLocaleString()} pieces &bull; <span class="rsdw-mono">${escapeHtml(kit.kit_id)}</span>
              ${diffBadge ? ` &bull; Last sync: ${escapeHtml(diffBadge)}` : isDropIn ? ` &bull; Direct-mounted` : ""}
            </div>
          </div>
          <div class="rsdw-btn-row rsdw-kit-row__actions">
            ${
              isInheritedMain
                ? `<span class="rsdw-source-tag rsdw-source-tag--base">Read-Only</span>`
                : `<label class="mod-filter-toggle">
                     <input type="checkbox" data-kit-toggle="${escapeHtml(kit.kit_id)}" ${kit.enabled ? "checked" : ""} />
                     <span>On</span>
                   </label>`
            }
            <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-kit-browse="${escapeHtml(kit.kit_name)}">Catalog</button>
            ${
              isInheritedMain
                ? ""
                : isDropIn
                  ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-kit-reveal="${escapeHtml(kit.zip_path || "")}" title="Show .rsdwbuilder.zip in Explorer">Show ZIP</button>`
                  : `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--emerald" data-kit-sync="${escapeHtml(kit.kit_id)}" title="Auto-find PakTrio &amp; sync">Sync</button>`
            }
            ${renderKitOverflowMenu()}
          </div>
        </div>
      `;
    };

    const kitsHtml = filteredKits.length
      ? filteredKits.map(renderKitCard).join("")
      : installedKits.length
      ? `<div class="rsdw-card" style="text-align:center;padding:20px;">
           <p class="rsdw-muted" style="margin:0 0 8px;">No installed kits match "${escapeHtml(kitsSearch)}".</p>
           <button type="button" id="kits-clear-search" class="rsdw-btn rsdw-btn--sm">Clear Search</button>
         </div>`
      : `<div class="rsdw-card">
          <h3>No Mod Kits Installed Yet</h3>
          <p class="rsdw-muted">Scan your local RuneScape: Dragonwilds game directory (<code>Content/Paks</code> &amp; <code>RuneSchema</code> mods with internal <code>/paks</code>), or import a <code>.pak</code>/<code>.utoc</code>/<code>.zip</code>/3D model folder.</p>
          <div class="rsdw-btn-row">
            <button type="button" id="empty-goto-game" class="rsdw-btn rsdw-btn--primary">Scan Game &amp; Paks</button>
            <button type="button" id="empty-goto-import" class="rsdw-btn">Import Archive / Folder</button>
          </div>
        </div>`;

    const supportPacksHtml = (supportPacks || [])
      .map((sp) => {
        const isBusy = supportPackBusyId === sp.id;
        const sizeMb = sp.builderZip?.sizeBytes ? `${(sp.builderZip.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : "4.7 MB";
        const modderMb = sp.modderZip?.sizeBytes ? `${(sp.modderZip.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : "9.7 MB";
        return `
          <div class="rsdw-card rsdw-support-pak-card">
            <div class="rsdw-card__row">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong>${escapeHtml(sp.name)}</strong>
                  <span class="rsdw-source-tag ${sp.installed ? "rsdw-source-tag--runeschema" : ""}">${sp.installed ? "Installed ✓" : "Optional GitHub Pak"}</span>
                  <span class="rsdw-muted" style="font-size:0.75rem;">v${escapeHtml(sp.version)} &bull; ${Number(sp.pieceCount || 0)} smooth-gray pieces &bull; ${sizeMb}</span>
                </div>
                <div class="rsdw-muted" style="font-size:0.77rem;margin-top:4px;">${escapeHtml(sp.description)}</div>
              </div>
              <div class="rsdw-btn-row" style="flex-shrink:0;">
                ${
                  sp.installed
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-sp-carve="${escapeHtml(sp.id)}">Carve in Prop Builder</button>
                       <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-browse="${escapeHtml(sp.kit_id)}">Browse in Builder</button>
                       <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-sp-remove="${escapeHtml(sp.id)}" ${isBusy ? "disabled" : ""}>Remove</button>`
                    : `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-sp-install="${escapeHtml(sp.id)}" ${isBusy ? "disabled" : ""}>${isBusy ? "Downloading..." : `Download & Install (${sizeMb})`}</button>`
                }
                <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-modder-zip="${escapeHtml(sp.id)}" ${isBusy ? "disabled" : ""} title="Download full Blender & UE 5.6 .glb + .obj + MEASUREMENTS.md archive (${modderMb})">Blender/UE5 .zip</button>
                <button type="button" class="rsdw-btn rsdw-btn--sm" data-sp-measurements="${escapeHtml(sp.id)}" title="View exact Dragonwilds piece measurements & pivot table">Measurements (.md)</button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const measurementsDrawerHtml = supportPackMeasurementsView
      ? `<div class="rsdw-card" style="margin-bottom:10px;">
           <div class="rsdw-card__row" style="margin-bottom:8px;">
             <div>
               <strong>MEASUREMENTS.md — Dragonwilds Modular Grid &amp; Piece Bounds</strong>
               <span class="rsdw-muted" style="margin-left:8px;font-size:0.75rem;">Exact UE5 cm &amp; Blender m dimensions + snap counts</span>
             </div>
             <div class="rsdw-btn-row">
               <button type="button" id="sp-md-copy" class="rsdw-btn rsdw-btn--sm">Copy Markdown</button>
               ${supportPackMeasurementsView.webUrl ? `<button type="button" id="sp-md-github" class="rsdw-btn rsdw-btn--sm">View on GitHub</button>` : ""}
               <button type="button" id="sp-md-close" class="rsdw-btn rsdw-btn--sm">Close</button>
             </div>
           </div>
           <pre class="rsdw-mono" style="max-height:280px;overflow:auto;padding:10px;border-radius:6px;background:rgba(0,0,0,0.28);font-size:0.72rem;line-height:1.45;white-space:pre;">${escapeHtml(supportPackMeasurementsView.markdown || "")}</pre>
         </div>`
      : "";

    managerBody.innerHTML = `
      <div class="rsdw-card__row">
        <div>
          <div class="rsdw-muted">AppData Mods: <span class="rsdw-mono">${escapeHtml(appInfo?.storage?.appDataRoot || "")}\\mods</span></div>
          <div class="rsdw-muted" style="font-size:0.75rem;margin-top:2px;">Drop-In Support: Any <code>*.rsdwbuilder.zip</code> in AppData, <code>builder-mods</code>, <code>RuneSchema/mods/*</code>, or <code>Content/Paks/~mods</code> loads directly with zero importing!</div>
        </div>
        <div class="rsdw-btn-row">
          <button type="button" id="kits-open-folder" class="rsdw-btn rsdw-btn--sm">Open Mods Folder</button>
          ${installedKits.some((k) => !k.is_dropin_zip) ? `<button type="button" id="kits-sync-all" class="rsdw-btn rsdw-btn--sm rsdw-btn--emerald" title="Find live PakTrios in your installed game directory and sync all installed kits">Sync All Kits</button>` : ""}
          <button type="button" id="kits-scan-game" class="rsdw-btn rsdw-btn--sm">Scan Game &amp; Paks</button>
          <button type="button" id="kits-add-new" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">+ Import / Update</button>
        </div>
      </div>
      ${supportPackNotice ? `<div class="rsdw-notice" style="margin:8px 0;">${escapeHtml(supportPackNotice)}</div>` : ""}
      ${supportPacksHtml ? `<div style="margin:10px 0 8px;"><div class="rsdw-muted" style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">Optional Support Packs (GitHub)</div>${supportPacksHtml}</div>` : ""}
      ${measurementsDrawerHtml}
      <div id="kits-nexus-drawer"></div>
      <div class="rsdw-kits-view-bar">
        <div class="rsdw-imp-search-wrap" style="max-width:340px;">
          <input id="kits-search-input" class="rsdw-scanner-search rsdw-imp-search-input" type="search" value="${escapeHtml(kitsSearch)}" placeholder='Search installed kits, "phrase", author:name...' />
        </div>
        <div class="rsdw-btn-row" style="gap:6px;">
          <span class="rsdw-muted" style="font-size:0.74rem;">${filteredKits.length} of ${installedKits.length} kit${installedKits.length === 1 ? "" : "s"}</span>
          <div class="rsdw-view-seg" role="group" aria-label="Installed Mod Kits View Style">
            <button type="button" id="kits-view-horizontal" class="${kitsViewMode === "horizontal" ? "is-active" : ""}" title="Compact Horizontal Rows">Horizontal</button>
            <button type="button" id="kits-view-placard" class="${kitsViewMode === "placard" ? "is-active" : ""}" title="Visual Mod Placard Cards with Cover Art &amp; Author">Mod Placard</button>
          </div>
        </div>
      </div>
      <div class="${kitsViewMode === "placard" && filteredKits.length ? "rsdw-kit-grid" : "rsdw-kit-list"}">${kitsHtml}</div>
    `;

    managerBody.querySelectorAll(".rsdw-card-more__menu button").forEach((b) => {
      b.addEventListener("click", () => {
        const det = b.closest("details");
        if (det) det.open = false;
      });
    });
    managerBody.querySelectorAll("details.rsdw-card-more").forEach((det) => {
      det.addEventListener("toggle", () => {
        if (!det.open) return;
        managerBody.querySelectorAll("details.rsdw-card-more[open]").forEach((other) => {
          if (other !== det) other.open = false;
        });
      });
    });
    managerBody.querySelector("#kits-view-horizontal")?.addEventListener("click", () => {
      kitsViewMode = "horizontal";
      try { localStorage.setItem("rsdw_kits_view_mode", "horizontal"); } catch {}
      renderKitsTab();
    });
    managerBody.querySelector("#kits-view-placard")?.addEventListener("click", () => {
      kitsViewMode = "placard";
      try { localStorage.setItem("rsdw_kits_view_mode", "placard"); } catch {}
      renderKitsTab();
    });
    managerBody.querySelector("#kits-clear-search")?.addEventListener("click", () => {
      kitsSearch = "";
      renderKitsTab();
    });
    const kitsSearchInput = managerBody.querySelector("#kits-search-input");
    kitsSearchInput?.addEventListener("input", () => {
      kitsSearch = kitsSearchInput.value;
      renderKitsTab();
      const refocus = managerBody.querySelector("#kits-search-input");
      if (refocus) {
        refocus.focus();
        refocus.setSelectionRange(kitsSearch.length, kitsSearch.length);
      }
    });

    managerBody.querySelector("#sp-md-close")?.addEventListener("click", () => {
      supportPackMeasurementsView = null;
      renderKitsTab();
    });
    managerBody.querySelector("#sp-md-copy")?.addEventListener("click", () => {
      navigator.clipboard?.writeText?.(supportPackMeasurementsView?.markdown || "").catch(() => {});
      bridge.showNotice?.("Copied MEASUREMENTS.md to clipboard");
    });
    managerBody.querySelector("#sp-md-github")?.addEventListener("click", () => {
      if (supportPackMeasurementsView?.webUrl) api.openExternalUrl?.(supportPackMeasurementsView.webUrl);
    });
    for (const btn of managerBody.querySelectorAll("[data-sp-install]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.spInstall;
        supportPackBusyId = id;
        supportPackNotice = "Downloading & installing Optional Support Pack...";
        renderKitsTab();
        try {
          const res = await api.installSupportPack(id);
          supportPackNotice = `Installed ${res.name} (${res.pieceCount} pieces from ${res.source === "local" ? "local support-paks" : "GitHub"}). Ready in Builder & Prop Builder!`;
          await refreshState({ reloadCatalog: true, force: true });
          bridge.showNotice?.(`Installed ${res.name} (${res.pieceCount} pieces)`);
        } catch (err) {
          supportPackNotice = `Install failed: ${err?.message || err}`;
        } finally {
          supportPackBusyId = "";
          renderKitsTab();
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-sp-remove]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.spRemove;
        supportPackBusyId = id;
        renderKitsTab();
        try {
          await api.removeSupportPack(id);
          supportPackNotice = "Removed optional Builder's Resource pack from Builder Mods.";
          await refreshState({ reloadCatalog: true, force: true });
          bridge.showNotice?.("Removed optional support pack");
        } catch (err) {
          supportPackNotice = `Remove failed: ${err?.message || err}`;
        } finally {
          supportPackBusyId = "";
          renderKitsTab();
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-sp-modder-zip]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.spModderZip;
        supportPackBusyId = id;
        renderKitsTab();
        try {
          const res = await api.saveSupportPackModderZip(id);
          if (!res?.canceled) {
            supportPackNotice = `Saved Blender/UE5 resource pack to ${res.savedPath}`;
            bridge.showNotice?.("Saved Builder's Resource Modder ZIP");
          }
        } catch (err) {
          supportPackNotice = `Save failed: ${err?.message || err}`;
        } finally {
          supportPackBusyId = "";
          renderKitsTab();
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-sp-measurements]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.spMeasurements;
        try {
          const res = await api.readSupportPackMeasurements(id);
          if (res?.ok && res.markdown) {
            supportPackMeasurementsView = res;
            renderKitsTab();
          } else if (res?.webUrl) {
            api.openExternalUrl?.(res.webUrl);
          }
        } catch (err) {
          supportPackNotice = `Could not load MEASUREMENTS.md: ${err?.message || err}`;
          renderKitsTab();
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-sp-browse]")) {
      btn.addEventListener("click", async () => {
        await activateWorkspaceView("builder");
        bridge.selectModCategory?.(btn.dataset.spBrowse);
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-sp-carve]")) {
      btn.addEventListener("click", () => {
        closeManager();
        homeHub.closeHome();
        document.getElementById("desktop-nav-prop-builder")?.click();
        setTimeout(() => window.__RSDW_PROP_BUILDER_OPEN_TEMPLATES__?.(), 160);
      });
    }

    managerBody.querySelector("#kits-open-folder")?.addEventListener("click", () => api.openModsFolder());
    managerBody.querySelector("#kits-scan-game")?.addEventListener("click", () => openManager("game"));
    managerBody.querySelector("#kits-add-new")?.addEventListener("click", () => openManager("import"));
    managerBody.querySelector("#empty-goto-import")?.addEventListener("click", () => openManager("import"));
    managerBody.querySelector("#empty-goto-game")?.addEventListener("click", () => openManager("game"));

    managerBody.querySelector("#kits-sync-all")?.addEventListener("click", async (evt) => {
      const btn = evt.currentTarget;
      btn.disabled = true;
      btn.textContent = "Syncing...";
      let ok = 0;
      let added = 0;
      let mod = 0;
      let rem = 0;
      const errors = [];
      const syncableKits = installedKits.filter((k) => !k.is_dropin_zip);
      for (const kit of syncableKits) {
        try {
          const res = await api.syncKit(kit.kit_id, false);
          ok += 1;
          added += res?.diff?.summary?.added || 0;
          mod += res?.diff?.summary?.modified || 0;
          rem += res?.diff?.summary?.removed || 0;
        } catch (err) {
          errors.push(`${kit.kit_name}: ${err?.message || err}`);
        }
      }
      await refreshState({ reloadCatalog: true });
      bridge.showNotice?.(
        errors.length
          ? `Synced ${ok}/${syncableKits.length} kits (+${added}, ~${mod}, -${rem}). ${errors[0]}`
          : `Synced ${ok}/${syncableKits.length} kits from game PakTrios (+${added} added, ~${mod} updated, -${rem} removed)`
      );
    });

    for (const cb of managerBody.querySelectorAll("[data-kit-toggle]")) {
      cb.addEventListener("change", async () => {
        await api.setKitEnabled(cb.dataset.kitToggle, cb.checked);
        await refreshState({ reloadCatalog: true });
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-browse]")) {
      btn.addEventListener("click", async () => {
        await activateWorkspaceView("builder");
        bridge.selectModCategory?.(btn.dataset.kitBrowse);
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-highlight]")) {
      btn.addEventListener("click", async () => {
        await activateWorkspaceView("builder");
        const mode = `kit:${btn.dataset.kitHighlight}`;
        bridge.setSourceHighlight?.(mode);
        refreshHighlightOptions();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-reveal]")) {
      btn.addEventListener("click", () => api.revealInExplorer?.(btn.dataset.kitReveal));
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-promote]")) {
      btn.addEventListener("click", async () => {
        const kitId = btn.dataset.kitPromote;
        const ok = await api.confirmDialog({
          title: "Promote Kit to Main Workspace",
          message: `Copy tested kit "${kitId}" from this Testing Sandbox into your Main Workspace installed kits?`,
          confirmLabel: "Promote to Main",
          danger: false,
        });
        if (!ok) return;
        try {
          await api.profiles?.promoteKitToMain?.(kitId);
          await refreshState({ reloadCatalog: true, force: true });
          bridge.showNotice?.(`Promoted "${kitId}" to Main Workspace!`);
        } catch (err) {
          bridge.showNotice?.(`Promote failed: ${err?.message || err}`);
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-open-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.kitOpenUrl));
    }

    const nexusDrawer = managerBody.querySelector("#kits-nexus-drawer");
    function openKitNexusLinker(kit) {
      if (!nexusDrawer || !kit) return;
      const curUrl = kit.nexus?.url || (kit.nexus_mod_id ? `https://www.nexusmods.com/runescapedragonwilds/mods/${kit.nexus_mod_id}` : "");
      const curCfUrl = kit.curseforge?.url || kit.curseforge_url || (kit.curseforge_project_id ? String(kit.curseforge_project_id) : "");
      nexusDrawer.innerHTML = `
        <div class="rsdw-card" style="margin:10px 0;">
          <div class="rsdw-card__row" style="margin-bottom:8px;">
            <div>
              <h3>Link Mod Sources (Nexus Mods &amp; Optional CurseForge) — ${escapeHtml(kit.kit_name)}</h3>
              <div class="rsdw-muted">Link Nexus Mods (writes <code>ID.txt</code> &amp; syncs version) and/or optional CurseForge metadata (writes <code>CF_ID.txt</code>).</div>
            </div>
            <button type="button" id="nx-drawer-close" class="rsdw-btn rsdw-btn--sm">Close</button>
          </div>
          <div class="rsdw-muted" style="font-size:0.74rem;font-weight:700;margin-bottom:4px;">Nexus Mods</div>
          <div class="rsdw-btn-row" style="gap:8px;flex-wrap:wrap;">
            <input id="nx-drawer-input" type="text" value="${escapeHtml(curUrl)}" placeholder="Paste Nexus URL, Mod ID (e.g. 123), or search term..." style="flex:1;min-width:240px;" />
            <button type="button" id="nx-drawer-link-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Pull &amp; Link</button>
            <button type="button" id="nx-drawer-auto-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--emerald">Auto-Find</button>
            ${kit.nexus?.url ? `<button type="button" id="nx-drawer-unlink-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger">Unlink</button>` : ""}
          </div>
          <div id="nx-drawer-results" class="rsdw-muted" style="margin-top:8px;"></div>

          <div class="rsdw-divider-top" style="margin-top:10px;padding-top:10px;">
            <div class="rsdw-muted" style="font-size:0.74rem;font-weight:700;margin-bottom:4px;">CurseForge (Optional)</div>
            <div class="rsdw-btn-row" style="gap:8px;flex-wrap:wrap;">
              <input id="cf-drawer-input" type="text" value="${escapeHtml(curCfUrl)}" placeholder="Paste CurseForge URL, slug (e.g. my-mod), or Project ID..." style="flex:1;min-width:240px;" />
              <button type="button" id="cf-drawer-link-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Link CurseForge</button>
              ${kit.curseforge?.url ? `<button type="button" id="cf-drawer-unlink-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger">Unlink CF</button>` : ""}
            </div>
            <div id="cf-drawer-results" class="rsdw-muted" style="margin-top:6px;"></div>
          </div>
        </div>
      `;
      const input = nexusDrawer.querySelector("#nx-drawer-input");
      const resultsEl = nexusDrawer.querySelector("#nx-drawer-results");
      const cfInput = nexusDrawer.querySelector("#cf-drawer-input");
      const cfResultsEl = nexusDrawer.querySelector("#cf-drawer-results");
      nexusDrawer.querySelector("#nx-drawer-close")?.addEventListener("click", () => {
        nexusDrawer.innerHTML = "";
      });

      nexusDrawer.querySelector("#cf-drawer-link-btn")?.addEventListener("click", async () => {
        const val = String(cfInput?.value || "").trim();
        if (!val) return;
        cfResultsEl.textContent = "Resolving & linking CurseForge metadata...";
        try {
          const res = await api.saveKitCurseForgeLink(kit.kit_id, null, { idOrUrlOrSlug: val, forceRefresh: true });
          if (res?.matched) {
            const idNote = res.cfIdPaths?.length ? ` • wrote CF_ID.txt` : "";
            bridge.showNotice?.(`Linked "${kit.kit_name}" to CurseForge (${res.matched.projectId ? `#${res.matched.projectId}` : res.matched.slug || res.matched.url})${idNote}`);
            await refreshState({ reloadCatalog: true });
          } else {
            cfResultsEl.textContent = "Unlinked CurseForge metadata.";
            await refreshState({ reloadCatalog: true });
          }
        } catch (err) {
          cfResultsEl.textContent = `Error: ${err?.message || err}`;
        }
      });
      nexusDrawer.querySelector("#cf-drawer-unlink-btn")?.addEventListener("click", async () => {
        await api.saveKitCurseForgeLink(kit.kit_id, null, { idOrUrlOrSlug: "" });
        bridge.showNotice?.(`Unlinked CurseForge from "${kit.kit_name}".`);
        await refreshState({ reloadCatalog: true });
      });

      async function applySelectedMod(modOrUrl) {
        resultsEl.textContent = "Pulling live Nexus metadata, writing ID.txt & updating version...";
        try {
          const res =
            typeof modOrUrl === "string"
              ? await api.saveKitNexusLink(kit.kit_id, null, { modIdOrUrl: modOrUrl, forceRefresh: true })
              : await api.saveKitNexusLink(kit.kit_id, modOrUrl, { forceRefresh: true });
          if (res?.matched) {
            const verNote = res.version ? ` → v${res.version}` : "";
            const idNote = res.idTxtPaths?.length ? ` • wrote ID.txt (${res.idTxtPaths.length})` : "";
            bridge.showNotice?.(`Linked "${kit.kit_name}" to Nexus #${res.matched.modId}${verNote}${idNote}`);
            nexusDrawer.innerHTML = "";
            await refreshState({ reloadCatalog: true });
          } else {
            resultsEl.textContent = "Unlinked Nexus metadata.";
            await refreshState({ reloadCatalog: true });
          }
        } catch (err) {
          resultsEl.textContent = `Error: ${err?.message || err}`;
        }
      }

      nexusDrawer.querySelector("#nx-drawer-link-btn")?.addEventListener("click", async () => {
        const val = String(input?.value || "").trim();
        if (!val) return;
        if (/^\d+$/.test(val) || /nexusmods\.com\//i.test(val)) {
          await applySelectedMod(val);
        } else {
          resultsEl.textContent = `Searching Nexus Mods for "${val}"...`;
          try {
            const search = await api.searchNexusMods({ query: val, limit: 6, force: true });
            const items = search?.items || [];
            if (!items.length) {
              resultsEl.textContent = `No Nexus Mods found matching "${val}". You can paste the full Nexus URL or numeric Mod ID directly.`;
              return;
            }
            resultsEl.innerHTML = items
              .map(
                (m, idx) => `
                  <div class="rsdw-card__row" style="padding:6px 0;border-top:1px solid var(--border-subtle,rgba(255,255,255,0.08));">
                    <div>
                      <strong>${escapeHtml(m.name)}</strong> <span class="rsdw-muted">v${escapeHtml(m.version || "?")} &bull; #${m.modId} &bull; by ${escapeHtml(m.author || "Unknown")}</span>
                    </div>
                    <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-nx-pick="${idx}">Select</button>
                  </div>
                `
              )
              .join("");
            for (const pickBtn of resultsEl.querySelectorAll("[data-nx-pick]")) {
              pickBtn.addEventListener("click", () => applySelectedMod(items[Number(pickBtn.dataset.nxPick)]));
            }
          } catch (err) {
            resultsEl.textContent = `Search failed: ${err?.message || err}`;
          }
        }
      });

      nexusDrawer.querySelector("#nx-drawer-auto-btn")?.addEventListener("click", async () => {
        resultsEl.textContent = `Auto-resolving "${kit.kit_name}" on Nexus Mods...`;
        try {
          const res = await api.autoResolveKitNexus({
            kitId: kit.kit_id,
            kitName: kit.kit_name,
            author: kit.author,
            force: true,
          });
          if (res?.matched) {
            const verNote = res.version ? ` → v${res.version}` : "";
            const idNote = res.idTxtPaths?.length ? ` • wrote ID.txt (${res.idTxtPaths.length})` : "";
            bridge.showNotice?.(`Linked "${kit.kit_name}" to Nexus #${res.matched.modId}${verNote}${idNote}`);
            nexusDrawer.innerHTML = "";
            await refreshState({ reloadCatalog: true });
          } else {
            resultsEl.textContent = `No automatic Nexus match for "${kit.kit_name}". Paste its Nexus URL or Mod ID above.`;
          }
        } catch (err) {
          resultsEl.textContent = `Auto-find failed: ${err?.message || err}`;
        }
      });

      nexusDrawer.querySelector("#nx-drawer-unlink-btn")?.addEventListener("click", () => applySelectedMod(null));
    }

    for (const btn of managerBody.querySelectorAll("[data-kit-link-nexus]")) {
      btn.addEventListener("click", () => {
        const kit = installedKits.find((k) => k.kit_id === btn.dataset.kitLinkNexus);
        if (kit) openKitNexusLinker(kit);
      });
    }

    for (const btn of managerBody.querySelectorAll("[data-kit-sync]")) {
      btn.addEventListener("click", async () => {
        const kit = installedKits.find((k) => k.kit_id === btn.dataset.kitSync);
        if (!kit) return;
        btn.disabled = true;
        btn.textContent = "Syncing...";
        try {
          const res = await api.syncKit(kit.kit_id, false);
          const s = res?.diff?.summary || { added: 0, modified: 0, removed: 0 };
          await refreshState({ reloadCatalog: true });
          bridge.showNotice?.(
            `Synced "${kit.kit_name}" from game PakTrio (+${s.added} added, ~${s.modified} updated, -${s.removed} removed)`
          );
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "Sync";
          bridge.showNotice?.(err?.message || String(err));
        }
      });
    }

    for (const btn of managerBody.querySelectorAll("[data-kit-update]")) {
      btn.addEventListener("click", async () => {
        const kit = installedKits.find((k) => k.kit_id === btn.dataset.kitUpdate);
        if (kit) {
          let resolvedPath = kit.source_path || "";
          try {
            const resolved = await api.resolveKitSource?.(kit.kit_id, true);
            if (resolved?.found && resolved.inputPath) {
              resolvedPath = resolved.inputPath;
            }
          } catch {}
          pendingImport = {
            inputPath: resolvedPath,
            kitId: kit.kit_id,
            kitName: kit.kit_name,
            version: kit.version || "1.0.0",
            diff: null,
            busy: false,
            progressText: "",
            error: "",
            success: "",
          };
        }
        openManager("import");
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-export]")) {
      btn.addEventListener("click", async () => {
        const res = await api.exportKitZip(btn.dataset.kitExport);
        if (!res?.canceled) {
          bridge.showNotice(`Exported kit (${res.pieceCount} pieces)`);
        }
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-kit-remove]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.kitRemove;
        const ok = api.confirmDialog
          ? await api.confirmDialog({ title: "Remove Mod Kit", message: `Remove mod kit "${id}" and its extracted assets from AppData?`, confirmLabel: "Remove" })
          : true;
        if (!ok) return;
        await api.removeKit(id);
        await refreshState({ reloadCatalog: true });
      });
    }
  }

  function renderImportTab() {
    const existingOptions = [
      `<option value="">(Create new kit or auto-match by name)</option>`,
      ...installedKits.map(
        (k) =>
          `<option value="${escapeHtml(k.kit_id)}" ${pendingImport.kitId === k.kit_id ? "selected" : ""}>Update existing: ${escapeHtml(k.kit_name)} (${k.piece_count} pieces)</option>`
      ),
    ].join("");

    managerBody.innerHTML = `
      <div class="rsdw-card">
        <h3>Select Source to Extract &amp; Diff</h3>
        <p class="rsdw-muted">Supports UE5 archives (<code>.pak</code> / <code>.utoc</code> / <code>.ucas</code>), RuneSchema mod folders (including internal <code>/paks</code>), <code>.zip</code> / <code>.rsdwkit.zip</code> packs, 3D model folders (<code>.glb</code>/<code>.gltf</code>/<code>.fbx</code>/<code>.obj</code>), and FModel / UE4SS JSON dumps.</p>
        <div class="rsdw-btn-row">
          <button type="button" id="imp-pick-file" class="rsdw-btn rsdw-btn--primary" ${pendingImport.busy ? "disabled" : ""}>Browse Archive / Zip / Model...</button>
          <button type="button" id="imp-pick-folder" class="rsdw-btn" ${pendingImport.busy ? "disabled" : ""}>Browse Mod / RuneSchema Folder...</button>
        </div>
        <div class="rsdw-form-grid">
          <label class="rsdw-field rsdw-field--full">
            <span>Selected Source Path</span>
            <input id="imp-path" type="text" value="${escapeHtml(pendingImport.inputPath)}" placeholder="Select a .pak, .utoc, .zip, model file, or mod folder..." />
          </label>
          <label class="rsdw-field">
            <span>Target Kit (for incremental update &amp; diff)</span>
            <select id="imp-kit-select">${existingOptions}</select>
          </label>
          <label class="rsdw-field">
            <span>Kit Display Name</span>
            <input id="imp-kit-name" type="text" value="${escapeHtml(pendingImport.kitName)}" placeholder="Auto-detected from archive/folder" />
          </label>
          <label class="rsdw-field">
            <span>Kit Version (optional)</span>
            <input id="imp-kit-version" type="text" value="${escapeHtml(pendingImport.version)}" placeholder="1.0.0" />
          </label>
          <div class="rsdw-field">
            <span>UE5 Extractor &amp; Mappings</span>
            <div class="rsdw-muted">${appInfo?.extractorAvailable ? "RsdwModExtractor Ready" : "Not built (3D Kits & JSON dumps work)"} &bull; ${appInfo?.usmapPath ? ".usmap loaded" : "No .usmap"}</div>
          </div>
        </div>
        <div class="rsdw-btn-row">
          <button type="button" id="imp-preview-diff" class="rsdw-btn" ${pendingImport.busy || !pendingImport.inputPath ? "disabled" : ""}>Scan &amp; Compare Differences</button>
          <button type="button" id="imp-apply" class="rsdw-btn rsdw-btn--primary" ${pendingImport.busy || !pendingImport.inputPath ? "disabled" : ""}>${pendingImport.diff ? "Apply Diff to AppData" : "Extract &amp; Import to AppData"}</button>
        </div>
        ${pendingImport.busy ? `<div class="rsdw-status-banner" id="import-progress-text">${escapeHtml(pendingImport.progressText || "Extracting & hashing assets...")}</div>` : ""}
        ${pendingImport.busy || pendingImport.stages ? renderImportStagesHtml(pendingImport.stages || createDefaultImportStages()) : ""}
        ${pendingImport.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(pendingImport.error)}</div>` : ""}
        ${pendingImport.success ? `<div class="rsdw-status-banner rsdw-status-banner--ok">${escapeHtml(pendingImport.success)}</div>` : ""}
        ${renderDiffHtml(pendingImport.diff)}
      </div>
    `;

    const pathInput = managerBody.querySelector("#imp-path");
    const kitSelect = managerBody.querySelector("#imp-kit-select");
    const kitNameInput = managerBody.querySelector("#imp-kit-name");
    const kitVersionInput = managerBody.querySelector("#imp-kit-version");

    pathInput?.addEventListener("input", () => {
      pendingImport.inputPath = pathInput.value.trim();
      pendingImport.diff = null;
      managerBody.querySelector("#imp-preview-diff").disabled = !pendingImport.inputPath;
      managerBody.querySelector("#imp-apply").disabled = !pendingImport.inputPath;
    });
    kitSelect?.addEventListener("change", () => {
      pendingImport.kitId = kitSelect.value;
      const found = installedKits.find((k) => k.kit_id === kitSelect.value);
      if (found) {
        pendingImport.kitName = found.kit_name;
        if (kitNameInput) kitNameInput.value = found.kit_name;
      }
      pendingImport.diff = null;
    });
    kitNameInput?.addEventListener("input", () => {
      pendingImport.kitName = kitNameInput.value.trim();
    });
    kitVersionInput?.addEventListener("input", () => {
      pendingImport.version = kitVersionInput.value.trim();
    });

    managerBody.querySelector("#imp-pick-file")?.addEventListener("click", async () => {
      const picked = await api.pickImportSource("file");
      if (picked) {
        pendingImport.inputPath = picked;
        pendingImport.diff = null;
        pendingImport.error = "";
        pendingImport.success = "";
        renderImportTab();
      }
    });
    managerBody.querySelector("#imp-pick-folder")?.addEventListener("click", async () => {
      const picked = await api.pickImportSource("folder");
      if (picked) {
        pendingImport.inputPath = picked;
        pendingImport.diff = null;
        pendingImport.error = "";
        pendingImport.success = "";
        renderImportTab();
      }
    });

    async function runImport(dryRun) {
      pendingImport.busy = true;
      pendingImport.error = "";
      pendingImport.success = "";
      pendingImport.stages = createDefaultImportStages();
      pendingImport.progressText = dryRun ? "Scanning & comparing differences..." : "Extracting & writing to AppData...";
      renderImportTab();
      try {
        const opts = {
          inputPath: pendingImport.inputPath,
          kitId: pendingImport.kitId,
          kitName: pendingImport.kitName,
          version: pendingImport.version,
        };
        const res = dryRun ? await api.previewModImport(opts) : await api.applyModImport(opts);
        pendingImport.diff = res.diff;
        if (res.scanSummary?.stages) pendingImport.stages = res.scanSummary.stages;
        const secStr = res.elapsedMs ? ` in ${(res.elapsedMs / 1000).toFixed(1)}s` : "";
        if (res.skippedUnchanged) {
          pendingImport.success = `"${res.diff.kitName}" is already up to date (skipped in ${res.elapsedMs || 0}ms).`;
        } else if (res.applied) {
          const s = res.diff.summary;
          pendingImport.success = `Saved "${res.diff.kitName}" to AppData (+${s.added} added, ~${s.modified} updated, =${s.unchanged} unchanged, -${s.removed} removed)${secStr}.`;
          await refreshState({ reloadCatalog: true });
          bridge.showNotice(`Imported ${res.diff.kitName} (+${s.added} / ~${s.modified} / -${s.removed})${secStr}`);
        }
      } catch (err) {
        pendingImport.error = err?.message || String(err);
      } finally {
        pendingImport.busy = false;
        renderImportTab();
      }
    }

    managerBody.querySelector("#imp-preview-diff")?.addEventListener("click", () => runImport(true));
    managerBody.querySelector("#imp-apply")?.addEventListener("click", () => runImport(false));
  }

  function parseSmartImportQuery(rawQuery) {
    const text = String(rawQuery || "").trim();
    const spec = {
      phrases: [],
      terms: [],
      authors: [],
      exclude: [],
      status: "",
    };
    if (!text) return spec;
    // Tokenize supporting optional leading -, key:value / key:"quoted phrase", @author, and "quoted phrase"
    const re = /(-)?(?:(author|by|status|is):(?:"([^"]+)"|(\S+))|@(?:"([^"]+)"|(\S+))|"([^"]+)"|(\S+))/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      const neg = Boolean(m[1]);
      const key = (m[2] || "").toLowerCase();
      const keyVal = (m[3] || m[4] || "").trim().toLowerCase();
      const atVal = (m[5] || m[6] || "").trim().toLowerCase();
      const phrase = (m[7] || "").trim().toLowerCase();
      const word = (m[8] || "").trim().toLowerCase();

      if (key === "author" || key === "by") {
        if (keyVal) (neg ? spec.exclude : spec.authors).push(keyVal);
      } else if (key === "status" || key === "is") {
        if (keyVal === "new" || keyVal === "unimported") spec.status = "unimported";
        else if (keyVal === "imported" || keyVal === "installed") spec.status = "imported";
      } else if (atVal) {
        (neg ? spec.exclude : spec.authors).push(atVal);
      } else if (phrase) {
        (neg ? spec.exclude : spec.phrases).push(phrase);
      } else if (word) {
        (neg ? spec.exclude : spec.terms).push(word);
      }
    }
    return spec;
  }

  function normalizeMatchToken(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/_p$/i, "")
      .replace(/[^a-z0-9]+/g, "");
  }

  function findMatchingInstalledKit(entry) {
    const pathLower = String(entry.inputPath || "").toLowerCase();
    const parentLower = String(entry.parentModDir || "").toLowerCase();
    const entryTokens = new Set(
      [entry.displayName, entry.name, entry.modName]
        .map(normalizeMatchToken)
        .filter((t) => t.length >= 3)
    );
    for (const k of installedKits || []) {
      const srcLower = String(k.source_path || "").toLowerCase();
      const kParentLower = String(k.parent_mod_dir || "").toLowerCase();
      if (pathLower && srcLower && (srcLower === pathLower || (parentLower && kParentLower && kParentLower === parentLower))) {
        return k;
      }
      const kTok = normalizeMatchToken(k.kit_name);
      const idTok = normalizeMatchToken(k.kit_id);
      if (entryTokens.has(kTok) || entryTokens.has(idTok)) return k;
    }
    return null;
  }

  function entrySelectionKey(entry) {
    return `${entry.bucket || "mod"}::${String(entry.inputPath || entry.id || entry.name).toLowerCase()}`;
  }

  function renderGameTab() {
    if (selectedInstallIndex >= detectedInstalls.length) selectedInstallIndex = 0;
    const primary = detectedInstalls[selectedInstallIndex] || null;
    const runeSchemaMods = (primary?.runeSchemaMods || []).map((m) => ({ ...m, bucket: "runeschema", includeVanilla: false }));
    const ue4ssMods = (primary?.ue4ssInternalPakMods || []).map((m) => ({ ...m, bucket: "ue4ss", includeVanilla: false }));
    // Native Paks tab: STRICTLY Content/Paks (~mods, LogicMods, Mods, subfolders) — NEVER UE4SS!
    const nativePakMods = (primary?.traditionalMods || []).map((m) => ({ ...m, bucket: "paks", includeVanilla: false }));
    const baseGamePaks = (primary?.baseGamePaks || [])
      .filter((p) => p.name.toLowerCase() !== "global")
      .map((m) => ({ ...m, bucket: "base", includeVanilla: true }));
    const builderModEntries = (builderModsInfo?.scan?.items || []).map((m) => ({
      ...m,
      bucket: "builder",
      includeVanilla: false,
    }));

    // Parent-folder grouped "All Mods" list (RuneSchema mod folders + UE4SS mod folders + Native Paks + Builder Mods)
    const allGroupedMods = [
      ...builderModEntries,
      ...runeSchemaMods,
      ...ue4ssMods,
      ...nativePakMods,
    ];

    const buildingKitEntries = [
      ...builderModEntries.filter((m) => !m.isDropInZip),
      ...runeSchemaMods.filter((m) => m.hasBuildings),
      ...nativePakMods,
    ];

    if (scannerFilter === "trios") scannerFilter = "all";

    let sourceList = [];
    if (scannerFilter === "all") {
      sourceList = allGroupedMods;
    } else if (scannerFilter === "kits") {
      sourceList = buildingKitEntries;
    } else if (scannerFilter === "runeschema") {
      sourceList = runeSchemaMods;
    } else if (scannerFilter === "ue4ss") {
      sourceList = ue4ssMods;
    } else if (scannerFilter === "paks") {
      sourceList = nativePakMods;
    } else if (scannerFilter === "builder") {
      sourceList = builderModEntries;
    } else if (scannerFilter === "base") {
      sourceList = baseGamePaks;
    }

    // Enrich each entry with installed kit match, author (from mod.json or linked Nexus kit), version, and selection key
    const enrichedList = sourceList.map((entry) => {
      const matchedKit = findMatchingInstalledKit(entry);
      const author =
        String(entry.author || matchedKit?.author || matchedKit?.nexus?.author || "").trim() ||
        (entry.includeVanilla ? "Jagex (Base Game)" : "");
      const version = String(entry.version || matchedKit?.version || "").trim();
      const description = String(entry.description || matchedKit?.description || "").trim();
      const isImported = Boolean(matchedKit || entry.isDropInZip);
      const selKey = entrySelectionKey(entry);
      const fileNames = (entry.files || []).map((f) => f.split(/[\\/]/).pop()).join(" ");
      const searchable = [
        entry.displayName,
        entry.name,
        entry.modName,
        author,
        version,
        description,
        entry.sourceLabel,
        entry.trioBadge,
        fileNames,
        entry.inputPath,
        isImported ? "imported installed" : "new unimported",
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return {
        ...entry,
        matchedKit,
        resolvedAuthor: author,
        resolvedVersion: version,
        resolvedDescription: description,
        isImported,
        selKey,
        searchable,
      };
    });

    // Collect unique authors from current source tab for the Author dropdown
    const authorCounts = new Map();
    for (const e of enrichedList) {
      const a = e.resolvedAuthor || "Unknown Author";
      authorCounts.set(a, (authorCounts.get(a) || 0) + 1);
    }
    const sortedAuthors = [...authorCounts.entries()].sort((a, b) => {
      if (a[0] === "Unknown Author") return 1;
      if (b[0] === "Unknown Author") return -1;
      return a[0].localeCompare(b[0]);
    });
    if (scannerAuthorFilter && !authorCounts.has(scannerAuthorFilter)) {
      scannerAuthorFilter = "";
    }

    const qSpec = parseSmartImportQuery(scannerSearch);
    const effectiveStatus = qSpec.status || scannerStatusFilter;

    let visibleEntries = enrichedList.filter((e) => {
      if (scannerAuthorFilter) {
        const ea = e.resolvedAuthor || "Unknown Author";
        if (ea !== scannerAuthorFilter) return false;
      }
      if (effectiveStatus === "unimported" && e.isImported) return false;
      if (effectiveStatus === "imported" && !e.isImported) return false;

      const authorLower = (e.resolvedAuthor || "unknown author").toLowerCase();
      for (const aTok of qSpec.authors) {
        if (!authorLower.includes(aTok)) return false;
      }
      for (const phr of qSpec.phrases) {
        if (!e.searchable.includes(phr)) return false;
      }
      for (const term of qSpec.terms) {
        if (!e.searchable.includes(term)) return false;
      }
      for (const ex of qSpec.exclude) {
        if (e.searchable.includes(ex)) return false;
      }
      return true;
    });

    visibleEntries.sort((a, b) => {
      if (scannerSort === "author") {
        const aa = a.resolvedAuthor || "zzz";
        const ba = b.resolvedAuthor || "zzz";
        return aa.localeCompare(ba) || (a.displayName || a.name).localeCompare(b.displayName || b.name);
      }
      if (scannerSort === "size") {
        return (b.totalBytes || 0) - (a.totalBytes || 0) || (a.displayName || a.name).localeCompare(b.displayName || b.name);
      }
      if (scannerSort === "status") {
        if (a.isImported !== b.isImported) return a.isImported ? 1 : -1;
        return (a.displayName || a.name).localeCompare(b.displayName || b.name);
      }
      return (a.displayName || a.name).localeCompare(b.displayName || b.name);
    });

    const selectableVisible = visibleEntries.filter((e) => !e.isDropInZip);
    const visibleByKey = new Map(selectableVisible.map((e) => [e.selKey, e]));
    const selectedVisible = selectableVisible.filter((e) => scannerSelectedKeys.has(e.selKey));
    const selectedEntriesAll = enrichedList.filter((e) => !e.isDropInZip && scannerSelectedKeys.has(e.selKey));
    const allVisibleSelected = selectableVisible.length > 0 && selectedVisible.length === selectableVisible.length;

    const installSelectorHtml =
      detectedInstalls.length > 0
        ? `<label class="rsdw-field rsdw-field--full" style="margin-top:6px;">
             <span>Detected &amp; Saved Game Directories (${detectedInstalls.length})</span>
             <select id="game-install-select">
               ${detectedInstalls
                 .map(
                   (inst, idx) =>
                     `<option value="${idx}" ${idx === selectedInstallIndex ? "selected" : ""}>[${escapeHtml(inst.platformLabel || "Game")}] ${escapeHtml(inst.gameRoot)} (${inst.runeSchemaMods?.length || 0} RuneSchema, ${inst.ue4ssInternalPakMods?.length || 0} UE4SS, ${inst.traditionalMods?.length || 0} Native Paks)</option>`
                 )
                 .join("")}
             </select>
           </label>`
        : "";

    const entriesHtml = visibleEntries.length
      ? visibleEntries
          .map((m, idx) => {
            const tagClass =
              m.bucket === "builder" || m.bucket === "runeschema"
                ? "rsdw-source-tag--runeschema"
                : m.bucket === "ue4ss"
                ? "rsdw-source-tag--ue4ss"
                : m.bucket === "base"
                ? "rsdw-source-tag--base"
                : "rsdw-source-tag--paks";
            const isChecked = !m.isDropInZip && scannerSelectedKeys.has(m.selKey);
            const statusBadge = m.isDropInZip
              ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">Drop-In Active</span>`
              : m.isImported
              ? `<span class="rsdw-imp-status rsdw-imp-status--done">Imported &check;</span>`
              : `<span class="rsdw-imp-status rsdw-imp-status--new">New</span>`;
            const actionButtonsHtml = m.isDropInZip
              ? ``
              : `<button type="button" class="rsdw-btn rsdw-btn--sm" data-scan-diff="${escapeHtml(m.selKey)}" ${pendingImport.busy ? "disabled" : ""}>Diff</button>
                 <button type="button" class="rsdw-btn rsdw-btn--sm ${m.isImported ? "" : "rsdw-btn--primary"}" data-scan-extract="${escapeHtml(m.selKey)}" ${pendingImport.busy ? "disabled" : ""}>${m.isImported ? "Sync" : "Import"}</button>`;
            const pakCountNum = Number(m.pakCount || m.pakArchives?.length || 0);
            const folderHint = m.isFolderGroup
              ? `Mod Folder${m.folderName && m.folderName.toLowerCase() !== String(m.displayName || "").toLowerCase() ? ` (${m.folderName})` : ""}`
              : "";
            const metaBits = [
              m.resolvedAuthor ? `by ${m.resolvedAuthor}` : "",
              m.resolvedVersion ? `v${m.resolvedVersion}` : "",
              folderHint,
              pakCountNum > 0 ? `${pakCountNum} pak${pakCountNum === 1 ? "" : "s"}` : "",
              m.totalBytes ? formatBytes(m.totalBytes) : "",
              m.trioBadge || (m.hasIoStore ? "IoStore" : m.hasPak ? "Pak" : ""),
            ]
              .filter(Boolean)
              .join(" • ");
            return `
              <div class="rsdw-imp-row ${isChecked ? "is-selected" : ""}" data-imp-row-key="${escapeHtml(m.selKey)}" data-imp-row-idx="${idx}" title="${escapeHtml(m.inputPath)}">
                <label class="rsdw-imp-row__check">
                  <input type="checkbox" data-scan-select="${escapeHtml(m.selKey)}" data-scan-idx="${idx}" ${isChecked ? "checked" : ""} ${m.isDropInZip || pendingImport.busy ? "disabled" : ""} />
                </label>
                <div class="rsdw-imp-row__main">
                  <div class="rsdw-imp-row__top">
                    <strong class="rsdw-imp-row__title">${escapeHtml(m.displayName || m.name)}</strong>
                    ${statusBadge}
                    <span class="rsdw-source-tag ${tagClass}">${escapeHtml(m.sourceLabel || m.bucket)}</span>
                    ${m.enabled === false ? `<span class="rsdw-source-tag rsdw-source-tag--disabled">Disabled</span>` : ""}
                  </div>
                  <div class="rsdw-imp-row__sub">
                    <span>${escapeHtml(metaBits || "Mod Archive")}</span>
                    ${m.resolvedDescription ? `<span class="rsdw-imp-row__desc">&mdash; ${escapeHtml(m.resolvedDescription)}</span>` : ""}
                  </div>
                </div>
                <div class="rsdw-btn-row rsdw-imp-row__actions">
                  ${actionButtonsHtml}
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="rsdw-card" style="text-align:center;padding:24px 16px;">
          <h3 style="margin:0 0 6px;">${primary || builderModEntries.length ? "No Matching Mods Found" : "No Game Directory Detected Yet"}</h3>
          <p class="rsdw-muted" style="margin:0 0 10px;">${
            scannerSearch || scannerAuthorFilter || scannerStatusFilter !== "all"
              ? `Try clearing your search or filters. Tip: use "exact phrase", author:name, or -exclude.`
              : "Click Auto-Find or expand Directories & Setup above to point to your RSDragonwilds install or Standalone Builder Mods folder."
          }</p>
          ${
            scannerSearch || scannerAuthorFilter || scannerStatusFilter !== "all"
              ? `<button type="button" id="scanner-reset-filters" class="rsdw-btn rsdw-btn--sm">Reset Search &amp; Filters</button>`
              : ""
          }
        </div>`;

    const authorOptionsHtml = [
      `<option value="">All Authors (${authorCounts.size})</option>`,
      ...sortedAuthors.map(
        ([authorName, cnt]) =>
          `<option value="${escapeHtml(authorName)}" ${scannerAuthorFilter === authorName ? "selected" : ""}>${escapeHtml(authorName)} (${cnt})</option>`
      ),
    ].join("");

    managerBody.innerHTML = `
      <details id="game-setup-details" class="rsdw-card rsdw-imp-setup" ${scannerSetupExpanded ? "open" : ""}>
        <summary class="rsdw-imp-setup__summary">
          <div class="rsdw-imp-setup__left">
            <strong>Directories &amp; Setup</strong>
            <span class="rsdw-muted rsdw-mono">${escapeHtml(primary?.gameRoot ? primary.gameRoot.split(/[\\/]/).slice(-2).join("\\") : "No Game Dir")}</span>
            <span class="rsdw-source-tag ${appInfo?.usmapPath ? "rsdw-source-tag--runeschema" : ""}">${appInfo?.usmapPath ? ".usmap ✓" : "No .usmap"}</span>
            <span class="rsdw-muted" style="font-size:0.74rem;">Builder Mods: ${builderModEntries.length}</span>
          </div>
          <div class="rsdw-btn-row" onclick="event.stopPropagation()">
            <button type="button" id="game-rescan" class="rsdw-btn rsdw-btn--sm">Auto-Find</button>
            <button type="button" id="builder-mods-add-file" class="rsdw-btn rsdw-btn--sm">+ Add Mod Files</button>
            <button type="button" id="game-open-manual-import" class="rsdw-btn rsdw-btn--sm">Manual Path...</button>
          </div>
        </summary>
        <div class="rsdw-imp-setup__body">
          <div class="rsdw-card__row">
            <div>
              <div class="rsdw-muted rsdw-mono">Game: ${escapeHtml(primary?.gameRoot || appInfo?.config?.gameInstallPath || "Not detected")}</div>
              ${primary?.paksDir ? `<div class="rsdw-muted rsdw-mono">Paks: ${escapeHtml(primary.paksDir)}</div>` : ""}
              ${primary?.runeSchemaDir ? `<div class="rsdw-muted rsdw-mono">RuneSchema: ${escapeHtml(primary.runeSchemaDir)}</div>` : ""}
            </div>
            <div class="rsdw-btn-row">
              <button type="button" id="game-browse" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Browse Game / RuneSchema...</button>
              <button type="button" id="game-download-usmap" class="rsdw-btn rsdw-btn--sm">Download .usmap</button>
              <button type="button" id="game-pick-usmap" class="rsdw-btn rsdw-btn--sm">Browse .usmap...</button>
            </div>
          </div>
          ${installSelectorHtml}
          <div class="rsdw-card__row" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.07);">
            <div>
              <strong style="font-size:0.8rem;">Standalone Builder Mods &amp; Generic Kit Folders</strong>
              <span class="rsdw-source-tag rsdw-source-tag--runeschema" style="margin-left:6px;">No Game Install Needed</span>
              <div class="rsdw-muted rsdw-mono" style="margin-top:2px;">${escapeHtml(builderModsInfo?.builderModsDir || "Loading...")}${builderModsInfo?.isCustom ? " (Custom)" : " (Default)"}</div>
              ${
                (builderModsInfo?.extraKitFolders || []).length
                  ? `<div class="rsdw-muted" style="margin-top:4px;font-size:0.74rem;">Extra Kit Folders (${builderModsInfo.extraKitFolders.length}): ${builderModsInfo.extraKitFolders.map((f) => escapeHtml(f.label || f.path)).join(", ")}</div>`
                  : ""
              }
            </div>
            <div class="rsdw-btn-row">
              <button type="button" id="builder-mods-add-kit-folder" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">+ Add Kit / Project Folder</button>
              <button type="button" id="builder-mods-open" class="rsdw-btn rsdw-btn--sm">Open Folder</button>
              <button type="button" id="builder-mods-add-folder" class="rsdw-btn rsdw-btn--sm">Copy Mod Folder...</button>
              <button type="button" id="builder-mods-pick-dir" class="rsdw-btn rsdw-btn--sm">Change Default...</button>
              ${builderModsInfo?.isCustom ? `<button type="button" id="builder-mods-reset-dir" class="rsdw-btn rsdw-btn--sm">Reset Default</button>` : ""}
            </div>
          </div>
        </div>
      </details>

      ${pendingImport.busy ? `<div class="rsdw-status-banner" id="import-progress-text">${escapeHtml(pendingImport.progressText || "Scanning & extracting...")}</div>` : ""}
      ${pendingImport.busy || pendingImport.stages ? renderImportStagesHtml(pendingImport.stages || createDefaultImportStages()) : ""}
      ${pendingImport.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(pendingImport.error)}</div>` : ""}
      ${pendingImport.success ? `<div class="rsdw-status-banner rsdw-status-banner--ok">${escapeHtml(pendingImport.success)}</div>` : ""}
      ${renderDiffHtml(scannerDiffPreview)}

      <div class="rsdw-imp-toolbar">
        <div class="rsdw-filter-chips">
          ${[
            { id: "all", label: `All (${allGroupedMods.length})`, count: allGroupedMods.length, always: true },
            { id: "kits", label: `Building Kits (${buildingKitEntries.length})`, count: buildingKitEntries.length, always: true },
            { id: "runeschema", label: `RuneSchema (${runeSchemaMods.length})`, count: runeSchemaMods.length },
            { id: "paks", label: `Native Paks (${nativePakMods.length})`, count: nativePakMods.length },
            { id: "builder", label: `Builder Mods (${builderModEntries.length})`, count: builderModEntries.length },
            { id: "ue4ss", label: `UE4SS (${ue4ssMods.length})`, count: ue4ssMods.length },
            { id: "base", label: `Base Game (${baseGamePaks.length})`, count: baseGamePaks.length },
          ]
            .filter((c) => c.always || c.count > 0 || scannerFilter === c.id)
            .map(
              (c) => `<button type="button" class="rsdw-chip ${scannerFilter === c.id ? "is-active" : ""}" data-scan-filter="${c.id}">${c.label}</button>`
            )
            .join("")}
        </div>

        <div class="rsdw-imp-search-row">
          <div class="rsdw-imp-search-wrap">
            <input id="scanner-search-input" class="rsdw-scanner-search rsdw-imp-search-input" type="search" value="${escapeHtml(scannerSearch)}" placeholder='Search mods, "exact phrase", author:name, or -exclude...' />
          </div>
          <select id="scanner-author-select" class="rsdw-imp-select" title="Filter by Mod Author">
            ${authorOptionsHtml}
          </select>
          <select id="scanner-status-select" class="rsdw-imp-select" title="Filter by Import Status">
            <option value="all" ${scannerStatusFilter === "all" ? "selected" : ""}>All Status</option>
            <option value="unimported" ${scannerStatusFilter === "unimported" ? "selected" : ""}>Not Imported</option>
            <option value="imported" ${scannerStatusFilter === "imported" ? "selected" : ""}>Already Imported</option>
          </select>
          <select id="scanner-sort-select" class="rsdw-imp-select" title="Sort Results">
            <option value="name" ${scannerSort === "name" ? "selected" : ""}>Sort: Name</option>
            <option value="author" ${scannerSort === "author" ? "selected" : ""}>Sort: Author</option>
            <option value="size" ${scannerSort === "size" ? "selected" : ""}>Sort: Size</option>
            <option value="status" ${scannerSort === "status" ? "selected" : ""}>Sort: New First</option>
          </select>
        </div>

        <div class="rsdw-imp-batch-bar">
          <div class="rsdw-btn-row" style="gap:8px;flex-wrap:wrap;">
            <label class="rsdw-imp-select-all">
              <input type="checkbox" id="scanner-select-all" ${allVisibleSelected ? "checked" : ""} ${selectableVisible.length === 0 ? "disabled" : ""} />
              <span>Select Visible (${selectableVisible.length})</span>
            </label>
            <button type="button" id="scanner-select-new" class="rsdw-btn rsdw-btn--sm" ${selectableVisible.every((e) => e.isImported) ? "disabled" : ""}>Select New</button>
            ${selectedEntriesAll.length ? `<button type="button" id="scanner-clear-sel" class="rsdw-btn rsdw-btn--sm">Clear (${selectedEntriesAll.length})</button>` : ""}
            <label class="rsdw-imp-select-all" title="Skip re-extracting archives whose size &amp; timestamp match the AppData cache (<5ms)">
              <input type="checkbox" id="scanner-skip-unchanged" ${scannerSkipUnchanged ? "checked" : ""} />
              <span>Skip Unchanged (Fast)</span>
            </label>
            <span class="rsdw-muted" style="font-size:0.74rem;">${visibleEntries.length}/${enrichedList.length}${selectedEntriesAll.length ? ` • ${selectedEntriesAll.length} selected` : ""}</span>
          </div>
          <div class="rsdw-btn-row">
            ${
              selectedEntriesAll.length > 0
                ? `<button type="button" id="game-extract-selected" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" ${pendingImport.busy ? "disabled" : ""}>Import Selected (${selectedEntriesAll.length})</button>`
                : buildingKitEntries.length > 0
                ? `<button type="button" id="game-extract-all-mods" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" ${pendingImport.busy ? "disabled" : ""}>Sync All Kits (${buildingKitEntries.length})</button>`
                : ""
            }
          </div>
        </div>
      </div>

      <div class="rsdw-imp-list">${entriesHtml}</div>
    `;

    managerBody.querySelector("#game-setup-details")?.addEventListener("toggle", (e) => {
      scannerSetupExpanded = Boolean(e.currentTarget.open);
    });
    managerBody.querySelector("#game-open-manual-import")?.addEventListener("click", () => {
      openManager("import");
    });
    managerBody.querySelector("#scanner-reset-filters")?.addEventListener("click", () => {
      scannerSearch = "";
      scannerAuthorFilter = "";
      scannerStatusFilter = "all";
      renderGameTab();
    });
    managerBody.querySelector("#game-install-select")?.addEventListener("change", (e) => {
      selectedInstallIndex = Number(e.target.value) || 0;
      scannerDiffPreview = null;
      scannerSelectedKeys.clear();
      renderGameTab();
    });
    managerBody.querySelector("#game-rescan")?.addEventListener("click", async () => {
      pendingImport.error = "";
      detectedInstalls = await api.detectGameInstalls();
      selectedInstallIndex = 0;
      await refreshState();
    });
    managerBody.querySelector("#game-browse")?.addEventListener("click", async () => {
      try {
        const picked = await api.pickGameFolder();
        if (picked) {
          detectedInstalls = [picked, ...detectedInstalls.filter((d) => d.gameRoot !== picked.gameRoot)];
          selectedInstallIndex = 0;
          pendingImport.error = "";
          scannerDiffPreview = null;
          await refreshState();
        }
      } catch (err) {
        pendingImport.error = err.message;
        renderGameTab();
      }
    });
    managerBody.querySelector("#game-pick-usmap")?.addEventListener("click", async () => {
      await api.pickUsmapFile();
      await refreshState();
    });
    managerBody.querySelector("#builder-mods-open")?.addEventListener("click", () => {
      api.openBuilderModsFolder?.();
    });
    managerBody.querySelector("#builder-mods-add-kit-folder")?.addEventListener("click", async () => {
      try {
        const res = await api.addKitFolder?.();
        if (res) {
          builderModsInfo = res;
          scannerFilter = "builder";
          pendingImport.success = `Added generic building kit folder (${res.extraKitFolders?.length || 1} linked).`;
          await refreshState({ reloadCatalog: true, force: true });
          renderGameTab();
        }
      } catch (err) {
        pendingImport.error = err.message;
        renderGameTab();
      }
    });
    managerBody.querySelector("#builder-mods-add-file")?.addEventListener("click", async () => {
      try {
        const res = await api.addModToBuilderFolder?.("file");
        if (res && !res.canceled) {
          builderModsInfo = { ...(builderModsInfo || {}), builderModsDir: res.builderModsDir, scan: res.scan };
          scannerFilter = "builder";
          pendingImport.success = `Added ${res.copied?.length || 1} file(s) to Builder Mods Directory.`;
          await refreshState({ reloadCatalog: true, force: true });
          renderGameTab();
        }
      } catch (err) {
        pendingImport.error = err.message;
        renderGameTab();
      }
    });
    managerBody.querySelector("#builder-mods-add-folder")?.addEventListener("click", async () => {
      try {
        const res = await api.addModToBuilderFolder?.("folder");
        if (res && !res.canceled) {
          builderModsInfo = { ...(builderModsInfo || {}), builderModsDir: res.builderModsDir, scan: res.scan };
          scannerFilter = "builder";
          pendingImport.success = `Copied mod folder into Builder Mods Directory.`;
          await refreshState({ reloadCatalog: true, force: true });
          renderGameTab();
        }
      } catch (err) {
        pendingImport.error = err.message;
        renderGameTab();
      }
    });
    managerBody.querySelector("#builder-mods-pick-dir")?.addEventListener("click", async () => {
      const picked = await api.pickBuilderModsFolder?.();
      if (picked) {
        builderModsInfo = picked;
        scannerFilter = "builder";
        pendingImport.success = `Builder Mods Directory set to ${picked.builderModsDir}`;
        await refreshState({ reloadCatalog: true, force: true });
        renderGameTab();
      }
    });
    managerBody.querySelector("#builder-mods-reset-dir")?.addEventListener("click", async () => {
      const reset = await api.resetBuilderModsFolder?.();
      if (reset) {
        builderModsInfo = reset;
        pendingImport.success = `Reset Builder Mods Directory to default (${reset.builderModsDir}).`;
        await refreshState({ reloadCatalog: true, force: true });
        renderGameTab();
      }
    });
    managerBody.querySelector("#game-download-usmap")?.addEventListener("click", async () => {
      try {
        pendingImport.busy = true;
        pendingImport.error = "";
        pendingImport.progressText = "Downloading latest RSDW .usmap mappings from RSDWArchive...";
        renderGameTab();
        const res = await api.downloadLatestUsmap();
        pendingImport.success = `Saved ${res.name} (${formatBytes(res.bytes)}) into AppData.`;
      } catch (err) {
        pendingImport.error = err.message;
      } finally {
        pendingImport.busy = false;
        await refreshState();
      }
    });

    for (const chip of managerBody.querySelectorAll("[data-scan-filter]")) {
      chip.addEventListener("click", () => {
        scannerFilter = chip.dataset.scanFilter;
        scannerLastCheckedIdx = -1;
        renderGameTab();
      });
    }
    const searchInput = managerBody.querySelector("#scanner-search-input");
    searchInput?.addEventListener("input", () => {
      scannerSearch = searchInput.value;
      scannerLastCheckedIdx = -1;
      renderGameTab();
      const refocus = managerBody.querySelector("#scanner-search-input");
      if (refocus) {
        refocus.focus();
        refocus.setSelectionRange(scannerSearch.length, scannerSearch.length);
      }
    });
    managerBody.querySelector("#scanner-author-select")?.addEventListener("change", (e) => {
      scannerAuthorFilter = e.target.value;
      scannerLastCheckedIdx = -1;
      renderGameTab();
    });
    managerBody.querySelector("#scanner-status-select")?.addEventListener("change", (e) => {
      scannerStatusFilter = e.target.value;
      scannerLastCheckedIdx = -1;
      renderGameTab();
    });
    managerBody.querySelector("#scanner-sort-select")?.addEventListener("change", (e) => {
      scannerSort = e.target.value;
      renderGameTab();
    });

    // Multi-select controls (Select Visible, Select New, Clear, Shift-click range)
    managerBody.querySelector("#scanner-select-all")?.addEventListener("change", (e) => {
      if (e.target.checked) {
        for (const item of selectableVisible) scannerSelectedKeys.add(item.selKey);
      } else {
        for (const item of selectableVisible) scannerSelectedKeys.delete(item.selKey);
      }
      renderGameTab();
    });
    managerBody.querySelector("#scanner-select-new")?.addEventListener("click", () => {
      scannerSelectedKeys.clear();
      for (const item of selectableVisible) {
        if (!item.isImported) scannerSelectedKeys.add(item.selKey);
      }
      renderGameTab();
    });
    managerBody.querySelector("#scanner-clear-sel")?.addEventListener("click", () => {
      scannerSelectedKeys.clear();
      scannerLastCheckedIdx = -1;
      renderGameTab();
    });
    managerBody.querySelector("#scanner-skip-unchanged")?.addEventListener("change", (e) => {
      scannerSkipUnchanged = Boolean(e.target.checked);
    });

    const toggleSelectionAt = (selKey, idx, checked, shiftKey) => {
      if (shiftKey && scannerLastCheckedIdx >= 0 && scannerLastCheckedIdx !== idx) {
        const lo = Math.min(scannerLastCheckedIdx, idx);
        const hi = Math.max(scannerLastCheckedIdx, idx);
        for (let i = lo; i <= hi; i++) {
          const entry = visibleEntries[i];
          if (!entry || entry.isDropInZip) continue;
          if (checked) scannerSelectedKeys.add(entry.selKey);
          else scannerSelectedKeys.delete(entry.selKey);
        }
      } else {
        if (checked) scannerSelectedKeys.add(selKey);
        else scannerSelectedKeys.delete(selKey);
      }
      scannerLastCheckedIdx = idx;
      renderGameTab();
    };

    for (const cb of managerBody.querySelectorAll("[data-scan-select]")) {
      cb.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleSelectionAt(cb.dataset.scanSelect, Number(cb.dataset.scanIdx), cb.checked, ev.shiftKey);
      });
    }
    for (const row of managerBody.querySelectorAll("[data-imp-row-key]")) {
      row.addEventListener("click", (ev) => {
        if (ev.target.closest("button, input, label, a")) return;
        const key = row.dataset.impRowKey;
        const idx = Number(row.dataset.impRowIdx);
        const item = visibleEntries[idx];
        if (!item || item.isDropInZip || pendingImport.busy) return;
        toggleSelectionAt(key, idx, !scannerSelectedKeys.has(key), ev.shiftKey);
      });
    }

    async function runScannerEntry(entry, { dryRun }) {
      if (!entry) return;
      const name = entry.displayName || entry.name;
      pendingImport.busy = true;
      pendingImport.error = "";
      pendingImport.success = "";
      pendingImport.stages = createDefaultImportStages();
      scannerDiffPreview = null;
      pendingImport.progressText = dryRun ? `Comparing differences for ${name}...` : `Extracting ${name}...`;
      renderGameTab();
      try {
        const opts = {
          inputPath: entry.inputPath,
          kitName: name,
          includeVanilla: Boolean(entry.includeVanilla),
          skipIfUnchanged: !dryRun && scannerSkipUnchanged && Boolean(entry.isImported),
          parentModDir: entry.parentModDir || "",
          vanillaPaksDir: primary?.paksDir || "",
        };
        const res = dryRun ? await api.previewModImport(opts) : await api.applyModImport(opts);
        scannerDiffPreview = res.diff;
        if (res.scanSummary?.stages) pendingImport.stages = res.scanSummary.stages;
        const secStr = res.elapsedMs ? ` in ${(res.elapsedMs / 1000).toFixed(1)}s` : "";
        if (res.skippedUnchanged) {
          pendingImport.success = `"${res.diff.kitName}" is already up to date (skipped in ${res.elapsedMs || 0}ms). Uncheck "Skip Unchanged" to force re-extract.`;
          scannerSelectedKeys.delete(entry.selKey);
        } else if (res.applied) {
          const s = res.diff.summary;
          pendingImport.success = `Synced "${res.diff.kitName}" (+${s.added} added, ~${s.modified} updated, =${s.unchanged} unchanged, -${s.removed} removed)${secStr}.`;
          scannerSelectedKeys.delete(entry.selKey);
          await refreshState({ reloadCatalog: true, force: true });
        }
      } catch (err) {
        pendingImport.error = err.message;
      } finally {
        pendingImport.busy = false;
        renderGameTab();
      }
    }

    async function runBatchImport(entriesToRun) {
      if (!entriesToRun.length) return;
      const batchStart = Date.now();
      pendingImport.busy = true;
      pendingImport.error = "";
      pendingImport.success = "";
      pendingImport.stages = createDefaultImportStages();
      let okCount = 0;
      let skippedCount = 0;
      let completedCount = 0;
      let totalAdded = 0;
      let totalUpdated = 0;
      let totalRemoved = 0;
      const errors = [];
      const activeNames = new Set();

      const updateBatchStatus = () => {
        const activeStr = activeNames.size ? ` (${[...activeNames].slice(0, 2).join(", ")})` : "";
        pendingImport.progressText = `Syncing ${completedCount}/${entriesToRun.length} mods${activeStr}${skippedCount ? ` • ${skippedCount} unchanged skipped` : ""}…`;
        const el = managerBody.querySelector("#import-progress-text");
        if (el) el.textContent = pendingImport.progressText;
      };

      renderGameTab();
      try {
        // Run up to 2 concurrent extractor workers for ~2x faster multi-mod imports without thrashing disk I/O!
        const concurrency = Math.min(2, entriesToRun.length);
        let cursor = 0;
        const worker = async () => {
          while (cursor < entriesToRun.length) {
            const idx = cursor++;
            const mod = entriesToRun[idx];
            const modName = mod.displayName || mod.name;
            activeNames.add(modName);
            updateBatchStatus();
            try {
              const res = await api.applyModImport({
                inputPath: mod.inputPath,
                kitName: modName,
                includeVanilla: Boolean(mod.includeVanilla),
                skipIfUnchanged: scannerSkipUnchanged,
                parentModDir: mod.parentModDir || "",
                vanillaPaksDir: primary?.paksDir || "",
              });
              okCount += 1;
              if (res.skippedUnchanged) {
                skippedCount += 1;
              } else if (res.diff?.summary) {
                totalAdded += res.diff.summary.added;
                totalUpdated += res.diff.summary.modified;
                totalRemoved += res.diff.summary.removed;
              }
              scannerSelectedKeys.delete(mod.selKey);
            } catch (err) {
              errors.push(`${modName}: ${err.message}`);
            } finally {
              activeNames.delete(modName);
              completedCount += 1;
              updateBatchStatus();
            }
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        const totalSec = ((Date.now() - batchStart) / 1000).toFixed(1);
        const skipNote = skippedCount ? ` (${skippedCount} skipped unchanged)` : "";
        pendingImport.success = `Synced ${okCount}/${entriesToRun.length} mod${entriesToRun.length === 1 ? "" : "s"}${skipNote} in ${totalSec}s (+${totalAdded} added, ~${totalUpdated} updated, -${totalRemoved} removed).`;
        if (errors.length) pendingImport.error = errors.slice(0, 3).join(" | ");
        await refreshState({ reloadCatalog: true, force: true });
      } finally {
        pendingImport.busy = false;
        renderGameTab();
      }
    }

    for (const btn of managerBody.querySelectorAll("[data-scan-diff]")) {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        runScannerEntry(visibleByKey.get(btn.dataset.scanDiff), { dryRun: true });
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-scan-extract]")) {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        runScannerEntry(visibleByKey.get(btn.dataset.scanExtract), { dryRun: false });
      });
    }

    managerBody.querySelector("#game-extract-selected")?.addEventListener("click", () => {
      runBatchImport(selectedEntriesAll);
    });

    managerBody.querySelector("#game-extract-all-mods")?.addEventListener("click", () => {
      const modsToSync = enrichedList.filter((m) => !m.isDropInZip && m.enabled !== false && m.bucket !== "base");
      runBatchImport(modsToSync);
    });
  }

  function renderOfflineTab() {
    const storage = appInfo?.storage || {
      vanillaModels: { files: 0, bytes: 0 },
      vanillaArchive: { files: 0, bytes: 0 },
      mods: { files: 0, bytes: 0 },
      totalBytes: 0,
    };
    const offline = Boolean(appInfo?.config?.offlineMode);
    const pct = vanillaSync.total > 0 ? Math.min(100, Math.round((vanillaSync.completed / vanillaSync.total) * 100)) : 0;

    // Guided Setup Checklist state
    const gameDir = appInfo?.config?.gameDir || detectedInstalls[0]?.gameRoot || "";
    const usmapPath = appInfo?.config?.usmapPath || "";
    const bh = bridgeHealth;
    const bridgeOk = Boolean(bh?.bridgeInstalled && !bh?.bridgeNeedsUpdate);
    const bridgeMissingOrOld = Boolean(bh?.ue4ssDetected && (!bh?.bridgeInstalled || bh?.bridgeNeedsUpdate));
    const vanillaCachedCount = Number(storage.vanillaModels?.files || 0);

    const checkRow = (done, title, sub, actionHtml = "") => `
      <div class="rsdw-check-row ${done ? "is-done" : ""}">
        <span class="rsdw-check-badge ${done ? "is-ok" : "is-warn"}">${done ? "&#10003;" : "!"}</span>
        <div class="rsdw-check-copy">
          <strong>${escapeHtml(title)}</strong>
          <div class="rsdw-muted">${sub}</div>
        </div>
        <div class="rsdw-btn-row">${actionHtml}</div>
      </div>`;

    const themeCard = (id, label, desc) => `
      <button type="button" class="rsdw-theme-card ${activeTheme === id ? "is-active" : ""}" data-select-theme="${id}">
        <span class="rsdw-theme-preview rsdw-theme-preview--${id}" aria-hidden="true">
          <span class="rsdw-theme-preview__bar"></span>
          <span class="rsdw-theme-preview__body">
            <span class="rsdw-theme-preview__rail"></span>
            <span class="rsdw-theme-preview__pane"></span>
          </span>
        </span>
        <strong>${label}</strong>
        <span class="rsdw-muted">${desc}</span>
      </button>`;

    const familyCard = (key, title, desc) => {
      const isCur = activeThemeFamily === key;
      return `
        <button type="button" class="rsdw-theme-card ${isCur ? "is-active" : ""}" data-select-theme-family="${key}">
          <div class="rsdw-theme-card__preview is-${key}"></div>
          <strong>${title}</strong>
          <span class="rsdw-muted">${desc}</span>
        </button>`;
    };

    const appearanceCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>Appearance &amp; Studio Theme</h3>
            <p class="rsdw-muted">Choose your primary studio theme (Standard or Architect Paper), then pair it with a Light, Dark, or Glass sub-theme.</p>
          </div>
          <span class="rsdw-source-tag rsdw-source-tag--base">${escapeHtml(FAMILY_LABELS[activeThemeFamily])} &middot; ${escapeHtml(THEME_LABELS[activeTheme] || "Glass")}</span>
        </div>
        <div class="rsdw-theme-grid rsdw-theme-grid--families" style="margin-bottom:10px;">
          ${familyCard("standard", "Standard Studio", "Clean modern base-building studio with painted World Map art")}
          ${familyCard("architect", "Architect Paper", "Construction-paper drafting grid, blueprint ink & contoured 3D topographic world")}
        </div>
        <div class="rsdw-muted" style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin:4px 0 6px;">Surface Sub-Theme</div>
        <div class="rsdw-theme-grid rsdw-theme-grid--sub">
          ${themeCard("glass", "Glass", "Translucent frosted layers & luminous edges")}
          ${themeCard("dark", "Dark", "Deep obsidian / navy blueprint drafting paper")}
          ${themeCard("light", "Light", "Alabaster daylight / warm cream drafting vellum")}
        </div>
      </div>`;

    const setupCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Guided Setup Checklist</h3>
            <p class="rsdw-muted">Complete these four steps once for seamless offline editing, modded pak extraction, and 1-click Push to Game.</p>
          </div>
          <span class="rsdw-source-tag ${gameDir && usmapPath && bridgeOk ? "rsdw-source-tag--runeschema" : "rsdw-source-tag--paks"}">
            ${[Boolean(gameDir), Boolean(usmapPath), bridgeOk, vanillaCachedCount > 0].filter(Boolean).length} / 4 Ready
          </span>
        </div>
        <div class="rsdw-checklist">
          ${checkRow(
            Boolean(gameDir),
            "1. RuneScape: Dragonwilds Install Directory",
            gameDir ? `<span class="rsdw-mono">${escapeHtml(gameDir)}</span>` : "Not located yet — scan Steam/Xbox folders or browse manually.",
            `<button type="button" id="setup-open-game" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">${gameDir ? "Change / Scan" : "Auto-Find Game"}</button>`
          )}
          ${checkRow(
            Boolean(usmapPath),
            "2. Unreal Engine 5.6 .usmap Mappings",
            usmapPath ? `<span class="rsdw-mono">${escapeHtml(usmapPath.split(/[\\/]/).pop())}</span>` : "Required for extracting UE 5.6 modded .pak/.utoc building kits.",
            `<button type="button" id="setup-dl-usmap" class="rsdw-btn rsdw-btn--sm ${!usmapPath ? "rsdw-btn--primary" : "rsdw-btn--info"}">${usmapPath ? "Refresh .usmap" : "Download .usmap"}</button>`
          )}
          ${checkRow(
            bridgeOk,
            "3. RSDWBuilderBridge UE4SS Companion Mod",
            bridgeOk
              ? `Installed in ${bh.installedCount} UE4SS folder${bh.installedCount === 1 ? "" : "s"} &bull; ${escapeHtml(bh.pillLabel)}`
              : bridgeMissingOrOld
              ? `${bh.bridgeNeedsUpdate ? "Update available" : "UE4SS detected, bridge not installed yet"} — click to deploy automatically.`
              : "No UE4SS folder detected in game directory yet. Install UE4SS or inspect Live Game Bridge.",
            bridgeMissingOrOld
              ? `<button type="button" id="setup-install-bridge" class="rsdw-btn rsdw-btn--sm rsdw-btn--success">${bh.bridgeNeedsUpdate ? "Update Bridge Mod" : "Install Bridge Mod"}</button>`
              : `<button type="button" id="setup-open-live" class="rsdw-btn rsdw-btn--sm rsdw-btn--success">Inspect Bridge</button>`
          )}
          <div class="rsdw-check-row">
            <div class="rsdw-check-copy">
              <div class="rsdw-btn-row" style="gap:8px;margin-bottom:2px;">
                <strong>Settings Menu Plugin &amp; Bridge /paks Folder</strong>
                <span class="rsdw-plugin-light ${bh?.installs?.settingsMenuDetected ? "is-on" : "is-off"}" title="${bh?.installs?.settingsMenuDetected ? "Settings Menu UE4SS plugin detected in your game folder" : "Settings Menu UE4SS plugin not detected"}">
                  <i class="rsdw-plugin-light__dot"></i>
                  <span>${bh?.installs?.settingsMenuDetected ? "Settings Menu Detected" : "Not Detected"}</span>
                </span>
              </div>
              <div class="rsdw-muted" style="font-size:0.75rem;">
                Choose where <code>RSDWBuilderBridge_P</code> paks live (also configurable during Windows Setup). Switching moves the paks automatically.
              </div>
            </div>
            <select id="settings-bridge-pak-mode" class="rsdw-console__select" aria-label="Bridge paks folder route" style="max-width:255px;">
              <option value="auto" ${(appInfo?.config?.bridgePakMode || "auto") === "auto" ? "selected" : ""}>Auto (Settings Menu if detected)</option>
              <option value="settings_menu" ${appInfo?.config?.bridgePakMode === "settings_menu" ? "selected" : ""}>UE4SS Bridge /paks (Settings Menu)</option>
              <option value="standard" ${appInfo?.config?.bridgePakMode === "standard" ? "selected" : ""}>Standard (Content/Paks/~mods)</option>
            </select>
          </div>
          ${checkRow(
            vanillaCachedCount > 0,
            "4. Vanilla Offline 3D Asset Cache",
            vanillaCachedCount > 0
              ? `${vanillaCachedCount.toLocaleString()} vanilla meshes cached in AppData (${formatBytes(storage.vanillaModels.bytes)}).`
              : "Pieces cache automatically as you build, or sync all vanilla building pieces below for 100% offline use.",
            vanillaCachedCount === 0
              ? `<button type="button" id="setup-sync-vanilla" class="rsdw-btn rsdw-btn--sm" ${vanillaSync.running || offline ? "disabled" : ""}>Sync Building Pieces</button>`
              : `<span class="rsdw-source-tag rsdw-source-tag--base">Cached</span>`
          )}
        </div>
        <div id="setup-checklist-feedback"></div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Game Directories (Steam, Game Pass, Proton &amp; Custom)</h3>
            <p class="rsdw-muted">Add multiple Dragonwilds installs (e.g. Steam + Xbox Game Pass) so you can scan mods and deploy the bridge across every install.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="settings-rescan-games-btn" class="rsdw-btn rsdw-btn--sm">Auto-Find</button>
            <button type="button" id="settings-add-game-dir-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">+ Add Game Directory</button>
          </div>
        </div>
        <div class="rsdw-checklist">
          ${
            detectedInstalls.length
              ? detectedInstalls
                  .map(
                    (inst) => `
                <div class="rsdw-check-row is-done">
                  <div class="rsdw-check-copy">
                    <div class="rsdw-btn-row" style="gap:6px;margin-bottom:2px;">
                      <strong>${escapeHtml(inst.platformLabel || "Dragonwilds Install")}</strong>
                      <span class="rsdw-source-tag rsdw-source-tag--runeschema">${inst.runeSchemaMods?.length || 0} RuneSchema</span>
                      <span class="rsdw-source-tag rsdw-source-tag--ue4ss">${inst.ue4ssInternalPakMods?.length || 0} UE4SS</span>
                      <span class="rsdw-source-tag rsdw-source-tag--paks">${inst.traditionalMods?.length || 0} Native Paks</span>
                    </div>
                    <div class="rsdw-muted rsdw-mono" style="font-size:0.74rem;">${escapeHtml(inst.gameRoot)}</div>
                  </div>
                  <div class="rsdw-btn-row">
                    <button type="button" class="rsdw-btn rsdw-btn--sm" data-open-dir="${escapeHtml(inst.gameRoot)}">Open</button>
                    ${
                      inst.isCustomSaved
                        ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-remove-game-dir="${escapeHtml(inst.savedPath || inst.gameRoot)}">Remove</button>`
                        : `<span class="rsdw-source-tag rsdw-source-tag--base">Auto</span>`
                    }
                  </div>
                </div>`
                  )
                  .join("")
              : `<div class="rsdw-muted" style="font-size:0.8rem;">No game installs detected yet. Click <strong>+ Add Game Directory</strong> or use Generic Building Kit Folders below.</div>`
          }
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Generic Building Kit &amp; Project Folders</h3>
            <p class="rsdw-muted">Link any local folder where you keep building kits (<code>.pak/.utoc/.ucas</code>, RuneSchema folders, <code>.rsdwbuilder.zip</code>, or 3D models) — no game install required.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="settings-add-kit-folder-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">+ Add Kit Folder</button>
          </div>
        </div>
        <div class="rsdw-checklist">
          <div class="rsdw-check-row is-done">
            <div class="rsdw-check-copy">
              <div class="rsdw-btn-row" style="gap:6px;margin-bottom:2px;">
                <strong>Default Standalone Builder Mods Folder</strong>
                <span class="rsdw-source-tag rsdw-source-tag--base">${builderModsInfo?.isCustom ? "Custom Default" : "Default"}</span>
              </div>
              <div class="rsdw-muted rsdw-mono" style="font-size:0.74rem;">${escapeHtml(builderModsInfo?.builderModsDir || appInfo?.config?.builderModsDir || "AppData/builder-mods")}</div>
            </div>
            <div class="rsdw-btn-row">
              <button type="button" id="settings-open-builder-mods-btn" class="rsdw-btn rsdw-btn--sm">Open</button>
              <button type="button" id="settings-change-builder-mods-btn" class="rsdw-btn rsdw-btn--sm">Change...</button>
            </div>
          </div>
          ${(appInfo?.config?.extraKitFolders || [])
            .map((kf) => {
              const scanned = (builderModsInfo?.scan?.folders || []).find(
                (f) => String(f.path || "").toLowerCase() === String(kf.path || "").toLowerCase()
              );
              return `
              <div class="rsdw-check-row is-done">
                <div class="rsdw-check-copy">
                  <div class="rsdw-btn-row" style="gap:6px;margin-bottom:2px;">
                    <strong>${escapeHtml(kf.label || kf.path)}</strong>
                    ${scanned ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">${scanned.count} kit${scanned.count === 1 ? "" : "s"}</span>` : ""}
                  </div>
                  <div class="rsdw-muted rsdw-mono" style="font-size:0.74rem;">${escapeHtml(kf.path)}</div>
                </div>
                <div class="rsdw-btn-row">
                  <button type="button" class="rsdw-btn rsdw-btn--sm" data-open-dir="${escapeHtml(kf.path)}">Open</button>
                  <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-remove-kit-folder="${escapeHtml(kf.path)}">Remove</button>
                </div>
              </div>`;
            })
            .join("")}
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Online Features, LAN Project Rooms &amp; Regional Privacy</h3>
            <p class="rsdw-muted">Toggle internet connectivity on or off anytime. LAN Project Rooms run locally over your Wi-Fi/Ethernet with zero internet traffic.</p>
          </div>
          <span class="rsdw-source-tag ${offline ? "rsdw-source-tag--base" : "rsdw-source-tag--runeschema"}">${offline ? "Offline Only" : "Online Enabled"}</span>
        </div>
        <div class="rsdw-checklist" style="margin-bottom:10px;">
          <label class="rsdw-check-row" style="cursor:pointer;">
            <div class="rsdw-check-copy">
              <strong>Enable Online Features</strong>
              <div class="rsdw-muted" style="font-size:0.74rem;">Allows Public Project Room IP detection, GitHub auto-updates, Nexus Mods lookup, RSDWBuilds feed, and vanilla mesh sync. Turn OFF for Strict Offline Mode.</div>
            </div>
            <input id="online-features-toggle" type="checkbox" ${!offline ? "checked" : ""} />
          </label>
          <label class="rsdw-check-row" style="cursor:pointer;">
            <div class="rsdw-check-copy">
              <strong>Local LAN Project Room Discovery</strong>
              <div class="rsdw-muted" style="font-size:0.74rem;">Broadcast &amp; discover hosted Project Rooms and open RSDW Base Builder PCs on your local Wi-Fi / LAN (works even with Online Features OFF).</div>
            </div>
            <input id="lan-discovery-toggle" type="checkbox" ${appInfo?.config?.lanDiscoverable !== false ? "checked" : ""} />
          </label>
        </div>

        ${(() => {
          const notices = appInfo?.privacyNotices || {};
          const regionCode = appInfo?.config?.privacyRegion || appInfo?.activePrivacyNotice?.code || "NA";
          const activeNotice = notices[regionCode] || appInfo?.activePrivacyNotice || {
            code: regionCode,
            label: "Regional Privacy Notice",
            framework: "Local-First Privacy",
            summary: "RSDW Base Builder collects zero telemetry and stores projects locally on your PC.",
          };
          return `
          <div class="rsdw-subbox" style="margin-bottom:10px;">
            <div class="rsdw-card__row" style="gap:8px;margin-bottom:6px;">
              <div>
                <strong style="font-size:0.8rem;">Regional Privacy Compliance (${escapeHtml(activeNotice.framework || regionCode)})</strong>
              </div>
              <select id="settings-privacy-region" class="rsdw-console__select" style="max-width:260px;" aria-label="Privacy compliance region">
                <option value="NA" ${regionCode === "NA" ? "selected" : ""}>United States / North America (CCPA / CPRA)</option>
                <option value="CA" ${regionCode === "CA" ? "selected" : ""}>Canada (PIPEDA &amp; Quebec Law 25)</option>
                <option value="EU" ${regionCode === "EU" ? "selected" : ""}>European Union / EEA / UK (GDPR)</option>
                <option value="INTL" ${regionCode === "INTL" ? "selected" : ""}>Other / International</option>
              </select>
            </div>
            <div class="rsdw-muted" style="font-size:0.74rem;line-height:1.45;">${escapeHtml(activeNotice.summary || "")}</div>
          </div>`;
        })()}

        <div class="rsdw-btn-row" style="margin-top:8px;">
          <button type="button" id="sync-pieces-btn" class="rsdw-btn rsdw-btn--success" ${vanillaSync.running || offline ? "disabled" : ""}>Sync All Building Pieces Offline</button>
          <button type="button" id="sync-all-btn" class="rsdw-btn rsdw-btn--info" ${vanillaSync.running || offline ? "disabled" : ""}>Sync Full Catalog</button>
          ${vanillaSync.running ? `<button type="button" id="sync-cancel-btn" class="rsdw-btn rsdw-btn--danger">Cancel Sync</button>` : ""}
        </div>
        ${
          vanillaSync.running || vanillaSync.message
            ? `<div class="rsdw-progress">
                 <div class="rsdw-muted">${vanillaSync.running ? `Syncing ${vanillaSync.phase}: ${vanillaSync.completed.toLocaleString()} / ${vanillaSync.total.toLocaleString()} (${pct}%)` : escapeHtml(vanillaSync.message)}</div>
                 ${vanillaSync.running ? `<div class="rsdw-progress__bar"><div class="rsdw-progress__fill" style="width:${pct}%"></div></div>` : ""}
               </div>`
            : ""
        }
      </div>`;

    const perf = {
      maxHeapMb: 4096,
      hardwareAcceleration: "auto",
      angleBackend: "auto",
      antialias: true,
      pixelRatioCap: 2,
      fpsLimit: 60,
      meshCacheLimit: 400,
      pauseWhenUnfocused: true,
      reducedMotion: false,
      ...(appInfo?.config?.performance || {}),
    };
    const bootPerf = appInfo?.bootPerformance || perf;
    const perfNeedsRestart =
      Number(perf.maxHeapMb) !== Number(bootPerf.maxHeapMb) ||
      String(perf.hardwareAcceleration) !== String(bootPerf.hardwareAcceleration) ||
      String(perf.angleBackend) !== String(bootPerf.angleBackend) ||
      Boolean(perf.antialias) !== Boolean(bootPerf.antialias);
    const sysStats = appInfo?.systemStats || {};
    const pInfo = appInfo?.platformInfo || updateState || {};
    const rInfo = bridge.getRendererInfo?.() || { gpu: "WebGL", pixelRatio: 1, geometries: 0, textures: 0, cachedModels: 0 };

    const performanceCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Live System, RAM &amp; GPU Telemetry</h3>
            <p class="rsdw-muted">${escapeHtml(pInfo.osLabel || "Desktop")} &bull; ${escapeHtml(rInfo.gpu || "WebGL")}</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="perf-refresh-stats-btn" class="rsdw-btn rsdw-btn--sm">Refresh</button>
            <button type="button" id="perf-free-ram-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Free RAM &amp; GPU Cache</button>
          </div>
        </div>
        <div class="rsdw-perf-telemetry">
          <div class="rsdw-perf-stat"><span>App Process RAM</span><strong>${sysStats.processRssMb || "—"} MB</strong></div>
          <div class="rsdw-perf-stat"><span>JS Heap Used / Budget</span><strong>${sysStats.heapUsedMb || "—"} / ${perf.maxHeapMb} MB</strong></div>
          <div class="rsdw-perf-stat"><span>System RAM</span><strong>${sysStats.systemTotalMb ? `${(sysStats.systemTotalMb / 1024).toFixed(1)} GB` : "—"} (${sysStats.cpuCount || "—"} cores)</strong></div>
          <div class="rsdw-perf-stat"><span>3D GPU Memory</span><strong>${rInfo.cachedModels} models &bull; ${rInfo.geometries} geom &bull; ${rInfo.textures} tex</strong></div>
        </div>
        ${
          perfNeedsRestart
            ? `<div class="rsdw-status-banner" style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;">
                 <span>Restart required to apply updated RAM / GPU boot settings.</span>
                 <button type="button" id="perf-relaunch-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Relaunch Now</button>
               </div>`
            : ""
        }
        <div id="perf-feedback"></div>
      </div>

      <div class="rsdw-card">
        <h3 style="margin-bottom:8px;">RAM &amp; Renderer Configuration</h3>
        <div class="rsdw-perf-grid">
          <label class="rsdw-field">
            <span>Max RAM Heap Budget (Restart Required)</span>
            <select id="perf-max-heap">
              <option value="2048" ${Number(perf.maxHeapMb) === 2048 ? "selected" : ""}>2 GB (Conservative)</option>
              <option value="4096" ${Number(perf.maxHeapMb) === 4096 ? "selected" : ""}>4 GB (Balanced Default)</option>
              <option value="8192" ${Number(perf.maxHeapMb) === 8192 ? "selected" : ""}>8 GB (Large Castles / Mod Packs)</option>
              <option value="16384" ${Number(perf.maxHeapMb) === 16384 ? "selected" : ""}>16 GB (Ultra — Massive Worlds)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>3D Mesh Cache Limit (Live)</span>
            <select id="perf-mesh-cache">
              <option value="150" ${Number(perf.meshCacheLimit) === 150 ? "selected" : ""}>150 Models (Low RAM)</option>
              <option value="400" ${Number(perf.meshCacheLimit) === 400 ? "selected" : ""}>400 Models (Balanced)</option>
              <option value="1000" ${Number(perf.meshCacheLimit) === 1000 ? "selected" : ""}>1,000 Models (High RAM)</option>
              <option value="0" ${Number(perf.meshCacheLimit) === 0 ? "selected" : ""}>Unlimited</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>GPU Acceleration Mode (Restart Required)</span>
            <select id="perf-hw-accel">
              <option value="auto" ${perf.hardwareAcceleration === "auto" ? "selected" : ""}>Hardware GPU (High Performance)</option>
              <option value="low-power" ${perf.hardwareAcceleration === "low-power" ? "selected" : ""}>Low-Power / Integrated GPU</option>
              <option value="software" ${perf.hardwareAcceleration === "software" ? "selected" : ""}>Software Fallback (Disable GPU)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Graphics Backend / ANGLE (Restart Required)</span>
            <select id="perf-angle">
              <option value="auto" ${perf.angleBackend === "auto" ? "selected" : ""}>Auto (${escapeHtml(pInfo.osName || "OS")} Default)</option>
              <option value="d3d11" ${perf.angleBackend === "d3d11" ? "selected" : ""}>Direct3D 11 (Windows)</option>
              <option value="vulkan" ${perf.angleBackend === "vulkan" ? "selected" : ""}>Vulkan (Windows / Linux)</option>
              <option value="gl" ${perf.angleBackend === "gl" ? "selected" : ""}>OpenGL (Linux / Cross-Platform)</option>
              <option value="metal" ${perf.angleBackend === "metal" ? "selected" : ""}>Metal (macOS)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Viewport Pixel Ratio Cap (Live)</span>
            <select id="perf-dpr">
              <option value="1" ${Number(perf.pixelRatioCap) === 1 ? "selected" : ""}>1.0x (Fastest — Lowest GPU Load)</option>
              <option value="1.5" ${Number(perf.pixelRatioCap) === 1.5 ? "selected" : ""}>1.5x (Balanced Sharpness)</option>
              <option value="2" ${Number(perf.pixelRatioCap) === 2 ? "selected" : ""}>2.0x (Crisp HiDPI Default)</option>
              <option value="0" ${Number(perf.pixelRatioCap) === 0 ? "selected" : ""}>Native Monitor DPI</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>3D Viewport FPS Limit (Live)</span>
            <select id="perf-fps">
              <option value="30" ${Number(perf.fpsLimit) === 30 ? "selected" : ""}>30 FPS (Cool &amp; Quiet)</option>
              <option value="60" ${Number(perf.fpsLimit) === 60 ? "selected" : ""}>60 FPS (Standard)</option>
              <option value="120" ${Number(perf.fpsLimit) === 120 ? "selected" : ""}>120 FPS (High Refresh)</option>
              <option value="0" ${Number(perf.fpsLimit) === 0 ? "selected" : ""}>Uncapped (VSync)</option>
            </select>
          </label>
        </div>
        <div class="rsdw-checklist" style="margin-top:10px;">
          <label class="rsdw-check-row" style="cursor:pointer;">
            <div class="rsdw-check-copy">
              <strong>Antialiasing (MSAA)</strong>
              <div class="rsdw-muted" style="font-size:0.74rem;">Smooth jagged 3D edges in the viewport (restart required to toggle).</div>
            </div>
            <input id="perf-antialias" type="checkbox" ${perf.antialias ? "checked" : ""} />
          </label>
          <label class="rsdw-check-row" style="cursor:pointer;">
            <div class="rsdw-check-copy">
              <strong>Pause 3D Renderer When Window Is Unfocused</strong>
              <div class="rsdw-muted" style="font-size:0.74rem;">Drops GPU usage to near 0% while you are playing Dragonwilds in another window.</div>
            </div>
            <input id="perf-pause-unfocused" type="checkbox" ${perf.pauseWhenUnfocused ? "checked" : ""} />
          </label>
          <label class="rsdw-check-row" style="cursor:pointer;">
            <div class="rsdw-check-copy">
              <strong>Reduced UI Blur &amp; Motion</strong>
              <div class="rsdw-muted" style="font-size:0.74rem;">Disables heavy frosted blur animations for older GPUs or remote desktops.</div>
            </div>
            <input id="perf-reduced-motion" type="checkbox" ${perf.reducedMotion ? "checked" : ""} />
          </label>
        </div>
      </div>`;

    const integrationsCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>AppData Storage &amp; Cache</h3>
            <p class="rsdw-muted">Location: <span class="rsdw-mono">${escapeHtml(storage.appDataRoot || "")}</span></p>
          </div>
          <span class="rsdw-source-tag rsdw-source-tag--base">${formatBytes(storage.totalBytes || 0)} Total</span>
        </div>
        <div class="rsdw-muted" style="margin-bottom:10px;">
          Vanilla Models: ${storage.vanillaModels.files.toLocaleString()} files (${formatBytes(storage.vanillaModels.bytes)}) &bull;
          Vanilla Icons: ${storage.vanillaArchive.files.toLocaleString()} files (${formatBytes(storage.vanillaArchive.bytes)}) &bull;
          Mod Kits: ${storage.mods.files.toLocaleString()} files (${formatBytes(storage.mods.bytes)})
        </div>
        <div class="rsdw-btn-row">
          <button type="button" id="open-appdata-btn" class="rsdw-btn">Open AppData Folder</button>
          <button type="button" id="clear-cache-btn" class="rsdw-btn rsdw-btn--danger" ${vanillaSync.running ? "disabled" : ""}>Clear Vanilla Cache</button>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>CurseForge Integration (Optional)</h3>
            <p class="rsdw-muted">Pasting any CurseForge URL, slug, or Project ID works without a key. Add an optional CurseForge Core API key to enable live keyword search &amp; rich metadata sync.</p>
          </div>
        </div>
        <div class="rsdw-btn-row" style="gap:8px;flex-wrap:wrap;">
          <input id="settings-cf-apikey" type="password" value="${escapeHtml(appInfo?.config?.curseforgeApiKey || "")}" placeholder="Optional CurseForge API key (x-api-key)..." style="flex:1;min-width:240px;" />
          <button type="button" id="settings-cf-save-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Save Key</button>
          ${appInfo?.config?.curseforgeApiKey ? `<button type="button" id="settings-cf-clear-btn" class="rsdw-btn rsdw-btn--sm">Clear</button>` : ""}
        </div>
      </div>`;

    const updStatusLabel =
      updateState?.status === "not-available"
        ? `Up to date${updateState?.latestVersion ? ` (latest on GitHub: v${updateState.latestVersion})` : ""}`
        : updateState?.status === "available"
          ? `Update available: v${updateState.availableVersion}`
          : updateState?.status === "downloading"
            ? `Downloading v${updateState.availableVersion || ""} (${updateState.percent || 0}%)`
            : updateState?.status === "downloaded"
              ? `Ready to install v${updateState.availableVersion}`
              : updateState?.status === "checking"
                ? "Checking GitHub Releases…"
                : updateState?.status || "idle";

    const compVerNow =
      companionUpdateState.installedVersion ||
      bh?.installs?.targets?.find((t) => t.installed)?.installedVersion ||
      bh?.installs?.bundled?.version ||
      "3.0.11";
    const compStatusLabel =
      companionUpdateState.status === "checking"
        ? "Checking GitHub…"
        : companionUpdateState.status === "installing"
          ? "Downloading & deploying Companion Mod…"
          : companionUpdateState.status === "available"
            ? `v${companionUpdateState.latestVersion} available`
            : companionUpdateState.status === "installed"
              ? companionUpdateState.message || `Updated to v${companionUpdateState.latestVersion}`
              : companionUpdateState.status === "up-to-date"
                ? `Up to date (v${companionUpdateState.latestVersion || compVerNow})`
                : companionUpdateState.status === "offline"
                  ? "Offline Mode"
                  : companionUpdateState.status === "error"
                    ? "Check failed"
                    : "Ready";

    const updatesCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Desktop App Updates</h3>
            <div class="rsdw-muted">
              Installed: <strong>v${escapeHtml(appInfo?.appVersion || "1.0.19")}</strong> &bull;
              ${escapeHtml(pInfo.osLabel || updateState?.osLabel || "Desktop")} (${escapeHtml(pInfo.packageFormat || updateState?.packageFormat || "Installed")}) &bull;
              <strong>${escapeHtml(updStatusLabel)}</strong>
            </div>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="upd-check-btn" class="rsdw-btn rsdw-btn--info" ${updateState?.status === "checking" || updateState?.status === "downloading" ? "disabled" : ""}>Check App</button>
            ${
              updateState?.status === "available" && updateState?.supportsAutoUpdate !== false
                ? `<button type="button" id="upd-download-btn" class="rsdw-btn rsdw-btn--primary">Download v${escapeHtml(updateState.availableVersion)}</button>`
                : ""
            }
            ${
              updateState?.status === "available" && updateState?.supportsAutoUpdate === false && updateState?.downloadUrl
                ? `<button type="button" id="upd-open-dl-btn" class="rsdw-btn rsdw-btn--primary">Download for ${escapeHtml(pInfo.osName || "OS")}</button>`
                : ""
            }
            ${updateState?.status === "downloaded" ? `<button type="button" id="upd-install-btn" class="rsdw-btn rsdw-btn--success">Restart &amp; Install</button>` : ""}
            ${
              updateState?.releaseUrl && (updateState?.status === "available" || updateState?.status === "error")
                ? `<button type="button" id="upd-open-release-btn" class="rsdw-btn">Release Page &#8599;</button>`
                : ""
            }
          </div>
        </div>
        ${
          updateState?.status === "downloading"
            ? `<div class="rsdw-progress" style="margin-top:8px;"><div class="rsdw-progress__bar" style="width:${Math.max(2, Math.min(100, Number(updateState.percent || 0)))}%"></div></div>`
            : ""
        }
        ${updateState?.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(updateState.error)}</div>` : ""}
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>Companion Mod Updates (Independent)</h3>
            <div class="rsdw-muted">
              Installed: <strong>v${escapeHtml(compVerNow)}</strong> &bull;
              Status: <strong>${escapeHtml(compStatusLabel)}</strong> &bull;
              Updates in-game F6 Companion without updating the Desktop App.
            </div>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="comp-upd-check-btn" class="rsdw-btn rsdw-btn--info" ${companionUpdateState.status === "checking" || companionUpdateState.status === "installing" ? "disabled" : ""}>Check Companion</button>
            ${
              companionUpdateState.updateAvailable
                ? `<button type="button" id="comp-upd-install-btn" class="rsdw-btn rsdw-btn--success" ${companionUpdateState.status === "installing" ? "disabled" : ""}>Update to v${escapeHtml(companionUpdateState.latestVersion)}</button>`
                : ""
            }
            ${
              companionUpdateState.releaseUrl && companionUpdateState.status === "available"
                ? `<button type="button" id="comp-upd-open-btn" class="rsdw-btn">ZIP &#8599;</button>`
                : ""
            }
          </div>
        </div>
        ${companionUpdateState.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(companionUpdateState.error)}</div>` : ""}
        ${companionUpdateState.status === "installed" && companionUpdateState.message ? `<div class="rsdw-status-banner rsdw-status-banner--ok">${escapeHtml(companionUpdateState.message)}</div>` : ""}
      </div>`;

    const activeProf = appInfo?.activeProfile || { id: "main", name: "Main Workspace", isSandbox: false, inheritMainKits: false };
    const allProfiles = Array.isArray(appInfo?.workspaceProfiles) ? appInfo.workspaceProfiles : [activeProf];
    const profilesCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <div>
            <h3>Workspace Profiles &amp; Kit Testing Sandboxes</h3>
            <div class="rsdw-muted">Keep experimental building kits, test projects, and AI-agent tests completely separate from your Main workspace. Shared vanilla models &amp; mappings are reused with zero duplication.</div>
          </div>
          <span class="rsdw-source-tag ${activeProf.isSandbox ? "rsdw-source-tag--paks" : "rsdw-source-tag--runeschema"}">
            Active: ${escapeHtml(activeProf.name)}
          </span>
        </div>
        ${profileNotice ? `<div class="rsdw-status-banner rsdw-status-banner--ok" style="margin-bottom:8px;">${escapeHtml(profileNotice)}</div>` : ""}
        ${profileError ? `<div class="rsdw-status-banner rsdw-status-banner--error" style="margin-bottom:8px;">${escapeHtml(profileError)}</div>` : ""}

        <div class="rsdw-form-grid" style="margin-bottom:10px;">
          <label class="rsdw-field">
            <span>New Testing Profile Name</span>
            <input id="prof-new-name" type="text" maxlength="64" placeholder="e.g. Castle Kit v2 Test" />
          </label>
          <label class="rsdw-field">
            <span>Isolation Mode</span>
            <select id="prof-new-inherit">
              <option value="1" selected>Test Alongside Main Kits (Read-Only Main Overlay + Collision Report)</option>
              <option value="0">Clean Isolated Sandbox (Vanilla + Only This Profile's Kits)</option>
            </select>
          </label>
        </div>
        <div class="rsdw-btn-row" style="margin-bottom:12px;">
          <button type="button" id="prof-create-btn" class="rsdw-btn rsdw-btn--primary">+ Create &amp; Switch to Testing Profile</button>
          ${activeProf.isSandbox ? `<button type="button" id="prof-run-impact-active" class="rsdw-btn rsdw-btn--info">Run Impact Report (${escapeHtml(activeProf.name)})</button>` : ""}
        </div>

        <div class="rsdw-checklist">
          ${allProfiles
            .map((p) => {
              const isAct = p.id === activeProf.id;
              return `
                <div class="rsdw-check-row ${isAct ? "is-done" : ""}" style="flex-wrap:wrap;gap:8px;">
                  <div class="rsdw-check-copy">
                    <div class="rsdw-btn-row" style="gap:6px;">
                      <strong>${escapeHtml(p.name)}</strong>
                      <span class="rsdw-source-tag ${p.isSandbox ? "rsdw-source-tag--paks" : "rsdw-source-tag--runeschema"}">${p.isSandbox ? (p.kind === "agent" ? "AI Sandbox" : "Testing Sandbox") : "Main"}</span>
                      ${isAct ? `<span class="rsdw-source-tag rsdw-source-tag--ue4ss">Active</span>` : ""}
                    </div>
                    <div class="rsdw-muted" style="font-size:0.74rem;margin-top:2px;">
                      ${Number(p.kitCount || 0)} kit(s) &bull; ${Number(p.projectCount || 0)} project(s) &bull; ${Number(p.presetCount || 0)} preset(s)
                      ${p.isSandbox ? ` &bull; ${p.inheritMainKits ? "Main kits overlaid read-only" : "100% isolated from Main kits"}` : ""}
                    </div>
                  </div>
                  <div class="rsdw-btn-row" style="gap:6px;">
                    ${
                      p.isSandbox
                        ? `<label class="mod-filter-toggle" style="font-size:0.73rem;" title="Include Main installed kits read-only so you can check compatibility &amp; overrides">
                             <input type="checkbox" data-prof-inherit="${escapeHtml(p.id)}" ${p.inheritMainKits ? "checked" : ""} />
                             <span>Main Kits</span>
                           </label>`
                        : ""
                    }
                    ${!isAct ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-prof-switch="${escapeHtml(p.id)}">Switch</button>` : ""}
                    ${p.isSandbox ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" data-prof-impact="${escapeHtml(p.id)}">Impact</button>` : ""}
                    <button type="button" class="rsdw-btn rsdw-btn--sm" data-prof-folder="${escapeHtml(p.id)}">Folder</button>
                    ${p.isSandbox ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-prof-reset="${escapeHtml(p.id)}">Reset</button>` : ""}
                    ${p.isSandbox ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-prof-delete="${escapeHtml(p.id)}">&times;</button>` : ""}
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>

      ${
        profileImpactReport
          ? `<div class="rsdw-card">
               <div class="rsdw-card__row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                 <div>
                   <h3>Kit Impact &amp; Compatibility Report — ${escapeHtml(profileImpactReport.profile?.name || "")}</h3>
                   <div class="rsdw-muted">Compares kits in this Testing Profile against your Main Workspace installed kits without modifying Main.</div>
                 </div>
                 <span class="rsdw-source-tag ${
                   profileImpactReport.summary?.status === "conflict"
                     ? "rsdw-source-tag--danger"
                     : profileImpactReport.summary?.status === "override"
                       ? "rsdw-source-tag--paks"
                       : "rsdw-source-tag--runeschema"
                 }">${String(profileImpactReport.summary?.status || "clean").toUpperCase()}</span>
               </div>
               <div class="rsdw-health-grid" style="margin-bottom:10px;">
                 <div class="rsdw-health-tile"><span class="rsdw-health-tile__label">Test Kits</span><strong class="rsdw-health-tile__value">${profileImpactReport.summary?.sandboxKitCount || 0}</strong></div>
                 <div class="rsdw-health-tile"><span class="rsdw-health-tile__label">New Pieces</span><strong class="rsdw-health-tile__value">+${profileImpactReport.summary?.addedPieces || 0}</strong></div>
                 <div class="rsdw-health-tile"><span class="rsdw-health-tile__label">Overrides</span><strong class="rsdw-health-tile__value">${profileImpactReport.summary?.overriddenTargetIds || 0}</strong></div>
                 <div class="rsdw-health-tile"><span class="rsdw-health-tile__label">Collisions</span><strong class="rsdw-health-tile__value">${(profileImpactReport.summary?.pieceDataCollisions || 0) + (profileImpactReport.summary?.classCollisions || 0)}</strong></div>
                 <div class="rsdw-health-tile"><span class="rsdw-health-tile__label">Missing Snaps</span><strong class="rsdw-health-tile__value">${profileImpactReport.summary?.missingSnapCount || 0}</strong></div>
               </div>
               ${
                 (profileImpactReport.kits || []).length
                   ? `<div class="rsdw-checklist" style="margin-bottom:10px;">
                        ${profileImpactReport.kits
                          .map(
                            (k) => `<div class="rsdw-check-row is-done">
                              <div class="rsdw-check-copy">
                                <strong>${escapeHtml(k.kit_name)} <span class="rsdw-muted">v${escapeHtml(k.version)}</span></strong>
                                <div class="rsdw-muted" style="font-size:0.74rem;">${k.piece_count} pcs &bull; +${k.addedCount} new &bull; ${k.collisionCount} overlap(s)${k.replacesMainKit ? ` &bull; updates Main v${escapeHtml(k.previousMainVersion)}` : ""}</div>
                              </div>
                              <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--success" data-impact-promote="${escapeHtml(k.kit_id)}" data-impact-prof="${escapeHtml(profileImpactReport.profile?.id || "")}">Promote to Main</button>
                            </div>`
                          )
                          .join("")}
                      </div>`
                   : `<div class="rsdw-muted" style="font-size:0.78rem;margin-bottom:8px;">No test kits imported into this sandbox yet. Switch to this profile and import a kit to test its impact!</div>`
               }
               ${
                 (profileImpactReport.collisions || []).length
                   ? `<div class="rsdw-diff-list">
                        ${profileImpactReport.collisions
                          .map(
                            (c) => `<div class="rsdw-diff-item ${c.severity === "conflict" ? "rsdw-diff-item--rem" : "rsdw-diff-item--mod"}">
                              <span><strong>${escapeHtml(c.kind)}</strong>: ${escapeHtml(c.sandboxKitName)} / ${escapeHtml(c.sandboxPiece)} &harr; Main ${escapeHtml(c.mainKitName)} / ${escapeHtml(c.mainPiece)}</span>
                              <span class="rsdw-mono">${escapeHtml(c.value || "")}</span>
                            </div>`
                          )
                          .join("")}
                      </div>`
                   : `<div class="rsdw-status-banner rsdw-status-banner--ok">Zero collisions with Main installed kits.</div>`
               }
             </div>`
          : ""
      }

      <div class="rsdw-card">
        <h3>AI Agent &amp; MCP Automation</h3>
        <div class="rsdw-muted" style="font-size:0.78rem;line-height:1.5;">
          Connected AI agents (Antigravity, Claude, Cursor, Codex) can isolate kit testing automatically via MCP tools:
          <code>rsdw_list_profiles</code>, <code>rsdw_switch_profile</code>, <code>rsdw_profile_impact_report</code>, <code>rsdw_reset_profile</code>, and <code>rsdw_promote_kit_to_main</code>.
          You can also launch directly into a profile with environment variable <code>RSDW_PROFILE=&lt;profile-id&gt;</code>.
        </div>
      </div>`;

    managerBody.innerHTML =
      settingsSubTab === "performance"
        ? performanceCardHtml
        : settingsSubTab === "appearance"
          ? appearanceCardHtml
          : settingsSubTab === "updates"
            ? updatesCardHtml
            : settingsSubTab === "profiles"
              ? profilesCardHtml
              : `${setupCardHtml}${integrationsCardHtml}`;

    managerBody.querySelector("#prof-create-btn")?.addEventListener("click", async () => {
      profileNotice = "";
      profileError = "";
      const name = managerBody.querySelector("#prof-new-name")?.value || "";
      const inheritMainKits = managerBody.querySelector("#prof-new-inherit")?.value !== "0";
      try {
        await quickCreateSandboxUi({ name, inheritMainKits });
        profileNotice = `Created & switched to testing profile "${name || "Kit Sandbox"}".`;
        renderOfflineTab();
      } catch (err) {
        profileError = err?.message || String(err);
        renderOfflineTab();
      }
    });
    managerBody.querySelector("#prof-run-impact-active")?.addEventListener("click", async () => {
      profileImpactReport = await api.profiles?.getImpact?.(activeProf.id).catch(() => null);
      renderOfflineTab();
    });
    for (const btn of managerBody.querySelectorAll("[data-prof-switch]")) {
      btn.addEventListener("click", async () => {
        profileNotice = "";
        profileError = "";
        await switchWorkspaceProfileUi(btn.dataset.profSwitch);
        renderOfflineTab();
      });
    }
    for (const cb of managerBody.querySelectorAll("[data-prof-inherit]")) {
      cb.addEventListener("change", async () => {
        await api.profiles?.update?.(cb.dataset.profInherit, { inheritMainKits: cb.checked });
        await refreshState({ reloadCatalog: true, force: true });
        renderOfflineTab();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-prof-impact]")) {
      btn.addEventListener("click", async () => {
        profileImpactReport = await api.profiles?.getImpact?.(btn.dataset.profImpact).catch(() => null);
        renderOfflineTab();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-prof-folder]")) {
      btn.addEventListener("click", () => api.profiles?.openFolder?.(btn.dataset.profFolder));
    }
    for (const btn of managerBody.querySelectorAll("[data-prof-reset]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.profReset;
        const ok = await api.confirmDialog({
          title: "Reset Testing Sandbox",
          message: `Wipe all test kits, test projects, and test presets inside sandbox "${id}"? Your Main Workspace will NOT be touched.`,
          confirmLabel: "Reset Sandbox",
          danger: true,
        });
        if (!ok) return;
        await api.profiles?.reset?.(id);
        profileImpactReport = null;
        profileNotice = `Reset sandbox "${id}" cleanly.`;
        await refreshState({ reloadCatalog: true, force: true });
        await homeHub?.refresh?.();
        renderOfflineTab();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-prof-delete]")) {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.profDelete;
        const ok = await api.confirmDialog({
          title: "Delete Testing Profile",
          message: `Permanently delete testing profile "${id}" and all of its isolated test files? Your Main Workspace will NOT be touched.`,
          confirmLabel: "Delete Profile",
          danger: true,
        });
        if (!ok) return;
        await api.profiles?.delete?.(id);
        profileImpactReport = null;
        profileNotice = `Deleted testing profile "${id}".`;
        await refreshState({ reloadCatalog: true, force: true });
        await homeHub?.refresh?.();
        renderOfflineTab();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-impact-promote]")) {
      btn.addEventListener("click", async () => {
        const kitId = btn.dataset.impactPromote;
        const fromId = btn.dataset.impactProf || "";
        const ok = await api.confirmDialog({
          title: "Promote Kit to Main Workspace",
          message: `Promote validated kit "${kitId}" into your Main Workspace installed kits?`,
          confirmLabel: "Promote to Main",
          danger: false,
        });
        if (!ok) return;
        await api.profiles?.promoteKitToMain?.(kitId, fromId);
        profileImpactReport = await api.profiles?.getImpact?.(fromId).catch(() => null);
        profileNotice = `Promoted "${kitId}" into Main Workspace!`;
        await refreshState({ reloadCatalog: true, force: true });
        renderOfflineTab();
      });
    }

    for (const btn of managerBody.querySelectorAll("[data-select-theme-family]")) {
      btn.addEventListener("click", () => {
        applyTheme(activeTheme, { family: btn.dataset.selectThemeFamily });
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-select-theme]")) {
      btn.addEventListener("click", () => {
        applyTheme(btn.dataset.selectTheme);
      });
    }
    managerBody.querySelector("#setup-open-game")?.addEventListener("click", () => openManager("game"));
    managerBody.querySelector("#setup-open-live")?.addEventListener("click", () => openManager("live"));
    managerBody.querySelector("#setup-dl-usmap")?.addEventListener("click", async () => {
      const fb = managerBody.querySelector("#setup-checklist-feedback");
      if (fb) fb.innerHTML = `<div class="rsdw-status-banner">Downloading latest UE 5.6 .usmap mappings...</div>`;
      try {
        const res = await api.downloadLatestUsmap();
        await refreshState();
        const fb2 = managerBody.querySelector("#setup-checklist-feedback");
        if (fb2) fb2.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--ok">Saved ${escapeHtml(res.name)} (${formatBytes(res.bytes)})</div>`;
      } catch (err) {
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    });
    managerBody.querySelector("#setup-install-bridge")?.addEventListener("click", async () => {
      const fb = managerBody.querySelector("#setup-checklist-feedback");
      try {
        const res = await installBridgeEverywhere();
        renderOfflineTab();
        const fb2 = managerBody.querySelector("#setup-checklist-feedback");
        if (fb2) fb2.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--ok">Installed RSDWBuilderBridge v${escapeHtml(res.version)} into ${res.installedTo?.length || 1} UE4SS folder(s).</div>`;
      } catch (err) {
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    });
    managerBody.querySelector("#setup-sync-vanilla")?.addEventListener("click", () => runVanillaSync("building_piece"));
    managerBody.querySelector("#settings-bridge-pak-mode")?.addEventListener("change", async (e) => {
      const nextMode = e.target.value;
      const fb = managerBody.querySelector("#setup-checklist-feedback");
      try {
        const res = await api.setBridgePakMode?.(nextMode);
        if (appInfo?.config) appInfo.config.bridgePakMode = res?.bridgePakMode || nextMode;
        await pollLiveBridge({ force: true });
        renderOfflineTab();
        const fb2 = managerBody.querySelector("#setup-checklist-feedback");
        const movedCount = res?.synced?.updated?.length || 0;
        if (fb2) {
          fb2.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--ok">Bridge /paks route set to <strong>${escapeHtml(res?.bridgePakMode || nextMode)}</strong>${movedCount ? ` &bull; moved paks for ${movedCount} install(s).` : "."}</div>`;
        }
        bridge.showNotice?.(`Bridge /paks route: ${res?.bridgePakMode || nextMode}`);
      } catch (err) {
        if (fb) fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(err?.message || String(err))}</div>`;
      }
    });

    managerBody.querySelector("#online-features-toggle")?.addEventListener("change", async (e) => {
      const online = Boolean(e.target.checked);
      await api.saveConfig({ onlineEnabled: online, offlineMode: !online });
      await refreshState({ force: true });
      bridge.showNotice?.(online ? "Online Features enabled." : "Online Features disabled (Strict Offline Mode).");
    });
    managerBody.querySelector("#lan-discovery-toggle")?.addEventListener("change", async (e) => {
      const enabled = Boolean(e.target.checked);
      await api.coop?.setLanDiscoverable?.(enabled);
      await refreshState({ force: true });
      bridge.showNotice?.(enabled ? "Local LAN Project Room discovery enabled." : "Local LAN discovery paused.");
    });
    managerBody.querySelector("#settings-privacy-region")?.addEventListener("change", async (e) => {
      await api.saveConfig({ privacyRegion: e.target.value });
      await refreshState({ force: true });
    });
    managerBody.querySelector("#open-appdata-btn")?.addEventListener("click", () => api.openAppDataFolder());
    managerBody.querySelector("#clear-cache-btn")?.addEventListener("click", async () => {
      const ok = api.confirmDialog
        ? await api.confirmDialog({ title: "Clear Vanilla Cache", message: "Clear cached vanilla models and icons from AppData? Mod kits will NOT be touched.", confirmLabel: "Clear Cache" })
        : true;
      if (!ok) return;
      await api.clearVanillaCache();
      await refreshState();
    });

    async function runVanillaSync(scope) {
      vanillaSync = { running: true, phase: "preparing", completed: 0, total: 0, failed: 0, message: "" };
      renderOfflineTab();
      try {
        const res = await api.syncVanillaOffline(scope);
        vanillaSync = {
          running: false,
          phase: "",
          completed: 0,
          total: 0,
          failed: res.failed || 0,
          message: res.cancelled
            ? "Offline sync cancelled."
            : `Synced ${res.downloadedModelsAndIcons} models/icons and ${res.downloadedTextures} textures into AppData (${res.failed} failed).`,
        };
      } catch (err) {
        vanillaSync = { running: false, phase: "", completed: 0, total: 0, failed: 0, message: `Sync error: ${err.message}` };
      }
      await refreshState();
    }

    managerBody.querySelector("#sync-pieces-btn")?.addEventListener("click", () => runVanillaSync("building_piece"));
    managerBody.querySelector("#sync-all-btn")?.addEventListener("click", () => runVanillaSync("all"));
    managerBody.querySelector("#sync-cancel-btn")?.addEventListener("click", () => api.cancelVanillaSync());
    managerBody.querySelector("#settings-cf-save-btn")?.addEventListener("click", async () => {
      const val = String(managerBody.querySelector("#settings-cf-apikey")?.value || "").trim();
      await api.saveConfig({ curseforgeApiKey: val });
      await refreshState();
      bridge.showNotice?.(val ? "Saved optional CurseForge API key." : "Cleared CurseForge API key.");
    });
    managerBody.querySelector("#settings-cf-clear-btn")?.addEventListener("click", async () => {
      await api.saveConfig({ curseforgeApiKey: "" });
      await refreshState();
      bridge.showNotice?.("Cleared CurseForge API key.");
    });

    managerBody.querySelector("#upd-check-btn")?.addEventListener("click", async () => {
      updateState = await api.checkForUpdates();
      syncHeader();
      renderOfflineTab();
    });
    managerBody.querySelector("#upd-download-btn")?.addEventListener("click", () => api.downloadUpdate());
    managerBody.querySelector("#upd-open-dl-btn")?.addEventListener("click", () => {
      if (updateState?.downloadUrl) api.openExternalUrl?.(updateState.downloadUrl);
    });
    managerBody.querySelector("#upd-open-release-btn")?.addEventListener("click", () => {
      if (updateState?.releaseUrl) api.openExternalUrl?.(updateState.releaseUrl);
    });
    managerBody.querySelector("#upd-install-btn")?.addEventListener("click", () => api.installUpdate());
    managerBody.querySelector("#comp-upd-check-btn")?.addEventListener("click", async () => {
      companionUpdateState = { ...companionUpdateState, status: "checking", error: "" };
      renderOfflineTab();
      try {
        const res = await api.checkCompanionUpdate?.();
        companionUpdateState = {
          ...companionUpdateState,
          status: res?.status || (res?.updateAvailable ? "available" : "up-to-date"),
          installedVersion: res?.installedVersion || "",
          bundledVersion: res?.bundledVersion || "",
          latestVersion: res?.latestVersion || "",
          updateAvailable: Boolean(res?.updateAvailable),
          downloadUrl: res?.downloadUrl || "",
          releaseUrl: res?.releaseUrl || "",
          message: res?.message || "",
          error: res?.error || "",
          raw: res || null,
        };
      } catch (err) {
        companionUpdateState = { ...companionUpdateState, status: "error", error: err?.message || String(err) };
      }
      renderOfflineTab();
    });
    managerBody.querySelector("#comp-upd-install-btn")?.addEventListener("click", async () => {
      companionUpdateState = { ...companionUpdateState, status: "installing", error: "" };
      renderOfflineTab();
      try {
        const res = await api.installCompanionUpdate?.(companionUpdateState.raw || null);
        companionUpdateState = {
          ...companionUpdateState,
          status: "installed",
          installedVersion: res?.version || companionUpdateState.latestVersion,
          updateAvailable: false,
          message: res?.message || `Updated Companion Mod to v${res?.version || companionUpdateState.latestVersion}`,
          error: "",
        };
        await pollLiveBridge({ force: true });
      } catch (err) {
        companionUpdateState = { ...companionUpdateState, status: "error", error: err?.message || String(err) };
      }
      renderOfflineTab();
    });
    managerBody.querySelector("#comp-upd-open-btn")?.addEventListener("click", () => {
      if (companionUpdateState.downloadUrl || companionUpdateState.releaseUrl) {
        api.openExternalUrl?.(companionUpdateState.downloadUrl || companionUpdateState.releaseUrl);
      }
    });

    // Multi-Game Directory & Generic Kit Folder Settings controls
    managerBody.querySelector("#settings-rescan-games-btn")?.addEventListener("click", async () => {
      detectedInstalls = (await api.detectGameInstalls()) || [];
      await refreshState({ force: true });
      renderOfflineTab();
    });
    managerBody.querySelector("#settings-add-game-dir-btn")?.addEventListener("click", async () => {
      try {
        const added = await api.pickGameFolder();
        if (added) {
          detectedInstalls = (await api.detectGameInstalls()) || [];
          await refreshState({ force: true });
          renderOfflineTab();
          bridge.showNotice?.(`Added game directory: ${added.gameRoot}`);
        }
      } catch (err) {
        bridge.showNotice?.(err?.message || "Could not add game directory");
      }
    });
    for (const btn of managerBody.querySelectorAll("[data-remove-game-dir]")) {
      btn.addEventListener("click", async () => {
        const res = await api.removeGameFolder?.(btn.dataset.removeGameDir);
        if (res?.installs) detectedInstalls = res.installs;
        await refreshState({ force: true });
        renderOfflineTab();
      });
    }
    managerBody.querySelector("#settings-add-kit-folder-btn")?.addEventListener("click", async () => {
      const res = await api.addKitFolder?.();
      if (res) {
        builderModsInfo = res;
        await refreshState({ reloadCatalog: true, force: true });
        renderOfflineTab();
        bridge.showNotice?.("Added building kit folder.");
      }
    });
    for (const btn of managerBody.querySelectorAll("[data-remove-kit-folder]")) {
      btn.addEventListener("click", async () => {
        const res = await api.removeKitFolder?.(btn.dataset.removeKitFolder);
        if (res) builderModsInfo = res;
        await refreshState({ reloadCatalog: true, force: true });
        renderOfflineTab();
      });
    }
    managerBody.querySelector("#settings-open-builder-mods-btn")?.addEventListener("click", () => api.openBuilderModsFolder?.());
    managerBody.querySelector("#settings-change-builder-mods-btn")?.addEventListener("click", async () => {
      const res = await api.pickBuilderModsFolder?.();
      if (res) {
        builderModsInfo = res;
        await refreshState({ reloadCatalog: true, force: true });
        renderOfflineTab();
      }
    });
    for (const btn of managerBody.querySelectorAll("[data-open-dir]")) {
      btn.addEventListener("click", () => api.revealInExplorer?.(btn.dataset.openDir));
    }

    // Performance & Renderer controls
    async function savePerfPatch(patch) {
      const saved = await api.saveConfig({ performance: patch });
      if (appInfo?.config) appInfo.config.performance = saved?.performance || { ...perf, ...patch };
      bridge.applyRendererSettings?.(appInfo?.config?.performance || patch);
      renderOfflineTab();
    }
    managerBody.querySelector("#perf-max-heap")?.addEventListener("change", (e) => savePerfPatch({ maxHeapMb: Number(e.target.value) }));
    managerBody.querySelector("#perf-mesh-cache")?.addEventListener("change", (e) => savePerfPatch({ meshCacheLimit: Number(e.target.value) }));
    managerBody.querySelector("#perf-hw-accel")?.addEventListener("change", (e) => savePerfPatch({ hardwareAcceleration: e.target.value }));
    managerBody.querySelector("#perf-angle")?.addEventListener("change", (e) => savePerfPatch({ angleBackend: e.target.value }));
    managerBody.querySelector("#perf-dpr")?.addEventListener("change", (e) => savePerfPatch({ pixelRatioCap: Number(e.target.value) }));
    managerBody.querySelector("#perf-fps")?.addEventListener("change", (e) => savePerfPatch({ fpsLimit: Number(e.target.value) }));
    managerBody.querySelector("#perf-antialias")?.addEventListener("change", (e) => savePerfPatch({ antialias: e.target.checked }));
    managerBody.querySelector("#perf-pause-unfocused")?.addEventListener("change", (e) => savePerfPatch({ pauseWhenUnfocused: e.target.checked }));
    managerBody.querySelector("#perf-reduced-motion")?.addEventListener("change", (e) => savePerfPatch({ reducedMotion: e.target.checked }));
    managerBody.querySelector("#perf-relaunch-btn")?.addEventListener("click", () => api.relaunchApp?.());
    managerBody.querySelector("#perf-refresh-stats-btn")?.addEventListener("click", async () => {
      const st = await api.getSystemStats?.();
      if (st && appInfo) appInfo.systemStats = st;
      renderOfflineTab();
    });
    managerBody.querySelector("#perf-free-ram-btn")?.addEventListener("click", async () => {
      const cleared = bridge.clearModelCache?.() || { cleared: 0 };
      const res = await api.clearMemoryCache?.();
      if (res?.systemStats && appInfo) appInfo.systemStats = res.systemStats;
      renderOfflineTab();
      const fb = managerBody.querySelector("#perf-feedback");
      if (fb) {
        fb.innerHTML = `<div class="rsdw-status-banner rsdw-status-banner--ok" style="margin-top:8px;">Cleared ${cleared.cleared || 0} cached 3D model(s) and Chromium GPU/HTTP cache.</div>`;
      }
    });
  }

  function formatShortDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  async function loadGithubChangelog({ force = false } = {}) {
    if (typeof api.getGithubChangelog !== "function") return;
    if (changelogState.loading) return;
    if (!force && changelogState.data && !changelogState.error) return;
    changelogState.loading = true;
    if (!managerBackdrop.hidden && activeTab === "about") renderAboutTab();
    try {
      const data = await api.getGithubChangelog({ force });
      changelogState = { loading: false, data, error: data?.error || "" };
    } catch (err) {
      changelogState = { loading: false, data: changelogState.data, error: err?.message || String(err) };
    }
    if (!managerBackdrop.hidden && activeTab === "about") renderAboutTab();
  }

  async function loadNexusBuildingMods({ force = false, sort = nexusBuildingsState.sort } = {}) {
    if (typeof api.listNexusCategoryMods !== "function") return;
    const sortChanged = sort !== nexusBuildingsState.sort;
    nexusBuildingsState.sort = sort;
    if (nexusBuildingsState.loading) return;
    if (!force && !sortChanged && nexusBuildingsState.loaded && !nexusBuildingsState.error) return;
    nexusBuildingsState.loading = true;
    nexusBuildingsState.error = "";
    if (!managerBackdrop.hidden && activeTab === "nexusBuildings") renderNexusBuildingsTab();
    try {
      const res = await api.listNexusCategoryMods({ category: "Buildings", sort: nexusBuildingsState.sort, limit: 40, force });
      nexusBuildingsState = {
        ...nexusBuildingsState,
        loading: false,
        loaded: true,
        items: res?.items || [],
        totalCount: Number(res?.totalCount || res?.items?.length || 0),
        categoryUrl: res?.categoryUrl || nexusBuildingsState.categoryUrl,
        fromCache: Boolean(res?.fromCache),
        offline: Boolean(res?.offline),
        error: "",
      };
    } catch (err) {
      nexusBuildingsState.loading = false;
      nexusBuildingsState.error = err?.message || String(err);
    }
    if (!managerBackdrop.hidden && activeTab === "nexusBuildings") renderNexusBuildingsTab();
  }

  function renderNexusBuildingsTab() {
    const st = nexusBuildingsState;
    const q = (st.search || "").trim().toLowerCase();
    const installedModIds = new Set(
      (installedKits || []).map((k) => Number(k.nexus?.modId || 0)).filter(Boolean)
    );
    const installedNames = new Set(
      (installedKits || []).map((k) => String(k.kit_name || "").toLowerCase().replace(/[^a-z0-9]/g, "")).filter((x) => x.length >= 4)
    );
    const isInstalledMod = (m) => {
      if (m.modId && installedModIds.has(Number(m.modId))) return true;
      const clean = String(m.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (clean.length >= 4) {
        for (const n of installedNames) {
          if (clean.includes(n) || n.includes(clean)) return true;
        }
      }
      return false;
    };

    const filtered = (st.items || []).filter((m) => {
      if (!q) return true;
      const hay = `${m.name || ""} ${m.author || ""} ${m.summary || ""}`.toLowerCase();
      return hay.includes(q);
    });

    const cardsHtml =
      st.loading && !st.items.length
        ? `<div class="rsdw-cl-empty">Loading RuneScape: Dragonwilds Building Mods from Nexus Mods...</div>`
        : filtered.length
        ? `<div class="rsdw-nexus-grid">
            ${filtered
              .map((m) => {
                const installed = isInstalledMod(m);
                const imgHtml = m.pictureUrl
                  ? `<img src="${escapeHtml(m.pictureUrl)}" alt="${escapeHtml(m.name)}" loading="lazy" />`
                  : `<div class="rsdw-nexus-card__placeholder">${escapeHtml((m.name || "BM").slice(0, 2).toUpperCase())}</div>`;
                return `
                  <article class="rsdw-nexus-card">
                    <div class="rsdw-nexus-card__media">
                      ${imgHtml}
                      <div class="rsdw-nexus-card__badges">
                        <span class="rsdw-source-tag rsdw-source-tag--paks">Buildings</span>
                        ${installed ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">Installed</span>` : ""}
                      </div>
                      ${m.version ? `<span class="rsdw-nexus-card__ver">v${escapeHtml(m.version)}</span>` : ""}
                    </div>
                    <div class="rsdw-nexus-card__body">
                      <h4 title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</h4>
                      <div class="rsdw-nexus-card__author">by ${escapeHtml(m.author || "Community Author")}</div>
                      <p class="rsdw-nexus-card__summary">${escapeHtml(m.summary || "Building mod for RuneScape: Dragonwilds on Nexus Mods.")}</p>
                    </div>
                    <footer class="rsdw-nexus-card__foot">
                      <div class="rsdw-nexus-card__stats">
                        <span>&#9733; ${Number(m.endorsements || 0).toLocaleString()}</span>
                        <span>&#8595; ${Number(m.downloads || 0).toLocaleString()}</span>
                      </div>
                      <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" data-nb-url="${escapeHtml(m.url)}">View on Nexus &#8599;</button>
                    </footer>
                  </article>
                `;
              })
              .join("")}
          </div>`
        : `<div class="rsdw-cl-empty">
            ${
              st.offline
                ? "Strict Offline Mode is active and no cached Nexus Buildings catalog is saved yet. Disable Offline Mode to fetch live Building Mods, or open Nexus Mods in your browser."
                : st.error
                ? escapeHtml(st.error)
                : "No Building Mods match your filter."
            }
          </div>`;

    managerBody.innerHTML = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
          <div>
            <div class="rsdw-btn-row" style="gap:8px;">
              <h3>Nexus Mods &mdash; Buildings</h3>
              <span class="rsdw-source-tag ${st.offline ? "rsdw-source-tag--base" : "rsdw-source-tag--runeschema"}">
                ${st.loading ? "Syncing..." : `${st.totalCount || st.items.length} Mods${st.fromCache ? " (Cached)" : " (Live)"}`}
              </span>
            </div>
            <div class="rsdw-muted" style="font-size:0.76rem;margin-top:2px;">
              Live feed of the <strong>Buildings</strong> category on Nexus Mods for <em>RuneScape: Dragonwilds</em>. Download any kit, place it in your game or Builder Mods folder, and import it in one click.
            </div>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="nb-refresh" class="rsdw-btn rsdw-btn--sm" ${st.loading ? "disabled" : ""}>${st.loading ? "Syncing..." : "Refresh"}</button>
            <button type="button" id="nb-open-nexus" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Open Nexus Buildings &#8599;</button>
          </div>
        </div>
        <div class="rsdw-scanner-bar" style="margin-top:10px;">
          <input id="nb-search" class="rsdw-scanner-search" type="search" value="${escapeHtml(st.search)}" placeholder="Search building mods, authors, keywords..." />
          <select id="nb-sort" class="rsdw-console__select" aria-label="Sort building mods">
            <option value="endorsements" ${st.sort === "endorsements" ? "selected" : ""}>Sort: Most Endorsed</option>
            <option value="downloads" ${st.sort === "downloads" ? "selected" : ""}>Sort: Most Downloaded</option>
            <option value="updatedAt" ${st.sort === "updatedAt" ? "selected" : ""}>Sort: Recently Updated</option>
          </select>
        </div>
        ${st.error && st.items.length ? `<div class="rsdw-status-banner" style="margin-top:8px;">${escapeHtml(st.error)}</div>` : ""}
      </div>
      ${cardsHtml}
    `;

    managerBody.querySelector("#nb-refresh")?.addEventListener("click", () => loadNexusBuildingMods({ force: true }));
    managerBody.querySelector("#nb-open-nexus")?.addEventListener("click", () => api.openExternalUrl?.(st.categoryUrl));
    const searchInput = managerBody.querySelector("#nb-search");
    searchInput?.addEventListener("input", () => {
      nexusBuildingsState.search = searchInput.value;
      renderNexusBuildingsTab();
      const ref = managerBody.querySelector("#nb-search");
      if (ref) {
        ref.focus();
        ref.setSelectionRange(nexusBuildingsState.search.length, nexusBuildingsState.search.length);
      }
    });
    managerBody.querySelector("#nb-sort")?.addEventListener("change", (e) => {
      loadNexusBuildingMods({ force: false, sort: e.target.value });
    });
    for (const btn of managerBody.querySelectorAll("[data-nb-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.nbUrl));
    }
  }

  function renderProfileTab() {
    const prof = appInfo?.config?.profile || {};
    const rpc = discordRpcState || {};
    const rpcBadgeText = !rpc.enabled
      ? "Disabled"
      : rpc.connected
        ? `Connected${rpc.user?.username ? ` as ${rpc.user.username}` : ""}`
        : "Waiting for Discord";
    const rpcBadgeCls = !rpc.enabled
      ? "rsdw-source-tag--base"
      : rpc.connected
        ? "rsdw-source-tag--runeschema"
        : "rsdw-source-tag--paks";

    managerBody.innerHTML = `
      <div class="rsdw-card">
        <h3>Builder Profile</h3>
        <p class="rsdw-muted" style="margin-bottom:10px;line-height:1.5;">
          Your Builder Profile automatically fills author attribution, Nexus Mods profile links, and Discord handle whenever you save presets or package a build/prefab for <strong>RSDWBuilds.com</strong>.
        </p>
        <div class="rsdw-form-grid">
          <label class="rsdw-field">
            <span>Display Name</span>
            <input id="prof-display-name" type="text" value="${escapeHtml(prof.displayName || "")}" placeholder="e.g. Hi im Tat" />
          </label>
          <label class="rsdw-field">
            <span>Discord Username</span>
            <input id="prof-discord" type="text" value="${escapeHtml(prof.discordUsername || "")}" placeholder="e.g. @yourname" />
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>Nexus Mods User Profile URL</span>
            <input id="prof-nexus-url" type="url" value="${escapeHtml(prof.nexusProfileUrl || "")}" placeholder="https://next.nexusmods.com/profile/YourName" />
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>YouTube / Showcase URL (Optional)</span>
            <input id="prof-youtube-url" type="url" value="${escapeHtml(prof.youtubeUrl || "")}" placeholder="https://www.youtube.com/@YourChannel" />
          </label>
        </div>
        <div id="prof-status" class="rsdw-status-banner rsdw-status-banner--ok" style="margin-top:10px;" hidden></div>
        <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:12px;">
          ${prof.nexusProfileUrl ? `<button type="button" id="prof-open-nexus" class="rsdw-btn rsdw-btn--sm">Open Nexus Profile &#8599;</button>` : ""}
          <button type="button" id="prof-save" class="rsdw-btn rsdw-btn--primary">Save Profile</button>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
          <div>
            <div class="rsdw-btn-row" style="gap:8px;">
              <h3>Discord Rich Presence</h3>
              <span class="rsdw-source-tag ${rpcBadgeCls}">${escapeHtml(rpcBadgeText)}</span>
            </div>
            <div class="rsdw-muted" style="font-size:0.76rem;margin-top:3px;">
              Shows your active studio menu, current project, piece count, and loaded building mod kit names on Discord (App ID <code>${escapeHtml(rpc.appId || "1059338982065983578")}</code>).
            </div>
          </div>
          <label class="mod-filter-toggle">
            <input id="prof-discord-rpc-toggle" type="checkbox" ${rpc.enabled !== false ? "checked" : ""} />
            <span>Enable Rich Presence</span>
          </label>
        </div>
        <div class="rsdw-rpc-preview">
          <div class="rsdw-rpc-preview__title">Live Presence Broadcast</div>
          <div class="rsdw-rpc-preview__line"><strong>${escapeHtml(rpc.activity?.details || "RSDW Base Builder Studio")}</strong></div>
          <div class="rsdw-rpc-preview__sub">${escapeHtml(rpc.activity?.state || "Browsing Projects & Prefabs")}</div>
        </div>
      </div>
    `;

    managerBody.querySelector("#prof-open-nexus")?.addEventListener("click", () => {
      if (prof.nexusProfileUrl) api.openExternalUrl?.(prof.nexusProfileUrl);
    });
    managerBody.querySelector("#prof-save")?.addEventListener("click", async () => {
      const nextProfile = {
        displayName: (managerBody.querySelector("#prof-display-name")?.value || "").trim(),
        discordUsername: (managerBody.querySelector("#prof-discord")?.value || "").trim(),
        nexusProfileUrl: (managerBody.querySelector("#prof-nexus-url")?.value || "").trim(),
        youtubeUrl: (managerBody.querySelector("#prof-youtube-url")?.value || "").trim(),
      };
      await api.saveConfig({ profile: nextProfile });
      if (appInfo?.config) appInfo.config.profile = nextProfile;
      const stEl = managerBody.querySelector("#prof-status");
      if (stEl) {
        stEl.textContent = "Builder Profile saved! Author, Nexus Profile, and Discord info will auto-fill in submissions & presets.";
        stEl.hidden = false;
      }
      syncDiscordPresence({ force: true });
    });
    managerBody.querySelector("#prof-discord-rpc-toggle")?.addEventListener("change", async (e) => {
      const next = Boolean(e.target.checked);
      const updated = await api.setDiscordRpcEnabled?.(next);
      if (updated) {
        discordRpcState = { ...discordRpcState, ...updated };
        updateDiscordDot();
      }
      if (next) syncDiscordPresence({ force: true });
      renderProfileTab();
    });
  }

  function initSubmitBuildDraft() {
    const prof = appInfo?.config?.profile || {};
    const stats = bridge.getSceneStats?.() || { placedCount: 0, buildName: "" };
    const sceneSrc = bridge.getSceneSources?.() || { vanillaCount: 0, moddedCount: 0, kits: [] };
    const activeBuildName = stats.buildName && stats.buildName !== "Browser Base" ? stats.buildName : "Untitled Prefab";
    // Always sync fresh metadata from active build + saved Profile so submission is autonomous
    submitDraft.name = activeBuildName;
    submitDraft.authors = prof.displayName || submitDraft.authors || "";
    submitDraft.youtube = prof.youtubeUrl || submitDraft.youtube || "";
    const firstModNexus = (sceneSrc.kits || [])
      .map((k) => {
        const rec = installedKits.find((ik) => String(ik.kit_id || "").toLowerCase() === String(k.kit_id || "").toLowerCase());
        return k.nexus_url || rec?.nexus?.url || "";
      })
      .find(Boolean);
    submitDraft.nexusmods = firstModNexus || prof.nexusProfileUrl || submitDraft.nexusmods || "";
    if (!submitDraft.description) {
      const modNames = (sceneSrc.kits || []).map((k) => k.kit_name || k.kit_id).filter(Boolean);
      const kindWord = submitDraft.dataset === "builds" ? "build" : "prefab";
      const modPhrase = modNames.length ? `using ${modNames.join(", ")}` : "(100% vanilla)";
      const byPhrase = prof.displayName ? ` by ${prof.displayName}` : "";
      submitDraft.description = `${activeBuildName} — ${stats.placedCount || 0}-piece ${kindWord} ${modPhrase}${byPhrase}.`.slice(0, 600);
    }
    if (stats.placedCount > 0) {
      try {
        const shot = bridge.captureViewportScreenshot?.({ width: 1280, height: 720 });
        if (shot?.dataUrl) submitDraft.coverDataUrl = shot.dataUrl;
      } catch {}
    }
    submitDraft.error = "";
    submitDraft.result = null;
  }

  function renderSubmitBuildTab() {
    const prof = appInfo?.config?.profile || {};
    const stats = bridge.getSceneStats?.() || { placedCount: 0, buildName: "" };
    const sceneSrc = bridge.getSceneSources?.() || { vanillaCount: 0, moddedCount: 0, kits: [] };
    const d = submitDraft;
    const kitsUsed = sceneSrc.kits || [];

    const modListRowsHtml = kitsUsed.length
      ? kitsUsed
          .map((k) => {
            const kitRec = installedKits.find((ik) => String(ik.kit_id || "").toLowerCase() === String(k.kit_id || "").toLowerCase());
            const nxUrl = k.nexus_url || kitRec?.nexus?.url || "";
            const ver = k.version || kitRec?.version || "";
            return `
              <div class="rsdw-submit-mod-row">
                <div>
                  <strong>${escapeHtml(k.kit_name || k.kit_id)}</strong>
                  ${ver ? `<span class="rsdw-muted"> v${escapeHtml(ver)}</span>` : ""}
                  <span class="rsdw-source-tag rsdw-source-tag--paks" style="margin-left:6px;">${k.piece_count || 0} pcs</span>
                </div>
                <div class="rsdw-muted" style="font-size:0.73rem;">
                  ${nxUrl ? `<button type="button" class="rsdw-link-btn" data-sub-url="${escapeHtml(nxUrl)}">${escapeHtml(nxUrl)} &#8599;</button>` : "Local mod kit (link Nexus page in Mod Kits to include URL)"}
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="rsdw-muted" style="font-size:0.78rem;">100% Vanilla build &mdash; no modded pieces detected.</div>`;

    managerBody.innerHTML = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
          <div>
            <strong>Creator Profile Attribution</strong>
            <div class="rsdw-muted" style="font-size:0.75rem;">
              ${
                prof.displayName || prof.discordUsername || prof.nexusProfileUrl
                  ? `${escapeHtml(prof.displayName || "(no name)")}${prof.discordUsername ? ` &bull; Discord: ${escapeHtml(prof.discordUsername)}` : ""}${prof.nexusProfileUrl ? ` &bull; Nexus Profile linked` : ""}`
                  : "No Builder Profile configured yet &mdash; set your name, Nexus profile & Discord handle to attach to submissions."
              }
            </div>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="sub-edit-profile" class="rsdw-btn rsdw-btn--sm">Edit Profile</button>
            <button type="button" id="sub-open-site" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Open RSDWBuilds.com/submit &#8599;</button>
          </div>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-form-grid">
          <label class="rsdw-field">
            <span>Submission Category</span>
            <select id="sub-dataset">
              <option value="prefabs" ${d.dataset === "prefabs" ? "selected" : ""}>Prefab (rsdwbuilds.com/prefabs/)</option>
              <option value="builds" ${d.dataset === "builds" ? "selected" : ""}>Full Build (rsdwbuilds.com/builds/)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Build / Prefab Name</span>
            <input id="sub-name" type="text" maxlength="80" value="${escapeHtml(d.name)}" placeholder="e.g. Tudor Tavern Prefab" />
          </label>
          <label class="rsdw-field">
            <span>Author(s)</span>
            <input id="sub-authors" type="text" value="${escapeHtml(d.authors)}" placeholder="YourName, CoBuilder" />
          </label>
          <label class="rsdw-field">
            <span>Nexus Mods Link (Mod or User Profile)</span>
            <input id="sub-nexus" type="url" value="${escapeHtml(d.nexusmods)}" placeholder="https://www.nexusmods.com/..." />
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>Description (max 600 chars)</span>
            <textarea id="sub-desc" rows="3" maxlength="600" placeholder="Short description shown on the RSDWBuilds.com gallery card...">${escapeHtml(d.description)}</textarea>
          </label>
          <label class="rsdw-field rsdw-field--full">
            <span>YouTube Showcase URL (Optional)</span>
            <input id="sub-youtube" type="url" value="${escapeHtml(d.youtube)}" placeholder="https://www.youtube.com/watch?v=..." />
          </label>
        </div>

        <div class="rsdw-submit-cover-row">
          <div class="rsdw-submit-cover-preview">
            ${d.coverDataUrl ? `<img src="${d.coverDataUrl}" alt="Cover preview" />` : `<span class="rsdw-muted">No screenshot yet</span>`}
          </div>
          <div class="rsdw-btn-row" style="flex-direction:column;align-items:flex-start;">
            <button type="button" id="sub-retake-shot" class="rsdw-btn rsdw-btn--sm">Capture 3D Viewport Shot</button>
            <button type="button" id="sub-pick-cover" class="rsdw-btn rsdw-btn--sm">Choose Cover Image...</button>
          </div>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>Modded Pieces &amp; Required Mod List</h3>
            <div class="rsdw-muted" style="font-size:0.75rem;">
              Active build: <strong>${stats.placedCount.toLocaleString()}</strong> total pieces (${(sceneSrc.vanillaCount || 0).toLocaleString()} vanilla, <strong>${(sceneSrc.moddedCount || 0).toLocaleString()} modded</strong>). Embedded automatically into <code>build.json</code>, the blueprint JSON, and <code>MOD_LIST.txt</code>.
            </div>
          </div>
        </div>
        <div class="rsdw-submit-mods-list">${modListRowsHtml}</div>
      </div>

      ${d.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(d.error)}</div>` : ""}
      ${
        d.result
          ? `<div class="rsdw-status-banner rsdw-status-banner--ok">
               Packaged <strong>${escapeHtml(d.result.defaultFileName)}</strong> (${(d.result.bytes / 1024).toFixed(1)} KB) with full modded piece metadata &amp; <code>MOD_LIST.txt</code>!
               <div class="rsdw-btn-row" style="margin-top:8px;">
                 <button type="button" id="sub-copy-modlist" class="rsdw-btn rsdw-btn--sm">Copy Mod List</button>
                 <button type="button" id="sub-open-site-after" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Open RSDWBuilds.com/submit &#8599;</button>
               </div>
             </div>`
          : ""
      }

      <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:10px;">
        <button type="button" id="sub-package-zip" class="rsdw-btn" ${d.busy || stats.placedCount === 0 ? "disabled" : ""}>
          ${d.busy ? "Packaging..." : "Save Submission .ZIP"}
        </button>
        <button type="button" id="sub-package-and-open" class="rsdw-btn rsdw-btn--primary" ${d.busy || stats.placedCount === 0 ? "disabled" : ""}>
          ${d.busy ? "Packaging Submission..." : stats.placedCount === 0 ? "Open or Build a Scene First" : "1-Click Package, Copy Mod List & Open Submit ↗"}
        </button>
      </div>
    `;

    const syncInputs = () => {
      submitDraft.dataset = managerBody.querySelector("#sub-dataset")?.value || "prefabs";
      submitDraft.name = managerBody.querySelector("#sub-name")?.value || "";
      submitDraft.authors = managerBody.querySelector("#sub-authors")?.value || "";
      submitDraft.nexusmods = managerBody.querySelector("#sub-nexus")?.value || "";
      submitDraft.description = managerBody.querySelector("#sub-desc")?.value || "";
      submitDraft.youtube = managerBody.querySelector("#sub-youtube")?.value || "";
    };
    for (const sel of ["#sub-dataset", "#sub-name", "#sub-authors", "#sub-nexus", "#sub-desc", "#sub-youtube"]) {
      managerBody.querySelector(sel)?.addEventListener("input", syncInputs);
      managerBody.querySelector(sel)?.addEventListener("change", syncInputs);
    }
    managerBody.querySelector("#sub-edit-profile")?.addEventListener("click", () => openManager("profile"));
    managerBody.querySelector("#sub-open-site")?.addEventListener("click", () => api.openExternalUrl?.("https://rsdwbuilds.com/submit/"));
    managerBody.querySelector("#sub-open-site-after")?.addEventListener("click", () => api.openExternalUrl?.("https://rsdwbuilds.com/submit/"));
    managerBody.querySelector("#sub-retake-shot")?.addEventListener("click", () => {
      syncInputs();
      const shot = bridge.captureViewportScreenshot?.({ width: 1280, height: 720 });
      if (shot?.dataUrl) submitDraft.coverDataUrl = shot.dataUrl;
      renderSubmitBuildTab();
    });
    managerBody.querySelector("#sub-pick-cover")?.addEventListener("click", async () => {
      syncInputs();
      const picked = await api.pickPresetImage?.();
      if (picked && !picked.canceled && picked.dataUrl) {
        submitDraft.coverDataUrl = picked.dataUrl;
        renderSubmitBuildTab();
      }
    });
    managerBody.querySelector("#sub-copy-modlist")?.addEventListener("click", async () => {
      if (submitDraft.result?.modListText) {
        try {
          await navigator.clipboard.writeText(submitDraft.result.modListText);
          bridge.showNotice?.("Copied submission Mod List to clipboard!");
        } catch {}
      }
    });
    for (const btn of managerBody.querySelectorAll("[data-sub-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.subUrl));
    }
    async function runSubmitPackaging({ openSubmitSite = false } = {}) {
      syncInputs();
      submitDraft.error = "";
      submitDraft.result = null;
      if (!submitDraft.name.trim()) {
        submitDraft.error = "Please enter a name for your build or prefab.";
        renderSubmitBuildTab();
        return;
      }
      submitDraft.busy = true;
      renderSubmitBuildTab();
      try {
        const exported = bridge.exportBuildJson?.({ build_name: submitDraft.name.trim() });
        if (!exported || !Array.isArray(exported.pieces) || !exported.pieces.length) {
          throw new Error("Your active scene has no building pieces to package.");
        }
        const requiredMods = (sceneSrc.kits || []).map((k) => {
          const rec = installedKits.find((ik) => String(ik.kit_id || "").toLowerCase() === String(k.kit_id || "").toLowerCase());
          return {
            kit_id: k.kit_id || rec?.kit_id || "",
            kit_name: k.kit_name || rec?.kit_name || k.kit_id || "",
            version: k.version || rec?.version || "",
            author: k.author || rec?.author || "",
            piece_count: k.piece_count || 0,
            ue_mount_roots: k.ue_mount_roots || rec?.ue_mount_roots || [],
            nexus_mod_id: k.nexus_mod_id || rec?.nexus?.modId || null,
            nexus_url: k.nexus_url || rec?.nexus?.url || "",
          };
        });
        const res = await api.packageRsdwBuildsSubmission({
          dataset: submitDraft.dataset,
          name: submitDraft.name.trim(),
          description: submitDraft.description.trim(),
          authors: submitDraft.authors,
          youtube: submitDraft.youtube.trim(),
          nexusmods: submitDraft.nexusmods.trim(),
          profile: appInfo?.config?.profile || {},
          buildJson: exported,
          requiredMods,
          coverDataUrl: submitDraft.coverDataUrl,
        });
        if (res && !res.canceled) {
          submitDraft.result = res;
          if (res.modListText) {
            try { await navigator.clipboard.writeText(res.modListText); } catch {}
          }
          if (openSubmitSite) {
            api.openExternalUrl?.("https://rsdwbuilds.com/submit/");
          }
        }
      } catch (err) {
        submitDraft.error = err?.message || String(err);
      } finally {
        submitDraft.busy = false;
        renderSubmitBuildTab();
      }
    }

    managerBody.querySelector("#sub-package-zip")?.addEventListener("click", () => runSubmitPackaging({ openSubmitSite: false }));
    managerBody.querySelector("#sub-package-and-open")?.addEventListener("click", () => runSubmitPackaging({ openSubmitSite: true }));
  }

  function renderAboutTab() {
    const extBtn = (label, url, sub = "") => `
      <button type="button" class="rsdw-about-link" data-about-url="${escapeHtml(url)}">
        <div>
          <strong>${escapeHtml(label)}</strong>
          ${sub ? `<div class="rsdw-muted">${escapeHtml(sub)}</div>` : ""}
        </div>
        <span class="rsdw-muted">&#8599;</span>
      </button>`;

    const cl = changelogState.data;
    const clSourceLabel = changelogState.loading
      ? "Syncing GitHub..."
      : cl?.source === "live"
      ? "Live from GitHub"
      : cl?.source === "cache"
      ? "Cached (GitHub)"
      : cl?.source === "offline-cache"
      ? "Offline Cache"
      : cl?.source === "stale-cache"
      ? "Cached (Offline Fallback)"
      : cl?.source === "offline-empty"
      ? "Strict Offline"
      : "GitHub Feed";
    const clSourceCls =
      cl?.source === "live" || cl?.source === "cache"
        ? "rsdw-source-tag--runeschema"
        : cl?.source === "offline-cache" || cl?.source === "stale-cache"
        ? "rsdw-source-tag--paks"
        : "rsdw-source-tag--base";

    const releasesHtml =
      cl?.releases?.length > 0
        ? `<div class="rsdw-cl-section">
             <div class="rsdw-cl-heading">Published Releases (${cl.releases.length})</div>
             <div class="rsdw-cl-list">
               ${cl.releases
                 .map(
                   (r) => `
                 <article class="rsdw-cl-item rsdw-cl-item--release">
                   <div class="rsdw-cl-item__head">
                     <span class="rsdw-cl-badge rsdw-cl-badge--release">${escapeHtml(r.tag)}</span>
                     <strong class="rsdw-cl-title">${escapeHtml(r.title)}</strong>
                     <span class="rsdw-cl-date">${escapeHtml(formatShortDate(r.publishedAt))}</span>
                     <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" data-about-url="${escapeHtml(r.url)}">View &#8599;</button>
                   </div>
                   ${
                     r.notes?.length
                       ? `<ul class="rsdw-cl-notes">${r.notes.map((line) => `<li>${escapeHtml(line.replace(/^[-*]\s*/, ""))}</li>`).join("")}</ul>`
                       : ""
                   }
                 </article>`
                 )
                 .join("")}
             </div>
           </div>`
        : "";

    const commitsHtml =
      cl?.commits?.length > 0
        ? `<div class="rsdw-cl-section">
             <div class="rsdw-cl-heading">Recent Fork Commits (${cl.commits.length})</div>
             <div class="rsdw-cl-list">
               ${cl.commits
                 .map(
                   (c) => `
                 <button type="button" class="rsdw-cl-commit" data-about-url="${escapeHtml(c.url)}" title="Open commit ${escapeHtml(c.shortSha)} on GitHub">
                   <span class="rsdw-cl-badge">${escapeHtml(c.shortSha)}</span>
                   <span class="rsdw-cl-commit__msg">${escapeHtml(c.subject)}</span>
                   <span class="rsdw-cl-commit__meta">${escapeHtml(c.author)} &bull; ${escapeHtml(formatShortDate(c.date))}</span>
                 </button>`
                 )
                 .join("")}
             </div>
           </div>`
        : "";

    const changelogBodyHtml = changelogState.loading && !cl
      ? `<div class="rsdw-cl-empty">Fetching latest releases &amp; commits from <code>gh0sted5456-us/RSDWBaseBuilder</code>...</div>`
      : releasesHtml || commitsHtml
      ? `${releasesHtml}${commitsHtml}`
      : `<div class="rsdw-cl-empty">${escapeHtml(changelogState.error || "No GitHub releases or commits loaded yet. Click Refresh to pull from GitHub.")}</div>`;

    const forkPanelHtml = `
      <section class="rsdw-about-panel" aria-label="This Fork">
        <div class="rsdw-card">
          <div class="rsdw-card__row" style="margin-bottom:6px;">
            <div>
              <span class="rsdw-source-tag rsdw-source-tag--runeschema">This Fork &bull; Desktop Studio</span>
              <h3 style="margin-top:6px;">Offline &amp; Modded Desktop Fork</h3>
            </div>
          </div>
          <p class="rsdw-muted" style="line-height:1.55;">
            Extends the core builder into a standalone Windows offline studio for <em>RuneScape: Dragonwilds</em> with UE 5.6.1 modded kit extraction &amp; automatic game-mod caching, Prop Builder &amp; RuneSchema cooking, real-time 3D World View, offline <code>.sav</code> World Edit, Strict Widget editing, and a zero-polling UE4SS Live Push/Capture/Sync bridge.
          </p>
          <div class="rsdw-about-contribs">
            <div class="rsdw-about-contribs__label">Fork Contributors</div>
            <div class="rsdw-about-contribs__list">
              <div class="rsdw-about-contrib">
                <strong>Hi im Tat</strong>
                <span>Contributor</span>
              </div>
              <div class="rsdw-about-contrib">
                <strong>J4S</strong>
                <span>Contributor</span>
              </div>
            </div>
          </div>
          <div class="rsdw-btn-row" style="margin-top:10px;">
            <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" data-about-url="https://github.com/gh0sted5456-us/RSDWBaseBuilder">Fork Repository &#8599;</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--accent" data-about-url="https://github.com/gh0sted5456-us/RSDWBaseBuilder/releases">Releases &#8599;</button>
            <button type="button" id="about-open-appdata" class="rsdw-btn rsdw-btn--sm">Open AppData</button>
          </div>
        </div>

        <div class="rsdw-card">
          <div class="rsdw-card__row">
            <div>
              <div class="rsdw-btn-row" style="gap:8px;margin-bottom:2px;">
                <h3>Fork Changelog</h3>
                <span class="rsdw-source-tag ${clSourceCls}">${escapeHtml(clSourceLabel)}</span>
              </div>
              <div class="rsdw-muted" style="font-size:0.74rem;">
                ${cl?.fetchedAt ? `Last synced ${escapeHtml(formatShortDate(cl.fetchedAt))} &bull; ` : ""}Pulled from GitHub releases &amp; commits (cached offline).
              </div>
            </div>
            <div class="rsdw-btn-row">
              <button type="button" id="about-refresh-changelog" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" ${changelogState.loading ? "disabled" : ""}>${changelogState.loading ? "Syncing..." : "Refresh"}</button>
              <button type="button" class="rsdw-btn rsdw-btn--sm" data-about-url="https://github.com/gh0sted5456-us/RSDWBaseBuilder/commits">History &#8599;</button>
            </div>
          </div>
          ${changelogState.error && (releasesHtml || commitsHtml) ? `<div class="rsdw-status-banner">${escapeHtml(changelogState.error)}</div>` : ""}
          <div class="rsdw-cl-scroll">${changelogBodyHtml}</div>
        </div>
      </section>
    `;

    const mainPanelHtml = `
      <section class="rsdw-about-panel" aria-label="Main Builder Upstream">
        <div class="rsdw-card">
          <div class="rsdw-card__row" style="margin-bottom:6px;">
            <div>
              <span class="rsdw-source-tag rsdw-source-tag--paks">Main Builder &bull; Original Upstream</span>
              <h3 style="margin-top:6px;">Original RSDW Base Builder</h3>
            </div>
          </div>
          <p class="rsdw-muted" style="line-height:1.55;">
            Built on the foundation of the original <strong>RSDW Base Builder</strong> web editor and Blender add-on, which pioneered the 3D building canvas, UE snap-plug math, vanilla piece catalog, and <code>rsdwtools.buildings.v1</code> blueprint format used across the community.
          </p>
          <div class="rsdw-about-grid">
            ${extBtn("RSDW Base Builder (Main / Blender Add-on)", "https://www.nexusmods.com/runescapedragonwilds/mods/231", "Original Blender extension & web builder")}
            ${extBtn("RSDW Builds", "https://rsdwbuilds.com/", "Community base blueprints & showcase")}
            ${extBtn("RSDW Archive", "https://rsdwarchive.com", "Game data & .usmap catalog archive")}
            ${extBtn("RSDW Tools / DevKit", "https://rsdwtools.com", "rsdwtools.buildings.v1 schema & tooling")}
            ${extBtn("RSDW Model", "https://rsdwmodel.com", "Vanilla WebAssets 3D building meshes")}
            ${extBtn("RuneSchema", "https://www.nexusmods.com/runescapedragonwilds/mods/570", "UE4SS modded building kit framework")}
          </div>
        </div>

        <div class="rsdw-card">
          <h3>Community Discord Servers</h3>
          <div class="rsdw-about-grid">
            ${extBtn("Official RS: Dragonwilds Discord", "https://discord.com/invite/rsdragonwilds", "Official Jagex community")}
            ${extBtn("RSDW Wiki Discord", "https://discord.com/invite/rsdwwiki", "Wiki contributors & game data")}
            ${extBtn("Creative & Sharing Discord", "https://discord.gg/hPJfrZxPss", "Base building & mod sharing")}
          </div>
        </div>

        <div class="rsdw-card">
          <h3>Open-Source Technologies</h3>
          <p class="rsdw-muted" style="line-height:1.55;">
            Powered by <strong>Electron</strong>, <strong>Three.js 0.184.0</strong> (vendored offline + Draco decoder), <strong>CUE4Parse</strong> (UE 5.6.1 IoStore/Pak extraction), <strong>UE4SS</strong> (zero-polling native C++ DLL bridge), and the public <strong>Nexus Mods v2 GraphQL API</strong>.
          </p>
        </div>
      </section>
    `;

    managerBody.innerHTML = `
      <div class="rsdw-card rsdw-about-hero">
        <span class="rsdw-source-tag rsdw-source-tag--runeschema">v${escapeHtml(appInfo?.appVersion || "1.0.0")} &bull; Community Project &bull; Catalog ${escapeHtml(appInfo?.catalogVersion || "local")}</span>
        <h3>RSDW Base Builder</h3>
        <p class="rsdw-about-tagline">
          A free, open community mod and building studio for <em>RuneScape: Dragonwilds</em> &mdash; built for players and modders with zero one-person advertising or personal branding plastered across the application.
        </p>
        <div class="rsdw-about-switcher" role="tablist" aria-label="About panel view">
          <button type="button" role="tab" class="${aboutViewMode === "split" ? "is-active" : ""}" data-about-view="split" aria-selected="${aboutViewMode === "split"}">Double Panel</button>
          <button type="button" role="tab" class="${aboutViewMode === "fork" ? "is-active" : ""}" data-about-view="fork" aria-selected="${aboutViewMode === "fork"}">This Fork</button>
          <button type="button" role="tab" class="${aboutViewMode === "main" ? "is-active" : ""}" data-about-view="main" aria-selected="${aboutViewMode === "main"}">Main Builder</button>
        </div>
      </div>

      <div class="rsdw-about-split rsdw-about-split--${escapeHtml(aboutViewMode)}">
        ${aboutViewMode === "main" ? "" : forkPanelHtml}
        ${aboutViewMode === "fork" ? "" : mainPanelHtml}
      </div>
    `;

    for (const btn of managerBody.querySelectorAll("[data-about-view]")) {
      btn.addEventListener("click", () => {
        aboutViewMode = btn.dataset.aboutView || "split";
        renderAboutTab();
      });
    }
    managerBody.querySelector("#about-open-appdata")?.addEventListener("click", () => api.openAppDataFolder());
    managerBody.querySelector("#about-refresh-changelog")?.addEventListener("click", () => loadGithubChangelog({ force: true }));
    for (const btn of managerBody.querySelectorAll("[data-about-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.aboutUrl));
    }
  }

  function renderExportTab() {
    const stats = bridge.getSceneStats?.() || { placedCount: 0, selectedCount: 0 };
    const sceneSrc = bridge.getSceneSources?.() || { vanillaCount: 0, moddedCount: 0, kits: [] };
    const projectParts = bridge.getProjectParts?.() || { buildName: "Untitled Project", totalVisible: stats.placedCount, selectedCount: stats.selectedCount || 0, parts: [] };
    const e = export3dOpts;

    // Seed checked parts with all project parts on first open
    if (!e.selectedPartIds.size && projectParts.parts.length) {
      for (const part of projectParts.parts) e.selectedPartIds.add(part.id);
    }
    const activeCollectionIds =
      e.scopeMode === "parts"
        ? projectParts.parts.filter((p) => e.selectedPartIds.has(p.id)).map((p) => p.id)
        : null;
    const scopePieceCount =
      e.scopeMode === "selected"
        ? projectParts.selectedCount
        : e.scopeMode === "parts"
        ? projectParts.parts.filter((p) => e.selectedPartIds.has(p.id)).reduce((acc, p) => acc + p.count, 0)
        : projectParts.totalVisible;

    const srcChips = [
      sceneSrc.vanillaCount ? `<span class="rsdw-source-tag rsdw-source-tag--base">Vanilla (${sceneSrc.vanillaCount})</span>` : "",
      ...(sceneSrc.kits || []).map(
        (k) => `<span class="rsdw-source-tag rsdw-source-tag--runeschema">${escapeHtml(k.kitName)} (${k.count})</span>`
      ),
    ]
      .filter(Boolean)
      .join("");

    const partChipsHtml = projectParts.parts.length
      ? projectParts.parts
          .map(
            (part) => `
          <label class="rsdw-chip ${e.selectedPartIds.has(part.id) ? "is-active" : ""}" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px;">
            <input type="checkbox" data-exp-part="${escapeHtml(part.id)}" ${e.selectedPartIds.has(part.id) ? "checked" : ""} style="width:13px;height:13px;margin:0;accent-color:#e3bb72;flex-shrink:0;" />
            <span>${escapeHtml(part.name)} (${part.count})</span>
          </label>`
          )
          .join("")
      : `<span class="rsdw-muted">No named collections yet — create collections in the right Inspector to split parts.</span>`;

    const ueEng = ue5EnvInfo?.selectedEngine || null;
    const ueProj = ue5EnvInfo?.selectedProject || null;
    const canRunUe5Cook = Boolean(ueEng && ueProj && scopePieceCount > 0 && !runeSchemaExpOpts.busy);

    const gameExportCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row">
          <div>
            <h3>Export for Game &mdash; Individual Pieces (<code>rsdwtools.buildings.v1</code>)</h3>
            <p class="rsdw-muted">Exports exact per-piece UE paths, transforms, anchor, and <code>required_mods</code> metadata for RSDWTools or direct Push to Game.</p>
            <div class="rsdw-btn-row" style="margin-top:8px;gap:6px;">
              ${srcChips || `<span class="rsdw-muted">Place pieces in the builder to export.</span>`}
            </div>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="exp-game-json" class="rsdw-btn rsdw-btn--primary" ${stats.placedCount === 0 ? "disabled" : ""}>Export Game JSON...</button>
            <button type="button" id="exp-push-live" class="rsdw-btn rsdw-btn--success" ${stats.placedCount === 0 ? "disabled" : ""}>Push to Game</button>
          </div>
        </div>
      </div>`;

    const scopeCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <h3>Project Scope</h3>
            <p class="rsdw-muted">Apply to the entire project, checked collections/parts, or your active 3D selection.</p>
          </div>
          <span class="rsdw-source-tag rsdw-source-tag--runeschema">${scopePieceCount.toLocaleString()} piece${scopePieceCount === 1 ? "" : "s"} in scope</span>
        </div>
        <div class="rsdw-filter-chips" style="margin-bottom:${e.scopeMode === "parts" ? "10px" : "0"};">
          <button type="button" class="rsdw-chip ${e.scopeMode === "all" ? "is-active" : ""}" data-exp-scope="all">All of Project (${projectParts.totalVisible})</button>
          <button type="button" class="rsdw-chip ${e.scopeMode === "parts" ? "is-active" : ""}" data-exp-scope="parts">Specific Parts / Collections (${projectParts.parts.length})</button>
          <button type="button" class="rsdw-chip ${e.scopeMode === "selected" ? "is-active" : ""}" data-exp-scope="selected" ${projectParts.selectedCount === 0 ? "disabled" : ""}>3D Selection Only (${projectParts.selectedCount})</button>
        </div>
        ${
          e.scopeMode === "parts"
            ? `<div class="rsdw-filter-chips rsdw-subbox" style="flex-direction:row;flex-wrap:wrap;padding:8px 10px;margin-bottom:0;">
                 ${partChipsHtml}
               </div>`
            : ""
        }
      </div>`;

    const model3dCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>Export Combined 3D Model &mdash; Blender / Unreal / Unity</h3>
            <p class="rsdw-muted">Bakes the in-scope pieces together and automatically pulls &amp; deduplicates all referenced PBR textures and shaders.</p>
          </div>
        </div>

        <div class="rsdw-form-grid">
          <label class="rsdw-field rsdw-field--full">
            <span>3D Output Format</span>
            <select id="exp3d-format">
              <option value="glb" ${e.format === "glb" ? "selected" : ""}>Single Combined .GLB Binary (All Textures &amp; PBR Shaders Embedded — Recommended for Blender / UE5 / Unity)</option>
              <option value="gltf_package" ${e.format === "gltf_package" ? "selected" : ""}>Blender Asset Folder (.GLB + Unpacked textures/*.png + materials.json + import_into_blender.py)</option>
              <option value="obj_package" ${e.format === "obj_package" ? "selected" : ""}>Wavefront .OBJ + .MTL Package (.OBJ + .MTL + Unpacked textures/*.png + import_into_blender.py)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Mesh Structure</span>
            <select id="exp3d-combine">
              <option value="merged" ${e.combineMode === "merged" ? "selected" : ""}>Single Combined Object (Merged by Material)</option>
              <option value="hierarchy" ${e.combineMode === "hierarchy" ? "selected" : ""}>Blender Hierarchy (Named Pieces &amp; Collections)</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Unit Scale</span>
            <select id="exp3d-scale">
              <option value="meters" ${e.scaleMode === "meters" ? "selected" : ""}>Meters (1.0 — Blender / glTF Native)</option>
              <option value="cm" ${e.scaleMode === "cm" ? "selected" : ""}>Centimeters (100&times; — Unreal Engine)</option>
            </select>
          </label>
        </div>

        <div class="rsdw-btn-row" style="gap:16px;margin:10px 0 12px;flex-wrap:wrap;">
          <label class="mod-filter-toggle">
            <input id="exp3d-center" type="checkbox" ${e.centerOrigin ? "checked" : ""} />
            <span>Center &amp; ground at world origin (0, 0, 0)</span>
          </label>
          ${
            e.format !== "glb"
              ? `<label class="mod-filter-toggle">
                   <input id="exp3d-bpy" type="checkbox" ${e.includeBlenderScript ? "checked" : ""} />
                   <span>Include <code>import_into_blender.py</code> helper</span>
                 </label>`
              : ""
          }
        </div>

        <div class="rsdw-btn-row">
          <button type="button" id="exp3d-run" class="rsdw-btn rsdw-btn--primary" ${scopePieceCount === 0 || e.busy ? "disabled" : ""}>
            ${e.busy ? "Building & Packing 3D Asset..." : e.format === "glb" ? `Export Combined .GLB (${scopePieceCount} pcs)...` : e.format === "gltf_package" ? `Export Blender Folder (${scopePieceCount} pcs)...` : `Export .OBJ + .MTL (${scopePieceCount} pcs)...`}
          </button>
          ${
            e.resultPath
              ? `<button type="button" id="exp3d-reveal" class="rsdw-btn">Show in Explorer</button>`
              : ""
          }
        </div>

        ${e.errorMsg ? `<div class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:10px;">${escapeHtml(e.errorMsg)}</div>` : ""}
        ${e.resultMsg ? `<div class="rsdw-status-banner rsdw-status-banner--ok" style="margin-top:10px;">${escapeHtml(e.resultMsg)}</div>` : ""}
      </div>`;

    const runeSchemaCardHtml = `
      <div id="rs-export-details" class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div>
            <h3>RuneSchema Building Piece Mod &amp; UE5 Cook</h3>
            <p class="rsdw-muted" style="margin-top:2px;">Export the in-scope parts (or whole project) as cook-ready RuneSchema building pieces with captured icons, registry, and optional UE 5.6 headless cook.</p>
          </div>
          <span class="rsdw-source-tag rsdw-source-tag--runeschema">RuneSchema</span>
        </div>

        <div class="rsdw-divider-top" style="margin-top:8px;padding-top:12px;">
          <div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;margin-bottom:10px;">
            <div style="width:110px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;gap:6px;">
              <div class="rsdw-icon-preview">
                ${
                  runeSchemaExpOpts.iconDataUrl
                    ? `<img src="${escapeHtml(runeSchemaExpOpts.iconDataUrl)}" alt="Piece Icon" style="width:100%;height:100%;object-fit:cover;" />`
                    : `<span class="rsdw-muted" style="font-size:0.7rem;text-align:center;padding:6px;">No Icon</span>`
                }
              </div>
              <button type="button" id="rs-snap-icon" class="rsdw-btn rsdw-btn--sm" style="width:100%;">Snap 3D Icon</button>
              <button type="button" id="rs-pick-icon" class="rsdw-btn rsdw-btn--sm" style="width:100%;">Pick Image...</button>
            </div>

            <div class="rsdw-form-grid" style="flex:1;">
              <label class="rsdw-field">
                <span>RuneSchema Mod ID</span>
                <input id="rs-mod-id" type="text" value="${escapeHtml(runeSchemaExpOpts.modId)}" placeholder="MyCastleKit" />
              </label>
              <label class="rsdw-field">
                <span>Mod Display Name</span>
                <input id="rs-mod-name" type="text" value="${escapeHtml(runeSchemaExpOpts.modName)}" placeholder="My Gingerbread Castle Kit" />
              </label>
              <label class="rsdw-field">
                <span>Author</span>
                <input id="rs-author" type="text" value="${escapeHtml(runeSchemaExpOpts.author)}" />
              </label>
              <label class="rsdw-field">
                <span>In-Game Collection Name</span>
                <input id="rs-collection" type="text" value="${escapeHtml(runeSchemaExpOpts.collectionName)}" />
              </label>
              <label class="rsdw-field">
                <span>Piece Output</span>
                <select id="rs-scope">
                  <option value="single" ${!runeSchemaExpOpts.splitByCollection ? "selected" : ""}>Single Combined Piece (from Scope)</option>
                  <option value="collections" ${runeSchemaExpOpts.splitByCollection ? "selected" : ""}>Separate Piece per Checked Collection</option>
                </select>
              </label>
              <label class="rsdw-field">
                <span>Build Menu Page (AddTo.PageIndex)</span>
                <select id="rs-page-index">
                  ${[
                    [0, "Page 0 — General"],
                    [1, "Page 1 — Crafting"],
                    [2, "Page 2 — Furniture"],
                    [3, "Page 3 — Decoration"],
                    [4, "Page 4 — Floors"],
                    [5, "Page 5 — Walls"],
                    [6, "Page 6 — Roofing"],
                    [7, "Page 7 — Beams & Pillars"],
                  ]
                    .map(([idx, lbl]) => `<option value="${idx}" ${Number(runeSchemaExpOpts.pageIndex ?? 3) === idx ? "selected" : ""}>${lbl}</option>`)
                    .join("")}
                </select>
              </label>
              <label class="rsdw-field">
                <span>Stability Profile (DT_StabilityProfile)</span>
                <select id="rs-stability-profile">
                  ${["Prop", "Tier1_Foundation", "Tier1_Base", "Tier1_Roof", "Tier2_Foundation", "Tier2_Base", "Tier2_Roof", "Tier3_Foundation", "Tier3_Base", "Tier3_Roof", "Tier4_Foundation", "Tier4_Base", "Station", "Default"]
                    .map((p) => `<option value="${p}" ${runeSchemaExpOpts.stabilityProfile === p ? "selected" : ""}>${p}</option>`)
                    .join("")}
                </select>
              </label>
              <label class="rsdw-field">
                <span>Placement Profile</span>
                <select id="rs-placement-profile">
                  ${["FloorPropProfile", "PropProfile", "FoundationProfile", "WallProfile", "RoofProfile"]
                    .map((p) => `<option value="${p}" ${runeSchemaExpOpts.placementProfile === p ? "selected" : ""}>${p}</option>`)
                    .join("")}
                </select>
              </label>
              <label class="rsdw-field rsdw-field--full">
                <span>UE 5.6 Collision Strategy</span>
                <select id="rs-collision-mode">
                  <option value="convex_close" ${(runeSchemaExpOpts.collisionMode || "convex_close") === "convex_close" ? "selected" : ""}>Auto Convex Hull (Close Profile — Recommended)</option>
                  <option value="complex_exact" ${runeSchemaExpOpts.collisionMode === "complex_exact" ? "selected" : ""}>Exact Mesh Profile (Complex as Simple — Archways &amp; Interiors)</option>
                  <option value="simple_box" ${runeSchemaExpOpts.collisionMode === "simple_box" ? "selected" : ""}>Tight Single Fitted Cube</option>
                  <option value="none" ${runeSchemaExpOpts.collisionMode === "none" ? "selected" : ""}>No Collision (Pass-Through)</option>
                </select>
              </label>
            </div>
          </div>

          <details class="rsdw-subbox" style="margin-bottom:10px;">
            <summary style="cursor:pointer;font-size:0.78rem;font-weight:700;">Optional: CurseForge Metadata (writes <code>curseforge.json</code> &amp; <code>CF_ID.txt</code>)</summary>
            <div class="rsdw-form-grid" style="margin-top:8px;">
              <label class="rsdw-field">
                <span>CurseForge Project ID</span>
                <input id="rs-cf-id" type="text" value="${escapeHtml(runeSchemaExpOpts.cfProjectId || "")}" placeholder="e.g. 1234567 (optional)" />
              </label>
              <label class="rsdw-field">
                <span>CurseForge Slug or URL</span>
                <input id="rs-cf-slug" type="text" value="${escapeHtml(runeSchemaExpOpts.cfSlug || "")}" placeholder="my-dragonwilds-kit" />
              </label>
              <label class="rsdw-field">
                <span>Release Type</span>
                <select id="rs-cf-release">
                  <option value="release" ${(runeSchemaExpOpts.cfReleaseType || "release") === "release" ? "selected" : ""}>Release</option>
                  <option value="beta" ${runeSchemaExpOpts.cfReleaseType === "beta" ? "selected" : ""}>Beta</option>
                  <option value="alpha" ${runeSchemaExpOpts.cfReleaseType === "alpha" ? "selected" : ""}>Alpha</option>
                </select>
              </label>
              <label class="rsdw-field">
                <span>Categories / Tags</span>
                <input id="rs-cf-cats" type="text" value="${escapeHtml(runeSchemaExpOpts.cfCategories || "")}" placeholder="Building, Decorations" />
              </label>
              <label class="rsdw-field rsdw-field--full">
                <span>CurseForge Summary</span>
                <input id="rs-cf-summary" type="text" value="${escapeHtml(runeSchemaExpOpts.cfSummary || "")}" placeholder="Short summary for CurseForge project listing (optional)" />
              </label>
            </div>
          </details>

          <div class="rsdw-subbox">
            <div class="rsdw-card__row">
              <div class="rsdw-muted" style="font-size:0.76rem;">UE 5.6 Engine: <span class="rsdw-mono">${escapeHtml(ueEng?.engineDir || "Not configured (optional for direct cook)")}</span></div>
              <button type="button" id="rs-pick-ue5" class="rsdw-btn rsdw-btn--sm">Browse UE5...</button>
            </div>
            <div class="rsdw-card__row">
              <div class="rsdw-muted" style="font-size:0.76rem;">RSDW <code>.uproject</code>: <span class="rsdw-mono">${escapeHtml(ueProj?.uprojectPath || "Not configured")}</span></div>
              <button type="button" id="rs-pick-uproj" class="rsdw-btn rsdw-btn--sm">Browse .uproject...</button>
            </div>
            <div class="rsdw-card__row">
              <div class="rsdw-muted" style="font-size:0.76rem;">IoStore Packager (<code>retoc.exe</code>): <span class="rsdw-mono">${escapeHtml(ue5EnvInfo?.retocPath || "Not found — will use RunUAT fallback")}</span></div>
              <span class="rsdw-source-tag ${ue5EnvInfo?.retocAvailable ? "rsdw-source-tag--runeschema" : "rsdw-source-tag--base"}">${ue5EnvInfo?.retocAvailable ? "retoc UE5_6 Ready" : "RunUAT"}</span>
            </div>
          </div>

          <div class="rsdw-btn-row" style="gap:14px;margin-bottom:10px;flex-wrap:wrap;">
            <label class="mod-filter-toggle">
              <input id="rs-unlock" type="checkbox" ${runeSchemaExpOpts.unlockByDefault ? "checked" : ""} />
              <span>Unlock pieces by default in RuneSchema (<code>Unlock: true</code>)</span>
            </label>
            <label class="mod-filter-toggle">
              <input id="rs-zero-stab" type="checkbox" ${runeSchemaExpOpts.zeroStabilityLoss ? "checked" : ""} />
              <span>Zero Stability Loss (<code>MaxStability: 100, Loss: 0</code>)</span>
            </label>
          </div>

          <div class="rsdw-btn-row">
            <button type="button" id="rs-export-run" class="rsdw-btn rsdw-btn--accent" ${scopePieceCount === 0 || runeSchemaExpOpts.busy ? "disabled" : ""}>
              ${runeSchemaExpOpts.busy ? "Working..." : `Export RuneSchema Source (${scopePieceCount} pcs)...`}
            </button>
            <button type="button" id="rs-export-cook" class="rsdw-btn rsdw-btn--success" ${!canRunUe5Cook ? "disabled" : ""} title="${canRunUe5Cook ? "Export source AND run headless UE 5.6 import + cook into paks/" : "Configure UE 5.6 Engine and .uproject above to enable direct headless cooking"}">
              Export &amp; Cook in UE5...
            </button>
            ${
              runeSchemaExpOpts.resultPath
                ? `<button type="button" id="rs-export-reveal" class="rsdw-btn">Show in Explorer</button>`
                : ""
            }
          </div>

          ${runeSchemaExpOpts.busy && runeSchemaExpOpts.cookLog ? `<div id="rs-cook-progress" class="rsdw-status-banner" style="margin-top:10px;">${escapeHtml(runeSchemaExpOpts.cookLog)}</div>` : ""}
          ${runeSchemaExpOpts.errorMsg ? `<div class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:10px;">${escapeHtml(runeSchemaExpOpts.errorMsg)}</div>` : ""}
          ${runeSchemaExpOpts.resultMsg ? `<div class="rsdw-status-banner rsdw-status-banner--ok" style="margin-top:10px;">${escapeHtml(runeSchemaExpOpts.resultMsg)}</div>` : ""}
        </div>
      </div>
    `;

    managerBody.innerHTML =
      exportSubTab === "3d"
        ? `${scopeCardHtml}${model3dCardHtml}`
        : exportSubTab === "runeschema"
          ? `${scopeCardHtml}${runeSchemaCardHtml}`
          : gameExportCardHtml;

    managerBody.querySelector("#exp-game-json")?.addEventListener("click", async () => {
      closeManager();
      await bridge.exportGameJsonDialog?.();
    });
    managerBody.querySelector("#exp-push-live")?.addEventListener("click", () => {
      openManager("live");
    });

    for (const btn of managerBody.querySelectorAll("[data-exp-scope]")) {
      btn.addEventListener("click", () => {
        export3dOpts.scopeMode = btn.dataset.expScope;
        renderExportTab();
      });
    }
    for (const cb of managerBody.querySelectorAll("[data-exp-part]")) {
      cb.addEventListener("change", () => {
        if (cb.checked) export3dOpts.selectedPartIds.add(cb.dataset.expPart);
        else export3dOpts.selectedPartIds.delete(cb.dataset.expPart);
        renderExportTab();
      });
    }

    managerBody.querySelector("#exp3d-format")?.addEventListener("change", (ev) => {
      export3dOpts.format = ev.target.value;
      renderExportTab();
    });
    managerBody.querySelector("#exp3d-combine")?.addEventListener("change", (ev) => {
      export3dOpts.combineMode = ev.target.value;
    });
    managerBody.querySelector("#exp3d-scale")?.addEventListener("change", (ev) => {
      export3dOpts.scaleMode = ev.target.value;
    });
    managerBody.querySelector("#exp3d-center")?.addEventListener("change", (ev) => {
      export3dOpts.centerOrigin = Boolean(ev.target.checked);
    });
    managerBody.querySelector("#exp3d-bpy")?.addEventListener("change", (ev) => {
      export3dOpts.includeBlenderScript = Boolean(ev.target.checked);
    });
    managerBody.querySelector("#exp3d-reveal")?.addEventListener("click", () => {
      if (export3dOpts.resultPath) api.revealInExplorer?.(export3dOpts.resultPath);
    });

    managerBody.querySelector("#exp3d-run")?.addEventListener("click", async () => {
      export3dOpts.busy = true;
      export3dOpts.errorMsg = "";
      export3dOpts.resultMsg = "";
      export3dOpts.resultPath = "";
      renderExportTab();
      try {
        const res = await bridge.export3dAsset({
          format: export3dOpts.format,
          combineMode: export3dOpts.combineMode,
          centerOrigin: export3dOpts.centerOrigin,
          scaleMode: export3dOpts.scaleMode,
          selectedOnly: export3dOpts.scopeMode === "selected",
          collectionIds: activeCollectionIds,
          includeBlenderScript: export3dOpts.includeBlenderScript,
        });
        const s = res.stats;
        if (res.format === "glb") {
          const saved = await api.saveBinaryFile({
            defaultName: res.defaultFileName,
            base64: res.binaryBase64,
          });
          if (!saved?.canceled) {
            export3dOpts.resultPath = saved.filePath;
            export3dOpts.resultMsg = `Exported ${s.pieceCount} pieces (${s.triangles.toLocaleString()} tris, ${s.materialCount} PBR materials, ${s.textureCount} embedded textures, ${formatBytes(saved.byteLength)}) to ${saved.filePath}`;
            bridge.showNotice?.(`Exported combined .GLB (${formatBytes(saved.byteLength)})`);
          }
        } else {
          const saved = await api.save3dPackage({
            defaultFolderName: res.defaultFolderName,
            files: res.files,
          });
          if (!saved?.canceled) {
            export3dOpts.resultPath = saved.outputDir;
            export3dOpts.resultMsg = `Exported ${saved.fileCount} files (${s.pieceCount} pieces, ${s.triangles.toLocaleString()} tris, ${s.materialCount} materials, ${s.textureCount} PNG textures, ${formatBytes(saved.totalBytes)}) to ${saved.outputDir}`;
            bridge.showNotice?.(`Exported Blender 3D package (${saved.fileCount} files)`);
          }
        }
      } catch (err) {
        export3dOpts.errorMsg = err?.message || String(err);
      } finally {
        export3dOpts.busy = false;
        renderExportTab();
      }
    });

    // Optional RuneSchema Mod Export & UE5 Cook handlers
    const rsDetails = managerBody.querySelector("#rs-export-details");
    rsDetails?.addEventListener("toggle", () => {
      runeSchemaExpOpts.open = rsDetails.open;
    });
    const syncRsInputs = () => {
      const v = (id) => managerBody.querySelector(id)?.value;
      if (v("#rs-mod-id") !== undefined) runeSchemaExpOpts.modId = v("#rs-mod-id").trim() || "CustomBaseKit";
      if (v("#rs-mod-name") !== undefined) runeSchemaExpOpts.modName = v("#rs-mod-name").trim() || runeSchemaExpOpts.modId;
      if (v("#rs-author") !== undefined) runeSchemaExpOpts.author = v("#rs-author").trim() || "Local Builder";
      if (v("#rs-collection") !== undefined) runeSchemaExpOpts.collectionName = v("#rs-collection").trim() || "Custom Builds";
      if (v("#rs-scope") !== undefined) runeSchemaExpOpts.splitByCollection = v("#rs-scope") === "collections";
      if (v("#rs-page-index") !== undefined) runeSchemaExpOpts.pageIndex = Number(v("#rs-page-index") || 4);
      if (v("#rs-stability-profile") !== undefined) runeSchemaExpOpts.stabilityProfile = v("#rs-stability-profile") || "Prop";
      if (v("#rs-placement-profile") !== undefined) runeSchemaExpOpts.placementProfile = v("#rs-placement-profile") || "FloorPropProfile";
      if (v("#rs-collision-mode") !== undefined) runeSchemaExpOpts.collisionMode = v("#rs-collision-mode") || "convex_close";
      if (v("#rs-cf-id") !== undefined) runeSchemaExpOpts.cfProjectId = v("#rs-cf-id").trim();
      if (v("#rs-cf-slug") !== undefined) runeSchemaExpOpts.cfSlug = v("#rs-cf-slug").trim();
      if (v("#rs-cf-release") !== undefined) runeSchemaExpOpts.cfReleaseType = v("#rs-cf-release") || "release";
      if (v("#rs-cf-cats") !== undefined) runeSchemaExpOpts.cfCategories = v("#rs-cf-cats").trim();
      if (v("#rs-cf-summary") !== undefined) runeSchemaExpOpts.cfSummary = v("#rs-cf-summary").trim();
      const ul = managerBody.querySelector("#rs-unlock");
      if (ul) runeSchemaExpOpts.unlockByDefault = Boolean(ul.checked);
      const zs = managerBody.querySelector("#rs-zero-stab");
      if (zs) runeSchemaExpOpts.zeroStabilityLoss = Boolean(zs.checked);
    };
    managerBody.querySelector("#rs-snap-icon")?.addEventListener("click", () => {
      syncRsInputs();
      const thumb = bridge.captureViewportThumbnail?.();
      if (thumb) {
        runeSchemaExpOpts.iconDataUrl = thumb;
        runeSchemaExpOpts.open = true;
        renderExportTab();
      }
    });
    managerBody.querySelector("#rs-pick-icon")?.addEventListener("click", async () => {
      syncRsInputs();
      const picked = await api.pickPresetImage?.();
      if (picked && !picked.canceled && picked.dataUrl) {
        runeSchemaExpOpts.iconDataUrl = picked.dataUrl;
        runeSchemaExpOpts.open = true;
        renderExportTab();
      }
    });
    managerBody.querySelector("#rs-pick-ue5")?.addEventListener("click", async () => {
      syncRsInputs();
      runeSchemaExpOpts.errorMsg = "";
      try {
        const res = await api.pickUe5Engine?.();
        if (res && !res.canceled) {
          ue5EnvInfo = await api.detectUe5?.();
        }
      } catch (err) {
        runeSchemaExpOpts.errorMsg = err?.message || String(err);
      }
      renderExportTab();
    });
    managerBody.querySelector("#rs-pick-uproj")?.addEventListener("click", async () => {
      syncRsInputs();
      const res = await api.pickUe5Project?.();
      if (res && !res.canceled) {
        ue5EnvInfo = await api.detectUe5?.();
        renderExportTab();
      }
    });
    managerBody.querySelector("#rs-export-reveal")?.addEventListener("click", () => {
      if (runeSchemaExpOpts.resultPath) api.revealInExplorer?.(runeSchemaExpOpts.resultPath);
    });

    async function runRuneSchemaPipeline({ runCook = false } = {}) {
      syncRsInputs();
      runeSchemaExpOpts.open = true;
      runeSchemaExpOpts.busy = true;
      runeSchemaExpOpts.errorMsg = "";
      runeSchemaExpOpts.resultMsg = "";
      runeSchemaExpOpts.resultPath = "";
      runeSchemaExpOpts.cookLog = runCook ? "Exporting source assets before UE5 cook..." : "";
      renderExportTab();
      try {
        if (!runeSchemaExpOpts.iconDataUrl) {
          const autoThumb = bridge.captureViewportThumbnail?.();
          if (autoThumb) runeSchemaExpOpts.iconDataUrl = autoThumb;
        }
        const pieces = (await bridge.exportRuneSchemaPieces({
          splitByCollection: runeSchemaExpOpts.splitByCollection,
          collectionIds: activeCollectionIds,
          selectedOnly: export3dOpts.scopeMode === "selected",
          pieceName: runeSchemaExpOpts.modName,
          iconDataUrl: runeSchemaExpOpts.iconDataUrl,
        })).map((p) => ({
          ...p,
          stationConfig: {
            placementProfile: runeSchemaExpOpts.placementProfile || "FloorPropProfile",
            stabilityProfile: runeSchemaExpOpts.stabilityProfile || "Prop",
            emitStabilityOverride: true,
            ...(runeSchemaExpOpts.zeroStabilityLoss
              ? { stabilityMax: 100, stabilityMin: 0, stabilityHorizontalLoss: 0, stabilityVerticalLoss: 0 }
              : {}),
          },
          collisionConfig: {
            mode: runeSchemaExpOpts.collisionMode || "convex_close",
            profileName: runeSchemaExpOpts.collisionMode === "none" ? "NoCollision" : "BlockAllDynamic",
            hullCount: 8,
            maxHullVerts: 16,
            hullPrecision: 100000,
            primitives: [],
          },
        }));
        const saved = await api.exportRuneSchemaMod({
          modId: runeSchemaExpOpts.modId,
          modName: runeSchemaExpOpts.modName,
          author: runeSchemaExpOpts.author,
          version: runeSchemaExpOpts.version,
          collectionName: runeSchemaExpOpts.collectionName,
          pageIndex: runeSchemaExpOpts.pageIndex,
          unlockByDefault: runeSchemaExpOpts.unlockByDefault,
          curseforge: {
            projectId: runeSchemaExpOpts.cfProjectId || "",
            slug: runeSchemaExpOpts.cfSlug || "",
            releaseType: runeSchemaExpOpts.cfReleaseType || "release",
            categories: runeSchemaExpOpts.cfCategories || "",
            summary: runeSchemaExpOpts.cfSummary || "",
          },
          pieces,
        });
        if (!saved || saved.canceled) return;
        runeSchemaExpOpts.resultPath = saved.outputDir;

        if (runCook) {
          runeSchemaExpOpts.cookLog = "Launching UnrealEditor-Cmd headless import & cook...";
          renderExportTab();
          const cooked = await api.runUe5Cook({
            modOutputDir: saved.outputDir,
            modId: saved.modId,
          });
          runeSchemaExpOpts.resultMsg = `Cooked RuneSchema mod "${saved.modId}" (${saved.pieceCount} piece(s), ${cooked.copiedPaks?.length || 0} pak file(s) staged) in ${saved.outputDir}`;
          bridge.showNotice?.(`Cooked RuneSchema mod "${saved.modId}"!`);
        } else {
          runeSchemaExpOpts.resultMsg = `Exported RuneSchema mod "${saved.modId}" (${saved.pieceCount} piece${saved.pieceCount === 1 ? "" : "s"}, ${saved.textureCount} PNG textures, ${saved.fileCount} files, ${formatBytes(saved.totalBytes)}) to ${saved.outputDir}`;
          bridge.showNotice?.(`Exported RuneSchema mod (${saved.pieceCount} pieces)`);
        }
      } catch (err) {
        runeSchemaExpOpts.errorMsg = err?.message || String(err);
      } finally {
        runeSchemaExpOpts.busy = false;
        renderExportTab();
      }
    }

    managerBody.querySelector("#rs-export-run")?.addEventListener("click", () => runRuneSchemaPipeline({ runCook: false }));
    managerBody.querySelector("#rs-export-cook")?.addEventListener("click", () => runRuneSchemaPipeline({ runCook: true }));
  }

  let companionApiInfo = null;
  let companionPaksDiff = null;

  async function refreshCompanionApiState() {
    try {
      companionApiInfo = await api.getCompanionApiInfo?.();
    } catch {}
    try {
      companionPaksDiff = await api.getCompanionPaksDiff?.();
    } catch {}
  }

  function renderLiveTab() {
    const ls = liveState || { online: false, inWorld: false, canSpawn: false, player: null, status: { state: "idle", message: "" } };
    const bh = bridgeHealth || null;
    const proc = bh?.gameProcess || { running: false, processName: "", pid: 0, platform: "" };
    const p = ls.player;
    const st = ls.status || {};
    const stats = bridge.getSceneStats?.() || { placedCount: 0 };
    const targets = bridgeInstalls?.targets || [];
    const bundledVer = bridgeInstalls?.bundled?.version || "1.1.0";
    const hasUe4ssTargets = targets.some((t) => t.ue4ssFound);
    const needsInstallOrUpdate = Boolean(bh?.ue4ssDetected && (!bh?.bridgeInstalled || bh?.bridgeNeedsUpdate || bh?.missingTargets?.length > 0));

    const sevTagCls =
      bh?.severity === "ok"
        ? "rsdw-source-tag--runeschema"
        : bh?.severity === "warn"
        ? "rsdw-source-tag--paks"
        : bh?.severity === "error"
        ? "rsdw-source-tag--error"
        : "rsdw-source-tag--disabled";

    const statusTag = `<span class="rsdw-source-tag ${sevTagCls}">${escapeHtml(bh?.pillLabel || (ls.inWorld ? "Live In-World" : ls.online ? "Game Running (Menu)" : "Game Offline"))}</span>`;

    const tile = (label, value, sub, tone = "muted") => `
      <div class="rsdw-health-tile is-${tone}">
        <span class="rsdw-health-tile__label">${escapeHtml(label)}</span>
        <strong class="rsdw-health-tile__value">${escapeHtml(value)}</strong>
        <span class="rsdw-health-tile__sub">${escapeHtml(sub)}</span>
      </div>`;

    const healthTilesHtml = `
      <div class="rsdw-health-grid">
        ${tile(
          "Game Process",
          proc.running ? "Running" : "Not Running",
          proc.running ? `${proc.platform || "UE5"} • PID ${proc.pid}` : "Launch RS: Dragonwilds",
          proc.running ? "ok" : "muted"
        )}
        ${tile(
          "UE4SS Companion Mod",
          bh?.bridgeInstalled ? (bh.bridgeNeedsUpdate ? "Update Ready" : `Installed v${bundledVer}`) : bh?.ue4ssDetected ? "Not Installed" : "UE4SS Missing",
          bh?.bridgeInstalled ? `${bh.installedCount} install(s) active` : bh?.ue4ssDetected ? "Click Install Bridge Mod" : "Open Game & Paks",
          bh?.bridgeInstalled && !bh.bridgeNeedsUpdate ? "ok" : bh?.ue4ssDetected ? "warn" : "muted"
        )}
        ${tile(
          "Bridge Transport",
          ls.online ? (ls.bridgeType === "native_dll" ? "Native DLL HTTP" : "Legacy Lua") : proc.running ? "No Signal" : "Standby",
          ls.online
            ? (ls.bridgeType === "native_dll" ? "Zero-polling :47835" : `${Math.max(0, Math.round(ls.playerAgeSec ?? 0))}s ago • player.json`)
            : proc.running ? "Restart game / install v2.0 DLL" : "Zero idle CPU",
          ls.online ? "ok" : proc.running ? "error" : "muted"
        )}
        ${tile(
          "In-World Spawn",
          ls.inWorld ? "Ready to Push" : ls.online ? "In Main Menu" : "Standby",
          ls.inWorld ? `${(p?.mountedModRoots?.length || 0)} mounted mod root(s)` : ls.online ? "Load into a world" : "Load world to push",
          ls.inWorld ? "ok" : ls.online ? "warn" : "muted"
        )}
      </div>`;

    const coordText = p
      ? `X: ${Math.round(p.x)}  Y: ${Math.round(p.y)}  Z: ${Math.round(p.z)}  •  Yaw: ${Math.round(p.yaw)}°${p.mapName ? `  •  Map: ${p.mapName}` : ""}  •  World Pieces: ${p.buildingCount.toLocaleString()}${p.mountedModRoots?.length ? `  •  Live Mods: ${p.mountedModRoots.length}` : ""}`
      : "Launch RuneScape: Dragonwilds with RSDWBuilderBridge installed to passively stream player coordinates.";

    const mc = liveMountCheck;
    const mountSummaryTag = !mc || stats.placedCount === 0
      ? `<span class="rsdw-source-tag rsdw-source-tag--disabled">Empty Build</span>`
      : mc.readyToPush
      ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">${mc.liveVerified ? "All Mods Mounted Live" : "All Mods Ready on Disk"}</span>`
      : `<span class="rsdw-source-tag rsdw-source-tag--disabled">Unmounted Mod Detected</span>`;

    const mountRowsHtml = mc && stats.placedCount > 0
      ? [
          mc.vanillaCount > 0
            ? `<div class="rsdw-card__row" style="padding:4px 0;">
                 <div class="rsdw-muted"><strong>Vanilla Base Game</strong> &bull; ${mc.vanillaCount} piece${mc.vanillaCount === 1 ? "" : "s"}</div>
                 <span class="rsdw-source-tag rsdw-source-tag--base">Always Mounted</span>
               </div>`
            : "",
          ...mc.mods.map((m) => {
            const isReady = m.status === "mounted_live" || m.status === "installed_on_disk";
            const tagCls = isReady
              ? "rsdw-source-tag--runeschema"
              : liveUiOpts.overrideModCheck
              ? "rsdw-source-tag--paks"
              : "rsdw-source-tag--disabled";
            const statusTxt = !isReady && liveUiOpts.overrideModCheck ? "Override Active" : m.statusLabel;
            const rootsTxt = m.ueMountRoots?.length ? ` &bull; <span class="rsdw-mono">${escapeHtml(m.ueMountRoots.join(", "))}</span>` : "";
            const primaryRoot = m.ueMountRoots?.[0] || "";
            const liveRoots = liveState?.player?.mountedModRoots || [];
            const curRemap = (liveUiOpts.modRootOverrides || {})[primaryRoot] || "";
            const remapHtml =
              primaryRoot && (!isReady || liveUiOpts.overrideModCheck)
                ? `<div class="rsdw-btn-row" style="margin-top:5px;gap:6px;">
                     <span class="rsdw-muted" style="font-size:0.74rem;">Pak / Mount Override:</span>
                     <select class="rsdw-console__select" data-mod-root-override="${escapeHtml(primaryRoot)}" style="max-width:260px;font-size:0.74rem;">
                       <option value="" ${!curRemap ? "selected" : ""}>Auto-Match by Piece Stem (Recommended)</option>
                       ${liveRoots
                         .map(
                           (r) =>
                             `<option value="${escapeHtml(r)}" ${curRemap === r ? "selected" : ""}>Remap &rarr; ${escapeHtml(r)}</option>`
                         )
                         .join("")}
                     </select>
                   </div>`
                : "";
            return `<div class="rsdw-divider-top" style="padding:4px 0;">
              <div class="rsdw-card__row">
                <div>
                  <strong>${escapeHtml(m.kitName)}</strong>${m.version ? ` <span class="rsdw-muted">v${escapeHtml(m.version)}</span>` : ""}
                  <span class="rsdw-muted"> &bull; ${m.pieceCount} piece${m.pieceCount === 1 ? "" : "s"}${rootsTxt}</span>
                </div>
                <span class="rsdw-source-tag ${tagCls}">${escapeHtml(statusTxt)}</span>
              </div>
              ${remapHtml}
            </div>`;
          }),
        ]
          .filter(Boolean)
          .join("")
      : `<div class="rsdw-muted">Place vanilla or modded pieces in the editor to verify game mount readiness.</div>`;

    const pushBlocked = Boolean(mc && !mc.readyToPush && !liveUiOpts.allowPartial && !liveUiOpts.overrideModCheck);

    const installsHtml = targets.length
      ? targets
          .map(
            (t) => `
          <div class="rsdw-kit-card">
            <div class="rsdw-card__row">
              <div>
                <div class="rsdw-btn-row" style="gap:6px;margin-bottom:2px;">
                  <strong>${escapeHtml(t.platform)}</strong>
                  ${
                    t.installed
                      ? `<span class="rsdw-source-tag rsdw-source-tag--runeschema">Installed v${escapeHtml(t.installedVersion || bundledVer)}</span>`
                      : t.ue4ssFound
                      ? `<span class="rsdw-source-tag rsdw-source-tag--paks">UE4SS Ready</span>`
                      : `<span class="rsdw-source-tag rsdw-source-tag--disabled">UE4SS Not Found</span>`
                  }
                </div>
                <div class="rsdw-muted rsdw-mono">${escapeHtml(t.modsDir || t.gameRoot)}</div>
              </div>
              <div class="rsdw-btn-row">
                ${
                  t.ue4ssFound
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-bridge-install="${escapeHtml(t.modsDir)}">${t.installed ? (t.needsUpdate ? "Update Mod" : "Reinstall") : "Install Bridge Mod"}</button>`
                    : ""
                }
                ${
                  t.installed
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-bridge-uninstall="${escapeHtml(t.modsDir)}">Uninstall</button>`
                    : ""
                }
              </div>
            </div>
          </div>`
          )
          .join("")
      : `<div class="rsdw-muted">No local UE4SS installs detected yet. Open <strong>Game &amp; Paks</strong> to browse to your game folder.</div>`;

    const compactStatusStripHtml = `
      <div class="rsdw-live-strip">
        <div class="rsdw-live-strip__left">
          ${statusTag}
          <span class="rsdw-plugin-light ${bridgeInstalls?.settingsMenuDetected ? "is-on" : "is-off"}" title="${bridgeInstalls?.settingsMenuDetected ? "Settings Menu UE4SS plugin detected — open F6 in-game for the RSDW Base Builder companion app" : "Settings Menu UE4SS plugin not detected"}">
            <i class="rsdw-plugin-light__dot"></i>
            <span>Settings Menu</span>
          </span>
          <span class="rsdw-live-strip__coords">${escapeHtml(p ? `XYZ ${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)} · Yaw ${Math.round(p.yaw)}°` : bh?.headline || "Game Offline")}</span>
        </div>
        <div class="rsdw-btn-row">
          ${p ? `<button type="button" id="live-sync-plane" class="rsdw-btn rsdw-btn--sm">Sync Plane Z</button><button type="button" id="live-copy-coords" class="rsdw-btn rsdw-btn--sm">Copy XYZ</button>` : ""}
          <button type="button" id="live-recheck-health" class="rsdw-btn rsdw-btn--sm">Recheck</button>
        </div>
      </div>`;

    const bridgeHealthCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:8px;">
          <div>
            <div class="rsdw-btn-row" style="gap:8px;margin-bottom:4px;">
              <h3>Bridge Health &amp; Process Monitor</h3>
              ${statusTag}
              <span class="rsdw-plugin-light ${bridgeInstalls?.settingsMenuDetected ? "is-on" : "is-off"}" title="${bridgeInstalls?.settingsMenuDetected ? "Settings Menu UE4SS plugin detected — open F6 in-game for the RSDW Base Builder companion app" : "Settings Menu UE4SS plugin not detected"}">
                <i class="rsdw-plugin-light__dot"></i>
                <span>Settings Menu</span>
              </span>
            </div>
            <div class="rsdw-card__headline">${escapeHtml(bh?.headline || "Checking game process and UE4SS bridge...")}</div>
            <div class="rsdw-muted" style="margin-top:2px;">${escapeHtml(bh?.detail || "")}</div>
          </div>
          <div class="rsdw-btn-row">
            ${
              hasUe4ssTargets
                ? `<button type="button" id="live-install-bridge-all" class="rsdw-btn rsdw-btn--sm ${needsInstallOrUpdate ? "rsdw-btn--success" : "rsdw-btn--info"}">${needsInstallOrUpdate ? "Install / Update Bridge Mod" : "Repair Bridge Mod"}</button>`
                : `<button type="button" id="live-open-game-tab" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Locate Game Folder</button>`
            }
            <button type="button" id="live-recheck-health" class="rsdw-btn rsdw-btn--sm">Recheck</button>
          </div>
        </div>
        ${healthTilesHtml}
        <div class="rsdw-card__row rsdw-divider-top" style="margin-top:10px;padding-top:10px;">
          <div class="rsdw-muted rsdw-mono" style="font-size:0.76rem;">${escapeHtml(coordText)}</div>
          <div class="rsdw-btn-row">
            <button type="button" id="live-sync-plane" class="rsdw-btn rsdw-btn--sm" ${!p ? "disabled" : ""}>Set Plane Z</button>
            <button type="button" id="live-copy-coords" class="rsdw-btn rsdw-btn--sm" ${!p ? "disabled" : ""}>Copy XYZ</button>
          </div>
        </div>
      </div>`;

    const pushBuildCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="margin-bottom:6px;">
          <div class="rsdw-btn-row" style="gap:8px;">
            <h3>Push Current Build to Game</h3>
            ${mountSummaryTag}
          </div>
          <button type="button" id="live-recheck-mounts" class="rsdw-btn rsdw-btn--sm">Verify Mounts</button>
        </div>
        <div class="rsdw-subbox" style="padding:8px 12px;">
          ${mountRowsHtml}
        </div>
        <div class="rsdw-form-grid">
          <label class="rsdw-field">
            <span>Placement Mode</span>
            <select id="live-spawn-mode">
              <option value="in_front_of_player" ${liveUiOpts.mode === "in_front_of_player" ? "selected" : ""}>In Front of Player</option>
              <option value="at_player" ${liveUiOpts.mode === "at_player" ? "selected" : ""}>At Player Feet</option>
              <option value="saved_world" ${liveUiOpts.mode === "saved_world" ? "selected" : ""}>Exact Saved World Coordinates</option>
            </select>
          </label>
          <label class="rsdw-field">
            <span>Forward Distance (cm)</span>
            <input id="live-forward-cm" type="number" step="50" value="${liveUiOpts.forwardCm}" ${liveUiOpts.mode !== "in_front_of_player" ? "disabled" : ""} />
          </label>
          <label class="rsdw-field">
            <span>Yaw Offset (deg)</span>
            <input id="live-yaw-offset" type="number" step="15" value="${liveUiOpts.yawOffset}" />
          </label>
          <label class="rsdw-field" style="justify-content:center;">
            <span class="mod-filter-toggle" style="margin-top:8px;">
              <input id="live-ghost-toggle" type="checkbox" ${liveUiOpts.ghost ? "checked" : ""} />
              <span>Spawn as Persistent Ghost Shells</span>
            </span>
            <span class="mod-filter-toggle" style="margin-top:6px;" title="Force submit all pieces even if a mod pak name changed or wasn't auto-detected (matches by piece name/stem or custom mount remap)">
              <input id="live-override-toggle" type="checkbox" ${liveUiOpts.overrideModCheck ? "checked" : ""} />
              <span>Override Mod Check (Force Push / Pak Rename)</span>
            </span>
            ${
              mc && !mc.readyToPush && !liveUiOpts.overrideModCheck
                ? `<span class="mod-filter-toggle" style="margin-top:6px;">
                     <input id="live-partial-toggle" type="checkbox" ${liveUiOpts.allowPartial ? "checked" : ""} />
                     <span>Allow partial push (skip unmounted mods)</span>
                   </span>`
                : ""
            }
          </label>
        </div>
        <div class="rsdw-btn-row">
          <button type="button" id="live-spawn-now" class="rsdw-btn rsdw-btn--success" ${stats.placedCount === 0 || pushBlocked ? "disabled" : ""}>Push Build to Game (${stats.placedCount} piece${stats.placedCount === 1 ? "" : "s"})</button>
          ${
            (st.failed_retryable || 0) > 0 && st.state !== "spawning"
              ? `<button type="button" id="live-retry-failed" class="rsdw-btn rsdw-btn--primary">Push Failed Pieces (${st.failed_retryable})</button>`
              : ""
          }
          <button type="button" id="live-cancel-spawn" class="rsdw-btn">Cancel Push</button>
          <button type="button" id="live-delete-ghosts" class="rsdw-btn rsdw-btn--danger">Delete In-Game Ghosts</button>
        </div>
        ${(() => {
          const total = Number(st.total || 0);
          const dispatched = Number(st.dispatched || 0);
          const failed = Number(st.failed || 0);
          const retryable = Number(st.failed_retryable || 0);
          const skipped = Number(st.skipped || 0);
          const recovered = Number(st.recovered_on_retry || 0);
          const samples = Array.isArray(st.failed_samples) ? st.failed_samples : [];
          if (!st.message && !total && !failed) return "";
          const isSpawning = st.state === "spawning";
          const isErr = st.state === "failed" || st.state === "missing_mods";
          const isWarn = !isErr && (failed > 0 || retryable > 0 || st.state === "complete_with_errors");
          const cls = isErr ? "rsdw-status-banner--error" : isWarn ? "" : st.state === "complete" ? "rsdw-status-banner--ok" : "";
          const pct = isSpawning && total > 0 ? Math.max(4, Math.min(100, Math.round(((dispatched + failed) / total) * 100))) : 0;
          const stateLabel = isSpawning ? "Spawning" : st.state === "complete_with_errors" ? "Partial" : st.state === "complete" ? "Complete" : (st.state || "idle");
          return `<div class="rsdw-status-banner ${cls}" style="${isWarn ? "border-color:rgba(251,191,36,0.48);background:rgba(245,158,11,0.10);" : ""}">
            <div class="rsdw-card__row" style="gap:8px;flex-wrap:wrap;">
              <div>
                <strong>[${escapeHtml(stateLabel)}]${st.build_name ? ` ${escapeHtml(st.build_name)}` : ""}</strong>
                ${isSpawning && Number(st.total_waves || 0) > 0 ? `<span style="margin-left:8px;color:#e6c278;">Wave <strong>${Number(st.current_wave || 1)}/${Number(st.total_waves)}</strong>${st.wave_label ? ` (${escapeHtml(st.wave_label)})` : ""}</span>` : ""}
                <span style="margin-left:8px;opacity:0.9;">Placed: <strong>${dispatched.toLocaleString()}</strong>/${total.toLocaleString()}</span>
                ${isSpawning && Number(st.eta_seconds || 0) > 0.5 ? `<span style="margin-left:8px;opacity:0.85;">~${Math.ceil(Number(st.eta_seconds))}s left</span>` : ""}
                <span style="margin-left:8px;${failed > 0 ? "color:#fca5a5;font-weight:700;" : "opacity:0.85;"}">Failed: ${failed.toLocaleString()}</span>
                ${skipped > 0 ? `<span style="margin-left:8px;opacity:0.85;">Skipped: ${skipped.toLocaleString()}</span>` : ""}
                ${recovered > 0 ? `<span style="margin-left:8px;color:#8ee6b4;">Recovered: ${recovered.toLocaleString()}</span>` : ""}
              </div>
              ${
                retryable > 0 && !isSpawning
                  ? `<button type="button" id="live-retry-failed-inline" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Push Failed Pieces (${retryable})</button>`
                  : ""
              }
            </div>
            ${isSpawning && total > 0 ? `<div style="height:5px;border-radius:999px;background:rgba(255,255,255,0.1);overflow:hidden;margin-top:6px;"><div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#e6c278,#34d399);transition:width 0.25s ease;"></div></div>` : ""}
            ${st.message ? `<div style="font-size:0.78rem;opacity:0.86;margin-top:4px;">${escapeHtml(st.message)}</div>` : ""}
            ${samples.length && !isSpawning ? `<div class="rsdw-mono" style="font-size:0.74rem;color:#fde68a;margin-top:5px;">Failed: ${escapeHtml(samples.join(", "))}${retryable > samples.length ? ` (+${retryable - samples.length} more)` : ""}</div>` : ""}
          </div>`;
        })()}
        ${liveUiOpts.errorMsg ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(liveUiOpts.errorMsg)}</div>` : ""}
        ${liveUiOpts.busyMsg ? `<div class="rsdw-status-banner rsdw-status-banner--ok">${escapeHtml(liveUiOpts.busyMsg)}</div>` : ""}
      </div>`;

    const purgeCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <h3>Purge Area (Player Buildings &amp; Phantom Decorations)</h3>
            <p class="rsdw-muted">Removes stuck/phantom bridge decorations (including from earlier sessions), world items, ghosts, and player building pieces within a chosen radius around your character. Safely ignores native world terrain &amp; map geometry.</p>
          </div>
        </div>
        <div class="rsdw-form-grid" style="margin-top:8px;">
          <label class="rsdw-field">
            <span>Purge Radius Around Player</span>
            <select id="live-purge-radius">
              ${[5, 10, 15, 25, 50, 100]
                .map(
                  (m) =>
                    `<option value="${m}" ${Number(liveUiOpts.purgeRadiusM || 15) === m ? "selected" : ""}>${m}m Radius (${m * 100} cm)</option>`
                )
                .join("")}
            </select>
          </label>
          <div class="rsdw-field" style="grid-column:span 2;justify-content:center;">
            <div class="rsdw-btn-row" style="gap:14px;flex-wrap:wrap;margin-top:6px;">
              <label class="mod-filter-toggle">
                <input id="live-purge-decor" type="checkbox" ${liveUiOpts.purgeDecorations !== false ? "checked" : ""} />
                <span>Phantom Decorations &amp; Props</span>
              </label>
              <label class="mod-filter-toggle">
                <input id="live-purge-buildings" type="checkbox" ${liveUiOpts.purgeBuildings !== false ? "checked" : ""} />
                <span>Player Building Pieces</span>
              </label>
              <label class="mod-filter-toggle">
                <input id="live-purge-ghosts" type="checkbox" ${liveUiOpts.purgeGhosts !== false ? "checked" : ""} />
                <span>Ghosts</span>
              </label>
            </div>
          </div>
        </div>
        <div class="rsdw-btn-row" style="margin-top:10px;flex-wrap:wrap;">
          <button type="button" id="live-purge-scan" class="rsdw-btn rsdw-btn--info">Scan Range</button>
          <button type="button" id="live-purge-run" class="rsdw-btn rsdw-btn--danger">${
            Date.now() < (liveUiOpts.purgeConfirmUntil || 0)
              ? `Confirm Purge (${Number(liveUiOpts.purgeRadiusM || 15)}m)?`
              : `Purge Area (${Number(liveUiOpts.purgeRadiusM || 15)}m)`
          }</button>
          <button type="button" id="live-clear-props" class="rsdw-btn rsdw-btn--sm">Clear Phantom Props (50m)</button>
        </div>
        ${liveUiOpts.purgeStatusMsg ? `<div class="rsdw-status-banner ${liveUiOpts.purgeStatusErr ? "rsdw-status-banner--error" : "rsdw-status-banner--ok"}" style="margin-top:8px;">${escapeHtml(liveUiOpts.purgeStatusMsg)}</div>` : ""}
      </div>`;

    const worldSavesCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <h3>Offline / Online World Save (.sav) Implanter &amp; World Edit Mode</h3>
            <p class="rsdw-muted">Directly read, inspect, implant, or remove buildings inside local offline saves OR downloaded/dedicated-server <code>.sav</code> files. Always verifies binary SPUD integrity and writes an automatic <code>.bak</code> backup first.</p>
          </div>
        </div>
        ${(() => {
          const wsState = worldSaveUi?.getState?.() || { saves: [], selectedPath: "", worldEditMode: false };
          const optsHtml = wsState.saves.length
            ? wsState.saves
                .map(
                  (s) =>
                    `<option value="${escapeHtml(s.filePath)}" ${s.filePath === wsState.selectedPath ? "selected" : ""}>${escapeHtml(s.name)}.sav (${s.pieceCount} pc${s.pieceCount === 1 ? "" : "s"})${s.isCustom ? " ★" : ""}</option>`
                )
                .join("")
            : `<option value="">No local .sav found — click Browse…</option>`;
          return `
          <div class="rsdw-form-grid" style="margin-top:8px;">
            <label class="rsdw-field" style="grid-column:span 2;">
              <span>Target World Save (.sav)</span>
              <div style="display:flex;gap:6px;">
                <select id="live-ws-select" style="flex:1;">${optsHtml}</select>
                <button type="button" id="live-ws-refresh" class="rsdw-btn rsdw-btn--sm" title="Refresh .sav list">↻</button>
                <button type="button" id="live-ws-browse" class="rsdw-btn rsdw-btn--sm">Browse .sav…</button>
              </div>
            </label>
            <label class="rsdw-field">
              <span>Implant Mode</span>
              <select id="live-ws-mode">
                <option value="append" ${liveUiOpts.savMode !== "replace" ? "selected" : ""}>Append to Existing World Buildings</option>
                <option value="replace" ${liveUiOpts.savMode === "replace" ? "selected" : ""}>Replace All World Buildings</option>
              </select>
            </label>
            <label class="rsdw-field">
              <span>World Offset XYZ (cm, optional)</span>
              <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;">
                <input id="live-ws-ox" type="number" step="100" value="${Number(liveUiOpts.savOffX || 0)}" placeholder="X" title="X offset cm" />
                <input id="live-ws-oy" type="number" step="100" value="${Number(liveUiOpts.savOffY || 0)}" placeholder="Y" title="Y offset cm" />
                <input id="live-ws-oz" type="number" step="50" value="${Number(liveUiOpts.savOffZ || 0)}" placeholder="Z" title="Z offset cm" />
              </div>
            </label>
          </div>
          <div class="rsdw-btn-row" style="margin-top:10px;flex-wrap:wrap;">
            <button type="button" id="live-ws-implant" class="rsdw-btn rsdw-btn--success" ${stats.placedCount === 0 || !wsState.selectedPath ? "disabled" : ""}>Implant Build into .sav (${stats.placedCount} pcs)</button>
            <button type="button" id="live-ws-inspect" class="rsdw-btn rsdw-btn--info" ${!wsState.selectedPath ? "disabled" : ""}>Load Save Buildings &amp; Map Overlay</button>
            <button type="button" id="live-ws-editmode" class="rsdw-btn ${wsState.worldEditMode ? "rsdw-btn--danger" : ""}">${wsState.worldEditMode ? "World Edit Mode: ON" : "Open World Edit Mode"}</button>
          </div>`;
        })()}
      </div>`;

    const captureCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row" style="align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <h3>Capture In-Game Base &rarr; Editor or Preset</h3>
            <p class="rsdw-muted">Reads live instanced &amp; actor building pieces (vanilla + modded) directly from <code>GlobalBuildingManager</code>. Use <strong>Sync Changes</strong> (or <strong>Auto-Sync</strong>) to pull added &amp; removed pieces into your current build without resetting your scene.</p>
            ${liveUiOpts.lastSyncSummary ? `<div class="rsdw-muted" style="margin-top:4px;font-size:0.75rem;color:#8ee6b4;">${escapeHtml(liveUiOpts.lastSyncSummary)}</div>` : ""}
          </div>
          <div class="rsdw-btn-row" style="flex-wrap:wrap;">
            <select id="live-capture-scope" class="rsdw-console__select">
              <option value="connected" ${(liveUiOpts.captureScope || "connected") === "connected" ? "selected" : ""}>Connected Build (Standing In/Next To)</option>
              <option value="radius:2500" ${liveUiOpts.captureScope === "radius:2500" ? "selected" : ""}>25m Radius</option>
              <option value="radius:5000" ${liveUiOpts.captureScope === "radius:5000" ? "selected" : ""}>50m Radius</option>
              <option value="radius:15000" ${liveUiOpts.captureScope === "radius:15000" ? "selected" : ""}>150m Radius</option>
              <option value="radius:0" ${liveUiOpts.captureScope === "radius:0" ? "selected" : ""}>Entire Loaded World</option>
            </select>
            <label class="mod-filter-toggle" title="Also capture unfinished ghost blueprints">
              <input id="live-capture-ghosts" type="checkbox" ${liveUiOpts.captureIncludeGhosts ? "checked" : ""} />
              <span>Ghosts</span>
            </label>
            <button type="button" id="live-capture-sync-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--emerald" title="Update Mode: compare against current build and apply only added, removed, or moved pieces (supports Ctrl+Z)">Sync Changes (Update)</button>
            <label class="mod-filter-toggle" title="Continuously pull added/removed in-game pieces every 5 seconds while you build">
              <input id="live-capture-autosync" type="checkbox" ${liveUiOpts.captureAutoSync ? "checked" : ""} />
              <span>Auto-Sync (5s)</span>
            </label>
            <button type="button" id="live-capture-import-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Import (Replace)</button>
            <button type="button" id="live-capture-preset-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--accent">Capture &amp; Save as Preset</button>
          </div>
        </div>
      </div>`;

    const companionCardHtml = `
      <div class="rsdw-card">
        <div class="rsdw-card__row">
          <div>
            <h3>Companion Mod (<code>RSDWBuilderBridge</code> v${escapeHtml(bundledVer)})</h3>
            <p class="rsdw-muted">Deploy locally or pull standalone Companion updates directly from GitHub.</p>
          </div>
          <div class="rsdw-btn-row">
            <button type="button" id="live-check-companion-upd" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Check GitHub</button>
            <button type="button" id="live-refresh-installs" class="rsdw-btn rsdw-btn--sm">Refresh</button>
          </div>
        </div>
        <div class="rsdw-kit-list" style="margin-top:8px;">${installsHtml}</div>
      </div>`;

    managerBody.innerHTML =
      liveSubTab === "purge"
        ? `${compactStatusStripHtml}${purgeCardHtml}`
        : liveSubTab === "saves"
          ? `${compactStatusStripHtml}${worldSavesCardHtml}`
          : liveSubTab === "bridge"
            ? `${bridgeHealthCardHtml}${companionCardHtml}`
            : `${compactStatusStripHtml}${pushBuildCardHtml}${captureCardHtml}`;

    managerBody.querySelector("#live-spawn-mode")?.addEventListener("change", (e) => {
      liveUiOpts.mode = e.target.value;
      renderLiveTab();
    });
    managerBody.querySelector("#live-forward-cm")?.addEventListener("change", (e) => {
      liveUiOpts.forwardCm = Number(e.target.value) || 0;
    });
    managerBody.querySelector("#live-yaw-offset")?.addEventListener("change", (e) => {
      liveUiOpts.yawOffset = Number(e.target.value) || 0;
    });
    managerBody.querySelector("#live-ghost-toggle")?.addEventListener("change", (e) => {
      liveUiOpts.ghost = Boolean(e.target.checked);
    });
    managerBody.querySelector("#live-override-toggle")?.addEventListener("change", (e) => {
      liveUiOpts.overrideModCheck = Boolean(e.target.checked);
      renderLiveTab();
    });
    for (const sel of managerBody.querySelectorAll("[data-mod-root-override]")) {
      sel.addEventListener("change", (e) => {
        const fromRoot = sel.dataset.modRootOverride;
        liveUiOpts.modRootOverrides = liveUiOpts.modRootOverrides || {};
        if (e.target.value) liveUiOpts.modRootOverrides[fromRoot] = e.target.value;
        else delete liveUiOpts.modRootOverrides[fromRoot];
      });
    }
    managerBody.querySelector("#live-partial-toggle")?.addEventListener("change", (e) => {
      liveUiOpts.allowPartial = Boolean(e.target.checked);
      renderLiveTab();
    });
    managerBody.querySelector("#live-recheck-mounts")?.addEventListener("click", async () => {
      await refreshLiveMountCheck();
      renderLiveTab();
    });
    managerBody.querySelector("#live-capture-scope")?.addEventListener("change", (e) => {
      liveUiOpts.captureScope = e.target.value;
    });
    managerBody.querySelector("#live-capture-ghosts")?.addEventListener("change", (e) => {
      liveUiOpts.captureIncludeGhosts = Boolean(e.target.checked);
    });

    managerBody.querySelector("#live-sync-plane")?.addEventListener("click", () => {
      if (!p) return;
      const planeInput = document.getElementById("free-plane-z");
      if (planeInput) {
        planeInput.value = String(Math.round(p.z - 88));
        planeInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      bridge.showNotice(`Plane Z synced to player (${Math.round(p.z - 88)} cm)`);
    });
    managerBody.querySelector("#live-copy-coords")?.addEventListener("click", async () => {
      if (!p) return;
      const txt = `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)} (yaw ${Math.round(p.yaw)})`;
      try { await navigator.clipboard.writeText(txt); } catch {}
      bridge.showNotice(`Copied player XYZ: ${txt}`);
    });

    managerBody.querySelector("#live-spawn-now")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      liveUiOpts.errorMsg = "";
      liveUiOpts.busyMsg = "Sending build to in-game RSDWBuilderBridge...";
      if (btn) btn.disabled = true;
      try {
        const buildJson = bridge.exportBuildJson({});
        if (!buildJson || !Array.isArray(buildJson.pieces) || !buildJson.pieces.length) {
          throw new Error("Current build has 0 building pieces to push.");
        }
        const check = await api.verifyBuildMounts?.(buildJson);
        if (check) liveMountCheck = check;
        if (check && !check.readyToPush && !liveUiOpts.allowPartial && !liveUiOpts.overrideModCheck) {
          const names = check.mods
            .filter((m) => m.status !== "mounted_live" && m.status !== "installed_on_disk")
            .map((m) => `${m.kitName} (${m.statusLabel})`)
            .join(", ");
          throw new Error(`Push blocked — unmounted mod(s): ${names}. Enable them in game, or check "Override Mod Check (Force Push)".`);
        }
        const res = await api.spawnInGame({
          buildJson,
          mode: liveUiOpts.mode,
          ghost: liveUiOpts.ghost,
          freeBuild: !liveUiOpts.ghost,
          allowPartial: liveUiOpts.allowPartial,
          overrideModCheck: Boolean(liveUiOpts.overrideModCheck),
          modRootOverrides: liveUiOpts.modRootOverrides || {},
          forwardCm: liveUiOpts.forwardCm,
          yawOffset: liveUiOpts.yawOffset,
        });
        const queuedCount = Number(res?.total ?? buildJson.pieces.length);
        const waveNote = res?.totalWaves ? ` in ${res.totalWaves} bottom-up waves` : "";
        liveUiOpts.busyMsg = `Spawning ${queuedCount} piece(s)${waveNote} via RSDWBuilderBridge${res?.remapped ? ` (${res.remapped} remapped)` : ""}…`;
        bridge.showNotice(`Pushed ${queuedCount} piece(s)${waveNote} to game!`);
        // Immediately pull live status & start active progress polling until spawning completes
        await pollLiveBridge({ force: true });
        syncLivePollLifecycle();
      } catch (err) {
        liveUiOpts.busyMsg = "";
        liveUiOpts.errorMsg = err?.message || String(err);
        bridge.showNotice?.(`Push failed: ${liveUiOpts.errorMsg}`);
      } finally {
        if (btn) btn.disabled = false;
      }
      renderLiveTab();
    });

    async function triggerRetryFailedPieces(triggerBtn) {
      if (triggerBtn) triggerBtn.disabled = true;
      liveUiOpts.errorMsg = "";
      liveUiOpts.busyMsg = "Re-pushing failed piece(s) to live game…";
      renderLiveTab();
      try {
        const res = await api.retryFailedInGameSpawn({ zLiftCm: 0.5 });
        liveUiOpts.busyMsg = `Retrying ${res?.total || 0} failed piece(s) in-game…`;
        bridge.showNotice?.(`Retrying ${res?.total || 0} failed piece(s) in-game!`);
        await pollLiveBridge({ force: true });
        syncLivePollLifecycle();
      } catch (err) {
        liveUiOpts.busyMsg = "";
        liveUiOpts.errorMsg = err?.message || String(err);
        bridge.showNotice?.(`Retry failed: ${liveUiOpts.errorMsg}`);
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
      renderLiveTab();
    }
    managerBody.querySelector("#live-retry-failed")?.addEventListener("click", (e) => triggerRetryFailedPieces(e.currentTarget));
    managerBody.querySelector("#live-retry-failed-inline")?.addEventListener("click", (e) => triggerRetryFailedPieces(e.currentTarget));

    managerBody.querySelector("#live-cancel-spawn")?.addEventListener("click", async () => {
      await api.cancelInGameSpawn();
      liveUiOpts.busyMsg = "Sent cancel request to game bridge.";
      renderLiveTab();
    });
    managerBody.querySelector("#live-delete-ghosts")?.addEventListener("click", async () => {
      await api.deleteInGameGhosts();
      liveUiOpts.busyMsg = "Sent delete_ghosts request to game bridge.";
      renderLiveTab();
    });

    // Purge Area & Clear Phantom Props controls
    const resetLivePurgeConfirm = () => {
      liveUiOpts.purgeConfirmUntil = 0;
      if (liveUiOpts._purgeConfirmTimer) {
        clearTimeout(liveUiOpts._purgeConfirmTimer);
        liveUiOpts._purgeConfirmTimer = 0;
      }
    };
    managerBody.querySelector("#live-purge-radius")?.addEventListener("change", (e) => {
      liveUiOpts.purgeRadiusM = Number(e.target.value) || 15;
      resetLivePurgeConfirm();
      renderLiveTab();
    });
    managerBody.querySelector("#live-purge-decor")?.addEventListener("change", (e) => {
      liveUiOpts.purgeDecorations = Boolean(e.target.checked);
      resetLivePurgeConfirm();
    });
    managerBody.querySelector("#live-purge-buildings")?.addEventListener("change", (e) => {
      liveUiOpts.purgeBuildings = Boolean(e.target.checked);
      resetLivePurgeConfirm();
    });
    managerBody.querySelector("#live-purge-ghosts")?.addEventListener("change", (e) => {
      liveUiOpts.purgeGhosts = Boolean(e.target.checked);
      resetLivePurgeConfirm();
    });

    async function runLivePurgeArea(dryRun, triggerBtn) {
      const radiusM = Number(liveUiOpts.purgeRadiusM || 15);
      const includeDecorations = liveUiOpts.purgeDecorations !== false;
      const includeBuildings = liveUiOpts.purgeBuildings !== false;
      const includeGhosts = liveUiOpts.purgeGhosts !== false;
      if (!includeDecorations && !includeBuildings && !includeGhosts) {
        liveUiOpts.purgeStatusErr = true;
        liveUiOpts.purgeStatusMsg = "Select at least one category to scan or purge.";
        renderLiveTab();
        return;
      }
      if (triggerBtn) triggerBtn.disabled = true;
      liveUiOpts.purgeStatusErr = false;
      liveUiOpts.purgeStatusMsg = dryRun ? `Scanning objects within ${radiusM}m…` : `Purging selected objects within ${radiusM}m…`;
      renderLiveTab();
      try {
        const res = await api.purgeInGameArea({
          radiusCm: Math.round(radiusM * 100),
          includeBuildings,
          includeDecorations,
          includeGhosts,
          dryRun: Boolean(dryRun),
        });
        liveUiOpts.purgeStatusErr = false;
        liveUiOpts.purgeStatusMsg =
          res?.message || (dryRun ? `Found ${res?.total || 0} object(s) within ${radiusM}m.` : `Purged ${res?.deleted || 0} object(s).`);
        bridge.showNotice?.(liveUiOpts.purgeStatusMsg);
        if (!dryRun) await pollLiveBridge({ force: true });
      } catch (err) {
        liveUiOpts.purgeStatusErr = true;
        liveUiOpts.purgeStatusMsg = err?.message || String(err);
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
      renderLiveTab();
    }

    managerBody.querySelector("#live-purge-scan")?.addEventListener("click", (e) => {
      resetLivePurgeConfirm();
      runLivePurgeArea(true, e.currentTarget);
    });
    managerBody.querySelector("#live-purge-run")?.addEventListener("click", (e) => {
      const radiusM = Number(liveUiOpts.purgeRadiusM || 15);
      if (Date.now() > (liveUiOpts.purgeConfirmUntil || 0)) {
        liveUiOpts.purgeConfirmUntil = Date.now() + 6000;
        liveUiOpts.purgeStatusErr = false;
        liveUiOpts.purgeStatusMsg = `Click "Confirm Purge (${radiusM}m)?" again within 6 seconds to permanently delete selected items in range.`;
        if (liveUiOpts._purgeConfirmTimer) clearTimeout(liveUiOpts._purgeConfirmTimer);
        liveUiOpts._purgeConfirmTimer = setTimeout(() => {
          liveUiOpts.purgeConfirmUntil = 0;
          if (!managerBackdrop.hidden && activeTab === "live") renderLiveTab();
        }, 6200);
        renderLiveTab();
        return;
      }
      resetLivePurgeConfirm();
      runLivePurgeArea(false, e.currentTarget);
    });
    managerBody.querySelector("#live-clear-props")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (btn) btn.disabled = true;
      liveUiOpts.purgeStatusErr = false;
      liveUiOpts.purgeStatusMsg = "Sweeping phantom decorative props within 50m…";
      renderLiveTab();
      try {
        const res = await api.clearInGameProps({ radiusCm: 5000 });
        liveUiOpts.purgeStatusMsg = res?.message || `Cleared ${res?.deleted || 0} decorative prop(s) within 50m.`;
        bridge.showNotice?.(liveUiOpts.purgeStatusMsg);
      } catch (err) {
        liveUiOpts.purgeStatusErr = true;
        liveUiOpts.purgeStatusMsg = err?.message || String(err);
      } finally {
        if (btn) btn.disabled = false;
      }
      renderLiveTab();
    });
    async function runLiveCaptureWorkflow({ openSavePreset = false, updateMode = false, silent = false } = {}) {
      if (!silent) {
        liveUiOpts.errorMsg = "";
        liveUiOpts.busyMsg = updateMode
          ? "Syncing live changes from RuneScape: Dragonwilds..."
          : "Capturing live building pieces from RuneScape: Dragonwilds...";
        renderLiveTab();
      }
      try {
        const scope = String(liveUiOpts.captureScope || "connected");
        const mode = scope === "connected" ? "connected" : "radius";
        const radiusCm = scope.startsWith("radius:") ? Number(scope.slice(7)) : 5000;
        const capRes = await api.captureInGame({
          mode,
          radiusCm,
          includeGhosts: Boolean(liveUiOpts.captureIncludeGhosts),
        });
        let capturedData = capRes?.data || null;
        if (!capturedData) {
          const loaded = await api.readCapturedBuild();
          capturedData = loaded?.data || null;
        }
        if (!capturedData || !Array.isArray(capturedData.pieces) || !capturedData.pieces.length) {
          throw new Error("Capture returned 0 building pieces. Make sure you are loaded into a world near a structure.");
        }
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
        capturedData.name = `In-Game Base (${stamp})`;

        if (updateMode && typeof bridge.syncBuildJsonData === "function") {
          const syncRes = await bridge.syncBuildJsonData(capturedData, { filename: "InGame_LiveSync.json" });
          const summary = `Last sync ${new Date().toLocaleTimeString()}: +${syncRes.added} added, -${syncRes.removed} removed${syncRes.updated ? `, ~${syncRes.updated} moved` : ""} (=${syncRes.unchanged} kept${syncRes.skipped ? `, ${syncRes.skipped} unmapped` : ""})`;
          liveUiOpts.lastSyncSummary = summary;
          liveUiOpts.busyMsg = "";
          if (!silent) {
            await activateWorkspaceView("builder");
          } else if (!managerBackdrop.hidden && activeTab === "live") {
            renderLiveTab();
          }
          return;
        }

        const impRes = await bridge.importBuildJsonData(capturedData, {
          filename: "InGame_Capture.json",
          append: false,
        });
        liveUiOpts.busyMsg = "";
        liveUiOpts.lastSyncSummary = `Imported ${impRes.imported} pieces at ${new Date().toLocaleTimeString()}${impRes.skipped ? ` (${impRes.skipped} unmapped)` : ""}`;
        await activateWorkspaceView("builder");
        bridge.showNotice?.(
          `Captured ${impRes.imported} live piece(s) from game${impRes.skipped ? ` (${impRes.skipped} unmapped skipped)` : ""}!`
        );
        if (openSavePreset) {
          // Allow instanced meshes & textures to upload so Save Preset snaps a crisp 3D cover thumbnail
          await new Promise((r) => setTimeout(r, 950));
          homeHub.openSavePresetModal({});
        }
      } catch (err) {
        liveUiOpts.busyMsg = "";
        if (!silent) {
          liveUiOpts.errorMsg = err?.message || String(err);
          renderLiveTab();
        }
      }
    }

    function syncAutoCaptureTimer() {
      if (liveUiOpts._autoSyncTimer) {
        clearInterval(liveUiOpts._autoSyncTimer);
        liveUiOpts._autoSyncTimer = 0;
      }
      if (liveUiOpts.captureAutoSync) {
        liveUiOpts._autoSyncTimer = setInterval(() => {
          if (!liveUiOpts.captureAutoSync || liveUiOpts._autoSyncInFlight) return;
          liveUiOpts._autoSyncInFlight = true;
          runLiveCaptureWorkflow({ updateMode: true, silent: true }).finally(() => {
            liveUiOpts._autoSyncInFlight = false;
          });
        }, 5000);
      }
    }

    managerBody.querySelector("#live-capture-sync-btn")?.addEventListener("click", () => {
      runLiveCaptureWorkflow({ updateMode: true });
    });
    managerBody.querySelector("#live-capture-autosync")?.addEventListener("change", (e) => {
      liveUiOpts.captureAutoSync = Boolean(e.target.checked);
      syncAutoCaptureTimer();
      bridge.showNotice?.(
        liveUiOpts.captureAutoSync
          ? "Live Capture Auto-Sync ON (pulling added/removed pieces every 5s)"
          : "Live Capture Auto-Sync OFF"
      );
      if (liveUiOpts.captureAutoSync) {
        runLiveCaptureWorkflow({ updateMode: true, silent: false });
      } else {
        renderLiveTab();
      }
    });
    managerBody.querySelector("#live-capture-import-btn")?.addEventListener("click", () => {
      runLiveCaptureWorkflow({ openSavePreset: false, updateMode: false });
    });
    managerBody.querySelector("#live-capture-preset-btn")?.addEventListener("click", () => {
      runLiveCaptureWorkflow({ openSavePreset: true, updateMode: false });
    });

    // World Save (.sav) Implanter & World Edit Mode handlers inside Live Game tab
    managerBody.querySelector("#live-ws-select")?.addEventListener("change", (e) => {
      if (worldSaveUi) worldSaveUi.loadActiveSave({ savPath: e.target.value, loadIntoScene: false });
      renderLiveTab();
    });
    managerBody.querySelector("#live-ws-mode")?.addEventListener("change", (e) => {
      liveUiOpts.savMode = e.target.value;
    });
    managerBody.querySelector("#live-ws-ox")?.addEventListener("input", (e) => { liveUiOpts.savOffX = Number(e.target.value || 0); });
    managerBody.querySelector("#live-ws-oy")?.addEventListener("input", (e) => { liveUiOpts.savOffY = Number(e.target.value || 0); });
    managerBody.querySelector("#live-ws-oz")?.addEventListener("input", (e) => { liveUiOpts.savOffZ = Number(e.target.value || 0); });
    managerBody.querySelector("#live-ws-refresh")?.addEventListener("click", async () => {
      await worldSaveUi?.refreshSavesList({ autoReadIfActive: false });
      renderLiveTab();
    });
    managerBody.querySelector("#live-ws-browse")?.addEventListener("click", async () => {
      await worldSaveUi?.browseForSave();
      renderLiveTab();
    });
    managerBody.querySelector("#live-ws-implant")?.addEventListener("click", async () => {
      liveUiOpts.errorMsg = "";
      liveUiOpts.busyMsg = "";
      try {
        const savPath = managerBody.querySelector("#live-ws-select")?.value || worldSaveUi?.getState?.()?.selectedPath || "";
        const offsetCm = {
          x: Number(liveUiOpts.savOffX || 0),
          y: Number(liveUiOpts.savOffY || 0),
          z: Number(liveUiOpts.savOffZ || 0),
        };
        const res = await worldSaveUi?.implantCurrentBuildIntoSave({
          savPath,
          mode: liveUiOpts.savMode === "replace" ? "replace" : "append",
          offsetCm,
        });
        if (res?.ok) {
          liveUiOpts.busyMsg = `Implanted ${res.implantedCount} piece(s) into ${savPath.split(/[\\/]/).pop()} (total ${res.totalPieceCount}). Backup: ${res.backupPath ? res.backupPath.split(/[\\/]/).pop() : "none"}`;
        }
      } catch (err) {
        liveUiOpts.errorMsg = err?.message || String(err);
      }
      renderLiveTab();
    });
    managerBody.querySelector("#live-ws-inspect")?.addEventListener("click", async () => {
      const savPath = managerBody.querySelector("#live-ws-select")?.value || "";
      if (savPath) await worldSaveUi?.loadActiveSave({ savPath, loadIntoScene: false });
      await activateWorkspaceView("world");
      await worldSaveUi?.setShowOverlay(true);
    });
    managerBody.querySelector("#live-ws-editmode")?.addEventListener("click", async () => {
      const savPath = managerBody.querySelector("#live-ws-select")?.value || "";
      if (savPath) await worldSaveUi?.loadActiveSave({ savPath, loadIntoScene: false });
      const cur = Boolean(worldSaveUi?.getState?.()?.worldEditMode);
      if (!cur) {
        await activateWorkspaceView("world-edit");
      } else {
        worldSaveUi?.setWorldEditMode(false);
        renderLiveTab();
      }
    });

    managerBody.querySelector("#live-recheck-health")?.addEventListener("click", async () => {
      await pollLiveBridge({ force: true });
      await refreshLiveMountCheck();
      renderLiveTab();
    });
    managerBody.querySelector("#live-open-game-tab")?.addEventListener("click", () => {
      openManager("game");
    });
    managerBody.querySelector("#live-install-bridge-all")?.addEventListener("click", async () => {
      liveUiOpts.errorMsg = "";
      liveUiOpts.busyMsg = "";
      try {
        const res = await installBridgeEverywhere();
        liveUiOpts.busyMsg = `Installed RSDWBuilderBridge v${res.version} into ${res.installedTo?.length || 1} UE4SS Mods directory(s).`;
      } catch (err) {
        liveUiOpts.errorMsg = err?.message || String(err);
      }
      renderLiveTab();
    });
    managerBody.querySelector("#live-check-companion-upd")?.addEventListener("click", async () => {
      liveUiOpts.errorMsg = "";
      liveUiOpts.busyMsg = "Checking GitHub for standalone Companion Mod updates…";
      renderLiveTab();
      try {
        const res = await api.checkCompanionUpdate?.();
        if (res?.updateAvailable) {
          liveUiOpts.busyMsg = `Downloading Companion Mod v${res.latestVersion}…`;
          renderLiveTab();
          const instRes = await api.installCompanionUpdate?.(res);
          liveUiOpts.busyMsg = instRes?.message || `Updated Companion Mod to v${res.latestVersion}.`;
          await pollLiveBridge({ force: true });
        } else {
          liveUiOpts.busyMsg = res?.message || "Companion Mod is up to date.";
        }
      } catch (err) {
        liveUiOpts.errorMsg = err?.message || String(err);
      }
      renderLiveTab();
    });
    managerBody.querySelector("#live-refresh-installs")?.addEventListener("click", async () => {
      await pollLiveBridge({ force: true });
      renderLiveTab();
    });

    for (const btn of managerBody.querySelectorAll("[data-bridge-install]")) {
      btn.addEventListener("click", async () => {
        liveUiOpts.errorMsg = "";
        try {
          const res = await api.installBridgeMod(btn.dataset.bridgeInstall);
          bridgeInstalls = await api.getBridgeInstallStatus();
          liveUiOpts.busyMsg = `Installed RSDWBuilderBridge v${res.version} into ${res.installedTo[0]?.modDir}.`;
          bridge.showNotice("Installed RSDWBuilderBridge UE4SS Mod");
        } catch (err) {
          liveUiOpts.errorMsg = err?.message || String(err);
        }
        renderLiveTab();
      });
    }
    for (const btn of managerBody.querySelectorAll("[data-bridge-uninstall]")) {
      btn.addEventListener("click", async () => {
        liveUiOpts.errorMsg = "";
        try {
          await api.uninstallBridgeMod(btn.dataset.bridgeUninstall);
          bridgeInstalls = await api.getBridgeInstallStatus();
          liveUiOpts.busyMsg = "Uninstalled RSDWBuilderBridge from UE4SS Mods.";
        } catch (err) {
          liveUiOpts.errorMsg = err?.message || String(err);
        }
        renderLiveTab();
      });
    }
  }

  // 3. Mod Piece Metadata & Snap Preset Editor
  function openPieceEditor(target) {
    if (!target?.is_modded || !target.mod_kit_id) return;
    pieceBackdrop.hidden = false;
    const exp = target.export || {};
    const vanillaSnaps = bridge.getVanillaSnaps() || {};
    const vanillaPiecesWithSnaps = (bridge.getVanillaTargets() || [])
      .filter((t) => t.asset_kind === "building_piece" && t.snap_class && vanillaSnaps[t.snap_class])
      .sort((a, b) => a.display_name.localeCompare(b.display_name));

    let copiedSnapData = null;
    let capturedIconDataUrl = "";

    const snapOptions = [
      `<option value="">-- Choose a vanilla piece to copy snap sockets from --</option>`,
      ...vanillaPiecesWithSnaps.map(
        (v) =>
          `<option value="${escapeHtml(v.snap_class)}">${escapeHtml(v.display_name)} (${vanillaSnaps[v.snap_class]?.plugs?.length || 0} plugs)</option>`
      ),
    ].join("");

    pieceBody.innerHTML = `
      <div class="rsdw-form-grid">
        <label class="rsdw-field">
          <span>Display Name</span>
          <input id="pe-name" type="text" value="${escapeHtml(target.display_name)}" />
        </label>
        <label class="rsdw-field">
          <span>Asset Kind</span>
          <select id="pe-kind">
            <option value="building_piece" ${target.asset_kind === "building_piece" ? "selected" : ""}>Building Piece</option>
            <option value="item" ${target.asset_kind === "item" ? "selected" : ""}>Item</option>
            <option value="bp" ${target.asset_kind === "bp" ? "selected" : ""}>BP Actor</option>
          </select>
        </label>
        <label class="rsdw-field rsdw-field--full">
          <span>Catalog Category Path</span>
          <input id="pe-cat" type="text" value="${escapeHtml(target.catalog_path)}" />
        </label>
        <label class="rsdw-field rsdw-field--full">
          <span>UE Class Name (exported as <code>class_name</code> / <code>actor_class</code>)</span>
          <input id="pe-class" class="rsdw-mono" type="text" value="${escapeHtml(exp.class_name || exp.actor_class || "")}" />
        </label>
        <label class="rsdw-field rsdw-field--full">
          <span>UE Piece Data Name / Asset Path (<code>piece_data_name</code> / <code>item_asset_path</code> / <code>class_path</code>)</span>
          <input id="pe-pdn" class="rsdw-mono" type="text" value="${escapeHtml(exp.piece_data_name || exp.item_asset_path || exp.class_path || "")}" />
        </label>
        <label class="rsdw-field">
          <span>Piece Data Index</span>
          <input id="pe-pdi" type="number" value="${Number(exp.piece_data_index || 0)}" />
        </label>
        <label class="rsdw-field">
          <span>Default Stability</span>
          <input id="pe-stab" type="number" value="${Number(exp.default_stability || 3000)}" />
        </label>
      </div>

      <div class="rsdw-card">
        <h3>Snap Sockets</h3>
        <div class="rsdw-muted">Current snap profile: <span class="rsdw-mono" id="pe-snap-label">${escapeHtml(target.snap_class || "None (free placement)")}</span></div>
        <div class="rsdw-field">
          <span>Copy Snaps From Vanilla Piece</span>
          <select id="pe-snap-preset">${snapOptions}</select>
        </div>
        <div class="rsdw-btn-row">
          <button type="button" id="pe-apply-snap" class="rsdw-btn rsdw-btn--sm">Apply Selected Snap Preset</button>
          <button type="button" id="pe-clear-snap" class="rsdw-btn rsdw-btn--sm">Clear Snaps</button>
        </div>
      </div>

      <div class="rsdw-card">
        <div class="rsdw-card__row">
          <div>
            <h3>Preview Thumbnail</h3>
            <div class="rsdw-muted" id="pe-thumb-status">${target.mod_icon_url ? "Custom icon saved in AppData" : "No icon yet — frame the piece in 3D and capture!"}</div>
          </div>
          <button type="button" id="pe-capture-thumb" class="rsdw-btn rsdw-btn--sm">Capture Viewport Thumbnail</button>
        </div>
      </div>

      <div class="rsdw-btn-row" style="justify-content:flex-end;">
        <button type="button" id="pe-cancel" class="rsdw-btn">Cancel</button>
        <button type="button" id="pe-save" class="rsdw-btn rsdw-btn--primary">Save Piece Metadata</button>
      </div>
    `;

    let snapClassValue = target.snap_class || "";
    const snapLabel = pieceBody.querySelector("#pe-snap-label");
    const snapPresetSelect = pieceBody.querySelector("#pe-snap-preset");

    pieceBody.querySelector("#pe-apply-snap")?.addEventListener("click", () => {
      const chosenClass = snapPresetSelect.value;
      if (!chosenClass || !vanillaSnaps[chosenClass]) return;
      copiedSnapData = structuredClone(vanillaSnaps[chosenClass]);
      snapClassValue = `mod:${target.mod_kit_id}:${target.asset_stem}`;
      if (snapLabel) snapLabel.textContent = `${snapClassValue} (copied ${copiedSnapData.plugs?.length || 0} plugs from ${chosenClass})`;
    });
    pieceBody.querySelector("#pe-clear-snap")?.addEventListener("click", () => {
      copiedSnapData = null;
      snapClassValue = "";
      if (snapLabel) snapLabel.textContent = "None (free placement)";
    });
    pieceBody.querySelector("#pe-capture-thumb")?.addEventListener("click", () => {
      const dataUrl = bridge.captureViewportThumbnail();
      if (dataUrl) {
        capturedIconDataUrl = dataUrl;
        const st = pieceBody.querySelector("#pe-thumb-status");
        if (st) st.textContent = "Thumbnail captured — click Save Piece Metadata to store in AppData.";
      }
    });
    pieceBody.querySelector("#pe-cancel")?.addEventListener("click", () => {
      pieceBackdrop.hidden = true;
    });
    pieceBody.querySelector("#pe-save")?.addEventListener("click", async () => {
      const kind = pieceBody.querySelector("#pe-kind").value;
      const classText = pieceBody.querySelector("#pe-class").value.trim();
      const pdnText = pieceBody.querySelector("#pe-pdn").value.trim();
      const exportPatch =
        kind === "building_piece"
          ? {
              class_name: classText,
              piece_data_name: pdnText,
              piece_data_index: Number(pieceBody.querySelector("#pe-pdi").value || 0),
              default_stability: Number(pieceBody.querySelector("#pe-stab").value || 3000),
            }
          : kind === "item"
          ? {
              actor_class: classText,
              item_asset_path: pdnText,
            }
          : {
              actor_class: classText,
              class_path: pdnText,
            };

      const patch = {
        display_name: pieceBody.querySelector("#pe-name").value.trim(),
        asset_kind: kind,
        catalog_path: pieceBody.querySelector("#pe-cat").value.trim(),
        export: exportPatch,
        snap_class: snapClassValue,
        ...(copiedSnapData ? { snap_data: copiedSnapData } : {}),
        ...(capturedIconDataUrl ? { icon_data_url: capturedIconDataUrl } : {}),
      };
      await api.updatePieceMetadata(target.mod_kit_id, target.target_id, patch);
      pieceBackdrop.hidden = true;
      await refreshState({ reloadCatalog: true });
      bridge.showNotice(`Updated ${patch.display_name}`);
    });
  }

  // Mount subtle "? Shortcuts" toggle pill in the 3D viewport so hotkey overlays stay clean by default
  const stageEl = document.getElementById("builder-stage");
  if (stageEl && !document.getElementById("desktop-hints-toggle")) {
    const hintsBtn = document.createElement("button");
    hintsBtn.id = "desktop-hints-toggle";
    hintsBtn.type = "button";
    hintsBtn.className = "desktop-hints-toggle";
    hintsBtn.title = "Show or hide viewport keyboard shortcuts";
    hintsBtn.textContent = "? Shortcuts";
    hintsBtn.addEventListener("click", () => {
      const shown = document.documentElement.classList.toggle("show-viewport-hints");
      hintsBtn.classList.toggle("is-active", shown);
      hintsBtn.textContent = shown ? "× Hide Shortcuts" : "? Shortcuts";
    });
    stageEl.appendChild(hintsBtn);

    if (!document.getElementById("desktop-fly-hud")) {
      const flyHud = document.createElement("div");
      flyHud.id = "desktop-fly-hud";
      flyHud.className = "desktop-fly-hud";
      flyHud.hidden = (bridge.getCameraNavMode?.()?.mode !== "fly");
      flyHud.innerHTML = `
        <span class="desktop-fly-hud__badge">FLY</span>
        <span><strong>RMB</strong> Look</span>
        <span><strong>WASD</strong> Move</span>
        <span><strong>E/Q</strong> Up/Dn</span>
        <span><strong>Shift</strong> Fast</span>
        <span id="desktop-fly-speed">12.0 m/s</span>
        <button type="button" id="desktop-fly-exit" class="desktop-fly-hud__exit" title="Switch back to Orbit camera (V)">Orbit (V)</button>
      `;
      flyHud.querySelector("#desktop-fly-exit")?.addEventListener("click", () => bridge.setCameraNavMode?.("orbit"));
      stageEl.appendChild(flyHud);
    }
  }

  const worldSaveUi = initWorldSaveUi({
    api,
    bridge,
    openSavePresetModal: (opts) => homeHub.openSavePresetModal(opts || {}),
  });

  architectTools = initArchitectTools({
    bridge,
    getActiveTheme: () => (activeThemeFamily === "architect" ? "architect" : activeTheme),
  });

  propBuilder = initPropBuilder({
    api,
    bridge,
    onStateChange: () => syncNavHighlight(),
  });

  window.__RSDW_DESKTOP_UI__ = {
    openHome: () => {
      propBuilder?.close();
      homeHub.openHome();
    },
    closeHome: () => homeHub.closeHome(),
    propBuilder,
    openSavePresetModal: (opts) => homeHub.openSavePresetModal(opts || {}),
    openManager,
    closeManager,
    openPieceEditor,
    worldSaveUi,
    architectTools,
    setTheme: (t, opts = {}) => applyTheme(t, opts),
    setThemeFamily: (fam) => applyTheme(activeTheme, { family: fam }),
    getTheme: () => activeTheme,
    getThemeFamily: () => activeThemeFamily,
  };

  window.addEventListener("rsdw-workspace-ready", () => {
    // Keep normal Free Build Kit Builder as the default workspace — World Placement is a separate explicit view
    if (activeWorkspaceView === "builder" && bridge.getWorkspaceMode?.() === "world") {
      bridge.setWorkspaceMode?.("free").catch(() => {});
      syncWorldViewClasses("builder");
    }
    if (homeHub.isOpen()) homeHub.refresh();
  });

  syncHeader();
  homeHub.openHome();
  document.documentElement.classList.remove("is-desktop-booting");
}
