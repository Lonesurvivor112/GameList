/* app.js — GameList UI. Static app: data lives in IndexedDB (store.js),
   optionally mirrored to a private GitHub repo (sync.js). Game info comes
   from Wikidata / Wikipedia / Steam's image CDN (lookup.js). */
import * as store from './store.js';
import * as sync from './sync.js';
import * as lookup from './lookup.js';
import * as steam from './steam.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  completed: { label: 'Completed', short: 'Completed' },
  playing: { label: 'Playing', short: 'Playing' },
  backlog: { label: 'Want to Play', short: 'Want to Play' },
  unplayed: { label: 'Unplayed', short: 'Unplayed' },
  played: { label: 'Played (no ending)', short: 'Played' },
  dropped: { label: 'Dropped', short: 'Dropped' },
};
const STATUS_ORDER = Object.keys(STATUS);
const PLATFORMS = ['Steam', 'Epic Games', 'GOG', 'Xbox App / Game Pass PC', 'Battle.net', 'EA App', 'Ubisoft Connect',
  'PlayStation', 'Xbox', 'Nintendo Switch', 'Mobile', 'Other'];
const COMPLETION = ['Main story', 'Story + side content', '100% / Platinum'];
const BACKUP_INTERVAL = 30 * 24 * 60 * 60 * 1000;

const prefs = {
  get(k, d) { try { return localStorage.getItem('gamelist.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gamelist.' + k, v); } catch { /* private mode */ } },
};

const state = {
  ready: false,
  games: [],
  tab: prefs.get('tab', 'all'),
  sort: prefs.get('sort', 'recent'),
  query: '',
  platform: '',
  statsYear: String(new Date().getFullYear()),
  lastBackup: null,
  sync: sync.info(),
};

const view = $('#view');
const dlg = $('#dlg');
const dlgBody = $('#dlg-body');

// ---------- helpers ----------
let toastTimer;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3500);
}

const num = (n) => Math.round(n * 10) / 10;
const fmtHours = (h) => (h == null || h === '' ? '' : `${num(+h).toLocaleString()}h`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  return isNaN(dt) ? d : dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function daysAgo(ts) {
  const d = Math.floor((Date.now() - ts) / 86400000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
}
function timeLabel(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return new Date().toDateString() === d.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
const stamp = () => new Date().toISOString().slice(0, 10);
// The year a game's hours count toward: the year you finished it, else the year you started it.
const yearOf = (g) => (g.finishedAt || g.startedAt || '').slice(0, 4) || null;
const totalHours = (list) => list.reduce((s, g) => s + (Number(g.hours) || 0), 0);
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? u : '');

function placeholder(title) {
  const words = String(title || '?').split(/\s+/).filter(Boolean);
  const initials = words.slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  let hue = 0;
  for (const c of String(title)) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return `<div class="ph" style="--h:${hue}">${esc(initials)}</div>`;
}

function coverImg(g, prefer = 'cover') {
  const order = prefer === 'cover' ? [g.coverUrl, g.artUrl, g.headerUrl] : [g.headerUrl, g.artUrl, g.coverUrl];
  const srcs = [...new Set(order.map(safeUrl).filter(Boolean))];
  if (!srcs.length) return placeholder(g.title);
  return `<img src="${esc(srcs[0])}" data-fallback="${esc(JSON.stringify(srcs.slice(1)))}" data-title="${esc(g.title)}" alt="" loading="lazy">`;
}

// Broken image → next fallback, then a generated placeholder.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.dataset.title === undefined) return;
  let rest = [];
  try { rest = JSON.parse(img.dataset.fallback || '[]'); } catch { /* none */ }
  if (rest.length) {
    img.dataset.fallback = JSON.stringify(rest.slice(1));
    img.src = rest[0];
  } else {
    img.outerHTML = placeholder(img.dataset.title);
  }
}, true);

