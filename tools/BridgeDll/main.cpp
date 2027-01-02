// ============================================================================
// RSDWBuilderBridge — Zero-Polling Native C++ UE4SS Bridge DLL (v2.1.0)
// ============================================================================
// * Zero file polling, zero background timers, zero idle game-thread cost.
// * Dedicated Winsock2 HTTP server thread on 127.0.0.1:47835 (blocks in accept()).
// * Re-entrancy-guarded on-demand Game-Thread execution via a single relaxed
//   atomic check in Unreal::Hook::RegisterProcessEventPreCallback.
// * Proven RSDW 1.1.0.1+ (CL-267676) Server_SpawnBuilding dispatch:
//   - 32-byte aligned reflected parameter buffer (4-param & 7-param support)
//   - InSnappingMode = 2 (EBuildSnappingMode::Free: exact transform as given)
//   - Verified local host PlayerController + pc->GetBuildModeComponent()
//   - Safe Free-Build via temporary AddItemByData / RemoveItemByData (zero raw
//     UE5 memory mutation!) and native free ghosts (bSpawnGhost = true)
//   - Wall-clock paced batching (4 real / 8 ghost pieces per 100 ms) +
//     GlobalBuildingManager.GeneratedPieceID spawn confirmation + SEH protection
// ============================================================================

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include "ue4ss_abi.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <deque>
#include <future>
#include <iomanip>
#include <mutex>
#include <set>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#pragma comment(lib, "ws2_32.lib")

namespace
{
constexpr const char* BRIDGE_VERSION = "3.0.16";
constexpr uint16_t BRIDGE_PORT = 47835;
constexpr uint16_t COMPANION_DEFAULT_PORT = 47832;
constexpr double PI = 3.14159265358979323846;
constexpr uint8_t EBUILD_SNAPPING_MODE_FREE = 2; // Proven in RSDW 1.1.0.1 (CL-267676): exact transform as given

// ----------------------------------------------------------------------------
// SEH-Protected ProcessEvent Wrapper (NO C++ objects with destructors inside!)
// ----------------------------------------------------------------------------
bool safe_process_event(RC::Unreal::UObject* obj, RC::Unreal::UFunction* fn, void* parms, unsigned long* out_exc = nullptr)
{
    if (!obj || !fn) return false;
    __try
    {
        obj->ProcessEvent(fn, parms);
        return true;
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        if (out_exc) *out_exc = GetExceptionCode();
        return false;
    }
}

// SEH-Protected UE5 Parameter Initialization / Destruction Helpers
void safe_init_fn_params(RC::Unreal::UFunction* fn, void* buf, size_t buf_size)
{
    if (!fn || !buf || buf_size == 0) return;
    __try
    {
        std::memset(buf, 0, buf_size);
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* prop = static_cast<RC::Unreal::FProperty*>(f);
            if (prop->GetOffset_Internal() >= 0 && (size_t)prop->GetOffset_Internal() < buf_size)
            {
                prop->InitializeValue_InContainer(buf);
            }
        }
    }
    __except (EXCEPTION_EXECUTE_HANDLER) {}
}

void safe_destroy_fn_params(RC::Unreal::UFunction* fn, void* buf, size_t buf_size)
{
    if (!fn || !buf || buf_size == 0) return;
    __try
    {
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* prop = static_cast<RC::Unreal::FProperty*>(f);
            if (prop->GetOffset_Internal() >= 0 && (size_t)prop->GetOffset_Internal() < buf_size)
            {
                prop->DestroyValue_InContainer(buf);
            }
        }
    }
    __except (EXCEPTION_EXECUTE_HANDLER) {}
}

// ----------------------------------------------------------------------------
// Logging & String Utilities
// ----------------------------------------------------------------------------
std::string wide_to_utf8(const std::wstring& w)
{
    if (w.empty()) return {};
    int needed = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (needed <= 0) return {};
    std::string out(needed, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), needed, nullptr, nullptr);
    return out;
}

std::wstring utf8_to_wide(const std::string& s)
{
    if (s.empty()) return {};
    int needed = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(needed, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), needed);
    return out;
}

void log_info(const std::wstring& msg)
{
    std::wstring line = L"[RSDWBuilderBridge DLL] " + msg + L"\n";
    RC::Output::send(line);
}

std::string json_escape(const std::string& s)
{
    std::string out;
    out.reserve(s.size() + 8);
    out.push_back('"');
    for (unsigned char c : s)
    {
        switch (c)
        {
        case '\\': out += "\\\\"; break;
        case '"': out += "\\\""; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20)
            {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            }
            else
            {
                out.push_back((char)c);
            }
            break;
        }
    }
    out.push_back('"');
    return out;
}

std::string fmt_num(double v)
{
    if (!std::isfinite(v)) return "0";
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.4f", v);
    std::string s(buf);
    if (s.find('.') != std::string::npos)
    {
        while (!s.empty() && s.back() == '0') s.pop_back();
        if (!s.empty() && s.back() == '.') s.pop_back();
    }
    if (s == "-0" || s.empty()) return "0";
    return s;
}

std::string to_lower_ascii(std::string s)
{
    for (char& c : s)
    {
        if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    }
    return s;
}

// ----------------------------------------------------------------------------
// Lightweight Zero-Dependency JSON Parser (for build payloads & options)
// ----------------------------------------------------------------------------
struct JsonVal
{
    enum Type { Null, Bool, Number, String, Array, Object } type = Null;
    bool b = false;
    double n = 0.0;
    std::string s;
    std::vector<JsonVal> arr;
    std::unordered_map<std::string, JsonVal> obj;

    const JsonVal* get(const std::string& k) const
    {
        if (type != Object) return nullptr;
        auto it = obj.find(k);
        return it == obj.end() ? nullptr : &it->second;
    }
    std::string str(const std::string& k, const std::string& def = "") const
    {
        const JsonVal* v = get(k);
        return (v && v->type == String) ? v->s : def;
    }
    double num(const std::string& k, double def = 0.0) const
    {
        const JsonVal* v = get(k);
        return (v && v->type == Number) ? v->n : def;
    }
    bool boolean(const std::string& k, bool def = false) const
    {
        const JsonVal* v = get(k);
        return (v && v->type == Bool) ? v->b : def;
    }
};

struct JsonParser
{
    const std::string& src;
    size_t pos = 0;

    void skip_ws()
    {
        while (pos < src.size() && (src[pos] == ' ' || src[pos] == '\t' || src[pos] == '\r' || src[pos] == '\n'))
            ++pos;
    }

    bool parse_string(std::string& out)
    {
        skip_ws();
        if (pos >= src.size() || src[pos] != '"') return false;
        ++pos;
        out.clear();
        while (pos < src.size())
        {
            char c = src[pos++];
            if (c == '"') return true;
            if (c == '\\' && pos < src.size())
            {
                char e = src[pos++];
                switch (e)
                {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'u':
                    if (pos + 4 <= src.size())
                    {
                        unsigned cp = 0;
                        for (int i = 0; i < 4; ++i)
                        {
                            char h = src[pos++];
                            cp <<= 4;
                            if (h >= '0' && h <= '9') cp |= (h - '0');
                            else if (h >= 'a' && h <= 'f') cp |= (h - 'a' + 10);
                            else if (h >= 'A' && h <= 'F') cp |= (h - 'A' + 10);
                        }
                        if (cp < 0x80) out.push_back((char)cp);
                        else if (cp < 0x800)
                        {
                            out.push_back((char)(0xC0 | (cp >> 6)));
                            out.push_back((char)(0x80 | (cp & 0x3F)));
                        }
                        else
                        {
                            out.push_back((char)(0xE0 | (cp >> 12)));
                            out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
                            out.push_back((char)(0x80 | (cp & 0x3F)));
                        }
                    }
                    break;
                default: out.push_back(e); break;
                }
            }
            else
            {
                out.push_back(c);
            }
        }
        return false;
    }

    bool parse_value(JsonVal& v)
    {
        skip_ws();
        if (pos >= src.size()) return false;
        char c = src[pos];
        if (c == '"')
        {
            v.type = JsonVal::String;
            return parse_string(v.s);
        }
        if (c == '{')
        {
            v.type = JsonVal::Object;
            ++pos;
            skip_ws();
            if (pos < src.size() && src[pos] == '}') { ++pos; return true; }
            while (pos < src.size())
            {
                std::string key;
                if (!parse_string(key)) return false;
                skip_ws();
                if (pos >= src.size() || src[pos] != ':') return false;
                ++pos;
                JsonVal child;
                if (!parse_value(child)) return false;
                v.obj.emplace(std::move(key), std::move(child));
                skip_ws();
                if (pos < src.size() && src[pos] == ',') { ++pos; continue; }
                if (pos < src.size() && src[pos] == '}') { ++pos; return true; }
                return false;
            }
            return false;
        }
        if (c == '[')
        {
            v.type = JsonVal::Array;
            ++pos;
            skip_ws();
            if (pos < src.size() && src[pos] == ']') { ++pos; return true; }
            while (pos < src.size())
            {
                JsonVal child;
                if (!parse_value(child)) return false;
                v.arr.push_back(std::move(child));
                skip_ws();
                if (pos < src.size() && src[pos] == ',') { ++pos; continue; }
                if (pos < src.size() && src[pos] == ']') { ++pos; return true; }
                return false;
            }
            return false;
        }
        if (src.compare(pos, 4, "true") == 0) { v.type = JsonVal::Bool; v.b = true; pos += 4; return true; }
        if (src.compare(pos, 5, "false") == 0) { v.type = JsonVal::Bool; v.b = false; pos += 5; return true; }
        if (src.compare(pos, 4, "null") == 0) { v.type = JsonVal::Null; pos += 4; return true; }
        if (c == '-' || (c >= '0' && c <= '9'))
        {
            const char* start = src.c_str() + pos;
            char* end = nullptr;
            double num = std::strtod(start, &end);
            if (end == start) return false;
            v.type = JsonVal::Number;
            v.n = num;
            pos = (size_t)(end - src.c_str());
            return true;
        }
        return false;
    }
};

bool parse_json(const std::string& src, JsonVal& out)
{
    JsonParser p{ src };
    return p.parse_value(out);
}

// ----------------------------------------------------------------------------
// UE5 Runtime Reflection Helpers (Called ONLY on Game Thread)
// ----------------------------------------------------------------------------
bool seh_is_valid_obj_pod(RC::Unreal::UObject* obj)
{
    if (!obj) return false;
    uintptr_t addr = reinterpret_cast<uintptr_t>(obj);
    if (addr < 0x10000 || (addr & 7) != 0) return false;
    __try
    {
        return !obj->IsUnreachable();
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        return false;
    }
}

bool is_valid_obj(RC::Unreal::UObject* obj)
{
    return seh_is_valid_obj_pod(obj);
}

std::string extract_ue_mod_root(const std::string& full_or_path)
{
    if (full_or_path.empty()) return {};
    size_t slash = full_or_path.find('/');
    if (slash == std::string::npos) return {};
    std::string p = full_or_path.substr(slash);
    size_t stop = p.find_first_of(" \t\r\n");
    if (stop != std::string::npos) p = p.substr(0, stop);

    if (p.rfind("/Game/Mods/", 0) == 0)
    {
        size_t next = p.find('/', 11);
        if (next != std::string::npos) return p.substr(0, next);
        return p;
    }
    if (p.rfind("/Game/", 0) == 0 || p.rfind("/Engine/", 0) == 0 || p.rfind("/Script/", 0) == 0)
    {
        return {};
    }
    size_t second = p.find('/', 1);
    if (second != std::string::npos) return p.substr(0, second);
    return {};
}

struct Vec3 { double x = 0, y = 0, z = 0; };
struct Rot3 { double pitch = 0, yaw = 0, roll = 0; };
struct Quat4 { double x = 0, y = 0, z = 0, w = 1; };

Quat4 rotator_to_quat(double pitch_deg, double yaw_deg, double roll_deg)
{
    const double d2r = PI / 180.0;
    double p = pitch_deg * d2r * 0.5;
    double y = yaw_deg * d2r * 0.5;
    double r = roll_deg * d2r * 0.5;
    double sp = std::sin(p), cp = std::cos(p);
    double sy = std::sin(y), cy = std::cos(y);
    double sr = std::sin(r), cr = std::cos(r);
    Quat4 q;
    q.x = cr * sp * sy - sr * cp * cy;
    q.y = -cr * sp * cy - sr * cp * sy;
    q.z = cr * cp * sy - sr * sp * cy;
    q.w = cr * cp * cy + sr * sp * sy;
    double len = std::sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
    if (len > 1e-12)
    {
        q.x /= len; q.y /= len; q.z /= len; q.w /= len;
    }
    else
    {
        q = { 0, 0, 0, 1 };
    }
    return q;
}

bool call_bool_getter(RC::Unreal::UObject* obj, const wchar_t* fn_name, bool default_val = false)
{
    if (!is_valid_obj(obj)) return default_val;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return default_val;
    uint16_t sz = fn->GetParmsSize();
    if (sz == 0 || sz > 64) return default_val;
    alignas(16) uint8_t buf[64]{};
    if (!safe_process_event(obj, fn, buf)) return default_val;
    return buf[0] != 0;
}

uint8_t call_byte_getter(RC::Unreal::UObject* obj, const wchar_t* fn_name, uint8_t default_val = 255)
{
    if (!is_valid_obj(obj)) return default_val;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return default_val;
    uint16_t sz = fn->GetParmsSize();
    if (sz == 0 || sz > 64) return default_val;
    alignas(16) uint8_t buf[64]{};
    if (!safe_process_event(obj, fn, buf)) return default_val;
    return buf[0];
}

RC::Unreal::UObject* call_obj_getter(RC::Unreal::UObject* obj, const wchar_t* fn_name)
{
    if (!is_valid_obj(obj)) return nullptr;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return nullptr;
    uint16_t sz = fn->GetParmsSize();
    if (sz < 8 || sz > 64) return nullptr;
    alignas(16) uint8_t buf[64]{};
    if (!safe_process_event(obj, fn, buf)) return nullptr;
    RC::Unreal::UObject* ret = nullptr;
    std::memcpy(&ret, buf, sizeof(ret));
    return is_valid_obj(ret) ? ret : nullptr;
}

void call_void_noarg(RC::Unreal::UObject* obj, const wchar_t* fn_name)
{
    if (!is_valid_obj(obj)) return;
    auto* fn = obj->GetFunctionByNameInChain(fn_name);
    if (!is_valid_obj(fn)) return;
    uint16_t sz = fn->GetParmsSize();
    if (sz > 64) return;
    alignas(16) uint8_t buf[64]{};
    safe_process_event(obj, fn, sz > 0 ? (void*)buf : nullptr);
}

bool call_get_actor_loc_rot(RC::Unreal::UObject* actor, Vec3& out_loc, Rot3& out_rot)
{
    if (!is_valid_obj(actor)) return false;
    auto* fn_loc = actor->GetFunctionByNameInChain(L"K2_GetActorLocation");
    if (!is_valid_obj(fn_loc)) return false;
    uint16_t sz = fn_loc->GetParmsSize();
    if (sz < 12 || sz > 128) return false;
    alignas(16) uint8_t buf[128]{};
    if (!safe_process_event(actor, fn_loc, buf)) return false;
    if (sz >= 24)
    {
        double d[3]{};
        std::memcpy(d, buf, 24);
        out_loc = { d[0], d[1], d[2] };
    }
    else
    {
        float f[3]{};
        std::memcpy(f, buf, 12);
        out_loc = { f[0], f[1], f[2] };
    }

    auto* fn_rot = actor->GetFunctionByNameInChain(L"K2_GetActorRotation");
    if (is_valid_obj(fn_rot))
    {
        uint16_t rsz = fn_rot->GetParmsSize();
        if (rsz >= 12 && rsz <= 128)
        {
            alignas(16) uint8_t rbuf[128]{};
            if (safe_process_event(actor, fn_rot, rbuf))
            {
                if (rsz >= 24)
                {
                    double d[3]{};
                    std::memcpy(d, rbuf, 24);
                    out_rot = { d[0], d[1], d[2] };
                }
                else
                {
                    float f[3]{};
                    std::memcpy(f, rbuf, 12);
                    out_rot = { f[0], f[1], f[2] };
                }
            }
        }
    }
    return true;
}

// Weakly cached singletons (always re-validated with is_valid_obj() in O(1) before use;
// eliminates repeated GUObjectArray FindAllOf/FindFirstOf scans on every /health call!)
RC::Unreal::UObject* g_cached_local_pc = nullptr;
RC::Unreal::UObject* g_cached_gbm = nullptr;

RC::Unreal::UObject* get_local_pawn(RC::Unreal::UObject* pc);

RC::Unreal::UObject* get_local_player_controller()
{
    if (is_valid_obj(g_cached_local_pc) && call_bool_getter(g_cached_local_pc, L"IsLocalController", false))
    {
        if (is_valid_obj(get_local_pawn(g_cached_local_pc)))
        {
            return g_cached_local_pc;
        }
    }

    std::vector<RC::Unreal::UObject*> pcs;
    RC::Unreal::UObjectGlobals::FindAllOf(L"PlayerController", pcs);

    RC::Unreal::UObject* fallback = nullptr;
    for (auto* pc : pcs)
    {
        if (!is_valid_obj(pc)) continue;
        std::wstring full = pc->GetFullName();
        if (full.find(L"Default__") != std::wstring::npos) continue;
        if (full.find(L"MainMenu") != std::wstring::npos) continue;
        if (!call_bool_getter(pc, L"IsLocalController", false)) continue;

        void* pawn_ptr = pc->GetValuePtrByPropertyNameInChain(L"AcknowledgedPawn");
        RC::Unreal::UObject* pawn = pawn_ptr ? *reinterpret_cast<RC::Unreal::UObject**>(pawn_ptr) : nullptr;
        if (!is_valid_obj(pawn))
        {
            void* p2 = pc->GetValuePtrByPropertyNameInChain(L"Pawn");
            pawn = p2 ? *reinterpret_cast<RC::Unreal::UObject**>(p2) : nullptr;
        }
        if (is_valid_obj(pawn))
        {
            g_cached_local_pc = pc;
            return pc;
        }
        if (!fallback) fallback = pc;
    }
    g_cached_local_pc = fallback;
    return fallback;
}

RC::Unreal::UObject* get_local_pawn(RC::Unreal::UObject* pc)
{
    if (!is_valid_obj(pc)) return nullptr;
    if (void* p = pc->GetValuePtrByPropertyNameInChain(L"AcknowledgedPawn"))
    {
        auto* pawn = *reinterpret_cast<RC::Unreal::UObject**>(p);
        if (is_valid_obj(pawn)) return pawn;
    }
    if (void* p = pc->GetValuePtrByPropertyNameInChain(L"Pawn"))
    {
        auto* pawn = *reinterpret_cast<RC::Unreal::UObject**>(p);
        if (is_valid_obj(pawn)) return pawn;
    }
    return nullptr;
}

RC::Unreal::UObject* get_build_mode_component(RC::Unreal::UObject* pc)
{
    if (!is_valid_obj(pc)) return nullptr;
    // Proven RSDW 1.1.0.1 route: pc:GetBuildModeComponent()
    if (auto* bmc = call_obj_getter(pc, L"GetBuildModeComponent"))
        return bmc;
    if (void* p = pc->GetValuePtrByPropertyNameInChain(L"BuildModeComponent"))
    {
        auto* bmc = *reinterpret_cast<RC::Unreal::UObject**>(p);
        if (is_valid_obj(bmc)) return bmc;
    }
    return nullptr;
}

RC::Unreal::UObject* get_build_interaction_component(RC::Unreal::UObject* pc)
{
    if (!is_valid_obj(pc)) return nullptr;
    if (auto* bic = call_obj_getter(pc, L"GetBuildInteractionComponent"))
        return bic;
    if (void* p = pc->GetValuePtrByPropertyNameInChain(L"BuildInteractionComponent"))
    {
        auto* bic = *reinterpret_cast<RC::Unreal::UObject**>(p);
        if (is_valid_obj(bic)) return bic;
    }
    return nullptr;
}

RC::Unreal::UObject* get_global_building_manager()
{
    if (is_valid_obj(g_cached_gbm)) return g_cached_gbm;
    auto* gbm = RC::Unreal::UObjectGlobals::FindFirstOf(L"GlobalBuildingManager");
    if (!is_valid_obj(gbm)) return nullptr;
    if (gbm->GetFullName().find(L"Default__") != std::wstring::npos) return nullptr;
    g_cached_gbm = gbm;
    return gbm;
}

int32_t get_newest_piece_id_from_gbm(RC::Unreal::UObject* gbm)
{
    if (!is_valid_obj(gbm)) return -1;
    if (auto* p = static_cast<int32_t*>(gbm->GetValuePtrByPropertyNameInChain(L"GeneratedPieceID")))
    {
        return *p;
    }
    return -1;
}

int32_t get_newest_piece_id()
{
    return get_newest_piece_id_from_gbm(get_global_building_manager());
}

std::vector<RC::Unreal::UObject*> get_player_inventories(RC::Unreal::UObject* pc)
{
    std::vector<RC::Unreal::UObject*> out;
    if (!is_valid_obj(pc)) return out;
    const wchar_t* names[2] = { L"BP_Components_Inventory", L"BP_Components_PersonalInventory" };
    for (const wchar_t* n : names)
    {
        if (void* p = pc->GetValuePtrByPropertyNameInChain(n))
        {
            auto* inv = *reinterpret_cast<RC::Unreal::UObject**>(p);
            if (is_valid_obj(inv)) out.push_back(inv);
        }
    }
    return out;
}

// ----------------------------------------------------------------------------
// Reflected Server_SpawnBuilding Parameter Layout (32-Byte Aligned Buffer)
// ----------------------------------------------------------------------------
struct TransformLayout
{
    int32_t rot_offset = 0;
    int32_t rot_size = 32;
    int32_t trans_offset = 32;
    int32_t trans_size = 24;
    int32_t scale_offset = 64;
    int32_t scale_size = 24;
    int32_t struct_size = 96;
};

struct SpawnParamDesc
{
    std::string name;
    std::string class_name;
    int32_t offset = 0;
    int32_t size = 0;
    RC::Unreal::FProperty* prop = nullptr;
};

struct ReflectedSpawnFn
{
    RC::Unreal::UFunction* fn = nullptr;
    uint16_t parms_size = 0;
    std::vector<SpawnParamDesc> params;
    int32_t piece_index_offset = -1;
    int32_t transform_offset = -1;
    TransformLayout transform_layout{};
    RC::Unreal::FBoolProperty* ghost_bool_prop = nullptr;
    int32_t snapping_mode_offset = -1;
    int32_t snapping_mode_size = 1;
    int32_t inv_array_offset = -1; // Only present on older 4-param 1.0.x builds
    int32_t piece_data_obj_offset = -1;
    std::string summary;
};

ReflectedSpawnFn g_spawn_fn_cache{};

void inspect_transform_struct(RC::Unreal::UScriptStruct* st, TransformLayout& layout)
{
    if (!is_valid_obj(st)) return;
    layout.struct_size = st->GetPropertiesSize();
    for (RC::Unreal::FField* f = st->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* prop = static_cast<RC::Unreal::FProperty*>(f);
        std::string pname = to_lower_ascii(wide_to_utf8(prop->GetName()));
        int32_t off = prop->GetOffset_Internal();
        int32_t sz = prop->GetElementSize();
        if (pname == "rotation") { layout.rot_offset = off; layout.rot_size = sz; }
        else if (pname == "translation") { layout.trans_offset = off; layout.trans_size = sz; }
        else if (pname == "scale3d") { layout.scale_offset = off; layout.scale_size = sz; }
    }
}

void write_transform_into_buf(uint8_t* dst, const TransformLayout& tl,
                              double x, double y, double z,
                              double pitch, double yaw, double roll,
                              double sx, double sy, double sz)
{
    Quat4 q = rotator_to_quat(pitch, yaw, roll);
    if (tl.rot_size >= 32)
    {
        double rq[4] = { q.x, q.y, q.z, q.w };
        std::memcpy(dst + tl.rot_offset, rq, 32);
    }
    else if (tl.rot_size >= 16)
    {
        float rq[4] = { (float)q.x, (float)q.y, (float)q.z, (float)q.w };
        std::memcpy(dst + tl.rot_offset, rq, 16);
    }

    if (tl.trans_size >= 24)
    {
        double tr[3] = { x, y, z };
        std::memcpy(dst + tl.trans_offset, tr, 24);
    }
    else if (tl.trans_size >= 12)
    {
        float tr[3] = { (float)x, (float)y, (float)z };
        std::memcpy(dst + tl.trans_offset, tr, 12);
    }

    if (tl.scale_size >= 24)
    {
        double sc[3] = { sx, sy, sz };
        std::memcpy(dst + tl.scale_offset, sc, 24);
    }
    else if (tl.scale_size >= 12)
    {
        float sc[3] = { (float)sx, (float)sy, (float)sz };
        std::memcpy(dst + tl.scale_offset, sc, 12);
    }
}

bool ensure_spawn_fn_reflected(RC::Unreal::UObject* bmc)
{
    if (g_spawn_fn_cache.fn && is_valid_obj(g_spawn_fn_cache.fn)) return true;
    if (!is_valid_obj(bmc)) return false;

    auto* fn = bmc->GetFunctionByNameInChain(L"Server_SpawnBuilding");
    if (!is_valid_obj(fn)) return false;

    ReflectedSpawnFn info{};
    info.fn = fn;
    info.parms_size = fn->GetParmsSize();
    std::ostringstream desc;

    for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* prop = static_cast<RC::Unreal::FProperty*>(f);
        std::string pname = wide_to_utf8(prop->GetName());
        if (pname == "ReturnValue") continue;
        std::string cname;
        if (auto* fcls = f->ClassPrivate()) cname = wide_to_utf8(fcls->GetName());
        int32_t off = prop->GetOffset_Internal();
        int32_t sz = prop->GetElementSize();
        std::string lname = to_lower_ascii(pname);

        if (!info.params.empty()) desc << ", ";
        desc << cname << " " << pname << "@0x" << std::hex << off << std::dec;
        info.params.push_back({ pname, cname, off, sz, prop });

        if ((cname == "IntProperty" || cname == "UInt32Property") &&
            (lname.find("piece") != std::string::npos || lname.find("index") != std::string::npos ||
             (info.piece_index_offset < 0 && lname.find("rot") == std::string::npos)))
        {
            info.piece_index_offset = off;
        }
        else if (cname == "StructProperty" && (info.transform_offset < 0 || lname.find("transform") != std::string::npos))
        {
            auto* sp = static_cast<RC::Unreal::FStructProperty*>(prop);
            auto* st = sp->GetStruct().ObjectPtr;
            std::string sname = is_valid_obj(st) ? to_lower_ascii(wide_to_utf8(st->GetName())) : "";
            if (sname == "transform" || lname.find("transform") != std::string::npos)
            {
                info.transform_offset = off;
                inspect_transform_struct(st, info.transform_layout);
            }
        }
        else if (cname == "BoolProperty" && (!info.ghost_bool_prop || lname.find("ghost") != std::string::npos))
        {
            info.ghost_bool_prop = static_cast<RC::Unreal::FBoolProperty*>(prop);
        }
        else if ((cname == "EnumProperty" || cname == "ByteProperty") &&
                 (info.snapping_mode_offset < 0 || lname.find("snap") != std::string::npos || lname.find("mode") != std::string::npos))
        {
            info.snapping_mode_offset = off;
            info.snapping_mode_size = sz > 0 ? sz : 1;
        }
        else if (cname == "ArrayProperty" && lname.find("inv") != std::string::npos)
        {
            info.inv_array_offset = off;
        }
        else if (cname == "ObjectProperty" && lname.find("piece") != std::string::npos)
        {
            info.piece_data_obj_offset = off;
        }
    }

    std::ostringstream full;
    full << info.params.size() << " params (" << info.parms_size << "B): " << desc.str()
         << " | FTransform(" << info.transform_layout.struct_size << "B: R@"
         << info.transform_layout.rot_offset << "/" << info.transform_layout.rot_size
         << " T@" << info.transform_layout.trans_offset << "/" << info.transform_layout.trans_size
         << " S@" << info.transform_layout.scale_offset << "/" << info.transform_layout.scale_size << ")"
         << " | SnappingMode@" << info.snapping_mode_offset;
    info.summary = full.str();
    g_spawn_fn_cache = std::move(info);
    log_info(L"Reflected Server_SpawnBuilding -> " + utf8_to_wide(g_spawn_fn_cache.summary));
    return true;
}

// ----------------------------------------------------------------------------
// Proven Safe Free-Build Inventory Helpers (ZERO Raw UE5 Memory Mutation!)
// Mirrors Builder's_Plans game.lua G.reqs / G.spawnFree using reflected UFunctions.
// ----------------------------------------------------------------------------
struct RawTArrayHeader
{
    void* Data;
    int32_t Num;
    int32_t Max;
};

struct ReqStructLayout
{
    bool probed = false;
    bool valid = false;
    int32_t elem_size = 0;
    int32_t item_offset = -1;
    int32_t amount_offset = -1;
};

ReqStructLayout g_req_layout{};

struct PieceReq
{
    RC::Unreal::UObject* item_data = nullptr;
    int32_t amount = 0;
};

std::vector<PieceReq> read_piece_requirements(RC::Unreal::UObject* piece_data)
{
    std::vector<PieceReq> out;
    if (!is_valid_obj(piece_data)) return out;

    if (!g_req_layout.probed)
    {
        g_req_layout.probed = true;
        auto* prop = piece_data->GetPropertyByNameInChain(L"Requirements");
        if (prop)
        {
            auto* arr_prop = static_cast<RC::Unreal::FArrayProperty*>(prop);
            auto* inner = arr_prop->GetInner();
            if (inner)
            {
                auto* sp = static_cast<RC::Unreal::FStructProperty*>(inner);
                auto* st = sp->GetStruct().ObjectPtr;
                if (is_valid_obj(st))
                {
                    g_req_layout.elem_size = inner->GetElementSize();
                    if (g_req_layout.elem_size <= 0) g_req_layout.elem_size = st->GetPropertiesSize();
                    for (RC::Unreal::FField* f = st->GetChildProperties(); f != nullptr; f = f->Next())
                    {
                        auto* fp = static_cast<RC::Unreal::FProperty*>(f);
                        std::string fn = to_lower_ascii(wide_to_utf8(fp->GetName()));
                        std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
                        int32_t off = fp->GetOffset_Internal();
                        if ((cn == "ObjectProperty" || fn.find("item") != std::string::npos) && g_req_layout.item_offset < 0)
                            g_req_layout.item_offset = off;
                        else if ((cn == "IntProperty" || fn.find("amount") != std::string::npos || fn.find("count") != std::string::npos) && g_req_layout.amount_offset < 0)
                            g_req_layout.amount_offset = off;
                    }
                    g_req_layout.valid = (g_req_layout.elem_size > 0 && g_req_layout.item_offset >= 0 && g_req_layout.amount_offset >= 0);
                    log_info(L"Reflected Requirements struct -> elem=" + std::to_wstring(g_req_layout.elem_size) +
                             L"B item@" + std::to_wstring(g_req_layout.item_offset) +
                             L" amount@" + std::to_wstring(g_req_layout.amount_offset));
                }
            }
        }
    }

    if (!g_req_layout.valid) return out;

    auto* arr = static_cast<RawTArrayHeader*>(piece_data->GetValuePtrByPropertyNameInChain(L"Requirements"));
    if (!arr || !arr->Data || arr->Num <= 0 || arr->Num > 64 || arr->Max < arr->Num) return out;

    const uint8_t* base = static_cast<const uint8_t*>(arr->Data);
    for (int32_t i = 0; i < arr->Num; ++i)
    {
        const uint8_t* elem = base + (size_t)i * (size_t)g_req_layout.elem_size;
        RC::Unreal::UObject* item = nullptr;
        int32_t amt = 0;
        std::memcpy(&item, elem + g_req_layout.item_offset, sizeof(item));
        std::memcpy(&amt, elem + g_req_layout.amount_offset, sizeof(amt));
        if (is_valid_obj(item) && amt > 0 && amt < 100000)
        {
            out.push_back({ item, amt });
        }
    }
    return out;
}

struct ReflectedInvFns
{
    bool probed = false;
    // GetNumItemsByData(ItemData) -> int32
    RC::Unreal::UFunction* fn_get_num = nullptr;
    uint16_t get_num_sz = 0;
    int32_t get_num_item_off = -1;
    int32_t get_num_ret_off = -1;
    // AddItemByData(ItemData, Count, Durability=100.0, EmptyArray)
    RC::Unreal::UFunction* fn_add = nullptr;
    uint16_t add_sz = 0;
    int32_t add_item_off = -1;
    int32_t add_count_off = -1;
    int32_t add_dur_off = -1;
    int32_t add_dur_sz = 4;
    // RemoveItemByData(ItemData, Count)
    RC::Unreal::UFunction* fn_rem = nullptr;
    uint16_t rem_sz = 0;
    int32_t rem_item_off = -1;
    int32_t rem_count_off = -1;
};

ReflectedInvFns g_inv_fns{};

void ensure_inv_fns_reflected(RC::Unreal::UObject* inv)
{
    if (g_inv_fns.probed || !is_valid_obj(inv)) return;
    g_inv_fns.probed = true;

    if (auto* fn = inv->GetFunctionByNameInChain(L"GetNumItemsByData"))
    {
        g_inv_fns.fn_get_num = fn;
        g_inv_fns.get_num_sz = fn->GetParmsSize();
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            if (cn == "ObjectProperty" && g_inv_fns.get_num_item_off < 0) g_inv_fns.get_num_item_off = off;
            else if (cn == "IntProperty") g_inv_fns.get_num_ret_off = off;
        }
    }
    if (auto* fn = inv->GetFunctionByNameInChain(L"AddItemByData"))
    {
        g_inv_fns.fn_add = fn;
        g_inv_fns.add_sz = fn->GetParmsSize();
        std::ostringstream add_desc;
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string pn_raw = wide_to_utf8(p->GetName());
            std::string pn = to_lower_ascii(pn_raw);
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            int32_t sz = p->GetElementSize();
            if (add_desc.tellp() > 0) add_desc << ", ";
            add_desc << cn << " " << pn_raw << "@0x" << std::hex << off << std::dec << "(" << sz << "B)";
            if (pn == "returnvalue") continue;
            if (cn == "ObjectProperty" && g_inv_fns.add_item_off < 0) g_inv_fns.add_item_off = off;
            else if (cn == "IntProperty" && g_inv_fns.add_count_off < 0) g_inv_fns.add_count_off = off;
            else if ((cn == "FloatProperty" || cn == "DoubleProperty") && g_inv_fns.add_dur_off < 0)
            {
                g_inv_fns.add_dur_off = off;
                g_inv_fns.add_dur_sz = sz;
            }
        }
        log_info(L"Reflected AddItemByData -> " + utf8_to_wide(add_desc.str()));
    }
    if (auto* fn = inv->GetFunctionByNameInChain(L"RemoveItemByData"))
    {
        g_inv_fns.fn_rem = fn;
        g_inv_fns.rem_sz = fn->GetParmsSize();
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string pn = to_lower_ascii(wide_to_utf8(p->GetName()));
            if (pn == "returnvalue") continue;
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            if (cn == "ObjectProperty" && g_inv_fns.rem_item_off < 0) g_inv_fns.rem_item_off = off;
            else if (cn == "IntProperty" && g_inv_fns.rem_count_off < 0) g_inv_fns.rem_count_off = off;
        }
    }
    log_info(L"Reflected Inventory Fns -> GetNum=" + std::to_wstring(g_inv_fns.get_num_sz) +
             L"B Add=" + std::to_wstring(g_inv_fns.add_sz) +
             L"B Remove=" + std::to_wstring(g_inv_fns.rem_sz) + L"B");
}

int32_t inv_get_num(RC::Unreal::UObject* inv, RC::Unreal::UObject* item)
{
    if (!is_valid_obj(inv) || !is_valid_obj(item) || !is_valid_obj(g_inv_fns.fn_get_num)) return -1;
    if (g_inv_fns.get_num_sz == 0 || g_inv_fns.get_num_sz > 256) return -1;
    if (g_inv_fns.get_num_item_off < 0 || g_inv_fns.get_num_ret_off < 0) return -1;
    alignas(16) uint8_t buf[256]{};
    safe_init_fn_params(g_inv_fns.fn_get_num, buf, g_inv_fns.get_num_sz);
    std::memcpy(buf + g_inv_fns.get_num_item_off, &item, sizeof(item));
    bool ok = safe_process_event(inv, g_inv_fns.fn_get_num, buf);
    int32_t ret = -1;
    if (ok) std::memcpy(&ret, buf + g_inv_fns.get_num_ret_off, sizeof(ret));
    safe_destroy_fn_params(g_inv_fns.fn_get_num, buf, g_inv_fns.get_num_sz);
    return ret;
}

void inv_add_item(RC::Unreal::UObject* inv, RC::Unreal::UObject* item, int32_t count)
{
    if (!is_valid_obj(inv) || !is_valid_obj(item) || count <= 0 || !is_valid_obj(g_inv_fns.fn_add)) return;
    if (g_inv_fns.add_sz == 0 || g_inv_fns.add_sz > 256) return;
    if (g_inv_fns.add_item_off < 0 || g_inv_fns.add_count_off < 0) return;
    alignas(16) uint8_t buf[256]{};
    // Initialize every UE5 FProperty (including TArray out-params!), call, then DestroyValue_InContainer to prevent heap/GC leaks!
    safe_init_fn_params(g_inv_fns.fn_add, buf, g_inv_fns.add_sz);
    std::memcpy(buf + g_inv_fns.add_item_off, &item, sizeof(item));
    std::memcpy(buf + g_inv_fns.add_count_off, &count, sizeof(count));
    if (g_inv_fns.add_dur_off >= 0)
    {
        if (g_inv_fns.add_dur_sz >= 8)
        {
            double dur = 100.0;
            std::memcpy(buf + g_inv_fns.add_dur_off, &dur, sizeof(dur));
        }
        else
        {
            float dur = 100.0f;
            std::memcpy(buf + g_inv_fns.add_dur_off, &dur, sizeof(dur));
        }
    }
    safe_process_event(inv, g_inv_fns.fn_add, buf);
    safe_destroy_fn_params(g_inv_fns.fn_add, buf, g_inv_fns.add_sz);
}

void inv_remove_item(RC::Unreal::UObject* inv, RC::Unreal::UObject* item, int32_t count)
{
    if (!is_valid_obj(inv) || !is_valid_obj(item) || count <= 0 || !is_valid_obj(g_inv_fns.fn_rem)) return;
    if (g_inv_fns.rem_sz == 0 || g_inv_fns.rem_sz > 256) return;
    if (g_inv_fns.rem_item_off < 0 || g_inv_fns.rem_count_off < 0) return;
    alignas(16) uint8_t buf[256]{};
    safe_init_fn_params(g_inv_fns.fn_rem, buf, g_inv_fns.rem_sz);
    std::memcpy(buf + g_inv_fns.rem_item_off, &item, sizeof(item));
    std::memcpy(buf + g_inv_fns.rem_count_off, &count, sizeof(count));
    safe_process_event(inv, g_inv_fns.fn_rem, buf);
    safe_destroy_fn_params(g_inv_fns.fn_rem, buf, g_inv_fns.rem_sz);
}

// ----------------------------------------------------------------------------
// Reflected UE5 Actor & World-Item Spawning (items[] + actors[])
// ----------------------------------------------------------------------------
#include "actor_spawn_ext.hpp"

// ----------------------------------------------------------------------------
// Spawn Job & Status State
// ----------------------------------------------------------------------------
struct SpawnEntry
{
    int32_t piece_data_index = 0;
    RC::Unreal::UObject* piece_data_obj = nullptr;
    double x = 0, y = 0, z = 0;
    double pitch = 0, yaw = 0, roll = 0;
    double scale_x = 1, scale_y = 1, scale_z = 1;
    uint8_t tier = 2; // 0=foundation/pillar, 1=floor/stairs, 2=wall/frame/beam, 3=roof, 4=door/window, 5=prop/decor/station
    std::string debug_name;
};

uint8_t classify_spawn_tier(const std::string& raw_name)
{
    std::string s = to_lower_ascii(raw_name);
    if (s.find("foundation") != std::string::npos || s.find("pillar") != std::string::npos ||
        s.find("column") != std::string::npos || s.find("stilt") != std::string::npos ||
        s.find("_post") != std::string::npos || s.find("support_pillar") != std::string::npos)
        return 0;
    if (s.find("floor") != std::string::npos || s.find("deck") != std::string::npos ||
        s.find("ceiling") != std::string::npos || s.find("stair") != std::string::npos ||
        s.find("ramp") != std::string::npos || s.find("platform") != std::string::npos ||
        s.find("walkway") != std::string::npos || s.find("balcony") != std::string::npos ||
        s.find("square_tile") != std::string::npos || s.find("triangle_tile") != std::string::npos)
        return 1;
    if (s.find("doorframe") != std::string::npos || s.find("windowframe") != std::string::npos ||
        s.find("door_frame") != std::string::npos || s.find("window_frame") != std::string::npos ||
        s.find("wall") != std::string::npos || s.find("beam") != std::string::npos ||
        s.find("arch") != std::string::npos || s.find("fence") != std::string::npos ||
        s.find("railing") != std::string::npos || s.find("balustrade") != std::string::npos ||
        s.find("battlement") != std::string::npos || s.find("parapet") != std::string::npos)
        return 2;
    if (s.find("roof") != std::string::npos || s.find("gable") != std::string::npos ||
        s.find("ridge") != std::string::npos || s.find("chimney") != std::string::npos ||
        s.find("dormer") != std::string::npos || s.find("spire") != std::string::npos ||
        s.find("dome") != std::string::npos)
        return 3;
    if (s.find("door") != std::string::npos || s.find("window") != std::string::npos ||
        s.find("shutter") != std::string::npos || s.find("gate") != std::string::npos ||
        s.find("ladder") != std::string::npos || s.find("hatch") != std::string::npos ||
        s.find("trapdoor") != std::string::npos)
        return 4;
    if (s.find("decoration") != std::string::npos || s.find("decor") != std::string::npos ||
        s.find("furniture") != std::string::npos || s.find("prop") != std::string::npos ||
        s.find("barrel") != std::string::npos || s.find("crate") != std::string::npos ||
        s.find("chest") != std::string::npos || s.find("torch") != std::string::npos ||
        s.find("lantern") != std::string::npos || s.find("lamp") != std::string::npos ||
        s.find("candle") != std::string::npos || s.find("bed") != std::string::npos ||
        s.find("table") != std::string::npos || s.find("chair") != std::string::npos ||
        s.find("bench") != std::string::npos || s.find("rug") != std::string::npos ||
        s.find("carpet") != std::string::npos || s.find("banner") != std::string::npos ||
        s.find("flag") != std::string::npos || s.find("furnace") != std::string::npos ||
        s.find("kiln") != std::string::npos || s.find("anvil") != std::string::npos ||
        s.find("loom") != std::string::npos || s.find("cauldron") != std::string::npos ||
        s.find("station") != std::string::npos || s.find("campfire") != std::string::npos ||
        s.find("brazier") != std::string::npos || s.find("shelf") != std::string::npos ||
        s.find("rack") != std::string::npos || s.find("planter") != std::string::npos ||
        s.find("sign") != std::string::npos || s.find("statue") != std::string::npos)
        return 5;
    return 2;
}

struct DeliveryWave
{
    bool is_actor_wave = false;
    size_t start_idx = 0;
    size_t end_idx = 0;
    int layer_num = 1;
    uint8_t tier = 0;
    double z_min = 0.0;
    double z_max = 0.0;
    std::string label;
};

const char* spawn_tier_label(uint8_t tier)
{
    switch (tier)
    {
    case 0: return "Foundations & Pillars";
    case 1: return "Floors & Stairs";
    case 2: return "Walls & Beams";
    case 3: return "Roofs";
    case 4: return "Doors & Windows";
    case 5: return "Decor & Stations";
    default: return "Structure";
    }
}

struct ActiveSpawnJob
{
    std::string request_id;
    std::string command = "spawn_build";
    std::string build_name;
    RC::Unreal::UObject* pc = nullptr;
    RC::Unreal::UObject* bmc = nullptr;
    RC::Unreal::UObject* gbm = nullptr;
    std::vector<RC::Unreal::UObject*> invs;
    std::unordered_map<RC::Unreal::UObject*, std::vector<PieceReq>> reqs_cache;
    std::unordered_map<RC::Unreal::UObject*, RC::Unreal::UObject*> item_mesh_cache;
    bool spawn_ghost = false;
    bool free_build = true;
    bool has_ue_auth = true;
    double manual_z_lift = 0.0;
    size_t original_total = 0;
    std::vector<SpawnEntry> entries;
    std::vector<SpawnEntry> retry_entries;
    std::vector<SpawnEntry> failed_entries;
    int retry_pass = 0; // 0=initial pass, 1=retry after structure spawned, 2=final micro-lift retry for props
    std::vector<SpawnActorEntry> actor_entries;
    std::vector<SpawnActorEntry> failed_actors;
    size_t items_dispatched = 0;
    size_t actors_dispatched = 0;
    std::vector<int32_t> spawned_piece_ids;

    // Calculated bottom-up wave & anti-spam batch delivery plan
    std::vector<DeliveryWave> waves;
    size_t wave_idx = 0;
    size_t wave_cursor = 0;
    int batch_size = 5;
    int64_t batch_interval_ms = 100;
    int64_t wave_settle_ms = 200;
    bool pending_wave_settle = false;

    size_t dispatched = 0;
    size_t failed = 0;
    size_t skipped = 0;
    size_t remapped = 0;
    size_t recovered_on_retry = 0;
    std::chrono::steady_clock::time_point last_batch_at{};
    bool exited_build_mode = false;
};

void plan_bottom_up_delivery_waves(ActiveSpawnJob& job, bool is_retry_wave = false)
{
    job.waves.clear();
    job.wave_idx = 0;
    job.wave_cursor = 0;
    job.pending_wave_settle = is_retry_wave;

    const size_t total_n = job.entries.size() + job.actor_entries.size();

    // Smooth, micro-batched anti-stutter pacing tuned so every UE5 EngineTick stays <= 2.2ms
    // (smaller steadier batches eliminate frame-time spikes while preserving fast total delivery!)
    if (job.spawn_ghost)
    {
        job.batch_size = 5;
        job.batch_interval_ms = 48;
        job.wave_settle_ms = 120;
    }
    else if (total_n <= 40)
    {
        job.batch_size = 2;
        job.batch_interval_ms = 55;
        job.wave_settle_ms = 150;
    }
    else if (total_n <= 180)
    {
        job.batch_size = 3;
        job.batch_interval_ms = 55;
        job.wave_settle_ms = 160;
    }
    else if (total_n <= 500)
    {
        job.batch_size = 3;
        job.batch_interval_ms = 50;
        job.wave_settle_ms = 175;
    }
    else
    {
        job.batch_size = 4;
        job.batch_interval_ms = 50;
        job.wave_settle_ms = 180;
    }
    if (is_retry_wave)
    {
        job.batch_size = std::min(job.batch_size, 2);
        job.batch_interval_ms = 80;
        job.wave_settle_ms = 220;
    }
    if (!job.has_ue_auth)
    {
        // Dedicated server admin client: keep Server_SpawnBuilding RPCs network-friendly
        // so each bottom-up structural wave replicates & settles cleanly on the server.
        job.batch_size = std::min(job.batch_size, 3);
        job.batch_interval_ms = std::max<int64_t>(job.batch_interval_ms, 65);
        job.wave_settle_ms = std::max<int64_t>(job.wave_settle_ms, 260);
    }

    // Compute footprint center & min Z across all pieces + decorative actors
    double sum_x = 0.0, sum_y = 0.0, min_z = 1e18;
    size_t cnt = 0;
    for (const auto& e : job.entries) { sum_x += e.x; sum_y += e.y; if (e.z < min_z) min_z = e.z; ++cnt; }
    for (const auto& a : job.actor_entries) { sum_x += a.x; sum_y += a.y; if (a.z < min_z) min_z = a.z; ++cnt; }
    double cx = cnt > 0 ? (sum_x / (double)cnt) : 0.0;
    double cy = cnt > 0 ? (sum_y / (double)cnt) : 0.0;
    if (min_z > 1e17) min_z = 0.0;

    constexpr double LAYER_BAND_CM = 120.0;
    constexpr size_t MAX_WAVE_SLICE = 48;

    auto layer_of = [min_z](double z) -> int {
        int b = (int)std::floor((z - min_z + 10.0) / LAYER_BAND_CM);
        return b < 0 ? 0 : b;
    };

    // 1. Strict bottom-up sort for building pieces: Layer (120cm) -> Structural Tier -> Z -> Radial sweep from center
    std::stable_sort(job.entries.begin(), job.entries.end(), [&](const SpawnEntry& a, const SpawnEntry& b) {
        int la = layer_of(a.z), lb = layer_of(b.z);
        if (la != lb) return la < lb;
        if (a.tier != b.tier) return a.tier < b.tier;
        if (std::abs(a.z - b.z) > 2.0) return a.z < b.z;
        double da = (a.x - cx) * (a.x - cx) + (a.y - cy) * (a.y - cy);
        double db = (b.x - cx) * (b.x - cx) + (b.y - cy) * (b.y - cy);
        return da < db;
    });

    // 2. Strict bottom-up sort for decorative props / scaled actors: Layer -> Z -> Radial sweep
    std::stable_sort(job.actor_entries.begin(), job.actor_entries.end(), [&](const SpawnActorEntry& a, const SpawnActorEntry& b) {
        int la = layer_of(a.z), lb = layer_of(b.z);
        if (la != lb) return la < lb;
        if (std::abs(a.z - b.z) > 2.0) return a.z < b.z;
        double da = (a.x - cx) * (a.x - cx) + (a.y - cy) * (a.y - cy);
        double db = (b.x - cx) * (b.x - cx) + (b.y - cy) * (b.y - cy);
        return da < db;
    });

    // 3. Slice sorted building pieces into explicit bottom-up structural waves
    size_t i = 0;
    while (i < job.entries.size())
    {
        int cur_layer = layer_of(job.entries[i].z);
        uint8_t cur_tier = job.entries[i].tier;
        size_t j = i + 1;
        while (j < job.entries.size() && layer_of(job.entries[j].z) == cur_layer && job.entries[j].tier == cur_tier)
        {
            ++j;
        }
        size_t group_len = j - i;
        size_t num_slices = (group_len + MAX_WAVE_SLICE - 1) / MAX_WAVE_SLICE;
        for (size_t s = 0; s < num_slices; ++s)
        {
            size_t s_start = i + s * MAX_WAVE_SLICE;
            size_t s_end = std::min(j, s_start + MAX_WAVE_SLICE);
            DeliveryWave w;
            w.is_actor_wave = false;
            w.start_idx = s_start;
            w.end_idx = s_end;
            w.layer_num = cur_layer + 1;
            w.tier = cur_tier;
            w.z_min = job.entries[s_start].z;
            w.z_max = job.entries[s_end - 1].z;
            std::string prefix = is_retry_wave ? ("Retry #" + std::to_string(job.retry_pass) + " · ") : "";
            w.label = prefix + "Layer " + std::to_string(w.layer_num) + " · " + std::string(spawn_tier_label(cur_tier));
            if (num_slices > 1) w.label += " (" + std::to_string(s + 1) + "/" + std::to_string(num_slices) + ")";
            job.waves.push_back(std::move(w));
        }
        i = j;
    }

    // 4. Slice sorted decorative items/actors into bottom-up trailing waves (after structural support is 100% up!)
    size_t k = 0;
    while (k < job.actor_entries.size())
    {
        int cur_layer = layer_of(job.actor_entries[k].z);
        size_t m = k + 1;
        while (m < job.actor_entries.size() && layer_of(job.actor_entries[m].z) == cur_layer)
        {
            ++m;
        }
        size_t group_len = m - k;
        size_t num_slices = (group_len + MAX_WAVE_SLICE - 1) / MAX_WAVE_SLICE;
        for (size_t s = 0; s < num_slices; ++s)
        {
            size_t s_start = k + s * MAX_WAVE_SLICE;
            size_t s_end = std::min(m, s_start + MAX_WAVE_SLICE);
            DeliveryWave w;
            w.is_actor_wave = true;
            w.start_idx = s_start;
            w.end_idx = s_end;
            w.layer_num = cur_layer + 1;
            w.tier = 6;
            w.z_min = job.actor_entries[s_start].z;
            w.z_max = job.actor_entries[s_end - 1].z;
            w.label = "Layer " + std::to_string(w.layer_num) + " · Decorations & Props";
            if (num_slices > 1) w.label += " (" + std::to_string(s + 1) + "/" + std::to_string(num_slices) + ")";
            job.waves.push_back(std::move(w));
        }
        k = m;
    }

    if (!job.waves.empty())
    {
        job.wave_cursor = job.waves[0].start_idx;
    }
}

double estimate_remaining_eta_seconds(const ActiveSpawnJob& job)
{
    if (job.wave_idx >= job.waves.size() || job.batch_size <= 0) return 0.0;
    double total_ms = job.pending_wave_settle ? (double)job.wave_settle_ms : 0.0;
    for (size_t wi = job.wave_idx; wi < job.waves.size(); ++wi)
    {
        const auto& w = job.waves[wi];
        size_t cur = (wi == job.wave_idx) ? std::max(job.wave_cursor, w.start_idx) : w.start_idx;
        size_t rem = (w.end_idx > cur) ? (w.end_idx - cur) : 0;
        if (rem > 0)
        {
            size_t batches = (rem + (size_t)job.batch_size - 1) / (size_t)job.batch_size;
            total_ms += (double)batches * (double)job.batch_interval_ms;
        }
        if (wi + 1 < job.waves.size()) total_ms += (double)job.wave_settle_ms;
    }
    return total_ms / 1000.0;
}

struct FailedRetryStash
{
    std::string build_name;
    bool spawn_ghost = false;
    bool free_build = true;
    std::vector<SpawnEntry> entries;      // piece_data_obj always cleared; re-resolved safely by piece_data_index!
    std::vector<SpawnActorEntry> actors;  // UObject* always cleared; re-resolved safely by asset path!
};

struct BridgeStatus
{
    std::string request_id;
    std::string build_name;
    std::string command = "idle";
    std::string state = "idle";
    size_t total = 0;
    size_t dispatched = 0;
    size_t failed = 0;
    size_t failed_retryable = 0;
    size_t skipped = 0;
    size_t remapped = 0;
    size_t recovered_on_retry = 0;
    size_t current_wave = 0;
    size_t total_waves = 0;
    int batch_size = 0;
    int64_t batch_interval_ms = 0;
    int64_t wave_settle_ms = 0;
    double eta_seconds = 0.0;
    std::string wave_label;
    std::vector<std::string> missing_mods;
    std::vector<std::string> failed_samples;
    std::string message = "Native DLL bridge ready (v3.0.12 zero-stutter HTTP)";
    int64_t updated_unix = 0;
};

struct PurgePieceTarget
{
    int32_t id = 0;
    Vec3 loc{};
};

struct ActivePurgeJob
{
    RC::Unreal::UObject* pc = nullptr;
    RC::Unreal::UObject* bmc = nullptr;
    RC::Unreal::UObject* bic = nullptr;
    RC::Unreal::UObject* gbm = nullptr;
    RC::Unreal::UObject* cbm = nullptr;
    Vec3 ploc{};
    bool has_ue_auth = false;
    bool include_buildings = true;
    bool include_ghosts = true;
    bool boosted_range = false;
    double orig_detection_range = 0.0;
    double radius_cm = 1500.0;
    int32_t before_total = -1;
    size_t total_targets = 0;

    std::vector<RC::Unreal::UObject*> prop_actors;
    std::vector<RC::Unreal::UObject*> world_item_actors;
    std::vector<RC::Unreal::UObject*> ghost_actors;
    std::vector<PurgePieceTarget> piece_targets; // sorted highest-Z first
    std::vector<PurgePieceTarget> retry_piece_targets;
    std::vector<RC::Unreal::UObject*> solid_actors;
    std::unordered_set<int32_t> managed_ids;
    std::unordered_set<RC::Unreal::UObject*> destroyed_ptrs;

    size_t prop_idx = 0;
    size_t wi_idx = 0;
    size_t ghost_idx = 0;
    size_t piece_idx = 0;
    size_t solid_idx = 0;
    int retry_pass = 0;

    size_t props_deleted = 0;
    size_t world_items_deleted = 0;
    size_t ghosts_deleted = 0;
    size_t piece_calls_ok = 0;
    size_t actors_deleted = 0;
    bool aborted_on_exc = false;
    int64_t last_step_ms = 0;
};

std::mutex g_status_mutex;
BridgeStatus g_status;
FailedRetryStash g_retry_stash;
std::unique_ptr<ActiveSpawnJob> g_active_job;
std::unique_ptr<ActivePurgeJob> g_active_purge;
std::vector<RC::Unreal::UObject*> g_spawned_extra_actors;

int64_t steady_now_ms();
void invalidate_health_cache();
void step_active_purge_on_game_thread();
void finish_active_purge(const std::string& state, const std::string& override_msg = "");

std::vector<std::string> summarize_failed_names(const std::vector<SpawnEntry>& pcs, const std::vector<SpawnActorEntry>& acts)
{
    std::unordered_map<std::string, size_t> counts;
    std::vector<std::string> order;
    auto push_name = [&](const std::string& raw, const char* fallback) {
        std::string n = raw.empty() ? std::string(fallback) : raw;
        if (counts.find(n) == counts.end()) order.push_back(n);
        counts[n] += 1;
    };
    for (const auto& e : pcs) push_name(e.debug_name, ("Piece #" + std::to_string(e.piece_data_index)).c_str());
    for (const auto& a : acts) push_name(a.debug_name, a.is_world_item ? "Item Prop" : "Actor");
    std::vector<std::string> out;
    out.reserve(std::min<size_t>(order.size(), 16));
    for (const auto& k : order)
    {
        if (out.size() >= 16) break;
        size_t c = counts[k];
        out.push_back(c > 1 ? (k + " x" + std::to_string(c)) : k);
    }
    return out;
}

void set_status(BridgeStatus next)
{
    next.updated_unix = (int64_t)std::time(nullptr);
    std::lock_guard<std::mutex> lock(g_status_mutex);
    g_status = std::move(next);
}

std::string serialize_status_json()
{
    BridgeStatus st;
    {
        std::lock_guard<std::mutex> lock(g_status_mutex);
        st = g_status;
    }
    std::ostringstream os;
    os << "{"
       << "\"bridge_type\":\"native_dll\","
       << "\"bridge_version\":" << json_escape(BRIDGE_VERSION) << ","
       << "\"updated_unix\":" << st.updated_unix << ","
       << "\"request_id\":" << json_escape(st.request_id) << ","
       << "\"build_name\":" << json_escape(st.build_name) << ","
       << "\"command\":" << json_escape(st.command) << ","
       << "\"state\":" << json_escape(st.state) << ","
       << "\"total\":" << st.total << ","
       << "\"dispatched\":" << st.dispatched << ","
       << "\"failed\":" << st.failed << ","
       << "\"failed_retryable\":" << st.failed_retryable << ","
       << "\"skipped\":" << st.skipped << ","
       << "\"remapped\":" << st.remapped << ","
       << "\"recovered_on_retry\":" << st.recovered_on_retry << ","
       << "\"current_wave\":" << st.current_wave << ","
       << "\"total_waves\":" << st.total_waves << ","
       << "\"wave_label\":" << json_escape(st.wave_label) << ","
       << "\"batch_size\":" << st.batch_size << ","
       << "\"batch_interval_ms\":" << st.batch_interval_ms << ","
       << "\"wave_settle_ms\":" << st.wave_settle_ms << ","
       << "\"eta_seconds\":" << fmt_num(st.eta_seconds) << ","
       << "\"missing_mods\":[";
    for (size_t i = 0; i < st.missing_mods.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(st.missing_mods[i]);
    }
    os << "],"
       << "\"failed_samples\":[";
    for (size_t i = 0; i < st.failed_samples.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(st.failed_samples[i]);
    }
    os << "],"
       << "\"message\":" << json_escape(st.message)
       << "}";
    return os.str();
}

// ----------------------------------------------------------------------------
// Zero-Polling Game-Thread Work Queue
// ----------------------------------------------------------------------------
struct GameThreadTask
{
    std::function<std::string()> fn;
    std::promise<std::string> promise;
};

std::mutex g_queue_mutex;
std::deque<std::unique_ptr<GameThreadTask>> g_task_queue;
std::atomic<uint32_t> g_pending_task_count{ 0 };
std::atomic<int64_t> g_next_job_tick_ms{ 0 };
std::atomic<bool> g_has_pending_work{ false };
std::atomic<bool> g_unreal_ready{ false };
std::atomic<bool> g_engine_ticked{ false };
std::atomic<bool> g_shutting_down{ false };
std::atomic<bool> g_f6_active{ false };

void update_pending_flag_locked()
{
    g_pending_task_count.store((uint32_t)g_task_queue.size(), std::memory_order_release);
    bool any = !g_task_queue.empty() || g_active_job != nullptr || g_active_purge != nullptr;
    if (!any) g_next_job_tick_ms.store(0, std::memory_order_release);
    g_has_pending_work.store(any, std::memory_order_release);
}

std::string run_on_game_thread(std::function<std::string()> fn, int timeout_ms = 4000)
{
    if (!g_unreal_ready.load(std::memory_order_acquire) || !g_engine_ticked.load(std::memory_order_acquire))
    {
        return "{\"ok\":false,\"error\":\"Game engine still initializing (waiting for UGameEngine::Tick)\"}";
    }
    auto task = std::make_unique<GameThreadTask>();
    task->fn = std::move(fn);
    auto fut = task->promise.get_future();
    {
        std::lock_guard<std::mutex> lock(g_queue_mutex);
        g_task_queue.push_back(std::move(task));
        g_pending_task_count.store((uint32_t)g_task_queue.size(), std::memory_order_release);
        g_has_pending_work.store(true, std::memory_order_release);
    }
    if (fut.wait_for(std::chrono::milliseconds(timeout_ms)) == std::future_status::ready)
    {
        return fut.get();
    }
    return "{\"ok\":false,\"error\":\"Game thread timed out (is game paused or loading?)\"}";
}

void clear_destroy_fn_cache();
void clear_piece_index_cache();

void clear_all_ue_caches()
{
    g_cached_local_pc = nullptr;
    g_cached_gbm = nullptr;
    g_spawn_fn_cache = {};
    g_inv_fns = {};
    g_req_layout = {};
    clear_destroy_fn_cache();
    clear_actor_spawn_caches();
    clear_piece_index_cache();
}

void finish_active_job(const std::string& state, const std::string& message)
{
    if (!g_active_job) return;
    auto job = std::move(g_active_job);
    // Immediately drop all cached UE5 UFunction*/UObject* pointers after every delivery so
    // level transitions / GC / world exits can NEVER touch stale bridge references!
    clear_all_ue_caches();

    // Stash any remaining failed pieces/actors (stripped of raw UObject* for 100% GC safety!)
    // so either the Desktop App or F6 Companion can click "Push Failed Pieces" anytime.
    FailedRetryStash stash;
    stash.build_name = job->build_name;
    stash.spawn_ghost = job->spawn_ghost;
    stash.free_build = job->free_build;
    for (auto fe : job->failed_entries)
    {
        fe.piece_data_obj = nullptr;
        stash.entries.push_back(std::move(fe));
    }
    for (auto fa : job->failed_actors)
    {
        fa.actor_class = nullptr;
        fa.item_data = nullptr;
        stash.actors.push_back(std::move(fa));
    }
    size_t retryable_count = stash.entries.size() + stash.actors.size();
    auto samples = summarize_failed_names(stash.entries, stash.actors);
    {
        std::lock_guard<std::mutex> lock(g_status_mutex);
        g_retry_stash = std::move(stash);
    }

    BridgeStatus st;
    st.request_id = job->request_id;
    st.build_name = job->build_name;
    st.command = job->command.empty() ? "spawn_build" : job->command;
    st.state = state;
    st.total = job->original_total > 0 ? job->original_total : job->entries.size();
    st.dispatched = job->dispatched;
    st.failed = job->failed;
    st.failed_retryable = retryable_count;
    st.skipped = job->skipped;
    st.remapped = job->remapped;
    st.recovered_on_retry = job->recovered_on_retry;
    st.current_wave = job->waves.size();
    st.total_waves = job->waves.size();
    st.batch_size = job->batch_size;
    st.batch_interval_ms = job->batch_interval_ms;
    st.wave_settle_ms = job->wave_settle_ms;
    st.eta_seconds = 0.0;
    st.failed_samples = std::move(samples);
    st.message = message;
    set_status(std::move(st));
    log_info(L"spawn_build " + utf8_to_wide(state) + L": " + utf8_to_wide(message) +
             L" (retryable=" + std::to_wstring(retryable_count) + L", UE caches cleaned up)");
}

bool spawn_single_entry(ActiveSpawnJob& job, const SpawnEntry& e, int32_t& out_new_id, unsigned long& out_exc, double extra_z_lift = 0.0)
{
    const auto& sf = g_spawn_fn_cache;
    out_new_id = -1;
    out_exc = 0;

    if (sf.parms_size == 0 || sf.parms_size > 512) return false;

    // For free real pieces, temporarily grant exact recipe items to player inventory
    // using cached inventories & cached piece requirements (zero repeated reflection/scans!)
    struct GrantedItem
    {
        RC::Unreal::UObject* inv = nullptr;
        RC::Unreal::UObject* item = nullptr;
        int32_t granted = 0;
        int32_t before = 0;
    };
    std::vector<GrantedItem> granted;

    if (job.has_ue_auth && !job.spawn_ghost && job.free_build && !job.invs.empty() && is_valid_obj(e.piece_data_obj))
    {
        auto it = job.reqs_cache.find(e.piece_data_obj);
        if (it == job.reqs_cache.end())
        {
            it = job.reqs_cache.emplace(e.piece_data_obj, read_piece_requirements(e.piece_data_obj)).first;
        }
        const auto& reqs = it->second;
        for (const auto& r : reqs)
        {
            int32_t need = r.amount;
            for (auto* inv : job.invs)
            {
                if (need <= 0 || !is_valid_obj(inv)) continue;
                int32_t before = inv_get_num(inv, r.item_data);
                if (before < 0) continue;
                inv_add_item(inv, r.item_data, need);
                int32_t after = inv_get_num(inv, r.item_data);
                int32_t got = (after > before) ? (after - before) : 0;
                if (got > 0)
                {
                    granted.push_back({ inv, r.item_data, got, before });
                    need -= got;
                }
            }
        }
    }

    alignas(32) uint8_t buf[512]{};
    if (sf.piece_index_offset >= 0 && sf.piece_index_offset + 4 <= (int32_t)sf.parms_size)
    {
        std::memcpy(buf + sf.piece_index_offset, &e.piece_data_index, sizeof(int32_t));
    }
    if (sf.transform_offset >= 0 && sf.transform_offset + sf.transform_layout.struct_size <= (int32_t)sf.parms_size)
    {
        write_transform_into_buf(buf + sf.transform_offset, sf.transform_layout,
                                 e.x, e.y, e.z + extra_z_lift, e.pitch, e.yaw, e.roll, e.scale_x, e.scale_y, e.scale_z);
    }
    if (sf.ghost_bool_prop)
    {
        int32_t goff = sf.ghost_bool_prop->GetOffset_Internal();
        if (goff >= 0 && goff < (int32_t)sf.parms_size)
            sf.ghost_bool_prop->SetPropertyValue(buf + goff, job.spawn_ghost);
    }
    if (sf.snapping_mode_offset >= 0 && sf.snapping_mode_offset + sf.snapping_mode_size <= (int32_t)sf.parms_size)
    {
        // EBuildSnappingMode::Free = 2 (use exact transform as given, never rely on interactive build preview)
        buf[sf.snapping_mode_offset] = EBUILD_SNAPPING_MODE_FREE;
    }
    if (sf.inv_array_offset >= 0 && sf.inv_array_offset + (int32_t)sizeof(RawTArrayHeader) <= (int32_t)sf.parms_size)
    {
        // Legacy 4-param 1.0.x builds pass TArray<UInventoryComponent*>
        if (!job.invs.empty())
        {
            RawTArrayHeader hdr{ job.invs.data(), (int32_t)job.invs.size(), (int32_t)job.invs.size() };
            std::memcpy(buf + sf.inv_array_offset, &hdr, sizeof(hdr));
        }
    }
    if (sf.piece_data_obj_offset >= 0 && is_valid_obj(e.piece_data_obj) &&
        sf.piece_data_obj_offset + 8 <= (int32_t)sf.parms_size)
    {
        std::memcpy(buf + sf.piece_data_obj_offset, &e.piece_data_obj, sizeof(void*));
    }

    // Fast cached GlobalBuildingManager.GeneratedPieceID read (zero GUObjectArray scans per piece!)
    int32_t before_id = job.has_ue_auth ? get_newest_piece_id_from_gbm(job.gbm) : -1;
    bool called_ok = safe_process_event(job.bmc, sf.fn, buf, &out_exc);
    int32_t after_id = job.has_ue_auth ? get_newest_piece_id_from_gbm(job.gbm) : -1;

    // Refund any unconsumed temporary items so the player's inventory is never modified
    for (const auto& g : granted)
    {
        int32_t now = inv_get_num(g.inv, g.item);
        int32_t extra = (now > g.before) ? (now - g.before) : 0;
        if (extra > 0)
        {
            inv_remove_item(g.inv, g.item, std::min(extra, g.granted));
        }
    }

    if (!called_ok) return false;
    if (job.has_ue_auth && before_id >= 0 && after_id >= 0)
    {
        if (after_id > before_id)
        {
            out_new_id = after_id;
            return true;
        }
        return false;
    }
    // On dedicated server admin clients (!has_ue_auth), Server_SpawnBuilding is an async Client->Server RPC
    // whose GeneratedPieceID replicates asynchronously from the server — trust successful ProcessEvent!
    return true;
}

void step_active_job_on_game_thread()
{
    if (!g_active_job) return;

    // Clean, non-spammed bottom-up wave pacing:
    // * Strictly honors batch_interval_ms between micro-batches within a wave
    // * Pauses wave_settle_ms (~180-260ms) between every elevation/structural wave so UE5
    //   stability propagation & collision settle before upper floors, roofs, or props spawn!
    auto now = std::chrono::steady_clock::now();
    int64_t required_gap_ms = g_active_job->pending_wave_settle ? g_active_job->wave_settle_ms : g_active_job->batch_interval_ms;
    if (g_active_job->last_batch_at.time_since_epoch().count() != 0)
    {
        auto elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(now - g_active_job->last_batch_at).count();
        if (elapsed_ms < required_gap_ms) return;
    }
    g_active_job->last_batch_at = now;
    g_active_job->pending_wave_settle = false;

    // Re-validate PlayerController, BuildModeComponent, GlobalBuildingManager & Inventories once per batch
    if (!is_valid_obj(g_active_job->pc) || !is_valid_obj(g_active_job->bmc) || !ensure_spawn_fn_reflected(g_active_job->bmc))
    {
        finish_active_job("failed", "BuildModeComponent or Server_SpawnBuilding became invalid mid-delivery");
        return;
    }
    if (!is_valid_obj(g_active_job->gbm))
    {
        g_active_job->gbm = get_global_building_manager();
    }
    if (g_active_job->has_ue_auth && !g_active_job->spawn_ghost && g_active_job->free_build)
    {
        bool invs_ok = !g_active_job->invs.empty();
        for (auto* inv : g_active_job->invs)
        {
            if (!is_valid_obj(inv)) { invs_ok = false; break; }
        }
        if (!invs_ok)
        {
            g_active_job->invs = get_player_inventories(g_active_job->pc);
            if (!g_active_job->invs.empty()) ensure_inv_fns_reflected(g_active_job->invs[0]);
        }
    }

    if (!g_active_job->exited_build_mode)
    {
        g_active_job->exited_build_mode = true;
        call_void_noarg(g_active_job->bmc, L"ExitAnyMode");
    }

    auto advance_or_finish = [&]() -> bool {
        if (!g_active_job) return true;

        // Skip any empty waves cleanly
        while (g_active_job->wave_idx < g_active_job->waves.size() &&
               g_active_job->wave_cursor >= g_active_job->waves[g_active_job->wave_idx].end_idx)
        {
            g_active_job->wave_idx += 1;
            if (g_active_job->wave_idx < g_active_job->waves.size())
            {
                g_active_job->wave_cursor = g_active_job->waves[g_active_job->wave_idx].start_idx;
                g_active_job->pending_wave_settle = true;
                g_active_job->last_batch_at = std::chrono::steady_clock::now();
                return true; // Pause wave_settle_ms before starting next elevation/structural wave!
            }
        }

        if (g_active_job->wave_idx < g_active_job->waves.size()) return false;

        // All waves in current pass completed! If any structural pieces failed without SEH exception,
        // schedule a clean bottom-up retry wave after all lower supports & floors have settled!
        if (!g_active_job->retry_entries.empty() && g_active_job->retry_pass < 2)
        {
            g_active_job->retry_pass += 1;
            g_active_job->entries = std::move(g_active_job->retry_entries);
            g_active_job->retry_entries.clear();
            g_active_job->actor_entries.clear();
            plan_bottom_up_delivery_waves(*g_active_job, true);
            g_active_job->last_batch_at = std::chrono::steady_clock::now();
            log_info(L"Retry pass #" + std::to_wstring(g_active_job->retry_pass) + L" queued: " +
                     std::to_wstring(g_active_job->entries.size()) + L" piece(s) in " +
                     std::to_wstring(g_active_job->waves.size()) + L" bottom-up wave(s)");
            return true;
        }

        // Remaining retry_entries after final pass are genuine failures — record for manual Push Failed Pieces!
        for (const auto& fe : g_active_job->retry_entries)
        {
            g_active_job->failed += 1;
            g_active_job->failed_entries.push_back(fe);
            if (g_active_job->failed <= 8)
            {
                std::wostringstream w;
                w << L"Piece failed after retries: idx=" << fe.piece_data_index
                  << L" tier=" << (int)fe.tier << L" (" << utf8_to_wide(fe.debug_name) << L")";
                log_info(w.str());
            }
        }
        g_active_job->retry_entries.clear();

        std::ostringstream msg;
        msg << "Spawned " << g_active_job->dispatched << " object(s)";
        if (g_active_job->items_dispatched > 0 || g_active_job->actors_dispatched > 0)
        {
            size_t pcs = g_active_job->dispatched - g_active_job->items_dispatched - g_active_job->actors_dispatched;
            msg << " (" << pcs << " pieces";
            if (g_active_job->items_dispatched > 0) msg << ", " << g_active_job->items_dispatched << " items";
            if (g_active_job->actors_dispatched > 0) msg << ", " << g_active_job->actors_dispatched << " actors";
            msg << ")";
        }
        if (g_active_job->recovered_on_retry > 0)
            msg << " [" << g_active_job->recovered_on_retry << " recovered on retry]";
        msg << " (" << g_active_job->failed << " failed, " << g_active_job->skipped << " skipped)";
        finish_active_job(g_active_job->failed > 0 ? "complete_with_errors" : "complete", msg.str());
        return true;
    };

    if (advance_or_finish()) return;

    const int batch_limit = std::max(1, g_active_job->batch_size);
    const size_t active_wave_idx = g_active_job->wave_idx;
    const auto batch_start = std::chrono::steady_clock::now();

    // Keep game-thread frame time butter-smooth (<= 2.2 ms per EngineTick, never drops 60/120 FPS frames!)
    for (int step = 0; step < batch_limit; ++step)
    {
        // Never cross wave boundaries in the same batch tick — always let the completed wave settle first!
        if (!g_active_job || g_active_job->wave_idx != active_wave_idx) break;
        const auto& wave = g_active_job->waves[active_wave_idx];
        if (g_active_job->wave_cursor >= wave.end_idx) break;

        if (step > 0)
        {
            auto spent_us = std::chrono::duration_cast<std::chrono::microseconds>(
                                std::chrono::steady_clock::now() - batch_start)
                                .count();
            int64_t budget_us = wave.is_actor_wave ? 1800 : 2200;
            if (spent_us >= budget_us) break;
            if (wave.is_actor_wave && step >= 2) break;
        }

        if (!wave.is_actor_wave)
        {
            const auto e = g_active_job->entries[g_active_job->wave_cursor++];
            // On final retry pass (#2) or manual retry-failed, apply subtle micro-lift so props/walls clear collision planes
            double z_lift = g_active_job->manual_z_lift + ((g_active_job->retry_pass >= 2 && e.tier >= 4) ? 0.75 : 0.0);
            int32_t new_id = -1;
            unsigned long exc = 0;
            if (spawn_single_entry(*g_active_job, e, new_id, exc, z_lift))
            {
                g_active_job->dispatched += 1;
                if (g_active_job->retry_pass > 0 || g_active_job->command == "retry_failed") g_active_job->recovered_on_retry += 1;
                if (new_id > 0) g_active_job->spawned_piece_ids.push_back(new_id);
            }
            else
            {
                if (exc != 0)
                {
                    g_active_job->failed += 1;
                    g_active_job->failed_entries.push_back(e);
                    std::ostringstream msg;
                    msg << "Aborted safely after UE5 exception 0x" << std::hex << exc << std::dec
                        << " (" << g_active_job->dispatched << " spawned before abort)";
                    finish_active_job("failed", msg.str());
                    return;
                }
                g_active_job->retry_entries.push_back(e);
            }
        }
        else
        {
            const auto ae = g_active_job->actor_entries[g_active_job->wave_cursor++];
            unsigned long exc = 0;
            RC::Unreal::UObject* spawned_actor = nullptr;
            if (spawn_single_actor_or_item(g_active_job->pc, ae, exc, &spawned_actor, &g_active_job->item_mesh_cache))
            {
                if (is_valid_obj(spawned_actor)) g_spawned_extra_actors.push_back(spawned_actor);
                g_active_job->dispatched += 1;
                if (g_active_job->command == "retry_failed") g_active_job->recovered_on_retry += 1;
                if (ae.is_world_item) g_active_job->items_dispatched += 1;
                else g_active_job->actors_dispatched += 1;
            }
            else
            {
                g_active_job->failed += 1;
                g_active_job->failed_actors.push_back(ae);
                if (exc != 0)
                {
                    g_active_job->failed += 0;
                    std::ostringstream msg;
                    msg << "Aborted safely after UE5 actor exception 0x" << std::hex << exc << std::dec
                        << " (" << g_active_job->dispatched << " spawned before abort)";
                    finish_active_job("failed", msg.str());
                    return;
                }
                if (g_active_job->failed <= 10)
                {
                    log_info(L"Actor/item spawn failed: " + utf8_to_wide(ae.debug_name));
                }
            }
        }
    }

    // Check if wave just completed (sets wave_settle pause or finishes job)
    bool just_settled_or_done = advance_or_finish();
    if (!g_active_job)
    {
        invalidate_health_cache();
        return;
    }
    (void)just_settled_or_done;

    // Schedule next EngineTick wake-up so intermediate frames skip g_queue_mutex completely!
    int64_t next_gap = g_active_job->pending_wave_settle ? g_active_job->wave_settle_ms : g_active_job->batch_interval_ms;
    g_next_job_tick_ms.store(steady_now_ms() + next_gap, std::memory_order_release);

    if (g_active_job)
    {
        size_t cur_w = std::min(g_active_job->wave_idx + 1, g_active_job->waves.size());
        std::string wlabel = (g_active_job->wave_idx < g_active_job->waves.size())
            ? g_active_job->waves[g_active_job->wave_idx].label
            : "Finishing...";
        double eta = estimate_remaining_eta_seconds(*g_active_job);

        BridgeStatus st;
        st.request_id = g_active_job->request_id;
        st.build_name = g_active_job->build_name;
        st.command = g_active_job->command.empty() ? "spawn_build" : g_active_job->command;
        st.state = "spawning";
        st.total = g_active_job->original_total;
        st.dispatched = g_active_job->dispatched;
        st.failed = g_active_job->failed;
        st.skipped = g_active_job->skipped;
        st.remapped = g_active_job->remapped;
        st.recovered_on_retry = g_active_job->recovered_on_retry;
        st.current_wave = cur_w;
        st.total_waves = g_active_job->waves.size();
        st.wave_label = wlabel;
        st.batch_size = g_active_job->batch_size;
        st.batch_interval_ms = g_active_job->batch_interval_ms;
        st.wave_settle_ms = g_active_job->wave_settle_ms;
        st.eta_seconds = eta;
        st.message = "Wave " + std::to_string(cur_w) + "/" + std::to_string(g_active_job->waves.size()) +
                     " (" + wlabel + ") · " + std::to_string(g_active_job->dispatched) + " / " +
                     std::to_string(g_active_job->original_total);
        set_status(std::move(st));
    }
}

// ----------------------------------------------------------------------------
// GlobalBuildingManager.BuildingPieces (TMap<int32, FBuildingPieceState>) Capture
// 100% Runtime-Reflected + SEH-Guarded (captures EVERY instanced vanilla & modded piece!)
// ----------------------------------------------------------------------------
struct CapturedWorldPiece
{
    int32_t id = 0;
    int32_t piece_data_index = 0;
    double x = 0, y = 0, z = 0;
    double pitch = 0, yaw = 0, roll = 0;
    bool is_ghosted = false;
    bool from_actor = false;
    std::string piece_data_name;
    std::string class_name;
    std::vector<int32_t> neighbors;
};

struct RawScriptSparseArray
{
    void* Data;
    int32_t ArrayNum;
    int32_t ArrayMax;
    // FScriptBitArray AllocationFlags (TInlineAllocator<4>):
    uint32_t InlineFlags[4];
    uint32_t* SecondaryFlags;
    int32_t NumBits;
    int32_t MaxBits;
};

struct ReflectedBuildingMapLayout
{
    bool probed = false;
    bool valid = false;
    int32_t key_offset = 0;
    int32_t value_offset = 8;
    int32_t elem_stride = 0;
    // Inside FBuildingPieceState -> ClientVisible:
    int32_t cv_offset = -1;
    int32_t idx_offset = -1;
    int32_t loc_offset = -1;
    int32_t loc_size = 24;
    int32_t yaw_offset = -1;
    int32_t yaw_size = 4;
    int32_t ghost_offset = -1;
    uint8_t ghost_mask = 1;
    // Inside FBuildingPieceState -> ServerOnly:
    int32_t so_offset = -1;
    int32_t neighbors_offset = -1;
};

ReflectedBuildingMapLayout g_bm_layout{};

bool ensure_building_map_reflected(RC::Unreal::UObject* gbm)
{
    if (g_bm_layout.probed) return g_bm_layout.valid;
    if (!is_valid_obj(gbm)) return false;
    g_bm_layout.probed = true;

    auto* prop = gbm->GetPropertyByNameInChain(L"BuildingPieces");
    if (!prop) return false;
    auto* map_prop = static_cast<RC::Unreal::FMapProperty*>(prop);
    auto* key_prop = map_prop->GetKeyProp();
    auto* val_prop = map_prop->GetValueProp();
    if (!key_prop || !val_prop) return false;

    const auto& ml = map_prop->GetMapLayout();
    int32_t key_size = key_prop->GetElementSize();
    int32_t val_size = val_prop->GetElementSize();
    // UE 5.6 FScriptMapLayout: KeyOffset is ALWAYS 0 (not stored), ValueOffset is at +0, SetLayout.Size is at +12
    g_bm_layout.key_offset = 0;
    g_bm_layout.value_offset = ml.ValueOffset;

    // Self-verify ValueOffset (for int32 key + 8-byte aligned struct value, ValueOffset is 4 or 8)
    if (g_bm_layout.value_offset < key_size || g_bm_layout.value_offset > 32)
    {
        g_bm_layout.value_offset = (key_size + 7) & ~7;
    }

    int32_t min_expected = g_bm_layout.value_offset + val_size;
    int32_t chosen_stride = 0;
    if (ml.SetLayout.SparseArrayLayout.Size >= min_expected && ml.SetLayout.SparseArrayLayout.Size <= min_expected + 64)
    {
        chosen_stride = ml.SetLayout.SparseArrayLayout.Size;
    }
    else if (ml.SetLayout.Size >= min_expected && ml.SetLayout.Size <= min_expected + 64)
    {
        chosen_stride = ml.SetLayout.Size;
    }
    if (chosen_stride <= 0)
    {
        // Fallback: TSetElement<TPair<K,V>> = Pair + FSetElementId(4) + int32 HashIndex(4), 8-byte aligned
        chosen_stride = ((min_expected + 8) + 7) & ~7;
    }
    g_bm_layout.elem_stride = chosen_stride;

    auto* val_sp = static_cast<RC::Unreal::FStructProperty*>(val_prop);
    auto* state_st = val_sp->GetStruct().ObjectPtr;
    if (!is_valid_obj(state_st)) return false;

    for (RC::Unreal::FField* f = state_st->GetChildProperties(); f != nullptr; f = f->Next())
    {
        auto* fp = static_cast<RC::Unreal::FProperty*>(f);
        std::string fn = to_lower_ascii(wide_to_utf8(fp->GetName()));
        if (fn == "clientvisible")
        {
            g_bm_layout.cv_offset = fp->GetOffset_Internal();
            auto* cv_st = static_cast<RC::Unreal::FStructProperty*>(fp)->GetStruct().ObjectPtr;
            if (is_valid_obj(cv_st))
            {
                for (RC::Unreal::FField* cf = cv_st->GetChildProperties(); cf != nullptr; cf = cf->Next())
                {
                    auto* cfp = static_cast<RC::Unreal::FProperty*>(cf);
                    std::string cfn = to_lower_ascii(wide_to_utf8(cfp->GetName()));
                    int32_t coff = cfp->GetOffset_Internal();
                    int32_t csz = cfp->GetElementSize();
                    if (cfn == "buildingpiecedataindex") g_bm_layout.idx_offset = coff;
                    else if (cfn == "location") { g_bm_layout.loc_offset = coff; g_bm_layout.loc_size = csz; }
                    else if (cfn == "yaw") { g_bm_layout.yaw_offset = coff; g_bm_layout.yaw_size = csz; }
                    else if (cfn == "bghosted")
                    {
                        auto* bp = static_cast<RC::Unreal::FBoolProperty*>(cfp);
                        g_bm_layout.ghost_offset = coff + bp->GetByteOffset();
                        g_bm_layout.ghost_mask = bp->GetByteMask();
                    }
                }
            }
        }
        else if (fn == "serveronly")
        {
            g_bm_layout.so_offset = fp->GetOffset_Internal();
            auto* so_st = static_cast<RC::Unreal::FStructProperty*>(fp)->GetStruct().ObjectPtr;
            if (is_valid_obj(so_st))
            {
                for (RC::Unreal::FField* sf = so_st->GetChildProperties(); sf != nullptr; sf = sf->Next())
                {
                    auto* sfp = static_cast<RC::Unreal::FProperty*>(sf);
                    std::string sfn = to_lower_ascii(wide_to_utf8(sfp->GetName()));
                    if (sfn == "neighborbuildingpieceids")
                    {
                        g_bm_layout.neighbors_offset = sfp->GetOffset_Internal();
                    }
                }
            }
        }
    }

    g_bm_layout.valid = (g_bm_layout.elem_stride > 0 && g_bm_layout.cv_offset >= 0 &&
                         g_bm_layout.idx_offset >= 0 && g_bm_layout.loc_offset >= 0 && g_bm_layout.yaw_offset >= 0);

    std::wostringstream log;
    log << L"Reflected BuildingPieces TMap -> keyOff=" << g_bm_layout.key_offset
        << L" valOff=" << g_bm_layout.value_offset
        << L" stride=" << g_bm_layout.elem_stride << L" (valSize=" << val_size
        << L" setSize=" << ml.SetLayout.Size << L" saSize=" << ml.SetLayout.SparseArrayLayout.Size << L")"
        << L" cv@" << g_bm_layout.cv_offset << L" idx@" << g_bm_layout.idx_offset
        << L" loc@" << g_bm_layout.loc_offset << L"/" << g_bm_layout.loc_size
        << L" yaw@" << g_bm_layout.yaw_offset << L"/" << g_bm_layout.yaw_size
        << L" so@" << g_bm_layout.so_offset << L" nb@" << g_bm_layout.neighbors_offset
        << L" valid=" << (g_bm_layout.valid ? L"true" : L"false");
    log_info(log.str());
    return g_bm_layout.valid;
}

// Plain POD struct for SEH-protected TMap extraction (no C++ destructors inside __try)
struct RawCapturedPod
{
    int32_t id;
    int32_t data_idx;
    double x, y, z;
    double yaw;
    uint8_t is_ghost;
    int32_t nb_count;
    int32_t nb[16];
};

int32_t seh_read_building_map_pods(void* map_ptr, const ReflectedBuildingMapLayout* lay,
                                   RawCapturedPod* out_buf, int32_t max_out, int32_t* out_total_allocated)
{
    if (!map_ptr || !lay || !lay->valid) return 0;
    __try
    {
        const auto* sa = reinterpret_cast<const RawScriptSparseArray*>(map_ptr);
        if (!sa->Data || sa->ArrayNum <= 0 || sa->ArrayNum > 200000 || sa->ArrayMax < sa->ArrayNum)
            return 0;

        // Choose inline vs secondary bitset
        const uint32_t* bits = sa->InlineFlags;
        if (sa->MaxBits > 128)
        {
            if (!sa->SecondaryFlags) return 0;
            bits = sa->SecondaryFlags;
        }
        int32_t limit = sa->ArrayNum;
        if (sa->NumBits > 0 && sa->NumBits < limit) limit = sa->NumBits;

        int32_t written = 0;
        int32_t alloc_count = 0;
        const uint8_t* base = static_cast<const uint8_t*>(sa->Data);

        for (int32_t i = 0; i < limit; ++i)
        {
            uint32_t word = bits[i >> 5];
            if ((word & (1u << (i & 31))) == 0) continue;
            ++alloc_count;
            if (!out_buf || written >= max_out) continue;

            const uint8_t* elem = base + (size_t)i * (size_t)lay->elem_stride;
            int32_t piece_id = 0;
            std::memcpy(&piece_id, elem + lay->key_offset, sizeof(int32_t));
            if (piece_id < 0) continue;

            const uint8_t* state = elem + lay->value_offset;
            const uint8_t* cv = state + lay->cv_offset;

            RawCapturedPod pod{};
            pod.id = piece_id;
            std::memcpy(&pod.data_idx, cv + lay->idx_offset, sizeof(int32_t));

            if (lay->loc_size >= 24)
            {
                double d[3]{};
                std::memcpy(d, cv + lay->loc_offset, 24);
                pod.x = d[0]; pod.y = d[1]; pod.z = d[2];
            }
            else
            {
                float f[3]{};
                std::memcpy(f, cv + lay->loc_offset, 12);
                pod.x = f[0]; pod.y = f[1]; pod.z = f[2];
            }

            if (lay->yaw_size >= 8)
            {
                std::memcpy(&pod.yaw, cv + lay->yaw_offset, sizeof(double));
            }
            else
            {
                float fy = 0.0f;
                std::memcpy(&fy, cv + lay->yaw_offset, sizeof(float));
                pod.yaw = (double)fy;
            }

            if (lay->ghost_offset >= 0)
            {
                pod.is_ghost = (cv[lay->ghost_offset] & lay->ghost_mask) ? 1 : 0;
            }

            if (lay->so_offset >= 0 && lay->neighbors_offset >= 0)
            {
                const auto* nb_arr = reinterpret_cast<const RawTArrayHeader*>(state + lay->so_offset + lay->neighbors_offset);
                if (nb_arr->Data && nb_arr->Num > 0 && nb_arr->Num <= 128 && nb_arr->Max >= nb_arr->Num)
                {
                    const int32_t* nb_ids = static_cast<const int32_t*>(nb_arr->Data);
                    int32_t cnt = nb_arr->Num < 16 ? nb_arr->Num : 16;
                    pod.nb_count = cnt;
                    for (int32_t k = 0; k < cnt; ++k) pod.nb[k] = nb_ids[k];
                }
            }

            out_buf[written++] = pod;
        }
        if (out_total_allocated) *out_total_allocated = alloc_count;
        return written;
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        return -1;
    }
}

int32_t count_global_building_pieces()
{
    auto* gbm = get_global_building_manager();
    if (!is_valid_obj(gbm) || !ensure_building_map_reflected(gbm)) return -1;
    void* map_ptr = gbm->GetValuePtrByPropertyNameInChain(L"BuildingPieces");
    int32_t total = 0;
    int32_t res = seh_read_building_map_pods(map_ptr, &g_bm_layout, nullptr, 0, &total);
    return res >= 0 ? total : -1;
}

bool check_cooked_bridge_pak_mounted()
{
    auto* cls = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Game/Mods/RSDWBuilderBridge/BPFL_RSDWBuilderBridge.BPFL_RSDWBuilderBridge_C", false, false);
    if (is_valid_obj(cls)) return true;
    auto* cdo = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Game/Mods/RSDWBuilderBridge/BPFL_RSDWBuilderBridge.Default__BPFL_RSDWBuilderBridge_C", false, false);
    if (is_valid_obj(cdo)) return true;
    auto* actor_cls = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Game/Mods/RSDWBuilderBridge/BP_RSDWBuilderBridge.BP_RSDWBuilderBridge_C", false, false);
    return is_valid_obj(actor_cls);
}

bool call_is_game_paused(RC::Unreal::UObject* world_ctx)
{
    if (!is_valid_obj(world_ctx)) return false;
    auto* gps = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(
        nullptr, L"/Script/Engine.Default__GameplayStatics", false, false);
    if (!is_valid_obj(gps)) return false;
    auto* fn = gps->GetFunctionByNameInChain(L"IsGamePaused");
    if (!is_valid_obj(fn)) return false;
    uint16_t sz = fn->GetParmsSize();
    if (sz < 9 || sz > 64) return false;
    alignas(16) uint8_t buf[64]{};
    safe_init_fn_params(fn, buf, sz);
    std::memcpy(buf, &world_ctx, sizeof(world_ctx));
    bool ok = safe_process_event(gps, fn, buf);
    bool paused = ok && (buf[8] != 0);
    safe_destroy_fn_params(fn, buf, sz);
    return paused;
}

// ----------------------------------------------------------------------------
// Settings Menu Server Authority / Admin Integration (Dynamic C ABI — Zero Hard Dependency)
// ----------------------------------------------------------------------------
std::wstring get_mod_dir_w();

std::atomic<bool> g_sm_local_pin_unlocked{ false };
std::mutex g_player_name_mutex;
std::string g_cached_player_name;

HMODULE find_settings_menu_module()
{
    std::wstring mod_dir = get_mod_dir_w();
    if (mod_dir.empty()) return nullptr;
    size_t slash = mod_dir.find_last_of(L"\\/");
    if (slash == std::wstring::npos) return nullptr;
    std::wstring mods_dir = mod_dir.substr(0, slash);
    std::wstring sm_dll = mods_dir + L"\\SettingsMenu\\dlls\\main.dll";
    return GetModuleHandleW(sm_dll.c_str());
}

int seh_read_fstring_pod(const void* fstr_ptr, wchar_t* out_buf, int max_chars)
{
    if (!fstr_ptr || !out_buf || max_chars <= 1) return 0;
    __try
    {
        struct RawFString { const wchar_t* Data; int32_t Num; int32_t Max; };
        const auto* fs = reinterpret_cast<const RawFString*>(fstr_ptr);
        if (!fs->Data || fs->Num <= 0 || fs->Num > 256 || fs->Max < fs->Num) return 0;
        int len = fs->Num;
        if (len > 0 && fs->Data[len - 1] == L'\0') --len;
        if (len <= 0) return 0;
        if (len >= max_chars) len = max_chars - 1;
        std::wmemcpy(out_buf, fs->Data, (size_t)len);
        out_buf[len] = L'\0';
        return len;
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        return 0;
    }
}

std::string get_local_player_name(RC::Unreal::UObject* pc)
{
    if (!is_valid_obj(pc))
    {
        std::lock_guard<std::mutex> lk(g_player_name_mutex);
        return g_cached_player_name;
    }
    RC::Unreal::UObject* ps = nullptr;
    if (void* p = pc->GetValuePtrByPropertyNameInChain(L"PlayerState"))
    {
        ps = *reinterpret_cast<RC::Unreal::UObject**>(p);
    }
    if (is_valid_obj(ps))
    {
        if (void* name_ptr = ps->GetValuePtrByPropertyNameInChain(L"PlayerNamePrivate"))
        {
            wchar_t wbuf[128]{};
            int n = seh_read_fstring_pod(name_ptr, wbuf, 128);
            if (n > 0)
            {
                std::string name = wide_to_utf8(std::wstring(wbuf, (size_t)n));
                if (!name.empty())
                {
                    std::lock_guard<std::mutex> lk(g_player_name_mutex);
                    g_cached_player_name = name;
                    return name;
                }
            }
        }
    }
    std::lock_guard<std::mutex> lk(g_player_name_mutex);
    return g_cached_player_name;
}

const char* sm_role_name(int role)
{
    switch (role)
    {
    case 1: return "Standalone";
    case 2: return "ListenServer";
    case 3: return "DedicatedServer";
    case 4: return "RemoteClient";
    default: return "Menu";
    }
}

struct ServerAuthorityState
{
    bool sm_loaded = false;
    std::string sm_version;
    int role = 0; // 0=Menu, 1=Standalone, 2=ListenServer, 3=DedicatedServer, 4=RemoteClient
    std::string role_name = "Menu";
    bool in_world = false;
    bool ue_has_authority = false;
    bool is_host = false;
    bool is_server = false;
    bool is_client = false;
    bool is_admin = false;
    bool has_pin = false;
    bool cheat_locked = false;
    bool pin_unlocked = false;
    bool authorized = false;
    bool need_pin = false;
    bool can_summon = false;
    bool can_export = false;
    std::string player_name;
    std::string label = "In Menu";
    std::string reason;
};

ServerAuthorityState evaluate_server_authority(bool in_world, bool ue_has_authority, const std::string& player_name)
{
    ServerAuthorityState a;
    a.in_world = in_world;
    a.ue_has_authority = ue_has_authority;
    a.player_name = player_name;

    HMODULE sm = find_settings_menu_module();
    a.sm_loaded = (sm != nullptr);

    using GetIntFn = int(__cdecl*)();
    using GetStrFn = const char*(__cdecl*)();
    using IsAdminFn = int(__cdecl*)(const char*);

    int sm_role = -1;
    bool sm_is_admin = false;
    bool sm_cheat_locked = false;
    bool sm_cheat_unlocked = false;

    if (sm)
    {
        if (auto fn = reinterpret_cast<GetStrFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_Version"))))
        {
            const char* v = fn();
            if (v) a.sm_version = v;
        }
        if (auto fn = reinterpret_cast<GetIntFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_GetRole"))))
        {
            sm_role = fn();
        }
        if (auto fn = reinterpret_cast<GetIntFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_HasPin"))))
        {
            a.has_pin = (fn() != 0);
        }
        if (auto fn = reinterpret_cast<GetIntFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_CheatLockedV1"))))
        {
            sm_cheat_locked = (fn() != 0);
        }
        if (auto fn = reinterpret_cast<GetIntFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_CheatUnlockedV1"))))
        {
            sm_cheat_unlocked = (fn() != 0);
        }
        if (auto fn = reinterpret_cast<IsAdminFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_IsAdmin"))))
        {
            if (!player_name.empty()) sm_is_admin = (fn(player_name.c_str()) != 0);
        }
    }

    if (sm_role >= 0 && sm_role <= 4)
    {
        a.role = sm_role;
    }
    else
    {
        if (!in_world) a.role = 0;
        else a.role = ue_has_authority ? 1 : 4;
    }
    // If Settings Menu still reports Menu right after entering a world, prefer live UE world check
    if (a.role == 0 && in_world)
    {
        a.role = ue_has_authority ? 1 : 4;
    }
    if (!in_world || a.role == 0)
    {
        g_sm_local_pin_unlocked.store(false, std::memory_order_release);
    }

    a.role_name = sm_role_name(a.role);
    a.is_host = (a.role == 1 || a.role == 2) || (in_world && ue_has_authority && a.role != 3);
    a.is_server = (a.role == 2 || a.role == 3);
    a.is_client = (a.role == 4) || (in_world && !ue_has_authority);
    a.cheat_locked = sm_cheat_locked;
    a.pin_unlocked = sm_cheat_unlocked || sm_is_admin || g_sm_local_pin_unlocked.load(std::memory_order_acquire);
    a.is_admin = (a.is_host || a.is_server || sm_is_admin || a.pin_unlocked);

    if (!in_world)
    {
        a.authorized = false;
        a.need_pin = false;
        a.can_summon = false;
        a.can_export = false;
        a.label = "In Menu";
        a.reason = "Load into a world to summon or export buildings.";
    }
    else if (a.cheat_locked && !a.pin_unlocked)
    {
        a.authorized = false;
        a.need_pin = true;
        a.can_summon = false;
        a.can_export = true;
        a.label = "PIN Locked";
        a.reason = "Building spawn is locked by Settings Menu / Honest Playthrough. Enter your Admin / Cheat PIN to unlock for this session.";
    }
    else if (a.is_client && !a.is_admin)
    {
        a.authorized = false;
        a.need_pin = true;
        a.can_summon = false;
        a.can_export = true;
        a.label = "Guest (PIN Required)";
        a.reason = "Connected to a server as a non-admin guest. Enter the Settings Menu Server PIN (or be granted admin by the server) to unlock admin controls.";
    }
    else if (a.is_client && a.is_admin)
    {
        a.authorized = true;
        a.need_pin = false;
        a.can_summon = true;
        a.can_export = true;
        a.label = ue_has_authority ? "Server Admin" : "Server Admin (Client)";
        a.reason = ue_has_authority
            ? "Verified server admin."
            : "Verified server admin via Settings Menu. Live build push, area purge, and export are enabled.";
    }
    else
    {
        a.authorized = true;
        a.need_pin = false;
        a.can_summon = ue_has_authority;
        a.can_export = true;
        if (a.role == 2) a.label = "Host / Admin";
        else if (a.role == 3) a.label = "Server Authority";
        else a.label = a.pin_unlocked && a.cheat_locked ? "Solo (PIN Unlocked)" : "Host / Solo";
        a.reason = "Authorized with world host authority.";
    }
    return a;
}

std::string serialize_authority_json(const ServerAuthorityState& a)
{
    std::ostringstream os;
    os << "{"
       << "\"sm_loaded\":" << (a.sm_loaded ? "true" : "false") << ","
       << "\"sm_version\":" << json_escape(a.sm_version) << ","
       << "\"role\":" << a.role << ","
       << "\"role_name\":" << json_escape(a.role_name) << ","
       << "\"in_world\":" << (a.in_world ? "true" : "false") << ","
       << "\"ue_has_authority\":" << (a.ue_has_authority ? "true" : "false") << ","
       << "\"is_host\":" << (a.is_host ? "true" : "false") << ","
       << "\"is_server\":" << (a.is_server ? "true" : "false") << ","
       << "\"is_client\":" << (a.is_client ? "true" : "false") << ","
       << "\"is_admin\":" << (a.is_admin ? "true" : "false") << ","
       << "\"has_pin\":" << (a.has_pin ? "true" : "false") << ","
       << "\"cheat_locked\":" << (a.cheat_locked ? "true" : "false") << ","
       << "\"pin_unlocked\":" << (a.pin_unlocked ? "true" : "false") << ","
       << "\"authorized\":" << (a.authorized ? "true" : "false") << ","
       << "\"need_pin\":" << (a.need_pin ? "true" : "false") << ","
       << "\"can_summon\":" << (a.can_summon ? "true" : "false") << ","
       << "\"can_export\":" << (a.can_export ? "true" : "false") << ","
       << "\"player_name\":" << json_escape(a.player_name) << ","
       << "\"label\":" << json_escape(a.label) << ","
       << "\"reason\":" << json_escape(a.reason)
       << "}";
    return os.str();
}

ServerAuthorityState gt_evaluate_current_authority()
{
    auto* pc = get_local_player_controller();
    auto* pawn = get_local_pawn(pc);
    bool in_world = is_valid_obj(pawn);
    bool ue_auth = in_world && call_bool_getter(pc, L"HasAuthority", true);
    std::string pname = in_world ? get_local_player_name(pc) : std::string();
    return evaluate_server_authority(in_world, ue_auth, pname);
}

std::string gt_handle_authority()
{
    ServerAuthorityState a = gt_evaluate_current_authority();
    return "{\"ok\":true,\"authority\":" + serialize_authority_json(a) + "}";
}

std::string handle_authority_unlock(const std::string& body, int& out_status)
{
    JsonVal req;
    JsonParser parser{ body, 0 };
    if (!parser.parse_value(req) || req.type != JsonVal::Object)
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Invalid JSON body\"}";
    }
    std::string pin = req.str("pin");
    if (pin.empty())
    {
        out_status = 400;
        return "{\"ok\":false,\"code\":0,\"error\":\"Enter the Server / Admin PIN.\"}";
    }

    HMODULE sm = find_settings_menu_module();
    if (!sm)
    {
        out_status = 503;
        return "{\"ok\":false,\"code\":-3,\"error\":\"Settings Menu is not loaded in this game session.\"}";
    }

    using CheckPinFn = int(__cdecl*)(const char*, const char*);
    auto fn_check = reinterpret_cast<CheckPinFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_CheckPin")));
    auto fn_unlock_helpy = reinterpret_cast<CheckPinFn>(reinterpret_cast<void*>(GetProcAddress(sm, "SettingsMenu_UnlockHelpyV1")));
    if (!fn_check && !fn_unlock_helpy)
    {
        out_status = 503;
        return "{\"ok\":false,\"code\":-3,\"error\":\"Installed Settings Menu build does not export PIN verification.\"}";
    }

    std::string pname;
    {
        std::lock_guard<std::mutex> lk(g_player_name_mutex);
        pname = g_cached_player_name;
    }

    int code = -3;
    if (fn_check) code = fn_check(pin.c_str(), pname.c_str());
    int hcode = -3;
    if (fn_unlock_helpy) hcode = fn_unlock_helpy(pin.c_str(), pname.c_str());

    if (code == 1 || hcode == 1)
    {
        g_sm_local_pin_unlocked.store(true, std::memory_order_release);
        invalidate_health_cache();
        std::string auth_json = run_on_game_thread(gt_handle_authority);
        JsonVal auth_doc;
        std::string auth_obj = "{}";
        if (parse_json(auth_json, auth_doc))
        {
            // Re-evaluate directly to return fresh authority block
            size_t pos = auth_json.find("\"authority\":");
            if (pos != std::string::npos)
            {
                auth_obj = auth_json.substr(pos + 12);
                if (!auth_obj.empty() && auth_obj.back() == '}') auth_obj.pop_back();
            }
        }
        out_status = 200;
        return "{\"ok\":true,\"code\":1,\"message\":\"Server Admin unlocked via Settings Menu PIN.\",\"authority\":" + auth_obj + "}";
    }

    int eff = (code != -3) ? code : hcode;
    if (eff == -2)
    {
        out_status = 429;
        return "{\"ok\":false,\"code\":-2,\"error\":\"Too many wrong PIN attempts. Wait a minute and try again.\"}";
    }
    if (eff == -1)
    {
        out_status = 400;
        return "{\"ok\":false,\"code\":-1,\"error\":\"No Server PIN is configured. Set one in Settings Menu -> Settings -> Hosting.\"}";
    }
    out_status = 403;
    return "{\"ok\":false,\"code\":0,\"error\":\"Wrong Server / Admin PIN.\"}";
}

// ----------------------------------------------------------------------------
// Endpoint Handlers (Executed on Game Thread ONLY when HTTP request arrives)
// ----------------------------------------------------------------------------
std::mutex g_health_cache_mutex;
std::string g_last_health_json;
int64_t g_last_health_ms = 0;
std::vector<std::string> g_cached_mod_roots;
size_t g_cached_piece_data_count = 0;
int64_t g_cached_mod_roots_ms = 0;
std::string g_cached_mod_roots_map;

int64_t steady_now_ms()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

void invalidate_health_cache()
{
    std::lock_guard<std::mutex> lk(g_health_cache_mutex);
    g_last_health_ms = 0;
}

// Persistent BuildingPieceData index cache (eliminates 4,000+ GetFullName() + 4-map rebuilds
// on every Summon and Capture! Validated via O(1) sample pointer check & map name.)
struct PieceIndexCache
{
    bool valid = false;
    int64_t built_ms = 0;
    RC::Unreal::UObject* sample_ptr = nullptr;
    std::unordered_map<std::string, std::pair<int32_t, RC::Unreal::UObject*>> by_path;
    std::unordered_map<std::string, std::pair<int32_t, RC::Unreal::UObject*>> by_stem;
    std::unordered_map<std::string, std::pair<int32_t, RC::Unreal::UObject*>> by_canonical_stem;
    std::unordered_map<int32_t, RC::Unreal::UObject*> by_idx;
    std::unordered_map<int32_t, std::string> pdn_by_idx;
};

PieceIndexCache g_piece_index_cache{};

void clear_piece_index_cache()
{
    g_piece_index_cache = {};
}

std::string extract_asset_stem_lower_helper(const std::string& p)
{
    size_t slash = p.rfind('/');
    std::string tail = (slash != std::string::npos) ? p.substr(slash + 1) : p;
    size_t dot = tail.find('.');
    if (dot != std::string::npos) tail = tail.substr(0, dot);
    return to_lower_ascii(tail);
}

std::string canonical_piece_stem_lower_helper(const std::string& stem_low)
{
    if (stem_low.rfind("buildpiece_da_", 0) == 0) return stem_low.substr(14);
    if (stem_low.rfind("buildpiece_", 0) == 0) return stem_low.substr(11);
    if (stem_low.rfind("da_", 0) == 0) return stem_low.substr(3);
    return stem_low;
}

void ensure_piece_index_cache(bool force = false)
{
    int64_t now_ms = steady_now_ms();
    if (!force && g_piece_index_cache.valid && !g_piece_index_cache.by_idx.empty() &&
        is_valid_obj(g_piece_index_cache.sample_ptr) && (now_ms - g_piece_index_cache.built_ms) < 120000)
    {
        return;
    }
    std::vector<RC::Unreal::UObject*> piece_assets;
    RC::Unreal::UObjectGlobals::FindAllOf(L"BuildingPieceData", piece_assets);

    PieceIndexCache next{};
    next.by_path.reserve(piece_assets.size() * 2);
    next.by_stem.reserve(piece_assets.size());
    next.by_canonical_stem.reserve(piece_assets.size());
    next.by_idx.reserve(piece_assets.size());
    next.pdn_by_idx.reserve(piece_assets.size());
    std::set<std::string> mod_roots;

    for (auto* a : piece_assets)
    {
        if (!is_valid_obj(a)) continue;
        std::wstring full_w = a->GetFullName();
        if (full_w.find(L"Default__") != std::wstring::npos) continue;
        std::string full = wide_to_utf8(full_w);
        std::string root = extract_ue_mod_root(full);
        if (!root.empty()) mod_roots.insert(root);

        int32_t idx = -1;
        if (auto* p = static_cast<int32_t*>(a->GetValuePtrByPropertyNameInChain(L"BuildingPieceDataIndex")))
            idx = *p;
        if (idx < 0) continue;
        if (!next.sample_ptr) next.sample_ptr = a;
        next.by_path[full] = { idx, a };
        size_t sp = full.find(' ');
        if (sp != std::string::npos) next.by_path[full.substr(sp + 1)] = { idx, a };
        std::string stem = extract_asset_stem_lower_helper(full);
        if (!stem.empty())
        {
            next.by_stem[stem] = { idx, a };
            std::string canon = canonical_piece_stem_lower_helper(stem);
            if (!canon.empty() && next.by_canonical_stem.find(canon) == next.by_canonical_stem.end())
            {
                next.by_canonical_stem[canon] = { idx, a };
            }
        }
        next.by_idx[idx] = a;
        next.pdn_by_idx[idx] = full;
    }

    next.valid = !next.by_idx.empty();
    next.built_ms = now_ms;
    g_piece_index_cache = std::move(next);

    // Also update health mod roots cache for free (zero duplicate scans!)
    g_cached_mod_roots.assign(mod_roots.begin(), mod_roots.end());
    g_cached_piece_data_count = piece_assets.size();
    g_cached_mod_roots_ms = now_ms;
}

std::string gt_handle_health()
{
    auto* pc = get_local_player_controller();
    auto* pawn = get_local_pawn(pc);
    auto* bmc = get_build_mode_component(pc);
    bool in_world = is_valid_obj(pawn);
    if (!in_world)
    {
        g_cached_local_pc = nullptr;
        g_cached_gbm = nullptr;
    }
    bool is_host = in_world && call_bool_getter(pc, L"HasAuthority", true);
    std::string player_name = in_world ? get_local_player_name(pc) : std::string();
    ServerAuthorityState auth = evaluate_server_authority(in_world, is_host, player_name);
    bool can_spawn = in_world && is_host && auth.authorized && is_valid_obj(bmc) && ensure_spawn_fn_reflected(bmc);
    bool cooked_pak = check_cooked_bridge_pak_mounted();
    bool is_paused = in_world && call_is_game_paused(pc);

    std::string map_name;
    if (in_world && is_valid_obj(pc))
    {
        if (auto* w = pc->GetWorld())
        {
            map_name = wide_to_utf8(reinterpret_cast<RC::Unreal::UObject*>(w)->GetName());
        }
    }

    Vec3 loc{};
    Rot3 rot{};
    if (in_world) call_get_actor_loc_rot(pawn, loc, rot);

    // Mounted paks/BuildingPieceData never change mid-session: cache for 120s (or until map change)
    // instead of running a 3,600+ UObject GUObjectArray scan every 5 seconds on the game thread!
    int64_t now_ms = steady_now_ms();
    bool map_changed = (!map_name.empty() && map_name != g_cached_mod_roots_map);
    if (map_changed)
    {
        g_cached_mod_roots_map = map_name;
        clear_piece_index_cache();
    }
    if (g_cached_mod_roots_ms == 0 || (g_cached_piece_data_count == 0 && (now_ms - g_cached_mod_roots_ms) >= 15000) ||
        map_changed || (now_ms - g_cached_mod_roots_ms) >= 120000)
    {
        if (in_world)
        {
            ensure_piece_index_cache(true);
        }
        else
        {
            g_cached_mod_roots_ms = now_ms;
        }
    }

    int32_t newest_id = in_world ? get_newest_piece_id() : -1;
    int32_t instanced_count = in_world ? count_global_building_pieces() : 0;
    // Never run a full GUObjectArray FindAllOf(L"BaseBuildingActor") scan during /health polling!
    size_t building_count = instanced_count > 0 ? (size_t)instanced_count : 0;

    std::ostringstream os;
    os << "{"
       << "\"ok\":true,"
       << "\"schema\":\"RSDWBuilderBridge.Player.v2\","
       << "\"bridge_type\":\"native_dll\","
       << "\"bridge_version\":" << json_escape(BRIDGE_VERSION) << ","
       << "\"timestamp_unix\":" << (int64_t)std::time(nullptr) << ","
       << "\"in_world\":" << (in_world ? "true" : "false") << ","
       << "\"is_host\":" << (is_host ? "true" : "false") << ","
       << "\"is_paused\":" << (is_paused ? "true" : "false") << ","
       << "\"cooked_pak_mounted\":" << (cooked_pak ? "true" : "false") << ","
       << "\"map_name\":" << json_escape(map_name) << ","
       << "\"can_spawn\":" << (can_spawn ? "true" : "false") << ","
       << "\"f6_active\":" << (g_f6_active.load(std::memory_order_acquire) ? "true" : "false") << ","
       << "\"newest_piece_id\":" << newest_id << ","
       << "\"spawn_fn_sig\":" << json_escape(g_spawn_fn_cache.summary) << ","
       << "\"building_count\":" << building_count << ","
       << "\"loaded_piece_data_count\":" << g_cached_piece_data_count << ","
       << "\"mounted_mod_roots\":[";
    bool first = true;
    for (const auto& r : g_cached_mod_roots)
    {
        if (!first) os << ",";
        first = false;
        os << json_escape(r);
    }
    os << "],"
       << "\"x\":" << fmt_num(loc.x) << ","
       << "\"y\":" << fmt_num(loc.y) << ","
       << "\"z\":" << fmt_num(loc.z) << ","
       << "\"pitch\":" << fmt_num(rot.pitch) << ","
       << "\"yaw\":" << fmt_num(rot.yaw) << ","
       << "\"roll\":" << fmt_num(rot.roll) << ","
       << "\"authority\":" << serialize_authority_json(auth) << ","
       << "\"status\":" << serialize_status_json()
       << "}";
    return os.str();
}

struct ParsedSpawnPieceRec
{
    std::string pdn;
    std::string cls;
    int32_t fallback_idx = -1;
    double x = 0, y = 0, z = 0, pitch = 0, yaw = 0, roll = 0, sx = 1, sy = 1, sz = 1;
};

struct ParsedSpawnExtraActor
{
    bool is_world_item = false;
    std::string actor_class;
    std::string item_path;
    std::string item_name;
    int32_t count = 1;
    double x = 0, y = 0, z = 0, pitch = 0, yaw = 0, roll = 0, sx = 1, sy = 1, sz = 1;
};

struct ParsedSpawnRequest
{
    std::string request_id = "dll-spawn";
    std::string mode = "in_front_of_player";
    std::string build_name;
    bool spawn_ghost = false;
    bool free_build = true;
    bool allow_partial = false;
    bool override_mod_check = false;
    double forward_cm = 400.0;
    double yaw_offset = 0.0;
    double z_offset = 0.0;
    std::vector<std::pair<std::string, std::string>> mod_root_overrides;
    std::vector<ParsedSpawnPieceRec> parsed;
    std::vector<ParsedSpawnExtraActor> parsed_extras;
    Vec3 origin{};
    double origin_yaw = 0.0;
};

// Runs completely OFF the UE5 game thread (on the HTTP worker thread) so parsing multi-MB build JSONs
// causes ZERO frame-time stutter!
bool parse_spawn_request_off_thread(const std::string& body, ParsedSpawnRequest& out, std::string& out_error_json)
{
    JsonVal req;
    JsonParser parser{ body, 0 };
    if (!parser.parse_value(req) || req.type != JsonVal::Object)
    {
        out_error_json = "{\"ok\":false,\"error\":\"Invalid JSON body\"}";
        return false;
    }

    out.request_id = req.str("request_id", "dll-spawn");
    out.mode = req.str("mode", "in_front_of_player");
    out.build_name = req.str("build_name", "");
    out.spawn_ghost = req.boolean("ghost", false);
    out.free_build = req.boolean("free_build", !out.spawn_ghost);
    out.allow_partial = req.boolean("allow_partial", false);
    out.override_mod_check = req.boolean("override_mod_check", false);
    out.forward_cm = req.num("forward_cm", 400.0);
    out.yaw_offset = req.num("yaw_offset", 0.0);
    out.z_offset = req.num("z_offset", 0.0);

    if (const JsonVal* ov = req.get("mod_root_overrides"); ov && ov->type == JsonVal::Object)
    {
        for (const auto& [from_k, to_v] : ov->obj)
        {
            if (to_v.type == JsonVal::String && !from_k.empty() && !to_v.s.empty())
            {
                out.mod_root_overrides.emplace_back(from_k, to_v.s);
            }
        }
    }

    const JsonVal* build = req.get("build");
    if (!build || build->type != JsonVal::Object) build = &req;
    if (out.build_name.empty()) out.build_name = build->str("name", "");
    const JsonVal* pieces_arr = build->get("pieces");
    const JsonVal* items_arr = build->get("items");
    const JsonVal* actors_arr = build->get("actors");
    bool has_pieces = (pieces_arr && pieces_arr->type == JsonVal::Array && !pieces_arr->arr.empty());
    bool has_items = (items_arr && items_arr->type == JsonVal::Array && !items_arr->arr.empty());
    bool has_actors = (actors_arr && actors_arr->type == JsonVal::Array && !actors_arr->arr.empty());
    if (!has_pieces && !has_items && !has_actors)
    {
        out_error_json = "{\"ok\":false,\"error\":\"Build JSON contains 0 pieces, items, or actors\"}";
        return false;
    }

    int64_t anchor_id = (int64_t)build->num("anchor_piece_id", -1);
    bool has_anchor = false;
    double sum_x = 0, sum_y = 0, min_z = 1e18;
    size_t centroid_count = 0;

    if (has_pieces)
    {
        out.parsed.reserve(pieces_arr->arr.size());
        for (const auto& pv : pieces_arr->arr)
        {
            if (pv.type != JsonVal::Object) continue;
            ParsedSpawnPieceRec r;
            r.pdn = pv.str("piece_data_name", "");
            r.cls = pv.str("class_name", "");
            r.fallback_idx = (int32_t)pv.num("piece_data_index", -1);
            r.x = pv.num("x", 0); r.y = pv.num("y", 0); r.z = pv.num("z", 0);
            r.pitch = pv.num("pitch", 0); r.yaw = pv.num("yaw", 0); r.roll = pv.num("roll", 0);
            r.sx = pv.num("scale_x", 1); r.sy = pv.num("scale_y", 1); r.sz = pv.num("scale_z", 1);
            sum_x += r.x; sum_y += r.y; if (r.z < min_z) min_z = r.z; ++centroid_count;
            if (anchor_id >= 0 && (int64_t)pv.num("piece_id", -2) == anchor_id)
            {
                has_anchor = true;
                out.origin = { r.x, r.y, r.z };
                out.origin_yaw = r.yaw;
            }
            out.parsed.push_back(std::move(r));
        }
    }

    if (has_actors)
    {
        for (const auto& av : actors_arr->arr)
        {
            if (av.type != JsonVal::Object) continue;
            ParsedSpawnExtraActor ea;
            ea.is_world_item = false;
            ea.actor_class = av.str("class_path", av.str("actor_class", av.str("class_name", "")));
            ea.item_name = av.str("actor_name", ea.actor_class);
            ea.x = av.num("x", 0); ea.y = av.num("y", 0); ea.z = av.num("z", 0);
            ea.pitch = av.num("pitch", 0); ea.yaw = av.num("yaw", 0); ea.roll = av.num("roll", 0);
            ea.sx = av.num("scale_x", 1); ea.sy = av.num("scale_y", 1); ea.sz = av.num("scale_z", 1);
            if (!has_pieces) { sum_x += ea.x; sum_y += ea.y; if (ea.z < min_z) min_z = ea.z; ++centroid_count; }
            out.parsed_extras.push_back(std::move(ea));
        }
    }
    if (has_items)
    {
        for (const auto& iv : items_arr->arr)
        {
            if (iv.type != JsonVal::Object) continue;
            ParsedSpawnExtraActor ea;
            ea.is_world_item = true;
            ea.actor_class = iv.str("actor_class", "/Game/Gameplay/WorldItems/BP_RuntimeSpawnedWorldItem.BP_RuntimeSpawnedWorldItem_C");
            ea.item_path = iv.str("item_asset_path", "");
            ea.item_name = iv.str("item_asset_name", iv.str("actor_name", ""));
            ea.count = (int32_t)std::max(1.0, iv.num("count", 1.0));
            ea.x = iv.num("x", 0); ea.y = iv.num("y", 0); ea.z = iv.num("z", 0);
            ea.pitch = iv.num("pitch", 0); ea.yaw = iv.num("yaw", 0); ea.roll = iv.num("roll", 0);
            ea.sx = iv.num("scale_x", 1); ea.sy = iv.num("scale_y", 1); ea.sz = iv.num("scale_z", 1);
            if (!has_pieces) { sum_x += ea.x; sum_y += ea.y; if (ea.z < min_z) min_z = ea.z; ++centroid_count; }
            out.parsed_extras.push_back(std::move(ea));
        }
    }

    if (has_anchor)
    {
        if (min_z < 1e17) out.origin.z = min_z;
    }
    else if (centroid_count > 0)
    {
        out.origin = { sum_x / (double)centroid_count, sum_y / (double)centroid_count, min_z > 1e17 ? 0.0 : min_z };
        out.origin_yaw = 0.0;
    }
    return true;
}

std::string gt_handle_spawn_parsed(const ParsedSpawnRequest& req)
{
    if (g_active_job || g_active_purge)
    {
        return "{\"ok\":false,\"error\":\"Another spawn or purge job is already running\"}";
    }

    auto* pc = get_local_player_controller();
    if (!is_valid_obj(pc))
    {
        return "{\"ok\":false,\"error\":\"Player is not in a world (local PlayerController unavailable)\"}";
    }
    bool ue_auth = call_bool_getter(pc, L"HasAuthority", true);
    ServerAuthorityState auth = evaluate_server_authority(true, ue_auth, get_local_player_name(pc));
    if (!auth.authorized || !auth.can_summon)
    {
        return "{\"ok\":false,\"authority_denied\":true,\"need_pin\":" + std::string(auth.need_pin ? "true" : "false") +
               ",\"error\":" + json_escape(auth.reason) + "}";
    }
    auto* bmc = get_build_mode_component(pc);
    if (!is_valid_obj(bmc) || !ensure_spawn_fn_reflected(bmc))
    {
        return "{\"ok\":false,\"error\":\"Player is not in a world (BuildModeComponent unavailable)\"}";
    }

    // Reuse cached BuildingPieceData index (zero 4,000+ UObject GUObjectArray rebuilds on every Summon!)
    ensure_piece_index_cache(false);
    const auto& by_path = g_piece_index_cache.by_path;
    const auto& by_stem = g_piece_index_cache.by_stem;
    const auto& by_canonical_stem = g_piece_index_cache.by_canonical_stem;
    const auto& by_idx = g_piece_index_cache.by_idx;
    const auto& extract_asset_stem_lower = extract_asset_stem_lower_helper;
    const auto& canonical_piece_stem_lower = canonical_piece_stem_lower_helper;

    const std::string& request_id = req.request_id;
    const std::string& mode = req.mode;
    const std::string& build_name = req.build_name;
    const bool spawn_ghost = req.spawn_ghost;
    const bool free_build = req.free_build;
    const bool allow_partial = req.allow_partial;
    const bool override_mod_check = req.override_mod_check;
    const double forward_cm = req.forward_cm;
    const double yaw_offset = req.yaw_offset;
    const double z_offset = req.z_offset;
    const auto& mod_root_overrides = req.mod_root_overrides;
    const auto& parsed = req.parsed;
    const auto& parsed_extras = req.parsed_extras;
    const Vec3 origin = req.origin;
    const double origin_yaw = req.origin_yaw;

    bool relative = (mode == "at_player" || mode == "in_front_of_player");
    Vec3 target_loc{};
    double delta_yaw = 0.0;
    double cos_t = 1.0;
    double sin_t = 0.0;
    if (relative)
    {
        auto* pawn = get_local_pawn(pc);
        Vec3 ploc{};
        Rot3 prot{};
        if (!call_get_actor_loc_rot(pawn, ploc, prot))
        {
            return "{\"ok\":false,\"error\":\"Live player pawn location unavailable\"}";
        }
        delta_yaw = prot.yaw + yaw_offset - origin_yaw;
        cos_t = std::cos(delta_yaw * PI / 180.0);
        sin_t = std::sin(delta_yaw * PI / 180.0);

        double rad = prot.yaw * PI / 180.0;
        double fx = std::cos(rad);
        double fy = std::sin(rad);
        double effective_fwd = 0.0;
        if (mode == "in_front_of_player")
        {
            // Place the building's NEAREST rotated front edge at forward_cm ahead of the player
            // (instead of placing its center there, which would spawn large builds on top of the player!).
            double min_proj = 1e18;
            for (const auto& r : parsed)
            {
                double dx = r.x - origin.x;
                double dy = r.y - origin.y;
                double rx = dx * cos_t - dy * sin_t;
                double ry = dx * sin_t + dy * cos_t;
                double proj = rx * fx + ry * fy;
                if (proj < min_proj) min_proj = proj;
            }
            if (ue_auth)
            {
                for (const auto& ea : parsed_extras)
                {
                    double dx = ea.x - origin.x;
                    double dy = ea.y - origin.y;
                    double rx = dx * cos_t - dy * sin_t;
                    double ry = dx * sin_t + dy * cos_t;
                    double proj = rx * fx + ry * fy;
                    if (proj < min_proj) min_proj = proj;
                }
            }
            // Add half-piece wall/foundation margin (~125cm) so outer wall geometry clears the requested gap cleanly
            double near_half_depth = (min_proj < 1e17) ? std::max(0.0, -min_proj + 125.0) : 0.0;
            effective_fwd = std::max(0.0, forward_cm) + near_half_depth;
            std::wostringstream plog;
            plog << L"In-front placement: clearance=" << (int)std::max(0.0, forward_cm)
                 << L"cm + nearHalfDepth=" << (int)near_half_depth
                 << L"cm -> center at " << (int)effective_fwd << L"cm ahead of player";
            log_info(plog.str());
        }

        double tx = ploc.x + fx * effective_fwd;
        double ty = ploc.y + fy * effective_fwd;
        double tz = ploc.z - 92.0 + z_offset;
        double ground_z = 0.0;
        bool hit_ground = trace_ground_z_at(pc, tx, ty, ploc.z, ground_z);
        if (!hit_ground && mode == "in_front_of_player")
        {
            double near_x = ploc.x + fx * (std::max(0.0, forward_cm) + 125.0);
            double near_y = ploc.y + fy * (std::max(0.0, forward_cm) + 125.0);
            hit_ground = trace_ground_z_at(pc, near_x, near_y, ploc.z, ground_z);
        }
        if (hit_ground)
        {
            tz = ground_z - 6.0 + z_offset;
            std::wostringstream glog;
            glog << L"Ground trace hit at (" << (int)tx << L"," << (int)ty << L"): groundZ=" << (int)ground_z
                 << L" (playerFeetZ=" << (int)(ploc.z - 88.0) << L") -> targetZ=" << (int)tz;
            log_info(glog.str());
        }
        target_loc = { tx, ty, tz };
    }

    auto job = std::make_unique<ActiveSpawnJob>();
    job->request_id = request_id;
    job->pc = pc;
    job->bmc = bmc;
    job->gbm = get_global_building_manager();
    job->spawn_ghost = spawn_ghost;
    job->free_build = free_build;
    job->has_ue_auth = ue_auth;
    if (ue_auth && !spawn_ghost && free_build)
    {
        job->invs = get_player_inventories(pc);
        if (!job->invs.empty()) ensure_inv_fns_reflected(job->invs[0]);
    }
    std::set<std::string> missing_mods;

    for (const auto& r : parsed)
    {
        int32_t live_idx = -1;
        RC::Unreal::UObject* live_obj = nullptr;
        bool remapped = false;

        // 1. Exact path match
        auto it = by_path.find(r.pdn);
        if (it == by_path.end())
        {
            size_t sp = r.pdn.find(' ');
            if (sp != std::string::npos) it = by_path.find(r.pdn.substr(sp + 1));
        }
        // 2. User-specified mod_root_overrides prefix rewrite
        if (it == by_path.end() && !mod_root_overrides.empty())
        {
            std::string cand = r.pdn;
            size_t sp = cand.find(' ');
            if (sp != std::string::npos) cand = cand.substr(sp + 1);
            for (const auto& [from_root, to_root] : mod_root_overrides)
            {
                if (cand.rfind(from_root, 0) == 0)
                {
                    std::string rewritten = to_root + cand.substr(from_root.size());
                    it = by_path.find(rewritten);
                    if (it != by_path.end()) break;
                }
            }
        }
        // 3. Smart asset-stem match (handles renamed mod paks, moved folders, AND BUILDPIECE_DA_ <-> DA_ patch renames!)
        if (it == by_path.end())
        {
            std::string stem = extract_asset_stem_lower(r.pdn);
            if (!stem.empty())
            {
                auto sit = by_stem.find(stem);
                if (sit != by_stem.end())
                {
                    live_idx = sit->second.first;
                    live_obj = sit->second.second;
                    remapped = true;
                }
                else
                {
                    std::string canon = canonical_piece_stem_lower(stem);
                    auto cit = !canon.empty() ? by_canonical_stem.find(canon) : by_canonical_stem.end();
                    if (cit != by_canonical_stem.end())
                    {
                        live_idx = cit->second.first;
                        live_obj = cit->second.second;
                        remapped = true;
                    }
                }
            }
        }
        // 3b. Class-name stem fallback (e.g. BP_T1_Wall_Large_C -> t1_wall_large) for legacy/community blueprints
        if (it == by_path.end() && live_idx < 0 && !r.cls.empty())
        {
            std::string cstem = extract_asset_stem_lower(r.cls);
            if (cstem.size() > 2 && cstem.rfind("_c") == cstem.size() - 2) cstem.resize(cstem.size() - 2);
            if (cstem.rfind("bp_", 0) == 0) cstem = cstem.substr(3);
            if (!cstem.empty())
            {
                auto cit = by_canonical_stem.find(cstem);
                if (cit != by_canonical_stem.end())
                {
                    live_idx = cit->second.first;
                    live_obj = cit->second.second;
                    remapped = true;
                }
            }
        }
        if (it != by_path.end())
        {
            live_idx = it->second.first;
            live_obj = it->second.second;
            remapped = (live_idx != r.fallback_idx);
        }
        else if (live_idx < 0)
        {
            std::string mod_root = extract_ue_mod_root(r.pdn);
            if (!mod_root.empty() && !override_mod_check)
            {
                missing_mods.insert(mod_root);
                job->skipped += 1;
                continue;
            }
            if (r.pdn.empty() && r.fallback_idx >= 0)
            {
                live_idx = r.fallback_idx;
                auto iit = by_idx.find(live_idx);
                if (iit != by_idx.end()) live_obj = iit->second;
            }
            else
            {
                if (!mod_root.empty()) missing_mods.insert(mod_root);
                job->skipped += 1;
                continue;
            }
        }

        if (remapped) job->remapped += 1;
        SpawnEntry e;
        e.piece_data_index = live_idx;
        e.piece_data_obj = live_obj;
        e.tier = classify_spawn_tier(!r.pdn.empty() ? r.pdn : r.cls);
        e.debug_name = !r.pdn.empty() ? extract_asset_stem_lower(r.pdn) : extract_asset_stem_lower(r.cls);
        e.pitch = r.pitch; e.yaw = r.yaw; e.roll = r.roll;
        e.scale_x = r.sx; e.scale_y = r.sy; e.scale_z = r.sz;
        if (relative)
        {
            double dx = r.x - origin.x;
            double dy = r.y - origin.y;
            double dz = r.z - origin.z;
            e.x = target_loc.x + (dx * cos_t - dy * sin_t);
            e.y = target_loc.y + (dx * sin_t + dy * cos_t);
            e.z = target_loc.z + dz;
            e.yaw = r.yaw + delta_yaw;
        }
        else
        {
            e.x = r.x; e.y = r.y; e.z = r.z;
        }
        job->entries.push_back(e);
    }

    // Resolve items[] (pure StaticMeshActor + ItemData) and actors[] using O(1) StaticFindObjectByPath FIRST!
    // Only build lazy FindAllOf stem fallback tables if a direct path lookup actually misses —
    // eliminating the massive FindAllOf(L"BlueprintGeneratedClass") stutter on every decorative build!
    if (!parsed_extras.empty() && !ue_auth)
    {
        // On a dedicated server client, local SpawnActor would create non-replicated client-only phantom actors;
        // all real building pieces (vanilla & modded BuildingPieceData) replicate via Server_SpawnBuilding RPC.
        job->skipped += parsed_extras.size();
        log_info(L"Dedicated server client: skipped " + std::to_wstring(parsed_extras.size()) +
                 L" non-replicated local actor/item extra(s); spawning all BuildingPieceData pieces via Server_SpawnBuilding RPC.");
    }
    else if (!parsed_extras.empty() && ensure_gps_spawn_fns_reflected())
    {
        bool item_index_built = false;
        std::unordered_map<std::string, RC::Unreal::UObject*> item_by_path;
        std::unordered_map<std::string, RC::Unreal::UObject*> item_by_stem;
        auto ensure_item_index = [&]() {
            if (item_index_built) return;
            item_index_built = true;
            std::vector<RC::Unreal::UObject*> all_items;
            RC::Unreal::UObjectGlobals::FindAllOf(L"ItemData", all_items);
            item_by_path.reserve(all_items.size() * 2);
            item_by_stem.reserve(all_items.size());
            for (auto* it_obj : all_items)
            {
                if (!is_valid_obj(it_obj)) continue;
                std::wstring fw = it_obj->GetFullName();
                if (fw.find(L"Default__") != std::wstring::npos) continue;
                std::string full = wide_to_utf8(fw);
                item_by_path[full] = it_obj;
                size_t sp = full.find(' ');
                if (sp != std::string::npos) item_by_path[full.substr(sp + 1)] = it_obj;
                std::string stem = extract_asset_stem_lower(full);
                if (!stem.empty()) item_by_stem[stem] = it_obj;
            }
        };

        bool cls_index_built = false;
        std::unordered_map<std::string, RC::Unreal::UClass*> cls_by_path;
        std::unordered_map<std::string, RC::Unreal::UClass*> cls_by_stem;
        auto ensure_cls_index = [&]() {
            if (cls_index_built) return;
            cls_index_built = true;
            std::vector<RC::Unreal::UObject*> all_bp_cls;
            RC::Unreal::UObjectGlobals::FindAllOf(L"BlueprintGeneratedClass", all_bp_cls);
            cls_by_path.reserve(all_bp_cls.size() * 2);
            cls_by_stem.reserve(all_bp_cls.size());
            for (auto* co : all_bp_cls)
            {
                if (!is_valid_obj(co)) continue;
                std::string full = wide_to_utf8(co->GetFullName());
                auto* uc = reinterpret_cast<RC::Unreal::UClass*>(co);
                cls_by_path[full] = uc;
                size_t sp = full.find(' ');
                if (sp != std::string::npos) cls_by_path[full.substr(sp + 1)] = uc;
                std::string stem = extract_asset_stem_lower(full);
                if (!stem.empty()) cls_by_stem[stem] = uc;
            }
        };

        std::unordered_map<std::string, RC::Unreal::UClass*> loaded_cls_cache;
        std::unordered_map<std::string, RC::Unreal::UObject*> loaded_item_cache;
        auto* cached_sma_cls = reinterpret_cast<RC::Unreal::UClass*>(
            RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, L"/Script/Engine.StaticMeshActor", false, false));

        auto resolve_actor_class = [&](const std::string& raw_cls) -> RC::Unreal::UClass* {
            if (raw_cls.empty()) return nullptr;
            size_t sp = raw_cls.find(' ');
            std::string clean = (sp != std::string::npos) ? raw_cls.substr(sp + 1) : raw_cls;
            auto lit = loaded_cls_cache.find(clean);
            if (lit != loaded_cls_cache.end()) return lit->second;

            // 1. O(1) hash lookup via StaticFindObjectByPath
            if (!clean.empty() && clean[0] == '/')
            {
                if (auto* direct = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, utf8_to_wide(clean).c_str(), false, false))
                {
                    if (is_valid_obj(direct))
                    {
                        auto* uc = reinterpret_cast<RC::Unreal::UClass*>(direct);
                        loaded_cls_cache[clean] = uc;
                        return uc;
                    }
                }
            }
            // 2. Lazy BlueprintGeneratedClass index fallback (only on miss!)
            ensure_cls_index();
            auto it = cls_by_path.find(clean);
            if (it != cls_by_path.end()) { loaded_cls_cache[clean] = it->second; return it->second; }
            std::string stem = extract_asset_stem_lower(clean);
            auto sit = cls_by_stem.find(stem);
            if (sit != cls_by_stem.end()) { loaded_cls_cache[clean] = sit->second; return sit->second; }

            RC::Unreal::UObject* loaded = load_asset_or_class_blocking(clean, true);
            auto* uc = reinterpret_cast<RC::Unreal::UClass*>(loaded);
            loaded_cls_cache[clean] = uc;
            return uc;
        };

        auto resolve_item_data = [&](const std::string& raw_path, const std::string& raw_name) -> RC::Unreal::UObject* {
            if (!raw_path.empty())
            {
                size_t sp = raw_path.find(' ');
                std::string clean = (sp != std::string::npos) ? raw_path.substr(sp + 1) : raw_path;
                auto lit = loaded_item_cache.find(clean);
                if (lit != loaded_item_cache.end()) return lit->second;

                // 1. O(1) hash lookup via StaticFindObjectByPath
                if (!clean.empty() && clean[0] == '/')
                {
                    if (auto* direct = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, utf8_to_wide(clean).c_str(), false, false))
                    {
                        if (is_valid_obj(direct))
                        {
                            loaded_item_cache[clean] = direct;
                            return direct;
                        }
                    }
                }
                // 2. Lazy ItemData index fallback (only on miss!)
                ensure_item_index();
                auto it = item_by_path.find(clean);
                if (it != item_by_path.end()) { loaded_item_cache[clean] = it->second; return it->second; }
                std::string stem = extract_asset_stem_lower(clean);
                auto sit = item_by_stem.find(stem);
                if (sit != item_by_stem.end()) { loaded_item_cache[clean] = sit->second; return sit->second; }

                RC::Unreal::UObject* loaded = load_asset_or_class_blocking(clean, false);
                loaded_item_cache[clean] = loaded;
                if (is_valid_obj(loaded)) return loaded;
            }
            if (!raw_name.empty())
            {
                ensure_item_index();
                auto sit = item_by_stem.find(to_lower_ascii(raw_name));
                if (sit != item_by_stem.end()) return sit->second;
            }
            return nullptr;
        };

        size_t resolved_items = 0, resolved_actors = 0;
        for (const auto& ea : parsed_extras)
        {
            RC::Unreal::UClass* cls = ea.is_world_item ? cached_sma_cls : resolve_actor_class(ea.actor_class);
            if (!is_valid_obj(cls))
            {
                std::string mod_root = extract_ue_mod_root(ea.actor_class);
                if (!mod_root.empty()) missing_mods.insert(mod_root);
                job->skipped += 1;
                continue;
            }
            RC::Unreal::UObject* item_obj = nullptr;
            if (ea.is_world_item)
            {
                item_obj = resolve_item_data(ea.item_path, ea.item_name);
                if (!is_valid_obj(item_obj))
                {
                    std::string mod_root = extract_ue_mod_root(ea.item_path);
                    if (!mod_root.empty()) missing_mods.insert(mod_root);
                    job->skipped += 1;
                    continue;
                }
            }

            SpawnActorEntry sae;
            sae.is_world_item = ea.is_world_item;
            sae.actor_class = cls;
            sae.item_data = item_obj;
            sae.actor_class_path = ea.actor_class;
            sae.item_data_path = ea.item_path;
            sae.count = ea.count;
            sae.pitch = ea.pitch;
            sae.yaw = ea.yaw;
            sae.roll = ea.roll;
            sae.scale_x = ea.sx;
            sae.scale_y = ea.sy;
            sae.scale_z = ea.sz;
            sae.debug_name = !ea.item_name.empty() ? ea.item_name : extract_asset_stem_lower(ea.actor_class);
            if (relative)
            {
                double dx = ea.x - origin.x;
                double dy = ea.y - origin.y;
                double dz = ea.z - origin.z;
                sae.x = target_loc.x + (dx * cos_t - dy * sin_t);
                sae.y = target_loc.y + (dx * sin_t + dy * cos_t);
                sae.z = target_loc.z + dz;
                sae.yaw = ea.yaw + delta_yaw;
            }
            else
            {
                sae.x = ea.x; sae.y = ea.y; sae.z = ea.z;
            }
            job->actor_entries.push_back(std::move(sae));
            if (ea.is_world_item) ++resolved_items;
            else ++resolved_actors;
        }
        log_info(L"Resolved extra build objects: items=" + std::to_wstring(resolved_items) +
                 L", actors=" + std::to_wstring(resolved_actors) + L" (from " + std::to_wstring(parsed_extras.size()) + L")");
    }

    job->build_name = build_name;
    job->original_total = job->entries.size() + job->actor_entries.size();

    if (!missing_mods.empty() && !allow_partial && !override_mod_check)
    {
        BridgeStatus st;
        st.request_id = request_id;
        st.command = "spawn_build";
        st.state = "missing_mods";
        st.total = parsed.size() + parsed_extras.size();
        st.skipped = job->skipped;
        st.missing_mods.assign(missing_mods.begin(), missing_mods.end());
        std::ostringstream msg;
        msg << "Push blocked — unmounted mod(s): ";
        bool f = true;
        for (const auto& m : missing_mods) { if (!f) msg << ", "; f = false; msg << m; }
        st.message = msg.str();
        set_status(std::move(st));
        return "{\"ok\":false,\"error\":" + json_escape(msg.str()) + ",\"status\":" + serialize_status_json() + "}";
    }

    if (job->entries.empty() && job->actor_entries.empty())
    {
        return "{\"ok\":false,\"error\":\"No spawnable building pieces, items, or actors resolved in live game\"}";
    }

    {
        std::lock_guard<std::mutex> lock(g_status_mutex);
        g_retry_stash = {};
    }

    plan_bottom_up_delivery_waves(*job, false);

    size_t total_count = job->original_total;
    size_t pieces_count = job->entries.size();
    size_t extras_count = job->actor_entries.size();
    size_t remapped_count = job->remapped;
    size_t total_waves = job->waves.size();
    std::string first_wave_label = total_waves > 0 ? job->waves[0].label : "Layer 1";
    int planned_batch = job->batch_size;
    int64_t planned_gap = job->batch_interval_ms;
    int64_t planned_settle = job->wave_settle_ms;
    double est_eta = estimate_remaining_eta_seconds(*job);

    BridgeStatus st;
    st.request_id = request_id;
    st.build_name = build_name;
    st.command = "spawn_build";
    st.state = "spawning";
    st.total = total_count;
    st.skipped = job->skipped;
    st.remapped = remapped_count;
    st.current_wave = total_waves > 0 ? 1 : 0;
    st.total_waves = total_waves;
    st.wave_label = first_wave_label;
    st.batch_size = planned_batch;
    st.batch_interval_ms = planned_gap;
    st.wave_settle_ms = planned_settle;
    st.eta_seconds = est_eta;
    st.message = "Wave 1/" + std::to_string(total_waves) + " (" + first_wave_label + ") · " +
                 std::to_string(total_count) + " objects (batch " + std::to_string(planned_batch) +
                 " / " + std::to_string(planned_gap) + "ms)";
    set_status(std::move(st));

    log_info(L"Bottom-up delivery plan: " + std::to_wstring(pieces_count) + L" piece(s) + " +
             std::to_wstring(extras_count) + L" item(s)/actor(s) -> " + std::to_wstring(total_waves) +
             L" wave(s), batch=" + std::to_wstring(planned_batch) + L" every " + std::to_wstring(planned_gap) +
             L"ms, wave settle=" + std::to_wstring(planned_settle) + L"ms, est ~" +
             std::to_wstring((int)std::ceil(est_eta)) + L"s");

    g_active_job = std::move(job);
    g_next_job_tick_ms.store(0, std::memory_order_release);
    g_has_pending_work.store(true, std::memory_order_release);
    invalidate_health_cache();

    std::ostringstream os;
    os << "{\"ok\":true,\"request_id\":" << json_escape(request_id)
       << ",\"total\":" << total_count
       << ",\"pieces_total\":" << pieces_count
       << ",\"extras_total\":" << extras_count
       << ",\"remapped\":" << remapped_count
       << ",\"total_waves\":" << total_waves
       << ",\"batch_size\":" << planned_batch
       << ",\"batch_interval_ms\":" << planned_gap
       << ",\"wave_settle_ms\":" << planned_settle
       << ",\"eta_seconds\":" << fmt_num(est_eta)
       << ",\"spawn_fn_sig\":" << json_escape(g_spawn_fn_cache.summary) << "}";
    return os.str();
}

std::string spawn_build_off_thread(const std::string& body)
{
    auto parsed_req = std::make_shared<ParsedSpawnRequest>();
    std::string err_json;
    if (!parse_spawn_request_off_thread(body, *parsed_req, err_json))
    {
        return err_json;
    }
    return run_on_game_thread([req = std::move(parsed_req)]() {
        return gt_handle_spawn_parsed(*req);
    }, 10000);
}

std::string gt_handle_spawn(const std::string& body)
{
    ParsedSpawnRequest parsed_req;
    std::string err_json;
    if (!parse_spawn_request_off_thread(body, parsed_req, err_json))
    {
        return err_json;
    }
    return gt_handle_spawn_parsed(parsed_req);
}

struct CapturedWorldItemRaw
{
    std::string item_name;
    std::string item_path;
    std::string cls_full;
    Vec3 loc{};
    Rot3 rot{};
    Vec3 scale{ 1.0, 1.0, 1.0 };
};

struct RawCaptureSnapshot
{
    bool ok = false;
    std::string error;
    Vec3 ploc{};
    int32_t map_total_alloc = 0;
    int32_t map_raw_read = 0;
    std::vector<CapturedWorldPiece> all_world;
    std::vector<CapturedWorldPiece> actor_candidates;
    std::vector<CapturedWorldItemRaw> item_candidates;
};

// Minimal game-thread snapshot: ONLY reads UE5 UObject/TMap data using cached BuildingPieceData index,
// then releases the game thread immediately so BFS, O(N) spatial grid proximity & multi-MB JSON serialization
// execute 100% off-thread with ZERO game stutter!
void gt_collect_raw_capture(double radius_cm, const std::string& mode, bool include_ghosts, RawCaptureSnapshot& out)
{
    auto* pc = get_local_player_controller();
    auto* pawn = get_local_pawn(pc);
    Rot3 prot{};
    if (!call_get_actor_loc_rot(pawn, out.ploc, prot))
    {
        out.ok = false;
        out.error = "Player pawn unavailable for capture (enter a world first)";
        return;
    }

    ensure_piece_index_cache(false);
    const auto& pdn_by_idx = g_piece_index_cache.pdn_by_idx;

    // 1. Read instanced building pieces from GlobalBuildingManager.BuildingPieces
    auto* gbm = get_global_building_manager();
    if (is_valid_obj(gbm) && ensure_building_map_reflected(gbm))
    {
        void* map_ptr = gbm->GetValuePtrByPropertyNameInChain(L"BuildingPieces");
        int32_t alloc_hint = 0;
        seh_read_building_map_pods(map_ptr, &g_bm_layout, nullptr, 0, &alloc_hint);
        int32_t cap = std::min<int32_t>(std::max<int32_t>(alloc_hint, 1), 65536);
        std::vector<RawCapturedPod> pods((size_t)cap);
        int32_t n = seh_read_building_map_pods(map_ptr, &g_bm_layout, pods.data(), cap, &out.map_total_alloc);
        out.map_raw_read = n;
        if (n > 0)
        {
            out.all_world.reserve((size_t)n);
            for (int32_t i = 0; i < n; ++i)
            {
                const auto& pod = pods[(size_t)i];
                if (pod.is_ghost && !include_ghosts) continue;
                auto it = pdn_by_idx.find(pod.data_idx);
                if (it == pdn_by_idx.end()) continue;

                CapturedWorldPiece wp;
                wp.id = pod.id;
                wp.piece_data_index = pod.data_idx;
                wp.x = pod.x; wp.y = pod.y; wp.z = pod.z;
                wp.yaw = pod.yaw;
                wp.is_ghosted = (pod.is_ghost != 0);
                wp.piece_data_name = it->second;
                wp.neighbors.assign(pod.nb, pod.nb + pod.nb_count);
                out.all_world.push_back(std::move(wp));
            }
        }
    }

    // 2. Read nearby BaseBuildingActors
    std::vector<RC::Unreal::UObject*> actors;
    RC::Unreal::UObjectGlobals::FindAllOf(L"BaseBuildingActor", actors);
    double actor_r = (mode == "connected") ? 1000.0 : radius_cm;
    double actor_r2 = actor_r * actor_r;
    for (auto* a : actors)
    {
        if (!is_valid_obj(a)) continue;
        Vec3 loc{};
        Rot3 rot{};
        if (!call_get_actor_loc_rot(a, loc, rot)) continue;
        if (actor_r > 0.0)
        {
            double dx = loc.x - out.ploc.x, dy = loc.y - out.ploc.y, dz = loc.z - out.ploc.z;
            if (dx * dx + dy * dy + dz * dz > actor_r2) continue;
        }
        std::string cls_name;
        if (auto* cls = a->GetClassPrivate()) cls_name = wide_to_utf8(cls->GetFullName());
        std::string pdn;
        int32_t pd_idx = 0;
        if (auto* p = static_cast<RC::Unreal::UObject**>(a->GetValuePtrByPropertyNameInChain(L"BuildingPieceData")))
        {
            if (is_valid_obj(*p))
            {
                pdn = wide_to_utf8((*p)->GetFullName());
                if (auto* ip = static_cast<int32_t*>((*p)->GetValuePtrByPropertyNameInChain(L"BuildingPieceDataIndex")))
                    pd_idx = *ip;
            }
        }
        if (pdn.empty() && cls_name.empty()) continue;

        CapturedWorldPiece wp;
        wp.piece_data_index = pd_idx;
        wp.x = loc.x; wp.y = loc.y; wp.z = loc.z;
        wp.pitch = rot.pitch; wp.yaw = rot.yaw; wp.roll = rot.roll;
        wp.piece_data_name = pdn;
        wp.class_name = cls_name;
        wp.from_actor = true;
        out.actor_candidates.push_back(std::move(wp));
    }

    // 3. Read nearby BP_RuntimeSpawnedWorldItem_C decorative world items
    double item_r = (mode == "connected") ? 8000.0 : radius_cm;
    double item_r2 = item_r * item_r;
    std::vector<RC::Unreal::UObject*> world_items;
    RC::Unreal::UObjectGlobals::FindAllOf(L"BP_RuntimeSpawnedWorldItem_C", world_items);
    for (auto* wi : world_items)
    {
        if (out.item_candidates.size() >= 2000 || !is_valid_obj(wi)) continue;
        Vec3 loc{}; Rot3 rot{};
        if (!call_get_actor_loc_rot(wi, loc, rot)) continue;
        if (item_r > 0.0)
        {
            double dx = loc.x - out.ploc.x, dy = loc.y - out.ploc.y, dz = loc.z - out.ploc.z;
            if (dx * dx + dy * dy + dz * dz > item_r2) continue;
        }
        RC::Unreal::UObject* item_data = nullptr;
        if (void* mp = wi->GetValuePtrByPropertyNameInChain(L"MagneticComponentGrantItem"))
        {
            auto* mag = *reinterpret_cast<RC::Unreal::UObject**>(mp);
            if (is_valid_obj(mag))
            {
                if (void* sp_item = mag->GetValuePtrByPropertyNameInChain(L"SpawnedItem"))
                {
                    auto* uitem = *reinterpret_cast<RC::Unreal::UObject**>(sp_item);
                    if (is_valid_obj(uitem))
                    {
                        if (void* idp = uitem->GetValuePtrByPropertyNameInChain(L"ItemData"))
                        {
                            auto* cand = *reinterpret_cast<RC::Unreal::UObject**>(idp);
                            if (is_valid_obj(cand)) item_data = cand;
                        }
                    }
                }
            }
        }
        if (!is_valid_obj(item_data))
        {
            for (const wchar_t* pn : { L"ItemData", L"WorldItemData", L"ItemDataAsset" })
            {
                if (void* p = wi->GetValuePtrByPropertyNameInChain(pn))
                {
                    auto* cand = *reinterpret_cast<RC::Unreal::UObject**>(p);
                    if (is_valid_obj(cand)) { item_data = cand; break; }
                }
            }
        }
        if (!is_valid_obj(item_data)) continue;
        std::string item_full = wide_to_utf8(item_data->GetFullName());
        size_t sp = item_full.find(' ');
        CapturedWorldItemRaw item_raw;
        item_raw.item_path = (sp != std::string::npos) ? item_full.substr(sp + 1) : item_full;
        item_raw.item_name = wide_to_utf8(item_data->GetName());
        item_raw.cls_full = wi->GetClassPrivate() ? wide_to_utf8(wi->GetClassPrivate()->GetFullName()) : "";
        item_raw.loc = loc;
        item_raw.rot = rot;
        call_get_actor_scale3d(wi, item_raw.scale);
        out.item_candidates.push_back(std::move(item_raw));
    }

    out.ok = true;
}

std::string build_capture_json_from_snapshot(RawCaptureSnapshot& snap, double radius_cm, const std::string& mode, size_t max_pieces)
{
    if (!snap.ok)
    {
        return "{\"ok\":false,\"error\":" + json_escape(snap.error.empty() ? "Capture failed" : snap.error) + "}";
    }

    const Vec3 ploc = snap.ploc;
    auto& all_world = snap.all_world;
    std::unordered_map<int32_t, size_t> id_to_pos;
    id_to_pos.reserve(all_world.size());
    for (size_t i = 0; i < all_world.size(); ++i) id_to_pos[all_world[i].id] = i;

    std::vector<CapturedWorldPiece> selected;
    size_t instanced_selected = 0;

    if (mode == "connected" && !all_world.empty())
    {
        int32_t start_id = -1;
        double best_d2 = 2500.0 * 2500.0;
        for (const auto& wp : all_world)
        {
            double dx = wp.x - ploc.x, dy = wp.y - ploc.y, dz = (wp.z - ploc.z) * 0.5;
            double d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < best_d2) { best_d2 = d2; start_id = wp.id; }
        }
        if (start_id >= 0)
        {
            std::unordered_set<int32_t> visited;
            std::deque<int32_t> q;
            visited.insert(start_id);
            q.push_back(start_id);

            auto drain_bfs = [&]() {
                while (!q.empty() && visited.size() < max_pieces)
                {
                    int32_t cur = q.front();
                    q.pop_front();
                    auto it = id_to_pos.find(cur);
                    if (it == id_to_pos.end()) continue;
                    for (int32_t nb : all_world[it->second].neighbors)
                    {
                        if (visited.size() >= max_pieces) break;
                        if (id_to_pos.count(nb) && visited.insert(nb).second) q.push_back(nb);
                    }
                }
            };
            drain_bfs();

            // O(N) 300cm spatial hash-grid proximity pass (replaces old O(N^2) nested loop!)
            auto pack_cell = [](int64_t cx, int64_t cy, int64_t cz) -> uint64_t {
                return (uint64_t(cx + 524288) & 0x1FFFFFull) |
                       ((uint64_t(cy + 524288) & 0x1FFFFFull) << 21) |
                       ((uint64_t(cz + 524288) & 0x1FFFFFull) << 42);
            };
            for (int pass = 0; pass < 2 && visited.size() < max_pieces; ++pass)
            {
                std::unordered_map<uint64_t, std::vector<Vec3>> grid;
                grid.reserve(visited.size());
                for (int32_t id : visited)
                {
                    const auto& wp = all_world[id_to_pos[id]];
                    int64_t gx = (int64_t)std::floor(wp.x / 300.0);
                    int64_t gy = (int64_t)std::floor(wp.y / 300.0);
                    int64_t gz = (int64_t)std::floor(wp.z / 300.0);
                    grid[pack_cell(gx, gy, gz)].push_back({ wp.x, wp.y, wp.z });
                }
                bool added_any = false;
                for (const auto& wp : all_world)
                {
                    if (visited.size() >= max_pieces) break;
                    if (visited.count(wp.id)) continue;
                    int64_t gx = (int64_t)std::floor(wp.x / 300.0);
                    int64_t gy = (int64_t)std::floor(wp.y / 300.0);
                    int64_t gz = (int64_t)std::floor(wp.z / 300.0);
                    bool near_any = false;
                    for (int64_t dx = -1; dx <= 1 && !near_any; ++dx)
                    {
                        for (int64_t dy = -1; dy <= 1 && !near_any; ++dy)
                        {
                            for (int64_t dz = -1; dz <= 1 && !near_any; ++dz)
                            {
                                auto git = grid.find(pack_cell(gx + dx, gy + dy, gz + dz));
                                if (git == grid.end()) continue;
                                for (const auto& pt : git->second)
                                {
                                    if (std::abs(wp.x - pt.x) <= 300.0 && std::abs(wp.y - pt.y) <= 300.0 && std::abs(wp.z - pt.z) <= 300.0)
                                    {
                                        near_any = true;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    if (near_any && visited.insert(wp.id).second)
                    {
                        q.push_back(wp.id);
                        added_any = true;
                    }
                }
                if (!added_any) break;
                drain_bfs();
            }

            selected.reserve(visited.size());
            for (int32_t id : visited)
            {
                selected.push_back(all_world[id_to_pos[id]]);
            }
            instanced_selected = selected.size();
        }
    }

    if (selected.empty() && !all_world.empty() && (mode != "connected" || radius_cm > 0.0))
    {
        double r2 = radius_cm * radius_cm;
        for (const auto& wp : all_world)
        {
            if (selected.size() >= max_pieces) break;
            if (radius_cm > 0.0)
            {
                double dx = wp.x - ploc.x, dy = wp.y - ploc.y, dz = wp.z - ploc.z;
                if (dx * dx + dy * dy + dz * dz > r2) continue;
            }
            selected.push_back(wp);
        }
        instanced_selected = selected.size();
    }

    size_t actor_added = 0;
    for (auto& a : snap.actor_candidates)
    {
        if (selected.size() >= max_pieces) break;
        bool dup = false;
        for (const auto& s : selected)
        {
            if (std::abs(s.x - a.x) < 5.0 && std::abs(s.y - a.y) < 5.0 && std::abs(s.z - a.z) < 5.0)
            {
                dup = true;
                break;
            }
        }
        if (dup) continue;
        a.id = (int32_t)(1000000 + actor_added + 1);
        selected.push_back(std::move(a));
        ++actor_added;
    }

    if (selected.empty())
    {
        std::string err = (mode == "connected")
            ? "No building pieces found within 10m of your character. Stand closer to a build or choose a wider Radius capture."
            : "No building pieces found within the selected capture radius.";
        return "{\"ok\":false,\"error\":" + json_escape(err) + "}";
    }

    double cx = 0, cy = 0, min_z = 1e18;
    for (const auto& s : selected) { cx += s.x; cy += s.y; if (s.z < min_z) min_z = s.z; }
    cx /= (double)selected.size();
    cy /= (double)selected.size();
    int32_t anchor_id = 1;
    double best_anchor_score = 1e30;

    std::ostringstream pieces_os;
    for (size_t i = 0; i < selected.size(); ++i)
    {
        const auto& s = selected[i];
        int32_t out_id = (int32_t)(i + 1);
        double score = (s.z - min_z) * 10.0 + std::hypot(s.x - cx, s.y - cy);
        if (score < best_anchor_score) { best_anchor_score = score; anchor_id = out_id; }

        if (i > 0) pieces_os << ",";
        pieces_os << "{"
                  << "\"piece_id\":" << out_id << ","
                  << "\"class_name\":" << json_escape(s.class_name) << ","
                  << "\"piece_data_name\":" << json_escape(s.piece_data_name) << ","
                  << "\"piece_data_index\":" << s.piece_data_index << ","
                  << "\"x\":" << fmt_num(s.x) << ",\"y\":" << fmt_num(s.y) << ",\"z\":" << fmt_num(s.z) << ","
                  << "\"pitch\":" << fmt_num(s.pitch) << ",\"yaw\":" << fmt_num(s.yaw) << ",\"roll\":" << fmt_num(s.roll) << ","
                  << "\"scale_x\":1,\"scale_y\":1,\"scale_z\":1,\"stability\":3000,"
                  << "\"is_ghosted\":" << (s.is_ghosted ? "true" : "false")
                  << "}";
    }

    std::ostringstream items_os;
    size_t captured_items = 0;
    double bb_min_x = 1e18, bb_max_x = -1e18, bb_min_y = 1e18, bb_max_y = -1e18, bb_min_z = 1e18, bb_max_z = -1e18;
    for (const auto& s : selected)
    {
        if (s.x < bb_min_x) bb_min_x = s.x; if (s.x > bb_max_x) bb_max_x = s.x;
        if (s.y < bb_min_y) bb_min_y = s.y; if (s.y > bb_max_y) bb_max_y = s.y;
        if (s.z < bb_min_z) bb_min_z = s.z; if (s.z > bb_max_z) bb_max_z = s.z;
    }
    for (const auto& wi : snap.item_candidates)
    {
        if (captured_items >= 1500) break;
        if (mode == "connected")
        {
            if (wi.loc.x < bb_min_x - 300.0 || wi.loc.x > bb_max_x + 300.0 ||
                wi.loc.y < bb_min_y - 300.0 || wi.loc.y > bb_max_y + 300.0 ||
                wi.loc.z < bb_min_z - 300.0 || wi.loc.z > bb_max_z + 300.0)
                continue;
        }
        else if (radius_cm > 0.0)
        {
            double dx = wi.loc.x - ploc.x, dy = wi.loc.y - ploc.y, dz = wi.loc.z - ploc.z;
            if (dx * dx + dy * dy + dz * dz > radius_cm * radius_cm) continue;
        }
        if (captured_items > 0) items_os << ",";
        items_os << "{"
                 << "\"actor_name\":" << json_escape(wi.item_name) << ","
                 << "\"actor_class\":" << json_escape(wi.cls_full) << ","
                 << "\"item_asset_name\":" << json_escape(wi.item_name) << ","
                 << "\"item_asset_path\":" << json_escape(wi.item_path) << ","
                 << "\"item_source\":\"ItemData\",\"count\":1,"
                 << "\"x\":" << fmt_num(wi.loc.x) << ",\"y\":" << fmt_num(wi.loc.y) << ",\"z\":" << fmt_num(wi.loc.z) << ","
                 << "\"pitch\":" << fmt_num(wi.rot.pitch) << ",\"yaw\":" << fmt_num(wi.rot.yaw) << ",\"roll\":" << fmt_num(wi.rot.roll) << ","
                 << "\"scale_x\":" << fmt_num(wi.scale.x) << ",\"scale_y\":" << fmt_num(wi.scale.y) << ",\"scale_z\":" << fmt_num(wi.scale.z)
                 << "}";
        ++captured_items;
    }

    log_info(L"Captured " + std::to_wstring(selected.size()) + L" piece(s) + " + std::to_wstring(captured_items) +
             L" item(s) (instanced=" + std::to_wstring(instanced_selected) + L"/" + std::to_wstring(all_world.size()) +
             L" mapAlloc=" + std::to_wstring(snap.map_total_alloc) + L" rawRead=" + std::to_wstring(snap.map_raw_read) +
             L", actors=" + std::to_wstring(actor_added) +
             L", mode=" + utf8_to_wide(mode) + L")");

    std::ostringstream out;
    out << "{\"ok\":true,\"count\":" << (selected.size() + captured_items)
        << ",\"piece_count\":" << selected.size()
        << ",\"item_count\":" << captured_items
        << ",\"instanced_count\":" << instanced_selected
        << ",\"actor_count\":" << actor_added
        << ",\"mode\":" << json_escape(mode)
        << ",\"data\":{"
        << "\"schema\":\"rsdwtools.buildings.v1\","
        << "\"name\":\"In-Game Capture\","
        << "\"generated_unix\":" << (int64_t)std::time(nullptr) << ","
        << "\"anchor_piece_id\":" << anchor_id << ","
        << "\"count\":" << selected.size() << ","
        << "\"skipped\":0,\"item_count\":" << captured_items << ",\"item_skipped\":0,\"hidden\":0,"
        << "\"pieces\":[" << pieces_os.str() << "],"
        << "\"items\":[" << items_os.str() << "],\"actors\":[]"
        << "}}";
    return out.str();
}

std::string capture_build_off_thread(const std::string& body)
{
    double radius_cm = 5000.0;
    std::string mode = "connected";
    bool include_ghosts = false;
    size_t max_pieces = 4000;
    if (!body.empty())
    {
        JsonVal req;
        JsonParser p{ body, 0 };
        if (p.parse_value(req) && req.type == JsonVal::Object)
        {
            radius_cm = req.num("radius_cm", 5000.0);
            mode = req.str("mode", "connected");
            include_ghosts = req.boolean("include_ghosts", false);
            double mp = req.num("max_pieces", 4000.0);
            if (mp >= 1 && mp <= 16000) max_pieces = (size_t)mp;
        }
    }

    auto snap = std::make_shared<RawCaptureSnapshot>();
    std::string gt_res = run_on_game_thread([snap, radius_cm, mode, include_ghosts]() {
        gt_collect_raw_capture(radius_cm, mode, include_ghosts, *snap);
        return std::string("{\"ok\":true}");
    }, 10000);
    if (gt_res.find("\"ok\":false") != std::string::npos) return gt_res;
    return build_capture_json_from_snapshot(*snap, radius_cm, mode, max_pieces);
}

std::string gt_handle_capture(const std::string& body)
{
    double radius_cm = 5000.0;
    std::string mode = "connected";
    bool include_ghosts = false;
    size_t max_pieces = 4000;
    if (!body.empty())
    {
        JsonVal req;
        JsonParser p{ body, 0 };
        if (p.parse_value(req) && req.type == JsonVal::Object)
        {
            radius_cm = req.num("radius_cm", 5000.0);
            mode = req.str("mode", "connected");
            include_ghosts = req.boolean("include_ghosts", false);
            double mp = req.num("max_pieces", 4000.0);
            if (mp >= 1 && mp <= 16000) max_pieces = (size_t)mp;
        }
    }
    RawCaptureSnapshot snap;
    gt_collect_raw_capture(radius_cm, mode, include_ghosts, snap);
    return build_capture_json_from_snapshot(snap, radius_cm, mode, max_pieces);
}

std::string gt_handle_retry_failed(const std::string& body)
{
    if (g_active_job)
    {
        return "{\"ok\":false,\"error\":\"Another spawn job is already running\"}";
    }

    double z_lift_cm = 0.5;
    if (!body.empty())
    {
        JsonVal req;
        JsonParser p{ body, 0 };
        if (p.parse_value(req) && req.type == JsonVal::Object)
        {
            double zl = req.num("z_lift_cm", 0.5);
            if (zl >= -50.0 && zl <= 200.0) z_lift_cm = zl;
        }
    }

    FailedRetryStash stash;
    {
        std::lock_guard<std::mutex> lock(g_status_mutex);
        stash = g_retry_stash;
    }
    if (stash.entries.empty() && stash.actors.empty())
    {
        return "{\"ok\":false,\"error\":\"No failed pieces to retry\"}";
    }

    auto* pc = get_local_player_controller();
    if (!is_valid_obj(pc))
    {
        return "{\"ok\":false,\"error\":\"Player is not in a world (local PlayerController unavailable)\"}";
    }
    bool ue_auth = call_bool_getter(pc, L"HasAuthority", true);
    ServerAuthorityState auth = evaluate_server_authority(true, ue_auth, get_local_player_name(pc));
    if (!auth.authorized)
    {
        return "{\"ok\":false,\"authority_denied\":true,\"need_pin\":" + std::string(auth.need_pin ? "true" : "false") +
               ",\"error\":" + json_escape(auth.reason) + "}";
    }

    auto* bmc = get_build_mode_component(pc);
    if (!is_valid_obj(bmc) || !ensure_spawn_fn_reflected(bmc))
    {
        return "{\"ok\":false,\"error\":\"BuildModeComponent or Server_SpawnBuilding unavailable\"}";
    }

    auto job = std::make_unique<ActiveSpawnJob>();
    job->request_id = "retry-" + std::to_string((int64_t)std::time(nullptr));
    job->command = "retry_failed";
    job->build_name = stash.build_name;
    job->pc = pc;
    job->bmc = bmc;
    job->gbm = get_global_building_manager();
    job->spawn_ghost = stash.spawn_ghost;
    job->free_build = stash.free_build;
    job->has_ue_auth = ue_auth;
    job->manual_z_lift = z_lift_cm;
    if (ue_auth && !job->spawn_ghost && job->free_build)
    {
        job->invs = get_player_inventories(pc);
        if (!job->invs.empty()) ensure_inv_fns_reflected(job->invs[0]);
    }

    // Re-resolve BuildingPieceData UObject* safely by piece_data_index using cached index
    if (!stash.entries.empty())
    {
        ensure_piece_index_cache(false);
        const auto& by_idx = g_piece_index_cache.by_idx;
        for (auto e : stash.entries)
        {
            auto it = by_idx.find(e.piece_data_index);
            if (it != by_idx.end() && is_valid_obj(it->second))
            {
                e.piece_data_obj = it->second;
                job->entries.push_back(std::move(e));
            }
            else
            {
                job->skipped += 1;
            }
        }
    }

    // Re-resolve decorative item/actor UClass* & ItemData* safely by path
    if (!stash.actors.empty())
    {
        auto resolve_clean = [](const std::string& raw, bool is_cls) -> RC::Unreal::UObject* {
            if (raw.empty()) return nullptr;
            size_t sp = raw.find(' ');
            std::string clean = (sp != std::string::npos) ? raw.substr(sp + 1) : raw;
            if (auto* found = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, utf8_to_wide(clean).c_str(), false, false))
            {
                if (is_valid_obj(found)) return found;
            }
            return load_asset_or_class_blocking(clean, is_cls);
        };
        for (auto ae : stash.actors)
        {
            if (ae.is_world_item)
            {
                auto* sma = RC::Unreal::FUObjectHashTables::StaticFindObjectByPath(nullptr, L"/Script/Engine.StaticMeshActor", false, false);
                ae.actor_class = reinterpret_cast<RC::Unreal::UClass*>(sma);
                ae.item_data = resolve_clean(ae.item_data_path, false);
                if (is_valid_obj(ae.actor_class) && is_valid_obj(ae.item_data))
                {
                    ae.z += z_lift_cm;
                    job->actor_entries.push_back(std::move(ae));
                }
                else
                {
                    job->skipped += 1;
                }
            }
            else
            {
                ae.actor_class = reinterpret_cast<RC::Unreal::UClass*>(resolve_clean(ae.actor_class_path, true));
                if (is_valid_obj(ae.actor_class))
                {
                    ae.z += z_lift_cm;
                    job->actor_entries.push_back(std::move(ae));
                }
                else
                {
                    job->skipped += 1;
                }
            }
        }
    }

    job->original_total = job->entries.size() + job->actor_entries.size();
    if (job->original_total == 0)
    {
        return "{\"ok\":false,\"error\":\"Failed pieces could not be re-resolved in the current world\"}";
    }

    plan_bottom_up_delivery_waves(*job, false);

    size_t total_count = job->original_total;
    size_t total_waves = job->waves.size();
    std::string first_wave_label = total_waves > 0 ? job->waves[0].label : "Retry Layer 1";
    double est_eta = estimate_remaining_eta_seconds(*job);

    BridgeStatus st;
    st.request_id = job->request_id;
    st.build_name = job->build_name;
    st.command = "retry_failed";
    st.state = "spawning";
    st.total = total_count;
    st.skipped = job->skipped;
    st.current_wave = total_waves > 0 ? 1 : 0;
    st.total_waves = total_waves;
    st.wave_label = first_wave_label;
    st.batch_size = job->batch_size;
    st.batch_interval_ms = job->batch_interval_ms;
    st.wave_settle_ms = job->wave_settle_ms;
    st.eta_seconds = est_eta;
    st.message = "Retrying " + std::to_string(total_count) + " failed piece(s) in " +
                 std::to_string(total_waves) + " bottom-up wave(s)...";
    set_status(std::move(st));

    log_info(L"Queued retry_failed: " + std::to_wstring(job->entries.size()) + L" piece(s), " +
             std::to_wstring(job->actor_entries.size()) + L" item(s)/actor(s) -> " +
             std::to_wstring(total_waves) + L" wave(s), z_lift=" + std::to_wstring(z_lift_cm));

    g_active_job = std::move(job);
    g_next_job_tick_ms.store(0, std::memory_order_release);
    g_has_pending_work.store(true, std::memory_order_release);
    invalidate_health_cache();

    std::ostringstream os;
    os << "{\"ok\":true,\"request_id\":" << json_escape(st.request_id)
       << ",\"total\":" << total_count
       << ",\"total_waves\":" << total_waves
       << ",\"eta_seconds\":" << fmt_num(est_eta) << "}";
    return os.str();
}

// ----------------------------------------------------------------------------
// Authoritative Dominion Building Destruction via UBuildInteractionComponent (v3.0.8)
// * pc->GetBuildInteractionComponent() exposes Dominion's real Server RPCs:
//     - Server_RegisterTargetPiece(int32 PieceID, FVector TargetedPieceLocation)
//     - Server_Interact(int32 PieceID, EBuildingInteractionType/EBuildInteractionType InteractionType)
//     - Server_InteractActor(AActor* Actor, EBuildingInteractionType/EBuildInteractionType InteractionType)
// * Dynamically inspects FEnumProperty/FByteProperty::GetEnum() to resolve exact
//   Destroy enum value (EBuildingInteractionType::Destroy = 4, EBuildInteractionType::Destroy = 3)!
// * Works on BOTH Solo/Host AND Dedicated Server Admin Clients!
// ----------------------------------------------------------------------------
struct ReflectedBuildInteractFns
{
    bool probed = false;
    bool valid = false;

    // Server_RegisterTargetPiece(uint32 InTargetID, uint32 PieceID)
    RC::Unreal::UFunction* fn_register = nullptr;
    uint16_t reg_sz = 0;
    int32_t reg_id_off = -1;
    int32_t reg_id2_off = -1;
    int32_t reg_loc_off = -1;
    int32_t reg_loc_sz = 24;

    // Server_Interact(uint32 PieceID, EBuildInteractionType InteractionType, FVector TargetedPieceLocation)
    RC::Unreal::UFunction* fn_interact = nullptr;
    uint16_t int_sz = 0;
    int32_t int_id_off = -1;
    int32_t int_type_off = -1;
    int32_t int_type_sz = 1;
    uint8_t int_destroy_val = 3; // EBuildInteractionType::Destroy=3, EBuildingInteractionType::Destroy=4
    int32_t int_loc_off = -1;
    int32_t int_loc_sz = 24;

    // Server_InteractActor(EBuildInteractionType InteractionType, StructProperty BaseBuildingActor / ObjectProperty)
    RC::Unreal::UFunction* fn_interact_actor = nullptr;
    uint16_t ia_sz = 0;
    int32_t ia_actor_off = -1;           // ObjectProperty offset (if direct ptr)
    int32_t ia_struct_off = -1;          // StructProperty offset (e.g. FBuildingPieceHandle / FActorInstanceHandle)
    int32_t ia_struct_actor_field = -1;  // Inner ObjectProperty offset inside struct
    int32_t ia_struct_id_field = -1;     // Inner Int/UInt32 Property offset inside struct
    int32_t ia_type_off = -1;
    int32_t ia_type_sz = 1;
    uint8_t ia_destroy_val = 3;

    std::string summary;
};

ReflectedBuildInteractFns g_build_interact_fns{};

uint8_t resolve_destroy_enum_value(RC::Unreal::FProperty* prop, const std::string& class_name, std::string& out_enum_name)
{
    out_enum_name = "";
    RC::Unreal::UEnum* uenum = nullptr;
    if (class_name == "EnumProperty")
    {
        uenum = static_cast<RC::Unreal::FEnumProperty*>(prop)->GetEnum().ObjectPtr;
    }
    else if (class_name == "ByteProperty")
    {
        uenum = static_cast<RC::Unreal::FByteProperty*>(prop)->GetEnum().ObjectPtr;
    }
    if (is_valid_obj(uenum))
    {
        out_enum_name = wide_to_utf8(uenum->GetName());
        std::string low = to_lower_ascii(out_enum_name);
        // Verified directly from RSDragonwilds-Win64-Shipping.exe reflection table:
        // EBuildingInteractionType: 0=None, 1=Build, 2=Donate, 3=Repair, 4=Destroy
        // EBuildInteractionType:    0=None, 1=Repair, 2=Donation, 3=Destroy
        if (low == "ebuildinteractiontype") return 3;
        if (low == "ebuildinginteractiontype") return 4;
    }
    return 4;
}

bool ensure_build_interact_reflected(RC::Unreal::UObject* bic)
{
    if (g_build_interact_fns.probed)
    {
        if (g_build_interact_fns.valid &&
            (is_valid_obj(g_build_interact_fns.fn_interact) || is_valid_obj(g_build_interact_fns.fn_interact_actor)))
            return true;
        if (!g_build_interact_fns.valid) return false;
        g_build_interact_fns = {};
    }
    if (!is_valid_obj(bic)) return false;
    g_build_interact_fns.probed = true;

    std::ostringstream sum;

    if (auto* fn = bic->GetFunctionByNameInChain(L"Server_RegisterTargetPiece"))
    {
        g_build_interact_fns.fn_register = fn;
        g_build_interact_fns.reg_sz = fn->GetParmsSize();
        sum << "Register(";
        bool first = true;
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string pn_raw = wide_to_utf8(p->GetName());
            std::string pn = to_lower_ascii(pn_raw);
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            int32_t sz = p->GetElementSize();
            if (!first) sum << ", ";
            first = false;
            sum << cn << " " << pn_raw << "@0x" << std::hex << off << std::dec;
            if (pn == "returnvalue") continue;
            if (cn == "IntProperty" || cn == "UInt32Property")
            {
                if (g_build_interact_fns.reg_id_off < 0) g_build_interact_fns.reg_id_off = off;
                else if (g_build_interact_fns.reg_id2_off < 0) g_build_interact_fns.reg_id2_off = off;
            }
            else if (cn == "StructProperty" && g_build_interact_fns.reg_loc_off < 0)
            {
                g_build_interact_fns.reg_loc_off = off;
                g_build_interact_fns.reg_loc_sz = sz;
            }
        }
        sum << ") ";
    }

    if (auto* fn = bic->GetFunctionByNameInChain(L"Server_Interact"))
    {
        g_build_interact_fns.fn_interact = fn;
        g_build_interact_fns.int_sz = fn->GetParmsSize();
        sum << "Interact(";
        bool first = true;
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string pn_raw = wide_to_utf8(p->GetName());
            std::string pn = to_lower_ascii(pn_raw);
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            int32_t sz = p->GetElementSize();
            if (!first) sum << ", ";
            first = false;
            sum << cn << " " << pn_raw << "@0x" << std::hex << off << std::dec;
            if (pn == "returnvalue") continue;
            if ((cn == "IntProperty" || cn == "UInt32Property") && g_build_interact_fns.int_id_off < 0)
            {
                g_build_interact_fns.int_id_off = off;
            }
            else if ((cn == "EnumProperty" || cn == "ByteProperty") && g_build_interact_fns.int_type_off < 0)
            {
                g_build_interact_fns.int_type_off = off;
                g_build_interact_fns.int_type_sz = sz > 0 ? sz : 1;
                std::string ename;
                g_build_interact_fns.int_destroy_val = resolve_destroy_enum_value(p, cn, ename);
                if (!ename.empty()) sum << "[" << ename << "::Destroy=" << (int)g_build_interact_fns.int_destroy_val << "]";
            }
            else if (cn == "StructProperty" && g_build_interact_fns.int_loc_off < 0)
            {
                g_build_interact_fns.int_loc_off = off;
                g_build_interact_fns.int_loc_sz = sz;
            }
        }
        sum << ") ";
    }

    if (auto* fn = bic->GetFunctionByNameInChain(L"Server_InteractActor"))
    {
        g_build_interact_fns.fn_interact_actor = fn;
        g_build_interact_fns.ia_sz = fn->GetParmsSize();
        sum << "InteractActor(";
        bool first = true;
        for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
        {
            auto* p = static_cast<RC::Unreal::FProperty*>(f);
            std::string pn_raw = wide_to_utf8(p->GetName());
            std::string pn = to_lower_ascii(pn_raw);
            std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
            int32_t off = p->GetOffset_Internal();
            int32_t sz = p->GetElementSize();
            if (!first) sum << ", ";
            first = false;
            sum << cn << " " << pn_raw << "@0x" << std::hex << off << std::dec;
            if (pn == "returnvalue") continue;
            if (cn == "ObjectProperty" && g_build_interact_fns.ia_actor_off < 0)
            {
                g_build_interact_fns.ia_actor_off = off;
            }
            else if (cn == "StructProperty" && g_build_interact_fns.ia_struct_off < 0)
            {
                g_build_interact_fns.ia_struct_off = off;
                auto* sp = static_cast<RC::Unreal::FStructProperty*>(p);
                auto* st = sp->GetStruct().ObjectPtr;
                if (is_valid_obj(st))
                {
                    sum << "{" << wide_to_utf8(st->GetName()) << ":";
                    bool sf_first = true;
                    for (RC::Unreal::FField* sf = st->GetChildProperties(); sf != nullptr; sf = sf->Next())
                    {
                        auto* sfp = static_cast<RC::Unreal::FProperty*>(sf);
                        std::string sfn = wide_to_utf8(sfp->GetName());
                        std::string scn = sf->ClassPrivate() ? wide_to_utf8(sf->ClassPrivate()->GetName()) : "";
                        int32_t soff = sfp->GetOffset_Internal();
                        if (!sf_first) sum << ",";
                        sf_first = false;
                        sum << scn << " " << sfn << "@0x" << std::hex << soff << std::dec;
                        if ((scn == "ObjectProperty" || scn == "InterfaceProperty") && g_build_interact_fns.ia_struct_actor_field < 0)
                            g_build_interact_fns.ia_struct_actor_field = soff;
                        else if ((scn == "IntProperty" || scn == "UInt32Property") && g_build_interact_fns.ia_struct_id_field < 0)
                            g_build_interact_fns.ia_struct_id_field = soff;
                    }
                    sum << "}";
                }
            }
            else if ((cn == "EnumProperty" || cn == "ByteProperty") && g_build_interact_fns.ia_type_off < 0)
            {
                g_build_interact_fns.ia_type_off = off;
                g_build_interact_fns.ia_type_sz = sz > 0 ? sz : 1;
                std::string ename;
                g_build_interact_fns.ia_destroy_val = resolve_destroy_enum_value(p, cn, ename);
                if (!ename.empty()) sum << "[" << ename << "::Destroy=" << (int)g_build_interact_fns.ia_destroy_val << "]";
            }
        }
        sum << ")";
    }

    g_build_interact_fns.valid =
        (is_valid_obj(g_build_interact_fns.fn_interact) && g_build_interact_fns.int_type_off >= 0 && g_build_interact_fns.int_sz <= 512) ||
        (is_valid_obj(g_build_interact_fns.fn_interact_actor) &&
         (g_build_interact_fns.ia_actor_off >= 0 || g_build_interact_fns.ia_struct_off >= 0) &&
         g_build_interact_fns.ia_type_off >= 0 && g_build_interact_fns.ia_sz <= 512);
    g_build_interact_fns.summary = sum.str();

    log_info(L"Reflected BuildInteractionComponent -> " + utf8_to_wide(g_build_interact_fns.summary) +
             L" valid=" + (g_build_interact_fns.valid ? L"true" : L"false"));
    return g_build_interact_fns.valid;
}

// Temporarily boost UBuildInteractionComponent::DetectionRange during Area Purge so
// high/floating or distant pieces within the selected purge radius are NEVER rejected by Dominion's reach check!
double read_bic_detection_range(RC::Unreal::UObject* bic)
{
    if (!is_valid_obj(bic)) return -1.0;
    auto* prop = bic->GetPropertyByNameInChain(L"DetectionRange");
    if (!prop) return -1.0;
    void* ptr = bic->GetValuePtrByPropertyNameInChain(L"DetectionRange");
    if (!ptr) return -1.0;
    int32_t sz = prop->GetElementSize();
    if (sz >= 8) return *static_cast<double*>(ptr);
    if (sz >= 4) return (double)(*static_cast<float*>(ptr));
    return -1.0;
}

bool save_and_boost_bic_detection_range(RC::Unreal::UObject* bic, double target_range_cm, double& out_orig)
{
    out_orig = -1.0;
    if (!is_valid_obj(bic)) return false;
    auto* prop = bic->GetPropertyByNameInChain(L"DetectionRange");
    if (!prop) return false;
    void* ptr = bic->GetValuePtrByPropertyNameInChain(L"DetectionRange");
    if (!ptr) return false;
    int32_t sz = prop->GetElementSize();
    if (sz >= 8)
    {
        out_orig = *static_cast<double*>(ptr);
        double boosted = std::max(out_orig, target_range_cm);
        *static_cast<double*>(ptr) = boosted;
        return true;
    }
    if (sz >= 4)
    {
        out_orig = (double)(*static_cast<float*>(ptr));
        float boosted = (float)std::max(out_orig, target_range_cm);
        *static_cast<float*>(ptr) = boosted;
        return true;
    }
    return false;
}

void restore_bic_detection_range(RC::Unreal::UObject* bic, bool was_saved, double orig_val)
{
    if (!was_saved || orig_val < 0.0 || !is_valid_obj(bic)) return;
    auto* prop = bic->GetPropertyByNameInChain(L"DetectionRange");
    if (!prop) return;
    void* ptr = bic->GetValuePtrByPropertyNameInChain(L"DetectionRange");
    if (!ptr) return;
    int32_t sz = prop->GetElementSize();
    if (sz >= 8) *static_cast<double*>(ptr) = orig_val;
    else if (sz >= 4) *static_cast<float*>(ptr) = (float)orig_val;
}

bool send_single_build_interact_destroy(RC::Unreal::UObject* bic, int32_t target_id, int32_t piece_id, const Vec3& interact_loc, unsigned long& out_exc)
{
    out_exc = 0;
    const auto& bi = g_build_interact_fns;
    if (!is_valid_obj(bic) || !bi.valid || !is_valid_obj(bi.fn_interact) || bi.int_type_off < 0) return false;

    if (is_valid_obj(bi.fn_register) && bi.reg_sz > 0 && bi.reg_sz <= 512 && bi.reg_id_off >= 0)
    {
        alignas(32) uint8_t rbuf[512]{};
        safe_init_fn_params(bi.fn_register, rbuf, bi.reg_sz);
        std::memcpy(rbuf + bi.reg_id_off, &target_id, sizeof(int32_t));
        if (bi.reg_id2_off >= 0) std::memcpy(rbuf + bi.reg_id2_off, &piece_id, sizeof(int32_t));
        if (bi.reg_loc_off >= 0)
        {
            if (bi.reg_loc_sz >= 24)
            {
                double v[3] = { interact_loc.x, interact_loc.y, interact_loc.z };
                std::memcpy(rbuf + bi.reg_loc_off, v, 24);
            }
            else if (bi.reg_loc_sz >= 12)
            {
                float v[3] = { (float)interact_loc.x, (float)interact_loc.y, (float)interact_loc.z };
                std::memcpy(rbuf + bi.reg_loc_off, v, 12);
            }
        }
        safe_process_event(bic, bi.fn_register, rbuf, &out_exc);
        safe_destroy_fn_params(bi.fn_register, rbuf, bi.reg_sz);
        if (out_exc != 0) return false;
    }

    alignas(32) uint8_t buf[512]{};
    safe_init_fn_params(bi.fn_interact, buf, bi.int_sz);
    if (bi.int_id_off >= 0) std::memcpy(buf + bi.int_id_off, &piece_id, sizeof(int32_t));
    buf[bi.int_type_off] = bi.int_destroy_val;
    if (bi.int_loc_off >= 0)
    {
        if (bi.int_loc_sz >= 24)
        {
            double v[3] = { interact_loc.x, interact_loc.y, interact_loc.z };
            std::memcpy(buf + bi.int_loc_off, v, 24);
        }
        else if (bi.int_loc_sz >= 12)
        {
            float v[3] = { (float)interact_loc.x, (float)interact_loc.y, (float)interact_loc.z };
            std::memcpy(buf + bi.int_loc_off, v, 12);
        }
    }
    bool ok = safe_process_event(bic, bi.fn_interact, buf, &out_exc);
    safe_destroy_fn_params(bi.fn_interact, buf, bi.int_sz);
    return ok;
}

// ----------------------------------------------------------------------------
// Self-Verified Native AGlobalBuildingManager::RemoveBuildingPiece(uint32 PieceID)
// * Exact authoritative C++ method called internally by Dragonwilds' RequestDestroy:
//     1. Verifies ROLE_Authority (AActor::Role == 3)
//     2. Finds PieceID in AGlobalBuildingManager::BuildingPieces TMap
//     3. Removes visual ISMC instance &/or ABaseBuildingActor from CellBuildingManager & Proxy
//     4. Replicates EReplicationStreamMessageID::RemovePiece to all clients
//     5. Updates StabilitySystem & unregisters from BuildingSubsystems
//     6. Removes PieceID from BuildingPieces TMap & save state
// * Bypasses UBuildingSubsystem::FindBuildingActor / 30m reach / stuck bIsDestroyed
//   so untargetable phantom/floating modded pieces are ALWAYS cleanly removed!
// * Located via cross-build (Steam Win64 + Xbox WinGDK) AOB scan in main module .text
//   and mathematically verified against LIVE UE5 reflected BuildingPieces, Role & stride offsets!
// ----------------------------------------------------------------------------
using GbmRemovePieceFn = void(__fastcall*)(void* gbm, uint32_t piece_id);

struct NativeGbmRemoveCache
{
    bool probed = false;
    bool valid = false;
    GbmRemovePieceFn fn = nullptr;
    uint32_t rva = 0;
    std::string summary;
};

NativeGbmRemoveCache g_gbm_remove_cache{};

struct GbmScanDiag
{
    uint32_t text_size = 0;
    uint32_t pdata_count = 0;
    int role_hits = 0;
    int tmap_hits = 0;
    int lea_hits = 0;
    int match_count = 0;
    uint32_t matched_rva = 0;
};

static bool bytes_contain_u32(const uint8_t* buf, size_t len, uint32_t val)
{
    if (len < 4) return false;
    uint8_t b0 = (uint8_t)(val & 0xFF);
    uint8_t b1 = (uint8_t)((val >> 8) & 0xFF);
    uint8_t b2 = (uint8_t)((val >> 16) & 0xFF);
    uint8_t b3 = (uint8_t)((val >> 24) & 0xFF);
    for (size_t i = 0; i + 4 <= len; ++i)
    {
        if (buf[i] == b0 && buf[i + 1] == b1 && buf[i + 2] == b2 && buf[i + 3] == b3)
            return true;
    }
    return false;
}

static uint32_t find_pdata_fn_begin(const uint8_t* base, uint32_t pdata_rva, uint32_t pdata_count, uint32_t target_rva)
{
    if (pdata_rva == 0 || pdata_count == 0) return 0;
    const auto* entries = reinterpret_cast<const uint32_t*>(base + pdata_rva);
    uint32_t lo = 0, hi = pdata_count;
    while (lo < hi)
    {
        uint32_t mid = lo + ((hi - lo) >> 1);
        uint32_t beg = entries[mid * 3];
        uint32_t end = entries[mid * 3 + 1];
        if (target_rva < beg) hi = mid;
        else if (target_rva >= end) lo = mid + 1;
        else return beg;
    }
    return 0;
}

void* seh_find_gbm_remove_piece_in_module(uint32_t bp_off, int32_t role_off, uint32_t elem_stride, GbmScanDiag* out_diag)
{
    if (out_diag) *out_diag = {};
    __try
    {
        HMODULE mod = GetModuleHandleW(nullptr);
        if (!mod) return nullptr;
        const uint8_t* base = reinterpret_cast<const uint8_t*>(mod);
        const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
        if (dos->e_magic != IMAGE_DOS_SIGNATURE) return nullptr;
        const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS64*>(base + dos->e_lfanew);
        if (nt->Signature != IMAGE_NT_SIGNATURE) return nullptr;

        const auto* sec = IMAGE_FIRST_SECTION(nt);
        const uint8_t* text_ptr = nullptr;
        uint32_t text_rva = 0;
        size_t text_len = 0;
        for (WORD i = 0; i < nt->FileHeader.NumberOfSections; ++i)
        {
            if (std::memcmp(sec[i].Name, ".text", 5) == 0 ||
                ((sec[i].Characteristics & IMAGE_SCN_MEM_EXECUTE) != 0 && sec[i].Misc.VirtualSize > text_len))
            {
                text_ptr = base + sec[i].VirtualAddress;
                text_rva = sec[i].VirtualAddress;
                text_len = sec[i].Misc.VirtualSize;
                if (sec[i].SizeOfRawData > 0 && sec[i].SizeOfRawData < text_len)
                    text_len = sec[i].SizeOfRawData;
                if (std::memcmp(sec[i].Name, ".text", 5) == 0) break;
            }
        }
        if (!text_ptr || text_len < 0x200) return nullptr;

        uint32_t pdata_rva = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION].VirtualAddress;
        uint32_t pdata_sz = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION].Size;
        uint32_t pdata_cnt = pdata_sz / 12;

        if (out_diag)
        {
            out_diag->text_size = (uint32_t)text_len;
            out_diag->pdata_count = pdata_cnt;
        }

        // Register-independent scan across Win64 & WinGDK:
        // 1. Find `cmp byte ptr [reg + role_off], 3` (`80 <modrm 0xB8..0xBF> <role_off:u32> 03`)
        // 2. Resolve exact function start via PE .pdata RUNTIME_FUNCTION (or 0xCC padding walkback)
        // 3. Find function end at `C3 CC` / `CC CC` (never crossing into the next function!)
        // 4. Verify ALL 6 reflected BuildingPieces TMap lookup immediates + elem_stride + (elem_stride - 8)
        // 5. Verify tail BuildingPieces.Remove: `LEA reg, [reg + bp_off]` (`8D <mod=10> <bp_off:u32>`) + CALL (`E8`)!
        const uint32_t want_role = (role_off >= 0) ? (uint32_t)role_off : 0x170u;
        const uint8_t r0 = (uint8_t)(want_role & 0xFF);
        const uint8_t r1 = (uint8_t)((want_role >> 8) & 0xFF);
        const uint8_t r2 = (uint8_t)((want_role >> 16) & 0xFF);
        const uint8_t r3 = (uint8_t)((want_role >> 24) & 0xFF);

        const uint8_t bp0 = (uint8_t)(bp_off & 0xFF);
        const uint8_t bp1 = (uint8_t)((bp_off >> 8) & 0xFF);
        const uint8_t bp2 = (uint8_t)((bp_off >> 16) & 0xFF);
        const uint8_t bp3 = (uint8_t)((bp_off >> 24) & 0xFF);

        const size_t scan_end = text_len - 0x200;
        const uint8_t* matched = nullptr;
        uint32_t last_fn_rva = 0;
        int role_hits = 0, tmap_hits = 0, lea_hits = 0, matches = 0;

        for (size_t i = 32; i < scan_end; ++i)
        {
            if (text_ptr[i] != 0x80 || (text_ptr[i + 1] & 0xF8) != 0xB8) continue;
            if (text_ptr[i + 2] != r0 || text_ptr[i + 3] != r1 || text_ptr[i + 4] != r2 || text_ptr[i + 5] != r3) continue;
            if (text_ptr[i + 6] != 0x03) continue;

            ++role_hits;
            uint32_t hit_rva = text_rva + (uint32_t)i;

            // Resolve function entry via .pdata first, then 0xCC padding walkback
            uint32_t fn_rva = 0;
            uint32_t pb = find_pdata_fn_begin(base, pdata_rva, pdata_cnt, hit_rva);
            if (pb >= text_rva && hit_rva >= pb && (hit_rva - pb) <= 48)
            {
                fn_rva = pb;
            }
            else
            {
                for (size_t back = 1; back <= 32; ++back)
                {
                    if (text_ptr[i - back - 1] == 0xCC)
                    {
                        fn_rva = text_rva + (uint32_t)(i - back);
                        break;
                    }
                }
            }
            if (fn_rva == 0 || fn_rva == last_fn_rva) continue;
            const uint8_t* fn = base + fn_rva;

            // Find function end (stop at ret+int3 or int3+int3 padding within 0x300 bytes)
            size_t fn_len = 0;
            size_t max_len = std::min<size_t>(0x300, (text_ptr + text_len) - fn);
            size_t start_search = (hit_rva - fn_rva) + 16;
            for (size_t e = start_search; e + 2 <= max_len; ++e)
            {
                if ((fn[e] == 0xC3 && (fn[e + 1] == 0xCC || fn[e + 1] == 0x90)) ||
                    (fn[e] == 0xCC && fn[e + 1] == 0xCC))
                {
                    fn_len = (fn[e] == 0xC3) ? (e + 1) : e;
                    break;
                }
            }
            if (fn_len < 0x80) continue;

            // Verify ALL 6 reflected BuildingPieces TMap lookup immediates + stride + (stride - 8)
            if (!bytes_contain_u32(fn, fn_len, bp_off + 8) ||
                !bytes_contain_u32(fn, fn_len, bp_off + 0x34) ||
                !bytes_contain_u32(fn, fn_len, bp_off + 0x38) ||
                !bytes_contain_u32(fn, fn_len, bp_off + 0x40) ||
                !bytes_contain_u32(fn, fn_len, bp_off + 0x48) ||
                !bytes_contain_u32(fn, fn_len, elem_stride) ||
                !bytes_contain_u32(fn, fn_len, elem_stride - 8))
            {
                continue;
            }
            ++tmap_hits;

            // Verify tail BuildingPieces.Remove: `LEA reg, [reg + bp_off]` (`8D <mod=10> <bp_off>`) followed by CALL (`E8`)
            bool has_remove_lea = false;
            for (size_t p = 2; p + 8 < fn_len; ++p)
            {
                if (fn[p] == bp0 && fn[p + 1] == bp1 && fn[p + 2] == bp2 && fn[p + 3] == bp3 &&
                    fn[p - 2] == 0x8D && (fn[p - 1] & 0xC0) == 0x80)
                {
                    size_t c_end = std::min<size_t>(fn_len - 5, p + 20);
                    for (size_t c = p + 4; c < c_end; ++c)
                    {
                        if (fn[c] == 0xE8) { has_remove_lea = true; break; }
                    }
                    if (has_remove_lea) break;
                }
            }
            if (!has_remove_lea) continue;

            ++lea_hits;
            last_fn_rva = fn_rva;
            matched = fn;
            ++matches;
        }

        if (out_diag)
        {
            out_diag->role_hits = role_hits;
            out_diag->tmap_hits = tmap_hits;
            out_diag->lea_hits = lea_hits;
            out_diag->match_count = matches;
            if (matches == 1 && matched) out_diag->matched_rva = (uint32_t)(matched - base);
        }
        if (matches == 1 && matched)
        {
            return const_cast<uint8_t*>(matched);
        }
        return nullptr;
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        return nullptr;
    }
}

bool ensure_gbm_remove_piece_resolved(RC::Unreal::UObject* gbm)
{
    if (g_gbm_remove_cache.probed) return g_gbm_remove_cache.valid && g_gbm_remove_cache.fn != nullptr;
    if (!is_valid_obj(gbm) || !ensure_building_map_reflected(gbm)) return false;

    auto* bp_prop = gbm->GetPropertyByNameInChain(L"BuildingPieces");
    if (!bp_prop) return false;
    int32_t bp_off = bp_prop->GetOffset_Internal();
    if (bp_off <= 0 || g_bm_layout.elem_stride <= 0) return false;

    int32_t role_off = -1;
    if (auto* rp = gbm->GetPropertyByNameInChain(L"Role"))
    {
        role_off = rp->GetOffset_Internal();
    }

    g_gbm_remove_cache.probed = true;
    GbmScanDiag diag{};
    void* addr = seh_find_gbm_remove_piece_in_module((uint32_t)bp_off, role_off, (uint32_t)g_bm_layout.elem_stride, &diag);
    if (addr && diag.match_count == 1)
    {
        g_gbm_remove_cache.fn = reinterpret_cast<GbmRemovePieceFn>(addr);
        g_gbm_remove_cache.rva = diag.matched_rva;
        g_gbm_remove_cache.valid = true;
        std::ostringstream s;
        s << "AGlobalBuildingManager::RemoveBuildingPiece (+0x" << std::hex << diag.matched_rva
          << ", bp=0x" << bp_off << ", stride=0x" << g_bm_layout.elem_stride << std::dec << ")";
        g_gbm_remove_cache.summary = s.str();
        log_info(L"Resolved native " + utf8_to_wide(g_gbm_remove_cache.summary));
        return true;
    }

    std::ostringstream s;
    s << "not matched (matches=" << diag.match_count << ", roleHits=" << diag.role_hits
      << ", tmapHits=" << diag.tmap_hits << ", leaHits=" << diag.lea_hits
      << ", textMB=" << (diag.text_size / (1024 * 1024)) << ", pdata=" << diag.pdata_count
      << ", bp=0x" << std::hex << bp_off << ", role=0x" << role_off
      << ", stride=0x" << g_bm_layout.elem_stride << std::dec << ")";
    g_gbm_remove_cache.summary = s.str();
    log_info(L"Native AGlobalBuildingManager::RemoveBuildingPiece " + utf8_to_wide(g_gbm_remove_cache.summary));
    return false;
}

bool seh_call_gbm_remove_piece(GbmRemovePieceFn fn, void* gbm, uint32_t piece_id, unsigned long* out_exc)
{
    if (out_exc) *out_exc = 0;
    if (!fn || !gbm) return false;
    __try
    {
        fn(gbm, piece_id);
        return true;
    }
    __except (EXCEPTION_EXECUTE_HANDLER)
    {
        if (out_exc) *out_exc = GetExceptionCode();
        return false;
    }
}

bool destroy_piece_via_native_gbm_remove(RC::Unreal::UObject* gbm, int32_t piece_id, unsigned long& out_exc, bool* out_confirmed = nullptr)
{
    out_exc = 0;
    if (out_confirmed) *out_confirmed = false;
    if (piece_id < 0 || !is_valid_obj(gbm) || !ensure_gbm_remove_piece_resolved(gbm)) return false;

    int32_t before_n = count_global_building_pieces();
    bool ok = seh_call_gbm_remove_piece(g_gbm_remove_cache.fn, gbm, (uint32_t)piece_id, &out_exc);
    if (!ok || out_exc != 0) return false;

    if (before_n >= 0)
    {
        int32_t after_n = count_global_building_pieces();
        if (after_n >= 0 && after_n < before_n)
        {
            if (out_confirmed) *out_confirmed = true;
            return true;
        }
        return false;
    }
    if (out_confirmed) *out_confirmed = true;
    return true;
}

bool destroy_piece_via_build_interaction(RC::Unreal::UObject* bic, RC::Unreal::UObject* gbm, bool has_ue_auth,
                                         int32_t piece_id, const Vec3& loc, const Vec3& ploc,
                                         unsigned long& out_exc, bool* out_confirmed = nullptr)
{
    out_exc = 0;
    if (out_confirmed) *out_confirmed = false;
    int32_t before_n = count_global_building_pieces();

    // Attempt 1: Official Server_RegisterTargetPiece + Server_Interact(PieceID, Destroy, loc)
    bool ok = false;
    if (is_valid_obj(bic) && g_build_interact_fns.valid && is_valid_obj(g_build_interact_fns.fn_interact))
    {
        ok = send_single_build_interact_destroy(bic, piece_id, piece_id, loc, out_exc);
        if (out_exc != 0) return false;
        if (before_n >= 0)
        {
            int32_t after1 = count_global_building_pieces();
            if (after1 >= 0 && after1 < before_n)
            {
                if (out_confirmed) *out_confirmed = true;
                return true;
            }
        }
    }

    // Attempt 2 (Host/Standalone/Server Authority): Self-verified native AGlobalBuildingManager::RemoveBuildingPiece(PieceID)!
    // Cleanly removes untargetable / phantom / out-of-reach / stuck-flag pieces from ISMC, Actors, Proxy, Stability & Save Map!
    if (has_ue_auth && is_valid_obj(gbm) && ensure_gbm_remove_piece_resolved(gbm))
    {
        bool native_confirmed = false;
        bool native_ok = destroy_piece_via_native_gbm_remove(gbm, piece_id, out_exc, &native_confirmed);
        if (out_exc != 0) return false;
        if (native_ok && native_confirmed)
        {
            if (out_confirmed) *out_confirmed = true;
            return true;
        }
    }

    // Attempt 3 (Remote Client fallback): Retry Server_Interact with InTargetID=0 & player-proximate location
    if (before_n >= 0 && is_valid_obj(bic) && g_build_interact_fns.valid && is_valid_obj(g_build_interact_fns.fn_interact))
    {
        ok = send_single_build_interact_destroy(bic, 0, piece_id, ploc, out_exc) || ok;
        if (out_exc != 0) return false;
        int32_t after2 = count_global_building_pieces();
        if (after2 >= 0 && after2 < before_n)
        {
            if (out_confirmed) *out_confirmed = true;
            return true;
        }
    }
    return ok;
}

int32_t read_building_actor_piece_id(RC::Unreal::UObject* actor)
{
    if (!is_valid_obj(actor)) return -1;
    for (const wchar_t* pn : { L"BuildingPieceID", L"PieceID", L"BuildingID" })
    {
        if (void* p = actor->GetValuePtrByPropertyNameInChain(pn))
        {
            int32_t val = *static_cast<int32_t*>(p);
            if (val > 0) return val;
        }
    }
    return -1;
}

bool destroy_actor_via_build_interaction(RC::Unreal::UObject* bic, RC::Unreal::UObject* gbm, bool has_ue_auth,
                                         RC::Unreal::UObject* actor, const Vec3& ploc, unsigned long& out_exc)
{
    out_exc = 0;
    const auto& bi = g_build_interact_fns;
    if (!is_valid_obj(actor)) return false;

    int32_t pid = read_building_actor_piece_id(actor);
    Vec3 aloc{};
    Rot3 arot{};
    bool has_loc = call_get_actor_loc_rot(actor, aloc, arot);

    // 1. If the BaseBuildingActor carries a valid BuildingPieceID, destroy via BuildInteraction / native GBM::RemoveBuildingPiece first!
    if (pid > 0)
    {
        bool confirmed = false;
        if (destroy_piece_via_build_interaction(bic, gbm, has_ue_auth, pid, has_loc ? aloc : ploc, ploc, out_exc, &confirmed) && confirmed)
        {
            return true;
        }
        if (out_exc != 0) return false;
    }

    // 1b. On Authority, ABaseBuildingActor::DestroyDueToDeprecation() invokes RequestDestroy(Deprecated) directly,
    // bypassing CanBeDestroyedByPlayer / CantDestroyProtected / CantDestroyInUse / reach checks!
    if (has_ue_auth && is_valid_obj(actor))
    {
        if (auto* fn_dep = actor->GetFunctionByNameInChain(L"DestroyDueToDeprecation"))
        {
            if (safe_process_event(actor, fn_dep, nullptr, &out_exc))
            {
                if (out_exc != 0) return false;
                if (!is_valid_obj(actor)) return true;
            }
            if (out_exc != 0) return false;
        }
    }

    // 2. Also call Server_InteractActor(Destroy, BaseBuildingActor / BuildingPieceHandle{InterfaceProperty PieceResolver, Context})
    if (!is_valid_obj(bic) || !bi.valid || !is_valid_obj(bi.fn_interact_actor) || bi.ia_type_off < 0 || bi.ia_sz == 0 || bi.ia_sz > 512)
        return false;

    alignas(32) uint8_t buf[512]{};
    safe_init_fn_params(bi.fn_interact_actor, buf, bi.ia_sz);
    buf[bi.ia_type_off] = bi.ia_destroy_val;
    if (bi.ia_actor_off >= 0)
    {
        std::memcpy(buf + bi.ia_actor_off, &actor, sizeof(actor));
    }
    else if (bi.ia_struct_off >= 0)
    {
        bool populated = false;
        if (bi.ia_struct_actor_field >= 0 && bi.ia_struct_off + bi.ia_struct_actor_field + 8 <= (int32_t)bi.ia_sz)
        {
            // Works for both ObjectProperty (8B) and FScriptInterface/InterfaceProperty (ObjectPointer@+0, InterfacePointer@+8)
            std::memcpy(buf + bi.ia_struct_off + bi.ia_struct_actor_field, &actor, sizeof(actor));
            populated = true;
        }
        if (pid > 0 && bi.ia_struct_id_field >= 0 && bi.ia_struct_off + bi.ia_struct_id_field + 4 <= (int32_t)bi.ia_sz)
        {
            std::memcpy(buf + bi.ia_struct_off + bi.ia_struct_id_field, &pid, sizeof(int32_t));
            populated = true;
        }
        if (!populated)
        {
            safe_destroy_fn_params(bi.fn_interact_actor, buf, bi.ia_sz);
            return false;
        }
    }
    else
    {
        safe_destroy_fn_params(bi.fn_interact_actor, buf, bi.ia_sz);
        return false;
    }

    bool ok = safe_process_event(bic, bi.fn_interact_actor, buf, &out_exc);
    safe_destroy_fn_params(bi.fn_interact_actor, buf, bi.ia_sz);
    return ok;
}

// ----------------------------------------------------------------------------
// Fallback Runtime-Reflected Building Piece Destruction + Safe Area Purge (v3.0.8)
// Walks UStruct::GetChildren() -> UField::GetNext() directly on BuildModeComponent,
// GlobalBuildingManager, CellBuildingManager, PlayerController & BaseBuildingActor
// so Dominion's exact authoritative destroy UFunction is ALWAYS discovered!
// ----------------------------------------------------------------------------
enum class DestroyTargetKind : uint8_t
{
    BuildModeComponent = 0,
    GlobalBuildingManager = 1,
    CellBuildingManager = 2,
    PlayerController = 3,
    BuildingActor = 4,
};

struct ReflectedDestroyFn
{
    bool probed = false;
    bool valid = false;
    DestroyTargetKind target_kind = DestroyTargetKind::BuildModeComponent;
    bool takes_actor_param = false;      // true if UFunction expects ABaseBuildingActor* instead of int32 PieceID
    bool takes_id_array_param = false;   // true if UFunction expects TArray<int32> PieceIDs
    RC::Unreal::UFunction* fn = nullptr;
    uint16_t parms_size = 0;
    int32_t piece_id_off = -1;
    int32_t actor_param_off = -1;
    int32_t pc_obj_off = -1;
    std::vector<std::pair<RC::Unreal::FBoolProperty*, bool>> bool_params;
    std::string summary;
    std::vector<std::string> candidate_sigs;
};

ReflectedDestroyFn g_destroy_fn_cache{};

void clear_destroy_fn_cache()
{
    g_destroy_fn_cache = {};
    g_build_interact_fns = {};
}

void enumerate_class_functions_in_chain(RC::Unreal::UClass* cls, std::vector<RC::Unreal::UFunction*>& out)
{
    if (!is_valid_obj(cls)) return;
    std::unordered_set<RC::Unreal::UObject*> seen;
    RC::Unreal::UStruct* cur = cls;
    for (int depth = 0; cur && depth < 16; ++depth)
    {
        if (!is_valid_obj(cur)) break;
        std::string sn = to_lower_ascii(wide_to_utf8(cur->GetName()));
        if (sn == "object") break;

        RC::Unreal::UField* child = cur->GetChildren().ObjectPtr;
        for (int guard = 0; child && guard < 1024; ++guard)
        {
            if (!is_valid_obj(child)) break;
            if (seen.insert(child).second)
            {
                auto* ccls = child->GetClassPrivate();
                if (is_valid_obj(ccls))
                {
                    std::wstring cnm = ccls->GetName();
                    if (cnm == L"Function")
                    {
                        out.push_back(static_cast<RC::Unreal::UFunction*>(child));
                    }
                }
            }
            child = child->GetNext().ObjectPtr;
        }
        if (sn == "actorcomponent" || sn == "actor") break;
        cur = cur->GetSuperStruct();
    }
}

bool ensure_destroy_fn_reflected(RC::Unreal::UObject* pc, RC::Unreal::UObject* bmc, RC::Unreal::UObject* gbm, RC::Unreal::UObject* sample_actor = nullptr)
{
    if (g_destroy_fn_cache.probed)
    {
        if (g_destroy_fn_cache.valid && is_valid_obj(g_destroy_fn_cache.fn)) return true;
        if (!g_destroy_fn_cache.valid) return false;
        g_destroy_fn_cache = {};
    }
    if (!is_valid_obj(bmc) && !is_valid_obj(gbm) && !is_valid_obj(pc)) return false;
    g_destroy_fn_cache.probed = true;

    RC::Unreal::UObject* cbm = RC::Unreal::UObjectGlobals::FindFirstOf(L"CellBuildingManager");
    if (is_valid_obj(cbm) && cbm->GetFullName().find(L"Default__") != std::wstring::npos) cbm = nullptr;

    struct SourceObj
    {
        const char* tag;
        DestroyTargetKind kind;
        RC::Unreal::UObject* obj;
    };
    std::vector<SourceObj> sources = {
        { "BMC", DestroyTargetKind::BuildModeComponent, bmc },
        { "GBM", DestroyTargetKind::GlobalBuildingManager, gbm },
        { "CBM", DestroyTargetKind::CellBuildingManager, cbm },
        { "PC", DestroyTargetKind::PlayerController, pc },
        { "Actor", DestroyTargetKind::BuildingActor, sample_actor },
    };

    int best_score = -1;
    ReflectedDestroyFn best{};
    best.probed = true;

    for (const auto& src : sources)
    {
        if (!is_valid_obj(src.obj)) continue;
        std::vector<RC::Unreal::UFunction*> fns;
        enumerate_class_functions_in_chain(src.obj->GetClassPrivate(), fns);

        for (auto* fn : fns)
        {
            if (!is_valid_obj(fn)) continue;
            std::string fn_raw = wide_to_utf8(fn->GetName());
            std::string fn_low = to_lower_ascii(fn_raw);

            bool looks_destroy =
                fn_low.find("destroy") != std::string::npos ||
                fn_low.find("deconstruct") != std::string::npos ||
                fn_low.find("demolish") != std::string::npos ||
                fn_low.find("dismantle") != std::string::npos ||
                fn_low.find("remove") != std::string::npos ||
                fn_low.find("delete") != std::string::npos ||
                fn_low.find("break") != std::string::npos ||
                fn_low.find("clear") != std::string::npos ||
                fn_low.find("kill") != std::string::npos;
            if (!looks_destroy) continue;

            // Skip generic engine / UI / replication / preview callbacks
            if (fn_low.find("k2_destroy") != std::string::npos ||
                fn_low.find("onrep") != std::string::npos ||
                fn_low.find("multicast") != std::string::npos ||
                fn_low.find("client_") != std::string::npos ||
                fn_low.find("receive") != std::string::npos ||
                fn_low.find("delegate") != std::string::npos ||
                fn_low.find("preview") != std::string::npos ||
                fn_low.find("ghost") != std::string::npos ||
                fn_low.find("widget") != std::string::npos ||
                fn_low.find("input") != std::string::npos ||
                fn_low.find("component") != std::string::npos ||
                fn_low.find("timer") != std::string::npos)
                continue;

            // On PlayerController, only inspect functions explicitly referencing building/piece/deconstruct
            if (src.kind == DestroyTargetKind::PlayerController &&
                fn_low.find("build") == std::string::npos &&
                fn_low.find("piece") == std::string::npos &&
                fn_low.find("deconstruct") == std::string::npos &&
                fn_low.find("demolish") == std::string::npos)
                continue;

            uint16_t psz = fn->GetParmsSize();
            if (psz > 512) continue;

            int32_t piece_id_off = -1;
            int32_t actor_param_off = -1;
            int32_t pc_obj_off = -1;
            bool takes_id_array = false;
            int int_param_count = 0;
            bool has_unsupported_required = false;
            std::vector<std::pair<RC::Unreal::FBoolProperty*, bool>> bools;
            std::ostringstream sig;
            sig << src.tag << "::" << fn_raw << "(";
            bool first_p = true;

            for (RC::Unreal::FField* f = fn->GetChildProperties(); f != nullptr; f = f->Next())
            {
                auto* p = static_cast<RC::Unreal::FProperty*>(f);
                std::string pn_raw = wide_to_utf8(p->GetName());
                std::string pn = to_lower_ascii(pn_raw);
                std::string cn = f->ClassPrivate() ? wide_to_utf8(f->ClassPrivate()->GetName()) : "";
                int32_t off = p->GetOffset_Internal();

                if (!first_p) sig << ", ";
                first_p = false;
                sig << cn << " " << pn_raw << "@0x" << std::hex << off << std::dec;

                if (pn == "returnvalue") continue;

                if (cn == "IntProperty" || cn == "UInt32Property")
                {
                    ++int_param_count;
                    if (piece_id_off < 0 || pn.find("piece") != std::string::npos || pn.find("id") != std::string::npos || pn.find("build") != std::string::npos)
                    {
                        piece_id_off = off;
                    }
                }
                else if (cn == "ArrayProperty")
                {
                    auto* ap = static_cast<RC::Unreal::FArrayProperty*>(p);
                    auto* inner = ap->GetInner();
                    std::string icn = (inner && inner->ClassPrivate()) ? wide_to_utf8(inner->ClassPrivate()->GetName()) : "";
                    if ((icn == "IntProperty" || icn == "UInt32Property") &&
                        (pn.find("piece") != std::string::npos || pn.find("id") != std::string::npos || pn.find("build") != std::string::npos))
                    {
                        piece_id_off = off;
                        takes_id_array = true;
                    }
                    else
                    {
                        has_unsupported_required = true;
                    }
                }
                else if (cn == "BoolProperty")
                {
                    bool val = false;
                    if (pn.find("drop") != std::string::npos || pn.find("refund") != std::string::npos ||
                        pn.find("loot") != std::string::npos || pn.find("resource") != std::string::npos ||
                        pn.find("fx") != std::string::npos || pn.find("vfx") != std::string::npos ||
                        pn.find("sfx") != std::string::npos || pn.find("effect") != std::string::npos ||
                        pn.find("sound") != std::string::npos || pn.find("spawn") != std::string::npos)
                    {
                        val = false;
                    }
                    else if (pn.find("force") != std::string::npos || pn.find("instant") != std::string::npos ||
                             pn.find("ignore") != std::string::npos || pn.find("silent") != std::string::npos)
                    {
                        val = true;
                    }
                    bools.emplace_back(static_cast<RC::Unreal::FBoolProperty*>(p), val);
                }
                else if (cn == "ByteProperty" || cn == "EnumProperty")
                {
                    // Leave zero-initialized (safe default enum)
                }
                else if (cn == "ObjectProperty")
                {
                    if (pn.find("player") != std::string::npos || pn.find("controller") != std::string::npos ||
                        pn.find("instigator") != std::string::npos || pn.find("requester") != std::string::npos)
                    {
                        pc_obj_off = off;
                    }
                    else if (pn.find("building") != std::string::npos || pn.find("actor") != std::string::npos || pn.find("piece") != std::string::npos)
                    {
                        actor_param_off = off;
                    }
                    else
                    {
                        has_unsupported_required = true;
                    }
                }
                else
                {
                    has_unsupported_required = true;
                }
            }
            sig << ") [" << psz << "B]";
            std::string sig_str = sig.str();
            if (best.candidate_sigs.size() < 48) best.candidate_sigs.push_back(sig_str);
            log_info(L"Destroy candidate: " + utf8_to_wide(sig_str));

            if (has_unsupported_required) continue;
            bool can_call_by_id = (piece_id_off >= 0);
            bool can_call_by_actor = (!can_call_by_id && (actor_param_off >= 0 || (src.kind == DestroyTargetKind::BuildingActor && psz <= 64)));
            if (!can_call_by_id && !can_call_by_actor) continue;

            int score = 10;
            if (can_call_by_id) score += 40; // Strongly prefer authoritative PieceID removal on GBM/BMC!
            if (fn_low.find("building") != std::string::npos || fn_low.find("piece") != std::string::npos) score += 25;
            if (fn_low.find("server_") != std::string::npos) score += 20;
            if (fn_low.find("destroy") != std::string::npos) score += 16;
            else if (fn_low.find("deconstruct") != std::string::npos) score += 15;
            else if (fn_low.find("remove") != std::string::npos) score += 12;
            else if (fn_low.find("demolish") != std::string::npos) score += 12;
            if (src.kind == DestroyTargetKind::GlobalBuildingManager) score += 14;
            else if (src.kind == DestroyTargetKind::BuildModeComponent) score += 12;
            else if (src.kind == DestroyTargetKind::CellBuildingManager) score += 6;
            if (int_param_count == 1 && !takes_id_array) score += 10;
            if (takes_id_array) score += 12;

            if (score > best_score)
            {
                best_score = score;
                best.valid = true;
                best.target_kind = src.kind;
                best.takes_actor_param = can_call_by_actor;
                best.takes_id_array_param = takes_id_array;
                best.fn = fn;
                best.parms_size = psz;
                best.piece_id_off = piece_id_off;
                best.actor_param_off = actor_param_off;
                best.pc_obj_off = pc_obj_off;
                best.bool_params = std::move(bools);
                best.summary = sig_str;
            }
        }
    }

    g_destroy_fn_cache = std::move(best);
    if (g_destroy_fn_cache.valid)
    {
        log_info(L"Selected building destroy UFunction -> " + utf8_to_wide(g_destroy_fn_cache.summary));
    }
    else
    {
        log_info(L"No direct building destroy UFunction matched (" +
                 std::to_wstring(g_destroy_fn_cache.candidate_sigs.size()) + L" candidate(s) logged).");
    }
    return g_destroy_fn_cache.valid;
}

RC::Unreal::UObject* resolve_destroy_target_obj(DestroyTargetKind kind, RC::Unreal::UObject* pc, RC::Unreal::UObject* bmc, RC::Unreal::UObject* gbm, RC::Unreal::UObject* cbm, RC::Unreal::UObject* actor = nullptr)
{
    switch (kind)
    {
    case DestroyTargetKind::BuildModeComponent: return bmc;
    case DestroyTargetKind::GlobalBuildingManager: return gbm;
    case DestroyTargetKind::CellBuildingManager: return cbm;
    case DestroyTargetKind::PlayerController: return pc;
    case DestroyTargetKind::BuildingActor: return actor;
    default: return nullptr;
    }
}

bool destroy_instanced_piece_by_id(RC::Unreal::UObject* pc, RC::Unreal::UObject* bmc, RC::Unreal::UObject* gbm, RC::Unreal::UObject* cbm, int32_t piece_id, unsigned long& out_exc)
{
    out_exc = 0;
    if (!g_destroy_fn_cache.valid || g_destroy_fn_cache.takes_actor_param || !is_valid_obj(g_destroy_fn_cache.fn)) return false;
    RC::Unreal::UObject* target = resolve_destroy_target_obj(g_destroy_fn_cache.target_kind, pc, bmc, gbm, cbm);
    if (!is_valid_obj(target)) return false;
    if (g_destroy_fn_cache.parms_size == 0 || g_destroy_fn_cache.parms_size > 512) return false;

    alignas(32) uint8_t buf[512]{};
    safe_init_fn_params(g_destroy_fn_cache.fn, buf, g_destroy_fn_cache.parms_size);
    int32_t single_arr[1] = { piece_id };
    if (g_destroy_fn_cache.takes_id_array_param)
    {
        RawTArrayHeader hdr{ single_arr, 1, 1 };
        std::memcpy(buf + g_destroy_fn_cache.piece_id_off, &hdr, sizeof(hdr));
    }
    else
    {
        std::memcpy(buf + g_destroy_fn_cache.piece_id_off, &piece_id, sizeof(int32_t));
    }
    if (g_destroy_fn_cache.pc_obj_off >= 0 && is_valid_obj(pc))
    {
        std::memcpy(buf + g_destroy_fn_cache.pc_obj_off, &pc, sizeof(pc));
    }
    for (const auto& [bp, val] : g_destroy_fn_cache.bool_params)
    {
        if (!bp) continue;
        int32_t boff = bp->GetOffset_Internal();
        if (boff >= 0 && boff < (int32_t)g_destroy_fn_cache.parms_size)
        {
            bp->SetPropertyValue(buf + boff, val);
        }
    }
    bool ok = safe_process_event(target, g_destroy_fn_cache.fn, buf, &out_exc);
    // Avoid DestroyValue_InContainer trying to FMemory::Free our stack single_arr pointer!
    if (g_destroy_fn_cache.takes_id_array_param)
    {
        RawTArrayHeader empty_hdr{ nullptr, 0, 0 };
        std::memcpy(buf + g_destroy_fn_cache.piece_id_off, &empty_hdr, sizeof(empty_hdr));
    }
    safe_destroy_fn_params(g_destroy_fn_cache.fn, buf, g_destroy_fn_cache.parms_size);
    return ok;
}

bool destroy_building_actor_authoritative(RC::Unreal::UObject* pc, RC::Unreal::UObject* bmc, RC::Unreal::UObject* gbm, RC::Unreal::UObject* cbm, RC::Unreal::UObject* actor, unsigned long& out_exc)
{
    out_exc = 0;
    if (!g_destroy_fn_cache.valid || !g_destroy_fn_cache.takes_actor_param || !is_valid_obj(g_destroy_fn_cache.fn) || !is_valid_obj(actor)) return false;
    RC::Unreal::UObject* target = resolve_destroy_target_obj(g_destroy_fn_cache.target_kind, pc, bmc, gbm, cbm, actor);
    if (!is_valid_obj(target)) return false;
    if (g_destroy_fn_cache.parms_size > 512) return false;

    alignas(32) uint8_t buf[512]{};
    if (g_destroy_fn_cache.parms_size > 0)
    {
        safe_init_fn_params(g_destroy_fn_cache.fn, buf, g_destroy_fn_cache.parms_size);
        if (g_destroy_fn_cache.actor_param_off >= 0)
            std::memcpy(buf + g_destroy_fn_cache.actor_param_off, &actor, sizeof(actor));
        if (g_destroy_fn_cache.pc_obj_off >= 0 && is_valid_obj(pc))
            std::memcpy(buf + g_destroy_fn_cache.pc_obj_off, &pc, sizeof(pc));
        for (const auto& [bp, val] : g_destroy_fn_cache.bool_params)
        {
            if (!bp) continue;
            int32_t boff = bp->GetOffset_Internal();
            if (boff >= 0 && boff < (int32_t)g_destroy_fn_cache.parms_size)
                bp->SetPropertyValue(buf + boff, val);
        }
    }
    bool ok = safe_process_event(target, g_destroy_fn_cache.fn, g_destroy_fn_cache.parms_size > 0 ? (void*)buf : nullptr, &out_exc);
    if (g_destroy_fn_cache.parms_size > 0)
        safe_destroy_fn_params(g_destroy_fn_cache.fn, buf, g_destroy_fn_cache.parms_size);
    return ok;
}

// Safe filter for phantom runtime-spawned decorative StaticMeshActors:
// * NEVER touches native UE5 World Partition map geometry (named StaticMeshActor_UAID_* with Mobility == Static).
// * Matches any non-UAID runtime StaticMeshActor whose StaticMeshComponent is Movable (Mobility == 2)
//   OR has NoCollision (CollisionEnabled == 0 / actor collision disabled) — catching all bridge-spawned
//   decorative props from current AND previous sessions regardless of suffix format!
bool is_phantom_bridge_static_mesh_actor(RC::Unreal::UObject* actor)
{
    if (!is_valid_obj(actor)) return false;
    std::wstring name_w = actor->GetName();
    if (name_w.empty()) return false;
    std::string name_low = to_lower_ascii(wide_to_utf8(name_w));
    if (name_low.find("default__") != std::string::npos) return false;
    if (name_low.find("uaid") != std::string::npos) return false;
    if (name_low.rfind("staticmeshactor", 0) != 0) return false;

    RC::Unreal::UObject* smc = get_object_prop_safe(actor, L"StaticMeshComponent");
    if (!is_valid_obj(smc)) smc = call_obj_getter(actor, L"K2_GetRootComponent");
    if (!is_valid_obj(smc)) return false;

    uint8_t mobility = 0;
    if (void* mp = smc->GetValuePtrByPropertyNameInChain(L"Mobility"))
    {
        mobility = *static_cast<uint8_t*>(mp);
    }
    uint8_t coll = call_byte_getter(smc, L"GetCollisionEnabled", 255);
    bool actor_coll = call_bool_getter(actor, L"GetActorEnableCollision", true);

    bool is_movable = (mobility == 2);
    bool is_no_coll = (coll == 0 || !actor_coll);
    return is_movable || is_no_coll;
}

bool is_within_radius_3d(const Vec3& a, const Vec3& b, double radius_cm)
{
    if (radius_cm <= 0.0) return true;
    double dx = a.x - b.x;
    double dy = a.y - b.y;
    double dz = a.z - b.z;
    return (dx * dx + dy * dy + dz * dz) <= (radius_cm * radius_cm);
}

std::string gt_handle_clear_props(const std::string& body)
{
    ServerAuthorityState auth = gt_evaluate_current_authority();
    if (!auth.authorized)
    {
        return "{\"ok\":false,\"authority_denied\":true,\"need_pin\":" + std::string(auth.need_pin ? "true" : "false") +
               ",\"error\":" + json_escape(auth.reason) + "}";
    }

    double radius_cm = 5000.0; // Default 50m radius around player (<=0 means all loaded)
    if (!body.empty())
    {
        JsonVal req;
        JsonParser parser{ body, 0 };
        if (parser.parse_value(req) && req.type == JsonVal::Object)
        {
            if (req.get("radius_cm")) radius_cm = req.num("radius_cm", 5000.0);
        }
    }

    Vec3 ploc{};
    Rot3 prot{};
    bool has_ploc = false;
    if (auto* pc = get_local_player_controller())
    {
        if (auto* pawn = get_local_pawn(pc))
        {
            has_ploc = call_get_actor_loc_rot(pawn, ploc, prot);
        }
    }
    if (!has_ploc) radius_cm = 0.0; // Fallback if pawn loc unavailable

    std::unordered_set<RC::Unreal::UObject*> destroyed_ptrs;
    size_t props_deleted = 0;
    size_t world_items_deleted = 0;

    // 1. Destroy current-session tracked bridge-spawned decorative props/actors in range
    std::vector<RC::Unreal::UObject*> remaining;
    for (auto* a : g_spawned_extra_actors)
    {
        if (!is_valid_obj(a)) continue;
        Vec3 aloc{};
        Rot3 arot{};
        bool in_range = (radius_cm <= 0.0) || (!call_get_actor_loc_rot(a, aloc, arot)) || is_within_radius_3d(aloc, ploc, radius_cm);
        if (!in_range)
        {
            remaining.push_back(a);
            continue;
        }
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                destroyed_ptrs.insert(a);
                ++props_deleted;
                continue;
            }
        }
        remaining.push_back(a);
    }
    g_spawned_extra_actors = std::move(remaining);

    // 2. Also sweep phantom bridge-spawned StaticMeshActor decorations from PREVIOUS sessions in range!
    std::vector<RC::Unreal::UObject*> sm_actors;
    RC::Unreal::UObjectGlobals::FindAllOf(L"StaticMeshActor", sm_actors);
    for (auto* a : sm_actors)
    {
        if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
        if (!is_phantom_bridge_static_mesh_actor(a)) continue;
        Vec3 aloc{};
        Rot3 arot{};
        if (radius_cm > 0.0 && call_get_actor_loc_rot(a, aloc, arot) && !is_within_radius_3d(aloc, ploc, radius_cm))
            continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                destroyed_ptrs.insert(a);
                ++props_deleted;
            }
        }
    }

    // 3. Also sweep non-colliding / stuck phantom WorldItems (base class AWorldItem + BP_RuntimeSpawnedWorldItem_C) in range
    std::vector<RC::Unreal::UObject*> wi_actors;
    RC::Unreal::UObjectGlobals::FindAllOf(L"WorldItem", wi_actors);
    {
        std::vector<RC::Unreal::UObject*> bp_wi;
        RC::Unreal::UObjectGlobals::FindAllOf(L"BP_RuntimeSpawnedWorldItem_C", bp_wi);
        wi_actors.insert(wi_actors.end(), bp_wi.begin(), bp_wi.end());
    }
    for (auto* a : wi_actors)
    {
        if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
        std::wstring full = a->GetFullName();
        if (full.find(L"Default__") != std::wstring::npos) continue;
        Vec3 aloc{};
        Rot3 arot{};
        if (radius_cm > 0.0 && call_get_actor_loc_rot(a, aloc, arot) && !is_within_radius_3d(aloc, ploc, radius_cm))
            continue;
        bool is_phantom_wi = !call_bool_getter(a, L"GetActorEnableCollision", true);
        if (!is_phantom_wi)
        {
            if (auto* root = call_obj_getter(a, L"K2_GetRootComponent"))
            {
                if (call_byte_getter(root, L"GetCollisionEnabled", 255) == 0) is_phantom_wi = true;
            }
        }
        if (!is_phantom_wi) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                destroyed_ptrs.insert(a);
                ++world_items_deleted;
            }
        }
    }

    size_t deleted = props_deleted + world_items_deleted;
    std::string msg = "Cleared " + std::to_string(deleted) + " decorative prop(s) (" +
                      std::to_string(props_deleted) + " static props, " +
                      std::to_string(world_items_deleted) + " stuck world items)";
    log_info(utf8_to_wide(msg));

    BridgeStatus st;
    st.command = "clear_props";
    st.state = "complete";
    st.total = deleted;
    st.dispatched = deleted;
    st.message = msg;
    set_status(std::move(st));
    invalidate_health_cache();

    std::ostringstream os;
    os << "{\"ok\":true,\"deleted\":" << deleted
       << ",\"props_deleted\":" << props_deleted
       << ",\"world_items_deleted\":" << world_items_deleted
       << ",\"radius_cm\":" << fmt_num(radius_cm)
       << ",\"message\":" << json_escape(msg) << "}";
    return os.str();
}

std::string gt_handle_purge_area(const std::string& body)
{
    ServerAuthorityState auth = gt_evaluate_current_authority();
    if (!auth.authorized)
    {
        return "{\"ok\":false,\"authority_denied\":true,\"need_pin\":" + std::string(auth.need_pin ? "true" : "false") +
               ",\"error\":" + json_escape(auth.reason) + "}";
    }

    double radius_cm = 1500.0; // Default 15m radius
    bool include_buildings = true;
    bool include_decorations = true;
    bool include_ghosts = true;
    bool dry_run = false;

    if (!body.empty())
    {
        JsonVal req;
        JsonParser parser{ body, 0 };
        if (parser.parse_value(req) && req.type == JsonVal::Object)
        {
            if (req.get("radius_cm")) radius_cm = req.num("radius_cm", 1500.0);
            include_buildings = req.boolean("include_buildings", true);
            include_decorations = req.boolean("include_decorations", true);
            include_ghosts = req.boolean("include_ghosts", true);
            dry_run = req.boolean("dry_run", false);
        }
    }

    auto* pc = get_local_player_controller();
    auto* pawn = get_local_pawn(pc);
    Vec3 ploc{};
    Rot3 prot{};
    if (!is_valid_obj(pc) || !is_valid_obj(pawn) || !call_get_actor_loc_rot(pawn, ploc, prot))
    {
        return "{\"ok\":false,\"error\":\"Player is not in a world (live player position unavailable)\"}";
    }

    auto* bmc = get_build_mode_component(pc);
    auto* bic = get_build_interaction_component(pc);
    auto* gbm = get_global_building_manager();
    RC::Unreal::UObject* cbm = RC::Unreal::UObjectGlobals::FindFirstOf(L"CellBuildingManager");
    if (is_valid_obj(cbm) && cbm->GetFullName().find(L"Default__") != std::wstring::npos) cbm = nullptr;

    // 1. Collect instanced GlobalBuildingManager.BuildingPieces in range (separating solid vs ghosted, keeping XYZ!)
    std::vector<PurgePieceTarget> piece_ids_in_range;
    std::vector<PurgePieceTarget> ghost_piece_ids_in_range;
    if ((include_buildings || include_ghosts) && is_valid_obj(gbm) && ensure_building_map_reflected(gbm))
    {
        void* map_ptr = gbm->GetValuePtrByPropertyNameInChain(L"BuildingPieces");
        int32_t alloc_count = 0;
        seh_read_building_map_pods(map_ptr, &g_bm_layout, nullptr, 0, &alloc_count);
        if (alloc_count > 0 && alloc_count <= 200000)
        {
            std::vector<RawCapturedPod> pods((size_t)alloc_count);
            int32_t got = seh_read_building_map_pods(map_ptr, &g_bm_layout, pods.data(), alloc_count, nullptr);
            if (got > 0)
            {
                for (int32_t i = 0; i < got; ++i)
                {
                    Vec3 pos{ pods[(size_t)i].x, pods[(size_t)i].y, pods[(size_t)i].z };
                    if (!is_within_radius_3d(pos, ploc, radius_cm)) continue;
                    if (pods[(size_t)i].is_ghost != 0)
                    {
                        if (include_ghosts) ghost_piece_ids_in_range.push_back({ pods[(size_t)i].id, pos });
                    }
                    else if (include_buildings)
                    {
                        piece_ids_in_range.push_back({ pods[(size_t)i].id, pos });
                    }
                }
            }
        }
    }

    // 2. Collect BaseBuildingActor instances (ghosts vs solid actors) in range
    std::vector<RC::Unreal::UObject*> ghost_actors;
    std::vector<RC::Unreal::UObject*> solid_building_actors;
    RC::Unreal::UObject* sample_ba = nullptr;
    if (include_buildings || include_ghosts)
    {
        std::vector<RC::Unreal::UObject*> all_ba;
        RC::Unreal::UObjectGlobals::FindAllOf(L"BaseBuildingActor", all_ba);
        for (auto* a : all_ba)
        {
            if (!is_valid_obj(a)) continue;
            if (a->GetFullName().find(L"Default__") != std::wstring::npos) continue;
            if (!sample_ba) sample_ba = a;
            Vec3 aloc{};
            Rot3 arot{};
            if (!call_get_actor_loc_rot(a, aloc, arot)) continue;
            if (!is_within_radius_3d(aloc, ploc, radius_cm)) continue;

            bool is_ghost = false;
            if (auto* bp = a->GetValuePtrByPropertyNameInChain(L"bIsGhosted"))
                is_ghost = (*static_cast<uint8_t*>(bp) != 0);
            if (!is_ghost)
            {
                if (auto* pp = a->GetValuePtrByPropertyNameInChain(L"bIsPreview"))
                    is_ghost = (*static_cast<uint8_t*>(pp) != 0);
            }
            if (is_ghost)
            {
                if (include_ghosts) ghost_actors.push_back(a);
            }
            else if (include_buildings)
            {
                solid_building_actors.push_back(a);
            }
        }
    }

    if (include_buildings || include_ghosts)
    {
        ensure_build_interact_reflected(bic);
        ensure_destroy_fn_reflected(pc, bmc, gbm, sample_ba);
    }

    // 3. Collect decorative props (session-tracked + phantom runtime StaticMeshActors) & BP_RuntimeSpawnedWorldItem_C in range
    std::vector<RC::Unreal::UObject*> prop_actors;
    std::vector<RC::Unreal::UObject*> world_item_actors;
    if (include_decorations)
    {
        std::unordered_set<RC::Unreal::UObject*> seen_props;
        for (auto* a : g_spawned_extra_actors)
        {
            if (!is_valid_obj(a) || seen_props.count(a)) continue;
            Vec3 aloc{};
            Rot3 arot{};
            if (call_get_actor_loc_rot(a, aloc, arot) && !is_within_radius_3d(aloc, ploc, radius_cm))
                continue;
            seen_props.insert(a);
            prop_actors.push_back(a);
        }
        std::vector<RC::Unreal::UObject*> sm_actors;
        RC::Unreal::UObjectGlobals::FindAllOf(L"StaticMeshActor", sm_actors);
        for (auto* a : sm_actors)
        {
            if (!is_valid_obj(a) || seen_props.count(a)) continue;
            if (!is_phantom_bridge_static_mesh_actor(a)) continue;
            Vec3 aloc{};
            Rot3 arot{};
            if (!call_get_actor_loc_rot(a, aloc, arot)) continue;
            if (!is_within_radius_3d(aloc, ploc, radius_cm)) continue;
            seen_props.insert(a);
            prop_actors.push_back(a);
        }
        std::vector<RC::Unreal::UObject*> wi_actors;
        RC::Unreal::UObjectGlobals::FindAllOf(L"WorldItem", wi_actors);
        {
            std::vector<RC::Unreal::UObject*> bp_wi;
            RC::Unreal::UObjectGlobals::FindAllOf(L"BP_RuntimeSpawnedWorldItem_C", bp_wi);
            wi_actors.insert(wi_actors.end(), bp_wi.begin(), bp_wi.end());
        }
        std::unordered_set<RC::Unreal::UObject*> seen_wi;
        for (auto* a : wi_actors)
        {
            if (!is_valid_obj(a) || seen_props.count(a) || !seen_wi.insert(a).second) continue;
            if (a->GetFullName().find(L"Default__") != std::wstring::npos) continue;
            Vec3 aloc{};
            Rot3 arot{};
            if (!call_get_actor_loc_rot(a, aloc, arot)) continue;
            if (!is_within_radius_3d(aloc, ploc, radius_cm)) continue;
            world_item_actors.push_back(a);
        }
    }

    size_t buildings_count = piece_ids_in_range.size();
    size_t actors_count = solid_building_actors.size();
    size_t props_count = prop_actors.size();
    size_t world_items_count = world_item_actors.size();
    size_t ghosts_count = ghost_actors.size();
    size_t total_found = buildings_count + actors_count + props_count + world_items_count + ghosts_count;

    if (dry_run)
    {
        std::ostringstream msg;
        msg << "Found " << total_found << " target(s) within " << (int)std::round(radius_cm / 100.0) << "m ("
            << buildings_count << " building pcs, " << actors_count << " building actors, "
            << props_count << " phantom props, " << world_items_count << " world items, "
            << ghosts_count << " ghosts)";

        std::string active_sig = g_build_interact_fns.valid ? g_build_interact_fns.summary : g_destroy_fn_cache.summary;
        std::ostringstream os;
        os << "{\"ok\":true,\"dry_run\":true"
           << ",\"radius_cm\":" << fmt_num(radius_cm)
           << ",\"buildings_count\":" << buildings_count
           << ",\"actors_count\":" << actors_count
           << ",\"props_count\":" << props_count
           << ",\"world_items_count\":" << world_items_count
           << ",\"ghosts_count\":" << (ghosts_count + ghost_piece_ids_in_range.size())
           << ",\"total\":" << (total_found + ghost_piece_ids_in_range.size())
           << ",\"deleted\":0"
           << ",\"destroy_fn_sig\":" << json_escape(active_sig)
           << ",\"message\":" << json_escape(msg.str())
           << "}";
        return os.str();
    }

    // Execute purge!
    // For larger purges (> 12 targets), run progressively across EngineTick frames (<= 2.0ms per frame)
    // so purging hundreds of pieces NEVER freezes the game!
    std::vector<PurgePieceTarget> all_ids_to_destroy;
    if (include_buildings) all_ids_to_destroy.insert(all_ids_to_destroy.end(), piece_ids_in_range.begin(), piece_ids_in_range.end());
    if (include_ghosts) all_ids_to_destroy.insert(all_ids_to_destroy.end(), ghost_piece_ids_in_range.begin(), ghost_piece_ids_in_range.end());

    // Destroy top-down (highest Z first) so removing roofs/upper floors never triggers stability cascade glitches!
    std::sort(all_ids_to_destroy.begin(), all_ids_to_destroy.end(), [](const PurgePieceTarget& a, const PurgePieceTarget& b) {
        return a.loc.z > b.loc.z;
    });
    if (all_ids_to_destroy.size() > 2500) all_ids_to_destroy.resize(2500);

    if (include_ghosts && is_valid_obj(bmc))
    {
        call_void_noarg(bmc, L"Server_DestroyPreviewPiece");
    }

    const size_t total_exec_targets = prop_actors.size() + world_item_actors.size() + ghost_actors.size() +
                                      all_ids_to_destroy.size() + (include_buildings ? solid_building_actors.size() : 0);

    if (total_exec_targets > 12 && !g_active_job && !g_active_purge)
    {
        auto pjob = std::make_unique<ActivePurgeJob>();
        pjob->pc = pc;
        pjob->bmc = bmc;
        pjob->bic = bic;
        pjob->gbm = gbm;
        pjob->cbm = cbm;
        pjob->ploc = ploc;
        pjob->has_ue_auth = call_bool_getter(pc, L"HasAuthority", false);
        pjob->include_buildings = include_buildings;
        pjob->include_ghosts = include_ghosts;
        pjob->radius_cm = radius_cm;
        pjob->boosted_range = save_and_boost_bic_detection_range(bic, radius_cm + 20000.0, pjob->orig_detection_range);
        pjob->before_total = all_ids_to_destroy.empty() ? -1 : count_global_building_pieces();
        pjob->total_targets = total_exec_targets;
        pjob->prop_actors = std::move(prop_actors);
        pjob->world_item_actors = std::move(world_item_actors);
        pjob->ghost_actors = std::move(ghost_actors);
        pjob->piece_targets = std::move(all_ids_to_destroy);
        if (include_buildings) pjob->solid_actors = std::move(solid_building_actors);
        for (const auto& pt : piece_ids_in_range) pjob->managed_ids.insert(pt.id);
        for (const auto& gt : ghost_piece_ids_in_range) pjob->managed_ids.insert(gt.id);

        std::string start_msg = "Purging " + std::to_string(total_exec_targets) + " object(s) within " +
                                std::to_string((int)std::round(radius_cm / 100.0)) + "m (frame-budgeted)…";
        double est_eta = ((double)total_exec_targets / 6.0) * 0.035;

        BridgeStatus st;
        st.command = "purge_area";
        st.state = "purging";
        st.total = total_exec_targets;
        st.dispatched = 0;
        st.eta_seconds = est_eta;
        st.message = start_msg;
        set_status(std::move(st));

        g_active_purge = std::move(pjob);
        g_next_job_tick_ms.store(0, std::memory_order_release);
        g_has_pending_work.store(true, std::memory_order_release);
        invalidate_health_cache();

        std::string active_sig = g_build_interact_fns.valid ? g_build_interact_fns.summary : g_destroy_fn_cache.summary;
        std::ostringstream os;
        os << "{\"ok\":true,\"dry_run\":false,\"async\":true,\"state\":\"purging\""
           << ",\"radius_cm\":" << fmt_num(radius_cm)
           << ",\"buildings_count\":" << buildings_count
           << ",\"actors_count\":" << actors_count
           << ",\"props_count\":" << props_count
           << ",\"world_items_count\":" << world_items_count
           << ",\"ghosts_count\":" << (ghosts_count + ghost_piece_ids_in_range.size())
           << ",\"total\":" << total_exec_targets
           << ",\"deleted\":0"
           << ",\"eta_seconds\":" << fmt_num(est_eta)
           << ",\"destroy_fn_sig\":" << json_escape(active_sig)
           << ",\"message\":" << json_escape(start_msg)
           << "}";
        return os.str();
    }

    size_t buildings_deleted = 0;
    size_t actors_deleted = 0;
    size_t props_deleted = 0;
    size_t world_items_deleted = 0;
    size_t ghosts_deleted = 0;
    std::unordered_set<RC::Unreal::UObject*> destroyed_ptrs;

    // A. Destroy phantom decorative props first (guaranteed instant & safe)
    for (auto* a : prop_actors)
    {
        if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                destroyed_ptrs.insert(a);
                ++props_deleted;
            }
        }
    }
    if (!g_spawned_extra_actors.empty())
    {
        std::vector<RC::Unreal::UObject*> kept;
        for (auto* a : g_spawned_extra_actors)
        {
            if (is_valid_obj(a) && !destroyed_ptrs.count(a)) kept.push_back(a);
        }
        g_spawned_extra_actors = std::move(kept);
    }

    // B. Destroy world items in range
    for (auto* a : world_item_actors)
    {
        if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                destroyed_ptrs.insert(a);
                ++world_items_deleted;
            }
        }
    }

    // Temporarily boost UBuildInteractionComponent::DetectionRange during sync purge too!
    double orig_sync_range = -1.0;
    bool boosted_sync_range = save_and_boost_bic_detection_range(bic, radius_cm + 20000.0, orig_sync_range);
    bool has_ue_auth = call_bool_getter(pc, L"HasAuthority", false);

    // C. Destroy ghost building actors in range
    for (auto* a : ghost_actors)
    {
        if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
        bool did = false;
        if ((is_valid_obj(bic) && g_build_interact_fns.valid) || (has_ue_auth && is_valid_obj(gbm)))
        {
            unsigned long exc = 0;
            if (destroy_actor_via_build_interaction(bic, gbm, has_ue_auth, a, ploc, exc)) did = true;
        }
        if (is_valid_obj(a))
        {
            if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
            {
                if (safe_process_event(a, fn, nullptr)) did = true;
            }
        }
        if (did)
        {
            destroyed_ptrs.insert(a);
            ++ghosts_deleted;
        }
    }

    // D. Destroy instanced player building pieces (& instanced ghosts)
    if (!all_ids_to_destroy.empty())
    {
        int32_t before_total = count_global_building_pieces();
        size_t calls_confirmed = 0;
        bool can_use_interact_or_native =
            (is_valid_obj(bic) && g_build_interact_fns.valid && is_valid_obj(g_build_interact_fns.fn_interact)) ||
            (has_ue_auth && is_valid_obj(gbm) && ensure_gbm_remove_piece_resolved(gbm));

        if (can_use_interact_or_native)
        {
            for (const auto& pt : all_ids_to_destroy)
            {
                unsigned long exc = 0;
                bool confirmed = false;
                destroy_piece_via_build_interaction(bic, gbm, has_ue_auth, pt.id, pt.loc, ploc, exc, &confirmed);
                if (exc != 0)
                {
                    log_info(L"Purge building piece aborted early after SEH exception");
                    break;
                }
                if (confirmed) ++calls_confirmed;
            }
        }
        else if (g_destroy_fn_cache.valid && !g_destroy_fn_cache.takes_actor_param)
        {
            for (const auto& pt : all_ids_to_destroy)
            {
                unsigned long exc = 0;
                if (destroy_instanced_piece_by_id(pc, bmc, gbm, cbm, pt.id, exc))
                {
                    ++calls_confirmed;
                }
                else if (exc != 0)
                {
                    log_info(L"Purge building piece aborted early after SEH exception");
                    break;
                }
            }
        }

        int32_t after_total = count_global_building_pieces();
        if (before_total >= 0 && after_total >= 0)
        {
            // Never report false deletions when before_total == after_total!
            buildings_deleted = (before_total > after_total) ? (size_t)(before_total - after_total) : 0;
            if (buildings_deleted < all_ids_to_destroy.size())
            {
                log_info(L"Purge summary: targeted=" + std::to_wstring(all_ids_to_destroy.size()) +
                         L" actuallyRemoved=" + std::to_wstring(buildings_deleted) +
                         L" (before=" + std::to_wstring(before_total) + L", after=" + std::to_wstring(after_total) +
                         L", nativeRemove=" + (g_gbm_remove_cache.valid ? L"yes" : L"no") + L")");
            }
        }
        else
        {
            buildings_deleted = calls_confirmed;
        }
    }

    // E. Destroy any remaining solid BaseBuildingActors
    if (include_buildings && !solid_building_actors.empty())
    {
        std::unordered_set<int32_t> managed_ids;
        for (const auto& pt : piece_ids_in_range) managed_ids.insert(pt.id);
        for (const auto& gt : ghost_piece_ids_in_range) managed_ids.insert(gt.id);

        for (auto* a : solid_building_actors)
        {
            if (!is_valid_obj(a) || destroyed_ptrs.count(a)) continue;
            bool did = false;

            if ((is_valid_obj(bic) && g_build_interact_fns.valid) || (has_ue_auth && is_valid_obj(gbm)))
            {
                unsigned long exc = 0;
                if (destroy_actor_via_build_interaction(bic, gbm, has_ue_auth, a, ploc, exc)) did = true;
                else if (exc != 0) break;
            }
            else if (g_destroy_fn_cache.valid && g_destroy_fn_cache.takes_actor_param)
            {
                unsigned long exc = 0;
                if (destroy_building_actor_authoritative(pc, bmc, gbm, cbm, a, exc)) did = true;
                else if (exc != 0) break;
            }

            if (has_ue_auth && is_valid_obj(a))
            {
                if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
                {
                    if (safe_process_event(a, fn, nullptr)) did = true;
                }
            }

            if (did)
            {
                destroyed_ptrs.insert(a);
                ++actors_deleted;
            }
        }
    }

    restore_bic_detection_range(bic, boosted_sync_range, orig_sync_range);

    invalidate_health_cache();

    size_t total_deleted = buildings_deleted + actors_deleted + props_deleted + world_items_deleted + ghosts_deleted;
    std::ostringstream msg;
    msg << "Purged " << total_deleted << " object(s) within " << (int)std::round(radius_cm / 100.0) << "m";
    std::vector<std::string> parts;
    if (buildings_deleted > 0) parts.push_back(std::to_string(buildings_deleted) + " building pcs");
    if (actors_deleted > 0) parts.push_back(std::to_string(actors_deleted) + " building actors");
    if (props_deleted > 0) parts.push_back(std::to_string(props_deleted) + " phantom props");
    if (world_items_deleted > 0) parts.push_back(std::to_string(world_items_deleted) + " world items");
    if (ghosts_deleted > 0) parts.push_back(std::to_string(ghosts_deleted) + " ghosts");
    if (!parts.empty())
    {
        msg << " (";
        for (size_t i = 0; i < parts.size(); ++i)
        {
            if (i) msg << ", ";
            msg << parts[i];
        }
        msg << ")";
    }
    if (include_buildings && buildings_count > 0 && !g_build_interact_fns.valid && !g_destroy_fn_cache.valid)
    {
        msg << " [instanced piece destroy fn not matched — see bridge log]";
    }

    log_info(utf8_to_wide(msg.str()));

    BridgeStatus st;
    st.command = "purge_area";
    st.state = "complete";
    st.total = total_found;
    st.dispatched = total_deleted;
    st.message = msg.str();
    set_status(std::move(st));

    std::string active_sig = g_build_interact_fns.valid ? g_build_interact_fns.summary : g_destroy_fn_cache.summary;
    std::ostringstream os;
    os << "{\"ok\":true,\"dry_run\":false"
       << ",\"radius_cm\":" << fmt_num(radius_cm)
       << ",\"buildings_count\":" << buildings_count
       << ",\"actors_count\":" << actors_count
       << ",\"props_count\":" << props_count
       << ",\"world_items_count\":" << world_items_count
       << ",\"ghosts_count\":" << (ghosts_count + ghost_piece_ids_in_range.size())
       << ",\"buildings_deleted\":" << buildings_deleted
       << ",\"actors_deleted\":" << actors_deleted
       << ",\"props_deleted\":" << props_deleted
       << ",\"world_items_deleted\":" << world_items_deleted
       << ",\"ghosts_deleted\":" << ghosts_deleted
       << ",\"total\":" << (total_found + ghost_piece_ids_in_range.size())
       << ",\"deleted\":" << total_deleted
       << ",\"destroy_fn_sig\":" << json_escape(active_sig)
       << ",\"message\":" << json_escape(msg.str())
       << "}";
    return os.str();
}

std::string gt_handle_debug_purge()
{
    auto* pc = get_local_player_controller();
    auto* pawn = get_local_pawn(pc);
    auto* bmc = get_build_mode_component(pc);
    auto* bic = get_build_interaction_component(pc);
    auto* gbm = get_global_building_manager();
    Vec3 ploc{};
    Rot3 prot{};
    bool has_ploc = call_get_actor_loc_rot(pawn, ploc, prot);

    RC::Unreal::UObject* sample_ba = nullptr;
    std::vector<RC::Unreal::UObject*> all_ba;
    RC::Unreal::UObjectGlobals::FindAllOf(L"BaseBuildingActor", all_ba);
    for (auto* a : all_ba)
    {
        if (is_valid_obj(a) && a->GetFullName().find(L"Default__") == std::wstring::npos) { sample_ba = a; break; }
    }

    // Force fresh reflection snapshot
    clear_destroy_fn_cache();
    ensure_build_interact_reflected(bic);
    ensure_destroy_fn_reflected(pc, bmc, gbm, sample_ba);
    ensure_gbm_remove_piece_resolved(gbm);

    // Inspect all StaticMeshActors & WorldItems within 25m of player so we can see exact properties of phantom props!
    std::vector<std::string> nearby_sm;
    std::vector<std::string> nearby_actors_summary;
    if (has_ploc)
    {
        std::vector<RC::Unreal::UObject*> sm_all;
        RC::Unreal::UObjectGlobals::FindAllOf(L"StaticMeshActor", sm_all);
        for (auto* a : sm_all)
        {
            if (!is_valid_obj(a) || nearby_sm.size() >= 30) continue;
            Vec3 aloc{}; Rot3 arot{};
            if (!call_get_actor_loc_rot(a, aloc, arot)) continue;
            if (!is_within_radius_3d(aloc, ploc, 2500.0)) continue;
            std::string nm = wide_to_utf8(a->GetName());
            if (to_lower_ascii(nm).find("uaid") != std::string::npos) continue;
            RC::Unreal::UObject* smc = get_object_prop_safe(a, L"StaticMeshComponent");
            if (!is_valid_obj(smc)) smc = call_obj_getter(a, L"K2_GetRootComponent");
            int mob = -1, col = -1;
            std::string mesh_nm;
            if (is_valid_obj(smc))
            {
                if (void* mp = smc->GetValuePtrByPropertyNameInChain(L"Mobility")) mob = *static_cast<uint8_t*>(mp);
                col = call_byte_getter(smc, L"GetCollisionEnabled", 255);
                if (auto* sm_obj = get_object_prop_safe(smc, L"StaticMesh")) mesh_nm = wide_to_utf8(sm_obj->GetName());
            }
            nearby_sm.push_back(nm + " [mob=" + std::to_string(mob) + ",col=" + std::to_string(col) +
                                (mesh_nm.empty() ? "" : (",mesh=" + mesh_nm)) + "]");
        }

        std::unordered_map<std::string, int> cls_counts;
        std::vector<RC::Unreal::UObject*> all_actors;
        RC::Unreal::UObjectGlobals::FindAllOf(L"Actor", all_actors);
        for (auto* a : all_actors)
        {
            if (!is_valid_obj(a)) continue;
            Vec3 aloc{}; Rot3 arot{};
            if (!call_get_actor_loc_rot(a, aloc, arot)) continue;
            if (!is_within_radius_3d(aloc, ploc, 2000.0)) continue;
            std::string cname = a->GetClassPrivate() ? wide_to_utf8(a->GetClassPrivate()->GetName()) : "Unknown";
            if (cname == "StaticMeshActor")
            {
                std::string anm = to_lower_ascii(wide_to_utf8(a->GetName()));
                if (anm.find("uaid") != std::string::npos) cname = "StaticMeshActor(Map-UAID)";
                else cname = "StaticMeshActor(Non-UAID)";
            }
            cls_counts[cname] += 1;
        }
        std::vector<std::pair<std::string, int>> sorted_cls(cls_counts.begin(), cls_counts.end());
        std::sort(sorted_cls.begin(), sorted_cls.end(), [](const auto& a, const auto& b) { return a.second > b.second; });
        for (size_t i = 0; i < std::min<size_t>(sorted_cls.size(), 30); ++i)
        {
            nearby_actors_summary.push_back(sorted_cls[i].first + " x" + std::to_string(sorted_cls[i].second));
        }
    }

    double bic_det_range = read_bic_detection_range(bic);
    std::ostringstream os;
    os << "{\"ok\":true"
       << ",\"has_bic\":" << (is_valid_obj(bic) ? "true" : "false")
       << ",\"bic_detection_range\":" << fmt_num(bic_det_range)
       << ",\"gbm_native_remove_valid\":" << (g_gbm_remove_cache.valid ? "true" : "false")
       << ",\"gbm_native_remove_sig\":" << json_escape(g_gbm_remove_cache.summary)
       << ",\"build_interact_valid\":" << (g_build_interact_fns.valid ? "true" : "false")
       << ",\"build_interact_sig\":" << json_escape(g_build_interact_fns.summary)
       << ",\"selected_destroy_fn\":" << json_escape(g_build_interact_fns.valid ? g_build_interact_fns.summary : g_destroy_fn_cache.summary)
       << ",\"takes_actor_param\":" << (g_destroy_fn_cache.takes_actor_param ? "true" : "false")
       << ",\"takes_id_array_param\":" << (g_destroy_fn_cache.takes_id_array_param ? "true" : "false")
       << ",\"candidates\":[";
    for (size_t i = 0; i < g_destroy_fn_cache.candidate_sigs.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(g_destroy_fn_cache.candidate_sigs[i]);
    }
    os << "],\"nearby_non_uaid_static_meshes\":[";
    for (size_t i = 0; i < nearby_sm.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(nearby_sm[i]);
    }
    os << "],\"nearby_actor_classes_20m\":[";
    for (size_t i = 0; i < nearby_actors_summary.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(nearby_actors_summary[i]);
    }
    os << "]}";
    return os.str();
}

std::string gt_handle_delete_ghosts()
{
    ServerAuthorityState auth = gt_evaluate_current_authority();
    if (!auth.authorized)
    {
        return "{\"ok\":false,\"authority_denied\":true,\"need_pin\":" + std::string(auth.need_pin ? "true" : "false") +
               ",\"error\":" + json_escape(auth.reason) + "}";
    }
    std::vector<RC::Unreal::UObject*> actors;
    RC::Unreal::UObjectGlobals::FindAllOf(L"BaseBuildingActor", actors);
    size_t deleted = 0;
    for (auto* a : actors)
    {
        if (!is_valid_obj(a)) continue;
        bool is_ghost = false;
        if (auto* bp = a->GetValuePtrByPropertyNameInChain(L"bIsGhosted"))
            is_ghost = (*static_cast<uint8_t*>(bp) != 0);
        if (!is_ghost) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr)) ++deleted;
        }
    }
    BridgeStatus st;
    st.command = "delete_ghosts";
    st.state = "complete";
    st.total = deleted;
    st.dispatched = deleted;
    st.message = "Removed " + std::to_string(deleted) + " ghost piece(s)";
    set_status(std::move(st));
    invalidate_health_cache();
    return "{\"ok\":true,\"deleted\":" + std::to_string(deleted) + "}";
}

void finish_active_purge(const std::string& state, const std::string& override_msg)
{
    if (!g_active_purge) return;
    auto pj = std::move(g_active_purge);
    restore_bic_detection_range(pj->bic, pj->boosted_range, pj->orig_detection_range);

    if (!g_spawned_extra_actors.empty())
    {
        std::vector<RC::Unreal::UObject*> kept;
        for (auto* a : g_spawned_extra_actors)
        {
            if (is_valid_obj(a) && !pj->destroyed_ptrs.count(a)) kept.push_back(a);
        }
        g_spawned_extra_actors = std::move(kept);
    }

    size_t buildings_deleted = pj->piece_calls_ok;
    if (pj->before_total >= 0)
    {
        int32_t after_total = count_global_building_pieces();
        if (after_total >= 0)
        {
            buildings_deleted = (pj->before_total > after_total) ? (size_t)(pj->before_total - after_total) : 0;
        }
    }
    size_t total_deleted = buildings_deleted + pj->actors_deleted + pj->props_deleted +
                           pj->world_items_deleted + pj->ghosts_deleted;

    std::string final_msg = override_msg;
    if (final_msg.empty())
    {
        std::ostringstream msg;
        msg << "Purged " << total_deleted << " object(s) within " << (int)std::round(pj->radius_cm / 100.0) << "m";
        std::vector<std::string> parts;
        if (buildings_deleted > 0) parts.push_back(std::to_string(buildings_deleted) + " building pcs");
        if (pj->actors_deleted > 0) parts.push_back(std::to_string(pj->actors_deleted) + " building actors");
        if (pj->props_deleted > 0) parts.push_back(std::to_string(pj->props_deleted) + " phantom props");
        if (pj->world_items_deleted > 0) parts.push_back(std::to_string(pj->world_items_deleted) + " world items");
        if (pj->ghosts_deleted > 0) parts.push_back(std::to_string(pj->ghosts_deleted) + " ghosts");
        if (!parts.empty())
        {
            msg << " (";
            for (size_t i = 0; i < parts.size(); ++i) { if (i) msg << ", "; msg << parts[i]; }
            msg << ")";
        }
        final_msg = msg.str();
    }

    log_info(utf8_to_wide(final_msg));

    BridgeStatus st;
    st.command = "purge_area";
    st.state = state;
    st.total = pj->total_targets;
    st.dispatched = total_deleted;
    st.eta_seconds = 0.0;
    st.message = final_msg;
    set_status(std::move(st));
    invalidate_health_cache();
}

void step_active_purge_on_game_thread()
{
    if (!g_active_purge) return;
    int64_t now_ms = steady_now_ms();
    if (g_active_purge->last_step_ms != 0 && (now_ms - g_active_purge->last_step_ms) < 35)
    {
        return;
    }
    g_active_purge->last_step_ms = now_ms;

    auto& pj = *g_active_purge;
    if (!is_valid_obj(pj.pc))
    {
        finish_active_purge("failed", "Purge stopped — PlayerController became invalid");
        return;
    }

    const auto step_start = std::chrono::steady_clock::now();
    constexpr int64_t BUDGET_US = 2000; // Strict <= 2.0ms per EngineTick frame!
    int ops = 0;
    constexpr int MAX_OPS_PER_TICK = 8;

    auto over_budget = [&]() -> bool {
        if (ops >= MAX_OPS_PER_TICK) return true;
        if (ops == 0) return false;
        auto spent = std::chrono::duration_cast<std::chrono::microseconds>(
                         std::chrono::steady_clock::now() - step_start)
                         .count();
        return spent >= BUDGET_US;
    };

    // A. Phantom decorative props
    while (!over_budget() && pj.prop_idx < pj.prop_actors.size())
    {
        auto* a = pj.prop_actors[pj.prop_idx++];
        if (!is_valid_obj(a) || pj.destroyed_ptrs.count(a)) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                pj.destroyed_ptrs.insert(a);
                ++pj.props_deleted;
                ++ops;
            }
        }
    }

    // B. World items
    while (!over_budget() && pj.prop_idx >= pj.prop_actors.size() && pj.wi_idx < pj.world_item_actors.size())
    {
        auto* a = pj.world_item_actors[pj.wi_idx++];
        if (!is_valid_obj(a) || pj.destroyed_ptrs.count(a)) continue;
        if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
        {
            if (safe_process_event(a, fn, nullptr))
            {
                pj.destroyed_ptrs.insert(a);
                ++pj.world_items_deleted;
                ++ops;
            }
        }
    }

    // C. Ghost actors
    while (!over_budget() && pj.wi_idx >= pj.world_item_actors.size() && pj.ghost_idx < pj.ghost_actors.size())
    {
        auto* a = pj.ghost_actors[pj.ghost_idx++];
        if (!is_valid_obj(a) || pj.destroyed_ptrs.count(a)) continue;
        bool did = false;
        if ((is_valid_obj(pj.bic) && g_build_interact_fns.valid) || (pj.has_ue_auth && is_valid_obj(pj.gbm)))
        {
            unsigned long exc = 0;
            if (destroy_actor_via_build_interaction(pj.bic, pj.gbm, pj.has_ue_auth, a, pj.ploc, exc)) did = true;
        }
        if (is_valid_obj(a))
        {
            if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
            {
                if (safe_process_event(a, fn, nullptr)) did = true;
            }
        }
        if (did)
        {
            pj.destroyed_ptrs.insert(a);
            ++pj.ghosts_deleted;
            ++ops;
        }
    }

    // D. Instanced building pieces (top-down, verified with automatic native GBM::RemoveBuildingPiece fallback & retry!)
    while (!over_budget() && pj.ghost_idx >= pj.ghost_actors.size() && pj.piece_idx < pj.piece_targets.size())
    {
        const auto& pt = pj.piece_targets[pj.piece_idx++];
        unsigned long exc = 0;
        bool confirmed = false;
        bool can_use_interact_or_native =
            (is_valid_obj(pj.bic) && g_build_interact_fns.valid && is_valid_obj(g_build_interact_fns.fn_interact)) ||
            (pj.has_ue_auth && is_valid_obj(pj.gbm) && ensure_gbm_remove_piece_resolved(pj.gbm));
        if (can_use_interact_or_native)
        {
            destroy_piece_via_build_interaction(pj.bic, pj.gbm, pj.has_ue_auth, pt.id, pt.loc, pj.ploc, exc, &confirmed);
        }
        else if (g_destroy_fn_cache.valid && !g_destroy_fn_cache.takes_actor_param)
        {
            confirmed = destroy_instanced_piece_by_id(pj.pc, pj.bmc, pj.gbm, pj.cbm, pt.id, exc);
        }
        if (exc != 0)
        {
            pj.aborted_on_exc = true;
            pj.piece_idx = pj.piece_targets.size();
            break;
        }
        if (confirmed)
        {
            ++pj.piece_calls_ok;
            ++ops;
        }
        else
        {
            if (pj.retry_pass == 0) pj.retry_piece_targets.push_back(pt);
            ++ops;
        }
    }

    // E. Solid BaseBuildingActors
    while (!over_budget() && pj.piece_idx >= pj.piece_targets.size() && pj.solid_idx < pj.solid_actors.size())
    {
        auto* a = pj.solid_actors[pj.solid_idx++];
        if (!is_valid_obj(a) || pj.destroyed_ptrs.count(a)) continue;
        bool did = false;
        if ((is_valid_obj(pj.bic) && g_build_interact_fns.valid) || (pj.has_ue_auth && is_valid_obj(pj.gbm)))
        {
            unsigned long exc = 0;
            if (destroy_actor_via_build_interaction(pj.bic, pj.gbm, pj.has_ue_auth, a, pj.ploc, exc)) did = true;
            else if (exc != 0) { pj.solid_idx = pj.solid_actors.size(); break; }
        }
        else if (g_destroy_fn_cache.valid && g_destroy_fn_cache.takes_actor_param)
        {
            unsigned long exc = 0;
            if (destroy_building_actor_authoritative(pj.pc, pj.bmc, pj.gbm, pj.cbm, a, exc)) did = true;
            else if (exc != 0) { pj.solid_idx = pj.solid_actors.size(); break; }
        }
        if (pj.has_ue_auth && is_valid_obj(a))
        {
            if (auto* fn = a->GetFunctionByNameInChain(L"K2_DestroyActor"))
            {
                if (safe_process_event(a, fn, nullptr)) did = true;
            }
        }
        if (did)
        {
            pj.destroyed_ptrs.insert(a);
            ++pj.actors_deleted;
            ++ops;
        }
    }

    bool done = (pj.prop_idx >= pj.prop_actors.size() &&
                 pj.wi_idx >= pj.world_item_actors.size() &&
                 pj.ghost_idx >= pj.ghost_actors.size() &&
                 pj.piece_idx >= pj.piece_targets.size() &&
                 pj.solid_idx >= pj.solid_actors.size());
    if (done && !pj.retry_piece_targets.empty() && pj.retry_pass < 1 && !pj.aborted_on_exc)
    {
        pj.retry_pass += 1;
        pj.piece_targets = std::move(pj.retry_piece_targets);
        pj.retry_piece_targets.clear();
        pj.piece_idx = 0;
        g_next_job_tick_ms.store(steady_now_ms() + 140, std::memory_order_release);
        return;
    }
    if (done)
    {
        finish_active_purge("complete");
        return;
    }

    size_t processed = pj.prop_idx + pj.wi_idx + pj.ghost_idx + pj.piece_idx + pj.solid_idx;
    size_t rem = (pj.total_targets > processed) ? (pj.total_targets - processed) : 0;
    BridgeStatus st;
    st.command = "purge_area";
    st.state = "purging";
    st.total = pj.total_targets;
    st.dispatched = pj.props_deleted + pj.world_items_deleted + pj.ghosts_deleted + pj.piece_calls_ok + pj.actors_deleted;
    st.eta_seconds = ((double)rem / 6.0) * 0.035;
    st.message = "Purging area (" + std::to_string(processed) + " / " + std::to_string(pj.total_targets) + ")…";
    set_status(std::move(st));
    g_next_job_tick_ms.store(steady_now_ms() + 35, std::memory_order_release);
}

std::string gt_handle_cancel()
{
    if (g_active_job)
    {
        finish_active_job("cancelled", "Cancelled by user");
    }
    else if (g_active_purge)
    {
        finish_active_purge("cancelled", "Purge cancelled by user");
    }
    else
    {
        BridgeStatus st;
        st.command = "cancel";
        st.state = "idle";
        st.message = "No active delivery";
        set_status(std::move(st));
    }
    invalidate_health_cache();
    return "{\"ok\":true}";
}

// ----------------------------------------------------------------------------
// Blocking Winsock2 HTTP Server Thread (0.0% CPU while idle, Exit-Safe!)
// + Companion API Discovery, Loopback Client, Settings Menu sm.ask/sm.status
//   Zero-Polling Watcher & C ABI Exports
// ----------------------------------------------------------------------------
std::atomic<SOCKET> g_listen_sock{ INVALID_SOCKET };
HANDLE g_http_thread = nullptr;
HANDLE g_sm_thread = nullptr;
HANDLE g_sm_stop_event = nullptr;

std::wstring get_mod_dir_w()
{
    HMODULE hmod = nullptr;
    if (!GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&get_mod_dir_w),
            &hmod) ||
        !hmod)
    {
        return {};
    }
    wchar_t path_buf[MAX_PATH * 2]{};
    DWORD n = GetModuleFileNameW(hmod, path_buf, (DWORD)(sizeof(path_buf) / sizeof(wchar_t) - 1));
    if (n == 0) return {};
    std::wstring dll_path(path_buf, n);
    // dlls/main.dll -> parent -> parent = RSDWBuilderBridge mod root
    size_t slash1 = dll_path.find_last_of(L"\\/");
    if (slash1 == std::wstring::npos) return {};
    std::wstring dlls_dir = dll_path.substr(0, slash1);
    size_t slash2 = dlls_dir.find_last_of(L"\\/");
    if (slash2 == std::wstring::npos) return dlls_dir;
    return dlls_dir.substr(0, slash2);
}

bool read_file_utf8(const std::wstring& path, std::string& out)
{
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER sz{};
    if (!GetFileSizeEx(h, &sz) || sz.QuadPart < 0 || sz.QuadPart > 24 * 1024 * 1024)
    {
        CloseHandle(h);
        return false;
    }
    out.resize((size_t)sz.QuadPart);
    DWORD rd = 0;
    bool ok = (sz.QuadPart == 0) || (ReadFile(h, out.data(), (DWORD)sz.QuadPart, &rd, nullptr) && rd == (DWORD)sz.QuadPart);
    CloseHandle(h);
    return ok;
}

bool write_file_utf8_atomic(const std::wstring& path, const std::string& content)
{
    std::wstring tmp = path + L".tmp";
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD wr = 0;
    bool ok = content.empty() || (WriteFile(h, content.data(), (DWORD)content.size(), &wr, nullptr) && wr == (DWORD)content.size());
    CloseHandle(h);
    if (!ok)
    {
        DeleteFileW(tmp.c_str());
        return false;
    }
    return MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0;
}

bool discover_companion_api(uint16_t& out_port, std::string& out_base_url)
{
    out_port = COMPANION_DEFAULT_PORT;
    out_base_url = "http://127.0.0.1:" + std::to_string(COMPANION_DEFAULT_PORT) + "/api/companion/v1";

    std::vector<std::wstring> base_dirs;
    wchar_t buf[MAX_PATH * 2]{};
    DWORD n = GetEnvironmentVariableW(L"APPDATA", buf, (DWORD)(sizeof(buf) / sizeof(wchar_t) - 1));
    if (n > 0) base_dirs.emplace_back(buf, n);
    // WinGDK MSIX containers can virtualize %APPDATA%; also check real %USERPROFILE%\AppData\Roaming
    DWORD nu = GetEnvironmentVariableW(L"USERPROFILE", buf, (DWORD)(sizeof(buf) / sizeof(wchar_t) - 1));
    if (nu > 0)
    {
        std::wstring real_roaming = std::wstring(buf, nu) + L"\\AppData\\Roaming";
        if (base_dirs.empty() || base_dirs[0] != real_roaming) base_dirs.push_back(real_roaming);
    }

    for (const auto& base : base_dirs)
    {
        for (const wchar_t* fname : { L"\\RSDWBaseBuilder\\companion-api.json", L"\\RSDWBaseBuilder\\bridge.json" })
        {
            std::string raw;
            if (!read_file_utf8(base + fname, raw)) continue;
            JsonVal root;
            if (!parse_json(raw, root) || root.type != JsonVal::Object) continue;
            int p = (int)root.num("port", 0);
            if (p > 0 && p <= 65535)
            {
                out_port = (uint16_t)p;
                out_base_url = "http://127.0.0.1:" + std::to_string(out_port) + "/api/companion/v1";
                return true;
            }
        }
    }
    return false;
}

std::string decode_chunked_body(const std::string& raw)
{
    std::string out;
    out.reserve(raw.size());
    size_t pos = 0;
    while (pos < raw.size())
    {
        size_t line_end = raw.find("\r\n", pos);
        if (line_end == std::string::npos) break;
        std::string size_str = raw.substr(pos, line_end - pos);
        size_t semi = size_str.find(';');
        if (semi != std::string::npos) size_str = size_str.substr(0, semi);
        char* endp = nullptr;
        unsigned long long chunk_len = std::strtoull(size_str.c_str(), &endp, 16);
        if (endp == size_str.c_str()) return raw;
        pos = line_end + 2;
        if (chunk_len == 0) break;
        if (pos + (size_t)chunk_len > raw.size())
        {
            out.append(raw, pos, raw.size() - pos);
            break;
        }
        out.append(raw, pos, (size_t)chunk_len);
        pos += (size_t)chunk_len;
        if (pos + 2 <= raw.size() && raw[pos] == '\r' && raw[pos + 1] == '\n') pos += 2;
    }
    return out;
}

bool loopback_http_request_raw(uint16_t port, const std::string& method, const std::string& path, const std::string& body, int& out_status, std::string& out_content_type, std::string& out_body, int timeout_ms = 2500)
{
    out_status = 0;
    out_content_type = "application/json; charset=utf-8";
    out_body.clear();
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return false;
    DWORD tv = (DWORD)timeout_ms;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char*)&tv, sizeof(tv));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char*)&tv, sizeof(tv));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    if (connect(s, (sockaddr*)&addr, sizeof(addr)) != 0)
    {
        closesocket(s);
        return false;
    }

    std::ostringstream req;
    req << method << " " << path << " HTTP/1.1\r\n"
        << "Host: 127.0.0.1:" << port << "\r\n"
        << "Accept: */*\r\n"
        << "Connection: close\r\n";
    if (!body.empty() || method == "POST")
    {
        req << "Content-Type: application/json\r\n"
            << "Content-Length: " << body.size() << "\r\n";
    }
    req << "\r\n" << body;
    std::string req_str = req.str();
    size_t sent = 0;
    while (sent < req_str.size())
    {
        int n = send(s, req_str.data() + sent, (int)(req_str.size() - sent), 0);
        if (n <= 0) { closesocket(s); return false; }
        sent += (size_t)n;
    }

    std::string resp;
    char buf[8192];
    for (;;)
    {
        int n = recv(s, buf, sizeof(buf), 0);
        if (n <= 0) break;
        resp.append(buf, n);
        if (resp.size() > 16 * 1024 * 1024) break;
    }
    closesocket(s);

    size_t hdr_end = resp.find("\r\n\r\n");
    if (hdr_end == std::string::npos) return false;
    std::string hdrs = resp.substr(0, hdr_end);
    size_t sp1 = hdrs.find(' ');
    if (sp1 != std::string::npos && sp1 + 4 <= hdrs.size())
    {
        out_status = std::atoi(hdrs.c_str() + sp1 + 1);
    }
    std::string lhdr = to_lower_ascii(hdrs);
    size_t ct = lhdr.find("content-type:");
    if (ct != std::string::npos)
    {
        size_t vs = ct + 13;
        while (vs < hdrs.size() && (hdrs[vs] == ' ' || hdrs[vs] == '\t')) ++vs;
        size_t ve = hdrs.find("\r\n", vs);
        out_content_type = hdrs.substr(vs, ve == std::string::npos ? std::string::npos : (ve - vs));
    }
    std::string raw_body = resp.substr(hdr_end + 4);
    size_t te = lhdr.find("transfer-encoding:");
    if (te != std::string::npos)
    {
        size_t te_end = lhdr.find("\r\n", te);
        std::string te_val = lhdr.substr(te, te_end == std::string::npos ? std::string::npos : (te_end - te));
        if (te_val.find("chunked") != std::string::npos)
        {
            out_body = decode_chunked_body(raw_body);
            return out_status > 0;
        }
    }
    out_body = std::move(raw_body);
    return out_status > 0;
}

bool loopback_http_request(uint16_t port, const std::string& method, const std::string& path, const std::string& body, int& out_status, std::string& out_body, int timeout_ms = 2500)
{
    std::string ct;
    return loopback_http_request_raw(port, method, path, body, out_status, ct, out_body, timeout_ms);
}

// Direct Shared AppData Library (reads/writes %USERPROFILE%\AppData\Roaming\RSDWBaseBuilder in ~1-2ms!)
#include "local_library.hpp"

std::string build_companion_discovery_json()
{
    uint16_t port = COMPANION_DEFAULT_PORT;
    std::string api_url;
    bool has_file = discover_companion_api(port, api_url);
    int st = 0;
    std::string hb;
    bool online = loopback_http_request(port, "GET", "/api/mcp/health", "", st, hb, 450) && st == 200;
    std::ostringstream os;
    os << "{\"ok\":true"
       << ",\"bridge_version\":" << json_escape(BRIDGE_VERSION)
       << ",\"bridge_port\":" << BRIDGE_PORT
       << ",\"bridge_url\":\"http://127.0.0.1:" << BRIDGE_PORT << "\""
       << ",\"companion_port\":" << port
       << ",\"companion_api_url\":" << json_escape(api_url)
       << ",\"companion_discovery_file\":" << (has_file ? "true" : "false")
       << ",\"companion_api_online\":" << (online ? "true" : "false")
       << ",\"mod_dir\":" << json_escape(wide_to_utf8(get_mod_dir_w()))
       << "}";
    return os.str();
}

void write_sm_status_snapshot(const std::wstring& mod_dir)
{
    if (mod_dir.empty()) return;
    uint16_t port = COMPANION_DEFAULT_PORT;
    std::string api_url;
    discover_companion_api(port, api_url);

    int st = 0;
    std::string body;
    bool app_online = loopback_http_request(port, "GET", "/api/companion/v1/health?skipBridge=1", "", st, body, 1500) && st == 200;

    std::string state = "warn";
    std::string status_line = std::string("Bridge v") + BRIDGE_VERSION + " ready · Desktop app not running";
    std::string bridge_health = std::string("Native DLL v") + BRIDGE_VERSION + " (127.0.0.1:47835)";
    std::string desktop_app = "Offline — launch RSDW Base Builder";
    std::string paks_sync = "Launch RSDW Base Builder to compare loaded vs cached paks";

    if (app_online)
    {
        JsonVal doc;
        if (parse_json(body, doc) && doc.type == JsonVal::Object)
        {
            const JsonVal* paks = doc.get("paks");
            const JsonVal* lib = doc.get("library");
            int game_mods = paks ? (int)paks->num("gameModsCount", 0) : 0;
            int synced = paks ? (int)paks->num("syncedCount", 0) : 0;
            int missing = paks ? (int)paks->num("missingCount", 0) : 0;
            int presets = lib ? (int)lib->num("presetsCount", 0) : 0;
            int projects = lib ? (int)lib->num("projectsCount", 0) : 0;
            state = (missing == 0) ? "on" : "warn";
            desktop_app = "Connected (" + std::to_string(presets) + " presets, " + std::to_string(projects) + " projects)";
            paks_sync = std::to_string(synced) + "/" + std::to_string(game_mods) + " game mods cached" +
                        (missing > 0 ? (" · " + std::to_string(missing) + " missing in app") : " · All synced");
            status_line = std::string("Bridge v") + BRIDGE_VERSION + " · App Connected · " + paks_sync;
        }
    }

    std::ostringstream os;
    os << "{\"status\":" << json_escape(status_line)
       << ",\"state\":" << json_escape(state)
       << ",\"now\":{"
       << "\"BridgeHealth\":" << json_escape(bridge_health)
       << ",\"DesktopApp\":" << json_escape(desktop_app)
       << ",\"PaksSync\":" << json_escape(paks_sync)
       << ",\"CompanionApi\":" << json_escape(api_url)
       << "}}";
    write_file_utf8_atomic(mod_dir + L"\\sm.status.json", os.str());
}

std::string handle_sm_query_json(const JsonVal& query, const std::wstring& mod_dir)
{
    std::string qtype = query.str("type");
    uint16_t port = COMPANION_DEFAULT_PORT;
    std::string api_url;
    discover_companion_api(port, api_url);

    if (qtype == "table")
    {
        std::string list_name = query.str("list");
        if (list_name == "prefabs")
        {
            int st = 0;
            std::string body;
            if (!loopback_http_request(port, "GET", "/api/companion/v1/prefabs", "", st, body, 1800) || st != 200)
            {
                return "{\"rows\":[],\"empty\":\"RSDW Base Builder desktop app is not running. Launch it to browse and summon prefabs.\"}";
            }
            JsonVal doc;
            if (!parse_json(body, doc) || !doc.get("items") || doc.get("items")->type != JsonVal::Array)
            {
                return "{\"rows\":[],\"empty\":\"No prefabs found.\"}";
            }
            std::ostringstream rows;
            rows << "{\"rows\":[";
            bool first = true;
            for (const auto& item : doc.get("items")->arr)
            {
                if (!first) rows << ",";
                first = false;
                std::string id = item.str("id");
                std::string name = item.str("name", id);
                std::string kind = item.str("kind", "preset");
                std::string author = item.str("author");
                int pieces = (int)item.num("pieceCount", 0);
                bool modded = item.boolean("isModded", false);
                std::string hint = std::to_string(pieces) + " pcs" + (author.empty() ? "" : (" · " + author));
                std::string grp = (kind == "project") ? "My Projects" : (modded ? "Modded Prefabs" : "Vanilla Prefabs");
                rows << "{"
                     << "\"key\":" << json_escape(id)
                     << ",\"label\":" << json_escape(name)
                     << ",\"hint\":" << json_escape(hint)
                     << ",\"group\":" << json_escape(grp)
                     << ",\"badge\":{\"text\":" << json_escape(modded ? "Modded" : "Vanilla")
                     << ",\"state\":" << json_escape(modded ? "warn" : "on") << "}"
                     << ",\"actions\":["
                     << "{\"action\":\"summon\",\"label\":\"Summon\"}"
                     << ",{\"action\":\"ghost\",\"label\":\"Ghost\"}"
                     << "]}";
            }
            rows << "],\"empty\":\"No prefabs or projects saved yet.\"}";
            return rows.str();
        }
        if (list_name == "paks")
        {
            int st = 0;
            std::string body;
            if (!loopback_http_request(port, "GET", "/api/companion/v1/paks/diff", "", st, body, 1800) || st != 200)
            {
                return "{\"rows\":[],\"empty\":\"RSDW Base Builder desktop app is not running. Launch it to compare loaded vs cached paks.\"}";
            }
            JsonVal doc;
            if (!parse_json(body, doc) || !doc.get("loadedGameMods") || doc.get("loadedGameMods")->type != JsonVal::Array)
            {
                return "{\"rows\":[],\"empty\":\"No custom building mods detected in game.\"}";
            }
            std::ostringstream rows;
            rows << "{\"rows\":[";
            bool first = true;
            for (const auto& m : doc.get("loadedGameMods")->arr)
            {
                if (!first) rows << ",";
                first = false;
                std::string name = m.str("name");
                bool cached = m.boolean("cached", false);
                bool live = m.boolean("mountedLive", false);
                int pcs = (int)m.num("cachedPieceCount", 0);
                std::string kind = m.str("kind", "pak");
                std::string hint = (live ? "Loaded live" : "On disk") + std::string(" · ") + kind +
                                   (cached ? (" · " + std::to_string(pcs) + " cached pcs") : " · Not cached in Builder");
                rows << "{"
                     << "\"key\":" << json_escape(name)
                     << ",\"label\":" << json_escape(name)
                     << ",\"hint\":" << json_escape(hint)
                     << ",\"group\":" << json_escape(cached ? "Cached in Builder" : "Missing in Builder")
                     << ",\"badge\":{\"text\":" << json_escape(cached ? "Cached" : "Pull Needed")
                     << ",\"state\":" << json_escape(cached ? "on" : "warn") << "}"
                     << ",\"actions\":[{\"action\":\"sync\",\"label\":" << json_escape(cached ? "Re-Sync" : "Pull to App") << "}]"
                     << "}";
            }
            rows << "],\"empty\":\"No custom building mods detected in game.\"}";
            return rows.str();
        }
        return "{\"rows\":[]}";
    }

    if (qtype == "tableAction")
    {
        std::string list_name = query.str("list");
        std::string key = query.str("key");
        std::string action = query.str("action");
        if (list_name == "prefabs")
        {
            bool ghost = (action == "ghost");
            std::string req_body = "{\"id\":" + json_escape(key) + ",\"ghost\":" + (ghost ? "true" : "false") + ",\"mode\":\"in_front_of_player\"}";
            int st = 0;
            std::string resp;
            if (!loopback_http_request(port, "POST", "/api/companion/v1/prefabs/import", req_body, st, resp, 2600))
            {
                return "{\"error\":\"Could not reach RSDW Base Builder desktop app.\"}";
            }
            JsonVal rdoc;
            if (parse_json(resp, rdoc) && rdoc.boolean("ok", false))
            {
                std::string msg = std::string(ghost ? "Summoning ghost: " : "Summoning prefab: ") + rdoc.str("name", key) +
                                  " (" + std::to_string((int)rdoc.num("pieceCount", 0)) + " pcs)";
                return "{\"message\":" + json_escape(msg) + "}";
            }
            std::string err = parse_json(resp, rdoc) ? rdoc.str("error", "Summon failed") : "Summon failed";
            return "{\"error\":" + json_escape(err) + "}";
        }
        if (list_name == "paks" && action == "sync")
        {
            std::string req_body = "{\"modNames\":[" + json_escape(key) + "]}";
            int st = 0;
            std::string resp;
            if (!loopback_http_request(port, "POST", "/api/companion/v1/paks/sync", req_body, st, resp, 2600))
            {
                return "{\"error\":\"Could not reach RSDW Base Builder desktop app.\"}";
            }
            write_sm_status_snapshot(mod_dir);
            JsonVal rdoc;
            if (parse_json(resp, rdoc) && rdoc.boolean("ok", false))
            {
                return "{\"message\":" + json_escape(rdoc.str("message", "Sync requested for " + key)) + "}";
            }
            return "{\"error\":\"Pak sync request failed.\"}";
        }
    }

    if (qtype == "button")
    {
        std::string action = query.str("action");
        if (action == "export_connected" || action == "export_radius")
        {
            std::string req_body = (action == "export_connected")
                ? "{\"mode\":\"connected\",\"saveAs\":\"both\",\"autoSyncMissingPaks\":true}"
                : "{\"mode\":\"radius\",\"radiusCm\":3500,\"saveAs\":\"both\",\"autoSyncMissingPaks\":true}";
            int st = 0;
            std::string resp;
            if (!loopback_http_request(port, "POST", "/api/companion/v1/buildings/export", req_body, st, resp, 2800))
            {
                return "{\"error\":\"Launch RSDW Base Builder desktop app to save exported buildings.\"}";
            }
            JsonVal rdoc;
            if (parse_json(resp, rdoc) && rdoc.boolean("ok", false))
            {
                write_sm_status_snapshot(mod_dir);
                std::string msg = "Exported \"" + rdoc.str("name", "Build") + "\" (" + std::to_string((int)rdoc.num("pieceCount", 0)) + " pcs) to Builder Presets";
                return "{\"message\":" + json_escape(msg) + "}";
            }
            std::string err = parse_json(resp, rdoc) ? rdoc.str("error", "Export failed") : "Export failed";
            return "{\"error\":" + json_escape(err) + "}";
        }
        if (action == "sync_all_paks")
        {
            int st = 0;
            std::string resp;
            if (!loopback_http_request(port, "POST", "/api/companion/v1/paks/sync", "{\"autoDiscoverMissing\":true}", st, resp, 2800))
            {
                return "{\"error\":\"Could not reach RSDW Base Builder desktop app.\"}";
            }
            write_sm_status_snapshot(mod_dir);
            JsonVal rdoc;
            if (parse_json(resp, rdoc) && rdoc.boolean("ok", false))
            {
                return "{\"message\":" + json_escape(rdoc.str("message", "Synced missing game paks.")) + "}";
            }
            return "{\"error\":\"Sync failed.\"}";
        }
        if (action == "delete_ghosts")
        {
            std::string resp = run_on_game_thread(gt_handle_delete_ghosts);
            JsonVal rdoc;
            int del = parse_json(resp, rdoc) ? (int)rdoc.num("deleted", 0) : 0;
            return "{\"message\":\"Removed " + std::to_string(del) + " ghost piece(s).\"}";
        }
        if (action == "cancel_spawn")
        {
            run_on_game_thread(gt_handle_cancel);
            return "{\"message\":\"Cancelled active summon.\"}";
        }
        if (action == "refresh_status")
        {
            write_sm_status_snapshot(mod_dir);
            return "{\"message\":\"Refreshed bridge health & loaded vs cached pak status.\"}";
        }
    }

    return "{\"error\":\"Unsupported query\"}";
}

bool is_settings_menu_installed(const std::wstring& mod_dir)
{
    if (mod_dir.empty()) return false;
    size_t slash = mod_dir.find_last_of(L"\\/");
    if (slash == std::wstring::npos) return false;
    std::wstring sm_dir = mod_dir.substr(0, slash) + L"\\SettingsMenu";
    if (GetFileAttributesW((sm_dir + L"\\dlls\\main.dll").c_str()) != INVALID_FILE_ATTRIBUTES) return true;
    if (GetFileAttributesW((sm_dir + L"\\enabled.txt").c_str()) != INVALID_FILE_ATTRIBUTES) return true;
    return false;
}

DWORD WINAPI sm_watcher_thread_proc(LPVOID)
{
    std::wstring mod_dir = get_mod_dir_w();
    if (mod_dir.empty()) return 0;
    std::wstring sm_json_path = mod_dir + L"\\sm.json";
    if (GetFileAttributesW(sm_json_path.c_str()) == INVALID_FILE_ATTRIBUTES) return 0;
    // If Settings Menu is not installed, stay 100% passive (zero file watcher, zero outbound requests):
    // bridge responds strictly on-demand to desktop app push/capture requests and then goes completely quiet.
    if (!is_settings_menu_installed(mod_dir))
    {
        log_info(L"Settings Menu not detected — running in pure on-demand passive mode (0 idle polling).");
        return 0;
    }

    // Do NOT probe desktop app on startup — stay silent until Settings Menu activates us via sm.ask.json or F6 /app!
    HANDLE h_change = FindFirstChangeNotificationW(mod_dir.c_str(), FALSE, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE);
    if (h_change == INVALID_HANDLE_VALUE) return 0;

    int64_t last_serial = -1;
    std::wstring ask_path = mod_dir + L"\\sm.ask.json";
    std::wstring ans_path = mod_dir + L"\\sm.answer.json";

    HANDLE waits[2] = { g_sm_stop_event, h_change };
    while (!g_shutting_down.load(std::memory_order_acquire))
    {
        DWORD w = WaitForMultipleObjects(2, waits, FALSE, INFINITE);
        if (w == WAIT_OBJECT_0 || g_shutting_down.load(std::memory_order_acquire)) break;
        if (w == WAIT_OBJECT_0 + 1)
        {
            std::string ask_raw;
            if (read_file_utf8(ask_path, ask_raw))
            {
                JsonVal ask_doc;
                if (parse_json(ask_raw, ask_doc) && ask_doc.type == JsonVal::Object)
                {
                    int64_t serial = (int64_t)ask_doc.num("serial", -1);
                    const JsonVal* q = ask_doc.get("query");
                    if (serial >= 0 && serial != last_serial && q && q->type == JsonVal::Object)
                    {
                        last_serial = serial;
                        std::string result_json = handle_sm_query_json(*q, mod_dir);
                        std::string ans = "{\"serial\":" + std::to_string(serial) + ",\"result\":" + result_json + "}";
                        write_file_utf8_atomic(ans_path, ans);
                    }
                }
            }
            FindNextChangeNotification(h_change);
        }
    }

    FindCloseChangeNotification(h_change);
    return 0;
}

std::string dispatch_bridge_request_internal(const std::string& method, const std::string& path, const std::string& body, int& out_status)
{
    out_status = 200;
    if (method == "GET" && path == "/ping")
    {
        std::ostringstream pos;
        pos << "{\"ok\":true,\"bridge_version\":" << json_escape(BRIDGE_VERSION)
            << ",\"engine_ticked\":" << (g_engine_ticked.load(std::memory_order_acquire) ? "true" : "false")
            << ",\"f6_active\":" << (g_f6_active.load(std::memory_order_acquire) ? "true" : "false") << "}";
        return pos.str();
    }
    if (method == "POST" && path == "/active")
    {
        bool next_active = false;
        JsonVal req;
        if (!body.empty() && parse_json(body, req) && req.type == JsonVal::Object)
        {
            next_active = req.boolean("active", false);
        }
        g_f6_active.store(next_active, std::memory_order_release);
        if (next_active)
        {
            std::wstring md = get_mod_dir_w();
            if (is_settings_menu_installed(md)) write_sm_status_snapshot(md);
        }
        return std::string("{\"ok\":true,\"f6_active\":") + (next_active ? "true}" : "false}");
    }
    if (method == "GET" && path == "/companion")
    {
        return build_companion_discovery_json();
    }
    if (method == "GET" && path == "/authority")
    {
        return run_on_game_thread(gt_handle_authority);
    }
    if (method == "POST" && path == "/authority/unlock")
    {
        return handle_authority_unlock(body, out_status);
    }
    if (method == "GET" && path == "/health")
    {
        if (!g_unreal_ready.load(std::memory_order_acquire) || !g_engine_ticked.load(std::memory_order_acquire))
        {
            ServerAuthorityState init_auth = evaluate_server_authority(false, false, "");
            std::ostringstream ios;
            ios << "{"
                << "\"ok\":true,"
                << "\"initializing\":true,"
                << "\"schema\":\"RSDWBuilderBridge.Player.v2\","
                << "\"bridge_type\":\"native_dll\","
                << "\"bridge_version\":" << json_escape(BRIDGE_VERSION) << ","
                << "\"timestamp_unix\":" << (int64_t)std::time(nullptr) << ","
                << "\"in_world\":false,\"is_host\":false,\"is_paused\":false,\"cooked_pak_mounted\":false,"
                << "\"map_name\":\"\",\"can_spawn\":false,\"newest_piece_id\":-1,\"spawn_fn_sig\":\"\","
                << "\"building_count\":0,\"loaded_piece_data_count\":0,\"mounted_mod_roots\":[],"
                << "\"x\":0,\"y\":0,\"z\":0,\"pitch\":0,\"yaw\":0,\"roll\":0,"
                << "\"authority\":" << serialize_authority_json(init_auth) << ","
                << "\"status\":{\"bridge_type\":\"native_dll\",\"bridge_version\":" << json_escape(BRIDGE_VERSION)
                << ",\"state\":\"initializing\",\"message\":\"Game engine initializing...\"}"
                << "}";
            return ios.str();
        }
        int64_t now_ms = steady_now_ms();
        {
            std::lock_guard<std::mutex> lk(g_health_cache_mutex);
            if (!g_last_health_json.empty() && (now_ms - g_last_health_ms) < 1500)
            {
                return g_last_health_json;
            }
        }
        std::string fresh = run_on_game_thread(gt_handle_health, 1800);
        if (fresh.find("\"ok\":true") != std::string::npos)
        {
            std::lock_guard<std::mutex> lk(g_health_cache_mutex);
            g_last_health_json = fresh;
            g_last_health_ms = steady_now_ms();
            return fresh;
        }
        {
            std::lock_guard<std::mutex> lk(g_health_cache_mutex);
            if (!g_last_health_json.empty() && (steady_now_ms() - g_last_health_ms) < 10000)
            {
                return g_last_health_json;
            }
        }
        return fresh;
    }
    if (method == "GET" && path == "/status")
    {
        return serialize_status_json();
    }
    if (method == "POST" && path == "/spawn")
    {
        return spawn_build_off_thread(body);
    }
    if (method == "POST" && path == "/retry-failed")
    {
        return run_on_game_thread([b = body]() { return gt_handle_retry_failed(b); }, 10000);
    }
    if (method == "POST" && path == "/capture")
    {
        return capture_build_off_thread(body);
    }
    if (method == "POST" && path == "/delete-ghosts")
    {
        return run_on_game_thread(gt_handle_delete_ghosts);
    }
    if (method == "POST" && path == "/clear-props")
    {
        return run_on_game_thread([b = body]() { return gt_handle_clear_props(b); }, 10000);
    }
    if (method == "POST" && path == "/purge-area")
    {
        return run_on_game_thread([b = body]() { return gt_handle_purge_area(b); }, 15000);
    }
    if (method == "GET" && path == "/debug-purge")
    {
        return run_on_game_thread(gt_handle_debug_purge, 10000);
    }
    if (method == "POST" && path == "/cancel")
    {
        return run_on_game_thread(gt_handle_cancel);
    }
    if (method == "GET" && path == "/local/prefabs")
    {
        return build_local_prefabs_json();
    }
    if (method == "POST" && path == "/local/prefabs/favorite")
    {
        return handle_local_toggle_favorite(body, out_status);
    }
    if (method == "POST" && path == "/local/prefabs/delete")
    {
        return handle_local_delete(body, out_status);
    }
    if (method == "POST" && path == "/local/prefabs/summon")
    {
        return handle_local_summon(body, out_status);
    }
    if (method == "POST" && path == "/local/buildings/scan")
    {
        return handle_local_scan(body, out_status);
    }
    if (method == "POST" && path == "/local/buildings/export")
    {
        return handle_local_export(body, out_status);
    }
    out_status = 404;
    return "{\"ok\":false,\"error\":\"Not Found\"}";
}

void send_http_response_typed(SOCKET client, int status_code, const char* status_text, const std::string& content_type, const std::string& payload)
{
    std::ostringstream hdr;
    hdr << "HTTP/1.1 " << status_code << " " << status_text << "\r\n"
        << "Content-Type: " << content_type << "\r\n"
        << "Cache-Control: no-store\r\n"
        << "Access-Control-Allow-Origin: *\r\n"
        << "Connection: close\r\n"
        << "Content-Length: " << payload.size() << "\r\n\r\n";
    std::string full = hdr.str();
    full.append(payload);
    size_t sent = 0;
    while (sent < full.size())
    {
        int n = send(client, full.data() + sent, (int)(full.size() - sent), 0);
        if (n <= 0) break;
        sent += (size_t)n;
    }
}

void send_http_response(SOCKET client, int status_code, const char* status_text, const std::string& json_body)
{
    send_http_response_typed(client, status_code, status_text, "application/json; charset=utf-8", json_body);
}

bool read_http_request(SOCKET client, std::string& method, std::string& path, std::string& raw_target, std::string& body)
{
    DWORD tv = 5000;
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, (const char*)&tv, sizeof(tv));
    std::string raw;
    raw.reserve(4096);
    char buf[4096];
    size_t header_end = std::string::npos;
    size_t content_len = 0;

    while (header_end == std::string::npos)
    {
        int n = recv(client, buf, sizeof(buf), 0);
        if (n <= 0) return false;
        raw.append(buf, n);
        header_end = raw.find("\r\n\r\n");
        if (raw.size() > 65536 && header_end == std::string::npos) return false;
    }

    std::string headers = raw.substr(0, header_end);
    size_t line_end = headers.find("\r\n");
    std::string req_line = headers.substr(0, line_end);
    size_t sp1 = req_line.find(' ');
    size_t sp2 = (sp1 != std::string::npos) ? req_line.find(' ', sp1 + 1) : std::string::npos;
    if (sp1 == std::string::npos || sp2 == std::string::npos) return false;
    method = req_line.substr(0, sp1);
    raw_target = req_line.substr(sp1 + 1, sp2 - sp1 - 1);
    path = raw_target;
    size_t q = path.find('?');
    if (q != std::string::npos) path = path.substr(0, q);

    std::string lower_hdrs = to_lower_ascii(headers);
    size_t cl_pos = lower_hdrs.find("content-length:");
    if (cl_pos != std::string::npos)
    {
        content_len = (size_t)std::strtoull(lower_hdrs.c_str() + cl_pos + 15, nullptr, 10);
    }
    if (content_len > 32 * 1024 * 1024) return false;

    body = raw.substr(header_end + 4);
    while (body.size() < content_len)
    {
        int n = recv(client, buf, sizeof(buf), 0);
        if (n <= 0) break;
        body.append(buf, n);
    }
    if (body.size() > content_len) body.resize(content_len);
    return true;
}

void close_listen_socket_once()
{
    SOCKET s = g_listen_sock.exchange(INVALID_SOCKET, std::memory_order_acq_rel);
    if (s != INVALID_SOCKET)
    {
        shutdown(s, SD_BOTH);
        closesocket(s);
    }
}

std::atomic<int> g_active_http_workers{ 0 };

void handle_http_client(SOCKET client)
{
    try
    {
        std::string method, path, raw_target, body;
        if (read_http_request(client, method, path, raw_target, body))
        {
            if (method == "OPTIONS")
            {
                send_http_response(client, 204, "No Content", "");
            }
            else if (method == "GET" && (path == "/app" || path == "/app/"))
            {
                std::wstring html_path = get_mod_dir_w() + L"\\app\\index.html";
                std::string html;
                if (read_file_utf8(html_path, html) && !html.empty())
                {
                    send_http_response_typed(client, 200, "OK", "text/html; charset=utf-8", html);
                }
                else
                {
                    send_http_response_typed(client, 404, "Not Found", "text/plain; charset=utf-8", "Companion app/index.html not found.");
                }
            }
            else if (method == "GET" && (path == "/app/icon.png" || path == "/icon.png"))
            {
                std::wstring md = get_mod_dir_w();
                std::string png;
                if (read_file_utf8(md + L"\\app\\icon.png", png) || read_file_utf8(md + L"\\icon.png", png))
                {
                    std::ostringstream hdr;
                    hdr << "HTTP/1.1 200 OK\r\n"
                        << "Content-Type: image/png\r\n"
                        << "Cache-Control: public, max-age=86400\r\n"
                        << "Access-Control-Allow-Origin: *\r\n"
                        << "Connection: close\r\n"
                        << "Content-Length: " << png.size() << "\r\n\r\n";
                    std::string full = hdr.str();
                    full.append(png);
                    size_t sent = 0;
                    while (sent < full.size())
                    {
                        int n = send(client, full.data() + sent, (int)(full.size() - sent), 0);
                        if (n <= 0) break;
                        sent += (size_t)n;
                    }
                }
                else
                {
                    send_http_response_typed(client, 404, "Not Found", "text/plain; charset=utf-8", "Icon not found");
                }
            }
            else if (path.rfind("/companion-api", 0) == 0)
            {
                uint16_t cport = COMPANION_DEFAULT_PORT;
                std::string curl;
                if (!discover_companion_api(cport, curl))
                {
                    // Instant <1ms offline response when Desktop App isn't running (no companion-api.json) — avoids 1-2s loopback connect timeout!
                    send_http_response(client, 503, "Service Unavailable", "{\"ok\":false,\"offline\":true,\"error\":\"RSDW Base Builder desktop program is not running.\"}");
                }
                else
                {
                    std::string suffix = raw_target.substr(14); // strip "/companion-api"
                    if (suffix.empty()) suffix = "/health?skipBridge=1";
                    int st = 0;
                    std::string ct, resp;
                    if (loopback_http_request_raw(cport, method, "/api/companion/v1" + suffix, body, st, ct, resp, 25000))
                    {
                        send_http_response_typed(client, st, st < 400 ? "OK" : "Error", ct, resp);
                    }
                    else
                    {
                        send_http_response(client, 503, "Service Unavailable", "{\"ok\":false,\"offline\":true,\"error\":\"RSDW Base Builder desktop program is not running.\"}");
                    }
                }
            }
            else if (method == "GET" && path.rfind("/local-asset/", 0) == 0)
            {
                std::string ct, bytes;
                if (serve_local_asset_file(path, ct, bytes))
                {
                    std::ostringstream hdr;
                    hdr << "HTTP/1.1 200 OK\r\n"
                        << "Content-Type: " << ct << "\r\n"
                        << "Cache-Control: public, max-age=3600\r\n"
                        << "Access-Control-Allow-Origin: *\r\n"
                        << "Connection: close\r\n"
                        << "Content-Length: " << bytes.size() << "\r\n\r\n";
                    std::string full = hdr.str();
                    full.append(bytes);
                    size_t sent = 0;
                    while (sent < full.size())
                    {
                        int n = send(client, full.data() + sent, (int)(full.size() - sent), 0);
                        if (n <= 0) break;
                        sent += (size_t)n;
                    }
                }
                else
                {
                    send_http_response_typed(client, 404, "Not Found", "text/plain; charset=utf-8", "Local asset not found");
                }
            }
            else if (method == "GET" && path.rfind("/companion-asset/", 0) == 0)
            {
                uint16_t cport = COMPANION_DEFAULT_PORT;
                std::string curl;
                discover_companion_api(cport, curl);
                std::string asset_target = raw_target.substr(16); // keep leading '/' e.g. /presets-data/...
                bool allowed = (asset_target.rfind("/presets-data/", 0) == 0 || asset_target.rfind("/projects-data/", 0) == 0);
                int st = 0;
                std::string ct, resp;
                if (allowed && loopback_http_request_raw(cport, "GET", asset_target, "", st, ct, resp, 5000))
                {
                    send_http_response_typed(client, st, st < 400 ? "OK" : "Not Found", ct, resp);
                }
                else
                {
                    send_http_response_typed(client, 404, "Not Found", "text/plain; charset=utf-8", "Asset not found");
                }
            }
            else
            {
                int status = 200;
                std::string resp = dispatch_bridge_request_internal(method, path, body, status);
                const char* st_txt = (status == 200) ? "OK" : (status == 400 ? "Bad Request" : (status == 403 ? "Forbidden" : (status == 429 ? "Too Many Requests" : (status == 503 ? "Service Unavailable" : "Not Found"))));
                send_http_response(client, status, st_txt, resp);
            }
        }
    }
    catch (...)
    {
    }
    closesocket(client);
    g_active_http_workers.fetch_sub(1, std::memory_order_acq_rel);
}

DWORD WINAPI http_server_thread_proc(LPVOID)
{
    WSADATA wsa{};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
    {
        if (!g_shutting_down.load(std::memory_order_acquire)) log_info(L"WSAStartup failed");
        return 0;
    }

    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return 0;

    int opt = 1;
    setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char*)&opt, sizeof(opt));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(BRIDGE_PORT);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (bind(s, (sockaddr*)&addr, sizeof(addr)) == SOCKET_ERROR || listen(s, 32) == SOCKET_ERROR)
    {
        if (!g_shutting_down.load(std::memory_order_acquire)) log_info(L"Failed to bind 127.0.0.1:47835");
        closesocket(s);
        return 0;
    }

    g_listen_sock.store(s, std::memory_order_release);
    if (!g_shutting_down.load(std::memory_order_acquire))
    {
        log_info(L"Zero-stutter concurrent HTTP bridge v3.0.12 listening on http://127.0.0.1:47835");
    }

    while (!g_shutting_down.load(std::memory_order_acquire))
    {
        SOCKET client = accept(s, nullptr, nullptr);
        if (client == INVALID_SOCKET)
        {
            if (g_shutting_down.load(std::memory_order_acquire)) break;
            // Avoid tight spin if socket was closed externally
            if (g_listen_sock.load(std::memory_order_acquire) == INVALID_SOCKET) break;
            Sleep(10);
            continue;
        }
        if (g_shutting_down.load(std::memory_order_acquire))
        {
            closesocket(client);
            break;
        }
        if (g_active_http_workers.load(std::memory_order_acquire) >= 24)
        {
            send_http_response(client, 503, "Service Unavailable", "{\"ok\":false,\"error\":\"Bridge HTTP worker limit reached\"}");
            closesocket(client);
            continue;
        }
        g_active_http_workers.fetch_add(1, std::memory_order_acq_rel);
        try
        {
            std::thread(handle_http_client, client).detach();
        }
        catch (...)
        {
            g_active_http_workers.fetch_sub(1, std::memory_order_acq_rel);
            closesocket(client);
        }
    }

    close_listen_socket_once();
    return 0;
}

// ----------------------------------------------------------------------------
// UE4SS Mod Class & Lifecycle
// ----------------------------------------------------------------------------
class RSDWBuilderBridgeMod final : public RC::CppUserModBase
{
  public:
    RSDWBuilderBridgeMod() : RC::CppUserModBase()
    {
        ModName = L"RSDWBuilderBridge";
        ModVersion = L"3.0.12";
        ModDescription = L"Zero-stutter native HTTP, Settings Menu App & frame-budgeted UE5 EngineTick bridge for RSDW Base Builder";
        ModAuthors = L"gh0sted5456-us";
        ModIntendedSDKVersion = L"4.0.0";

        register_on_unreal_init([](RC::CppUserModBase*) {
            g_unreal_ready.store(true, std::memory_order_release);
            // Hook UGameEngine::Tick (post) instead of ProcessEvent:
            // * Guaranteed on Game Thread AFTER GameThreadId is initialized
            // * Zero ProcessEvent re-entrancy when calling Server_SpawnBuilding / AddItemByData
            // * Single atomic check once per frame (0.0% idle CPU, zero mutex locks between batches!)
            RC::Unreal::Hook::RegisterEngineTickPostCallback([](RC::Unreal::UEngine*, float) {
                try
                {
                    if (g_shutting_down.load(std::memory_order_relaxed)) return;
                    if (!g_engine_ticked.load(std::memory_order_relaxed))
                    {
                        g_engine_ticked.store(true, std::memory_order_release);
                    }
                    if (!g_has_pending_work.load(std::memory_order_relaxed)) return;

                    // Zero-mutex fast path between active spawn/purge micro-batches!
                    if (g_pending_task_count.load(std::memory_order_relaxed) == 0)
                    {
                        int64_t next_tick = g_next_job_tick_ms.load(std::memory_order_relaxed);
                        if (next_tick > 0 && steady_now_ms() < next_tick) return;
                    }

                    static thread_local bool s_in_callback = false;
                    if (s_in_callback) return;

                    struct ReentryGuard
                    {
                        bool& flag;
                        explicit ReentryGuard(bool& f) : flag(f) { flag = true; }
                        ~ReentryGuard() { flag = false; }
                    } guard(s_in_callback);

                    std::unique_ptr<GameThreadTask> task;
                    if (g_pending_task_count.load(std::memory_order_acquire) > 0)
                    {
                        std::lock_guard<std::mutex> lock(g_queue_mutex);
                        if (!g_task_queue.empty())
                        {
                            task = std::move(g_task_queue.front());
                            g_task_queue.pop_front();
                            g_pending_task_count.store((uint32_t)g_task_queue.size(), std::memory_order_release);
                        }
                    }
                    if (task)
                    {
                        try
                        {
                            task->promise.set_value(task->fn());
                        }
                        catch (...)
                        {
                            task->promise.set_value("{\"ok\":false,\"error\":\"Exception on game thread\"}");
                        }
                    }
                    else if (g_active_job)
                    {
                        step_active_job_on_game_thread();
                    }
                    else if (g_active_purge)
                    {
                        step_active_purge_on_game_thread();
                    }

                    if (!g_active_job && !g_active_purge)
                    {
                        std::lock_guard<std::mutex> lock(g_queue_mutex);
                        update_pending_flag_locked();
                    }
                }
                catch (...)
                {
                    // Never allow any C++ exception to escape into UE4SS hook manager!
                }
            });
            log_info(L"Unreal initialized — native zero-stutter v3.0.12 frame-budgeted EngineTick dispatcher active.");
        });

        g_shutting_down.store(false, std::memory_order_release);
        g_sm_stop_event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        g_http_thread = CreateThread(nullptr, 0, http_server_thread_proc, nullptr, 0, nullptr);
        g_sm_thread = CreateThread(nullptr, 0, sm_watcher_thread_proc, nullptr, 0, nullptr);
    }

    ~RSDWBuilderBridgeMod() override
    {
        g_shutting_down.store(true, std::memory_order_release);
        g_unreal_ready.store(false, std::memory_order_release);
        g_has_pending_work.store(false, std::memory_order_release);
        g_active_job.reset();
        g_active_purge.reset();
        close_listen_socket_once();
        if (g_sm_stop_event) SetEvent(g_sm_stop_event);
        if (g_http_thread)
        {
            // Bounded wait — never deadlock under Windows Loader Lock during ExitProcess()
            WaitForSingleObject(g_http_thread, 400);
            CloseHandle(g_http_thread);
            g_http_thread = nullptr;
        }
        if (g_sm_thread)
        {
            WaitForSingleObject(g_sm_thread, 400);
            CloseHandle(g_sm_thread);
            g_sm_thread = nullptr;
        }
        if (g_sm_stop_event)
        {
            CloseHandle(g_sm_stop_event);
            g_sm_stop_event = nullptr;
        }
    }
};

} // namespace

extern "C"
{
    __declspec(dllexport) RC::CppUserModBase* start_mod()
    {
        return new RSDWBuilderBridgeMod();
    }

    __declspec(dllexport) void uninstall_mod(RC::CppUserModBase* mod)
    {
        delete mod;
    }

    __declspec(dllexport) const char* RSDWBridge_GetVersion()
    {
        return BRIDGE_VERSION;
    }

    __declspec(dllexport) int RSDWBridge_GetPort()
    {
        return (int)BRIDGE_PORT;
    }

    __declspec(dllexport) int RSDWBridge_GetCompanionApiUrl(char* out_buf, int out_cap)
    {
        if (!out_buf || out_cap <= 0) return 0;
        uint16_t port = COMPANION_DEFAULT_PORT;
        std::string url;
        discover_companion_api(port, url);
        int len = (int)std::min<size_t>(url.size(), (size_t)(out_cap - 1));
        std::memcpy(out_buf, url.data(), (size_t)len);
        out_buf[len] = '\0';
        return len;
    }

    __declspec(dllexport) int RSDWBridge_SettingsPage(void* /*hostWindow*/, wchar_t* url, uint32_t capacity)
    {
        if (!url || capacity == 0)
        {
            return 1;
        }
        const wchar_t* page_url = L"http://127.0.0.1:47835/app";
        size_t len = std::wcslen(page_url);
        if (len + 1 > (size_t)capacity) return 0;
        std::wmemcpy(url, page_url, len + 1);
        return 1;
    }

    __declspec(dllexport) int RSDWBridge_RequestJson(const char* method, const char* path, const char* body, char* out_buf, int out_cap)
    {
        if (!method || !path || !out_buf || out_cap <= 0) return -1;
        int status = 200;
        std::string resp = dispatch_bridge_request_internal(method, path, body ? body : "", status);
        int len = (int)std::min<size_t>(resp.size(), (size_t)(out_cap - 1));
        std::memcpy(out_buf, resp.data(), (size_t)len);
        out_buf[len] = '\0';
        return status;
    }
}
