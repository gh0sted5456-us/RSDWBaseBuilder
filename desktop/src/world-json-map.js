const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { ensureAppDataDirs, readJsonSafe } = require("./appdata");

// CRC32 lookup table for pure-Node PNG encoding
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // Filter type 0 (None)
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", Buffer.alloc(0))]);
}

function parseHexColor(hex, fallback = [120, 160, 110]) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpRgb(c1, c2, t) {
  const k = Math.max(0, Math.min(1, t));
  return [lerp(c1[0], c2[0], k), lerp(c1[1], c2[1], k), lerp(c1[2], c2[2], k)];
}

function rasterizePolygonOnGrid(grid, outW, outH, ring, minX, minY, spanX, spanY, value) {
  if (!Array.isArray(ring) || ring.length < 3) return;
  const pts = [];
  let minPy = outH;
  let maxPy = -1;
  for (let i = 0; i < ring.length; i++) {
    const pt = ring[i];
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const px = ((Number(pt[0]) - minX) / spanX) * (outW - 1);
    const py = ((Number(pt[1]) - minY) / spanY) * (outH - 1);
    pts.push([px, py]);
    if (py < minPy) minPy = py;
    if (py > maxPy) maxPy = py;
  }
  if (pts.length < 3) return;
  const yStart = Math.max(0, Math.floor(minPy));
  const yEnd = Math.min(outH - 1, Math.ceil(maxPy));
  const xs = [];
  for (let y = yStart; y <= yEnd; y++) {
    const scanY = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[j];
      if ((y1 <= scanY && y2 > scanY) || (y2 <= scanY && y1 > scanY)) {
        xs.push(x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k]));
      const x1 = Math.min(outW - 1, Math.floor(xs[k + 1]));
      const rowOff = y * outW;
      for (let x = x0; x <= x1; x++) {
        grid[rowOff + x] = value;
      }
    }
  }
}

function simplifyRing(ring, maxPts = 110) {
  if (!Array.isArray(ring) || ring.length <= maxPts) return ring || [];
  const step = ring.length / maxPts;
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    out.push(ring[Math.floor(i * step)]);
  }
  return out;
}

function slugify(s) {
  return String(s || "region")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "region";
}

function sampleHeightCm(i16, w, h, atX, atY, stepX, stepY, localX, localY) {
  const gx = Math.max(0, Math.min(w - 1, Math.round((localX - atX) / stepX)));
  const gy = Math.max(0, Math.min(h - 1, Math.round((localY - atY) / stepY)));
  return i16[gy * w + gx];
}

/**
 * Parse a RuneSchema `world.json` (like OuterIsles/world.json) ONCE and cache:
 *  - A 1024x1024 relief-shaded cartographic archipelago PNG (with biome tinting, bathymetry, contours & lakes)
 *  - A compact `.meta.json` with exact world bounds & all subregions (polygons, theme colors, ground elevations)
 */
