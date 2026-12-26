// Shared constants and pure helpers. All audio positions inside the engine are integer frames at SR.
export const SR = 48000;
export const CHUNK = SR * 2;      // frames per stored audio chunk
export const PEAKS_PER_SEC = 20;

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const gainOf = v => (v / 80) ** 2;            // fader 0..100, 80 = 0 dB
export const dbOf = v => v ? (20 * Math.log10(gainOf(v))).toFixed(1) + ' dB' : 'Off';
export const beatLen = s => 60 / s.bpm;
export const barLen = s => beatLen(s) * s.beats;
export const startPos = s => s.countIn ? Math.min(0, s.firstBeat - s.countIn * barLen(s)) : 0;
export const audible = (t, tracks) => {
  const solo = tracks.some(x => x.bus === t.bus && x.solo);  // solo never silences the other bus
  return solo ? t.solo : !t.mute;
};
export const duration = s => Math.max(0, ...s.tracks.map(t => t.click ? 0 : t.frames / SR + (t.offset || 0) / 1000));
export const fmt = t => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(t) / 60)}:${String(Math.floor(Math.abs(t) % 60)).padStart(2, '0')}`;

export function sectionAt(song, pos) {
  let i = -1;
  song.sections.forEach((s, n) => { if (s.t <= pos + 0.02) i = n; });
  return i;
}
export const sectionEnd = (song, i) => song.sections[i + 1]?.t ?? duration(song);
/** Next bar line strictly after pos. */
export function nextBar(song, pos) {
  const b = barLen(song);
  return song.firstBeat + (Math.floor((pos - song.firstBeat) / b + 1e-6) + 1) * b;
}
export const snapBar = (song, pos) => Math.max(0, song.firstBeat + Math.round((pos - song.firstBeat) / barLen(song)) * barLen(song));

export const ROLES = [
  ['click', /\b(click|clk|metronome|metro)\b/i, '#f4efe6'],
  ['guide', /\b(guide|cues?|count|talkback)\b/i, '#c9bfae'],
  ['drums', /\b(drums?|kick|snare|toms?|overheads?|oh|hats?|cymbals?|kit)\b/i, '#ff6b4a'],
  ['percussion', /\b(perc\w*|loops?|shaker|tamb\w*|claps?)\b/i, '#ff9e5e'],
  ['bass', /\b(bass|sub)\b/i, '#e84a7f'],
  ['guitar', /\b(gtrs?|guitars?|eg ?\d*|ag ?\d*|acoustic|electric)\b/i, '#f2c14e'],
  ['keys', /\b(keys?|piano|organ|rhodes|wurli\w*|b3)\b/i, '#6fb7ff'],
  ['synth', /\b(synths?|pads?|arps?|lead synth|fx|ambien\w*)\b/i, '#a48bff'],
  ['strings', /\b(strings?|violins?|cello|orch\w*|brass|horns?)\b/i, '#58cfc0'],
  ['vocals', /\b(vox|vocals?|bgvs?|choir|lead|alto|tenor|soprano|harm\w*)\b/i, '#ff8fc7'],
  ['other', /./, '#a9a2ad'],
];
export const colorOf = role => (ROLES.find(r => r[0] === role) || ROLES.at(-1))[2];
export const roleOf = name => {
  const n = name.replace(/[_\-.()]+/g, ' ').replace(/([a-z])([A-Z\d])/g, '$1 $2');
  return ROLES.find(r => r[1].test(n))[0];
};

const SECTION_COLORS = [[/intro|count/i, '#8d7ab8'], [/pre/i, '#d98a3d'], [/verse/i, '#3f7fc4'], [/chorus|refrain|hook/i, '#d6483a'],
  [/bridge/i, '#b33f86'], [/inst|solo|turn|inter|break|vamp/i, '#2f938a'], [/tag|outro|end/i, '#77707f']];
export const sectionColor = n => (SECTION_COLORS.find(c => c[0].test(n)) || [0, '#6d6474'])[1];

/** Strip extensions and whatever leading text every file shares: "Song - 120bpm - Bass.wav" -> "Bass". */
export function cleanNames(files) {
  const base = files.map(f => f.split('/').pop().replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim())
    .map(b => b.replace(/^\d{1,2}[\s.\-]+(?=\S)/, ''));   // "01 - Click" -> "Click"
  let prefix = '';
  if (base.length > 1) {
    prefix = base.reduce((a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return a.slice(0, i); });
    prefix = prefix.slice(0, prefix.search(/[^\s\-.\])]*$/)); // back up to a word boundary
  }
  const title = prefix.replace(/[\s\-.(\[\d]+$/, '').trim();
  return { title, names: base.map(b => b.slice(prefix.length).trim() || b) };
}

/** Estimate tempo and first beat from a click track's samples. Returns null when it isn't click-like. */
export function detectTempo(x, sr = SR) {
  const hop = Math.round(sr * 0.002), n = Math.floor(x.length / hop), env = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) { const a = Math.abs(x[j]); if (a > m) m = a; }
    env[i] = m; if (m > max) max = m;
  }
  if (max < 0.005) return null;
  const on = [];
  let quiet = true;
  for (let i = 0; i < n; i++) {
    if (quiet && env[i] > max * 0.25) { on.push(i * hop / sr); quiet = false; i += 40; }
    else if (env[i] < max * 0.12) quiet = true;
  }
  if (on.length < 8) return null;
  const gaps = on.slice(1).map((t, i) => t - on[i]).sort((a, b) => a - b), med = gaps[gaps.length >> 1];
  if (gaps.filter(g => Math.abs(g - med) < 0.02).length < gaps.length * 0.6) return null;
  // least-squares fit of onset time against beat number
  let k = 0, c = 0, sk = 0, st = 0, skk = 0, skt = 0;
  on.forEach((t, i) => {
    if (i) k += Math.max(1, Math.round((t - on[i - 1]) / med));
    c++; sk += k; st += t; skk += k * k; skt += k * t;
  });
  let bpm = 60 / ((c * skt - sk * st) / (c * skk - sk * sk));
  while (bpm > 180) bpm /= 2;
  while (bpm < 45) bpm *= 2;
  if (Math.abs(bpm - Math.round(bpm)) < 0.06) bpm = Math.round(bpm);
  return { bpm: Math.round(bpm * 100) / 100, firstBeat: Math.round(on[0] * 1000) / 1000 };
}
