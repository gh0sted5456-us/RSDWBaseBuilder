#pragma once
// Reflected UE5 Actor, Ground-Trace & StaticMeshActor Decorative Item Spawning (RSDWBuilderBridge v3.0.3)
// * Decorative `items[]` spawn as pure `/Script/Engine.StaticMeshActor` using `ItemData.StaticMesh`
//   (ZERO WorldItemRuntimeCache / MagneticComponent / InteractionComponent side effects — never breaks item pickup!).
// * `actors[]` (e.g. scaled `BP_T2_Door_C`) spawn via `GameplayStatics::BeginDeferredActorSpawnFromClass` + `FinishSpawningActor`.
// * Ground-snapping uses reflected `UKismetSystemLibrary::LineTraceSingle` so buildings always rest solidly on terrain!

struct ReflectedGameplayStaticsSpawnFns
{
    bool probed = false;
    bool valid = false;
    RC::Unreal::UObject* gps = nullptr;

    // BeginDeferredActorSpawnFromClass
    RC::Unreal::UFunction* fn_begin = nullptr;
    uint16_t begin_sz = 0;
    int32_t begin_wc_off = -1;
    int32_t begin_cls_off = -1;
    int32_t begin_tf_off = -1;
    TransformLayout begin_tf_layout{};
    int32_t begin_coll_off = -1;
    int32_t begin_owner_off = -1;
    int32_t begin_scale_method_off = -1;
    int32_t begin_ret_off = -1;

    // FinishSpawningActor
    RC::Unreal::UFunction* fn_finish = nullptr;
    uint16_t finish_sz = 0;
    int32_t finish_actor_off = -1;
    int32_t finish_tf_off = -1;
    TransformLayout finish_tf_layout{};
    int32_t finish_scale_method_off = -1;
    int32_t finish_ret_off = -1;

    // Cached /Script/Engine.StaticMeshActor class pointer (zero repeated path lookups per decorative prop!)
    RC::Unreal::UClass* static_mesh_actor_cls = nullptr;
};

ReflectedGameplayStaticsSpawnFns g_gps_spawn_fns{};
bool g_logged_static_mesh_item_once = false;

void clear_actor_spawn_caches()
{
    g_gps_spawn_fns = {};
}

