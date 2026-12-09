# GameLauncher - diagnostico (somente leitura) da inicializacao automatica
# Grava o resultado em logs\diag-autostart.txt na pasta do projeto. Nao altera nada no sistema.
$ErrorActionPreference = "SilentlyContinue"
$out = Join-Path $PSScriptRoot "..\logs\diag-autostart.txt"
New-Item -ItemType Directory -Force -Path (Split-Path $out) | Out-Null

function Section($t) { "`n==================== $t ====================" }

& {
    Section "Contexto"
    "Data: $(Get-Date -Format o)"
    "Usuario: $env:USERDOMAIN\$env:USERNAME"
    "Ultimo boot: $((Get-CimInstance Win32_OperatingSystem).LastBootUpTime)"
    "Bateria presente: $([bool](Get-CimInstance Win32_Battery))"
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    "PowerShell elevado: $admin"

    Section "Instalacao"
    $app = Join-Path $env:ProgramFiles "GameLauncher"
    foreach ($f in "GameLauncher.exe", "GameLauncher.Service.exe") {
        $p = Join-Path $app $f
        if (Test-Path $p) { $i = Get-Item $p; "$f  versao=$($i.VersionInfo.ProductVersion)  modificado=$($i.LastWriteTime)" } else { "$f  NAO ENCONTRADO em $app" }
    }

    Section "Processos"
    Get-Process GameLauncher, GameLauncher.Service | Select-Object Name, Id, StartTime, SessionId, Path | Format-Table -AutoSize | Out-String -Width 300

    Section "Servico GameLauncherService"
    Get-CimInstance Win32_Service -Filter "Name='GameLauncherService'" | Select-Object Name, State, StartMode, StartName, ExitCode, PathName | Format-List | Out-String -Width 300

    Section "Tarefas agendadas com 'GameLauncher' no nome"
    $tasks = Get-ScheduledTask | Where-Object { $_.TaskName -like "*GameLauncher*" }
    if (-not $tasks) { "NENHUMA tarefa agendada do GameLauncher encontrada" }
    foreach ($t in $tasks) {
        $info = $t | Get-ScheduledTaskInfo
        "Tarefa: $($t.TaskPath)$($t.TaskName)  Estado: $($t.State)"
        "  Acao: $($t.Actions.Execute) $($t.Actions.Arguments)"
        "  Usuario: $($t.Principal.UserId)  RunLevel: $($t.Principal.RunLevel)  LogonType: $($t.Principal.LogonType)"
        "  Gatilhos: $(( $t.Triggers | ForEach-Object { $_.CimClass.CimClassName + ' user=' + $_.UserId + ' enabled=' + $_.Enabled + ' delay=' + $_.Delay }) -join '; ')"
        "  Ultima execucao: $($info.LastRunTime)  Resultado: 0x{0:X}  Proxima: $($info.NextRunTime)" -f $info.LastTaskResult
        "  Bateria: DisallowStartIfOnBatteries=$($t.Settings.DisallowStartIfOnBatteries) StopIfGoingOnBatteries=$($t.Settings.StopIfGoingOnBatteries)"
        "  ExecutionTimeLimit=$($t.Settings.ExecutionTimeLimit) MultipleInstances=$($t.Settings.MultipleInstances) Enabled=$($t.Settings.Enabled)"
    }

    Section "Chaves Run (legado)"
    foreach ($k in "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Run", "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run") {
        $v = Get-ItemProperty $k
        $v.PSObject.Properties | Where-Object { $_.Name -like "*GameLauncher*" } | ForEach-Object { "$k :: $($_.Name) = $($_.Value)" }
    }
    $su = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
    $su.PSObject.Properties | Where-Object { $_.Name -like "*GameLauncher*" } | ForEach-Object { "StartupApproved :: $($_.Name)" }

    Section "Historico do Agendador (ultimas 24h, se o log estiver habilitado)"
    Get-WinEvent -LogName "Microsoft-Windows-TaskScheduler/Operational" -MaxEvents 3000 |
        Where-Object { $_.TimeCreated -gt (Get-Date).AddHours(-24) -and $_.Message -like "*GameLauncher*" } |
        Select-Object -First 30 TimeCreated, Id, @{n = "Msg"; e = { ($_.Message -split "`n")[0] } } | Format-Table -AutoSize -Wrap | Out-String -Width 300

    Section "Erros de aplicacao (ultimas 48h)"
    Get-WinEvent -FilterHashtable @{ LogName = "Application"; StartTime = (Get-Date).AddHours(-48); Level = 1, 2 } |
        Where-Object { $_.Message -like "*GameLauncher*" } |
        Select-Object -First 15 TimeCreated, ProviderName, Id, @{n = "Msg"; e = { $_.Message.Substring(0, [Math]::Min(1500, $_.Message.Length)) } } | Format-List | Out-String -Width 300

    Section "Eventos do servico (System, ultimas 48h)"
    Get-WinEvent -FilterHashtable @{ LogName = "System"; ProviderName = "Service Control Manager"; StartTime = (Get-Date).AddHours(-48) } |
        Where-Object { $_.Message -like "*GameLauncher*" } |
        Select-Object -First 15 TimeCreated, Id, Message | Format-List | Out-String -Width 300
} *>&1 | Out-File -FilePath $out -Encoding utf8

Write-Host "Diagnostico salvo em: $((Resolve-Path $out).Path)" -ForegroundColor Green
