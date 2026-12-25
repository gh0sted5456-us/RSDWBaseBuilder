# Generates branded 24-bit Windows BMP artwork for the stylized NSIS installer:
#   desktop/build/installerSidebar.bmp (164 x 314)
#   desktop/build/installerHeader.bmp  (150 x 57)
Add-Type -AssemblyName System.Drawing

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logoPath = Join-Path $repoRoot "website\shared\assets\logo.png"
$buildDir = Join-Path $repoRoot "desktop\build"
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null

$logo = [System.Drawing.Image]::FromFile($logoPath)

function Save-Bmp24($bmp, $outPath) {
  $bmp24 = New-Object System.Drawing.Bitmap($bmp.Width, $bmp.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g2 = [System.Drawing.Graphics]::FromImage($bmp24)
  $g2.DrawImage($bmp, 0, 0, $bmp.Width, $bmp.Height)
  $g2.Dispose()
  $bmp24.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $bmp24.Dispose()
}

# 1. Sidebar (164 x 314) — Dark Obsidian Blueprint + Brushed Gold Accent + RSDW Logo
$sw = 164; $sh = 314
$side = New-Object System.Drawing.Bitmap($sw, $sh)
$g = [System.Drawing.Graphics]::FromImage($side)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

$bgGrad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 0)),
  (New-Object System.Drawing.Point($sw, $sh)),
  [System.Drawing.Color]::FromArgb(14, 18, 27),
  [System.Drawing.Color]::FromArgb(24, 31, 46)
)
$g.FillRectangle($bgGrad, 0, 0, $sw, $sh)

# Subtle architectural blueprint grid
$gridPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(18, 230, 194, 120), 1)
for ($x = 16; $x -lt $sw; $x += 20) { $g.DrawLine($gridPen, $x, 0, $x, $sh) }
for ($y = 16; $y -lt $sh; $y += 20) { $g.DrawLine($gridPen, 0, $y, $sw, $y) }

# Warm radial glow behind logo
$glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
$glowPath.AddEllipse(18, 26, 128, 128)
$glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
$glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(72, 230, 194, 120)
$glowBrush.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 230, 194, 120))
$g.FillPath($glowBrush, $glowPath)

# Gold right edge trim
$goldPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(190, 226, 186, 108), 2)
$g.DrawLine($goldPen, $sw - 1, 0, $sw - 1, $sh)

# Centered RSDW logo
$g.DrawImage($logo, 34, 42, 96, 96)

# Title & tagline
$fTitle = New-Object System.Drawing.Font("Segoe UI", 12, [System.Drawing.FontStyle]::Bold)
$fSub   = New-Object System.Drawing.Font("Segoe UI", 8.5, [System.Drawing.FontStyle]::Regular)
$fSmall = New-Object System.Drawing.Font("Segoe UI", 7.5, [System.Drawing.FontStyle]::Regular)
$bGold  = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 202, 128))
$bText  = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(238, 242, 248))
$bMuted = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(148, 163, 184))
$sfCenter = New-Object System.Drawing.StringFormat
$sfCenter.Alignment = [System.Drawing.StringAlignment]::Center

$g.DrawString("RSDW", $fTitle, $bGold, [System.Drawing.RectangleF]::new(8, 152, $sw - 16, 24), $sfCenter)
$g.DrawString("BASE BUILDER", $fTitle, $bText, [System.Drawing.RectangleF]::new(8, 173, $sw - 16, 24), $sfCenter)

$rulePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 226, 186, 108), 1)
$g.DrawLine($rulePen, 34, 204, $sw - 34, 204)

$g.DrawString("Offline 3D Studio`n& In-Game Companion", $fSub, $bMuted, [System.Drawing.RectangleF]::new(10, 214, $sw - 20, 40), $sfCenter)
$g.DrawString("Community Fork`nMIT Open Source", $fSmall, $bMuted, [System.Drawing.RectangleF]::new(10, 272, $sw - 20, 32), $sfCenter)

Save-Bmp24 $side (Join-Path $buildDir "installerSidebar.bmp")
$g.Dispose(); $side.Dispose()

# 2. Header Banner (150 x 57) — Dark Slate + Gold Accent + Crisp RSDW Icon
$hw = 150; $hh = 57
$head = New-Object System.Drawing.Bitmap($hw, $hh)
$gh = [System.Drawing.Graphics]::FromImage($head)
$gh.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$gh.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$gh.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

$hGrad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 0)),
  (New-Object System.Drawing.Point($hw, $hh)),
  [System.Drawing.Color]::FromArgb(16, 21, 31),
  [System.Drawing.Color]::FromArgb(26, 34, 50)
)
$gh.FillRectangle($hGrad, 0, 0, $hw, $hh)
$gh.DrawLine($goldPen, 0, $hh - 1, $hw, $hh - 1)
$gh.DrawImage($logo, 10, 8, 40, 40)

$fHead1 = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$fHead2 = New-Object System.Drawing.Font("Segoe UI", 7.5, [System.Drawing.FontStyle]::Regular)
$gh.DrawString("RSDW Builder", $fHead1, $bGold, 56, 12)
$gh.DrawString("Desktop Setup", $fHead2, $bText, 56, 30)

Save-Bmp24 $head (Join-Path $buildDir "installerHeader.bmp")
$gh.Dispose(); $head.Dispose(); $logo.Dispose()

Write-Host "Generated installerSidebar.bmp (164x314) and installerHeader.bmp (150x57) in $buildDir"
