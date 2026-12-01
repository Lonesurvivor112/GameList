# GameList

Keep track of the games you've **completed**, are **playing**, or **want to play**, across every platform: Steam, Epic, PlayStation, Xbox, Switch and more, all in one place.

- **Search a game by name** and it fills in the cover art, description, developer, release date, genres and platforms. It finds PC and console games, with no API key needed.
- **Log your playthrough:** status, platform, hours played, how far you got (story, side content or 100%), start and finish dates, a rating out of 10, and notes.
- **Stats:** games completed and hours played for any year, hours by platform, and your favorite genres.
- **Want to Play list** for your backlog.
- Works offline, and installs on your phone's home screen.

It's a plain static web app with no accounts, no server and no build step. Your library is stored in the browser (IndexedDB). Optionally, [cloud sync](#cloud-sync-private-github-repo) keeps a copy in a **private** GitHub repo and shares it between your devices.

**Live site:** https://lonesurvivor112.github.io/GameList/

---

## Where game info comes from

| What | Source |
| --- | --- |
| Search, developer, publisher, genres, platforms, release date, Steam app ID | [Wikidata](https://www.wikidata.org) |
| Description and box art | [Wikipedia](https://en.wikipedia.org) |
| Cover art for Steam games | Steam's image CDN, by app ID |

All three can be reached straight from the browser with no key. Steam's store API blocks browser requests, but its images load fine.

If a game can't be found, add it manually. Under **Artwork** in the edit form you can paste a Steam store link (to use its Steam artwork) or any `https://` image address as a custom cover.

## Steam library

GameList can pull in every game you own on Steam, with your hours played and the date you last played each one.

**Syncing again never overwrites your edits.** It only adds games that are new on Steam, raises hours, and moves last-played dates forward. Titles, statuses, notes, ratings and dates you've set are left alone. The one exception: an **Unplayed** game moves to **Played** once Steam shows hours for it.

New games are sorted like this:
- **0 hours:** Unplayed
- **Played in the last two weeks:** Playing
- **Anything else:** Played

Steam can't tell whether you finished a game, so mark those **Completed** yourself. Developer, genres and descriptions fill in by themselves.

### Import (the default)

Open it from **＋ Add game → Import your whole Steam library**, or from the cloud icon → **Import from Steam**.

1. **Get a Steam API key.** Go to [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey) and sign in. For *Domain Name*, type `localhost`, tick the agreement and click **Register**. Copy the key (32 letters and numbers) into your password manager.
2. **Find your Steam ID.** Go to [store.steampowered.com/account](https://store.steampowered.com/account/). Under your account name it says *Steam ID: 7656…*; copy that 17-digit number.
3. **Enter both** in GameList and click **Open my Steam library**.
4. **In the new tab,** press Ctrl+A then Ctrl+C, then close the tab (its address contains your key).
5. **Paste** into GameList and click **Continue**, check the summary, then click **Update my library**.

GameList never saves the key.

### Optional: one-click sync (needs cloud sync)

If you'd rather not paste, a GitHub Action in your private data repo can fetch the library for you. The trade-off is that your Steam key stays stored there as a repo secret. To set it up, click the cloud icon, then **set up one-click Steam sync**:
1. Edit your fine-grained GitHub token and add **Actions: Read and write** and **Workflows: Read and write**.
2. Click **Add it for me**. This commits `.github/workflows/gamelist-steam.yml` to the private repo.
3. Add the repo secrets `STEAM_API_KEY` and `STEAM_ID` under **Settings → Secrets and variables → Actions**.
4. In Steam, set **Privacy settings → Game details** to **Public**.

Then **Sync from Steam** runs the workflow, which takes 20 to 40 seconds. It uses the same merge rules as the import.

## Install it on your phone

1. Open the live link in **Safari** on iPhone, or Chrome on Android.
2. Tap **Share**, then **Add to Home Screen**.

On a PC, use the install icon in Chrome or Edge's address bar.

## Back it up

Click the **cloud icon** in the top bar:

- **Save backup (JSON):** the full backup and the file to keep. On a phone it opens the share sheet so you can save it to Files or iCloud Drive.
- **Export spreadsheet (CSV):** good for viewing or printing. It isn't a restore file.
- **Restore from JSON:** replaces what's in the app with a backup, after asking first.

If you haven't backed up in 30 days and cloud sync isn't on, the library shows a reminder.

## Cloud sync (private GitHub repo)

This works the same way as Bin & Shelf, VehicleVault and SnakApp. The app is public on GitHub Pages. Your **data** is one JSON file in a separate **private** repo, read and written through the GitHub API. The browser's copy stays the working copy, so the app still opens and edits with no signal, and the cloud catches up when there is one.

### Set it up once

1. On GitHub, create a new **private** repo, e.g. `gamelist-db`. Leave it empty or tick "Add a README"; either works. **Never use the app repo** (`GameList`): it's public, and the app refuses to sync into a public repo.
2. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token:
   - **Expiration:** 180 days (put a renewal reminder in your calendar)
   - **Repository access:** *Only select repositories* → `gamelist-db`
   - **Permissions → Repository → Contents:** Read and write. Nothing else.
3. In the app, click the cloud icon, enter your username, the repo name and the token, then **Connect**. Do the same on each device.

Classic tokens (`ghp_…`) are refused on purpose, because they usually reach every repo you own.

### How it behaves

- Each change uploads about 2 seconds after you make it. Every upload is a commit, so the repo history is a **full version history** of your library.
- Other devices pick changes up within a minute, or as soon as the app is reopened. The pill in the top bar shows *Synced / Syncing… / Offline / Sync error*.
- Offline edits are remembered, even if the app is closed, and upload later.
- **Conflicts:** if two devices both changed things between syncs, the newer copy wins and the other is kept. A losing device copy is committed to `conflicts/` in the private repo, and a losing cloud copy stays in the history.
- The first time a device connects and both it and the cloud hold a library, the app asks which one to keep.
- **Disconnect** stops syncing and wipes the token from that device.
- The cloud file is a normal backup file, so *Restore from JSON* accepts it.

## Security notes

- The token is stored in this browser's localStorage only. It's never put in the library, the cloud file or a backup.
- A Content-Security-Policy limits the page to its own scripts. The page can only talk to `api.github.com`, `www.wikidata.org` and `en.wikipedia.org`.
- Anything that comes from a backup file, the cloud or a game lookup is sanitized before it's stored and escaped before it's shown.
- **Shared origin:** every app at `lonesurvivor112.github.io/*` shares one browser origin. Give each app its **own** fine-grained token, scoped to that app's one data repo.
- If a device is lost, revoke the token on GitHub. The data in the repo is untouched.

## Hosting on GitHub Pages

The site deploys itself on every push to `main` (`.github/workflows/pages.yml`). Turn it on once under **Settings → Pages → Source: GitHub Actions**.

When you change app files, bump `VERSION` in `sw.js` so installed copies pick up the update. If you add a new `.js` file, also add it to `SHELL_FILES` in `sw.js` and to the `cp` line in the workflow.

## Running it locally

```sh
python -m http.server 8080
# then open http://localhost:8080/
```

## What is in here

```
index.html            the page shell and Content-Security-Policy
app.js                library, game page, add/edit form, stats, sync & backup UI
store.js              IndexedDB adapter + data sanitizing
sync.js               optional GitHub cloud sync to a private repo
lookup.js             game search and details (Wikidata, Wikipedia, Steam CDN)
steam.js              Steam library parsing, the sync workflow, and the update-only merge
styles.css            dark theme
sw.js                 service worker: offline app shell
manifest.webmanifest  name, icons, standalone display
icons/                icon SVGs and the PNGs made from them
tools/make-icons.py   regenerates the PNGs from the SVGs (needs Pillow)
```

### Data model

```js
game = {
  id, title, status,              // completed | playing | backlog | unplayed | played | dropped
  platform, hours, rating,        // rating 1–10
  completion, startedAt, finishedAt, lastPlayedAt, notes, addedAt, updatedAt,
  // filled in from the lookup:
  source, sourceId, steamId, wikiTitle, wikiUrl, storeUrl,
  coverUrl, headerUrl, artUrl, backgroundUrl,
  description, developer, publisher, releaseDate, genres[], platformsAvailable[],
  lookedUp                        // date a Steam import was matched against Wikidata
}
```

A backup or cloud file looks like `{ "app": "gamelist", "version": 1, "games": [ ... ] }`.