// ---------- routing ----------
function route() {
  if (!state.ready) return;
  const [, page, id] = (location.hash.slice(1) || '/').split('/');
  document.querySelectorAll('[data-nav]').forEach((a) =>
    a.classList.toggle('active', a.dataset.nav === (page === 'stats' ? 'stats' : 'library')));
  if (page === 'game') renderDetail(id);
  else if (page === 'stats') renderStats();
  else renderLibrary();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

// ---------- library ----------
function backupBanner() {
  if (!state.games.length) return '';
  if (state.lastBackup && Date.now() - state.lastBackup < BACKUP_INTERVAL) return '';
  if (state.sync.connected && state.sync.lastSyncedAt && Date.now() - state.sync.lastSyncedAt < BACKUP_INTERVAL) return '';
  const line = state.lastBackup
    ? `Your last backup was ${daysAgo(state.lastBackup)}.`
    : 'Your library is only on this device.';
  return `<div class="banner"><p>${line} Turn on cloud sync or save a backup file so you never lose it.</p>
    <button class="btn" data-open-settings>Back up</button></div>`;
}

function renderLibrary() {
  const counts = { all: state.games.length };
  for (const s of STATUS_ORDER) counts[s] = state.games.filter((g) => g.status === s).length;
  const usedPlatforms = [...new Set(state.games.map((g) => g.platform).filter(Boolean))].sort();
  if (state.platform && !usedPlatforms.includes(state.platform)) state.platform = '';
  const hadFocus = document.activeElement && document.activeElement.id === 'filter';

  view.innerHTML = `
    ${backupBanner()}
    <div class="tabs">
      ${['all', ...STATUS_ORDER].map((t) => `
        <button class="tab ${state.tab === t ? 'active' : ''}" data-tab="${t}">
          ${t === 'all' ? 'All' : STATUS[t].label}<span class="count">${counts[t]}</span>
        </button>`).join('')}
    </div>
    <div class="toolbar">
      <input id="filter" type="search" placeholder="Filter your library…" value="${esc(state.query)}" aria-label="Filter your library">
      <select id="platform-filter" aria-label="Platform">
        <option value="">All platforms</option>
        ${usedPlatforms.map((p) => `<option ${p === state.platform ? 'selected' : ''}>${esc(p)}</option>`).join('')}
      </select>
      <select id="sort" aria-label="Sort">
        ${[['recent', 'Recently played'], ['added', 'Recently added'], ['title', 'Title A–Z'], ['hours', 'Most hours'], ['rating', 'Highest rated']]
          .map(([v, l]) => `<option value="${v}" ${v === state.sort ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div id="grid" class="grid"></div>`;

  view.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.tab; prefs.set('tab', state.tab); renderLibrary();
  }));
  view.querySelector('[data-open-settings]')?.addEventListener('click', openSettings);
  const filter = $('#filter');
  filter.addEventListener('input', (e) => { state.query = e.target.value; renderGrid(); });
  if (hadFocus) { filter.focus(); filter.setSelectionRange(filter.value.length, filter.value.length); }
  $('#platform-filter').addEventListener('change', (e) => { state.platform = e.target.value; renderGrid(); });
  $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; prefs.set('sort', state.sort); renderGrid(); });
  renderGrid();
}

// Most recent play date; a backlog game with no dates sorts last rather than by when it was added.
const playedKey = (g) => [g.finishedAt, g.lastPlayedAt, g.startedAt].filter(Boolean).sort().pop() || (g.status === 'backlog' || g.status === 'unplayed' ? '' : g.addedAt || '');

function renderGrid() {
  const q = state.query.trim().toLowerCase();
  let list = state.games.filter((g) =>
    (state.tab === 'all' || g.status === state.tab) &&
    (!state.platform || g.platform === state.platform) &&
    (!q || [g.title, g.developer, ...(g.genres || [])].join(' ').toLowerCase().includes(q)));

  const by = {
    recent: (a, b) => playedKey(b).localeCompare(playedKey(a)),
    added: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    title: (a, b) => a.title.localeCompare(b.title),
    hours: (a, b) => (Number(b.hours) || 0) - (Number(a.hours) || 0),
    rating: (a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0),
  };
  list = list.sort(by[state.sort] || by.recent);

  const grid = $('#grid');
  if (!list.length) {
    const empty = !state.games.length;
    grid.innerHTML = `
      <div class="empty">
        <div class="empty-icon">🎮</div>
        <h2>${empty ? 'Your library is empty' : 'Nothing here yet'}</h2>
        <p>${empty ? 'Add the games you have finished, are playing, or want to play.' : 'No games match this view.'}</p>
        <button class="btn primary" id="empty-add">＋ Add game</button>
        ${empty ? '<button class="btn" id="empty-steam">Import from Steam</button>' : ''}
        ${empty ? '<p class="small muted" style="margin-top:18px">Already use GameList on another device? <button class="linkbtn" data-open-settings>Connect cloud sync</button> or restore a backup.</p>' : ''}
      </div>`;
    $('#empty-add').addEventListener('click', openAdd);
    $('#empty-steam')?.addEventListener('click', openSteamImport);
    grid.querySelector('[data-open-settings]')?.addEventListener('click', openSettings);
    return;
  }
  grid.innerHTML = list.map(card).join('');
}

function card(g) {
  const meta = [g.platform, fmtHours(g.hours), g.rating ? `★ ${g.rating}` : ''].filter(Boolean).join(' · ');
  return `
    <a class="card" href="#/game/${esc(g.id)}">
      <div class="cover">${coverImg(g)}<span class="badge s-${g.status}">${STATUS[g.status].short}</span></div>
      <div class="card-body">
        <div class="card-title">${esc(g.title)}</div>
        <div class="card-meta">${esc(meta) || '&nbsp;'}</div>
      </div>
    </a>`;
}

// ---------- detail ----------
function renderDetail(id) {
  const g = state.games.find((x) => x.id === id);
  if (!g) {
    view.innerHTML = `<div class="empty"><h2>Game not found</h2><a class="btn" href="#/">Back to library</a></div>`;
    return;
  }
  const facts = [
    ['Status', STATUS[g.status].label],
    ['Platform', g.platform],
    ['Hours played', fmtHours(g.hours)],
    ['Completion', g.status === 'completed' ? g.completion : ''],
    ['Started', fmtDate(g.startedAt)],
    ['Last played', fmtDate(g.lastPlayedAt)],
    ['Finished', ['completed', 'dropped', 'played'].includes(g.status) ? fmtDate(g.finishedAt) : ''],
    ['My rating', g.rating ? `${g.rating} / 10` : ''],
  ].filter(([, v]) => v);
  const info = [
    ['Developer', g.developer], ['Publisher', g.publisher], ['Released', g.releaseDate],
    ['Available on', (g.platformsAvailable || []).join(', ')],
  ].filter(([, v]) => v);
  const links = [
    g.steamId ? ['Steam page', `https://store.steampowered.com/app/${encodeURIComponent(g.steamId)}/`] : null,
    safeUrl(g.wikiUrl) ? ['Wikipedia', g.wikiUrl] : null,
    !g.steamId && !g.wikiUrl && safeUrl(g.storeUrl) ? ['Store page', g.storeUrl] : null,
  ].filter(Boolean);

  view.innerHTML = `
    <section class="hero">
      <div class="hero-bg"></div>
      <div class="hero-inner">
        <div class="hero-cover">${coverImg(g)}</div>
        <div class="hero-info">
          <a href="#/" class="back">← Library</a>
          <span class="badge inline s-${g.status}">${STATUS[g.status].label}</span>
          <h1>${esc(g.title)}</h1>
          <div class="sub">${[g.developer, g.releaseDate].filter(Boolean).map(esc).join(' · ')}</div>
          <div class="chips">${(g.genres || []).map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</div>
          <div class="actions">
            <button class="btn primary" id="edit">Edit</button>
            ${links.map(([l, u]) => `<a class="btn" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${l} ↗</a>`).join('')}
            <button class="btn ghost danger" id="del">Delete</button>
          </div>
        </div>
      </div>
    </section>
    <div class="detail-grid">
      <section class="panel">
        <h2>My playthrough</h2>
        <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      </section>
      <section class="panel">
        <h2>My notes</h2>
        ${g.notes ? `<p class="notes-text">${esc(g.notes)}</p>` : '<p class="muted">No notes yet. Hit Edit to jot down what you thought of it.</p>'}
      </section>
      ${g.description || info.length ? `
      <section class="panel wide">
        <h2>About the game</h2>
        ${g.description ? `<p class="desc">${esc(g.description)}</p>` : ''}
        ${info.length ? `<dl class="facts info">${info.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
      </section>` : ''}
    </div>`;

  const bg = safeUrl(g.backgroundUrl) || safeUrl(g.headerUrl) || safeUrl(g.artUrl) || safeUrl(g.coverUrl);
  if (bg) $('.hero-bg').style.backgroundImage = `url("${bg.replace(/"/g, '%22')}")`;
  $('#edit').addEventListener('click', () => openForm(g, false));
  loadDescription(g);
  $('#del').addEventListener('click', () => {
    confirmDialog('Delete this game?', `<strong>${esc(g.title)}</strong> and your notes for it will be removed from your library.`, 'Delete', async () => {
      try {
        await store.remove('games', g.id);
        dlg.close();
        toast('Game removed');
        location.hash = '#/';
      } catch (e) { toast(e.message, 'error'); }
    });
  });
}

