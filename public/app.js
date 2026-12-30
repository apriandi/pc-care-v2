/* PC Care v2 — Frontend SPA untuk seluruh 18 menu */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const fmtBytes = (b) => {
  b = Number(b || 0);
  if (b < 1024) return `${b} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < units.length - 1);
  return `${b.toFixed(b >= 100 ? 0 : 1)} ${units[i]}`;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------- GLOBAL PROGRESS OVERLAY ---------- */
let apiBusy = 0;
let apiBusySince = 0;
let lastJob = null;

function fmtElapsed(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function pgRender() {
  const ov = $('#progressOverlay');
  if (!ov) return;
  const job = lastJob;
  const generic = apiBusy > 0 && Date.now() - apiBusySince > 1200;
  if (!job && !generic) { ov.classList.add('hidden'); return; }
  ov.classList.remove('hidden');

  const fill = $('#pgFill');
  const startedAt = job && job.startedAt ? job.startedAt : apiBusySince;
  $('#pgTime').textContent = fmtElapsed(Date.now() - startedAt);

  if (job) {
    $('#pgTitle').textContent = job.label || 'Bekerja...';
    $('#pgDetail').textContent = job.current || '';
    if (job.total > 0) {
      const pct = Math.min(100, Math.round((job.done / job.total) * 100));
      fill.classList.remove('indet');
      fill.style.width = `${Math.max(3, pct)}%`;
      $('#pgCount').textContent = `${job.done}/${job.total} • ${pct}%`;
    } else {
      fill.classList.add('indet');
      fill.style.width = '';
      $('#pgCount').textContent = job.count ? `${job.count} item diproses` : '';
    }
  } else {
    $('#pgTitle').textContent = 'Memproses permintaan...';
    $('#pgDetail').textContent = 'Mohon tunggu, jangan tutup aplikasi.';
    fill.classList.add('indet');
    fill.style.width = '';
    $('#pgCount').textContent = '';
  }
}

async function pollProgress() {
  try {
    const res = await fetch('/api/progress', { headers: { 'X-App-Token': window.__APP_TOKEN__ } });
    const p = await res.json();
    lastJob = p.active ? p : null;
  } catch { /* server sibuk — coba lagi tick berikutnya */ }
  pgRender();
}
setInterval(pollProgress, 400);
pollProgress();

async function api(url, method = 'GET', body = null) {
  const trackBusy = url !== '/api/wiper/status';
  if (trackBusy) {
    apiBusy++;
    if (apiBusy === 1) apiBusySince = Date.now();
    pgRender();
  }
  try {
    const opts = { method, headers: { 'X-App-Token': window.__APP_TOKEN__ } };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 && !sessionStorage.getItem('tokenReloaded')) {
      sessionStorage.setItem('tokenReloaded', '1');
      location.reload();
      return new Promise(() => {});
    }
    sessionStorage.removeItem('tokenReloaded');
    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    return data;
  } finally {
    if (trackBusy) {
      apiBusy = Math.max(0, apiBusy - 1);
      if (apiBusy === 0) apiBusySince = 0;
      pgRender();
    }
  }
}

let toastTimer;
function toast(msg, type = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4800);
}

function confirmModal(title, body, okLabel = 'Lanjutkan') {
  return new Promise((resolve) => {
    $('#modalTitle').textContent = title;
    $('#modalBody').textContent = body;
    $('#modalOk').textContent = okLabel;
    $('#modalBackdrop').classList.remove('hidden');
    const close = (val) => {
      $('#modalBackdrop').classList.add('hidden');
      $('#modalOk').onclick = null;
      $('#modalCancel').onclick = null;
      resolve(val);
    };
    $('#modalOk').onclick = () => close(true);
    $('#modalCancel').onclick = () => close(false);
  });
}

function setLoading(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.orig = btn.textContent; btn.disabled = true; btn.textContent = label || 'Memproses...'; }
  else { btn.disabled = false; if (btn.dataset.orig) btn.textContent = btn.dataset.orig; }
}

function openExplorer(p) {
  if (!p) return;
  api('/api/open-explorer', 'POST', { path: p }).catch((e) => toast(e.message, 'err'));
}

/* ==================== NAVIGASI ==================== */
const state = {
  apps: [],
  cleanData: null,
  dupData: null,
  cloudData: null,
  cloudTab: 'clutter',
  diskData: null,
  regData: null,
  regBackups: [],
  regTab: 'issues',
  optData: null,
  optTab: 'processes',
  tweaksData: null,
  startupData: null,
  startupTab: 'registry',
  softData: null,
  drvData: null,
  drvWU: [],
  drvTab: 'problems',
  recTab: 'recycle',
  recItems: [],
  privData: null,
  privTab: 'cookies',
  optViewTab: 'settings',
  settings: null,
  wipeTimer: null
};

function switchView(view) {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  if (view === 'cleaner' && !state.cleanData) loadCleanerMeta();
  if (view === 'uninstaller' && !state.apps.length) loadApps();
  if (view === 'duplicates') loadDupPresets();
  if (view === 'disk') loadDiskDrives();
  if (view === 'registry') loadRegistryBackups();
  if (view === 'wiper') loadWipeDrives();
  if (view === 'optimizer' && !state.optData) loadOptimizer();
  if (view === 'tweaks' && !state.tweaksData) loadTweaks();
  if (view === 'startup' && !state.startupData) loadStartup();
  if (view === 'smartclean') loadSmartClean();
  if (view === 'drivers' && !state.drvData) loadDrivers();
  if (view === 'restore') loadRestorePoints();
  if (view === 'recovery') loadRecoveryTab(state.recTab);
  if (view === 'sysinfo') loadSysInfo();
  if (view === 'privacy') loadPrivacy();
  if (view === 'options') loadOptionsTab(state.optViewTab);
}

$$('.nav-item').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
$$('[data-goto]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.goto)));

async function loadStatus() {
  try {
    const s = await api('/api/status');
    const role = s.isAdmin ? '<span class="pill ok">Admin</span>' : '<span class="pill warn">User Biasa</span>';
    $('#sysPill').innerHTML = `${role} &nbsp; RAM bebas ${s.freeRamGB}/${s.totalRamGB} GB<br>Drive C: ${s.freeDiskGB}/${s.totalDiskGB} GB`;
    if (s.smartAlerts > 0) {
      $('#smartBannerText').textContent = `Smart Cleaning memiliki ${s.smartAlerts} notifikasi baru.`;
      $('#smartBanner').classList.remove('hidden');
    }
  } catch { $('#sysPill').textContent = 'Status tidak terbaca'; }
}
$('#btnSmartBannerGo').addEventListener('click', () => switchView('smartclean'));
$('#btnSmartBannerClose').addEventListener('click', async () => {
  $('#smartBanner').classList.add('hidden');
  await api('/api/smartclean/clear-alerts', 'POST').catch(() => {});
});

$('#btnRestorePoint').addEventListener('click', async () => {
  const ok = await confirmModal('Buat System Restore Point', 'Membuat titik pemulihan Windows (memerlukan hak Administrator). Lanjutkan?', 'Buat Sekarang');
  if (!ok) return;
  try {
    toast('Membuat Restore Point...', 'info');
    const r = await api('/api/recovery/restore-point', 'POST', { description: 'PC Care v2 Manual Backup' });
    toast(r.message, r.ok ? 'ok' : 'err');
  } catch (e) { toast(e.message, 'err'); }
});

/* ==================== DEEP DETOX (Nuclear Clean) ==================== */
let detoxTimer = null;

function renderDetox(d) {
  const panel = $('#detoxPanel');
  if (!d || (!d.running && d.status === 'idle')) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
  panel.classList.remove('hidden');
  const pct = Math.round((d.index / Math.max(1, d.total)) * 100);
  const steps = [
    'Baseline Health Check', 'Deep Clean', 'Registry Fix', 'Privacy Lockdown',
    'Audit Startup', 'Audit Driver', 'Final Health Check'
  ];
  const stepRows = steps.map((s, i) => {
    const n = i + 1;
    let icon = '<span class="muted">○</span>';
    let cls = '';
    if (d.status !== 'running' && d.status !== 'idle') {
      // selesai: semua step dianggap ok (kecuali error global)
      icon = d.status === 'error' && n > d.index ? '<span class="muted">○</span>' : '<span style="color:var(--green)">✓</span>';
    } else if (n < d.index) icon = '<span style="color:var(--green)">✓</span>';
    else if (n === d.index) { icon = '<span style="color:var(--blue)">●</span>'; cls = ' style="font-weight:700"'; }
    return `<div class="small" ${cls}>${icon} ${esc(s)}</div>`;
  }).join('');

  const scoreDelta = (d.scoreBefore !== null && d.scoreAfter !== null)
    ? `<span class="pill ${d.scoreAfter >= d.scoreBefore ? 'ok' : 'bad'}">Skor: ${d.scoreBefore} → ${d.scoreAfter}</span>` : '';

  panel.innerHTML = `
    <div class="card" style="border-color:var(--red)">
      <div class="row between" style="margin-bottom:10px">
        <h3>☢ Deep Detox Ekstrem ${d.running ? '<span class="pill warn">BERJALAN</span>' : (d.status === 'done' ? '<span class="pill ok">SELESAI</span>' : '<span class="pill bad">ERROR</span>')}</h3>
        <span class="muted small">${d.index}/${d.total} tahap • ${pct}%</span>
      </div>
      <div class="progress-track" style="margin-bottom:12px"><div class="progress-fill" style="width:${d.running ? Math.max(4, pct) : 100}%;background:linear-gradient(90deg,var(--red),var(--amber))"></div></div>
      <div class="row" style="margin-bottom:12px;gap:14px;flex-wrap:wrap">
        ${scoreDelta}
        <span class="pill info">Dibebaskan: ${fmtBytes(d.freedBytes)}</span>
        <span class="pill info">File: ${d.deletedFiles}</span>
        <span class="pill info">Registry: ${d.registryFixed}</span>
        <span class="pill info">Privasi: ${d.privacyFixed}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:4px 18px;margin-bottom:12px">${stepRows}</div>
      <div class="codebox" style="max-height:180px;font-size:11.5px">${(d.log || []).map((l) => `<div style="color:${l.kind === 'err' ? '#ff8c96' : (l.kind === 'ok' ? '#6ce5b1' : (l.kind === 'step' ? '#8cb8ff' : '#b9c4d8'))}">${esc(l.text)}</div>`).join('') || '<div class="muted">Menunggu...</div>'}</div>
      ${d.error ? `<p class="cat-warn" style="margin-top:8px">Error: ${esc(d.error)}</p>` : ''}
      ${!d.running && d.status !== 'idle' ? '<div style="margin-top:10px"><button class="btn-xs" id="btnDetoxClose">Tutup</button></div>' : ''}
    </div>`;
  const closeBtn = $('#btnDetoxClose');
  if (closeBtn) closeBtn.onclick = () => { panel.classList.add('hidden'); panel.innerHTML = ''; };
}

async function pollDetox() {
  try {
    const d = await api('/api/detox/status');
    renderDetox(d);
    if (!d.running && detoxTimer) {
      clearInterval(detoxTimer);
      detoxTimer = null;
      $('#btnDeepDetox').disabled = false;
      if (d.status === 'done') {
        toast(`Deep Detox selesai! ${fmtBytes(d.freedBytes)} dibebaskan, skor ${d.scoreBefore}→${d.scoreAfter}.`, 'ok');
        loadStatus();
        if ($('#view-health').classList.contains('active')) $('#btnHealthScan').click();
      } else if (d.status === 'error') {
        toast('Deep Detox berhenti: ' + (d.error || 'error'), 'err');
      }
    }
  } catch { /* abaikan */ }
}

$('#btnDeepDetox').addEventListener('click', async () => {
  const ok = await confirmModal(
    'Deep Detox Ekstrem',
    'PC Care akan menjalankan SEMUA modul sekaligus: deep clean semua kategori aman, perbaiki Registry (dengan backup .reg otomatis), kunci privasi Windows, lalu health check ulang.\n\nDisarankan: tutup browser & aplikasi penting dulu. Item HKLM butuh hak Admin. Lanjutkan?',
    'Mulai Deep Detox'
  );
  if (!ok) return;
  $('#btnDeepDetox').disabled = true;
  try {
    await api('/api/detox/start', 'POST', { includeRecycleBin: false });
    if (!detoxTimer) detoxTimer = setInterval(pollDetox, 1000);
    pollDetox();
  } catch (e) {
    toast(e.message, 'err');
    $('#btnDeepDetox').disabled = false;
  }
});

/* ==================== 1. HEALTH CHECK ==================== */
$('#btnHealthScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memeriksa PC...');
  try {
    const h = await api('/api/health/scan', 'POST');
    $('#healthHero').classList.add('hidden');
    const rc = h.score >= 80 ? '' : (h.score >= 55 ? 'mid' : 'low');
    const resEl = $('#healthResults');
    resEl.classList.remove('hidden');
    const pCards = Object.values(h.pillars).map((p) => `
      <div class="stat-card">
        <div class="stat-label">${esc(p.label)}</div>
        <div class="stat-value" style="font-size:17px">${esc(p.status)}</div>
        <div class="muted small">${esc(p.detail)}</div>
        ${p.action ? `<button class="btn-xs" data-hc-goto="${esc(p.action.view)}" style="margin-top:8px">${esc(p.action.label)}</button>` : ''}
      </div>`).join('');
    resEl.innerHTML = `
      <div class="card" style="display:flex;align-items:center;gap:20px;margin-bottom:14px;flex-wrap:wrap">
        <div class="score-ring ${rc}">${h.score}</div>
        <div style="flex:1;min-width:220px">
          <h3>Skor Kesehatan PC: ${h.score >= 80 ? 'Baik' : (h.score >= 55 ? 'Perlu Perhatian' : 'Perlu Pembersihan')}</h3>
          <p class="muted">Sampah aman siap dibersihkan: <strong>${fmtBytes(h.junkBytes)}</strong> (${h.junkFiles} file). Plugin browser: ${h.browserPluginsCount}.</p>
          <div class="row" style="margin-top:12px">
            <button id="btnHealthClean" class="btn-primary">Bersihkan Sampah Aman (${fmtBytes(h.junkBytes)})</button>
            ${h.exposedPrivacy > 0 ? `<button id="btnHealthPrivFix" class="btn-secondary">Amankan ${h.exposedPrivacy} Privasi</button>` : ''}
            <button id="btnHealthRescan" class="btn-secondary">Pindai Ulang</button>
          </div>
        </div>
      </div>
      <div class="card-grid">${pCards}</div>`;
    $('#btnHealthRescan').onclick = () => $('#btnHealthScan').click();
    $$('[data-hc-goto]', resEl).forEach((b) => b.onclick = () => switchView(b.dataset.hcGoto));
    const privFix = $('#btnHealthPrivFix');
    if (privFix) privFix.onclick = async (ev) => {
      setLoading(ev.target, true, 'Mengamankan...');
      try {
        const ov = await api('/api/privacy/overview');
        const targets = (ov.windowsPrivacy || []).filter((w) => !w.isProtected && !w.needsAdmin);
        let okCount = 0;
        for (const w of targets) {
          const r = await api('/api/privacy/windows-toggle', 'POST', { id: w.id, protect: true });
          if (r.ok) okCount++;
        }
        toast(`${okCount}/${targets.length} pengaturan privasi diamankan.`, okCount ? 'ok' : 'err');
        $('#btnHealthScan').click();
      } catch (err) { toast(err.message, 'err'); }
      finally { setLoading(ev.target, false); }
    };
    $('#btnHealthClean').onclick = async (ev) => {
      const ok = await confirmModal('Bersihkan Sampah Aman', `Hapus ${fmtBytes(h.junkBytes)} file sementara & cache browser? Password dan bookmark tetap aman.`);
      if (!ok) return;
      setLoading(ev.target, true, 'Membersihkan...');
      try {
        const cr = await api('/api/cleaner/clean', 'POST', { ids: h.cleanCategoryIds });
        toast(`Selesai! ${fmtBytes(cr.freedBytes)} dibebaskan (${cr.deletedFiles} file).`, 'ok');
        $('#btnHealthScan').click();
        loadStatus();
      } catch (err) { toast(err.message, 'err'); }
      finally { setLoading(ev.target, false); }
    };
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 2. CUSTOM CLEAN ==================== */
function renderCleanList(cats, scanned = false, settings = null) {
  if (settings) {
    $('#cleanMetaBadges').innerHTML = `
      <span class="pill ${settings.onlyOlderThan24h ? 'ok' : 'warn'}">Temp &gt;24 jam: ${settings.onlyOlderThan24h ? 'ON' : 'OFF'}</span>
      <span class="pill ${settings.secureDelete ? 'warn' : 'info'}">Secure Delete: ${settings.secureDelete ? 'ON (' + settings.securePasses + ' pass)' : 'OFF'}</span>
      <span class="pill info">Include: ${(settings.customIncludes || []).length} | Exclude: ${(settings.customExcludes || []).length}</span>`;
  }
  const groups = {};
  for (const c of cats) (groups[c.group] = groups[c.group] || []).push(c);
  const html = Object.entries(groups).map(([grp, list]) => {
    const rows = list.map((c) => {
      const sizeTxt = !scanned ? '—' : (c.isAction ? 'Aksi' : (!c.available ? 'N/A' : fmtBytes(c.sizeBytes)));
      const badge = c.needsElevation ? ' <span class="pill warn">Admin</span>' : '';
      return `<label class="cat-row">
        <input type="checkbox" class="clean-chk" value="${esc(c.id)}" ${c.defaultOn && c.available !== false ? 'checked' : ''} />
        <div class="cat-info">
          <div class="cat-label">${esc(c.label)}${badge}</div>
          <div class="cat-desc">${esc(c.desc)}</div>
          ${c.warning ? `<div class="cat-warn">⚠ ${esc(c.warning)}</div>` : ''}
        </div>
        <div class="cat-size">${sizeTxt}</div>
      </label>`;
    }).join('');
    return `<div class="cat-group-title">${esc(grp)}</div>${rows}`;
  }).join('');
  $('#cleanList').innerHTML = html;
}

async function loadCleanerMeta() {
  try {
    const d = await api('/api/cleaner/categories');
    renderCleanList(d.categories, false, d.settings);
  } catch (e) { toast(e.message, 'err'); }
}

$('#btnCleanScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memindai...');
  try {
    const d = await api('/api/cleaner/scan', 'POST', {});
    state.cleanData = d;
    renderCleanList(d.categories, true, { onlyOlderThan24h: d.onlyOlderThan24h, secureDelete: d.secureDelete, securePasses: d.securePasses, customIncludes: d.customIncludes, customExcludes: d.customExcludes });
    $('#cleanSummary').classList.remove('hidden');
    $('#cleanSummary').innerHTML = `<div>Total Terdeteksi: <strong>${fmtBytes(d.totalBytes)}</strong></div><div>Jumlah File: <strong>${d.totalFiles}</strong></div>`;
    $('#btnCleanRun').disabled = false;
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

$('#btnCleanRun').addEventListener('click', async (e) => {
  const ids = $$('.clean-chk:checked').map((x) => x.value);
  if (!ids.length) return toast('Pilih minimal 1 kategori.', 'err');
  const ok = await confirmModal('Jalankan Custom Clean', `Bersihkan ${ids.length} kategori terpilih sekarang?`);
  if (!ok) return;
  setLoading(e.target, true, 'Membersihkan...');
  try {
    const r = await api('/api/cleaner/clean', 'POST', { ids });
    toast(`Selesai! ${fmtBytes(r.freedBytes)} dibebaskan (${r.deletedFiles} file, ${r.skippedFiles} dilewati).`, 'ok');
    $('#btnCleanScan').click();
    loadStatus();
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 3. UNINSTALLER ==================== */
function renderApps() {
  const q = ($('#appSearch').value || '').toLowerCase();
  const filtered = state.apps.filter((a) => !q || a.name.toLowerCase().includes(q) || a.publisher.toLowerCase().includes(q));
  $('#appCount').textContent = `${filtered.length} aplikasi`;
  if (!filtered.length) { $('#appTableWrap').innerHTML = '<div class="empty-state">Tidak ada aplikasi ditemukan.</div>'; return; }
  const rows = filtered.map((a) => `
    <tr>
      <td><strong>${esc(a.name)}</strong><div class="muted small">${esc(a.publisher)}</div></td>
      <td>${esc(a.version)}</td>
      <td><span class="pill ${a.type === 'Store' ? 'info' : 'ok'}">${esc(a.type)}</span></td>
      <td>${a.sizeKB ? fmtBytes(a.sizeKB * 1024) : '-'}</td>
      <td>
        <div class="row">
          ${a.installLocation ? `<button class="btn-xs" data-open="${esc(a.installLocation)}">Folder</button>` : ''}
          ${a.hasRepair ? `<button class="btn-xs" data-repair="${esc(a.id)}">Repair</button>` : ''}
          <button class="btn-xs danger" data-uninst="${esc(a.id)}" data-name="${esc(a.name)}">Uninstall</button>
        </div>
      </td>
    </tr>`).join('');
  $('#appTableWrap').innerHTML = `<table><thead><tr><th>Aplikasi</th><th>Versi</th><th>Tipe</th><th>Ukuran</th><th>Aksi</th></tr></thead><tbody>${rows}</tbody></table>`;
  $$('[data-open]', $('#appTableWrap')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
  $$('[data-repair]', $('#appTableWrap')).forEach((b) => b.onclick = async () => {
    try { const r = await api('/api/uninstaller/repair', 'POST', { id: b.dataset.repair }); toast(r.message, r.ok ? 'ok' : 'err'); }
    catch (err) { toast(err.message, 'err'); }
  });
  $$('[data-uninst]', $('#appTableWrap')).forEach((b) => b.onclick = async () => {
    const ok = await confirmModal('Konfirmasi Uninstall', `Jalankan uninstaller untuk "${b.dataset.name}"?`);
    if (!ok) return;
    try { const r = await api('/api/uninstaller/uninstall', 'POST', { id: b.dataset.uninst }); toast(r.message, r.ok ? 'ok' : 'err'); }
    catch (err) { toast(err.message, 'err'); }
  });
}

async function loadApps() {
  const btn = $('#btnLoadApps');
  setLoading(btn, true, 'Memuat...');
  try {
    const d = await api(`/api/uninstaller/list?store=${$('#chkIncludeStore').checked ? 1 : 0}`);
    state.apps = d.apps;
    renderApps();
  } catch (e) { toast(e.message, 'err'); }
  finally { setLoading(btn, false); }
}
$('#btnLoadApps').addEventListener('click', loadApps);
$('#chkIncludeStore').addEventListener('change', loadApps);
$('#appSearch').addEventListener('input', renderApps);
$('#btnExportApps').addEventListener('click', () => {
  if (!state.apps.length) return toast('Muat daftar aplikasi dulu.', 'err');
  downloadCsv('daftar-aplikasi.csv', [['Nama', 'Publisher', 'Versi', 'Tipe', 'Ukuran KB', 'Tanggal Install'], ...state.apps.map((a) => [a.name, a.publisher, a.version, a.type, a.sizeKB, a.installDate])]);
});

/* ==================== 4. DUPLICATE FINDER ==================== */
let presetsLoaded = false;
async function loadDupPresets() {
  if (presetsLoaded) return;
  try {
    const d = await api('/api/duplicates/presets');
    $('#dupPresets').innerHTML = d.folders.map((f) => `<label class="chip"><input type="checkbox" class="dup-preset" value="${esc(f.path)}" ${f.label === 'Downloads' ? 'checked' : ''} /> ${esc(f.label)}</label>`).join('');
    presetsLoaded = true;
  } catch {}
}

$('#btnDupScan').addEventListener('click', async (e) => {
  const folders = $$('.dup-preset:checked').map((x) => x.value);
  const custom = ($('#dupCustomPath').value || '').trim();
  if (custom) folders.push(custom);
  if (!folders.length) return toast('Pilih minimal 1 folder untuk dipindai.', 'err');
  setLoading(e.target, true, 'Menghitung...');
  try {
    const d = await api('/api/duplicates/scan', 'POST', {
      folders,
      minSizeKB: Number($('#dupMinKB').value || 100),
      filterType: $('#dupType').value,
      matchBy: $('#dupMatchBy').value,
      ignoreHidden: $('#dupIgnoreHidden').checked
    });
    state.dupData = d;
    $('#dupSummary').classList.remove('hidden');
    $('#dupSummary').innerHTML = `<div>Dipindai: <strong>${d.scannedFiles}</strong> file</div><div>Grup Kembar: <strong>${d.totalGroups}</strong></div><div>Potensi Hemat: <strong>${fmtBytes(d.wastedBytes)}</strong></div>
      <div style="margin-left:auto" class="row"><button class="btn-xs" id="btnAutoSelNew">Pilih Duplikat Terbaru</button><button class="btn-xs" id="btnAutoSelOld">Pilih Duplikat Terlama</button></div>`;
    $('#btnDupExport').disabled = d.totalGroups === 0;
    $('#btnDupDelete').disabled = d.totalGroups === 0;
    if (!d.groups.length) { $('#dupResults').innerHTML = '<div class="empty-state">Tidak ditemukan file duplikat.</div>'; return; }
    $('#dupResults').innerHTML = d.groups.map((g, gi) => `
      <div class="dup-group">
        <div class="dup-head"><span>Grup #${gi + 1} (${g.files.length} salinan)</span><strong>${fmtBytes(g.sizeBytes)}</strong></div>
        ${g.files.map((f, fi) => `
          <div class="dup-file">
            <input type="checkbox" class="dup-chk" data-group="${gi}" value="${esc(f.path)}" ${fi > 0 ? 'checked' : ''} />
            <div class="f-meta"><div class="f-name">${esc(f.name)}</div><div class="f-path" title="${esc(f.path)}">${esc(f.path)}</div></div>
            <span class="muted small">${f.mtime.slice(0, 10)}</span>
            <button class="btn-xs" data-open="${esc(f.path)}">Buka</button>
          </div>`).join('')}
      </div>`).join('');
    $$('[data-open]', $('#dupResults')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
    $('#btnAutoSelNew').onclick = () => {
      $$('.dup-group').forEach((grp) => {
        const chks = $$('.dup-chk', grp);
        chks.forEach((c, idx) => c.checked = idx > 0);
      });
    };
    $('#btnAutoSelOld').onclick = () => {
      $$('.dup-group').forEach((grp) => {
        const chks = $$('.dup-chk', grp);
        chks.forEach((c, idx) => c.checked = idx < chks.length - 1);
      });
    };
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

$('#btnDupExport').addEventListener('click', () => {
  if (!state.dupData) return;
  const rows = [['Grup', 'Ukuran Byte', 'Tanggal', 'Path']];
  state.dupData.groups.forEach((g, i) => g.files.forEach((f) => rows.push([i + 1, f.sizeBytes, f.mtime, f.path])));
  downloadCsv('duplikat.csv', rows);
});

$('#btnDupDelete').addEventListener('click', async (e) => {
  const paths = $$('.dup-chk:checked').map((x) => x.value);
  if (!paths.length) return toast('Pilih file yang ingin dihapus.', 'err');
  const secure = $('#dupSecure').checked;
  const ok = await confirmModal(secure ? 'Shred Permanen Duplikat' : 'Pindahkan ke Recycle Bin', `${secure ? 'Hancurkan permanen' : 'Pindahkan'} ${paths.length} file duplikat?`);
  if (!ok) return;
  setLoading(e.target, true, 'Menghapus...');
  try {
    const r = await api('/api/duplicates/delete', 'POST', { paths, secure });
    toast(r.ok ? `${r.deleted} file dihapus (${fmtBytes(r.freedBytes)}).` : r.message, r.ok ? 'ok' : 'err');
    if (r.ok) $('#btnDupScan').click();
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 5. CLOUD DRIVE CLEANER ==================== */
function renderCloudTab() {
  if (!state.cloudData) return;
  const tab = state.cloudTab;
  if (tab === 'duplicates') {
    const grps = state.cloudData.items.duplicates || [];
    if (!grps.length) { $('#cloudList').innerHTML = '<div class="empty-state">Tidak ada duplikat ditemukan.</div>'; return; }
    $('#cloudList').innerHTML = grps.map((g, gi) => `<div class="dup-group"><div class="dup-head"><span>Grup #${gi + 1}</span><strong>${fmtBytes(g.sizeBytes)}</strong></div>${g.files.map((f, fi) => `<div class="dup-file"><input type="checkbox" class="cloud-chk" value="${esc(f.path)}" ${fi > 0 ? 'checked' : ''} /><div class="f-meta"><div class="f-name">${esc(f.name)}</div><div class="f-path">${esc(f.path)}</div></div><button class="btn-xs" data-open="${esc(f.path)}">Buka</button></div>`).join('')}</div>`).join('') + '<button id="btnCloudCleanSel" class="btn-danger">Hapus Terpilih ke Recycle Bin</button>';
  } else {
    const items = state.cloudData.items[tab] || [];
    if (!items.length) { $('#cloudList').innerHTML = '<div class="empty-state">Tidak ada file pada kategori ini.</div>'; return; }
    $('#cloudList').innerHTML = `<div class="table-wrap"><table><thead><tr><th></th><th>Nama File</th><th>Provider</th><th>Ukuran</th><th>Diubah</th><th></th></tr></thead><tbody>${items.map((f) => `<tr><td><input type="checkbox" class="cloud-chk" value="${esc(f.path)}" /></td><td><strong>${esc(f.name)}</strong><div class="path-cell">${esc(f.path)}</div></td><td><span class="pill info">${esc(f.provider)}</span></td><td>${fmtBytes(f.sizeBytes)}</td><td>${f.mtime.slice(0, 10)}</td><td><button class="btn-xs" data-open="${esc(f.path)}">Buka</button></td></tr>`).join('')}</tbody></table></div><div style="margin-top:10px"><button id="btnCloudCleanSel" class="btn-danger">Hapus Terpilih ke Recycle Bin</button></div>`;
  }
  $$('[data-open]', $('#cloudList')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
  const cleanBtn = $('#btnCloudCleanSel');
  if (cleanBtn) cleanBtn.onclick = async () => {
    const paths = $$('.cloud-chk:checked').map((x) => x.value);
    if (!paths.length) return toast('Pilih file terlebih dahulu.', 'err');
    const ok = await confirmModal('Hapus File Cloud', `Pindahkan ${paths.length} file ke Recycle Bin? Perubahan akan disinkronkan ke cloud.`);
    if (!ok) return;
    try {
      const r = await api('/api/cloud/clean', 'POST', { paths });
      toast(`${r.deleted} file dipindahkan (${fmtBytes(r.freedBytes)}).`, 'ok');
      $('#btnCloudScan').click();
    } catch (err) { toast(err.message, 'err'); }
  };
}
$$('[data-ctab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-ctab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.cloudTab = t.dataset.ctab;
  renderCloudTab();
}));
$('#btnCloudScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memindai Cloud...');
  try {
    const custom = ($('#cloudCustomPath').value || '').trim();
    const d = await api('/api/cloud/scan', 'POST', {
      customPaths: custom ? [custom] : [],
      largeMB: Number($('#cloudLargeMB').value || 50),
      oldDays: Number($('#cloudOldDays').value || 180)
    });
    state.cloudData = d;
    $('#cloudProviders').innerHTML = d.providers.map((p) => `<div class="stat-card"><div class="stat-label">${esc(p.name)}</div><div class="stat-value" style="font-size:17px">${p.exists ? fmtBytes(p.totalBytes) : 'Tidak Terdeteksi'}</div><div class="muted small">${p.exists ? `${p.totalFiles} file • ${p.largeCount} besar • ${p.oldCount} lama` : 'Lewati'}</div></div>`).join('');
    $('#cloudTabsWrap').classList.remove('hidden');
    renderCloudTab();
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 6. DISK ANALYZER ==================== */
async function loadDiskDrives() {
  try {
    const d = await api('/api/disk/drives');
    const opts = [`<option value="${esc(d.homeDir)}">Folder Pengguna (${esc(d.homeDir)})</option>`];
    for (const dr of d.drives) opts.push(`<option value="${esc(dr.drive)}\\">${esc(dr.drive)} ${esc(dr.label || '')} (bebas ${fmtBytes(dr.freeBytes)})</option>`);
    $('#diskQuickSelect').innerHTML = opts.join('');
    if (!$('#diskTargetPath').value) $('#diskTargetPath').value = d.homeDir;
  } catch {}
}
$('#diskQuickSelect').addEventListener('change', (e) => { $('#diskTargetPath').value = e.target.value; });
$('#btnDiskScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Menganalisis...');
  try {
    const d = await api('/api/disk/analyze', 'POST', { targetPath: $('#diskTargetPath').value.trim() });
    state.diskData = d;
    $('#btnDiskDelete').disabled = !d.topFiles.length;
    const bars = d.categories.map((c) => `
      <div class="bar-row clickable" data-diskcat="${esc(c.key)}" data-catlabel="${esc(c.label)}" title="Klik untuk melihat daftar file">
        <span>${esc(c.label)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(1, c.percent)}%;background:${c.color}"></div></div>
        <span style="text-align:right"><strong>${fmtBytes(c.bytes)}</strong> <span class="muted small">(${c.count} file, ${c.percent}%)</span></span>
      </div>`).join('');
    const rows = d.topFiles.map((f) => `
      <tr>
        <td><input type="checkbox" class="disk-chk" value="${esc(f.path)}" /></td>
        <td><strong>${esc(f.name)}</strong><div class="path-cell" title="${esc(f.path)}">${esc(f.path)}</div></td>
        <td><span class="pill info">${esc(f.category)}</span></td>
        <td><strong>${fmtBytes(f.sizeBytes)}</strong></td>
        <td><button class="btn-xs" data-open="${esc(f.path)}">Buka</button></td>
      </tr>`).join('');
    $('#diskResults').innerHTML = `
      <div class="stats-bar"><div>Dipindai: <strong>${d.scannedFiles.toLocaleString()}</strong> file${d.truncated ? ' (dibatasi 80.000 file)' : ''}</div><div>Total Ukuran: <strong>${fmtBytes(d.totalBytes)}</strong></div></div>
      <div class="card" style="margin-bottom:14px"><h3>Distribusi Kategori File <span class="muted small" style="font-weight:400">— klik kategori untuk melihat file-nya</span></h3><div style="margin-top:10px">${bars}</div></div>
      <div id="diskCatPanel"></div>
      <div class="card"><h3>Top 100 File Terbesar</h3><div class="table-wrap" style="margin-top:10px"><table><thead><tr><th></th><th>File</th><th>Kategori</th><th>Ukuran</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    $$('[data-open]', $('#diskResults')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
    $$('[data-diskcat]', $('#diskResults')).forEach((b) => b.onclick = () => loadDiskCategory(b.dataset.diskcat, b.dataset.catlabel));
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

async function loadDiskCategory(cat, label) {
  const panel = $('#diskCatPanel');
  if (!panel) return;
  panel.innerHTML = '<div class="card"><div class="empty-state">Memuat daftar file kategori...</div></div>';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const d = await api(`/api/disk/category-files?cat=${encodeURIComponent(cat)}`);
    if (!d.files.length) {
      panel.innerHTML = `<div class="card"><h3>${esc(label)}</h3><div class="empty-state">Tidak ada file pada kategori ini.</div></div>`;
      return;
    }
    $('#btnDiskDelete').disabled = false;
    const rows = d.files.map((f) => `
      <tr>
        <td><input type="checkbox" class="disk-chk" value="${esc(f.path)}" /></td>
        <td><strong>${esc(f.name)}</strong><div class="path-cell" title="${esc(f.path)}">${esc(f.path)}</div></td>
        <td>${esc(f.category)}</td>
        <td><strong>${fmtBytes(f.sizeBytes)}</strong></td>
        <td>${esc((f.mtime || '').slice(0, 10))}</td>
        <td><button class="btn-xs" data-open="${esc(f.path)}">Buka</button></td>
      </tr>`).join('');
    panel.innerHTML = `
      <div class="card">
        <div class="row between" style="margin-bottom:10px">
          <h3>${esc(label)} — ${d.total.toLocaleString()} file (${fmtBytes(d.totalBytes)})${d.truncated ? ` <span class="muted small">menampilkan ${d.files.length.toLocaleString()} terbesar</span>` : ''}</h3>
          <button class="btn-xs" id="btnCatClose">Tutup</button>
        </div>
        <div class="table-wrap" style="max-height:50vh"><table><thead><tr><th></th><th>File</th><th>Kategori</th><th>Ukuran</th><th>Diubah</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      </div>`;
    $('#btnCatClose').onclick = () => { panel.innerHTML = ''; };
    $$('[data-open]', panel).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
  } catch (err) {
    panel.innerHTML = `<div class="card"><div class="empty-state">${esc(err.message)}</div></div>`;
  }
}
$('#btnDiskDelete').addEventListener('click', async () => {
  const paths = $$('.disk-chk:checked').map((x) => x.value);
  if (!paths.length) return toast('Pilih file terlebih dahulu.', 'err');
  const ok = await confirmModal('Hapus File Terbesar', `Pindahkan ${paths.length} file ke Recycle Bin?`);
  if (!ok) return;
  try {
    const r = await api('/api/disk/delete', 'POST', { paths });
    toast(`${r.deleted} file dipindahkan (${fmtBytes(r.freedBytes)}).`, 'ok');
    $('#btnDiskScan').click();
  } catch (err) { toast(err.message, 'err'); }
});

/* ==================== 7. REGISTRY CLEANER ==================== */
function renderRegistry() {
  if (state.regTab === 'backups') {
    if (!state.regBackups.length) { $('#regContent').innerHTML = '<div class="empty-state">Belum ada backup Registry (.reg). Backup otomatis dibuat saat Anda memperbaiki temuan.</div>'; return; }
    $('#regContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Nama Backup</th><th>Waktu</th><th>File .reg</th><th>Aksi</th></tr></thead><tbody>${state.regBackups.map((b) => `<tr><td><strong>${esc(b.name)}</strong></td><td>${esc((b.createdAt || '').slice(0, 19).replace('T', ' '))}</td><td>${b.backupFiles ? b.backupFiles.length : 0}</td><td><button class="btn-xs ok" data-reg-restore="${esc(b.name)}">Restore Backup</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-reg-restore]', $('#regContent')).forEach((b) => b.onclick = async () => {
      const ok = await confirmModal('Restore Cadangan Registry', `Impor ulang seluruh file .reg dari "${b.dataset.regRestore}"?`);
      if (!ok) return;
      try { const r = await api('/api/registry/restore', 'POST', { name: b.dataset.regRestore }); toast(r.message, r.ok ? 'ok' : 'err'); }
      catch (err) { toast(err.message, 'err'); }
    });
    return;
  }
  if (!state.regData) { $('#regContent').innerHTML = '<div class="empty-state">Klik "Pindai Registry" untuk memeriksa entri yatim secara aman (read-only).</div>'; return; }
  const issues = state.regData.issues || [];
  if (!issues.length) { $('#regContent').innerHTML = '<div class="empty-state">Registry terlihat bersih. Tidak ada entri yatim terdeteksi.</div>'; return; }
  $('#regContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="regAll" checked /></th><th>Kategori</th><th>Scope</th><th>Risiko</th><th>Detail</th></tr></thead><tbody>${issues.map((it) => `<tr><td><input type="checkbox" class="reg-chk" value="${esc(it.id)}" ${it.needsAdmin ? 'disabled' : 'checked'} /></td><td><strong>${esc(it.category)}</strong></td><td><span class="pill ${it.scope === 'HKLM' ? 'warn' : 'info'}">${esc(it.scope)}</span></td><td>${esc(it.risk)}</td><td><div class="small">${esc(it.detail)}</div><div class="path-cell">${esc(it.regExePath)}</div></td></tr>`).join('')}</tbody></table></div>`;
  $('#regAll').onchange = (e) => $$('.reg-chk:not(:disabled)').forEach((c) => c.checked = e.target.checked);
}
async function loadRegistryBackups() {
  try { const d = await api('/api/registry/backups'); state.regBackups = d.backups || []; if (state.regTab === 'backups') renderRegistry(); } catch {}
}
$$('[data-rtab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-rtab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.regTab = t.dataset.rtab;
  renderRegistry();
}));
$('#btnRegScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memindai...');
  try {
    const d = await api('/api/registry/scan', 'POST');
    state.regData = d;
    $('#btnRegFix').disabled = !d.issues.length;
    state.regTab = 'issues';
    $$('[data-rtab]').forEach((x) => x.classList.toggle('active', x.dataset.rtab === 'issues'));
    renderRegistry();
    toast(`${d.total} temuan Registry terdeteksi.`, 'info');
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});
$('#btnRegFix').addEventListener('click', async (e) => {
  const ids = $$('.reg-chk:checked').map((x) => x.value);
  if (!ids.length) return toast('Pilih entri terlebih dahulu.', 'err');
  const ok = await confirmModal('Perbaiki Registry (Dengan Backup)', `PC Care akan membuat cadangan .reg otomatis ke folder data/backups lalu membersihkan ${ids.length} entri. Lanjutkan?`);
  if (!ok) return;
  setLoading(e.target, true, 'Memperbaiki...');
  try {
    const r = await api('/api/registry/fix', 'POST', { ids });
    toast(r.message, r.ok ? 'ok' : 'err');
    await loadRegistryBackups();
    $('#btnRegScan').click();
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 8. DRIVE WIPER & SHREDDER ==================== */
async function loadWipeDrives() {
  try {
    const d = await api('/api/wiper/drives');
    $('#wipeDrive').innerHTML = d.drives.map((dr) => `<option value="${esc(dr.drive)}">${esc(dr.drive)} ${esc(dr.label || '')} — ${dr.mediaType} (bebas ${dr.freeGB} GB)</option>`).join('');
    if (d.status && d.status.running) pollWipe();
  } catch {}
}
function pollWipe() {
  clearInterval(state.wipeTimer);
  $('#wipeProgressWrap').classList.remove('hidden');
  $('#btnWipeCancel').classList.remove('hidden');
  $('#btnWipeStart').disabled = true;
  state.wipeTimer = setInterval(async () => {
    try {
      const s = await api('/api/wiper/status');
      $('#wipeProgressBar').style.width = `${s.progress || 0}%`;
      $('#wipeStatusMsg').textContent = `${s.progress || 0}% — ${s.message || ''}`;
      if (!s.running) {
        clearInterval(state.wipeTimer);
        $('#btnWipeCancel').classList.add('hidden');
        $('#btnWipeStart').disabled = false;
        toast(s.message, s.status === 'done' ? 'ok' : 'info');
      }
    } catch { clearInterval(state.wipeTimer); }
  }, 800);
}
$('#btnWiperRefresh').addEventListener('click', loadWipeDrives);
$('#btnWipeStart').addEventListener('click', async () => {
  const drive = $('#wipeDrive').value;
  const limitMB = Number($('#wipeLimitMB').value || 1024);
  const passes = Number($('#wipePasses').value || 1);
  const ok = await confirmModal('Mulai Free Space Wipe', `Timpa ruang kosong ${drive} sebanyak ${limitMB} MB (${passes} pass)? File Anda yang sudah ada TIDAK akan disentuh.`);
  if (!ok) return;
  try {
    await api('/api/wiper/start', 'POST', { drive, limitMB, passes });
    pollWipe();
  } catch (e) { toast(e.message, 'err'); }
});
$('#btnWipeCancel').addEventListener('click', () => api('/api/wiper/cancel', 'POST'));
$('#btnShredRun').addEventListener('click', async (e) => {
  const paths = ($('#shredPaths').value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!paths.length) return toast('Masukkan minimal 1 path file lengkap.', 'err');
  const passes = Number($('#shredPasses').value || 3);
  const ok = await confirmModal('Hancurkan Permanen File', `${paths.length} file akan ditimpa ${passes} pass dan DIHAPUS PERMANEN. Yakin?`, 'Shred Sekarang');
  if (!ok) return;
  setLoading(e.target, true, 'Menghancurkan...');
  try {
    const r = await api('/api/wiper/shred', 'POST', { paths, passes });
    toast(`${r.shredded} file dihancurkan (${r.failed} gagal).`, r.failed ? 'err' : 'ok');
    if (r.shredded) $('#shredPaths').value = '';
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 9. PERFORMANCE OPTIMIZER ==================== */
function renderOptimizer() {
  if (!state.optData) return;
  $('#optPowerPlans').innerHTML = `<h3>Power Plan Windows</h3><div class="row" style="margin-top:8px">${state.optData.powerPlans.map((p) => `<button class="btn-xs ${p.active ? 'blue' : ''}" data-plan="${esc(p.guid)}">${p.active ? '● ' : ''}${esc(p.name)}</button>`).join('')}</div>`;
  $$('[data-plan]').forEach((b) => b.onclick = async () => {
    try { const r = await api('/api/optimizer/powerplan', 'POST', { guid: b.dataset.plan }); toast(r.message, r.ok ? 'ok' : 'err'); loadOptimizer(); }
    catch (err) { toast(err.message, 'err'); }
  });

  const profs = state.optData.boostProfiles || [];
  $('#optProfiles').innerHTML = `<h3>Boost Profiles (Game Mode / Fokus Kerja)</h3><div class="row" style="margin-top:8px">${profs.map((p) => `<button class="btn-xs ok" data-boost="${esc(p.id)}">⚡ Jalankan: ${esc(p.name)}</button>`).join('')}</div>`;
  $$('[data-boost]').forEach((b) => b.onclick = async () => {
    try { const r = await api('/api/optimizer/boost', 'POST', { id: b.dataset.boost }); toast(r.message, r.ok ? 'ok' : 'err'); loadOptimizer(); }
    catch (err) { toast(err.message, 'err'); }
  });

  if (state.optTab === 'processes') {
    const rows = state.optData.processes.map((p) => `<tr><td><strong>${esc(p.name)}</strong> (${p.count})</td><td>${p.ramMB} MB</td><td>${p.cpuSec}s</td><td>${p.protected ? '<span class="pill info">Sistem</span>' : `<button class="btn-xs danger" data-kill="${esc(p.name)}">Tutup</button>`}</td></tr>`).join('');
    $('#optContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Proses</th><th>RAM</th><th>CPU</th><th>Aksi</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $$('[data-kill]').forEach((b) => b.onclick = async () => {
      try { const r = await api('/api/optimizer/process/stop', 'POST', { name: b.dataset.kill }); toast(r.message, r.ok ? 'ok' : 'err'); loadOptimizer(); }
      catch (err) { toast(err.message, 'err'); }
    });
  } else {
    const rows = state.optData.services.map((s) => `<tr><td><strong>${esc(s.displayName)}</strong><div class="muted small">${esc(s.name)}</div></td><td><span class="pill ${s.state === 'Running' ? 'ok' : 'warn'}">${esc(s.state)}</span></td><td>${esc(s.startMode)}</td><td>${s.protected ? '<span class="pill info">Dilindungi</span>' : (s.sleptByUs ? `<button class="btn-xs ok" data-wake="${esc(s.name)}">Wake</button>` : `<button class="btn-xs danger" data-sleep="${esc(s.name)}">Sleep</button>`)}</td></tr>`).join('');
    $('#optContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Service Pihak Ketiga</th><th>Status</th><th>Start Mode</th><th>Aksi</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $$('[data-sleep]').forEach((b) => b.onclick = async () => {
      try { const r = await api('/api/optimizer/service/sleep', 'POST', { name: b.dataset.sleep }); toast(r.message, r.ok ? 'ok' : 'err'); loadOptimizer(); }
      catch (err) { toast(err.message, 'err'); }
    });
    $$('[data-wake]').forEach((b) => b.onclick = async () => {
      try { const r = await api('/api/optimizer/service/wake', 'POST', { name: b.dataset.wake }); toast(r.message, r.ok ? 'ok' : 'err'); loadOptimizer(); }
      catch (err) { toast(err.message, 'err'); }
    });
  }
}
async function loadOptimizer() {
  try { state.optData = await api('/api/optimizer/overview'); renderOptimizer(); }
  catch (e) { toast(e.message, 'err'); }
}
$$('[data-otab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-otab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.optTab = t.dataset.otab;
  renderOptimizer();
}));
$('#btnOptRefresh').addEventListener('click', loadOptimizer);
$('#btnWakeAll').addEventListener('click', async () => {
  try { const r = await api('/api/optimizer/service/wake-all', 'POST'); toast(r.message, 'ok'); loadOptimizer(); }
  catch (e) { toast(e.message, 'err'); }
});

/* ==================== 9b. PERFORMANCE TWEAKS ==================== */
function renderTweaks() {
  const d = state.tweaksData;
  if (!d) return;
  const cats = [...new Set(d.tweaks.map((t) => t.cat))];
  $('#tweaksContent').innerHTML = (!d.isAdmin ? '<div class="card" style="margin-bottom:12px"><span class="pill warn">Mode User Biasa</span> <span class="muted small">Tweak bertanda ADMIN butuh server dijalankan sebagai Administrator (run-admin.bat).</span></div>' : '') + cats.map((cat) => `
    <div class="card" style="margin-bottom:12px">
      <h3>${esc(cat)}</h3>
      ${d.tweaks.filter((t) => t.cat === cat).map((t) => `
        <div class="tweak-row">
          <div style="flex:1">
            <div><strong>${esc(t.name)}</strong> ${t.state === true ? '<span class="pill ok">Aktif</span>' : t.state === false ? '<span class="pill">Nonaktif</span>' : '<span class="pill info">Default</span>'} ${t.admin ? '<span class="pill info">ADMIN</span>' : ''} ${t.reboot ? '<span class="pill warn">Restart</span>' : ''}</div>
            <div class="muted small" style="margin-top:3px">${esc(t.desc)}</div>
          </div>
          <label class="switch-wrap"><input type="checkbox" class="switch tweak-chk" data-tweak="${esc(t.id)}" ${t.state === true ? 'checked' : ''} ${(!d.isAdmin && t.admin) ? 'disabled' : ''} /><span class="switch-label">${t.state === true ? 'ON' : 'OFF'}</span></label>
        </div>`).join('')}
    </div>`).join('');
  $$('.tweak-chk').forEach((c) => c.addEventListener('change', async () => {
    const t = d.tweaks.find((x) => x.id === c.dataset.tweak);
    const enabled = c.checked;
    const ok = await confirmModal(enabled ? 'Aktifkan Tweak' : 'Kembalikan Tweak', `"${t.name}" akan ${enabled ? 'diaktifkan' : 'dikembalikan ke default'}.${t.admin ? ' Memerlukan Admin.' : ''}${t.reboot ? ' Perlu restart PC.' : ''} Lanjutkan?`);
    if (!ok) { c.checked = !enabled; return; }
    c.disabled = true;
    try {
      const r = await api('/api/tweaks/apply', 'POST', { id: c.dataset.tweak, enabled });
      toast(r.message, r.ok ? 'ok' : 'err');
      loadTweaks();
    } catch (err) { toast(err.message, 'err'); c.checked = !enabled; c.disabled = false; }
  }));
}
async function loadTweaks() {
  try { state.tweaksData = await api('/api/tweaks'); renderTweaks(); }
  catch (e) { toast(e.message, 'err'); }
}
$('#btnTweaksRefresh').addEventListener('click', loadTweaks);

/* ==================== 10. STARTUP MANAGER ==================== */
function renderStartup() {
  if (!state.startupData) return;
  const tab = state.startupTab;
  if (tab === 'registry') {
    const items = state.startupData.registry;
    $('#startupContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Nama</th><th>Scope</th><th>Status</th><th>Perintah</th><th>Aksi</th></tr></thead><tbody>${items.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td>${esc(x.scope)}</td><td><span class="pill ${x.enabled ? 'ok' : 'warn'}">${x.enabled ? 'Aktif' : 'Nonaktif'}</span></td><td class="path-cell" title="${esc(x.command)}">${esc(x.command)}</td><td><button class="btn-xs" data-apppath="${esc(x.approvedPath)}" data-name="${esc(x.name)}" data-en="${x.enabled ? 0 : 1}">${x.enabled ? 'Nonaktifkan' : 'Aktifkan'}</button></td></tr>`).join('')}</tbody></table></div>`;
  } else if (tab === 'folders') {
    const items = state.startupData.folders;
    $('#startupContent').innerHTML = items.length ? `<div class="table-wrap"><table><thead><tr><th>File</th><th>Scope</th><th>Status</th><th>Aksi</th></tr></thead><tbody>${items.map((x) => `<tr><td><strong>${esc(x.name)}</strong><div class="path-cell">${esc(x.path)}</div></td><td>${esc(x.scope)}</td><td><span class="pill ${x.enabled ? 'ok' : 'warn'}">${x.enabled ? 'Aktif' : 'Nonaktif'}</span></td><td><button class="btn-xs" data-apppath="${esc(x.approvedPath)}" data-name="${esc(x.name)}" data-en="${x.enabled ? 0 : 1}">${x.enabled ? 'Nonaktifkan' : 'Aktifkan'}</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Folder startup kosong.</div>';
  } else if (tab === 'tasks') {
    const items = state.startupData.tasks;
    $('#startupContent').innerHTML = items.length ? `<div class="table-wrap"><table><thead><tr><th>Task</th><th>Path</th><th>Status</th><th>Aksi</th></tr></thead><tbody>${items.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td class="path-cell">${esc(x.taskPath)}</td><td><span class="pill ${x.enabled ? 'ok' : 'warn'}">${esc(x.state)}</span></td><td><button class="btn-xs" data-tpath="${esc(x.taskPath)}" data-name="${esc(x.name)}" data-en="${x.enabled ? 0 : 1}">${x.enabled ? 'Nonaktifkan' : 'Aktifkan'}</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Tidak ada Scheduled Task logon pihak ketiga.</div>';
  } else if (tab === 'context') {
    const items = state.startupData.contextMenu;
    $('#startupContent').innerHTML = items.length ? `<div class="table-wrap"><table><thead><tr><th>Area</th><th>Handler</th><th>Status</th><th>Aksi</th></tr></thead><tbody>${items.map((x) => `<tr><td>${esc(x.area)}</td><td><strong>${esc(x.name)}</strong><div class="path-cell">${esc(x.clsid)}</div></td><td><span class="pill ${x.enabled ? 'ok' : 'warn'}">${x.enabled ? 'Aktif' : 'Nonaktif'}</span></td><td><button class="btn-xs" data-ctxkey="${esc(x.keyPath)}" data-clsid="${esc(x.clsid)}" data-en="${x.enabled ? 0 : 1}">${x.enabled ? 'Nonaktifkan' : 'Aktifkan'}</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Tidak ada handler menu konteks terdeteksi.</div>';
  } else {
    const items = state.startupData.browserPlugins;
    $('#startupContent').innerHTML = items.length ? `<div class="table-wrap"><table><thead><tr><th>Browser</th><th>Nama Ekstensi</th><th>Profil</th><th>Versi</th><th>Aksi</th></tr></thead><tbody>${items.map((x) => `<tr><td><span class="pill info">${esc(x.browser)}</span></td><td><strong>${esc(x.name)}</strong><div class="path-cell" title="${esc(x.description)}">${esc(x.description || x.id)}</div></td><td>${esc(x.profile)}</td><td>${esc(x.version)}</td><td><button class="btn-xs" data-open="${esc(x.path)}">Folder</button></td></tr>`).join('')}</tbody></table></div><p class="muted small" style="margin-top:8px">Untuk menghapus/menonaktifkan ekstensi secara aman, buka halaman manajemen browser: <code>chrome://extensions</code>, <code>edge://extensions</code>, atau <code>about:addons</code>.</p>` : '<div class="empty-state">Tidak ada ekstensi browser terdeteksi.</div>';
  }
  $$('[data-apppath]', $('#startupContent')).forEach((b) => b.onclick = async () => {
    const r = await api('/api/startup/toggle-approved', 'POST', { approvedPath: b.dataset.apppath, name: b.dataset.name, enable: b.dataset.en === '1' });
    toast(r.message, r.ok ? 'ok' : 'err'); loadStartup();
  });
  $$('[data-tpath]', $('#startupContent')).forEach((b) => b.onclick = async () => {
    const r = await api('/api/startup/toggle-task', 'POST', { taskPath: b.dataset.tpath, name: b.dataset.name, enable: b.dataset.en === '1' });
    toast(r.message, r.ok ? 'ok' : 'err'); loadStartup();
  });
  $$('[data-ctxkey]', $('#startupContent')).forEach((b) => b.onclick = async () => {
    const r = await api('/api/startup/toggle-context', 'POST', { keyPath: b.dataset.ctxkey, clsid: b.dataset.clsid, enable: b.dataset.en === '1' });
    toast(r.message, r.ok ? 'ok' : 'err'); loadStartup();
  });
  $$('[data-open]', $('#startupContent')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
}
async function loadStartup() {
  try { state.startupData = await api('/api/startup/list'); renderStartup(); }
  catch (e) { toast(e.message, 'err'); }
}
$$('[data-stab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-stab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.startupTab = t.dataset.stab;
  renderStartup();
}));
$('#btnStartupRefresh').addEventListener('click', loadStartup);

/* ==================== 11. SMART CLEANING ==================== */
async function loadSmartClean() {
  try {
    const s = await api('/api/smartclean/status');
    const c = s.config;
    $('#smartStatusCard').innerHTML = `<div class="row between"><div><h3>Status Daemon: <span class="pill ${s.running ? 'ok' : 'warn'}">${s.running ? 'AKTIF' : 'NONAKTIF'}</span></h3><p class="muted small">${esc(s.lastAction)} • Cek terakhir: ${s.lastCheck ? esc(s.lastCheck.slice(0, 19).replace('T', ' ')) : 'Belum pernah'}</p></div><div><div class="stat-label">Sampah Terakhir</div><div class="stat-value" style="font-size:19px">${fmtBytes(s.lastJunkBytes)}</div></div></div>`;
    $('#scEnabled').checked = Boolean(c.enabled);
    $('#scNotifyOnly').checked = Boolean(c.notifyOnly);
    $('#scBrowserClose').checked = Boolean(c.autoCleanOnBrowserClose);
    $('#scThresholdMB').value = c.thresholdMB || 500;
    $('#scIntervalMin').value = c.checkIntervalMin || 5;
    $('#scSchedule').value = c.schedule || 'off';
    $('#scAlertsList').innerHTML = (s.alerts || []).length ? `<h4>Log Notifikasi Terbaru</h4>${s.alerts.map((a) => `<div class="muted small" style="padding:5px 0;border-bottom:1px solid rgba(255,255,255,0.05)">${esc(a.ts.slice(0, 19).replace('T', ' '))} — ${esc(a.text)}</div>`).join('')}` : '';
  } catch (e) { toast(e.message, 'err'); }
}
$('#btnSmartSave').addEventListener('click', async () => {
  try {
    await api('/api/smartclean/config', 'POST', {
      enabled: $('#scEnabled').checked,
      notifyOnly: $('#scNotifyOnly').checked,
      autoCleanOnBrowserClose: $('#scBrowserClose').checked,
      thresholdMB: Number($('#scThresholdMB').value || 500),
      checkIntervalMin: Number($('#scIntervalMin').value || 5),
      schedule: $('#scSchedule').value
    });
    toast('Pengaturan Smart Cleaning disimpan.', 'ok');
    loadSmartClean();
  } catch (e) { toast(e.message, 'err'); }
});
$('#btnSmartCheckNow').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Mengecek...');
  try { await api('/api/smartclean/run-now', 'POST', { forceClean: false }); loadSmartClean(); toast('Pengecekan selesai.', 'ok'); }
  catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});
$('#btnSmartCleanNow').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Membersihkan...');
  try { await api('/api/smartclean/run-now', 'POST', { forceClean: true }); loadSmartClean(); toast('Pembersihan cepat selesai.', 'ok'); loadStatus(); }
  catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 12. SOFTWARE UPDATER ==================== */
function renderSoftware() {
  const d = state.softData;
  if (!d) return;
  if (!d.wingetAvailable) { $('#softContent').innerHTML = `<div class="empty-state">${esc(d.message)}</div>`; return; }
  if (!d.items.length) { $('#softContent').innerHTML = `<div class="empty-state">${esc(d.message)}</div>`; return; }
  $('#softStatus').classList.remove('hidden');
  $('#softStatus').innerHTML = `<div>Aktif: <strong>${d.activeCount}</strong></div><div>Diabaikan: <strong>${d.ignoredCount}</strong></div>`;
  $('#btnSoftUpgradeAll').disabled = d.activeCount === 0;
  $('#softContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th></th><th>Aplikasi</th><th>ID</th><th>Versi Kini</th><th>Tersedia</th><th>Aksi</th></tr></thead><tbody>${d.items.map((it) => `<tr><td><input type="checkbox" class="soft-chk" value="${esc(it.id)}" ${it.ignored ? 'disabled' : 'checked'} /></td><td><strong>${esc(it.name)}</strong>${it.ignored ? ' <span class="pill warn">Diabaikan</span>' : ''}</td><td class="small muted">${esc(it.id)}</td><td>${esc(it.version)}</td><td><span class="pill ok">${esc(it.available)}</span></td><td><div class="row">${it.ignored ? `<button class="btn-xs" data-signore="${esc(it.id)}" data-ig="0">Pantau Lagi</button>` : `<button class="btn-xs blue" data-sup="${esc(it.id)}">Update</button><button class="btn-xs" data-signore="${esc(it.id)}" data-ig="1">Abaikan</button>`}</div></td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-signore]').forEach((b) => b.onclick = async () => {
    await api('/api/updater/software/ignore', 'POST', { id: b.dataset.signore, ignore: b.dataset.ig === '1' });
    $('#btnSoftScan').click();
  });
  $$('[data-sup]').forEach((b) => b.onclick = async () => {
    setLoading(b, true, '...');
    try {
      const r = await api('/api/updater/software/upgrade', 'POST', { ids: [b.dataset.sup] });
      await showUpgradeResult(r, `update ${b.dataset.sup}`);
      $('#btnSoftScan').click();
    } catch (err) { toast(err.message, 'err'); setLoading(b, false); }
  });
}

async function showUpgradeResult(r, label) {
  if (!r.failed) { toast(`Berhasil ${label}.`, 'ok'); return; }
  const failedLogs = (r.logs || []).filter((l) => !l.ok);
  const detail = failedLogs.length
    ? failedLogs.map((l) => `• ${l.id}:\n${(l.output || '(tanpa output)').slice(-500)}`).join('\n\n')
    : '';
  await confirmModal(
    `${r.failed} pembaruan gagal`,
    `Berhasil: ${r.succeeded}, Gagal: ${r.failed}.\n\n${detail || 'Tidak ada detail log.'}`,
    'Tutup'
  );
}
$('#btnSoftScan').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memindai winget...');
  try { state.softData = await api('/api/updater/software/scan', 'POST'); renderSoftware(); }
  catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});