bool ensure_gps_spawn_fns_reflected()
{
    if (g_gps_spawn_fns.probed)
    {
        if (g_gps_spawn_fns.valid && is_valid_obj(g_gps_spawn_fns.gps) &&
            is_valid_obj(g_gps_spawn_fns.fn_begin) && is_valid_obj(g_gps_spawn_fns.fn_finish))
            return true;
        g_gps_spawn_fns = {};
    }
    g_gps_spawn_fns.probed = true;

    auto* gps = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Script/Engine.Default__GameplayStatics", false, false);
    if (!is_valid_obj(gps)) return false;

    auto* fn_begin = gps->GetFunctionByNameInChain(L"BeginDeferredActorSpawnFromClass");
    auto* fn_finish = gps->GetFunctionByNameInChain(L"FinishSpawningActor");
    if (!is_valid_obj(fn_begin) || !is_valid_obj(fn_finish)) return false;

    g_gps_spawn_fns.gps = gps;
    g_gps_spawn_fns.fn_begin = fn_begin;
    g_gps_spawn_fns.begin_sz = fn_begin->GetParmsSize();
    g_gps_spawn_fns.fn_finish = fn_finish;
    g_gps_spawn_fns.finish_sz = fn_finish->GetParmsSize();

    for (RC::Unreal::FField* f = fn_begin->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
        int32_t off = p->GetOffset_Internal();

        if (pn == "returnvalue") g_gps_spawn_fns.begin_ret_off = off;
        else if (pn.find("worldcontext") != std::string::npos) g_gps_spawn_fns.begin_wc_off = off;
        else if (pn.find("actorclass") != std::string::npos || cn == "ClassProperty") g_gps_spawn_fns.begin_cls_off = off;
        else if (pn.find("transform") != std::string::npos && cn == "StructProperty")
        {
            g_gps_spawn_fns.begin_tf_off = off;
            auto* sp = static_cast<RC::Unreal::FStructProperty*>(p);
            inspect_transform_struct(sp->GetStruct().ObjectPtr, g_gps_spawn_fns.begin_tf_layout);
        }
        else if (pn.find("collision") != std::string::npos) g_gps_spawn_fns.begin_coll_off = off;
        else if (pn == "owner") g_gps_spawn_fns.begin_owner_off = off;
        else if (pn.find("scale") != std::string::npos && (cn == "EnumProperty" || cn == "ByteProperty"))
            g_gps_spawn_fns.begin_scale_method_off = off;
    }

    for (RC::Unreal::FField* f = fn_finish->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
        int32_t off = p->GetOffset_Internal();

        if (pn == "returnvalue") g_gps_spawn_fns.finish_ret_off = off;
        else if (pn == "actor") g_gps_spawn_fns.finish_actor_off = off;
        else if (pn.find("transform") != std::string::npos && cn == "StructProperty")
        {
            g_gps_spawn_fns.finish_tf_off = off;
            auto* sp = static_cast<RC::Unreal::FStructProperty*>(p);
            inspect_transform_struct(sp->GetStruct().ObjectPtr, g_gps_spawn_fns.finish_tf_layout);
        }
        else if (pn.find("scale") != std::string::npos && (cn == "EnumProperty" || cn == "ByteProperty"))
            g_gps_spawn_fns.finish_scale_method_off = off;
    }

    g_gps_spawn_fns.valid =
        g_gps_spawn_fns.begin_sz > 0 && g_gps_spawn_fns.begin_sz <= 512 &&
        g_gps_spawn_fns.begin_wc_off >= 0 && g_gps_spawn_fns.begin_cls_off >= 0 &&
        g_gps_spawn_fns.begin_tf_off >= 0 && g_gps_spawn_fns.begin_ret_off >= 0 &&
        g_gps_spawn_fns.finish_sz > 0 && g_gps_spawn_fns.finish_sz <= 512 &&
        g_gps_spawn_fns.finish_actor_off >= 0 && g_gps_spawn_fns.finish_tf_off >= 0;

    std::wostringstream log;
    log << L"Reflected GameplayStatics spawn -> begin=" << g_gps_spawn_fns.begin_sz
        << L"B finish=" << g_gps_spawn_fns.finish_sz << L"B valid=" << (g_gps_spawn_fns.valid ? L"true" : L"false");
    log_info(log.str());
    return g_gps_spawn_fns.valid;
}

