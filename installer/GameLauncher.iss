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
