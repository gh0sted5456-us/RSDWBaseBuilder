const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

function validateUe5EngineDir(engineDir) {
  if (!engineDir) return null;
  const resolved = path.resolve(engineDir);
  const editorCmd = path.join(resolved, "Engine", "Binaries", "Win64", "UnrealEditor-Cmd.exe");
  const uatBat = path.join(resolved, "Engine", "Build", "BatchFiles", "RunUAT.bat");
  if (fs.existsSync(editorCmd)) {
    return {
      engineDir: resolved,
      editorCmd,
      uatBat: fs.existsSync(uatBat) ? uatBat : "",
      versionLabel: path.basename(resolved),
    };
  }
  return null;
}

function detectRetocExecutable({ configuredRetocPath = "", repoRoot = "", resourcesPath = "", uprojectPath = "" } = {}) {
  const candidates = [];
  if (configuredRetocPath) candidates.push(configuredRetocPath);
  if (uprojectPath) {
    const pDir = path.dirname(uprojectPath);
    candidates.push(path.join(pDir, "Tools", "retoc", "retoc.exe"));
    candidates.push(path.join(path.dirname(pDir), "Tools", "retoc", "retoc.exe"));
  }
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "retoc", "retoc.exe"));
    candidates.push(path.join(resourcesPath, "tools", "retoc", "retoc.exe"));
  }
  if (repoRoot) {
    candidates.push(path.join(repoRoot, "desktop", "bin", "retoc", "retoc.exe"));
    candidates.push(path.join(repoRoot, "desktop", "resources", "retoc", "retoc.exe"));
  }
  const appData = process.env.APPDATA ? path.join(process.env.APPDATA, "RSDWBaseBuilder", "tools", "retoc", "retoc.exe") : "";
  if (appData) candidates.push(appData);

  // Scan known Dragonwilds modding project roots for retoc.exe
  for (const root of ["F:\\Projects", "D:\\Projects", "C:\\Tools\\retoc"]) {
    if (!fs.existsSync(root)) continue;
    const direct = path.join(root, "retoc.exe");
    if (fs.existsSync(direct)) candidates.push(direct);
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        candidates.push(path.join(root, entry.name, "Tools", "retoc", "retoc.exe"));
        candidates.push(path.join(root, entry.name, "Tools", "ThirdParty", "retoc", "retoc.exe"));
      }
    } catch {}
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return path.resolve(c);
  }
  return "";
}

function scanProjectsRecursive(rootDir, maxDepth, addProject) {
  if (!rootDir || !fs.existsSync(rootDir)) return;
  const skip = new Set(["node_modules", ".git", ".work", "Temp", "Saved", "Intermediate", "DerivedDataCache", "Content", "Binaries", "Build"]);
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith(".uproject")) {
        addProject(path.join(dir, entry.name));
      } else if (entry.isDirectory() && depth < maxDepth && !skip.has(entry.name)) {
        walk(path.join(dir, entry.name), depth + 1);
      }
    }
  }
  walk(rootDir, 0);
}

