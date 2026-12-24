const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const BUILTIN_FALLBACK_SCHEMA = {
  schema: "RSDWBaseBuilder.UsmapSchema.v1",
  usmapFile: "builtin-ue5.6-fallback",
  source: "fallback",
  structs: {
    DominionDataAsset: {
      name: "DominionDataAsset",
      superType: "DataAsset",
      properties: [
        { index: 0, name: "PersistenceID", type: "StrProperty" },
        { index: 1, name: "InternalName", type: "StrProperty" },
        { index: 2, name: "bSoftDeleted", type: "BoolProperty" },
      ],
    },
    BuildingPieceData: {
      name: "BuildingPieceData",
      superType: "DominionDataAsset",
      properties: [
        { index: 0, name: "DerivedData", type: "SoftObjectProperty" },
        { index: 1, name: "DisplayName", type: "TextProperty" },
        { index: 2, name: "Description", type: "TextProperty" },
        { index: 3, name: "Category", type: "StructProperty", structName: "GameplayTag" },
        { index: 4, name: "DisplayIcon", type: "SoftObjectProperty" },
        { index: 5, name: "BuildableActor", type: "SoftObjectProperty" },
        { index: 6, name: "Requirements", type: "ArrayProperty", innerType: "StructProperty", innerStruct: "ResourceRequirement" },
        { index: 7, name: "ReducedRefundedMaterials", type: "ArrayProperty", innerType: "StructProperty", innerStruct: "ResourceRequirement" },
        { index: 9, name: "ShelterRequirementText", type: "TextProperty" },
        { index: 10, name: "ConstructionXPOnBuild", type: "IntProperty" },
        { index: 11, name: "PieceTag", type: "StructProperty", structName: "GameplayTag" },
        { index: 12, name: "bIgnoreAutomaticUnlocks", type: "BoolProperty" },
        { index: 13, name: "bOnlyAvailableToHost", type: "BoolProperty" },
        { index: 14, name: "BuildingStabilityProfileRowHandle", type: "StructProperty", structName: "DataTableRowHandle" },
        { index: 15, name: "BuildingPieceProxyData", type: "StructProperty", structName: "BuildingPieceProxyData" },
        { index: 16, name: "BuildingPieceDataIndex", type: "IntProperty" },
        { index: 17, name: "BuildXpEvent", type: "StructProperty", structName: "DataTableRowHandle" },
        { index: 22, name: "RepresentationCategory", type: "EnumProperty", enumName: "EBuildingPieceRepresentationCategory", isEnum: true },
        { index: 23, name: "bShouldBeVisibleFromFarAway", type: "BoolProperty" },
      ],
    },
    CraftingStationComponent: {
      name: "CraftingStationComponent",
      superType: "ActorComponent",
      properties: [
        { index: 2, name: "CraftingDataRowHandle", type: "StructProperty", structName: "DataTableRowHandle" },
        { index: 5, name: "DisplayName", type: "TextProperty" },
        { index: 6, name: "bHaveRepairOption", type: "BoolProperty" },
        { index: 7, name: "bHaveMasterworkOption", type: "BoolProperty" },
        { index: 8, name: "bIsVendor", type: "BoolProperty" },
      ],
    },
    ProcessingStationInventoryComponent: {
      name: "ProcessingStationInventoryComponent",
      superType: "ActorComponent",
      properties: [
        { index: 0, name: "ProcessingRate", type: "FloatProperty" },
        { index: 1, name: "MaxFuelSlots", type: "IntProperty" },
        { index: 2, name: "MaxResourceSlots", type: "IntProperty" },
        { index: 3, name: "bAutoStartProcess", type: "BoolProperty" },
        { index: 4, name: "bCanProcessBeStartedThroughUI", type: "BoolProperty" },
        { index: 5, name: "bIgnitesBurning", type: "BoolProperty" },
      ],
    },
  },
  enums: {
    EBuildingPieceRepresentationCategory: [
      { value: 0, name: "IndividuallyReplicatedAndPersistedActor" },
      { value: 1, name: "Lightweight" },
      { value: 2, name: "ManagedActor" },
      { value: 3, name: "InstancedMesh" },
    ],
  },
};

