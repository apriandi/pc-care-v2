const fs = require('fs');
const path = require('path');
const { DATA_DIR, runPS, runPSJson, isAdmin } = require('./ps');
const { getSettings, saveSettings, recordHistory } = require('./settings');

const STATE_FILE = path.join(DATA_DIR, 'optimizer-state.json');

const PROTECTED_PROCESSES = new Set([
  'system', 'idle', 'smss', 'csrss', 'wininit', 'services', 'lsass', 'winlogon',
  'svchost', 'explorer', 'dwm', 'taskhostw', 'sihost', 'ctfmon', 'conhost',
  'fontdrvhost', 'spoolsv', 'searchhost', 'startmenuexperiencehost', 'runtimebroker',
  'shellexperiencehost', 'node', 'electron', 'cmd', 'powershell', 'pwsh', 'windowsterminal',
  'code', 'securityhealthservice', 'msmpeng', 'audiodg', 'dllhost', 'wudfhost'
]);

const PROTECTED_SERVICE_RX = /^(win|rpc|dcom|crypt|dhcp|dns|eventlog|plugplay|power|profsvc|samss|schedule|security|defender|mpssvc|bfe|audiosrv|audioendpoint|themes|lanman|net|wlansvc|wuauserv|bits|trustedinstaller|themes|termservice|cryptsvc|wmi|usosvc|nsi|lmhosts|gpsvc|appinfo|broker|camsvc|coremessaging|dsm|fontcache|hidserv|iphlpsvc|keyiso|lsm|ncb|netprofm|nlasvc|pcasvc|rasman|rpcss|sens|shellhw|ssdpsrv|sstpsvc|state|stor|sysmain|time|token|user|vault|winmgmt|wsearch)/i;

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { sleptServices: {} }; }
}
function writeState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

async function getOptimizerOverview() {
  const admin = await isAdmin();
  const state = readState();
  const settings = getSettings();

  const { data: procs } = await runPSJson(`
    Get-Process | Where-Object { $_.WorkingSet64 -gt 20MB } |
    Group-Object ProcessName | ForEach-Object {
      $totalWS = ($_.Group | Measure-Object WorkingSet64 -Sum).Sum
      $totalCPU = ($_.Group | Measure-Object CPU -Sum).Sum
      [PSCustomObject]@{
        name = $_.Name
        count = $_.Count
        ramMB = [math]::Round($totalWS / 1MB, 1)
        cpuSec = [math]::Round($totalCPU, 1)
        hasWindow = (($_.Group | Where-Object { $_.MainWindowTitle }).Count -gt 0)
      }
    } | Sort-Object ramMB -Descending | Select-Object -First 35 | ConvertTo-Json -Compress
  `, { timeout: 20000 });

  const processes = procs.map((p) => ({
    ...p,
    protected: PROTECTED_PROCESSES.has(String(p.name || '').toLowerCase())
  }));

  const { data: rawServices } = await runPSJson(`
    Get-CimInstance Win32_Service | ForEach-Object {
      if (-not $_.PathName) { return }
      $p = $_.PathName.ToLower()
      $isWin = $p.StartsWith('c:\\windows\\') -or $p.StartsWith('"c:\\windows\\')
      if (-not $isWin) {
        [PSCustomObject]@{
          name = $_.Name
          displayName = $_.DisplayName
          state = $_.State
          startMode = $_.StartMode
          path = $_.PathName
        }
      }
    } | Sort-Object displayName | Select-Object -First 80 | ConvertTo-Json -Compress
  `, { timeout: 25000 });

  const services = rawServices.map((s) => ({
    ...s,
    protected: PROTECTED_SERVICE_RX.test(s.name || ''),
    sleptByUs: Boolean(state.sleptServices[s.name])
  }));

  const plansOut = await runPS('powercfg /list', { timeout: 10000 });
  const powerPlans = [];
  for (const line of (plansOut.stdout || '').split(/\r?\n/)) {
    const m = line.match(/([0-9a-f-]{36})\s+\((.+?)\)(\s*\*)?/i);
    if (m) powerPlans.push({ guid: m[1], name: m[2].trim(), active: Boolean(m[3]) });
  }

  return {
    isAdmin: admin,
    processes,
    services,
    sleptCount: Object.keys(state.sleptServices).length,
    powerPlans,
    boostProfiles: settings.boostProfiles || []
  };
}

async function stopProcessByName(name) {
  const low = String(name || '').toLowerCase();
  if (!low || PROTECTED_PROCESSES.has(low)) {
    return { ok: false, message: `Proses "${name}" termasuk proses sistem/terlindungi.` };
  }
  const res = await runPS(`
    $procs = Get-Process -Name $env:PROC_NAME -ErrorAction SilentlyContinue
    if (-not $procs) { Write-Output 'NONE'; exit 0 }
    try {
      $procs | ForEach-Object {
        if (-not $_.CloseMainWindow()) { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
      }
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { PROC_NAME: name }, timeout: 15000 });
  if (res.stdout.includes('OK')) {
    recordHistory({ module: 'Performance Optimizer', action: `Tutup aplikasi latar: ${name}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `Permintaan tutup dikirim ke "${name}".` };
  }
  if (res.stdout.includes('NONE')) return { ok: false, message: `Proses "${name}" sudah tidak berjalan.` };
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal menutup proses.' };
}

