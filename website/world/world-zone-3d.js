import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { uePoint, worldPoint } from "./world-transforms.js";
import { ueTransformToThreeMatrix4 } from "../basebuilder-transforms.js";

/**
 * Interactive 3D Zone View (Terrain + Painted Splatmap + Instanced Trees/Props/Buildings)
 * Streams real UE 5.6 World Partition zones extracted on demand from the local game paks,
 * provides Game Look daylight/dusk/night atmosphere, terrain raycast ground-snapping,
 * live ground XYZ coordinates, and a right-click World Context Menu ("Build here...",
 * "Place Current Build Here...", "Look here", "Load 3D Zone Centered Here", "Copy spot").
 */
export function createWorldZone3d({
  scene,
  renderer,
  getCamera,
  controls,
  originCm,
  onStatus = () => {},
  onNotice = () => {},
  onBuildHere = () => {},
  onPlaceBuildHere = () => {},
  onShow2dMap = () => {},
  onCameraMoved = () => {},
}) {
  const root = new THREE.Group();
  root.name = "WorldZone3D";
  root.visible = false;
  scene.add(root);

  const terrainGroup = new THREE.Group();
  terrainGroup.name = "ZoneTerrain";
  root.add(terrainGroup);

  const layerGroups = {
    trees: new THREE.Group(),
    buildings: new THREE.Group(),
    roads: new THREE.Group(),
    scenery: new THREE.Group(),
    saveBuildings: new THREE.Group(),
    resources: new THREE.Group(),
    lights: new THREE.Group(),
    npcs: new THREE.Group(),
  };
  for (const [k, g] of Object.entries(layerGroups)) {
    g.name = `ZoneLayer_${k}`;
    root.add(g);
  }
  const activePointLights = [];
  const activeLightSprites = [];

  // Dedicated Game Look atmosphere lights (only active when 3D Zone is visible & Game Look enabled)
  const zoneLights = new THREE.Group();
  zoneLights.name = "ZoneAtmosphereLights";
  const hemiLight = new THREE.HemisphereLight(0xd9ecff, 0x3a4d29, 0.95);
  const sunLight = new THREE.DirectionalLight(0xfff2d8, 1.35);
  sunLight.position.set(120, 180, 90);
  zoneLights.add(hemiLight, sunLight);
  zoneLights.visible = false;
  root.add(zoneLights);

  function loadImageSafe(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  async function buildRichZoneTerrainTexture(data) {
    const splatImg = data?.terrainSplatUrl ? await loadImageSafe(data.terrainSplatUrl) : null;
    if (!splatImg) return null;

    const size = 1024;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    // 1. Draw the TRUE UE5 ULandscapeComponent weightmap + real tiled game ground texture (sand, grass, dirt, rock, ash)
    ctx.drawImage(splatImg, 0, 0, size, size);

    // 2. Add subtle neutral tactile micro-grain (zero green color bias so desert sand/ash/snow stay true!)
    const imgData = ctx.getImageData(0, 0, size, size);
    const d = imgData.data;
    let seed = 1337;
    const isDesert = data?.biomeProfile === "desert";
    const fineAmp = isDesert ? 8 : 11;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const fine = ((seed >>> 24) / 255 - 0.5) * fineAmp;
        const macro = (Math.sin(x * 0.08) * Math.cos(y * 0.08) + Math.sin((x + y) * 0.04)) * 3.0;
        const n = fine + macro;
        d[i] = Math.max(0, Math.min(255, d[i] + n));
        d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
        d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
      }
    }
    ctx.putImageData(imgData, 0, 0);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.flipY = false;
    tex.needsUpdate = true;
    return tex;
  }

  function formatNpcDisplayName(rawName) {
    let s = String(rawName || "NPC")
      .replace(/^(NPC|SpawnPoint|Character\s+Station)\s+/i, "")
      .replace(/\s+(FTUE|Brynmoor|v\d+|0\d+)$/gi, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim();
    return s || "NPC";
  }

  function buildNpcLabelSprite(text, kind) {
    const isMajorNpc = kind === "npc";
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const font = isMajorNpc ? "600 20px 'Segoe UI', system-ui, sans-serif" : "500 16px 'Segoe UI', system-ui, sans-serif";
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(text).width);
    canvas.width = Math.max(76, tw + 24);
    canvas.height = isMajorNpc ? 36 : 30;
    ctx.font = font;
    ctx.fillStyle = isMajorNpc ? "rgba(14, 16, 21, 0.88)" : "rgba(14, 16, 21, 0.72)";
    ctx.strokeStyle = isMajorNpc ? "rgba(214, 180, 110, 0.82)" : "rgba(130, 178, 148, 0.52)";
    ctx.lineWidth = isMajorNpc ? 2 : 1.5;
    ctx.beginPath();
    ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isMajorNpc ? "#f5ebd3" : "#cfd9e6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
    const sp = new THREE.Sprite(mat);
    const aspect = canvas.width / canvas.height;
    const h = isMajorNpc ? 0.68 : 0.42;
    sp.scale.set(aspect * h, h, 1);
    return sp;
  }

  function populateZoneNpcs(npcList) {
    if (!Array.isArray(npcList) || !npcList.length) return;
    const npcGeo = new THREE.CapsuleGeometry(0.28, 1.05, 6, 12);
    const spawnGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.55, 10);
    const ringGeo = new THREE.RingGeometry(0.42, 0.54, 24);
    ringGeo.rotateX(-Math.PI / 2);

    const colors = {
      npc: 0xd9b66c,
      creature: 0x6ec490,
      spawner: 0x8fb39e,
    };

    for (const npc of npcList) {
      if (!Array.isArray(npc.p) || npc.p.length < 3) continue;
      // Skip auxiliary Character Station helper markers when real NPC actor exists
      if (/^Character\s+Station/i.test(String(npc.name || ""))) continue;
      const kind = npc.kind || "npc";
      const isMajorNpc = kind === "npc";
      const col = colors[kind] || colors.npc;
      const pos = uePoint(npc.p, originCm);
      const grp = new THREE.Group();
      grp.position.copy(pos);

      const body = new THREE.Mesh(
        isMajorNpc ? npcGeo : spawnGeo,
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0.05 })
      );
      body.position.y = isMajorNpc ? 0.85 : 0.3;
      grp.add(body);

      if (isMajorNpc) {
        const ring = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.82 })
        );
        ring.position.y = 0.06;
        grp.add(ring);
      }

      const label = buildNpcLabelSprite(formatNpcDisplayName(npc.name), kind);
      label.position.y = isMajorNpc ? 2.25 : 1.05;
      grp.add(label);

      layerGroups.npcs.add(grp);
    }
  }

  let sharedLightGlowTex = null;
  function getLightGlowTexture() {
    if (sharedLightGlowTex) return sharedLightGlowTex;
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, "rgba(255, 250, 230, 1.0)");
    grad.addColorStop(0.28, "rgba(255, 205, 130, 0.72)");
    grad.addColorStop(0.62, "rgba(255, 155, 70, 0.22)");
    grad.addColorStop(1, "rgba(255, 120, 40, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    sharedLightGlowTex = new THREE.CanvasTexture(c);
    sharedLightGlowTex.colorSpace = THREE.SRGBColorSpace;
    return sharedLightGlowTex;
  }

  function formatResourceDisplayName(rawName, category) {
    const raw = String(rawName || category || "Resource");
    if (/RuneEssenceGeyser/i.test(raw)) return "Rune Geyser";
    if (/RuneEssence/i.test(raw)) return "Rune Essence";
    if (/OreNode\s+Stone/i.test(raw)) return "Stone Vein";
    if (/SongStone/i.test(raw)) return "Song Stone";
    if (/BuriedChest/i.test(raw)) return "Buried Chest";
    if (/LootChest/i.test(raw)) return "Loot Chest";
    if (/LoreItem/i.test(raw)) return "Lore Scroll";
    if (/RedberryBush/i.test(raw)) return "Redberry Bush";
    let s = raw
      .replace(/^(Spawner|Resource|Node|Pickup|Gatherable|Mineable|World|OreNode|MiningRock)\s+/i, "")
      .replace(/\s+(Node|Spawner|Pickup|Static|Prefab|Tier\d+|World|FTUE|v\d+|0\d+|[A-Z])$/gi, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim();
    return s || (category ? category[0].toUpperCase() + category.slice(1) : "Resource");
  }

  function buildResourceLabelSprite(text, hexCss) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const font = "600 15px 'Segoe UI', system-ui, sans-serif";
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(text).width);
    canvas.width = Math.max(68, tw + 22);
    canvas.height = 28;
    ctx.font = font;
    ctx.fillStyle = "rgba(14, 17, 22, 0.84)";
    ctx.strokeStyle = hexCss;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#eef3fa";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
    const sp = new THREE.Sprite(mat);
    const aspect = canvas.width / canvas.height;
    sp.scale.set(aspect * 0.42, 0.42, 1);
    return sp;
  }

  function populateZoneResources(resourceList) {
    if (!Array.isArray(resourceList) || !resourceList.length) return;
    const palette = {
      ore: { hex: 0xe69c4c, css: "rgba(230, 156, 76, 0.88)", label: true, size: 0.46 },
      rune: { hex: 0x6dc3ff, css: "rgba(109, 195, 255, 0.90)", label: true, size: 0.52 },
      chest: { hex: 0xf7d06b, css: "rgba(247, 208, 107, 0.92)", label: true, size: 0.5 },
      stone: { hex: 0xc2b6a3, css: "rgba(194, 182, 163, 0.76)", label: false, size: 0.28 },
      herb: { hex: 0x7ce06b, css: "rgba(124, 224, 107, 0.84)", label: true, size: 0.36 },
      forage: { hex: 0xeb749a, css: "rgba(235, 116, 154, 0.84)", label: true, size: 0.34 },
      wood: { hex: 0xb89066, css: "rgba(184, 144, 102, 0.68)", label: false, size: 0.22 },
    };

    const byCat = new Map();
    for (const r of resourceList) {
      if (!Array.isArray(r.p) || r.p.length < 3) continue;
      const cat = palette[r.category] ? r.category : "stone";
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(r);
    }

    const gemGeo = new THREE.OctahedronGeometry(1, 0);
    const tmpMat = new THREE.Matrix4();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();
    let labelCount = 0;

    for (const [cat, list] of byCat.entries()) {
      const style = palette[cat];
      const mat = new THREE.MeshStandardMaterial({
        color: style.hex,
        emissive: style.hex,
        emissiveIntensity: 0.35,
        roughness: 0.35,
        metalness: 0.15,
      });
      const im = new THREE.InstancedMesh(gemGeo, mat, list.length);
      im.frustumCulled = false;

      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const pt = uePoint(r.p, originCm);
        tmpPos.set(pt.x, pt.y + style.size * 1.15, pt.z);
        tmpScale.set(style.size * 0.72, style.size * 1.15, style.size * 0.72);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        im.setMatrixAt(i, tmpMat);

        if (style.label && labelCount < 180) {
          const sp = buildResourceLabelSprite(formatResourceDisplayName(r.name, cat), style.css);
          sp.position.set(pt.x, pt.y + style.size * 2.55 + 0.25, pt.z);
          layerGroups.resources.add(sp);
          labelCount++;
        }
      }
      im.instanceMatrix.needsUpdate = true;
      layerGroups.resources.add(im);
    }
  }

  function populateZoneLights(lightList, focusCm) {
    activePointLights.length = 0;
    activeLightSprites.length = 0;
    if (!Array.isArray(lightList) || !lightList.length) return;

    const glowTex = getLightGlowTexture();
    const fx = Number(focusCm?.[0] ?? 11000);
    const fy = Number(focusCm?.[1] ?? 185000);

    // Sort so closest/hero camp & temple lights get real Three.js PointLights (up to 14 real dynamic lights for 60 FPS)
    const ranked = lightList
      .filter((l) => Array.isArray(l.p) && l.p.length >= 3)
      .map((l) => ({
        ...l,
        dist: Math.hypot((l.p[0] || 0) - fx, (l.p[1] || 0) - fy),
      }))
      .sort((a, b) => a.dist - b.dist);

    for (let i = 0; i < ranked.length; i++) {
      const l = ranked[i];
      const pos = uePoint(l.p, originCm);
      const r = (l.c?.[0] ?? 255) / 255;
      const g = (l.c?.[1] ?? 192) / 255;
      const b = (l.c?.[2] ?? 112) / 255;
      const col = new THREE.Color(r, g, b);
      const baseInt = Math.max(1.2, Math.min(8.5, Number(l.intensity) || 4.0));
      const distMeters = Math.max(4, Math.min(28, (Number(l.radius) || 950) / 100));

      // Soft additive light halo sprite for every extracted light source
      const spMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: col,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
      });
      const sp = new THREE.Sprite(spMat);
      sp.position.copy(pos);
      const haloSize = l.kind === "fire" ? 1.55 : 1.95;
      sp.scale.set(haloSize, haloSize, 1);
      sp.userData.baseScale = haloSize;
      layerGroups.lights.add(sp);
      activeLightSprites.push(sp);

      // Real dynamic PointLight on the 14 closest lights so tents, campfires & stonework catch real firelight!
      if (i < 14) {
        const pl = new THREE.PointLight(col, baseInt * 2.4, distMeters * 1.4, 1.6);
        pl.position.set(pos.x, pos.y + 0.35, pos.z);
        pl.userData.baseIntensity = baseInt;
        layerGroups.lights.add(pl);
        activePointLights.push(pl);
      }
    }
    syncDynamicLightLevels();
  }

  function syncDynamicLightLevels() {
    const mult =
      lookMode === "game_night" ? 5.2
      : lookMode === "game_dusk" ? 3.2
      : lookMode === "studio_dark" ? 3.8
      : 1.4;
    const spriteOpacity =
      lookMode === "game_night" ? 0.92
      : lookMode === "game_dusk" ? 0.78
      : lookMode === "studio_dark" ? 0.85
      : 0.42;
    const spriteScaleMul =
      lookMode === "game_night" ? 1.35
      : lookMode === "game_dusk" ? 1.15
      : 0.85;
    for (const pl of activePointLights) {
      pl.intensity = (pl.userData.baseIntensity || 3.5) * mult;
    }
    for (const sp of activeLightSprites) {
      if (sp.material) sp.material.opacity = spriteOpacity;
      const bs = (sp.userData.baseScale || 1.6) * spriteScaleMul;
      sp.scale.set(bs, bs, 1);
    }
  }

  const draco = new DRACOLoader().setDecoderPath("./vendor/three/examples/jsm/libs/draco/");
  const loader = new GLTFLoader().setDRACOLoader(draco);

  let active = false;
  let currentZone = null;
  let terrainMeshes = [];
  let lookMode = "game_day"; // "game_day" | "game_dusk" | "game_night" | "studio_dark"
  let savedSceneBg = null;
  let savedSceneFog = null;
  let savedEnvIntensity = null;
  const savedHostLights = new Map();
  let zoneFastTravelItems = [];
  let loadSerial = 0;
  let disposed = false;
  let placeBuildMode = false;
  let placeBuildYawDeg = 0;
  let lastPlaceHitUe = null;

  // Interactive 3D World Placement Reticle (high-contrast dark-rimmed ring + glowing cyan/gold ring + yaw arrow)
  const placementReticle = new THREE.Group();
  placementReticle.name = "ZonePlacementReticle";
  placementReticle.visible = false;
  {
    const rimGeo = new THREE.RingGeometry(2.18, 2.94, 48);
    rimGeo.rotateX(-Math.PI / 2);
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0x141820,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
    });
    const rimRing = new THREE.Mesh(rimGeo, rimMat);
    rimRing.position.y = 0.13;
    rimRing.renderOrder = 24;

    const outerRingGeo = new THREE.RingGeometry(2.34, 2.78, 48);
    outerRingGeo.rotateX(-Math.PI / 2);
    const outerRingMat = new THREE.MeshBasicMaterial({
      color: 0x38d9ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
    outerRing.position.y = 0.15;
    outerRing.renderOrder = 26;

    const innerFillGeo = new THREE.CircleGeometry(2.18, 48);
    innerFillGeo.rotateX(-Math.PI / 2);
    const innerFillMat = new THREE.MeshBasicMaterial({
      color: 0x38d9ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.14,
      depthTest: false,
    });
    const innerFill = new THREE.Mesh(innerFillGeo, innerFillMat);
    innerFill.position.y = 0.12;
    innerFill.renderOrder = 23;

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 4.05);
    arrowShape.lineTo(-0.78, 2.75);
    arrowShape.lineTo(0.78, 2.75);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(-Math.PI / 2);
    const arrowMat = new THREE.MeshBasicMaterial({
      color: 0xf7d06b,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    const arrowMesh = new THREE.Mesh(arrowGeo, arrowMat);
    arrowMesh.position.y = 0.17;
    arrowMesh.renderOrder = 27;

    const pinGeo = new THREE.CylinderGeometry(0.09, 0.09, 1.9, 10);
    const pinMat = new THREE.MeshBasicMaterial({
      color: 0xf7d06b,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    const pinMesh = new THREE.Mesh(pinGeo, pinMat);
    pinMesh.position.y = 0.95;
    pinMesh.renderOrder = 27;

    placementReticle.add(innerFill, rimRing, outerRing, arrowMesh, pinMesh);
  }
  root.add(placementReticle);

  function setPlaceBuildMode(enabled, { notify = true } = {}) {
    placeBuildMode = Boolean(enabled) && active;
    placementReticle.visible = false;
    lastPlaceHitUe = null;
    const btn = hudEl.querySelector("#z3d-place-build-mode");
    if (btn) {
      btn.classList.toggle("rsdw-btn--active", placeBuildMode);
      btn.textContent = placeBuildMode ? "Placing… (Esc)" : "Place Build";
    }
    document.documentElement.classList.toggle("is-zone3d-placing", placeBuildMode);
    if (placeBuildMode) {
      closeContextMenu();
      if (notify) onNotice("Place Build active — aim at terrain, scroll to rotate yaw, click to place (Esc cancels)");
    } else if (coordsEl && !active) {
      coordsEl.hidden = true;
    }
    onCameraMoved();
  }

  // Clean single-row World View 3D HUD + Right-Click Context Menu + Live Ground Coords
  const hudEl = document.createElement("div");
  hudEl.className = "rsdw-zone3d-hud";
  hudEl.hidden = true;
  hudEl.innerHTML = `
    <div class="rsdw-zone3d-top-bar">
      <div class="rsdw-zone3d-left">
        <button type="button" id="z3d-2d-map" class="rsdw-btn rsdw-btn--sm" title="Return to 2D World Map">&larr; 2D Map</button>
        <div class="rsdw-zone3d-badge">
          <span class="rsdw-zone3d-dot"></span>
          <strong id="z3d-title">3D Zone View</strong>
          <span id="z3d-meta" class="rsdw-muted"></span>
        </div>
      </div>
      <div class="rsdw-zone3d-controls">
        <select id="z3d-look-mode" class="rsdw-zone3d-select" title="World Lighting &amp; Time of Day">
          <option value="game_day">Daylight</option>
          <option value="game_dusk">Golden Dusk</option>
          <option value="game_night">Moonlit Night</option>
          <option value="studio_dark">Studio Dark</option>
        </select>
        <details id="z3d-goto-menu" class="rsdw-zone3d-dropdown">
          <summary class="rsdw-btn rsdw-btn--sm">Go to &#9662;</summary>
          <div class="rsdw-zone3d-dropdown__menu rsdw-zone3d-goto__menu">
            <div class="rsdw-zone3d-dropdown__head">Fast Travel in Zone</div>
            <div id="z3d-goto-list" class="rsdw-zone3d-goto__list"></div>
          </div>
        </details>
        <details id="z3d-layers-menu" class="rsdw-zone3d-dropdown">
          <summary class="rsdw-btn rsdw-btn--sm">Show &#9662;</summary>
          <div class="rsdw-zone3d-dropdown__menu">
            <div class="rsdw-zone3d-dropdown__head">Visible World Layers</div>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-trees" type="checkbox" checked /> <span>Trees &amp; Foliage</span></label>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-props" type="checkbox" checked /> <span>Buildings &amp; Props</span></label>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-save-buildings" type="checkbox" checked /> <span>Save Buildings (.sav)</span><em id="z3d-cnt-saves"></em></label>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-resources" type="checkbox" checked /> <span>Resource Nodes</span><em id="z3d-cnt-resources"></em></label>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-lights" type="checkbox" checked /> <span>World Lights</span><em id="z3d-cnt-lights"></em></label>
            <label class="rsdw-zone3d-toggle"><input id="z3d-vis-npcs" type="checkbox" checked /> <span>NPCs &amp; Wildlife</span><em id="z3d-cnt-npcs"></em></label>
          </div>
        </details>
        <button type="button" id="z3d-place-build-mode" class="rsdw-btn rsdw-btn--sm" title="Aim at the 3D terrain, scroll to rotate yaw, and click to drop your active build">Place Build</button>
        <button type="button" id="z3d-whole-region" class="rsdw-btn rsdw-btn--sm" title="Stream the full region in real time">Whole Region</button>
        <button type="button" id="z3d-drop-eye" class="rsdw-btn rsdw-btn--sm" title="Drop camera to ground eye-level">Ground View</button>
        <button type="button" id="z3d-toggle-palette" class="rsdw-btn rsdw-btn--sm" title="Show or hide Build Palette &amp; Inspector sidebars">Build Palette</button>
        <button type="button" id="z3d-to-builder" class="rsdw-btn rsdw-btn--sm rsdw-btn--primary" title="Return to Free Build Editor">Builder</button>
      </div>
    </div>
    <div id="z3d-loading-pill" class="rsdw-zone3d-loading" hidden></div>
    <div id="z3d-ground-coords" class="rsdw-zone3d-coords" hidden></div>
  `;

  const ctxMenu = document.createElement("div");
  ctxMenu.className = "rsdw-zone3d-ctx";
  ctxMenu.hidden = true;
  document.body.appendChild(ctxMenu);

  const stageEl = document.querySelector("#builder-stage") || document.body;
  stageEl.appendChild(hudEl);

  const titleEl = hudEl.querySelector("#z3d-title");
  const metaEl = hudEl.querySelector("#z3d-meta");
  const loadingEl = hudEl.querySelector("#z3d-loading-pill");
  const coordsEl = hudEl.querySelector("#z3d-ground-coords");
  const lookSel = hudEl.querySelector("#z3d-look-mode");

  function setLoadingMsg(msg) {
    if (!loadingEl) return;
    loadingEl.textContent = msg || "";
    loadingEl.hidden = !msg;
  }

  function syncHostSceneLights(scale, envScale = 1) {
    // Capture host scene's top-level lights once so Dusk/Night genuinely dims the daylight sun & ambient!
    for (const child of scene.children) {
      if (child === root || !child.isLight) continue;
      if (!savedHostLights.has(child)) {
        savedHostLights.set(child, child.intensity);
      }
      child.intensity = savedHostLights.get(child) * scale;
    }
    if (savedEnvIntensity === null && typeof scene.environmentIntensity === "number") {
      savedEnvIntensity = scene.environmentIntensity;
    }
    if (savedEnvIntensity !== null) {
      scene.environmentIntensity = savedEnvIntensity * envScale;
    }
  }

  function restoreHostSceneLights() {
    for (const [light, orig] of savedHostLights.entries()) {
      light.intensity = orig;
    }
    savedHostLights.clear();
    if (savedEnvIntensity !== null) {
      scene.environmentIntensity = savedEnvIntensity;
      savedEnvIntensity = null;
    }
  }

  function applyAtmosphere() {
    if (!active) {
      zoneLights.visible = false;
      restoreHostSceneLights();
      if (savedSceneBg !== null) {
        scene.background = savedSceneBg;
        savedSceneBg = null;
      }
      if (savedSceneFog !== null) {
        scene.fog = savedSceneFog;
        savedSceneFog = null;
      }
      return;
    }
    if (savedSceneBg === null) savedSceneBg = scene.background;
    if (savedSceneFog === null) savedSceneFog = scene.fog;

    if (lookMode === "studio_dark") {
      zoneLights.visible = false;
      restoreHostSceneLights();
      scene.background = savedSceneBg;
      scene.fog = null;
    } else if (lookMode === "game_dusk") {
      zoneLights.visible = true;
      syncHostSceneLights(0.32, 0.42);
      hemiLight.color.setHex(0xffb57d);
      hemiLight.groundColor.setHex(0x28211b);
      hemiLight.intensity = 0.72;
      sunLight.color.setHex(0xff8a3d);
      sunLight.intensity = 1.55;
      sunLight.position.set(-160, 62, 110);
      scene.background = new THREE.Color(0xb67552);
      scene.fog = new THREE.FogExp2(0xaa6f50, 0.0041);
    } else if (lookMode === "game_night") {
      zoneLights.visible = true;
      syncHostSceneLights(0.08, 0.14);
      hemiLight.color.setHex(0x4b6ca6);
      hemiLight.groundColor.setHex(0x0b1018);
      hemiLight.intensity = 0.56;
      sunLight.color.setHex(0x88b2f2);
      sunLight.intensity = 0.78;
      sunLight.position.set(90, 140, -100);
      scene.background = new THREE.Color(0x0c1322);
      scene.fog = new THREE.FogExp2(0x0e1628, 0.0052);
    } else {
      // Game Look (Day) — biome-aware warm fill so desert sand, volcanic ash, and woodland grass render naturally
      zoneLights.visible = true;
      restoreHostSceneLights();
      const biome = currentZone?.biomeProfile || "woodland";
      const isDesert = biome === "desert";
      const isAsh = biome === "ash";
      hemiLight.color.setHex(isDesert ? 0xffe8c2 : isAsh ? 0xd9cfc8 : 0xcce6ff);
      hemiLight.groundColor.setHex(isDesert ? 0x6b5234 : isAsh ? 0x36302c : 0x2a3d20);
      hemiLight.intensity = isDesert ? 0.22 : 0.28;
      sunLight.color.setHex(isDesert ? 0xffefd0 : 0xfff0d4);
      sunLight.intensity = isDesert ? 0.24 : 0.32;
      sunLight.position.set(120, 190, 95);
      scene.background = new THREE.Color(isDesert ? 0xcfe0f0 : isAsh ? 0x9aa0a8 : 0xb8d6ef);
      scene.fog = new THREE.FogExp2(isDesert ? 0xd8c8ae : isAsh ? 0x96999e : 0xbed9ee, isDesert ? 0.0018 : 0.0024);
    }
    syncDynamicLightLevels();
  }

  function renderFastTravelMenu(zoneData, saveClusters = []) {
    const listEl = hudEl.querySelector("#z3d-goto-list");
    if (!listEl) return;
    const items = [];
    if (Array.isArray(zoneData?.focusCm)) {
      items.push({
        label: `${zoneData.name || "Zone"} Center`,
        tag: "Zone",
        pos: zoneData.focusCm,
      });
    }
    const seenNames = new Set();
    for (const npc of zoneData?.npcs || []) {
      if (npc.kind !== "npc" || !Array.isArray(npc.p)) continue;
      const raw = String(npc.name || "");
      if (/^(Character\s+Station|Enemy\s+Campfire|Quest\s+Trigger)/i.test(raw)) continue;
      if (/(In\s+Game\s+Time|Quest$|Manager$|Controller$|Helper$|Spawner$)/i.test(raw)) continue;
      const label = formatNpcDisplayName(raw);
      if (/(In Game Time|Quest$|Manager$|Controller$)/i.test(label)) continue;
      const key = label.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      items.push({ label, tag: "NPC", pos: npc.p });
      if (items.length >= 10) break;
    }
    for (const cl of saveClusters || []) {
      if (!Array.isArray(cl.centerCm)) continue;
      items.push({
        label: cl.name || "Player Base",
        tag: `${cl.pieceCount || ""} pcs`.trim(),
        pos: cl.centerCm,
      });
    }
    const heroRes = (zoneData?.resources || []).filter((r) => (r.category === "rune" || r.category === "chest") && Array.isArray(r.p));
    for (const r of heroRes.slice(0, 4)) {
      const label = formatResourceDisplayName(r.name, r.category);
      items.push({ label, tag: r.category === "rune" ? "Rune" : "Chest", pos: r.p });
    }
    zoneFastTravelItems = items;
    listEl.textContent = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "rsdw-zone3d-goto__empty";
      empty.textContent = "No landmarks in this zone";
      listEl.appendChild(empty);
      return;
    }
    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rsdw-zone3d-goto__item";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = item.label;
      const tagEl = document.createElement("em");
      tagEl.textContent = item.tag;
      btn.append(nameSpan, tagEl);
      btn.addEventListener("click", () => {
        const menu = hudEl.querySelector("#z3d-goto-menu");
        if (menu) menu.open = false;
        dropCameraToGround(item.pos);
        onNotice(`Teleported to ${item.label}`);
      });
      listEl.appendChild(btn);
    }
  }

  // Shared texture deduplication & downscaler cache (keeps Whole Region 120-mesh / 16k-instance VRAM under ~60 MB!)
  const zoneTexCache = new Map();
  const downscaleCanvas = document.createElement("canvas");
  const downscaleCtx = downscaleCanvas.getContext("2d");

  function optimizeZoneBaseMap(origTex, maxDim = 512) {
    if (!origTex || !origTex.image) return origTex;
    const key = origTex.name ? `${origTex.name}@${maxDim}` : "";
    if (key && zoneTexCache.has(key)) {
      origTex.dispose?.();
      return zoneTexCache.get(key);
    }
    const img = origTex.image;
    const w = img.width || img.naturalWidth || 0;
    const h = img.height || img.naturalHeight || 0;
    if (w > maxDim || h > maxDim) {
      const scale = maxDim / Math.max(w, h);
      const nw = Math.max(32, Math.round(w * scale));
      const nh = Math.max(32, Math.round(h * scale));
      const c = document.createElement("canvas");
      c.width = nw;
      c.height = nh;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, nw, nh);
      const small = new THREE.CanvasTexture(c);
      small.name = origTex.name || "";
      small.colorSpace = THREE.SRGBColorSpace;
      small.wrapS = origTex.wrapS;
      small.wrapT = origTex.wrapT;
      small.flipY = origTex.flipY;
      small.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      small.needsUpdate = true;
      origTex.dispose?.();
      if (key) zoneTexCache.set(key, small);
      return small;
    }
    origTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    if (key) zoneTexCache.set(key, origTex);
    return origTex;
  }

  function clearZoneObjects() {
    const disposeGroup = (grp) => {
      while (grp.children.length) {
        const c = grp.children.pop();
        c.traverse((o) => {
          o.geometry?.dispose?.();
          for (const m of [o.material].flat().filter(Boolean)) {
            for (const val of Object.values(m)) {
              if (val?.isTexture && ![...zoneTexCache.values()].includes(val)) {
                val.dispose?.();
              }
            }
            m.dispose?.();
          }
        });
      }
    };
    disposeGroup(terrainGroup);
    for (const g of Object.values(layerGroups)) disposeGroup(g);
    activePointLights.length = 0;
    activeLightSprites.length = 0;
    terrainMeshes = [];
  }

  function ueRotToThreeQuat(pitchDeg, yawDeg, rollDeg) {
    // UE LH -> Three.js RH (X_t = X_ue, Y_t = Z_ue, Z_t = Y_ue)
    const p = THREE.MathUtils.degToRad(Number(pitchDeg) || 0);
    const y = THREE.MathUtils.degToRad(Number(yawDeg) || 0);
    const r = THREE.MathUtils.degToRad(Number(rollDeg) || 0);
    // Construct UE rotation matrix and basis-swap Y<->Z (matches ueMatrix in world-transforms.js)
    const cp = Math.cos(p), sp = Math.sin(p);
    const cy = Math.cos(y), sy = Math.sin(y);
    const cr = Math.cos(r), sr = Math.sin(r);
    // UE FRotationMatrix (Row-vector -> transpose to column-vector)
    const m00 = cp * cy;
    const m01 = sr * sp * cy - cr * sy;
    const m02 = -(cr * sp * cy + sr * sy);
    const m10 = cp * sy;
    const m11 = sr * sp * sy + cr * cy;
    const m12 = -(cr * sp * sy - sr * cy);
    const m20 = sp;
    const m21 = -sr * cp;
    const m22 = cr * cp;
    const mat = new THREE.Matrix4().set(
      m00, m02, m01, 0,
      m20, m22, m21, 0,
      m10, m12, m11, 0,
      0, 0, 0, 1
    );
    return new THREE.Quaternion().setFromRotationMatrix(mat);
  }

  function raycastGround(ray) {
    if (!active || !terrainMeshes.length) return null;
    const rc = new THREE.Raycaster();
    rc.ray.copy(ray);
    const hits = rc.intersectObjects(terrainMeshes, false);
    return hits[0] || null;
  }

  function sampleTerrainHeightAt(xCm, yCm) {
    const pt = uePoint([xCm, yCm, 0], originCm);
    const hit = raycastGround(new THREE.Ray(new THREE.Vector3(pt.x, 2000, pt.z), new THREE.Vector3(0, -1, 0)));
    if (!hit) return null;
    return worldPoint(hit.point, originCm)[2];
  }

  function dropCameraToGround(centerCm = null) {
    const cam = getCamera();
    if (!cam || !controls) return;
    const cx = centerCm?.[0] ?? currentZone?.focusCm?.[0] ?? 19582;
    const cy = centerCm?.[1] ?? currentZone?.focusCm?.[1] ?? 181310;
    const groundZ = sampleTerrainHeightAt(cx, cy) ?? centerCm?.[2] ?? currentZone?.focusCm?.[2] ?? -2500;
    const targetPt = uePoint([cx, cy, groundZ + 180], originCm); // 1.8m eye height target
    const camPt = uePoint([cx - 1800, cy - 1800, groundZ + 650], originCm); // 18m back, 6.5m above ground looking down the clearing/trees!
    cam.position.copy(camPt);
    controls.target.copy(targetPt);
    cam.near = 0.25;
    cam.far = Math.max(8000, cam.far);
    cam.lookAt(targetPt);
    cam.updateProjectionMatrix();
    controls.update();
    onCameraMoved();
  }

  async function loadZone(zoneId, { centerCm = null, radiusCm = 12000, wholeRegion = false, force = false } = {}) {
    const token = ++loadSerial;
    active = true;
    root.visible = true;
    hudEl.hidden = false;
    document.documentElement.classList.add("is-zone3d-active");
    applyAtmosphere();

    if (titleEl) titleEl.textContent = `Loading 3D Zone...`;
    if (metaEl) metaEl.textContent = "";
    setLoadingMsg(`Extracting 3D terrain, splatmap, trees & props for "${zoneId}" (cached permanently after first load)...`);
    onStatus(`Extracting 3D zone "${zoneId}"...`);

    try {
      const qs = new URLSearchParams();
      if (centerCm && Number.isFinite(centerCm[0]) && Number.isFinite(centerCm[1])) {
        qs.set("cx", String(Math.round(centerCm[0])));
        qs.set("cy", String(Math.round(centerCm[1])));
        if (Number.isFinite(centerCm[2])) qs.set("cz", String(Math.round(centerCm[2])));
      }
      if (radiusCm) qs.set("radius", String(Math.round(radiusCm)));
      if (wholeRegion) qs.set("whole", "1");
      if (force) qs.set("force", "1");
      const url = `/api/world-map/zone/${encodeURIComponent(zoneId)}${qs.toString() ? `?${qs.toString()}` : ""}`;
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      if (token !== loadSerial || disposed) return null;

      for (const tex of zoneTexCache.values()) tex.dispose?.();
      zoneTexCache.clear();
      clearZoneObjects();
      currentZone = data;
      applyAtmosphere();
      if (titleEl) titleEl.textContent = data.name || zoneId;
      if (metaEl) metaEl.textContent = `${(data.instanceCount || 0).toLocaleString()} props`;

      // 1. Load high-res displaced 3D terrain GLB + composite real Ashenfall roads & woodland micro-grain!
      setLoadingMsg(`Loading high-resolution 3D terrain for ${data.name || zoneId}...`);
      const texVer = encodeURIComponent(String(data.terrainTextureVersion || 1));
      const glbUrl = `${data.terrainGlbUrl}${data.terrainGlbUrl.includes("?") ? "&" : "?"}v=${texVer}`;
      const splatData = data.terrainSplatUrl
        ? { ...data, terrainSplatUrl: `${data.terrainSplatUrl}${data.terrainSplatUrl.includes("?") ? "&" : "?"}v=${texVer}` }
        : data;
      const [terrainGltf, richTex] = await Promise.all([
        loader.loadAsync(glbUrl),
        buildRichZoneTerrainTexture(splatData).catch(() => null),
      ]);
      if (token !== loadSerial || disposed) {
        richTex?.dispose?.();
        return null;
      }
      const tScene = terrainGltf.scene;
      // Offset terrain by -originCm so it sits in Builder's exact world space!
      tScene.position.set(-originCm[0] / 100, -originCm[2] / 100, -originCm[1] / 100);
      tScene.traverse((o) => {
        if (!o.isMesh) return;
        o.receiveShadow = true;
        if (o.material) {
          if (richTex) {
            o.material.map?.dispose?.();
            o.material.map = richTex;
          }
          if (o.material.color) o.material.color.setHex(0xffffff);
          o.material.roughness = 0.95;
          o.material.metalness = 0.0;
          o.material.envMapIntensity = 0.24;
          if (o.material.map) {
            o.material.map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
          }
          o.material.needsUpdate = true;
        }
        terrainMeshes.push(o);
      });
      terrainGroup.add(tScene);
      terrainGroup.updateMatrixWorld(true);

      // Drop camera right to ground eye-level immediately so user sees terrain while trees stream in!
      dropCameraToGround(centerCm || data.focusCm);

      // 2. Group instances by meshKey and stream hardware-instanced GLBs!
      const byMesh = new Map();
      for (const inst of data.instances || []) {
        if (!byMesh.has(inst.m)) byMesh.set(inst.m, []);
        byMesh.get(inst.m).push(inst);
      }

      const entries = [...byMesh.entries()];
      let loadedMeshes = 0;
      const originObj = { x: originCm[0], y: originCm[1], z: originCm[2] };
      const mat4 = new THREE.Matrix4();
      const childMat = new THREE.Matrix4();

      // Render NPCs, Harvestable Resource Nodes & Real UE5 World Lights immediately!
      populateZoneNpcs(data.npcs || []);
      populateZoneResources(data.resources || []);
      populateZoneLights(data.lights || [], centerCm || data.focusCm);
      renderFastTravelMenu(data, []);
      const cntResEl = hudEl.querySelector("#z3d-cnt-resources");
      const cntLightEl = hudEl.querySelector("#z3d-cnt-lights");
      const cntNpcEl = hudEl.querySelector("#z3d-cnt-npcs");
      if (cntResEl) cntResEl.textContent = data.resourceCount ? String(data.resourceCount) : "";
      if (cntLightEl) cntLightEl.textContent = data.lightCount ? String(data.lightCount) : "";
      if (cntNpcEl) cntNpcEl.textContent = data.npcCount ? String(data.npcCount) : "";
      // Also asynchronously load player-placed .sav buildings inside this zone onto the real 3D terrain!
      populateZoneSaveBuildings(data, token).catch(() => {});

      // Load in concurrent batches of 10 with 1-frame yield for fast SSD/HTTP-cache streaming at 60 FPS
      const BATCH = 10;
      for (let i = 0; i < entries.length; i += BATCH) {
        if (token !== loadSerial || disposed) return null;
        const slice = entries.slice(i, i + BATCH);
        setLoadingMsg(`Streaming 3D trees & props (${loadedMeshes}/${entries.length})...`);
        await Promise.allSettled(
          slice.map(async ([meshKey, instList]) => {
            const meta = data.meshes?.[meshKey];
            if (!meta?.file) return;
            const gltf = await loader.loadAsync(`${data.meshBaseUrl}${meta.file}`);
            if (token !== loadSerial || disposed) return;
            const cat = layerGroups[meta.category] ? meta.category : "scenery";
            const targetLayer = layerGroups[cat];
            const isFoliage = cat === "trees";
            // Check if ANY instance uses negative scale mirroring (e.g. Saradomin Temple walls/roofs s=[-1,1,1]!)
            const hasMirrored = instList.some((it) => ((it.s?.[0] ?? 1) * (it.s?.[1] ?? 1) * (it.s?.[2] ?? 1)) < 0);

            gltf.scene.updateMatrixWorld(true);
            const subMeshes = [];
            const meshNameStr = `${meshKey} ${meta.name || ""}`;
            const isLikelyHelperPlane = /(plane|quad|card|billboard|sprite|vfx|fx_|decal|icon|marker|widget|ui_|lightshaft|godray|fogsheet)/i.test(meshNameStr);
            gltf.scene.traverse((o) => {
              if (!o.isMesh || !o.geometry) return;
              // Skip untextured 2-triangle UE VFX/billboard/editor helper quads (prevents white floating squares!)
              const vertCount = o.geometry.attributes?.position?.count || 0;
              const matsArr = Array.isArray(o.material) ? o.material : [o.material];
              const hasAnyTex = matsArr.some((m) => Boolean(m?.map));
              if ((isLikelyHelperPlane || (cat === "scenery" && vertCount <= 6)) && !hasAnyTex) return;
              subMeshes.push(o);
            });

            for (const sub of subMeshes) {
              const mats = Array.isArray(sub.material) ? sub.material : [sub.material];
              const clonedMats = mats.map((m) => {
                const cm = m ? m.clone() : new THREE.MeshStandardMaterial({ color: 0x7a7e72, roughness: 0.9 });
                const mName = String(cm.name || "");
                const isGenuineGlow = /(fire|flame|ember|torch|lamp|lantern|glow|crystal|rune|lava|magma|portal|magic|light)/i.test(mName);
                const isTrunkOrBark = /(trunk|bark|wood|log|stump)/i.test(mName);
                const isMetalMat = /(metal|iron|steel|gold|brass|copper|bronze|silver|armor|armour|chain|blade)/i.test(mName);
                const isLeafMat = isFoliage && !isTrunkOrBark;

                // Free heavy secondary PBR textures (2K/4K normal/ORM/AO) on background zone props so Whole Region 120+ mesh streaming uses <60 MB VRAM!
                if (cm.normalMap) { cm.normalMap.dispose?.(); cm.normalMap = null; }
                if (cm.roughnessMap) { cm.roughnessMap.dispose?.(); cm.roughnessMap = null; }
                const hadMetalMap = Boolean(cm.metalnessMap);
                if (cm.metalnessMap) { cm.metalnessMap.dispose?.(); cm.metalnessMap = null; }
                if (cm.aoMap) { cm.aoMap.dispose?.(); cm.aoMap = null; }

                // Strip UE M_Master_Foliage/shader debug emissive parameters (prevents electric-blue leaves & washed-out white ferns!)
                if (!isGenuineGlow) {
                  if (cm.emissive) cm.emissive.setHex(0x000000);
                  if (cm.emissiveMap) { cm.emissiveMap.dispose?.(); cm.emissiveMap = null; }
                  cm.emissiveIntensity = 0;
                }

                // Deduplicate & downscale baseColor map to crisp 512px (or 384px for foliage) for instant 60 FPS GPU stability
                if (cm.map) {
                  cm.map = optimizeZoneBaseMap(cm.map, isLeafMat ? 384 : 512);
                }

                // Reset dark-green UE moss-tint scalar on textured bark trunks so natural wood bark shines through!
                if (isTrunkOrBark && cm.map && cm.color) {
                  cm.color.setHex(0xffffff);
                }

                // CRITICAL: When metalnessMap (ORM) is stripped, glTF defaults metallicFactor to 1.0 (pure mirror -> black stone!).
                // Force stone/wood/cloth/brick to metalness 0.0 so Saradomin Temple walls & roofs render naturally lit!
                if (hadMetalMap || !isMetalMat) {
                  cm.metalness = isMetalMat ? 0.28 : 0.0;
                }

                if (isLeafMat) {
                  cm.side = THREE.DoubleSide;
                  if (cm.map) {
                    cm.alphaTest = 0.35;
                    cm.transparent = false;
                    cm.depthWrite = true;
                  }
                  cm.roughness = Math.max(0.84, cm.roughness ?? 0.88);
                  cm.metalness = 0.0;
                  cm.envMapIntensity = 0.35;
                } else {
                  // Mirrored instances (det < 0, e.g. s=[-1,1,1]) flip triangle winding -> DoubleSide ensures proper front-facing & outward normals!
                  if (hasMirrored || cat === "buildings") cm.side = THREE.DoubleSide;
                  cm.roughness = Math.max(0.76, cm.roughness ?? 0.86);
                  cm.envMapIntensity = 0.48;
                }
                cm.needsUpdate = true;
                return cm;
              });

              const im = new THREE.InstancedMesh(sub.geometry, clonedMats.length === 1 ? clonedMats[0] : clonedMats, instList.length);
              im.castShadow = false;
              im.receiveShadow = true;
              im.frustumCulled = true;
              const subLocalMat = sub.matrixWorld.clone();

              for (let k = 0; k < instList.length; k++) {
                const it = instList[k];
                // Use battle-tested exact UE Z/Y/X rotation + basis swap + signed negative scale preservation!
                ueTransformToThreeMatrix4(
                  {
                    x: it.p[0],
                    y: it.p[1],
                    z: it.p[2],
                    pitch: it.r[0],
                    yaw: it.r[1],
                    roll: it.r[2],
                    scale_x: it.s[0] || 1,
                    scale_y: it.s[1] || 1,
                    scale_z: it.s[2] || 1,
                  },
                  originObj,
                  mat4
                );
                childMat.multiplyMatrices(mat4, subLocalMat);
                im.setMatrixAt(k, childMat);
              }
              im.instanceMatrix.needsUpdate = true;
              im.computeBoundingSphere();
              targetLayer.add(im);
            }
            loadedMeshes++;
          })
        );
      }

      if (token !== loadSerial || disposed) return null;
      setLoadingMsg("");
      const wholeBtn = hudEl.querySelector("#z3d-whole-region");
      if (wholeBtn) {
        wholeBtn.classList.toggle("rsdw-btn--success", Boolean(data.isWholeRegion));
        wholeBtn.textContent = data.isWholeRegion ? "Whole Region ✓" : "Whole Region";
      }
      if (metaEl) {
        const parts = [`${(data.instanceCount || 0).toLocaleString()} props`];
        if (data.resourceCount) parts.push(`${data.resourceCount} nodes`);
        if (data.lightCount) parts.push(`${data.lightCount} lights`);
        parts.push("RMB ground to build");
        metaEl.textContent = parts.join(" · ");
      }
      onStatus(`3D Zone Ready: ${data.name || zoneId} (${loadedMeshes} assets, ${(data.instanceCount || 0).toLocaleString()} instances)`);
      return data;
    } catch (err) {
      console.error("[WorldZone3D] loadZone failed:", err);
      if (token === loadSerial) {
        setLoadingMsg("");
        onNotice(`3D Zone load failed: ${err?.message || err}`);
      }
      return null;
    }
  }

  function hideZone() {
    setPlaceBuildMode(false, { notify: false });
    active = false;
    loadSerial++;
    root.visible = false;
    hudEl.hidden = true;
    ctxMenu.hidden = true;
    document.documentElement.classList.remove("is-zone3d-active");
    setLoadingMsg("");
    applyAtmosphere();
  }

  // Right-click ground context menu (short RMB click < 5px — never conflicts with Fly Cam RMB look!)
  const dom = renderer.domElement;
  let rmbStart = null;

  function hitGroundAtClient(clientX, clientY) {
    const rect = dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, getCamera());
    const hit = raycastGround(rc.ray);
    if (!hit) return null;
    return { hit, ue: worldPoint(hit.point, originCm) };
  }

  function closeContextMenu() {
    ctxMenu.hidden = true;
  }

  function openContextMenu(clientX, clientY, ueCoords) {
    const [ux, uy, uz] = ueCoords.map((n) => Math.round(n));
    ctxMenu.innerHTML = `
      <div class="rsdw-zone3d-ctx__coords">X ${ux} &nbsp;Y ${uy} &nbsp;Z ${uz}</div>
      <button type="button" data-z3d-act="build_here">&#128296; Build here...</button>
      <button type="button" data-z3d-act="place_build">&#127984; Place current build here...</button>
      <button type="button" data-z3d-act="look_here">&#128065; Look here / Ground view</button>
      <button type="button" data-z3d-act="load_here">&#127794; Load 3D zone centered here</button>
      <div class="rsdw-zone3d-ctx__sep"></div>
      <button type="button" data-z3d-act="copy_spot">&#128203; Copy this spot</button>
    `;
    ctxMenu.hidden = false;
    const mw = 230, mh = 210;
    const left = Math.min(window.innerWidth - mw - 12, Math.max(8, clientX));
    const top = Math.min(window.innerHeight - mh - 12, Math.max(8, clientY));
    ctxMenu.style.left = `${left}px`;
    ctxMenu.style.top = `${top}px`;

    for (const btn of ctxMenu.querySelectorAll("[data-z3d-act]")) {
      btn.addEventListener("click", () => {
        const act = btn.dataset.z3dAct;
        closeContextMenu();
        if (act === "build_here") {
          onBuildHere([ux, uy, uz]);
        } else if (act === "place_build") {
          onPlaceBuildHere([ux, uy, uz]);
        } else if (act === "look_here") {
          dropCameraToGround([ux, uy, uz]);
        } else if (act === "load_here") {
          loadZone(`spot-${ux}-${uy}`, { centerCm: [ux, uy, uz], radiusCm: 12000 });
        } else if (act === "copy_spot") {
          const text = `X ${ux} Y ${uy} Z ${uz}`;
          navigator.clipboard?.writeText?.(text).catch(() => {});
          onNotice(`Copied spot: ${text}`);
        }
      });
    }
  }

  const onPointerDown = (ev) => {
    if (!active) return;
    if (placeBuildMode && ev.button === 0) {
      const res = hitGroundAtClient(ev.clientX, ev.clientY);
      if (res) {
        ev.preventDefault();
        ev.stopPropagation();
        const ue = res.ue.map((n) => Math.round(n));
        const yaw = placeBuildYawDeg;
        setPlaceBuildMode(false, { notify: false });
        onPlaceBuildHere(ue, { yawDeltaDeg: yaw });
        return;
      }
    }
    if (ev.button === 0 && !ctxMenu.hidden && !ctxMenu.contains(ev.target)) {
      closeContextMenu();
    }
    if (ev.button === 2) {
      rmbStart = { x: ev.clientX, y: ev.clientY, t: performance.now() };
    }
  };

  const onPointerUp = (ev) => {
    if (!active || ev.button !== 2 || !rmbStart) return;
    const dist = Math.hypot(ev.clientX - rmbStart.x, ev.clientY - rmbStart.y);
    const dt = performance.now() - rmbStart.t;
    rmbStart = null;
    if (dist <= 5 && dt < 420) {
      if (placeBuildMode) {
        ev.preventDefault();
        setPlaceBuildMode(false, { notify: false });
        onNotice("Place Build cancelled");
        return;
      }
      const res = hitGroundAtClient(ev.clientX, ev.clientY);
      if (res) {
        ev.preventDefault();
        openContextMenu(ev.clientX, ev.clientY, res.ue);
      }
    }
  };

  let lastHoverTs = 0;
  const onPointerMove = (ev) => {
    if (!active || ev.buttons || !coordsEl) return;
    const now = performance.now();
    if (now - lastHoverTs < (placeBuildMode ? 18 : 45)) return;
    lastHoverTs = now;
    const res = hitGroundAtClient(ev.clientX, ev.clientY);
    if (res) {
      const [ux, uy, uz] = res.ue.map((n) => Math.round(n));
      if (placeBuildMode) {
        lastPlaceHitUe = [ux, uy, uz];
        placementReticle.position.copy(res.hit.point);
        placementReticle.rotation.y = THREE.MathUtils.degToRad(-placeBuildYawDeg);
        placementReticle.visible = true;
        coordsEl.textContent = `PLACE BUILD  ·  X ${ux}  Y ${uy}  Z ${uz}  ·  Yaw ${Math.round(placeBuildYawDeg)}°  (Scroll=Rotate · Click=Place · Esc=Cancel)`;
        coordsEl.hidden = false;
        onCameraMoved();
      } else {
        placementReticle.visible = false;
        coordsEl.textContent = `X ${ux}   Y ${uy}   Z ${uz}`;
        coordsEl.hidden = false;
      }
    } else {
      placementReticle.visible = false;
      coordsEl.hidden = true;
    }
  };

  const onWheel = (ev) => {
    if (!active || !placeBuildMode) return;
    ev.preventDefault();
    ev.stopPropagation();
    const step = ev.shiftKey ? 45 : 15;
    placeBuildYawDeg = (((placeBuildYawDeg + (ev.deltaY > 0 ? step : -step)) % 360) + 360) % 360;
    placementReticle.rotation.y = THREE.MathUtils.degToRad(-placeBuildYawDeg);
    if (lastPlaceHitUe && coordsEl) {
      const [ux, uy, uz] = lastPlaceHitUe;
      coordsEl.textContent = `PLACE BUILD  ·  X ${ux}  Y ${uy}  Z ${uz}  ·  Yaw ${Math.round(placeBuildYawDeg)}°  (Scroll=Rotate · Click=Place · Esc=Cancel)`;
    }
    onCameraMoved();
  };

  const onKeyDown = (ev) => {
    if (!active || !placeBuildMode) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      setPlaceBuildMode(false, { notify: false });
      onNotice("Place Build cancelled");
    } else if (ev.key === "r" || ev.key === "R") {
      ev.preventDefault();
      placeBuildYawDeg = (placeBuildYawDeg + 90) % 360;
      placementReticle.rotation.y = THREE.MathUtils.degToRad(-placeBuildYawDeg);
      if (lastPlaceHitUe && coordsEl) {
        const [ux, uy, uz] = lastPlaceHitUe;
        coordsEl.textContent = `PLACE BUILD  ·  X ${ux}  Y ${uy}  Z ${uz}  ·  Yaw ${Math.round(placeBuildYawDeg)}°  (Scroll=Rotate · Click=Place · Esc=Cancel)`;
      }
      onCameraMoved();
    }
  };

  const onContextMenu = (ev) => {
    if (active) ev.preventDefault();
  };

  dom.addEventListener("pointerdown", onPointerDown, true);
  dom.addEventListener("pointerup", onPointerUp);
  dom.addEventListener("pointermove", onPointerMove);
  dom.addEventListener("wheel", onWheel, { capture: true, passive: false });
  window.addEventListener("keydown", onKeyDown);
  dom.addEventListener("contextmenu", onContextMenu);
  document.addEventListener("pointerdown", (ev) => {
    if (!ctxMenu.hidden && !ctxMenu.contains(ev.target) && ev.target !== dom) closeContextMenu();
  });

  // HUD control bindings
  lookSel?.addEventListener("change", () => {
    lookMode = lookSel.value;
    applyAtmosphere();
  });
  hudEl.querySelector("#z3d-vis-trees")?.addEventListener("change", (e) => {
    layerGroups.trees.visible = e.target.checked;
  });
  hudEl.querySelector("#z3d-vis-props")?.addEventListener("change", (e) => {
    layerGroups.buildings.visible = e.target.checked;
    layerGroups.roads.visible = e.target.checked;
    layerGroups.scenery.visible = e.target.checked;
  });
  async function populateZoneSaveBuildings(zoneData, token) {
    const cntSavesEl = hudEl.querySelector("#z3d-cnt-saves");
    if (cntSavesEl) cntSavesEl.textContent = "";
    const api = window.rsdwDesktop;
    const bridge = window.__RSDW_DESKTOP_BRIDGE__;
    if (!api?.listWorldSaves || !api?.readWorldSave || !bridge?.resolveTarget) return;
    const minB = zoneData?.bounds?.min;
    const maxB = zoneData?.bounds?.max;
    if (!Array.isArray(minB) || !Array.isArray(maxB)) return;

    const selEl = document.getElementById("ws-save-select");
    let savPath = selEl?.value || "";
    if (!savPath) {
      const list = await api.listWorldSaves().catch(() => null);
      const saves = Array.isArray(list?.saves) ? list.saves : [];
      const best = saves.find((s) => s.pieceCount > 0);
      savPath = best?.filePath || "";
    }
    if (!savPath || token !== loadSerial || disposed) return;

    const save = await api.readWorldSave(savPath).catch(() => null);
    if (!save || token !== loadSerial || disposed) return;
    const allPieces = Array.isArray(save.buildJson?.pieces) ? save.buildJson.pieces : [];
    const inZone = allPieces.filter(
      (p) =>
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        p.x >= minB[0] &&
        p.x <= maxB[0] &&
        p.y >= minB[1] &&
        p.y <= maxB[1]
    );
    if (cntSavesEl) cntSavesEl.textContent = inZone.length ? String(inZone.length) : "0";
    if (!inZone.length) return;

    const byModel = new Map();
    for (const p of inZone) {
      const ref = p.piece_data_name || p.class_name || p.catalog_asset_stem || "";
      const target = bridge.resolveTarget(ref) || bridge.resolveTarget(p.catalog_asset_stem || "");
      const modelUrl = target?.model_path || "";
      if (!modelUrl) continue;
      if (!byModel.has(modelUrl)) byModel.set(modelUrl, []);
      byModel.get(modelUrl).push(p);
    }

    const originObj = { x: originCm[0], y: originCm[1], z: originCm[2] };
    const mat4 = new THREE.Matrix4();
    const childMat = new THREE.Matrix4();

    await Promise.allSettled(
      [...byModel.entries()].map(async ([modelUrl, list]) => {
        const gltf = await loader.loadAsync(modelUrl);
        if (token !== loadSerial || disposed) return;
        gltf.scene.updateMatrixWorld(true);
        const subs = [];
        gltf.scene.traverse((o) => {
          if (o.isMesh && o.geometry) subs.push(o);
        });
        for (const sub of subs) {
          const mats = (Array.isArray(sub.material) ? sub.material : [sub.material]).map((m) => {
            const cm = m ? m.clone() : new THREE.MeshStandardMaterial({ color: 0x9c8b72, roughness: 0.85 });
            cm.side = THREE.DoubleSide;
            return cm;
          });
          const im = new THREE.InstancedMesh(sub.geometry, mats.length === 1 ? mats[0] : mats, list.length);
          const subLocal = sub.matrixWorld.clone();
          for (let i = 0; i < list.length; i++) {
            const p = list[i];
            ueTransformToThreeMatrix4(
              {
                x: p.x,
                y: p.y,
                z: p.z,
                pitch: p.pitch || 0,
                yaw: p.yaw || 0,
                roll: p.roll || 0,
                scale_x: p.scale_x || 1,
                scale_y: p.scale_y || 1,
                scale_z: p.scale_z || 1,
              },
              originObj,
              mat4
            );
            childMat.multiplyMatrices(mat4, subLocal);
            im.setMatrixAt(i, childMat);
          }
          im.instanceMatrix.needsUpdate = true;
          im.computeBoundingSphere();
          layerGroups.saveBuildings.add(im);
        }
      })
    );

    // Subtle floating badge over each player-built base cluster inside this zone
    const zoneClusters = [];
    for (const c of save.clusters || []) {
      const cp = c.centerCm;
      if (!Array.isArray(cp) || cp.length < 3) continue;
      if (cp[0] < minB[0] || cp[0] > maxB[0] || cp[1] < minB[1] || cp[1] > maxB[1]) continue;
      zoneClusters.push(c);
      const pt = uePoint([cp[0], cp[1], (c.boundsCm?.max?.[2] ?? cp[2]) + 320], originCm);
      const sp = buildNpcLabelSprite(`${save.saveName}: ${c.name}`, "npc");
      sp.position.copy(pt);
      layerGroups.saveBuildings.add(sp);
    }
    if (zoneClusters.length) renderFastTravelMenu(zoneData, zoneClusters);
  }

  hudEl.querySelector("#z3d-vis-save-buildings")?.addEventListener("change", (e) => {
    layerGroups.saveBuildings.visible = e.target.checked;
  });
  hudEl.querySelector("#z3d-vis-resources")?.addEventListener("change", (e) => {
    layerGroups.resources.visible = e.target.checked;
  });
  hudEl.querySelector("#z3d-vis-lights")?.addEventListener("change", (e) => {
    layerGroups.lights.visible = e.target.checked;
  });
  hudEl.querySelector("#z3d-vis-npcs")?.addEventListener("change", (e) => {
    layerGroups.npcs.visible = e.target.checked;
  });
  hudEl.querySelector("#z3d-toggle-palette")?.addEventListener("click", (e) => {
    const open = window.__RSDW_WORLD_PALETTE_TOGGLE__?.();
    e.currentTarget.classList.toggle("rsdw-btn--active", Boolean(open));
  });
  hudEl.querySelector("#z3d-to-builder")?.addEventListener("click", () => {
    document.getElementById("desktop-nav-builder")?.click();
  });
  document.addEventListener("pointerdown", (ev) => {
    const lm = hudEl.querySelector("#z3d-layers-menu");
    if (lm?.open && !lm.contains(ev.target)) lm.open = false;
    const gm = hudEl.querySelector("#z3d-goto-menu");
    if (gm?.open && !gm.contains(ev.target)) gm.open = false;
  });
  hudEl.querySelector("#z3d-place-build-mode")?.addEventListener("click", () => {
    setPlaceBuildMode(!placeBuildMode);
  });
  hudEl.querySelector("#z3d-whole-region")?.addEventListener("click", () => {
    const baseId = currentZone?.baseZoneId || currentZone?.zoneId;
    if (!baseId) return;
    loadZone(baseId, {
      centerCm: currentZone?.focusCm || null,
      radiusCm: currentZone?.regionRadiusCm || 24000,
      wholeRegion: true,
    });
  });
  hudEl.querySelector("#z3d-drop-eye")?.addEventListener("click", () => dropCameraToGround());
  hudEl.querySelector("#z3d-2d-map")?.addEventListener("click", () => {
    hideZone();
    onShow2dMap();
  });

  function lookAtWorld(camUe, targetUe) {
    const cam = getCamera();
    if (!cam || !controls) return;
    const camPt = uePoint(camUe, originCm);
    const tgtPt = uePoint(targetUe, originCm);
    cam.position.copy(camPt);
    controls.target.copy(tgtPt);
    cam.near = 0.25;
    cam.far = Math.max(8000, cam.far);
    cam.lookAt(tgtPt);
    cam.updateProjectionMatrix();
    controls.update();
    onCameraMoved();
  }

  const api = {
    loadZone,
    hideZone,
    isActive: () => active,
    isPlacingBuild: () => placeBuildMode,
    setPlaceBuildMode,
    getCurrentZone: () => currentZone,
    getFastTravelItems: () => zoneFastTravelItems.slice(),
    setLookMode: (mode) => {
      lookMode = mode;
      if (lookSel) lookSel.value = mode;
      applyAtmosphere();
    },
    raycastGround,
    sampleTerrainHeightAt,
    dropCameraToGround,
    lookAtWorld,
    dispose() {
      disposed = true;
      hideZone();
      for (const tex of zoneTexCache.values()) tex.dispose?.();
      zoneTexCache.clear();
      clearZoneObjects();
      root.removeFromParent();
      hudEl.remove();
      ctxMenu.remove();
      draco.dispose();
      dom.removeEventListener("pointerdown", onPointerDown, true);
      dom.removeEventListener("pointerup", onPointerUp);
      dom.removeEventListener("pointermove", onPointerMove);
      dom.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("keydown", onKeyDown);
      dom.removeEventListener("contextmenu", onContextMenu);
    },
  };
  window.__RSDW_ZONE3D__ = api;
  return api;
}
