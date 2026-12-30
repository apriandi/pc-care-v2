const fs = require('fs');
const path = require('path');
const os = require('os');
const { DATA_DIR, runPS, runPSJson, isAdmin } = require('./ps');
const { recordHistory } = require('./settings');

const CTX_BACKUP_FILE = path.join(DATA_DIR, 'context-backup.json');
function readCtxBackup() {
  try { return JSON.parse(fs.readFileSync(CTX_BACKUP_FILE, 'utf8')); }
  catch { return {}; }
}
function writeCtxBackup(obj) {
  fs.writeFileSync(CTX_BACKUP_FILE, JSON.stringify(obj, null, 2), 'utf8');
}

function resolveChromeMsg(val, extDir, defaultLocale) {
  if (!val || !val.startsWith('__MSG_') || !val.endsWith('__')) return val || '';
  const key = val.slice(6, -2);
  const locales = [defaultLocale, 'en', 'en_US', 'id'].filter(Boolean);
  for (const loc of locales) {
    const msgFile = path.join(extDir, '_locales', loc, 'messages.json');
    if (fs.existsSync(msgFile)) {
      try {
        const msgs = JSON.parse(fs.readFileSync(msgFile, 'utf8'));
        const entry = msgs[key] || msgs[key.toLowerCase()];
        if (entry && entry.message) return entry.message;
      } catch {}
    }
  }
  return val;
}

