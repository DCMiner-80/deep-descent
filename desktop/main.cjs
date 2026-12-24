// Electron desktop shell for Deep Descent.
// Loads the live game when the internet is available. If the site cannot be reached,
// it falls back to the bundled web build in desktop/web so solo/offline play still works.
'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');
const { app, BrowserWindow, Menu, session, shell } = require('electron');
const { shouldUseOffline, offlineEntry, isBundledFileUrl } = require('./offline.cjs');

const APP_URL = process.env.DD_URL || 'https://deep-descent-x0e4wn.freebuff.site';
const APP_ORIGIN = new URL(APP_URL).origin;
const WEB_DIR = path.join(__dirname, 'web');
const OFFLINE = offlineEntry(WEB_DIR);
const ALLOWED_PERMISSIONS = new Set(['pointerLock', 'fullscreen', 'automatic-fullscreen', 'notifications', 'clipboard-sanitized-write']);

let win = null;

function isAppOrigin(value) {
  try { return new URL(value).origin === APP_ORIGIN; } catch { return false; }
}

function isAuthHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'freebuff.com' || h.endsWith('.freebuff.com');
}

function hasOfflineBundle() {
  return existsSync(OFFLINE.file);
}

function isOfflineUrl(value) {
  return isBundledFileUrl(value, WEB_DIR);
}

function isErrorPageUrl(value) {
  return typeof value === 'string' && value.startsWith('data:text/html;charset=utf-8,');
}

function currentPageUrl(wc) {
  try { return wc && typeof wc.getURL === 'function' ? wc.getURL() : ''; } catch { return ''; }
}

// An empty, "null" or "file://" origin means the requesting page is a local file; then the current page decides.
function originAllowed(origin, pageUrl) {
  const o = String(origin || '');
  if (o && o !== 'null' && o !== 'file://') return isAppOrigin(o) || isOfflineUrl(o);
  return isOfflineUrl(pageUrl) || isAppOrigin(pageUrl);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function errorPage() {
  const url = escapeHtml(APP_URL);
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(
    '<!doctype html><html><head><meta charset="utf-8"><title>Deep Descent</title>' +
    '<style>html,body{height:100%;margin:0;background:#05070c;color:#e6edf7;font:16px system-ui,sans-serif;display:grid;place-items:center}' +
    'main{text-align:center;max-width:32rem;padding:2rem}h1{font-size:1.4rem;letter-spacing:.08em}a{color:#42f5e6}</style></head>' +
    '<body><main><h1>DEEP DESCENT COULD NOT BE REACHED</h1>' +
    '<p>Check your internet connection, then try again.</p>' +
    '<p><a href="' + url + '">Retry</a></p></main></body></html>'
  );
}

function configurePermissions() {
  const ses = session.defaultSession;
  // Only the game origin and the bundled offline page get these permissions; sign-in redirects and any other page get none.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = (details && details.requestingOrigin) || '';
    callback(ALLOWED_PERMISSIONS.has(permission) && originAllowed(origin, currentPageUrl(wc)));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    return ALLOWED_PERMISSIONS.has(permission) && originAllowed(requestingOrigin, currentPageUrl(wc));
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#05070c',
    title: 'Deep Descent',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  win.once('ready-to-show', () => win.show());
  if (process.platform !== 'darwin') win.maximize();

  // Keep new-window requests out of the app; open http(s) links in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  // Top-level navigation: keep the app origin, the bundled offline page and the sign-in redirect host;
  // send other links to the browser. Server redirects (will-redirect) are not blocked, so the OIDC chain works.
  win.webContents.on('will-navigate', (event, url) => {
    let target;
    try { target = new URL(url); } catch { event.preventDefault(); return; }
    if (target.origin === APP_ORIGIN) return;
    if (isOfflineUrl(url)) return;
    if (target.protocol === 'https:' && isAuthHost(target.hostname)) return;
    event.preventDefault();
    if (target.protocol === 'https:' || target.protocol === 'http:') shell.openExternal(url).catch(() => {});
  });

  // will-navigate does not fire for about: URLs, so a page can blank the window. Bring the app back if that happens.
  win.webContents.on('did-navigate', (_event, url) => {
    if (!win || win.isDestroyed()) return;
    let target;
    try { target = new URL(url); } catch { target = null; }
    if (!target) return;
    if (target.origin === APP_ORIGIN) return;
    if (isOfflineUrl(url)) return;
    if (target.protocol === 'https:' && isAuthHost(target.hostname)) return;
    if (target.protocol === 'data:') return; // offline retry page
    win.loadURL(APP_URL).catch(() => {});
  });

  // When the live site cannot be reached (ignore aborted loads, error -3), play from the bundled copy.
  // If the bundled copy is missing or also fails, show the small retry page and never loop.
  win.webContents.on('did-fail-load', (_event, errorCode, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !win || win.isDestroyed()) return;
    const pageUrl = currentPageUrl(win.webContents);
    const triedOffline = isOfflineUrl(failedUrl || '') || isOfflineUrl(pageUrl);
    if (!triedOffline && hasOfflineBundle()) {
      win.loadURL(OFFLINE.url).catch(() => {});
      return;
    }
    if (isErrorPageUrl(pageUrl)) return;
    win.loadURL(errorPage()).catch(() => {});
  });

  // F11 toggles fullscreen on Windows and Linux; macOS keeps its own shortcut.
  if (process.platform !== 'darwin') {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F11') {
        win.setFullScreen(!win.isFullScreen());
        event.preventDefault();
      }
    });
  }

  win.on('closed', () => { win = null; });

  if (shouldUseOffline()) {
    if (hasOfflineBundle()) win.loadURL(OFFLINE.url).catch(() => {});
    else win.loadURL(errorPage()).catch(() => {});
  } else {
    win.loadURL(APP_URL).catch(() => {});
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    configurePermissions();
    createWindow();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
