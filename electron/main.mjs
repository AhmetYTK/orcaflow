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

function resolveUnpackedAsset(...segments) {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', ...segments));
  }
  candidates.push(path.join(ROOT_DIR, ...segments));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function getWindowIconImage() {
  const iconFile =
    resolveUnpackedAsset('build', 'icon.ico') ||
    resolveUnpackedAsset('build', 'icon.png') ||
    resolveUnpackedAsset('public', 'orcaflow-logo.png');
  if (!iconFile) return undefined;
  const img = nativeImage.createFromPath(iconFile);
  return img.isEmpty() ? undefined : img;
}

function createTray() {
  if (tray) return;
  const iconFile =
    resolveUnpackedAsset('build', 'icon.png') ||
    resolveUnpackedAsset('build', 'icon.ico');
  if (!iconFile) return;

  try {
    const raw = nativeImage.createFromPath(iconFile);
    if (raw.isEmpty()) return;
    const img = raw.resize({ width: 16, height: 16 });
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
    if (!bridgeHandle) {
      bridgeHandle = await startBridgeServer({
        host: '127.0.0.1',
        port: 3456,
        staticDir: distDir,
        fallbackEphemeral: true,
        openFile: (filePath) => shell.openPath(filePath),
      });
    }
    targetUrl = `http://127.0.0.1:${bridgeHandle.port}`;
  }

  const allowedOrigin = new URL(targetUrl).origin;

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 660,
    title: 'OrcaFlow — Arakesit Studios',
    backgroundColor: '#0b0c0e',
    icon: getWindowIconImage(),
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

  // Never allow unauthorized popups; open external http/https URLs in the user's browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(allowedOrigin)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Block navigation outside the local app origin (e.g., drag-and-drop file navigation)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== allowedOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(targetUrl);
  createTray();
}

// Prevent multiple duplicate desktop instances & guard all startup hooks inside lock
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
    if (tray) {
      try {
        tray.destroy();
      } catch {
        // ignore
      }
      tray = null;
    }
    if (bridgeHandle) {
      try {
        if (typeof bridgeHandle.stop === 'function') bridgeHandle.stop();
        else if (bridgeHandle.server) bridgeHandle.server.close();
      } catch {
        // ignore
      }
      bridgeHandle = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || isQuitting) {
      app.quit();
    }
  });
}
