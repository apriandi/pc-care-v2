const { runHealthCheck } = require('./health');
const { cleanCategories } = require('./cleaner');
const { scanRegistry, fixRegistryIssues } = require('./registry');
const { getPrivacyOverview, setWindowsPrivacyToggle } = require('./privacy');
const { listStartupItems } = require('./startup');
const { getDriverInventory } = require('./updater');
const { getSettings, recordHistory } = require('./settings');
const progress = require('./progress');

// Kategori aman untuk Deep Detox — tanpa prefetch, update cache, dan recycle bin (opsional)
const DETOX_CLEAN_IDS = [
  'win_user_temp', 'win_sys_temp', 'win_thumbs', 'win_wer',
  'browser_chrome_cache', 'browser_edge_cache', 'browser_brave_cache', 'browser_opera_cache', 'browser_firefox_cache',
  'app_vscode_cache', 'app_discord_cache', 'app_teams_cache', 'app_steam_cache', 'app_dx_shader', 'app_npm_cache',
  'win_dns_cache'
];

const TOTAL_STEPS = 7;

let job = {
  running: false,
  step: '',
  index: 0,
  total: TOTAL_STEPS,
  log: [],
  freedBytes: 0,
  deletedFiles: 0,
  registryFixed: 0,
  privacyFixed: 0,
  startupEnabled: 0,
  problemDevices: 0,
  scoreBefore: null,
  scoreAfter: null,
  startedAt: null,
  finishedAt: null,
  status: 'idle', // idle | running | done | error
  error: ''
};

function pushLog(text, kind = 'info') {
  job.log.push({ ts: new Date().toISOString(), text, kind });
  if (job.log.length > 200) job.log = job.log.slice(-200);
}

function getDetoxStatus() {
  return { ...job, log: [...job.log] };
}

function fmtMB(b) { return `${(Number(b || 0) / 1048576).toFixed(1)} MB`; }

async function runStep(name, fn) {
  job.step = name;
  job.index++;
  pushLog(`▶ ${name}`, 'step');
  const t0 = Date.now();
  try {
    const r = await fn();
    pushLog(`✓ ${name} selesai (${((Date.now() - t0) / 1000).toFixed(1)}s)${r && r.note ? ' — ' + r.note : ''}`, 'ok');
    return r;
  } catch (e) {
    pushLog(`✗ ${name} gagal: ${e.message}`, 'err');
    return null;
  }
}

async function runDeepDetox({ includeRecycleBin = false } = {}) {
  if (job.running) return getDetoxStatus();

  job = {
    running: true,
    step: 'Persiapan',
    index: 0,
    total: TOTAL_STEPS,
    log: [],
    freedBytes: 0,
    deletedFiles: 0,
    registryFixed: 0,
    privacyFixed: 0,
    startupEnabled: 0,
    problemDevices: 0,
    scoreBefore: null,
    scoreAfter: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: 'running',
    error: ''
  };
  pushLog('Deep Detox dimulai — menyiapkan baseline health check.', 'info');

  (async () => {
    try {
      // 1. Baseline
      const h1 = await runStep('Baseline Health Check', async () => {
        const h = await runHealthCheck();
        job.scoreBefore = h.score;
        return { note: `skor ${h.score}/100, sampah ${fmtMB(h.junkBytes)}` };
      });
      if (!h1) throw new Error('Baseline health check gagal — batalkan.');

      // 2. Deep Clean semua kategori aman
      await runStep('Deep Clean (semua kategori aman)', async () => {
        const ids = [...DETOX_CLEAN_IDS];
        if (includeRecycleBin) ids.push('win_recycle_bin');
        const r = await cleanCategories(ids, 'Deep Detox');
        job.freedBytes = r.freedBytes;
        job.deletedFiles = r.deletedFiles;
        return { note: `${fmtMB(r.freedBytes)} dibebaskan, ${r.deletedFiles} file` };
      });

      // 3. Registry Fix (backup .reg otomatis)
      await runStep('Registry Cleaner (fix + backup .reg)', async () => {
        const scan = await scanRegistry();
        if (!scan.issues.length) return { note: 'tidak ada temuan' };
        const ids = scan.issues.map((i) => i.id);
        const r = await fixRegistryIssues(ids);
        job.registryFixed = r.fixed || 0;
        return { note: `${r.fixed} entri diperbaiki, cadangan: ${r.backupName}` };
      });

      // 4. Privacy Lockdown
      await runStep('Privacy Lockdown (proteksi Windows)', async () => {
        const ov = await getPrivacyOverview();
        const targets = (ov.windowsPrivacy || []).filter((w) => !w.isProtected && !w.needsAdmin);
        let ok = 0;
        for (const w of targets) {
          const r = await setWindowsPrivacyToggle({ id: w.id, protect: true });
          if (r.ok) ok++;
        }
        job.privacyFixed = ok;
        return { note: `${ok}/${targets.length} pengaturan diamankan` };
      });

      // 5. Audit Startup (read-only)
      await runStep('Audit Startup Items', async () => {
        const s = await listStartupItems();
        job.startupEnabled =
          s.registry.filter((x) => x.enabled).length +
          s.folders.filter((x) => x.enabled).length +
          s.tasks.filter((x) => x.enabled).length;
        return { note: `${job.startupEnabled} item aktif — nonaktifkan manual di Startup Manager bila perlu` };
      });

      // 6. Audit Driver (read-only)
      await runStep('Audit Perangkat & Driver', async () => {
        const d = await getDriverInventory();
        job.problemDevices = (d.problemDevices || []).length;
        return { note: `${job.problemDevices} perangkat non-OK` };
      });

      // 7. Final Health Check
      await runStep('Final Health Check (bandingkan skor)', async () => {
        const h2 = await runHealthCheck();
        job.scoreAfter = h2.score;
        return { note: `skor ${h2.score}/100` };
      });

      job.status = 'done';
      pushLog('Deep Detox selesai.', 'ok');
      recordHistory({
        module: 'Deep Detox',
        action: `Nuclear clean: ${fmtMB(job.freedBytes)}, ${job.registryFixed} registry, ${job.privacyFixed} privasi`,
        freedBytes: job.freedBytes,
        itemsCount: job.deletedFiles,
        status: 'OK'
      });
    } catch (e) {
      job.status = 'error';
      job.error = e.message;
      pushLog(`Deep Detox dihentikan: ${e.message}`, 'err');
    } finally {
      job.running = false;
      job.finishedAt = new Date().toISOString();
      job.step = '';
      progress.finish();
    }
  })();

  return getDetoxStatus();
}

module.exports = { runDeepDetox, getDetoxStatus };
