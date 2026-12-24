import * as THREE from "three";
import { uePoint, worldPoint } from "./world-transforms.js";
import { intersectsXY, sectionFocus } from "./world-streaming.js";
import { createOverviewTile, createMapPoints, projectedMarkerDistance } from "./world-navigation-visuals.js";

function createRegionLabelSprite(text, { modded = false, isRealmRoot = false, accentColor = "", selected = false, elevMeters = null } = {}) {
  const label = String(text || "").trim();
  const elevTag = Number.isFinite(elevMeters) ? `${elevMeters >= 0 ? "+" : ""}${Math.round(elevMeters)}m` : "";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const fontSize = selected ? 18 : isRealmRoot ? 17 : 14;
  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, -apple-system, sans-serif`;
  const textW = Math.ceil(ctx.measureText(label).width);
  ctx.font = `600 11px ui-monospace, Consolas, monospace`;
  const elevW = elevTag ? Math.ceil(ctx.measureText(elevTag).width) + 10 : 0;
  const padX = 12;
  const w = Math.max(76, Math.min(460, textW + elevW + padX * 2 + 6));
  const h = selected ? 32 : isRealmRoot ? 30 : 24;
  canvas.width = w;
  canvas.height = h;

  // Crisp tactical military callout plate (chamfered corners + crosshair dot)
  const cut = 5;
  ctx.beginPath();
  ctx.moveTo(cut, 1.5);
  ctx.lineTo(w - 1.5, 1.5);
  ctx.lineTo(w - 1.5, h - cut);
  ctx.lineTo(w - cut, h - 1.5);
  ctx.lineTo(1.5, h - 1.5);
  ctx.lineTo(1.5, cut);
  ctx.closePath();

  const stroke = selected
    ? "#f6e2a8"
    : accentColor
      ? accentColor
      : modded
        ? "rgba(96, 212, 245, 0.85)"
        : "rgba(210, 186, 126, 0.62)";

  ctx.fillStyle = selected
    ? "rgba(24, 34, 28, 0.96)"
    : modded
      ? "rgba(12, 24, 36, 0.86)"
      : "rgba(18, 22, 19, 0.84)";
  ctx.fill();
  ctx.lineWidth = selected ? 2.2 : 1.4;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  // Small tactical diamond pip on left
  ctx.fillStyle = selected ? "#f6e2a8" : modded ? "#62d6f8" : "#d4b46a";
  ctx.fillRect(6, h / 2 - 2.5, 5, 5);

  ctx.font = `700 ${fontSize}px "Segoe UI", system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = selected ? "#ffffff" : accentColor || (modded ? "#d0f6ff" : "#efe5cc");
  ctx.fillText(label, 16, h / 2 + 0.5);

  if (elevTag) {
    ctx.font = `600 11px ui-monospace, Consolas, monospace`;
    ctx.textAlign = "right";
    ctx.fillStyle = selected ? "#d6c493" : "rgba(198, 206, 186, 0.78)";
    ctx.fillText(elevTag, w - 8, h / 2 + 0.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    sizeAttenuation: false,
  });
  const sprite = new THREE.Sprite(mat);
  const scaleH = selected ? 0.024 : isRealmRoot ? 0.022 : 0.017;
  sprite.scale.set(scaleH * (w / h), scaleH, 1);
  sprite.renderOrder = selected ? 112 : isRealmRoot ? 107 : 104;
  sprite.frustumCulled = false;
  return sprite;
}

