# Builds the Windows app icon using native System.Drawing. No extra binaries,
# third-party images or external font files are needed.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$projectRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $projectRoot 'build'
New-Item -ItemType Directory -Path $target -Force | Out-Null

$bitmap = [System.Drawing.Bitmap]::new(256, 256, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.Clear([System.Drawing.Color]::Transparent)

function RoundedPath([single]$x, [single]$y, [single]$width, [single]$height, [single]$radius) {
    $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $diameter = $radius * 2
    $path.AddArc($x, $y, $diameter, $diameter, 180, 90)
    $path.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
    $path.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    return $path
}

$outer = RoundedPath 7 7 242 242 54
$gradient = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    [System.Drawing.Point]::new(14, 18),
    [System.Drawing.Point]::new(244, 244),
    [System.Drawing.Color]::FromArgb(255, 87, 161, 255),
    [System.Drawing.Color]::FromArgb(255, 28, 67, 136)
)
$graphics.FillPath($gradient, $outer)

$border = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(195, 188, 230, 255), 3)
$graphics.DrawPath($border, $outer)

$shine = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(24, 255, 255, 255))
$inner = RoundedPath 15 16 225 110 39
$graphics.FillPath($shine, $inner)

$heights = @(26, 42, 71, 103, 66, 132, 66, 103, 71, 42, 26)
for ($index = 0; $index -lt $heights.Length; $index++) {
    $height = [single]$heights[$index]
    $x = [single](49 + $index * 15)
    $y = [single](128 - $height / 2)
    $bar = RoundedPath $x $y 10 $height 5
    $shade = if ($index -ge 4 -and $index -le 6) {
        [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
    } else {
        [System.Drawing.Color]::FromArgb(242, 208, 236, 255)
    }
    $brush = [System.Drawing.SolidBrush]::new($shade)
    $graphics.FillPath($brush, $bar)
    $brush.Dispose()
    $bar.Dispose()
}

$inner.Dispose()
$shine.Dispose()
$border.Dispose()
$gradient.Dispose()
$outer.Dispose()
$graphics.Dispose()

$png = Join-Path $target 'icon.png'
$ico = Join-Path $target 'icon.ico'
$bitmap.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()

$pngData = [System.IO.File]::ReadAllBytes($png)
$stream = [System.IO.File]::Create($ico)
$writer = [System.IO.BinaryWriter]::new($stream)
try {
    $writer.Write([uint16]0)  # reserved
    $writer.Write([uint16]1)  # icon
    $writer.Write([uint16]1)  # one 256x256 frame
    $writer.Write([byte]0)    # zero indicates 256 pixels
    $writer.Write([byte]0)
    $writer.Write([byte]0)    # palette
    $writer.Write([byte]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$pngData.Length)
    $writer.Write([uint32]22)
    $writer.Write($pngData)
}
finally {
    $writer.Dispose()
}
Write-Output "Created $png and $ico"
