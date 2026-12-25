// ============================================================================
// rsdw_slideshow.dll — Native Win32 x86 Unicode NSIS Plugin
// ============================================================================
// Renders a hardware-smooth 60 FPS double-buffered GDI+ crossfade slideshow
// inside NSIS MUI_PAGE_INSTFILES right below the progress bar, synchronized
// with live installation progress (PBM_GETPOS) and automatically yielding if
// the user clicks "Show details".
// ============================================================================

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <commctrl.h>
#include <objidl.h>
#include <gdiplus.h>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#pragma comment(lib, "gdiplus.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")

namespace {

enum NSPIM {
    NSPIM_UNLOAD = 0,
    NSPIM_GUIUNLOAD = 1
};

typedef UINT_PTR (__cdecl *NSISPLUGINCALLBACK)(enum NSPIM);

struct stack_t {
    stack_t* next;
    wchar_t text[1];
};

struct extra_parameters {
    void* exec_flags;
    int (__stdcall *ExecuteCodeSegment)(int pos, HWND hwndProgress);
    void (__stdcall *validate_filename)(wchar_t* filename);
    int (__stdcall *RegisterPluginCallback)(HMODULE pluginHandle, NSISPLUGINCALLBACK callback);
};

struct SlideItem {
    std::wstring path;
    std::wstring title;
    std::wstring subtitle;
    std::unique_ptr<Gdiplus::Bitmap> bmp; // Pre-scaled 32bpp PARGB (1.06x viewport for smooth Ken Burns)
};

constexpr UINT_PTR kTimerId = 0x5253; // 'RS'
constexpr UINT kTimerIntervalMs = 16; // ~60 FPS
constexpr DWORD kFadeDurationMs = 750;
constexpr DWORD kMinDwellProgressMs = 1250;
constexpr DWORD kAutoAdvanceMs = 3600;
constexpr wchar_t kWndClass[] = L"RSDWInstallerSlideshowCanvas";

HMODULE g_hInst = nullptr;
ULONG_PTR g_gdiToken = 0;
bool g_gdiStarted = false;
bool g_classRegistered = false;

struct SlideshowState {
    HWND hCanvas = nullptr;
    HWND hInner = nullptr;
    HWND hProgress = nullptr;
    HWND hDetailsList = nullptr;
    int width = 0;
    int height = 0;
    float dpiScale = 1.0f;

    HDC hMemDC = nullptr;
    HBITMAP hMemBmp = nullptr;
    HBITMAP hOldBmp = nullptr;

    std::vector<SlideItem> slides;
    int curIdx = 0;
    int nextIdx = -1;
    bool fading = false;
    ULONGLONG slideStartTick = 0;
    ULONGLONG fadeStartTick = 0;
    double lastProgress = 0.0;
    bool yieldedToDetails = false;
};

SlideshowState* g_state = nullptr;

static bool PopString(stack_t** stacktop, std::wstring& out) {
    if (!stacktop || !*stacktop) return false;
    stack_t* th = *stacktop;
    out = th->text;
    *stacktop = th->next;
    GlobalFree(th);
    return true;
}

static std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (n <= 0) return L"";
    std::wstring out(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &out[0], n);
    return out;
}

static std::wstring Trim(const std::wstring& s) {
    size_t a = 0;
    while (a < s.size() && (s[a] == L' ' || s[a] == L'\t' || s[a] == L'\r' || s[a] == L'\n' || s[a] == 0xFEFF)) ++a;
    size_t b = s.size();
    while (b > a && (s[b - 1] == L' ' || s[b - 1] == L'\t' || s[b - 1] == L'\r' || s[b - 1] == L'\n')) --b;
    return s.substr(a, b - a);
}

static void EnsureGdiPlus() {
    if (!g_gdiStarted) {
        Gdiplus::GdiplusStartupInput input;
        if (Gdiplus::GdiplusStartup(&g_gdiToken, &input, nullptr) == Gdiplus::Ok) {
            g_gdiStarted = true;
        }
    }
}

