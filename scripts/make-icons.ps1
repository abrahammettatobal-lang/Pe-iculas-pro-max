# Genera iconos Android, splash screens y favicon desde el logo.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = Split-Path $PSScriptRoot -Parent
$logoPath = Join-Path $root "Gemini_Generated_Image_hg5t9thg5t9thg5t.png"
$resDir = Join-Path $root "android\app\src\main\res"

if (-not (Test-Path $logoPath)) { Write-Error "No se encontró el logo: $logoPath" }

$logo = [System.Drawing.Image]::FromFile($logoPath)

function New-Canvas([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    return @($bmp, $g)
}

function Save-Png($bmp, [string]$path) {
    $dir = Split-Path $path -Parent
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
}

# Icono circular (recorta el logo en círculo, con transparencia en las esquinas)
function Make-CircleIcon([int]$size, [string]$path) {
    $bmp, $g = New-Canvas $size $size
    $clip = New-Object System.Drawing.Drawing2D.GraphicsPath
    $clip.AddEllipse(0, 0, $size, $size)
    $g.SetClip($clip)
    $g.DrawImage($logo, 0, 0, $size, $size)
    $g.Dispose()
    Save-Png $bmp $path
    $bmp.Dispose()
}

# Foreground adaptativo: logo circular centrado (~62%) sobre lienzo transparente
function Make-Foreground([int]$size, [string]$path) {
    $bmp, $g = New-Canvas $size $size
    $inner = [int]($size * 0.62)
    $off = [int](($size - $inner) / 2)
    $clip = New-Object System.Drawing.Drawing2D.GraphicsPath
    $clip.AddEllipse($off, $off, $inner, $inner)
    $g.SetClip($clip)
    $g.DrawImage($logo, $off, $off, $inner, $inner)
    $g.Dispose()
    Save-Png $bmp $path
    $bmp.Dispose()
}

# Splash: fondo oscuro con logo centrado
function Make-Splash([int]$w, [int]$h, [string]$path) {
    $bmp, $g = New-Canvas $w $h
    $bg = [System.Drawing.Color]::FromArgb(255, 13, 15, 20)
    $g.Clear($bg)
    $min = [Math]::Min($w, $h)
    $logoSize = [int]($min * 0.5)
    $x = [int](($w - $logoSize) / 2)
    $y = [int](($h - $logoSize) / 2)
    $clip = New-Object System.Drawing.Drawing2D.GraphicsPath
    $clip.AddEllipse($x, $y, $logoSize, $logoSize)
    $g.SetClip($clip)
    $g.DrawImage($logo, $x, $y, $logoSize, $logoSize)
    $g.Dispose()
    Save-Png $bmp $path
    $bmp.Dispose()
}

# ---- Launcher icons ----
$densities = @{ "mdpi" = 48; "hdpi" = 72; "xhdpi" = 96; "xxhdpi" = 144; "xxxhdpi" = 192 }
$fgSizes  = @{ "mdpi" = 108; "hdpi" = 162; "xhdpi" = 216; "xxhdpi" = 324; "xxxhdpi" = 432 }

foreach ($d in $densities.Keys) {
    $s = $densities[$d]
    Make-CircleIcon $s (Join-Path $resDir "mipmap-$d\ic_launcher.png")
    Make-CircleIcon $s (Join-Path $resDir "mipmap-$d\ic_launcher_round.png")
    Make-Foreground $fgSizes[$d] (Join-Path $resDir "mipmap-$d\ic_launcher_foreground.png")
    Write-Host "mipmap-$d listo ($s px)"
}

# ---- Splash screens (mismas dimensiones que las existentes) ----
$splashFiles = Get-ChildItem -Path $resDir -Recurse -Filter "splash.png"
foreach ($f in $splashFiles) {
    $existing = [System.Drawing.Image]::FromFile($f.FullName)
    $w = $existing.Width; $h = $existing.Height
    $existing.Dispose()
    Make-Splash $w $h $f.FullName
    Write-Host "splash $($f.Directory.Name) listo (${w}x${h})"
}

# ---- Favicon / icono web ----
Make-CircleIcon 512 (Join-Path $root "public\icon.png")
Write-Host "public\icon.png listo (512 px)"

$logo.Dispose()
Write-Host "Iconos generados correctamente."
