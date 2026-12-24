const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const UE_ARCHIVE_RE = /\.(pak|utoc|ucas)$/i;
const VANILLA_PAK_RE = /^(RSDragonwilds-(Windows|WinGDK)|pakchunk\d+-(Windows|WinGDK)|global)/i;

function parseSteamLibraryFolders(vdfText) {
  const paths = [];
  const regex = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = regex.exec(vdfText)) !== null) {
    paths.push(match[1].replace(/\\\\/g, "\\"));
  }
  return paths;
}

function queryWindowsSteamPaths() {
  if (process.platform !== "win32") return [];
  const found = [];
  const keys = [
    ["HKCU\\Software\\Valve\\Steam", "SteamPath"],
    ["HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"],
    ["HKLM\\SOFTWARE\\Valve\\Steam", "InstallPath"],
  ];
  for (const [key, value] of keys) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", value], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 2000,
      });
      const match = out.match(/REG_SZ\s+(.+)/i);
      if (match && match[1]) {
        found.push(match[1].trim().replace(/\//g, "\\"));
      }
    } catch {}
  }
  return found;
}

function candidateGameRoots() {
  const candidates = new Set();
  const steamDirs = new Set();

  if (process.platform === "win32") {
    for (const p of queryWindowsSteamPaths()) steamDirs.add(p);
    steamDirs.add("C:\\Program Files (x86)\\Steam");
    steamDirs.add("C:\\Program Files\\Steam");
    for (const drive of ["C", "D", "E", "F", "G", "H", "I", "J"]) {
      if (!fs.existsSync(`${drive}:\\`)) continue;
      steamDirs.add(`${drive}:\\SteamLibrary`);
      steamDirs.add(`${drive}:\\Steam`);
      steamDirs.add(`${drive}:\\Games\\Steam`);
      candidates.add(`${drive}:\\XboxGames\\RuneScape- Dragonwilds\\Content`);
      candidates.add(`${drive}:\\XboxGames\\RuneScape Dragonwilds\\Content`);
      candidates.add(`${drive}:\\Games\\RSDragonwilds`);
    }
  } else if (process.platform === "linux") {
    const home = os.homedir();
    steamDirs.add(path.join(home, ".local", "share", "Steam"));
    steamDirs.add(path.join(home, ".steam", "steam"));
    steamDirs.add(path.join(home, ".steam", "debian-installation"));
    steamDirs.add(path.join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"));
    for (const mountRoot of ["/mnt", "/media", path.join("/run/media", path.basename(home))]) {
      if (!fs.existsSync(mountRoot)) continue;
      try {
        for (const entry of fs.readdirSync(mountRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const m = path.join(mountRoot, entry.name);
          steamDirs.add(path.join(m, "SteamLibrary"));
          steamDirs.add(path.join(m, "Steam"));
        }
      } catch {}
    }
  } else if (process.platform === "darwin") {
    const home = os.homedir();
    steamDirs.add(path.join(home, "Library", "Application Support", "Steam"));
    candidates.add(path.join(home, "Games", "RSDragonwilds"));
  }

  for (const steamDir of steamDirs) {
    if (!steamDir || !fs.existsSync(steamDir)) continue;
    candidates.add(path.join(steamDir, "steamapps", "common", "RSDragonwilds"));
    candidates.add(path.join(steamDir, "steamapps", "common", "RuneScape Dragonwilds"));
    const vdfPath = path.join(steamDir, "steamapps", "libraryfolders.vdf");
    if (fs.existsSync(vdfPath)) {
      try {
        const libs = parseSteamLibraryFolders(fs.readFileSync(vdfPath, "utf8"));
        for (const lib of libs) {
          candidates.add(path.join(lib, "steamapps", "common", "RSDragonwilds"));
          candidates.add(path.join(lib, "steamapps", "common", "RuneScape Dragonwilds"));
        }
      } catch {}
    }
  }
  return Array.from(candidates);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readModToggleFile(filePath) {
  const map = new Map();
  if (!filePath || !fs.existsSync(filePath)) return map;
  try {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.replace(/[;#].*$/, "").trim();
      if (!line) continue;
      const m = line.match(/^([^:=]+)\s*[:=]\s*(\d+|true|false)$/i);
      if (m) {
        const name = m[1].trim().toLowerCase();
        const val = m[2].trim().toLowerCase();
        map.set(name, val === "1" || val === "true");
      }
    }
  } catch {}
  return map;
}

function groupArchiveTriplets(rootDir, { recursive = true, excludeDirs = [] } = {}) {
  const groups = new Map();
  const excludeLower = new Set(excludeDirs.map((d) => d.toLowerCase()));

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive && !excludeLower.has(entry.name.toLowerCase())) {
          walk(full);
        }
      } else if (entry.isFile() && UE_ARCHIVE_RE.test(entry.name)) {
        const stem = entry.name.replace(UE_ARCHIVE_RE, "");
        const key = `${dir.toLowerCase()}::${stem.toLowerCase()}`;
        if (!groups.has(key)) {
          groups.set(key, {
            name: stem,
            displayName: stem.replace(/_P$/i, "").replace(/[_-]+/g, " ").trim() || stem,
            dir,
            relativeDir: path.relative(rootDir, dir).replace(/\\/g, "/"),
            files: [],
            totalBytes: 0,
            modifiedMs: 0,
          });
        }
        const g = groups.get(key);
        const stat = fs.statSync(full);
        g.files.push(full);
        g.totalBytes += stat.size;
        g.modifiedMs = Math.max(g.modifiedMs, stat.mtimeMs);
      }
    }
  }

  if (rootDir && fs.existsSync(rootDir)) {
    walk(rootDir);
  }

  return Array.from(groups.values())
    .map((g) => {
      const primary =
        g.files.find((f) => f.toLowerCase().endsWith(".utoc")) ||
        g.files.find((f) => f.toLowerCase().endsWith(".pak")) ||
        g.files[0];
      return {
        name: g.name,
        displayName: g.displayName,
        dir: g.dir,
        relativeDir: g.relativeDir,
        primaryFile: primary,
        files: g.files.sort(),
        hasIoStore: g.files.some((f) => f.toLowerCase().endsWith(".utoc")),
        hasPak: g.files.some((f) => f.toLowerCase().endsWith(".pak")),
        totalBytes: g.totalBytes,
        modifiedUtc: new Date(g.modifiedMs).toISOString(),
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function findChildDirCaseInsensitive(parentDir, targetName) {
  if (!parentDir || !fs.existsSync(parentDir)) return "";
  try {
    const lower = targetName.toLowerCase();
    for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.toLowerCase() === lower) {
        return path.join(parentDir, entry.name);
      }
    }
  } catch {}
  return "";
}

function countJsonFiles(dir, maxDepth = 4, depth = 0) {
  if (!dir || !fs.existsSync(dir) || depth > maxDepth) return 0;
  let count = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["paks", "scripts", "bin", "cache", ".git"].includes(entry.name.toLowerCase())) {
          count += countJsonFiles(full, maxDepth, depth + 1);
        }
      } else if (/\.(json|jsonc)$/i.test(entry.name)) {
        count += 1;
      }
    }
  } catch {}
  return count;
}

function countRuneSchemaBuildings(modDir) {
  const buildingsDir = findChildDirCaseInsensitive(modDir, "buildings");
  if (!buildingsDir) return 0;
  let total = 0;
  try {
    for (const entry of fs.readdirSync(buildingsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(json|jsonc)$/i.test(entry.name)) continue;
      const data = readJsonSafe(path.join(buildingsDir, entry.name));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        for (const val of Object.values(data)) {
          if (val && typeof val === "object" && (val.Asset || val.asset || val.class_name)) {
            total += 1;
          }
        }
      }
    }
  } catch {}
  return total;
}

function readIdTxtInDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return null;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === "id.txt");
    if (!hit) return null;
    const raw = fs.readFileSync(path.join(dirPath, hit.name), "utf8").trim();
    const m = raw.match(/(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function inspectSingleRuneSchemaMod(modDir, toggleMap = new Map()) {
  const folderName = path.basename(modDir);
  const modJson = readJsonSafe(path.join(modDir, "mod.json"));
  const nexusModId = readIdTxtInDir(modDir);
  const internalPaksDir = findChildDirCaseInsensitive(modDir, "paks");
  const pakArchives = groupArchiveTriplets(modDir, { recursive: true });
  const jsonCount = countJsonFiles(modDir);
  const buildingPieceCount = countRuneSchemaBuildings(modDir);

  if (!pakArchives.length && jsonCount === 0 && !modJson) return null;

  let enabled = true;
  if (toggleMap.has(folderName.toLowerCase())) {
    enabled = toggleMap.get(folderName.toLowerCase());
  } else if (fs.existsSync(path.join(modDir, "disabled.txt"))) {
    enabled = false;
  }

  const totalBytes = pakArchives.reduce((sum, p) => sum + p.totalBytes, 0);
  let latestMs = 0;
  try {
    latestMs = fs.statSync(modDir).mtimeMs;
  } catch {}
  for (const p of pakArchives) {
    latestMs = Math.max(latestMs, Date.parse(p.modifiedUtc) || 0);
  }

  const displayName =
    (modJson?.name && String(modJson.name).trim()) ||
    folderName.replace(/[_-]+/g, " ").trim() ||
    folderName;
  const modId = (modJson?.id && String(modJson.id).trim()) || folderName;
  const version = (modJson?.version && String(modJson.version).trim()) || "";
  const rawAuthor = Array.isArray(modJson?.authors)
    ? modJson.authors.filter(Boolean).join(", ")
    : modJson?.author || modJson?.creator || "";
  const author = String(rawAuthor || "").trim();
  const description = (modJson?.description && String(modJson.description).trim()) || "";
  const contentRoot = (modJson?.contentRoot && String(modJson.contentRoot).trim()) || "";
  const requires = Array.isArray(modJson?.requires) ? modJson.requires.map(String) : [];

  const labelParts = ["RuneSchema"];
  if (buildingPieceCount > 0) labelParts.push(`Building Kit (${buildingPieceCount})`);
  if (pakArchives.length > 0) labelParts.push(`${pakArchives.length} pak${pakArchives.length === 1 ? "" : "s"}`);

  return {
    id: `runeschema:${modId}`,
    name: modId,
    folderName,
    displayName,
    version,
    author,
    description,
    contentRoot,
    requires,
    nexusModId,
    hasBuildings: buildingPieceCount > 0,
    buildingPieceCount,
    sourceCategory: "runeschema",
    sourceLabel: labelParts.join(" • "),
    inputPath: modDir,
    parentModDir: modDir,
    modDir,
    paksDir: internalPaksDir || (pakArchives[0]?.dir || ""),
    pakArchives,
    pakCount: pakArchives.length,
    isFolderGroup: true,
    jsonCount,
    enabled,
    hasIoStore: pakArchives.some((p) => p.hasIoStore),
    hasPak: pakArchives.some((p) => p.hasPak),
    totalBytes,
    modifiedUtc: new Date(latestMs || Date.now()).toISOString(),
  };
}

/**
 * Scan a RuneSchema root (e.g. Binaries/WinGDK/ue4ss/Mods/RuneSchema or Binaries/Win64/ue4ss/Mods/RuneSchema)
 * OR a RuneSchema/mods directory OR a single RuneSchema mod folder.
 */
function scanRuneSchemaRoot(targetDir) {
  const results = [];
  if (!targetDir || !fs.existsSync(targetDir)) return results;

  // Case 1: Single RuneSchema mod folder (has mod.json directly)
  if (fs.existsSync(path.join(targetDir, "mod.json"))) {
    const single = inspectSingleRuneSchemaMod(targetDir);
    if (single) results.push(single);
    return results;
  }

  // Case 2: RuneSchema root has internal /paks
  const rootPaks = findChildDirCaseInsensitive(targetDir, "paks");
  if (rootPaks) {
    for (const pak of groupArchiveTriplets(rootPaks, { recursive: true })) {
      results.push({
        id: `runeschema-pak:${pak.name}`,
        name: pak.name,
        displayName: pak.displayName,
        hasBuildings: false,
        buildingPieceCount: 0,
        sourceCategory: "runeschema_pak",
        sourceLabel: "RuneSchema /paks",
        inputPath: pak.primaryFile,
        modDir: rootPaks,
        paksDir: rootPaks,
        pakArchives: [pak],
        jsonCount: 0,
        enabled: true,
        hasIoStore: pak.hasIoStore,
        hasPak: pak.hasPak,
        totalBytes: pak.totalBytes,
        modifiedUtc: pak.modifiedUtc,
      });
    }
  }

  // Case 3: Either `targetDir/mods` or `targetDir` itself IS the `mods` directory
  const modsRoot =
    findChildDirCaseInsensitive(targetDir, "mods") ||
    (path.basename(targetDir).toLowerCase() === "mods" ? targetDir : "");
  if (!modsRoot) return results;

  const toggleMap = readModToggleFile(path.join(modsRoot, "runeschema.txt"));
  let entries;
  try {
    entries = fs.readdirSync(modsRoot, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
    const modDir = path.join(modsRoot, entry.name);
    const rec = inspectSingleRuneSchemaMod(modDir, toggleMap);
    if (rec) results.push(rec);
  }

  // Sort Building Kits first (by piece count desc), then mods with paks, then alphabetically
  return results.sort((a, b) => {
    if (Boolean(b.hasBuildings) !== Boolean(a.hasBuildings)) return b.hasBuildings ? 1 : -1;
    if ((b.buildingPieceCount || 0) !== (a.buildingPieceCount || 0)) return (b.buildingPieceCount || 0) - (a.buildingPieceCount || 0);
    if ((b.pakArchives?.length || 0) > 0 !== (a.pakArchives?.length || 0) > 0) return (b.pakArchives?.length || 0) > 0 ? 1 : -1;
    return a.displayName.localeCompare(b.displayName);
  });
}

function findGameRootUpwards(startDir) {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    const paksDirect = path.join(cur, "Content", "Paks");
    if (fs.existsSync(paksDirect) && fs.statSync(paksDirect).isDirectory()) {
      return { gameRoot: cur, paksDir: paksDirect };
    }
    const paksNested = path.join(cur, "RSDragonwilds", "Content", "Paks");
    if (fs.existsSync(paksNested) && fs.statSync(paksNested).isDirectory()) {
      return { gameRoot: path.join(cur, "RSDragonwilds"), paksDir: paksNested };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function discoverUe4ssDirs(gameRoots) {
  const found = new Set();
  for (const root of gameRoots) {
    if (!root || !fs.existsSync(root)) continue;
    // Check if root itself is ue4ss or contains ue4ss
    if (path.basename(root).toLowerCase() === "ue4ss") found.add(root);
    const directUe4ss = findChildDirCaseInsensitive(root, "ue4ss");
    if (directUe4ss) found.add(directUe4ss);

    // Scan ALL Binaries/* platform folders (Win64, WinGDK, etc.)
    const binariesDir = findChildDirCaseInsensitive(root, "Binaries");
    if (binariesDir) {
      try {
        for (const plat of fs.readdirSync(binariesDir, { withFileTypes: true })) {
          if (!plat.isDirectory()) continue;
          const platDir = path.join(binariesDir, plat.name);
          const ue4ss = findChildDirCaseInsensitive(platDir, "ue4ss");
          if (ue4ss) found.add(ue4ss);
        }
      } catch {}
    }
  }
  return Array.from(found);
}

function scanAllPakTriosInGame(scanRoots, { paksDir = "", runeSchemaDirs = [] } = {}) {
  const byStem = new Map();
  const seenDirs = new Set();

  function classifyLocation(dirPath, stem) {
    const norm = dirPath.replace(/\\/g, "/").toLowerCase();
    const isVanilla = VANILLA_PAK_RE.test(stem) && !/_p$/i.test(stem);
    if (isVanilla && paksDir && path.resolve(dirPath).toLowerCase() === path.resolve(paksDir).toLowerCase()) {
      return { sourceCategory: "base_pak", sourceLabel: "Content/Paks (Base Game)", includeVanilla: true, parentModDir: "" };
    }
    const rsMatch = norm.match(/\/runeschema\/mods\/([^/]+)/i);
    if (rsMatch) {
      const idx = norm.indexOf(rsMatch[0]);
      const parentModDir = dirPath.slice(0, idx + rsMatch[0].length);
      return {
        sourceCategory: "runeschema_trio",
        sourceLabel: `RuneSchema / ${path.basename(parentModDir)}`,
        includeVanilla: false,
        parentModDir,
      };
    }
    if (norm.includes("/runeschema/")) {
      return { sourceCategory: "runeschema_trio", sourceLabel: "RuneSchema /paks", includeVanilla: false, parentModDir: "" };
    }
    if (norm.includes("/content/paks/~mods")) {
      return { sourceCategory: "content_paks_mods", sourceLabel: "Content/Paks/~mods", includeVanilla: false, parentModDir: "" };
    }
    if (norm.includes("/content/paks/logicmods")) {
      return { sourceCategory: "content_paks_mods", sourceLabel: "Content/Paks/LogicMods", includeVanilla: false, parentModDir: "" };
    }
    if (norm.includes("/content/paks/")) {
      const rel = paksDir ? path.relative(paksDir, dirPath).replace(/\\/g, "/") : "";
      return {
        sourceCategory: "content_paks_mods",
        sourceLabel: rel ? `Content/Paks/${rel}` : "Content/Paks",
        includeVanilla: false,
        parentModDir: "",
      };
    }
    if (norm.includes("/ue4ss/mods/")) {
      const m = norm.match(/\/ue4ss\/mods\/([^/]+)/i);
      return {
        sourceCategory: "ue4ss_paks",
        sourceLabel: m ? `UE4SS / ${m[1]}` : "UE4SS Mods",
        includeVanilla: false,
        parentModDir: "",
      };
    }
    return { sourceCategory: "game_pak_trio", sourceLabel: path.basename(dirPath) || "Game Directory", includeVanilla: false, parentModDir: "" };
  }

  const modJsonCache = new Map();
  function readModMetaForDir(dirPath) {
    if (!dirPath) return null;
    const key = path.resolve(dirPath).toLowerCase();
    if (modJsonCache.has(key)) return modJsonCache.get(key);
    let cur = path.resolve(dirPath);
    let found = null;
    for (let depth = 0; depth < 3; depth++) {
      const mjPath = path.join(cur, "mod.json");
      if (fs.existsSync(mjPath)) {
        const mj = readJsonSafe(mjPath);
        if (mj && typeof mj === "object") {
          const rawAuthor = Array.isArray(mj.authors)
            ? mj.authors.filter(Boolean).join(", ")
            : mj.author || mj.creator || "";
          found = {
            modDir: cur,
            modName: String(mj.name || mj.displayName || "").trim(),
            author: String(rawAuthor || "").trim(),
            version: String(mj.version || "").trim(),
            description: String(mj.description || "").trim(),
          };
          break;
        }
      }
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
    modJsonCache.set(key, found);
    return found;
  }

  for (const root of scanRoots) {
    if (!root || !fs.existsSync(root)) continue;
    const resolvedRoot = path.resolve(root);
    if (seenDirs.has(resolvedRoot.toLowerCase())) continue;
    seenDirs.add(resolvedRoot.toLowerCase());

    const triplets = groupArchiveTriplets(resolvedRoot, {
      recursive: true,
      excludeDirs: ["Saved", "Intermediate", "Logs", ".git", "node_modules", "CXXHeaderDump"],
    });

    for (const arch of triplets) {
      if (arch.name.toLowerCase() === "global") continue;
      // Group trios by shared stem name (merging companions even if located in the same folder or across scanned roots)
      const stemKey = `${arch.dir.toLowerCase()}::${arch.name.toLowerCase()}`;
      if (byStem.has(stemKey)) continue;
      const cls = classifyLocation(arch.dir, arch.name);
      const exts = Array.from(
        new Set(arch.files.map((f) => path.extname(f).toLowerCase().replace(/^\./, "").toUpperCase()))
      ).sort();
      const isCompleteTrio = exts.includes("PAK") && exts.includes("UTOC") && exts.includes("UCAS");
      const meta = readModMetaForDir(cls.parentModDir || arch.dir);

      byStem.set(stemKey, {
        ...arch,
        id: `trio:${arch.name}:${byStem.size}`,
        trioExtensions: exts,
        trioBadge: isCompleteTrio ? "PAK + UTOC + UCAS" : exts.join(" + "),
        isCompleteTrio,
        sourceCategory: cls.sourceCategory,
        sourceLabel: cls.sourceLabel,
        includeVanilla: cls.includeVanilla,
        parentModDir: cls.parentModDir || meta?.modDir || "",
        author: meta?.author || "",
        version: meta?.version || "",
        description: meta?.description || "",
        modName: meta?.modName || "",
        inputPath: arch.primaryFile,
        enabled: true,
      });
    }
  }

  return Array.from(byStem.values()).sort((a, b) => {
    if (a.includeVanilla !== b.includeVanilla) return a.includeVanilla ? 1 : -1;
    return a.displayName.localeCompare(b.displayName);
  });
}

function inspectGameInstall(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) return null;
  const resolved = path.resolve(rootDir);

  // 1. Try finding gameRoot & Content/Paks downward OR upward (handles picking Binaries/WinGDK/ue4ss/Mods/RuneSchema!)
  let paksDir = "";
  let gameRoot = resolved;

  const downwardPaks = [
    path.join(resolved, "RSDragonwilds", "Content", "Paks"),
    path.join(resolved, "Content", "Paks"),
    path.join(resolved, "Paks"),
  ];
  for (const cand of downwardPaks) {
    if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
      paksDir = cand;
      gameRoot = cand.toLowerCase().endsWith(path.join("content", "paks"))
        ? path.resolve(cand, "..", "..")
        : path.resolve(cand, "..");
      break;
    }
  }

  // If user selected Paks directly (has .pak/.utoc or ~mods directly inside)
  if (!paksDir) {
    const entries = fs.readdirSync(resolved);
    const hasArchives = entries.some((e) => UE_ARCHIVE_RE.test(e));
    const hasModSubdir = entries.some((e) => ["~mods", "mods", "logicmods"].includes(e.toLowerCase()));
    if (hasArchives || (hasModSubdir && path.basename(resolved).toLowerCase() === "paks")) {
      paksDir = resolved;
      gameRoot = path.resolve(resolved, "..", "..");
    }
  }

  // Check if user selected a RuneSchema folder, RuneSchema/mods, or a single RuneSchema mod folder
  let directRuneSchemaDir = "";
  const baseLower = path.basename(resolved).toLowerCase();
  if (
    baseLower === "runeschema" ||
    fs.existsSync(path.join(resolved, "mod.json")) ||
    fs.existsSync(path.join(resolved, "runeschema.txt")) ||
    (findChildDirCaseInsensitive(resolved, "mods") &&
      (fs.existsSync(path.join(resolved, "RuneSchema.log")) ||
        fs.existsSync(path.join(findChildDirCaseInsensitive(resolved, "mods"), "runeschema.txt")) ||
        fs.readdirSync(findChildDirCaseInsensitive(resolved, "mods"), { withFileTypes: true }).some(
          (e) => e.isDirectory() && fs.existsSync(path.join(findChildDirCaseInsensitive(resolved, "mods"), e.name, "mod.json"))
        )))
  ) {
    directRuneSchemaDir = resolved;
  }

  // If still no paksDir, walk UP to see if we're inside a game install (e.g. Binaries/WinGDK/ue4ss/Mods/RuneSchema)
  if (!paksDir) {
    const up = findGameRootUpwards(resolved);
    if (up) {
      paksDir = up.paksDir;
      gameRoot = up.gameRoot;
    }
  }

  if (!paksDir && !directRuneSchemaDir) return null;

  const outerGameRoot =
    path.basename(gameRoot).toLowerCase() === "rsdragonwilds" &&
    fs.existsSync(path.join(path.dirname(gameRoot), "RSDragonwilds"))
      ? path.dirname(gameRoot)
      : gameRoot;

  // 2. Discover ALL UE4SS directories across Binaries/Win64, Binaries/WinGDK, etc.
  const ue4ssDirs = discoverUe4ssDirs([gameRoot, outerGameRoot, resolved]);
  const ue4ssDir = ue4ssDirs[0] || "";

  // Locate .usmap file
  let usmapFile = "";
  const usmapSearchDirs = [
    ...ue4ssDirs,
    ...ue4ssDirs.map((d) => path.join(d, "Mods")),
    paksDir,
  ].filter(Boolean);
  for (const dir of usmapSearchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.toLowerCase().endsWith(".usmap"))
        .map((f) => ({ full: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      if (files.length) {
        usmapFile = files[0].full;
        break;
      }
    } catch {}
  }

  // 3. Scan traditional Content/Paks/
  const modsDir = findChildDirCaseInsensitive(paksDir, "~mods");
  const logicModsDir = findChildDirCaseInsensitive(paksDir, "LogicMods");
  const altModsDir = findChildDirCaseInsensitive(paksDir, "Mods");

  const traditionalMods = [];
  const baseGamePaks = [];

  if (paksDir && fs.existsSync(paksDir)) {
    const rootArchives = groupArchiveTriplets(paksDir, { recursive: false });
    for (const arch of rootArchives) {
      const isVanilla = VANILLA_PAK_RE.test(arch.name) && !/_P$/i.test(arch.name);
      if (isVanilla) {
        baseGamePaks.push({
          ...arch,
          id: `base-pak:${arch.name}`,
          sourceCategory: "base_pak",
          sourceLabel: "Content/Paks (Base Game)",
          inputPath: arch.primaryFile,
          enabled: true,
        });
      } else {
        traditionalMods.push({
          ...arch,
          id: `paks-root:${arch.name}`,
          sourceCategory: "content_paks",
          sourceLabel: "Content/Paks",
          inputPath: arch.primaryFile,
          enabled: true,
        });
      }
    }

    // Helper: group native Content/Paks mods by parent mod folder so multi-pak mod folders appear as ONE selectable mod folder
    const collectNativeModsInContainer = (containerDir, containerLabel) => {
      if (!containerDir || !fs.existsSync(containerDir)) return;
      // 1) Loose archive triplets directly inside containerDir (e.g. Content/Paks/~mods/MyMod_P.utoc)
      const directTrios = groupArchiveTriplets(containerDir, { recursive: false });
      for (const arch of directTrios) {
        traditionalMods.push({
          ...arch,
          id: `paks-mod:${containerLabel}:${arch.name}`,
          folderName: path.basename(containerDir),
          sourceCategory: "content_paks_mods",
          sourceLabel: containerLabel,
          inputPath: arch.primaryFile,
          parentModDir: "",
          pakArchives: [arch],
          pakCount: 1,
          isFolderGroup: false,
          enabled: true,
        });
      }
      // 2) Child mod subfolders (e.g. Content/Paks/~mods/GhostlyCastle/...) -> ONE grouped folder entry
      let childEntries = [];
      try {
        childEntries = fs.readdirSync(containerDir, { withFileTypes: true });
      } catch {
        childEntries = [];
      }
      for (const child of childEntries) {
        if (!child.isDirectory() || child.name.startsWith(".") || child.name.startsWith("_")) continue;
        const folderDir = path.join(containerDir, child.name);
        const paks = groupArchiveTriplets(folderDir, { recursive: true });
        if (!paks.length) continue;
        const mj = readJsonSafe(path.join(folderDir, "mod.json"));
        const rawAuthor = Array.isArray(mj?.authors) ? mj.authors.filter(Boolean).join(", ") : mj?.author || mj?.creator || "";
        const displayName =
          (mj?.name && String(mj.name).trim()) ||
          child.name.replace(/_P$/i, "").replace(/[_-]+/g, " ").trim() ||
          child.name;
        const totalBytes = paks.reduce((s, p) => s + (p.totalBytes || 0), 0);
        const latestMs = paks.reduce((mx, p) => Math.max(mx, Date.parse(p.modifiedUtc) || 0), 0);
        const allFiles = paks.flatMap((p) => p.files || []);
        traditionalMods.push({
          id: `paks-folder:${containerLabel}:${child.name}`,
          name: child.name,
          folderName: child.name,
          displayName,
          author: String(rawAuthor || "").trim(),
          version: (mj?.version && String(mj.version).trim()) || "",
          description: (mj?.description && String(mj.description).trim()) || "",
          nexusModId: readIdTxtInDir(folderDir),
          sourceCategory: "content_paks_mods",
          sourceLabel: `${containerLabel}/${child.name}`,
          inputPath: folderDir,
          parentModDir: folderDir,
          modDir: folderDir,
          paksDir: folderDir,
          pakArchives: paks,
          pakCount: paks.length,
          files: allFiles,
          isFolderGroup: true,
          enabled: true,
          hasIoStore: paks.some((p) => p.hasIoStore),
          hasPak: paks.some((p) => p.hasPak),
          totalBytes,
          modifiedUtc: new Date(latestMs || Date.now()).toISOString(),
        });
      }
    };

    for (const [subDir, label] of [
      [modsDir, "Content/Paks/~mods"],
      [logicModsDir, "Content/Paks/LogicMods"],
      [altModsDir, "Content/Paks/Mods"],
    ]) {
      collectNativeModsInContainer(subDir, label);
    }

    try {
      for (const entry of fs.readdirSync(paksDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (["~mods", "logicmods", "mods", "runeschema"].includes(entry.name.toLowerCase())) continue;
        const otherDir = path.join(paksDir, entry.name);
        const paks = groupArchiveTriplets(otherDir, { recursive: true });
        if (!paks.length) continue;
        const mj = readJsonSafe(path.join(otherDir, "mod.json"));
        const rawAuthor = Array.isArray(mj?.authors) ? mj.authors.filter(Boolean).join(", ") : mj?.author || mj?.creator || "";
        const displayName =
          (mj?.name && String(mj.name).trim()) ||
          entry.name.replace(/_P$/i, "").replace(/[_-]+/g, " ").trim() ||
          entry.name;
        const totalBytes = paks.reduce((s, p) => s + (p.totalBytes || 0), 0);
        const latestMs = paks.reduce((mx, p) => Math.max(mx, Date.parse(p.modifiedUtc) || 0), 0);
        traditionalMods.push({
          id: `paks-sub:${entry.name}`,
          name: entry.name,
          folderName: entry.name,
          displayName,
          author: String(rawAuthor || "").trim(),
          version: (mj?.version && String(mj.version).trim()) || "",
          description: (mj?.description && String(mj.description).trim()) || "",
          nexusModId: readIdTxtInDir(otherDir),
          sourceCategory: "content_paks_mods",
          sourceLabel: `Content/Paks/${entry.name}`,
          inputPath: otherDir,
          parentModDir: otherDir,
          modDir: otherDir,
          paksDir: otherDir,
          pakArchives: paks,
          pakCount: paks.length,
          files: paks.flatMap((p) => p.files || []),
          isFolderGroup: true,
          enabled: true,
          hasIoStore: paks.some((p) => p.hasIoStore),
          hasPak: paks.some((p) => p.hasPak),
          totalBytes,
          modifiedUtc: new Date(latestMs || Date.now()).toISOString(),
        });
      }
    } catch {}
  }

  // 4. Scan RuneSchema mod structures & internal /paks across ALL UE4SS dirs (WinGDK + Win64!)
  const runeSchemaCandidates = new Set();
  if (directRuneSchemaDir) runeSchemaCandidates.add(directRuneSchemaDir);
  for (const uDir of ue4ssDirs) {
    const uMods = findChildDirCaseInsensitive(uDir, "Mods");
    if (uMods) {
      const rs = findChildDirCaseInsensitive(uMods, "RuneSchema");
      if (rs) runeSchemaCandidates.add(rs);
    }
  }
  const topRuneSchema = findChildDirCaseInsensitive(gameRoot, "RuneSchema");
  if (topRuneSchema) runeSchemaCandidates.add(topRuneSchema);
  if (paksDir) {
    const paksRuneSchema = findChildDirCaseInsensitive(paksDir, "RuneSchema");
    if (paksRuneSchema) runeSchemaCandidates.add(paksRuneSchema);
  }

  const runeSchemaDirs = Array.from(runeSchemaCandidates);
  const runeSchemaMods = [];
  const seenRsModDirs = new Set();
  for (const rsDir of runeSchemaDirs) {
    for (const mod of scanRuneSchemaRoot(rsDir)) {
      const k = (mod.inputPath || mod.id).toLowerCase();
      if (!seenRsModDirs.has(k)) {
        seenRsModDirs.add(k);
        runeSchemaMods.push(mod);
      }
    }
  }

  // 5. Scan UE4SS/Mods/<ModFolder> grouped strictly by parent UE4SS mod folder (excluding RuneSchema which has its own tab)
  const ue4ssInternalPakMods = [];
  const seenUe4ssDirs = new Set();
  for (const uDir of ue4ssDirs) {
    const uMods = findChildDirCaseInsensitive(uDir, "Mods");
    if (!uMods) continue;
    const ue4ssToggles = readModToggleFile(path.join(uMods, "mods.txt"));
    try {
      for (const entry of fs.readdirSync(uMods, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
        if (entry.name.toLowerCase() === "runeschema") continue;
        const modDir = path.join(uMods, entry.name);
        if (seenUe4ssDirs.has(modDir.toLowerCase())) continue;
        const paksSub = findChildDirCaseInsensitive(modDir, "paks");
        const paks = groupArchiveTriplets(modDir, {
          recursive: true,
          excludeDirs: ["cache", "logs", ".git", "node_modules"],
        });
        if (!paks.length) continue;
        seenUe4ssDirs.add(modDir.toLowerCase());
        const enabled = ue4ssToggles.has(entry.name.toLowerCase()) ? ue4ssToggles.get(entry.name.toLowerCase()) : true;
        const smJson = readJsonSafe(path.join(modDir, "sm.json"));
        const modJson = readJsonSafe(path.join(modDir, "mod.json"));
        const meta = modJson || smJson || {};
        const rawAuthor = Array.isArray(meta.authors) ? meta.authors.filter(Boolean).join(", ") : meta.author || meta.creator || "";
        const displayName =
          (meta.name && String(meta.name).trim()) ||
          entry.name.replace(/[_-]+/g, " ").trim() ||
          entry.name;
        const latestMs = paks.reduce((mx, p) => Math.max(mx, Date.parse(p.modifiedUtc) || 0), 0);
        const isBridgeUtility = entry.name.toLowerCase() === "rsdwbuilderbridge";
        ue4ssInternalPakMods.push({
          id: `ue4ss-mod:${entry.name}`,
          name: entry.name,
          folderName: entry.name,
          displayName,
          author: String(rawAuthor || "").trim(),
          version: (meta.version && String(meta.version).trim()) || "",
          description: (meta.blurb && String(meta.blurb).trim()) || (meta.description && String(meta.description).trim()) || "",
          nexusModId: readIdTxtInDir(modDir),
          isBridgeUtility,
          sourceCategory: "ue4ss_mods",
          sourceLabel: `UE4SS / ${entry.name}`,
          inputPath: modDir,
          parentModDir: modDir,
          modDir,
          paksDir: paksSub || paks[0].dir,
          pakArchives: paks,
          pakCount: paks.length,
          files: paks.flatMap((p) => p.files || []),
          isFolderGroup: true,
          jsonCount: countJsonFiles(modDir),
          enabled,
          hasIoStore: paks.some((p) => p.hasIoStore),
          hasPak: paks.some((p) => p.hasPak),
          totalBytes: paks.reduce((s, p) => s + (p.totalBytes || 0), 0),
          modifiedUtc: new Date(latestMs || Date.now()).toISOString(),
        });
      }
    } catch {}
  }

  const allMods = [...runeSchemaMods, ...traditionalMods, ...ue4ssInternalPakMods];
  const pakTrios = scanAllPakTriosInGame(
    [gameRoot, paksDir, ...runeSchemaDirs, ...ue4ssDirs].filter(Boolean),
    { paksDir, runeSchemaDirs }
  );

  return {
    gameRoot,
    outerGameRoot,
    paksDir,
    modsDir,
    ue4ssDir,
    ue4ssDirs,
    runeSchemaDir: runeSchemaDirs[0] || "",
    runeSchemaDirs,
    usmapFile,
    vanillaPakCount: baseGamePaks.length,
    baseGamePaks,
    runeSchemaMods,
    traditionalMods,
    ue4ssInternalPakMods,
    pakTrios,
    discoveredMods: allMods,
  };
}

function classifyInstallPlatformLabel(info) {
  const norm = String(info?.gameRoot || "").replace(/\\/g, "/").toLowerCase();
  const hasWinGdk = (info?.ue4ssDirs || []).some((d) => d.replace(/\\/g, "/").toLowerCase().includes("/wingdk/")) || norm.includes("xboxgames");
  if (hasWinGdk) return "Xbox Game Pass (WinGDK)";
  if (norm.includes("steamapps")) {
    return process.platform === "linux" ? "Steam Proton (Linux)" : process.platform === "darwin" ? "Steam (macOS)" : "Steam (Win64)";
  }
  return "Custom Game Directory";
}

function detectGameInstalls(customPaths = "") {
  const found = [];
  const seen = new Set();
  const customEntries = [];
  const customRootSet = new Set();
  const pushCustom = (item) => {
    if (!item) return;
    const p = typeof item === "string" ? item : item.path;
    if (!p || !String(p).trim()) return;
    customEntries.push({
      path: String(p).trim(),
      label: typeof item === "object" && item.label ? String(item.label).trim() : "",
    });
  };
  if (Array.isArray(customPaths)) {
    for (const item of customPaths) pushCustom(item);
  } else if (customPaths) {
    pushCustom(customPaths);
  }

  const labelByResolved = new Map();
  for (const ce of customEntries) {
    const info = inspectGameInstall(ce.path);
    if (!info) continue;
    const key = (info.paksDir || info.runeSchemaDir || info.gameRoot).toLowerCase();
    customRootSet.add(key);
    if (ce.label) labelByResolved.set(key, ce.label);
    if (!seen.has(key)) {
      seen.add(key);
      found.push({
        ...info,
        platformLabel: ce.label || classifyInstallPlatformLabel(info),
        isCustomSaved: true,
        savedPath: ce.path,
      });
    }
  }

  for (const cand of candidateGameRoots()) {
    const info = inspectGameInstall(cand);
    if (!info) continue;
    const key = (info.paksDir || info.runeSchemaDir || info.gameRoot).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push({
        ...info,
        platformLabel: labelByResolved.get(key) || classifyInstallPlatformLabel(info),
        isCustomSaved: customRootSet.has(key),
      });
    }
  }
  return found;
}

function normalizeMatchToken(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/_p$/i, "")
    .replace(/(?:^|[_\-\s])v?\d+(?:\.\d+)+(?:[-_a-z0-9]*)?/gi, "")
    .replace(/[^a-z0-9]+/g, "");
}

function isStaleStagingPath(p) {
  if (!p) return true;
  const norm = String(p).replace(/\\/g, "/").toLowerCase();
  return norm.includes("/staging/pak-group-") || norm.includes("/staging/mod-import-") || norm.includes("/staging/unzip-");
}

function isDedicatedGameModDir(dirPath, installs = []) {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
  } catch {
    return false;
  }
  const resolved = path.resolve(dirPath).toLowerCase();
  const base = path.basename(resolved);
  // Never treat shared top-level Pak or nested category containers as a single mod's dedicated folder
  if ([
    "paks",
    "~mods",
    "mods",
    "logicmods",
    "content",
    "game",
    "rsdragonwilds",
    "runeschema",
    "buildingkit",
    "buildingkits",
    "building_kit",
    "building_kits",
    "kits",
    "builder-mods",
  ].includes(base)) {
    return false;
  }
  for (const inst of installs || []) {
    for (const shared of [inst.gameRoot, inst.outerGameRoot, inst.paksDir, inst.modsDir, inst.runeSchemaDir]) {
      if (shared && path.resolve(shared).toLowerCase() === resolved) return false;
    }
  }
  return true;
}

function scanSingleGenericKitFolder(rootDir, folderLabel = "Builder Mods Folder", isExtraFolder = false) {
  const result = {
    dir: rootDir ? path.resolve(rootDir) : "",
    label: folderLabel,
    isExtraFolder,
    exists: false,
    runeSchemaMods: [],
    pakTrios: [],
    dropInZips: [],
    items: [],
  };
  if (!result.dir || !fs.existsSync(result.dir)) return result;
  result.exists = true;

  const rsModDirs = new Set();
  const seenTrios = new Set();
  const DROPIN_RE = /(?:^|[._-])(rsdwbuilder|rsdwkit)\.zip$/i;
  const folderPrefix = isExtraFolder ? `extra:${result.dir.toLowerCase()}` : "builder";

  // 1. Detect RuneSchema mod folders (grouped by parent mod folder)
  function scanForRuneSchema(dir, depth) {
    if (depth > 5) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      const hasModJson = fs.existsSync(path.join(sub, "mod.json"));
      const hasBuildings = Boolean(findChildDirCaseInsensitive(sub, "buildings"));
      const hasPaks = Boolean(findChildDirCaseInsensitive(sub, "paks"));
      if (hasModJson || (hasBuildings && hasPaks)) {
        const meta = readJsonSafe(path.join(sub, "mod.json")) || {};
        const paksSub = findChildDirCaseInsensitive(sub, "paks") || sub;
        const archives = groupArchiveTriplets(paksSub, { recursive: true });
        const bCount = countRuneSchemaBuildings(sub);
        const jCount = countJsonFiles(sub);
        const nexusId = readIdTxtInDir(sub);
        const rec = {
          id: `${folderPrefix}-rs:${path.relative(result.dir, sub).replace(/\\/g, "/")}`,
          folderName: entry.name,
          name: meta.name || meta.title || entry.name,
          displayName: meta.name || meta.title || entry.name.replace(/[_-]+/g, " ").trim(),
          version: meta.version || "",
          author: Array.isArray(meta.authors) ? meta.authors.filter(Boolean).join(", ") : meta.author || "",
          description: meta.description || "",
          modDir: sub,
          parentModDir: sub,
          inputPath: sub,
          pakArchives: archives,
          pakCount: archives.length,
          totalBytes: archives.reduce((s, a) => s + (a.totalBytes || 0), 0),
          isFolderGroup: true,
          buildingCount: bCount,
          buildingPieceCount: bCount,
          hasBuildings: bCount > 0,
          jsonCount: jCount,
          nexusModId: nexusId,
          enabled: true,
          sourceCategory: "builder_mods",
          sourceLabel: `${folderLabel} (RuneSchema)`,
          sourceFolder: result.dir,
          sourceFolderLabel: folderLabel,
          isBuilderOnly: true,
        };
        result.runeSchemaMods.push(rec);
        result.items.push(rec);
        rsModDirs.add(path.resolve(sub).toLowerCase());
        for (const a of archives) {
          seenTrios.add(`${path.resolve(a.dir).toLowerCase()}::${a.name.toLowerCase()}`);
        }
      } else if (depth < 5 && !["paks", "scripts", "bin", ".git", "node_modules"].includes(entry.name.toLowerCase())) {
        scanForRuneSchema(sub, depth + 1);
      }
    }
  }
  scanForRuneSchema(result.dir, 0);

  // 2. Group non-RuneSchema subfolder archives by their top-level parent subfolder inside result.dir, and keep loose root trios individually
  const allArchives = groupArchiveTriplets(result.dir, { recursive: true });
  const subfolderGroups = new Map();
  for (const arch of allArchives) {
    const dirLower = path.resolve(arch.dir).toLowerCase();
    const key = `${dirLower}::${arch.name.toLowerCase()}`;
    if (seenTrios.has(key)) continue;
    let insideRs = false;
    for (const rsDir of rsModDirs) {
      if (dirLower === rsDir || dirLower.startsWith(rsDir + path.sep)) {
        insideRs = true;
        break;
      }
    }
    if (insideRs) continue;
    const rel = path.relative(result.dir, arch.dir);
    if (!rel || rel === ".") {
      const isCompleteTrio =
        arch.files.some((f) => f.toLowerCase().endsWith(".pak")) &&
        arch.files.some((f) => f.toLowerCase().endsWith(".utoc")) &&
        arch.files.some((f) => f.toLowerCase().endsWith(".ucas"));
      const rec = {
        ...arch,
        id: `${folderPrefix}-pak:${arch.name}`,
        inputPath: arch.primaryFile,
        parentModDir: "",
        pakArchives: [arch],
        pakCount: 1,
        isFolderGroup: false,
        isCompleteTrio,
        enabled: true,
        sourceCategory: "builder_mods",
        sourceLabel: folderLabel,
        sourceFolder: result.dir,
        sourceFolderLabel: folderLabel,
        isBuilderOnly: true,
      };
      result.pakTrios.push(rec);
      result.items.push(rec);
    } else {
      const topSegment = rel.split(/[\\/]/)[0];
      const topDir = path.join(result.dir, topSegment);
      const gk = topDir.toLowerCase();
      if (!subfolderGroups.has(gk)) {
        subfolderGroups.set(gk, { topSegment, topDir, archives: [] });
      }
      subfolderGroups.get(gk).archives.push(arch);
    }
  }

  for (const grp of subfolderGroups.values()) {
    const totalBytes = grp.archives.reduce((s, a) => s + (a.totalBytes || 0), 0);
    const latestMs = grp.archives.reduce((mx, a) => Math.max(mx, Date.parse(a.modifiedUtc) || 0), 0);
    const rec = {
      id: `${folderPrefix}-folder:${grp.topSegment}`,
      name: grp.topSegment,
      folderName: grp.topSegment,
      displayName: grp.topSegment.replace(/_P$/i, "").replace(/[_-]+/g, " ").trim() || grp.topSegment,
      inputPath: grp.topDir,
      parentModDir: grp.topDir,
      modDir: grp.topDir,
      pakArchives: grp.archives,
      pakCount: grp.archives.length,
      files: grp.archives.flatMap((a) => a.files || []),
      isFolderGroup: true,
      hasIoStore: grp.archives.some((a) => a.hasIoStore),
      hasPak: grp.archives.some((a) => a.hasPak),
      totalBytes,
      modifiedUtc: new Date(latestMs || Date.now()).toISOString(),
      enabled: true,
      sourceCategory: "builder_mods",
      sourceLabel: `${folderLabel} / ${grp.topSegment}`,
      sourceFolder: result.dir,
      sourceFolderLabel: folderLabel,
      isBuilderOnly: true,
    };
    result.pakTrios.push(rec);
    result.items.push(rec);
  }

  // 3. Detect drop-in .rsdwbuilder.zip / .rsdwkit.zip kits
  function scanZips(dir, depth) {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (![".git", "node_modules"].includes(entry.name.toLowerCase())) scanZips(full, depth + 1);
      } else if (entry.isFile() && DROPIN_RE.test(entry.name)) {
        const st = fs.statSync(full);
        const rec = {
          id: `${folderPrefix}-zip:${entry.name}`,
          name: entry.name.replace(DROPIN_RE, ""),
          displayName: entry.name.replace(DROPIN_RE, "").replace(/[_-]+/g, " ").trim() || entry.name,
          zipPath: full,
          inputPath: full,
          totalBytes: st.size,
          modifiedUtc: new Date(st.mtimeMs).toISOString(),
          enabled: true,
          isDropInZip: true,
          sourceCategory: "builder_mods",
          sourceLabel: `${folderLabel} (Drop-In ZIP)`,
          sourceFolder: result.dir,
          sourceFolderLabel: folderLabel,
          isBuilderOnly: true,
        };
        result.dropInZips.push(rec);
        result.items.push(rec);
      }
    }
  }
  scanZips(result.dir, 0);

  return result;
}

/**
 * Scan the standalone Builder Mods directory PLUS any user-configured Generic Building Kit / Project folders.
 */
function scanBuilderModsDirectory(builderModsDir, extraKitFolders = []) {
  const primary = scanSingleGenericKitFolder(builderModsDir, "Builder Mods Folder", false);
  const result = {
    builderModsDir: primary.dir,
    exists: primary.exists,
    folders: [
      ...(primary.dir ? [{ path: primary.dir, label: "Builder Mods Folder", exists: primary.exists, count: primary.items.length, isDefault: true }] : []),
    ],
    runeSchemaMods: [...primary.runeSchemaMods],
    pakTrios: [...primary.pakTrios],
    dropInZips: [...primary.dropInZips],
    items: [...primary.items],
  };

  const seenDirs = new Set(primary.dir ? [primary.dir.toLowerCase()] : []);
  for (const entry of Array.isArray(extraKitFolders) ? extraKitFolders : []) {
    const rawPath = typeof entry === "string" ? entry : entry?.path;
    if (!rawPath) continue;
    const resolved = path.resolve(rawPath);
    if (seenDirs.has(resolved.toLowerCase())) continue;
    seenDirs.add(resolved.toLowerCase());
    const label =
      (typeof entry === "object" && entry.label && String(entry.label).trim()) ||
      path.basename(resolved) ||
      "Kit Folder";
    const sub = scanSingleGenericKitFolder(resolved, `Kit Folder: ${label}`, true);
    result.folders.push({ path: resolved, label, exists: sub.exists, count: sub.items.length, isDefault: false });
    result.runeSchemaMods.push(...sub.runeSchemaMods);
    result.pakTrios.push(...sub.pakTrios);
    result.dropInZips.push(...sub.dropInZips);
    result.items.push(...sub.items);
  }

  result.items.sort((a, b) => (a.displayName || a.name || "").localeCompare(b.displayName || b.name || ""));
  return result;
}

/**
 * Resolve the live PakTrio or RuneSchema mod folder inside the installed game directory
 * OR the standalone Builder Mods directory for an existing Mod Kit.
 */
function resolveKitSourceInGame(kit, installs = [], { extraHints = [], builderModsDir = "" } = {}) {
  if (!kit || typeof kit !== "object") return null;
  const installList = Array.isArray(installs) ? installs.filter(Boolean) : [];
  const allTrios = [];
  const allRsMods = [];
  for (const inst of installList) {
    for (const t of inst.pakTrios || []) {
      if (!t.includeVanilla) allTrios.push({ ...t, _install: inst });
    }
    for (const m of inst.runeSchemaMods || []) {
      allRsMods.push({ ...m, _install: inst });
    }
  }
  if (builderModsDir && fs.existsSync(builderModsDir)) {
    const bm = scanBuilderModsDirectory(builderModsDir);
    for (const t of bm.pakTrios) allTrios.push({ ...t, _builderOnly: true });
    for (const m of bm.runeSchemaMods) allRsMods.push({ ...m, _builderOnly: true });
  }

  const kitTokens = new Set();
  const addToken = (val) => {
    const raw = String(val || "").trim();
    if (!raw) return;
    const norm = normalizeMatchToken(raw);
    if (norm.length >= 3) kitTokens.add(norm);
    const simple = raw.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (simple.length >= 3) kitTokens.add(simple);
  };
  addToken(kit.kit_id);
  addToken(kit.kit_name);
  addToken(kit.pak_stem);
  if (kit.source_path && !isStaleStagingPath(kit.source_path)) {
    addToken(path.basename(kit.source_path, path.extname(kit.source_path)));
  }
  if (kit.parent_mod_dir) {
    addToken(path.basename(kit.parent_mod_dir));
  }
  for (const h of extraHints || []) addToken(h);

  const kitNexusId = Number(kit.nexus?.modId || kit.nexus_mod_id || 0) || null;

  function isInsideAnyInstall(filePath) {
    if (!filePath || !installList.length) return false;
    const norm = path.resolve(filePath).toLowerCase();
    return installList.some((inst) => {
      for (const root of [inst.gameRoot, inst.outerGameRoot, inst.paksDir, inst.runeSchemaDir]) {
        if (!root) continue;
        const r = path.resolve(root).toLowerCase();
        if (norm === r || norm.startsWith(r + path.sep)) return true;
      }
      return false;
    });
  }

  let externalFallback = null;

  // 1. Direct valid non-staging source_path on disk (prefer game-installed path; save external path as fallback)
  if (kit.source_path && !isStaleStagingPath(kit.source_path) && fs.existsSync(kit.source_path)) {
    const stat = fs.statSync(kit.source_path);
    const resolvedSrc = path.resolve(kit.source_path);
    const inGame = isInsideAnyInstall(resolvedSrc);
    if (stat.isFile() && UE_ARCHIVE_RE.test(resolvedSrc)) {
      const hitTrio = allTrios.find(
        (t) =>
          (t.primaryFile && path.resolve(t.primaryFile).toLowerCase() === resolvedSrc.toLowerCase()) ||
          (t.files || []).some((f) => path.resolve(f).toLowerCase() === resolvedSrc.toLowerCase())
      );
      if (hitTrio) {
        return {
          found: true,
          strategy: "exact_source_path",
          inputPath: hitTrio.primaryFile,
          parentModDir: hitTrio.parentModDir || kit.parent_mod_dir || "",
          modDir: hitTrio.parentModDir || (isDedicatedGameModDir(hitTrio.dir, installList) ? hitTrio.dir : ""),
          trio: hitTrio,
          sourceLabel: hitTrio.sourceLabel,
          version: "",
        };
      }
      const parentDir = path.dirname(resolvedSrc);
      const rsParent = allRsMods.find((m) => resolvedSrc.toLowerCase().startsWith(path.resolve(m.modDir).toLowerCase() + path.sep));
      const candidate = {
        found: true,
        strategy: "exact_source_path",
        inputPath: resolvedSrc,
        parentModDir: rsParent?.modDir || kit.parent_mod_dir || "",
        modDir: rsParent?.modDir || (isDedicatedGameModDir(parentDir, installList) ? parentDir : ""),
        trio: null,
        sourceLabel: rsParent ? rsParent.sourceLabel : path.basename(parentDir),
        version: rsParent?.version || "",
      };
      if (inGame) return candidate;
      externalFallback = candidate;
    } else if (stat.isDirectory()) {
      const rsMatch = allRsMods.find((m) => path.resolve(m.modDir).toLowerCase() === resolvedSrc.toLowerCase());
      const candidate = {
        found: true,
        strategy: "exact_source_dir",
        inputPath: resolvedSrc,
        parentModDir: rsMatch?.modDir || kit.parent_mod_dir || resolvedSrc,
        modDir: isDedicatedGameModDir(resolvedSrc, installList) ? resolvedSrc : "",
        trio: rsMatch?.pakArchives?.[0] || null,
        sourceLabel: rsMatch?.sourceLabel || path.basename(resolvedSrc),
        version: rsMatch?.version || "",
      };
      if (inGame || rsMatch) return candidate;
      externalFallback = candidate;
    }
  }

  // 2. Direct valid parent_mod_dir (e.g. RuneSchema mod folder)
  if (kit.parent_mod_dir && fs.existsSync(kit.parent_mod_dir)) {
    const resolvedParent = path.resolve(kit.parent_mod_dir);
    const rsMatch = allRsMods.find((m) => path.resolve(m.modDir).toLowerCase() === resolvedParent.toLowerCase());
    if (rsMatch) {
      return {
        found: true,
        strategy: "parent_mod_dir",
        inputPath: rsMatch.inputPath,
        parentModDir: rsMatch.modDir,
        modDir: rsMatch.modDir,
        trio: rsMatch.pakArchives?.[0] || null,
        sourceLabel: rsMatch.sourceLabel,
        version: rsMatch.version || "",
      };
    }
  }

  // 3. Match by Nexus ID.txt in any installed RuneSchema or dedicated mod folder
  if (kitNexusId) {
    const rsByNexus = allRsMods.find((m) => Number(m.nexusModId || 0) === kitNexusId);
    if (rsByNexus) {
      return {
        found: true,
        strategy: "nexus_id_txt",
        inputPath: rsByNexus.inputPath,
        parentModDir: rsByNexus.modDir,
        modDir: rsByNexus.modDir,
        trio: rsByNexus.pakArchives?.[0] || null,
        sourceLabel: rsByNexus.sourceLabel,
        version: rsByNexus.version || "",
      };
    }
    for (const t of allTrios) {
      const candDir = t.parentModDir || (isDedicatedGameModDir(t.dir, installList) ? t.dir : "");
      if (candDir && readIdTxtInDir(candDir) === kitNexusId) {
        return {
          found: true,
          strategy: "nexus_id_txt_trio",
          inputPath: t.primaryFile,
          parentModDir: t.parentModDir || "",
          modDir: candDir,
          trio: t,
          sourceLabel: t.sourceLabel,
          version: "",
        };
      }
    }
  }

  // 4. Score RuneSchema mods & all PakTrios in the installed game directory by token overlap
  let best = null;
  let bestScore = 0;

  for (const m of allRsMods) {
    const candTokens = [
      normalizeMatchToken(m.name),
      normalizeMatchToken(m.folderName),
      normalizeMatchToken(m.displayName),
      ...(m.pakArchives || []).map((p) => normalizeMatchToken(p.name)),
    ].filter((x) => x.length >= 3);
    let score = 0;
    for (const ct of candTokens) {
      for (const kt of kitTokens) {
        if (ct === kt) score = Math.max(score, 100 + ct.length);
        else if (ct.includes(kt) || kt.includes(ct)) {
          const minLen = Math.min(ct.length, kt.length);
          if (minLen >= 5) score = Math.max(score, 60 + minLen);
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = {
        found: true,
        strategy: "runeschema_match",
        inputPath: m.inputPath,
        parentModDir: m.modDir,
        modDir: m.modDir,
        trio: m.pakArchives?.[0] || null,
        sourceLabel: m.sourceLabel,
        version: m.version || "",
      };
    }
  }

  for (const t of allTrios) {
    const candTokens = [
      normalizeMatchToken(t.name),
      normalizeMatchToken(t.displayName),
      t.parentModDir ? normalizeMatchToken(path.basename(t.parentModDir)) : "",
    ].filter((x) => x.length >= 3);
    let score = 0;
    for (const ct of candTokens) {
      for (const kt of kitTokens) {
        if (ct === kt) score = Math.max(score, 98 + ct.length);
        else if (ct.includes(kt) || kt.includes(ct)) {
          const minLen = Math.min(ct.length, kt.length);
          if (minLen >= 5) score = Math.max(score, 58 + minLen);
        }
      }
    }
    if (t.isCompleteTrio && score > 0) score += 4;
    if (score > bestScore) {
      bestScore = score;
      best = {
        found: true,
        strategy: "pak_trio_match",
        inputPath: t.primaryFile,
        parentModDir: t.parentModDir || "",
        modDir: t.parentModDir || (isDedicatedGameModDir(t.dir, installList) ? t.dir : ""),
        trio: t,
        sourceLabel: t.sourceLabel,
        version: "",
      };
    }
  }

  return best || externalFallback;
}

const GENERIC_PIECE_TOKENS = new Set([
  "buildingpiecedata",
  "blueprintgeneratedclass",
  "buildpiece",
  "basebuilding",
  "gameplay",
  "buildingpieces",
  "buildingkit",
  "building",
  "pieces",
  "piece",
  "game",
  "mods",
  "mod",
  "art",
  "env",
  "data",
  "props",
  "prop",
  "decorations",
  "decoration",
  "furniture",
  "general",
  "interior",
  "exterior",
  "comfort",
  "wall",
  "walls",
  "floor",
  "floors",
  "roof",
  "roofs",
  "foundation",
  "foundations",
  "stairs",
  "stair",
  "column",
  "pillar",
  "beam",
  "door",
  "window",
  "standard",
  "large",
  "small",
  "half",
  "quarter",
  "straight",
  "diagonal",
  "wood",
  "stone",
  "iron",
  "item",
  "actor",
  "default",
  "new",
]);

function extractAssetPathFromUeRef(rawRef) {
  const s = String(rawRef || "").trim();
  if (!s) return "";
  const m = s.match(/(\/[^\s'"]+)/);
  return m ? m[1].replace(/\\/g, "/") : "";
}

function extractStemFromUeRef(rawRef) {
  const s = String(rawRef || "").trim();
  if (!s) return "";
  const slashPart = s.split("/").pop() || s;
  const dotPart = slashPart.split(".").pop() || slashPart;
  return dotPart.replace(/_C$/i, "").trim();
}

/**
 * Extract Unreal mount roots, mod folder hints, and piece stems from unmatched build JSON rows.
 */
function extractMissingModHints(missingRows = []) {
  const assetPaths = new Set();
  const contentRoots = new Set();
  const mountNames = new Set();
  const stems = new Set();
  const prefixTokens = new Set();

  for (const row of missingRows || []) {
    const refs = [
      row?.piece_data_name,
      row?.class_name,
      row?.catalog_asset_stem,
      row?.item_asset_path,
      row?.item_asset_name,
      row?.actor_class,
      row?.class_path,
    ].filter(Boolean);

    for (const ref of refs) {
      const assetPath = extractAssetPathFromUeRef(ref);
      if (assetPath) {
        assetPaths.add(assetPath);
        const lower = assetPath.toLowerCase();
        // Match /Game/Mods/BuildingKit/<ModName>/... or /Game/Mods/<ModName>/...
        const nestedMatch = assetPath.match(/^\/Game\/Mods\/([^/]+)\/([^/]+)(?:\/|$)/i);
        if (nestedMatch) {
          const seg1 = nestedMatch[1];
          const seg2 = nestedMatch[2];
          if (/^(buildingkit|buildingkits|kits|packs|furniture|decor|decorations|structures|props|weapons|armor|world|worlds)$/i.test(seg1)) {
            contentRoots.add(`/Game/Mods/${seg1}/${seg2}`);
            mountNames.add(seg2);
          } else {
            contentRoots.add(`/Game/Mods/${seg1}`);
            mountNames.add(seg1);
          }
        } else {
          const directMod = assetPath.match(/^\/Game\/Mods\/([^/]+)(?:\/|$)/i);
          if (directMod) {
            contentRoots.add(`/Game/Mods/${directMod[1]}`);
            mountNames.add(directMod[1]);
          } else if (!lower.startsWith("/game/") && !lower.startsWith("/script/") && !lower.startsWith("/engine/")) {
            const pluginMatch = assetPath.match(/^\/([^/]+)(?:\/|$)/);
            if (pluginMatch) {
              contentRoots.add(`/${pluginMatch[1]}`);
              mountNames.add(pluginMatch[1]);
            }
          }
        }
      }

      const stem = extractStemFromUeRef(ref);
      if (stem && stem.length >= 3) {
        stems.add(stem);
        const cleanStem = stem.replace(/^(BUILDPIECE_|DA_|BP_|SM_|T[1-5]_)+/i, "");
        for (const tok of cleanStem.split(/[_\-\s]+/)) {
          const norm = normalizeMatchToken(tok);
          if (norm.length >= 4 && !GENERIC_PIECE_TOKENS.has(norm) && !/^t\d+$/.test(norm)) {
            prefixTokens.add(norm);
          }
        }
      }
    }
  }

  return {
    assetPaths: Array.from(assetPaths),
    contentRoots: Array.from(contentRoots),
    mountNames: Array.from(mountNames),
    stems: Array.from(stems),
    prefixTokens: Array.from(prefixTokens),
  };
}

function runeSchemaDirMentionsAnyHint(modDir, stems, contentRoots) {
  if (!modDir || !fs.existsSync(modDir)) return false;
  if (!stems.length && !contentRoots.length) return false;
  const stemLowers = stems.map((s) => s.toLowerCase()).filter((s) => s.length >= 5);
  const rootLowers = contentRoots.map((r) => r.toLowerCase()).filter((r) => r.length >= 6);
  if (!stemLowers.length && !rootLowers.length) return false;

  let filesChecked = 0;
  function walk(dir, depth) {
    if (depth > 3 || filesChecked > 60) return false;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (filesChecked > 60) return false;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (/^(paks|meshes|textures|icons|node_modules|\.git)$/i.test(entry.name)) continue;
        if (walk(full, depth + 1)) return true;
      } else if (entry.isFile() && /\.(json|jsonc|txt)$/i.test(entry.name)) {
        try {
          const st = fs.statSync(full);
          if (st.size > 512 * 1024) continue;
          filesChecked += 1;
          const raw = fs.readFileSync(full, "utf8").toLowerCase();
          for (const r of rootLowers) {
            if (raw.includes(r)) return true;
          }
          for (const s of stemLowers) {
            if (raw.includes(s)) return true;
          }
        } catch {}
      }
    }
    return false;
  }
  return walk(modDir, 0);
}

/**
 * Given unmatched piece/item/actor rows from an imported or live-captured build,
 * identify which disabled installed kits or uncached loaded game/Builder mods provide them.
 */
function resolveMissingModsInGame({ missingRows = [], installs = [], builderModsScan = null, installedKits = [] } = {}) {
  const hints = extractMissingModHints(missingRows);
  const actions = [];
  const seenKeys = new Set();

  if (!hints.assetPaths.length && !hints.stems.length) {
    return { hints, actions };
  }

  const mountTokens = new Set(hints.mountNames.map(normalizeMatchToken).filter((t) => t.length >= 3));
  const rootLowers = hints.contentRoots.map((r) => r.replace(/\/+$/, "").toLowerCase());
  const assetPathLowers = hints.assetPaths.map((p) => p.toLowerCase());

  // 1. Check already-installed kits: re-enable matching disabled kits, or queue sync for matching stale kits
  const matchedInstalledKitIds = new Set();
  for (const kit of installedKits || []) {
    const kitTokens = [
      normalizeMatchToken(kit.kit_id),
      normalizeMatchToken(kit.kit_name),
      kit.source_path ? normalizeMatchToken(path.basename(kit.source_path).replace(UE_ARCHIVE_RE, "")) : "",
      kit.parent_mod_dir ? normalizeMatchToken(path.basename(kit.parent_mod_dir)) : "",
    ].filter((t) => t.length >= 3);

    const kitContentRoot = String(kit.content_root || kit.mount_root || "").replace(/\/+$/, "").toLowerCase();
    let matched = false;
    if (kitContentRoot && assetPathLowers.some((p) => p.startsWith(`${kitContentRoot}/`))) {
      matched = true;
    }
    if (!matched) {
      for (const kt of kitTokens) {
        if (mountTokens.has(kt)) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) continue;

    matchedInstalledKitIds.add(String(kit.kit_id || "").toLowerCase());
    if (kit.enabled === false) {
      const k = `reenable:${kit.kit_id}`;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        actions.push({
          type: "reenable",
          score: 200,
          kitId: kit.kit_id,
          kitName: kit.kit_name || kit.kit_id,
          reason: "Disabled installed kit matches missing modded pieces",
        });
      }
    }
  }

  // Gather all loaded mod candidates across game installs + Builder Mods dir
  const allRsMods = [];
  const allTrios = [];
  for (const inst of installs || []) {
    if (!inst) continue;
    for (const m of inst.runeSchemaMods || []) {
      allRsMods.push({ ...m, vanillaPaksDir: inst.paksDir || "", usmapFile: inst.usmapFile || "" });
    }
    for (const t of inst.allPakTrios || []) {
      if (t.includeVanilla) continue;
      allTrios.push({ ...t, vanillaPaksDir: inst.paksDir || "", usmapFile: inst.usmapFile || "" });
    }
  }
  if (builderModsScan) {
    for (const m of builderModsScan.runeSchemaMods || []) {
      allRsMods.push({ ...m, vanillaPaksDir: "", usmapFile: "" });
    }
    for (const t of builderModsScan.pakTrios || []) {
      if (t.includeVanilla) continue;
      allTrios.push({ ...t, vanillaPaksDir: "", usmapFile: "" });
    }
  }

  // Pre-compute the most specific (longest) RuneSchema contentRoot matching each missing asset path,
  // so a shared parent root like "/Game/Mods/BuildingKit" (e.g. JonesysBuildingCore) is NOT falsely pulled
  // when a child mod like "/Game/Mods/BuildingKit/TudorBuildingKit" is the exact owner of the piece!
  const bestRootOwnerByAssetPath = new Map();
  for (const ap of assetPathLowers) {
    let bestLen = 0;
    let bestRoot = "";
    for (const m of allRsMods) {
      const cr = String(m.contentRoot || "").replace(/\/+$/, "").toLowerCase();
      if (cr && ap.startsWith(`${cr}/`) && cr.length > bestLen) {
        bestLen = cr.length;
        bestRoot = cr;
      }
    }
    if (bestRoot) bestRootOwnerByAssetPath.set(ap, bestRoot);
  }
  const ownedSpecificRoots = new Set(bestRootOwnerByAssetPath.values());

  // 2. Score RuneSchema mods (contentRoot exact match > mount token match > JSON stem scan > prefix token match)
  const scoredCandidates = [];
  for (const m of allRsMods) {
    let score = 0;
    let reason = "";
    const modContentRoot = String(m.contentRoot || "").replace(/\/+$/, "").toLowerCase();
    if (modContentRoot && (ownedSpecificRoots.has(modContentRoot) || rootLowers.includes(modContentRoot))) {
      score = 150 + modContentRoot.length;
      reason = `Exact contentRoot match (${m.contentRoot})`;
    }

    const candTokens = [
      normalizeMatchToken(m.name),
      normalizeMatchToken(m.folderName),
      normalizeMatchToken(m.displayName),
      ...(m.pakArchives || []).map((p) => normalizeMatchToken(p.name)),
    ].filter((t) => t.length >= 3);

    if (score < 120) {
      for (const ct of candTokens) {
        if (mountTokens.has(ct)) {
          score = Math.max(score, 120);
          reason = `Exact mount/mod name match (${m.folderName || m.name})`;
          break;
        }
      }
    }

    if (score < 110 && m.modDir && (m.hasBuildings || (m.pakArchives?.length || 0) > 0)) {
      if (runeSchemaDirMentionsAnyHint(m.modDir, hints.stems, hints.contentRoots)) {
        score = Math.max(score, 140);
        reason = `Mod metadata references missing piece name`;
      }
    }

    if (score === 0 && hints.prefixTokens.length && (m.hasBuildings || (m.pakArchives?.length || 0) > 0)) {
      for (const pt of hints.prefixTokens) {
        if (candTokens.some((ct) => ct === pt || ct.startsWith(pt) || (pt.length >= 5 && ct.includes(pt)))) {
          score = 75;
          reason = `Piece prefix "${pt}" matches loaded mod ${m.displayName || m.folderName}`;
          break;
        }
      }
    }

    if (score > 0 && m.inputPath) {
      scoredCandidates.push({
        score,
        type: "import",
        sourceType: "runeschema",
        inputPath: m.inputPath,
        parentModDir: m.modDir || "",
        kitName: m.displayName || m.folderName || m.name,
        modId: m.name || m.folderName || "",
        version: m.version || "",
        vanillaPaksDir: m.vanillaPaksDir || "",
        usmapFile: m.usmapFile || "",
        reason,
      });
    }
  }

  // 3. Score standalone PakTrios (Content/Paks/~mods, LogicMods, Builder Mods)
  for (const t of allTrios) {
    // Skip trios that belong to a RuneSchema mod already represented above
    if (t.parentModDir && scoredCandidates.some((c) => c.parentModDir && path.resolve(c.parentModDir).toLowerCase() === path.resolve(t.parentModDir).toLowerCase())) {
      continue;
    }
    let score = 0;
    let reason = "";
    const candTokens = [
      normalizeMatchToken(t.name),
      normalizeMatchToken(t.displayName),
      t.parentModDir ? normalizeMatchToken(path.basename(t.parentModDir)) : "",
    ].filter((x) => x.length >= 3);

    for (const ct of candTokens) {
      if (mountTokens.has(ct)) {
        score = Math.max(score, 115);
        reason = `PakTrio matches mount name (${t.name})`;
        break;
      }
    }
    if (score === 0 && hints.prefixTokens.length) {
      for (const pt of hints.prefixTokens) {
        if (candTokens.some((ct) => ct === pt || ct.startsWith(pt) || (pt.length >= 5 && ct.includes(pt)))) {
          score = 70;
          reason = `PakTrio matches piece prefix "${pt}" (${t.name})`;
          break;
        }
      }
    }
    if (score > 0 && t.primaryFile) {
      scoredCandidates.push({
        score,
        type: "import",
        sourceType: "pak_trio",
        inputPath: t.primaryFile,
        parentModDir: t.parentModDir || "",
        kitName: t.displayName || t.name,
        modId: t.name,
        version: t.version || "",
        vanillaPaksDir: t.vanillaPaksDir || "",
        usmapFile: t.usmapFile || "",
        reason,
      });
    }
  }

  // Deduplicate by resolved path AND normalized modId (prevents double-importing the same mod if present in both Game Pass & Steam!)
  scoredCandidates.sort((a, b) => b.score - a.score);
  const hasHighConfidence = scoredCandidates.some((c) => c.score >= 100);
  const seenModTokens = new Set();
  for (const c of scoredCandidates) {
    if (hasHighConfidence && c.score < 100) continue;
    const dedupeKey = path.resolve(c.parentModDir || c.inputPath).toLowerCase();
    const modTok = normalizeMatchToken(c.modId || c.kitName);
    if (seenKeys.has(dedupeKey) || (modTok && seenModTokens.has(modTok))) continue;
    seenKeys.add(dedupeKey);
    if (modTok) seenModTokens.add(modTok);

    // Check if this exact kit is already installed & enabled (if so, we'll sync it to refresh stale cache)
    const existingKit = (installedKits || []).find(
      (k) =>
        normalizeMatchToken(k.kit_id) === modTok ||
        normalizeMatchToken(k.kit_name) === modTok ||
        (k.parent_mod_dir && c.parentModDir && path.resolve(k.parent_mod_dir).toLowerCase() === path.resolve(c.parentModDir).toLowerCase())
    );
    if (existingKit && existingKit.enabled === false) {
      // Already queued for re-enable above
      continue;
    }

    actions.push({
      ...c,
      type: existingKit ? "sync" : "import",
      kitId: existingKit ? existingKit.kit_id : "",
    });
  }

  return { hints, actions };
}

module.exports = {
  inspectGameInstall,
  detectGameInstalls,
  scanRuneSchemaRoot,
  scanAllPakTriosInGame,
  scanBuilderModsDirectory,
  groupArchiveTriplets,
  readIdTxtInDir,
  isDedicatedGameModDir,
  isStaleStagingPath,
  resolveKitSourceInGame,
  extractMissingModHints,
  resolveMissingModsInGame,
};
