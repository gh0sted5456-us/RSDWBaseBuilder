#pragma once
// Direct Shared AppData Library for RSDWBuilderBridge v3.0.0
// Reads & writes the exact same %USERPROFILE%\AppData\Roaming\RSDWBaseBuilder directory
// used by the RSDW Base Builder desktop app — 1-2ms refresh, works even when desktop app is closed!

std::wstring get_builder_appdata_root_w()
{
    wchar_t buf[MAX_PATH * 2]{};
    // Prefer real %USERPROFILE%\AppData\Roaming\RSDWBaseBuilder so WinGDK MSIX & Desktop App share the exact same folder!
    DWORD nu = GetEnvironmentVariableW(L"USERPROFILE", buf, (DWORD)(sizeof(buf) / sizeof(wchar_t) - 1));
    if (nu > 0)
    {
        std::wstring real_root = std::wstring(buf, nu) + L"\\AppData\\Roaming\\RSDWBaseBuilder";
        DWORD attr = GetFileAttributesW(real_root.c_str());
        if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY))
            return real_root;
    }
    DWORD na = GetEnvironmentVariableW(L"APPDATA", buf, (DWORD)(sizeof(buf) / sizeof(wchar_t) - 1));
    if (na > 0)
    {
        std::wstring ap_root = std::wstring(buf, na) + L"\\RSDWBaseBuilder";
        DWORD attr = GetFileAttributesW(ap_root.c_str());
        if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY))
            return ap_root;
    }
    if (nu > 0)
    {
        std::wstring real_root = std::wstring(buf, nu) + L"\\AppData\\Roaming\\RSDWBaseBuilder";
        CreateDirectoryW(real_root.c_str(), nullptr);
        return real_root;
    }
    return {};
}

bool ensure_dir_recursive_w(const std::wstring& dir)
{
    if (dir.empty()) return false;
    DWORD attr = GetFileAttributesW(dir.c_str());
    if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) return true;
    size_t pos = dir.find_last_of(L"\\/");
    if (pos != std::wstring::npos && pos > 2)
    {
        ensure_dir_recursive_w(dir.substr(0, pos));
    }
    return CreateDirectoryW(dir.c_str(), nullptr) != 0 || GetLastError() == ERROR_ALREADY_EXISTS;
}

bool remove_dir_recursive_w(const std::wstring& dir)
{
    if (dir.empty()) return false;
    DWORD attr = GetFileAttributesW(dir.c_str());
    if (attr == INVALID_FILE_ATTRIBUTES) return false;
    if (!(attr & FILE_ATTRIBUTE_DIRECTORY))
    {
        SetFileAttributesW(dir.c_str(), FILE_ATTRIBUTE_NORMAL);
        return DeleteFileW(dir.c_str()) != 0;
    }
    WIN32_FIND_DATAW fd{};
    HANDLE hf = FindFirstFileW((dir + L"\\*").c_str(), &fd);
    if (hf != INVALID_HANDLE_VALUE)
    {
        do
        {
            std::wstring name = fd.cFileName;
            if (name == L"." || name == L"..") continue;
            std::wstring child = dir + L"\\" + name;
            if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)
            {
                remove_dir_recursive_w(child);
            }
            else
            {
                SetFileAttributesW(child.c_str(), FILE_ATTRIBUTE_NORMAL);
                DeleteFileW(child.c_str());
            }
        } while (FindNextFileW(hf, &fd));
        FindClose(hf);
    }
    SetFileAttributesW(dir.c_str(), FILE_ATTRIBUTE_NORMAL);
    return RemoveDirectoryW(dir.c_str()) != 0;
}

std::wstring get_bundled_presets_dir_w(const std::wstring& app_root)
{
    for (const wchar_t* fname : { L"\\library-paths.json", L"\\companion-api.json" })
    {
        std::string raw;
        if (!read_file_utf8(app_root + fname, raw)) continue;
        JsonVal doc;
        if (!parse_json(raw, doc) || doc.type != JsonVal::Object) continue;
        std::string bdir = doc.str("bundledPresetsDir");
        if (!bdir.empty())
        {
            std::wstring wb = utf8_to_wide(bdir);
            DWORD attr = GetFileAttributesW(wb.c_str());
            if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) return wb;
        }
    }
    return {};
}

bool is_safe_path_segment(const std::string& seg)
{
    if (seg.empty() || seg.size() > 160) return false;
    if (seg == "." || seg == "..") return false;
    for (char c : seg)
    {
        if (c == '/' || c == '\\' || c == ':' || c == '\0' || c == '?' || c == '*') return false;
    }
    return seg.find("..") == std::string::npos;
}

