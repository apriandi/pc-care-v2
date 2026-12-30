const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BACKUP_DIR, runPS, runPSJson, runCmd, isAdmin } = require('./ps');
const { recordHistory } = require('./settings');
const progress = require('./progress');

let lastIssues = new Map();

function makeId(s) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
}

function toRegExePath(psPath) {
  return String(psPath || '')
    .replace(/^HKCU:\\/i, 'HKCU\\')
    .replace(/^HKLM:\\/i, 'HKLM\\')
    .replace(/^HKCR:\\/i, 'HKCR\\')
    .replace(/^Microsoft\.PowerShell\.Core\\Registry::HKEY_CURRENT_USER\\/i, 'HKCU\\')
    .replace(/^Microsoft\.PowerShell\.Core\\Registry::HKEY_LOCAL_MACHINE\\/i, 'HKLM\\');
}

async function scanRegistry() {
  const admin = await isAdmin();
  progress.start('Registry Cleaner: memeriksa entri yatim & referensi rusak', 0);
  const { data: issues } = await runPSJson(`
    $out = New-Object System.Collections.Generic.List[object]

    function Extract-Exe([string]$raw) {
      if ([string]::IsNullOrWhiteSpace($raw)) { return '' }
      $s = [Environment]::ExpandEnvironmentVariables($raw.Trim())
      if ($s.StartsWith('"')) {
        $m = [regex]::Match($s, '^"([^"]+)"')
        if ($m.Success) { return $m.Groups[1].Value }
      }
      $m2 = [regex]::Match($s, '^([^\\s]+\\.(exe|dll|ico|bat|cmd))', 'IgnoreCase')
      if ($m2.Success) { return $m2.Groups[1].Value }
      $idx = $s.IndexOf(',')
      if ($idx -gt 0) { $s = $s.Substring(0, $idx).Trim() }
      return $s
    }

    # 1. Shared DLLs hilang
    $sdPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs'
    if (Test-Path $sdPath) {
      $props = Get-ItemProperty $sdPath -ErrorAction SilentlyContinue
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*') { continue }
        if ($p.Name -match '^[A-Za-z]:\\' -and -not (Test-Path -LiteralPath $p.Name)) {
          $out.Add([PSCustomObject]@{
            category = 'Shared DLL Hilang'
            risk = 'Rendah'
            scope = 'HKLM'
            keyPath = $sdPath
            valueName = $p.Name
            actionType = 'remove_value'
            detail = "File referensi tidak ditemukan: $($p.Name)"
          })
        }
      }
    }

    # 2. Startup Run yatim (exe hilang)
    $runs = @(
      @{ p='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; sc='HKCU' },
      @{ p='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; sc='HKLM' }
    )
    foreach ($r in $runs) {
      if (-not (Test-Path $r.p)) { continue }
      $props = Get-ItemProperty $r.p -ErrorAction SilentlyContinue
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*') { continue }
        $exe = Extract-Exe ([string]$p.Value)
        if ($exe -match '^[A-Za-z]:\\' -and -not (Test-Path -LiteralPath $exe)) {
          $out.Add([PSCustomObject]@{
            category = 'Startup Run Yatim'
            risk = 'Rendah'
            scope = $r.sc
            keyPath = $r.p
            valueName = $p.Name
            actionType = 'remove_value'
            detail = "Target startup tidak ditemukan: $exe"
          })
        }
      }
    }

    # 3. MUI Cache yatim (HKCU)
    $mui = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache'
    if (Test-Path $mui) {
      $props = Get-ItemProperty $mui -ErrorAction SilentlyContinue
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*' -or $p.Name -eq 'LangID') { continue }
        $exe = $p.Name -replace '\\.(FriendlyAppName|ApplicationCompany)$', ''
        if ($exe -match '^[A-Za-z]:\\' -and $exe -notmatch '^C:\\Windows\\' -and -not (Test-Path -LiteralPath $exe)) {
          $out.Add([PSCustomObject]@{
            category = 'MUI Cache Usang'
            risk = 'Rendah'
            scope = 'HKCU'
            keyPath = $mui
            valueName = $p.Name
            actionType = 'remove_value'
            detail = "Entri cache aplikasi sudah dihapus: $exe"
          })
        }
      }
    }

    # 4. App Paths tidak valid (HKLM)
    $apRoot = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*'
    Get-ItemProperty $apRoot -ErrorAction SilentlyContinue | ForEach-Object {
      $def = [string]$_.'(default)'
      if ($def -match '^[A-Za-z]:\\' -and $def -notmatch '^C:\\Windows\\' -and -not (Test-Path -LiteralPath $def)) {
        $out.Add([PSCustomObject]@{
          category = 'App Path Tidak Valid'
          risk = 'Sedang'
          scope = 'HKLM'
          keyPath = $_.PSPath
          valueName = ''
          actionType = 'remove_key'
          detail = "Executable tidak ada: $def"
        })
      }
    }

    # 5. Uninstall key yatim (HKCU / HKLM)
    $uninst = @(
      @{ p='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; sc='HKCU' },
      @{ p='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; sc='HKLM' }
    )
    foreach ($u in $uninst) {
      Get-ItemProperty $u.p -ErrorAction SilentlyContinue | ForEach-Object {
        $name = [string]$_.DisplayName
        $un = [string]$_.UninstallString
        if ([string]::IsNullOrWhiteSpace($name) -or [string]::IsNullOrWhiteSpace($un)) { return }
        if ($un -match 'msiexec' -or $un -match '^[A-Za-z]:\\Windows\\') { return }
        $exe = Extract-Exe $un
        if ($exe -match '^[A-Za-z]:\\' -and -not (Test-Path -LiteralPath $exe)) {
          $out.Add([PSCustomObject]@{
            category = 'Entri Uninstall Yatim'
            risk = 'Sedang'
            scope = $u.sc
            keyPath = $_.PSPath
            valueName = ''
            actionType = 'remove_key'
            detail = "$name — Uninstaller tidak ada: $exe"
          })
        }
      }
    }

    # 6. Ekstensi file user (HKCU\Software\Classes\.ext) menunjuk ke ProgID tidak ada
    Get-ChildItem 'HKCU:\\Software\\Classes' -ErrorAction SilentlyContinue |
      Where-Object { $_.PSChildName -match '^\\.[A-Za-z0-9_-]{1,10}$' } | ForEach-Object {
        $prog = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'(default)'
        if (-not [string]::IsNullOrWhiteSpace($prog)) {
          $existsUser = Test-Path ("HKCU:\\Software\\Classes\\" + $prog)
          $existsSys  = Test-Path ("HKLM:\\SOFTWARE\\Classes\\" + $prog)
          if (-not $existsUser -and -not $existsSys) {
            $out.Add([PSCustomObject]@{
              category = 'Ekstensi File Usang (HKCU)'
              risk = 'Rendah'
              scope = 'HKCU'
              keyPath = $_.PSPath
              valueName = ''
              actionType = 'remove_key'
              detail = "$($_.PSChildName) -> ProgID '$prog' tidak ada"
            })
          }
        }
      }

    $out | Select-Object -First 300 | ConvertTo-Json -Compress -Depth 3
  `, { timeout: 45000 });

  progress.update({ label: 'Registry Cleaner: menyusun hasil scan', current: `${(issues || []).length} temuan` });
  lastIssues = new Map();
  const formatted = [];
  for (const it of issues) {
    if (!it || !it.keyPath) continue;
    const id = makeId(`${it.category}|${it.keyPath}|${it.valueName}`);
    const obj = {
      id,
      category: it.category,
      risk: it.risk || 'Rendah',
      scope: it.scope || 'HKCU',
      keyPath: it.keyPath,
      regExePath: toRegExePath(it.keyPath),
      valueName: it.valueName || '',
      actionType: it.actionType,
      detail: it.detail,
      needsAdmin: it.scope === 'HKLM' && !admin
    };
    lastIssues.set(id, obj);
    formatted.push(obj);
  }
  progress.finish();
  return { isAdmin: admin, total: formatted.length, issues: formatted };
}

