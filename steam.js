/* steam.js — reading a Steam library and merging it into GameList.

   Steam's API blocks requests from web pages, so the library arrives one of
   two ways:
   - Sync: a GitHub Action in the private data repo fetches it with the API
     key kept as a repo secret, and commits steam-library.json. The app starts
     that workflow and reads the file through the cloud-sync connection.
   - Paste: the person opens the API page in a tab and pastes it back.

   Merging only ever adds new games and updates Steam stats (hours, last
   played). Titles, statuses, notes, ratings and dates you set are left alone. */

export const WORKFLOW_FILE = 'gamelist-steam.yml';
export const WORKFLOW_PATH = '.github/workflows/' + WORKFLOW_FILE;
export const LIBRARY_PATH = 'steam-library.json';

export const WORKFLOW_YAML = [
  '# Added by GameList. Fetches your Steam library when the app asks for it,',
  '# using the STEAM_API_KEY and STEAM_ID repo secrets, and saves it as',
  '# steam-library.json for the app to read.',
  'name: GameList Steam library',
  'on:',
  '  workflow_dispatch:',
  'permissions:',
  '  contents: write',
  'concurrency:',
  '  group: gamelist-steam',
  'jobs:',
  '  fetch:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - name: Fetch the Steam library',
  '        env:',
  '          STEAM_API_KEY: ${{ secrets.STEAM_API_KEY }}',
  '          STEAM_ID: ${{ secrets.STEAM_ID }}',
  '        run: |',
  '          if [ -z "$STEAM_API_KEY" ] || [ -z "$STEAM_ID" ]; then',
  '            echo "::error::Add the STEAM_API_KEY and STEAM_ID secrets under Settings > Secrets and variables > Actions."',
  '            exit 1',
  '          fi',
  '          curl -sSf --retry 3 -G "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/" \\',
  '            --data-urlencode "key=$STEAM_API_KEY" --data-urlencode "steamid=$STEAM_ID" \\',
  '            -d include_appinfo=1 -d include_played_free_games=1 -d format=json -o raw.json \\',
  '            || { echo "::error::Steam refused the request. Check the STEAM_API_KEY and STEAM_ID secrets."; exit 1; }',
  "          if ! jq -e '(.response.games // []) | length > 0' raw.json > /dev/null; then",
  '            echo "::error::Steam returned no games. In Steam, set Privacy settings > Game details to Public."',
  '            exit 1',
  '          fi',
  "          jq '{app: \"gamelist-steam\", version: 1, fetchedAt: (now | todate), games: [.response.games[] | {appid, name, playtime_forever, playtime_2weeks: (.playtime_2weeks // 0), rtime_last_played: (.rtime_last_played // 0)}] | sort_by(.appid)}' raw.json > steam-library.json",
  '          rm raw.json',
  '      - name: Save it to the repo',
  '        run: |',
  '          git config user.name "github-actions[bot]"',
  '          git config user.email "41898283+github-actions[bot]@users.noreply.github.com"',
  '          git add steam-library.json',
  '          git commit -q -m "Steam library $(date -u +%Y-%m-%dT%H:%MZ)"',
  '          for i in 1 2 3; do git pull -q --rebase && git push -q && exit 0; sleep 5; done',
  '          exit 1',
  '',
].join('\n');

/* "https://steamcommunity.com/profiles/7656119…" or the bare 17-digit ID */
export function parseUser(text) {
  const s = String(text || '').trim();
  const m = s.match(/steamcommunity\.com\/profiles\/(\d{17})/i) || s.match(/^(\d{17})$/);
  return m ? m[1] : '';
}

/* Steam's GetOwnedGames JSON (or our steam-library.json) -> list, [] when
   Steam sent no games, null when it isn't Steam data at all. */
export function parseLibrary(text) {
  let data;
  try { data = JSON.parse(String(text || '').trim()); } catch { return null; }
  const list = Array.isArray(data) ? data : (data && data.response && data.response.games) || (data && data.games);
  if (!Array.isArray(list)) return data && data.response ? [] : null;
  return list.filter((x) => x && /^\d{1,10}$/.test(String(x.appid))).map((x) => ({
    appid: String(x.appid),
    name: String(x.name || '').trim().slice(0, 300) || `Steam app ${x.appid}`,
    minutes: Math.max(0, Number(x.playtime_forever) || 0),
    recent: Number(x.playtime_2weeks) > 0,
    last: Number(x.rtime_last_played) > 0 ? new Date(Number(x.rtime_last_played) * 1000).toISOString().slice(0, 10) : '',
  }));
}

const titleKey = (t) => String(t || '').toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');
const hoursOf = (item) => Math.round(item.minutes / 6) / 10;
const statusFor = (item) => (item.minutes === 0 ? 'unplayed' : item.recent ? 'playing' : 'played');

/* Steam stats onto a game already in the library. Returns the updated record,
   or null when nothing changed. Only ever raises hours, moves the last-played
   date forward, and moves Unplayed to Played/Playing once there are hours. */
function mergeStats(g, item, steamArt) {
  const patch = {};
  if (g.steamId !== item.appid) {
    patch.steamId = item.appid;
    if (!g.coverUrl) Object.assign(patch, steamArt(item.appid));
  }
  const onSteam = !g.platform || g.platform === 'Steam';
  if (onSteam && hoursOf(item) > (Number(g.hours) || 0)) patch.hours = hoursOf(item);
  if (item.last && item.last > (g.lastPlayedAt || '')) patch.lastPlayedAt = item.last;
  if (g.status === 'unplayed' && item.minutes > 0) patch.status = statusFor(item);
  return Object.keys(patch).length ? Object.assign({}, g, patch) : null;
}

/* -> { total, played: [new], unplayed: [new], updates: [changed], unchanged } */
export function plan(list, games, steamArt) {
  const now = new Date().toISOString();
  const bySteam = new Map(games.filter((g) => g.steamId).map((g) => [g.steamId, g]));
  const byTitle = new Map(games.filter((g) => !g.steamId).map((g) => [titleKey(g.title), g]));
  const out = { total: 0, played: [], unplayed: [], updates: [], unchanged: 0 };
  const seen = new Set();
  for (const item of list) {
    if (seen.has(item.appid)) continue;
    seen.add(item.appid);
    out.total++;
    let g = bySteam.get(item.appid);
    if (!g && byTitle.has(titleKey(item.name))) {
      g = byTitle.get(titleKey(item.name));
      byTitle.delete(titleKey(item.name));
    }
    if (g) {
      const r = mergeStats(g, item, steamArt);
      if (r) out.updates.push(Object.assign(r, { updatedAt: now }));
      else out.unchanged++;
      continue;
    }
    (item.minutes > 0 ? out.played : out.unplayed).push(Object.assign({
      title: item.name,
      status: statusFor(item),
      platform: 'Steam',
      hours: item.minutes > 0 ? hoursOf(item) : null,
      lastPlayedAt: item.last,
      source: 'steam',
      steamId: item.appid,
      addedAt: now,
    }, steamArt(item.appid)));
  }
  return out;
}
