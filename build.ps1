$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$Pkg = Get-Content (Join-Path $Root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$Version = $Pkg.version

Write-Host "=== Building PearEdit v$Version (Tauri 2.x x86_64-pc-windows-msvc) ==="

Write-Host "[1/4] Building frontend bundle (TypeScript + Vite)..."
npm run build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }

Write-Host "[2/4] Running Rust encoding & atomic-save unit tests..."
Push-Location (Join-Path $Root "src-tauri")
cargo test --lib
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Rust unit tests failed." }
Pop-Location

Write-Host "[3/4] Compiling Tauri 2.x Windows binary & LZMA NSIS installer..."
npx --yes @tauri-apps/cli@2 build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "Tauri build failed." }

Write-Host "[4/4] Packaging release artifacts & checksums..."
$ReleaseDir = Join-Path $Root "release"
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null

$BuiltExe = Join-Path $Root "src-tauri\target\release\PearEdit.exe"
$NsisDir = Join-Path $Root "src-tauri\target\release\bundle\nsis"
$NsisSetup = Get-ChildItem $NsisDir -Filter "*-setup.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1

if (-not (Test-Path $BuiltExe)) { throw "Missing compiled binary: $BuiltExe" }
if (-not $NsisSetup) { throw "Missing NSIS installer in: $NsisDir" }

$PortableExe = Join-Path $ReleaseDir "PearEdit-Win11-Portable-v$Version-x64.exe"
$SetupExe = Join-Path $ReleaseDir "PearEdit-Win11-Setup-v$Version-x64.exe"

Copy-Item $BuiltExe -Destination $PortableExe -Force
Copy-Item $NsisSetup.FullName -Destination $SetupExe -Force

$ChecksumLines = @("# PearEdit v$Version Windows Checksums (MD5 / SHA256)")
foreach ($filePath in @($SetupExe, $PortableExe)) {
    $name = Split-Path $filePath -Leaf
    $size = (Get-Item $filePath).Length
    $md5 = (Get-FileHash $filePath -Algorithm MD5).Hash
    $sha = (Get-FileHash $filePath -Algorithm SHA256).Hash
    $ChecksumLines += "$md5  $name  ($size bytes | SHA256: $sha)"
}
Set-Content -Path (Join-Path $ReleaseDir "CHECKSUMS-v$Version.txt") -Value $ChecksumLines -Encoding UTF8

Write-Host ""
Write-Host "=== PearEdit v$Version BUILD SUCCEEDED ==="
Get-ChildItem $ReleaseDir -File | Select-Object Name, Length, LastWriteTime