// ---------- dialogs ----------
function openDialog(html) {
  dlgBody.innerHTML = html;
  if (!dlg.open) dlg.showModal();
  dlgBody.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
dlg.addEventListener('close', () => { dlgBody.innerHTML = ''; setTimeout(sync.poke, 300); });

function confirmDialog(title, bodyHtml, okLabel, onOk) {
  openDialog(`
    <div class="dlg-head"><h2>${esc(title)}</h2><button class="x" data-close aria-label="Close">×</button></div>
    <p>${bodyHtml}</p>
    <div class="form-actions"><button class="btn" data-close>Cancel</button><button class="btn primary danger-fill" id="ok">${esc(okLabel)}</button></div>`);
  $('#ok').addEventListener('click', onOk);
}

function openAdd() {
  openDialog(`
    <div class="dlg-head"><h2>Add a game</h2><button class="x" data-close aria-label="Close">×</button></div>
    <input id="q" type="search" placeholder="Search for a game, e.g. The Long Dark" autocomplete="off" aria-label="Search for a game">
    <p class="hint">Searches Wikipedia's game database: PC, console and mobile.</p>
    <div id="results" class="results"></div>
    <button class="btn ghost full" id="manual">Can't find it? Add it manually</button>
    <button class="btn ghost full" id="add-steam">Import your whole Steam library</button>`);
  $('#add-steam').addEventListener('click', openSteamImport);

  const q = $('#q');
  const results = $('#results');
  let timer; let seq = 0;
  q.focus();
  q.addEventListener('input', () => {
    clearTimeout(timer);
    const term = q.value.trim();
    if (term.length < 2) { results.innerHTML = ''; seq++; return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      results.innerHTML = '<div class="loading">Searching…</div>';
      try {
        const r = await lookup.search(term);
        if (my === seq) renderResults(r, results);
      } catch (e) {
        if (my === seq) results.innerHTML = `<div class="error">${esc(e.message)}</div>`;
      }
    }, 350);
  });
  $('#manual').addEventListener('click', () => openForm({ title: q.value.trim(), source: 'manual' }, true));
}

function findOwned(r) {
  return state.games.find((g) => (g.source === 'wikidata' && g.sourceId === r.qid) || (r.steamId && g.steamId === r.steamId));
}

function renderResults(results, el) {
  if (!results.length) {
    el.innerHTML = '<div class="muted pad">No matches. Try another spelling, or add it manually below.</div>';
    return;
  }
  el.innerHTML = results.map((r, i) => {
    const owned = findOwned(r);
    const sub = [r.year, r.blurb && !/^\d{4} video game$/i.test(r.blurb) ? r.blurb : ''].filter(Boolean).join(' · ');
    return `
      <button class="result" data-i="${i}">
        <div class="result-img">${safeUrl(r.image) ? `<img src="${esc(r.image)}" alt="" data-title="${esc(r.title)}">` : placeholder(r.title)}</div>
        <div class="result-text"><div class="result-title">${esc(r.title)}</div><div class="muted small">${esc(sub)}</div></div>
        ${owned ? '<span class="tag owned">In library</span>' : r.steamId ? '<span class="tag src-steam">Steam</span>' : ''}
      </button>`;
  }).join('');

  el.querySelectorAll('.result').forEach((b) => b.addEventListener('click', async () => {
    const r = results[b.dataset.i];
    const owned = findOwned(r);
    if (owned) { dlg.close(); location.hash = `#/game/${owned.id}`; return; }
    el.querySelectorAll('.result').forEach((x) => (x.disabled = true));
    b.classList.add('busy');
    let g;
    try {
      g = await lookup.details(r);
    } catch (e) {
      toast(`Couldn't load full details (${e.message}). You can still add it.`, 'error');
      g = Object.assign({ title: r.title, source: 'wikidata', sourceId: r.qid, steamId: r.steamId, releaseDate: r.releaseDate },
        r.steamId ? lookup.steamArt(r.steamId) : { coverUrl: r.image });
    }
    if (dlg.open) openForm(g, true);
  }));
}

