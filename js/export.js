import * as db from './db.js';
import { SR, CHUNK, gainOf, audible, beatLen, duration } from './music.js';

/** Mix the song at its current fader settings to a 16-bit WAV. what: 'band' | 'all' | 'split' */
export async function mixdown(song, what, vols, clicks, progress) {
  const total = Math.ceil(duration(song) * SR), tracks = song.tracks.filter(t => audible(t, song.tracks) && (what !== 'band' || t.bus === 'band'));
  const block = async at => {
    const n = Math.min(CHUNK, total - at), L = new Float32Array(n), R = new Float32Array(n);
    const add = (t, l, r, pos) => {                      // sum a clip that starts at song frame pos
      const g = gainOf(t.vol) * gainOf(vols[t.bus]), a = Math.max(0, pos - at), b = Math.min(n, pos + l.length - at);
      for (let i = a; i < b; i++) {
        const x = l[i + at - pos] * g, y = r[i + at - pos] * g;
        if (what === 'split') { if (t.bus === 'cue') L[i] += (x + y) / 2; else R[i] += (x + y) / 2; } else { L[i] += x; R[i] += y; }
      }
    };
    for (const t of tracks) {
      const off = Math.round(t.offset / 1000 * SR);
      if (t.click) {
        const bl = beatLen(song) * SR, fb = song.firstBeat * SR + off, len = clicks[0].length;
        for (let k = Math.floor((at - len - fb) / bl); ; k++) {
          const p = Math.round(fb + k * bl); if (p >= at + n) break; if (p < 0 || p + len <= at) continue;
          const c = clicks[((k % song.beats) + song.beats) % song.beats ? 1 : 0].getChannelData(0); add(t, c, c, p);
        }
        continue;
      }
      const first = Math.floor((at - off) / CHUNK);
      for (const i of [first, first + 1]) {
        if (!t.has[i]) continue;
        const x = new Int16Array(await db.get('chunks', t.id + ':' + i)), len = x.length / t.ch, l = new Float32Array(len);
        for (let k = 0; k < len; k++) l[k] = x[k] / 32767;
        let r = l;
        if (t.ch > 1) { r = new Float32Array(len); for (let k = 0; k < len; k++) r[k] = x[len + k] / 32767; }
        add(t, l, r, off + i * CHUNK);
      }
    }
    return [L, R];
  };
  let peak = 0;                                          // pass 1: find the peak so the file never clips
  for (let at = 0; at < total; at += CHUNK) {
    for (const c of await block(at)) for (const v of c) if (Math.abs(v) > peak) peak = Math.abs(v);
    progress(at / total / 2);
  }
  const g = 32767 * (peak > 0.99 ? 0.99 / peak : 1), parts = [header(total)];
  for (let at = 0; at < total; at += CHUNK) {
    const [L, R] = await block(at), o = new Int16Array(L.length * 2);
    for (let i = 0; i < L.length; i++) { o[2 * i] = Math.round(L[i] * g); o[2 * i + 1] = Math.round(R[i] * g); }
    parts.push(o); progress(0.5 + at / total / 2);
  }
  return new Blob(parts, { type: 'audio/wav' });
}

function header(frames) {
  const d = new DataView(new ArrayBuffer(44)), s = (o, t) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0))), bytes = frames * 4;
  s(0, 'RIFF'); d.setUint32(4, 36 + bytes, true); s(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 2, true);
  d.setUint32(24, SR, true); d.setUint32(28, SR * 4, true); d.setUint16(32, 4, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, bytes, true);
  return d.buffer;
}

const downloads = window.claude?.use ? window.claude.use('downloads').catch(() => null) : null;
export async function save(filename, data) {
  if (downloads) {
    const d = await downloads;
    if (!d) throw new Error('Downloads are not available in this view.');
    return d.save({ filename, data });
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