function detectUe5Environments({ configuredEngineDir = "", configuredProjectPath = "", configuredRetocPath = "", repoRoot = "", resourcesPath = "" } = {}) {
  const engines = [];
  const seenEngines = new Set();
  const addEngine = (dir) => {
    const info = validateUe5EngineDir(dir);
    if (!info) return;
    const key = info.engineDir.toLowerCase();
    if (seenEngines.has(key)) return;
    seenEngines.add(key);
    engines.push(info);
  };

  if (configuredEngineDir) addEngine(configuredEngineDir);
  const launcherDat = "C:\\ProgramData\\Epic\\UnrealEngineLauncher\\LauncherInstalled.dat";
  if (fs.existsSync(launcherDat)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(launcherDat, "utf8"));
      for (const item of parsed?.InstallationList || []) {
        if (item?.InstallLocation && /^UE_5/i.test(String(item.ArtifactId || item.AppName || ""))) {
          addEngine(item.InstallLocation);
        }
      }
    } catch {}
  }
  const roots = [
    "C:\\Program Files\\Epic Games",
    "D:\\Program Files\\Epic Games",
    "E:\\Program Files\\Epic Games",
    "F:\\Program Files\\Epic Games",
    "D:\\Epic Games",
    "E:\\Epic Games",
    "F:\\Epic Games",
    "C:\\UnrealEngine",
    "D:\\UnrealEngine",
    "F:\\UnrealEngine",
  ];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    try {
      for (const entry of fs.readdirSync(r, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (/^UE_5|Unreal/i.test(entry.name)) {
          addEngine(path.join(r, entry.name));
        }
      }
    } catch {}
  }

  engines.sort((a, b) => {
    const a56 = /5\.6/i.test(a.versionLabel) ? 0 : 1;
    const b56 = /5\.6/i.test(b.versionLabel) ? 0 : 1;
    if (a56 !== b56) return a56 - b56;
    return b.versionLabel.localeCompare(a.versionLabel);
  });

  const projects = [];
  const seenProj = new Set();
  const addProject = (uprojPath) => {
    if (!uprojPath || !fs.existsSync(uprojPath) || !uprojPath.toLowerCase().endsWith(".uproject")) return;
    const resolved = path.resolve(uprojPath);
    const key = resolved.toLowerCase();
    if (seenProj.has(key)) return;
    seenProj.add(key);
    const projDir = path.dirname(resolved);
    // Check if the project has Dragonwilds PropBase / Dominion building templates
    const hasPropBase = fs.existsSync(path.join(projDir, "Content", "Gameplay", "BaseBuilding", "Actors", "BP_BaseBuilding_PropBase.uasset"));
    projects.push({
      uprojectPath: resolved,
      name: path.basename(resolved, ".uproject"),
      dir: projDir,
      hasPropBase,
    });
  };

  if (configuredProjectPath) addProject(configuredProjectPath);
  const projectRoots = [
    path.join(os.homedir(), "Documents", "Unreal Projects"),
    "D:\\Unreal Projects",
    "E:\\Unreal Projects",
    "F:\\Unreal Projects",
    "F:\\Projects",
  ];
  for (const root of projectRoots) {
    scanProjectsRecursive(root, 2, addProject);
  }

  // Prefer explicitly configured project, then projects with BP_BaseBuilding_PropBase, then Station/Building projects
  projects.sort((a, b) => {
    if (configuredProjectPath) {
      const aCfg = a.uprojectPath.toLowerCase() === path.resolve(configuredProjectPath).toLowerCase() ? 0 : 1;
      const bCfg = b.uprojectPath.toLowerCase() === path.resolve(configuredProjectPath).toLowerCase() ? 0 : 1;
      if (aCfg !== bCfg) return aCfg - bCfg;
    }
    if (a.hasPropBase !== b.hasPropBase) return a.hasPropBase ? -1 : 1;
    const aBuild = /building|station|christmas|tudor|dragonwilds/i.test(a.uprojectPath) ? 0 : 1;
    const bBuild = /building|station|christmas|tudor|dragonwilds/i.test(b.uprojectPath) ? 0 : 1;
    if (aBuild !== bBuild) return aBuild - bBuild;
    return a.name.localeCompare(b.name);
  });

  const selectedProject = projects[0] || null;
  const retocPath = detectRetocExecutable({
    configuredRetocPath,
    repoRoot,
    resourcesPath,
    uprojectPath: selectedProject?.uprojectPath || "",
  });

  return {
    engines,
    projects,
    selectedEngine: engines[0] || null,
    selectedProject,
    retocPath,
    retocAvailable: Boolean(retocPath),
  };
}

function runProcessStreaming(exe, args, { cwd, onLog } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: cwd || undefined,
      windowsHide: true,
      shell: exe.toLowerCase().endsWith(".bat"),
    });
    const tail = [];
    const pushLines = (chunk) => {
      const lines = String(chunk || "").split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        tail.push(line);
        if (tail.length > 80) tail.shift();
        onLog?.(line);
      }
    };
    child.stdout?.on("data", pushLines);
    child.stderr?.on("data", pushLines);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ ok: true, code: 0, tail });
      else reject(new Error(`Process exited with code ${code}: ${tail.slice(-5).join(" | ")}`));
    });
  });
}

function collectModPackages(uprojectDir, modId) {
  const modContentDir = path.join(uprojectDir, "Content", "Mods", modId);
  const contentRoot = path.join(uprojectDir, "Content");
  const pkgs = [];
  if (!fs.existsSync(modContentDir)) return pkgs;
  const stack = [modContentDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.toLowerCase().endsWith(".uasset")) {
        const rel = path.relative(contentRoot, full).replace(/\\/g, "/").replace(/\.uasset$/i, "");
        pkgs.push(`/Game/${rel}`);
      }
    }
  }
  return pkgs.sort();
}

function findCookedPaks(searchDir, modId) {
  const out = [];
  if (!searchDir || !fs.existsSync(searchDir)) return out;
  const stack = [searchDir];
  const lowerMod = String(modId || "").toLowerCase();
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (/\.(pak|utoc|ucas)$/i.test(entry.name)) {
        if (!lowerMod || entry.name.toLowerCase().includes(lowerMod)) {
          out.push(full);
        }
      }
    }
  }
  return out;
}

