using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Text.RegularExpressions;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.FileProvider.Objects;
using CUE4Parse.FileProvider.Vfs;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Actor;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.Component.Landscape;
using CUE4Parse.UE4.Assets.Exports.SkeletalMesh;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Versions;
using CUE4Parse.UE4.VirtualFileSystem;
using CUE4Parse_Conversion;
using CUE4Parse_Conversion.Options;
using CUE4Parse_Conversion.Textures;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace RsdwModExtractor;

internal static class Program
{
    private static readonly FAesKey ZeroAesKey = new("0x0000000000000000000000000000000000000000000000000000000000000000");

    public static int Main(string[] args)
    {
        try
        {
            var opts = CliOptions.Parse(args);
            if (opts.ShowHelp)
            {
                PrintHelp();
                return 0;
            }
            if (opts.ExportUsmapSchema)
            {
                return RunExportUsmapSchema(opts);
            }
            opts.Validate();
            return Run(opts);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"RsdwModExtractor error: {ex.Message}");
            return 1;
        }
    }

    private static int Run(CliOptions opts)
    {
        var inputDir = Path.GetFullPath(opts.Input!);
        var outPathFull = Path.GetFullPath(opts.Output!);
        var outDir = opts.ExportLevelHeightmap && outPathFull.EndsWith(".bin", StringComparison.OrdinalIgnoreCase)
            ? (Path.GetDirectoryName(outPathFull) ?? ".")
            : outPathFull;
        Directory.CreateDirectory(outDir);

        var runTimer = Stopwatch.StartNew();
        _superJArrayCache.Clear();
        EmitProgress("init", "Initializing UE 5.6.1 compression & mappings...", 0, 100);
        TryInitializeCompression(opts.GamePaks);

        // Identify all archive filenames (stems & full names) that belong specifically to --input
        // When --input-stem is provided, target ONLY that specific .pak/.utoc stem in-place (zero .ucas file copying!)
        HashSet<string> modArchiveFiles;
        if (!string.IsNullOrWhiteSpace(opts.InputStem))
        {
            var stem = opts.InputStem!.Trim();
            modArchiveFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                $"{stem}.pak",
                $"{stem}.utoc",
            };
        }
        else
        {
            modArchiveFiles = Directory.GetFiles(inputDir, "*.*", SearchOption.AllDirectories)
                .Where(f => f.EndsWith(".pak", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".utoc", StringComparison.OrdinalIgnoreCase))
                .Select(f => Path.GetFileName(f))
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
        }

        var modLoosePackages = Directory.GetFiles(inputDir, "*.*", SearchOption.AllDirectories)
            .Where(IsPackageFile)
            .Select(f => Path.GetRelativePath(inputDir, f).Replace('\\', '/'))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var version = new VersionContainer(EGame.GAME_UE5_6, ETexturePlatform.DesktopMobile);

        // Build unified DefaultFileProvider so global.utoc + base game + dependency paks + mod paks all mount together!
        // Put GamePaks as primary (if provided & different from inputDir) so global.utoc loads cleanly, and mod/dep dirs as extraDirectories.
        DirectoryInfo primaryDir;
        var extraDirs = new List<DirectoryInfo>();
        if (!string.IsNullOrWhiteSpace(opts.GamePaks) && Directory.Exists(opts.GamePaks) &&
            !string.Equals(Path.GetFullPath(opts.GamePaks), inputDir, StringComparison.OrdinalIgnoreCase))
        {
            primaryDir = new DirectoryInfo(Path.GetFullPath(opts.GamePaks));
            extraDirs.Add(new DirectoryInfo(inputDir));
        }
        else
        {
            primaryDir = new DirectoryInfo(inputDir);
        }

        foreach (var dep in opts.DepPaks)
        {
            if (!string.IsNullOrWhiteSpace(dep) && Directory.Exists(dep))
            {
                var fullDep = Path.GetFullPath(dep);
                if (!string.Equals(fullDep, primaryDir.FullName, StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(fullDep, inputDir, StringComparison.OrdinalIgnoreCase))
                {
                    extraDirs.Add(new DirectoryInfo(fullDep));
                }
            }
        }

        using var provider = new DefaultFileProvider(
            primaryDir,
            extraDirs.ToArray(),
            SearchOption.AllDirectories,
            version,
            StringComparer.OrdinalIgnoreCase);
        provider.ReadShaderMaps = true;

        if (!string.IsNullOrWhiteSpace(opts.Usmap) && File.Exists(opts.Usmap))
        {
            provider.MappingsContainer = new FileUsmapTypeMappingsProvider(opts.Usmap);
        }

        EmitProgress("mount", "Mounting UE5 Pak / IoStore archives...", 5, 100);
        provider.Initialize();
        provider.SubmitKey(new FGuid(), ZeroAesKey);
        provider.PostMount();
        provider.LoadVirtualPaths();

        // Filter to packages belonging to --input archives (or all packages when --include-vanilla is set)
        bool IsModOwnedFile(GameFile file)
        {
            if (opts.IncludeVanilla) return true;
            if (file is VfsEntry vfsEntry)
            {
                var vfsName = Path.GetFileName(vfsEntry.Vfs.Name);
                return modArchiveFiles.Contains(vfsName);
            }
            return modLoosePackages.Contains(file.Path) || modArchiveFiles.Count == 0;
        }

        var packages = provider.Files.Values
            .Where(f => IsPackageFile(f.Path))
            .Where(IsModOwnedFile)
            .OrderBy(f => f.Path, StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (opts.ExportWorldMap)
        {
            return RunExportWorldMap(provider, outDir, opts);
        }

        if (opts.ExportLevelHeightmap)
        {
            return RunExportLevelHeightmap(provider, outDir, opts);
        }

        if (opts.ExportZone)
        {
            return RunExportZone(provider, outDir, opts);
        }

        if (!string.IsNullOrWhiteSpace(opts.InspectFilter))
        {
            var matches = provider.Files.Values
                .Where(f => IsPackageFile(f.Path) && f.Path.Contains(opts.InspectFilter, StringComparison.OrdinalIgnoreCase))
                .Take(10)
                .ToList();
            foreach (var f in matches)
            {
                Console.WriteLine($"=== PACKAGE: {f.Path} ===");
                try
                {
                    var pkg = provider.LoadPackage(f);
                    var exps = pkg.GetExports().ToList();
                    Console.WriteLine(JsonConvert.SerializeObject(exps, Formatting.Indented));
                    foreach (var mi in exps.OfType<UMaterialInterface>())
                    {
                        var p2 = new CMaterialParams2();
                        mi.GetParams(p2, EMaterialDepth.AllLayers);
                        Console.WriteLine($"--- CMaterialParams2(AllLayers) for {mi.Name} ---");
                        Console.WriteLine($"Textures: {string.Join(", ", p2.Textures.Select(kv => $"{kv.Key}={kv.Value}"))}");
                        Console.WriteLine($"Colors: {string.Join(", ", p2.Colors.Select(kv => $"{kv.Key}={kv.Value}"))}");
                        Console.WriteLine($"Scalars: {string.Join(", ", p2.Scalars.Select(kv => $"{kv.Key}={kv.Value}"))}");
                    }
                }
                catch (Exception ex) { Console.WriteLine($"ERR: {ex.Message}"); }
            }
            return 0;
        }

        var bpIndex = new Dictionary<string, BpRecord>(StringComparer.OrdinalIgnoreCase);
        var dataAssets = new List<DaRecord>();
        var itemAssets = new List<ItemRecord>();
        var staticMeshes = new Dictionary<string, GameFile>(StringComparer.OrdinalIgnoreCase);

        // Pre-filter out obvious textures/materials/audio/VFX/animations before calling LoadPackage
        // (they are loaded lazily on demand by meshes/icons during export, avoiding thousands of wasted reads!)
        var scanCandidates = new List<GameFile>(packages.Count);
        int fastSkipped = 0;
        foreach (var file in packages)
        {
            if (!opts.IncludeLooseMeshes && ShouldSkipPackageInMetadataScan(file.Path))
            {
                fastSkipped++;
                continue;
            }
            scanCandidates.Add(file);
        }

        EmitProgress("scan", $"Mounted {provider.MountedVfs.Count} archives. Scanning {scanCandidates.Count} packages ({fastSkipped} texture/material/audio skipped)...", 10, 100);

        int scanned = 0;
        foreach (var file in scanCandidates)
        {
            scanned++;
            if (scanned % 40 == 0 || scanned == scanCandidates.Count)
            {
                EmitProgress("scan", $"Scanning mod packages ({scanned}/{scanCandidates.Count})...", scanned, Math.Max(1, scanCandidates.Count));
            }

            try
            {
                var pkg = provider.LoadPackage(file);
                var exports = pkg.GetExports().ToList();
                if (exports.Count == 0) continue;

                var fileStem = Path.GetFileNameWithoutExtension(file.Path);
                bool hasBp = false;
                bool hasDa = fileStem.StartsWith("BUILDPIECE_", StringComparison.OrdinalIgnoreCase);
                bool hasItem = false;

                // Pure C# fast inspection FIRST — zero JSON serialization for StaticMeshes, Textures, Materials, etc.!
                foreach (var exp in exports)
                {
                    if (exp is UStaticMesh or USkeletalMesh)
                    {
                        staticMeshes[fileStem] = file;
                        staticMeshes[file.Path] = file;
                        continue;
                    }
                    var et = exp.ExportType;
                    if (string.Equals(et, "BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase))
                        hasBp = true;
                    else if (et.Contains("BuildingPieceData", StringComparison.OrdinalIgnoreCase))
                        hasDa = true;
                    else if (string.Equals(et, "ItemData", StringComparison.OrdinalIgnoreCase) ||
                             string.Equals(et, "PlanData", StringComparison.OrdinalIgnoreCase))
                        hasItem = true;
                }

                if (!hasBp && !hasDa && !hasItem)
                    continue;

                var jArray = JArray.Parse(JsonConvert.SerializeObject(exports));

                if (hasBp)
                {
                    var bpToken = jArray.FirstOrDefault(t =>
                        string.Equals((string?)t["Type"], "BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase));
                    if (bpToken is JObject bpObj)
                    {
                        var rec = ParseBlueprint(file.Path, bpObj, jArray, provider);
                        if (rec is not null)
                        {
                            bpIndex[rec.BpName] = rec;
                            bpIndex[fileStem] = rec;
                            bpIndex[rec.ClassPath] = rec;
                        }
                    }
                }

                if (hasDa)
                {
                    var daToken = jArray.FirstOrDefault(t =>
                    {
                        var typeName = (string?)t["Type"] ?? "";
                        return typeName.Equals("BuildingPieceData", StringComparison.OrdinalIgnoreCase)
                            || typeName.Contains("BuildingPieceData", StringComparison.OrdinalIgnoreCase)
                            || fileStem.StartsWith("BUILDPIECE_", StringComparison.OrdinalIgnoreCase);
                    });
                    if (daToken is JObject daObj)
                    {
                        var da = ParseDataAsset(file.Path, daObj, jArray);
                        if (!string.IsNullOrWhiteSpace(da.BuildableActorPath) || !string.IsNullOrWhiteSpace(da.BuildableBpStem))
                        {
                            dataAssets.Add(da);
                        }
                    }
                }

                if (hasItem)
                {
                    var itemToken = jArray.FirstOrDefault(t =>
                    {
                        var typeName = (string?)t["Type"] ?? "";
                        return typeName.Equals("ItemData", StringComparison.OrdinalIgnoreCase)
                            || typeName.Equals("PlanData", StringComparison.OrdinalIgnoreCase);
                    });
                    if (itemToken is JObject itemObj)
                    {
                        itemAssets.Add(ParseItemAsset(file.Path, itemObj));
                    }
                }
            }
            catch
            {
                // Skip auxiliary/non-asset packages (e.g. shader maps, audio)
            }
        }

        var kitName = !string.IsNullOrWhiteSpace(opts.KitName)
            ? opts.KitName!
            : HumanizeStem(Path.GetFileName(inputDir));
        var kitId = !string.IsNullOrWhiteSpace(opts.KitId)
            ? Slugify(opts.KitId!)
            : Slugify(kitName);

        var exportOptions = new ExportOptions(
            meshFormat: EMeshFormat.Gltf2,
            meshQuality: EMeshQuality.Highest,
            texturePlatform: ETexturePlatform.DesktopMobile,
            textureFormat: ETextureFormat.Jpeg,
            textureQuality: 82,
            materialDepth: EMaterialDepth.AllLayers,
            exportMaterials: true,
            exportMorphTargets: false,
            maxLodTriangles: 15000,
            maxTextureSize: 1024
        );

        var meshRegistry = new Dictionary<string, (UObject MeshObj, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
        var overriddenMeshRegistry = new Dictionary<string, (UObject MeshObj, string SafeStem, string[] OverridePaths)>(StringComparer.OrdinalIgnoreCase);
        var meshKeyByLookup = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var iconRegistry = new Dictionary<string, (UTexture2D TexObj, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
        var iconKeyByLookup = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        string RegisterMesh(string objectPath, string fallbackStem, string[]? overrideMaterialPaths = null)
        {
            var hasOverrides = overrideMaterialPaths is not null && overrideMaterialPaths.Any(p => !string.IsNullOrWhiteSpace(p));
            var overrideSig = hasOverrides
                ? string.Join("|", overrideMaterialPaths!.Select(p => string.IsNullOrWhiteSpace(p) ? "" : StripObjectIndex(p)))
                : "";
            var lookupKey = (!string.IsNullOrWhiteSpace(objectPath) ? StripObjectIndex(objectPath) : fallbackStem)
                + (hasOverrides ? $"#ovr:{overrideSig}" : "");
            if (string.IsNullOrWhiteSpace(lookupKey)) return "";
            if (meshKeyByLookup.TryGetValue(lookupKey, out var existing)) return existing;

            UObject? meshObj = null;
            string stem = fallbackStem;
            if (!string.IsNullOrWhiteSpace(fallbackStem) && staticMeshes.TryGetValue(fallbackStem, out var modFile))
            {
                try
                {
                    var pkg = provider.LoadPackage(modFile);
                    meshObj = pkg.GetExports().FirstOrDefault(e => e is UStaticMesh or USkeletalMesh);
                    stem = Path.GetFileNameWithoutExtension(modFile.Path);
                }
                catch { }
            }
            if (meshObj is null)
            {
                var baseLookup = !string.IsNullOrWhiteSpace(objectPath) ? StripObjectIndex(objectPath) : fallbackStem;
                foreach (var cand in new[] { baseLookup, UeAssetPathToPackagePath(objectPath) }.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
                {
                    try
                    {
                        var pkg = provider.LoadPackage(cand);
                        meshObj = pkg.GetExports().FirstOrDefault(e => e is UStaticMesh or USkeletalMesh);
                        if (meshObj is not null) break;
                    }
                    catch { }
                }
            }
            if (meshObj is null)
            {
                meshKeyByLookup[lookupKey] = "";
                return "";
            }
            var objPath = meshObj.GetPathName() + (hasOverrides ? $"#ovr:{overrideSig}" : "");
            var safeStem = Slugify(string.IsNullOrWhiteSpace(stem) ? meshObj.Name : stem);
            if (hasOverrides)
            {
                var firstMatStem = Slugify(ExtractStemFromObjectPath(overrideMaterialPaths!.First(p => !string.IsNullOrWhiteSpace(p))));
                var ovrStem = string.IsNullOrWhiteSpace(firstMatStem) ? safeStem : $"{safeStem}_{firstMatStem}";
                if (!overriddenMeshRegistry.ContainsKey(objPath))
                    overriddenMeshRegistry[objPath] = (meshObj, ovrStem, overrideMaterialPaths!);
            }
            else if (!meshRegistry.ContainsKey(objPath))
            {
                meshRegistry[objPath] = (meshObj, safeStem);
            }
            meshKeyByLookup[lookupKey] = objPath;
            return objPath;
        }

        string RegisterIcon(string objectPath, string stem)
        {
            if (string.IsNullOrWhiteSpace(objectPath)) return "";
            var pkgPath = StripObjectIndex(objectPath);
            if (iconKeyByLookup.TryGetValue(pkgPath, out var existing)) return existing;
            foreach (var cand in new[] { pkgPath, UeAssetPathToPackagePath(objectPath) }.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
            {
                try
                {
                    var pkg = provider.LoadPackage(cand);
                    var tex = pkg.GetExports().OfType<UTexture2D>().FirstOrDefault();
                    if (tex is null) continue;
                    var objPath = tex.GetPathName();
                    var safeStem = Slugify(string.IsNullOrWhiteSpace(stem) ? tex.Name : stem);
                    if (!iconRegistry.ContainsKey(objPath))
                        iconRegistry[objPath] = (tex, safeStem);
                    iconKeyByLookup[pkgPath] = objPath;
                    return objPath;
                }
                catch { }
            }
            iconKeyByLookup[pkgPath] = "";
            return "";
        }

        var pendingPieces = new List<(Dictionary<string, object?> Piece, string MeshKey, string IconKey)>();
        var usedBps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var usedMeshStems = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // 1. BuildingPieceData entries (authoritative modded building pieces — preserves nested /Game/Mods/BuildingKit/{modname}/... paths!)
        var distinctNestedModRoots = new HashSet<string>(
            dataAssets.Select(d => ExtractNestedUeModRoot(d.UeAssetPath)).Where(r => !string.IsNullOrEmpty(r)),
            StringComparer.OrdinalIgnoreCase);
        bool hasMultipleNestedMods = distinctNestedModRoots.Count > 1;

        foreach (var da in dataAssets)
        {
            BpRecord? bp = null;
            if (!string.IsNullOrWhiteSpace(da.BuildableActorPath))
                bpIndex.TryGetValue(da.BuildableActorPath, out bp);
            if (bp is null && !string.IsNullOrWhiteSpace(da.BuildableBpStem))
                bpIndex.TryGetValue(da.BuildableBpStem, out bp);
            if (bp is null && !string.IsNullOrWhiteSpace(da.BuildableBpStem))
                bpIndex.TryGetValue(da.BuildableBpStem + "_C", out bp);

            if (bp is null && !string.IsNullOrWhiteSpace(da.BuildableActorPath))
            {
                bp = TryParseBlueprintFromProvider(da.BuildableActorPath, provider);
            }
            if (bp is not null) usedBps.Add(bp.BpName);

            var meshPath = !string.IsNullOrWhiteSpace(bp?.StaticMeshObjectPath) ? bp!.StaticMeshObjectPath : da.DirectMeshObjectPath;
            var meshStem = !string.IsNullOrWhiteSpace(bp?.StaticMeshStem) ? bp!.StaticMeshStem : ExtractStemFromObjectPath(meshPath);
            var meshKey = RegisterMesh(meshPath, meshStem, bp?.OverrideMaterialPaths);
            if (string.IsNullOrEmpty(meshKey)) continue;

            if (!string.IsNullOrWhiteSpace(meshStem)) usedMeshStems.Add(meshStem);
            var iconKey = RegisterIcon(da.DisplayIconObjectPath, da.Stem);

            var daDir = da.UeAssetPath.Contains('/') ? da.UeAssetPath[..da.UeAssetPath.LastIndexOf('/')] : $"/Game/Mods/{kitId}";
            var className = bp?.ClassName ?? (string.IsNullOrEmpty(da.BuildableActorPath)
                ? $"BlueprintGeneratedClass {daDir}/{da.Stem}.{da.Stem}_C"
                : $"BlueprintGeneratedClass {da.BuildableActorPath}");

            var nestedLeaf = ExtractNestedUeModLeafName(da.UeAssetPath);
            var catalogPath = hasMultipleNestedMods && !string.IsNullOrWhiteSpace(nestedLeaf)
                ? $"Building Pieces/Modded/{kitName}/{HumanizeStem(nestedLeaf)}"
                : $"Building Pieces/Modded/{kitName}";

            var piece = new Dictionary<string, object?>
            {
                ["piece_key"] = Slugify(hasMultipleNestedMods && !string.IsNullOrWhiteSpace(nestedLeaf) ? $"{nestedLeaf}_{da.Stem}" : da.Stem),
                ["asset_kind"] = "building_piece",
                ["asset_stem"] = da.Stem,
                ["display_name"] = da.DisplayName,
                ["catalog_path"] = catalogPath,
                ["icon_rel_path"] = "",
                ["components"] = new[]
                {
                    new Dictionary<string, object?>
                    {
                        ["name"] = "primary",
                        ["type"] = "BuildingPieceVisual",
                        ["model_ref"] = meshPath,
                        ["model_kind"] = "SM",
                        ["model_name"] = string.IsNullOrWhiteSpace(meshStem) ? da.Stem : meshStem,
                        ["gltf_path"] = "",
                        ["format"] = "glb",
                        ["transform"] = new Dictionary<string, object>(),
                    }
                },
                ["export"] = new Dictionary<string, object?>
                {
                    ["bp_class"] = bp?.BpName ?? $"{da.BuildableBpStem}_C",
                    ["class_name"] = className,
                    ["piece_data_index"] = da.PieceDataIndex,
                    ["piece_data_name"] = $"BuildingPieceData {da.UeAssetPath}",
                    ["source_sm_stem"] = string.IsNullOrWhiteSpace(meshStem) ? da.Stem : meshStem,
                    ["catalog_asset_stem"] = da.Stem,
                    ["default_stability"] = da.DefaultStability,
                    ["is_ghosted"] = false,
                    ["persistence_id"] = da.PersistenceId,
                },
                ["snap_class"] = bp?.SnapData is not null ? $"mod:{kitId}:{bp.BpName}" : "",
                ["snap_data"] = bp?.SnapData,
            };
            pendingPieces.Add((piece, meshKey, iconKey));
        }

        // 2. Standalone Blueprints with meshes/snaps not already covered by a BuildingPieceData
        foreach (var bp in bpIndex.Values.Distinct())
        {
            if (usedBps.Contains(bp.BpName)) continue;
            var meshKey = RegisterMesh(bp.StaticMeshObjectPath, bp.StaticMeshStem, bp.OverrideMaterialPaths);
            if (string.IsNullOrEmpty(meshKey)) continue;

            if (!string.IsNullOrWhiteSpace(bp.StaticMeshStem)) usedMeshStems.Add(bp.StaticMeshStem);
            var isBuildingBp = bp.SnapData is not null || bp.PackagePath.Contains("BaseBuilding", StringComparison.OrdinalIgnoreCase) || bp.PackagePath.Contains("Build", StringComparison.OrdinalIgnoreCase);

            var piece = new Dictionary<string, object?>
            {
                ["piece_key"] = Slugify(bp.BpName),
                ["asset_kind"] = isBuildingBp ? "building_piece" : "bp",
                ["asset_stem"] = bp.BpName,
                ["display_name"] = HumanizeStem(bp.BpName),
                ["catalog_path"] = isBuildingBp ? $"Building Pieces/Modded/{kitName}" : $"BP/Modded/{kitName}",
                ["icon_rel_path"] = "",
                ["components"] = new[]
                {
                    new Dictionary<string, object?>
                    {
                        ["name"] = "primary",
                        ["type"] = isBuildingBp ? "BuildingPieceVisual" : "StaticMeshComponent",
                        ["model_ref"] = bp.StaticMeshObjectPath,
                        ["model_kind"] = "SM",
                        ["model_name"] = bp.StaticMeshStem,
                        ["gltf_path"] = "",
                        ["format"] = "glb",
                        ["transform"] = new Dictionary<string, object>(),
                    }
                },
                ["export"] = isBuildingBp
                    ? new Dictionary<string, object?>
                    {
                        ["bp_class"] = bp.BpName,
                        ["class_name"] = bp.ClassName,
                        ["piece_data_index"] = 0,
                        ["piece_data_name"] = "",
                        ["source_sm_stem"] = bp.StaticMeshStem,
                        ["catalog_asset_stem"] = bp.BpName,
                        ["default_stability"] = 3000,
                        ["is_ghosted"] = false,
                    }
                    : new Dictionary<string, object?>
                    {
                        ["bp_class"] = bp.BpName,
                        ["actor_class"] = bp.ClassName,
                        ["class_path"] = bp.ClassPath,
                    },
                ["snap_class"] = bp.SnapData is not null ? $"mod:{kitId}:{bp.BpName}" : "",
                ["snap_data"] = bp.SnapData,
            };
            pendingPieces.Add((piece, meshKey, ""));
        }

        // 3. ItemData assets with meshes
        foreach (var item in itemAssets)
        {
            var meshKey = RegisterMesh(item.MeshObjectPath, item.MeshStem);
            if (string.IsNullOrEmpty(meshKey)) continue;

            if (!string.IsNullOrWhiteSpace(item.MeshStem)) usedMeshStems.Add(item.MeshStem);
            var iconKey = RegisterIcon(item.IconObjectPath, item.Stem);

            var piece = new Dictionary<string, object?>
            {
                ["piece_key"] = Slugify(item.Stem),
                ["asset_kind"] = "item",
                ["asset_stem"] = item.Stem,
                ["display_name"] = item.DisplayName,
                ["catalog_path"] = $"Items/Modded/{kitName}",
                ["icon_rel_path"] = "",
                ["components"] = new[]
                {
                    new Dictionary<string, object?>
                    {
                        ["name"] = "primary",
                        ["type"] = "ItemVisual",
                        ["model_ref"] = item.MeshObjectPath,
                        ["model_kind"] = "SM",
                        ["model_name"] = item.MeshStem,
                        ["gltf_path"] = "",
                        ["format"] = "glb",
                        ["transform"] = new Dictionary<string, object>(),
                    }
                },
                ["export"] = new Dictionary<string, object?>
                {
                    ["actor_class"] = "BlueprintGeneratedClass /Game/Gameplay/WorldItems/BP_RuntimeSpawnedWorldItem.BP_RuntimeSpawnedWorldItem_C",
                    ["item_asset_name"] = item.Stem,
                    ["item_asset_path"] = item.UeAssetPath,
                    ["item_source"] = "ItemData",
                    ["item_count"] = 1,
                },
                ["snap_class"] = "",
                ["snap_data"] = null,
            };
            pendingPieces.Add((piece, meshKey, iconKey));
        }

        // 4. Remaining standalone StaticMeshes inside the mod archive
        if (pendingPieces.Count == 0 || opts.IncludeLooseMeshes)
        {
            foreach (var kv in staticMeshes.Values.Distinct())
            {
                var stem = Path.GetFileNameWithoutExtension(kv.Path);
                if (usedMeshStems.Contains(stem)) continue;

                var meshKey = RegisterMesh(kv.Path, stem);
                if (string.IsNullOrEmpty(meshKey)) continue;

                var piece = new Dictionary<string, object?>
                {
                    ["piece_key"] = Slugify(stem),
                    ["asset_kind"] = "building_piece",
                    ["asset_stem"] = stem,
                    ["display_name"] = HumanizeStem(stem),
                    ["catalog_path"] = $"Building Pieces/Modded/{kitName}/Meshes",
                    ["icon_rel_path"] = "",
                    ["components"] = new[]
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "primary",
                            ["type"] = "BuildingPieceVisual",
                            ["model_ref"] = kv.Path,
                            ["model_kind"] = "SM",
                            ["model_name"] = stem,
                            ["gltf_path"] = "",
                            ["format"] = "glb",
                            ["transform"] = new Dictionary<string, object>(),
                        }
                    },
                    ["export"] = new Dictionary<string, object?>
                    {
                        ["bp_class"] = $"BP_{stem}_C",
                        ["class_name"] = $"BlueprintGeneratedClass /Game/Mods/{kitId}/BP_{stem}.BP_{stem}_C",
                        ["piece_data_index"] = 0,
                        ["piece_data_name"] = $"BuildingPieceData /Game/Mods/{kitId}/DA_{stem}.DA_{stem}",
                        ["source_sm_stem"] = stem,
                        ["catalog_asset_stem"] = stem,
                        ["default_stability"] = 3000,
                        ["is_ghosted"] = false,
                    },
                    ["snap_class"] = "",
                    ["snap_data"] = null,
                };
                pendingPieces.Add((piece, meshKey, ""));
            }
        }

        // 5. Parallel batched export of ALL unique meshes (shares decoded textures across the entire kit!)
        var exportedMeshRelByObjPath = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var usedFileNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var finalModelsDir = Path.Combine(outDir, "models");
        Directory.CreateDirectory(finalModelsDir);
        if (meshRegistry.Count > 0)
        {
            EmitProgress("export", $"Batch exporting {meshRegistry.Count} unique meshes with shared textures...", 0, meshRegistry.Count);
            var meshStageDir = Path.Combine(outDir, "_stage_meshes");
            Directory.CreateDirectory(meshStageDir);

            var meshSession = new ExportSession();
            var meshByOwnerNorm = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
            var meshByName = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
            foreach (var (objPath, entry) in meshRegistry)
            {
                meshSession.Add(entry.MeshObj);
                var ownerNorm = entry.MeshObj.Owner?.Name?.Replace('\\', '/').TrimStart('/') ?? "";
                if (!string.IsNullOrEmpty(ownerNorm)) meshByOwnerNorm[ownerNorm] = (objPath, entry.SafeStem);
                var norm = entry.MeshObj.GetPathName().Split('.')[0].TrimStart('/');
                if (!string.IsNullOrEmpty(norm)) meshByOwnerNorm.TryAdd(norm, (objPath, entry.SafeStem));
                meshByName.TryAdd(entry.MeshObj.Name, (objPath, entry.SafeStem));
            }

            int lastReported = 0;
            var meshProgress = new Progress<ExportProgress>(p =>
            {
                if (p.Completed - lastReported >= 10 || p.Completed == p.Total)
                {
                    lastReported = p.Completed;
                    EmitProgress("export", $"Exported {p.Completed}/{p.Total} assets & materials...", p.Completed, Math.Max(1, p.Total));
                }
            });

            var meshResults = meshSession.RunAsync(meshStageDir, exportOptions, meshProgress).GetAwaiter().GetResult();

            foreach (var res in meshResults)
            {
                if (!res.Success || res.DiskFilePaths is null) continue;
                var glbPath = res.DiskFilePaths.FirstOrDefault(f =>
                    f.EndsWith(".glb", StringComparison.OrdinalIgnoreCase) ||
                    f.EndsWith(".gltf", StringComparison.OrdinalIgnoreCase));
                if (string.IsNullOrEmpty(glbPath) || !File.Exists(glbPath)) continue;

                // O(1) lookup back to registered mesh key
                var resNorm = res.ObjectPath.Replace('\\', '/').TrimStart('/');
                var glbStem = Path.GetFileNameWithoutExtension(glbPath);
                if (!meshByOwnerNorm.TryGetValue(resNorm, out var hit) &&
                    !meshByName.TryGetValue(glbStem, out hit))
                {
                    var tail = resNorm.Contains('/') ? resNorm[(resNorm.LastIndexOf('/') + 1)..] : resNorm;
                    if (!meshByName.TryGetValue(tail, out hit)) continue;
                }

                var ext = Path.GetExtension(glbPath).ToLowerInvariant();
                var candidateName = $"{hit.SafeStem}{ext}";
                int suffix = 2;
                while (!usedFileNames.Add(candidateName))
                    candidateName = $"{hit.SafeStem}-{suffix++}{ext}";

                var destAbs = Path.Combine(finalModelsDir, candidateName);
                File.Move(glbPath, destAbs, overwrite: true);
                exportedMeshRelByObjPath[hit.ObjPath] = $"models/{candidateName}";
            }

            try { Directory.Delete(meshStageDir, true); } catch { }
        }

        // 5b. Group Blueprint meshes with identical StaticMeshComponent.OverrideMaterials[] so they share
        //     decoded textures in a single batched ExportSession and run distinct groups concurrently!
        if (overriddenMeshRegistry.Count > 0)
        {
            var ovrGroups = overriddenMeshRegistry
                .GroupBy(kv => string.Join("|", kv.Value.OverridePaths.Select(p => string.IsNullOrWhiteSpace(p) ? "" : StripObjectIndex(p))), StringComparer.OrdinalIgnoreCase)
                .ToList();
            EmitProgress("export", $"Batch exporting {overriddenMeshRegistry.Count} overridden meshes across {ovrGroups.Count} material group(s)...", 0, overriddenMeshRegistry.Count);

            var matCache = new ConcurrentDictionary<string, UMaterialInterface?>(StringComparer.OrdinalIgnoreCase);
            var ovrLock = new object();
            int ovrCompleted = 0;

            Parallel.ForEach(
                ovrGroups,
                new ParallelOptions { MaxDegreeOfParallelism = Math.Clamp(Environment.ProcessorCount / 2, 1, 3) },
                (grp, _, grpIndex) =>
                {
                    var samplePaths = grp.First().Value.OverridePaths;
                    var resolvedOverrides = new List<UMaterialInterface?>(samplePaths.Length);
                    foreach (var mp in samplePaths)
                    {
                        UMaterialInterface? mat = null;
                        if (!string.IsNullOrWhiteSpace(mp))
                        {
                            mat = matCache.GetOrAdd(mp, pathKey =>
                            {
                                foreach (var cand in new[] { StripObjectIndex(pathKey), UeAssetPathToPackagePath(pathKey) }.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
                                {
                                    try
                                    {
                                        var pkg = provider.LoadPackage(cand);
                                        var found = pkg.GetExports().OfType<UMaterialInterface>().FirstOrDefault();
                                        if (found != null) return found;
                                    }
                                    catch { }
                                }
                                return null;
                            });
                        }
                        resolvedOverrides.Add(mat);
                    }

                    var ovrOptions = new ExportOptions(
                        meshFormat: EMeshFormat.Gltf2,
                        meshQuality: EMeshQuality.Highest,
                        texturePlatform: ETexturePlatform.DesktopMobile,
                        textureFormat: ETextureFormat.Jpeg,
                        textureQuality: 82,
                        materialDepth: EMaterialDepth.AllLayers,
                        exportMaterials: true,
                        exportMorphTargets: false,
                        maxLodTriangles: 15000,
                        maxTextureSize: 1024,
                        materialSlotOverrides: resolvedOverrides
                    );

                    var ovrStage = Path.Combine(outDir, $"_stage_ovr_{grpIndex}");
                    Directory.CreateDirectory(ovrStage);
                    try
                    {
                        var ovrSession = new ExportSession();
                        var grpByOwner = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
                        var grpByName = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
                        foreach (var (objPath, entry) in grp)
                        {
                            ovrSession.Add(entry.MeshObj);
                            var ownerNorm = entry.MeshObj.Owner?.Name?.Replace('\\', '/').TrimStart('/') ?? "";
                            if (!string.IsNullOrEmpty(ownerNorm)) grpByOwner[ownerNorm] = (objPath, entry.SafeStem);
                            grpByName.TryAdd(entry.MeshObj.Name, (objPath, entry.SafeStem));
                        }

                        var ovrResults = ovrSession.RunAsync(ovrStage, ovrOptions).GetAwaiter().GetResult();
                        foreach (var res in ovrResults)
                        {
                            if (!res.Success || res.DiskFilePaths is null) continue;
                            var glbPath = res.DiskFilePaths.FirstOrDefault(f =>
                                f.EndsWith(".glb", StringComparison.OrdinalIgnoreCase) ||
                                f.EndsWith(".gltf", StringComparison.OrdinalIgnoreCase));
                            if (string.IsNullOrEmpty(glbPath) || !File.Exists(glbPath)) continue;

                            var resNorm = res.ObjectPath.Replace('\\', '/').TrimStart('/');
                            var glbStem = Path.GetFileNameWithoutExtension(glbPath);
                            if (!grpByOwner.TryGetValue(resNorm, out var hit) &&
                                !grpByName.TryGetValue(glbStem, out hit))
                            {
                                var tail = resNorm.Contains('/') ? resNorm[(resNorm.LastIndexOf('/') + 1)..] : resNorm;
                                if (!grpByName.TryGetValue(tail, out hit)) continue;
                            }

                            var ext = Path.GetExtension(glbPath).ToLowerInvariant();
                            string candidateName;
                            lock (ovrLock)
                            {
                                candidateName = $"{hit.SafeStem}{ext}";
                                int suffix = 2;
                                while (!usedFileNames.Add(candidateName))
                                    candidateName = $"{hit.SafeStem}-{suffix++}{ext}";
                                exportedMeshRelByObjPath[hit.ObjPath] = $"models/{candidateName}";
                            }
                            File.Move(glbPath, Path.Combine(finalModelsDir, candidateName), overwrite: true);
                        }
                    }
                    catch { }
                    finally
                    {
                        try { Directory.Delete(ovrStage, true); } catch { }
                        var done = Interlocked.Add(ref ovrCompleted, grp.Count());
                        EmitProgress("export", $"Exported {done}/{overriddenMeshRegistry.Count} material-overridden meshes...", done, overriddenMeshRegistry.Count);
                    }
                });
        }

        // 6. Parallel batched export of ALL unique icons (O(1) lookup + zero-copy File.Move)
        var exportedIconRelByObjPath = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (iconRegistry.Count > 0)
        {
            EmitProgress("icons", $"Batch exporting {iconRegistry.Count} piece icons...", 0, iconRegistry.Count);
            var iconStageDir = Path.Combine(outDir, "_stage_icons");
            var finalIconsDir = Path.Combine(outDir, "icons");
            Directory.CreateDirectory(iconStageDir);
            Directory.CreateDirectory(finalIconsDir);

            var iconOptions = new ExportOptions(
                texturePlatform: ETexturePlatform.DesktopMobile,
                textureFormat: ETextureFormat.Png,
                exportMaterials: false
            );
            var iconSession = new ExportSession();
            var iconByOwner = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
            var iconByName = new Dictionary<string, (string ObjPath, string SafeStem)>(StringComparer.OrdinalIgnoreCase);
            foreach (var (objPath, entry) in iconRegistry)
            {
                iconSession.Add(entry.TexObj);
                var ownerNorm = entry.TexObj.Owner?.Name?.Replace('\\', '/').TrimStart('/') ?? "";
                if (!string.IsNullOrEmpty(ownerNorm)) iconByOwner[ownerNorm] = (objPath, entry.SafeStem);
                iconByName.TryAdd(entry.TexObj.Name, (objPath, entry.SafeStem));
            }

            var iconResults = iconSession.RunAsync(iconStageDir, iconOptions).GetAwaiter().GetResult();
            var usedIconNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var res in iconResults)
            {
                if (!res.Success || res.DiskFilePaths is null) continue;
                var pngPath = res.DiskFilePaths.FirstOrDefault(f => f.EndsWith(".png", StringComparison.OrdinalIgnoreCase));
                if (string.IsNullOrEmpty(pngPath) || !File.Exists(pngPath)) continue;

                var resNorm = res.ObjectPath.Replace('\\', '/').TrimStart('/');
                var pngStem = Path.GetFileNameWithoutExtension(pngPath);
                if (!iconByOwner.TryGetValue(resNorm, out var hit) &&
                    !iconByName.TryGetValue(pngStem, out hit))
                {
                    continue;
                }

                var candidateName = $"{hit.SafeStem}.png";
                int suffix = 2;
                while (!usedIconNames.Add(candidateName))
                    candidateName = $"{hit.SafeStem}-{suffix++}.png";

                var destAbs = Path.Combine(finalIconsDir, candidateName);
                File.Move(pngPath, destAbs, overwrite: true);
                exportedIconRelByObjPath[hit.ObjPath] = $"icons/{candidateName}";
            }

            try { Directory.Delete(iconStageDir, true); } catch { }
        }

        // 7. Stitch final piece list with resolved relative paths
        var pieces = new List<Dictionary<string, object?>>();
        foreach (var (piece, meshKey, iconKey) in pendingPieces)
        {
            if (!exportedMeshRelByObjPath.TryGetValue(meshKey, out var gltfRel) || string.IsNullOrEmpty(gltfRel))
                continue;
            var comps = (Dictionary<string, object?>[])piece["components"]!;
            comps[0]["gltf_path"] = gltfRel;
            comps[0]["format"] = Path.GetExtension(gltfRel).TrimStart('.').ToLowerInvariant();
            if (!string.IsNullOrEmpty(iconKey) && exportedIconRelByObjPath.TryGetValue(iconKey, out var iconRel))
                piece["icon_rel_path"] = iconRel;
            pieces.Add(piece);
        }

        var kitManifest = new Dictionary<string, object?>
        {
            ["schema"] = "RSDWBaseBuilder.PortableKit.v1",
            ["kit_id"] = kitId,
            ["kit_name"] = kitName,
            ["version"] = "1.0.0",
            ["extracted_at_utc"] = DateTime.UtcNow.ToString("O"),
            ["ue_mount_roots"] = distinctNestedModRoots.OrderBy(r => r, StringComparer.OrdinalIgnoreCase).ToList(),
            ["piece_count"] = pieces.Count,
            ["pieces"] = pieces,
        };

        var manifestOut = Path.Combine(outDir, "rsdw-kit.json");
        File.WriteAllText(manifestOut, JsonConvert.SerializeObject(kitManifest, Formatting.Indented));
        EmitProgress("done", $"Extracted {pieces.Count} pieces from {kitName} in {runTimer.Elapsed.TotalSeconds:F1}s.", 100, 100);
        return 0;
    }

    private static readonly Dictionary<string, JArray?> _superJArrayCache = new(StringComparer.OrdinalIgnoreCase);

    private static bool ShouldSkipPackageInMetadataScan(string packagePath)
    {
        var norm = packagePath.Replace('\\', '/');
        var fileStem = Path.GetFileNameWithoutExtension(norm);
        if (string.IsNullOrEmpty(fileStem)) return true;

        // Never skip explicit building/blueprint/mesh/item prefixes
        if (fileStem.StartsWith("BUILDPIECE_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("BP_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("DA_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SM_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SK_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("ITEM_", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        // Skip obvious texture, material, audio, VFX, UI widget, and animation packages during metadata scan
        if (fileStem.StartsWith("T_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("TX_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("Tex_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("M_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("MI_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("MF_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("MAT_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("MPC_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SFX_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SW_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SC_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("SND_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("NS_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("NE_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("FX_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("WBP_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("AM_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("ABP_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("AS_", StringComparison.OrdinalIgnoreCase) ||
            fileStem.StartsWith("PM_", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (norm.Contains("/Textures/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/Materials/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/Audio/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/Sounds/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/VFX/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/Particles/", StringComparison.OrdinalIgnoreCase) ||
            norm.Contains("/Animations/", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return false;
    }

    private static BpRecord? TryParseBlueprintFromProvider(string ueObjectPath, DefaultFileProvider provider)
    {
        var pkgPath = UeAssetPathToPackagePath(ueObjectPath);
        if (string.IsNullOrWhiteSpace(pkgPath)) return null;
        try
        {
            var pkg = provider.LoadPackage(pkgPath);
            var jArray = JArray.Parse(JsonConvert.SerializeObject(pkg.GetExports()));
            var bpObj = jArray.OfType<JObject>()
                .FirstOrDefault(t => string.Equals((string?)t["Type"], "BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase));
            return bpObj is not null ? ParseBlueprint(pkgPath, bpObj, jArray, provider) : null;
        }
        catch
        {
            return null;
        }
    }

    private static BpRecord? ParseBlueprint(
        string packagePath,
        JObject bpObj,
        JArray exports,
        DefaultFileProvider provider)
    {
        var bpName = (string?)bpObj["Name"] ?? (Path.GetFileNameWithoutExtension(packagePath) + "_C");
        var uePath = PackagePathToUePath(packagePath);
        var classPath = uePath.EndsWith("_C", StringComparison.OrdinalIgnoreCase) ? uePath : uePath + "_C";

        var (smObjectPath, overrideMaterials) = FindMeshAndOverridesInBlueprintWithInheritance(exports, bpObj, provider, 0);
        var snapData = ExtractSnapsWithInheritance(exports, bpObj, provider, 0);

        return new BpRecord
        {
            PackagePath = packagePath,
            BpName = bpName,
            ClassPath = classPath,
            ClassName = $"BlueprintGeneratedClass {classPath}",
            StaticMeshObjectPath = smObjectPath,
            StaticMeshStem = ExtractStemFromObjectPath(smObjectPath),
            OverrideMaterialPaths = overrideMaterials,
            SnapData = snapData,
        };
    }

    private static (string MeshPath, string[] OverrideMaterials) FindMeshAndOverridesInBlueprintWithInheritance(JArray exports, JObject bpObj, DefaultFileProvider provider, int depth)
    {
        if (depth > 6) return ("", []);
        string foundMesh = "";
        string[] foundOverrides = [];
        foreach (var token in exports.OfType<JObject>())
        {
            var t = (string?)token["Type"] ?? "";
            if (t.Contains("StaticMeshComponent", StringComparison.OrdinalIgnoreCase) ||
                t.Contains("SkeletalMeshComponent", StringComparison.OrdinalIgnoreCase))
            {
                var props = token["Properties"] as JObject;
                var p = (string?)props?["StaticMesh"]?["ObjectPath"]
                     ?? (string?)props?["SkeletalMesh"]?["ObjectPath"]
                     ?? (string?)props?["SkinnedAsset"]?["ObjectPath"];
                if (props?["OverrideMaterials"] is JArray ovrArr && ovrArr.Count > 0 && foundOverrides.Length == 0)
                {
                    var paths = ovrArr.Select(x => (string?)x?["ObjectPath"] ?? "").ToArray();
                    if (paths.Any(s => !string.IsNullOrWhiteSpace(s)))
                        foundOverrides = paths;
                }
                if (!string.IsNullOrWhiteSpace(p) && string.IsNullOrWhiteSpace(foundMesh))
                    foundMesh = p;
            }
        }
        if (!string.IsNullOrWhiteSpace(foundMesh))
            return (foundMesh, foundOverrides);

        // Check Super if mesh is inherited (preserve child OverrideMaterials if set!)
        var superPath = (string?)bpObj["Super"]?["ObjectPath"];
        if (string.IsNullOrWhiteSpace(superPath)) return ("", foundOverrides);
        var superExports = TryLoadPackageJArray(StripObjectIndex(superPath), provider);
        if (superExports is null) return ("", foundOverrides);
        var superBp = superExports.OfType<JObject>()
            .FirstOrDefault(t => string.Equals((string?)t["Type"], "BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase));
        if (superBp is null) return ("", foundOverrides);
        var (superMesh, superOverrides) = FindMeshAndOverridesInBlueprintWithInheritance(superExports, superBp, provider, depth + 1);
        return (superMesh, foundOverrides.Length > 0 ? foundOverrides : superOverrides);
    }

    private static Dictionary<string, object?>? ExtractSnapsWithInheritance(
        JArray exports,
        JObject bpObj,
        DefaultFileProvider provider,
        int depth)
    {
        if (depth > 8) return null;

        var snapComp = exports.OfType<JObject>()
            .FirstOrDefault(o => string.Equals((string?)o["Type"], "BuildingSnapComponent", StringComparison.OrdinalIgnoreCase));

        if (snapComp is not null)
        {
            var props = snapComp["Properties"] as JObject;
            var plugsToken = props?["Plugs"] as JArray;
            if (plugsToken is not null && plugsToken.Count > 0)
            {
                var pieceTag = ReadTagName(props?["PieceProfile"]?["PieceTag"], "");
                var plugs = new List<Dictionary<string, object?>>();
                foreach (var p in plugsToken.OfType<JObject>())
                {
                    var prof = p["PlugProfile"] as JObject;
                    var xform = p["PlugTransform"] as JObject;
                    var tr = xform?["Translation"] as JObject;
                    var rot = xform?["Rotation"] as JObject;
                    plugs.Add(new Dictionary<string, object?>
                    {
                        ["piece_tag"] = ReadTagName(prof?["PieceTag"], "None"),
                        ["plug_tag"] = ReadTagName(prof?["PlugTag"], ""),
                        ["piece_ign"] = ReadTagList(prof?["PieceIgnoringTypes"]),
                        ["plug_ign"] = ReadTagList(prof?["PlugIgnoringTypes"]),
                        ["pos"] = new[]
                        {
                            (double?)tr?["X"] ?? 0.0,
                            (double?)tr?["Y"] ?? 0.0,
                            (double?)tr?["Z"] ?? 0.0,
                        },
                        ["rot"] = new[]
                        {
                            (double?)rot?["X"] ?? 0.0,
                            (double?)rot?["Y"] ?? 0.0,
                            (double?)rot?["Z"] ?? 0.0,
                            (double?)rot?["W"] ?? 1.0,
                        },
                    });
                }
                return new Dictionary<string, object?>
                {
                    ["piece_tag"] = pieceTag,
                    ["plugs"] = plugs,
                };
            }
        }

        var superPath = (string?)bpObj["Super"]?["ObjectPath"];
        if (string.IsNullOrWhiteSpace(superPath)) return null;
        var superExports = TryLoadPackageJArray(StripObjectIndex(superPath), provider);
        if (superExports is null) return null;
        var superBp = superExports.OfType<JObject>()
            .FirstOrDefault(t => string.Equals((string?)t["Type"], "BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase));
        if (superBp is null) return null;
        return ExtractSnapsWithInheritance(superExports, superBp, provider, depth + 1);
    }

    private static JArray? TryLoadPackageJArray(string packagePath, DefaultFileProvider provider)
    {
        if (string.IsNullOrWhiteSpace(packagePath)) return null;
        if (_superJArrayCache.TryGetValue(packagePath, out var cached)) return cached;
        try
        {
            var pkg = provider.LoadPackage(packagePath);
            var parsed = JArray.Parse(JsonConvert.SerializeObject(pkg.GetExports()));
            _superJArrayCache[packagePath] = parsed;
            return parsed;
        }
        catch
        {
            _superJArrayCache[packagePath] = null;
            return null;
        }
    }

    private static DaRecord ParseDataAsset(string packagePath, JObject daObj, JArray allExports)
    {
        var props = daObj["Properties"] as JObject;
        var stem = (string?)daObj["Name"] ?? Path.GetFileNameWithoutExtension(packagePath);
        var displayName =
            (string?)props?["DisplayName"]?["LocalizedString"] ??
            (string?)props?["DisplayName"]?["SourceString"] ??
            (string?)props?["Name"]?["LocalizedString"] ??
            (string?)props?["Name"]?["SourceString"] ??
            HumanizeStem(stem);

        var buildable =
            (string?)props?["BuildableActor"]?["AssetPathName"] ??
            (string?)props?["BuildableActor"]?["ObjectPath"] ??
            (string?)props?["ActorClass"]?["AssetPathName"] ??
            (string?)props?["ActorClass"]?["ObjectPath"] ??
            (string?)props?["BuildingActor"]?["AssetPathName"] ??
            (string?)props?["BuildingActor"]?["ObjectPath"] ??
            "";
        var icon =
            (string?)props?["DisplayIcon"]?["ObjectPath"] ??
            (string?)props?["DisplayIcon"]?["AssetPathName"] ??
            (string?)props?["Icon"]?["ObjectPath"] ??
            (string?)props?["Icon"]?["AssetPathName"] ??
            "";
        var directMesh =
            (string?)props?["PreviewMesh"]?["ObjectPath"] ??
            (string?)props?["StaticMesh"]?["ObjectPath"] ??
            "";

        return new DaRecord
        {
            Stem = stem,
            DisplayName = displayName,
            UeAssetPath = PackagePathToUePath(packagePath),
            BuildableActorPath = buildable,
            BuildableBpStem = ExtractStemFromObjectPath(buildable),
            DisplayIconObjectPath = icon,
            DirectMeshObjectPath = directMesh,
            PieceDataIndex = (int?)props?["PieceDataIndex"] ?? 0,
            DefaultStability = (int?)props?["Stability"] ?? (int?)props?["DefaultStability"] ?? 3000,
            PersistenceId = (string?)props?["PersistenceID"] ?? "",
        };
    }

    private static ItemRecord ParseItemAsset(string packagePath, JObject itemObj)
    {
        var props = itemObj["Properties"] as JObject;
        var stem = (string?)itemObj["Name"] ?? Path.GetFileNameWithoutExtension(packagePath);
        var displayName =
            (string?)props?["DisplayName"]?["LocalizedString"] ??
            (string?)props?["Name"]?["LocalizedString"] ??
            HumanizeStem(stem);
        var mesh =
            (string?)props?["WorldMesh"]?["ObjectPath"] ??
            (string?)props?["StaticMesh"]?["ObjectPath"] ??
            (string?)props?["Mesh"]?["ObjectPath"] ??
            "";
        var icon =
            (string?)props?["Icon"]?["ObjectPath"] ??
            (string?)props?["DisplayIcon"]?["ObjectPath"] ??
            "";

        return new ItemRecord
        {
            Stem = stem,
            DisplayName = displayName,
            UeAssetPath = PackagePathToUePath(packagePath),
            MeshObjectPath = mesh,
            MeshStem = ExtractStemFromObjectPath(mesh),
            IconObjectPath = icon,
        };
    }

    private static string ExportMeshIfFound(
        string objectPath,
        string fallbackStem,
        DefaultFileProvider provider,
        Dictionary<string, GameFile> modMeshes,
        string outDir,
        ExportOptions options,
        Dictionary<string, string> cache)
    {
        var lookupKey = !string.IsNullOrWhiteSpace(objectPath) ? StripObjectIndex(objectPath) : fallbackStem;
        if (string.IsNullOrWhiteSpace(lookupKey)) return "";
        if (cache.TryGetValue(lookupKey, out var cached)) return cached;

        if (!string.IsNullOrWhiteSpace(fallbackStem) && modMeshes.TryGetValue(fallbackStem, out var modFile))
        {
            var rel = ExportMeshFile(modFile, provider, outDir, options, cache);
            if (!string.IsNullOrEmpty(rel))
            {
                cache[lookupKey] = rel;
                return rel;
            }
        }

        foreach (var cand in new[] { lookupKey, UeAssetPathToPackagePath(objectPath) }.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
        {
            try
            {
                var pkg = provider.LoadPackage(cand);
                var mesh = pkg.GetExports().FirstOrDefault(e => e is UStaticMesh or USkeletalMesh);
                if (mesh is not null)
                {
                    var rel = ExportMeshObject(mesh, fallbackStem, outDir, options);
                    if (!string.IsNullOrEmpty(rel))
                    {
                        cache[lookupKey] = rel;
                        return rel;
                    }
                }
            }
            catch { }
        }
        return "";
    }

    private static string ExportMeshFile(
        GameFile file,
        DefaultFileProvider provider,
        string outDir,
        ExportOptions options,
        Dictionary<string, string> cache)
    {
        var stem = Path.GetFileNameWithoutExtension(file.Path);
        if (cache.TryGetValue(file.Path, out var cached)) return cached;
        try
        {
            var pkg = provider.LoadPackage(file);
            var mesh = pkg.GetExports().FirstOrDefault(e => e is UStaticMesh or USkeletalMesh);
            if (mesh is null) return "";
            var rel = ExportMeshObject(mesh, stem, outDir, options);
            if (!string.IsNullOrEmpty(rel)) cache[file.Path] = rel;
            return rel;
        }
        catch
        {
            return "";
        }
    }

    private static string ExportMeshObject(UObject meshObj, string stem, string outDir, ExportOptions options)
    {
        var safeStem = Slugify(string.IsNullOrWhiteSpace(stem) ? meshObj.Name : stem);
        var modelDir = Path.Combine(outDir, "models", safeStem);
        Directory.CreateDirectory(modelDir);

        var session = new ExportSession();
        session.Add(meshObj);
        session.RunAsync(modelDir, options).GetAwaiter().GetResult();

        var found = Directory.GetFiles(modelDir, "*.glb", SearchOption.AllDirectories)
            .Concat(Directory.GetFiles(modelDir, "*.gltf", SearchOption.AllDirectories))
            .FirstOrDefault();
        if (string.IsNullOrEmpty(found)) return "";
        return Path.GetRelativePath(outDir, found).Replace('\\', '/');
    }

    private static string ExportIconIfFound(
        string objectPath,
        string stem,
        DefaultFileProvider provider,
        string outDir,
        Dictionary<string, string> cache)
    {
        if (string.IsNullOrWhiteSpace(objectPath)) return "";
        var pkgPath = StripObjectIndex(objectPath);
        if (cache.TryGetValue(pkgPath, out var cached)) return cached;

        var texOptions = new ExportOptions(
            texturePlatform: ETexturePlatform.DesktopMobile,
            textureFormat: ETextureFormat.Png,
            exportMaterials: false
        );

        foreach (var cand in new[] { pkgPath, UeAssetPathToPackagePath(objectPath) }.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct())
        {
            try
            {
                var pkg = provider.LoadPackage(cand);
                var tex = pkg.GetExports().OfType<UTexture2D>().FirstOrDefault();
                if (tex is null) continue;

                var iconsStage = Path.Combine(outDir, "icons", Slugify(stem));
                Directory.CreateDirectory(iconsStage);
                var session = new ExportSession();
                session.Add(tex);
                session.RunAsync(iconsStage, texOptions).GetAwaiter().GetResult();

                var png = Directory.GetFiles(iconsStage, "*.png", SearchOption.AllDirectories).FirstOrDefault();
                if (string.IsNullOrEmpty(png)) continue;

                var flatOut = Path.Combine(outDir, "icons", $"{Slugify(stem)}.png");
                File.Copy(png, flatOut, overwrite: true);
                try { Directory.Delete(iconsStage, true); } catch { }

                var rel = $"icons/{Slugify(stem)}.png";
                cache[pkgPath] = rel;
                return rel;
            }
            catch { }
        }
        return "";
    }

    private static void TryInitializeCompression(string? gamePaksDir)
    {
        var searchDirs = new List<string> { AppContext.BaseDirectory, Environment.CurrentDirectory };
        if (!string.IsNullOrWhiteSpace(gamePaksDir))
        {
            var binariesRoot = Path.GetFullPath(Path.Combine(gamePaksDir, "..", "..", "Binaries"));
            if (Directory.Exists(binariesRoot))
            {
                searchDirs.Add(binariesRoot);
                foreach (var sub in Directory.GetDirectories(binariesRoot))
                    searchDirs.Add(sub);
            }
        }

        // Oodle
        const string oodleName = "oo2core_9_win64.dll";
        string? oodlePath = searchDirs
            .Select(d => Path.Combine(d, oodleName))
            .FirstOrDefault(File.Exists);
        if (string.IsNullOrEmpty(oodlePath))
        {
            oodlePath = Path.Combine(AppContext.BaseDirectory, oodleName);
            try { OodleHelper.DownloadOodleDll(ref oodlePath); } catch { }
        }
        if (!string.IsNullOrEmpty(oodlePath) && File.Exists(oodlePath))
        {
            try { OodleHelper.Initialize(oodlePath); } catch { }
        }

        // Zlib-ng
        string? zlibPath = searchDirs
            .Select(d => Path.Combine(d, "zlib-ng2.dll"))
            .FirstOrDefault(File.Exists);
        if (string.IsNullOrEmpty(zlibPath))
        {
            zlibPath = Path.Combine(AppContext.BaseDirectory, "zlib-ng2.dll");
            try { ZlibHelper.DownloadDll(zlibPath); } catch { }
        }
        if (!string.IsNullOrEmpty(zlibPath) && File.Exists(zlibPath))
        {
            try { ZlibHelper.Initialize(zlibPath); } catch { }
        }
    }

    private static bool IsPackageFile(string path) =>
        path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) ||
        path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase);

    private static string StripObjectIndex(string objectPath) =>
        Regex.Replace(objectPath.Trim(), @"\.\d+$", "");

    private static string UeAssetPathToPackagePath(string assetPath)
    {
        if (string.IsNullOrWhiteSpace(assetPath)) return "";
        var cleaned = StripObjectIndex(assetPath).Split('.')[0].Replace('\\', '/');
        if (cleaned.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase))
            return "RSDragonwilds/Content/" + cleaned["/Game/".Length..];
        if (cleaned.StartsWith("/"))
        {
            var parts = cleaned.TrimStart('/').Split('/', 2);
            if (parts.Length == 2)
                return $"RSDragonwilds/Plugins/GameFeatures/{parts[0]}/Content/{parts[1]}";
        }
        return cleaned;
    }

    private static string ExtractStemFromObjectPath(string objectPath)
    {
        if (string.IsNullOrWhiteSpace(objectPath)) return "";
        var cleaned = StripObjectIndex(objectPath);
        var tail = cleaned.Split('/').LastOrDefault() ?? cleaned;
        return tail.Split('.').FirstOrDefault() ?? tail;
    }

    private static readonly HashSet<string> UeModContainerSegments = new(StringComparer.OrdinalIgnoreCase)
    {
        "buildingkit", "buildingkits", "building_kit", "building_kits", "buildkit", "buildkits",
        "kits", "sets", "packs", "weapons", "armor", "armors", "items", "props", "furniture",
        "decor", "decorations", "world", "worlds", "realms", "regions", "structures", "cosmetics",
        "crafting", "stations"
    };

    private static readonly HashSet<string> UeAssetSubfolderSegments = new(StringComparer.OrdinalIgnoreCase)
    {
        "blueprints", "blueprint", "bp", "data", "dataassets", "dataasset", "da", "meshes",
        "staticmeshes", "sm", "skeletalmeshes", "sk", "materials", "material", "mat",
        "textures", "texture", "tex", "icons", "icon", "ui", "audio", "sounds", "vfx", "fx",
        "walls", "floors", "floor", "roofs", "roof", "foundations", "foundation", "beams",
        "pillars", "stairs", "doors", "windows", "assets", "prefabs", "art", "content", "maps", "levels"
    };

    private static string ExtractNestedUeModRoot(string uePath)
    {
        if (string.IsNullOrWhiteSpace(uePath)) return "";
        var clean = uePath.Trim().Replace('\\', '/');
        var sp = clean.IndexOf(' ');
        if (sp >= 0) clean = clean[(sp + 1)..].Trim();
        if (!clean.StartsWith("/Game/Mods/", StringComparison.OrdinalIgnoreCase)) return "";
        var rel = clean["/Game/Mods/".Length..].Split('.')[0];
        var segs = rel.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segs.Length == 0) return "";
        int idx = 0;
        while (idx < segs.Length - 1 &&
               UeModContainerSegments.Contains(segs[idx]) &&
               !UeAssetSubfolderSegments.Contains(segs[idx + 1]))
        {
            idx++;
        }
        return "/Game/Mods/" + string.Join('/', segs.Take(idx + 1));
    }

    private static string ExtractNestedUeModLeafName(string uePath)
    {
        var root = ExtractNestedUeModRoot(uePath);
        if (string.IsNullOrEmpty(root)) return "";
        return root.Split('/', StringSplitOptions.RemoveEmptyEntries).LastOrDefault() ?? "";
    }

    private static string PackagePathToUePath(string packagePath)
    {
        var p = packagePath.Replace('\\', '/');
        p = Regex.Replace(p, @"\.(uasset|umap)$", "", RegexOptions.IgnoreCase);
        var stem = p.Split('/').LastOrDefault() ?? p;
        const string contentPrefix = "RSDragonwilds/Content/";
        if (p.StartsWith(contentPrefix, StringComparison.OrdinalIgnoreCase))
        {
            return $"/Game/{p[contentPrefix.Length..]}.{stem}";
        }
        var mGameMods = Regex.Match(p, @"^(?:.*/)?(?:Game|Content)/(Mods/.+)$", RegexOptions.IgnoreCase);
        if (mGameMods.Success)
        {
            return $"/Game/{mGameMods.Groups[1].Value}.{stem}";
        }
        var mMods = Regex.Match(p, @"^(?:.*/)?(Mods/.+)$", RegexOptions.IgnoreCase);
        if (mMods.Success)
        {
            return $"/Game/{mMods.Groups[1].Value}.{stem}";
        }
        const string pluginMarker = "RSDragonwilds/Plugins/GameFeatures/";
        var idx = p.IndexOf(pluginMarker, StringComparison.OrdinalIgnoreCase);
        if (idx >= 0)
        {
            var rest = p[(idx + pluginMarker.Length)..];
            var parts = rest.Split('/', 3);
            if (parts.Length == 3 && parts[1].Equals("Content", StringComparison.OrdinalIgnoreCase))
            {
                return $"/{parts[0]}/{parts[2]}.{stem}";
            }
        }
        return p.StartsWith("/") ? $"{p}.{stem}" : $"/Game/{p}.{stem}";
    }

    private static string ReadTagName(JToken? token, string fallback)
    {
        if (token is JObject obj) return (string?)obj["TagName"] ?? fallback;
        if (token is JValue val && val.Value is string s) return s;
        return fallback;
    }

    private static List<string> ReadTagList(JToken? token)
    {
        var list = new List<string>();
        if (token is JArray arr)
        {
            foreach (var item in arr)
            {
                var name = ReadTagName(item, "");
                if (!string.IsNullOrWhiteSpace(name)) list.Add(name);
            }
        }
        return list;
    }

    private static string Slugify(string input)
    {
        var s = Regex.Replace(input.ToLowerInvariant(), @"[^a-z0-9._-]+", "-").Trim('-');
        return string.IsNullOrEmpty(s) ? "piece" : (s.Length > 64 ? s[..64] : s);
    }

    private static string HumanizeStem(string stem)
    {
        var s = Regex.Replace(stem, @"^(DA_|BP_|SM_|SK_|ITEM_|BUILDPIECE_DA_|BUILDPIECE_)", "", RegexOptions.IgnoreCase);
        s = Regex.Replace(s, @"_C$", "", RegexOptions.IgnoreCase);
        s = Regex.Replace(s, @"[_-]+", " ").Trim();
        return string.IsNullOrEmpty(s) ? stem : s;
    }

    private static void EmitProgress(string stage, string message, int completed, int total)
    {
        var payload = System.Text.Json.JsonSerializer.Serialize(new { stage, message, completed, total });
        Console.WriteLine($"PROGRESS:{payload}");
    }

    private static int RunExportWorldMap(DefaultFileProvider provider, string outDir, CliOptions opts)
    {
        Directory.CreateDirectory(outDir);
        EmitProgress("worldmap", "Extracting World Map textures from game paks...", 20, 100);

        var targets = new List<(string AssetPath, string OutName, int MaxDim)>
        {
            ("/Game/Art/UI/Map/T_WorldMap_Landmass", "ashenfall_landmass", 2048),
            ("/Game/Art/UI/Map/T_Map_Dowdun_Underground", "dowdun_underground", 1024),
        };
        foreach (var extra in opts.MapTextures)
        {
            var eq = extra.IndexOf('=');
            if (eq > 0 && eq < extra.Length - 1)
            {
                targets.Add((extra[..eq].Trim(), Slugify(extra[(eq + 1)..].Trim()), 2048));
            }
        }

        var exported = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var stageDir = Path.Combine(outDir, "_stage_worldmap");
        Directory.CreateDirectory(stageDir);

        int idx = 0;
        foreach (var (assetPath, outName, maxDim) in targets)
        {
            idx++;
            EmitProgress("worldmap", $"Extracting {outName} ({idx}/{targets.Count})...", 20 + (idx * 70 / Math.Max(1, targets.Count)), 100);
            try
            {
                var pkgPath = UeAssetPathToPackagePath(assetPath);
                var pkg = provider.LoadPackage(pkgPath);
                var tex = pkg.GetExports().OfType<UTexture2D>().FirstOrDefault();
                if (tex is null) continue;

                var texOpts = new ExportOptions(
                    texturePlatform: ETexturePlatform.DesktopMobile,
                    textureFormat: ETextureFormat.Png,
                    exportMaterials: false,
                    maxTextureSize: maxDim
                );
                var itemStage = Path.Combine(stageDir, outName);
                Directory.CreateDirectory(itemStage);
                var session = new ExportSession();
                session.Add(tex);
                session.RunAsync(itemStage, texOpts).GetAwaiter().GetResult();

                var png = Directory.GetFiles(itemStage, "*.png", SearchOption.AllDirectories).FirstOrDefault();
                if (!string.IsNullOrEmpty(png) && File.Exists(png))
                {
                    using var srcBitmap = SkiaSharp.SKBitmap.Decode(png);
                    if (srcBitmap != null)
                    {
                        int w = srcBitmap.Width;
                        int h = srcBitmap.Height;
                        if (maxDim > 0 && Math.Max(w, h) > maxDim)
                        {
                            double scale = (double)maxDim / Math.Max(w, h);
                            w = Math.Max(1, (int)Math.Round(w * scale));
                            h = Math.Max(1, (int)Math.Round(h * scale));
                        }
                        using var resized = (w != srcBitmap.Width || h != srcBitmap.Height)
                            ? srcBitmap.Resize(new SkiaSharp.SKImageInfo(w, h, SkiaSharp.SKColorType.Rgba8888, SkiaSharp.SKAlphaType.Unpremul), SkiaSharp.SKFilterQuality.High)
                            : null;
                        using var img = SkiaSharp.SKImage.FromBitmap(resized ?? srcBitmap);
                        using var encoded = img.Encode(SkiaSharp.SKEncodedImageFormat.Jpeg, 88);
                        if (encoded != null)
                        {
                            var dest = Path.Combine(outDir, $"{outName}.jpg");
                            File.WriteAllBytes(dest, encoded.ToArray());
                            exported[outName] = $"{outName}.jpg";
                        }
                    }
                }
            }
            catch
            {
                // Optional texture not present in this install
            }
        }

        try { Directory.Delete(stageDir, true); } catch { }

        // Also extract true 3D heightmaps for Ashenfall surface AND Dowdun Underground from L_World + GameFeatures
        bool heightmapOk = false;
        bool dowdunHeightmapOk = false;
        try
        {
            EmitProgress("worldmap", "Extracting true 3D Ashenfall & Dowdun Underground heightmaps...", 80, 100);
            (heightmapOk, dowdunHeightmapOk) = ExtractAshenfallAndDowdunHeightmaps(
                provider,
                Path.Combine(outDir, "ashenfall_heightmap.bin"),
                Path.Combine(outDir, "dowdun_underground_heightmap.bin")
            );
        }
        catch { }

        // Also export BuildingPieceData PersistenceID lookup map for offline World Save (.sav) editing
        int pidCount = 0;
        try
        {
            EmitProgress("worldmap", "Indexing BuildingPieceData PersistenceIDs for World Save editing...", 92, 100);
            pidCount = ExportPersistenceIdMap(provider, Path.Combine(outDir, "persistence-map.json"));
        }
        catch { }

        var result = new Dictionary<string, object?>
        {
            ["ok"] = true,
            ["extracted_at_utc"] = DateTime.UtcNow.ToString("O"),
            ["textures"] = exported,
            ["heightmap"] = heightmapOk ? "ashenfall_heightmap.bin" : null,
            ["dowdun_heightmap"] = dowdunHeightmapOk ? "dowdun_underground_heightmap.bin" : null,
            ["persistence_ids"] = pidCount,
        };
        File.WriteAllText(Path.Combine(outDir, "worldmap-extract.json"), JsonConvert.SerializeObject(result, Formatting.Indented));
        EmitProgress("done", $"Extracted {exported.Count} map texture(s), ashenfallHmap={(heightmapOk ? "yes" : "no")}, dowdunHmap={(dowdunHeightmapOk ? "yes" : "no")}, {pidCount} PersistenceIDs.", 100, 100);
        return 0;
    }

    private static void WriteHmapBinary(string outBinPath, int gridW, int gridH, double minX, double minY, double maxX, double maxY, float[] values, float fallbackZ)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outBinPath))!);
        using var fs = File.Create(outBinPath);
        using var bw = new BinaryWriter(fs);
        bw.Write(new byte[] { (byte)'H', (byte)'M', (byte)'A', (byte)'P' });
        bw.Write((ushort)gridW);
        bw.Write((ushort)gridH);
        bw.Write((float)minX);
        bw.Write((float)minY);
        bw.Write((float)maxX);
        bw.Write((float)maxY);
        for (int i = 0; i < values.Length; i++)
        {
            float z = float.IsNegativeInfinity(values[i]) ? fallbackZ : Math.Clamp(values[i], -32000f, 32000f);
            bw.Write((short)Math.Round(z));
        }
    }

    private static float[] FillHmapGaps(float[] src, int gridW, int gridH, int maxPasses = 24)
    {
        var filled = (float[])src.Clone();
        for (int pass = 0; pass < maxPasses; pass++)
        {
            var next = (float[])filled.Clone();
            int missing = 0;
            for (int y = 0; y < gridH; y++)
            {
                for (int x = 0; x < gridW; x++)
                {
                    int idx = y * gridW + x;
                    if (!float.IsNegativeInfinity(filled[idx])) continue;
                    missing++;
                    float sum = 0;
                    int cnt = 0;
                    if (x > 0 && !float.IsNegativeInfinity(filled[idx - 1])) { sum += filled[idx - 1]; cnt++; }
                    if (x + 1 < gridW && !float.IsNegativeInfinity(filled[idx + 1])) { sum += filled[idx + 1]; cnt++; }
                    if (y > 0 && !float.IsNegativeInfinity(filled[idx - gridW])) { sum += filled[idx - gridW]; cnt++; }
                    if (y + 1 < gridH && !float.IsNegativeInfinity(filled[idx + gridW])) { sum += filled[idx + gridW]; cnt++; }
                    if (cnt > 0) next[idx] = sum / cnt;
                }
            }
            filled = next;
            if (missing == 0) break;
        }
        return filled;
    }

    private static int RasterizeStaticMeshIntoGrid(
        UStaticMesh sm,
        CUE4Parse.UE4.Objects.Core.Math.FTransform worldTf,
        CUE4Parse.UE4.Objects.Core.Math.FVector originOffset,
        float[] grid,
        int gridW,
        int gridH,
        double minX,
        double minY,
        double maxX,
        double maxY,
        float minAllowedZ,
        float maxAllowedZ,
        bool preferLowest = false,
        float minUpwardNormal = 0.25f)
    {
        var lods = sm.RenderData?.LODs;
        if (lods is null || lods.Length == 0) return 0;
        var lod = lods.FirstOrDefault(l => l?.PositionVertexBuffer?.Verts is { Length: > 0 });
        if (lod is null) return 0;
        var verts = lod.PositionVertexBuffer!.Verts;
        if (verts is null || verts.Length == 0) return 0;

        double spanX = maxX - minX;
        double spanY = maxY - minY;
        if (spanX <= 0 || spanY <= 0) return 0;

        int hits = 0;
        void Plot(float wx, float wy, float wz)
        {
            if (wz < minAllowedZ || wz > maxAllowedZ) return;
            int gx = (int)Math.Round(((wx - minX) / spanX) * (gridW - 1));
            int gy = (int)Math.Round(((wy - minY) / spanY) * (gridH - 1));
            if (gx < 0 || gx >= gridW || gy < 0 || gy >= gridH) return;
            int gi = gy * gridW + gx;
            if (float.IsNegativeInfinity(grid[gi]) || (preferLowest ? wz < grid[gi] : wz > grid[gi]))
            {
                grid[gi] = wz;
                hits++;
            }
        }

        // Transform all vertices once
        var wv = new CUE4Parse.UE4.Objects.Core.Math.FVector[verts.Length];
        for (int i = 0; i < verts.Length; i++)
        {
            var p = worldTf.TransformPosition(verts[i]);
            wv[i] = new CUE4Parse.UE4.Objects.Core.Math.FVector(p.X + originOffset.X, p.Y + originOffset.Y, p.Z + originOffset.Z);
        }

        // Rasterize upward-facing triangles using barycentric interpolation for 100% solid heightfield coverage
        var rawIdx = lod.IndexBuffer;
        int triCount = rawIdx is not null ? rawIdx.Length / 3 : 0;
        if (triCount > 0 && triCount <= 600000)
        {
            for (int t = 0; t < triCount; t++)
            {
                int i0 = (int)rawIdx![t * 3];
                int i1 = (int)rawIdx[t * 3 + 1];
                int i2 = (int)rawIdx[t * 3 + 2];
                if ((uint)i0 >= (uint)wv.Length || (uint)i1 >= (uint)wv.Length || (uint)i2 >= (uint)wv.Length) continue;

                var a = wv[i0];
                var b = wv[i1];
                var c = wv[i2];

                // Reject steep vertical walls/undersides (require noticeable upward Z component)
                float e1x = b.X - a.X, e1y = b.Y - a.Y, e1z = b.Z - a.Z;
                float e2x = c.X - a.X, e2y = c.Y - a.Y, e2z = c.Z - a.Z;
                float nx = e1y * e2z - e1z * e2y;
                float ny = e1z * e2x - e1x * e2z;
                float nz = e1x * e2y - e1y * e2x;
                float nLenSq = nx * nx + ny * ny + nz * nz;
                if (nLenSq < 1e-4f) continue;
                float absNzRatio = Math.Abs(nz) / MathF.Sqrt(nLenSq);
                if (absNzRatio < minUpwardNormal) continue;

                double ax = ((a.X - minX) / spanX) * (gridW - 1);
                double ay = ((a.Y - minY) / spanY) * (gridH - 1);
                double bx = ((b.X - minX) / spanX) * (gridW - 1);
                double by = ((b.Y - minY) / spanY) * (gridH - 1);
                double cx = ((c.X - minX) / spanX) * (gridW - 1);
                double cy = ((c.Y - minY) / spanY) * (gridH - 1);

                int x0 = Math.Max(0, (int)Math.Floor(Math.Min(ax, Math.Min(bx, cx))));
                int x1 = Math.Min(gridW - 1, (int)Math.Ceiling(Math.Max(ax, Math.Max(bx, cx))));
                int y0 = Math.Max(0, (int)Math.Floor(Math.Min(ay, Math.Min(by, cy))));
                int y1 = Math.Min(gridH - 1, (int)Math.Ceiling(Math.Max(ay, Math.Max(by, cy))));
                if (x0 > x1 || y0 > y1) continue;

                double denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
                if (Math.Abs(denom) < 1e-8)
                {
                    Plot(a.X, a.Y, a.Z);
                    Plot(b.X, b.Y, b.Z);
                    Plot(c.X, c.Y, c.Z);
                    continue;
                }
                double invDenom = 1.0 / denom;
                for (int gy = y0; gy <= y1; gy++)
                {
                    for (int gx = x0; gx <= x1; gx++)
                    {
                        double w0 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) * invDenom;
                        double w1 = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) * invDenom;
                        double w2 = 1.0 - w0 - w1;
                        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
                        float wz = (float)(w0 * a.Z + w1 * b.Z + w2 * c.Z);
                        if (wz < minAllowedZ || wz > maxAllowedZ) continue;
                        int gi = gy * gridW + gx;
                        if (float.IsNegativeInfinity(grid[gi]) || (preferLowest ? wz < grid[gi] : wz > grid[gi]))
                        {
                            grid[gi] = wz;
                            hits++;
                        }
                    }
                }
            }
        }
        else
        {
            for (int i = 0; i < wv.Length; i++) Plot(wv[i].X, wv[i].Y, wv[i].Z);
        }
        return hits;
    }

    private static float[] DespikeHmap(float[] src, int gridW, int gridH, float maxSpikeCm = 1400f)
    {
        var outArr = (float[])src.Clone();
        var win = new float[9];
        for (int y = 1; y < gridH - 1; y++)
        {
            for (int x = 1; x < gridW - 1; x++)
            {
                int idx = y * gridW + x;
                float cur = src[idx];
                if (float.IsNegativeInfinity(cur)) continue;
                int n = 0;
                for (int dy = -1; dy <= 1; dy++)
                {
                    for (int dx = -1; dx <= 1; dx++)
                    {
                        float v = src[(y + dy) * gridW + (x + dx)];
                        if (!float.IsNegativeInfinity(v)) win[n++] = v;
                    }
                }
                if (n < 5) continue;
                Array.Sort(win, 0, n);
                float med = win[n / 2];
                if (MathF.Abs(cur - med) > maxSpikeCm)
                {
                    outArr[idx] = med;
                }
            }
        }
        return outArr;
    }

    private static bool IsNonTerrainMeshName(string name)
    {
        if (string.IsNullOrWhiteSpace(name)) return true;
        string[] skip = {
            "globe", "sky", "cloud", "flurry", "snow", "particle", "vfx", "fog", "mist",
            "fir", "tree", "pine", "bush", "grass", "foliage", "candy", "present", "gift",
            "light", "lamp", "lantern", "banner", "flag", "sign", "fence", "gate", "door",
            "roof", "ceiling", "canopy", "water", "surf", "ocean", "sea", "river", "trigger",
            "volume", "blocker", "collision", "invisible", "debug", "spawner", "marker",
            "bakehouse", "house", "cottage", "hut", "tent", "barrel", "crate", "chest", "prop",
            "crystal", "stalactite", "hanging", "vine", "web", "pillar", "arch",
            "toyland", "tower", "spire", "statue", "ornament", "bauble", "sled", "sleigh",
            "snowman", "gingerbread", "icing", "wreath", "bell", "star", "chimney", "wall_tall"
        };
        foreach (var s in skip)
        {
            if (name.Contains(s, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static bool IsWalkablePlatformMeshName(string name)
    {
        if (string.IsNullOrWhiteSpace(name) || IsNonTerrainMeshName(name)) return false;
        // Never treat walls, cliffs, rocks, boulders, caves, or arches as flat platforms
        string[] reject = { "wall", "cliff", "rock", "boulder", "cave", "stalag", "arch", "pillar", "column", "facade", "parapet", "battlement", "railing", "balustrade", "window", "frame" };
        foreach (var r in reject)
        {
            if (name.Contains(r, StringComparison.OrdinalIgnoreCase)) return false;
        }
        string[] accept = {
            "floor", "platform", "plaza", "courtyard", "bridge", "road", "path", "paving",
            "terrace", "stair", "step", "foundation", "deck", "walkway", "dock", "pier",
            "slab", "tile", "ground", "patio", "balcony", "landing", "stage", "dais", "altar", "arena"
        };
        foreach (var a in accept)
        {
            if (name.Contains(a, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static (bool AshenfallOk, bool DowdunOk) ExtractAshenfallAndDowdunHeightmaps(
        DefaultFileProvider provider,
        string ashenfallBinPath,
        string dowdunBinPath)
    {
        const int GridW = 513;
        const int GridH = 513;
        const double MinX = -12000.0, MaxX = 408000.0;
        const double MinY = -118550.0, MaxY = 301450.0;
        const double SpanX = MaxX - MinX;
        const double SpanY = MaxY - MinY;

        // Dowdun Underground exact bounds
        const int DGridW = 257;
        const int DGridH = 257;
        const double DMinX = 202424.0, DMaxX = 235424.0;
        const double DMinY = 24413.0, DMaxY = 58013.0;
        const double DSpanX = DMaxX - DMinX;
        const double DSpanY = DMaxY - DMinY;

        var maxGrid = new float[GridW * GridH];
        Array.Fill(maxGrid, float.NegativeInfinity);

        var dowdunGrid = new float[DGridW * DGridH];
        Array.Fill(dowdunGrid, float.NegativeInfinity);

        int surfaceComponents = 0;
        int dowdunSamples = 0;

        var worldFiles = provider.Files.Values
            .Where(f => f.Path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase) &&
                        (f.Path.Contains("Maps/World/L_World/_Generated_/", StringComparison.OrdinalIgnoreCase) ||
                         f.Path.EndsWith("Maps/World/L_World.umap", StringComparison.OrdinalIgnoreCase) ||
                         (f.Path.Contains("Plugins/GameFeatures/", StringComparison.OrdinalIgnoreCase) &&
                          f.Path.Contains("_Generated_/", StringComparison.OrdinalIgnoreCase))))
            .ToList();

        var meshCache = new Dictionary<string, UStaticMesh?>(StringComparer.OrdinalIgnoreCase);

        foreach (var wf in worldFiles)
        {
            try
            {
                var pkg = provider.LoadPackage(wf);
                var exports = pkg.GetExports().ToList();

                // 1. Decode Landscape proxies (both Surface -> Ashenfall and Underground -> Dowdun Underground!)
                var proxies = exports.OfType<ALandscapeProxy>().ToList();
                foreach (var proxy in proxies)
                {
                    var matName = proxy.LandscapeMaterial?.Name ?? "";
                    bool isUndergroundProxy =
                        matName.Contains("Cave", StringComparison.OrdinalIgnoreCase) ||
                        matName.Contains("Underground", StringComparison.OrdinalIgnoreCase) ||
                        matName.Contains("Vault", StringComparison.OrdinalIgnoreCase);

                    var rootIdx = proxy.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("RootComponent");
                    var rootComp = rootIdx?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();

                    foreach (var compIdx in proxy.LandscapeComponents)
                    {
                        var comp = compIdx?.Load<ULandscapeComponent>();
                        if (comp is null) continue;
                        var htex = comp.GetHeightmap();
                        if (htex is null || htex.Format != EPixelFormat.PF_B8G8R8A8) continue;

                        var compMatIdx = comp.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("OverrideMaterial");
                        var compMat = compMatIdx?.Name ?? "";
                        bool isUndergroundComp = isUndergroundProxy ||
                            compMat.Contains("Cave", StringComparison.OrdinalIgnoreCase) ||
                            compMat.Contains("Underground", StringComparison.OrdinalIgnoreCase) ||
                            compMat.Contains("Vault", StringComparison.OrdinalIgnoreCase);

                        var mip = htex.GetMip(0);
                        var bulk = mip?.BulkData?.Data;
                        if (bulk is null || bulk.Length < 4) continue;

                        var worldTf = comp.GetAbsoluteTransform();
                        if (comp.GetAttachParent() is null && rootComp is not null)
                        {
                            worldTf = comp.GetRelativeTransform() * rootComp.GetRelativeTransform();
                        }

                        int texW = htex.PlatformData.SizeX;
                        int texH = htex.PlatformData.SizeY;
                        int subQuads = comp.SubsectionSizeQuads;
                        int subVerts = subQuads + 1;
                        int compVerts = comp.ComponentSizeQuads + 1;
                        int offX = (int)Math.Round(texW * comp.HeightmapScaleBias.Z);
                        int offY = (int)Math.Round(texH * comp.HeightmapScaleBias.W);

                        int step = Math.Max(1, compVerts / 32);
                        for (int ly = 0; ly < compVerts; ly += step)
                        {
                            int subNumY = ly <= 0 ? 0 : (ly - 1) / (subVerts - 1);
                            int subY = ly <= 0 ? 0 : (ly - 1) % (subVerts - 1) + 1;
                            int ty = offY + subNumY * subVerts + subY;
                            if (ty < 0 || ty >= texH) continue;

                            for (int lx = 0; lx < compVerts; lx += step)
                            {
                                int subNumX = lx <= 0 ? 0 : (lx - 1) / (subVerts - 1);
                                int subX = lx <= 0 ? 0 : (lx - 1) % (subVerts - 1) + 1;
                                int tx = offX + subNumX * subVerts + subX;
                                if (tx < 0 || tx >= texW) continue;

                                int byteOff = (ty * texW + tx) * 4;
                                if (byteOff + 3 >= bulk.Length) continue;
                                // PF_B8G8R8A8: B=0, G=1, R=2, A=3 -> UE height = (R << 8) | G
                                int rawH = (bulk[byteOff + 2] << 8) | bulk[byteOff + 1];
                                // Skip visibility/void hole texels at rawH == 0..4
                                if (rawH <= 4) continue;
                                float localZ = (rawH - 32768f) * (1.0f / 128.0f);
                                var wp = worldTf.TransformPosition(new CUE4Parse.UE4.Objects.Core.Math.FVector(lx, ly, localZ));

                                // Route Dowdun Underground caverns (-22000..-11800 inside Dowdun XY) using LOWEST floor Z
                                // (prevents upper cave ceiling overhangs from forming raised walls over Underground: Lake!)
                                if (wp.X >= DMinX && wp.X <= DMaxX && wp.Y >= DMinY && wp.Y <= DMaxY &&
                                    wp.Z >= -22000f && wp.Z <= -11800f && isUndergroundComp)
                                {
                                    // Skip cavern ceiling overhangs directly above Underground: Lake basin (-18124 cm)
                                    double lakeDx = wp.X - 221017.0, lakeDy = wp.Y - 39844.0;
                                    bool overLakeBasin = (lakeDx * lakeDx + lakeDy * lakeDy) <= (4200.0 * 4200.0);
                                    if (!overLakeBasin || wp.Z <= -16200f)
                                    {
                                        int dgx = (int)Math.Round(((wp.X - DMinX) / DSpanX) * (DGridW - 1));
                                        int dgy = (int)Math.Round(((wp.Y - DMinY) / DSpanY) * (DGridH - 1));
                                        if (dgx >= 0 && dgx < DGridW && dgy >= 0 && dgy < DGridH)
                                        {
                                            int dgi = dgy * DGridW + dgx;
                                            if (float.IsNegativeInfinity(dowdunGrid[dgi]) || wp.Z < dowdunGrid[dgi])
                                            {
                                                dowdunGrid[dgi] = wp.Z;
                                                dowdunSamples++;
                                            }
                                        }
                                    }
                                }

                                // Surface Ashenfall: exclude underground proxies & deep void pits below -14500 cm
                                // (Preserves Fellhollow Lake of Lost Souls at -12679 cm!)
                                if (!isUndergroundComp && wp.Z >= -14500f && wp.Z <= 28000f)
                                {
                                    int gx = (int)Math.Round(((wp.X - MinX) / SpanX) * (GridW - 1));
                                    int gy = (int)Math.Round(((wp.Y - MinY) / SpanY) * (GridH - 1));
                                    if (gx >= 0 && gx < GridW && gy >= 0 && gy < GridH)
                                    {
                                        int gi = gy * GridW + gx;
                                        if (wp.Z > maxGrid[gi]) maxGrid[gi] = wp.Z;
                                    }
                                }
                            }
                        }
                        if (!isUndergroundComp) surfaceComponents++;
                    }
                }

                // 2. Sample FLAT walkable architectural platforms (floors, courtyards, bridges, plazas, terraces, crypt floors)
                // using strict horizontal normal filter (minUpwardNormal = 0.88) so stone platforms are flat & accurate without wall/cliff spikes!
                foreach (var sc in exports.OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                {
                    try
                    {
                        var smIdx = sc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                        var smName = smIdx?.Name ?? "";
                        if (!IsWalkablePlatformMeshName(smName)) continue;

                        var tf = sc.GetAbsoluteTransform();
                        var loc = tf.Translation;

                        bool inDowdunUg =
                            loc.X >= DMinX - 3000 && loc.X <= DMaxX + 3000 &&
                            loc.Y >= DMinY - 3000 && loc.Y <= DMaxY + 3000 &&
                            loc.Z >= -22000f && loc.Z <= -11600f;

                        bool inAshenfallSurface =
                            loc.X >= MinX && loc.X <= MaxX &&
                            loc.Y >= MinY && loc.Y <= MaxY &&
                            loc.Z >= -13800f && loc.Z <= 18000f;

                        if (!inDowdunUg && !inAshenfallSurface) continue;

                        if (!meshCache.TryGetValue(smName, out var sm))
                        {
                            sm = smIdx?.Load<UStaticMesh>();
                            meshCache[smName] = sm;
                        }
                        if (sm is null) continue;

                        if (inDowdunUg)
                        {
                            dowdunSamples += RasterizeStaticMeshIntoGrid(
                                sm, tf, new CUE4Parse.UE4.Objects.Core.Math.FVector(0, 0, 0),
                                dowdunGrid, DGridW, DGridH, DMinX, DMinY, DMaxX, DMaxY,
                                -21500f, -11800f, preferLowest: true, minUpwardNormal: 0.88f
                            );
                        }
                        if (inAshenfallSurface)
                        {
                            RasterizeStaticMeshIntoGrid(
                                sm, tf, new CUE4Parse.UE4.Objects.Core.Math.FVector(0, 0, 0),
                                maxGrid, GridW, GridH, MinX, MinY, MaxX, MaxY,
                                -13800f, 18000f, preferLowest: false, minUpwardNormal: 0.88f
                            );
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        bool ashenfallOk = false;
        if (surfaceComponents > 0)
        {
            // Fill all the way to the map perimeter smoothly so Fellhollow's low coast (-7500..-12600)
            // never hits an artificial raised -4200 ocean wall!
            var filled = FillHmapGaps(maxGrid, GridW, GridH, maxPasses: 220);
            filled = DespikeHmap(filled, GridW, GridH, 1600f);
            WriteHmapBinary(ashenfallBinPath, GridW, GridH, MinX, MinY, MaxX, MaxY, filled, -7500f);
            ashenfallOk = true;
        }

        bool dowdunOk = false;
        // Anchor Dowdun Underground's 3 real landmark basins cleanly (preserving flat lake & platform floors)
        var dowdunAnchors = new (double X, double Y, float Z, int RadiusCells)[] {
            (221017, 39844, -18124f, 10), // Underground: Lake (flat water basin)
            (224777, 33727, -17233f, 5),  // Underground: Demon Gate (flat circular platform)
            (215689, 46771, -12430f, 5),  // Underground: Crypt (upper stone floor)
        };
        foreach (var anc in dowdunAnchors)
        {
            int cx = (int)Math.Round(((anc.X - DMinX) / DSpanX) * (DGridW - 1));
            int cy = (int)Math.Round(((anc.Y - DMinY) / DSpanY) * (DGridH - 1));
            for (int dy = -anc.RadiusCells; dy <= anc.RadiusCells; dy++)
            {
                for (int dx = -anc.RadiusCells; dx <= anc.RadiusCells; dx++)
                {
                    if (dx * dx + dy * dy > anc.RadiusCells * anc.RadiusCells) continue;
                    int ax = cx + dx, ay = cy + dy;
                    if (ax < 0 || ax >= DGridW || ay < 0 || ay >= DGridH) continue;
                    int ai = ay * DGridW + ax;
                    if (float.IsNegativeInfinity(dowdunGrid[ai]) || (anc.Z < -17000f && dowdunGrid[ai] > anc.Z + 1200f))
                    {
                        dowdunGrid[ai] = anc.Z;
                    }
                }
            }
        }
        if (dowdunSamples > 0 || dowdunAnchors.Length > 0)
        {
            var filledD = FillHmapGaps(dowdunGrid, DGridW, DGridH, maxPasses: 160);
            filledD = DespikeHmap(filledD, DGridW, DGridH, 700f);
            filledD = DespikeHmap(filledD, DGridW, DGridH, 500f);
            WriteHmapBinary(dowdunBinPath, DGridW, DGridH, DMinX, DMinY, DMaxX, DMaxY, filledD, -16500f);
            dowdunOk = true;
        }

        return (ashenfallOk, dowdunOk);
    }

    private static int RunExportLevelHeightmap(DefaultFileProvider provider, string outDir, CliOptions opts)
    {
        int gridW = Math.Clamp(opts.GridSize, 65, 513);
        int gridH = gridW;
        double minX = opts.BoundsMinX, minY = opts.BoundsMinY, maxX = opts.BoundsMaxX, maxY = opts.BoundsMaxY;
        float minZ = opts.MinZ, maxZ = opts.MaxZ;
        var origin = new CUE4Parse.UE4.Objects.Core.Math.FVector(opts.OriginX, opts.OriginY, opts.OriginZ);

        // Locate target .umap in mounted mod archives
        string levelFilter = (opts.LevelPath ?? "").Replace("/Game/", "", StringComparison.OrdinalIgnoreCase).TrimStart('/');
        var umaps = provider.Files.Values
            .Where(f => f.Path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase) &&
                        (string.IsNullOrWhiteSpace(levelFilter)
                            ? !f.Path.Contains("Maps/World/L_World", StringComparison.OrdinalIgnoreCase)
                            : f.Path.Contains(levelFilter, StringComparison.OrdinalIgnoreCase)))
            .ToList();

        var grid = new float[gridW * gridH];
        Array.Fill(grid, float.NegativeInfinity);
        int landscapeHits = 0;
        int meshHits = 0;
        var meshCache = new Dictionary<string, UStaticMesh?>(StringComparer.OrdinalIgnoreCase);

        foreach (var uf in umaps)
        {
            try
            {
                var pkg = provider.LoadPackage(uf);
                var exports = pkg.GetExports().ToList();

                // 1. Check any ULandscapeComponents first
                foreach (var proxy in exports.OfType<ALandscapeProxy>())
                {
                    var rootIdx = proxy.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("RootComponent");
                    var rootComp = rootIdx?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                    foreach (var compIdx in proxy.LandscapeComponents)
                    {
                        var comp = compIdx?.Load<ULandscapeComponent>();
                        if (comp is null) continue;
                        var htex = comp.GetHeightmap();
                        if (htex is null || htex.Format != EPixelFormat.PF_B8G8R8A8) continue;
                        var bulk = htex.GetMip(0)?.BulkData?.Data;
                        if (bulk is null || bulk.Length < 4) continue;

                        var worldTf = comp.GetAbsoluteTransform();
                        if (comp.GetAttachParent() is null && rootComp is not null)
                            worldTf = comp.GetRelativeTransform() * rootComp.GetRelativeTransform();

                        int texW = htex.PlatformData.SizeX, texH = htex.PlatformData.SizeY;
                        int subVerts = comp.SubsectionSizeQuads + 1;
                        int compVerts = comp.ComponentSizeQuads + 1;
                        int offX = (int)Math.Round(texW * comp.HeightmapScaleBias.Z);
                        int offY = (int)Math.Round(texH * comp.HeightmapScaleBias.W);
                        int step = Math.Max(1, compVerts / 48);
                        for (int ly = 0; ly < compVerts; ly += step)
                        {
                            int subNumY = ly <= 0 ? 0 : (ly - 1) / (subVerts - 1);
                            int subY = ly <= 0 ? 0 : (ly - 1) % (subVerts - 1) + 1;
                            int ty = offY + subNumY * subVerts + subY;
                            if (ty < 0 || ty >= texH) continue;
                            for (int lx = 0; lx < compVerts; lx += step)
                            {
                                int subNumX = lx <= 0 ? 0 : (lx - 1) / (subVerts - 1);
                                int subX = lx <= 0 ? 0 : (lx - 1) % (subVerts - 1) + 1;
                                int tx = offX + subNumX * subVerts + subX;
                                if (tx < 0 || tx >= texW) continue;
                                int byteOff = (ty * texW + tx) * 4;
                                if (byteOff + 3 >= bulk.Length) continue;
                                int rawH = (bulk[byteOff + 2] << 8) | bulk[byteOff + 1];
                                if (rawH <= 4) continue;
                                float localZ = (rawH - 32768f) * (1.0f / 128.0f);
                                var wp = worldTf.TransformPosition(new CUE4Parse.UE4.Objects.Core.Math.FVector(lx, ly, localZ));
                                float wx = wp.X + origin.X, wy = wp.Y + origin.Y, wz = wp.Z + origin.Z;
                                if (wz < minZ || wz > maxZ) continue;
                                int gx = (int)Math.Round(((wx - minX) / (maxX - minX)) * (gridW - 1));
                                int gy = (int)Math.Round(((wy - minY) / (maxY - minY)) * (gridH - 1));
                                if (gx < 0 || gx >= gridW || gy < 0 || gy >= gridH) continue;
                                int gi = gy * gridW + gx;
                                if (wz > grid[gi]) { grid[gi] = wz; landscapeHits++; }
                            }
                        }
                    }
                }

                // 2. Rasterize StaticMeshComponent terrain geometry (e.g., SM_Valley, SM_Inlet, SM_Arena, SM_ShoreWall)
                foreach (var sc in exports.OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                {
                    try
                    {
                        var smIdx = sc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                        var smName = smIdx?.Name ?? "";
                        if (string.IsNullOrWhiteSpace(smName) || IsNonTerrainMeshName(smName)) continue;

                        if (!meshCache.TryGetValue(smName, out var sm))
                        {
                            sm = smIdx?.Load<UStaticMesh>();
                            meshCache[smName] = sm;
                        }
                        if (sm is null) continue;

                        var tf = sc.GetAbsoluteTransform();
                        meshHits += RasterizeStaticMeshIntoGrid(
                            sm, tf, origin,
                            grid, gridW, gridH, minX, minY, maxX, maxY,
                            minZ, Math.Min(maxZ, 8500f), preferLowest: false
                        );
                    }
                    catch { }
                }
            }
            catch { }
        }

        if (landscapeHits == 0 && meshHits == 0)
        {
            Console.Error.WriteLine("No terrain geometry found in level.");
            return 2;
        }

        // Compute natural sea/rim floor from 10th percentile of sampled heights so perimeter never drops abruptly
        var sampled = grid.Where(v => !float.IsNegativeInfinity(v)).OrderBy(v => v).ToArray();
        float floorFallback = sampled.Length > 0 ? sampled[Math.Max(0, sampled.Length / 10)] : minZ;
        var filled = FillHmapGaps(grid, gridW, gridH, maxPasses: 48);
        filled = DespikeHmap(filled, gridW, gridH, 1200f);
        filled = DespikeHmap(filled, gridW, gridH, 900f);

        string outBinPath = opts.Output!.EndsWith(".bin", StringComparison.OrdinalIgnoreCase)
            ? Path.GetFullPath(opts.Output!)
            : Path.Combine(outDir, "level_heightmap.bin");
        WriteHmapBinary(outBinPath, gridW, gridH, minX, minY, maxX, maxY, filled, floorFallback);
        EmitProgress("done", $"Extracted level heightmap ({gridW}x{gridH}, landscapeHits={landscapeHits}, meshHits={meshHits}, range=[{sampled.First():F0}, {sampled.Last():F0}] cm).", 100, 100);
        return 0;
    }

    private static int ExportPersistenceIdMap(DefaultFileProvider provider, string outJsonPath)
    {
        var byPersistenceId = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        var byStem = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var byBpClass = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        var candidates = provider.Files.Values
            .Where(f => f.Path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) &&
                        (f.Path.Contains("BaseBuilding", StringComparison.OrdinalIgnoreCase) ||
                         f.Path.Contains("BUILDPIECE_", StringComparison.OrdinalIgnoreCase) ||
                         f.Path.Contains("/Building", StringComparison.OrdinalIgnoreCase)))
            .ToList();

        foreach (var file in candidates)
        {
            try
            {
                var pkg = provider.LoadPackage(file);
                var exports = pkg.GetExports().ToList();
                var daObj = exports.FirstOrDefault(e => e.ExportType.Equals("BuildingPieceData", StringComparison.OrdinalIgnoreCase));
                if (daObj is null) continue;
                var j = JObject.Parse(JsonConvert.SerializeObject(daObj));
                var props = j["Properties"] as JObject;
                var pid = (string?)props?["PersistenceID"];
                if (string.IsNullOrWhiteSpace(pid)) continue;

                var stem = daObj.Name;
                var uePath = PackagePathToUePath(file.Path);
                var buildable = (string?)props?["BuildableActor"]?["AssetPathName"]
                             ?? (string?)props?["BuildableActor"]?["ObjectPath"] ?? "";
                var bpStem = ExtractStemFromObjectPath(buildable);
                var displayName = (string?)props?["DisplayName"]?["LocalizedString"]
                               ?? (string?)props?["DisplayName"]?["SourceString"]
                               ?? HumanizeStem(stem);

                byPersistenceId[pid] = new Dictionary<string, string>
                {
                    ["persistence_id"] = pid,
                    ["stem"] = stem,
                    ["display_name"] = displayName,
                    ["piece_data_name"] = $"BuildingPieceData {uePath}",
                    ["buildable_actor"] = buildable,
                    ["bp_class"] = string.IsNullOrWhiteSpace(bpStem) ? "" : (bpStem.EndsWith("_C") ? bpStem : bpStem + "_C"),
                };
                byStem[stem] = pid;
                if (!string.IsNullOrWhiteSpace(bpStem))
                {
                    byBpClass[bpStem] = pid;
                    byBpClass[bpStem.EndsWith("_C") ? bpStem : bpStem + "_C"] = pid;
                }
            }
            catch { }
        }

        var payload = new Dictionary<string, object>
        {
            ["schema"] = "RSDWBaseBuilder.PersistenceMap.v1",
            ["count"] = byPersistenceId.Count,
            ["byPersistenceId"] = byPersistenceId,
            ["byStem"] = byStem,
            ["byBpClass"] = byBpClass,
        };
        File.WriteAllText(outJsonPath, JsonConvert.SerializeObject(payload, Formatting.Indented));
        return byPersistenceId.Count;
    }

    private static void PrintHelp()
    {
        Console.WriteLine("RsdwModExtractor --input <dir> --out <dir> [--usmap <file>] [--game-paks <dir>] [--dep-paks <dir>] [--kit-name <name>] [--kit-id <id>] [--include-vanilla] [--include-loose-meshes] [--export-world-map] [--map-tex <uePath=outName>]");
    }

    private sealed class BpRecord
    {
        public string PackagePath { get; init; } = "";
        public string BpName { get; init; } = "";
        public string ClassPath { get; init; } = "";
        public string ClassName { get; init; } = "";
        public string StaticMeshObjectPath { get; init; } = "";
        public string StaticMeshStem { get; init; } = "";
        public string[] OverrideMaterialPaths { get; init; } = [];
        public Dictionary<string, object?>? SnapData { get; init; }
    }

    private sealed class DaRecord
    {
        public string Stem { get; init; } = "";
        public string DisplayName { get; init; } = "";
        public string UeAssetPath { get; init; } = "";
        public string BuildableActorPath { get; init; } = "";
        public string BuildableBpStem { get; init; } = "";
        public string DisplayIconObjectPath { get; init; } = "";
        public string DirectMeshObjectPath { get; init; } = "";
        public int PieceDataIndex { get; init; }
        public int DefaultStability { get; init; } = 3000;
        public string PersistenceId { get; init; } = "";
    }

    private sealed class ItemRecord
    {
        public string Stem { get; init; } = "";
        public string DisplayName { get; init; } = "";
        public string UeAssetPath { get; init; } = "";
        public string MeshObjectPath { get; init; } = "";
        public string MeshStem { get; init; } = "";
        public string IconObjectPath { get; init; } = "";
    }

    private sealed class GroundTileTex
    {
        public string Name = "";
        public string Slot = "primary";
        public int Size = 128;
        public byte[] Rgb = Array.Empty<byte>();
        public float AvgR = 128f, AvgG = 128f, AvgB = 128f;
    }

    private static string DetectZoneBiomeProfile(string? zoneHint, IEnumerable<string> matNames, IEnumerable<string> layerNames, double centerX, double centerY, float maxZ)
    {
        var hint = (zoneHint ?? "").ToLowerInvariant();
        if (maxZ <= -8000f || hint.Contains("dowdun-ug") || hint.Contains("underground") || hint.Contains("crypt") || hint.Contains("cavern"))
            return "underground";
        var all = string.Join(" ", new[] { hint }.Concat(matNames).Concat(layerNames)).ToLowerInvariant();
        if (all.Contains("umbralsands") || all.Contains("umbral_sands") || all.Contains("umbral sands") ||
            all.Contains("alcarrid") || all.Contains("uzzer") || all.Contains("manafem") || all.Contains("burning-spire") || all.Contains("burning spire") ||
            all.Contains("desert") || all.Contains("dune") || all.Contains("oasis") || all.Contains("sand") || all.Contains("amber-strand") ||
            all.Contains("amber strand") || all.Contains("beach") || all.Contains("arid") || all.Contains("canyon"))
            return "desert";
        if (all.Contains("fellhollow") || all.Contains("swamp") || all.Contains("blight") || all.Contains("marsh") || all.Contains("bog") || all.Contains("wetland") || all.Contains("mire"))
            return "swamp";
        if (all.Contains("scornedwilderness") || all.Contains("ember") || all.Contains("dragon") || all.Contains("bleak") || all.Contains("scorned") || all.Contains("hopes-fall") ||
            all.Contains("hope's fall") || all.Contains("ash") || all.Contains("volcan") || all.Contains("lava") || all.Contains("scorch"))
            return "ash";
        if (all.Contains("snow") || all.Contains("glacier") || all.Contains("tundra") || all.Contains("frost") || all.Contains("winter"))
            return "snow";
        if (all.Contains("dowdunreach") || all.Contains("highland") || all.Contains("fractured") || all.Contains("coalridge") || all.Contains("silverthorn") ||
            all.Contains("stormtouched") || all.Contains("mountain") || all.Contains("cliff") || all.Contains("crag"))
            return "highland";
        // Geographic fallback for Ashenfall's eastern desert quadrant (Alcarrid / Manafem / Uzzer / Burning Spire)
        if (centerX >= 210000 && centerY >= 80000 && maxZ > -8000f)
            return "desert";
        return "woodland";
    }

    private static string ClassifyGroundTextureSlot(string text)
    {
        var s = (text ?? "").ToLowerInvariant();
        if (s.Contains("sand") || s.Contains("dune") || s.Contains("desert") || s.Contains("beach")) return "sand";
        if (s.Contains("snow") || s.Contains("ice") || s.Contains("frost")) return "snow";
        if (s.Contains("ash") || s.Contains("char") || s.Contains("lava") || s.Contains("scorch") || s.Contains("basalt")) return "ash";
        if (s.Contains("mud") || s.Contains("swamp") || s.Contains("marsh") || s.Contains("bog") || s.Contains("peat")) return "swamp";
        if (s.Contains("cobble") || s.Contains("brick") || s.Contains("pave") || s.Contains("flagstone")) return "cobble";
        if (s.Contains("dirt") || s.Contains("soil") || s.Contains("earth") || s.Contains("path") || s.Contains("road") || s.Contains("trail") || s.Contains("gravel")) return "dirt";
        if (s.Contains("rock") || s.Contains("cliff") || s.Contains("stone") || s.Contains("slate") || s.Contains("sandstone") || s.Contains("crag")) return "rock";
        if (s.Contains("grass") || s.Contains("moss") || s.Contains("turf") || s.Contains("meadow") || s.Contains("clover") || s.Contains("forest")) return "grass";
        return "primary";
    }

    private static bool IsLikelyDiffuseGroundTextureName(string nameOrPath)
    {
        var s = (nameOrPath ?? "").ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(s)) return false;
        // Exclude normal, ORM, mask, roughness, height, emissive, UI, splat, noise, icon textures
        if (s.EndsWith("_n") || s.Contains("_n.") || s.Contains("_normal") || s.Contains("normalmap") ||
            s.EndsWith("_orm") || s.Contains("_orm.") || s.EndsWith("_arm") || s.Contains("_arm.") ||
            s.EndsWith("_m") || s.Contains("_mask") || s.EndsWith("_r") || s.Contains("_rough") ||
            s.EndsWith("_h") || s.Contains("_height") || s.Contains("_disp") || s.Contains("_ao") ||
            s.Contains("weightmap") || s.Contains("heightmap") || s.Contains("splat") ||
            s.Contains("noise") || s.Contains("cloud") || s.Contains("vfx") || s.Contains("icon") ||
            s.Contains("ui_") || s.Contains("lut") || s.Contains("decal") || s.Contains("water") ||
            s.Contains("foliage") || s.Contains("leaf") || s.Contains("leaves") || s.Contains("bark") ||
            s.Contains("tree") || s.Contains("bush") || s.Contains("sky"))
            return false;
        return s.Contains("_d") || s.Contains("_bc") || s.Contains("_albedo") || s.Contains("_diff") ||
               s.Contains("_basecolor") || s.Contains("_color") || s.Contains("_col") ||
               s.Contains("albedo") || s.Contains("diffuse") || s.Contains("basecolor") ||
               s.Contains("sand") || s.Contains("grass") || s.Contains("dirt") || s.Contains("rock") ||
               s.Contains("mud") || s.Contains("ash") || s.Contains("snow") || s.Contains("soil") || s.Contains("gravel");
    }

    private static GroundTileTex? DecodeGroundTileTexture(UTexture2D tex, string slot, ExportOptions texDecodeOpts)
    {
        try
        {
            var decoded = tex.Decode(texDecodeOpts);
            if (decoded is null || decoded.Data is null || decoded.Width < 16 || decoded.Height < 16) return null;
            int sw = decoded.Width, sh = decoded.Height;
            bool isBgra = decoded.PixelFormat == EPixelFormat.PF_B8G8R8A8;
            int outSize = 128;
            var rgb = new byte[outSize * outSize * 3];
            double sumR = 0, sumG = 0, sumB = 0;
            for (int y = 0; y < outSize; y++)
            {
                int sy = Math.Clamp((int)((y + 0.5) * sh / outSize), 0, sh - 1);
                for (int x = 0; x < outSize; x++)
                {
                    int sx = Math.Clamp((int)((x + 0.5) * sw / outSize), 0, sw - 1);
                    int srcOff = (sy * sw + sx) * 4;
                    if (srcOff + 3 >= decoded.Data.Length) continue;
                    byte r = isBgra ? decoded.Data[srcOff + 2] : decoded.Data[srcOff];
                    byte g = decoded.Data[srcOff + 1];
                    byte b = isBgra ? decoded.Data[srcOff] : decoded.Data[srcOff + 2];
                    int dst = (y * outSize + x) * 3;
                    rgb[dst] = r;
                    rgb[dst + 1] = g;
                    rgb[dst + 2] = b;
                    sumR += r; sumG += g; sumB += b;
                }
            }
            double n = outSize * outSize;
            float avgR = (float)(sumR / n), avgG = (float)(sumG / n), avgB = (float)(sumB / n);
            // Reject blank/black or normal-map-blue textures (B dominates strongly while R/G are ~128)
            if (avgR + avgG + avgB < 24f) return null;
            if (avgB > 185f && MathF.Abs(avgR - 128f) < 30f && MathF.Abs(avgG - 128f) < 30f) return null;
            return new GroundTileTex
            {
                Name = tex.Name ?? "",
                Slot = slot,
                Size = outSize,
                Rgb = rgb,
                AvgR = MathF.Max(18f, avgR),
                AvgG = MathF.Max(18f, avgG),
                AvgB = MathF.Max(18f, avgB),
            };
        }
        catch { return null; }
    }

    private static void CollectMaterialGroundTextures(
        UMaterialInterface? mat,
        Dictionary<string, GroundTileTex> groundTilesBySlot,
        HashSet<string> seenMaterialNames,
        ExportOptions texDecodeOpts)
    {
        var cur = mat;
        int depth = 0;
        while (cur is not null && depth < 6)
        {
            depth++;
            var mName = cur.Name ?? "";
            if (!string.IsNullOrWhiteSpace(mName)) seenMaterialNames.Add(mName);
            if (cur is UMaterialInstanceConstant mic)
            {
                foreach (var tp in mic.TextureParameterValues)
                {
                    try
                    {
                        var pName = tp.Name ?? "";
                        var tIdx = tp.ParameterValue;
                        var tName = tIdx?.Name ?? "";
                        var tPath = tIdx?.ResolvedObject?.GetPathName() ?? tName;
                        var combined = $"{pName} {tName} {tPath}";
                        if (!IsLikelyDiffuseGroundTextureName(combined)) continue;
                        var slot = ClassifyGroundTextureSlot(combined);
                        if (groundTilesBySlot.ContainsKey(slot)) continue;
                        var uTex = tIdx?.Load<UTexture2D>();
                        if (uTex is null) continue;
                        var tile = DecodeGroundTileTexture(uTex, slot, texDecodeOpts);
                        if (tile is not null) groundTilesBySlot[slot] = tile;
                    }
                    catch { }
                }
                cur = mic.Parent?.Load<UMaterialInterface>();
            }
            else if (cur is UMaterialInstance mi)
            {
                cur = mi.Parent?.Load<UMaterialInterface>();
            }
            else
            {
                break;
            }
        }
    }

    private static void DiscoverPackLandscapeTextures(
        DefaultFileProvider provider,
        string biome,
        Dictionary<string, GroundTileTex> groundTilesBySlot,
        ExportOptions texDecodeOpts)
    {
        // Desired ground slots for this biome so every region gets genuine game ground diffuse textures!
        string[] neededSlots = biome switch
        {
            "desert" => new[] { "sand", "dirt", "rock", "grass" },
            "swamp" => new[] { "swamp", "dirt", "grass", "rock" },
            "ash" => new[] { "ash", "rock", "dirt" },
            "snow" => new[] { "snow", "rock", "dirt" },
            "highland" => new[] { "rock", "grass", "dirt" },
            "underground" => new[] { "rock", "dirt" },
            _ => new[] { "grass", "dirt", "rock" },
        };

        var missing = neededSlots.Where(s => !groundTilesBySlot.ContainsKey(s)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (missing.Count == 0) return;

        // Scan pak file paths for real Landscape / Terrain / Environment ground diffuse textures
        var candidates = provider.Files.Values
            .Where(f =>
                f.Path.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) &&
                (f.Path.Contains("Landscape", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("Terrain", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("Ground", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("Biome", StringComparison.OrdinalIgnoreCase)) &&
                (f.Path.Contains("/T_", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("_BC.", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("_D.", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("_Albedo", StringComparison.OrdinalIgnoreCase) ||
                 f.Path.Contains("_BaseColor", StringComparison.OrdinalIgnoreCase)))
            .Where(f => IsLikelyDiffuseGroundTextureName(f.Path))
            .OrderByDescending(f =>
            {
                var p = f.Path.ToLowerInvariant();
                int score = 0;
                if (p.Contains("landscape")) score += 40;
                if (p.Contains("terrain")) score += 30;
                if (p.Contains("_bc.") || p.Contains("_basecolor") || p.Contains("_albedo") || p.Contains("_d.")) score += 25;
                if (biome == "desert" && (p.Contains("sand") || p.Contains("desert") || p.Contains("dune") || p.Contains("alcarrid"))) score += 35;
                if (biome == "swamp" && (p.Contains("swamp") || p.Contains("mud") || p.Contains("bog"))) score += 35;
                if (biome == "ash" && (p.Contains("ash") || p.Contains("volcan") || p.Contains("ember") || p.Contains("char"))) score += 35;
                return score;
            })
            .Take(80)
            .ToList();

        foreach (var f in candidates)
        {
            if (missing.Count == 0) break;
            var slot = ClassifyGroundTextureSlot(f.Path);
            if (!missing.Contains(slot)) continue;
            try
            {
                var pkg = provider.LoadPackage(f);
                var uTex = pkg.GetExports().OfType<UTexture2D>().FirstOrDefault();
                if (uTex is null) continue;
                var tile = DecodeGroundTileTexture(uTex, slot, texDecodeOpts);
                if (tile is not null)
                {
                    groundTilesBySlot[slot] = tile;
                    missing.Remove(slot);
                }
            }
            catch { }
        }
    }

    private static (bool Skip, byte R, byte G, byte B, float WeightMul) ClassifyLandscapeLayerColor(string layerName, string biome = "woodland")
    {
        var n = (layerName ?? "").ToLowerInvariant();
        // Skip UE5 landscape shader/visibility mask channels that are NOT ground color layers
        if (n.Contains("visibility") || n.Contains("param_level") || n.Contains("param_noise") || n == "tier1_layerinfo")
            return (true, 0, 0, 0, 0f);

        // Explicit surface overrides (when a layer explicitly names sand, snow, cobble, ash, etc.)
        if (n.Contains("cobble") || n.Contains("pave") || n.Contains("brick") || n.Contains("flagstone") || n.Contains("tile"))
            return (false, 138, 128, 114, 3.4f);
        if (n.Contains("sand") || n.Contains("beach") || n.Contains("dune") || n.Contains("desert"))
            return (false, 212, 184, 130, 2.2f);
        if (n.Contains("snow") || n.Contains("ice") || n.Contains("frost"))
            return (false, 220, 228, 236, 2.0f);
        if (n.Contains("ash") || n.Contains("burn") || n.Contains("char") || n.Contains("lava") || n.Contains("scorch"))
            return (false, 78, 72, 68, 1.5f);

        // Biome-aware mapping for Dragonwilds' generic shared layer slots (Biome_A, SubBiome_A/B/C, Tier2, Param_FeatureA/B)!
        if (biome == "desert")
        {
            if (n.Contains("featurea") || n.Contains("no_grass") || n.Contains("no_foliage") ||
                n.Contains("road") || n.Contains("path") || n.Contains("trail") || n.Contains("track") || n.Contains("gravel"))
                return (false, 174, 138, 92, 3.2f); // packed sandstone trail
            if (n.Contains("featureb") || n.Contains("oasis") || n.Contains("grass") || n.Contains("lush"))
                return (false, 126, 136, 78, 1.8f); // oasis palm grass fringe
            if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone") || n.Contains("mountain"))
                return (false, 162, 124, 86, 1.8f); // warm red-gold desert sandstone
            if (n.Contains("dirt") || n.Contains("soil") || n.Contains("earth") || n.Contains("clay"))
                return (false, 184, 148, 102, 2.4f);
            if (n.Contains("subbiome_c"))
                return (false, 186, 152, 104, 1.8f); // wind-scoured gravel/sand
            if (n.Contains("subbiome_b"))
                return (false, 196, 168, 118, 1.4f); // warm dune crest sand
            // Biome_A / SubBiome_A / default desert floor -> rich golden sand!
            return (false, 214, 186, 132, 0.9f);
        }
        if (biome == "swamp")
        {
            if (n.Contains("featurea") || n.Contains("no_grass") || n.Contains("road") || n.Contains("path") || n.Contains("trail"))
                return (false, 84, 72, 54, 3.2f);
            if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone"))
                return (false, 88, 86, 78, 1.6f);
            if (n.Contains("dirt") || n.Contains("mud") || n.Contains("peat") || n.Contains("bog"))
                return (false, 74, 64, 48, 2.4f);
            if (n.Contains("subbiome_c"))
                return (false, 70, 68, 46, 1.8f);
            return (false, 68, 84, 50, 0.9f);
        }
        if (biome == "ash")
        {
            if (n.Contains("featurea") || n.Contains("no_grass") || n.Contains("road") || n.Contains("path") || n.Contains("trail"))
                return (false, 98, 80, 66, 3.2f);
            if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone"))
                return (false, 74, 70, 68, 1.6f);
            if (n.Contains("subbiome_b") || n.Contains("subbiome_c"))
                return (false, 94, 76, 62, 1.4f);
            return (false, 84, 78, 72, 0.9f);
        }
        if (biome == "snow")
        {
            if (n.Contains("featurea") || n.Contains("road") || n.Contains("path") || n.Contains("trail"))
                return (false, 146, 142, 134, 3.0f);
            if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone"))
                return (false, 118, 122, 128, 1.6f);
            return (false, 214, 222, 230, 0.9f);
        }
        if (biome == "highland")
        {
            if (n.Contains("featurea") || n.Contains("no_grass") || n.Contains("road") || n.Contains("path") || n.Contains("trail"))
                return (false, 118, 98, 76, 3.4f);
            if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone"))
                return (false, 112, 108, 102, 1.7f);
            if (n.Contains("subbiome_c"))
                return (false, 106, 94, 72, 1.8f);
            return (false, 92, 112, 64, 0.9f);
        }
        if (biome == "underground")
        {
            if (n.Contains("featurea") || n.Contains("road") || n.Contains("path"))
                return (false, 98, 92, 86, 3.0f);
            return (false, 86, 84, 92, 1.0f);
        }

        // Default woodland palette (Temple Woods, Bramblemead Valley, etc.)
        if (n.Contains("featurea") || n.Contains("no_grass") || n.Contains("no_foliage") ||
            n.Contains("road") || n.Contains("path") || n.Contains("trail") || n.Contains("track") || n.Contains("gravel"))
            return (false, 118, 94, 66, 3.6f);
        if (n.Contains("dirt") || n.Contains("soil") || n.Contains("earth") || n.Contains("mud") || n.Contains("clay") || n.Contains("brown") || n.Contains("ground"))
            return (false, 108, 86, 62, 3.0f);
        if (n.Contains("tier2") || n.Contains("rock") || n.Contains("cliff") || n.Contains("stone") || n.Contains("slate") || n.Contains("mountain") || n.Contains("pebble") || n.Contains("scree"))
            return (false, 104, 98, 86, 1.4f);
        if (n.Contains("wetland") || n.Contains("swamp") || n.Contains("marsh") || n.Contains("peat") || n.Contains("blight") || n.Contains("bog"))
            return (false, 64, 80, 50, 1.0f);
        if (n.Contains("subbiome_c") || n.Contains("forest") || n.Contains("needle") || n.Contains("leaf") || n.Contains("litter") || n.Contains("bark") || n.Contains("mulch"))
            return (false, 96, 84, 56, 2.2f);
        if (n.Contains("subbiome_b") || n.Contains("moss") || n.Contains("clover") || n.Contains("meadow") || n.Contains("fern"))
            return (false, 74, 110, 52, 0.9f);
        if (n.Contains("woodland") || n.Contains("biome_a") || n.Contains("subbiome_a") || n.Contains("grass") || n.Contains("lawn") || n.Contains("field") || n.Contains("turf") || n.Contains("lush"))
            return (false, 68, 104, 48, 0.45f);
        return (false, 70, 102, 50, 0.8f);
    }

    private static string ClassifyZoneMeshCategory(string meshPath, string meshName)
    {
        var s = $"{meshPath} {meshName}".ToLowerInvariant();
        if (s.Contains("tree") || s.Contains("pine") || s.Contains("oak") || s.Contains("birch") || s.Contains("willow") ||
            s.Contains("bush") || s.Contains("shrub") || s.Contains("fern") || s.Contains("foliage") || s.Contains("hedge") ||
            s.Contains("sapling") || s.Contains("branch") || s.Contains("canopy") || s.Contains("ivy") || s.Contains("vine"))
            return "trees";
        if (s.Contains("road") || s.Contains("path") || s.Contains("cobble") || s.Contains("paving") || s.Contains("bridge"))
            return "roads";
        if (s.Contains("tent") || s.Contains("ruin") || s.Contains("wall") || s.Contains("tower") || s.Contains("arch") ||
            s.Contains("house") || s.Contains("hut") || s.Contains("roof") || s.Contains("door") || s.Contains("gate") ||
            s.Contains("pillar") || s.Contains("column") || s.Contains("stair") || s.Contains("temple") || s.Contains("fort") ||
            s.Contains("castle") || s.Contains("camp") || s.Contains("shrine") || s.Contains("statue") || s.Contains("fence"))
            return "buildings";
        return "scenery";
    }

    private static bool ShouldSkipZoneMesh(string meshPath, string meshName)
    {
        var s = $"{meshPath} {meshName}".ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(meshName)) return true;
        if (s.Contains("hlod") || s.Contains("collision") || s.Contains("blocker") || s.Contains("trigger") ||
            s.Contains("volume") || s.Contains("navmesh") || s.Contains("bounds") || s.Contains("proxy") ||
            s.Contains("decal") || s.Contains("fog") || s.Contains("sky") || s.Contains("cloud") ||
            s.Contains("debug") || s.Contains("arrow") || s.Contains("sphere_helper") || s.Contains("editorcube") ||
            s.Contains("/engine/basicshapes/") || s.Contains("/engine/editor"))
            return true;
        // Skip tiny dense ground-grass/wildflower cards so we keep 60 FPS while showing real trees, bushes, rocks, tents, ruins & props!
        if ((s.Contains("grass") || s.Contains("clover") || s.Contains("weed") || s.Contains("pebble") ||
             s.Contains("dandelion") || s.Contains("lily") || s.Contains("flower") || s.Contains("daisy") ||
             s.Contains("nettle") || s.Contains("buttercup") || s.Contains("poppy") || s.Contains("petal") ||
             s.Contains("leaf_pile") || s.Contains("twigs") || s.Contains("twig_") || s.Contains("mushroom_small")) &&
            !s.Contains("bush") && !s.Contains("shrub") && !s.Contains("tree"))
            return true;
        return false;
    }

    private static void WriteRgbPng(string path, int width, int height, byte[] rgb)
    {
        using var fs = File.Create(path);
        // PNG Signature
        fs.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });

        static uint Crc32(byte[] type, byte[] data)
        {
            uint crc = 0xFFFFFFFFu;
            void Update(ReadOnlySpan<byte> span)
            {
                foreach (byte b in span)
                {
                    crc ^= b;
                    for (int k = 0; k < 8; k++)
                        crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
                }
            }
            Update(type);
            Update(data);
            return crc ^ 0xFFFFFFFFu;
        }

        static void WriteBE32(Stream s, uint v)
        {
            s.WriteByte((byte)(v >> 24));
            s.WriteByte((byte)(v >> 16));
            s.WriteByte((byte)(v >> 8));
            s.WriteByte((byte)(v & 0xFF));
        }

        void WriteChunk(string typeStr, byte[] data)
        {
            var type = System.Text.Encoding.ASCII.GetBytes(typeStr);
            WriteBE32(fs, (uint)data.Length);
            fs.Write(type);
            fs.Write(data);
            WriteBE32(fs, Crc32(type, data));
        }

        // IHDR
        var ihdr = new byte[13];
        ihdr[0] = (byte)(width >> 24); ihdr[1] = (byte)(width >> 16); ihdr[2] = (byte)(width >> 8); ihdr[3] = (byte)width;
        ihdr[4] = (byte)(height >> 24); ihdr[5] = (byte)(height >> 16); ihdr[6] = (byte)(height >> 8); ihdr[7] = (byte)height;
        ihdr[8] = 8; // bit depth
        ihdr[9] = 2; // RGB
        WriteChunk("IHDR", ihdr);

        // IDAT (zlib compressed scanlines with filter byte 0)
        using var rawMs = new MemoryStream(height * (1 + width * 3));
        for (int y = 0; y < height; y++)
        {
            rawMs.WriteByte(0);
            rawMs.Write(rgb, y * width * 3, width * 3);
        }
        using var zMs = new MemoryStream();
        using (var zs = new ZLibStream(zMs, CompressionLevel.Fastest, leaveOpen: true))
        {
            rawMs.Position = 0;
            rawMs.CopyTo(zs);
        }
        WriteChunk("IDAT", zMs.ToArray());
        WriteChunk("IEND", Array.Empty<byte>());
    }

    private sealed class ZoneInstanceRec
    {
        public string MeshKey = "";
        public float X, Y, Z;
        public float Pitch, Yaw, Roll;
        public float Sx, Sy, Sz;
    }

    private sealed class ZoneNpcRec
    {
        public string Name = "";
        public string Kind = "npc";
        public string ClassName = "";
        public float X, Y, Z;
        public float Yaw;
    }

    private sealed class ZoneResourceRec
    {
        public string Name = "";
        public string Category = "other"; // ore | rune | stone | herb | forage | wood | chest
        public string ClassName = "";
        public float X, Y, Z;
    }

    private sealed class ZoneLightRec
    {
        public string Kind = "point"; // point | spot | rect | fire
        public string Name = "";
        public float X, Y, Z;
        public byte R = 255, G = 212, B = 152;
        public float Intensity = 4f;
        public float RadiusCm = 900f;
    }

    private static (bool IsResource, string Category, string CleanName) ClassifyZoneResourceActor(string className, string actorName)
    {
        var lower = $"{className} {actorName}".ToLowerInvariant();
        if (lower.Contains("landscape") || lower.Contains("hlod") || lower.Contains("staticmeshactor") ||
            lower.Contains("decal") || lower.Contains("audio") || lower.Contains("sound") ||
            lower.Contains("volume") || lower.Contains("trigger") || lower.Contains("camera") ||
            lower.Contains("nav") || lower.Contains("spline") || lower.Contains("reflection") ||
            lower.Contains("fog") || lower.Contains("postprocess") || lower.Contains("buildingpiece") ||
            lower.Contains("buildpiece") || lower.Contains("water") || lower.Contains("npc") ||
            lower.Contains("station") || lower.Contains("garou_ai") || lower.Contains("enemy"))
            return (false, "", "");

        // Must look like a resource node, gatherable, mineable, pickup, chest, lodestone, or resource spawner
        bool looksResourceActor =
            lower.Contains("spawner") || lower.Contains("resource") || lower.Contains("node") ||
            lower.Contains("pickup") || lower.Contains("gather") || lower.Contains("mineable") ||
            lower.Contains("harvest") || lower.Contains("ore") || lower.Contains("vein") ||
            lower.Contains("clay") || lower.Contains("flax") || lower.Contains("berry") ||
            lower.Contains("berries") || lower.Contains("mushroom") || lower.Contains("herb") ||
            lower.Contains("rune") || lower.Contains("essence") || lower.Contains("lodestone") ||
            lower.Contains("chest") || lower.Contains("treasure") || lower.Contains("relic") ||
            lower.Contains("branch") || lower.Contains("twig") || lower.Contains("flint") ||
            lower.Contains("copper") || lower.Contains("tin_") || lower.Contains("iron_") ||
            lower.Contains("silver_") || lower.Contains("gold_") || lower.Contains("coal") ||
            lower.Contains("mithril") || lower.Contains("crystal") || lower.Contains("gem") ||
            lower.Contains("hive") || lower.Contains("honey") || lower.Contains("cabbage") ||
            lower.Contains("onion") || lower.Contains("potato") || lower.Contains("apple") ||
            lower.Contains("journal") || lower.Contains("lore");

        if (!looksResourceActor) return (false, "", "");

        // Exclude creature/AI spawners (those belong in NPCs/Wildlife)
        if (lower.Contains("garou") || lower.Contains("goblin") || lower.Contains("wolf") ||
            lower.Contains("deer") || lower.Contains("stag") || lower.Contains("cow") ||
            lower.Contains("sheep") || lower.Contains("chicken") || lower.Contains("bear") ||
            lower.Contains("boar") || lower.Contains("rat") || lower.Contains("spider") ||
            lower.Contains("skeleton") || lower.Contains("magpie") || lower.Contains("kebbit") ||
            lower.Contains("bird") || lower.Contains("crow") || lower.Contains("fish") ||
            lower.Contains("creature") || lower.Contains("animal") || lower.Contains("enemy") ||
            lower.Contains("encounter") || lower.Contains("aispawn") || lower.Contains("camp_ai"))
            return (false, "", "");

        string cat;
        if (lower.Contains("chest") || lower.Contains("loot") || lower.Contains("treasure") || lower.Contains("relic") || lower.Contains("journal") || lower.Contains("loreitem") || lower.Contains("bp_lore") || lower.Contains("cache"))
            cat = "chest";
        else if (lower.Contains("rune") || lower.Contains("essence") || lower.Contains("lodestone") || lower.Contains("altar") || lower.Contains("obelisk") || lower.Contains("astral"))
            cat = "rune";
        else if (lower.Contains("orenode_stone") || lower.Contains("clay") || lower.Contains("stone") || lower.Contains("rock") || lower.Contains("flint") || lower.Contains("boulder") || lower.Contains("limestone") || lower.Contains("slate"))
            cat = "stone";
        else if (lower.Contains("ore") || lower.Contains("vein") || lower.Contains("copper") || lower.Contains("tin_") || lower.Contains("iron_") ||
            lower.Contains("silver_") || lower.Contains("gold_") || lower.Contains("coal") || lower.Contains("mithril") || lower.Contains("adamant") || lower.Contains("runite") || lower.Contains("gem") || lower.Contains("crystal"))
            cat = "ore";
        else if (lower.Contains("flax") || lower.Contains("herb") || lower.Contains("flower") || lower.Contains("plant") || lower.Contains("reed") || lower.Contains("fiber") || lower.Contains("marrentill") || lower.Contains("guam"))
            cat = "herb";
        else if (lower.Contains("berry") || lower.Contains("berries") || lower.Contains("mushroom") || lower.Contains("fungi") || lower.Contains("cabbage") || lower.Contains("onion") || lower.Contains("potato") || lower.Contains("apple") || lower.Contains("honey") || lower.Contains("hive"))
            cat = "forage";
        else if (lower.Contains("branch") || lower.Contains("twig") || lower.Contains("log") || lower.Contains("wood") || lower.Contains("timber") || lower.Contains("stump") || lower.Contains("bark") || lower.Contains("sapling") || lower.Contains("ash") || lower.Contains("oak"))
            cat = "wood";
        else
            return (false, "", "");

        string rawName = !string.IsNullOrWhiteSpace(className) ? className : actorName;
        rawName = Regex.Replace(rawName, @"^(BP_|SM_|SP_|Spawner_|ResourceNode_|Resource_|Node_|Pickup_|Gatherable_|Mineable_|World_)", "", RegexOptions.IgnoreCase);
        rawName = Regex.Replace(rawName, @"(_C|_v\d+|_\d+)$", "", RegexOptions.IgnoreCase);
        rawName = rawName.Replace('_', ' ').Trim();
        if (string.IsNullOrWhiteSpace(rawName)) rawName = cat;
        return (true, cat, rawName);
    }

    private static bool TryExtractLightParams(CUE4Parse.UE4.Assets.Exports.UObject comp, out string kind, out byte r, out byte g, out byte b, out float intensity, out float radiusCm)
    {
        kind = "";
        r = 255; g = 212; b = 152;
        intensity = 4f;
        radiusCm = 900f;
        var et = comp.ExportType ?? "";
        if (et.Equals("PointLightComponent", StringComparison.OrdinalIgnoreCase)) kind = "point";
        else if (et.Equals("SpotLightComponent", StringComparison.OrdinalIgnoreCase)) kind = "spot";
        else if (et.Equals("RectLightComponent", StringComparison.OrdinalIgnoreCase)) kind = "rect";
        else return false;

        try
        {
            if (comp.TryGetValue(out CUE4Parse.UE4.Objects.Core.Math.FColor fc, "LightColor"))
            {
                r = fc.R; g = fc.G; b = fc.B;
            }
        }
        catch { }
        try
        {
            if (comp.GetOrDefault<bool>("bUseTemperature", false))
            {
                float temp = comp.GetOrDefault<float>("Temperature", 4500f);
                if (temp < 3200f) { r = 255; g = 176; b = 104; }
                else if (temp < 4800f) { r = 255; g = 218; b = 164; }
                else if (temp > 7500f) { r = 186; g = 214; b = 255; }
            }
        }
        catch { }
        float rawInt = comp.GetOrDefault<float>("Intensity", 5000f);
        // Normalize UE5 lumens/candelas/unitless intensity to a clean visual 1.2..9.0 range for Three.js
        intensity = rawInt > 100f ? Math.Clamp(MathF.Log10(rawInt) * 1.4f, 1.5f, 8.5f) : Math.Clamp(rawInt * 0.6f, 1.2f, 8.5f);
        radiusCm = Math.Clamp(comp.GetOrDefault<float>("AttenuationRadius", 1000f), 250f, 3500f);
        return true;
    }

    private static (bool IsNpc, string Kind, string CleanName) ClassifyZoneNpcActor(string className, string actorName)
    {
        var combined = $"{className} {actorName}";
        var lower = combined.ToLowerInvariant();
        // Exclude non-NPC utility/trigger/audio/camera/building actors
        if (lower.Contains("landscape") || lower.Contains("foliage") || lower.Contains("hlod") ||
            lower.Contains("staticmeshactor") || lower.Contains("decal") || lower.Contains("light") ||
            lower.Contains("audio") || lower.Contains("sound") || lower.Contains("volume") ||
            lower.Contains("trigger") || lower.Contains("camera") || lower.Contains("nav") ||
            lower.Contains("spline") || lower.Contains("fx_") || lower.Contains("vfx") ||
            lower.Contains("niagara") || lower.Contains("reflection") || lower.Contains("fog") ||
            lower.Contains("postprocess") || lower.Contains("buildingpiece") || lower.Contains("buildpiece") ||
            lower.Contains("lodestone") || lower.Contains("portal") || lower.Contains("water"))
            return (false, "", "");

        string kind = "";
        if (lower.Contains("spawner") || lower.Contains("spawnpoint") || lower.Contains("encounter") || lower.Contains("camp_ai") || lower.Contains("aispawn"))
        {
            // Skip ground pickup/resource spawners (branches, twigs, flax, ore, berries, mushrooms) — keep NPC & enemy/creature spawners!
            if (lower.Contains("branch") || lower.Contains("twig") || lower.Contains("flax") || lower.Contains("ore") ||
                lower.Contains("berry") || lower.Contains("berries") || lower.Contains("mushroom") || lower.Contains("herb") ||
                lower.Contains("stone") || lower.Contains("rock") || lower.Contains("clay") || lower.Contains("log") ||
                lower.Contains("wood") || lower.Contains("flower") || lower.Contains("plant") || lower.Contains("bush") ||
                lower.Contains("tree") || lower.Contains("pickup") || lower.Contains("resource") || lower.Contains("loot") ||
                lower.Contains("chest") || lower.Contains("rune"))
                return (false, "", "");
            kind = "spawner";
        }
        else if (lower.Contains("npc") || lower.Contains("vendor") || lower.Contains("merchant") || lower.Contains("trader") ||
                 lower.Contains("questgiver") || lower.Contains("quest_npc") || lower.Contains("villager") || lower.Contains("wiseoldman") ||
                 lower.Contains("vannaka") || lower.Contains("zanik") || lower.Contains("doric") || lower.Contains("character_") ||
                 lower.Contains("ozan") || lower.Contains("catharine") || lower.Contains("companion") || lower.Contains("guard"))
            kind = "npc";
        else if (lower.Contains("garou") || lower.Contains("goblin") || lower.Contains("enemy") || lower.Contains("bandit") ||
                 lower.Contains("skeleton") || lower.Contains("cultist") || lower.Contains("dragon") || lower.Contains("wolf") ||
                 lower.Contains("deer") || lower.Contains("stag") || lower.Contains("cow") || lower.Contains("sheep") ||
                 lower.Contains("chicken") || lower.Contains("bear") || lower.Contains("boar") || lower.Contains("creature") ||
                 lower.Contains("animal") || lower.Contains("critter") || lower.Contains("rat") || lower.Contains("spider") ||
                 lower.Contains("troll") || lower.Contains("demon") || lower.Contains("imp_") || lower.Contains("guardian") ||
                 lower.Contains("boss") || lower.Contains("kebbit") || lower.Contains("magpie") || lower.Contains("rabbit") ||
                 lower.Contains("fox") || lower.Contains("horse") || lower.Contains("velgar") || lower.Contains("abyssal"))
        {
            // Ignore inanimate Garou props (crates, barrels, fires, tents) — only match AI/character/spawner/creature actors!
            if (lower.Contains("crate") || lower.Contains("barrel") || lower.Contains("fire") || lower.Contains("tent") ||
                lower.Contains("banner") || lower.Contains("totem") || lower.Contains("rug") || lower.Contains("pile") ||
                lower.Contains("bone") || lower.Contains("fence") || lower.Contains("cage") || lower.Contains("spike") ||
                lower.Contains("prop") || lower.Contains("mesh") || lower.Contains("wall") || lower.Contains("sack"))
                return (false, "", "");
            kind = "creature";
        }
        else
        {
            return (false, "", "");
        }

        string rawName = !string.IsNullOrWhiteSpace(className) ? className : actorName;
        rawName = Regex.Replace(rawName, @"^(BP_|AI_|NPC_|CH_|EN_|SP_|Spawner_)", "", RegexOptions.IgnoreCase);
        rawName = Regex.Replace(rawName, @"(_C|_\d+)$", "", RegexOptions.IgnoreCase);
        rawName = rawName.Replace('_', ' ').Trim();
        if (string.IsNullOrWhiteSpace(rawName)) rawName = kind == "spawner" ? "Spawner" : "NPC";
        return (true, kind, rawName);
    }

    private static int RunExportZone(DefaultFileProvider provider, string outDir, CliOptions opts)
    {
        double minX = opts.BoundsMinX, minY = opts.BoundsMinY, maxX = opts.BoundsMaxX, maxY = opts.BoundsMaxY;
        double spanX = Math.Max(100.0, maxX - minX);
        double spanY = Math.Max(100.0, maxY - minY);
        int gridW = Math.Clamp(opts.GridSize, 65, 257);
        int gridH = gridW;
        int splatW = 1024, splatH = 1024;

        var meshCacheDir = !string.IsNullOrWhiteSpace(opts.MeshCacheDir)
            ? Path.GetFullPath(opts.MeshCacheDir!)
            : Path.Combine(outDir, "zone-meshes");
        Directory.CreateDirectory(outDir);
        Directory.CreateDirectory(meshCacheDir);

        EmitProgress("scan", $"Scanning World Partition cells in [{minX:F0}..{maxX:F0}, {minY:F0}..{maxY:F0}]...", 10, 100);

        var hGrid = new float[gridW * gridH];
        Array.Fill(hGrid, float.NegativeInfinity);

        var splatR = new float[splatW * splatH];
        var splatG = new float[splatW * splatH];
        var splatB = new float[splatW * splatH];
        var splatWgt = new float[splatW * splatH];

        var worldFiles = provider.Files.Values
            .Where(f => f.Path.EndsWith(".umap", StringComparison.OrdinalIgnoreCase) &&
                        (string.IsNullOrWhiteSpace(opts.LevelPath)
                            ? (f.Path.Contains("Maps/World/L_World/_Generated_/", StringComparison.OrdinalIgnoreCase) ||
                               f.Path.EndsWith("Maps/World/L_World.umap", StringComparison.OrdinalIgnoreCase))
                            : f.Path.Contains(opts.LevelPath!, StringComparison.OrdinalIgnoreCase)))
            .ToList();

        var meshMetaByKey = new Dictionary<string, (string PkgPath, string Name, string Category, UStaticMesh? Obj)>(StringComparer.OrdinalIgnoreCase);
        var instances = new List<ZoneInstanceRec>();
        var npcs = new List<ZoneNpcRec>();
        var resources = new List<ZoneResourceRec>();
        var lights = new List<ZoneLightRec>();
        var landscapeLayerHits = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var landscapeMaterialsSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var groundTilesBySlot = new Dictionary<string, GroundTileTex>(StringComparer.OrdinalIgnoreCase);
        double zoneCenterX = (minX + maxX) * 0.5;
        double zoneCenterY = (minY + maxY) * 0.5;
        string initialBiome = DetectZoneBiomeProfile(opts.ZoneHint, landscapeMaterialsSeen, landscapeLayerHits.Keys, zoneCenterX, zoneCenterY, opts.MaxZ);
        var bpMeshCache = new Dictionary<string, List<(string PkgPath, string Name, string Category, UStaticMesh? Obj, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf, string RootNodeName)>>(StringComparer.OrdinalIgnoreCase);
        var bpLightCache = new Dictionary<string, List<(string Kind, string Name, byte R, byte G, byte B, float Intensity, float RadiusCm, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)>>(StringComparer.OrdinalIgnoreCase);
        var levelInstCache = new Dictionary<string, (List<(string PkgPath, string Name, string Category, UStaticMesh? Obj, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)> Meshes, List<(string Kind, string Name, byte R, byte G, byte B, float Intensity, float RadiusCm, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)> Lights, List<(string Name, string Kind, string ClassName, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)> Npcs)>(StringComparer.OrdinalIgnoreCase);
        var splineRoadSegs = new List<(float X0, float Y0, float X1, float Y1, float HalfWidth)>();
        var texDecodeOpts = new ExportOptions(texturePlatform: ETexturePlatform.DesktopMobile);
        int landscapeCompHits = 0;
        int splatHits = 0;

        int scanned = 0;
        foreach (var wf in worldFiles)
        {
            scanned++;
            if (scanned % 80 == 0)
                EmitProgress("scan", $"Scanning world cells ({scanned}/{worldFiles.Count})...", 10 + (int)(35.0 * scanned / Math.Max(1, worldFiles.Count)), 100);

            try
            {
                var pkg = provider.LoadPackage(wf);
                var exports = pkg.GetExports().ToList();

                // 1. High-resolution local Landscape heightmap + Weightmap Splat painting!
                foreach (var proxy in exports.OfType<ALandscapeProxy>())
                {
                    var matName = proxy.LandscapeMaterial?.Name ?? "";
                    bool isUnderground =
                        matName.Contains("Cave", StringComparison.OrdinalIgnoreCase) ||
                        matName.Contains("Underground", StringComparison.OrdinalIgnoreCase) ||
                        matName.Contains("Vault", StringComparison.OrdinalIgnoreCase);
                    if (isUnderground && opts.MinZ > -10000f) continue;
                    bool proxyMaterialRecorded = false;
                    string proxyBiome = DetectZoneBiomeProfile(opts.ZoneHint, new[] { matName }, landscapeLayerHits.Keys, zoneCenterX, zoneCenterY, opts.MaxZ);

                    var rootIdx = proxy.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("RootComponent");
                    var rootComp = rootIdx?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();

                    foreach (var compIdx in proxy.LandscapeComponents)
                    {
                        var comp = compIdx?.Load<ULandscapeComponent>();
                        if (comp is null) continue;
                        var worldTf = comp.GetAbsoluteTransform();
                        if (comp.GetAttachParent() is null && rootComp is not null)
                            worldTf = comp.GetRelativeTransform() * rootComp.GetRelativeTransform();

                        int compVerts = comp.ComponentSizeQuads + 1;
                        var p0 = worldTf.TransformPosition(new CUE4Parse.UE4.Objects.Core.Math.FVector(0, 0, 0));
                        var p1 = worldTf.TransformPosition(new CUE4Parse.UE4.Objects.Core.Math.FVector(compVerts, compVerts, 0));
                        double cMinX = Math.Min(p0.X, p1.X) - 500, cMaxX = Math.Max(p0.X, p1.X) + 500;
                        double cMinY = Math.Min(p0.Y, p1.Y) - 500, cMaxY = Math.Max(p0.Y, p1.Y) + 500;
                        if (cMaxX < minX || cMinX > maxX || cMaxY < minY || cMinY > maxY) continue;

                        if (!proxyMaterialRecorded)
                        {
                            proxyMaterialRecorded = true;
                            if (!string.IsNullOrWhiteSpace(matName)) landscapeMaterialsSeen.Add(matName);
                            try
                            {
                                var lm = proxy.LandscapeMaterial?.Load<UMaterialInterface>();
                                if (lm is not null) CollectMaterialGroundTextures(lm, groundTilesBySlot, landscapeMaterialsSeen, texDecodeOpts);
                            }
                            catch { }
                        }

                        var htex = comp.GetHeightmap();
                        if (htex is null || htex.Format != EPixelFormat.PF_B8G8R8A8) continue;
                        var hBulk = htex.GetMip(0)?.BulkData?.Data;
                        if (hBulk is null || hBulk.Length < 4) continue;

                        int texW = htex.PlatformData.SizeX;
                        int texH = htex.PlatformData.SizeY;
                        int subQuads = comp.SubsectionSizeQuads;
                        int subVerts = subQuads + 1;
                        int offX = (int)Math.Round(texW * comp.HeightmapScaleBias.Z);
                        int offY = (int)Math.Round(texH * comp.HeightmapScaleBias.W);

                        // Decode weightmaps for real grass/dirt/road/rock coloring (supports BOTH uncompressed BGRA8 AND compressed DXT5/BC7!)
                        var wTexList = new List<(byte[]? Data, int W, int H, bool IsBgra)>();
                        try
                        {
                            var wtArr = comp.WeightmapTextures?.Value;
                            if (wtArr is not null)
                            {
                                foreach (var wt in wtArr)
                                {
                                    if (wt is null)
                                    {
                                        wTexList.Add((null, 0, 0, true));
                                        continue;
                                    }
                                    if (wt.Format == EPixelFormat.PF_B8G8R8A8)
                                    {
                                        var wb = wt.GetMip(0)?.BulkData?.Data;
                                        wTexList.Add((wb, wt.PlatformData.SizeX, wt.PlatformData.SizeY, true));
                                    }
                                    else
                                    {
                                        var decoded = wt.Decode(texDecodeOpts);
                                        if (decoded is not null && decoded.Data is not null && decoded.Width > 0 && decoded.Height > 0)
                                        {
                                            bool isBgra = decoded.PixelFormat == EPixelFormat.PF_B8G8R8A8;
                                            wTexList.Add((decoded.Data, decoded.Width, decoded.Height, isBgra));
                                        }
                                        else
                                        {
                                            wTexList.Add((null, 0, 0, true));
                                        }
                                    }
                                }
                            }
                        }
                        catch { }

                        var allocs = comp.WeightmapLayerAllocations ?? Array.Empty<FWeightmapLayerAllocationInfo>();
                        int wOffX = wTexList.Count > 0 && wTexList[0].W > 0 ? (int)Math.Round(wTexList[0].W * comp.WeightmapScaleBias.Z) : 0;
                        int wOffY = wTexList.Count > 0 && wTexList[0].H > 0 ? (int)Math.Round(wTexList[0].H * comp.WeightmapScaleBias.W) : 0;

                        landscapeCompHits++;
                        for (int ly = 0; ly < compVerts; ly++)
                        {
                            int subNumY = ly <= 0 ? 0 : (ly - 1) / (subVerts - 1);
                            int subY = ly <= 0 ? 0 : (ly - 1) % (subVerts - 1) + 1;
                            int ty = offY + subNumY * subVerts + subY;
                            if (ty < 0 || ty >= texH) continue;

                            for (int lx = 0; lx < compVerts; lx++)
                            {
                                int subNumX = lx <= 0 ? 0 : (lx - 1) / (subVerts - 1);
                                int subX = lx <= 0 ? 0 : (lx - 1) % (subVerts - 1) + 1;
                                int tx = offX + subNumX * subVerts + subX;
                                if (tx < 0 || tx >= texW) continue;

                                int byteOff = (ty * texW + tx) * 4;
                                if (byteOff + 3 >= hBulk.Length) continue;
                                int rawH = (hBulk[byteOff + 2] << 8) | hBulk[byteOff + 1];
                                if (rawH <= 4) continue;
                                float localZ = (rawH - 32768f) * (1.0f / 128.0f);
                                var wp = worldTf.TransformPosition(new CUE4Parse.UE4.Objects.Core.Math.FVector(lx, ly, localZ));
                                if (wp.X < minX || wp.X > maxX || wp.Y < minY || wp.Y > maxY) continue;
                                if (wp.Z < opts.MinZ || wp.Z > opts.MaxZ) continue;

                                int gx = (int)Math.Round(((wp.X - minX) / spanX) * (gridW - 1));
                                int gy = (int)Math.Round(((wp.Y - minY) / spanY) * (gridH - 1));
                                if (gx >= 0 && gx < gridW && gy >= 0 && gy < gridH)
                                {
                                    int gi = gy * gridW + gx;
                                    if (wp.Z > hGrid[gi]) hGrid[gi] = wp.Z;
                                }

                                // Accumulate weightmap layer RGB into splat canvas!
                                if (allocs.Length > 0 && wTexList.Count > 0)
                                {
                                    float accR = 0, accG = 0, accB = 0, accW = 0;
                                    foreach (var al in allocs)
                                    {
                                        if (al.WeightmapTextureIndex >= wTexList.Count) continue;
                                        var (wData, ww, wh, isBgra) = wTexList[al.WeightmapTextureIndex];
                                        if (wData is null || ww <= 0 || wh <= 0) continue;
                                        int wtx = wOffX + subNumX * subVerts + subX;
                                        int wty = wOffY + subNumY * subVerts + subY;
                                        if (wtx < 0 || wtx >= ww || wty < 0 || wty >= wh) continue;
                                        int wbo = (wty * ww + wtx) * 4;
                                        if (wbo + 3 >= wData.Length) continue;
                                        // BGRA8: R=2, G=1, B=0, A=3 | RGBA8: R=0, G=1, B=2, A=3
                                        int chByte = isBgra
                                            ? (al.WeightmapTextureChannel switch { 0 => 2, 1 => 1, 2 => 0, _ => 3 })
                                            : (al.WeightmapTextureChannel switch { 0 => 0, 1 => 1, 2 => 2, _ => 3 });
                                        float wv = wData[wbo + chByte] / 255f;
                                        if (wv <= 0.005f) continue;
                                        var lname = al.GetLayerName() ?? "";
                                        if (!string.IsNullOrWhiteSpace(lname))
                                        {
                                            landscapeLayerHits.TryGetValue(lname, out int lh);
                                            landscapeLayerHits[lname] = lh + 1;
                                        }
                                        var col = ClassifyLandscapeLayerColor(lname, proxyBiome);
                                        if (col.Skip) continue;
                                        float ew = wv * col.WeightMul;
                                        accR += col.R * ew;
                                        accG += col.G * ew;
                                        accB += col.B * ew;
                                        accW += ew;
                                    }
                                    if (accW > 0.01f)
                                    {
                                        int sx = (int)Math.Round(((wp.X - minX) / spanX) * (splatW - 1));
                                        int sy = (int)Math.Round(((wp.Y - minY) / spanY) * (splatH - 1));
                                        if (sx >= 0 && sx < splatW && sy >= 0 && sy < splatH)
                                        {
                                            int si = sy * splatW + sx;
                                            splatR[si] += accR / accW;
                                            splatG[si] += accG / accW;
                                            splatB[si] += accB / accW;
                                            splatWgt[si] += 1f;
                                            splatHits++;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 1b. Extract UE5 Landscape Spline Roads (ULandscapeSplinesComponent -> Segments / ControlPoints) for dirt trails & roads!
                foreach (var splineComp in exports.Where(e => e.ExportType.Equals("LandscapeSplinesComponent", StringComparison.OrdinalIgnoreCase)))
                {
                    try
                    {
                        var splineTf = splineComp is CUE4Parse.UE4.Assets.Exports.Component.USceneComponent ssc
                            ? ssc.GetAbsoluteTransform()
                            : CUE4Parse.UE4.Objects.Core.Math.FTransform.Identity;
                        var segs = splineComp.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex[]?>("Segments");
                        if (segs is null) continue;
                        foreach (var segIdx in segs)
                        {
                            var seg = segIdx?.Load();
                            if (seg is null) continue;
                            var conns = seg.GetOrDefault<CUE4Parse.UE4.Assets.Objects.FStructFallback[]?>("Connections");
                            if (conns is null || conns.Length < 2) continue;
                            var cp0 = conns[0]?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ControlPoint")?.Load();
                            var cp1 = conns[1]?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ControlPoint")?.Load();
                            if (cp0 is null || cp1 is null) continue;
                            var l0 = splineTf.TransformPosition(cp0.GetOrDefault<CUE4Parse.UE4.Objects.Core.Math.FVector>("Location"));
                            var l1 = splineTf.TransformPosition(cp1.GetOrDefault<CUE4Parse.UE4.Objects.Core.Math.FVector>("Location"));
                            float w0 = cp0.GetOrDefault<float>("Width", 220f);
                            float w1 = cp1.GetOrDefault<float>("Width", 220f);
                            float hw = Math.Clamp((w0 + w1) * 0.5f, 120f, 700f);
                            if ((l0.X < minX - 1000 && l1.X < minX - 1000) || (l0.X > maxX + 1000 && l1.X > maxX + 1000) ||
                                (l0.Y < minY - 1000 && l1.Y < minY - 1000) || (l0.Y > maxY + 1000 && l1.Y > maxY + 1000))
                                continue;
                            splineRoadSegs.Add((l0.X, l0.Y, l1.X, l1.Y, hw));
                        }
                    }
                    catch { }
                }

                // 2. Extract Real 3D World Partition Static Meshes & Foliage Instances!
                // Track ONLY meshes actually emitted per actor so Blueprint SCS components with un-overridden StaticMesh=null are NOT skipped!
                var emittedMeshesByActor = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
                foreach (var sc in exports.OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                {
                    try
                    {
                        var smIdx = sc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                        // If map instance overrides transform/properties without overriding StaticMesh, resolve from Blueprint archetype Template!
                        if (smIdx is null || string.IsNullOrWhiteSpace(smIdx.Name))
                        {
                            var tpl = sc.Template?.Load<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>();
                            if (tpl is not null)
                                smIdx = tpl.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh")
                                     ?? tpl.Template?.Load<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>()?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                        }
                        var smName = smIdx?.Name ?? "";
                        var smPkgPath = smIdx?.ResolvedObject?.GetPathName() ?? smName;
                        if (ShouldSkipZoneMesh(smPkgPath, smName)) continue;

                        var meshKey = Slugify(smName);
                        if (string.IsNullOrWhiteSpace(meshKey)) continue;
                        var cat = ClassifyZoneMeshCategory(smPkgPath, smName);

                        var compTf = sc.GetAbsoluteTransform();
                        var outerActorName = sc.Outer?.Name.Text ?? "";

                        if (sc is CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UInstancedStaticMeshComponent ism)
                        {
                            var instArr = ism.GetInstances();
                            if (instArr is null || instArr.Length == 0) continue;
                            bool anyAdded = false;
                            int capPerComp = cat == "trees" ? 900 : 500;
                            int addedHere = 0;
                            foreach (var inst in instArr)
                            {
                                var wtf = inst.TransformData * compTf;
                                var t = wtf.Translation;
                                if (t.X < minX || t.X > maxX || t.Y < minY || t.Y > maxY) continue;
                                if (t.Z < opts.MinZ || t.Z > opts.MaxZ) continue;
                                var rot = wtf.Rotation.Rotator();
                                var scl = wtf.Scale3D;
                                instances.Add(new ZoneInstanceRec
                                {
                                    MeshKey = meshKey,
                                    X = t.X, Y = t.Y, Z = t.Z,
                                    Pitch = rot.Pitch, Yaw = rot.Yaw, Roll = rot.Roll,
                                    Sx = scl.X, Sy = scl.Y, Sz = scl.Z,
                                });
                                anyAdded = true;
                                if (++addedHere >= capPerComp) break;
                            }
                            if (anyAdded)
                            {
                                if (!meshMetaByKey.ContainsKey(meshKey))
                                    meshMetaByKey[meshKey] = (smPkgPath, smName, cat, smIdx?.Load<UStaticMesh>());
                                if (!string.IsNullOrWhiteSpace(outerActorName))
                                {
                                    if (!emittedMeshesByActor.TryGetValue(outerActorName, out var aset))
                                        emittedMeshesByActor[outerActorName] = aset = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                                    aset.Add(meshKey);
                                }
                            }
                        }
                        else
                        {
                            var t = compTf.Translation;
                            if (t.X < minX || t.X > maxX || t.Y < minY || t.Y > maxY) continue;
                            if (t.Z < opts.MinZ || t.Z > opts.MaxZ) continue;
                            var rot = compTf.Rotation.Rotator();
                            var scl = compTf.Scale3D;
                            instances.Add(new ZoneInstanceRec
                            {
                                MeshKey = meshKey,
                                X = t.X, Y = t.Y, Z = t.Z,
                                Pitch = rot.Pitch, Yaw = rot.Yaw, Roll = rot.Roll,
                                Sx = scl.X, Sy = scl.Y, Sz = scl.Z,
                            });
                            if (!meshMetaByKey.ContainsKey(meshKey))
                            {
                                meshMetaByKey[meshKey] = (smPkgPath, smName, cat, smIdx?.Load<UStaticMesh>());
                            }
                            if (!string.IsNullOrWhiteSpace(outerActorName))
                            {
                                if (!emittedMeshesByActor.TryGetValue(outerActorName, out var aset))
                                    emittedMeshesByActor[outerActorName] = aset = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                                aset.Add(meshKey);
                            }
                        }
                    }
                    catch { }
                }

                // 2b. Extract Direct UE5 World Lights (PointLightComponent, SpotLightComponent, RectLightComponent) in this cell!
                foreach (var lc in exports.OfType<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>())
                {
                    try
                    {
                        if (!TryExtractLightParams(lc, out var lKind, out var lr, out var lg, out var lb, out var lInt, out var lRad))
                            continue;
                        var ltf = lc.GetAbsoluteTransform();
                        var lt = ltf.Translation;
                        if (lt.X < minX || lt.X > maxX || lt.Y < minY || lt.Y > maxY) continue;
                        if (lt.Z < opts.MinZ || lt.Z > opts.MaxZ) continue;
                        lights.Add(new ZoneLightRec
                        {
                            Kind = lKind,
                            Name = lc.Outer?.Name.Text ?? lc.Name ?? lKind,
                            X = lt.X, Y = lt.Y, Z = lt.Z,
                            R = lr, G = lg, B = lb,
                            Intensity = lInt,
                            RadiusCm = lRad,
                        });
                    }
                    catch { }
                }

                // 3. Resolve Blueprint Actor Props (Tents, Campfires, Wagons, Chests, Shrines, Prefabs), Resource Nodes, Blueprint Lights & NPCs!
                foreach (var exp in exports)
                {
                    try
                    {
                        if (exp is ALandscapeProxy || exp is CUE4Parse.UE4.Assets.Exports.Component.USceneComponent) continue;
                        var rootIdx = exp.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("RootComponent");
                        var rootComp = rootIdx?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                        if (rootComp is null) continue;

                        var rootTf = rootComp.GetAbsoluteTransform();
                        var rt = rootTf.Translation;
                        if (rt.X < minX || rt.X > maxX || rt.Y < minY || rt.Y > maxY) continue;
                        if (rt.Z < opts.MinZ || rt.Z > opts.MaxZ) continue;

                        string clsName = exp.ExportType ?? exp.Class?.Name.Text ?? "";
                        string actorLabel = exp.GetOrDefault<string?>("ActorLabel") ?? exp.Name ?? "";

                        // 3a. Detect ALL NPCs, Vendors, Creatures, Bosses & Spawners (do NOT skip 3b — narrative stations also hold tents & props!)
                        var (isNpc, npcKind, cleanNpcName) = ClassifyZoneNpcActor(clsName, actorLabel);
                        if (isNpc && !clsName.Contains("Station", StringComparison.OrdinalIgnoreCase))
                        {
                            npcs.Add(new ZoneNpcRec
                            {
                                Name = cleanNpcName,
                                Kind = npcKind,
                                ClassName = clsName,
                                X = rt.X, Y = rt.Y, Z = rt.Z,
                                Yaw = rootTf.Rotation.Rotator().Yaw,
                            });
                        }

                        // 3a-ii. Detect Harvestable Resource Nodes & Spawners (Ore, Rune Essence, Clay, Flax, Berries, Mushrooms, Chests, Timber)
                        var (isRes, resCat, cleanResName) = ClassifyZoneResourceActor(clsName, actorLabel);
                        if (isRes && resources.Count < 2500)
                        {
                            resources.Add(new ZoneResourceRec
                            {
                                Name = cleanResName,
                                Category = resCat,
                                ClassName = clsName,
                                X = rt.X, Y = rt.Y, Z = rt.Z,
                            });
                        }

                        // 3a-iii. Expand UE5 LevelInstance / PackedLevelActor prefab sub-levels (WorldAsset -> .umap) so entire prefab ruins/buildings/towers/camps load!
                        try
                        {
                            if (exp.TryGetValue(out CUE4Parse.UE4.Objects.UObject.FSoftObjectPath worldAsset, "WorldAsset"))
                            {
                                var waPath = worldAsset.AssetPathName.Text ?? "";
                                if (waPath.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase))
                                {
                                    var subPkgPath = waPath.Split('.')[0];
                                    if (!levelInstCache.TryGetValue(subPkgPath, out var liData))
                                    {
                                        var liMeshes = new List<(string PkgPath, string Name, string Category, UStaticMesh? Obj, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)>();
                                        var liLights = new List<(string Kind, string Name, byte R, byte G, byte B, float Intensity, float RadiusCm, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)>();
                                        var liNpcs = new List<(string Name, string Kind, string ClassName, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)>();
                                        liData = (liMeshes, liLights, liNpcs);
                                        levelInstCache[subPkgPath] = liData;
                                        try
                                        {
                                            if (provider.TryLoadPackage(subPkgPath, out var subPkg))
                                            {
                                                var subExps = subPkg.GetExports().ToList();
                                                foreach (var ssc in subExps.OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                                                {
                                                    var ssmIdx = ssc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                                                    if (ssmIdx is null || string.IsNullOrWhiteSpace(ssmIdx.Name))
                                                        ssmIdx = ssc.Template?.Load<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>()?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                                                    var ssmName = ssmIdx?.Name ?? "";
                                                    var ssmPath = ssmIdx?.ResolvedObject?.GetPathName() ?? ssmName;
                                                    if (ShouldSkipZoneMesh(ssmPath, ssmName)) continue;
                                                    var scat = ClassifyZoneMeshCategory(ssmPath, ssmName);
                                                    var ctf = ssc.GetAbsoluteTransform();
                                                    if (ssc is CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UInstancedStaticMeshComponent sism)
                                                    {
                                                        var sArr = sism.GetInstances();
                                                        if (sArr is not null)
                                                        {
                                                            foreach (var si in sArr.Take(400))
                                                                liMeshes.Add((ssmPath, ssmName, scat, ssmIdx?.Load<UStaticMesh>(), si.TransformData * ctf));
                                                        }
                                                    }
                                                    else
                                                    {
                                                        liMeshes.Add((ssmPath, ssmName, scat, ssmIdx?.Load<UStaticMesh>(), ctf));
                                                    }
                                                }
                                                foreach (var slc in subExps.OfType<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>())
                                                {
                                                    if (TryExtractLightParams(slc, out var lk, out var lr, out var lg, out var lb, out var li, out var lrad))
                                                        liLights.Add((lk, slc.Outer?.Name.Text ?? slc.Name ?? lk, lr, lg, lb, li, lrad, slc.GetAbsoluteTransform()));
                                                }
                                                foreach (var sexp in subExps)
                                                {
                                                    if (sexp is ALandscapeProxy || sexp is CUE4Parse.UE4.Assets.Exports.Component.USceneComponent) continue;
                                                    var sr = sexp.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("RootComponent")?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                                                    if (sr is null) continue;
                                                    string sCls = sexp.ExportType ?? sexp.Class?.Name.Text ?? "";
                                                    string sLbl = sexp.GetOrDefault<string?>("ActorLabel") ?? sexp.Name ?? "";
                                                    var (sn, sk, sname) = ClassifyZoneNpcActor(sCls, sLbl);
                                                    if (sn && !sCls.Contains("Station", StringComparison.OrdinalIgnoreCase))
                                                        liNpcs.Add((sname, sk, sCls, sr.GetAbsoluteTransform()));
                                                }
                                            }
                                        }
                                        catch { }
                                    }
                                    foreach (var lm in liData.Meshes)
                                    {
                                        var lKey = Slugify(lm.Name);
                                        if (string.IsNullOrWhiteSpace(lKey)) continue;
                                        var wtf = lm.LocalTf * rootTf;
                                        var wt = wtf.Translation;
                                        var wr = wtf.Rotation.Rotator();
                                        var ws = wtf.Scale3D;
                                        instances.Add(new ZoneInstanceRec
                                        {
                                            MeshKey = lKey,
                                            X = wt.X, Y = wt.Y, Z = wt.Z,
                                            Pitch = wr.Pitch, Yaw = wr.Yaw, Roll = wr.Roll,
                                            Sx = ws.X, Sy = ws.Y, Sz = ws.Z,
                                        });
                                        if (!meshMetaByKey.ContainsKey(lKey))
                                            meshMetaByKey[lKey] = (lm.PkgPath, lm.Name, lm.Category, lm.Obj);
                                    }
                                    foreach (var ll in liData.Lights)
                                    {
                                        var wtf = ll.LocalTf * rootTf;
                                        var wt = wtf.Translation;
                                        lights.Add(new ZoneLightRec { Kind = ll.Kind, Name = ll.Name, X = wt.X, Y = wt.Y, Z = wt.Z, R = ll.R, G = ll.G, B = ll.B, Intensity = ll.Intensity, RadiusCm = ll.RadiusCm });
                                    }
                                    foreach (var ln in liData.Npcs)
                                    {
                                        var wtf = ln.LocalTf * rootTf;
                                        var wt = wtf.Translation;
                                        npcs.Add(new ZoneNpcRec { Name = ln.Name, Kind = ln.Kind, ClassName = ln.ClassName, X = wt.X, Y = wt.Y, Z = wt.Z, Yaw = wtf.Rotation.Rotator().Yaw });
                                    }
                                }
                            }
                        }
                        catch { }

                        // 3b. Resolve Blueprint CDO / SCS StaticMeshComponents & LightComponents (walking SCS_Node parent chain + SuperStruct!)
                        var clsObjPath = exp.Class?.GetPathName() ?? "";
                        if (string.IsNullOrWhiteSpace(clsObjPath) || !clsObjPath.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase)) continue;
                        var bpPkgPath = clsObjPath.Split('.')[0];

                        if (!bpMeshCache.TryGetValue(bpPkgPath, out var bpMeshes))
                        {
                            bpMeshes = new List<(string PkgPath, string Name, string Category, UStaticMesh? Obj, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf, string RootNodeName)>();
                            var bpLights = new List<(string Kind, string Name, byte R, byte G, byte B, float Intensity, float RadiusCm, CUE4Parse.UE4.Objects.Core.Math.FTransform LocalTf)>();
                            bpMeshCache[bpPkgPath] = bpMeshes;
                            bpLightCache[bpPkgPath] = bpLights;
                            try
                            {
                                var curPkgPath = bpPkgPath;
                                for (int depth = 0; depth < 3 && !string.IsNullOrWhiteSpace(curPkgPath) && curPkgPath.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase); depth++)
                                {
                                    if (!provider.TryLoadPackage(curPkgPath, out var bpPkg)) break;
                                    var bpExports = bpPkg.GetExports().ToList();

                                    // Build SCS_Node parent map + identify SCS RootNodes so we never double-apply the instance's RootComponent transform!
                                    var parentCompByChild = new Dictionary<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent, CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                                    var scsRootNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                                    foreach (var scs in bpExports.Where(e => e.ExportType.Equals("SimpleConstructionScript", StringComparison.OrdinalIgnoreCase)))
                                    {
                                        var rnodes = scs.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex[]?>("RootNodes");
                                        if (rnodes is null) continue;
                                        foreach (var rnIdx in rnodes)
                                        {
                                            var rn = rnIdx?.Load();
                                            var rComp = rn?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ComponentTemplate")?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                                            if (rComp is not null)
                                                scsRootNames.Add(rComp.Name.Replace("_GEN_VARIABLE", "", StringComparison.OrdinalIgnoreCase));
                                        }
                                    }
                                    foreach (var node in bpExports.Where(e => e.ExportType.Equals("SCS_Node", StringComparison.OrdinalIgnoreCase)))
                                    {
                                        var pComp = node.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ComponentTemplate")?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                                        if (pComp is null) continue;
                                        var childNodes = node.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex[]?>("ChildNodes");
                                        if (childNodes is null) continue;
                                        foreach (var cnIdx in childNodes)
                                        {
                                            var cn = cnIdx?.Load();
                                            var cComp = cn?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ComponentTemplate")?.Load<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>();
                                            if (cComp is not null && !ReferenceEquals(cComp, pComp))
                                                parentCompByChild[cComp] = pComp;
                                        }
                                    }

                                    CUE4Parse.UE4.Objects.Core.Math.FTransform ComposeScsTransform(CUE4Parse.UE4.Assets.Exports.Component.USceneComponent scComp, out string topNodeName)
                                    {
                                        var ltf = scComp.GetAbsoluteTransform();
                                        CUE4Parse.UE4.Assets.Exports.Component.USceneComponent? curC = scComp;
                                        topNodeName = scComp.Name.Replace("_GEN_VARIABLE", "", StringComparison.OrdinalIgnoreCase);
                                        int guard = 0;
                                        while (guard++ < 8 && curC is not null && parentCompByChild.TryGetValue(curC, out var pC))
                                        {
                                            string pClean = pC.Name.Replace("_GEN_VARIABLE", "", StringComparison.OrdinalIgnoreCase);
                                            topNodeName = pClean;
                                            bool isTopRoot = !parentCompByChild.ContainsKey(pC) && scsRootNames.Contains(pClean);
                                            if (!isTopRoot)
                                                ltf = ltf * pC.GetRelativeTransform();
                                            curC = pC;
                                        }
                                        return ltf;
                                    }

                                    foreach (var bsc in bpExports.OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                                    {
                                        var bsmIdx = bsc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                                        var bsmName = bsmIdx?.Name ?? "";
                                        var bsmPath = bsmIdx?.ResolvedObject?.GetPathName() ?? bsmName;
                                        if (ShouldSkipZoneMesh(bsmPath, bsmName)) continue;
                                        var bcat = ClassifyZoneMeshCategory(bsmPath, bsmName);
                                        if (bcat == "scenery" && (clsName.Contains("Tent", StringComparison.OrdinalIgnoreCase) || clsName.Contains("Station", StringComparison.OrdinalIgnoreCase) || clsName.Contains("Camp", StringComparison.OrdinalIgnoreCase) || clsName.Contains("Ruin", StringComparison.OrdinalIgnoreCase) || clsName.Contains("Shrine", StringComparison.OrdinalIgnoreCase) || bsmName.Contains("Tent", StringComparison.OrdinalIgnoreCase) || bsmName.Contains("Flag", StringComparison.OrdinalIgnoreCase)))
                                            bcat = "buildings";

                                        var ltf = ComposeScsTransform(bsc, out var topNodeName);
                                        bpMeshes.Add((bsmPath, bsmName, bcat, bsmIdx?.Load<UStaticMesh>(), ltf, topNodeName));
                                    }

                                    foreach (var blc in bpExports.OfType<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>())
                                    {
                                        if (!TryExtractLightParams(blc, out var lKind, out var lr, out var lg, out var lb, out var lInt, out var lRad))
                                            continue;
                                        var ltf = ComposeScsTransform(blc, out _);
                                        bpLights.Add((lKind, blc.Name.Replace("_GEN_VARIABLE", "", StringComparison.OrdinalIgnoreCase), lr, lg, lb, lInt, lRad, ltf));
                                    }

                                    // Also expand ChildActorComponent nested Blueprints (camps/stations spawning tents, forges, tables, chests!)
                                    foreach (var cac in bpExports.OfType<CUE4Parse.UE4.Assets.Exports.Component.USceneComponent>().Where(e => e.ExportType.Equals("ChildActorComponent", StringComparison.OrdinalIgnoreCase)))
                                    {
                                        try
                                        {
                                            var childClsPath = cac.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("ChildActorClass")?.ResolvedObject?.GetPathName() ?? "";
                                            if (!childClsPath.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase)) continue;
                                            var childPkgPath = childClsPath.Split('.')[0];
                                            if (childPkgPath.Equals(curPkgPath, StringComparison.OrdinalIgnoreCase)) continue;
                                            if (!provider.TryLoadPackage(childPkgPath, out var childPkg)) continue;
                                            var cacTf = ComposeScsTransform(cac, out _);
                                            foreach (var csc in childPkg.GetExports().OfType<CUE4Parse.UE4.Assets.Exports.Component.StaticMesh.UStaticMeshComponent>())
                                            {
                                                var csmIdx = csc.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("StaticMesh");
                                                var csmName = csmIdx?.Name ?? "";
                                                var csmPath = csmIdx?.ResolvedObject?.GetPathName() ?? csmName;
                                                if (ShouldSkipZoneMesh(csmPath, csmName)) continue;
                                                var ccat = ClassifyZoneMeshCategory(csmPath, csmName);
                                                if (ccat == "scenery") ccat = "buildings";
                                                bpMeshes.Add((csmPath, csmName, ccat, csmIdx?.Load<UStaticMesh>(), csc.GetAbsoluteTransform() * cacTf, cac.Name));
                                            }
                                        }
                                        catch { }
                                    }

                                    // Walk up SuperStruct if this Blueprint had no direct static meshes or lights
                                    if (bpMeshes.Count > 0 || bpLights.Count > 0) break;
                                    var bgc = bpExports.FirstOrDefault(e => e.ExportType.Equals("BlueprintGeneratedClass", StringComparison.OrdinalIgnoreCase));
                                    var superPath = bgc?.GetOrDefault<CUE4Parse.UE4.Objects.UObject.FPackageIndex?>("SuperStruct")?.ResolvedObject?.GetPathName() ?? "";
                                    curPkgPath = superPath.StartsWith("/Game/", StringComparison.OrdinalIgnoreCase) ? superPath.Split('.')[0] : "";
                                }
                            }
                            catch { }
                        }

                        if (bpLightCache.TryGetValue(bpPkgPath, out var cachedBpLights))
                        {
                            foreach (var bl in cachedBpLights)
                            {
                                var wtf = bl.LocalTf * rootTf;
                                var wt = wtf.Translation;
                                lights.Add(new ZoneLightRec
                                {
                                    Kind = bl.Kind,
                                    Name = $"{clsName}:{bl.Name}",
                                    X = wt.X, Y = wt.Y, Z = wt.Z,
                                    R = bl.R, G = bl.G, B = bl.B,
                                    Intensity = bl.Intensity,
                                    RadiusCm = bl.RadiusCm,
                                });
                            }
                        }

                        emittedMeshesByActor.TryGetValue(exp.Name ?? "", out var alreadyDoneMeshes);
                        foreach (var bm in bpMeshes)
                        {
                            var bKey = Slugify(bm.Name);
                            if (string.IsNullOrWhiteSpace(bKey)) continue;
                            if (alreadyDoneMeshes is not null && alreadyDoneMeshes.Contains(bKey)) continue;
                            var wtf = bm.LocalTf * rootTf;
                            var wt = wtf.Translation;
                            var wr = wtf.Rotation.Rotator();
                            var ws = wtf.Scale3D;
                            instances.Add(new ZoneInstanceRec
                            {
                                MeshKey = bKey,
                                X = wt.X, Y = wt.Y, Z = wt.Z,
                                Pitch = wr.Pitch, Yaw = wr.Yaw, Roll = wr.Roll,
                                Sx = ws.X, Sy = ws.Y, Sz = ws.Z,
                            });
                            if (!meshMetaByKey.ContainsKey(bKey))
                            {
                                meshMetaByKey[bKey] = (bm.PkgPath, bm.Name, bm.Category, bm.Obj);
                            }
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        // Fill & write high-res local terrain heightmap
        EmitProgress("terrain", $"Building high-res {gridW}x{gridH} terrain & biome splatmap ({landscapeCompHits} landscape tiles, {splatHits} weight samples)...", 50, 100);
        var filledH = FillHmapGaps(hGrid, gridW, gridH, maxPasses: 160);
        filledH = DespikeHmap(filledH, gridW, gridH, 1200f);
        var hmapPath = Path.Combine(outDir, "terrain.hmap.bin");
        WriteHmapBinary(hmapPath, gridW, gridH, minX, minY, maxX, maxY, filledH, -2500f);

        // Interpolate & finalize terrain_splat.png (fill empty pixels from nearest weighted sample + gentle slope rock tinting!)
        var splatRgb = new byte[splatW * splatH * 3];
        var fR = new float[splatW * splatH];
        var fG = new float[splatW * splatH];
        var fB = new float[splatW * splatH];
        var hasC = new bool[splatW * splatH];
        for (int i = 0; i < splatW * splatH; i++)
        {
            if (splatWgt[i] > 0f)
            {
                fR[i] = splatR[i] / splatWgt[i];
                fG[i] = splatG[i] / splatWgt[i];
                fB[i] = splatB[i] / splatWgt[i];
                hasC[i] = true;
            }
        }
        // Smooth nearest-neighbor gap fill for splatmap pixels between landscape vertices
        if (splatHits > 0)
        {
            for (int pass = 0; pass < 16; pass++)
            {
                bool anyChanged = false;
                var nR = (float[])fR.Clone();
                var nG = (float[])fG.Clone();
                var nB = (float[])fB.Clone();
                var nH = (bool[])hasC.Clone();
                for (int y = 0; y < splatH; y++)
                {
                    for (int x = 0; x < splatW; x++)
                    {
                        int idx = y * splatW + x;
                        if (hasC[idx]) continue;
                        float sr = 0, sg = 0, sb = 0; int cnt = 0;
                        if (x > 0 && hasC[idx - 1]) { sr += fR[idx - 1]; sg += fG[idx - 1]; sb += fB[idx - 1]; cnt++; }
                        if (x + 1 < splatW && hasC[idx + 1]) { sr += fR[idx + 1]; sg += fG[idx + 1]; sb += fB[idx + 1]; cnt++; }
                        if (y > 0 && hasC[idx - splatW]) { sr += fR[idx - splatW]; sg += fG[idx - splatW]; sb += fB[idx - splatW]; cnt++; }
                        if (y + 1 < splatH && hasC[idx + splatW]) { sr += fR[idx + splatW]; sg += fG[idx + splatW]; sb += fB[idx + splatW]; cnt++; }
                        if (cnt > 0)
                        {
                            nR[idx] = sr / cnt; nG[idx] = sg / cnt; nB[idx] = sb / cnt; nH[idx] = true;
                            anyChanged = true;
                        }
                    }
                }
                fR = nR; fG = nG; fB = nB; hasC = nH;
                if (!anyChanged) break;
            }
        }
        // Resolve final biome profile & pull real game ground diffuse textures (sand, grass, dirt, rock, swamp, ash)
        string finalBiome = DetectZoneBiomeProfile(opts.ZoneHint, landscapeMaterialsSeen, landscapeLayerHits.Keys, zoneCenterX, zoneCenterY, opts.MaxZ);
        DiscoverPackLandscapeTextures(provider, finalBiome, groundTilesBySlot, texDecodeOpts);

        // Select primary ground, road/trail, and cliff/rock real game tile textures for world-space compositing!
        string primarySlot = finalBiome switch
        {
            "desert" => "sand",
            "swamp" => "swamp",
            "ash" => "ash",
            "snow" => "snow",
            "underground" => "rock",
            _ => "grass",
        };
        groundTilesBySlot.TryGetValue(primarySlot, out var primaryTile);
        primaryTile ??= groundTilesBySlot.Values.FirstOrDefault();
        groundTilesBySlot.TryGetValue("rock", out var rockTile);
        rockTile ??= primaryTile;
        groundTilesBySlot.TryGetValue("dirt", out var dirtTile);
        dirtTile ??= primaryTile;

        var defaultFallbackCol = ClassifyLandscapeLayerColor("biome_a", finalBiome);
        var defaultRockCol = finalBiome switch
        {
            "desert" => (R: 162f, G: 124f, B: 86f),
            "ash" => (R: 74f, G: 70f, B: 68f),
            "snow" => (R: 124f, G: 128f, B: 136f),
            "swamp" => (R: 86f, G: 84f, B: 76f),
            _ => (R: 108f, G: 104f, B: 96f),
        };
        var defaultRoadCol = finalBiome switch
        {
            "desert" => (R: 174f, G: 138f, B: 92f),
            "ash" => (R: 98f, G: 80f, B: 66f),
            "snow" => (R: 148f, G: 144f, B: 136f),
            "swamp" => (R: 84f, G: 72, B: 54f),
            _ => (R: 118f, G: 94f, B: 66f),
        };

        // Paint extracted UE5 Landscape Spline Roads onto the splatmap as biome-appropriate feathered trails!
        if (splineRoadSegs.Count > 0)
        {
            double pxPerCmX = (splatW - 1) / spanX;
            double pxPerCmY = (splatH - 1) / spanY;
            foreach (var seg in splineRoadSegs)
            {
                double x0 = (seg.X0 - minX) * pxPerCmX, y0 = (seg.Y0 - minY) * pxPerCmY;
                double x1 = (seg.X1 - minX) * pxPerCmX, y1 = (seg.Y1 - minY) * pxPerCmY;
                double radPx = Math.Clamp(seg.HalfWidth * pxPerCmX, 2.5, 22.0);
                double falloffPx = radPx * 1.6;
                int bx0 = Math.Clamp((int)Math.Floor(Math.Min(x0, x1) - falloffPx), 0, splatW - 1);
                int bx1 = Math.Clamp((int)Math.Ceiling(Math.Max(x0, x1) + falloffPx), 0, splatW - 1);
                int by0 = Math.Clamp((int)Math.Floor(Math.Min(y0, y1) - falloffPx), 0, splatH - 1);
                int by1 = Math.Clamp((int)Math.Ceiling(Math.Max(y0, y1) + falloffPx), 0, splatH - 1);
                double dx = x1 - x0, dy = y1 - y0;
                double len2 = dx * dx + dy * dy;
                for (int py = by0; py <= by1; py++)
                {
                    for (int px = bx0; px <= bx1; px++)
                    {
                        double t = len2 > 1e-6 ? Math.Clamp(((px - x0) * dx + (py - y0) * dy) / len2, 0.0, 1.0) : 0.0;
                        double cx = x0 + t * dx, cy = y0 + t * dy;
                        double d = Math.Sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
                        if (d >= falloffPx) continue;
                        float mix = d <= radPx * 0.65 ? 0.88f : (float)(0.88 * (1.0 - (d - radPx * 0.65) / (falloffPx - radPx * 0.65)));
                        int si = py * splatW + px;
                        fR[si] = fR[si] * (1f - mix) + defaultRoadCol.R * mix;
                        fG[si] = fG[si] * (1f - mix) + defaultRoadCol.G * mix;
                        fB[si] = fB[si] * (1f - mix) + defaultRoadCol.B * mix;
                        hasC[si] = true;
                    }
                }
            }
        }

        // Gentle 2-pass 3x3 smoothing on splat channels so terrain & trail edges blend organically
        for (int bPass = 0; bPass < 2; bPass++)
        {
            var sR = (float[])fR.Clone();
            var sG = (float[])fG.Clone();
            var sB = (float[])fB.Clone();
            for (int y = 1; y < splatH - 1; y++)
            {
                for (int x = 1; x < splatW - 1; x++)
                {
                    int i = y * splatW + x;
                    sR[i] = (fR[i] * 2f + fR[i - 1] + fR[i + 1] + fR[i - splatW] + fR[i + splatW]) / 6f;
                    sG[i] = (fG[i] * 2f + fG[i - 1] + fG[i + 1] + fG[i - splatW] + fG[i + splatW]) / 6f;
                    sB[i] = (fB[i] * 2f + fB[i - 1] + fB[i + 1] + fB[i - splatW] + fB[i + splatW]) / 6f;
                }
            }
            fR = sR; fG = sG; fB = sB;
        }

        static (float R, float G, float B) SampleTileWorld(GroundTileTex tile, double wx, double wy, double tileCm)
        {
            int sz = tile.Size;
            double u1 = ((wx / tileCm) % 1.0 + 1.0) % 1.0;
            double v1 = ((wy / tileCm) % 1.0 + 1.0) % 1.0;
            int tx1 = Math.Clamp((int)(u1 * sz), 0, sz - 1);
            int ty1 = Math.Clamp((int)(v1 * sz), 0, sz - 1);
            int o1 = (ty1 * sz + tx1) * 3;
            // Second rotated octave breaks up macro tiling patterns on dunes/grasslands
            double rx = wx * 0.866 - wy * 0.5;
            double ry = wx * 0.5 + wy * 0.866;
            double u2 = ((rx / (tileCm * 2.35)) % 1.0 + 1.0) % 1.0;
            double v2 = ((ry / (tileCm * 2.35)) % 1.0 + 1.0) % 1.0;
            int tx2 = Math.Clamp((int)(u2 * sz), 0, sz - 1);
            int ty2 = Math.Clamp((int)(v2 * sz), 0, sz - 1);
            int o2 = (ty2 * sz + tx2) * 3;
            return (
                tile.Rgb[o1] * 0.65f + tile.Rgb[o2] * 0.35f,
                tile.Rgb[o1 + 1] * 0.65f + tile.Rgb[o2 + 1] * 0.35f,
                tile.Rgb[o1 + 2] * 0.65f + tile.Rgb[o2 + 2] * 0.35f
            );
        }

        double cellStepCm = spanX / Math.Max(1, gridW - 1);
        double tileScaleCm = finalBiome == "desert" ? 950.0 : 620.0;
        for (int y = 0; y < splatH; y++)
        {
            int gy = Math.Clamp((int)Math.Round((double)y / (splatH - 1) * (gridH - 1)), 1, gridH - 2);
            double wy = minY + ((double)y / (splatH - 1)) * spanY;
            for (int x = 0; x < splatW; x++)
            {
                int gx = Math.Clamp((int)Math.Round((double)x / (splatW - 1) * (gridW - 1)), 1, gridW - 2);
                double wx = minX + ((double)x / (splatW - 1)) * spanX;
                int si = y * splatW + x;
                float r = hasC[si] ? fR[si] : defaultFallbackCol.R;
                float g = hasC[si] ? fG[si] : defaultFallbackCol.G;
                float b = hasC[si] ? fB[si] : defaultFallbackCol.B;

                // Blend biome cliff/sandstone rock tint on steep slopes!
                float dzx = (filledH[gy * gridW + gx + 1] - filledH[gy * gridW + gx - 1]) / (float)(2.0 * cellStepCm);
                float dzy = (filledH[(gy + 1) * gridW + gx] - filledH[(gy - 1) * gridW + gx]) / (float)(2.0 * cellStepCm);
                float slope = MathF.Sqrt(dzx * dzx + dzy * dzy);
                float rockMix = Math.Clamp((slope - 0.36f) * 1.7f, 0f, 0.85f);
                r = r * (1f - rockMix) + defaultRockCol.R * rockMix;
                g = g * (1f - rockMix) + defaultRockCol.G * rockMix;
                b = b * (1f - rockMix) + defaultRockCol.B * rockMix;

                // Composite REAL decoded game ground diffuse texture (T_StaticSand_03_BC, T_Cliff_Tileable_01_BC, grass, dirt) in world space!
                if (primaryTile is not null)
                {
                    var pTex = SampleTileWorld(primaryTile, wx, wy, tileScaleCm);
                    float dR = (pTex.R / primaryTile.AvgR);
                    float dG = (pTex.G / primaryTile.AvgG);
                    float dB = (pTex.B / primaryTile.AvgB);
                    float tR = pTex.R, tG = pTex.G, tB = pTex.B;
                    if (rockMix > 0.08f && rockTile is not null && rockTile != primaryTile)
                    {
                        var rkTex = SampleTileWorld(rockTile, wx, wy, tileScaleCm * 1.15);
                        dR = dR * (1f - rockMix) + (rkTex.R / rockTile.AvgR) * rockMix;
                        dG = dG * (1f - rockMix) + (rkTex.G / rockTile.AvgG) * rockMix;
                        dB = dB * (1f - rockMix) + (rkTex.B / rockTile.AvgB) * rockMix;
                        tR = tR * (1f - rockMix) + rkTex.R * rockMix;
                        tG = tG * (1f - rockMix) + rkTex.G * rockMix;
                        tB = tB * (1f - rockMix) + rkTex.B * rockMix;
                    }
                    // Blend real game texture albedo + detail modulation for crisp, authentic Dragonwilds ground!
                    float modR = r * Math.Clamp(0.48f + dR * 0.52f, 0.50f, 1.50f);
                    float modG = g * Math.Clamp(0.48f + dG * 0.52f, 0.50f, 1.50f);
                    float modB = b * Math.Clamp(0.48f + dB * 0.52f, 0.50f, 1.50f);
                    float albedoBlend = finalBiome == "desert" ? 0.52f : 0.40f;
                    r = modR * (1f - albedoBlend) + tR * albedoBlend;
                    g = modG * (1f - albedoBlend) + tG * albedoBlend;
                    b = modB * (1f - albedoBlend) + tB * albedoBlend;
                }

                // Subtle organic macro elevation/soil tone variation (zero artificial striping)
                float macroTone = (MathF.Sin((float)(wx * 0.00042)) * MathF.Cos((float)(wy * 0.00037)) +
                                   MathF.Sin((float)((wx + wy) * 0.00023))) * 4.5f;
                int hash = ((x * 73856093) ^ (y * 19349663)) & 0xFF;
                float noise = ((hash / 255f) - 0.5f) * 6.5f + macroTone;
                splatRgb[si * 3] = (byte)Math.Clamp(MathF.Round(r + noise), 14, 246);
                splatRgb[si * 3 + 1] = (byte)Math.Clamp(MathF.Round(g + noise * 0.94f), 14, 246);
                splatRgb[si * 3 + 2] = (byte)Math.Clamp(MathF.Round(b + noise * 0.86f), 14, 246);
            }
        }
        var splatPath = Path.Combine(outDir, "terrain_splat.png");
        WriteRgbPng(splatPath, splatW, splatH, splatRgb);

        // Deduplicate exact overlapping instances (e.g. Blueprint actor referenced across overlapping World Partition cells)
        var dedupSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var dedupInstances = new List<ZoneInstanceRec>(instances.Count);
        foreach (var inst in instances)
        {
            var dk = $"{inst.MeshKey}|{(int)MathF.Round(inst.X / 5f)}|{(int)MathF.Round(inst.Y / 5f)}|{(int)MathF.Round(inst.Z / 5f)}";
            if (dedupSeen.Add(dk)) dedupInstances.Add(inst);
        }
        instances = dedupInstances;

        // Rank unique meshes so 100% of ALL buildings, camps, ruins, roads, furniture/scenery props & canopy trees load (never starved by bushes!)
        var countsByMesh = instances.GroupBy(i => i.MeshKey, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Count(), StringComparer.OrdinalIgnoreCase);

        var rankedKeys = meshMetaByKey
            .Where(kv => kv.Value.Obj is not null && countsByMesh.ContainsKey(kv.Key))
            .OrderByDescending(kv =>
            {
                var nm = kv.Value.Name ?? "";
                bool isHeroProp = nm.Contains("Tent", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Flag", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Temple", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Camp", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Anvil", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Forge", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Barrel", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Fire", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Chest", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Vault", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Rune", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Torch", StringComparison.OrdinalIgnoreCase);
                bool isCanopyTree = kv.Value.Category == "trees" && (
                                  nm.Contains("Tree", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Oak", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Pine", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Willow", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Birch", StringComparison.OrdinalIgnoreCase) ||
                                  nm.Contains("Ash", StringComparison.OrdinalIgnoreCase));
                int bonus = isHeroProp ? 7000
                          : kv.Value.Category == "buildings" ? 6000
                          : kv.Value.Category == "roads" ? 4500
                          : kv.Value.Category == "scenery" ? 3600
                          : isCanopyTree ? 3200
                          : 1500;
                return bonus + countsByMesh[kv.Key];
            })
            .Take(Math.Clamp(opts.MaxZoneMeshes, 40, 800))
            .Select(kv => kv.Key)
            .ToList();

        var zoneExportOpts = new ExportOptions(
            meshFormat: EMeshFormat.Gltf2,
            meshQuality: EMeshQuality.Highest,
            texturePlatform: ETexturePlatform.DesktopMobile,
            textureFormat: ETextureFormat.Png,
            textureQuality: 80,
            materialDepth: EMaterialDepth.AllLayers,
            exportMaterials: true,
            exportMorphTargets: false,
            maxLodTriangles: 6000,
            maxTextureSize: 512
        );

        var exportedMeshes = new JObject();
        int exportedCount = 0;
        for (int mi = 0; mi < rankedKeys.Count; mi++)
        {
            var key = rankedKeys[mi];
            var meta = meshMetaByKey[key];
            if (mi % 10 == 0)
                EmitProgress("meshes", $"Extracting 3D zone assets ({mi}/{rankedKeys.Count})...", 55 + (int)(40.0 * mi / Math.Max(1, rankedKeys.Count)), 100);

            var targetSubDir = Path.Combine(meshCacheDir, key);
            string? existingGlb = Directory.Exists(targetSubDir)
                ? Directory.GetFiles(targetSubDir, "*.glb", SearchOption.AllDirectories)
                    .Concat(Directory.GetFiles(targetSubDir, "*.gltf", SearchOption.AllDirectories))
                    .FirstOrDefault()
                : null;

            if (string.IsNullOrEmpty(existingGlb) && meta.Obj is not null)
            {
                try
                {
                    Directory.CreateDirectory(targetSubDir);
                    var session = new ExportSession();
                    session.Add(meta.Obj);
                    session.RunAsync(targetSubDir, zoneExportOpts).GetAwaiter().GetResult();
                    existingGlb = Directory.GetFiles(targetSubDir, "*.glb", SearchOption.AllDirectories)
                        .Concat(Directory.GetFiles(targetSubDir, "*.gltf", SearchOption.AllDirectories))
                        .FirstOrDefault();
                }
                catch { }
            }

            if (!string.IsNullOrEmpty(existingGlb))
            {
                var rel = Path.GetRelativePath(meshCacheDir, existingGlb).Replace('\\', '/');
                exportedMeshes[key] = new JObject
                {
                    ["file"] = rel,
                    ["name"] = meta.Name,
                    ["category"] = meta.Category,
                    ["count"] = countsByMesh[key],
                };
                exportedCount++;
            }
        }

        // Prioritize 100% of buildings/ruins/tents -> roads -> scenery/props -> canopy trees -> bushes/ferns!
        // Whole-region scales up to 40,000 hardware-instanced props so EVERY placed building & prop loads with zero truncation!
        int maxInstances = opts.GridSize >= 257 ? 40000 : 16000;
        var prioritizedInstances = instances
            .Where(inst => exportedMeshes[inst.MeshKey] is not null)
            .OrderBy(inst =>
            {
                var cat = exportedMeshes[inst.MeshKey]?["category"]?.ToString() ?? "scenery";
                if (cat == "buildings") return 0;
                if (cat == "roads") return 1;
                if (cat == "scenery") return 2;
                if (cat == "trees")
                {
                    var nm = exportedMeshes[inst.MeshKey]?["name"]?.ToString() ?? "";
                    bool isBigTree = nm.Contains("Tree", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Oak", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Pine", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Willow", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Birch", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Ash", StringComparison.OrdinalIgnoreCase) ||
                                     nm.Contains("Dead", StringComparison.OrdinalIgnoreCase);
                    return isBigTree ? 3 : 4;
                }
                return 4;
            })
            .Take(maxInstances);

        var validInstances = new JArray();
        foreach (var inst in prioritizedInstances)
        {
            validInstances.Add(new JObject
            {
                ["m"] = inst.MeshKey,
                ["p"] = new JArray(Math.Round(inst.X, 1), Math.Round(inst.Y, 1), Math.Round(inst.Z, 1)),
                ["r"] = new JArray(Math.Round(inst.Pitch, 2), Math.Round(inst.Yaw, 2), Math.Round(inst.Roll, 2)),
                ["s"] = new JArray(Math.Round(inst.Sx, 3), Math.Round(inst.Sy, 3), Math.Round(inst.Sz, 3)),
            });
        }

        // Deduplicate NPCs within 50cm (preserves every unique NPC, enemy, boss & spawner across overlapping cells)
        var npcSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var npcArr = new JArray();
        foreach (var npc in npcs)
        {
            var nk = $"{npc.ClassName}|{(int)MathF.Round(npc.X / 50f)}|{(int)MathF.Round(npc.Y / 50f)}";
            if (!npcSeen.Add(nk)) continue;
            npcArr.Add(new JObject
            {
                ["name"] = npc.Name,
                ["kind"] = npc.Kind,
                ["className"] = npc.ClassName,
                ["p"] = new JArray(Math.Round(npc.X, 1), Math.Round(npc.Y, 1), Math.Round(npc.Z, 1)),
                ["yaw"] = Math.Round(npc.Yaw, 1),
            });
        }

        // Deduplicate resource nodes within 60cm & cap to 900 cleanly
        var resSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var resArr = new JArray();
        foreach (var r in resources)
        {
            var rk = $"{r.Category}|{(int)MathF.Round(r.X / 60f)}|{(int)MathF.Round(r.Y / 60f)}";
            if (!resSeen.Add(rk)) continue;
            resArr.Add(new JObject
            {
                ["name"] = r.Name,
                ["category"] = r.Category,
                ["className"] = r.ClassName,
                ["p"] = new JArray(Math.Round(r.X, 1), Math.Round(r.Y, 1), Math.Round(r.Z, 1)),
            });
            if (resArr.Count >= 900) break;
        }

        // Also infer warm firelight emitters for placed torches/campfires/braziers that lack an explicit UE5 light within 250cm!
        var dedupLights = new List<ZoneLightRec>();
        var lightSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var l in lights)
        {
            var lk = $"{(int)MathF.Round(l.X / 80f)}|{(int)MathF.Round(l.Y / 80f)}|{(int)MathF.Round(l.Z / 80f)}";
            if (lightSeen.Add(lk)) dedupLights.Add(l);
        }
        foreach (var inst in instances)
        {
            var mk = inst.MeshKey;
            bool isFlame = mk.Contains("torch", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("campfire", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("firepit", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("garou_fire", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("brazier", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("lantern", StringComparison.OrdinalIgnoreCase) ||
                           mk.Contains("candle", StringComparison.OrdinalIgnoreCase);
            if (!isFlame) continue;
            bool hasNearby = dedupLights.Any(l => MathF.Abs(l.X - inst.X) < 250f && MathF.Abs(l.Y - inst.Y) < 250f && MathF.Abs(l.Z - inst.Z) < 250f);
            if (!hasNearby)
            {
                dedupLights.Add(new ZoneLightRec
                {
                    Kind = "fire",
                    Name = mk,
                    X = inst.X,
                    Y = inst.Y,
                    Z = inst.Z + 85f,
                    R = 255, G = 166, B = 78,
                    Intensity = 4.2f,
                    RadiusCm = 950f,
                });
            }
        }
        var lightArr = new JArray();
        foreach (var l in dedupLights.Take(220))
        {
            lightArr.Add(new JObject
            {
                ["kind"] = l.Kind,
                ["name"] = l.Name,
                ["p"] = new JArray(Math.Round(l.X, 1), Math.Round(l.Y, 1), Math.Round(l.Z, 1)),
                ["c"] = new JArray(l.R, l.G, l.B),
                ["intensity"] = Math.Round(l.Intensity, 2),
                ["radius"] = Math.Round(l.RadiusCm, 0),
            });
        }

        var layersObj = new JObject();
        foreach (var kv in landscapeLayerHits.OrderByDescending(k => k.Value))
            layersObj[kv.Key] = kv.Value;

        var extractedTexObj = new JObject();
        foreach (var kv in groundTilesBySlot)
            extractedTexObj[kv.Key] = kv.Value.Name;

        var zoneDoc = new JObject
        {
            ["schema"] = "RSDW.WorldZone3D.v1",
            ["terrainTextureVersion"] = 2,
            ["biomeProfile"] = finalBiome,
            ["landscapeMaterials"] = new JArray(landscapeMaterialsSeen.OrderBy(x => x)),
            ["extractedGroundTextures"] = extractedTexObj,
            ["generatedAtUtc"] = DateTime.UtcNow.ToString("O"),
            ["bounds"] = new JObject
            {
                ["min"] = new JArray(minX, minY, opts.MinZ),
                ["max"] = new JArray(maxX, maxY, opts.MaxZ),
            },
            ["terrainHmap"] = "terrain.hmap.bin",
            ["terrainSplat"] = "terrain_splat.png",
            ["landscapeComponents"] = landscapeCompHits,
            ["splatSamples"] = splatHits,
            ["landscapeLayers"] = layersObj,
            ["meshCount"] = exportedCount,
            ["instanceCount"] = validInstances.Count,
            ["npcCount"] = npcArr.Count,
            ["resourceCount"] = resArr.Count,
            ["lightCount"] = lightArr.Count,
            ["meshes"] = exportedMeshes,
            ["instances"] = validInstances,
            ["npcs"] = npcArr,
            ["resources"] = resArr,
            ["lights"] = lightArr,
        };
        File.WriteAllText(Path.Combine(outDir, "zone.json"), zoneDoc.ToString(Formatting.None));

        EmitProgress("done", $"Extracted 3D zone ({exportedCount} meshes, {validInstances.Count} props, {resArr.Count} resource nodes, {lightArr.Count} lights, {npcArr.Count} NPCs).", 100, 100);
        return 0;
    }

    private static int RunExportUsmapSchema(CliOptions opts)
    {
        if (string.IsNullOrWhiteSpace(opts.Usmap) || !File.Exists(opts.Usmap))
            throw new ArgumentException("--usmap must point to an existing .usmap file.");
        if (string.IsNullOrWhiteSpace(opts.Output))
            throw new ArgumentException("--out is required for --export-usmap-schema.");

        TryInitializeCompression(opts.GamePaks);
        var provider = new FileUsmapTypeMappingsProvider(opts.Usmap);
        var mappings = provider.MappingsForGame;
        if (mappings == null)
            throw new InvalidOperationException("Failed to load type mappings from .usmap file.");

        var structsOut = new JObject();
        var enumsOut = new JObject();

        bool IsBuildingRelevant(string name) =>
            Regex.IsMatch(name, @"Build|Piece|Snap|Recipe|Crafting|Resource|Category|Placement|Stability|Shelter|Furniture|Prop|Decoration|DominionDataAsset|ItemData|ResourceRequirement|DataTableRowHandle", RegexOptions.IgnoreCase);

        foreach (var kv in mappings.Enums)
        {
            if (!IsBuildingRelevant(kv.Key)) continue;
            var arr = new JArray();
            foreach (var ev in kv.Value.OrderBy(p => p.Key))
            {
                arr.Add(new JObject { ["value"] = ev.Key, ["name"] = ev.Value });
            }
            enumsOut[kv.Key] = arr;
        }

        // Collect relevant structs + their super-chains
        var wantedStructs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var key in mappings.Types.Keys)
        {
            if (IsBuildingRelevant(key)) wantedStructs.Add(key);
        }
        var queue = new Queue<string>(wantedStructs);
        while (queue.Count > 0)
        {
            var cur = queue.Dequeue();
            if (!mappings.Types.TryGetValue(cur, out var st)) continue;
            if (!string.IsNullOrWhiteSpace(st.SuperType) && wantedStructs.Add(st.SuperType))
                queue.Enqueue(st.SuperType);
            foreach (var prop in st.Properties.Values)
            {
                var stName = prop.MappingType.StructType;
                if (!string.IsNullOrWhiteSpace(stName) && wantedStructs.Add(stName))
                    queue.Enqueue(stName);
                var enName = prop.MappingType.EnumName;
                if (!string.IsNullOrWhiteSpace(enName) && !enumsOut.ContainsKey(enName) && mappings.Enums.TryGetValue(enName, out var enMap))
                {
                    var arr = new JArray();
                    foreach (var ev in enMap.OrderBy(p => p.Key))
                        arr.Add(new JObject { ["value"] = ev.Key, ["name"] = ev.Value });
                    enumsOut[enName] = arr;
                }
            }
        }

        foreach (var name in wantedStructs.OrderBy(s => s, StringComparer.OrdinalIgnoreCase))
        {
            if (!mappings.Types.TryGetValue(name, out var st)) continue;
            var propsArr = new JArray();
            foreach (var pkv in st.Properties.OrderBy(p => p.Key))
            {
                var p = pkv.Value;
                var mt = p.MappingType;
                propsArr.Add(new JObject
                {
                    ["index"] = pkv.Key,
                    ["name"] = p.Name,
                    ["type"] = mt.Type ?? "Unknown",
                    ["structName"] = mt.StructType,
                    ["enumName"] = mt.EnumName,
                    ["innerType"] = mt.InnerType?.Type,
                    ["innerStruct"] = mt.InnerType?.StructType,
                    ["innerEnum"] = mt.InnerType?.EnumName,
                    ["isEnum"] = !string.IsNullOrEmpty(mt.EnumName),
                    ["arraySize"] = p.ArraySize,
                });
            }
            structsOut[name] = new JObject
            {
                ["name"] = st.Name,
                ["superType"] = st.SuperType,
                ["properties"] = propsArr,
            };
        }

        var result = new JObject
        {
            ["schema"] = "RSDWBaseBuilder.UsmapSchema.v1",
            ["usmapFile"] = Path.GetFileName(opts.Usmap),
            ["generatedAtUtc"] = DateTime.UtcNow.ToString("O"),
            ["totalTypesInUsmap"] = mappings.Types.Count,
            ["totalEnumsInUsmap"] = mappings.Enums.Count,
            ["structs"] = structsOut,
            ["enums"] = enumsOut,
        };

        var outPath = Path.GetFullPath(opts.Output);
        Directory.CreateDirectory(Path.GetDirectoryName(outPath) ?? ".");
        File.WriteAllText(outPath, result.ToString(Formatting.Indented));
        Console.WriteLine($"Exported usmap schema: {structsOut.Count} structs, {enumsOut.Count} enums -> {outPath}");
        return 0;
    }

    private sealed class CliOptions
    {
        public string? Input { get; private set; }
        public string? InputStem { get; private set; }
        public string? Output { get; private set; }
        public string? Usmap { get; private set; }
        public string? GamePaks { get; private set; }
        public List<string> DepPaks { get; } = new();
        public string? KitName { get; private set; }
        public string? KitId { get; private set; }
        public bool IncludeVanilla { get; private set; }
        public bool IncludeLooseMeshes { get; private set; }
        public bool ExportWorldMap { get; private set; }
        public bool ExportLevelHeightmap { get; private set; }
        public bool ExportZone { get; private set; }
        public bool ExportUsmapSchema { get; private set; }
        public string? MeshCacheDir { get; private set; }
        public string? ZoneHint { get; private set; }
        public int MaxZoneMeshes { get; private set; } = 120;
        public string? LevelPath { get; private set; }
        public float OriginX { get; private set; }
        public float OriginY { get; private set; }
        public float OriginZ { get; private set; }
        public double BoundsMinX { get; private set; } = -50000;
        public double BoundsMinY { get; private set; } = -50000;
        public double BoundsMaxX { get; private set; } = 50000;
        public double BoundsMaxY { get; private set; } = 50000;
        public float MinZ { get; private set; } = -30000f;
        public float MaxZ { get; private set; } = 30000f;
        public int GridSize { get; private set; } = 257;
        public List<string> MapTextures { get; } = new();
        public string? InspectFilter { get; private set; }
        public bool ShowHelp { get; private set; }

        public static CliOptions Parse(string[] args)
        {
            var opts = new CliOptions();
            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i])
                {
                    case "-h":
                    case "--help":
                        opts.ShowHelp = true;
                        break;
                    case "--input":
                        opts.Input = NextArg(args, ref i, "--input");
                        break;
                    case "--input-stem":
                        opts.InputStem = NextArg(args, ref i, "--input-stem");
                        break;
                    case "--out":
                        opts.Output = NextArg(args, ref i, "--out");
                        break;
                    case "--usmap":
                        opts.Usmap = NextArg(args, ref i, "--usmap");
                        break;
                    case "--game-paks":
                        opts.GamePaks = NextArg(args, ref i, "--game-paks");
                        break;
                    case "--dep-paks":
                        opts.DepPaks.Add(NextArg(args, ref i, "--dep-paks"));
                        break;
                    case "--kit-name":
                        opts.KitName = NextArg(args, ref i, "--kit-name");
                        break;
                    case "--kit-id":
                        opts.KitId = NextArg(args, ref i, "--kit-id");
                        break;
                    case "--include-vanilla":
                        opts.IncludeVanilla = true;
                        break;
                    case "--include-loose-meshes":
                        opts.IncludeLooseMeshes = true;
                        break;
                    case "--export-world-map":
                        opts.ExportWorldMap = true;
                        break;
                    case "--export-level-heightmap":
                        opts.ExportLevelHeightmap = true;
                        break;
                    case "--export-zone":
                        opts.ExportZone = true;
                        break;
                    case "--mesh-cache":
                        opts.MeshCacheDir = NextArg(args, ref i, "--mesh-cache");
                        break;
                    case "--zone-hint":
                        opts.ZoneHint = NextArg(args, ref i, "--zone-hint");
                        break;
                    case "--max-meshes":
                        opts.MaxZoneMeshes = int.Parse(NextArg(args, ref i, "--max-meshes"), System.Globalization.CultureInfo.InvariantCulture);
                        break;
                    case "--export-usmap-schema":
                        opts.ExportUsmapSchema = true;
                        break;
                    case "--level":
                        opts.LevelPath = NextArg(args, ref i, "--level");
                        break;
                    case "--origin":
                    {
                        var parts = NextArg(args, ref i, "--origin").Split(',');
                        if (parts.Length >= 3)
                        {
                            opts.OriginX = float.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture);
                            opts.OriginY = float.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
                            opts.OriginZ = float.Parse(parts[2], System.Globalization.CultureInfo.InvariantCulture);
                        }
                        break;
                    }
                    case "--bounds":
                    {
                        var parts = NextArg(args, ref i, "--bounds").Split(',');
                        if (parts.Length >= 4)
                        {
                            opts.BoundsMinX = double.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture);
                            opts.BoundsMinY = double.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
                            opts.BoundsMaxX = double.Parse(parts[2], System.Globalization.CultureInfo.InvariantCulture);
                            opts.BoundsMaxY = double.Parse(parts[3], System.Globalization.CultureInfo.InvariantCulture);
                        }
                        break;
                    }
                    case "--z-range":
                    {
                        var parts = NextArg(args, ref i, "--z-range").Split(',');
                        if (parts.Length >= 2)
                        {
                            opts.MinZ = float.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture);
                            opts.MaxZ = float.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
                        }
                        break;
                    }
                    case "--grid":
                        opts.GridSize = int.Parse(NextArg(args, ref i, "--grid"), System.Globalization.CultureInfo.InvariantCulture);
                        break;
                    case "--map-tex":
                        opts.MapTextures.Add(NextArg(args, ref i, "--map-tex"));
                        break;
                    case "--inspect":
                        opts.InspectFilter = NextArg(args, ref i, "--inspect");
                        break;
                }
            }
            return opts;
        }

        private static string NextArg(string[] args, ref int i, string flag)
        {
            if (i + 1 >= args.Length) throw new ArgumentException($"Missing value for {flag}");
            return args[++i];
        }

        public void Validate()
        {
            if (string.IsNullOrWhiteSpace(Input) || !Directory.Exists(Input))
                throw new ArgumentException("--input must point to an existing directory.");
            if (string.IsNullOrWhiteSpace(Output))
                throw new ArgumentException("--out is required.");
        }
    }
}
