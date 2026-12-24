const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { ensureAppDataDirs, loadConfig, readJsonSafe } = require("./appdata");
const { detectGameInstalls } = require("./game-detector");
const { ensureWorldJsonMapArtifacts } = require("./world-json-map");

// Exact UE world bounds from L_World.umap -> BP_MapBackground (AreaBounds)
const ASHENFALL_BOUNDS = {
  center: [198000, 91450, 0],
  halfExtent: [210000, 210000, 90000],
  min: [-12000, -118550, -25000],
  max: [408000, 301450, 45000],
  planeZ: -1500,
};

const DOWDUN_UNDERGROUND_BOUNDS = {
  center: [218924, 41213, -14576],
  halfExtent: [16500, 16800, 9000],
  min: [202424, 24413, -24000],
  max: [235424, 58013, -5500],
  planeZ: -14576,
};

// All 35 official Ashenfall regions from L_World.umap -> BP_RegionLabelActor_C
const VANILLA_ASHENFALL_REGIONS = [
  { id: "bramblemead-valley", name: "Bramblemead Valley", biome: "Ashenfall", loc: [60393, 167569, -2449], radius: 22000 },
  { id: "temple-woods", name: "Temple Woods", biome: "Ashenfall", loc: [19582, 181310, -3219], radius: 22000 },
  { id: "whispering-swamp", name: "Whispering Swamp", biome: "Ashenfall", loc: [64436, 140755, -1399], radius: 20000 },
  { id: "fractured-plains", name: "Fractured Plains", biome: "Ashenfall", loc: [81516, 105089, 1601], radius: 24000 },
  { id: "stormtouched-highlands", name: "Stormtouched Highlands", biome: "Ashenfall", loc: [36945, 92853, 4961], radius: 24000 },
  { id: "bloodblight-swamp", name: "Bloodblight Swamp", biome: "Ashenfall", loc: [126154, 141114, -2519], radius: 22000 },
  { id: "northern-disgleiried", name: "Northern Disgleiried", biome: "Ashenfall", loc: [7790, 93059, -1399], radius: 18000 },
  { id: "southern-disgleiried", name: "Southern Disgleiried", biome: "Ashenfall", loc: [21810, 123459, -1399], radius: 18000 },
  { id: "rathins-rest", name: "Rathin's Rest", biome: "Ashenfall", loc: [74760, 52759, -1399], radius: 20000 },
  { id: "scorned-wilderness", name: "Scorned Wilderness", biome: "Ashenfall", loc: [45461, 14648, -1399], radius: 24000 },
  { id: "emberwood", name: "Emberwood", biome: "Ashenfall", loc: [44943, -47284, -7279], radius: 22000 },
  { id: "witchwillow-range", name: "Witchwillow Range", biome: "Ashenfall", loc: [80285, -24247, -6699], radius: 20000 },
  { id: "dragons-run", name: "Dragon's Run", biome: "Ashenfall", loc: [94094, -55692, -7739], radius: 20000 },
  { id: "hopes-fall", name: "Hope's Fall", biome: "Ashenfall", loc: [125881, -59862, -6799], radius: 20000 },
  { id: "bleakfields-valley", name: "Bleakfields Valley", biome: "Ashenfall", loc: [127111, -15360, -6799], radius: 22000 },
  { id: "lake-of-lost-souls", name: "Lake of Lost Souls", biome: "Ashenfall", loc: [160676, -44481, -12679], radius: 22000 },
  { id: "coalridge-pass", name: "Coalridge Pass", biome: "Ashenfall", loc: [212971, -62802, -8429], radius: 22000 },
  { id: "silverthorn-keep", name: "Silverthorn Keep", biome: "Ashenfall", loc: [218508, -31356, -7379], radius: 22000 },
  { id: "dowdun-approach", name: "Dowdun: Approach", biome: "Ashenfall", loc: [215227, 18067, -7279], radius: 14000 },
  { id: "dowdun-library", name: "Dowdun: Library", biome: "Ashenfall", loc: [203400, 38917, -2739], radius: 12000 },
  { id: "dowdun-menagerie", name: "Dowdun: Menagerie", biome: "Ashenfall", loc: [191779, 60245, -919], radius: 12000 },
  { id: "dowdun-cathedral", name: "Dowdun: Cathedral", biome: "Ashenfall", loc: [213653, 55145, -2589], radius: 12000 },
  { id: "dowdun-courtyard", name: "Dowdun: Courtyard", biome: "Ashenfall", loc: [219783, 34500, -5549], radius: 12000 },
  { id: "dowdun-garrison", name: "Dowdun: Garrison", biome: "Ashenfall", loc: [236281, 25792, -3379], radius: 12000 },
  { id: "dowdun-pastures", name: "Dowdun: Pastures", biome: "Ashenfall", loc: [256332, 33123, -1529], radius: 14000 },
  { id: "dowdun-grand-hall", name: "Dowdun: Grand Hall", biome: "Ashenfall", loc: [238221, 48546, 1471], radius: 12000 },
  { id: "dowdun-nexus", name: "Dowdun: Nexus", biome: "Ashenfall", loc: [230287, 55392, 1471], radius: 12000 },
  { id: "dowdun-bastion", name: "Dowdun: Bastion", biome: "Ashenfall", loc: [232654, 69132, 7421], radius: 12000 },
  { id: "alcarrid-oasis", name: "Alcarrid Oasis", biome: "Ashenfall", loc: [249611, 144464, 1391], radius: 24000 },
  { id: "manafem-plains", name: "Manafem Plains", biome: "Ashenfall", loc: [224660, 193409, 1181], radius: 24000 },
  { id: "dunes-of-uzzer", name: "Dunes of Uzzer", biome: "Ashenfall", loc: [336838, 90187, 1181], radius: 28000 },
  { id: "the-burning-spire", name: "The Burning Spire", biome: "Ashenfall", loc: [342307, 215626, -3269], radius: 26000 },
  // Underground Dowdun Reach
  { id: "dowdun-ug-lake", name: "Underground: Lake", biome: "Dowdun Underground", loc: [221017, 39844, -18124], radius: 8000 },
  { id: "dowdun-ug-demon-gate", name: "Underground: Demon Gate", biome: "Dowdun Underground", loc: [224777, 33727, -17233], radius: 8000 },
  { id: "dowdun-ug-crypt", name: "Underground: Crypt", biome: "Dowdun Underground", loc: [215689, 46771, -12430], radius: 8000 },
];

function stripJsoncComments(text) {
  let out = "";
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function readJsoncSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(stripJsoncComments(raw));
  } catch {
    return fallback;
  }
}

function slugify(s) {
  return String(s || "region")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "region";
}

const modDirsCache = new Map();

function collectRuneSchemaModDirs(appDataRoot = "") {
  const cacheKey = String(appDataRoot || "default");
  const hit = modDirsCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < 15000) return hit.value;

  const dirs = [];
  const seen = new Set();
  const cfg = loadConfig(appDataRoot);
  const installs = detectGameInstalls(cfg.gameInstallPath || cfg.gameDir || "");

  for (const inst of installs) {
    const binariesDir = path.join(inst.gameRoot, "Binaries");
    if (!fs.existsSync(binariesDir)) continue;
    for (const plat of fs.readdirSync(binariesDir, { withFileTypes: true })) {
      if (!plat.isDirectory()) continue;
      const modsRoot = path.join(binariesDir, plat.name, "ue4ss", "Mods", "RuneSchema", "mods");
      if (fs.existsSync(modsRoot) && fs.statSync(modsRoot).isDirectory()) {
        const key = path.resolve(modsRoot).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          dirs.push({ modsRoot, ue4ssModsDir: path.join(binariesDir, plat.name, "ue4ss", "Mods"), gameRoot: inst.gameRoot });
        }
      }
    }
  }
  const value = { dirs, installs };
  modDirsCache.set(cacheKey, { ts: Date.now(), value });
  return value;
}