const KNOWN_BUILDING_CATEGORIES = [
  "BaseBuilding.PieceType.Prop",
  "BaseBuilding.PieceType.Station",
  "BaseBuilding.PieceType.Foundation",
  "BaseBuilding.PieceType.Wall",
  "BaseBuilding.PieceType.Roof",
  "BaseBuilding.PieceType.Floor",
  "BaseBuilding.PieceType.Stairs",
  "BaseBuilding.PieceType.Furniture",
  "BaseBuilding.PieceType.Decoration",
  "BaseBuilding.PieceType.Lighting",
  "BaseBuilding.PieceType.Storage",
  "Building.Category.Decorations",
  "Building.Category.Furniture",
  "Building.Category.Crafting",
  "Building.Category.Structure",
  "Building.Category.Seasonal",
];

// Verified directly from RSDragonwilds live pak:
// /Game/Gameplay/BaseBuilding_New/BuildingPieces/DA_BuildPieceCatalogue_Default.uasset -> Properties.Pages[]
const RUNESCHEMA_PAGES = [
  {
    index: 0,
    name: "General",
    label: "Page 0 — General",
    collections: ["Basic Survival", "Fast Travel", "Basic Building", "Farming Plots"],
  },
  {
    index: 1,
    name: "Crafting",
    label: "Page 1 — Crafting",
    collections: ["Tools, Weapons & Armour", "Food & Potions", "Material Processing", "Farming", "Construction", "Postbox", "Prayer & Rituals"],
  },
  {
    index: 2,
    name: "Furniture",
    label: "Page 2 — Furniture",
    collections: ["Lighting", "Sleep", "Storage", "Tables And Chairs", "Objects"],
  },
  {
    index: 3,
    name: "Decoration",
    label: "Page 3 — Decoration",
    collections: ["General", "Basic Materials", "Processed Materials", "Ancient Dragonkin", "Garou", "Food & Drink", "Plants", "Literature", "Shelves & Cabinets", "Carpets", "Seasonal", "Fellhollow", "Moon Garou", "Trophies", "Banners & Flags", "Tapestries", "Companions", "Prayer", "Penguins"],
  },
  {
    index: 4,
    name: "Floors",
    label: "Page 4 — Floors",
    collections: ["Cabin Foundations", "Cabin Tiles & Stairs", "Cottage Foundations", "Cottage Tiles & Stairs", "Castle Foundations", "Castle Tiles & Stairs", "Kharidian Foundations", "Kharidian Tiles & Stairs", "Elven Foundations", "Elven Tiles & Stairs"],
  },
  {
    index: 5,
    name: "Walls",
    label: "Page 5 — Walls",
    collections: ["Cabin Walls", "Basic Defences", "Cottage Walls", "Sturdy Defences", "Castle Walls", "Baroque Castle Walls", "Kharidian Walls", "Elven Walls", "Elven Palisade Walls", "Doors & Windows", "Elven Doors & Windows"],
  },
  {
    index: 6,
    name: "Roofing",
    label: "Page 6 — Roofing",
    collections: ["Cabin Roofs", "Cabin Triangular Roofs", "Cottage Roofs", "Cottage Triangular Roofs", "Thatch Cottage Roof", "Castle Roofs", "Castle Triangular Roofs", "Kharidian Roofs", "Elven Roofs"],
  },
  {
    index: 7,
    name: "Beams & Pillars",
    label: "Page 7 — Beams & Pillars",
    collections: ["Cabin Beams & Pillars", "Cottage Beams & Pillars", "Castle Beams & Pillars", "Baroque Castle Beams", "Kharidian Beams & Pillars", "Elven Beams & Pillars"],
  },
];

const KNOWN_PLACEMENT_PROFILES = [
  "FloorPropProfile",
  "PropProfile",
  "FoundationProfile",
  "WallProfile",
  "RoofProfile",
  "FloorProfile",
  "CeilingProfile",
];

const KNOWN_STABILITY_PROFILES = [
  "Prop",
  "Tier1_Foundation",
  "Tier1_Base",
  "Tier1_Roof",
  "Tier2_Foundation",
  "Tier2_Base",
  "Tier2_Roof",
  "Tier3_Foundation",
  "Tier3_Base",
  "Tier3_Roof",
  "Tier4_Foundation",
  "Tier4_Base",
  "Tier4_Roof",
  "Station",
  "Default",
];

