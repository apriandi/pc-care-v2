const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { moveToRecycleBin, secureDeleteFile } = require('./ps');
const { getSettings, recordHistory } = require('./settings');
const progress = require('./progress');

const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'windows', 'program files', 'program files (x86)',
  'programdata', 'appdata', '$recycle.bin', 'system volume information'
]);

const EXT_FILTERS = {
  all: null,
  images: new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.tiff', '.raw']),
  videos: new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v']),
  music: new Set(['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.wma']),
  docs: new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.rtf']),
  archives: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.iso'])
};

let lastDupCache = new Map();
let lastGroupMap = new Map();

function getPresetFolders() {
  const home = os.homedir();
  const candidates = [
    { label: 'Downloads', path: path.join(home, 'Downloads') },
    { label: 'Documents', path: path.join(home, 'Documents') },
    { label: 'Pictures', path: path.join(home, 'Pictures') },
    { label: 'Videos', path: path.join(home, 'Videos') },
    { label: 'Music', path: path.join(home, 'Music') },
    { label: 'Desktop', path: path.join(home, 'Desktop') }
  ];
  return candidates.filter((c) => fs.existsSync(c.path));
}

async function hashPartial(filePath, size) {
  const chunkSize = 65536;
  if (size <= chunkSize * 2) return hashFull(filePath);
  const fh = await fsp.open(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const head = Buffer.alloc(chunkSize);
    const tail = Buffer.alloc(chunkSize);
    const hRead = await fh.read(head, 0, chunkSize, 0);
    const tRead = await fh.read(tail, 0, chunkSize, size - chunkSize);
    hash.update(head.subarray(0, hRead.bytesRead));
    hash.update(tail.subarray(0, tRead.bytesRead));
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

function hashFull(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function findDuplicates({
  folders = [],
  minSizeKB = 100,
  filterType = 'all',
  matchBy = 'content', // 'content' | 'name_size' | 'name_only'
  ignoreHidden = true,
  maxFiles = 50000,
  saveCache = true
} = {}) {
  const minBytes = Math.max(1, Number(minSizeKB) || 100) * 1024;
  const extSet = EXT_FILTERS[filterType] || null;
  const settings = getSettings();
  const excludes = settings.customExcludes || [];
  const bucketMap = new Map();
  let scannedFiles = 0;

  const uniqueRoots = [...new Set(
    folders.filter((f) => f && fs.existsSync(f)).map((f) => path.resolve(f))
  )];

  const isExcl = (p) => excludes.some((r) => {
    const low = p.toLowerCase();
    const rule = String(r).toLowerCase();
    if (!rule) return false;
    return rule.startsWith('*.') ? path.basename(low).endsWith(rule.slice(1)) : low.includes(rule);
  });

  const seenPaths = new Set();
  progress.start('Duplicate Finder: mengumpulkan file kandidat', 0);
  for (const root of uniqueRoots) {
    const stack = [root];
    while (stack.length > 0 && scannedFiles < maxFiles) {
      const cur = stack.pop();
      let entries;
      try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        if (ignoreHidden && ent.name.startsWith('.')) continue;
        const full = path.join(cur, ent.name);
        if (isExcl(full)) continue;
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(ent.name.toLowerCase())) continue;
          stack.push(full);
        } else if (ent.isFile()) {
          const norm = full.toLowerCase();
          if (seenPaths.has(norm)) continue;
          seenPaths.add(norm);
          if (extSet && !extSet.has(path.extname(ent.name).toLowerCase())) continue;
          try {
            const st = await fsp.lstat(full);
            if (st.isSymbolicLink() || st.size < minBytes) continue;
            scannedFiles++;
            if (scannedFiles % 500 === 0) progress.update({ count: scannedFiles, current: ent.name });
            let key;
            if (matchBy === 'name_only') key = ent.name.toLowerCase();
            else if (matchBy === 'name_size') key = `${ent.name.toLowerCase()}|${st.size}`;
            else key = String(st.size);
            if (!bucketMap.has(key)) bucketMap.set(key, []);
            bucketMap.get(key).push({ path: full, name: ent.name, dir: cur, sizeBytes: st.size, mtime: st.mtime.toISOString() });
          } catch {}
        }
      }
    }
  }

  let hashOps = 0;
  let finalMap = new Map();
  if (matchBy === 'content') {
    const partialMap = new Map();
    const hashTotal = [...bucketMap.values()].filter((f) => f.length >= 2).reduce((a, f) => a + f.length * 2, 0);
    progress.update({ label: 'Duplicate Finder: menghitung hash SHA-256', total: Math.max(1, hashTotal), done: 0, current: '' });
    for (const [sizeKey, files] of bucketMap.entries()) {
      if (files.length < 2) continue;
      for (const f of files) {
        try {
          const pHash = `${sizeKey}:${await hashPartial(f.path, f.sizeBytes)}`;
          if (!partialMap.has(pHash)) partialMap.set(pHash, []);
          partialMap.get(pHash).push(f);
        } catch {}
        if (++hashOps % 25 === 0) progress.tick(hashOps, hashTotal, undefined, path.basename(f.path));
      }
    }
    for (const files of partialMap.values()) {
      if (files.length < 2) continue;
      for (const f of files) {
        try {
          const fHash = await hashFull(f.path);
          if (!finalMap.has(fHash)) finalMap.set(fHash, []);
          finalMap.get(fHash).push(f);
        } catch {}
        if (++hashOps % 10 === 0) progress.tick(hashOps, hashTotal, undefined, path.basename(f.path));
      }
    }
  } else {
    finalMap = bucketMap;
  }

  const groups = [];
  let wastedBytes = 0;
  for (const [hash, files] of finalMap.entries()) {
    if (files.length < 2) continue;
    files.sort((a, b) => new Date(a.mtime) - new Date(b.mtime));
    const sizeBytes = files[0].sizeBytes;
    const waste = matchBy === 'name_only'
      ? files.slice(1).reduce((acc, x) => acc + x.sizeBytes, 0)
      : sizeBytes * (files.length - 1);
    wastedBytes += waste;
    groups.push({ hash: crypto.createHash('sha1').update(String(hash)).digest('hex').slice(0, 12), sizeBytes, files });
  }
  groups.sort((a, b) => (b.sizeBytes * (b.files.length - 1)) - (a.sizeBytes * (a.files.length - 1)));

  if (saveCache) {
    lastDupCache = new Map();
    lastGroupMap = new Map();
    for (const g of groups) {
      lastGroupMap.set(g.hash, g.files.map((x) => x.path.toLowerCase()));
      for (const f of g.files) {
        lastDupCache.set(f.path.toLowerCase(), { hash: g.hash, sizeBytes: f.sizeBytes, realPath: f.path });
      }
    }
  }

  progress.finish();
  return { scannedFiles, totalGroups: groups.length, wastedBytes, matchBy, groups };
}

