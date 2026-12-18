import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function runPowerShell(script, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

function escapePsSingle(str) {
  return String(str).replace(/'/g, "''");
}

/**
 * Opens a native Windows folder picker dialog (using modern OpenFileDialog trick
 * with fallback to FolderBrowserDialog) so the user can browse folders cleanly.
 */
export async function pickFolderDialog(initialDir = '') {
  if (process.platform !== 'win32') {
    throw new Error('Native folder picker is only supported on Windows');
  }
  const safeInitial = initialDir && fs.existsSync(initialDir) ? escapePsSingle(initialDir) : '';
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.StartPosition = 'CenterScreen'
$owner.Width = 1
$owner.Height = 1
$owner.ShowInTaskbar = $false

$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.ValidateNames = $false
$dialog.CheckFileExists = $false
$dialog.CheckPathExists = $true
$dialog.FileName = 'Select Folder'
$dialog.Title = 'Select a Video Folder'
${safeInitial ? `$dialog.InitialDirectory = '${safeInitial}'` : ''}

$result = $dialog.ShowDialog($owner)
$owner.Dispose()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  $selected = [System.IO.Path]::GetDirectoryName($dialog.FileName)
  Write-Output $selected
}
`;
  const selected = await runPowerShell(script, 180000);
  return selected || null;
}

export function revealInExplorer(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error('File or folder does not exist');
  }
  if (process.platform === 'win32') {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      execFile('explorer.exe', [resolved], { windowsHide: false });
    } else {
      execFile('explorer.exe', [`/select,${resolved}`], { windowsHide: false });
    }
    return true;
  }
  return false;
}

export async function moveToRecycleBin(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error('File does not exist');
  }
  if (process.platform === 'win32') {
    const safePath = escapePsSingle(resolved);
    const script = `
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
  '${safePath}',
  [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
  [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
)
Write-Output 'OK'
`;
    await runPowerShell(script, 30000);
    return true;
  }
  fs.unlinkSync(resolved);
  return true;
}