std::string url_decode_utf8(const std::string& s)
{
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i)
    {
        if (s[i] == '%' && i + 2 < s.size())
        {
            auto hex = [](char c) -> int {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                if (c >= 'A' && c <= 'F') return c - 'A' + 10;
                return -1;
            };
            int hi = hex(s[i + 1]), lo = hex(s[i + 2]);
            if (hi >= 0 && lo >= 0)
            {
                out.push_back((char)((hi << 4) | lo));
                i += 2;
                continue;
            }
        }
        else if (s[i] == '+')
        {
            out.push_back(' ');
            continue;
        }
        out.push_back(s[i]);
    }
    return out;
}

std::string url_encode_segment(const std::string& s)
{
    static const char* HEX = "0123456789ABCDEF";
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s)
    {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
            c == '-' || c == '_' || c == '.' || c == '~')
        {
            out.push_back((char)c);
        }
        else
        {
            out.push_back('%');
            out.push_back(HEX[(c >> 4) & 0xF]);
            out.push_back(HEX[c & 0xF]);
        }
    }
    return out;
}

std::string sanitize_slug_ascii(const std::string& raw, const std::string& fallback_prefix)
{
    std::string out;
    bool prev_dash = false;
    for (unsigned char c : raw)
    {
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))
        {
            out.push_back((char)c);
            prev_dash = false;
        }
        else if (c >= 'A' && c <= 'Z')
        {
            out.push_back((char)(c - 'A' + 'a'));
            prev_dash = false;
        }
        else if (!out.empty() && !prev_dash)
        {
            out.push_back('-');
            prev_dash = true;
        }
        if (out.size() >= 48) break;
    }
    while (!out.empty() && out.back() == '-') out.pop_back();
    if (out.empty()) out = fallback_prefix + "-" + std::to_string((int64_t)std::time(nullptr));
    return out;
}

std::string current_iso_utc()
{
    std::time_t t = std::time(nullptr);
    std::tm utc{};
    gmtime_s(&utc, &t);
    char buf[32]{};
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.000Z",
                  utc.tm_year + 1900, utc.tm_mon + 1, utc.tm_mday,
                  utc.tm_hour, utc.tm_min, utc.tm_sec);
    return buf;
}

std::string find_cover_filename_in_dir(const std::wstring& dir_w, const std::string& preferred = "")
{
    if (!preferred.empty() && is_safe_path_segment(preferred))
    {
        std::wstring p = dir_w + L"\\" + utf8_to_wide(preferred);
        DWORD a = GetFileAttributesW(p.c_str());
        if (a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY)) return preferred;
    }
    static const char* kCovers[] = { "preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "preview.svg", "cover.png", "cover.jpg", "cover.webp" };
    for (const char* name : kCovers)
    {
        std::wstring p = dir_w + L"\\" + utf8_to_wide(name);
        DWORD a = GetFileAttributesW(p.c_str());
        if (a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY)) return name;
    }
    return {};
}

std::unordered_set<std::string> load_local_favorites(const std::wstring& app_root)
{
    std::unordered_set<std::string> favs;
    std::string raw;
    if (!read_file_utf8(app_root + L"\\favorites.json", raw)) return favs;
    JsonVal doc;
    if (!parse_json(raw, doc)) return favs;
    const JsonVal* arr = (doc.type == JsonVal::Object) ? doc.get("ids") : (doc.type == JsonVal::Array ? &doc : nullptr);
    if (arr && arr->type == JsonVal::Array)
    {
        for (const auto& v : arr->arr)
        {
            if (v.type == JsonVal::String && !v.s.empty()) favs.insert(v.s);
        }
    }
    return favs;
}

bool save_local_favorites(const std::wstring& app_root, const std::unordered_set<std::string>& favs)
{
    std::vector<std::string> sorted(favs.begin(), favs.end());
    std::sort(sorted.begin(), sorted.end());
    std::ostringstream os;
    os << "{\"schema\":\"RSDWBaseBuilder.Favorites.v1\",\"updated_at_utc\":" << json_escape(current_iso_utc()) << ",\"ids\":[";
    for (size_t i = 0; i < sorted.size(); ++i)
    {
        if (i) os << ",";
        os << json_escape(sorted[i]);
    }
    os << "]}";
    return write_file_utf8_atomic(app_root + L"\\favorites.json", os.str());
}

void notify_desktop_app_async(const std::string& json_payload)
{
    std::thread([payload = json_payload]() {
        try
        {
            uint16_t port = COMPANION_DEFAULT_PORT;
            std::string url;
            discover_companion_api(port, url);
            int st = 0;
            std::string resp;
            loopback_http_request(port, "POST", "/api/companion/v1/notify-changed", payload, st, resp, 600);
        }
        catch (...) {}
    }).detach();
}

struct LocalLibraryItem
{
    std::string id;
    std::string kind;   // "preset" | "project"
    std::string source; // "user" | "downloaded" | "bundled" | "project"
    std::string name;
    std::string author;
    std::string description;
    int piece_count = 0;
    bool is_modded = false;
    bool favorite = false;
    bool downloaded = false;
    std::string source_origin;
    std::string source_url;
    std::vector<std::string> required_mods;
    std::vector<std::string> tags;
    std::string updated_at_utc;
    std::string preview_url;
};