// Reflected vertical ground trace via UKismetSystemLibrary::LineTraceSingle so prefabs
// always sit solidly on terrain (even when spawned 4.5m ahead on uneven ground or slopes!).
bool trace_ground_z_at(RC::Unreal::UObject* pc, double x, double y, double ref_z, double& out_hit_z)
{
    if (!is_valid_obj(pc)) return false;
    auto* ksl = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Script/Engine.Default__KismetSystemLibrary", false, false);
    if (!is_valid_obj(ksl)) return false;
    auto* fn = ksl->GetFunctionByNameInChain(L"LineTraceSingle");
    if (!is_valid_obj(fn)) return false;
    uint16_t psz = fn->GetParmsSize();
    if (psz == 0 || psz > 1024) return false;

    int32_t wc_off = -1, start_off = -1, start_sz = 24, end_off = -1, end_sz = 24;
    int32_t chan_off = -1, hit_off = -1, hit_impact_off = -1, hit_impact_sz = 24;
    RC::Unreal::FBoolProperty* ignore_self_prop = nullptr;
    RC::Unreal::FBoolProperty* ret_prop = nullptr;
    int32_t ret_off = -1;

    for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
        int32_t off = p->GetOffset_Internal();
        int32_t sz = p->GetElementSize();

        if (pn.find("worldcontext") != std::string::npos) wc_off = off;
        else if (pn == "start") { start_off = off; start_sz = sz; }
        else if (pn == "end") { end_off = off; end_sz = sz; }
        else if (pn == "tracechannel") chan_off = off;
        else if (pn == "bignoreself" && cn == "BoolProperty") ignore_self_prop = static_cast<RC::Unreal::FBoolProperty*>(p);
        else if (pn == "returnvalue") { ret_off = off; if (cn == "BoolProperty") ret_prop = static_cast<RC::Unreal::FBoolProperty*>(p); }
        else if (pn == "outhit" && cn == "StructProperty")
        {
            hit_off = off;
            auto* sp = static_cast<RC::Unreal::FStructProperty*>(p);
            auto* st = sp->GetStruct().ObjectPtr;
            if (is_valid_obj(st))
            {
                for (RC::Unreal::FField* hf = st->GetChildProperties(); hf != nullptr; hf = hf->Next())
                {
                    auto* hp = static_cast<RC::Unreal::FProperty*>(hf);
                    std::string hn = to_lower_ascii(wide_to_utf8(hp->GetName()));
                    if (hn == "impactpoint" || (hit_impact_off < 0 && hn == "location"))
                    {
                        hit_impact_off = hp->GetOffset_Internal();
                        hit_impact_sz = hp->GetElementSize();
                    }
                }
            }
        }
    }

    if (wc_off < 0 || start_off < 0 || end_off < 0 || hit_off < 0 || hit_impact_off < 0 || ret_off < 0)
        return false;

    alignas(32) uint8_t buf[1024]{};
    safe_init_fn_params(fn, buf, psz);
    std::memcpy(buf + wc_off, &pc, sizeof(pc));

    auto write_vec = [&](int32_t off, int32_t sz, double vx, double vy, double vz) {
        if (sz >= 24) { double v[3] = { vx, vy, vz }; std::memcpy(buf + off, v, 24); }
        else if (sz >= 12) { float v[3] = { (float)vx, (float)vy, (float)vz }; std::memcpy(buf + off, v, 12); }
    };
    write_vec(start_off, start_sz, x, y, ref_z + 600.0);
    write_vec(end_off, end_sz, x, y, ref_z - 1500.0);
    if (chan_off >= 0) buf[chan_off] = 0; // TraceTypeQuery1 (Visibility)
    if (ignore_self_prop)
    {
        int32_t ioff = ignore_self_prop->GetOffset_Internal();
        if (ioff >= 0 && ioff < (int32_t)psz) ignore_self_prop->SetPropertyValue(buf + ioff, true);
    }

    bool ok = safe_process_event(ksl, fn, buf);
    bool hit = false;
    if (ok && ret_off >= 0 && ret_off < (int32_t)psz)
    {
        if (ret_prop) hit = (buf[ret_off + ret_prop->GetByteOffset()] & ret_prop->GetByteMask()) != 0;
        else hit = (buf[ret_off] != 0);
    }
    if (hit)
    {
        const uint8_t* hp = buf + hit_off + hit_impact_off;
        if (hit_impact_sz >= 24)
        {
            double v[3]{};
            std::memcpy(v, hp, 24);
            out_hit_z = v[2];
        }
        else
        {
            float v[3]{};
            std::memcpy(v, hp, 12);
            out_hit_z = (double)v[2];
        }
    }
    safe_destroy_fn_params(fn, buf, psz);
    return hit && std::isfinite(out_hit_z);
}