async function deleteDuplicatePaths(paths = [], useSecure = false) {
  const settings = getSettings();
  const uniqueReq = [...new Set(paths.map((p) => String(p).toLowerCase()))];
  const reqSet = new Set(uniqueReq);

  const groupHit = new Map();
  for (const norm of reqSet) {
    const meta = lastDupCache.get(norm);
    if (!meta) continue;
    groupHit.set(meta.hash, (groupHit.get(meta.hash) || 0) + 1);
  }
  for (const [hash, count] of groupHit.entries()) {
    const total = (lastGroupMap.get(hash) || []).length;
    if (count >= total) {
      return { ok: false, message: 'Keamanan aktif: minimal 1 salinan di setiap grup duplikat harus tetap disimpan.' };
    }
  }

  let deleted = 0, failed = 0, freedBytes = 0;
  const errors = [];
  const reqArr = [...reqSet];
  progress.start(`Menghapus ${reqArr.length} file duplikat`, reqArr.length);
  let di = 0;
  for (const norm of reqArr) {
    di++;
    progress.tick(di, reqArr.length, undefined, path.basename(norm));
    const meta = lastDupCache.get(norm);
    if (!meta) { failed++; errors.push('Path tidak berasal dari hasil scan terakhir.'); continue; }
    const r = useSecure
      ? await secureDeleteFile(meta.realPath, settings.securePasses)
      : await moveToRecycleBin(meta.realPath);
    if (r.ok) {
      deleted++;
      freedBytes += meta.sizeBytes;
      lastDupCache.delete(norm);
      lastGroupMap.set(meta.hash, (lastGroupMap.get(meta.hash) || []).filter((x) => x !== norm));
    } else {
      failed++;
      errors.push(`${path.basename(meta.realPath)}: ${r.error}`);
    }
  }

  recordHistory({
    module: 'Duplicate Finder',
    action: `${useSecure ? 'Shred' : 'Pindah ke Recycle Bin'} ${deleted} file duplikat`,
    freedBytes,
    itemsCount: deleted,
    status: failed ? 'Sebagian' : 'OK'
  });

  progress.finish();
  return { ok: true, deleted, failed, freedBytes, errors };
}

module.exports = { getPresetFolders, findDuplicates, deleteDuplicatePaths };