void collect_mods_from_json_arr(const JsonVal* arr, std::vector<std::string>& out)
{
    if (!arr || arr->type != JsonVal::Array) return;
    for (const auto& m : arr->arr)
    {
        std::string label;
        if (m.type == JsonVal::String) label = m.s;
        else if (m.type == JsonVal::Object)
        {
            label = m.str("kit_name");
            if (label.empty()) label = m.str("kit_id");
            if (label.empty()) label = m.str("name");
        }
        if (!label.empty()) out.push_back(label);
    }
}

void scan_presets_dir_into(const std::wstring& dir_w, bool bundled, const std::unordered_set<std::string>& favs,
                           std::unordered_set<std::string>& seen_preset_ids, std::vector<LocalLibraryItem>& out)
{
    WIN32_FIND_DATAW fd{};
    HANDLE hf = FindFirstFileW((dir_w + L"\\*").c_str(), &fd);
    if (hf == INVALID_HANDLE_VALUE) return;
    do
    {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring folder = fd.cFileName;
        if (folder == L"." || folder == L"..") continue;
        std::wstring sub = dir_w + L"\\" + folder;
        std::string meta_raw;
        if (!read_file_utf8(sub + L"\\preset.json", meta_raw)) continue;
        if (GetFileAttributesW((sub + L"\\build.json").c_str()) == INVALID_FILE_ATTRIBUTES) continue;
        JsonVal meta;
        if (!parse_json(meta_raw, meta) || meta.type != JsonVal::Object) continue;

        std::string id = meta.str("id", wide_to_utf8(folder));
        std::string id_low = to_lower_ascii(id);
        if (seen_preset_ids.count(id_low)) continue;
        seen_preset_ids.insert(id_low);

        LocalLibraryItem it;
        it.id = id;
        it.kind = "preset";
        it.downloaded = meta.boolean("downloaded", false);
        it.source = bundled ? "bundled" : (it.downloaded ? "downloaded" : "user");
        it.name = meta.str("name", id);
        it.author = meta.str("author", bundled ? "RSDW Base Builder" : "Local Builder");
        it.description = meta.str("description");
        if (const JsonVal* stats = meta.get("stats"); stats && stats->type == JsonVal::Object)
        {
            it.piece_count = (int)stats->num("total_pieces", 0);
            if (stats->num("modded_count", 0) > 0) it.is_modded = true;
        }
        collect_mods_from_json_arr(meta.get("required_mods"), it.required_mods);
        if (!it.required_mods.empty() || meta.boolean("is_modded", false)) it.is_modded = true;
        if (const JsonVal* tarr = meta.get("tags"); tarr && tarr->type == JsonVal::Array)
        {
            for (const auto& t : tarr->arr) if (t.type == JsonVal::String && !t.s.empty()) it.tags.push_back(t.s);
        }
        it.favorite = (favs.count(id) > 0) || meta.boolean("favorite", false);
        it.source_origin = meta.str("source_origin", it.source);
        it.source_url = meta.str("source_url");
        it.updated_at_utc = meta.str("updated_at_utc", meta.str("created_at_utc"));
        std::string cover = find_cover_filename_in_dir(sub);
        if (!cover.empty())
        {
            it.preview_url = std::string("/local-asset/") + (bundled ? "bundled/" : "presets/") +
                             url_encode_segment(wide_to_utf8(folder)) + "/" + url_encode_segment(cover);
        }
        out.push_back(std::move(it));
    } while (FindNextFileW(hf, &fd));
    FindClose(hf);
}

void scan_projects_dir_into(const std::wstring& dir_w, const std::unordered_set<std::string>& favs, std::vector<LocalLibraryItem>& out)
{
    WIN32_FIND_DATAW fd{};
    HANDLE hf = FindFirstFileW((dir_w + L"\\*").c_str(), &fd);
    if (hf == INVALID_HANDLE_VALUE) return;
    do
    {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
        std::wstring folder = fd.cFileName;
        if (folder == L"." || folder == L"..") continue;
        std::wstring sub = dir_w + L"\\" + folder;
        std::string meta_raw;
        if (!read_file_utf8(sub + L"\\meta.json", meta_raw)) continue;
        JsonVal meta;
        if (!parse_json(meta_raw, meta) || meta.type != JsonVal::Object) continue;

        std::string id = meta.str("id", wide_to_utf8(folder));
        LocalLibraryItem it;
        it.id = id;
        it.kind = "project";
        it.source = "project";
        it.name = meta.str("name", id);
        it.author = meta.str("author", "My Project");
        it.description = meta.str("description");
        it.piece_count = (int)meta.num("piece_count", 0);
        collect_mods_from_json_arr(meta.get("required_mods"), it.required_mods);
        it.is_modded = meta.boolean("is_modded", false) || !it.required_mods.empty();
        it.favorite = (favs.count(id) > 0) || meta.boolean("favorite", false);
        it.downloaded = meta.boolean("downloaded", false);
        it.source_origin = "project";
        it.updated_at_utc = meta.str("updated_at_utc", meta.str("created_at_utc"));
        std::string cover = find_cover_filename_in_dir(sub, meta.str("cover_file"));
        if (!cover.empty())
        {
            it.preview_url = "/local-asset/projects/" + url_encode_segment(wide_to_utf8(folder)) + "/" + url_encode_segment(cover);
        }
        out.push_back(std::move(it));
    } while (FindNextFileW(hf, &fd));
    FindClose(hf);
}

