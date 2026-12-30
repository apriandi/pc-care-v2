const fs = require('fs');
const path = require('path');
const { DATA_DIR, runPSJson, runCmd } = require('./ps');

async function getSystemInfo() {
  const { data } = await runPSJson(`
    $os = Get-CimInstance Win32_OperatingSystem
    $cs = Get-CimInstance Win32_ComputerSystem
    $bb = Get-CimInstance Win32_BaseBoard
    $bios = Get-CimInstance Win32_BIOS
    $cpus = @(Get-CimInstance Win32_Processor | ForEach-Object {
      [PSCustomObject]@{ name=$_.Name; cores=$_.NumberOfCores; threads=$_.NumberOfLogicalProcessors; maxMHz=$_.MaxClockSpeed }
    })
    $ram = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
      [PSCustomObject]@{ slot=$_.DeviceLocator; manufacturer=$_.Manufacturer; capacityGB=[math]::Round($_.Capacity/1GB,1); speedMHz=$_.Speed }
    })
    $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
      [PSCustomObject]@{ name=$_.Name; driverVersion=$_.DriverVersion; vramMB=if($_.AdapterRAM){[math]::Round($_.AdapterRAM/1MB,0)}else{0}; status=$_.Status }
    })
    $disks = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
      [PSCustomObject]@{ model=$_.FriendlyName; mediaType=[string]$_.MediaType; busType=[string]$_.BusType; sizeGB=[math]::Round($_.Size/1GB,1); health=[string]$_.HealthStatus; status=[string]$_.OperationalStatus }
    })
    $nics = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | ForEach-Object {
      [PSCustomObject]@{ name=$_.Name; desc=$_.InterfaceDescription; speed=$_.LinkSpeed; mac=$_.MacAddress }
    })
    $uptime = (Get-Date) - $os.LastBootUpTime

    [PSCustomObject]@{
      computerName = $cs.Name
      manufacturer = $cs.Manufacturer
      model = $cs.Model
      osName = $os.Caption
      osVersion = $os.Version
      osBuild = $os.BuildNumber
      arch = $os.OSArchitecture
      uptimeText = ("{0} hari, {1} jam, {2} menit" -f $uptime.Days, $uptime.Hours, $uptime.Minutes)
      totalRamGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
      freeRamGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
      board = "$($bb.Manufacturer) $($bb.Product)"
      bios = "$($bios.Manufacturer) — $($bios.SMBIOSBIOSVersion)"
      biosDate = if ($bios.ReleaseDate) { ([datetime]$bios.ReleaseDate).ToString('yyyy-MM-dd') } else { '' }
      cpus = $cpus
      ramModules = $ram
      gpus = $gpus
      disks = $disks
      network = $nics
    } | ConvertTo-Json -Compress -Depth 4
  `, { timeout: 35000 });
  return data[0] || {};
}

async function generateBatteryReport() {
  const outPath = path.join(DATA_DIR, 'battery-report.html');
  const r = await runCmd('powercfg', ['/batteryreport', '/output', outPath], { timeout: 25000 });
  if (r.code !== 0 || !fs.existsSync(outPath)) {
    return { ok: false, message: 'Perangkat ini tidak memiliki baterai atau powercfg gagal membuat laporan.' };
  }
  const html = fs.readFileSync(outPath, 'utf8');
  const extract = (label) => {
    const rx = new RegExp(label + '<\\/span>\\s*<\\/td>\\s*<td[^>]*>\\s*([^<]+)', 'i');
    const m = html.match(rx);
    return m ? m[1].trim() : '-';
  };
  return {
    ok: true,
    reportPath: outPath,
    designCapacity: extract('DESIGN CAPACITY'),
    fullChargeCapacity: extract('FULL CHARGE CAPACITY'),
    cycleCount: extract('CYCLE COUNT'),
    message: 'Laporan baterai berhasil dibuat.'
  };
}

module.exports = { getSystemInfo, generateBatteryReport };
