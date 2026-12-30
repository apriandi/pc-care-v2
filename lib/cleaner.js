const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { runPS, runCmd, isAdmin, isProtectedRoot, secureDeleteFile } = require('./ps');
const { getSettings, recordHistory } = require('./settings');
const progress = require('./progress');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const TEMP = process.env.TEMP || os.tmpdir();
const PROGRAMDATA = process.env.ProgramData || 'C:\\ProgramData';

function getBrowserProfileDirs(userDataDir, subFolders) {
  const dirs = [];
  if (!fs.existsSync(userDataDir)) return dirs;
  try {
    const entries = fs.readdirSync(userDataDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && (e.name === 'Default' || /^Profile \d+$/i.test(e.name))) {
        for (const sub of subFolders) {
          const full = path.join(userDataDir, e.name, sub);
          if (fs.existsSync(full)) dirs.push(full);
        }
      }
    }
  } catch {}
  return dirs;
}

function getBrowserProfileFiles(userDataDir, fileNames) {
  const files = [];
  if (!fs.existsSync(userDataDir)) return files;
  try {
    const entries = fs.readdirSync(userDataDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && (e.name === 'Default' || /^Profile \d+$/i.test(e.name))) {
        for (const fn of fileNames) {
          const full = path.join(userDataDir, e.name, fn);
          if (fs.existsSync(full)) files.push(full);
        }
      }
    }
  } catch {}
  return files;
}

function getFirefoxSubDirs(sub) {
  const base = path.join(LOCALAPPDATA, 'Mozilla', 'Firefox', 'Profiles');
  const roamingBase = path.join(APPDATA, 'Mozilla', 'Firefox', 'Profiles');
  const dirs = [];
  const root = sub === 'cache2' ? base : roamingBase;
  if (!fs.existsSync(root)) return dirs;
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) {
        const target = path.join(root, e.name, sub);
        if (fs.existsSync(target)) dirs.push(target);
      }
    }
  } catch {}
  return dirs;
}

function getTeamsCacheDirs() {
  const dirs = [
    path.join(APPDATA, 'Microsoft', 'Teams', 'Cache'),
    path.join(APPDATA, 'Microsoft', 'Teams', 'GPUCache'),
    path.join(APPDATA, 'Microsoft', 'Teams', 'Service Worker', 'CacheStorage')
  ];
  // Teams v2 MSIX
  const pkgRoot = path.join(LOCALAPPDATA, 'Packages');
  if (fs.existsSync(pkgRoot)) {
    try {
      for (const e of fs.readdirSync(pkgRoot, { withFileTypes: true })) {
        if (e.isDirectory() && /^MSTeams_/i.test(e.name)) {
          dirs.push(path.join(pkgRoot, e.name, 'LocalCache', 'Microsoft', 'MSTeams', 'EBWebView', 'Default', 'Cache'));
        }
      }
    } catch {}
  }
  return dirs.filter((d) => fs.existsSync(d));
}

