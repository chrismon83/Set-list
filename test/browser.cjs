// Drives the real app in Chromium: node test/browser.cjs [screenshot dir]
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), assert = require('assert');
const root = path.join(__dirname, '..'), shots = process.argv[2], SR = 44100;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/json' };
const srv = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) return r.writeHead(404).end(); r.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain' }).end(fs.readFileSync(f)); });
function wav(sec, fn, sr = SR) { const n = Math.round(sec * sr), b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(fn(i / sr) * 32767), 44 + i * 2); return b; }
function zip(files) {
  const parts = [], dir = []; let off = 0;
  for (const [name, data] of files) { const c = zlib.deflateRawSync(data), l = Buffer.alloc(30), d = Buffer.alloc(46), crc = 0; l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(crc, 14); l.writeUInt32LE(c.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(name.length, 26);
    d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(8, 10); d.writeUInt32LE(c.length, 20); d.writeUInt32LE(data.length, 24); d.writeUInt16LE(name.length, 28); d.writeUInt32LE(off, 42);
    parts.push(l, Buffer.from(name), c); dir.push(d, Buffer.from(name)); off += 30 + name.length + c.length; }
  const D = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(D.length, 12); e.writeUInt32LE(off, 16); return Buffer.concat([...parts, D, e]);
}
// Each part gets its own browser profile, so they run side by side.
async function run(part, url, br) {
  const page = await (await br.newContext({ viewport: { width: 1180, height: 760 } })).newPage(), errs = [];
  page.on('pageerror', e => errs.push(e.stack)); page.on('console', m => m.type() === 'error' && !/ERR_|Failed to load/.test(m.text()) && errs.push(m.text()));
  const wait = ms => page.waitForTimeout(ms), pos = () => page.evaluate(() => app.eng.position), shot = async n => shots && page.screenshot({ path: path.join(shots, n + '.png') });
  await page.goto(url); await page.waitForFunction(() => window.app?.song, null, { timeout: 30000 });
  if (part === 'library') {
  assert.equal(await page.textContent('#title'), 'Demo song');
  assert(await pos() < 0, 'count-in starts before zero');
  await page.click('#play'); await wait(3500); assert(await pos() > 0.3); await shot('demo');
  await page.click('#play'); const p = await pos(); await wait(300); assert.equal(await pos(), p, 'paused');
  }

  // Mimic iOS cutting the storage connection, far more often than it really does.
  if (part === 'dropped') await page.evaluate(() => { window.drops = 0; let live; const real = IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction = function (...a) { live = this; return real.apply(this, a); }; setInterval(() => { if (live) { live.close(); live = null; drops++; } }, 100); });

  // Two copies of a file, one inverted, must cancel at every moment if stems are sample-locked.
  const saw = t => 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 331 * t), D = 24, bpm = 132;
  const click = t => { const u = (t - 0.25) % (60 / bpm); return t >= 0.25 && u < 0.03 ? 0.6 * Math.sin(2 * Math.PI * 1200 * u) : 0; };
  await page.setInputFiles('#files', { name: 'My Song.zip', mimeType: 'application/zip', buffer: zip([['My Song/01 My Song - Click.wav', wav(D, click)], ['My Song/02 My Song - Bass.wav', wav(D, saw)], ['My Song/03 My Song - EG 1.wav', wav(D, t => -saw(t))], ['__MACOSX/._x.wav', Buffer.from('x')]]) });
  await page.waitForFunction(() => app.song.title === 'My Song');
  const s = await page.evaluate(() => ({ bpm: app.song.bpm, fb: app.song.firstBeat, tr: app.song.tracks.map(t => [t.name, t.role, t.bus]) })); console.log(JSON.stringify(s));
  assert.equal(s.tr[1][0], 'Bass'); assert.equal(s.bpm, bpm); assert(Math.abs(s.fb - 0.25) < 0.005);
  assert.deepEqual(s.tr.map(t => t[1]), ['click', 'bass', 'guitar']); assert.equal(s.tr[0][2], 'cue');
  await page.evaluate(() => { const b = 60 / 132 * 4; app.song.sections = [0, 2, 4, 8].map((n, i) => ({ id: 's' + i, name: ['Intro', 'Verse', 'Chorus', 'Outro'][i], t: 0.25 + n * b })); });
  if (part === 'dropped') {
    assert(await page.evaluate(() => drops) > 2, 'connection was dropped during import');
    await page.click('#play'); await wait(3000); assert(await pos() > 2);
    const r = await page.evaluate(async () => { const { get } = await import('./js/db.js'); let ok = 0, all = 0; for (const t of app.song.tracks) for (let i = 0; i < t.has.length; i++) if (t.has[i]) { all++; if (await get('chunks', t.id + ':' + i)) ok++; } return [ok, all]; });
    console.log('dropped: chunks saved', r); assert(r[1] > 20 && r[0] === r[1]);
  } else if (part !== 'library') {
  await page.evaluate(async () => { // tap the band bus
    app.eng.init(); const c = app.eng.ctx; await c.audioWorklet.addModule(URL.createObjectURL(new Blob([`registerProcessor('tap',class extends AudioWorkletProcessor{process(i){if(i[0][0])this.port.postMessage(i[0][0].slice());return true}})`], { type: 'text/javascript' })));
    const n = new AudioWorkletNode(c, 'tap'); window.rec = []; n.port.onmessage = e => rec.push(e.data); app.eng.bus.band.connect(n); const z = c.createGain(); z.gain.value = 0; n.connect(z); z.connect(c.destination);
  });
  const measure = () => page.evaluate(() => { let peak = 0, step = 0, last = null; for (const b of rec) for (const v of b) { peak = Math.max(peak, Math.abs(v)); if (last !== null) step = Math.max(step, Math.abs(v - last)); last = v; } rec.length = 0; return { peak, step }; });
  if (part === 'jumps') {
  await page.click('#play'); await wait(2600);
  await page.evaluate(() => app.eng.jump(app.song.sections[2].t, 'bar', 2)); await wait(100); await shot('stems');
  await wait(2200); const c = await pos(), t2 = await page.evaluate(() => app.song.sections[2].t); assert(c > t2 && c < t2 + 2.4, 'jumped ' + c);
  await page.click('#loop'); await wait(9000); const l = await pos(), t3 = await page.evaluate(() => app.song.sections[3].t); assert(l >= t2 - 0.01 && l < t3, 'loop holds ' + l);
  await page.click('#loop'); await wait(300);
  let m = await measure(); console.log('inverted pair', m); assert(m.peak < 1e-3, 'stems drifted');
  } else {
  let m;
  // Solo one stem: the waveform must be present and never step harder than the sine itself does (no gaps or clicks).
  await page.evaluate(() => { app.eng.stop(); app.song.tracks[1].solo = true; app.eng.mix(true); app.eng.pos0 = 0; }); await wait(300); await measure();
  await page.click('#play'); await wait(500); await measure(); await wait(7000); m = await measure(); console.log('one stem', m); assert(m.peak > 0.5 && m.step < 0.022, 'gap or click in playback');
  await page.selectOption('#mode', 'split'); await wait(200); await page.click('#fade'); await wait(4300); assert(!await page.evaluate(() => app.eng.playing), 'fade stops');
  await page.evaluate(() => { app.eng.pos0 = 23.5; }); await page.click('#play'); await wait(1200); assert(!await page.evaluate(() => app.eng.playing), 'stops at end');

  }
  } else {
  // Export: the inverted pair cancels; split puts the click on the left only.
  const x = await page.evaluate(async () => { const { mixdown } = await import('./js/export.js'); app.song.tracks[1].solo = false; const o = {};
    for (const w of ['band', 'split']) { const b = new Int16Array(await (await mixdown(app.song, w, { band: 80, cue: 80 }, app.eng.clicks, () => {})).slice(44).arrayBuffer()); let L = 0, R = 0; for (let i = 0; i < b.length; i += 2) { L = Math.max(L, Math.abs(b[i])); R = Math.max(R, Math.abs(b[i + 1])); } o[w] = [L, R, b.length / 2 / 48000]; } return o; });
  console.log(x); assert(x.band[0] < 20 && x.split[0] > 10000 && x.split[1] < 20 && Math.abs(x.band[2] - D) < 0.01);

  await page.click('#edit'); await shot('settings'); await page.click('#dlg .acts .solid');
  await page.click('#mixer .nm'); await page.click('#dlg .acts .solid');
  await page.click('#setMenu'); await page.click('text=New set list'); await page.fill('#ask', 'Sunday'); await page.click('text=Create'); await page.click('#addLib'); await page.click('#dlg .list button'); await page.click('#dlg .acts .solid');
  assert.equal(await page.locator('#songs .song').count(), 1);
  await wait(500); await page.reload(); await page.waitForFunction(() => window.app?.song); assert.equal(await page.textContent('#title'), 'My Song'); assert.equal(await page.locator('#setPick option:checked').textContent(), 'Sunday');
  await page.setViewportSize({ width: 390, height: 780 }); await wait(300); await shot('phone');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('#menu'); await wait(300); await shot('phone-side');
  }
  assert.equal(errs.join('\n'), '', part); console.log(part, 'passed');
}
(async () => {
  await new Promise(r => srv.listen(0, r)); const url = `http://localhost:${srv.address().port}/`;
  const br = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  await Promise.all((process.env.PARTS || 'library,jumps,continuity,dropped').split(',').map(p => run(p, url, br)));
  console.log('ALL PASS'); await br.close(); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
