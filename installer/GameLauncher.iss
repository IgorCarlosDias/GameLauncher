; ============================================================================
; GameLauncher - Instalador Windows (Inno Setup 6)
; Arquitetura Nativa C# (.NET 8 Self-Contained, Zero Node.js, Zero .env, Foco 100% App Android):
;   - Binarios Nativos: C:\Program Files\GameLauncher
;   - Dados, SQLite, Capas, Config Tipada e DPAPI: %ProgramData%\GameLauncher
;   - Windows Service (Session 0): GameLauncherService -> GameLauncher.Service.exe
;   - Agente Interativo (Session N): GameLauncher.exe
; ============================================================================
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef StageDir
  #define StageDir "..\build-installer\stage"
#endif
#ifndef OutputDirPath
  #define OutputDirPath "..\dist-release"
#endif

#define MyAppName "GameLauncher"
#define MyAppServiceName "GameLauncherService"
#define MyAppPublisher "Igor Dias"
#define MyAppURL "https://github.com/IgorCarlosDias/GameLauncher"
#define MyAppExeName "GameLauncher.exe"
#define MyServiceExeName "GameLauncher.Service.exe"

[Setup]
AppId={{8E9B7F5C-4D21-4A1E-9C3B-2F6A8E1D0C4A}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={autopf}\{#MyAppName}
; O servico roda como LocalSystem e o agente elevado: a pasta precisa ser gravavel so por administradores.
; Pastas fora de Program Files (ex.: C:\GameLauncher, D:\Apps) herdam "Usuarios autenticados: Modificar"
; e permitiriam trocar o executavel/DLLs do servico. Instalacoes antigas em pasta propria migram para ca.
DisableDirPage=yes
UsePreviousAppDir=no
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=admin
OutputDir={#OutputDirPath}
OutputBaseFilename=GameLauncher-Setup-v{#MyAppVersion}-win64
SetupIconFile={#StageDir}\app.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na Área de Trabalho"; GroupDescription: "Atalhos adicionais:"; Flags: checkedonce
Name: "autostart"; Description: "Iniciar o agente do GameLauncher automaticamente ao entrar no Windows"; GroupDescription: "Inicialização:"; Flags: checkedonce
Name: "firewall"; Description: "Configurar regras de Firewall do Windows (apenas rede Privada — TCP 3060 e 3062, UDP 3061)"; GroupDescription: "Rede local:"; Flags: checkedonce

[Dirs]
; Todos os dados persistentes, SQLite WAL, host-config.json e segredos DPAPI ficam em %ProgramData%\GameLauncher
; Sem permissao para Usuarios: a pasta guarda a identidade do host, a config lida pelo agente elevado e o banco.
; As permissoes finais (somente SYSTEM e Administradores) sao aplicadas em HardenDataDirAcl ([Code]).
Name: "{commonappdata}\{#MyAppName}"
Name: "{commonappdata}\{#MyAppName}\covers"
Name: "{commonappdata}\{#MyAppName}\logs"
Name: "{commonappdata}\{#MyAppName}\updates"

[InstallDelete]
; Remove com seguranca resquicios da estrutura legada (pasta backend\, frontend\, runtime\, data\ e arquivos .env/ps1)
; preservando 100% dos dados ja migrados para %ProgramData%\GameLauncher
Type: filesandordirs; Name: "{app}\backend"
Type: filesandordirs; Name: "{app}\frontend"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\data"
Type: filesandordirs; Name: "{app}\logs"
Type: files; Name: "{app}\.env"
Type: files; Name: "{app}\.env.example"
Type: files; Name: "{app}\start-gamelauncher.ps1"
Type: files; Name: "{app}\stop-gamelauncher.ps1"
Type: files; Name: "{app}\setup-firewall.ps1"
Type: files; Name: "{app}\setup-autostart.ps1"
Type: files; Name: "{app}\start-hidden.vbs"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Desinstalar {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

; (Auto-start com privilégio elevado usa Tarefa Agendada /RL HIGHEST em [Run], pois HKLM\Run bloqueia manifestos requireAdministrator)

[Run]
; 1. Registra e inicia o Windows Service nativo (Session 0, Automatic, LocalSystem)
Filename: "cmd.exe"; Parameters: "/c sc.exe stop {#MyAppServiceName} >nul 2>&1 & sc.exe delete {#MyAppServiceName} >nul 2>&1 & ping -n 2 127.0.0.1 >nul & sc.exe create {#MyAppServiceName} binPath= """"""{app}\{#MyServiceExeName}"""""" start= auto DisplayName= ""GameLauncher Host Service"" & sc.exe description {#MyAppServiceName} ""Servico nativo de controle remoto, biblioteca de jogos e Wake-on-LAN do GameLauncher."" & sc.exe failure {#MyAppServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/30000 & sc.exe start {#MyAppServiceName}"; Flags: runhidden waituntilterminated; StatusMsg: "Registrando e iniciando GameLauncher Host Service..."

; 2. Configura Firewall do Windows estritamente no perfil Privado (TCP 3060 API/WS, TCP 3062 API/WS com HTTPS, UDP 3061 Discovery) e remove regra web legada (8060)
Filename: "cmd.exe"; Parameters: "/c netsh advfirewall firewall delete rule name=""GameLauncher API"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Web"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Discovery"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher API TLS"" >nul 2>&1 & netsh advfirewall firewall add rule name=""GameLauncher API"" dir=in action=allow protocol=TCP localport=3060 profile=private & netsh advfirewall firewall add rule name=""GameLauncher API TLS"" dir=in action=allow protocol=TCP localport=3062 profile=private & netsh advfirewall firewall add rule name=""GameLauncher Discovery"" dir=in action=allow protocol=UDP localport=3061 profile=private"; Flags: runhidden waituntilterminated; Tasks: firewall; StatusMsg: "Configurando Firewall do Windows (Rede Privada)..."

; 2b. Auto-start do agente elevado via Tarefa Agendada (XML com RunLevel=Highest, sem limite de 72 h e sem regra de bateria).
;     O proprio GameLauncher.exe registra a tarefa e remove as chaves Run legadas (que o Windows ignora para apps elevados).
Filename: "{app}\{#MyAppExeName}"; Parameters: "--register-autostart"; Flags: runhidden waituntilterminated; Tasks: autostart; StatusMsg: "Configurando inicialização automática do agente..."
; Sem a opcao marcada: apenas migra instalacoes antigas que usavam as chaves Run (intencao de auto-start ja registrada)
Filename: "{app}\{#MyAppExeName}"; Parameters: "--migrate-autostart"; Flags: runhidden waituntilterminated; Tasks: not autostart

; 3. Reabre o agente na sessao do usuario apos instalacao/atualizacao silenciosa (a atualizacao pelo proprio app usa /VERYSILENT).
;    Antes era sempre "--hidden": a janela nunca voltava e o icone ficava escondido na bandeja, parecendo que o app nao reabriu.
;    Agora reabre visivel (com "--after-update") a menos que o app peca /GLSHOW=0 (estava na bandeja ao atualizar).
;    Se a instalacao falhar, este passo nao roda: DeinitializeSetup reabre a versao atual (ver [Code]).
Filename: "{app}\{#MyAppExeName}"; Parameters: "{code:GetRelaunchParams}"; Flags: nowait postinstall shellexec skipifnotsilent
Filename: "{app}\{#MyAppExeName}"; Description: "Abrir {#MyAppName} agora"; Flags: nowait postinstall skipifsilent shellexec

[UninstallRun]
Filename: "cmd.exe"; Parameters: "/c taskkill /F /IM {#MyAppExeName} >nul 2>&1 & schtasks /Delete /TN ""GameLauncher Tray Agent"" /F >nul 2>&1 & reg delete ""HKCU\Software\Microsoft\Windows\CurrentVersion\Run"" /v GameLauncherTray /f >nul 2>&1 & reg delete ""HKLM\Software\Microsoft\Windows\CurrentVersion\Run"" /v GameLauncherTray /f >nul 2>&1 & sc.exe stop {#MyAppServiceName} >nul 2>&1 & ping -n 2 127.0.0.1 >nul & sc.exe delete {#MyAppServiceName} >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher API"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Web"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Discovery"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher API TLS"" >nul 2>&1"; Flags: runhidden waituntilterminated; RunOnceId: "UninstallGameLauncherService"

[Code]
var
  HostConfigPage: TInputQueryWizardPage;
  BrowseGamesBtn: TNewButton;
  SetupSucceeded: Boolean;

// Atualizacao disparada pelo proprio GameLauncher.exe (DesktopUpdateLaunch.BuildInstallerArguments)
function IsAgentUpdate: Boolean;
begin
  Result := ExpandConstant('{param:GLUPDATE|0}') = '1';
end;

// Parametros do agente reaberto. Padrao visivel: versoes antigas do agente nao enviam /GLSHOW.
function GetRelaunchParams(Param: String): String;
begin
  Result := '--after-update';
  if ExpandConstant('{param:GLSHOW|1}') = '0' then
    Result := '--hidden --after-update';
end;

procedure BrowseGamesFolderClick(Sender: TObject);
var
  Dir: String;
begin
  Dir := HostConfigPage.Values[0];
  if BrowseForFolder('Selecione a pasta onde ficam seus jogos:', Dir, False) then
  begin
    HostConfigPage.Values[0] := Dir;
  end;
end;

procedure InitializeWizard;
begin
  HostConfigPage := CreateInputQueryPage(
    wpSelectTasks,
    'Configuração do Host GameLauncher',
    'Defina a pasta onde ficam seus jogos no computador.',
    'O GameLauncher roda como um Serviço nativo do Windows (.NET 8) e armazena suas configurações, banco SQLite e segredos protegidos (DPAPI) em %ProgramData%\GameLauncher.'
  );

  HostConfigPage.Add('Pasta de Jogos (ex: C:\Games ou D:\Jogos):', False);
  HostConfigPage.Values[0] := 'C:\Games';

  BrowseGamesBtn := TNewButton.Create(HostConfigPage);
  BrowseGamesBtn.Parent := HostConfigPage.Surface;
  BrowseGamesBtn.Caption := 'Procurar...';
  BrowseGamesBtn.Width := ScaleX(82);
  BrowseGamesBtn.Height := HostConfigPage.Edits[0].Height;
  BrowseGamesBtn.Top := HostConfigPage.Edits[0].Top;
  HostConfigPage.Edits[0].Width := HostConfigPage.Edits[0].Width - BrowseGamesBtn.Width - ScaleX(8);
  BrowseGamesBtn.Left := HostConfigPage.Edits[0].Left + HostConfigPage.Edits[0].Width + ScaleX(8);
  BrowseGamesBtn.OnClick := @BrowseGamesFolderClick;
end;

procedure CopyFileIfMissing(const Src, Dst: String);
begin
  if FileExists(Src) and (not FileExists(Dst)) then
  begin
    ForceDirectories(ExtractFileDir(Dst));
    CopyFile(Src, Dst, False);
  end;
end;

function EscapeJsonString(const S: String): String;
var
  Tmp: String;
begin
  Tmp := S;
  StringChangeEx(Tmp, '\', '\\', True);
  StringChangeEx(Tmp, '"', '\"', True);
  Result := Tmp;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  AppDir: String;
  ProgDataDir: String;
begin
  // 1. Para o servico, o agente e qualquer servidor legado (node.exe) ocupando as portas 3060/8060
  Exec('cmd.exe', '/c sc.exe stop {#MyAppServiceName} >nul 2>&1 & taskkill /F /IM {#MyAppExeName} >nul 2>&1 & taskkill /F /IM {#MyServiceExeName} >nul 2>&1 & schtasks /Delete /TN "GameLauncher AutoStart" /F >nul 2>&1', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 3060,8060 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { if ($_ -gt 4) { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(700);

  // 2. Preserva dados de instalacoes anteriores (backend\ ou data\) migrando para %ProgramData%\GameLauncher antes da limpeza
  AppDir := ExpandConstant('{app}');
  ProgDataDir := ExpandConstant('{commonappdata}\{#MyAppName}');
  ForceDirectories(ProgDataDir);
  ForceDirectories(ProgDataDir + '\covers');

  CopyFileIfMissing(AppDir + '\data\database.sqlite', ProgDataDir + '\database.sqlite');
  CopyFileIfMissing(AppDir + '\backend\database.sqlite', ProgDataDir + '\database.sqlite');
  CopyFileIfMissing(AppDir + '\data\host-identity.json', ProgDataDir + '\host-identity.json');
  CopyFileIfMissing(AppDir + '\backend\host-identity.json', ProgDataDir + '\host-identity.json');
  CopyFileIfMissing(AppDir + '\data\.env', ProgDataDir + '\.env');
  CopyFileIfMissing(AppDir + '\.env', ProgDataDir + '\.env');
  CopyFileIfMissing(AppDir + '\backend\.env', ProgDataDir + '\.env');
  // Migra capas legadas (backend\covers ou covers) para %ProgramData%\GameLauncher\covers sem sobrescrever existentes
  Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -Command "foreach ($src in @(''' + AppDir + '\backend\covers'', ''' + AppDir + '\covers'')) { if (Test-Path $src) { Get-ChildItem $src -File -ErrorAction SilentlyContinue | ForEach-Object { $dst = Join-Path ''' + ProgDataDir + '\covers'' $_.Name; if (-not (Test-Path $dst)) { Copy-Item $_.FullName $dst -ErrorAction SilentlyContinue } } } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  Result := '';
end;

procedure WriteInitialConfigIfMissing(const ConfigPath, GameFolder: String);
var
  Json: String;
begin
  // Nunca sobrescreve host-config.json existente em atualizacoes
  if FileExists(ConfigPath) then
    Exit;

  // Token de seguranca (AUTH_TOKEN) sera gerado e criptografado via DPAPI pelo GameLauncherService na primeira inicializacao
  // (ou importado automaticamente caso haja um .env legado copiado para %ProgramData%\GameLauncher)
  Json :=
    '{' + #13#10 +
    '  "port": 3060,' + #13#10 +
    '  "discoveryUdpPort": 3061,' + #13#10 +
    '  "serverIp": "127.0.0.1",' + #13#10 +
    '  "gameFolder": "' + EscapeJsonString(Trim(GameFolder)) + '",' + #13#10 +
    '  "legacyEnvMigrated": false' + #13#10 +
    '}' + #13#10;

  SaveStringToFile(ConfigPath, Json, False);
end;

// %ProgramData%\GameLauncher somente para SYSTEM (S-1-5-18) e Administradores (S-1-5-32-544).
// SIDs em vez de nomes para funcionar em qualquer idioma do Windows.
procedure HardenDataDirAcl;
var
  Dir, Icacls: String;
  ResultCode: Integer;
begin
  Dir := ExpandConstant('{commonappdata}\{#MyAppName}');
  Icacls := ExpandConstant('{sys}\icacls.exe');
  if not Exec(Icacls, '"' + Dir + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F /C /Q', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    Log('icacls (raiz) falhou: ' + IntToStr(ResultCode));
  // Dono da raiz = Administradores (pasta pre-criada por um usuario comum continuaria dele).
  // Sem /T: uma junction plantada dentro da pasta levaria o icacls a alterar pastas do sistema.
  // Donos e permissoes dos itens internos sao corrigidos pelo servico (SYSTEM) ao iniciar,
  // que desfaz links de outras contas antes (DataDirectoryAcl.Harden).
  if not Exec(Icacls, '"' + Dir + '" /setowner *S-1-5-32-544 /C /Q', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    Log('icacls (dono) falhou: ' + IntToStr(ResultCode));
end;

// Pasta de instalacao: SYSTEM/Administradores com controle total, Usuarios e apps empacotados so leitura/execucao,
// dono Administradores. Defesa em profundidade alem de Program Files (instalacoes antigas, ACL alterada).
procedure HardenAppDirAcl;
var
  Dir, Icacls: String;
  ResultCode: Integer;
begin
  Dir := ExpandConstant('{app}');
  Icacls := ExpandConstant('{sys}\icacls.exe');
  if not Exec(Icacls, '"' + Dir + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX *S-1-15-2-1:(OI)(CI)RX /C /Q', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    Log('icacls (app) falhou: ' + IntToStr(ResultCode));
  if not Exec(Icacls, '"' + Dir + '" /setowner *S-1-5-32-544 /T /C /Q', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    Log('icacls (dono app) falhou: ' + IntToStr(ResultCode));
  if not Exec(Icacls, '"' + Dir + '\*" /reset /T /C /Q', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    Log('icacls (reset app) falhou: ' + IntToStr(ResultCode));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ProgDataDir: String;
begin
  if CurStep = ssPostInstall then
  begin
    ProgDataDir := ExpandConstant('{commonappdata}\{#MyAppName}');
    ForceDirectories(ProgDataDir);
    WriteInitialConfigIfMissing(ProgDataDir + '\host-config.json', HostConfigPage.Values[0]);
    HardenDataDirAcl;
    HardenAppDirAcl;
  end
  else if CurStep = ssDone then
    SetupSucceeded := True;
end;

// Instalacao silenciosa que falhou ou foi abortada depois que o agente ja tinha fechado para atualizar:
// religa o servico e reabre o executavel que pediu a atualizacao, para o PC nao ficar sem o app.
procedure DeinitializeSetup;
var
  AppExe, Params: String;
  ResultCode: Integer;
begin
  if SetupSucceeded or (not IsAgentUpdate) then
    Exit;

  Log('Atualizacao nao concluida: religando o servico e reabrindo o agente atual.');
  Exec('cmd.exe', '/c sc.exe start {#MyAppServiceName} >nul 2>&1', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  AppExe := ExpandConstant('{param:GLAPP|}');
  if (AppExe = '') or (CompareText(ExtractFileName(AppExe), '{#MyAppExeName}') <> 0) or (not FileExists(AppExe)) then
  begin
    Log('Caminho do agente invalido ou ausente; nada para reabrir: ' + AppExe);
    Exit;
  end;

  Params := '--after-update=failed';
  if ExpandConstant('{param:GLSHOW|1}') = '0' then
    Params := '--hidden ' + Params;
  if not ShellExecAsOriginalUser('', AppExe, Params, ExtractFileDir(AppExe), SW_SHOWNORMAL, ewNoWait, ResultCode) then
    Log('Falha ao reabrir o agente: ' + SysErrorMessage(ResultCode));
end;