function listBrowserPlugins() {
  const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const plugins = [];

  const chromiums = [
    { browser: 'Chrome', userData: path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data'), manageUrl: 'chrome://extensions' },
    { browser: 'Edge', userData: path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'), manageUrl: 'edge://extensions' },
    { browser: 'Brave', userData: path.join(LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'), manageUrl: 'brave://extensions' }
  ];

  for (const br of chromiums) {
    if (!fs.existsSync(br.userData)) continue;
    let profiles = [];
    try {
      profiles = fs.readdirSync(br.userData, { withFileTypes: true })
        .filter((e) => e.isDirectory() && (e.name === 'Default' || /^Profile \d+$/i.test(e.name)))
        .map((e) => e.name);
    } catch {}
    for (const prof of profiles) {
      const extRoot = path.join(br.userData, prof, 'Extensions');
      if (!fs.existsSync(extRoot)) continue;
      let ids = [];
      try { ids = fs.readdirSync(extRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
      for (const extId of ids) {
        const idDir = path.join(extRoot, extId);
        let vers = [];
        try { vers = fs.readdirSync(idDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse(); } catch {}
        if (!vers.length) continue;
        const verDir = path.join(idDir, vers[0]);
        const manifestPath = path.join(verDir, 'manifest.json');
        if (!fs.existsSync(manifestPath)) continue;
        try {
          const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          const name = resolveChromeMsg(m.name, verDir, m.default_locale) || extId;
          plugins.push({
            browser: br.browser,
            profile: prof,
            id: extId,
            name,
            version: m.version || vers[0],
            description: resolveChromeMsg(m.description, verDir, m.default_locale) || '',
            enabled: true,
            path: verDir,
            manageUrl: br.manageUrl
          });
        } catch {}
      }
    }
  }

  // Firefox
  const ffRoot = path.join(APPDATA, 'Mozilla', 'Firefox', 'Profiles');
  if (fs.existsSync(ffRoot)) {
    try {
      for (const prof of fs.readdirSync(ffRoot, { withFileTypes: true })) {
        if (!prof.isDirectory()) continue;
        const ej = path.join(ffRoot, prof.name, 'extensions.json');
        if (!fs.existsSync(ej)) continue;
        const data = JSON.parse(fs.readFileSync(ej, 'utf8'));
        for (const a of (data.addons || [])) {
          if (a.type !== 'extension' || a.location === 'app-builtin') continue;
          plugins.push({
            browser: 'Firefox',
            profile: prof.name,
            id: a.id || '',
            name: (a.defaultLocale && a.defaultLocale.name) || a.id || 'Extension',
            version: a.version || '-',
            description: (a.defaultLocale && a.defaultLocale.description) || '',
            enabled: Boolean(a.active),
            path: a.path || path.join(ffRoot, prof.name, 'extensions'),
            manageUrl: 'about:addons'
          });
        }
      }
    } catch {}
  }

  return plugins.sort((a, b) => a.browser.localeCompare(b.browser) || a.name.localeCompare(b.name));
}

async function listStartupItems() {
  const admin = await isAdmin();

  const { data: runItems } = await runPSJson(`
    $sources = @(
      @{ scope='HKCU'; path='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; app='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' },
      @{ scope='HKLM'; path='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; app='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' },
      @{ scope='HKLM32'; path='HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; app='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32' }
    )
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($s in $sources) {
      if (-not (Test-Path $s.path)) { continue }
      $props = Get-ItemProperty -Path $s.path -ErrorAction SilentlyContinue
      $approved = if (Test-Path $s.app) { Get-ItemProperty -Path $s.app -ErrorAction SilentlyContinue } else { $null }
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*') { continue }
        $enabled = $true
        if ($approved -and $approved.PSObject.Properties.Name -contains $p.Name) {
          $bytes = $approved.($p.Name)
          if ($bytes -is [byte[]] -and $bytes.Length -ge 1) {
            if ($bytes[0] -eq 3 -or $bytes[0] -eq 1 -or ($bytes[0] -band 1) -eq 1) { $enabled = $false }
          }
        }
        $list.Add([PSCustomObject]@{ name=$p.Name; command=[string]$p.Value; scope=$s.scope; enabled=$enabled; approvedPath=$s.app })
      }
    }
    $list | Sort-Object name | ConvertTo-Json -Compress
  `, { timeout: 45000 });

  const { data: folderItems } = await runPSJson(`
    $dirs = @(
      @{ scope='User'; dir=[Environment]::GetFolderPath('Startup'); app='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' },
      @{ scope='Common'; dir=[Environment]::GetFolderPath('CommonStartup'); app='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' }
    )
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($d in $dirs) {
      if (-not (Test-Path $d.dir)) { continue }
      $approved = if (Test-Path $d.app) { Get-ItemProperty -Path $d.app -ErrorAction SilentlyContinue } else { $null }
      Get-ChildItem -Path $d.dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
        $enabled = $true
        if ($approved -and $approved.PSObject.Properties.Name -contains $_.Name) {
          $bytes = $approved.($_.Name)
          if ($bytes -is [byte[]] -and $bytes.Length -ge 1 -and (($bytes[0] -band 1) -eq 1)) { $enabled = $false }
        }
        $list.Add([PSCustomObject]@{ name=$_.Name; path=$_.FullName; scope=$d.scope; enabled=$enabled; approvedPath=$d.app })
      }
    }
    $list | ConvertTo-Json -Compress
  `, { timeout: 30000 });

  const { data: tasks } = await runPSJson(`
    Get-ScheduledTask | Where-Object {
      $_.TaskPath -notlike '\\Microsoft\\*' -and
      ($_.Triggers | Where-Object { $_.CimClass.CimClassName -match 'Logon|Boot' })
    } | Select-Object @{n='name';e={$_.TaskName}},
                      @{n='taskPath';e={$_.TaskPath}},
                      @{n='state';e={[string]$_.State}},
                      @{n='enabled';e={$_.State -ne 'Disabled'}} |
    Sort-Object name | ConvertTo-Json -Compress
  `, { timeout: 60000 });

  const { data: ctxItems } = await runPSJson(`
    $roots = @(
      @{ area='File (*)'; path='Registry::HKEY_CLASSES_ROOT\\*\\shellEx\\ContextMenuHandlers' },
      @{ area='Directory'; path='Registry::HKEY_CLASSES_ROOT\\Directory\\shellEx\\ContextMenuHandlers' },
      @{ area='Folder'; path='Registry::HKEY_CLASSES_ROOT\\Folder\\shellEx\\ContextMenuHandlers' },
      @{ area='Desktop'; path='Registry::HKEY_CLASSES_ROOT\\Directory\\Background\\shellEx\\ContextMenuHandlers' }
    )
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($r in $roots) {
      Get-ChildItem -LiteralPath $r.path -ErrorAction SilentlyContinue | ForEach-Object {
        $clsid = [string](Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue).'(default)'
        if ([string]::IsNullOrWhiteSpace($clsid)) { return }
        $isDisabled = $clsid.StartsWith('-')
        $list.Add([PSCustomObject]@{
          area = $r.area
          name = $_.PSChildName
          keyPath = $_.PSPath
          clsid = $clsid
          enabled = (-not $isDisabled)
        })
      }
    }
    $list | Sort-Object area, name | ConvertTo-Json -Compress
  `, { timeout: 45000 });

  const browserPlugins = listBrowserPlugins();

  return {
    isAdmin: admin,
    registry: runItems.map((x) => ({ ...x, needsAdmin: x.scope.startsWith('HKLM') && !admin })),
    folders: folderItems.map((x) => ({ ...x, needsAdmin: x.scope === 'Common' && !admin })),
    tasks,
    contextMenu: ctxItems.map((x) => ({ ...x, needsAdmin: !admin })),
    browserPlugins
  };
}

async function toggleApprovedStartup({ approvedPath, name, enable }) {
  const admin = await isAdmin();
  if (String(approvedPath).startsWith('HKLM:') && !admin) {
    return { ok: false, message: 'Mengubah item startup HKLM/Common memerlukan hak akses Administrator.' };
  }
  const flag = enable ? 2 : 3;
  const res = await runPS(`
    try {
      if (-not (Test-Path $env:APP_PATH)) { New-Item -Path $env:APP_PATH -Force | Out-Null }
      $arr = [byte[]]($env:FLAG_BYTE,0,0,0,0,0,0,0,0,0,0,0)
      Set-ItemProperty -Path $env:APP_PATH -Name $env:ITEM_NAME -Value $arr -Type Binary -ErrorAction Stop
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { APP_PATH: approvedPath, ITEM_NAME: name, FLAG_BYTE: String(flag) } });
  if (res.stdout.includes('OK')) {
    recordHistory({ module: 'Startup Manager', action: `${enable ? 'Aktifkan' : 'Nonaktifkan'} startup: ${name}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `"${name}" ${enable ? 'diaktifkan' : 'dinonaktifkan'} untuk boot berikutnya.` };
  }
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal mengubah status startup.' };
}

async function toggleScheduledTask({ taskPath, name, enable }) {
  const res = await runPS(`
    try {
      if ($env:DO_ENABLE -eq '1') {
        Enable-ScheduledTask -TaskPath $env:T_PATH -TaskName $env:T_NAME -ErrorAction Stop | Out-Null
      } else {
        Disable-ScheduledTask -TaskPath $env:T_PATH -TaskName $env:T_NAME -ErrorAction Stop | Out-Null
      }
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { T_PATH: taskPath, T_NAME: name, DO_ENABLE: enable ? '1' : '0' } });
  if (res.stdout.includes('OK')) {
    return { ok: true, message: `Task "${name}" ${enable ? 'diaktifkan' : 'dinonaktifkan'}.` };
  }
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal mengubah Scheduled Task.' };
}

async function toggleContextMenu({ keyPath, clsid, enable }) {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Mengubah menu konteks Explorer memerlukan hak akses Administrator.' };
  const backup = readCtxBackup();
  let newVal;
  if (enable) {
    newVal = backup[keyPath] || String(clsid || '').replace(/^-+/, '');
  } else {
    const clean = String(clsid || '').replace(/^-+/, '');
    backup[keyPath] = clean;
    writeCtxBackup(backup);
    newVal = '-' + clean;
  }

  const res = await runPS(`
    try {
      Set-ItemProperty -LiteralPath $env:K_PATH -Name '(default)' -Value $env:NEW_VAL -ErrorAction Stop
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { K_PATH: keyPath, NEW_VAL: newVal } });
  if (res.stdout.includes('OK')) {
    recordHistory({ module: 'Context Menu', action: `${enable ? 'Aktifkan' : 'Nonaktifkan'} handler: ${keyPath.split('\\').pop()}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `Item menu konteks berhasil ${enable ? 'diaktifkan' : 'dinonaktifkan'}.` };
  }
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal mengubah menu konteks.' };
}

module.exports = { listStartupItems, toggleApprovedStartup, toggleScheduledTask, toggleContextMenu, listBrowserPlugins };