$('#btnSoftUpgradeAll').addEventListener('click', async (e) => {
  const ids = $$('.soft-chk:checked').map((x) => x.value);
  if (!ids.length) return toast('Pilih aplikasi terlebih dahulu.', 'err');
  const ok = await confirmModal('Perbarui Aplikasi', `Jalankan winget upgrade diam-diam untuk ${ids.length} aplikasi?`);
  if (!ok) return;
  setLoading(e.target, true, 'Memperbarui...');
  try {
    const r = await api('/api/updater/software/upgrade', 'POST', { ids });
    await showUpgradeResult(r, `memperbarui ${ids.length} aplikasi`);
    $('#btnSoftScan').click();
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 13. DRIVER UPDATER ==================== */
function renderDrivers() {
  if (!state.drvData) return;
  const tab = state.drvTab;
  if (tab === 'problems') {
    const list = state.drvData.problemDevices || [];
    $('#drvContent').innerHTML = `<div style="margin-bottom:10px"><button id="btnDrvRescan" class="btn-secondary">Scan Ulang Hardware</button> <span class="muted small">Buat Windows mendeteksi ulang semua perangkat (memerlukan Admin).</span></div>` + (list.length ? `<div class="table-wrap"><table><thead><tr><th>Perangkat</th><th>Class</th><th>Status</th><th>Aksi</th></tr></thead><tbody>${list.map((p) => `<tr><td><strong>${esc(p.name)}</strong><div class="path-cell">${esc(p.instanceId)}</div></td><td>${esc(p.class)}</td><td><span class="pill bad">${esc(p.status)}${p.problemCode != null ? ` • Code ${p.problemCode}` : ''}</span></td><td>${Number(p.problemCode) === 22 ? `<button class="btn-xs ok" data-denable="${esc(p.instanceId)}">Aktifkan</button>` : '<span class="muted small">Coba Scan Ulang / tab Windows Update</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Tidak ada perangkat bermasalah / non-OK.</div>');
    const rs = $('#btnDrvRescan');
    if (rs) rs.onclick = async () => {
      setLoading(rs, true, 'Scanning...');
      try { const r = await api('/api/updater/drivers/device-action', 'POST', { action: 'rescan' }); toast(r.message, r.ok ? 'ok' : 'err'); loadDrivers(); }
      catch (err) { toast(err.message, 'err'); }
      finally { setLoading(rs, false); }
    };
    $$('[data-denable]').forEach((b) => b.onclick = async () => {
      const ok = await confirmModal('Aktifkan Perangkat', 'Aktifkan perangkat ini? (memerlukan Admin)');
      if (!ok) return;
      setLoading(b, true, '...');
      try { const r = await api('/api/updater/drivers/device-action', 'POST', { instanceId: b.dataset.denable, action: 'enable' }); toast(r.message, r.ok ? 'ok' : 'err'); loadDrivers(); }
      catch (err) { toast(err.message, 'err'); }
      finally { setLoading(b, false); }
    });
  } else if (tab === 'wu') {
    const list = state.drvWU || [];
    $('#drvContent').innerHTML = list.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Update Driver</th><th>Tanggal</th><th>Aksi</th></tr></thead><tbody>${list.map((u) => `<tr><td><input type="checkbox" class="wu-chk" value="${esc(u.id)}" ${u.ignored ? 'disabled' : 'checked'} /></td><td><strong>${esc(u.title)}</strong>${u.ignored ? ' <span class="pill warn">Diabaikan</span>' : ''}</td><td>${esc(u.driverVerDate)}</td><td><button class="btn-xs" data-dignore="${esc(u.title)}" data-ig="${u.ignored ? 0 : 1}">${u.ignored ? 'Pantau Lagi' : 'Abaikan'}</button></td></tr>`).join('')}</tbody></table></div><div style="margin-top:10px"><button id="btnInstallWU" class="btn-primary">Pasang Driver Terpilih (Windows Update)</button></div>` : '<div class="empty-state">Klik "Cek Windows Update" untuk mencari pembaruan driver resmi Microsoft.</div>';
    $$('[data-dignore]').forEach((b) => b.onclick = async () => {
      await api('/api/updater/drivers/ignore', 'POST', { name: b.dataset.dignore, ignore: b.dataset.ig === '1' });
      loadDrivers();
    });
    const inst = $('#btnInstallWU');
    if (inst) inst.onclick = async () => {
      const ids = $$('.wu-chk:checked').map((x) => x.value);
      if (!ids.length) return toast('Pilih driver terlebih dahulu.', 'err');
      const ok = await confirmModal('Pasang Update Driver', `Pasang ${ids.length} update driver resmi dari Windows Update? Pastikan sudah membuat backup driver.`);
      if (!ok) return;
      setLoading(inst, true, 'Memasang...');
      try { const r = await api('/api/updater/drivers/install-wu', 'POST', { ids }); toast(r.message, r.ok ? 'ok' : 'err'); }
      catch (err) { toast(err.message, 'err'); }
      finally { setLoading(inst, false); }
    };
  } else if (tab === 'all') {
    const list = state.drvData.drivers || [];
    $('#drvContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Perangkat</th><th>Provider</th><th>Versi</th><th>Tanggal</th><th>Aksi</th></tr></thead><tbody>${list.map((d) => `<tr><td><strong>${esc(d.name)}</strong>${d.ignored ? ' <span class="pill warn">Diabaikan</span>' : ''}<div class="muted small">${esc(d.class)} • ${esc(d.inf)}</div></td><td>${esc(d.provider)}</td><td>${esc(d.version)}</td><td>${esc(d.date)}</td><td><button class="btn-xs" data-dignore="${esc(d.name)}" data-ig="${d.ignored ? 0 : 1}">${d.ignored ? 'Pantau' : 'Abaikan'}</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-dignore]').forEach((b) => b.onclick = async () => {
      await api('/api/updater/drivers/ignore', 'POST', { name: b.dataset.dignore, ignore: b.dataset.ig === '1' });
      loadDrivers();
    });
  } else {
    const bkp = state.drvData.backups || [];
    $('#drvContent').innerHTML = bkp.length ? `<div class="table-wrap"><table><thead><tr><th>Folder Backup</th><th>Jumlah INF</th><th>Tanggal</th><th>Aksi</th></tr></thead><tbody>${bkp.map((b) => `<tr><td><strong>${esc(b.name)}</strong><div class="path-cell">${esc(b.path)}</div></td><td>${b.infCount}</td><td>${esc(b.createdAt.slice(0, 10))}</td><td><div class="row"><button class="btn-xs" data-open="${esc(b.path)}">Buka</button><button class="btn-xs ok" data-drest="${esc(b.name)}">Restore</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Belum ada folder backup driver di Documents. Klik "Backup Driver" untuk membuatnya.</div>';
    $$('[data-open]', $('#drvContent')).forEach((b) => b.onclick = () => openExplorer(b.dataset.open));
    $$('[data-drest]').forEach((b) => b.onclick = async () => {
      const ok = await confirmModal('Restore Driver dari Cadangan', `Impor & pasang ulang driver dari "${b.dataset.drest}"? Memerlukan Admin.`);
      if (!ok) return;
      try { const r = await api('/api/updater/drivers/restore', 'POST', { name: b.dataset.drest }); toast(r.message, r.ok ? 'ok' : 'err'); }
      catch (err) { toast(err.message, 'err'); }
    });
  }
}
async function loadDrivers() {
  try { state.drvData = await api('/api/updater/drivers/inventory'); renderDrivers(); }
  catch (e) { toast(e.message, 'err'); }
}
$$('[data-dtab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-dtab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.drvTab = t.dataset.dtab;
  renderDrivers();
}));
$('#btnDrvBackup').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Mengekspor...');
  try { const r = await api('/api/updater/drivers/backup', 'POST'); toast(r.message, r.ok ? 'ok' : 'err'); loadDrivers(); }
  catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});