static std::unique_ptr<Gdiplus::Bitmap> LoadAndPrescale(const std::wstring& path, int targetW, int targetH) {
    std::unique_ptr<Gdiplus::Bitmap> src(Gdiplus::Bitmap::FromFile(path.c_str(), FALSE));
    if (!src || src->GetLastStatus() != Gdiplus::Ok || src->GetWidth() == 0 || src->GetHeight() == 0) {
        return nullptr;
    }
    // Pre-scale to 106% of viewport for smooth zero-jitter Ken Burns zoom
    int dstW = std::max(16, (int)std::lround(targetW * 1.06));
    int dstH = std::max(16, (int)std::lround(targetH * 1.06));

    auto dst = std::make_unique<Gdiplus::Bitmap>(dstW, dstH, PixelFormat32bppPARGB);
    if (dst->GetLastStatus() != Gdiplus::Ok) return nullptr;

    double srcAspect = double(src->GetWidth()) / double(src->GetHeight());
    double dstAspect = double(dstW) / double(dstH);
    double cropX = 0.0, cropY = 0.0, cropW = (double)src->GetWidth(), cropH = (double)src->GetHeight();
    if (srcAspect > dstAspect) {
        cropW = cropH * dstAspect;
        cropX = (src->GetWidth() - cropW) * 0.5;
    } else {
        cropH = cropW / dstAspect;
        cropY = (src->GetHeight() - cropH) * 0.4;
    }

    Gdiplus::Graphics g(dst.get());
    g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBicubic);
    g.SetSmoothingMode(Gdiplus::SmoothingModeHighQuality);
    g.SetPixelOffsetMode(Gdiplus::PixelOffsetModeHighQuality);
    g.DrawImage(
        src.get(),
        Gdiplus::RectF(0.0f, 0.0f, (Gdiplus::REAL)dstW, (Gdiplus::REAL)dstH),
        (Gdiplus::REAL)cropX, (Gdiplus::REAL)cropY, (Gdiplus::REAL)cropW, (Gdiplus::REAL)cropH,
        Gdiplus::UnitPixel);
    return dst;
}

static void LoadSlides(SlideshowState* st, const std::wstring& dir) {
    std::wstring manifestPath = dir + L"\\slides.txt";
    std::ifstream in(manifestPath, std::ios::binary);
    if (in) {
        std::string line;
        while (std::getline(in, line)) {
            std::wstring wline = Trim(Utf8ToWide(line));
            if (wline.empty() || wline[0] == L'#') continue;
            size_t p1 = wline.find(L'|');
            std::wstring file = (p1 == std::wstring::npos) ? wline : Trim(wline.substr(0, p1));
            std::wstring title, sub;
            if (p1 != std::wstring::npos) {
                size_t p2 = wline.find(L'|', p1 + 1);
                if (p2 == std::wstring::npos) {
                    title = Trim(wline.substr(p1 + 1));
                } else {
                    title = Trim(wline.substr(p1 + 1, p2 - p1 - 1));
                    sub = Trim(wline.substr(p2 + 1));
                }
            }
            std::wstring full = dir + L"\\" + file;
            auto bmp = LoadAndPrescale(full, st->width, st->height);
            if (bmp) {
                SlideItem item;
                item.path = full;
                item.title = title;
                item.subtitle = sub;
                item.bmp = std::move(bmp);
                st->slides.push_back(std::move(item));
            }
        }
    }

    // Fallback: enumerate slide_*.jpg / *.png if slides.txt wasn't present
    if (st->slides.empty()) {
        WIN32_FIND_DATAW fd{};
        HANDLE hFind = FindFirstFileW((dir + L"\\slide_*.*").c_str(), &fd);
        if (hFind != INVALID_HANDLE_VALUE) {
            std::vector<std::wstring> names;
            do {
                if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
                    names.push_back(fd.cFileName);
                }
            } while (FindNextFileW(hFind, &fd));
            FindClose(hFind);
            std::sort(names.begin(), names.end());
            for (const auto& n : names) {
                auto bmp = LoadAndPrescale(dir + L"\\" + n, st->width, st->height);
                if (bmp) {
                    SlideItem item;
                    item.path = dir + L"\\" + n;
                    item.title = L"RSDW Base Builder";
                    item.bmp = std::move(bmp);
                    st->slides.push_back(std::move(item));
                }
            }
        }
    }
}

