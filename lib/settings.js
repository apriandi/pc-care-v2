const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./ps');

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

const DEFAULT_SETTINGS = {
  onlyOlderThan24h: true,
  secureDelete: false,
  securePasses: 1,
  customIncludes: [],
  customExcludes: ['*.sys', 'hiberfil.sys', 'pagefile.sys'],
  cookiesToKeep: [
    'google.com',
    'accounts.google.com',
    'youtube.com',
    'microsoft.com',
    'live.com',
    'github.com',
    'whatsapp.com'
  ],
  ignoredSoftwareIds: [],
  ignoredDriverIds: [],
  boostProfiles: [
    {
      id: 'work-focus',
      name: 'Mode Fokus / Hemat RAM',
      apps: ['Discord', 'Spotify', 'Steam', 'EpicGamesLauncher'],
      services: []
    },
    {
      id: 'gaming-boost',
      name: 'Mode Gaming / Performa',
      apps: ['OneDrive', 'Teams', 'Slack', 'Discord'],
      services: []
    }
  ],
  smartClean: {
    enabled: false,
    thresholdMB: 500,
    notifyOnly: true,
    autoCleanOnBrowserClose: false,
    browsers: ['chrome', 'msedge', 'brave', 'firefox'],
    schedule: 'off', // 'off' | 'daily' | 'weekly' | 'on_start'
    checkIntervalMin: 5,
    lastScheduledRun: null,
    lastCheck: null
  }
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mergeSettings(raw = {}) {
  const s = deepClone(DEFAULT_SETTINGS);
  if (typeof raw.onlyOlderThan24h === 'boolean') s.onlyOlderThan24h = raw.onlyOlderThan24h;
  if (typeof raw.secureDelete === 'boolean') s.secureDelete = raw.secureDelete;
  if ([1, 3, 7].includes(Number(raw.securePasses))) s.securePasses = Number(raw.securePasses);
  if (Array.isArray(raw.customIncludes)) s.customIncludes = raw.customIncludes.map((x) => String(x).trim()).filter(Boolean).slice(0, 100);
  if (Array.isArray(raw.customExcludes)) s.customExcludes = raw.customExcludes.map((x) => String(x).trim()).filter(Boolean).slice(0, 200);
  if (Array.isArray(raw.cookiesToKeep)) s.cookiesToKeep = [...new Set(raw.cookiesToKeep.map((x) => String(x).trim().toLowerCase()).filter(Boolean))].slice(0, 300);
  if (Array.isArray(raw.ignoredSoftwareIds)) s.ignoredSoftwareIds = [...new Set(raw.ignoredSoftwareIds.map((x) => String(x).trim()).filter(Boolean))];
  if (Array.isArray(raw.ignoredDriverIds)) s.ignoredDriverIds = [...new Set(raw.ignoredDriverIds.map((x) => String(x).trim()).filter(Boolean))];
  if (Array.isArray(raw.boostProfiles)) {
    s.boostProfiles = raw.boostProfiles
      .filter((p) => p && p.name)
      .map((p) => ({
        id: String(p.id || crypto.randomBytes(4).toString('hex')),
        name: String(p.name).trim(),
        apps: Array.isArray(p.apps) ? p.apps.map((a) => String(a).trim()).filter(Boolean) : [],
        services: Array.isArray(p.services) ? p.services.map((v) => String(v).trim()).filter(Boolean) : []
      }))
      .slice(0, 20);
  }
  if (raw.smartClean && typeof raw.smartClean === 'object') {
    const sc = raw.smartClean;
    if (typeof sc.enabled === 'boolean') s.smartClean.enabled = sc.enabled;
    if (Number(sc.thresholdMB) >= 50) s.smartClean.thresholdMB = Math.min(50000, Number(sc.thresholdMB));
    if (typeof sc.notifyOnly === 'boolean') s.smartClean.notifyOnly = sc.notifyOnly;
    if (typeof sc.autoCleanOnBrowserClose === 'boolean') s.smartClean.autoCleanOnBrowserClose = sc.autoCleanOnBrowserClose;
    if (Array.isArray(sc.browsers)) s.smartClean.browsers = sc.browsers.filter((b) => ['chrome', 'msedge', 'brave', 'firefox'].includes(b));
    if (['off', 'daily', 'weekly', 'on_start'].includes(sc.schedule)) s.smartClean.schedule = sc.schedule;
    if (Number(sc.checkIntervalMin) >= 1) s.smartClean.checkIntervalMin = Math.min(120, Number(sc.checkIntervalMin));
    s.smartClean.lastScheduledRun = sc.lastScheduledRun || null;
    s.smartClean.lastCheck = sc.lastCheck || null;
  }
  return s;
}

function getSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return mergeSettings(raw);
  } catch {
    return deepClone(DEFAULT_SETTINGS);
  }
}

function saveSettings(partial = {}) {
  const cur = getSettings();
  const next = mergeSettings({
    ...cur,
    ...partial,
    smartClean: { ...cur.smartClean, ...(partial.smartClean || {}) }
  });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function resetSettings() {
  const def = deepClone(DEFAULT_SETTINGS);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(def, null, 2), 'utf8');
  return def;
}

function getHistory() {
  try {
    const arr = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function recordHistory({ module, action, freedBytes = 0, itemsCount = 0, status = 'OK', detail = '' }) {
  const list = getHistory();
  list.unshift({
    id: crypto.randomBytes(6).toString('hex'),
    ts: new Date().toISOString(),
    module: String(module || 'System'),
    action: String(action || '-'),
    freedBytes: Number(freedBytes || 0),
    itemsCount: Number(itemsCount || 0),
    status: String(status || 'OK'),
    detail: String(detail || '').slice(0, 400)
  });
  const trimmed = list.slice(0, 400);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
  return trimmed[0];
}

function clearHistory() {
  fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
  return { ok: true };
}

function getHistoryStats() {
  const list = getHistory();
  let totalFreedBytes = 0;
  let totalItems = 0;
  let totalOps = list.length;
  for (const h of list) {
    totalFreedBytes += Number(h.freedBytes || 0);
    totalItems += Number(h.itemsCount || 0);
  }
  return { totalFreedBytes, totalItems, totalOps, lastRun: list[0] ? list[0].ts : null };
}

module.exports = {
  DEFAULT_SETTINGS,
  getSettings,
  saveSettings,
  resetSettings,
  getHistory,
  recordHistory,
  clearHistory,
  getHistoryStats
};