/**
 * Auto-discover modded world regions from installed RuneSchema / AstralGate mod packs:
 *  - `regions/*.regions.jsonc` / `*.regions.json` (bounds, landing location, polygon, map PNG)
 *  - `gate-entry.json` (realm name, origin, arrival coordinates, Astral Gate address)
 */
function discoverModdedRegions(appDataRoot = "") {
  const { dirs } = collectRuneSchemaModDirs(appDataRoot);
  const regionsById = new Map();

  for (const { modsRoot, ue4ssModsDir } of dirs) {
    let modEntries = [];
    try {
      modEntries = fs.readdirSync(modsRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      continue;
    }

    for (const modEntry of modEntries) {
      const modDir = path.join(modsRoot, modEntry.name);
      const modJson = readJsonSafe(path.join(modDir, "mod.json"), {}) || {};
      const modTitle = modJson.name || modEntry.name;
      const modAuthor = modJson.author || "";
      const modVersion = modJson.version || "";

      // 1. Parse regions/*.regions.jsonc or *.regions.json
      const regionsDir = path.join(modDir, "regions");
      const foundIdsForMod = [];
      if (fs.existsSync(regionsDir) && fs.statSync(regionsDir).isDirectory()) {
        for (const f of fs.readdirSync(regionsDir)) {
          if (!/\.regions\.jsonc?$/i.test(f)) continue;
          const parsed = readJsoncSafe(path.join(regionsDir, f), null);
          if (!parsed || typeof parsed !== "object") continue;

          for (const [key, def] of Object.entries(parsed)) {
            if (!def || typeof def !== "object") continue;
            const min = Array.isArray(def.Min) && def.Min.length >= 2 ? [Number(def.Min[0]), Number(def.Min[1])] : null;
            const max = Array.isArray(def.Max) && def.Max.length >= 2 ? [Number(def.Max[0]), Number(def.Max[1])] : null;
            if (!min || !max) continue;

            const minZ = Number.isFinite(Number(def.MinZ)) ? Number(def.MinZ) : -15000;
            const maxZ = Number.isFinite(Number(def.MaxZ)) ? Number(def.MaxZ) : 25000;
            const landing =
              Array.isArray(def.LandingLocation) && def.LandingLocation.length >= 3
                ? def.LandingLocation.map(Number)
                : [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (minZ + maxZ) / 2];

            // Resolve disk PNG map image (e.g., "RuneSchema/mods/WintumberValley/map/WintumberValley.png")
            let imagePath = "";
            if (typeof def.Image === "string" && def.Image.trim()) {
              const candidates = [
                path.join(ue4ssModsDir, def.Image),
                path.join(modDir, def.Image),
                path.join(modDir, "map", path.basename(def.Image)),
              ];
              imagePath = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || "";
            }
            if (!imagePath) {
              const mapDir = path.join(modDir, "map");
              if (fs.existsSync(mapDir)) {
                const img = fs.readdirSync(mapDir).find((n) => /\.(png|jpe?g|webp)$/i.test(n));
                if (img) imagePath = path.join(mapDir, img);
              }
            }

            const id = `mod-${slugify(key)}`;
            foundIdsForMod.push(id);
            const paksRoot = path.join(modDir, "paks");
            const modPaksDir = fs.existsSync(paksRoot) && fs.statSync(paksRoot).isDirectory() ? paksRoot : "";
            const cachedLevelHmap = path.join(ensureAppDataDirs(appDataRoot).root, "world-map", "cache", `${id}.hmap.bin`);
            const levelOrigin =
              Array.isArray(def.$MainlandAttachment?.Origin) && def.$MainlandAttachment.Origin.length >= 3
                ? def.$MainlandAttachment.Origin.map(Number)
                : [0, 0, 0];
            regionsById.set(id, {
              id,
              key,
              title: def.Title || modTitle || key,
              biome: `Mod: ${def.Group || def.Title || modTitle}`,
              description: def.Description || modJson.description || "",
              modId: modJson.id || modEntry.name,
              modName: modTitle,
              modAuthor,
              modVersion,
              isModded: true,
              boundsMin: [min[0], min[1], minZ],
              boundsMax: [max[0], max[1], maxZ],
              landing,
              polygon: Array.isArray(def.Polygon) ? def.Polygon : null,
              imagePath,
              heightmapPath: fs.existsSync(cachedLevelHmap) ? cachedLevelHmap : "",
              modPaksDir,
              levelOrigin,
              textureRef: def.$MainlandAttachment?.Layer?.Texture || "",
              level: def.$MainlandAttachment?.Level || "",
              gateAddress: "",
            });
          }
        }
      }

      // 2. Parse gate-entry.json (enriches existing modded region OR adds standalone AstralGate realm like OuterIsles)
      const gateFile = path.join(modDir, "gate-entry.json");
      if (fs.existsSync(gateFile)) {
        const gate = readJsoncSafe(gateFile, null);
        if (gate && typeof gate === "object") {
          const gateAddr = gate.effectiveAddress || gate.address || "";
          if (foundIdsForMod.length > 0) {
            for (const rid of foundIdsForMod) {
              const rec = regionsById.get(rid);
              if (rec && gateAddr) rec.gateAddress = gateAddr;
            }
          } else if (Array.isArray(gate.origin) && gate.origin.length >= 2) {
            const origin = gate.origin.map(Number);
            const arrival =
              Array.isArray(gate.arrival?.world) && gate.arrival.world.length >= 3
                ? gate.arrival.world.map(Number)
                : [origin[0], origin[1], origin[2] || 0];

            // Parse realm display name from realmTableRow DevComment ("v1|The Outer Isles|...")
            let realmTitle = modTitle;
            const rows = gate.realmTableRow && typeof gate.realmTableRow === "object" ? Object.values(gate.realmTableRow) : [];
            for (const table of rows) {
              if (!table || typeof table !== "object") continue;
              for (const row of Object.values(table)) {
                const dev = String(row?.DevComment || "");
                const parts = dev.split("|");
                if (parts.length >= 2 && parts[1].trim()) {
                  realmTitle = parts[1].trim();
                  break;
                }
              }
            }

            // Look for any map image in mod folder
            let imagePath = "";
            const mapDir = path.join(modDir, "map");
            if (fs.existsSync(mapDir)) {
              const img = fs.readdirSync(mapDir).find((n) => /\.(png|jpe?g|webp)$/i.test(n));
              if (img) imagePath = path.join(mapDir, img);
            }

            let halfSpan = 55000;
            let boundsMin = [origin[0] - halfSpan, origin[1] - halfSpan, arrival[2] - 15000];
            let boundsMax = [origin[0] + halfSpan, origin[1] + halfSpan, arrival[2] + 35000];
            let subLandmarks = [];
            let heightmapPath = "";

            // Prefer full `world.json` heightmap cartography + isleRegions subregions when available (e.g. OuterIsles!)
            const worldJsonFile = path.join(modDir, "world.json");
            if (fs.existsSync(worldJsonFile)) {
              const rendered = ensureWorldJsonMapArtifacts({
                worldJsonPath: worldJsonFile,
                modKey: gate.id || modEntry.name,
                appDataRoot,
                defaultOrigin: origin,
              });
              if (rendered) {
                if (!imagePath && rendered.imagePath) imagePath = rendered.imagePath;
                if (rendered.heightmapPath) heightmapPath = rendered.heightmapPath;
                if (Array.isArray(rendered.boundsMin)) boundsMin = rendered.boundsMin;
                if (Array.isArray(rendered.boundsMax)) boundsMax = rendered.boundsMax;
                if (Array.isArray(rendered.subregions) && rendered.subregions.length) {
                  subLandmarks = rendered.subregions;
                }
              }
            }

            // Fallback: if no world.json subregions, read water-traversal.json landmarks
            const waterFile = path.join(modDir, "water-traversal.json");
            if (!subLandmarks.length && fs.existsSync(waterFile)) {
              const waterData = readJsoncSafe(waterFile, null);
              if (Array.isArray(waterData?.regions)) {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const wr of waterData.regions) {
                  const shore = wr?.definition?.shore;
                  if (!Array.isArray(shore) || shore.length < 3) continue;
                  if (/OffshoreSea|Ocean/i.test(wr.id || "")) {
                    for (const pt of shore) {
                      const wx = origin[0] + Number(pt[0]);
                      const wy = origin[1] + Number(pt[1]);
                      if (wx < minX) minX = wx;
                      if (wx > maxX) maxX = wx;
                      if (wy < minY) minY = wy;
                      if (wy > maxY) maxY = wy;
                    }
                  } else {
                    let sx = 0, sy = 0;
                    const worldPoly = [];
                    for (const pt of shore) {
                      const wx = origin[0] + Number(pt[0]);
                      const wy = origin[1] + Number(pt[1]);
                      sx += wx; sy += wy;
                      worldPoly.push([wx, wy]);
                    }
                    const cx = sx / shore.length;
                    const cy = sy / shore.length;
                    const wz = Number.isFinite(Number(wr?.definition?.level)) ? Number(wr.definition.level) : arrival[2];
                    const cleanLabel = String(wr.id || "Landmark").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\d+$/, "").trim();
                    if (!subLandmarks.some((l) => l.name === cleanLabel)) {
                      subLandmarks.push({ id: slugify(wr.id), name: cleanLabel, loc: [cx, cy, wz], polygon: worldPoly });
                    }
                  }
                }
                if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
                  boundsMin = [minX, minY, arrival[2] - 15000];
                  boundsMax = [maxX, maxY, arrival[2] + 35000];
                }
              }
            }

            const id = `mod-${slugify(gate.id || modEntry.name)}`;
            regionsById.set(id, {
              id,
              key: gate.id || modEntry.name,
              title: realmTitle,
              biome: `Mod: ${realmTitle}`,
              description: modJson.description || (gateAddr ? `Astral Gate Address: ${gateAddr}` : "Modded World Realm"),
              modId: modJson.id || modEntry.name,
              modName: modTitle,
              modAuthor,
              modVersion,
              isModded: true,
              boundsMin,
              boundsMax,
              landing: arrival,
              polygon: null,
              subLandmarks,
              imagePath,
              heightmapPath,
              textureRef: "",
              level: gate.level || "",
              gateAddress: gateAddr,
            });
          }
        }
      }
    }
  }

  return [...regionsById.values()].sort((a, b) => a.title.localeCompare(b.title));
}

