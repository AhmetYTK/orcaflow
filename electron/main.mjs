import { app, BrowserWindow, Menu, shell, Tray, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startBridgeServer } from '../server/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let mainWindow = null;
let tray = null;
let bridgeHandle = null;
let isQuitting = false;

// Prevent multiple duplicate desktop instances
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function getIconPath() {
  const candidates = [
    path.join(ROOT_DIR, 'build', 'icon.ico'),
    path.join(ROOT_DIR, 'build', 'icon.png'),
    path.join(ROOT_DIR, 'public', 'orcaflow-logo.jpg'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function createTray() {
  const pngPath = path.join(ROOT_DIR, 'build', 'icon.png');
  const iconFile = fs.existsSync(pngPath) ? pngPath : getIconPath();
  if (!iconFile) return;

  try {
    const img = nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('OrcaFlow — Arakesit Studios');

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'OrcaFlow’u Aç',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Çıkış',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isVisible()) mainWindow.focus();
        else mainWindow.show();
      }
    });
  } catch {
    // Tray is optional; never block app startup
  }
}

async function createMainWindow() {
  Menu.setApplicationMenu(null);

  const distDir = path.join(ROOT_DIR, 'dist');
  const devUrl = process.env.ORCAFLOW_DEV_URL;

  let targetUrl = devUrl;
  if (!targetUrl) {
    bridgeHandle = await startBridgeServer({
      host: '127.0.0.1',
      port: 3456,
      staticDir: distDir,
      fallbackEphemeral: true,
    });
    targetUrl = `http://127.0.0.1:${bridgeHandle.port}`;
  }

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 660,
    title: 'OrcaFlow — Arakesit Studios',
    backgroundColor: '#0b0c0e',
    icon: getIconPath(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Open external http/https URLs in the user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith('http://127.0.0.1') && !url.startsWith('http://localhost')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(targetUrl);
  createTray();
}

app.whenReady().then(() => {
  createMainWindow().catch((err) => {
    console.error('[OrcaFlow Desktop] Başlatma hatası:', err);
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (bridgeHandle && bridgeHandle.server) {
    try {
      bridgeHandle.server.close();
    } catch {
      // ignore
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || isQuitting) {
    app.quit();
  }
});