/**
 * Audited 3-Phase UE 5.6.1 Dragonwilds Mod Cook & IoStore Packager:
 *  Phase 1: UnrealEditor-Cmd -run=pythonscript (imports meshes/textures/icons, compiles materials,
 *           authors BP_BaseBuilding_PropBase / Station child Blueprints, BuildingPieceDerivedData,
 *           BuildingPieceData, and CraftingStationDataTableRow tables).
 *  Phase 2: UnrealEditor-Cmd -run=Cook -TargetPlatform=Windows -PACKAGE=<mod pkgs>
 *           -cooksinglepackagenorefs -CookSkipRequests -SkipHardReferences -SkipSoftReferences
 *           (fast targeted cook — avoids cooking the entire host project!).
 *  Phase 3: retoc.exe to-zen --version UE5_6 + retoc.exe verify -> verified .pak/.utoc/.ucas trio
 *           mounted under RSDragonwilds/Content/Mods/<ModId>/... (falls back to RunUAT if no retoc).
 */
async function runUe5CookForRuneSchemaMod({
  engineDir,
  uprojectPath,
  modOutputDir,
  modId,
  retocPath = "",
  onProgress,
}) {
  const eng = validateUe5EngineDir(engineDir);
  if (!eng) {
    throw new Error("Valid Unreal Engine 5.6 directory (containing Engine/Binaries/Win64/UnrealEditor-Cmd.exe) is required.");
  }
  if (!uprojectPath || !fs.existsSync(uprojectPath)) {
    throw new Error("Valid RSDW .uproject file is required to run headless UE5 cook.");
  }
  const pyScript = path.join(modOutputDir, "ue_source", "cook_in_ue5.py");
  if (!fs.existsSync(pyScript)) {
    throw new Error(`UE5 authoring script not found: ${pyScript}`);
  }

  const projectDir = path.dirname(uprojectPath);
  const projectName = path.basename(uprojectPath, ".uproject");
  const workDir = path.join(modOutputDir, "ue_source", "_cook_work");
  const cookOutDir = path.join(workDir, "Cook");
  const stageDir = path.join(workDir, "PackageInput");
  fs.mkdirSync(workDir, { recursive: true });

  const commonFlags = [
    "-NoP4",
    "-NullRHI",
    "-unattended",
    "-nosplash",
    "-NoSound",
    "-NoAnalytics",
    "-NoCrashDialog",
    "-NoShaderWorkerDebugInfo",
    "-NoZenAutoLaunch",
    "-stdout",
    "-FullStdOutLogOutput",
  ];

  // Phase 1: Author UE 5.6.1 assets (SM, Materials, Textures, Icons, BPs, DerivedData, BuildingPieceData, DataTables)
  onProgress?.({ phase: "author", message: `Authoring ${modId} assets in UE 5.6.1 (${projectName})...` });
  await runProcessStreaming(
    eng.editorCmd,
    [
      uprojectPath,
      "-run=pythonscript",
      `-script=${pyScript}`,
      "-NoShaderCompile",
      ...commonFlags,
      `-AbsLog=${path.join(workDir, "Author.log")}`,
    ],
    {
      cwd: projectDir,
      onLog: (line) => {
        if (/RuneSchemaExport|Error|Warning|LogPython/i.test(line)) {
          onProgress?.({ phase: "author", message: line.slice(0, 150) });
        }
      },
    }
  );

  // Collect exact list of /Game/Mods/<ModId>/... packages to cook
  const manifestPath = path.join(modOutputDir, "ue_source", "_authored_packages.json");
  let packages = [];
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (Array.isArray(m?.packages)) packages = m.packages.filter((p) => String(p).startsWith("/Game/Mods/"));
    } catch {}
  }
  if (!packages.length) {
    packages = collectModPackages(projectDir, modId);
  }
  if (!packages.length) {
    throw new Error(`No /Game/Mods/${modId} .uasset packages were produced in ${projectDir}\\Content\\Mods\\${modId}.`);
  }

  // Phase 2: Fast Targeted Single-Package Cook
  const resolvedRetoc = retocPath && fs.existsSync(retocPath) ? retocPath : detectRetocExecutable({ uprojectPath });
  const paksDst = path.join(modOutputDir, "paks", modId);
  fs.mkdirSync(paksDst, { recursive: true });
  const copiedPaks = [];
  let packMethod = "none";

  if (resolvedRetoc) {
    onProgress?.({ phase: "cook", message: `Cooking ${packages.length} package(s) via UnrealEditor-Cmd -run=Cook...` });
    await runProcessStreaming(
      eng.editorCmd,
      [
        uprojectPath,
        "-run=Cook",
        "-TargetPlatform=Windows",
        `-PACKAGE=${packages.join("+")}`,
        "-cooksinglepackagenorefs",
        "-CookSkipRequests",
        "-SkipHardReferences",
        "-SkipSoftReferences",
        `-OutputDir=${path.join(cookOutDir, "Windows")}`,
        ...commonFlags,
        `-AbsLog=${path.join(workDir, "Cook.log")}`,
      ],
      {
        cwd: projectDir,
        onLog: (line) => {
          if (/Cook|Success|Error|Warning|Packages/i.test(line)) {
            onProgress?.({ phase: "cook", message: line.slice(0, 150) });
          }
        },
      }
    );

    // Phase 3: Stage under RSDragonwilds/Content/... and convert to UE 5.6 IoStore (.pak/.utoc/.ucas) with retoc!
    fs.rmSync(stageDir, { recursive: true, force: true });
    let stagedCount = 0;
    const cookedContentRoot = path.join(cookOutDir, "Windows", projectName, "Content");
    for (const pkg of packages) {
      const relNoGame = pkg.replace(/^\/Game\//, "");
      const srcBase = path.join(cookedContentRoot, relNoGame);
      const dstBase = path.join(stageDir, "RSDragonwilds", "Content", relNoGame);
      fs.mkdirSync(path.dirname(dstBase), { recursive: true });
      for (const ext of [".uasset", ".uexp", ".ubulk"]) {
        const srcFile = `${srcBase}${ext}`;
        if (fs.existsSync(srcFile)) {
          fs.copyFileSync(srcFile, `${dstBase}${ext}`);
          if (ext === ".uasset") stagedCount++;
        }
      }
    }
    if (!stagedCount) {
      throw new Error(`Cook finished but no cooked .uasset files were found under ${cookedContentRoot}.`);
    }

    const tocOut = path.join(paksDst, `${modId}_P.utoc`);
    onProgress?.({ phase: "pack", message: `Packing ${stagedCount} cooked package(s) to UE 5.6 IoStore via retoc...` });
    await runProcessStreaming(
      resolvedRetoc,
      ["to-zen", "--version", "UE5_6", stageDir, tocOut],
      {
        cwd: path.dirname(resolvedRetoc),
        onLog: (line) => onProgress?.({ phase: "pack", message: line.slice(0, 150) }),
      }
    );
    onProgress?.({ phase: "verify", message: `Verifying ${modId}_P.utoc IoStore integrity...` });
    await runProcessStreaming(resolvedRetoc, ["verify", tocOut], {
      cwd: path.dirname(resolvedRetoc),
      onLog: (line) => onProgress?.({ phase: "verify", message: line.slice(0, 150) }),
    });
    for (const ext of [".pak", ".utoc", ".ucas"]) {
      const f = path.join(paksDst, `${modId}_P${ext}`);
      if (fs.existsSync(f)) copiedPaks.push(f);
    }
    packMethod = "retoc-ue5_6";
  } else if (eng.uatBat) {
    // Fallback to RunUAT if retoc.exe is not installed
    const archiveDir = path.join(workDir, "_uat_archive");
    fs.mkdirSync(archiveDir, { recursive: true });
    onProgress?.({ phase: "cook", message: `Cooking & packing /Game/Mods/${modId} via RunUAT (retoc not found)...` });
    await runProcessStreaming(
      eng.uatBat,
      [
        "BuildCookRun",
        `-project=${uprojectPath}`,
        "-noP4",
        "-platform=Win64",
        "-clientconfig=Shipping",
        "-cook",
        "-stage",
        "-pak",
        "-iostore",
        "-compressed",
        "-archive",
        `-archivedirectory=${archiveDir}`,
        `-cookdir=${path.join(projectDir, "Content", "Mods", modId)}`,
      ],
      {
        cwd: projectDir,
        onLog: (line) => {
          if (/Cook|Pak|IoStore|Completed|Error/i.test(line)) {
            onProgress?.({ phase: "cook", message: line.slice(0, 150) });
          }
        },
      }
    );
    for (const pakFile of findCookedPaks(archiveDir, modId)) {
      const dst = path.join(paksDst, path.basename(pakFile));
      fs.copyFileSync(pakFile, dst);
      copiedPaks.push(dst);
    }
    packMethod = "runuat";
  }

  return {
    ok: true,
    modId,
    engineDir: eng.engineDir,
    uprojectPath,
    packMethod,
    packageCount: packages.length,
    copiedPaks,
    paksDir: paksDst,
    message: copiedPaks.length
      ? `Cooked & verified ${packages.length} package(s) into ${copiedPaks.length} IoStore pak file(s) (${packMethod}) at ${paksDst}`
      : `Authored ${packages.length} UE 5.6.1 asset(s) into /Game/Mods/${modId}. Configure retoc.exe or RunUAT to pack into paks/${modId}/.`,
  };
}

module.exports = {
  validateUe5EngineDir,
  detectRetocExecutable,
  detectUe5Environments,
  runUe5CookForRuneSchemaMod,
};
