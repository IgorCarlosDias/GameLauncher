# ============================================================================
# GameLauncher - Build do Instalador Windows (.exe via Inno Setup 6)
# ============================================================================
param(
    [string]$NodeVersion = "22.14.0",
    [switch]$SkipFrontendBuild,
    [switch]$SkipCSharpBuild
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location -Path $root

$pkg = Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json
$version = $pkg.version
Write-Host "=== GameLauncher Windows Installer Builder v$version ===" -ForegroundColor Cyan

# 1. Compila binarios C# (GameLauncher.exe e backend/syscontrol.exe)
if (-not $SkipCSharpBuild) {
    Write-Host "[1/6] Compilando binarios C#..." -ForegroundColor Yellow
    & (Join-Path $root "build.ps1") -Target All
}

# 2. Compila o frontend (frontend/dist)
if (-not $SkipFrontendBuild) {
    Write-Host "[2/6] Compilando frontend..." -ForegroundColor Yellow
    Push-Location (Join-Path $root "frontend")
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "Falha no build do frontend." }
    } finally {
        Pop-Location
    }
}

# 3. Prepara pasta de staging limpa
Write-Host "[3/6] Preparando staging..." -ForegroundColor Yellow
$buildDir = Join-Path $root "build-installer"
$stageDir = Join-Path $buildDir "stage"
if (Test-Path $stageDir) {
    Remove-Item -Path $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "runtime") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "backend") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "frontend\dist") -Force | Out-Null

# Arquivos da raiz
$rootFiles = @(
    "GameLauncher.exe",
    "app.ico",
    "package.json",
    ".env.example",
    "start-gamelauncher.ps1",
    "stop-gamelauncher.ps1",
    "setup-firewall.ps1",
    "setup-autostart.ps1",
    "start-hidden.vbs"
)
foreach ($f in $rootFiles) {
    $src = Join-Path $root $f
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination $stageDir -Force
    }
}

# Frontend compilado
Copy-Item -Path (Join-Path $root "frontend\dist\*") -Destination (Join-Path $stageDir "frontend\dist") -Recurse -Force

# Backend (codigo fonte + syscontrol.exe + dependencias de producao limpas)
$backendFiles = @(
    "package.json",
    "package-lock.json",
    "server.js",
    "database.js",
    "import-amd.js",
    "syscontrol.exe",
    ".env.example",
    "playtime.example.json"
)
foreach ($f in $backendFiles) {
    $src = Join-Path $root "backend\$f"
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination (Join-Path $stageDir "backend") -Force
    }
}
foreach ($dir in @("lib", "services")) {
    Copy-Item -Path (Join-Path $root "backend\$dir") -Destination (Join-Path $stageDir "backend\$dir") -Recurse -Force
}
New-Item -ItemType Directory -Path (Join-Path $stageDir "backend\covers") -Force | Out-Null

Write-Host "[4/6] Instalando dependencias de producao do backend..." -ForegroundColor Yellow
Push-Location (Join-Path $stageDir "backend")
try {
    npm install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "Falha ao instalar dependencias de producao do backend." }
} finally {
    Pop-Location
}

# 5. Baixa/copia Node.js portatil (node.exe x64)
Write-Host "[5/6] Preparando Node.js portatil v$NodeVersion..." -ForegroundColor Yellow
$cacheDir = Join-Path $buildDir "cache"
New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
$nodeZip = Join-Path $cacheDir "node-v$NodeVersion-win-x64.zip"
$nodeExtract = Join-Path $cacheDir "node-v$NodeVersion-win-x64"
$cachedNodeExe = Join-Path $nodeExtract "node.exe"

if (-not (Test-Path $cachedNodeExe)) {
    $url = "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip"
    Write-Host "Baixando $url ..." -ForegroundColor Gray
    Invoke-WebRequest -Uri $url -OutFile $nodeZip -UseBasicParsing
    Expand-Archive -Path $nodeZip -DestinationPath $cacheDir -Force
}
Copy-Item -Path $cachedNodeExe -Destination (Join-Path $stageDir "runtime\node.exe") -Force

# 6. Compila o instalador via Inno Setup 6 (ISCC.exe)
Write-Host "[6/6] Compilando instalador com Inno Setup..." -ForegroundColor Yellow
$isccCandidates = @(
    (Get-Command "ISCC.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles}\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) }

$iscc = $isccCandidates | Select-Object -First 1
if (-not $iscc) {
    throw "Inno Setup 6 (ISCC.exe) nao encontrado. Instale via: winget install JRSoftware.InnoSetup"
}

$distRelease = Join-Path $root "dist-release"
New-Item -ItemType Directory -Path $distRelease -Force | Out-Null
$issFile = Join-Path $root "installer\GameLauncher.iss"

& $iscc "/DMyAppVersion=$version" "/DStageDir=$stageDir" "/DOutputDirPath=$distRelease" $issFile
if ($LASTEXITCODE -ne 0) { throw "Falha na compilacao do Inno Setup." }

$outExe = Join-Path $distRelease "GameLauncher-Setup-v$version-win64.exe"
$hash = (Get-FileHash -Path $outExe -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path -Leaf $outExe)" | Set-Content -Path "$outExe.sha256" -Encoding Ascii

Write-Host ""
Write-Host "[OK] Instalador gerado: $outExe" -ForegroundColor Green
Write-Host "[OK] SHA-256: $hash" -ForegroundColor Green
