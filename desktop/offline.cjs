// Pure helpers for the desktop offline fallback. No electron import, so node tests can load this file.
'use strict';

const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');

// True when the app must start in offline mode (--offline flag or DD_OFFLINE=1/true).
function shouldUseOffline({ argv = process.argv, env = process.env } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes('--offline')) return true;
  const flag = String((env && env.DD_OFFLINE) || '').trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

// The bundled offline page inside the packaged app: desktop/web/index.html?offline=1.
function offlineEntry(webDir) {
  const dir = path.resolve(String(webDir || 'web'));
  const file = path.join(dir, 'index.html');
  const url = pathToFileURL(file).href + '?offline=1';
  return { file, url };
}

// True only for file URLs that point at a file inside webDir (blocks other origins and traversal).
function isBundledFileUrl(urlString, webDir) {
  let target;
  try { target = new URL(String(urlString || '')); } catch { return false; }
  if (target.protocol !== 'file:') return false;
  let file;
  try {
    const clean = new URL(target.href);
    clean.search = '';
    clean.hash = '';
    file = fileURLToPath(clean);
  } catch { return false; }
  const dir = path.resolve(String(webDir || 'web'));
  const rel = path.relative(dir, path.resolve(file));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
  return true;
}

module.exports = { shouldUseOffline, offlineEntry, isBundledFileUrl };
