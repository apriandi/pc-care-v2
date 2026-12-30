const fs = require('fs');
const path = require('path');
const os = require('os');
const { runPS, runPSJson, runCmd, isAdmin } = require('./ps');
const { getSettings, saveSettings, recordHistory } = require('./settings');
const progress = require('./progress');

function parseWingetTable(text) {
  const clean = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = clean.split(/\r?\n/).map((l) => l.trimEnd());
  const sepIdx = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  if (sepIdx <= 0) return [];
  const headerLine = lines[sepIdx - 1];
  const colStarts = [];
  const cols = ['Name', 'Id', 'Version', 'Available', 'Source'];
  for (const c of cols) {
    const idx = headerLine.indexOf(c);
    if (idx !== -1) colStarts.push({ key: c.toLowerCase(), idx });
  }
  colStarts.sort((a, b) => a.idx - b.idx);
  if (colStarts.length < 3) return [];

  const items = [];
  for (let i = sepIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /upgrades? available/i.test(line) || /package\(s\) have pins/i.test(line)) break;
    const row = {};
    for (let c = 0; c < colStarts.length; c++) {
      const start = colStarts[c].idx;
      const end = c + 1 < colStarts.length ? colStarts[c + 1].idx : line.length;
      row[colStarts[c].key] = line.slice(start, end).trim();
    }
    if (row.id && row.name) items.push(row);
  }
  return items;
}

async function scanSoftwareUpdates() {
  const check = await runCmd('where', ['winget'], { timeout: 10000 });
  if (check.code !== 0) {
    return {
      wingetAvailable: false,
      items: [],
      ignored: [],
      message: 'winget (App Installer) tidak ditemukan. Pasang "App Installer" dari Microsoft Store.'
    };
  }
  progress.start('Software Updater: memindai pembaruan winget', 0);
  const r = await runCmd('winget', ['upgrade', '--include-unknown', '--accept-source-agreements'], { timeout: 90000 });
  const rawItems = parseWingetTable(r.stdout || '');
  const settings = getSettings();
  const skipSet = new Set(settings.ignoredSoftwareIds || []);
  const items = rawItems.map((it) => ({ ...it, ignored: skipSet.has(it.id) }));
  progress.finish();
  return {
    wingetAvailable: true,
    items,
    activeCount: items.filter((x) => !x.ignored).length,
    ignoredCount: items.filter((x) => x.ignored).length,
    message: items.length ? `${items.length} pembaruan aplikasi tersedia.` : 'Semua aplikasi terpantau up-to-date.'
  };
}

function setSoftwareIgnored(id, ignore) {
  const settings = getSettings();
  const set = new Set(settings.ignoredSoftwareIds || []);
  if (ignore) set.add(String(id)); else set.delete(String(id));
  saveSettings({ ignoredSoftwareIds: [...set] });
  return { ok: true, ignoredSoftwareIds: [...set] };
}

