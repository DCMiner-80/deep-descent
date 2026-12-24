// Electron desktop shell for Deep Descent.
// Loads the live game (online rooms, sign-in and updates come from the site) in its own window.
'use strict';

const { app, BrowserWindow, Menu, session, shell } = require('electron');

const APP_URL = process.env.DD_URL || 'https://deep-descent-x0e4wn.freebuff.site';
const APP_ORIGIN = new URL(APP_URL).origin;
const ALLOWED_PERMISSIONS = new Set(['pointerLock', 'fullscreen', 'automatic-fullscreen', 'notifications', 'clipboard-sanitized-write']);

let win = null;

function isAppOrigin(value) {
  try { return new URL(value).origin === APP_ORIGIN; } catch { return false; }
}

function isAuthHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'freebuff.com' || h.endsWith('.freebuff.com');
}

function originOfWebContents(wc) {
  try { return wc && typeof wc.getURL === 'function' ? new URL(wc.getURL()).origin : ''; } catch { return ''; }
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
  // Only the game origin gets these permissions; sign-in redirects and any other page get none.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = (details && details.requestingOrigin) || originOfWebContents(wc);
    callback(ALLOWED_PERMISSIONS.has(permission) && isAppOrigin(origin));
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    const origin = requestingOrigin || originOfWebContents(wc);
    return ALLOWED_PERMISSIONS.has(permission) && isAppOrigin(origin);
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

  // Top-level navigation: keep the app origin and the sign-in redirect host; send other links to the browser.
  // Server redirects (will-redirect) are not blocked, so the OIDC sign-in chain works.
  win.webContents.on('will-navigate', (event, url) => {
    let target;
    try { target = new URL(url); } catch { event.preventDefault(); return; }
    if (target.origin === APP_ORIGIN) return;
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
    if (target.protocol === 'https:' && isAuthHost(target.hostname)) return;
    if (target.protocol === 'data:') return; // offline retry page
    win.loadURL(APP_URL).catch(() => {});
  });

  // Show a small retry page when the site cannot be reached (ignore aborted loads, error -3).
  win.webContents.on('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !win || win.isDestroyed()) return;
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
  win.loadURL(APP_URL).catch(() => {});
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
