const { execFile } = require('child_process');

const filePath = 'C:\\Users\\igorc\\OneDrive\\Documentos\\Jogos\\Need for Speed Heat.lnk';
const safePath = filePath.replace(/'/g, "''");
const psCmd = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$sh=New-Object -ComObject WScript.Shell;$s=$sh.CreateShortcut('${safePath}');@{target=$s.TargetPath;args=$s.Arguments;workingDir=$s.WorkingDirectory;icon=$s.IconLocation}|ConvertTo-Json -Compress`;

execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { encoding: 'utf8' }, (err, stdout, stderr) => {
  console.log('stdout:', stdout);
  console.log('stderr:', stderr);
});
