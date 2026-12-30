const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("rsdwDesktop", {
  isDesktop: true,

  // Custom frameless window controls
  windowControls: {
    minimize: () => ipcRenderer.invoke("rsdw:win-minimize"),
    toggleMaximize: () => ipcRenderer.invoke("rsdw:win-toggle-maximize"),
    close: () => ipcRenderer.invoke("rsdw:win-close"),
    isMaximized: () => ipcRenderer.invoke("rsdw:win-is-maximized"),
    onMaximizedChange: (cb) => subscribe("rsdw:win-maximized-changed", cb),
  },

  // App info, config, system performance & AppData storage
  getInfo: () => ipcRenderer.invoke("rsdw:get-info"),
  getSystemStats: () => ipcRenderer.invoke("rsdw:get-system-stats"),
  clearMemoryCache: () => ipcRenderer.invoke("rsdw:clear-memory-cache"),
  relaunchApp: () => ipcRenderer.invoke("rsdw:relaunch-app"),
  getMcpConfig: () => ipcRenderer.invoke("rsdw:get-mcp-config"),
  saveConfig: (patch) => ipcRenderer.invoke("rsdw:save-config", patch),
  openAppDataFolder: () => ipcRenderer.invoke("rsdw:open-appdata"),
  openModsFolder: () => ipcRenderer.invoke("rsdw:open-mods-folder"),

  // Workspace Profiles & Kit Testing Sandbox
  profiles: {
    list: () => ipcRenderer.invoke("rsdw:list-profiles"),
    create: (opts) => ipcRenderer.invoke("rsdw:create-profile", opts || {}),
    switch: (profileId) => ipcRenderer.invoke("rsdw:switch-profile", { profileId }),
    update: (profileId, patch) => ipcRenderer.invoke("rsdw:update-profile", { profileId, patch }),
    reset: (profileId) => ipcRenderer.invoke("rsdw:reset-profile", { profileId }),
    delete: (profileId) => ipcRenderer.invoke("rsdw:delete-profile", { profileId }),
    getImpact: (profileId = "") => ipcRenderer.invoke("rsdw:get-profile-impact", { profileId }),
    promoteKitToMain: (kitId, fromProfileId = "") => ipcRenderer.invoke("rsdw:promote-kit-to-main", { kitId, fromProfileId }),
    openFolder: (profileId = "") => ipcRenderer.invoke("rsdw:open-profile-folder", { profileId }),
  },
  saveExportFile: (defaultName, data) => ipcRenderer.invoke("rsdw:save-export-file", { defaultName, data }),
  saveBinaryFile: (opts) => ipcRenderer.invoke("rsdw:save-binary-file", opts),
  save3dPackage: (opts) => ipcRenderer.invoke("rsdw:save-3d-package", opts),
  exportRuneSchemaMod: (opts) => ipcRenderer.invoke("rsdw:export-runeschema-mod", opts),
  getUsmapSchema: (opts) => ipcRenderer.invoke("rsdw:get-usmap-schema", opts || {}),
  propPickMesh: () => ipcRenderer.invoke("rsdw:prop-pick-mesh"),
  propPickTexture: () => ipcRenderer.invoke("rsdw:prop-pick-texture"),
  propExportMesh: (opts) => ipcRenderer.invoke("rsdw:prop-export-mesh", opts),
  propSaveProject: (opts) => ipcRenderer.invoke("rsdw:prop-save-project", opts),
  propOpenProject: () => ipcRenderer.invoke("rsdw:prop-open-project"),
  detectUe5: () => ipcRenderer.invoke("rsdw:detect-ue5"),
  pickUe5Engine: () => ipcRenderer.invoke("rsdw:pick-ue5-engine"),
  pickUe5Project: () => ipcRenderer.invoke("rsdw:pick-ue5-project"),
  runUe5Cook: (opts) => ipcRenderer.invoke("rsdw:run-ue5-cook", opts),
  openProjectDialog: () => ipcRenderer.invoke("rsdw:open-project-dialog"),
  revealInExplorer: (targetPath) => ipcRenderer.invoke("rsdw:reveal-in-explorer", targetPath),

  // Game install detection, Multi-Directory & Generic Kit / Project Folders
  detectGameInstalls: (customPath = "") => ipcRenderer.invoke("rsdw:detect-game", customPath),
  pickGameFolder: () => ipcRenderer.invoke("rsdw:pick-game-folder"),
  removeGameFolder: (targetPath) => ipcRenderer.invoke("rsdw:remove-game-folder", targetPath),
  getBuilderMods: () => ipcRenderer.invoke("rsdw:get-builder-mods"),
  pickBuilderModsFolder: () => ipcRenderer.invoke("rsdw:pick-builder-mods-folder"),
  resetBuilderModsFolder: () => ipcRenderer.invoke("rsdw:reset-builder-mods-folder"),
  addKitFolder: () => ipcRenderer.invoke("rsdw:add-kit-folder"),
  removeKitFolder: (targetPath) => ipcRenderer.invoke("rsdw:remove-kit-folder", targetPath),
  openBuilderModsFolder: () => ipcRenderer.invoke("rsdw:open-builder-mods-folder"),
  addModToBuilderFolder: (mode = "file") => ipcRenderer.invoke("rsdw:add-mod-to-builder-folder", { mode }),
  pickUsmapFile: () => ipcRenderer.invoke("rsdw:pick-usmap-file"),
  downloadLatestUsmap: () => ipcRenderer.invoke("rsdw:download-usmap"),

  // Mod kits & piece management
  listKits: () => ipcRenderer.invoke("rsdw:list-kits"),
  setKitEnabled: (kitId, enabled) => ipcRenderer.invoke("rsdw:set-kit-enabled", { kitId, enabled }),
  removeKit: (kitId) => ipcRenderer.invoke("rsdw:remove-kit", kitId),
  exportKitZip: (kitId) => ipcRenderer.invoke("rsdw:export-kit-zip", kitId),
  updatePieceMetadata: (kitId, targetId, patch) =>
    ipcRenderer.invoke("rsdw:update-piece", { kitId, targetId, patch }),
  resolveKitSource: (kitId, force = false) => ipcRenderer.invoke("rsdw:resolve-kit-source", { kitId, force }),
  syncKit: (kitId, dryRun = false, opts = {}) => ipcRenderer.invoke("rsdw:sync-kit", { kitId, dryRun, ...(opts || {}) }),

  // Mod import & diffing
  pickImportSource: (mode = "file") => ipcRenderer.invoke("rsdw:pick-import-source", mode),
  previewModImport: (options) => ipcRenderer.invoke("rsdw:import-mod", { ...options, dryRun: true }),
  applyModImport: (options) => ipcRenderer.invoke("rsdw:import-mod", { ...options, dryRun: false }),
  autoCacheMissingMods: (options) => ipcRenderer.invoke("rsdw:auto-cache-missing-mods", options || {}),

  // Offline vanilla asset cache sync
  syncVanillaOffline: (scope = "building_piece") => ipcRenderer.invoke("rsdw:sync-vanilla", { scope }),
  cancelVanillaSync: () => ipcRenderer.invoke("rsdw:cancel-vanilla-sync"),
  clearVanillaCache: () => ipcRenderer.invoke("rsdw:clear-vanilla-cache"),

  // GitHub Releases auto-updater, independent Companion Mod updater & live fork changelog
  getUpdateState: () => ipcRenderer.invoke("rsdw:update-state"),
  checkForUpdates: () => ipcRenderer.invoke("rsdw:check-updates"),
  downloadUpdate: () => ipcRenderer.invoke("rsdw:download-update"),
  installUpdate: () => ipcRenderer.invoke("rsdw:install-update"),
  checkCompanionUpdate: () => ipcRenderer.invoke("rsdw:companion-check-update"),
  installCompanionUpdate: (checkResult = null) => ipcRenderer.invoke("rsdw:companion-install-update", { checkResult }),
  getGithubChangelog: (opts) => ipcRenderer.invoke("rsdw:get-changelog", opts || {}),

  // Live UE4SS Game Bridge
  getLiveBridgeState: () => ipcRenderer.invoke("rsdw:live-bridge-state"),
  getBridgeHealth: (opts) => ipcRenderer.invoke("rsdw:live-bridge-health", opts || {}),
  getCompanionApiInfo: () => ipcRenderer.invoke("rsdw:companion-api-info"),
  getCompanionPaksDiff: () => ipcRenderer.invoke("rsdw:companion-paks-diff"),
  syncCompanionPaks: (opts) => ipcRenderer.invoke("rsdw:companion-paks-sync", opts || {}),
  setBridgePakMode: (pakMode) => ipcRenderer.invoke("rsdw:set-bridge-pak-mode", { pakMode }),
  installBridgeAll: () => ipcRenderer.invoke("rsdw:install-bridge-all"),
  verifyBuildMounts: (buildJson) => ipcRenderer.invoke("rsdw:live-bridge-verify-mounts", buildJson),
  getBridgeInstallStatus: () => ipcRenderer.invoke("rsdw:live-bridge-installs"),
  installBridgeMod: (targetPath) => ipcRenderer.invoke("rsdw:live-bridge-install", targetPath),
  uninstallBridgeMod: (targetPath) => ipcRenderer.invoke("rsdw:live-bridge-uninstall", targetPath),
  spawnInGame: (options) => ipcRenderer.invoke("rsdw:live-bridge-spawn", options),
  captureInGame: (options) => ipcRenderer.invoke("rsdw:live-bridge-capture", options),
  readCapturedBuild: () => ipcRenderer.invoke("rsdw:live-bridge-read-capture"),
  deleteInGameGhosts: () => ipcRenderer.invoke("rsdw:live-bridge-delete-ghosts"),
  clearInGameProps: (options) => ipcRenderer.invoke("rsdw:live-bridge-clear-props", options || {}),
  purgeInGameArea: (options) => ipcRenderer.invoke("rsdw:live-bridge-purge-area", options || {}),
  retryFailedInGameSpawn: (options) => ipcRenderer.invoke("rsdw:live-bridge-retry-failed", options || {}),
  cancelInGameSpawn: () => ipcRenderer.invoke("rsdw:live-bridge-cancel"),

  // Offline / Online World Save (.sav) Reader, Implanter & World Edit Mode
  listWorldSaves: () => ipcRenderer.invoke("rsdw:list-world-saves"),
  pickWorldSave: () => ipcRenderer.invoke("rsdw:pick-world-save"),
  readWorldSave: (savPath) => ipcRenderer.invoke("rsdw:read-world-save", savPath),
  implantWorldSave: (options) => ipcRenderer.invoke("rsdw:implant-world-save", options),
  removeFromWorldSave: (options) => ipcRenderer.invoke("rsdw:remove-world-save-buildings", options),

  // Optional GitHub Support Packs (Smooth-Gray Builder's Resource & Carving Templates)
  listSupportPacks: () => ipcRenderer.invoke("rsdw:support-paks-list"),
  installSupportPack: (packId) => ipcRenderer.invoke("rsdw:support-paks-install", packId),
  removeSupportPack: (packId) => ipcRenderer.invoke("rsdw:support-paks-remove", packId),
  saveSupportPackModderZip: (packId) => ipcRenderer.invoke("rsdw:support-paks-save-modder-zip", packId),
  readSupportPackMeasurements: (packId) => ipcRenderer.invoke("rsdw:support-paks-read-measurements", packId),
  onSupportPakProgress: (cb) => subscribe("rsdw:support-pak-progress", cb),

  // Saved Projects Library (AppData/projects)
  listProjects: () => ipcRenderer.invoke("rsdw:list-projects"),
  getProject: (projectId) => ipcRenderer.invoke("rsdw:get-project", projectId),
  saveProject: (payload) => ipcRenderer.invoke("rsdw:save-project", payload || {}),
  duplicateProject: (projectId, opts) => ipcRenderer.invoke("rsdw:duplicate-project", { projectId, ...(opts || {}) }),
  renameProject: (projectId, opts) => ipcRenderer.invoke("rsdw:rename-project", { projectId, ...(opts || {}) }),
  deleteProject: (projectId) => ipcRenderer.invoke("rsdw:delete-project", projectId),
  exportProjectDialog: (opts) => ipcRenderer.invoke("rsdw:export-project-dialog", opts || {}),
  exportActiveProjectDialog: (opts) => ipcRenderer.invoke("rsdw:export-active-project-dialog", opts || {}),

  // Presets & Blueprint Library
  listPresets: () => ipcRenderer.invoke("rsdw:list-presets"),
  loadPreset: (presetId) => ipcRenderer.invoke("rsdw:load-preset", presetId),
  savePreset: (payload) => ipcRenderer.invoke("rsdw:save-preset", payload),
  deletePreset: (presetId) => ipcRenderer.invoke("rsdw:delete-preset", presetId),
  exportPresetZip: (presetId, defaultName) => ipcRenderer.invoke("rsdw:export-preset-zip", { presetId, defaultName }),
  importPresetDialog: () => ipcRenderer.invoke("rsdw:import-preset-dialog"),
  pickPresetImage: () => ipcRenderer.invoke("rsdw:pick-preset-image"),
  listFavorites: () => ipcRenderer.invoke("rsdw:list-favorites"),
  toggleFavorite: (id, favorite) => ipcRenderer.invoke("rsdw:toggle-favorite", { id, favorite }),

  // RSDWBuilds.com Community Builds, Prefabs & Submission Packager
  listRsdwBuildsCatalog: (opts) => ipcRenderer.invoke("rsdw:rsdwbuilds-catalog", opts || {}),
  loadRsdwBuildBlueprint: (opts) => ipcRenderer.invoke("rsdw:rsdwbuilds-load", opts || {}),
  downloadRsdwBuildToLibrary: (entry) => ipcRenderer.invoke("rsdw:rsdwbuilds-download-to-library", entry || {}),
  packageRsdwBuildsSubmission: (payload) => ipcRenderer.invoke("rsdw:rsdwbuilds-submit-package", payload || {}),

  // Discord Rich Presence
  getDiscordRpcStatus: () => ipcRenderer.invoke("rsdw:discord-rpc-status"),
  updateDiscordPresence: (activity) => ipcRenderer.invoke("rsdw:discord-rpc-update", activity || {}),
  setDiscordRpcEnabled: (enabled) => ipcRenderer.invoke("rsdw:discord-rpc-toggle", { enabled: Boolean(enabled) }),
  onDiscordRpcStatus: (cb) => subscribe("rsdw:discord-rpc-status-changed", cb),

  // Live Nexus Mods GraphQL lookup
  searchNexusMods: (opts) => ipcRenderer.invoke("rsdw:nexus-search", opts),
  getNexusModById: (opts) => ipcRenderer.invoke("rsdw:nexus-get-mod", opts),
  listNexusCategoryMods: (opts) => ipcRenderer.invoke("rsdw:nexus-category-mods", opts || {}),
  autoResolveKitNexus: (kitMeta) => ipcRenderer.invoke("rsdw:nexus-auto-resolve", kitMeta),
  saveKitNexusLink: (kitId, nexusMod, opts = {}) =>
    ipcRenderer.invoke("rsdw:nexus-save-kit-link", { kitId, nexusMod, ...opts }),

  // Optional CurseForge lookup & kit linking
  searchCurseForgeMods: (opts) => ipcRenderer.invoke("rsdw:cf-search", opts),
  getCurseForgeMod: (opts) => ipcRenderer.invoke("rsdw:cf-get-mod", opts),
  saveKitCurseForgeLink: (kitId, cfMod, opts = {}) =>
    ipcRenderer.invoke("rsdw:cf-save-kit-link", { kitId, cfMod, ...opts }),
  openExternalUrl: (url) => ipcRenderer.invoke("rsdw:open-external-url", url),
  confirmDialog: (opts) => ipcRenderer.invoke("rsdw:confirm-dialog", opts || {}),

  // Live MCP RPC bridge channel
  onBridgeRpc: (cb) => subscribe("rsdw:bridge-rpc", cb),
  sendBridgeRpcReply: (requestId, payload) => ipcRenderer.send("rsdw:bridge-rpc-reply", { requestId, ...payload }),
  signalBridgeReady: () => ipcRenderer.send("rsdw:bridge-ready"),

  // Live event streams
  onImportProgress: (cb) => subscribe("rsdw:import-progress", cb),
  onVanillaSyncProgress: (cb) => subscribe("rsdw:vanilla-sync-progress", cb),
  onUpdateStatus: (cb) => subscribe("rsdw:update-status", cb),
  onModsChanged: (cb) => subscribe("rsdw:mods-changed", cb),
  onOpenModManager: (cb) => subscribe("rsdw:open-mod-manager", cb),
  onToggleConsole: (cb) => subscribe("rsdw:toggle-console", cb),
  onSaveProject: (cb) => subscribe("rsdw:save-project", cb),
  onUe5CookProgress: (cb) => subscribe("rsdw:ue5-cook-progress", cb),

  // LAN & Public-IP Co-Op Collaborative Building
  coop: {
    getState: () => ipcRenderer.invoke("rsdw:coop-state"),
    getIps: () => ipcRenderer.invoke("rsdw:coop-ips"),
    testEndpoint: (opts) => ipcRenderer.invoke("rsdw:coop-test-endpoint", opts || {}),
    host: (opts) => ipcRenderer.invoke("rsdw:coop-host", opts || {}),
    stop: () => ipcRenderer.invoke("rsdw:coop-stop"),
    join: (opts) => ipcRenderer.invoke("rsdw:coop-join", opts || {}),
    leave: () => ipcRenderer.invoke("rsdw:coop-leave"),
    sendOp: (op, opId = "") => ipcRenderer.invoke("rsdw:coop-send-op", { op, opId }),
    sendPresence: (payload) => ipcRenderer.invoke("rsdw:coop-presence", payload || {}),
    sendSelection: (selectedUids) => ipcRenderer.invoke("rsdw:coop-selection", { selectedUids }),
    sendChat: (text) => ipcRenderer.invoke("rsdw:coop-chat", { text }),
    sendPing: (position, label = "") => ipcRenderer.invoke("rsdw:coop-ping", { position, label }),
    kickPeer: (peerId, reason) => ipcRenderer.invoke("rsdw:coop-kick", { peerId, reason }),
    setPeerRole: (peerId, role) => ipcRenderer.invoke("rsdw:coop-set-role", { peerId, role }),
    setColor: (color) => ipcRenderer.invoke("rsdw:coop-set-color", { color }),
    setRoomMods: (opts) => ipcRenderer.invoke("rsdw:coop-set-room-mods", opts || {}),
    broadcastKitZips: (opts) => ipcRenderer.invoke("rsdw:coop-broadcast-kit-zips", opts || {}),
    syncKitZip: (opts) => ipcRenderer.invoke("rsdw:coop-sync-kit-zip", opts || {}),
    scanLan: () => ipcRenderer.invoke("rsdw:coop-lan-scan"),
    stopScanLan: () => ipcRenderer.invoke("rsdw:coop-lan-stop"),
    getLanState: () => ipcRenderer.invoke("rsdw:coop-lan-state"),
    setLanDiscoverable: (enabled) => ipcRenderer.invoke("rsdw:coop-lan-discoverable", { enabled: Boolean(enabled) }),
    updateLanMeta: (meta) => ipcRenderer.invoke("rsdw:coop-lan-meta", meta || {}),
    sendLanInvite: (opts) => ipcRenderer.invoke("rsdw:coop-lan-invite", opts || {}),
    onEvent: (cb) => subscribe("rsdw:coop-event", cb),
    onLanRooms: (cb) => subscribe("rsdw:coop-lan-rooms", cb),
    onLanState: (cb) => subscribe("rsdw:coop-lan-state", cb),
    onLanInvite: (cb) => subscribe("rsdw:coop-lan-invite", cb),
    onKitSyncProgress: (cb) => subscribe("rsdw:coop-kit-sync-progress", cb),
  },
});
