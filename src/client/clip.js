// Rolling canvas clip recorder: keeps a fresh MediaRecorder segment of up to
// segmentMs (15 seconds by default) so "Save clip" always exports a playable
// WebM/MP4 file that starts on a segment header. Import-safe under Node tests.

const MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
const DEFAULT_SEGMENT_MS = 15000;
const DEFAULT_MIN_CLIP_MS = 1500;
const MAX_SEGMENTS = 3;

export function pickClipMime(scope = globalThis) {
  const MR = scope?.MediaRecorder;
  if (typeof MR !== 'function' || typeof MR.isTypeSupported !== 'function') return '';
  for (const type of MIME_CANDIDATES) {
    try { if (MR.isTypeSupported(type)) return type; } catch { /* try the next one */ }
  }
  return '';
}

export function clipSupported(scope = globalThis) {
  return typeof scope?.MediaRecorder === 'function' && !!pickClipMime(scope);
}

export function clipFilename(name, date = new Date(), mime = 'video/webm') {
  const clean = String(name || 'Pilot').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'Pilot';
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const ext = /mp4/i.test(String(mime)) ? 'mp4' : 'webm';
  return `deep-descent-clip-${clean}-${stamp}.${ext}`;
}

// Normalize the text drawn on a clip: a callsign title and up to three short lines.
export function clipOverlayPayload(input = {}) {
  const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const src = input && typeof input === 'object' ? input : {};
  const rawLines = Array.isArray(src.lines) ? src.lines : (src.lines !== undefined ? [src.lines] : []);
  const lines = [];
  for (const line of rawLines) {
    if (lines.length >= 3) break;
    const text = clean(line, 60);
    if (text) lines.push(text);
  }
  return { title: clean(src.title, 16) || 'PILOT', lines };
}

// Draw the caption bar (title + lines) into a 2D context. Safe on partial/fake contexts.
export function drawClipOverlay(ctx, width, height, payload) {
  if (!ctx || typeof ctx.fillRect !== 'function' || typeof ctx.fillText !== 'function') return false;
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w < 2 || h < 2) return false;
  const p = clipOverlayPayload(payload);
  const titleSize = Math.max(14, Math.round(h * 0.032));
  const lineSize = Math.max(11, Math.round(h * 0.022));
  const pad = Math.max(10, Math.round(h * 0.025));
  const titleH = Math.round(titleSize * 1.25);
  const lineStep = Math.round(lineSize * 1.35);
  const barH = Math.min(h - pad * 2, pad * 2 + titleH + p.lines.length * lineStep);
  const barW = Math.min(w - pad * 2, Math.max(pad * 2 + Math.round(titleSize * 0.62 * p.title.length), ...p.lines.map((line) => pad * 2 + Math.round(lineSize * 0.56 * line.length))));
  const x = pad;
  const y = h - barH - pad;
  try {
    if (typeof ctx.save === 'function') ctx.save();
    ctx.fillStyle = 'rgba(5, 10, 18, 0.74)';
    ctx.fillRect(x, y, Math.max(pad * 2, barW), barH);
    ctx.fillStyle = '#42f5e6';
    ctx.fillRect(x, y, Math.max(3, Math.round(h * 0.006)), barH);
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#7fe6ff';
    ctx.font = `700 ${titleSize}px Orbitron, Rajdhani, sans-serif`;
    ctx.fillText(p.title.toUpperCase(), x + pad, y + pad);
    ctx.fillStyle = '#e6f1ff';
    ctx.font = `600 ${lineSize}px Rajdhani, sans-serif`;
    for (let i = 0; i < p.lines.length; i++) {
      const ty = y + pad + titleH + i * lineStep;
      if (ty + lineSize > y + barH + 1) break;
      ctx.fillText(p.lines[i], x + pad, ty);
    }
    if (typeof ctx.restore === 'function') ctx.restore();
    return true;
  } catch {
    return false;
  }
}

