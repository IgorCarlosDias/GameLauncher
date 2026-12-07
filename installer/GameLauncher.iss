; ============================================================================
; GameLauncher - Instalador Windows (Inno Setup 6)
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
#define MyAppPublisher "Igor Dias"
#define MyAppURL "https://github.com/IgorCarlosDias/GameLauncher"
#define MyAppExeName "GameLauncher.exe"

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
Name: "autostart"; Description: "Iniciar o GameLauncher automaticamente com o Windows"; GroupDescription: "Inicialização:"; Flags: checkedonce
Name: "firewall"; Description: "Configurar regras de Firewall do Windows (portas 3060 e 8060)"; GroupDescription: "Rede local:"; Flags: checkedonce

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Desinstalar {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup-firewall.ps1"""; Flags: runhidden waituntilterminated; Tasks: firewall; StatusMsg: "Configurando Firewall do Windows..."
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup-autostart.ps1"""; Flags: runhidden waituntilterminated; Tasks: autostart; StatusMsg: "Configurando inicialização com o Windows..."
Filename: "{app}\{#MyAppExeName}"; Description: "Iniciar {#MyAppName} agora"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\stop-gamelauncher.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "StopGameLauncher"

[Code]
var
  HostConfigPage: TInputQueryWizardPage;
  BrowseGamesBtn: TNewButton;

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
    'Configuração do Servidor Host',
    'Defina a pasta dos seus jogos e (opcionalmente) a chave do SteamGridDB.',
    'Essas configurações ficam salvas no servidor PC Host e não precisam ser repetidas no aplicativo.'
  );

  HostConfigPage.Add('Pasta de Jogos (ex: C:\Games ou D:\Jogos):', False);
  HostConfigPage.Add('Chave API do SteamGridDB (opcional, para capas automáticas):', False);

  HostConfigPage.Values[0] := 'C:\Games';
  HostConfigPage.Values[1] := '';

  // Botão "Procurar..." ao lado do campo de Pasta de Jogos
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

procedure WriteEnvFile(const FilePath, GameFolder, SteamGridKey: String);
var
  Lines: TArrayOfString;
  Content: String;
begin
  // Não sobrescreve .env existente em reinstalações se ambos os campos vierem vazios
  if FileExists(FilePath) and (Trim(GameFolder) = '') and (Trim(SteamGridKey) = '') then
    Exit;

  Content :=
    'PORT=3060' + #13#10 +
    'FRONTEND_PORT=8060' + #13#10 +
    'GAME_FOLDER=' + Trim(GameFolder) + #13#10 +
    'STEAMGRIDDB_KEY=' + Trim(SteamGridKey) + #13#10;

  SaveStringToFile(FilePath, Content, False);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  AppDir: String;
begin
  if CurStep = ssPostInstall then
  begin
    AppDir := ExpandConstant('{app}');
    WriteEnvFile(AppDir + '\.env', HostConfigPage.Values[0], HostConfigPage.Values[1]);
    WriteEnvFile(AppDir + '\backend\.env', HostConfigPage.Values[0], HostConfigPage.Values[1]);
  end;
end;
