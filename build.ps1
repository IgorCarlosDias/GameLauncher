# ============================================================================
# GameLauncher - Build Nativo C# (.NET 8 Self-Contained)
# Substitui o antigo build .NET Framework 4.x + syscontrol.exe
#   .\build.ps1                 -> compila GameLauncher.Service + GameLauncher.exe (Debug)
#   .\build.ps1 -Release        -> publica self-contained win-x64 em host\publish\win-x64
#   .\build.ps1 -Test           -> executa todos os testes xUnit
# ============================================================================
param(
    [switch]$Release,
    [switch]$Test
)

$ErrorActionPreference = "Stop"

$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
Set-Location -Path $root

$sln = Join-Path $root "host\GameLauncher.Host.sln"

if ($Test) {
    Write-Host "[TEST] Executando suite xUnit..." -ForegroundColor Cyan
    dotnet test $sln -nologo
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Release) {
    $pubDir = Join-Path $root "host\publish\win-x64"
    if (Test-Path $pubDir) { Remove-Item $pubDir -Recurse -Force }
    New-Item -ItemType Directory -Path $pubDir -Force | Out-Null

    Write-Host "[BUILD] Publicando GameLauncher.Service (win-x64 self-contained)..." -ForegroundColor Yellow
    dotnet publish (Join-Path $root "host\GameLauncher.Service\GameLauncher.Service.csproj") `
        -c Release -r win-x64 --self-contained true `
        -p:DebugType=none -p:DebugSymbols=false `
        -o $pubDir -nologo
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "[BUILD] Publicando GameLauncher.Tray (GameLauncher.exe win-x64 self-contained)..." -ForegroundColor Yellow
    dotnet publish (Join-Path $root "host\GameLauncher.Tray\GameLauncher.Tray.csproj") `
        -c Release -r win-x64 --self-contained true `
        -p:DebugType=none -p:DebugSymbols=false `
        -o $pubDir -nologo
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "[OK] Binarios publicados em: $pubDir" -ForegroundColor Green
} else {
    Write-Host "[BUILD] Compilando solucao .NET 8..." -ForegroundColor Yellow
    dotnet build $sln -nologo
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host "[OK] Build concluido." -ForegroundColor Green
}
