const fs = require('fs');
const path = require('path');
const os = require('os');
const { runPS, runPSJson, isAdmin } = require('./ps');
const { getSettings, saveSettings, recordHistory } = require('./settings');
const progress = require('./progress');

let sqliteMod = null;
try { sqliteMod = require('node:sqlite'); } catch {}

function findCookieDBs() {
  const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const found = [];

  const chromiums = [
    { browser: 'Chrome', proc: 'chrome', userData: path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data') },
    { browser: 'Edge', proc: 'msedge', userData: path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data') },
    { browser: 'Brave', proc: 'brave', userData: path.join(LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data') }
  ];

  for (const br of chromiums) {
    if (!fs.existsSync(br.userData)) continue;
    try {
      for (const e of fs.readdirSync(br.userData, { withFileTypes: true })) {
        if (e.isDirectory() && (e.name === 'Default' || /^Profile \d+$/i.test(e.name))) {
          for (const rel of [path.join('Network', 'Cookies'), 'Cookies']) {
            const p = path.join(br.userData, e.name, rel);
            if (fs.existsSync(p)) {
              found.push({ id: `${br.browser}:${e.name}`, browser: br.browser, proc: br.proc, profile: e.name, type: 'chromium', path: p });
              break;
            }
          }
        }
      }
    } catch {}
  }

  const ffRoot = path.join(APPDATA, 'Mozilla', 'Firefox', 'Profiles');
  if (fs.existsSync(ffRoot)) {
    try {
      for (const e of fs.readdirSync(ffRoot, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const p = path.join(ffRoot, e.name, 'cookies.sqlite');
        if (fs.existsSync(p)) {
          found.push({ id: `Firefox:${e.name}`, browser: 'Firefox', proc: 'firefox', profile: e.name, type: 'firefox', path: p });
        }
      }
    } catch {}
  }
  return found;
}

async function getRunningBrowsers() {
  const { data } = await runPSJson(`
    Get-Process chrome,msedge,brave,firefox -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty ProcessName -Unique | ConvertTo-Json -Compress
  `, { timeout: 10000 });
  return new Set((data || []).map((x) => String(x).toLowerCase()));
}

function isDomainKept(host, keepList) {
  const h = String(host || '').toLowerCase().replace(/^\./, '');
  return keepList.some((k) => {
    const clean = k.toLowerCase().replace(/^\./, '');
    return h === clean || h.endsWith('.' + clean);
  });
}

async function getPrivacyOverview() {
  const admin = await isAdmin();
  const settings = getSettings();
  const running = await getRunningBrowsers();
  const dbs = findCookieDBs();

  const cookieSummary = dbs.map((d) => {
    let totalDomains = null, toDeleteDomains = null, note = '';
    const isRunning = running.has(d.proc);
    if (isRunning) {
      note = 'Browser sedang berjalan — tutup untuk inspeksi/hapus cookie.';
    } else if (!sqliteMod || !sqliteMod.DatabaseSync) {
      note = 'Inspeksi selektif membutuhkan Node.js 22.5+ (node:sqlite). Daftar Cookies to Keep tetap tersimpan.';
    } else {
      try {
        const db = new sqliteMod.DatabaseSync(d.path, { readOnly: true });
        const table = d.type === 'firefox' ? 'moz_cookies' : 'cookies';
        const col = d.type === 'firefox' ? 'host' : 'host_key';
        const rows = db.prepare(`SELECT DISTINCT ${col} AS host FROM ${table}`).all();
        db.close();
        totalDomains = rows.length;
        toDeleteDomains = rows.filter((r) => !isDomainKept(r.host, settings.cookiesToKeep)).length;
        note = `${totalDomains} domain tersimpan (${toDeleteDomains} di luar allow-list).`;
      } catch (e) {
        note = `DB terkunci / tidak terbaca: ${e.message}`;
      }
    }
    return {
      id: d.id,
      browser: d.browser,
      profile: d.profile,
      isRunning,
      sqliteAvailable: Boolean(sqliteMod && sqliteMod.DatabaseSync),
      totalDomains,
      toDeleteDomains,
      note
    };
  });

  // Audit Windows Privacy & Telemetry
  const { data: winChecks } = await runPSJson(`
    function Get-RegVal($p, $n) {
      if (Test-Path $p) {
        $v = (Get-ItemProperty -Path $p -Name $n -ErrorAction SilentlyContinue).$n
        return $v
      }
      return $null
    }
    @(
      [PSCustomObject]@{
        id='ad_id'; scope='HKCU'; label='Advertising ID Windows'; desc='ID pelacakan iklan aplikasi Windows (Matikan untuk privasi lebih baik).';
        regPath='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo'; valueName='Enabled';
        privacyOnValue=0; currentVal=(Get-RegVal 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo' 'Enabled')
      },
      [PSCustomObject]@{
        id='tips'; scope='HKCU'; label='Tips & Saran Windows'; desc='Saran aplikasi dan notifikasi promosi di Windows Settings/Start.';
        regPath='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager'; valueName='SubscribedContent-338389Enabled';
        privacyOnValue=0; currentVal=(Get-RegVal 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager' 'SubscribedContent-338389Enabled')
      },
      [PSCustomObject]@{
        id='tailored'; scope='HKCU'; label='Pengalaman yang Disesuaikan'; desc='Penggunaan data diagnostik untuk rekomendasi & iklan.';
        regPath='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Privacy'; valueName='TailoredExperiencesWithDiagnosticDataEnabled';
        privacyOnValue=0; currentVal=(Get-RegVal 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Privacy' 'TailoredExperiencesWithDiagnosticDataEnabled')
      },
      [PSCustomObject]@{
        id='bing_search'; scope='HKCU'; label='Pencarian Web Bing di Start Menu'; desc='Mencegah ketikan pencarian Start Menu dikirim ke web Bing.';
        regPath='HKCU:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer'; valueName='DisableSearchBoxSuggestions';
        privacyOnValue=1; currentVal=(Get-RegVal 'HKCU:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer' 'DisableSearchBoxSuggestions')
      },
      [PSCustomObject]@{
        id='activity_upload'; scope='HKLM'; label='Upload Riwayat Aktivitas ke Cloud'; desc='Mencegah sinkronisasi Timeline/Activity History ke Microsoft.';
        regPath='HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System'; valueName='UploadUserActivities';
        privacyOnValue=0; currentVal=(Get-RegVal 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System' 'UploadUserActivities')
      }
    ) | ConvertTo-Json -Compress
  `, { timeout: 15000 });

  const windowsPrivacy = winChecks.map((w) => ({
    ...w,
    isProtected: Number(w.currentVal) === w.privacyOnValue,
    needsAdmin: w.scope === 'HKLM' && !admin
  }));

  return {
    isAdmin: admin,
    nodeVersion: process.version,
    sqliteSupported: Boolean(sqliteMod && sqliteMod.DatabaseSync),
    cookiesToKeep: settings.cookiesToKeep,
    browsers: cookieSummary,
    windowsPrivacy
  };
}

function saveCookiesToKeep(list = []) {
  const next = saveSettings({ cookiesToKeep: list });
  return { ok: true, cookiesToKeep: next.cookiesToKeep };
}

async function cleanBrowserCookies(browserId) {
  if (!sqliteMod || !sqliteMod.DatabaseSync) {
    return { ok: false, message: `Fitur hapus selektif cookie membutuhkan Node.js 22.5+ (saat ini ${process.version}).` };
  }
  const dbs = findCookieDBs();
  const target = dbs.find((d) => d.id === browserId);
  if (!target) return { ok: false, message: 'Database cookie browser tidak ditemukan.' };
  const running = await getRunningBrowsers();
  if (running.has(target.proc)) {
    return { ok: false, message: `${target.browser} masih berjalan. Tutup browser terlebih dahulu.` };
  }

  const settings = getSettings();
  try {
    const db = new sqliteMod.DatabaseSync(target.path);
    const table = target.type === 'firefox' ? 'moz_cookies' : 'cookies';
    const col = target.type === 'firefox' ? 'host' : 'host_key';
    const rows = db.prepare(`SELECT DISTINCT ${col} AS host FROM ${table}`).all();
    const delStmt = db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`);
    progress.start(`Privacy: membersihkan cookie non-allowlist di ${target.browser}`, rows.length);
    let removedDomains = 0, ri = 0;
    for (const r of rows) {
      ri++;
      if (ri % 50 === 0) progress.tick(ri, rows.length, undefined, r.host);
      if (!isDomainKept(r.host, settings.cookiesToKeep)) {
        delStmt.run(r.host);
        removedDomains++;
      }
    }
    db.close();
    progress.finish();
    recordHistory({ module: 'Privacy & Cookies', action: `Hapus cookie dari ${removedDomains} domain di ${target.browser}`, itemsCount: removedDomains, status: 'OK' });
    return { ok: true, removedDomains, message: `${removedDomains} domain cookie di luar allow-list berhasil dihapus dari ${target.browser}.` };
  } catch (e) {
    progress.finish();
    return { ok: false, message: `Gagal membersihkan DB cookie: ${e.message}` };
  }
}

async function setWindowsPrivacyToggle({ id, protect }) {
  const map = {
    ad_id: { path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AdvertisingInfo', name: 'Enabled', on: 0, off: 1, scope: 'HKCU' },
    tips: { path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SubscribedContent-338389Enabled', on: 0, off: 1, scope: 'HKCU' },
    tailored: { path: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Privacy', name: 'TailoredExperiencesWithDiagnosticDataEnabled', on: 0, off: 1, scope: 'HKCU' },
    bing_search: { path: 'HKCU:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer', name: 'DisableSearchBoxSuggestions', on: 1, off: 0, scope: 'HKCU' },
    activity_upload: { path: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System', name: 'UploadUserActivities', on: 0, off: 1, scope: 'HKLM' }
  };
  const cfg = map[id];
  if (!cfg) return { ok: false, message: 'Pengaturan privasi tidak dikenal.' };
  if (cfg.scope === 'HKLM' && !(await isAdmin())) {
    return { ok: false, message: 'Pengaturan ini memerlukan hak akses Administrator.' };
  }
  const val = protect ? cfg.on : cfg.off;
  const r = await runPS(`
    try {
      if (-not (Test-Path $env:R_PATH)) { New-Item -Path $env:R_PATH -Force | Out-Null }
      Set-ItemProperty -Path $env:R_PATH -Name $env:R_NAME -Value ([int]$env:R_VAL) -Type DWord -ErrorAction Stop
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { R_PATH: cfg.path, R_NAME: cfg.name, R_VAL: String(val) } });
  if (r.stdout.includes('OK')) {
    recordHistory({ module: 'Privacy & Cookies', action: `${protect ? 'Aktifkan' : 'Nonaktifkan'} proteksi privasi: ${id}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `Pengaturan privasi "${id}" diperbarui.` };
  }
  return { ok: false, message: r.stdout.replace(/^ERR:/, '') || 'Gagal memperbarui pengaturan privasi.' };
}

module.exports = { getPrivacyOverview, saveCookiesToKeep, cleanBrowserCookies, setWindowsPrivacyToggle };