function openForm(g, isNew) {
  const status = g.status || (state.tab === 'backlog' || state.tab === 'playing' ? state.tab : 'completed');
  const platform = g.platform || (g.steamId ? 'Steam' : prefs.get('lastPlatform', 'Steam'));
  const platforms = PLATFORMS.includes(platform) ? PLATFORMS : [platform, ...PLATFORMS];

  openDialog(`
    <form id="gf" class="gform st-${status}" autocomplete="off">
      <div class="dlg-head"><h2>${isNew ? 'Add to library' : 'Edit game'}</h2><button type="button" class="x" data-close aria-label="Close">×</button></div>
      <div class="form-top">
        <div class="form-cover">${coverImg(g)}</div>
        <div class="form-top-fields">
          <label>Title<input name="title" required maxlength="300" value="${esc(g.title)}"></label>
          <div class="muted small">${[g.developer, g.releaseDate, (g.genres || []).slice(0, 3).join(', ')].filter(Boolean).map(esc).join(' · ')}</div>
        </div>
      </div>
      <div class="field">
        <span class="lbl">Status</span>
        <div class="seg">${STATUS_ORDER.map((s) => `
          <label><input type="radio" name="status" value="${s}" ${s === status ? 'checked' : ''}><span>${STATUS[s].label}</span></label>`).join('')}
        </div>
      </div>
      <div class="row">
        <label>Platform<select name="platform">${platforms.map((p) => `<option ${p === platform ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>
        <label class="not-backlog">Hours played<input name="hours" type="number" min="0" max="100000" step="0.1" inputmode="decimal" placeholder="e.g. 24" value="${esc(g.hours ?? '')}"></label>
        <label class="not-backlog">My rating<select name="rating"><option value="">—</option>${[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `<option ${Number(g.rating) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </div>
      <div class="row not-backlog">
        <label class="only-completed">Completion<select name="completion">${COMPLETION.map((c) => `<option ${c === (g.completion || COMPLETION[0]) ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Started<input type="date" name="startedAt" value="${esc(g.startedAt || '')}"></label>
        <label class="only-finished">Finished<input type="date" name="finishedAt" value="${esc(g.finishedAt || '')}"></label>
      </div>
      <label>Notes<textarea name="notes" rows="5" maxlength="20000" placeholder="What did you think of it?">${esc(g.notes || '')}</textarea></label>
      <details class="artwork">
        <summary>Artwork</summary>
        <div class="row">
          <label>Steam link or app ID<input name="steam" inputmode="url" placeholder="store.steampowered.com/app/305620" value="${esc(g.steamId || '')}"></label>
          <label>Cover image URL<input name="cover" inputmode="url" placeholder="https://…" value="${esc(g.steamId ? '' : g.coverUrl || '')}"></label>
        </div>
        <p class="hint">A Steam link pulls in the game's Steam artwork. Or paste any image address for a custom cover.</p>
      </details>
      <div class="form-actions">
        <button type="button" class="btn" data-close>Cancel</button>
        <button class="btn primary" type="submit">${isNew ? 'Add game' : 'Save changes'}</button>
      </div>
    </form>`);

  const form = $('#gf');
  form.addEventListener('change', (e) => {
    if (e.target.name === 'status') form.className = `gform st-${e.target.value}`;
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const record = {
      title: f.title.trim(), status: f.status, platform: f.platform,
      hours: f.hours, rating: f.rating, completion: f.completion,
      startedAt: f.startedAt, finishedAt: f.finishedAt, notes: f.notes,
    };

    // Artwork: a Steam ID wins, then a custom cover URL.
    const steamText = f.steam.trim();
    const steamId = lookup.parseSteamId(steamText);
    if (steamText && !steamId) { toast('That does not look like a Steam store link or app ID.', 'error'); return; }
    const cover = f.cover.trim();
    if (cover && !safeUrl(cover)) { toast('The cover image URL must start with https://', 'error'); return; }
    if (steamId && steamId !== g.steamId) Object.assign(record, { steamId }, lookup.steamArt(steamId));
    else if (!steamId && g.steamId) Object.assign(record, { steamId: '', coverUrl: g.artUrl || '', headerUrl: g.artUrl || '', backgroundUrl: g.artUrl || '', storeUrl: g.wikiUrl || '' });
    if (cover && !steamId) Object.assign(record, { coverUrl: cover, headerUrl: cover });

    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (isNew) {
        const id = await store.add('games', Object.assign({}, g, record, { addedAt: new Date().toISOString() }));
        prefs.set('lastPlatform', f.platform);
        dlg.close();
        toast(`Added ${record.title}`);
        location.hash = `#/game/${id}`;
      } else {
        await store.update('games', g.id, Object.assign(record, { updatedAt: new Date().toISOString() }));
        dlg.close();
        route();
        toast('Saved');
      }
    } catch (err) {
      toast(err.message || 'Could not save.', 'error');
      btn.disabled = false;
    }
  });
}

// ---------- settings: cloud sync + backup ----------
function openSettings() {
  const backupLine = state.lastBackup
    ? `Last backup file saved ${daysAgo(state.lastBackup)} (${new Date(state.lastBackup).toLocaleDateString()}).`
    : "You haven't saved a backup file yet.";
  openDialog(`
    <div class="dlg-head"><h2>Sync &amp; backup</h2><button class="x" data-close aria-label="Close">×</button></div>
    <h3 class="eyebrow">Cloud sync (private GitHub repo)</h3>
    <div id="sync-box"></div>
    <div id="steam-box">${steamSection()}</div>
    <h3 class="eyebrow">Backup file</h3>
    <p class="muted">${state.sync.connected
      ? 'Cloud sync keeps a copy in your private repo. A file of your own now and then is still good insurance.'
      : 'Your library is stored in this browser. Save a copy now and then, in case the browser data is cleared.'}</p>
    <p class="hint">${esc(backupLine)}</p>
    <div class="actions">
      <button class="btn" id="b-json">Save backup (JSON)</button>
      <button class="btn" id="b-csv">Export spreadsheet (CSV)</button>
      <button class="btn" id="b-restore">Restore from JSON</button>
      <input id="b-file" type="file" accept="application/json,.json" hidden>
    </div>
    <h3 class="eyebrow">Install it</h3>
    <p class="muted small">On iPhone, open this page in Safari, tap <strong>Share</strong> and choose <strong>Add to Home Screen</strong>. On a PC, use the install icon in Chrome or Edge's address bar.</p>`);
  bindSteamSection();
  $('#b-json').addEventListener('click', exportJson);
  $('#b-csv').addEventListener('click', exportCsv);
  const file = $('#b-file');
  $('#b-restore').addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (f) readBackup(f);
  });
  renderSyncBox();
}

function syncLabel(i) {
  if (!i.connected) return '';
  return { syncing: 'Syncing…', offline: 'Offline', error: 'Sync error' }[i.state] || 'Synced';
}

function renderSyncPill() {
  const pill = $('#sync-pill');
  pill.hidden = !state.sync.connected;
  pill.textContent = syncLabel(state.sync);
  pill.dataset.state = state.sync.state;
}