// Loads any TSoftObjectPtr<T> property directly via UKismetSystemLibrary::LoadAsset_Blocking
// (used on-demand to resolve ItemData.StaticMesh -> UStaticMesh* right before SetStaticMesh!).
RC::Unreal::UObject* load_soft_object_property_blocking(RC::Unreal::UObject* owner_obj, const wchar_t* prop_name)
{
    if (!is_valid_obj(owner_obj) || !prop_name) return nullptr;
    auto* prop = owner_obj->GetPropertyByNameInChain(prop_name);
    if (!prop) return nullptr;
    void* val_ptr = owner_obj->GetValuePtrByPropertyNameInChain(prop_name);
    if (!val_ptr) return nullptr;
    int32_t prop_sz = prop->GetElementSize();
    if (prop_sz <= 0 || prop_sz > 128) return nullptr;

    auto* ksl = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Script/Engine.Default__KismetSystemLibrary", false, false);
    if (!is_valid_obj(ksl)) return nullptr;
    auto* fn_load = ksl->GetFunctionByNameInChain(L"LoadAsset_Blocking");
    if (!is_valid_obj(fn_load)) return nullptr;
    uint16_t sz_load = fn_load->GetParmsSize();
    if (sz_load == 0 || sz_load > 256) return nullptr;

    int32_t in_off = -1, in_sz = 0, ret_off = -1;
    for (RC::Unreal::FField* f = fn_load->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        if (pn == "returnvalue") ret_off = p->GetOffset_Internal();
        else if (in_off < 0) { in_off = p->GetOffset_Internal(); in_sz = p->GetElementSize(); }
    }
    if (in_off < 0 || ret_off < 0 || in_sz != prop_sz) return nullptr;

    alignas(16) uint8_t buf[256]{};
    safe_init_fn_params(fn_load, buf, sz_load);
    std::memcpy(buf + in_off, val_ptr, (size_t)prop_sz);
    bool ok = safe_process_event(ksl, fn_load, buf);
    std::memset(buf + in_off, 0, (size_t)prop_sz);
    RC::Unreal::UObject* loaded = nullptr;
    if (ok) std::memcpy(&loaded, buf + ret_off, sizeof(loaded));
    safe_destroy_fn_params(fn_load, buf, sz_load);
    return is_valid_obj(loaded) ? loaded : nullptr;
}