static void DrawSlideBitmap(
    Gdiplus::Graphics& g,
    Gdiplus::Bitmap* bmp,
    int viewW,
    int viewH,
    float zoomProgress, // 0.0 -> 1.0
    float alpha)        // 0.0 -> 1.0
{
    if (!bmp || alpha <= 0.002f) return;
    // Subtle Ken Burns zoom: crop window shrinks smoothly from 100% -> 95% of the 106% pre-scaled bitmap
    float z = std::clamp(zoomProgress, 0.0f, 1.0f);
    float factor = 1.0f - 0.048f * z;
    float srcW = (float)bmp->GetWidth() * factor;
    float srcH = (float)bmp->GetHeight() * factor;
    float srcX = ((float)bmp->GetWidth() - srcW) * 0.5f;
    float srcY = ((float)bmp->GetHeight() - srcH) * 0.45f;

    Gdiplus::RectF dstRect(0.0f, 0.0f, (Gdiplus::REAL)viewW, (Gdiplus::REAL)viewH);
    if (alpha >= 0.998f) {
        g.DrawImage(bmp, dstRect, srcX, srcY, srcW, srcH, Gdiplus::UnitPixel);
    } else {
        Gdiplus::ColorMatrix cm = {{
            {1, 0, 0, 0, 0},
            {0, 1, 0, 0, 0},
            {0, 0, 1, 0, 0},
            {0, 0, 0, alpha, 0},
            {0, 0, 0, 0, 1}
        }};
        Gdiplus::ImageAttributes ia;
        ia.SetColorMatrix(&cm, Gdiplus::ColorMatrixFlagsDefault, Gdiplus::ColorAdjustTypeBitmap);
        g.DrawImage(bmp, dstRect, srcX, srcY, srcW, srcH, Gdiplus::UnitPixel, &ia);
    }
}