function renderSyncBox() {
  const box = dlg.open && $('#sync-box');
  if (!box) return;
  const i = state.sync;
  const sb = $('#steam-box');
  if (sb && !!sb.querySelector('[data-steam-on]') !== !!i.connected) { sb.innerHTML = steamSection(); bindSteamSection(); }

  if (i.connected) {
    let line;
    if (i.state === 'syncing') line = `Syncing with <strong>${esc(i.repo)}</strong>…`;
    else if (i.state === 'error') line = `<strong>Sync error.</strong> ${esc(i.error)}`;
    else if (i.state === 'offline') line = esc(i.error || 'Offline. Changes are kept on this device and upload later.');
    else line = `Connected to <strong>${esc(i.repo)}</strong>${i.lastSyncedAt ? ` · last synced ${esc(timeLabel(i.lastSyncedAt))}` : ''}.`;
    box.innerHTML = `
      <div class="${i.state === 'error' ? 'banner' : ''}"><p>${line}</p></div>
      <p class="hint">Changes upload a moment after you make them; other devices pick them up within a minute. File: <code>${esc(i.path)}</code></p>
      <div class="actions">
        <button class="btn" id="s-now" ${i.state === 'syncing' ? 'disabled' : ''}>Sync now</button>
        <button class="btn ghost danger" id="s-off">Disconnect</button>
      </div>`;
    $('#s-now').addEventListener('click', () => sync.syncNow().then(() => toast('Synced.'), (e) => toast(e.message || 'Sync failed.', 'error')));
    $('#s-off').addEventListener('click', () => { sync.disconnect(); toast('Sync stopped. Your data stays on this device and in the repo.'); });
    return;
  }

  const d = sync.defaults();
  box.innerHTML = `
    <p class="muted">Keep your library in a <strong>private</strong> GitHub repo, so it's saved off this device and shared between your devices. The app still works offline.</p>
    <form id="s-form" class="gform" autocomplete="off">
      <div class="row">
        <label>GitHub user<input id="s-owner" autocapitalize="none" spellcheck="false" value="${esc(d.owner)}" placeholder="Lonesurvivor112"></label>
        <label>Private repo<input id="s-repo" autocapitalize="none" spellcheck="false" value="${esc(d.repo)}" placeholder="gamelist-db"></label>
      </div>
      <div class="row">
        <label>Branch<input id="s-branch" autocapitalize="none" spellcheck="false" value="${esc(d.branch)}"></label>
        <label>File<input id="s-path" autocapitalize="none" spellcheck="false" value="${esc(d.path)}"></label>
      </div>
      <label>Fine-grained token<input id="s-token" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="github_pat_…"></label>
      <p class="hint">GitHub → Settings → Developer settings → Fine-grained tokens. Repository access: <strong>only</strong> the private data repo. Permission: <strong>Contents: Read and write</strong>. The token is stored on this device only.</p>
      <div class="form-actions"><button class="btn primary" type="submit" id="s-go">Connect</button></div>
    </form>`;
  $('#s-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const go = $('#s-go');
    go.disabled = true;
    go.textContent = 'Connecting…';
    sync.connect({
      owner: $('#s-owner').value, repo: $('#s-repo').value, branch: $('#s-branch').value,
      path: $('#s-path').value, token: $('#s-token').value,
    }).then(() => { toast('Cloud sync is on.'); openSettings(); },
      (err) => { openSettings(); if (!err.cancelled) toast(err.message || 'Could not connect.', 'error'); });
  });
}

/* First connect, when this device and the cloud both hold a library. */
function chooseLibrary(local, cloud) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const line = (c) => `${plural(c.games, 'game')} (${c.completed} completed)`;
    openDialog(`
      <div class="dlg-head"><h2>Which library should win?</h2></div>
      <p>This device and the cloud both have a library.</p>
      <ul class="mini-list plain"><li><span>This device</span><strong>${line(local)}</strong></li><li><span>Cloud</span><strong>${line(cloud)}</strong></li></ul>
      <p class="hint">Whichever you don't pick is kept: a device copy goes to <code>conflicts/</code> in the repo, and the cloud copy stays in the repo history.</p>
      <div class="form-actions">
        <button class="btn" id="c-cancel">Cancel</button>
        <button class="btn" id="c-device">Keep this device's</button>
        <button class="btn primary" id="c-cloud">Use the cloud copy</button>
      </div>`);
    $('#c-cancel').addEventListener('click', () => done(null));
    $('#c-device').addEventListener('click', () => done('device'));
    $('#c-cloud').addEventListener('click', () => done('cloud'));
    dlg.addEventListener('close', () => done(null), { once: true });
  });
}

/* Save a file: the share sheet on phones (so it can go to Files / iCloud), a download elsewhere. */
async function saveFile(name, text, type) {
  const blob = new Blob([text], { type });
  const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  if (mobile && navigator.canShare) {
    const file = new File([blob], name, { type });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return true; }
      catch (e) { if (e.name === 'AbortError') return false; }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

function markBackedUp() {
  state.lastBackup = Date.now();
  store.setMeta('lastBackupAt', state.lastBackup).catch(() => {});
}

async function exportJson() {
  try {
    const data = await store.exportAll();
    if (await saveFile(`gamelist-backup-${stamp()}.json`, JSON.stringify(data, null, 2), 'application/json')) {
      markBackedUp(); toast('Backup saved.'); openSettings();
    }
  } catch { toast('Could not save the backup.', 'error'); }
}

function exportCsv() {
  const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [['Title', 'Status', 'Platform', 'Hours', 'Rating', 'Completion', 'Started', 'Finished', 'Developer', 'Released', 'Genres', 'Notes']];
  [...state.games].sort((a, b) => a.title.localeCompare(b.title)).forEach((g) => rows.push([
    g.title, STATUS[g.status].label, g.platform, g.hours ?? '', g.rating ?? '', g.status === 'completed' ? g.completion : '',
    g.startedAt, g.finishedAt, g.developer, g.releaseDate, (g.genres || []).join('; '), g.notes,
  ]));
  saveFile(`gamelist-${stamp()}.csv`, rows.map((r) => r.map(cell).join(',')).join('\r\n'), 'text/csv')
    .then((ok) => ok && toast('Spreadsheet saved.'), () => toast('Could not save the file.', 'error'));
}

function readBackup(file) {
  file.text().then((text) => {
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (Array.isArray(data)) data = { games: data }; // accepts the older plain-list export too
    if (!data || !Array.isArray(data.games)) { toast('That file is not a GameList backup.', 'error'); return; }
    confirmDialog('Restore this backup?',
      `It holds <strong>${plural(data.games.length, 'game')}</strong>. Everything currently in the app is replaced${state.sync.connected
        ? ', and the cloud copy is updated to match (its old version stays in the repo history).' : '. This cannot be undone.'}`,
      'Replace everything',
      async () => {
        try {
          await store.replaceAll(data);
          dlg.close();
          location.hash = '#/';
          toast(`Restored ${plural(data.games.length, 'game')}.`);
        } catch (e) { toast(e.message || 'Restore failed.', 'error'); }
      });
  }, () => toast('Could not read that file.', 'error'));
}

// ---------- Steam library ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function steamSection() {
  const on = state.sync.connected;
  return `
    <h3 class="eyebrow">Steam library</h3>
    <p class="muted">Pull in every game you own on Steam, with hours played. Importing again only adds new games and updates hours and last-played dates. Your statuses, notes and ratings are never changed.</p>
    <div class="actions">
      <button class="btn primary" id="b-steam">Import from Steam</button>
      ${on && prefs.get('steamWorkflow') === '1' ? '<button class="btn" id="b-steam-sync">Sync from Steam</button>' : ''}
    </div>
    ${on ? `<p class="hint" data-steam-on>Optional: <button class="linkbtn" id="b-steam-setup">set up one-click Steam sync</button>. It keeps your Steam key as a secret in your private GitHub repo instead of you pasting it each time.</p>` : ''}`;
}

