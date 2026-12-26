// Storage: IndexedDB, with an in-memory fallback when the browser refuses it (e.g. private mode).
const STORES = ['songs', 'chunks', 'kv'];
const mem = Object.fromEntries(STORES.map(s => [s, new Map()]));
let db = null;
export let persistent = false;

export async function openDB() {
  try {
    db = await new Promise((ok, no) => {
      const r = indexedDB.open('setlist', 1);
      r.onupgradeneeded = () => STORES.forEach(s => r.result.createObjectStore(s));
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    persistent = true;
  } catch (e) { console.warn('IndexedDB unavailable, using memory', e); }
}

const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export const get = (s, k) => db ? req(db.transaction(s).objectStore(s).get(k)) : Promise.resolve(mem[s].get(k));
export const all = s => db ? req(db.transaction(s).objectStore(s).getAll()) : Promise.resolve([...mem[s].values()]);

/** Write many [key, value] pairs in one transaction. */
export function putMany(s, pairs) {
  if (!db) { pairs.forEach(([k, v]) => mem[s].set(k, v)); return Promise.resolve(); }
  return new Promise((ok, no) => {
    const t = db.transaction(s, 'readwrite');
    t.oncomplete = () => ok();
    t.onabort = t.onerror = () => no(t.error || new Error('Storage write failed'));
    pairs.forEach(([k, v]) => t.objectStore(s).put(v, k));
  });
}
export const put = (s, k, v) => putMany(s, [[k, v]]);

export function del(s, k) {
  if (!db) { mem[s].delete(k); return Promise.resolve(); }
  return req(db.transaction(s, 'readwrite').objectStore(s).delete(k));
}
/** Delete all audio chunks belonging to a track. */
export function delTrack(id) {
  if (!db) { for (const k of mem.chunks.keys()) if (k.startsWith(id + ':')) mem.chunks.delete(k); return Promise.resolve(); }
  return req(db.transaction('chunks', 'readwrite').objectStore('chunks').delete(IDBKeyRange.bound(id + ':', id + ':\uffff')));
}
