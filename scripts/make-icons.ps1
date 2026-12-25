# Genera iconos Android, splash screens e icono web desde public/logo.svg.
# Rasteriza el SVG con Microsoft Edge en modo headless (viene con Windows 11).
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = Split-Path $PSScriptRoot -Parent
$svgPath = Join-Path $root "public\logo.svg"
$resDir = Join-Path $root "android\app\src\main\res"
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { $edge = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe" }
if (-not (Test-Path $svgPath)) { Write-Error "No se encontró el logo: $svgPath" }
if (-not (Test-Path $edge)) { Write-Error "Se necesita Microsoft Edge para rasterizar el SVG." }

# Paleta del logo
$charcoal = [System.Drawing.Color]::FromArgb(255, 20, 20, 21)   # #141415 (fondo de la app)
$white    = [System.Drawing.Color]::White

# ---- 1. Rasterizar el SVG a un PNG maestro transparente de 1024 px ----
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("ppm-icons-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
$svgUri = ([System.Uri]$svgPath).AbsoluteUri
$html = "<html><body style='margin:0;background:transparent'><img src='$svgUri' style='width:1024px;height:1024px;display:block'></body></html>"
$htmlPath = Join-Path $tmp "logo.html"
Set-Content -Path $htmlPath -Value $html -Encoding utf8
$masterPath = Join-Path $tmp "master.png"
$args = @("--headless=new", "--disable-gpu", "--hide-scrollbars", "--user-data-dir=$tmp\profile",
          "--default-background-color=00000000", "--window-size=1024,1024",
          "--screenshot=$masterPath", ([System.Uri]$htmlPath).AbsoluteUri)
Start-Process -FilePath $edge -ArgumentList $args -Wait -NoNewWindow | Out-Null
if (-not (Test-Path $masterPath)) { Write-Error "Edge no generó el PNG maestro." }
$logo = [System.Drawing.Image]::FromFile($masterPath)

function New-Canvas([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    return @($bmp, $g)
}

function Save-Png($bmp, [string]$path) {
    $dir = Split-Path $path -Parent
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
}

function Get-RoundRect([float]$x, [float]$y, [float]$s, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $s - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $s - $d, $y + $s - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $s - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

# Placa blanca (cuadrada redondeada o círculo) con el logo centrado
function Make-Tile([int]$size, [string]$path, [bool]$round) {
    $bmp, $g = New-Canvas $size $size
    $brush = New-Object System.Drawing.SolidBrush($white)
    if ($round) { $g.FillEllipse($brush, 0, 0, $size, $size) }
    else { $g.FillPath($brush, (Get-RoundRect 0 0 $size ($size * 0.22))) }
    $inner = [int]($size * ($(if ($round) { 0.78 } else { 0.86 })))
    $off = [int](($size - $inner) / 2)
    $g.DrawImage($logo, $off, $off, $inner, $inner)
    $g.Dispose(); Save-Png $bmp $path; $bmp.Dispose()
}

# Foreground adaptativo: logo dentro de la zona segura (66%) sobre transparente
function Make-Foreground([int]$size, [string]$path) {
    $bmp, $g = New-Canvas $size $size
    $inner = [int]($size * 0.70)
    $off = [int](($size - $inner) / 2)
    $g.DrawImage($logo, $off, $off, $inner, $inner)
    $g.Dispose(); Save-Png $bmp $path; $bmp.Dispose()
}

# Splash: fondo carbón con la placa blanca del logo al centro
function Make-Splash([int]$w, [int]$h, [string]$path) {
    $bmp, $g = New-Canvas $w $h
    $g.Clear($charcoal)
    $tile = [int]([Math]::Min($w, $h) * 0.34)
    $x = [int](($w - $tile) / 2); $y = [int](($h - $tile) / 2)
    $brush = New-Object System.Drawing.SolidBrush($white)
    $g.FillPath($brush, (Get-RoundRect $x $y $tile ($tile * 0.22)))
    $inner = [int]($tile * 0.86)
    $g.DrawImage($logo, $x + [int](($tile - $inner) / 2), $y + [int](($tile - $inner) / 2), $inner, $inner)
    $g.Dispose(); Save-Png $bmp $path; $bmp.Dispose()
}

# ---- Launcher icons ----
$densities = @{ "mdpi" = 48; "hdpi" = 72; "xhdpi" = 96; "xxhdpi" = 144; "xxxhdpi" = 192 }
$fgSizes  = @{ "mdpi" = 108; "hdpi" = 162; "xhdpi" = 216; "xxhdpi" = 324; "xxxhdpi" = 432 }

foreach ($d in $densities.Keys) {
    $s = $densities[$d]
    Make-Tile $s (Join-Path $resDir "mipmap-$d\ic_launcher.png") $false
    Make-Tile $s (Join-Path $resDir "mipmap-$d\ic_launcher_round.png") $true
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

# ---- Icono web ----
Make-Tile 512 (Join-Path $root "public\icon.png") $false
Write-Host "public\icon.png listo (512 px)"

$logo.Dispose()
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Write-Host "Iconos generados correctamente."