function bindSteamSection() {
  $('#b-steam').addEventListener('click', openSteamImport);
  $('#b-steam-sync')?.addEventListener('click', syncFromSteam);
  $('#b-steam-setup')?.addEventListener('click', () => openSteamSetup(''));
}

/* One click: start the workflow in the private repo, wait for its file, merge. */
async function syncFromSteam() {
  openDialog(`
    <div class="dlg-head"><h2>Sync from Steam</h2><button class="x" data-close aria-label="Close">×</button></div>
    <p id="sx-msg">Asking Steam for your library…</p>
    <p class="hint">This usually takes 20–40 seconds. You can close this and keep using the app.</p>`);
  const say = (html) => { const el = $('#sx-msg'); if (el) el.innerHTML = html; return !!el; };
  try {
    const before = await sync.readFile(steam.LIBRARY_PATH);
    const startedAt = Date.now();
    try {
      await sync.runWorkflow(steam.WORKFLOW_FILE);
    } catch (e) {
      if (e.status === 404) { openSteamSetup("The Steam workflow isn't in your private repo yet."); return; }
      if (e.status === 403) { openSteamSetup("Your token isn't allowed to start the Steam workflow yet (step 1)."); return; }
      throw e;
    }
    for (let i = 1; i <= 36; i++) {
      await sleep(5000);
      if (!$('#sx-msg')) return; // closed
      const now = await sync.readFile(steam.LIBRARY_PATH);
      if (now && (!before || now.sha !== before.sha)) { previewSteam(now.text); return; }
      const run = await sync.latestRun(steam.WORKFLOW_FILE);
      if (run && run.status === 'completed' && run.conclusion !== 'success' && Date.parse(run.createdAt) > startedAt - 30000) {
        say(`<strong>The Steam fetch failed.</strong> Usually the <code>STEAM_API_KEY</code> or <code>STEAM_ID</code> secret is missing or wrong, or your Steam game details are private.
          <a href="${esc(safeUrl(run.url))}" target="_blank" rel="noopener noreferrer">See what went wrong ↗</a>`);
        return;
      }
      say(`Asking Steam for your library… ${i * 5}s`);
    }
    say("Steam's data hasn't arrived yet. Try again in a minute.");
  } catch (e) {
    say(esc(e.message || 'Sync failed.'));
  }
}

function openSteamSetup(reason) {
  const repo = sync.repoWebUrl();
  openDialog(`
    <div class="dlg-head"><h2>Set up Steam sync</h2><button class="x" data-close aria-label="Close">×</button></div>
    ${reason ? `<div class="banner"><p>${esc(reason)}</p></div>` : ''}
    <p class="muted">Steam doesn't let web pages read your library, so a small GitHub Action in your private repo (<strong>${esc(state.sync.repo)}</strong>) fetches it for the app. Your Steam key stays in GitHub as a secret. This is a one-time setup.</p>
    <ol class="steps">
      <li><strong>Give your GitHub token two more permissions.</strong> Edit your fine-grained token and set <strong>Actions: Read and write</strong> and <strong>Workflows: Read and write</strong>, then save. The token itself stays the same.
        <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener noreferrer">Open token settings ↗</a></li>
      <li><strong>Add the workflow to your repo.</strong>
        <div class="actions"><button class="btn" id="ss-add">Add it for me</button><span id="ss-add-msg" class="small"></span></div></li>
      <li><strong>Add two secrets to your private repo:</strong> <code>STEAM_API_KEY</code> (free from <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a>; for the domain, type anything, e.g. <code>localhost</code>) and <code>STEAM_ID</code> (the 17-digit number on Steam's Account details page).
        <a href="${esc(repo)}/settings/secrets/actions/new" target="_blank" rel="noopener noreferrer">Add a secret ↗</a></li>
      <li>In Steam, make sure <strong>Privacy settings → Game details</strong> is <strong>Public</strong>.</li>
    </ol>
    <div class="form-actions"><button class="btn" data-close>Close</button><button class="btn primary" id="ss-sync">Sync from Steam</button></div>`);
  $('#ss-sync').addEventListener('click', syncFromSteam);
  $('#ss-add').addEventListener('click', async () => {
    const btn = $('#ss-add');
    const msg = $('#ss-add-msg');
    btn.disabled = true;
    msg.textContent = 'Adding…';
    try {
      await sync.writeFile(steam.WORKFLOW_PATH, steam.WORKFLOW_YAML, 'GameList: add Steam sync workflow');
      msg.textContent = '✓ Added';
      prefs.set('steamWorkflow', '1');
    } catch (e) {
      btn.disabled = false;
      msg.textContent = e.status === 403 || e.status === 404
        ? 'GitHub refused. Give the token Workflows: Read and write (step 1), then try again.'
        : e.message || 'Could not add it.';
    }
  });
}

