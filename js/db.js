// Storage: IndexedDB, with an in-memory fallback when the browser refuses it (e.g. private mode).
const STORES = ['songs', 'chunks', 'kv'];
const mem = Object.fromEntries(STORES.map(s => [s, new Map()]));
let db = null;
export let persistent = false;

let opening = null;
function connect() {
  return opening ||= new Promise((ok, no) => {
    const r = indexedDB.open('setlist', 1);
    r.onupgradeneeded = () => STORES.forEach(s => r.result.createObjectStore(s));
    r.onsuccess = () => { const d = r.result; d.onclose = () => { if (db === d) db = null; }; ok(db = d); };
    r.onerror = () => no(r.error);
  }).finally(() => opening = null);
}

export async function openDB() {
  try { await connect(); persistent = true; } catch (e) { console.warn('IndexedDB unavailable, using memory', e); }
}

/**
 * Run one transaction. iOS drops the connection when it suspends the page (file picker, app switch, low memory),
 * so on failure reconnect and try again. Every operation here is safe to repeat.
 */
async function run(store, mode, fn) {
  for (let n = 0; ; n++) {
    let d;
    try {
      d = db || await connect();
      return await new Promise((ok, no) => {
        const t = d.transaction(store, mode), r = fn(t.objectStore(store));
        t.oncomplete = () => ok(r?.result);
        t.onabort = () => no(t.error || new Error('Storage was interrupted'));
      });
    } catch (e) {
      if (n >= 4 || /quota/i.test(e.name)) throw e;
      console.warn('Storage connection lost, reconnecting', e);
      if (db === d) db = null;
      try { d?.close(); } catch {}
      await new Promise(r => setTimeout(r, 100 * 2 ** n));
    }
  }
}

export const get = (s, k) => persistent ? run(s, 'readonly', o => o.get(k)) : Promise.resolve(mem[s].get(k));
export const all = s => persistent ? run(s, 'readonly', o => o.getAll()) : Promise.resolve([...mem[s].values()]);

/** Write many [key, value] pairs in one transaction. */
export function putMany(s, pairs) {
  if (!persistent) { pairs.forEach(([k, v]) => mem[s].set(k, v)); return Promise.resolve(); }
  return run(s, 'readwrite', o => { pairs.forEach(([k, v]) => o.put(v, k)); });
}
export const put = (s, k, v) => putMany(s, [[k, v]]);

export function del(s, k) {
  if (!persistent) { mem[s].delete(k); return Promise.resolve(); }
  return run(s, 'readwrite', o => { o.delete(k); });
}
/** Delete all audio chunks belonging to a track. */
export function delTrack(id) {
  if (!persistent) { for (const k of mem.chunks.keys()) if (k.startsWith(id + ':')) mem.chunks.delete(k); return Promise.resolve(); }
  return run('chunks', 'readwrite', o => { o.delete(IDBKeyRange.bound(id + ':', id + ':\uffff')); });
}