let inflightWorldExtract = null;

function resolveUsmapFile(appDataRoot = "", extraDir = "") {
  const paths = ensureAppDataDirs(appDataRoot);
  const cfg = loadConfig(appDataRoot);
  if (cfg.usmapPath && fs.existsSync(cfg.usmapPath)) return cfg.usmapPath;
  const dirs = [paths.usmapDir, extraDir, path.resolve(__dirname, "..", "resources", "usmap")].filter(Boolean);
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    try {
      const files = fs.readdirSync(d).filter((f) => f.toLowerCase().endsWith(".usmap")).sort();
      if (files.length) return path.join(d, files[files.length - 1]);
    } catch {}
  }
  return "";
}

function resolveExtractorExe(envPaths = {}) {
  const candidates = [
    envPaths.resourcesPath ? path.join(envPaths.resourcesPath, "extractor", "RsdwModExtractor.exe") : "",
    path.resolve(__dirname, "..", "bin", "extractor", "RsdwModExtractor.exe"),
    path.resolve(__dirname, "..", "..", "tools", "ModExtractor", "RsdwModExtractor", "bin", "Release", "net10.0", "win-x64", "RsdwModExtractor.exe"),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || "";
}

async function ensureWorldMapTexturesExtracted(appDataRoot = "", envPaths = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const mapDir = path.join(paths.root, "world-map");
  fs.mkdirSync(mapDir, { recursive: true });

  const landmassJpg = path.join(mapDir, "ashenfall_landmass.jpg");
  const dowdunJpg = path.join(mapDir, "dowdun_underground.jpg");
  const heightmapBin = path.join(mapDir, "ashenfall_heightmap.bin");
  const dowdunHeightmapBin = path.join(mapDir, "dowdun_underground_heightmap.bin");
  if (fs.existsSync(landmassJpg) && fs.existsSync(heightmapBin) && fs.existsSync(dowdunHeightmapBin)) {
    return {
      ashenfall: landmassJpg,
      dowdun: fs.existsSync(dowdunJpg) ? dowdunJpg : "",
      ashenfallHeightmap: heightmapBin,
      dowdunHeightmap: dowdunHeightmapBin,
    };
  }

  if (inflightWorldExtract) return inflightWorldExtract;

  inflightWorldExtract = (async () => {
    const exe = resolveExtractorExe(envPaths);
    const cfg = loadConfig(appDataRoot);
    const installs = detectGameInstalls(cfg.gameInstallPath || cfg.gameDir || "");
    const paksDir = installs[0]?.paksDir || "";
    if (!exe || !paksDir || !fs.existsSync(paksDir)) {
      return {
        ashenfall: fs.existsSync(landmassJpg) ? landmassJpg : "",
        dowdun: fs.existsSync(dowdunJpg) ? dowdunJpg : "",
        ashenfallHeightmap: fs.existsSync(heightmapBin) ? heightmapBin : "",
        dowdunHeightmap: fs.existsSync(dowdunHeightmapBin) ? dowdunHeightmapBin : "",
      };
    }
    const usmap = resolveUsmapFile(appDataRoot, envPaths.resourcesPath ? path.join(envPaths.resourcesPath, "usmap") : "");
    const args = ["--export-world-map", "--input", paksDir, "--game-paks", paksDir, "--out", mapDir];
    if (usmap) args.push("--usmap", usmap);

    await new Promise((resolve) => {
      const child = spawn(exe, args, { windowsHide: true, stdio: "ignore" });
      child.on("close", () => resolve());
      child.on("error", () => resolve());
    });

    return {
      ashenfall: fs.existsSync(landmassJpg) ? landmassJpg : "",
      dowdun: fs.existsSync(dowdunJpg) ? dowdunJpg : "",
      ashenfallHeightmap: fs.existsSync(heightmapBin) ? heightmapBin : "",
      dowdunHeightmap: fs.existsSync(dowdunHeightmapBin) ? dowdunHeightmapBin : "",
    };
  })().finally(() => {
    inflightWorldExtract = null;
  });

  return inflightWorldExtract;
}

const inflightModHmaps = new Map();

async function ensureModLevelHeightmap(mod, { appDataRoot = "", envPaths = {} } = {}) {
  if (!mod) return "";
  if (mod.heightmapPath && fs.existsSync(mod.heightmapPath)) return mod.heightmapPath;
  if (!mod.modPaksDir || !fs.existsSync(mod.modPaksDir)) return "";

  const paths = ensureAppDataDirs(appDataRoot);
  const cacheDir = path.join(paths.root, "world-map", "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const outBin = path.join(cacheDir, `${mod.id}.hmap.bin`);
  if (fs.existsSync(outBin)) return outBin;

  if (inflightModHmaps.has(outBin)) return inflightModHmaps.get(outBin);

  const task = (async () => {
    const exe = resolveExtractorExe(envPaths);
    const cfg = loadConfig(appDataRoot);
    const installs = detectGameInstalls(cfg.gameInstallPath || cfg.gameDir || "");
    const paksDir = installs[0]?.paksDir || "";
    if (!exe || !paksDir || !fs.existsSync(paksDir)) return "";
    const usmap = resolveUsmapFile(appDataRoot, envPaths.resourcesPath ? path.join(envPaths.resourcesPath, "usmap") : "");
    const origin = Array.isArray(mod.levelOrigin) && mod.levelOrigin.length >= 3 ? mod.levelOrigin : [0, 0, 0];
    const bMin = mod.boundsMin || [-50000, -50000, -15000];
    const bMax = mod.boundsMax || [50000, 50000, 35000];
    const args = [
      "--export-level-heightmap",
      "--input", mod.modPaksDir,
      "--game-paks", paksDir,
      "--out", outBin,
      "--origin", `${origin[0]},${origin[1]},${origin[2]}`,
      "--bounds", `${bMin[0]},${bMin[1]},${bMax[0]},${bMax[1]}`,
      "--z-range", `${bMin[2] ?? -20000},${bMax[2] ?? 35000}`,
      "--grid", "257",
    ];
    if (mod.level) args.push("--level", mod.level);
    if (usmap) args.push("--usmap", usmap);

    await new Promise((resolve) => {
      const child = spawn(exe, args, { windowsHide: true, stdio: "ignore" });
      child.on("close", () => resolve());
      child.on("error", () => resolve());
    });
    return fs.existsSync(outBin) ? outBin : "";
  })().finally(() => {
    inflightModHmaps.delete(outBin);
  });

  inflightModHmaps.set(outBin, task);
  return task;
}

/**
 * Build a minimal, 100% standards-compliant binary glTF 2.0 (.glb) horizontal plane mesh
 * matching exact UE world centimeter bounds (converted to meters, Y-up: X_three = X_ue/100, Y_three = Z_ue/100, Z_three = Y_ue/100).
 * Optionally embeds a PNG/JPEG map texture directly inside the GLB buffer!
 */
function buildMapTileGlb({ minCm, maxCm, yCm = 0, originCm = [0, 0, 0], imageBytes = null, mimeType = "image/jpeg", baseColorRgba = [0.22, 0.30, 0.26, 1.0], name = "WorldMapTile" }) {
  const x0 = (minCm[0] - originCm[0]) / 100;
  const x1 = (maxCm[0] - originCm[0]) / 100;
  const z0 = (minCm[1] - originCm[1]) / 100;
  const z1 = (maxCm[1] - originCm[1]) / 100;
  const y = (yCm - (originCm[2] || 0)) / 100;

  // 4 vertices forming a flat horizontal quad at elevation y, facing +Y (up)
  // U runs west->east (x0->x1), V runs north->south (z0->z1) matching UE top-down map projection
  const positions = new Float32Array([
    x0, y, z0,
    x1, y, z0,
    x1, y, z1,
    x0, y, z1,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1,
  ]);
  // Winding order counter-clockwise when viewed from +Y looking down (-Y)
  const indices = new Uint16Array([0, 3, 2, 0, 2, 1]);

  const posBuf = Buffer.from(positions.buffer);
  const normBuf = Buffer.from(normals.buffer);
  const uvBuf = Buffer.from(uvs.buffer);
  const idxBuf = Buffer.from(indices.buffer);

  const chunks = [];
  const bufferViews = [];
  let offset = 0;

  function appendChunk(buf, target) {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const bvIndex = bufferViews.length;
    const bv = { buffer: 0, byteOffset: offset, byteLength: buf.length };
    if (target) bv.target = target;
    bufferViews.push(bv);
    chunks.push(buf);
    offset += buf.length;
    return bvIndex;
  }

  const bvPos = appendChunk(posBuf, 34962);
  const bvNorm = appendChunk(normBuf, 34962);
  const bvUv = appendChunk(uvBuf, 34962);
  const bvIdx = appendChunk(idxBuf, 34963);

  let bvImg = -1;
  if (imageBytes && imageBytes.length > 0) {
    bvImg = appendChunk(Buffer.isBuffer(imageBytes) ? imageBytes : Buffer.from(imageBytes));
  }

  // Pad total binary chunk to 4 bytes
  const binPad = (4 - (offset % 4)) % 4;
  if (binPad) {
    chunks.push(Buffer.alloc(binPad));
    offset += binPad;
  }
  const binBuf = Buffer.concat(chunks);

  const material = {
    name: `${name}_Mat`,
    doubleSided: true,
    ...(imageBytes && mimeType === "image/png" ? { alphaMode: "BLEND" } : {}),
    pbrMetallicRoughness: {
      baseColorFactor: imageBytes ? [1, 1, 1, 1] : baseColorRgba,
      metallicFactor: 0,
      roughnessFactor: 0.92,
    },
  };

  const gltf = {
    asset: { version: "2.0", generator: "RSDWBaseBuilder-WorldMap" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [
      {
        name,
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    materials: [material],
    accessors: [
      {
        bufferView: bvPos,
        componentType: 5126,
        count: 4,
        type: "VEC3",
        min: [Math.min(x0, x1), y, Math.min(z0, z1)],
        max: [Math.max(x0, x1), y, Math.max(z0, z1)],
      },
      { bufferView: bvNorm, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: bvUv, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: bvIdx, componentType: 5123, count: 6, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: binBuf.length }],
  };

  if (bvImg >= 0) {
    gltf.textures = [{ sampler: 0, source: 0 }];
    gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
    gltf.images = [{ bufferView: bvImg, mimeType }];
    material.pbrMetallicRoughness.baseColorTexture = { index: 0 };
  }

  let jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  }

  const totalLength = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
}

const datasetCache = new Map(); // key -> { ts, value }
const tileGlbCache = new Map(); // key -> { sig, buffer }

function invalidateWorldMapCache() {
  modDirsCache.clear();
  datasetCache.clear();
  tileGlbCache.clear();
}

function fileStamp(p) {
  try {
    if (!p || !fs.existsSync(p)) return "0";
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "0";
  }
}

function buildWorldDatasetPayload({ catalogVersion = "1.1.0.1", appDataRoot = "", force = false } = {}) {
  const cacheKey = `${catalogVersion}|${String(appDataRoot || "default")}`;
  const hit = datasetCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.ts < 15000) {
    return hit.value;
  }
  const moddedRegions = discoverModdedRegions(appDataRoot);

  const sections = [];
  const overview = [];
  const realms = [
    {
      id: "ashenfall",
      name: "Ashenfall",
      biome: "Ashenfall",
      isModded: false,
      boundsMin: ASHENFALL_BOUNDS.min,
      boundsMax: ASHENFALL_BOUNDS.max,
      regionCount: VANILLA_ASHENFALL_REGIONS.filter((r) => r.biome === "Ashenfall").length,
    },
    {
      id: "dowdun-underground",
      name: "Dowdun Underground",
      biome: "Dowdun Underground",
      isModded: false,
      boundsMin: DOWDUN_UNDERGROUND_BOUNDS.min,
      boundsMax: DOWDUN_UNDERGROUND_BOUNDS.max,
      regionCount: VANILLA_ASHENFALL_REGIONS.filter((r) => r.biome === "Dowdun Underground").length,
    },
  ];

  // Overview tile #1: Ashenfall Mainland
  overview.push({
    source: "tile_ashenfall",
    overview_path: "tiles/ashenfall.glb",
    bounds: [ASHENFALL_BOUNDS.min, ASHENFALL_BOUNDS.max],
    biome: "Ashenfall",
  });

  // Overview tile #2: Dowdun Underground
  overview.push({
    source: "tile_dowdun_underground",
    overview_path: "tiles/dowdun_underground.glb",
    bounds: [DOWDUN_UNDERGROUND_BOUNDS.min, DOWDUN_UNDERGROUND_BOUNDS.max],
    biome: "Dowdun Underground",
  });

  // Vanilla Ashenfall & Dowdun sections
  for (const r of VANILLA_ASHENFALL_REGIONS) {
    const min = [r.loc[0] - r.radius, r.loc[1] - r.radius, r.loc[2] - 4000];
    const max = [r.loc[0] + r.radius, r.loc[1] + r.radius, r.loc[2] + 8000];
    sections.push({
      id: r.id,
      name: r.name,
      biome: r.biome,
      path: `sections/${r.id}.json`,
      bounds_cm: { min, max },
      focus_cm: r.loc,
      placements: 1,
      visible_placements: 1,
      terrain: 1,
      is_modded: false,
    });
  }

  // Modded regions from RuneSchema / AstralGate packs
  for (const m of moddedRegions) {
    const tileSource = `tile_${m.id}`;
    overview.push({
      source: tileSource,
      overview_path: `tiles/${m.id}.glb`,
      bounds: [m.boundsMin, m.boundsMax],
      biome: m.biome,
      is_modded: true,
      polygon: m.polygon,
    });
    realms.push({
      id: m.id,
      name: m.title,
      biome: m.biome,
      isModded: true,
      modId: m.modId,
      modAuthor: m.modAuthor,
      modVersion: m.modVersion,
      gateAddress: m.gateAddress,
      description: m.description,
      boundsMin: m.boundsMin,
      boundsMax: m.boundsMax,
      landing: m.landing,
      hasMapImage: Boolean(m.imagePath),
      regionCount: 1,
    });
    sections.push({
      id: m.id,
      name: m.gateAddress ? `${m.title} [Mod • ${m.gateAddress}]` : `${m.title} [Mod]`,
      biome: m.biome,
      path: `sections/${m.id}.json`,
      bounds_cm: { min: m.boundsMin, max: m.boundsMax },
      focus_cm: m.landing,
      placements: 1,
      visible_placements: 1,
      terrain: 1,
      is_modded: true,
      mod_id: m.modId,
      mod_author: m.modAuthor,
      gate_address: m.gateAddress,
      description: m.description,
      polygon: m.polygon,
    });
    if (Array.isArray(m.subLandmarks)) {
      for (const lm of m.subLandmarks) {
        const sid = `${m.id}-${lm.id}`;
        const r = 18000;
        const bMin = Array.isArray(lm.boundsMin) ? lm.boundsMin : [lm.loc[0] - r, lm.loc[1] - r, lm.loc[2] - 4000];
        const bMax = Array.isArray(lm.boundsMax) ? lm.boundsMax : [lm.loc[0] + r, lm.loc[1] + r, lm.loc[2] + 8000];
        sections.push({
          id: sid,
          name: lm.name,
          biome: m.biome,
          path: `sections/${sid}.json`,
          bounds_cm: { min: bMin, max: bMax },
          focus_cm: lm.loc,
          placements: 1,
          visible_placements: 1,
          terrain: 1,
          is_modded: true,
          parent_mod_id: m.id,
          mod_id: m.modId,
          color: lm.color || "#62d6f8",
          polygon: lm.polygon || null,
        });
      }
    }
  }

  const sceneHash = crypto
    .createHash("sha256")
    .update(`RSDW.WorldIndex.v1:${catalogVersion}`)
    .digest("hex");

  const index = {
    schema: "RSDW.WorldIndex.v1",
    version: catalogVersion,
    scene_sha256: sceneHash,
    shared: "WorldShared.json",
    spanning: "spanning.json",
    default_area: "Ashenfall",
    default_section_id: "bramblemead-valley",
    realms,
    sections,
  };

  const shared = {
    schema: "RSDW.WorldShared.v1",
    version: catalogVersion,
    region: {
      origin_cm: [0, 0, 0],
      bounds_cm: { min: ASHENFALL_BOUNDS.min, max: ASHENFALL_BOUNDS.max },
    },
    assets: [],
    overview,
  };

  const result = { index, shared, moddedRegions, sections };
  datasetCache.set(cacheKey, { ts: Date.now(), value: result });
  return result;
}

function buildSectionPayload(sectionId, { catalogVersion = "1.1.0.1", appDataRoot = "" } = {}) {
  const { sections, moddedRegions } = buildWorldDatasetPayload({ catalogVersion, appDataRoot });
  const sec = sections.find((s) => s.id === sectionId);
  if (!sec) return null;

  const isDowdunUg = sec.biome === "Dowdun Underground";
  const modded = moddedRegions.find((m) => m.id === sectionId || m.id === sec.parent_mod_id);
  const tileSource = modded
    ? `tile_${modded.id}`
    : isDowdunUg
      ? "tile_dowdun_underground"
      : "tile_ashenfall";
  const tilePath = modded
    ? `tiles/${modded.id}.glb`
    : isDowdunUg
      ? "tiles/dowdun_underground.glb"
      : "tiles/ashenfall.glb";

  return {
    schema: "RSDW.WorldSection.v1",
    id: sec.id,
    name: sec.name,
    biome: sec.biome,
    bounds_cm: sec.bounds_cm,
    focus_cm: sec.focus_cm,
    terrain: [
      {
        source: tileSource,
        path: tilePath,
        bounds: [sec.bounds_cm.min, sec.bounds_cm.max],
      },
    ],
    placements: [],
  };
}

function readHmapBinary(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || buf.subarray(0, 4).toString("ascii") !== "HMAP") return null;
  const width = buf.readUInt16LE(4);
  const height = buf.readUInt16LE(6);
  const minX = buf.readFloatLE(8);
  const minY = buf.readFloatLE(12);
  const maxX = buf.readFloatLE(16);
  const maxY = buf.readFloatLE(20);
  if (buf.length < 24 + width * height * 2) return null;
  const heights = new Int16Array(width * height);
  for (let i = 0; i < width * height; i++) {
    heights[i] = buf.readInt16LE(24 + i * 2);
  }
  return { width, height, minX, minY, maxX, maxY, heights };
}

/**
 * Build a TRUE 3D displaced heightmap terrain mesh (.glb) from an HMAP Int16 grid
 * with smooth finite-difference vertex normals and draped cartographic map texture!
 * Raycasting onto this GLB snaps buildings to the exact real UE world elevation Z!
 */
function buildHeightmapTerrainGlb({
  hmap,
  originCm = [0, 0, 0],
  imageBytes = null,
  mimeType = "image/jpeg",
  baseColorRgba = [0.22, 0.30, 0.26, 1.0],
  name = "WorldTerrainMesh",
  targetGrid = 257,
  minClampCm = -32000,
  alphaMask = false,
  hillshadeStrength = 0.42,
}) {
  const srcW = hmap.width;
  const srcH = hmap.height;
  const gw = Math.min(srcW, Math.max(17, targetGrid));
  const gh = Math.min(srcH, Math.max(17, targetGrid));
  const vertCount = gw * gh;
  const quadCount = (gw - 1) * (gh - 1);
  const idxCount = quadCount * 6;

  const x0 = (hmap.minX - originCm[0]) / 100;
  const x1 = (hmap.maxX - originCm[0]) / 100;
  const z0 = (hmap.minY - originCm[1]) / 100;
  const z1 = (hmap.maxY - originCm[1]) / 100;
  const origZ = originCm[2] || 0;
  const stepXM = (x1 - x0) / (gw - 1);
  const stepZM = (z1 - z0) / (gh - 1);

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const yGrid = new Float32Array(vertCount);

  let minY = Infinity;
  let maxY = -Infinity;
  for (let gy = 0; gy < gh; gy++) {
    const v = gy / (gh - 1);
    const sy = Math.min(srcH - 1, Math.round(v * (srcH - 1)));
    const zPos = z0 + v * (z1 - z0);
    for (let gx = 0; gx < gw; gx++) {
      const u = gx / (gw - 1);
      const sx = Math.min(srcW - 1, Math.round(u * (srcW - 1)));
      const xPos = x0 + u * (x1 - x0);
      const rawCm = Math.max(minClampCm, hmap.heights[sy * srcW + sx]);
      const yPos = (rawCm - origZ) / 100;
      const vi = gy * gw + gx;
      yGrid[vi] = yPos;
      if (yPos < minY) minY = yPos;
      if (yPos > maxY) maxY = yPos;
      positions[vi * 3] = xPos;
      positions[vi * 3 + 1] = yPos;
      positions[vi * 3 + 2] = zPos;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  // Smooth vertex normals + directional 3D topographic hillshading (COLOR_0) so ridges,
  // mountains, valleys, caverns, and craters pop crisply from both top-down and oblique views!
  const colors = new Float32Array(vertCount * 4);
  // Northwest sun vector (elev ~44 deg) for classic cartographic 3D relief
  const sunX = -0.56, sunY = 0.68, sunZ = -0.47;
  const elevSpan = Math.max(1.0, maxY - minY);
  const hs = Math.max(0, Math.min(0.85, Number(hillshadeStrength) || 0));

  for (let gy = 0; gy < gh; gy++) {
    const ym = gy > 0 ? gy - 1 : 0;
    const yp = gy < gh - 1 ? gy + 1 : gh - 1;
    const dzSpan = Math.max(0.01, (yp - ym) * stepZM);
    for (let gx = 0; gx < gw; gx++) {
      const xm = gx > 0 ? gx - 1 : 0;
      const xp = gx < gw - 1 ? gx + 1 : gw - 1;
      const dxSpan = Math.max(0.01, (xp - xm) * stepXM);
      const dydx = (yGrid[gy * gw + xp] - yGrid[gy * gw + xm]) / dxSpan;
      const dydz = (yGrid[yp * gw + gx] - yGrid[ym * gw + gx]) / dzSpan;
      const nx = -dydx;
      const ny = 1.0;
      const nz = -dydz;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      const nnx = nx * invLen;
      const nny = ny * invLen;
      const nnz = nz * invLen;
      const vi = (gy * gw + gx) * 3;
      normals[vi] = nnx;
      normals[vi + 1] = nny;
      normals[vi + 2] = nnz;

      // Exaggerate slope slightly only for hillshade lighting (geometry Y stays 100% cm-accurate!)
      const sx = -dydx * 2.2;
      const sz = -dydz * 2.2;
      const sInv = 1 / Math.sqrt(sx * sx + 1.0 + sz * sz);
      const ndl = Math.max(0, Math.min(1, sx * sInv * sunX + sInv * sunY + sz * sInv * sunZ));
      const elevNorm = Math.max(0, Math.min(1, (yGrid[gy * gw + gx] - minY) / elevSpan));
      const shade = (1.0 - hs) + hs * (0.58 + 0.62 * ndl) * (0.90 + 0.16 * elevNorm);
      // Warm sunlit slopes, slightly cooler shadow slopes
      const warm = (ndl - 0.5) * 0.07 * hs;
      const ci = (gy * gw + gx) * 4;
      colors[ci] = Math.min(1.0, Math.max(0.35, shade + warm));
      colors[ci + 1] = Math.min(1.0, Math.max(0.35, shade));
      colors[ci + 2] = Math.min(1.0, Math.max(0.35, shade - warm * 0.8));
      colors[ci + 3] = 1.0;
    }
  }

  const indices = new Uint32Array(idxCount);
  let ii = 0;
  for (let gy = 0; gy < gh - 1; gy++) {
    for (let gx = 0; gx < gw - 1; gx++) {
      const a = gy * gw + gx;
      const b = a + 1;
      const c = a + gw;
      const d = c + 1;
      // Counter-clockwise viewed from +Y
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = d;
      indices[ii++] = a;
      indices[ii++] = d;
      indices[ii++] = b;
    }
  }

  const chunks = [];
  const bufferViews = [];
  let offset = 0;
  function appendChunk(buf, target) {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const bvIndex = bufferViews.length;
    const bv = { buffer: 0, byteOffset: offset, byteLength: buf.length };
    if (target) bv.target = target;
    bufferViews.push(bv);
    chunks.push(buf);
    offset += buf.length;
    return bvIndex;
  }

  const bvPos = appendChunk(Buffer.from(positions.buffer), 34962);
  const bvNorm = appendChunk(Buffer.from(normals.buffer), 34962);
  const bvUv = appendChunk(Buffer.from(uvs.buffer), 34962);
  const bvCol = appendChunk(Buffer.from(colors.buffer), 34962);
  const bvIdx = appendChunk(Buffer.from(indices.buffer), 34963);
  let bvImg = -1;
  if (imageBytes && imageBytes.length > 0) {
    bvImg = appendChunk(Buffer.isBuffer(imageBytes) ? imageBytes : Buffer.from(imageBytes));
  }
  const binPad = (4 - (offset % 4)) % 4;
  if (binPad) { chunks.push(Buffer.alloc(binPad)); offset += binPad; }
  const binBuf = Buffer.concat(chunks);

  const material = {
    name: `${name}_Mat`,
    doubleSided: true,
    ...(alphaMask ? { alphaMode: "MASK", alphaCutoff: 0.15 } : {}),
    pbrMetallicRoughness: {
      baseColorFactor: imageBytes ? [1, 1, 1, 1] : baseColorRgba,
      metallicFactor: 0,
      roughnessFactor: 0.88,
    },
  };

  const gltf = {
    asset: { version: "2.0", generator: "RSDWBaseBuilder-TrueHeightmap" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{
      name,
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 3 },
        indices: 4,
        material: 0,
      }],
    }],
    materials: [material],
    accessors: [
      {
        bufferView: bvPos,
        componentType: 5126,
        count: vertCount,
        type: "VEC3",
        min: [Math.min(x0, x1), minY, Math.min(z0, z1)],
        max: [Math.max(x0, x1), maxY, Math.max(z0, z1)],
      },
      { bufferView: bvNorm, componentType: 5126, count: vertCount, type: "VEC3" },
      { bufferView: bvUv, componentType: 5126, count: vertCount, type: "VEC2" },
      { bufferView: bvCol, componentType: 5126, count: vertCount, type: "VEC4" },
      { bufferView: bvIdx, componentType: 5125, count: idxCount, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: binBuf.length }],
  };

  if (bvImg >= 0) {
    gltf.textures = [{ sampler: 0, source: 0 }];
    gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
    gltf.images = [{ bufferView: bvImg, mimeType }];
    material.pbrMetallicRoughness.baseColorTexture = { index: 0 };
  }

  let jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const totalLength = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);
  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);
  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
}