std::string build_local_prefabs_json()
{
    std::wstring app_root = get_builder_appdata_root_w();
    if (app_root.empty())
    {
        return "{\"ok\":true,\"count\":0,\"items\":[],\"appDataRoot\":\"\"}";
    }
    auto favs = load_local_favorites(app_root);
    std::unordered_set<std::string> seen_presets;
    std::vector<LocalLibraryItem> items;

    scan_presets_dir_into(app_root + L"\\presets", false, favs, seen_presets, items);
    std::wstring bundled_dir = get_bundled_presets_dir_w(app_root);
    if (!bundled_dir.empty())
    {
        scan_presets_dir_into(bundled_dir, true, favs, seen_presets, items);
    }
    scan_projects_dir_into(app_root + L"\\projects", favs, items);

    std::sort(items.begin(), items.end(), [](const LocalLibraryItem& a, const LocalLibraryItem& b) {
        if (a.updated_at_utc != b.updated_at_utc) return a.updated_at_utc > b.updated_at_utc;
        return a.name < b.name;
    });

    std::ostringstream os;
    os << "{\"ok\":true,\"source\":\"direct_appdata\",\"appDataRoot\":" << json_escape(wide_to_utf8(app_root))
       << ",\"count\":" << items.size() << ",\"items\":[";
    for (size_t i = 0; i < items.size(); ++i)
    {
        const auto& it = items[i];
        if (i) os << ",";
        os << "{"
           << "\"id\":" << json_escape(it.id) << ","
           << "\"kind\":" << json_escape(it.kind) << ","
           << "\"source\":" << json_escape(it.source) << ","
           << "\"name\":" << json_escape(it.name) << ","
           << "\"author\":" << json_escape(it.author) << ","
           << "\"description\":" << json_escape(it.description) << ","
           << "\"pieceCount\":" << it.piece_count << ","
           << "\"isModded\":" << (it.is_modded ? "true" : "false") << ","
           << "\"favorite\":" << (it.favorite ? "true" : "false") << ","
           << "\"downloaded\":" << (it.downloaded ? "true" : "false") << ","
           << "\"sourceOrigin\":" << json_escape(it.source_origin) << ","
           << "\"sourceUrl\":" << json_escape(it.source_url) << ","
           << "\"requiredMods\":[";
        for (size_t k = 0; k < it.required_mods.size(); ++k) { if (k) os << ","; os << json_escape(it.required_mods[k]); }
        os << "],\"tags\":[";
        for (size_t k = 0; k < it.tags.size(); ++k) { if (k) os << ","; os << json_escape(it.tags[k]); }
        os << "],"
           << "\"updatedAtUtc\":" << json_escape(it.updated_at_utc) << ","
           << "\"previewUrl\":" << json_escape(it.preview_url)
           << "}";
    }
    os << "]}";
    return os.str();
}

bool serve_local_asset_file(const std::string& path, std::string& out_ct, std::string& out_bytes)
{
    // Expected: /local-asset/<scope>/<id>/<file>
    const std::string prefix = "/local-asset/";
    if (path.rfind(prefix, 0) != 0) return false;
    std::string rest = path.substr(prefix.size());
    size_t s1 = rest.find('/');
    size_t s2 = (s1 != std::string::npos) ? rest.find('/', s1 + 1) : std::string::npos;
    if (s1 == std::string::npos || s2 == std::string::npos) return false;
    std::string scope = rest.substr(0, s1);
    std::string id = url_decode_utf8(rest.substr(s1 + 1, s2 - s1 - 1));
    std::string file = url_decode_utf8(rest.substr(s2 + 1));
    if (!is_safe_path_segment(id) || !is_safe_path_segment(file)) return false;

    std::string ext = to_lower_ascii(file);
    size_t dot = ext.rfind('.');
    if (dot == std::string::npos) return false;
    ext = ext.substr(dot);
    if (ext == ".png") out_ct = "image/png";
    else if (ext == ".jpg" || ext == ".jpeg") out_ct = "image/jpeg";
    else if (ext == ".webp") out_ct = "image/webp";
    else if (ext == ".svg") out_ct = "image/svg+xml";
    else return false;

    std::wstring app_root = get_builder_appdata_root_w();
    if (app_root.empty()) return false;
    std::wstring base;
    if (scope == "presets") base = app_root + L"\\presets";
    else if (scope == "projects") base = app_root + L"\\projects";
    else if (scope == "bundled") base = get_bundled_presets_dir_w(app_root);
    else return false;
    if (base.empty()) return false;

    std::wstring full = base + L"\\" + utf8_to_wide(id) + L"\\" + utf8_to_wide(file);
    return read_file_utf8(full, out_bytes);
}

