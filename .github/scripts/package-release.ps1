# Gera o pacote portátil de release (GameLauncher-<versao>-win-x64.zip + .sha256).
# Usa apenas arquivos versionados no git (nunca inclui .env, banco, capas ou node_modules)
# e os binários C# presentes na árvore de trabalho (compile antes com: .\build.ps1 -Target All).
param(
    [string]$Version,
    [string]$OutDir = "dist-release"
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $root

if (-not $Version) { $Version = "v" + (Get-Content package.json -Raw | ConvertFrom-Json).version }
$pkgName = "GameLauncher-$Version-win-x64"
$outPath = if ([IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $root $OutDir }
$stage = Join-Path $outPath $pkgName

foreach ($bin in @("GameLauncher.exe", "backend\syscontrol.exe")) {
    if (-not (Test-Path $bin)) { throw "Binario ausente: $bin (rode .\build.ps1 -Target All)" }
}

if (Test-Path $outPath) { Remove-Item $outPath -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

# Arquivos fora do pacote do usuário final (inclui projeto Android que é distribuído como .apk separado)
$exclude = @(
    '^\.github/',
    '^backend/test/',
    '^frontend/android/',
    '^frontend/capacitor\.config\.json$',
    '^build-apk\.ps1$',
    '^\.gitignore$',
    '^CONTRIBUTING\.md$',
    '^SECURITY\.md$'
)

$files = git -c core.quotepath=off ls-files | Where-Object {
    $f = $_
    -not ($exclude | Where-Object { $f -match $_ })
}

foreach ($f in $files) {
    $src = Join-Path $root $f
    if (-not (Test-Path $src -PathType Leaf)) { continue }
    $dst = Join-Path $stage $f
    New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
    Copy-Item -LiteralPath $src -Destination $dst
}

# Guard de segurança: nenhum segredo/dado local pode vazar no pacote
$forbidden = Get-ChildItem $stage -Recurse -File | Where-Object {
    $_.Name -eq ".env" -or $_.Extension -eq ".sqlite" -or $_.Name -eq "playtime.json" -or $_.FullName -match '\\node_modules\\'
}
if ($forbidden) { throw "Arquivos proibidos no pacote: $($forbidden.FullName -join ', ')" }

$zip = Join-Path $outPath "$pkgName.zip"
# Entradas criadas manualmente com separador "/" (Compress-Archive/CreateFromDirectory usam "\"
# no Windows PowerShell 5.1, o que quebra a extração em 7-Zip, Linux e alguns extratores)
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
try {
    Get-ChildItem $stage -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($stage.Length).TrimStart('\', '/').Replace('\', '/')
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $archive, $_.FullName, "$pkgName/$rel", [IO.Compression.CompressionLevel]::Optimal)
    }
} finally {
    $archive.Dispose()
}
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
"$hash  $pkgName.zip" | Set-Content -Path "$zip.sha256" -Encoding ascii -NoNewline
Remove-Item $stage -Recurse -Force

$sizeMb = [math]::Round((Get-Item $zip).Length / 1MB, 2)
Write-Host "[OK] $zip ($sizeMb MB, $($files.Count) arquivos)" -ForegroundColor Green
Write-Host "     SHA256: $hash"

if ($env:GITHUB_OUTPUT) {
    "zip=$zip" | Out-File -FilePath $env:GITHUB_OUTPUT -Append -Encoding utf8
    "sha=$zip.sha256" | Out-File -FilePath $env:GITHUB_OUTPUT -Append -Encoding utf8
}
