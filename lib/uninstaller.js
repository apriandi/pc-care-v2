const crypto = require('crypto');
const { runPS, runPSJson } = require('./ps');
const { recordHistory } = require('./settings');
const progress = require('./progress');

let appCache = new Map();

function makeId(key) {
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

async function listInstalledApps(includeStore = false) {
  progress.start('Uninstaller: membaca daftar aplikasi Win32', 0);
  const { data: win32 } = await runPSJson(`
    $paths = @(
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
    )
    $seen = @{}
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($p in $paths) {
      Get-ItemProperty $p -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_.SystemComponent -eq 1) { return }
        $name = [string]$_.DisplayName
        $uninst = [string]$_.UninstallString
        if ([string]::IsNullOrWhiteSpace($name) -or [string]::IsNullOrWhiteSpace($uninst)) { return }
        $ver = [string]$_.DisplayVersion
        $k = ($name.Trim().ToLower() + '|' + $ver.Trim().ToLower())
        if ($seen.ContainsKey($k)) { return }
        $seen[$k] = $true
        $size = 0
        if ($_.EstimatedSize) { try { $size = [int64]$_.EstimatedSize } catch {} }
        $list.Add([PSCustomObject]@{
          name = $name.Trim()
          publisher = [string]$_.Publisher
          version = $ver
          installDate = [string]$_.InstallDate
          sizeKB = $size
          installLocation = [string]$_.InstallLocation
          uninstallString = $uninst
          modifyPath = [string]$_.ModifyPath
          type = 'Win32'
        })
      }
    }
    $list | Sort-Object name | ConvertTo-Json -Compress -Depth 3
  `, { timeout: 30000 });

  let storeApps = [];
  if (includeStore) {
    progress.update({ label: 'Uninstaller: membaca aplikasi Microsoft Store', current: '' });
    const res = await runPSJson(`
      Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -eq 'Store' } |
      Select-Object @{n='name';e={$_.Name}},
                    @{n='publisher';e={$_.Publisher}},
                    @{n='version';e={$_.Version}},
                    @{n='installDate';e={''}},
                    @{n='sizeKB';e={0}},
                    @{n='installLocation';e={$_.InstallLocation}},
                    @{n='packageFullName';e={$_.PackageFullName}},
                    @{n='modifyPath';e={''}},
                    @{n='type';e={'Store'}} |
      Sort-Object name | ConvertTo-Json -Compress -Depth 3
    `, { timeout: 30000 });
    storeApps = res.data;
  }

  appCache = new Map();
  progress.update({ label: `Uninstaller: menyusun ${win32.length + storeApps.length} aplikasi`, current: '' });
  const combined = [];
  for (const item of [...win32, ...storeApps]) {
    if (!item || !item.name) continue;
    const key = `${item.type}|${item.name}|${item.version}|${item.packageFullName || item.uninstallString || ''}`;
    const id = makeId(key);
    appCache.set(id, item);
    combined.push({
      id,
      name: item.name,
      publisher: item.publisher || '-',
      version: item.version || '-',
      installDate: item.installDate || '',
      sizeKB: Number(item.sizeKB || 0),
      installLocation: item.installLocation || '',
      hasRepair: Boolean(item.modifyPath),
      type: item.type
    });
  }
  progress.finish();
  return combined;
}

async function launchCmd(rawCmd) {
  return runPS(`
    $raw = $env:TARGET_CMD.Trim()
    try {
      if (Test-Path -LiteralPath $raw -PathType Leaf) {
        Start-Process -FilePath $raw
      } elseif ($raw.StartsWith('"')) {
        $m = [regex]::Match($raw, '^"([^"]+)"\\s*(.*)$')
        $file = $m.Groups[1].Value
        $arg  = $m.Groups[2].Value
        if ([string]::IsNullOrWhiteSpace($arg)) { Start-Process -FilePath $file }
        else { Start-Process -FilePath $file -ArgumentList $arg }
      } elseif ($raw -match '^([^\\s]+\\.exe)\\s*(.*)$') {
        $file = $matches[1]
        $arg  = $matches[2]
        if ([string]::IsNullOrWhiteSpace($arg)) { Start-Process -FilePath $file }
        else { Start-Process -FilePath $file -ArgumentList $arg }
      } else {
        $parts = $raw -split '\\s+', 2
        $file = $parts[0]
        $arg  = if ($parts.Count -gt 1) { $parts[1] } else { '' }
        if ([string]::IsNullOrWhiteSpace($arg)) { Start-Process -FilePath $file }
        else { Start-Process -FilePath $file -ArgumentList $arg }
      }
      Write-Output 'OK'
    } catch {
      Write-Output ('ERR:' + $_.Exception.Message)
    }
  `, { env: { TARGET_CMD: rawCmd }, timeout: 25000 });
}

async function uninstallApp(id) {
  const entry = appCache.get(id);
  if (!entry) return { ok: false, message: 'Aplikasi tidak ditemukan di cache. Muat ulang daftar terlebih dahulu.' };
  progress.start(`Uninstaller: memproses "${entry.name}"`, 0);

  if (entry.type === 'Store') {
    const res = await runPS(`
      try {
        Remove-AppxPackage -Package $env:PKG_FULL -ErrorAction Stop
        Write-Output 'OK'
      } catch {
        Write-Output ('ERR:' + $_.Exception.Message)
      }
    `, { env: { PKG_FULL: entry.packageFullName }, timeout: 90000 });
    if (res.stdout.includes('OK')) {
      recordHistory({ module: 'Uninstaller', action: `Uninstall Store App: ${entry.name}`, itemsCount: 1, status: 'OK' });
      progress.finish();
      return { ok: true, message: `Berhasil menghapus aplikasi Store: ${entry.name}` };
    }
    progress.finish();
    return { ok: false, message: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal menghapus aplikasi Store.' };
  }

  let cmd = String(entry.uninstallString || '').trim();
  if (!cmd) { progress.finish(); return { ok: false, message: 'Perintah uninstall tidak tersedia.' }; }
  if (/msiexec/i.test(cmd) && /\s\/I\{/i.test(cmd)) cmd = cmd.replace(/\/I\{/i, '/X{');

  const res = await launchCmd(cmd);
  if (res.stdout.includes('OK')) {
    recordHistory({ module: 'Uninstaller', action: `Membuka wizard uninstall: ${entry.name}`, itemsCount: 1, status: 'OK' });
    progress.finish();
    return { ok: true, message: `Wizard uninstall "${entry.name}" telah dibuka. Ikuti langkah di jendela installer.` };
  }
  progress.finish();
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal menjalankan uninstaller.' };
}

async function repairApp(id) {
  const entry = appCache.get(id);
  if (!entry || !entry.modifyPath) {
    return { ok: false, message: 'Aplikasi ini tidak menyediakan perintah Repair/Modify.' };
  }
  progress.start(`Uninstaller: membuka Repair/Modify "${entry.name}"`, 0);
  const res = await launchCmd(String(entry.modifyPath));
  if (res.stdout.includes('OK')) {
    progress.finish();
    return { ok: true, message: `Wizard Modify/Repair "${entry.name}" telah dibuka.` };
  }
  progress.finish();
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal membuka wizard Repair/Modify.' };
}

module.exports = { listInstalledApps, uninstallApp, repairApp };