async function fixRegistryIssues(ids = []) {
  const admin = await isAdmin();
  const targets = ids.map((id) => lastIssues.get(id)).filter(Boolean);
  if (targets.length === 0) {
    return { ok: false, message: 'Tidak ada item valid dari hasil scan terakhir.' };
  }

  // Backup WAJIB sebelum mengubah Registry
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const bkpDir = path.join(BACKUP_DIR, `reg-${stamp}`);
  fs.mkdirSync(bkpDir, { recursive: true });

  const exportedKeys = new Set();
  const backupFiles = [];
  progress.start(`Registry: mencadangkan ${targets.length} kunci sebelum perbaikan`, targets.length);
  let bi = 0;
  for (const t of targets) {
    if (t.needsAdmin && !admin) continue;
    const rk = t.regExePath;
    if (exportedKeys.has(rk)) continue;
    exportedKeys.add(rk);
    bi++;
    progress.tick(bi, targets.length, undefined, rk);
    const fname = `${makeId(rk)}.reg`;
    const fpath = path.join(bkpDir, fname);
    const exp = await runCmd('reg', ['export', rk, fpath, '/y'], { timeout: 15000 });
    if (exp.code === 0 && fs.existsSync(fpath)) backupFiles.push(fname);
  }
  progress.update({ label: `Registry: memperbaiki ${targets.length} entri`, done: 0, current: '' });

  fs.writeFileSync(path.join(bkpDir, 'manifest.json'), JSON.stringify({
    createdAt: new Date().toISOString(),
    count: targets.length,
    backupFiles
  }, null, 2), 'utf8');

  let fixed = 0, failed = 0, skippedAdmin = 0, fi = 0;
  for (const t of targets) {
    fi++;
    progress.tick(fi, targets.length, undefined, `${t.category}: ${t.valueName || t.keyPath}`);
    if (t.scope === 'HKLM' && !admin) { skippedAdmin++; continue; }
    let r;
    if (t.actionType === 'remove_value') {
      r = await runPS(`
        $ErrorActionPreference = 'Stop'
        try {
          Remove-ItemProperty -LiteralPath $env:K_PATH -Name $env:V_NAME -ErrorAction Stop
          Write-Output 'OK'
        } catch { Write-Output ('ERR:' + $_.Exception.Message) }
      `, { env: { K_PATH: t.keyPath, V_NAME: t.valueName } });
    } else {
      r = await runPS(`
        $ErrorActionPreference = 'Stop'
        try {
          Remove-Item -LiteralPath $env:K_PATH -Recurse -ErrorAction Stop
          Write-Output 'OK'
        } catch { Write-Output ('ERR:' + $_.Exception.Message) }
      `, { env: { K_PATH: t.keyPath } });
    }
    if (r.stdout.includes('OK')) { fixed++; lastIssues.delete(t.id); }
    else failed++;
  }

  recordHistory({
    module: 'Registry Cleaner',
    action: `Memperbaiki ${fixed} entri (backup: reg-${stamp})`,
    itemsCount: fixed,
    status: failed ? 'Sebagian' : 'OK'
  });

  progress.finish();
  return {
    ok: true,
    fixed,
    failed,
    skippedAdmin,
    backupName: `reg-${stamp}`,
    backupCount: backupFiles.length,
    message: `${fixed} entri Registry dibersihkan. Cadangan otomatis tersimpan (${backupFiles.length} file .reg di reg-${stamp}).`
  };
}

function listRegistryBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  const items = [];
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    if (!name.startsWith('reg-')) continue;
    const full = path.join(BACKUP_DIR, name);
    try {
      const man = JSON.parse(fs.readFileSync(path.join(full, 'manifest.json'), 'utf8'));
      items.push({ name, ...man });
    } catch {}
  }
  return items.sort((a, b) => b.name.localeCompare(a.name));
}

async function restoreRegistryBackup(name) {
  if (!/^reg-\d{14}$/.test(String(name || ''))) {
    return { ok: false, message: 'Nama backup tidak valid.' };
  }
  const full = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(full)) return { ok: false, message: 'Folder backup tidak ditemukan.' };
  const files = fs.readdirSync(full).filter((f) => f.endsWith('.reg'));
  progress.start(`Registry: memulihkan ${files.length} file cadangan`, files.length);
  let restored = 0, failed = 0, ri = 0;
  for (const fn of files) {
    ri++;
    progress.tick(ri, files.length, undefined, fn);
    const r = await runCmd('reg', ['import', path.join(full, fn)], { timeout: 20000 });
    if (r.code === 0) restored++; else failed++;
  }
  progress.finish();
  return { ok: failed === 0, restored, failed, message: `${restored} file cadangan .reg berhasil dipulihkan${failed ? `, ${failed} gagal (coba jalankan sebagai Admin).` : '.'}` };
}

module.exports = { scanRegistry, fixRegistryIssues, listRegistryBackups, restoreRegistryBackup };
