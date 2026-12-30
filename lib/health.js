const { scanCategories } = require('./cleaner');
const { listStartupItems } = require('./startup');
const { getPrivacyOverview } = require('./privacy');
const { runPSJson } = require('./ps');
const progress = require('./progress');

async function runHealthCheck() {
  progress.start('Health Check: memeriksa 4 pilar (Ruang, Kecepatan, Privasi, Driver)', 0);
  const safeIds = [
    'win_user_temp', 'win_sys_temp', 'win_thumbs', 'win_wer',
    'browser_chrome_cache', 'browser_edge_cache', 'browser_brave_cache', 'browser_firefox_cache',
    'app_vscode_cache', 'app_discord_cache', 'app_steam_cache'
  ];

  const [cleanScan, startup, privacy, pnpProblems] = await Promise.all([
    scanCategories(safeIds).catch(() => ({ totalBytes: 0, totalFiles: 0 })),
    listStartupItems().catch(() => ({ registry: [], folders: [], tasks: [], browserPlugins: [] })),
    getPrivacyOverview().catch(() => ({ windowsPrivacy: [] })),
    runPSJson(`Get-PnpDevice | Where-Object { $_.Status -ne 'OK' -and $_.Status -ne 'Unknown' } | Select-Object FriendlyName, Status | ConvertTo-Json -Compress`, { timeout: 20000 })
      .catch(() => ({ data: [] }))
  ]);

  const enabledStartup =
    startup.registry.filter((x) => x.enabled).length +
    startup.folders.filter((x) => x.enabled).length +
    startup.tasks.filter((x) => x.enabled).length;

  const junkMB = cleanScan.totalBytes / 1048576;
  const problemCount = (pnpProblems.data || []).length;
  const exposedPrivacy = (privacy.windowsPrivacy || []).filter((x) => !x.isProtected).length;

  const spacePenalty = Math.min(30, Math.round(junkMB / 80));
  const speedPenalty = Math.min(25, Math.max(0, (enabledStartup - 5) * 3));
  const privacyPenalty = Math.min(25, exposedPrivacy * 5);
  const driverPenalty = Math.min(20, problemCount * 6);

  const score = Math.max(20, 100 - spacePenalty - speedPenalty - privacyPenalty - driverPenalty);

  progress.finish();
  return {
    score,
    junkBytes: cleanScan.totalBytes,
    junkFiles: cleanScan.totalFiles,
    enabledStartup,
    browserPluginsCount: (startup.browserPlugins || []).length,
    exposedPrivacy,
    problemDevicesCount: problemCount,
    cleanCategoryIds: safeIds,
    pillars: {
      space: { label: 'Ruang (Space)', status: junkMB < 500 ? 'Baik' : (junkMB < 1500 ? 'Perlu Bersih' : 'Penuh Sampah'), detail: `${junkMB.toFixed(1)} MB (${cleanScan.totalFiles} file)`, action: { label: 'Buka Custom Clean', view: 'cleaner' } },
      speed: { label: 'Kecepatan (Speed)', status: enabledStartup <= 6 ? 'Cepat' : 'Cukup Berat', detail: `${enabledStartup} startup aktif`, action: { label: 'Kelola Startup', view: 'startup' } },
      privacy: { label: 'Privasi (Privacy)', status: exposedPrivacy <= 1 ? 'Aman' : 'Perlu Ditinjau', detail: `${exposedPrivacy} pengaturan Windows terbuka`, action: { label: 'Atur Privasi', view: 'privacy' } },
      drivers: { label: 'Perangkat & Driver', status: problemCount === 0 ? 'Sehat' : 'Perhatian', detail: `${problemCount} perangkat non-OK`, action: { label: 'Cek Driver', view: 'drivers' } }
    }
  };
}

module.exports = { runHealthCheck };
