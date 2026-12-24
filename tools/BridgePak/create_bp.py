import unreal

PACKAGE_PATH = "/Game/Mods/RSDWBuilderBridge"
ASSET_NAME = "BPFL_RSDWBuilderBridge"
FULL_PATH = f"{PACKAGE_PATH}/{ASSET_NAME}"

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
editor_asset_lib = unreal.EditorAssetLibrary

if editor_asset_lib.does_asset_exist(FULL_PATH):
    editor_asset_lib.delete_asset(FULL_PATH)

factory = unreal.BlueprintFunctionLibraryFactory()
bp = asset_tools.create_asset(ASSET_NAME, PACKAGE_PATH, unreal.Blueprint, factory)
if not bp:
    raise RuntimeError(f"Failed to create BlueprintFunctionLibrary at {FULL_PATH}")

# Compile and save cleanly so UE 5.6.1 Cook emits a valid, zero-dependency BlueprintFunctionLibrary
unreal.BlueprintEditorLibrary.compile_blueprint(bp)
saved = editor_asset_lib.save_asset(FULL_PATH, only_if_is_dirty=False)
if not saved:
    raise RuntimeError(f"Failed to save {FULL_PATH}")

# Also create a passive non-ticking, hidden transient Actor Blueprint (BP_RSDWBuilderBridge)
ACTOR_NAME = "BP_RSDWBuilderBridge"
ACTOR_PATH = f"{PACKAGE_PATH}/{ACTOR_NAME}"
if editor_asset_lib.does_asset_exist(ACTOR_PATH):
    editor_asset_lib.delete_asset(ACTOR_PATH)

actor_factory = unreal.BlueprintFactory()
actor_factory.set_editor_property("parent_class", unreal.Actor)
actor_bp = asset_tools.create_asset(ACTOR_NAME, PACKAGE_PATH, unreal.Blueprint, actor_factory)
if not actor_bp:
    raise RuntimeError(f"Failed to create Actor Blueprint at {ACTOR_PATH}")

unreal.BlueprintEditorLibrary.compile_blueprint(actor_bp)
try:
    gen_cls = unreal.load_class(None, f"{ACTOR_PATH}.{ACTOR_NAME}_C")
    if gen_cls:
        cdo = unreal.get_default_object(gen_cls)
        if cdo:
            cdo.set_editor_property("hidden", True)
            cdo.set_editor_property("can_be_damaged", False)
            tick_fn = cdo.get_editor_property("primary_actor_tick")
            if tick_fn:
                tick_fn.set_editor_property("can_ever_tick", False)
                tick_fn.set_editor_property("start_with_tick_enabled", False)
                cdo.set_editor_property("primary_actor_tick", tick_fn)
except Exception as exc:
    unreal.log_warning(f"CDO property note: {exc}")

unreal.BlueprintEditorLibrary.compile_blueprint(actor_bp)
if not editor_asset_lib.save_asset(ACTOR_PATH, only_if_is_dirty=False):
    raise RuntimeError(f"Failed to save {ACTOR_PATH}")

unreal.log("BRIDGE_BP_CREATE_OK")