export function createWorldOverview({ root, dataset, resources, originCm, getCamera, onStatus = () => {}, isBusy = () => false }) {
  const tiles = new Map(), errors = new Map(), owners = new Set();
  let generation = 0, loading = null, area = "all", selectedSectionId = "", covered = new Set(), enabled = true, terrainVisible = true, markerVisible = true, paperTheme = false;

  function createMilitaryTopoMaterial(origMat, minY, maxY, { paperMode = false } = {}) {
    const hasMap = Boolean(origMat?.map);
    const hasAlphaTex = Boolean(origMat?.map && origMat?.alphaMode !== "OPAQUE" && (origMat?.alphaTest > 0 || origMat?.transparent));
    const uniforms = {
      uMinY: { value: Number.isFinite(minY) ? minY : -80 },
      uMaxY: { value: Number.isFinite(maxY) && maxY > minY + 1 ? maxY : (minY || -80) + 180 },
      uMapTex: { value: origMat?.map || null },
      uHasMap: { value: hasMap ? 1.0 : 0.0 },
      uUseAlphaMask: { value: hasAlphaTex ? 1.0 : 0.0 },
      uPaperMode: { value: paperMode ? 1.0 : 0.0 },
    };
    return new THREE.ShaderMaterial({
      uniforms,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uMinY;
        uniform float uMaxY;
        uniform sampler2D uMapTex;
        uniform float uHasMap;
        uniform float uUseAlphaMask;
        uniform float uPaperMode;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec2 vUv;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        void main() {
          vec4 texel = uHasMap > 0.5 ? texture2D(uMapTex, vUv) : vec4(0.45, 0.52, 0.40, 1.0);
          if (uUseAlphaMask > 0.5 && texel.a < 0.15) discard;

          float span = max(12.0, uMaxY - uMinY);
          float elev = vWorldPos.y;
          float t = clamp((elev - uMinY) / span, 0.0, 1.0);

          // Discard extreme vertical map-border skirts so the tactical island sits cleanly on the command table
          vec3 N = normalize(vWorldNormal);
          float steepSkirt = 1.0 - smoothstep(0.06, 0.24, abs(N.y));

          // Hypsometric military elevation palette (deep sea -> littoral -> olive plain -> ochre highland -> tactical peak)
          vec3 cWater  = vec3(0.18, 0.27, 0.34);
          vec3 cShore  = vec3(0.76, 0.72, 0.58);
          vec3 cValley = vec3(0.46, 0.55, 0.40);
          vec3 cHill   = vec3(0.62, 0.52, 0.38);
          vec3 cPeak   = vec3(0.84, 0.80, 0.72);

          vec3 hypso;
          if (t < 0.14) hypso = mix(cWater, cShore, smoothstep(0.04, 0.14, t));
          else if (t < 0.46) hypso = mix(cShore, cValley, smoothstep(0.14, 0.46, t));
          else if (t < 0.78) hypso = mix(cValley, cHill, smoothstep(0.46, 0.78, t));
          else hypso = mix(cHill, cPeak, smoothstep(0.78, 1.0, t));

          vec3 col;
          if (uPaperMode > 0.5) {
            // Pure construction-paper / parchment military topo map
            vec3 pWater  = vec3(0.38, 0.52, 0.62);
            vec3 pShore  = vec3(0.88, 0.82, 0.68);
            vec3 pValley = vec3(0.68, 0.74, 0.57);
            vec3 pHill   = vec3(0.78, 0.63, 0.46);
            vec3 pPeak   = vec3(0.93, 0.90, 0.83);
            if (t < 0.16) col = mix(pWater, pShore, smoothstep(0.05, 0.16, t));
            else if (t < 0.46) col = mix(pShore, pValley, smoothstep(0.16, 0.46, t));
            else if (t < 0.76) col = mix(pValley, pHill, smoothstep(0.46, 0.76, t));
            else col = mix(pHill, pPeak, smoothstep(0.76, 1.0, t));
          } else {
            // Military tactical map: muted game cartography gently blended with hypsometric elevation relief
            float luma = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
            vec3 mutedMap = mix(vec3(luma), texel.rgb, 0.76);
            col = mix(mutedMap, hypso, 0.16);
          }

          // Directional NW cartographic relief hillshading so mountains, ridges & craters pop clearly
          vec3 sunDir = normalize(vec3(-0.62, 0.66, -0.42));
          float ndl = clamp(dot(N, sunDir), 0.0, 1.0);
          float shade = (uPaperMode > 0.5 ? 0.72 : 0.78) + 0.34 * ndl;
          col *= shade;

          // Subtle stepped hypsometric terrace bands every 20m so elevation tiers read immediately
          float minorStep = span > 260.0 ? 8.0 : 4.0;
          float majorStep = minorStep * 5.0; // Every 5th ring is a bold index contour!
          float bandIdx = floor(elev / majorStep);
          col *= (0.975 + 0.025 * mod(bandIdx, 2.0));

          // Crisp screen-space anti-aliased MILITARY TOPOGRAPHIC CONTOUR RINGS (minor + bold index rings!)
          float fw = max(fwidth(elev), 0.04);
          float fMinor = abs(fract(elev / minorStep + 0.5) - 0.5) * minorStep / fw;
          float fMajor = abs(fract(elev / majorStep + 0.5) - 0.5) * majorStep / fw;
          float lineMinor = (1.0 - smoothstep(0.55, 1.45, fMinor)) * (1.0 - steepSkirt);
          float lineMajor = (1.0 - smoothstep(0.85, 1.95, fMajor)) * (1.0 - steepSkirt);

          vec3 minorInk = uPaperMode > 0.5 ? vec3(0.14, 0.22, 0.30) : vec3(0.10, 0.12, 0.09);
          vec3 majorInk = uPaperMode > 0.5 ? vec3(0.08, 0.14, 0.22) : vec3(0.05, 0.06, 0.04);
          col = mix(col, minorInk, lineMinor * (uPaperMode > 0.5 ? 0.30 : 0.36));
          col = mix(col, majorInk, lineMajor * (uPaperMode > 0.5 ? 0.68 : 0.72));

          // Shoreline / sea-level highlight contour ring (Z ≈ -38m)
          float seaDist = abs(elev - (uMinY + span * 0.12)) / max(fw, 0.12);
          float seaLine = (1.0 - smoothstep(0.8, 2.2, seaDist)) * (1.0 - steepSkirt);
          col = mix(col, vec3(0.12, 0.28, 0.38), seaLine * 0.42);

          // Tactical Military Coordinate Grid (MGRS style: 500m sub-grid + 2000m sector grid + intersection crosshairs)
          vec2 gSub = vWorldPos.xz / 500.0;
          vec2 gMaj = vWorldPos.xz / 2000.0;
          vec2 fwSub = max(fwidth(gSub), vec2(0.0005));
          vec2 fwMaj = max(fwidth(gMaj), vec2(0.0005));
          vec2 dSub = abs(fract(gSub - 0.5) - 0.5) / fwSub;
          vec2 dMaj = abs(fract(gMaj - 0.5) - 0.5) / fwMaj;
          float subGrid = 1.0 - smoothstep(0.45, 1.25, min(dSub.x, dSub.y));
          float majGrid = 1.0 - smoothstep(0.65, 1.55, min(dMaj.x, dMaj.y));
          float crossHair = (1.0 - smoothstep(1.0, 2.4, max(dMaj.x, dMaj.y)));

          vec3 gridInk = uPaperMode > 0.5 ? vec3(0.15, 0.26, 0.36) : vec3(0.76, 0.80, 0.66);
          col = mix(col, gridInk, subGrid * 0.10 * (1.0 - steepSkirt));
          col = mix(col, gridInk, majGrid * 0.26 * (1.0 - steepSkirt));
          col = mix(col, vec3(0.95, 0.88, 0.62), crossHair * 0.45 * (1.0 - steepSkirt));

          // Darken extreme cliff-drop outer edge skirts cleanly
          col = mix(col, vec3(0.09, 0.11, 0.13), steepSkirt * 0.85);

          // Subtle tactile map-paper grain
          float grain = (hash21(floor(vWorldPos.xz * 0.25)) - 0.5) * 0.024;
          col = clamp(col + grain, 0.0, 1.0);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }

  function applyPaperThemeToTile(entry) {
    if (!entry?.object) return;
    const minY = entry.boundsBox ? entry.boundsBox.min.y : -80;
    const maxY = entry.boundsBox ? entry.boundsBox.max.y : 120;
    entry.object.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      if (!node.userData.__origMat) node.userData.__origMat = node.material;
      if (paperTheme) {
        if (!node.userData.__paperMat) {
          node.userData.__paperMat = createMilitaryTopoMaterial(node.userData.__origMat, minY, maxY, { paperMode: true });
        }
        node.material = node.userData.__paperMat;
      } else {
        if (!node.userData.__topoMat) {
          node.userData.__topoMat = createMilitaryTopoMaterial(node.userData.__origMat, minY, maxY, { paperMode: false });
        }
        node.material = node.userData.__topoMat;
      }
    });
  }
  const group = new THREE.Group(); group.name = "World Overview"; root.add(group);
  const labelGroup = new THREE.Group(); labelGroup.name = "World Region Labels"; root.add(labelGroup);
  const polygonGroup = new THREE.Group(); polygonGroup.name = "World Region Polygons"; root.add(polygonGroup);
  const saveOverlayGroup = new THREE.Group(); saveOverlayGroup.name = "World Save Buildings"; root.add(saveOverlayGroup);
  const markers = createMapPoints({ size: 10, color: "#e8ca7e" }); root.add(markers);
  const buildMarker = createMapPoints({ size: 16, color: "#68e2cf" }); buildMarker.renderOrder = 109; root.add(buildMarker); buildMarker.visible = false;
  let rows = [], visibleLabelRows = [], points = [], buildPoint = null, saveClusters = [], saveClusterPoints = [];
  const allowed = () => dataset.index.sections.filter((s) => area === "all" || s.biome === area);

  function disposeGroupChildren(grp) {
    while (grp.children.length) {
      const ch = grp.children[grp.children.length - 1];
      ch.removeFromParent();
      ch.geometry?.dispose?.();
      if (ch.material) {
        ch.material.map?.dispose?.();
        ch.material.dispose?.();
      }
    }
  }

  function rebuildLabelsAndPolygons() {
    disposeGroupChildren(labelGroup);
    disposeGroupChildren(polygonGroup);

    // If a modded realm has child subregions, hide its overlapping parent root label;
    // Also collapse the 9 overlapping Dowdun sub-rooms into one clean "Dowdun Reach" label unless zoomed into a Dowdun room!
    const parentIdsWithChildren = new Set(rows.map((r) => r.parent_mod_id).filter(Boolean));
    const selectedIsDowdun = Boolean(selectedSectionId && /^dowdun-/i.test(selectedSectionId));
    visibleLabelRows = rows.filter((r) => {
      if (parentIdsWithChildren.has(r.id)) return false;
      if (!selectedIsDowdun && /^dowdun-/i.test(r.id) && r.id !== "dowdun-grand-hall") return false;
      return true;
    });
    points = visibleLabelRows.map((r) => uePoint(sectionFocus(r, dataset.shared.overview), originCm));

    markers.geometry.dispose();
    markers.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points.flatMap((p) => p.toArray()), 3));

    for (let i = 0; i < visibleLabelRows.length; i++) {
      const r = visibleLabelRows[i];
      const p = points[i];
      if (!p) continue;
      const isSelected = Boolean(selectedSectionId && r.id === selectedSectionId);
      const isRealmRoot = Boolean(r.is_modded && !r.parent_mod_id);
      const displayName = (!selectedIsDowdun && r.id === "dowdun-grand-hall") ? "Dowdun Reach" : r.name;
      const elevMeters = Array.isArray(r.focus_cm) && Number.isFinite(r.focus_cm[2]) ? r.focus_cm[2] / 100 : null;
      const sprite = createRegionLabelSprite(displayName, {
        modded: Boolean(r.is_modded),
        isRealmRoot,
        accentColor: r.color || "",
        selected: isSelected,
        elevMeters,
      });
      sprite.position.set(p.x, p.y + (isSelected ? 75 : isRealmRoot ? 55 : 35), p.z);
      labelGroup.add(sprite);

      if (Array.isArray(r.polygon) && r.polygon.length >= 3) {
        const yElev = ((r.focus_cm?.[2] ?? 0) - originCm[2]) / 100 + (isSelected ? 14 : 6);
        const pts = r.polygon.map((xy) => new THREE.Vector3((xy[0] - originCm[0]) / 100, yElev, (xy[1] - originCm[1]) / 100));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const col = isSelected ? 0xffffff : new THREE.Color(r.color || "#62d6f8").getHex();
        const opacity = selectedSectionId ? (isSelected ? 0.98 : 0.28) : 0.72;
        const mat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity, depthTest: false });
        const loop = new THREE.LineLoop(geo, mat);
        loop.renderOrder = isSelected ? 102 : 98;
        loop.frustumCulled = false;
        polygonGroup.add(loop);
      }
    }
  }

  function publish() {
    window.dispatchEvent(new Event("rsdw:render-wake"));
    onStatus({
      loaded: tiles.size,
      total: dataset.shared.overview.length,
      loading: !!loading,
      failed: [...errors].map(([source, error]) => ({ source, error })),
    });
  }

  function rebuildSaveOverlay() {
    disposeGroupChildren(saveOverlayGroup);
    saveClusterPoints = [];
    if (!Array.isArray(saveClusters) || !saveClusters.length) return;
    for (const c of saveClusters) {
      if (!Array.isArray(c.centerCm) || c.centerCm.length < 3) continue;
      const p = uePoint(c.centerCm, originCm);
      saveClusterPoints.push({ cluster: c, point: p });

      // Glowing vertical beacon beam so bases stand out clearly over 3D mountains
      const beamGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(p.x, p.y, p.z),
        new THREE.Vector3(p.x, p.y + 85, p.z),
      ]);
      const beamMat = new THREE.LineBasicMaterial({ color: 0x3ee8a8, transparent: true, opacity: 0.95, depthTest: false });
      const beam = new THREE.Line(beamGeo, beamMat);
      beam.renderOrder = 113;
      beam.frustumCulled = false;
      saveOverlayGroup.add(beam);

      // Wireframe bounding footprint box around the base cluster
      if (c.boundsCm?.min && c.boundsCm?.max) {
        const mn = uePoint(c.boundsCm.min, originCm);
        const mx = uePoint(c.boundsCm.max, originCm);
        const sx = Math.max(8, Math.abs(mx.x - mn.x) + 4);
        const sy = Math.max(6, Math.abs(mx.y - mn.y) + 4);
        const sz = Math.max(8, Math.abs(mx.z - mn.z) + 4);
        const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sx, sy, sz));
        const boxMat = new THREE.LineBasicMaterial({ color: 0x3ee8a8, transparent: true, opacity: 0.9, depthTest: false });
        const boxMesh = new THREE.LineSegments(boxGeo, boxMat);
        boxMesh.position.set((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, (mn.z + mx.z) / 2);
        boxMesh.renderOrder = 112;
        boxMesh.frustumCulled = false;
        saveOverlayGroup.add(boxMesh);
      }

      const sprite = createRegionLabelSprite(`🏠 ${c.name}`, {
        modded: false,
        isRealmRoot: false,
        accentColor: "#4af2b5",
        selected: true,
      });
      sprite.position.set(p.x, p.y + 92, p.z);
      sprite.renderOrder = 115;
      saveOverlayGroup.add(sprite);
    }
  }

  function sync() {
    rows = allowed().filter((s) => (s.visible_placements ?? s.placements) > 0 || s.terrain > 0);
    rebuildLabelsAndPolygons();
    rebuildSaveOverlay();
    for (const [id, t] of tiles) {
      const biomeMatch = !t.tile.biome || area === "all" || t.tile.biome === area;
      t.object.visible = terrainVisible && !covered.has(id) && biomeMatch && rows.some((r) => intersectsXY(r.bounds_cm, { min: t.tile.bounds[0], max: t.tile.bounds[1] }));
    }
    group.visible = enabled;
    markers.visible = enabled && markerVisible;
    labelGroup.visible = enabled && markerVisible;
    polygonGroup.visible = enabled && markerVisible;
    saveOverlayGroup.visible = enabled && saveClusters.length > 0;
    buildMarker.visible = enabled && markerVisible && !!buildPoint;
    window.dispatchEvent(new Event("rsdw:render-wake"));
  }

  async function load({ retry = false } = {}) {
    if (loading) return loading;
    if (retry) errors.clear();
    const token = generation;
    loading = (async () => {
      await Promise.allSettled(
        dataset.shared.overview
          .filter((t) => !tiles.has(t.source) && !errors.has(t.source))
          .map((tile) =>
            resources.jobs.run(async () => {
              if (token !== generation) return;
              const owner = Symbol(tile.source);
              owners.add(owner);
              try {
                const model = await resources.model(new URL(tile.overview_path, dataset.config.root), owner);
                while (isBusy() && token === generation) await new Promise((r) => setTimeout(r, 40));
                if (token !== generation) {
                  resources.release(owner);
                  owners.delete(owner);
                  return;
                }
                const object = createOverviewTile(model, tile, dataset.shared.region.origin_cm, originCm);
                const biomeMatch = !tile.biome || area === "all" || tile.biome === area;
                object.visible = terrainVisible && !covered.has(tile.source) && biomeMatch && allowed().some((r) => intersectsXY(r.bounds_cm, { min: tile.bounds[0], max: tile.bounds[1] }));
                group.add(object);
                object.updateMatrixWorld(true);
                const boundsBox = new THREE.Box3().setFromObject(object);
                const entry = { tile, object, owner, boundsBox };
                applyPaperThemeToTile(entry);
                tiles.set(tile.source, entry);
                publish();
                await new Promise((r) => requestAnimationFrame(r));
              } catch (error) {
                resources.release(owner);
                owners.delete(owner);
                if (token === generation) {
                  errors.set(tile.source, error.message);
                  publish();
                }
              }
            }, 0)
          )
      );
    })().finally(() => {
      loading = null;
      publish();
    });
    publish();
    return loading;
  }

  const projectedDistance = (point, event, rect) => projectedMarkerDistance(point, event, rect, getCamera());
  const hitCaster = new THREE.Raycaster();
  const hitNdc = new THREE.Vector2();

  function navigationPoint(row) {
    if (Array.isArray(row?.focus_cm) && row.focus_cm.length >= 3) return [...row.focus_cm];
    const focus = sectionFocus(row, dataset.shared.overview), caster = new THREE.Raycaster();
    if (!row.terrain) return focus;
    const candidates = [...tiles.values()].filter((t) => intersectsXY(row.bounds_cm, { min: t.tile.bounds[0], max: t.tile.bounds[1] }));
    const pts = [focus, ...candidates.map((t) => [0, 1].map((i) => (Math.max(t.tile.bounds[0][i], row.bounds_cm.min[i]) + Math.min(t.tile.bounds[1][i], row.bounds_cm.max[i])) / 2))];
    group.updateMatrixWorld(true);
    for (const p of pts) {
      caster.ray.set(uePoint([p[0], p[1], Math.max(focus[2], row.bounds_cm.max[2]) + 100000], originCm), new THREE.Vector3(0, -1, 0));
      const hit = caster.intersectObjects(candidates.map((t) => t.object), true)[0];
      if (hit) return worldPoint(hit.point, originCm);
    }
    return focus;
  }

  function hit(event, canvas, { terrain = true } = {}) {
    if (!enabled) return null;
    const rect = canvas.getBoundingClientRect();
    if (markerVisible && buildPoint && projectedDistance(buildPoint, event, rect) < 15) return { build: true, name: "Return to Build" };
    let best = null, distance = 22;
    if (markerVisible) {
      points.forEach((p, i) => {
        const d = projectedDistance(p, event, rect);
        if (d < distance) {
          distance = d;
          best = { section: visibleLabelRows[i], name: visibleLabelRows[i].name, fromLabel: true };
        }
      });
    }
    if (best && terrain) best.point = navigationPoint(best.section);
    if (best) return best;
    // Check glowing World Save building markers before heavy terrain raycast!
    if (saveClusterPoints.length) {
      let bestCluster = null, bestDist = 30;
      for (const item of saveClusterPoints) {
        const d = projectedDistance(item.point, event, rect);
        if (d < bestDist) { bestDist = d; bestCluster = item.cluster; }
      }
      if (bestCluster) {
        return { saveCluster: bestCluster, point: bestCluster.centerCm, name: bestCluster.name };
      }
    }
    if (!terrain) return null;
    hitNdc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((event.clientY - rect.top) / rect.height) * 2);
    hitCaster.setFromCamera(hitNdc, getCamera());
    const candidates = [];
    for (const t of tiles.values()) {
      if (!t.object.visible) continue;
      if (t.boundsBox && !hitCaster.ray.intersectsBox(t.boundsBox)) continue;
      candidates.push(t.object);
    }
    if (!candidates.length) return null;
    const contact = hitCaster.intersectObjects(candidates, true)[0];
    if (!contact) return null;
    const point = worldPoint(contact.point, originCm);
    const searchRows = visibleLabelRows.length ? visibleLabelRows : rows;
    const matches = searchRows.filter((r) => intersectsXY(r.bounds_cm, { min: point, max: point }));
    const pool = matches.length ? matches : searchRows;
    if (pool.length) {
      let closest = pool[0], bestDist = Infinity;
      for (const r of pool) {
        const f = r.focus_cm || sectionFocus(r, dataset.shared.overview);
        const d = Math.hypot(f[0] - point[0], f[1] - point[1]);
        if (d < bestDist) { bestDist = d; closest = r; }
      }
      // Keep the true 3D heightmap terrain hit Z when available!
      const exactPoint = [point[0], point[1], Number.isFinite(point[2]) ? point[2] : (closest.focus_cm?.[2] ?? 0)];
      return { section: closest, point: exactPoint, name: closest.name, fromTerrain: true };
    }
    return null;
  }

  function getSectionBounds(sectionId) {
    const row = dataset.index.sections.find((s) => s.id === sectionId);
    if (!row?.bounds_cm) return null;
    return new THREE.Box3().setFromPoints([
      uePoint(row.bounds_cm.min, originCm),
      uePoint(row.bounds_cm.max, originCm),
    ]);
  }

  sync();

  return {
    load,
    hit,
    navigationPoint,
    getSectionBounds,
    setSelectedSection(id) {
      const next = String(id || "");
      if (selectedSectionId === next) return;
      selectedSectionId = next;
      rebuildLabelsAndPolygons();
    },
    setArea(value) { area = value; selectedSectionId = ""; sync(); },
    setPaperTheme(value) {
      const next = Boolean(value);
      if (paperTheme === next) return;
      paperTheme = next;
      for (const entry of tiles.values()) applyPaperThemeToTile(entry);
      window.dispatchEvent(new Event("rsdw:render-wake"));
    },
    setSaveOverlayClusters(clusters) {
      saveClusters = Array.isArray(clusters) ? clusters : [];
      rebuildSaveOverlay();
      saveOverlayGroup.visible = enabled && saveClusters.length > 0;
    },
    setVisible(value) {
      enabled = value;
      group.visible = value;
      markers.visible = value && markerVisible;
      labelGroup.visible = value && markerVisible;
      polygonGroup.visible = value && markerVisible;
      saveOverlayGroup.visible = value && saveClusters.length > 0;
      buildMarker.visible = value && markerVisible && !!buildPoint;
    },
    setMarkersVisible(value) {
      if (markerVisible !== value) {
        markerVisible = value;
        markers.visible = enabled && value;
        labelGroup.visible = enabled && value;
        polygonGroup.visible = enabled && value;
        buildMarker.visible = enabled && value && !!buildPoint;
      }
    },
    setTerrainVisible(value) { terrainVisible = value; sync(); },
    setCoverage(ids) {
      if (ids.size === covered.size && [...ids].every((id) => covered.has(id))) return;
      covered = new Set(ids);
      sync();
    },
    setBuildPoint(point) {
      const p = point ? uePoint(point, originCm) : null;
      if (p && buildPoint?.equals(p)) return;
      buildPoint = p;
      buildMarker.geometry.dispose();
      buildMarker.geometry = new THREE.BufferGeometry();
      if (p) buildMarker.geometry.setAttribute("position", new THREE.Float32BufferAttribute(p.toArray(), 3));
      buildMarker.visible = enabled && markerVisible && !!p;
    },
    getBounds() {
      const activeTiles = dataset.shared.overview.filter((t) => !t.biome || area === "all" || t.biome === area);
      if (activeTiles.length) {
        return new THREE.Box3().setFromPoints(activeTiles.flatMap((t) => [uePoint(t.bounds[0], originCm), uePoint(t.bounds[1], originCm)]));
      }
      const a = allowed();
      if (!a.length) return null;
      return new THREE.Box3().setFromPoints(a.flatMap((s) => [uePoint(s.bounds_cm.min, originCm), uePoint(s.bounds_cm.max, originCm)]));
    },
    getMetrics: () => ({ loaded: tiles.size, total: dataset.shared.overview.length, failed: errors.size, markers: visibleLabelRows.length }),
    async dispose() {
      generation++;
      group.removeFromParent();
      labelGroup.removeFromParent();
      polygonGroup.removeFromParent();
      saveOverlayGroup.removeFromParent();
      markers.removeFromParent();
      buildMarker.removeFromParent();
      await loading;
      for (const owner of owners) resources.release(owner);
      owners.clear();
      tiles.clear();
      disposeGroupChildren(labelGroup);
      disposeGroupChildren(polygonGroup);
      disposeGroupChildren(saveOverlayGroup);
      for (const object of [markers, buildMarker]) {
        object.geometry.dispose();
        object.material.map.dispose();
        object.material.dispose();
      }
    },
  };
}
