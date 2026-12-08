; ============================================================================
; GameLauncher - Instalador Windows (Inno Setup 6)
; Arquitetura Nativa C# (.NET 8 Self-Contained, Zero Node.js):
;   - GameLauncher.Service.exe -> Windows Service (Session 0, Automatic, LocalSystem)
;   - GameLauncher.exe         -> Agente Interativo + Painel/Bandeja (Session N)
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
Name: "firewall"; Description: "Configurar regras de Firewall do Windows (apenas rede Privada — TCP 3060/8060, UDP 3061)"; GroupDescription: "Rede local:"; Flags: checkedonce

[Dirs]
Name: "{app}\data"; Permissions: users-modify
Name: "{app}\data\covers"; Permissions: users-modify
Name: "{app}\logs"; Permissions: users-modify

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Desinstalar {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Registry]
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "GameLauncherTray"; ValueData: """{app}\{#MyAppExeName}"" --hidden"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; 1. Registra e inicia o Windows Service nativo (roda 24/7 em Session 0, inclusive antes do login para Wake-on-LAN)
Filename: "cmd.exe"; Parameters: "/c sc.exe stop {#MyAppServiceName} >nul 2>&1 & sc.exe delete {#MyAppServiceName} >nul 2>&1 & ping -n 2 127.0.0.1 >nul & sc.exe create {#MyAppServiceName} binPath= """"""{app}\{#MyServiceExeName}"""""" start= auto DisplayName= ""GameLauncher Host Service"" & sc.exe description {#MyAppServiceName} ""Servico nativo de controle remoto, biblioteca de jogos e Wake-on-LAN do GameLauncher."" & sc.exe failure {#MyAppServiceName} reset= 86400 actions= restart/5000/restart/15000/restart/30000 & sc.exe start {#MyAppServiceName}"; Flags: runhidden waituntilterminated; StatusMsg: "Registrando e iniciando GameLauncher Host Service..."

; 2. Configura Firewall do Windows estritamente no perfil Privado (nunca Public)
Filename: "cmd.exe"; Parameters: "/c netsh advfirewall firewall delete rule name=""GameLauncher API"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Web"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Discovery"" >nul 2>&1 & netsh advfirewall firewall add rule name=""GameLauncher API"" dir=in action=allow protocol=TCP localport=3060 profile=private & netsh advfirewall firewall add rule name=""GameLauncher Web"" dir=in action=allow protocol=TCP localport=8060 profile=private & netsh advfirewall firewall add rule name=""GameLauncher Discovery"" dir=in action=allow protocol=UDP localport=3061 profile=private"; Flags: runhidden waituntilterminated; Tasks: firewall; StatusMsg: "Configurando Firewall do Windows (Rede Privada)..."

; 3. Inicia o Agente Interativo / Bandeja do Sistema na sessao do usuario
Filename: "{app}\{#MyAppExeName}"; Description: "Abrir {#MyAppName} agora"; Flags: nowait postinstall skipifsilent shellexec

[UninstallRun]
Filename: "cmd.exe"; Parameters: "/c taskkill /F /IM {#MyAppExeName} >nul 2>&1 & sc.exe stop {#MyAppServiceName} >nul 2>&1 & ping -n 2 127.0.0.1 >nul & sc.exe delete {#MyAppServiceName} >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher API"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Web"" >nul 2>&1 & netsh advfirewall firewall delete rule name=""GameLauncher Discovery"" >nul 2>&1"; Flags: runhidden waituntilterminated; RunOnceId: "UninstallGameLauncherService"

[Code]
var
  HostConfigPage: TInputQueryWizardPage;
  BrowseGamesBtn: TNewButton;

function CoCreateGuid(var Guid: TGUID): HResult;
  external 'CoCreateGuid@ole32.dll stdcall';

function GenerateCryptoToken: String;
var
  G1, G2: TGUID;
  Raw: String;
begin
  // Combina dois GUIDs v4 gerados pelo CSPRNG do Windows (CoCreateGuid) -> 256 bits de entropia
  CoCreateGuid(G1);
  CoCreateGuid(G2);
  Raw := Format('%.8x%.4x%.4x%.2x%.2x%.2x%.2x%.2x%.2x%.2x%.2x', [G1.D1, G1.D2, G1.D3, G1.D4[0], G1.D4[1], G1.D4[2], G1.D4[3], G1.D4[4], G1.D4[5], G1.D4[6], G1.D4[7]]);
  Raw := Raw + Format('%.8x%.4x%.4x%.2x%.2x%.2x%.2x%.2x%.2x%.2x%.2x', [G2.D1, G2.D2, G2.D3, G2.D4[0], G2.D4[1], G2.D4[2], G2.D4[3], G2.D4[4], G2.D4[5], G2.D4[6], G2.D4[7]]);
  Result := 'gl_sec_' + LowerCase(Raw);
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
    'O GameLauncher roda como um Serviço nativo do Windows (.NET 8, sem Node.js) e gera um token de segurança exclusivo nesta instalação.'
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

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  // Para o servico, o agente e qualquer servidor legado (node.exe) ocupando as portas 3060/8060
  Exec('cmd.exe', '/c sc.exe stop {#MyAppServiceName} >nul 2>&1 & taskkill /F /IM {#MyAppExeName} >nul 2>&1 & taskkill /F /IM {#MyServiceExeName} >nul 2>&1 & schtasks /Delete /TN "GameLauncher AutoStart" /F >nul 2>&1', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 3060,8060 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { if ($_ -gt 4) { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(700);
  Result := '';
end;

procedure WriteInitialEnvIfNeeded(const FilePath, GameFolder, ApiToken: String);
var
  Content: String;
begin
  // Preserva o token aleatorio em atualizacoes caso o arquivo ja exista
  if FileExists(FilePath) then
    Exit;

  Content :=
    'PORT=3060' + #13#10 +
    'FRONTEND_PORT=8060' + #13#10 +
    'DISCOVERY_UDP_PORT=3061' + #13#10 +
    'GAME_FOLDER=' + Trim(GameFolder) + #13#10 +
    'AUTH_TOKEN=' + ApiToken + #13#10 +
    'API_TOKEN=' + ApiToken + #13#10 +
    'VITE_API_TOKEN=' + ApiToken + #13#10;

  SaveStringToFile(FilePath, Content, False);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  DataDir: String;
  InstallToken: String;
begin
  if CurStep = ssPostInstall then
  begin
    DataDir := ExpandConstant('{app}\data');
    ForceDirectories(DataDir);
    InstallToken := GenerateCryptoToken();
    WriteInitialEnvIfNeeded(DataDir + '\.env', HostConfigPage.Values[0], InstallToken);
  end;
end;
