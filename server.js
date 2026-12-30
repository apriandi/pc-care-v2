const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { runPS, isAdmin, createRestorePoint, openInExplorer } = require('./lib/ps');
const { getSettings, saveSettings, resetSettings, getHistory, clearHistory, getHistoryStats } = require('./lib/settings');
const { getCategoryMeta, scanCategories, cleanCategories } = require('./lib/cleaner');
const { listInstalledApps, uninstallApp, repairApp } = require('./lib/uninstaller');
const { getPresetFolders, findDuplicates, deleteDuplicatePaths } = require('./lib/duplicates');
const { scanCloud, cleanCloudPaths } = require('./lib/cloud');
const { listDrives, analyzeDisk, deleteAnalyzedFiles, getCategoryFiles } = require('./lib/disk');
const { scanRegistry, fixRegistryIssues, listRegistryBackups, restoreRegistryBackup } = require('./lib/registry');
const { listWipeDrives, getWipeStatus, cancelWipe, runFreeSpaceWipe, shredFiles } = require('./lib/wiper');
const { getOptimizerOverview, stopProcessByName, sleepService, wakeService, wakeAllServices, setPowerPlan, applyBoostProfile, saveBoostProfiles } = require('./lib/optimizer');
const { getTweaksState, applyTweak } = require('./lib/tweaks');
const { listStartupItems, toggleApprovedStartup, toggleScheduledTask, toggleContextMenu } = require('./lib/startup');
const { reconfigureDaemon, getSmartStatus, updateSmartConfig, runJunkCheck, clearAlerts } = require('./lib/smartclean');
const { scanSoftwareUpdates, setSoftwareIgnored, upgradeSoftware, fixProblemDevice, getDriverInventory, setDriverIgnored, scanWindowsUpdateDrivers, installWindowsUpdateDrivers, backupDrivers, restoreDrivers } = require('./lib/updater');
const { listRestorePoints, openSystemRestoreUI, listRecycleBinItems, restoreRecycleBinItems, listShadowCopies, checkWinFR } = require('./lib/recovery');
const { getSystemInfo, generateBatteryReport } = require('./lib/sysinfo');
const { getPrivacyOverview, saveCookiesToKeep, cleanBrowserCookies, setWindowsPrivacyToggle } = require('./lib/privacy');
const { runHealthCheck } = require('./lib/health');
const { runDeepDetox, getDetoxStatus } = require('./lib/detox');
const progress = require('./lib/progress');

const app = express();
const PORT = Number(process.env.PORT || 3845);
const TOKEN_FILE = process.env.ELECTRON_MODE === '1'
  ? path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'PC-Care-v2', 'data', 'app-token')
  : path.join(__dirname, 'data', 'app-token');

function loadAppToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (/^[a-f0-9]{32,128}$/i.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.writeFileSync(TOKEN_FILE, t, 'utf8'); } catch {}
  return t;
}
const APP_TOKEN = loadAppToken();

app.use(express.json({ limit: '4mb' }));

// Guard Host header & serve token ke index.html
app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.get('/', (_req, res) => {
  const htmlPath = path.join(__dirname, 'public', 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8').replace('"__APP_TOKEN__"', `"${APP_TOKEN}"`);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(html);
});

app.get('/index.html', (_req, res) => res.redirect('/'));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// Lindungi seluruh /api/* dengan token lokal
app.use('/api', (req, res, next) => {
  if (req.headers['x-app-token'] !== APP_TOKEN) {
    return res.status(403).json({ error: 'Token sesi tidak valid. Muat ulang halaman.' });
  }
  next();
});

const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (e) {
    progress.finish();
    if (!res.headersSent) res.status(500).json({ error: e.message || String(e) });
  }
};

// Progress job global untuk overlay animasi di frontend
app.get('/api/progress', wrap(async () => {
  const p = progress.get();
  return { active: Boolean(p), ...(p || {}) };
}));

// System status footer
app.get('/api/status', wrap(async () => {
  const admin = await isAdmin();
  const { stdout } = await runPS(`
    $os = Get-CimInstance Win32_OperatingSystem
    $c = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
    [PSCustomObject]@{
      os = $os.Caption
      freeRamGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
      totalRamGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
      freeDiskGB = [math]::Round($c.FreeSpace / 1GB, 1)
      totalDiskGB = [math]::Round($c.Size / 1GB, 1)
    } | ConvertTo-Json -Compress
  `, { timeout: 15000 });
  const stats = JSON.parse(stdout || '{}');
  return { isAdmin: admin, ...stats, smartAlerts: getSmartStatus().alerts.length };
}));

