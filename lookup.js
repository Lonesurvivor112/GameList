/* lookup.js — find a game's info from the browser, with no key and no server.

   Wikidata: search (limited to "instance of: video game"), developer,
   publisher, genres, platforms, release date and the Steam app ID.
   Wikipedia: the description and the box art.
   Steam image CDN: cover art by app ID. (Steam's store API blocks browser
   requests, but its images load fine in an <img>.) */

const WD = 'https://www.wikidata.org/w/api.php';
const WP = 'https://en.wikipedia.org';
const STEAM_IMG = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/';

async function getJSON(url) {
  let res;
  try {
    res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (e) {
    throw new Error(navigator.onLine === false ? 'You are offline.' : 'Could not reach the game database.');
  }
  if (!res.ok) throw new Error('Game database error ' + res.status + '.');
  return res.json();
}

const q = (params) => new URLSearchParams(Object.assign({ format: 'json', origin: '*' }, params)).toString();

export const steamArt = (id) => ({
  coverUrl: STEAM_IMG + id + '/library_600x900.jpg',
  headerUrl: STEAM_IMG + id + '/header.jpg',
  backgroundUrl: STEAM_IMG + id + '/library_hero.jpg',
  storeUrl: 'https://store.steampowered.com/app/' + id + '/',
});

/* "https://store.steampowered.com/app/305620/The_Long_Dark/" or "305620" -> "305620" */
export function parseSteamId(text) {
  const s = String(text || '').trim();
  const m = s.match(/store\.steampowered\.com\/app\/(\d+)/i) || s.match(/steamcommunity\.com\/app\/(\d+)/i) || s.match(/^(\d{1,10})$/);
  return m ? m[1] : '';
}

function claims(e, p) {
  const all = ((e.claims && e.claims[p]) || []).filter((c) => c.rank !== 'deprecated' && c.mainsnak && c.mainsnak.datavalue);
  const preferred = all.filter((c) => c.rank === 'preferred');
  return (preferred.length ? preferred : all).map((c) => c.mainsnak.datavalue.value);
}

/* Earliest, most precise release date. Wikidata times look like +2017-08-01T00:00:00Z. */
function releaseDate(e) {
  const dates = claims(e, 'P577')
    .map((v) => {
      const m = /^[+]?(\d{4})-(\d{2})-(\d{2})/.exec(v.time || '');
      return m ? { y: m[1], m: m[2], d: m[3], p: v.precision || 9 } : null;
    })
    .filter(Boolean);
  if (!dates.length) return { year: '', text: '' };
  const best = Math.max(...dates.map((d) => Math.min(d.p, 11)));
  const pick = dates.filter((d) => Math.min(d.p, 11) === best).sort((a, b) => (a.y + a.m + a.d).localeCompare(b.y + b.m + b.d))[0];
  let text = pick.y;
  if (best >= 11) text = new Date(+pick.y, +pick.m - 1, +pick.d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  else if (best === 10) text = new Date(+pick.y, +pick.m - 1, 1).toLocaleDateString(undefined, { year: 'numeric', month: 'short' });
  return { year: pick.y, text };
}

function parseEntity(e) {
  const label = (e.labels && e.labels.en && e.labels.en.value) || e.id;
  const rel = releaseDate(e);
  const ids = (p) => claims(e, p).map((v) => v.id).filter(Boolean);
  return {
    qid: e.id,
    title: label,
    blurb: (e.descriptions && e.descriptions.en && e.descriptions.en.value) || '',
    year: rel.year,
    releaseDate: rel.text,
    steamId: String(claims(e, 'P1733')[0] || ''),
    wikiTitle: (e.sitelinks && e.sitelinks.enwiki && e.sitelinks.enwiki.title) || '',
    devIds: ids('P178'),
    pubIds: ids('P123'),
    genreIds: ids('P136'),
    platIds: ids('P400'),
  };
}

async function wikiThumbs(titles) {
  const out = {};
  if (!titles.length) return out;
  try {
    const r = await getJSON(WP + '/w/api.php?' + q({
      action: 'query', titles: titles.join('|'), prop: 'pageimages', piprop: 'thumbnail',
      pithumbsize: '240', pilicense: 'any', redirects: '1',
    }));
    const pages = (r.query && r.query.pages) || {};
    Object.values(pages).forEach((p) => { if (p.thumbnail) out[p.title] = p.thumbnail.source; });
  } catch (e) { /* thumbnails are a nicety */ }
  return out;
}

/* -> [{ qid, title, year, blurb, steamId, wikiTitle, image, ... }] */
export async function search(term) {
  const s = await getJSON(WD + '?' + q({
    action: 'query', list: 'search', srsearch: term + ' haswbstatement:P31=Q7889', srlimit: '12', srprop: '',
  }));
  const ids = ((s.query && s.query.search) || []).map((r) => r.title);
  if (!ids.length) return [];
  const e = await getJSON(WD + '?' + q({
    action: 'wbgetentities', ids: ids.join('|'), props: 'labels|descriptions|claims|sitelinks',
    languages: 'en', languagefallback: '1', sitefilter: 'enwiki',
  }));
  const items = ids.map((id) => e.entities && e.entities[id]).filter((x) => x && !x.missing).map(parseEntity);
  const thumbs = await wikiThumbs(items.filter((i) => !i.steamId && i.wikiTitle).map((i) => i.wikiTitle));
  items.forEach((i) => {
    i.image = i.steamId ? STEAM_IMG + i.steamId + '/capsule_231x87.jpg' : thumbs[i.wikiTitle] || '';
  });
  return items;
}

const tidyGenre = (s) => {
  if (/^video games? (with|about|set|based|featuring)\b/i.test(s)) return ''; // topics, not genres
  const t = s.replace(/\s+(video\s+)?games?$/i, '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
};

async function labels(ids) {
  const out = {};
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 50) {
    const r = await getJSON(WD + '?' + q({
      action: 'wbgetentities', ids: unique.slice(i, i + 50).join('|'), props: 'labels', languages: 'en', languagefallback: '1',
    }));
    Object.entries(r.entities || {}).forEach(([id, ent]) => {
      if (ent.labels && ent.labels.en) out[id] = ent.labels.en.value;
    });
  }
  return out;
}

async function wikiSummary(title) {
  if (!title) return null;
  try {
    return await getJSON(WP + '/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')));
  } catch (e) { return null; }
}