async function generateTileGlbBuffer(tileId, { appDataRoot = "", envPaths = {} } = {}) {
  const cacheKey = `${tileId}|${String(appDataRoot || "default")}`;
  if (tileId === "ashenfall") {
    const tex = await ensureWorldMapTexturesExtracted(appDataRoot, envPaths);
    const sig = `${fileStamp(tex.ashenfall)}|${fileStamp(tex.ashenfallHeightmap)}`;
    const cached = tileGlbCache.get(cacheKey);
    if (cached && cached.sig === sig) return cached.buffer;

    const imgBytes = tex.ashenfall && fs.existsSync(tex.ashenfall) ? fs.readFileSync(tex.ashenfall) : null;
    const hmap = readHmapBinary(tex.ashenfallHeightmap);
    const buffer = hmap
      ? buildHeightmapTerrainGlb({
          hmap,
          imageBytes: imgBytes,
          mimeType: "image/jpeg",
          baseColorRgba: [0.18, 0.27, 0.22, 1.0],
          name: "Ashenfall_3DTerrain",
          targetGrid: 257,
          minClampCm: -14000,
          hillshadeStrength: 0.45,
        })
      : buildMapTileGlb({
          minCm: ASHENFALL_BOUNDS.min,
          maxCm: ASHENFALL_BOUNDS.max,
          yCm: ASHENFALL_BOUNDS.planeZ,
          imageBytes: imgBytes,
          mimeType: "image/jpeg",
          baseColorRgba: [0.18, 0.27, 0.22, 1.0],
          name: "Ashenfall_WorldMap",
        });
    tileGlbCache.set(cacheKey, { sig, buffer });
    return buffer;
  }

  if (tileId === "dowdun_underground") {
    const tex = await ensureWorldMapTexturesExtracted(appDataRoot, envPaths);
    const sig = `${fileStamp(tex.dowdun)}|${fileStamp(tex.dowdunHeightmap)}`;
    const cached = tileGlbCache.get(cacheKey);
    if (cached && cached.sig === sig) return cached.buffer;

    const imgBytes = tex.dowdun && fs.existsSync(tex.dowdun) ? fs.readFileSync(tex.dowdun) : null;
    const hmap = readHmapBinary(tex.dowdunHeightmap);
    const buffer = hmap
      ? buildHeightmapTerrainGlb({
          hmap,
          imageBytes: imgBytes,
          mimeType: "image/jpeg",
          baseColorRgba: [0.16, 0.14, 0.24, 1.0],
          name: "Dowdun_Underground_3DTerrain",
          targetGrid: 193,
          minClampCm: -24000,
          hillshadeStrength: 0.48,
        })
      : buildMapTileGlb({
          minCm: DOWDUN_UNDERGROUND_BOUNDS.min,
          maxCm: DOWDUN_UNDERGROUND_BOUNDS.max,
          yCm: DOWDUN_UNDERGROUND_BOUNDS.planeZ,
          imageBytes: imgBytes,
          mimeType: "image/jpeg",
          baseColorRgba: [0.16, 0.14, 0.24, 1.0],
          name: "Dowdun_Underground_Map",
        });
    tileGlbCache.set(cacheKey, { sig, buffer });
    return buffer;
  }

  const { moddedRegions } = buildWorldDatasetPayload({ appDataRoot });
  const mod = moddedRegions.find((m) => m.id === tileId);
  if (!mod) return null;

  let hmapPath = mod.heightmapPath || "";
  if (!hmapPath && mod.modPaksDir) {
    hmapPath = await ensureModLevelHeightmap(mod, { appDataRoot, envPaths });
  }

  const sig = `${fileStamp(mod.imagePath)}|${fileStamp(hmapPath)}|${mod.boundsMin.join(",")}`;
  const cached = tileGlbCache.get(cacheKey);
  if (cached && cached.sig === sig) return cached.buffer;

  let imgBytes = null;
  let mimeType = "image/png";
  if (mod.imagePath && fs.existsSync(mod.imagePath)) {
    imgBytes = fs.readFileSync(mod.imagePath);
    if (/\.jpe?g$/i.test(mod.imagePath)) mimeType = "image/jpeg";
  }

  const hmap = readHmapBinary(hmapPath);
  const isTransparentPng = mimeType === "image/png" && !mod.subLandmarks?.length;
  const buffer = hmap
    ? buildHeightmapTerrainGlb({
        hmap,
        imageBytes: imgBytes,
        mimeType,
        baseColorRgba: [0.16, 0.28, 0.36, 1.0],
        name: `ModTerrain_${mod.key}`,
        targetGrid: 257,
        alphaMask: isTransparentPng,
        hillshadeStrength: mod.subLandmarks?.length ? 0.34 : 0.46,
      })
    : buildMapTileGlb({
        minCm: mod.boundsMin,
        maxCm: mod.boundsMax,
        yCm: mod.landing[2] || 0,
        imageBytes: imgBytes,
        mimeType,
        baseColorRgba: [0.16, 0.28, 0.36, 1.0],
        name: `ModRegion_${mod.key}`,
      });
  tileGlbCache.set(cacheKey, { sig, buffer });
  return buffer;
}