std::string handle_local_toggle_favorite(const std::string& body, int& out_status)
{
    JsonVal req;
    if (!parse_json(body, req) || req.type != JsonVal::Object)
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Invalid JSON body\"}";
    }
    std::string id = req.str("id");
    if (id.empty())
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Missing id\"}";
    }
    std::wstring app_root = get_builder_appdata_root_w();
    if (app_root.empty())
    {
        out_status = 500;
        return "{\"ok\":false,\"error\":\"Builder AppData directory unavailable\"}";
    }
    auto favs = load_local_favorites(app_root);
    const JsonVal* fv = req.get("favorite");
    bool next = (fv && fv->type == JsonVal::Bool) ? fv->b : (favs.count(id) == 0);
    if (next) favs.insert(id);
    else favs.erase(id);
    save_local_favorites(app_root, favs);

    std::string notify = "{\"reason\":\"companion-favorite\",\"id\":" + json_escape(id) + ",\"favorite\":" + (next ? "true}" : "false}");
    notify_desktop_app_async(notify);
    return "{\"ok\":true,\"id\":" + json_escape(id) + ",\"favorite\":" + (next ? "true}" : "false}");
}

std::string handle_local_delete(const std::string& body, int& out_status)
{
    JsonVal req;
    if (!parse_json(body, req) || req.type != JsonVal::Object)
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Invalid JSON body\"}";
    }
    std::string id = req.str("id");
    std::string kind = to_lower_ascii(req.str("kind"));
    if (!is_safe_path_segment(id))
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Invalid preset or project id\"}";
    }
    std::wstring app_root = get_builder_appdata_root_w();
    if (app_root.empty())
    {
        out_status = 500;
        return "{\"ok\":false,\"error\":\"Builder AppData directory unavailable\"}";
    }

    std::wstring wid = utf8_to_wide(id);
    std::wstring preset_dir = app_root + L"\\presets\\" + wid;
    std::wstring project_dir = app_root + L"\\projects\\" + wid;
    auto dir_exists = [](const std::wstring& p) {
        DWORD a = GetFileAttributesW(p.c_str());
        return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
    };

    std::wstring target;
    std::string deleted_kind;
    if (kind == "project")
    {
        if (dir_exists(project_dir)) { target = project_dir; deleted_kind = "project"; }
    }
    else if (kind == "preset")
    {
        if (dir_exists(preset_dir)) { target = preset_dir; deleted_kind = "preset"; }
    }
    else
    {
        if (dir_exists(preset_dir)) { target = preset_dir; deleted_kind = "preset"; }
        else if (dir_exists(project_dir)) { target = project_dir; deleted_kind = "project"; }
    }

    if (target.empty())
    {
        // Check if this is a read-only built-in starter template
        std::wstring bundled_dir = get_bundled_presets_dir_w(app_root);
        if (!bundled_dir.empty() && dir_exists(bundled_dir + L"\\" + wid))
        {
            out_status = 403;
            return "{\"ok\":false,\"error\":\"Built-in starter templates cannot be deleted\"}";
        }
        out_status = 404;
        return "{\"ok\":false,\"error\":\"Preset or project not found in local AppData library\"}";
    }

    if (!remove_dir_recursive_w(target))
    {
        out_status = 500;
        return "{\"ok\":false,\"error\":\"Failed to delete folder from AppData (file may be in use)\"}";
    }

    auto favs = load_local_favorites(app_root);
    if (favs.erase(id) > 0) save_local_favorites(app_root, favs);

    std::string notify = "{\"reason\":\"companion-delete\",\"id\":" + json_escape(id) + ",\"kind\":" + json_escape(deleted_kind) + "}";
    notify_desktop_app_async(notify);
    return "{\"ok\":true,\"deleted\":true,\"id\":" + json_escape(id) + ",\"kind\":" + json_escape(deleted_kind) + "}";
}