/* Full info for one search result, shaped like a game record. */
export async function details(item) {
  const [names, summary] = await Promise.all([
    labels([...item.devIds, ...item.pubIds, ...item.genreIds, ...item.platIds]).catch(() => ({})),
    wikiSummary(item.wikiTitle),
  ]);
  const list = (ids) => ids.map((id) => names[id]).filter(Boolean);
  const art = summary && (summary.originalimage || summary.thumbnail);
  const wikiUrl = summary && summary.content_urls && summary.content_urls.desktop ? summary.content_urls.desktop.page : '';
  const g = {
    title: item.title,
    source: 'wikidata',
    sourceId: item.qid,
    steamId: item.steamId,
    wikiTitle: item.wikiTitle,
    wikiUrl,
    description: (summary && summary.extract) || item.blurb,
    developer: list(item.devIds).join(', '),
    publisher: list(item.pubIds).join(', '),
    genres: [...new Set(list(item.genreIds).map(tidyGenre).filter(Boolean))],
    platformsAvailable: list(item.platIds),
    releaseDate: item.releaseDate,
    artUrl: art ? art.source : '',
  };
  if (item.steamId) Object.assign(g, steamArt(item.steamId));
  else Object.assign(g, { coverUrl: g.artUrl, headerUrl: g.artUrl, backgroundUrl: g.artUrl, storeUrl: wikiUrl });
  return g;
}

/* Steam library enrichment: Wikidata items for many Steam app IDs at once.
   -> { [appid]: { sourceId, wikiTitle, developer, publisher, genres, platformsAvailable, releaseDate } } */
export async function steamInfo(appids) {
  const out = {};
  const ids = appids.map(String).filter((a) => /^\d{1,10}$/.test(a));
  if (!ids.length) return out;
  const s = await getJSON(WD + '?' + q({
    action: 'query', list: 'search', srlimit: '50', srprop: '',
    srsearch: 'haswbstatement:' + ids.map((a) => 'P1733=' + a).join('|'),
  }));
  const qids = ((s.query && s.query.search) || []).map((r) => r.title);
  if (!qids.length) return out;
  const e = await getJSON(WD + '?' + q({
    action: 'wbgetentities', ids: qids.join('|'), props: 'labels|descriptions|claims|sitelinks',
    languages: 'en', languagefallback: '1', sitefilter: 'enwiki',
  }));
  const items = qids.map((id) => e.entities && e.entities[id]).filter((x) => x && !x.missing).map((ent) => {
    const item = parseEntity(ent);
    item.steamIds = claims(ent, 'P1733').map(String);
    return item;
  });
  const names = await labels(items.flatMap((i) => [...i.devIds, ...i.pubIds, ...i.genreIds, ...i.platIds])).catch(() => ({}));
  const list = (l) => l.map((id) => names[id]).filter(Boolean);
  for (const i of items) {
    const info = {
      sourceId: i.qid,
      wikiTitle: i.wikiTitle,
      developer: list(i.devIds).join(', '),
      publisher: list(i.pubIds).join(', '),
      genres: [...new Set(list(i.genreIds).map(tidyGenre).filter(Boolean))],
      platformsAvailable: list(i.platIds),
      releaseDate: i.releaseDate,
    };
    i.steamIds.filter((a) => ids.includes(a) && !out[a]).forEach((a) => { out[a] = info; });
  }
  return out;
}

/* The Wikipedia description and link for a game page, loaded when it's first opened. */
export async function describe(wikiTitle) {
  const s = await wikiSummary(wikiTitle);
  if (!s) return null;
  const art = s.originalimage || s.thumbnail;
  return {
    description: s.extract || '',
    wikiUrl: s.content_urls && s.content_urls.desktop ? s.content_urls.desktop.page : '',
    artUrl: art ? art.source : '',
  };
}
