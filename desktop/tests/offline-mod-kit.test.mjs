import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire, registerHooks } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "..");
const websiteDir = path.join(repoRoot, "website");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three") {
      return { url: pathToFileURL(path.join(websiteDir, "vendor", "three", "build", "three.module.js")).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { ensureAppDataDirs, saveConfig } = require("../src/appdata");
const {
  listInstalledKits,
  loadMergedModCatalog,
  setKitEnabled,
  updatePieceMetadata,
  applyKitNexusMetadata,
  exportKitZip,
  removeKit,
} = require("../src/mod-diff");
const { importModSource } = require("../src/importers");
const { inspectGameInstall, resolveKitSourceInGame } = require("../src/game-detector");
const {
  evaluateBridgeHealth,
  getUe4ssBridgeInstallStatus,
  installUe4ssBridgeMod,
  syncInstalledBridgeMods,
  uninstallUe4ssBridgeMod,
  readLiveBridgeState,
  readLiveBridgeStateAsync,
  verifyBuildModMounts,
  sendSpawnBuildCommand,
  sendCaptureNearbyCommand,
  readCapturedBuildJson,
} = require("../src/game-bridge");
const {
  listPresets,
  loadPresetBuild,
  savePreset,
  deletePreset,
  exportPresetZip,
  importPresetFile,
} = require("../src/presets");
const { parseNexusModId, readNexusIdFromDir, saveKitNexusLink, getSavedKitNexusLinks } = require("../src/nexus");
const { loadDropInZipKits, setDropInZipEnabled } = require("../src/zip-kits");
const {
  listOptionalSupportPacks,
  installOptionalSupportPack,
  removeOptionalSupportPack,
  saveSupportPackModderZip,
  readSupportPackMeasurements,
} = require("../src/support-paks");
const { getForkChangelog } = require("../src/github-changelog");
const { writeRuneSchemaModExport, packageRuneSchemaModZip } = require("../src/runeschema-export");
const { loadUsmapBuildingSchema } = require("../src/usmap-schema");
const { detectUe5Environments, validateUe5EngineDir } = require("../src/ue5-cooker");
const { createOfflineServer } = require("../src/offline-server");
const { buildMapTileGlb, stripJsoncComments } = require("../src/world-map");
const { ensureWorldJsonMapArtifacts } = require("../src/world-json-map");
const { readHmapBinary, buildHeightmapTerrainGlb } = require("../src/world-map");
const {
  locateSpudPcesChunk,
  parsePcesRecords,
  serializePcesRecord,
  clusterWorldSaveBuildings,
  readWorldSaveBuildings,
  implantBuildIntoWorldSave,
  removeBuildingsFromWorldSave,
} = require("../src/world-save");
const { serializeBuildingJson } = await import(
  new URL("../../website/basebuilder-serialization.js", import.meta.url)
);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeMinimalGltf(dir, name, texName = "") {
  const binName = `${name}.bin`;
  fs.writeFileSync(path.join(dir, binName), Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
  const gltf = {
    asset: { version: "2.0" },
    buffers: [{ uri: binName, byteLength: 8 }],
    ...(texName ? { images: [{ uri: texName }] } : {}),
  };
  fs.writeFileSync(path.join(dir, `${name}.gltf`), JSON.stringify(gltf, null, 2));
}

test("vendored offline assets exist and zero CDN script/font/draco URLs remain", () => {
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "fonts", "sofia-sans.woff2")));
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "three", "build", "three.module.js")));
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "three", "examples", "jsm", "loaders", "GLTFLoader.js")));
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "three", "examples", "jsm", "loaders", "FBXLoader.js")));
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "three", "examples", "jsm", "loaders", "OBJLoader.js")));
  assert.ok(fs.existsSync(path.join(websiteDir, "vendor", "three", "examples", "jsm", "libs", "draco", "draco_decoder.wasm")));

  const indexHtml = fs.readFileSync(path.join(websiteDir, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(websiteDir, "basebuilder.css"), "utf8");
  const mainJs = fs.readFileSync(path.join(websiteDir, "basebuilder.js"), "utf8");
  const worldRes = fs.readFileSync(path.join(websiteDir, "world", "world-resources.js"), "utf8");

  assert.doesNotMatch(indexHtml, /unpkg\.com|fonts\.gstatic\.com/);
  assert.doesNotMatch(css, /fonts\.gstatic\.com/);
  assert.doesNotMatch(mainJs, /unpkg\.com/);
  assert.doesNotMatch(worldRes, /gstatic\.com/);
});

test("incremental diff engine imports, updates, removes orphaned pieces, exports zip & rsdwtools.buildings.v1 JSON", async () => {
  const appData = makeTempDir("rsdw-appdata-");
  const v1Dir = makeTempDir("rsdw-kit-v1-");
  const v2Dir = makeTempDir("rsdw-kit-v2-");
  const zipOut = path.join(makeTempDir("rsdw-zip-"), "obsidian-kit.rsdwkit.zip");

  try {
    ensureAppDataDirs(appData);

    // v1 kit: 3 pieces (wall_a, wall_b, pillar_c) sharing shared.png plus wall_b's own texture
    fs.writeFileSync(path.join(v1Dir, "shared.png"), Buffer.from("SHARED_PNG_V1"));
    fs.writeFileSync(path.join(v1Dir, "pillar_only.png"), Buffer.from("PILLAR_PNG"));
    writeMinimalGltf(v1Dir, "SM_Obsidian_Wall", "shared.png");
    writeMinimalGltf(v1Dir, "SM_Obsidian_Floor", "shared.png");
    writeMinimalGltf(v1Dir, "SM_Obsidian_Pillar", "pillar_only.png");

    // 1. Fresh import
    const res1 = await importModSource({
      inputPath: v1Dir,
      kitId: "obsidian-kit",
      kitName: "Obsidian Kit",
      version: "1.0.0",
      appDataRoot: appData,
    });
    assert.equal(res1.applied, true);
    assert.equal(res1.diff.isUpdate, false);
    assert.deepEqual(res1.diff.summary, { added: 3, modified: 0, unchanged: 0, removed: 0, total: 3 });

    const kitDir = path.join(appData, "mods", "obsidian-kit");
    assert.ok(fs.existsSync(path.join(kitDir, "SM_Obsidian_Pillar.gltf")));
    assert.ok(fs.existsSync(path.join(kitDir, "pillar_only.png")));
    assert.ok(fs.existsSync(path.join(kitDir, "shared.png")));

    // 2. Build v2 kit:
    // - SM_Obsidian_Wall: UNCHANGED
    // - SM_Obsidian_Floor: MODIFIED (different binary bytes)
    // - SM_Obsidian_Pillar: REMOVED
    // - SM_Obsidian_Arch: ADDED
    fs.writeFileSync(path.join(v2Dir, "shared.png"), Buffer.from("SHARED_PNG_V1"));
    writeMinimalGltf(v2Dir, "SM_Obsidian_Wall", "shared.png");
    writeMinimalGltf(v2Dir, "SM_Obsidian_Floor", "shared.png");
    fs.writeFileSync(path.join(v2Dir, "SM_Obsidian_Floor.bin"), Buffer.from([9, 9, 9, 9, 9, 9, 9, 9]));
    writeMinimalGltf(v2Dir, "SM_Obsidian_Arch", "shared.png");

    // 2a. Dry-run preview must NOT mutate AppData
    const preview = await importModSource({
      inputPath: v2Dir,
      kitId: "obsidian-kit",
      kitName: "Obsidian Kit",
      version: "2.0.0",
      dryRun: true,
      appDataRoot: appData,
    });
    assert.equal(preview.applied, false);
    assert.equal(preview.diff.isUpdate, true);
    assert.deepEqual(preview.diff.summary, { added: 1, modified: 1, unchanged: 1, removed: 1, total: 3 });
    assert.ok(fs.existsSync(path.join(kitDir, "SM_Obsidian_Pillar.gltf")), "dryRun must not delete files");

    // 2b. Apply v2 update
    const res2 = await importModSource({
      inputPath: v2Dir,
      kitId: "obsidian-kit",
      kitName: "Obsidian Kit",
      version: "2.0.0",
      dryRun: false,
      appDataRoot: appData,
    });
    assert.equal(res2.applied, true);
    assert.deepEqual(res2.diff.summary, { added: 1, modified: 1, unchanged: 1, removed: 1, total: 3 });

    // Removed piece AND its exclusive texture must be cleaned up, while shared.png remains!
    assert.equal(fs.existsSync(path.join(kitDir, "SM_Obsidian_Pillar.gltf")), false);
    assert.equal(fs.existsSync(path.join(kitDir, "pillar_only.png")), false);
    assert.equal(fs.existsSync(path.join(kitDir, "shared.png")), true);
    assert.equal(fs.existsSync(path.join(kitDir, "SM_Obsidian_Arch.gltf")), true);

    // 3. Edit piece metadata & snap sockets, then verify standard rsdwtools.buildings.v1 export
    const catalog = loadMergedModCatalog(appData);
    assert.equal(catalog.targets.length, 3);
    const archTarget = catalog.targets.find((t) => t.asset_stem === "SM_Obsidian_Arch");
    assert.ok(archTarget);

    const updatedArch = updatePieceMetadata(
      "obsidian-kit",
      archTarget.target_id,
      {
        display_name: "Obsidian Grand Arch",
        export: {
          class_name: "BlueprintGeneratedClass /Game/Mods/Obsidian/BP_Obsidian_Arch.BP_Obsidian_Arch_C",
          piece_data_name: "BuildingPieceData /Game/Mods/Obsidian/DA_Obsidian_Arch.DA_Obsidian_Arch",
          piece_data_index: 9001,
          default_stability: 4500,
        },
        snap_data: {
          piece_tag: "BaseBuilding.PieceType.Base",
          plugs: [{ piece_tag: "BaseBuilding.PieceType.Base", plug_tag: "BaseBuilding.PlugType.Base", piece_ign: [], plug_ign: [], pos: [0, 0, 0], rot: [0, 0, 0, 1] }],
        },
      },
      appData
    );

    const placements = new Map([
      [
        "obj_1",
        {
          id: "obj_1",
          hidden: false,
          target: updatedArch,
          state: { x: 100, y: 200, z: 300, pitch: 0, yaw: 90, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 },
          metadata: { piece_id: 1 },
        },
      ],
    ]);
    let nextId = 2;
    const exportedBuild = serializeBuildingJson(
      {
        placements,
        buildSchema: "rsdwtools.buildings.v1",
        buildName: "Modded Fortress",
        anchorPieceId: 1,
        allocatePieceId: () => nextId++,
      },
      1700000000
    );

    assert.equal(exportedBuild.schema, "rsdwtools.buildings.v1");
    assert.equal(exportedBuild.count, 1);
    assert.equal(exportedBuild.anchor_piece_id, 1);
    assert.equal(exportedBuild.anchor_piece_data_index, 9001);
    assert.equal(exportedBuild.pieces[0].class_name, "BlueprintGeneratedClass /Game/Mods/Obsidian/BP_Obsidian_Arch.BP_Obsidian_Arch_C");
    assert.equal(exportedBuild.pieces[0].piece_data_name, "BuildingPieceData /Game/Mods/Obsidian/DA_Obsidian_Arch.DA_Obsidian_Arch");
    assert.equal(exportedBuild.pieces[0].stability, 4500);

    // 4. Export kit to portable .rsdwkit.zip and re-import into a fresh AppData
    const zipInfo = exportKitZip("obsidian-kit", zipOut, appData);
    assert.equal(zipInfo.pieceCount, 3);
    assert.ok(fs.existsSync(zipOut));

    const secondAppData = makeTempDir("rsdw-appdata-2-");
    try {
      const reimported = await importModSource({ inputPath: zipOut, appDataRoot: secondAppData });
      assert.equal(reimported.applied, true);
      assert.equal(reimported.diff.summary.added, 3);
      const merged2 = loadMergedModCatalog(secondAppData);
      const importedArch = merged2.targets.find((t) => t.display_name === "Obsidian Grand Arch");
      assert.ok(importedArch);
      assert.equal(importedArch.export.piece_data_index, 9001);
      assert.ok(merged2.snaps[importedArch.snap_class]);
    } finally {
      fs.rmSync(secondAppData, { recursive: true, force: true });
    }

    // 5. Remove kit
    removeKit("obsidian-kit", appData);
    assert.equal(listInstalledKits(appData).length, 0);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(v1Dir, { recursive: true, force: true });
    fs.rmSync(v2Dir, { recursive: true, force: true });
    fs.rmSync(path.dirname(zipOut), { recursive: true, force: true });
  }
});

test("FModel / UE4SS JSON dump parser extracts BuildingPieceData, class_name, and BuildingSnapComponent plugs", async () => {
  const appData = makeTempDir("rsdw-uejson-appdata-");
  const dumpDir = makeTempDir("rsdw-uejson-dump-");
  try {
    const bpDir = path.join(dumpDir, "RSDragonwilds", "Content", "Mods", "Castle");
    fs.mkdirSync(bpDir, { recursive: true });
    writeMinimalGltf(bpDir, "SM_Castle_Battlement");
    fs.writeFileSync(path.join(bpDir, "T_Icon_Battlement.png"), Buffer.from("PNG_DATA"));

    fs.writeFileSync(
      path.join(bpDir, "BP_Castle_Battlement.json"),
      JSON.stringify([
        { Type: "BlueprintGeneratedClass", Name: "BP_Castle_Battlement_C" },
        {
          Type: "StaticMeshComponent",
          Properties: {
            StaticMesh: { ObjectPath: "RSDragonwilds/Content/Mods/Castle/SM_Castle_Battlement.0" },
          },
        },
        {
          Type: "BuildingSnapComponent",
          Properties: {
            PieceProfile: { PieceTag: { TagName: "BaseBuilding.PieceType.Base" } },
            Plugs: [
              {
                PlugProfile: {
                  PieceTag: { TagName: "BaseBuilding.PieceType.Base" },
                  PlugTag: { TagName: "BaseBuilding.PlugType.Top" },
                  PieceIgnoringTypes: [],
                  PlugIgnoringTypes: [],
                },
                PlugTransform: {
                  Translation: { X: 0, Y: 0, Z: 300 },
                  Rotation: { X: 0, Y: 0, Z: 0, W: 1 },
                },
              },
            ],
          },
        },
      ])
    );

    fs.writeFileSync(
      path.join(bpDir, "DA_Castle_Battlement.json"),
      JSON.stringify([
        {
          Type: "BuildingPieceData",
          Name: "DA_Castle_Battlement",
          Properties: {
            DisplayName: { LocalizedString: "Castle Battlement" },
            BuildableActor: { AssetPathName: "/Game/Mods/Castle/BP_Castle_Battlement.BP_Castle_Battlement_C" },
            DisplayIcon: { ObjectPath: "RSDragonwilds/Content/Mods/Castle/T_Icon_Battlement.0" },
            PieceDataIndex: 777,
            Stability: 5000,
          },
        },
      ])
    );

    const res = await importModSource({
      inputPath: dumpDir,
      kitName: "Castle Kit",
      appDataRoot: appData,
    });
    assert.equal(res.applied, true);
    assert.equal(res.diff.summary.added, 1);

    const catalog = loadMergedModCatalog(appData);
    assert.equal(catalog.targets.length, 1);
    const piece = catalog.targets[0];
    assert.equal(piece.display_name, "Castle Battlement");
    assert.equal(piece.export.piece_data_index, 777);
    assert.equal(piece.export.default_stability, 5000);
    assert.match(piece.export.class_name, /BP_Castle_Battlement_C/);
    assert.ok(piece.mod_icon_url.includes("T_Icon_Battlement.png"));
    assert.equal(catalog.snaps[piece.snap_class].plugs.length, 1);
    assert.deepEqual(catalog.snaps[piece.snap_class].plugs[0].pos, [0, 0, 300]);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(dumpDir, { recursive: true, force: true });
  }
});

test("offline HTTP server serves vendored files, AppData mod assets, and enforces strict Offline Mode", async () => {
  const appData = makeTempDir("rsdw-srv-appdata-");
  const kitSrc = makeTempDir("rsdw-srv-kit-");
  writeMinimalGltf(kitSrc, "SM_Test_Crate");

  const srv = createOfflineServer({ websiteDir, appDataRoot: appData });
  const info = await srv.start(0);
  try {
    await importModSource({ inputPath: kitSrc, kitId: "test-kit", kitName: "Test Kit", appDataRoot: appData });
    saveConfig({ offlineMode: true }, appData);

    const htmlRes = await fetch(`${info.url}/index.html`);
    assert.equal(htmlRes.status, 200);

    const threeRes = await fetch(`${info.url}/vendor/three/build/three.module.js`);
    assert.equal(threeRes.status, 200);

    const catalogRes = await fetch(`${info.url}/api/mods/catalog`);
    assert.equal(catalogRes.status, 200);
    const modCatalog = await catalogRes.json();
    assert.equal(modCatalog.targets.length, 1);

    const modAssetRes = await fetch(`${info.url}${modCatalog.targets[0].components[0].mod_url}`);
    assert.equal(modAssetRes.status, 200);

    // Uncached vanilla model must return 404 immediately in strict Offline Mode (zero network hit)
    const uncachedRes = await fetch(`${info.url}/offline-cache/models/1.1.0.1/WebAssets/models/SM/nonexistent/model.gltf`);
    assert.equal(uncachedRes.status, 404);
  } finally {
    await srv.stop();
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(kitSrc, { recursive: true, force: true });
  }
});

