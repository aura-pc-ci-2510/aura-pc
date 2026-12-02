'use strict';
/* Aura desktop shell. Loads only the bundled local files. No remote pages, no auto-update, no telemetry. */
const { app, BrowserWindow, protocol, net, shell, session, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, 'app');
const ORIGIN = 'app://aura';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

function resolveFile(urlStr) {
  const u = new URL(urlStr);
  let rel = decodeURIComponent(u.pathname);
  if (rel === '/' || rel === '') { rel = '/index.html'; }
  const full = path.normalize(path.join(ROOT, rel));
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) { return null; } /* no path escape */
  return full;
}

function isAppUrl(u) { try { return new URL(u).origin === ORIGIN; } catch (e) { return false; } }

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 700, minHeight: 500,
    title: 'Aura', backgroundColor: '#0b1220', autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false
    }
  });
  Menu.setApplicationMenu(null);
  /* links to the outside open in the default browser, and only https/http */
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) { shell.openExternal(url); }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url)) { e.preventDefault(); if (/^https?:\/\//i.test(url)) { shell.openExternal(url); } }
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.loadURL(ORIGIN + '/index.html');
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const f = resolveFile(req.url);
    if (!f || !fs.existsSync(f) || !fs.statSync(f).isFile()) { return new Response('not found', { status: 404 }); }
    return net.fetch(pathToFileURL(f).toString());
  });
  /* only our own pages get microphone, clipboard, notification and (after the user picks a folder in the system dialog) file-system permissions */
  const ok = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen', 'fileSystem']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb, details) => { cb(ok.has(perm) && isAppUrl(details.requestingUrl || wc.getURL())); });
  ses.setPermissionCheckHandler((wc, perm, origin) => ok.has(perm) && isAppUrl(origin));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) { createWindow(); } });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) { win.restore(); } win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') { app.quit(); } });