bool read_local_build_json_by_id(const std::wstring& app_root, const std::string& id, const std::string& kind_hint,
                                 std::string& out_build_raw, std::string& out_name)
{
    if (!is_safe_path_segment(id)) return false;
    std::wstring wid = utf8_to_wide(id);

    auto try_preset_dir = [&](const std::wstring& base) -> bool {
        if (base.empty()) return false;
        std::wstring d = base + L"\\" + wid;
        if (!read_file_utf8(d + L"\\build.json", out_build_raw) || out_build_raw.empty()) return false;
        std::string mr;
        if (read_file_utf8(d + L"\\preset.json", mr))
        {
            JsonVal mv;
            if (parse_json(mr, mv)) out_name = mv.str("name", id);
        }
        if (out_name.empty()) out_name = id;
        return true;
    };

    auto try_project_dir = [&]() -> bool {
        std::wstring d = app_root + L"\\projects\\" + wid;
        if (!read_file_utf8(d + L"\\build.json", out_build_raw) || out_build_raw.empty())
        {
            if (!read_file_utf8(d + L"\\project.json", out_build_raw) || out_build_raw.empty()) return false;
        }
        std::string mr;
        if (read_file_utf8(d + L"\\meta.json", mr))
        {
            JsonVal mv;
            if (parse_json(mr, mv)) out_name = mv.str("name", id);
        }
        if (out_name.empty()) out_name = id;
        return true;
    };

    if (kind_hint == "project")
    {
        if (try_project_dir()) return true;
        if (try_preset_dir(app_root + L"\\presets")) return true;
        return try_preset_dir(get_bundled_presets_dir_w(app_root));
    }
    if (try_preset_dir(app_root + L"\\presets")) return true;
    if (try_preset_dir(get_bundled_presets_dir_w(app_root))) return true;
    return try_project_dir();
}

std::string handle_local_summon(const std::string& body, int& out_status)
{
    JsonVal req;
    if (!parse_json(body, req) || req.type != JsonVal::Object)
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Invalid JSON body\"}";
    }
    std::string id = req.str("id");
    std::string kind = req.str("kind");
    if (id.empty())
    {
        out_status = 400;
        return "{\"ok\":false,\"error\":\"Missing prefab id\"}";
    }
    std::wstring app_root = get_builder_appdata_root_w();
    std::string build_raw, label;
    if (!read_local_build_json_by_id(app_root, id, kind, build_raw, label))
    {
        out_status = 404;
        return "{\"ok\":false,\"error\":\"Build not found in shared AppData library\"}";
    }

    bool ghost = req.boolean("ghost", false);
    bool free_build = req.boolean("freeBuild", !ghost);
    bool allow_partial = req.boolean("allowPartial", true);
    std::string mode = req.str("mode", "in_front_of_player");
    double forward_cm = req.num("forwardCm", 450.0);
    double yaw_offset = req.num("yawOffset", 0.0);
    double z_offset = req.num("zOffset", 0.0);

    std::ostringstream sp;
    sp << "{\"request_id\":\"f6-local-" << (int64_t)std::time(nullptr) << "\""
       << ",\"build_name\":" << json_escape(label)
       << ",\"mode\":" << json_escape(mode)
       << ",\"ghost\":" << (ghost ? "true" : "false")
       << ",\"free_build\":" << (free_build ? "true" : "false")
       << ",\"allow_partial\":" << (allow_partial ? "true" : "false")
       << ",\"forward_cm\":" << fmt_num(forward_cm)
       << ",\"yaw_offset\":" << fmt_num(yaw_offset)
       << ",\"z_offset\":" << fmt_num(z_offset)
       << ",\"build\":" << build_raw
       << "}";
    std::string sp_body = sp.str();
    std::string spawn_resp = spawn_build_off_thread(sp_body);
    JsonVal rdoc;
    if (!parse_json(spawn_resp, rdoc) || !rdoc.boolean("ok", false))
    {
        out_status = 400;
        return spawn_resp;
    }
    int total = (int)rdoc.num("total", 0);
    std::ostringstream out;
    out << "{\"ok\":true,\"name\":" << json_escape(label)
        << ",\"pieceCount\":" << total
        << ",\"ghost\":" << (ghost ? "true" : "false")
        << ",\"source\":\"direct_local\""
        << ",\"dispatched\":" << spawn_resp
        << "}";
    return out.str();
}

std::vector<std::string> extract_required_mod_names_from_build(const JsonVal& build_doc)
{
    std::set<std::string> mods;
    auto scan_arr = [&](const char* key, const char* path_field) {
        const JsonVal* arr = build_doc.get(key);
        if (!arr || arr->type != JsonVal::Array) return;
        for (const auto& el : arr->arr)
        {
            if (el.type != JsonVal::Object) continue;
            std::string root = extract_ue_mod_root(el.str(path_field));
            if (root.empty()) continue;
            size_t slash = root.rfind('/');
            std::string leaf = (slash != std::string::npos) ? root.substr(slash + 1) : root;
            if (!leaf.empty()) mods.insert(leaf);
        }
    };
    scan_arr("pieces", "piece_data_name");
    scan_arr("items", "item_asset_path");
    scan_arr("actors", "class_path");
    return std::vector<std::string>(mods.begin(), mods.end());
}

