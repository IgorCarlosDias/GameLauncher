# ============================================================================
# GameLauncher - Build do Instalador Windows (.NET 8 Self-Contained, Zero Node.js)
# Arquitetura estilo RemotePC Host: Windows Service (Session 0) + Tray Session Agent
# ============================================================================
param(
    [switch]$SkipFrontendBuild,
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location -Path $root

$pkg = Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json
$version = $pkg.version
Write-Host "=== GameLauncher Windows Installer Builder v$version (.NET 8 Zero-Node) ===" -ForegroundColor Cyan

# 1. Executa testes automatizados xUnit antes de empacotar
if (-not $SkipTests) {
    Write-Host "[1/5] Executando testes automatizados (.NET 8 xUnit)..." -ForegroundColor Yellow
    dotnet test (Join-Path $root "host\GameLauncher.Host.sln") -nologo --logger "console;verbosity=minimal"
    if ($LASTEXITCODE -ne 0) { throw "Falha nos testes unitarios/integracao do host C#." }
}

# 2. Compila o frontend web estatico (frontend/dist)
if (-not $SkipFrontendBuild) {
    Write-Host "[2/5] Compilando interface web (frontend/dist)..." -ForegroundColor Yellow
    Push-Location (Join-Path $root "frontend")
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "Falha no build do frontend." }
    } finally {
        Pop-Location
    }
}

# 3. Prepara pasta de staging limpa com binarios .NET 8 Self-Contained (Zero Node.js)
Write-Host "[3/5] Publicando binarios .NET 8 Self-Contained (win-x64)..." -ForegroundColor Yellow
$buildDir = Join-Path $root "build-installer"
$stageDir = Join-Path $buildDir "stage"
if (Test-Path $stageDir) {
    Remove-Item -Path $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "frontend\dist") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "data\covers") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stageDir "logs") -Force | Out-Null

# Publica ambos na mesma pasta para compartilhar o runtime .NET 8 uma unica vez
dotnet publish (Join-Path $root "host\GameLauncher.Service\GameLauncher.Service.csproj") `
    -c Release -r win-x64 --self-contained true `
    -p:DebugType=none -p:DebugSymbols=false `
    -o $stageDir -nologo
if ($LASTEXITCODE -ne 0) { throw "Falha ao publicar GameLauncher.Service." }

dotnet publish (Join-Path $root "host\GameLauncher.Tray\GameLauncher.Tray.csproj") `
    -c Release -r win-x64 --self-contained true `
    -p:DebugType=none -p:DebugSymbols=false `
    -o $stageDir -nologo
if ($LASTEXITCODE -ne 0) { throw "Falha ao publicar GameLauncher.Tray." }

# Remove arquivos .pdb / xml e satelites de idiomas nao usados para manter o pacote enxuto
Get-ChildItem -Path $stageDir -Filter "*.pdb" -Recurse | Remove-Item -Force -ErrorAction SilentlyContinue
foreach ($langDir in @("cs", "de", "es", "fr", "it", "ja", "ko", "pl", "ru", "tr", "zh-Hans", "zh-Hant")) {
    $p = Join-Path $stageDir $langDir
    if (Test-Path $p) { Remove-Item -Path $p -Recurse -Force -ErrorAction SilentlyContinue }
}

# 4. Copia ativos leves (icone, package.json para leitura de versao, frontend/dist)
Write-Host "[4/5] Copiando interface estatica e metadados..." -ForegroundColor Yellow
foreach ($f in @("app.ico", "package.json", ".env.example")) {
    $src = Join-Path $root $f
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination $stageDir -Force
    }
}
Copy-Item -Path (Join-Path $root "frontend\dist\*") -Destination (Join-Path $stageDir "frontend\dist") -Recurse -Force

# 5. Compila o instalador via Inno Setup 6 (ISCC.exe)
Write-Host "[5/5] Compilando instalador com Inno Setup 6..." -ForegroundColor Yellow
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
$sizeMb = [math]::Round((Get-Item $outExe).Length / 1MB, 2)

Write-Host ""
Write-Host "[OK] Instalador (.NET 8 Self-Contained, Zero Node.js): $outExe ($sizeMb MB)" -ForegroundColor Green
Write-Host "[OK] SHA-256: $hash" -ForegroundColor Green