const STABILITY_PRESETS = [
  { id: "prop", label: "Prop / Decor (Standard)", profile: "Prop", maxStability: null, minStability: null, horizontalLoss: null, verticalLoss: null },
  { id: "foundation", label: "Foundation (Grounded 100%)", profile: "Tier2_Foundation", maxStability: 100, minStability: 0, horizontalLoss: 0, verticalLoss: 0 },
  { id: "t1_wood", label: "Tier 1 Wood Wall / Floor", profile: "Tier1_Base", maxStability: 100, minStability: 10, horizontalLoss: 25, verticalLoss: 15 },
  { id: "t2_stone", label: "Tier 2 Stone Wall / Floor", profile: "Tier2_Base", maxStability: 100, minStability: 10, horizontalLoss: 16, verticalLoss: 10 },
  { id: "t3_castle", label: "Tier 3 Castle Structure", profile: "Tier3_Base", maxStability: 100, minStability: 5, horizontalLoss: 12, verticalLoss: 8 },
  { id: "roof", label: "Roof / Overhang", profile: "Tier2_Roof", maxStability: 100, minStability: 10, horizontalLoss: 20, verticalLoss: 12 },
  { id: "zero_loss", label: "Zero Stability Loss (Floating / Unlimited)", profile: "Prop", maxStability: 100, minStability: 0, horizontalLoss: 0, verticalLoss: 0 },
];

const KNOWN_XP_EVENTS = [
  "Build_Decoration_Tier1",
  "Build_Structure_Tier1",
  "Build_Structure_Tier2",
  "Build_Structure_Tier3",
  "Build_Station_Tier1",
  "Build_Station_Tier2",
  "Build_Furniture_Tier1",
];

const KNOWN_SHELTER_MODES = [
  "InteractAnywhere",
  "InteractInShelterOnly",
  "InteractExternallyOnly",
];

const KNOWN_SNAPPING_MODES = [
  "Basic",
  "Advanced",
  "Free",
];