std::string handle_local_scan(const std::string& body, int& out_status)
{
    JsonVal req;
    std::string mode = "connected";
    double radius_cm = 3500.0;
    if (!body.empty() && parse_json(body, req) && req.type == JsonVal::Object)
    {
        mode = req.str("mode", "connected");
        radius_cm = req.num("radiusCm", 3500.0);
    }
    std::ostringstream cap_req;
    cap_req << "{\"mode\":" << json_escape(mode) << ",\"radius_cm\":" << fmt_num(radius_cm) << "}";
    std::string cap_str = cap_req.str();
    std::string cap_resp = capture_build_off_thread(cap_str);
    JsonVal cdoc;
    if (!parse_json(cap_resp, cdoc) || !cdoc.boolean("ok", false))
    {
        out_status = 404;
        return cap_resp;
    }
    const JsonVal* data = cdoc.get("data");
    auto req_mods = (data && data->type == JsonVal::Object) ? extract_required_mod_names_from_build(*data) : std::vector<std::string>{};
    std::ostringstream os;
    os << "{\"ok\":true,\"count\":" << (int)cdoc.num("count", 0)
       << ",\"instancedCount\":" << (int)cdoc.num("instanced_count", 0)
       << ",\"actorCount\":" << (int)cdoc.num("actor_count", 0)
       << ",\"mode\":" << json_escape(mode)
       << ",\"radiusCm\":" << fmt_num(radius_cm)
       << ",\"isModded\":" << (!req_mods.empty() ? "true" : "false")
       << ",\"requiredMods\":[";
    for (size_t i = 0; i < req_mods.size(); ++i) { if (i) os << ","; os << json_escape(req_mods[i]); }
    os << "]}";
    return os.str();
}

