const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { runPSJson, secureDeleteFile, isProtectedRoot } = require('./ps');
const { recordHistory } = require('./settings');
const progress = require('./progress');

let wipeJob = {
  running: false,
  cancel: false,
  drive: '',
  progress: 0,
  writtenMB: 0,
  targetMB: 0,
  pass: 0,
  totalPasses: 1,
  status: 'idle',
  message: ''
};

async function listWipeDrives() {
  const { data: drives } = await runPSJson(`
    Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
      $letter = $_.DeviceID.TrimEnd(':')
      $media = 'Unknown'
      try {
        $part = Get-Partition -DriveLetter $letter -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($part) {
          $disk = Get-Disk -Number $part.DiskNumber -ErrorAction SilentlyContinue
          if ($disk) {
            $pd = Get-PhysicalDisk | Where-Object { $_.DeviceId -eq [string]$disk.Number } | Select-Object -First 1
            if ($pd -and $pd.MediaType) { $media = [string]$pd.MediaType }
          }
        }
      } catch {}
      [PSCustomObject]@{
        drive = $_.DeviceID
        label = [string]$_.VolumeName
        fs = [string]$_.FileSystem
        totalGB = [math]::Round($_.Size / 1GB, 1)
        freeGB = [math]::Round($_.FreeSpace / 1GB, 1)
        freeBytes = [int64]$_.FreeSpace
        mediaType = $media
      }
    } | ConvertTo-Json -Compress
  `, { timeout: 25000 });
  return drives;
}

function getWipeStatus() {
  return { ...wipeJob };
}

function cancelWipe() {
  if (wipeJob.running) {
    wipeJob.cancel = true;
    wipeJob.message = 'Membatalkan proses & membersihkan file sementara...';
  }
  return getWipeStatus();
}

async function runFreeSpaceWipe({ drive, limitMB = 1024, passes = 1 }) {
  const cleanDrive = String(drive || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  if (!cleanDrive) throw new Error('Drive tidak valid.');
  const root = `${cleanDrive}:\\`;
  if (!fs.existsSync(root)) throw new Error(`Drive ${root} tidak ditemukan.`);

  const drives = await listWipeDrives();
  const info = drives.find((d) => d.drive.toUpperCase().startsWith(cleanDrive));
  const freeBytes = info ? info.freeBytes : 0;
  const safetyReserveBytes = cleanDrive === 'C' ? 2 * 1024 ** 3 : 512 * 1024 ** 2;
  const maxSafeMB = Math.max(0, Math.floor((freeBytes - safetyReserveBytes) / (1024 * 1024)));
  const targetMB = Math.min(maxSafeMB, Math.max(64, Math.min(20480, Number(limitMB) || 1024)));
  if (targetMB < 64) {
    throw new Error(`Ruang kosong di ${root} terlalu kecil untuk wipe aman (disisakan cadangan keamanan).`);
  }

  const totalPasses = [1, 3].includes(Number(passes)) ? Number(passes) : 1;
  const tempDir = path.join(root, `__pccare_wipe_${Date.now()}__`);

  wipeJob = {
    running: true,
    cancel: false,
    drive: `${cleanDrive}:`,
    progress: 0,
    writtenMB: 0,
    targetMB,
    pass: 1,
    totalPasses,
    status: 'running',
    message: `Menyiapkan ruang kosong aman di ${cleanDrive}: (${targetMB} MB × ${totalPasses} pass)...`
  };

  // Jalankan async agar endpoint tidak timeout
  (async () => {
    const chunkSize = 4 * 1024 * 1024;
    const filePath = path.join(tempDir, 'wipe_block.tmp');
    try {
      fs.mkdirSync(tempDir, { recursive: true });
      const totalWorkMB = targetMB * totalPasses;
      let doneMB = 0;

      for (let p = 1; p <= totalPasses; p++) {
        if (wipeJob.cancel) break;
        wipeJob.pass = p;
        wipeJob.message = `Pass ${p}/${totalPasses}: menimpa ruang kosong ${cleanDrive}:...`;
        const fh = await fsp.open(filePath, 'w');
        let written = 0;
        const fillZero = Buffer.alloc(chunkSize, 0x00);
        const fillFF = Buffer.alloc(chunkSize, 0xff);
        try {
          while (written < targetMB) {
            if (wipeJob.cancel) break;
            const toWriteMB = Math.min(4, targetMB - written);
            const len = toWriteMB * 1024 * 1024;
            let buf;
            if (p === 1) buf = fillZero.subarray(0, len);
            else if (p === 2) buf = fillFF.subarray(0, len);
            else buf = crypto.randomBytes(len);
            await fh.write(buf);
            written += toWriteMB;
            doneMB += toWriteMB;
            wipeJob.writtenMB = written;
            wipeJob.progress = Math.min(100, Math.round((doneMB / totalWorkMB) * 100));
          }
          await fh.sync();
        } finally {
          await fh.close().catch(() => {});
        }
      }
      wipeJob.status = wipeJob.cancel ? 'cancelled' : 'done';
      wipeJob.message = wipeJob.cancel
        ? 'Proses dibatalkan & file sementara telah dibersihkan.'
        : `Selesai! ${targetMB} MB ruang kosong di ${cleanDrive}: ditimpa (${totalPasses} pass) dan dibersihkan kembali.`;
      if (!wipeJob.cancel) {
        recordHistory({ module: 'Drive Wiper', action: `Free Space Wipe ${cleanDrive}: (${targetMB} MB, ${totalPasses} pass)`, itemsCount: 1, status: 'OK' });
      }
    } catch (e) {
      wipeJob.status = 'error';
      wipeJob.message = `Error wipe: ${e.message}`;
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
      wipeJob.running = false;
    }
  })();

  return getWipeStatus();
}

async function shredFiles(paths = [], passes = 3) {
  const uniq = paths.map((p) => String(p || '').trim()).filter(Boolean);
  progress.start(`File Shredder: menghancurkan ${uniq.length} file (${passes} pass)`, uniq.length);
  let shredded = 0, failed = 0, freedBytes = 0, si = 0;
  const errors = [];
  for (const p of uniq) {
    si++;
    progress.tick(si, uniq.length, undefined, path.basename(p));
    const clean = String(p || '').trim();
    if (!clean || isProtectedRoot(clean)) { failed++; errors.push(`Ditolak: ${clean}`); continue; }
    const r = await secureDeleteFile(clean, passes);
    if (r.ok) { shredded++; freedBytes += r.sizeBytes || 0; }
    else { failed++; errors.push(`${path.basename(clean)}: ${r.error}`); }
  }
  progress.finish();
  recordHistory({ module: 'File Shredder', action: `Menghancurkan permanen ${shredded} file (${passes} pass)`, freedBytes, itemsCount: shredded, status: failed ? 'Sebagian' : 'OK' });
  return { shredded, failed, freedBytes, errors };
}

module.exports = { listWipeDrives, getWipeStatus, cancelWipe, runFreeSpaceWipe, shredFiles };