function buildCategories(settings = getSettings()) {
  const cats = [
    // ---------- WINDOWS ----------
    {
      id: 'win_user_temp',
      group: 'Windows',
      label: 'File Sementara Pengguna (%TEMP%)',
      desc: 'Sisa instalasi dan cache aplikasi sementara milik akun saat ini.',
      defaultOn: true,
      adminOnly: false,
      respect24h: true,
      targets: () => [{ dir: TEMP }]
    },
    {
      id: 'win_sys_temp',
      group: 'Windows',
      label: 'File Sementara Sistem (Windows\\Temp)',
      desc: 'File sementara sistem Windows (memerlukan Admin).',
      defaultOn: true,
      adminOnly: true,
      respect24h: true,
      targets: () => [{ dir: 'C:\\Windows\\Temp' }]
    },
    {
      id: 'win_thumbs',
      group: 'Windows',
      label: 'Cache Thumbnail Explorer',
      desc: 'Cache pratinjau gambar (thumbcache_*.db) yang dibangun ulang otomatis.',
      defaultOn: true,
      adminOnly: false,
      targets: () => [{ dir: path.join(LOCALAPPDATA, 'Microsoft', 'Windows', 'Explorer'), filePattern: /^thumbcache_.*\.db$/i }]
    },
    {
      id: 'win_wer',
      group: 'Windows',
      label: 'Laporan Error Windows (WER)',
      desc: 'Dump dan log laporan crash aplikasi lama.',
      defaultOn: true,
      adminOnly: false,
      targets: () => [
        { dir: path.join(LOCALAPPDATA, 'Microsoft', 'Windows', 'WER') },
        { dir: path.join(PROGRAMDATA, 'Microsoft', 'Windows', 'WER') }
      ]
    },
    {
      id: 'win_logs',
      group: 'Windows',
      label: 'Windows Log Files (.log)',
      desc: 'Log CBS, DISM, dan Panther lama yang tidak terkunci.',
      defaultOn: false,
      adminOnly: true,
      respect24h: true,
      targets: () => [
        { dir: 'C:\\Windows\\Logs\\CBS', filePattern: /\.log$/i },
        { dir: 'C:\\Windows\\Logs\\DISM', filePattern: /\.log$/i },
        { dir: 'C:\\Windows\\Panther', filePattern: /\.log$/i }
      ]
    },
    {
      id: 'win_dumps',
      group: 'Windows',
      label: 'Memory Dumps (BSOD)',
      desc: 'File Minidump dan CrashDumps untuk diagnostik BSOD.',
      defaultOn: false,
      adminOnly: true,
      warning: 'Hapus hanya jika tidak sedang menganalisis crash BSOD terbaru.',
      targets: () => [
        { dir: 'C:\\Windows\\Minidump', filePattern: /\.dmp$/i },
        { dir: path.join(LOCALAPPDATA, 'CrashDumps'), filePattern: /\.dmp$/i }
      ]
    },
    {
      id: 'win_delivery_opt',
      group: 'Windows',
      label: 'Delivery Optimization Cache',
      desc: 'Cache berbagi pembaruan Windows (jika tersedia).',
      defaultOn: false,
      adminOnly: true,
      targets: () => [{ dir: 'C:\\Windows\\SoftwareDistribution\\DeliveryOptimization\\Cache' }]
    },
    {
      id: 'win_recent',
      group: 'Windows',
      label: 'Pintasan File Terakhir Dibuka (Recent)',
      desc: 'Daftar pintasan .lnk di riwayat cepat Windows (privasi).',
      defaultOn: false,
      adminOnly: false,
      targets: () => [{ dir: path.join(APPDATA, 'Microsoft', 'Windows', 'Recent'), filePattern: /\.lnk$/i }]
    },
    {
      id: 'win_prefetch',
      group: 'Windows',
      label: 'Windows Prefetch',
      desc: 'Cache akselerasi buka aplikasi (.pf). Tidak perlu sering dihapus.',
      defaultOn: false,
      adminOnly: true,
      respect24h: true,
      warning: 'Dapat sedikit memperlambat peluncuran pertama aplikasi.',
      targets: () => [{ dir: 'C:\\Windows\\Prefetch', filePattern: /\.pf$/i }]
    },
    {
      id: 'win_update_cache',
      group: 'Windows',
      label: 'Cache Unduhan Windows Update',
      desc: 'File di SoftwareDistribution\\Download yang tidak terkunci sistem.',
      defaultOn: false,
      adminOnly: true,
      warning: 'Jalankan hanya saat tidak ada proses Windows Update berjalan.',
      targets: () => [{ dir: 'C:\\Windows\\SoftwareDistribution\\Download' }]
    },
    {
      id: 'win_clipboard',
      group: 'Windows',
      label: 'Kosongkan Clipboard',
      desc: 'Menghapus teks/gambar terakhir di clipboard Windows.',
      defaultOn: false,
      adminOnly: false,
      isSpecial: 'clipboard'
    },
    {
      id: 'win_recycle_bin',
      group: 'Windows',
      label: 'Kosongkan Recycle Bin',
      desc: 'Menghapus permanen seluruh item di Recycle Bin.',
      defaultOn: false,
      adminOnly: false,
      isSpecial: 'recycle_bin',
      warning: 'Item di Recycle Bin akan dihapus permanen.'
    },
    {
      id: 'win_dns_cache',
      group: 'Windows',
      label: 'Flush DNS Cache',
      desc: 'Menyegarkan cache resolusi domain Windows (ipconfig /flushdns).',
      defaultOn: true,
      adminOnly: false,
      isSpecial: 'dns'
    },

    // ---------- BROWSER ----------
    {
      id: 'browser_chrome_cache',
      group: 'Browser',
      label: 'Google Chrome — Cache Web',
      desc: 'Cache, Code Cache, dan GPUCache (password & bookmark aman).',
      defaultOn: true,
      adminOnly: false,
      targets: () => getBrowserProfileDirs(
        path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data'),
        ['Cache', 'Code Cache', 'GPUCache', 'Service Worker\\CacheStorage']
      ).map((dir) => ({ dir }))
    },
    {
      id: 'browser_chrome_history',
      group: 'Browser',
      label: 'Google Chrome — Riwayat Browsing & Download',
      desc: 'Menghapus file database History (tutup Chrome lebih dulu).',
      defaultOn: false,
      adminOnly: false,
      warning: 'Menghapus riwayat situs yang dikunjungi & daftar unduhan Chrome.',
      targets: () => getBrowserProfileFiles(
        path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data'),
        ['History', 'History-journal']
      ).map((file) => ({ file }))
    },
    {
      id: 'browser_edge_cache',
      group: 'Browser',
      label: 'Microsoft Edge — Cache Web',
      desc: 'Cache, Code Cache, dan GPUCache Edge.',
      defaultOn: true,
      adminOnly: false,
      targets: () => getBrowserProfileDirs(
        path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'),
        ['Cache', 'Code Cache', 'GPUCache', 'Service Worker\\CacheStorage']
      ).map((dir) => ({ dir }))
    },
    {
      id: 'browser_edge_history',
      group: 'Browser',
      label: 'Microsoft Edge — Riwayat Browsing & Download',
      desc: 'Menghapus file database History Edge (tutup Edge lebih dulu).',
      defaultOn: false,
      adminOnly: false,
      warning: 'Menghapus riwayat kunjungan & daftar unduhan Edge.',
      targets: () => getBrowserProfileFiles(
        path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data'),
        ['History', 'History-journal']
      ).map((file) => ({ file }))
    },
    {
      id: 'browser_brave_cache',
      group: 'Browser',
      label: 'Brave — Cache Web',
      desc: 'Cache, Code Cache, dan GPUCache Brave Browser.',
      defaultOn: true,
      adminOnly: false,
      targets: () => getBrowserProfileDirs(
        path.join(LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'),
        ['Cache', 'Code Cache', 'GPUCache']
      ).map((dir) => ({ dir }))
    },
    {
      id: 'browser_opera_cache',
      group: 'Browser',
      label: 'Opera / Opera GX — Cache Web',
      desc: 'Cache lokal Opera & Opera GX bila terpasang.',
      defaultOn: true,
      adminOnly: false,
      targets: () => [
        path.join(LOCALAPPDATA, 'Opera Software', 'Opera Stable', 'Cache'),
        path.join(LOCALAPPDATA, 'Opera Software', 'Opera GX Stable', 'Cache')
      ].filter((d) => fs.existsSync(d)).map((dir) => ({ dir }))
    },
    {
      id: 'browser_firefox_cache',
      group: 'Browser',
      label: 'Mozilla Firefox — Cache Web',
      desc: 'Folder cache2 seluruh profil Firefox.',
      defaultOn: true,
      adminOnly: false,
      targets: () => getFirefoxSubDirs('cache2').map((dir) => ({ dir }))
    },
    {
      id: 'browser_firefox_history',
      group: 'Browser',
      label: 'Mozilla Firefox — Riwayat & Form (places/formhistory)',
      desc: 'Menghapus riwayat formhistory.sqlite (bookmark tetap aman di places).',
      defaultOn: false,
      adminOnly: false,
      targets: () => getFirefoxSubDirs('formhistory.sqlite').map((file) => ({ file }))
    },

    // ---------- APLIKASI ----------
    {
      id: 'app_vscode_cache',
      group: 'Aplikasi',
      label: 'VS Code — Cache & CachedData',
      desc: 'Cache UI & kompilasi sementara Visual Studio Code.',
      defaultOn: true,
      adminOnly: false,
      targets: () => ['Cache', 'CachedData', 'GPUCache', 'Code Cache']
        .map((s) => path.join(APPDATA, 'Code', s))
        .filter((d) => fs.existsSync(d))
        .map((dir) => ({ dir }))
    },
    {
      id: 'app_discord_cache',
      group: 'Aplikasi',
      label: 'Discord — Cache Media & GPU',
      desc: 'Cache gambar/video sementara Discord (akun tetap login).',
      defaultOn: true,
      adminOnly: false,
      targets: () => ['Cache', 'Code Cache', 'GPUCache']
        .map((s) => path.join(APPDATA, 'discord', s))
        .filter((d) => fs.existsSync(d))
        .map((dir) => ({ dir }))
    },
    {
      id: 'app_teams_cache',
      group: 'Aplikasi',
      label: 'Microsoft Teams — Cache',
      desc: 'Cache aplikasi Teams klasik maupun baru (MSIX).',
      defaultOn: false,
      adminOnly: false,
      targets: () => getTeamsCacheDirs().map((dir) => ({ dir }))
    },
    {
      id: 'app_steam_cache',
      group: 'Aplikasi',
      label: 'Steam — HTML Web Cache',
      desc: 'Cache browser internal Steam (game & save tetap aman).',
      defaultOn: true,
      adminOnly: false,
      targets: () => [path.join(LOCALAPPDATA, 'Steam', 'htmlcache')].filter((d) => fs.existsSync(d)).map((dir) => ({ dir }))
    },
    {
      id: 'app_dx_shader',
      group: 'Aplikasi',
      label: 'DirectX Shader Cache',
      desc: 'Cache shader DirectX (D3DSCache). Aman dibangun ulang otomatis.',
      defaultOn: false,
      adminOnly: false,
      targets: () => [path.join(LOCALAPPDATA, 'D3DSCache')].filter((d) => fs.existsSync(d)).map((dir) => ({ dir }))
    },
    {
      id: 'app_npm_cache',
      group: 'Aplikasi',
      label: 'npm Cache (_cacache)',
      desc: 'Cache paket unduhan Node.js npm.',
      defaultOn: false,
      adminOnly: false,
      targets: () => [path.join(LOCALAPPDATA, 'npm-cache', '_cacache')].filter((d) => fs.existsSync(d)).map((dir) => ({ dir }))
    }
  ];

  // ---------- INCLUDE KUSTOM ----------
  const includes = (settings.customIncludes || []).filter((p) => p && fs.existsSync(p) && !isProtectedRoot(p));
  if (includes.length > 0) {
    cats.push({
      id: 'custom_includes',
      group: 'Kustom',
      label: `Include Kustom (${includes.length} path)`,
      desc: includes.slice(0, 4).join(' • ') + (includes.length > 4 ? ' ...' : ''),
      defaultOn: false,
      adminOnly: false,
      warning: 'Pastikan hanya folder sementara/sampah yang Anda tambahkan di Options > Include.',
      targets: () => includes.map((p) => (fs.lstatSync(p).isDirectory() ? { dir: p } : { file: p }))
    });
  }

  return cats;
}

function isExcluded(filePath, excludes = []) {
  if (!excludes || !excludes.length) return false;
  const low = filePath.toLowerCase();
  const base = path.basename(low);
  for (const raw of excludes) {
    const rule = String(raw || '').trim().toLowerCase();
    if (!rule) continue;
    if (rule.startsWith('*.')) {
      if (base.endsWith(rule.slice(1))) return true;
    } else if (low.includes(rule)) {
      return true;
    }
  }
  return false;
}

function isInsideDir(filePath, rootDir) {
  const rel = path.relative(path.resolve(rootDir), path.resolve(filePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function scanTarget(t, { respect24h = false, excludes = [] } = {}) {
  let fileCount = 0;
  let sizeBytes = 0;
  const cutoff = Date.now() - 86400 * 1000;

  if (t.file) {
    if (!fs.existsSync(t.file) || isExcluded(t.file, excludes)) return { fileCount: 0, sizeBytes: 0 };
    try {
      const st = await fsp.lstat(t.file);
      if (st.isSymbolicLink() || !st.isFile()) return { fileCount: 0, sizeBytes: 0 };
      if (respect24h && st.mtimeMs > cutoff) return { fileCount: 0, sizeBytes: 0 };
      return { fileCount: 1, sizeBytes: st.size };
    } catch { return { fileCount: 0, sizeBytes: 0 }; }
  }

  const rootDir = t.dir;
  if (!rootDir || !fs.existsSync(rootDir)) return { fileCount: 0, sizeBytes: 0 };
  const stack = [rootDir];
  let ops = 0;
  while (stack.length > 0 && ops < 60000) {
    const cur = stack.pop();
    let entries;
    try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      ops++;
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink() || isExcluded(full, excludes)) continue;
      if (ent.isDirectory()) {
        if (!t.filePattern) stack.push(full);
      } else if (ent.isFile()) {
        if (t.filePattern && !t.filePattern.test(ent.name)) continue;
        try {
          const st = await fsp.lstat(full);
          if (st.isSymbolicLink()) continue;
          if (respect24h && st.mtimeMs > cutoff) continue;
          fileCount++;
          sizeBytes += st.size;
        } catch {}
      }
    }
  }
  return { fileCount, sizeBytes };
}

async function cleanTarget(t, { respect24h = false, excludes = [], secure = false, passes = 1 } = {}) {
  let deletedFiles = 0, skippedFiles = 0, freedBytes = 0;
  const cutoff = Date.now() - 86400 * 1000;

  const removeOne = async (fullPath, st) => {
    if (secure) {
      const r = await secureDeleteFile(fullPath, passes);
      if (r.ok) { deletedFiles++; freedBytes += st.size; }
      else skippedFiles++;
    } else {
      await fsp.unlink(fullPath);
      deletedFiles++;
      freedBytes += st.size;
    }
  };

  if (t.file) {
    if (!fs.existsSync(t.file) || isExcluded(t.file, excludes) || isProtectedRoot(t.file)) {
      return { deletedFiles: 0, skippedFiles: 0, freedBytes: 0 };
    }
    try {
      const st = await fsp.lstat(t.file);
      if (st.isSymbolicLink() || !st.isFile()) return { deletedFiles: 0, skippedFiles: 0, freedBytes: 0 };
      if (respect24h && st.mtimeMs > cutoff) return { deletedFiles: 0, skippedFiles: 0, freedBytes: 0 };
      await removeOne(t.file, st);
    } catch { skippedFiles++; }
    return { deletedFiles, skippedFiles, freedBytes };
  }

  const resolvedRoot = path.resolve(t.dir || '');
  if (!t.dir || !fs.existsSync(resolvedRoot) || isProtectedRoot(resolvedRoot)) {
    return { deletedFiles: 0, skippedFiles: 0, freedBytes: 0 };
  }

  const dirsToRemove = [];
  const stack = [resolvedRoot];
  let fileOps = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (!isInsideDir(full, resolvedRoot) || ent.isSymbolicLink() || isExcluded(full, excludes)) continue;
      if (ent.isDirectory()) {
        if (!t.filePattern) {
          stack.push(full);
          dirsToRemove.push(full);
        }
      } else if (ent.isFile()) {
        if (t.filePattern && !t.filePattern.test(ent.name)) continue;
        try {
          const st = await fsp.lstat(full);
          if (st.isSymbolicLink()) continue;
          if (respect24h && st.mtimeMs > cutoff) continue;
          await removeOne(full, st);
          if (++fileOps % 400 === 0) progress.note(`Memproses: ${ent.name} (${deletedFiles + skippedFiles} file)`);
        } catch {
          skippedFiles++;
        }
      }
    }
  }
  for (let i = dirsToRemove.length - 1; i >= 0; i--) {
    const d = dirsToRemove[i];
    if (isInsideDir(d, resolvedRoot)) {
      try { await fsp.rmdir(d); } catch {}
    }
  }
  return { deletedFiles, skippedFiles, freedBytes };
}