static void RenderFrame(SlideshowState* st) {
    if (!st || !st->hMemDC || st->slides.empty()) return;

    ULONGLONG now = GetTickCount64();
    float fadeT = 0.0f;
    if (st->fading) {
        float raw = float(now - st->fadeStartTick) / float(kFadeDurationMs);
        if (raw >= 1.0f) {
            st->curIdx = st->nextIdx;
            st->nextIdx = -1;
            st->fading = false;
            st->slideStartTick = now;
            fadeT = 0.0f;
        } else {
            // Smooth cubic Hermite ease-in-out
            fadeT = raw * raw * (3.0f - 2.0f * raw);
        }
    }

    Gdiplus::Graphics g(st->hMemDC);
    g.SetInterpolationMode(Gdiplus::InterpolationModeBilinear);
    g.SetSmoothingMode(Gdiplus::SmoothingModeAntiAlias);
    g.SetTextRenderingHint(Gdiplus::TextRenderingHintClearTypeGridFit);

    // Dark blueprint base fill
    Gdiplus::SolidBrush bg(Gdiplus::Color(255, 14, 18, 28));
    g.FillRectangle(&bg, 0, 0, st->width, st->height);

    // Base slide with continuous Ken Burns motion
    float curZoom = std::clamp(float(now - st->slideStartTick) / 5500.0f, 0.0f, 1.0f);
    DrawSlideBitmap(g, st->slides[st->curIdx].bmp.get(), st->width, st->height, curZoom, 1.0f);

    // Incoming crossfade slide
    if (st->fading && st->nextIdx >= 0 && st->nextIdx < (int)st->slides.size()) {
        float nextZoom = std::clamp(float(now - st->fadeStartTick) / 5500.0f, 0.0f, 1.0f);
        DrawSlideBitmap(g, st->slides[st->nextIdx].bmp.get(), st->width, st->height, nextZoom, fadeT);
    }

    // Sleek dark bottom gradient scrim for captions & pips
    int scrimH = std::max(40, (int)std::lround(52.0f * st->dpiScale));
    Gdiplus::LinearGradientBrush scrim(
        Gdiplus::Point(0, st->height - scrimH),
        Gdiplus::Point(0, st->height),
        Gdiplus::Color(0, 10, 14, 22),
        Gdiplus::Color(232, 10, 14, 22));
    g.FillRectangle(&scrim, 0, st->height - scrimH, st->width, scrimH);

    // Active caption text (smoothly crossfades with slide)
    int captionIdx = (st->fading && fadeT > 0.5f && st->nextIdx >= 0) ? st->nextIdx : st->curIdx;
    float textAlpha = st->fading ? std::abs(fadeT - 0.5f) * 2.0f : 1.0f;
    BYTE aTitle = (BYTE)std::lround(255.0f * std::clamp(textAlpha, 0.0f, 1.0f));
    BYTE aSub = (BYTE)std::lround(220.0f * std::clamp(textAlpha, 0.0f, 1.0f));

    Gdiplus::FontFamily ff(L"Segoe UI");
    Gdiplus::Font titleFont2(&ff, std::max(12.0f, 13.0f * st->dpiScale), Gdiplus::FontStyleBold, Gdiplus::UnitPixel);
    Gdiplus::Font subFont2(&ff, std::max(10.0f, 10.5f * st->dpiScale), Gdiplus::FontStyleRegular, Gdiplus::UnitPixel);

    Gdiplus::SolidBrush titleBrush(Gdiplus::Color(aTitle, 245, 200, 100));
    Gdiplus::SolidBrush subBrush(Gdiplus::Color(aSub, 218, 226, 238));
    Gdiplus::StringFormat sf;
    sf.SetTrimming(Gdiplus::StringTrimmingEllipsisCharacter);
    sf.SetFormatFlags(Gdiplus::StringFormatFlagsNoWrap);

    int padX = (int)std::lround(12.0f * st->dpiScale);
    int pipCount = (int)st->slides.size();
    int pipAreaW = pipCount * (int)std::lround(11.0f * st->dpiScale) + (int)std::lround(20.0f * st->dpiScale);
    float textW = (float)std::max(80, st->width - padX * 2 - pipAreaW);

    const auto& slide = st->slides[captionIdx];
    if (!slide.title.empty()) {
        float ty = (float)(st->height - (int)std::lround(36.0f * st->dpiScale));
        g.DrawString(slide.title.c_str(), -1, &titleFont2, Gdiplus::RectF((float)padX, ty, textW, 20.0f * st->dpiScale), &sf, &titleBrush);
    }
    if (!slide.subtitle.empty()) {
        float sy = (float)(st->height - (int)std::lround(19.0f * st->dpiScale));
        g.DrawString(slide.subtitle.c_str(), -1, &subFont2, Gdiplus::RectF((float)padX, sy, textW, 18.0f * st->dpiScale), &sf, &subBrush);
    }

    // Slide progress indicator pips (bottom-right)
    if (pipCount > 1) {
        int activePip = (st->fading && st->nextIdx >= 0) ? st->nextIdx : st->curIdx;
        float dotR = std::max(3.0f, 3.2f * st->dpiScale);
        float gap = std::max(9.0f, 10.0f * st->dpiScale);
        float startX = (float)st->width - padX - (pipCount - 1) * gap - dotR * 2.0f;
        float cy = (float)st->height - 14.0f * st->dpiScale;
        Gdiplus::SolidBrush activeBrush(Gdiplus::Color(245, 245, 200, 100));
        Gdiplus::SolidBrush idleBrush(Gdiplus::Color(115, 200, 212, 230));
        for (int i = 0; i < pipCount; ++i) {
            float cx = startX + i * gap;
            if (i == activePip) {
                g.FillEllipse(&activeBrush, cx - dotR * 0.25f, cy - dotR * 1.15f, dotR * 2.3f, dotR * 2.3f);
            } else {
                g.FillEllipse(&idleBrush, cx, cy - dotR * 0.85f, dotR * 1.7f, dotR * 1.7f);
            }
        }
    }

    // Crisp gold-accented border matching RSDW Studio palette
    Gdiplus::Pen borderPen(Gdiplus::Color(140, 214, 168, 72), 1.0f);
    g.DrawRectangle(&borderPen, 0, 0, st->width - 1, st->height - 1);
}

