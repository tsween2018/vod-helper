$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $csc)) {
  throw "C# compiler not found at $csc"
}

# Generate icon if missing
$ico = Join-Path $PSScriptRoot 'vod-helper.ico'
if (-not (Test-Path $ico)) {
  & (Join-Path $PSScriptRoot 'make-icon.ps1')
}

$src = Join-Path $PSScriptRoot 'VODHelper.cs'
$outExe = Join-Path $root 'VODHelper.exe'

& $csc /nologo /target:winexe /optimize+ "/win32icon:$ico" "/out:$outExe" /r:System.Windows.Forms.dll /r:System.dll $src
if ($LASTEXITCODE -ne 0) {
  throw "Failed to compile VODHelper.exe"
}

Write-Output "Built: $outExe"
