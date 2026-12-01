/* store.js — IndexedDB adapter for GameList (same shape as Bin & Shelf).
     subscribe(collection, cb) -> unsubscribe
     add(collection, data)     -> Promise<id>
     update(collection, id, patch)
     remove(collection, id)
   One collection: 'games'. sync.js reads and replaces it wholesale. */

const DB_NAME = 'gamelist';
const DB_VERSION = 1;
const COLLECTIONS = ['games'];
const META = 'meta';

let dbp = null;

function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      COLLECTIONS.concat([META]).forEach((name) => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
  return dbp;
}

function reqp(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/* Settle on the transaction, so a write is on disk before the UI hears about it. */
function tx(storeName, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    let result;
    let failure = null;
    t.oncomplete = () => (failure ? reject(failure) : resolve(result));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(failure || t.error || new Error('aborted'));
    Promise.resolve(fn(t.objectStore(storeName))).then(
      (v) => { result = v; },
      (e) => { failure = e; try { t.abort(); } catch (_) { /* settled */ } }
    );
  }));
}

function wrap(err) {
  const e = err instanceof Error ? err : new Error(String(err));
  if (!e.code) e.code = err && err.name === 'QuotaExceededError' ? 'quota_exceeded' : 'failed';
  return e;
}

export function uid() {
  try {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } catch (e) { /* older Safari */ }
  return 'x' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/* ---- in-memory mirror ---- */
const cache = Object.create(null);
const listeners = Object.create(null);
COLLECTIONS.forEach((c) => { cache[c] = null; listeners[c] = []; });

let channel = null;
try { channel = new BroadcastChannel('gamelist'); } catch (e) { /* not everywhere */ }
if (channel) {
  channel.onmessage = (ev) => {
    const c = ev.data && ev.data.collection;
    if (c && COLLECTIONS.indexOf(c) !== -1) load(c, true).then(() => emit(c), () => {});
  };
}

const clone = (v) => JSON.parse(JSON.stringify(v));

function emit(collection) {
  const rows = cache[collection] || [];
  listeners[collection].slice().forEach((cb) => {
    try { cb(rows.map(clone)); } catch (e) { console.error(e); }
  });
}

function announce(collection) {
  emit(collection);
  if (channel) { try { channel.postMessage({ collection }); } catch (e) { /* closed */ } }
}

/* ---- local-change tracking for the sync engine ---- */
let seq = 0;
const changeHooks = [];

export function changeSeq() { return seq; }

export function onLocalChange(cb) {
  changeHooks.push(cb);
  return () => {
    const i = changeHooks.indexOf(cb);
    if (i !== -1) changeHooks.splice(i, 1);
  };
}

function localChanged() {
  seq++;
  const at = Date.now();
  setMeta('localUpdatedAt', at).catch(() => {});
  changeHooks.slice().forEach((cb) => { try { cb(at); } catch (e) { console.error(e); } });
}

function load(collection, force) {
  if (cache[collection] && !force) return Promise.resolve(cache[collection]);
  return tx(collection, 'readonly', (store) => reqp(store.getAll())).then(
    (rows) => { cache[collection] = rows || []; return cache[collection]; },
    (e) => { throw wrap(e); }
  );
}

/* ---------------- public API ---------------- */

export function subscribe(collection, cb) {
  listeners[collection].push(cb);
  load(collection).then(
    () => cb((cache[collection] || []).map(clone)),
    (e) => { console.error('Could not read ' + collection, e); cb([]); }
  );
  return function unsubscribe() {
    const i = listeners[collection].indexOf(cb);
    if (i !== -1) listeners[collection].splice(i, 1);
  };
}

export function add(collection, data) {
  const rec = normGame(Object.assign({}, data, { id: (data && data.id) || uid() }));
  return load(collection)
    .then(() => tx(collection, 'readwrite', (store) => reqp(store.put(rec))))
    .then(() => {
      cache[collection] = (cache[collection] || []).filter((r) => r.id !== rec.id).concat([rec]);
      announce(collection);
      localChanged();
      return rec.id;
    }, (e) => { throw wrap(e); });
}

export function update(collection, id, patch) {
  let next;
  return load(collection)
    .then(() => tx(collection, 'readwrite', (store) => reqp(store.get(id)).then((cur) => {
      if (!cur) throw new Error('That game no longer exists.');
      next = normGame(Object.assign({}, cur, patch, { id }));
      return reqp(store.put(next));
    })))
    .then(() => {
      cache[collection] = (cache[collection] || []).map((r) => (r.id === id ? next : r));
      announce(collection);
      localChanged();
      return next;
    }, (e) => { throw wrap(e); });
}

export function remove(collection, id) {
  return load(collection)
    .then(() => tx(collection, 'readwrite', (store) => reqp(store.delete(id))))
    .then(() => {
      cache[collection] = (cache[collection] || []).filter((r) => r.id !== id);
      announce(collection);
      localChanged();
    }, (e) => { throw wrap(e); });
}

/* Add or replace many records in one transaction, with one re-render. */
export function putMany(collection, records) {
  const recs = records.map((r) => normGame(Object.assign({}, r, { id: r.id || uid() })));
  if (!recs.length) return Promise.resolve([]);
  return load(collection)
    .then(() => tx(collection, 'readwrite', (store) => Promise.all(recs.map((r) => reqp(store.put(r))))))
    .then(() => {
      const ids = new Set(recs.map((r) => r.id));
      cache[collection] = (cache[collection] || []).filter((r) => !ids.has(r.id)).concat(recs);
      announce(collection);
      localChanged();
      return recs.map((r) => r.id);
    }, (e) => { throw wrap(e); });
}

export function all(collection) {
  return load(collection).then((rows) => rows.map(clone));
}

/* ---- key/value side table ---- */
export function getMeta(key) {
  return tx(META, 'readonly', (store) => reqp(store.get(key))).then((r) => (r ? r.value : undefined), () => undefined);
}

export function setMeta(key, value) {
  return tx(META, 'readwrite', (store) => reqp(store.put({ id: key, value }))).then(() => value, (e) => { throw wrap(e); });
}

/* ---- backup / restore ---- */
export function exportAll() {
  return all('games').then((games) => ({
    app: 'gamelist',
    version: 1,
    exportedAt: new Date().toISOString(),
    games: games.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  }));
}

/* ---- input hygiene: anything from a file or the cloud is reshaped to the
   fields the app knows, with the types it expects. ---- */
export const STATUSES = ['completed', 'playing', 'backlog', 'unplayed', 'played', 'dropped'];
const STR_FIELDS = {
  title: 300, platform: 100, completion: 100, notes: 20000,
  source: 20, sourceId: 40, steamId: 20, wikiTitle: 300,
  coverUrl: 1000, headerUrl: 1000, artUrl: 1000, backgroundUrl: 1000, storeUrl: 1000, wikiUrl: 1000,
  description: 5000, developer: 500, publisher: 500, releaseDate: 40, addedAt: 40, updatedAt: 40, lookedUp: 40,
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(v, max) {
  if (v == null) return '';
  return (typeof v === 'string' ? v : String(v)).slice(0, max);
}
function strList(v, maxItems) {
  return Array.isArray(v) ? v.filter((x) => x != null && typeof x !== 'object').map((x) => str(x, 200)).slice(0, maxItems) : [];
}
function numOrNull(v, lo, hi) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isFinite(n) && n >= lo && n <= hi ? n : null;
}

export function normGame(r) {
  const g = { id: str(r.id, 64) || uid() };
  for (const [k, max] of Object.entries(STR_FIELDS)) {
    const v = str(r[k], max);
    if (v) g[k] = v;
  }
  if (!g.title) g.title = 'Untitled game';
  g.status = STATUSES.indexOf(r.status) !== -1 ? r.status : 'completed';
  g.hours = numOrNull(r.hours, 0, 100000);
  g.rating = numOrNull(r.rating, 1, 10);
  g.startedAt = DATE_RE.test(r.startedAt || '') ? r.startedAt : '';
  g.finishedAt = DATE_RE.test(r.finishedAt || '') ? r.finishedAt : '';
  if (DATE_RE.test(r.lastPlayedAt || '')) g.lastPlayedAt = r.lastPlayedAt;
  g.genres = strList(r.genres, 12);
  g.platformsAvailable = strList(r.platformsAvailable, 20);
  return g;
}

export function normalize(data) {
  const rows = Array.isArray(data && data.games) ? data.games : [];
  const byId = new Map();
  rows.filter((r) => r && typeof r === 'object').forEach((r) => {
    const n = normGame(r);
    byId.set(n.id, n);
  });
  return { games: Array.from(byId.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

/* Content-only fingerprint, so sync can tell "same data" from "different data". */
export function fingerprint(data) {
  return JSON.stringify(normalize(data).games);
}

/* Replaces everything. Used by Restore and by sync pulls ({fromSync:true}). */
export function replaceAll(data, opts) {
  const fromSync = !!(opts && opts.fromSync);
  const next = normalize(data);
  return openDb()
    .then((db) => new Promise((resolve, reject) => {
      const t = db.transaction(COLLECTIONS, 'readwrite');
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('aborted'));
      const store = t.objectStore('games');
      store.clear();
      next.games.forEach((r) => store.put(r));
    }))
    .then(() => load('games', true))
    .then(() => {
      announce('games');
      if (!fromSync) localChanged();
    }, (e) => { throw wrap(e); });
}

export function persist() {
  if (!navigator.storage || !navigator.storage.persist) return Promise.resolve(false);
  const s = navigator.storage;
  const already = s.persisted ? s.persisted() : Promise.resolve(false);
  return already.then((p) => (p ? true : s.persist())).catch(() => false);
}
