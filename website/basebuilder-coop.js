/**
 * LAN & Public-IP Co-Op UI, Studio Tab, and In-Viewport Collaborator HUD
 * for RSDW Base Builder.
 * Designed for 1-click hosting, 1-paste invite joining, and a tailored 60s port-forwarding guide.
 */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const RECENT_ROOMS_KEY = "rsdw_coop_recent_rooms_v1";
const PLAYER_COLOR_SWATCHES = [
  "#e6c278",
  "#60a5fa",
  "#34d399",
  "#f472b6",
  "#a78bfa",
  "#fb923c",
  "#38bdf8",
  "#facc15",
];

function loadRecentRooms() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_ROOMS_KEY) || "[]");
    return Array.isArray(raw) ? raw.slice(0, 4) : [];
  } catch {
    return [];
  }
}

function saveRecentRoom(entry) {
  try {
    const list = loadRecentRooms().filter((x) => x.address !== entry.address);
    list.unshift({
      address: entry.address,
      label: entry.label || entry.address,
      hasPin: Boolean(entry.hasPin),
      at: Date.now(),
    });
    localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(list.slice(0, 4)));
  } catch {}
}

function formatInviteLink(host, port, pin = "") {
  if (!host) return "";
  const base = `rsdw://${host}:${Number(port) || 47840}`;
  const cleanPin = String(pin || "").trim();
  return cleanPin ? `${base}#${encodeURIComponent(cleanPin)}` : base;
}

