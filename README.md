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

## Import your Steam library

Click the **cloud icon**, then **Import from Steam**. It adds every game you own on Steam, with your hours played and the date you last played each one. Run it again any time to update your hours. It never makes duplicates.

1. Get a free **Steam Web API key** at [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey). For the domain, type anything, e.g. `localhost`.
2. Find your **Steam ID**: the 17-digit number (starting `7656…`) on Steam's *Account details* page.
3. In the import window, enter both and click **Open my Steam library**. Steam opens your library as a page of text in a new tab.
4. Select all of it, copy it, paste it back into GameList and click **Continue**. You can also save that page as a file and choose the file instead.

Played games go to **Played**, or **Playing** if you played them in the last two weeks. Games you've never played are only added if you tick the box, and they go to **Want to Play**. Steam can't tell whether you finished a game, so move those to **Completed** yourself. Developer, genres and descriptions fill in by themselves shortly afterwards.

This takes a copy-and-paste because Steam's API blocks requests from web pages. Your API key is only used to build the link and isn't saved anywhere. If Steam returns no games, set **Privacy settings → Game details** to **Public** on your Steam profile.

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
styles.css            dark theme
sw.js                 service worker: offline app shell
manifest.webmanifest  name, icons, standalone display
icons/                icon SVGs and the PNGs made from them
tools/make-icons.py   regenerates the PNGs from the SVGs (needs Pillow)
```

### Data model

```js
game = {
  id, title, status,              // completed | playing | backlog | played | dropped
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
