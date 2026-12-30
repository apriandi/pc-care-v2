const { spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const os = require('os');
// Mode desktop (Electron): simpan data di %APPDATA%\PC-Care-v2\data agar
// tidak ditulis ke folder instalasi (Program Files) yang butuh admin.
const DATA_DIR = process.env.ELECTRON_MODE === '1'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'PC-Care-v2', 'data')
  : path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
for (const d of [DATA_DIR, BACKUP_DIR]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

function runPS(script, { timeout = 60000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const preamble = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "$OutputEncoding = [System.Text.Encoding]::UTF8",
      "$ProgressPreference = 'SilentlyContinue'"
    ].join('; ');
    const full = `${preamble}; ${script}`;
    const encoded = Buffer.from(full, 'utf16le').toString('base64');

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, env: { ...process.env, ...env } }
    );

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Timeout PowerShell (${Math.round(timeout / 1000)} detik)`));
      }
    }, timeout);

    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

async function runPSJson(script, opts = {}) {
  const { stdout, stderr, code } = await runPS(script, opts);
  if (!stdout) return { data: [], stderr, code };
  try {
    const parsed = JSON.parse(stdout);
    return { data: Array.isArray(parsed) ? parsed : [parsed], stderr, code };
  } catch (e) {
    return { data: [], stderr: stderr || stdout.slice(0, 300), code, parseError: e.message };
  }
}

function runCmd(exe, args = [], { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(exe, args, { windowsHide: true, shell: false });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ code: -1, stdout, stderr: `Timeout menjalankan ${exe}` });
      }
    }, timeout);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }
    });
  });
}

let cachedAdmin = null;
async function isAdmin(force = false) {
  if (cachedAdmin !== null && !force) return cachedAdmin;
  const res = await runPS(
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
  );
  cachedAdmin = res.stdout.toLowerCase() === 'true';
  return cachedAdmin;
}

function isProtectedRoot(targetPath) {
  const norm = path.resolve(String(targetPath || '')).toLowerCase().replace(/[\\/]+$/, '');
  const roots = [
    '', 'c:', 'd:', 'e:', 'f:',
    'c:\\windows', 'c:\\windows\\system32', 'c:\\windows\\syswow64',
    'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata',
    'c:\\users', 'c:\\system volume information', 'c:\\$recycle.bin'
  ];
  if (roots.includes(norm)) return true;
  if (/^[a-z]:$/.test(norm)) return true;
  return false;
}

async function moveToRecycleBin(targetPath) {
  if (!targetPath || isProtectedRoot(targetPath)) {
    return { ok: false, error: 'Path sistem dilindungi dan tidak boleh dihapus.' };
  }
  const res = await runPS(`
    $p = $env:TARGET_PATH
    if (-not (Test-Path -LiteralPath $p)) { Write-Output 'MISSING'; exit 0 }
    Add-Type -AssemblyName Microsoft.VisualBasic
    try {
      if (Test-Path -LiteralPath $p -PathType Container) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
      } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
      }
      Write-Output 'OK'
    } catch {
      Write-Output ("ERR:" + $_.Exception.Message)
    }
  `, { env: { TARGET_PATH: targetPath }, timeout: 25000 });
  if (res.stdout === 'OK') return { ok: true };
  if (res.stdout === 'MISSING') return { ok: false, error: 'File tidak ditemukan' };
  return { ok: false, error: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal memindahkan ke Recycle Bin' };
}

async function secureDeleteFile(filePath, passes = 1) {
  const resolved = path.resolve(String(filePath || ''));
  const low = resolved.toLowerCase();
  if (low.startsWith('c:\\windows\\') && !low.includes('\\temp\\') && !low.includes('\\prefetch\\') && !low.includes('\\wer\\')) {
    return { ok: false, error: 'Secure delete ditolak pada folder inti Windows.' };
  }
  if (isProtectedRoot(resolved)) return { ok: false, error: 'Path root dilindungi.' };

  let st;
  try {
    st = await fsp.lstat(resolved);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, error: 'Target bukan file reguler.' };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }

  const maxPasses = Math.min(7, Math.max(1, Number(passes) || 1));
  const chunkSize = 1024 * 1024;
  if (st.size > 0 && st.size <= 512 * 1024 * 1024) {
    let fh;
    try {
      fh = await fsp.open(resolved, 'r+');
      for (let p = 0; p < maxPasses; p++) {
        let pos = 0;
        const fillType = p % 3; // 0: zero, 1: 0xFF, 2: random
        while (pos < st.size) {
          const len = Math.min(chunkSize, st.size - pos);
          let buf;
          if (fillType === 0) buf = Buffer.alloc(len, 0x00);
          else if (fillType === 1) buf = Buffer.alloc(len, 0xff);
          else buf = crypto.randomBytes(len);
          await fh.write(buf, 0, len, pos);
          pos += len;
        }
        await fh.sync();
      }
    } catch (e) {
      // Fallback unlink tetap dicoba jika overwrite gagal karena atribut read-only/lock
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  try {
    await fsp.unlink(resolved);
    return { ok: true, sizeBytes: st.size };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function createRestorePoint(description = 'PC Care Backup') {
  const admin = await isAdmin();
  if (!admin) {
    return { ok: false, message: 'Membuat System Restore Point memerlukan hak akses Administrator (jalankan lewat run-admin.bat).' };
  }
  const res = await runPS(`
    $ErrorActionPreference = 'Stop'
    try {
      Enable-ComputerRestore -Drive 'C:\\' -ErrorAction SilentlyContinue
      Checkpoint-Computer -Description $env:RP_DESC -RestorePointType 'MODIFY_SETTINGS'
      Write-Output 'OK'
    } catch {
      Write-Output ('ERR:' + $_.Exception.Message)
    }
  `, { env: { RP_DESC: description }, timeout: 120000 });

  if (res.stdout.includes('OK')) {
    return { ok: true, message: `Restore Point "${description}" berhasil dibuat.` };
  }
  return {
    ok: false,
    message: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal membuat Restore Point. Pastikan System Protection aktif dan belum ada restore point baru dalam 24 jam terakhir.'
  };
}

function openInExplorer(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return { ok: false, message: 'Path tidak ditemukan.' };
  }
  const resolved = path.resolve(targetPath);
  const stat = fs.lstatSync(resolved);
  const args = stat.isDirectory() ? [resolved] : [`/select,${resolved}`];
  spawn('explorer.exe', args, { detached: true, stdio: 'ignore' }).unref();
  return { ok: true };
}

module.exports = {
  DATA_DIR,
  BACKUP_DIR,
  runPS,
  runPSJson,
  runCmd,
  isAdmin,
  isProtectedRoot,
  moveToRecycleBin,
  secureDeleteFile,
  createRestorePoint,
  openInExplorer
};