static void TickSlideshow(SlideshowState* st) {
    if (!st || !st->hCanvas || st->slides.empty()) return;

    // Yield gracefully if user clicked "Show details"
    if (st->hDetailsList && IsWindowVisible(st->hDetailsList)) {
        if (!st->yieldedToDetails) {
            st->yieldedToDetails = true;
            ShowWindow(st->hCanvas, SW_HIDE);
        }
        return;
    }

    // Read live NSIS progress bar position (0.0 -> 1.0)
    double prog = st->lastProgress;
    if (st->hProgress && IsWindow(st->hProgress)) {
        PBRANGE r{0, 30000};
        SendMessageW(st->hProgress, PBM_GETRANGE, FALSE, (LPARAM)&r);
        int pos = (int)SendMessageW(st->hProgress, PBM_GETPOS, 0, 0);
        if (r.iHigh > r.iLow) {
            prog = std::clamp(double(pos - r.iLow) / double(r.iHigh - r.iLow), 0.0, 1.0);
            st->lastProgress = prog;
        }
    }

    int N = (int)st->slides.size();
    ULONGLONG now = GetTickCount64();
    if (!st->fading && N > 1) {
        ULONGLONG elapsed = now - st->slideStartTick;
        int targetByProgress = std::clamp((int)std::floor(prog * N), 0, N - 1);
        int desiredNext = -1;

        if (targetByProgress > st->curIdx && elapsed >= kMinDwellProgressMs) {
            // Advance one slide at a time for seamless pacing even on fast NVMe drives
            desiredNext = st->curIdx + 1;
        } else if (elapsed >= kAutoAdvanceMs) {
            desiredNext = (st->curIdx + 1) % N;
        }

        if (desiredNext >= 0 && desiredNext != st->curIdx) {
            st->nextIdx = desiredNext;
            st->fading = true;
            st->fadeStartTick = now;
        }
    }

    RenderFrame(st);
    InvalidateRect(st->hCanvas, nullptr, FALSE);
}

static LRESULT CALLBACK CanvasWndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    auto* st = reinterpret_cast<SlideshowState*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    switch (msg) {
        case WM_ERASEBKGND:
            return 1; // Double-buffered, zero flicker
        case WM_TIMER:
            if (wp == kTimerId && st) {
                TickSlideshow(st);
                return 0;
            }
            break;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC hdc = BeginPaint(hwnd, &ps);
            if (st && st->hMemDC) {
                BitBlt(hdc, 0, 0, st->width, st->height, st->hMemDC, 0, 0, SRCCOPY);
            }
            EndPaint(hwnd, &ps);
            return 0;
        }
        case WM_DESTROY:
            KillTimer(hwnd, kTimerId);
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static void DestroySlideshow() {
    if (!g_state) return;
    SlideshowState* st = g_state;
    g_state = nullptr;

    if (st->hCanvas && IsWindow(st->hCanvas)) {
        KillTimer(st->hCanvas, kTimerId);
        SetWindowLongPtrW(st->hCanvas, GWLP_USERDATA, 0);
        DestroyWindow(st->hCanvas);
    }
    if (st->hMemDC) {
        if (st->hOldBmp) SelectObject(st->hMemDC, st->hOldBmp);
        if (st->hMemBmp) DeleteObject(st->hMemBmp);
        DeleteDC(st->hMemDC);
    }
    st->slides.clear();
    delete st;
}

static UINT_PTR __cdecl PluginCallback(enum NSPIM msg) {
    if (msg == NSPIM_GUIUNLOAD || msg == NSPIM_UNLOAD) {
        DestroySlideshow();
        if (msg == NSPIM_UNLOAD && g_gdiStarted) {
            Gdiplus::GdiplusShutdown(g_gdiToken);
            g_gdiStarted = false;
        }
    }
    return 0;
}

static HWND FindInstFilesInnerDialog(HWND hwndParent) {
    HWND child = nullptr;
    while ((child = FindWindowExW(hwndParent, child, L"#32770", nullptr)) != nullptr) {
        HWND hProg = GetDlgItem(child, 1004);
        HWND hList = GetDlgItem(child, 1016);
        if (hProg && hList) return child;
    }
    return nullptr;
}

} // namespace