async function upgradeSoftware(ids = []) {
  const logs = [];
  let succeeded = 0, failed = 0;
  const validIds = ids.filter((id) => /^[A-Za-z0-9._-]+$/.test(String(id)));
  progress.start(`Software Updater: mengupgrade ${validIds.length} aplikasi`, validIds.length);
  let ui = 0;
  for (const id of ids) {
    if (!/^[A-Za-z0-9._-]+$/.test(String(id))) continue;
    ui++;
    progress.tick(ui, validIds.length, undefined, String(id));
    const r = await runCmd(
      'winget',
      ['upgrade', '--id', id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'],
      { timeout: 180000 }
    );
    const ok = r.code === 0;
    if (ok) succeeded++; else failed++;
    logs.push({ id, ok, output: (r.stdout + '\n' + r.stderr).trim().slice(-600) });
  }
  recordHistory({ module: 'Software Updater', action: `Update ${succeeded} aplikasi (${failed} gagal)`, itemsCount: succeeded, status: failed ? 'Sebagian' : 'OK' });
  progress.finish();
  return { succeeded, failed, logs };
}

async function fixProblemDevice(instanceId, action) {
  const admin = await isAdmin();
  const id = String(instanceId || '');
  if (!['enable', 'disable', 'rescan'].includes(action)) return { ok: false, message: 'Aksi tidak dikenal.' };
  if (action !== 'rescan' && (!id || id.length > 300 || /[;'"`$]/.test(id))) return { ok: false, message: 'Instance ID tidak valid.' };
  if (!admin) return { ok: false, message: 'Aksi ini memerlukan hak akses Administrator.' };

  if (action === 'rescan') {
    progress.start('Driver Updater: memindai ulang perangkat keras', 0);
    const r = await runCmd('pnputil', ['/scan-devices'], { timeout: 120000 });
    progress.finish();
    return { ok: r.code === 0, message: r.code === 0 ? 'Windows selesai memindai ulang perangkat keras.' : (r.stderr || r.stdout || 'Scan perangkat gagal.').slice(-300) };
  }

  const psAction = action === 'enable' ? 'Enable-PnpDevice' : 'Disable-PnpDevice';
  progress.start(`Driver Updater: ${action === 'enable' ? 'mengaktifkan' : 'menonaktifkan'} perangkat`, 0);
  const r = await runPS(`
    try {
      ${psAction} -InstanceId $env:DEV_ID -Confirm:$false -ErrorAction Stop
      Write-Output 'OK'
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { DEV_ID: id }, timeout: 60000 });
  progress.finish();
  if (r.stdout.includes('OK')) {
    const label = action === 'enable' ? 'diaktifkan' : 'dinonaktifkan';
    recordHistory({ module: 'Driver Updater', action: `Perangkat ${label}: ${id.slice(0, 60)}`, itemsCount: 1, status: 'OK' });
    return { ok: true, message: `Perangkat berhasil ${label}.` };
  }
  return { ok: false, message: (r.stdout.replace(/^ERR:/, '') || r.stderr || 'Aksi gagal.').slice(-300) };
}

function listDriverBackups() {
  const docs = path.join(os.homedir(), 'Documents');
  if (!fs.existsSync(docs)) return [];
  const items = [];
  try {
    for (const ent of fs.readdirSync(docs, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name.startsWith('PC-Care-Driver-Backup-')) {
        const full = path.join(docs, ent.name);
        let infCount = 0;
        const st = fs.statSync(full);
        const walk = (d, depth = 0) => {
          if (depth > 2) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
            else if (/\.inf$/i.test(e.name)) infCount++;
          }
        };
        try { walk(full); } catch {}
        items.push({ name: ent.name, path: full, infCount, createdAt: st.mtime.toISOString() });
      }
    }
  } catch {}
  return items.sort((a, b) => b.name.localeCompare(a.name));
}

async function getDriverInventory() {
  const admin = await isAdmin();
  const settings = getSettings();
  const skipSet = new Set(settings.ignoredDriverIds || []);
  progress.start('Driver Updater: membaca inventaris driver & perangkat bermasalah', 0);

  const { data: drivers } = await runPSJson(`
    Get-CimInstance Win32_PnPSignedDriver |
    Where-Object { $_.DeviceName -and $_.DriverVersion } |
    Select-Object @{n='name';e={$_.DeviceName}},
                  @{n='provider';e={$_.DriverProviderName}},
                  @{n='class';e={$_.DeviceClass}},
                  @{n='version';e={$_.DriverVersion}},
                  @{n='date';e={if ($_.DriverDate) { ([datetime]$_.DriverDate).ToString('yyyy-MM-dd') } else { '' }}},
                  @{n='deviceId';e={$_.DeviceID}},
                  @{n='inf';e={$_.InfName}} |
    Sort-Object class, name | ConvertTo-Json -Compress
  `, { timeout: 30000 });

  progress.update({ label: 'Driver Updater: memeriksa perangkat non-OK', current: '' });
  const { data: problemDevices } = await runPSJson(`
    Get-PnpDevice | Where-Object { $_.Status -ne 'OK' -and $_.Status -ne 'Unknown' } |
    ForEach-Object {
      $code = $null
      try { $code = ($_ | Get-PnpDeviceProperty -KeyName 'DEVPKEY_Device_ProblemCode' -ErrorAction Stop).Data } catch {}
      [PSCustomObject]@{
        name = $_.FriendlyName
        class = $_.Class
        status = $_.Status
        instanceId = $_.InstanceId
        problemCode = $code
      }
    } |
    Sort-Object status, name | ConvertTo-Json -Compress
  `, { timeout: 20000 });

  progress.finish();
  return {
    isAdmin: admin,
    drivers: drivers.slice(0, 250).map((d) => ({ ...d, ignored: skipSet.has(d.name) })),
    totalDrivers: drivers.length,
    problemDevices,
    backups: listDriverBackups()
  };
}

function setDriverIgnored(name, ignore) {
  const settings = getSettings();
  const set = new Set(settings.ignoredDriverIds || []);
  if (ignore) set.add(String(name)); else set.delete(String(name));
  saveSettings({ ignoredDriverIds: [...set] });
  return { ok: true, ignoredDriverIds: [...set] };
}

async function scanWindowsUpdateDrivers() {
  const settings = getSettings();
  const skipSet = new Set(settings.ignoredDriverIds || []);
  progress.start('Driver Updater: mencari update driver di Windows Update', 0);
  const res = await runPSJson(`
    $session = New-Object -ComObject Microsoft.Update.Session
    $searcher = $session.CreateUpdateSearcher()
    $result = $searcher.Search("IsInstalled=0 and Type='Driver'")
    $list = New-Object System.Collections.Generic.List[object]
    foreach ($u in $result.Updates) {
      $list.Add([PSCustomObject]@{
        id = $u.Identity.UpdateID
        title = $u.Title
        driverModel = $u.DriverModel
        driverVerDate = if ($u.DriverVerDate) { ([datetime]$u.DriverVerDate).ToString('yyyy-MM-dd') } else { '' }
        isMandatory = [bool]$u.IsMandatory
      })
    }
    $list | ConvertTo-Json -Compress
  `, { timeout: 90000 });

  const updates = res.data.map((u) => ({ ...u, ignored: skipSet.has(u.title) }));
  progress.finish();
  return { ok: !res.parseError, updates, message: res.stderr || (updates.length ? `${updates.length} update driver resmi ditemukan.` : 'Tidak ada update driver tertunda di Windows Update.') };
}

async function installWindowsUpdateDrivers(updateIds = []) {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Memasang update driver memerlukan hak akses Administrator.' };
  const filterJson = JSON.stringify(updateIds);
  progress.start(`Driver Updater: mengunduh & memasang ${updateIds.length} update driver`, 0);
  const res = await runPS(`
    try {
      $wanted = ConvertFrom-Json $env:WANTED_IDS
      $session = New-Object -ComObject Microsoft.Update.Session
      $searcher = $session.CreateUpdateSearcher()
      $search = $searcher.Search("IsInstalled=0 and Type='Driver'")
      $toInstall = New-Object -ComObject Microsoft.Update.UpdateColl
      foreach ($u in $search.Updates) {
        if ($wanted -contains $u.Identity.UpdateID) {
          if (-not $u.EulaAccepted) { $u.AcceptEula() }
          $toInstall.Add($u) | Out-Null
        }
      }
      if ($toInstall.Count -eq 0) { Write-Output 'NONE'; exit 0 }
      $dl = $session.CreateUpdateDownloader()
      $dl.Updates = $toInstall
      $dl.Download() | Out-Null
      $inst = $session.CreateUpdateInstaller()
      $inst.Updates = $toInstall
      $res = $inst.Install()
      Write-Output ("OK:" + $res.ResultCode + "|REBOOT:" + $res.RebootRequired)
    } catch { Write-Output ('ERR:' + $_.Exception.Message) }
  `, { env: { WANTED_IDS: filterJson }, timeout: 240000 });

  if (res.stdout.includes('OK:')) {
    const reboot = res.stdout.includes('REBOOT:True');
    recordHistory({ module: 'Driver Updater', action: `Install ${updateIds.length} update driver (WU)`, itemsCount: updateIds.length, status: 'OK' });
    progress.finish();
    return { ok: true, rebootRequired: reboot, message: reboot ? 'Driver berhasil dipasang. Restart PC diperlukan.' : 'Driver berhasil dipasang dari Windows Update.' };
  }
  if (res.stdout.includes('NONE')) { progress.finish(); return { ok: false, message: 'Update driver tidak lagi tersedia atau sudah terpasang.' }; }
  progress.finish();
  return { ok: false, message: res.stdout.replace(/^ERR:/, '') || res.stderr || 'Gagal memasang update driver.' };
}

async function backupDrivers() {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Backup driver (pnputil) memerlukan hak akses Administrator.' };
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const dest = path.join(os.homedir(), 'Documents', `PC-Care-Driver-Backup-${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  progress.start('Driver Updater: mengekspor semua driver (pnputil)', 0);
  const r = await runCmd('pnputil', ['/export-driver', '*', dest], { timeout: 180000 });
  if (r.code === 0) {
    recordHistory({ module: 'Driver Updater', action: `Backup driver ke ${path.basename(dest)}`, itemsCount: 1, status: 'OK' });
    progress.finish();
    return { ok: true, path: dest, message: `Semua driver pihak ketiga berhasil dicadangkan ke: ${dest}` };
  }
  progress.finish();
  return { ok: false, path: dest, message: r.stderr || r.stdout || 'Sebagian atau seluruh driver gagal diekspor.' };
}

async function restoreDrivers(backupName) {
  const admin = await isAdmin();
  if (!admin) return { ok: false, message: 'Restore driver memerlukan hak akses Administrator.' };
  if (!/^PC-Care-Driver-Backup-[\d-]+$/.test(String(backupName || ''))) {
    return { ok: false, message: 'Nama folder backup driver tidak valid.' };
  }
  const dest = path.join(os.homedir(), 'Documents', backupName);
  if (!fs.existsSync(dest)) return { ok: false, message: 'Folder backup tidak ditemukan.' };
  progress.start(`Driver Updater: memulihkan driver dari ${backupName}`, 0);
  const r = await runCmd('pnputil', ['/add-driver', path.join(dest, '*.inf'), '/subdirs', '/install'], { timeout: 240000 });
  recordHistory({ module: 'Driver Updater', action: `Restore driver dari ${backupName}`, itemsCount: 1, status: r.code === 0 ? 'OK' : 'Sebagian' });
  progress.finish();
  return {
    ok: r.code === 0,
    message: r.code === 0 ? 'Proses restore driver selesai. Restart PC jika diminta Windows.' : `Restore selesai dengan catatan: ${(r.stdout || r.stderr).slice(-300)}`
  };
}

module.exports = {
  scanSoftwareUpdates,
  setSoftwareIgnored,
  upgradeSoftware,
  fixProblemDevice,
  getDriverInventory,
  setDriverIgnored,
  scanWindowsUpdateDrivers,
  installWindowsUpdateDrivers,
  backupDrivers,
  restoreDrivers
};
