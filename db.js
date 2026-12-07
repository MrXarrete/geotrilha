// GeoTrilha — armazenamento local (IndexedDB)
// Blobs são guardados como ArrayBuffer (mais confiável no Safari/iOS).
const DB_NAME = 'geotrilha';
const DB_VER = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('features')) db.createObjectStore('features', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) {
        const s = db.createObjectStore('photos', { keyPath: 'id' });
        s.createIndex('featureId', 'featureId');
      }
      if (!db.objectStoreNames.contains('pdfmaps')) db.createObjectStore('pdfmaps', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('pdftiles')) db.createObjectStore('pdftiles');
      if (!db.objectStoreNames.contains('tiles')) db.createObjectStore('tiles');
      if (!db.objectStoreNames.contains('areas')) db.createObjectStore('areas', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('layers')) db.createObjectStore('layers', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB bloqueado por outra aba');
  });
  return dbp;
}

function wrap(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}
function txDone(tx) {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('Transação abortada')); });
}

export async function get(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).get(key));
}
export async function put(store, value, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const st = tx.objectStore(store);
  key === undefined ? st.put(value) : st.put(value, key);
  return txDone(tx);
}
export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return txDone(tx);
}
export async function all(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll());
}
export async function allKeys(store, range) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAllKeys(range));
}
export async function count(store, range) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).count(range));
}
export async function has(store, key) {
  const db = await openDB();
  const k = await wrap(db.transaction(store).objectStore(store).getKey(key));
  return k !== undefined;
}
/** Grava vários pares [key, value] numa única transação. */
export async function putMany(store, entries) {
  if (!entries.length) return;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const st = tx.objectStore(store);
  for (const [k, v] of entries) (st.keyPath ? st.put(v) : st.put(v, k));
  return txDone(tx);
}
export async function delMany(store, keys) {
  if (!keys.length) return;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const st = tx.objectStore(store);
  for (const k of keys) st.delete(k);
  return txDone(tx);
}
export async function delRange(store, range) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(range);
  return txDone(tx);
}
export async function byIndex(store, index, value) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value));
}
/** Soma aproximada de bytes de valores ArrayBuffer numa faixa de chaves (cursor). */
export async function sumBytes(store, range) {
  const db = await openDB();
  return new Promise((res, rej) => {
    let total = 0, n = 0;
    const req = db.transaction(store).objectStore(store).openCursor(range);
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return res({ bytes: total, count: n });
      const v = c.value;
      total += v && v.byteLength ? v.byteLength : v && v.data && v.data.byteLength ? v.data.byteLength : 0;
      n++;
      c.continue();
    };
    req.onerror = () => rej(req.error);
  });
}
export const prefixRange = (p) => IDBKeyRange.bound(p, p + '￿');

// Chave-valor simples
export const kvGet = (k) => get('kv', k);
export const kvSet = (k, v) => put('kv', v, k);
