const { scanCategories, cleanCategories } = require('./cleaner');
const { getSettings, saveSettings, recordHistory } = require('./settings');
const { runPSJson } = require('./ps');

const BROWSER_CAT_MAP = {
  chrome: ['browser_chrome_cache'],
  msedge: ['browser_edge_cache'],
  brave: ['browser_brave_cache'],
  firefox: ['browser_firefox_cache']
};

let status = {
  running: false,
  lastCheck: null,
  lastJunkBytes: 0,
  lastAction: 'Standby',
  alerts: []
};
let prevRunningBrowsers = new Set();
let mainTimer = null;
let browserTimer = null;

function pushAlert(text, bytes = 0) {
  status.alerts.unshift({ id: Date.now() + Math.random(), ts: new Date().toISOString(), text, bytes });
  status.alerts = status.alerts.slice(0, 15);
}

function clearAlerts() {
  status.alerts = [];
  return { ok: true };
}

async function runJunkCheck(forceClean = false) {
  const settings = getSettings();
  const sc = settings.smartClean;
  const quickCats = ['win_user_temp', 'win_thumbs', 'browser_chrome_cache', 'browser_edge_cache', 'browser_brave_cache', 'browser_firefox_cache'];
  try {
    const scan = await scanCategories(quickCats);
    status.lastCheck = new Date().toISOString();
    status.lastJunkBytes = scan.totalBytes;
    const thresholdBytes = (sc.thresholdMB || 500) * 1024 * 1024;
    const mb = (scan.totalBytes / 1048576).toFixed(1);

    if (forceClean || (scan.totalBytes >= thresholdBytes && !sc.notifyOnly)) {
      const res = await cleanCategories(quickCats, 'Smart Cleaning');
      const freedMB = (res.freedBytes / 1048576).toFixed(1);
      status.lastAction = `Auto-clean selesai: ${freedMB} MB dibebaskan (${res.deletedFiles} file).`;
      pushAlert(status.lastAction, res.freedBytes);
    } else if (scan.totalBytes >= thresholdBytes) {
      status.lastAction = `Sampah mencapai ${mb} MB (melewati ambang ${sc.thresholdMB} MB).`;
      pushAlert(`Smart Cleaning mendeteksi ${mb} MB sampah siap dibersihkan.`, scan.totalBytes);
    } else {
      status.lastAction = `Normal (${mb} MB < ambang ${sc.thresholdMB} MB).`;
    }
    saveSettings({ smartClean: { lastCheck: status.lastCheck } });
  } catch (e) {
    status.lastAction = `Cek gagal: ${e.message}`;
  }
  return getSmartStatus();
}

async function checkSchedule() {
  const settings = getSettings();
  const sc = settings.smartClean;
  if (!sc.enabled || sc.schedule === 'off') return;
  const last = sc.lastScheduledRun ? new Date(sc.lastScheduledRun).getTime() : 0;
  const now = Date.now();
  const shouldRun =
    (sc.schedule === 'daily' && now - last > 24 * 3600 * 1000) ||
    (sc.schedule === 'weekly' && now - last > 7 * 24 * 3600 * 1000);
  if (shouldRun) {
    await runJunkCheck(true);
    saveSettings({ smartClean: { lastScheduledRun: new Date().toISOString() } });
  }
}

async function checkBrowserClose() {
  const settings = getSettings();
  const sc = settings.smartClean;
  if (!sc.enabled || !sc.autoCleanOnBrowserClose || !sc.browsers.length) {
    prevRunningBrowsers.clear();
    return;
  }
  const { data } = await runPSJson(`
    Get-Process chrome,msedge,brave,firefox -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty ProcessName -Unique | ConvertTo-Json -Compress
  `, { timeout: 10000 });
  const nowRunning = new Set((data || []).map((x) => String(x).toLowerCase()));

  for (const b of prevRunningBrowsers) {
    if (!nowRunning.has(b) && sc.browsers.includes(b)) {
      const cats = BROWSER_CAT_MAP[b] || [];
      if (cats.length) {
        const res = await cleanCategories(cats, `Smart Cleaning (${b})`);
        const mb = (res.freedBytes / 1048576).toFixed(1);
        const msg = `${b} ditutup — cache dibersihkan otomatis (${mb} MB).`;
        status.lastAction = msg;
        pushAlert(msg, res.freedBytes);
        recordHistory({ module: 'Smart Cleaning', action: msg, freedBytes: res.freedBytes, itemsCount: res.deletedFiles, status: 'OK' });
      }
    }
  }
  prevRunningBrowsers = nowRunning;
}

function reconfigureDaemon() {
  if (mainTimer) { clearInterval(mainTimer); mainTimer = null; }
  if (browserTimer) { clearInterval(browserTimer); browserTimer = null; }

  const settings = getSettings();
  const sc = settings.smartClean;
  status.running = Boolean(sc.enabled);
  if (!sc.enabled) {
    status.lastAction = 'Smart Cleaning nonaktif.';
    return;
  }

  const intervalMs = Math.max(1, Number(sc.checkIntervalMin) || 5) * 60 * 1000;
  status.lastAction = `Aktif — mengecek tiap ${sc.checkIntervalMin} menit.`;
  mainTimer = setInterval(() => {
    runJunkCheck(false).catch(() => {});
    checkSchedule().catch(() => {});
  }, intervalMs);
  browserTimer = setInterval(() => {
    checkBrowserClose().catch(() => {});
  }, 30000);

  if (sc.schedule === 'on_start') {
    setTimeout(() => runJunkCheck(true).catch(() => {}), 8000);
  }
}

function getSmartStatus() {
  const settings = getSettings();
  return { ...status, config: settings.smartClean };
}

function updateSmartConfig(partial) {
  const next = saveSettings({ smartClean: partial });
  reconfigureDaemon();
  return { ok: true, config: next.smartClean, status: getSmartStatus() };
}

module.exports = { reconfigureDaemon, getSmartStatus, updateSmartConfig, runJunkCheck, clearAlerts };
