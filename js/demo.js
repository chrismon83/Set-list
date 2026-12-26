// A short synthesised song so the app opens with something to play.
import { SR } from './music.js';
import { newSong, clickTrack, storeTrack } from './import.js';

export async function demoSong() {
  const bpm = 96, beat = 60 / bpm, bar = beat * 4, bars = 24, N = Math.round(bars * bar * SR);
  const song = Object.assign(newSong('Demo song'), { bpm, key: 'D', countIn: 1, tempoSet: true, demo: true });
  song.sections = [['Intro', 0], ['Verse', 4], ['Chorus', 12], ['Outro', 20]].map(([name, b], i) => ({ id: 'd' + i, name, t: b * bar }));
  const hz = m => 440 * 2 ** ((m - 69) / 12), chords = [[50, 54, 57], [45, 49, 52], [47, 50, 54], [43, 47, 50]];
  const track = () => new Float32Array(N);
  const note = (x, t, len, f, amp, wave, att = 0.005, rel = 0.08) => {
    const a = Math.round(t * SR), n = Math.min(N - a, Math.round((len + rel) * SR));
    for (let i = 0; i < n; i++) { const s = i / SR; x[a + i] += amp * wave(f * s, s) * Math.min(1, s / att) * Math.min(1, Math.max(0, (len + rel - s) / rel)); }
  };
  const sin = p => Math.sin(2 * Math.PI * p), soft = p => sin(p) + 0.35 * sin(2 * p) + 0.15 * sin(3 * p);
  const drums = track(), bass = track(), keys = track(), padL = track(), padR = track(), guide = track();
  const hit = (t, len, fn) => { const a = Math.round(t * SR); for (let i = 0; i < len * SR && a + i < N; i++) drums[a + i] += fn(i / SR); };
  const noise = () => Math.random() * 2 - 1;
  for (let b = 0; b < bars; b++) {
    const t = b * bar, c = chords[b % 4], big = b >= 12 && b < 20, sparse = b < 4 || b >= 20;
    if (!sparse) for (let q = 0; q < 8; q++) {
      const s = t + q * beat / 2;
      if (q === 0 || q === 5 || (big && q === 3)) hit(s, 0.35, u => 0.75 * Math.sin(2 * Math.PI * (48 * u + 5 * (1 - Math.exp(-u * 30)))) * Math.exp(-u * 11));
      if (q === 2 || q === 6) hit(s, 0.22, u => (0.32 * noise() + 0.25 * Math.sin(2 * Math.PI * 190 * u)) * Math.exp(-u * 20));
      hit(s, 0.06, u => 0.1 * noise() * Math.exp(-u * 70));
    }
    if (b >= 4) for (let q = 0; q < (sparse ? 1 : 8); q++) note(bass, t + q * beat / 2, sparse ? bar * 0.9 : beat * 0.38, hz(c[0] - 12), 0.3, soft);
    for (const [q, m] of (big ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 2, 4, 6]).map((q, i) => [q, c[i % 3] + 12 + (i > 3 ? 12 : 0)]))
      note(keys, t + q * beat / 2, beat * 0.4, hz(m + 12), 0.14, (p, s) => soft(p) * Math.exp(-s * 3), 0.003, 0.3);
    c.forEach((m, i) => { note(i % 2 ? padL : padR, t, bar, hz(m + 12), 0.08, soft, 0.4, 0.3); note(padL, t, bar, hz(m + 12) * 1.003, 0.05, soft, 0.4, 0.3); note(padR, t, bar, hz(m + 12) * 0.997, 0.05, soft, 0.4, 0.3); });
    if ([3, 11, 19].includes(b)) for (let q = 0; q < 4; q++) note(guide, t + q * beat, 0.12, 660 + q * 110, 0.4, sin);
  }
  song.tracks = [clickTrack(), await storeTrack('Guide tones', [guide], { role: 'guide' }), await storeTrack('Drums', [drums]),
    await storeTrack('Bass', [bass]), await storeTrack('Keys', [keys]), await storeTrack('Pad', [padL, padR])];
  return song;
}