// Reflected blocking load fallback via UKismetSystemLibrary when an actor Blueprint or ItemData isn't in GUObjectArray yet.
RC::Unreal::UObject* load_asset_or_class_blocking(const std::string& raw_object_path, bool load_class)
{
    if (raw_object_path.empty()) return nullptr;
    std::string clean_path = raw_object_path;
    size_t sp = clean_path.find(' ');
    if (sp != std::string::npos) clean_path = clean_path.substr(sp + 1);
    if (clean_path.empty() || clean_path[0] != '/') return nullptr;

    std::wstring wpath = utf8_to_wide(clean_path);
    if (auto* found = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, wpath.c_str(), false, false))
    {
        if (is_valid_obj(found)) return found;
    }

    auto* ksl = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Script/Engine.Default__KismetSystemLibrary", false, false);
    if (!is_valid_obj(ksl)) return nullptr;

    auto* fn_make = ksl->GetFunctionByNameInChain(load_class ? L"MakeSoftClassPath" : L"MakeSoftObjectPath");
    auto* fn_conv = ksl->GetFunctionByNameInChain(load_class ? L"Conv_SoftClassPathToSoftClassRef" : L"Conv_SoftObjPathToSoftObjRef");
    auto* fn_load = ksl->GetFunctionByNameInChain(load_class ? L"LoadClassAsset_Blocking" : L"LoadAsset_Blocking");
    if (!is_valid_obj(fn_make) || !is_valid_obj(fn_conv) || !is_valid_obj(fn_load)) return nullptr;

    uint16_t sz_make = fn_make->GetParmsSize();
    uint16_t sz_conv = fn_conv->GetParmsSize();
    uint16_t sz_load = fn_load->GetParmsSize();
    if (sz_make == 0 || sz_make > 256 || sz_conv == 0 || sz_conv > 256 || sz_load == 0 || sz_load > 256) return nullptr;

    int32_t make_in_off = -1, make_ret_off = -1, make_ret_sz = 0;
    for (RC::Unreal::FField* f = fn_make->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        if (pn == "returnvalue") { make_ret_off = p->GetOffset_Internal(); make_ret_sz = p->GetElementSize(); }
        else if (make_in_off < 0) make_in_off = p->GetOffset_Internal();
    }
    if (make_in_off < 0 || make_ret_off < 0 || make_ret_sz <= 0) return nullptr;

    struct RawFStringIn { const wchar_t* Data; int32_t Num; int32_t Max; };
    std::vector<wchar_t> wbuf(wpath.begin(), wpath.end());
    wbuf.push_back(L'\0');

    alignas(16) uint8_t b_make[256]{};
    safe_init_fn_params(fn_make, b_make, sz_make);
    RawFStringIn fin{ wbuf.data(), (int32_t)wbuf.size(), (int32_t)wbuf.size() };
    std::memcpy(b_make + make_in_off, &fin, sizeof(fin));
    bool ok1 = safe_process_event(ksl, fn_make, b_make);
    std::memset(b_make + make_in_off, 0, sizeof(fin));
    if (!ok1)
    {
        safe_destroy_fn_params(fn_make, b_make, sz_make);
        return nullptr;
    }

    int32_t conv_in_off = -1, conv_in_sz = 0, conv_ret_off = -1, conv_ret_sz = 0;
    for (RC::Unreal::FField* f = fn_conv->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        if (pn == "returnvalue") { conv_ret_off = p->GetOffset_Internal(); conv_ret_sz = p->GetElementSize(); }
        else if (conv_in_off < 0) { conv_in_off = p->GetOffset_Internal(); conv_in_sz = p->GetElementSize(); }
    }
    if (conv_in_off < 0 || conv_ret_off < 0 || conv_in_sz != make_ret_sz)
    {
        safe_destroy_fn_params(fn_make, b_make, sz_make);
        return nullptr;
    }

    alignas(16) uint8_t b_conv[256]{};
    safe_init_fn_params(fn_conv, b_conv, sz_conv);
    std::memcpy(b_conv + conv_in_off, b_make + make_ret_off, (size_t)make_ret_sz);
    bool ok2 = safe_process_event(ksl, fn_conv, b_conv);
    std::memset(b_conv + conv_in_off, 0, (size_t)make_ret_sz);
    safe_destroy_fn_params(fn_make, b_make, sz_make);
    if (!ok2)
    {
        safe_destroy_fn_params(fn_conv, b_conv, sz_conv);
        return nullptr;
    }

    int32_t load_in_off = -1, load_in_sz = 0, load_ret_off = -1;
    for (RC::Unreal::FField* f = fn_load->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        if (pn == "returnvalue") load_ret_off = p->GetOffset_Internal();
        else if (load_in_off < 0) { load_in_off = p->GetOffset_Internal(); load_in_sz = p->GetElementSize(); }
    }
    RC::Unreal::UObject* loaded = nullptr;
    if (load_in_off >= 0 && load_ret_off >= 0 && load_in_sz == conv_ret_sz)
    {
        alignas(16) uint8_t b_load[256]{};
        safe_init_fn_params(fn_load, b_load, sz_load);
        std::memcpy(b_load + load_in_off, b_conv + conv_ret_off, (size_t)conv_ret_sz);
        bool ok3 = safe_process_event(ksl, fn_load, b_load);
        std::memset(b_load + load_in_off, 0, (size_t)conv_ret_sz);
        if (ok3) std::memcpy(&loaded, b_load + load_ret_off, sizeof(loaded));
        safe_destroy_fn_params(fn_load, b_load, sz_load);
    }
    safe_destroy_fn_params(fn_conv, b_conv, sz_conv);
    return is_valid_obj(loaded) ? loaded : nullptr;
}

RC::Unreal::UObject* get_object_prop_safe(RC::Unreal::UObject* obj, const wchar_t* prop_name)
{
    if (!is_valid_obj(obj) || !prop_name) return nullptr;
    auto* prop = obj->GetPropertyByNameInChain(prop_name);
    if (!prop) return nullptr;
    std::string cn = prop->ClassPrivate() ? wide_to_utf8(prop->ClassPrivate()->GetName()) : "";
    if (cn != "ObjectProperty") return nullptr;
    void* ptr = obj->GetValuePtrByPropertyNameInChain(prop_name);
    if (!ptr) return nullptr;
    RC::Unreal::UObject* out = *reinterpret_cast<RC::Unreal::UObject**>(ptr);
    return is_valid_obj(out) ? out : nullptr;
}

