const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');

app.setName('PC Care v2');
app.setPath('userData', path.join(app.getPath('appData'), 'PC-Care-v2'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length) {
      if (wins[0].isMinimized()) wins[0].restore();
      wins[0].focus();
    }
  });
}

let serverProc;
const PORT = Number(process.env.PORT || 3845);

function waitAndOpen(win, retries = 50) {
  const req = http.get(`http://127.0.0.1:${PORT}/healthz`, (res) => {
    res.resume();
    if (res.statusCode === 200) {
      win.loadURL(`http://127.0.0.1:${PORT}/`);
    } else if (retries > 0) {
      setTimeout(() => waitAndOpen(win, retries - 1), 250);
    }
  });
  req.on('error', () => {
    if (retries > 0) setTimeout(() => waitAndOpen(win, retries - 1), 250);
  });
}

app.whenReady().then(() => {
  // Di packaged app, file server di-unpack ke app.asar.unpacked karena
  // proses child berjalan sebagai Node biasa (tidak bisa membaca asar).
  let serverPath = path.join(__dirname, 'server.js');
  if (__dirname.includes('app.asar')) serverPath = serverPath.replace('app.asar', 'app.asar.unpacked');
  serverProc = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(PORT), ELECTRON_MODE: '1', ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit'
  });

  const win = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 1024,
    minHeight: 650,
    backgroundColor: '#141925',
    autoHideMenuBar: true,
    title: 'PC Care v2',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  waitAndOpen(win);
});

app.on('window-all-closed', () => {
  if (serverProc && !serverProc.killed) serverProc.kill();
  app.quit();
});