// Verified real RSDragonwilds cooked resource paths (from RSDragonwilds-WinGDK.utoc)
const KNOWN_CRAFTING_ITEMS = [
  { label: "Ash Logs (Wood)", path: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Ash.ITEM_Resources_Wood_Ash" },
  { label: "Oak Logs", path: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Oak.ITEM_Resources_Wood_Oak" },
  { label: "Flax (Plant)", path: "/Game/Gameplay/Items/Resources/Plant/ITEM_Resources_Flax.ITEM_Resources_Flax" },
  { label: "Stone", path: "/Game/Gameplay/Items/Resources/Stone/ITEM_Resources_Stone.ITEM_Resources_Stone" },
  { label: "Clay", path: "/Game/Gameplay/Items/Resources/Stone/ITEM_Resources_Clay.ITEM_Resources_Clay" },
  { label: "Charcoal (Fuel)", path: "/Game/Gameplay/Items/Resources/Fuel/ITEM_Resources_Charcoal.ITEM_Resources_Charcoal" },
  { label: "Bronze Bar", path: "/Game/Gameplay/Items/Resources/Metal/ITEM_Resources_BronzeBar.ITEM_Resources_BronzeBar" },
  { label: "Iron Bar", path: "/Game/Gameplay/Items/Resources/Metal/ITEM_Resources_IronBar.ITEM_Resources_IronBar" },
  { label: "Rune Essence", path: "/Game/Gameplay/Items/Resources/Rune/ITEM_Resources_RuneEssence.ITEM_Resources_RuneEssence" },
];

const KNOWN_FUEL_ITEMS = [
  { label: "Ash Logs", path: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Ash.ITEM_Resources_Wood_Ash" },
  { label: "Oak Logs", path: "/Game/Gameplay/Items/Resources/Wood/ITEM_Resources_Wood_Oak.ITEM_Resources_Wood_Oak" },
  { label: "Charcoal", path: "/Game/Gameplay/Items/Resources/Fuel/ITEM_Resources_Charcoal.ITEM_Resources_Charcoal" },
];

function stripTypePrefix(raw) {
  const s = String(raw || "").trim();
  const spaceIdx = s.indexOf(" ");
  if (spaceIdx > 0 && s.slice(spaceIdx + 1).startsWith("/")) {
    return s.slice(spaceIdx + 1).trim();
  }
  return s;
}

function loadVanillaStationsFromIndex(websiteDir = "") {
  const fallback = [
    {
      targetId: "crafting_blacksmith",
      name: "Blacksmith's Bench",
      kind: "crafting",
      assetPath: "/Game/Gameplay/BaseBuilding/Data/BuildingPieces/Structures/Crafting/BUILDPIECE_CraftingStation_ToolsMeleeWeapons.BUILDPIECE_CraftingStation_ToolsMeleeWeapons",
      bpClassPath: "/Game/Gameplay/World/Stations/BP_Crafting_ToolsMeleeWeapons.BP_Crafting_ToolsMeleeWeapons_C",
      bpAssetPath: "/Game/Gameplay/World/Stations/BP_Crafting_ToolsMeleeWeapons",
    },
    {
      targetId: "crafting_cooking",
      name: "Cooking Range",
      kind: "crafting",
      assetPath: "/Game/Gameplay/BaseBuilding/Data/BuildingPieces/Structures/Crafting/BUILDPIECE_CraftingStation_Cooking.BUILDPIECE_CraftingStation_Cooking",
      bpClassPath: "/Game/Gameplay/World/Stations/BP_Crafting_CookingBench.BP_Crafting_CookingBench_C",
      bpAssetPath: "/Game/Gameplay/World/Stations/BP_Crafting_CookingBench",
    },
    {
      targetId: "processing_smelter",
      name: "Furnace",
      kind: "processing",
      assetPath: "/Game/Gameplay/BaseBuilding/Data/BuildingPieces/Structures/Crafting/BUILDPIECE_ProcessingStation_Smelter.BUILDPIECE_ProcessingStation_Smelter",
      bpClassPath: "/Game/Gameplay/World/Stations/BP_Station_Smelter.BP_Station_Smelter_C",
      bpAssetPath: "/Game/Gameplay/World/Stations/BP_Station_Smelter",
    },
    {
      targetId: "processing_kiln",
      name: "Kiln",
      kind: "processing",
      assetPath: "/Game/Gameplay/BaseBuilding/Data/BuildingPieces/Structures/Crafting/BUILDPIECE_ProcessingStation_CharcoalKiln.BUILDPIECE_ProcessingStation_CharcoalKiln",
      bpClassPath: "/Game/Gameplay/World/Stations/BP_Station_CharcoalKiln.BP_Station_CharcoalKiln_C",
      bpAssetPath: "/Game/Gameplay/World/Stations/BP_Station_CharcoalKiln",
    },
  ];

  const indexPath = websiteDir ? path.join(websiteDir, "basebuilder-index.json") : "";
  if (!indexPath || !fs.existsSync(indexPath)) return fallback;

  try {
    const idx = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    const out = [];
    const seen = new Set();
    for (const t of idx?.targets || []) {
      const cat = String(t.catalog_path || "");
      const asset = stripTypePrefix(t.export?.piece_data_name || "");
      const bpClass = stripTypePrefix(t.export?.class_name || "");
      if (!asset || !bpClass) continue;
      if (/DEPRECATED/i.test(asset)) continue;
      const isStation =
        /Crafting Stations/i.test(cat) ||
        /BUILDPIECE_(CraftingStation|ProcessingStation|StationUpgrade)_/i.test(asset);
      if (!isStation) continue;
      if (seen.has(asset.toLowerCase())) continue;
      seen.add(asset.toLowerCase());
      const kind = /ProcessingStation|BP_Station_|Cauldron/i.test(`${asset} ${bpClass}`)
        ? "processing"
        : /StationUpgrade|UpgradeProp/i.test(`${asset} ${bpClass}`)
        ? "upgrade"
        : "crafting";
      out.push({
        targetId: t.target_id,
        name: t.display_name || t.asset_stem || "Station",
        kind,
        assetPath: asset,
        bpClassPath: bpClass,
        bpAssetPath: bpClass.split(".")[0],
      });
    }
    out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return out.length ? out : fallback;
  } catch {
    return fallback;
  }
}

function runExtractorSchema(extractorExe, usmapPath, outPath, gamePaksDir = "") {
  return new Promise((resolve, reject) => {
    const args = ["--export-usmap-schema", "--usmap", usmapPath, "--out", outPath];
    if (gamePaksDir && fs.existsSync(gamePaksDir)) {
      args.push("--game-paks", gamePaksDir);
    }
    const child = spawn(extractorExe, args, { windowsHide: true });
    let stderr = "";
    child.stderr?.on("data", (d) => {
      stderr += String(d || "");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && fs.existsSync(outPath)) resolve(outPath);
      else reject(new Error(stderr.trim() || `Extractor exited with code ${code}`));
    });
  });
}

function flattenStructFields(schemaDoc, structName = "BuildingPieceData") {
  const structs = schemaDoc?.structs || {};
  const chain = [];
  const visited = new Set();
  let cur = structName;
  while (cur && structs[cur] && !visited.has(cur)) {
    visited.add(cur);
    chain.push(structs[cur]);
    cur = structs[cur].superType;
  }
  const fields = [];
  const seen = new Set();
  for (let i = chain.length - 1; i >= 0; i--) {
    const st = chain[i];
    for (const prop of st.properties || []) {
      if (seen.has(prop.name)) continue;
      seen.add(prop.name);
      const enumOptions =
        prop.enumName && schemaDoc?.enums?.[prop.enumName]
          ? schemaDoc.enums[prop.enumName]
              .map((e) => e.name)
              .filter((n) => !String(n).endsWith("_MAX"))
          : null;
      fields.push({
        name: prop.name,
        owner: st.name,
        type: prop.type || "Unknown",
        structName: prop.structName || null,
        enumName: prop.enumName || null,
        innerType: prop.innerType || null,
        innerStruct: prop.innerStruct || null,
        enumOptions,
      });
    }
  }
  return fields;
}

async function loadUsmapBuildingSchema({
  usmapPath = "",
  extractorExe = "",
  gamePaksDir = "",
  cacheDir = "",
  websiteDir = "",
} = {}) {
  let raw = BUILTIN_FALLBACK_SCHEMA;
  let source = "fallback";
  let usmapStat = null;

  if (usmapPath && fs.existsSync(usmapPath)) {
    try {
      usmapStat = fs.statSync(usmapPath);
    } catch {}
  }

  if (usmapPath && usmapStat && cacheDir) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const cacheFile = path.join(cacheDir, "usmap-building-schema.cache.json");
    const sig = `${path.basename(usmapPath)}:${usmapStat.size}:${Math.round(usmapStat.mtimeMs)}`;
    let hit = false;
    if (fs.existsSync(cacheFile)) {
      try {
        const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
        if (cached?._cacheSig === sig && cached?.structs?.BuildingPieceData) {
          raw = cached;
          source = "usmap-cache";
          hit = true;
        }
      } catch {}
    }
    if (!hit && extractorExe && fs.existsSync(extractorExe)) {
      try {
        await runExtractorSchema(extractorExe, usmapPath, cacheFile, gamePaksDir);
        const extracted = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
        extracted._cacheSig = sig;
        fs.writeFileSync(cacheFile, JSON.stringify(extracted, null, 2));
        raw = extracted;
        source = "usmap-live";
      } catch {}
    }
  }

  const buildingPieceFields = flattenStructFields(raw, "BuildingPieceData");
  const craftingStationFields = flattenStructFields(raw, "CraftingStationComponent");
  const processingStationFields = flattenStructFields(raw, "ProcessingStationInventoryComponent");
  const recipeFields = flattenStructFields(raw, "RecipeData");
  const representationOptions =
    raw?.enums?.EBuildingPieceRepresentationCategory?.map((e) => e.name).filter((n) => !String(n).endsWith("_MAX")) || [
      "IndividuallyReplicatedAndPersistedActor",
      "Lightweight",
      "ManagedActor",
      "InstancedMesh",
    ];
  const vanillaStations = loadVanillaStationsFromIndex(websiteDir);

  return {
    ok: true,
    source,
    usmapFile: raw.usmapFile || (usmapPath ? path.basename(usmapPath) : "builtin-fallback"),
    usmapPath: usmapPath || "",
    totalTypesInUsmap: raw.totalTypesInUsmap || 0,
    totalEnumsInUsmap: raw.totalEnumsInUsmap || 0,
    buildingPieceFields,
    craftingStationFields,
    processingStationFields,
    recipeFields,
    representationOptions,
    knownCategories: KNOWN_BUILDING_CATEGORIES,
    runeSchemaPages: RUNESCHEMA_PAGES,
    placementProfiles: KNOWN_PLACEMENT_PROFILES,
    stabilityProfiles: KNOWN_STABILITY_PROFILES,
    stabilityPresets: STABILITY_PRESETS,
    xpEvents: KNOWN_XP_EVENTS,
    shelterModes: KNOWN_SHELTER_MODES,
    snappingModes: KNOWN_SNAPPING_MODES,
    craftingItems: KNOWN_CRAFTING_ITEMS,
    fuelItems: KNOWN_FUEL_ITEMS,
    vanillaStations,
  };
}

module.exports = {
  loadUsmapBuildingSchema,
  loadVanillaStationsFromIndex,
  flattenStructFields,
  BUILTIN_FALLBACK_SCHEMA,
  KNOWN_BUILDING_CATEGORIES,
  RUNESCHEMA_PAGES,
};
