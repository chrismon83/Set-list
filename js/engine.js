// Playback engine. Every source is scheduled on the audio clock in whole frames, so stems stay sample-locked.
//
// Playback is a list of "segments". A segment maps song time to audio-clock time: clock = t0 + (pos - p0).
// Jumping or looping simply opens a new segment and crossfades into it just before the boundary.
import * as db from './db.js';
import { SR, CHUNK, gainOf, audible, beatLen, barLen, duration, startPos, nextBar, sectionAt, sectionEnd } from './music.js';

const HORIZON = SR * 4, XF = Math.round(SR * 0.005), LEAD = Math.round(SR * 0.08), F = s => Math.round(s * SR);

const cache = new Map();   // recently used PCM, oldest first
function pcm(key) {
  let p = cache.get(key);
  if (p) cache.delete(key);
  else { p = db.get('chunks', key); p.catch(() => cache.delete(key)); }
  cache.set(key, p);
  if (cache.size > 350) cache.delete(cache.keys().next().value);
  return p;
}

export class Engine {
  constructor() { this.song = null; this.segs = []; this.playing = false; this.pos0 = 0; this.loop = null; this.strips = new Map(); this.mode = 'stereo'; this.vols = { band: 80, cue: 80 }; this.token = 0; }

  init() {
    if (this.ctx) return;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}  // iOS: ignore the ring/silent switch
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR, latencyHint: 'playback' });
    this.bus = {}; this.fade = {};
    for (const b of ['band', 'cue']) {
      this.bus[b] = ctx.createGain(); this.fade[b] = ctx.createGain();
      this.bus[b].channelCount = 2; this.bus[b].channelCountMode = 'explicit';
      this.bus[b].connect(this.fade[b]);
    }
    this.clicks = [1760, 1175].map(f => {
      const b = ctx.createBuffer(1, F(0.05), SR), x = b.getChannelData(0);
      for (let i = 0; i < x.length; i++) x[i] = 0.7 * Math.sin(2 * Math.PI * f * i / SR) * Math.exp(-i / SR * 90);
      return b;
    });
    this.route(); this.setBusVol('band', this.vols.band); this.setBusVol('cue', this.vols.cue);
    if (this.song) this.buildStrips();
    ctx.onstatechange = () => { if (this.playing && ctx.state !== 'running') this.oninterrupt?.(); };
    // Runs off the worker-free timer; a 4 s horizon tolerates background-tab throttling.
    setInterval(() => this.pump(), 150);
  }

  get maxOutputs() { return this.ctx?.destination.maxChannelCount || 2; }

  /** stereo: everything everywhere. split: cues left, band right. quad: band on 1-2, cues on 3-4. */
  route(mode = this.mode) {
    this.mode = mode;
    if (!this.ctx) return;
    const { ctx, fade } = this, out = ctx.destination;
    this.outNodes?.forEach(n => n.disconnect()); this.outNodes = [];
    fade.band.disconnect(); fade.cue.disconnect();
    if (mode === 'quad' && this.maxOutputs < 4) mode = 'stereo';
    out.channelCount = mode === 'quad' ? 4 : 2;
    if (mode === 'stereo') { fade.band.connect(out); fade.cue.connect(out); return; }
    const m = ctx.createChannelMerger(mode === 'quad' ? 4 : 2); this.outNodes.push(m);
    [['cue', 0], ['band', 1]].forEach(([b, side]) => {
      if (mode === 'split') {
        const mono = ctx.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit';
        fade[b].connect(mono); mono.connect(m, 0, side); this.outNodes.push(mono);
      } else {
        const s = ctx.createChannelSplitter(2), at = b === 'band' ? 0 : 2;
        fade[b].connect(s); s.connect(m, 0, at); s.connect(m, 1, at + 1); this.outNodes.push(s);
      }
    });
    m.connect(out);
  }
  setBusVol(b, v) { this.vols[b] = v; this.bus?.[b].gain.setTargetAtTime(gainOf(v), this.ctx.currentTime, 0.015); }

  load(song) {
    this.stop(); this.song = song; this.loop = null; this.pos0 = startPos(song); cache.clear();
    if (this.ctx) this.buildStrips();
    this.preload();
  }
  /** Keep the audio at the top and at every marker warm so starts and jumps are instant. */
  preload() { for (const t of [0, ...this.song.sections.map(s => s.t)]) this.warm(F(t)); }
  warm(p) {   // only a head start: a failed read here is retried when the chunk is due, so never reject
    return Promise.all(this.song.tracks.map(t => {
      const i = Math.floor((p - XF - F(t.offset / 1000)) / CHUNK);
      return Promise.all([i, i + 1].filter(k => t.has[k]).map(k => pcm(t.id + ':' + k).catch(() => {})));
    }));
  }
  buildStrips() {
    this.strips.forEach(s => { s.gain.disconnect(); s.meter.disconnect(); }); this.strips.clear();
    for (const t of this.song.tracks) {
      const gain = this.ctx.createGain(), meter = this.ctx.createAnalyser();
      meter.fftSize = 1024; gain.connect(meter); gain.connect(this.bus[t.bus]);
      this.strips.set(t.id, { gain, meter, buf: new Float32Array(1024) });
    }
    this.mix(true);
  }
  /** Apply faders, mutes and solos. */
  mix(now) {
    if (!this.ctx || !this.song) return;
    for (const t of this.song.tracks) {
      const g = this.strips.get(t.id)?.gain.gain; if (!g) continue;
      const v = audible(t, this.song.tracks) ? gainOf(t.vol) : 0;
      now ? g.value = v : g.setTargetAtTime(v, this.ctx.currentTime, 0.012);
    }
  }
  /** Tracks, routing, tempo or offsets changed: rebuild and carry on from the same spot. */
  async refresh() {
    const p = this.position, was = this.playing;
    if (was) this.stop();
    if (this.ctx) this.buildStrips();
    this.pos0 = Math.max(startPos(this.song), was ? p : p < 0 ? startPos(this.song) : p);
    if (was) await this.play();
  }
  level(id) {
    const s = this.strips.get(id); if (!s) return 0;
    s.meter.getFloatTimeDomainData(s.buf);
    let m = 0; for (const x of s.buf) { const a = Math.abs(x); if (a > m) m = a; }
    return m;
  }

  get now() { return Math.ceil(this.ctx.currentTime * SR); }
  get current() { const n = this.now; return this.segs.findLast(s => s.t0 <= n) || this.segs[0]; }
  /** Song position in seconds. */
  get position() {
    if (!this.playing || !this.segs.length) return this.pos0;
    const s = this.current;
    return Math.max(s.p0, s.p0 + this.now - s.t0) / SR;
  }
  /** Position actually reaching the speakers, for drawing. */
  get heard() {
    if (!this.playing) return this.pos0;
    const lag = F(this.ctx.outputLatency || this.ctx.baseLatency || 0), n = this.now - lag, s = this.segs.findLast(x => x.t0 <= n) || this.segs[0];
    return s ? Math.max(s.p0, s.p0 + n - s.t0) / SR : this.pos0;
  }

  async play() {
    this.init();
    if (this.playing || !this.song) return;
    const my = ++this.token;
    const resumed = this.ctx.resume();
    if (this.pos0 >= duration(this.song) - 0.05) this.pos0 = startPos(this.song);
    await Promise.all([resumed, this.warm(F(this.pos0))]);
    if (my !== this.token) return;
    for (const f of Object.values(this.fade)) { f.gain.cancelScheduledValues(0); f.gain.value = 1; }
    this.playing = true; this.fading = false;
    this.open(this.now + LEAD, F(this.pos0), 0);
    this.pump(); this.onstate?.();
  }
  stop() {
    this.token++;
    if (!this.playing) return;
    this.pos0 = this.position; this.playing = false; this.fading = false; this.pending = null;
    this.segs.forEach(s => this.kill(s)); this.segs = [];
    this.onstate?.();
  }
  seek(pos) { this.pos0 = pos; this.onstate?.(); }

  open(t0, p0, xf = XF) {
    const g = new Map(), t = this.ctx, a = (t0 - xf) / SR;
    for (const [id, s] of this.strips) {
      const n = t.createGain(); n.connect(s.gain); g.set(id, n);
      if (xf) { n.gain.setValueAtTime(0, 0); n.gain.setValueAtTime(0, Math.max(0, a)); n.gain.linearRampToValueAtTime(1, t0 / SR); }
    }
    const seg = { t0, p0, from: t0 - xf, g, src: new Set(), cur: new Map(), beat: null, dead: false, limit: Infinity };
    this.segs.push(seg); this.bound(seg);
    return seg;
  }
  /** Where this segment ends: the loop point, if it lies ahead of us. */
  bound(seg) {
    const end = this.loop && F(this.loop.b);
    seg.next = null;
    seg.limit = end && seg.p0 < end && (seg.t0 > this.now || seg.p0 + this.now - seg.t0 < end - XF * 4) ? end : Infinity;
  }
  fadeOut(seg, T) {
    for (const n of seg.g.values()) { n.gain.setValueAtTime(1, (T - XF) / SR); n.gain.linearRampToValueAtTime(0, T / SR); }
  }
  kill(seg) {
    seg.dead = true; const t = this.ctx.currentTime;
    for (const n of seg.g.values()) { const v = n.gain.value; n.gain.cancelScheduledValues(0); n.gain.setValueAtTime(v, t); n.gain.linearRampToValueAtTime(0, t + 0.012); }
    seg.src.forEach(s => { try { s.stop(t + 0.015); } catch {} });
    setTimeout(() => seg.g.forEach(n => n.disconnect()), 200);
  }
  /** Drop everything queued after the segment that is sounding now. */
  reclaim() {
    const cur = this.current;
    this.segs.filter(s => s.t0 > cur.t0).forEach(s => this.kill(s));
    this.segs = this.segs.filter(s => s.t0 <= cur.t0);
    this.pending = null;
    if (cur.t0 <= this.now) for (const n of cur.g.values()) { n.gain.cancelScheduledValues(0); n.gain.setValueAtTime(1, this.ctx.currentTime); }
    this.bound(cur);
    return cur;
  }

  setLoop(range) { this.loop = range; if (this.playing) { this.reclaim(); this.pump(); } }

  /** Jump while playing. when: 'now' | 'bar' | 'section' */
  async jump(pos, when = 'bar', tag = null) {
    if (!this.playing) return this.seek(pos);
    const my = this.jumpToken = {}, tok = this.token;
    await this.warm(F(pos));
    if (my !== this.jumpToken || tok !== this.token) return;
    const cur = this.reclaim(), here = this.position, soonest = this.now + LEAD;
    const toClock = p => cur.t0 + F(p) - cur.p0;
    let at = soonest;
    if (when === 'bar') { let b = nextBar(this.song, here); while (toClock(b) < soonest) b += barLen(this.song); at = toClock(b); }
    if (when === 'section') {
      const i = sectionAt(this.song, here), e = i < 0 ? this.song.sections[0]?.t ?? duration(this.song) : sectionEnd(this.song, i);
      at = Math.max(soonest, toClock(e));
    }
    at = Math.max(soonest, Math.min(at, toClock(duration(this.song))));
    cur.limit = cur.p0 + at - cur.t0; cur.next = true;
    this.fadeOut(cur, at);
    this.open(at, F(pos)); this.pending = { tag, at };
    this.pump(); this.onstate?.();
  }

  async fadeStop(sec = 4) {
    if (!this.playing || this.fading) return;
    this.fading = true; const t = this.ctx.currentTime, my = this.token;
    for (const f of Object.values(this.fade)) { f.gain.setValueAtTime(1, t); f.gain.linearRampToValueAtTime(0, t + sec); }
    this.onstate?.();
    setTimeout(() => { if (my === this.token) this.stop(); }, sec * 1000 + 50);
  }

  pump() {
    if (!this.playing) return;
    const now = this.now, cur = this.current;
    this.segs = this.segs.filter(s => { if (s.t0 >= cur.t0) return true; if (now < cur.t0 + SR / 2) return true; this.kill(s); return false; });
    if (this.pending && now >= this.pending.at) { this.pending = null; this.onstate?.(); }
    for (let i = 0; i < this.segs.length; i++) {
      const seg = this.segs[i];
      this.fill(seg, now);
      if (seg.limit < Infinity && !seg.next && this.loop) {           // loop boundary coming up
        const T = seg.t0 + seg.limit - seg.p0;
        if (T < now + HORIZON) { seg.next = true; this.fadeOut(seg, T); this.open(T, F(this.loop.a)); }
      }
    }
    if (cur.limit === Infinity && cur.p0 + now - cur.t0 >= F(duration(this.song))) {
      this.stop(); this.pos0 = startPos(this.song); this.onended?.();
    }
  }

  fill(seg, now) {
    const upTo = Math.min(seg.limit, seg.p0 + now + HORIZON - seg.t0), from = seg.p0 - (seg.t0 - seg.from);
    for (const t of this.song.tracks) {
      if (t.click) { this.fillClicks(seg, t, upTo, now); continue; }
      const off = F(t.offset / 1000);
      let i = seg.cur.get(t.id) ?? Math.max(0, Math.floor((from - off) / CHUNK));
      for (; i < t.has.length && off + i * CHUNK < upTo; i++) if (t.has[i]) this.place(seg, t, i, off + i * CHUNK);
      seg.cur.set(t.id, i);
    }
  }
  async place(seg, t, i, pos) {
    let data;
    try { data = await pcm(t.id + ':' + i); } catch (e) { console.error(e); }
    if (!data) { this.onmissing?.(t); return; }
    if (seg.dead) return;
    const x = new Int16Array(data), len = x.length / t.ch, b = this.ctx.createBuffer(t.ch, len, SR);
    for (let c = 0; c < t.ch; c++) { const y = b.getChannelData(c), o = c * len; for (let k = 0; k < len; k++) y[k] = x[o + k] / 32767; }
    this.start(seg, t, b, pos);
  }
  start(seg, t, b, pos) {
    const at = seg.t0 + pos - seg.p0, first = Math.max(at, seg.from, this.now + 256), skip = first - at;  // late data joins in time, not late
    if (skip >= b.length) return;
    const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(seg.g.get(t.id));
    s.onended = () => { seg.src.delete(s); s.disconnect(); };
    seg.src.add(s); s.start(first / SR, skip / SR);
  }
  fillClicks(seg, t, upTo, now) {
    const song = this.song, bl = beatLen(song) * SR, fb = song.firstBeat * SR + t.offset / 1000 * SR, end = F(duration(song));
    let n = seg.beat ?? Math.ceil((seg.p0 - fb) / bl - 1e-4);
    for (; Math.round(fb + n * bl) < Math.min(upTo, end); n++)
      this.start(seg, t, this.clicks[((n % song.beats) + song.beats) % song.beats ? 1 : 0], Math.round(fb + n * bl));
    seg.beat = n;
  }
}