export function initCoopUi({ api, bridge, getProfile, getOnlineEnabled, onSetOnlineEnabled, onStatusChange, onOpenBuilder }) {
  const coopApi = api?.coop;
  if (!coopApi || !bridge?.coop) return null;

  const state = {
    mode: "offline", // offline | host | guest
    connected: false,
    room: null,
    self: null,
    peers: [],
    locks: {},
    chat: [],
    lanRooms: [],
    lanPeers: [],
    lanDiscoverable: true,
    lanHostname: "",
    pendingInvite: null,
    installedKits: [],
    selectedRoomKitIds: null, // Set of kit_id strings (null = uninitialized)
    allowKitZipSync: true,
    prejoin: null, // { address, pin, name, roomInfo, syncingKitId, syncedIds: Set, error }
    kitSyncProgress: null, // { kitId, receivedBytes, totalBytes, pct }
    kitBroadcastOffer: null, // { fromName, roomName, kits }
    lanAddresses: [],
    gatewayIp: "192.168.1.1",
    publicIp: "",
    defaultPort: 47840,
    hostVisibility: "lan", // lan | public
    hostRoomEdited: false,
    activePin: "",
    hostDraft: {
      roomName: "",
      hostName: "",
      port: 47840,
      pin: "",
      maxPlayers: 8,
      defaultRole: "builder",
      lanBroadcast: true,
    },
    joinDraft: {
      address: "",
      pin: "",
      name: "",
    },
    lanPinPromptAddr: "",
    busy: false,
    error: "",
    notice: "",
    testResult: null,
    publicPortTest: null,
    publicPortBusy: false,
    drawerOpen: false,
    tabActive: false,
    recentRooms: loadRecentRooms(),
    viewingPeerId: "",
    viewingMode: "third", // "first" | "third"
    avatarsVisible: true,
    unreadChat: 0,
    lastJoinedTarget: null, // { address, pin, name, roomName } (memory-only for 1-click reconnect)
  };

  let containerEl = null;
  let presenceTimer = 0;
  let lastPresenceSig = "";
  let hudEl = null;
  let followBannerEl = null;
  let inviteToastEl = null;
  let inviteDismissTimer = 0;
  let metaSyncTimer = 0;
  let prejoinModalEl = null;
  let kitOfferToastEl = null;

  async function refreshInstalledKits() {
    try {
      const list = (await api.listKits?.()) || [];
      state.installedKits = Array.isArray(list) ? list : [];
      if (state.selectedRoomKitIds === null) {
        const sceneKits = (bridge.getSceneSources?.()?.kits || []).map((k) => String(k.kitId || k.kit_id || "").toLowerCase()).filter(Boolean);
        const enabledIds = state.installedKits.filter((k) => k.enabled !== false).map((k) => k.kit_id);
        if (sceneKits.length) {
          const matched = state.installedKits
            .filter((k) => sceneKits.includes(String(k.kit_id || "").toLowerCase()))
            .map((k) => k.kit_id);
          state.selectedRoomKitIds = new Set(matched.length ? matched : enabledIds);
        } else {
          state.selectedRoomKitIds = new Set(enabledIds);
        }
      }
    } catch {}
  }

  function isKitInstalledLocally(kitId) {
    const target = String(kitId || "").toLowerCase();
    return (state.installedKits || []).some((k) => String(k.kit_id || "").toLowerCase() === target);
  }

  function renderModPillsHtml(roomMods = []) {
    if (!Array.isArray(roomMods) || !roomMods.length) {
      return `<span class="rsdw-source-tag rsdw-source-tag--base">Vanilla</span>`;
    }
    const pills = roomMods.slice(0, 4).map((m) => `<span class="rsdw-source-tag rsdw-source-tag--ue4ss" title="${escapeHtml(m.kit_name)} v${escapeHtml(m.version || "1.0.0")}">${escapeHtml(m.kit_name || m.kit_id)}</span>`);
    if (roomMods.length > 4) pills.push(`<span class="rsdw-source-tag rsdw-source-tag--base">+${roomMods.length - 4} more</span>`);
    return pills.join("");
  }

  function ensurePrejoinModalEl() {
    if (prejoinModalEl && document.body.contains(prejoinModalEl)) return prejoinModalEl;
    prejoinModalEl = document.createElement("div");
    prejoinModalEl.id = "coop-prejoin-modal";
    prejoinModalEl.className = "rsdw-modal-backdrop rsdw-modal-backdrop--full";
    prejoinModalEl.hidden = true;
    document.body.appendChild(prejoinModalEl);
    return prejoinModalEl;
  }

  function closePrejoinModal() {
    state.prejoin = null;
    state.kitSyncProgress = null;
    if (prejoinModalEl) prejoinModalEl.hidden = true;
  }

  async function syncSingleKitZipFromHost({ address, pin, kitId }) {
    state.kitSyncProgress = { kitId, receivedBytes: 0, totalBytes: 0, pct: 0 };
    if (state.prejoin) {
      state.prejoin.syncingKitId = kitId;
      state.prejoin.error = "";
      renderPrejoinModal();
    }
    try {
      const res = await coopApi.syncKitZip?.({ address, pin, kitId });
      if (!res?.ok) throw new Error(res?.error || "Kit .zip sync failed.");
      await refreshInstalledKits();
      await bridge.reloadModCatalog?.({ notify: false });
      if (state.prejoin) state.prejoin.syncedIds.add(String(kitId).toLowerCase());
      bridge.showNotice?.(`Synced & installed mod kit "${res.kitName || kitId}" (.rsdwbuilder.zip)!`);
      return res;
    } catch (err) {
      if (state.prejoin) state.prejoin.error = err?.message || String(err);
      throw err;
    } finally {
      state.kitSyncProgress = null;
      if (state.prejoin) {
        state.prejoin.syncingKitId = "";
        renderPrejoinModal();
      }
    }
  }

  function renderPrejoinModal() {
    const el = ensurePrejoinModalEl();
    const pj = state.prejoin;
    if (!pj) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const info = pj.roomInfo || {};
    const mods = Array.isArray(info.roomMods) ? info.roomMods : [];
    const missingMods = mods.filter((m) => !isKitInstalledLocally(m.kit_id));
    const canSyncAny = Boolean(info.allowKitZipSync && missingMods.some((m) => m.can_sync_zip !== false));
    const prog = state.kitSyncProgress;

    const rowsHtml = mods
      .map((m) => {
        const installed = isKitInstalledLocally(m.kit_id);
        const syncingThis = pj.syncingKitId === m.kit_id;
        return `
          <div class="rsdw-check-row ${installed ? "is-done" : ""}" style="flex-wrap:wrap;gap:8px;">
            <div class="rsdw-check-copy">
              <div class="rsdw-btn-row" style="gap:6px;">
                <strong>${escapeHtml(m.kit_name || m.kit_id)}</strong>
                <span class="rsdw-source-tag rsdw-source-tag--base">v${escapeHtml(m.version || "1.0.0")}</span>
                <span class="rsdw-source-tag ${installed ? "rsdw-source-tag--runeschema" : "rsdw-source-tag--paks"}">${installed ? "✓ Installed" : "Missing"}</span>
              </div>
              <div class="rsdw-muted" style="font-size:0.73rem;margin-top:2px;">
                ${Number(m.piece_count || 0).toLocaleString()} pcs${m.author ? ` &bull; by ${escapeHtml(m.author)}` : ""}
              </div>
            </div>
            <div class="rsdw-btn-row" style="gap:6px;">
              ${m.nexus_url ? `<button type="button" class="rsdw-btn rsdw-btn--xs rsdw-btn--info" data-pj-url="${escapeHtml(m.nexus_url)}">Nexus Mods &#8599;</button>` : ""}
              ${m.curseforge_url ? `<button type="button" class="rsdw-btn rsdw-btn--xs" data-pj-url="${escapeHtml(m.curseforge_url)}">CurseForge &#8599;</button>` : ""}
              ${
                !installed && info.allowKitZipSync && m.can_sync_zip !== false
                  ? `<button type="button" class="rsdw-btn rsdw-btn--xs rsdw-btn--success" data-pj-sync="${escapeHtml(m.kit_id)}" ${pj.syncingKitId ? "disabled" : ""}>${syncingThis ? `${prog?.pct || 0}%…` : "↓ Sync .ZIP"}</button>`
                  : ""
              }
            </div>
          </div>`;
      })
      .join("");

    el.innerHTML = `
      <section class="rsdw-modal rsdw-modal--compact" role="dialog" aria-modal="true" aria-label="Project Room Mod Kits">
        <header class="rsdw-modal__header">
          <div>
            <p class="rsdw-modal__eyebrow">Project Room Mod Check</p>
            <h2 class="rsdw-modal__title">${escapeHtml(info.roomName || "Project Room")}</h2>
            <p class="rsdw-modal__subtitle">
              Project: <strong>${escapeHtml(info.buildName || "Build")}</strong> (${Number(info.pieceCount || 0).toLocaleString()} pcs) &bull; Host: ${escapeHtml(info.hostName || "Host")} &bull; ${Number(info.playerCount || 1)}/${Number(info.maxPlayers || 8)} online
            </p>
          </div>
          <button type="button" id="pj-close" class="rsdw-modal__close" aria-label="Close">&times;</button>
        </header>
        <div class="rsdw-modal__body">
          <div class="rsdw-muted" style="font-size:0.79rem;">
            ${
              missingMods.length
                ? `This Project Room uses <strong>${mods.length}</strong> mod kit${mods.length === 1 ? "" : "s"} (${missingMods.length} not installed on this PC). Grab them on Nexus Mods, sync the building kit <code>.zip</code> directly from the host, or join with temporary streaming.`
                : `All <strong>${mods.length}</strong> mod kit${mods.length === 1 ? "" : "s"} enabled in this Project Room are already installed locally!`
            }
          </div>
          <div class="rsdw-checklist">${rowsHtml}</div>
          ${
            prog
              ? `<div class="rsdw-progress" style="margin-top:6px;">
                   <div class="rsdw-muted" style="font-size:0.75rem;">Syncing <code>${escapeHtml(prog.kitId)}.rsdwbuilder.zip</code> from host… ${prog.pct}%</div>
                   <div class="rsdw-progress__bar"><div class="rsdw-progress__fill" style="width:${Math.max(4, prog.pct || 0)}%"></div></div>
                 </div>`
              : ""
          }
          ${pj.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(pj.error)}</div>` : ""}
          <div class="rsdw-btn-row" style="justify-content:flex-end;gap:8px;margin-top:6px;flex-wrap:wrap;">
            <button type="button" id="pj-cancel" class="rsdw-btn rsdw-btn--sm" ${pj.syncingKitId ? "disabled" : ""}>Cancel</button>
            ${
              missingMods.length && canSyncAny
                ? `<button type="button" id="pj-sync-all-join" class="rsdw-btn rsdw-btn--sm rsdw-btn--success" ${pj.syncingKitId ? "disabled" : ""}>↓ Sync ${missingMods.length} Missing Kit${missingMods.length === 1 ? "" : "s"} &amp; Join</button>`
                : ""
            }
            <button type="button" id="pj-join-now" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" ${pj.syncingKitId ? "disabled" : ""}>${missingMods.length ? "Join Now (Stream Temporarily)" : "Join Project Room"}</button>
          </div>
        </div>
      </section>
    `;

    el.querySelector("#pj-close")?.addEventListener("click", closePrejoinModal);
    el.querySelector("#pj-cancel")?.addEventListener("click", closePrejoinModal);
    for (const btn of el.querySelectorAll("[data-pj-url]")) {
      btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.pjUrl));
    }
    for (const btn of el.querySelectorAll("[data-pj-sync]")) {
      btn.addEventListener("click", () => {
        syncSingleKitZipFromHost({ address: pj.address, pin: pj.pin, kitId: btn.dataset.pjSync }).catch(() => {});
      });
    }
    el.querySelector("#pj-sync-all-join")?.addEventListener("click", async () => {
      try {
        for (const m of missingMods) {
          if (m.can_sync_zip === false) continue;
          await syncSingleKitZipFromHost({ address: pj.address, pin: pj.pin, kitId: m.kit_id });
        }
        const { address, pin, name } = pj;
        closePrejoinModal();
        await joinRoom({ address, pin, name });
      } catch {}
    });
    el.querySelector("#pj-join-now")?.addEventListener("click", async () => {
      const { address, pin, name } = pj;
      closePrejoinModal();
      await joinRoom({ address, pin, name });
    });
  }

  function ensureKitOfferToastEl() {
    if (kitOfferToastEl && document.body.contains(kitOfferToastEl)) return kitOfferToastEl;
    kitOfferToastEl = document.createElement("div");
    kitOfferToastEl.id = "coop-kit-offer-toast";
    kitOfferToastEl.className = "rsdw-coop-invite-toast";
    kitOfferToastEl.hidden = true;
    document.body.appendChild(kitOfferToastEl);
    return kitOfferToastEl;
  }

  function renderKitBroadcastOfferToast() {
    const el = ensureKitOfferToastEl();
    const offer = state.kitBroadcastOffer;
    if (!offer || !Array.isArray(offer.kits) || !offer.kits.length) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const names = offer.kits.map((k) => k.kit_name || k.kit_id).join(", ");
    el.innerHTML = `
      <div class="rsdw-coop-invite-toast__head">
        <span class="rsdw-source-tag rsdw-source-tag--ue4ss">Host Mod Kit .ZIP Sync</span>
        <button type="button" id="coop-koffer-close" class="rsdw-coop-invite-toast__x" aria-label="Dismiss">&times;</button>
      </div>
      <div class="rsdw-coop-invite-toast__title">
        <strong>${escapeHtml(offer.fromName || "Host")}</strong> is sharing building kit .ZIP${offer.kits.length === 1 ? "" : "s"}
      </div>
      <div class="rsdw-coop-invite-toast__meta">${escapeHtml(names)}</div>
      <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:8px;">
        <button type="button" id="coop-koffer-dismiss" class="rsdw-btn rsdw-btn--sm">Dismiss</button>
        <button type="button" id="coop-koffer-sync" class="rsdw-btn rsdw-btn--sm rsdw-btn--success">↓ Sync &amp; Install</button>
      </div>
    `;
    const dismiss = () => { state.kitBroadcastOffer = null; el.hidden = true; };
    el.querySelector("#coop-koffer-close")?.addEventListener("click", dismiss);
    el.querySelector("#coop-koffer-dismiss")?.addEventListener("click", dismiss);
    el.querySelector("#coop-koffer-sync")?.addEventListener("click", async () => {
      const kitsToSync = offer.kits.slice();
      dismiss();
      for (const k of kitsToSync) {
        try {
          await syncSingleKitZipFromHost({ address: "", pin: "", kitId: k.kit_id });
        } catch (err) {
          bridge.showNotice?.(`Could not sync ${k.kit_name}: ${err?.message || err}`);
        }
      }
    });
  }

  async function requestJoinWithModCheck({ address, pin = "", name = "" }) {
    const cleanAddr = String(address || "").trim();
    if (!cleanAddr) {
      state.error = "Paste an invite link (rsdw://...) or host IP:Port to join.";
      if (containerEl) renderTab(containerEl);
      return;
    }
    await refreshInstalledKits();
    try {
      const probe = await coopApi.testEndpoint({ address: cleanAddr });
      if (probe?.ok && Array.isArray(probe.info?.roomMods) && probe.info.roomMods.length > 0) {
        state.prejoin = {
          address: cleanAddr,
          pin: String(pin || "").trim(),
          name: resolvePlayerName(name),
          roomInfo: probe.info,
          syncingKitId: "",
          syncedIds: new Set(),
          error: "",
        };
        renderPrejoinModal();
        return;
      }
    } catch {}
    await joinRoom({ address: cleanAddr, pin, name });
  }

  function resolvePlayerName(explicit = "") {
    const clean = String(explicit || "").trim();
    if (clean) return clean;
    const prof = getProfile?.() || {};
    return String(prof.displayName || prof.discordUsername || "Builder").trim() || "Builder";
  }

  function resolveDefaultRoomName() {
    if (state.hostRoomEdited && state.hostDraft.roomName.trim()) return state.hostDraft.roomName;
    const meta = bridge.getActiveBuildMeta?.() || {};
    const name = String(meta.buildName || "").trim();
    if (name && name !== "Browser Base" && name !== "Untitled Project") return name;
    return state.hostDraft.roomName || "Dragonwilds Co-Op Build";
  }

  function emitStatus() {
    const lanTotal = Math.max(state.lanPeers?.length || 0, state.lanRooms?.length || 0);
    onStatusChange?.({
      mode: state.mode,
      connected: state.connected,
      playerCount: state.peers?.length || 0,
      roomName: state.room?.roomName || "",
      role: state.self?.role || "",
      lanPeerCount: state.lanPeers?.length || 0,
      lanRoomCount: state.lanRooms?.length || 0,
      lanTotal,
    });
    renderHud();
  }

  function syncLocalLanMeta() {
    if (typeof coopApi.updateLanMeta !== "function") return;
    const meta = bridge.getActiveBuildMeta?.() || {};
    coopApi.updateLanMeta({
      builderName: resolvePlayerName(state.hostDraft.hostName),
      buildName: String(meta.buildName || "").trim(),
      pieceCount: Number(meta.placedCount || 0),
    }).catch(() => {});
  }

  window.addEventListener("rsdw-scene-changed", () => {
    clearTimeout(metaSyncTimer);
    metaSyncTimer = setTimeout(syncLocalLanMeta, 600);
  });

  function applyLanSnapshot(snap) {
    if (!snap || typeof snap !== "object") return;
    if (Array.isArray(snap.rooms)) state.lanRooms = snap.rooms;
    if (Array.isArray(snap.peers)) state.lanPeers = snap.peers;
    if (typeof snap.discoverable === "boolean") state.lanDiscoverable = snap.discoverable;
    if (snap.hostname) state.lanHostname = snap.hostname;
    emitStatus();
    if (state.tabActive && containerEl) renderTab(containerEl);
  }

  function ensureInviteToastEl() {
    if (inviteToastEl && document.body.contains(inviteToastEl)) return inviteToastEl;
    inviteToastEl = document.createElement("div");
    inviteToastEl.id = "coop-invite-toast";
    inviteToastEl.className = "rsdw-coop-invite-toast";
    inviteToastEl.hidden = true;
    document.body.appendChild(inviteToastEl);
    return inviteToastEl;
  }

  function dismissPendingInvite() {
    state.pendingInvite = null;
    if (inviteDismissTimer) { clearTimeout(inviteDismissTimer); inviteDismissTimer = 0; }
    if (inviteToastEl) inviteToastEl.hidden = true;
  }

  function renderInviteToast() {
    const el = ensureInviteToastEl();
    const inv = state.pendingInvite;
    if (!inv) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = `
      <div class="rsdw-coop-invite-toast__head">
        <span class="rsdw-source-tag rsdw-source-tag--runeschema">LAN Co-Op Invite</span>
        <button type="button" id="coop-inv-close" class="rsdw-coop-invite-toast__x" aria-label="Dismiss">&times;</button>
      </div>
      <div class="rsdw-coop-invite-toast__title">
        <strong>${escapeHtml(inv.fromName)}</strong> <span>(${escapeHtml(inv.fromHostname)})</span> invited you to build
      </div>
      <div class="rsdw-coop-invite-toast__meta">
        <strong>${escapeHtml(inv.roomName)}</strong> &bull; ${Number(inv.pieceCount || 0).toLocaleString()} pcs${inv.moddedKitCount ? ` &bull; ${inv.moddedKitCount} mod kit(s)` : ""} &bull; <code>${escapeHtml(inv.host)}:${inv.port}</code>
      </div>
      <div class="rsdw-btn-row" style="justify-content:flex-end;margin-top:8px;">
        <button type="button" id="coop-inv-decline" class="rsdw-btn rsdw-btn--sm">Decline</button>
        <button type="button" id="coop-inv-accept" class="rsdw-btn rsdw-btn--sm rsdw-btn--success">Accept &amp; Join</button>
      </div>
    `;
    el.querySelector("#coop-inv-close")?.addEventListener("click", dismissPendingInvite);
    el.querySelector("#coop-inv-decline")?.addEventListener("click", dismissPendingInvite);
    el.querySelector("#coop-inv-accept")?.addEventListener("click", () => {
      const target = state.pendingInvite;
      dismissPendingInvite();
      if (!target) return;
      requestJoinWithModCheck({
        address: `${target.host}:${target.port}`,
        pin: target.pin || "",
        name: resolvePlayerName(state.joinDraft.name),
      });
    });
  }

  function stopPresenceLoop() {
    if (presenceTimer) {
      clearInterval(presenceTimer);
      presenceTimer = 0;
    }
    lastPresenceSig = "";
  }

  function pushLocalPresence({ force = false } = {}) {
    if (!state.connected) return;
    const cam = bridge.coop.getCameraWorldState?.();
    if (!cam) return;
    const sig = `${Math.round(cam.x)},${Math.round(cam.y)},${Math.round(cam.z)}|${Math.round(cam.tx)},${Math.round(cam.ty)},${Math.round(cam.tz)}|${cam.navMode || ""}`;
    if (!force && sig === lastPresenceSig) return;
    lastPresenceSig = sig;
    coopApi.sendPresence({ camera: cam }).catch(() => {});
  }

  function startPresenceLoop() {
    stopPresenceLoop();
    pushLocalPresence({ force: true });
    presenceTimer = setInterval(() => {
      pushLocalPresence({ force: false });
    }, 90);
  }

  function startViewingPeer(peerId, mode = "third", { openBuilder = false } = {}) {
    if (!peerId) return false;
    const peer = state.peers.find((p) => p.peerId === peerId);
    if (!peer || !peer.camera) {
      bridge.showNotice?.("Waiting for that player's camera position…");
      return false;
    }
    const nextMode = mode === "first" ? "first" : "third";
    const ok = bridge.coop.startViewingPeer?.(peerId, nextMode, {
      onChange: (info) => {
        state.viewingPeerId = info?.peerId || "";
        if (info?.mode) state.viewingMode = info.mode;
        if (!state.viewingPeerId && info?.reason === "manual") {
          bridge.showNotice?.("Detached from player view — back in Free Camera.");
        } else if (!state.viewingPeerId && info?.reason === "peer_left") {
          bridge.showNotice?.("Player left the room — restored your camera.");
        }
        renderFollowBanner();
        renderHud();
        if (state.tabActive && containerEl) renderTab(containerEl);
      },
    });
    if (ok) {
      state.viewingPeerId = peerId;
      state.viewingMode = nextMode;
      if (openBuilder) onOpenBuilder?.();
      renderFollowBanner();
      renderHud();
      if (state.tabActive && containerEl) renderTab(containerEl);
    }
    return Boolean(ok);
  }

  function stopViewingPeer({ restoreCamera = false } = {}) {
    bridge.coop.stopViewingPeer?.({ restoreCamera });
    state.viewingPeerId = "";
    renderFollowBanner();
    renderHud();
    if (state.tabActive && containerEl) renderTab(containerEl);
  }

  function cycleViewingPeer(delta = 1) {
    const viewable = (state.peers || []).filter((p) => p.peerId !== state.self?.peerId && p.camera);
    if (!viewable.length) return;
    const curIdx = viewable.findIndex((p) => p.peerId === state.viewingPeerId);
    const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + viewable.length) % viewable.length;
    startViewingPeer(viewable[nextIdx].peerId, state.viewingMode);
  }

  function ensureFollowBannerEl() {
    if (followBannerEl && document.body.contains(followBannerEl)) return followBannerEl;
    followBannerEl = document.createElement("div");
    followBannerEl.id = "coop-follow-banner";
    followBannerEl.className = "rsdw-coop-follow-banner";
    followBannerEl.hidden = true;
    document.body.appendChild(followBannerEl);
    return followBannerEl;
  }

  function renderFollowBanner() {
    const el = ensureFollowBannerEl();
    if (!state.connected || !state.viewingPeerId) {
      el.hidden = true;
      return;
    }
    const peer = state.peers.find((p) => p.peerId === state.viewingPeerId);
    if (!peer) {
      el.hidden = true;
      return;
    }
    const viewableCount = (state.peers || []).filter((p) => p.peerId !== state.self?.peerId && p.camera).length;
    el.hidden = false;
    el.innerHTML = `
      <span class="rsdw-coop-dot" style="background:${escapeHtml(peer.color || "#60a5fa")};width:10px;height:10px;"></span>
      <span class="rsdw-coop-follow-banner__label">
        Viewing <strong>${escapeHtml(peer.name)}</strong>
        <em>${state.viewingMode === "first" ? "1st Person" : "3rd Person"}</em>
      </span>
      <div class="rsdw-coop-follow-seg" role="group" aria-label="View Perspective">
        <button type="button" id="coop-fv-first" class="${state.viewingMode === "first" ? "is-active" : ""}" title="See through ${escapeHtml(peer.name)}'s exact camera">1st</button>
        <button type="button" id="coop-fv-third" class="${state.viewingMode === "third" ? "is-active" : ""}" title="Follow behind ${escapeHtml(peer.name)}'s 3D player sphere">3rd</button>
      </div>
      ${
        viewableCount > 1
          ? `<div class="rsdw-btn-row" style="gap:3px;">
               <button type="button" id="coop-fv-prev" class="rsdw-btn rsdw-btn--xs" title="Previous teammate">&#9664;</button>
               <button type="button" id="coop-fv-next" class="rsdw-btn rsdw-btn--xs" title="Next teammate">&#9654;</button>
             </div>`
          : ""
      }
      <button type="button" id="coop-fv-detach" class="rsdw-btn rsdw-btn--xs" title="Detach here and keep this camera spot">Stay Here</button>
      <button type="button" id="coop-fv-return" class="rsdw-btn rsdw-btn--xs rsdw-btn--primary" title="Exit player view and return to your previous camera (Esc)">Return Cam</button>
    `;
    el.querySelector("#coop-fv-first")?.addEventListener("click", () => startViewingPeer(state.viewingPeerId, "first"));
    el.querySelector("#coop-fv-third")?.addEventListener("click", () => startViewingPeer(state.viewingPeerId, "third"));
    el.querySelector("#coop-fv-prev")?.addEventListener("click", () => cycleViewingPeer(-1));
    el.querySelector("#coop-fv-next")?.addEventListener("click", () => cycleViewingPeer(1));
    el.querySelector("#coop-fv-detach")?.addEventListener("click", () => stopViewingPeer({ restoreCamera: false }));
    el.querySelector("#coop-fv-return")?.addEventListener("click", () => stopViewingPeer({ restoreCamera: true }));
  }

  function attachBridgeSync() {
    const readOnly = state.mode === "guest" && state.self?.role === "spectator";
    bridge.coop.setSessionState({
      active: state.connected,
      readOnly,
      onLocalOp: (op) => {
        if (!state.connected) return;
        coopApi.sendOp(op).catch(() => {});
      },
    });
    if (state.connected) {
      bridge.coop.setAvatarsVisible?.(state.avatarsVisible);
      startPresenceLoop();
      bridge.coop.updateRemotePeers(state.peers, state.self?.peerId || "");
      bridge.coop.updateLocks(state.locks, state.self?.peerId || "");
    } else {
      stopPresenceLoop();
      state.viewingPeerId = "";
      state.unreadChat = 0;
      renderFollowBanner();
    }
  }

  function applyStateSnapshot(next) {
    if (!next) return;
    const prevCamById = new Map((state.peers || []).map((p) => [p.peerId, { camera: p.camera, cursor: p.cursor }]));
    state.mode = next.mode || "offline";
    state.connected = Boolean(next.connected);
    state.room = next.room || null;
    state.self = next.self || null;
    state.peers = Array.isArray(next.peers)
      ? next.peers.map((p) => {
          const prev = prevCamById.get(p.peerId);
          return prev && !p.camera && prev.camera ? { ...p, camera: prev.camera, cursor: prev.cursor } : p;
        })
      : [];
    state.locks = next.locks || {};
    state.chat = Array.isArray(next.chat) ? next.chat : [];
    if (Array.isArray(next.lanAddresses)) state.lanAddresses = next.lanAddresses;
  }

  window.addEventListener("rsdw:selection-changed", () => {
    if (!state.connected) return;
    const uids = bridge.coop.getSelectedCoopUids?.() || [];
    coopApi.sendSelection(uids).catch(() => {});
  });

  coopApi.onLanRooms((rooms) => {
    state.lanRooms = Array.isArray(rooms) ? rooms : [];
    emitStatus();
    if (state.tabActive && containerEl) renderTab(containerEl);
  });

  coopApi.onLanState?.((snap) => applyLanSnapshot(snap));
  coopApi.onLanInvite?.((invite) => {
    if (!invite) return;
    state.pendingInvite = invite;
    if (inviteDismissTimer) clearTimeout(inviteDismissTimer);
    inviteDismissTimer = setTimeout(dismissPendingInvite, 45000);
    renderInviteToast();
    bridge.showNotice?.(`LAN Co-Op invite from ${invite.fromName} (${invite.roomName})`);
  });

  coopApi.onKitSyncProgress?.((p) => {
    state.kitSyncProgress = p || null;
    if (state.prejoin) renderPrejoinModal();
  });

  // Prime always-on LAN radar immediately on app launch
  coopApi.getLanState?.().then((snap) => {
    if (snap) applyLanSnapshot(snap);
    syncLocalLanMeta();
  }).catch(() => {});

  coopApi.onEvent(async (ev) => {
    if (!ev || typeof ev !== "object") return;
    if (ev.state) applyStateSnapshot(ev.state);

    if (ev.type === "op" && ev.op) {
      await bridge.coop.applyRemoteOp?.(ev.op);
      return;
    }
    if (ev.type === "presence") {
      const target = state.peers.find((p) => p.peerId === ev.peerId);
      const hadCamera = Boolean(target?.camera);
      if (target) {
        target.camera = ev.camera || target.camera;
        target.cursor = ev.cursor || target.cursor;
        if (ev.color) target.color = ev.color;
      }
      bridge.coop.updateRemotePeers?.(state.peers, state.self?.peerId || "");
      if (!hadCamera && target?.camera) {
        renderHud();
        renderFollowBanner();
        if (state.tabActive && containerEl) renderTab(containerEl);
      }
      return;
    }
    if (ev.type === "peer_color") {
      bridge.coop.updateRemotePeers?.(state.peers, state.self?.peerId || "");
      bridge.coop.updateLocks?.(state.locks, state.self?.peerId || "");
      renderHud();
      renderFollowBanner();
      if (state.tabActive && containerEl) renderTab(containerEl);
      return;
    }
    if (ev.type === "locks") {
      state.locks = ev.locks || {};
      bridge.coop.updateLocks?.(state.locks, state.self?.peerId || "");
      return;
    }
    if (ev.type === "ping_loc" && ev.ping) {
      bridge.coop.showPing?.(ev.ping);
      bridge.showNotice?.(`${ev.ping.name} pinged a location (open Co-Op HUD to fly there)`);
      state.lastPing = ev.ping;
      renderHud();
      if (state.tabActive && containerEl) renderTab(containerEl);
      return;
    }
    if (ev.type === "peer_joined" || ev.type === "peer_left" || ev.type === "peer_role") {
      if (ev.type === "peer_joined") {
        // Immediately share our camera position so new teammates see our 3D sphere right away
        pushLocalPresence({ force: true });
      }
      if (ev.type === "peer_left" && state.viewingPeerId === ev.peerId) {
        stopViewingPeer({ restoreCamera: true });
      }
      if (ev.type === "peer_role" && state.self?.peerId === ev.peerId) {
        attachBridgeSync();
      }
      bridge.coop.updateRemotePeers?.(state.peers, state.self?.peerId || "");
      bridge.coop.updateLocks?.(state.locks, state.self?.peerId || "");
      renderFollowBanner();
      emitStatus();
      if (state.tabActive && containerEl) renderTab(containerEl);
      return;
    }
    if (ev.type === "chat") {
      if (!state.drawerOpen && ev.entry && !ev.entry.system && ev.entry.peerId !== state.self?.peerId) {
        state.unreadChat = Math.min(99, (state.unreadChat || 0) + 1);
      }
      renderHud();
      if (state.tabActive && containerEl) renderTab(containerEl);
      return;
    }
    if (ev.type === "kit_zip_broadcast" && Array.isArray(ev.kits)) {
      await refreshInstalledKits();
      const missing = ev.kits.filter((k) => !isKitInstalledLocally(k.kit_id));
      state.kitBroadcastOffer = {
        fromName: ev.fromName || "Host",
        roomName: ev.roomName || state.room?.roomName || "Project Room",
        kits: missing.length ? missing : ev.kits,
      };
      renderKitBroadcastOfferToast();
      bridge.showNotice?.(`${ev.fromName || "Host"} broadcast ${ev.kits.length} mod kit .ZIP(s) for sync!`);
      return;
    }
    if (ev.type === "room_mods_updated") {
      if (state.room && Array.isArray(ev.roomMods)) state.room.roomMods = ev.roomMods;
      if (state.tabActive && containerEl) renderTab(containerEl);
      return;
    }
    if (ev.type === "kicked" || ev.type === "host_closed" || ev.type === "disconnected" || ev.type === "session_ended") {
      state.connected = false;
      state.mode = "offline";
      state.activePin = "";
      state.publicPortTest = null;
      attachBridgeSync();
      if (ev.reason && ev.type !== "session_ended") {
        state.notice = ev.reason;
        bridge.showNotice?.(`Co-Op ended: ${ev.reason}`);
      }
      emitStatus();
      if (state.tabActive && containerEl) renderTab(containerEl);
    }
  });

  async function refreshIps() {
    try {
      const info = await coopApi.getIps();
      if (info) {
        state.lanAddresses = info.lan || [];
        state.gatewayIp = info.gateway || "192.168.1.1";
        state.publicIp = info.publicIp || "";
        state.defaultPort = info.defaultPort || 47840;
      }
    } catch {}
  }

  async function startHosting() {
    state.busy = true;
    state.error = "";
    state.notice = "";
    state.publicPortTest = null;
    if (containerEl) renderTab(containerEl);
    try {
      const initialSnapshot = bridge.coop.exportSnapshot?.() || null;
      const roomName = (state.hostDraft.roomName || resolveDefaultRoomName()).trim() || "Dragonwilds Co-Op Build";
      const pin = state.hostDraft.pin.trim();
      const res = await coopApi.host({
        roomName,
        hostName: resolvePlayerName(state.hostDraft.hostName),
        port: Number(state.hostDraft.port) || 47840,
        pin,
        maxPlayers: Number(state.hostDraft.maxPlayers) || 8,
        defaultRole: state.hostDraft.defaultRole,
        lanBroadcast: Boolean(state.hostDraft.lanBroadcast),
        allowedKitIds: state.selectedRoomKitIds ? Array.from(state.selectedRoomKitIds) : null,
        allowKitZipSync: Boolean(state.allowKitZipSync),
        initialSnapshot,
      });
      state.activePin = pin;
      applyStateSnapshot(res.state);
      attachBridgeSync();
      state.notice = `Hosting "${state.room?.roomName}" on TCP port ${state.room?.port}. Copy an invite link below to bring friends in!`;
      bridge.showNotice?.(`Co-Op live: ${state.room?.roomName}`);
      emitStatus();
    } catch (err) {
      state.error = err?.message || String(err);
    } finally {
      state.busy = false;
      if (containerEl) renderTab(containerEl);
    }
  }

  async function joinRoom({ address, pin = "", name = "" }) {
    const cleanAddr = String(address || "").trim();
    if (!cleanAddr) {
      state.error = "Paste an invite link (rsdw://...) or host IP:Port to join.";
      if (containerEl) renderTab(containerEl);
      return;
    }
    state.busy = true;
    state.error = "";
    state.notice = "";
    state.lanPinPromptAddr = "";
    if (containerEl) renderTab(containerEl);
    try {
      const res = await coopApi.join({
        address: cleanAddr,
        pin: String(pin || "").trim(),
        name: resolvePlayerName(name),
      });
      applyStateSnapshot(res.state);
      // Remember clean host:port in Recent Rooms for 1-click rejoining (never store PIN in plain localStorage)
      const baseAddr = cleanAddr.replace(/#.*$/, "").replace(/^(?:rsdw-coop|rsdw|ws|wss|http|https):\/\//i, "").trim();
      if (baseAddr) {
        saveRecentRoom({
          address: baseAddr,
          label: res.room?.roomName || baseAddr,
          hasPin: Boolean(res.room?.hasPin),
        });
        state.recentRooms = loadRecentRooms();
      }
      state.lastJoinedTarget = {
        address: cleanAddr,
        pin: String(pin || "").trim(),
        name: resolvePlayerName(name),
        roomName: res.room?.roomName || baseAddr || cleanAddr,
      };
      // Merge host-streamed modded kits BEFORE applying the scene snapshot so modded pieces render immediately!
      if (Array.isArray(res.remoteKits?.targets) && res.remoteKits.targets.length > 0) {
        const added = bridge.coop.mergeRemoteTargets?.(res.remoteKits.targets, res.remoteKits.snaps || null) || 0;
        if (added > 0) {
          bridge.showNotice?.(`Streamed ${added} modded piece(s) from host (${res.remoteKits.kits?.length || 1} kit(s))!`);
        }
      }
      if (res.snapshot) {
        await bridge.coop.applySnapshot?.(res.snapshot);
      }
      attachBridgeSync();
      state.notice = `Joined "${state.room?.roomName}" (${res.snapshot?.placements?.length || 0} pieces synced)!`;
      bridge.showNotice?.(state.notice);
      emitStatus();
      onOpenBuilder?.();
    } catch (err) {
      state.error = err?.message || String(err);
    } finally {
      state.busy = false;
      if (containerEl) renderTab(containerEl);
    }
  }

  async function leaveOrStop() {
    const isHost = state.mode === "host";
    const remoteCount = (state.peers || []).filter((p) => p.peerId !== state.self?.peerId).length;
    if (isHost && remoteCount > 0 && typeof api.confirmDialog === "function") {
      const ok = await api.confirmDialog({
        title: "Stop Hosting Project Room",
        message: `${remoteCount} other builder${remoteCount === 1 ? " is" : "s are"} currently connected to "${state.room?.roomName || "this room"}". Stop hosting and disconnect everyone?`,
        confirmLabel: "Stop Hosting",
        danger: true,
      });
      if (!ok) return;
    }
    state.busy = true;
    state.error = "";
    try {
      const res = isHost ? await coopApi.stop() : await coopApi.leave();
      state.activePin = "";
      state.publicPortTest = null;
      state.lastJoinedTarget = null;
      applyStateSnapshot(res.state);
      attachBridgeSync();
      state.notice = "Co-Op session closed.";
      emitStatus();
    } catch (err) {
      state.error = err?.message || String(err);
    } finally {
      state.busy = false;
      if (containerEl) renderTab(containerEl);
    }
  }

  async function testMyPublicPort() {
    if (!state.publicIp) await refreshIps();
    const port = Number(state.room?.port || state.hostDraft.port || 47840);
    if (!state.publicIp) {
      state.publicPortTest = {
        ok: false,
        detail: "Could not detect your public IP (check internet connection or disable Strict Offline Mode).",
      };
      if (containerEl) renderTab(containerEl);
      return;
    }
    state.publicPortBusy = true;
    state.publicPortTest = null;
    if (containerEl) renderTab(containerEl);
    try {
      const res = await coopApi.testEndpoint({ address: `${state.publicIp}:${port}` });
      if (res?.ok) {
        state.publicPortTest = {
          ok: true,
          detail: `Port ${port} is OPEN on ${state.publicIp} (${res.latencyMs}ms)! Friends anywhere can paste your Public Invite and join right now.`,
        };
      } else {
        state.publicPortTest = {
          ok: false,
          detail: `Could not loop back to ${state.publicIp}:${port} (${res?.error || "timed out"}). Either TCP ${port} isn't forwarded to ${state.lanAddresses[0]?.address || "this PC"} yet, Windows Firewall blocked it, or your router blocks local hairpin loopback (ask a friend to test your invite!).`,
        };
      }
    } catch (err) {
      state.publicPortTest = { ok: false, detail: err?.message || String(err) };
    } finally {
      state.publicPortBusy = false;
      if (containerEl) renderTab(containerEl);
    }
  }

  function renderPortForwardGuideHtml({ lanPrimary, gatewayIp, port, publicIp, isHosting, openByDefault }) {
    const fwCmd = `New-NetFirewallRule -DisplayName "RSDW Base Builder Co-Op" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`;
    return `
      <details class="rsdw-card rsdw-coop-pf-guide" ${openByDefault ? "open" : ""}>
        <summary class="rsdw-coop-pf-summary">
          <div>
            <strong>Quick Public Port-Forwarding Guide (60 Seconds)</strong>
            <div class="rsdw-muted" style="font-size:0.74rem;margin-top:2px;">
              Required only when friends are <em>outside</em> your home Wi-Fi / LAN. Everything below is pre-filled for this PC.
            </div>
          </div>
          <span class="rsdw-source-tag rsdw-source-tag--paks">TCP ${port}</span>
        </summary>
        <div class="rsdw-coop-pf-body">
          <div class="rsdw-coop-pf-steps">
            <div class="rsdw-coop-pf-step">
              <span class="rsdw-coop-pf-num">1</span>
              <div class="rsdw-coop-pf-step__copy">
                <strong>Open your router admin page</strong>
                <div class="rsdw-muted">Usually <code>http://${escapeHtml(gatewayIp)}</code> (log in with the admin password printed on your router sticker).</div>
              </div>
              <button type="button" id="coop-open-router" class="rsdw-btn rsdw-btn--sm rsdw-btn--info">Open ${escapeHtml(gatewayIp)} &#8599;</button>
            </div>

            <div class="rsdw-coop-pf-step">
              <span class="rsdw-coop-pf-num">2</span>
              <div class="rsdw-coop-pf-step__copy">
                <strong>Add 1 Port Forwarding rule</strong> (under <em>Port Forwarding</em>, <em>Virtual Server</em>, or <em>NAT</em>):
                <div class="rsdw-coop-pf-grid">
                  <div><span>Rule Name</span><strong>RSDW Co-Op</strong></div>
                  <div><span>Protocol</span><strong>TCP</strong></div>
                  <div><span>External &amp; Internal Port</span><strong>${port}</strong></div>
                  <div>
                    <span>Device / Local IP</span>
                    <div class="rsdw-btn-row" style="gap:6px;">
                      <strong>${escapeHtml(lanPrimary)}</strong>
                      <button type="button" id="coop-copy-lan-ip" class="rsdw-btn rsdw-btn--xs">Copy</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="rsdw-coop-pf-step">
              <span class="rsdw-coop-pf-num">3</span>
              <div class="rsdw-coop-pf-step__copy">
                <strong>Allow through Windows Firewall &amp; share your Public Invite</strong>
                <div class="rsdw-muted">Click <strong>Allow</strong> if Windows Defender prompts you, or paste this one-liner in an Admin PowerShell window:</div>
                <div class="rsdw-btn-row" style="margin-top:6px;gap:6px;">
                  <code class="rsdw-mono rsdw-coop-code-pill">${escapeHtml(fwCmd)}</code>
                  <button type="button" id="coop-copy-fw" class="rsdw-btn rsdw-btn--xs">Copy</button>
                </div>
              </div>
            </div>
          </div>

          <div class="rsdw-coop-pf-foot">
            <div class="rsdw-muted" style="font-size:0.74rem;">
              <strong>No router access or behind CGNAT?</strong> Install free <strong>Tailscale</strong>, <strong>ZeroTier</strong>, or <strong>Radmin VPN</strong> with your friends &mdash; zero port forwarding needed, just share your VPN IP!
            </div>
            ${
              isHosting
                ? `<button type="button" id="coop-test-public-port" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" ${state.publicPortBusy ? "disabled" : ""}>${state.publicPortBusy ? "Testing…" : `Test Public Port (${port})`}</button>`
                : publicIp
                  ? `<span class="rsdw-source-tag rsdw-source-tag--base">Your WAN IP: ${escapeHtml(publicIp)}</span>`
                  : ""
            }
          </div>
          ${
            state.publicPortTest
              ? `<div class="rsdw-status-banner ${state.publicPortTest.ok ? "rsdw-status-banner--ok" : "rsdw-status-banner--error"}" style="margin-top:8px;">${escapeHtml(state.publicPortTest.detail)}</div>`
              : ""
          }
        </div>
      </details>
    `;
  }

  function ensureHudElement() {
    if (hudEl && document.body.contains(hudEl)) return hudEl;
    hudEl = document.createElement("div");
    hudEl.id = "coop-live-hud";
    hudEl.className = "rsdw-coop-hud";
    hudEl.hidden = true;
    document.body.appendChild(hudEl);
    return hudEl;
  }

  function renderHud() {
    const el = ensureHudElement();
    if (!state.connected) {
      el.hidden = true;
      renderFollowBanner();
      return;
    }
    el.hidden = false;
    const isHost = state.mode === "host";
    const myColor = state.self?.color || "#e6c278";
    const isSpectator = state.mode === "guest" && state.self?.role === "spectator";
    const peersHtml = (state.peers || [])
      .map((p) => {
        const isMe = p.peerId === state.self?.peerId;
        const canView = !isMe && Boolean(p.camera);
        const isViewingFirst = state.viewingPeerId === p.peerId && state.viewingMode === "first";
        const isViewingThird = state.viewingPeerId === p.peerId && state.viewingMode === "third";
        return `
          <div class="rsdw-coop-peer-row ${state.viewingPeerId === p.peerId ? "is-viewing" : ""}">
            <span class="rsdw-coop-dot" style="background:${escapeHtml(p.color || "#60a5fa")};"></span>
            <span class="rsdw-coop-peer-name">${escapeHtml(p.name)}${isMe ? " (You)" : ""}</span>
            <span class="rsdw-source-tag rsdw-source-tag--base" style="font-size:0.65rem;">${escapeHtml(p.role)}</span>
            ${
              canView
                ? `<button type="button" class="rsdw-btn rsdw-btn--xs ${isViewingFirst ? "rsdw-btn--primary" : ""}" data-hud-view-1st="${escapeHtml(p.peerId)}" title="1st-Person POV through ${escapeHtml(p.name)}'s camera">1st</button>
                   <button type="button" class="rsdw-btn rsdw-btn--xs ${isViewingThird ? "rsdw-btn--primary" : ""}" data-hud-view-3rd="${escapeHtml(p.peerId)}" title="3rd-Person POV behind ${escapeHtml(p.name)}'s colored body sphere">3rd</button>
                   <button type="button" class="rsdw-btn rsdw-btn--xs" data-hud-fly="${escapeHtml(p.peerId)}" title="Jump camera near ${escapeHtml(p.name)}">Go</button>`
                : !isMe
                  ? `<span class="rsdw-muted" style="font-size:0.66rem;">syncing…</span>`
                  : ""
            }
            ${
              isHost && !isMe
                ? `<button type="button" class="rsdw-btn rsdw-btn--xs" data-hud-role="${escapeHtml(p.peerId)}" data-next-role="${p.role === "spectator" ? "builder" : "spectator"}" title="${p.role === "spectator" ? "Allow editing" : "Set view-only spectator"}">${p.role === "spectator" ? "Allow" : "Lock"}</button>
                   <button type="button" class="rsdw-btn rsdw-btn--xs rsdw-btn--danger" data-hud-kick="${escapeHtml(p.peerId)}" title="Remove from room">&times;</button>`
                : ""
            }
          </div>`;
      })
      .join("");

    const colorSwatchesHtml = PLAYER_COLOR_SWATCHES.map(
      (hex) =>
        `<button type="button" class="rsdw-coop-swatch ${myColor.toLowerCase() === hex.toLowerCase() ? "is-active" : ""}" data-coop-set-color="${hex}" style="background:${hex};" title="Set your 3D sphere color to ${hex}" aria-label="Color ${hex}"></button>`
    ).join("");

    const chatHtml = (state.chat || [])
      .slice(-18)
      .map((c) =>
        c.system
          ? `<div class="rsdw-coop-chat-line is-sys">${escapeHtml(c.text)}</div>`
          : `<div class="rsdw-coop-chat-line"><strong style="color:${escapeHtml(c.color || "#e6c278")}">${escapeHtml(c.name)}:</strong> ${escapeHtml(c.text)}</div>`
      )
      .join("");

    el.innerHTML = `
      <div class="rsdw-coop-hud__bar">
        <span class="rsdw-coop-hud__live">
          <i></i>
          <strong>${escapeHtml(state.room?.roomName || "Co-Op")}</strong> &middot; ${state.peers.length}/${state.room?.maxPlayers || 8}
          ${isSpectator ? `<span class="rsdw-source-tag rsdw-source-tag--paks" style="margin-left:4px;font-size:0.64rem;">View Only</span>` : ""}
        </span>
        <div class="rsdw-coop-hud__actions">
          <button type="button" id="coop-hud-ping" class="rsdw-btn rsdw-btn--xs" title="Drop a 3D ping marker at your camera target">Ping</button>
          ${state.lastPing ? `<button type="button" id="coop-hud-fly-ping" class="rsdw-btn rsdw-btn--xs rsdw-btn--info" title="Fly camera to latest ping">Go Ping</button>` : ""}
          <button type="button" id="coop-hud-toggle" class="rsdw-btn rsdw-btn--xs">${state.drawerOpen ? "Hide" : `Team &amp; Chat${state.unreadChat > 0 ? ` (${state.unreadChat})` : ""}`}</button>
          <button type="button" id="coop-hud-leave" class="rsdw-btn rsdw-btn--xs rsdw-btn--danger">${isHost ? "Stop" : "Leave"}</button>
        </div>
      </div>
      ${
        state.drawerOpen
          ? `<div class="rsdw-coop-hud__drawer">
               <div class="rsdw-coop-hud__prefs">
                 <div class="rsdw-coop-swatches" title="Your 3D player body color">
                   <span>Your Sphere</span>
                   ${colorSwatchesHtml}
                 </div>
                 <button type="button" id="coop-hud-avatars" class="rsdw-btn rsdw-btn--xs ${state.avatarsVisible ? "rsdw-btn--info" : ""}" title="Show or hide teammate 3D spheres in viewport">${state.avatarsVisible ? "Spheres: On" : "Spheres: Off"}</button>
               </div>
               <div class="rsdw-coop-hud__peers">${peersHtml}</div>
               <div class="rsdw-coop-hud__chat" id="coop-hud-chat-log">${chatHtml || `<div class="rsdw-coop-chat-line is-sys">No messages yet.</div>`}</div>
               <form id="coop-hud-chat-form" class="rsdw-coop-hud__form">
                 <input id="coop-hud-chat-input" type="text" placeholder="Message teammates…" maxlength="400" autocomplete="off" />
                 <button type="submit" class="rsdw-btn rsdw-btn--xs rsdw-btn--primary">Send</button>
               </form>
             </div>`
          : ""
      }
    `;

    el.querySelector("#coop-hud-toggle")?.addEventListener("click", () => {
      state.drawerOpen = !state.drawerOpen;
      if (state.drawerOpen) state.unreadChat = 0;
      renderHud();
    });
    el.querySelector("#coop-hud-avatars")?.addEventListener("click", () => {
      state.avatarsVisible = !state.avatarsVisible;
      bridge.coop.setAvatarsVisible?.(state.avatarsVisible);
      renderHud();
    });
    for (const sw of el.querySelectorAll("[data-coop-set-color]")) {
      sw.addEventListener("click", async () => {
        const res = await coopApi.setColor?.(sw.dataset.coopSetColor);
        if (res?.state) applyStateSnapshot(res.state);
        renderHud();
        if (state.tabActive && containerEl) renderTab(containerEl);
      });
    }
    el.querySelector("#coop-hud-leave")?.addEventListener("click", leaveOrStop);
    el.querySelector("#coop-hud-ping")?.addEventListener("click", () => {
      const cam = bridge.coop.getCameraWorldState?.();
      if (!cam) return;
      const pos = { x: cam.tx ?? cam.x, y: cam.ty ?? cam.y, z: cam.tz ?? cam.z };
      coopApi.sendPing(pos, `${state.self?.name || "Builder"} pinged here`).catch(() => {});
    });
    el.querySelector("#coop-hud-fly-ping")?.addEventListener("click", () => {
      if (state.lastPing?.position) bridge.coop.flyToWorldPoint?.(state.lastPing.position);
    });
    for (const btn of el.querySelectorAll("[data-hud-view-1st]")) {
      btn.addEventListener("click", () => {
        const id = btn.dataset.hudView1st;
        if (state.viewingPeerId === id && state.viewingMode === "first") stopViewingPeer({ restoreCamera: true });
        else startViewingPeer(id, "first");
      });
    }
    for (const btn of el.querySelectorAll("[data-hud-view-3rd]")) {
      btn.addEventListener("click", () => {
        const id = btn.dataset.hudView3rd;
        if (state.viewingPeerId === id && state.viewingMode === "third") stopViewingPeer({ restoreCamera: true });
        else startViewingPeer(id, "third");
      });
    }
    for (const btn of el.querySelectorAll("[data-hud-fly]")) {
      btn.addEventListener("click", () => {
        const peer = state.peers.find((p) => p.peerId === btn.dataset.hudFly);
        if (peer?.camera) bridge.coop.flyToWorldPoint?.({ x: peer.camera.tx ?? peer.camera.x, y: peer.camera.ty ?? peer.camera.y, z: peer.camera.tz ?? peer.camera.z });
      });
    }
    for (const btn of el.querySelectorAll("[data-hud-role]")) {
      btn.addEventListener("click", async () => {
        const res = await coopApi.setPeerRole(btn.dataset.hudRole, btn.dataset.nextRole);
        if (res?.state) applyStateSnapshot(res.state);
        emitStatus();
      });
    }
    for (const btn of el.querySelectorAll("[data-hud-kick]")) {
      btn.addEventListener("click", async () => {
        const res = await coopApi.kickPeer(btn.dataset.hudKick);
        if (res?.state) applyStateSnapshot(res.state);
        emitStatus();
      });
    }
    el.querySelector("#coop-hud-chat-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const inp = el.querySelector("#coop-hud-chat-input");
      const text = (inp?.value || "").trim();
      if (!text) return;
      inp.value = "";
      coopApi.sendChat(text).catch(() => {});
    });
    const log = el.querySelector("#coop-hud-chat-log");
    if (log) log.scrollTop = log.scrollHeight;
    renderFollowBanner();
  }

  function bindPortForwardGuideEvents(targetEl, lanPrimary, gatewayIp, port) {
    const fwCmd = `New-NetFirewallRule -DisplayName "RSDW Base Builder Co-Op" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`;
    targetEl.querySelector("#coop-open-router")?.addEventListener("click", () => {
      api.openExternalUrl?.(`http://${gatewayIp}`);
    });
    targetEl.querySelector("#coop-copy-lan-ip")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(lanPrimary).catch(() => {});
      bridge.showNotice?.(`Copied Local IP: ${lanPrimary}`);
    });
    targetEl.querySelector("#coop-copy-fw")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(fwCmd).catch(() => {});
      bridge.showNotice?.("Copied Windows Firewall PowerShell rule!");
    });
    targetEl.querySelector("#coop-test-public-port")?.addEventListener("click", testMyPublicPort);
  }

  async function sendInviteToLanPeer(peer, { hostFirst = false } = {}) {
    if (!peer?.host) return;
    if (hostFirst && (!state.connected || state.mode !== "host")) {
      await startHosting();
      if (!state.connected || state.mode !== "host") return;
    }
    try {
      const res = await coopApi.sendLanInvite?.({
        targetIp: peer.host,
        targetPort: peer.udpPort || 47841,
        targetInstanceId: peer.instanceId || "",
      });
      if (res?.ok) {
        state.notice = `Sent Co-Op invite to ${peer.builderName} (${peer.hostname})!`;
        bridge.showNotice?.(state.notice);
      } else {
        state.error = res?.error || "Could not send LAN invite.";
      }
    } catch (err) {
      state.error = err?.message || String(err);
    }
    if (containerEl) renderTab(containerEl);
  }

  function renderNearbyLanPeersHtml({ isHosting = false } = {}) {
    const openOnlyPeers = (state.lanPeers || []).filter((p) => p.status !== "hosting");
    if (!openOnlyPeers.length) {
      return isHosting
        ? `<div class="rsdw-muted" style="font-size:0.76rem;">No other idle PCs running RSDW Base Builder detected on LAN right now.</div>`
        : "";
    }
    return openOnlyPeers
      .map(
        (p) => `
          <div class="rsdw-check-row is-done" style="flex-wrap:wrap;gap:8px;">
            <div class="rsdw-check-copy">
              <div class="rsdw-btn-row" style="gap:6px;">
                <strong>${escapeHtml(p.builderName)}</strong>
                <span class="rsdw-source-tag rsdw-source-tag--base">${escapeHtml(p.hostname)}</span>
                <span class="rsdw-source-tag rsdw-source-tag--paks">App Open</span>
              </div>
              <div class="rsdw-muted" style="font-size:0.73rem;margin-top:2px;">
                <code>${escapeHtml(p.host)}</code>${p.buildName ? ` &bull; ${escapeHtml(p.buildName)} (${Number(p.pieceCount || 0).toLocaleString()} pcs)` : ""}${p.appVersion ? ` &bull; v${escapeHtml(p.appVersion)}` : ""}
              </div>
            </div>
            <button type="button" class="rsdw-btn rsdw-btn--sm ${isHosting ? "rsdw-btn--info" : "rsdw-btn--success"}" data-lan-invite-peer="${escapeHtml(p.instanceId)}" data-invite-host-first="${isHosting ? "0" : "1"}" ${state.busy ? "disabled" : ""}>${isHosting ? "Send Invite" : "Host &amp; Invite"}</button>
          </div>`
      )
      .join("");
  }

  function renderTab(targetEl) {
    containerEl = targetEl;
    if (!targetEl) return;

    const lanPrimary = state.lanAddresses[0]?.address || "127.0.0.1";
    const gatewayIp = state.gatewayIp || "192.168.1.1";
    const port = Number(state.room?.port || state.hostDraft.port || 47840);
    const onlineEnabled = typeof getOnlineEnabled === "function" ? Boolean(getOnlineEnabled()) : true;
    const activePin = state.connected ? state.activePin : state.hostDraft.pin;
    const lanInviteLink = formatInviteLink(lanPrimary, port, activePin);
    const publicInviteLink = onlineEnabled && state.publicIp ? formatInviteLink(state.publicIp, port, activePin) : "";
    const defaultName = resolvePlayerName(state.hostDraft.hostName);
    const sceneMeta = bridge.getActiveBuildMeta?.() || { placedCount: 0, buildName: "" };

    if (state.connected) {
      const isHost = state.mode === "host";
      const myColor = state.self?.color || "#e6c278";
      const tabSwatchesHtml = PLAYER_COLOR_SWATCHES.map(
        (hex) =>
          `<button type="button" class="rsdw-coop-swatch ${myColor.toLowerCase() === hex.toLowerCase() ? "is-active" : ""}" data-tab-set-color="${hex}" style="background:${hex};" title="Set your 3D sphere color"></button>`
      ).join("");
      const peersRows = (state.peers || [])
        .map((p) => {
          const isMe = p.peerId === state.self?.peerId;
          const isViewingFirst = state.viewingPeerId === p.peerId && state.viewingMode === "first";
          const isViewingThird = state.viewingPeerId === p.peerId && state.viewingMode === "third";
          return `
            <div class="rsdw-check-row is-done">
              <span class="rsdw-coop-dot" style="background:${escapeHtml(p.color || "#60a5fa")};width:11px;height:11px;"></span>
              <div class="rsdw-check-copy">
                <strong>${escapeHtml(p.name)}${isMe ? " (You)" : ""}</strong>
                <div class="rsdw-muted" style="font-size:0.74rem;">Role: ${escapeHtml(p.role)}${p.selectedUids?.length ? ` &bull; Editing ${p.selectedUids.length} piece(s)` : ""}${!isMe && p.camera?.navMode ? ` &bull; ${p.camera.navMode === "fly" ? "Fly Cam" : "Orbit Cam"}` : ""}</div>
              </div>
              <div class="rsdw-btn-row" style="gap:5px;flex-wrap:wrap;">
                ${
                  !isMe && p.camera
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm ${isViewingFirst ? "rsdw-btn--primary" : ""}" data-coop-view-1st="${escapeHtml(p.peerId)}" title="View in 1st Person through ${escapeHtml(p.name)}'s eyes">1st View</button>
                       <button type="button" class="rsdw-btn rsdw-btn--sm ${isViewingThird ? "rsdw-btn--primary" : ""}" data-coop-view-3rd="${escapeHtml(p.peerId)}" title="View in 3rd Person behind ${escapeHtml(p.name)}'s colored sphere">3rd View</button>
                       <button type="button" class="rsdw-btn rsdw-btn--sm" data-coop-fly="${escapeHtml(p.peerId)}">Fly To</button>`
                    : ""
                }
                ${
                  isHost && !isMe
                    ? `<button type="button" class="rsdw-btn rsdw-btn--sm" data-coop-role="${escapeHtml(p.peerId)}" data-next-role="${p.role === "spectator" ? "builder" : "spectator"}">${p.role === "spectator" ? "Make Builder" : "Spectator Only"}</button>
                       <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-coop-kick="${escapeHtml(p.peerId)}">Kick</button>`
                    : ""
                }
              </div>
            </div>`;
        })
        .join("");

      targetEl.innerHTML = `
        <div class="rsdw-card">
          <div class="rsdw-card__row" style="gap:10px;flex-wrap:wrap;">
            <div>
              <div class="rsdw-btn-row" style="gap:8px;">
                <h3>${escapeHtml(state.room?.roomName || "Co-Op Session")}</h3>
                <span class="rsdw-source-tag rsdw-source-tag--runeschema">${isHost ? "Hosting Live" : `Connected (${escapeHtml(state.self?.role || "builder")})`}</span>
                <span class="rsdw-source-tag rsdw-source-tag--base">${state.peers.length}/${state.room?.maxPlayers || 8} Online</span>
                ${state.room?.hasPin ? `<span class="rsdw-source-tag rsdw-source-tag--paks">PIN Protected</span>` : ""}
              </div>
              <div class="rsdw-muted" style="margin-top:4px;font-size:0.78rem;">
                Active Build: <strong>${escapeHtml(state.room?.buildName || "Co-Op Build")}</strong>
              </div>
            </div>
            <div class="rsdw-btn-row">
              <button type="button" id="coop-open-viewport" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Back to 3D Builder</button>
              <button type="button" id="coop-stop-leave" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" ${state.busy ? "disabled" : ""}>${isHost ? "Stop Hosting" : "Leave Room"}</button>
            </div>
          </div>

          ${
            isHost
              ? `<div class="rsdw-coop-invite-grid">
                   <div class="rsdw-coop-invite-box">
                     <div class="rsdw-coop-invite-box__label">Local Wi-Fi / LAN Invite <span>(Zero setup)</span></div>
                     <div class="rsdw-coop-invite-box__row">
                       <code class="rsdw-mono">${escapeHtml(lanInviteLink)}</code>
                       <button type="button" id="coop-copy-lan" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Copy LAN Invite</button>
                     </div>
                   </div>
                   <div class="rsdw-coop-invite-box">
                     <div class="rsdw-coop-invite-box__label">Public Internet Invite <span>(Port ${port} forwarded)</span></div>
                     <div class="rsdw-coop-invite-box__row">
                       <code class="rsdw-mono">${escapeHtml(publicInviteLink || "Detecting public IP…")}</code>
                       <div class="rsdw-btn-row" style="gap:6px;">
                         <button type="button" id="coop-copy-pub" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" ${!publicInviteLink ? "disabled" : ""}>Copy Public Invite</button>
                       </div>
                     </div>
                   </div>
                 </div>`
              : ""
          }

          ${state.notice ? `<div class="rsdw-status-banner rsdw-status-banner--ok" style="margin-top:8px;">${escapeHtml(state.notice)}</div>` : ""}
          ${state.error ? `<div class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:8px;">${escapeHtml(state.error)}</div>` : ""}
        </div>

        ${
          isHost
            ? renderPortForwardGuideHtml({
                lanPrimary,
                gatewayIp,
                port,
                publicIp: state.publicIp,
                isHosting: true,
                openByDefault: state.hostVisibility === "public",
              })
            : ""
        }

        <div class="rsdw-card">
          <div class="rsdw-card__row" style="margin-bottom:8px;gap:8px;flex-wrap:wrap;">
            <h3>Connected Builders (${state.peers.length})</h3>
            <div class="rsdw-coop-swatches">
              <span>Your 3D Sphere Color</span>
              ${tabSwatchesHtml}
            </div>
          </div>
          <div class="rsdw-checklist">${peersRows}</div>
        </div>

        <div class="rsdw-card">
          <div class="rsdw-card__row" style="margin-bottom:8px;gap:8px;flex-wrap:wrap;">
            <div>
              <h3>Project Room Mod Kits (${(state.room?.roomMods || []).length})</h3>
              <div class="rsdw-muted" style="font-size:0.74rem;">
                ${isHost ? "Toggle which mod kits are enabled in this Project Room, or broadcast kit .ZIPs directly to connected clients." : "Mod kits enabled in this Project Room (click Nexus or sync .ZIP from host)."}
              </div>
            </div>
            ${
              isHost
                ? `<button type="button" id="coop-broadcast-zips" class="rsdw-btn rsdw-btn--sm rsdw-btn--success" ${!(state.room?.roomMods || []).length || !state.allowKitZipSync ? "disabled" : ""}>Broadcast Kit .ZIPs to Clients</button>`
                : ""
            }
          </div>
          ${
            isHost
              ? `<div class="rsdw-coop-mod-list">
                   ${
                     state.installedKits.length
                       ? state.installedKits
                           .map((k) => {
                             const checked = (state.room?.roomMods || []).some((rm) => String(rm.kit_id).toLowerCase() === String(k.kit_id).toLowerCase());
                             return `<label class="rsdw-coop-mod-chip ${checked ? "is-active" : ""}">
                               <input type="checkbox" data-live-room-mod="${escapeHtml(k.kit_id)}" ${checked ? "checked" : ""} />
                               <span>${escapeHtml(k.kit_name || k.kit_id)}</span>
                               <em>${Number(k.piece_count || 0)}</em>
                             </label>`;
                           })
                           .join("")
                       : `<div class="rsdw-muted" style="font-size:0.76rem;">No modded building kits installed (Vanilla Project Room).</div>`
                   }
                 </div>`
              : `<div class="rsdw-checklist">
                   ${
                     (state.room?.roomMods || []).length
                       ? (state.room.roomMods)
                           .map((m) => {
                             const inst = isKitInstalledLocally(m.kit_id);
                             return `<div class="rsdw-check-row ${inst ? "is-done" : ""}">
                               <div class="rsdw-check-copy">
                                 <strong>${escapeHtml(m.kit_name || m.kit_id)}</strong>
                                 <span class="rsdw-source-tag ${inst ? "rsdw-source-tag--runeschema" : "rsdw-source-tag--paks"}" style="margin-left:6px;">${inst ? "Installed" : "Streamed"}</span>
                               </div>
                               <div class="rsdw-btn-row" style="gap:6px;">
                                 ${m.nexus_url ? `<button type="button" class="rsdw-btn rsdw-btn--xs rsdw-btn--info" data-coop-ext-url="${escapeHtml(m.nexus_url)}">Nexus &#8599;</button>` : ""}
                                 ${!inst && state.room?.allowKitZipSync ? `<button type="button" class="rsdw-btn rsdw-btn--xs rsdw-btn--success" data-live-sync-zip="${escapeHtml(m.kit_id)}">↓ Sync .ZIP</button>` : ""}
                               </div>
                             </div>`;
                           })
                           .join("")
                       : `<div class="rsdw-muted" style="font-size:0.76rem;">100% Vanilla Project Room.</div>`
                   }
                 </div>`
          }
        </div>

        ${
          isHost
            ? `<div class="rsdw-card">
                 <div class="rsdw-card__row" style="margin-bottom:8px;">
                   <div>
                     <h3>Computers Open on LAN (${(state.lanPeers || []).filter((p) => p.status !== "hosting").length})</h3>
                     <div class="rsdw-muted" style="font-size:0.74rem;">Anyone running RSDW Base Builder on your Wi-Fi / LAN shows up here for a 1-click invite.</div>
                   </div>
                   <button type="button" id="coop-lan-probe" class="rsdw-btn rsdw-btn--sm">Scan LAN</button>
                 </div>
                 <div class="rsdw-checklist">${renderNearbyLanPeersHtml({ isHosting: true })}</div>
               </div>`
            : ""
        }
      `;

      targetEl.querySelector("#coop-broadcast-zips")?.addEventListener("click", async () => {
        const res = await coopApi.broadcastKitZips?.({}).catch((e) => ({ ok: false, error: e?.message || String(e) }));
        if (res?.ok) {
          state.notice = `Broadcast ${res.count} building kit .ZIP(s) to connected clients!`;
          bridge.showNotice?.(state.notice);
        } else {
          state.error = res?.error || "Could not broadcast kit .ZIPs.";
        }
        renderTab(targetEl);
      });
      for (const cb of targetEl.querySelectorAll("[data-live-room-mod]")) {
        cb.addEventListener("change", async () => {
          const nextIds = Array.from(targetEl.querySelectorAll("[data-live-room-mod]:checked")).map((x) => x.dataset.liveRoomMod);
          state.selectedRoomKitIds = new Set(nextIds);
          const res = await coopApi.setRoomMods?.({ allowedKitIds: nextIds, allowKitZipSync: state.allowKitZipSync });
          if (res?.state) applyStateSnapshot(res.state);
          renderTab(targetEl);
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-ext-url]")) {
        btn.addEventListener("click", () => api.openExternalUrl?.(btn.dataset.coopExtUrl));
      }
      for (const btn of targetEl.querySelectorAll("[data-live-sync-zip]")) {
        btn.addEventListener("click", () => {
          syncSingleKitZipFromHost({ address: "", pin: "", kitId: btn.dataset.liveSyncZip }).then(() => renderTab(targetEl)).catch(() => {});
        });
      }
      targetEl.querySelector("#coop-lan-probe")?.addEventListener("click", async () => {
        const snap = await coopApi.scanLan?.().catch(() => null);
        if (snap) applyLanSnapshot(snap);
        bridge.showNotice?.("Scanned local network for open RSDW Base Builder PCs.");
      });
      for (const btn of targetEl.querySelectorAll("[data-lan-invite-peer]")) {
        btn.addEventListener("click", () => {
          const peer = (state.lanPeers || []).find((p) => p.instanceId === btn.dataset.lanInvitePeer);
          if (peer) sendInviteToLanPeer(peer, { hostFirst: false });
        });
      }

      targetEl.querySelector("#coop-copy-lan")?.addEventListener("click", () => {
        navigator.clipboard?.writeText(lanInviteLink).catch(() => {});
        bridge.showNotice?.(`Copied LAN invite: ${lanInviteLink}`);
      });
      targetEl.querySelector("#coop-copy-pub")?.addEventListener("click", () => {
        if (!publicInviteLink) return;
        navigator.clipboard?.writeText(publicInviteLink).catch(() => {});
        bridge.showNotice?.(`Copied Public invite: ${publicInviteLink}`);
      });
      targetEl.querySelector("#coop-open-viewport")?.addEventListener("click", () => onOpenBuilder?.());
      targetEl.querySelector("#coop-stop-leave")?.addEventListener("click", leaveOrStop);
      if (isHost) bindPortForwardGuideEvents(targetEl, lanPrimary, gatewayIp, port);

      for (const sw of targetEl.querySelectorAll("[data-tab-set-color]")) {
        sw.addEventListener("click", async () => {
          const res = await coopApi.setColor?.(sw.dataset.tabSetColor);
          if (res?.state) applyStateSnapshot(res.state);
          renderHud();
          renderTab(targetEl);
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-view-1st]")) {
        btn.addEventListener("click", () => {
          startViewingPeer(btn.dataset.coopView1st, "first", { openBuilder: true });
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-view-3rd]")) {
        btn.addEventListener("click", () => {
          startViewingPeer(btn.dataset.coopView3rd, "third", { openBuilder: true });
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-fly]")) {
        btn.addEventListener("click", () => {
          const p = state.peers.find((x) => x.peerId === btn.dataset.coopFly);
          if (p?.camera) {
            bridge.coop.flyToWorldPoint?.({ x: p.camera.tx ?? p.camera.x, y: p.camera.ty ?? p.camera.y, z: p.camera.tz ?? p.camera.z });
            onOpenBuilder?.();
          }
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-role]")) {
        btn.addEventListener("click", async () => {
          const res = await coopApi.setPeerRole(btn.dataset.coopRole, btn.dataset.nextRole);
          if (res?.state) applyStateSnapshot(res.state);
          emitStatus();
          renderTab(targetEl);
        });
      }
      for (const btn of targetEl.querySelectorAll("[data-coop-kick]")) {
        btn.addEventListener("click", async () => {
          const res = await coopApi.kickPeer(btn.dataset.coopKick);
          if (res?.state) applyStateSnapshot(res.state);
          emitStatus();
          renderTab(targetEl);
        });
      }
      return;
    }

    // Offline view: Ultra-fast 2-column Quick Host + Quick Join
    const defaultRoomName = resolveDefaultRoomName();
    const lanListHtml = state.lanRooms.length
      ? state.lanRooms
          .map((r) => {
            const addr = `${r.host}:${r.port}`;
            const promptOpen = state.lanPinPromptAddr === addr;
            return `
              <div class="rsdw-check-row is-done" style="flex-wrap:wrap;gap:8px;">
                <div class="rsdw-check-copy">
                  <div class="rsdw-btn-row" style="gap:6px;">
                    <strong>${escapeHtml(r.roomName)}</strong>
                    <span class="rsdw-source-tag rsdw-source-tag--runeschema">${r.playerCount}/${r.maxPlayers}</span>
                    ${r.hasPin ? `<span class="rsdw-source-tag rsdw-source-tag--paks">PIN</span>` : ""}
                    ${r.moddedKitCount ? `<span class="rsdw-source-tag rsdw-source-tag--ue4ss">${r.moddedKitCount} mod${r.moddedKitCount === 1 ? "" : "s"}</span>` : ""}
                  </div>
                  <div class="rsdw-muted" style="font-size:0.74rem;margin-top:2px;">
                    ${escapeHtml(r.hostName)} &bull; ${Number(r.pieceCount || 0).toLocaleString()} pcs &bull; <code>${escapeHtml(addr)}</code>
                  </div>
                  ${
                    Array.isArray(r.roomMods) && r.roomMods.length
                      ? `<div class="rsdw-btn-row" style="gap:4px;margin-top:4px;flex-wrap:wrap;">${renderModPillsHtml(r.roomMods)}</div>`
                      : ""
                  }
                </div>
                ${
                  promptOpen
                    ? `<form class="rsdw-btn-row" data-lan-pin-form="${escapeHtml(addr)}" style="gap:6px;">
                         <input type="password" class="rsdw-coop-inline-pin" placeholder="Enter PIN" autocomplete="off" />
                         <button type="submit" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Join</button>
                       </form>`
                    : `<button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" data-lan-join="${escapeHtml(addr)}" data-lan-pin="${r.hasPin ? "1" : "0"}">Join</button>`
                }
              </div>`;
          })
          .join("")
      : `<div class="rsdw-muted" style="font-size:0.77rem;">Scanning local Wi-Fi / LAN… Any nearby Co-Op room pops up here for 1-click join.</div>`;

    const recentHtml = state.recentRooms.length
      ? `<div class="rsdw-coop-recent">
           <span class="rsdw-coop-recent__label">Recent</span>
           <div class="rsdw-filter-chips">
             ${state.recentRooms
               .map(
                 (r) =>
                   `<button type="button" class="rsdw-chip" data-recent-join="${escapeHtml(r.address)}" data-recent-pin="${r.hasPin ? "1" : "0"}" title="Reconnect to ${escapeHtml(r.address)}">${escapeHtml(r.label)}${r.hasPin ? " (PIN)" : ""}</button>`
               )
               .join("")}
           </div>
         </div>`
      : "";

    const cliCmd = `node desktop/src/coop-cli.js --name "${(defaultRoomName || "Guild Build").replace(/"/g, "")}" --port ${port}${state.hostDraft.pin ? ` --pin "${state.hostDraft.pin}"` : ""} --save ./coop-room.json`;

    targetEl.innerHTML = `
      ${state.error ? `<div class="rsdw-status-banner rsdw-status-banner--error">${escapeHtml(state.error)}</div>` : ""}
      ${
        state.notice
          ? `<div class="rsdw-status-banner rsdw-status-banner--ok" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
               <span>${escapeHtml(state.notice)}</span>
               ${
                 state.lastJoinedTarget
                   ? `<button type="button" id="coop-quick-reconnect" class="rsdw-btn rsdw-btn--xs rsdw-btn--primary" ${state.busy ? "disabled" : ""}>Reconnect to ${escapeHtml(state.lastJoinedTarget.roomName)}</button>`
                   : ""
               }
             </div>`
          : ""
      }

      <div class="rsdw-coop-columns">
        <div class="rsdw-card rsdw-coop-col-card">
          <div class="rsdw-card__row" style="margin-bottom:4px;">
            <h3>Host a Project Room</h3>
            <span class="rsdw-source-tag rsdw-source-tag--base">${Number(sceneMeta.placedCount || 0).toLocaleString()} pcs</span>
          </div>
          <p class="rsdw-muted" style="margin-bottom:10px;">Broadcast your active project as a live Project Room. Multiple PCs on the same LAN can host different projects at once.</p>

          <div class="rsdw-coop-seg" role="group" aria-label="Host Visibility">
            <button type="button" data-host-vis="lan" class="${state.hostVisibility === "lan" ? "is-active" : ""}">
              <strong>Local LAN Room</strong>
              <span>Instant · Appears on LAN</span>
            </button>
            <button type="button" data-host-vis="public" class="${state.hostVisibility === "public" ? "is-active" : ""}">
              <strong>Public Project Room</strong>
              <span>${onlineEnabled ? "Friends anywhere via code/IP" : "Online toggle is OFF"}</span>
            </button>
          </div>
          ${
            state.hostVisibility === "public" && !onlineEnabled
              ? `<div class="rsdw-status-banner" style="margin-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                   <span style="font-size:0.76rem;">Online Features are currently turned OFF (LAN-Only Mode).</span>
                   <button type="button" id="coop-enable-online-btn" class="rsdw-btn rsdw-btn--xs rsdw-btn--primary">Enable Online</button>
                 </div>`
              : ""
          }

          <div class="rsdw-form-grid" style="margin-top:10px;">
            <label class="rsdw-field rsdw-field--full">
              <span>Room Name</span>
              <input id="coop-host-room" type="text" maxlength="64" value="${escapeHtml(defaultRoomName)}" placeholder="Guild Hall Build" />
            </label>
            <label class="rsdw-field rsdw-field--full">
              <span>Room PIN (Optional)</span>
              <div class="rsdw-btn-row" style="gap:6px;">
                <input id="coop-host-pin" type="text" maxlength="20" value="${escapeHtml(state.hostDraft.pin)}" placeholder="Leave blank for open room" style="flex:1;" />
                <button type="button" id="coop-gen-pin" class="rsdw-btn rsdw-btn--sm" title="Generate a quick 4-digit PIN">4-Digit PIN</button>
              </div>
            </label>
          </div>

          <div class="rsdw-coop-mod-box" style="margin-top:10px;">
            <div class="rsdw-card__row" style="gap:6px;margin-bottom:6px;">
              <span class="rsdw-muted" style="font-size:0.72rem;font-weight:800;text-transform:uppercase;letter-spacing:0.05em;">
                Project Room Mods (${state.selectedRoomKitIds ? state.selectedRoomKitIds.size : 0}/${state.installedKits.length})
              </span>
              <div class="rsdw-btn-row" style="gap:4px;">
                <button type="button" id="coop-mods-scene" class="rsdw-btn rsdw-btn--xs" title="Select only mod kits used in the active build">Scene Only</button>
                <button type="button" id="coop-mods-all" class="rsdw-btn rsdw-btn--xs">All</button>
                <button type="button" id="coop-mods-none" class="rsdw-btn rsdw-btn--xs">Vanilla</button>
              </div>
            </div>
            <div class="rsdw-coop-mod-list">
              ${
                state.installedKits.length
                  ? state.installedKits
                      .map((k) => {
                        const checked = state.selectedRoomKitIds ? state.selectedRoomKitIds.has(k.kit_id) : k.enabled !== false;
                        return `<label class="rsdw-coop-mod-chip ${checked ? "is-active" : ""}">
                          <input type="checkbox" data-host-room-mod="${escapeHtml(k.kit_id)}" ${checked ? "checked" : ""} />
                          <span>${escapeHtml(k.kit_name || k.kit_id)}</span>
                          <em>${Number(k.piece_count || 0)}</em>
                        </label>`;
                      })
                      .join("")
                  : `<span class="rsdw-muted" style="font-size:0.75rem;">No modded building kits installed (Vanilla Project Room).</span>`
              }
            </div>
            <label class="mod-filter-toggle" style="margin-top:8px;font-size:0.75rem;">
              <input id="coop-host-allow-zip-sync" type="checkbox" ${state.allowKitZipSync ? "checked" : ""} />
              <span>Allow clients to download &amp; sync enabled mod kit <code>.zip</code>s directly from this PC</span>
            </label>
          </div>

          <details class="rsdw-coop-adv" style="margin-top:10px;">
            <summary>Advanced &amp; 24/7 Dedicated Server</summary>
            <div class="rsdw-form-grid" style="margin-top:8px;">
              <label class="rsdw-field">
                <span>Your Name</span>
                <input id="coop-host-name" type="text" maxlength="40" value="${escapeHtml(state.hostDraft.hostName || defaultName)}" placeholder="Host" />
              </label>
              <label class="rsdw-field">
                <span>TCP Port</span>
                <input id="coop-host-port" type="number" min="1024" max="65535" value="${port}" />
              </label>
              <label class="rsdw-field">
                <span>Guest Role</span>
                <select id="coop-host-role">
                  <option value="builder" ${state.hostDraft.defaultRole !== "spectator" ? "selected" : ""}>Builder (Can edit)</option>
                  <option value="spectator" ${state.hostDraft.defaultRole === "spectator" ? "selected" : ""}>Spectator (View only)</option>
                </select>
              </label>
              <label class="rsdw-field" style="justify-content:center;">
                <span class="mod-filter-toggle" style="margin-top:14px;">
                  <input id="coop-host-lan-beacon" type="checkbox" ${state.hostDraft.lanBroadcast ? "checked" : ""} />
                  <span>LAN Auto-Discovery</span>
                </span>
              </label>
            </div>
            <div style="margin-top:8px;">
              <div class="rsdw-muted" style="font-size:0.72rem;margin-bottom:4px;">Headless Dedicated CLI (24/7 server without GUI):</div>
              <div class="rsdw-btn-row" style="gap:6px;">
                <code class="rsdw-mono rsdw-coop-code-pill">${escapeHtml(cliCmd)}</code>
                <button type="button" id="coop-copy-cli" class="rsdw-btn rsdw-btn--xs">Copy</button>
              </div>
            </div>
          </details>

          <div class="rsdw-btn-row" style="margin-top:12px;">
            <button type="button" id="coop-start-host" class="rsdw-btn rsdw-btn--success" style="width:100%;" ${state.busy ? "disabled" : ""}>${state.busy ? "Starting Project Room…" : "Host Project Room"}</button>
          </div>
        </div>

        <div class="rsdw-card rsdw-coop-col-card">
          <div class="rsdw-card__row" style="margin-bottom:4px;">
            <h3>Project Rooms &amp; Network</h3>
            <span class="rsdw-source-tag rsdw-source-tag--runeschema">${state.lanRooms.length} room${state.lanRooms.length === 1 ? "" : "s"} on LAN</span>
          </div>
          <p class="rsdw-muted" style="margin-bottom:10px;">Join any Project Room hosted on your LAN below, or type/paste a Room Code or IP to preview and join a broadcasted Project Room.</p>

          <div class="rsdw-coop-paste-row">
            <input id="coop-join-addr" type="text" value="${escapeHtml(state.joinDraft.address)}" placeholder="Room code (rsdw://...) or IP:Port" />
            <button type="button" id="coop-paste-btn" class="rsdw-btn rsdw-btn--sm" title="Paste invite code from clipboard &amp; preview room">Paste</button>
            <button type="button" id="coop-test-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--info" ${state.busy ? "disabled" : ""} title="Look up broadcasted Project Room details">Find Room</button>
            <button type="button" id="coop-join-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" ${state.busy ? "disabled" : ""}>${state.busy ? "…" : "Join"}</button>
          </div>

          <div class="rsdw-btn-row" style="margin-top:8px;gap:6px;">
            <input id="coop-join-pin" type="password" value="${escapeHtml(state.joinDraft.pin)}" placeholder="PIN (only if required)" style="flex:1;min-height:32px;height:32px;" />
            <input id="coop-join-name" type="text" maxlength="40" value="${escapeHtml(state.joinDraft.name || defaultName)}" placeholder="Your Name" style="flex:1;min-height:32px;height:32px;" />
          </div>

          ${
            state.testResult
              ? state.testResult.ok
                ? `<div class="rsdw-coop-preview-card" style="margin-top:10px;">
                     <div class="rsdw-card__row" style="gap:8px;flex-wrap:wrap;">
                       <div>
                         <div class="rsdw-btn-row" style="gap:6px;">
                           <strong>${escapeHtml(state.testResult.info?.roomName || "Project Room")}</strong>
                           <span class="rsdw-source-tag rsdw-source-tag--runeschema">${Number(state.testResult.info?.playerCount || 1)}/${Number(state.testResult.info?.maxPlayers || 8)} online</span>
                           ${state.testResult.info?.hasPin ? `<span class="rsdw-source-tag rsdw-source-tag--paks">PIN</span>` : ""}
                           ${state.testResult.info?.moddedKitCount ? `<span class="rsdw-source-tag rsdw-source-tag--ue4ss">${state.testResult.info.moddedKitCount} mod kit(s)</span>` : ""}
                         </div>
                         <div class="rsdw-muted" style="font-size:0.74rem;margin-top:3px;">
                           Project: <strong>${escapeHtml(state.testResult.info?.buildName || "Build")}</strong> (${Number(state.testResult.info?.pieceCount || 0).toLocaleString()} pcs) &bull; Host: ${escapeHtml(state.testResult.info?.hostName || "Host")} &bull; ${state.testResult.latencyMs}ms
                         </div>
                         <div class="rsdw-btn-row" style="gap:4px;margin-top:5px;flex-wrap:wrap;">
                           ${renderModPillsHtml(state.testResult.info?.roomMods || [])}
                         </div>
                       </div>
                       <button type="button" id="coop-join-preview-btn" class="rsdw-btn rsdw-btn--sm rsdw-btn--success" ${state.busy ? "disabled" : ""}>Join Project Room</button>
                     </div>
                   </div>`
                : `<div class="rsdw-status-banner rsdw-status-banner--error" style="margin-top:8px;">No Project Room found at <code>${escapeHtml(state.joinDraft.address)}</code>: ${escapeHtml(state.testResult.error)}</div>`
              : ""
          }

          ${recentHtml}

          <div class="rsdw-divider-top" style="margin-top:12px;padding-top:10px;">
            <div class="rsdw-card__row" style="margin-bottom:6px;gap:8px;">
              <div class="rsdw-muted" style="font-size:0.72rem;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;">
                LAN Project Rooms (${state.lanRooms.length})
              </div>
              <div class="rsdw-btn-row" style="gap:8px;">
                <label class="mod-filter-toggle" style="font-size:0.72rem;" title="Allow other PCs on your Wi-Fi/LAN to see this PC and hosted Project Rooms">
                  <input id="coop-lan-discoverable" type="checkbox" ${state.lanDiscoverable ? "checked" : ""} />
                  <span>Broadcast PC</span>
                </label>
                <button type="button" id="coop-lan-probe" class="rsdw-btn rsdw-btn--xs">Scan LAN</button>
              </div>
            </div>
            <div class="rsdw-checklist">
              ${lanListHtml}
            </div>
            ${
              (state.lanPeers || []).filter((p) => p.status !== "hosting").length > 0
                ? `<div class="rsdw-muted" style="font-size:0.7rem;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;margin:10px 0 6px;">Other PCs Open on LAN (${(state.lanPeers || []).filter((p) => p.status !== "hosting").length})</div>
                   <div class="rsdw-checklist">${renderNearbyLanPeersHtml({ isHosting: false })}</div>`
                : ""
            }
          </div>
        </div>
      </div>

      ${renderPortForwardGuideHtml({
        lanPrimary,
        gatewayIp,
        port,
        publicIp: state.publicIp,
        isHosting: false,
        openByDefault: state.hostVisibility === "public",
      })}
    `;

    const syncHost = () => {
      const roomInp = targetEl.querySelector("#coop-host-room");
      if (roomInp) state.hostDraft.roomName = roomInp.value || "";
      const nameInp = targetEl.querySelector("#coop-host-name");
      if (nameInp) state.hostDraft.hostName = nameInp.value || "";
      const portInp = targetEl.querySelector("#coop-host-port");
      if (portInp) state.hostDraft.port = Number(portInp.value || 47840);
      const pinInp = targetEl.querySelector("#coop-host-pin");
      if (pinInp) state.hostDraft.pin = pinInp.value || "";
      const roleInp = targetEl.querySelector("#coop-host-role");
      if (roleInp) state.hostDraft.defaultRole = roleInp.value || "builder";
      const beaconInp = targetEl.querySelector("#coop-host-lan-beacon");
      if (beaconInp) state.hostDraft.lanBroadcast = Boolean(beaconInp.checked);
    };
    const syncJoin = () => {
      state.joinDraft.address = targetEl.querySelector("#coop-join-addr")?.value || "";
      state.joinDraft.pin = targetEl.querySelector("#coop-join-pin")?.value || "";
      state.joinDraft.name = targetEl.querySelector("#coop-join-name")?.value || "";
    };

    targetEl.querySelector("#coop-host-room")?.addEventListener("input", () => {
      state.hostRoomEdited = true;
      syncHost();
    });
    for (const sel of ["#coop-host-name", "#coop-host-port", "#coop-host-pin", "#coop-host-role", "#coop-host-lan-beacon"]) {
      targetEl.querySelector(sel)?.addEventListener("input", syncHost);
      targetEl.querySelector(sel)?.addEventListener("change", syncHost);
    }
    for (const sel of ["#coop-join-addr", "#coop-join-pin", "#coop-join-name"]) {
      targetEl.querySelector(sel)?.addEventListener("input", syncJoin);
    }
    targetEl.querySelector("#coop-quick-reconnect")?.addEventListener("click", () => {
      if (!state.lastJoinedTarget) return;
      requestJoinWithModCheck(state.lastJoinedTarget);
    });
    targetEl.querySelector("#coop-join-addr")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        syncJoin();
        requestJoinWithModCheck({ address: state.joinDraft.address, pin: state.joinDraft.pin, name: state.joinDraft.name });
      }
    });

    for (const btn of targetEl.querySelectorAll("[data-host-vis]")) {
      btn.addEventListener("click", () => {
        syncHost();
        state.hostVisibility = btn.dataset.hostVis || "lan";
        renderTab(targetEl);
      });
    }
    targetEl.querySelector("#coop-gen-pin")?.addEventListener("click", () => {
      syncHost();
      state.hostDraft.pin = String(1000 + Math.floor(Math.random() * 9000));
      renderTab(targetEl);
    });
    targetEl.querySelector("#coop-copy-cli")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(cliCmd).catch(() => {});
      bridge.showNotice?.("Copied dedicated Co-Op server command!");
    });
    targetEl.querySelector("#coop-start-host")?.addEventListener("click", () => {
      syncHost();
      startHosting();
    });

    targetEl.querySelector("#coop-host-allow-zip-sync")?.addEventListener("change", (e) => {
      state.allowKitZipSync = Boolean(e.target.checked);
    });
    for (const cb of targetEl.querySelectorAll("[data-host-room-mod]")) {
      cb.addEventListener("change", () => {
        const nextIds = Array.from(targetEl.querySelectorAll("[data-host-room-mod]:checked")).map((x) => x.dataset.hostRoomMod);
        state.selectedRoomKitIds = new Set(nextIds);
        renderTab(targetEl);
      });
    }
    targetEl.querySelector("#coop-mods-scene")?.addEventListener("click", () => {
      const sceneIds = new Set((bridge.getSceneSources?.()?.kits || []).map((k) => String(k.kitId || k.kit_id || "").toLowerCase()));
      state.selectedRoomKitIds = new Set(
        state.installedKits.filter((k) => sceneIds.has(String(k.kit_id || "").toLowerCase())).map((k) => k.kit_id)
      );
      renderTab(targetEl);
    });
    targetEl.querySelector("#coop-mods-all")?.addEventListener("click", () => {
      state.selectedRoomKitIds = new Set(state.installedKits.map((k) => k.kit_id));
      renderTab(targetEl);
    });
    targetEl.querySelector("#coop-mods-none")?.addEventListener("click", () => {
      state.selectedRoomKitIds = new Set();
      renderTab(targetEl);
    });
    targetEl.querySelector("#coop-enable-online-btn")?.addEventListener("click", async () => {
      await onSetOnlineEnabled?.(true);
      await refreshIps();
      bridge.showNotice?.("Online Features enabled!");
      renderTab(targetEl);
    });
    targetEl.querySelector("#coop-join-preview-btn")?.addEventListener("click", () => {
      syncJoin();
      requestJoinWithModCheck({ address: state.joinDraft.address, pin: state.joinDraft.pin, name: state.joinDraft.name });
    });
    targetEl.querySelector("#coop-paste-btn")?.addEventListener("click", async () => {
      try {
        const clip = String((await navigator.clipboard?.readText?.()) || "").trim();
        if (!clip) {
          bridge.showNotice?.("Clipboard is empty.");
          return;
        }
        state.joinDraft.address = clip;
        const addrInp = targetEl.querySelector("#coop-join-addr");
        if (addrInp) addrInp.value = clip;
        syncJoin();
        // Auto-preview the broadcasted Project Room immediately on paste!
        state.error = "";
        state.testResult = null;
        state.busy = true;
        renderTab(targetEl);
        try {
          state.testResult = await coopApi.testEndpoint({ address: clip });
        } catch (err) {
          state.testResult = { ok: false, error: err?.message || String(err) };
        } finally {
          state.busy = false;
          renderTab(targetEl);
        }
      } catch {
        targetEl.querySelector("#coop-join-addr")?.focus();
      }
    });

    targetEl.querySelector("#coop-test-btn")?.addEventListener("click", async () => {
      syncJoin();
      if (!state.joinDraft.address.trim()) {
        state.error = "Paste an invite link or IP:Port to test.";
        renderTab(targetEl);
        return;
      }
      state.error = "";
      state.testResult = null;
      state.busy = true;
      renderTab(targetEl);
      try {
        state.testResult = await coopApi.testEndpoint({ address: state.joinDraft.address.trim() });
      } catch (err) {
        state.testResult = { ok: false, error: err?.message || String(err) };
      } finally {
        state.busy = false;
        renderTab(targetEl);
      }
    });

    targetEl.querySelector("#coop-join-btn")?.addEventListener("click", () => {
      syncJoin();
      requestJoinWithModCheck({ address: state.joinDraft.address, pin: state.joinDraft.pin, name: state.joinDraft.name });
    });

    for (const btn of targetEl.querySelectorAll("[data-recent-join]")) {
      btn.addEventListener("click", () => {
        syncJoin();
        const addr = btn.dataset.recentJoin;
        const needsPin = btn.dataset.recentPin === "1";
        state.joinDraft.address = addr;
        if (needsPin && !state.joinDraft.pin) {
          state.error = `Enter PIN for ${addr} and click Join.`;
          renderTab(targetEl);
          targetEl.querySelector("#coop-join-pin")?.focus();
          return;
        }
        requestJoinWithModCheck({ address: addr, pin: state.joinDraft.pin, name: state.joinDraft.name });
      });
    }

    for (const btn of targetEl.querySelectorAll("[data-lan-join]")) {
      btn.addEventListener("click", () => {
        syncJoin();
        const addr = btn.dataset.lanJoin;
        const needsPin = btn.dataset.lanPin === "1";
        if (needsPin && !state.joinDraft.pin) {
          state.lanPinPromptAddr = addr;
          state.error = "";
          renderTab(targetEl);
          targetEl.querySelector(`[data-lan-pin-form="${CSS.escape(addr)}"] input`)?.focus();
          return;
        }
        requestJoinWithModCheck({ address: addr, pin: state.joinDraft.pin, name: state.joinDraft.name });
      });
    }

    for (const form of targetEl.querySelectorAll("[data-lan-pin-form]")) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        syncJoin();
        const addr = form.dataset.lanPinForm;
        const pinVal = form.querySelector("input")?.value || "";
        requestJoinWithModCheck({ address: addr, pin: pinVal, name: state.joinDraft.name });
      });
    }

    targetEl.querySelector("#coop-lan-probe")?.addEventListener("click", async () => {
      const snap = await coopApi.scanLan?.().catch(() => null);
      if (snap) applyLanSnapshot(snap);
      bridge.showNotice?.("Scanned local network for RSDW Base Builder PCs & Co-Op rooms.");
    });
    targetEl.querySelector("#coop-lan-discoverable")?.addEventListener("change", async (e) => {
      const snap = await coopApi.setLanDiscoverable?.(Boolean(e.target.checked)).catch(() => null);
      if (snap) applyLanSnapshot(snap);
      bridge.showNotice?.(e.target.checked ? "This PC is now discoverable on LAN." : "LAN broadcast paused for this PC.");
    });
    for (const btn of targetEl.querySelectorAll("[data-lan-invite-peer]")) {
      btn.addEventListener("click", () => {
        syncHost();
        const peer = (state.lanPeers || []).find((p) => p.instanceId === btn.dataset.lanInvitePeer);
        if (peer) sendInviteToLanPeer(peer, { hostFirst: btn.dataset.inviteHostFirst === "1" });
      });
    }

    bindPortForwardGuideEvents(targetEl, lanPrimary, gatewayIp, port);
  }

  return {
    getState: () => ({ ...state }),
    openTab: async (targetEl) => {
      state.tabActive = true;
      containerEl = targetEl;
      await refreshInstalledKits();
      renderTab(targetEl);
      syncLocalLanMeta();
      await refreshIps();
      const res = await coopApi.scanLan().catch(() => null);
      if (res) applyLanSnapshot(res);
      if (state.tabActive && containerEl) renderTab(containerEl);
    },
    closeTab: () => {
      state.tabActive = false;
      containerEl = null;
      coopApi.stopScanLan().catch(() => {});
    },
  };
}
