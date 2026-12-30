const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { moveToRecycleBin } = require('./ps');
const { findDuplicates } = require('./duplicates');
const { recordHistory } = require('./settings');
const progress = require('./progress');

const CLUTTER_PATTERNS = [
  /^~\$/,
  /\.tmp$/i,
  /\.bak$/i,
  /\.partial$/i,
  /\.crdownload$/i,
  /^Thumbs\.db$/i,
  /^\.DS_Store$/i
];

let allowedCloudPaths = new Map();

function detectCloudFolders(customPaths = []) {
  const home = os.homedir();
  const defs = [
    { name: 'OneDrive', paths: [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial, path.join(home, 'OneDrive')] },
    { name: 'Google Drive', paths: ['G:\\My Drive', 'G:\\Drive Saya', path.join(home, 'Google Drive'), path.join(home, 'My Drive')] },
    { name: 'Dropbox', paths: [path.join(home, 'Dropbox')] },
    { name: 'iCloud Drive', paths: [path.join(home, 'iCloudDrive')] }
  ];

  const seen = new Set();
  const detected = [];
  for (const d of defs) {
    let found = false;
    for (const p of d.paths) {
      if (!p) continue;
      const resolved = path.resolve(p);
      if (seen.has(resolved.toLowerCase())) continue;
      if (fs.existsSync(resolved)) {
        seen.add(resolved.toLowerCase());
        detected.push({ name: d.name, path: resolved, exists: true });
        found = true;
      }
    }
    if (!found) detected.push({ name: d.name, path: '', exists: false });
  }

  for (const cp of customPaths) {
    if (!cp) continue;
    const resolved = path.resolve(cp);
    if (fs.existsSync(resolved) && !seen.has(resolved.toLowerCase())) {
      seen.add(resolved.toLowerCase());
      detected.push({ name: 'Folder Kustom', path: resolved, exists: true });
    }
  }
  return detected;
}

async function scanCloud({ customPaths = [], largeMB = 50, oldDays = 180 } = {}) {
  const providers = detectCloudFolders(customPaths);
  const largeBytes = Math.max(5, Number(largeMB) || 50) * 1024 * 1024;
  const oldCutoff = Date.now() - Math.max(7, Number(oldDays) || 180) * 86400 * 1000;

  allowedCloudPaths = new Map();
  const clutter = [], large = [], old = [], activeRoots = [];
  const existingProviders = providers.filter((p) => p.exists);
  progress.start(`Memindai ${existingProviders.length} cloud drive`, existingProviders.length);
  let pi = 0;

  for (const prov of providers) {
    if (!prov.exists) {
      Object.assign(prov, { totalFiles: 0, totalBytes: 0, clutterCount: 0, largeCount: 0, oldCount: 0 });
      continue;
    }
    activeRoots.push(prov.path);
    pi++;
    progress.tick(pi, existingProviders.length, `Memindai cloud: ${prov.name}`, prov.name);
    let totalFiles = 0, totalBytes = 0, cCount = 0, lCount = 0, oCount = 0;
    const stack = [prov.path];
    while (stack.length > 0 && totalFiles < 25000) {
      const cur = stack.pop();
      let entries;
      try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === '.Trash' || ent.name === '.dropbox.cache') continue;
          stack.push(full);
        } else if (ent.isFile()) {
          try {
            const st = await fsp.lstat(full);
            if (st.isSymbolicLink()) continue;
            totalFiles++;
            totalBytes += st.size;
            if (totalFiles % 500 === 0) progress.update({ current: `${prov.name}: ${ent.name} (${totalFiles} file)` });
            const rec = { provider: prov.name, name: ent.name, path: full, sizeBytes: st.size, mtime: st.mtime.toISOString() };
            if (CLUTTER_PATTERNS.some((rx) => rx.test(ent.name))) {
              cCount++; clutter.push(rec);
              allowedCloudPaths.set(full.toLowerCase(), { realPath: full, sizeBytes: st.size });
            }
            if (st.size >= largeBytes) {
              lCount++; large.push(rec);
              allowedCloudPaths.set(full.toLowerCase(), { realPath: full, sizeBytes: st.size });
            }
            if (st.mtimeMs < oldCutoff && st.size >= 1024 * 1024) {
              oCount++; old.push(rec);
              allowedCloudPaths.set(full.toLowerCase(), { realPath: full, sizeBytes: st.size });
            }
          } catch {}
        }
      }
    }
    Object.assign(prov, { totalFiles, totalBytes, clutterCount: cCount, largeCount: lCount, oldCount: oCount });
  }

  large.sort((a, b) => b.sizeBytes - a.sizeBytes);
  old.sort((a, b) => new Date(a.mtime) - new Date(b.mtime));

  let dupGroups = [];
  if (activeRoots.length > 0) {
    progress.update({ label: 'Cloud Cleaner: mencari duplikat lintas cloud', total: 0, done: 0 });
    const dupRes = await findDuplicates({ folders: activeRoots, minSizeKB: 256, maxFiles: 15000, saveCache: false });
    dupGroups = dupRes.groups.slice(0, 50);
    progress.start('Cloud Cleaner: menyusun hasil scan', 0);
    for (const g of dupGroups) {
      for (const f of g.files) allowedCloudPaths.set(f.path.toLowerCase(), { realPath: f.path, sizeBytes: f.sizeBytes });
    }
  }

  progress.finish();
  return {
    providers,
    items: {
      clutter: clutter.slice(0, 200),
      large: large.slice(0, 150),
      old: old.slice(0, 150),
      duplicates: dupGroups
    }
  };
}

async function cleanCloudPaths(paths = []) {
  const uniq = [...new Set(paths.map((x) => String(x)))];
  progress.start(`Membersihkan ${uniq.length} file cloud`, uniq.length);
  let deleted = 0, failed = 0, freedBytes = 0, ci = 0;
  const errors = [];
  for (const p of uniq) {
    ci++;
    progress.tick(ci, uniq.length, undefined, path.basename(p));
    const meta = allowedCloudPaths.get(p.toLowerCase());
    if (!meta) { failed++; errors.push(`Path tidak valid: ${p}`); continue; }
    const r = await moveToRecycleBin(meta.realPath);
    if (r.ok) { deleted++; freedBytes += meta.sizeBytes; allowedCloudPaths.delete(p.toLowerCase()); }
    else { failed++; errors.push(`${path.basename(meta.realPath)}: ${r.error}`); }
  }
  progress.finish();
  recordHistory({ module: 'Cloud Drive Cleaner', action: `Membersihkan ${deleted} file cloud`, freedBytes, itemsCount: deleted, status: failed ? 'Sebagian' : 'OK' });
  return { deleted, failed, freedBytes, errors };
}

module.exports = { scanCloud, cleanCloudPaths };
