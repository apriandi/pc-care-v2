# PC Care v2 — Node.js PC Cleaner & Optimizer (Windows 10/11)

Implementasi lokal lengkap berbasis **Node.js + Express** (tanpa dependency native berat) yang mencakup seluruh kebutuhan perawatan, pembersihan, dan optimasi PC Windows 10/11 — dari pembersih sampah, registry, startup, hingga updater software/driver dan privacy tools.

## Daftar Lengkap 18 Menu

### 1. Clean Out Clutter
- **Health Check** — Skor kesehatan 4-pilar (Privacy, Space, Speed, Drivers/Updates) + pembersihan cepat 1-klik.
- **Custom Clean** — Windows (`%TEMP%`, `Windows\Temp`, Thumbnails, WER, Windows Logs, Memory Dumps, Delivery Optimization, Prefetch, Windows Update Cache, Recent, Clipboard, Recycle Bin, Flush DNS), Browser (Chrome, Edge, Brave, Firefox, Opera — Cache, Download/Session, History, Cookies), Aplikasi (VS Code, Discord, Teams, Steam, DirectX Shader, npm cache), serta **Include Kustom**, pengecualian (**Exclude**), aturan **>24 jam**, dan opsi **Secure Delete**.
- **Uninstaller** — Daftar program Win32 (64/32/User) & Microsoft Store (`Appx`), pencarian, sortir, Repair/Modify (bila didukung), buka folder, dan ekspor CSV/JSON.
- **Duplicate Finder** — Pencarian 3-tahap (ukuran -> SHA-256 parsial -> SHA-256 penuh), mode cocok konten / nama+ukuran / nama, filter tipe, abaikan file tersembunyi/read-only, auto-select lebih baru/lama, ekspor laporan, dan hapus aman ke Recycle Bin (atau Secure Delete).
- **Cloud Drive Cleaner** — OneDrive, Google Drive, Dropbox, iCloud Drive, dan folder kustom (sampah sinkronisasi, file besar, file lama, duplikat).
- **Disk Analyzer** — Analisis kapasitas per kategori (Gambar, Video, Musik, Dokumen, Arsip, Email, Program, Lainnya), grafik batang, 100 file terbesar, dan hapus ke Recycle Bin.
- **Registry Cleaner** — Pemindaian konservatif entri yatim (Shared DLLs, Uninstall, Startup Run, MUI Cache, Ekstensi User HKCU, App Paths) dengan **backup `.reg` otomatis sebelum menghapus** serta tombol **Restore Backup**.
- **Drive Wiper & File Shredder** — Pembersihan aman ruang kosong drive (*free space overwrite* 1 atau 3 pass dengan batas ukuran & peringatan otomatis SSD/NVMe/TRIM), progres real-time + tombol batal, serta **File Shredder** untuk menghancurkan file tertentu.

### 2. Speed Up My PC
- **Performance Optimizer** — Tutup aplikasi latar pemakan RAM, istirahatkan & pulihkan service pihak ketiga, **Boost Profile / Game Mode** (preset 1-klik), dan switcher **Power Plan**.
- **Performance Tweaks (PRO)** — 9 tweak registry/sistem untuk performa (animasi, transparansi, Game Bar/DVR, aplikasi background, tips & iklan, GPU hardware scheduling, fast startup, memory compression, hibernasi) dengan backup `.reg` otomatis dan status real-time.
- **Deep Detox Ekstrem** — Orkestrasi Nuclear Clean 1-klik dari halaman Health Check: baseline health → deep clean semua kategori → registry fix → privacy lockdown → audit startup/driver → health rescan dengan perbandingan skor.
- **Startup Manager** — 5 tab terpadu: **Registry Run** (`StartupApproved`), **Folder Startup**, **Scheduled Task**, **Context Menu** (backup & toggle aman), dan **Browser Plugins / Extensions** (Chrome, Edge, Brave, Firefox).
- **Smart Cleaning (Pro)** — Background daemon di `server.js`: pemantau ambang sampah otomatis, deteksi penutupan browser untuk auto-clean cache, dan jadwal pembersihan otomatis (Harian / Mingguan / Saat Start).

### 3. Fix & Update
- **Software Updater (Pro)** — Cek & perbarui aplikasi via `winget`, update satuan atau massal, **Skip / Ignore List** persisten, dan log detail.
- **Driver Updater (Pro)** — Inventaris driver PnP, perangkat bermasalah/nonaktif, cek & pasang update resmi Microsoft Windows Update COM, **Skip / Ignore List**, **Backup Driver (`pnputil /export-driver`)**, serta **Restore Driver (`pnputil /add-driver`)** dari folder cadangan.
- **System Restore** — Daftar seluruh Restore Point Windows, buat baru, dan buka antarmuka resmi `rstrui.exe`.
- **File Recovery (PRO+)** — Inspeksi & pulihkan file dari Recycle Bin, lihat Windows Shadow Copies (`vssadmin list shadows`), deteksi **Windows File Recovery (`winfr`)**, dan generator perintah pemulihan raw disk.

### 4. System & Privacy
- **System Info (PRO+)** — OS, CPU, Motherboard, BIOS, detail modul RAM, GPU, kesehatan disk fisik (SMART/Health), adapter jaringan, serta generator **Battery Report** (`powercfg /batteryreport`).
- **Privacy & Cookies (PRO+)** — Manajemen **Cookies to Keep** (allow-list), inspeksi/hapus selektif database cookie browser (menggunakan `node:sqlite` jika tersedia di Node.js 22.5+ & saat browser ditutup), serta audit & toggle **Windows Privacy/Telemetry** (Advertising ID, Tips, Bing Search, Tailored Experiences, Activity History).
- **Options & History** — Pengaturan menyeluruh (aturan >24 jam, Secure Delete, Include/Exclude kustom, ekspor/impor konfigurasi JSON), **Riwayat Aktivitas & Total Ruang Dibebaskan**, serta **Matriks Cakupan Fitur**.

## Cara Menjalankan
1. Klik dua kali **`run-admin.bat`** (disarankan — otomatis meminta UAC Admin, menjalankan `npm install`, lalu membuka `http://127.0.0.1:3845`).
2. Atau manual di terminal:
   ```powershell
   npm install
   npm start
   ```
3. Opsional mode aplikasi desktop (Electron):
   ```powershell
   npm install --save-dev electron
   npm run desktop
   ```

## Catatan Penting & Keamanan
- Server hanya mendengarkan di `127.0.0.1:3845` dengan token sesi (`X-App-Token`).
- Fitur lanjutan berbasis layanan cloud eksternal (seperti VPN berlangganan, layanan anti-fingerprint cloud, sinkronisasi multi-PC, dan prioritas support) dijelaskan secara transparan di matriks dalam menu **Options & History**, tanpa tombol palsu.
- Gunakan **Buat Restore Point** dan **Backup Driver** sebelum melakukan perubahan besar pada sistem atau driver.