async function sleepService(serviceName) {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Mengistirahatkan service memerlukan hak akses Administrator.' };
  if (!serviceName || PROTECTED_SERVICE_RX.test(serviceName)) {
    return { ok: false, message: 'Service inti Windows tidak boleh dihentikan.' };
  }
  const infoRes = await runPSJson(`
    $s = Get-CimInstance Win32_Service -Filter ("Name='" + ($env:SVC_NAME -replace "'","''") + "'")
    if ($s) { [PSCustomObject]@{ name=$s.Name; startMode=$s.StartMode; state=$s.State; displayName=$s.DisplayName } | ConvertTo-Json -Compress }
  `, { env: { SVC_NAME: serviceName } });
  const info = infoRes.data[0];
  if (!info) return { ok: false, message: `Service "${serviceName}" tidak ditemukan.` };

  const res = await runPS(`
    try {
      Set-Service -Name $env:SVC_NAME -StartupType Manual -ErrorAction Stop
      Stop-Service -Name $env:SVC_NAME -Force -ErrorAction SilentlyContinue
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { SVC_NAME: serviceName }, timeout: 25000 });

  if (res.stdout.includes('OK')) {
    const state = readState();
    state.sleptServices[serviceName] = {
      previousStartMode: info.startMode === 'Auto' ? 'Automatic' : info.startMode,
      displayName: info.displayName,
      sleptAt: new Date().toISOString()
    };
    writeState(state);
    recordHistory({ module: 'Performance Optimizer', action: `Tidurkan service: ${info.displayName}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `Service "${info.displayName}" ditidurkan (Manual & Stopped).` };
  }
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal menidurkan service.' };
}

async function wakeService(serviceName) {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Memulihkan service memerlukan hak akses Administrator.' };
  const state = readState();
  const prev = state.sleptServices[serviceName];
  const targetMode = (prev && prev.previousStartMode === 'Automatic') ? 'Automatic' : 'Manual';

  const res = await runPS(`
    try {
      Set-Service -Name $env:SVC_NAME -StartupType $env:START_MODE -ErrorAction Stop
      Start-Service -Name $env:SVC_NAME -ErrorAction SilentlyContinue
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { SVC_NAME: serviceName, START_MODE: targetMode }, timeout: 25000 });

  if (res.stdout.includes('OK')) {
    delete state.sleptServices[serviceName];
    writeState(state);
    return { ok: true, message: `Service "${serviceName}" dipulihkan (${targetMode}).` };
  }
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || 'Gagal memulihkan service.' };
}

async function wakeAllServices() {
  const state = readState();
  const names = Object.keys(state.sleptServices);
  let restored = 0;
  for (const n of names) {
    const r = await wakeService(n);
    if (r.ok) restored++;
  }
  return { ok: true, restored, message: `${restored} dari ${names.length} service dipulihkan.` };
}

async function setPowerPlan(guid) {
  if (!/^[0-9a-f-]{36}$/i.test(String(guid || ''))) {
    return { ok: false, message: 'GUID power plan tidak valid.' };
  }
  const r = await runPS('powercfg /setactive $env:PLAN_GUID; if ($LASTEXITCODE -eq 0) { Write-Output "OK" }', { env: { PLAN_GUID: guid } });
  if (r.stdout.includes('OK')) return { ok: true, message: 'Power Plan berhasil diaktifkan.' };
  return { ok: false, message: 'Gagal mengganti Power Plan.' };
}

async function applyBoostProfile(profileId) {
  const settings = getSettings();
  const profile = (settings.boostProfiles || []).find((p) => p.id === profileId);
  if (!profile) return { ok: false, message: 'Boost Profile tidak ditemukan.' };
  let closedApps = 0, sleptSvcs = 0;
  for (const app of profile.apps || []) {
    const r = await stopProcessByName(app);
    if (r.ok) closedApps++;
  }
  for (const svc of profile.services || []) {
    const r = await sleepService(svc);
    if (r.ok) sleptSvcs++;
  }
  recordHistory({ module: 'Performance Optimizer', action: `Boost Profile: ${profile.name}`, itemsCount: closedApps + sleptSvcs, status: 'OK' });
  return { ok: true, message: `Profil "${profile.name}" aktif (${closedApps} aplikasi ditutup, ${sleptSvcs} service ditidurkan).` };
}

function saveBoostProfiles(profiles) {
  const next = saveSettings({ boostProfiles: profiles });
  return { ok: true, boostProfiles: next.boostProfiles };
}

module.exports = {
  getOptimizerOverview,
  stopProcessByName,
  sleepService,
  wakeService,
  wakeAllServices,
  setPowerPlan,
  applyBoostProfile,
  saveBoostProfiles
};