std::string handle_local_export(const std::string& body, int& out_status)
{
    JsonVal req;
    if (!body.empty()) parse_json(body, req);
    std::string mode = req.str("mode", "connected");
    double radius_cm = req.num("radiusCm", 3500.0);
    std::string save_as = req.str("saveAs", "project");
    bool open_in_builder = req.boolean("openInBuilder", false);
    bool auto_sync = req.boolean("autoSyncMissingPaks", true);
    std::string req_name = req.str("name");

    std::ostringstream cap_req;
    cap_req << "{\"mode\":" << json_escape(mode) << ",\"radius_cm\":" << fmt_num(radius_cm) << "}";
    std::string cap_str = cap_req.str();
    std::string cap_resp = capture_build_off_thread(cap_str);
    JsonVal cdoc;
    if (!parse_json(cap_resp, cdoc) || !cdoc.boolean("ok", false))
    {
        out_status = 404;
        return cap_resp;
    }

    // Extract the raw "data":{...} substring verbatim so all pieces/coords stay byte-exact!
    size_t dpos = cap_resp.find("\"data\":");
    if (dpos == std::string::npos)
    {
        out_status = 500;
        return "{\"ok\":false,\"error\":\"Capture response missing data block\"}";
    }
    std::string build_json_raw = cap_resp.substr(dpos + 7);
    if (!build_json_raw.empty() && build_json_raw.back() == '}') build_json_raw.pop_back();

    int piece_count = (int)cdoc.num("count", 0);
    const JsonVal* data = cdoc.get("data");
    auto req_mods = (data && data->type == JsonVal::Object) ? extract_required_mod_names_from_build(*data) : std::vector<std::string>{};
    bool is_modded = !req_mods.empty();

    std::string now_iso = current_iso_utc();
    std::string stamp = now_iso.substr(0, 16);
    for (char& c : stamp) if (c == ':') c = '-';
    std::string scope_hint = (mode == "connected") ? "Building" : (radius_cm > 0 ? (std::to_string((int)std::round(radius_cm / 100.0)) + "m Area") : "World");
    std::string clean_name = !req_name.empty() ? req_name : ("In-Game " + scope_hint + " " + stamp);
    std::string desc = "Exported live from RuneScape: Dragonwilds (" + std::to_string(piece_count) + " pieces)";

    std::wstring app_root = get_builder_appdata_root_w();
    if (app_root.empty())
    {
        out_status = 500;
        return "{\"ok\":false,\"error\":\"Builder AppData folder unavailable\"}";
    }

    // Read author displayName from config.json if present
    std::string author = "In-Game Export";
    std::string cfg_raw;
    if (read_file_utf8(app_root + L"\\config.json", cfg_raw))
    {
        JsonVal cfg_doc;
        if (parse_json(cfg_raw, cfg_doc))
        {
            if (const JsonVal* prof = cfg_doc.get("profile"); prof && prof->type == JsonVal::Object)
            {
                std::string dn = prof->str("displayName");
                if (!dn.empty()) author = dn;
            }
        }
    }

    auto build_req_mods_json = [&]() {
        std::ostringstream rm;
        rm << "[";
        for (size_t i = 0; i < req_mods.size(); ++i)
        {
            if (i) rm << ",";
            rm << "{\"kit_name\":" << json_escape(req_mods[i]) << "}";
        }
        rm << "]";
        return rm.str();
    };
    std::string req_mods_json = build_req_mods_json();

    auto pick_unique_slug = [](const std::wstring& parent_dir, const std::string& base_slug) {
        std::string cand = base_slug;
        int suffix = 2;
        while (GetFileAttributesW((parent_dir + L"\\" + utf8_to_wide(cand)).c_str()) != INVALID_FILE_ATTRIBUTES)
        {
            cand = base_slug + "-" + std::to_string(suffix++);
        }
        return cand;
    };

    std::string base_slug = sanitize_slug_ascii(clean_name, "in-game-build");
    std::string preset_id, project_id;

    if (save_as == "preset" || save_as == "both")
    {
        std::wstring pdir_parent = app_root + L"\\presets";
        ensure_dir_recursive_w(pdir_parent);
        preset_id = pick_unique_slug(pdir_parent, base_slug);
        std::wstring pdir = pdir_parent + L"\\" + utf8_to_wide(preset_id);
        ensure_dir_recursive_w(pdir);

        std::ostringstream pm;
        pm << "{\"schema\":\"RSDWBaseBuilder.Preset.v1\""
           << ",\"id\":" << json_escape(preset_id)
           << ",\"name\":" << json_escape(clean_name)
           << ",\"description\":" << json_escape(desc)
           << ",\"author\":" << json_escape(author)
           << ",\"version\":\"1.0.0\""
           << ",\"tags\":[\"in-game-export\"," << (is_modded ? "\"modded\"" : "\"vanilla\"") << "]"
           << ",\"downloaded\":false,\"source_origin\":\"in-game-export\""
           << ",\"created_at_utc\":" << json_escape(now_iso)
           << ",\"updated_at_utc\":" << json_escape(now_iso)
           << ",\"stats\":{\"total_pieces\":" << piece_count << ",\"building_pieces\":" << piece_count
           << ",\"items\":0,\"actors\":0,\"vanilla_count\":" << (is_modded ? 0 : piece_count)
           << ",\"modded_count\":" << (is_modded ? piece_count : 0) << "}"
           << ",\"required_mods\":" << req_mods_json
           << "}";
        write_file_utf8_atomic(pdir + L"\\build.json", build_json_raw);
        write_file_utf8_atomic(pdir + L"\\preset.json", pm.str());
    }

    if (save_as == "project" || save_as == "both")
    {
        std::wstring pr_parent = app_root + L"\\projects";
        ensure_dir_recursive_w(pr_parent);
        project_id = pick_unique_slug(pr_parent, base_slug);
        std::wstring prdir = pr_parent + L"\\" + utf8_to_wide(project_id);
        ensure_dir_recursive_w(prdir);

        std::ostringstream prm;
        prm << "{\"schema\":\"RSDWBaseBuilder.ProjectMeta.v1\""
            << ",\"id\":" << json_escape(project_id)
            << ",\"name\":" << json_escape(clean_name)
            << ",\"description\":" << json_escape(desc)
            << ",\"mode\":\"free\""
            << ",\"piece_count\":" << piece_count
            << ",\"required_mods\":" << req_mods_json
            << ",\"is_modded\":" << (is_modded ? "true" : "false")
            << ",\"cover_file\":\"\",\"source_path\":\"\""
            << ",\"created_at_utc\":" << json_escape(now_iso)
            << ",\"updated_at_utc\":" << json_escape(now_iso)
            << "}";
        write_file_utf8_atomic(prdir + L"\\build.json", build_json_raw);
        write_file_utf8_atomic(prdir + L"\\project.json", build_json_raw);
        write_file_utf8_atomic(prdir + L"\\meta.json", prm.str());
    }

    // Notify desktop app asynchronously if open so Presets & Projects update in real time!
    std::ostringstream notify;
    notify << "{\"reason\":\"companion-export\""
           << ",\"name\":" << json_escape(clean_name)
           << ",\"pieceCount\":" << piece_count
           << ",\"saveAs\":" << json_escape(save_as)
           << ",\"presetId\":" << json_escape(preset_id)
           << ",\"projectId\":" << json_escape(project_id)
           << ",\"openInBuilder\":" << (open_in_builder ? "true" : "false")
           << ",\"autoSyncMissingPaks\":" << (auto_sync ? "true" : "false")
           << ",\"requiredMods\":[";
    for (size_t i = 0; i < req_mods.size(); ++i) { if (i) notify << ","; notify << json_escape(req_mods[i]); }
    notify << "]}";
    notify_desktop_app_async(notify.str());

    std::ostringstream out;
    out << "{\"ok\":true,\"source\":\"direct_appdata\""
        << ",\"name\":" << json_escape(clean_name)
        << ",\"pieceCount\":" << piece_count
        << ",\"isModded\":" << (is_modded ? "true" : "false")
        << ",\"saveAs\":" << json_escape(save_as)
        << ",\"requiredMods\":[";
    for (size_t i = 0; i < req_mods.size(); ++i) { if (i) out << ","; out << json_escape(req_mods[i]); }
    out << "],\"preset\":" << (preset_id.empty() ? "null" : ("{\"id\":" + json_escape(preset_id) + ",\"name\":" + json_escape(clean_name) + "}"))
        << ",\"project\":" << (project_id.empty() ? "null" : ("{\"id\":" + json_escape(project_id) + ",\"name\":" + json_escape(clean_name) + "}"))
        << "}";
    return out.str();
}
