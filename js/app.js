import * as db from './db.js';
import { Engine } from './engine.js';
import { importInto, newSong, clickTrack, sortTracks, unzip, AUDIO } from './import.js';
import { mixdown, save } from './export.js';
import { demoSong } from './demo.js';
import { uid, fmt, duration, dbOf, beatLen, barLen, startPos, sectionAt, sectionEnd, snapBar, colorOf, sectionColor, ROLES, PEAKS_PER_SEC, detectTempo, SR, audible } from './music.js';

const $ = id => document.getElementById(id), eng = new Engine(), songs = new Map();
let sets = [], ui = { set: '', song: '', quant: 'bar', mode: 'stereo', band: 80, cue: 80 }, song = null, queued = null, editing = false, ordering = false, busy = false;

const ICONS = { menu: 'M3 5h18v3H3zm0 5.5h18v3H3zM3 16h18v3H3z', dots: 'M5 10a2 2 0 100 4 2 2 0 000-4zm7 0a2 2 0 100 4 2 2 0 000-4zm7 0a2 2 0 100 4 2 2 0 000-4z',
  gear: 'M4 6h8a3 3 0 016 0h2v2h-2a3 3 0 01-6 0H4zm0 10h2a3 3 0 016 0h8v2h-8a3 3 0 01-6 0H4z', play: 'M6 3l15 9-15 9z', pause: 'M5 3h5v18H5zm9 0h5v18h-5z',
  prev: 'M5 4h3v16H5zM20 4v16L9 12z', next: 'M16 4h3v16h-3zM4 4l11 8L4 20z', start: 'M12 5V1L6 6.500l6 5.500V8a6 6 0 11-6 6H3a9 9 0 109-9z', up: 'M12 6l8 10H4z', down: 'M12 18L4 8h16z', x: 'M6 4l6 6 6-6 2 2-6 6 6 6-2 2-6-6-6 6-2-2 6-6-6-6z' };
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICONS[n]); s.append(p); return s; };
/** Tiny element builder; strings always become text, never markup. */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k === 'c' ? e.style.setProperty('--c', v) : k.includes('-') ? e.setAttribute(k, v) : e[k] = v;
  e.append(...kids.flat().filter(k => k != null && k !== false)); return e;
}
const btn = (text, onclick, className = '') => h('button', { type: 'button', onclick, className }, text);
const ibtn = (i, label, onclick, disabled = false) => h('button', { type: 'button', className: 'icon', onclick, disabled, 'aria-label': label }, icon(i));

let toastT;
function toast(t) { $('toast').textContent = t; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 3500); }

// ---- saving ----
const timers = {};
function later(key, fn) { clearTimeout(timers[key]?.t); const run = () => { delete timers[key]; fn().catch(e => { console.error(e); toast('Could not save. Storage may be full.'); }); }; timers[key] = { t: setTimeout(run, 300), run }; }
const saveSong = (s = song) => later(s.id, async () => { if (songs.has(s.id)) await db.put('songs', s.id, s); });
const saveUI = () => later('ui', () => db.put('kv', 'ui', ui));
const saveSets = () => later('sets', () => db.put('kv', 'sets', sets));
addEventListener('pagehide', () => Object.values(timers).forEach(t => { clearTimeout(t.t); t.run(); }));

