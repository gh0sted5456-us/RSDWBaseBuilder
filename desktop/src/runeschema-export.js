const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function sanitizeModId(raw, fallback = "CustomBaseKit") {
  const cleaned = String(raw || "")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .slice(0, 42);
  return cleaned || fallback;
}

function sanitizeAssetSlug(raw, fallback = "CustomPiece") {
  const cleaned = String(raw || "")
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

function sanitizeRegistryKey(modId, slug) {
  return `${String(modId).toLowerCase()}_${String(slug).toLowerCase()}`
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function deterministicPersistenceId(seed) {
  return crypto
    .createHash("sha256")
    .update(String(seed || "rsdw-piece"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

function stripClassPrefix(p) {
  const s = String(p || "").trim();
  const sp = s.indexOf(" ");
  if (sp > 0 && s.slice(sp + 1).startsWith("/")) return s.slice(sp + 1).trim();
  return s;
}

function buildUe5CookPythonScript({ modId, modName, contentRoot, pieceEntries }) {
  const manifestJson = JSON.stringify(
    pieceEntries.map((p) => ({
      slug: p.slug,
      regKey: p.id,
      displayName: p.displayName,
      pieceMode: p.pieceMode || "building_piece",
      meshFile: p.meshRelPath,
      iconFile: p.iconRelPath,
      textures: p.textureFiles || [],
      meshAssetPath: p.ueMeshPath,
      iconAssetPath: p.ueIconPath,
      bpAssetPath: p.ueBpPath,
      dataAssetPath: p.ueDataPath,
      derivedAssetPath: p.ueDerivedPath,
      stationTablePath: p.ueStationTablePath || "",
      stationRowName: p.stationRowName || "",
      parentBpAssetPath: p.parentBpAssetPath || "/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase",
      cloneSourceAsset: p.cloneSourceAsset || "",
      collection: p.collection,
      buildingPieceData: p.buildingPieceData || {},
      placementProfile: p.placementProfile || "FloorPropProfile",
      placementZOffset: Number(p.placementZOffset || 0),
      stabilityProfile: p.stabilityProfile || "Prop",
      xpEventRow: p.xpEventRow || "Build_Decoration_Tier1",
      stationConfig: p.stationConfig || {},
      collisionConfig: p.collisionConfig || { mode: "convex_close", profileName: "BlockAllDynamic", hullCount: 8, maxHullVerts: 16, hullPrecision: 100000, primitives: [] },
    })),
    null,
    2
  );

  return `"""
RSDW Base Builder -> RuneSchema UE 5.6.1 Full Asset Authoring Script
Mod: ${modName} (${modId})
Content Root: ${contentRoot}

Authors spec-verified Dragonwilds UE 5.6.1 assets for:
  - Building Pieces (BP_BaseBuilding_PropBase child + BuildingPieceDerivedData + BuildingPieceData)
  - New Crafting Stations (Station BP child + DT_<slug> CraftingStationDataTableRow + DerivedData + BuildingPieceData)
  - New Processing Stations (Processing Station BP child + DerivedData + BuildingPieceData)
  - Alternative Looks / Station Reskins (New standalone BuildingPieceData + DerivedData + child BP inheriting target station's exact crafting/processing interface & recipe table — NO $Clone)
  - Custom Editable Collision (Cubes / Spheres / Capsules, Auto Convex Close Profile, Exact Mesh Complex-as-Simple, Tight Fitted Box, or No Collision)

Writes _authored_packages.json so Phase 2 cooks ONLY /Game/Mods/${modId}/... packages!
"""
import os
import json
import hashlib
import base64
import unreal as u

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CONTENT_ROOT = ${JSON.stringify(contentRoot)}
PIECES = json.loads(${JSON.stringify(manifestJson)})

tools = u.AssetToolsHelpers.get_asset_tools()
assets = u.EditorAssetLibrary
mel = u.MaterialEditingLibrary
authored_packages = []

def save_asset(obj, track=True):
    assert obj is not None
    assets.save_loaded_asset(obj, False)
    if track:
        pkg = obj.get_path_name().split(".")[0]
        if pkg.startswith("/Game/Mods/") and pkg not in authored_packages:
            authored_packages.append(pkg)

def load_or_create_data_asset(pkg_path, cls_name):
    if assets.does_asset_exist(pkg_path):
        return assets.load_asset(pkg_path)
    cls = u.load_class(None, "/Script/Dominion." + cls_name)
    if not cls:
        u.log_warning(f"[RuneSchemaExport] Class /Script/Dominion.{cls_name} not loaded in this UE project.")
        return None
    factory = u.DataAssetFactory()
    factory.set_editor_property("data_asset_class", cls)
    folder, name = pkg_path.rsplit("/", 1)
    return tools.create_asset(name, folder, u.DataAsset, factory)

def load_or_create_table(pkg_path, row_struct_path="/Script/Engine.TableRowBase"):
    if assets.does_asset_exist(pkg_path):
        return assets.load_asset(pkg_path)
    factory = u.DataTableFactory()
    st = u.load_object(None, row_struct_path) or u.load_object(None, "/Script/Engine.TableRowBase")
    if st:
        factory.set_editor_property("struct", st)
    folder, name = pkg_path.rsplit("/", 1)
    obj = tools.create_asset(name, folder, u.DataTable, factory)
    if obj:
        assets.save_loaded_asset(obj, False)
    return obj

def import_file(src_path, dest_folder, dest_name):
    if not src_path or not os.path.exists(src_path):
        u.log_warning(f"[RuneSchemaExport] Missing source file: {src_path}")
        return None
    task = u.AssetImportTask()
    task.filename = src_path
    task.destination_path = dest_folder
    task.destination_name = dest_name
    task.automated = True
    task.replace_existing = True
    task.replace_existing_settings = True
    task.save = True
    tools.import_asset_tasks([task])
    obj_path = f"{dest_folder}/{dest_name}"
    if assets.does_asset_exist(obj_path):
        return assets.load_asset(obj_path)
    if task.imported_object_paths:
        return assets.load_asset(task.imported_object_paths[0])
    return None

def try_set_prop(obj, prop_name, value):
    if value is None or value == "":
        return
    try:
        obj.set_editor_property(prop_name, value)
    except Exception as ex:
        u.log_warning(f"[RuneSchemaExport] Skipped {prop_name}: {ex}")

def make_persistence_id(key):
    raw = hashlib.sha256((f"${modId}/v1/{key}").encode()).digest()
    return base64.urlsafe_b64encode(raw[:16]).decode().rstrip("=")

placement_dt = load_or_create_table("/Game/Gameplay/BaseBuilding_New/DT_PlacementProfile")
stability_dt = load_or_create_table("/Game/Gameplay/BaseBuilding_New/DT_StabilityProfile")
xp_dt = load_or_create_table("/Game/Gameplay/Progress/XPEventTables/DT_XPEvents_Building")

for entry in PIECES:
    slug = entry["slug"]
    mode = entry.get("pieceMode", "building_piece")
    mesh_src = os.path.join(SCRIPT_DIR, entry["meshFile"].replace("/", os.sep))
    icon_src = os.path.join(SCRIPT_DIR, entry["iconFile"].replace("/", os.sep)) if entry.get("iconFile") else ""

    # 1. Import Static Mesh (+ any companion textures) & Author Custom Collision
    mesh = import_file(mesh_src, f"{CONTENT_ROOT}/Meshes", f"SM_{slug}")
    col_cfg = entry.get("collisionConfig") or {}
    col_mode = str(col_cfg.get("mode") or "convex_close").strip().lower()
    col_profile = str(col_cfg.get("profileName") or ("NoCollision" if col_mode == "none" else "BlockAllDynamic")).strip()
    if mesh:
        try:
            sub = u.get_engine_subsystem(u.StaticMeshEditorSubsystem) if hasattr(u, "StaticMeshEditorSubsystem") else None
            body = mesh.get_editor_property("body_setup")
            if sub:
                try:
                    sub.remove_collisions(mesh)
                except Exception:
                    pass
            if col_mode == "none":
                if body:
                    try_set_prop(body, "collision_trace_flag", u.CollisionTraceFlag.CTF_USE_DEFAULT)
            elif col_mode == "complex_exact":
                if body:
                    try_set_prop(body, "collision_trace_flag", u.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE)
            elif col_mode == "simple_box":
                if body:
                    try_set_prop(body, "collision_trace_flag", u.CollisionTraceFlag.CTF_USE_DEFAULT)
                    b = mesh.get_bounds()
                    agg = body.get_editor_property("agg_geom")
                    box_elem = u.KBoxElem()
                    box_elem.set_editor_property("center", b.origin)
                    box_elem.set_editor_property("x", max(2.0, float(b.box_extent.x) * 2.0))
                    box_elem.set_editor_property("y", max(2.0, float(b.box_extent.y) * 2.0))
                    box_elem.set_editor_property("z", max(2.0, float(b.box_extent.z) * 2.0))
                    agg.set_editor_property("box_elems", [box_elem])
                    body.set_editor_property("agg_geom", agg)
                    mesh.set_editor_property("body_setup", body)
            elif col_mode == "custom" and body:
                try_set_prop(body, "collision_trace_flag", u.CollisionTraceFlag.CTF_USE_DEFAULT)
                agg = body.get_editor_property("agg_geom")
                boxes, spheres, capsules = [], [], []
                for prim in col_cfg.get("primitives") or []:
                    ptype = str(prim.get("type") or "box").lower()
                    cx = float(prim.get("cx", 0.0))
                    cy = float(prim.get("cy", 0.0))
                    cz = float(prim.get("cz", 0.0))
                    rot = u.Rotator(float(prim.get("rx", 0.0)), float(prim.get("rz", 0.0)), float(prim.get("ry", 0.0)))
                    if ptype == "sphere":
                        el = u.KSphereElem()
                        el.set_editor_property("center", u.Vector(cx, cy, cz))
                        el.set_editor_property("radius", max(1.0, float(prim.get("radius", 50.0))))
                        spheres.append(el)
                    elif ptype == "capsule":
                        el = u.KSphylElem()
                        el.set_editor_property("center", u.Vector(cx, cy, cz))
                        el.set_editor_property("radius", max(1.0, float(prim.get("radius", 30.0))))
                        el.set_editor_property("length", max(1.0, float(prim.get("length", 80.0))))
                        el.set_editor_property("rotation", rot)
                        capsules.append(el)
                    else:
                        el = u.KBoxElem()
                        el.set_editor_property("center", u.Vector(cx, cy, cz))
                        el.set_editor_property("x", max(2.0, float(prim.get("sx", 100.0))))
                        el.set_editor_property("y", max(2.0, float(prim.get("sy", 100.0))))
                        el.set_editor_property("z", max(2.0, float(prim.get("sz", 100.0))))
                        el.set_editor_property("rotation", rot)
                        boxes.append(el)
                agg.set_editor_property("box_elems", boxes)
                agg.set_editor_property("sphere_elems", spheres)
                agg.set_editor_property("sphyl_elems", capsules)
                body.set_editor_property("agg_geom", agg)
                mesh.set_editor_property("body_setup", body)
                u.log(f"[RuneSchemaExport] Authored custom collision on SM_{slug}: {len(boxes)} box, {len(spheres)} sphere, {len(capsules)} capsule")
            else:
                # Default: convex_close (Auto Convex Decomposition Close Profile)
                if body:
                    try_set_prop(body, "collision_trace_flag", u.CollisionTraceFlag.CTF_USE_DEFAULT)
                if sub:
                    hc = max(1, min(24, int(col_cfg.get("hullCount", 8))))
                    mv = max(8, min(32, int(col_cfg.get("maxHullVerts", 16))))
                    hp = max(10000, min(500000, int(col_cfg.get("hullPrecision", 100000))))
                    sub.set_convex_decomposition_collisions(mesh, hc, mv, hp)
        except Exception as ex:
            u.log_warning(f"[RuneSchemaExport] Collision authoring note for SM_{slug}: {ex}")
        save_asset(mesh)

    # Track any auto-imported materials/textures inside CONTENT_ROOT/Meshes
    for asset_path in assets.list_assets(f"{CONTENT_ROOT}/Meshes", recursive=True, include_folder=False):
        pkg = asset_path.split(".")[0]
        if pkg not in authored_packages:
            authored_packages.append(pkg)

    # 2. Import UI Icon
    icon_obj = None
    if icon_src and os.path.exists(icon_src):
        icon_obj = import_file(icon_src, f"{CONTENT_ROOT}/Icons", f"T_{slug}_Icon")
        if icon_obj:
            icon_obj.set_editor_property("srgb", True)
            icon_obj.set_editor_property("compression_settings", u.TextureCompressionSettings.TC_EDITOR_ICON)
            icon_obj.set_editor_property("lod_group", u.TextureGroup.TEXTUREGROUP_UI)
            save_asset(icon_obj)

    # 3. Author Child Blueprint Actor (BP_<slug>) inheriting from BP_BaseBuilding_PropBase or Target Station BP
    parent_bp_path = entry.get("parentBpAssetPath") or "/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase"
    parent_asset = assets.load_asset(parent_bp_path) if assets.does_asset_exist(parent_bp_path) else None
    if not parent_asset and assets.does_asset_exist("/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase"):
        parent_asset = assets.load_asset("/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase")

    bp_path = f"{CONTENT_ROOT}/Actors/BP_{slug}"
    bp_asset = None
    if parent_asset:
        if assets.does_asset_exist(bp_path):
            bp_asset = assets.load_asset(bp_path)
        else:
            bp_factory = u.BlueprintFactory()
            bp_factory.set_editor_property("parent_class", parent_asset.generated_class())
            bp_asset = tools.create_asset(f"BP_{slug}", f"{CONTENT_ROOT}/Actors", u.Blueprint, bp_factory)
        if bp_asset:
            u.BlueprintEditorLibrary.compile_blueprint(bp_asset)
            cdo = u.get_default_object(bp_asset.generated_class())
            bounds = mesh.get_bounds() if mesh else None
            if cdo and bounds:
                try_set_prop(cdo, "building_piece_local_bounds", bounds)
                try:
                    binding = cdo.get_editor_property("building_piece")
                    binding.set_editor_property("building_actor", cdo)
                    cdo.set_editor_property("building_piece", binding)
                except Exception:
                    pass
                # Swap StaticMeshComponent on CDO (works for PropBase, new stations, AND station alt-look BPs inheriting the original station interface!)
                try:
                    sm_comp = cdo.get_editor_property("static_mesh")
                    if sm_comp and mesh:
                        sm_comp.set_static_mesh(mesh)
                        sm_comp.set_editor_property("component_tags", [u.Name("BuildingMesh")])
                        if col_profile:
                            sm_comp.set_collision_profile_name(u.Name(col_profile))
                except Exception:
                    for comp in cdo.get_components_by_class(u.StaticMeshComponent):
                        if mesh:
                            comp.set_static_mesh(mesh)
                            if col_profile:
                                try:
                                    comp.set_collision_profile_name(u.Name(col_profile))
                                except Exception:
                                    pass
                            break
                try:
                    collider = cdo.get_editor_property("collider")
                    if collider:
                        collider.set_box_extent(bounds.box_extent, False)
                        collider.set_editor_property("relative_location", bounds.origin)
                except Exception:
                    pass

            # For new Crafting Stations: wire CraftingStationComponent options & optional custom DataTable
            if mode == "crafting_station" and cdo:
                st_cfg = entry.get("stationConfig") or {}
                if entry.get("stationTablePath"):
                    dt_pkg = entry["stationTablePath"].split(".")[0]
                    st_dt = load_or_create_table(dt_pkg, "/Script/Dominion.CraftingStationDataTableRow")
                    if st_dt:
                        save_asset(st_dt)
                try:
                    csc_cls = u.load_class(None, "/Script/Dominion.CraftingStationComponent")
                    if csc_cls:
                        comps = cdo.get_components_by_class(csc_cls)
                        if comps:
                            csc = comps[0]
                            try_set_prop(csc, "display_name", entry["displayName"])
                            try_set_prop(csc, "have_repair_option", bool(st_cfg.get("haveRepairOption", False)))
                            try_set_prop(csc, "have_masterwork_option", bool(st_cfg.get("haveMasterworkOption", False)))
                except Exception as ex:
                    u.log_warning(f"[RuneSchemaExport] CraftingStationComponent hook note: {ex}")

            u.BlueprintEditorLibrary.compile_blueprint(bp_asset)
            save_asset(bp_asset)

    # 4. Author BuildingPieceDerivedData + BuildingPieceData for ALL archetypes
    #    (Including station_reskin: a brand-new standalone BuildingPieceData item whose BP_<slug>
    #    inherits the target station's Blueprint & interface — NO $Clone!)
    if True:
        bpd_fields = entry.get("buildingPieceData") or {}
        data_pkg = f"{CONTENT_ROOT}/Data/BUILDPIECE_{slug}"
        derived_pkg = f"{data_pkg}_DerivedData"

        derived = load_or_create_data_asset(derived_pkg, "BuildingPieceDerivedData")
        if derived:
            try:
                native = derived.get_editor_property("native_components")
                native.import_text("(ComponentContainers=(/Script/Dominion.BuildingDamageNativeComponent(),/Script/Dominion.BuildingSnapNativeComponent(),/Script/Dominion.HealthNativeComponent()))")
                derived.set_editor_property("native_components", native)
            except Exception as ex:
                u.log_warning(f"[RuneSchemaExport] NativeComponents note: {ex}")
            if mesh:
                try_set_prop(derived, "building_piece_local_bounds", mesh.get_bounds())
            try_set_prop(derived, "placement_z_offset", float(entry.get("placementZOffset", 0.0)))
            if placement_dt:
                try_set_prop(derived, "placement_profile_row_handle", u.DataTableRowHandle(data_table=placement_dt, row_name=entry.get("placementProfile") or "FloorPropProfile"))
            save_asset(derived)

        piece = load_or_create_data_asset(data_pkg, "BuildingPieceData")
        if piece:
            pid = bpd_fields.get("PersistenceID") or make_persistence_id(entry["regKey"])
            try_set_prop(piece, "persistence_id", pid)
            try_set_prop(piece, "internal_name", bpd_fields.get("InternalName") or entry["regKey"])
            if derived:
                try_set_prop(piece, "derived_data", derived)
            try_set_prop(piece, "display_name", bpd_fields.get("DisplayName") or entry["displayName"])
            try_set_prop(piece, "description", bpd_fields.get("Description") or "")
            if icon_obj:
                try_set_prop(piece, "display_icon", icon_obj)
            if bp_asset:
                try_set_prop(piece, "buildable_actor", bp_asset.generated_class())
            tag_str = bpd_fields.get("PieceTag") or bpd_fields.get("Category") or "BaseBuilding.PieceType.Prop"
            try:
                tag = u.GameplayTag()
                tag.import_text(f'(TagName="{tag_str}")')
                piece.set_editor_property("piece_tag", tag)
            except Exception:
                pass
            if stability_dt:
                try_set_prop(piece, "building_stability_profile_row_handle", u.DataTableRowHandle(data_table=stability_dt, row_name=entry.get("stabilityProfile") or "Prop"))
            if xp_dt:
                try_set_prop(piece, "build_xp_event", u.DataTableRowHandle(data_table=xp_dt, row_name=entry.get("xpEventRow") or "Build_Decoration_Tier1"))
            if mesh:
                try:
                    piece.set_editor_property("building_piece_proxy_data", u.BuildingPieceProxyData(proxy_mesh=mesh))
                except Exception:
                    pass
            try_set_prop(piece, "construction_xp_on_build", int(bpd_fields.get("ConstructionXPOnBuild", 10)))
            try_set_prop(piece, "ignore_automatic_unlocks", bool(bpd_fields.get("bIgnoreAutomaticUnlocks", False)))
            try_set_prop(piece, "only_available_to_host", bool(bpd_fields.get("bOnlyAvailableToHost", False)))
            try_set_prop(piece, "should_be_visible_from_far_away", bool(bpd_fields.get("bShouldBeVisibleFromFarAway", True)))

            # Wire Requirements (ResourceRequirement array)
            req_list = []
            for req in bpd_fields.get("Requirements") or []:
                item_path = str(req.get("itemPath") or req.get("ItemData") or "").split(".")[0]
                amt = max(1, int(req.get("amount") or req.get("Amount") or 1))
                if item_path:
                    item_obj = load_or_create_data_asset(item_path, "ItemData")
                    if item_obj:
                        assets.save_loaded_asset(item_obj, False)
                        try:
                            req_list.append(u.ResourceRequirement(amount=amt, item_data=item_obj))
                        except Exception:
                            pass
            if req_list:
                try_set_prop(piece, "requirements", req_list)

            save_asset(piece)

manifest_out = os.path.join(SCRIPT_DIR, "_authored_packages.json")
with open(manifest_out, "w", encoding="utf-8") as fh:
    json.dump({"modId": "${modId}", "packages": sorted(set(authored_packages))}, fh, indent=2)

u.log(f"[RuneSchemaExport] RSDW_COOK_AUTHOR_OK: {len(authored_packages)} package(s) authored in {CONTENT_ROOT}")
`;
}

/**
 * Write a complete, spec-compliant RuneSchema building / station / reskin mod folder:
 *  - mod.json (format: 1)
 *  - buildings/<ModId>.json (supports Asset for standalone pieces/stations AND $Clone + Overrides for station reskins/variants!)
 *  - recipes/<ModId>.json (when custom crafting/processing recipes are defined)
 *  - registry.json
 *  - paks/<ModId>/ (output folder for cooked UE 5.6.1 .pak/.utoc/.ucas trio)
 *  - ue_source/ (Meshes, Textures, Icons, Data JSONs, cook_in_ue5.py)
 */
function writeRuneSchemaModExport({
  outputDir,
  modId,
  modName,
  version = "1.0.0",
  author = "Local Builder",
  pageIndex = 3,
  collectionName = "Custom Builds",
  unlockByDefault = true,
  curseforge = null,
  pieces = [],
}) {
  if (!outputDir) throw new Error("Output directory is required.");
  if (!Array.isArray(pieces) || !pieces.length) {
    throw new Error("At least one building piece or station is required for RuneSchema export.");
  }

  const cleanModId = sanitizeModId(modId || modName, "CustomBaseKit");
  const cleanModName = String(modName || cleanModId).trim();
  const contentRoot = `/Game/Mods/${cleanModId}`;

  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(path.join(outputDir, "buildings"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "paks", cleanModId), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "ue_source", "Meshes"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "ue_source", "Textures"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "ue_source", "Icons"), { recursive: true });

  const writtenFiles = [];
  let totalBytes = 0;

  function writeText(rel, text) {
    const full = path.join(outputDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const buf = Buffer.from(text, "utf8");
    fs.writeFileSync(full, buf);
    writtenFiles.push(rel.replace(/\\/g, "/"));
    totalBytes += buf.length;
  }

  function writeBase64(rel, b64) {
    const full = path.join(outputDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const buf = Buffer.from(String(b64 || ""), "base64");
    fs.writeFileSync(full, buf);
    writtenFiles.push(rel.replace(/\\/g, "/"));
    totalBytes += buf.length;
  }

  const modJson = {
    format: 1,
    id: cleanModId,
    name: cleanModName,
    version: String(version || "1.0.0").trim() || "1.0.0",
    author: String(author || "Local Builder").trim() || "Local Builder",
    contentRoot,
    requires: [],
  };
  writeText("mod.json", JSON.stringify(modJson, null, 2) + "\n");

  const buildingsJson = {};
  const recipesJson = {};
  const registryPieces = [];
  const writtenTexNames = new Set();
  const usedSlugs = new Set();

  for (let i = 0; i < pieces.length; i++) {
    const raw = pieces[i];
    const pieceMode = ["building_piece", "crafting_station", "processing_station", "station_reskin"].includes(raw.pieceMode)
      ? raw.pieceMode
      : "building_piece";

    let slug = sanitizeAssetSlug(raw.slug || raw.displayName, `Piece_${i + 1}`);
    let suffix = 2;
    while (usedSlugs.has(slug.toLowerCase())) {
      slug = `${sanitizeAssetSlug(raw.slug || raw.displayName, "Piece")}_${suffix++}`;
    }
    usedSlugs.add(slug.toLowerCase());

    const regKey = sanitizeRegistryKey(cleanModId, slug);
    const displayName = String(raw.displayName || slug).trim();
    const pieceCol = String(raw.collection || collectionName || "Custom Builds").trim();

    const meshRelPath = `Meshes/SM_${slug}.glb`;
    if (raw.glbBase64) {
      writeBase64(path.join("ue_source", meshRelPath), raw.glbBase64);
    }

    let iconRelPath = "";
    if (raw.iconDataUrl && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(raw.iconDataUrl)) {
      const m = raw.iconDataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (m) {
        const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
        iconRelPath = `Icons/T_${slug}_Icon.${ext}`;
        writeBase64(path.join("ue_source", iconRelPath), m[2]);
      }
    }

    const pieceTexFiles = [];
    for (const tex of raw.textures || []) {
      const tName = path.basename(String(tex.fileName || ""));
      if (!tName) continue;
      pieceTexFiles.push(`Textures/${tName}`);
      if (writtenTexNames.has(tName.toLowerCase())) continue;
      writtenTexNames.add(tName.toLowerCase());
      writeBase64(path.join("ue_source", "Textures", tName), tex.base64);
    }

    const ueDataPath = `${contentRoot}/Data/BUILDPIECE_${slug}.BUILDPIECE_${slug}`;
    const ueDerivedPath = `${contentRoot}/Data/BUILDPIECE_${slug}_DerivedData.BUILDPIECE_${slug}_DerivedData`;
    const ueBpPath = `${contentRoot}/Actors/BP_${slug}.BP_${slug}_C`;
    const ueMeshPath = `${contentRoot}/Meshes/SM_${slug}.SM_${slug}`;
    const ueIconPath = iconRelPath ? `${contentRoot}/Icons/T_${slug}_Icon.T_${slug}_Icon` : "";
    const ueStationTablePath =
      pieceMode === "crafting_station" ? `${contentRoot}/Data/DT_${slug}.DT_${slug}` : "";
    const stationRowName = pieceMode === "crafting_station" ? slug : "";

    const stationCfg = raw.stationConfig || {};
    const cloneSourceAsset = stripClassPrefix(stationCfg.baseStationAsset || "");
    const parentBpAssetPath =
      stripClassPrefix(stationCfg.baseStationBpAsset || "").split(".")[0] ||
      "/Game/Gameplay/BaseBuilding/Actors/BP_BaseBuilding_PropBase";

    const piecePageIndex = Number.isFinite(Number(raw.pageIndex))
      ? Number(raw.pageIndex)
      : Number.isFinite(Number(pageIndex))
      ? Number(pageIndex)
      : 3;
    const pieceUnlock = raw.unlockByDefault !== undefined ? Boolean(raw.unlockByDefault) : Boolean(unlockByDefault);

    // Build RuneSchema Overrides (strictly matching RuneSchema buildings.schema.json!)
    const overrides = {};
    if (stationCfg.interactName || displayName) {
      const names = {};
      if (pieceMode === "station_reskin" || stationCfg.overrideNames) {
        names.Menu = displayName;
        names.World = displayName;
        names.Catalogue = displayName;
        if (stationCfg.interactName) names.Interact = stationCfg.interactName;
      }
      if (Object.keys(names).length) overrides.Names = names;
    }

    const placementOv = {};
    if (stationCfg.placementProfile) placementOv.Profile = stationCfg.placementProfile;
    if (typeof stationCfg.requiresFoundation === "boolean") placementOv.RequiresFoundation = stationCfg.requiresFoundation;
    if (typeof stationCfg.requiresShelter === "boolean") placementOv.RequiresShelter = stationCfg.requiresShelter;
    if (stationCfg.snappingMode) placementOv.SnappingModeOverride = stationCfg.snappingMode;
    if (Object.keys(placementOv).length) overrides.Placement = placementOv;

    if (stationCfg.shelterInteraction && stationCfg.shelterInteraction !== "default") {
      overrides.Shelter = { InteractionRequirements: stationCfg.shelterInteraction };
    }
    if (Number.isFinite(Number(stationCfg.maxHealth)) && Number(stationCfg.maxHealth) > 0) {
      overrides.Health = { MaxHealth: Number(stationCfg.maxHealth) };
    }

    // Stability Profile Overrides (RuneSchema buildings.schema.json -> Overrides.Stability)
    // Supported across ALL 4 archetypes (Building Piece, Crafting Station, Processing Station, Station Reskin)
    const stabOv = {};
    if (stationCfg.stabilityProfile && (pieceMode === "station_reskin" || stationCfg.emitStabilityOverride)) {
      stabOv.Profile = stationCfg.stabilityProfile;
    }
    const stabNums = [
      ["stabilityMax", "MaxStability"],
      ["stabilityMin", "MinStability"],
      ["stabilityHorizontalLoss", "HorizontalLoss"],
      ["stabilityVerticalLoss", "VerticalLoss"],
    ];
    for (const [srcKey, dstKey] of stabNums) {
      const val = stationCfg[srcKey];
      if (val !== "" && val !== null && val !== undefined && Number.isFinite(Number(val)) && Number(val) >= 0) {
        stabOv[dstKey] = Number(val);
      }
    }
    if (Object.keys(stabOv).length) {
      if (!stabOv.Profile && stationCfg.stabilityProfile) {
        stabOv.Profile = stationCfg.stabilityProfile;
      }
      overrides.Stability = stabOv;
    }
    if (Number.isFinite(Number(stationCfg.placementZOffset)) && Number(stationCfg.placementZOffset) !== 0) {
      overrides.DerivedData = { PlacementZOffset: Number(stationCfg.placementZOffset) };
    }

    // Processing Station Overrides (matches buildings.schema.json -> Overrides.Processing 100%!)
    if (pieceMode === "processing_station" || (pieceMode === "station_reskin" && stationCfg.isProcessing)) {
      const proc = {};
      if (Number.isFinite(Number(stationCfg.processingRate)) && Number(stationCfg.processingRate) > 0) {
        proc.Rate = Number(stationCfg.processingRate);
      }
      if (Number.isFinite(Number(stationCfg.maxResourceSlots)) && Number(stationCfg.maxResourceSlots) >= 1) {
        proc.MaxResourceSlots = Math.round(Number(stationCfg.maxResourceSlots));
      }
      if (Number.isFinite(Number(stationCfg.maxFuelSlots)) && Number(stationCfg.maxFuelSlots) >= 0) {
        proc.MaxFuelSlots = Math.round(Number(stationCfg.maxFuelSlots));
      }
      if (Number.isFinite(Number(stationCfg.influenceRange)) && Number(stationCfg.influenceRange) >= 0) {
        proc.InfluenceRange = Number(stationCfg.influenceRange);
      }
      if (typeof stationCfg.autoStartProcess === "boolean") proc.AutoStartProcess = stationCfg.autoStartProcess;
      if (typeof stationCfg.canProcessBeStartedThroughUI === "boolean") {
        proc.CanProcessBeStartedThroughUI = stationCfg.canProcessBeStartedThroughUI;
      }
      if (typeof stationCfg.ignitesBurning === "boolean") proc.IgnitesBurning = stationCfg.ignitesBurning;
      if (typeof stationCfg.stopsWhenRecipeChanges === "boolean") {
        proc.StopsWhenRecipeChanges = stationCfg.stopsWhenRecipeChanges;
      }
      if (stationCfg.fuelMode === "Clear") {
        proc.AcceptedFuels = { Mode: "Clear" };
      } else if ((stationCfg.fuelMode === "Replace" || stationCfg.fuelMode === "Append") && Array.isArray(stationCfg.acceptedFuels) && stationCfg.acceptedFuels.length) {
        proc.AcceptedFuels = {
          Mode: stationCfg.fuelMode,
          Items: stationCfg.acceptedFuels.map(stripClassPrefix).filter(Boolean),
        };
      }
      if (Object.keys(proc).length) overrides.Processing = proc;
    }

    const buildingPieceData = {
      DisplayName: displayName,
      Description: "",
      Category: pieceMode === "building_piece" ? "BaseBuilding.PieceType.Prop" : "BaseBuilding.PieceType.Station",
      DisplayIcon: ueIconPath,
      BuildableActor: ueBpPath,
      InternalName: regKey,
      PersistenceID: deterministicPersistenceId(`${cleanModId}/${regKey}`),
      ConstructionXPOnBuild: 10,
      RepresentationCategory: "IndividuallyReplicatedAndPersistedActor",
      bIgnoreAutomaticUnlocks: !pieceUnlock,
      bOnlyAvailableToHost: false,
      bShouldBeVisibleFromFarAway: true,
      ...(raw.buildingPieceData || {}),
    };

    // Build RuneSchema buildings/<ModId>.json entry
    // Every archetype (including station_reskin / alternative look) registers as a NEW standalone Asset
    // whose cooked BP_<slug> inherits the target station's interface & recipe table (NO $Clone!).
    const rsEntry = {
      Asset: ueDataPath,
      Unlock: pieceUnlock,
      AddTo: {
        PageIndex: piecePageIndex,
        Collection: pieceCol,
      },
    };
    const reqs = (buildingPieceData.Requirements || [])
      .map((r) => ({
        ItemData: stripClassPrefix(r.itemPath || r.ItemData || ""),
        Amount: Math.max(1, Math.round(Number(r.amount || r.Amount || 1))),
      }))
      .filter((r) => r.ItemData);
    if (pieceMode === "station_reskin" && reqs.length) {
      rsEntry.Requirements = reqs;
    }
    if (Object.keys(overrides).length) rsEntry.Overrides = overrides;

    buildingsJson[regKey] = rsEntry;

    // Emit RuneSchema recipes/<ModId>.json entries if the user authored station recipes
    const customRecipes = Array.isArray(raw.recipes) ? raw.recipes : [];
    for (let rIdx = 0; rIdx < customRecipes.length; rIdx++) {
      const rec = customRecipes[rIdx];
      const rSlug = sanitizeAssetSlug(rec.name || `${slug}_Recipe_${rIdx + 1}`, `Recipe_${rIdx + 1}`);
      const rKey = `RECIPE_${cleanModId}_${rSlug}`;
      const targetTable =
        stripClassPrefix(rec.stationDataTable || "") ||
        ueStationTablePath ||
        "/Game/Gameplay/Crafting/DT_CraftingStations.DT_CraftingStations";
      const targetRow = String(rec.stationRow || stationRowName || slug).trim();
      const consumed = (rec.inputs || [])
        .map((it) => ({
          ItemData: stripClassPrefix(it.itemPath || it.ItemData || ""),
          Count: Math.max(1, Math.round(Number(it.count || it.Count || 1))),
        }))
        .filter((it) => it.ItemData);
      const created = (rec.outputs || [])
        .map((it) => ({
          ItemData: stripClassPrefix(it.itemPath || it.ItemData || ""),
          Count: Math.max(1, Math.round(Number(it.count || it.Count || 1))),
        }))
        .filter((it) => it.ItemData);
      if (!consumed.length || !created.length) continue;

      recipesJson[rKey] = {
        PersistenceID: deterministicPersistenceId(`${cleanModId}/recipe/${rKey}`),
        Unlock: rec.unlock !== false,
        AddTo: [
          {
            DataTable: targetTable,
            Row: targetRow,
            Category: String(rec.category || pieceCol || "Custom").trim(),
          },
        ],
        Properties: {
          ItemsConsumed: consumed,
          ItemsCreated: created,
          ...(Number(rec.processingTimeSec) > 0
            ? { MinProcessingTime: Number(rec.processingTimeSec), MaxProcessingTime: Number(rec.processingTimeSec) }
            : {}),
        },
      };
    }

    const collisionConfig = raw.collisionConfig || {
      mode: "convex_close",
      profileName: "BlockAllDynamic",
      hullCount: 8,
      maxHullVerts: 16,
      hullPrecision: 100000,
      primitives: [],
    };

    writeText(
      path.join("ue_source", "Data", `BUILDPIECE_${slug}.json`),
      JSON.stringify(
        {
          schema: "RSDWBaseBuilder.BuildingPieceData.v2",
          pieceMode,
          assetPath: ueDataPath,
          derivedPath: ueDerivedPath,
          meshPath: ueMeshPath,
          actorPath: ueBpPath,
          parentBpAssetPath,
          interfaceSourceAsset: cloneSourceAsset,
          iconPath: ueIconPath,
          stationTablePath: ueStationTablePath,
          runeSchemaEntry: rsEntry,
          properties: buildingPieceData,
          stationConfig: stationCfg,
          collisionConfig,
        },
        null,
        2
      ) + "\n"
    );

    registryPieces.push({
      id: regKey,
      slug,
      displayName,
      pieceMode,
      collection: pieceCol,
      pageIndex: piecePageIndex,
      unlockByDefault: pieceUnlock,
      ueDataPath,
      ueDerivedPath,
      ueBpPath,
      ueMeshPath,
      ueIconPath,
      ueStationTablePath,
      stationRowName,
      parentBpAssetPath,
      interfaceSourceAsset: cloneSourceAsset,
      meshRelPath,
      iconRelPath,
      textureFiles: pieceTexFiles,
      buildingPieceData,
      placementProfile: stationCfg.placementProfile || "FloorPropProfile",
      placementZOffset: Number(stationCfg.placementZOffset || 0),
      stabilityProfile: stationCfg.stabilityProfile || buildingPieceData.BuildingStabilityProfileRowHandle || "Prop",
      xpEventRow: stationCfg.xpEventRow || "Build_Decoration_Tier1",
      stationConfig: stationCfg,
      collisionConfig,
      stats: raw.stats || {},
      materials: raw.materialManifest?.materials || [],
    });
  }

  writeText(path.join("buildings", `${cleanModId}.json`), JSON.stringify(buildingsJson, null, 2) + "\n");
  if (Object.keys(recipesJson).length > 0) {
    writeText(path.join("recipes", `${cleanModId}.json`), JSON.stringify(recipesJson, null, 2) + "\n");
  }

  const cfClean = (() => {
    if (!curseforge || typeof curseforge !== "object") return null;
    const projectId = Number(curseforge.projectId || 0) || null;
    const slug = String(curseforge.slug || "").trim().toLowerCase();
    const url =
      String(curseforge.url || "").trim() ||
      (slug ? `https://www.curseforge.com/runescape-dragonwilds/mods/${slug}` : projectId ? `https://www.curseforge.com/projects/${projectId}` : "");
    const summary = String(curseforge.summary || "").trim();
    const releaseType = ["release", "beta", "alpha"].includes(String(curseforge.releaseType || "").toLowerCase())
      ? String(curseforge.releaseType).toLowerCase()
      : "release";
    const categories = Array.isArray(curseforge.categories)
      ? curseforge.categories.map((c) => String(c || "").trim()).filter(Boolean)
      : String(curseforge.categories || "")
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
    if (!projectId && !slug && !url && !summary && !categories.length) return null;
    return {
      game: "runescape-dragonwilds",
      projectId,
      slug,
      url,
      name: cleanModName,
      version: modJson.version,
      author: modJson.author,
      summary,
      releaseType,
      categories,
    };
  })();

  if (cfClean) {
    writeText("curseforge.json", JSON.stringify(cfClean, null, 2) + "\n");
    const cfToken = cfClean.projectId ? String(cfClean.projectId) : cfClean.slug;
    if (cfToken) {
      writeText("CF_ID.txt", `${cfToken}\n`);
    }
  }

  const registryDoc = {
    schema: "RSDWBaseBuilder.RuneSchemaRegistry.v2",
    generated_at_utc: new Date().toISOString(),
    mod: modJson,
    ...(cfClean ? { curseforge: cfClean } : {}),
    piece_count: registryPieces.length,
    recipe_count: Object.keys(recipesJson).length,
    texture_count: writtenTexNames.size,
    pieces: registryPieces,
  };
  writeText("registry.json", JSON.stringify(registryDoc, null, 2) + "\n");
  writeText(
    path.join("ue_source", "cook_in_ue5.py"),
    buildUe5CookPythonScript({
      modId: cleanModId,
      modName: cleanModName,
      contentRoot,
      pieceEntries: registryPieces,
    })
  );
  writeText(
    path.join("paks", cleanModId, "README.txt"),
    `Cooked UE 5.6.1 pak trio (${cleanModId}_P.pak, ${cleanModId}_P.utoc, ${cleanModId}_P.ucas) goes here.\nCopy '${cleanModId}' into RuneSchema/mods/ and enable it in RuneSchema.\n`
  );

  return {
    ok: true,
    modId: cleanModId,
    outputDir,
    pieceCount: registryPieces.length,
    recipeCount: Object.keys(recipesJson).length,
    textureCount: writtenTexNames.size,
    fileCount: writtenFiles.length,
    totalBytes,
    files: writtenFiles,
  };
}

function packageRuneSchemaModZip({ modDir, zipPath, modId }) {
  const AdmZip = require("adm-zip");
  const zip = new AdmZip();
  const rootName = sanitizeModId(modId || path.basename(modDir), "CustomPropMod");
  function walk(dir, relPrefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "_cooked_stage" || entry.name === "_cook_work") continue;
        walk(full, rel);
      } else {
        zip.addLocalFile(full, path.posix.dirname(`${rootName}/${rel}`));
      }
    }
  }
  walk(modDir, "");
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  zip.writeZip(zipPath);
  const stat = fs.statSync(zipPath);
  return { ok: true, zipPath, bytes: stat.size };
}

module.exports = {
  sanitizeModId,
  sanitizeAssetSlug,
  writeRuneSchemaModExport,
  packageRuneSchemaModZip,
};