function ensureWorldJsonMapArtifacts({ worldJsonPath, modKey, appDataRoot = "", defaultOrigin = [0, 0, 0] }) {
  if (!worldJsonPath || !fs.existsSync(worldJsonPath)) return null;

  const stat = fs.statSync(worldJsonPath);
  const paths = ensureAppDataDirs(appDataRoot);
  const cacheDir = path.join(paths.root, "world-map", "cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  const safeKey = slugify(modKey || path.basename(path.dirname(worldJsonPath)));
  const metaPath = path.join(cacheDir, `${safeKey}.meta.json`);
  const pngPath = path.join(cacheDir, `${safeKey}.png`);
  const hmapPath = path.join(cacheDir, `${safeKey}.hmap.bin`);

  // Instant <1ms cache hit if world.json hasn't changed
  const existing = readJsonSafe(metaPath, null);
  if (
    existing &&
    existing.sourceSize === stat.size &&
    Math.abs(Number(existing.sourceMtimeMs || 0) - stat.mtimeMs) < 10 &&
    fs.existsSync(pngPath) &&
    fs.existsSync(hmapPath)
  ) {
    return { ...existing, imagePath: pngPath, heightmapPath: hmapPath };
  }

  let data;
  try {
    data = JSON.parse(fs.readFileSync(worldJsonPath, "utf8"));
  } catch {
    return null;
  }

  const slot = data.slot && typeof data.slot === "object"
    ? [Number(data.slot.x || 0), Number(data.slot.y || 0), Number(data.slot.z || 0)]
    : [Number(defaultOrigin[0] || 0), Number(defaultOrigin[1] || 0), Number(defaultOrigin[2] || 0)];

  const heightOp = Array.isArray(data.terrain?.ops) ? data.terrain.ops.find((o) => o?.op === "heightStamp" && o.data) : null;
  if (!heightOp || !heightOp.width || !heightOp.height) return null;

  const hw = Number(heightOp.width);
  const hh = Number(heightOp.height);
  const atX = Number(heightOp.at?.[0] ?? 0);
  const atY = Number(heightOp.at?.[1] ?? 0);
  const stepX = Number(heightOp.step?.[0] ?? 100);
  const stepY = Number(heightOp.step?.[1] ?? 100);

  const rawBuf = Buffer.from(heightOp.data, "base64");
  if (rawBuf.length < hw * hh * 2) return null;
  const i16 = new Int16Array(rawBuf.buffer, rawBuf.byteOffset, hw * hh);

  // Determine sea level from water array (default -7044 for Outer Isles)
  const waterArr = Array.isArray(data.water) ? data.water : [];
  const oceanObj = waterArr.find((w) => /OffshoreSea|Ocean/i.test(w?.id || ""));
  const seaLevel = Number.isFinite(Number(oceanObj?.level)) ? Number(oceanObj.level) : -7044;

  const localMinX = atX;
  const localMaxX = atX + (hw - 1) * stepX;
  const localMinY = atY;
  const localMaxY = atY + (hh - 1) * stepY;
  const spanX = localMaxX - localMinX;
  const spanY = localMaxY - localMinY;

  const boundsMin = [slot[0] + localMinX, slot[1] + localMinY, seaLevel - 4000];
  const boundsMax = [slot[0] + localMaxX, slot[1] + localMaxY, 35000];

  // Rasterize isleRegions areas onto a 1024x1024 map canvas
  const outW = 1024;
  const outH = 1024;
  const regionGrid = new Uint8Array(outW * outH);
  const lakeGrid = new Uint8Array(outW * outH); // 1 = clear lake, 2 = toxic swamp

  const areas = Array.isArray(data.editor?.isleRegions?.areas) ? data.editor.isleRegions.areas : [];
  const areaColors = [[110, 150, 95]]; // index 0 = default green island

  const subregions = [];
  for (let aIdx = 0; aIdx < areas.length; aIdx++) {
    const a = areas[aIdx];
    const rgb = parseHexColor(a.color, [110, 150, 95]);
    areaColors.push(rgb);
    const regionCode = aIdx + 1;

    // Rasterize all outer rings of this subregion for authentic per-island biome tinting
    let bestRing = null;
    let bestRingPts = 0;
    let minAx = Infinity, minAy = Infinity, maxAx = -Infinity, maxAy = -Infinity;
    if (Array.isArray(a.polygons)) {
      for (const poly of a.polygons) {
        const outer = Array.isArray(poly) ? poly[0] : null;
        if (!Array.isArray(outer) || outer.length < 3) continue;
        rasterizePolygonOnGrid(regionGrid, outW, outH, outer, localMinX, localMinY, spanX, spanY, regionCode);
        if (outer.length > bestRingPts) {
          bestRingPts = outer.length;
          bestRing = outer;
        }
        for (const pt of outer) {
          const lx = Number(pt[0]);
          const ly = Number(pt[1]);
          if (lx < minAx) minAx = lx;
          if (lx > maxAx) maxAx = lx;
          if (ly < minAy) minAy = ly;
          if (ly > maxAy) maxAy = ly;
        }
      }
    }

    const centreLocal = Array.isArray(a.centreCm) && a.centreCm.length >= 2 ? [Number(a.centreCm[0]), Number(a.centreCm[1])] : [0, 0];
    const labelLocal = Array.isArray(a.labelCm) && a.labelCm.length >= 2 ? [Number(a.labelCm[0]), Number(a.labelCm[1])] : centreLocal;

    // Sample real ground elevation at centre/label (prefer dry land above sea level)
    let groundZ = sampleHeightCm(i16, hw, hh, atX, atY, stepX, stepY, centreLocal[0], centreLocal[1]);
    if (groundZ <= seaLevel + 50) {
      const altZ = sampleHeightCm(i16, hw, hh, atX, atY, stepX, stepY, labelLocal[0], labelLocal[1]);
      if (altZ > groundZ) groundZ = altZ;
    }
    if (groundZ <= seaLevel + 50) groundZ = seaLevel + 400;

    const halfW = Number(a.sizeM?.[0] || 800) * 50;
    const halfH = Number(a.sizeM?.[1] || 800) * 50;
    const sMinX = Number.isFinite(minAx) ? slot[0] + minAx : slot[0] + centreLocal[0] - halfW;
    const sMaxX = Number.isFinite(maxAx) ? slot[0] + maxAx : slot[0] + centreLocal[0] + halfW;
    const sMinY = Number.isFinite(minAy) ? slot[1] + minAy : slot[1] + centreLocal[1] - halfH;
    const sMaxY = Number.isFinite(maxAy) ? slot[1] + maxAy : slot[1] + centreLocal[1] + halfH;

    const simplifiedWorldPoly = bestRing
      ? simplifyRing(bestRing, 96).map((pt) => [slot[0] + Number(pt[0]), slot[1] + Number(pt[1])])
      : null;

    subregions.push({
      id: slugify(a.name),
      name: a.name || `Region ${regionCode}`,
      color: a.color || "#62d6f8",
      loc: [slot[0] + labelLocal[0], slot[1] + labelLocal[1], groundZ],
      centre: [slot[0] + centreLocal[0], slot[1] + centreLocal[1], groundZ],
      boundsMin: [sMinX, sMinY, seaLevel - 2000],
      boundsMax: [sMaxX, sMaxY, Math.max(groundZ + 8000, 12000)],
      polygon: simplifiedWorldPoly,
    });
  }

  // Rasterize inland lakes from water array
  for (const w of waterArr) {
    if (!w || /OffshoreSea|Ocean/i.test(w.id || "")) continue;
    const shore = w.shore || w.definition?.shore;
    if (!Array.isArray(shore) || shore.length < 3) continue;
    const isSwamp = /Toxic|Swamp|Bog|Mire/i.test(String(w.material || w.id || ""));
    rasterizePolygonOnGrid(lakeGrid, outW, outH, shore, localMinX, localMinY, spanX, spanY, isSwamp ? 2 : 1);
  }

  // Render shaded cartographic archipelago RGBA buffer
  const rgba = Buffer.alloc(outW * outH * 4);
  const deepOcean = [15, 42, 66];
  const midOcean = [23, 74, 102];
  const shallowReef = [54, 138, 152];
  const foamColor = [208, 232, 236];
  const sandColor = [214, 189, 136];
  const rockColor = [122, 114, 106];
  const peakColor = [212, 206, 198];

  // Pre-sample height grid onto outW x outH for crisp hillshading & coastlines
  const hGrid = new Float32Array(outW * outH);
  for (let py = 0; py < outH; py++) {
    const sy = Math.min(hh - 1, Math.round((py / (outH - 1)) * (hh - 1)));
    const sRow = sy * hw;
    const dRow = py * outW;
    for (let px = 0; px < outW; px++) {
      const sx = Math.min(hw - 1, Math.round((px / (outW - 1)) * (hw - 1)));
      hGrid[dRow + px] = i16[sRow + sx];
    }
  }

  // Directional NW sunlight vector for crisp relief shading
  const lx = -0.58, ly = -0.58, lz = 0.57;
  const cellCmX = spanX / (outW - 1);
  const cellCmY = spanY / (outH - 1);

  for (let py = 0; py < outH; py++) {
    const yUp = py > 0 ? py - 1 : 0;
    const yDn = py < outH - 1 ? py + 1 : outH - 1;
    for (let px = 0; px < outW; px++) {
      const xLt = px > 0 ? px - 1 : 0;
      const xRt = px < outW - 1 ? px + 1 : outW - 1;
      const idx = py * outW + px;
      const z = hGrid[idx];
      const rel = z - seaLevel;
      const p4 = idx * 4;

      if (lakeGrid[idx] > 0 && rel > -200) {
        const lakeRgb = lakeGrid[idx] === 2 ? [76, 118, 72] : [64, 152, 188];
        rgba[p4] = lakeRgb[0];
        rgba[p4 + 1] = lakeRgb[1];
        rgba[p4 + 2] = lakeRgb[2];
        rgba[p4 + 3] = 255;
        continue;
      }

      if (rel <= 0) {
        // Ocean bathymetry gradient + subtle coastline foam ring
        const depth = -rel;
        let rgb;
        if (depth < 140) {
          rgb = lerpRgb(foamColor, shallowReef, depth / 140);
        } else if (depth < 1100) {
          rgb = lerpRgb(shallowReef, midOcean, (depth - 140) / 960);
        } else {
          rgb = lerpRgb(midOcean, deepOcean, Math.min(1, (depth - 1100) / 2600));
        }
        // Subtle cartographic sea-grid / bathymetric contour lines
        if (depth > 300 && depth < 3200 && Math.abs((depth % 650) - 325) < 18) {
          rgb = [rgb[0] + 7, rgb[1] + 10, rgb[2] + 12];
        }
        rgba[p4] = clampByte(rgb[0]);
        rgba[p4 + 1] = clampByte(rgb[1]);
        rgba[p4 + 2] = clampByte(rgb[2]);
        rgba[p4 + 3] = 255;
        continue;
      }

      // Land pixel: check coastline edge (adjacent water pixel -> crisp dark shoreline)
      const isCoast =
        hGrid[yUp * outW + px] <= seaLevel ||
        hGrid[yDn * outW + px] <= seaLevel ||
        hGrid[py * outW + xLt] <= seaLevel ||
        hGrid[py * outW + xRt] <= seaLevel;

      // Surface normal from heightmap gradients (exaggerate vertical relief slightly for crisp RPG map look)
      const dzdx = (hGrid[py * outW + xRt] - hGrid[py * outW + xLt]) / (2 * cellCmX) * 2.4;
      const dzdy = (hGrid[yDn * outW + px] - hGrid[yUp * outW + px]) / (2 * cellCmY) * 2.4;
      const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const nx = -dzdx * invLen;
      const ny = -dzdy * invLen;
      const nz = invLen;
      const shade = Math.max(0.45, Math.min(1.28, 0.52 + Math.max(0, nx * lx + ny * ly + nz * lz) * 0.78));
      const slope = 1 - nz;

      // Biome color blended from subregion theme color + elevation/slope bands
      const regTint = areaColors[regionGrid[idx]] || areaColors[0];
      const baseLand = lerpRgb([96, 128, 82], regTint, 0.58);
      let rgb;
      if (rel < 380) {
        rgb = lerpRgb(sandColor, baseLand, rel / 380);
      } else if (rel < 9500) {
        rgb = lerpRgb(baseLand, rockColor, Math.min(1, slope * 1.9 + (rel - 380) / 14000));
      } else {
        rgb = lerpRgb(rockColor, peakColor, Math.min(1, (rel - 9500) / 16000));
      }

      // Subtle elevation contour lines every 2000 cm (20m)
      const contour = (rel % 2000) < 75;
      const contourFactor = contour ? 0.90 : 1.0;

      if (isCoast) {
        rgb = [46, 54, 50];
      } else {
        rgb = [rgb[0] * shade * contourFactor, rgb[1] * shade * contourFactor, rgb[2] * shade * contourFactor];
      }

      rgba[p4] = clampByte(rgb[0]);
      rgba[p4 + 1] = clampByte(rgb[1]);
      rgba[p4 + 2] = clampByte(rgb[2]);
      rgba[p4 + 3] = 255;
    }
  }

  const pngBytes = encodeRgbaPng(outW, outH, rgba);
  fs.writeFileSync(pngPath, pngBytes);

  // Also save compact 257x257 true 3D heightmap binary ("HMAP" header + Int16 cm) clamped at sea level
  const hmW = 257;
  const hmH = 257;
  const hmBuf = Buffer.alloc(24 + hmW * hmH * 2);
  hmBuf.write("HMAP", 0, "ascii");
  hmBuf.writeUInt16LE(hmW, 4);
  hmBuf.writeUInt16LE(hmH, 6);
  hmBuf.writeFloatLE(boundsMin[0], 8);
  hmBuf.writeFloatLE(boundsMin[1], 12);
  hmBuf.writeFloatLE(boundsMax[0], 16);
  hmBuf.writeFloatLE(boundsMax[1], 20);
  let hOff = 24;
  for (let py = 0; py < hmH; py++) {
    const sy = Math.min(hh - 1, Math.round((py / (hmH - 1)) * (hh - 1)));
    const sRow = sy * hw;
    for (let px = 0; px < hmW; px++) {
      const sx = Math.min(hw - 1, Math.round((px / (hmW - 1)) * (hw - 1)));
      const rawZ = i16[sRow + sx];
      // Clamp seabed gently to seaLevel so ocean forms a clean water plane while islands rise in true 3D relief
      const clampedZ = rawZ < seaLevel ? seaLevel : Math.max(-32000, Math.min(32000, rawZ));
      hmBuf.writeInt16LE(Math.round(clampedZ), hOff);
      hOff += 2;
    }
  }
  fs.writeFileSync(hmapPath, hmBuf);

  const meta = {
    schema: "RSDWBaseBuilder.WorldJsonMapCache.v1",
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    title: data.title || "",
    seaLevel,
    slot,
    boundsMin,
    boundsMax,
    subregions,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  return { ...meta, imagePath: pngPath, heightmapPath: hmapPath };
}

module.exports = {
  encodeRgbaPng,
  ensureWorldJsonMapArtifacts,
};
