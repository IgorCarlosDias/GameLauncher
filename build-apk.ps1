<#
.SYNOPSIS
  Compila o frontend do GameLauncher em um aplicativo Android instalável (.apk).

.PARAMETER BuildType
  "Release" (padrão, otimizado e assinado) ou "Debug".

.PARAMETER Docker
  Compila o APK dentro de um container Docker com JDK 21 + Android SDK (útil quando Android Studio não está instalado na máquina).

.PARAMETER OutDir
  Diretório onde o arquivo final GameLauncher-v<versao>-android.apk e o hash .sha256 serão salvos (padrão: dist-release).
#>
param(
    [ValidateSet("Release", "Debug")]
    [string]$BuildType = "Release",
    [switch]$Docker,
    [string]$OutDir = "dist-release"
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
Set-Location $root

$version = "v" + (Get-Content "package.json" -Raw | ConvertFrom-Json).version
$outPath = if ([IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $root $OutDir }
New-Item -ItemType Directory -Force -Path $outPath | Out-Null

Write-Host "==> [1/3] Gerando build de producao do Frontend e sincronizando Capacitor..." -ForegroundColor Cyan
Push-Location (Join-Path $root "frontend")
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Falha ao executar npm run build no frontend." }
    npx cap sync android
    if ($LASTEXITCODE -ne 0) { throw "Falha ao sincronizar assets com npx cap sync android." }
} finally {
    Pop-Location
}

$gradleTask = if ($BuildType -eq "Release") { "assembleRelease" } else { "assembleDebug" }
$apkSubPath = if ($BuildType -eq "Release") {
    "app\build\outputs\apk\release\app-release.apk"
} else {
    "app\build\outputs\apk\debug\app-debug.apk"
}
$androidDir = Join-Path $root "frontend\android"

if ($Docker) {
    Write-Host "==> [2/3] Compilando APK via Docker (JDK 21 + Android SDK 36)..." -ForegroundColor Cyan
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw "Docker nao encontrado no PATH. Instale o Docker Desktop ou compile sem -Docker instalando JDK 21 + Android SDK."
    }
    $mountFrontend = (Resolve-Path (Join-Path $root "frontend")).Path
    docker run --rm `
        -v "${mountFrontend}:/workspace/frontend" `
        -w "/workspace/frontend/android" `
        ghcr.io/cirruslabs/android-sdk:35 `
        bash -lc "yes | sdkmanager --licenses >/dev/null 2>&1 || true; chmod +x ./gradlew && ./gradlew $gradleTask --no-daemon"
    if ($LASTEXITCODE -ne 0) { throw "Falha na compilacao Gradle via Docker." }
} else {
    # Tenta localizar JDK 21 e Android SDK automaticamente em caminhos comuns do Windows caso nao estejam nas variaveis de ambiente
    if (-not $env:ANDROID_HOME -and -not $env:ANDROID_SDK_ROOT) {
        $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
        if (Test-Path $defaultSdk) {
            $env:ANDROID_HOME = $defaultSdk
            $env:ANDROID_SDK_ROOT = $defaultSdk
        }
    }

    if (-not $env:JAVA_HOME) {
        $candidates = @(
            "C:\Program Files\Eclipse Adoptium\jdk-21*",
            "C:\Program Files\Java\jdk-21*",
            "C:\Program Files\Microsoft\jdk-21*",
            "C:\Program Files\Android\Android Studio\jbr"
        )
        foreach ($pattern in $candidates) {
            $found = Get-Item $pattern -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
            if ($found) {
                $env:JAVA_HOME = $found.FullName
                $env:PATH = "$($env:JAVA_HOME)\bin;$env:PATH"
                break
            }
        }
    }

    $hasJava = [bool](Get-Command java -ErrorAction SilentlyContinue)
    $hasSdk  = [bool](($env:ANDROID_HOME -and (Test-Path $env:ANDROID_HOME)) -or ($env:ANDROID_SDK_ROOT -and (Test-Path $env:ANDROID_SDK_ROOT)) -or (Test-Path (Join-Path $androidDir "local.properties")))

    if (-not $hasJava -or -not $hasSdk) {
        Write-Host ""
        Write-Host "[!] Ambiente local Android incompleto para compilacao nativa direta:" -ForegroundColor Yellow
        if (-not $hasJava) { Write-Host "    - JDK 21 nao detectado (JAVA_HOME)" -ForegroundColor Yellow }
        if (-not $hasSdk)  { Write-Host "    - Android SDK nao detectado (ANDROID_HOME)" -ForegroundColor Yellow }
        Write-Host ""
        Write-Host "Opcoes rapidas para gerar o .apk:" -ForegroundColor Cyan
        Write-Host "  Opcao A (Nuvem / Sem instalar nada): Push para o GitHub ou execute a workflow 'Build Android APK' na aba Actions."
        Write-Host "  Opcao B (Docker local):              .\build-apk.ps1 -Docker"
        Write-Host "  Opcao C (Instalar via winget):       winget install EclipseAdoptium.Temurin.21.JDK && winget install Google.AndroidStudio"
        exit 1
    }

    Write-Host "==> [2/3] Compilando APK localmente via Gradle ($gradleTask)..." -ForegroundColor Cyan
    Push-Location $androidDir
    try {
        .\gradlew.bat $gradleTask --no-daemon
        if ($LASTEXITCODE -ne 0) { throw "Falha ao executar gradlew.bat $gradleTask." }
    } finally {
        Pop-Location
    }
}

$builtApk = Join-Path $androidDir $apkSubPath
if (-not (Test-Path $builtApk)) {
    throw "APK compilado nao encontrado em: $builtApk"
}

$suffix = if ($BuildType -eq "Debug") { "-debug" } else { "" }
$finalName = "GameLauncher-$version-android$suffix.apk"
$destApk = Join-Path $outPath $finalName

Write-Host "==> [3/3] Empacotando e gerando checksum SHA-256..." -ForegroundColor Cyan
Copy-Item -LiteralPath $builtApk -Destination $destApk -Force
$hash = (Get-FileHash $destApk -Algorithm SHA256).Hash.ToLower()
"$hash  $finalName" | Set-Content -Path "$destApk.sha256" -Encoding ascii -NoNewline

$sizeMb = [math]::Round((Get-Item $destApk).Length / 1MB, 2)
Write-Host "[OK] APK gerado com sucesso: $destApk ($sizeMb MB)" -ForegroundColor Green
Write-Host "     SHA256: $hash"
