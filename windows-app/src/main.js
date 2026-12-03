'use strict';

const { app, BrowserWindow, shell, session, Menu, dialog, ipcMain, desktopCapturer, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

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
let computerEnabled = false;
let approvedRoots = [];
const approvedApps = new Set();
const IMAGE_MIMES = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif' };
const TEXT_EXTENSIONS = new Set(['.txt','.md','.csv','.json','.html','.htm','.css','.js','.ts','.xml','.yaml','.yml','.log','.ini','.toml','.py','.sql','.rtf']);

async function loadComputerConfig() {
  try {
    const value = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'computer-access.json'), 'utf8'));
    computerEnabled = value.enabled === true;
    approvedRoots = Array.isArray(value.roots) ? value.roots.filter(x => typeof x === 'string') : [];
  } catch { computerEnabled = false; approvedRoots = []; }
}
async function saveComputerConfig() {
  const file = path.join(app.getPath('userData'), 'computer-access.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ enabled: computerEnabled, roots: approvedRoots }, null, 2), { mode: 0o600 });
}
function assertComputerCaller(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || !event.senderFrame || !event.senderFrame.url.startsWith(APP_ORIGIN + '/')) {
    throw new Error('Computer access is available only to the Horizon app window.');
  }
  if (!computerEnabled) throw new Error('Enable Windows computer access in Horizon AI settings first.');
}
function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
async function resolveApprovedPath(input, allowMissing = false) {
  if (typeof input !== 'string' || input.length > 2048) throw new Error('Invalid file path.');
  const candidate = path.resolve(input);
  for (const root of approvedRoots) {
    let realRoot;
    try { realRoot = await fs.realpath(root); } catch { continue; }
    let resolved;
    try { resolved = await fs.realpath(candidate); }
    catch (error) {
      if (!allowMissing || error.code !== 'ENOENT') continue;
      const parent = await fs.realpath(path.dirname(candidate)).catch(() => null);
      if (!parent) continue;
      resolved = path.join(parent, path.basename(candidate));
    }
    if (isInside(realRoot, resolved)) return resolved;
  }
  throw new Error('That file is outside the folders you granted to Horizon. Add its folder in AI Settings first.');
}

