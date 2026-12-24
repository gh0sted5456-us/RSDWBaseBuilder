/**
 * RSDW Base Builder — Prop Builder Studio
 * Dedicated 3D Prop Editor for importing meshes (GLB/GLTF/OBJ/FBX/STL/PLY or cached Builder pieces),
 * comparing scale against pre-cached Dragonwilds assets, editing PBR materials & painting directly
 * onto 3D surfaces with brushes, sculpting/warping geometry, exporting 3D models, editing live
 * .usmap BuildingPieceData fields & categories, and packaging/cooking RuneSchema building mods.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { STLExporter } from "three/addons/exporters/STLExporter.js";

function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function slugify(str, fallback = "CustomProp") {
  const s = String(str || "")
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 42);
  return s || fallback;
}

function uint8ToBase64(u8) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function ensureGeometryUvs(geom) {
  if (geom.attributes.uv && geom.attributes.uv.count > 0) return;
  geom.computeBoundingBox();
  const bb = geom.boundingBox || new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  const size = new THREE.Vector3();
  bb.getSize(size);
  const sx = Math.max(size.x, 1e-4);
  const sy = Math.max(size.y, 1e-4);
  const sz = Math.max(size.z, 1e-4);
  const pos = geom.attributes.position;
  if (!geom.attributes.normal) geom.computeVertexNormals();
  const norm = geom.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = (pos.getX(i) - bb.min.x) / sx;
    const y = (pos.getY(i) - bb.min.y) / sy;
    const z = (pos.getZ(i) - bb.min.z) / sz;
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));
    if (ny >= nx && ny >= nz) {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = z;
    } else if (nx >= ny && nx >= nz) {
      uvs[i * 2] = z;
      uvs[i * 2 + 1] = y;
    } else {
      uvs[i * 2] = x;
      uvs[i * 2 + 1] = y;
    }
  }
  geom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
}

function ensureEditableMesh(root) {
  const meshes = [];
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    // Clone geometry so deformations never mutate shared Builder templates
    obj.geometry = obj.geometry.clone();
    ensureGeometryUvs(obj.geometry);
    if (!obj.geometry.attributes.normal) obj.geometry.computeVertexNormals();
    const convertMat = (m) => {
      if (m && m.isMeshStandardMaterial) {
        const cloned = m.clone();
        return cloned;
      }
      const std = new THREE.MeshStandardMaterial({
        name: m?.name || "PropMaterial",
        color: m?.color ? m.color.clone() : new THREE.Color(0xc8c0b4),
        map: m?.map || null,
        roughness: 0.62,
        metalness: 0.08,
        side: THREE.DoubleSide,
      });
      return std;
    };
    obj.material = Array.isArray(obj.material) ? obj.material.map(convertMat) : convertMat(obj.material);
    obj.castShadow = true;
    obj.receiveShadow = true;
    meshes.push(obj);
  });
  return meshes;
}

function buildStarterProp() {
  const group = new THREE.Group();
  group.name = "RunePedestal";
  const stoneMat = new THREE.MeshStandardMaterial({
    name: "CarvedStone",
    color: 0x9b968d,
    roughness: 0.72,
    metalness: 0.08,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    name: "RuneGoldTrim",
    color: 0xc99c4a,
    roughness: 0.34,
    metalness: 0.78,
  });

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.56, 0.24, 24, 4), stoneMat);
  base.name = "PedestalBase";
  base.position.y = 0.12;
  group.add(base);

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.36, 0.84, 24, 14), stoneMat);
  shaft.name = "PedestalShaft";
  shaft.position.y = 0.66;
  group.add(shaft);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.045, 12, 32), trimMat);
  ring.name = "GoldCollar";
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 1.08;
  group.add(ring);

  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.14, 0.86, 8, 2, 8), stoneMat);
  cap.name = "PedestalCap";
  cap.position.y = 1.17;
  group.add(cap);

  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.24, 3), trimMat);
  orb.name = "RuneOrb";
  orb.position.y = 1.48;
  group.add(orb);

  return group;
}

function buildHumanScaleSilhouette() {
  // 180cm (1.8m) Dragonwilds player reference silhouette
  const group = new THREE.Group();
  group.name = "PlayerScaleRef_180cm";
  const mat = new THREE.MeshStandardMaterial({
    color: 0x62b4ff,
    roughness: 0.55,
    metalness: 0.1,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.88, 16), mat);
  legs.position.y = 0.44;
  group.add(legs);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.19, 0.62, 16), mat);
  torso.position.y = 1.19;
  group.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 14), mat);
  head.position.y = 1.66;
  group.add(head);
  return group;
}

const SWATCH_COLORS = [
  { name: "Timber", hex: "#8b6343" },
  { name: "Aged Oak", hex: "#5a4230" },
  { name: "Stone", hex: "#7d8086" },
  { name: "Rune Gold", hex: "#d4a64c" },
  { name: "Iron", hex: "#4a525e" },
  { name: "Moss", hex: "#4f7443" },
  { name: "Terracotta", hex: "#a8523b" },
  { name: "Frost", hex: "#9ec5e6" },
];

export function initPropBuilder({ api, bridge, onStateChange }) {
  const rootEl = document.createElement("section");
  rootEl.id = "desktop-prop-builder";
  rootEl.className = "rsdw-prop-builder";
  rootEl.hidden = true;
  rootEl.setAttribute("aria-label", "Prop Builder 3D Studio");
  document.body.appendChild(rootEl);

  let isOpen = false;
  let initialized3d = false;
  let rafId = 0;

  // Three.js scene state
  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let gridHelper = null;
  let propWrapper = null;
  let propModel = null;
  let scaleRefWrapper = null;
  let collisionOverlayGroup = null;
  let brushRing = null;
  let raycaster = new THREE.Raycaster();
  let pointerNdc = new THREE.Vector2();

  // Loaders
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath("./vendor/three/examples/jsm/libs/draco/");
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  // Editor state
  const state = {
    propName: "Rune Pedestal",
    sourceLabel: "Starter Prop",
    toolTab: "transform", // "transform" | "paint" | "warp"
    activeMode: "orbit", // "orbit" | "paint" | "sculpt"
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    uniformScale: true,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    // Scale reference comparison
    refKey: "player", // "none" | "player" | "foundation" | "wall" | "doorway" | target_id
    refOpacity: 0.42,
    refOverlay: false,
    refSearch: "",
    // Material & Paint
    selectedMatIndex: 0,
    paintBrush: "soft", // soft | hard | spray | chalk | scuff | fill | eyedropper | eraser
    brushColor: "#d4a64c",
    brushSize: 28,
    brushOpacity: 0.85,
    brushHardness: 0.5,
    // Sculpt & Warp
    sculptBrush: "push", // push | inflate | smooth | grab | flatten
    sculptRadius: 0.35,
    sculptStrength: 0.12,
    sculptInvert: false,
    sculptSymmetryX: false,
    warpTaper: 0,
    warpBend: 0,
    warpTwist: 0,
    warpBulge: 0,
    warpWave: 0,
    warpNoise: 0,
    // Icon & Export / RuneSchema / Live .usmap
    iconDataUrl: "",
    usmapSchema: null,
    ue5Env: null,
    selectedUproject: "",
    showAllUsmapFields: false,
    // Asset Archetype: "building_piece" | "crafting_station" | "processing_station" | "station_reskin"
    pieceMode: "building_piece",
    stationConfig: {
      baseStationAsset: "",
      baseStationBpAsset: "",
      baseStationTargetId: "",
      interactName: "",
      overrideNames: false,
      haveRepairOption: false,
      haveMasterworkOption: false,
      placementProfile: "FloorPropProfile",
      placementZOffset: 0,
      stabilityProfile: "Prop",
      stabilityPreset: "prop",
      emitStabilityOverride: false,
      stabilityMax: "",
      stabilityMin: "",
      stabilityHorizontalLoss: "",
      stabilityVerticalLoss: "",
      xpEventRow: "Build_Decoration_Tier1",
      shelterInteraction: "default",
      snappingMode: "",
      maxHealth: 0,
      // Processing Station overrides (RuneSchema Overrides.Processing)
      isProcessing: false,
      processingRate: 1.0,
      maxResourceSlots: 4,
      maxFuelSlots: 2,
      influenceRange: 0,
      autoStartProcess: false,
      canProcessBeStartedThroughUI: true,
      ignitesBurning: false,
      stopsWhenRecipeChanges: false,
      fuelMode: "default", // default | Append | Replace | Clear
      acceptedFuels: [
        "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Ash.ITEM_Resources_Wood_Ash",
        "/Game/Gameplay/Items/Resources/Fuel/ITEM_Resources_Charcoal.ITEM_Resources_Charcoal",
      ],
    },
    recipes: [],
    mod: {
      modId: "CustomPropsKit",
      modName: "Custom Props Kit",
      author: "Local Builder",
      version: "1.0.0",
      pageIndex: 3,
      collection: "Decorations",
      unlockByDefault: true,
      packageZip: true,
      installToRuneSchema: false,
      curseforge: {
        projectId: "",
        slug: "",
        url: "",
        releaseType: "release",
        categories: "",
        summary: "",
      },
    },
    bpd: {
      DisplayName: "Rune Pedestal",
      Description: "Custom 3D prop built with RSDW Base Builder Prop Studio.",
      Category: "BaseBuilding.PieceType.Prop",
      PieceTag: "BaseBuilding.PieceType.Prop",
      RepresentationCategory: "IndividuallyReplicatedAndPersistedActor",
      ConstructionXPOnBuild: 15,
      BuildingStabilityProfileRowHandle: "Prop",
      ShelterRequirementText: "",
      InternalName: "RunePedestal",
      PersistenceID: "custompropskit_runepedestal",
      bIgnoreAutomaticUnlocks: false,
      bOnlyAvailableToHost: false,
      bShouldBeVisibleFromFarAway: true,
      Requirements: [{ itemPath: "/Game/Gameplay/Items/Resources/Stone/ITEM_Resources_Stone.ITEM_Resources_Stone", amount: 4 }],
      extraFields: {},
    },
    // Collision Authoring (Cubes / Spheres / Capsules / Close Profile / Exact Mesh)
    collision: {
      mode: "convex_close", // "convex_close" | "custom" | "simple_box" | "complex_exact" | "none"
      profileName: "BlockAllDynamic", // "BlockAllDynamic" | "BlockAll" | "OverlapAllDynamic" | "NoCollision"
      hullCount: 8,
      maxHullVerts: 16,
      hullPrecision: 100000,
      showOverlay: false,
      autoSlices: 4,
      selectedPrimId: "",
      primitives: [],
    },
    statusMsg: "",
    errorMsg: "",
    busy: false,
    stats: { wCm: 0, dCm: 0, hCm: 0, triangles: 0, materials: 0 },
  };

  // Geometry base snapshots & unified Ctrl+Z / Ctrl+Y undo/redo history
  let basePositionsMap = new WeakMap();
  const sculptUndoStack = [];
  const paintUndoStack = [];
  const historyUndoStack = [];
  const historyRedoStack = [];
  const HISTORY_LIMIT = 30;
  const paintCanvasMap = new WeakMap(); // Material -> { canvas, ctx, origCanvas, texture }
  let isPointerPainting = false;
  let isPointerSculpting = false;
  let isDraggingCollision = false;
  let collisionDragState = null;
  let lastPaintUv = null;
  let grabState = null;
  let nextColPrimUid = 1;

  function updateUndoRedoButtons() {
    const uBtn = rootEl.querySelector("#pb-undo-btn");
    const rBtn = rootEl.querySelector("#pb-redo-btn");
    if (uBtn) {
      const top = historyUndoStack[historyUndoStack.length - 1];
      uBtn.disabled = !top;
      uBtn.title = top ? `Undo: ${top.label} (Ctrl+Z)` : "Nothing to undo (Ctrl+Z)";
    }
    if (rBtn) {
      const top = historyRedoStack[historyRedoStack.length - 1];
      rBtn.disabled = !top;
      rBtn.title = top ? `Redo: ${top.label} (Ctrl+Y)` : "Nothing to redo (Ctrl+Y)";
    }
  }

  function captureGeomSnapshot() {
    const snap = [];
    if (!propModel) return snap;
    propModel.traverse((obj) => {
      if (obj.isMesh && obj.geometry?.attributes?.position) {
        snap.push({ geom: obj.geometry, arr: new Float32Array(obj.geometry.attributes.position.array) });
      }
    });
    return snap;
  }

  function restoreGeomSnapshot(snap) {
    for (const item of snap || []) {
      const pos = item.geom?.attributes?.position;
      if (pos && pos.array.length === item.arr.length) {
        pos.array.set(item.arr);
        pos.needsUpdate = true;
        item.geom.computeVertexNormals();
        item.geom.computeBoundingSphere();
        item.geom.computeBoundingBox();
      }
    }
    snapshotBaseGeometry();
    updatePropMetrics();
  }

  function captureTransformAndCollisionSnapshot() {
    return {
      scaleX: state.scaleX,
      scaleY: state.scaleY,
      scaleZ: state.scaleZ,
      rotX: state.rotX,
      rotY: state.rotY,
      rotZ: state.rotZ,
      warpTaper: state.warpTaper,
      warpBend: state.warpBend,
      warpTwist: state.warpTwist,
      warpBulge: state.warpBulge,
      warpWave: state.warpWave,
      warpNoise: state.warpNoise,
      collision: JSON.parse(JSON.stringify(state.collision)),
    };
  }

  function applyTransformAndCollisionSnapshot(snap) {
    if (!snap) return;
    state.scaleX = snap.scaleX;
    state.scaleY = snap.scaleY;
    state.scaleZ = snap.scaleZ;
    state.rotX = snap.rotX;
    state.rotY = snap.rotY;
    state.rotZ = snap.rotZ;
    state.warpTaper = snap.warpTaper;
    state.warpBend = snap.warpBend;
    state.warpTwist = snap.warpTwist;
    state.warpBulge = snap.warpBulge;
    state.warpWave = snap.warpWave;
    state.warpNoise = snap.warpNoise;
    if (snap.collision) state.collision = JSON.parse(JSON.stringify(snap.collision));
    applyTransformState();
    rebuildCollisionOverlay();
    renderLeftToolBody();
  }

  function pushUnifiedUndo(label, kind = "state", payload = null) {
    const entry = {
      label: label || "Edit",
      kind,
      stateSnap: captureTransformAndCollisionSnapshot(),
      geomSnap: kind === "geom" ? payload || captureGeomSnapshot() : null,
      paintSnap: kind === "paint" ? payload : null,
    };
    historyUndoStack.push(entry);
    if (historyUndoStack.length > HISTORY_LIMIT) historyUndoStack.shift();
    historyRedoStack.length = 0;
    updateUndoRedoButtons();
  }

  function undoPropAction() {
    const entry = historyUndoStack.pop();
    if (!entry) {
      setStatus("Nothing to undo.");
      return false;
    }
    if (entry.kind === "paint" && entry.paintSnap) {
      const rec = paintCanvasMap.get(entry.paintSnap.mat);
      if (rec) {
        const redoCanvas = document.createElement("canvas");
        redoCanvas.width = rec.canvas.width;
        redoCanvas.height = rec.canvas.height;
        redoCanvas.getContext("2d").drawImage(rec.canvas, 0, 0);
        historyRedoStack.push({
          label: entry.label,
          kind: "paint",
          stateSnap: captureTransformAndCollisionSnapshot(),
          paintSnap: { mat: entry.paintSnap.mat, snap: redoCanvas },
        });
        rec.ctx.clearRect(0, 0, rec.canvas.width, rec.canvas.height);
        rec.ctx.drawImage(entry.paintSnap.snap, 0, 0);
        rec.texture.needsUpdate = true;
      }
    } else if (entry.kind === "geom" && entry.geomSnap) {
      historyRedoStack.push({
        label: entry.label,
        kind: "geom",
        stateSnap: captureTransformAndCollisionSnapshot(),
        geomSnap: captureGeomSnapshot(),
      });
      restoreGeomSnapshot(entry.geomSnap);
      applyTransformAndCollisionSnapshot(entry.stateSnap);
    } else {
      historyRedoStack.push({
        label: entry.label,
        kind: "state",
        stateSnap: captureTransformAndCollisionSnapshot(),
      });
      applyTransformAndCollisionSnapshot(entry.stateSnap);
    }
    updateUndoRedoButtons();
    setStatus(`Undo: ${entry.label}`);
    return true;
  }

  function redoPropAction() {
    const entry = historyRedoStack.pop();
    if (!entry) {
      setStatus("Nothing to redo.");
      return false;
    }
    if (entry.kind === "paint" && entry.paintSnap) {
      const rec = paintCanvasMap.get(entry.paintSnap.mat);
      if (rec) {
        const undoCanvas = document.createElement("canvas");
        undoCanvas.width = rec.canvas.width;
        undoCanvas.height = rec.canvas.height;
        undoCanvas.getContext("2d").drawImage(rec.canvas, 0, 0);
        historyUndoStack.push({
          label: entry.label,
          kind: "paint",
          stateSnap: captureTransformAndCollisionSnapshot(),
          paintSnap: { mat: entry.paintSnap.mat, snap: undoCanvas },
        });
        rec.ctx.clearRect(0, 0, rec.canvas.width, rec.canvas.height);
        rec.ctx.drawImage(entry.paintSnap.snap, 0, 0);
        rec.texture.needsUpdate = true;
      }
    } else if (entry.kind === "geom" && entry.geomSnap) {
      historyUndoStack.push({
        label: entry.label,
        kind: "geom",
        stateSnap: captureTransformAndCollisionSnapshot(),
        geomSnap: captureGeomSnapshot(),
      });
      restoreGeomSnapshot(entry.geomSnap);
      applyTransformAndCollisionSnapshot(entry.stateSnap);
    } else {
      historyUndoStack.push({
        label: entry.label,
        kind: "state",
        stateSnap: captureTransformAndCollisionSnapshot(),
      });
      applyTransformAndCollisionSnapshot(entry.stateSnap);
    }
    updateUndoRedoButtons();
    setStatus(`Redo: ${entry.label}`);
    return true;
  }

  // =========================================================================
  // 3D Collision Authoring (Cubes / Spheres / Capsules / Close Profile)
  // =========================================================================
  function getPropBoundsCm() {
    if (!propWrapper || !propModel) return { minX: -50, maxX: 50, minY: -50, maxY: 50, minZ: 0, maxZ: 100 };
    propWrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(propWrapper);
    if (box.isEmpty()) return { minX: -50, maxX: 50, minY: -50, maxY: 50, minZ: 0, maxZ: 100 };
    return {
      minX: box.min.x * 100,
      maxX: box.max.x * 100,
      minY: box.min.z * 100,
      maxY: box.max.z * 100,
      minZ: box.min.y * 100,
      maxZ: box.max.y * 100,
    };
  }

  function makeCollisionPrim(type = "box", overrides = {}) {
    const b = getPropBoundsCm();
    const w = Math.max(10, Math.round(b.maxX - b.minX));
    const d = Math.max(10, Math.round(b.maxY - b.minY));
    const h = Math.max(10, Math.round(b.maxZ - b.minZ));
    const cx = Math.round((b.minX + b.maxX) / 2);
    const cy = Math.round((b.minY + b.maxY) / 2);
    const cz = Math.round((b.minZ + b.maxZ) / 2);
    const id = `col_${Date.now().toString(36)}_${nextColPrimUid++}`;
    if (type === "sphere") {
      return {
        id,
        type: "sphere",
        name: `Sphere ${state.collision.primitives.length + 1}`,
        cx,
        cy,
        cz,
        radius: Math.max(8, Math.round(Math.min(w, d, h) * 0.45)),
        rx: 0,
        ry: 0,
        rz: 0,
        ...overrides,
      };
    }
    if (type === "capsule") {
      const r = Math.max(6, Math.round(Math.min(w, d) * 0.35));
      const len = Math.max(8, Math.round(Math.max(10, h - r * 2)));
      return {
        id,
        type: "capsule",
        name: `Capsule ${state.collision.primitives.length + 1}`,
        cx,
        cy,
        cz,
        radius: r,
        length: len,
        rx: 0,
        ry: 0,
        rz: 0,
        ...overrides,
      };
    }
    return {
      id,
      type: "box",
      name: `Cube ${state.collision.primitives.length + 1}`,
      cx,
      cy,
      cz,
      sx: w,
      sy: d,
      sz: h,
      rx: 0,
      ry: 0,
      rz: 0,
      ...overrides,
    };
  }

  function generateCloseProfileCubes(sliceCount = 4) {
    if (!propWrapper || !propModel) return [];
    propWrapper.updateMatrixWorld(true);
    const pts = [];
    const v = new THREE.Vector3();
    propModel.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const pos = o.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 2400));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        pts.push({ x: v.x * 100, y: v.z * 100, z: v.y * 100 });
      }
    });
    if (!pts.length) return [makeCollisionPrim("box", { name: "Fitted Cube" })];

    let minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const n = Math.max(2, Math.min(8, Math.round(Number(sliceCount) || 4)));
    const sliceH = Math.max(4, (maxZ - minZ) / n);
    const out = [];

    for (let s = 0; s < n; s++) {
      const z0 = minZ + s * sliceH;
      const z1 = s === n - 1 ? maxZ + 0.1 : z0 + sliceH;
      const bucket = pts.filter((p) => p.z >= z0 && p.z <= z1);
      if (bucket.length < 3) continue;

      let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
      for (const p of bucket) {
        if (p.x < bMinX) bMinX = p.x;
        if (p.x > bMaxX) bMaxX = p.x;
        if (p.y < bMinY) bMinY = p.y;
        if (p.y > bMaxY) bMaxY = p.y;
      }
      const spanX = bMaxX - bMinX;
      // Detect hollow doorway / arch center gap along X (when middle 30% has virtually no vertices!)
      const midLow = bMinX + spanX * 0.35;
      const midHigh = bMinX + spanX * 0.65;
      const midCount = spanX > 40 ? bucket.filter((p) => p.x > midLow && p.x < midHigh).length : bucket.length;
      if (spanX > 60 && midCount < bucket.length * 0.04) {
        const leftPts = bucket.filter((p) => p.x <= midLow);
        const rightPts = bucket.filter((p) => p.x >= midHigh);
        for (const [label, sub] of [["Left", leftPts], ["Right", rightPts]]) {
          if (sub.length < 2) continue;
          let lx0 = Infinity, lx1 = -Infinity, ly0 = Infinity, ly1 = -Infinity;
          for (const p of sub) {
            if (p.x < lx0) lx0 = p.x;
            if (p.x > lx1) lx1 = p.x;
            if (p.y < ly0) ly0 = p.y;
            if (p.y > ly1) ly1 = p.y;
          }
          out.push(
            makeCollisionPrim("box", {
              name: `Slice ${s + 1} ${label}`,
              cx: Math.round((lx0 + lx1) / 2),
              cy: Math.round((ly0 + ly1) / 2),
              cz: Math.round((z0 + Math.min(maxZ, z1)) / 2),
              sx: Math.max(6, Math.round(lx1 - lx0)),
              sy: Math.max(6, Math.round(ly1 - ly0)),
              sz: Math.max(6, Math.round(Math.min(maxZ, z1) - z0)),
            })
          );
        }
      } else {
        out.push(
          makeCollisionPrim("box", {
            name: `Profile Cube ${s + 1}`,
            cx: Math.round((bMinX + bMaxX) / 2),
            cy: Math.round((bMinY + bMaxY) / 2),
            cz: Math.round((z0 + Math.min(maxZ, z1)) / 2),
            sx: Math.max(6, Math.round(bMaxX - bMinX)),
            sy: Math.max(6, Math.round(bMaxY - bMinY)),
            sz: Math.max(6, Math.round(Math.min(maxZ, z1) - z0)),
          })
        );
      }
    }
    return out.length ? out : [makeCollisionPrim("box", { name: "Fitted Cube" })];
  }

  function rebuildCollisionOverlay() {
    if (!collisionOverlayGroup) return;
    while (collisionOverlayGroup.children.length) {
      const child = collisionOverlayGroup.children.pop();
      child.traverse((o) => {
        o.geometry?.dispose?.();
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
        else o.material?.dispose?.();
      });
    }

    const col = state.collision;
    const show = Boolean(col.showOverlay || state.toolTab === "collision" || state.activeMode === "collision");
    collisionOverlayGroup.visible = show;
    if (!show || col.mode === "none") return;

    const addVisualPrim = (prim, isSelected, colorHex = 0x35e08a) => {
      const colColor = isSelected ? 0xf6c553 : colorHex;
      let geom;
      if (prim.type === "sphere") {
        geom = new THREE.SphereGeometry(Math.max(0.02, (Number(prim.radius) || 30) / 100), 20, 14);
      } else if (prim.type === "capsule") {
        const r = Math.max(0.02, (Number(prim.radius) || 25) / 100);
        const len = Math.max(0.02, (Number(prim.length) || 60) / 100);
        geom = new THREE.CapsuleGeometry(r, len, 8, 16);
      } else {
        geom = new THREE.BoxGeometry(
          Math.max(0.02, (Number(prim.sx) || 50) / 100),
          Math.max(0.02, (Number(prim.sz) || 50) / 100),
          Math.max(0.02, (Number(prim.sy) || 50) / 100)
        );
      }
      const fillMat = new THREE.MeshBasicMaterial({
        color: colColor,
        transparent: true,
        opacity: isSelected ? 0.28 : 0.14,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geom, fillMat);
      mesh.userData.collisionPrimId = prim.id;
      mesh.position.set(
        (Number(prim.cx) || 0) / 100,
        (Number(prim.cz) || 0) / 100,
        (Number(prim.cy) || 0) / 100
      );
      mesh.rotation.set(
        THREE.MathUtils.degToRad(Number(prim.rx) || 0),
        THREE.MathUtils.degToRad(Number(prim.rz) || 0),
        THREE.MathUtils.degToRad(Number(prim.ry) || 0)
      );
      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(geom, 18),
        new THREE.LineBasicMaterial({ color: colColor, transparent: true, opacity: isSelected ? 0.98 : 0.72 })
      );
      mesh.add(wire);
      mesh.renderOrder = isSelected ? 8 : 6;
      collisionOverlayGroup.add(mesh);
    };

    if (col.mode === "custom") {
      for (const p of col.primitives) {
        addVisualPrim(p, p.id === col.selectedPrimId, 0x35e08a);
      }
    } else if (col.mode === "simple_box") {
      const b = getPropBoundsCm();
      addVisualPrim(
        {
          id: "__preview_box",
          type: "box",
          cx: (b.minX + b.maxX) / 2,
          cy: (b.minY + b.maxY) / 2,
          cz: (b.minZ + b.maxZ) / 2,
          sx: Math.max(4, b.maxX - b.minX),
          sy: Math.max(4, b.maxY - b.minY),
          sz: Math.max(4, b.maxZ - b.minZ),
          rx: 0,
          ry: 0,
          rz: 0,
        },
        false,
        0x52c7ff
      );
    } else if (col.mode === "complex_exact" && propModel) {
      propWrapper.updateMatrixWorld(true);
      propModel.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        const wf = new THREE.LineSegments(
          new THREE.WireframeGeometry(o.geometry),
          new THREE.LineBasicMaterial({ color: 0x35e0ff, transparent: true, opacity: 0.45 })
        );
        wf.applyMatrix4(o.matrixWorld);
        wf.renderOrder = 7;
        collisionOverlayGroup.add(wf);
      });
    } else if (col.mode === "convex_close") {
      // Preview tight close-profile hull envelope around the mesh
      const previewCubes = generateCloseProfileCubes(Math.min(6, Math.max(3, Math.round((col.hullCount || 8) / 2))));
      for (const c of previewCubes) {
        addVisualPrim(c, false, 0x45e6a5);
      }
    }
  }

  function getMaterialsList() {
    const mats = [];
    const seen = new Set();
    if (!propModel) return mats;
    propModel.traverse((obj) => {
      if (!obj.isMesh) return;
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) {
        if (m && !seen.has(m)) {
          seen.add(m);
          mats.push(m);
        }
      }
    });
    return mats;
  }

  function snapshotBaseGeometry() {
    basePositionsMap = new WeakMap();
    if (!propModel) return;
    propModel.traverse((obj) => {
      if (obj.isMesh && obj.geometry?.attributes?.position) {
        basePositionsMap.set(obj.geometry, new Float32Array(obj.geometry.attributes.position.array));
      }
    });
  }

  function pushSculptUndo(label = "Sculpt Stroke") {
    if (!propModel) return;
    const snap = captureGeomSnapshot();
    sculptUndoStack.push(snap);
    if (sculptUndoStack.length > 15) sculptUndoStack.shift();
    pushUnifiedUndo(label, "geom", snap);
  }

  function undoSculpt() {
    undoPropAction();
  }

  function updatePropMetrics() {
    if (!propWrapper || !propModel) return;
    propWrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(propWrapper);
    const size = new THREE.Vector3();
    box.getSize(size);
    let tris = 0;
    propModel.traverse((o) => {
      if (o.isMesh && o.geometry) {
        const g = o.geometry;
        tris += g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3;
      }
    });
    state.stats = {
      wCm: Math.round(size.x * 100),
      dCm: Math.round(size.z * 100),
      hCm: Math.round(size.y * 100),
      triangles: Math.round(tris),
      materials: getMaterialsList().length,
    };
    const hud = rootEl.querySelector("#pb-metrics-hud");
    if (hud) {
      hud.textContent = `${state.stats.wCm} × ${state.stats.dCm} × ${state.stats.hCm} cm · ${state.stats.triangles.toLocaleString()} tris · ${state.stats.materials} mat${state.stats.materials === 1 ? "" : "s"}`;
    }
    repositionScaleRef();
    rebuildCollisionOverlay();
  }

  function applyTransformState() {
    if (!propWrapper) return;
    propWrapper.scale.set(
      Math.max(0.01, Number(state.scaleX) || 1),
      Math.max(0.01, Number(state.scaleY) || 1),
      Math.max(0.01, Number(state.scaleZ) || 1)
    );
    propWrapper.rotation.set(
      THREE.MathUtils.degToRad(Number(state.rotX) || 0),
      THREE.MathUtils.degToRad(Number(state.rotY) || 0),
      THREE.MathUtils.degToRad(Number(state.rotZ) || 0)
    );
    groundPropToFloor();
    updatePropMetrics();
  }

  function groundPropToFloor() {
    if (!propWrapper) return;
    propWrapper.position.set(0, 0, 0);
    propWrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(propWrapper);
    if (Number.isFinite(box.min.y)) {
      const cx = (box.min.x + box.max.x) / 2;
      const cz = (box.min.z + box.max.z) / 2;
      propWrapper.position.set(-cx, -box.min.y, -cz);
      propWrapper.updateMatrixWorld(true);
    }
  }

  function normalizePropHeightCm(targetCm) {
    if (!propWrapper) return;
    propWrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(propWrapper);
    const size = new THREE.Vector3();
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    const factor = targetCm / 100 / maxDim;
    state.scaleX = Number((state.scaleX * factor).toFixed(3));
    state.scaleY = Number((state.scaleY * factor).toFixed(3));
    state.scaleZ = Number((state.scaleZ * factor).toFixed(3));
    applyTransformState();
    renderLeftToolBody();
    setStatus(`Normalized largest dimension to ${targetCm} cm.`);
  }

  function setActivePropModel(object3d, { name = "Custom Prop", sourceLabel = "Imported Mesh" } = {}) {
    if (!propWrapper) return;
    while (propWrapper.children.length) propWrapper.remove(propWrapper.children[0]);
    ensureEditableMesh(object3d);
    propModel = object3d;
    propWrapper.add(propModel);
    state.propName = name;
    state.sourceLabel = sourceLabel;
    state.scaleX = 1;
    state.scaleY = 1;
    state.scaleZ = 1;
    state.rotX = 0;
    state.rotY = 0;
    state.rotZ = 0;
    state.selectedMatIndex = 0;
    state.warpTaper = 0;
    state.warpBend = 0;
    state.warpTwist = 0;
    state.warpBulge = 0;
    state.warpWave = 0;
    state.warpNoise = 0;
    sculptUndoStack.length = 0;
    paintUndoStack.length = 0;
    historyUndoStack.length = 0;
    historyRedoStack.length = 0;
    state.collision.primitives = [];
    state.collision.selectedPrimId = "";
    updateUndoRedoButtons();

    // Sync default metadata slug if prop changed
    const slug = slugify(name, "CustomProp");
    state.bpd.DisplayName = name;
    state.bpd.InternalName = slug;
    state.bpd.PersistenceID = `${slugify(state.mod.modId, "mod").toLowerCase()}_${slug.toLowerCase()}`;

    // Auto-normalize huge millimeter/centimeter imports cleanly into reasonable meters if > 30m
    propWrapper.scale.set(1, 1, 1);
    propWrapper.rotation.set(0, 0, 0);
    propWrapper.position.set(0, 0, 0);
    propWrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(propWrapper);
    const sz = new THREE.Vector3();
    box.getSize(sz);
    const maxDim = Math.max(sz.x, sz.y, sz.z);
    if (maxDim > 30) {
      const f = 0.01;
      state.scaleX = f;
      state.scaleY = f;
      state.scaleZ = f;
      setStatus(`Auto-scaled cm/mm mesh (×0.01) to Dragonwilds meter space.`);
    }

    snapshotBaseGeometry();
    applyTransformState();
    framePropCamera();
    renderLeftToolBody();
    renderRightInspector();
  }

  function framePropCamera({ includeRef = false } = {}) {
    if (!camera || !controls || !propWrapper) return;
    const box = new THREE.Box3().setFromObject(propWrapper);
    if (includeRef && scaleRefWrapper && scaleRefWrapper.children.length) {
      box.union(new THREE.Box3().setFromObject(scaleRefWrapper));
    }
    if (box.isEmpty()) return;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.58, 1.25);
    controls.target.copy(center);
    camera.position.set(center.x + radius * 1.38, center.y + radius * 0.78, center.z + radius * 1.65);
    camera.lookAt(center);
    controls.update();
  }

  // =========================================================================
  // Scale Reference Comparison (Pre-Cached Builder Assets + Player Silhouette)
  // =========================================================================
  function repositionScaleRef() {
    if (!scaleRefWrapper || !scaleRefWrapper.children.length) return;
    scaleRefWrapper.position.set(0, 0, 0);
    scaleRefWrapper.updateMatrixWorld(true);
    const refBox = new THREE.Box3().setFromObject(scaleRefWrapper);
    const propBox = propWrapper ? new THREE.Box3().setFromObject(propWrapper) : new THREE.Box3();
    if (refBox.isEmpty()) return;
    const rcx = (refBox.min.x + refBox.max.x) / 2;
    const rcz = (refBox.min.z + refBox.max.z) / 2;
    let offsetX = 0;
    if (!state.refOverlay && !propBox.isEmpty()) {
      const propHalfW = (propBox.max.x - propBox.min.x) / 2;
      const refHalfW = (refBox.max.x - refBox.min.x) / 2;
      offsetX = propHalfW + refHalfW + 0.5;
    }
    scaleRefWrapper.position.set(offsetX - rcx, -refBox.min.y, -rcz);
    scaleRefWrapper.updateMatrixWorld(true);
  }

  function applyScaleRefOpacity() {
    if (!scaleRefWrapper) return;
    const op = Math.max(0.12, Math.min(0.95, Number(state.refOpacity) || 0.42));
    scaleRefWrapper.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        m.transparent = true;
        m.opacity = op;
        m.depthWrite = false;
        m.needsUpdate = true;
      }
    });
  }

  function findPresetBuilderTarget(kind) {
    const targets = (bridge.getCatalog?.()?.targets || []).filter((t) => t.asset_kind === "building_piece");
    if (kind === "foundation") {
      return (
        targets.find((t) => /^square\s+foundation$/i.test(String(t.display_name || "").trim())) ||
        targets.find((t) => /square.*foundation/i.test(t.display_name || ""))
      );
    }
    if (kind === "wall") {
      return (
        targets.find((t) => /^(timber\s+|wood\s+)?wall$/i.test(String(t.display_name || "").trim())) ||
        targets.find((t) => /\bwall\b/i.test(t.display_name || "") && !/torch|lamp|half|window|door/i.test(t.display_name || ""))
      );
    }
    if (kind === "doorway") {
      return targets.find((t) => /wall\s*with\s*door\s*frame|doorway/i.test(t.display_name || ""));
    }
    return targets.find((t) => t.target_id === kind);
  }

  async function loadScaleReference(key) {
    state.refKey = key;
    if (!scaleRefWrapper) return;
    while (scaleRefWrapper.children.length) scaleRefWrapper.remove(scaleRefWrapper.children[0]);
    if (!key || key === "none") {
      renderLeftToolBody();
      return;
    }
    if (key === "player") {
      scaleRefWrapper.add(buildHumanScaleSilhouette());
      applyScaleRefOpacity();
      repositionScaleRef();
      framePropCamera({ includeRef: true });
      renderLeftToolBody();
      return;
    }
    const target = findPresetBuilderTarget(key);
    if (!target || typeof bridge.cloneTargetVisual !== "function") {
      setStatus("Could not find that reference asset in the Builder catalog.");
      return;
    }
    try {
      setStatus(`Loading pre-cached scale reference: ${target.display_name}...`);
      const res = await bridge.cloneTargetVisual(target.target_id);
      if (res?.object) {
        // Clone materials so opacity tweak never affects main Builder scene
        res.object.traverse((o) => {
          if (o.isMesh && o.material) {
            o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
          }
        });
        scaleRefWrapper.add(res.object);
        applyScaleRefOpacity();
        repositionScaleRef();
        framePropCamera({ includeRef: true });
        setStatus(`Scale reference: ${target.display_name}`);
      }
    } catch (err) {
      setError(`Failed to load scale reference: ${err?.message || err}`);
    }
    renderLeftToolBody();
  }

  // =========================================================================
  // 3D Texture Paint System (Live 1024x1024 CanvasTexture + Brushes)
  // =========================================================================
  function ensurePaintCanvasForMaterial(mat) {
    if (!mat) return null;
    if (paintCanvasMap.has(mat)) return paintCanvasMap.get(mat);

    const size = 1024;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    // Bake existing albedo map or flat base color into paint canvas
    const baseHex = `#${(mat.color || new THREE.Color(0xffffff)).getHexString()}`;
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);
    if (mat.map?.image) {
      try {
        ctx.drawImage(mat.map.image, 0, 0, size, size);
        // Multiply tint if color wasn't pure white
        if (baseHex.toLowerCase() !== "#ffffff") {
          ctx.globalCompositeOperation = "multiply";
          ctx.fillStyle = baseHex;
          ctx.fillRect(0, 0, size, size);
          ctx.globalCompositeOperation = "source-over";
        }
      } catch {}
    }

    const origCanvas = document.createElement("canvas");
    origCanvas.width = size;
    origCanvas.height = size;
    origCanvas.getContext("2d").drawImage(canvas, 0, 0);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = mat.map ? mat.map.flipY : false;
    tex.needsUpdate = true;

    mat.map = tex;
    mat.color.setHex(0xffffff);
    mat.needsUpdate = true;

    const record = { canvas, ctx, origCanvas, texture: tex };
    paintCanvasMap.set(mat, record);
    return record;
  }

  function pushPaintUndo(mat, label = "3D Paint Stroke") {
    const rec = ensurePaintCanvasForMaterial(mat);
    if (!rec) return;
    const snap = document.createElement("canvas");
    snap.width = rec.canvas.width;
    snap.height = rec.canvas.height;
    snap.getContext("2d").drawImage(rec.canvas, 0, 0);
    paintUndoStack.push({ mat, snap });
    if (paintUndoStack.length > 10) paintUndoStack.shift();
    pushUnifiedUndo(label, "paint", { mat, snap });
  }

  function undoPaint() {
    undoPropAction();
  }

  function clearPaintOnSelectedMat() {
    const mats = getMaterialsList();
    const mat = mats[state.selectedMatIndex] || mats[0];
    if (!mat) return;
    const rec = paintCanvasMap.get(mat);
    if (!rec) return;
    pushPaintUndo(mat);
    rec.ctx.clearRect(0, 0, rec.canvas.width, rec.canvas.height);
    rec.ctx.drawImage(rec.origCanvas, 0, 0);
    rec.texture.needsUpdate = true;
    setStatus("Restored original texture on selected material.");
  }

  function paintAtUv(mat, uv, prevUv = null) {
    const rec = ensurePaintCanvasForMaterial(mat);
    if (!rec || !uv) return;
    const { canvas, ctx, origCanvas, texture } = rec;
    const w = canvas.width;
    const h = canvas.height;
    const toPx = (u, v) => ({
      x: (((u % 1) + 1) % 1) * w,
      y: (texture.flipY ? 1 - (((v % 1) + 1) % 1) : (((v % 1) + 1) % 1)) * h,
    });
    const p1 = toPx(uv.x, uv.y);

    if (state.paintBrush === "eyedropper") {
      const px = ctx.getImageData(Math.min(w - 1, Math.max(0, Math.round(p1.x))), Math.min(h - 1, Math.max(0, Math.round(p1.y))), 1, 1).data;
      const hex = `#${[px[0], px[1], px[2]].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
      state.brushColor = hex;
      const colorInp = rootEl.querySelector("#pb-brush-color");
      if (colorInp) colorInp.value = hex;
      setStatus(`Sampled color ${hex.toUpperCase()}`);
      return;
    }

    if (state.paintBrush === "fill") {
      ctx.save();
      ctx.globalAlpha = Number(state.brushOpacity) || 0.85;
      ctx.fillStyle = state.brushColor;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      texture.needsUpdate = true;
      return;
    }

    const p0 = prevUv ? toPx(prevUv.x, prevUv.y) : p1;
    const radius = Math.max(2, Number(state.brushSize) || 24);
    const alpha = Math.max(0.05, Math.min(1, Number(state.brushOpacity) || 0.85));
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const steps = dist > w * 0.45 ? 1 : Math.max(1, Math.ceil(dist / Math.max(2, radius * 0.28)));

    for (let s = 0; s <= steps; s++) {
      const t = steps === 0 ? 1 : s / steps;
      const cx = p0.x + (p1.x - p0.x) * t;
      const cy = p0.y + (p1.y - p0.y) * t;

      if (state.paintBrush === "eraser") {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.clip();
        ctx.globalAlpha = alpha;
        ctx.drawImage(origCanvas, 0, 0);
        ctx.restore();
      } else if (state.paintBrush === "spray") {
        ctx.save();
        ctx.fillStyle = state.brushColor;
        const dots = Math.max(12, Math.round(radius * 1.1));
        for (let d = 0; d < dots; d++) {
          const ang = Math.random() * Math.PI * 2;
          const r = Math.sqrt(Math.random()) * radius * 1.25;
          ctx.globalAlpha = alpha * (0.2 + Math.random() * 0.45);
          ctx.fillRect(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 2.2, 2.2);
        }
        ctx.restore();
      } else if (state.paintBrush === "chalk" || state.paintBrush === "scuff") {
        ctx.save();
        ctx.fillStyle = state.brushColor;
        const grains = state.paintBrush === "scuff" ? 18 : 28;
        for (let g = 0; g < grains; g++) {
          const ox = (Math.random() - 0.5) * radius * 1.8;
          const oy = (Math.random() - 0.5) * radius * 1.8;
          if (ox * ox + oy * oy > radius * radius) continue;
          const rw = 2 + Math.random() * (radius * 0.35);
          const rh = state.paintBrush === "scuff" ? 1.5 + Math.random() * 3 : rw;
          ctx.globalAlpha = alpha * (0.18 + Math.random() * 0.45);
          ctx.fillRect(cx + ox, cy + oy, rw, rh);
        }
        ctx.restore();
      } else if (state.paintBrush === "hard") {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = state.brushColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // Soft round brush
        const grad = ctx.createRadialGradient(cx, cy, radius * Math.max(0.05, Number(state.brushHardness) * 0.7), cx, cy, radius);
        grad.addColorStop(0, state.brushColor);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.save();
        ctx.globalAlpha = alpha * 0.55;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    texture.needsUpdate = true;
  }

  // =========================================================================
  // 3D Sculpt & Parametric Warp Deformations
  // =========================================================================
  function applyParametricWarpPreview() {
    if (!propModel) return;
    propModel.updateMatrixWorld(true);
    const totalBox = new THREE.Box3().setFromObject(propModel);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    totalBox.getSize(size);
    totalBox.getCenter(center);
    const h = Math.max(size.y, 1e-3);
    const maxR = Math.max(size.x, size.z, 1e-3) * 0.5;

    const taper = Number(state.warpTaper) || 0;
    const bend = Number(state.warpBend) || 0;
    const twist = THREE.MathUtils.degToRad(Number(state.warpTwist) || 0);
    const bulge = Number(state.warpBulge) || 0;
    const wave = Number(state.warpWave) || 0;
    const noise = Number(state.warpNoise) || 0;

    propModel.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
      const base = basePositionsMap.get(obj.geometry);
      if (!base) return;
      const pos = obj.geometry.attributes.position;
      const localMinY = obj.geometry.boundingBox ? obj.geometry.boundingBox.min.y : -0.5;
      const localMaxY = obj.geometry.boundingBox ? obj.geometry.boundingBox.max.y : 0.5;
      const lh = Math.max(localMaxY - localMinY, h, 1e-3);

      for (let i = 0; i < pos.count; i++) {
        let x = base[i * 3];
        let y = base[i * 3 + 1];
        let z = base[i * 3 + 2];
        const ny = Math.max(0, Math.min(1, (y - localMinY) / lh));

        if (taper !== 0) {
          const factor = Math.max(0.15, 1 + taper * (ny - 0.5));
          x *= factor;
          z *= factor;
        }
        if (bulge !== 0) {
          const b = 1 + bulge * Math.sin(ny * Math.PI);
          x *= b;
          z *= b;
        }
        if (twist !== 0) {
          const ang = twist * (ny - 0.5);
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const rx = x * ca - z * sa;
          const rz = x * sa + z * ca;
          x = rx;
          z = rz;
        }
        if (bend !== 0) {
          const arc = bend * (ny - 0.5);
          x += Math.sin(arc) * maxR * 0.9 * ny;
          y -= (1 - Math.cos(arc)) * maxR * 0.35;
        }
        if (wave !== 0) {
          const wv = Math.sin(ny * Math.PI * 6 + x * 4) * wave * 0.08;
          x += wv;
          z += Math.cos(ny * Math.PI * 6 + z * 4) * wave * 0.08;
        }
        if (noise !== 0) {
          const n = Math.sin(x * 13.7 + y * 9.3) * Math.cos(z * 11.1 - y * 7.5);
          x += n * noise * 0.06;
          y += Math.sin(x * 7.1 + z * 8.9) * noise * 0.04;
          z += Math.cos(x * 9.7 - z * 12.3) * noise * 0.06;
        }
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
      obj.geometry.computeVertexNormals();
      obj.geometry.computeBoundingSphere();
      obj.geometry.computeBoundingBox();
    });
    updatePropMetrics();
  }

  function applySculptAtHit(hit, deltaWorld = null) {
    if (!hit?.object?.isMesh || !hit.object.geometry?.attributes?.position) return;
    const mesh = hit.object;
    const geom = mesh.geometry;
    const pos = geom.attributes.position;
    const norm = geom.attributes.normal;
    if (!norm) geom.computeVertexNormals();

    const invMat = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
    const localHit = hit.point.clone().applyMatrix4(invMat);
    const localNormal = hit.face
      ? hit.face.normal.clone().normalize()
      : new THREE.Vector3(0, 1, 0);

    // Convert world radius into mesh local units
    const scaleVec = new THREE.Vector3();
    mesh.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scaleVec);
    const avgScale = Math.max((Math.abs(scaleVec.x) + Math.abs(scaleVec.y) + Math.abs(scaleVec.z)) / 3, 1e-4);
    const rLocal = (Number(state.sculptRadius) || 0.35) / avgScale;
    const r2 = rLocal * rLocal;
    const sign = state.sculptInvert ? -1 : 1;
    const strength = ((Number(state.sculptStrength) || 0.12) * 0.25) / avgScale;

    const centers = [localHit];
    if (state.sculptSymmetryX) {
      centers.push(new THREE.Vector3(-localHit.x, localHit.y, localHit.z));
    }

    const localDelta = deltaWorld
      ? deltaWorld.clone().transformDirection(invMat).multiplyScalar(deltaWorld.length() / avgScale)
      : null;

    let sumX = 0, sumY = 0, sumZ = 0, countAvg = 0;
    if (state.sculptBrush === "smooth" || state.sculptBrush === "flatten") {
      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localHit.x;
        const dy = pos.getY(i) - localHit.y;
        const dz = pos.getZ(i) - localHit.z;
        if (dx * dx + dy * dy + dz * dz < r2) {
          sumX += pos.getX(i);
          sumY += pos.getY(i);
          sumZ += pos.getZ(i);
          countAvg++;
        }
      }
      if (countAvg > 0) {
        sumX /= countAvg;
        sumY /= countAvg;
        sumZ /= countAvg;
      }
    }

    let touched = false;
    for (const c of centers) {
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const dx = vx - c.x;
        const dy = vy - c.y;
        const dz = vz - c.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2) continue;
        const t = Math.sqrt(d2) / rLocal;
        const falloff = 0.5 * (1 + Math.cos(Math.PI * t));
        touched = true;

        if (state.sculptBrush === "push") {
          pos.setXYZ(
            i,
            vx + localNormal.x * strength * falloff * sign,
            vy + localNormal.y * strength * falloff * sign,
            vz + localNormal.z * strength * falloff * sign
          );
        } else if (state.sculptBrush === "inflate") {
          const vnx = norm.getX(i);
          const vny = norm.getY(i);
          const vnz = norm.getZ(i);
          pos.setXYZ(
            i,
            vx + vnx * strength * falloff * sign,
            vy + vny * strength * falloff * sign,
            vz + vnz * strength * falloff * sign
          );
        } else if (state.sculptBrush === "smooth" && countAvg > 0) {
          const w = Math.min(0.45, falloff * (Number(state.sculptStrength) || 0.15) * 1.4);
          pos.setXYZ(i, vx + (sumX - vx) * w, vy + (sumY - vy) * w, vz + (sumZ - vz) * w);
        } else if (state.sculptBrush === "flatten" && countAvg > 0) {
          const planeD = (vx - sumX) * localNormal.x + (vy - sumY) * localNormal.y + (vz - sumZ) * localNormal.z;
          const w = Math.min(0.55, falloff * (Number(state.sculptStrength) || 0.15) * 1.8);
          pos.setXYZ(i, vx - localNormal.x * planeD * w, vy - localNormal.y * planeD * w, vz - localNormal.z * planeD * w);
        } else if (state.sculptBrush === "grab" && localDelta) {
          pos.setXYZ(
            i,
            vx + localDelta.x * falloff,
            vy + localDelta.y * falloff,
            vz + localDelta.z * falloff
          );
        }
      }
    }
    if (touched) {
      pos.needsUpdate = true;
      geom.computeVertexNormals();
      geom.computeBoundingSphere();
      geom.computeBoundingBox();
      snapshotBaseGeometry();
      updatePropMetrics();
    }
  }

  // =========================================================================
  // 3D Viewport Initialization & Pointer Loop
  // =========================================================================
  function initThreeViewport() {
    if (initialized3d) return;
    const stage = rootEl.querySelector("#pb-viewport");
    if (!stage) return;

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    stage.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.05, 500);
    camera.position.set(2.4, 1.9, 3.0);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    const hemi = new THREE.HemisphereLight(0xf6f8ff, 0x2a2e38, 0.9);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff5e4, 1.45);
    key.position.set(5, 8, 6);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x88b4ff, 0.55);
    rim.position.set(-5, 4, -5);
    scene.add(rim);

    gridHelper = new THREE.GridHelper(12, 24, 0xd9aa56, 0x2c3342);
    gridHelper.position.y = -0.002;
    scene.add(gridHelper);

    propWrapper = new THREE.Group();
    propWrapper.name = "PropRoot";
    scene.add(propWrapper);

    scaleRefWrapper = new THREE.Group();
    scaleRefWrapper.name = "ScaleReferenceRoot";
    scene.add(scaleRefWrapper);

    collisionOverlayGroup = new THREE.Group();
    collisionOverlayGroup.name = "CollisionOverlayRoot";
    collisionOverlayGroup.visible = false;
    scene.add(collisionOverlayGroup);

    // 3D Hover Brush Ring for Paint & Sculpt modes
    const ringGeom = new THREE.RingGeometry(0.92, 1.0, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf6d896,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    brushRing = new THREE.Mesh(ringGeom, ringMat);
    brushRing.visible = false;
    brushRing.renderOrder = 10;
    scene.add(brushRing);

    const dom = renderer.domElement;
    function raycastProp(ev) {
      const rect = dom.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      if (!propModel) return null;
      const hits = raycaster.intersectObject(propModel, true);
      return hits.find((h) => h.object?.isMesh) || null;
    }

    function raycastCollisionPrim(ev) {
      if (!collisionOverlayGroup || !collisionOverlayGroup.visible) return null;
      const rect = dom.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const meshes = collisionOverlayGroup.children.filter((c) => c.isMesh && c.userData?.collisionPrimId && !String(c.userData.collisionPrimId).startsWith("__"));
      const hits = raycaster.intersectObjects(meshes, false);
      return hits[0] || null;
    }

    function updateBrushRing(hit) {
      if (!brushRing) return;
      if (!hit || state.activeMode === "orbit" || state.activeMode === "collision") {
        brushRing.visible = false;
        return;
      }
      brushRing.visible = true;
      brushRing.position.copy(hit.point);
      const n = hit.face
        ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
        : new THREE.Vector3(0, 1, 0);
      brushRing.position.addScaledVector(n, 0.006);
      brushRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      const r =
        state.activeMode === "sculpt"
          ? Math.max(0.04, Number(state.sculptRadius) || 0.35)
          : Math.max(0.03, ((Number(state.brushSize) || 28) / 1024) * 1.6);
      brushRing.scale.set(r, r, r);
      brushRing.material.color.set(state.activeMode === "paint" ? state.brushColor : 0x62b4ff);
    }

    dom.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || state.activeMode === "orbit") return;

      if (state.activeMode === "collision") {
        const cHit = raycastCollisionPrim(ev);
        if (!cHit) return;
        const pid = cHit.object.userData.collisionPrimId;
        const prim = state.collision.primitives.find((p) => p.id === pid);
        if (!prim) return;
        state.collision.selectedPrimId = pid;
        rebuildCollisionOverlay();
        renderLeftToolBody();
        controls.enabled = false;
        dom.setPointerCapture?.(ev.pointerId);
        pushUnifiedUndo(`Move ${prim.name}`, "state");
        const planeNormal = ev.shiftKey
          ? camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize()
          : new THREE.Vector3(0, 1, 0);
        if (planeNormal.lengthSq() < 1e-4) planeNormal.set(0, 0, 1);
        isDraggingCollision = true;
        collisionDragState = {
          primId: pid,
          vertical: Boolean(ev.shiftKey),
          plane: new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, cHit.point),
          startHit: cHit.point.clone(),
          startCx: prim.cx,
          startCy: prim.cy,
          startCz: prim.cz,
        };
        return;
      }

      const hit = raycastProp(ev);
      if (!hit) return;
      controls.enabled = false;
      dom.setPointerCapture?.(ev.pointerId);

      if (state.activeMode === "paint") {
        const mat = Array.isArray(hit.object.material)
          ? hit.object.material[hit.face?.materialIndex || 0] || hit.object.material[0]
          : hit.object.material;
        const mats = getMaterialsList();
        const idx = mats.indexOf(mat);
        if (idx >= 0) state.selectedMatIndex = idx;
        pushPaintUndo(mat);
        isPointerPainting = true;
        lastPaintUv = hit.uv ? hit.uv.clone() : null;
        paintAtUv(mat, hit.uv, null);
      } else if (state.activeMode === "sculpt") {
        pushSculptUndo();
        isPointerSculpting = true;
        if (state.sculptBrush === "grab") {
          grabState = { hit, lastPoint: hit.point.clone(), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()).negate(), hit.point) };
        } else {
          applySculptAtHit(hit);
        }
      }
    });

    dom.addEventListener("pointermove", (ev) => {
      if (isDraggingCollision && collisionDragState) {
        const rect = dom.getBoundingClientRect();
        pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, camera);
        const curPt = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(collisionDragState.plane, curPt)) {
          const delta = curPt.clone().sub(collisionDragState.startHit);
          const prim = state.collision.primitives.find((p) => p.id === collisionDragState.primId);
          if (prim) {
            if (collisionDragState.vertical) {
              prim.cz = Math.round(collisionDragState.startCz + delta.y * 100);
            } else {
              prim.cx = Math.round(collisionDragState.startCx + delta.x * 100);
              prim.cy = Math.round(collisionDragState.startCy + delta.z * 100);
            }
            rebuildCollisionOverlay();
            const elCx = rootEl.querySelector("#pb-col-cx");
            const elCy = rootEl.querySelector("#pb-col-cy");
            const elCz = rootEl.querySelector("#pb-col-cz");
            if (elCx) elCx.value = prim.cx;
            if (elCy) elCy.value = prim.cy;
            if (elCz) elCz.value = prim.cz;
          }
        }
        return;
      }
      const hit = raycastProp(ev);
      updateBrushRing(hit);
      if (isPointerPainting && hit) {
        const mat = Array.isArray(hit.object.material)
          ? hit.object.material[hit.face?.materialIndex || 0] || hit.object.material[0]
          : hit.object.material;
        paintAtUv(mat, hit.uv, lastPaintUv);
        lastPaintUv = hit.uv ? hit.uv.clone() : null;
      } else if (isPointerSculpting) {
        if (state.sculptBrush === "grab" && grabState) {
          const nextPt = new THREE.Vector3();
          if (raycaster.ray.intersectPlane(grabState.plane, nextPt)) {
            const delta = nextPt.clone().sub(grabState.lastPoint);
            if (delta.lengthSq() > 1e-6) {
              applySculptAtHit(grabState.hit, delta);
              grabState.lastPoint.copy(nextPt);
            }
          }
        } else if (hit) {
          applySculptAtHit(hit);
        }
      }
    });

    const endStroke = () => {
      if (isPointerPainting || isPointerSculpting || isDraggingCollision) {
        isPointerPainting = false;
        isPointerSculpting = false;
        isDraggingCollision = false;
        collisionDragState = null;
        lastPaintUv = null;
        grabState = null;
        controls.enabled = true;
      }
    };
    dom.addEventListener("pointerup", endStroke);
    dom.addEventListener("pointercancel", endStroke);

    // Drag & Drop 3D files straight onto viewport
    stage.addEventListener("dragover", (e) => {
      e.preventDefault();
      stage.classList.add("is-dragover");
    });
    stage.addEventListener("dragleave", () => stage.classList.remove("is-dragover"));
    stage.addEventListener("drop", async (e) => {
      e.preventDefault();
      stage.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const ext = file.name.split(".").pop().toLowerCase();
      const buf = await file.arrayBuffer();
      await loadMeshBuffer({ buffer: buf, ext, fileName: file.name });
    });

    // Load initial starter prop & default player scale reference
    setActivePropModel(buildStarterProp(), { name: "Rune Pedestal", sourceLabel: "Starter Prop" });
    loadScaleReference("player");
    syncViewportTheme();

    const ro = new ResizeObserver(() => resizeViewport());
    ro.observe(stage);
    resizeViewport();
    initialized3d = true;
    startLoop();
  }

  function resizeViewport() {
    if (!renderer || !camera) return;
    const stage = rootEl.querySelector("#pb-viewport");
    if (!stage) return;
    const w = Math.max(200, stage.clientWidth);
    const h = Math.max(200, stage.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  function syncViewportTheme() {
    if (!scene || !gridHelper) return;
    const theme = document.documentElement.dataset.theme || "dark";
    const fam = document.documentElement.dataset.themeFamily || "standard";
    if (fam === "architect" && theme === "light") {
      scene.background = new THREE.Color(0xf3ead6);
    } else if (fam === "architect") {
      scene.background = new THREE.Color(0x0c213a);
    } else if (theme === "light") {
      scene.background = new THREE.Color(0xeef2f8);
    } else {
      scene.background = new THREE.Color(0x101318);
    }
  }

  function startLoop() {
    if (rafId) return;
    const tick = () => {
      if (!isOpen) {
        rafId = 0;
        return;
      }
      rafId = requestAnimationFrame(tick);
      controls?.update();
      renderer?.render(scene, camera);
    };
    rafId = requestAnimationFrame(tick);
  }

  // =========================================================================
  // 3D Mesh Import & Export (GLB / GLTF / OBJ / FBX / STL / PLY)
  // =========================================================================
  async function loadMeshBuffer({ buffer, ext, fileName, companionFiles = {} }) {
    const stem = String(fileName || "CustomProp").replace(/\.[^.]+$/, "");
    setError("");
    setStatus(`Importing ${fileName}...`);
    try {
      let loadedObj = null;
      if (ext === "glb" || ext === "gltf") {
        const gltf = await new Promise((resolve, reject) => gltfLoader.parse(buffer, "", resolve, reject));
        loadedObj = gltf.scene || gltf.scenes?.[0];
      } else if (ext === "obj") {
        const text = new TextDecoder().decode(buffer);
        const objLoader = new OBJLoader();
        const mtlEntry = Object.entries(companionFiles)[0];
        if (mtlEntry) {
          const mtlText = new TextDecoder().decode(base64ToArrayBuffer(mtlEntry[1]));
          const mtl = new MTLLoader().parse(mtlText, "");
          mtl.preload();
          objLoader.setMaterials(mtl);
        }
        loadedObj = objLoader.parse(text);
      } else if (ext === "fbx") {
        loadedObj = new FBXLoader().parse(buffer, "");
      } else if (ext === "stl") {
        const geom = new STLLoader().parse(buffer);
        loadedObj = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: 0xc2bcb2, roughness: 0.65, metalness: 0.1 }));
      } else if (ext === "ply") {
        const geom = new PLYLoader().parse(buffer);
        loadedObj = new THREE.Mesh(
          geom,
          new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: Boolean(geom.attributes.color),
            roughness: 0.65,
          })
        );
      } else {
        throw new Error(`Unsupported 3D format: .${ext}`);
      }
      if (!loadedObj) throw new Error("No 3D geometry found in file.");
      setActivePropModel(loadedObj, { name: stem.replace(/[_-]+/g, " "), sourceLabel: fileName });
      setStatus(`Imported "${fileName}" (${state.stats.triangles.toLocaleString()} tris).`);
    } catch (err) {
      setError(`Import failed: ${err?.message || err}`);
    }
  }

  async function importMeshFromDisk() {
    if (!api.propPickMesh) return;
    const res = await api.propPickMesh();
    if (!res || res.canceled) return;
    await loadMeshBuffer({
      buffer: base64ToArrayBuffer(res.base64),
      ext: res.ext,
      fileName: res.fileName,
      companionFiles: res.companionFiles || {},
    });
  }

  function buildExportClone({ scaleToUeCm = false } = {}) {
    propWrapper.updateMatrixWorld(true);
    const exportRoot = new THREE.Group();
    exportRoot.name = slugify(state.bpd.DisplayName || state.propName, "CustomProp");
    const clone = propWrapper.clone(true);
    // Ensure painted CanvasTextures are synced cleanly
    clone.traverse((o) => {
      if (o.isMesh && o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m.map) m.map.needsUpdate = true;
        }
      }
    });
    if (scaleToUeCm) {
      clone.scale.multiplyScalar(100);
    }
    exportRoot.add(clone);
    exportRoot.updateMatrixWorld(true);
    return exportRoot;
  }

  async function exportProp3d(format = "glb") {
    if (!propWrapper) return;
    setError("");
    setStatus(`Exporting .${format.toUpperCase()}...`);
    try {
      const slug = slugify(state.bpd.DisplayName || state.propName, "CustomProp");
      const root = buildExportClone({ scaleToUeCm: false });
      let base64 = "";
      let text = "";
      if (format === "glb") {
        const glb = await new Promise((resolve, reject) => {
          new GLTFExporter().parse(root, resolve, reject, { binary: true });
        });
        base64 = uint8ToBase64(new Uint8Array(glb));
      } else if (format === "obj") {
        text = new OBJExporter().parse(root);
      } else if (format === "stl") {
        const dv = new STLExporter().parse(root, { binary: true });
        base64 = uint8ToBase64(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
      }
      const res = await api.propExportMesh({
        defaultName: `${slug}.${format}`,
        format,
        base64,
        text,
      });
      if (!res?.canceled) {
        setStatus(`Exported ${slug}.${format} (${Math.round((res.bytes || 0) / 1024)} KB)`);
      }
    } catch (err) {
      setError(`3D export failed: ${err?.message || err}`);
    }
  }

  function capturePropIcon() {
    if (!renderer || !scene || !camera) return "";
    const prevBg = scene.background;
    const prevGrid = gridHelper.visible;
    const prevRef = scaleRefWrapper.visible;
    const prevRing = brushRing.visible;
    const prevCol = collisionOverlayGroup ? collisionOverlayGroup.visible : false;
    scene.background = null;
    gridHelper.visible = false;
    scaleRefWrapper.visible = false;
    brushRing.visible = false;
    if (collisionOverlayGroup) collisionOverlayGroup.visible = false;
    renderer.setClearAlpha(0);
    renderer.render(scene, camera);

    const src = renderer.domElement;
    const side = Math.min(src.width, src.height);
    const sx = Math.floor((src.width - side) / 2);
    const sy = Math.floor((src.height - side) / 2);
    const out = document.createElement("canvas");
    out.width = 512;
    out.height = 512;
    out.getContext("2d").drawImage(src, sx, sy, side, side, 0, 0, 512, 512);
    state.iconDataUrl = out.toDataURL("image/png");

    scene.background = prevBg;
    gridHelper.visible = prevGrid;
    scaleRefWrapper.visible = prevRef;
    brushRing.visible = prevRing;
    if (collisionOverlayGroup) collisionOverlayGroup.visible = prevCol;
    renderer.setClearAlpha(1);
    renderer.render(scene, camera);
    renderRightInspector();
    setStatus("Captured 512×512 transparent icon from viewport.");
    return state.iconDataUrl;
  }

  async function exportRuneSchemaPropMod({ runCook = false } = {}) {
    if (!propWrapper) return;
    state.busy = true;
    setError("");
    setStatus("Building UE 5.6.1 GLB + RuneSchema building piece package...");
    renderRightInspector();
    try {
      if (!state.iconDataUrl) capturePropIcon();
      const slug = slugify(state.bpd.InternalName || state.bpd.DisplayName || state.propName, "CustomProp");
      const rootCm = buildExportClone({ scaleToUeCm: true });
      const glbBuf = await new Promise((resolve, reject) => {
        new GLTFExporter().parse(rootCm, resolve, reject, { binary: true });
      });
      const glbBase64 = uint8ToBase64(new Uint8Array(glbBuf));

      // Extract painted canvas textures as standalone PNGs too for UE5 material flexibility
      const extraTextures = [];
      const mats = getMaterialsList();
      for (let i = 0; i < mats.length; i++) {
        const rec = paintCanvasMap.get(mats[i]);
        if (rec) {
          const pngUrl = rec.canvas.toDataURL("image/png");
          const b64 = pngUrl.replace(/^data:image\/png;base64,/, "");
          extraTextures.push({ fileName: `T_${slug}_Mat${i}_BaseColor.png`, base64: b64 });
        }
      }

      const buildingPieceData = {
        ...state.bpd,
        ...(state.bpd.extraFields || {}),
      };
      delete buildingPieceData.extraFields;

      const res = await api.exportRuneSchemaMod({
        modId: state.mod.modId,
        modName: state.mod.modName,
        version: state.mod.version,
        author: state.mod.author,
        pageIndex: Number(state.mod.pageIndex),
        collectionName: state.mod.collection,
        unlockByDefault: Boolean(state.mod.unlockByDefault),
        packageZip: Boolean(state.mod.packageZip),
        installToRuneSchema: Boolean(state.mod.installToRuneSchema),
        curseforge: state.mod.curseforge ? { ...state.mod.curseforge } : null,
        pieces: [
          {
            slug,
            pieceMode: state.pieceMode,
            displayName: state.bpd.DisplayName || state.propName,
            collection: state.mod.collection,
            pageIndex: Number(state.mod.pageIndex),
            unlockByDefault: Boolean(state.mod.unlockByDefault),
            glbBase64,
            iconDataUrl: state.iconDataUrl,
            textures: extraTextures,
            buildingPieceData,
            stationConfig: { ...state.stationConfig },
            collisionConfig: {
              mode: state.collision.mode,
              profileName: state.collision.profileName,
              hullCount: Number(state.collision.hullCount) || 8,
              maxHullVerts: Number(state.collision.maxHullVerts) || 16,
              hullPrecision: Number(state.collision.hullPrecision) || 100000,
              primitives: JSON.parse(JSON.stringify(state.collision.primitives || [])),
            },
            recipes: state.pieceMode === "crafting_station" || state.pieceMode === "processing_station" ? state.recipes : [],
            stats: state.stats,
          },
        ],
      });

      if (res?.canceled) {
        state.busy = false;
        setStatus("Export cancelled.");
        renderRightInspector();
        return;
      }

      let msg = `Exported RuneSchema mod "${res.modId}" (${res.fileCount} files`;
      if (res.recipeCount) msg += `, ${res.recipeCount} recipe${res.recipeCount === 1 ? "" : "s"}`;
      msg += `)`;
      if (res.zipPath) msg += ` + ZIP`;
      if (res.installedToRuneSchema) msg += ` + installed to RuneSchema/Mods`;

      const targetProj = state.selectedUproject || state.ue5Env?.selectedProject?.uprojectPath || "";
      if (runCook && api.runUe5Cook && state.ue5Env?.selectedEngine && targetProj) {
        setStatus(`${msg}. Running UE 5.6 author → cook → retoc pack...`);
        renderRightInspector();
        const cookRes = await api.runUe5Cook({
          modOutputDir: res.outputDir,
          modId: res.modId,
          uprojectPath: targetProj,
          retocPath: state.ue5Env?.retocPath || "",
        });
        msg += ` · ${cookRes?.message || `Cooked ${cookRes?.copiedPaks?.length || 0} pak(s)`}`;
      }

      setStatus(msg);
      api.revealInExplorer?.(res.zipPath || res.outputDir);
    } catch (err) {
      setError(`RuneSchema export failed: ${err?.message || err}`);
    } finally {
      state.busy = false;
      renderRightInspector();
    }
  }

  let currentPropProjectPath = "";

  async function savePropProject({ saveAs = false } = {}) {
    if (!propWrapper || !api.propSaveProject) return false;
    setError("");
    setStatus("Saving Prop Builder project...");
    try {
      const rootMeters = buildExportClone({ scaleToUeCm: false });
      const glbBuf = await new Promise((resolve, reject) => {
        new GLTFExporter().parse(rootMeters, resolve, reject, { binary: true });
      });
      const slug = slugify(state.bpd.InternalName || state.bpd.DisplayName || state.propName, "CustomProp");
      const doc = {
        schema: "RSDWBaseBuilder.PropProject.v1",
        savedAtUtc: new Date().toISOString(),
        propName: state.propName,
        sourceLabel: state.sourceLabel,
        pieceMode: state.pieceMode,
        glbBase64: uint8ToBase64(new Uint8Array(glbBuf)),
        iconDataUrl: state.iconDataUrl,
        mod: { ...state.mod },
        bpd: JSON.parse(JSON.stringify(state.bpd)),
        stationConfig: JSON.parse(JSON.stringify(state.stationConfig)),
        collision: JSON.parse(JSON.stringify(state.collision)),
        recipes: JSON.parse(JSON.stringify(state.recipes || [])),
      };
      const res = await api.propSaveProject({
        defaultName: `${slug}.rsdwprop.json`,
        filePath: saveAs ? "" : currentPropProjectPath,
        data: doc,
      });
      if (!res || res.canceled) return false;
      currentPropProjectPath = res.filePath;
      setStatus(`Saved prop project: ${res.filePath.split(/[\\/]/).pop()} (${Math.round((res.bytes || 0) / 1024)} KB)`);
      return true;
    } catch (err) {
      setError(`Save prop failed: ${err?.message || err}`);
      return false;
    }
  }

  async function openPropProjectDocument(doc, { filePath = "" } = {}) {
    if (!doc || doc.schema !== "RSDWBaseBuilder.PropProject.v1") {
      throw new Error("Invalid Prop Builder project file.");
    }
    if (!initialized3d) openPropBuilder();
    if (doc.glbBase64) {
      await loadMeshBuffer({
        buffer: base64ToArrayBuffer(doc.glbBase64),
        ext: "glb",
        fileName: `${doc.propName || "Prop"}.glb`,
      });
    }
    if (doc.pieceMode) state.pieceMode = doc.pieceMode;
    if (doc.iconDataUrl) state.iconDataUrl = doc.iconDataUrl;
    if (doc.mod) Object.assign(state.mod, doc.mod);
    if (doc.bpd) Object.assign(state.bpd, doc.bpd);
    if (doc.stationConfig) Object.assign(state.stationConfig, doc.stationConfig);
    if (doc.collision) Object.assign(state.collision, doc.collision);
    if (Array.isArray(doc.recipes)) state.recipes = doc.recipes;
    currentPropProjectPath = filePath || "";
    rebuildCollisionOverlay();
    renderLeftToolBody();
    renderRightInspector();
    setStatus(`Loaded prop project: ${doc.propName || "Custom Prop"}`);
    return true;
  }

  async function openPropProjectFromDisk() {
    if (!api.propOpenProject) return false;
    setError("");
    try {
      const res = await api.propOpenProject();
      if (!res || res.canceled || !res.data) return false;
      return await openPropProjectDocument(res.data, { filePath: res.filePath });
    } catch (err) {
      setError(`Open prop failed: ${err?.message || err}`);
      return false;
    }
  }

  // =========================================================================
  // Live .usmap Schema & UE5 Environment Hydration
  // =========================================================================
  async function loadUsmapAndUe5() {
    try {
      state.usmapSchema = await api.getUsmapSchema?.();
    } catch {}
    try {
      state.ue5Env = await api.detectUe5?.();
    } catch {}
    renderRightInspector();
  }

  function setStatus(msg) {
    state.statusMsg = msg;
    const el = rootEl.querySelector("#pb-status-msg");
    if (el) el.textContent = msg;
  }

  function setError(msg) {
    state.errorMsg = msg;
    const el = rootEl.querySelector("#pb-error-msg");
    if (el) {
      el.textContent = msg;
      el.hidden = !msg;
    }
  }

  // =========================================================================
  // UI Shell Rendering (Matches Unified Matte Dark / Light / Glass / Architect)
  // =========================================================================
  function renderShell() {
    rootEl.innerHTML = `
      <header class="pb-topbar">
        <div class="pb-topbar__left">
          <details class="rsdw-home-more pb-project-menu">
            <summary class="rsdw-btn rsdw-btn--sm">File &#9662;</summary>
            <div class="rsdw-home-more__menu">
              <button type="button" id="pb-proj-open">Open Prop Project (.rsdwprop.json)...</button>
              <button type="button" id="pb-proj-save">Save Prop Project (Ctrl+S)</button>
              <button type="button" id="pb-proj-save-as">Save Prop Project As...</button>
              <div class="pb-menu-sep"></div>
              <button type="button" id="pb-import-mesh">Import 3D Mesh (.glb / .obj / .fbx / .stl / .ply)...</button>
              <button type="button" id="pb-import-template">Carve Builder's Resource Template (Smooth Gray)...</button>
              <button type="button" id="pb-import-catalog">Import from Builder Kit...</button>
              <div class="pb-menu-sep"></div>
              <button type="button" id="pb-reset-starter">New Starter Prop</button>
            </div>
          </details>
          <button type="button" id="pb-templates-top" class="rsdw-btn rsdw-btn--sm" title="Load a smooth-gray Builder's Resource piece to carve &amp; customize">Templates</button>
          <div class="pb-history-grp" role="group" aria-label="Undo and Redo">
            <button type="button" id="pb-undo-btn" class="rsdw-btn rsdw-btn--sm pb-icon-btn" title="Undo (Ctrl+Z)" disabled>&#8630; Undo</button>
            <button type="button" id="pb-redo-btn" class="rsdw-btn rsdw-btn--sm pb-icon-btn" title="Redo (Ctrl+Y)" disabled>&#8631;</button>
          </div>
        </div>
        <div class="pb-topbar__center">
          <div class="pb-mode-seg" role="group" aria-label="Prop Studio Interaction Mode">
            <button type="button" data-pb-mode="orbit" aria-pressed="true">Orbit</button>
            <button type="button" data-pb-mode="paint" aria-pressed="false">Paint</button>
            <button type="button" data-pb-mode="sculpt" aria-pressed="false">Sculpt</button>
            <button type="button" data-pb-mode="collision" aria-pressed="false">Collision</button>
          </div>
          <span id="pb-metrics-hud" class="pb-metrics-hud">0 × 0 × 0 cm</span>
        </div>
        <div class="pb-topbar__right">
          <button type="button" id="pb-col-vis-top" class="rsdw-btn rsdw-btn--sm" title="Toggle 3D Collision Wireframe Overlay" aria-pressed="false">Col View</button>
          <details class="rsdw-home-more pb-export-menu">
            <summary class="rsdw-btn rsdw-btn--sm">Export &#9662;</summary>
            <div class="rsdw-home-more__menu">
              <button type="button" id="pb-capture-icon-top">Capture 512px Icon from Viewport</button>
              <div class="pb-menu-sep"></div>
              <button type="button" data-pb-export="glb">Export Combined .GLB (PBR + Paint)</button>
              <button type="button" data-pb-export="obj">Export Wavefront .OBJ</button>
              <button type="button" data-pb-export="stl">Export Binary .STL</button>
            </div>
          </details>
          <button type="button" id="pb-export-rs-top" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Export Mod</button>
        </div>
      </header>

      <div class="pb-workspace">
        <aside class="pb-panel pb-panel--left" aria-label="Prop Tools">
          <div class="pb-tabs">
            <button type="button" data-pb-tab="transform" class="is-active">Scale</button>
            <button type="button" data-pb-tab="paint">Paint</button>
            <button type="button" data-pb-tab="warp">Sculpt</button>
            <button type="button" data-pb-tab="collision">Collision</button>
          </div>
          <div id="pb-left-body" class="pb-panel__body"></div>
        </aside>

        <section class="pb-stage-wrap">
          <div id="pb-viewport" class="pb-viewport"></div>
          <div id="pb-status-bar" class="pb-status-bar">
            <span id="pb-status-msg">Drop a .glb / .obj / .fbx / .stl / .ply mesh here or edit the starter prop.</span>
            <span id="pb-error-msg" class="pb-error-inline" hidden></span>
          </div>
        </section>

        <aside class="pb-panel pb-panel--right" aria-label="Dragonwilds Building Piece & RuneSchema Inspector">
          <div class="pb-panel__head">
            <strong>Building Piece &amp; RuneSchema</strong>
            <button type="button" id="pb-refresh-usmap" class="rsdw-btn rsdw-btn--sm" title="Reload latest .usmap schema">↻ .usmap</button>
          </div>
          <div id="pb-right-body" class="pb-panel__body"></div>
        </aside>
      </div>

      <div id="pb-catalog-picker" class="rsdw-modal-backdrop" hidden>
        <section class="rsdw-modal" style="max-width:650px;" role="dialog" aria-modal="true" aria-label="Import from Builder Catalog">
          <header class="rsdw-modal__header">
            <div>
              <p class="rsdw-modal__eyebrow">Carve &amp; Customize Dragonwilds Assets</p>
              <h2 class="rsdw-modal__title">Import Piece or Smooth-Gray Template</h2>
            </div>
            <button type="button" id="pb-picker-close" class="rsdw-modal__close">&times;</button>
          </header>
          <div class="rsdw-modal__body">
            <div class="rsdw-btn-row" style="margin-bottom:8px;">
              <button type="button" id="pb-picker-tab-br" class="rsdw-chip is-active">Builder's Resource (Smooth Gray)</button>
              <button type="button" id="pb-picker-tab-all" class="rsdw-chip">All Builder Kits</button>
            </div>
            <input id="pb-picker-search" type="search" class="rsdw-scanner-search" placeholder="Search walls, foundations, roofs, domes, stairs, arches..." style="width:100%;margin-bottom:8px;" />
            <div id="pb-picker-list" class="pb-picker-list"></div>
          </div>
        </section>
      </div>
    `;

    rootEl.querySelector("#pb-import-mesh")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      importMeshFromDisk();
    });
    rootEl.querySelector("#pb-undo-btn")?.addEventListener("click", () => undoPropAction());
    rootEl.querySelector("#pb-redo-btn")?.addEventListener("click", () => redoPropAction());
    rootEl.querySelector("#pb-col-vis-top")?.addEventListener("click", (e) => {
      state.collision.showOverlay = !state.collision.showOverlay;
      e.currentTarget.setAttribute("aria-pressed", String(state.collision.showOverlay));
      e.currentTarget.classList.toggle("is-active", state.collision.showOverlay);
      rebuildCollisionOverlay();
    });
    rootEl.querySelector("#pb-proj-open")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      openPropProjectFromDisk();
    });
    rootEl.querySelector("#pb-proj-save")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      savePropProject({ saveAs: false });
    });
    rootEl.querySelector("#pb-proj-save-as")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      savePropProject({ saveAs: true });
    });
    rootEl.querySelector("#pb-reset-starter")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      currentPropProjectPath = "";
      setActivePropModel(buildStarterProp(), { name: "Rune Pedestal", sourceLabel: "Starter Prop" });
      setStatus("Loaded starter Rune Pedestal prop.");
    });
    rootEl.querySelector("#pb-capture-icon-top")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-export-menu");
      if (d) d.open = false;
      capturePropIcon();
    });
    rootEl.querySelector("#pb-export-rs-top")?.addEventListener("click", () => exportRuneSchemaPropMod({ runCook: false }));
    rootEl.querySelector("#pb-refresh-usmap")?.addEventListener("click", async () => {
      setStatus("Refreshing live .usmap schema...");
      await loadUsmapAndUe5();
      setStatus(`Synced .usmap schema (${state.usmapSchema?.buildingPieceFields?.length || 0} BuildingPieceData fields).`);
    });

    for (const btn of rootEl.querySelectorAll("[data-pb-export]")) {
      btn.addEventListener("click", () => {
        const det = btn.closest("details");
        if (det) det.open = false;
        exportProp3d(btn.dataset.pbExport);
      });
    }

    for (const btn of rootEl.querySelectorAll("[data-pb-mode]")) {
      btn.addEventListener("click", () => {
        const m = btn.dataset.pbMode;
        setInteractionMode(m);
        if (m === "collision") {
          state.toolTab = "collision";
          for (const t of rootEl.querySelectorAll("[data-pb-tab]")) t.classList.toggle("is-active", t.dataset.pbTab === "collision");
          rebuildCollisionOverlay();
          renderLeftToolBody();
        }
      });
    }

    for (const tab of rootEl.querySelectorAll("[data-pb-tab]")) {
      tab.addEventListener("click", () => {
        state.toolTab = tab.dataset.pbTab;
        for (const t of rootEl.querySelectorAll("[data-pb-tab]")) t.classList.toggle("is-active", t === tab);
        if (state.toolTab === "paint") setInteractionMode("paint");
        else if (state.toolTab === "warp") setInteractionMode("sculpt");
        else if (state.toolTab === "collision") setInteractionMode("collision");
        else setInteractionMode("orbit");
        rebuildCollisionOverlay();
        renderLeftToolBody();
      });
    }

    // Builder Catalog & Smooth-Gray Builder's Resource Template Picker modal
    const picker = rootEl.querySelector("#pb-catalog-picker");
    const pickerSearch = rootEl.querySelector("#pb-picker-search");
    const pickerList = rootEl.querySelector("#pb-picker-list");
    const tabBr = rootEl.querySelector("#pb-picker-tab-br");
    const tabAll = rootEl.querySelector("#pb-picker-tab-all");
    let pickerScope = "br"; // "br" | "all"

    const syncPickerTabs = () => {
      tabBr?.classList.toggle("is-active", pickerScope === "br");
      tabAll?.classList.toggle("is-active", pickerScope === "all");
    };

    const renderPicker = () => {
      syncPickerTabs();
      const q = (pickerSearch?.value || "").trim().toLowerCase();
      const allTargets = bridge.getCatalog?.()?.targets || [];
      const brTargets = allTargets.filter(
        (t) =>
          String(t.mod_kit_id || "").toLowerCase() === "builders-resource-smoothgray" ||
          String(t.catalog_path || "").toLowerCase().includes("builder's resource")
      );
      if (pickerScope === "br" && !brTargets.length) {
        pickerList.innerHTML = `
          <div class="rsdw-card" style="text-align:left;">
            <strong>Optional Support Pak Not Installed Yet</strong>
            <p class="rsdw-muted" style="margin:6px 0 10px;font-size:0.8rem;">
              Install the <strong>Builder's Resource — Smooth Gray Architectural Kit</strong> (257 clean clay-gray walls, foundations, roofs, domes, arches &amp; stairs, 4.7 MB) to start carving new Dragonwilds pieces at exact game scale.
            </p>
            <div class="rsdw-btn-row">
              <button type="button" id="pb-install-br-pak" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Download &amp; Install Builder's Resource (4.7 MB)</button>
              <button type="button" id="pb-switch-all-kits" class="rsdw-btn rsdw-btn--sm">Browse All Installed Kits</button>
            </div>
          </div>
        `;
        pickerList.querySelector("#pb-switch-all-kits")?.addEventListener("click", () => {
          pickerScope = "all";
          renderPicker();
        });
        pickerList.querySelector("#pb-install-br-pak")?.addEventListener("click", async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = "Downloading & Installing...";
          try {
            const res = await api.installSupportPack("builders-resource-smoothgray");
            await bridge.reloadModCatalog?.({ notify: false });
            setStatus(`Installed ${res.name} (${res.pieceCount} smooth-gray templates ready to carve).`);
            renderPicker();
          } catch (err) {
            btn.disabled = false;
            btn.textContent = "Retry Download & Install";
            setStatus(`Support pack install failed: ${err?.message || err}`, true);
          }
        });
        return;
      }

      const pool = pickerScope === "br" ? brTargets : allTargets;
      const targets = pool
        .filter((t) => !q || `${t.display_name} ${t.asset_stem || ""} ${t.catalog_path} ${t.mod_kit_name || ""}`.toLowerCase().includes(q))
        .slice(0, 60);
      pickerList.innerHTML = targets
        .map(
          (t) => `<button type="button" class="pb-picker-row" data-pick-target="${esc(t.target_id)}">
            <strong>${esc(t.display_name)}</strong>
            <span class="rsdw-muted">${esc(t.is_modded ? (t.catalog_path.split("/").slice(-1)[0] || t.mod_kit_name || "Custom") : t.catalog_path)}</span>
          </button>`
        )
        .join("") || `<div class="rsdw-muted" style="padding:10px;">No matching templates found.</div>`;
      for (const row of pickerList.querySelectorAll("[data-pick-target]")) {
        row.addEventListener("click", async () => {
          picker.hidden = true;
          const res = await bridge.cloneTargetVisual?.(row.dataset.pickTarget);
          if (res?.object) {
            const cleanTitle = String(res.target.display_name || "Custom Piece").replace(/\s*\(Smooth Gray\)$/i, "");
            setActivePropModel(res.object, {
              name: cleanTitle,
              sourceLabel: pickerScope === "br" ? "Builder's Resource Template" : res.target.is_modded ? `Mod: ${res.target.mod_kit_name}` : "Builder Catalog",
            });
            setStatus(`Loaded "${cleanTitle}" template — ready to sculpt, paint, add collision & export.`);
          }
        });
      }
    };

    const openPicker = (scope = "all") => {
      pickerScope = scope;
      picker.hidden = false;
      renderPicker();
      pickerSearch?.focus();
    };
    window.__RSDW_PROP_BUILDER_OPEN_TEMPLATES__ = () => openPicker("br");

    tabBr?.addEventListener("click", () => { pickerScope = "br"; renderPicker(); });
    tabAll?.addEventListener("click", () => { pickerScope = "all"; renderPicker(); });
    rootEl.querySelector("#pb-templates-top")?.addEventListener("click", () => openPicker("br"));
    rootEl.querySelector("#pb-import-template")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      openPicker("br");
    });
    rootEl.querySelector("#pb-import-catalog")?.addEventListener("click", () => {
      const d = rootEl.querySelector(".pb-project-menu");
      if (d) d.open = false;
      openPicker("all");
    });
    rootEl.querySelector("#pb-picker-close")?.addEventListener("click", () => (picker.hidden = true));
    pickerSearch?.addEventListener("input", renderPicker);
  }

  function setInteractionMode(mode) {
    state.activeMode = mode;
    for (const b of rootEl.querySelectorAll("[data-pb-mode]")) {
      b.setAttribute("aria-pressed", String(b.dataset.pbMode === mode));
    }
    if (brushRing && (mode === "orbit" || mode === "collision")) brushRing.visible = false;
    const dom = renderer?.domElement;
    if (dom) {
      dom.style.cursor = mode === "orbit" ? "grab" : mode === "collision" ? "pointer" : "crosshair";
    }
    rebuildCollisionOverlay();
  }

  function renderLeftToolBody() {
    const body = rootEl.querySelector("#pb-left-body");
    if (!body) return;

    if (state.toolTab === "collision") {
      const col = state.collision;
      const selPrim = col.primitives.find((p) => p.id === col.selectedPrimId) || col.primitives[0] || null;
      if (selPrim && !col.selectedPrimId) col.selectedPrimId = selPrim.id;

      body.innerHTML = `
        <div class="pb-section">
          <div class="pb-section__title">Collision Strategy (UE 5.6 BodySetup)</div>
          <label class="pb-field">
            <span>Collision Mode</span>
            <select id="pb-col-mode">
              <option value="convex_close" ${col.mode === "convex_close" ? "selected" : ""}>Auto Convex Hull (Close Profile)</option>
              <option value="custom" ${col.mode === "custom" ? "selected" : ""}>Custom Editable Cubes / Shapes</option>
              <option value="complex_exact" ${col.mode === "complex_exact" ? "selected" : ""}>Exact Mesh Profile (Complex as Simple)</option>
              <option value="simple_box" ${col.mode === "simple_box" ? "selected" : ""}>Tight Single Fitted Cube</option>
              <option value="none" ${col.mode === "none" ? "selected" : ""}>No Collision (Pass-Through)</option>
            </select>
          </label>
          <label class="pb-field">
            <span>UE5 Collision Profile</span>
            <select id="pb-col-profile">
              <option value="BlockAllDynamic" ${col.profileName === "BlockAllDynamic" ? "selected" : ""}>BlockAllDynamic (Standard Building)</option>
              <option value="BlockAll" ${col.profileName === "BlockAll" ? "selected" : ""}>BlockAll (Static World Solid)</option>
              <option value="OverlapAllDynamic" ${col.profileName === "OverlapAllDynamic" ? "selected" : ""}>OverlapAllDynamic (Trigger / Walk-Through)</option>
              <option value="NoCollision" ${col.profileName === "NoCollision" ? "selected" : ""}>NoCollision</option>
            </select>
          </label>
          <label class="pb-check">
            <input id="pb-col-overlay-chk" type="checkbox" ${col.showOverlay ? "checked" : ""} />
            Keep collision wireframe visible across tabs
          </label>
        </div>

        ${
          col.mode === "convex_close"
            ? `<div class="pb-section">
                 <div class="pb-section__title">Close Profile Convex Decomposition</div>
                 <label class="pb-field">
                   <span>Hull Count (${col.hullCount} hulls — tighter profile)</span>
                   <input id="pb-col-hulls" type="range" min="1" max="24" step="1" value="${col.hullCount}" />
                 </label>
                 <label class="pb-field">
                   <span>Max Vertices per Hull (${col.maxHullVerts})</span>
                   <input id="pb-col-verts" type="range" min="8" max="32" step="2" value="${col.maxHullVerts}" />
                 </label>
                 <button type="button" id="pb-col-convert-cubes" class="rsdw-btn rsdw-btn--sm" style="margin-top:4px;">Convert to Editable Close-Profile Cubes</button>
               </div>`
            : ""
        }

        ${
          col.mode === "custom"
            ? `<div class="pb-section">
                 <div class="pb-section__title">Add &amp; Auto-Fit Collision Shapes (${col.primitives.length})</div>
                 <div class="pb-btn-grid">
                   <button type="button" id="pb-col-add-box" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">+ Cube</button>
                   <button type="button" id="pb-col-add-sphere" class="rsdw-btn rsdw-btn--sm">+ Sphere</button>
                   <button type="button" id="pb-col-add-capsule" class="rsdw-btn rsdw-btn--sm">+ Capsule</button>
                 </div>
                 <div class="pb-btn-row" style="margin-top:6px;">
                   <button type="button" id="pb-col-fit-one" class="rsdw-btn rsdw-btn--sm">Fit 1 Cube</button>
                   <button type="button" id="pb-col-fit-profile" class="rsdw-btn rsdw-btn--sm">Auto Close Profile</button>
                 </div>
                 <label class="pb-field" style="margin-top:6px;">
                   <span>Close-Profile Vertical Slices (${col.autoSlices})</span>
                   <input id="pb-col-slices" type="range" min="2" max="8" step="1" value="${col.autoSlices}" />
                 </label>
                 <div class="pb-col-list">
                   ${
                     col.primitives.length
                       ? col.primitives
                           .map(
                             (p) => `<button type="button" class="pb-col-item ${p.id === selPrim?.id ? "is-active" : ""}" data-pb-col-sel="${esc(p.id)}">
                               <span>${p.type === "sphere" ? "●" : p.type === "capsule" ? "⬭" : "■"} ${esc(p.name)}</span>
                               <span class="rsdw-muted">${p.type === "sphere" ? `r${p.radius}` : p.type === "capsule" ? `r${p.radius}×${p.length}` : `${p.sx}×${p.sy}×${p.sz}`}</span>
                             </button>`
                           )
                           .join("")
                       : `<div class="rsdw-muted" style="font-size:0.72rem;padding:6px;">No collision shapes yet. Click <strong>+ Cube</strong> or <strong>Auto Close Profile</strong>.</div>`
                   }
                 </div>
               </div>

               ${
                 selPrim
                   ? `<div class="pb-section">
                        <div class="pb-section__title">Edit Selected Shape (Click &amp; Drag in 3D · Shift = Up/Down)</div>
                        <div class="pb-grid2">
                          <label class="pb-field"><span>Name</span><input id="pb-col-name" type="text" value="${esc(selPrim.name)}" /></label>
                          <label class="pb-field">
                            <span>Shape Type</span>
                            <select id="pb-col-type">
                              <option value="box" ${selPrim.type === "box" ? "selected" : ""}>Cube (Box)</option>
                              <option value="sphere" ${selPrim.type === "sphere" ? "selected" : ""}>Sphere</option>
                              <option value="capsule" ${selPrim.type === "capsule" ? "selected" : ""}>Capsule</option>
                            </select>
                          </label>
                        </div>
                        <div class="pb-grid3">
                          <label class="pb-field"><span>Center X (cm)</span><input id="pb-col-cx" type="number" step="5" value="${selPrim.cx}" /></label>
                          <label class="pb-field"><span>Center Y (cm)</span><input id="pb-col-cy" type="number" step="5" value="${selPrim.cy}" /></label>
                          <label class="pb-field"><span>Center Z (cm)</span><input id="pb-col-cz" type="number" step="5" value="${selPrim.cz}" /></label>
                        </div>
                        ${
                          selPrim.type === "box"
                            ? `<div class="pb-grid3">
                                 <label class="pb-field"><span>Size X (cm)</span><input id="pb-col-sx" type="number" min="2" step="5" value="${selPrim.sx}" /></label>
                                 <label class="pb-field"><span>Size Y (cm)</span><input id="pb-col-sy" type="number" min="2" step="5" value="${selPrim.sy}" /></label>
                                 <label class="pb-field"><span>Size Z (cm)</span><input id="pb-col-sz" type="number" min="2" step="5" value="${selPrim.sz}" /></label>
                               </div>`
                            : selPrim.type === "sphere"
                            ? `<label class="pb-field"><span>Radius (cm)</span><input id="pb-col-rad" type="number" min="2" step="5" value="${selPrim.radius}" /></label>`
                            : `<div class="pb-grid2">
                                 <label class="pb-field"><span>Radius (cm)</span><input id="pb-col-rad" type="number" min="2" step="5" value="${selPrim.radius}" /></label>
                                 <label class="pb-field"><span>Half-Length (cm)</span><input id="pb-col-len" type="number" min="2" step="5" value="${selPrim.length}" /></label>
                               </div>`
                        }
                        ${
                          selPrim.type !== "sphere"
                            ? `<div class="pb-grid3">
                                 <label class="pb-field"><span>Rot X (°)</span><input id="pb-col-rx" type="number" step="5" value="${selPrim.rx || 0}" /></label>
                                 <label class="pb-field"><span>Rot Y (°)</span><input id="pb-col-ry" type="number" step="5" value="${selPrim.ry || 0}" /></label>
                                 <label class="pb-field"><span>Rot Z (°)</span><input id="pb-col-rz" type="number" step="5" value="${selPrim.rz || 0}" /></label>
                               </div>`
                            : ""
                        }
                        <div class="pb-btn-grid" style="margin-top:6px;">
                          <button type="button" id="pb-col-dup" class="rsdw-btn rsdw-btn--sm">Duplicate</button>
                          <button type="button" id="pb-col-mirror" class="rsdw-btn rsdw-btn--sm">Mirror X</button>
                          <button type="button" id="pb-col-del" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger">Delete</button>
                        </div>
                      </div>`
                   : ""
               }`
            : ""
        }
      `;

      body.querySelector("#pb-col-mode")?.addEventListener("change", (e) => {
        pushUnifiedUndo("Change Collision Mode", "state");
        col.mode = e.target.value;
        if (col.mode === "none") col.profileName = "NoCollision";
        else if (col.profileName === "NoCollision") col.profileName = "BlockAllDynamic";
        if (col.mode === "custom" && col.primitives.length === 0) {
          col.primitives = generateCloseProfileCubes(col.autoSlices);
          col.selectedPrimId = col.primitives[0]?.id || "";
        }
        rebuildCollisionOverlay();
        renderLeftToolBody();
      });
      body.querySelector("#pb-col-profile")?.addEventListener("change", (e) => {
        pushUnifiedUndo("Change Collision Profile", "state");
        col.profileName = e.target.value;
      });
      body.querySelector("#pb-col-overlay-chk")?.addEventListener("change", (e) => {
        col.showOverlay = e.target.checked;
        const topBtn = rootEl.querySelector("#pb-col-vis-top");
        if (topBtn) {
          topBtn.setAttribute("aria-pressed", String(col.showOverlay));
          topBtn.classList.toggle("is-active", col.showOverlay);
        }
        rebuildCollisionOverlay();
      });
      body.querySelector("#pb-col-hulls")?.addEventListener("input", (e) => {
        col.hullCount = Number(e.target.value);
        e.target.previousElementSibling.textContent = `Hull Count (${col.hullCount} hulls — tighter profile)`;
        rebuildCollisionOverlay();
      });
      body.querySelector("#pb-col-verts")?.addEventListener("input", (e) => {
        col.maxHullVerts = Number(e.target.value);
        e.target.previousElementSibling.textContent = `Max Vertices per Hull (${col.maxHullVerts})`;
      });
      body.querySelector("#pb-col-convert-cubes")?.addEventListener("click", () => {
        pushUnifiedUndo("Generate Editable Close-Profile Cubes", "state");
        col.mode = "custom";
        col.primitives = generateCloseProfileCubes(col.autoSlices);
        col.selectedPrimId = col.primitives[0]?.id || "";
        rebuildCollisionOverlay();
        renderLeftToolBody();
        setStatus(`Generated ${col.primitives.length} close-profile collision cubes (Ctrl+Z to undo).`);
      });
      body.querySelector("#pb-col-add-box")?.addEventListener("click", () => {
        pushUnifiedUndo("Add Collision Cube", "state");
        const p = makeCollisionPrim("box");
        col.primitives.push(p);
        col.selectedPrimId = p.id;
        rebuildCollisionOverlay();
        renderLeftToolBody();
      });
      body.querySelector("#pb-col-add-sphere")?.addEventListener("click", () => {
        pushUnifiedUndo("Add Collision Sphere", "state");
        const p = makeCollisionPrim("sphere");
        col.primitives.push(p);
        col.selectedPrimId = p.id;
        rebuildCollisionOverlay();
        renderLeftToolBody();
      });
      body.querySelector("#pb-col-add-capsule")?.addEventListener("click", () => {
        pushUnifiedUndo("Add Collision Capsule", "state");
        const p = makeCollisionPrim("capsule");
        col.primitives.push(p);
        col.selectedPrimId = p.id;
        rebuildCollisionOverlay();
        renderLeftToolBody();
      });
      body.querySelector("#pb-col-fit-one")?.addEventListener("click", () => {
        pushUnifiedUndo("Fit Single Collision Cube", "state");
        const p = makeCollisionPrim("box", { name: "Fitted Cube" });
        col.primitives = [p];
        col.selectedPrimId = p.id;
        rebuildCollisionOverlay();
        renderLeftToolBody();
        setStatus("Fitted 1 tight collision cube to mesh bounds.");
      });
      body.querySelector("#pb-col-fit-profile")?.addEventListener("click", () => {
        pushUnifiedUndo("Auto Close-Profile Cubes", "state");
        col.primitives = generateCloseProfileCubes(col.autoSlices);
        col.selectedPrimId = col.primitives[0]?.id || "";
        rebuildCollisionOverlay();
        renderLeftToolBody();
        setStatus(`Auto-fitted ${col.primitives.length} close-profile cubes.`);
      });
      body.querySelector("#pb-col-slices")?.addEventListener("input", (e) => {
        col.autoSlices = Number(e.target.value);
        e.target.previousElementSibling.textContent = `Close-Profile Vertical Slices (${col.autoSlices})`;
      });
      for (const item of body.querySelectorAll("[data-pb-col-sel]")) {
        item.addEventListener("click", () => {
          col.selectedPrimId = item.dataset.pbColSel;
          rebuildCollisionOverlay();
          renderLeftToolBody();
        });
      }

      if (selPrim) {
        body.querySelector("#pb-col-name")?.addEventListener("change", (e) => {
          pushUnifiedUndo("Rename Collision Shape", "state");
          selPrim.name = e.target.value.trim() || selPrim.name;
          renderLeftToolBody();
        });
        body.querySelector("#pb-col-type")?.addEventListener("change", (e) => {
          pushUnifiedUndo("Change Collision Shape Type", "state");
          const nextType = e.target.value;
          selPrim.type = nextType;
          if (nextType === "sphere" && !selPrim.radius) selPrim.radius = Math.round(Math.min(selPrim.sx || 60, selPrim.sy || 60, selPrim.sz || 60) / 2);
          if (nextType === "capsule") {
            selPrim.radius = selPrim.radius || Math.round(Math.min(selPrim.sx || 60, selPrim.sy || 60) / 2);
            selPrim.length = selPrim.length || Math.max(10, Math.round((selPrim.sz || 100) - selPrim.radius * 2));
          }
          if (nextType === "box") {
            selPrim.sx = selPrim.sx || (selPrim.radius || 30) * 2;
            selPrim.sy = selPrim.sy || (selPrim.radius || 30) * 2;
            selPrim.sz = selPrim.sz || (selPrim.length || 60) + (selPrim.radius || 30) * 2;
          }
          rebuildCollisionOverlay();
          renderLeftToolBody();
        });
        const bindNum = (id, key, minVal = -99999) => {
          const inp = body.querySelector(id);
          if (!inp) return;
          inp.addEventListener("focus", () => {
            inp.dataset.undoArmed = "1";
          });
          inp.addEventListener("input", () => {
            if (inp.dataset.undoArmed === "1") {
              pushUnifiedUndo(`Edit ${selPrim.name}`, "state");
              inp.dataset.undoArmed = "0";
            }
            selPrim[key] = Math.max(minVal, Number(inp.value) || 0);
            rebuildCollisionOverlay();
          });
        };
        bindNum("#pb-col-cx", "cx");
        bindNum("#pb-col-cy", "cy");
        bindNum("#pb-col-cz", "cz");
        bindNum("#pb-col-sx", "sx", 2);
        bindNum("#pb-col-sy", "sy", 2);
        bindNum("#pb-col-sz", "sz", 2);
        bindNum("#pb-col-rad", "radius", 2);
        bindNum("#pb-col-len", "length", 2);
        bindNum("#pb-col-rx", "rx");
        bindNum("#pb-col-ry", "ry");
        bindNum("#pb-col-rz", "rz");

        body.querySelector("#pb-col-dup")?.addEventListener("click", () => {
          pushUnifiedUndo(`Duplicate ${selPrim.name}`, "state");
          const copy = { ...selPrim, id: `col_${Date.now().toString(36)}_${nextColPrimUid++}`, name: `${selPrim.name} Copy`, cx: selPrim.cx + 20 };
          col.primitives.push(copy);
          col.selectedPrimId = copy.id;
          rebuildCollisionOverlay();
          renderLeftToolBody();
        });
        body.querySelector("#pb-col-mirror")?.addEventListener("click", () => {
          pushUnifiedUndo(`Mirror ${selPrim.name}`, "state");
          const copy = { ...selPrim, id: `col_${Date.now().toString(36)}_${nextColPrimUid++}`, name: `${selPrim.name} Mirror`, cx: -selPrim.cx };
          col.primitives.push(copy);
          col.selectedPrimId = copy.id;
          rebuildCollisionOverlay();
          renderLeftToolBody();
        });
        body.querySelector("#pb-col-del")?.addEventListener("click", () => {
          pushUnifiedUndo(`Delete ${selPrim.name}`, "state");
          col.primitives = col.primitives.filter((p) => p.id !== selPrim.id);
          col.selectedPrimId = col.primitives[0]?.id || "";
          rebuildCollisionOverlay();
          renderLeftToolBody();
        });
      }
      return;
    }

    if (state.toolTab === "transform") {
      const q = state.refSearch.trim().toLowerCase();
      const catalogRefMatches = (bridge.getCatalog?.()?.targets || [])
        .filter((t) => t.asset_kind === "building_piece")
        .filter((t) => !q || `${t.display_name} ${t.catalog_path}`.toLowerCase().includes(q))
        .slice(0, 18);

      body.innerHTML = `
        <div class="pb-section">
          <div class="pb-section__title">Scale &amp; Orientation</div>
          <label class="pb-check"><input id="pb-scale-uni" type="checkbox" ${state.uniformScale ? "checked" : ""} /> Lock Uniform Scale</label>
          <div class="pb-grid3">
            <label class="pb-field"><span>Scale X</span><input id="pb-sx" type="number" step="0.05" min="0.01" value="${state.scaleX}" /></label>
            <label class="pb-field"><span>Scale Y</span><input id="pb-sy" type="number" step="0.05" min="0.01" value="${state.scaleY}" /></label>
            <label class="pb-field"><span>Scale Z</span><input id="pb-sz" type="number" step="0.05" min="0.01" value="${state.scaleZ}" /></label>
          </div>
          <label class="pb-field">
            <span>Quick Scale Slider (${Math.round(state.scaleX * 100)}%)</span>
            <input id="pb-scale-slider" type="range" min="0.1" max="4" step="0.02" value="${Math.min(4, Math.max(0.1, state.scaleX))}" />
          </label>
          <div class="pb-btn-grid">
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-norm="100">Fit 100cm</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-norm="200">Fit 200cm</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-norm="300">Fit 300cm</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-rot="x">Rot X +90°</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-rot="y">Rot Y +90°</button>
            <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-rot="z">Rot Z +90°</button>
          </div>
          <div class="pb-btn-row" style="margin-top:6px;">
            <button type="button" id="pb-ground-btn" class="rsdw-btn rsdw-btn--sm">Ground &amp; Center</button>
            <button type="button" id="pb-frame-cam" class="rsdw-btn rsdw-btn--sm">Frame View</button>
          </div>
        </div>

        <div class="pb-section">
          <div class="pb-section__title">Scale Comparison (Pre-Cached Builder Assets)</div>
          <div class="pb-ref-chips">
            <button type="button" class="rsdw-chip ${state.refKey === "none" ? "is-active" : ""}" data-pb-ref="none">None</button>
            <button type="button" class="rsdw-chip ${state.refKey === "player" ? "is-active" : ""}" data-pb-ref="player">Player (180cm)</button>
            <button type="button" class="rsdw-chip ${state.refKey === "foundation" ? "is-active" : ""}" data-pb-ref="foundation">Foundation (300cm)</button>
            <button type="button" class="rsdw-chip ${state.refKey === "wall" ? "is-active" : ""}" data-pb-ref="wall">Wall (300cm)</button>
            <button type="button" class="rsdw-chip ${state.refKey === "doorway" ? "is-active" : ""}" data-pb-ref="doorway">Doorway</button>
          </div>
          <label class="pb-field" style="margin-top:8px;">
            <span>Reference Opacity (${Math.round(state.refOpacity * 100)}%)</span>
            <input id="pb-ref-opacity" type="range" min="0.15" max="0.9" step="0.05" value="${state.refOpacity}" />
          </label>
          <label class="pb-check"><input id="pb-ref-overlay" type="checkbox" ${state.refOverlay ? "checked" : ""} /> Overlay at Origin (instead of Side-by-Side)</label>
          <input id="pb-ref-search" type="search" placeholder="Search any cached Builder piece..." value="${esc(state.refSearch)}" style="margin-top:6px;" />
          <div class="pb-ref-list">
            ${catalogRefMatches
              .map(
                (t) => `<button type="button" class="pb-ref-item ${state.refKey === t.target_id ? "is-active" : ""}" data-pb-ref="${esc(t.target_id)}">${esc(t.display_name)}</button>`
              )
              .join("")}
          </div>
        </div>
      `;

      body.querySelector("#pb-scale-uni")?.addEventListener("change", (e) => (state.uniformScale = e.target.checked));
      const bindScale = (id, key) => {
        body.querySelector(id)?.addEventListener("input", (e) => {
          const v = Math.max(0.01, Number(e.target.value) || 1);
          if (state.uniformScale) {
            state.scaleX = v;
            state.scaleY = v;
            state.scaleZ = v;
            ["#pb-sx", "#pb-sy", "#pb-sz"].forEach((sid) => {
              const inp = body.querySelector(sid);
              if (inp && sid !== id) inp.value = v;
            });
          } else {
            state[key] = v;
          }
          applyTransformState();
        });
      };
      bindScale("#pb-sx", "scaleX");
      bindScale("#pb-sy", "scaleY");
      bindScale("#pb-sz", "scaleZ");
      body.querySelector("#pb-scale-slider")?.addEventListener("pointerdown", () => pushUnifiedUndo("Scale Prop", "state"));
      body.querySelector("#pb-scale-slider")?.addEventListener("input", (e) => {
        const v = Number(e.target.value) || 1;
        state.scaleX = v;
        state.scaleY = v;
        state.scaleZ = v;
        ["#pb-sx", "#pb-sy", "#pb-sz"].forEach((sid) => {
          const inp = body.querySelector(sid);
          if (inp) inp.value = v;
        });
        applyTransformState();
      });
      for (const b of body.querySelectorAll("[data-pb-norm]")) {
        b.addEventListener("click", () => {
          pushUnifiedUndo(`Fit ${b.dataset.pbNorm}cm`, "state");
          normalizePropHeightCm(Number(b.dataset.pbNorm));
        });
      }
      for (const b of body.querySelectorAll("[data-pb-rot]")) {
        b.addEventListener("click", () => {
          pushUnifiedUndo(`Rotate ${b.dataset.pbRot.toUpperCase()} +90°`, "state");
          const ax = b.dataset.pbRot;
          if (ax === "x") state.rotX = (state.rotX + 90) % 360;
          if (ax === "y") state.rotY = (state.rotY + 90) % 360;
          if (ax === "z") state.rotZ = (state.rotZ + 90) % 360;
          applyTransformState();
        });
      }
      body.querySelector("#pb-ground-btn")?.addEventListener("click", () => {
        pushUnifiedUndo("Ground & Center", "state");
        groundPropToFloor();
        updatePropMetrics();
      });
      body.querySelector("#pb-frame-cam")?.addEventListener("click", () => framePropCamera());
      for (const b of body.querySelectorAll("[data-pb-ref]")) {
        b.addEventListener("click", () => loadScaleReference(b.dataset.pbRef));
      }
      body.querySelector("#pb-ref-opacity")?.addEventListener("input", (e) => {
        state.refOpacity = Number(e.target.value);
        applyScaleRefOpacity();
      });
      body.querySelector("#pb-ref-overlay")?.addEventListener("change", (e) => {
        state.refOverlay = e.target.checked;
        repositionScaleRef();
      });
      const rSearch = body.querySelector("#pb-ref-search");
      rSearch?.addEventListener("input", () => {
        state.refSearch = rSearch.value;
        renderLeftToolBody();
        const f = rootEl.querySelector("#pb-ref-search");
        if (f) {
          f.focus();
          f.setSelectionRange(state.refSearch.length, state.refSearch.length);
        }
      });
      return;
    }

    if (state.toolTab === "paint") {
      const mats = getMaterialsList();
      const mat = mats[state.selectedMatIndex] || mats[0] || null;
      const matColorHex = mat ? `#${mat.color.getHexString()}` : "#ffffff";
      const emissiveHex = mat?.emissive ? `#${mat.emissive.getHexString()}` : "#000000";

      body.innerHTML = `
        <div class="pb-section">
          <div class="pb-section__title">3D Paint Brushes (Click-Drag on Mesh)</div>
          <div class="pb-brush-grid">
            ${[
              ["soft", "Soft Round"],
              ["hard", "Hard Round"],
              ["spray", "Airbrush"],
              ["chalk", "Chalk / Grunge"],
              ["scuff", "Edge Wear"],
              ["fill", "Fill Bucket"],
              ["eyedropper", "Eyedropper"],
              ["eraser", "Eraser"],
            ]
              .map(
                ([id, lbl]) =>
                  `<button type="button" class="rsdw-chip ${state.paintBrush === id ? "is-active" : ""}" data-pb-brush="${id}">${lbl}</button>`
              )
              .join("")}
          </div>
          <div class="pb-color-row">
            <label class="pb-field" style="flex:0 0 72px;">
              <span>Color</span>
              <input id="pb-brush-color" type="color" value="${esc(state.brushColor)}" />
            </label>
            <div class="pb-swatches">
              ${SWATCH_COLORS.map(
                (s) => `<button type="button" class="pb-swatch" data-pb-swatch="${s.hex}" title="${s.name}" style="background:${s.hex};"></button>`
              ).join("")}
            </div>
          </div>
          <label class="pb-field"><span>Brush Size (${state.brushSize}px)</span><input id="pb-brush-size" type="range" min="4" max="120" value="${state.brushSize}" /></label>
          <label class="pb-field"><span>Opacity (${Math.round(state.brushOpacity * 100)}%)</span><input id="pb-brush-op" type="range" min="0.05" max="1" step="0.05" value="${state.brushOpacity}" /></label>
          <div class="pb-btn-row">
            <button type="button" id="pb-paint-undo" class="rsdw-btn rsdw-btn--sm">Undo Stroke</button>
            <button type="button" id="pb-paint-clear" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger">Reset Paint</button>
          </div>
        </div>

        <div class="pb-section">
          <div class="pb-section__title">PBR Material &amp; Texture Maps</div>
          <label class="pb-field">
            <span>Material Slot (${mats.length})</span>
            <select id="pb-mat-select">
              ${mats.map((m, i) => `<option value="${i}" ${i === state.selectedMatIndex ? "selected" : ""}>${esc(m.name || `Material ${i + 1}`)}</option>`).join("")}
            </select>
          </label>
          ${
            mat
              ? `<div class="pb-grid2">
                   <label class="pb-field"><span>Base Tint</span><input id="pb-mat-color" type="color" value="${matColorHex}" /></label>
                   <label class="pb-field"><span>Emissive</span><input id="pb-mat-emissive" type="color" value="${emissiveHex}" /></label>
                 </div>
                 <label class="pb-field"><span>Roughness (${mat.roughness.toFixed(2)})</span><input id="pb-mat-rough" type="range" min="0" max="1" step="0.02" value="${mat.roughness}" /></label>
                 <label class="pb-field"><span>Metalness (${mat.metalness.toFixed(2)})</span><input id="pb-mat-metal" type="range" min="0" max="1" step="0.02" value="${mat.metalness}" /></label>
                 <label class="pb-field"><span>Emissive Intensity (${(mat.emissiveIntensity || 0).toFixed(2)})</span><input id="pb-mat-emint" type="range" min="0" max="3" step="0.05" value="${mat.emissiveIntensity || 0}" /></label>
                 <label class="pb-field"><span>Opacity / Glass (${mat.opacity.toFixed(2)})</span><input id="pb-mat-opacity" type="range" min="0.1" max="1" step="0.02" value="${mat.opacity}" /></label>
                 <label class="pb-check"><input id="pb-mat-dbl" type="checkbox" ${mat.side === THREE.DoubleSide ? "checked" : ""} /> Double-Sided</label>
                 <div class="pb-btn-grid" style="margin-top:6px;">
                   <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-tex="map">Load BaseColor</button>
                   <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-tex="normalMap">Load Normal</button>
                   <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-tex="roughnessMap">Load Roughness</button>
                   <button type="button" class="rsdw-btn rsdw-btn--sm" data-pb-tex="metalnessMap">Load Metallic</button>
                 </div>`
              : `<div class="rsdw-muted">Import a 3D mesh to edit PBR materials.</div>`
          }
        </div>
      `;

      for (const b of body.querySelectorAll("[data-pb-brush]")) {
        b.addEventListener("click", () => {
          state.paintBrush = b.dataset.pbBrush;
          setInteractionMode("paint");
          renderLeftToolBody();
        });
      }
      body.querySelector("#pb-brush-color")?.addEventListener("input", (e) => (state.brushColor = e.target.value));
      for (const sw of body.querySelectorAll("[data-pb-swatch]")) {
        sw.addEventListener("click", () => {
          state.brushColor = sw.dataset.pbSwatch;
          const inp = body.querySelector("#pb-brush-color");
          if (inp) inp.value = state.brushColor;
        });
      }
      body.querySelector("#pb-brush-size")?.addEventListener("input", (e) => {
        state.brushSize = Number(e.target.value);
        e.target.previousElementSibling.textContent = `Brush Size (${state.brushSize}px)`;
      });
      body.querySelector("#pb-brush-op")?.addEventListener("input", (e) => {
        state.brushOpacity = Number(e.target.value);
        e.target.previousElementSibling.textContent = `Opacity (${Math.round(state.brushOpacity * 100)}%)`;
      });
      body.querySelector("#pb-paint-undo")?.addEventListener("click", undoPaint);
      body.querySelector("#pb-paint-clear")?.addEventListener("click", clearPaintOnSelectedMat);

      body.querySelector("#pb-mat-select")?.addEventListener("change", (e) => {
        state.selectedMatIndex = Number(e.target.value) || 0;
        renderLeftToolBody();
      });
      if (mat) {
        body.querySelector("#pb-mat-color")?.addEventListener("input", (e) => {
          mat.color.set(e.target.value);
          mat.needsUpdate = true;
        });
        body.querySelector("#pb-mat-emissive")?.addEventListener("input", (e) => {
          mat.emissive.set(e.target.value);
          if ((mat.emissiveIntensity || 0) === 0) mat.emissiveIntensity = 0.6;
          mat.needsUpdate = true;
        });
        body.querySelector("#pb-mat-rough")?.addEventListener("input", (e) => {
          mat.roughness = Number(e.target.value);
          e.target.previousElementSibling.textContent = `Roughness (${mat.roughness.toFixed(2)})`;
        });
        body.querySelector("#pb-mat-metal")?.addEventListener("input", (e) => {
          mat.metalness = Number(e.target.value);
          e.target.previousElementSibling.textContent = `Metalness (${mat.metalness.toFixed(2)})`;
        });
        body.querySelector("#pb-mat-emint")?.addEventListener("input", (e) => {
          mat.emissiveIntensity = Number(e.target.value);
          e.target.previousElementSibling.textContent = `Emissive Intensity (${mat.emissiveIntensity.toFixed(2)})`;
        });
        body.querySelector("#pb-mat-opacity")?.addEventListener("input", (e) => {
          mat.opacity = Number(e.target.value);
          mat.transparent = mat.opacity < 0.99;
          mat.needsUpdate = true;
          e.target.previousElementSibling.textContent = `Opacity / Glass (${mat.opacity.toFixed(2)})`;
        });
        body.querySelector("#pb-mat-dbl")?.addEventListener("change", (e) => {
          mat.side = e.target.checked ? THREE.DoubleSide : THREE.FrontSide;
          mat.needsUpdate = true;
        });
        for (const btn of body.querySelectorAll("[data-pb-tex]")) {
          btn.addEventListener("click", async () => {
            const slot = btn.dataset.pbTex;
            const picked = await api.propPickTexture?.();
            if (!picked || picked.canceled) return;
            const tex = new THREE.TextureLoader().load(picked.dataUrl, () => {
              tex.needsUpdate = true;
              if (slot === "map") paintCanvasMap.delete(mat);
              mat.needsUpdate = true;
              setStatus(`Loaded ${picked.fileName} into ${slot}.`);
            });
            if (slot === "map") tex.colorSpace = THREE.SRGBColorSpace;
            tex.flipY = false;
            mat[slot] = tex;
            mat.needsUpdate = true;
          });
        }
      }
      return;
    }

    // Tab 3: Warp & 3D Sculpt
    body.innerHTML = `
      <div class="pb-section">
        <div class="pb-section__title">3D Sculpt Brushes (Click-Drag on Mesh)</div>
        <div class="pb-brush-grid">
          ${[
            ["push", "Push / Pull"],
            ["inflate", "Inflate"],
            ["smooth", "Smooth"],
            ["grab", "Grab / Drag"],
            ["flatten", "Flatten"],
          ]
            .map(
              ([id, lbl]) =>
                `<button type="button" class="rsdw-chip ${state.sculptBrush === id ? "is-active" : ""}" data-pb-sculpt="${id}">${lbl}</button>`
            )
            .join("")}
        </div>
        <label class="pb-field"><span>Brush Radius (${Math.round(state.sculptRadius * 100)} cm)</span><input id="pb-sc-rad" type="range" min="0.06" max="1.2" step="0.02" value="${state.sculptRadius}" /></label>
        <label class="pb-field"><span>Strength (${Math.round(state.sculptStrength * 100)}%)</span><input id="pb-sc-str" type="range" min="0.02" max="0.5" step="0.02" value="${state.sculptStrength}" /></label>
        <div class="pb-btn-row">
          <label class="pb-check"><input id="pb-sc-inv" type="checkbox" ${state.sculptInvert ? "checked" : ""} /> Invert</label>
          <label class="pb-check"><input id="pb-sc-sym" type="checkbox" ${state.sculptSymmetryX ? "checked" : ""} /> Symmetry X</label>
        </div>
        <div class="pb-btn-row" style="margin-top:6px;">
          <button type="button" id="pb-sc-undo" class="rsdw-btn rsdw-btn--sm">Undo Sculpt</button>
          <button type="button" id="pb-sc-norm" class="rsdw-btn rsdw-btn--sm">Smooth Normals</button>
        </div>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">Parametric Warp Modifiers</div>
        <label class="pb-field"><span>Taper (${state.warpTaper.toFixed(2)})</span><input id="pb-w-taper" type="range" min="-0.85" max="0.85" step="0.02" value="${state.warpTaper}" /></label>
        <label class="pb-field"><span>Bend (${state.warpBend.toFixed(2)})</span><input id="pb-w-bend" type="range" min="-1.2" max="1.2" step="0.03" value="${state.warpBend}" /></label>
        <label class="pb-field"><span>Twist (${state.warpTwist}°)</span><input id="pb-w-twist" type="range" min="-180" max="180" step="5" value="${state.warpTwist}" /></label>
        <label class="pb-field"><span>Bulge / Pinch (${state.warpBulge.toFixed(2)})</span><input id="pb-w-bulge" type="range" min="-0.5" max="0.7" step="0.02" value="${state.warpBulge}" /></label>
        <label class="pb-field"><span>Wave Ripple (${state.warpWave.toFixed(2)})</span><input id="pb-w-wave" type="range" min="0" max="1" step="0.02" value="${state.warpWave}" /></label>
        <label class="pb-field"><span>Organic Noise (${state.warpNoise.toFixed(2)})</span><input id="pb-w-noise" type="range" min="0" max="1" step="0.02" value="${state.warpNoise}" /></label>
        <div class="pb-btn-row" style="margin-top:6px;">
          <button type="button" id="pb-w-apply" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary">Bake Warp</button>
          <button type="button" id="pb-w-reset" class="rsdw-btn rsdw-btn--sm">Reset Sliders</button>
        </div>
      </div>
    `;

    for (const b of body.querySelectorAll("[data-pb-sculpt]")) {
      b.addEventListener("click", () => {
        state.sculptBrush = b.dataset.pbSculpt;
        setInteractionMode("sculpt");
        renderLeftToolBody();
      });
    }
    body.querySelector("#pb-sc-rad")?.addEventListener("input", (e) => {
      state.sculptRadius = Number(e.target.value);
      e.target.previousElementSibling.textContent = `Brush Radius (${Math.round(state.sculptRadius * 100)} cm)`;
    });
    body.querySelector("#pb-sc-str")?.addEventListener("input", (e) => {
      state.sculptStrength = Number(e.target.value);
      e.target.previousElementSibling.textContent = `Strength (${Math.round(state.sculptStrength * 100)}%)`;
    });
    body.querySelector("#pb-sc-inv")?.addEventListener("change", (e) => (state.sculptInvert = e.target.checked));
    body.querySelector("#pb-sc-sym")?.addEventListener("change", (e) => (state.sculptSymmetryX = e.target.checked));
    body.querySelector("#pb-sc-undo")?.addEventListener("click", undoSculpt);
    body.querySelector("#pb-sc-norm")?.addEventListener("click", () => {
      propModel?.traverse((o) => o.isMesh && o.geometry?.computeVertexNormals());
      setStatus("Recomputed smooth vertex normals.");
    });

    const bindWarp = (id, key, fmt) => {
      body.querySelector(id)?.addEventListener("input", (e) => {
        state[key] = Number(e.target.value);
        e.target.previousElementSibling.textContent = fmt(state[key]);
        applyParametricWarpPreview();
      });
    };
    bindWarp("#pb-w-taper", "warpTaper", (v) => `Taper (${v.toFixed(2)})`);
    bindWarp("#pb-w-bend", "warpBend", (v) => `Bend (${v.toFixed(2)})`);
    bindWarp("#pb-w-twist", "warpTwist", (v) => `Twist (${v}°)`);
    bindWarp("#pb-w-bulge", "warpBulge", (v) => `Bulge / Pinch (${v.toFixed(2)})`);
    bindWarp("#pb-w-wave", "warpWave", (v) => `Wave Ripple (${v.toFixed(2)})`);
    bindWarp("#pb-w-noise", "warpNoise", (v) => `Organic Noise (${v.toFixed(2)})`);

    body.querySelector("#pb-w-apply")?.addEventListener("click", () => {
      pushSculptUndo();
      snapshotBaseGeometry();
      state.warpTaper = 0;
      state.warpBend = 0;
      state.warpTwist = 0;
      state.warpBulge = 0;
      state.warpWave = 0;
      state.warpNoise = 0;
      renderLeftToolBody();
      setStatus("Baked warp modifiers into geometry.");
    });
    body.querySelector("#pb-w-reset")?.addEventListener("click", () => {
      state.warpTaper = 0;
      state.warpBend = 0;
      state.warpTwist = 0;
      state.warpBulge = 0;
      state.warpWave = 0;
      state.warpNoise = 0;
      applyParametricWarpPreview();
      renderLeftToolBody();
    });
  }

  function applyPieceModeDefaults(nextMode) {
    state.pieceMode = nextMode;
    const stations = state.usmapSchema?.vanillaStations || [];
    if (nextMode === "building_piece") {
      state.mod.pageIndex = 3;
      state.mod.collection = "General";
      state.bpd.Category = "BaseBuilding.PieceType.Prop";
      state.bpd.PieceTag = "BaseBuilding.PieceType.Prop";
      state.stationConfig.placementProfile = "FloorPropProfile";
      state.stationConfig.stabilityProfile = "Prop";
      state.stationConfig.xpEventRow = "Build_Decoration_Tier1";
      state.stationConfig.baseStationAsset = "";
      state.stationConfig.baseStationBpAsset = "/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase";
    } else if (nextMode === "crafting_station") {
      const defCraft = stations.find((s) => s.kind === "crafting") || stations[0];
      state.mod.pageIndex = 1;
      state.mod.collection = "Tools, Weapons & Armour";
      state.bpd.Category = "BaseBuilding.PieceType.Station";
      state.bpd.PieceTag = "BaseBuilding.PieceType.Station";
      state.stationConfig.placementProfile = "PropProfile";
      state.stationConfig.stabilityProfile = "Station";
      state.stationConfig.xpEventRow = "Build_Station_Tier1";
      state.stationConfig.isProcessing = false;
      if (defCraft) {
        state.stationConfig.baseStationAsset = defCraft.assetPath;
        state.stationConfig.baseStationBpAsset = defCraft.bpAssetPath;
        state.stationConfig.baseStationTargetId = defCraft.targetId;
      }
    } else if (nextMode === "processing_station") {
      const defProc = stations.find((s) => s.kind === "processing") || stations[0];
      state.mod.pageIndex = 1;
      state.mod.collection = "Material Processing";
      state.bpd.Category = "BaseBuilding.PieceType.Station";
      state.bpd.PieceTag = "BaseBuilding.PieceType.Station";
      state.stationConfig.placementProfile = "PropProfile";
      state.stationConfig.stabilityProfile = "Station";
      state.stationConfig.xpEventRow = "Build_Station_Tier1";
      state.stationConfig.isProcessing = true;
      if (defProc) {
        state.stationConfig.baseStationAsset = defProc.assetPath;
        state.stationConfig.baseStationBpAsset = defProc.bpAssetPath;
        state.stationConfig.baseStationTargetId = defProc.targetId;
      }
    } else if (nextMode === "station_reskin") {
      const defAny = stations[0];
      state.mod.pageIndex = 1;
      state.mod.collection = "Alternative Station Looks";
      state.stationConfig.overrideNames = true;
      if (defAny && !state.stationConfig.baseStationAsset) {
        state.stationConfig.baseStationAsset = defAny.assetPath;
        state.stationConfig.baseStationBpAsset = defAny.bpAssetPath;
        state.stationConfig.baseStationTargetId = defAny.targetId;
        state.stationConfig.isProcessing = defAny.kind === "processing";
      }
    }
    renderRightInspector();
  }

  function renderRightInspector() {
    const body = rootEl.querySelector("#pb-right-body");
    if (!body) return;
    const sc = state.usmapSchema;
    const pages = sc?.runeSchemaPages || [
      { index: 0, name: "General", label: "Page 0 — General", collections: ["Basic Survival", "Fast Travel", "Basic Building", "Farming Plots"] },
      { index: 1, name: "Crafting", label: "Page 1 — Crafting", collections: ["Tools, Weapons & Armour", "Food & Potions", "Material Processing", "Farming", "Construction", "Postbox", "Prayer & Rituals"] },
      { index: 2, name: "Furniture", label: "Page 2 — Furniture", collections: ["Lighting", "Sleep", "Storage", "Tables And Chairs", "Objects"] },
      { index: 3, name: "Decoration", label: "Page 3 — Decoration", collections: ["General", "Basic Materials", "Processed Materials", "Ancient Dragonkin", "Garou", "Food & Drink", "Plants", "Literature", "Shelves & Cabinets", "Carpets", "Seasonal", "Fellhollow", "Moon Garou", "Trophies", "Banners & Flags", "Tapestries", "Companions", "Prayer", "Penguins"] },
      { index: 4, name: "Floors", label: "Page 4 — Floors", collections: ["Cabin Foundations", "Cabin Tiles & Stairs", "Cottage Foundations", "Cottage Tiles & Stairs", "Castle Foundations", "Castle Tiles & Stairs", "Kharidian Foundations", "Kharidian Tiles & Stairs", "Elven Foundations", "Elven Tiles & Stairs"] },
      { index: 5, name: "Walls", label: "Page 5 — Walls", collections: ["Cabin Walls", "Basic Defences", "Cottage Walls", "Sturdy Defences", "Castle Walls", "Baroque Castle Walls", "Kharidian Walls", "Elven Walls", "Elven Palisade Walls", "Doors & Windows", "Elven Doors & Windows"] },
      { index: 6, name: "Roofing", label: "Page 6 — Roofing", collections: ["Cabin Roofs", "Cabin Triangular Roofs", "Cottage Roofs", "Cottage Triangular Roofs", "Thatch Cottage Roof", "Castle Roofs", "Castle Triangular Roofs", "Kharidian Roofs", "Elven Roofs"] },
      { index: 7, name: "Beams & Pillars", label: "Page 7 — Beams & Pillars", collections: ["Cabin Beams & Pillars", "Cottage Beams & Pillars", "Castle Beams & Pillars", "Baroque Castle Beams", "Kharidian Beams & Pillars", "Elven Beams & Pillars"] },
    ];
    const cats = sc?.knownCategories || ["BaseBuilding.PieceType.Prop", "BaseBuilding.PieceType.Station"];
    const repOpts = sc?.representationOptions || ["IndividuallyReplicatedAndPersistedActor", "Lightweight", "ManagedActor", "InstancedMesh"];
    const placeProfiles = sc?.placementProfiles || ["FloorPropProfile", "PropProfile", "FoundationProfile", "WallProfile"];
    const stabProfiles = sc?.stabilityProfiles || ["Prop", "Tier1_Foundation", "Tier1_Base", "Tier2_Foundation", "Tier2_Base", "Tier3_Base", "Station", "Default"];
    const stabPresets = sc?.stabilityPresets || [
      { id: "prop", label: "Prop / Decor (Standard)", profile: "Prop", maxStability: null, minStability: null, horizontalLoss: null, verticalLoss: null },
      { id: "foundation", label: "Foundation (Grounded 100%)", profile: "Tier2_Foundation", maxStability: 100, minStability: 0, horizontalLoss: 0, verticalLoss: 0 },
      { id: "t1_wood", label: "Tier 1 Wood Wall / Floor", profile: "Tier1_Base", maxStability: 100, minStability: 10, horizontalLoss: 25, verticalLoss: 15 },
      { id: "t2_stone", label: "Tier 2 Stone Wall / Floor", profile: "Tier2_Base", maxStability: 100, minStability: 10, horizontalLoss: 16, verticalLoss: 10 },
      { id: "t3_castle", label: "Tier 3 Castle Structure", profile: "Tier3_Base", maxStability: 100, minStability: 5, horizontalLoss: 12, verticalLoss: 8 },
      { id: "zero_loss", label: "Zero Stability Loss (Unlimited)", profile: "Prop", maxStability: 100, minStability: 0, horizontalLoss: 0, verticalLoss: 0 },
    ];
    const xpEvents = sc?.xpEvents || ["Build_Decoration_Tier1", "Build_Station_Tier1", "Build_Structure_Tier1"];
    const shelterModes = sc?.shelterModes || ["InteractAnywhere", "InteractInShelterOnly", "InteractExternallyOnly"];
    const snapModes = sc?.snappingModes || ["Basic", "Advanced", "Free"];
    const craftItems = sc?.craftingItems || [];
    const fuelItems = sc?.fuelItems || [];
    const vanillaStations = sc?.vanillaStations || [];
    const fields = sc?.buildingPieceFields || [];

    const filteredStations =
      state.pieceMode === "crafting_station"
        ? vanillaStations.filter((s) => s.kind === "crafting")
        : state.pieceMode === "processing_station"
        ? vanillaStations.filter((s) => s.kind === "processing")
        : vanillaStations;
    const stationOptions = filteredStations.length ? filteredStations : vanillaStations;
    if (state.pieceMode !== "building_piece" && !state.stationConfig.baseStationAsset && stationOptions.length) {
      state.stationConfig.baseStationAsset = stationOptions[0].assetPath;
      state.stationConfig.baseStationBpAsset = stationOptions[0].bpAssetPath;
      state.stationConfig.baseStationTargetId = stationOptions[0].targetId;
      state.stationConfig.isProcessing = stationOptions[0].kind === "processing";
    }

    const coreFieldNames = new Set([
      "DisplayName",
      "Description",
      "Category",
      "PieceTag",
      "RepresentationCategory",
      "ConstructionXPOnBuild",
      "BuildingStabilityProfileRowHandle",
      "ShelterRequirementText",
      "InternalName",
      "PersistenceID",
      "bIgnoreAutomaticUnlocks",
      "bOnlyAvailableToHost",
      "bShouldBeVisibleFromFarAway",
      "Requirements",
      "DisplayIcon",
      "BuildableActor",
      "DerivedData",
      "BuildXpEvent",
      "BuildingPieceProxyData",
    ]);
    const extraUsmapFields = fields.filter((f) => !coreFieldNames.has(f.name));
    const projects = state.ue5Env?.projects || [];
    if (!state.selectedUproject && state.ue5Env?.selectedProject?.uprojectPath) {
      state.selectedUproject = state.ue5Env.selectedProject.uprojectPath;
    }
    const ue5Ready = Boolean(state.ue5Env?.selectedEngine && (state.selectedUproject || state.ue5Env?.selectedProject));
    const retocReady = Boolean(state.ue5Env?.retocAvailable);

    const isStationMode = state.pieceMode !== "building_piece";
    const isProcessingMode = state.pieceMode === "processing_station" || (state.pieceMode === "station_reskin" && state.stationConfig.isProcessing);
    const isReskinMode = state.pieceMode === "station_reskin";

    body.innerHTML = `
      <div class="pb-usmap-pill ${sc?.source?.startsWith("usmap") ? "is-live" : ""}">
        <span>.usmap:</span>
        <strong>${esc(sc?.usmapFile || "Fallback Schema")}</strong>
        <span>(${fields.length} fields)</span>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">Mod Asset Type (Cook &amp; RuneSchema Target)</div>
        <div class="pb-archetype-grid">
          <button type="button" class="rsdw-chip ${state.pieceMode === "building_piece" ? "is-active" : ""}" data-pb-archetype="building_piece">Building Piece</button>
          <button type="button" class="rsdw-chip ${state.pieceMode === "crafting_station" ? "is-active" : ""}" data-pb-archetype="crafting_station">Crafting Station</button>
          <button type="button" class="rsdw-chip ${state.pieceMode === "processing_station" ? "is-active" : ""}" data-pb-archetype="processing_station">Processing Station</button>
          <button type="button" class="rsdw-chip ${state.pieceMode === "station_reskin" ? "is-active" : ""}" data-pb-archetype="station_reskin">Station Alt Look</button>
        </div>
        <div class="rsdw-muted" style="font-size:0.7rem;line-height:1.35;">
          ${
            state.pieceMode === "building_piece"
              ? "Cooks standalone BP_BaseBuilding_PropBase child + BuildingPieceDerivedData + BuildingPieceData."
              : state.pieceMode === "crafting_station"
              ? "Cooks a brand-new Crafting Station BP + DT_CraftingStation table + RuneSchema recipes."
              : state.pieceMode === "processing_station"
              ? "Cooks a new Processing Station (Smelter/Kiln/Loom/Cauldron) with RuneSchema Overrides.Processing & fuel rules."
              : "Cooks a new standalone BuildingPieceData + child BP inheriting the target station's exact crafting/processing interface & recipe table (no $Clone)."
          }
        </div>
      </div>

      ${
        isStationMode
          ? `<div class="pb-section">
               <div class="pb-section__title">${isReskinMode ? "Target Station Interface to Inherit" : "Base Station Template (Parent Blueprint)"}</div>
               <label class="pb-field">
                 <span>Base Dragonwilds Station (${stationOptions.length})</span>
                 <select id="pb-st-base">
                   ${stationOptions
                     .map(
                       (s) =>
                         `<option value="${esc(s.assetPath)}" ${state.stationConfig.baseStationAsset === s.assetPath ? "selected" : ""}>[${s.kind.toUpperCase()}] ${esc(s.name)}</option>`
                     )
                     .join("")}
                 </select>
               </label>
               <div class="pb-btn-row">
                 <button type="button" id="pb-st-load-ref" class="rsdw-btn rsdw-btn--sm">Load Station as Scale Ref</button>
               </div>
               <label class="pb-field"><span>Interact Prompt Name (Optional)</span><input id="pb-st-interact" type="text" value="${esc(state.stationConfig.interactName)}" placeholder="e.g. Use Arcane Forge" /></label>
               ${
                 state.pieceMode === "crafting_station"
                   ? `<div class="pb-check-col">
                        <label class="pb-check"><input id="pb-st-repair" type="checkbox" ${state.stationConfig.haveRepairOption ? "checked" : ""} /> bHaveRepairOption (Allow Item Repair)</label>
                        <label class="pb-check"><input id="pb-st-mw" type="checkbox" ${state.stationConfig.haveMasterworkOption ? "checked" : ""} /> bHaveMasterworkOption (Masterwork Tab)</label>
                      </div>`
                   : ""
               }
             </div>`
          : ""
      }

      ${
        isProcessingMode
          ? `<div class="pb-section">
               <div class="pb-section__title">Processing Station Rules (RuneSchema Overrides.Processing)</div>
               <div class="pb-grid3">
                 <label class="pb-field"><span>Rate (×)</span><input id="pb-pr-rate" type="number" step="0.1" min="0.1" max="100" value="${state.stationConfig.processingRate}" /></label>
                 <label class="pb-field"><span>Res Slots</span><input id="pb-pr-rslots" type="number" min="1" max="64" value="${state.stationConfig.maxResourceSlots}" /></label>
                 <label class="pb-field"><span>Fuel Slots</span><input id="pb-pr-fslots" type="number" min="0" max="64" value="${state.stationConfig.maxFuelSlots}" /></label>
               </div>
               <div class="pb-grid2">
                 <label class="pb-field"><span>Influence Range (cm)</span><input id="pb-pr-range" type="number" min="0" step="50" value="${state.stationConfig.influenceRange}" /></label>
                 <label class="pb-field">
                   <span>Accepted Fuels Mode</span>
                   <select id="pb-pr-fmode">
                     <option value="default" ${state.stationConfig.fuelMode === "default" ? "selected" : ""}>Preserve Native Fuels</option>
                     <option value="Append" ${state.stationConfig.fuelMode === "Append" ? "selected" : ""}>Append Custom Fuels</option>
                     <option value="Replace" ${state.stationConfig.fuelMode === "Replace" ? "selected" : ""}>Replace Fuels List</option>
                     <option value="Clear" ${state.stationConfig.fuelMode === "Clear" ? "selected" : ""}>No Fuel Required (Clear)</option>
                   </select>
                 </label>
               </div>
               ${
                 state.stationConfig.fuelMode === "Append" || state.stationConfig.fuelMode === "Replace"
                   ? `<label class="pb-field">
                        <span>Fuel Item Paths (one per line)</span>
                        <textarea id="pb-pr-fuels" rows="2">${esc((state.stationConfig.acceptedFuels || []).join("\n"))}</textarea>
                      </label>`
                   : ""
               }
               <div class="pb-check-col">
                 <label class="pb-check"><input id="pb-pr-auto" type="checkbox" ${state.stationConfig.autoStartProcess ? "checked" : ""} /> AutoStartProcess</label>
                 <label class="pb-check"><input id="pb-pr-ui" type="checkbox" ${state.stationConfig.canProcessBeStartedThroughUI ? "checked" : ""} /> CanProcessBeStartedThroughUI</label>
                 <label class="pb-check"><input id="pb-pr-burn" type="checkbox" ${state.stationConfig.ignitesBurning ? "checked" : ""} /> IgnitesBurning (Fire/Heat Visuals)</label>
                 <label class="pb-check"><input id="pb-pr-stop" type="checkbox" ${state.stationConfig.stopsWhenRecipeChanges ? "checked" : ""} /> StopsWhenRecipeChanges</label>
               </div>
             </div>`
          : ""
      }

      ${
        state.pieceMode === "crafting_station" || state.pieceMode === "processing_station"
          ? `<div class="pb-section">
               <div class="pb-req-head">
                 <span class="pb-section__title">Station Recipes (recipes/${esc(state.mod.modId)}.json)</span>
                 <button type="button" id="pb-rec-add" class="rsdw-btn rsdw-btn--sm">+ Recipe</button>
               </div>
               ${
                 state.recipes.length
                   ? state.recipes
                       .map(
                         (rec, rIdx) => `<div class="pb-recipe-card">
                           <div class="pb-req-row">
                             <input type="text" data-rec-name="${rIdx}" value="${esc(rec.name)}" placeholder="Recipe Name" />
                             <input type="text" data-rec-cat="${rIdx}" value="${esc(rec.category)}" placeholder="Tab Category" style="width:92px;" />
                             <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-rec-del="${rIdx}">&times;</button>
                           </div>
                           <div class="pb-grid2" style="margin-top:4px;">
                             <label class="pb-field"><span>Input Item</span><input type="text" list="pb-item-list" data-rec-in="${rIdx}" value="${esc(rec.inputs?.[0]?.itemPath || "")}" /></label>
                             <label class="pb-field"><span>Output Item</span><input type="text" list="pb-item-list" data-rec-out="${rIdx}" value="${esc(rec.outputs?.[0]?.itemPath || "")}" /></label>
                           </div>
                           <div class="pb-grid3" style="margin-top:3px;">
                             <label class="pb-field"><span>In Qty</span><input type="number" min="1" data-rec-incnt="${rIdx}" value="${rec.inputs?.[0]?.count || 1}" /></label>
                             <label class="pb-field"><span>Out Qty</span><input type="number" min="1" data-rec-outcnt="${rIdx}" value="${rec.outputs?.[0]?.count || 1}" /></label>
                             <label class="pb-field"><span>Sec</span><input type="number" min="0" step="1" data-rec-sec="${rIdx}" value="${rec.processingTimeSec || 0}" /></label>
                           </div>
                         </div>`
                       )
                       .join("")
                   : `<div class="rsdw-muted" style="font-size:0.71rem;">No custom recipes added yet. Click <strong>+ Recipe</strong> to register recipes directly on this station.</div>`
               }
             </div>`
          : ""
      }

      <div class="pb-section">
        <div class="pb-section__title">RuneSchema Mod Package</div>
        <div class="pb-icon-row">
          <div class="pb-icon-preview">
            ${state.iconDataUrl ? `<img src="${esc(state.iconDataUrl)}" alt="Prop Icon" />` : `<span>No Icon</span>`}
          </div>
          <div class="pb-icon-actions">
            <button type="button" id="pb-cap-icon" class="rsdw-btn rsdw-btn--sm">Capture Viewport</button>
            <button type="button" id="pb-pick-icon" class="rsdw-btn rsdw-btn--sm">Load PNG Icon</button>
          </div>
        </div>
        <div class="pb-grid2">
          <label class="pb-field"><span>Mod ID</span><input id="pb-mod-id" type="text" value="${esc(state.mod.modId)}" /></label>
          <label class="pb-field"><span>Version</span><input id="pb-mod-ver" type="text" value="${esc(state.mod.version)}" /></label>
        </div>
        <div class="pb-grid2">
          <label class="pb-field"><span>Mod Name</span><input id="pb-mod-name" type="text" value="${esc(state.mod.modName)}" /></label>
          <label class="pb-field"><span>Author</span><input id="pb-mod-author" type="text" value="${esc(state.mod.author)}" /></label>
        </div>
        <label class="pb-field">
          <span>Building Menu Page (RuneSchema AddTo.PageIndex)</span>
          <select id="pb-rs-page">
            ${pages.map((p) => `<option value="${p.index}" ${Number(state.mod.pageIndex) === p.index ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
          </select>
        </label>
        <label class="pb-field">
          <span>Menu Collection Name (AddTo.Collection)</span>
          <input id="pb-rs-col" type="text" list="pb-rs-col-list" value="${esc(state.mod.collection)}" placeholder="e.g. General, Material Processing, Lighting" />
          <datalist id="pb-rs-col-list">
            ${((pages.find((p) => p.index === Number(state.mod.pageIndex))?.collections) || []).map((c) => `<option value="${esc(c)}"></option>`).join("")}
          </datalist>
        </label>
        <label class="pb-check"><input id="pb-rs-unlock" type="checkbox" ${state.mod.unlockByDefault ? "checked" : ""} /> Unlock Piece Automatically (RuneSchema Unlock: true)</label>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">BuildingPieceData, Placement &amp; Shelter (Live .usmap)</div>
        <label class="pb-field"><span>DisplayName (TextProperty)</span><input id="pb-bpd-name" type="text" value="${esc(state.bpd.DisplayName)}" /></label>
        <label class="pb-field"><span>Description (TextProperty)</span><textarea id="pb-bpd-desc" rows="2">${esc(state.bpd.Description)}</textarea></label>
        <div class="pb-grid2">
          <label class="pb-field">
            <span>Placement Profile</span>
            <select id="pb-st-pprof">
              ${placeProfiles.map((p) => `<option value="${esc(p)}" ${state.stationConfig.placementProfile === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
            </select>
          </label>
          <label class="pb-field">
            <span>Shelter Rule</span>
            <select id="pb-st-shelter">
              <option value="default" ${state.stationConfig.shelterInteraction === "default" ? "selected" : ""}>Default</option>
              ${shelterModes.map((m) => `<option value="${esc(m)}" ${state.stationConfig.shelterInteraction === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="pb-grid2">
          <label class="pb-field">
            <span>Snapping Mode</span>
            <select id="pb-st-snap">
              <option value="" ${!state.stationConfig.snappingMode ? "selected" : ""}>Default</option>
              ${snapModes.map((m) => `<option value="${esc(m)}" ${state.stationConfig.snappingMode === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
            </select>
          </label>
          <label class="pb-field">
            <span>XP Event</span>
            <select id="pb-st-xp">${xpEvents.map((x) => `<option value="${esc(x)}" ${state.stationConfig.xpEventRow === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
          </label>
        </div>
        <div class="pb-grid2">
          <label class="pb-field"><span>Z Offset (cm)</span><input id="pb-st-zoff" type="number" step="5" value="${state.stationConfig.placementZOffset}" /></label>
          <label class="pb-field"><span>Max HP</span><input id="pb-st-hp" type="number" min="0" step="50" value="${state.stationConfig.maxHealth}" placeholder="Default" /></label>
        </div>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">Stability Profile (DT_StabilityProfile &amp; Overrides)</div>
        <label class="pb-field">
          <span>Quick Stability Preset</span>
          <select id="pb-stab-preset">
            <option value="">Custom…</option>
            ${stabPresets.map((p) => `<option value="${esc(p.id)}" ${state.stationConfig.stabilityPreset === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
          </select>
        </label>
        <label class="pb-field">
          <span>DT_StabilityProfile Row</span>
          <select id="pb-bpd-stab">
            ${stabProfiles.map((p) => `<option value="${esc(p)}" ${(state.stationConfig.stabilityProfile || state.bpd.BuildingStabilityProfileRowHandle) === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
          </select>
        </label>
        <div class="pb-grid2">
          <label class="pb-field"><span>MaxStability</span><input id="pb-stab-max" type="number" min="0" max="1000000" step="5" value="${esc(state.stationConfig.stabilityMax)}" placeholder="Table default" /></label>
          <label class="pb-field"><span>MinStability</span><input id="pb-stab-min" type="number" min="0" max="1000000" step="1" value="${esc(state.stationConfig.stabilityMin)}" placeholder="Table default" /></label>
        </div>
        <div class="pb-grid2">
          <label class="pb-field"><span>HorizontalLoss</span><input id="pb-stab-hloss" type="number" min="0" max="1000000" step="1" value="${esc(state.stationConfig.stabilityHorizontalLoss)}" placeholder="Table default" /></label>
          <label class="pb-field"><span>VerticalLoss</span><input id="pb-stab-vloss" type="number" min="0" max="1000000" step="1" value="${esc(state.stationConfig.stabilityVerticalLoss)}" placeholder="Table default" /></label>
        </div>
        <label class="pb-check"><input id="pb-stab-emit" type="checkbox" ${state.stationConfig.emitStabilityOverride ? "checked" : ""} /> Always write RuneSchema Overrides.Stability</label>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">Tags, Identity &amp; Build Cost (.usmap)</div>
        <label class="pb-field">
          <span>PieceTag / Category (GameplayTag)</span>
          <input id="pb-bpd-cat" list="pb-cat-list" type="text" value="${esc(state.bpd.PieceTag || state.bpd.Category)}" />
          <datalist id="pb-cat-list">${cats.map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist>
        </label>
        <label class="pb-field">
          <span>RepresentationCategory (.usmap Enum)</span>
          <select id="pb-bpd-rep">
            ${repOpts.map((opt) => `<option value="${esc(opt)}" ${state.bpd.RepresentationCategory === opt ? "selected" : ""}>${esc(opt)}</option>`).join("")}
          </select>
        </label>
        <div class="pb-grid2">
          <label class="pb-field"><span>InternalName</span><input id="pb-bpd-iname" type="text" value="${esc(state.bpd.InternalName)}" /></label>
          <label class="pb-field"><span>PersistenceID</span><input id="pb-bpd-pid" type="text" value="${esc(state.bpd.PersistenceID)}" /></label>
        </div>
        <div class="pb-check-col">
          <label class="pb-check"><input id="pb-bpd-far" type="checkbox" ${state.bpd.bShouldBeVisibleFromFarAway ? "checked" : ""} /> bShouldBeVisibleFromFarAway</label>
          <label class="pb-check"><input id="pb-bpd-host" type="checkbox" ${state.bpd.bOnlyAvailableToHost ? "checked" : ""} /> bOnlyAvailableToHost</label>
          <label class="pb-check"><input id="pb-bpd-ign" type="checkbox" ${state.bpd.bIgnoreAutomaticUnlocks ? "checked" : ""} /> bIgnoreAutomaticUnlocks</label>
        </div>

        <div class="pb-req-block">
          <div class="pb-req-head">
            <span>Build Cost (Requirements)</span>
            <button type="button" id="pb-req-add" class="rsdw-btn rsdw-btn--sm">+ Add</button>
          </div>
          ${(state.bpd.Requirements || [])
            .map(
              (r, idx) => `<div class="pb-req-row">
                <input type="text" list="pb-item-list" data-req-path="${idx}" value="${esc(r.itemPath)}" placeholder="/Game/Gameplay/Items/..." />
                <input type="number" min="1" style="width:54px;" data-req-amt="${idx}" value="${r.amount}" />
                <button type="button" class="rsdw-btn rsdw-btn--sm rsdw-btn--danger" data-req-del="${idx}">&times;</button>
              </div>`
            )
            .join("")}
          <datalist id="pb-item-list">${craftItems.map((it) => `<option value="${esc(it.path)}">${esc(it.label)}</option>`).join("")}</datalist>
          <datalist id="pb-fuel-list">${fuelItems.map((it) => `<option value="${esc(it.path)}">${esc(it.label)}</option>`).join("")}</datalist>
        </div>

        <details class="pb-extra-schema" ${state.showAllUsmapFields ? "open" : ""}>
          <summary>Additional .usmap Fields (${extraUsmapFields.length})</summary>
          <div class="pb-extra-fields">
            ${extraUsmapFields
              .map((f) => {
                const val = state.bpd.extraFields?.[f.name] ?? "";
                if (f.type === "BoolProperty") {
                  return `<label class="pb-check"><input type="checkbox" data-extra-bool="${esc(f.name)}" ${val ? "checked" : ""} /> ${esc(f.name)} <small>(${esc(f.owner)})</small></label>`;
                }
                return `<label class="pb-field"><span>${esc(f.name)} <small>(${esc(f.structName || f.enumName || f.type)})</small></span><input type="text" data-extra-str="${esc(f.name)}" value="${esc(val)}" placeholder="Optional override" /></label>`;
              })
              .join("")}
          </div>
        </details>
        <details class="pb-extra-schema" style="margin-top:6px;">
          <summary>Optional: CurseForge Metadata (curseforge.json &amp; CF_ID.txt)</summary>
          <div class="pb-extra-fields">
            <div class="pb-grid2">
              <label class="pb-field"><span>Project ID</span><input id="pb-cf-id" type="text" value="${esc(state.mod.curseforge?.projectId || "")}" placeholder="e.g. 1234567" /></label>
              <label class="pb-field"><span>Release Type</span>
                <select id="pb-cf-rel">
                  <option value="release" ${(state.mod.curseforge?.releaseType || "release") === "release" ? "selected" : ""}>Release</option>
                  <option value="beta" ${state.mod.curseforge?.releaseType === "beta" ? "selected" : ""}>Beta</option>
                  <option value="alpha" ${state.mod.curseforge?.releaseType === "alpha" ? "selected" : ""}>Alpha</option>
                </select>
              </label>
            </div>
            <label class="pb-field"><span>CurseForge Slug or URL</span><input id="pb-cf-slug" type="text" value="${esc(state.mod.curseforge?.slug || state.mod.curseforge?.url || "")}" placeholder="my-dragonwilds-prop" /></label>
            <label class="pb-field"><span>Categories / Tags</span><input id="pb-cf-cats" type="text" value="${esc(state.mod.curseforge?.categories || "")}" placeholder="Building, Decorations" /></label>
            <label class="pb-field"><span>Short Summary</span><input id="pb-cf-sum" type="text" value="${esc(state.mod.curseforge?.summary || "")}" placeholder="Optional CurseForge project summary" /></label>
          </div>
        </details>
      </div>

      <div class="pb-section">
        <div class="pb-section__title">UE 5.6.1 Cook &amp; IoStore Packaging</div>
        <div class="pb-cook-status">
          <span class="pb-cook-badge ${state.ue5Env?.selectedEngine ? "is-ok" : ""}">UE: ${esc(state.ue5Env?.selectedEngine?.versionLabel || "Not Found")}</span>
          <span class="pb-cook-badge ${retocReady ? "is-ok" : ""}">retoc: ${retocReady ? "Ready (UE5_6)" : "RunUAT Fallback"}</span>
        </div>
        <label class="pb-field">
          <span>Host UE 5.6 Project (.uproject)</span>
          <div class="pb-req-row">
            <select id="pb-ue-proj">
              ${
                projects.length
                  ? projects
                      .map(
                        (p) =>
                          `<option value="${esc(p.uprojectPath)}" ${state.selectedUproject === p.uprojectPath ? "selected" : ""}>${esc(p.name)}${p.hasPropBase ? " ★ (PropBase)" : ""}</option>`
                      )
                      .join("")
                  : `<option value="">No .uproject detected</option>`
              }
            </select>
            <button type="button" id="pb-ue-pick-proj" class="rsdw-btn rsdw-btn--sm" title="Browse for .uproject">…</button>
          </div>
        </label>
        <label class="pb-check"><input id="pb-opt-zip" type="checkbox" ${state.mod.packageZip ? "checked" : ""} /> Also package distributable .zip</label>
        <label class="pb-check"><input id="pb-opt-install" type="checkbox" ${state.mod.installToRuneSchema ? "checked" : ""} /> Copy directly into RuneSchema/Mods</label>
        <div class="pb-export-stack">
          <button type="button" id="pb-export-rs-btn" class="rsdw-btn rsdw-btn--primary" ${state.busy ? "disabled" : ""}>
            ${state.busy ? "Exporting..." : "Export RuneSchema Mod Package"}
          </button>
          <button type="button" id="pb-export-cook-btn" class="rsdw-btn" ${state.busy || !ue5Ready ? "disabled" : ""}>
            ${ue5Ready ? `Export & Cook Pak Trio (${retocReady ? "UE5.6 + retoc" : "UE5.6"})` : "Cook in UE 5.6 (Select .uproject)"}
          </button>
        </div>
      </div>
    `;

    // Bind Archetype switcher
    for (const btn of body.querySelectorAll("[data-pb-archetype]")) {
      btn.addEventListener("click", () => applyPieceModeDefaults(btn.dataset.pbArchetype));
    }

    // Bind Base Station selector & Scale Reference shortcut
    body.querySelector("#pb-st-base")?.addEventListener("change", (e) => {
      const picked = stationOptions.find((s) => s.assetPath === e.target.value);
      if (picked) {
        state.stationConfig.baseStationAsset = picked.assetPath;
        state.stationConfig.baseStationBpAsset = picked.bpAssetPath;
        state.stationConfig.baseStationTargetId = picked.targetId;
        state.stationConfig.isProcessing = picked.kind === "processing";
        renderRightInspector();
      }
    });
    body.querySelector("#pb-st-load-ref")?.addEventListener("click", () => {
      if (state.stationConfig.baseStationTargetId) {
        loadScaleReference(state.stationConfig.baseStationTargetId);
      }
    });
    body.querySelector("#pb-st-interact")?.addEventListener("input", (e) => (state.stationConfig.interactName = e.target.value));
    body.querySelector("#pb-st-repair")?.addEventListener("change", (e) => (state.stationConfig.haveRepairOption = e.target.checked));
    body.querySelector("#pb-st-mw")?.addEventListener("change", (e) => (state.stationConfig.haveMasterworkOption = e.target.checked));

    // Bind Processing Overrides
    body.querySelector("#pb-pr-rate")?.addEventListener("input", (e) => (state.stationConfig.processingRate = Number(e.target.value) || 1));
    body.querySelector("#pb-pr-rslots")?.addEventListener("input", (e) => (state.stationConfig.maxResourceSlots = Math.max(1, Number(e.target.value) || 1)));
    body.querySelector("#pb-pr-fslots")?.addEventListener("input", (e) => (state.stationConfig.maxFuelSlots = Math.max(0, Number(e.target.value) || 0)));
    body.querySelector("#pb-pr-range")?.addEventListener("input", (e) => (state.stationConfig.influenceRange = Math.max(0, Number(e.target.value) || 0)));
    body.querySelector("#pb-pr-fmode")?.addEventListener("change", (e) => {
      state.stationConfig.fuelMode = e.target.value;
      renderRightInspector();
    });
    body.querySelector("#pb-pr-fuels")?.addEventListener("input", (e) => {
      state.stationConfig.acceptedFuels = e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    });
    body.querySelector("#pb-pr-auto")?.addEventListener("change", (e) => (state.stationConfig.autoStartProcess = e.target.checked));
    body.querySelector("#pb-pr-ui")?.addEventListener("change", (e) => (state.stationConfig.canProcessBeStartedThroughUI = e.target.checked));
    body.querySelector("#pb-pr-burn")?.addEventListener("change", (e) => (state.stationConfig.ignitesBurning = e.target.checked));
    body.querySelector("#pb-pr-stop")?.addEventListener("change", (e) => (state.stationConfig.stopsWhenRecipeChanges = e.target.checked));

    // Bind Recipes Builder
    body.querySelector("#pb-rec-add")?.addEventListener("click", () => {
      state.recipes.push({
        name: `${slugify(state.bpd.DisplayName || state.propName, "Station")}_Recipe_${state.recipes.length + 1}`,
        category: state.mod.collection || "Custom",
        unlock: true,
        processingTimeSec: state.pieceMode === "processing_station" ? 15 : 0,
        inputs: [{ itemPath: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Ash.ITEM_Resources_Wood_Ash", count: 2 }],
        outputs: [{ itemPath: "/Game/Gameplay/Items/Resources/Fuel/ITEM_Resources_Charcoal.ITEM_Resources_Charcoal", count: 1 }],
      });
      renderRightInspector();
    });
    for (const inp of body.querySelectorAll("[data-rec-name]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recName)].name = inp.value));
    for (const inp of body.querySelectorAll("[data-rec-cat]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recCat)].category = inp.value));
    for (const inp of body.querySelectorAll("[data-rec-in]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recIn)].inputs[0].itemPath = inp.value));
    for (const inp of body.querySelectorAll("[data-rec-out]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recOut)].outputs[0].itemPath = inp.value));
    for (const inp of body.querySelectorAll("[data-rec-incnt]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recIncnt)].inputs[0].count = Math.max(1, Number(inp.value) || 1)));
    for (const inp of body.querySelectorAll("[data-rec-outcnt]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recOutcnt)].outputs[0].count = Math.max(1, Number(inp.value) || 1)));
    for (const inp of body.querySelectorAll("[data-rec-sec]")) inp.addEventListener("input", () => (state.recipes[Number(inp.dataset.recSec)].processingTimeSec = Math.max(0, Number(inp.value) || 0)));
    for (const btn of body.querySelectorAll("[data-rec-del]")) {
      btn.addEventListener("click", () => {
        state.recipes.splice(Number(btn.dataset.recDel), 1);
        renderRightInspector();
      });
    }

    // Bind Icon, Mod, Placement, BuildingPieceData & UE5 Project pickers
    body.querySelector("#pb-cap-icon")?.addEventListener("click", capturePropIcon);
    body.querySelector("#pb-pick-icon")?.addEventListener("click", async () => {
      const p = await api.propPickTexture?.();
      if (p && !p.canceled) {
        state.iconDataUrl = p.dataUrl;
        renderRightInspector();
      }
    });
    const bindMod = (id, key, isBool = false) => {
      body.querySelector(id)?.addEventListener(isBool ? "change" : "input", (e) => {
        state.mod[key] = isBool ? e.target.checked : e.target.value;
      });
    };
    bindMod("#pb-mod-id", "modId");
    bindMod("#pb-mod-ver", "version");
    bindMod("#pb-mod-name", "modName");
    bindMod("#pb-mod-author", "author");
    bindMod("#pb-rs-col", "collection");
    bindMod("#pb-rs-unlock", "unlockByDefault", true);
    bindMod("#pb-opt-zip", "packageZip", true);
    bindMod("#pb-opt-install", "installToRuneSchema", true);
    body.querySelector("#pb-rs-page")?.addEventListener("change", (e) => {
      state.mod.pageIndex = Number(e.target.value);
      const dl = body.querySelector("#pb-rs-col-list");
      const pg = pages.find((p) => p.index === state.mod.pageIndex);
      if (dl && pg?.collections) {
        dl.innerHTML = pg.collections.map((c) => `<option value="${esc(c)}"></option>`).join("");
      }
    });
    const ensureCf = () => (state.mod.curseforge = state.mod.curseforge || { projectId: "", slug: "", url: "", releaseType: "release", categories: "", summary: "" });
    body.querySelector("#pb-cf-id")?.addEventListener("input", (e) => (ensureCf().projectId = e.target.value.trim()));
    body.querySelector("#pb-cf-rel")?.addEventListener("change", (e) => (ensureCf().releaseType = e.target.value));
    body.querySelector("#pb-cf-slug")?.addEventListener("input", (e) => {
      const v = e.target.value.trim();
      if (/^https?:\/\//i.test(v)) { ensureCf().url = v; ensureCf().slug = ""; }
      else { ensureCf().slug = v; ensureCf().url = ""; }
    });
    body.querySelector("#pb-cf-cats")?.addEventListener("input", (e) => (ensureCf().categories = e.target.value));
    body.querySelector("#pb-cf-sum")?.addEventListener("input", (e) => (ensureCf().summary = e.target.value));

    body.querySelector("#pb-st-pprof")?.addEventListener("change", (e) => (state.stationConfig.placementProfile = e.target.value));
    body.querySelector("#pb-st-shelter")?.addEventListener("change", (e) => (state.stationConfig.shelterInteraction = e.target.value));
    body.querySelector("#pb-st-snap")?.addEventListener("change", (e) => (state.stationConfig.snappingMode = e.target.value));
    body.querySelector("#pb-st-xp")?.addEventListener("change", (e) => (state.stationConfig.xpEventRow = e.target.value));
    body.querySelector("#pb-st-zoff")?.addEventListener("input", (e) => (state.stationConfig.placementZOffset = Number(e.target.value) || 0));
    body.querySelector("#pb-st-hp")?.addEventListener("input", (e) => (state.stationConfig.maxHealth = Math.max(0, Number(e.target.value) || 0)));

    const bindBpd = (id, key, mode = "str") => {
      body.querySelector(id)?.addEventListener(mode === "bool" || mode === "sel" ? "change" : "input", (e) => {
        state.bpd[key] = mode === "bool" ? e.target.checked : mode === "int" ? Number(e.target.value) || 0 : e.target.value;
      });
    };
    bindBpd("#pb-bpd-name", "DisplayName");
    bindBpd("#pb-bpd-desc", "Description");
    body.querySelector("#pb-bpd-cat")?.addEventListener("input", (e) => {
      state.bpd.Category = e.target.value;
      state.bpd.PieceTag = e.target.value;
    });
    body.querySelector("#pb-stab-preset")?.addEventListener("change", (e) => {
      const preset = stabPresets.find((p) => p.id === e.target.value);
      state.stationConfig.stabilityPreset = e.target.value;
      if (preset) {
        state.stationConfig.stabilityProfile = preset.profile;
        state.bpd.BuildingStabilityProfileRowHandle = preset.profile;
        state.stationConfig.stabilityMax = preset.maxStability ?? "";
        state.stationConfig.stabilityMin = preset.minStability ?? "";
        state.stationConfig.stabilityHorizontalLoss = preset.horizontalLoss ?? "";
        state.stationConfig.stabilityVerticalLoss = preset.verticalLoss ?? "";
        state.stationConfig.emitStabilityOverride = preset.maxStability !== null;
        renderRightInspector();
      }
    });
    body.querySelector("#pb-bpd-stab")?.addEventListener("change", (e) => {
      state.bpd.BuildingStabilityProfileRowHandle = e.target.value;
      state.stationConfig.stabilityProfile = e.target.value;
      state.stationConfig.stabilityPreset = "";
    });
    body.querySelector("#pb-stab-max")?.addEventListener("input", (e) => (state.stationConfig.stabilityMax = e.target.value));
    body.querySelector("#pb-stab-min")?.addEventListener("input", (e) => (state.stationConfig.stabilityMin = e.target.value));
    body.querySelector("#pb-stab-hloss")?.addEventListener("input", (e) => (state.stationConfig.stabilityHorizontalLoss = e.target.value));
    body.querySelector("#pb-stab-vloss")?.addEventListener("input", (e) => (state.stationConfig.stabilityVerticalLoss = e.target.value));
    body.querySelector("#pb-stab-emit")?.addEventListener("change", (e) => (state.stationConfig.emitStabilityOverride = e.target.checked));
    bindBpd("#pb-bpd-rep", "RepresentationCategory", "sel");
    bindBpd("#pb-bpd-iname", "InternalName");
    bindBpd("#pb-bpd-pid", "PersistenceID");
    bindBpd("#pb-bpd-far", "bShouldBeVisibleFromFarAway", "bool");
    bindBpd("#pb-bpd-host", "bOnlyAvailableToHost", "bool");
    bindBpd("#pb-bpd-ign", "bIgnoreAutomaticUnlocks", "bool");

    body.querySelector("#pb-req-add")?.addEventListener("click", () => {
      state.bpd.Requirements.push({ itemPath: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Ash.ITEM_Resources_Wood_Ash", amount: 2 });
      renderRightInspector();
    });
    for (const inp of body.querySelectorAll("[data-req-path]")) {
      inp.addEventListener("input", () => (state.bpd.Requirements[Number(inp.dataset.reqPath)].itemPath = inp.value));
    }
    for (const inp of body.querySelectorAll("[data-req-amt]")) {
      inp.addEventListener("input", () => (state.bpd.Requirements[Number(inp.dataset.reqAmt)].amount = Math.max(1, Number(inp.value) || 1)));
    }
    for (const btn of body.querySelectorAll("[data-req-del]")) {
      btn.addEventListener("click", () => {
        state.bpd.Requirements.splice(Number(btn.dataset.reqDel), 1);
        renderRightInspector();
      });
    }
    body.querySelector(".pb-extra-schema")?.addEventListener("toggle", (e) => {
      state.showAllUsmapFields = e.target.open;
    });
    for (const inp of body.querySelectorAll("[data-extra-str]")) {
      inp.addEventListener("input", () => (state.bpd.extraFields[inp.dataset.extraStr] = inp.value));
    }
    for (const inp of body.querySelectorAll("[data-extra-bool]")) {
      inp.addEventListener("change", () => (state.bpd.extraFields[inp.dataset.extraBool] = inp.checked));
    }

    body.querySelector("#pb-ue-proj")?.addEventListener("change", (e) => (state.selectedUproject = e.target.value));
    body.querySelector("#pb-ue-pick-proj")?.addEventListener("click", async () => {
      const picked = await api.pickUe5Project?.();
      if (picked && !picked.canceled && picked.uprojectPath) {
        state.selectedUproject = picked.uprojectPath;
        await loadUsmapAndUe5();
      }
    });

    body.querySelector("#pb-export-rs-btn")?.addEventListener("click", () => exportRuneSchemaPropMod({ runCook: false }));
    body.querySelector("#pb-export-cook-btn")?.addEventListener("click", () => exportRuneSchemaPropMod({ runCook: true }));
  }

  renderShell();

  // Prop Builder Ctrl+Z (Undo) and Ctrl+Y / Ctrl+Shift+Z (Redo)
  window.addEventListener("keydown", (ev) => {
    if (!isOpen) return;
    const tag = ev.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const ctrl = ev.ctrlKey || ev.metaKey;
    const key = (ev.key || "").toLowerCase();
    if (ctrl && key === "z" && !ev.shiftKey) {
      ev.preventDefault();
      undoPropAction();
    } else if (ctrl && (key === "y" || (key === "z" && ev.shiftKey))) {
      ev.preventDefault();
      redoPropAction();
    }
  });

  function openPropBuilder() {
    isOpen = true;
    rootEl.hidden = false;
    document.documentElement.classList.add("is-prop-builder-open");
    initThreeViewport();
    syncViewportTheme();
    resizeViewport();
    startLoop();
    loadUsmapAndUe5();
    renderLeftToolBody();
    renderRightInspector();
    onStateChange?.();
  }

  function closePropBuilder() {
    if (!isOpen) return;
    isOpen = false;
    rootEl.hidden = true;
    document.documentElement.classList.remove("is-prop-builder-open");
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    onStateChange?.();
  }

  return {
    open: openPropBuilder,
    close: closePropBuilder,
    isOpen: () => isOpen,
    syncTheme: syncViewportTheme,
    setToolTab: (tab) => {
      state.toolTab = tab;
      for (const t of rootEl.querySelectorAll("[data-pb-tab]")) t.classList.toggle("is-active", t.dataset.pbTab === tab);
      if (tab === "collision") setInteractionMode("collision");
      else if (tab === "paint") setInteractionMode("paint");
      else if (tab === "warp") setInteractionMode("sculpt");
      else setInteractionMode("orbit");
      rebuildCollisionOverlay();
      renderLeftToolBody();
    },
    setPieceMode: (mode) => applyPieceModeDefaults(mode),
    undo: undoPropAction,
    redo: redoPropAction,
    savePropProject,
    openPropProjectFromDisk,
    openPropProjectDocument,
    loadScaleReference,
    capturePropIcon,
    getState: () => ({
      isOpen,
      propName: state.propName,
      pieceMode: state.pieceMode,
      stats: state.stats,
      usmapFile: state.usmapSchema?.usmapFile || "",
      usmapFieldCount: state.usmapSchema?.buildingPieceFields?.length || 0,
      vanillaStationsCount: state.usmapSchema?.vanillaStations?.length || 0,
      ue5Engine: state.ue5Env?.selectedEngine?.versionLabel || "",
      ue5ProjectCount: state.ue5Env?.projects?.length || 0,
      retocAvailable: Boolean(state.ue5Env?.retocAvailable),
      refKey: state.refKey,
      toolTab: state.toolTab,
      collisionMode: state.collision.mode,
      collisionPrimitiveCount: state.collision.primitives.length,
      undoCount: historyUndoStack.length,
      redoCount: historyRedoStack.length,
    }),
  };
}
