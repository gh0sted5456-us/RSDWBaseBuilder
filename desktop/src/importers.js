const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const AdmZip = require("adm-zip");
const { ensureAppDataDirs, readJsonSafe, slugifyId } = require("./appdata");
const { applyKitImport, normalizeRelPath } = require("./mod-diff");

const MODEL_EXTS = new Set([".glb", ".gltf", ".fbx", ".obj"]);
const IMAGE_EXTS = new Set([".png", ".webp", ".jpg", ".jpeg"]);
const UE_ARCHIVE_EXTS = new Set([".pak", ".utoc", ".ucas"]);

function stripJsonComments(text) {
  let out = "";
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === quote) {
        inString = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      quote = c;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      continue;
    }
    out += c;
  }
  // Remove trailing commas before } or ]
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseJsoncSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(stripJsonComments(raw));
  } catch {
    return null;
  }
}

function walkFiles(dirPath, rootDir = dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push({
        full,
        rel: normalizeRelPath(path.relative(rootDir, full)),
        name: entry.name,
        ext: path.extname(entry.name).toLowerCase(),
        stem: path.basename(entry.name, path.extname(entry.name)),
      });
    }
  }
  return out;
}

function humanizeStem(stem) {
  return String(stem || "Piece")
    .replace(/^(DA_|BP_|SM_|SK_|ITEM_|BUILDPIECE_DA_|BUILDPIECE_)/i, "")
    .replace(/_C$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || String(stem || "Piece");
}

function createTempStageDir(paths, prefix = "import") {
  const dir = path.join(paths.stagingDir, `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanupDirSafe(dirPath) {
  try {
    if (dirPath && fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {}
}

/**
 * Find dependent files referenced by a .gltf or .obj file (buffers, textures, .mtl)
 */
function collectDependentFiles(modelFile, allFilesByRel, rootDir) {
  const deps = new Set([modelFile.rel]);
  const modelDir = path.posix.dirname(modelFile.rel);

  function addRelative(uri) {
    if (!uri || /^data:|^https?:\/\//i.test(uri)) return;
    const clean = decodeURIComponent(String(uri).split("?")[0]).replace(/\\/g, "/");
    const joined = normalizeRelPath(modelDir === "." ? clean : path.posix.join(modelDir, clean));
    if (allFilesByRel.has(joined)) {
      deps.add(joined);
      return;
    }
    // Fallback: match by basename in the same folder or anywhere in the kit
    const base = path.posix.basename(clean).toLowerCase();
    for (const [rel, f] of allFilesByRel.entries()) {
      if (f.name.toLowerCase() === base) {
        deps.add(rel);
        break;
      }
    }
  }

  if (modelFile.ext === ".gltf") {
    try {
      const json = JSON.parse(fs.readFileSync(modelFile.full, "utf8"));
      for (const buf of json.buffers || []) addRelative(buf.uri);
      for (const img of json.images || []) addRelative(img.uri);
    } catch {}
  } else if (modelFile.ext === ".obj") {
    try {
      const text = fs.readFileSync(modelFile.full, "utf8");
      const mtlRe = /^mtllib\s+(.+)$/gim;
      let match;
      while ((match = mtlRe.exec(text)) !== null) {
        const mtlName = match[1].trim();
        addRelative(mtlName);
        const mtlRel = normalizeRelPath(modelDir === "." ? mtlName : path.posix.join(modelDir, mtlName));
        const mtlFile = allFilesByRel.get(mtlRel);
        if (mtlFile && fs.existsSync(mtlFile.full)) {
          const mtlText = fs.readFileSync(mtlFile.full, "utf8");
          const mapRe = /^map_\w+\s+(.+)$/gim;
          let mapMatch;
          while ((mapMatch = mapRe.exec(mtlText)) !== null) {
            const tokens = mapMatch[1].trim().split(/\s+/);
            addRelative(tokens[tokens.length - 1]);
          }
        }
      }
    } catch {}
  } else if (modelFile.ext === ".fbx") {
    // Include sibling textures in the same directory or ./textures/
    for (const [rel, f] of allFilesByRel.entries()) {
      if (!IMAGE_EXTS.has(f.ext)) continue;
      const dir = path.posix.dirname(rel);
      if (dir === modelDir || dir === normalizeRelPath(path.posix.join(modelDir, "textures"))) {
        deps.add(rel);
      }
    }
  }
  return Array.from(deps);
}

/**
 * Parse a portable 3D Mod Kit (with rsdw-kit.json / manifest.json) OR a raw folder/zip of 3D models.
 */
function stageModelKitFromDirectory(sourceDir, { kitId = "", kitName = "", version = "", sourcePath = "", sourceType = "model_kit" } = {}) {
  const allFiles = walkFiles(sourceDir);
  const byRel = new Map(allFiles.map((f) => [f.rel, f]));

  // Look for explicit kit manifest
  const manifestFile =
    byRel.get("rsdw-kit.json") ||
    byRel.get("kit.json") ||
    allFiles.find((f) => /^(rsdw-kit|kit-manifest|mod-kit)\.json$/i.test(f.name));

  if (manifestFile) {
    const manifest = parseJsoncSafe(manifestFile.full);
    if (manifest && Array.isArray(manifest.pieces)) {
      const resolvedKitName = kitName || manifest.kit_name || manifest.name || path.basename(sourcePath || sourceDir);
      const resolvedKitId = slugifyId(kitId || manifest.kit_id || resolvedKitName);
      const pieces = [];
      for (const raw of manifest.pieces) {
        const assetFiles = new Set();
        const comps = (raw.components || []).map((c) => {
          const gltfRel = normalizeRelPath(c.gltf_path || c.model_path || "");
          const fileEntry = byRel.get(gltfRel);
          if (fileEntry) {
            for (const dep of collectDependentFiles(fileEntry, byRel, sourceDir)) {
              assetFiles.add(dep);
            }
          } else if (gltfRel) {
            assetFiles.add(gltfRel);
          }
          if (c.bin_path) assetFiles.add(normalizeRelPath(c.bin_path));
          return { ...c, gltf_path: gltfRel };
        });
        const iconRel = normalizeRelPath(raw.icon_rel_path || raw.icon || "");
        if (iconRel && byRel.has(iconRel)) assetFiles.add(iconRel);
        for (const extra of raw.asset_files || []) {
          const r = normalizeRelPath(extra);
          if (byRel.has(r)) assetFiles.add(r);
        }
        pieces.push({
          ...raw,
          piece_key: slugifyId(raw.piece_key || raw.asset_stem || raw.display_name, "piece"),
          components: comps,
          icon_rel_path: iconRel,
          asset_files: Array.from(assetFiles),
        });
      }
      return {
        stageRoot: sourceDir,
        kitId: resolvedKitId,
        kitName: resolvedKitName,
        version: version || manifest.version || "1.0.0",
        author: manifest.author || "",
        description: manifest.description || "",
        sourceType,
        sourcePath: sourcePath || sourceDir,
        pieces,
      };
    }
  }

  // Check if this folder contains FModel / UE4SS / RuneSchema JSON dumps
  const ueParsed = tryParseUeJsonDumpDirectory(sourceDir, allFiles, byRel, {
    kitId,
    kitName,
    version,
    sourcePath,
  });
  if (ueParsed && ueParsed.pieces.length > 0) {
    return ueParsed;
  }

  // Fallback: auto-discover every 3D model (.glb/.gltf/.fbx/.obj) in the folder/zip
  const modelFiles = allFiles.filter((f) => MODEL_EXTS.has(f.ext));
  const resolvedKitName = kitName || humanizeStem(path.basename(sourcePath || sourceDir, path.extname(sourcePath || sourceDir)));
  const resolvedKitId = slugifyId(kitId || resolvedKitName);

  const iconsByStem = new Map();
  for (const f of allFiles) {
    if (IMAGE_EXTS.has(f.ext)) {
      iconsByStem.set(f.stem.toLowerCase(), f);
      const stripped = f.stem.replace(/^(T_Icon_|Icon_|T_)/i, "").toLowerCase();
      if (!iconsByStem.has(stripped)) iconsByStem.set(stripped, f);
    }
  }

  const { extractUeModRoot, extractUeModLeafName } = require("./game-bridge");
  const pieces = [];
  for (const mf of modelFiles) {
    const deps = collectDependentFiles(mf, byRel, sourceDir);
    const stemKey = mf.stem.toLowerCase();
    const iconFile =
      iconsByStem.get(stemKey) ||
      iconsByStem.get(stemKey.replace(/^(SM_|SK_|BP_|DA_)/i, "")) ||
      null;
    const assetFiles = new Set(deps);
    if (iconFile) assetFiles.add(iconFile.rel);

    const ueRelPath = objectPathToUeAssetPath(mf.rel.replace(/\.[^.]+$/, ""));
    const nestedRoot = extractUeModRoot(ueRelPath);
    const nestedLeaf = extractUeModLeafName(ueRelPath);
    const ueModBase = nestedRoot || `/Game/Mods/${resolvedKitId}`;

    const subFolder = path.posix.dirname(mf.rel);
    // Clean redundant Game/Mods/BuildingKit prefix from catalog sub-path while preserving {modname} & piece category!
    const cleanSubFolder = subFolder
      .replace(/^(?:rsdragonwilds\/content\/|game\/|content\/)?(?:mods\/)?(?:building_?kits?\/)?/i, "")
      .replace(/^models?\/?/i, "")
      .replace(/^\/+|\/+$/g, "");
    const categorySuffix =
      cleanSubFolder && cleanSubFolder !== "." && cleanSubFolder.toLowerCase() !== resolvedKitId.toLowerCase()
        ? `/${cleanSubFolder}`
        : "";

    pieces.push({
      piece_key: slugifyId(mf.rel.replace(/\.[^.]+$/, ""), mf.stem),
      asset_kind: "building_piece",
      asset_stem: mf.stem,
      display_name: humanizeStem(mf.stem),
      catalog_path: `Building Pieces/Modded/${resolvedKitName}${categorySuffix}`,
      icon_rel_path: iconFile ? iconFile.rel : "",
      components: [
        {
          name: "primary",
          type: "BuildingPieceVisual",
          model_ref: `Mod/${resolvedKitId}/${mf.rel}`,
          model_kind: "SM",
          model_name: mf.stem,
          gltf_path: mf.rel,
          bin_path: deps.find((d) => d.toLowerCase().endsWith(".bin")) || "",
          format: mf.ext.slice(1),
          transform: {},
        },
      ],
      export: {
        bp_class: `BP_${mf.stem}_C`,
        class_name: `BlueprintGeneratedClass ${ueModBase}/BP_${mf.stem}.BP_${mf.stem}_C`,
        piece_data_index: 0,
        piece_data_name: `BuildingPieceData ${ueModBase}/DA_${mf.stem}.DA_${mf.stem}`,
        source_sm_stem: mf.stem,
        catalog_asset_stem: `DA_${mf.stem}`,
        default_stability: 3000,
        is_ghosted: false,
        ...(nestedLeaf ? { nested_mod_name: nestedLeaf } : {}),
      },
      snap_class: "",
      snap_data: null,
      asset_files: Array.from(assetFiles),
    });
  }

  return {
    stageRoot: sourceDir,
    kitId: resolvedKitId,
    kitName: resolvedKitName,
    version: version || "1.0.0",
    sourceType,
    sourcePath: sourcePath || sourceDir,
    pieces,
  };
}

function tagNameOf(val, fallback = "") {
  if (val && typeof val === "object") return String(val.TagName || fallback);
  if (typeof val === "string") return val;
  return fallback;
}

function normalizeSnapPlug(p) {
  const prof = p?.PlugProfile || {};
  const xform = p?.PlugTransform || {};
  const tr = xform.Translation || {};
  const rot = xform.Rotation || {};
  return {
    piece_tag: tagNameOf(prof.PieceTag, "None"),
    plug_tag: tagNameOf(prof.PlugTag, ""),
    piece_ign: Array.isArray(prof.PieceIgnoringTypes) ? prof.PieceIgnoringTypes.map((x) => tagNameOf(x)).filter(Boolean) : [],
    plug_ign: Array.isArray(prof.PlugIgnoringTypes) ? prof.PlugIgnoringTypes.map((x) => tagNameOf(x)).filter(Boolean) : [],
    pos: [Number(tr.X || 0), Number(tr.Y || 0), Number(tr.Z || 0)],
    rot: [Number(rot.X || 0), Number(rot.Y || 0), Number(rot.Z || 0), Number(rot.W ?? 1)],
  };
}

function objectPathToUeAssetPath(objPath) {
  const raw = String(objPath || "").trim().replace(/\\/g, "/");
  if (!raw) return "";
  const noIndex = raw.replace(/\.\d+$/, "");
  if (noIndex.startsWith("/")) return noIndex;
  const rsContentMatch = noIndex.match(/^(?:.*\/)?RSDragonwilds\/Content\/(.+)$/i);
  if (rsContentMatch) {
    const body = rsContentMatch[1];
    const stem = body.split("/").pop();
    return `/Game/${body}.${stem}`;
  }
  const pluginMarker = "RSDragonwilds/Plugins/GameFeatures/";
  const idx = noIndex.toLowerCase().indexOf(pluginMarker.toLowerCase());
  if (idx >= 0) {
    const rest = noIndex.slice(idx + pluginMarker.length);
    const parts = rest.split("/");
    if (parts.length >= 3 && parts[1].toLowerCase() === "content") {
      const body = parts.slice(2).join("/");
      const stem = body.split("/").pop();
      return `/${parts[0]}/${body}.${stem}`;
    }
  }
  // Support nested mod paths like Game/Mods/BuildingKit/{modname}/..., Content/Mods/BuildingKit/{modname}/..., Mods/BuildingKit/{modname}/...
  const gameModsMatch = noIndex.match(/^(?:.*\/)?(?:Game|Content)\/Mods\/(.+)$/i);
  if (gameModsMatch) {
    const body = gameModsMatch[1];
    const stem = body.split("/").pop();
    return `/Game/Mods/${body}.${stem}`;
  }
  const modsMatch = noIndex.match(/^(?:.*\/)?Mods\/(.+)$/i);
  if (modsMatch) {
    const body = modsMatch[1];
    const stem = body.split("/").pop();
    return `/Game/Mods/${body}.${stem}`;
  }
  const buildingKitMatch = noIndex.match(/^(?:.*\/)?((?:BuildingKits?|Building_Kits?)\/.+)$/i);
  if (buildingKitMatch) {
    const body = buildingKitMatch[1];
    const stem = body.split("/").pop();
    return `/Game/Mods/${body}.${stem}`;
  }
  return noIndex;
}

/**
 * Parse FModel / CUE4Parse / UE4SS / RuneSchema JSON + exported models folder.
 */
function tryParseUeJsonDumpDirectory(sourceDir, allFiles, byRel, { kitId = "", kitName = "", version = "", sourcePath = "" } = {}) {
  const jsonFiles = allFiles.filter((f) => f.ext === ".json" || f.ext === ".jsonc");
  if (!jsonFiles.length) return null;

  const modelsByStem = new Map();
  const iconsByStem = new Map();
  for (const f of allFiles) {
    if (MODEL_EXTS.has(f.ext)) {
      modelsByStem.set(f.stem.toLowerCase(), f);
    } else if (IMAGE_EXTS.has(f.ext)) {
      iconsByStem.set(f.stem.toLowerCase(), f);
    }
  }

  const bpByName = new Map();
  const dataAssets = [];
  const itemAssets = [];
  const runeSchemaPieces = [];

  for (const jf of jsonFiles) {
    const parsed = parseJsoncSafe(jf.full);
    if (!parsed) continue;

    if (Array.isArray(parsed)) {
      // Standard FModel / CUE4Parse export array
      const bpEntry = parsed.find((e) => e?.Type === "BlueprintGeneratedClass");
      if (bpEntry) {
        const snapComp = parsed.find((e) => e?.Type === "BuildingSnapComponent");
        const meshComp = parsed.find(
          (e) =>
            (e?.Type === "StaticMeshComponent" || e?.Type === "InstancedStaticMeshComponent") &&
            e?.Properties?.StaticMesh
        );
        const plugs = (snapComp?.Properties?.Plugs || []).map(normalizeSnapPlug);
        const pieceTag = tagNameOf(snapComp?.Properties?.PieceProfile?.PieceTag, "");
        const smPath = meshComp?.Properties?.StaticMesh?.ObjectPath || "";
        const smStem = smPath ? smPath.split("/").pop().split(".")[0] : "";
        const bpName = String(bpEntry.Name || `${jf.stem}_C`);
        const uePath = objectPathToUeAssetPath(jf.rel.replace(/\.jsonc?$/i, ""));
        const classPath = uePath.endsWith("_C") ? uePath : `${uePath}_C`;
        bpByName.set(bpName.toLowerCase(), {
          bpName,
          className: `BlueprintGeneratedClass ${classPath}`,
          classPath,
          smStem,
          smPath,
          snapData: plugs.length ? { piece_tag: pieceTag, plugs } : null,
          rel: jf.rel,
        });
        bpByName.set(jf.stem.toLowerCase(), bpByName.get(bpName.toLowerCase()));
      }

      const daEntry = parsed.find(
        (e) => e?.Type === "BuildingPieceData" || /BuildingPieceData/i.test(String(e?.Type || ""))
      );
      if (daEntry) {
        dataAssets.push({ entry: daEntry, file: jf });
      }

      const itemEntry = parsed.find(
        (e) => e?.Type === "ItemData" || e?.Type === "PlanData" || /ItemData$/i.test(String(e?.Type || ""))
      );
      if (itemEntry) {
        itemAssets.push({ entry: itemEntry, file: jf });
      }
    } else if (parsed && typeof parsed === "object") {
      // RuneSchema / custom JSONC building piece definitions
      const list = parsed.building_pieces || parsed.pieces || parsed.BuildingPieces;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === "object") runeSchemaPieces.push({ item, file: jf });
        }
      }
    }
  }

  if (!dataAssets.length && !itemAssets.length && !runeSchemaPieces.length && !bpByName.size) {
    return null;
  }

  const resolvedKitName = kitName || humanizeStem(path.basename(sourcePath || sourceDir, path.extname(sourcePath || sourceDir)));
  const resolvedKitId = slugifyId(kitId || resolvedKitName);
  const pieces = [];
  const usedBpNames = new Set();

  for (const { entry, file } of dataAssets) {
    const props = entry.Properties || {};
    const stem = String(entry.Name || file.stem);
    const displayName =
      props.DisplayName?.LocalizedString ||
      props.DisplayName?.SourceString ||
      props.Name?.LocalizedString ||
      humanizeStem(stem);

    const buildableRef =
      props.BuildableActor?.AssetPathName ||
      props.BuildableActor?.ObjectPath ||
      props.ActorClass?.ObjectPath ||
      "";
    const bpStem = buildableRef ? buildableRef.split("/").pop().split(".")[0] : "";
    const bpInfo = bpByName.get(bpStem.toLowerCase()) || bpByName.get(`${bpStem}_c`.toLowerCase()) || null;
    if (bpInfo) usedBpNames.add(bpInfo.bpName.toLowerCase());

    const iconRef = props.DisplayIcon?.ObjectPath || props.DisplayIcon?.AssetPathName || props.Icon?.ObjectPath || "";
    const iconStem = iconRef ? iconRef.split("/").pop().split(".")[0] : "";
    const iconFile = iconStem ? iconsByStem.get(iconStem.toLowerCase()) || null : null;

    const smStem = bpInfo?.smStem || "";
    const modelFile =
      (smStem && modelsByStem.get(smStem.toLowerCase())) ||
      modelsByStem.get(stem.toLowerCase()) ||
      modelsByStem.get(bpStem.toLowerCase()) ||
      null;
    if (!modelFile) continue;

    const assetFiles = new Set(collectDependentFiles(modelFile, byRel, sourceDir));
    if (iconFile) assetFiles.add(iconFile.rel);

    const { extractUeModRoot, extractUeModLeafName } = require("./game-bridge");
    const daUePath = objectPathToUeAssetPath(file.rel.replace(/\.jsonc?$/i, ""));
    const daDirBase = daUePath.startsWith("/Game/") ? daUePath.slice(0, daUePath.lastIndexOf("/")) : `/Game/Mods/${resolvedKitId}`;
    const className =
      bpInfo?.className ||
      (buildableRef ? `BlueprintGeneratedClass ${buildableRef}` : `BlueprintGeneratedClass ${daDirBase}/${bpStem || stem}.${bpStem || stem}_C`);
    const daRoot = extractUeModRoot(daUePath);
    const daLeaf = extractUeModLeafName(daUePath);
    const hasMultiNested =
      daRoot &&
      dataAssets.some((other) => {
        const otherRoot = extractUeModRoot(objectPathToUeAssetPath(other.file.rel.replace(/\.jsonc?$/i, "")));
        return otherRoot && otherRoot.toLowerCase() !== daRoot.toLowerCase();
      });
    const nestedCatalogPath =
      hasMultiNested && daLeaf
        ? `Building Pieces/Modded/${resolvedKitName}/${humanizeStem(daLeaf)}`
        : `Building Pieces/Modded/${resolvedKitName}`;

    pieces.push({
      piece_key: slugifyId(hasMultiNested && daLeaf ? `${daLeaf}_${stem}` : stem, "piece"),
      asset_kind: "building_piece",
      asset_stem: stem,
      display_name: displayName,
      catalog_path: nestedCatalogPath,
      icon_rel_path: iconFile ? iconFile.rel : "",
      components: [
        {
          name: "primary",
          type: "BuildingPieceVisual",
          model_ref: bpInfo?.smPath || `Mod/${resolvedKitId}/${modelFile.rel}`,
          model_kind: "SM",
          model_name: smStem || modelFile.stem,
          gltf_path: modelFile.rel,
          bin_path: Array.from(assetFiles).find((d) => d.toLowerCase().endsWith(".bin")) || "",
          format: modelFile.ext.slice(1),
          transform: {},
        },
      ],
      export: {
        bp_class: bpInfo?.bpName || `${bpStem || stem}_C`,
        class_name: className,
        piece_data_index: Number(props.PieceDataIndex || 0),
        piece_data_name: `BuildingPieceData ${daUePath}`,
        source_sm_stem: smStem || modelFile.stem,
        catalog_asset_stem: stem,
        default_stability: Number(props.Stability || props.DefaultStability || 3000),
        is_ghosted: false,
      },
      snap_class: bpInfo?.snapData ? `mod:${resolvedKitId}:${bpInfo.bpName}` : "",
      snap_data: bpInfo?.snapData || null,
      asset_files: Array.from(assetFiles),
    });
  }

  // Standalone BPs with meshes not covered by a BuildingPieceData
  for (const bpInfo of new Set(bpByName.values())) {
    if (usedBpNames.has(bpInfo.bpName.toLowerCase())) continue;
    const modelFile =
      (bpInfo.smStem && modelsByStem.get(bpInfo.smStem.toLowerCase())) ||
      modelsByStem.get(bpInfo.bpName.replace(/_C$/i, "").toLowerCase()) ||
      null;
    if (!modelFile) continue;
    const assetFiles = new Set(collectDependentFiles(modelFile, byRel, sourceDir));
    const isBuildingBp = Boolean(bpInfo.snapData) || /BaseBuilding|BuildPiece/i.test(bpInfo.rel);
    pieces.push({
      piece_key: slugifyId(bpInfo.bpName, "bp"),
      asset_kind: isBuildingBp ? "building_piece" : "bp",
      asset_stem: bpInfo.bpName,
      display_name: humanizeStem(bpInfo.bpName),
      catalog_path: isBuildingBp ? `Building Pieces/Modded/${resolvedKitName}` : `BP/Modded/${resolvedKitName}`,
      icon_rel_path: "",
      components: [
        {
          name: "primary",
          type: isBuildingBp ? "BuildingPieceVisual" : "StaticMeshComponent",
          model_ref: bpInfo.smPath || `Mod/${resolvedKitId}/${modelFile.rel}`,
          model_kind: "SM",
          model_name: bpInfo.smStem || modelFile.stem,
          gltf_path: modelFile.rel,
          bin_path: Array.from(assetFiles).find((d) => d.toLowerCase().endsWith(".bin")) || "",
          format: modelFile.ext.slice(1),
          transform: {},
        },
      ],
      export: isBuildingBp
        ? {
            bp_class: bpInfo.bpName,
            class_name: bpInfo.className,
            piece_data_index: 0,
            piece_data_name: "",
            source_sm_stem: bpInfo.smStem || modelFile.stem,
            catalog_asset_stem: bpInfo.bpName,
            default_stability: 3000,
            is_ghosted: false,
          }
        : {
            bp_class: bpInfo.bpName,
            actor_class: bpInfo.className,
            class_path: bpInfo.classPath,
          },
      snap_class: bpInfo.snapData ? `mod:${resolvedKitId}:${bpInfo.bpName}` : "",
      snap_data: bpInfo.snapData || null,
      asset_files: Array.from(assetFiles),
    });
  }

  // RuneSchema / custom manifest rows
  for (const { item } of runeSchemaPieces) {
    const stem = String(item.asset_stem || item.id || item.name || "");
    if (!stem) continue;
    const modelHint = String(item.model || item.mesh || item.gltf_path || stem);
    const modelFile =
      byRel.get(normalizeRelPath(modelHint)) ||
      modelsByStem.get(path.basename(modelHint, path.extname(modelHint)).toLowerCase()) ||
      modelsByStem.get(stem.toLowerCase()) ||
      null;
    if (!modelFile) continue;
    const assetFiles = new Set(collectDependentFiles(modelFile, byRel, sourceDir));
    const iconHint = String(item.icon || item.icon_path || "");
    const iconFile =
      (iconHint && byRel.get(normalizeRelPath(iconHint))) ||
      (iconHint && iconsByStem.get(path.basename(iconHint, path.extname(iconHint)).toLowerCase())) ||
      null;
    if (iconFile) assetFiles.add(iconFile.rel);

    pieces.push({
      piece_key: slugifyId(item.piece_key || stem, "piece"),
      asset_kind: item.asset_kind || "building_piece",
      asset_stem: stem,
      display_name: item.display_name || humanizeStem(stem),
      catalog_path: item.catalog_path || `Building Pieces/Modded/${resolvedKitName}`,
      icon_rel_path: iconFile ? iconFile.rel : "",
      components: [
        {
          name: "primary",
          type: "BuildingPieceVisual",
          model_ref: item.model_ref || `Mod/${resolvedKitId}/${modelFile.rel}`,
          model_kind: "SM",
          model_name: modelFile.stem,
          gltf_path: modelFile.rel,
          bin_path: Array.from(assetFiles).find((d) => d.toLowerCase().endsWith(".bin")) || "",
          format: modelFile.ext.slice(1),
          transform: item.transform || {},
        },
      ],
      export: {
        bp_class: item.bp_class || `${stem}_C`,
        class_name: item.class_name || `BlueprintGeneratedClass /Game/Mods/${resolvedKitId}/${stem}.${stem}_C`,
        piece_data_index: Number(item.piece_data_index || 0),
        piece_data_name: item.piece_data_name || `BuildingPieceData /Game/Mods/${resolvedKitId}/DA_${stem}.DA_${stem}`,
        source_sm_stem: modelFile.stem,
        catalog_asset_stem: stem,
        default_stability: Number(item.default_stability || 3000),
        is_ghosted: false,
      },
      snap_class: item.snap_class || "",
      snap_data: item.snap_data || null,
      asset_files: Array.from(assetFiles),
    });
  }

  return {
    stageRoot: sourceDir,
    kitId: resolvedKitId,
    kitName: resolvedKitName,
    version: version || "1.0.0",
    sourceType: "ue_json_dump",
    sourcePath: sourcePath || sourceDir,
    pieces,
  };
}

/**
 * Locate the compiled C# UE5 Mod Extractor sidecar executable.
 */
function findUeExtractorExecutable({ resourcesPath = "", repoRoot = "" } = {}) {
  const exeName = process.platform === "win32" ? "RsdwModExtractor.exe" : "RsdwModExtractor";
  const candidates = [];
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "extractor", exeName));
    candidates.push(path.join(resourcesPath, "extractor", "RsdwModExtractor.dll"));
  }
  if (repoRoot) {
    candidates.push(path.join(repoRoot, "desktop", "bin", "extractor", exeName));
    candidates.push(path.join(repoRoot, "desktop", "bin", "extractor", "RsdwModExtractor.dll"));
    const rid =
      process.platform === "darwin"
        ? process.arch === "arm64"
          ? "osx-arm64"
          : "osx-x64"
        : process.platform === "linux"
          ? "linux-x64"
          : "win-x64";
    candidates.push(path.join(repoRoot, "tools", "ModExtractor", "RsdwModExtractor", "bin", "Release", "net10.0", rid, "publish", exeName));
    candidates.push(path.join(repoRoot, "tools", "ModExtractor", "RsdwModExtractor", "bin", "Release", "net10.0", exeName));
    candidates.push(path.join(repoRoot, "tools", "ModExtractor", "RsdwModExtractor", "bin", "Debug", "net10.0", exeName));
  }
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return "";
}

function findUsmapFile({ explicitPath = "", appDataPaths, resourcesPath = "", repoRoot = "" } = {}) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const searchDirs = [
    appDataPaths?.usmapDir,
    resourcesPath ? path.join(resourcesPath, "usmap") : "",
    repoRoot ? path.join(repoRoot, "desktop", "resources", "usmap") : "",
  ].filter(Boolean);
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith(".usmap"))
      .sort()
      .reverse();
    if (files.length) return path.join(dir, files[0]);
  }
  return "";
}

/**
 * Invoke the native C# CUE4Parse UE5 extractor sidecar on a .pak / .utoc / folder.
 */
async function runUeExtractor({
  inputPath,
  inputStem = "",
  stageDir,
  kitName = "",
  kitId = "",
  usmapPath = "",
  vanillaPaksDir = "",
  depPaksDirs = [],
  includeVanilla = false,
  extractorExe = "",
  onProgress = null,
}) {
  if (!extractorExe || !fs.existsSync(extractorExe)) {
    throw new Error(
      "UE5 Pak/IoStore extractor binary (RsdwModExtractor.exe) is not built yet. Run `npm run build:extractor` in desktop/ or import a 3D Mod Kit (.zip / folder) or FModel JSON folder."
    );
  }
  const args = ["--input", inputPath, "--out", stageDir];
  if (inputStem) args.push("--input-stem", inputStem);
  if (usmapPath) args.push("--usmap", usmapPath);
  if (vanillaPaksDir) args.push("--game-paks", vanillaPaksDir);
  for (const dep of depPaksDirs || []) {
    if (dep && fs.existsSync(dep)) args.push("--dep-paks", dep);
  }
  if (kitName) args.push("--kit-name", kitName);
  if (kitId) args.push("--kit-id", kitId);
  if (includeVanilla) args.push("--include-vanilla");

  const isDll = extractorExe.toLowerCase().endsWith(".dll");
  const cmd = isDll ? "dotnet" : extractorExe;
  const finalArgs = isDll ? [extractorExe, ...args] : args;

  await new Promise((resolve, reject) => {
    const child = spawn(cmd, finalArgs, { windowsHide: true });
    let stderr = "";
    let stdoutBuf = "";

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith("PROGRESS:")) {
          try {
            const payload = JSON.parse(trimmed.slice("PROGRESS:".length));
            onProgress?.(payload);
          } catch {}
        } else {
          onProgress?.({ stage: "extract", message: trimmed });
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`UE5 extractor exited with code ${code}: ${stderr.trim() || "Unknown error"}`));
    });
  });

  const extractedManifest = readJsonSafe(path.join(stageDir, "rsdw-kit.json"), null);
  if (!extractedManifest) {
    throw new Error("UE5 extractor completed without writing rsdw-kit.json");
  }
  return stageModelKitFromDirectory(stageDir, {
    kitId: kitId || extractedManifest.kit_id,
    kitName: kitName || extractedManifest.kit_name,
    version: extractedManifest.version || "1.0.0",
    sourcePath: inputPath,
    sourceType: "ue5_pak",
  });
}

function detectSourceKind(inputPath) {
  const stat = fs.statSync(inputPath);
  if (stat.isFile()) {
    const ext = path.extname(inputPath).toLowerCase();
    if (UE_ARCHIVE_EXTS.has(ext)) return "ue5_archive_file";
    if (ext === ".zip") return "zip";
    if (MODEL_EXTS.has(ext)) return "single_model";
    return "unknown";
  }
  if (stat.isDirectory()) {
    const files = walkFiles(inputPath);
    if (files.some((f) => UE_ARCHIVE_EXTS.has(f.ext))) return "ue5_archive_dir";
    return "directory";
  }
  return "unknown";
}

/**
 * Main unified import entrypoint: accepts ANY supported source (.pak/.utoc/.ucas, .zip,
 * folder of models, FModel/UE4SS/RuneSchema JSON dump, or single .glb/.gltf/.fbx/.obj),
 * stages & extracts pieces + textures, computes incremental diff against AppData, and applies it.
 */
/**
 * Collect optional RuneSchema JSON/JSONC metadata overrides from a mod folder
 * (keyed by asset stem / bp class / piece_data_name) so internal /paks meshes
 * inherit RuneSchema display names, categories, and export IDs.
 */
function collectRuneSchemaOverrides(modDir) {
  const overrides = new Map();
  const collectionsByStem = new Map();
  const modMeta = parseJsoncSafe(path.join(modDir, "mod.json")) || null;
  if (!modDir || !fs.existsSync(modDir)) return { overrides, collectionsByStem, modMeta };

  // 1. Parse RuneSchema buildings/*.json|jsonc (`{ "<key>": { "Asset": "/Game/.../BUILDPIECE_...", "AddTo": { "Collection": "..." } } }`)
  const buildingsDir = path.join(modDir, "buildings");
  if (fs.existsSync(buildingsDir) && fs.statSync(buildingsDir).isDirectory()) {
    for (const f of walkFiles(buildingsDir).filter((x) => x.ext === ".json" || x.ext === ".jsonc")) {
      const parsed = parseJsoncSafe(f.full);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      for (const [entryKey, row] of Object.entries(parsed)) {
        if (!row || typeof row !== "object") continue;
        const assetPath = String(row.Asset || row.asset || "");
        const assetStem = assetPath ? assetPath.split("/").pop().split(".")[0] : entryKey;
        const collection = String(row.AddTo?.Collection || row.Collection || "").trim();
        if (assetStem && collection) {
          collectionsByStem.set(assetStem.toLowerCase(), collection);
          collectionsByStem.set(entryKey.toLowerCase(), collection);
        }
        if (assetPath) {
          overrides.set(assetStem.toLowerCase(), {
            ...row,
            piece_data_name: `BuildingPieceData ${assetPath}`,
            collection,
          });
        }
      }
    }
  }

  // 2. Also parse any general JSON/JSONC piece overrides
  const files = walkFiles(modDir).filter((f) => (f.ext === ".json" || f.ext === ".jsonc") && f.name.toLowerCase() !== "mod.json");
  for (const f of files) {
    const parsed = parseJsoncSafe(f.full);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const rows = [];
    for (const key of ["building_pieces", "pieces", "BuildingPieces", "build_pieces", "items", "entries"]) {
      if (Array.isArray(parsed[key])) rows.push(...parsed[key]);
    }
    if (parsed.class_name || parsed.piece_data_name || parsed.BuildableActor || parsed.display_name) {
      rows.push(parsed);
    }
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const keys = [
        row.asset_stem,
        row.id,
        row.name,
        row.bp_class,
        row.source_sm_stem,
        row.class_name ? String(row.class_name).split("/").pop().split(".").pop() : "",
        row.piece_data_name ? String(row.piece_data_name).split("/").pop().split(".")[0] : "",
      ]
        .map((k) => String(k || "").trim().toLowerCase())
        .filter(Boolean);
      for (const k of keys) {
        if (!overrides.has(k)) overrides.set(k, row);
      }
    }
  }
  return { overrides, collectionsByStem, modMeta };
}

function mergeRuneSchemaOverrides(staged, modDir) {
  if (!staged || !Array.isArray(staged.pieces)) return staged;
  const { overrides, collectionsByStem, modMeta } = collectRuneSchemaOverrides(modDir);
  if (modMeta) {
    if (modMeta.version && (!staged.version || staged.version === "1.0.0")) staged.version = String(modMeta.version);
    if (modMeta.author && !staged.author) staged.author = String(modMeta.author);
  }
  for (const piece of staged.pieces) {
    const candidates = [
      piece.asset_stem,
      piece.piece_key,
      piece.export?.bp_class,
      piece.export?.source_sm_stem,
      piece.export?.catalog_asset_stem,
    ]
      .map((k) => String(k || "").trim().toLowerCase())
      .filter(Boolean);

    let collection = "";
    for (const c of candidates) {
      if (collectionsByStem.has(c)) {
        collection = collectionsByStem.get(c);
        break;
      }
    }
    if (collection) {
      piece.catalog_path = `Building Pieces/Modded/${staged.kitName}/${collection}`;
    }

    let hit = null;
    for (const c of candidates) {
      if (overrides.has(c)) {
        hit = overrides.get(c);
        break;
      }
    }
    if (!hit) continue;
    if (hit.display_name || hit.DisplayName) {
      piece.display_name = String(hit.display_name || hit.DisplayName);
    }
    if (hit.catalog_path || hit.category) {
      piece.catalog_path = String(hit.catalog_path || `Building Pieces/Modded/${staged.kitName}/${hit.category}`);
    }
    if (hit.class_name) piece.export.class_name = String(hit.class_name);
    if (hit.piece_data_name) piece.export.piece_data_name = String(hit.piece_data_name);
    if (Number.isFinite(Number(hit.piece_data_index))) piece.export.piece_data_index = Number(hit.piece_data_index);
    if (Number.isFinite(Number(hit.default_stability ?? hit.stability))) {
      piece.export.default_stability = Number(hit.default_stability ?? hit.stability);
    }
  }
  return staged;
}

function resolveRuneSchemaDepPaks(modDir, vanillaPaksDir = "") {
  const depDirs = [];
  const seen = new Set();
  const addDir = (d) => {
    if (!d) return;
    const norm = path.resolve(d);
    const key = norm.toLowerCase();
    if (seen.has(key) || !fs.existsSync(norm)) return;
    seen.add(key);
    depDirs.push(norm);
  };

  if (modDir && fs.existsSync(modDir)) {
    const parentModsDir = path.dirname(modDir);
    const modJson = parseJsoncSafe(path.join(modDir, "mod.json"));
    // 1. Explicitly required sibling mods first
    if (modJson && Array.isArray(modJson.requires)) {
      for (const reqId of modJson.requires) {
        const siblingDir = path.join(parentModsDir, String(reqId));
        if (!fs.existsSync(siblingDir)) continue;
        const siblingPaks = fs.readdirSync(siblingDir, { withFileTypes: true }).find(
          (e) => e.isDirectory() && e.name.toLowerCase() === "paks"
        );
        if (siblingPaks) addDir(path.join(siblingDir, siblingPaks.name));
      }
    }
    // 2. Holistically mount ALL sibling RuneSchema / UE4SS mod /paks dirs as read-only dependencies
    //    so cross-mod parent shaders, master materials, and shared textures ALWAYS resolve
    //    (RsdwModExtractor still filters exported pieces strictly to --input archives!)
    if (fs.existsSync(parentModsDir) && fs.statSync(parentModsDir).isDirectory()) {
      const modNorm = path.resolve(modDir).toLowerCase();
      for (const entry of fs.readdirSync(parentModsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sibFull = path.join(parentModsDir, entry.name);
        if (path.resolve(sibFull).toLowerCase() === modNorm) continue;
        const sibPaks = fs.readdirSync(sibFull, { withFileTypes: true }).find(
          (e) => e.isDirectory() && e.name.toLowerCase() === "paks"
        );
        if (sibPaks) addDir(path.join(sibFull, sibPaks.name));
      }
    }
  }

  // 3. Also discover RuneSchema/mods/*/paks from the game's Binaries folder when importing standalone paks/zips
  if (vanillaPaksDir && fs.existsSync(vanillaPaksDir)) {
    const gameRoot = path.resolve(vanillaPaksDir, "..", "..");
    const binRoot = path.join(gameRoot, "Binaries");
    if (fs.existsSync(binRoot)) {
      for (const plat of ["Win64", "WinGDK"]) {
        const rsMods = path.join(binRoot, plat, "ue4ss", "Mods", "RuneSchema", "mods");
        if (!fs.existsSync(rsMods)) continue;
        for (const entry of fs.readdirSync(rsMods, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const sibPaks = fs.readdirSync(path.join(rsMods, entry.name), { withFileTypes: true }).find(
            (e) => e.isDirectory() && e.name.toLowerCase() === "paks"
          );
          if (sibPaks) addDir(path.join(rsMods, entry.name, sibPaks.name));
        }
      }
    }
  }

  return depDirs;
}

function readIdTxtSafe(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return null;
  try {
    const hit = fs.readdirSync(dirPath, { withFileTypes: true }).find((e) => e.isFile() && e.name.toLowerCase() === "id.txt");
    if (!hit) return null;
    const m = fs.readFileSync(path.join(dirPath, hit.name), "utf8").trim().match(/(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function scanAndCacheModWorldspaces({ sourceDir = "", parentModDir = "", appDataRoot = "", kitId = "", kitName = "" } = {}) {
  const dirsToScan = [...new Set([parentModDir, sourceDir].filter((d) => d && fs.existsSync(d) && fs.statSync(d).isDirectory()))];
  const worldspaces = [];
  const seenNames = new Set();

  for (const dir of dirsToScan) {
    const files = walkFiles(dir);
    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith(".regions.jsonc") || lower.endsWith(".regions.json")) {
        const doc = parseJsoncSafe(f.full);
        const list = Array.isArray(doc?.regions) ? doc.regions : doc && typeof doc === "object" ? [doc] : [];
        for (const r of list) {
          const title = String(r?.name || r?.title || r?.id || f.stem).trim();
          if (!title || seenNames.has(title.toLowerCase())) continue;
          seenNames.add(title.toLowerCase());
          worldspaces.push({ kind: "region", name: title, sourceFile: f.full, data: r });
        }
      } else if (lower === "gate-entry.json") {
        const doc = parseJsoncSafe(f.full);
        const title = String(doc?.name || doc?.title || doc?.realmName || doc?.id || path.basename(dir)).trim();
        if (title && !seenNames.has(title.toLowerCase())) {
          seenNames.add(title.toLowerCase());
          worldspaces.push({ kind: "realm", name: title, sourceFile: f.full, data: doc });
        }
      } else if (f.ext === ".umap") {
        const title = humanizeStem(f.stem);
        if (!seenNames.has(title.toLowerCase())) {
          seenNames.add(title.toLowerCase());
          worldspaces.push({ kind: "level", name: title, sourceFile: f.full, data: { level: f.rel } });
        }
      }
    }
  }

  let cachedManifestPath = "";
  if (worldspaces.length && appDataRoot !== null) {
    try {
      const paths = ensureAppDataDirs(appDataRoot);
      const cacheDir = path.join(paths.root, "world-map", "mod-worldspaces", slugifyId(kitId || kitName || "mod"));
      fs.mkdirSync(cacheDir, { recursive: true });
      cachedManifestPath = path.join(cacheDir, "worldspaces.json");
      fs.writeFileSync(
        cachedManifestPath,
        JSON.stringify(
          {
            schema: "RSDW.ModWorldspacesCache.v1",
            kitId: slugifyId(kitId || kitName || "mod"),
            kitName: kitName || kitId || "Mod",
            cachedAtUtc: new Date().toISOString(),
            count: worldspaces.length,
            worldspaces: worldspaces.map((w) => ({ kind: w.kind, name: w.name, sourceFile: w.sourceFile })),
          },
          null,
          2
        )
      );
      try {
        const wm = require("./world-map");
        wm.invalidateWorldMapCache?.();
      } catch {}
    } catch {}
  }

  return { count: worldspaces.length, worldspaces, cachedManifestPath };
}

function countModItemDefinitions(modDir) {
  if (!modDir || !fs.existsSync(modDir) || !fs.statSync(modDir).isDirectory()) return 0;
  let count = 0;
  const itemsDir = path.join(modDir, "items");
  if (fs.existsSync(itemsDir) && fs.statSync(itemsDir).isDirectory()) {
    for (const f of walkFiles(itemsDir).filter((x) => x.ext === ".json" || x.ext === ".jsonc")) {
      const doc = parseJsoncSafe(f.full);
      if (doc && typeof doc === "object") {
        count += Array.isArray(doc) ? doc.length : Object.keys(doc).length;
      }
    }
  }
  return count;
}

/**
 * Fast deterministic stamp of an import source's files (size + mtime) so re-syncing
 * already-current kits can skip CUE4Parse extraction in <5ms!
 */
function computeSourceStamp(inputPath, parentModDir = "") {
  try {
    const stat = fs.statSync(inputPath);
    const entries = [];
    const addFile = (fp, tag = "") => {
      try {
        const st = fs.statSync(fp);
        entries.push(`${tag || path.basename(fp).toLowerCase()}:${st.size}:${Math.trunc(st.mtimeMs)}`);
      } catch {}
    };
    if (stat.isFile()) {
      const ext = path.extname(inputPath).toLowerCase();
      if (UE_ARCHIVE_EXTS.has(ext)) {
        const stem = path.basename(inputPath, ext);
        const dir = path.dirname(inputPath);
        for (const sExt of [".pak", ".utoc", ".ucas"]) {
          const sib = path.join(dir, `${stem}${sExt}`);
          if (fs.existsSync(sib)) addFile(sib);
        }
      } else {
        addFile(inputPath);
      }
    } else if (stat.isDirectory()) {
      const files = walkFiles(inputPath);
      for (const f of files) {
        if (UE_ARCHIVE_EXTS.has(f.ext) || MODEL_EXTS.has(f.ext) || f.ext === ".json" || f.ext === ".jsonc") {
          addFile(f.full, f.rel.toLowerCase());
        }
      }
    }
    if (parentModDir && fs.existsSync(parentModDir) && path.resolve(parentModDir) !== path.resolve(inputPath)) {
      addFile(path.join(parentModDir, "mod.json"), "parent/mod.json");
      const bDir = path.join(parentModDir, "buildings");
      if (fs.existsSync(bDir)) {
        for (const f of walkFiles(bDir).filter((x) => x.ext === ".json" || x.ext === ".jsonc")) {
          addFile(f.full, `parent/buildings/${f.rel.toLowerCase()}`);
        }
      }
    }
    if (!entries.length) return "";
    entries.sort();
    const { sha256Buffer } = require("./appdata");
    return sha256Buffer(Buffer.from(entries.join("|"), "utf8")).slice(0, 24);
  } catch {
    return "";
  }
}

function tryFastSkipUnchangedKit({ paths, candidateKitId, sourceStamp, inputPath }) {
  if (!candidateKitId || !sourceStamp) return null;
  const kitId = slugifyId(candidateKitId);
  const kitDir = path.join(paths.modsDir, kitId);
  const manifest = readJsonSafe(path.join(kitDir, "manifest.json"), null);
  if (!manifest || !manifest.source_stamp || manifest.source_stamp !== sourceStamp) return null;
  if (!Array.isArray(manifest.pieces) || manifest.pieces.length === 0) return null;
  // Spot-check that cached targets.json and primary asset files still exist on disk
  if (!fs.existsSync(path.join(kitDir, "targets.json"))) return null;
  for (const row of manifest.pieces) {
    for (const rel of row.asset_files || []) {
      const full = path.resolve(kitDir, normalizeRelPath(rel));
      if (!fs.existsSync(full)) return null;
    }
  }
  const unchangedCount = manifest.pieces.length;
  return {
    applied: false,
    skippedUnchanged: true,
    dryRun: false,
    manifest,
    diff: {
      kitId: manifest.kit_id,
      kitName: manifest.kit_name,
      isUpdate: true,
      previousVersion: manifest.version || "",
      nextVersion: manifest.version || "",
      summary: { added: 0, modified: 0, unchanged: unchangedCount, removed: 0, total: unchangedCount },
      added: [],
      modified: [],
      removed: [],
    },
    sourcePath: inputPath,
  };
}

async function importModSource({
  inputPath,
  kitId = "",
  kitName = "",
  version = "",
  dryRun = false,
  skipIfUnchanged = false,
  includeVanilla = false,
  parentModDir = "",
  appDataRoot = "",
  usmapPath = "",
  vanillaPaksDir = "",
  resourcesPath = "",
  repoRoot = "",
  onProgress = null,
}) {
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`Import source does not exist: ${inputPath}`);
  }
  const startedAt = Date.now();
  const paths = ensureAppDataDirs(appDataRoot);
  const sourceStamp = computeSourceStamp(inputPath, parentModDir);

  // Instant <5ms fast path when re-syncing an unchanged archive/folder
  if (skipIfUnchanged && !dryRun && sourceStamp) {
    const ext = path.extname(inputPath).toLowerCase();
    const stemGuess = path.basename(inputPath, ext).replace(/(_P|\.rsdwkit)$/i, "");
    const candidateIds = [kitId, kitName ? slugifyId(kitName) : "", stemGuess ? slugifyId(stemGuess) : ""].filter(Boolean);
    for (const cid of candidateIds) {
      const skipped = tryFastSkipUnchangedKit({ paths, candidateKitId: cid, sourceStamp, inputPath });
      if (skipped) {
        const elapsedMs = Date.now() - startedAt;
        onProgress?.({ stage: "done", message: `${skipped.diff.kitName} is already up to date (skipped in ${elapsedMs}ms).`, percent: 100 });
        return { ...skipped, elapsedMs };
      }
    }
  }

  const stageDir = createTempStageDir(paths, "mod-import");

  const stages = {
    buildingPieces: { label: "Building Pieces", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
    items: { label: "Items & Props", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
    worldspaces: { label: "Worldspaces", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
    cache: { label: "AppData Cache", status: "pending", pct: 0, count: 0, detail: "Waiting..." },
  };
  const emitStages = (stageKey, message) => {
    onProgress?.({
      stage: stageKey,
      message,
      stages: {
        buildingPieces: { ...stages.buildingPieces },
        items: { ...stages.items },
        worldspaces: { ...stages.worldspaces },
        cache: { ...stages.cache },
      },
    });
  };
  const wrapExtractorProgress = (payload) => {
    const msg = String(payload?.message || "");
    const completed = Number(payload?.completed || 0);
    const total = Math.max(1, Number(payload?.total || 100));
    const rawPct = Math.max(5, Math.min(98, Math.round((completed / total) * 100)));
    stages.buildingPieces.status = "running";
    stages.buildingPieces.pct = Math.max(stages.buildingPieces.pct, rawPct);
    stages.buildingPieces.detail = msg || "Extracting building pieces...";
    if (rawPct >= 45) {
      stages.items.status = "running";
      stages.items.pct = Math.max(stages.items.pct, Math.min(90, Math.round((rawPct - 30) * 1.3)));
      stages.items.detail = "Scanning item & prop meshes...";
    }
    emitStages(payload?.stage || "extract", msg);
  };

  try {
    const sourceKind = detectSourceKind(inputPath);
    stages.buildingPieces = { ...stages.buildingPieces, status: "running", pct: 8, detail: `Scanning ${path.basename(inputPath)}...` };
    emitStages("scan", `Analyzing ${path.basename(inputPath)} (${sourceKind})...`);

    const extractorExe = findUeExtractorExecutable({ resourcesPath, repoRoot });
    const resolvedUsmap = findUsmapFile({
      explicitPath: usmapPath,
      appDataPaths: paths,
      resourcesPath,
      repoRoot,
    });

    let staged = null;
    let worldspaceScanDir = parentModDir || (fs.statSync(inputPath).isDirectory() ? inputPath : path.dirname(inputPath));

    if (sourceKind === "ue5_archive_file" || sourceKind === "ue5_archive_dir") {
      // Zero-copy single-pak extraction: pass --input-stem directly to RsdwModExtractor so we NEVER copy multi-GB .ucas files!
      let ueInput = inputPath;
      if (sourceKind === "ue5_archive_file") {
        const stem = path.basename(inputPath, path.extname(inputPath));
        const parent = path.dirname(inputPath);
        const depPaksDirs = resolveRuneSchemaDepPaks(parentModDir, vanillaPaksDir);
        if (parentModDir && fs.existsSync(parentModDir)) {
          const parentPaks = fs.readdirSync(parentModDir, { withFileTypes: true }).find(
            (e) => e.isDirectory() && e.name.toLowerCase() === "paks"
          );
          if (parentPaks) depPaksDirs.push(path.join(parentModDir, parentPaks.name));
        }
        staged = await runUeExtractor({
          inputPath: parent,
          inputStem: stem,
          stageDir,
          kitName: kitName || humanizeStem(stem.replace(/_P$/i, "")),
          kitId: kitId || slugifyId(stem.replace(/_P$/i, "")),
          usmapPath: resolvedUsmap,
          vanillaPaksDir,
          depPaksDirs,
          includeVanilla,
          extractorExe,
          onProgress: wrapExtractorProgress,
        });
        staged.sourcePath = inputPath;
        staged.pakStem = stem;
        staged.moveFromStage = true;
        if (parentModDir && fs.existsSync(parentModDir)) {
          staged = mergeRuneSchemaOverrides(staged, parentModDir);
          staged.parentModDir = parentModDir;
          const idFromMod = readIdTxtSafe(parentModDir);
          if (idFromMod) staged.nexusModId = idFromMod;
        } else {
          const idFromDir = readIdTxtSafe(parent);
          if (idFromDir) staged.nexusModId = idFromDir;
        }
      } else {
        // Directory containing .pak/.utoc/.ucas (including RuneSchema mod folders with internal /paks)
        const internalPaks = fs.readdirSync(ueInput, { withFileTypes: true }).find(
          (e) => e.isDirectory() && e.name.toLowerCase() === "paks"
        );
        const modJson = parseJsoncSafe(path.join(ueInput, "mod.json"));
        const extractorInput = internalPaks ? path.join(ueInput, internalPaks.name) : ueInput;
        const defaultName = (modJson?.name && String(modJson.name).trim()) || humanizeStem(path.basename(ueInput));
        const defaultId = (modJson?.id && slugifyId(modJson.id)) || slugifyId(kitName || defaultName);
        const depPaksDirs = resolveRuneSchemaDepPaks(ueInput, vanillaPaksDir);
        staged = await runUeExtractor({
          inputPath: extractorInput,
          stageDir,
          kitName: kitName || defaultName,
          kitId: kitId || defaultId,
          usmapPath: resolvedUsmap,
          vanillaPaksDir,
          depPaksDirs,
          includeVanilla,
          extractorExe,
          onProgress: wrapExtractorProgress,
        });
        staged = mergeRuneSchemaOverrides(staged, ueInput);
        staged.sourcePath = inputPath;
        staged.parentModDir = ueInput;
        staged.moveFromStage = true;
        const idFromMod = readIdTxtSafe(ueInput);
        if (idFromMod) staged.nexusModId = idFromMod;
      }
    } else if (sourceKind === "zip") {
      stages.buildingPieces = { ...stages.buildingPieces, status: "running", pct: 20, detail: `Unpacking ${path.basename(inputPath)}...` };
      emitStages("unzip", `Extracting archive ${path.basename(inputPath)}...`);
      const unzipDir = createTempStageDir(paths, "unzip");
      try {
        const zip = new AdmZip(inputPath);
        zip.extractAllTo(unzipDir, true);
        worldspaceScanDir = unzipDir;
        const extractedFiles = walkFiles(unzipDir);
        const hasUeArchives = extractedFiles.some((f) => UE_ARCHIVE_EXTS.has(f.ext));
        const baseName = path.basename(inputPath, ".zip").replace(/\.rsdwkit$/i, "");
        if (hasUeArchives) {
          staged = await runUeExtractor({
            inputPath: unzipDir,
            stageDir,
            kitName: kitName || humanizeStem(baseName),
            kitId: kitId || slugifyId(baseName),
            usmapPath: resolvedUsmap,
            vanillaPaksDir,
            depPaksDirs: resolveRuneSchemaDepPaks("", vanillaPaksDir),
            extractorExe,
            onProgress: wrapExtractorProgress,
          });
          staged.moveFromStage = true;
        } else {
          staged = stageModelKitFromDirectory(unzipDir, {
            kitId: kitId || slugifyId(baseName),
            kitName: kitName || humanizeStem(baseName),
            version,
            sourcePath: inputPath,
            sourceType: "zip_kit",
          });
          staged.moveFromStage = true;
          staged.sourceStamp = sourceStamp;
          // Complete all 4 stages while unzipDir still exists
          const bpCount = staged.pieces.filter((p) => p.asset_kind === "building_piece").length;
          const itemCount = staged.pieces.filter((p) => p.asset_kind !== "building_piece").length;
          stages.buildingPieces = { ...stages.buildingPieces, status: "done", pct: 100, count: bpCount, detail: `${bpCount} building piece${bpCount === 1 ? "" : "s"}` };
          stages.items = { ...stages.items, status: "done", pct: 100, count: itemCount, detail: itemCount ? `${itemCount} item/prop asset${itemCount === 1 ? "" : "s"}` : "None found" };
          stages.worldspaces = { ...stages.worldspaces, status: "running", pct: 45, detail: "Scanning regions & levels..." };
          emitStages("worldspaces", "Scanning mod for worldspaces & regions...");
          const ws = scanAndCacheModWorldspaces({ sourceDir: unzipDir, parentModDir, appDataRoot: dryRun ? null : appDataRoot, kitId: staged.kitId, kitName: staged.kitName });
          stages.worldspaces = { ...stages.worldspaces, status: "done", pct: 100, count: ws.count, detail: ws.count ? `${ws.count} worldspace${ws.count === 1 ? "" : "s"} cached` : "None in mod" };
          stages.cache = { ...stages.cache, status: "running", pct: 55, detail: dryRun ? "Comparing diff..." : "Writing assets to AppData cache..." };
          emitStages("diff", `Comparing ${staged.pieces.length} pieces against AppData...`);
          const res = applyKitImport(staged, { appDataRoot, dryRun });
          const s = res.diff?.summary || {};
          const elapsedMs = Date.now() - startedAt;
          stages.cache = { ...stages.cache, status: "done", pct: 100, count: staged.pieces.length, detail: dryRun ? `Diff ready (+${s.added || 0} / ~${s.modified || 0} / -${s.removed || 0})` : `Cached (+${s.added || 0} / ~${s.modified || 0} / -${s.removed || 0})` };
          emitStages("done", `Imported ${staged.kitName} in ${(elapsedMs / 1000).toFixed(1)}s`);
          return { ...res, elapsedMs, scanSummary: { buildingPieces: bpCount, items: itemCount, worldspaces: ws.count, worldspaceNames: ws.worldspaces.map((w) => w.name), stages } };
        }
      } finally {
        cleanupDirSafe(unzipDir);
      }
    } else if (sourceKind === "single_model") {
      const base = path.basename(inputPath);
      const stem = path.basename(inputPath, path.extname(inputPath));
      fs.copyFileSync(inputPath, path.join(stageDir, base));
      staged = stageModelKitFromDirectory(stageDir, {
        kitId: kitId || slugifyId(kitName || stem),
        kitName: kitName || humanizeStem(stem),
        version,
        sourcePath: inputPath,
        sourceType: "single_model",
      });
    } else if (sourceKind === "directory") {
      staged = stageModelKitFromDirectory(inputPath, {
        kitId,
        kitName,
        version,
        sourcePath: inputPath,
        sourceType: "folder_kit",
      });
    } else {
      throw new Error(`Unsupported import file type: ${path.basename(inputPath)}`);
    }

    if (!staged || !staged.pieces.length) {
      throw new Error(
        "No building pieces or 3D models (.glb/.gltf/.fbx/.obj) were found in the selected source."
      );
    }

    // Finalize Stage 1 (Building Pieces) & Stage 2 (Items & Props)
    const bpCount = staged.pieces.filter((p) => p.asset_kind === "building_piece").length;
    const itemAssetsCount = staged.pieces.filter((p) => p.asset_kind !== "building_piece").length;
    const extraItemDefs = countModItemDefinitions(parentModDir || (fs.statSync(inputPath).isDirectory() ? inputPath : ""));
    const totalItems = itemAssetsCount + extraItemDefs;
    stages.buildingPieces = { ...stages.buildingPieces, status: "done", pct: 100, count: bpCount, detail: `${bpCount} building piece${bpCount === 1 ? "" : "s"}` };
    stages.items = { ...stages.items, status: "done", pct: 100, count: totalItems, detail: totalItems ? `${totalItems} item/prop${totalItems === 1 ? "" : "s"}` : "None found" };

    // Stage 3: Scan & Cache Worldspaces / Regions (.regions.jsonc, gate-entry.json, .umap)
    stages.worldspaces = { ...stages.worldspaces, status: "running", pct: 40, detail: "Scanning regions, realms & .umap levels..." };
    emitStages("worldspaces", "Scanning mod for worldspaces & custom regions...");
    const ws = scanAndCacheModWorldspaces({
      sourceDir: worldspaceScanDir,
      parentModDir: parentModDir || staged.parentModDir || "",
      appDataRoot: dryRun ? null : appDataRoot,
      kitId: staged.kitId,
      kitName: staged.kitName,
    });
    stages.worldspaces = {
      ...stages.worldspaces,
      status: "done",
      pct: 100,
      count: ws.count,
      detail: ws.count ? `${ws.count} worldspace${ws.count === 1 ? "" : "s"} (${ws.worldspaces.slice(0, 2).map((w) => w.name).join(", ")})` : "None in mod",
    };

    // Stage 4: Diff & Cache into AppData
    staged.sourceStamp = sourceStamp;
    stages.cache = { ...stages.cache, status: "running", pct: 55, detail: dryRun ? "Comparing diff against AppData..." : `Caching ${staged.pieces.length} assets into AppData...` };
    emitStages("diff", `Comparing ${staged.pieces.length} pieces against AppData...`);
    const result = applyKitImport(staged, { appDataRoot, dryRun });
    const s = result.diff?.summary || {};
    const elapsedMs = Date.now() - startedAt;
    stages.cache = {
      ...stages.cache,
      status: "done",
      pct: 100,
      count: staged.pieces.length,
      detail: dryRun
        ? `Diff ready (+${s.added || 0} / ~${s.modified || 0} / -${s.removed || 0})`
        : `Cached (+${s.added || 0} / ~${s.modified || 0} / -${s.removed || 0}) in ${(elapsedMs / 1000).toFixed(1)}s`,
    };
    emitStages("done", `Imported ${staged.kitName} in ${(elapsedMs / 1000).toFixed(1)}s`);
    return {
      ...result,
      elapsedMs,
      scanSummary: {
        buildingPieces: bpCount,
        items: totalItems,
        worldspaces: ws.count,
        worldspaceNames: ws.worldspaces.map((w) => w.name),
        stages,
      },
    };
  } finally {
    cleanupDirSafe(stageDir);
  }
}

module.exports = {
  importModSource,
  computeSourceStamp,
  stageModelKitFromDirectory,
  scanAndCacheModWorldspaces,
  findUeExtractorExecutable,
  findUsmapFile,
  stripJsonComments,
};
