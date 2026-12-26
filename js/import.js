import * as db from './db.js';
import { SR, CHUNK, PEAKS_PER_SEC, uid, roleOf, cleanNames, detectTempo, ROLES } from './music.js';

export const AUDIO = /\.(wav|mp3|m4a|aac|aiff?|flac|ogg|opus|caf|mp4)$/i;

/** Slice decoded channels into 16-bit chunks on disk so playback never holds whole songs in memory. */
export async function storeTrack(name, chans, extra = {}) {
  const id = uid(), frames = chans[0].length, n = Math.ceil(frames / CHUNK);
  let stereo = chans.length > 1;
  if (stereo) {
    const [l, r] = chans; stereo = false;
    for (let i = 0; i < frames; i++) if (Math.abs(l[i] - r[i]) > 2e-5) { stereo = true; break; }
  }
  const ch = stereo ? chans.slice(0, 2) : [chans[0]];
  const has = new Uint8Array(n), step = SR / PEAKS_PER_SEC, peaks = new Uint8Array(Math.ceil(frames / step));
  try {
    let batch = [];
    for (let c = 0; c < n; c++) {
      const a = c * CHUNK, len = Math.min(CHUNK, frames - a), pcm = new Int16Array(len * ch.length);
      let loud = false;
      ch.forEach((x, k) => {
        for (let i = 0; i < len; i++) {
          const v = Math.max(-1, Math.min(1, x[a + i])), q = Math.round(v * 32767);
          if (q) { loud = true; pcm[k * len + i] = q; }
          const p = ((a + i) / step) | 0, m = Math.abs(v) * 255;
          if (m > peaks[p]) peaks[p] = m;
        }
      });
      if (loud) { has[c] = 1; batch.push([id + ':' + c, pcm.buffer]); }  // silent chunks cost nothing
      if (batch.length >= 16) { await db.putMany('chunks', batch); batch = []; }
    }
    if (batch.length) await db.putMany('chunks', batch);
  } catch (e) { await db.delTrack(id).catch(() => {}); throw e; }
  const role = extra.role || roleOf(name);
  return { id, name, role, bus: role === 'click' || role === 'guide' ? 'cue' : 'band', vol: 80, mute: false, solo: false,
    offset: 0, ch: ch.length, frames, has, peaks, ...extra };
}

export const clickTrack = () => ({ id: uid(), name: 'Click', role: 'click', bus: 'cue', click: true, vol: 70, mute: false, solo: false,
  offset: 0, ch: 1, frames: 0, has: new Uint8Array(0), peaks: new Uint8Array(0) });

export const newSong = title => ({ id: uid(), title, bpm: 120, beats: 4, firstBeat: 0, key: '', countIn: 0, end: 'stop', tracks: [], sections: [], created: Date.now() });

export const sortTracks = t => t.sort((a, b) => ROLES.findIndex(r => r[0] === a.role) - ROLES.findIndex(r => r[0] === b.role));

/** List a zip's audio entries; each is inflated only when it is read. */
export async function unzip(file) {
  const tailAt = Math.max(0, file.size - 65557), tail = new DataView(await file.slice(tailAt).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This zip file is damaged or incomplete.');
  const size = tail.getUint32(e + 12, true), at = tail.getUint32(e + 16, true);
  if (at === 0xffffffff) throw new Error('Zip files over 4 GB are not supported. Unzip it first.');
  const buf = await file.slice(at, at + size).arrayBuffer(), d = new DataView(buf), out = [];
  for (let p = 0; p + 46 <= d.byteLength && d.getUint32(p, true) === 0x02014b50;) {
    const method = d.getUint16(p + 10, true), csize = d.getUint32(p + 20, true), nl = d.getUint16(p + 28, true),
      skip = d.getUint16(p + 30, true) + d.getUint16(p + 32, true), off = d.getUint32(p + 42, true),
      name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl));
    p += 46 + nl + skip;
    if (!AUDIO.test(name) || /(^|\/)(__MACOSX|\._)/.test(name)) continue;
    out.push({ name, async arrayBuffer() {
      const h = new DataView(await file.slice(off, off + 30).arrayBuffer());
      const start = off + 30 + h.getUint16(26, true) + h.getUint16(28, true), blob = file.slice(start, start + csize);
      if (method === 0) return blob.arrayBuffer();
      if (method !== 8) throw new Error('Unsupported zip compression.');
      return new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    } });
  }
  return out;
}

/** Decode files one at a time into song.tracks. Returns names that failed. */
export async function importInto(song, files, progress) {
  const { title, names } = cleanNames(files.map(f => f.name)), failed = [];
  for (let i = 0; i < files.length; i++) {
    progress(names[i], i, files.length);
    let audio;
    try {
      audio = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await files[i].arrayBuffer());
    } catch (e) { console.warn(files[i].name, e); failed.push(names[i]); continue; }
    const chans = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c));
    const t = await storeTrack(names[i], chans);
    if (t.role === 'click' && !song.tempoSet) {
      const d = detectTempo(chans[0]);
      if (d) Object.assign(song, d, { tempoSet: true });
    }
    song.tracks.push(t);
  }
  return { title, failed };
}