void call_set_actor_scale3d(RC::Unreal::UObject* actor, double sx, double sy, double sz)
{
    if (!is_valid_obj(actor)) return;
    auto* fn = actor->GetFunctionByNameInChain(L"SetActorScale3D");
    if (!is_valid_obj(fn)) return;
    uint16_t psz = fn->GetParmsSize();
    if (psz < 12 || psz > 64) return;
    alignas(16) uint8_t buf[64]{};
    safe_init_fn_params(fn, buf, psz);
    int32_t voff = 0, vsz = 24;
    if (auto* f = fn->GetChildProperties())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        voff = p->GetOffset_Internal();
        vsz = p->GetElementSize();
    }
    if (vsz >= 24 && voff + 24 <= (int32_t)psz)
    {
        double v[3] = { sx, sy, sz };
        std::memcpy(buf + voff, v, 24);
    }
    else if (vsz >= 12 && voff + 12 <= (int32_t)psz)
    {
        float v[3] = { (float)sx, (float)sy, (float)sz };
        std::memcpy(buf + voff, v, 12);
    }
    safe_process_event(actor, fn, buf);
    safe_destroy_fn_params(fn, buf, psz);
}

void call_bool_setter(RC::Unreal::UObject* obj, const wchar_t* fn_name, bool val)
{
    if (!is_valid_obj(obj)) return;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return;
    uint16_t psz = fn->GetParmsSize();
    if (psz == 0 || psz > 64) return;
    alignas(16) uint8_t buf[64]{};
    safe_init_fn_params(fn, buf, psz);
    for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
        if (cn == "BoolProperty")
        {
            int32_t off = p->GetOffset_Internal();
            if (off >= 0 && off < (int32_t)psz)
                static_cast<RC::Unreal::FBoolProperty*>(p)->SetPropertyValue(buf + off, val);
            break;
        }
    }
    safe_process_event(obj, fn, buf);
    safe_destroy_fn_params(fn, buf, psz);
}

void call_byte_setter(RC::Unreal::UObject* obj, const wchar_t* fn_name, uint8_t val)
{
    if (!is_valid_obj(obj)) return;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return;
    uint16_t psz = fn->GetParmsSize();
    if (psz == 0 || psz > 32) return;
    alignas(16) uint8_t buf[32]{};
    safe_init_fn_params(fn, buf, psz);
    buf[0] = val;
    safe_process_event(obj, fn, buf);
    safe_destroy_fn_params(fn, buf, psz);
}

bool call_set_static_mesh(RC::Unreal::UObject* mesh_comp, RC::Unreal::UObject* static_mesh)
{
    if (!is_valid_obj(mesh_comp) || !is_valid_obj(static_mesh)) return false;
    auto* fn = mesh_comp->GetFunctionByNameInChain(L"SetStaticMesh");
    if (!is_valid_obj(fn)) return false;
    uint16_t psz = fn->GetParmsSize();
    if (psz < 8 || psz > 64) return false;
    int32_t mesh_off = -1, ret_off = -1;
    for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* p = static_cast<RC::Unreal::FProperty*>(f);
        std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
        if (pn == "returnvalue") ret_off = p->GetOffset_Internal();
        else if (mesh_off < 0) mesh_off = p->GetOffset_Internal();
    }
    if (mesh_off < 0) return false;
    alignas(16) uint8_t buf[64]{};
    safe_init_fn_params(fn, buf, psz);
    std::memcpy(buf + mesh_off, &static_mesh, sizeof(static_mesh));
    bool ok = safe_process_event(mesh_comp, fn, buf);
    bool ret = ok;
    if (ok && ret_off >= 0 && ret_off < (int32_t)psz) ret = (buf[ret_off] != 0);
    safe_destroy_fn_params(fn, buf, psz);
    return ret;
}