// ---- dialogs (native prompt and confirm are unavailable in some hosts) ----
const dlg = $('dlg');
let onclose = null;
// close fires late, so ignore it if another dialog has already opened
dlg.addEventListener('close', () => { if (dlg.open) return; const f = onclose; onclose = null; f?.(); });
dlg.addEventListener('click', e => { if (e.target === dlg && !busy) dlg.close(); });
dlg.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
function modal(title, body, acts = [btn('Done', () => dlg.close(), 'solid')], done = null) {
  dlg.replaceChildren(h('h2', {}, title), h('div', { className: 'body' }, body), h('div', { className: 'acts' }, acts));
  if (!dlg.open) dlg.showModal();
  onclose = done;
}
function ask(title, { value, text, ok = 'Save' } = {}) {
  return new Promise(res => {
    let out = null;
    const inp = value === undefined ? null : h('input', { type: 'text', value, id: 'ask', 'aria-label': title });
    const go = () => { out = inp ? inp.value.trim() || null : true; dlg.close(); };
    if (inp) inp.onkeydown = e => { if (e.key === 'Enter') go(); };
    modal(title, [text && h('p', {}, text), inp], [btn('Cancel', () => dlg.close()), btn(ok, go, 'solid')], () => res(out));
    inp?.select();
  });
}
const field = (label, input, cls = '') => h('label', { className: cls }, label, input);
const num = (id, value, on, a = {}) => h('input', { type: 'number', id, value, inputMode: 'decimal', ...a, onchange: e => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= (a.min ?? -Infinity) && v <= (a.max ?? Infinity)) on(v); else e.target.value = value; } });
const pick = (id, value, opts, on) => { const s = h('select', { id, onchange: e => on(e.target.value) }, opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; return s; };

// ---- set lists ----
const curSet = () => sets.find(s => s.id === ui.set);
const listed = () => curSet() ? curSet().songs.map(id => songs.get(id)).filter(Boolean) : [...songs.values()].sort((a, b) => a.created - b.created);

function renderSide() {
  $('setPick').replaceChildren(h('option', { value: '' }, 'All songs'), ...sets.map(s => h('option', { value: s.id }, s.name)));
  $('setPick').value = ui.set; $('addLib').hidden = !curSet();
  const l = listed(), set = curSet();
  $('songs').replaceChildren(...l.map((s, i) => h('li', {},
    h('button', { type: 'button', className: 'song' + (s === song ? ' cur' : '') + (s.id === queued ? ' up' : ''), onclick: () => choose(s.id) },
      h('span', { className: 'name' }, s.title), h('span', { className: 'len' }, fmt(duration(s))),
      h('small', {}, s.id === queued ? 'Up next' : [s.key, s.bpm + ' bpm'].filter(Boolean).join(', '))),
    ordering && set && [ibtn('up', 'Move up', () => move(i, -1), !i), ibtn('down', 'Move down', () => move(i, 1), i === l.length - 1),
      ibtn('x', 'Remove from set', () => { set.songs = l.filter(x => x !== s).map(x => x.id); saveSets(); renderSide(); })])));
  if (!l.length) $('songs').append(h('li', { className: 'hint' }, set ? 'This set is empty.' : 'No songs yet.'));
}
function move(i, d) { const ids = listed().map(s => s.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; curSet().songs = ids; saveSets(); renderSide(); }
$('setPick').onchange = e => { ui.set = e.target.value; ordering = false; saveUI(); renderSide(); };
$('setMenu').onclick = () => {
  const s = curSet();
  modal(s ? s.name : 'All songs', h('div', { className: 'list' },
    btn('New set list', async () => { dlg.close(); const name = await ask('New set list', { value: 'Sunday', ok: 'Create' }); if (!name) return; const n = { id: uid(), name, songs: [] }; sets.push(n); ui.set = n.id; saveSets(); saveUI(); renderSide(); }),
    s && [btn(ordering ? 'Finish reordering' : 'Reorder or remove songs', () => { ordering = !ordering; dlg.close(); renderSide(); }),
      btn('Rename', async () => { dlg.close(); const n = await ask('Rename set list', { value: s.name }); if (n) { s.name = n; saveSets(); renderSide(); } }),
      btn('Delete set list', async () => { dlg.close(); if (await ask('Delete ' + s.name + '?', { text: 'The songs stay in your library.', ok: 'Delete' })) { sets = sets.filter(x => x !== s); ui.set = ''; ordering = false; saveSets(); saveUI(); renderSide(); } })]));
};
$('addLib').onclick = () => {
  const set = curSet(), draw = () => { const rest = [...songs.values()].filter(s => !set.songs.includes(s.id));
    modal('Add to ' + set.name, rest.length ? h('div', { className: 'list' }, rest.map(s => btn(s.title, () => { set.songs.push(s.id); saveSets(); renderSide(); draw(); }))) : h('p', {}, 'Every song in your library is already in this set.')); };
  draw();
};

// ---- choosing songs ----
function choose(id) {
  if (id === song?.id) { queued = null; renderSide(); side(false); return; }
  if (eng.playing) { queued = queued === id ? null : id; renderSide(); if (queued) toast(songs.get(id).title + ' is up next. Press Next to go now.'); return; }  // never cut a live song on a stray tap
  open(id); side(false);
}
function open(id, play = false) {
  song = songs.get(id) || null; queued = null; ui.song = id; saveUI();
  if (song) { eng.load(song); if (play) eng.play().catch(fail); }
  render();
}
const upcoming = () => { if (queued) return queued; const l = listed(), i = l.indexOf(song); return l[i + 1]?.id; };
function step(d) {
  const l = listed(), i = l.indexOf(song), id = d > 0 ? upcoming() : l[i - 1]?.id;
  if (!id) return toast(d > 0 ? 'This is the last song.' : 'This is the first song.');
  open(id, eng.playing);
}
eng.onended = () => { if (song.end === 'next' && upcoming()) open(upcoming(), true); else if (queued) open(queued); };
eng.onstate = () => { renderTransport(); wake(); };
eng.oninterrupt = () => { eng.stop(); toast('Playback was interrupted by the device.'); };
let missed = 0;
eng.onmissing = t => { if (Date.now() - missed > 5000) { missed = Date.now(); toast('Audio for ' + t.name + ' is missing. Import it again.'); } };
const fail = e => { console.error(e); toast('Could not start audio: ' + e.message); };

let lock = null;
async function wake() {
  try { if (eng.playing && !lock) { lock = await navigator.wakeLock?.request('screen'); lock?.addEventListener('release', () => lock = null); } else if (!eng.playing) { lock?.release(); lock = null; } } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

// ---- rendering ----
function render() { renderSide(); renderHead(); renderSections(); renderMixer(); renderTransport(); }
function renderHead() {
  $('title').textContent = song?.title || 'Set list';
  $('meta').textContent = song ? [song.key && 'Key of ' + song.key, song.bpm + ' bpm', song.beats + ' beats a bar'].filter(Boolean).join(', ') : '';
  $('edit').hidden = $('clock').hidden = $('arr').hidden = !song;
}
function renderTransport() {
  $('play').replaceChildren(icon(eng.playing ? 'pause' : 'play')); $('play').setAttribute('aria-label', eng.playing ? 'Pause' : 'Play');
  for (const id of ['play', 'toStart', 'loop', 'prev', 'next']) $(id).disabled = !song;
  $('fade').disabled = !eng.playing || eng.fading; $('loop').className = eng.loop ? 'on' : '';
  $('loop').setAttribute('aria-pressed', !!eng.loop);
  markSections();
}
function renderSections() {
  if (!song) return $('sections').replaceChildren();
  $('sections').replaceChildren(...song.sections.map((s, i) => h('button', { type: 'button', c: sectionColor(s.name), onclick: () => editing ? editSection(s) : goSection(i) }, s.name)),
    h('button', { type: 'button', className: 'tool', onclick: () => editSection(null) }, song.sections.length ? 'Add' : 'Add a section at the playhead'),
    ...(song.sections.length ? [h('button', { type: 'button', className: 'tool' + (editing ? ' on' : ''), onclick: () => { editing = !editing; renderSections(); } }, editing ? 'Tap a section to edit' : 'Edit')] : []));
  lastSec = null; drawBase();
}
let lastSec = null;
function markSections() {
  if (!song) return;
  const i = sectionAt(song, eng.heard), w = eng.pending?.tag ?? -1, k = i + '/' + w; if (k === lastSec) return; lastSec = k;
  [...$('sections').children].slice(0, song.sections.length).forEach((b, n) => {
    b.classList.toggle('here', n === i); b.classList.toggle('wait', n === w);
    if (n === i) { const p = $('sections'), x = b.offsetLeft - p.offsetLeft; if (x < p.scrollLeft || x + b.offsetWidth > p.scrollLeft + p.clientWidth) p.scrollLeft = x - 20; }
  });
}
function goSection(i) {
  const s = song.sections[i];
  if (eng.loop) eng.loop = { a: s.t, b: sectionEnd(song, i) };   // an active loop follows you to the new section
  eng.jump(s.t, ui.quant, i).catch(fail);
}
$('loop').onclick = () => {
  if (eng.loop) eng.setLoop(null);
  else { const i = sectionAt(song, eng.position); eng.setLoop({ a: i < 0 ? 0 : song.sections[i].t, b: i < 0 ? song.sections[0]?.t || duration(song) : sectionEnd(song, i) }); toast('Looping ' + (song.sections[i]?.name || 'this part')); }
  renderTransport();
};

function editSection(s) {
  const isNew = !s, bar = () => Math.round((s.t - song.firstBeat) / barLen(song)) + 1;
  s ||= { id: uid(), name: 'Verse', t: snapBar(song, Math.max(0, eng.position)) };
  const commit = () => { if (!song.sections.includes(s)) song.sections.push(s); song.sections.sort((a, b) => a.t - b.t); if (eng.loop) eng.setLoop(null); saveSong(); renderSections(); renderTransport(); if (song) eng.preload(); };
  const name = h('input', { type: 'text', id: 'secName', value: s.name });
  const time = num('secBar', bar(), v => { }, { min: 0, step: 1 });
  modal(isNew ? 'New section' : 'Edit section', [
    h('div', { className: 'chips' }, ['Intro', 'Verse 1', 'Verse 2', 'Pre-chorus', 'Chorus', 'Bridge', 'Instrumental', 'Tag', 'Outro'].map(n => btn(n, () => name.value = n))),
    h('div', { className: 'fields' }, field('Name', name), field('Starts at bar', time))],
  [!isNew && btn('Delete', () => { song.sections = song.sections.filter(x => x !== s); if (eng.loop) eng.setLoop(null); saveSong(); renderSections(); renderTransport(); dlg.close(); }),
    btn('Cancel', () => dlg.close()),
    btn(isNew ? 'Add' : 'Save', () => { s.name = name.value.trim() || 'Section'; const b = parseFloat(time.value); if (Number.isFinite(b) && b !== bar()) s.t = song.firstBeat + (b - 1) * barLen(song); s.t = Math.max(0, Math.min(s.t, Math.max(0, duration(song) - 0.1))); commit(); dlg.close(); }, 'solid')]);
}

let meters = [];
function strip({ name, color, vol, on, onname, extra, id, off }) {
  const label = h('div', { className: 'db' }, dbOf(vol)), m = h('i');
  const f = h('input', { type: 'range', min: 0, max: 100, value: vol, id: 'f-' + id, 'aria-label': name + ' volume', oninput: e => { label.textContent = dbOf(+e.target.value); on(+e.target.value); }, ondblclick: e => { e.target.value = 80; e.target.oninput(e); } });
  meters.push([id, m, 0]);
  return h('div', { className: 'strip' + (off ? ' off' : ''), c: color }, onname ? h('button', { type: 'button', className: 'nm', onclick: onname, 'aria-label': name + ' settings' }, name) : h('div', { className: 'nm master' }, name),
    h('div', { className: 'fad' }, f, h('div', { className: 'met' }, m)), label, extra || h('div'));
}
function renderMixer() {
  meters = [];
  if (!song) return $('mixer').replaceChildren(h('div', { className: 'empty' }, h('h2', {}, 'Import your first song'), h('p', {}, 'Pick the click, guide and every stem together. They are lined up from the start and named from their file names.'), btn('Choose files', () => chooseFiles(null), 'solid'), btn('Load the demo song', loadDemo)));
  const x = $('mixer').scrollLeft;
  $('mixer').replaceChildren(
    ...song.tracks.map(t => {
      const toggle = (k, cls, text, word) => h('button', { type: 'button', className: cls + (t[k] ? ' on' : ''), 'aria-label': word + ' ' + t.name, 'aria-pressed': t[k], onclick: () => { t[k] = !t[k]; eng.mix(); saveSong(); renderMixer(); } }, text);
      return strip({ id: t.id, name: t.name, color: colorOf(t.role), vol: t.vol, off: !audible(t, song.tracks), on: v => { t.vol = v; eng.mix(); saveSong(); }, onname: () => editTrack(t), extra: h('div', { className: 'ms' }, toggle('mute', 'mute', 'M', 'Mute'), toggle('solo', 'solo', 'S', 'Solo')) });
    }),
    h('button', { type: 'button', className: 'plus', onclick: () => chooseFiles(song) }, 'Add stems'),
    strip({ id: 'cue', name: 'Click and guide', color: '#f4efe6', vol: ui.cue, on: v => { ui.cue = v; eng.setBusVol('cue', v); saveUI(); } }),
    strip({ id: 'band', name: 'Band', color: '#ff5b45', vol: ui.band, on: v => { ui.band = v; eng.setBusVol('band', v); saveUI(); } }));
  $('mixer').scrollLeft = x;
}

function editTrack(t) {
  const upd = re => { saveSong(); renderMixer(); drawBase(); if (re) eng.refresh().catch(fail); };
  modal(t.name, h('div', { className: 'fields' },
    field('Name', h('input', { type: 'text', id: 'tName', value: t.name, onchange: e => { t.name = e.target.value.trim() || t.name; upd(); } }), 'wide'),
    field('Type', pick('tRole', t.role, ROLES.map(r => [r[0], r[0][0].toUpperCase() + r[0].slice(1)]), v => { t.role = v; sortTracks(song.tracks); upd(); })),
    field('Goes to', pick('tBus', t.bus, [['band', 'Band'], ['cue', 'Click and guide']], v => { t.bus = v; upd(true); })),
    field('Delay in ms', num('tOff', t.offset, v => { t.offset = v; upd(true); }, { step: 1, min: -10000, max: 10000 }))),
  [btn('Delete stem', async () => { dlg.close(); if (!await ask('Delete ' + t.name + '?', { text: 'This removes its audio from this device.', ok: 'Delete' })) return; song.tracks = song.tracks.filter(x => x !== t); upd(true); renderSide(); db.delTrack(t.id); }), btn('Done', () => dlg.close(), 'solid')]);
}

let taps = [];
$('edit').onclick = editSong;
function editSong() {
  const s = song, upd = re => { saveSong(s); renderHead(); renderSide(); drawBase(); if (re) { s.tempoSet = true; if (eng.loop) eng.setLoop(null); eng.refresh().catch(fail); } renderTransport(); };
  const bpm = num('sBpm', s.bpm, v => { s.bpm = v; upd(true); }, { min: 30, max: 300, step: 'any' });
  const scale = k => { const v = Math.round(s.bpm * k * 100) / 100; if (v >= 30 && v <= 300) { s.bpm = v; bpm.value = v; upd(true); } };
  const real = s.tracks.find(t => t.role === 'click' && !t.click);
  modal('Song settings', [h('div', { className: 'fields' },
    field('Title', h('input', { type: 'text', id: 'sTitle', value: s.title, onchange: e => { s.title = e.target.value.trim() || s.title; upd(); } }), 'wide'),
    field('Tempo (bpm)', bpm),
    field('Beats per bar', num('sBeats', s.beats, v => { s.beats = Math.round(v); upd(true); }, { min: 1, max: 16, step: 1 })),
    field('First beat (seconds)', num('sFirst', s.firstBeat, v => { s.firstBeat = v; upd(true); }, { min: 0, max: 60, step: 'any' })),
    field('Key', h('input', { type: 'text', id: 'sKey', value: s.key, onchange: e => { s.key = e.target.value.trim(); upd(); } })),
    field('Count-in', pick('sCount', s.countIn, [[0, 'None'], [1, '1 bar'], [2, '2 bars']], v => { s.countIn = +v; saveSong(s); if (!eng.playing) eng.seek(startPos(s)); })),
    field('When it ends', pick('sEnd', s.end, [['stop', 'Stop'], ['next', 'Play the next song']], v => { s.end = v; upd(); }))),
  h('div', { className: 'chips' }, btn('Tap tempo', () => { const n = performance.now(); if (n - taps.at(-1) > 2000) taps = []; taps.push(n); if (taps.length > 3) { s.bpm = Math.round(60000 * (taps.length - 1) / (n - taps[0])); bpm.value = s.bpm; upd(true); } }), btn('Half', () => scale(0.5)), btn('Double', () => scale(2)),
    real && btn('Read tempo from click', async () => { const d = await readClick(real); if (!d) return toast('No steady tempo found in that click.'); Object.assign(s, d); bpm.value = d.bpm; $('sFirst').value = d.firstBeat; upd(true); toast('Tempo set to ' + d.bpm + ' bpm'); }),
    !s.tracks.some(t => t.click) && btn('Add built-in click', () => { s.tracks.unshift(clickTrack()); upd(true); renderMixer(); editSong(); })),
  h('p', { className: 'hint' }, 'Count-in bars are only heard with the built-in click.')],
  [btn('Delete song', async () => { dlg.close(); if (await ask('Delete ' + s.title + '?', { text: 'This removes its audio from this device.', ok: 'Delete' })) removeSong(s); }),
    btn('Export mix', () => exportSong(s)), btn('Done', () => dlg.close(), 'solid')]);
}
async function readClick(t) {
  const x = new Float32Array(Math.min(t.frames, SR * 120)), C = SR * 2;
  for (let i = 0; i * C < x.length; i++) if (t.has[i]) { const d = new Int16Array(await db.get('chunks', t.id + ':' + i)); for (let k = 0; k < d.length / t.ch && i * C + k < x.length; k++) x[i * C + k] = d[k] / 32767; }
  return detectTempo(x);
}
async function removeSong(s) {
  if (s === song) eng.stop();
  songs.delete(s.id); sets.forEach(x => x.songs = x.songs.filter(i => i !== s.id)); saveSets();
  if (s === song) { const n = listed()[0]; open(n?.id || ''); } else render();
  try { await db.del('songs', s.id); for (const t of s.tracks) await db.delTrack(t.id); } catch (e) { console.error(e); }
}
function exportSong(s) {
  const what = pick('xWhat', 'band', [['band', 'Band only'], ['all', 'Band with click and guide'], ['split', 'Click and guide left, band right']], () => {});
  const go = async () => {
    const p = h('progress', { max: 1, value: 0 }); busy = true; modal('Mixing ' + s.title, p, []);
    try {
      eng.init(); const blob = await mixdown(s, what.value, { band: ui.band, cue: ui.cue }, eng.clicks, v => p.value = v); busy = false;
      modal('Your mix is ready', h('p', {}, `${fmt(duration(s))} stereo WAV, ${(blob.size / 1e6).toFixed(0)} MB`), [btn('Close', () => dlg.close()), btn('Save file', async () => { try { await save(s.title.replace(/[\\/:*?"<>|]+/g, '-') + '.wav', blob); dlg.close(); } catch (e) { toast('Not saved: ' + (e.message || 'the download was declined')); } }, 'solid')]);
    } catch (e) { busy = false; dlg.close(); console.error(e); toast('Export failed: ' + e.message); }
  };
  modal('Export mix', [h('p', {}, 'Combines the stems into one WAV using your current faders, mutes and solos.'), field('Include', what)], [btn('Cancel', () => dlg.close()), btn('Export', go, 'solid')]);
}

// ---- importing ----
let target = null;
function chooseFiles(t) { target = t; $('files').value = ''; $('files').click(); }
$('addSong').onclick = () => chooseFiles(null);
$('files').onchange = e => bring([...e.target.files], target);
async function bring(files, into) {
  if (!files.length || busy) return;
  const bar = h('progress', { max: 1, value: 0 }), msg = h('p', {}, 'Reading files');
  busy = true; modal('Importing', [msg, bar], []);
  const problems = []; let last = null;
  try {
    navigator.storage?.persist?.().catch(() => {});
    const groups = [], loose = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) { try { const z = await unzip(f); z.length ? groups.push({ title: f.name.replace(/\.zip$/i, ''), files: z }) : problems.push(f.name + ' has no audio in it'); } catch (e) { problems.push(f.name + ': ' + e.message); } }
      else if (AUDIO.test(f.name) || f.type.startsWith('audio/')) loose.push(f); else problems.push(f.name + ' is not audio');
    }
    if (loose.length) groups.push({ files: loose });
    for (const g of groups) {
      const s = into || newSong(g.title || ''), before = s.tracks.length;
      let r;
      try { r = await importInto(s, g.files, (n, i, c) => { msg.textContent = `${n} (${i + 1} of ${c})`; bar.value = i / c; }); }
      catch (e) { const bad = s.tracks.splice(before); for (const t of bad) await db.delTrack(t.id).catch(() => {}); throw e; }
      problems.push(...r.failed.map(n => n + ' could not be decoded'));
      if (s.tracks.length === before) continue;
      if (!into) {
        s.title ||= r.title || (g.files.length === 1 ? g.files[0].name.replace(/\.[^.]+$/, '') : 'New song');
        if (!s.tracks.some(t => t.role === 'click')) { s.tracks.push(clickTrack()); s.tracks.at(-1).mute = !s.tempoSet; }  // tempo is unknown, so keep it silent until set
        songs.set(s.id, s); curSet()?.songs.push(s.id); saveSets();
      }
      sortTracks(s.tracks); await db.put('songs', s.id, s); last = s;
    }
  } catch (e) { console.error(e); problems.push(/quota/i.test(e.name + e.message) ? 'This device is out of storage for this app. Delete a song and try again' : e.message); }
  busy = false; dlg.close();
  if (last && last === song) { eng.refresh().catch(fail); render(); } else if (last && !eng.playing) open(last.id); else renderSide();
  if (problems.length) modal(last ? 'Some files were skipped' : 'Nothing was imported', h('div', { className: 'list' }, problems.map(p => h('p', {}, p.replace(/\.*$/, '.')))));
  else if (last && !into) toast(last.tempoSet ? `${last.title} added. Tempo read from the click: ${last.bpm} bpm.` : `${last.title} added. Set its tempo in song settings.`);
}
let drags = 0;
addEventListener('dragenter', e => { e.preventDefault(); drags++; document.body.classList.add('drag'); });
addEventListener('dragleave', () => { if (--drags <= 0) { drags = 0; document.body.classList.remove('drag'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); drags = 0; document.body.classList.remove('drag'); bring([...e.dataTransfer.files], null); });
async function loadDemo() { toast('Building the demo song'); await new Promise(r => setTimeout(r, 60)); const s = await demoSong(); songs.set(s.id, s); await db.put('songs', s.id, s); open(s.id); }

// ---- transport ----
$('play').onclick = () => eng.playing ? eng.stop() : eng.play().catch(fail);
$('toStart').onclick = () => { if (eng.playing) eng.jump(0, 'now').catch(fail); else eng.seek(startPos(song)); };
$('prev').onclick = () => step(-1); $('next').onclick = () => step(1); $('fade').onclick = () => eng.fadeStop();
$('quant').onchange = e => { ui.quant = e.target.value; saveUI(); };
$('mode').onchange = e => {
  ui.mode = e.target.value; eng.init(); saveUI();
  if (ui.mode === 'quad' && eng.maxOutputs < 4) { toast('That needs an audio interface with 4 outputs. Connect it, then choose this again.'); ui.mode = e.target.value = 'stereo'; }
  eng.route(ui.mode);
};
const side = on => { $('app').classList.toggle('side', on); };
$('menu').onclick = () => side(true); $('shade').onclick = () => side(false);
// Bluetooth page-turner pedals send Page Down / Page Up.
addEventListener('keydown', e => {
  if (dlg.open || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range') return;
  if (e.key === 'Escape') return side(false);
  if (!song || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const act = { ' ': () => $('play').click(), PageDown: () => step(1), PageUp: () => step(-1), l: () => $('loop').click(), f: () => $('fade').click() }[e.key] || (/^[1-9]$/.test(e.key) && song.sections[e.key - 1] && (() => goSection(e.key - 1)));
  if (act) { e.preventDefault(); act(); }
});

// ---- timeline ----
const cv = $('wave'), g2 = cv.getContext('2d'), base = document.createElement('canvas');
function drawBase() {
  const w = cv.clientWidth, ht = cv.clientHeight, r = devicePixelRatio || 1;
  if (!w || !song) return;
  cv.width = base.width = w * r; cv.height = base.height = ht * r;
  const c = base.getContext('2d'), D = duration(song) || 1; c.scale(r, r);
  const secs = song.sections[0]?.t > 0.05 || !song.sections.length ? [{ t: 0, name: '', c: '#4a3f4d' }, ...song.sections] : song.sections;
  secs.forEach((s, i) => { const x = s.t / D * w, e = (secs[i + 1]?.t ?? D) / D * w; c.fillStyle = s.c || sectionColor(s.name); c.fillRect(x, 0, Math.max(1, e - x - 2), ht); });
  c.fillStyle = 'rgba(255,255,255,.82)';
  const tracks = song.tracks.filter(t => t.bus === 'band'), sum = new Float32Array(Math.ceil(w / 3));
  for (let i = 0; i < sum.length; i++) for (const t of tracks) {
    const a = Math.floor((i * 3 / w * D - t.offset / 1000) * PEAKS_PER_SEC), b = Math.max(a + 1, Math.floor(((i + 1) * 3 / w * D - t.offset / 1000) * PEAKS_PER_SEC));
    let m = 0; for (let k = a; k < b; k++) m = Math.max(m, t.peaks[k] || 0); sum[i] += m * m;
  }
  const top = Math.sqrt(Math.max(1, ...sum));
  sum.forEach((v, i) => { const y = Math.max(1, Math.sqrt(v) / top * (ht - 34)); c.fillRect(i * 3, ht - 6 - y, 2, y); });
  c.fillStyle = '#fff'; c.font = `600 14px ${getComputedStyle(document.body).fontFamily}`;
  secs.forEach((s, i) => { const x = s.t / D * w, e = (secs[i + 1]?.t ?? D) / D * w; if (c.measureText(s.name).width < e - x - 12) c.fillText(s.name, x + 6, 18); });
}
const ro = new ResizeObserver(drawBase); ro.observe(cv);
document.fonts?.ready.then(() => drawBase());
cv.onclick = e => {
  const r = cv.getBoundingClientRect(), p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration(song);
  eng.jump(snapBar(song, p), ui.quant === 'section' ? 'bar' : ui.quant).catch(fail); renderTransport();
};

let txt = '';
function frame() {
  requestAnimationFrame(frame);
  if (!song) return;
  const D = duration(song) || 1, p = eng.heard, w = cv.width, r = devicePixelRatio || 1;
  g2.clearRect(0, 0, w, cv.height); if (base.width) g2.drawImage(base, 0, 0);
  const x = Math.max(0, p) / D * w;
  g2.fillStyle = 'rgba(27,22,28,.45)'; g2.fillRect(0, 0, x, cv.height);
  if (eng.loop) { g2.fillStyle = '#fff'; g2.fillRect(eng.loop.a / D * w, cv.height - 5 * r, (eng.loop.b - eng.loop.a) / D * w - 2 * r, 5 * r); }
  g2.fillStyle = '#fff'; g2.fillRect(Math.min(w - 3 * r, Math.max(0, x - 1.5 * r)), 0, 3 * r, cv.height);
  const beat = Math.floor((p - song.firstBeat) / beatLen(song) + 1e-3), n = ((beat % song.beats) + song.beats) % song.beats + 1;
  const t = fmt(Math.max(0, p)) + '|' + (beat < 0 && p < 0 ? 'Count-in ' + n : beat < 0 ? fmt(D) + ' total' : `Bar ${Math.floor(beat / song.beats) + 1}, beat ${n}`);
  if (t !== txt) { txt = t; [$('time').textContent, $('bar').textContent] = t.split('|'); }
  markSections();
  const lv = {}; if (eng.playing) for (const k of song.tracks) { lv[k.id] = eng.level(k.id); lv[k.bus] = Math.max(lv[k.bus] || 0, lv[k.id]); }
  for (const m of meters) { const v = Math.max(Math.min(1, Math.sqrt(lv[m[0]] || 0)), m[2] * 0.9); if (v < 0.004 && !m[2]) continue; m[2] = v < 0.004 ? 0 : v; m[1].style.transform = `scaleY(${m[2].toFixed(3)})`; }
}

// ---- start ----
for (const [id, i] of [['menu', 'menu'], ['setMenu', 'dots'], ['edit', 'gear'], ['prev', 'prev'], ['next', 'next'], ['toStart', 'start']]) $(id).append(icon(i));
(async () => {
  await db.openDB();
  Object.assign(ui, await db.get('kv', 'ui')); sets = await db.get('kv', 'sets') || [];
  for (const s of await db.all('songs')) songs.set(s.id, s);
  if (ui.mode === 'quad') ui.mode = 'stereo';           // re-checked against the hardware when chosen
  eng.mode = ui.mode; eng.vols = { band: ui.band, cue: ui.cue }; $('mode').value = ui.mode; $('quant').value = ui.quant;
  if (!songs.size && !await db.get('kv', 'seen')) { try { await loadDemo(); await db.put('kv', 'seen', true); } catch (e) { console.error(e); } }
  open(songs.has(ui.song) ? ui.song : listed()[0]?.id || '');
  if (!db.persistent) toast('This browser will not keep songs after you close the page.');
  frame();
})();
if ('serviceWorker' in navigator && !window.claude && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
window.app = { eng, songs, get song() { return song; } };   // for the browser tests