/* Fallback with no cloud sync: open the API page in a tab, paste it back. */
function openSteamImport() {
  openDialog(`
    <div class="dlg-head"><h2>Import from Steam</h2><button class="x" data-close aria-label="Close">×</button></div>
    <form id="st-form" class="gform" autocomplete="off">
      <ol class="steps">
        <li><strong>Get a Steam API key</strong> (or use the one in your password manager). Open <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey</a> and sign in. For <em>Domain Name</em>, type <code>localhost</code>, tick the agreement and click <strong>Register</strong>. Copy the key. It's 32 letters and numbers.</li>
        <li><strong>Find your Steam ID.</strong> Open <a href="https://store.steampowered.com/account/" target="_blank" rel="noopener noreferrer">store.steampowered.com/account</a>. Under your account name it says <em>Steam ID: 7656…</em>. Copy that 17-digit number. GameList remembers it next time.</li>
        <li><strong>Enter both here and open your library.</strong>
          <div class="row">
            <label>Steam ID<input id="st-id" inputmode="numeric" autocapitalize="none" spellcheck="false" placeholder="7656119…" value="${esc(prefs.get('steamUser', ''))}"></label>
            <label>Steam API key<input id="st-key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="32 letters and numbers"></label>
          </div>
          <div class="actions"><button type="button" class="btn" id="st-open">Open my Steam library ↗</button></div></li>
        <li><strong>Copy what Steam shows.</strong> A new tab opens with a page of text. Press <kbd>Ctrl</kbd>+<kbd>A</kbd> then <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>Cmd</kbd> on a Mac), then close that tab. Its address contains your key.</li>
        <li><strong>Paste it below</strong> and click <strong>Continue</strong>. You'll see what will change before anything is saved.</li>
      </ol>
      <p class="hint">GameList never saves your key. If Steam shows no games, set <strong>Privacy settings → Game details</strong> to <strong>Public</strong> on your Steam profile.</p>
      <textarea id="st-text" rows="5" spellcheck="false" placeholder='{"response":{"game_count":…'></textarea>
      <div class="form-actions">
        <button type="button" class="btn" id="st-file-btn">Or choose a saved file…</button>
        <input id="st-file" type="file" accept="application/json,.json,.txt" hidden>
        <button class="btn primary" type="submit">Continue</button>
      </div>
    </form>`);

  $('#st-open').addEventListener('click', () => {
    const user = steam.parseUser($('#st-id').value);
    const key = $('#st-key').value.trim();
    if (!user) { toast('Enter your 17-digit Steam ID (it starts with 7656).', 'error'); return; }
    if (!/^[A-F0-9]{32}$/i.test(key)) { toast('A Steam Web API key is 32 letters and numbers.', 'error'); return; }
    prefs.set('steamUser', user);
    const url = 'https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?' + new URLSearchParams({
      key, steamid: user, include_appinfo: '1', include_played_free_games: '1', format: 'json',
    });
    window.open(url, '_blank', 'noopener,noreferrer');
    $('#st-key').value = '';
    $('#st-text').focus();
  });
  const file = $('#st-file');
  $('#st-file-btn').addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (f) f.text().then(previewSteam, () => toast('Could not read that file.', 'error'));
  });
  $('#st-form').addEventListener('submit', (e) => { e.preventDefault(); previewSteam($('#st-text').value); });
}