export class ClipRecorder {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.segmentMs = Math.max(10, Number(opts.segmentMs) || DEFAULT_SEGMENT_MS);
    this.minClipMs = Math.max(0, Number.isFinite(Number(opts.minClipMs)) ? Number(opts.minClipMs) : DEFAULT_MIN_CLIP_MS);
    this.fps = Math.max(10, Math.min(60, Math.floor(Number(opts.fps) || 30)));
    this.maxSegments = Math.max(1, Math.min(MAX_SEGMENTS, Math.floor(Number(opts.maxSegments) || 2)));
    this.downloadEnabled = opts.download !== false;
    this.scope = opts.scope || globalThis;
    this.name = String(opts.name || 'Pilot');
    this.mimeType = String(opts.mimeType || '');
    this.overlay = typeof opts.overlay === 'function' ? opts.overlay : null;
    this.maxWidth = Math.max(160, Math.floor(Number(opts.maxWidth) || 1280));
    this.maxHeight = Math.max(90, Math.floor(Number(opts.maxHeight) || 720));
    this.createCanvas = typeof opts.createCanvas === 'function' ? opts.createCanvas : null;
    this.document = opts.document || this.scope?.document || null;
    this.mime = '';
    this.stream = null;
    this.current = null;
    this.segments = [];
    this.timer = null;
    this.drawTimer = null;
    this.compositeCanvas = null;
    this.compositeCtx = null;
    this.compositeSize = null;
    this.usingComposite = false;
    this.active = false;
    this.unsupported = false;
  }

  _clock() {
    const p = this.scope?.performance;
    return p && typeof p.now === 'function' ? p.now() : Date.now();
  }

  isRecording() { return this.active; }

  // Build a capped 2D canvas that mirrors the game canvas and adds the caption bar.
  _setupComposite() {
    if (!this.overlay || !this.canvas) return false;
    try {
      const sw = Math.max(1, Math.floor(Number(this.canvas.width) || 0));
      const sh = Math.max(1, Math.floor(Number(this.canvas.height) || 0));
      const scale = Math.min(1, this.maxWidth / sw, this.maxHeight / sh);
      const w = Math.max(2, Math.round(sw * scale));
      const h = Math.max(2, Math.round(sh * scale));
      let cvs = null;
      if (this.createCanvas) cvs = this.createCanvas(w, h);
      else if (this.document && typeof this.document.createElement === 'function') {
        cvs = this.document.createElement('canvas');
        if (cvs) { cvs.width = w; cvs.height = h; }
      } else if (typeof this.scope?.OffscreenCanvas === 'function') {
        cvs = new this.scope.OffscreenCanvas(w, h);
      }
      if (!cvs || typeof cvs.getContext !== 'function' || typeof cvs.captureStream !== 'function') return false;
      const ctx = cvs.getContext('2d');
      if (!ctx || typeof ctx.drawImage !== 'function') return false;
      this.compositeCanvas = cvs;
      this.compositeCtx = ctx;
      this.compositeSize = { w, h };
      this._drawComposite();
      const stream = cvs.captureStream(this.fps);
      if (!stream) { this._clearComposite(); return false; }
      this.stream = stream;
      this.usingComposite = true;
      this._startDrawLoop();
      return true;
    } catch {
      this._clearComposite();
      return false;
    }
  }

  _drawComposite() {
    const ctx = this.compositeCtx;
    const size = this.compositeSize;
    if (!ctx || !size) return;
    try {
      ctx.drawImage(this.canvas, 0, 0, size.w, size.h);
      let payload = null;
      try { payload = this.overlay ? this.overlay() : null; } catch { payload = null; }
      if (payload) drawClipOverlay(ctx, size.w, size.h, payload);
    } catch { /* keep recording even if one frame fails */ }
  }

  _startDrawLoop() {
    if (this.drawTimer) return;
    const step = Math.max(16, Math.round(1000 / this.fps));
    this.drawTimer = setInterval(() => {
      if (!this.active || !this.usingComposite) return;
      this._drawComposite();
    }, step);
    if (this.drawTimer && typeof this.drawTimer.unref === 'function') this.drawTimer.unref();
  }

  _clearComposite() {
    if (this.drawTimer) { clearInterval(this.drawTimer); this.drawTimer = null; }
    this.compositeCtx = null;
    this.compositeCanvas = null;
    this.compositeSize = null;
    this.usingComposite = false;
  }

  async start() {
    if (this.active) return true;
    if (this.unsupported) return false;
    const MR = this.scope?.MediaRecorder;
    const mime = this.mimeType || pickClipMime(this.scope);
    if (typeof MR !== 'function' || !mime) {
      this.unsupported = true;
      return false;
    }
    if (!this.stream) {
      // Prefer the 2D composite (for the caption overlay); fall back to the raw game canvas.
      const composed = !!this.overlay && this._setupComposite();
      if (!composed) {
        if (typeof this.canvas?.captureStream !== 'function') { this.unsupported = true; return false; }
        try { this.stream = this.canvas.captureStream(this.fps); } catch { this.unsupported = true; return false; }
        if (!this.stream) { this.unsupported = true; return false; }
      }
    }
    this.mime = mime;
    this.active = true;
    if (!this._beginSegment()) {
      this.active = false;
      this._clearComposite();
      try {
        if (this.stream?.getTracks) for (const track of this.stream.getTracks()) track.stop?.();
      } catch { /* ignore */ }
      this.stream = null;
      return false;
    }
    return true;
  }

  _beginSegment() {
    const MR = this.scope?.MediaRecorder;
    const mime = this.mime || this.mimeType || pickClipMime(this.scope);
    if (typeof MR !== 'function' || !mime || !this.stream) { this.unsupported = true; this.active = false; return false; }
    try {
      const rec = new MR(this.stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
      const seg = { rec, chunks: [], startedAt: this._clock(), durationMs: 0, done: false, _resolve: null };
      seg.stopPromise = new Promise((resolve) => { seg._resolve = resolve; });
      rec.ondataavailable = (ev) => {
        const d = ev?.data;
        if (d && (d.size === undefined || d.size > 0)) seg.chunks.push(d);
      };
      const finish = () => {
        if (seg.done) return;
        seg.done = true;
        seg.durationMs = Math.max(0, this._clock() - seg.startedAt);
        this.segments.push(seg);
        while (this.segments.length > this.maxSegments) this.segments.shift();
        seg._resolve?.(seg);
      };
      rec.onstop = finish;
      rec.onerror = finish;
      rec.start();
      this.current = seg;
      this._scheduleRotate();
      return true;
    } catch {
      this.unsupported = true;
      this.active = false;
      return false;
    }
  }

  _scheduleRotate() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.active) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.active) this._rotate();
    }, this.segmentMs);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  _stopRecorder(rec) {
    if (!rec) return;
    try { rec.requestData?.(); } catch { /* optional */ }
    try { if (rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
  }

  _rotate() {
    if (!this.active) return;
    this._stopRecorder(this.current?.rec);
    this.current = null;
    this._beginSegment();
  }

  async saveClip() {
    if (!this.active) {
      const started = await this.start();
      if (!started) return { ok: false, reason: 'unsupported' };
    }
    const cur = this.current;
    if (cur?.rec) {
      this._stopRecorder(cur.rec);
      try { await Promise.race([cur.stopPromise, new Promise((resolve) => setTimeout(resolve, 800))]); } catch { /* ignore */ }
    }
    const finished = this.segments.filter((s) => s.done && s.chunks.length);
    let pick = null;
    if (cur && cur.done && cur.chunks.length && cur.durationMs >= this.minClipMs) pick = cur;
    if (!pick) {
      const prior = finished.filter((s) => s !== cur);
      pick = prior[prior.length - 1] || null;
      if (!pick && cur && cur.done && cur.chunks.length) pick = cur;
    }
    // Start a fresh segment for the next clip.
    this.current = null;
    if (this.active) this._beginSegment();
    if (!pick || !pick.chunks.length) return { ok: false, reason: 'empty' };
    let blob = null;
    try {
      const BlobCtor = this.scope?.Blob || Blob;
      blob = new BlobCtor(pick.chunks, { type: this.mime || 'video/webm' });
    } catch {
      return { ok: false, reason: 'error' };
    }
    const seconds = Math.round((pick.durationMs / 1000) * 10) / 10;
    const filename = clipFilename(this.name, new Date(), this.mime);
    if (this.downloadEnabled) {
      try { this._download(blob, filename); } catch { /* download is best effort */ }
    }
    return { ok: true, filename, seconds, blob };
  }

  _download(blob, filename) {
    const doc = this.scope?.document;
    const URLCtor = this.scope?.URL || globalThis.URL;
    if (!doc || typeof doc.createElement !== 'function' || !URLCtor || typeof URLCtor.createObjectURL !== 'function') return false;
    const url = URLCtor.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    (doc.body || doc.documentElement)?.append?.(a);
    try { a.click(); } catch { /* ignore */ }
    a.remove?.();
    setTimeout(() => { try { URLCtor.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
    return true;
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.active = false;
    const cur = this.current;
    this.current = null;
    if (cur?.rec) {
      try { cur.rec.ondataavailable = null; cur.rec.onstop = null; cur.rec.onerror = null; } catch { /* ignore */ }
      try { if (cur.rec.state !== 'inactive') cur.rec.stop(); } catch { /* ignore */ }
    }
    this._clearComposite();
    try {
      if (this.stream?.getTracks) for (const track of this.stream.getTracks()) track.stop?.();
    } catch { /* ignore */ }
    this.stream = null;
    this.segments = [];
  }
}