app.post('/api/open-explorer', wrap(async (req) => openInExplorer(req.body?.path)));

// Health Check
app.post('/api/health/scan', wrap(async () => runHealthCheck()));

// Deep Detox (Nuclear Clean)
app.post('/api/detox/start', wrap(async (req) => runDeepDetox(req.body || {})));
app.get('/api/detox/status', wrap(async () => getDetoxStatus()));

// Custom Clean
app.get('/api/cleaner/categories', wrap(async () => ({ categories: getCategoryMeta(), settings: getSettings() })));
app.post('/api/cleaner/scan', wrap(async (req) => scanCategories(Array.isArray(req.body?.ids) ? req.body.ids : null)));
app.post('/api/cleaner/clean', wrap(async (req) => cleanCategories(Array.isArray(req.body?.ids) ? req.body.ids : [])));

// Uninstaller
app.get('/api/uninstaller/list', wrap(async (req) => ({ apps: await listInstalledApps(req.query.store === '1') })));
app.post('/api/uninstaller/uninstall', wrap(async (req) => uninstallApp(req.body?.id)));
app.post('/api/uninstaller/repair', wrap(async (req) => repairApp(req.body?.id)));

// Duplicate Finder
app.get('/api/duplicates/presets', wrap(async () => ({ folders: getPresetFolders() })));
app.post('/api/duplicates/scan', wrap(async (req) => findDuplicates(req.body || {})));
app.post('/api/duplicates/delete', wrap(async (req) => deleteDuplicatePaths(req.body?.paths || [], Boolean(req.body?.secure))));

// Cloud Drive Cleaner
app.post('/api/cloud/scan', wrap(async (req) => scanCloud(req.body || {})));
app.post('/api/cloud/clean', wrap(async (req) => cleanCloudPaths(req.body?.paths || [])));

// Disk Analyzer
app.get('/api/disk/drives', wrap(async () => listDrives()));
app.post('/api/disk/analyze', wrap(async (req) => analyzeDisk(req.body || {})));
app.get('/api/disk/category-files', wrap(async (req) => getCategoryFiles(String(req.query.cat || ''))));
app.post('/api/disk/delete', wrap(async (req) => deleteAnalyzedFiles(req.body?.paths || [])));

// Registry Cleaner
app.post('/api/registry/scan', wrap(async () => scanRegistry()));
app.post('/api/registry/fix', wrap(async (req) => fixRegistryIssues(req.body?.ids || [])));
app.get('/api/registry/backups', wrap(async () => ({ backups: listRegistryBackups() })));
app.post('/api/registry/restore', wrap(async (req) => restoreRegistryBackup(req.body?.name)));

// Drive Wiper & File Shredder
app.get('/api/wiper/drives', wrap(async () => ({ drives: await listWipeDrives(), status: getWipeStatus() })));
app.post('/api/wiper/start', wrap(async (req) => runFreeSpaceWipe(req.body || {})));
app.get('/api/wiper/status', wrap(async () => getWipeStatus()));
app.post('/api/wiper/cancel', wrap(async () => cancelWipe()));
app.post('/api/wiper/shred', wrap(async (req) => shredFiles(req.body?.paths || [], req.body?.passes || 3)));

// Performance Optimizer
app.get('/api/optimizer/overview', wrap(async () => getOptimizerOverview()));
app.post('/api/optimizer/process/stop', wrap(async (req) => stopProcessByName(req.body?.name)));
app.post('/api/optimizer/service/sleep', wrap(async (req) => sleepService(req.body?.name)));
app.post('/api/optimizer/service/wake', wrap(async (req) => wakeService(req.body?.name)));
app.post('/api/optimizer/service/wake-all', wrap(async () => wakeAllServices()));
app.post('/api/optimizer/powerplan', wrap(async (req) => setPowerPlan(req.body?.guid)));
app.post('/api/optimizer/boost', wrap(async (req) => applyBoostProfile(req.body?.id)));
app.post('/api/optimizer/profiles', wrap(async (req) => saveBoostProfiles(req.body?.profiles || [])));
app.get('/api/tweaks', wrap(async () => getTweaksState()));
app.post('/api/tweaks/apply', wrap(async (req) => applyTweak(req.body?.id, Boolean(req.body?.enabled))));