async function getRecycleBinStats() {
  const res = await runPS(`
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.Namespace(0xA)
    $items = @($bin.Items())
    $count = $items.Count
    $size = 0
    foreach ($it in $items) {
      try { $size += [int64]$it.Size } catch {}
    }
    @{ count = $count; size = $size } | ConvertTo-Json -Compress
  `, { timeout: 25000 });
  try {
    const obj = JSON.parse(res.stdout || '{}');
    return { fileCount: obj.count || 0, sizeBytes: obj.size || 0 };
  } catch {
    return { fileCount: 0, sizeBytes: 0 };
  }
}

function getCategoryMeta() {
  const settings = getSettings();
  return buildCategories(settings).map(({ targets, ...rest }) => rest);
}

async function scanCategories(ids = null) {
  const admin = await isAdmin();
  const settings = getSettings();
  const cats = buildCategories(settings).filter((c) => !ids || ids.includes(c.id));
  const results = [];
  let totalBytes = 0;
  let totalFiles = 0;

  progress.start(`Memindai ${cats.length} kategori sampah`, cats.length);
  let ci = 0;
  for (const cat of cats) {
    ci++;
    progress.tick(ci, cats.length, `Memindai: ${cat.label}`, cat.label);
    let fileCount = 0;
    let sizeBytes = 0;
    let available = true;

    if (cat.isSpecial === 'recycle_bin') {
      const rb = await getRecycleBinStats();
      fileCount = rb.fileCount;
      sizeBytes = rb.sizeBytes;
    } else if (cat.isSpecial === 'dns' || cat.isSpecial === 'clipboard') {
      fileCount = 1;
      sizeBytes = 0;
    } else {
      const list = cat.targets();
      if (list.length === 0) available = false;
      for (const t of list) {
        const s = await scanTarget(t, {
          respect24h: Boolean(cat.respect24h && settings.onlyOlderThan24h),
          excludes: settings.customExcludes
        });
        fileCount += s.fileCount;
        sizeBytes += s.sizeBytes;
      }
    }

    totalBytes += sizeBytes;
    totalFiles += (cat.isSpecial === 'dns' || cat.isSpecial === 'clipboard') ? 0 : fileCount;

    results.push({
      id: cat.id,
      group: cat.group,
      label: cat.label,
      desc: cat.desc,
      defaultOn: cat.defaultOn,
      adminOnly: cat.adminOnly,
      needsElevation: cat.adminOnly && !admin,
      isAction: Boolean(cat.isSpecial === 'dns' || cat.isSpecial === 'clipboard'),
      warning: cat.warning || null,
      available,
      fileCount,
      sizeBytes
    });
  }

  progress.finish();
  return {
    totalBytes,
    totalFiles,
    isAdmin: admin,
    onlyOlderThan24h: settings.onlyOlderThan24h,
    secureDelete: settings.secureDelete,
    securePasses: settings.securePasses,
    customIncludes: settings.customIncludes,
    customExcludes: settings.customExcludes,
    categories: results
  };
}

