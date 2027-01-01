import { editorTransformFromJson, serializeBuildingJson } from "./basebuilder-serialization.js";
import { validateBuildImport, buildImportSnapshot, relocateBuildState } from "./basebuilder-build-import.js";
import { createInstanceStore } from "./basebuilder-instances.js";
import { createSelectionOutline } from "./basebuilder-selection-outline.js";
import { exportSceneAs3dAsset } from "./basebuilder-export3d.js";
import { prepareStaticPoses, staticPoseGeometry, prepareEditablePoseRaycasts, disposeClonedSkeletons } from "./basebuilder-static-pose.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { ViewHelper } from "three/addons/helpers/ViewHelper.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import {
  UNIT_SCALE,
  componentTransformToThreeMatrix4,
  distanceSquared,
  matrixTranslation,
  normalizeTransform,
  normalizeDegrees,
  plugWorldMatrix,
  roundValue,
  threeVectorToUe,
  ueTransformToThreeMatrix4,
  updateObjectFromState,
  updateStateFromObject,
} from "./basebuilder-transforms.js";

(function () {
  "use strict";

  const WORLD_AVAILABLE = ["localhost", "127.0.0.1", "::1"].includes(location.hostname);
  const INITIAL_WORLD_REQUESTED = WORLD_AVAILABLE && new URLSearchParams(location.search).get("world") === "1";
  let WORLD_MODE = false;
  const PERFORMANCE_LEGACY = isLocalHost() && new URLSearchParams(location.search).get("performance") === "legacy";
  const INSTANCE_CELL_CM = (isLocalHost() ? Math.max(16, Math.min(64, Number(new URLSearchParams(location.search).get("instanceCell")) || 64)) : 64) * 100;
  let worldWorkspace = null;
  let worldAuthoredBounds = null;

  const CONFIG_URL = "./data.config.json";
  const INDEX_URL = "./basebuilder-index.json";
  const RESULT_LIMIT = 180;
  const SNAP_MAX_DISTANCE_CM = 200;
  const DRAG_START_DISTANCE_PX = 8;
  const DRAG_ROTATE_STEPS_DEGREES = [90, 45, 15, 5, 1];
  let continuousBuildEnabled = true;
  let builderSnapEnabled = true;
  let builderGridStepCm = 0; // 0 = Free, 30, 75, 150
  let builderRotateStepDeg = 90;
  let builderAltFreeMove = false;
  let assetSearchDebounceTimer = 0;
  const PREVIEW_Z_STEP = 10;
  const NUDGE_ARROW_MARGIN_PX = 42;
  const GIZMO_TRANSLATE_SNAP_CM = 10;
  const GIZMO_ROTATE_SNAP_DEGREES = 15;
  const GIZMO_SCALE_SNAP = 0.1;
  const UNDO_LIMIT = 50;
  const GLTF_PRELOAD_CONCURRENCY = 12;
  const PLACED_LIST_LIMIT = 500;
  const UNASSIGNED_COLLECTION_ID = "";
  const SPATIAL_CELL_SIZE_CM = 1000;
  const SPATIAL_PICK_RADIUS_CM = 2500;
  const SPATIAL_SURFACE_RADIUS_CM = 8000;
  const SPATIAL_SNAP_RADIUS_CM = SNAP_MAX_DISTANCE_CM + 250;
  const MOVE_PREVIEW_START_MIN_PX = 12;
  const MOVE_PREVIEW_START_MAX_PX = 30;
  const MARQUEE_FROM_HIT_NEAR_PX = 36;
  const MARQUEE_FROM_HIT_FAR_PX = 16;
  const MARQUEE_FROM_HIT_MIN_AXIS_PX = 8;
  const FAVORITES_STORAGE_KEY = "RSDWBaseBuilder.favoriteTargetIds.v1";
  const ASSET_VIEW_STORAGE_KEY = "RSDWBaseBuilder.assetViewMode.v1";
  const SCALE_OVERRIDE_STORAGE_KEY = "RSDWBaseBuilder.scaleRestrictionOverride.v1";
  const AUTOSAVE_STORAGE_KEY = "RSDWBaseBuilder.autosave.v1";
  const AUTOSAVE_DEBOUNCE_MS = 350;
  const CAMERA_FOV_DEGREES = 45;
  const CAMERA_DEFAULT_DISTANCE = 12;
  const ORTHOGRAPHIC_PADDING = 1.25;
  const GROUND_GRID_DEFAULT_SIZE = 120;
  const GROUND_GRID_MIN_SIZE = 120;
  const GROUND_GRID_MAX_USER_SIZE = 4000;
  const BUILD_SPACE_STEPS_M = [120, 240, 480, 960, 2000, 4000];
  let buildSpaceMinSizeM = GROUND_GRID_DEFAULT_SIZE;
  const GROUND_GRID_PADDING_RATIO = 0.5;
  const GROUND_GRID_MIN_PADDING = 40;
  const GROUND_GRID_TARGET_DIVISIONS = 120;
  const GROUND_GRID_MIN_DIVISIONS = 40;
  const GROUND_GRID_MAX_DIVISIONS = 240;
  const GROUND_GRID_Y = -0.001;
  const SELECTION_PROMOTION_LIMIT = 250;
  const SHOW_ICON_URL = "./shared/assets/ShowHide/Show.png";
  const HIDE_ICON_URL = "./shared/assets/ShowHide/Hide.png";
  const SOLID_VIEW_ENV_URL = "shared/assets/hdr/ninomaru_teien_1k.hdr";
  const SOLID_VIEW_ORIGINAL_MATERIAL_KEY = "rsdwSolidViewOriginalMaterial";
  const SOLID_VIEW_MATERIAL = new THREE.MeshStandardMaterial({
    name: "RSDW Solid View",
    color: 0xa2a4a4,
    roughness: 0.95,
    metalness: 0,
    side: THREE.DoubleSide,
    envMapIntensity: 0.35,
  });
  const SOLID_VIEW_GHOST_MATERIAL = SOLID_VIEW_MATERIAL.clone();
  SOLID_VIEW_GHOST_MATERIAL.name = "RSDW Solid View Ghost";
  SOLID_VIEW_GHOST_MATERIAL.transparent = true;
  SOLID_VIEW_GHOST_MATERIAL.opacity = 0.48;
  SOLID_VIEW_GHOST_MATERIAL.depthWrite = false;
  const VIEW_HELPER_SIZE = 128;
  const VIEW_HELPER_TOP = 86;
  const VIEW_HELPER_RIGHT = 14;
  const VIEW_HELPER_DRAG_THRESHOLD_PX = 4;
  const WORLD_UP = new THREE.Vector3(0, 1, 0);
  const ITEM_ACTOR_CLASS = "BlueprintGeneratedClass /Game/Gameplay/WorldItems/BP_RuntimeSpawnedWorldItem.BP_RuntimeSpawnedWorldItem_C";
  const VIEW_SNAP_SHORTCUTS = {
    Numpad1: {
      front: { label: "Front View", direction: new THREE.Vector3(0, 0, -1), up: WORLD_UP },
      back: { label: "Back View", direction: new THREE.Vector3(0, 0, 1), up: WORLD_UP },
    },
    Numpad3: {
      front: { label: "Right View", direction: new THREE.Vector3(1, 0, 0), up: WORLD_UP },
      back: { label: "Left View", direction: new THREE.Vector3(-1, 0, 0), up: WORLD_UP },
    },
    Numpad7: {
      front: { label: "Top View", direction: new THREE.Vector3(0, 1, 0), up: WORLD_UP },
      back: { label: "Bottom View", direction: new THREE.Vector3(0, -1, 0), up: WORLD_UP },
    },
  };
  const SMART_NUDGE_DIRECTIONS = [
    { id: "left", icon: "4", label: "Left", codes: ["Numpad4", "ArrowLeft"], right: -1, forward: 0, vertical: 0 },
    { id: "right", icon: "6", label: "Right", codes: ["Numpad6", "ArrowRight"], right: 1, forward: 0, vertical: 0 },
    { id: "backward", icon: "8", label: "Backward", codes: ["Numpad8"], right: 0, forward: -1, vertical: 0 },
    { id: "forward", icon: "2", label: "Forward", codes: ["Numpad2"], right: 0, forward: 1, vertical: 0 },
    { id: "up", icon: "5", label: "Up", codes: ["Numpad5", "ArrowUp"], right: 0, forward: 0, vertical: 1 },
    { id: "down", icon: "0", label: "Down", codes: ["Numpad0", "ArrowDown"], right: 0, forward: 0, vertical: -1 },
    { id: "left-backward", icon: "7", label: "Left backward", codes: ["Numpad7"], right: -1, forward: -1, vertical: 0 },
    { id: "right-backward", icon: "9", label: "Right backward", codes: ["Numpad9"], right: 1, forward: -1, vertical: 0 },
    { id: "left-forward", icon: "1", label: "Left forward", codes: ["Numpad1"], right: -1, forward: 1, vertical: 0 },
    { id: "right-forward", icon: "3", label: "Right forward", codes: ["Numpad3"], right: 1, forward: 1, vertical: 0 },
  ];
  const SMART_NUDGE_BY_CODE = new Map(
    SMART_NUDGE_DIRECTIONS.flatMap((direction) => direction.codes.map((code) => [code, direction]))
  );
  const SMART_NUDGE_BY_ID = new Map(SMART_NUDGE_DIRECTIONS.map((direction) => [direction.id, direction]));

  const els = {
    assetStatus: document.getElementById("asset-status"),
    assetSearch: document.getElementById("asset-search"),
    assetViewToggle: document.getElementById("asset-view-toggle"),
    assetCategoryPrimary: document.getElementById("asset-category-primary"),
    assetCategoryChildren: document.getElementById("asset-category-children"),
    assetList: document.getElementById("asset-list"),
    assetResultsFooter: document.getElementById("asset-results-footer"),
    loadMoreAssets: document.getElementById("load-more-assets"),
    favoriteStrip: document.getElementById("favorite-strip"),
    kindButtons: Array.from(document.querySelectorAll("[data-kind]")),
    stage: document.getElementById("builder-stage"),
    loading: document.getElementById("stage-loading"),
    orientationToggle: document.getElementById("orientation-toggle"),
    viewportNotice: document.getElementById("viewport-notice"),
    controlsHud: document.getElementById("controls-hud"),
    selectionHotkeys: document.getElementById("selection-hotkeys"),
    previewHotkeys: document.getElementById("preview-hotkeys"),
    previewPlaceLabel: document.getElementById("preview-place-label"),
    gizmoHotkeys: document.getElementById("gizmo-hotkeys"),
    importJson: document.getElementById("import-json"),
    importReference: document.getElementById("import-reference"),
    exportJson: document.getElementById("export-json"),
    clearBuild: document.getElementById("clear-build"),
    fileInput: document.getElementById("file-input"),
    referenceFileInput: document.getElementById("reference-file-input"),
    setAnchor: document.getElementById("set-anchor"),
    clearAnchor: document.getElementById("clear-anchor"),
    buildCount: document.getElementById("build-count"),
    anchorStatus: document.getElementById("anchor-status"),
    selectionTitle: document.getElementById("selection-title"),
    selectionMeta: document.getElementById("selection-meta"),
    placedList: document.getElementById("placed-list"),
    placedNewCollection: document.getElementById("placed-new-collection"),
    placedCollectionSelect: document.getElementById("placed-collection-select"),
    placedMoveSelected: document.getElementById("placed-move-selected"),
    placedRemoveFromCollection: document.getElementById("placed-remove-from-collection"),
    collectionDialog: document.getElementById("collection-dialog"),
    collectionDialogForm: document.getElementById("collection-dialog-form"),
    collectionDialogEyebrow: document.getElementById("collection-dialog-eyebrow"),
    collectionDialogTitle: document.getElementById("collection-dialog-title"),
    collectionDialogMessage: document.getElementById("collection-dialog-message"),
    collectionDialogField: document.getElementById("collection-dialog-field"),
    collectionDialogLabel: document.getElementById("collection-dialog-label"),
    collectionDialogInput: document.getElementById("collection-dialog-input"),
    collectionDialogChoiceField: document.getElementById("collection-dialog-choice-field"),
    collectionDialogChoice: document.getElementById("collection-dialog-choice"),
    collectionDialogCancel: document.getElementById("collection-dialog-cancel"),
    collectionDialogSecondary: document.getElementById("collection-dialog-secondary"),
    collectionDialogSubmit: document.getElementById("collection-dialog-submit"),
    transformInputs: Array.from(document.querySelectorAll("[data-transform]")),
  };

  let config = {
    modelRepoOwner: "RSDWArchive",
    modelRepoName: "RSDWModel",
    modelRepoBranch: "main",
    assetBaseUrl: "auto",
    archiveRepoOwner: "RSDWArchive",
    archiveRepoName: "RSDWArchive",
    archiveRepoBranch: "main",
    archiveAssetBaseUrl: "auto",
  };
  let index = null;
  let baseCatalogTargets = [];
  let baseCatalogSnaps = {};
  let baseCategoryTree = null;
  let modCatalogRevision = 0;
  let modOnlyFilter = false;
  let desktopModKits = [];
  let activeKind = "building_piece";
  let activeCategoryPath = "";
  let visibleAssetResultCount = RESULT_LIMIT;
  let assetViewMode = "list";
  let placedListVisibleLimit = PLACED_LIST_LIMIT;
  let selectedTargetId = "";
  let selectedPlacedIds = new Set();
  let selectedReferenceIds = new Set();
  let activePlacementId = "";
  let orientationMode = "world";
  let closedPlacedGroupIds = new Set();
  let uiCollections = [];
  let unassignedCollectionCollapsed = false;
  let nextUiCollectionId = 1;
  let activeCollectionDialog = null;
  let pendingImportMode = "replace";
  let favoriteTargetIds = new Set();
  let viewOffset = { x: 0, y: 0, z: 0 };
  let buildName = "Browser Base";
  let buildSchema = "rsdwtools.buildings.v1";
  let anchorPieceId = 0;
  let nextObjectId = 1;
  let nextPieceId = 1;
  let nextReferenceId = 1;
  let renderer = null;
  let defaultToneMapping = THREE.ACESFilmicToneMapping;
  let defaultToneMappingExposure = 1.05;
  let defaultEnvironmentTexture = null;
  let solidEnvironmentTexture = null;
  let solidEnvironmentPromise = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let transformControls = null;
  let viewHelper = null;
  let viewHelperHitZone = null;
  let viewHelperDrag = null;
  let viewHelperClock = new THREE.Clock();
  let rootGroup = null;
  let referenceGroup = null;
  let groundGrid = null;
  let groundPaperMesh = null;
  let groundPaperTextureKey = "";
  let groundGridSignature = "";
  let groundGridUpdateHandle = 0;
  const normalSceneLights = [];
  const solidSceneLights = [];
  let solidKeyLight = null;
  let solidFillLight = null;
  let loader = null;
  let dracoLoader = null;
  let raycaster = null;
  let pointer = null;
  let cameraProjectionMode = "perspective";
  let orthographicViewSize = CAMERA_DEFAULT_DISTANCE;
  let targetLookup = null;
  const CAMERA_NAV_MODE_KEY = "rsdw_camera_nav_mode_v1";
  let cameraNavMode = "orbit"; // "orbit" | "fly"
  const FLY_NAV_CODES = new Set([
    "KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "KeyC", "Space",
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "ShiftLeft", "ShiftRight", "AltLeft", "AltRight",
  ]);
  const flyNav = {
    keys: new Set(),
    looking: false,
    pointerId: null,
    lastX: 0,
    lastY: 0,
    yaw: 0,
    pitch: 0,
    speed: 12,
    velocity: new THREE.Vector3(),
    euler: new THREE.Euler(0, 0, 0, "YXZ"),
    forward: new THREE.Vector3(),
    right: new THREE.Vector3(),
    moveDir: new THREE.Vector3(),
    lookDir: new THREE.Vector3(),
    targetDist: 10,
  };

  let dragCandidate = null;
  let dragSession = null;
  let dragPendingEvent = null;
  let dragRafHandle = 0;
  let cachedStageRect = null;
  let transformUiRafHandle = 0;
  let transformUiDirtySingle = false;
  let selectionGesture = null;
  let selectionMarquee = null;
  let orientationNudgeOverlay = null;
  let orientationNudgeMode = null;
  const orientationNudgeArrows = new Map();
  let selectionPivot = null;
  let pendingTransformUndo = null;
  let pendingTransformChanged = false;
  const pendingSpatialUpdates = new Set();
  let activeGizmoMode = "";
  let gizmoSnapModifierActive = false;
  let duplicateNudgeModifierActive = false;
  let smartDuplicateNudgeActive = false;
  let scaleRestrictionOverride = false;
  let autosaveReady = false;
  let autosaveTimer = 0;
  let previewPreviousEnableZoom = null;
  let restoringSnapshot = false;
  let bulkMutationActive = false;
  let controlsHudCollapsed = false;
  let solidViewEnabled = false;
  let viewportNoticeTimer = 0;
  let screenBoundsRevision = 0;
  const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const gltfCache = new Map();
  const modSharedMaterialCache = new Map();
  const targetVisualTemplateCache = new Map();
  const targetVisualResolvedCache = new Map();
  const targetInstanceTemplateCache = new Map();
  let instanceStore = null;
  let instanceStatsPending = false;
  let promotedPlacementIds = new Set();
  let placements = new Map();
  const referenceModels = new Map();
  const selectionBoxes = new Map();
  let largeSelectionOutline = null;
  let sourceHighlightMode = "none"; // "none" | "vanilla" | "modded" | "kit:<kit_id>"
  let sourceHighlightOutline = null;
  let sourceHighlightFillMesh = null;
  let sourceHighlightFillCap = 0;
  const SOURCE_HIGHLIGHT_KIT_COLORS = [0x4de3a6, 0xc38bff, 0xff7b9c, 0x5cd6ff, 0xf7d060, 0x9ef056];

  function colorForSourceHighlight(mode) {
    if (mode === "vanilla") return 0x5ec8ff;
    if (mode === "modded") return 0xff9f43;
    if (String(mode || "").startsWith("kit:")) {
      const id = String(mode).slice(4);
      let h = 0;
      for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
      return SOURCE_HIGHLIGHT_KIT_COLORS[h % SOURCE_HIGHLIGHT_KIT_COLORS.length];
    }
    return 0xf3cf89;
  }

  function matchesSourceHighlight(placement, mode = sourceHighlightMode) {
    if (!placement || placement.hidden || !mode || mode === "none") return false;
    const isMod = Boolean(placement.target?.is_modded);
    if (mode === "vanilla") return !isMod;
    if (mode === "modded") return isMod;
    if (mode.startsWith("kit:")) {
      const wantKit = mode.slice(4).toLowerCase();
      return isMod && String(placement.target?.mod_kit_id || "").toLowerCase() === wantKit;
    }
    return false;
  }

  function updateSourceHighlightOverlay() {
    if (!scene) return;
    if (!sourceHighlightMode || sourceHighlightMode === "none") {
      if (sourceHighlightOutline) sourceHighlightOutline.object.visible = false;
      if (sourceHighlightFillMesh) sourceHighlightFillMesh.visible = false;
      return;
    }
    const colorHex = colorForSourceHighlight(sourceHighlightMode);
    if (!sourceHighlightOutline) {
      sourceHighlightOutline = createSelectionOutline(scene);
      sourceHighlightOutline.object.name = "Source Highlight Outline";
      sourceHighlightOutline.object.renderOrder = 998;
    }
    sourceHighlightOutline.object.material.color.setHex(colorHex);
    sourceHighlightOutline.object.material.opacity = 0.94;

    const matching = [];
    for (const p of placements.values()) {
      if (matchesSourceHighlight(p, sourceHighlightMode)) matching.push(p);
    }
    sourceHighlightOutline.update(
      matching,
      (p) => getLocalBoundsForPlacement(p) || getWorldBounds(p),
      (p) => !p.hidden,
      (p) => (getLocalBoundsForPlacement(p) ? getPlacementHighlightWorldMatrix(p) : null)
    );

    if (!matching.length) {
      if (sourceHighlightFillMesh) sourceHighlightFillMesh.visible = false;
      return;
    }
    if (!sourceHighlightFillMesh || sourceHighlightFillCap < matching.length) {
      if (sourceHighlightFillMesh) {
        sourceHighlightFillMesh.removeFromParent();
        sourceHighlightFillMesh.geometry.dispose();
        sourceHighlightFillMesh.material.dispose();
      }
      sourceHighlightFillCap = Math.max(matching.length, sourceHighlightFillCap * 2, 32);
      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const boxMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        depthTest: true,
      });
      sourceHighlightFillMesh = new THREE.InstancedMesh(boxGeo, boxMat, sourceHighlightFillCap);
      sourceHighlightFillMesh.name = "Source Highlight Volumes";
      sourceHighlightFillMesh.frustumCulled = false;
      sourceHighlightFillMesh.renderOrder = 997;
      scene.add(sourceHighlightFillMesh);
    }
    sourceHighlightFillMesh.material.color.setHex(colorHex);
    const localMat = new THREE.Matrix4();
    const worldMat = new THREE.Matrix4();
    const identQuat = new THREE.Quaternion();
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    let count = 0;
    for (const p of matching) {
      const lbox = getLocalBoundsForPlacement(p);
      if (lbox && !lbox.isEmpty()) {
        lbox.getCenter(center);
        lbox.getSize(size);
        size.set(Math.max(size.x, 0.08) + 0.03, Math.max(size.y, 0.08) + 0.03, Math.max(size.z, 0.08) + 0.03);
        localMat.compose(center, identQuat, size);
        worldMat.multiplyMatrices(getPlacementHighlightWorldMatrix(p), localMat);
        sourceHighlightFillMesh.setMatrixAt(count++, worldMat);
        continue;
      }
      const box = getWorldBounds(p);
      if (box.isEmpty()) continue;
      box.getCenter(center);
      box.getSize(size);
      size.set(Math.max(size.x, 0.08) + 0.03, Math.max(size.y, 0.08) + 0.03, Math.max(size.z, 0.08) + 0.03);
      localMat.compose(center, identQuat, size);
      sourceHighlightFillMesh.setMatrixAt(count++, localMat);
    }
    sourceHighlightFillMesh.count = count;
    sourceHighlightFillMesh.instanceMatrix.needsUpdate = true;
    sourceHighlightFillMesh.visible = count > 0;
  }
  const referenceSelectionBoxes = new Map();
  const undoStack = [];
  const redoStack = [];
  let spatialIndex = {
    cells: new Map(),
    placementCells: new Map(),
  };

  function isLocalHost() {
    return ["localhost", "127.0.0.1", "::1", ""].includes(window.location.hostname);
  }

  function trimSlash(value) {
    return String(value || "").replace(/\/+$/, "");
  }

  function encodePath(path) {
    return String(path || "").split("/").map(encodeURIComponent).join("/");
  }

  function rawModelBase() {
    return `https://raw.githubusercontent.com/${config.modelRepoOwner}/${config.modelRepoName}/${config.modelRepoBranch}`;
  }

  function rawArchiveBase() {
    return `https://raw.githubusercontent.com/${config.archiveRepoOwner}/${config.archiveRepoName}/${config.archiveRepoBranch}`;
  }

  function isDesktopOfflineHost() {
    return Boolean(window.rsdwDesktop?.isDesktop);
  }

  function webAssetBase() {
    const version = index?.version || "0.11.2.2";
    if (isDesktopOfflineHost()) {
      return `${window.location.origin}/offline-cache/models/${encodePath(version)}/WebAssets`;
    }
    if (config.assetBaseUrl && config.assetBaseUrl !== "auto") {
      return trimSlash(config.assetBaseUrl);
    }
    if (isLocalHost()) {
      const path = window.location.pathname.replace(/\\/g, "/");
      const marker = "/RSDWBaseBuilder/";
      const markerAt = path.indexOf(marker);
      if (markerAt >= 0) {
        const prefix = path.slice(0, markerAt);
        return `${window.location.origin}${prefix}/RSDWModel/${encodePath(version)}/WebAssets`;
      }
    }
    return `${rawModelBase()}/${encodePath(version)}/WebAssets`;
  }

  function assetUrl(relPath) {
    if (typeof relPath === "string" && (relPath.startsWith("/mods/") || relPath.startsWith("/mods-zip/") || relPath.startsWith("http://") || relPath.startsWith("https://"))) {
      return relPath;
    }
    return `${webAssetBase()}/${encodePath(relPath)}`;
  }

  function archiveAssetBase() {
    const version = index?.version || "0.11.2.2";
    if (isDesktopOfflineHost()) {
      return `${window.location.origin}/offline-cache/archive/${encodePath(version)}`;
    }
    if (config.archiveAssetBaseUrl && config.archiveAssetBaseUrl !== "auto") {
      return trimSlash(config.archiveAssetBaseUrl);
    }
    if (isLocalHost()) {
      const path = window.location.pathname.replace(/\\/g, "/");
      const marker = "/RSDWBaseBuilder/";
      const markerAt = path.indexOf(marker);
      if (markerAt >= 0) {
        const prefix = path.slice(0, markerAt);
        return `${window.location.origin}${prefix}/RSDWArchive/${encodePath(version)}`;
      }
    }
    return `${rawArchiveBase()}/${encodePath(version)}`;
  }

  function iconUrl(relPath) {
    return `${archiveAssetBase()}/${encodePath(relPath)}`;
  }

  function siteAssetUrl(relPath) {
    return `./${encodePath(relPath)}`;
  }

  function keyIcon(name) {
    return siteAssetUrl(`shared/assets/Keyboard/T_Keys-Standard-${name}.png`);
  }

  function specialKeyIcon(name) {
    return siteAssetUrl(`shared/assets/Keyboard/T_Keys-Special-${name}.png`);
  }

  function mouseIcon(name) {
    return siteAssetUrl(`shared/assets/Mouse/T_Mouse-Buttons-${name}.png`);
  }

  function hudIcon(src, label) {
    return { src, label };
  }

  function renderControlsHud() {
    if (!els.controlsHud) return;
    syncSelectionHotkeys();
    els.controlsHud.classList.toggle("is-collapsed", controlsHudCollapsed);
    els.controlsHud.setAttribute("aria-expanded", String(!controlsHudCollapsed));
    els.controlsHud.title = controlsHudCollapsed ? "Show camera controls" : "Hide camera controls";
    if (controlsHudCollapsed) {
      els.controlsHud.replaceChildren(createHudCollapsedRow());
      els.controlsHud.hidden = false;
      return;
    }
    const rows = defaultHudRows();
    els.controlsHud.replaceChildren(...rows.map(createHudRow));
    els.controlsHud.hidden = !rows.length;
  }

  function toggleControlsHud() {
    controlsHudCollapsed = !controlsHudCollapsed;
    renderControlsHud();
  }

  function syncTopLeftHudStack() {
    if (!els.stage) return;
    const isWorldOrZone =
      document.documentElement.classList.contains("is-world-view") ||
      document.documentElement.classList.contains("is-zone3d-active");
    let y = 10;
    if (gizmoHudEl && !gizmoHudEl.hidden && gizmoHudEl.offsetHeight > 0) {
      y += gizmoHudEl.offsetHeight + 6;
    }
    els.stage.style.setProperty("--hud-fly-top", `${y}px`);
    const flyEl = document.getElementById("desktop-fly-hud");
    if (!isWorldOrZone && flyEl && !flyEl.hidden && flyEl.offsetHeight > 0) {
      y += flyEl.offsetHeight + 6;
    }
    els.stage.style.setProperty("--hud-hotkey-top", `${y}px`);
    els.stage.style.setProperty("--hud-notice-top", `${Math.max(y, 52)}px`);
  }

  function syncSelectionHotkeys() {
    const previewActive = Boolean(dragSession);
    const selectionHidden = !selectedPlacedIds.size || previewActive;
    const gizmoHidden = (!selectedPlacedIds.size && !selectedReferenceIds.size) || previewActive;
    if (els.selectionHotkeys) els.selectionHotkeys.hidden = selectionHidden;
    if (els.gizmoHotkeys) els.gizmoHotkeys.hidden = gizmoHidden;
    if (els.previewHotkeys) els.previewHotkeys.hidden = !previewActive;
    if (els.previewPlaceLabel && previewActive) {
      els.previewPlaceLabel.textContent = dragSession?.buildImport ? "Place Build" : dragSession?.moveExisting ? "Release Move" : "Place Preview";
    }
    requestAnimationFrame(syncTopLeftHudStack);
  }

  function defaultHudRows() {
    return [
      { icons: [hudIcon(keyIcon("0"), "0")], label: "Frame View" },
      { icons: [hudIcon(keyIcon("1"), "Numpad 1")], label: "Front view" },
      { icons: [hudIcon(specialKeyIcon("Ctrl"), "Ctrl"), hudIcon(keyIcon("1"), "Numpad 1")], label: "Back view" },
      { icons: [hudIcon(keyIcon("3"), "Numpad 3")], label: "Right view" },
      { icons: [hudIcon(specialKeyIcon("Ctrl"), "Ctrl"), hudIcon(keyIcon("3"), "Numpad 3")], label: "Left view" },
      { icons: [hudIcon(keyIcon("7"), "Numpad 7")], label: "Top view" },
      { icons: [hudIcon(specialKeyIcon("Ctrl"), "Ctrl"), hudIcon(keyIcon("7"), "Numpad 7")], label: "Bottom view" },
      { icons: [hudIcon(keyIcon("5"), "Numpad 5")], label: "Ortho / perspective" },
      { icons: [hudIcon(keyIcon("9"), "Numpad 9")], label: "Opposite view" },
    ];
  }

  function createHudRow(row) {
    const item = document.createElement("div");
    item.className = "hud-row";
    const icons = document.createElement("span");
    icons.className = "hud-icons";
    row.icons.forEach((icon, index) => {
      if (index > 0) {
        const plus = document.createElement("span");
        plus.className = "hud-plus";
        plus.textContent = "+";
        icons.appendChild(plus);
      }
      const image = document.createElement("img");
      image.className = "hud-icon";
      image.src = icon.src;
      image.alt = icon.label;
      image.draggable = false;
      icons.appendChild(image);
    });
    const label = document.createElement("span");
    label.className = "hud-label";
    label.textContent = row.label;
    item.append(icons, label);
    return item;
  }

  function createHudCollapsedRow() {
    const item = document.createElement("div");
    item.className = "hud-collapsed-row";
    item.textContent = "Camera Controls";
    return item;
  }

  function createOrientationNudgeOverlay() {
    if (orientationNudgeOverlay) return;
    orientationNudgeOverlay = document.createElement("div");
    orientationNudgeOverlay.className = "nudge-overlay";
    orientationNudgeOverlay.hidden = true;
    orientationNudgeMode = document.createElement("div");
    orientationNudgeMode.className = "nudge-mode";
    orientationNudgeOverlay.appendChild(orientationNudgeMode);
    for (const direction of SMART_NUDGE_DIRECTIONS) {
      const image = document.createElement("img");
      image.className = "nudge-arrow";
      image.src = keyIcon(direction.icon);
      image.alt = direction.label;
      image.title = direction.label;
      image.draggable = false;
      orientationNudgeArrows.set(direction.id, image);
      orientationNudgeOverlay.appendChild(image);
    }
    els.stage.appendChild(orientationNudgeOverlay);
  }

  function showViewportNotice(message, { actionLabel = "", onAction = null, duration = 2000 } = {}) {
    if (!els.viewportNotice) return;
    els.viewportNotice.replaceChildren();
    const text = document.createElement("span");
    text.textContent = message;
    els.viewportNotice.appendChild(text);
    if (actionLabel && typeof onAction === "function") {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "viewport-notice-action";
      action.textContent = actionLabel;
      action.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onAction();
      });
      els.viewportNotice.appendChild(action);
    }
    els.viewportNotice.classList.toggle("has-action", Boolean(actionLabel && typeof onAction === "function"));
    els.viewportNotice.hidden = false;
    els.viewportNotice.classList.remove("is-visible");
    void els.viewportNotice.offsetWidth;
    els.viewportNotice.classList.add("is-visible");
    if (viewportNoticeTimer) window.clearTimeout(viewportNoticeTimer);
    viewportNoticeTimer = window.setTimeout(() => {
      els.viewportNotice.classList.remove("is-visible");
      viewportNoticeTimer = window.setTimeout(() => {
        els.viewportNotice.hidden = true;
      }, 180);
    }, duration);
  }

  function syncOrientationUi() {
    if (!els.orientationToggle) return;
    const isLocal = orientationMode === "local";
    const label = els.orientationToggle.querySelector("span");
    if (label) {
      label.textContent = isLocal ? "Local Orientation" : "World Orientation";
    } else {
      els.orientationToggle.textContent = isLocal ? "Local Orientation" : "World Orientation";
    }
    els.orientationToggle.setAttribute("aria-pressed", String(isLocal));
    els.orientationToggle.title = isLocal
      ? "Using active object's local orientation"
      : "Using world orientation";
  }

  function setOrientationMode(mode, { notify = true } = {}) {
    orientationMode = mode === "world" ? "world" : "local";
    syncOrientationUi();
    updateSelectionPivot();
    syncTransformControlMode();
    updateOrientationNudgeOverlay();
    if (notify) {
      showViewportNotice(orientationMode === "local" ? "Local Orientation" : "World Orientation");
    }
  }

  function toggleOrientationMode() {
    setOrientationMode(orientationMode === "local" ? "world" : "local");
  }

  async function loadJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    return response.json();
  }

  function kindLabel(kind) {
    if (kind === "building_piece") return "Piece";
    if (kind === "item") return "Item";
    if (kind === "bp") return "BP";
    return "Asset";
  }

  function kindPluralLabel(kind) {
    if (kind === "building_piece") return "Pieces";
    if (kind === "item") return "Items";
    if (kind === "bp") return "BP";
    return "Assets";
  }

  function catalogPathParts(value) {
    return String(value || "").split("/").map((part) => part.trim()).filter(Boolean);
  }

  function categoryPathParts(value) {
    return catalogPathParts(value);
  }

  function categoryTreeForKind(kind = activeKind) {
    if (!modOnlyFilter && !desktopModKits.some((k) => k.enabled && k.piece_count > 0)) {
      const tree = index?.category_tree?.[kind];
      if (tree && Array.isArray(tree.nodes)) return tree;
    }
    return buildFallbackCategoryTree(kind);
  }

  function buildFallbackCategoryTree(kind) {
    const kindTargets = (index?.targets || []).filter(
      (target) => target.asset_kind === kind && (!modOnlyFilter || Boolean(target.is_modded))
    );
    const firstSegments = new Set();
    for (const target of kindTargets) {
      const first = catalogPathParts(target.catalog_path)[0];
      if (first) firstSegments.add(first);
    }
    const rootLabel = firstSegments.size === 1 ? Array.from(firstSegments)[0] : "";
    const root = new Map();
    for (const target of kindTargets) {
      let map = root;
      const parts = targetCategorySegments(target, rootLabel);
      const pathParts = [];
      for (const part of parts) {
        pathParts.push(part);
        if (!map.has(part)) {
          map.set(part, { label: part, path: pathParts.join("/"), count: 0, children: new Map() });
        }
        const node = map.get(part);
        node.count += 1;
        map = node.children;
      }
    }
    const toRows = (map) => {
      const nodes = Array.from(map.values());
      const isTierRow = nodes.length > 0 && nodes.every((node) => /^tier\s+\d+\b/i.test(node.label));
      nodes.sort((a, b) => {
        if (isTierRow) return a.label.localeCompare(b.label, undefined, { numeric: true });
        return b.count - a.count || a.label.localeCompare(b.label, undefined, { numeric: true });
      });
      return nodes.map((node) => ({
        label: node.label,
        path: node.path,
        count: node.count,
        children: toRows(node.children),
      }));
    };
    return { root_label: rootLabel, nodes: toRows(root) };
  }

  function targetCategorySegments(target, rootOverride = null) {
    const parts = String(target.catalog_path || "").split("/").map((part) => part.trim()).filter(Boolean);
    const rootLabel = rootOverride === null ? (categoryTreeForKind(target.asset_kind).root_label || "") : rootOverride;
    if (rootLabel && parts[0] === rootLabel) parts.shift();
    return parts.length ? parts : ["Unsorted"];
  }

  function targetTopCategoryName(target) {
    return targetCategorySegments(target)[0] || "Unsorted";
  }

  function findCategoryNode(nodes, path) {
    const parts = categoryPathParts(path);
    let currentNodes = nodes || [];
    let node = null;
    for (const part of parts) {
      node = currentNodes.find((candidate) => candidate.label === part);
      if (!node) return null;
      currentNodes = node.children || [];
    }
    return node;
  }

  function normalizeActiveCategory() {
    const nodes = categoryTreeForKind().nodes || [];
    if (!nodes.length) {
      activeCategoryPath = "";
      return;
    }
    if (activeCategoryPath && !findCategoryNode(nodes, activeCategoryPath)) activeCategoryPath = "";
  }

  function targetMatchesActiveCategory(target) {
    if (!activeCategoryPath) return true;
    const activeParts = categoryPathParts(activeCategoryPath);
    const targetParts = targetCategorySegments(target);
    return activeParts.every((part, index) => targetParts[index] === part);
  }

  function activeCategoryLabel() {
    return categoryPathParts(activeCategoryPath).join(" / ");
  }

  function canScaleTarget(target) {
    if (!target) return false;
    if (scaleRestrictionOverride) return true;
    if (target.asset_kind !== "building_piece") return true;
    return targetTopCategoryName(target) === "Crafting Stations";
  }

  function canScalePlacement(placement) {
    return canScaleTarget(placement?.target);
  }

  function loadScaleOverride() {
    if (isDesktopOfflineHost()) {
      scaleRestrictionOverride = true;
      return;
    }
    try {
      scaleRestrictionOverride = window.sessionStorage.getItem(SCALE_OVERRIDE_STORAGE_KEY) === "1";
    } catch {
      scaleRestrictionOverride = false;
    }
  }

  function enableScaleOverride() {
    scaleRestrictionOverride = true;
    try {
      window.sessionStorage.setItem(SCALE_OVERRIDE_STORAGE_KEY, "1");
    } catch {
      // Session-only override still works for the current page lifetime.
    }
    renderInspector();
    activateGizmo("scale");
    showViewportNotice("Scale override enabled");
  }

  function renderScaleOverrideMessage() {
    showViewportNotice("Only Crafting Station pieces, items, and BP actors can be scaled.", {
      actionLabel: "Click here to override.",
      duration: 5000,
      onAction: enableScaleOverride,
    });
  }

  function shortenClass(className) {
    const text = String(className || "");
    if (!text) return "";
    return text.split("/").pop().split(".").pop();
  }

  function pieceDataStem(pieceDataName) {
    const text = String(pieceDataName || "").replace(/^BuildingPieceData\s+/, "");
    return text ? text.split("/").pop().split(".")[0] : "";
  }

  function pieceDataAliasKeys(rawName) {
    const stem = pieceDataStem(rawName);
    if (!stem) return [];
    const low = stem.toLowerCase();
    const keys = new Set([low]);
    if (low.startsWith("buildpiece_da_")) {
      keys.add(low.slice("buildpiece_".length));       // da_...
      keys.add(low.slice("buildpiece_da_".length));    // ...
    } else if (low.startsWith("buildpiece_")) {
      keys.add(low.slice("buildpiece_".length));       // ...
      keys.add("da_" + low.slice("buildpiece_".length));
    } else if (low.startsWith("da_")) {
      keys.add("buildpiece_" + low);                   // buildpiece_da_...
      keys.add(low.slice("da_".length));               // ...
    } else {
      keys.add("da_" + low);
      keys.add("buildpiece_" + low);
      keys.add("buildpiece_da_" + low);
    }
    return Array.from(keys);
  }

  function targetSearchScore(target, query) {
    if (!query) return 1;
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    const haystack = target.search_text || "";
    for (const token of tokens) {
      if (!haystack.includes(token)) return 0;
    }
    let score = 10;
    const name = target.display_name.toLowerCase();
    const stem = target.asset_stem.toLowerCase();
    if (name.startsWith(query)) score += 100;
    if (stem.startsWith(query)) score += 80;
    return score;
  }

  function buildLookups() {
    const byId = new Map();
    const byPieceClass = new Map();
    const byPieceClassExact = new Map();
    const byPieceDataName = new Map();
    const byPieceDataNameExact = new Map();
    const byPieceDataAlias = new Map();
    const byItemName = new Map();
    const byItemPathExact = new Map();
    const byBpClass = new Map();
    const byBpClassExact = new Map();
    for (const target of index.targets) {
      byId.set(target.target_id, target);
      if (target.asset_kind === "building_piece") {
        if (target.export.bp_class) byPieceClass.set(target.export.bp_class, target);
        if (target.export.class_name) {
          byPieceClassExact.set(target.export.class_name, target);
          byPieceClass.set(shortenClass(target.export.class_name), target);
        }
        if (target.export.piece_data_name) {
          byPieceDataNameExact.set(target.export.piece_data_name, target);
          byPieceDataName.set(pieceDataStem(target.export.piece_data_name), target);
          for (const ak of pieceDataAliasKeys(target.export.piece_data_name)) {
            if (!byPieceDataAlias.has(ak)) byPieceDataAlias.set(ak, target);
          }
        }
        if (target.asset_stem) {
          for (const ak of pieceDataAliasKeys(target.asset_stem)) {
            if (!byPieceDataAlias.has(ak)) byPieceDataAlias.set(ak, target);
          }
        }
      } else if (target.asset_kind === "item") {
        byItemName.set(target.export.item_asset_name || target.asset_stem, target);
        if (target.export.item_asset_path) byItemPathExact.set(target.export.item_asset_path, target);
      } else if (target.asset_kind === "bp") {
        if (target.export.bp_class) byBpClass.set(target.export.bp_class, target);
        if (target.export.actor_class) {
          byBpClassExact.set(target.export.actor_class, target);
          byBpClass.set(shortenClass(target.export.actor_class), target);
        }
        if (target.export.class_path) {
          byBpClassExact.set(target.export.class_path, target);
          byBpClass.set(shortenClass(target.export.class_path), target);
        }
      }
    }
    targetLookup = {
      byId,
      byPieceClass,
      byPieceClassExact,
      byPieceDataName,
      byPieceDataNameExact,
      byPieceDataAlias,
      byItemName,
      byItemPathExact,
      byBpClass,
      byBpClassExact,
    };
  }

  function stageAspect() {
    const width = Math.max(1, els.stage?.clientWidth || 1);
    const height = Math.max(1, els.stage?.clientHeight || 1);
    return width / height;
  }

  function createViewportCamera(mode = cameraProjectionMode) {
    const aspect = stageAspect();
    if (mode === "orthographic") {
      const halfHeight = orthographicViewSize / 2;
      const cameraObject = new THREE.OrthographicCamera(
        -halfHeight * aspect,
        halfHeight * aspect,
        halfHeight,
        -halfHeight,
        0.01,
        8000,
      );
      cameraObject.zoom = 1;
      return cameraObject;
    }
    return new THREE.PerspectiveCamera(CAMERA_FOV_DEGREES, aspect, 0.01, 8000);
  }

  function updateCameraProjection() {
    if (!camera) return;
    const aspect = stageAspect();
    if (camera.isOrthographicCamera) {
      const halfHeight = orthographicViewSize / 2;
      camera.left = -halfHeight * aspect;
      camera.right = halfHeight * aspect;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
    } else if (camera.isPerspectiveCamera) {
      camera.aspect = aspect;
    }
    camera.updateProjectionMatrix();
  }

  function niceGridStep(minStep) {
    const value = Math.max(Number(minStep) || 1, 0.01);
    const exponent = Math.floor(Math.log10(value));
    const base = 10 ** exponent;
    for (const multiplier of [1, 2, 5, 10]) {
      const step = multiplier * base;
      if (step >= value) return step;
    }
    return 10 * base;
  }

  function evenDivisionCount(value) {
    let divisions = Math.max(GROUND_GRID_MIN_DIVISIONS, Math.ceil(value));
    if (divisions % 2 !== 0) divisions += 1;
    return Math.min(GROUND_GRID_MAX_DIVISIONS, divisions);
  }

  function buildPlacementsWorldBox(rows = placements.values()) {
    const box = new THREE.Box3();
    for (const placement of rows) {
      if (placement.hidden) continue;
      box.union(getWorldBounds(placement));
    }
    return box;
  }

  function groundGridMetricsForBox(box) {
    const minSize = Math.max(GROUND_GRID_MIN_SIZE, Number(buildSpaceMinSizeM) || GROUND_GRID_DEFAULT_SIZE);
    if (!box || box.isEmpty()) {
      const step = niceGridStep(minSize / GROUND_GRID_TARGET_DIVISIONS);
      const divisions = evenDivisionCount(minSize / step);
      return {
        size: divisions * step,
        divisions,
        centerX: 0,
        centerZ: 0,
      };
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxCoord = Math.max(
      Math.abs(box.min.x),
      Math.abs(box.max.x),
      Math.abs(box.min.z),
      Math.abs(box.max.z),
    );
    const footprint = Math.max(size.x, size.z, maxCoord * 2, minSize);
    const paddedSize = Math.max(
      minSize,
      footprint * (1 + GROUND_GRID_PADDING_RATIO) + GROUND_GRID_MIN_PADDING,
    );
    const step = niceGridStep(paddedSize / GROUND_GRID_TARGET_DIVISIONS);
    const divisions = evenDivisionCount(paddedSize / step);
    const gridSize = divisions * step;
    return {
      size: gridSize,
      divisions,
      centerX: Math.round(center.x / step) * step,
      centerZ: Math.round(center.z / step) * step,
    };
  }

  function syncBuildSpaceControls(activeSizeM = buildSpaceMinSizeM) {
    const sel = document.getElementById("build-space-select");
    if (!sel) return;
    const targetVal = Math.max(GROUND_GRID_MIN_SIZE, Math.round(Number(activeSizeM) || GROUND_GRID_DEFAULT_SIZE));
    const match = Array.from(sel.options).find((o) => Number(o.value) === targetVal);
    if (match) {
      sel.value = match.value;
    } else {
      let custom = sel.querySelector('option[data-custom-space="1"]');
      if (!custom) {
        custom = document.createElement("option");
        custom.dataset.customSpace = "1";
        sel.appendChild(custom);
      }
      custom.value = String(targetVal);
      custom.textContent = `${targetVal}m`;
      sel.value = String(targetVal);
    }
  }

  function setBuildSpaceSize(meters, { notify = true } = {}) {
    const clamped = clamp(Math.round(Number(meters) || GROUND_GRID_DEFAULT_SIZE), GROUND_GRID_MIN_SIZE, GROUND_GRID_MAX_USER_SIZE);
    buildSpaceMinSizeM = clamped;
    syncBuildSpaceControls(clamped);
    updateGroundGrid();
    markRenderActive(900);
    if (notify) showViewportNotice(`Build Space: ${clamped}m × ${clamped}m`);
    return clamped;
  }

  function expandBuildSpace() {
    const currentGridM = Number(els.stage?.dataset?.gridSize || buildSpaceMinSizeM || GROUND_GRID_DEFAULT_SIZE);
    const base = Math.max(buildSpaceMinSizeM, currentGridM);
    const nextStep = BUILD_SPACE_STEPS_M.find((s) => s > base + 1) || Math.min(GROUND_GRID_MAX_USER_SIZE, Math.round(base * 2));
    return setBuildSpaceSize(nextStep, { notify: true });
  }

  function stepFreePlaneZ(deltaCm) {
    const input = document.getElementById("free-plane-z");
    const cur = Number(input?.value || 0) || 0;
    const next = Math.round(cur + deltaCm);
    if (input) {
      input.value = String(next);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      dragPlane.constant = -(next - viewOffset.z) / 100;
      if (groundGrid) groundGrid.position.y = (next - viewOffset.z) / 100 + GROUND_GRID_Y;
      if (groundPaperMesh) groundPaperMesh.position.y = (next - viewOffset.z) / 100 + GROUND_GRID_Y - 0.004;
    }
    markRenderActive(700);
    showViewportNotice(`Build Plane Z: ${next} cm`);
    return next;
  }

  function buildConstructionPaperTexture({ baseHex, minorHex, majorHex, grainDelta }) {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    // Subtle matte construction-paper fiber grain (deterministic, lightweight)
    const img = ctx.getImageData(0, 0, size, size);
    const data = img.data;
    let seed = 1337;
    for (let i = 0; i < data.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = ((seed >>> 24) / 255 - 0.5) * grainDelta;
      data[i] = Math.max(0, Math.min(255, data[i] + n));
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
    }
    ctx.putImageData(img, 0, 0);

    // Subtle drafted ground rule lines (4 minor subdivisions per major square)
    ctx.strokeStyle = minorHex;
    ctx.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      const pos = Math.round((size / 4) * k) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pos, 0); ctx.lineTo(pos, size);
      ctx.moveTo(0, pos); ctx.lineTo(size, pos);
      ctx.stroke();
    }
    ctx.strokeStyle = majorHex;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    tex.needsUpdate = true;
    return tex;
  }

  function buildRadialPaperAlphaTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.18, size / 2, size / 2, size * 0.5);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.72, "rgba(255,255,255,0.92)");
    grad.addColorStop(0.92, "rgba(255,255,255,0.35)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  let groundPaperAlphaTex = null;
  function getConstructionPaperPalette(resolvedSub, isArchitect) {
    if (isArchitect) {
      if (resolvedSub === "dark") {
        return {
          key: "arch-dark",
          bgHex: null, // True Prussian Blueprint paper viewport shows right through transparent WebGL sky!
          baseHex: "#0f294a",
          minorHex: "rgba(116, 198, 255, 0.16)",
          majorHex: "rgba(148, 216, 255, 0.36)",
          gridCenterHex: 0x8cd0ff,
          gridLineHex: 0x4e96cf,
          gridOpacity: 0.44,
          grainDelta: 10,
        };
      }
      if (resolvedSub === "glass") {
        return {
          key: "arch-glass",
          bgHex: null, // Warm frosted drafting vellum paper viewport with translucent tracing-paper panels!
          baseHex: "#efe6d2",
          minorHex: "rgba(42, 86, 134, 0.16)",
          majorHex: "rgba(29, 72, 120, 0.34)",
          gridCenterHex: 0x2b5f96,
          gridLineHex: 0x5c85b0,
          gridOpacity: 0.40,
          grainDelta: 11,
        };
      }
      return {
        key: "arch-light",
        bgHex: null, // True cream drafting construction paper fills the entire viewport!
        baseHex: "#f4ecd8",
        minorHex: "rgba(47, 93, 140, 0.16)",
        majorHex: "rgba(32, 74, 120, 0.34)",
        gridCenterHex: 0x2f6096,
        gridLineHex: 0x618cb8,
        gridOpacity: 0.42,
        grainDelta: 11,
      };
    }
    if (resolvedSub === "light") {
      return {
        key: "std-light",
        bgHex: 0xe9edf4,
        baseHex: "#f1f4f9",
        minorHex: "rgba(86, 98, 118, 0.12)",
        majorHex: "rgba(64, 78, 98, 0.24)",
        gridCenterHex: 0x6b7c96,
        gridLineHex: 0x9aa6b8,
        gridOpacity: 0.32,
        grainDelta: 6,
      };
    }
    if (resolvedSub === "glass") {
      return {
        key: "std-glass",
        bgHex: null, // Transparent sky over luminous studio glass backdrop
        baseHex: "#151d2e",
        minorHex: "rgba(164, 206, 255, 0.09)",
        majorHex: "rgba(218, 194, 140, 0.22)",
        gridCenterHex: 0x9fc5ff,
        gridLineHex: 0x4b6285,
        gridOpacity: 0.34,
        grainDelta: 5,
      };
    }
    return {
      key: "std-dark",
      bgHex: 0x101319,
      baseHex: "#171b24",
      minorHex: "rgba(182, 194, 214, 0.07)",
      majorHex: "rgba(212, 184, 128, 0.18)",
      gridCenterHex: 0x8d7d5e,
      gridLineHex: 0x454f62,
      gridOpacity: 0.32,
      grainDelta: 6,
    };
  }

  function syncGroundPaperAppearance(resolvedSub, isArchitect) {
    const pal = getConstructionPaperPalette(resolvedSub, isArchitect);
    if (groundGrid?.material) {
      const mats = Array.isArray(groundGrid.material) ? groundGrid.material : [groundGrid.material];
      mats.forEach((m, idx) => {
        if (m.color) m.color.setHex(idx === 0 ? pal.gridCenterHex : pal.gridLineHex);
        m.transparent = true;
        m.opacity = pal.gridOpacity;
        m.depthWrite = false;
        m.needsUpdate = true;
      });
    }
    if (groundPaperMesh?.material) {
      const gridSize = Number(els.stage?.dataset?.gridSize || buildSpaceMinSizeM || GROUND_GRID_DEFAULT_SIZE);
      const repeats = Math.max(8, Math.round(gridSize / 12));
      if (groundPaperTextureKey !== pal.key || !groundPaperMesh.material.map) {
        groundPaperMesh.material.map?.dispose?.();
        groundPaperMesh.material.map = buildConstructionPaperTexture(pal);
        groundPaperTextureKey = pal.key;
      }
      groundPaperMesh.material.map.repeat.set(repeats, repeats);
      groundPaperMesh.material.map.needsUpdate = true;
      groundPaperMesh.material.needsUpdate = true;
    }
    return pal;
  }

  function installGroundGrid(metrics = groundGridMetricsForBox()) {
    if (!scene) return;
    const signature = [
      roundValue(metrics.size, 4),
      metrics.divisions,
      roundValue(metrics.centerX, 4),
      roundValue(metrics.centerZ, 4),
    ].join(":");
    if (signature === groundGridSignature && groundGrid && groundPaperMesh) return;
    if (groundGrid) {
      scene.remove(groundGrid);
      groundGrid.geometry?.dispose?.();
      if (Array.isArray(groundGrid.material)) {
        groundGrid.material.forEach((material) => material.dispose?.());
      } else {
        groundGrid.material?.dispose?.();
      }
    }
    if (groundPaperMesh) {
      scene.remove(groundPaperMesh);
      groundPaperMesh.geometry?.dispose?.();
      groundPaperMesh.material?.map?.dispose?.();
      groundPaperMesh.material?.dispose?.();
      groundPaperMesh = null;
      groundPaperTextureKey = "";
    }
    if (!groundPaperAlphaTex) groundPaperAlphaTex = buildRadialPaperAlphaTexture();
    const paperGeom = new THREE.PlaneGeometry(metrics.size * 1.15, metrics.size * 1.15);
    paperGeom.rotateX(-Math.PI / 2);
    const paperMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      alphaMap: groundPaperAlphaTex,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    groundPaperMesh = new THREE.Mesh(paperGeom, paperMat);
    groundPaperMesh.name = "Construction Paper Ground";
    groundPaperMesh.position.set(metrics.centerX, GROUND_GRID_Y - 0.004, metrics.centerZ);
    groundPaperMesh.renderOrder = -12;
    scene.add(groundPaperMesh);

    groundGrid = new THREE.GridHelper(metrics.size, metrics.divisions, 0x8d7d5e, 0x4a5568);
    groundGrid.name = "Dynamic Ground Grid";
    groundGrid.position.set(metrics.centerX, GROUND_GRID_Y, metrics.centerZ);
    groundGrid.renderOrder = -10;
    scene.add(groundGrid);
    groundGridSignature = signature;
    if (els.stage) {
      els.stage.dataset.gridSize = String(roundValue(metrics.size, 3));
      els.stage.dataset.gridDivisions = String(metrics.divisions);
      els.stage.dataset.gridCenter = `${roundValue(metrics.centerX, 3)},${roundValue(metrics.centerZ, 3)}`;
    }
    const sub = document.documentElement.dataset.theme || "dark";
    const isArch = document.documentElement.dataset.themeFamily === "architect";
    syncGroundPaperAppearance(sub, isArch);
  }

  function updateGroundGrid() {
    groundGridUpdateHandle = 0;
    if (WORLD_MODE) {
      if (groundGrid) groundGrid.visible = false;
      if (groundPaperMesh) groundPaperMesh.visible = false;
      return;
    }
    const box = placements.size ? buildPlacementsWorldBox() : null;
    installGroundGrid(groundGridMetricsForBox(box));
    groundGrid.visible = true;
    if (groundPaperMesh) groundPaperMesh.visible = true;
    const height = ((worldWorkspace?.planeHeight() ?? viewOffset.z) - viewOffset.z) / 100;
    groundGrid.position.y = height + GROUND_GRID_Y;
    if (groundPaperMesh) groundPaperMesh.position.y = height + GROUND_GRID_Y - 0.004;
    dragPlane.constant = -height;
    syncCameraRangeWithBox(box);
  }

  function scheduleGroundGridUpdate() {
    if (groundGridUpdateHandle) return;
    groundGridUpdateHandle = window.requestAnimationFrame(updateGroundGrid);
  }

  function syncCameraRangeWithBox(box, { distance = 0 } = {}) {
    if (!camera || !controls) return;
    const gridSpan = Math.max(Number(els.stage?.dataset?.gridSize || 0), buildSpaceMinSizeM, GROUND_GRID_DEFAULT_SIZE);
    let maxSize = gridSpan;
    let radius = gridSpan * 0.65;
    if (box && !box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      radius = Math.max(radius, box.getBoundingSphere(new THREE.Sphere()).radius, CAMERA_DEFAULT_DISTANCE);
      maxSize = Math.max(maxSize, size.x, size.y, size.z, radius);
    }
    const targetDistance = distance || camera.position.distanceTo(controls.target);
    camera.near = Math.max(0.01, Math.min(2, maxSize / 5000));
    camera.far = Math.max(8000, gridSpan * 20, maxSize * 30, radius * 16, targetDistance + radius * 8);
    controls.maxDistance = Math.max(1200, gridSpan * 6, maxSize * 6, radius * 8);
    if (WORLD_MODE) { camera.far = Math.max(camera.far, 50000); controls.maxDistance = Math.max(controls.maxDistance, 10000); }
    if (els.stage) {
      els.stage.dataset.cameraFar = String(roundValue(camera.far, 3));
      els.stage.dataset.controlsMaxDistance = String(roundValue(controls.maxDistance, 3));
    }
    updateCameraProjection();
  }

  function perspectiveFitDistance(box) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1);
    const verticalFov = THREE.MathUtils.degToRad(camera.fov || CAMERA_FOV_DEGREES);
    return Math.max(radius / Math.sin(verticalFov / 2) * 1.08, CAMERA_DEFAULT_DISTANCE / 2);
  }

  function matchingOrthographicSize() {
    if (!camera || !controls) return orthographicViewSize || CAMERA_DEFAULT_DISTANCE;
    if (camera.isOrthographicCamera) return orthographicViewSize / Math.max(camera.zoom || 1, 0.001);
    const distance = Math.max(camera.position.distanceTo(controls.target), 1);
    return 2 * distance * Math.tan(THREE.MathUtils.degToRad((camera.fov || CAMERA_FOV_DEGREES) / 2));
  }

  function viewportSpanCm() {
    return Math.max(matchingOrthographicSize() / UNIT_SCALE, 1);
  }

  function selectionZoomOutFactor() {
    return THREE.MathUtils.clamp((viewportSpanCm() - 8000) / 40000, 0, 1);
  }

  function movePreviewStartDistancePx() {
    return THREE.MathUtils.lerp(MOVE_PREVIEW_START_MIN_PX, MOVE_PREVIEW_START_MAX_PX, selectionZoomOutFactor());
  }

  function shouldMarqueeFromHitDrag(dx, dy) {
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (Math.min(absX, absY) < MARQUEE_FROM_HIT_MIN_AXIS_PX) return false;
    const threshold = THREE.MathUtils.lerp(MARQUEE_FROM_HIT_NEAR_PX, MARQUEE_FROM_HIT_FAR_PX, selectionZoomOutFactor());
    return Math.hypot(dx, dy) >= threshold;
  }

  function switchCameraProjection(mode, { notify = true } = {}) {
    const nextMode = mode === "orthographic" ? "orthographic" : "perspective";
    if (cameraProjectionMode === nextMode && camera) return;
    stopViewHelperAnimation();
    const previousCamera = camera;
    if (nextMode === "orthographic") {
      orthographicViewSize = Math.max(matchingOrthographicSize(), 1);
    }
    const nextCamera = createViewportCamera(nextMode);
    if (previousCamera) {
      nextCamera.position.copy(previousCamera.position);
      nextCamera.quaternion.copy(previousCamera.quaternion);
      nextCamera.up.copy(previousCamera.up);
      nextCamera.near = previousCamera.near;
      nextCamera.far = previousCamera.far;
    }
    camera = nextCamera;
    cameraProjectionMode = nextMode;
    updateCameraProjection();
    if (controls) {
      controls.object = camera;
      controls.update();
    }
    if (transformControls) {
      transformControls.camera = camera;
      transformControls.updateMatrixWorld?.(true);
    }
    refreshViewHelper();
    if (notify) {
      showViewportNotice(nextMode === "orthographic" ? "Orthographic View" : "Perspective View");
    }
  }

  function toggleCameraProjection() {
    switchCameraProjection(cameraProjectionMode === "orthographic" ? "perspective" : "orthographic");
  }

  function createViewHelperHitZone() {
    if (viewHelperHitZone) return;
    viewHelperHitZone = document.createElement("div");
    viewHelperHitZone.className = "view-helper-hit-zone";
    viewHelperHitZone.setAttribute("role", "application");
    viewHelperHitZone.tabIndex = 0;
    viewHelperHitZone.title = "View gizmo: drag to orbit, click an axis to snap";
    viewHelperHitZone.setAttribute("aria-label", "View gizmo. Drag to orbit. Click an axis to snap the view.");
    viewHelperHitZone.addEventListener("pointerdown", onViewHelperPointerDown);
    applyViewHelperHitZoneStyle(false);
    els.stage.appendChild(viewHelperHitZone);
  }

  function refreshViewHelper() {
    if (!renderer || !camera) return;
    if (viewHelper) viewHelper.dispose();
    viewHelper = new ViewHelper(camera, renderer.domElement);
    viewHelper.location.top = VIEW_HELPER_TOP;
    viewHelper.location.right = VIEW_HELPER_RIGHT;
    viewHelper.location.bottom = null;
    viewHelper.location.left = null;
    viewHelper.setLabels("X", "Y", "Z");
    viewHelper.setLabelStyle("700 20px Sofia Sans, Arial, sans-serif", "#14120f", 15);
    if (viewHelperHitZone) {
      viewHelperHitZone.style.setProperty("--view-helper-size", `${VIEW_HELPER_SIZE}px`);
      viewHelperHitZone.style.setProperty("--view-helper-top", `${VIEW_HELPER_TOP}px`);
      viewHelperHitZone.style.setProperty("--view-helper-right", `${VIEW_HELPER_RIGHT}px`);
      viewHelperHitZone.style.position = "absolute";
      viewHelperHitZone.style.top = `${VIEW_HELPER_TOP}px`;
      viewHelperHitZone.style.right = `${VIEW_HELPER_RIGHT}px`;
      viewHelperHitZone.style.width = `${VIEW_HELPER_SIZE}px`;
      viewHelperHitZone.style.height = `${VIEW_HELPER_SIZE}px`;
      applyViewHelperHitZoneStyle(viewHelperHitZone.classList.contains("is-dragging"));
    }
    viewHelperClock.getDelta();
  }

  function applyViewHelperHitZoneStyle(isDragging) {
    if (!viewHelperHitZone) return;
    viewHelperHitZone.style.zIndex = "4";
    viewHelperHitZone.style.border = `1px solid ${isDragging ? "rgba(243, 207, 137, 0.58)" : "rgba(243, 207, 137, 0.2)"}`;
    viewHelperHitZone.style.borderRadius = "50%";
    viewHelperHitZone.style.background = "radial-gradient(circle at 50% 50%, rgba(8, 8, 11, 0.08), rgba(8, 8, 11, 0.28) 68%, rgba(8, 8, 11, 0.44))";
    viewHelperHitZone.style.boxShadow = "inset 0 0 0 1px rgba(245, 239, 224, 0.05), 0 12px 28px rgba(0, 0, 0, 0.26)";
    viewHelperHitZone.style.cursor = isDragging ? "grabbing" : "grab";
    viewHelperHitZone.style.pointerEvents = "auto";
    viewHelperHitZone.style.touchAction = "none";
    viewHelperHitZone.style.userSelect = "none";
  }

  function renderViewHelper() {
    if (!viewHelper || !renderer || !controls) return;
    viewHelper.center.copy(controls.target);
    viewHelper.render(renderer);
  }

  function stopViewHelperAnimation() {
    if (viewHelper) viewHelper.animating = false;
  }

  function onViewHelperPointerDown(event) {
    if (event.button !== 0 || !viewHelper || !controls) return;
    event.preventDefault();
    event.stopPropagation();
    stopViewHelperAnimation();
    viewHelperDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      dragged: false,
    };
    viewHelperHitZone.classList.add("is-dragging");
    applyViewHelperHitZoneStyle(true);
    viewHelperHitZone.setPointerCapture?.(event.pointerId);
    viewHelperHitZone.addEventListener("pointermove", onViewHelperPointerMove);
    viewHelperHitZone.addEventListener("pointerup", onViewHelperPointerUp);
    viewHelperHitZone.addEventListener("pointercancel", onViewHelperPointerUp);
    window.addEventListener("pointerup", onViewHelperPointerUp);
    window.addEventListener("pointercancel", onViewHelperPointerUp);
    window.addEventListener("mouseup", onViewHelperMouseUpFallback);
  }

  function onViewHelperPointerMove(event) {
    if (!viewHelperDrag || event.pointerId !== viewHelperDrag.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const totalDistance = Math.hypot(event.clientX - viewHelperDrag.startX, event.clientY - viewHelperDrag.startY);
    if (totalDistance >= VIEW_HELPER_DRAG_THRESHOLD_PX) viewHelperDrag.dragged = true;
    if (!viewHelperDrag.dragged) return;
    const dx = event.clientX - viewHelperDrag.lastX;
    const dy = event.clientY - viewHelperDrag.lastY;
    viewHelperDrag.lastX = event.clientX;
    viewHelperDrag.lastY = event.clientY;
    const rotateScale = 2 * Math.PI / Math.max(1, renderer.domElement.clientHeight || VIEW_HELPER_SIZE);
    controls.rotateLeft(dx * rotateScale);
    controls.rotateUp(dy * rotateScale);
    controls.update();
  }

  function onViewHelperPointerUp(event) {
    const pointerId = event.pointerId ?? viewHelperDrag?.pointerId;
    if (!viewHelperDrag || pointerId !== viewHelperDrag.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const wasDrag = viewHelperDrag.dragged;
    viewHelperHitZone.releasePointerCapture?.(pointerId);
    viewHelperHitZone.classList.remove("is-dragging");
    applyViewHelperHitZoneStyle(false);
    viewHelperHitZone.removeEventListener("pointermove", onViewHelperPointerMove);
    viewHelperHitZone.removeEventListener("pointerup", onViewHelperPointerUp);
    viewHelperHitZone.removeEventListener("pointercancel", onViewHelperPointerUp);
    window.removeEventListener("pointerup", onViewHelperPointerUp);
    window.removeEventListener("pointercancel", onViewHelperPointerUp);
    window.removeEventListener("mouseup", onViewHelperMouseUpFallback);
    viewHelperDrag = null;
    if (!wasDrag && viewHelper) {
      viewHelper.center.copy(controls.target);
      viewHelper.handleClick(event);
    }
  }

  function onViewHelperMouseUpFallback(event) {
    if (!viewHelperDrag) return;
    onViewHelperPointerUp(event);
  }

  const RENDERER_PERF_STORAGE_KEY = "rsdw_desktop_perf_v1";
  let rendererPerf = (() => {
    const def = {
      antialias: true,
      hardwareAcceleration: "auto",
      pixelRatioCap: 2,
      fpsLimit: 60,
      meshCacheLimit: 400,
      pauseWhenUnfocused: true,
      reducedMotion: false,
    };
    try {
      const raw = window.localStorage.getItem(RENDERER_PERF_STORAGE_KEY);
      if (raw) return { ...def, ...JSON.parse(raw) };
    } catch {}
    return def;
  })();
  let lastRenderedFrameAt = 0;

  function applyRendererSettings(nextPerf = {}) {
    rendererPerf = { ...rendererPerf, ...(nextPerf && typeof nextPerf === "object" ? nextPerf : {}) };
    try {
      window.localStorage.setItem(RENDERER_PERF_STORAGE_KEY, JSON.stringify(rendererPerf));
    } catch {}
    document.documentElement.classList.toggle("is-reduced-motion", Boolean(rendererPerf.reducedMotion));
    if (renderer) {
      const cap = Number(rendererPerf.pixelRatioCap);
      const dpr = window.devicePixelRatio || 1;
      renderer.setPixelRatio(cap > 0 ? Math.min(dpr, cap) : dpr);
      resize();
      markRenderActive(600);
    }
    const maxModels = Number(rendererPerf.meshCacheLimit || 0);
    if (maxModels > 0 && typeof modelCache !== "undefined" && modelCache instanceof Map && modelCache.size > maxModels) {
      let toDrop = modelCache.size - maxModels;
      for (const key of modelCache.keys()) {
        if (toDrop <= 0) break;
        modelCache.delete(key);
        toDrop -= 1;
      }
    }
    return { ...rendererPerf };
  }

  function clearModelCache() {
    let cleared = 0;
    if (typeof modelCache !== "undefined" && modelCache instanceof Map) {
      cleared = modelCache.size;
      modelCache.clear();
    }
    try {
      renderer?.renderLists?.dispose?.();
    } catch {}
    markRenderActive(400);
    return { ok: true, cleared };
  }

  function initThree() {
    scene = new THREE.Scene();
    camera = createViewportCamera("perspective");
    camera.position.set(6, 7, 8);

    const powerPref = rendererPerf.hardwareAcceleration === "low-power" ? "low-power" : "high-performance";
    renderer = new THREE.WebGLRenderer({
      antialias: rendererPerf.antialias !== false,
      alpha: true,
      preserveDrawingBuffer: true,
      logarithmicDepthBuffer: true,
      powerPreference: powerPref,
    });
    const initCap = Number(rendererPerf.pixelRatioCap);
    const dpr = window.devicePixelRatio || 1;
    renderer.setPixelRatio(initCap > 0 ? Math.min(dpr, initCap) : dpr);
    document.documentElement.classList.toggle("is-reduced-motion", Boolean(rendererPerf.reducedMotion));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    defaultToneMapping = renderer.toneMapping;
    defaultToneMappingExposure = renderer.toneMappingExposure;
    renderer.autoClear = false;
    els.stage.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    defaultEnvironmentTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = defaultEnvironmentTexture;
    pmrem.dispose();

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0.4, 0);
    controls.maxDistance = 1200;
    controls.mouseButtons = {
      LEFT: null,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: THREE.MOUSE.PAN,
    };
    controls.addEventListener("change", invalidateAllScreenBounds);
    createViewHelperHitZone();
    refreshViewHelper();
    bindFlyCameraPointerEvents();
    try {
      const savedCam = window.localStorage.getItem(CAMERA_NAV_MODE_KEY);
      if (savedCam === "fly") setCameraNavMode("fly", { notify: false });
    } catch {}

    transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setSpace(orientationMode);
    transformControls.addEventListener("dragging-changed", (event) => {
      controls.enabled = cameraNavMode === "orbit" && !event.value;
      if (event.value) {
        pendingTransformUndo = selectedPlacedIds.size ? captureBuildSnapshot() : null;
        pendingTransformChanged = false;
        syncTransformSnaps();
      } else {
        if (transformUiRafHandle) {
          cancelAnimationFrame(transformUiRafHandle);
          transformUiRafHandle = 0;
        }
        flushPendingSpatialUpdates();
        const finalSelected = selectedPlacements();
        // Clean micro floating-point noise after snapped widget rotations so pieces click cleanly to exact degrees
        if (activeGizmoMode === "rotate" && pendingTransformChanged && finalSelected.length && !gizmoAltFreeActive) {
          const step = gizmoRotateSnapDeg > 0 ? gizmoRotateSnapDeg : (gizmoSnapModifierActive ? GIZMO_ROTATE_SNAP_DEGREES : 0);
          if (step > 0) {
            const snapNear = (deg) => {
              const nearest = Math.round(Number(deg || 0) / step) * step;
              return Math.abs(nearest - Number(deg || 0)) <= 0.35 ? normalizeDegrees(nearest) : Number(deg || 0);
            };
            for (const p of finalSelected) {
              p.state = {
                ...p.state,
                pitch: snapNear(p.state.pitch),
                yaw: snapNear(p.state.yaw),
                roll: snapNear(p.state.roll),
              };
              applyPlacementTransform(p);
            }
          }
        }
        if (finalSelected.length === 1) renderInspector();
        renderPlacedList({ selectionOnly: true, transformsOnly: true });
        updateSourceHighlightOverlay();
        if (pendingTransformUndo && pendingTransformChanged) {
          pushUndoSnapshot(pendingTransformUndo);
          window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
          scheduleAutosave();
        }
        pendingTransformUndo = null;
        pendingTransformChanged = false;
        syncTransformSnaps();
        scheduleGroundGridUpdate();
      }
    });
    transformControls.addEventListener("objectChange", () => {
      handleTransformObjectChange();
    });
    scene.add(transformControls.getHelper());

    rootGroup = new THREE.Group();
    scene.add(rootGroup);
    instanceStore = makeInstanceStore(rootGroup);
    referenceGroup = new THREE.Group();
    referenceGroup.name = "Reference Models";
    scene.add(referenceGroup);

    selectionPivot = new THREE.Object3D();
    selectionPivot.name = "Selection Pivot";
    selectionPivot.userData.previousPosition = new THREE.Vector3();
    selectionPivot.userData.previousMatrix = new THREE.Matrix4();
    scene.add(selectionPivot);

    installGroundGrid();
    if (WORLD_MODE) {
      groundGrid.visible = false;
      if (groundPaperMesh) groundPaperMesh.visible = false;
    }
    applyViewportTheme(document.documentElement.dataset.theme || "glass");

    const hemi = new THREE.HemisphereLight(0xfff4df, 0x6f7d72, 2.3);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffe3bd, 2.1);
    key.position.set(8, 10, 6);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xb8d8ff, 0.85);
    fill.position.set(-7, 5, -4);
    scene.add(fill);
    normalSceneLights.push(hemi, key, fill);
    if (WORLD_MODE) {
      hemi.color.set(0xe4efff); hemi.groundColor.set(0x676058); hemi.intensity = 1.4;
      key.color.set(0xfff3dd); key.intensity = 2.4; key.position.set(-100, 230, -80); fill.intensity = 0;
      renderer.toneMappingExposure = 1; defaultToneMappingExposure = 1; scene.environmentIntensity = 0.55;
      scene.background = new THREE.Color(0x303b40);
    }

    const solidHemi = new THREE.HemisphereLight(0xffffff, 0x747878, 1.85);
    solidHemi.visible = false;
    scene.add(solidHemi);
    solidKeyLight = new THREE.DirectionalLight(0xffffff, 1.25);
    solidKeyLight.visible = false;
    scene.add(solidKeyLight);
    solidFillLight = new THREE.DirectionalLight(0xe8eeee, 0.45);
    solidFillLight.visible = false;
    scene.add(solidFillLight);
    solidSceneLights.push(solidHemi, solidKeyLight, solidFillLight);

    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath("./vendor/three/examples/jsm/libs/draco/");
    loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);

    raycaster = new THREE.Raycaster();
    pointer = new THREE.Vector2();
    controls.addEventListener("change", () => markRenderActive(650));
    const wakeShort = () => markRenderActive(1200);
    renderer.domElement.addEventListener("pointermove", wakeShort, { passive: true });
    renderer.domElement.addEventListener("pointerdown", wakeShort, { passive: true });
    renderer.domElement.addEventListener("pointerup", wakeShort, { passive: true });
    renderer.domElement.addEventListener("wheel", wakeShort, { passive: true });
    window.addEventListener("keydown", wakeShort, { passive: true });
    window.addEventListener("keyup", wakeShort, { passive: true });
    window.addEventListener("rsdw:render-wake", wakeShort);
    document.getElementById("project-workspace")?.addEventListener("click", wakeShort, { passive: true });
    document.getElementById("project-workspace")?.addEventListener("change", wakeShort, { passive: true });
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("wheel", onStageWheel, { passive: false });
    selectionMarquee = document.createElement("div");
    selectionMarquee.className = "selection-marquee";
    selectionMarquee.hidden = true;
    els.stage.appendChild(selectionMarquee);
    createOrientationNudgeOverlay();
    window.addEventListener("resize", resize);
    new ResizeObserver(resize).observe(els.stage);
    resize();
    animate();
  }

  function resize() {
    if (!renderer || !camera) return;
    const width = Math.max(1, els.stage.clientWidth);
    const height = Math.max(1, els.stage.clientHeight);
    renderer.setSize(width, height);
    cachedStageRect = renderer.domElement.getBoundingClientRect();
    updateCameraProjection();
    invalidateAllScreenBounds();
    markRenderActive(600);
  }

  function applyViewportTheme(theme, family = "") {
    if (!scene) return;
    const resolvedFamily = family || document.documentElement.dataset.themeFamily || (theme === "architect" ? "architect" : "standard");
    const resolvedSub = (theme === "glass" || theme === "dark" || theme === "light")
      ? theme
      : (document.documentElement.dataset.theme || "glass");
    const isArchitect = resolvedFamily === "architect";
    worldWorkspace?.setWorldPaperTheme?.(isArchitect);

    if (WORLD_MODE) {
      if (isArchitect) {
        scene.background = resolvedSub === "light" ? new THREE.Color(0xe8dfd0) : new THREE.Color(0x0d2138);
      } else {
        scene.background = resolvedSub === "light" ? new THREE.Color(0xdce5f0) : new THREE.Color(0x1b232a);
      }
      markRenderActive(900);
      return;
    }

    const pal = syncGroundPaperAppearance(resolvedSub, isArchitect);
    scene.background = pal.bgHex === null ? null : new THREE.Color(pal.bgHex);
    markRenderActive(900);
  }

  let activeDraftingLayout = "3d";
  function setDraftingLayout(layout = "3d") {
    const next = ["3d", "top", "front", "side", "iso"].includes(layout) ? layout : "3d";
    activeDraftingLayout = next;
    if (!camera || !controls) return activeDraftingLayout;
    if (cameraNavMode === "fly" && next !== "3d") {
      setCameraNavMode("orbit", { notify: false });
    }
    const box = placements.size ? buildPlacementsWorldBox() : null;
    const planeY = ((worldWorkspace?.planeHeight?.() ?? viewOffset.z) - viewOffset.z) / 100;
    const center = box && !box.isEmpty()
      ? box.getCenter(new THREE.Vector3())
      : new THREE.Vector3(0, planeY, 0);
    const span = box && !box.isEmpty()
      ? Math.max(box.getSize(new THREE.Vector3()).length() * 1.15, 16)
      : 22;

    if (next === "3d") {
      switchCameraProjection("perspective", { notify: false });
      if (controls) controls.enableRotate = true;
      camera.position.copy(center).add(new THREE.Vector3(span * 0.72, span * 0.56, span * 0.72));
      controls.target.copy(center);
      camera.lookAt(center);
      controls.update();
    } else {
      switchCameraProjection("orthographic", { notify: false });
      orthographicViewSize = Math.max(span * 1.15, 18);
      if (next === "top") {
        // True 2D Top-Down Architectural Floor Plan view
        camera.position.set(center.x, center.y + Math.max(span * 2.5, 60), center.z + 0.01);
        controls.target.set(center.x, planeY, center.z);
        controls.enableRotate = false;
      } else if (next === "front") {
        camera.position.set(center.x, center.y, center.z + Math.max(span * 2.5, 60));
        controls.target.copy(center);
        controls.enableRotate = true;
      } else if (next === "side") {
        camera.position.set(center.x + Math.max(span * 2.5, 60), center.y, center.z);
        controls.target.copy(center);
        controls.enableRotate = true;
      } else if (next === "iso") {
        const d = Math.max(span * 2.0, 50);
        camera.position.set(center.x + d, center.y + d * 0.82, center.z + d);
        controls.target.copy(center);
        controls.enableRotate = true;
      }
      camera.lookAt(controls.target);
      updateCameraProjection();
      controls.update();
    }
    invalidateAllScreenBounds();
    markRenderActive(1200);
    document.documentElement.dataset.draftingLayout = activeDraftingLayout;
    window.dispatchEvent(new CustomEvent("rsdw:drafting-layout-changed", { detail: { layout: activeDraftingLayout } }));
    return activeDraftingLayout;
  }

  function setCameraNavMode(mode, { notify = true } = {}) {
    const next = mode === "fly" ? "fly" : "orbit";
    if (!camera || !controls) {
      cameraNavMode = next;
      return cameraNavMode;
    }
    const prev = cameraNavMode;
    cameraNavMode = next;
    try {
      window.localStorage.setItem(CAMERA_NAV_MODE_KEY, cameraNavMode);
    } catch {}

    if (cameraNavMode === "fly") {
      if (cameraProjectionMode === "orthographic") {
        setCameraProjectionMode("perspective", { notify: false });
      }
      flyNav.targetDist = clamp(camera.position.distanceTo(controls.target) || 10, 3, 45);
      flyNav.euler.setFromQuaternion(camera.quaternion, "YXZ");
      flyNav.yaw = flyNav.euler.y;
      flyNav.pitch = clamp(flyNav.euler.x, -1.52, 1.52);
      flyNav.velocity.set(0, 0, 0);
      flyNav.keys.clear();
      flyNav.looking = false;
      controls.enabled = false;
      els.stage?.classList.add("is-fly-camera");
      if (notify && prev !== next) showViewportNotice("Fly Camera — RMB Look, WASD + Q/E, Shift Boost, Wheel Speed");
    } else {
      flyNav.keys.clear();
      flyNav.looking = false;
      flyNav.velocity.set(0, 0, 0);
      camera.getWorldDirection(flyNav.lookDir);
      const dist = clamp(flyNav.targetDist || 10, 3, 45);
      controls.target.copy(camera.position).addScaledVector(flyNav.lookDir, dist);
      controls.enabled = !transformControls?.dragging;
      controls.update();
      els.stage?.classList.remove("is-fly-camera");
      if (notify && prev !== next) showViewportNotice("Orbit Camera — MMB Orbit, RMB Pan, Wheel Zoom");
    }
    invalidateAllScreenBounds();
    window.dispatchEvent(new CustomEvent("rsdw-camera-mode-changed", { detail: { mode: cameraNavMode, speed: flyNav.speed } }));
    requestAnimationFrame(syncTopLeftHudStack);
    return cameraNavMode;
  }

  function syncFlyAnglesFromCamera() {
    if (!camera || !flyNav) return;
    flyNav.euler.setFromQuaternion(camera.quaternion, "YXZ");
    flyNav.yaw = flyNav.euler.y;
    flyNav.pitch = clamp(flyNav.euler.x, -1.52, 1.52);
  }

  function toggleCameraNavMode() {
    return setCameraNavMode(cameraNavMode === "fly" ? "orbit" : "fly", { notify: true });
  }

  function bindFlyCameraPointerEvents() {
    if (!renderer?.domElement) return;
    const dom = renderer.domElement;
    dom.addEventListener("contextmenu", (event) => {
      if (cameraNavMode === "fly") event.preventDefault();
    });
    dom.addEventListener("pointerdown", (event) => {
      if (cameraNavMode !== "fly" || dragSession || transformControls?.dragging) return;
      if (event.button !== 2 && event.button !== 1) return;
      event.preventDefault();
      flyNav.looking = true;
      flyNav.pointerId = event.pointerId;
      flyNav.lastX = event.clientX;
      flyNav.lastY = event.clientY;
      flyNav.euler.setFromQuaternion(camera.quaternion, "YXZ");
      flyNav.yaw = flyNav.euler.y;
      flyNav.pitch = clamp(flyNav.euler.x, -1.52, 1.52);
      dom.setPointerCapture?.(event.pointerId);
      els.stage?.classList.add("is-fly-looking");
    });
    dom.addEventListener("pointermove", (event) => {
      if (!flyNav.looking || event.pointerId !== flyNav.pointerId) return;
      const dx = event.clientX - flyNav.lastX;
      const dy = event.clientY - flyNav.lastY;
      flyNav.lastX = event.clientX;
      flyNav.lastY = event.clientY;
      const sensitivity = 0.0032;
      flyNav.yaw -= dx * sensitivity;
      flyNav.pitch = clamp(flyNav.pitch - dy * sensitivity, -1.52, 1.52);
      flyNav.euler.set(flyNav.pitch, flyNav.yaw, 0, "YXZ");
      camera.quaternion.setFromEuler(flyNav.euler);
      camera.getWorldDirection(flyNav.lookDir);
      controls.target.copy(camera.position).addScaledVector(flyNav.lookDir, flyNav.targetDist || 10);
      invalidateAllScreenBounds();
    });
    const endFlyLook = (event) => {
      if (!flyNav.looking) return;
      if (event && event.pointerId !== undefined && event.pointerId !== flyNav.pointerId) return;
      if (flyNav.pointerId !== null) dom.releasePointerCapture?.(flyNav.pointerId);
      flyNav.looking = false;
      flyNav.pointerId = null;
      els.stage?.classList.remove("is-fly-looking");
    };
    dom.addEventListener("pointerup", endFlyLook);
    dom.addEventListener("pointercancel", endFlyLook);
    window.addEventListener("blur", () => {
      endFlyLook();
      flyNav.keys.clear();
      flyNav.velocity.set(0, 0, 0);
    });
  }

  function stepFlyCamera(rawDelta) {
    if (cameraNavMode !== "fly" || !camera) return;
    const dt = Math.min(Math.max(rawDelta || 0.016, 0.001), 0.05);
    const keys = flyNav.keys;
    let f = 0, r = 0, u = 0;
    if (keys.has("KeyW") || keys.has("ArrowUp")) f += 1;
    if (keys.has("KeyS") || keys.has("ArrowDown")) f -= 1;
    if (keys.has("KeyD") || keys.has("ArrowRight")) r += 1;
    if (keys.has("KeyA") || keys.has("ArrowLeft")) r -= 1;
    if (keys.has("KeyE") || keys.has("Space")) u += 1;
    if (keys.has("KeyQ") || keys.has("KeyC")) u -= 1;

    flyNav.moveDir.set(0, 0, 0);
    if (f !== 0 || r !== 0 || u !== 0) {
      camera.getWorldDirection(flyNav.forward);
      flyNav.right.crossVectors(flyNav.forward, camera.up).normalize();
      if (f !== 0) flyNav.moveDir.addScaledVector(flyNav.forward, f);
      if (r !== 0) flyNav.moveDir.addScaledVector(flyNav.right, r);
      if (u !== 0) flyNav.moveDir.y += u;
      if (flyNav.moveDir.lengthSq() > 0) flyNav.moveDir.normalize();
    }

    const boost = (keys.has("ShiftLeft") || keys.has("ShiftRight"))
      ? 3.0
      : (keys.has("AltLeft") || keys.has("AltRight"))
      ? 0.25
      : 1.0;
    const targetSpeed = flyNav.speed * boost;
    const damping = 1 - Math.exp(-14 * dt);
    flyNav.velocity.lerp(flyNav.moveDir.multiplyScalar(targetSpeed), damping);

    if (flyNav.velocity.lengthSq() > 1e-6) {
      camera.position.addScaledVector(flyNav.velocity, dt);
      camera.getWorldDirection(flyNav.lookDir);
      controls.target.copy(camera.position).addScaledVector(flyNav.lookDir, flyNav.targetDist || 10);
      invalidateAllScreenBounds();
    }
  }

  let renderActiveUntil = performance.now() + 5000;
  let lastCamPx = NaN, lastCamPy = NaN, lastCamPz = NaN;
  let lastCamQx = NaN, lastCamQy = NaN, lastCamQz = NaN, lastCamQw = NaN;
  function markRenderActive(durationMs = 1200) {
    const target = performance.now() + durationMs;
    if (target > renderActiveUntil) renderActiveUntil = target;
  }

  function animate() {
    requestAnimationFrame(animate);
    const rootCls = document.documentElement.classList;
    const nowPerf = performance.now();
    if (
      document.hidden ||
      (rendererPerf.pauseWhenUnfocused && !document.hasFocus() && !(coopSessionActive && nowPerf <= renderActiveUntil)) ||
      rootCls.contains("is-home-open") ||
      rootCls.contains("is-manager-open") ||
      rootCls.contains("is-prop-builder-open")
    ) {
      return;
    }
    const fpsLim = Number(rendererPerf.fpsLimit || 0);
    if (fpsLim > 0 && nowPerf - lastRenderedFrameAt < 1000 / fpsLim - 0.5) {
      return;
    }
    const delta = viewHelperClock.getDelta();
    let needsRender = nowPerf <= renderActiveUntil;
    if (coopSessionActive && stepCoopOverlay(delta)) {
      needsRender = true;
    }
    if (viewHelper?.animating) {
      viewHelper.center.copy(controls.target);
      viewHelper.update(delta);
      needsRender = true;
    }
    if (cameraNavMode === "fly") {
      stepFlyCamera(delta);
      if (flyNav.velocity.lengthSq() > 1e-6 || flyNav.keys.size > 0 || flyNav.looking) {
        needsRender = true;
      }
    } else if (controls?.update?.()) {
      needsRender = true;
    }
    if (worldWorkspace?.layer?.getStatus?.()?.phase === "loading") {
      needsRender = true;
    }
    if (camera) {
      const p = camera.position;
      const q = camera.quaternion;
      if (
        Math.abs(p.x - lastCamPx) > 1e-4 ||
        Math.abs(p.y - lastCamPy) > 1e-4 ||
        Math.abs(p.z - lastCamPz) > 1e-4 ||
        Math.abs(q.x - lastCamQx) > 1e-5 ||
        Math.abs(q.y - lastCamQy) > 1e-5 ||
        Math.abs(q.z - lastCamQz) > 1e-5 ||
        Math.abs(q.w - lastCamQw) > 1e-5 ||
        Number.isNaN(lastCamPx)
      ) {
        lastCamPx = p.x; lastCamPy = p.y; lastCamPz = p.z;
        lastCamQx = q.x; lastCamQy = q.y; lastCamQz = q.z; lastCamQw = q.w;
        needsRender = true;
      }
    }
    if (!needsRender) return;
    lastRenderedFrameAt = nowPerf;
    instanceStore?.flush(camera);
    syncSolidViewLights();
    updateOrientationNudgeOverlay();
    renderer.clear();
    if (worldWorkspace) worldWorkspace.render(scene);
    else renderer.render(scene, camera);
    renderViewHelper();
  }

  function componentAssetKey(component) {
    if (!component) return "";
    if (component.mod_url) return `${component.mod_url}?rev=${modCatalogRevision}`;
    return component.gltf_path || "";
  }

  async function loadModelByUrl(url) {
    const cleanPath = String(url || "").split("?")[0].toLowerCase();
    if (cleanPath.endsWith(".fbx")) {
      const fbxLoader = new FBXLoader();
      const group = await fbxLoader.loadAsync(url);
      return { scene: group };
    }
    if (cleanPath.endsWith(".obj")) {
      const objLoader = new OBJLoader();
      const mtlUrl = url.replace(/\.obj(\?.*)?$/i, ".mtl$1");
      try {
        const probe = await fetch(mtlUrl, { method: "HEAD" });
        if (probe.ok) {
          const mtlLoader = new MTLLoader();
          const lastSlash = mtlUrl.lastIndexOf("/");
          if (lastSlash >= 0) mtlLoader.setResourcePath(mtlUrl.slice(0, lastSlash + 1));
          const materials = await mtlLoader.loadAsync(mtlUrl);
          materials.preload();
          objLoader.setMaterials(materials);
        }
      } catch {}
      const group = await objLoader.loadAsync(url);
      return { scene: group };
    }
    return loader.loadAsync(url);
  }

  async function loadGltf(gltfPathOrUrl) {
    if (!gltfCache.has(gltfPathOrUrl)) {
      const resolvedUrl = assetUrl(gltfPathOrUrl);
      gltfCache.set(
        gltfPathOrUrl,
        loadModelByUrl(resolvedUrl).catch((error) => {
          gltfCache.delete(gltfPathOrUrl);
          throw error;
        })
      );
    }
    return gltfCache.get(gltfPathOrUrl);
  }

  function uniqueGltfPathsForTargets(targets) {
    const paths = new Set();
    for (const target of targets) {
      for (const component of target?.components || []) {
        const key = componentAssetKey(component);
        if (key) paths.add(key);
      }
    }
    return Array.from(paths);
  }

  // Live Build & Mod-Pull Import Progress HUD (fixed top-center, visible in both Projects & 3D Viewer)
  let importProgressHudEl = null;
  let importProgressHideTimer = 0;

  function ensureImportProgressHud() {
    if (importProgressHudEl) return importProgressHudEl;
    const el = document.createElement("aside");
    el.id = "rsdw-import-progress-hud";
    el.className = "rsdw-import-progress-hud";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.hidden = true;
    el.innerHTML = `
      <div class="rsdw-import-hud__top">
        <div class="rsdw-import-hud__title-wrap">
          <span class="rsdw-import-hud__spinner" aria-hidden="true"></span>
          <strong class="rsdw-import-hud__title">Importing Build</strong>
          <span class="rsdw-import-hud__phase">Preparing</span>
        </div>
        <div class="rsdw-import-hud__right">
          <span class="rsdw-import-hud__pct">0%</span>
          <button type="button" class="rsdw-import-hud__close" aria-label="Dismiss">&times;</button>
        </div>
      </div>
      <div class="rsdw-import-hud__steps">
        <span data-step="0">1. Match Pieces</span>
        <span data-step="1">2. Pull Mods</span>
        <span data-step="2">3. Load 3D</span>
        <span data-step="3">4. Place Build</span>
      </div>
      <div class="rsdw-import-hud__track"><div class="rsdw-import-hud__fill" style="width:0%"></div></div>
      <div class="rsdw-import-hud__msg">Starting import…</div>
    `;
    el.querySelector(".rsdw-import-hud__close")?.addEventListener("click", () => {
      el.hidden = true;
      if (importProgressHideTimer) {
        window.clearTimeout(importProgressHideTimer);
        importProgressHideTimer = 0;
      }
    });
    document.body.appendChild(el);
    importProgressHudEl = el;
    return el;
  }

  function updateImportProgressHud({
    active = true,
    title = "Importing Build",
    phase = "",
    stage = 0,
    modsNeeded = null,
    percent = 0,
    message = "",
    tone = "info", // info | ok | error
    autoHideMs = 0,
  } = {}) {
    const el = ensureImportProgressHud();
    if (importProgressHideTimer) {
      window.clearTimeout(importProgressHideTimer);
      importProgressHideTimer = 0;
    }
    if (!active) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.classList.remove("is-ok", "is-error");
    if (tone === "ok") el.classList.add("is-ok");
    else if (tone === "error") el.classList.add("is-error");
    const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const titleEl = el.querySelector(".rsdw-import-hud__title");
    const phaseEl = el.querySelector(".rsdw-import-hud__phase");
    const pctEl = el.querySelector(".rsdw-import-hud__pct");
    const fillEl = el.querySelector(".rsdw-import-hud__fill");
    const msgEl = el.querySelector(".rsdw-import-hud__msg");
    if (titleEl) titleEl.textContent = title;
    if (phaseEl) {
      phaseEl.textContent = phase || (tone === "ok" ? "Done" : tone === "error" ? "Error" : "Working");
      phaseEl.hidden = !phaseEl.textContent;
    }
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (msgEl) msgEl.textContent = message || "";
    for (const s of el.querySelectorAll(".rsdw-import-hud__steps [data-step]")) {
      const idx = Number(s.dataset.step);
      s.classList.toggle("is-done", tone === "ok" || idx < stage);
      s.classList.toggle("is-active", tone === "info" && idx === stage);
      s.classList.toggle("is-skipped", idx === 1 && modsNeeded === false);
    }
    if (autoHideMs > 0) {
      importProgressHideTimer = window.setTimeout(() => {
        el.hidden = true;
        importProgressHideTimer = 0;
      }, autoHideMs);
    }
  }

  async function preloadGltfsForTargets(targets, { statusPrefix = "Preloading models", onProgress = null } = {}) {
    const paths = uniqueGltfPathsForTargets(targets);
    if (!paths.length) {
      onProgress?.(1, 1);
      return;
    }
    let nextIndex = 0;
    let completed = 0;
    const workerCount = Math.min(GLTF_PRELOAD_CONCURRENCY, paths.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < paths.length) {
        const path = paths[nextIndex++];
        await loadGltf(path);
        completed += 1;
        if (completed === paths.length || completed % 6 === 0) {
          els.assetStatus.textContent = `${statusPrefix} ${completed.toLocaleString()} of ${paths.length.toLocaleString()}`;
          onProgress?.(completed, paths.length);
          await nextFrame();
        }
      }
    });
    await Promise.all(workers);
  }

  function nextFrame() {
    return new Promise((resolve) => window.requestAnimationFrame(resolve));
  }

  function cloneScene(source, { cloneMaterials = false } = {}) {
    const cloned = SkeletonUtils.clone(source);
    cloned.traverse((obj) => {
      if (!obj.isMesh && !obj.isSkinnedMesh) return;
      obj.frustumCulled = false;
      if (!cloneMaterials) return;
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((mat) => mat.clone());
      } else if (obj.material) {
        obj.material = obj.material.clone();
      }
    });
    return cloned;
  }

  function setMeshSolidView(mesh, enabled = solidViewEnabled) {
    if (!mesh || (!mesh.isMesh && !mesh.isSkinnedMesh && !mesh.isInstancedMesh)) return;
    if (enabled) {
      if (!Object.prototype.hasOwnProperty.call(mesh.userData, SOLID_VIEW_ORIGINAL_MATERIAL_KEY)) {
        mesh.userData[SOLID_VIEW_ORIGINAL_MATERIAL_KEY] = mesh.material;
      }
      mesh.material = mesh.userData.dragGhost ? SOLID_VIEW_GHOST_MATERIAL : SOLID_VIEW_MATERIAL;
    } else if (Object.prototype.hasOwnProperty.call(mesh.userData, SOLID_VIEW_ORIGINAL_MATERIAL_KEY)) {
      mesh.material = mesh.userData[SOLID_VIEW_ORIGINAL_MATERIAL_KEY];
      delete mesh.userData[SOLID_VIEW_ORIGINAL_MATERIAL_KEY];
    }
  }

  function setObjectSolidView(root, enabled = solidViewEnabled) {
    root?.traverse?.((obj) => {
      if (!obj.isMesh && !obj.isSkinnedMesh) return;
      setMeshSolidView(obj, enabled);
    });
  }

  function setLightGroupVisible(lights, visible) {
    for (const light of lights) {
      if (light) light.visible = visible;
    }
  }

  function syncSolidViewLights() {
    if (!solidViewEnabled || !camera || !solidKeyLight || !solidFillLight) return;
    const view = new THREE.Vector3().copy(camera.position).normalize();
    const right = new THREE.Vector3().crossVectors(WORLD_UP, view);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(view, right).normalize();
    solidKeyLight.position.copy(view).multiplyScalar(8).addScaledVector(right, -4).addScaledVector(up, 5);
    solidFillLight.position.copy(view).multiplyScalar(7).addScaledVector(right, 5).addScaledVector(up, 1.5);
  }

  function applySolidViewLighting() {
    if (!scene || !renderer) return;
    if (WORLD_MODE) {
      setLightGroupVisible(normalSceneLights, true); setLightGroupVisible(solidSceneLights, false);
      scene.environment = defaultEnvironmentTexture; renderer.toneMapping = defaultToneMapping;
      renderer.toneMappingExposure = 1; return;
    }
    setLightGroupVisible(normalSceneLights, !solidViewEnabled);
    setLightGroupVisible(solidSceneLights, solidViewEnabled);
    scene.environment = solidViewEnabled
      ? (solidEnvironmentTexture || defaultEnvironmentTexture)
      : defaultEnvironmentTexture;
    renderer.toneMapping = solidViewEnabled
      ? (THREE.NeutralToneMapping ?? THREE.NoToneMapping)
      : defaultToneMapping;
    renderer.toneMappingExposure = solidViewEnabled ? 0.95 : defaultToneMappingExposure;
    syncSolidViewLights();
  }

  function ensureSolidEnvironment() {
    if (solidEnvironmentTexture) return Promise.resolve(solidEnvironmentTexture);
    if (solidEnvironmentPromise) return solidEnvironmentPromise;
    if (!renderer) return Promise.resolve(null);

    solidEnvironmentPromise = new RGBELoader()
      .loadAsync(siteAssetUrl(SOLID_VIEW_ENV_URL))
      .then((texture) => {
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envMap = pmrem.fromEquirectangular(texture).texture;
        texture.dispose?.();
        pmrem.dispose();
        solidEnvironmentTexture = envMap;
        if (solidViewEnabled) applySolidViewLighting();
        return envMap;
      })
      .catch((error) => {
        console.warn("Unable to load solid-view HDR environment", error);
        solidEnvironmentPromise = null;
        return null;
      });
    return solidEnvironmentPromise;
  }

  function refreshSceneSolidView() {
    setObjectSolidView(rootGroup, solidViewEnabled);
    setObjectSolidView(referenceGroup, solidViewEnabled);
    setObjectSolidView(dragSession?.ghost, solidViewEnabled);
    applySolidViewLighting();
    if (els.stage) els.stage.dataset.solidView = solidViewEnabled ? "on" : "off";
  }

  function toggleSolidView() {
    solidViewEnabled = !solidViewEnabled;
    refreshSceneSolidView();
    if (solidViewEnabled) ensureSolidEnvironment();
    showViewportNotice(solidViewEnabled ? "Solid View" : "Textured View");
  }

  function targetCacheKey(target) {
    return target?.target_id || target?.asset_stem || "";
  }

  function isGlassMaterial(mat) {
    if (!mat) return false;
    const n = String(mat.name || "").toLowerCase();
    if (/glass|crystal|windowpane|sugarglass|frosted|stained_?glass/.test(n)) return true;
    // Any untextured BLEND material (alphaMode: "BLEND") is a translucent/glass surface
    if (mat.transparent && !mat.map && !mat.alphaMap) return true;
    return false;
  }

  function inferGlassStyle(name = "") {
    const n = String(name || "").toLowerCase();
    if (/amber|honey/.test(n)) return { hex: 0xd98a2b, opacity: 0.48, roughness: 0.12 };
    if (/gold|yellow/.test(n)) return { hex: 0xe2b73b, opacity: 0.46, roughness: 0.12 };
    if (/jade|emerald|green/.test(n)) return { hex: 0x3ea87a, opacity: 0.48, roughness: 0.14 };
    if (/ruby|crimson|rose|red/.test(n)) return { hex: 0xc93842, opacity: 0.50, roughness: 0.14 };
    if (/violet|purple|amethyst/.test(n)) return { hex: 0x8f5fd1, opacity: 0.50, roughness: 0.14 };
    if (/sky|azure|blue|sapphire/.test(n)) return { hex: 0x62b4e6, opacity: 0.42, roughness: 0.10 };
    if (/pixel|stained|mosaic/.test(n)) return { hex: 0x6cb8cf, opacity: 0.50, roughness: 0.16 };
    if (/frost|milk|cloud|ice/.test(n)) return { hex: 0xd8e6ee, opacity: 0.58, roughness: 0.36 };
    if (/smoke|dark|tint/.test(n)) return { hex: 0x3a4854, opacity: 0.52, roughness: 0.12 };
    if (/crystal|sugar/.test(n)) return { hex: 0xb6e0f2, opacity: 0.40, roughness: 0.08 };
    return { hex: 0xcce4f0, opacity: 0.30, roughness: 0.08 };
  }

  function enhanceGlassMaterial(mat) {
    if (!mat || !isGlassMaterial(mat)) return false;
    const style = inferGlassStyle(mat.name);
    const hasDiffuse = Boolean(mat.map);
    const isWhiteFallback = mat.color && mat.color.r > 0.94 && mat.color.g > 0.94 && mat.color.b > 0.94;
    const hasNamedTint = /amber|honey|gold|yellow|jade|emerald|green|ruby|crimson|rose|red|violet|purple|amethyst|sky|azure|blue|sapphire|pixel|stained|mosaic|frost|smoke|crystal|sugar/i.test(mat.name || "");
    if (isWhiteFallback && (!hasDiffuse || hasNamedTint)) {
      mat.color.setHex(style.hex);
    }
    mat.transparent = true;
    if (!Number.isFinite(mat.opacity) || mat.opacity >= 0.98 || mat.opacity <= 0.01) {
      mat.opacity = hasDiffuse ? Math.min(0.68, style.opacity + 0.14) : style.opacity;
    }
    if (typeof mat.roughness === "number") {
      if (!mat.roughnessMap && mat.roughness >= 0.65) {
        mat.roughness = style.roughness;
      } else {
        mat.roughness = Math.min(mat.roughness, /frost|milk|ice/i.test(mat.name || "") ? 0.42 : 0.24);
      }
    }
    if (typeof mat.metalness === "number" && !mat.metalnessMap) {
      mat.metalness = Math.max(mat.metalness, 0.08);
    }
    if ("envMapIntensity" in mat) mat.envMapIntensity = 1.65;
    mat.side = THREE.DoubleSide;
    mat.depthWrite = false;
    mat.userData = { ...(mat.userData || {}), rsdwGlass: true };
    mat.needsUpdate = true;
    return true;
  }

  function applyRsdwShaderEnhancements(mat, shaderMeta) {
    if (!mat || !shaderMeta || typeof shaderMeta !== "object") return;
    if (mat.userData?.rsdwShaderApplied) return;

    const uvTiling = Array.isArray(shaderMeta.uvTiling) ? shaderMeta.uvTiling : [1, 1];
    const tileU = Number(uvTiling[0]) || 1;
    const tileV = Number(uvTiling[1]) || 1;
    const applyRepeat = (tex) => {
      if (!tex) return;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      if (Math.abs(tileU - 1) > 0.01 || Math.abs(tileV - 1) > 0.01) {
        tex.repeat.set(tileU, tileV);
      }
      tex.needsUpdate = true;
    };
    applyRepeat(mat.map);
    applyRepeat(mat.normalMap);
    applyRepeat(mat.roughnessMap);
    applyRepeat(mat.metalnessMap);
    applyRepeat(mat.aoMap);
    applyRepeat(mat.emissiveMap);

    const tileCm = Number(shaderMeta.tileCm) || 0;
    const useTriplanar = Boolean(shaderMeta.worldAligned && tileCm > 0 && mat.map);
    const residualGain = Math.max(1.0, Math.min(2.5, Number(shaderMeta.residualGain) || 1.0));
    const useGain = residualGain > 1.02;
    const veilArr = Array.isArray(shaderMeta.veilColor) ? shaderMeta.veilColor : null;
    const hasVeil = Boolean(veilArr && (veilArr[0] > 0.002 || veilArr[1] > 0.002 || veilArr[2] > 0.002));

    if (!useTriplanar && !useGain && !hasVeil) return;

    const tileMeters = Math.max(0.15, tileCm / 100.0);
    const cacheKey = `rsdw_sh_${useTriplanar ? "tri" : "uv"}_${useGain ? "g" : ""}_${hasVeil ? "v" : ""}`;
    mat.customProgramCacheKey = () => cacheKey;
    mat.userData = { ...(mat.userData || {}), rsdwShaderApplied: true };

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRsdwTileScale = { value: 1.0 / tileMeters };
      shader.uniforms.uRsdwResidualGain = { value: residualGain };
      shader.uniforms.uRsdwVeilColor = {
        value: hasVeil ? new THREE.Color(veilArr[0], veilArr[1], veilArr[2]) : new THREE.Color(0, 0, 0),
      };

      if (useTriplanar) {
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
varying vec3 vRsdwLocalPos;
varying vec3 vRsdwLocalNormal;`
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
vRsdwLocalPos = position;
vRsdwLocalNormal = normalize(objectNormal);`
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
uniform float uRsdwTileScale;
varying vec3 vRsdwLocalPos;
varying vec3 vRsdwLocalNormal;
vec4 rsdwSampleTriplanar(sampler2D tex, vec3 pos, vec3 nrm, float scale) {
  vec3 w = pow(abs(nrm), vec3(4.0));
  w /= max(w.x + w.y + w.z, 0.0001);
  vec2 uvX = pos.zy * scale;
  vec2 uvY = pos.xz * scale;
  vec2 uvZ = pos.xy * scale;
  return texture2D(tex, uvX) * w.x + texture2D(tex, uvY) * w.y + texture2D(tex, uvZ) * w.z;
}`
          )
          .replace(
            "#include <map_fragment>",
            `#ifdef USE_MAP
  vec4 sampledDiffuseColor = rsdwSampleTriplanar(map, vRsdwLocalPos, normalize(vRsdwLocalNormal), uRsdwTileScale);
  diffuseColor *= sampledDiffuseColor;
#endif
${useGain ? "diffuseColor.rgb = min(diffuseColor.rgb * uRsdwResidualGain, vec3(1.4));" : ""}`
          );
      }

      if (useGain) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <common>",
          `#include <common>
uniform float uRsdwResidualGain;`
        );
        if (!useTriplanar) {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#include <map_fragment>
diffuseColor.rgb = min(diffuseColor.rgb * uRsdwResidualGain, vec3(1.4));`
          );
        }
      }

      if (hasVeil) {
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
uniform vec3 uRsdwVeilColor;`
          )
          .replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
float rsdwFresnel = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.8);
totalEmissiveRadiance += uRsdwVeilColor * (0.28 + rsdwFresnel * 0.95);`
          );
      }
    };
    mat.needsUpdate = true;
  }

  function normalizeModdedMaterial(mat, kitId = "") {
    if (!mat) return mat;
    const maxAniso = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.aoMap, mat.emissiveMap]) {
      if (!tex) continue;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = maxAniso;
      tex.generateMipmaps = true;
    }
    if (mat.map) mat.map.colorSpace = THREE.SRGBColorSpace;
    if (mat.emissiveMap) mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;

    const glassUpgraded = enhanceGlassMaterial(mat);
    const shaderMeta = mat.userData?.rsdwShader || null;

    if (!glassUpgraded) {
      if (mat.transparent && mat.opacity >= 0.99 && !mat.alphaMap && mat.alphaTest === 0) {
        mat.transparent = false;
      }
      if (mat.opacity === 0) mat.opacity = 1;
      // Untextured pure-white fallback materials look washed out; infer a natural shade from material name if possible
      if (!mat.map && mat.color && mat.color.r > 0.96 && mat.color.g > 0.96 && mat.color.b > 0.96) {
        const n = String(mat.name || "").toLowerCase();
        if (/molasses|ginger|biscuit|cocoa|chocolate|brown|oak|bark|wood|timber|cedar|walnut/.test(n)) {
          mat.color.setHex(/cocoa|burnt|dark/.test(n) ? 0x4b2e1e : /spice|toasted|honey/.test(n) ? 0x9c6234 : 0x7b4827);
        } else if (/cherry|berry|crimson|ruby|red|candy/.test(n)) {
          mat.color.setHex(0x9e2a2b);
        } else if (/spruce|pine|mint|holly|ivy|moss|leaf|foliage|green/.test(n)) {
          mat.color.setHex(/mint/.test(n) ? 0x6ea88b : 0x2f5a38);
        } else if (/honey|gold|amber|caramel|butter/.test(n)) {
          mat.color.setHex(0xc88d3a);
        } else if (/icing|cream|frost|snow|glace|sugar|pearl/.test(n)) {
          mat.color.setHex(0xdfd9ce);
        } else if (/azure|blue/.test(n)) {
          mat.color.setHex(0x6e9ec2);
        } else {
          mat.color.setHex(0x8e8a82);
        }
        if (typeof mat.roughness === "number") mat.roughness = Math.max(mat.roughness, 0.78);
      }
      if (shaderMeta) applyRsdwShaderEnhancements(mat, shaderMeta);
      mat.needsUpdate = true;
    }

    // Deduplicate identical untextured materials within the same mod kit to cut shader/state switches
    if (!shaderMeta && !mat.map && !mat.normalMap && !mat.roughnessMap && !mat.metalnessMap && !mat.emissiveMap && !mat.aoMap && !mat.alphaMap) {
      const key = [
        kitId || "mod",
        mat.type || "mat",
        mat.color?.getHexString?.() || "ffffff",
        Math.round((mat.roughness ?? 1) * 100),
        Math.round((mat.metalness ?? 0) * 100),
        mat.emissive?.getHexString?.() || "000000",
        Math.round((mat.emissiveIntensity ?? 1) * 100),
        mat.transparent ? `t${Math.round((mat.opacity ?? 1) * 100)}` : "o",
        mat.depthWrite === false ? "ndw" : "dw",
        mat.side ?? THREE.FrontSide,
      ].join("|");
      const shared = modSharedMaterialCache.get(key);
      if (shared) {
        mat.dispose?.();
        return shared;
      }
      modSharedMaterialCache.set(key, mat);
    }
    return mat;
  }

  function optimizeModdedStaticMeshes(root) {
    root.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const groupsByMat = new Map();
    const mergeableMeshes = [];
    let hasSkinnedOrMorph = false;

    root.traverse((obj) => {
      if (obj.isSkinnedMesh) {
        hasSkinnedOrMorph = true;
        return;
      }
      if (!obj.isMesh || !obj.geometry || !obj.material) return;
      if (Array.isArray(obj.material)) return;
      if (obj.morphTargetInfluences?.length) {
        hasSkinnedOrMorph = true;
        return;
      }
      mergeableMeshes.push(obj);
      const bucket = groupsByMat.get(obj.material) || [];
      bucket.push(obj);
      groupsByMat.set(obj.material, bucket);
    });

    if (hasSkinnedOrMorph || mergeableMeshes.length < 2) return;
    let canMergeAny = false;
    for (const bucket of groupsByMat.values()) {
      if (bucket.length >= 2) {
        canMergeAny = true;
        break;
      }
    }
    if (!canMergeAny) return;

    const mergedGroup = new THREE.Group();
    mergedGroup.name = root.name || "optimized_mod";
    const localMatrix = new THREE.Matrix4();

    for (const [mat, bucket] of groupsByMat.entries()) {
      if (bucket.length === 1) {
        const single = bucket[0];
        const geo = single.geometry.clone();
        localMatrix.copy(invRoot).multiply(single.matrixWorld);
        geo.applyMatrix4(localMatrix);
        if (!geo.attributes.normal) geo.computeVertexNormals();
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = single.name;
        mesh.frustumCulled = false;
        mergedGroup.add(mesh);
        continue;
      }

      try {
        const prepared = [];
        let commonAttrs = null;
        for (const m of bucket) {
          let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
          localMatrix.copy(invRoot).multiply(m.matrixWorld);
          g.applyMatrix4(localMatrix);
          if (!g.attributes.normal) g.computeVertexNormals();
          const names = new Set(Object.keys(g.attributes));
          if (!commonAttrs) commonAttrs = names;
          else {
            for (const a of Array.from(commonAttrs)) {
              if (!names.has(a)) commonAttrs.delete(a);
            }
          }
          prepared.push(g);
        }
        // Keep only attributes present across every geometry in this material bucket
        for (const g of prepared) {
          for (const attr of Object.keys(g.attributes)) {
            if (!commonAttrs.has(attr)) g.deleteAttribute(attr);
          }
        }
        const merged = mergeGeometries(prepared, false);
        for (const g of prepared) g.dispose();
        if (!merged) throw new Error("mergeGeometries returned null");
        merged.computeBoundingBox();
        merged.computeBoundingSphere();
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = `${mat.name || "material"}_merged`;
        mesh.frustumCulled = false;
        if (mat?.transparent) mesh.renderOrder = 2;
        mergedGroup.add(mesh);
      } catch {
        // Fallback: keep unmerged clones for this bucket
        for (const m of bucket) {
          const geo = m.geometry.clone();
          localMatrix.copy(invRoot).multiply(m.matrixWorld);
          geo.applyMatrix4(localMatrix);
          geo.computeBoundingBox();
          geo.computeBoundingSphere();
          const mesh = new THREE.Mesh(geo, mat);
          mesh.frustumCulled = false;
          if (mat?.transparent) mesh.renderOrder = 2;
          mergedGroup.add(mesh);
        }
      }
    }

    // Replace original children only if we merged every mesh cleanly
    if (mergedGroup.children.length > 0 && mergedGroup.children.length < mergeableMeshes.length) {
      for (const m of mergeableMeshes) {
        m.removeFromParent();
      }
      root.add(mergedGroup);
    }
  }

  function enhanceGlassVisualRoot(root) {
    root.traverse((obj) => {
      if (!obj.isMesh && !obj.isSkinnedMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      let hasTransparent = false;
      for (const m of mats) {
        if (!m) continue;
        if (enhanceGlassMaterial(m) || m.transparent) hasTransparent = true;
      }
      if (hasTransparent) obj.renderOrder = Math.max(obj.renderOrder || 0, 2);
    });
  }

  function normalizeModdedVisualRoot(root, target = null) {
    const kitId = target?.mod_kit_id || "";
    root.traverse((obj) => {
      if (!obj.isMesh && !obj.isSkinnedMesh) return;
      obj.frustumCulled = false;
      if (obj.geometry) {
        if (!obj.geometry.attributes.normal) {
          obj.geometry.computeVertexNormals();
        }
        obj.geometry.computeBoundingBox();
        obj.geometry.computeBoundingSphere();
      }
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => normalizeModdedMaterial(m, kitId));
        if (obj.material.some((m) => m?.transparent)) obj.renderOrder = 2;
      } else if (obj.material) {
        obj.material = normalizeModdedMaterial(obj.material, kitId);
        if (obj.material?.transparent) obj.renderOrder = 2;
      }
    });
    optimizeModdedStaticMeshes(root);
  }

  async function buildVisualTemplate(target) {
    const assetRoot = new THREE.Group();
    assetRoot.name = target.asset_stem || target.target_id;
    if (!target.components.length) {
      const geometry = new THREE.BoxGeometry(0.5, 0.5, 0.5);
      const material = new THREE.MeshStandardMaterial({ color: 0xb45f31, roughness: 0.75 });
      assetRoot.add(new THREE.Mesh(geometry, material));
      return assetRoot;
    }
    const jobs = target.components.map(async (component) => {
      const gltf = await loadGltf(componentAssetKey(component));
      const clone = cloneScene(gltf.scene);
      if (target.is_modded) normalizeModdedVisualRoot(clone, target);
      else enhanceGlassVisualRoot(clone);
      const componentRoot = new THREE.Group();
      componentRoot.name = component.name || "component";
      componentRoot.add(clone);
      const matrix = componentTransformToThreeMatrix4(component.transform || {}, {
        flipPitchRoll: target.asset_kind === "building_piece",
      });
      componentRoot.matrixAutoUpdate = true;
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      matrix.decompose(position, quaternion, scale);
      componentRoot.position.copy(position);
      componentRoot.quaternion.copy(quaternion);
      componentRoot.scale.copy(scale);
      return componentRoot;
    });
    const children = await Promise.all(jobs);
    for (const child of children) assetRoot.add(child);
    return assetRoot;
  }

  async function visualTemplateForTarget(target) {
    const key = targetCacheKey(target);
    if (!targetVisualTemplateCache.has(key)) {
      const promise = buildVisualTemplate(target).then(async (template) => {
        template.updateMatrixWorld(true);
        if (!PERFORMANCE_LEGACY) await prepareStaticPoses(template);
        targetVisualResolvedCache.set(key, template);
        return template;
      }).catch(error => { targetVisualTemplateCache.delete(key); throw error; });
      targetVisualTemplateCache.set(key, promise);
    }
    return targetVisualTemplateCache.get(key);
  }

  function resolvedVisualTemplateForTarget(target) {
    return targetVisualResolvedCache.get(targetCacheKey(target)) || null;
  }

  function cloneResolvedVisualGroup(target) {
    const template = resolvedVisualTemplateForTarget(target);
    if (!template) return null;
    const visual = cloneScene(template);
    if (!PERFORMANCE_LEGACY) prepareEditablePoseRaycasts(template, visual);
    visual.name = target.asset_stem || target.target_id;
    setObjectSolidView(visual, solidViewEnabled);
    return visual;
  }

  async function buildVisualGroup(target) {
    await visualTemplateForTarget(target);
    return cloneResolvedVisualGroup(target);
  }

  function instanceTemplateForTarget(target) {
    const key = targetCacheKey(target);
    if (targetInstanceTemplateCache.has(key)) return targetInstanceTemplateCache.get(key);
    const template = resolvedVisualTemplateForTarget(target);
    if (!template) return null;
    template.updateMatrixWorld(true);
    const descriptors = [];
    const bounds = new THREE.Box3();
    let eligible = true;
    let hasSkeleton = false, hasTransparency = false;
    template.traverse((obj) => {
      if (obj.isSkinnedMesh) hasSkeleton = true;
      if (obj.isSkinnedMesh && !staticPoseGeometry(obj)) {
        eligible = false;
        return;
      }
      if (!obj.isMesh || !obj.geometry || !obj.material) return;
      if ([obj.material].flat().some(material => material.transparent)) hasTransparency = true;
      obj.updateMatrixWorld(true);
      descriptors.push({
        geometry: staticPoseGeometry(obj) || obj.geometry,
        material: obj.material,
        localMatrix: obj.matrixWorld.clone(),
      });
      const meshBounds = new THREE.Box3().setFromObject(obj);
      if (!meshBounds.isEmpty()) bounds.union(meshBounds);
    });
    const instanceTemplate = {
      key,
      // Previously unbatched transparent skeletons must keep per-object sorting.
      eligible: eligible && !(hasSkeleton && hasTransparency) && descriptors.length > 0 && !bounds.isEmpty(),
      descriptors,
      bounds,
    };
    targetInstanceTemplateCache.set(key, instanceTemplate);
    return instanceTemplate;
  }

  function placementRootMatrix(placement, offset = viewOffset, out) {
    return ueTransformToThreeMatrix4(placement.state, offset, out);
  }

  function instancingEligibleForPlacement(placement) {
    const instanceTemplate = instanceTemplateForTarget(placement.target);
    return Boolean(instanceTemplate?.eligible);
  }

  function makeInstanceStore(root, offset = null) {
    return createInstanceStore({ root, templateForTarget: instanceTemplateForTarget,
      matrixForPlacement: (p,out) => placementRootMatrix(p, offset || viewOffset,out),
      isVisible: placementVisualRenderable, prepareMesh: mesh => setMeshSolidView(mesh, solidViewEnabled),
      cellCm: INSTANCE_CELL_CM, legacy: PERFORMANCE_LEGACY });
  }

  function addPlacementToInstanceBatch(placement) {
    ensurePlacementVisualState(placement);
    if (!instanceStore.add(placement)) return false;
    syncInstanceStatsDataset();
    return true;
  }

  function removePlacementFromInstanceBatch(placement) {
    if (!instanceStore.remove(placement)) return false;
    syncInstanceStatsDataset();
    return true;
  }

  function updateInstancePlacementTransform(placement) {
    instanceStore.update(placement);
  }

  function instanceBatchMeshesForPlacements(candidates) {
    return instanceStore.candidates(candidates);
  }

  function placementIdFromInstanceHit(hit) {
    return instanceStore.hitId(hit);
  }

  function instanceStats() {
    return { ...instanceStore.stats(), promoted: promotedPlacementIds.size };
  }

  function syncInstanceStatsDataset() {
    if (!els.stage || instanceStatsPending) return;
    instanceStatsPending = true;
    requestAnimationFrame(() => {
      instanceStatsPending = false;
      const stats = instanceStats();
      els.stage.dataset.instanceBatches = String(stats.batches);
      els.stage.dataset.instanceMeshes = String(stats.meshes);
      els.stage.dataset.instancePlacements = String(stats.instances);
      els.stage.dataset.promotedPlacements = String(stats.promoted);
    });
  }

  const ASSET_PAGE_SIZE = 20;
  let currentAssetPage = 0;

  function resetVisibleAssetResults() {
    currentAssetPage = 0;
    visibleAssetResultCount = ASSET_PAGE_SIZE;
  }

  function updateAssetPaginationFooter(totalCount, pageIndex, totalPages, shownStart, shownEnd) {
    if (!els.assetResultsFooter) return;
    els.assetResultsFooter.hidden = totalCount <= ASSET_PAGE_SIZE;
    if (totalCount <= ASSET_PAGE_SIZE) {
      els.assetResultsFooter.innerHTML = "";
      return;
    }
    els.assetResultsFooter.innerHTML = `
      <div class="asset-pagination">
        <button type="button" class="asset-page-btn" id="asset-page-prev" ${pageIndex <= 0 ? "disabled" : ""} title="Previous 20 assets">← Prev</button>
        <span class="asset-page-info">Page <strong>${pageIndex + 1}</strong> / ${totalPages} <span class="asset-page-range">(${shownStart}–${shownEnd})</span></span>
        <button type="button" class="asset-page-btn" id="asset-page-next" ${pageIndex >= totalPages - 1 ? "disabled" : ""} title="Next 20 assets">Next →</button>
      </div>
    `;
    els.assetResultsFooter.querySelector("#asset-page-prev")?.addEventListener("click", () => {
      if (currentAssetPage > 0) {
        currentAssetPage -= 1;
        renderAssets();
        els.assetList.scrollTop = 0;
      }
    });
    els.assetResultsFooter.querySelector("#asset-page-next")?.addEventListener("click", () => {
      if (currentAssetPage < totalPages - 1) {
        currentAssetPage += 1;
        renderAssets();
        els.assetList.scrollTop = 0;
      }
    });
  }

  function loadMoreAssets() {
    currentAssetPage += 1;
    renderAssets();
  }

  let assetCatalogRevision = 1;
  let assetFilterCache = { key: "", scored: [] };
  let favoritesRenderSig = "";
  let pendingPlacedListRaf = 0;
  let eyedropperActive = false;

  function invalidateAssetFilterCache() {
    assetCatalogRevision += 1;
    assetFilterCache.key = "";
    favoritesRenderSig = "";
  }

  function schedulePlacedListRender() {
    if (pendingPlacedListRaf) return;
    pendingPlacedListRaf = window.requestAnimationFrame(() => {
      pendingPlacedListRaf = 0;
      renderPlacedList();
    });
  }

  function renderAssets() {
    normalizeActiveCategory();
    const query = els.assetSearch.value.trim().toLowerCase();
    const cacheKey = `${assetCatalogRevision}|${activeKind}|${modOnlyFilter ? 1 : 0}|${activeCategoryPath}|${query}`;
    let scored;
    if (assetFilterCache.key === cacheKey) {
      scored = assetFilterCache.scored;
    } else {
      const kindTargets = index.targets.filter(
        (target) => target.asset_kind === activeKind && (!modOnlyFilter || Boolean(target.is_modded))
      );
      const scopedTargets = kindTargets.filter(targetMatchesActiveCategory);
      scored = scopedTargets
        .map((target) => ({ target, score: targetSearchScore(target, query) }))
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score || a.target.display_name.localeCompare(b.target.display_name));
      assetFilterCache = { key: cacheKey, scored };
    }

    const totalPages = Math.max(1, Math.ceil(scored.length / ASSET_PAGE_SIZE));
    if (currentAssetPage >= totalPages) currentAssetPage = totalPages - 1;
    if (currentAssetPage < 0) currentAssetPage = 0;
    const startIdx = currentAssetPage * ASSET_PAGE_SIZE;
    const visible = scored.slice(startIdx, startIdx + ASSET_PAGE_SIZE);

    els.assetList.textContent = "";
    const frag = document.createDocumentFragment();
    for (const row of visible) {
      frag.appendChild(createAssetRow(row.target));
    }
    els.assetList.appendChild(frag);
    updateAssetPaginationFooter(
      scored.length,
      currentAssetPage,
      totalPages,
      scored.length ? startIdx + 1 : 0,
      startIdx + visible.length
    );
    renderFavorites();
    const categorySuffix = activeCategoryPath ? ` in ${activeCategoryLabel()}` : "";
    const visibleText = scored.length > ASSET_PAGE_SIZE
      ? `${startIdx + 1}–${startIdx + visible.length} of ${scored.length.toLocaleString()}`
      : `${scored.length.toLocaleString()}`;
    els.assetStatus.textContent = `${visibleText} ${kindPluralLabel(activeKind)}${categorySuffix}`;
  }

  function createAssetRow(target) {
    const row = document.createElement("div");
    row.className = `asset-row${target.target_id === selectedTargetId ? " is-active" : ""}${target.is_modded ? " is-modded" : ""}`;
    row.dataset.targetId = target.target_id;
    row.draggable = false;
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `${target.display_name} ${target.catalog_path}`);
    row.innerHTML = `
      <span class="asset-thumb" aria-hidden="true"></span>
      <span class="asset-copy">
        <span class="asset-name"></span>
        <span class="asset-path"></span>
      </span>
      <button class="asset-favorite" type="button"></button>
      <span class="asset-kind"></span>
    `;
    renderAssetThumb(row.querySelector(".asset-thumb"), target);
    row.querySelector(".asset-name").textContent = target.display_name;
    row.querySelector(".asset-path").textContent = target.catalog_path;
    const kindEl = row.querySelector(".asset-kind");
    kindEl.textContent = target.is_modded ? "MOD" : kindLabel(target.asset_kind);
    if (target.is_modded) {
      kindEl.classList.add("is-mod-badge");
      if (target.mod_nexus_url || target.mod_nexus_picture_url) {
        const nxBadge = document.createElement("button");
        nxBadge.type = "button";
        nxBadge.className = "asset-nexus-badge";
        nxBadge.title = `Open ${target.mod_nexus_name || target.mod_kit_name || "Mod"} on Nexus Mods${target.mod_nexus_id ? ` (#${target.mod_nexus_id})` : ""}`;
        if (target.mod_nexus_picture_url) {
          const img = document.createElement("img");
          img.src = target.mod_nexus_picture_url;
          img.alt = "Nexus";
          img.loading = "lazy";
          nxBadge.appendChild(img);
        } else {
          nxBadge.textContent = "N";
        }
        nxBadge.addEventListener("pointerdown", (e) => e.stopPropagation());
        nxBadge.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (target.mod_nexus_url) window.rsdwDesktop?.openExternalUrl?.(target.mod_nexus_url);
        });
        const thumbEl = row.querySelector(".asset-thumb");
        if (thumbEl) thumbEl.appendChild(nxBadge);
      }
      if (isDesktopOfflineHost()) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "asset-edit-mod";
        editBtn.title = "Edit modded piece metadata & snaps";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
        editBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          window.__RSDW_DESKTOP_UI__?.openPieceEditor(target);
        });
        row.insertBefore(editBtn, kindEl);
      }
    }
    wireFavoriteButton(row.querySelector(".asset-favorite"), target);
    row.addEventListener("pointerdown", (event) => startAssetPointer(event, target));
    row.addEventListener("contextmenu", (event) => openAssetContextMenu(event, target));
    row.addEventListener("keydown", (event) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      toggleFavorite(target.target_id);
    });
    return row;
  }

  function renderFavorites() {
    const favorites = Array.from(favoriteTargetIds)
      .map((id) => targetLookup.byId.get(id))
      .filter((target) => target && target.asset_kind === activeKind);
    const sig = `${assetCatalogRevision}|${activeKind}|${selectedTargetId}|${favorites.map((t) => t.target_id).join(",")}`;
    if (sig === favoritesRenderSig) return;
    favoritesRenderSig = sig;
    els.favoriteStrip.textContent = "";
    if (!favorites.length) {
      const empty = document.createElement("span");
      empty.className = "favorite-empty";
      empty.textContent = "No favorites yet";
      els.favoriteStrip.appendChild(empty);
      return;
    }
    for (const target of favorites) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `favorite-tile${target.target_id === selectedTargetId ? " is-active" : ""}`;
      button.dataset.targetId = target.target_id;
      button.draggable = false;
      button.title = target.display_name;
      button.setAttribute("aria-label", target.display_name);
      const thumb = document.createElement("span");
      thumb.className = "asset-thumb";
      thumb.setAttribute("aria-hidden", "true");
      renderAssetThumb(thumb, target);
      button.appendChild(thumb);
      button.addEventListener("pointerdown", (event) => startAssetPointer(event, target));
      button.addEventListener("contextmenu", (event) => openAssetContextMenu(event, target));
      els.favoriteStrip.appendChild(button);
    }
  }

  function loadAssetViewMode() {
    try {
      assetViewMode = window.localStorage.getItem(ASSET_VIEW_STORAGE_KEY) === "grid" ? "grid" : "list";
    } catch {
      assetViewMode = "list";
    }
    syncAssetViewMode();
  }

  function saveAssetViewMode() {
    try {
      window.localStorage.setItem(ASSET_VIEW_STORAGE_KEY, assetViewMode);
    } catch {
      // The toggle still works for the current page lifetime.
    }
  }

  function syncAssetViewMode() {
    const isGrid = assetViewMode === "grid";
    els.assetList?.classList.toggle("is-grid", isGrid);
    if (!els.assetViewToggle) return;
    els.assetViewToggle.textContent = isGrid ? "Horizontal" : "Placard";
    els.assetViewToggle.setAttribute("aria-pressed", String(isGrid));
    els.assetViewToggle.title = isGrid ? "Switch to Horizontal list style" : "Switch to Placard card style";
  }

  function toggleAssetViewMode() {
    assetViewMode = assetViewMode === "grid" ? "list" : "grid";
    saveAssetViewMode();
    syncAssetViewMode();
    showViewportNotice(assetViewMode === "grid" ? "Assets: Placard Style" : "Assets: Horizontal Style");
  }

  function createCategoryButton(node, isActive, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `category-button${isActive ? " is-active" : ""}`;
    button.setAttribute("aria-pressed", String(isActive));
    button.title = `${node.label} (${Number(node.count || 0).toLocaleString()})`;
    button.setAttribute("aria-label", `${node.label}, ${Number(node.count || 0).toLocaleString()} assets`);

    const label = document.createElement("span");
    label.className = "category-button-label";
    label.textContent = node.label;
    const count = document.createElement("span");
    count.className = "category-button-count";
    count.textContent = Number(node.count || 0).toLocaleString();
    button.append(label, count);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function renderCategoryButtons() {
    if (!els.assetCategoryPrimary || !els.assetCategoryChildren) return;
    normalizeActiveCategory();
    const tree = categoryTreeForKind();
    const nodes = tree.nodes || [];
    const activeParts = categoryPathParts(activeCategoryPath);

    els.assetCategoryPrimary.textContent = "";
    const allNode = {
      label: "All",
      path: "",
      count: index.targets.filter((target) => target.asset_kind === activeKind).length,
    };
    els.assetCategoryPrimary.appendChild(createCategoryButton(allNode, !activeCategoryPath, () => {
      activeCategoryPath = "";
      resetVisibleAssetResults();
      renderCategoryButtons();
      renderAssets();
    }));
    for (const node of nodes) {
      const isActive = activeParts[0] === node.label;
      els.assetCategoryPrimary.appendChild(createCategoryButton(node, isActive, () => {
        activeCategoryPath = node.path || node.label || "";
        resetVisibleAssetResults();
        renderCategoryButtons();
        renderAssets();
      }));
    }

    els.assetCategoryChildren.textContent = "";
    let currentNodes = nodes;
    for (let depth = 0; depth < activeParts.length; depth += 1) {
      const selected = currentNodes.find((node) => node.label === activeParts[depth]);
      if (!selected || !selected.children?.length) break;
      const selectedChild = activeParts[depth + 1] || "";
      const row = document.createElement("div");
      row.className = "category-button-row category-button-row--child";
      for (const child of selected.children) {
        row.appendChild(createCategoryButton(child, selectedChild === child.label, () => {
          activeCategoryPath = child.path || child.label || "";
          resetVisibleAssetResults();
          renderCategoryButtons();
          renderAssets();
        }));
      }
      els.assetCategoryChildren.appendChild(row);
      currentNodes = selected.children;
    }
  }

  function renderAssetThumb(thumb, target) {
    thumb.textContent = "";
    thumb.classList.remove("is-generated");
    if (target.mod_icon_url) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.draggable = false;
      img.alt = "";
      img.src = `${target.mod_icon_url}?rev=${modCatalogRevision}`;
      thumb.appendChild(img);
      return;
    }
    if (target.icon_path) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.draggable = false;
      img.alt = "";
      img.src = iconUrl(target.icon_path);
      thumb.appendChild(img);
      return;
    }
    if (target.web_preview_path) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.draggable = false;
      img.alt = "";
      img.src = siteAssetUrl(target.web_preview_path);
      thumb.appendChild(img);
      return;
    }
    thumb.classList.add("is-generated");
    thumb.textContent = kindLabel(target.asset_kind);
  }

  function wireFavoriteButton(button, target) {
    const isFavorite = favoriteTargetIds.has(target.target_id);
    button.classList.toggle("is-favorite", isFavorite);
    button.innerHTML = isFavorite ? "&#9733;" : "&#9734;";
    button.title = isFavorite ? "Unfavorite" : "Favorite";
    button.setAttribute("aria-label", `${isFavorite ? "Unfavorite" : "Favorite"} ${target.display_name}`);
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleFavorite(target.target_id);
    });
  }

  function loadFavorites() {
    try {
      const ids = JSON.parse(window.localStorage.getItem(FAVORITES_STORAGE_KEY) || "[]");
      favoriteTargetIds = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : []);
    } catch {
      favoriteTargetIds = new Set();
    }
  }

  function saveFavorites() {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(favoriteTargetIds)));
  }

  function pruneFavorites() {
    favoriteTargetIds = new Set(Array.from(favoriteTargetIds).filter((id) => targetLookup.byId.has(id)));
    saveFavorites();
  }

  function toggleFavorite(targetId) {
    if (!targetLookup.byId.has(targetId)) return;
    if (favoriteTargetIds.has(targetId)) favoriteTargetIds.delete(targetId);
    else favoriteTargetIds.add(targetId);
    saveFavorites();
    renderAssets();
  }

  function openAssetContextMenu(event, target) {
    event.preventDefault();
    event.stopPropagation();
    const doc = event.target?.ownerDocument || document;
    const win = doc.defaultView || window;
    closeAssetContextMenu(doc);
    const menu = doc.createElement("div");
    menu.className = "asset-context-menu";
    menu.setAttribute("role", "menu");
    const action = doc.createElement("button");
    action.type = "button";
    action.setAttribute("role", "menuitem");
    action.textContent = favoriteTargetIds.has(target.target_id) ? "Unfavorite" : "Favorite";
    action.addEventListener("click", () => {
      toggleFavorite(target.target_id);
      closeAssetContextMenu(doc);
    });
    menu.appendChild(action);
    doc.body.appendChild(menu);
    const x = Math.min(event.clientX, win.innerWidth - menu.offsetWidth - 8);
    const y = Math.min(event.clientY, win.innerHeight - menu.offsetHeight - 8);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;
    win.addEventListener("click", () => closeAssetContextMenu(doc), { once: true });
  }

  function closeAssetContextMenu(doc = document) {
    document.querySelectorAll(".asset-context-menu").forEach((menu) => menu.remove());
    if (doc && doc !== document) {
      doc.querySelectorAll(".asset-context-menu").forEach((menu) => menu.remove());
    }
  }

  function beginExternalClickPlacement(target) {
    if (worldWorkspace?.isMap()) {
      showViewportNotice("Choose a world location or Return to Build");
      return false;
    }
    if (dragSession) endDragPlacement();
    clearActiveGizmo();
    selectedTargetId = target.target_id;
    syncSelectedAssetRowHighlight();
    cachedStageRect = renderer?.domElement?.getBoundingClientRect() || null;
    const token = Symbol("external-place");
    const baseState = {
      x: 0,
      y: 0,
      z: Number(freePlaneZCm) || 0,
      pitch: 0,
      yaw: 0,
      roll: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
    };
    dragSession = {
      token,
      pointerId: null,
      target,
      ghost: null,
      state: { ...baseState },
      baseState: { ...baseState },
      yawOffset: 0,
      zOffset: 0,
      rotateStepIndex: 0,
      templateState: null,
      metadata: {},
      sourcePlacementId: "",
      moveExisting: false,
      clickToPlace: true,
      canDrop: false,
      snapped: false,
    };
    document.body.classList.add("is-dragging-asset");
    els.stage.classList.add("is-drag-target", "is-drop-ready");
    disablePreviewZoom();
    renderPreviewRotationStatus(`${target.display_name} armed — move into 3D viewport & left click to place (Wheel rotates, Esc cancels)`);
    renderControlsHud();
    buildDragGhost(target, token);
    window.addEventListener("pointermove", onClickPreviewPointerMove);
    window.addEventListener("wheel", onPreviewWheel, { passive: false });
    window.focus?.();
    markRenderActive?.(2500);
    return true;
  }

  function startAssetPointer(event, target) {
    if (dragSession?.buildImport) return;
    if (worldWorkspace?.isMap()) { showViewportNotice("Choose a world location or Return to Build"); return; }
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    if (event.view && event.view !== window) {
      beginExternalClickPlacement(target);
      return;
    }
    dragCandidate = {
      target,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    window.addEventListener("pointermove", onAssetPointerMove);
    window.addEventListener("pointerup", onAssetPointerUp);
    window.addEventListener("pointercancel", onAssetPointerCancel);
  }

  function syncSelectedAssetRowHighlight() {
    if (!els.assetList) return;
    for (const row of els.assetList.querySelectorAll(".asset-row.is-active")) {
      if (row.dataset.targetId !== selectedTargetId) row.classList.remove("is-active");
    }
    if (selectedTargetId) {
      const activeRow = els.assetList.querySelector(`.asset-row[data-target-id="${CSS.escape(selectedTargetId)}"]`);
      if (activeRow) activeRow.classList.add("is-active");
    }
    if (els.favoriteStrip) {
      for (const tile of els.favoriteStrip.querySelectorAll(".favorite-tile")) {
        tile.classList.toggle("is-active", tile.dataset.targetId === selectedTargetId);
      }
    }
  }

  function scheduleDragPlacementUpdate(event) {
    dragPendingEvent = { clientX: event.clientX, clientY: event.clientY };
    if (dragRafHandle) return;
    dragRafHandle = requestAnimationFrame(() => {
      dragRafHandle = 0;
      const ev = dragPendingEvent;
      dragPendingEvent = null;
      if (ev && dragSession) updateDragPlacement(ev);
    });
  }

  function flushPendingDragUpdate() {
    if (dragRafHandle) {
      cancelAnimationFrame(dragRafHandle);
      dragRafHandle = 0;
    }
    const ev = dragPendingEvent;
    dragPendingEvent = null;
    if (ev && dragSession) updateDragPlacement(ev);
  }

  function onAssetPointerMove(event) {
    if (dragSession) {
      scheduleDragPlacementUpdate(event);
      return;
    }
    if (!dragCandidate || event.pointerId !== dragCandidate.pointerId) return;
    const dx = event.clientX - dragCandidate.startX;
    const dy = event.clientY - dragCandidate.startY;
    if (Math.hypot(dx, dy) < DRAG_START_DISTANCE_PX) return;
    beginDragPlacement(dragCandidate.target, event);
  }

  function onAssetPointerUp(event) {
    if (dragSession && event.pointerId === dragSession.pointerId) {
      flushPendingDragUpdate();
      const session = dragSession;
      const state = session.state ? { ...session.state } : null;
      const canDrop = Boolean(session.canDrop && state);
      endDragPlacement();
      if (canDrop) {
        pushUndoSnapshot();
        const isCached = Boolean(resolvedVisualTemplateForTarget(session.target));
        if (!isCached) setLoading(true);
        (async () => {
          try {
            await commitDragSessionPlacement(session, state);
            markRenderActive(600);
          } catch (error) {
            console.error(error);
            els.assetStatus.textContent = `Load failed: ${error.message}`;
          } finally {
            if (!isCached) setLoading(false);
          }
        })();
      }
      return;
    }
    // Single-click on an asset row smoothly arms Click-to-Place (with Chain Build!) so users never have to drag 40 times!
    const clickedTarget = dragCandidate?.target || null;
    clearDragCandidate();
    if (clickedTarget && event.button === 0 && !worldWorkspace?.isMap()) {
      beginExternalClickPlacement(clickedTarget);
    }
  }

  function onAssetPointerCancel() {
    if (dragSession) {
      endDragPlacement();
    } else {
      clearDragCandidate();
    }
  }

  function beginDragPlacement(target, event) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const pointerId = dragCandidate?.pointerId ?? event.pointerId;
    dragCandidate = null;
    clearActiveGizmo();
    selectedTargetId = target.target_id;
    syncSelectedAssetRowHighlight();
    cachedStageRect = renderer?.domElement?.getBoundingClientRect() || null;
    const token = Symbol("drag");
    dragSession = {
      token,
      pointerId,
      target,
      ghost: null,
      state: null,
      baseState: null,
      yawOffset: 0,
      zOffset: 0,
      rotateStepIndex: 0,
      templateState: null,
      metadata: {},
      sourcePlacementId: "",
      moveExisting: false,
      clickToPlace: false,
      canDrop: false,
      snapped: false,
    };
    document.body.classList.add("is-dragging-asset");
    els.stage.classList.add("is-drag-target");
    disablePreviewZoom();
    renderControlsHud();
    window.addEventListener("wheel", onPreviewWheel, { passive: false });
    updateDragPlacement(event);
    buildDragGhost(target, token);
  }

  function beginSmartDuplicatePlacement() {
    if (worldWorkspace?.isMap()) { showViewportNotice("Return to Build to place objects"); return false; }
    const placement = selectedPlacement();
    if (!placement || dragSession) return false;
    clearActiveGizmo();
    const metadata = { ...placement.metadata };
    delete metadata.piece_id;
    const token = Symbol("smart-duplicate");
    dragSession = {
      token,
      pointerId: null,
      target: placement.target,
      ghost: null,
      state: { ...placement.state },
      baseState: { ...placement.state },
      yawOffset: normalizeYaw(placement.state.yaw || 0),
      zOffset: 0,
      rotateStepIndex: 0,
      templateState: { ...placement.state },
      metadata,
      uiCollectionId: placement.uiCollectionId,
      sourcePlacementId: "",
      moveExisting: false,
      clickToPlace: true,
      canDrop: true,
      snapped: false,
    };
    selectedTargetId = placement.target.target_id;
    syncSelectedAssetRowHighlight();
    cachedStageRect = renderer?.domElement?.getBoundingClientRect() || null;
    document.body.classList.add("is-dragging-asset");
    els.stage.classList.add("is-drag-target", "is-drop-ready");
    disablePreviewZoom();
    renderPreviewRotationStatus("Move preview, wheel rotates, R changes step, left click places");
    renderControlsHud();
    buildDragGhost(placement.target, token);
    window.addEventListener("pointermove", onClickPreviewPointerMove);
    window.addEventListener("wheel", onPreviewWheel, { passive: false });
    return true;
  }

  function beginMovePreviewPlacement(placement, event) {
    if (!placement || dragSession) return false;
    clearActiveGizmo();
    const pointerId = event.pointerId;
    const token = Symbol("move-preview");
    dragSession = {
      token,
      pointerId,
      target: placement.target,
      ghost: null,
      state: { ...placement.state },
      baseState: { ...placement.state },
      yawOffset: normalizeYaw(placement.state.yaw || 0),
      zOffset: 0,
      rotateStepIndex: 0,
      templateState: { ...placement.state },
      metadata: { ...placement.metadata },
      sourcePlacementId: placement.id,
      moveExisting: true,
      clickToPlace: false,
      canDrop: true,
      snapped: false,
    };
    setVisualVisible(placement, false);
    const helper = selectionBoxes.get(placement.id);
    if (helper) helper.visible = false;
    selectedTargetId = placement.target.target_id;
    syncSelectedAssetRowHighlight();
    cachedStageRect = renderer?.domElement?.getBoundingClientRect() || null;
    document.body.classList.add("is-dragging-asset");
    els.stage.classList.add("is-drag-target", "is-drop-ready");
    disablePreviewZoom();
    renderControlsHud();
    window.addEventListener("wheel", onPreviewWheel, { passive: false });
    window.addEventListener("pointermove", onAssetPointerMove);
    window.addEventListener("pointerup", onAssetPointerUp);
    window.addEventListener("pointercancel", onAssetPointerCancel);
    updateDragPlacement(event);
    buildDragGhost(placement.target, token);
    renderPreviewRotationStatus("Move preview, wheel rotates, release places");
    return true;
  }

  function onClickPreviewPointerMove(event) {
    if (!dragSession?.clickToPlace) return;
    scheduleDragPlacementUpdate(event);
  }

  async function buildDragGhost(target, token) {
    try {
      const ghost = await buildVisualGroup(target);
      if (!dragSession || dragSession.token !== token) { disposeClonedSkeletons(ghost); return; }
      prepareGhostObject(ghost);
      scene.add(ghost);
      dragSession.ghost = ghost;
      if (dragSession.state) {
        updateDragPreviewFromBaseState();
      }
    } catch (error) {
      console.error(error);
      if (dragSession && dragSession.token === token) {
        els.assetStatus.textContent = `Preview failed: ${error.message}`;
      }
    }
  }

  function prepareGhostObject(ghost) {
    ghost.userData.dragGhost = true;
    ghost.traverse((obj) => {
      obj.userData.dragGhost = true;
      if (!obj.isMesh && !obj.isSkinnedMesh) return;
      const isMaterialArray = Array.isArray(obj.material);
      const materials = isMaterialArray ? obj.material : [obj.material];
      const clones = materials.filter(Boolean).map((material) => {
        const clone = material.clone();
        clone.transparent = true;
        clone.opacity = 0.48;
        clone.depthWrite = false;
        if (clone.emissive) clone.emissive.set(0x000000);
        if (clone.emissiveIntensity !== undefined) clone.emissiveIntensity = 0;
        return clone;
      });
      obj.material = isMaterialArray ? clones : (clones[0] || obj.material);
      delete obj.userData[SOLID_VIEW_ORIGINAL_MATERIAL_KEY];
    });
    setObjectSolidView(ghost, solidViewEnabled);
  }

  function updateDragPlacement(event) {
    if (!dragSession) return;
    const baseState = stateFromStagePointer(event);
    dragSession.canDrop = Boolean(baseState);
    els.stage.classList.toggle("is-drop-ready", dragSession.canDrop);
    if (!baseState) {
      if (dragSession.ghost) dragSession.ghost.visible = false;
      if (WORLD_MODE) els.assetStatus.textContent = "No placement surface at cursor";
      return;
    }
    const resolved = resolveDragPreviewState(baseState);
    dragSession.baseState = baseState;
    dragSession.state = resolved.state;
    dragSession.snapped = resolved.snapped;
    if (dragSession.ghost) {
      dragSession.ghost.visible = true;
      updateObjectFromState(dragSession.ghost, dragSession.state, viewOffset);
      setGhostSnapVisual(dragSession.ghost, dragSession.snapped);
    }
    markRenderActive(450);
  }

  function stateFromStagePointer(event) {
    const point = stagePointFromEvent(event);
    if (!point) return null;
    const pos = threeVectorToUe(point, viewOffset);
    const template = dragSession?.templateState || {};
    return {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      pitch: Number(template.pitch || 0),
      yaw: normalizeYaw(dragSession?.yawOffset || 0),
      roll: Number(template.roll || 0),
      scale_x: Number(template.scale_x || 1),
      scale_y: Number(template.scale_y || 1),
      scale_z: Number(template.scale_z || 1),
    };
  }

  function rotateDragPreviewBy(direction) {
    if (!dragSession) return false;
    const step = currentDragRotateStep();
    dragSession.yawOffset = normalizeYaw((Number(dragSession.yawOffset) || 0) + step * direction);
    updateDragPreviewFromBaseState();
    renderPreviewRotationStatus();
    return true;
  }

  function moveDragPreviewZBy(direction) {
    if (!dragSession) return false;
    dragSession.zOffset = roundValue((Number(dragSession.zOffset) || 0) + PREVIEW_Z_STEP * direction);
    updateDragPreviewFromBaseState();
    renderPreviewRotationStatus();
    return true;
  }

  function flipDragPreviewYaw() {
    if (!dragSession) return false;
    dragSession.yawOffset = normalizeYaw((Number(dragSession.yawOffset) || 0) + 180);
    updateDragPreviewFromBaseState();
    renderPreviewRotationStatus("Preview flipped");
    showViewportNotice("Flipped 180");
    return true;
  }

  function updateDragPreviewFromBaseState() {
    if (!dragSession?.baseState) return;
    const resolved = resolveDragPreviewState(dragSession.baseState);
    dragSession.state = resolved.state;
    dragSession.snapped = resolved.snapped;
    if (dragSession.ghost) {
      updateObjectFromState(dragSession.ghost, dragSession.state, viewOffset);
      setGhostSnapVisual(dragSession.ghost, dragSession.snapped);
    }
  }

  function resolveDragPreviewState(baseState) {
    const state = {
      ...baseState,
      yaw: normalizeYaw(dragSession?.yawOffset ?? baseState.yaw ?? 0),
    };
    if (dragSession?.buildImport) return {
      state: { ...state, z: state.z + dragSession.zOffset }, snapped: false,
    };
    const useSnap = builderSnapEnabled && !builderAltFreeMove;
    const snapped = useSnap
      ? snapStateForTarget(dragSession.target, state, dragSession.sourcePlacementId || "")
      : { state, snapped: false };
    let nextState = snapped.state;
    if (!snapped.snapped && builderGridStepCm > 0 && !builderAltFreeMove) {
      const g = builderGridStepCm;
      nextState = {
        ...nextState,
        x: Math.round((Number(nextState.x) || 0) / g) * g,
        y: Math.round((Number(nextState.y) || 0) / g) * g,
      };
    }
    const surfaceAligned = alignDragStateVisualBottomToSurface(nextState);
    return {
      state: {
        ...surfaceAligned,
        z: roundValue((Number(surfaceAligned.z) || 0) + (Number(dragSession.zOffset) || 0)),
      },
      snapped: snapped.snapped,
    };
  }

  function alignDragStateVisualBottomToSurface(state) {
    if (!shouldAlignDragVisualBottom() || !dragSession?.ghost) return state;
    const bottomOffset = dragVisualBottomOffsetCm(state);
    if (!Number.isFinite(bottomOffset) || Math.abs(bottomOffset) < 0.001) return state;
    return {
      ...state,
      z: roundValue((Number(state.z) || 0) + bottomOffset),
    };
  }

  function shouldAlignDragVisualBottom() {
    return dragSession?.target?.asset_kind === "bp" || dragSession?.target?.asset_kind === "item";
  }

  function dragVisualBottomOffsetCm(state) {
    const ghost = dragSession?.ghost;
    if (!ghost) return 0;
    updateObjectFromState(ghost, state, viewOffset);
    ghost.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(ghost);
    if (box.isEmpty()) return 0;
    return (ghost.position.y - box.min.y) / UNIT_SCALE;
  }

  function cycleDragRotateStep() {
    if (!dragSession) return false;
    dragSession.rotateStepIndex = ((Number(dragSession.rotateStepIndex) || 0) + 1) % DRAG_ROTATE_STEPS_DEGREES.length;
    renderPreviewRotationStatus("Wheel rotates preview");
    return true;
  }

  function currentDragRotateStep() {
    if (builderRotateStepDeg > 0) return builderRotateStepDeg;
    return DRAG_ROTATE_STEPS_DEGREES[dragSession?.rotateStepIndex || 0] || DRAG_ROTATE_STEPS_DEGREES[0];
  }

  function renderPreviewRotationStatus(prefix = "") {
    if (!dragSession) return;
    const step = currentDragRotateStep();
    const details = `step ${step} deg, yaw ${roundValue(dragSession.yawOffset || 0)} deg, Z ${roundValue(dragSession.zOffset || 0)}`;
    els.assetStatus.textContent = prefix ? `${prefix} (${details})` : `Preview ${details}`;
  }

  function onPreviewWheel(event) {
    if (!dragSession) return;
    event.preventDefault();
    event.stopPropagation();
    const direction = event.deltaY < 0 ? 1 : -1;
    if (event.ctrlKey || event.metaKey) {
      moveDragPreviewZBy(direction);
    } else {
      rotateDragPreviewBy(direction);
    }
  }

  function onStageWheel(event) {
    if (dragSession) {
      onPreviewWheel(event);
      return;
    }
    if (cameraNavMode === "fly") {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
      flyNav.speed = clamp(Number((flyNav.speed * factor).toFixed(2)), 1.5, 160);
      window.dispatchEvent(new CustomEvent("rsdw-camera-mode-changed", { detail: { mode: cameraNavMode, speed: flyNav.speed } }));
      showViewportNotice(`Fly Speed ${flyNav.speed.toFixed(1)} m/s`);
    }
  }

  function normalizeYaw(value) {
    return ((Number(value) % 360) + 360) % 360;
  }

  function stagePointFromEvent(event) {
    const rect = cachedStageRect || renderer.domElement.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      return null;
    }
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const surfacePoint = dragSession?.buildImport && !dragSession.buildImport.append ? null : placementSurfacePointFromRay();
    if (WORLD_MODE) {
      const worldHit = worldWorkspace?.surface(raycaster.ray);
      if (worldHit && (!surfacePoint || worldHit.distance < raycaster.ray.origin.distanceTo(surfacePoint))) return worldHit.point.clone();
      return surfacePoint || null;
    }
    if (surfacePoint) return surfacePoint;
    const point = new THREE.Vector3();
    const camDist = camera && controls ? Math.max(camera.position.distanceTo(controls.target), 8) : 20;
    const maxGrazingDist = Math.max(300, buildSpaceMinSizeM * 2.5, camDist * 14);
    if (raycaster.ray.intersectPlane(dragPlane, point) && raycaster.ray.origin.distanceTo(point) <= maxGrazingDist) {
      return point;
    }
    // When climbing stairs upward or looking above the ground plane, fall back to a horizontal plane
    // at the camera target's elevation (or a camera-facing plane through the target) so placement never hits a ceiling.
    if (controls?.target) {
      const targetPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -controls.target.y);
      if (raycaster.ray.intersectPlane(targetPlane, point) && raycaster.ray.origin.distanceTo(point) <= maxGrazingDist) {
        return point;
      }
      const camDir = new THREE.Vector3();
      camera.getWorldDirection(camDir);
      const facingPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir.negate(), controls.target);
      if (raycaster.ray.intersectPlane(facingPlane, point)) {
        return point;
      }
    }
    return null;
  }

  function placementSurfacePointFromRay() {
    const excludedIds = new Set();
    if (dragSession?.sourcePlacementId) excludedIds.add(dragSession.sourcePlacementId);
    const candidates = raycastPlacementCandidates(raycaster.ray, { radius: SPATIAL_SURFACE_RADIUS_CM, excludeIds: excludedIds });
    if (!candidates.length) return null;
    // Fast O(N) AABB surface hit during interactive dragging avoids CPU raycasting millions of high-poly InstancedMesh triangles every frame.
    return placementSurfacePointFromBounds(candidates, excludedIds);
  }

  function placementSurfacePointFromBounds(candidates, excludedIds) {
    let best = null;
    const point = new THREE.Vector3();
    for (const placement of candidates) {
      if (excludedIds.has(placement.id)) continue;
      if (!placementPickable(placement)) continue;
      const box = getWorldBounds(placement);
      if (!box || box.isEmpty()) continue;
      const hit = raycaster.ray.intersectBox(box, point);
      if (!hit) continue;
      const distance = raycaster.ray.origin.distanceToSquared(hit);
      if (!best || distance < best.distance) best = { distance, point: hit.clone() };
    }
    return best?.point || null;
  }

  function objectTreeVisible(object) {
    for (let node = object; node; node = node.parent) {
      if (!node.visible) return false;
    }
    return true;
  }

  function setGhostSnapVisual(ghost, snapped) {
    if (ghost.userData._lastSnappedVisual === snapped) return;
    ghost.userData._lastSnappedVisual = snapped;
    ghost.traverse((obj) => {
      if (!obj.material) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        if (material.emissive) material.emissive.set(snapped ? 0xe0c896 : 0x000000);
        if (material.emissiveIntensity !== undefined) material.emissiveIntensity = snapped ? 0.55 : 0;
      }
    });
  }

  function endDragPlacement() {
    if (dragRafHandle) {
      cancelAnimationFrame(dragRafHandle);
      dragRafHandle = 0;
    }
    dragPendingEvent = null;
    cachedStageRect = null;
    if (dragSession?.buildImport?.moveBuild) {
      rootGroup.visible = true;
      updateSelectionBoxes();
    }
    if (dragSession?.moveExisting && dragSession.sourcePlacementId) {
      const placement = placements.get(dragSession.sourcePlacementId);
      if (placement) setVisualVisible(placement, true);
      const helper = selectionBoxes.get(dragSession.sourcePlacementId);
      if (helper) helper.visible = true;
    }
    if (dragSession?.ghost) {
      const ghost = dragSession.ghost;
      scene.remove(ghost); disposeClonedSkeletons(ghost);
      setObjectSolidView(ghost, false);
      const materials = new Set();
      ghost.traverse(obj => { if (obj.material) for (const material of [obj.material].flat()) materials.add(material); });
      for (const material of materials) material.dispose();
    }
    dragSession?.ghostStore?.dispose();
    for (const [element, wasInert] of dragSession?.lockedPanels || []) element.inert = wasInert;
    dragSession = null;
    dragCandidate = null;
    document.body.classList.remove("is-dragging-asset");
    els.stage.classList.remove("is-drag-target", "is-drop-ready");
    clearDragListeners();
    window.removeEventListener("pointermove", onClickPreviewPointerMove);
    window.removeEventListener("wheel", onPreviewWheel);
    restorePreviewZoom();
    renderControlsHud();
    if (index) syncSelectedAssetRowHighlight();
  }

  function disablePreviewZoom() {
    if (!controls || previewPreviousEnableZoom !== null) return;
    previewPreviousEnableZoom = controls.enableZoom;
    controls.enableZoom = false;
  }

  function restorePreviewZoom() {
    if (!controls || previewPreviousEnableZoom === null) return;
    controls.enableZoom = previewPreviousEnableZoom;
    previewPreviousEnableZoom = null;
  }

  function clearDragCandidate() {
    dragCandidate = null;
    clearDragListeners();
  }

  function clearDragListeners() {
    window.removeEventListener("pointermove", onAssetPointerMove);
    window.removeEventListener("pointerup", onAssetPointerUp);
    window.removeEventListener("pointercancel", onAssetPointerCancel);
  }

  async function commitClickPreviewPlacement(event) {
    if (!dragSession?.clickToPlace || event.button !== 0) return false;
    updateDragPlacement(event);
    const session = dragSession;
    const state = session.state ? { ...session.state } : null;
    const canDrop = Boolean(session.canDrop && state);
    if (session.buildImport) {
      if (!canDrop) return true;
      const { before, snapshot, startIndex, pivot, count, append, moveBuild } = session.buildImport;
      for (let i = moveBuild ? 0 : startIndex; i < snapshot.placements.length; i++) {
        snapshot.placements[i].state = relocateBuildState(snapshot.placements[i].state, pivot, state);
      }
      // Ghosts are never part of placements, undo, autosave, or export.
      endDragPlacement();
      try { await commitWorldBuildImport(before, snapshot, { count, append, frame: false, moveBuild }); }
      catch (error) { console.error(error); showViewportNotice(`Import failed: ${error.message}`); }
      return true;
    }
    if (!canDrop) {
      endDragPlacement();
      return true;
    }
    const keepChaining = continuousBuildEnabled && !session.moveExisting;
    const prevYaw = session.yawOffset;
    const prevZ = session.zOffset;
    const prevRotIdx = session.rotateStepIndex;
    const prevTarget = session.target;
    const isCached = Boolean(resolvedVisualTemplateForTarget(session.target));
    if (!keepChaining) {
      endDragPlacement();
    }
    pushUndoSnapshot();
    if (!isCached) setLoading(true);
    try {
      await commitDragSessionPlacement(session, state, { deferPlacedList: keepChaining });
      markRenderActive(600);
      if (keepChaining && dragSession && dragSession.token === session.token) {
        dragSession.yawOffset = prevYaw;
        dragSession.zOffset = prevZ;
        dragSession.rotateStepIndex = prevRotIdx;
        if (dragSession.baseState) updateDragPreviewFromBaseState();
        renderPreviewRotationStatus(`${prevTarget.display_name} placed — click next spot (R rotates, RMB/Esc stops)`);
      }
    } catch (error) {
      console.error(error);
      els.assetStatus.textContent = `Load failed: ${error.message}`;
      if (keepChaining) endDragPlacement();
    } finally {
      if (!isCached) setLoading(false);
    }
    return true;
  }

  async function commitDragSessionPlacement(session, state, { deferPlacedList = false } = {}) {
    if (session.moveExisting && session.sourcePlacementId) {
      const placement = placements.get(session.sourcePlacementId);
      if (!placement) return null;
      placement.state = normalizeTransform(state);
      setVisualVisible(placement, true);
      applyPlacementTransform(placement);
      selectPlacement(placement.id);
      scheduleGroundGridUpdate();
      return placement;
    }
    const placed = await createPlacement(session.target, state, session.metadata || {}, {
      uiCollectionId: session.uiCollectionId || "",
      render: !deferPlacedList,
    });
    if (deferPlacedList) {
      schedulePlacedListRender();
      renderInspector();
      updateCounters();
    }
    return placed;
  }

  function ensurePlacementVisualState(placement) {
    if (!placement.visual) {
      placement.visual = {
        backend: "",
        root: placement.group || null,
        batchKey: "",
        instanceSlot: -1,
        localBounds: null,
        visible: true,
        worldBounds: new THREE.Box3(),
        screenBounds: null,
        worldBoundsDirty: true,
        screenBoundsRevision: -1,
      };
    }
    return placement.visual;
  }

  function getVisualRoot(placement) {
    const visual = ensurePlacementVisualState(placement);
    return visual.backend === "real" ? visual.root : null;
  }

  function attachRootUserData(root, placementId) {
    root.userData.placedId = placementId;
    root.traverse((child) => {
      child.userData.placedId = placementId;
    });
  }

  function createRealVisualFromResolvedTemplate(placement) {
    const root = cloneResolvedVisualGroup(placement.target);
    if (!root) return null;
    attachRootUserData(root, placement.id);
    rootGroup.add(root);
    placement.group = root;
    const visual = ensurePlacementVisualState(placement);
    visual.backend = "real";
    visual.root = root;
    visual.batchKey = "";
    visual.instanceSlot = -1;
    visual.visible = true;
    visual.localBounds = null;
    markPlacementBoundsDirty(placement);
    if (instancingEligibleForPlacement(placement)) promotedPlacementIds.add(placement.id);
    syncInstanceStatsDataset();
    return root;
  }

  async function createVisual(placement, { preferReal = false } = {}) {
    await visualTemplateForTarget(placement.target);
    if (!preferReal && addPlacementToInstanceBatch(placement)) return null;
    const root = createRealVisualFromResolvedTemplate(placement);
    if (!root) throw new Error(`Unable to create visual for ${placement.target.display_name || placement.target.target_id}`);
    return root;
  }

  function promotePlacementVisual(placement) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.backend === "real") return true;
    if (visual.backend === "instanced") removePlacementFromInstanceBatch(placement);
    const root = createRealVisualFromResolvedTemplate(placement);
    if (!root) return false;
    setVisualTransform(placement);
    promotedPlacementIds.add(placement.id);
    return true;
  }

  function demotePlacementVisual(placement, { force = false } = {}) {
    if (!placement || (selectedPlacedIds.has(placement.id) && !force)) return false;
    const visual = ensurePlacementVisualState(placement);
    if (visual.backend !== "real" || !instancingEligibleForPlacement(placement)) return false;
    const root = visual.root;
    if (root) rootGroup.remove(root);
    visual.root = null;
    placement.group = null;
    const added = addPlacementToInstanceBatch(placement);
    if (!added && root) {
      rootGroup.add(root);
      visual.backend = "real";
      visual.root = root;
      placement.group = root;
      return false;
    }
    disposeClonedSkeletons(root);
    promotedPlacementIds.delete(placement.id);
    syncInstanceStatsDataset();
    markPlacementBoundsDirty(placement);
    updatePlacementSpatialIndex(placement);
    return true;
  }

  function syncVisualBackendsForSelection() {
    const promoteSelection = selectedPlacedIds.size <= SELECTION_PROMOTION_LIMIT;
    for (const id of Array.from(promotedPlacementIds)) {
      if (!selectedPlacedIds.has(id) || !promoteSelection) demotePlacementVisual(placements.get(id), { force: !promoteSelection });
    }
    if (!promoteSelection) {
      syncInstanceStatsDataset();
      return;
    }
    for (const placement of selectedPlacements()) promotePlacementVisual(placement);
  }

  function disposeVisual(placement) {
    pendingSpatialUpdates.delete(placement);
    worldAuthoredBounds = null;
    removePlacementFromSpatialIndex(placement.id);
    const visual = ensurePlacementVisualState(placement);
    if (visual.backend === "instanced") {
      removePlacementFromInstanceBatch(placement);
    } else {
      const root = getVisualRoot(placement);
      if (root) { rootGroup.remove(root); disposeClonedSkeletons(root); }
    }
    visual.root = null;
    visual.backend = "";
    placement.group = null;
    promotedPlacementIds.delete(placement.id);
  }

  function setVisualTransform(placement, { updateIndex = true } = {}) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.backend === "instanced") {
      markPlacementBoundsDirty(placement);
      updateInstancePlacementTransform(placement);
      if (updateIndex) updatePlacementSpatialIndex(placement);
      return;
    }
    const root = getVisualRoot(placement);
    if (!root) return;
    updateObjectFromState(root, placement.state, viewOffset);
    root.updateMatrixWorld(true);
    root.visible = placementVisualRenderable(placement);
    markPlacementBoundsDirty(placement);
    if (updateIndex) updatePlacementSpatialIndex(placement);
  }

  function setVisualVisible(placement, visible) {
    const visual = ensurePlacementVisualState(placement);
    visual.visible = visible;
    if (selectedPlacedIds.size > SELECTION_PROMOTION_LIMIT) updateSelectionBoxes();
    if (visual.backend === "instanced") {
      updateInstancePlacementTransform(placement);
      return;
    }
    const root = getVisualRoot(placement);
    if (root) root.visible = placementVisualRenderable(placement);
  }

  function placementVisualRenderable(placement) {
    const visual = ensurePlacementVisualState(placement);
    return visual.visible !== false && !placement.hidden;
  }

  function placementPickable(placement) {
    const visual = ensurePlacementVisualState(placement);
    return visual.visible !== false && !placement.hidden;
  }

  function applyPlacementRenderVisibility(placement) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.backend === "instanced") {
      updateInstancePlacementTransform(placement);
      return;
    }
    const root = getVisualRoot(placement);
    if (root) root.visible = placementVisualRenderable(placement);
  }

  function setPlacementHidden(placement, hidden) {
    if (!placement) return;
    worldAuthoredBounds = null;
    placement.hidden = Boolean(hidden);
    applyPlacementRenderVisibility(placement);
  }

  function markPlacementBoundsDirty(placement) {
    if (!placement) return;
    worldAuthoredBounds = null;
    const visual = ensurePlacementVisualState(placement);
    visual.worldBoundsDirty = true;
    visual.screenBoundsRevision = -1;
  }

  function invalidateAllScreenBounds() {
    screenBoundsRevision += 1;
  }

  function getWorldBounds(placement) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.worldBoundsDirty) {
      const localBounds = visual.localBounds || instanceTemplateForTarget(placement.target)?.bounds || null;
      if (localBounds && !localBounds.isEmpty()) {
        const root = visual.backend === "real" ? getVisualRoot(placement) : null;
        const mat = root ? root.matrixWorld : placementRootMatrix(placement);
        visual.worldBounds.copy(localBounds).applyMatrix4(mat);
      } else {
        const root = getVisualRoot(placement);
        if (!root) return visual.worldBounds.makeEmpty();
        root.updateMatrixWorld(true);
        visual.worldBounds.setFromObject(root);
      }
      visual.worldBoundsDirty = false;
    }
    return visual.worldBounds;
  }

  function getScreenBounds(placement) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.screenBoundsRevision === screenBoundsRevision) return visual.screenBounds;
    const box = getWorldBounds(placement);
    visual.screenBounds = worldBoxScreenBounds(box);
    visual.screenBoundsRevision = screenBoundsRevision;
    return visual.screenBounds;
  }

  function worldBoxScreenBounds(box) {
    if (!box || box.isEmpty()) return null;
    const stageRect = renderer.domElement.getBoundingClientRect();
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const point of boxCorners(box)) {
      point.project(camera);
      if (point.z < -1 || point.z > 1) continue;
      const x = stageRect.left + ((point.x + 1) / 2) * stageRect.width;
      const y = stageRect.top + ((-point.y + 1) / 2) * stageRect.height;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return Number.isFinite(left) ? { left, right, top, bottom } : null;
  }

  function spatialCell(value) {
    return Math.floor(Number(value || 0) / SPATIAL_CELL_SIZE_CM);
  }

  function spatialKey(cx, cy) {
    return `${cx},${cy}`;
  }

  function placementSpatialBounds(placement) {
    const box = getWorldBounds(placement);
    if (!box || box.isEmpty()) {
      const state = placement.state || {};
      const x = Number(state.x || 0);
      const y = Number(state.y || 0);
      return { minX: x, maxX: x, minY: y, maxY: y };
    }
    return {
      minX: (box.min.x / UNIT_SCALE) + viewOffset.x,
      maxX: (box.max.x / UNIT_SCALE) + viewOffset.x,
      minY: (box.min.z / UNIT_SCALE) + viewOffset.y,
      maxY: (box.max.z / UNIT_SCALE) + viewOffset.y,
    };
  }

  function cellsForSpatialBounds(bounds) {
    const cells = [];
    const minCx = spatialCell(Math.min(bounds.minX, bounds.maxX));
    const maxCx = spatialCell(Math.max(bounds.minX, bounds.maxX));
    const minCy = spatialCell(Math.min(bounds.minY, bounds.maxY));
    const maxCy = spatialCell(Math.max(bounds.minY, bounds.maxY));
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        cells.push(spatialKey(cx, cy));
      }
    }
    return cells;
  }

  function insertPlacementInSpatialIndex(placement) {
    if (!placement || !placements.has(placement.id)) return;
    const cells = cellsForSpatialBounds(placementSpatialBounds(placement));
    spatialIndex.placementCells.set(placement.id, cells);
    for (const key of cells) {
      if (!spatialIndex.cells.has(key)) spatialIndex.cells.set(key, new Set());
      spatialIndex.cells.get(key).add(placement.id);
    }
  }

  function removePlacementFromSpatialIndex(id) {
    const cells = spatialIndex.placementCells.get(id);
    if (!cells) return;
    for (const key of cells) {
      const bucket = spatialIndex.cells.get(key);
      if (!bucket) continue;
      bucket.delete(id);
      if (!bucket.size) spatialIndex.cells.delete(key);
    }
    spatialIndex.placementCells.delete(id);
  }

  function updatePlacementSpatialIndex(placement) {
    const bounds=placementSpatialBounds(placement),visual=ensurePlacementVisualState(placement),range=visual.spatialRange;
    const x0=spatialCell(bounds.minX),x1=spatialCell(bounds.maxX),y0=spatialCell(bounds.minY),y1=spatialCell(bounds.maxY);
    const previous = spatialIndex.placementCells.get(placement.id);
    if(previous&&range&&range[0]===x0&&range[1]===x1&&range[2]===y0&&range[3]===y1)return;
    visual.spatialRange=[x0,x1,y0,y1];
    const next = cellsForSpatialBounds(bounds);
    if (previous?.length === next.length && previous.every((key,i) => key === next[i])) return;
    removePlacementFromSpatialIndex(placement.id);
    spatialIndex.placementCells.set(placement.id,next);
    for (const key of next) {
      if (!spatialIndex.cells.has(key)) spatialIndex.cells.set(key,new Set());
      spatialIndex.cells.get(key).add(placement.id);
    }
  }

  function rebuildSpatialIndex() {
    pendingSpatialUpdates.clear();
    spatialIndex.cells.clear();
    spatialIndex.placementCells.clear();
    for (const placement of placements.values()) insertPlacementInSpatialIndex(placement);
  }

  function spatialCandidateIdsForBounds(bounds) {
    flushPendingSpatialUpdates();
    const ids = new Set();
    for (const key of cellsForSpatialBounds(bounds)) {
      const bucket = spatialIndex.cells.get(key);
      if (!bucket) continue;
      for (const id of bucket) ids.add(id);
    }
    return ids;
  }

  function flushPendingSpatialUpdates() {
    for (const placement of pendingSpatialUpdates) {
      if (placements.get(placement.id) === placement) updatePlacementSpatialIndex(placement);
    }
    pendingSpatialUpdates.clear();
  }

  function queryBounds(bounds) {
    return Array.from(spatialCandidateIdsForBounds(bounds))
      .map((id) => placements.get(id))
      .filter(Boolean);
  }

  function queryPointRadius(point, radius) {
    const x = Number(point.x || 0);
    const y = Number(point.y || 0);
    return queryBounds({
      minX: x - radius,
      maxX: x + radius,
      minY: y - radius,
      maxY: y + radius,
    });
  }

  function querySegmentRadius(start, end, radius) {
    if (!start || !end) return [];
    const dx = Number(end.x || 0) - Number(start.x || 0);
    const dy = Number(end.y || 0) - Number(start.y || 0);
    const length = Math.hypot(dx, dy);
    const stepSize = Math.max(SPATIAL_CELL_SIZE_CM * 0.75, 1);
    const steps = Math.max(1, Math.ceil(length / stepSize));
    const ids = new Set();
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = Number(start.x || 0) + dx * t;
      const y = Number(start.y || 0) + dy * t;
      for (const id of spatialCandidateIdsForBounds({
        minX: x - radius,
        maxX: x + radius,
        minY: y - radius,
        maxY: y + radius,
      })) {
        ids.add(id);
      }
    }
    return Array.from(ids)
      .map((id) => placements.get(id))
      .filter(Boolean);
  }

  function uePointFromThreePoint(point) {
    const ue = threeVectorToUe(point, viewOffset);
    return { x: ue.x, y: ue.y };
  }

  function placementQueryCandidatesFromRay(ray, radius = SPATIAL_PICK_RADIUS_CM) {
    const groundPoint = new THREE.Vector3();
    if (!ray.intersectPlane(dragPlane, groundPoint)) return Array.from(placements.values());
    if (!spatialIndex.placementCells.size && placements.size) return Array.from(placements.values());
    const candidates = queryPointRadius(uePointFromThreePoint(groundPoint), radius);
    return candidates;
  }

  function placementPickCandidatesFromRay(ray, radius = SPATIAL_PICK_RADIUS_CM) {
    if (!spatialIndex.placementCells.size && placements.size) return Array.from(placements.values());
    const groundPoint = new THREE.Vector3();
    if (!ray.intersectPlane(dragPlane, groundPoint)) return placementQueryCandidatesFromRay(ray, radius);
    const candidates = querySegmentRadius(uePointFromThreePoint(ray.origin), uePointFromThreePoint(groundPoint), radius);
    return candidates.length ? candidates : placementQueryCandidatesFromRay(ray, radius);
  }

  function raycastPlacementCandidates(ray, { radius = SPATIAL_PICK_RADIUS_CM, excludeIds = new Set(), useRayPath = false } = {}) {
    const source = worldPlacementCandidatesFromRay(ray, radius);
    return source
      .filter((placement) => !excludeIds.has(placement.id) && placementPickable(placement));
  }

  function worldPlacementCandidatesFromRay(ray, radius) {
    if (!placements.size) return [];
    if (!worldAuthoredBounds) worldAuthoredBounds = buildPlacementsWorldBox().expandByScalar(0.01);
    const bounds = worldAuthoredBounds;
    if (bounds.isEmpty()) return [];
    const start = bounds.containsPoint(ray.origin) ? ray.origin : ray.intersectBox(bounds, new THREE.Vector3());
    if (!start) return [];
    // Clip the broad-phase segment to authored bounds, not an arbitrary zero-height plane.
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const far = ray.at(ray.origin.distanceTo(sphere.center) + sphere.radius + 1, new THREE.Vector3());
    const end = new THREE.Ray(far, ray.direction.clone().negate()).intersectBox(bounds, new THREE.Vector3());
    return end ? querySegmentRadius(uePointFromThreePoint(start), uePointFromThreePoint(end), radius) : [];
  }

  function marqueePlacementCandidates(rect) {
    return Array.from(placements.values());
  }

  async function createPlacement(target, transform, metadata = {}, options = {}) {
    if (target.asset_kind === "building_piece") {
      const supplied = Number(metadata.piece_id);
      const id = Number.isSafeInteger(supplied) && supplied > 0 ? supplied : allocatePieceId();
      metadata = { ...metadata, piece_id: id };
    }
    const id = options.id || `obj_${nextObjectId++}`;
    const placement = {
      id,
      target,
      state: normalizeTransform(transform),
      metadata: { ...metadata },
      hidden: Boolean(options.hidden),
      uiCollectionId: normalizeUiCollectionId(options.uiCollectionId || options.ui_collection_id || ""),
      group: null,
      visual: null,
    };
    placements.set(id, placement);
    await createVisual(placement, { preferReal: options.preferReal === true || options.select !== false });
    if (target.asset_kind === "building_piece") {
      const pid = Number(placement.metadata.piece_id || 0);
      if (pid >= nextPieceId) nextPieceId = pid + 1;
    }
    applyPlacementTransform(placement);
    if (!bulkMutationActive && options.updateGrid !== false) scheduleGroundGridUpdate();
    if (!activePlacementId) activePlacementId = id;
    const shouldRender = options.render !== false;
    if (options.select !== false) {
      selectPlacement(id, { render: shouldRender, activeId: id });
    } else if (shouldRender) {
      renderPlacedList();
      updateCounters();
    }
    return placement;
  }

  function applyPlacementTransform(placement) {
    setVisualTransform(placement);
  }

  function selectedPlacements() {
    return Array.from(selectedPlacedIds)
      .map((id) => placements.get(id))
      .filter(Boolean);
  }

  function selectedReferences() {
    return Array.from(selectedReferenceIds)
      .map((id) => referenceModels.get(id))
      .filter(Boolean);
  }

  function selectedReference() {
    const selected = selectedReferences();
    return selected.length === 1 ? selected[0] : null;
  }

  function selectedPlacement() {
    const selected = selectedPlacements();
    return selected.length === 1 ? selected[0] : null;
  }

  function activeSelectedPlacement() {
    const active = activePlacementId ? placements.get(activePlacementId) : null;
    if (active && selectedPlacedIds.has(active.id)) return active;
    return selectedPlacements()[0] || null;
  }

  function hasSelection(id) {
    return selectedPlacedIds.has(id);
  }

  let multiSelectMode = false;
  let lastPlacedListClickedId = "";
  const BUILDER_CLIPBOARD_KEY = "rsdw.builder.clipboard.v1";
  let builderClipboard = null;
  let clipboardPasteSeq = 0;

  function loadBuilderClipboard() {
    if (builderClipboard && Array.isArray(builderClipboard.items) && builderClipboard.items.length) {
      return builderClipboard;
    }
    try {
      const raw = JSON.parse(window.localStorage.getItem(BUILDER_CLIPBOARD_KEY) || "null");
      if (raw && raw.schema === "RSDWBaseBuilder.Clipboard.v1" && Array.isArray(raw.items) && raw.items.length) {
        builderClipboard = raw;
        return raw;
      }
    } catch {}
    return null;
  }

  function hasBuilderClipboard() {
    return Boolean(loadBuilderClipboard()?.items?.length);
  }

  function selectionModifierFromEvent(event) {
    if (event.altKey) return "subtract";
    if (event.ctrlKey || event.metaKey || event.shiftKey || multiSelectMode) return "add";
    return "replace";
  }

  function toggleMultiSelectMode(forceValue = null) {
    multiSelectMode = typeof forceValue === "boolean" ? forceValue : !multiSelectMode;
    syncBuilderQuickBar();
    showViewportNotice(
      multiSelectMode
        ? "Multi-Select Mode ON — click pieces to add/remove (Esc or M to exit)"
        : "Multi-Select Mode OFF"
    );
    return multiSelectMode;
  }

  function subtractSelection(id) {
    if (!selectedPlacedIds.has(id)) return;
    const next = new Set(selectedPlacedIds);
    next.delete(id);
    setSelection(next);
  }

  function selectPlacement(id, options = {}) {
    const next = new Set(selectedPlacedIds);
    let nextActiveId = options.activeId || id || activePlacementId;
    if (!id) {
      if (!options.additive) next.clear();
    } else if (options.toggle) {
      if (next.has(id)) {
        next.delete(id);
        if (nextActiveId === id) nextActiveId = "";
      } else {
        next.add(id);
        nextActiveId = id;
      }
    } else if (options.additive) {
      next.add(id);
      nextActiveId = id;
    } else {
      next.clear();
      next.add(id);
      nextActiveId = id;
    }
    setSelection(next, { render: options.render, activeId: nextActiveId });
  }

  function setSelection(ids, options = {}) {
    selectedReferenceIds.clear();
    selectedPlacedIds = new Set(Array.from(ids || []).filter((id) => placements.has(id)));
    const requestedActive = options.activeId || activePlacementId;
    if (requestedActive && selectedPlacedIds.has(requestedActive)) {
      activePlacementId = requestedActive;
    } else {
      activePlacementId = selectedPlacedIds.values().next().value || "";
    }
    if (!selectedPlacedIds.size) activeGizmoMode = "";
    syncVisualBackendsForSelection();
    syncSelectionAttachment();
    syncSelectionHotkeys();
    if (options.render !== false) {
      renderInspector();
      renderPlacedList({ selectionOnly: true });
      updateCounters();
    }
    markRenderActive(600);
    try {
      window.dispatchEvent(new CustomEvent("rsdw:selection-changed", { detail: { count: selectedPlacedIds.size } }));
    } catch {}
  }

  function setReferenceSelection(ids, options = {}) {
    selectedPlacedIds.clear();
    activePlacementId = "";
    selectedReferenceIds = new Set(Array.from(ids || []).filter((id) => referenceModels.has(id)));
    if (!selectedReferenceIds.size) activeGizmoMode = "";
    syncVisualBackendsForSelection();
    syncSelectionAttachment();
    syncSelectionHotkeys();
    if (options.render !== false) {
      renderInspector();
      renderPlacedList();
      updateCounters();
    }
  }

  function selectReference(id, options = {}) {
    if (!id) {
      setReferenceSelection([], options);
      return;
    }
    setReferenceSelection([id], options);
  }

  function syncSelectionAttachment() {
    if (!transformControls) return;
    const selected = selectedPlacements();
    const selectedRefs = selectedReferences();
    if (selectedRefs.length === 1) {
      transformControls.attach(selectedRefs[0].root);
    } else if (selected.length === 1) {
      transformControls.attach(getVisualRoot(selected[0]));
    } else if (selected.length > 1) {
      updateSelectionPivot();
      transformControls.attach(selectionPivot);
    } else {
      transformControls.detach();
    }
    syncTransformControlMode();
    syncSelectionBoxes();
    syncReferenceSelectionBoxes();
  }

  function updateSelectionPivot() {
    const box = new THREE.Box3();
    for (const placement of selectedPlacements()) {
      box.union(getWorldBounds(placement));
    }
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    selectionPivot.position.copy(center);
    const active = activeSelectedPlacement();
    const yaw = orientationMode === "local" && active ? THREE.MathUtils.degToRad(active.state.yaw || 0) : 0;
    selectionPivot.rotation.set(0, yaw, 0);
    selectionPivot.scale.set(1, 1, 1);
    selectionPivot.userData.previousPosition.copy(center);
    selectionPivot.updateMatrixWorld(true);
    selectionPivot.userData.previousMatrix.copy(selectionPivot.matrixWorld);
  }

  function handleTransformObjectChange() {
    const refs = selectedReferences();
    if (refs.length) {
      pendingTransformChanged = true;
      for (const ref of refs) ref.root.updateMatrixWorld(true);
      syncReferenceSelectionBoxes();
      renderInspector();
      renderPlacedList();
      return;
    }
    const selected = selectedPlacements();
    if (!selected.length) return;
    pendingTransformChanged = true;
    let translation = null;
    const deferIndex = Boolean(pendingTransformUndo) && selected.length > SELECTION_PROMOTION_LIMIT;
    const stateUpdateOptions = transformStateUpdateOptions();
    if (selected.length === 1) {
      const placement = selected[0];
      const root = getVisualRoot(placement);
      placement.state = updateStateFromObject(root, placement.state, viewOffset, stateUpdateOptions);
      setVisualTransform(placement);
    } else {
      selectionPivot.updateMatrixWorld(true);
      const previousMatrix = selectionPivot.userData.previousMatrix;
      const currentMatrix = selectionPivot.matrixWorld.clone();
      const deltaMatrix = currentMatrix.clone().multiply(previousMatrix.clone().invert());
      if(activeGizmoMode==="translate")translation=new THREE.Vector3().setFromMatrixPosition(deltaMatrix);
      const e=deltaMatrix.elements;
      const yawOnly=activeGizmoMode==="rotate"&&Math.abs(e[1])+Math.abs(e[4])+Math.abs(e[6])+Math.abs(e[9])+Math.abs(e[5]-1)<1e-12;
      const yawDelta=yawOnly?THREE.MathUtils.radToDeg(Math.atan2(e[2],e[0])):0;
      const position=new THREE.Vector3();
      for (const placement of selected) {
        if(deferIndex)pendingSpatialUpdates.add(placement);
        if (activeGizmoMode === "translate") {
          placement.state = { ...placement.state,
            x: placement.state.x + deltaMatrix.elements[12] / UNIT_SCALE,
            y: placement.state.y + deltaMatrix.elements[14] / UNIT_SCALE,
            z: placement.state.z + deltaMatrix.elements[13] / UNIT_SCALE };
          if(placement.visual.backend==="instanced"){
            instanceStore.translate(placement,translation);worldAuthoredBounds=null;if(!deferIndex)updatePlacementSpatialIndex(placement);
          }else setVisualTransform(placement,{updateIndex:!deferIndex});
          continue;
        }
        const state=placement.state;
        if(yawOnly&&state.scale_x>0&&state.scale_y>0&&state.scale_z>0&&Math.abs(state.pitch)<89.99&&Math.abs(state.roll)<=180&&Math.abs(state.yaw)<=180){
          position.set((state.x-viewOffset.x)*UNIT_SCALE,(state.z-viewOffset.z)*UNIT_SCALE,(state.y-viewOffset.y)*UNIT_SCALE).applyMatrix4(deltaMatrix);
          placement.state={...state,x:position.x/UNIT_SCALE+viewOffset.x,y:position.z/UNIT_SCALE+viewOffset.y,z:position.y/UNIT_SCALE+viewOffset.z,
            yaw:Math.abs(yawDelta)<=.0001?state.yaw:normalizeDegrees(state.yaw+yawDelta)};
          setVisualTransform(placement,{updateIndex:!deferIndex});continue;
        }
        const root = getVisualRoot(placement);
        if (root) root.updateMatrixWorld(true);
        const currentWorldMatrix = root ? root.matrixWorld.clone() : placement.visual?.rootMatrix?.clone() || placementRootMatrix(placement);
        const nextWorldMatrix = currentWorldMatrix.premultiply(deltaMatrix);
        if (root) {
          applyWorldMatrixToObject(root, nextWorldMatrix);
          placement.state = updateStateFromObject(root, placement.state, viewOffset, stateUpdateOptions);
        } else {
          placement.state = stateFromWorldMatrix(placement, nextWorldMatrix, stateUpdateOptions);
        }
        setVisualTransform(placement,{updateIndex:!deferIndex});
      }
      previousMatrix.copy(currentMatrix);
    }
    if(translation&&selected.length>SELECTION_PROMOTION_LIMIT&&largeSelectionOutline&&!PERFORMANCE_LEGACY)largeSelectionOutline.translate(translation);
    else updateSelectionBoxes(selected);
    if (pendingTransformUndo) {
      // Coalesce inspector & placed-list DOM writes to 1 rAF per frame while dragging gizmo; defer autosave/scene-changed until drag end.
      transformUiDirtySingle = selected.length === 1;
      if (!transformUiRafHandle) {
        transformUiRafHandle = requestAnimationFrame(() => {
          transformUiRafHandle = 0;
          if (transformUiDirtySingle) renderInspector();
          renderPlacedList({ selectionOnly: true, transformsOnly: true });
        });
      }
    } else {
      if (selected.length === 1) renderInspector();
      renderPlacedList({ selectionOnly: true, transformsOnly: true });
      window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
      scheduleAutosave();
    }
  }

  function transformStateUpdateOptions() {
    if (activeGizmoMode === "scale") return { updateRotation: false, updateScale: true };
    if (activeGizmoMode === "rotate") return { updateRotation: true, updateScale: false };
    if (activeGizmoMode === "translate") return { updateRotation: false, updateScale: false };
    return {};
  }

  function applyWorldMatrixToObject(object, worldMatrix) {
    const localMatrix = worldMatrix.clone();
    if (object.parent) {
      object.parent.updateMatrixWorld(true);
      const parentInverse = object.parent.matrixWorld.clone().invert();
      localMatrix.premultiply(parentInverse);
    }
    localMatrix.decompose(object.position, object.quaternion, object.scale);
    object.updateMatrixWorld(true);
  }

  const transformScratchObject = new THREE.Object3D();
  function stateFromWorldMatrix(placement, worldMatrix, options = {}) {
    if(options.updateRotation===false){
      const e=worldMatrix.elements,state={...placement.state,x:e[12]/UNIT_SCALE+viewOffset.x,y:e[14]/UNIT_SCALE+viewOffset.y,z:e[13]/UNIT_SCALE+viewOffset.z};
      if(options.updateScale!==false){
        state.scale_x=Math.sqrt(e[0]*e[0]+e[1]*e[1]+e[2]*e[2])*(worldMatrix.determinant()<0?-1:1);
        state.scale_y=Math.sqrt(e[8]*e[8]+e[9]*e[9]+e[10]*e[10]);
        state.scale_z=Math.sqrt(e[4]*e[4]+e[5]*e[5]+e[6]*e[6]);
      }
      return state;
    }
    const object = transformScratchObject;
    worldMatrix.decompose(object.position, object.quaternion, object.scale);
    return updateStateFromObject(object, placement.state, viewOffset, options);
  }

  const SELECTION_OBB_UNIT_GEO = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const obbScratchCenter = new THREE.Vector3();
  const obbScratchSize = new THREE.Vector3();
  const obbScratchQuat = new THREE.Quaternion();
  const obbScratchLocalMat = new THREE.Matrix4();
  const obbScratchWorldMat = new THREE.Matrix4();
  const obbScratchInvMat = new THREE.Matrix4();
  const obbScratchMeshBox = new THREE.Box3();
  const obbScratchLocalMeshMat = new THREE.Matrix4();

  function getLocalBoundsForPlacement(placement) {
    const visual = ensurePlacementVisualState(placement);
    if (visual.localBounds && !visual.localBounds.isEmpty()) return visual.localBounds;
    const tplBounds = instanceTemplateForTarget(placement.target)?.bounds;
    if (tplBounds && !tplBounds.isEmpty()) return tplBounds;
    const root = getVisualRoot(placement);
    if (root) {
      root.updateMatrixWorld(true);
      obbScratchInvMat.copy(root.matrixWorld).invert();
      const computed = new THREE.Box3();
      root.traverse((obj) => {
        if (!obj.isMesh || !obj.geometry) return;
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        if (!obj.geometry.boundingBox || obj.geometry.boundingBox.isEmpty()) return;
        obbScratchLocalMeshMat.multiplyMatrices(obbScratchInvMat, obj.matrixWorld);
        obbScratchMeshBox.copy(obj.geometry.boundingBox).applyMatrix4(obbScratchLocalMeshMat);
        computed.union(obbScratchMeshBox);
      });
      if (!computed.isEmpty()) {
        visual.localBounds = computed;
        return computed;
      }
    }
    return null;
  }

  function getPlacementHighlightWorldMatrix(placement) {
    const visual = ensurePlacementVisualState(placement);
    const root = visual.backend === "real" ? getVisualRoot(placement) : null;
    if (root) {
      root.updateMatrixWorld(true);
      return root.matrixWorld;
    }
    return placementRootMatrix(placement, viewOffset, obbScratchWorldMat);
  }

  function disposeSelectionHelper(helper) {
    if (!helper) return;
    helper.removeFromParent();
    if (helper.geometry && helper.geometry !== SELECTION_OBB_UNIT_GEO) {
      helper.geometry.dispose?.();
    }
    helper.material?.dispose?.();
  }

  function applySelectionHelperObb(helper, placement) {
    const lbox = getLocalBoundsForPlacement(placement);
    if (!lbox || lbox.isEmpty()) return false;
    lbox.getCenter(obbScratchCenter);
    lbox.getSize(obbScratchSize);
    obbScratchSize.set(
      Math.max(obbScratchSize.x, 0.04),
      Math.max(obbScratchSize.y, 0.04),
      Math.max(obbScratchSize.z, 0.04)
    );
    obbScratchLocalMat.compose(obbScratchCenter, obbScratchQuat, obbScratchSize);
    const worldMat = getPlacementHighlightWorldMatrix(placement);
    helper.matrix.multiplyMatrices(worldMat, obbScratchLocalMat);
    helper.matrixWorld.copy(helper.matrix);
    return true;
  }

  function syncSelectionBoxes() {
    if (!PERFORMANCE_LEGACY && selectedPlacedIds.size > SELECTION_PROMOTION_LIMIT) {
      for (const helper of selectionBoxes.values()) { disposeSelectionHelper(helper); }
      selectionBoxes.clear();
      if (!largeSelectionOutline) largeSelectionOutline = createSelectionOutline(scene);
      updateSelectionBoxes();
      return;
    }
    if (largeSelectionOutline) largeSelectionOutline.object.visible = false;
    for (const [id, helper] of selectionBoxes) {
      if (!selectedPlacedIds.has(id) || !placements.has(id)) {
        disposeSelectionHelper(helper);
        selectionBoxes.delete(id);
      }
    }
    for (const placement of selectedPlacements()) {
      const lbox = getLocalBoundsForPlacement(placement);
      const root = getVisualRoot(placement);
      const helperType = lbox && !lbox.isEmpty() ? "obb" : root ? "root" : "bounds";
      const bounds = helperType === "bounds" ? getWorldBounds(placement).clone() : null;
      if (helperType === "bounds" && (!bounds || bounds.isEmpty())) continue;
      const existing = selectionBoxes.get(placement.id);
      if (existing?.userData.selectionHelperType === helperType) continue;
      if (existing) {
        disposeSelectionHelper(existing);
        selectionBoxes.delete(placement.id);
      }
      let helper;
      if (helperType === "obb") {
        const mat = new THREE.LineBasicMaterial({
          color: 0xf3cf89,
          depthTest: false,
          transparent: true,
          opacity: 0.96,
        });
        helper = new THREE.LineSegments(SELECTION_OBB_UNIT_GEO, mat);
        helper.matrixAutoUpdate = false;
        helper.frustumCulled = false;
      } else {
        helper = helperType === "root"
          ? new THREE.BoxHelper(root, 0xf3cf89)
          : new THREE.Box3Helper(bounds, 0xf3cf89);
        helper.material.depthTest = false;
        helper.material.transparent = true;
        helper.material.opacity = 0.96;
      }
      helper.name = `Selection Box ${placement.id}`;
      helper.renderOrder = 999;
      helper.userData.selectionHelperType = helperType;
      helper.visible = placementPickable(placement);
      selectionBoxes.set(placement.id, helper);
      scene.add(helper);
    }
    updateSelectionBoxes();
  }

  let selectionShaderWarmup;
  function prepareSelectionShaders() {
    if(!selectionShaderWarmup){
      const helper=new THREE.BoxHelper();
      helper.material.depthTest=false;helper.material.transparent=true;helper.material.opacity=.96;
      // Keep one tiny template alive for the renderer lifetime, including after the
      // last visible selection helper is disposed, to retain the compiled program.
      selectionShaderWarmup={helper,ready:renderer.compileAsync(helper,camera,scene)};
    }
    return selectionShaderWarmup.ready;
  }

  function syncReferenceSelectionBoxes() {
    for (const [id, helper] of referenceSelectionBoxes) {
      if (!selectedReferenceIds.has(id) || !referenceModels.has(id)) {
        scene.remove(helper);
        helper.geometry?.dispose?.();
        helper.material?.dispose?.();
        referenceSelectionBoxes.delete(id);
      }
    }
    for (const ref of selectedReferences()) {
      if (referenceSelectionBoxes.has(ref.id)) continue;
      const helper = new THREE.BoxHelper(ref.root, 0x9fd6ff);
      helper.name = `Reference Selection Box ${ref.id}`;
      helper.material.depthTest = false;
      helper.material.transparent = true;
      helper.material.opacity = 0.92;
      helper.renderOrder = 998;
      helper.visible = !ref.hidden;
      referenceSelectionBoxes.set(ref.id, helper);
      scene.add(helper);
    }
    updateReferenceSelectionBoxes();
  }

  function updateReferenceSelectionBoxes() {
    for (const [id, helper] of referenceSelectionBoxes) {
      const ref = referenceModels.get(id);
      if (!ref) continue;
      helper.visible = !ref.hidden;
      helper.update();
    }
  }

  function updateSelectionBoxes(selected = null) {
    updateSourceHighlightOverlay();
    if (!PERFORMANCE_LEGACY && selectedPlacedIds.size > SELECTION_PROMOTION_LIMIT && largeSelectionOutline) {
      largeSelectionOutline.update(
        selected || selectedPlacements(),
        (p) => getLocalBoundsForPlacement(p) || getWorldBounds(p),
        placementPickable,
        (p) => (getLocalBoundsForPlacement(p) ? getPlacementHighlightWorldMatrix(p) : null)
      );
      return;
    }
    for (const [id, helper] of selectionBoxes) {
      const placement = placements.get(id);
      if (!placement) continue;
      helper.visible = placementPickable(placement);
      if (helper.userData.selectionHelperType === "obb") {
        applySelectionHelperObb(helper, placement);
      } else {
        const root = getVisualRoot(placement);
        if (root && helper.userData.selectionHelperType === "root") {
          helper.update();
        } else if (helper.userData.selectionHelperType === "bounds" && helper.box) {
          helper.box.copy(getWorldBounds(placement));
          helper.updateMatrixWorld(true);
        }
      }
    }
  }

  function setDuplicateNudgeModifier(active) {
    if (duplicateNudgeModifierActive === active) return;
    duplicateNudgeModifierActive = active;
    updateOrientationNudgeOverlay();
  }

  function updateOrientationNudgeOverlay() {
    if (!orientationNudgeOverlay || !renderer || !camera) return;
    if (!duplicateNudgeModifierActive || dragSession || !selectedPlacedIds.size) {
      orientationNudgeOverlay.hidden = true;
      return;
    }
    const orientedBounds = selectedOrientationBounds();
    const localBounds = orientedBoundsStageBounds(orientedBounds);
    if (!orientedBounds || !localBounds) {
      orientationNudgeOverlay.hidden = true;
      return;
    }

    const stageRect = renderer.domElement.getBoundingClientRect();
    const center = {
      x: (localBounds.left + localBounds.right) / 2,
      y: (localBounds.top + localBounds.bottom) / 2,
    };
    const width = Math.max(24, localBounds.right - localBounds.left);
    const height = Math.max(24, localBounds.bottom - localBounds.top);
    const directions = nudgeScreenDirections(orientedBounds);
    for (const direction of SMART_NUDGE_DIRECTIONS) {
      const image = orientationNudgeArrows.get(direction.id);
      if (!image) continue;
      const vector = directions[direction.id] || fallbackScreenDirection(direction);
      const length = Math.hypot(vector.x, vector.y) || 1;
      const unit = { x: vector.x / length, y: vector.y / length };
      const edgeDistance = Math.abs(unit.x) * width / 2 + Math.abs(unit.y) * height / 2;
      const distance = edgeDistance + NUDGE_ARROW_MARGIN_PX;
      const x = clamp(center.x + unit.x * distance, 24, stageRect.width - 24);
      const y = clamp(center.y + unit.y * distance, 24, stageRect.height - 24);
      image.style.left = `${x}px`;
      image.style.top = `${y}px`;
    }
    if (orientationNudgeMode) {
      orientationNudgeMode.textContent = orientationMode === "local" ? "Local Nudge" : "World Nudge";
      orientationNudgeMode.style.left = `${clamp(center.x, 52, stageRect.width - 52)}px`;
      orientationNudgeMode.style.top = `${clamp(localBounds.top - 22, 18, stageRect.height - 18)}px`;
    }
    orientationNudgeOverlay.hidden = false;
  }

  function selectedScreenBounds() {
    const bounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const placement of selectedPlacements()) {
      const placementBounds = placementScreenBounds(placement);
      if (!placementBounds) continue;
      bounds.left = Math.min(bounds.left, placementBounds.left);
      bounds.right = Math.max(bounds.right, placementBounds.right);
      bounds.top = Math.min(bounds.top, placementBounds.top);
      bounds.bottom = Math.max(bounds.bottom, placementBounds.bottom);
    }
    return Number.isFinite(bounds.left) ? bounds : null;
  }

  function selectedOrientationBounds(basis = nudgeWorldBasisVectors()) {
    const bounds = {
      basis,
      minRight: Infinity,
      maxRight: -Infinity,
      minForward: Infinity,
      maxForward: -Infinity,
      minVertical: Infinity,
      maxVertical: -Infinity,
      hasPoint: false,
    };
    for (const placement of selectedPlacements()) {
      const root = getVisualRoot(placement);
      if (root) {
        root.updateMatrixWorld(true);
        expandOrientationBoundsByObject(bounds, root);
      } else {
        expandOrientationBoundsByBox(bounds, getWorldBounds(placement));
      }
    }
    if (!bounds.hasPoint) return null;
    bounds.width = bounds.maxRight - bounds.minRight;
    bounds.depth = bounds.maxForward - bounds.minForward;
    bounds.height = bounds.maxVertical - bounds.minVertical;
    bounds.center = basis.right.clone().multiplyScalar((bounds.minRight + bounds.maxRight) / 2)
      .add(basis.forward.clone().multiplyScalar((bounds.minForward + bounds.maxForward) / 2))
      .add(basis.vertical.clone().multiplyScalar((bounds.minVertical + bounds.maxVertical) / 2));
    return bounds;
  }

  function expandOrientationBoundsByObject(bounds, object) {
    let expanded = false;
    object.traverse((child) => {
      if ((!child.isMesh && !child.isSkinnedMesh) || !child.geometry) return;
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      const box = child.geometry.boundingBox;
      if (!box || box.isEmpty()) return;
      for (const point of boxCorners(box)) {
        expandOrientationBoundsByPoint(bounds, point.applyMatrix4(child.matrixWorld));
        expanded = true;
      }
    });
    if (expanded) return;
    const fallbackBox = new THREE.Box3().setFromObject(object);
    if (fallbackBox.isEmpty()) return;
    for (const point of boxCorners(fallbackBox)) expandOrientationBoundsByPoint(bounds, point);
  }

  function expandOrientationBoundsByBox(bounds, box) {
    if (!box || box.isEmpty()) return;
    for (const point of boxCorners(box)) expandOrientationBoundsByPoint(bounds, point);
  }

  function expandOrientationBoundsByPoint(bounds, point) {
    const right = point.dot(bounds.basis.right);
    const forward = point.dot(bounds.basis.forward);
    const vertical = point.dot(bounds.basis.vertical);
    bounds.minRight = Math.min(bounds.minRight, right);
    bounds.maxRight = Math.max(bounds.maxRight, right);
    bounds.minForward = Math.min(bounds.minForward, forward);
    bounds.maxForward = Math.max(bounds.maxForward, forward);
    bounds.minVertical = Math.min(bounds.minVertical, vertical);
    bounds.maxVertical = Math.max(bounds.maxVertical, vertical);
    bounds.hasPoint = true;
  }

  function boxCorners(box) {
    return [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ];
  }

  function orientedBoundsStageBounds(bounds) {
    if (!bounds) return null;
    const screenBounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const point of orientedBoundsCorners(bounds)) {
      const screenPoint = worldToStagePoint(point);
      if (!screenPoint) continue;
      screenBounds.left = Math.min(screenBounds.left, screenPoint.x);
      screenBounds.right = Math.max(screenBounds.right, screenPoint.x);
      screenBounds.top = Math.min(screenBounds.top, screenPoint.y);
      screenBounds.bottom = Math.max(screenBounds.bottom, screenPoint.y);
    }
    return Number.isFinite(screenBounds.left) ? screenBounds : null;
  }

  function orientedBoundsCorners(bounds) {
    const corners = [];
    for (const right of [bounds.minRight, bounds.maxRight]) {
      for (const forward of [bounds.minForward, bounds.maxForward]) {
        for (const vertical of [bounds.minVertical, bounds.maxVertical]) {
          corners.push(bounds.basis.right.clone().multiplyScalar(right)
            .add(bounds.basis.forward.clone().multiplyScalar(forward))
            .add(bounds.basis.vertical.clone().multiplyScalar(vertical)));
        }
      }
    }
    return corners;
  }

  function nudgeScreenDirections(orientedBounds) {
    const center = orientedBounds.center;
    const probeDistance = Math.max(orientedBounds.width, orientedBounds.depth, orientedBounds.height, 1);
    const basis = orientedBounds.basis;
    const directions = {};
    for (const direction of SMART_NUDGE_DIRECTIONS) {
      const vector = basis.right.clone().multiplyScalar(direction.right)
        .add(basis.forward.clone().multiplyScalar(direction.forward))
        .add(basis.vertical.clone().multiplyScalar(direction.vertical));
      directions[direction.id] = projectedScreenDirection(center, vector, probeDistance) || fallbackScreenDirection(direction);
    }
    return directions;
  }

  function nudgeWorldBasisVectors() {
    if (orientationMode === "world") {
      return {
        right: new THREE.Vector3(1, 0, 0),
        forward: new THREE.Vector3(0, 0, 1),
        vertical: new THREE.Vector3(0, 1, 0),
      };
    }
    const active = activeSelectedPlacement();
    const yaw = THREE.MathUtils.degToRad(active?.state?.yaw || 0);
    return {
      right: new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)),
      forward: new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw)),
      vertical: new THREE.Vector3(0, 1, 0),
    };
  }

  function projectedScreenDirection(origin, direction, distance) {
    const start = worldToStagePoint(origin);
    const end = worldToStagePoint(origin.clone().add(direction.clone().normalize().multiplyScalar(distance)));
    if (!start || !end) return null;
    const x = end.x - start.x;
    const y = end.y - start.y;
    return Math.hypot(x, y) > 0.001 ? { x, y } : null;
  }

  function worldToStagePoint(point) {
    const projected = point.clone().project(camera);
    if (projected.z < -1 || projected.z > 1) return null;
    const stageRect = renderer.domElement.getBoundingClientRect();
    return {
      x: ((projected.x + 1) / 2) * stageRect.width,
      y: ((-projected.y + 1) / 2) * stageRect.height,
    };
  }

  function fallbackScreenDirection(direction) {
    const x = direction.right + direction.forward * 0.65;
    const y = -direction.vertical - direction.forward * 0.65;
    if (Math.hypot(x, y) > 0.001) return { x, y };
    return { x: direction.right || 1, y: 0 };
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  let gizmoAxisLock = "all"; // "all" | "x" | "y" | "z" | "xy" | "xz" | "yz" (UE axes: X=X, Y=ThreeZ, Z=ThreeY)
  let gizmoRotateSnapDeg = GIZMO_ROTATE_SNAP_DEGREES; // 0 = Free, 5, 15, 45, 90
  let gizmoAltFreeActive = false;
  let gizmoHudEl = null;

  function applyGizmoAxisLockToControls() {
    if (!transformControls) return;
    // In Rotate mode, XY ground rotation means spinning around the vertical Z/Yaw ring (Three Y).
    const effectiveLock = activeGizmoMode === "rotate" && gizmoAxisLock === "xy" ? "z" : gizmoAxisLock;
    if (effectiveLock === "x") {
      transformControls.showX = true; transformControls.showY = false; transformControls.showZ = false;
    } else if (effectiveLock === "y") {
      transformControls.showX = false; transformControls.showY = false; transformControls.showZ = true;
    } else if (effectiveLock === "z") {
      transformControls.showX = false; transformControls.showY = true; transformControls.showZ = false;
    } else if (effectiveLock === "xy") {
      // UE Horizontal Ground Plane (X + Y depth => Three X + Z)
      transformControls.showX = true; transformControls.showY = false; transformControls.showZ = true;
    } else if (effectiveLock === "xz") {
      // UE Vertical XZ Plane (Three X + Y)
      transformControls.showX = true; transformControls.showY = true; transformControls.showZ = false;
    } else if (effectiveLock === "yz") {
      // UE Vertical YZ Plane (Three Z + Y)
      transformControls.showX = false; transformControls.showY = true; transformControls.showZ = true;
    } else {
      transformControls.showX = true; transformControls.showY = true; transformControls.showZ = true;
    }
  }

  function setGizmoAxisLock(nextLock) {
    const resolved = activeGizmoMode === "rotate" && nextLock === "xy" ? "z" : nextLock;
    gizmoAxisLock = gizmoAxisLock === resolved && resolved !== "all" ? "all" : resolved;
    applyGizmoAxisLockToControls();
    syncGizmoHud();
    const isRot = activeGizmoMode === "rotate";
    const labelMap = isRot
      ? {
          all: "All Rotation Axes",
          x: "Strict Pitch (X Ring)",
          y: "Strict Roll (Y Ring)",
          z: "Strict Yaw Spin (Z Ring)",
        }
      : {
          all: "All Axes & Planes",
          x: "Strict X Axis",
          y: "Strict Y Axis",
          z: "Strict Z Axis (Vertical)",
          xy: "Strict XY Ground Plane",
          xz: "Strict XZ Vertical Plane",
          yz: "Strict YZ Vertical Plane",
        };
    showViewportNotice(`Widget Lock: ${labelMap[gizmoAxisLock] || gizmoAxisLock}`);
  }

  function setGizmoRotateSnap(deg, { notify = true } = {}) {
    const val = Math.max(0, Number(deg) || 0);
    gizmoRotateSnapDeg = val;
    syncTransformSnaps();
    syncGizmoHud();
    if (notify) showViewportNotice(val > 0 ? `Rotate Snap: ${val}°` : "Rotate Snap: Free");
    return val;
  }

  function rotateSelectedByYaw(deltaDeg) {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    pushUndoSnapshot();
    const deltaRad = THREE.MathUtils.degToRad(deltaDeg);
    if (selected.length === 1) {
      const p = selected[0];
      p.state = { ...p.state, yaw: normalizeDegrees((Number(p.state.yaw) || 0) + deltaDeg) };
      applyPlacementTransform(p);
    } else {
      const box = buildPlacementsWorldBox(selected);
      const centerUe = threeVectorToUe(box.getCenter(new THREE.Vector3()), viewOffset);
      const cos = Math.cos(deltaRad);
      const sin = Math.sin(deltaRad);
      for (const p of selected) {
        const dx = p.state.x - centerUe.x;
        const dy = p.state.y - centerUe.y;
        p.state = {
          ...p.state,
          x: centerUe.x + dx * cos - dy * sin,
          y: centerUe.y + dx * sin + dy * cos,
          yaw: normalizeDegrees((Number(p.state.yaw) || 0) + deltaDeg),
        };
        applyPlacementTransform(p);
      }
    }
    syncSelectionAttachment();
    renderInspector();
    renderPlacedList({ selectionOnly: true, transformsOnly: true });
    scheduleGroundGridUpdate();
    window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
    scheduleAutosave();
    showViewportNotice(`Rotated ${deltaDeg > 0 ? "+" : ""}${deltaDeg}°`);
    return true;
  }

  function snapSelectedRotation90() {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    pushUndoSnapshot();
    const step = 90;
    for (const p of selected) {
      const snappedYaw = normalizeDegrees(Math.round((Number(p.state.yaw) || 0) / step) * step);
      p.state = { ...p.state, pitch: 0, roll: 0, yaw: snappedYaw };
      applyPlacementTransform(p);
    }
    syncSelectionAttachment();
    renderInspector();
    renderPlacedList({ selectionOnly: true, transformsOnly: true });
    window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
    scheduleAutosave();
    showViewportNotice(selected.length === 1 ? `Leveled & Snapped Yaw to ${selected[0].state.yaw}°` : `Leveled & Snapped ${selected.length} pieces to 90°`);
    return true;
  }

  function resetSelectedRotation() {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    pushUndoSnapshot();
    for (const p of selected) {
      p.state = { ...p.state, pitch: 0, yaw: 0, roll: 0 };
      applyPlacementTransform(p);
    }
    syncSelectionAttachment();
    renderInspector();
    renderPlacedList({ selectionOnly: true, transformsOnly: true });
    window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
    scheduleAutosave();
    showViewportNotice(selected.length === 1 ? "Rotation Reset (0°, 0°, 0°)" : `Reset rotation on ${selected.length} pieces`);
    return true;
  }

  function syncGizmoHud() {
    if (!gizmoHudEl) return;
    const hasSel = selectedPlacedIds.size > 0 || selectedReferenceIds.size > 0;
    const hideInWorld = document.documentElement.classList.contains("is-zone3d-active") || Boolean(worldWorkspace?.isMap?.());
    gizmoHudEl.hidden = !hasSel || Boolean(dragSession) || hideInWorld;
    if (gizmoHudEl.hidden) return;
    const isRot = activeGizmoMode === "rotate";
    for (const btn of gizmoHudEl.querySelectorAll("[data-gizmo-mode]")) {
      btn.classList.toggle("is-active", activeGizmoMode === btn.dataset.gizmoMode);
    }
    const axisGroup = gizmoHudEl.querySelector("#gh-axis-group");
    if (axisGroup) axisGroup.hidden = !activeGizmoMode;
    const btnX = gizmoHudEl.querySelector('[data-gizmo-axis="x"]');
    const btnY = gizmoHudEl.querySelector('[data-gizmo-axis="y"]');
    const btnZ = gizmoHudEl.querySelector('[data-gizmo-axis="z"]');
    const btnXY = gizmoHudEl.querySelector('[data-gizmo-axis="xy"]');
    if (btnX) btnX.textContent = isRot ? "Pitch (X)" : "X";
    if (btnY) btnY.textContent = isRot ? "Roll (Y)" : "Y";
    if (btnZ) btnZ.textContent = isRot ? "Yaw (Z)" : "Z";
    if (btnXY) btnXY.hidden = isRot;
    for (const btn of gizmoHudEl.querySelectorAll("[data-gizmo-axis]")) {
      btn.classList.toggle("is-active", gizmoAxisLock === btn.dataset.gizmoAxis);
    }
    const rotTools = gizmoHudEl.querySelector("#gh-rot-tools");
    if (rotTools) rotTools.hidden = !isRot;
    const rotSnapSel = gizmoHudEl.querySelector("#gh-rot-snap");
    if (rotSnapSel) rotSnapSel.value = String(gizmoRotateSnapDeg);
    const snapPlugBtn = gizmoHudEl.querySelector("#gh-snap-plug");
    if (snapPlugBtn) snapPlugBtn.hidden = !activeGizmoMode || !selectedPlacedIds.size;
    const spaceBtn = gizmoHudEl.querySelector("#gh-space");
    if (spaceBtn) spaceBtn.textContent = orientationMode === "local" ? "Local (O)" : "World (O)";
    const exitBtn = gizmoHudEl.querySelector("#gh-exit");
    if (exitBtn) exitBtn.hidden = !activeGizmoMode;
    requestAnimationFrame(syncTopLeftHudStack);
  }

  function initGizmoHud() {
    if (gizmoHudEl || !els.stage) return;
    const el = document.createElement("div");
    el.id = "rsdw-gizmo-hud";
    el.className = "rsdw-gizmo-hud";
    el.hidden = true;
    el.innerHTML = `
      <span class="rsdw-gizmo-hud__label">Widget</span>
      <button type="button" data-gizmo-mode="translate" title="Strict Move Widget (G)">Move (G)</button>
      <button type="button" data-gizmo-mode="rotate" title="Strict Rotate Widget (R)">Rotate (R)</button>
      <button type="button" data-gizmo-mode="scale" title="Strict Scale Widget (Y)">Scale (Y)</button>
      <span id="gh-axis-group" class="rsdw-gizmo-hud__axes" hidden>
        <span class="rsdw-build-quickbar__sep"></span>
        <button type="button" data-gizmo-axis="all" title="Free 3D axes &amp; planes">All</button>
        <button type="button" data-gizmo-axis="x" title="Lock strictly to X axis (1 or X)">X</button>
        <button type="button" data-gizmo-axis="y" title="Lock strictly to Y axis (2 or Shift+Y)">Y</button>
        <button type="button" data-gizmo-axis="z" title="Lock strictly to Z axis / Yaw spin (3 or Z)">Z</button>
        <button type="button" data-gizmo-axis="xy" title="Lock strictly to Horizontal Ground Plane (Shift+Z)">XY Plane</button>
      </span>
      <span id="gh-rot-tools" class="rsdw-gizmo-hud__axes" hidden>
        <span class="rsdw-build-quickbar__sep"></span>
        <select id="gh-rot-snap" title="Rotation widget angle snap (hold Alt while dragging for free rotation)">
          <option value="15" selected>Snap 15°</option>
          <option value="45">Snap 45°</option>
          <option value="90">Snap 90°</option>
          <option value="5">Snap 5°</option>
          <option value="0">Free Rot</option>
        </select>
        <button type="button" id="gh-rot-ccw" title="Turn -90° Yaw ([)">-90°</button>
        <button type="button" id="gh-rot-cw" title="Turn +90° Yaw (])">+90°</button>
        <button type="button" id="gh-rot-snap90" title="Level Pitch &amp; Roll to 0° and snap Yaw to nearest 90° (Alt+Shift+R)">Snap 90°</button>
        <button type="button" id="gh-rot-reset" title="Reset Pitch, Yaw &amp; Roll to 0° (Alt+R)">Reset</button>
      </span>
      <span class="rsdw-build-quickbar__sep"></span>
      <button type="button" id="gh-snap-plug" title="Snap selected piece(s) back onto neighboring building plugs (Q)" hidden>Snap (Q)</button>
      <button type="button" id="gh-space" title="Toggle Local / World widget orientation (O)">Local (O)</button>
      <button type="button" id="gh-exit" title="Exit Widget Editing (Esc)" hidden>&times;</button>
    `;
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    for (const btn of el.querySelectorAll("[data-gizmo-mode]")) {
      btn.addEventListener("click", () => activateGizmo(btn.dataset.gizmoMode));
    }
    for (const btn of el.querySelectorAll("[data-gizmo-axis]")) {
      btn.addEventListener("click", () => setGizmoAxisLock(btn.dataset.gizmoAxis));
    }
    el.querySelector("#gh-rot-snap")?.addEventListener("change", (e) => {
      setGizmoRotateSnap(Number(e.target.value));
    });
    el.querySelector("#gh-rot-ccw")?.addEventListener("click", () => rotateSelectedByYaw(-90));
    el.querySelector("#gh-rot-cw")?.addEventListener("click", () => rotateSelectedByYaw(90));
    el.querySelector("#gh-rot-snap90")?.addEventListener("click", () => snapSelectedRotation90());
    el.querySelector("#gh-rot-reset")?.addEventListener("click", () => resetSelectedRotation());
    el.querySelector("#gh-snap-plug")?.addEventListener("click", () => snapSelected());
    el.querySelector("#gh-space")?.addEventListener("click", () => {
      toggleOrientationMode();
      syncGizmoHud();
    });
    el.querySelector("#gh-exit")?.addEventListener("click", () => {
      clearActiveGizmo();
      showViewportNotice("Widget Editing Off");
    });
    els.stage.appendChild(el);
    gizmoHudEl = el;
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => syncTopLeftHudStack());
      ro.observe(el);
    }
  }

  function syncTransformControlMode() {
    if (!transformControls) return;
    const selected = selectedPlacements();
    const selectedRefs = selectedReferences();
    const hasSelection = selected.length > 0 || selectedRefs.length > 0;
    transformControls.setSpace(orientationMode);
    if (activeGizmoMode === "scale" && selected.length && !selected.every(canScalePlacement)) {
      activeGizmoMode = "";
    }
    if (!activeGizmoMode || !hasSelection) {
      transformControls.detach();
      gizmoAxisLock = "all";
      transformControls.showX = true;
      transformControls.showY = true;
      transformControls.showZ = true;
      syncTransformSnaps();
      syncGizmoHud();
      if (controls && previewPreviousEnableZoom === null) controls.enableZoom = true;
      return;
    }
    transformControls.setMode(activeGizmoMode);
    applyGizmoAxisLockToControls();
    syncTransformSnaps();
    syncGizmoHud();
  }

  function updateGizmoSnapModifierFromEvent(event) {
    const nextCtrl = Boolean(event.ctrlKey || event.metaKey);
    const nextAlt = Boolean(event.altKey);
    if (gizmoSnapModifierActive === nextCtrl && gizmoAltFreeActive === nextAlt) return;
    gizmoSnapModifierActive = nextCtrl;
    gizmoAltFreeActive = nextAlt;
    syncTransformSnaps();
  }

  function setGizmoSnapModifier(active) {
    if (gizmoSnapModifierActive === active && !active && !gizmoAltFreeActive) return;
    gizmoSnapModifierActive = active;
    if (!active) gizmoAltFreeActive = false;
    syncTransformSnaps();
  }

  function syncTransformSnaps() {
    if (!transformControls) return;
    const ctrlSnap = Boolean(gizmoSnapModifierActive);
    const altFree = Boolean(gizmoAltFreeActive);
    const tStepCm = altFree ? 0 : (builderGridStepCm > 0 ? builderGridStepCm : (ctrlSnap ? GIZMO_TRANSLATE_SNAP_CM : 0));
    const rStepDeg = altFree ? 0 : (gizmoRotateSnapDeg > 0 ? gizmoRotateSnapDeg : (ctrlSnap ? GIZMO_ROTATE_SNAP_DEGREES : 0));
    const sStep = altFree ? 0 : (ctrlSnap ? GIZMO_SCALE_SNAP : 0);
    transformControls.setTranslationSnap(tStepCm > 0 ? tStepCm * UNIT_SCALE : null);
    transformControls.setRotationSnap(rStepDeg > 0 ? THREE.MathUtils.degToRad(rStepDeg) : null);
    transformControls.setScaleSnap(sStep > 0 ? sStep : null);
  }

  function activateGizmo(mode) {
    const nextMode = ["translate", "rotate", "scale"].includes(mode) ? mode : "";
    if (!selectedPlacedIds.size && !selectedReferenceIds.size) {
      if (nextMode) showViewportNotice("Select an object first to activate Widget Editing");
      return;
    }
    if (activeGizmoMode === nextMode) {
      clearActiveGizmo();
      showViewportNotice("Widget Editing Off");
      return;
    }
    if (nextMode === "scale") {
      const selected = selectedPlacements();
      if (selected.length && !selected.every(canScalePlacement)) {
        activeGizmoMode = "";
        syncSelectionAttachment();
        renderScaleOverrideMessage();
        return;
      }
    }
    activeGizmoMode = nextMode;
    gizmoAxisLock = "all";
    if (controls && previewPreviousEnableZoom === null) controls.enableZoom = true;
    syncSelectionAttachment();
    syncGizmoHud();
    const modeLabel =
      nextMode === "translate"
        ? "Move Widget (G) — X/Y/Z or Shift+Z (XY Plane) • Q Snap"
        : nextMode === "rotate"
          ? `Rotate Widget (R) — Snap ${gizmoRotateSnapDeg ? `${gizmoRotateSnapDeg}°` : "Free"} • [ / ] ±90° • Alt+Shift+R Level`
          : "Scale Widget (S) — X/Y/Z Axis Lock";
    showViewportNotice(modeLabel);
  }

  function clearActiveGizmo() {
    activeGizmoMode = "";
    syncTransformControlMode();
  }

  function toggleSelectAll() {
    if (selectedPlacedIds.size === placements.size && placements.size > 0) {
      setSelection([]);
      return;
    }
    setSelection(Array.from(placements.keys()));
  }

  function renderInspector() {
    const selected = selectedPlacements();
    const ref = selectedReference();
    const placement = selectedPlacement();
    const hasSingleSelection = selected.length === 1;
    if (ref) {
      els.setAnchor.disabled = true;
      els.clearAnchor.disabled = !anchorPieceId;
      for (const input of els.transformInputs) {
        input.disabled = true;
        input.value = "";
      }
      els.selectionTitle.textContent = ref.name;
      els.selectionMeta.textContent = `Reference Model | ${ref.hidden ? "Hidden" : "Visible"} | Not exported`;
      return;
    }
    els.setAnchor.disabled = !hasSingleSelection || placement.target.asset_kind !== "building_piece";
    els.clearAnchor.disabled = !anchorPieceId;
    for (const input of els.transformInputs) {
      const key = input.dataset.transform;
      const scaleLocked = hasSingleSelection && key.startsWith("scale") && !canScalePlacement(placement);
      input.disabled = !hasSingleSelection || scaleLocked;
      if (!hasSingleSelection) {
        input.value = "";
      } else {
        input.value = roundValue(placement.state[key], key.startsWith("scale") ? 4 : 3);
      }
    }
    if (!selected.length) {
      els.selectionTitle.textContent = "No Selection";
      els.selectionMeta.textContent = "Select an object";
      syncBuilderQuickBar?.();
      return;
    }
    if (!hasSingleSelection) {
      els.selectionTitle.textContent = `${selected.length} Selected`;
      els.selectionMeta.textContent = "Transform selected objects as a group";
      syncBuilderQuickBar?.();
      return;
    }
    els.selectionTitle.textContent = placement.target.display_name;
    els.selectionMeta.textContent = `${kindLabel(placement.target.asset_kind)} | ${placement.target.catalog_path}`;
    syncBuilderQuickBar?.();
  }

  function placedGroupId(placement) {
    return placement.target.target_id || placement.target.asset_stem || placement.target.display_name;
  }

  function normalizeUiCollectionId(id) {
    const text = String(id || "");
    if (!text) return UNASSIGNED_COLLECTION_ID;
    return uiCollections.some((collection) => collection.id === text) ? text : UNASSIGNED_COLLECTION_ID;
  }

  function cleanCollectionName(value) {
    return String(value || "").trim().replace(/\s+/g, " ").slice(0, 48);
  }

  function collectionById(id) {
    return uiCollections.find((collection) => collection.id === id) || null;
  }

  function collectionLabel(id) {
    return id ? (collectionById(id)?.name || "Collection") : "Unassigned";
  }

  function selectedPlacementsForCollections() {
    return selectedPlacements().filter(Boolean);
  }

  function selectPlacementIds(ids, options = {}) {
    const validIds = Array.from(ids || []).filter((id) => placements.has(id));
    const mode = options.mode || "replace";
    const next = mode === "replace" ? new Set() : new Set(selectedPlacedIds);
    if (mode === "subtract") {
      for (const id of validIds) next.delete(id);
    } else {
      for (const id of validIds) next.add(id);
    }
    const activeId = options.activeId && next.has(options.activeId)
      ? options.activeId
      : validIds.find((id) => next.has(id)) || "";
    setSelection(next, { activeId });
  }

  function selectPlacedCollection(section, event) {
    if (!section?.placements?.length) return;
    const mode = selectionModifierFromEvent(event);
    selectPlacementIds(section.placements.map((placement) => placement.id), { mode });
    const verb = mode === "subtract" ? "Removed" : mode === "add" ? "Added" : "Selected";
    showViewportNotice(`${verb} ${section.name}`);
  }

  function placedAssetGroupCollapseId(collectionId, groupId) {
    return `collection:${collectionId || "unassigned"}:asset:${groupId}`;
  }

  function makePlacedCollectionSections() {
    const sections = [
      {
        id: UNASSIGNED_COLLECTION_ID,
        name: "Unassigned",
        order: -1,
        collapsed: unassignedCollectionCollapsed,
        isUnassigned: true,
        placements: [],
        hiddenCount: 0,
        selectedCount: 0,
      },
    ];
    for (const collection of uiCollections.slice().sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      sections.push({
        id: collection.id,
        name: collection.name,
        order: collection.order,
        collapsed: Boolean(collection.collapsed),
        isUnassigned: false,
        placements: [],
        hiddenCount: 0,
        selectedCount: 0,
      });
    }
    const byId = new Map(sections.map((section) => [section.id, section]));
    for (const placement of placements.values()) {
      placement.uiCollectionId = normalizeUiCollectionId(placement.uiCollectionId);
      const section = byId.get(placement.uiCollectionId) || byId.get(UNASSIGNED_COLLECTION_ID);
      section.placements.push(placement);
      if (placement.hidden) section.hiddenCount += 1;
      if (selectedPlacedIds.has(placement.id)) section.selectedCount = (section.selectedCount || 0) + 1;
    }
    return sections;
  }

  function placedGroups(rows = placements.values()) {
    const groups = new Map();
    for (const placement of rows) {
      const id = placedGroupId(placement);
      if (!groups.has(id)) {
        groups.set(id, {
          id,
          target: placement.target,
          placements: [],
          selectedCount: 0,
          hiddenCount: 0,
        });
      }
      const group = groups.get(id);
      group.placements.push(placement);
      if (selectedPlacedIds.has(placement.id)) group.selectedCount += 1;
      if (placement.hidden) group.hiddenCount += 1;
    }
    return Array.from(groups.values())
      .sort((a, b) => a.target.display_name.localeCompare(b.target.display_name, undefined, { numeric: true }));
  }

  function syncCollectionControls() {
    if (!els.placedCollectionSelect) return;
    const selected = selectedPlacementsForCollections();
    const hasSelection = selected.length > 0;
    els.placedCollectionSelect.textContent = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = uiCollections.length ? "Move Selected To..." : "No Collections";
    els.placedCollectionSelect.appendChild(placeholder);
    for (const collection of uiCollections.slice().sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const option = document.createElement("option");
      option.value = collection.id;
      option.textContent = collection.name;
      els.placedCollectionSelect.appendChild(option);
    }
    els.placedCollectionSelect.value = "";
    els.placedCollectionSelect.disabled = !hasSelection || !uiCollections.length;
    syncCollectionMoveButton();
    if (els.placedRemoveFromCollection) {
      els.placedRemoveFromCollection.disabled = !selected.some((placement) => placement.uiCollectionId);
    }
  }

  function syncCollectionMoveButton() {
    if (!els.placedMoveSelected) return;
    const hasSelection = selectedPlacementsForCollections().length > 0;
    els.placedMoveSelected.disabled = !hasSelection || !els.placedCollectionSelect?.value;
  }

  function isCollectionDialogOpen() {
    return Boolean(activeCollectionDialog);
  }

  function closeCollectionDialog(result) {
    if (!activeCollectionDialog) return;
    const dialog = activeCollectionDialog;
    activeCollectionDialog = null;
    els.collectionDialog.hidden = true;
    els.collectionDialogSubmit.classList.remove("themed-dialog__button--danger");
    els.collectionDialogSubmit.classList.add("themed-dialog__button--primary");
    els.collectionDialogSecondary.hidden = true;
    els.collectionDialogSecondary.textContent = "";
    if (dialog.previousFocus?.focus) dialog.previousFocus.focus({ preventScroll: true });
    dialog.resolve(result);
  }

  function openCollectionDialog({
    eyebrow = "Placed Collections",
    title,
    message = "",
    label = "Collection Name",
    defaultValue = "",
    confirmLabel = "Create",
    confirmValue = true,
    secondaryLabel = "",
    secondaryValue = "secondary",
    cancelLabel = "Cancel",
    showInput = true,
    choices = [],
    choiceValue = "",
    danger = false,
  }) {
    if (!els.collectionDialog) return Promise.resolve(null);
    if (activeCollectionDialog) closeCollectionDialog(null);
    els.collectionDialogEyebrow.textContent = eyebrow;
    els.collectionDialogTitle.textContent = title;
    els.collectionDialogMessage.textContent = message;
    els.collectionDialogLabel.textContent = label;
    els.collectionDialogInput.value = defaultValue;
    els.collectionDialogField.hidden = !showInput;
    els.collectionDialogChoiceField.hidden = !choices.length;
    els.collectionDialogChoice.replaceChildren(...choices.map(choice => {
      const option = document.createElement("option"); option.value = choice.value; option.textContent = choice.label; return option;
    }));
    els.collectionDialogChoice.value = choiceValue || choices[0]?.value || "";
    els.collectionDialogCancel.textContent = cancelLabel;
    els.collectionDialogSubmit.textContent = confirmLabel;
    els.collectionDialogSecondary.textContent = secondaryLabel;
    els.collectionDialogSecondary.hidden = !secondaryLabel;
    els.collectionDialogSubmit.classList.toggle("themed-dialog__button--danger", danger);
    els.collectionDialogSubmit.classList.toggle("themed-dialog__button--primary", !danger);
    els.collectionDialog.hidden = false;
    return new Promise((resolve) => {
      activeCollectionDialog = {
        resolve,
        showInput,
        hasChoices: choices.length > 0,
        confirmValue,
        secondaryValue,
        previousFocus: document.activeElement,
      };
      window.requestAnimationFrame(() => {
        if (showInput) {
          els.collectionDialogInput.focus();
          els.collectionDialogInput.select();
        } else if (choices.length) {
          els.collectionDialogChoice.focus();
        } else {
          els.collectionDialogSubmit.focus();
        }
      });
    });
  }

  async function newCollectionName(defaultName = "New Collection", options = {}) {
    const raw = await openCollectionDialog({
      title: options.title || "New Collection",
      message: options.message || "Create a custom section for organizing placed objects. This only affects your browser view.",
      label: "Collection Name",
      defaultValue: defaultName,
      confirmLabel: options.confirmLabel || "Create",
    });
    if (raw === null) return "";
    return cleanCollectionName(raw);
  }

  async function chooseImportMode() {
    return openCollectionDialog({
      eyebrow: "Build Import",
      title: "Import Build JSON",
      message: placements.size
        ? "Import replaces the current scene. Append keeps your current scene and adds the selected JSON."
        : "Import opens the selected JSON. Append is also available for adding into the current scene.",
      confirmLabel: "Import",
      confirmValue: "replace",
      secondaryLabel: "Append",
      secondaryValue: "append",
      showInput: false,
      danger: placements.size > 0,
    });
  }

  async function createUiCollection() {
    const name = await newCollectionName(`Collection ${uiCollections.length + 1}`, {
      title: "New Collection",
      confirmLabel: "Create",
    });
    if (!name) return;
    pushUndoSnapshot();
    const id = `collection_${nextUiCollectionId++}`;
    uiCollections.push({
      id,
      name,
      order: uiCollections.length,
      collapsed: false,
    });
    renderPlacedList();
    updateCounters();
    showViewportNotice("Collection Created");
  }

  async function renameUiCollection(id) {
    const collection = collectionById(id);
    if (!collection) return;
    const name = await newCollectionName(collection.name, {
      title: "Rename Collection",
      message: "Rename this placed-object collection. Exports are not affected.",
      confirmLabel: "Rename",
    });
    if (!name || name === collection.name) return;
    pushUndoSnapshot();
    collection.name = name;
    renderPlacedList();
    updateCounters();
    showViewportNotice("Collection Renamed");
  }

  async function deleteUiCollection(id) {
    const collection = collectionById(id);
    if (!collection) return;
    const confirmed = await openCollectionDialog({
      title: "Delete Collection",
      message: `Delete "${collection.name}"? Objects stay in the build and move back to Unassigned.`,
      confirmLabel: "Delete",
      showInput: false,
      danger: true,
    });
    if (!confirmed) return;
    pushUndoSnapshot();
    for (const placement of placements.values()) {
      if (placement.uiCollectionId === id) placement.uiCollectionId = UNASSIGNED_COLLECTION_ID;
    }
    uiCollections = uiCollections.filter((item) => item.id !== id);
    renderPlacedList();
    updateCounters();
    showViewportNotice("Collection Deleted");
  }

  function setUiCollectionCollapsed(id, collapsed) {
    if (id) {
      const collection = collectionById(id);
      if (!collection) return;
      collection.collapsed = Boolean(collapsed);
    } else {
      unassignedCollectionCollapsed = Boolean(collapsed);
    }
    renderPlacedList();
    updateSourceHighlightOverlay();
    window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
    scheduleAutosave();
  }

  function movePlacementsToUiCollection(rows, id) {
    const collectionId = normalizeUiCollectionId(id);
    const movers = rows.filter((placement) => placement && placement.uiCollectionId !== collectionId);
    if (!movers.length) return;
    pushUndoSnapshot();
    for (const placement of movers) placement.uiCollectionId = collectionId;
    renderPlacedList();
    updateCounters();
    showViewportNotice(collectionId ? `Moved to ${collectionLabel(collectionId)}` : "Moved to Unassigned");
  }

  function moveSelectedToChosenCollection() {
    const id = els.placedCollectionSelect?.value || "";
    if (!id) return;
    movePlacementsToUiCollection(selectedPlacementsForCollections(), id);
  }

  function removeSelectedFromUiCollection() {
    movePlacementsToUiCollection(selectedPlacementsForCollections(), UNASSIGNED_COLLECTION_ID);
  }

  function uiCollectionStateFromSnapshot(snapshot = {}) {
    const seen = new Set();
    const collections = [];
    for (const row of snapshot.ui_collections || []) {
      const id = String(row?.id || "").trim();
      const name = cleanCollectionName(row?.name || "");
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      collections.push({
        id,
        name,
        order: Number.isFinite(Number(row.order)) ? Number(row.order) : collections.length,
        collapsed: Boolean(row.collapsed),
      });
    }
    let maxGeneratedId = 0;
    for (const collection of collections) {
      const match = /^collection_(\d+)$/.exec(collection.id);
      if (match) maxGeneratedId = Math.max(maxGeneratedId, Number(match[1] || 0));
    }
    return {
      collections,
      unassignedCollapsed: Boolean(snapshot.unassigned_collection_collapsed),
      closedGroupIds: new Set(Array.isArray(snapshot.closed_placed_group_ids) ? snapshot.closed_placed_group_ids.map(String) : []),
      nextId: Math.max(Number(snapshot.next_ui_collection_id || 1), maxGeneratedId + 1, 1),
    };
  }

  function applyUiCollectionState(state) {
    uiCollections = state.collections || [];
    unassignedCollectionCollapsed = Boolean(state.unassignedCollapsed);
    closedPlacedGroupIds = state.closedGroupIds instanceof Set ? new Set(state.closedGroupIds) : new Set();
    nextUiCollectionId = Math.max(Number(state.nextId || 1), 1);
  }

  function referenceNameFromFile(file) {
    return String(file?.name || "Reference Model").replace(/\.(glb|gltf)$/i, "") || "Reference Model";
  }

  function normalizeReferencePath(path) {
    return String(path || "").replace(/\\/g, "/").replace(/^\.?\//, "").toLowerCase();
  }

  function referenceObjectUrl(file, objectUrls) {
    if (!objectUrls.has(file)) objectUrls.set(file, URL.createObjectURL(file));
    return objectUrls.get(file);
  }

  function referenceLoadingManager(files, objectUrls) {
    const manager = new THREE.LoadingManager();
    const byPath = new Map();
    for (const file of files) {
      byPath.set(normalizeReferencePath(file.name), file);
      if (file.webkitRelativePath) byPath.set(normalizeReferencePath(file.webkitRelativePath), file);
    }
    manager.setURLModifier((url) => {
      if (/^(blob:|data:|https?:)/i.test(url)) return url;
      const clean = normalizeReferencePath(decodeURIComponent(url.split(/[?#]/)[0] || ""));
      const basename = clean.split("/").pop();
      const file = byPath.get(clean) || byPath.get(basename);
      return file ? referenceObjectUrl(file, objectUrls) : url;
    });
    return manager;
  }

  async function importReferenceFiles(fileList) {
    const files = Array.from(fileList || []);
    const primary = files.find((file) => /\.(glb|gltf)$/i.test(file.name));
    if (!primary) {
      els.assetStatus.textContent = "Select a .glb or .gltf reference model";
      return;
    }
    const objectUrls = new Map();
    setLoading(true);
    try {
      els.assetStatus.textContent = `Importing reference ${primary.name}`;
      const refLoader = new GLTFLoader(referenceLoadingManager(files, objectUrls));
      if (dracoLoader) refLoader.setDRACOLoader(dracoLoader);
      const gltf = await refLoader.loadAsync(referenceObjectUrl(primary, objectUrls));
      const id = `ref_${nextReferenceId++}`;
      const name = referenceNameFromFile(primary);
      const root = new THREE.Group();
      root.name = name;
      root.userData.referenceId = id;
      const sceneRoot = gltf.scene || new THREE.Group();
      sceneRoot.name = `${name} Source`;
      root.add(sceneRoot);
      root.position.copy(controls?.target || new THREE.Vector3());
      root.traverse((child) => {
        child.userData.referenceId = id;
        if (child.isMesh) child.frustumCulled = false;
      });
      setObjectSolidView(root, solidViewEnabled);
      referenceGroup.add(root);
      const ref = {
        id,
        name,
        root,
        hidden: false,
        fileName: primary.name,
        objectUrls: Array.from(objectUrls.values()),
      };
      referenceModels.set(id, ref);
      selectReference(id);
      focusCameraOnReference(ref, { notify: false });
      showViewportNotice("Reference Imported");
      worldWorkspace?.markChanged();
      els.assetStatus.textContent = `Imported reference ${primary.name}`;
    } catch (error) {
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      console.error(error);
      els.assetStatus.textContent = `Reference import failed: ${error.message}`;
    } finally {
      setLoading(false);
    }
  }

  function setReferenceHidden(ref, hidden) {
    if (!ref) return;
    ref.hidden = Boolean(hidden);
    ref.root.visible = !ref.hidden;
    syncReferenceSelectionBoxes();
    renderInspector();
    renderPlacedList();
    showViewportNotice(ref.hidden ? "Reference Hidden" : "Reference Shown");
  }

  function setReferencesHidden(rows, hidden) {
    const refs = rows.filter((ref) => ref && ref.hidden !== Boolean(hidden));
    if (!refs.length) return;
    for (const ref of refs) {
      ref.hidden = Boolean(hidden);
      ref.root.visible = !ref.hidden;
    }
    syncReferenceSelectionBoxes();
    renderInspector();
    renderPlacedList();
    showViewportNotice(hidden ? `Hidden ${refs.length}` : `Shown ${refs.length}`);
  }

  function disposeReference(ref) {
    if (!ref) return;
    referenceGroup.remove(ref.root);
    setObjectSolidView(ref.root, false);
    ref.root.traverse((obj) => {
      obj.geometry?.dispose?.();
      const materials = obj.material ? (Array.isArray(obj.material) ? obj.material : [obj.material]) : [];
      for (const material of materials) material.dispose?.();
    });
    for (const url of ref.objectUrls || []) URL.revokeObjectURL(url);
    referenceModels.delete(ref.id);
    selectedReferenceIds.delete(ref.id);
    const helper = referenceSelectionBoxes.get(ref.id);
    if (helper) {
      scene.remove(helper);
      helper.geometry?.dispose?.();
      helper.material?.dispose?.();
      referenceSelectionBoxes.delete(ref.id);
    }
  }

  function renderReferenceRow(ref) {
    const row = document.createElement("div");
    row.className = `placed-row placed-row--reference${selectedReferenceIds.has(ref.id) ? " is-active" : ""}${ref.hidden ? " is-hidden" : ""}`;
    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "placed-select";
    selectButton.innerHTML = `
      <span>
        <span class="placed-name"></span>
        <span class="placed-meta"></span>
      </span>
    `;
    selectButton.querySelector(".placed-name").textContent = ref.name;
    selectButton.querySelector(".placed-meta").textContent = "Reference model | not exported";
    selectButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      selectReference(ref.id);
    });
    const visibilityButton = createPlacedVisibilityButton({
      hidden: ref.hidden,
      label: ref.name,
      onClick: () => setReferenceHidden(ref, !ref.hidden),
    });
    const kind = document.createElement("span");
    kind.className = "asset-kind";
    kind.textContent = "Ref";
    row.append(selectButton, visibilityButton, kind);
    return row;
  }

  function renderReferenceList() {
    if (!referenceModels.size) return;
    const refs = Array.from(referenceModels.values()).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const groupId = "__references__";
    const isOpen = !closedPlacedGroupIds.has(groupId);
    const wrapper = document.createElement("section");
    wrapper.className = `placed-group placed-group--references${isOpen ? " is-open" : ""}`;
    const header = document.createElement("div");
    header.className = "placed-group-header";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "placed-group-toggle";
    toggle.setAttribute("aria-expanded", String(isOpen));
    const hiddenCount = refs.filter((ref) => ref.hidden).length;
    const hiddenText = hiddenCount ? `, ${hiddenCount.toLocaleString()} hidden` : "";
    toggle.innerHTML = `
      <span class="placed-group-caret" aria-hidden="true"></span>
      <span>
        <span class="placed-name">Reference Models</span>
        <span class="placed-meta">${refs.length.toLocaleString()} imported${hiddenText}</span>
      </span>
    `;
    const toggleOpen = () => {
      if (isOpen) closedPlacedGroupIds.add(groupId);
      else closedPlacedGroupIds.delete(groupId);
      renderPlacedList();
    };
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleOpen();
    });
    header.addEventListener("click", (event) => {
      if (event.target?.closest?.(".placed-visibility")) return;
      event.preventDefault();
      event.stopPropagation();
      toggleOpen();
    });
    const allHidden = hiddenCount === refs.length;
    const visibilityButton = createPlacedVisibilityButton({
      hidden: allHidden,
      label: "reference models",
      onClick: () => setReferencesHidden(refs, !allHidden),
    });
    header.append(toggle, visibilityButton);
    wrapper.appendChild(header);
    if (isOpen) {
      const body = document.createElement("div");
      body.className = "placed-group-body";
      for (const ref of refs) body.appendChild(renderReferenceRow(ref));
      wrapper.appendChild(body);
    }
    els.placedList.appendChild(wrapper);
  }

  function createPlacedVisibilityButton({ hidden, label, onClick }) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `placed-visibility${hidden ? " is-hidden" : ""}`;
    button.title = hidden ? `Hidden, click to show ${label}` : `Visible, click to hide ${label}`;
    button.setAttribute("aria-label", button.title);
    const img = document.createElement("img");
    img.src = hidden ? HIDE_ICON_URL : SHOW_ICON_URL;
    img.alt = "";
    img.draggable = false;
    button.appendChild(img);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function setPlacementsHidden(rows, hidden, { recordUndo = true } = {}) {
    const affected = rows.filter((placement) => placement && placement.hidden !== Boolean(hidden));
    if (!affected.length) return;
    if (recordUndo) pushUndoSnapshot();
    for (const placement of affected) setPlacementHidden(placement, hidden);
    syncSelectionBoxes();
    renderInspector();
    renderPlacedList();
    scheduleGroundGridUpdate();
    updateCounters();
    scheduleAutosave();
    const action = hidden ? "Hidden" : "Shown";
    showViewportNotice(affected.length === 1 ? action : `${action} ${affected.length}`);
  }

  function togglePlacementHidden(placement) {
    if (!placement) return;
    setPlacementsHidden([placement], !placement.hidden);
  }

  function toggleSelectedHidden() {
    const refs = selectedReferences();
    if (refs.length) {
      const shouldHideRefs = refs.some((ref) => !ref.hidden);
      setReferencesHidden(refs, shouldHideRefs);
      return;
    }
    const selected = selectedPlacements();
    if (!selected.length) return;
    const shouldHide = selected.some((placement) => !placement.hidden);
    setPlacementsHidden(selected, shouldHide);
  }

  const visiblePlacedRows = new Set();
  let placedRowsObserver;
  function refreshPlacedRowCoordinates(row,placement) {
    const text = `${roundValue(placement.state.x)}, ${roundValue(placement.state.y)}, ${roundValue(placement.state.z)}`;
    const meta = row.querySelector(".placed-meta");
    if (meta.textContent !== text) meta.textContent = text;
  }

  function observePlacedRow(row) {
    if(typeof IntersectionObserver === "undefined")return;
    placedRowsObserver ||= new IntersectionObserver(entries=>{
      for(const entry of entries){
        const element=entry.target;
        if(entry.isIntersecting&&els.placedList.contains(element)){
          visiblePlacedRows.add(element);
          const placement=placements.get(element.dataset.placementId);
          if(placement)refreshPlacedRowCoordinates(element,placement);
        }else visiblePlacedRows.delete(element);
      }
    },{root:els.placedList,rootMargin:"100px 0px"});
    placedRowsObserver.observe(row);
  }

  function renderPlacedRow(placement) {
    const row = document.createElement("div");
    row.dataset.placementId = placement.id;
    observePlacedRow(row);
    row.className = `placed-row${hasSelection(placement.id) ? " is-active" : ""}${placement.hidden ? " is-hidden" : ""}`;

    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "placed-select";
    selectButton.innerHTML = `
      <span>
        <span class="placed-name"></span>
        <span class="placed-meta"></span>
      </span>
    `;
    selectButton.querySelector(".placed-name").textContent = placement.target.display_name;
    selectButton.querySelector(".placed-meta").textContent =
      `${roundValue(placement.state.x)}, ${roundValue(placement.state.y)}, ${roundValue(placement.state.z)}`;
    selectButton.addEventListener("click", (event) => {
      if (event.shiftKey && lastPlacedListClickedId && lastPlacedListClickedId !== placement.id) {
        const allBtns = Array.from(document.querySelectorAll("#placed-list .placed-row[data-placement-id]"));
        const ids = allBtns.map((el) => el.dataset.placementId).filter(Boolean);
        const a = ids.indexOf(lastPlacedListClickedId);
        const b = ids.indexOf(placement.id);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          const rangeIds = ids.slice(lo, hi + 1);
          const next = new Set(event.ctrlKey || event.metaKey || multiSelectMode ? selectedPlacedIds : []);
          for (const rid of rangeIds) next.add(rid);
          setSelection(next, { activeId: placement.id });
          return;
        }
      }
      const mode = selectionModifierFromEvent(event);
      lastPlacedListClickedId = placement.id;
      if (mode === "subtract") {
        subtractSelection(placement.id);
        return;
      }
      selectPlacement(placement.id, { toggle: mode === "add" });
    });

    const visibilityButton = createPlacedVisibilityButton({
      hidden: placement.hidden,
      label: placement.target.display_name,
      onClick: () => togglePlacementHidden(placement),
    });
    const kind = document.createElement("span");
    kind.className = "asset-kind";
    kind.textContent = kindLabel(placement.target.asset_kind);
    row.append(selectButton, visibilityButton, kind);
    return row;
  }

  function renderPlacedGroup(group, parent, collectionId, rowState) {
    const hasGroupHeader = group.placements.length > 1;
    let groupBody = parent;
    let isOpen = true;
    if (hasGroupHeader) {
      const collapseId = placedAssetGroupCollapseId(collectionId, group.id);
      isOpen = !closedPlacedGroupIds.has(collapseId);
      const wrapper = document.createElement("section");
      wrapper.className = `placed-group${isOpen ? " is-open" : ""}`;
      const header = document.createElement("div");
      header.className = "placed-group-header";

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "placed-group-toggle";
      toggle.setAttribute("aria-expanded", String(isOpen));
      const hiddenText = group.hiddenCount ? `, ${group.hiddenCount.toLocaleString()} hidden` : "";
      const toggleGroupOpen = () => {
        if (isOpen) closedPlacedGroupIds.add(collapseId);
        else closedPlacedGroupIds.delete(collapseId);
        renderPlacedList();
      };
      toggle.innerHTML = `
        <span class="placed-group-caret" aria-hidden="true"></span>
        <span>
          <span class="placed-name"></span>
          <span class="placed-meta"></span>
        </span>
      `;
      toggle.querySelector(".placed-name").textContent = group.target.display_name;
      toggle.querySelector(".placed-meta").textContent =
        `${group.placements.length.toLocaleString()} ${kindPluralLabel(group.target.asset_kind)}${hiddenText}`;
      toggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleGroupOpen();
      });
      header.addEventListener("click", (event) => {
        if (event.target?.closest?.(".placed-visibility")) return;
        event.preventDefault();
        event.stopPropagation();
        toggleGroupOpen();
      });

      const allHidden = group.hiddenCount === group.placements.length;
      const visibilityButton = createPlacedVisibilityButton({
        hidden: allHidden,
        label: `${group.target.display_name} group`,
        onClick: () => setPlacementsHidden(group.placements, !allHidden),
      });
      header.append(toggle, visibilityButton);
      groupBody = document.createElement("div");
      groupBody.className = "placed-group-body";
      wrapper.append(header, groupBody);
      parent.appendChild(wrapper);
    }

    if (!isOpen) return;
    for (const placement of group.placements) {
      if (rowState.shownRows >= placedListVisibleLimit) {
        rowState.capped = true;
        break;
      }
      groupBody.appendChild(renderPlacedRow(placement));
      rowState.shownRows += 1;
    }
  }

  function renderCollectionActions(section, header) {
    const allHidden = section.placements.length > 0 && section.hiddenCount === section.placements.length;
    const visibilityButton = createPlacedVisibilityButton({
      hidden: allHidden,
      label: `${section.name} collection`,
      onClick: () => setPlacementsHidden(section.placements, !allHidden),
    });
    visibilityButton.disabled = !section.placements.length;
    header.appendChild(visibilityButton);
    if (section.isUnassigned) return;

    const rename = document.createElement("button");
    rename.type = "button";
    rename.className = "placed-group-action";
    rename.textContent = "Rename";
    rename.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      renameUiCollection(section.id);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "placed-group-action";
    remove.textContent = "Delete";
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      deleteUiCollection(section.id);
    });
    header.append(rename, remove);
  }

  function renderPlacedCollection(section, rowState) {
    const isOpen = !section.collapsed;
    const wrapper = document.createElement("section");
    wrapper.dataset.collectionId = section.id;
    wrapper.className = `placed-group placed-collection${section.isUnassigned ? " placed-collection--unassigned" : ""}${isOpen ? " is-open" : ""}${section.selectedCount ? " is-active" : ""}`;
    const header = document.createElement("div");
    header.className = "placed-group-header";
    const caretToggle = document.createElement("button");
    caretToggle.type = "button";
    caretToggle.className = "placed-group-caret-toggle";
    caretToggle.setAttribute("aria-expanded", String(isOpen));
    caretToggle.setAttribute("aria-label", `${isOpen ? "Collapse" : "Expand"} ${section.name}`);
    caretToggle.title = `${isOpen ? "Collapse" : "Expand"} ${section.name}`;
    caretToggle.innerHTML = `<span class="placed-group-caret" aria-hidden="true"></span>`;
    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "placed-group-select";
    selectButton.disabled = !section.placements.length;
    const hiddenText = section.hiddenCount ? `, ${section.hiddenCount.toLocaleString()} hidden` : "";
    const selectedText = section.selectedCount ? `, ${section.selectedCount.toLocaleString()} selected` : "";
    selectButton.innerHTML = `
      <span>
        <span class="placed-name"></span>
        <span class="placed-meta"></span>
      </span>
    `;
    selectButton.querySelector(".placed-name").textContent = section.name;
    selectButton.querySelector(".placed-meta").textContent =
      `${section.placements.length.toLocaleString()} placed${hiddenText}${selectedText}`;
    const toggleCollectionOpen = () => setUiCollectionCollapsed(section.id, isOpen);
    caretToggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleCollectionOpen();
    });
    selectButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      selectPlacedCollection(section, event);
    });
    header.addEventListener("click", (event) => {
      if (event.target?.closest?.("button")) return;
      event.preventDefault();
      event.stopPropagation();
      selectPlacedCollection(section, event);
    });
    header.append(caretToggle, selectButton);
    renderCollectionActions(section, header);
    wrapper.appendChild(header);

    if (isOpen) {
      const body = document.createElement("div");
      body.className = "placed-group-body";
      if (!section.placements.length) {
        const empty = document.createElement("div");
        empty.className = "placed-row placed-row--empty";
        empty.textContent = "No placed objects";
        body.appendChild(empty);
      } else {
        for (const group of placedGroups(section.placements)) {
          renderPlacedGroup(group, body, section.id, rowState);
        }
      }
      wrapper.appendChild(body);
    }
    els.placedList.appendChild(wrapper);
  }

  function renderPlacedList({ selectionOnly = false, transformsOnly = false } = {}) {
    // Selection changes need highlights/counts, not hundreds of rebuilt controls.
    if (selectionOnly && els.placedList.dataset.placementCount === String(placements.size)) {
      if (!transformsOnly) syncCollectionControls();
      const rows=transformsOnly&&placedRowsObserver?visiblePlacedRows:els.placedList.querySelectorAll("[data-placement-id]");
      for (const row of rows) {
        const placement = placements.get(row.dataset.placementId);
        if (!placement) continue;
        if (transformsOnly && !hasSelection(placement.id)) continue;
        if (!transformsOnly) row.classList.toggle("is-active", hasSelection(placement.id));
        refreshPlacedRowCoordinates(row,placement);
      }
      if (transformsOnly) return;
      const sections = new Map(makePlacedCollectionSections().map(section => [section.id, section]));
      for (const wrapper of els.placedList.querySelectorAll("[data-collection-id]")) {
        const section = sections.get(wrapper.dataset.collectionId);
        if (!section) continue;
        wrapper.classList.toggle("is-active", section.selectedCount > 0);
        wrapper.querySelector(".placed-group-select .placed-meta").textContent =
          `${section.placements.length.toLocaleString()} placed${section.hiddenCount ? `, ${section.hiddenCount.toLocaleString()} hidden` : ""}${section.selectedCount ? `, ${section.selectedCount.toLocaleString()} selected` : ""}`;
      }
      return;
    }
    placedRowsObserver?.disconnect();visiblePlacedRows.clear();
    els.placedList.textContent = "";
    els.placedList.dataset.placementCount = String(placements.size);
    syncCollectionControls();
    renderReferenceList();
    const rowState = { shownRows: 0, capped: false };
    for (const section of makePlacedCollectionSections()) {
      renderPlacedCollection(section, rowState);
    }
    if (rowState.capped || placements.size > rowState.shownRows) {
      const summary = document.createElement("div");
      summary.className = "placed-row placed-summary";
      const text = document.createElement("span");
      text.textContent = `Showing row details for ${rowState.shownRows.toLocaleString()} of ${placements.size.toLocaleString()} placed objects`;
      summary.appendChild(text);
      if (!rowState.capped) {
        els.placedList.appendChild(summary);
        return;
      }
      const showMore = document.createElement("button");
      showMore.type = "button";
      showMore.className = "placed-summary-action";
      showMore.textContent = `Show ${Math.min(PLACED_LIST_LIMIT, Math.max(placements.size - rowState.shownRows, 0)).toLocaleString()} more`;
      showMore.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        placedListVisibleLimit = Math.min(placements.size, placedListVisibleLimit + PLACED_LIST_LIMIT);
        renderPlacedList();
      });
      const showAll = document.createElement("button");
      showAll.type = "button";
      showAll.className = "placed-summary-action";
      showAll.textContent = "Show all";
      showAll.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        placedListVisibleLimit = placements.size;
        renderPlacedList();
      });
      summary.append(showMore, showAll);
      els.placedList.appendChild(summary);
    }
  }

  function updateCounters() {
    markRenderActive(650);
    const total = placements.size;
    let hiddenTotal = 0;
    let anchor = null;
    for (const placement of placements.values()) {
      if (placement.hidden) hiddenTotal += 1;
      if (anchorPieceId && !anchor && Number(placement.metadata.piece_id) === anchorPieceId) {
        anchor = placement;
      }
    }
    els.buildCount.textContent = hiddenTotal
      ? `${total.toLocaleString()} placed, ${hiddenTotal.toLocaleString()} hidden`
      : `${total.toLocaleString()} placed`;
    if (anchorPieceId) {
      els.anchorStatus.textContent = anchor
        ? `${anchor.target.display_name}${anchor.hidden ? " (hidden)" : ""}`
        : "Anchor missing";
    } else {
      els.anchorStatus.textContent = "No anchor";
    }
    updateSourceHighlightOverlay();
    window.dispatchEvent(new CustomEvent("rsdw-scene-changed"));
    scheduleAutosave();
  }

  async function onPointerDown(event) {
    if (worldWorkspace?.isMap()) return;
    if (eyedropperActive) {
      if (event.button === 2) {
        event.preventDefault();
        setEyedropperActive(false);
        showViewportNotice("Eyedropper canceled");
        return;
      }
      if (event.button === 0) {
        event.preventDefault();
        const hitId = hitPlacementId(event);
        const picked = hitId ? placements.get(hitId) : null;
        setEyedropperActive(false);
        if (picked) {
          armEyedropperFromPlacement(picked);
        } else {
          showViewportNotice("No placed piece under cursor");
        }
        return;
      }
    }
    if (dragSession?.clickToPlace) {
      if (event.button === 2) {
        event.preventDefault();
        endDragPlacement();
        showViewportNotice("Placement stopped");
        return;
      }
      await commitClickPreviewPlacement(event);
      return;
    }
    if (dragSession) return;
    if (transformControls.dragging) return;
    if (event.button !== 0) return;
    if (transformControls.axis) return;
    const selectionMode = selectionModifierFromEvent(event);
    selectionGesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      mode: selectionMode,
      additive: selectionMode === "add",
      subtract: selectionMode === "subtract",
      dragging: false,
      hitId: hitPlacementId(event, { allowScreenFallback: false }),
    };
    renderer.domElement.setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", onSelectionPointerMove);
    window.addEventListener("pointerup", onSelectionPointerUp);
    window.addEventListener("pointercancel", onSelectionPointerCancel);
  }

  function onSelectionPointerMove(event) {
    if (!selectionGesture || event.pointerId !== selectionGesture.pointerId) return;
    selectionGesture.currentX = event.clientX;
    selectionGesture.currentY = event.clientY;
    const dx = event.clientX - selectionGesture.startX;
    const dy = event.clientY - selectionGesture.startY;
    const distance = Math.hypot(dx, dy);
    if (!selectionGesture.dragging && distance < DRAG_START_DISTANCE_PX) return;
    if (!selectionGesture.dragging && selectionGesture.hitId && !selectionGesture.additive && !selectionGesture.subtract) {
      if (shouldMarqueeFromHitDrag(dx, dy)) {
        selectionGesture.hitId = "";
      } else if (distance < movePreviewStartDistancePx()) {
        return;
      } else {
        const placement = placements.get(selectionGesture.hitId);
        endSelectionGesture();
        beginMovePreviewPlacement(placement, event);
        return;
      }
    }
    selectionGesture.dragging = true;
    controls.enabled = false;
    updateSelectionMarquee();
  }

  function onSelectionPointerUp(event) {
    if (!selectionGesture || event.pointerId !== selectionGesture.pointerId) return;
    selectionGesture.currentX = event.clientX;
    selectionGesture.currentY = event.clientY;
    if (selectionGesture.dragging) {
      selectByMarquee(selectionGesture);
    } else {
      const movedPx = Math.hypot(event.clientX - selectionGesture.startX, event.clientY - selectionGesture.startY);
      const hitId = selectionGesture.hitId || (movedPx >= 3 ? hitPlacementId(event) : hitPlacementId(event, { skipMeshRaycast: true }));
      if (!hitId) {
        if (!selectionGesture.additive && !selectionGesture.subtract) selectPlacement("");
        endSelectionGesture();
        return;
      }
      if (event.detail >= 2 && !selectionGesture.subtract) {
        // Double-click selects all placed pieces of this same type (additive if Ctrl/Shift/Multi active!)
        const hitPlacement = placements.get(hitId);
        if (hitPlacement) {
          const wantTarget = hitPlacement.target.target_id;
          const next = new Set(selectionGesture.additive ? selectedPlacedIds : []);
          let matched = 0;
          for (const p of placements.values()) {
            if (p.target.target_id === wantTarget && !p.hidden) {
              next.add(p.id);
              matched += 1;
            }
          }
          setSelection(next, { activeId: hitId });
          showViewportNotice(`Selected ${matched} × ${hitPlacement.target.display_name}`);
          endSelectionGesture();
          return;
        }
      }
      lastPlacedListClickedId = hitId;
      if (selectionGesture.subtract) {
        subtractSelection(hitId);
      } else {
        selectPlacement(hitId, { toggle: selectionGesture.additive });
      }
    }
    endSelectionGesture();
  }

  function onSelectionPointerCancel() {
    endSelectionGesture();
  }

  function endSelectionGesture() {
    if (selectionGesture?.pointerId !== undefined) {
      renderer.domElement.releasePointerCapture?.(selectionGesture.pointerId);
    }
    selectionGesture = null;
    controls.enabled = cameraNavMode === "orbit" && !transformControls?.dragging;
    if (selectionMarquee) selectionMarquee.hidden = true;
    window.removeEventListener("pointermove", onSelectionPointerMove);
    window.removeEventListener("pointerup", onSelectionPointerUp);
    window.removeEventListener("pointercancel", onSelectionPointerCancel);
  }

  const rayHitPointScratch = new THREE.Vector3();

  function hitPlacementId(event, { allowScreenFallback = true, skipMeshRaycast = false } = {}) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const candidates = raycastPlacementCandidates(raycaster.ray, { useRayPath: true });
    if (!skipMeshRaycast && candidates.length) {
      const boxCandidates = [];
      const candidateIds = new Set();
      const roots = [];
      for (let i = 0; i < candidates.length; i += 1) {
        const placement = candidates[i];
        const box = getWorldBounds(placement);
        if (!box || box.isEmpty() || !raycaster.ray.intersectBox(box, rayHitPointScratch)) continue;
        boxCandidates.push(placement);
        candidateIds.add(placement.id);
        const root = getVisualRoot(placement);
        if (root) roots.push(root);
      }
      if (boxCandidates.length) {
        const instanceMeshes = instanceBatchMeshesForPlacements(boxCandidates);
        const targetsToTest = instanceMeshes.length ? (roots.length ? roots.concat(instanceMeshes) : instanceMeshes) : roots;
        const hits = targetsToTest.length ? raycaster.intersectObjects(targetsToTest, true) : [];
        for (let i = 0; i < hits.length; i += 1) {
          const hit = hits[i];
          const id = hit.object.userData.placedId || placementIdFromInstanceHit(hit);
          if (!id || !candidateIds.has(id)) continue;
          const placement = placements.get(id);
          if (placement && ensurePlacementVisualState(placement).visible !== false) return id;
        }
      }
    }
    return allowScreenFallback ? screenBoundsHitPlacementId(event, candidates, raycaster.ray) : "";
  }

  function screenBoundsHitPlacementId(event, candidates = Array.from(placements.values()), ray = null) {
    const point = {
      left: event.clientX - 6,
      right: event.clientX + 6,
      top: event.clientY - 6,
      bottom: event.clientY + 6,
    };
    let best = null;
    const boxHit = new THREE.Vector3();
    for (const placement of candidates) {
      const bounds = placementScreenBounds(placement);
      if (!bounds || !rectsIntersect(point, bounds)) continue;
      const area = Math.max(1, bounds.right - bounds.left) * Math.max(1, bounds.bottom - bounds.top);
      const worldBounds = ray ? getWorldBounds(placement) : null;
      const hit = ray && worldBounds && !worldBounds.isEmpty() ? ray.intersectBox(worldBounds, boxHit) : null;
      const distanceScore = hit ? ray.origin.distanceToSquared(hit) : Number.MAX_SAFE_INTEGER;
      const selectedBias = selectedPlacedIds.has(placement.id) ? -0.001 : 0;
      const score = distanceScore + area * 0.000001 + selectedBias;
      if (!best || score < best.score) best = { id: placement.id, score };
    }
    return best?.id || "";
  }

  function updateSelectionMarquee() {
    if (!selectionMarquee || !selectionGesture) return;
    const stageRect = els.stage.getBoundingClientRect();
    const left = Math.min(selectionGesture.startX, selectionGesture.currentX) - stageRect.left;
    const top = Math.min(selectionGesture.startY, selectionGesture.currentY) - stageRect.top;
    const width = Math.abs(selectionGesture.currentX - selectionGesture.startX);
    const height = Math.abs(selectionGesture.currentY - selectionGesture.startY);
    selectionMarquee.hidden = false;
    selectionMarquee.style.left = `${Math.max(0, left)}px`;
    selectionMarquee.style.top = `${Math.max(0, top)}px`;
    selectionMarquee.style.width = `${width}px`;
    selectionMarquee.style.height = `${height}px`;
  }

  function selectByMarquee(gesture) {
    const rect = normalizedClientRect(gesture.startX, gesture.startY, gesture.currentX, gesture.currentY);
    const ids = [];
    for (const placement of marqueePlacementCandidates(rect)) {
      if (!placementPickable(placement)) continue;
      const screenBox = placementScreenBounds(placement);
      if (screenBox && rectsIntersect(rect, screenBox)) ids.push(placement.id);
    }
    const next = gesture.additive || gesture.subtract ? new Set(selectedPlacedIds) : new Set();
    if (gesture.subtract) {
      for (const id of ids) next.delete(id);
    } else {
      for (const id of ids) next.add(id);
    }
    setSelection(next);
  }

  function normalizedClientRect(x1, y1, x2, y2) {
    return {
      left: Math.min(x1, x2),
      right: Math.max(x1, x2),
      top: Math.min(y1, y2),
      bottom: Math.max(y1, y2),
    };
  }

  function placementScreenBounds(placement) {
    return getScreenBounds(placement);
  }

  function rectsIntersect(a, b) {
    return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
  }

  function setLoading(value) {
    els.loading.hidden = !value;
  }

  function captureBuildSnapshot() {
    return {
      placements: Array.from(placements.values()).map((placement) => ({
        id: placement.id,
        target_id: placement.target.target_id,
        state: { ...placement.state },
        metadata: { ...placement.metadata },
        hidden: Boolean(placement.hidden),
        ui_collection_id: normalizeUiCollectionId(placement.uiCollectionId),
      })),
      ui_collections: uiCollections.map((collection) => ({
        id: collection.id,
        name: collection.name,
        order: collection.order,
        collapsed: Boolean(collection.collapsed),
      })),
      unassigned_collection_collapsed: Boolean(unassignedCollectionCollapsed),
      closed_placed_group_ids: Array.from(closedPlacedGroupIds),
      selected_ids: Array.from(selectedPlacedIds),
      view_offset: { ...viewOffset },
      build_name: buildName,
      build_schema: buildSchema,
      anchor_piece_id: anchorPieceId,
      next_object_id: nextObjectId,
      next_piece_id: nextPieceId,
      next_ui_collection_id: nextUiCollectionId,
    };
  }

  let coopSessionActive = false;
  let coopReadOnly = false;
  let coopApplyingRemote = false;
  let coopDiffTimer = 0;
  let coopOnLocalOp = null;
  let coopLastSyncedPlacements = new Map(); // uid -> compact signature string
  let coopLastCollectionsSig = "";
  let coopLastBuildName = "";
  let coopOverlayGroup = null;
  const coopPeerAvatars = new Map(); // peerId -> { group, bodyPivot, bodyMat, ringMat, visorMat, coneMat, labelSprite, targetPos, targetQuat, targetLook, color, name, role, initialized }
  const coopLockOutlines = new Map(); // uid -> THREE.LineSegments
  const coopActivePings = []; // { group, expiresAt }
  let coopAvatarsVisible = true;
  let coopFollowState = {
    peerId: "",
    mode: "third", // "first" | "third"
    preCamera: null, // { pos, target, navMode, projection }
    onChange: null,
    detachBound: false,
    applyingCamera: false,
  };
  const _coopTmpVecA = new THREE.Vector3();
  const _coopTmpVecB = new THREE.Vector3();
  const _coopTmpVecC = new THREE.Vector3();
  const _coopTmpMat = new THREE.Matrix4();
  const _coopTmpQuat = new THREE.Quaternion();
  const _coopUpVec = new THREE.Vector3(0, 1, 0);

  function buildCoopNameplateTexture(name, colorHex, role = "") {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 72;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "rgba(12, 16, 24, 0.88)";
    ctx.strokeStyle = colorHex || "#60a5fa";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(6, 8, 308, 56, 16);
    ctx.fill();
    ctx.stroke();

    // Colored player indicator dot
    ctx.fillStyle = colorHex || "#60a5fa";
    ctx.beginPath();
    ctx.arc(34, 36, 10, 0, Math.PI * 2);
    ctx.fill();

    // Name text
    const label = String(name || "Builder").slice(0, 15);
    const suffix = role === "host" ? " ★" : role === "spectator" ? " 👁" : "";
    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 24px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`${label}${suffix}`, 54, 37);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  function createCoopPeerAvatar(peer) {
    const colorHex = peer.color || "#60a5fa";
    const group = new THREE.Group();
    group.name = `CoopPeer_${peer.peerId}`;

    const bodyPivot = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: colorHex,
      emissiveIntensity: 0.36,
      roughness: 0.26,
      metalness: 0.12,
    });
    const bodySphere = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 18), bodyMat);

    const ringMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
    });
    const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.028, 10, 32), ringMat);
    haloRing.rotation.x = Math.PI / 2;

    // Front visor/eye cap showing exact facing direction (+Z in Three.js lookAt space)
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: colorHex,
      emissiveIntensity: 0.55,
      roughness: 0.15,
      metalness: 0.1,
    });
    const visorMesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 10), visorMat);
    visorMesh.scale.set(1.35, 0.65, 0.65);
    visorMesh.position.set(0, 0.06, 0.33);

    // Translucent view frustum cone ahead of the player body
    const coneMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
    });
    const coneMesh = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.78, 10, 1, true), coneMat);
    coneMesh.rotation.x = -Math.PI / 2;
    coneMesh.position.z = 0.74;

    bodyPivot.add(bodySphere, haloRing, visorMesh, coneMesh);
    group.add(bodyPivot);

    const tex = buildCoopNameplateTexture(peer.name, colorHex, peer.role);
    const spriteMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const labelSprite = new THREE.Sprite(spriteMat);
    labelSprite.scale.set(2.4, 0.54, 1);
    labelSprite.position.set(0, 0.84, 0);
    labelSprite.renderOrder = 999;
    group.add(labelSprite);

    return {
      group,
      bodyPivot,
      bodyMat,
      ringMat,
      visorMat,
      coneMat,
      labelSprite,
      targetPos: new THREE.Vector3(),
      targetLook: new THREE.Vector3(0, 0, 1),
      targetQuat: new THREE.Quaternion(),
      color: colorHex,
      name: String(peer.name || "Builder"),
      role: String(peer.role || "builder"),
      initialized: false,
    };
  }

  function disposeCoopPeerAvatar(av) {
    if (!av?.group) return;
    av.group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m.map) m.map.dispose();
          m.dispose();
        }
      }
    });
  }

  function stopCoopFollow({ restoreCamera = false, reason = "" } = {}) {
    const prevId = coopFollowState.peerId;
    if (!prevId) return false;
    const prevAv = coopPeerAvatars.get(prevId);
    if (prevAv) prevAv.group.visible = coopAvatarsVisible;
    const savedCam = coopFollowState.preCamera;
    coopFollowState.peerId = "";
    coopFollowState.preCamera = null;
    if (restoreCamera && savedCam && camera) {
      coopFollowState.applyingCamera = true;
      try {
        camera.position.copy(savedCam.pos);
        if (controls?.target) {
          controls.target.copy(savedCam.target);
          controls.update();
        } else {
          camera.lookAt(savedCam.target);
        }
        if (savedCam.navMode && savedCam.navMode !== cameraNavMode) {
          setCameraNavMode(savedCam.navMode, { notify: false });
        }
      } finally {
        coopFollowState.applyingCamera = false;
      }
    }
    markRenderActive(600);
    coopFollowState.onChange?.({ peerId: "", mode: coopFollowState.mode, reason });
    return true;
  }

  function ensureCoopFollowDetachListeners() {
    if (coopFollowState.detachBound) return;
    coopFollowState.detachBound = true;
    controls?.addEventListener?.("start", () => {
      if (coopFollowState.peerId && !coopFollowState.applyingCamera) {
        stopCoopFollow({ restoreCamera: false, reason: "manual" });
      }
    });
    window.addEventListener("keydown", (e) => {
      if (!coopFollowState.peerId) return;
      if (e.key === "Escape") {
        stopCoopFollow({ restoreCamera: true, reason: "escape" });
      } else if (cameraNavMode === "fly" && ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"].includes(e.code)) {
        stopCoopFollow({ restoreCamera: false, reason: "manual" });
      }
    });
  }

  function stepCoopOverlay(delta) {
    if (!coopPeerAvatars.size) return false;
    const dt = Math.min(Math.max(delta || 0.016, 0.001), 0.1);
    const alpha = 1 - Math.exp(-14 * dt);
    let moved = false;

    for (const [peerId, av] of coopPeerAvatars.entries()) {
      const distSq = av.group.position.distanceToSquared(av.targetPos);
      if (distSq > 1e-6) {
        av.group.position.lerp(av.targetPos, alpha);
        moved = true;
      }
      if (av.bodyPivot.quaternion.angleTo(av.targetQuat) > 1e-4) {
        av.bodyPivot.quaternion.slerp(av.targetQuat, alpha);
        moved = true;
      }
      if (camera && av.labelSprite) {
        const camDist = camera.position.distanceTo(av.group.position);
        const s = Math.max(1.5, Math.min(4.6, camDist * 0.155));
        av.labelSprite.scale.set(s, s * (72 / 320), 1);
      }
      const isFollowedFirst = coopFollowState.peerId === peerId && coopFollowState.mode === "first";
      av.group.visible = coopAvatarsVisible && !isFollowedFirst;
    }

    if (coopFollowState.peerId && camera) {
      const av = coopPeerAvatars.get(coopFollowState.peerId);
      if (av && av.initialized) {
        if (cameraNavMode === "fly") {
          setCameraNavMode("orbit", { notify: false });
        }
        if (cameraProjectionMode !== "perspective") {
          switchCameraProjection("perspective", { notify: false });
        }
        const pos = av.group.position;
        _coopTmpVecA.subVectors(av.targetLook, av.targetPos);
        if (_coopTmpVecA.lengthSq() < 1e-4) _coopTmpVecA.set(0, 0, 1);
        else _coopTmpVecA.normalize();

        const followAlpha = 1 - Math.exp(-12 * dt);
        coopFollowState.applyingCamera = true;
        try {
          if (coopFollowState.mode === "first") {
            // 1st-Person POV: sit directly inside peer's viewpoint looking along their exact sightline
            _coopTmpVecB.copy(pos);
            _coopTmpVecC.copy(pos).addScaledVector(_coopTmpVecA, 8.0);
          } else {
            // 3rd-Person Over-Shoulder POV: sit behind and slightly above their colored 3D body sphere
            _coopTmpVecB.copy(pos).addScaledVector(_coopTmpVecA, -4.4).addScaledVector(_coopUpVec, 1.65);
            _coopTmpVecC.copy(pos).addScaledVector(_coopTmpVecA, 4.5);
          }
          camera.position.lerp(_coopTmpVecB, followAlpha);
          if (controls?.target) {
            controls.target.lerp(_coopTmpVecC, followAlpha);
            controls.update();
          } else {
            camera.lookAt(_coopTmpVecC);
          }
          moved = true;
        } finally {
          coopFollowState.applyingCamera = false;
        }
      }
    }

    return moved;
  }

  function ensurePlacementCoopUid(placement) {
    if (!placement) return "";
    if (!placement.metadata || typeof placement.metadata !== "object") placement.metadata = {};
    if (!placement.metadata.coop_uid) {
      placement.metadata.coop_uid =
        typeof crypto?.randomUUID === "function"
          ? crypto.randomUUID()
          : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    }
    return String(placement.metadata.coop_uid);
  }

  function coopRecordFromPlacement(placement) {
    const uid = ensurePlacementCoopUid(placement);
    const st = placement.state || {};
    return {
      uid,
      target_id: placement.target?.target_id || "",
      state: {
        x: roundValue(st.x || 0),
        y: roundValue(st.y || 0),
        z: roundValue(st.z || 0),
        pitch: roundValue(st.pitch || 0),
        yaw: roundValue(st.yaw || 0),
        roll: roundValue(st.roll || 0),
        scale_x: roundValue(st.scale_x ?? 1),
        scale_y: roundValue(st.scale_y ?? 1),
        scale_z: roundValue(st.scale_z ?? 1),
      },
      metadata: { ...(placement.metadata || {}), coop_uid: uid },
      hidden: Boolean(placement.hidden),
      ui_collection_id: normalizeUiCollectionId(placement.uiCollectionId),
    };
  }

  function coopPlacementSig(rec) {
    const s = rec.state || {};
    return `${rec.target_id}|${s.x},${s.y},${s.z}|${s.pitch},${s.yaw},${s.roll}|${s.scale_x},${s.scale_y},${s.scale_z}|${rec.hidden ? 1 : 0}|${rec.ui_collection_id || ""}`;
  }

  function coopRebuildSyncBaseline() {
    coopLastSyncedPlacements.clear();
    for (const placement of placements.values()) {
      const rec = coopRecordFromPlacement(placement);
      coopLastSyncedPlacements.set(rec.uid, coopPlacementSig(rec));
    }
    coopLastCollectionsSig = JSON.stringify(
      uiCollections.map((c) => ({ id: c.id, name: c.name, order: c.order, collapsed: Boolean(c.collapsed) }))
    );
    coopLastBuildName = String(buildName || "Browser Base");
  }

  function scheduleCoopLocalDiff() {
    if (!coopSessionActive || coopApplyingRemote || coopReadOnly || restoringSnapshot || bulkMutationActive) return;
    if (coopDiffTimer) window.clearTimeout(coopDiffTimer);
    coopDiffTimer = window.setTimeout(() => {
      coopDiffTimer = 0;
      flushCoopLocalDiff();
    }, 65);
  }

  function flushCoopLocalDiff() {
    if (!coopSessionActive || coopApplyingRemote || coopReadOnly || restoringSnapshot || bulkMutationActive) return;
    if (typeof coopOnLocalOp !== "function") return;

    const currentUids = new Set();
    const ops = [];
    for (const placement of placements.values()) {
      const rec = coopRecordFromPlacement(placement);
      currentUids.add(rec.uid);
      const sig = coopPlacementSig(rec);
      const prevSig = coopLastSyncedPlacements.get(rec.uid);
      if (!prevSig) {
        ops.push({ kind: "add", record: rec });
        coopLastSyncedPlacements.set(rec.uid, sig);
      } else if (prevSig !== sig) {
        ops.push({ kind: "update", uid: rec.uid, record: rec });
        coopLastSyncedPlacements.set(rec.uid, sig);
      }
    }
    for (const uid of Array.from(coopLastSyncedPlacements.keys())) {
      if (!currentUids.has(uid)) {
        ops.push({ kind: "remove", uid });
        coopLastSyncedPlacements.delete(uid);
      }
    }

    if (ops.length === 1) {
      coopOnLocalOp(ops[0]);
    } else if (ops.length > 1) {
      coopOnLocalOp({ kind: "batch", ops });
    }

    const colSnapshot = uiCollections.map((c) => ({ id: c.id, name: c.name, order: c.order, collapsed: Boolean(c.collapsed) }));
    const colSig = JSON.stringify(colSnapshot);
    if (colSig !== coopLastCollectionsSig) {
      coopLastCollectionsSig = colSig;
      coopOnLocalOp({ kind: "collections", ui_collections: colSnapshot });
    }

    const curName = String(buildName || "Browser Base");
    if (curName !== coopLastBuildName) {
      coopLastBuildName = curName;
      coopOnLocalOp({ kind: "rename", build_name: curName });
    }
  }

  function scheduleAutosave() {
    scheduleCoopLocalDiff();
    if (!autosaveReady || restoringSnapshot || bulkMutationActive) return;
    if (worldWorkspace) { worldWorkspace.markChanged(); return; }
    if (autosaveTimer) window.clearTimeout(autosaveTimer);
    const delay = placements.size >= 10000
      ? 3000
      : placements.size >= 5000
        ? 1500
        : AUTOSAVE_DEBOUNCE_MS;
    autosaveTimer = window.setTimeout(saveAutosave, delay);
  }

  function saveAutosave() {
    if (!autosaveReady || restoringSnapshot || bulkMutationActive) return;
    if (worldWorkspace) { worldWorkspace.markChanged(); worldWorkspace.saveNow().catch(() => {}); return; }
    if (autosaveTimer) {
      window.clearTimeout(autosaveTimer);
      autosaveTimer = 0;
    }
    try {
      window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify({
        schema: "RSDWBaseBuilder.Autosave.v1",
        saved_at: new Date().toISOString(),
        snapshot: captureBuildSnapshot(),
      }));
    } catch (error) {
      console.warn("Autosave failed", error);
    }
  }

  function loadAutosaveSnapshot() {
    try {
      const payload = JSON.parse(window.localStorage.getItem(AUTOSAVE_STORAGE_KEY) || "null");
      if (!payload) return null;
      const snapshot = payload.snapshot || payload;
      return Array.isArray(snapshot.placements) ? snapshot : null;
    } catch {
      return null;
    }
  }

  async function restoreBuildSnapshot(snapshot) {
    if (worldWorkspace && !PERFORMANCE_LEGACY) {
      const history = [...undoStack];
      const staged = await prepareInstancedWorldRestore(snapshot);
      commitInstancedWorldRestore(staged, snapshot);
      undoStack.push(...history);
      return;
    }
    const collectionState = uiCollectionStateFromSnapshot(snapshot);
    const entries = [];
    for (const row of snapshot.placements || []) {
      const target = targetLookup.byId.get(row.target_id);
      if (!target) continue;
      entries.push({
        id: row.id,
        target,
        transform: row.state,
        metadata: row.metadata,
        hidden: Boolean(row.hidden),
        uiCollectionId: row.ui_collection_id || row.uiCollectionId || "",
      });
    }
    await preloadGltfsForTargets(entries.map((entry) => entry.target), { statusPrefix: "Preloading restored models" });
    bulkMutationActive = true;
    try {
      clearBuild({ resetOffset: false, render: false });
      applyUiCollectionState(collectionState);
      viewOffset = { x: 0, y: 0, z: 0, ...(snapshot.view_offset || {}) };
      buildName = snapshot.build_name || "Browser Base";
      buildSchema = snapshot.build_schema || "rsdwtools.buildings.v1";
      anchorPieceId = Number(snapshot.anchor_piece_id || 0);
      nextObjectId = Number(snapshot.next_object_id || 1);
      nextPieceId = Number(snapshot.next_piece_id || 1);
      await createPlacementsBulk(entries, { statusPrefix: "Restoring" });
      nextObjectId = Number(snapshot.next_object_id || nextObjectId);
      nextPieceId = Number(snapshot.next_piece_id || nextPieceId);
      nextUiCollectionId = Math.max(Number(snapshot.next_ui_collection_id || nextUiCollectionId), nextUiCollectionId);
    } finally {
      bulkMutationActive = false;
    }
    setSelection(snapshot.selected_ids || [], { render: false });
    renderInspector();
    renderPlacedList();
    updateCounters();
  }

  async function restoreAutosavedBuild() {
    const snapshot = loadAutosaveSnapshot();
    if (!snapshot || !snapshot.placements?.length) return false;
    restoringSnapshot = true;
    try {
      await restoreBuildSnapshot(snapshot);
      focusCameraOnBuild({ notify: false });
      els.assetStatus.textContent = "Autosaved build restored";
      return true;
    } catch (error) {
      console.error(error);
      els.assetStatus.textContent = `Autosave restore failed: ${error.message}`;
      return false;
    } finally {
      restoringSnapshot = false;
    }
  }

  function effectiveUndoLimit(count = placements.size) {
    if (count > 4000) return 12;
    if (count > 1000) return 25;
    return UNDO_LIMIT;
  }

  function pushUndoSnapshot(snapshot = captureBuildSnapshot()) {
    if (restoringSnapshot) return;
    undoStack.push(snapshot);
    redoStack.length = 0;
    const maxDepth = effectiveUndoLimit(snapshot?.placements?.length || placements.size);
    while (undoStack.length > maxDepth) undoStack.shift();
  }

  async function undoLastAction() {
    if (restoringSnapshot || !undoStack.length) return;
    const currentSnap = captureBuildSnapshot();
    const snapshot = undoStack.pop();
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    shell.inert = true;
    restoringSnapshot = true;
    setLoading(true);
    try {
      await restoreBuildSnapshot(snapshot);
      redoStack.push(currentSnap);
      if (redoStack.length > UNDO_LIMIT) redoStack.shift();
    } catch (error) {
      undoStack.push(snapshot);
      console.error(error);
      els.selectionMeta.textContent = `Undo failed: ${error.message}`;
    } finally {
      restoringSnapshot = false;
      shell.inert = wasInert;
      setLoading(false);
      saveAutosave();
    }
  }

  async function redoLastAction() {
    if (restoringSnapshot || !redoStack.length) return;
    const currentSnap = captureBuildSnapshot();
    const snapshot = redoStack.pop();
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    shell.inert = true;
    restoringSnapshot = true;
    setLoading(true);
    try {
      await restoreBuildSnapshot(snapshot);
      undoStack.push(currentSnap);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    } catch (error) {
      redoStack.push(snapshot);
      console.error(error);
      els.selectionMeta.textContent = `Redo failed: ${error.message}`;
    } finally {
      restoringSnapshot = false;
      shell.inert = wasInert;
      setLoading(false);
      saveAutosave();
    }
  }

  async function copySelectedToClipboard({ cut = false } = {}) {
    if (bulkMutationActive || restoringSnapshot) return { copied: 0 };
    const selected = selectedPlacements();
    if (!selected.length) {
      showViewportNotice(cut ? "Select piece(s) to cut" : "Select piece(s) to copy");
      return { copied: 0 };
    }
    let sumX = 0, sumY = 0, minZ = Infinity;
    const items = selected.map((p) => {
      const st = { ...p.state };
      sumX += Number(st.x || 0);
      sumY += Number(st.y || 0);
      if (Number(st.z || 0) < minZ) minZ = Number(st.z || 0);
      const md = { ...(p.metadata || {}) };
      delete md.piece_id;
      return {
        target_id: p.target.target_id,
        piece_data_name: p.target.export?.piece_data_name || "",
        class_name: p.target.export?.class_name || "",
        state: st,
        metadata: md,
        uiCollectionId: p.uiCollectionId || "",
      };
    });
    const payload = {
      schema: "RSDWBaseBuilder.Clipboard.v1",
      copied_at_utc: new Date().toISOString(),
      centroid: {
        x: roundValue(sumX / items.length),
        y: roundValue(sumY / items.length),
        z: roundValue(Number.isFinite(minZ) ? minZ : 0),
      },
      items,
    };
    builderClipboard = payload;
    clipboardPasteSeq = 0;
    try {
      window.localStorage.setItem(BUILDER_CLIPBOARD_KEY, JSON.stringify(payload));
    } catch {}
    try {
      navigator.clipboard?.writeText?.(JSON.stringify(payload)).catch(() => {});
    } catch {}
    if (cut) {
      await deleteSelected();
      showViewportNotice(`Cut ${items.length} piece${items.length === 1 ? "" : "s"} — Ctrl+V to paste`);
    } else {
      showViewportNotice(`Copied ${items.length} piece${items.length === 1 ? "" : "s"} — Ctrl+V to paste`);
    }
    syncBuilderQuickBar();
    return { copied: items.length, cut };
  }

  async function pasteFromClipboard({ inPlace = false, activateMove = true } = {}) {
    if (bulkMutationActive || restoringSnapshot) return { pasted: 0 };
    const clip = loadBuilderClipboard();
    if (!clip || !Array.isArray(clip.items) || !clip.items.length) {
      showViewportNotice("Clipboard is empty — select piece(s) and press Ctrl+C");
      return { pasted: 0 };
    }
    const resolved = [];
    let skipped = 0;
    for (const item of clip.items) {
      const target =
        targetLookup.byId.get(item.target_id) ||
        lookupPieceTargetByRow({ piece_data_name: item.piece_data_name, class_name: item.class_name });
      if (!target) {
        skipped += 1;
        continue;
      }
      resolved.push({ item, target });
    }
    if (!resolved.length) {
      showViewportNotice("Clipboard pieces are unavailable in the current catalog");
      return { pasted: 0, skipped };
    }

    // Decide paste offset:
    // - inPlace (Ctrl+Shift+V): exact original coordinates
    // - pasting into a distant/empty project (>150m from camera target): center at camera target / freePlaneZ
    // - pasting over existing pieces at same coordinates: step neatly by +150cm along X per consecutive paste
    let dx = 0, dy = 0, dz = 0;
    if (!inPlace) {
      const firstPos = resolved[0].item.state || { x: 0, y: 0, z: 0 };
      const centroid = clip.centroid || firstPos;
      const focusUe = controls?.target ? threeVectorToUe(controls.target, viewOffset) : { x: 0, y: 0, z: freePlaneZ || 0 };
      const distToFocus = Math.hypot((centroid.x || 0) - (focusUe.x || 0), (centroid.y || 0) - (focusUe.y || 0));
      if (!placements.size || distToFocus > 15000) {
        dx = roundValue((focusUe.x || 0) - (centroid.x || 0));
        dy = roundValue((focusUe.y || 0) - (centroid.y || 0));
        dz = roundValue((WORLD_MODE ? (focusUe.z || 0) : (freePlaneZ || 0)) - (centroid.z || 0));
      } else {
        let overlapsExisting = false;
        for (const p of placements.values()) {
          if (
            Math.abs((p.state.x || 0) - (firstPos.x || 0)) < 15 &&
            Math.abs((p.state.y || 0) - (firstPos.y || 0)) < 15 &&
            Math.abs((p.state.z || 0) - (firstPos.z || 0)) < 15
          ) {
            overlapsExisting = true;
            break;
          }
        }
        if (overlapsExisting || clipboardPasteSeq > 0) {
          clipboardPasteSeq += 1;
          dx = 150 * clipboardPasteSeq;
        }
      }
    }

    pushUndoSnapshot();
    const newIds = [];
    const allocatePasteId = createPieceIdAllocator();
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    bulkMutationActive = true;
    shell.inert = true;
    let sliceStarted = performance.now();
    setLoading(true);
    try {
      await preloadGltfsForTargets(resolved.map((r) => r.target), { statusPrefix: "Preparing pasted models" });
      for (const { item, target } of resolved) {
        const st = {
          ...(item.state || {}),
          x: roundValue((Number(item.state?.x) || 0) + dx),
          y: roundValue((Number(item.state?.y) || 0) + dy),
          z: roundValue((Number(item.state?.z) || 0) + dz),
        };
        const md = { ...(item.metadata || {}) };
        delete md.piece_id;
        if (target.asset_kind === "building_piece") md.piece_id = allocatePasteId();
        const validCol = item.uiCollectionId && uiCollections.some((c) => c.id === item.uiCollectionId) ? item.uiCollectionId : "";
        const pasted = await createPlacement(target, st, md, {
          select: false,
          render: false,
          updateGrid: false,
          uiCollectionId: validCol,
        });
        newIds.push(pasted.id);
        if (performance.now() - sliceStarted >= 5) {
          await nextFrame();
          sliceStarted = performance.now();
        }
      }
      setSelection(newIds, { render: false });
      if (activateMove && !inPlace && newIds.length) {
        activateGizmo("translate");
      }
      showViewportNotice(
        inPlace
          ? `Pasted ${newIds.length} piece${newIds.length === 1 ? "" : "s"} in place`
          : `Pasted ${newIds.length} piece${newIds.length === 1 ? "" : "s"}`
      );
      return { pasted: newIds.length, skipped, ids: newIds };
    } catch (error) {
      console.error(error);
      showViewportNotice(`Paste failed: ${error.message}`);
      return { pasted: 0, error: error.message };
    } finally {
      bulkMutationActive = false;
      shell.inert = wasInert;
      scheduleGroundGridUpdate();
      renderPlacedList();
      renderInspector();
      updateCounters();
      scheduleAutosave();
      syncBuilderQuickBar();
      setLoading(false);
    }
  }

  async function duplicateSelected() {
    if (bulkMutationActive || restoringSnapshot) return;
    const selected = selectedPlacements();
    if (!selected.length) return;
    pushUndoSnapshot();
    const newIds = [];
    const allocateDuplicateId = createPieceIdAllocator();
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    bulkMutationActive = true; shell.inert = true;
    let sliceStarted = performance.now();
    setLoading(true);
    try {
      for (const placement of selected) {
        const transform = { ...placement.state };
        const metadata = { ...placement.metadata };
        delete metadata.piece_id;
        if (placement.target.asset_kind === "building_piece") metadata.piece_id = allocateDuplicateId();
        const duplicated = await createPlacement(placement.target, transform, metadata, {
          select: false,
          render: false,
          updateGrid: false,
          uiCollectionId: placement.uiCollectionId,
        });
        newIds.push(duplicated.id);
        if (performance.now() - sliceStarted >= 5) { await nextFrame(); sliceStarted = performance.now(); }
      }
      setSelection(newIds, { render: false });
      showViewportNotice(newIds.length === 1 ? "Duplicated" : `Duplicated ${newIds.length}`);
    } catch (error) {
      console.error(error);
      els.selectionMeta.textContent = `Duplicate failed: ${error.message}`;
    } finally {
      bulkMutationActive = false; shell.inert = wasInert;
      scheduleGroundGridUpdate(); renderPlacedList(); renderInspector(); updateCounters(); scheduleAutosave();
      setLoading(false);
    }
  }

  async function smartDuplicateNudge(directionId) {
    if (smartDuplicateNudgeActive || dragSession || bulkMutationActive || restoringSnapshot) return;
    const selected = selectedPlacements();
    if (!selected.length) return;
    const offset = smartDuplicateNudgeOffset(directionId);
    if (!offset) return;
    smartDuplicateNudgeActive = true;
    pushUndoSnapshot();
    const duplicatedPlacements = [];
    const newIds = [];
    const allocateDuplicateId = createPieceIdAllocator();
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    bulkMutationActive = true; shell.inert = true;
    let sliceStarted = performance.now();
    setLoading(true);
    try {
      for (const placement of selected) {
        const transform = {
          ...placement.state,
          x: placement.state.x + offset.x,
          y: placement.state.y + offset.y,
          z: placement.state.z + offset.z,
        };
        const metadata = { ...placement.metadata };
        delete metadata.piece_id;
        if (placement.target.asset_kind === "building_piece") metadata.piece_id = allocateDuplicateId();
        const duplicated = await createPlacement(placement.target, transform, metadata, {
          select: false,
          render: false,
          updateGrid: false,
          uiCollectionId: placement.uiCollectionId,
        });
        duplicatedPlacements.push(duplicated);
        newIds.push(duplicated.id);
        if (performance.now() - sliceStarted >= 5) { await nextFrame(); sliceStarted = performance.now(); }
      }
      setSelection(newIds, { render: false });
      const snapResult = await snapPlacements(duplicatedPlacements, {
        excludedIds: new Set(newIds),
        recordUndo: false,
      });
      els.selectionMeta.textContent = smartDuplicateNudgeMessage(newIds.length, offset, snapResult);
      showViewportNotice(newIds.length === 1 ? "Smart duplicated" : `Smart duplicated ${newIds.length}`);
    } catch (error) {
      console.error(error);
      els.selectionMeta.textContent = `Smart duplicate failed: ${error.message}`;
    } finally {
      smartDuplicateNudgeActive = false;
      bulkMutationActive = false; shell.inert = wasInert;
      scheduleGroundGridUpdate(); renderPlacedList(); renderInspector(); updateCounters(); scheduleAutosave();
      setLoading(false);
    }
  }

  function smartDuplicateNudgeOffset(directionId) {
    const direction = SMART_NUDGE_BY_ID.get(directionId);
    if (!direction) return null;
    const bounds = selectedOrientationBounds();
    if (!bounds) return null;
    const rightStep = Math.max(roundValue(bounds.width / UNIT_SCALE), 10);
    const forwardStep = Math.max(roundValue(bounds.depth / UNIT_SCALE), 10);
    const zStep = Math.max(roundValue(bounds.height / UNIT_SCALE), 10);
    const right = { x: bounds.basis.right.x, y: bounds.basis.right.z };
    const forward = { x: bounds.basis.forward.x, y: bounds.basis.forward.z };
    return {
      x: roundValue((right.x * direction.right * rightStep) + (forward.x * direction.forward * forwardStep)),
      y: roundValue((right.y * direction.right * rightStep) + (forward.y * direction.forward * forwardStep)),
      z: roundValue(direction.vertical * zStep),
    };
  }

  function smartDuplicateNudgeMessage(count, offset, snapResult) {
    const moved = [];
    if (offset.x) moved.push(`X ${signedNumber(offset.x)}`);
    if (offset.y) moved.push(`Y ${signedNumber(offset.y)}`);
    if (offset.z) moved.push(`Z ${signedNumber(offset.z)}`);
    const snapText = snapResult.snapped
      ? `, snapped ${snapResult.snapped} of ${snapResult.total} pieces`
      : "";
    const orientationText = offset.z ? "vertical" : orientationMode;
    return `Smart duplicated ${count} selected (${orientationText}: ${moved.join(", ")})${snapText}`;
  }

  function signedNumber(value) {
    return `${value > 0 ? "+" : ""}${roundValue(value)}`;
  }

  function smartDuplicateNudgeDirectionFromEvent(event) {
    return SMART_NUDGE_BY_CODE.get(event.code) || null;
  }

  function handleViewportViewShortcut(event) {
    if (duplicateNudgeModifierActive || event.altKey || event.shiftKey) return false;
    const hasCtrl = event.ctrlKey || event.metaKey;
    const snapShortcut = VIEW_SNAP_SHORTCUTS[event.code];
    if (snapShortcut) {
      snapCameraToView(hasCtrl ? snapShortcut.back : snapShortcut.front);
      return true;
    }
    if (hasCtrl) return false;
    if (event.code === "Numpad5") {
      toggleCameraProjection();
      return true;
    }
    if (event.code === "Numpad9") {
      snapCameraToOppositeView();
      return true;
    }
    if (event.code === "NumpadDecimal" || event.code === "NumpadPeriod") {
      const ref = selectedReference();
      if (ref) focusCameraOnReference(ref);
      else if (!focusCameraOnSelected()) showViewportNotice("No selection to frame");
      return true;
    }
    if (event.code === "Home" || event.code === "Digit0" || event.code === "Numpad0") {
      if (worldWorkspace?.isMap()) worldWorkspace.frame();
      else if (placements.size) focusCameraOnBuild();
      else if (worldWorkspace) worldWorkspace.frame();
      else showViewportNotice("No objects to frame");
      return true;
    }
    return false;
  }

  function deleteSelected() {
    const refs = selectedReferences();
    if (refs.length) {
      for (const ref of refs) disposeReference(ref);
      activeGizmoMode = "";
      syncSelectionAttachment();
      renderInspector();
      renderPlacedList();
      updateCounters();
      showViewportNotice(refs.length === 1 ? "Reference Removed" : `Removed ${refs.length} References`);
      return;
    }
    const selected = selectedPlacements();
    if (!selected.length) return;
    pushUndoSnapshot();
    for (const placement of selected) {
      if (Number(placement.metadata.piece_id) === anchorPieceId) anchorPieceId = 0;
      disposeVisual(placement);
      placements.delete(placement.id);
    }
    selectPlacement("");
    renderPlacedList();
    scheduleGroundGridUpdate();
    updateCounters();
  }

  function clearBuild({ resetOffset = true, recordUndo = false, render = true } = {}) {
    if (recordUndo && (placements.size || uiCollections.length)) pushUndoSnapshot();
    for (const placement of placements.values()) {
      disposeVisual(placement);
    }
    placements.clear();
    spatialIndex.cells.clear();
    spatialIndex.placementCells.clear();
    selectedPlacedIds.clear();
    activePlacementId = "";
    activeGizmoMode = "";
    closedPlacedGroupIds.clear();
    uiCollections = [];
    unassignedCollectionCollapsed = false;
    nextUiCollectionId = 1;
    anchorPieceId = 0;
    nextPieceId = 1;
    if (resetOffset && !worldWorkspace) viewOffset = { x: 0, y: 0, z: 0 };
    transformControls.detach();
    syncSelectionBoxes();
    syncSelectionHotkeys();
    if (!bulkMutationActive) updateGroundGrid();
    if (!render) return;
    if (index) renderAssets();
    renderInspector();
    renderPlacedList();
    updateCounters();
  }

  function setSelectedAnchor() {
    const placement = selectedPlacement();
    if (!placement || placement.target.asset_kind !== "building_piece") return;
    pushUndoSnapshot();
    if (!placement.metadata.piece_id) {
      placement.metadata.piece_id = allocatePieceId();
    }
    anchorPieceId = Number(placement.metadata.piece_id);
    updateCounters();
  }

  function allocatePieceId() {
    return createPieceIdAllocator()();
  }

  function createPieceIdAllocator() {
    // A bulk action owns one used-ID set, preserving the existing collision rules.
    const used = new Set();
    for (const placement of placements.values()) {
      const pid = Number(placement.metadata.piece_id || 0);
      if (pid > 0) used.add(pid);
    }
    return () => {
      while (used.has(nextPieceId)) nextPieceId += 1;
      const id = nextPieceId++; used.add(id); return id;
    };
  }

  async function snapSelected() {
    if (bulkMutationActive || restoringSnapshot) return;
    const selected = selectedPlacements();
    const movers = selected.filter((placement) => placement.target.asset_kind === "building_piece");
    if (!movers.length) return;
    const excludedIds = movers.length > 1 ? new Set(selectedPlacedIds) : new Set([movers[0].id]);
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    bulkMutationActive = true; shell.inert = true;
    let result;
    try {
      result = await snapPlacements(movers, { excludedIds });
    } catch (error) {
      console.error(error); showViewportNotice(`Snap failed: ${error.message}`); return;
    } finally {
      bulkMutationActive = false; shell.inert = wasInert; scheduleAutosave();
    }
    if (!result.snapped) {
      els.selectionMeta.textContent = "No compatible snap in range";
      showViewportNotice("No snap found");
      return;
    }
    showViewportNotice(result.snapped === 1 ? "Snapped" : `Snapped ${result.snapped}`);
    if (movers.length > 1) {
      els.selectionMeta.textContent = `${result.snapped} of ${result.total} selected pieces snapped`;
    }
  }

  async function snapPlacements(movers, { excludedIds = null, recordUndo = true } = {}) {
    const pieces = movers.filter((placement) => placement?.target.asset_kind === "building_piece");
    const excludeSet = excludedIds ? toIdSet(excludedIds) : new Set(pieces.map((placement) => placement.id));
    const snapPlans = [];
    let sliceStarted = performance.now();
    for (const mover of pieces) {
      const best = findCompatibleSnap(mover.target, mover.state, excludeSet);
      if (best) snapPlans.push({ mover, best });
      if (performance.now() - sliceStarted >= 5) { await nextFrame(); sliceStarted = performance.now(); }
    }
    if (!snapPlans.length) return { snapped: 0, total: pieces.length };
    if (recordUndo) pushUndoSnapshot();
    for (const { mover, best } of snapPlans) {
      mover.state.x += best.candidatePos.x - best.moverPos.x;
      mover.state.y += best.candidatePos.y - best.moverPos.y;
      mover.state.z += best.candidatePos.z - best.moverPos.z;
      applyPlacementTransform(mover);
      if (performance.now() - sliceStarted >= 5) { await nextFrame(); sliceStarted = performance.now(); }
    }
    scheduleGroundGridUpdate();
    renderInspector();
    renderPlacedList();
    updateCounters();
    return { snapped: snapPlans.length, total: pieces.length };
  }

  function snapStateForTarget(target, state, excludeId = "") {
    const best = findCompatibleSnap(target, state, excludeId);
    if (!best) return { state, snapped: false };
    return {
      state: {
        ...state,
        x: state.x + best.candidatePos.x - best.moverPos.x,
        y: state.y + best.candidatePos.y - best.moverPos.y,
        z: state.z + best.candidatePos.z - best.moverPos.z,
      },
      snapped: true,
    };
  }

  function getCandidateWorldPlugs(candidate, candidateSnaps) {
    const s = candidate.state;
    const stamp = `${s.x}|${s.y}|${s.z}|${s.pitch}|${s.yaw}|${s.roll}|${s.scale_x}|${s.scale_y}|${s.scale_z}|${candidate.target.snap_class}`;
    if (candidate._snapCacheStamp === stamp && candidate._snapCachePlugs) {
      return candidate._snapCachePlugs;
    }
    const rows = candidateSnaps.plugs.map((plug) => ({
      plug,
      pos: matrixTranslation(plugWorldMatrix(s, plug)),
    }));
    candidate._snapCacheStamp = stamp;
    candidate._snapCachePlugs = rows;
    return rows;
  }

  function findCompatibleSnap(target, state, excludeIds = "") {
    if (!target || target.asset_kind !== "building_piece") return null;
    const moverSnaps = index.snaps[target.snap_class];
    if (!moverSnaps || !Array.isArray(moverSnaps.plugs)) return null;
    const excludedIds = toIdSet(excludeIds);
    const moverPlugRows = moverSnaps.plugs.map((plug) => {
      const matrix = plugWorldMatrix(state, plug);
      return { plug, pos: matrixTranslation(matrix) };
    });
    const candidateIds = new Set();
    for (const row of moverPlugRows) {
      for (const candidate of queryPointRadius({ x: row.pos.x, y: row.pos.y }, SPATIAL_SNAP_RADIUS_CM)) {
        if (!excludedIds.has(candidate.id)) candidateIds.add(candidate.id);
      }
    }
    const candidates = candidateIds.size
      ? Array.from(candidateIds).map((id) => placements.get(id)).filter(Boolean)
      : (!spatialIndex.placementCells.size && placements.size ? Array.from(placements.values()) : []);

    const maxD2 = SNAP_MAX_DISTANCE_CM * SNAP_MAX_DISTANCE_CM;
    let best = null;
    for (const candidate of candidates) {
      if (excludedIds.has(candidate.id) || candidate.hidden || candidate.target.asset_kind !== "building_piece") continue;
      const candidateSnaps = index.snaps[candidate.target.snap_class];
      if (!candidateSnaps || !Array.isArray(candidateSnaps.plugs)) continue;
      const candidatePlugRows = getCandidateWorldPlugs(candidate, candidateSnaps);
      for (const moverRow of moverPlugRows) {
        const mp = moverRow.pos;
        for (const candRow of candidatePlugRows) {
          const cp = candRow.pos;
          const dx = mp.x - cp.x;
          const dy = mp.y - cp.y;
          const dz = mp.z - cp.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > maxD2 || (best && d2 >= best.d2)) continue;
          if (!plugsCompatible(moverRow.plug, candRow.plug)) continue;
          best = { d2, moverPos: mp, candidatePos: cp };
        }
      }
    }
    return best;
  }

  function toIdSet(ids) {
    if (ids instanceof Set) return ids;
    if (Array.isArray(ids)) return new Set(ids.filter(Boolean));
    return ids ? new Set([ids]) : new Set();
  }

  function plugsCompatible(a, b) {
    const bPlugIgn = b.plug_ign;
    if (bPlugIgn && bPlugIgn.length && bPlugIgn.includes(a.plug_tag)) return false;
    const aPlugIgn = a.plug_ign;
    if (aPlugIgn && aPlugIgn.length && aPlugIgn.includes(b.plug_tag)) return false;
    const bPieceIgn = b.piece_ign;
    if (bPieceIgn && bPieceIgn.length && bPieceIgn.includes(a.piece_tag)) return false;
    const aPieceIgn = a.piece_ign;
    if (aPieceIgn && aPieceIgn.length && aPieceIgn.includes(b.piece_tag)) return false;
    return true;
  }

  function lookupPieceTargetByRow(row) {
    // Always prioritize exact/stem/alias piece_data_name BEFORE generic blueprint class_name fallback
    // so pieces sharing a blueprint class or undergoing BUILDPIECE_DA_ <-> DA_ patch renames never mis-resolve!
    if (row.piece_data_name) {
      const exactPd = targetLookup.byPieceDataNameExact.get(row.piece_data_name);
      if (exactPd) return exactPd;
      const stemPd = targetLookup.byPieceDataName.get(pieceDataStem(row.piece_data_name));
      if (stemPd) return stemPd;
      if (targetLookup.byPieceDataAlias) {
        for (const ak of pieceDataAliasKeys(row.piece_data_name)) {
          const hit = targetLookup.byPieceDataAlias.get(ak);
          if (hit) return hit;
        }
      }
    }
    if (row.catalog_asset_stem && targetLookup.byPieceDataAlias) {
      for (const ak of pieceDataAliasKeys(row.catalog_asset_stem)) {
        const hit = targetLookup.byPieceDataAlias.get(ak);
        if (hit) return hit;
      }
    }
    if (row.class_name) {
      const exactCls = targetLookup.byPieceClassExact.get(row.class_name);
      if (exactCls) return exactCls;
      const shortCls = targetLookup.byPieceClass.get(shortenClass(row.class_name));
      if (shortCls) return shortCls;
    }
    return null;
  }

  function buildImportPlacementEntries(data) {
    const entries = [];
    let skipped = 0;
    const missingNames = [];
    const missingRows = [];
    for (const row of data.pieces || []) {
      const target = lookupPieceTargetByRow(row);
      if (!target) {
        skipped += 1;
        if (missingNames.length < 5) missingNames.push(pieceDataStem(row.piece_data_name) || shortenClass(row.class_name) || "unknown_piece");
        missingRows.push({
          kind: "piece",
          piece_data_name: row.piece_data_name || "",
          class_name: row.class_name || "",
          catalog_asset_stem: row.catalog_asset_stem || "",
        });
        continue;
      }
      entries.push({
        target,
        transform: editorTransformFromJson(row),
        metadata: {
          piece_id: Number(row.piece_id || 0),
          stability: Number(row.stability || target.export.default_stability || 3000),
          is_ghosted: Boolean(row.is_ghosted),
          spud_guid: row.spud_guid || "",
          save_piece_id: Number(row.save_piece_id || 0),
          save_cluster_id: row.save_cluster_id || "",
          save_file_path: row.save_file_path || "",
        },
      });
    }
    for (const row of data.items || []) {
      const target =
        (row.item_asset_path ? targetLookup.byItemPathExact.get(row.item_asset_path) : null) ||
        targetLookup.byItemName.get(row.item_asset_name);
      if (!target) {
        skipped += 1;
        if (missingNames.length < 5) missingNames.push(row.item_asset_name || row.item_asset_path || "unknown_item");
        missingRows.push({
          kind: "item",
          item_asset_path: row.item_asset_path || "",
          item_asset_name: row.item_asset_name || "",
        });
        continue;
      }
      entries.push({
        target,
        transform: editorTransformFromJson(row),
        metadata: {
          actor_name: row.actor_name || "",
          actor_class: row.actor_class || ITEM_ACTOR_CLASS,
          item_count: Number(row.count || 1),
          item_source: row.item_source || "ItemData",
        },
      });
    }
    for (const row of data.actors || []) {
      const target =
        (row.actor_class ? targetLookup.byBpClassExact.get(row.actor_class) : null) ||
        (row.class_path ? targetLookup.byBpClassExact.get(row.class_path) : null) ||
        targetLookup.byBpClass.get(shortenClass(row.actor_class || row.class_path));
      if (!target) {
        skipped += 1;
        if (missingNames.length < 5) missingNames.push(shortenClass(row.actor_class || row.class_path) || "unknown_actor");
        missingRows.push({
          kind: "actor",
          actor_class: row.actor_class || "",
          class_path: row.class_path || "",
        });
        continue;
      }
      entries.push({
        target,
        transform: editorTransformFromJson(row),
        metadata: {
          actor_name: row.actor_name || "",
        },
      });
    }
    return { entries, skipped, missingNames, missingRows };
  }

  async function resolveImportEntriesWithAutoModCache(data, { allowAutoCache = true, title = "Importing Build" } = {}) {
    const totalRows = (data.pieces?.length || 0) + (data.items?.length || 0) + (data.actors?.length || 0);
    updateImportProgressHud({
      active: true,
      title,
      phase: "Matching Pieces",
      stage: 0,
      percent: 8,
      message: `Matching ${totalRows.toLocaleString()} object${totalRows === 1 ? "" : "s"} against your vanilla & modded catalog…`,
    });
    let resolved = buildImportPlacementEntries(data);
    let autoCachedKits = [];
    let neededMods = false;
    if (
      allowAutoCache &&
      resolved.skipped > 0 &&
      resolved.missingRows.length > 0 &&
      isDesktopOfflineHost() &&
      typeof window.rsdwDesktop?.autoCacheMissingMods === "function"
    ) {
      neededMods = true;
      updateImportProgressHud({
        active: true,
        title,
        phase: "Pulling Game Mods",
        stage: 1,
        modsNeeded: true,
        percent: 14,
        message: `Detected ${resolved.skipped.toLocaleString()} missing modded piece${resolved.skipped === 1 ? "" : "s"} — locating & pulling loaded game mod(s)…`,
      });
      setLoading(true, `Auto-caching loaded game mod(s) for ${resolved.skipped} modded piece${resolved.skipped === 1 ? "" : "s"}…`);
      let unsub = null;
      if (typeof window.rsdwDesktop?.onImportProgress === "function") {
        unsub = window.rsdwDesktop.onImportProgress((ev) => {
          const inner = Math.max(0, Math.min(100, Number(ev?.percent || 0)));
          const overall = 14 + Math.round((inner / 100) * 52); // 14% -> 66%
          updateImportProgressHud({
            active: true,
            title,
            phase: ev?.kitName ? `Pulling ${ev.kitName}` : "Pulling Game Mods",
            stage: 1,
            modsNeeded: true,
            percent: overall,
            message: ev?.message || `Extracting mod assets (${inner}%)…`,
          });
        });
      }
      try {
        const autoRes = await window.rsdwDesktop.autoCacheMissingMods({ missingRows: resolved.missingRows });
        if (autoRes?.changed) {
          autoCachedKits = [...(autoRes.importedKits || []), ...(autoRes.reenabledKits || [])];
          updateImportProgressHud({
            active: true,
            title,
            phase: "Refreshing Catalog",
            stage: 1,
            modsNeeded: true,
            percent: 68,
            message: `Reloading catalog with ${autoCachedKits.map((k) => k.kitName || k.kitId).join(", ")}…`,
          });
          await reloadModCatalog({ notify: false });
          resolved = buildImportPlacementEntries(data);
        }
      } catch (err) {
        console.warn("[RSDW] Auto-cache missing mods failed:", err);
      } finally {
        try { unsub?.(); } catch {}
        setLoading(false);
      }
    }
    updateImportProgressHud({
      active: true,
      title,
      phase: "Loading 3D Meshes",
      stage: 2,
      modsNeeded: neededMods,
      percent: 70,
      message: `Matched ${resolved.entries.length.toLocaleString()} piece${resolved.entries.length === 1 ? "" : "s"}${resolved.skipped ? ` (${resolved.skipped} unavailable)` : ""} — preparing 3D meshes…`,
    });
    return { ...resolved, autoCachedKits, neededMods };
  }

  async function createPlacementsBulk(entries, { statusPrefix = "Importing" } = {}) {
    let sliceStarted = performance.now();
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      await createPlacement(entry.target, entry.transform, entry.metadata, {
        id: entry.id,
        hidden: entry.hidden,
        uiCollectionId: entry.uiCollectionId || entry.ui_collection_id || "",
        select: false,
        render: false,
      });
      const completed = index + 1;
      if (completed === entries.length || performance.now() - sliceStarted >= 5) {
        els.assetStatus.textContent = `${statusPrefix} ${completed.toLocaleString()} of ${entries.length.toLocaleString()}`;
        await nextFrame();
        sliceStarted = performance.now();
      }
    }
    updateGroundGrid();
  }

  function remapAppendPieceIds(entries, importedAnchor) {
    const sourceAnchorPieceId = Number(importedAnchor?.piece_id || 0);
    let appendedAnchorPieceId = 0;
    const allocateAppendedId = createPieceIdAllocator();
    for (const entry of entries) {
      if (entry.target.asset_kind !== "building_piece") continue;
      const sourcePieceId = Number(entry.metadata.piece_id || 0);
      const nextId = allocateAppendedId();
      entry.metadata = {
        ...entry.metadata,
        piece_id: nextId,
      };
      if (sourcePieceId > 0 && sourcePieceId === sourceAnchorPieceId) {
        appendedAnchorPieceId = nextId;
      }
    }
    return appendedAnchorPieceId;
  }

  async function importBuildingJson(file, { mode = "replace" } = {}) {
    const appendMode = mode === "append";
    setLoading(true);
    try {
      els.assetStatus.textContent = "Parsing import";
      const data = JSON.parse(await file.text());
      if (worldWorkspace) {
        await importWorldBuildingJson(data, file.name, appendMode);
        return;
      }
      pushUndoSnapshot();
      const hadPlacements = placements.size > 0;
      const rows = [...(data.pieces || []), ...(data.items || []), ...(data.actors || [])];
      const importedAnchor = importedAnchorPiece(data);
      els.assetStatus.textContent = "Resolving import targets";
      const { entries, skipped } = buildImportPlacementEntries(data);
      await preloadGltfsForTargets(entries.map((entry) => entry.target), { statusPrefix: "Preloading import models" });
      bulkMutationActive = true;
      let appendedAnchorPieceId = 0;
      if (appendMode) {
        if (!hadPlacements) {
          viewOffset = importViewOffset(rows, importedAnchor);
          buildName = data.name || file.name.replace(/\.json$/i, "") || buildName;
          buildSchema = data.schema || buildSchema || "rsdwtools.buildings.v1";
        }
        appendedAnchorPieceId = remapAppendPieceIds(entries, importedAnchor);
      } else {
        viewOffset = importViewOffset(rows, importedAnchor);
        clearBuild({ resetOffset: false, render: false });
        buildName = data.name || file.name.replace(/\.json$/i, "") || "Browser Base";
        buildSchema = data.schema || "rsdwtools.buildings.v1";
        anchorPieceId = Number(importedAnchor?.piece_id || data.anchor_piece_id || 0);
      }
      await createPlacementsBulk(entries, { statusPrefix: appendMode ? "Appending" : "Importing" });
      bulkMutationActive = false;
      if (appendMode && !anchorPieceId && appendedAnchorPieceId) {
        anchorPieceId = appendedAnchorPieceId;
      }
      els.assetStatus.textContent = appendMode ? "Finalizing append" : "Finalizing import";
      setSelection([], { render: false });
      renderInspector();
      renderPlacedList();
      updateCounters();
      focusCameraOnBuild({ notify: false });
      const skippedText = skipped ? `, skipped ${skipped.toLocaleString()} missing targets` : "";
      els.assetStatus.textContent = `${appendMode ? "Appended" : "Imported"} ${entries.length.toLocaleString()} objects${skippedText}`;
      scheduleAutosave();
    } catch (error) {
      console.error(error);
      els.assetStatus.textContent = `Import failed: ${error.message}`;
      showViewportNotice(`Import failed: ${error.message}`);
    } finally {
      bulkMutationActive = false;
      setLoading(false);
    }
  }

  async function debugGenerateSyntheticBuild(options = {}) {
    const count = Math.max(1, Math.min(Number(options.count || 1000), 20000));
    const kind = options.kind || "building_piece";
    const target = targetLookup.byId.get(options.targetId || "") ||
      index.targets.find((row) => row.asset_kind === kind) ||
      index.targets.find((row) => row.asset_kind === "building_piece");
    if (!target) throw new Error("No target available for synthetic build.");
    const spacing = Number(options.spacing || 400);
    const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
    const entries = [];
    for (let i = 0; i < count; i += 1) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      entries.push({
        id: `obj_${i + 1}`,
        target,
        transform: {
          x: roundValue((col - columns / 2) * spacing),
          y: roundValue(row * spacing),
          z: 0,
          pitch: 0,
          yaw: 0,
          roll: 0,
          scale_x: 1,
          scale_y: 1,
          scale_z: 1,
        },
        metadata: target.asset_kind === "building_piece" ? { piece_id: i + 1 } : {},
      });
    }

    const started = performance.now();
    const previousAutosaveReady = autosaveReady;
    const persistAutosave = options.persist === true;
    setLoading(true);
    bulkMutationActive = true;
    if (!persistAutosave) autosaveReady = false;
    try {
      els.assetStatus.textContent = `Preparing ${count.toLocaleString()} synthetic placements`;
      await preloadGltfsForTargets([target], { statusPrefix: "Preloading benchmark model" });
      clearBuild({ resetOffset: true, render: false });
      buildName = `Synthetic ${count.toLocaleString()} ${target.display_name}`;
      buildSchema = "rsdwtools.buildings.v1";
      anchorPieceId = 0;
      await createPlacementsBulk(entries, { statusPrefix: "Benchmark importing" });
      nextObjectId = count + 1;
    } finally {
      bulkMutationActive = false;
      setLoading(false);
      autosaveReady = previousAutosaveReady;
    }
    setSelection([], { render: false });
    renderInspector();
    renderPlacedList();
    const autosaveReadyForCounters = autosaveReady;
    if (!persistAutosave) autosaveReady = false;
    updateCounters();
    autosaveReady = autosaveReadyForCounters;
    focusCameraOnBuild({ notify: false });
    const elapsedMs = Math.round(performance.now() - started);
    els.assetStatus.textContent = `Synthetic ${count.toLocaleString()} placements in ${elapsedMs.toLocaleString()} ms`;
    return {
      count,
      target_id: target.target_id,
      elapsed_ms: elapsedMs,
      spatial_cells: spatialIndex.cells.size,
    };
  }

  function installDebugHelpers() {
    window.__RSDW_BASE_BUILDER_DEBUG__ = {
      objectCount: () => placements.size,
      selectedName: () => selectedPlacement()?.target.display_name || "",
      dragActive: () => Boolean(dragSession),
      spatialCells: () => spatialIndex.cells.size,
      visualTemplateCount: () => targetVisualTemplateCache.size,
      instanceStats,
      generateSyntheticBuild: debugGenerateSyntheticBuild,
    };
  }

  function debugBenchmarkOptionsFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const count = Number(params.get("benchmark") || params.get("bench") || 0);
    if (!count) return null;
    return {
      count,
      kind: params.get("kind") || "building_piece",
      targetId: params.get("target") || "",
      spacing: Number(params.get("spacing") || 400),
      persist: params.get("persist") === "1" || params.get("autosave") === "1",
    };
  }

  function importViewOffset(rows, anchorPiece) {
    const offset = medianOffset(rows);
    if (anchorPiece) {
      const anchorZ = Number(anchorPiece.z ?? 0);
      if (Number.isFinite(anchorZ)) offset.z = anchorZ;
    }
    return offset;
  }

  function importedAnchorPiece(data) {
    const pieces = Array.isArray(data.pieces) ? data.pieces : [];
    if (!pieces.length) return null;

    const anchorPieceIdValue = Number(data.anchor_piece_id || 0);
    if (anchorPieceIdValue > 0) {
      const byPieceId = pieces.find((piece) => Number(piece.piece_id || 0) === anchorPieceIdValue);
      if (byPieceId) return byPieceId;
    }

    const anchorPieceDataIndex = Number(data.anchor_piece_data_index || 0);
    if (anchorPieceDataIndex > 0) {
      return pieces.find((piece) => Number(piece.piece_data_index || 0) === anchorPieceDataIndex) || null;
    }

    return null;
  }
  function medianOffset(rows) {
    if (!rows.length) return { x: 0, y: 0, z: 0 };
    const xs = rows.map((row) => Number(row.x || 0)).sort((a, b) => a - b);
    const ys = rows.map((row) => Number(row.y || 0)).sort((a, b) => a - b);
    const zs = rows.map((row) => Number(row.z || 0)).sort((a, b) => a - b);
    const mid = Math.floor(rows.length / 2);
    return { x: xs[mid] || 0, y: ys[mid] || 0, z: zs[mid] || 0 };
  }

  async function exportBuildingJson() {
    if (dragSession || restoringSnapshot || bulkMutationActive) { showViewportNotice("Finish the current edit first"); return; }
    const { validateProject } = await import("./basebuilder-project.js");
    try { validateProject(worldWorkspace.capture(), index, { copy: false }); }
    catch (error) { showViewportNotice(`Export unavailable: ${error.message}`); return; }
    const anchor = [...placements.values()].find(p => !p.hidden && p.target.asset_kind === "building_piece" && p.metadata.piece_id === anchorPieceId);
    const intent = await openCollectionDialog({ eyebrow: "Game Export", title: "Delivery Location", showInput: false,
      message: `Catalog ${index.version}. Saved XYZ bounds (cm): ${savedBuildBoundsLabel()}. Saved World Location: use RSDWTools Deliver Build. Place Using Anchor: use Deliver via Preview. Both export the same JSON. ${WORLD_MODE ? "" : "For a free-space prefab, use World (beta) > Place Build in World or set absolute XYZ before saved-location delivery. "}Original game captures without version metadata remain unverified.`,
      confirmLabel: worldWorkspace.deliveryMode() === "anchor" && anchor ? "Place Using Anchor" : "Saved World Location",
      confirmValue: worldWorkspace.deliveryMode() === "anchor" && anchor ? "anchor" : "saved_world_location",
      secondaryLabel: anchor ? (worldWorkspace.deliveryMode() === "anchor" ? "Saved World Location" : "Place Using Anchor") : "",
      secondaryValue: worldWorkspace.deliveryMode() === "anchor" ? "saved_world_location" : "anchor" });
    if (!intent) return;
    worldWorkspace.setDeliveryMode(intent);
    const saved = await downloadJson(
      serializeBuildingJson({ placements, buildSchema, buildName, anchorPieceId, allocatePieceId: createPieceIdAllocator() }),
      `${safeFileName(buildName || "browser_build")}.json`
    );
    if (saved?.canceled) return;
    showViewportNotice(intent === "anchor" ? "Exported — Use RSDWTools: Deliver via Preview" : "Exported — Use RSDWTools: Deliver Build");
  }

  function savedBuildBoundsLabel() {
    const rows = [...placements.values()].filter(p => !p.hidden);
    if (!rows.length) return "empty build";
    return ["x", "y", "z"].map(axis => {
      let min = Infinity, max = -Infinity;
      for (const p of rows) { min = Math.min(min, p.state[axis]); max = Math.max(max, p.state[axis]); }
      return `${axis.toUpperCase()} ${Math.round(min)} to ${Math.round(max)}`;
    }).join(", ");
  }

  async function downloadJson(data, filename) {
    if (window.rsdwDesktop?.isDesktop && typeof window.rsdwDesktop.saveExportFile === "function") {
      return window.rsdwDesktop.saveExportFile(filename, data);
    }
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    const link = document.createElement("a");
    const objectUrl = URL.createObjectURL(blob);
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
    return { canceled: false, filePath: filename };
  }

  function safeFileName(value) {
    return String(value || "building").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "building";
  }

  function snapCameraToView(view) {
    if (!camera || !controls || !view) return;
    stopViewHelperAnimation();
    const target = controls.target.clone();
    const distance = Math.max(camera.position.distanceTo(target), CAMERA_DEFAULT_DISTANCE);
    camera.position.copy(target).add(view.direction.clone().normalize().multiplyScalar(distance));
    camera.up.copy(view.up).normalize();
    camera.lookAt(target);
    controls.update();
    showViewportNotice(view.label);
  }

  function snapCameraToOppositeView() {
    if (!camera || !controls) return;
    stopViewHelperAnimation();
    const target = controls.target.clone();
    const offset = camera.position.clone().sub(target);
    if (offset.lengthSq() < 0.0001) offset.set(1, 1, 1).normalize().multiplyScalar(CAMERA_DEFAULT_DISTANCE);
    camera.position.copy(target).sub(offset);
    camera.lookAt(target);
    controls.update();
    showViewportNotice("Opposite View");
  }

  function focusCameraOnBox(box, { selectedOnly = false, notify = true } = {}) {
    if (!camera || !controls || !box || box.isEmpty()) return false;
    stopViewHelperAnimation();
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxSize = Math.max(size.x, size.y, size.z, selectedOnly ? 1 : 3);
    const offset = camera.position.clone().sub(controls.target);
    if (offset.lengthSq() < 0.0001) offset.set(0.85, 0.7, 0.85).normalize();
    const distance = camera.isPerspectiveCamera
      ? perspectiveFitDistance(box)
      : Math.max(maxSize * 1.45, CAMERA_DEFAULT_DISTANCE / 2);
    controls.target.copy(center);
    camera.position.copy(center).add(offset.normalize().multiplyScalar(distance));
    syncCameraRangeWithBox(box, { distance });
    if (camera.isOrthographicCamera) {
      const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1);
      orthographicViewSize = Math.max(radius * 2 * ORTHOGRAPHIC_PADDING, 1);
      camera.zoom = 1;
      updateCameraProjection();
    }
    controls.update();
    if (notify) showViewportNotice(selectedOnly ? "Frame Selected" : "Frame All");
    return true;
  }

  function focusCameraOnSelected({ notify = true } = {}) {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    const box = buildPlacementsWorldBox(selected);
    return focusCameraOnBox(box, { selectedOnly: true, notify });
  }

  function focusCameraOnReference(ref, { notify = true } = {}) {
    if (!ref?.root) return false;
    ref.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(ref.root);
    return focusCameraOnBox(box, { selectedOnly: true, notify });
  }

  function focusCameraOnBuild({ notify = true } = {}) {
    if (!placements.size) return;
    worldWorkspace?.beforeFrameBuild();
    const box = buildPlacementsWorldBox();
    focusCameraOnBox(box, { notify });
  }

  let builderQuickBarEl = null;

  function setEyedropperActive(next) {
    eyedropperActive = Boolean(next);
    els.stage?.classList.toggle("is-eyedropper-active", eyedropperActive);
    syncBuilderQuickBar();
  }

  function armEyedropperFromPlacement(placement) {
    if (!placement || !placement.target) return false;
    if (dragSession) endDragPlacement();
    selectPlacement(placement.id, { render: false });
    const ok = beginSmartDuplicatePlacement();
    if (ok) {
      showViewportNotice(`Picked: ${placement.target.display_name} (Yaw ${Math.round(normalizeYaw(placement.state.yaw || 0))}°)`);
    }
    return ok;
  }

  function activateEyedropper() {
    if (worldWorkspace?.isMap()) {
      showViewportNotice("Return to Build or 3D Zone to pick a piece");
      return false;
    }
    if (eyedropperActive) {
      setEyedropperActive(false);
      showViewportNotice("Eyedropper canceled");
      return false;
    }
    if (dragSession) endDragPlacement();
    const single = selectedPlacement();
    if (single) {
      return armEyedropperFromPlacement(single);
    }
    if (!placements.size) {
      showViewportNotice("Place a piece first to use Eyedropper");
      return false;
    }
    setEyedropperActive(true);
    showViewportNotice("Eyedropper: click any placed piece to build with it (Esc cancels)");
    return true;
  }

  function selectSameTypeAsSelected() {
    const selected = selectedPlacements();
    if (!selected.length) {
      showViewportNotice("Select a piece first");
      return 0;
    }
    const targetIds = new Set(selected.map((p) => p.target.target_id));
    const matches = [];
    for (const p of placements.values()) {
      if (targetIds.has(p.target.target_id) && !p.hidden) matches.push(p.id);
    }
    setSelection(matches);
    const label = selected.length === 1 ? selected[0].target.display_name : `${targetIds.size} types`;
    showViewportNotice(`Selected ${matches.length} × ${label}`);
    return matches.length;
  }

  function quickRotateSelected(deltaDeg = builderRotateStepDeg || 90) {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    pushUndoSnapshot();
    const rad = THREE.MathUtils.degToRad(deltaDeg);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    let cx = 0;
    let cy = 0;
    for (const p of selected) {
      cx += Number(p.state.x || 0);
      cy += Number(p.state.y || 0);
    }
    cx /= selected.length;
    cy /= selected.length;
    for (const p of selected) {
      if (selected.length > 1) {
        const dx = (p.state.x || 0) - cx;
        const dy = (p.state.y || 0) - cy;
        p.state.x = roundValue(cx + dx * cos - dy * sin);
        p.state.y = roundValue(cy + dx * sin + dy * cos);
      }
      p.state.yaw = normalizeYaw((p.state.yaw || 0) + deltaDeg);
      applyPlacementTransform(p);
    }
    syncSelectionAttachment();
    renderInspector();
    renderPlacedList({ selectionOnly: true, transformsOnly: true });
    scheduleGroundGridUpdate();
    scheduleAutosave();
    markRenderActive(600);
    showViewportNotice(`Rotated ${selected.length} piece${selected.length === 1 ? "" : "s"} ${deltaDeg > 0 ? "+" : ""}${deltaDeg}°`);
    return true;
  }

  function snapSelectedToGround() {
    const selected = selectedPlacements();
    if (!selected.length) return false;
    pushUndoSnapshot();
    const zone3d = window.__RSDW_ZONE3D__;
    const box = new THREE.Box3();
    let minBottomUe = Infinity;
    let sumX = 0;
    let sumY = 0;
    for (const p of selected) {
      sumX += Number(p.state.x || 0);
      sumY += Number(p.state.y || 0);
      const b = getWorldBounds(p);
      if (b && !b.isEmpty()) {
        box.union(b);
        const ueBottom = threeVectorToUe(new THREE.Vector3(0, b.min.y, 0), viewOffset).z;
        if (ueBottom < minBottomUe) minBottomUe = ueBottom;
      } else if (Number(p.state.z || 0) < minBottomUe) {
        minBottomUe = Number(p.state.z || 0);
      }
    }
    if (!Number.isFinite(minBottomUe)) return false;
    let targetGroundZ = 0;
    if (zone3d?.isActive?.() && typeof zone3d.sampleTerrainHeightAt === "function") {
      const sample = zone3d.sampleTerrainHeightAt(sumX / selected.length, sumY / selected.length);
      if (Number.isFinite(sample)) targetGroundZ = sample;
    }
    const dz = roundValue(targetGroundZ - minBottomUe);
    for (const p of selected) {
      p.state.z = roundValue((p.state.z || 0) + dz);
      applyPlacementTransform(p);
    }
    syncSelectionAttachment();
    renderInspector();
    renderPlacedList({ selectionOnly: true, transformsOnly: true });
    scheduleGroundGridUpdate();
    scheduleAutosave();
    markRenderActive(600);
    showViewportNotice(`Snapped ${selected.length} piece${selected.length === 1 ? "" : "s"} to ground (Z ${Math.round(targetGroundZ)})`);
    return true;
  }

  function syncBuilderQuickBar() {
    if (!builderQuickBarEl) return;
    const chainCb = builderQuickBarEl.querySelector("#qb-chain");
    const snapCb = builderQuickBarEl.querySelector("#qb-snap");
    const rotSel = builderQuickBarEl.querySelector("#qb-rot");
    const gridSel = builderQuickBarEl.querySelector("#qb-grid");
    const pickBtn = builderQuickBarEl.querySelector("#qb-pick");
    const multiBtn = builderQuickBarEl.querySelector("#qb-multi");
    const copyBtn = builderQuickBarEl.querySelector("#qb-copy");
    const pasteBtn = builderQuickBarEl.querySelector("#qb-paste");
    const hasSel = selectedPlacedIds.size > 0;
    const hasClip = hasBuilderClipboard();
    if (chainCb) chainCb.checked = continuousBuildEnabled;
    if (snapCb) snapCb.checked = builderSnapEnabled;
    if (rotSel) rotSel.value = String(builderRotateStepDeg);
    if (gridSel) gridSel.value = String(builderGridStepCm);
    if (pickBtn) pickBtn.classList.toggle("is-active", eyedropperActive);
    if (multiBtn) multiBtn.classList.toggle("is-active", multiSelectMode);
    if (copyBtn) copyBtn.disabled = !hasSel;
    if (pasteBtn) pasteBtn.disabled = !hasClip;
    for (const id of ["#qb-rot90", "#qb-ground", "#qb-same", "#qb-dup", "#qb-del"]) {
      const btn = builderQuickBarEl.querySelector(id);
      if (btn) btn.disabled = !hasSel;
    }
    syncGizmoHud();
  }

  function initBuilderQuickBar() {
    if (builderQuickBarEl || !els.stage) return;
    const bar = document.createElement("div");
    bar.id = "rsdw-build-quickbar";
    bar.className = "rsdw-build-quickbar";
    bar.innerHTML = `
      <label class="rsdw-build-quickbar__check" title="Magnetic piece-to-piece snapping (hold Alt to temporarily bypass)">
        <input id="qb-snap" type="checkbox" checked /> Snap
      </label>
      <button type="button" id="qb-multi" title="Multi-Select Mode: click multiple pieces without holding Ctrl/Shift (M)">Multi</button>
      <select id="qb-rot" title="Rotation step for R key and quick rotate">
        <option value="90" selected>90&deg;</option>
        <option value="45">45&deg;</option>
        <option value="15">15&deg;</option>
        <option value="5">5&deg;</option>
        <option value="1">1&deg;</option>
      </select>
      <span class="rsdw-build-quickbar__sep"></span>
      <button type="button" id="qb-copy" title="Copy selected piece(s) to clipboard (Ctrl+C)">Copy</button>
      <button type="button" id="qb-paste" title="Paste copied piece(s) (Ctrl+V, or Ctrl+Shift+V in place)">Paste</button>
      <button type="button" id="qb-undo" title="Undo (Ctrl+Z)">Undo</button>
      <button type="button" id="qb-redo" title="Redo (Ctrl+Y)">Redo</button>
      <button type="button" id="qb-del" title="Delete selected piece(s) (Del / X)">Del</button>
      <span class="rsdw-build-quickbar__sep"></span>
      <details id="qb-tools-menu" class="rsdw-build-quickbar__tools">
        <summary title="More build tools (Chain, Floor Grid, Eyedropper, Snap to Ground, Duplicate)">Tools &#9652;</summary>
        <div class="rsdw-build-quickbar__tools-menu">
          <label class="rsdw-build-quickbar__tools-row" title="Keep placing copies on every left-click (B to toggle, RMB/Esc stops)">
            <input id="qb-chain" type="checkbox" checked /> <span>Chain Build</span><em>B</em>
          </label>
          <div class="rsdw-build-quickbar__tools-row">
            <span>Floor Grid</span>
            <select id="qb-grid" title="Floor grid snap when not snapped to another piece">
              <option value="0" selected>Free</option>
              <option value="30">30 cm</option>
              <option value="75">75 cm</option>
              <option value="150">150 cm</option>
            </select>
          </div>
          <div class="rsdw-build-quickbar__tools-sep"></div>
          <button type="button" id="qb-pick" title="Eyedropper: pick any placed piece to build copies (I)"><span>Eyedropper</span><em>I</em></button>
          <button type="button" id="qb-rot90" title="Rotate selected in-place by rotation step"><span>Rotate +Step</span><em>R</em></button>
          <button type="button" id="qb-ground" title="Snap selected piece(s) flush to ground (Shift+G)"><span>Snap to Ground</span><em>Shift+G</em></button>
          <button type="button" id="qb-same" title="Select all placed pieces of this same type (Double-Click)"><span>Select Same Type</span><em>2x Click</em></button>
          <button type="button" id="qb-dup" title="Duplicate selected piece(s) (E or Ctrl+D)"><span>Duplicate</span><em>E</em></button>
        </div>
      </details>
    `;
    els.stage.appendChild(bar);
    builderQuickBarEl = bar;
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());
    const closeToolsMenu = () => {
      const m = bar.querySelector("#qb-tools-menu");
      if (m) m.open = false;
    };
    document.addEventListener("pointerdown", (ev) => {
      const m = bar.querySelector("#qb-tools-menu");
      if (m?.open && !m.contains(ev.target)) m.open = false;
    });
    bar.querySelector("#qb-chain")?.addEventListener("change", (e) => {
      continuousBuildEnabled = Boolean(e.target.checked);
      showViewportNotice(continuousBuildEnabled ? "Chain Build ON" : "Chain Build OFF");
    });
    bar.querySelector("#qb-snap")?.addEventListener("change", (e) => {
      builderSnapEnabled = Boolean(e.target.checked);
      if (dragSession?.baseState) updateDragPreviewFromBaseState();
      showViewportNotice(builderSnapEnabled ? "Magnetic Snap ON" : "Magnetic Snap OFF");
    });
    bar.querySelector("#qb-rot")?.addEventListener("change", (e) => {
      builderRotateStepDeg = Number(e.target.value) || 90;
      if (dragSession) renderPreviewRotationStatus();
    });
    bar.querySelector("#qb-grid")?.addEventListener("change", (e) => {
      builderGridStepCm = Number(e.target.value) || 0;
      if (dragSession?.baseState) updateDragPreviewFromBaseState();
      showViewportNotice(builderGridStepCm ? `Floor Grid ${builderGridStepCm}cm` : "Floor Grid Free");
    });
    bar.querySelector("#qb-multi")?.addEventListener("click", () => toggleMultiSelectMode());
    bar.querySelector("#qb-pick")?.addEventListener("click", () => { closeToolsMenu(); activateEyedropper(); });
    bar.querySelector("#qb-rot90")?.addEventListener("click", () => { closeToolsMenu(); quickRotateSelected(builderRotateStepDeg); });
    bar.querySelector("#qb-ground")?.addEventListener("click", () => { closeToolsMenu(); snapSelectedToGround(); });
    bar.querySelector("#qb-same")?.addEventListener("click", () => { closeToolsMenu(); selectSameTypeAsSelected(); });
    bar.querySelector("#qb-copy")?.addEventListener("click", () => copySelectedToClipboard({ cut: false }));
    bar.querySelector("#qb-paste")?.addEventListener("click", () => pasteFromClipboard({ inPlace: false }));
    bar.querySelector("#qb-undo")?.addEventListener("click", () => undoLastAction());
    bar.querySelector("#qb-redo")?.addEventListener("click", () => redoLastAction());
    bar.querySelector("#qb-dup")?.addEventListener("click", () => {
      closeToolsMenu();
      if (selectedPlacedIds.size > 1) duplicateSelected();
      else beginSmartDuplicatePlacement();
    });
    bar.querySelector("#qb-del")?.addEventListener("click", () => deleteSelected());
    syncBuilderQuickBar();
    initGizmoHud();
    document.getElementById("free-plane-down")?.addEventListener("click", () => stepFreePlaneZ(-300));
    document.getElementById("free-plane-up")?.addEventListener("click", () => stepFreePlaneZ(300));
    document.getElementById("build-space-select")?.addEventListener("change", (e) => {
      setBuildSpaceSize(Number(e.target.value));
    });
    document.getElementById("build-space-expand")?.addEventListener("click", () => expandBuildSpace());
    syncBuildSpaceControls(buildSpaceMinSizeM);
    window.__RSDW_BUILDER_TOOLS__ = {
      activateEyedropper,
      toggleMultiSelectMode,
      isMultiSelectMode: () => multiSelectMode,
      copySelectedToClipboard,
      pasteFromClipboard,
      hasBuilderClipboard,
      selectSameTypeAsSelected,
      quickRotateSelected,
      snapSelectedToGround,
      setEyedropperActive,
      isEyedropperActive: () => eyedropperActive,
      activateGizmo,
      setGizmoAxisLock,
      setGizmoRotateSnap,
      rotateSelectedByYaw,
      snapSelectedRotation90,
      resetSelectedRotation,
      setBuildSpaceSize,
      expandBuildSpace,
      getBuildSpaceSize: () => ({
        minSizeM: buildSpaceMinSizeM,
        gridSizeM: Number(els.stage?.dataset?.gridSize || buildSpaceMinSizeM),
        maxDistanceM: controls?.maxDistance || 0,
        cameraFarM: camera?.far || 0,
      }),
      stepFreePlaneZ,
      getGizmoState: () => ({
        mode: activeGizmoMode,
        axisLock: gizmoAxisLock,
        rotateSnapDeg: gizmoRotateSnapDeg,
        space: orientationMode,
      }),
      getAssetFilterCacheStats: () => ({ key: assetFilterCache.key, count: assetFilterCache.scored.length, revision: assetCatalogRevision }),
      getPerfStats: () => ({
        placedCount: placements.size,
        drawCalls: renderer?.info?.render?.calls ?? 0,
        triangles: renderer?.info?.render?.triangles ?? 0,
        geometries: renderer?.info?.memory?.geometries ?? 0,
        textures: renderer?.info?.memory?.textures ?? 0,
        undoDepth: undoStack.length,
        undoLimit: effectiveUndoLimit(placements.size),
        gltfCacheSize: gltfCache.size,
      }),
    };
  }

  function bindEvents() {
    initBuilderQuickBar();
    setMenu("discord-toggle", "discord-menu");
    setMenu("links-toggle", "links-menu");
    document.addEventListener("click", () => {
      closeMenus();
      closeAssetContextMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (isCollectionDialogOpen()) {
          event.preventDefault();
          closeCollectionDialog(null);
          return;
        }
        closeMenus();
        closeAssetContextMenu();
      }
    });
    els.collectionDialogForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!activeCollectionDialog) return;
      if (activeCollectionDialog.showInput) {
        const value = cleanCollectionName(els.collectionDialogInput.value);
        if (!value) {
          els.collectionDialogInput.focus();
          return;
        }
        closeCollectionDialog(value);
        return;
      }
      closeCollectionDialog(activeCollectionDialog.hasChoices ? els.collectionDialogChoice.value : activeCollectionDialog.confirmValue);
    });
    els.collectionDialogCancel?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeCollectionDialog(null);
    });
    els.collectionDialogSecondary?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!activeCollectionDialog) return;
      closeCollectionDialog(activeCollectionDialog.secondaryValue);
    });
    els.collectionDialog?.addEventListener("click", (event) => {
      if (!event.target?.matches?.("[data-dialog-cancel]")) return;
      event.preventDefault();
      event.stopPropagation();
      closeCollectionDialog(null);
    });
    els.assetSearch.addEventListener("input", () => {
      clearTimeout(assetSearchDebounceTimer);
      assetSearchDebounceTimer = setTimeout(() => {
        resetVisibleAssetResults();
        renderAssets();
      }, 65);
    });
    els.assetViewToggle?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleAssetViewMode();
    });
    els.loadMoreAssets?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      loadMoreAssets();
    });
    document.addEventListener("dragstart", (event) => {
      if (event.target?.closest?.(".asset-row, .favorite-tile")) event.preventDefault();
    });
    els.controlsHud?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleControlsHud();
    });
    els.controlsHud?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      toggleControlsHud();
    });
    els.orientationToggle?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleOrientationMode();
    });
    for (const button of els.kindButtons) {
      button.addEventListener("click", () => {
        activeKind = button.dataset.kind;
        activeCategoryPath = "";
        resetVisibleAssetResults();
        for (const other of els.kindButtons) other.classList.toggle("is-active", other === button);
        renderCategoryButtons();
        renderAssets();
      });
    }
    els.importJson.addEventListener("click", async (event) => {
      event.preventDefault();
      const mode = await chooseImportMode();
      if (!mode) return;
      pendingImportMode = mode;
      els.fileInput.click();
    });
    els.fileInput.addEventListener("change", () => {
      const file = els.fileInput.files && els.fileInput.files[0];
      if (file) importBuildingJson(file, { mode: pendingImportMode });
      pendingImportMode = "replace";
      els.fileInput.value = "";
    });
    els.importReference?.addEventListener("click", () => els.referenceFileInput?.click());
    els.referenceFileInput?.addEventListener("change", () => {
      if (els.referenceFileInput.files?.length) importReferenceFiles(els.referenceFileInput.files);
      els.referenceFileInput.value = "";
    });
    els.exportJson.addEventListener("click", exportBuildingJson);
    els.clearBuild.addEventListener("click", () => clearBuild({ recordUndo: true }));
    els.placedNewCollection?.addEventListener("click", (event) => {
      event.preventDefault();
      createUiCollection();
    });
    els.placedMoveSelected?.addEventListener("click", (event) => {
      event.preventDefault();
      moveSelectedToChosenCollection();
    });
    els.placedCollectionSelect?.addEventListener("change", syncCollectionMoveButton);
    els.placedRemoveFromCollection?.addEventListener("click", (event) => {
      event.preventDefault();
      removeSelectedFromUiCollection();
    });
    els.setAnchor.addEventListener("click", setSelectedAnchor);
    els.clearAnchor.addEventListener("click", () => {
      pushUndoSnapshot();
      anchorPieceId = 0;
      updateCounters();
      renderInspector();
      scheduleAutosave();
    });
    for (const input of els.transformInputs) {
      input.addEventListener("change", () => {
        const placement = selectedPlacement();
        if (!placement) return;
        const key = input.dataset.transform;
        if (key.startsWith("scale") && !canScalePlacement(placement)) {
          renderInspector();
          renderScaleOverrideMessage();
          return;
        }
        pushUndoSnapshot();
        placement.state[key] = Number(input.value);
        if (key.startsWith("scale") && placement.state[key] <= 0) placement.state[key] = 0.01;
        applyPlacementTransform(placement);
        renderInspector();
        renderPlacedList();
        scheduleAutosave();
      });
    }
    window.addEventListener("beforeunload", saveAutosave);
    window.addEventListener("pointermove", (event) => {
      if (transformControls?.dragging) updateGizmoSnapModifierFromEvent(event);
    }, { passive: true });
    window.addEventListener("keyup", (event) => {
      updateGizmoSnapModifierFromEvent(event);
      if (event.key === "Alt") {
        builderAltFreeMove = false;
        if (dragSession?.baseState) updateDragPreviewFromBaseState();
      }
      flyNav.keys.delete(event.code);
      if (event.key.toLowerCase() === "d") setDuplicateNudgeModifier(false);
    });
    window.addEventListener("blur", () => {
      setGizmoSnapModifier(false);
      setDuplicateNudgeModifier(false);
      builderAltFreeMove = false;
      flyNav.keys.clear();
    });
    window.addEventListener("keydown", (event) => {
      // NEVER steal typing or Backspace/Delete from text fields or any open desktop modal!
      const tgt = event.target;
      if (tgt && (["INPUT", "TEXTAREA", "SELECT"].includes(tgt.tagName) || tgt.isContentEditable)) return;
      const htmlEl = document.documentElement;
      if (htmlEl.classList.contains("is-prop-builder-open") || htmlEl.classList.contains("is-home-open")) return;
      if (document.querySelector(".rsdw-modal-backdrop:not([hidden])")) return;
      if (restoringSnapshot || bulkMutationActive) { event.preventDefault(); return; }
      updateGizmoSnapModifierFromEvent(event);
      if (isCollectionDialogOpen()) return;
      const key = event.key.toLowerCase();
      if (key === "v" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        toggleCameraNavMode();
        return;
      }
      if (cameraNavMode === "fly" && !event.ctrlKey && !event.metaKey && FLY_NAV_CODES.has(event.code)) {
        event.preventDefault();
        flyNav.keys.add(event.code);
        return;
      }
      if (dragSession?.buildImport) {
        if (key === "escape") { event.preventDefault(); endDragPlacement(); showViewportNotice("Import canceled"); }
        else if (key === "r") { event.preventDefault(); cycleDragRotateStep(); }
        else if (key === "f") { event.preventDefault(); flipDragPreviewYaw(); }
        else if (key === "t") { event.preventDefault(); toggleSolidView(); }
        else if (handleViewportViewShortcut(event)) event.preventDefault();
        else event.preventDefault();
        return;
      }
      if (key === "d") setDuplicateNudgeModifier(true);
      const smartNudgeDirection = smartDuplicateNudgeDirectionFromEvent(event);
      if (duplicateNudgeModifierActive && smartNudgeDirection) {
        event.preventDefault();
        if (!event.repeat) smartDuplicateNudge(smartNudgeDirection.id);
        return;
      }
      if (handleViewportViewShortcut(event)) {
        event.preventDefault();
        return;
      }
      if (event.key === "Alt" && !builderAltFreeMove) {
        builderAltFreeMove = true;
        if (dragSession?.baseState) updateDragPreviewFromBaseState();
      }
      if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey) {
        event.preventDefault();
        undoLastAction();
      } else if ((event.ctrlKey || event.metaKey) && (key === "y" || (key === "z" && event.shiftKey))) {
        event.preventDefault();
        redoLastAction();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === "c") {
        event.preventDefault();
        copySelectedToClipboard({ cut: false });
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === "x") {
        event.preventDefault();
        copySelectedToClipboard({ cut: true });
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === "v") {
        event.preventDefault();
        pasteFromClipboard({ inPlace: event.shiftKey });
      } else if (dragSession && key === "r") {
        event.preventDefault();
        rotateDragPreviewBy(event.shiftKey ? -1 : 1);
      } else if (dragSession && key === "f") {
        event.preventDefault();
        flipDragPreviewYaw();
      } else if (key === "m" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        toggleMultiSelectMode();
      } else if (key === "b" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        continuousBuildEnabled = !continuousBuildEnabled;
        syncBuilderQuickBar?.();
        showViewportNotice(continuousBuildEnabled ? "Chain Build ON (click continuously to place)" : "Chain Build OFF (single placement)");
      } else if (key === "i" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        activateEyedropper();
      } else if (key === "s" && (event.ctrlKey || event.metaKey) && event.shiftKey) {
        event.preventDefault();
        selectSameTypeAsSelected();
      } else if (key === "g" && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        snapSelectedToGround();
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (eyedropperActive) { setEyedropperActive(false); showViewportNotice("Eyedropper canceled"); return; }
        if (dragSession) { endDragPlacement(); return; }
        if (activeGizmoMode) { clearActiveGizmo(); showViewportNotice("Widget Editing Off"); return; }
        if (multiSelectMode) { toggleMultiSelectMode(false); return; }
        if (selectionGesture) endSelectionGesture();
        else selectPlacement("");
      } else if (activeGizmoMode && !event.ctrlKey && !event.metaKey && !event.altKey && (key === "1" || key === "2" || key === "3" || key === "x" || key === "z" || (key === "y" && event.shiftKey))) {
        event.preventDefault();
        if (key === "1") setGizmoAxisLock("x");
        else if (key === "2") setGizmoAxisLock("y");
        else if (key === "3") setGizmoAxisLock("z");
        else if (event.shiftKey) {
          // Shift+Z = Horizontal XY Ground Plane; Shift+X = YZ Plane; Shift+Y = Y Axis lock
          setGizmoAxisLock(key === "z" ? "xy" : key === "x" ? "yz" : "y");
        } else {
          setGizmoAxisLock(key);
        }
      } else if (key === "y" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        activateGizmo("scale");
      } else if (key === "f" && !event.ctrlKey && !event.metaKey && !event.altKey && !dragSession && selectedPlacedIds.size) {
        event.preventDefault();
        rotateSelectedByYaw(180);
      } else if (event.key === "Delete" || event.key === "Backspace" || (!activeGizmoMode && key === "x")) {
        event.preventDefault();
        deleteSelected();
      } else if (key === "h") {
        event.preventDefault();
        toggleSelectedHidden();
      } else if (key === "t" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        toggleSolidView();
      } else if (key === "d" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
        duplicateSelected();
      } else if (key === "e") {
        event.preventDefault();
        if (selectedPlacedIds.size > 1) duplicateSelected();
        else beginSmartDuplicatePlacement();
      } else if (key === "g") {
        event.preventDefault();
        activateGizmo("translate");
      } else if (key === "r" && event.altKey && event.shiftKey) {
        event.preventDefault();
        snapSelectedRotation90();
      } else if (key === "r" && event.altKey) {
        event.preventDefault();
        resetSelectedRotation();
      } else if (key === "r") {
        event.preventDefault();
        activateGizmo("rotate");
      } else if (event.key === "[" && !event.ctrlKey && !event.metaKey && selectedPlacedIds.size) {
        event.preventDefault();
        rotateSelectedByYaw(-90);
      } else if (event.key === "]" && !event.ctrlKey && !event.metaKey && selectedPlacedIds.size) {
        event.preventDefault();
        rotateSelectedByYaw(90);
      } else if (event.key === "PageUp" && !WORLD_MODE) {
        event.preventDefault();
        stepFreePlaneZ(300);
      } else if (event.key === "PageDown" && !WORLD_MODE) {
        event.preventDefault();
        stepFreePlaneZ(-300);
      } else if (key === "q") {
        event.preventDefault();
        snapSelected();
      } else if (key === "o") {
        event.preventDefault();
        toggleOrientationMode();
      } else if (key === "a") {
        event.preventDefault();
        toggleSelectAll();
      }
    });
  }

  function setMenu(toggleId, menuId) {
    const toggle = document.getElementById(toggleId);
    const menu = document.getElementById(menuId);
    if (!toggle || !menu) return;
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = menu.hidden;
      closeMenus();
      menu.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    });
  }

  function closeMenus() {
    document.querySelectorAll(".rsdw-menu__panel").forEach((panel) => {
      panel.hidden = true;
    });
    document.querySelectorAll(".rsdw-iconbtn[aria-expanded]").forEach((button) => {
      button.setAttribute("aria-expanded", "false");
    });
  }

  async function importWorldBuildingJson(data, filename, append) {
    if (dragSession || restoringSnapshot || bulkMutationActive) throw Error("Finish the current edit before importing");
    validateBuildImport(data);
    const { entries, skipped, missingNames } = await resolveImportEntriesWithAutoModCache(data);
    if (!entries.length) {
      throw Error(`Import has ${skipped} unavailable targets (${missingNames.join(", ")}); install/enable their Mod Kit first`);
    }
    if (skipped) {
      if (!isDesktopOfflineHost()) {
        throw Error(`Import has ${skipped} unavailable targets; current project retained`);
      }
      setLoading(false);
      const proceedPartial = await openCollectionDialog({
        eyebrow: "Missing Mod Pieces",
        title: `Skip ${skipped} Unavailable Target${skipped === 1 ? "" : "s"}?`,
        message: `${filename} matched ${entries.length.toLocaleString()} objects, but ${skipped} target(s) are not installed or enabled (${missingNames.join(", ")}). Import the ${entries.length.toLocaleString()} available objects anyway?`,
        confirmLabel: `Import ${entries.length.toLocaleString()} Available`,
        confirmValue: "proceed",
        cancelLabel: "Cancel",
        showInput: false,
      });
      if (!proceedPartial) return;
    }
    setLoading(false);
    const location = await openCollectionDialog({
      eyebrow: "Build Import", title: "Import Location",
      message: `${filename} (${entries.length.toLocaleString()} objects). Original Location keeps the saved coordinates. Place Here previews the whole build${worldWorkspace.isMap() ? " at your current build location" : " before placement"}.`,
      confirmLabel: "Original Location", confirmValue: "original",
      secondaryLabel: "Place Here", secondaryValue: "here", showInput: false,
    });
    if (!location) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (location === "here" && worldWorkspace.isMap()) {
      await worldWorkspace.returnToBuild();
    }
    const before = captureBuildSnapshot();
    const anchor = importedAnchorPiece(data);
    const anchorEntry = anchor
      ? entries.find((e) => e.target.asset_kind === "building_piece" && Number(e.metadata.piece_id) === Number(anchor.piece_id)) || null
      : null;
    const snapshot = buildImportSnapshot(before, entries, { append,
      name: data.name || filename.replace(/\.json$/i, ""), anchorEntry });
    const { validateProject } = await import("./basebuilder-project.js");
    validateProject({...worldWorkspace.capture(),build:snapshot},index);
    if (location === "here") {
      await beginWorldBuildPreview({ before, snapshot, entries, anchorEntry, append });
    } else await commitWorldBuildImport(before, snapshot, { count: entries.length, append });
  }

  async function commitWorldBuildImport(before, snapshot, { count, append, frame = true, moveBuild = false, title = "Importing Build", modsNeeded = false, autoCachedKits = [] }) {
    const uniqueTargets = [...new Map((snapshot.placements || []).map((p) => [p.target_id, targetLookup.byId.get(p.target_id)]).filter(([, t]) => Boolean(t))).values()];
    if (uniqueTargets.length) {
      await preloadGltfsForTargets(uniqueTargets, {
        statusPrefix: "Loading 3D models",
        onProgress: (done, total) => {
          const pct = 70 + Math.round((done / Math.max(1, total)) * 20);
          updateImportProgressHud({
            active: true,
            title,
            phase: "Loading 3D Meshes",
            stage: 2,
            modsNeeded,
            percent: pct,
            message: `Loading 3D meshes & textures (${done.toLocaleString()} / ${total.toLocaleString()})…`,
          });
        },
      });
    }
    updateImportProgressHud({
      active: true,
      title,
      phase: "Placing Build",
      stage: 3,
      modsNeeded,
      percent: 93,
      message: `Placing ${count.toLocaleString()} object${count === 1 ? "" : "s"} in viewport…`,
    });
    const staged = await prepareWorldProjectRestore(snapshot);
    const history = [...undoStack];
    commitWorldProjectRestore(staged, snapshot);
    undoStack.push(...history); pushUndoSnapshot(before);
    if (frame) focusCameraOnBuild({notify:false});
    scheduleAutosave();
    const cachedLabels = (autoCachedKits || []).map((k) => k.kitName || k.kitId).filter(Boolean);
    const summary = `${moveBuild ? "Moved build:" : append ? "Appended" : "Imported"} ${count.toLocaleString()} object${count === 1 ? "" : "s"}${cachedLabels.length ? ` • auto-cached ${cachedLabels.join(", ")}` : ""}`;
    els.assetStatus.textContent = summary;
    updateImportProgressHud({
      active: true,
      title,
      phase: "Complete",
      stage: 4,
      modsNeeded,
      percent: 100,
      tone: "ok",
      message: summary,
      autoHideMs: 3200,
    });
  }

  async function beginPlaceBuildInWorld() {
    if (dragSession || restoringSnapshot || bulkMutationActive) throw Error("Finish the current edit first");
    if (!placements.size) { showViewportNotice("Add or import a build first"); return; }
    if (worldWorkspace.isMap()) await worldWorkspace.returnToBuild();
    const before = captureBuildSnapshot();
    const entries = before.placements.filter(p => !p.hidden).map(p => ({ target: targetLookup.byId.get(p.target_id), transform: { ...p.state } }));
    if (!entries.length) { showViewportNotice("Show at least one actor before placing the build"); return; }
    const anchor = before.placements.find(p => !p.hidden && p.metadata.piece_id === anchorPieceId && targetLookup.byId.get(p.target_id)?.asset_kind === "building_piece");
    const anchorEntry = anchor ? { transform: anchor.state } : null;
    await beginWorldBuildPreview({ before, snapshot: structuredClone(before), entries, anchorEntry, append: false, moveBuild: true });
  }

  async function beginWorldBuildPreview({ before, snapshot, entries, anchorEntry, append, moveBuild = false }) {
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    const ghost = new THREE.Group();
    let store = null, preparedGhost = false;
    shell.inert = true; setLoading(true); bulkMutationActive = true;
    try {
      const targets = [...new Map(entries.map(e => [e.target.target_id, e.target])).values()];
      await preloadGltfsForTargets(targets, { statusPrefix: "Preparing build preview" });
      for (const target of targets) { await visualTemplateForTarget(target); instanceTemplateForTarget(target); }
      const bounds = new THREE.Box3(), matrix = new THREE.Matrix4(), box = new THREE.Box3();
      let slice = performance.now();
      for (const entry of entries) {
        const template = instanceTemplateForTarget(entry.target);
        bounds.union(box.copy(template.bounds).applyMatrix4(ueTransformToThreeMatrix4(entry.transform, viewOffset, matrix)));
        if (performance.now() - slice >= 5) { await nextFrame(); slice = performance.now(); }
      }
      if (bounds.isEmpty()) throw Error("Build has no preview geometry");
      const bottom = bounds.getCenter(new THREE.Vector3()); bottom.y = bounds.min.y;
      const pivot = anchorEntry ? { x: anchorEntry.transform.x, y: anchorEntry.transform.y, z: anchorEntry.transform.z }
        : threeVectorToUe(bottom, viewOffset);
      // Static instance matrices are relative to a movable parent. No per-object
      // transform, picking index, or material update is needed on mouse movement.
      store = createInstanceStore({ root: ghost, legacy: true, templateForTarget: instanceTemplateForTarget,
        matrixForPlacement: (p, out) => placementRootMatrix(p, pivot, out), isVisible: () => true });
      store.reserve(entries.map(entry => ({ target: entry.target, state: entry.transform })));
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const p = { id: `preview_${i}`, target: entry.target, state: entry.transform, visual: {} };
        if (!store.add(p)) {
          const clone = cloneResolvedVisualGroup(p.target);
          if (!clone) throw Error(`Unable to preview ${p.target.display_name}`);
          setObjectSolidView(clone, false);
          updateObjectFromState(clone, p.state, pivot); ghost.add(clone);
        }
        if (performance.now() - slice >= 5) {
          els.assetStatus.textContent = `Preparing preview ${i + 1} of ${entries.length}`;
          await nextFrame(); slice = performance.now();
        }
      }
      store.flush(); prepareGhostObject(ghost); preparedGhost = true;
      ghost.visible = false; ghost.name = "Whole build preview";
      clearActiveGizmo();
      const lockedPanels = [...document.querySelectorAll(".asset-panel, .inspector, .toolbar, #world-workspace")].map(el => [el, el.inert]);
      for (const [element] of lockedPanels) element.inert = true;
      dragSession = { token: Symbol("build-import"), ghost, ghostStore: store, lockedPanels,
        buildImport: { before, snapshot, startIndex: snapshot.placements.length - entries.length, pivot, count: entries.length, append, moveBuild },
        state: null, baseState: null, yawOffset: 0, zOffset: 0, rotateStepIndex: 0,
        clickToPlace: true, canDrop: false, snapped: false, sourcePlacementId: "" };
      scene.add(ghost);
      if (moveBuild) {
        rootGroup.visible = false;
        for (const helper of selectionBoxes.values()) helper.visible = false;
        if (largeSelectionOutline) largeSelectionOutline.object.visible = false;
      }
      document.body.classList.add("is-dragging-asset"); els.stage.classList.add("is-drag-target");
      disablePreviewZoom(); renderControlsHud();
      window.addEventListener("pointermove", onClickPreviewPointerMove);
      window.addEventListener("wheel", onPreviewWheel, { passive: false });
      renderPreviewRotationStatus(`Place ${entries.length.toLocaleString()} objects`);
    } catch (error) {
      if (preparedGhost) {
        setObjectSolidView(ghost, false);
        const materials = new Set();
        ghost.traverse(obj => { if (obj.material) for (const m of [obj.material].flat()) materials.add(m); });
        for (const material of materials) material.dispose();
      }
      store?.dispose(); disposeClonedSkeletons(ghost); ghost.clear(); throw error;
    } finally { shell.inert = wasInert; bulkMutationActive = false; setLoading(false); }
  }

  async function prepareWorldProjectRestore(snapshot) {
    if (!PERFORMANCE_LEGACY) return prepareInstancedWorldRestore(snapshot);
    restoringSnapshot = true;
    document.querySelector(".builder-shell").inert = true;
    setLoading(true);
    try {
      const rows = snapshot.placements.map(row => ({ ...row, target: targetLookup.byId.get(row.target_id) }));
      if (rows.some(row => !row.target)) throw Error("Project contains missing targets");
      const unique = [...new Map(rows.map(row => [row.target.target_id, row.target])).values()];
      await preloadGltfsForTargets(unique, { statusPrefix: "Preparing project" });
      for (const target of unique) {
        const template = await visualTemplateForTarget(target);
        // Instanced actors become editable meshes on selection. Prepare that shader
        // variant during project loading instead of on the user's first click.
        await renderer.compileAsync(template, camera, scene);
        await worldWorkspace?.layer.prepareEditable?.(template,scene);
      }
      await prepareSelectionShaders();
      const staged = [];
      for (const row of rows) {
        const group = cloneResolvedVisualGroup(row.target);
        if (!group) throw Error("Unable to prepare " + row.target.target_id);
        attachRootUserData(group, row.id);
        staged.push({ id: row.id, target: row.target, state: { ...row.state }, metadata: { ...row.metadata },
          hidden: row.hidden, uiCollectionId: row.ui_collection_id || "", group, visual: null });
        if (staged.length % 100 === 0) await nextFrame();
      }
      return staged;
    } finally { restoringSnapshot = false; document.querySelector(".builder-shell").inert = false; setLoading(false); }
  }

  function commitWorldProjectRestore(staged, snapshot) {
    if (!Array.isArray(staged)) return commitInstancedWorldRestore(staged, snapshot);
    bulkMutationActive = true;
    try {
      endDragPlacement();
      clearBuild({ resetOffset: false, render: false });
      applyUiCollectionState(uiCollectionStateFromSnapshot(snapshot));
      viewOffset = { ...snapshot.view_offset };
      buildName = snapshot.build_name;
      buildSchema = snapshot.build_schema;
      anchorPieceId = snapshot.anchor_piece_id;
      nextObjectId = snapshot.next_object_id;
      nextPieceId = snapshot.next_piece_id;
      nextUiCollectionId = snapshot.next_ui_collection_id;
      for (const placement of staged) {
        placements.set(placement.id, placement);
        rootGroup.add(placement.group);
        const visual = ensurePlacementVisualState(placement);
        visual.backend = "real"; visual.root = placement.group;
        promotedPlacementIds.add(placement.id);
        setVisualTransform(placement);
      }
      undoStack.length = 0;
      setSelection(snapshot.selected_ids || [], { render: false });
    } finally { bulkMutationActive = false; }
    renderAssets(); renderInspector(); renderPlacedList(); updateCounters(); updateGroundGrid();
    instanceStore?.flush(camera);
    if (renderer && scene && camera) renderer.render(scene, camera);
  }

  async function prepareInstancedWorldRestore(snapshot) {
    const root = new THREE.Group(), offset = { ...snapshot.view_offset };
    const store = makeInstanceStore(root, offset), stagedPlacements = new Map(), promoted = new Set();
    const stagedIndex = { cells: new Map(), placementCells: new Map() };
    const selected = new Set(snapshot.selected_ids || []);
    const previousRestoring = restoringSnapshot;
    const shell = document.querySelector(".builder-shell"), wasInert = shell.inert;
    restoringSnapshot = true;
    shell.inert = true; setLoading(true);
    try {
      const rows = snapshot.placements.map(row => ({ ...row, target: targetLookup.byId.get(row.target_id) }));
      if (rows.some(row => !row.target)) throw Error("Project contains missing targets");
      const targets = [...new Map(rows.map(row => [row.target.target_id, row.target])).values()];
      await preloadGltfsForTargets(targets, { statusPrefix: "Preparing project" });
      for (const target of targets) {
        const template = await visualTemplateForTarget(target);
        instanceTemplateForTarget(target);
        await renderer.compileAsync(template, camera, scene);
        await worldWorkspace?.layer.prepareEditable?.(template,scene);
      }
      await prepareSelectionShaders();
      store.reserve(rows);
      let slice = performance.now();
      for (const row of rows) {
        const p = { id: row.id, target: row.target, state: { ...row.state }, metadata: { ...row.metadata },
          hidden: row.hidden, uiCollectionId: row.ui_collection_id || "", group: null, visual: null };
        const visual = ensurePlacementVisualState(p);
        if ((selected.size <= SELECTION_PROMOTION_LIMIT && selected.has(p.id)) || !store.add(p)) {
          p.group = cloneResolvedVisualGroup(p.target);
          if (!p.group) throw Error("Unable to prepare " + p.target.target_id);
          attachRootUserData(p.group, p.id);
          updateObjectFromState(p.group, p.state, offset);
          p.group.updateMatrixWorld(true); p.group.visible = !p.hidden; root.add(p.group);
          visual.backend = "real"; visual.root = p.group;
          visual.worldBounds.setFromObject(p.group);
          if (instancingEligibleForPlacement(p)) promoted.add(p.id);
        } else visual.worldBounds.copy(visual.localBounds).applyMatrix4(placementRootMatrix(p, offset));
        visual.worldBoundsDirty = false;
        stagedPlacements.set(p.id, p);
        const box = visual.worldBounds;
        const cells = cellsForSpatialBounds({ minX: box.min.x / UNIT_SCALE + offset.x, maxX: box.max.x / UNIT_SCALE + offset.x,
          minY: box.min.z / UNIT_SCALE + offset.y, maxY: box.max.z / UNIT_SCALE + offset.y });
        stagedIndex.placementCells.set(p.id, cells);
        for (const key of cells) { if (!stagedIndex.cells.has(key)) stagedIndex.cells.set(key, new Set()); stagedIndex.cells.get(key).add(p.id); }
        if (performance.now() - slice >= 5) { await nextFrame(); slice = performance.now(); }
      }
      store.flush(camera);
      await renderer.compileAsync(root, camera, scene);
      return { root, store, placements: stagedPlacements, promoted, index: stagedIndex };
    } catch (error) {
      store.dispose(); disposeClonedSkeletons(root); root.clear(); throw error;
    } finally {
      restoringSnapshot = previousRestoring;
      shell.inert = wasInert; setLoading(previousRestoring);
    }
  }

  function commitInstancedWorldRestore(staged, snapshot) {
    pendingSpatialUpdates.clear();
    bulkMutationActive = true;
    const oldRoot = rootGroup, oldStore = instanceStore;
    try {
      endDragPlacement(); transformControls.detach();
      for (const helper of selectionBoxes.values()) { helper.removeFromParent(); helper.geometry.dispose(); helper.material.dispose(); }
      selectionBoxes.clear();
      if (largeSelectionOutline) largeSelectionOutline.object.visible = false;
      selectedPlacedIds.clear(); activePlacementId = ""; activeGizmoMode = "";
      rootGroup = staged.root; instanceStore = staged.store; placements = staged.placements;
      promotedPlacementIds = staged.promoted; spatialIndex = staged.index;
      viewOffset = { ...snapshot.view_offset }; worldAuthoredBounds = null;
      oldRoot.removeFromParent(); scene.add(rootGroup);
      oldStore.dispose(); disposeClonedSkeletons(oldRoot); oldRoot.clear();
      applyUiCollectionState(uiCollectionStateFromSnapshot(snapshot));
      buildName = snapshot.build_name; buildSchema = snapshot.build_schema; anchorPieceId = snapshot.anchor_piece_id;
      nextObjectId = snapshot.next_object_id; nextPieceId = snapshot.next_piece_id; nextUiCollectionId = snapshot.next_ui_collection_id;
      undoStack.length = 0;
      setSelection(snapshot.selected_ids || [], { render: false });
      invalidateAllScreenBounds(); syncInstanceStatsDataset();
    } finally { bulkMutationActive = false; }
    renderAssets(); renderInspector(); renderPlacedList(); updateCounters(); updateGroundGrid();
    instanceStore?.flush(camera);
    if (renderer && scene && camera) renderer.render(scene, camera);
  }

  async function initializeWorldWorkspace() {
    document.body.classList.add("world-editor");
    els.exportJson.textContent = "Export Build";
    const { createBuilderWorkspace } = await import("./basebuilder-workspace.js");
    worldWorkspace = await createBuilderWorkspace({
      catalog: index, renderer, scene, controls, getCamera: () => camera,
      getOrigin: () => [viewOffset.x, viewOffset.y, viewOffset.z],
      setOrigin(value) { viewOffset = { x: value[0], y: value[1], z: value[2] }; },
      captureCamera: () => ({ position_cm: Object.values(threeVectorToUe(camera.position, viewOffset)),
        target_cm: Object.values(threeVectorToUe(controls.target, viewOffset)), projection: cameraProjectionMode, size: orthographicViewSize }),
      resetView() { switchCameraProjection("perspective", {notify:false}); camera.position.set(6,7,8); controls.target.set(0,0.4,0); controls.update(); },
      hasReferences: () => referenceModels.size > 0,
      clearReferences() { for (const ref of [...referenceModels.values()]) disposeReference(ref); renderInspector(); renderPlacedList(); },
      async prepareWorldShaders(layer) {
        const targets = [...new Map([...placements.values()].map(p => [p.target.target_id, p.target])).values()];
        for (const target of targets) await layer.prepareEditable(await visualTemplateForTarget(target), scene);
        await layer.prepareEditable(rootGroup, scene);
      },
      placeBuild: beginPlaceBuildInWorld,
      setGroundPlaneZ(zCm) {
        if (!Number.isFinite(Number(zCm))) return;
        const val = Math.round(Number(zCm));
        if (els.planeZ) els.planeZ.value = String(val);
        dragPlane.constant = -(val - viewOffset.z) / 100;
        if (groundGrid) groundGrid.position.y = (val - viewOffset.z) / 100 + GROUND_GRID_Y;
        if (groundPaperMesh) groundPaperMesh.position.y = (val - viewOffset.z) / 100 + GROUND_GRID_Y - 0.004;
        markRenderActive(600);
      },
      placeBuildAtWorld(ueCoords, opts = {}) {
        if (!placements.size) {
          showViewportNotice("No active build to place yet — pick a piece or open a preset first.");
          return;
        }
        const rows = [...placements.values()];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
        for (const r of rows) {
          const sx = Number(r.state?.x ?? 0);
          const sy = Number(r.state?.y ?? 0);
          const sz = Number(r.state?.z ?? 0);
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
          if (sz < minZ) minZ = sz;
        }
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const targetX = Number(ueCoords[0]);
        const targetY = Number(ueCoords[1]);
        const dz = Number(ueCoords[2]) - minZ;
        if (!Number.isFinite(targetX) || !Number.isFinite(targetY) || !Number.isFinite(dz)) return;
        const yawDelta = Number(opts?.yawDeltaDeg || 0);
        const rad = THREE.MathUtils.degToRad(yawDelta);
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        pushUndoSnapshot();
        for (const r of rows) {
          const rx = Number(r.state?.x ?? 0) - cx;
          const ry = Number(r.state?.y ?? 0) - cy;
          const nx = targetX + (yawDelta ? (rx * cos - ry * sin) : rx);
          const ny = targetY + (yawDelta ? (rx * sin + ry * cos) : ry);
          const nyaw = (((Number(r.state?.yaw ?? 0) + yawDelta) % 360) + 360) % 360;
          r.state = {
            ...r.state,
            x: nx,
            y: ny,
            z: Number(r.state?.z ?? 0) + dz,
            yaw: yawDelta ? nyaw : Number(r.state?.yaw ?? 0),
          };
          applyPlacementTransform(r);
        }
        instanceStore?.flush(camera);
        invalidateAllScreenBounds();
        renderInspector();
        renderPlacedList();
        saveAutosave();
        showViewportNotice(`Placed ${rows.length} pieces on terrain at X ${Math.round(targetX)} Y ${Math.round(targetY)} Z ${Math.round(ueCoords[2])}${yawDelta ? ` (Yaw ${Math.round(yawDelta)}°)` : ""}`);
        markRenderActive(1600);
      },
      markRenderActive,
      setAuthoringMode(mode, free) {
        WORLD_MODE = mode === "world";
        els.stage.dataset.workspaceMode = mode;
        els.importReference.disabled = WORLD_MODE;
        els.importReference.title = WORLD_MODE ? "Reference models are not included in project saves" : "Reference models are not saved; re-import them after reload";
        referenceGroup.visible = !WORLD_MODE;
        const [hemi, key, fill] = normalSceneLights;
        hemi.color.set(WORLD_MODE ? 0xe4efff : 0xfff4df); hemi.groundColor.set(WORLD_MODE ? 0x676058 : 0x6f7d72); hemi.intensity = WORLD_MODE ? 1.4 : 2.3;
        key.color.set(WORLD_MODE ? 0xfff3dd : 0xffe3bd); key.intensity = WORLD_MODE ? 2.4 : 2.1;
        key.position.set(...(WORLD_MODE ? [-100,230,-80] : [8,10,6])); fill.intensity = WORLD_MODE ? 0 : 0.85;
        defaultToneMappingExposure = WORLD_MODE ? 1 : 1.05; scene.environmentIntensity = WORLD_MODE ? 0.55 : 1;
        if (WORLD_MODE) scene.background = new THREE.Color(0x303b40);
        else applyViewportTheme(document.documentElement.dataset.theme || "glass");
        applySolidViewLighting(); updateGroundGrid();
        if (!WORLD_MODE && groundGrid) {
          groundGrid.position.y = (free.plane_z_cm - viewOffset.z) / 100 + GROUND_GRID_Y;
          if (groundPaperMesh) groundPaperMesh.position.y = (free.plane_z_cm - viewOffset.z) / 100 + GROUND_GRID_Y - 0.004;
          dragPlane.constant = -(free.plane_z_cm - viewOffset.z) / 100;
        }
        resize();
      },
      getOrientation: () => orientationMode, getOrthoSize: () => orthographicViewSize,
      captureBuild: captureBuildSnapshot, prepareRestore: prepareWorldProjectRestore, commitRestore: commitWorldProjectRestore,
      count: () => placements.size, name: () => safeFileName(buildName),
      frameBuild: () => focusCameraOnBuild({notify:false}),
      getBuildBounds: () => placements.size ? buildPlacementsWorldBox() : null,
      setMapMode(value) {
        document.body.classList.toggle("world-map-view", value);
        transformControls.enabled = !value;
        markRenderActive(1200);
      },
      busy: () => Boolean(restoringSnapshot || bulkMutationActive || dragSession || selectionGesture || pendingTransformUndo || smartDuplicateNudgeActive || isCollectionDialogOpen()),
      setProjectBusy(value) { restoringSnapshot = value; document.querySelector(".builder-shell").inert = value; setLoading(value); },
      notice: showViewportNotice, dialog: openCollectionDialog, download: downloadJson,
      clearProject() { clearBuild(); for (const ref of [...referenceModels.values()]) disposeReference(ref); renderInspector(); renderPlacedList(); nextObjectId = 1; buildName = "New Build"; undoStack.length = 0; },
      restoreView(workspace) {
        orientationMode = workspace.orientation; syncOrientationUi();
        switchCameraProjection(workspace.camera.projection, { notify: false });
        orthographicViewSize = workspace.camera.size;
        const convert = p => new THREE.Vector3((p[0]-viewOffset.x)/100,(p[2]-viewOffset.z)/100,(p[1]-viewOffset.y)/100);
        camera.position.copy(convert(workspace.camera.position_cm));
        controls.target.copy(convert(workspace.camera.target_cm));
        const distance = camera.position.distanceTo(controls.target);
        camera.far = Math.max(50000, distance * 4); controls.maxDistance = Math.max(10000, distance * 1.5);
        camera.lookAt(controls.target);
        updateCameraProjection(); controls.update(); invalidateAllScreenBounds();
        if (cameraNavMode === "fly") syncFlyAnglesFromCamera();
        markRenderActive(1200);
      },
      frameWorld(box, focus) {
        const size = box.getSize(new THREE.Vector3());
        const extent = Math.max(size.x, size.z, 20);
        const frameBox = new THREE.Box3().setFromCenterAndSize(focus, new THREE.Vector3(extent, extent * 0.25, extent));
        focusCameraOnBox(frameBox, { notify: false });
        if (cameraNavMode === "fly") syncFlyAnglesFromCamera();
        markRenderActive(1200);
      },
      frameDestination(box,focus) {
        camera.position.copy(focus).add(new THREE.Vector3(65,75,90));controls.target.copy(focus);
        focusCameraOnBox(box,{notify:false});
        if (cameraNavMode === "fly") syncFlyAnglesFromCamera();
        markRenderActive(1200);
      },
      frameMap(box) {
        // Ensure World Map always uses perspective 3D orbit (e.g. when switching from Top-Down Floor Plan)
        if (cameraProjectionMode !== "perspective") {
          switchCameraProjection("perspective", { notify: false });
        }
        if (controls) controls.enableRotate = true;
        const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3());
        const span = Math.max(size.x, size.z, 250);
        // Gentle north-up 3D relief angle so heightmap mountains, valleys & craters read immediately!
        camera.position.copy(center).add(new THREE.Vector3(0, span * 0.76, span * 0.34));
        controls.target.copy(center);
        controls.minDistance = 40;
        controls.maxDistance = Math.max(25000, span * 4);
        camera.far = Math.max(80000, span * 8);
        camera.lookAt(center);
        camera.updateProjectionMatrix();
        controls.update();
        if (cameraNavMode === "fly") syncFlyAnglesFromCamera();
        invalidateAllScreenBounds();
        markRenderActive(1500);
      },
    }, { defaultMode: INITIAL_WORLD_REQUESTED ? "world" : "free", worldAvailable: WORLD_AVAILABLE });
    resize();
    if (new URLSearchParams(location.search).has("debug")) {
      window.worldBuilderDebug = {
        workspace: worldWorkspace, catalog: index, camera: () => camera, controls, renderer, scene,
        snapshot: captureBuildSnapshot, export: () => serializeBuildingJson({placements, buildSchema, buildName, anchorPieceId, allocatePieceId: createPieceIdAllocator()}, 0),
        add: (id, state) => createPlacement(targetLookup.byId.get(id), state),
        select: ids => setSelection(ids), undo: undoLastAction, redo: redoLastAction, clear: () => clearBuild({recordUndo:true}),
        anchor: setSelectedAnchor, duplicate: duplicateSelected, hide: toggleSelectedHidden,
        placeBuild: beginPlaceBuildInWorld,
      setGroundPlaneZ(zCm) {
        if (!Number.isFinite(Number(zCm))) return;
        const val = Math.round(Number(zCm));
        if (els.planeZ) els.planeZ.value = String(val);
        dragPlane.constant = -(val - viewOffset.z) / 100;
        if (groundGrid) groundGrid.position.y = (val - viewOffset.z) / 100 + GROUND_GRID_Y;
        if (groundPaperMesh) groundPaperMesh.position.y = (val - viewOffset.z) / 100 + GROUND_GRID_Y - 0.004;
        markRenderActive(600);
      },
      placeBuildAtWorld(ueCoords, opts = {}) {
        if (!placements.size) {
          showViewportNotice("No active build to place yet — pick a piece or open a preset first.");
          return;
        }
        const rows = [...placements.values()];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
        for (const r of rows) {
          const sx = Number(r.state?.x ?? 0);
          const sy = Number(r.state?.y ?? 0);
          const sz = Number(r.state?.z ?? 0);
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
          if (sz < minZ) minZ = sz;
        }
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const targetX = Number(ueCoords[0]);
        const targetY = Number(ueCoords[1]);
        const dz = Number(ueCoords[2]) - minZ;
        if (!Number.isFinite(targetX) || !Number.isFinite(targetY) || !Number.isFinite(dz)) return;
        const yawDelta = Number(opts?.yawDeltaDeg || 0);
        const rad = THREE.MathUtils.degToRad(yawDelta);
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        pushUndoSnapshot();
        for (const r of rows) {
          const rx = Number(r.state?.x ?? 0) - cx;
          const ry = Number(r.state?.y ?? 0) - cy;
          const nx = targetX + (yawDelta ? (rx * cos - ry * sin) : rx);
          const ny = targetY + (yawDelta ? (rx * sin + ry * cos) : ry);
          const nyaw = (((Number(r.state?.yaw ?? 0) + yawDelta) % 360) + 360) % 360;
          r.state = {
            ...r.state,
            x: nx,
            y: ny,
            z: Number(r.state?.z ?? 0) + dz,
            yaw: yawDelta ? nyaw : Number(r.state?.yaw ?? 0),
          };
          applyPlacementTransform(r);
        }
        instanceStore?.flush(camera);
        invalidateAllScreenBounds();
        renderInspector();
        renderPlacedList();
        saveAutosave();
        showViewportNotice(`Placed ${rows.length} pieces on terrain at X ${Math.round(targetX)} Y ${Math.round(targetY)} Z ${Math.round(ueCoords[2])}${yawDelta ? ` (Yaw ${Math.round(yawDelta)}°)` : ""}`);
        markRenderActive(1600);
      },
      markRenderActive,
        collection: createUiCollection, snap: snapSelected, focus: focusCameraOnBuild,
        surface: ray => worldWorkspace.surface(ray), busy: () => Boolean(dragSession || restoringSnapshot || bulkMutationActive),
        pick: hitPlacementId,
        gizmo: () => transformControls,
        marquee: selectByMarquee,
        preview: () => dragSession ? { state: { ...dragSession.state }, canDrop: dragSession.canDrop, snapped: dragSession.snapped, step: dragSession.rotateStepIndex,
          buildCount: dragSession.buildImport?.count, pivot: dragSession.buildImport?.pivot } : null,
        state: () => ({ placements: placements.size, world: worldWorkspace.layer.getStatus(), undo: undoStack.length,
          visualRoots: rootGroup.children.length, selected: [...selectedPlacedIds], instances: instanceStore.batches.size, gizmo: activeGizmoMode }),
        performance: () => instanceStore.stats(camera),
        pendingSpatialCount: () => pendingSpatialUpdates.size,
        querySpatialCenter(id) {
          const placement=placements.get(id);
          return placement ? queryPointRadius(uePointFromThreePoint(getWorldBounds(placement).getCenter(new THREE.Vector3())),1).map(p=>p.id) : [];
        },
      };
    }
    await worldWorkspace.start();
  }

  async function reloadModCatalog({ notify = false } = {}) {
    if (!index) return { kits: [], targets: [], snaps: {} };
    let payload = { kits: [], targets: [], snaps: {} };
    try {
      const res = await fetch("/api/mods/catalog", { cache: "no-store" });
      if (res.ok) payload = await res.json();
    } catch {
      return payload;
    }
    modCatalogRevision += 1;
    desktopModKits = Array.isArray(payload.kits) ? payload.kits : [];
    const modTargets = Array.isArray(payload.targets) ? payload.targets : [];
    const modSnaps = payload.snaps && typeof payload.snaps === "object" ? payload.snaps : {};

    // Clear cached modded visual templates so modified pieces reload fresh geometry/textures
    for (const key of Array.from(gltfCache.keys())) {
      if (String(key).startsWith("/mods/") || String(key).startsWith("/mods-zip/")) gltfCache.delete(key);
    }
    for (const key of Array.from(targetVisualTemplateCache.keys())) {
      if (String(key).startsWith("mod:")) targetVisualTemplateCache.delete(key);
    }
    for (const key of Array.from(targetVisualResolvedCache.keys())) {
      if (String(key).startsWith("mod:")) targetVisualResolvedCache.delete(key);
    }
    for (const key of Array.from(targetInstanceTemplateCache.keys())) {
      if (String(key).startsWith("mod:")) targetInstanceTemplateCache.delete(key);
    }
    for (const mat of modSharedMaterialCache.values()) {
      mat?.dispose?.();
    }
    modSharedMaterialCache.clear();

    index.targets = [...baseCatalogTargets, ...modTargets];
    index.snaps = { ...baseCatalogSnaps, ...modSnaps };
    index.category_tree = baseCategoryTree;
    invalidateAssetFilterCache();
    buildLookups();
    renderCategoryButtons();
    renderAssets();
    if (notify) {
      showViewportNotice(`Mod catalog refreshed (${modTargets.length} custom pieces)`);
    }
    return payload;
  }

  function resolveTargetReference(ref) {
    if (!ref) return null;
    if (typeof ref === "object" && ref.target_id) return targetLookup?.byId?.get(ref.target_id) || ref;
    const text = String(ref).trim();
    if (!text) return null;
    const exact =
      targetLookup?.byId?.get(text) ||
      targetLookup?.byPieceClass?.get(text) ||
      targetLookup?.byPieceClass?.get(shortenClass(text)) ||
      targetLookup?.byPieceDataName?.get(text) ||
      targetLookup?.byPieceDataName?.get(pieceDataStem(text)) ||
      targetLookup?.byItemName?.get(text) ||
      targetLookup?.byBpClass?.get(text);
    if (exact) return exact;
    if (targetLookup?.byPieceDataAlias) {
      for (const ak of pieceDataAliasKeys(text)) {
        const aliasHit = targetLookup.byPieceDataAlias.get(ak);
        if (aliasHit) return aliasHit;
      }
    }
    const lower = text.toLowerCase();
    const byStem = index.targets.find((t) => String(t.asset_stem || "").toLowerCase() === lower);
    if (byStem) return byStem;
    const byName = index.targets.find((t) => String(t.display_name || "").toLowerCase() === lower);
    if (byName) return byName;
    const partial = index.targets
      .map((t) => ({ t, score: targetSearchScore(t, lower) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.t.display_name.localeCompare(b.t.display_name));
    return partial[0]?.t || null;
  }

  function ensureCollectionByName(name) {
    const cleaned = String(name || "").trim().slice(0, 200);
    if (!cleaned) return "";
    const existing = uiCollections.find((c) => c.name.toLowerCase() === cleaned.toLowerCase());
    if (existing) return existing.id;
    const id = `collection_${nextUiCollectionId++}`;
    uiCollections.push({
      id,
      name: cleaned,
      order: uiCollections.length,
      collapsed: false,
    });
    return id;
  }

  function installDesktopBridge() {
    window.__RSDW_DESKTOP_BRIDGE__ = {
      reloadModCatalog,
      getCatalog: () => index,
      getVanillaSnaps: () => baseCatalogSnaps,
      getVanillaTargets: () => baseCatalogTargets,
      getModKits: () => desktopModKits,
      resolveTarget: resolveTargetReference,
      setModOnlyFilter: (enabled) => {
        modOnlyFilter = Boolean(enabled);
        const cb = document.getElementById("mod-only-checkbox");
        if (cb) cb.checked = modOnlyFilter;
        activeCategoryPath = "";
        resetVisibleAssetResults();
        renderCategoryButtons();
        renderAssets();
      },
      getRenderStats: () => {
        instanceStore?.flush(camera);
        return {
          render: renderer?.info?.render ? { ...renderer.info.render } : null,
          memory: renderer?.info?.memory ? { ...renderer.info.memory } : null,
          instances: instanceStore ? instanceStore.stats(camera) : null,
          sharedModMaterials: modSharedMaterialCache.size,
        };
      },
      getModOnlyFilter: () => modOnlyFilter,
      getWorkspaceMode: () => worldWorkspace?.mode?.() || "free",
      setWorkspaceMode: async (nextMode = "free") => {
        if (!worldWorkspace?.setMode) return false;
        return worldWorkspace.setMode(nextMode);
      },
      selectModCategory: (kitName = "") => {
        const ref = String(kitName || "").trim();
        let resolvedName = ref;
        if (ref) {
          const refLower = ref.toLowerCase();
          const matchedKit = (desktopModKits || []).find(
            (k) =>
              String(k?.kit_name || "").toLowerCase() === refLower ||
              String(k?.kit_id || "").toLowerCase() === refLower
          );
          if (matchedKit?.kit_name) resolvedName = matchedKit.kit_name;
        }
        const targetPath = resolvedName ? `Modded/${resolvedName}` : "Modded";
        const pathLower = targetPath.toLowerCase();
        const matchingTargets = (index?.targets || []).filter((t) => {
          const cp = String(t?.catalog_path || "").toLowerCase();
          return cp === pathLower || cp.startsWith(`${pathLower}/`);
        });
        if (matchingTargets.length && !matchingTargets.some((t) => t.asset_kind === "building_piece")) {
          activeKind = matchingTargets[0].asset_kind || "building_piece";
        } else {
          activeKind = "building_piece";
        }
        for (const btn of els.kindButtons) {
          btn.classList.toggle("is-active", btn.dataset.kind === activeKind);
        }
        if (els.assetSearch && els.assetSearch.value) {
          els.assetSearch.value = "";
        }
        activeCategoryPath = targetPath;
        resetVisibleAssetResults();
        renderCategoryButtons();
        renderAssets();
      },
      showNotice: (msg) => showViewportNotice(msg),
      searchAssets: ({ query = "", kind = "building_piece", modded_only = false, kit = "", category = "", limit = 30 } = {}) => {
        const q = String(query || "").trim().toLowerCase();
        const kitQ = String(kit || "").trim().toLowerCase();
        const catQ = String(category || "").trim().toLowerCase();
        const maxResults = Math.max(1, Math.min(200, Number(limit) || 30));
        const filtered = (index?.targets || []).filter((t) => {
          if (kind && kind !== "all" && t.asset_kind !== kind) return false;
          if (modded_only && !t.is_modded) return false;
          if (kitQ && !`${t.mod_kit_id || ""} ${t.mod_kit_name || ""}`.toLowerCase().includes(kitQ)) return false;
          if (catQ && !String(t.catalog_path || "").toLowerCase().includes(catQ)) return false;
          return true;
        });
        const scored = filtered
          .map((t) => ({ t, score: targetSearchScore(t, q) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || a.t.display_name.localeCompare(b.t.display_name));
        return {
          totalMatched: scored.length,
          items: scored.slice(0, maxResults).map(({ t }) => ({
            target_id: t.target_id,
            display_name: t.display_name,
            asset_kind: t.asset_kind,
            asset_stem: t.asset_stem,
            catalog_path: t.catalog_path,
            is_modded: Boolean(t.is_modded),
            mod_kit_id: t.mod_kit_id || "",
            mod_kit_name: t.mod_kit_name || "",
            class_name: t.export?.class_name || t.export?.actor_class || "",
            piece_data_name: t.export?.piece_data_name || t.export?.item_asset_path || t.export?.class_path || "",
            has_snaps: Boolean(t.snap_class && index?.snaps?.[t.snap_class]?.plugs?.length),
            snap_count: (t.snap_class && index?.snaps?.[t.snap_class]?.plugs?.length) || 0,
          })),
        };
      },
      getPieceInfo: (targetRef) => {
        const t = resolveTargetReference(targetRef);
        if (!t) throw new Error(`Piece not found: ${targetRef}`);
        const snapProfile = t.snap_class ? index?.snaps?.[t.snap_class] || null : null;
        return {
          target_id: t.target_id,
          display_name: t.display_name,
          asset_kind: t.asset_kind,
          asset_stem: t.asset_stem,
          catalog_path: t.catalog_path,
          is_modded: Boolean(t.is_modded),
          mod_kit_id: t.mod_kit_id || "",
          mod_kit_name: t.mod_kit_name || "",
          export: t.export || {},
          snap_class: t.snap_class || "",
          snaps: snapProfile,
        };
      },
      getSceneStats: () => {
        const box = buildPlacementsWorldBox();
        const bounds = box.isEmpty()
          ? null
          : {
              min_cm: [
                roundValue(box.min.x / UNIT_SCALE + viewOffset.x),
                roundValue(-box.max.z / UNIT_SCALE + viewOffset.y),
                roundValue(box.min.y / UNIT_SCALE + viewOffset.z),
              ],
              max_cm: [
                roundValue(box.max.x / UNIT_SCALE + viewOffset.x),
                roundValue(-box.min.z / UNIT_SCALE + viewOffset.y),
                roundValue(box.max.y / UNIT_SCALE + viewOffset.z),
              ],
            };
        return {
          catalogVersion: index?.version || "",
          totalCatalogTargets: index?.targets?.length || 0,
          modKits: desktopModKits.length,
          moddedPieces: (index?.targets || []).filter((t) => t.is_modded).length,
          placedCount: placements.size,
          collectionCount: uiCollections.length,
          anchorPieceId,
          buildName,
          bounds,
        };
      },
      listPlaced: ({ collection = "", limit = 200 } = {}) => {
        const colQ = String(collection || "").trim().toLowerCase();
        const colNames = new Map(uiCollections.map((c) => [c.id, c.name]));
        const max = Math.max(1, Math.min(2000, Number(limit) || 200));
        const rows = [];
        for (const p of placements.values()) {
          const colName = colNames.get(p.uiCollectionId) || "";
          if (colQ && !colName.toLowerCase().includes(colQ)) continue;
          rows.push({
            id: p.id,
            target_id: p.target.target_id,
            display_name: p.target.display_name,
            asset_kind: p.target.asset_kind,
            is_modded: Boolean(p.target.is_modded),
            piece_id: p.metadata?.piece_id || 0,
            collection: colName,
            hidden: Boolean(p.hidden),
            ...p.state,
          });
          if (rows.length >= max) break;
        }
        return {
          stats: window.__RSDW_DESKTOP_BRIDGE__.getSceneStats(),
          collections: uiCollections.map((c) => ({ id: c.id, name: c.name })),
          placements: rows,
        };
      },
      placePieces: async (specs = [], { collection = "", focus_after = true, recordUndo = true } = {}) => {
        if (!Array.isArray(specs) || !specs.length) {
          return { placed: [], count: 0 };
        }
        const resolved = [];
        const uniqueTargets = new Map();
        for (const spec of specs) {
          const ref = spec?.target ?? spec?.target_id ?? spec?.piece ?? spec?.name;
          const target = resolveTargetReference(ref);
          if (!target) throw new Error(`Unknown piece target: ${ref}`);
          uniqueTargets.set(target.target_id, target);
          resolved.push({
            target,
            transform: normalizeTransform({
              x: Number(spec.x ?? 0),
              y: Number(spec.y ?? 0),
              z: Number(spec.z ?? 0),
              pitch: Number(spec.pitch ?? 0),
              yaw: Number(spec.yaw ?? 0),
              roll: Number(spec.roll ?? 0),
              scale_x: Number(spec.scale_x ?? 1),
              scale_y: Number(spec.scale_y ?? 1),
              scale_z: Number(spec.scale_z ?? 1),
            }),
            collectionName: spec.collection || collection || "",
            metadata: spec.metadata && typeof spec.metadata === "object" ? spec.metadata : {},
          });
        }

        if (recordUndo) pushUndoSnapshot();
        await preloadGltfsForTargets(Array.from(uniqueTargets.values()), { statusPrefix: "Loading pieces" });

        const placedOut = [];
        bulkMutationActive = resolved.length > 1;
        try {
          for (const item of resolved) {
            const colId = item.collectionName ? ensureCollectionByName(item.collectionName) : "";
            const p = await createPlacement(item.target, item.transform, item.metadata, {
              select: false,
              render: false,
              updateGrid: false,
              uiCollectionId: colId,
            });
            placedOut.push({
              id: p.id,
              target_id: p.target.target_id,
              display_name: p.target.display_name,
              piece_id: p.metadata?.piece_id || 0,
              ...p.state,
            });
          }
        } finally {
          bulkMutationActive = false;
        }
        scheduleGroundGridUpdate();
        renderAssets();
        renderPlacedList();
        renderInspector();
        updateCounters();
        if (focus_after && placedOut.length) {
          focusCameraOnBuild({ notify: false });
        }
        instanceStore?.flush(camera);
        if (renderer && scene && camera) renderer.render(scene, camera);
        worldWorkspace?.markChanged();
        return { placed: placedOut, count: placedOut.length };
      },
      removePieces: (ids = []) => {
        const list = (Array.isArray(ids) ? ids : [ids]).map((id) => placements.get(id)).filter(Boolean);
        if (!list.length) return { removed: 0 };
        pushUndoSnapshot();
        for (const placement of list) {
          if (Number(placement.metadata.piece_id) === anchorPieceId) anchorPieceId = 0;
          disposeVisual(placement);
          placements.delete(placement.id);
          selectedPlacedIds.delete(placement.id);
        }
        renderPlacedList();
        renderInspector();
        scheduleGroundGridUpdate();
        updateCounters();
        worldWorkspace?.markChanged();
        return { removed: list.length };
      },
      clearBuild: () => {
        const prev = placements.size;
        clearBuild({ resetOffset: true, recordUndo: true, render: true });
        worldWorkspace?.markChanged();
        return { cleared: prev };
      },
      undo: () => {
        undoLastAction();
        return { ok: true, placedCount: placements.size };
      },
      selectIds: (ids = []) => {
        const valid = (Array.isArray(ids) ? ids : [ids]).filter((id) => placements.has(id));
        setSelection(valid);
        return { selected: valid };
      },
      setSourceHighlight: (mode = "none") => {
        sourceHighlightMode = String(mode || "none");
        updateSourceHighlightOverlay();
        if (renderer && scene && camera) renderer.render(scene, camera);
        let matchCount = 0;
        for (const p of placements.values()) {
          if (matchesSourceHighlight(p, sourceHighlightMode)) matchCount += 1;
        }
        return { mode: sourceHighlightMode, matchCount };
      },
      getSourceHighlight: () => sourceHighlightMode,
      selectBySourceHighlight: () => {
        if (!sourceHighlightMode || sourceHighlightMode === "none") return { selected: [] };
        const ids = [];
        for (const p of placements.values()) {
          if (matchesSourceHighlight(p, sourceHighlightMode)) ids.push(p.id);
        }
        setSelection(ids);
        return { selected: ids, count: ids.length };
      },
      getSceneSources: () => {
        let vanillaCount = 0;
        let moddedCount = 0;
        const kitsMap = new Map();
        for (const p of placements.values()) {
          if (p.hidden) continue;
          if (p.target?.is_modded) {
            moddedCount += 1;
            const kid = String(p.target.mod_kit_id || "custom");
            const prev = kitsMap.get(kid) || {
              kitId: kid,
              kitName: p.target.mod_kit_name || kid,
              count: 0,
              nexusUrl: p.target.mod_nexus_url || "",
              nexusPictureUrl: p.target.mod_nexus_picture_url || "",
              nexusModId: p.target.mod_nexus_id || null,
            };
            prev.count += 1;
            kitsMap.set(kid, prev);
          } else {
            vanillaCount += 1;
          }
        }
        return {
          vanillaCount,
          moddedCount,
          kits: [...kitsMap.values()].sort((a, b) => a.kitName.localeCompare(b.kitName)),
        };
      },
      setAnchor: (placementId) => {
        const placement = placements.get(placementId);
        if (!placement || placement.target.asset_kind !== "building_piece") {
          throw new Error(`Valid building piece placement not found: ${placementId}`);
        }
        pushUndoSnapshot();
        if (!placement.metadata.piece_id) placement.metadata.piece_id = allocatePieceId();
        anchorPieceId = Number(placement.metadata.piece_id);
        updateCounters();
        worldWorkspace?.markChanged();
        return { anchor_piece_id: anchorPieceId, placement_id: placement.id };
      },
      createCollection: (name) => {
        const id = ensureCollectionByName(name);
        renderPlacedList();
        worldWorkspace?.markChanged();
        return { id, name };
      },
      focusCamera: (ids = []) => {
        const list = (Array.isArray(ids) ? ids : []).map((id) => placements.get(id)).filter(Boolean);
        if (list.length) {
          const box = buildPlacementsWorldBox(list);
          focusCameraOnBox(box, { selectedOnly: true, notify: false });
        } else {
          focusCameraOnBuild({ notify: false });
        }
        return { ok: true };
      },
      exportBuildJson: ({ build_name = "" } = {}) => {
        return serializeBuildingJson({
          placements,
          buildSchema,
          buildName: build_name || buildName || "Browser Base",
          anchorPieceId,
          allocatePieceId: createPieceIdAllocator(),
        });
      },
      getSelectedPlacements: () => {
        const items = [];
        const savePieceIds = [];
        const clusterIds = new Set();
        let saveFilePath = "";
        for (const id of selectedPlacedIds) {
          const p = placements.get(id);
          if (!p) continue;
          const spid = Number(p.metadata?.save_piece_id || 0);
          if (spid > 0) savePieceIds.push(spid);
          if (p.metadata?.save_cluster_id) clusterIds.add(p.metadata.save_cluster_id);
          if (!saveFilePath && p.metadata?.save_file_path) saveFilePath = p.metadata.save_file_path;
          items.push({
            id: p.id,
            target_id: p.target.target_id,
            display_name: p.target.display_name,
            save_piece_id: spid,
            save_cluster_id: p.metadata?.save_cluster_id || "",
            save_file_path: p.metadata?.save_file_path || "",
            ...p.state,
          });
        }
        return {
          count: items.length,
          ids: items.map((x) => x.id),
          savePieceIds,
          saveFilePath,
          clusterIds: [...clusterIds],
          items,
        };
      },
      exportSelectedBuildJson: ({ build_name = "", normalizeOrigin = true } = {}) => {
        if (!selectedPlacedIds.size) {
          throw new Error("Select or highlight at least one building piece first.");
        }
        const subMap = new Map();
        for (const id of selectedPlacedIds) {
          const p = placements.get(id);
          if (p) subMap.set(id, p);
        }
        const json = serializeBuildingJson({
          placements: subMap,
          buildSchema,
          buildName: build_name || `${buildName || "Template"} (Selection)`,
          anchorPieceId: 0,
          allocatePieceId: createPieceIdAllocator(),
        });
        if (normalizeOrigin && Array.isArray(json.pieces) && json.pieces.length) {
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
          for (const p of json.pieces) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
            if (p.z < minZ) minZ = p.z;
          }
          const cx = (minX + maxX) / 2;
          const cy = (minY + maxY) / 2;
          const cz = minZ;
          for (const p of json.pieces) {
            p.x = roundValue(p.x - cx);
            p.y = roundValue(p.y - cy);
            p.z = roundValue(p.z - cz);
          }
        }
        return json;
      },
      selectSaveCluster: (clusterId) => {
        const ids = [];
        for (const p of placements.values()) {
          if (p.metadata?.save_cluster_id === clusterId) ids.push(p.id);
        }
        setSelection(ids);
        if (ids.length) {
          const box = buildPlacementsWorldBox(ids.map((id) => placements.get(id)).filter(Boolean));
          focusCameraOnBox(box, { selectedOnly: true, notify: false });
        }
        return { selected: ids, count: ids.length };
      },
      setWorldSaveOverlay: (clusters = []) => {
        worldWorkspace?.setSaveOverlayClusters?.(clusters);
        markRenderActive(900);
      },
      getWorldFocusCm: () => {
        try {
          const nav = worldWorkspace?.getNavigation?.();
          if (Array.isArray(nav?.focus_cm) && nav.focus_cm.length >= 3) return nav.focus_cm;
        } catch {}
        return null;
      },
      exportGameJsonDialog: () => exportBuildingJson(),
      cloneTargetVisual: async (targetRef) => {
        const target = resolveTargetReference(targetRef);
        if (!target) return null;
        const tpl = await visualTemplateForTarget(target);
        const clone = cloneScene(tpl);
        clone.updateMatrixWorld(true);
        return { target, object: clone };
      },
      export3dAsset: async (options = {}) => {
        return exportSceneAs3dAsset({
          placements,
          selectedIds: selectedPlacedIds,
          collections: new Map(uiCollections.map((c) => [c.id, c])),
          buildName: options.buildName || buildName || "RSDW Base",
          getVisualTemplate: visualTemplateForTarget,
          applyObjectTransform: updateObjectFromState,
          ...options,
        });
      },
      exportRuneSchemaPieces: async ({ splitByCollection = false, collectionIds = null, selectedOnly = false, pieceName = "", iconDataUrl = "" } = {}) => {
        const colMap = new Map(uiCollections.map((c) => [c.id, c]));
        const colFilterSet = Array.isArray(collectionIds) && collectionIds.length ? new Set(collectionIds) : null;
        const filteredPlacements = new Map();
        for (const [id, p] of placements.entries()) {
          if (p.hidden) continue;
          if (selectedOnly && !selectedPlacedIds.has(id)) continue;
          if (colFilterSet) {
            const cid = p.uiCollectionId || p.collectionId || "__unassigned__";
            if (!colFilterSet.has(cid)) continue;
          }
          filteredPlacements.set(id, p);
        }
        if (!filteredPlacements.size) {
          throw new Error("No visible pieces match the selected project parts.");
        }

        const groups = [];
        if (splitByCollection && uiCollections.length > 0) {
          for (const col of uiCollections) {
            if (colFilterSet && !colFilterSet.has(col.id)) continue;
            const sub = new Map();
            for (const [id, p] of filteredPlacements.entries()) {
              if ((p.uiCollectionId || p.collectionId) === col.id) sub.set(id, p);
            }
            if (sub.size) groups.push({ name: col.name, placements: sub });
          }
          const unassigned = new Map();
          for (const [id, p] of filteredPlacements.entries()) {
            if (!(p.uiCollectionId || p.collectionId)) unassigned.set(id, p);
          }
          if (unassigned.size) groups.push({ name: pieceName || buildName || "Main Structure", placements: unassigned });
        }
        if (!groups.length) {
          groups.push({ name: pieceName || buildName || "Custom Building", placements: filteredPlacements });
        }

        const outPieces = [];
        for (const grp of groups) {
          const pkg = await exportSceneAs3dAsset({
            placements: grp.placements,
            selectedIds: null,
            collections: colMap,
            buildName: grp.name,
            getVisualTemplate: visualTemplateForTarget,
            applyObjectTransform: updateObjectFromState,
            format: "gltf_package",
            combineMode: "merged",
            centerOrigin: true,
            scaleMode: "cm", // Unreal Engine 5.6.1 native centimeter scale!
            includeBlenderScript: false,
          });
          const glbFile = (pkg.files || []).find((f) => f.relPath.endsWith(".glb"));
          const textures = (pkg.files || [])
            .filter((f) => f.relPath.startsWith("textures/") && f.base64)
            .map((f) => ({ fileName: f.relPath.slice("textures/".length), base64: f.base64 }));
          outPieces.push({
            slug: grp.name,
            displayName: grp.name,
            collection: grp.name,
            glbBase64: glbFile?.base64 || "",
            iconDataUrl: iconDataUrl || "",
            stats: pkg.stats,
            materialManifest: pkg.materialManifest,
            textures,
          });
        }
        return outPieces;
      },
      getProjectParts: () => {
        const counts = new Map();
        let unassignedCount = 0;
        let totalVisible = 0;
        for (const p of placements.values()) {
          if (p.hidden) continue;
          totalVisible += 1;
          const cid = p.uiCollectionId || p.collectionId || "";
          if (cid) counts.set(cid, (counts.get(cid) || 0) + 1);
          else unassignedCount += 1;
        }
        const parts = uiCollections
          .map((c) => ({ id: c.id, name: c.name, count: counts.get(c.id) || 0 }))
          .filter((c) => c.count > 0);
        if (unassignedCount > 0) {
          parts.push({ id: "__unassigned__", name: "Unassigned Pieces", count: unassignedCount });
        }
        return {
          buildName: buildName || "Untitled Project",
          totalVisible,
          selectedCount: selectedPlacedIds.size,
          parts,
        };
      },
      getActiveBuildMeta: () => {
        const kitsMap = new Map();
        let moddedCount = 0;
        for (const p of placements.values()) {
          if (p.target?.is_modded) {
            moddedCount += 1;
            const kid = String(p.target.mod_kit_id || "custom");
            const prev = kitsMap.get(kid) || {
              kit_id: kid,
              kit_name: p.target.mod_kit_name || kid,
              piece_count: 0,
              nexus_url: p.target.mod_nexus_url || "",
              nexus_mod_id: p.target.mod_nexus_id || null,
              nexus_picture_url: p.target.mod_nexus_picture_url || "",
            };
            prev.piece_count += 1;
            kitsMap.set(kid, prev);
          }
        }
        return {
          buildName: buildName || "Untitled Project",
          placedCount: placements.size,
          mode: worldWorkspace?.mode?.() === "world" ? "world" : "free",
          isModded: moddedCount > 0,
          moddedCount,
          requiredMods: [...kitsMap.values()].sort((a, b) => a.kit_name.localeCompare(b.kit_name)),
        };
      },
      setBuildName: (nextName) => {
        buildName = String(nextName || "").trim() || "Untitled Project";
        updateCounters();
        worldWorkspace?.markChanged?.();
        return buildName;
      },
      startNewProject: async ({ name = "New Project", mode = "free" } = {}) => {
        clearBuild({ resetOffset: true, recordUndo: false, render: true });
        buildName = String(name || "New Project").trim() || "New Project";
        if (worldWorkspace) {
          if (mode === "world" && worldWorkspace.mode?.() !== "world") {
            await worldWorkspace.setMode?.("world");
          } else if (mode === "free" && worldWorkspace.mode?.() === "world") {
            await worldWorkspace.setMode?.("free");
          }
          worldWorkspace.markChanged?.();
        }
        updateCounters();
        return { ok: true, name: buildName, mode };
      },
      captureProjectDocument: async () => {
        if (!worldWorkspace) throw new Error("Workspace not initialized");
        const { validateProject } = await import("./basebuilder-project.js");
        return validateProject(worldWorkspace.capture(), index);
      },
      openProjectDocument: async (doc, { confirm = false } = {}) => {
        if (!worldWorkspace) throw new Error("Workspace not initialized");
        return worldWorkspace.openDocument(doc, { confirm });
      },
      showImportProgress: (opts) => updateImportProgressHud(opts),
      importBuildJsonData: async (data, { filename = "imported_build.json", append = false, autoCacheMods = true } = {}) => {
        const importTitle = append ? "Appending Build" : `Importing ${data?.name || filename.replace(/\.json$/i, "")}`;
        try {
          // Wait if startup workspace recovery is still in flight so restoringSnapshot never collides
          const waitStart = performance.now();
          while ((restoringSnapshot || !autosaveReady) && performance.now() - waitStart < 15000) {
            await new Promise((r) => setTimeout(r, 120));
          }
          validateBuildImport(data);
          const { entries, skipped, missingNames, autoCachedKits, neededMods } = await resolveImportEntriesWithAutoModCache(data, {
            allowAutoCache: autoCacheMods !== false,
            title: importTitle,
          });
          if (!entries.length) {
            throw new Error(`No matching targets (${skipped} unavailable: ${missingNames.join(", ")})`);
          }
          const before = captureBuildSnapshot();
          const anchor = importedAnchorPiece(data);
          const anchorEntry = anchor ? entries[(data.pieces || []).indexOf(anchor)] : null;
          const snapshot = buildImportSnapshot(before, entries, {
            append,
            name: data.name || filename.replace(/\.json$/i, ""),
            anchorEntry,
          });
          const { validateProject } = await import("./basebuilder-project.js");
          if (worldWorkspace) {
            validateProject({ ...worldWorkspace.capture(), build: snapshot }, index);
          }
          await commitWorldBuildImport(before, snapshot, {
            count: entries.length,
            append,
            title: importTitle,
            modsNeeded: neededMods,
            autoCachedKits,
          });
          return { imported: entries.length, skipped, missingNames, autoCachedKits, placedCount: placements.size, anchorPieceId };
        } catch (err) {
          updateImportProgressHud({
            active: true,
            title: importTitle,
            phase: "Failed",
            percent: 100,
            tone: "error",
            message: err?.message || String(err),
            autoHideMs: 6500,
          });
          throw err;
        }
      },
      syncBuildJsonData: async (data, { filename = "live_sync.json", posToleranceCm = 12, yawToleranceDeg = 3, autoCacheMods = true } = {}) => {
        const syncTitle = "Syncing Live Build";
        const waitStart = performance.now();
        while ((restoringSnapshot || !autosaveReady) && performance.now() - waitStart < 15000) {
          await new Promise((r) => setTimeout(r, 120));
        }
        validateBuildImport(data);
        const { entries, skipped, missingNames, autoCachedKits, neededMods } = await resolveImportEntriesWithAutoModCache(data, {
          allowAutoCache: autoCacheMods !== false,
          title: syncTitle,
        });
        if (!entries.length) {
          updateImportProgressHud({ active: false });
          throw new Error(`No matching targets (${skipped} unavailable: ${missingNames.join(", ")})`);
        }

        // If editor is empty, perform a regular initial import with framing
        if (!placements.size) {
          const before = captureBuildSnapshot();
          const anchor = importedAnchorPiece(data);
          const anchorEntry = anchor ? entries[(data.pieces || []).indexOf(anchor)] : null;
          const snapshot = buildImportSnapshot(before, entries, {
            append: false,
            name: data.name || filename.replace(/\.json$/i, ""),
            anchorEntry,
          });
          const { validateProject } = await import("./basebuilder-project.js");
          if (worldWorkspace) validateProject({ ...worldWorkspace.capture(), build: snapshot }, index);
          await commitWorldBuildImport(before, snapshot, {
            count: entries.length,
            append: false,
            frame: true,
            title: syncTitle,
            modsNeeded: neededMods,
            autoCachedKits,
          });
          return {
            added: entries.length,
            removed: 0,
            updated: 0,
            unchanged: 0,
            skipped,
            missingNames,
            autoCachedKits,
            placedCount: placements.size,
          };
        }

        const before = captureBuildSnapshot();
        const existingRows = before.placements || [];
        const matchedExisting = new Set();
        const nextPlacements = [];
        const newIds = [];
        let unchanged = 0;
        let updated = 0;
        let added = 0;

        const angleDiffDeg = (a, b) => {
          const d = Math.abs((((Number(a) || 0) - (Number(b) || 0) + 540) % 360) - 180);
          return d;
        };

        // Pass 1: Exact position & yaw matches (unchanged)
        const unmatchedIncoming = [];
        for (const entry of entries) {
          let bestIdx = -1;
          let bestDist = Infinity;
          for (let i = 0; i < existingRows.length; i++) {
            if (matchedExisting.has(i)) continue;
            const ex = existingRows[i];
            if (ex.target_id !== entry.target.target_id) continue;
            const dx = (ex.state?.x || 0) - (entry.transform.x || 0);
            const dy = (ex.state?.y || 0) - (entry.transform.y || 0);
            const dz = (ex.state?.z || 0) - (entry.transform.z || 0);
            const dist = Math.hypot(dx, dy, dz);
            if (dist <= posToleranceCm && angleDiffDeg(ex.state?.yaw, entry.transform.yaw) <= yawToleranceDeg && dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0) {
            matchedExisting.add(bestIdx);
            nextPlacements.push(existingRows[bestIdx]);
            unchanged += 1;
          } else {
            unmatchedIncoming.push(entry);
          }
        }

        // Pass 2: Same piece type moved/rotated slightly in-place (<= 45 cm)
        const trulyAdded = [];
        for (const entry of unmatchedIncoming) {
          let bestIdx = -1;
          let bestDist = Infinity;
          for (let i = 0; i < existingRows.length; i++) {
            if (matchedExisting.has(i)) continue;
            const ex = existingRows[i];
            if (ex.target_id !== entry.target.target_id) continue;
            const dx = (ex.state?.x || 0) - (entry.transform.x || 0);
            const dy = (ex.state?.y || 0) - (entry.transform.y || 0);
            const dz = (ex.state?.z || 0) - (entry.transform.z || 0);
            const dist = Math.hypot(dx, dy, dz);
            if (dist <= 45 && dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0) {
            matchedExisting.add(bestIdx);
            const prev = existingRows[bestIdx];
            nextPlacements.push({
              ...prev,
              state: normalizeTransform(entry.transform),
            });
            newIds.push(prev.id);
            updated += 1;
          } else {
            trulyAdded.push(entry);
          }
        }

        // Pass 3: Truly new pieces added in-game
        let nextObj = Number(before.next_object_id || nextObjectId || 1);
        let nextPid = Number(before.next_piece_id || nextPieceId || 1);
        for (const entry of trulyAdded) {
          const id = `obj_${nextObj++}`;
          const md = { ...(entry.metadata || {}) };
          if (entry.target.asset_kind === "building_piece") {
            md.piece_id = nextPid++;
          }
          nextPlacements.push({
            id,
            target_id: entry.target.target_id,
            state: normalizeTransform(entry.transform),
            metadata: md,
            hidden: false,
            ui_collection_id: "",
          });
          newIds.push(id);
          added += 1;
        }

        const removed = existingRows.length - matchedExisting.size;
        if (added === 0 && removed === 0 && updated === 0) {
          updateImportProgressHud({
            active: true,
            title: syncTitle,
            phase: "Up to Date",
            stage: 4,
            modsNeeded: neededMods,
            percent: 100,
            tone: "ok",
            message: `Live Sync: Up to date (${unchanged} pieces)`,
            autoHideMs: 2600,
          });
          return { added: 0, removed: 0, updated: 0, unchanged, skipped, missingNames, autoCachedKits, placedCount: placements.size };
        }

        const snapshot = {
          ...before,
          placements: nextPlacements,
          selected_ids: newIds,
          next_object_id: nextObj,
          next_piece_id: nextPid,
        };
        const { validateProject } = await import("./basebuilder-project.js");
        if (worldWorkspace) validateProject({ ...worldWorkspace.capture(), build: snapshot }, index);
        await commitWorldBuildImport(before, snapshot, {
          count: nextPlacements.length,
          append: false,
          frame: false,
          title: syncTitle,
          modsNeeded: neededMods,
          autoCachedKits,
        });
        const cachedTag = autoCachedKits.length ? ` • auto-cached ${autoCachedKits.map((k) => k.kitName || k.kitId).join(", ")}` : "";
        const summary = `Live Sync: +${added} added, -${removed} removed${updated ? `, ~${updated} moved` : ""} (=${unchanged} kept${cachedTag})`;
        showViewportNotice(summary);
        return { added, removed, updated, unchanged, skipped, missingNames, autoCachedKits, placedCount: placements.size };
      },
      captureViewportScreenshot: ({ width = 1024, height = 640 } = {}) => {
        if (!renderer || !scene || !camera) return { dataUrl: "", width: 0, height: 0 };
        instanceStore?.flush(camera);
        renderer.clear();
        if (worldWorkspace) worldWorkspace.render(scene);
        else renderer.render(scene, camera);
        const src = renderer.domElement;
        const w = Math.max(256, Math.min(1920, Number(width) || 1024));
        const h = Math.max(256, Math.min(1200, Number(height) || 640));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#14161a";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(src, 0, 0, src.width, src.height, 0, 0, w, h);
        return { dataUrl: canvas.toDataURL("image/png"), width: w, height: h };
      },
      captureViewportThumbnail: () => {
        if (!renderer || !scene || !camera) return "";
        try {
          renderer.render(scene, camera);
          const src = renderer.domElement;
          const size = 256;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          const minSide = Math.min(src.width, src.height);
          const sx = Math.floor((src.width - minSide) / 2);
          const sy = Math.floor((src.height - minSide) / 2);
          ctx.drawImage(src, sx, sy, minSide, minSide, 0, 0, size, size);
          return canvas.toDataURL("image/png");
        } catch {
          return "";
        }
      },
      previewTargetInViewport: async (targetId) => {
        const target = targetLookup?.byId?.get(targetId);
        if (!target) return false;
        await createPlacement(target, { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 });
        focusCameraOnBuild({ notify: false });
        return true;
      },
      getCameraNavMode: () => ({ mode: cameraNavMode, speed: flyNav.speed }),
      setCameraNavMode: (mode, opts) => { markRenderActive(800); return setCameraNavMode(mode, opts); },
      toggleCameraNavMode: () => { markRenderActive(800); return toggleCameraNavMode(); },
      setDraftingLayout: (layout) => setDraftingLayout(layout),
      getDraftingLayout: () => activeDraftingLayout,
      setFloorHeightCm: (zCm) => {
        const input = document.getElementById("free-plane-z");
        if (input) {
          input.value = String(Math.round(Number(zCm) || 0));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        markRenderActive(800);
        return Math.round(Number(zCm) || 0);
      },
      getFloorHeightCm: () => Number(document.getElementById("free-plane-z")?.value || 0),
      setWorldPaperTheme: (enabled) => {
        worldWorkspace?.setWorldPaperTheme?.(Boolean(enabled));
        if (WORLD_MODE && scene) {
          scene.background = enabled ? new THREE.Color(0xe6dec9) : new THREE.Color(0x1b232a);
        }
        markRenderActive(900);
      },
      setViewportTheme: (theme, family = "") => { markRenderActive(800); return applyViewportTheme(theme, family); },
      applyRendererSettings: (perf) => applyRendererSettings(perf),
      clearModelCache: () => clearModelCache(),
      getRendererInfo: () => {
        try {
          const gl = renderer?.getContext?.();
          const dbg = gl?.getExtension?.("WEBGL_debug_renderer_info");
          const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter?.(gl.RENDERER) || "WebGL";
          return {
            gpu: String(gpu || "WebGL"),
            pixelRatio: renderer?.getPixelRatio?.() || 1,
            geometries: renderer?.info?.memory?.geometries || 0,
            textures: renderer?.info?.memory?.textures || 0,
            cachedModels: typeof modelCache !== "undefined" && modelCache instanceof Map ? modelCache.size : 0,
            perf: { ...rendererPerf },
          };
        } catch {
          return { gpu: "WebGL", pixelRatio: 1, geometries: 0, textures: 0, cachedModels: 0, perf: { ...rendererPerf } };
        }
      },
      markRenderActive: (ms = 600) => markRenderActive(ms),
      coop: {
        setSessionState: ({ active = false, readOnly = false, onLocalOp = null } = {}) => {
          coopSessionActive = Boolean(active);
          coopReadOnly = Boolean(readOnly);
          coopOnLocalOp = typeof onLocalOp === "function" ? onLocalOp : null;
          if (coopSessionActive) {
            coopRebuildSyncBaseline();
          } else {
            stopCoopFollow({ restoreCamera: false, reason: "ended" });
            if (coopDiffTimer) { window.clearTimeout(coopDiffTimer); coopDiffTimer = 0; }
            coopLastSyncedPlacements.clear();
            for (const av of coopPeerAvatars.values()) {
              disposeCoopPeerAvatar(av);
            }
            if (coopOverlayGroup && scene) {
              while (coopOverlayGroup.children.length) {
                coopOverlayGroup.remove(coopOverlayGroup.children[0]);
              }
            }
            coopPeerAvatars.clear();
            coopLockOutlines.clear();
            coopActivePings.length = 0;
            markRenderActive(400);
          }
        },
        exportSnapshot: () => {
          const recs = [];
          for (const placement of placements.values()) {
            recs.push(coopRecordFromPlacement(placement));
          }
          return {
            build_name: buildName || "Co-Op Build",
            anchor_piece_id: anchorPieceId || 0,
            ui_collections: uiCollections.map((c) => ({
              id: c.id,
              name: c.name,
              order: c.order,
              collapsed: Boolean(c.collapsed),
            })),
            placements: recs,
          };
        },
        applySnapshot: async (snapshot = {}) => {
          coopApplyingRemote = true;
          try {
            const snapPlacements = (snapshot.placements || []).map((r, i) => ({
              id: r.id || `obj_${i + 1}`,
              target_id: r.target_id,
              state: normalizeTransform(r.state || {}),
              metadata: { ...(r.metadata || {}), coop_uid: String(r.uid || r.metadata?.coop_uid || `p_${i + 1}`) },
              hidden: Boolean(r.hidden),
              ui_collection_id: r.ui_collection_id || "",
            }));
            const fullSnap = {
              placements: snapPlacements,
              ui_collections: snapshot.ui_collections || [],
              unassigned_collection_collapsed: false,
              closed_placed_group_ids: [],
              selected_ids: [],
              view_offset: { ...viewOffset },
              build_name: snapshot.build_name || "Co-Op Build",
              build_schema: "rsdwtools.buildings.v1",
              anchor_piece_id: Number(snapshot.anchor_piece_id || 0),
              next_object_id: Math.max(snapPlacements.length + 1, nextObjectId),
              next_piece_id: Math.max(snapPlacements.length + 1, nextPieceId),
              next_ui_collection_id: Math.max((snapshot.ui_collections || []).length + 1, nextUiCollectionId),
            };
            restoringSnapshot = true;
            try {
              await restoreBuildSnapshot(fullSnap);
            } finally {
              restoringSnapshot = false;
            }
            coopRebuildSyncBaseline();
            if (placements.size > 0) focusCameraOnBuild({ notify: false });
            markRenderActive(900);
            return { ok: true, count: placements.size };
          } finally {
            coopApplyingRemote = false;
          }
        },
        applyRemoteOp: async (op) => {
          if (!op || typeof op !== "object") return;
          coopApplyingRemote = true;
          try {
            const findByUid = (uid) => {
              for (const p of placements.values()) {
                if (String(p.metadata?.coop_uid || "") === uid) return p;
              }
              return null;
            };
            const applySingle = async (item) => {
              const kind = String(item?.kind || "");
              if (kind === "add" && item.record?.target_id) {
                const uid = String(item.record.uid || "");
                const existing = uid ? findByUid(uid) : null;
                if (existing) {
                  existing.state = normalizeTransform(item.record.state || existing.state);
                  existing.hidden = Boolean(item.record.hidden);
                  existing.uiCollectionId = normalizeUiCollectionId(item.record.ui_collection_id || "");
                  applyPlacementTransform(existing);
                  coopLastSyncedPlacements.set(uid, coopPlacementSig(coopRecordFromPlacement(existing)));
                  return;
                }
                const target = targetLookup?.byId?.get(item.record.target_id);
                if (!target) return;
                const created = await createPlacement(
                  target,
                  normalizeTransform(item.record.state || {}),
                  { ...(item.record.metadata || {}), coop_uid: uid },
                  {
                    select: false,
                    render: false,
                    updateGrid: false,
                    hidden: Boolean(item.record.hidden),
                    uiCollectionId: item.record.ui_collection_id || "",
                  }
                );
                if (created) {
                  coopLastSyncedPlacements.set(ensurePlacementCoopUid(created), coopPlacementSig(coopRecordFromPlacement(created)));
                }
              } else if (kind === "update") {
                const uid = String(item.uid || item.record?.uid || "");
                const existing = findByUid(uid);
                if (!existing) {
                  if (item.record?.target_id) await applySingle({ kind: "add", record: item.record });
                  return;
                }
                if (item.record?.state || item.state) {
                  existing.state = normalizeTransform({ ...existing.state, ...(item.state || item.record?.state || {}) });
                }
                if (item.record?.metadata) {
                  existing.metadata = { ...existing.metadata, ...item.record.metadata, coop_uid: uid };
                }
                if (item.record?.hidden !== undefined || item.hidden !== undefined) {
                  existing.hidden = Boolean(item.hidden ?? item.record?.hidden);
                  setVisualVisible(existing, !existing.hidden);
                }
                if (item.record?.ui_collection_id !== undefined || item.ui_collection_id !== undefined) {
                  existing.uiCollectionId = normalizeUiCollectionId(item.ui_collection_id ?? item.record?.ui_collection_id ?? "");
                }
                applyPlacementTransform(existing);
                coopLastSyncedPlacements.set(uid, coopPlacementSig(coopRecordFromPlacement(existing)));
              } else if (kind === "remove") {
                const uid = String(item.uid || "");
                const existing = findByUid(uid);
                coopLastSyncedPlacements.delete(uid);
                if (!existing) return;
                if (Number(existing.metadata?.piece_id) === anchorPieceId) anchorPieceId = 0;
                selectedPlacedIds.delete(existing.id);
                if (activePlacementId === existing.id) activePlacementId = "";
                disposeVisual(existing);
                placements.delete(existing.id);
              }
            };

            const kind = String(op.kind || "");
            if (kind === "add" || kind === "update" || kind === "remove") {
              await applySingle(op);
            } else if (kind === "batch" && Array.isArray(op.ops)) {
              for (const sub of op.ops) await applySingle(sub);
            } else if (kind === "collections" && Array.isArray(op.ui_collections)) {
              applyUiCollectionState(uiCollectionStateFromSnapshot({ ui_collections: op.ui_collections }));
              coopLastCollectionsSig = JSON.stringify(
                uiCollections.map((c) => ({ id: c.id, name: c.name, order: c.order, collapsed: Boolean(c.collapsed) }))
              );
            } else if (kind === "rename" && op.build_name) {
              buildName = String(op.build_name);
              coopLastBuildName = buildName;
            } else if (kind === "replace_snapshot" && op.snapshot) {
              await window.__RSDW_DESKTOP_BRIDGE__.coop.applySnapshot(op.snapshot);
              return;
            }

            syncSelectionAttachment();
            renderInspector();
            renderPlacedList();
            updateCounters();
            scheduleGroundGridUpdate();
            markRenderActive(700);
          } finally {
            coopApplyingRemote = false;
          }
        },
        getSelectedCoopUids: () => {
          const out = [];
          for (const id of selectedPlacedIds) {
            const p = placements.get(id);
            if (p) out.push(ensurePlacementCoopUid(p));
          }
          return out;
        },
        getCameraWorldState: () => {
          if (!camera) return null;
          const camUe = threeVectorToUe(camera.position, viewOffset);
          const fwd = new THREE.Vector3();
          camera.getWorldDirection(fwd);
          let lookThree = null;
          if (cameraNavMode !== "fly" && controls?.target) {
            const toTarget = _coopTmpVecA.subVectors(controls.target, camera.position);
            if (toTarget.lengthSq() > 0.04 && toTarget.dot(fwd) > 0) {
              lookThree = controls.target.clone();
            }
          }
          if (!lookThree) {
            lookThree = camera.position.clone().addScaledVector(fwd, 8.0);
          }
          const tgtUe = threeVectorToUe(lookThree, viewOffset);
          return {
            x: roundValue(camUe.x),
            y: roundValue(camUe.y),
            z: roundValue(camUe.z),
            tx: roundValue(tgtUe.x),
            ty: roundValue(tgtUe.y),
            tz: roundValue(tgtUe.z),
            navMode: cameraNavMode,
          };
        },
        setAvatarsVisible: (visible = true) => {
          coopAvatarsVisible = Boolean(visible);
          for (const [peerId, av] of coopPeerAvatars.entries()) {
            const hideForFirst = coopFollowState.peerId === peerId && coopFollowState.mode === "first";
            av.group.visible = coopAvatarsVisible && !hideForFirst;
          }
          markRenderActive(400);
          return coopAvatarsVisible;
        },
        getAvatarsVisible: () => coopAvatarsVisible,
        startViewingPeer: (peerId, mode = "third", { onChange = null } = {}) => {
          if (!peerId || !camera) return false;
          const av = coopPeerAvatars.get(peerId);
          if (!av || !av.initialized) return false;
          ensureCoopFollowDetachListeners();
          const nextMode = mode === "first" ? "first" : "third";
          if (!coopFollowState.peerId) {
            coopFollowState.preCamera = {
              pos: camera.position.clone(),
              target: controls?.target ? controls.target.clone() : camera.position.clone().add(new THREE.Vector3(0, 0, -5)),
              navMode: cameraNavMode,
              projection: cameraProjectionMode,
            };
          } else if (coopFollowState.peerId !== peerId) {
            const prevAv = coopPeerAvatars.get(coopFollowState.peerId);
            if (prevAv) prevAv.group.visible = coopAvatarsVisible;
          }
          coopFollowState.peerId = peerId;
          coopFollowState.mode = nextMode;
          if (typeof onChange === "function") coopFollowState.onChange = onChange;
          av.group.visible = coopAvatarsVisible && nextMode !== "first";
          // Immediate snap on initial entry so the switch feels crisp, then smooth damping tracks live moves
          if (cameraNavMode === "fly") setCameraNavMode("orbit", { notify: false });
          if (cameraProjectionMode !== "perspective") switchCameraProjection("perspective", { notify: false });
          const pos = av.group.position;
          _coopTmpVecA.subVectors(av.targetLook, av.targetPos);
          if (_coopTmpVecA.lengthSq() < 1e-4) _coopTmpVecA.set(0, 0, 1);
          else _coopTmpVecA.normalize();
          coopFollowState.applyingCamera = true;
          try {
            if (nextMode === "first") {
              camera.position.copy(pos);
              if (controls?.target) {
                controls.target.copy(pos).addScaledVector(_coopTmpVecA, 8.0);
                controls.update();
              } else {
                camera.lookAt(pos.clone().addScaledVector(_coopTmpVecA, 8.0));
              }
            } else {
              camera.position.copy(pos).addScaledVector(_coopTmpVecA, -4.4).addScaledVector(_coopUpVec, 1.65);
              if (controls?.target) {
                controls.target.copy(pos).addScaledVector(_coopTmpVecA, 4.5);
                controls.update();
              } else {
                camera.lookAt(pos.clone().addScaledVector(_coopTmpVecA, 4.5));
              }
            }
          } finally {
            coopFollowState.applyingCamera = false;
          }
          markRenderActive(1400);
          coopFollowState.onChange?.({ peerId, mode: nextMode, reason: "started" });
          return true;
        },
        setViewingMode: (mode = "third") => {
          if (!coopFollowState.peerId) return false;
          return window.__RSDW_DESKTOP_BRIDGE__.coop.startViewingPeer(coopFollowState.peerId, mode);
        },
        stopViewingPeer: ({ restoreCamera = false } = {}) => {
          return stopCoopFollow({ restoreCamera: Boolean(restoreCamera), reason: "stopped" });
        },
        getViewingState: () => ({
          peerId: coopFollowState.peerId,
          mode: coopFollowState.mode,
          canRestore: Boolean(coopFollowState.preCamera),
        }),
        flyToWorldPoint: (pt) => {
          if (!pt || !camera) return;
          stopCoopFollow({ restoreCamera: false, reason: "fly" });
          const m = ueTransformToThreeMatrix4({ x: Number(pt.x) || 0, y: Number(pt.y) || 0, z: Number(pt.z) || 0, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 }, viewOffset);
          const pos = new THREE.Vector3().setFromMatrixPosition(m);
          if (controls?.target) {
            const offset = camera.position.clone().sub(controls.target);
            if (offset.length() > 14 || offset.length() < 2) offset.set(6, 5, 6);
            controls.target.copy(pos);
            camera.position.copy(pos).add(offset);
            controls.update();
          } else {
            camera.position.set(pos.x + 5, pos.y + 4, pos.z + 5);
            camera.lookAt(pos);
          }
          markRenderActive(900);
        },
        updateRemotePeers: (peers = [], selfPeerId = "") => {
          if (!scene) return;
          if (!coopOverlayGroup) {
            coopOverlayGroup = new THREE.Group();
            coopOverlayGroup.name = "RSDWCoopOverlay";
            scene.add(coopOverlayGroup);
          }
          const activeIds = new Set();
          for (const p of peers || []) {
            if (!p || !p.peerId || p.peerId === selfPeerId || !p.camera) continue;
            activeIds.add(p.peerId);
            const colorHex = p.color || "#60a5fa";
            const nameStr = String(p.name || "Builder");
            const roleStr = String(p.role || "builder");
            let avatar = coopPeerAvatars.get(p.peerId);
            if (!avatar) {
              avatar = createCoopPeerAvatar(p);
              coopOverlayGroup.add(avatar.group);
              coopPeerAvatars.set(p.peerId, avatar);
            } else if (avatar.color !== colorHex || avatar.name !== nameStr || avatar.role !== roleStr) {
              avatar.color = colorHex;
              avatar.name = nameStr;
              avatar.role = roleStr;
              avatar.bodyMat.color.set(colorHex);
              avatar.bodyMat.emissive.set(colorHex);
              avatar.ringMat.color.set(colorHex);
              avatar.visorMat.emissive.set(colorHex);
              avatar.coneMat.color.set(colorHex);
              if (avatar.labelSprite?.material) {
                const oldMap = avatar.labelSprite.material.map;
                avatar.labelSprite.material.map = buildCoopNameplateTexture(nameStr, colorHex, roleStr);
                avatar.labelSprite.material.needsUpdate = true;
                oldMap?.dispose?.();
              }
            }

            const m = ueTransformToThreeMatrix4({ x: p.camera.x, y: p.camera.y, z: p.camera.z, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 }, viewOffset);
            const pos = new THREE.Vector3().setFromMatrixPosition(m);
            avatar.targetPos.copy(pos);

            let lookVec = null;
            if (Number.isFinite(p.camera.tx) && Number.isFinite(p.camera.ty) && Number.isFinite(p.camera.tz)) {
              const mt = ueTransformToThreeMatrix4({ x: p.camera.tx, y: p.camera.ty, z: p.camera.tz, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 }, viewOffset);
              lookVec = new THREE.Vector3().setFromMatrixPosition(mt);
            } else {
              lookVec = pos.clone().add(new THREE.Vector3(0, 0, 5));
            }
            avatar.targetLook.copy(lookVec);

            // Three.js Matrix4.lookAt(eye, target, up) points -Z toward target; invert to align +Z visor toward target
            _coopTmpMat.lookAt(lookVec, pos, _coopUpVec);
            avatar.targetQuat.setFromRotationMatrix(_coopTmpMat);

            if (!avatar.initialized) {
              avatar.group.position.copy(pos);
              avatar.bodyPivot.quaternion.copy(avatar.targetQuat);
              avatar.initialized = true;
            }
            const hideForFirst = coopFollowState.peerId === p.peerId && coopFollowState.mode === "first";
            avatar.group.visible = coopAvatarsVisible && !hideForFirst;
          }
          for (const [id, av] of Array.from(coopPeerAvatars.entries())) {
            if (!activeIds.has(id)) {
              if (coopFollowState.peerId === id) {
                stopCoopFollow({ restoreCamera: true, reason: "peer_left" });
              }
              coopOverlayGroup.remove(av.group);
              disposeCoopPeerAvatar(av);
              coopPeerAvatars.delete(id);
            }
          }
          markRenderActive(700);
        },
        updateLocks: (locks = {}, selfPeerId = "") => {
          if (!scene) return;
          if (!coopOverlayGroup) {
            coopOverlayGroup = new THREE.Group();
            coopOverlayGroup.name = "RSDWCoopOverlay";
            scene.add(coopOverlayGroup);
          }
          for (const line of coopLockOutlines.values()) coopOverlayGroup.remove(line);
          coopLockOutlines.clear();
          for (const [uid, lock] of Object.entries(locks || {})) {
            if (!lock || lock.peerId === selfPeerId) continue;
            let found = null;
            for (const p of placements.values()) {
              if (String(p.metadata?.coop_uid || "") === uid) { found = p; break; }
            }
            if (!found) continue;
            const box = buildPlacementsWorldBox([found]);
            if (!box || box.isEmpty()) continue;
            const size = new THREE.Vector3();
            const center = new THREE.Vector3();
            box.getSize(size);
            box.getCenter(center);
            const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(Math.max(0.2, size.x + 0.08), Math.max(0.2, size.y + 0.08), Math.max(0.2, size.z + 0.08)));
            const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: lock.color || "#fbbf24" }));
            line.position.copy(center);
            coopOverlayGroup.add(line);
            coopLockOutlines.set(uid, line);
          }
          markRenderActive(500);
        },
        showPing: (ping) => {
          if (!scene || !ping?.position) return;
          if (!coopOverlayGroup) {
            coopOverlayGroup = new THREE.Group();
            coopOverlayGroup.name = "RSDWCoopOverlay";
            scene.add(coopOverlayGroup);
          }
          const g = new THREE.Group();
          const colorHex = ping.color || "#34d399";
          const m = ueTransformToThreeMatrix4({ x: ping.position.x, y: ping.position.y, z: ping.position.z, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 }, viewOffset);
          const pos = new THREE.Vector3().setFromMatrixPosition(m);
          g.position.copy(pos);

          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.45, 0.68, 28),
            new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
          );
          ring.rotation.x = -Math.PI / 2;
          const beam = new THREE.Mesh(
            new THREE.CylinderGeometry(0.05, 0.14, 4.5, 10),
            new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.55 })
          );
          beam.position.y = 2.25;
          g.add(ring, beam);

          const c = document.createElement("canvas");
          c.width = 320;
          c.height = 64;
          const ctx = c.getContext("2d");
          ctx.fillStyle = "rgba(13, 17, 24, 0.9)";
          ctx.strokeStyle = colorHex;
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.roundRect(6, 8, 308, 48, 12);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#fff";
          ctx.font = "bold 20px Segoe UI, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(ping.label || `${ping.name || "Ping"}`).slice(0, 26), 160, 32);
          const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false }));
          sp.scale.set(3.2, 0.64, 1);
          sp.position.set(0, 4.9, 0);
          g.add(sp);

          coopOverlayGroup.add(g);
          markRenderActive(12000);
          window.setTimeout(() => {
            if (coopOverlayGroup) coopOverlayGroup.remove(g);
            markRenderActive(400);
          }, 12000);
        },
        mergeRemoteTargets: (remoteTargets = [], remoteSnaps = null) => {
          if (!Array.isArray(remoteTargets) || !remoteTargets.length || !index) return 0;
          let added = 0;
          for (const t of remoteTargets) {
            if (!t?.target_id || targetLookup?.byId?.has(t.target_id)) continue;
            index.targets.push(t);
            added += 1;
          }
          if (remoteSnaps && typeof remoteSnaps === "object") {
            index.snaps = { ...(index.snaps || {}), ...remoteSnaps };
          }
          if (added > 0) {
            buildLookups();
            renderCategoryButtons();
            renderAssets();
          }
          return added;
        },
      },
    };
  }

  async function init() {
    bindEvents();
    config = { ...config, ...(await loadJson(CONFIG_URL).catch(() => ({}))) };
    index = await loadJson(INDEX_URL);
    baseCatalogTargets = Array.isArray(index.targets) ? index.targets.slice() : [];
    baseCatalogSnaps = index.snaps && typeof index.snaps === "object" ? { ...index.snaps } : {};
    baseCategoryTree = index.category_tree || null;
    installDesktopBridge();
    if (isDesktopOfflineHost()) {
      await reloadModCatalog({ notify: false });
    }
    buildLookups();
    loadScaleOverride();
    loadFavorites();
    loadAssetViewMode();
    pruneFavorites();
    initThree();
    syncOrientationUi();
    renderCategoryButtons();
    renderAssets();
    renderControlsHud();
    installDebugHelpers();
    if (isDesktopOfflineHost()) {
      await import("./basebuilder-desktop.js")
        .then((mod) => mod.initDesktopUi?.(window.__RSDW_DESKTOP_BRIDGE__))
        .catch((err) => console.error("Desktop UI init failed:", err));
    }
    const benchmarkOptions = debugBenchmarkOptionsFromUrl();
    await initializeWorldWorkspace();
    if (benchmarkOptions) await debugGenerateSyntheticBuild(benchmarkOptions);
    renderInspector();
    updateCounters();
    autosaveReady = true;
    setLoading(false);
  }

  init().catch((error) => {
    console.error(error);
    els.assetStatus.textContent = "Unable to load browser builder data.";
    els.loading.textContent = error.message;
  });
})();