$('#btnDrvScanWU').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Memindai WU...');
  try {
    const r = await api('/api/updater/drivers/scan-wu', 'POST');
    state.drvWU = r.updates || [];
    state.drvTab = 'wu';
    $$('[data-dtab]').forEach((x) => x.classList.toggle('active', x.dataset.dtab === 'wu'));
    renderDrivers();
    toast(r.message, 'info');
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 14. SYSTEM RESTORE ==================== */
async function loadRestorePoints() {
  $('#restoreContent').innerHTML = '<div class="empty-state">Membaca daftar Restore Point...</div>';
  try {
    const d = await api('/api/recovery/restore-points');
    if (!d.isAdmin) { $('#restoreContent').innerHTML = `<div class="empty-state">${esc(d.message)}</div>`; return; }
    if (!d.points.length) { $('#restoreContent').innerHTML = `<div class="empty-state">${esc(d.message)}</div>`; return; }
    $('#restoreContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Seq</th><th>Deskripsi</th><th>Waktu Dibuat</th><th>Tipe</th></tr></thead><tbody>${d.points.map((p) => `<tr><td>#${p.seq}</td><td><strong>${esc(p.description)}</strong></td><td>${esc(p.created)}</td><td>${esc(p.type)}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (e) { $('#restoreContent').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`; }
}
$('#btnOpenRstrui').addEventListener('click', () => api('/api/recovery/open-rstrui', 'POST').then((r) => toast(r.message, 'ok')));
$('#btnCreateRPDirect').addEventListener('click', async () => {
  toast('Membuat Restore Point...', 'info');
  try { const r = await api('/api/recovery/restore-point', 'POST', { description: 'PC Care v2 Restore Point' }); toast(r.message, r.ok ? 'ok' : 'err'); loadRestorePoints(); }
  catch (e) { toast(e.message, 'err'); }
});

/* ==================== 15. FILE RECOVERY (PRO+) ==================== */
async function loadRecoveryTab(tab) {
  state.recTab = tab;
  $('#btnRecRestoreSel').disabled = true;
  if (tab === 'recycle') {
    $('#recContent').innerHTML = '<div class="empty-state">Memuat isi Recycle Bin...</div>';
    try {
      const d = await api('/api/recovery/recycle-bin');
      state.recItems = d.items || [];
      if (!state.recItems.length) { $('#recContent').innerHTML = '<div class="empty-state">Recycle Bin kosong.</div>'; return; }
      $('#btnRecRestoreSel').disabled = false;
      $('#recContent').innerHTML = `<div class="table-wrap"><table><thead><tr><th></th><th>Nama File</th><th>Lokasi Asli</th><th>Ukuran</th><th>Dihapus</th></tr></thead><tbody>${state.recItems.map((it) => `<tr><td><input type="checkbox" class="rec-chk" value="${esc(it.binPath)}" /></td><td><strong>${esc(it.name)}</strong><div class="muted small">${esc(it.type)}</div></td><td class="path-cell">${esc(it.originalLocation)}</td><td>${esc(it.size)}</td><td>${esc(it.deletedDate)}</td></tr>`).join('')}</tbody></table></div>`;
    } catch (e) { $('#recContent').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`; }
  } else if (tab === 'shadows') {
    const d = await api('/api/recovery/shadows');
    $('#recContent').innerHTML = d.isAdmin ? `<pre class="codebox">${esc(d.raw || 'Tidak ada Shadow Copy aktif.')}</pre>` : `<div class="empty-state">${esc(d.message)}</div>`;
  } else {
    const w = await api('/api/recovery/winfr');
    $('#recContent').innerHTML = `
      <div class="card">
        <h3>Integrasi Microsoft Windows File Recovery (<code>winfr</code>)</h3>
        <p class="muted small" style="margin:6px 0 12px">Status: ${w.installed ? `<span class="pill ok">Terpasang (${esc(w.path)})</span>` : '<span class="pill warn">Belum terpasang</span>'} — Pemulihan raw-sector disk (seperti Recuva Deep Scan) memerlukan utilitas native agar aman pada NTFS.</p>
        <div class="form-grid-4">
          <div class="field"><label>Drive Sumber</label><input type="text" id="wfSrc" value="C:" /></div>
          <div class="field"><label>Folder Tujuan (Drive Lain)</label><input type="text" id="wfDst" value="D:\\Recovered" /></div>
          <div class="field"><label>Mode</label><select id="wfMode"><option value="regular">regular (Baru terhapus)</option><option value="extensive">extensive (Deep Scan)</option></select></div>
          <div class="field"><label>Filter Ekstensi</label><input type="text" id="wfFilter" value="*.pdf" /></div>
        </div>
        <pre id="wfCmd" class="codebox" style="margin-top:12px">winfr C: D:\\Recovered /regular /n *.pdf</pre>
        <p class="muted small" style="margin-top:8px">Belum punya <code>winfr</code>? Pasang resmi lewat Terminal Admin: <code>winget install 9N26S50LN705</code> (Microsoft Store).</p>
      </div>`;
    const updCmd = () => { $('#wfCmd').textContent = `winfr ${$('#wfSrc').value.trim()} ${$('#wfDst').value.trim()} /${$('#wfMode').value} /n ${$('#wfFilter').value.trim()}`; };
    ['#wfSrc', '#wfDst', '#wfMode', '#wfFilter'].forEach((id) => $(id).addEventListener('input', updCmd));
  }
}
$$('[data-rec-tab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-rec-tab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  loadRecoveryTab(t.dataset.recTab);
}));
$('#btnRecRefresh').addEventListener('click', () => loadRecoveryTab(state.recTab));
$('#btnRecRestoreSel').addEventListener('click', async () => {
  const binPaths = $$('.rec-chk:checked').map((x) => x.value);
  if (!binPaths.length) return toast('Pilih file di Recycle Bin.', 'err');
  try {
    const r = await api('/api/recovery/recycle-restore', 'POST', { binPaths });
    toast(r.message, r.ok ? 'ok' : 'err');
    loadRecoveryTab('recycle');
  } catch (e) { toast(e.message, 'err'); }
});

/* ==================== 16. SYSTEM INFO (PRO+) ==================== */
async function loadSysInfo() {
  $('#sysinfoContent').innerHTML = '<div class="empty-state">Membaca spesifikasi perangkat keras...</div>';
  try {
    const s = await api('/api/sysinfo/overview');
    $('#sysinfoContent').innerHTML = `
      <div class="card-grid">
        <div class="stat-card"><div class="stat-label">Sistem Operasi</div><div class="stat-value" style="font-size:15px">${esc(s.osName)}</div><div class="muted small">Build ${esc(s.osBuild)} • ${esc(s.arch)}</div></div>
        <div class="stat-card"><div class="stat-label">Perangkat &amp; Uptime</div><div class="stat-value" style="font-size:15px">${esc(s.model)}</div><div class="muted small">${esc(s.manufacturer)} • ${esc(s.uptimeText)}</div></div>
        <div class="stat-card"><div class="stat-label">Motherboard &amp; BIOS</div><div class="stat-value" style="font-size:14px">${esc(s.board)}</div><div class="muted small">${esc(s.bios)} (${esc(s.biosDate)})</div></div>
        <div class="stat-card"><div class="stat-label">Total RAM</div><div class="stat-value" style="font-size:18px">${s.totalRamGB} GB</div><div class="muted small">Tersedia ${s.freeRamGB} GB</div></div>
      </div>
      <div class="card" style="margin-bottom:12px"><h3>CPU &amp; GPU</h3>
        ${(s.cpus || []).map((c) => `<div class="small" style="padding:4px 0"><strong>CPU:</strong> ${esc(c.name)} (${c.cores} Core / ${c.threads} Thread, ${c.maxMHz} MHz)</div>`).join('')}
        ${(s.gpus || []).map((g) => `<div class="small" style="padding:4px 0"><strong>GPU:</strong> ${esc(g.name)} — Driver ${esc(g.driverVersion)} (${g.vramMB} MB) [${esc(g.status)}]</div>`).join('')}
      </div>
      <div class="card" style="margin-bottom:12px"><h3>Kesehatan Storage (Physical Disk / SMART)</h3>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Model</th><th>Tipe</th><th>Bus</th><th>Kapasitas</th><th>Kesehatan</th></tr></thead><tbody>${(s.disks || []).map((d) => `<tr><td><strong>${esc(d.model)}</strong></td><td>${esc(d.mediaType)}</td><td>${esc(d.busType)}</td><td>${d.sizeGB} GB</td><td><span class="pill ${d.health === 'Healthy' ? 'ok' : 'bad'}">${esc(d.health)}</span></td></tr>`).join('')}</tbody></table></div>
      </div>
      <div class="card"><h3>Modul RAM</h3>
        <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Slot</th><th>Manufacturer</th><th>Kapasitas</th><th>Kecepatan</th></tr></thead><tbody>${(s.ramModules || []).map((r) => `<tr><td>${esc(r.slot)}</td><td>${esc(r.manufacturer)}</td><td>${r.capacityGB} GB</td><td>${r.speedMHz} MHz</td></tr>`).join('')}</tbody></table></div>
      </div>`;
  } catch (e) { $('#sysinfoContent').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`; }
}
$('#btnSysInfoRefresh').addEventListener('click', loadSysInfo);
$('#btnBatteryReport').addEventListener('click', async (e) => {
  setLoading(e.target, true, 'Membuat laporan...');
  try {
    const r = await api('/api/sysinfo/battery', 'POST');
    if (r.ok) {
      toast(`Design: ${r.designCapacity} | Full Charge: ${r.fullChargeCapacity} | Cycles: ${r.cycleCount}`, 'ok');
      openExplorer(r.reportPath);
    } else toast(r.message, 'err');
  } catch (err) { toast(err.message, 'err'); }
  finally { setLoading(e.target, false); }
});

/* ==================== 17. PRIVACY & COOKIES (PRO+) ==================== */
function renderPrivacy() {
  if (!state.privData) return;
  const d = state.privData;
  if (state.privTab === 'cookies') {
    $('#privacyContent').innerHTML = `
      <div class="card" style="margin-bottom:12px">
        <h3>Cookies to Keep (Allow-List Domain)</h3>
        <p class="muted small" style="margin:4px 0 8px">Satu domain per baris. Cookie dari domain ini tidak akan dihapus saat pembersihan cookie selektif (Node.js runtime: ${esc(d.nodeVersion)}, SQLite built-in: ${d.sqliteSupported ? 'Tersedia' : 'Tidak tersedia — butuh Node 22.5+'}).</p>
        <textarea id="keepDomainsTxt" rows="5">${esc((d.cookiesToKeep || []).join('\n'))}</textarea>
        <div style="margin-top:8px"><button id="btnSaveKeep" class="btn-primary">Simpan Allow-List</button></div>
      </div>
      <div class="table-wrap"><table><thead><tr><th>Browser</th><th>Profil</th><th>Status</th><th>Info Cookie</th><th>Aksi</th></tr></thead><tbody>${(d.browsers || []).map((b) => `<tr><td><strong>${esc(b.browser)}</strong></td><td>${esc(b.profile)}</td><td><span class="pill ${b.isRunning ? 'warn' : 'ok'}">${b.isRunning ? 'Berjalan' : 'Tutup'}</span></td><td class="small muted">${esc(b.note)}</td><td><button class="btn-xs danger" data-cookclean="${esc(b.id)}" ${b.isRunning || !b.sqliteAvailable ? 'disabled' : ''}>Bersihkan Non-Allowlist</button></td></tr>`).join('')}</tbody></table></div>`;
    $('#btnSaveKeep').onclick = async () => {
      const list = $('#keepDomainsTxt').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      await api('/api/privacy/cookies-keep', 'POST', { list });
      toast('Daftar Cookies to Keep disimpan.', 'ok');
      loadPrivacy();
    };
    $$('[data-cookclean]').forEach((b) => b.onclick = async () => {
      const r = await api('/api/privacy/cookies-clean', 'POST', { id: b.dataset.cookclean });
      toast(r.message, r.ok ? 'ok' : 'err');
      loadPrivacy();
    });
  } else {
    $('#privacyContent').innerHTML = `<div class="setting-list">${(d.windowsPrivacy || []).map((w) => `
      <label class="setting-row">
        <div><strong>${esc(w.label)}</strong> ${w.scope === 'HKLM' ? '<span class="pill warn">Admin</span>' : ''}<div class="muted small">${esc(w.desc)}</div></div>
        <input type="checkbox" class="switch priv-sw" data-id="${esc(w.id)}" ${w.isProtected ? 'checked' : ''} ${w.needsAdmin ? 'disabled' : ''} />
      </label>`).join('')}</div>`;
    $$('.priv-sw').forEach((sw) => sw.onchange = async () => {
      try {
        const r = await api('/api/privacy/windows-toggle', 'POST', { id: sw.dataset.id, protect: sw.checked });
        toast(r.message, r.ok ? 'ok' : 'err');
      } catch (e) { toast(e.message, 'err'); sw.checked = !sw.checked; }
    });
  }
}
async function loadPrivacy() {
  try { state.privData = await api('/api/privacy/overview'); renderPrivacy(); }
  catch (e) { toast(e.message, 'err'); }
}
$$('[data-ptab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-ptab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  state.privTab = t.dataset.ptab;
  renderPrivacy();
}));
$('#btnPrivRefresh').addEventListener('click', loadPrivacy);

/* ==================== 18. OPTIONS & HISTORY ==================== */
async function loadOptionsTab(tab) {
  state.optViewTab = tab;
  if (tab === 'settings') {
    const d = await api('/api/settings');
    state.settings = d.settings;
    const s = d.settings;
    $('#optionsContent').innerHTML = `
      <div class="card">
        <h3>Aturan Pembersihan Global</h3>
        <div class="setting-list" style="margin-top:8px">
          <label class="setting-row"><div><strong>Hanya hapus file Windows Temp yang berusia &gt;24 jam</strong><div class="muted small">Aturan klasik CCleaner agar installer aktif tidak terganggu.</div></div><input type="checkbox" id="opt24h" class="switch" ${s.onlyOlderThan24h ? 'checked' : ''} /></label>
          <label class="setting-row"><div><strong>Aktifkan Secure Delete saat Custom Clean</strong><div class="muted small">Menimpa isi file sebelum dihapus (lebih lambat, lebih aman untuk HDD).</div></div><input type="checkbox" id="optSecure" class="switch" ${s.secureDelete ? 'checked' : ''} /></label>
        </div>
        <div class="form-grid-4" style="margin-top:12px">
          <div class="field"><label>Jumlah Pass Secure Delete</label><select id="optPasses"><option value="1" ${s.securePasses === 1 ? 'selected' : ''}>1 Pass</option><option value="3" ${s.securePasses === 3 ? 'selected' : ''}>3 Pass</option><option value="7" ${s.securePasses === 7 ? 'selected' : ''}>7 Pass</option></select></div>
        </div>
        <div class="form-grid-4" style="margin-top:12px">
          <div class="field span-2"><label>Include Kustom (satu path folder/file per baris)</label><textarea id="optIncludes" rows="4">${esc((s.customIncludes || []).join('\n'))}</textarea></div>
          <div class="field span-2"><label>Exclude Kustom (nama ekstensi *.bak atau potongan path)</label><textarea id="optExcludes" rows="4">${esc((s.customExcludes || []).join('\n'))}</textarea></div>
        </div>
        <div style="margin-top:12px"><button id="btnSaveOpts" class="btn-primary">Simpan Pengaturan</button></div>
      </div>`;
    $('#btnSaveOpts').onclick = async () => {
      await api('/api/settings', 'POST', {
        onlyOlderThan24h: $('#opt24h').checked,
        secureDelete: $('#optSecure').checked,
        securePasses: Number($('#optPasses').value || 1),
        customIncludes: $('#optIncludes').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
        customExcludes: $('#optExcludes').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      });
      toast('Pengaturan disimpan.', 'ok');
      state.cleanData = null;
    };
  } else if (tab === 'history') {
    const d = await api('/api/history');
    const st = d.stats;
    $('#optionsContent').innerHTML = `
      <div class="card-grid">
        <div class="stat-card"><div class="stat-label">Total Ruang Dibebaskan</div><div class="stat-value">${fmtBytes(st.totalFreedBytes)}</div></div>
        <div class="stat-card"><div class="stat-label">Total Item Ditangani</div><div class="stat-value">${st.totalItems}</div></div>
        <div class="stat-card"><div class="stat-label">Total Operasi</div><div class="stat-value">${st.totalOps}</div></div>
      </div>
      <div class="row between" style="margin-bottom:8px"><h3>Log Aktivitas</h3><div class="row"><button class="btn-xs" id="btnHistCsv">Ekspor CSV</button><button class="btn-xs danger" id="btnHistClear">Bersihkan Log</button></div></div>
      <div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Modul</th><th>Aksi</th><th>Hemat</th><th>Status</th></tr></thead><tbody>${(d.history || []).map((h) => `<tr><td class="small muted">${esc(h.ts.slice(0, 19).replace('T', ' '))}</td><td><strong>${esc(h.module)}</strong></td><td>${esc(h.action)}</td><td>${h.freedBytes ? fmtBytes(h.freedBytes) : '-'}</td><td><span class="pill ${h.status === 'OK' ? 'ok' : 'warn'}">${esc(h.status)}</span></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Belum ada riwayat aktivitas.</td></tr>'}</tbody></table></div>`;
    $('#btnHistCsv').onclick = () => downloadCsv('riwayat-pccare.csv', [['Waktu', 'Modul', 'Aksi', 'Byte Dibebaskan', 'Item', 'Status'], ...(d.history || []).map((h) => [h.ts, h.module, h.action, h.freedBytes, h.itemsCount, h.status])]);
    $('#btnHistClear').onclick = async () => { await api('/api/history/clear', 'POST'); loadOptionsTab('history'); };
  } else {
    $('#optionsContent').innerHTML = `
      <div class="card">
        <h3>Cakupan Seluruh Menu CCleaner (Free + Pro + Pro Plus)</h3>
        <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Menu / Fitur</th><th>Tier CCleaner</th><th>Status di PC Care v2</th></tr></thead><tbody>
          <tr><td>Health Check (4 Pilar)</td><td>Free</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Custom Clean + Include/Exclude + &gt;24 jam + Secure Delete</td><td>Free / Options</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Uninstaller (Win32 + Store + Repair + CSV)</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Duplicate Finder (3-stage SHA-256 + Filter)</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Cloud Drive Cleaner</td><td>CCleaner v7</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Disk Analyzer</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Registry Cleaner (Backup .reg wajib + Restore)</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Drive Wiper &amp; File Shredder</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Startup Manager + Context Menu + Browser Plugins</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>System Restore Manager</td><td>Free / Tools</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Performance Optimizer + Boost Profile + Power Plan</td><td>PRO</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Smart Cleaning + Browser-Close + Jadwal Otomatis</td><td>PRO</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Software Updater (<code>winget</code> + Skip List)</td><td>PRO</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Driver Updater (Windows Update + Backup/Restore + Skip List)</td><td>PRO</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>File Recovery (Recuva Companion: Recycle Bin + VSS + <code>winfr</code>)</td><td>PRO+</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>System Info (Speccy Companion + Battery Report)</td><td>PRO+</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>Privacy &amp; Cookies (Allow-list + Audit Windows Telemetry)</td><td>Options / PRO+</td><td><span class="pill ok">Aktif Lokal</span></td></tr>
          <tr><td>VPN Berlangganan / Cloud Kamo Anti-Fingerprint Relay / Multi-PC Sync / Priority Support</td><td>Cloud Vendor</td><td><span class="pill warn">Butuh Layanan Cloud Berbayar</span></td></tr>
        </tbody></table></div>
      </div>`;
  }
}
$$('[data-opttab]').forEach((t) => t.addEventListener('click', () => {
  $$('[data-opttab]').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
  loadOptionsTab(t.dataset.opttab);
}));
$('#btnOptImport').addEventListener('click', () => $('#fileOptImport').click());
$('#fileOptImport').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    await api('/api/settings/import', 'POST', { settings: parsed });
    toast('Konfigurasi JSON berhasil diimpor.', 'ok');
    loadOptionsTab('settings');
  } catch (err) { toast('Gagal impor JSON: ' + err.message, 'err'); }
  e.target.value = '';
});
$('#btnOptExport').addEventListener('click', async () => {
  const d = await api('/api/settings');
  const blob = new Blob([JSON.stringify(d.settings, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'pccare-settings.json'; a.click(); URL.revokeObjectURL(a.href);
});
$('#btnOptReset').addEventListener('click', async () => {
  const ok = await confirmModal('Reset Pengaturan', 'Kembalikan seluruh aturan & jadwal ke default?');
  if (!ok) return;
  await api('/api/settings/reset', 'POST');
  toast('Pengaturan dikembalikan ke default.', 'ok');
  loadOptionsTab('settings');
});

/* INIT */
loadStatus();