test("game directory scanner detects traditional Content/Paks, ~mods, LogicMods, and RuneSchema mods + internal /paks", () => {
  const fakeGame = makeTempDir("rsdw-game-scan-");
  try {
    const paksDir = path.join(fakeGame, "RSDragonwilds", "Content", "Paks");
    const tildeMods = path.join(paksDir, "~mods");
    const logicMods = path.join(paksDir, "LogicMods");
    const ue4ssDir = path.join(fakeGame, "RSDragonwilds", "Binaries", "Win64", "ue4ss");
    const rsRoot = path.join(ue4ssDir, "Mods", "RuneSchema");
    const rsRootPaks = path.join(rsRoot, "paks");
    const rsModA = path.join(rsRoot, "mods", "DragonFortressKit");
    const rsModAPaks = path.join(rsModA, "paks");
    const rsModB = path.join(rsRoot, "mods", "DisabledKit");

    for (const d of [paksDir, tildeMods, logicMods, rsRootPaks, rsModAPaks, rsModB]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // Base game paks & loose custom pak inside Content/Paks
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-Windows.pak"), Buffer.from("VANILLA"));
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-Windows.utoc"), Buffer.from("UTOC"));
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-Windows.ucas"), Buffer.from("UCAS"));
    fs.writeFileSync(path.join(paksDir, "CustomDirectPatch_P.pak"), Buffer.from("PATCH"));

    // Traditional ~mods & LogicMods
    fs.writeFileSync(path.join(tildeMods, "StoneKeep_P.pak"), Buffer.from("PAK"));
    fs.writeFileSync(path.join(tildeMods, "StoneKeep_P.utoc"), Buffer.from("UTOC"));
    fs.writeFileSync(path.join(tildeMods, "StoneKeep_P.ucas"), Buffer.from("UCAS"));
    fs.writeFileSync(path.join(logicMods, "BuilderLogic.pak"), Buffer.from("LOGIC"));

    // RuneSchema internal /paks and mods + runeschema.txt
    fs.writeFileSync(path.join(rsRootPaks, "RuneSchemaCore_P.pak"), Buffer.from("RSCORE"));
    fs.writeFileSync(path.join(rsModAPaks, "DragonFortress_P.pak"), Buffer.from("DFPAK"));
    fs.writeFileSync(path.join(rsModAPaks, "DragonFortress_P.utoc"), Buffer.from("DFUTOC"));
    fs.writeFileSync(path.join(rsModA, "pieces.jsonc"), "// comment\n{ \"pieces\": [] }");
    fs.writeFileSync(path.join(rsModB, "pieces.json"), "{ \"pieces\": [] }");
    fs.writeFileSync(
      path.join(rsRoot, "mods", "runeschema.txt"),
      "DragonFortressKit : 1\nDisabledKit : 0\n"
    );
    fs.writeFileSync(path.join(ue4ssDir, "RSDragonwilds-5.6.1.usmap"), Buffer.from("USMAP"));

    const info = inspectGameInstall(fakeGame);
    assert.ok(info);
    assert.equal(info.baseGamePaks.length, 1);
    assert.equal(info.baseGamePaks[0].name, "RSDragonwilds-Windows");

    // Traditional mods: CustomDirectPatch_P + StoneKeep_P + BuilderLogic
    assert.equal(info.traditionalMods.length, 3);
    assert.ok(info.traditionalMods.some((m) => m.name === "StoneKeep_P" && m.hasIoStore));
    assert.ok(info.traditionalMods.some((m) => m.name === "CustomDirectPatch_P"));
    assert.ok(info.traditionalMods.some((m) => m.name === "BuilderLogic"));

    // RuneSchema mods: RuneSchemaCore_P (root /paks) + DragonFortressKit (with internal /paks, enabled) + DisabledKit (disabled)
    assert.equal(info.runeSchemaMods.length, 3);
    const df = info.runeSchemaMods.find((m) => m.name === "DragonFortressKit");
    assert.ok(df);
    assert.equal(df.enabled, true);
    assert.equal(df.pakArchives.length, 1);
    assert.equal(df.jsonCount, 1);
    assert.ok(df.paksDir.toLowerCase().endsWith("paks"));

    const dis = info.runeSchemaMods.find((m) => m.name === "DisabledKit");
    assert.ok(dis);
    assert.equal(dis.enabled, false);

    assert.ok(info.usmapFile.endsWith(".usmap"));

    // All Pak Trios grouped by shared stem name across the entire game directory
    assert.ok(Array.isArray(info.pakTrios));
    assert.ok(info.pakTrios.length >= 6);
    const stoneTrio = info.pakTrios.find((t) => t.name === "StoneKeep_P");
    assert.ok(stoneTrio);
    assert.equal(stoneTrio.isCompleteTrio, true);
    assert.equal(stoneTrio.trioBadge, "PAK + UTOC + UCAS");
    const dfTrio = info.pakTrios.find((t) => t.name === "DragonFortress_P");
    assert.ok(dfTrio);
    assert.equal(dfTrio.sourceCategory, "runeschema_trio");
    assert.ok(dfTrio.parentModDir.endsWith("DragonFortressKit"));

    // Selecting RuneSchema folder directly also works
    const directRs = inspectGameInstall(rsRoot);
    assert.ok(directRs);
    assert.equal(directRs.runeSchemaMods.length, 3);
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
  }
});

test("stdio MCP server speaks JSON-RPC 2.0 and calls live HTTP MCP bridge", async () => {
  const appData = makeTempDir("rsdw-mcp-appdata-");
  const receivedCalls = [];
  const srv = createOfflineServer({
    websiteDir,
    appDataRoot: appData,
    onBridgeRpc: async (method, params) => {
      receivedCalls.push({ method, params });
      if (method === "get_scene") {
        return { stats: { placedCount: 2, moddedPieces: 261 }, placements: [] };
      }
      if (method === "place_pieces") {
        return { count: params.pieces.length, placed: params.pieces.map((p, i) => ({ id: `obj_${i + 1}`, ...p })) };
      }
      return { ok: true };
    },
  });
  const info = await srv.start(0);
  const mcpPath = path.join(desktopDir, "mcp", "rsdw-builder-mcp.mjs");
  const child = spawn(process.execPath, [mcpPath], {
    env: { ...process.env, RSDW_BRIDGE_URL: info.url, RSDW_APPDATA_DIR: appData },
    stdio: ["pipe", "pipe", "pipe"],
  });

  function rpc(msg) {
    return new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString("utf8");
        const idx = buf.indexOf("\n");
        if (idx >= 0) {
          child.stdout.off("data", onData);
          try {
            resolve(JSON.parse(buf.slice(0, idx)));
          } catch (err) {
            reject(err);
          }
        }
      };
      child.stdout.on("data", onData);
      child.stdin.write(JSON.stringify(msg) + "\n");
    });
  }

  try {
    const initRes = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(initRes.result.serverInfo.name, "rsdw-base-builder");

    const listRes = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.ok(listRes.result.tools.length >= 17);
    assert.ok(listRes.result.tools.some((t) => t.name === "rsdw_place_pieces"));
    assert.ok(listRes.result.tools.some((t) => t.name === "rsdw_run_script"));
    assert.ok(listRes.result.tools.some((t) => t.name === "rsdw_capture_viewport"));
    assert.ok(listRes.result.tools.some((t) => t.name === "rsdw_switch_profile"));
    assert.ok(listRes.result.tools.some((t) => t.name === "rsdw_profile_impact_report"));

    const statusRes = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "rsdw_status", arguments: {} } });
    const parsedStatus = JSON.parse(statusRes.result.content[0].text);
    assert.equal(parsedStatus.connected, true);
    assert.equal(parsedStatus.moddedPieces, 261);

    const placeRes = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "rsdw_place_pieces", arguments: { pieces: [{ target: "mod:gc:arch", x: 0, y: 0, z: 0 }] } },
    });
    const parsedPlace = JSON.parse(placeRes.result.content[0].text);
    assert.equal(parsedPlace.count, 1);
    assert.ok(receivedCalls.some((c) => c.method === "get_scene"));
    assert.ok(receivedCalls.some((c) => c.method === "place_pieces"));
  } finally {
    child.kill();
    await srv.stop();
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("UE4SS RSDWBuilderBridge native DLL deploys cleanly, removes legacy scripts, and speaks zero-polling HTTP", async () => {
  const fakeGame = makeTempDir("rsdw-ue4ss-bridge-");
  const appData = makeTempDir("rsdw-bridge-appdata-");
  const receivedRequests = [];
  const mockBridge = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      receivedRequests.push({ method: req.method, url: req.url, body });
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url === "/health") {
        res.end(JSON.stringify({
          ok: true,
          bridge_type: "native_dll",
          bridge_version: "2.0.0",
          timestamp_unix: Math.floor(Date.now() / 1000),
          in_world: true,
          can_spawn: true,
          spawn_fn_sig: "7 params (128B)",
          building_count: 42,
          loaded_piece_data_count: 3120,
          mounted_mod_roots: ["/Game/Mods/GhostlyCastleBuild"],
          x: 12345.5,
          y: -6789.25,
          z: 450,
          pitch: 0,
          yaw: 90,
          roll: 0,
          status: { state: "idle", message: "Native DLL bridge ready" },
        }));
      } else if (req.method === "POST" && req.url === "/spawn") {
        const parsed = JSON.parse(body || "{}");
        res.end(JSON.stringify({ ok: true, request_id: parsed.request_id, total: parsed.build?.pieces?.length || 0, remapped: 1 }));
      } else if (req.method === "POST" && req.url === "/capture") {
        res.end(JSON.stringify({
          ok: true,
          data: { schema: "rsdwtools.buildings.v1", count: 1, pieces: [{ piece_id: 1, x: 100, y: 200, z: 0 }], items: [], actors: [] },
        }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  await new Promise((resolve) => mockBridge.listen(0, "127.0.0.1", resolve));
  const mockUrl = `http://127.0.0.1:${mockBridge.address().port}`;

  try {
    const modsDir = path.join(fakeGame, "RSDragonwilds", "Binaries", "WinGDK", "ue4ss", "Mods");
    const legacyScriptsDir = path.join(modsDir, "RSDWBuilderBridge", "scripts");
    fs.mkdirSync(legacyScriptsDir, { recursive: true });
    fs.writeFileSync(path.join(legacyScriptsDir, "main.lua"), "-- legacy polling script");
    fs.writeFileSync(
      path.join(modsDir, "mods.txt"),
      "RuneSchema : 1\r\n; Built-in keybinds, do not move up!\r\nKeybinds : 1\r\n",
      "utf8"
    );

    const envPaths = { repoRoot };
    const before = getUe4ssBridgeInstallStatus([{ gameRoot: path.join(fakeGame, "RSDragonwilds") }], envPaths);
    assert.equal(before.targets.length, 1);
    assert.equal(before.targets[0].needsUpdate, true);

    // Install native DLL bridge mod (must remove legacy polling scripts/!)
    const instRes = installUe4ssBridgeMod(path.join(fakeGame, "RSDragonwilds"), envPaths);
    assert.equal(instRes.ok, true);
    assert.equal(instRes.bridgeType, "native_dll");
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "dlls", "main.dll")));
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "enabled.txt")));
    assert.equal(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "scripts", "main.lua")), false);

    // Verify mods.txt keeps Keybinds at bottom and adds RSDWBuilderBridge : 1 cleanly
    const modsTxt = fs.readFileSync(path.join(modsDir, "mods.txt"), "utf8");
    assert.ok(modsTxt.includes("RSDWBuilderBridge : 1"));
    assert.ok(modsTxt.indexOf("RSDWBuilderBridge : 1") < modsTxt.indexOf("Keybinds : 1"));

    const after = getUe4ssBridgeInstallStatus([{ gameRoot: path.join(fakeGame, "RSDragonwilds") }], envPaths);
    assert.equal(after.targets[0].installed, true);
    assert.equal(after.targets[0].installedType, "native_dll");
    assert.equal(after.targets[0].needsUpdate, false);

    // Query zero-polling HTTP /health endpoint
    const live = await readLiveBridgeStateAsync({ appDataRoot: appData, bridgeUrl: mockUrl });
    assert.equal(live.online, true);
    assert.equal(live.bridgeType, "native_dll");
    assert.equal(live.inWorld, true);
    assert.equal(live.canSpawn, true);
    assert.equal(live.player.x, 12345.5);
    assert.equal(live.player.buildingCount, 42);
    assert.deepEqual(live.player.mountedModRoots, ["/Game/Mods/GhostlyCastleBuild"]);

    // Verify mod mount preflight: GhostlyCastleBuild mounted live vs WinterArmoryBW unmounted
    const preflightMixed = verifyBuildModMounts({
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        required_mods: [
          { kit_id: "ghostlycastlebuild", kit_name: "Ghostly Castle", ue_mount_roots: ["/Game/Mods/GhostlyCastleBuild"], piece_count: 2 },
          { kit_id: "winterarmorywintumberkit", kit_name: "Wintumber Gingerbread", ue_mount_roots: ["/Game/Mods/WinterArmoryBW"], piece_count: 1 },
        ],
        pieces: [
          { piece_id: 1, piece_data_name: "BuildingPieceData /Game/Gameplay/Building/DA_Vanilla.DA_Vanilla" },
          { piece_id: 2, piece_data_name: "BuildingPieceData /Game/Mods/GhostlyCastleBuild/DA_Arch.DA_Arch" },
          { piece_id: 3, piece_data_name: "BuildingPieceData /Game/Mods/GhostlyCastleBuild/DA_Wall.DA_Wall" },
          { piece_id: 4, piece_data_name: "BuildingPieceData /Game/Mods/WinterArmoryBW/DA_Cookie.DA_Cookie" },
        ],
        items: [],
        actors: [],
      },
      installs: [],
      liveState: live,
      kits: [],
    });
    assert.equal(preflightMixed.liveVerified, true);
    assert.equal(preflightMixed.vanillaCount, 1);
    assert.equal(preflightMixed.moddedCount, 3);
    assert.equal(preflightMixed.readyToPush, false);
    assert.equal(preflightMixed.hasMissing, true);
    assert.equal(preflightMixed.mods.find((m) => m.kitId === "ghostlycastlebuild")?.status, "mounted_live");
    assert.equal(preflightMixed.mods.find((m) => m.kitId === "winterarmorywintumberkit")?.status, "missing_live");

    // Verify pure-vanilla + mounted-only build passes preflight cleanly
    const preflightReady = verifyBuildModMounts({
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        pieces: [
          { piece_id: 1, piece_data_name: "BuildingPieceData /Game/Mods/GhostlyCastleBuild/DA_Arch.DA_Arch" },
        ],
        items: [],
        actors: [],
      },
      installs: [],
      liveState: live,
      kits: [],
    });
    assert.equal(preflightReady.readyToPush, true);
    assert.equal(preflightReady.hasMissing, false);

    // Direct zero-polling HTTP POST /spawn
    const spawnRes = await sendSpawnBuildCommand({
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        count: 1,
        pieces: [{ piece_id: 1, piece_data_index: 0, piece_data_name: "BuildingPieceData /Game/Mods/Test/DA.DA", x: 0, y: 0, z: 0, yaw: 0 }],
        items: [],
        actors: [],
      },
      mode: "in_front_of_player",
      ghost: false,
      forwardCm: 400,
      appDataRoot: appData,
      bridgeUrl: mockUrl,
    });
    assert.equal(spawnRes.ok, true);
    assert.equal(spawnRes.transport, "native_dll_http");
    assert.equal(spawnRes.total, 1);

    // Direct zero-polling HTTP POST /capture
    const capRes = await sendCaptureNearbyCommand({ radiusCm: 5000, appDataRoot: appData, bridgeUrl: mockUrl });
    assert.equal(capRes.ok, true);
    assert.equal(capRes.transport, "native_dll_http");
    assert.equal(capRes.count, 1);
    const loadedCap = readCapturedBuildJson(appData);
    assert.equal(loadedCap.data.count, 1);

    // Uninstall cleanly
    const unRes = uninstallUe4ssBridgeMod(path.join(fakeGame, "RSDragonwilds"));
    assert.equal(unRes.ok, true);
    assert.ok(!fs.existsSync(path.join(modsDir, "RSDWBuilderBridge")));
    const afterUninstallTxt = fs.readFileSync(path.join(modsDir, "mods.txt"), "utf8");
    assert.ok(!afterUninstallTxt.includes("RSDWBuilderBridge"));
  } finally {
    await new Promise((resolve) => mockBridge.close(resolve));
    fs.rmSync(fakeGame, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("preset library lists prepackaged starters, saves/edits/exports/imports .rsdwpreset.zip with cover & Nexus links", () => {
  const appData = makeTempDir("rsdw-presets-appdata-");
  const envPaths = { repoRoot };
  try {
    // 1. Prepackaged starter presets load cleanly
    const initial = listPresets({ envPaths, appDataRoot: appData });
    assert.ok(initial.length >= 3);
    assert.ok(initial.some((p) => p.id === "starter-brynmoor-cottage" && p.bundled && !p.is_modded));
    const loadedStarter = loadPresetBuild("starter-brynmoor-cottage", { envPaths, appDataRoot: appData });
    assert.equal(loadedStarter.buildJson.schema, "rsdwtools.buildings.v1");
    assert.ok(loadedStarter.buildJson.count >= 12);

    // 2. Nexus URL/ID parsing + kit link persistence
    assert.equal(parseNexusModId("1067"), 1067);
    assert.equal(parseNexusModId("https://www.nexusmods.com/runescapedragonwilds/mods/1067?tab=files"), 1067);
    saveKitNexusLink(
      "winterarmorywintumberkit",
      { modId: 1067, name: "J4S' Wintumber", author: "J4S", url: "https://www.nexusmods.com/runescapedragonwilds/mods/1067" },
      appData
    );
    assert.equal(getSavedKitNexusLinks(appData).winterarmorywintumberkit.modId, 1067);

    // 3. Save a modded preset with custom PNG cover, description, author, and Nexus link
    const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const saved = savePreset(
      {
        name: "Gingerbread Crypt Manor",
        author: "gh0sted5456",
        description: "Festive Wintumber cottage with a ghostly crypt terrace.",
        tags: ["Gingerbread", "Modded"],
        imageDataUrl: tinyPng,
        buildJson: {
          schema: "rsdwtools.buildings.v1",
          name: "Gingerbread Crypt Manor",
          count: 1,
          pieces: [
            {
              piece_id: 1,
              piece_data_index: 0,
              piece_data_name: "BuildingPieceData /Game/Mods/WinterArmory/Build/BUILDPIECE_Cookie.BUILDPIECE_Cookie",
              class_name: "BlueprintGeneratedClass /Game/Mods/WinterArmory/Build/BP_Cookie.BP_Cookie_C",
              x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1,
            },
          ],
          required_mods: [
            { kit_id: "winterarmorywintumberkit", kit_name: "Wintumber - Gingerbread Kit", ue_mount_roots: ["/Game/Mods/WinterArmory"], piece_count: 1 },
          ],
          items: [],
          actors: [],
        },
      },
      { envPaths, appDataRoot: appData }
    );
    assert.equal(saved.bundled, false);
    assert.equal(saved.is_modded, true);
    assert.equal(saved.author, "gh0sted5456");
    assert.equal(saved.cover_file, "preview.png");
    assert.equal(saved.required_mods[0].nexus_mod_id, 1067);
    assert.equal(saved.required_mods[0].nexus_url, "https://www.nexusmods.com/runescapedragonwilds/mods/1067");

    // 4. Export portable .rsdwpreset.zip and re-import into a clean AppData
    const zipPath = path.join(appData, "gingerbread.rsdwpreset.zip");
    const exp = exportPresetZip(saved.id, zipPath, { envPaths, appDataRoot: appData });
    assert.equal(exp.ok, true);
    assert.ok(fs.existsSync(zipPath));

    const appData2 = makeTempDir("rsdw-presets-import-");
    try {
      const imported = importPresetFile(zipPath, { envPaths, appDataRoot: appData2 });
      assert.equal(imported.name, "Gingerbread Crypt Manor");
      assert.equal(imported.author, "gh0sted5456");
      assert.equal(imported.cover_file, "preview.png");
      assert.equal(imported.required_mods[0].nexus_mod_id, 1067);
    } finally {
      fs.rmSync(appData2, { recursive: true, force: true });
    }

    // 5. Delete user preset cleanly
    const del = deletePreset(saved.id, { appDataRoot: appData });
    assert.equal(del.ok, true);
    assert.ok(!listPresets({ envPaths, appDataRoot: appData }).some((p) => p.id === saved.id));
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("optional RuneSchema building piece exporter generates mod.json, buildings registry, icon, meshes & cook_in_ue5.py", () => {
  const outRoot = makeTempDir("rsdw-runeschema-export-");
  try {
    const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const modDir = path.join(outRoot, "GingerbreadCastleMod");
    const res = writeRuneSchemaModExport({
      outputDir: modDir,
      modId: "GingerbreadCastleMod",
      modName: "Grand Gingerbread Castle",
      author: "gh0sted5456",
      collectionName: "Gingerbread Castles",
      pageIndex: 4,
      unlockByDefault: true,
      pieces: [
        {
          slug: "GrandCastle",
          displayName: "Grand Gingerbread Castle",
          collection: "Gingerbread Castles",
          glbBase64: Buffer.from("glTF_MOCK").toString("base64"),
          iconDataUrl: tinyPng,
          textures: [{ fileName: "T_Molasses.png", base64: tinyPng.split(",")[1] }],
        },
        {
          slug: "CornerTurret",
          displayName: "Gingerbread Corner Turret",
          collection: "Gingerbread Castles",
          glbBase64: Buffer.from("glTF_MOCK2").toString("base64"),
          iconDataUrl: tinyPng,
          textures: [{ fileName: "T_Molasses.png", base64: tinyPng.split(",")[1] }],
        },
      ],
    });
    assert.equal(res.ok, true);
    assert.equal(res.pieceCount, 2);
    assert.equal(res.textureCount, 1); // deduplicated across pieces!

    const modJson = JSON.parse(fs.readFileSync(path.join(modDir, "mod.json"), "utf8"));
    assert.equal(modJson.format, 1);
    assert.equal(modJson.id, "GingerbreadCastleMod");
    assert.equal(modJson.contentRoot, "/Game/Mods/GingerbreadCastleMod");

    const buildings = JSON.parse(fs.readFileSync(path.join(modDir, "buildings", "GingerbreadCastleMod.json"), "utf8"));
    assert.equal(Object.keys(buildings).length, 2);
    assert.ok(buildings.gingerbreadcastlemod_grandcastle.Asset.includes("/Game/Mods/GingerbreadCastleMod/Data/BUILDPIECE_GrandCastle"));
    assert.equal(buildings.gingerbreadcastlemod_grandcastle.Unlock, true);
    assert.equal(buildings.gingerbreadcastlemod_grandcastle.AddTo.Collection, "Gingerbread Castles");

    assert.ok(fs.existsSync(path.join(modDir, "registry.json")));
    assert.ok(fs.existsSync(path.join(modDir, "ue_source", "Meshes", "SM_GrandCastle.glb")));
    assert.ok(fs.existsSync(path.join(modDir, "ue_source", "Icons", "T_GrandCastle_Icon.png")));
    assert.ok(fs.existsSync(path.join(modDir, "ue_source", "Textures", "T_Molasses.png")));
    assert.ok(fs.existsSync(path.join(modDir, "ue_source", "cook_in_ue5.py")));
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("UE5 cooker detects configured Unreal Engine 5.6 directory and .uproject cleanly", () => {
  const fakeUe = makeTempDir("rsdw-ue5-detect-");
  try {
    const engineDir = path.join(fakeUe, "UE_5.6");
    const editorCmd = path.join(engineDir, "Engine", "Binaries", "Win64", "UnrealEditor-Cmd.exe");
    const uatBat = path.join(engineDir, "Engine", "Build", "BatchFiles", "RunUAT.bat");
    const uproj = path.join(fakeUe, "DragonwildsModTemplate", "RSDragonwilds.uproject");
    fs.mkdirSync(path.dirname(editorCmd), { recursive: true });
    fs.mkdirSync(path.dirname(uatBat), { recursive: true });
    fs.mkdirSync(path.dirname(uproj), { recursive: true });
    fs.writeFileSync(editorCmd, "MZ");
    fs.writeFileSync(uatBat, "@echo off\n");
    fs.writeFileSync(uproj, "{}\n");

    const valid = validateUe5EngineDir(engineDir);
    assert.ok(valid);
    assert.equal(valid.versionLabel, "UE_5.6");
    assert.ok(valid.uatBat.endsWith("RunUAT.bat"));

    const env = detectUe5Environments({ configuredEngineDir: engineDir, configuredProjectPath: uproj });
    assert.equal(env.selectedEngine?.engineDir, path.resolve(engineDir));
    assert.equal(env.selectedProject?.uprojectPath, path.resolve(uproj));
  } finally {
    fs.rmSync(fakeUe, { recursive: true, force: true });
  }
});

test("evaluateBridgeHealth classifies in_world, in_menu, bridge_missing, bridge_no_heartbeat, game_offline, and setup_needed accurately", () => {
  const installedStatus = {
    bundled: { version: "1.1.0" },
    targets: [{ ue4ssFound: true, installed: true, needsUpdate: false, platform: "WinGDK", modsDir: "D:\\Mods" }],
  };
  const outdatedStatus = {
    bundled: { version: "1.1.0" },
    targets: [{ ue4ssFound: true, installed: true, needsUpdate: true, platform: "WinGDK", modsDir: "D:\\Mods" }],
  };
  const missingBridgeStatus = {
    bundled: { version: "1.1.0" },
    targets: [{ ue4ssFound: true, installed: false, needsUpdate: false, platform: "Win64", modsDir: "C:\\Mods" }],
  };
  const noUe4ssStatus = { bundled: { version: "1.1.0" }, targets: [] };

  // 1. Live In-World
  const s1 = evaluateBridgeHealth({
    gameProcess: { running: true, processName: "RSDragonwilds-WinGDK-Shipping.exe", pid: 4242, platform: "WinGDK" },
    liveState: { online: true, inWorld: true, canSpawn: true, playerAgeSec: 1, player: { x: 100, y: 200, z: 300, mountedModRoots: ["Gingerbread"] } },
    installStatus: installedStatus,
  });
  assert.equal(s1.healthState, "in_world");
  assert.equal(s1.severity, "ok");
  assert.equal(s1.recommendedAction, "none");

  // 2. Game Running in Menu (heartbeat active, not in world)
  const s2 = evaluateBridgeHealth({
    gameProcess: { running: true, processName: "RSDragonwilds-Win64-Shipping.exe", pid: 1001, platform: "Win64" },
    liveState: { online: true, inWorld: false, canSpawn: false, player: null },
    installStatus: installedStatus,
  });
  assert.equal(s2.healthState, "in_menu");
  assert.equal(s2.severity, "warn");
  assert.equal(s2.recommendedAction, "none");

  // 3. Game Running, Bridge Missing
  const s3 = evaluateBridgeHealth({
    gameProcess: { running: true, processName: "RSDragonwilds-Win64-Shipping.exe", pid: 1002, platform: "Win64" },
    liveState: { online: false, inWorld: false, canSpawn: false, player: null },
    installStatus: missingBridgeStatus,
  });
  assert.equal(s3.healthState, "bridge_missing");
  assert.equal(s3.severity, "error");
  assert.equal(s3.recommendedAction, "install_bridge");

  // 4. Game Running, Bridge Installed, No Heartbeat
  const s4 = evaluateBridgeHealth({
    gameProcess: { running: true, processName: "RSDragonwilds-WinGDK-Shipping.exe", pid: 1003, platform: "WinGDK" },
    liveState: { online: false, inWorld: false, canSpawn: false, player: null },
    installStatus: installedStatus,
  });
  assert.equal(s4.healthState, "bridge_no_heartbeat");
  assert.equal(s4.severity, "warn");
  assert.equal(s4.recommendedAction, "restart_game");

  // 5. Game Offline + Bridge Ready vs Needs Update
  const s5 = evaluateBridgeHealth({
    gameProcess: { running: false, processName: "", pid: 0, platform: "" },
    liveState: { online: false, inWorld: false, canSpawn: false, player: null },
    installStatus: installedStatus,
  });
  assert.equal(s5.healthState, "game_offline");
  assert.equal(s5.severity, "muted");
  assert.equal(s5.recommendedAction, "none");

  const s5b = evaluateBridgeHealth({
    gameProcess: { running: false, processName: "", pid: 0, platform: "" },
    liveState: { online: false, inWorld: false, canSpawn: false, player: null },
    installStatus: outdatedStatus,
  });
  assert.equal(s5b.healthState, "setup_needed");
  assert.equal(s5b.severity, "warn");
  assert.equal(s5b.recommendedAction, "update_bridge");

  // 6. Setup Needed (No UE4SS found at all)
  const s6 = evaluateBridgeHealth({
    gameProcess: { running: false, processName: "", pid: 0, platform: "" },
    liveState: { online: false, inWorld: false, canSpawn: false, player: null },
    installStatus: noUe4ssStatus,
  });
  assert.equal(s6.healthState, "setup_needed");
  assert.equal(s6.recommendedAction, "detect_game");
});

test("getForkChangelog fetches releases & commits from GitHub fork, caches in AppData, and respects Strict Offline Mode", async () => {
  const appData = makeTempDir("rsdw-changelog-appdata-");
  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    if (String(url).includes("/releases")) {
      return {
        ok: true,
        async json() {
          return [
            {
              id: 1,
              tag_name: "v1.0.0",
              name: "Offline Studio v1.0.0",
              published_at: "2026-12-22T00:00:00Z",
              html_url: "https://github.com/gh0sted5456-us/RSDWBaseBuilder/releases/tag/v1.0.0",
              body: "- Glass UI overhaul\n- Live Bridge Health diagnostics",
            },
          ];
        },
      };
    }
    return {
      ok: true,
      async json() {
        return [
          {
            sha: "abc1234567890abcdef",
            html_url: "https://github.com/gh0sted5456-us/RSDWBaseBuilder/commit/abc1234",
            commit: {
              message: "Add frosted glass UI and live GitHub changelog\n\nIncludes offline caching.",
              author: { name: "gh0sted5456-us", date: "2026-12-22T18:00:00Z" },
            },
          },
        ];
      },
    };
  };

  try {
    // 1. Live fetch populates cache
    const live = await getForkChangelog({ appDataRoot: appData, offlineMode: false, fetchImpl: mockFetch });
    assert.equal(live.source, "live");
    assert.equal(live.releases.length, 1);
    assert.equal(live.releases[0].tag, "v1.0.0");
    assert.equal(live.commits.length, 1);
    assert.equal(live.commits[0].shortSha, "abc1234");
    assert.equal(fetchCalls, 2);

    // 2. Second call hits cache with zero extra fetches
    const cached = await getForkChangelog({ appDataRoot: appData, offlineMode: false, fetchImpl: mockFetch });
    assert.equal(cached.source, "cache");
    assert.equal(fetchCalls, 2);

    // 3. Strict Offline Mode serves cached changelog cleanly even on force refresh
    const offline = await getForkChangelog({ appDataRoot: appData, force: true, offlineMode: true, fetchImpl: mockFetch });
    assert.equal(offline.source, "offline-cache");
    assert.equal(offline.commits.length, 1);
    assert.equal(fetchCalls, 2);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("syncInstalledBridgeMods automatically replaces stale DLL hashes and legacy Lua bridges after app updates", () => {
  const fakeGame = makeTempDir("rsdw-bridge-autosync-");
  try {
    const gameRoot = path.join(fakeGame, "RSDragonwilds");
    const modsDir = path.join(gameRoot, "Binaries", "WinGDK", "ue4ss", "Mods");
    const bridgeDir = path.join(modsDir, "RSDWBuilderBridge");
    fs.mkdirSync(path.join(bridgeDir, "dlls"), { recursive: true });
    fs.mkdirSync(path.join(bridgeDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(modsDir, "mods.txt"), "RuneSchema : 1\r\nKeybinds : 1\r\n", "utf8");
    // Write a stale/older DLL binary + legacy polling script + matching version string
    fs.writeFileSync(path.join(bridgeDir, "dlls", "main.dll"), Buffer.from("OLD_STALE_DLL_BYTES"));
    fs.writeFileSync(path.join(bridgeDir, "scripts", "main.lua"), "-- stale polling script");
    fs.writeFileSync(path.join(bridgeDir, "enabled.txt"), "");
    fs.writeFileSync(path.join(bridgeDir, "bridge-meta.json"), JSON.stringify({ version: "2.0.0" }));

    const envPaths = { repoRoot };
    const installs = [{ gameRoot }];

    // Even with same version string, SHA-256 mismatch + legacy scripts must flag needsUpdate=true
    const statusBefore = getUe4ssBridgeInstallStatus(installs, envPaths);
    assert.equal(statusBefore.targets[0].needsUpdate, true);

    // Auto-sync replaces stale DLL with bundled binary and cleans scripts/
    const sync1 = syncInstalledBridgeMods({ installs, envPaths, installMissing: true });
    assert.equal(sync1.ok, true);
    assert.equal(sync1.updated.length, 1);
    assert.equal(fs.existsSync(path.join(bridgeDir, "scripts", "main.lua")), false);
    const bundledBytes = fs.readFileSync(path.join(repoRoot, "desktop", "resources", "ue4ss-mod", "RSDWBuilderBridge", "dlls", "main.dll"));
    const deployedBytes = fs.readFileSync(path.join(bridgeDir, "dlls", "main.dll"));
    assert.equal(deployedBytes.equals(bundledBytes), true);
    assert.ok(fs.readFileSync(path.join(modsDir, "mods.txt"), "utf8").includes("RSDWBuilderBridge : 1"));

    // Second run is a clean no-op (upToDate)
    const sync2 = syncInstalledBridgeMods({ installs, envPaths, installMissing: true });
    assert.equal(sync2.updated.length, 0);
    assert.equal(sync2.upToDate.length, 1);
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
  }
});

test("resolveKitSourceInGame finds live PakTrios across stale staging paths & version bumps, and Nexus linking writes ID.txt + updates version", async () => {
  const fakeGame = makeTempDir("rsdw-paktrio-sync-game-");
  const appData = makeTempDir("rsdw-paktrio-sync-appdata-");
  const modelStage = makeTempDir("rsdw-paktrio-model-");
  try {
    // Set up realistic game install with both ~mods PakTrio and RuneSchema mod + internal /paks
    const gameRoot = path.join(fakeGame, "RSDragonwilds");
    const paksDir = path.join(gameRoot, "Content", "Paks");
    const tildeModsDir = path.join(paksDir, "~mods");
    const rsModDir = path.join(gameRoot, "Binaries", "WinGDK", "ue4ss", "Mods", "RuneSchema", "mods", "WinterArmory");
    const rsPaksDir = path.join(rsModDir, "paks");
    fs.mkdirSync(tildeModsDir, { recursive: true });
    fs.mkdirSync(rsPaksDir, { recursive: true });

    // Base game pak
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-WinGDK.pak"), "BASE");
    // Version-bumped PakTrio in ~mods (kit originally imported v1.0, now game has v2.3!)
    for (const ext of [".pak", ".utoc", ".ucas"]) {
      fs.writeFileSync(path.join(tildeModsDir, `GhostlyCastle_v2.3_P${ext}`), `GHOST_${ext}`);
    }
    // RuneSchema mod with internal PakTrio
    fs.writeFileSync(
      path.join(rsModDir, "mod.json"),
      JSON.stringify({ id: "WinterArmory", name: "Wintumber - Gingerbread Kit", version: "0.14.0", author: "J4S" }),
      "utf8"
    );
    for (const ext of [".pak", ".utoc", ".ucas"]) {
      fs.writeFileSync(path.join(rsPaksDir, `WinterArmory_P${ext}`), `WIN_${ext}`);
    }

    const install = inspectGameInstall(gameRoot);
    assert.ok(install);
    assert.ok(install.pakTrios.length >= 2);

    // 1. Kit whose old source_path pointed to a deleted staging/pak-group-* folder still resolves to live ~mods PakTrio!
    const resolvedGhost = resolveKitSourceInGame(
      {
        kit_id: "ghostlycastle",
        kit_name: "Ghostly Castle",
        source_path: path.join(appData, "staging", "pak-group-123456"),
        pak_stem: "GhostlyCastle_v1.0_P",
      },
      [install]
    );
    assert.ok(resolvedGhost && resolvedGhost.found);
    assert.ok(resolvedGhost.inputPath.endsWith("GhostlyCastle_v2.3_P.utoc"));
    assert.equal(resolvedGhost.trio.isCompleteTrio, true);

    // 2. Import a real kit into AppData, link it to a Nexus mod, verify ID.txt is written in BOTH AppData + game mod dir & version updates!
    fs.writeFileSync(path.join(modelStage, "GingerWall.obj"), "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "utf8");
    const imp = await importModSource({
      inputPath: modelStage,
      kitId: "winterarmory",
      kitName: "Wintumber - Gingerbread Kit",
      version: "0.14.0",
      appDataRoot: appData,
    });
    assert.equal(imp.applied, true);

    const resolvedWinter = resolveKitSourceInGame(imp.kit, [install]);
    assert.ok(resolvedWinter && resolvedWinter.found);
    assert.equal(path.resolve(resolvedWinter.modDir), path.resolve(rsModDir));

    const nxMod = {
      modId: 1067,
      name: "J4S' Wintumber",
      author: "J4S",
      version: "0.15.2",
      url: "https://www.nexusmods.com/runescapedragonwilds/mods/1067",
    };
    saveKitNexusLink("winterarmory", nxMod, appData);
    const metaSync = applyKitNexusMetadata("winterarmory", nxMod, {
      appDataRoot: appData,
      gameModDir: resolvedWinter.modDir,
    });
    assert.equal(metaSync.versionUpdated, true);
    assert.equal(metaSync.previousVersion, "0.14.0");
    assert.equal(metaSync.version, "0.15.2");
    assert.equal(metaSync.idTxtPaths.length, 2);

    // Verify ID.txt content in both AppData kit folder and RuneSchema game mod folder
    const appDataKitDir = path.join(appData, "mods", "winterarmory");
    assert.equal(readNexusIdFromDir(appDataKitDir), 1067);
    assert.equal(readNexusIdFromDir(rsModDir), 1067);

    // Verify listInstalledKits() & registry.json reflect the new Nexus version 0.15.2
    const kitsAfter = listInstalledKits(appData);
    const winterAfter = kitsAfter.find((k) => k.kit_id === "winterarmory");
    assert.equal(winterAfter.version, "0.15.2");
    assert.equal(winterAfter.nexus_mod_id, 1067);

    // 3. Re-scanning game install picks up ID.txt on the RuneSchema mod and resolves by nexus_id_txt!
    const install2 = inspectGameInstall(gameRoot);
    const rsFound = install2.runeSchemaMods.find((m) => m.name === "WinterArmory");
    assert.equal(rsFound.nexusModId, 1067);
    const resolvedById = resolveKitSourceInGame(
      { kit_id: "renamed-custom-kit", kit_name: "Totally Different Name", nexus_mod_id: 1067 },
      [install2]
    );
    assert.ok(resolvedById && resolvedById.found);
    assert.equal(resolvedById.strategy, "nexus_id_txt");
    assert.equal(path.resolve(resolvedById.modDir), path.resolve(rsModDir));
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(modelStage, { recursive: true, force: true });
  }
});

test("drop-in .rsdwbuilder.zip loads directly from game & AppData folders with zero importing and serves assets over /mods-zip/", async () => {
  const AdmZip = require("adm-zip");
  const fakeGame = makeTempDir("rsdw-dropin-game-");
  const appData = makeTempDir("rsdw-dropin-appdata-");
  try {
    // 1. Create a fake game install with a RuneSchema mod shipping a drop-in rsdwbuilder.zip (manifest + GLB + PNG + ID.txt)
    const gameRoot = path.join(fakeGame, "RSDragonwilds");
    const paksDir = path.join(gameRoot, "Content", "Paks");
    const rsModDir = path.join(gameRoot, "Binaries", "WinGDK", "ue4ss", "Mods", "RuneSchema", "mods", "ElvenSpire");
    fs.mkdirSync(paksDir, { recursive: true });
    fs.mkdirSync(rsModDir, { recursive: true });
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-WinGDK.pak"), "BASE");
    fs.writeFileSync(path.join(rsModDir, "mod.json"), JSON.stringify({ id: "ElvenSpire", name: "Elven Spire Kit", version: "2.1.0", author: "ModderX" }));

    const manifestZip = new AdmZip();
    manifestZip.addFile(
      "rsdw-kit.json",
      Buffer.from(
        JSON.stringify({
          kit_id: "elvenspire",
          kit_name: "Elven Spire Kit",
          version: "2.1.0",
          author: "ModderX",
          pieces: [
            {
              piece_key: "elven_arch",
              asset_kind: "building_piece",
              asset_stem: "BUILDPIECE_ElvenArch",
              display_name: "Elven Marble Arch",
              catalog_path: "Building Pieces/Modded/Elven Spire Kit/Arches",
              icon_rel_path: "icons/elven_arch.png",
              components: [{ name: "primary", gltf_path: "meshes/SM_ElvenArch.glb", format: "glb" }],
              export: {
                bp_class: "BP_ElvenArch_C",
                class_name: "BlueprintGeneratedClass /Game/Mods/ElvenSpire/BP_ElvenArch.BP_ElvenArch_C",
                piece_data_name: "BuildingPieceData /Game/Mods/ElvenSpire/BUILDPIECE_ElvenArch.BUILDPIECE_ElvenArch",
                piece_data_index: 0,
              },
              snap_data: { piece_tag: "Building.Wall", plugs: [{ piece_tag: "Building.Wall", plug_tag: "Base", pos: [0, 0, 0], rot: [0, 0, 0, 1] }] },
            },
          ],
        }),
        "utf8"
      )
    );
    const glbBytes = Buffer.from("glTF_DROPIN_BINARY_TEST");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    manifestZip.addFile("meshes/SM_ElvenArch.glb", glbBytes);
    manifestZip.addFile("icons/elven_arch.png", pngBytes);
    manifestZip.addFile("ID.txt", Buffer.from("4242\n", "utf8"));
    manifestZip.writeZip(path.join(rsModDir, "rsdwbuilder.zip"));

    // 2. Also create a zero-config drop-in .rsdwbuilder.zip (NO manifest, just raw .obj!) inside AppData/mods/
    const appDataPaths = ensureAppDataDirs(appData);
    saveConfig({ gameInstallPath: gameRoot }, appData);
    const rawZip = new AdmZip();
    rawZip.addFile("TowerBell.obj", Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "utf8"));
    rawZip.writeZip(path.join(appDataPaths.modsDir, "BellPack.rsdwbuilder.zip"));

    // 3. Boot offline-server and confirm BOTH drop-in zips mount directly over HTTP with ZERO extraction!
    const srv = createOfflineServer({ websiteDir, appDataRoot: appData, includeGameZipScan: true });
    const info = await srv.start();
    try {
      const catRes = await fetch(`${info.url}/api/mods/catalog`);
      assert.equal(catRes.status, 200);
      const cat = await catRes.json();

      const elvenKit = cat.kits.find((k) => k.kit_id === "elvenspire");
      const bellKit = cat.kits.find((k) => k.kit_id === "bellpack");
      assert.ok(elvenKit && elvenKit.is_dropin_zip === true);
      assert.equal(elvenKit.version, "2.1.0");
      assert.equal(elvenKit.nexus_mod_id, 4242);
      assert.ok(bellKit && bellKit.is_dropin_zip === true);
      assert.equal(bellKit.piece_count, 1);

      const archTarget = cat.targets.find((t) => t.asset_stem === "BUILDPIECE_ElvenArch");
      assert.ok(archTarget);
      assert.equal(archTarget.components[0].mod_url, "/mods-zip/elvenspire/meshes/SM_ElvenArch.glb");
      assert.equal(archTarget.mod_icon_url, "/mods-zip/elvenspire/icons/elven_arch.png");
      assert.equal(archTarget.mod_nexus_id, 4242);
      assert.ok(cat.snaps[archTarget.snap_class]);

      // Fetch the GLB directly out of the .rsdwbuilder.zip over HTTP!
      const glbRes = await fetch(`${info.url}${archTarget.components[0].mod_url}`);
      assert.equal(glbRes.status, 200);
      assert.equal(glbRes.headers.get("content-type"), "model/gltf-binary");
      const fetchedGlb = Buffer.from(await glbRes.arrayBuffer());
      assert.equal(fetchedGlb.equals(glbBytes), true);

      // Disable the drop-in zip without modifying the modder's zip file
      setDropInZipEnabled("elvenspire", false, appData);
      const catAfter = await (await fetch(`${info.url}/api/mods/catalog`)).json();
      assert.equal(catAfter.kits.find((k) => k.kit_id === "elvenspire")?.enabled, false);
      assert.equal(catAfter.targets.some((t) => t.mod_kit_id === "elvenspire"), false);
      assert.equal(catAfter.targets.some((t) => t.mod_kit_id === "bellpack"), true);
    } finally {
      await srv.stop();
    }
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("offline World Map serves Ashenfall, valid GLB map tiles, and auto-discovered modded regions (.regions.jsonc & gate-entry.json)", async () => {
  const fakeGame = makeTempDir("rsdw-worldmap-game-");
  const appData = makeTempDir("rsdw-worldmap-appdata-");
  try {
    // Strip JSONC comments cleanly
    const stripped = stripJsoncComments('{\n // comment\n "Title": "Frost Vale", /* block */\n "Min": [1, 2,],\n}');
    assert.equal(JSON.parse(stripped).Title, "Frost Vale");

    // Create a fake game install with RuneSchema modded regions (.regions.jsonc + gate-entry.json)
    const gameRoot = path.join(fakeGame, "RSDragonwilds");
    const paksDir = path.join(gameRoot, "Content", "Paks");
    const rsMods = path.join(gameRoot, "Binaries", "Win64", "ue4ss", "Mods", "RuneSchema", "mods");
    fs.mkdirSync(paksDir, { recursive: true });
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-Windows.pak"), Buffer.from("PAK"));

    // Modded region #1: .regions.jsonc + map PNG
    const frostDir = path.join(rsMods, "FrostVale");
    fs.mkdirSync(path.join(frostDir, "regions"), { recursive: true });
    fs.mkdirSync(path.join(frostDir, "map"), { recursive: true });
    fs.writeFileSync(path.join(frostDir, "mod.json"), JSON.stringify({ id: "FrostVale", name: "Frost Vale", author: "Tester", version: "1.0.0" }));
    const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    fs.writeFileSync(path.join(frostDir, "map", "FrostVale.png"), tinyPng);
    fs.writeFileSync(
      path.join(frostDir, "regions", "FrostVale.regions.jsonc"),
      `{\n  // Modded winter region\n  "FrostVale": {\n    "Title": "Frost Vale",\n    "Group": "Frost Vale",\n    "Min": [900000, -1200000],\n    "Max": [960000, -1140000],\n    "MinZ": -5000,\n    "MaxZ": 15000,\n    "LandingLocation": [930000, -1170000, 200],\n    "Image": "RuneSchema/mods/FrostVale/map/FrostVale.png",\n    "Polygon": [[910000, -1190000], [950000, -1190000], [950000, -1150000]]\n  }\n}\n`
    );

    // Modded region #2: AstralGate realm via gate-entry.json only
    const gateDir = path.join(rsMods, "SkyIsles");
    fs.mkdirSync(gateDir, { recursive: true });
    fs.writeFileSync(path.join(gateDir, "mod.json"), JSON.stringify({ id: "SkyIsles", name: "Sky Isles", author: "Tester" }));
    fs.writeFileSync(
      path.join(gateDir, "gate-entry.json"),
      JSON.stringify({
        id: "SkyArchipelago",
        origin: [1500000, -2100000, 0],
        arrival: { world: [1501000, -2102000, 450] },
        address: "ABCDEFGH",
        realmTableRow: { "/Game/DT": { SkyArchipelago: { DevComment: "v1|The Sky Isles|/Game/L_Sky" } } },
      })
    );

    ensureAppDataDirs(appData);
    saveConfig({ gameInstallPath: gameRoot }, appData);

    // Validate GLB builder produces a real glTF 2.0 binary header
    const glbSample = buildMapTileGlb({ minCm: [0, 0], maxCm: [10000, 10000], yCm: 0, imageBytes: tinyPng, mimeType: "image/png" });
    assert.equal(glbSample.readUInt32LE(0), 0x46546c67); // "glTF"
    assert.equal(glbSample.readUInt32LE(4), 2);

    const srv = createOfflineServer({ websiteDir, appDataRoot: appData, includeGameZipScan: false });
    const info = await srv.start();
    try {
      const idxRes = await fetch(`${info.url}/api/world-map/WorldIndex.json`);
      assert.equal(idxRes.status, 200);
      const idx = await idxRes.json();
      assert.equal(idx.schema, "RSDW.WorldIndex.v1");
      assert.equal(idx.default_area, "Ashenfall");
      assert.ok(idx.sections.some((s) => s.id === "bramblemead-valley"));
      assert.ok(idx.sections.some((s) => s.id === "mod-frostvale" && s.is_modded === true));
      assert.ok(idx.sections.some((s) => s.id === "mod-skyarchipelago" && s.gate_address === "ABCDEFGH"));

      const sharedRes = await fetch(`${info.url}/api/world-map/WorldShared.json`);
      assert.equal(sharedRes.status, 200);
      const shared = await sharedRes.json();
      assert.equal(shared.schema, "RSDW.WorldShared.v1");
      assert.equal(shared.version, idx.version);

      const tileRes = await fetch(`${info.url}/api/world-map/tiles/mod-frostvale.glb`);
      assert.equal(tileRes.status, 200);
      assert.equal(tileRes.headers.get("content-type"), "model/gltf-binary");
      const tileBuf = Buffer.from(await tileRes.arrayBuffer());
      assert.equal(tileBuf.readUInt32LE(0), 0x46546c67);

      const secRes = await fetch(`${info.url}/api/world-map/sections/mod-frostvale.json`);
      assert.equal(secRes.status, 200);
      const sec = await secRes.json();
      assert.equal(sec.terrain[0].path, "tiles/mod-frostvale.glb");
    } finally {
      await srv.stop();
    }

    // 4. Verify world.json heightmap cartography renderer produces a valid PNG + subregions cache
    const wjPath = path.join(gateDir, "world.json");
    const hw = 16, hh = 16;
    const hArr = new Int16Array(hw * hh);
    for (let y = 0; y < hh; y++) {
      for (let x = 0; x < hw; x++) {
        const dist = Math.hypot(x - 8, y - 8);
        hArr[y * hw + x] = dist < 5 ? 1200 : -9000;
      }
    }
    fs.writeFileSync(
      wjPath,
      JSON.stringify({
        title: "Sky Isles",
        slot: { x: 1500000, y: -2100000, z: 0 },
        water: [{ id: "OffshoreSea", level: -7000 }],
        terrain: {
          ops: [
            {
              op: "heightStamp",
              at: [-8000, -8000],
              step: [1000, 1000],
              width: hw,
              height: hh,
              data: Buffer.from(hArr.buffer).toString("base64"),
            },
          ],
        },
        editor: {
          isleRegions: {
            areas: [
              {
                name: "Cloud Peak",
                color: "#f08b5b",
                centreCm: [0, 0],
                labelCm: [0, 0],
                sizeM: [100, 100],
                polygons: [[[[-3000, -3000], [3000, -3000], [3000, 3000], [-3000, 3000]]]],
              },
            ],
          },
        },
      })
    );
    const rendered = ensureWorldJsonMapArtifacts({ worldJsonPath: wjPath, modKey: "skyisles", appDataRoot: appData });
    assert.ok(rendered && fs.existsSync(rendered.imagePath));
    const pngHdr = fs.readFileSync(rendered.imagePath).subarray(0, 8);
    assert.deepEqual([...pngHdr], [137, 80, 78, 71, 13, 10, 26, 10]); // valid PNG signature
    assert.equal(rendered.subregions.length, 1);
    assert.equal(rendered.subregions[0].name, "Cloud Peak");
    assert.equal(rendered.subregions[0].loc[2], 1200);
    assert.ok(rendered.heightmapPath && fs.existsSync(rendered.heightmapPath));
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("true 3D heightmap binary reader and displaced terrain GLB generator produce valid 3D relief meshes", () => {
  const tmpDir = makeTempDir("rsdw-hmap-glb-");
  try {
    const gw = 33, gh = 33;
    const hmapFile = path.join(tmpDir, "test_terrain.hmap.bin");
    const buf = Buffer.alloc(24 + gw * gh * 2);
    buf.write("HMAP", 0, "ascii");
    buf.writeUInt16LE(gw, 4);
    buf.writeUInt16LE(gh, 6);
    buf.writeFloatLE(0, 8);
    buf.writeFloatLE(0, 12);
    buf.writeFloatLE(32000, 16);
    buf.writeFloatLE(32000, 20);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const d = Math.hypot(x - 16, y - 16);
        const cm = d < 10 ? Math.round(4500 * Math.cos((d / 10) * (Math.PI / 2))) : -12000;
        buf.writeInt16LE(cm, 24 + (y * gw + x) * 2);
      }
    }
    fs.writeFileSync(hmapFile, buf);

    const hmap = readHmapBinary(hmapFile);
    assert.ok(hmap);
    assert.equal(hmap.width, gw);
    assert.equal(hmap.height, gh);
    assert.equal(hmap.heights[16 * gw + 16], 4500);

    const glb = buildHeightmapTerrainGlb({
      hmap,
      name: "TestPeak_3D",
      targetGrid: 33,
      minClampCm: -7500,
    });
    assert.equal(glb.readUInt32LE(0), 0x46546c67); // glTF magic
    assert.equal(glb.readUInt32LE(4), 2);
    const jsonLen = glb.readUInt32LE(12);
    const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf8"));
    assert.equal(gltf.asset.generator, "RSDWBaseBuilder-TrueHeightmap");
    const posAcc = gltf.accessors[0];
    assert.equal(posAcc.count, 33 * 33);
    assert.equal(posAcc.min[1], -75); // clamped cleanly at -7500 cm (-75 m)
    assert.equal(posAcc.max[1], 45); // peak at +4500 cm (+45 m)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("World Save (.sav) SPUD binary reader, cluster grouper, implanter, and World Edit Mode surgical removal", () => {
  const tmpDir = makeTempDir("rsdw-world-save-");
  const appData = makeTempDir("rsdw-world-save-appdata-");
  try {
    // Seed a mini persistence-map.json in temp AppData
    const wmDir = path.join(appData, "world-map");
    fs.mkdirSync(wmDir, { recursive: true });
    fs.writeFileSync(
      path.join(wmDir, "persistence-map.json"),
      JSON.stringify({
        schema: "RSDWBaseBuilder.PersistenceMap.v1",
        count: 2,
        byPersistenceId: {
          PID_FOUNDATION_000001: {
            persistence_id: "PID_FOUNDATION_000001",
            stem: "BUILDPIECE_DA_SquareFoundation",
            display_name: "Square Foundation",
            piece_data_name: "BuildingPieceData /Game/BaseBuilding/BUILDPIECE_DA_SquareFoundation.BUILDPIECE_DA_SquareFoundation",
            bp_class: "BP_SquareFoundation_C",
          },
          PID_WALL_000000000002: {
            persistence_id: "PID_WALL_000000000002",
            stem: "BUILDPIECE_DA_Wall",
            display_name: "Wood Wall",
            piece_data_name: "BuildingPieceData /Game/BaseBuilding/BUILDPIECE_DA_Wall.BUILDPIECE_DA_Wall",
            bp_class: "BP_Wall_C",
          },
        },
        byStem: {
          BUILDPIECE_DA_SquareFoundation: "PID_FOUNDATION_000001",
          BUILDPIECE_DA_Wall: "PID_WALL_000000000002",
        },
        byBpClass: {
          BP_SquareFoundation_C: "PID_FOUNDATION_000001",
          BP_Wall_C: "PID_WALL_000000000002",
        },
      })
    );

    // Helper to synthesize a byte-accurate SPUD .sav container with GlobalBuildingManager -> CUST -> Pces
    function chunk(tag, payload) {
      const hdr = Buffer.alloc(8);
      hdr.write(tag, 0, 4, "ascii");
      hdr.writeUInt32LE(payload.length, 4);
      return Buffer.concat([hdr, payload]);
    }
    function ueStr(s) {
      const b = Buffer.from(s, "utf8");
      const out = Buffer.alloc(4 + b.length + 1);
      out.writeInt32LE(b.length + 1, 0);
      b.copy(out, 4);
      return out;
    }

    const rec1 = serializePcesRecord({
      pieceId: 1,
      persistenceId: "PID_FOUNDATION_000001",
      x: 10000,
      y: 20000,
      z: -3100,
      yaw: 90,
      stability: 3000,
      health: 1.0,
      completed: true,
      neighbors: [2],
    });
    const rec2 = serializePcesRecord({
      pieceId: 2,
      persistenceId: "PID_WALL_000000000002",
      x: 10150,
      y: 20000,
      z: -2950,
      yaw: 90,
      stability: 2800,
      health: 1.0,
      completed: true,
      neighbors: [1],
    });
    const pcesChunk = chunk("Pces", Buffer.concat([rec1, rec2]));
    const custInner = Buffer.concat([Buffer.from([0]), pcesChunk]);
    const custInnerLen = Buffer.alloc(4);
    custInnerLen.writeUInt32LE(custInner.length, 0);
    const custChunk = chunk("CUST", Buffer.concat([custInnerLen, custInner]));
    const propChunk = chunk("PROP", Buffer.alloc(13));
    const latsChunk = chunk("LATS", Buffer.concat([ueStr("GlobalBuildingManager"), propChunk, custChunk]));
    const metaChunk = chunk("META", Buffer.alloc(16));
    const levlChunk = chunk("LEVL", Buffer.concat([ueStr("L_World"), metaChunk, latsChunk]));
    const lvlsChunk = chunk("LVLS", levlChunk);
    const saveBuf = chunk("SAVE", Buffer.concat([chunk("INFO", Buffer.alloc(8)), lvlsChunk]));

    const savPath = path.join(tmpDir, "SyntheticWorld.sav");
    fs.writeFileSync(savPath, saveBuf);

    // 1. Read & verify cluster grouping
    const read1 = readWorldSaveBuildings(savPath, { appDataRoot: appData });
    assert.equal(read1.pieceCount, 2);
    assert.equal(read1.resolvedCount, 2);
    assert.equal(read1.clusters.length, 1);
    assert.equal(read1.clusters[0].pieceCount, 2);
    assert.equal(read1.pieces[0].save_piece_id, 1);

    // 2. Implant a second distant base (append mode) with backup!
    const impAppend = implantBuildIntoWorldSave({
      savPath,
      appDataRoot: appData,
      mode: "append",
      offsetCm: { x: 50000, y: 50000, z: 0 },
      backup: true,
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        pieces: [
          {
            piece_data_name: "BuildingPieceData /Game/BaseBuilding/BUILDPIECE_DA_SquareFoundation.BUILDPIECE_DA_SquareFoundation",
            x: 0,
            y: 0,
            z: 500,
            yaw: 45,
          },
        ],
      },
    });
    assert.equal(impAppend.implantedCount, 1);
    assert.equal(impAppend.totalPieceCount, 3);
    assert.ok(impAppend.backupPath && fs.existsSync(impAppend.backupPath));

    const read2 = readWorldSaveBuildings(savPath, { appDataRoot: appData });
    assert.equal(read2.pieceCount, 3);
    assert.equal(read2.clusters.length, 2); // 2 distinct spatial bases!

    // 3. World Edit Mode: surgically remove PieceID 1 and verify PieceID 2's dangling neighbor [1] was cleaned!
    const remRes = removeBuildingsFromWorldSave({
      savPath,
      pieceIds: [1],
      backup: true,
    });
    assert.equal(remRes.removedCount, 1);
    assert.equal(remRes.remainingPieceCount, 2);
    assert.ok(remRes.backupPath && fs.existsSync(remRes.backupPath));

    const rawAfterRem = fs.readFileSync(savPath);
    const locAfterRem = locateSpudPcesChunk(rawAfterRem);
    const parsedAfterRem = parsePcesRecords(rawAfterRem, locAfterRem.pcesDataStart, locAfterRem.pcesDataEnd);
    assert.equal(parsedAfterRem.pieces.length, 2);
    const remainingWall = parsedAfterRem.pieces.find((p) => p.pieceId === 2);
    assert.ok(remainingWall);
    assert.deepEqual(remainingWall.neighbors, []); // dangling neighbor 1 cleanly scrubbed!

    // 4. Replace mode replaces all world buildings cleanly
    const impReplace = implantBuildIntoWorldSave({
      savPath,
      appDataRoot: appData,
      mode: "replace",
      backup: false,
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        pieces: [
          { bp_class: "BP_Wall_C", x: 123, y: 456, z: 789, yaw: 180 },
        ],
      },
    });
    assert.equal(impReplace.totalPieceCount, 1);
    assert.equal(impReplace.newMaxPieceId, 1);
    const read3 = readWorldSaveBuildings(savPath, { appDataRoot: appData });
    assert.equal(read3.pieceCount, 1);
    assert.equal(read3.pieces[0].x, 123);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("Prop Builder .usmap schema loader and RuneSchema building piece ZIP packager", async () => {
  const outRoot = makeTempDir("rsdw-prop-builder-test-");
  try {
    const schema = await loadUsmapBuildingSchema({ cacheDir: outRoot });
    assert.equal(schema.ok, true);
    assert.ok(schema.buildingPieceFields.some((f) => f.name === "DisplayName"));
    assert.ok(schema.buildingPieceFields.some((f) => f.name === "Category"));
    assert.ok(schema.buildingPieceFields.some((f) => f.name === "RepresentationCategory"));
    assert.ok(schema.representationOptions.includes("IndividuallyReplicatedAndPersistedActor"));
    assert.ok(schema.runeSchemaPages.length >= 5);

    const modDir = path.join(outRoot, "RunePedestalMod");
    const res = writeRuneSchemaModExport({
      outputDir: modDir,
      modId: "RunePedestalMod",
      modName: "Rune Pedestal Mod",
      author: "TestMaker",
      version: "1.2.0",
      pageIndex: 3,
      collectionName: "Decorations",
      unlockByDefault: true,
      pieces: [
        {
          slug: "RunePedestal",
          displayName: "Rune Pedestal",
          collection: "Decorations",
          pageIndex: 3,
          unlockByDefault: true,
          glbBase64: Buffer.from("glTF-prop-test").toString("base64"),
          iconDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
          buildingPieceData: {
            DisplayName: "Rune Pedestal",
            Description: "Custom sculpted rune pedestal",
            Category: "Building.Category.Decorations",
            ConstructionXPOnBuild: 25,
            RepresentationCategory: "Lightweight",
            bShouldBeVisibleFromFarAway: true,
          },
        },
      ],
    });
    assert.equal(res.ok, true);
    const bpdJson = JSON.parse(fs.readFileSync(path.join(modDir, "ue_source", "Data", "BUILDPIECE_RunePedestal.json"), "utf8"));
    assert.equal(bpdJson.properties.DisplayName, "Rune Pedestal");
    assert.equal(bpdJson.properties.ConstructionXPOnBuild, 25);
    assert.equal(bpdJson.properties.RepresentationCategory, "Lightweight");

    const zipPath = path.join(outRoot, "RunePedestalMod_RuneSchema.zip");
    const zipRes = packageRuneSchemaModZip({ modDir, zipPath, modId: "RunePedestalMod" });
    assert.equal(zipRes.ok, true);
    assert.ok(fs.existsSync(zipPath) && zipRes.bytes > 100);
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("RuneSchema exporter supports crafting stations, processing stations, recipes, and standalone interface-inheriting station alt looks (no $Clone)", async () => {
  const outRoot = makeTempDir("rsdw-stations-reskin-test-");
  try {
    const schema = await loadUsmapBuildingSchema({ cacheDir: outRoot, websiteDir });
    assert.ok(schema.vanillaStations.length >= 15, `Expected 15+ vanilla stations from index, got ${schema.vanillaStations.length}`);
    const furnace = schema.vanillaStations.find((s) => /Furnace/i.test(s.name));
    const blacksmith = schema.vanillaStations.find((s) => /Blacksmith/i.test(s.name));
    assert.ok(furnace && furnace.kind === "processing");
    assert.ok(blacksmith && blacksmith.kind === "crafting");

    const modDir = path.join(outRoot, "ArcaneStationsMod");
    const glbB64 = Buffer.from("glTF-station-test").toString("base64");
    const iconUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    const res = writeRuneSchemaModExport({
      outputDir: modDir,
      modId: "ArcaneStationsMod",
      modName: "Arcane Stations Pack",
      author: "StationSmith",
      version: "1.0.0",
      pageIndex: 1,
      collectionName: "Arcane Workshop",
      pieces: [
        {
          slug: "ArcaneWorkbench",
          pieceMode: "crafting_station",
          displayName: "Arcane Workbench",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            baseStationAsset: blacksmith.assetPath,
            baseStationBpAsset: blacksmith.bpAssetPath,
            haveRepairOption: true,
            haveMasterworkOption: true,
            placementProfile: "PropProfile",
            shelterInteraction: "InteractInShelterOnly",
          },
          recipes: [
            {
              name: "ArcaneIngot",
              category: "Arcane",
              inputs: [{ itemPath: "/Game/Gameplay/Items/Resources/Metal/ITEM_Resources_IronBar.ITEM_Resources_IronBar", count: 2 }],
              outputs: [{ itemPath: "/Game/Gameplay/Items/Resources/Rune/ITEM_Resources_RuneEssence.ITEM_Resources_RuneEssence", count: 1 }],
            },
          ],
        },
        {
          slug: "DragonfireSmelter",
          pieceMode: "processing_station",
          displayName: "Dragonfire Smelter",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            baseStationAsset: furnace.assetPath,
            baseStationBpAsset: furnace.bpAssetPath,
            isProcessing: true,
            processingRate: 2.5,
            maxResourceSlots: 8,
            maxFuelSlots: 4,
            autoStartProcess: true,
            ignitesBurning: true,
            fuelMode: "Append",
            acceptedFuels: ["/Game/Gameplay/Items/Resources/Fuel/ITEM_Resources_Charcoal.ITEM_Resources_Charcoal"],
          },
        },
        {
          slug: "GildedFurnaceSkin",
          pieceMode: "station_reskin",
          displayName: "Gilded Royal Furnace",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            baseStationAsset: furnace.assetPath,
            baseStationBpAsset: furnace.bpAssetPath,
            overrideNames: true,
            interactName: "Use Gilded Furnace",
            isProcessing: true,
            processingRate: 1.5,
          },
          buildingPieceData: {
            DisplayName: "Gilded Royal Furnace",
            Description: "Ornate golden alternative look for the Furnace.",
            Requirements: [{ itemPath: "/Game/Gameplay/Items/Resources/Stone/ITEM_Resources_Stone.ITEM_Resources_Stone", amount: 8 }],
          },
        },
      ],
    });

    assert.equal(res.ok, true);
    assert.equal(res.pieceCount, 3);
    assert.equal(res.recipeCount, 1);

    const buildings = JSON.parse(fs.readFileSync(path.join(modDir, "buildings", "ArcaneStationsMod.json"), "utf8"));
    // 1. Crafting Station -> standalone Asset + Shelter Override
    const craftEntry = buildings.arcanestationsmod_arcaneworkbench;
    assert.ok(craftEntry.Asset.includes("BUILDPIECE_ArcaneWorkbench"));
    assert.equal(craftEntry.Overrides.Shelter.InteractionRequirements, "InteractInShelterOnly");

    // 2. Processing Station -> standalone Asset + Overrides.Processing
    const procEntry = buildings.arcanestationsmod_dragonfiresmelter;
    assert.ok(procEntry.Asset.includes("BUILDPIECE_DragonfireSmelter"));
    assert.equal(procEntry.Overrides.Processing.Rate, 2.5);
    assert.equal(procEntry.Overrides.Processing.MaxResourceSlots, 8);
    assert.equal(procEntry.Overrides.Processing.AutoStartProcess, true);
    assert.equal(procEntry.Overrides.Processing.AcceptedFuels.Mode, "Append");

    // 3. Station Alt Look -> New standalone BuildingPieceData Asset (NO $Clone!) calling target station interface via parentBpAssetPath
    const skinEntry = buildings.arcanestationsmod_gildedfurnaceskin;
    assert.equal(skinEntry.$Clone, undefined);
    assert.ok(skinEntry.Asset.includes("BUILDPIECE_GildedFurnaceSkin"));
    assert.equal(skinEntry.Overrides.Names.Interact, "Use Gilded Furnace");
    assert.equal(skinEntry.Requirements[0].Amount, 8);
    const skinData = JSON.parse(fs.readFileSync(path.join(modDir, "ue_source", "Data", "BUILDPIECE_GildedFurnaceSkin.json"), "utf8"));
    assert.equal(skinData.parentBpAssetPath, furnace.bpAssetPath.split(".")[0]);
    assert.ok(skinData.actorPath.includes("BP_GildedFurnaceSkin.BP_GildedFurnaceSkin_C"));

    // 4. Custom recipes file generated cleanly
    const recipes = JSON.parse(fs.readFileSync(path.join(modDir, "recipes", "ArcaneStationsMod.json"), "utf8"));
    assert.ok(recipes.RECIPE_ArcaneStationsMod_ArcaneIngot);
    assert.equal(recipes.RECIPE_ArcaneStationsMod_ArcaneIngot.Properties.ItemsConsumed[0].Count, 2);

    // 5. UE5 cook script includes BuildingPieceDerivedData, NativeComponents & _authored_packages.json manifest!
    const py = fs.readFileSync(path.join(modDir, "ue_source", "cook_in_ue5.py"), "utf8");
    assert.ok(py.includes("BuildingPieceDerivedData"));
    assert.ok(py.includes("BuildingSnapNativeComponent"));
    assert.ok(py.includes("_authored_packages.json"));
    assert.ok(py.includes("CraftingStationDataTableRow"));
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("Stability Profile schema presets and RuneSchema Overrides.Stability work across all archetypes", async () => {
  const outRoot = makeTempDir("rsdw-stability-profile-test-");
  try {
    const schema = await loadUsmapBuildingSchema({ cacheDir: outRoot, websiteDir });
    assert.ok(Array.isArray(schema.stabilityProfiles) && schema.stabilityProfiles.includes("Tier2_Foundation"));
    assert.ok(schema.stabilityProfiles.includes("Tier3_Base"));
    assert.ok(schema.stabilityProfiles.includes("Prop"));
    assert.ok(Array.isArray(schema.stabilityPresets) && schema.stabilityPresets.length >= 6);
    const zeroLossPreset = schema.stabilityPresets.find((p) => p.id === "zero_loss");
    assert.ok(zeroLossPreset && zeroLossPreset.horizontalLoss === 0 && zeroLossPreset.verticalLoss === 0);

    const modDir = path.join(outRoot, "StabilityFortressMod");
    const glbB64 = Buffer.from("glTF-stability-test").toString("base64");
    const iconUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

    const res = writeRuneSchemaModExport({
      outputDir: modDir,
      modId: "StabilityFortressMod",
      modName: "Stability Fortress Kit",
      author: "Builder",
      version: "1.0.0",
      pieces: [
        {
          slug: "StoneKeepFoundation",
          pieceMode: "building_piece",
          displayName: "Stone Keep Foundation",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            stabilityProfile: "Tier2_Foundation",
            stabilityMax: 100,
            stabilityMin: 100,
            stabilityHorizontalLoss: 0,
            stabilityVerticalLoss: 0,
            emitStabilityOverride: true,
          },
        },
        {
          slug: "CastleArchWall",
          pieceMode: "building_piece",
          displayName: "Castle Arch Wall",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            stabilityProfile: "Tier3_Base",
            stabilityMax: 100,
            stabilityMin: 15,
            stabilityHorizontalLoss: 10,
            stabilityVerticalLoss: 6,
            emitStabilityOverride: true,
          },
        },
        {
          slug: "SkyForgeStation",
          pieceMode: "crafting_station",
          displayName: "Sky Forge Station",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          stationConfig: {
            stabilityProfile: "Prop",
            stabilityMax: 100,
            stabilityHorizontalLoss: 0,
            stabilityVerticalLoss: 0,
            emitStabilityOverride: true,
          },
        },
      ],
    });
    assert.equal(res.ok, true);
    assert.equal(res.pieceCount, 3);

    const buildings = JSON.parse(fs.readFileSync(path.join(modDir, "buildings", "StabilityFortressMod.json"), "utf8"));
    const fnd = buildings.stabilityfortressmod_stonekeepfoundation;
    assert.deepEqual(fnd.Overrides.Stability, {
      Profile: "Tier2_Foundation",
      MaxStability: 100,
      MinStability: 100,
      HorizontalLoss: 0,
      VerticalLoss: 0,
    });

    const wall = buildings.stabilityfortressmod_castlearchwall;
    assert.deepEqual(wall.Overrides.Stability, {
      Profile: "Tier3_Base",
      MaxStability: 100,
      MinStability: 15,
      HorizontalLoss: 10,
      VerticalLoss: 6,
    });

    const forge = buildings.stabilityfortressmod_skyforgestation;
    assert.equal(forge.Overrides.Stability.Profile, "Prop");
    assert.equal(forge.Overrides.Stability.HorizontalLoss, 0);
    assert.equal(forge.Overrides.Stability.VerticalLoss, 0);

    const py = fs.readFileSync(path.join(modDir, "ue_source", "cook_in_ue5.py"), "utf8");
    const piecesMatch = py.match(/PIECES = json\.loads\((".*?")\)/);
    assert.ok(piecesMatch, "cook_in_ue5.py should embed PIECES JSON payload");
    const embeddedPieces = JSON.parse(JSON.parse(piecesMatch[1]));
    assert.equal(embeddedPieces[0].stabilityProfile, "Tier2_Foundation");
    assert.equal(embeddedPieces[1].stabilityProfile, "Tier3_Base");
    assert.equal(embeddedPieces[2].stabilityProfile, "Prop");
    assert.ok(py.includes("DT_StabilityProfile"));
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("UE 5.6 Collision authoring supports custom cubes/spheres/capsules, close-profile convex, exact mesh, and no-collision", () => {
  const outRoot = makeTempDir("rsdw-collision-author-test-");
  try {
    const modDir = path.join(outRoot, "CollisionPackMod");
    const glbB64 = Buffer.from("glTF-col-test").toString("base64");
    const iconUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    const res = writeRuneSchemaModExport({
      outputDir: modDir,
      modId: "CollisionPackMod",
      modName: "Collision Pack Mod",
      pieces: [
        {
          slug: "StoneArchway",
          displayName: "Stone Archway",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          collisionConfig: {
            mode: "custom",
            profileName: "BlockAllDynamic",
            primitives: [
              { id: "c1", type: "box", name: "Left Pillar", cx: -110, cy: 0, cz: 150, sx: 60, sy: 60, sz: 300, rx: 0, ry: 0, rz: 0 },
              { id: "c2", type: "box", name: "Right Pillar", cx: 110, cy: 0, cz: 150, sx: 60, sy: 60, sz: 300, rx: 0, ry: 0, rz: 0 },
              { id: "c3", type: "sphere", name: "Keystone", cx: 0, cy: 0, cz: 290, radius: 42 },
            ],
          },
        },
        {
          slug: "DetailedStatue",
          displayName: "Detailed Statue",
          glbBase64: glbB64,
          iconDataUrl: iconUrl,
          collisionConfig: {
            mode: "complex_exact",
            profileName: "BlockAll",
          },
        },
      ],
    });
    assert.equal(res.ok, true);

    const py = fs.readFileSync(path.join(modDir, "ue_source", "cook_in_ue5.py"), "utf8");
    assert.ok(py.includes("KBoxElem") && py.includes("KSphereElem") && py.includes("KSphylElem"));
    assert.ok(py.includes("CTF_USE_COMPLEX_AS_SIMPLE"));
    assert.ok(py.includes("set_collision_profile_name"));

    const piecesMatch = py.match(/PIECES = json\.loads\((".*?")\)/);
    assert.ok(piecesMatch);
    const embedded = JSON.parse(JSON.parse(piecesMatch[1]));
    assert.equal(embedded[0].collisionConfig.mode, "custom");
    assert.equal(embedded[0].collisionConfig.primitives.length, 3);
    assert.equal(embedded[0].collisionConfig.primitives[0].name, "Left Pillar");
    assert.equal(embedded[1].collisionConfig.mode, "complex_exact");
    assert.equal(embedded[1].collisionConfig.profileName, "BlockAll");
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

const {
  parseCurseForgeInput,
  normalizeCurseForgeMod,
  saveKitCurseForgeLink,
  getSavedKitCurseForgeLinks,
} = require("../src/curseforge");
const { applyKitCurseForgeMetadata } = require("../src/mod-diff");

test("Optional CurseForge metadata parser, kit linker, presets, and RuneSchema export manifest", () => {
  // 1. Parse URL, project ID, and bare slug
  const p1 = parseCurseForgeInput("https://www.curseforge.com/runescape-dragonwilds/mods/wintumber-kit");
  assert.equal(p1.slug, "wintumber-kit");
  assert.equal(p1.url, "https://www.curseforge.com/runescape-dragonwilds/mods/wintumber-kit");

  const p2 = parseCurseForgeInput("1234567");
  assert.equal(p2.projectId, 1234567);
  assert.equal(p2.url, "https://www.curseforge.com/projects/1234567");

  const p3 = parseCurseForgeInput("ghostly-castle");
  assert.equal(p3.slug, "ghostly-castle");
  assert.equal(p3.url, "https://www.curseforge.com/runescape-dragonwilds/mods/ghostly-castle");

  // 2. Kit link persistence + CF_ID.txt + Preset propagation
  const appData = makeTempDir("rsdw-cf-test-");
  try {
    const savedCf = saveKitCurseForgeLink(
      "winterarmorywintumberkit",
      { projectId: 1234567, slug: "wintumber-kit", name: "Wintumber Kit", author: "J4S" },
      appData
    );
    assert.equal(savedCf.projectId, 1234567);
    assert.equal(getSavedKitCurseForgeLinks(appData).winterarmorywintumberkit.slug, "wintumber-kit");

    const kitDir = path.join(appData, "mods", "winterarmorywintumberkit");
    fs.mkdirSync(kitDir, { recursive: true });
    const metaSync = applyKitCurseForgeMetadata("winterarmorywintumberkit", savedCf, { appDataRoot: appData });
    assert.equal(metaSync.cfIdPaths.length, 1);
    assert.equal(fs.readFileSync(path.join(kitDir, "CF_ID.txt"), "utf8").trim(), "1234567");

    // 3. RuneSchema export writes curseforge.json & CF_ID.txt ONLY when CurseForge metadata is provided
    const outWithCf = path.join(appData, "ModWithCF");
    const glbB64 = Buffer.from("glTF-cf").toString("base64");
    writeRuneSchemaModExport({
      outputDir: outWithCf,
      modId: "ModWithCF",
      modName: "Mod With CurseForge",
      author: "Maker",
      curseforge: {
        projectId: "987654",
        slug: "mod-with-cf",
        releaseType: "beta",
        categories: "Building, Decorations",
        summary: "Custom pieces for Dragonwilds",
      },
      pieces: [{ slug: "Pillar", displayName: "Pillar", glbBase64: glbB64 }],
    });
    assert.ok(fs.existsSync(path.join(outWithCf, "curseforge.json")));
    assert.equal(fs.readFileSync(path.join(outWithCf, "CF_ID.txt"), "utf8").trim(), "987654");
    const cfJson = JSON.parse(fs.readFileSync(path.join(outWithCf, "curseforge.json"), "utf8"));
    assert.equal(cfJson.projectId, 987654);
    assert.equal(cfJson.releaseType, "beta");
    assert.deepEqual(cfJson.categories, ["Building", "Decorations"]);

    const outNoCf = path.join(appData, "ModNoCF");
    writeRuneSchemaModExport({
      outputDir: outNoCf,
      modId: "ModNoCF",
      modName: "Mod Without CurseForge",
      pieces: [{ slug: "Pillar", displayName: "Pillar", glbBase64: glbB64 }],
    });
    assert.equal(fs.existsSync(path.join(outNoCf, "curseforge.json")), false);
    assert.equal(fs.existsSync(path.join(outNoCf, "CF_ID.txt")), false);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("Real 3D Zone View: ensureZone3dExtracted generates displaced terrain.glb with embedded splatmap and prefers cached Whole Region", async () => {
  const { ensureZone3dExtracted } = require("../src/world-map");
  const appData = makeTempDir("rsdw-zone3d-test-");
  try {
    // Write a synthetic cached Whole Region zone (temple-woods-full) with HMAP + PNG splat + zone.json
    const zoneDir = path.join(appData, "world-map", "zones", "temple-woods-full");
    fs.mkdirSync(zoneDir, { recursive: true });
    const w = 17, h = 17;
    const hmapBuf = Buffer.alloc(24 + w * h * 2);
    hmapBuf.write("HMAP", 0, "ascii");
    hmapBuf.writeUInt16LE(w, 4);
    hmapBuf.writeUInt16LE(h, 6);
    hmapBuf.writeFloatLE(-2418, 8);
    hmapBuf.writeFloatLE(159310, 12);
    hmapBuf.writeFloatLE(41582, 16);
    hmapBuf.writeFloatLE(203310, 20);
    for (let i = 0; i < w * h; i++) {
      hmapBuf.writeInt16LE(-3000 + (i % w) * 25, 24 + i * 2);
    }
    fs.writeFileSync(path.join(zoneDir, "terrain.hmap.bin"), hmapBuf);
    // Minimal valid 1x1 green PNG
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    fs.writeFileSync(path.join(zoneDir, "terrain_splat.png"), tinyPng);
    fs.writeFileSync(
      path.join(zoneDir, "zone.json"),
      JSON.stringify({
        schema: "RSDW.WorldZone3D.v1",
        terrainTextureVersion: 2,
        bounds: { min: [-2418, 159310, -30000], max: [41582, 203310, 30000] },
        terrainHmap: "terrain.hmap.bin",
        terrainSplat: "terrain_splat.png",
        meshCount: 1,
        instanceCount: 1,
        meshes: { sm_ash: { file: "sm_ash/SM_Ash.glb", name: "SM_Ash", category: "trees", count: 1 } },
        instances: [{ m: "sm_ash", p: [19582, 181310, -2900], r: [0, 45, 0], s: [1, 1, 1] }],
      })
    );

    const res = await ensureZone3dExtracted({ zoneId: "temple-woods", appDataRoot: appData });
    assert.equal(res.zoneId, "temple-woods-full");
    assert.equal(res.isWholeRegion, true);
    assert.equal(res.name, "Temple Woods");
    assert.equal(res.terrainGlbUrl, "/api/world-map/zones/temple-woods-full/terrain.glb");
    assert.equal(res.meshBaseUrl, "/api/world-map/zone-meshes/");

    const glbPath = path.join(zoneDir, "terrain.glb");
    assert.ok(fs.existsSync(glbPath));
    const glbBuf = fs.readFileSync(glbPath);
    assert.equal(glbBuf.readUInt32LE(0), 0x46546c67, "terrain.glb must have valid glTF binary magic header");
    assert.ok(glbBuf.length > 1000, "terrain.glb should contain displaced vertices and embedded splat PNG");
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("Dragonwilds Build Menu pages match official DA_BuildPieceCatalogue_Default.Pages (0..7)", async () => {
  const { loadUsmapBuildingSchema } = require("../src/usmap-schema");
  const appData = makeTempDir("rsdw-pages-test-");
  try {
    const schema = await loadUsmapBuildingSchema({ appDataRoot: appData });
    assert.equal(schema.runeSchemaPages.length, 8);
    assert.deepEqual(
      schema.runeSchemaPages.map((p) => [p.index, p.name]),
      [
        [0, "General"],
        [1, "Crafting"],
        [2, "Furniture"],
        [3, "Decoration"],
        [4, "Floors"],
        [5, "Walls"],
        [6, "Roofing"],
        [7, "Beams & Pillars"],
      ]
    );
    assert.ok(schema.runeSchemaPages[1].collections.includes("Material Processing"));
    assert.ok(schema.runeSchemaPages[3].collections.includes("General"));
    assert.ok(schema.runeSchemaPages[7].collections.includes("Castle Beams & Pillars"));
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("Mod import emits 4-stage progress (Building Pieces, Items, Worldspaces, Cache) and caches modded worldspaces", async () => {
  const appData = makeTempDir("rsdw-4stage-test-");
  const modDir = makeTempDir("rsdw-4stage-mod-");
  try {
    fs.mkdirSync(path.join(modDir, "regions"), { recursive: true });
    fs.mkdirSync(path.join(modDir, "items"), { recursive: true });
    fs.writeFileSync(path.join(modDir, "mod.json"), JSON.stringify({ id: "EmeraldRealm", name: "Emerald Realm", version: "1.0.0" }));
    fs.writeFileSync(path.join(modDir, "regions", "emerald.regions.jsonc"), JSON.stringify({ name: "Emerald Isle" }));
    fs.writeFileSync(path.join(modDir, "items", "decor.json"), JSON.stringify({ lantern: { name: "Lantern" } }));
    fs.writeFileSync(path.join(modDir, "SM_Emerald_Pillar.obj"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n");

    const seenStages = [];
    const res = await importModSource({
      inputPath: modDir,
      kitName: "Emerald Realm",
      appDataRoot: appData,
      onProgress: (p) => {
        if (p?.stages) seenStages.push(p.stages);
      },
    });
    assert.ok(seenStages.length >= 2, "expected live multi-stage progress callbacks");
    const last = seenStages[seenStages.length - 1];
    assert.equal(last.buildingPieces.status, "done");
    assert.equal(last.items.status, "done");
    assert.equal(last.worldspaces.status, "done");
    assert.equal(last.cache.status, "done");
    assert.equal(res.scanSummary.buildingPieces, 1);
    assert.equal(res.scanSummary.items, 1);
    assert.equal(res.scanSummary.worldspaces, 1);
    assert.deepEqual(res.scanSummary.worldspaceNames, ["Emerald Isle"]);
    const wsCacheFile = path.join(appData, "world-map", "mod-worldspaces", "emerald-realm", "worldspaces.json");
    assert.ok(fs.existsSync(wsCacheFile), "expected cached worldspaces.json in AppData");
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(modDir, { recursive: true, force: true });
  }
});

test("Standalone Builder Mods Directory discovers RuneSchema, PakTrios & Drop-In ZIPs without a game install", () => {
  const { ensureAppDataDirs, getActiveBuilderModsDir, saveConfig } = require("../src/appdata");
  const { scanBuilderModsDirectory, resolveKitSourceInGame } = require("../src/game-detector");
  const { discoverDropInZipPaths } = require("../src/zip-kits");
  const appData = makeTempDir("rsdw-bmods-appdata-");
  const customDir = makeTempDir("rsdw-bmods-custom-");
  try {
    const paths = ensureAppDataDirs(appData);
    assert.ok(fs.existsSync(paths.builderModsDir), "default builder-mods folder should be created");
    assert.ok(fs.existsSync(path.join(paths.builderModsDir, "README.txt")), "README.txt should guide users");
    assert.equal(getActiveBuilderModsDir(appData), paths.builderModsDir);

    // Point config to a custom standalone Builder Mods folder (with zero gameInstallPath configured!)
    saveConfig({ gameInstallPath: "", builderModsDir: customDir }, appData);
    assert.equal(getActiveBuilderModsDir(appData), path.resolve(customDir));

    // Populate with a PakTrio, a RuneSchema mod folder, and a .rsdwbuilder.zip drop-in
    fs.writeFileSync(path.join(customDir, "StandaloneFortress_P.pak"), "pak");
    fs.writeFileSync(path.join(customDir, "StandaloneFortress_P.utoc"), "utoc");
    fs.writeFileSync(path.join(customDir, "StandaloneFortress_P.ucas"), "ucas");

    const rsMod = path.join(customDir, "NordicHall");
    fs.mkdirSync(path.join(rsMod, "paks"), { recursive: true });
    fs.mkdirSync(path.join(rsMod, "buildings"), { recursive: true });
    fs.writeFileSync(path.join(rsMod, "mod.json"), JSON.stringify({ name: "Nordic Hall", version: "2.1.0" }));
    fs.writeFileSync(path.join(rsMod, "paks", "NordicHall_P.pak"), "pak");

    fs.writeFileSync(path.join(customDir, "ElfArch.rsdwbuilder.zip"), "zip");

    const scan = scanBuilderModsDirectory(customDir);
    assert.equal(scan.exists, true);
    assert.equal(scan.pakTrios.length, 1);
    assert.equal(scan.pakTrios[0].isCompleteTrio, true);
    assert.equal(scan.runeSchemaMods.length, 1);
    assert.equal(scan.runeSchemaMods[0].name, "Nordic Hall");
    assert.equal(scan.dropInZips.length, 1);
    assert.equal(scan.items.length, 3);

    // Drop-in ZIP auto-discovery picks it up from the custom Builder Mods folder even without gameInstallPath!
    const zips = discoverDropInZipPaths({ appDataRoot: appData, includeGameInstall: false });
    assert.ok(zips.some((z) => z.zipPath.endsWith("ElfArch.rsdwbuilder.zip")));

    // Sync/resolve locates Builder-only kits cleanly with empty installs[]
    const resolved = resolveKitSourceInGame(
      { kit_id: "standalone-fortress", kit_name: "StandaloneFortress" },
      [],
      { builderModsDir: customDir }
    );
    assert.ok(resolved?.found, "resolveKitSourceInGame should locate Builder-only PakTrio");
    assert.ok(resolved.inputPath.includes("StandaloneFortress_P"));
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(customDir, { recursive: true, force: true });
  }
});

test("Nested mod structures (Game/Mods/BuildingKit/{modname}) resolve distinct mount roots, hints & imports cleanly", async () => {
  const { extractUeModRoot, extractUeModLeafName, verifyBuildModMounts } = require("../src/game-bridge");
  const { getKitUeMountHints } = require("../src/mod-diff");
  const { scanBuilderModsDirectory } = require("../src/game-detector");

  // 1. Nested BuildingKit paths must preserve {modname} instead of collapsing onto /Game/Mods/BuildingKit
  assert.equal(
    extractUeModRoot("BuildingPieceData /Game/Mods/BuildingKit/TudorKit/Walls/DA_TudorWall.DA_TudorWall"),
    "/Game/Mods/BuildingKit/TudorKit"
  );
  assert.equal(
    extractUeModLeafName("BuildingPieceData /Game/Mods/BuildingKit/TudorKit/Walls/DA_TudorWall.DA_TudorWall"),
    "TudorKit"
  );
  assert.equal(
    extractUeModRoot("BlueprintGeneratedClass /Game/Mods/BuildingKit/GhostlyCastle/BP_Gate.BP_Gate_C"),
    "/Game/Mods/BuildingKit/GhostlyCastle"
  );
  assert.equal(
    extractUeModRoot("BuildingPieceData /Game/Mods/WinterArmory/Walls/DA_GingerWall.DA_GingerWall"),
    "/Game/Mods/WinterArmory"
  );

  // 2. Live Bridge mount verification keeps nested kits separate & matches disk/live mounts accurately
  const mountCheck = verifyBuildModMounts({
    buildJson: {
      pieces: [
        { piece_data_name: "BuildingPieceData /Game/Mods/BuildingKit/TudorKit/Walls/DA_Wall.DA_Wall" },
        { piece_data_name: "BuildingPieceData /Game/Mods/BuildingKit/GhostlyCastle/Walls/DA_Keep.DA_Keep" },
      ],
    },
    installs: [
      {
        runeSchemaMods: [
          { name: "TudorKit", displayName: "TudorKit", inputPath: "C:\\Game\\RuneSchema\\mods\\TudorKit", enabled: true },
        ],
        traditionalMods: [],
        pakTrios: [],
      },
    ],
    liveState: {
      inWorld: true,
      player: { mountedModRoots: ["/Game/Mods/BuildingKit/TudorKit"] },
    },
  });
  assert.equal(mountCheck.mods.length, 2, "two nested BuildingKit mods must stay distinct");
  const tudorMod = mountCheck.mods.find((m) => m.ueMountRoots.includes("/Game/Mods/BuildingKit/TudorKit"));
  const ghostMod = mountCheck.mods.find((m) => m.ueMountRoots.includes("/Game/Mods/BuildingKit/GhostlyCastle"));
  assert.equal(tudorMod.status, "mounted_live");
  assert.equal(ghostMod.status, "missing_live");

  // 3. Importing a nested game/mods/buildingkit/{modname} folder preserves exact UE paths & mount hints
  const appData = makeTempDir("rsdw-nested-appdata-");
  const nestedSrc = makeTempDir("rsdw-nested-src-");
  const nestedBuilderMods = makeTempDir("rsdw-nested-bmods-");
  try {
    const tudorDir = path.join(nestedSrc, "game", "mods", "buildingkit", "TudorKit", "Walls");
    const castleDir = path.join(nestedSrc, "game", "mods", "buildingkit", "GhostlyCastle", "Towers");
    fs.mkdirSync(tudorDir, { recursive: true });
    fs.mkdirSync(castleDir, { recursive: true });
    fs.writeFileSync(path.join(tudorDir, "SM_Tudor_Wall.obj"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n");
    fs.writeFileSync(path.join(castleDir, "SM_Ghostly_Spire.obj"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n");

    const res = await importModSource({
      inputPath: nestedSrc,
      kitName: "Nested Building Kits",
      appDataRoot: appData,
    });
    assert.equal(res.diff.summary.added, 2);
    const hints = getKitUeMountHints(res.diff.kitId, appData);
    assert.ok(hints.includes("TudorKit"), `expected TudorKit hint, got ${JSON.stringify(hints)}`);
    assert.ok(hints.includes("GhostlyCastle"), `expected GhostlyCastle hint, got ${JSON.stringify(hints)}`);
    assert.ok(hints.some((h) => h.toLowerCase() === "/game/mods/buildingkit/tudorkit"), `got ${JSON.stringify(hints)}`);
    assert.ok(hints.some((h) => h.toLowerCase() === "/game/mods/buildingkit/ghostlycastle"), `got ${JSON.stringify(hints)}`);

    // 4. Deeply nested RuneSchema mod under builder-mods/game/mods/buildingkit/{modname} is discovered cleanly
    const deepMod = path.join(nestedBuilderMods, "game", "mods", "buildingkit", "StoneChapel");
    fs.mkdirSync(path.join(deepMod, "paks"), { recursive: true });
    fs.mkdirSync(path.join(deepMod, "buildings"), { recursive: true });
    fs.writeFileSync(path.join(deepMod, "mod.json"), JSON.stringify({ name: "Stone Chapel", version: "1.2.0" }));
    fs.writeFileSync(path.join(deepMod, "paks", "StoneChapel_P.pak"), "pak");
    const scan = scanBuilderModsDirectory(nestedBuilderMods);
    assert.equal(scan.runeSchemaMods.length, 1);
    assert.equal(scan.runeSchemaMods[0].name, "Stone Chapel");
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(nestedSrc, { recursive: true, force: true });
    fs.rmSync(nestedBuilderMods, { recursive: true, force: true });
  }
});

test("loadMergedModCatalog caches repeated reads in memory and invalidates on toggle/remove", async () => {
  const appData = makeTempDir("rsdw-catcache-appdata-");
  const srcDir = makeTempDir("rsdw-catcache-src-");
  try {
    fs.writeFileSync(path.join(srcDir, "SM_Fast_Wall.obj"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n");
    const imported = await importModSource({
      inputPath: srcDir,
      kitName: "Cache Test Kit",
      appDataRoot: appData,
    });
    assert.equal(imported.diff.summary.added, 1);

    const first = loadMergedModCatalog(appData);
    const second = loadMergedModCatalog(appData);
    // Exact object reference hit proves in-memory mtime cache was used!
    assert.strictEqual(first, second);
    assert.equal(first.targets.length, 1);

    // Toggling kit enabled immediately invalidates cache
    setKitEnabled(imported.diff.kitId, false, appData);
    const afterDisable = loadMergedModCatalog(appData);
    assert.notStrictEqual(first, afterDisable);
    assert.equal(afterDisable.targets.length, 0);

    setKitEnabled(imported.diff.kitId, true, appData);
    const afterReenable = loadMergedModCatalog(appData);
    assert.equal(afterReenable.targets.length, 1);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test("offline-server supports ETag and 304 Not Modified on /api/mods/catalog and /mods/ assets", async () => {
  const appData = makeTempDir("rsdw-etag-appdata-");
  const srcDir = makeTempDir("rsdw-etag-src-");
  const websiteDir = path.resolve(__dirname, "..", "..", "website");
  let srv = null;
  try {
    fs.writeFileSync(path.join(srcDir, "SM_Etag_Post.obj"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n");
    const imported = await importModSource({
      inputPath: srcDir,
      kitName: "ETag Kit",
      appDataRoot: appData,
    });
    srv = createOfflineServer({
      websiteDir,
      appDataRoot: appData,
      includeGameZipScan: false,
    });
    const { url } = await srv.start(0);

    // 1. /api/mods/catalog returns ETag, and conditional request returns 304 Not Modified
    const r1 = await fetch(`${url}/api/mods/catalog`);
    assert.equal(r1.status, 200);
    const etag = r1.headers.get("etag");
    assert.ok(etag && etag.startsWith('W/"cat-'), `expected catalog ETag, got ${etag}`);
    const body1 = await r1.json();
    assert.equal(body1.targets.length, 1);

    const r2 = await fetch(`${url}/api/mods/catalog`, { headers: { "If-None-Match": etag } });
    assert.equal(r2.status, 304);

    // 2. /mods/<kitId>/<asset> returns ETag + max-age and 304 Not Modified on repeat
    const modUrl = body1.targets[0].components[0].mod_url;
    assert.ok(modUrl);
    const m1 = await fetch(`${url}${modUrl}`);
    assert.equal(m1.status, 200);
    const mEtag = m1.headers.get("etag");
    assert.ok(mEtag, "expected mod asset ETag");
    assert.match(String(m1.headers.get("cache-control") || ""), /max-age=60/);

    const m2 = await fetch(`${url}${modUrl}`, { headers: { "If-None-Match": mEtag } });
    assert.equal(m2.status, 304);

    // 3. Disabling kit changes ETag and returns 200 with updated empty targets
    setKitEnabled(imported.diff.kitId, false, appData);
    const r3 = await fetch(`${url}/api/mods/catalog`, { headers: { "If-None-Match": etag } });
    assert.equal(r3.status, 200);
    const body3 = await r3.json();
    assert.equal(body3.targets.length, 0);
  } finally {
    if (srv) await srv.stop();
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test("Optional Support Paks: lists, installs, reads MEASUREMENTS.md, saves modder ZIP, and removes cleanly", async () => {
  const appData = makeTempDir("rsdw-suppak-appdata-");
  const exportDir = makeTempDir("rsdw-suppak-export-");
  const envPaths = { repoRoot };
  try {
    // 1. Lists Builder's Resource optional support pack from support-paks/manifest.json
    const before = listOptionalSupportPacks({ appDataRoot: appData, envPaths });
    assert.ok(before.length >= 1, "expected at least 1 optional support pack");
    const br = before.find((p) => p.id === "builders-resource-smoothgray");
    assert.ok(br, "expected builders-resource-smoothgray pack");
    assert.equal(br.installed, false);
    assert.ok(br.pieceCount >= 250, `expected 250+ pieces, got ${br.pieceCount}`);
    assert.ok(br.hasLocalSource, "expected local support-paks ZIP in repo");

    // 2. Install into Standalone Builder Mods directory (zero game install needed)
    const inst = await installOptionalSupportPack("builders-resource-smoothgray", { appDataRoot: appData, envPaths });
    assert.equal(inst.ok, true);
    assert.ok(fs.existsSync(inst.installedPath));

    const afterInstall = listOptionalSupportPacks({ appDataRoot: appData, envPaths });
    assert.equal(afterInstall.find((p) => p.id === "builders-resource-smoothgray").installed, true);

    // 3. Direct drop-in loader immediately discovers all 257 smooth-gray pieces
    const dropIn = loadDropInZipKits({ appDataRoot: appData, includeGameInstall: false });
    const brKit = dropIn.kits.find((k) => k.kit_id === "builders-resource-smoothgray");
    assert.ok(brKit, "expected Builder's Resource kit loaded as drop-in zip");
    assert.equal(brKit.piece_count, br.pieceCount);

    // 4. MEASUREMENTS.md readable directly
    const md = readSupportPackMeasurements("builders-resource-smoothgray", { appDataRoot: appData, envPaths });
    assert.equal(md.ok, true);
    assert.match(md.markdown, /BR_WallLarge/);
    assert.match(md.markdown, /300 × 37\.5 × 300/);

    // 5. Save full Blender/UE5 .zip archive
    const outModderZip = path.join(exportDir, "br-modder.zip");
    const savedZip = await saveSupportPackModderZip("builders-resource-smoothgray", outModderZip, { appDataRoot: appData, envPaths });
    assert.equal(savedZip.ok, true);
    assert.ok(fs.existsSync(outModderZip) && fs.statSync(outModderZip).size > 1_000_000);

    // 6. Remove cleanly
    const rem = removeOptionalSupportPack("builders-resource-smoothgray", { appDataRoot: appData, envPaths });
    assert.equal(rem.removed, true);
    assert.equal(listOptionalSupportPacks({ appDataRoot: appData, envPaths }).find((p) => p.id === "builders-resource-smoothgray").installed, false);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(exportDir, { recursive: true, force: true });
  }
});

test("resolveMissingModsInGame matches nested BuildingKit contentRoot, disabled kits, and RuneSchema JSON stems", () => {
  const {
    inspectGameInstall,
    extractMissingModHints,
    resolveMissingModsInGame,
  } = require("../src/game-detector.js");

  const fakeGame = makeTempDir("rsdw-autocache-game-");
  try {
    const rsRoot = path.join(fakeGame, "RSDragonwilds", "Content", "Paks");
    fs.mkdirSync(rsRoot, { recursive: true });
    fs.writeFileSync(path.join(rsRoot, "RSDragonwilds-Windows.pak"), Buffer.alloc(64));

    // Create a RuneSchema mod whose display name ("Village Cottage") differs from its folder/id/contentRoot ("TudorBuildingKit")
    const tudorDir = path.join(fakeGame, "RSDragonwilds", "Binaries", "Win64", "ue4ss", "Mods", "RuneSchema", "mods", "TudorBuildingKit");
    fs.mkdirSync(path.join(tudorDir, "paks", "TudorBuildingKit"), { recursive: true });
    fs.writeFileSync(
      path.join(tudorDir, "mod.json"),
      JSON.stringify({
        format: 1,
        id: "TudorBuildingKit",
        name: "Village Cottage",
        version: "0.1.0-dev.15",
        contentRoot: "/Game/Mods/BuildingKit/TudorBuildingKit",
      })
    );
    fs.writeFileSync(path.join(tudorDir, "paks", "TudorBuildingKit", "TudorBuildingKit_P.pak"), Buffer.alloc(64));
    fs.writeFileSync(path.join(tudorDir, "paks", "TudorBuildingKit", "TudorBuildingKit_P.utoc"), Buffer.alloc(64));
    fs.writeFileSync(path.join(tudorDir, "paks", "TudorBuildingKit", "TudorBuildingKit_P.ucas"), Buffer.alloc(64));

    const install = inspectGameInstall(fakeGame);
    assert.ok(install, "Expected inspectGameInstall to return install metadata");
    assert.equal(install.runeSchemaMods[0].contentRoot, "/Game/Mods/BuildingKit/TudorBuildingKit");

    const missingRows = [
      {
        kind: "piece",
        piece_data_name: "BuildingPieceData /Game/Mods/BuildingKit/TudorBuildingKit/Gameplay/BaseBuilding_New/BuildingPieces/BUILDPIECE_Tudor_ColumnBound.BUILDPIECE_Tudor_ColumnBound",
      },
      {
        kind: "piece",
        piece_data_name: "BuildingPieceData /Game/Mods/WinterArmory/BuildingPieces/DA_Gingerbread_Wall.DA_Gingerbread_Wall",
      },
    ];

    const hints = extractMissingModHints(missingRows);
    assert.ok(hints.contentRoots.includes("/Game/Mods/BuildingKit/TudorBuildingKit"));
    assert.ok(hints.mountNames.includes("TudorBuildingKit"));
    assert.ok(hints.mountNames.includes("WinterArmory"));

    const resolved = resolveMissingModsInGame({
      missingRows,
      installs: [install],
      installedKits: [
        { kit_id: "winterarmory", kit_name: "WinterArmory", enabled: false, source_path: "" },
      ],
    });

    const reenable = resolved.actions.find((a) => a.type === "reenable" && a.kitId === "winterarmory");
    assert.ok(reenable, "Expected disabled WinterArmory kit to be queued for re-enable");
    const imp = resolved.actions.find((a) => a.type === "import" && a.modId === "TudorBuildingKit");
    assert.ok(imp, "Expected uncached TudorBuildingKit to be resolved from game directory");
    assert.equal(imp.kitName, "Village Cottage");
    assert.ok(imp.score >= 150, `Expected exact contentRoot score >= 150, got ${imp.score}`);
  } finally {
    fs.rmSync(fakeGame, { recursive: true, force: true });
  }
});

test("RSDWBuilds.com offline snapshot, submission packager (modded metadata + profile + MOD_LIST.txt), and Discord RPC framing work cleanly", async () => {
  const { listRsdwBuildsCatalog, packageRsdwBuildsSubmission } = require("../src/rsdwbuilds.js");
  const { DISCORD_APP_ID, encodeDiscordFrame, createDiscordRpcManager } = require("../src/discord-rpc.js");
  const AdmZip = require("adm-zip");

  const tmpApp = makeTempDir("rsdw-builds-rpc-test-");
  try {
    // 1. Offline mode loads bundled snapshot of RSDWBuilds.com Builds & Prefabs
    const cat = await listRsdwBuildsCatalog({
      appDataRoot: tmpApp,
      envPaths: { repoRoot: path.resolve(desktopDir, "..") },
      fetchImpl: async () => { throw new Error("network disabled in test"); },
    });
    assert.ok(cat.builds.length >= 5, `Expected 5+ bundled builds, got ${cat.builds.length}`);
    assert.ok(cat.prefabs.length >= 50, `Expected 50+ bundled prefabs, got ${cat.prefabs.length}`);

    // 2. Submission ZIP includes official build.json + modded piece metadata + profile + MOD_LIST.txt
    const zipPath = path.join(tmpApp, "prefabs_tudor-watchtower.zip");
    const pkg = packageRsdwBuildsSubmission({
      dataset: "prefabs",
      name: "Tudor Watchtower",
      description: "Modded watchtower prefab with village cottage windows.",
      profile: {
        displayName: "Hi im Tat",
        nexusProfileUrl: "https://next.nexusmods.com/profile/HiImTat",
        discordUsername: "@hiimtat",
      },
      buildJson: {
        schema: "rsdwtools.buildings.v1",
        pieces: [
          { piece_data_name: "BuildingPieceData /Game/Gameplay/BaseBuilding_New/BuildingPieces/Tier1_Brynmoor/Foundations/DA_T1_Foundation_Large.DA_T1_Foundation_Large", x: 0, y: 0, z: 0 },
          { piece_data_name: "BuildingPieceData /Game/Mods/BuildingKit/TudorBuildingKit/Gameplay/BaseBuilding_New/BuildingPieces/BUILDPIECE_Tudor_StandardWindow.BUILDPIECE_Tudor_StandardWindow", x: 0, y: 0, z: 300 },
        ],
      },
      requiredMods: [
        {
          kit_id: "tudorbuildingkit",
          kit_name: "Village Cottage",
          version: "0.1.0-dev.15",
          author: "Jonesing4Space",
          piece_count: 1,
          ue_mount_roots: ["/Game/Mods/BuildingKit/TudorBuildingKit"],
          nexus_url: "https://www.nexusmods.com/runescapedragonwilds/mods/999",
        },
      ],
      coverDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
      outputPath: zipPath,
      appDataRoot: tmpApp,
    });
    assert.equal(pkg.ok, true);
    assert.ok(fs.existsSync(zipPath));
    const zip = new AdmZip(zipPath);
    const entryNames = zip.getEntries().map((e) => e.entryName);
    assert.ok(entryNames.includes("prefabs/tudor-watchtower/build.json"));
    assert.ok(entryNames.includes("prefabs/tudor-watchtower/tudor_watchtower.json"));
    assert.ok(entryNames.includes("prefabs/tudor-watchtower/MOD_LIST.txt"));
    assert.ok(entryNames.includes("prefabs/tudor-watchtower/cover.png"));
    const card = JSON.parse(zip.readAsText("prefabs/tudor-watchtower/build.json"));
    assert.equal(card.is_modded, true);
    assert.equal(card.author_profile.discord_username, "@hiimtat");
    assert.equal(card.author_profile.nexus_profile_url, "https://next.nexusmods.com/profile/HiImTat");
    assert.equal(card.required_mods.length, 1);
    assert.equal(card.modded_pieces.length, 1);
    assert.match(zip.readAsText("prefabs/tudor-watchtower/MOD_LIST.txt"), /Village Cottage/);

    // 3. Discord RPC binary framing & manager
    assert.equal(DISCORD_APP_ID, "1059338982065983578");
    const frame = encodeDiscordFrame(0, { v: 1, client_id: DISCORD_APP_ID });
    assert.equal(frame.readUInt32LE(0), 0);
    assert.equal(frame.readUInt32LE(4), frame.length - 8);
    const rpc = createDiscordRpcManager({ enabled: false });
    const st = rpc.setActivity({ details: "Building: Tudor Watchtower", state: "2 pcs • Village Cottage" });
    assert.equal(st.activity.details, "Building: Tudor Watchtower");
    assert.equal(st.activity.state, "2 pcs • Village Cottage");
    rpc.destroy();
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("Projects Library saves, lists, copies, renames, exports, deletes, and surfaces loose JSON files in AppData/projects", async () => {
  const {
    listProjects,
    getProject,
    saveProject,
    duplicateProject,
    renameProject,
    deleteProject,
    exportProjectToFile,
  } = require("../src/projects.js");

  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "rsdw-proj-test-"));
  try {
    // 1. Loose legacy .json in AppData/projects is auto-discovered
    const looseDir = path.join(tmpApp, "projects");
    fs.mkdirSync(looseDir, { recursive: true });
    fs.writeFileSync(
      path.join(looseDir, "LegacyFortress.json"),
      JSON.stringify({ schema: "rsdwtools.buildings.v1", name: "Legacy Fortress", pieces: [{ x: 0, y: 0, z: 0 }, { x: 300, y: 0, z: 0 }] }),
      "utf8"
    );

    const list0 = listProjects({ appDataRoot: tmpApp });
    assert.equal(list0.length, 1);
    assert.equal(list0[0].name, "Legacy Fortress");
    assert.equal(list0[0].piece_count, 2);
    assert.equal(list0[0].loose_file, true);

    // 2. Save a managed project with cover thumbnail & required mods
    const saved = saveProject(
      {
        name: "Tudor Cathedral",
        description: "Grand vaulted stone & timber nave",
        document: {
          schema: "RSDWBaseBuilder.Project.v1",
          mode: "free",
          build: { build_name: "Tudor Cathedral", placements: [{ id: 1 }, { id: 2 }, { id: 3 }] },
        },
        buildJson: {
          schema: "rsdwtools.buildings.v1",
          name: "Tudor Cathedral",
          pieces: [{ x: 0 }, { x: 1 }, { x: 2 }],
          required_mods: [{ kit_id: "tudorbuildingkit", kit_name: "Village Cottage", piece_count: 2 }],
        },
        imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
      },
      { appDataRoot: tmpApp }
    );
    assert.equal(saved.name, "Tudor Cathedral");
    assert.equal(saved.piece_count, 3);
    assert.equal(saved.is_modded, true);
    assert.match(saved.cover_url, /^\/projects-data\/tudor-cathedral\/cover\.png/);

    // 3. Duplicate (Copy) preserves cover & data under a fresh ID
    const copy = duplicateProject(saved.id, {}, { appDataRoot: tmpApp });
    assert.notEqual(copy.id, saved.id);
    assert.equal(copy.name, "Tudor Cathedral (Copy)");
    assert.equal(copy.piece_count, 3);
    assert.ok(copy.cover_file);

    // 4. Rename updates metadata & internal document name
    const renamed = renameProject(copy.id, { name: "Tudor Abbey", description: "East wing variant" }, { appDataRoot: tmpApp });
    assert.equal(renamed.name, "Tudor Abbey");
    assert.equal(renamed.description, "East wing variant");
    const loadedAbbey = getProject(renamed.id, { appDataRoot: tmpApp });
    assert.equal(loadedAbbey.document.build.build_name, "Tudor Abbey");

    // 5. Export to file
    const expPath = path.join(tmpApp, "exported_abbey.rsdwproject.json");
    const exp = exportProjectToFile(renamed.id, expPath, { format: "project", appDataRoot: tmpApp });
    assert.ok(fs.existsSync(exp.filePath));
    assert.equal(JSON.parse(fs.readFileSync(exp.filePath, "utf8")).build.build_name, "Tudor Abbey");

    // 6. Delete removes cleanly
    assert.equal(listProjects({ appDataRoot: tmpApp }).length, 3);
    deleteProject(renamed.id, { appDataRoot: tmpApp });
    assert.equal(listProjects({ appDataRoot: tmpApp }).length, 2);
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("Settings Menu Companion API v1, dual /paks routing (Settings Menu vs Standard), and installer-prefs handoff", async () => {
  const http = require("node:http");
  const { loadConfig } = require("../src/appdata");
  const {
    detectSettingsMenuInModsDir,
    resolveBridgePakDestination,
    installUe4ssBridgeMod,
    getUe4ssBridgeInstallStatus,
  } = require("../src/game-bridge");
  const { createOfflineServer } = require("../src/offline-server");
  const { savePreset } = require("../src/presets");

  const tmpApp = makeTempDir("rsdw-sm-api-app-");
  const tmpGame = makeTempDir("rsdw-sm-api-game-");
  let mockBridge = null;
  let server = null;

  try {
    // 1. Setup synthetic game install with UE4SS + SettingsMenu + Content/Paks
    const modsDir = path.join(tmpGame, "Binaries", "WinGDK", "ue4ss", "Mods");
    const smDir = path.join(modsDir, "SettingsMenu");
    const paksDir = path.join(tmpGame, "Content", "Paks");
    fs.mkdirSync(path.join(smDir, "dlls"), { recursive: true });
    fs.mkdirSync(paksDir, { recursive: true });
    fs.writeFileSync(path.join(smDir, "dlls", "main.dll"), "SM_DLL", "utf8");
    fs.writeFileSync(path.join(modsDir, "mods.txt"), "Keybinds : 1\r\n", "utf8");

    assert.equal(detectSettingsMenuInModsDir(modsDir), true);

    // 2. Auto mode detects SettingsMenu -> routes RSDWBuilderBridge_P.* inside ue4ss/Mods/RSDWBuilderBridge/paks + deploys sm.json!
    const envPaths = { repoRoot: path.resolve(__dirname, "..", "..") };
    const autoRoute = resolveBridgePakDestination(modsDir, "auto");
    assert.equal(autoRoute.effectiveRoute, "settings_menu");
    assert.equal(autoRoute.targetDir, path.join(modsDir, "RSDWBuilderBridge", "paks"));

    const resSM = installUe4ssBridgeMod(modsDir, envPaths, { pakMode: "auto" });
    assert.equal(resSM.installedTo[0].effectivePakRoute, "settings_menu");
    const smJsonPath = path.join(modsDir, "RSDWBuilderBridge", "sm.json");
    assert.ok(fs.existsSync(smJsonPath));
    const smManifest = JSON.parse(fs.readFileSync(smJsonPath, "utf8"));
    assert.equal(smManifest.pinGate, true);
    assert.equal(smManifest.runsOn, "host");
    assert.equal(smManifest.page?.open, "RSDWBridge_SettingsPage");
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "app", "index.html")));
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "paks", "RSDWBuilderBridge_P.utoc")));
    assert.equal(fs.existsSync(path.join(paksDir, "~mods", "RSDWBuilderBridge_P.utoc")), false);

    // 3. Explicit "standard" override works EVEN when SettingsMenu IS installed and cleans up UE4SS /paks duplicate!
    const resStd = installUe4ssBridgeMod(modsDir, envPaths, { pakMode: "standard" });
    assert.equal(resStd.installedTo[0].effectivePakRoute, "standard");
    assert.ok(fs.existsSync(path.join(paksDir, "~mods", "RSDWBuilderBridge_P.utoc")));
    assert.equal(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "paks", "RSDWBuilderBridge_P.utoc")), false);

    const status = getUe4ssBridgeInstallStatus([{ gameRoot: tmpGame }], envPaths, { pakMode: "standard" });
    assert.equal(status.settingsMenuDetected, true);
    assert.equal(status.targets[0].effectivePakRoute, "standard");
    assert.equal(status.targets[0].smJsonInstalled, true);

    // 4. installer-prefs.json written by NSIS installer is absorbed automatically by loadConfig()
    fs.writeFileSync(path.join(tmpApp, "installer-prefs.json"), JSON.stringify({ bridgePakMode: "settings_menu" }), "utf8");
    const loadedCfg = loadConfig(tmpApp);
    assert.equal(loadedCfg.bridgePakMode, "settings_menu");
    assert.equal(fs.existsSync(path.join(tmpApp, "installer-prefs.json")), false);

    // 5. Mock native bridge on loopback for /api/companion/v1/* integration
    let spawnedPayload = null;
    mockBridge = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        if (req.url === "/health") {
          res.end(
            JSON.stringify({
              ok: true,
              in_world: true,
              can_spawn: true,
              bridge_version: "2.7.0",
              x: 1000,
              y: 2000,
              z: 300,
              yaw: 90,
              mounted_mod_roots: ["/TudorBuildingKit"],
            })
          );
          return;
        }
        if (req.url === "/spawn") {
          spawnedPayload = JSON.parse(body || "{}");
          res.end(JSON.stringify({ ok: true, request_id: "req-sm-1" }));
          return;
        }
        if (req.url === "/capture") {
          res.end(
            JSON.stringify({
              ok: true,
              count: 2,
              data: {
                schema: "rsdwtools.buildings.v1",
                name: "In-Game Capture",
                pieces: [
                  { piece_id: 1, piece_data_name: "BuildingPieceData /Game/BP/DA_T1_Floor.DA_T1_Floor", x: 0, y: 0, z: 0 },
                  { piece_id: 2, piece_data_name: "BuildingPieceData /TudorBuildingKit/BP/DA_Wall.DA_Wall", x: 300, y: 0, z: 0 },
                ],
              },
            })
          );
          return;
        }
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise((r) => mockBridge.listen(0, "127.0.0.1", r));
    const mockBridgeUrl = `http://127.0.0.1:${mockBridge.address().port}`;

    // Save a preset into tmpApp
    const savedPreset = savePreset(
      {
        name: "SM Test Watchtower",
        author: "Tester",
        buildJson: {
          schema: "rsdwtools.buildings.v1",
          name: "SM Test Watchtower",
          pieces: [{ piece_id: 1, piece_data_name: "BuildingPieceData /Game/BP/DA_T1_Floor.DA_T1_Floor", x: 0, y: 0, z: 0 }],
        },
      },
      { appDataRoot: tmpApp }
    );

    const syncRequests = [];
    server = createOfflineServer({
      websiteDir: path.resolve(__dirname, "..", "..", "website"),
      appDataRoot: tmpApp,
      bundledPresetsDir: path.resolve(__dirname, "..", "resources", "presets"),
      envPaths,
      bridgeUrl: mockBridgeUrl,
      onCompanionSyncPaks: async (opts) => {
        syncRequests.push(opts);
        return { imported: [{ name: "TudorBuildingKit", pieceCount: 12 }], failed: [], message: "Synced TudorBuildingKit" };
      },
    });
    const info = await server.start(0);

    // 6. Verify Companion API endpoints end-to-end
    const healthRes = await (await fetch(`${info.url}/api/companion/v1/health`)).json();
    assert.equal(healthRes.ok, true);
    assert.equal(healthRes.apiVersion, "1.0.0");
    assert.ok(healthRes.library.presetsCount >= 1);

    const prefabsRes = await (await fetch(`${info.url}/api/companion/v1/prefabs?q=Watchtower`)).json();
    assert.equal(prefabsRes.ok, true);
    assert.ok(prefabsRes.items.some((it) => it.id === savedPreset.id));

    const importRes = await (
      await fetch(`${info.url}/api/companion/v1/prefabs/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: savedPreset.id, ghost: true }),
      })
    ).json();
    assert.equal(importRes.ok, true);
    assert.equal(importRes.ghost, true);
    assert.equal(importRes.pieceCount, 1);
    assert.ok(spawnedPayload && spawnedPayload.ghost === true);

    const exportRes = await (
      await fetch(`${info.url}/api/companion/v1/buildings/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "connected", name: "Captured Castle Keep", saveAs: "preset", autoSyncMissingPaks: true }),
      })
    ).json();
    assert.equal(exportRes.ok, true);
    assert.equal(exportRes.pieceCount, 2);
    assert.equal(exportRes.isModded, true);
    assert.ok(exportRes.requiredMods.includes("TudorBuildingKit"));
    assert.equal(syncRequests.length, 1);
    assert.deepEqual(syncRequests[0].modNames, ["TudorBuildingKit"]);

    const syncRes = await (
      await fetch(`${info.url}/api/companion/v1/paks/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modNames: ["TudorBuildingKit"] }),
      })
    ).json();
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.imported[0].name, "TudorBuildingKit");
  } finally {
    if (server) await server.stop().catch(() => {});
    if (mockBridge) await new Promise((r) => mockBridge.close(r));
    fs.rmSync(tmpApp, { recursive: true, force: true });
    fs.rmSync(tmpGame, { recursive: true, force: true });
  }
});

test("inspectGameInstall groups RuneSchema, UE4SS, and Native Paks strictly by parent mod folder with zero cross-contamination", () => {
  const tmpGame = makeTempDir("rsdw-parent-group-");
  try {
    const gameRoot = path.join(tmpGame, "RSDragonwilds");
    const paksDir = path.join(gameRoot, "Content", "Paks");
    const nativeGroupDir = path.join(paksDir, "~mods", "GhostlyCastle");
    const ue4ssJbmPaks = path.join(gameRoot, "Binaries", "Win64", "ue4ss", "Mods", "JBM", "paks");
    const rsModDir = path.join(gameRoot, "Binaries", "Win64", "ue4ss", "Mods", "RuneSchema", "mods", "TudorKit");
    fs.mkdirSync(nativeGroupDir, { recursive: true });
    fs.mkdirSync(ue4ssJbmPaks, { recursive: true });
    fs.mkdirSync(path.join(rsModDir, "paks"), { recursive: true });

    // Base game pak
    fs.writeFileSync(path.join(paksDir, "RSDragonwilds-Windows.pak"), "BASE");
    // Multi-pak Native mod inside Content/Paks/~mods/GhostlyCastle/ -> MUST group into ONE parent folder entry!
    fs.writeFileSync(path.join(nativeGroupDir, "GhostlyPart1_P.utoc"), "P1");
    fs.writeFileSync(path.join(nativeGroupDir, "GhostlyPart2_P.utoc"), "P2");
    // Loose Native pak directly in ~mods
    fs.writeFileSync(path.join(paksDir, "~mods", "LooseTorch_P.utoc"), "LT");
    // UE4SS mod with internal /paks + sm.json -> MUST stay in ue4ssInternalPakMods and NEVER appear in traditionalMods!
    fs.writeFileSync(path.join(gameRoot, "Binaries", "Win64", "ue4ss", "Mods", "JBM", "sm.json"), JSON.stringify({ name: "Jonesy's Building Mod", author: "J4S", version: "2.1.0" }));
    fs.writeFileSync(path.join(ue4ssJbmPaks, "JBM_Core_P.utoc"), "J1");
    fs.writeFileSync(path.join(ue4ssJbmPaks, "JBM_Props_P.utoc"), "J2");
    // RuneSchema mod with mod.json + multiple paks -> ONE parent folder entry showing installed mod name
    fs.writeFileSync(path.join(rsModDir, "mod.json"), JSON.stringify({ id: "TudorKit", name: "Tudor Building Kit", author: "Hi im Tat", version: "1.4.0" }));
    fs.writeFileSync(path.join(rsModDir, "paks", "TudorWalls_P.utoc"), "T1");
    fs.writeFileSync(path.join(rsModDir, "paks", "TudorRoofs_P.utoc"), "T2");

    const info = inspectGameInstall(gameRoot);
    assert.ok(info);

    // 1. Native Paks: strictly Content/Paks ONLY, GhostlyCastle grouped into 1 folder with 2 paks, ZERO UE4SS mods!
    assert.equal(info.traditionalMods.length, 2);
    const ghostly = info.traditionalMods.find((m) => m.name === "GhostlyCastle");
    assert.ok(ghostly);
    assert.equal(ghostly.isFolderGroup, true);
    assert.equal(ghostly.pakCount, 2);
    assert.equal(path.resolve(ghostly.inputPath), path.resolve(nativeGroupDir));
    assert.equal(info.traditionalMods.some((m) => m.name === "JBM" || String(m.sourceLabel).includes("UE4SS")), false);

    // 2. UE4SS Mods: JBM grouped into 1 parent folder entry reading sm.json metadata
    assert.equal(info.ue4ssInternalPakMods.length, 1);
    const jbm = info.ue4ssInternalPakMods[0];
    assert.equal(jbm.displayName, "Jonesy's Building Mod");
    assert.equal(jbm.author, "J4S");
    assert.equal(jbm.pakCount, 2);
    assert.equal(jbm.isFolderGroup, true);
    assert.equal(path.resolve(jbm.inputPath), path.resolve(path.join(gameRoot, "Binaries", "Win64", "ue4ss", "Mods", "JBM")));

    // 3. RuneSchema Mods: TudorKit grouped into 1 parent folder entry showing installed mod name & 2 paks
    assert.equal(info.runeSchemaMods.length, 1);
    const tudor = info.runeSchemaMods[0];
    assert.equal(tudor.displayName, "Tudor Building Kit");
    assert.equal(tudor.pakCount, 2);
    assert.equal(tudor.isFolderGroup, true);
    assert.equal(path.resolve(tudor.inputPath), path.resolve(rsModDir));
  } finally {
    fs.rmSync(tmpGame, { recursive: true, force: true });
  }
});

test("OS-aware platform/updater metadata, multi-game directories, generic kit folders, and RAM/renderer config", () => {
  const { getPlatformInfo, pickReleaseAssetForPlatform } = require("../src/platform-info");
  const { loadConfig, saveConfig } = require("../src/appdata");
  const { detectGameInstalls, scanBuilderModsDirectory } = require("../src/game-detector");

  // 1. OS detection + OS-aware release asset picker (Windows NSIS, Windows Portable, Linux AppImage, macOS ARM64)
  const sampleAssets = [
    { name: "RSDW-Base-Builder-Setup-1.0.2.exe", browser_download_url: "https://example/win-setup.exe" },
    { name: "RSDW-Base-Builder-Portable-1.0.2.exe", browser_download_url: "https://example/win-portable.exe" },
    { name: "RSDW-Base-Builder-Linux-1.0.2-x64.AppImage", browser_download_url: "https://example/linux.AppImage" },
    { name: "RSDW-Base-Builder-macOS-1.0.2-arm64.dmg", browser_download_url: "https://example/mac-arm64.dmg" },
    { name: "RSDW-Base-Builder-macOS-1.0.2-x64.dmg", browser_download_url: "https://example/mac-x64.dmg" },
  ];

  const winNsis = getPlatformInfo({ platform: "win32", arch: "x64", isPackaged: true, env: {} });
  assert.equal(winNsis.osKey, "windows");
  assert.equal(winNsis.updaterChannelFile, "latest.yml");
  assert.equal(winNsis.supportsAutoUpdate, true);
  assert.equal(pickReleaseAssetForPlatform(sampleAssets, winNsis).name, "RSDW-Base-Builder-Setup-1.0.2.exe");

  const winPort = getPlatformInfo({ platform: "win32", arch: "x64", isPackaged: true, env: { PORTABLE_EXECUTABLE_DIR: "C:\\Tools" } });
  assert.equal(winPort.isPortable, true);
  assert.equal(winPort.supportsAutoUpdate, false);
  assert.equal(pickReleaseAssetForPlatform(sampleAssets, winPort).name, "RSDW-Base-Builder-Portable-1.0.2.exe");

  const linAppImg = getPlatformInfo({ platform: "linux", arch: "x64", isPackaged: true, env: { APPIMAGE: "/home/u/RSDW.AppImage" } });
  assert.equal(linAppImg.osKey, "linux");
  assert.equal(linAppImg.updaterChannelFile, "latest-linux.yml");
  assert.equal(linAppImg.supportsAutoUpdate, true);
  assert.equal(pickReleaseAssetForPlatform(sampleAssets, linAppImg).name, "RSDW-Base-Builder-Linux-1.0.2-x64.AppImage");

  const macArm = getPlatformInfo({ platform: "darwin", arch: "arm64", isPackaged: true, env: {} });
  assert.equal(macArm.osKey, "macos");
  assert.equal(macArm.updaterChannelFile, "latest-mac.yml");
  assert.equal(macArm.supportsAutoUpdate, true);
  assert.equal(pickReleaseAssetForPlatform(sampleAssets, macArm).name, "RSDW-Base-Builder-macOS-1.0.2-arm64.dmg");

  // 2. Multi-game directories + generic kit folders + RAM/renderer performance config persistence
  const tmpApp = makeTempDir("rsdw-multi-cfg-");
  const tmpRoot = makeTempDir("rsdw-multi-dirs-");
  try {
    const gameA = path.join(tmpRoot, "SteamCopy", "RSDragonwilds");
    const gameB = path.join(tmpRoot, "XboxCopy", "RSDragonwilds");
    const defaultBuilderMods = path.join(tmpApp, "builder-mods");
    const genericKitDir = path.join(tmpRoot, "MyCustomKits");

    fs.mkdirSync(path.join(gameA, "Content", "Paks"), { recursive: true });
    fs.mkdirSync(path.join(gameB, "Content", "Paks"), { recursive: true });
    fs.mkdirSync(path.join(genericKitDir, "CastleKit"), { recursive: true });
    fs.writeFileSync(path.join(gameA, "Content", "Paks", "RSDragonwilds-Windows.pak"), "A");
    fs.writeFileSync(path.join(gameB, "Content", "Paks", "RSDragonwilds-WinGDK.pak"), "B");
    fs.writeFileSync(path.join(genericKitDir, "CastleKit", "CastleParts_P.utoc"), "CK");

    const saved = saveConfig(
      {
        gameInstallPaths: [
          { path: gameA, label: "Steam Test" },
          { path: gameB, label: "Xbox Test" },
        ],
        extraKitFolders: [{ path: genericKitDir, label: "My Custom Kits" }],
        performance: {
          maxHeapMb: 8192,
          hardwareAcceleration: "low-power",
          angleBackend: "vulkan",
          pixelRatioCap: 1.5,
          fpsLimit: 120,
          meshCacheLimit: 1000,
          antialias: false,
          pauseWhenUnfocused: true,
          reducedMotion: true,
        },
      },
      tmpApp
    );
    const reloaded = loadConfig(tmpApp);
    assert.equal(reloaded.gameInstallPaths.length, 2);
    assert.equal(reloaded.extraKitFolders.length, 1);
    assert.equal(reloaded.performance.maxHeapMb, 8192);
    assert.equal(reloaded.performance.hardwareAcceleration, "low-power");
    assert.equal(reloaded.performance.angleBackend, "vulkan");
    assert.equal(reloaded.performance.pixelRatioCap, 1.5);
    assert.equal(reloaded.performance.fpsLimit, 120);
    assert.equal(reloaded.performance.antialias, false);
    assert.equal(reloaded.performance.reducedMotion, true);
    assert.ok(saved);

    // Detect both custom saved game directories
    const detected = detectGameInstalls(reloaded.gameInstallPaths);
    assert.ok(detected.some((d) => path.resolve(d.gameRoot) === path.resolve(gameA) && d.platformLabel === "Steam Test"));
    assert.ok(detected.some((d) => path.resolve(d.gameRoot) === path.resolve(gameB) && d.platformLabel === "Xbox Test"));

    // Scan default builder mods + generic kit folder together
    const scan = scanBuilderModsDirectory(defaultBuilderMods, reloaded.extraKitFolders);
    assert.ok(scan.folders.length >= 2);
    const kit = scan.items.find((it) => it.name === "CastleKit");
    assert.ok(kit);
    assert.equal(kit.isFolderGroup, true);
    assert.equal(kit.pakCount, 1);
    assert.equal(path.resolve(kit.inputPath), path.resolve(path.join(genericKitDir, "CastleKit")));
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Companion API sends explicit Content-Length (never chunked), supports ?skipBridge=1 zero-loopback, and game-bridge applies hitch hysteresis", async () => {
  const http = require("node:http");
  const { createOfflineServer } = require("../src/offline-server");
  const { readLiveBridgeStateAsync } = require("../src/game-bridge");

  const tmpApp = makeTempDir("rsdw-bridge-stability-");
  let mockBridgeCalls = 0;
  let mockBridgeMode = "ok"; // "ok" | "slow_health_ok_ping" | "init"

  const mockBridge = http.createServer((req, res) => {
    mockBridgeCalls += 1;
    if (req.url === "/ping") {
      const body = Buffer.from(JSON.stringify({ ok: true, bridge_version: "2.9.1", engine_ticked: true }), "utf8");
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": body.length });
      res.end(body);
      return;
    }
    if (req.url === "/health") {
      if (mockBridgeMode === "slow_health_ok_ping") {
        // Simulate a brief UE5 hitch exceeding client timeout
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(503);
            res.end();
          }
        }, 600);
        return;
      }
      if (mockBridgeMode === "init") {
        const body = Buffer.from(JSON.stringify({ ok: false, bridge_version: "2.9.1", error: "Game engine still initializing" }), "utf8");
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": body.length });
        res.end(body);
        return;
      }
      const body = Buffer.from(
        JSON.stringify({
          ok: true,
          bridge_version: "2.9.1",
          in_world: true,
          can_spawn: true,
          map_name: "Ashenfall",
          x: 123,
          y: 456,
          z: 78,
        }),
        "utf8"
      );
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": body.length });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockBridge.listen(0, "127.0.0.1", resolve));
  const mockBridgePort = mockBridge.address().port;
  const mockBridgeUrl = `http://127.0.0.1:${mockBridgePort}`;

  const server = createOfflineServer({
    websiteDir,
    appDataRoot: tmpApp,
    includeGameZipScan: false,
    bridgeUrl: mockBridgeUrl,
  });
  const srvInfo = await server.start(0);

  try {
    // 1. Companion API /health?skipBridge=1 must send explicit Content-Length (NOT Transfer-Encoding: chunked) and make 0 calls to mockBridge!
    const callsBefore = mockBridgeCalls;
    const rawResp = await new Promise((resolve, reject) => {
      http
        .get(`${srvInfo.url}/api/companion/v1/health?skipBridge=1`, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            })
          );
        })
        .on("error", reject);
    });
    assert.equal(rawResp.status, 200);
    assert.ok(Number(rawResp.headers["content-length"]) > 10, "Expected explicit Content-Length header");
    assert.equal(rawResp.headers["transfer-encoding"], undefined, "Expected non-chunked HTTP response");
    assert.equal(mockBridgeCalls, callsBefore, "skipBridge=1 must not call back into native bridge");
    const parsed = JSON.parse(rawResp.body);
    assert.equal(parsed.ok, true);

    // 2. Also verify /api/mcp/health sends Content-Length (non-chunked)
    const mcpResp = await new Promise((resolve, reject) => {
      http
        .get(`${srvInfo.url}/api/mcp/health`, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        })
        .on("error", reject);
    });
    assert.equal(mcpResp.status, 200);
    assert.ok(Number(mcpResp.headers["content-length"]) > 5);
    assert.equal(mcpResp.headers["transfer-encoding"], undefined);

    // 3. Bridge client reads healthy in-world state, then survives a transient /health hitch via /ping + grace hysteresis!
    mockBridgeMode = "ok";
    const s1 = await readLiveBridgeStateAsync({ appDataRoot: tmpApp, bridgeUrl: mockBridgeUrl, gameRunning: true, timeoutMs: 500 });
    assert.equal(s1.online, true);
    assert.equal(s1.inWorld, true);
    assert.equal(s1.canSpawn, true);

    mockBridgeMode = "slow_health_ok_ping";
    const s2 = await readLiveBridgeStateAsync({ appDataRoot: tmpApp, bridgeUrl: mockBridgeUrl, gameRunning: true, timeoutMs: 180 });
    assert.equal(s2.online, true, "Must stay online during brief /health hitch when /ping responds");
    assert.equal(s2.inWorld, true, "Must keep recent in-world state during brief hitch");

    // 4. When game exits (skipHttp=true), hysteresis cache clears immediately so UI does not stay stuck online
    const s3 = await readLiveBridgeStateAsync({ appDataRoot: tmpApp, bridgeUrl: mockBridgeUrl, skipHttp: true, gameRunning: false });
    assert.equal(s3.online, false);

    // 5. Initializing response (ok:false before first tick) still reports online=true (In Menu/Loading) rather than No Heartbeat
    mockBridgeMode = "init";
    const s4 = await readLiveBridgeStateAsync({ appDataRoot: tmpApp, bridgeUrl: mockBridgeUrl, gameRunning: true, timeoutMs: 500 });
    assert.equal(s4.online, true);
    assert.equal(s4.inWorld, false);
  } finally {
    await server.stop();
    await new Promise((resolve) => mockBridge.close(resolve));
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("F6 Companion /buildings/scan and /buildings/export default to both Presets & Projects and emit real-time library sync event", async () => {
  const http = require("node:http");
  const { createOfflineServer } = require("../src/offline-server");
  const { listProjects, getProject } = require("../src/projects");
  const { listPresets } = require("../src/presets");

  const tmpApp = makeTempDir("rsdw-f6-export-sync-");
  const captureRequests = [];
  const libraryEvents = [];

  const mockBridge = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      if (req.url === "/capture" && req.method === "POST") {
        captureRequests.push(body);
        const payload = Buffer.from(
          JSON.stringify({
            ok: true,
            count: 2,
            instanced_count: 2,
            actor_count: 0,
            mode: body.mode || "connected",
            data: {
              schema: "rsdwtools.buildings.v1",
              name: "In-Game Capture",
              count: 2,
              pieces: [
                { piece_id: 1, piece_data_name: "BuildingPieceData /Game/Gameplay/Building/DA_Wood_Floor.DA_Wood_Floor", x: 0, y: 0, z: 0, yaw: 0 },
                { piece_id: 2, piece_data_name: "BuildingPieceData /TudorBuildingKit/Data/DA_Tudor_Wall.DA_Tudor_Wall", x: 300, y: 0, z: 0, yaw: 90 },
              ],
              items: [],
              actors: [],
            },
          }),
          "utf8"
        );
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": payload.length });
        res.end(payload);
        return;
      }
      const fallback = Buffer.from(JSON.stringify({ ok: true, in_world: true, can_spawn: true }), "utf8");
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": fallback.length });
      res.end(fallback);
    });
  });

  await new Promise((resolve) => mockBridge.listen(0, "127.0.0.1", resolve));
  const mockBridgeUrl = `http://127.0.0.1:${mockBridge.address().port}`;

  const server = createOfflineServer({
    websiteDir,
    appDataRoot: tmpApp,
    includeGameZipScan: false,
    bridgeUrl: mockBridgeUrl,
    onCompanionLibraryChanged: (ev) => libraryEvents.push(ev),
  });
  const srvInfo = await server.start(0);

  try {
    // 1. Scan preview returns count + modded info WITHOUT creating presets/projects
    const scanRes = await fetch(`${srvInfo.url}/api/companion/v1/buildings/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "radius", radiusCm: 2500 }),
    }).then((r) => r.json());
    assert.equal(scanRes.ok, true);
    assert.equal(scanRes.count, 2);
    assert.equal(scanRes.isModded, true);
    assert.deepEqual(scanRes.requiredMods, ["TudorBuildingKit"]);
    assert.equal(listProjects({ appDataRoot: tmpApp }).length, 0);

    // 2. Export defaults to saveAs="both", saves to BOTH Presets and Projects with proper build document, and emits real-time event!
    const expRes = await fetch(`${srvInfo.url}/api/companion/v1/buildings/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Live Cottage Test", mode: "connected", openInBuilder: true }),
    }).then((r) => r.json());
    assert.equal(expRes.ok, true);
    assert.equal(expRes.saveAs, "both");
    assert.equal(expRes.pieceCount, 2);
    assert.ok(expRes.preset?.id);
    assert.ok(expRes.project?.id);

    const savedProjects = listProjects({ appDataRoot: tmpApp });
    assert.equal(savedProjects.length, 1);
    assert.equal(savedProjects[0].piece_count, 2);
    assert.equal(savedProjects[0].is_modded, true);
    const loadedProj = getProject(expRes.project.id, { appDataRoot: tmpApp });
    assert.equal(loadedProj.buildJson.pieces.length, 2);

    const savedPresets = listPresets({ appDataRoot: tmpApp });
    assert.ok(savedPresets.some((p) => p.id === expRes.preset.id && p.name === "Live Cottage Test"));

    assert.equal(libraryEvents.length, 1);
    assert.equal(libraryEvents[0].name, "Live Cottage Test");
    assert.equal(libraryEvents[0].openInBuilder, true);
    assert.equal(libraryEvents[0].buildJson.pieces.length, 2);

    // 3. Newly exported build immediately shows at the top of /api/companion/v1/prefabs
    const pfRes = await fetch(`${srvInfo.url}/api/companion/v1/prefabs`).then((r) => r.json());
    assert.equal(pfRes.ok, true);
    assert.ok(pfRes.items.some((it) => it.kind === "preset" && it.name === "Live Cottage Test"));
    assert.ok(pfRes.items.some((it) => it.kind === "project" && it.name === "Live Cottage Test"));
  } finally {
    await server.stop();
    await new Promise((resolve) => mockBridge.close(resolve));
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("Download to My List, Favorites/Downloaded categories in Companion API, and loud Push error when bridge unreachable", async () => {
  const { createOfflineServer } = require("../src/offline-server");
  const { downloadRsdwBuildToLibrary } = require("../src/rsdwbuilds");
  const { sendSpawnBuildCommand } = require("../src/game-bridge");

  const tmpApp = makeTempDir("rsdw-dl-fav-");
  const libEvents = [];
  const server = createOfflineServer({
    websiteDir,
    appDataRoot: tmpApp,
    includeGameZipScan: false,
    onCompanionLibraryChanged: (ev) => libEvents.push(ev),
  });
  const srvInfo = await server.start(0);

  const mockFetch = async (url) => {
    if (String(url).endsWith(".json")) {
      return {
        ok: true,
        status: 200,
        headers: new Map([["content-type", "application/json"]]),
        json: async () => ({
          schema: "rsdwtools.buildings.v1",
          name: "River Watchtower",
          count: 1,
          pieces: [
            { piece_id: 1, piece_data_name: "BuildingPieceData /Game/Gameplay/Building/DA_Wood_Floor.DA_Wood_Floor", x: 0, y: 0, z: 0, yaw: 0 },
          ],
          items: [],
          actors: [],
        }),
      };
    }
    // 1x1 PNG cover image
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
      "base64"
    );
    return {
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    };
  };

  try {
    // 1. Download an RSDWBuilds prefab into local Downloaded library
    const dl = await downloadRsdwBuildToLibrary(
      {
        id: "rsdwbuilds:prefabs:river-watchtower",
        dataset: "prefabs",
        slug: "river-watchtower",
        name: "River Watchtower",
        author: "CommunityArchitect",
        description: "Compact stone watchtower",
        download_url: "https://rsdwbuilds.com/data/prefabs/river-watchtower/tower.json",
        cover_url: "https://rsdwbuilds.com/data/prefabs/river-watchtower/cover.png",
        page_url: "https://rsdwbuilds.com/prefabs/?q=river-watchtower",
      },
      { appDataRoot: tmpApp, fetchImpl: mockFetch }
    );
    assert.equal(dl.ok, true);
    assert.equal(dl.preset.downloaded, true);
    assert.equal(dl.preset.source_id, "rsdwbuilds:prefabs:river-watchtower");
    assert.ok(dl.preset.cover_file.endsWith(".png"));

    // 2. Downloaded prefab immediately appears in Companion API /prefabs?downloaded=true
    const dlList = await fetch(`${srvInfo.url}/api/companion/v1/prefabs?downloaded=true`).then((r) => r.json());
    assert.equal(dlList.ok, true);
    assert.ok(dlList.items.some((it) => it.id === dl.preset.id && it.downloaded === true));

    // 3. Toggle Favorite via Companion API -> persists & emits live sync event & filters under ?favorite=true
    const favRes = await fetch(`${srvInfo.url}/api/companion/v1/prefabs/favorite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: dl.preset.id, favorite: true }),
    }).then((r) => r.json());
    assert.equal(favRes.ok, true);
    assert.equal(favRes.favorite, true);
    assert.ok(libEvents.some((e) => e.reason === "companion-favorite" && e.id === dl.preset.id && e.favorite === true));

    const favList = await fetch(`${srvInfo.url}/api/companion/v1/prefabs?favorite=true`).then((r) => r.json());
    assert.equal(favList.ok, true);
    assert.ok(favList.items.some((it) => it.id === dl.preset.id && it.favorite === true));

    // 4. sendSpawnBuildCommand throws a clear error instead of silently succeeding when bridge is unreachable
    await assert.rejects(
      () =>
        sendSpawnBuildCommand({
          buildJson: { schema: "rsdwtools.buildings.v1", pieces: [{ piece_id: 1, x: 0, y: 0, z: 0 }] },
          appDataRoot: tmpApp,
          bridgeUrl: "http://127.0.0.1:1",
        }),
      /Push failed — could not reach in-game RSDWBuilderBridge/
    );

    // 5. Direct-AppData Bridge v3.0.0 notify-changed endpoint triggers real-time Desktop App sync & loads buildJson when openInBuilder=true
    const notifyRes = await fetch(`${srvInfo.url}/api/companion/v1/notify-changed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: "companion-export",
        name: "River Watchtower",
        pieceCount: 1,
        saveAs: "preset",
        presetId: dl.preset.id,
        openInBuilder: true,
      }),
    }).then((r) => r.json());
    assert.equal(notifyRes.ok, true);
    assert.equal(notifyRes.notified, true);
    assert.equal(notifyRes.openInBuilder, true);
    const openEvt = libEvents.find((e) => e.reason === "companion-export" && e.openInBuilder === true);
    assert.ok(openEvt && openEvt.buildJson && Array.isArray(openEvt.buildJson.pieces) && openEvt.buildJson.pieces.length === 1);
  } finally {
    await server.stop();
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});

test("Standalone Companion Mod packager & independent updater verify SHA-256 and deploy without app update", async () => {
  const { checkCompanionUpdate, downloadAndInstallCompanionUpdate } = require("../src/companion-updater");
  const { execFileSync } = require("node:child_process");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rsdw-comp-upd-"));
  const distDir = path.join(tmpRoot, "dist");
  const appData = path.join(tmpRoot, "appdata");
  const fakeGame = path.join(tmpRoot, "RSDragonwilds");
  const modsDir = path.join(fakeGame, "Binaries", "Win64", "ue4ss", "Mods");
  fs.mkdirSync(path.join(modsDir, "SettingsMenu"), { recursive: true });
  fs.writeFileSync(path.join(modsDir, "SettingsMenu", "enabled.txt"), "", "utf8");
  fs.writeFileSync(path.join(modsDir, "mods.txt"), "; Built-in keybinds\nKeybinds : 1\n", "utf8");

  try {
    // 1. Package standalone Companion ZIP + manifest
    const pkgScript = path.resolve(__dirname, "..", "..", "companion", "package-companion.mjs");
    execFileSync(process.execPath, [pkgScript, "--out", distDir, "--tag", "companion-v9.9.9"], { stdio: "pipe" });
    const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "companion-manifest.json"), "utf8"));
    assert.equal(manifest.schema, "RSDWCompanion.Manifest.v1");
    assert.ok(manifest.sha256 && manifest.sha256.length === 64);
    const zipBytes = fs.readFileSync(path.join(distDir, manifest.assetName));

    // Mock a newer v9.9.9 companion release on GitHub
    const remoteManifest = { ...manifest, version: "9.9.9", assetName: "RSDW-Companion-Mod-v9.9.9.zip" };
    const mockFetch = async (url) => {
      if (String(url).includes("/releases?per_page=")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              tag_name: "companion-v9.9.9",
              draft: false,
              html_url: "https://github.com/gh0sted5456-us/RSDWBaseBuilder/releases/tag/companion-v9.9.9",
              assets: [
                { name: "companion-manifest.json", browser_download_url: "https://mock.local/companion-manifest.json", size: 400 },
                { name: "RSDW-Companion-Mod-v9.9.9.zip", browser_download_url: "https://mock.local/companion.zip", size: zipBytes.length },
              ],
            },
          ],
        };
      }
      if (String(url).endsWith("companion-manifest.json")) {
        return { ok: true, status: 200, json: async () => remoteManifest };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength),
      };
    };

    // 2. Check detects standalone v9.9.9 update
    const chk = await checkCompanionUpdate({
      appDataRoot: appData,
      installs: [{ gameRoot: fakeGame }],
      fetchImpl: mockFetch,
    });
    assert.equal(chk.ok, true);
    assert.equal(chk.updateAvailable, true);
    assert.equal(chk.latestVersion, "9.9.9");

    // 3. Download verifies SHA-256 and deploys directly into game UE4SS + Settings Menu /paks
    const inst = await downloadAndInstallCompanionUpdate({
      appDataRoot: appData,
      installs: [{ gameRoot: fakeGame }],
      checkResult: chk,
      fetchImpl: mockFetch,
    });
    assert.equal(inst.ok, true);
    assert.equal(inst.deployed.length, 1);
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "dlls", "main.dll")));
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "icon.png")));
    assert.ok(fs.existsSync(path.join(modsDir, "RSDWBuilderBridge", "paks", "RSDWBuilderBridge_P.utoc")));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Bridge status report exposes failed piece counts & sendRetryFailedCommand posts /retry-failed", async () => {
  const { sendRetryFailedCommand, readLiveBridgeStateAsync } = require("../src/game-bridge");
  let retryBody = null;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c.toString("utf8"); });
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          bridge_type: "native_dll",
          bridge_version: "3.0.5",
          in_world: true,
          can_spawn: true,
          status: {
            state: "complete_with_errors",
            build_name: "OSRS Fountain 2",
            total: 397,
            dispatched: 392,
            failed: 5,
            failed_retryable: 5,
            skipped: 0,
            recovered_on_retry: 2,
            failed_samples: ["SM_StoneWall x3", "Item_Barrel x2"],
            message: "Spawned 392 object(s) (5 failed, 0 skipped)",
          },
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/retry-failed") {
        retryBody = JSON.parse(body || "{}");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, request_id: "retry-123", total: 5 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const bridgeUrl = `http://127.0.0.1:${port}`;
  try {
    const live = await readLiveBridgeStateAsync({ bridgeUrl });
    assert.equal(live.online, true);
    assert.equal(live.status.state, "complete_with_errors");
    assert.equal(live.status.failed, 5);
    assert.equal(live.status.failed_retryable, 5);
    assert.equal(live.status.build_name, "OSRS Fountain 2");
    assert.deepEqual(live.status.failed_samples, ["SM_StoneWall x3", "Item_Barrel x2"]);

    const retry = await sendRetryFailedCommand({ zLiftCm: 0.75, bridgeUrl });
    assert.equal(retry.ok, true);
    assert.equal(retry.total, 5);
    assert.equal(retryBody.z_lift_cm, 0.75);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("sendPurgeAreaCommand (dry_run + purge) and sendClearPropsCommand post expected bridge payloads", async () => {
  const { sendPurgeAreaCommand, sendClearPropsCommand } = require("../src/game-bridge");
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c.toString("utf8"); });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      seen.push({ url: req.url, body: parsed });
      if (req.method === "POST" && req.url === "/purge-area") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          dry_run: Boolean(parsed.dry_run),
          radius_cm: parsed.radius_cm,
          buildings_count: 14,
          actors_count: 2,
          props_count: 9,
          world_items_count: 3,
          ghosts_count: 1,
          buildings_deleted: parsed.dry_run ? 0 : 14,
          actors_deleted: parsed.dry_run ? 0 : 2,
          props_deleted: parsed.dry_run ? 0 : 9,
          world_items_deleted: parsed.dry_run ? 0 : 3,
          ghosts_deleted: parsed.dry_run ? 0 : 1,
          total: 29,
          deleted: parsed.dry_run ? 0 : 29,
          destroy_fn_sig: "GBM::DestroyBuildingPiece(IntProperty PieceID@0x0) [4B]",
          message: parsed.dry_run ? "Found 29 target(s) within 15m" : "Purged 29 object(s) within 15m",
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/clear-props") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          deleted: 11,
          props_deleted: 9,
          world_items_deleted: 2,
          radius_cm: parsed.radius_cm,
          message: "Cleared 11 decorative prop(s) (9 static props, 2 stuck world items)",
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const bridgeUrl = `http://127.0.0.1:${port}`;
  try {
    const scan = await sendPurgeAreaCommand({
      radiusCm: 1500,
      includeBuildings: true,
      includeDecorations: true,
      includeGhosts: true,
      dryRun: true,
      bridgeUrl,
    });
    assert.equal(scan.ok, true);
    assert.equal(scan.dryRun, true);
    assert.equal(scan.total, 29);
    assert.equal(scan.deleted, 0);
    assert.equal(scan.propsCount, 9);
    assert.equal(scan.buildingsCount, 14);
    assert.equal(seen[0].url, "/purge-area");
    assert.equal(seen[0].body.dry_run, true);
    assert.equal(seen[0].body.radius_cm, 1500);

    const purged = await sendPurgeAreaCommand({
      radiusCm: 1500,
      includeBuildings: true,
      includeDecorations: true,
      includeGhosts: true,
      dryRun: false,
      bridgeUrl,
    });
    assert.equal(purged.ok, true);
    assert.equal(purged.dryRun, false);
    assert.equal(purged.deleted, 29);
    assert.equal(purged.propsDeleted, 9);
    assert.equal(purged.buildingsDeleted, 14);

    const cleared = await sendClearPropsCommand({ radiusCm: 5000, bridgeUrl });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.deleted, 11);
    assert.equal(cleared.propsDeleted, 9);
    assert.equal(cleared.worldItemsDeleted, 2);
    assert.equal(seen[2].url, "/clear-props");
    assert.equal(seen[2].body.radius_cm, 5000);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("Co-Op LAN/Public-IP engine: PIN auth, WebSocket delta sync, locks, spectator guard, mod asset streaming & autosave", async () => {
  const {
    CoopHostServer,
    CoopGuestClient,
    parseCoopAddress,
    guessDefaultGateway,
    testCoopEndpoint,
  } = require("../src/coop-engine");

  assert.deepEqual(parseCoopAddress("rsdw-coop://192.168.1.44:47999"), { host: "192.168.1.44", port: 47999, pin: "" });
  assert.deepEqual(parseCoopAddress("rsdw://73.42.10.5:47840#4821"), { host: "73.42.10.5", port: 47840, pin: "4821" });
  assert.deepEqual(parseCoopAddress("73.42.10.5:47840 PIN:9911"), { host: "73.42.10.5", port: 47840, pin: "9911" });
  assert.deepEqual(parseCoopAddress("build.example.com"), { host: "build.example.com", port: 47840, pin: "" });
  assert.equal(guessDefaultGateway([{ address: "192.168.50.77" }]), "192.168.50.1");

  const tmpRoot = makeTempDir("rsdw-coop-test-");
  const modDir = path.join(tmpRoot, "mods", "demo_kit");
  fs.mkdirSync(path.join(modDir, "models"), { recursive: true });
  fs.writeFileSync(path.join(modDir, "models", "wall.glb"), Buffer.from("glTF-coop-stream-bytes"));
  fs.writeFileSync(
    path.join(tmpRoot, "mods", "registry.json"),
    JSON.stringify({
      kits: [{ kit_id: "demo_kit", kit_name: "Demo Co-Op Kit", version: "1.0.0", enabled: true, piece_count: 1 }],
    })
  );
  fs.writeFileSync(
    path.join(modDir, "manifest.json"),
    JSON.stringify({ kit_id: "demo_kit", kit_name: "Demo Co-Op Kit", version: "1.0.0", enabled: true, piece_count: 1 })
  );
  fs.writeFileSync(
    path.join(modDir, "targets.json"),
    JSON.stringify([
      {
        target_id: "mod:demo_kit:wall",
        display_name: "Demo Mod Wall",
        asset_kind: "building_piece",
        mod_kit_id: "demo_kit",
        components: [{ name: "Mesh", mod_model_url: "/mods/demo_kit/models/wall.glb" }],
        is_modded: true,
      },
    ])
  );
  const savePath = path.join(tmpRoot, "coop-autosave.json");

  const host = new CoopHostServer({
    roomName: "Guild Hall Co-Op",
    hostName: "Tat",
    port: 0,
    bindHost: "127.0.0.1",
    pin: "7742",
    lanBroadcast: false,
    appDataRoot: tmpRoot,
    autosavePath: savePath,
    initialSnapshot: {
      build_name: "Guild Hall",
      placements: [
        {
          uid: "piece-1",
          target_id: "building_piece:T1_Floor",
          state: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 },
        },
      ],
    },
  });

  const g1 = new CoopGuestClient();
  const g2 = new CoopGuestClient();
  try {
    const info = await host.start();
    assert.equal(info.ok, true);
    assert.ok(info.port > 0);

    // 1. Reachability ping
    const ping = await testCoopEndpoint("127.0.0.1", info.port);
    assert.equal(ping.ok, true);
    assert.equal(ping.info.roomName, "Guild Hall Co-Op");
    assert.equal(ping.info.hasPin, true);

    // 2. Wrong PIN rejected
    await assert.rejects(
      () => g1.connect({ host: "127.0.0.1", port: info.port, pin: "0000", name: "J4S" }),
      /Incorrect Room PIN/i
    );

    // 3. Valid PIN connects, delivers snapshot & streamable host mod kits
    const j1 = await g1.connect({ host: "127.0.0.1", port: info.port, pin: "7742", name: "J4S" });
    assert.equal(j1.ok, true);
    assert.equal(j1.snapshot.placements.length, 1);
    assert.equal(j1.snapshot.placements[0].uid, "piece-1");
    assert.equal(j1.remoteKits.targets.length, 1);
    assert.equal(j1.remoteKits.targets[0].components[0].mod_model_url, "/coop-remote/demo_kit/models/wall.glb");

    // 4. Stream host mod asset via /coop/mod-asset & verify traversal blocked
    const assetRes = await fetch(`http://127.0.0.1:${info.port}/coop/mod-asset/demo_kit/models/wall.glb?token=${encodeURIComponent(g1.token)}`);
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), "glTF-coop-stream-bytes");
    const badRes = await fetch(`http://127.0.0.1:${info.port}/coop/mod-asset/demo_kit/../../secret.txt?token=${encodeURIComponent(g1.token)}`);
    assert.ok(badRes.status === 400 || badRes.status === 404);

    // 5. Second guest joins; live op from g1 propagates to host and g2
    await g2.connect({ host: "127.0.0.1", port: info.port, pin: "7742", name: "Builder2" });
    const g2OpPromise = new Promise((resolve) => {
      g2.on("event", (ev) => { if (ev.type === "op") resolve(ev); });
    });
    g1.sendOp({
      kind: "add",
      record: {
        uid: "piece-2",
        target_id: "mod:demo_kit:wall",
        state: { x: 250, y: 0, z: 0, pitch: 0, yaw: 90, roll: 0, scale_x: 1, scale_y: 1, scale_z: 1 },
      },
    });
    const received = await g2OpPromise;
    assert.equal(received.op.kind, "add");
    assert.equal(received.op.record.uid, "piece-2");
    assert.equal(host.state.placements.size, 2);

    // 6. Spectator role blocks write ops cleanly
    host.setPeerRole(g2.self.peerId, "spectator");
    const errPromise = new Promise((resolve) => {
      g2.on("event", (ev) => { if (ev.type === "error") resolve(ev); });
    });
    g2.sendOp({ kind: "remove", uid: "piece-1" });
    const errEv = await errPromise;
    assert.match(errEv.error, /Spectators/i);
    assert.equal(host.state.placements.has("piece-1"), true);

    // 7. Autosave persists canonical Co-Op snapshot to disk
    assert.equal(host.saveSnapshotToDisk(), true);
    const saved = JSON.parse(fs.readFileSync(savePath, "utf8"));
    assert.equal(saved.snapshot.placements.length, 2);
  } finally {
    await g1.disconnect();
    await g2.disconnect();
    await host.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("CoopLanPresence broadcasts & discovers open PCs on LAN, sends direct invites, and clears on bye", async () => {
  const { CoopLanPresence, getLanBroadcastTargets, DEFAULT_LAN_MULTICAST_ADDR } = require("../src/coop-engine");
  const targets = getLanBroadcastTargets();
  assert.ok(targets.includes("255.255.255.255"));
  assert.ok(targets.includes(DEFAULT_LAN_MULTICAST_ADDR));

  const portA = 47941 + Math.floor(Math.random() * 400);
  const portB = portA + 1;
  let hostRoom = null;
  const pcA = new CoopLanPresence({
    discoveryPort: portA,
    sendPort: portB,
    instanceId: "inst-pc-a",
    hostname: "GAMING-PC",
    builderName: "Tat",
    appVersion: "1.0.12",
    explicitTargets: ["127.0.0.1"],
    beaconIntervalMs: 1000,
    getHostSummary: () => hostRoom,
  });
  const pcB = new CoopLanPresence({
    discoveryPort: portB,
    sendPort: portA,
    instanceId: "inst-pc-b",
    hostname: "LAPTOP-PC",
    builderName: "J4S",
    appVersion: "1.0.12",
    explicitTargets: ["127.0.0.1"],
    beaconIntervalMs: 1000,
  });

  try {
    const aSeesB = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("PC A did not discover PC B")), 4000);
      pcA.on("update", (snap) => {
        if (snap.peers.some((p) => p.instanceId === "inst-pc-b")) { clearTimeout(t); resolve(snap); }
      });
    });
    const bSeesA = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("PC B did not discover PC A")), 4000);
      pcB.on("update", (snap) => {
        if (snap.peers.some((p) => p.instanceId === "inst-pc-a")) { clearTimeout(t); resolve(snap); }
      });
    });

    pcA.updateMeta({ buildName: "Village Cottage", pieceCount: 49 });
    await pcA.start();
    await pcB.start();

    const [snapA, snapB] = await Promise.all([aSeesB, bSeesA]);
    assert.equal(snapA.peers.find((p) => p.instanceId === "inst-pc-b").hostname, "LAPTOP-PC");
    const seenA = snapB.peers.find((p) => p.instanceId === "inst-pc-a");
    assert.equal(seenA.builderName, "Tat");
    assert.equal(seenA.buildName, "Village Cottage");
    assert.equal(seenA.pieceCount, 49);
    assert.equal(seenA.status, "online");

    // Flip PC A to hosting and send a direct 1-click LAN invite to PC B
    hostRoom = { roomId: "room-42", roomName: "Village Cottage Co-Op", port: 47840, hasPin: true, playerCount: 1, maxPlayers: 8, pieceCount: 49, moddedKitCount: 2 };
    const bGotInvite = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("PC B did not receive LAN invite")), 4000);
      pcB.once("invite", (inv) => { clearTimeout(t); resolve(inv); });
    });
    const sendRes = pcA.sendInvite({
      targetIp: "127.0.0.1",
      targetPort: portB,
      targetInstanceId: "inst-pc-b",
      roomName: hostRoom.roomName,
      port: 47840,
      pin: "4821",
      pieceCount: 49,
      moddedKitCount: 2,
    });
    assert.equal(sendRes.ok, true);
    const inv = await bGotInvite;
    assert.equal(inv.fromName, "Tat");
    assert.equal(inv.roomName, "Village Cottage Co-Op");
    assert.equal(inv.pin, "4821");

    // Turning off discoverable sends RSDW_LAN_BYE_V1 and removes PC A from PC B immediately
    const bRemovedA = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("PC B did not clear PC A on bye")), 4000);
      pcB.on("update", (snap) => {
        if (!snap.peers.some((p) => p.instanceId === "inst-pc-a")) { clearTimeout(t); resolve(snap); }
      });
    });
    pcA.setDiscoverable(false);
    await bRemovedA;
  } finally {
    pcA.stop();
    pcB.stop();
  }
});

test("Region-aware privacy notices (NA/CA/EU/INTL) and installer-prefs Online/LAN handoff", () => {
  const { classifyPrivacyRegion, getPrivacyNotice } = require("../src/privacy-notices");
  const { loadConfig, saveConfig } = require("../src/appdata");

  assert.equal(classifyPrivacyRegion("US"), "NA");
  assert.equal(classifyPrivacyRegion("en-US"), "NA");
  assert.equal(classifyPrivacyRegion("CA"), "CA");
  assert.equal(classifyPrivacyRegion("fr-CA"), "CA");
  assert.equal(classifyPrivacyRegion("DE"), "EU");
  assert.equal(classifyPrivacyRegion("en-GB"), "EU");
  assert.equal(classifyPrivacyRegion("fr-FR"), "EU");
  assert.equal(classifyPrivacyRegion("JP"), "INTL");

  assert.equal(getPrivacyNotice("EU").defaultOnlineOptIn, false);
  assert.equal(getPrivacyNotice("CA").defaultOnlineOptIn, false);
  assert.equal(getPrivacyNotice("NA").defaultOnlineOptIn, true);
  assert.match(getPrivacyNotice("EU").summary, /GDPR/i);
  assert.match(getPrivacyNotice("CA").summary, /PIPEDA/i);
  assert.match(getPrivacyNotice("NA").summary, /CCPA/i);

  const tmpRoot = makeTempDir("rsdw-privacy-handoff-");
  try {
    fs.writeFileSync(
      path.join(tmpRoot, "installer-prefs.json"),
      JSON.stringify({
        bridgePakMode: "settings_menu",
        onlineEnabled: false,
        lanDiscoverable: true,
        privacyRegion: "EU",
        privacyConsentVersion: "2026-1",
      })
    );
    const cfg = loadConfig(tmpRoot);
    assert.equal(cfg.bridgePakMode, "settings_menu");
    assert.equal(cfg.onlineEnabled, false);
    assert.equal(cfg.offlineMode, true);
    assert.equal(cfg.lanDiscoverable, true);
    assert.equal(cfg.privacyRegion, "EU");
    assert.equal(cfg.privacyConsentVersion, "2026-1");
    assert.equal(fs.existsSync(path.join(tmpRoot, "installer-prefs.json")), false);

    // Toggling onlineEnabled true syncs offlineMode false
    const updated = saveConfig({ onlineEnabled: true }, tmpRoot);
    assert.equal(updated.onlineEnabled, true);
    assert.equal(updated.offlineMode, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Project Room per-room mod filtering, Nexus links in /coop/ping, host kit .zip sync & broadcast", async () => {
  const { CoopHostServer, CoopGuestClient, testCoopEndpoint, downloadCoopKitZip } = require("../src/coop-engine");
  const { loadDropInZipKits } = require("../src/zip-kits");

  const hostAppData = makeTempDir("rsdw-room-mods-host-");
  const clientAppData = makeTempDir("rsdw-room-mods-client-");

  const seedKit = (id, name, nexusModId) => {
    const dir = path.join(hostAppData, "mods", id);
    fs.mkdirSync(path.join(dir, "models"), { recursive: true });
    fs.writeFileSync(path.join(dir, "models", "piece.glb"), Buffer.from(`glTF-${id}-mesh`));
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        kit_id: id,
        kit_name: name,
        version: "1.4.0",
        author: "KitAuthor",
        enabled: true,
        piece_count: 1,
        nexus_mod_id: nexusModId,
        nexus_url: `https://www.nexusmods.com/runescapedragonwilds/mods/${nexusModId}`,
      })
    );
    fs.writeFileSync(
      path.join(dir, "targets.json"),
      JSON.stringify([
        {
          target_id: `mod:${id}:piece`,
          display_name: `${name} Wall`,
          asset_kind: "building_piece",
          asset_stem: "piece",
          catalog_path: "Walls",
          mod_kit_id: id,
          components: [{ name: "Mesh", type: "static_mesh", gltf_path: "models/piece.glb", mod_model_url: `/mods/${id}/models/piece.glb` }],
          is_modded: true,
        },
      ])
    );
    fs.writeFileSync(path.join(dir, "snaps.json"), "{}");
  };

  seedKit("kit_alpha", "Alpha Castle Kit", 1083);
  seedKit("kit_beta", "Beta Unused Kit", 9999);
  fs.writeFileSync(
    path.join(hostAppData, "mods", "registry.json"),
    JSON.stringify({
      kits: [
        { kit_id: "kit_alpha", kit_name: "Alpha Castle Kit", version: "1.4.0", enabled: true, piece_count: 1, nexus_mod_id: 1083, nexus_url: "https://www.nexusmods.com/runescapedragonwilds/mods/1083" },
        { kit_id: "kit_beta", kit_name: "Beta Unused Kit", version: "1.4.0", enabled: true, piece_count: 1, nexus_mod_id: 9999, nexus_url: "https://www.nexusmods.com/runescapedragonwilds/mods/9999" },
      ],
    })
  );

  const host = new CoopHostServer({
    roomName: "Castle Project Room",
    hostName: "Tat",
    port: 0,
    bindHost: "127.0.0.1",
    pin: "5512",
    lanBroadcast: false,
    appDataRoot: hostAppData,
    allowedKitIds: ["kit_alpha"], // Only kit_alpha enabled for this Project Room!
    allowKitZipSync: true,
  });
  const guest = new CoopGuestClient();

  try {
    const info = await host.start();
    const ping = await testCoopEndpoint("127.0.0.1", info.port);
    assert.equal(ping.ok, true);
    assert.equal(ping.info.allowKitZipSync, true);
    assert.equal(ping.info.roomMods.length, 1);
    assert.equal(ping.info.roomMods[0].kit_id, "kit_alpha");
    assert.equal(ping.info.roomMods[0].nexus_url, "https://www.nexusmods.com/runescapedragonwilds/mods/1083");

    const clientBuilderMods = path.join(clientAppData, "builder-mods");
    // Wrong PIN blocked
    await assert.rejects(
      () => downloadCoopKitZip({ host: "127.0.0.1", port: info.port, pin: "0000", kitId: "kit_alpha", destDir: clientBuilderMods }),
      /Incorrect Room PIN/i
    );
    // Disabled/non-room kit blocked even with valid PIN
    await assert.rejects(
      () => downloadCoopKitZip({ host: "127.0.0.1", port: info.port, pin: "5512", kitId: "kit_beta", destDir: clientBuilderMods }),
      /not enabled in this Project Room/i
    );

    // Valid PIN downloads portable .rsdwbuilder.zip straight into client's builder-mods folder
    let sawProgress = false;
    const dl = await downloadCoopKitZip({
      host: "127.0.0.1",
      port: info.port,
      pin: "5512",
      kitId: "kit_alpha",
      destDir: clientBuilderMods,
      onProgress: () => { sawProgress = true; },
    });
    assert.equal(dl.ok, true);
    assert.equal(sawProgress, true);
    assert.ok(fs.existsSync(dl.zipPath) && dl.bytes > 100);

    // Client's drop-in ZIP loader picks up the synced kit immediately with zero extraction!
    const loaded = loadDropInZipKits({ appDataRoot: clientAppData, includeGameInstall: false });
    assert.ok(loaded.kits.some((k) => k.kit_id === "kit_alpha"));
    assert.ok(loaded.targets.some((t) => t.display_name === "Alpha Castle Kit Wall"));

    // Host broadcasts kit .zip offer to connected client over WebSocket
    await guest.connect({ host: "127.0.0.1", port: info.port, pin: "5512", name: "J4S" });
    const offerPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Did not receive kit_zip_broadcast")), 3000);
      guest.on("event", (ev) => {
        if (ev.type === "kit_zip_broadcast") { clearTimeout(t); resolve(ev); }
      });
    });
    const bcast = host.broadcastKitZipOffer();
    assert.equal(bcast.ok, true);
    assert.equal(bcast.count, 1);
    const receivedOffer = await offerPromise;
    assert.equal(receivedOffer.kits[0].kit_id, "kit_alpha");
  } finally {
    await guest.disconnect();
    await host.stop();
    fs.rmSync(hostAppData, { recursive: true, force: true });
    fs.rmSync(clientAppData, { recursive: true, force: true });
  }
});

test("Co-Op presence persists across lock/chat updates and live player sphere colors sync bidirectionally", async () => {
  const { CoopHostServer, CoopGuestClient } = require("../src/coop-engine.js");
  const host = new CoopHostServer({
    roomName: "POV Presence Room",
    hostName: "Alice",
    port: 0,
    bindHost: "127.0.0.1",
    lanBroadcast: false,
  });
  const guest = new CoopGuestClient();
  try {
    const info = await host.start();
    await guest.connect({ host: "127.0.0.1", port: info.port, name: "Bob" });

    // 1. Host sends camera presence (including navMode) -> Guest stores it inside guest.peers
    const presEv = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Did not receive host presence")), 3000);
      guest.on("event", (ev) => {
        if (ev.type === "presence" && ev.peerId === "host") { clearTimeout(t); resolve(ev); }
      });
    });
    host.updateHostPresence({ camera: { x: 100, y: 200, z: 300, tx: 100, ty: 800, tz: 300, navMode: "fly" } });
    await presEv;
    const hostPeerOnGuest = guest.peers.find((p) => p.peerId === "host");
    assert.equal(hostPeerOnGuest?.camera?.x, 100);
    assert.equal(hostPeerOnGuest?.camera?.navMode, "fly");

    // 2. Subsequent chat/locks events MUST NOT wipe cached peer camera on guest
    const chatEv = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Did not receive chat")), 3000);
      guest.on("event", (ev) => {
        if (ev.type === "chat") { clearTimeout(t); resolve(ev); }
      });
    });
    host.sendHostChat("Watch my build angle!");
    await chatEv;
    assert.equal(guest.peers.find((p) => p.peerId === "host")?.camera?.z, 300);

    // 3. Guest updates their 3D sphere color -> Host & Guest both sync color live
    const hostColorEv = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Host did not receive guest color")), 3000);
      host.on("event", (ev) => {
        if (ev.type === "peer_color" && ev.color === "#f472b6") { clearTimeout(t); resolve(ev); }
      });
    });
    const guestColorAck = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Guest did not receive color broadcast")), 3000);
      guest.on("event", (ev) => {
        if (ev.type === "peer_color" && ev.color === "#f472b6") { clearTimeout(t); resolve(ev); }
      });
    });
    assert.equal(guest.sendColor("#f472b6"), true);
    await Promise.all([hostColorEv, guestColorAck]);
    assert.equal(host.getPublicPeerList().find((p) => p.peerId === guest.self.peerId)?.color, "#f472b6");

    // 4. Host updates their 3D sphere color -> Guest receives it without losing host camera
    const hostSetColorEv = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Guest did not receive host color")), 3000);
      guest.on("event", (ev) => {
        if (ev.type === "peer_color" && ev.peerId === "host" && ev.color === "#34d399") { clearTimeout(t); resolve(ev); }
      });
    });
    assert.equal(host.setHostColor("#34d399"), true);
    await hostSetColorEv;
    const updatedHostPeer = guest.peers.find((p) => p.peerId === "host");
    assert.equal(updatedHostPeer?.color, "#34d399");
    assert.equal(updatedHostPeer?.camera?.x, 100);
  } finally {
    await guest.disconnect();
    await host.stop();
  }
});