async function cleanCategories(ids = [], source = 'Custom Clean') {
  const settings = getSettings();
  const allowed = new Set(ids);
  const cats = buildCategories(settings).filter((c) => allowed.has(c.id));
  let deletedFiles = 0;
  let skippedFiles = 0;
  let freedBytes = 0;
  let dnsFlushed = false;
  const results = [];

  progress.start(`Membersihkan ${cats.length} kategori${settings.secureDelete ? ' (Secure Delete)' : ''}`, cats.length);
  let ci = 0;
  for (const cat of cats) {
    ci++;
    progress.tick(ci, cats.length, `Membersihkan: ${cat.label}`, cat.label);
    if (cat.isSpecial === 'recycle_bin') {
      const before = await getRecycleBinStats();
      await runPS('Clear-RecycleBin -Force -ErrorAction SilentlyContinue', { timeout: 30000 });
      deletedFiles += before.fileCount;
      freedBytes += before.sizeBytes;
      results.push({ id: cat.id, label: cat.label, deletedFiles: before.fileCount, skippedFiles: 0, freedBytes: before.sizeBytes });
    } else if (cat.isSpecial === 'dns') {
      const r = await runCmd('ipconfig', ['/flushdns'], { timeout: 15000 });
      dnsFlushed = r.code === 0;
      results.push({ id: cat.id, label: cat.label, ok: dnsFlushed, note: dnsFlushed ? 'DNS cache berhasil disegarkan' : 'Gagal flush DNS' });
    } else if (cat.isSpecial === 'clipboard') {
      await runPS('Set-Clipboard -Value $null', { timeout: 10000 });
      results.push({ id: cat.id, label: cat.label, ok: true, note: 'Clipboard dikosongkan' });
    } else {
      let cDel = 0, cSkip = 0, cFreed = 0;
      for (const t of cat.targets()) {
        const res = await cleanTarget(t, {
          respect24h: Boolean(cat.respect24h && settings.onlyOlderThan24h),
          excludes: settings.customExcludes,
          secure: Boolean(settings.secureDelete),
          passes: settings.securePasses
        });
        cDel += res.deletedFiles;
        cSkip += res.skippedFiles;
        cFreed += res.freedBytes;
      }
      deletedFiles += cDel;
      skippedFiles += cSkip;
      freedBytes += cFreed;
      results.push({ id: cat.id, label: cat.label, deletedFiles: cDel, skippedFiles: cSkip, freedBytes: cFreed });
    }
  }

  recordHistory({
    module: source,
    action: `Membersihkan ${cats.length} kategori${settings.secureDelete ? ' (Secure Delete)' : ''}`,
    freedBytes,
    itemsCount: deletedFiles,
    status: 'OK',
    detail: `${deletedFiles} file terhapus, ${skippedFiles} terkunci/dilewati.`
  });

  progress.finish();
  return { deletedFiles, skippedFiles, freedBytes, dnsFlushed, results };
}

module.exports = { getCategoryMeta, scanCategories, cleanCategories };
