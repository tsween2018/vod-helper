$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$outPath = Join-Path $PSScriptRoot 'vod-helper.ico'
$sizes = @(16, 32, 48, 256)
$pngBlobs = New-Object System.Collections.Generic.List[byte[]]

foreach ($sz in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  # Rounded dark square background
  $pad = [Math]::Max(1, [int]([Math]::Round($sz * 0.05)))
  $w = $sz - ($pad * 2)
  $r = [Math]::Max(3, [int]([Math]::Round($sz * 0.22)))
  $d = $r * 2

  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($pad, $pad, $d, $d, 180, 90)
  $path.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
  $path.AddArc($pad + $w - $d, $pad + $w - $d, $d, $d, 0, 90)
  $path.AddArc($pad, $pad + $w - $d, $d, $d, 90, 90)
  $path.CloseFigure()

  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 0)),
    (New-Object System.Drawing.Point($sz, $sz)),
    [System.Drawing.Color]::FromArgb(255, 28, 31, 41),
    [System.Drawing.Color]::FromArgb(255, 13, 15, 20)
  )
  $g.FillPath($bgBrush, $path)

  # Subtle amber border
  $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 245, 158, 11), [Math]::Max(1.0, $sz * 0.04))
  $g.DrawPath($borderPen, $path)

  # Amber play triangle
  $pts = @(
    (New-Object System.Drawing.PointF(($sz * 0.35), ($sz * 0.27))),
    (New-Object System.Drawing.PointF(($sz * 0.74), ($sz * 0.50))),
    (New-Object System.Drawing.PointF(($sz * 0.35), ($sz * 0.73)))
  )
  $triBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(($sz * 0.3), ($sz * 0.25))),
    (New-Object System.Drawing.PointF(($sz * 0.75), ($sz * 0.75))),
    [System.Drawing.Color]::FromArgb(255, 251, 191, 36),
    [System.Drawing.Color]::FromArgb(255, 234, 88, 12)
  )
  $g.FillPolygon($triBrush, $pts)

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngBlobs.Add($ms.ToArray())

  $ms.Dispose()
  $triBrush.Dispose()
  $borderPen.Dispose()
  $bgBrush.Dispose()
  $path.Dispose()
  $g.Dispose()
  $bmp.Dispose()
}

# Write multi-resolution PNG-in-ICO container
$fs = [System.IO.File]::Open($outPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
# ICONDIR header
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$sizes.Count)

$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $sz = $sizes[$i]
  $blob = $pngBlobs[$i]
  $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
  $bw.Write($dim)         # width
  $bw.Write($dim)         # height
  $bw.Write([byte]0)      # color palette
  $bw.Write([byte]0)      # reserved
  $bw.Write([UInt16]1)    # color planes
  $bw.Write([UInt16]32)   # bpp
  $bw.Write([UInt32]$blob.Length)
  $bw.Write([UInt32]$offset)
  $offset += $blob.Length
}
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $bw.Write($pngBlobs[$i])
}
$bw.Close()
$fs.Close()
Write-Output "Generated icon: $outPath"