const zoneExtractInFlight = new Map();

function sanitizeZoneId(raw) {
  return String(raw || "zone")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "zone";
}

async function ensureZone3dExtracted({
  zoneId = "",
  centerCm = null,
  radiusCm = 0,
  wholeRegion = false,
  appDataRoot = "",
  envPaths = {},
  force = false,
  onProgress = null,
} = {}) {
  const paths = ensureAppDataDirs(appDataRoot);
  const { sections } = buildWorldDatasetPayload({ appDataRoot });
  const matchedSec = sections.find((s) => s.id === zoneId) || null;
  const matchedVanilla = VANILLA_ASHENFALL_REGIONS.find((r) => r.id === zoneId) || null;
  const cx = Number.isFinite(Number(centerCm?.[0])) ? Number(centerCm[0]) : Number(matchedSec?.focus_cm?.[0] ?? 19582);
  const cy = Number.isFinite(Number(centerCm?.[1])) ? Number(centerCm[1]) : Number(matchedSec?.focus_cm?.[1] ?? 181310);
  const cz = Number.isFinite(Number(centerCm?.[2])) ? Number(centerCm[2]) : Number(matchedSec?.focus_cm?.[2] ?? -2500);
  const fullRegionRadius = Math.max(20000, Math.min(36000, Number(matchedVanilla?.radius || 22000)));
  const rad = wholeRegion
    ? fullRegionRadius
    : Math.max(4000, Math.min(36000, Number(radiusCm) || fullRegionRadius));
  const baseId = matchedSec ? matchedSec.id : sanitizeZoneId(zoneId || `spot_${Math.round(cx)}_${Math.round(cy)}`);
  const zonesRoot = path.join(paths.root, "world-map", "zones");
  // If whole-region cache exists already, prefer it automatically so users get full-region real-time coverage!
  const fullId = `${baseId}-full`;
  const hasFullCache = fs.existsSync(path.join(zonesRoot, fullId, "zone.json"));
  const cleanId = (wholeRegion || (!force && hasFullCache && matchedSec)) ? fullId : baseId;

  const zoneDir = path.join(zonesRoot, cleanId);
  const meshCacheDir = path.join(paths.root, "world-map", "zone-meshes");
  const zoneJsonPath = path.join(zoneDir, "zone.json");
  const terrainGlbPath = path.join(zoneDir, "terrain.glb");
  fs.mkdirSync(zoneDir, { recursive: true });
  fs.mkdirSync(meshCacheDir, { recursive: true });

  const ensureTerrainGlb = (doc, rebuildGlb = false) => {
    const hmapPath = path.join(zoneDir, doc.terrainHmap || "terrain.hmap.bin");
    const splatPath = path.join(zoneDir, doc.terrainSplat || "terrain_splat.png");
    const splatNewer =
      fs.existsSync(splatPath) &&
      fs.existsSync(terrainGlbPath) &&
      fs.statSync(splatPath).mtimeMs > fs.statSync(terrainGlbPath).mtimeMs;
    if (!fs.existsSync(terrainGlbPath) || force || rebuildGlb || splatNewer) {
      const hmap = readHmapBinary(hmapPath);
      if (hmap) {
        const imgBytes = fs.existsSync(splatPath) ? fs.readFileSync(splatPath) : null;
        const glbBuf = buildHeightmapTerrainGlb({
          hmap,
          originCm: [0, 0, 0],
          imageBytes: imgBytes,
          mimeType: "image/png",
          baseColorRgba: [1.0, 1.0, 1.0, 1.0],
          name: `ZoneTerrain_${cleanId}`,
          targetGrid: hmap.width,
          minClampCm: -24000,
          hillshadeStrength: 0.24,
        });
        fs.writeFileSync(terrainGlbPath, glbBuf);
      }
    }
    return {
      ...doc,
      zoneId: cleanId,
      baseZoneId: baseId,
      isWholeRegion: cleanId === fullId || rad >= fullRegionRadius,
      regionRadiusCm: fullRegionRadius,
      name: matchedSec?.name || cleanId,
      focusCm: [cx, cy, cz],
      terrainGlbUrl: `/api/world-map/zones/${encodeURIComponent(cleanId)}/terrain.glb`,
      terrainSplatUrl: `/api/world-map/zones/${encodeURIComponent(cleanId)}/terrain_splat.png`,
      meshBaseUrl: `/api/world-map/zone-meshes/`,
    };
  };

  if (!force && fs.existsSync(zoneJsonPath)) {
    const cached = readJsonSafe(zoneJsonPath, null);
    if (cached && cached.schema === "RSDW.WorldZone3D.v1" && Number(cached.terrainTextureVersion || 0) >= 2) {
      return ensureTerrainGlb(cached);
    }
  }

  if (zoneExtractInFlight.has(cleanId)) {
    return zoneExtractInFlight.get(cleanId);
  }

  const job = (async () => {
    const cfg = loadConfig(appDataRoot);
    const installs = detectGameInstalls(cfg.gameInstallPath || cfg.gameDir || "");
    const paksDir = installs[0]?.paksDir || "";
    const exePath = resolveExtractorExe(envPaths);
    const usmapPath = resolveUsmapFile(appDataRoot, envPaths.resourcesPath ? path.join(envPaths.resourcesPath, "usmap") : "");
    if (!paksDir || !fs.existsSync(paksDir)) {
      throw new Error("Game Content/Paks directory not found. Set your game directory in Game & Paks first.");
    }
    if (!exePath || !fs.existsSync(exePath)) {
      throw new Error("RsdwModExtractor.exe not found.");
    }

    const zoneHint = `${baseId} ${matchedSec?.name || ""} ${matchedSec?.biome || ""}`.trim();
    const args = [
      "--export-zone",
      "--input",
      paksDir,
      "--game-paks",
      paksDir,
      "--out",
      zoneDir,
      "--mesh-cache",
      meshCacheDir,
      "--zone-hint",
      zoneHint,
      "--bounds",
      `${Math.round(cx - rad)},${Math.round(cy - rad)},${Math.round(cx + rad)},${Math.round(cy + rad)}`,
      "--grid",
      wholeRegion || rad >= 18000 ? "257" : "193",
      "--max-meshes",
      wholeRegion || rad >= 18000 ? "650" : "360",
    ];
    if (usmapPath && fs.existsSync(usmapPath)) {
      args.push("--usmap", usmapPath);
    }
    if (matchedSec?.biome === "Dowdun Underground") {
      args.push("--z-range", "-22000,-11500");
    }

    await new Promise((resolve, reject) => {
      const child = spawn(exePath, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      let lineBuf = "";
      child.stdout.on("data", (chunk) => {
        lineBuf += chunk.toString("utf8");
        let nl;
        while ((nl = lineBuf.indexOf("\n")) >= 0) {
          const line = lineBuf.slice(0, nl).trim();
          lineBuf = lineBuf.slice(nl + 1);
          if (line.startsWith("PROGRESS:") && typeof onProgress === "function") {
            try { onProgress(JSON.parse(line.slice("PROGRESS:".length))); } catch {}
          }
        }
      });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `Zone extractor exited with code ${code}`));
      });
    });

    const doc = readJsonSafe(zoneJsonPath, null);
    if (!doc) throw new Error("Zone extraction did not produce zone.json");
    return ensureTerrainGlb(doc);
  })().finally(() => {
    zoneExtractInFlight.delete(cleanId);
  });

  zoneExtractInFlight.set(cleanId, job);
  return job;
}

module.exports = {
  ASHENFALL_BOUNDS,
  DOWDUN_UNDERGROUND_BOUNDS,
  VANILLA_ASHENFALL_REGIONS,
  stripJsoncComments,
  discoverModdedRegions,
  ensureWorldMapTexturesExtracted,
  ensureZone3dExtracted,
  buildMapTileGlb,
  readHmapBinary,
  buildHeightmapTerrainGlb,
  buildWorldDatasetPayload,
  buildSectionPayload,
  generateTileGlbBuffer,
  invalidateWorldMapCache,
};