function previewSteam(text) {
  const list = steam.parseLibrary(text);
  if (list === null) { toast("That isn't Steam library data. Copy the whole page and try again.", 'error'); return; }
  if (!list.length) {
    toast('Steam sent back no games. In Steam, set Privacy settings → Game details to Public, then try again.', 'error');
    return;
  }
  const plan = steam.plan(list, state.games, lookup.steamArt);
  const nothing = !plan.played.length && !plan.unplayed.length && !plan.updates.length;
  openDialog(`
    <div class="dlg-head"><h2>Steam library</h2><button class="x" data-close aria-label="Close">×</button></div>
    <p>Found <strong>${plural(plan.total, 'game')}</strong> on Steam.${nothing ? ' Your library is already up to date.' : ''}</p>
    <ul class="mini-list plain">
      <li><span>New games you've played</span><strong>${plan.played.length}</strong></li>
      <li><span>New games you've never played</span><strong>${plan.unplayed.length}</strong></li>
      <li><span>Games with new hours or play dates</span><strong>${plan.updates.length}</strong></li>
      <li><span>Already up to date</span><strong>${plan.unchanged}</strong></li>
    </ul>
    ${plan.unplayed.length ? `<label class="check"><input type="checkbox" id="st-unplayed" checked> Add the ${plural(plan.unplayed.length, 'game')} you've never played, as <strong>Unplayed</strong></label>` : ''}
    <p class="hint">New games you've played go to <strong>Played</strong>, or <strong>Playing</strong> if you played them in the last two weeks. Games already in your library only get their hours and last-played date updated; an <strong>Unplayed</strong> game moves to Played once it has hours. Steam can't tell whether you finished a game, so mark those <strong>Completed</strong> yourself.</p>
    <div class="form-actions">${nothing
      ? '<button class="btn primary" data-close>Done</button>'
      : '<button class="btn" data-close>Cancel</button><button class="btn primary" id="st-go">Update my library</button>'}</div>`);
  $('#st-go')?.addEventListener('click', async () => {
    const go = $('#st-go');
    go.disabled = true;
    go.textContent = 'Updating…';
    const added = plan.played.concat($('#st-unplayed')?.checked ? plan.unplayed : []);
    try {
      await store.putMany('games', plan.updates.concat(added));
      dlg.close();
      location.hash = '#/';
      toast([added.length ? `Added ${plural(added.length, 'game')}` : '', plan.updates.length ? `updated ${plural(plan.updates.length, 'game')}` : '']
        .filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase()) + ' from Steam.');
      enrichSteam();
    } catch (e) {
      toast(e.message || 'Update failed.', 'error');
      go.disabled = false;
      go.textContent = 'Update my library';
    }
  });
}

/* Fill in developer, genres, etc. for Steam games from Wikidata, 40 at a time. */
let enriching = false;
async function enrichSteam() {
  if (enriching || navigator.onLine === false) return;
  enriching = true;
  try {
    for (;;) {
      const todo = state.games.filter((g) => g.steamId && !g.sourceId && !g.lookedUp).slice(0, 40);
      if (!todo.length) break;
      const info = await lookup.steamInfo(todo.map((g) => g.steamId));
      const has = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
      const current = new Map(state.games.map((g) => [g.id, g]));
      const recs = todo.map((t) => current.get(t.id)).filter(Boolean).map((g) => {
        const r = Object.assign({}, g, { lookedUp: stamp() });
        const i = info[g.steamId];
        if (i) {
          r.source = 'wikidata';
          for (const [k, v] of Object.entries(i)) if (has(v) && !has(g[k])) r[k] = v;
        }
        return r;
      });
      await store.putMany('games', recs);
    }
  } catch (e) {
    console.warn('Steam game details did not load', e);
  } finally {
    enriching = false;
  }
}

/* A game page's description comes from Wikipedia the first time it's opened. */
const describing = new Set();
function loadDescription(g) {
  if (!g.wikiTitle || g.description || describing.has(g.id)) return;
  describing.add(g.id);
  lookup.describe(g.wikiTitle).then((d) => {
    if (!d || !d.description) return;
    const patch = { description: d.description };
    if (!g.wikiUrl && d.wikiUrl) patch.wikiUrl = d.wikiUrl;
    if (!g.artUrl && d.artUrl) patch.artUrl = d.artUrl;
    return store.update('games', g.id, patch);
  }).catch(() => {});
}

// ---------- stats ----------
function bars(rows, fmt = (v) => v) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return rows.length ? rows.map(([label, v, extra]) => `
    <div class="bar-row">
      <span class="bar-label">${esc(label)}</span>
      <div class="bar"><i style="width:${(v / max) * 100}%"></i></div>
      <span class="bar-val">${esc(fmt(v))}${extra ? `<small>${esc(extra)}</small>` : ''}</span>
    </div>`).join('') : '<p class="muted">Nothing to show yet.</p>';
}

function renderStats() {
  const games = state.games;
  const played = games.filter((g) => g.status !== 'backlog' && g.status !== 'unplayed');
  const completed = games.filter((g) => g.status === 'completed');
  const thisYear = String(new Date().getFullYear());
  const years = [...new Set([thisYear, ...played.map(yearOf).filter(Boolean)])].sort().reverse();
  if (!years.includes(state.statsYear)) state.statsYear = thisYear;
  const y = state.statsYear;

  const yearGames = played.filter((g) => yearOf(g) === y);
  const yearDone = completed.filter((g) => (g.finishedAt || '').startsWith(y));
  const rated = played.filter((g) => g.rating);
  const avg = rated.length ? num(rated.reduce((s, g) => s + Number(g.rating), 0) / rated.length) : null;

  const perYear = [...years].sort().slice(-10).map((yr) => [
    yr,
    totalHours(played.filter((g) => yearOf(g) === yr)),
    `${completed.filter((g) => (g.finishedAt || '').startsWith(yr)).length} done`,
  ]).filter((r) => r[1] || r[2] !== '0 done');

  const platMap = {};
  for (const g of played) {
    const p = g.platform || 'Unknown';
    platMap[p] ??= { h: 0, n: 0 };
    platMap[p].h += Number(g.hours) || 0; platMap[p].n++;
  }
  const plat = Object.entries(platMap).sort((a, b) => b[1].h - a[1].h || b[1].n - a[1].n)
    .map(([p, v]) => [p, v.h, plural(v.n, 'game')]);

  const genreMap = {};
  for (const g of completed) for (const gen of g.genres || []) genreMap[gen] = (genreMap[gen] || 0) + 1;
  const genres = Object.entries(genreMap).sort((a, b) => b[1] - a[1]).slice(0, 8);

  const recent = [...yearDone].sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));

  view.innerHTML = `
    <div class="stats-head">
      <h1>Stats</h1>
      <label class="year-pick">Year
        <select id="year">${years.map((yr) => `<option ${yr === y ? 'selected' : ''}>${yr}</option>`).join('')}</select>
      </label>
    </div>
    <div class="tiles">
      <div class="tile accent"><b>${yearDone.length}</b><span>Completed in ${y}</span></div>
      <div class="tile accent"><b>${fmtHours(totalHours(yearGames)) || '0h'}</b><span>Played in ${y}</span></div>
      <div class="tile"><b>${completed.length}</b><span>Completed all-time</span></div>
      <div class="tile"><b>${fmtHours(totalHours(played)) || '0h'}</b><span>Hours all-time</span></div>
      <div class="tile"><b>${games.filter((g) => g.status === 'backlog').length}</b><span>Want to play</span></div>
      <div class="tile"><b>${avg ?? '—'}</b><span>Average rating</span></div>
    </div>
    <p class="muted small stats-note">Hours count toward the year you finished a game, or the year you started it if you haven't finished. Games without dates only count toward all-time totals.</p>
    <div class="detail-grid">
      <section class="panel"><h2>Hours by year</h2>${bars(perYear, fmtHours)}</section>
      <section class="panel"><h2>Hours by platform</h2>${bars(plat, fmtHours)}</section>
      <section class="panel"><h2>Favorite genres <small class="muted">(completed games)</small></h2>${bars(genres)}</section>
      <section class="panel">
        <h2>Finished in ${y}</h2>
        ${recent.length ? `<ul class="mini-list">${recent.map((g) => `
          <li><a href="#/game/${esc(g.id)}"><span>${esc(g.title)}</span><span class="muted small">${fmtDate(g.finishedAt)}${g.hours ? ` · ${fmtHours(g.hours)}` : ''}</span></a></li>`).join('')}</ul>`
          : `<p class="muted">No games finished in ${y} yet.</p>`}
      </section>
    </div>`;

  $('#year').addEventListener('change', (e) => { state.statsYear = e.target.value; renderStats(); });
}

// ---------- boot ----------
$('#add-btn').addEventListener('click', openAdd);
$('#settings-btn').addEventListener('click', openSettings);
$('#sync-pill').addEventListener('click', openSettings);

if (!('indexedDB' in window)) {
  view.innerHTML = '<div class="empty"><h2>Storage unavailable</h2><p>This browser won\'t let the app save anything. Turn off private browsing and try again.</p></div>';
} else {
  store.persist().catch(() => {});
  store.subscribe('games', (rows) => {
    state.games = rows;
    if (state.ready && !(dlg.open && $('#gf'))) route();
  });
  Promise.all([store.getMeta('lastBackupAt'), store.all('games')])
    .then(([lastBackup]) => { state.lastBackup = typeof lastBackup === 'number' ? lastBackup : null; })
    .catch((e) => console.error(e))
    .then(() => { state.ready = true; route(); setTimeout(enrichSteam, 4000); })
    .then(() => sync.init({
      status(i) {
        const wasConnected = state.sync.connected;
        state.sync = i;
        renderSyncPill();
        renderSyncBox();
        if (wasConnected !== i.connected && !location.hash.includes('/game/') && !dlg.open) route();
      },
      canApply: () => !(dlg.open && $('#gf')), // don't swap data under a half-filled form
      choose: chooseLibrary,
      notice: (m) => toast(m),
    }))
    .catch((e) => console.warn('Cloud sync did not start', e));
}

if ('serviceWorker' in navigator) {
  // When a new version takes over, reload so it's used straight away
  // (unless a dialog is open, so nothing half-typed is lost).
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (dlg.open) { toast('GameList was updated. Reload the page to get the new version.'); return; }
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service worker did not register', e));
  });
}