test("Workspace Profiles isolate test kits/projects from Main, overlay Main read-only, detect collisions, promote, and reset cleanly", () => {
  const {
    createWorkspaceProfile,
    setActiveWorkspaceProfile,
    updateWorkspaceProfile,
    resetWorkspaceProfile,
    deleteWorkspaceProfile,
    listWorkspaceProfiles,
    ensureAppDataDirs,
  } = require("../src/appdata.js");
  const {
    listInstalledKits,
    loadMergedModCatalog,
    analyzeProfileImpact,
    promoteKitToMain,
  } = require("../src/mod-diff.js");
  const { saveProject, listProjects } = require("../src/projects.js");

  const appData = makeTempDir("rsdw-profiles-test-");
  try {
    // 1. Seed Main Workspace with 1 installed kit + 1 Main project
    const mainPaths = ensureAppDataDirs(appData, "main");
    const mainKitDir = path.join(mainPaths.modsDir, "castle_main");
    fs.mkdirSync(mainKitDir, { recursive: true });
    fs.writeFileSync(
      path.join(mainKitDir, "manifest.json"),
      JSON.stringify({ kit_id: "castle_main", kit_name: "Castle Main", version: "1.0.0", enabled: true, piece_count: 1 })
    );
    fs.writeFileSync(
      path.join(mainKitDir, "targets.json"),
      JSON.stringify([
        {
          target_id: "mod:castle_main:wall_stone",
          display_name: "Castle Stone Wall",
          asset_kind: "building_piece",
          mod_kit_id: "castle_main",
          mod_kit_name: "Castle Main",
          export: {
            piece_data_name: "BuildingPieceData /Game/Mods/CastleMain/DA_Wall_Stone.DA_Wall_Stone",
            class_name: "BlueprintGeneratedClass /Game/Mods/CastleMain/BP_Wall_Stone.BP_Wall_Stone_C",
          },
        },
      ])
    );
    fs.writeFileSync(path.join(mainKitDir, "snaps.json"), "{}");
    fs.writeFileSync(
      mainPaths.modsRegistryFile,
      JSON.stringify({ kits: [{ kit_id: "castle_main", kit_name: "Castle Main", version: "1.0.0", enabled: true, piece_count: 1 }] })
    );
    saveProject({ name: "Main Cathedral", buildJson: { schema: "rsdwtools.buildings.v1", pieces: [] } }, { appDataRoot: appData });
    assert.equal(listProjects({ appDataRoot: appData }).length, 1);

    // 2. Create & activate a Testing Sandbox with inheritMainKits=true
    const created = createWorkspaceProfile(
      { name: "Agent Kit Test", kind: "agent", inheritMainKits: true, activate: true },
      appData
    );
    assert.equal(created.activeProfile.id, "agent-kit-test");
    assert.equal(listProjects({ appDataRoot: appData }).length, 0, "Sandbox must NOT show or touch Main projects!");

    // Save a test project inside Sandbox and verify Main still has only 1 project
    saveProject({ name: "Sandbox Stress Test", buildJson: { schema: "rsdwtools.buildings.v1", pieces: [] } }, { appDataRoot: appData });
    assert.equal(listProjects({ appDataRoot: appData }).length, 1);

    // 3. Seed a test kit inside Sandbox that adds 1 new piece AND collides on piece_data_name with Main
    const sbPaths = ensureAppDataDirs(appData);
    assert.equal(sbPaths.isSandbox, true);
    const testKitDir = path.join(sbPaths.modsDir, "castle_experimental");
    fs.mkdirSync(testKitDir, { recursive: true });
    fs.writeFileSync(
      path.join(testKitDir, "manifest.json"),
      JSON.stringify({ kit_id: "castle_experimental", kit_name: "Castle Experimental", version: "0.2.0", enabled: true, piece_count: 2 })
    );
    fs.writeFileSync(
      path.join(testKitDir, "targets.json"),
      JSON.stringify([
        {
          target_id: "mod:castle_experimental:arch_new",
          display_name: "Experimental Arch",
          asset_kind: "building_piece",
          mod_kit_id: "castle_experimental",
          mod_kit_name: "Castle Experimental",
          export: {
            piece_data_name: "BuildingPieceData /Game/Mods/CastleExp/DA_Arch_New.DA_Arch_New",
            class_name: "BlueprintGeneratedClass /Game/Mods/CastleExp/BP_Arch_New.BP_Arch_New_C",
          },
        },
        {
          target_id: "mod:castle_experimental:wall_clash",
          display_name: "Clashing Wall",
          asset_kind: "building_piece",
          mod_kit_id: "castle_experimental",
          mod_kit_name: "Castle Experimental",
          export: {
            piece_data_name: "BuildingPieceData /Game/Mods/CastleMain/DA_Wall_Stone.DA_Wall_Stone",
            class_name: "BlueprintGeneratedClass /Game/Mods/CastleExp/BP_Wall_Clash.BP_Wall_Clash_C",
          },
        },
      ])
    );
    fs.writeFileSync(path.join(testKitDir, "snaps.json"), "{}");
    fs.writeFileSync(
      sbPaths.modsRegistryFile,
      JSON.stringify({ kits: [{ kit_id: "castle_experimental", kit_name: "Castle Experimental", version: "0.2.0", enabled: true, piece_count: 2 }] })
    );

    // Inherited Main kit + Sandbox kit both appear in Sandbox catalog (with Main marked read_only_inherited)
    const sbKits = listInstalledKits(appData);
    assert.equal(sbKits.length, 2);
    assert.equal(sbKits.find((k) => k.kit_id === "castle_main")?.read_only_inherited, true);
    assert.equal(sbKits.find((k) => k.kit_id === "castle_experimental")?.profile_scope, "sandbox");
    const sbCatalog = loadMergedModCatalog(appData);
    assert.equal(sbCatalog.targets.length, 3);

    // 4. Impact report detects the exact piece_data_name collision against Main!
    const impact = analyzeProfileImpact("agent-kit-test", appData);
    assert.equal(impact.summary.status, "conflict");
    assert.equal(impact.summary.pieceDataCollisions, 1);
    assert.equal(impact.summary.addedPieces, 2);
    assert.ok(impact.collisions.some((c) => c.kind === "piece_data_name" && c.mainKitId === "castle_main"));

    // 5. Toggling inheritMainKits=false isolates Sandbox purely to its own kits
    updateWorkspaceProfile("agent-kit-test", { inheritMainKits: false }, appData);
    const isolatedCat = loadMergedModCatalog(appData);
    assert.equal(isolatedCat.targets.length, 2);

    // 6. Promote validated test kit to Main, then reset & delete Sandbox — Main stays intact!
    const promoted = promoteKitToMain("castle_experimental", { fromProfileId: "agent-kit-test", appDataRoot: appData });
    assert.equal(promoted.ok, true);
    resetWorkspaceProfile("agent-kit-test", appData);
    assert.equal(listProjects({ appDataRoot: appData }).length, 0);
    deleteWorkspaceProfile("agent-kit-test", appData);
    assert.equal(listWorkspaceProfiles(appData).find((p) => p.active)?.id, "main");
    assert.equal(listProjects({ appDataRoot: appData }).length, 1, "Main project preserved cleanly!");
    assert.equal(listInstalledKits(appData).length, 2, "Main now has Castle Main + promoted Castle Experimental!");
    assert.throws(() => resetWorkspaceProfile("main", appData), /Main Workspace cannot be wiped/i);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("Fast-skip unchanged kit imports via source_stamp and zero-copy moveFromStage", async () => {
  const { importModSource, computeSourceStamp } = require("../src/importers.js");
  const { applyKitImport } = require("../src/mod-diff.js");
  const appData = makeTempDir("rsdw-fastskip-appdata-");
  const srcRoot = makeTempDir("rsdw-fastskip-src-");
  const stageRoot = makeTempDir("rsdw-fastskip-stage-");
  try {
    // 1. Build a minimal mod kit folder with manifest, targets, snaps, and a model file
    const kitSrc = path.join(srcRoot, "fast_kit");
    fs.mkdirSync(path.join(kitSrc, "models"), { recursive: true });
    fs.writeFileSync(
      path.join(kitSrc, "manifest.json"),
      JSON.stringify({ kit_id: "fast_kit", kit_name: "Fast Kit", version: "1.0.0", author: "Tester" })
    );
    fs.writeFileSync(
      path.join(kitSrc, "targets.json"),
      JSON.stringify([
        {
          target_id: "mod:fast_kit:pillar",
          display_name: "Fast Pillar",
          asset_kind: "building_piece",
          mod_kit_id: "fast_kit",
          mod_kit_name: "Fast Kit",
          mesh_file: "models/pillar.glb",
          export: {
            piece_data_name: "BuildingPieceData /Game/Mods/FastKit/DA_Pillar.DA_Pillar",
          },
        },
      ])
    );
    fs.writeFileSync(path.join(kitSrc, "snaps.json"), "{}");
    fs.writeFileSync(path.join(kitSrc, "models", "pillar.glb"), Buffer.from("glTF-fast-pillar-v1"));

    // 2. First import runs full pipeline and persists source_stamp + elapsedMs
    const first = await importModSource({
      inputPath: kitSrc,
      appDataRoot: appData,
      kitId: "fast_kit",
      kitName: "Fast Kit",
      skipIfUnchanged: true,
    });
    assert.equal(first.applied, true);
    assert.equal(Boolean(first.skippedUnchanged), false);
    assert.ok(typeof first.elapsedMs === "number" && first.elapsedMs >= 0);
    const installedManifest = JSON.parse(
      fs.readFileSync(path.join(appData, "mods", "fast_kit", "manifest.json"), "utf8")
    );
    assert.ok(installedManifest.source_stamp, "source_stamp should be persisted in installed manifest");
    assert.equal(installedManifest.source_stamp, computeSourceStamp(kitSrc));

    // 3. Second import with skipIfUnchanged=true hits fast-skip immediately
    const second = await importModSource({
      inputPath: kitSrc,
      appDataRoot: appData,
      kitId: "fast_kit",
      kitName: "Fast Kit",
      skipIfUnchanged: true,
    });
    assert.equal(second.applied, false);
    assert.equal(second.skippedUnchanged, true);
    assert.equal(second.diff.summary.unchanged, 1);
    assert.equal(second.diff.summary.added, 0);

    // 4. Modifying a source file invalidates source_stamp and triggers a real re-import
    fs.writeFileSync(path.join(kitSrc, "models", "pillar.glb"), Buffer.from("glTF-fast-pillar-v2-updated"));
    const third = await importModSource({
      inputPath: kitSrc,
      appDataRoot: appData,
      kitId: "fast_kit",
      kitName: "Fast Kit",
      skipIfUnchanged: true,
    });
    assert.equal(third.applied, true);
    assert.equal(Boolean(third.skippedUnchanged), false);

    // 5. Deleting a cached asset invalidates fast-skip even if source_stamp matches
    const cachedMesh = path.join(appData, "mods", "fast_kit", "models", "pillar.glb");
    fs.rmSync(cachedMesh, { force: true });
    const fourth = await importModSource({
      inputPath: kitSrc,
      appDataRoot: appData,
      kitId: "fast_kit",
      kitName: "Fast Kit",
      skipIfUnchanged: true,
    });
    assert.equal(fourth.applied, true);
    assert.equal(Boolean(fourth.skippedUnchanged), false);
    assert.ok(fs.existsSync(cachedMesh), "Missing cached mesh should be restored on re-import");

    // 6. Verify moveFromStage moves files cleanly without leaving copies in ephemeral stage
    const ephemeralStage = path.join(stageRoot, "ephemeral");
    fs.mkdirSync(path.join(ephemeralStage, "models"), { recursive: true });
    const stageGlb = path.join(ephemeralStage, "models", "beam.glb");
    fs.writeFileSync(stageGlb, Buffer.from("glTF-beam"));
    applyKitImport(
      {
        stageRoot: ephemeralStage,
        moveFromStage: true,
        kitId: "move_kit",
        kitName: "Move Kit",
        version: "1.0.0",
        pieces: [
          {
            piece_id: "beam",
            display_name: "Beam",
            asset_kind: "building_piece",
            mesh_rel: "models/beam.glb",
            asset_files: ["models/beam.glb"],
          },
        ],
      },
      { appDataRoot: appData }
    );
    assert.ok(fs.existsSync(path.join(appData, "mods", "move_kit", "models", "beam.glb")));
    assert.equal(fs.existsSync(stageGlb), false, "moveFromStage should move file instead of copying");
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
    fs.rmSync(srcRoot, { recursive: true, force: true });
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
});