struct SpawnActorEntry
{
    bool is_world_item = false;
    RC::Unreal::UClass* actor_class = nullptr;
    RC::Unreal::UObject* item_data = nullptr;
    std::string actor_class_path;
    std::string item_data_path;
    int32_t count = 1;
    double x = 0, y = 0, z = 0;
    double pitch = 0, yaw = 0, roll = 0;
    double scale_x = 1, scale_y = 1, scale_z = 1;
    std::string debug_name;
};

bool spawn_single_actor_or_item(
    RC::Unreal::UObject* pc,
    const SpawnActorEntry& e,
    unsigned long& out_exc,
    RC::Unreal::UObject** out_actor = nullptr,
    std::unordered_map<RC::Unreal::UObject*, RC::Unreal::UObject*>* item_mesh_cache = nullptr)
{
    out_exc = 0;
    if (out_actor) *out_actor = nullptr;
    if (!is_valid_obj(pc) || !ensure_gps_spawn_fns_reflected()) return false;
    auto& g = g_gps_spawn_fns;

    // For decorative `items[]`, spawn pure `/Script/Engine.StaticMeshActor` instead of `BP_RuntimeSpawnedWorldItem_C`!
    // That gives the exact 3D mesh at exact rot/scale with ZERO WorldItemRuntimeCache / MagneticComponent /
    // InteractionComponent side effects (never blocks picking up real items, never expires, never falls!).
    RC::Unreal::UClass* spawn_cls = e.actor_class;
    RC::Unreal::UObject* item_static_mesh = nullptr;
    if (e.is_world_item)
    {
        if (!is_valid_obj(g.static_mesh_actor_cls))
        {
            auto* sma = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
                nullptr, L"/Script/Engine.StaticMeshActor", false, false);
            g.static_mesh_actor_cls = is_valid_obj(sma) ? reinterpret_cast<RC::Unreal::UClass*>(sma) : nullptr;
        }
        if (!is_valid_obj(g.static_mesh_actor_cls)) return false;
        spawn_cls = g.static_mesh_actor_cls;
        if (is_valid_obj(e.item_data))
        {
            if (item_mesh_cache)
            {
                auto it = item_mesh_cache->find(e.item_data);
                if (it != item_mesh_cache->end() && is_valid_obj(it->second))
                {
                    item_static_mesh = it->second;
                }
            }
            if (!is_valid_obj(item_static_mesh))
            {
                item_static_mesh = load_soft_object_property_blocking(e.item_data, L"StaticMesh");
                if (item_mesh_cache && is_valid_obj(item_static_mesh))
                {
                    (*item_mesh_cache)[e.item_data] = item_static_mesh;
                }
            }
        }
        if (!is_valid_obj(item_static_mesh)) return false;
    }
    if (!is_valid_obj(spawn_cls)) return false;

    // 1. BeginDeferredActorSpawnFromClass(WorldContext=pc, ActorClass, Transform, AlwaysSpawn=1, Owner=null, OverrideRootScale=1)
    alignas(32) uint8_t b_begin[512]{};
    safe_init_fn_params(g.fn_begin, b_begin, g.begin_sz);
    std::memcpy(b_begin + g.begin_wc_off, &pc, sizeof(pc));
    std::memcpy(b_begin + g.begin_cls_off, &spawn_cls, sizeof(spawn_cls));
    write_transform_into_buf(b_begin + g.begin_tf_off, g.begin_tf_layout,
                             e.x, e.y, e.z, e.pitch, e.yaw, e.roll, e.scale_x, e.scale_y, e.scale_z);
    if (g.begin_coll_off >= 0) b_begin[g.begin_coll_off] = 1; // AlwaysSpawn
    if (g.begin_scale_method_off >= 0) b_begin[g.begin_scale_method_off] = 1; // OverrideRootScale

    RC::Unreal::UObject* actor = nullptr;
    bool ok1 = safe_process_event(g.gps, g.fn_begin, b_begin, &out_exc);
    if (ok1) std::memcpy(&actor, b_begin + g.begin_ret_off, sizeof(actor));
    safe_destroy_fn_params(g.fn_begin, b_begin, g.begin_sz);
    if (!ok1 || !is_valid_obj(actor)) return false;

    // Pre-finish: switch StaticMeshActor's StaticMeshComponent to Movable (2) so SetStaticMesh & scale succeed!
    RC::Unreal::UObject* smc = nullptr;
    if (e.is_world_item)
    {
        smc = get_object_prop_safe(actor, L"StaticMeshComponent");
        if (!is_valid_obj(smc)) smc = call_obj_getter(actor, L"K2_GetRootComponent");
        if (is_valid_obj(smc))
        {
            call_byte_setter(smc, L"SetMobility", 2); // EComponentMobility::Movable
            call_set_static_mesh(smc, item_static_mesh);
            call_byte_setter(smc, L"SetCollisionEnabled", 0); // ECollisionEnabled::NoCollision
        }
    }

    // 2. FinishSpawningActor(Actor, Transform, OverrideRootScale=1)
    alignas(32) uint8_t b_fin[512]{};
    safe_init_fn_params(g.fn_finish, b_fin, g.finish_sz);
    std::memcpy(b_fin + g.finish_actor_off, &actor, sizeof(actor));
    write_transform_into_buf(b_fin + g.finish_tf_off, g.finish_tf_layout,
                             e.x, e.y, e.z, e.pitch, e.yaw, e.roll, e.scale_x, e.scale_y, e.scale_z);
    if (g.finish_scale_method_off >= 0) b_fin[g.finish_scale_method_off] = 1; // OverrideRootScale

    bool ok2 = safe_process_event(g.gps, g.fn_finish, b_fin, &out_exc);
    safe_destroy_fn_params(g.fn_finish, b_fin, g.finish_sz);
    if (!ok2 || !is_valid_obj(actor)) return false;

    // 3. Post-finish: ensure StaticMesh + Visibility + exact 3D scale!
    if (e.is_world_item && is_valid_obj(smc))
    {
        bool mesh_set = call_set_static_mesh(smc, item_static_mesh);
        call_byte_setter(smc, L"SetCollisionEnabled", 0);
        call_bool_setter(smc, L"SetVisibility", true);
        call_bool_setter(smc, L"SetHiddenInGame", false);
        if (!g_logged_static_mesh_item_once)
        {
            g_logged_static_mesh_item_once = true;
            log_info(L"StaticMeshActor decorative item configured: item=" + utf8_to_wide(e.debug_name) +
                     L" mesh=" + item_static_mesh->GetFullName() + L" setOk=" + (mesh_set ? L"true" : L"false"));
        }
    }
    if (std::abs(e.scale_x - 1.0) > 1e-4 || std::abs(e.scale_y - 1.0) > 1e-4 || std::abs(e.scale_z - 1.0) > 1e-4)
    {
        call_set_actor_scale3d(actor, e.scale_x, e.scale_y, e.scale_z);
    }
    if (out_actor) *out_actor = actor;
    return true;
}

bool call_get_actor_scale3d(RC::Unreal::UObject* actor, Vec3& out_scale)
{
    out_scale = { 1.0, 1.0, 1.0 };
    if (!is_valid_obj(actor)) return false;
    auto* fn = actor->GetFunctionByNameInChain(L"GetActorScale3D");
    if (!is_valid_obj(fn)) return false;
    uint16_t sz = fn->GetParmsSize();
    if (sz < 12 || sz > 64) return false;
    alignas(16) uint8_t buf[64]{};
    if (!safe_process_event(actor, fn, buf)) return false;
    if (sz >= 24)
    {
        double d[3]{};
        std::memcpy(d, buf, 24);
        out_scale = { d[0], d[1], d[2] };
    }
    else
    {
        float f[3]{};
        std::memcpy(f, buf, 12);
        out_scale = { f[0], f[1], f[2] };
    }
    return true;
}