function registerComputerIPC() {
  ipcMain.handle('horizon:computer-status', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return { available: false, enabled: false };
    return { available: true, enabled: computerEnabled, folderCount: approvedRoots.length, platform: process.platform };
  });
  ipcMain.handle('horizon:computer-enable', async event => {
    assertComputerCaller(event);
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['Enable computer access', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Enable Horizon computer access',
      message: 'Horizon AI can search and edit files in folders you select, open apps, and inspect your screen.',
      detail: 'When you ask Horizon AI to work with a file or screen, the relevant content is sent to Horizon’s cloud AI service for analysis. Access can be turned off at any time. Horizon cannot run arbitrary shell commands or elevate Windows privileges.'
    });
    if (result.response !== 0) return { enabled: false };
    computerEnabled = true; await saveComputerConfig(); return { enabled: true, folderCount: approvedRoots.length };
  });
  ipcMain.handle('horizon:computer-revoke', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Invalid caller.');
    computerEnabled = false; approvedRoots = []; await saveComputerConfig(); return { enabled: false };
  });
  ipcMain.handle('horizon:choose-folders', async event => {
    assertComputerCaller(event);
    const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose folders Horizon may access', properties: ['openDirectory', 'multiSelections'] });
    if (result.canceled) return { canceled: true, folders: approvedRoots };
    const resolved = await Promise.all(result.filePaths.map(file => fs.realpath(file)));
    approvedRoots = [...new Set([...approvedRoots, ...resolved])].slice(0, 20);
    await saveComputerConfig(); return { folders: approvedRoots };
  });
  ipcMain.handle('horizon:search-files', async (event, rawQuery) => {
    assertComputerCaller(event);
    const query = String(rawQuery || '').trim().toLocaleLowerCase();
    if (query.length < 2 || query.length > 160) throw new Error('Enter at least 2 characters to search file names.');
    const found = []; let visited = 0;
    async function walk(dir, depth) {
      if (depth > 5 || found.length >= 50 || visited > 6000) return;
      let entries; try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (++visited > 6000 || found.length >= 50) return;
        if (entry.name.startsWith('.') || ['node_modules','AppData','$RECYCLE.BIN','Windows','ProgramData'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (entry.isFile() && entry.name.toLocaleLowerCase().includes(query)) {
          try { const st = await fs.stat(full); found.push({ name: entry.name, path: full, size: st.size, modified: st.mtime.toISOString() }); } catch {}
        }
      }
    }
    for (const root of approvedRoots) await walk(root, 0);
    return { results: found, limited: visited > 6000 || found.length >= 50 };
  });
  ipcMain.handle('horizon:read-file', async (event, input) => {
    assertComputerCaller(event);
    const file = await resolveApprovedPath(input); const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('Choose a file, not a folder.');
    const ext = path.extname(file).toLowerCase();
    if (IMAGE_MIMES[ext]) {
      if (stat.size > 5 * 1024 * 1024) throw new Error('Images larger than 5 MB cannot be sent to AI.');
      const image = nativeImage.createFromBuffer(await fs.readFile(file)).resize({ width: 1200, height: 1200, quality: 'good' });
      return { path: file, mimeType: 'image/jpeg', data: image.toJPEG(60).toString('base64') };
    }
    if (!TEXT_EXTENSIONS.has(ext)) throw new Error('For safety, Horizon can read text and common image files only. Open other file formats in their app.');
    if (stat.size > 2 * 1024 * 1024) throw new Error('Text files larger than 2 MB are not supported.');
    return { path: file, content: await fs.readFile(file, 'utf8') };
  });
  ipcMain.handle('horizon:write-file', async (event, input, content) => {
    assertComputerCaller(event);
    const file = await resolveApprovedPath(input, true);
    if (!TEXT_EXTENSIONS.has(path.extname(file).toLowerCase())) throw new Error('Horizon can edit text files only.');
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) throw new Error('Text content is too large.');
    const exists = await fs.stat(file).then(st => st.isFile()).catch(() => false);
    if (exists) await fs.copyFile(file, file + '.horizon-backup-' + Date.now());
    await fs.writeFile(file, content, 'utf8'); return { path: file, bytesWritten: Buffer.byteLength(content), backupCreated: exists };
  });
  ipcMain.handle('horizon:open-file', async (event, input) => {
    assertComputerCaller(event); const file = await resolveApprovedPath(input);
    const error = await shell.openPath(file); if (error) throw new Error(error); return { opened: file };
  });
  ipcMain.handle('horizon:list-apps', async event => {
    assertComputerCaller(event);
    const dirs = [path.join(process.env.APPDATA || '', 'Microsoft/Windows/Start Menu/Programs'), path.join(process.env.ProgramData || '', 'Microsoft/Windows/Start Menu/Programs')];
    const apps = [];
    for (const dir of dirs) {
      async function walk(folder, depth) {
        if (depth > 3 || apps.length >= 250) return;
        let entries; try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          const full = path.join(folder, entry.name);
          if (entry.isDirectory()) await walk(full, depth + 1);
          else if (entry.isFile() && entry.name.toLowerCase().endsWith('.lnk')) { apps.push({ name: entry.name.replace(/\.lnk$/i, ''), path: full }); approvedApps.add(full); }
        }
      }
      await walk(dir, 0);
    }
    return apps;
  });
  ipcMain.handle('horizon:open-app', async (event, appPath) => {
    assertComputerCaller(event);
    if (typeof appPath !== 'string' || !approvedApps.has(appPath)) throw new Error('Choose an app from Horizon’s discovered app list.');
    const error = await shell.openPath(appPath); if (error) throw new Error(error); return { opened: appPath };
  });
  ipcMain.handle('horizon:capture-screen', async event => {
    assertComputerCaller(event);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 640, height: 400 }, fetchWindowIcons: false });
    if (!sources.length) throw new Error('No screen is available.');
    return { mimeType: 'image/jpeg', data: sources[0].thumbnail.toJPEG(48).toString('base64'), screen: sources[0].name };
  });
}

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

app.whenReady().then(async () => {
  app.setAppUserModelId('app.dailyhorizon.desktop');
  await loadComputerConfig();
  registerComputerIPC();
  configurePermissions();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-navigate', (event, url) => {
    if (contents !== mainWindow?.webContents && !allowedAuthUrl(url)) event.preventDefault();
  });
});
