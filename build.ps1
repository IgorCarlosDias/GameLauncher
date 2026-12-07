# Compila os binários nativos C# usando o csc.exe do Windows (.NET Framework 4.x).
#   .\build.ps1                      -> GameLauncher.exe (app\*.cs)         [padrão]
#   .\build.ps1 -Target SysControl   -> backend\syscontrol.exe (backend\syscontrol.cs)
#   .\build.ps1 -Target All          -> ambos
param(
    [string]$Output,
    [ValidateSet("App", "SysControl", "All")]
    [string]$Target = "App"
)

$ErrorActionPreference = "Stop"

$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
Set-Location -Path $root

$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { Write-Host "[ERRO] csc.exe nao encontrado." -ForegroundColor Red; exit 1 }

function Invoke-Csc([string[]]$cscArgs, [string]$out, [string]$hint) {
    $process = Start-Process -FilePath $csc -ArgumentList $cscArgs -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 0 -or -not (Test-Path $out)) {
        Write-Host "[ERRO] Falha na compilacao de $out. $hint" -ForegroundColor Red
        exit 1
    }
    $size = [math]::Round((Get-Item $out).Length / 1KB, 1)
    Write-Host "[OK] $out ($size KB)" -ForegroundColor Green
}

function Test-FileLocked([string]$path) {
    if (-not (Test-Path $path)) { return $false }
    try { [IO.File]::Open($path, "Open", "ReadWrite", "None").Close(); return $false } catch { return $true }
}

if ($Target -in @("App", "All")) {
    $appOut = if ($Output -and $Target -eq "App") { $Output } else { Join-Path $root "GameLauncher.exe" }
    $sources = Get-ChildItem -Path (Join-Path $root "app") -Filter *.cs | ForEach-Object { "`"$($_.FullName)`"" }

    $cscArgs = @(
        "/nologo", "/target:winexe", "/optimize+", "/codepage:65001", "/utf8output",
        "/out:`"$appOut`"",
        "/win32icon:`"$(Join-Path $root 'app.ico')`"",
        "/win32manifest:`"$(Join-Path $root 'app.manifest')`"",
        "/r:System.dll", "/r:System.Core.dll", "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll"
    ) + $sources

    Invoke-Csc $cscArgs $appOut "Se o GameLauncher estiver aberto, feche-o (bandeja > Sair) e tente novamente."
}

if ($Target -in @("SysControl", "All")) {
    $scOut = if ($Output -and $Target -eq "SysControl") { $Output } else { Join-Path $root "backend\syscontrol.exe" }

    # Se o syscontrol estiver em uso pelo backend, gera syscontrol_new.exe (trocado automaticamente pelo start-gamelauncher.ps1)
    if (-not $Output -and (Test-FileLocked $scOut)) {
        $scOut = Join-Path $root "backend\syscontrol_new.exe"
        Write-Host "[AVISO] syscontrol.exe em uso; gerando syscontrol_new.exe (sera aplicado no proximo start)." -ForegroundColor Yellow
    }

    $cscArgs = @(
        "/nologo", "/target:exe", "/optimize+", "/codepage:65001", "/utf8output",
        "/r:System.Drawing.dll",
        "/out:`"$scOut`"",
        "`"$(Join-Path $root 'backend\syscontrol.cs')`""
    )

    Invoke-Csc $cscArgs $scOut "Verifique os erros do compilador acima."
}
