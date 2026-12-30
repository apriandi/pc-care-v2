const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { runPSJson, moveToRecycleBin, isProtectedRoot } = require('./ps');
const { recordHistory } = require('./settings');
const progress = require('./progress');

const CAT_EXTS = {
  pictures: new Set(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg', '.heic', '.tiff', '.psd', '.raw', '.ico']),
  music: new Set(['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.wma', '.mid']),
  videos: new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.mpeg', '.3gp']),
  documents: new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.rtf', '.csv', '.md', '.odt', '.ods', '.json', '.xml']),
  compressed: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.iso', '.cab']),
  email: new Set(['.pst', '.ost', '.eml', '.msg', '.mbox']),
  programs: new Set(['.exe', '.msi', '.dll', '.sys', '.bat', '.cmd', '.ps1', '.apk', '.jar'])
};

let lastDiskFiles = new Map();
let lastCategoryFiles = {};

function classifyExt(ext) {
  const low = ext.toLowerCase();
  for (const [cat, set] of Object.entries(CAT_EXTS)) {
    if (set.has(low)) return cat;
  }
  return 'other';
}

async function listDrives() {
  const { data } = await runPSJson(`
    Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" |
    Select-Object @{n='drive';e={$_.DeviceID}},
                  @{n='label';e={$_.VolumeName}},
                  @{n='fs';e={$_.FileSystem}},
                  @{n='totalBytes';e={[int64]$_.Size}},
                  @{n='freeBytes';e={[int64]$_.FreeSpace}} |
    ConvertTo-Json -Compress
  `, { timeout: 15000 });
  return {
    homeDir: os.homedir(),
    drives: data
  };
}

async function analyzeDisk({ targetPath = os.homedir(), maxFiles = 80000 } = {}) {
  const resolved = path.resolve(targetPath || os.homedir());
  if (!fs.existsSync(resolved)) {
    throw new Error('Folder/drive tidak ditemukan.');
  }

  const categories = {
    pictures: { label: 'Gambar', color: '#3b82f6', count: 0, bytes: 0 },
    videos: { label: 'Video', color: '#8b5cf6', count: 0, bytes: 0 },
    music: { label: 'Musik & Audio', color: '#10b981', count: 0, bytes: 0 },
    documents: { label: 'Dokumen', color: '#f59e0b', count: 0, bytes: 0 },
    compressed: { label: 'Arsip / ISO', color: '#ec4899', count: 0, bytes: 0 },
    email: { label: 'Email', color: '#06b6d4', count: 0, bytes: 0 },
    programs: { label: 'Program / Installer', color: '#f97316', count: 0, bytes: 0 },
    other: { label: 'Lainnya', color: '#64748b', count: 0, bytes: 0 }
  };

  const skipDirs = new Set(['$recycle.bin', 'system volume information', 'windows']);
  const largest = [];
  const folderSizes = new Map();
  const catFiles = {};
  for (const k of Object.keys(categories)) catFiles[k] = [];
  const allFiles = new Map();
  let scannedFiles = 0;
  let totalBytes = 0;
  let truncated = false;

  const stack = [resolved];
  progress.start(`Menganalisis: ${resolved}`, 0);
  while (stack.length > 0) {
    if (scannedFiles >= maxFiles) { truncated = true; break; }
    const cur = stack.pop();
    let entries;
    try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name.toLowerCase())) continue;
        stack.push(full);
      } else if (ent.isFile()) {
        if (scannedFiles >= maxFiles) { truncated = true; break; }
        try {
          const st = await fsp.lstat(full);
          if (st.isSymbolicLink()) continue;
          scannedFiles++;
          totalBytes += st.size;
          const cat = classifyExt(path.extname(ent.name));
          categories[cat].count++;
          categories[cat].bytes += st.size;
          const rec = { name: ent.name, path: full, category: cat, sizeBytes: st.size, mtime: st.mtime.toISOString() };
          catFiles[cat].push(rec);
          allFiles.set(full.toLowerCase(), rec);

          const rel = path.relative(resolved, full);
          const topSeg = rel.split(path.sep)[0] || '(Root)';
          folderSizes.set(topSeg, (folderSizes.get(topSeg) || 0) + st.size);
          if (scannedFiles % 400 === 0) progress.update({ count: scannedFiles, current: topSeg });

          if (largest.length < 100 || st.size > largest[largest.length - 1].sizeBytes) {
            largest.push(rec);
            if (largest.length > 120) {
              largest.sort((a, b) => b.sizeBytes - a.sizeBytes);
              largest.length = 100;
            }
          }
        } catch {}
      }
    }
  }

  largest.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const topFiles = largest.slice(0, 100);
  lastDiskFiles = allFiles;
  lastCategoryFiles = catFiles;

  const topFolders = [...folderSizes.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20);

  progress.finish();
  return {
    targetPath: resolved,
    scannedFiles,
    totalBytes,
    truncated,
    categories: Object.entries(categories)
      .map(([key, v]) => ({ key, ...v, percent: totalBytes > 0 ? Math.round((v.bytes / totalBytes) * 1000) / 10 : 0 }))
      .sort((a, b) => b.bytes - a.bytes),
    topFolders,
    topFiles
  };
}

function getCategoryFiles(cat, limit = 2000) {
  const list = lastCategoryFiles[cat] || [];
  const sorted = [...list].sort((a, b) => b.sizeBytes - a.sizeBytes);
  const totalBytes = sorted.reduce((a, f) => a + f.sizeBytes, 0);
  return {
    category: cat,
    total: sorted.length,
    totalBytes,
    truncated: sorted.length > limit,
    files: sorted.slice(0, limit)
  };
}

async function deleteAnalyzedFiles(paths = []) {
  const uniq = [...new Set(paths)];
  progress.start(`Memindahkan ${uniq.length} file ke Recycle Bin`, uniq.length);
  let deleted = 0, failed = 0, freedBytes = 0, di = 0;
  for (const p of uniq) {
    di++;
    progress.tick(di, uniq.length, undefined, path.basename(String(p)));
    const meta = lastDiskFiles.get(String(p).toLowerCase());
    if (!meta || isProtectedRoot(meta.path)) { failed++; continue; }
    const r = await moveToRecycleBin(meta.path);
    if (r.ok) { deleted++; freedBytes += meta.sizeBytes; lastDiskFiles.delete(String(p).toLowerCase()); }
    else failed++;
  }
  progress.finish();
  recordHistory({ module: 'Disk Analyzer', action: `Hapus ${deleted} file besar ke Recycle Bin`, freedBytes, itemsCount: deleted, status: failed ? 'Sebagian' : 'OK' });
  return { deleted, failed, freedBytes };
}

module.exports = { listDrives, analyzeDisk, deleteAnalyzedFiles, getCategoryFiles };
