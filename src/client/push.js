// Browser push notifications: permission, service worker subscription, test send.
import { api } from '../game/net.js';
import { t } from './i18n.js';

let wired = false;
let toastFn = () => {};
const info = { supported: true, permission: 'default', subscribed: false, publicKey: '' };

function $(id) { return document.getElementById(id); }

export function pushSupported() {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (String(base64String).length % 4)) % 4);
  const base64 = (String(base64String) + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function setStatus(text) {
  const el = $('push-status');
  if (el) el.textContent = text || '';
}

function syncUi() {
  const box = $('set-notifications');
  const test = $('push-test-btn');
  if (box) {
    box.disabled = !info.supported || info.permission === 'denied' || !info.publicKey;
    box.checked = !!info.subscribed;
  }
  if (test) test.classList.toggle('hidden', !info.supported || !info.subscribed);
}

export function getRegistration(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) { resolve(null); return; }
    let settled = false;
    const finish = (reg) => { if (!settled) { settled = true; resolve(reg || null); } };
    const timer = setTimeout(() => finish(null), timeoutMs);
    navigator.serviceWorker.ready.then((reg) => { clearTimeout(timer); finish(reg); }).catch(() => { clearTimeout(timer); finish(null); });
  });
}

export async function refreshPush() {
  if (!pushSupported()) {
    info.supported = false; info.permission = 'unsupported'; info.subscribed = false; info.publicKey = '';
    setStatus(t('push.unsupported'));
    syncUi();
    return { ...info };
  }
  setStatus(t('push.loading'));
  try {
    const st = await api.pushStatus();
    const reg = await getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    info.supported = true;
    info.permission = Notification.permission;
    info.publicKey = st?.publicKey || '';
    // The browser can keep a subscription that the server no longer has (for example after a data reset).
    let active = sub;
    if (active && st && st.subscribed === false) {
      try {
        const json = typeof active.toJSON === 'function' ? active.toJSON() : { endpoint: active.endpoint };
        await api.pushSubscribe(json);
      } catch { active = null; }
    }
    info.subscribed = !!active;
  } catch (err) {
    info.supported = true; info.permission = Notification.permission; info.subscribed = false;
    setStatus(err?.message || t('push.error'));
    syncUi();
    return { ...info };
  }
  syncUi();
  if (info.permission === 'denied') setStatus(t('push.denied'));
  else if (info.subscribed) setStatus(t('push.on'));
  else setStatus(t('push.off'));
  return { ...info };
}

export async function setPushEnabled(enabled) {
  if (!pushSupported()) { syncUi(); return false; }
  if (!enabled) {
    try {
      const reg = await getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
      if (sub) {
        try { await api.pushUnsubscribe(sub.endpoint); } catch { /* ignore */ }
        try { await sub.unsubscribe(); } catch { /* ignore */ }
      }
      info.subscribed = false;
      syncUi();
      setStatus(t('push.off'));
      toastFn(t('push.disabled'), 'info');
      return true;
    } catch (err) {
      setStatus(err?.message || t('push.error'));
      syncUi();
      return false;
    }
  }
  let perm = Notification.permission;
  if (perm === 'default') {
    try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; }
  }
  if (perm !== 'granted') {
    info.permission = perm;
    info.subscribed = false;
    syncUi();
    const msg = perm === 'denied' ? t('push.denied') : t('push.blocked');
    setStatus(msg);
    toastFn(msg, 'warn');
    return false;
  }
  let createdSub = null;
  try {
    if (!info.publicKey) {
      const st = await api.pushStatus();
      info.publicKey = st?.publicKey || '';
    }
    if (!info.publicKey) throw new Error(t('push.error'));
    const reg = await getRegistration(8000);
    if (!reg) throw new Error(t('push.error'));
    let sub = await reg.pushManager.getSubscription().catch(() => null);
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(info.publicKey) });
      createdSub = sub;
    }
    const json = typeof sub.toJSON === 'function' ? sub.toJSON() : { endpoint: sub.endpoint };
    await api.pushSubscribe(json);
    info.supported = true; info.permission = 'granted'; info.subscribed = true;
    syncUi();
    setStatus(t('push.on'));
    toastFn(t('push.enabled'), 'good');
    return true;
  } catch (err) {
    if (createdSub) { try { await createdSub.unsubscribe(); } catch { /* ignore */ } }
    info.subscribed = false;
    syncUi();
    setStatus(err?.message || t('push.error'));
    toastFn(err?.message || t('push.error'), 'error');
    return false;
  }
}

export async function sendTestPush() {
  try {
    const res = await api.pushTest();
    toastFn(res?.sent ? t('push.testSent') : t('push.testNone'), res?.sent ? 'good' : 'warn');
  } catch (err) {
    toastFn(err?.message || t('push.error'), 'error');
  }
}

export function initPush({ toast } = {}) {
  if (typeof toast === 'function') toastFn = toast;
  if (wired) return;
  wired = true;
  const box = $('set-notifications');
  if (box) {
    box.addEventListener('change', () => { setPushEnabled(!!box.checked); });
  }
  const test = $('push-test-btn');
  if (test) test.addEventListener('click', () => { sendTestPush(); });
}
