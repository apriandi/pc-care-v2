const { spawn } = require('child_process');
const { runPS, runPSJson, runCmd, isAdmin, createRestorePoint } = require('./ps');
const { recordHistory } = require('./settings');

async function listRestorePoints() {
  const admin = await isAdmin();
  if (!admin) {
    return { isAdmin: false, points: [], message: 'Membaca daftar Restore Point memerlukan hak akses Administrator.' };
  }
  const { data } = await runPSJson(`
    Get-ComputerRestorePoint -ErrorAction SilentlyContinue |
    Select-Object @{n='seq';e={$_.SequenceNumber}},
                  @{n='description';e={$_.Description}},
                  @{n='type';e={[string]$_.RestorePointType}},
                  @{n='created';e={
                    try { [System.Management.ManagementDateTimeConverter]::ToDateTime($_.CreationTime).ToString('yyyy-MM-dd HH:mm') }
                    catch { [string]$_.CreationTime }
                  }} |
    Sort-Object seq -Descending | ConvertTo-Json -Compress
  `, { timeout: 25000 });
  return { isAdmin: true, points: data, message: data.length ? `${data.length} Restore Point ditemukan.` : 'Belum ada Restore Point tersimpan atau System Protection nonaktif.' };
}

function openSystemRestoreUI() {
  try {
    spawn('rstrui.exe', [], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, message: 'Jendela System Restore Windows (rstrui.exe) telah dibuka.' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

async function listRecycleBinItems() {
  const { data } = await runPSJson(`
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.Namespace(0xA)
    $list = New-Object System.Collections.Generic.List[object]
    $idx = 0
    foreach ($it in $bin.Items()) {
      $list.Add([PSCustomObject]@{
        index = $idx
        name = $it.Name
        originalLocation = $bin.GetDetailsOf($it, 1)
        deletedDate = $bin.GetDetailsOf($it, 2)
        size = $bin.GetDetailsOf($it, 3)
        type = $bin.GetDetailsOf($it, 4)
        binPath = $it.Path
      })
      $idx++
      if ($idx -ge 250) { break }
    }
    $list | ConvertTo-Json -Compress
  `, { timeout: 25000 });
  return { items: data };
}

async function restoreRecycleBinItems(binPaths = []) {
  const filterJson = JSON.stringify(binPaths);
  const res = await runPS(`
    $targets = ConvertFrom-Json $env:BIN_PATHS
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.Namespace(0xA)
    $restored = 0
    foreach ($it in @($bin.Items())) {
      if ($targets -contains $it.Path) {
        $verb = $it.Verbs() | Where-Object { $_.Name -match 'R&estore|Restore|Pulihkan|Kembalikan' } | Select-Object -First 1
        if ($verb) {
          $verb.DoIt()
          $restored++
        }
      }
    }
    Write-Output ("RESTORED:" + $restored)
  `, { env: { BIN_PATHS: filterJson }, timeout: 40000 });
  const m = res.stdout.match(/RESTORED:(\d+)/);
  const restored = m ? Number(m[1]) : 0;
  recordHistory({ module: 'File Recovery', action: `Pulihkan ${restored} file dari Recycle Bin`, itemsCount: restored, status: 'OK' });
  return { ok: restored > 0, restored, message: restored ? `${restored} item dipulihkan ke lokasi aslinya.` : 'Item tidak ditemukan atau tidak memiliki aksi Restore.' };
}

async function listShadowCopies() {
  const admin = await isAdmin();
  if (!admin) return { isAdmin: false, raw: '', message: 'Memeriksa Volume Shadow Copies memerlukan hak akses Administrator.' };
  const r = await runCmd('vssadmin', ['list', 'shadows'], { timeout: 20000 });
  return { isAdmin: true, raw: (r.stdout || r.stderr || '').trim().slice(0, 6000) };
}

async function checkWinFR() {
  const r = await runCmd('where', ['winfr'], { timeout: 10000 });
  return { installed: r.code === 0, path: (r.stdout || '').trim().split(/\r?\n/)[0] || '' };
}

module.exports = {
  listRestorePoints,
  createRestorePoint,
  openSystemRestoreUI,
  listRecycleBinItems,
  restoreRecycleBinItems,
  listShadowCopies,
  checkWinFR
};
