const fs = require('fs');
const path = require('path');
const { BACKUP_DIR, runPS, runPSJson, runCmd, isAdmin } = require('./ps');
const { recordHistory } = require('./settings');
const progress = require('./progress');

// Setiap tweak mendefinisikan "writes": daftar nilai registry yang diubah.
// enabled=true  -> tulis nilai `on`; enabled=false -> tulis nilai `off`.
const TWEAKS = [
  {
    id: 'anim_off',
    name: 'Nonaktifkan Animasi & Efek Visual',
    desc: 'Setel Visual Effects ke "Penyesuaian untuk performa terbaik" — mematikan animasi window, fade, bayangan, dll.',
    cat: 'Visual',
    admin: false,
    reboot: false,
    writes: [
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', name: 'VisualFXSetting', type: 'DWORD', on: 2, off: 0 }
    ]
  },
  {
    id: 'transparency_off',
    name: 'Matikan Transparansi & Efek Akrilik',
    desc: 'Mematikan efek transparan pada taskbar, Start menu, dan jendela — mengurangi beban GPU.',
    cat: 'Visual',
    admin: false,
    reboot: false,
    writes: [
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', name: 'EnableTransparency', type: 'DWORD', on: 0, off: 1 }
    ]
  },
  {
    id: 'gamebar_off',
    name: 'Matikan Game Bar & Background Recording (DVR)',
    desc: 'Menonaktifkan Xbox Game Bar, perekaman latar, dan overlay gaming yang makan resource.',
    cat: 'Gaming & Background',
    admin: true,
    reboot: false,
    writes: [
      { hive: 'HKCU', key: 'System\\GameConfigStore', name: 'GameDVR_Enabled', type: 'DWORD', on: 0, off: 1 },
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', name: 'AppCaptureEnabled', type: 'DWORD', on: 0, off: 1 },
      { hive: 'HKLM', key: 'SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR', name: 'AllowGameDVR', type: 'DWORD', on: 0, off: 1 }
    ]
  },
  {
    id: 'bgapps_off',
    name: 'Blokir Aplikasi Background',
    desc: 'Mencegah aplikasi Store berjalan diam-diam di latar belakang (pengaturan "Let apps run in background").',
    cat: 'Gaming & Background',
    admin: false,
    reboot: false,
    writes: [
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', name: 'GlobalUserDisabled', type: 'DWORD', on: 1, off: 0 }
    ]
  },
  {
    id: 'tips_off',
    name: 'Matikan Tips, Saran & Iklan Windows',
    desc: 'Mematikan konten yang disarankan, tips, dan soft-landing di Start/Lock Screen.',
    cat: 'Gaming & Background',
    admin: false,
    reboot: false,
    writes: [
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SubscribedContent-338387Enabled', type: 'DWORD', on: 0, off: 1 },
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SystemPaneSuggestionsEnabled', type: 'DWORD', on: 0, off: 1 },
      { hive: 'HKCU', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SoftLandingEnabled', type: 'DWORD', on: 0, off: 1 }
    ]
  },
  {
    id: 'gpu_sched',
    name: 'GPU Hardware Scheduling',
    desc: 'Memindahkan sebagian antrian kerja GPU ke GPU itu sendiri — bisa menurunkan latency rendering. Perlu restart.',
    cat: 'Hardware',
    admin: true,
    reboot: true,
    writes: [
      { hive: 'HKLM', key: 'SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers', name: 'HwSchMode', type: 'DWORD', on: 2, off: 1 }
    ]
  },
  {
    id: 'fastboot_off',
    name: 'Matikan Fast Startup',
    desc: 'Mematikan Hibernate-boot hybrid shutdown — boot lebih "bersih" dan menghindari masalah driver state. Perlu restart.',
    cat: 'Hardware',
    admin: true,
    reboot: true,
    writes: [
      { hive: 'HKLM', key: 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power', name: 'HiberbootEnabled', type: 'DWORD', on: 0, off: 1 }
    ]
  },
  {
    id: 'memcompress_off',
    name: 'Nonaktifkan Memory Compression',
    desc: 'Mematikan kompresi memori Windows — bisa menambah RAM bebas tapi sedikit menambah CPU usage.',
    cat: 'Hardware',
    admin: true,
    reboot: false,
    ps: {
      read: '(Get-MMAgent).MemoryCompression',
      on: 'Disable-MMAgent -MemoryCompression',
      off: 'Enable-MMAgent -MemoryCompression',
      // state true (tweak aktif) = kompresi DIMATIKAN
      enabledWhen: 'False'
    }
  },
  {
    id: 'hiberfil_off',
    name: 'Hapus hiberfil.sys (Hibernasi & Fast Startup)',
    desc: 'Menghapus file hibernasi (ukuran ~40% RAM) — membebaskan disk besar. Mematikan Hibernate & Fast Startup.',
    cat: 'Hardware',
    admin: true,
    reboot: false,
    cmd: {
      on: 'powercfg /h off',
      off: 'powercfg /h on',
      exists: 'C:\\hiberfil.sys'
    }
  }
];

function tweakById(id) {
  return TWEAKS.find((t) => t.id === id) || null;
}

async function getTweaksState() {
  const admin = await isAdmin();
  const tweaks = [];

  // Kumpulkan semua key registry yang dibutuhkan dalam satu query PowerShell.
  const regWrites = [];
  TWEAKS.forEach((t) => (t.writes || []).forEach((w, wi) => regWrites.push({ tweakId: t.id, writeIdx: wi, ...w })));
  const regScript = regWrites.length ? `
    $out = @()
    ${regWrites.map((w, i) => `
    try {
      $v = (Get-ItemProperty -LiteralPath 'Registry::${w.hive}\\${w.key}' -Name '${w.name}' -ErrorAction Stop).'${w.name}'
      $out += [PSCustomObject]@{ i = ${i}; v = $v }
    } catch { $out += [PSCustomObject]@{ i = ${i}; v = $null } }`).join('\n')}
    $out | ConvertTo-Json -Compress
  ` : '$null';

  const { data: regVals } = await runPSJson(regScript, { timeout: 30000 });
  const regMap = {}; // "tweakId|writeIdx" -> nilai saat ini
  (Array.isArray(regVals) ? regVals : [regVals]).forEach((r) => {
    if (r && r.i != null) {
      const w = regWrites[r.i];
      if (w) regMap[`${w.tweakId}|${w.writeIdx}`] = r.v;
    }
  });

  let mma = null;
  try {
    const r = await runPS('(Get-MMAgent).MemoryCompression', { timeout: 15000 });
    mma = (r.stdout || '').trim();
  } catch {}

  const hiberExists = fs.existsSync('C:\\hiberfil.sys');

  for (const t of TWEAKS) {
    const item = { id: t.id, name: t.name, desc: t.desc, cat: t.cat, admin: t.admin, reboot: t.reboot, state: null };
    if (t.writes) {
      let onCount = 0, offCount = 0, known = 0;
      t.writes.forEach((w, wi) => {
        const cur = regMap[`${t.id}|${wi}`];
        if (cur == null) return;
        known++;
        if (Number(cur) === Number(w.on)) onCount++;
        else if (Number(cur) === Number(w.off)) offCount++;
      });
      if (!known) item.state = null;
      else if (onCount === t.writes.length) item.state = true;
      else if (offCount === t.writes.length) item.state = false;
      else item.state = 'custom';
    } else if (t.ps) {
      if (mma == null) item.state = null;
      else item.state = (mma === t.ps.enabledWhen);
    } else if (t.cmd && t.cmd.exists) {
      item.state = !hiberExists; // tweak aktif = hibernasi mati = file tidak ada
    }
    tweaks.push(item);
  }

  return { isAdmin: admin, tweaks };
}

async function backupKeys(writes, stamp) {
  const dir = path.join(BACKUP_DIR, `tweaks-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const seen = new Set();
  for (const w of writes) {
    const full = `${w.hive}\\${w.key}`;
    if (seen.has(full)) continue;
    seen.add(full);
    const fname = `${w.hive.replace('HK', '')}-${w.key.replace(/\\/g, '_')}.reg`;
    const fpath = path.join(dir, fname);
    const r = await runCmd('reg', ['export', full, fpath, '/y'], { timeout: 15000 });
    if (r.code === 0 && fs.existsSync(fpath)) files.push(fname);
  }
  return { dir, files };
}

async function applyTweak(id, enabled) {
  const t = tweakById(id);
  if (!t) return { ok: false, message: 'Tweak tidak dikenal.' };
  const admin = await isAdmin();
  if (t.admin && !admin) return { ok: false, message: `Tweak "${t.name}" memerlukan hak akses Administrator.` };

  progress.start(`Performance Tweaks: ${enabled ? 'aktifkan' : 'nonaktifkan'} ${t.name}`, 0);

  try {
    if (t.writes) {
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const bkp = await backupKeys(t.writes, stamp);
      const value = enabled ? 'on' : 'off';
      const script = `
        $errs = @()
        ${t.writes.map((w) => `
        try {
          $key = 'Registry::${w.hive}\\${w.key}'
          if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
          New-ItemProperty -LiteralPath $key -Name '${w.name}' -Value ${w[value]} -PropertyType ${w.type} -Force | Out-Null
        } catch { $errs += $_.Exception.Message }`).join('\n')}
        if ($errs.Count) { Write-Output ('ERR:' + ($errs -join ' | ')) } else { Write-Output 'OK' }
      `;
      const r = await runPS(script, { timeout: 30000 });
      if (!r.stdout.includes('OK')) {
        progress.finish();
        return { ok: false, message: (r.stdout.replace(/^ERR:/, '') || r.stderr || 'Gagal menulis registry.').slice(-300) };
      }
      recordHistory({ module: 'Performance Tweaks', action: `${enabled ? 'Aktifkan' : 'Nonaktifkan'}: ${t.name} (backup tweaks-${stamp})`, itemsCount: 1, status: 'OK' });
      progress.finish();
      return {
        ok: true,
        rebootRequired: Boolean(t.reboot),
        message: `"${t.name}" berhasil ${enabled ? 'diaktifkan' : 'dikembalikan'}. Cadangan registry tersimpan di tweaks-${stamp}.${t.reboot ? ' Restart PC diperlukan.' : ''}`
      };
    }

    if (t.ps) {
      const cmd = enabled ? t.ps.on : t.ps.off;
      const r = await runPS(cmd, { timeout: 30000 });
      if (r.code !== 0 && !r.stdout) {
        progress.finish();
        return { ok: false, message: (r.stderr || 'Perintah gagal.').slice(-300) };
      }
      recordHistory({ module: 'Performance Tweaks', action: `${enabled ? 'Aktifkan' : 'Nonaktifkan'}: ${t.name}`, itemsCount: 1, status: 'OK' });
      progress.finish();
      return { ok: true, rebootRequired: false, message: `"${t.name}" berhasil diubah.` };
    }

    if (t.cmd) {
      const cmd = enabled ? t.cmd.on : t.cmd.off;
      const r = await runCmd('cmd', ['/c', cmd], { timeout: 30000 });
      if (r.code !== 0) {
        progress.finish();
        return { ok: false, message: (r.stderr || r.stdout || 'Perintah gagal.').slice(-300) };
      }
      recordHistory({ module: 'Performance Tweaks', action: `${enabled ? 'Aktifkan' : 'Nonaktifkan'}: ${t.name}`, itemsCount: 1, status: 'OK' });
      progress.finish();
      return { ok: true, rebootRequired: false, message: `"${t.name}" berhasil diubah.` };
    }

    progress.finish();
    return { ok: false, message: 'Tipe tweak tidak dikenal.' };
  } catch (e) {
    progress.finish();
    return { ok: false, message: e.message };
  }
}

module.exports = { getTweaksState, applyTweak, TWEAKS };