extern "C" __declspec(dllexport) void __cdecl Start(
    HWND hwndParent,
    int /*string_size*/,
    wchar_t* /*variables*/,
    stack_t** stacktop,
    extra_parameters* extra)
{
    std::wstring slidesDir;
    PopString(stacktop, slidesDir);

    if (extra && extra->RegisterPluginCallback) {
        extra->RegisterPluginCallback(g_hInst, PluginCallback);
    }

    DestroySlideshow();
    if (!hwndParent || slidesDir.empty()) return;

    HWND hInner = FindInstFilesInnerDialog(hwndParent);
    if (!hInner) return;

    HWND hProg = GetDlgItem(hInner, 1004);
    HWND hList = GetDlgItem(hInner, 1016);
    HWND hShowBtn = GetDlgItem(hInner, 1027);
    if (!hList) return;

    // If user already expanded details, don't cover it
    if (IsWindowVisible(hList)) return;

    RECT rcList{}, rcShow{};
    GetWindowRect(hList, &rcList);
    MapWindowPoints(HWND_DESKTOP, hInner, reinterpret_cast<LPPOINT>(&rcList), 2);

    if (hShowBtn && IsWindow(hShowBtn)) {
        GetWindowRect(hShowBtn, &rcShow);
        MapWindowPoints(HWND_DESKTOP, hInner, reinterpret_cast<LPPOINT>(&rcShow), 2);
        if (rcList.top < rcShow.bottom + 6) {
            rcList.top = rcShow.bottom + 6;
        }
    }

    int w = rcList.right - rcList.left;
    int h = rcList.bottom - rcList.top;
    if (w < 120 || h < 60) return;

    EnsureGdiPlus();
    if (!g_gdiStarted) return;

    if (!g_classRegistered) {
        WNDCLASSEXW wc{};
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = CanvasWndProc;
        wc.hInstance = g_hInst;
        wc.lpszClassName = kWndClass;
        wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        if (RegisterClassExW(&wc) || GetLastError() == ERROR_CLASS_ALREADY_EXISTS) {
            g_classRegistered = true;
        }
    }

    auto* st = new SlideshowState();
    st->hInner = hInner;
    st->hProgress = hProg;
    st->hDetailsList = hList;
    st->width = w;
    st->height = h;

    HDC hScreen = GetDC(hInner);
    int dpi = hScreen ? GetDeviceCaps(hScreen, LOGPIXELSX) : 96;
    st->dpiScale = std::max(1.0f, float(dpi) / 96.0f);

    BITMAPINFO bmi{};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h; // top-down DIB
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    st->hMemDC = CreateCompatibleDC(hScreen);
    st->hMemBmp = CreateDIBSection(hScreen, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (hScreen) ReleaseDC(hInner, hScreen);

    if (!st->hMemDC || !st->hMemBmp) {
        g_state = st;
        DestroySlideshow();
        return;
    }
    st->hOldBmp = (HBITMAP)SelectObject(st->hMemDC, st->hMemBmp);

    LoadSlides(st, slidesDir);
    if (st->slides.empty()) {
        g_state = st;
        DestroySlideshow();
        return;
    }

    st->slideStartTick = GetTickCount64();
    RenderFrame(st);

    st->hCanvas = CreateWindowExW(
        0,
        kWndClass,
        L"",
        WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        rcList.left, rcList.top, w, h,
        hInner,
        nullptr,
        g_hInst,
        nullptr);

    if (!st->hCanvas) {
        g_state = st;
        DestroySlideshow();
        return;
    }

    SetWindowLongPtrW(st->hCanvas, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(st));
    SetWindowPos(st->hCanvas, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    SetTimer(st->hCanvas, kTimerId, kTimerIntervalMs, nullptr);
    g_state = st;
}

extern "C" __declspec(dllexport) void __cdecl Stop(
    HWND /*hwndParent*/,
    int /*string_size*/,
    wchar_t* /*variables*/,
    stack_t** /*stacktop*/,
    extra_parameters* /*extra*/)
{
    DestroySlideshow();
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_hInst = hModule;
        DisableThreadLibraryCalls(hModule);
    }
    return TRUE;
}
