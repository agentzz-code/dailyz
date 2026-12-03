
'use strict';

const { app, BrowserWindow, shell, session, Menu } = require('electron');
const path = require('node:path');

// Disable hardware acceleration to prevent graphical glitches
app.disableHardwareAcceleration();

const APP_URL = 'https://dailyhorizon.vercel.app/';
const APP_ORIGIN = new URL(APP_URL).origin;
const AUTH_HOSTS = new Set([
  'dailyhorizon.vercel.app',
  'dailyz-web.firebaseapp.com',
  'dailyz-web.web.app',
  'accounts.google.com',
  'appleid.apple.com',
  'www.apple.com',
  'identitytoolkit.googleapis.com',
  'www.googleapis.com'
]);
let mainWindow;

function allowedAuthUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && AUTH_HOSTS.has(url.hostname);
  } catch { return false; }
}

function secureWebPreferences() {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    spellcheck: true
  };
}

function createAuthWindow(url) {
  const authWindow = new BrowserWindow({
    width: 520, height: 720, minWidth: 360, minHeight: 480,
    show: true, autoHideMenuBar: true,
    title: 'Sign in to Horizon',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  });
  authWindow.webContents.setWindowOpenHandler(({ url: next }) => {
    if (allowedAuthUrl(next)) {
      setImmediate(() => authWindow.loadURL(next).catch(() => {}));
    } else {
      try { if (new URL(next).protocol === 'https:') shell.openExternal(next); } catch {}
    }
    return { action: 'deny' };
  });
  authWindow.webContents.on('will-navigate', (event, next) => {
    if (!allowedAuthUrl(next)) event.preventDefault();
  });
  authWindow.loadURL(url).catch(() => {});
  return authWindow;
}

function configurePermissions() {
  const ses = session.defaultSession;
  const appRequest = (requestingUrl) => {
    try { return new URL(requestingUrl).origin === APP_ORIGIN; } catch { return false; }
  };
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (!appRequest(requestingOrigin)) return false;
    return ['notifications', 'media', 'geolocation', 'clipboard-read'].includes(permission);
  });
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(appRequest(details.requestingUrl) && ['notifications', 'media', 'geolocation', 'clipboard-read'].includes(permission));
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280, height: 850, minWidth: 840, minHeight: 600,
    show: false, autoHideMenuBar: true,
    title: 'Horizon',
    backgroundColor: '#f5f5f7',
    icon: path.join(__dirname, '..', 'assets', 'horizon.ico'),
    webPreferences: secureWebPreferences()
  });
  Menu.setApplicationMenu(null);
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (allowedAuthUrl(url) && new URL(url).hostname !== 'dailyhorizon.vercel.app') {
      createAuthWindow(url);
    } else {
      try { if (new URL(url).protocol === 'https:') shell.openExternal(url); } catch {}
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, next) => {
    try {
      const url = new URL(next);
      if (url.origin !== APP_ORIGIN) event.preventDefault();
    } catch { event.preventDefault(); }
  });
  mainWindow.webContents.on('will-redirect', (event, next) => {
    try { if (new URL(next).origin !== APP_ORIGIN) event.preventDefault(); } catch { event.preventDefault(); }
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
    if (isMainFrame && code !== -3 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadFile(path.join(__dirname, 'offline.html')).catch(() => {});
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(APP_URL).catch(() => {});
}

app.whenReady().then(() => {
  app.setAppUserModelId('app.dailyhorizon.desktop');
  configurePermissions();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-navigate', (event, url) => {
    if (contents !== mainWindow?.webContents && !allowedAuthUrl(url)) event.preventDefault();
  });
});