// Startup Manager (+ Context Menu + Browser Plugins)
app.get('/api/startup/list', wrap(async () => listStartupItems()));
app.post('/api/startup/toggle-approved', wrap(async (req) => toggleApprovedStartup(req.body || {})));
app.post('/api/startup/toggle-task', wrap(async (req) => toggleScheduledTask(req.body || {})));
app.post('/api/startup/toggle-context', wrap(async (req) => toggleContextMenu(req.body || {})));

// Smart Cleaning (Premium Daemon)
app.get('/api/smartclean/status', wrap(async () => getSmartStatus()));
app.post('/api/smartclean/config', wrap(async (req) => updateSmartConfig(req.body || {})));
app.post('/api/smartclean/run-now', wrap(async (req) => runJunkCheck(Boolean(req.body?.forceClean))));
app.post('/api/smartclean/clear-alerts', wrap(async () => clearAlerts()));

// Software Updater (Premium)
app.post('/api/updater/software/scan', wrap(async () => scanSoftwareUpdates()));
app.post('/api/updater/software/upgrade', wrap(async (req) => upgradeSoftware(req.body?.ids || [])));
app.post('/api/updater/software/ignore', wrap(async (req) => setSoftwareIgnored(req.body?.id, Boolean(req.body?.ignore))));

// Driver Updater (Premium)
app.get('/api/updater/drivers/inventory', wrap(async () => getDriverInventory()));
app.post('/api/updater/drivers/ignore', wrap(async (req) => setDriverIgnored(req.body?.name, Boolean(req.body?.ignore))));
app.post('/api/updater/drivers/scan-wu', wrap(async () => scanWindowsUpdateDrivers()));
app.post('/api/updater/drivers/install-wu', wrap(async (req) => installWindowsUpdateDrivers(req.body?.ids || [])));
app.post('/api/updater/drivers/backup', wrap(async () => backupDrivers()));
app.post('/api/updater/drivers/restore', wrap(async (req) => restoreDrivers(req.body?.name)));
app.post('/api/updater/drivers/device-action', wrap(async (req) => fixProblemDevice(req.body?.instanceId, req.body?.action)));

// System Restore & File Recovery (Pro Plus / Recuva Companion)
app.get('/api/recovery/restore-points', wrap(async () => listRestorePoints()));
app.post('/api/recovery/restore-point', wrap(async (req) => createRestorePoint(req.body?.description || 'PC Care Backup')));
app.post('/api/recovery/open-rstrui', wrap(async () => openSystemRestoreUI()));
app.get('/api/recovery/recycle-bin', wrap(async () => listRecycleBinItems()));
app.post('/api/recovery/recycle-restore', wrap(async (req) => restoreRecycleBinItems(req.body?.binPaths || [])));
app.get('/api/recovery/shadows', wrap(async () => listShadowCopies()));
app.get('/api/recovery/winfr', wrap(async () => checkWinFR()));

// System Info (Speccy-style)
app.get('/api/sysinfo/overview', wrap(async () => getSystemInfo()));
app.post('/api/sysinfo/battery', wrap(async () => generateBatteryReport()));

// Privacy & Cookies
app.get('/api/privacy/overview', wrap(async () => getPrivacyOverview()));
app.post('/api/privacy/cookies-keep', wrap(async (req) => saveCookiesToKeep(req.body?.list || [])));
app.post('/api/privacy/cookies-clean', wrap(async (req) => cleanBrowserCookies(req.body?.id)));
app.post('/api/privacy/windows-toggle', wrap(async (req) => setWindowsPrivacyToggle(req.body || {})));

// Options & History
app.get('/api/settings', wrap(async () => ({ settings: getSettings(), stats: getHistoryStats() })));
app.post('/api/settings', wrap(async (req) => {
  const next = saveSettings(req.body || {});
  reconfigureDaemon();
  return { ok: true, settings: next };
}));
app.post('/api/settings/reset', wrap(async () => {
  const next = resetSettings();
  reconfigureDaemon();
  return { ok: true, settings: next };
}));
app.post('/api/settings/import', wrap(async (req) => {
  const next = saveSettings(req.body?.settings || {});
  reconfigureDaemon();
  return { ok: true, settings: next };
}));
app.get('/api/history', wrap(async () => ({ history: getHistory(), stats: getHistoryStats() })));
app.post('/api/history/clear', wrap(async () => clearHistory()));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`PC Care v2 aktif di http://127.0.0.1:${PORT}`);
  reconfigureDaemon();
});
