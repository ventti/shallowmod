# ShallowMOD

A static, local-first Amiga module player, adapted from ShallowSID's Ionic interface. Search or browse Modland's Protracker composer folders, play a module, keep a queue, favorite tracks, create playlists, and share individual track links. Home follows ShallowSID with composer chips, listening-history shelves, and automatically assembled composer mixes. Playlists and favorites stay in this browser by default; optional encrypted sync needs no account.

## Run locally

```sh
python3 -m http.server 8000
# Open http://localhost:8000/
```

Serve the directory over HTTP(S); ES modules and workers do not work reliably from `file://`. Ionic is loaded from jsDelivr. An internet connection is needed for initial setup and Modland downloads. The included `data/index.json` contains metadata only, not songs.

To regenerate that index from Modland's current `allmods.zip`:

```sh
python3 tools/build_index.py
# Or, using an existing download:
python3 tools/build_index.py --zip /path/to/allmods.zip
```

The builder reads `allmods.txt`, retains `.mod` paths below `Protracker/` and their byte sizes, and derives the display title and composer from the path. It never downloads music. The 2026-12-16 live rebuild produced 80,873 entries (3,829,120 bytes) in **0.73 seconds wall-clock**, including the download on this machine. Times depend on network speed. If Python's macOS certificate bundle is missing, the builder falls back to system `curl`, with TLS verification still enabled.

## Using the player

Tap a result to play it and queue its list. The ellipsis offers favorites, queue, playlist, song info, link, and folder actions. Song info is also available from Now Playing and from track links. Browse groups Modland's Protracker composer folders by first letter (0–9 & other, A–Z); the groups are made by ShallowMOD and do not change archive paths. Nested folders remain available. The mini-player opens Now Playing on phones; on desktop it is a side panel. The browser and home-screen icons use ShallowSID’s logo shape with an Amiga-inspired rainbow. Settings includes A500/A1200 sound models, a post-stereo mix slider, ShallowSID-style Help, About, Privacy, accent-color control, and a sync page. Local playlists can be reordered and imported or exported as `.m3u`/`.m3u8` files containing Modland paths; unmatched entries are skipped. Tap or drag the waveform to seek; the waveform fills in as audio is rendered. Seeking outside the bounded 32-second PCM cache replays from the beginning in the worker, so a far seek may take a moment. Shuffle and repeat are in Now Playing. Repeat-one lets naturally looping modules continue through their tracker loop without restarting the emulator; repeat-all does the same when the queue contains one module, otherwise it repeats the queue. The time display wraps to the detected loop start. F00 is an explicit stop, so repeating a single module restarts it from the already loaded file. The retry button appears when an archive download or replay fails.

Song info shows the MOD's embedded title, used patterns, positions and sample slots through the last named or non-empty entry, including sample volume, length and loop markers. Sample names can also contain credits or messages. The composer is derived from the Modland folder. The catalogue provides file paths and sizes, not release dates. When the module is not already playing, the view requests just its 1,084-byte header using HTTP Range, stopping the response after the header if the server ignores Range. The parsed information stays in memory only. Unsupported or unavailable modules show an error and retry action.

Keyboard: **Space** play/pause, **Shift+Left/Right** previous/next, **F** favorite; when the waveform is focused, **Left/Right** seek five seconds and **Home/End** seek to the ends. Track links open ready to play; browsers require a user gesture before starting audio.

Downloads use segment-encoded paths under `https://modland.com/pub/modules/`. Song bytes are requested with `cache: no-store` and, like rendered audio, are held in memory only. Archive availability and CORS depend on Modland. Favorites, playlists, recent tracks, playback mode, and sound settings use local storage; clearing site data removes them. Cloud sync is optional and off by default; live playlist links, curation, local module-file playback, and SID-specific controls are not included.

## Install as an app

On supported desktop and Android browsers, use **Install ShallowMOD** on Home or **Install App** in Settings (or the browser's own install menu). On iPhone and iPad, use the install suggestion for instructions, then choose **Share → Add to Home Screen**. The suggestion can be dismissed for 30 days; the Settings action remains available. An installed app opens in its own window. Availability depends on the browser; the localhost development server intentionally does not register the service worker.

The service worker stores the public app shell and catalogue, and caches versioned interface libraries as they are used. Visit again online and open the views you need to make their lazy-loaded library components available when the connection is flaky. An internet connection is still required to download and play modules and to sync; MOD bytes, cloud sync requests, App Check traffic and private data are never saved in the service-worker cache. App assets are requested from the network first and fall back to the saved copy when offline; updates normally arrive on the next online visit. Clear site data to remove the cache. When editing the service worker or its shell list, bump its cache version. The browser test checks that the shell list matches the built files.

## Settings, backups and cloud sync

Settings follows ShallowSID's layout. **Playlist cloud sync** keeps playlists, favorites, recent items, play counts, search history, sound settings and appearance in step across devices. Create a key on the first device, then enter it or scan its QR code on the others. Data is encrypted on the device before upload; no account is required. Keep the sync key private: anyone with it can read, change or delete the synced data, and it cannot be recovered if lost.

Import and export work locally without Firebase. The JSON export is **not encrypted**; keep it private. Sync keys and passkey secrets are excluded. Import merges rather than replacing playlists or summing the same play counts twice; sound and appearance may change. ShallowMOD backups are not ShallowSID backups. Local `.m3u8` playlist import/export remains separate.

Sync uses an independent ShallowMOD Firebase project: Firestore in Finland (`europe-north1`), sync-only [rules](firestore.rules), and App Check with a domain-restricted reCAPTCHA Enterprise key. The public web settings in `js/sync-config.js` identify the app; they are not secrets. The Firebase API key is restricted to the app's domains and the Firestore and App Check APIs. Playback does not contact Firestore. App Check is loaded when sync first makes a request. Localhost uses an App Check debug token printed in the browser console; register that token in the Firebase App Check console before using the real database locally, or use the Firestore emulator for tests.

There is no Firestore TTL policy or scheduled deletion of inactive records. **Delete Synced Data** removes the current online copy, not local data or old encrypted key-transfer records from removing a device. Firestore TTL is optional and requires billing; changing it requires updating the privacy notice. Firebase's free quotas and reCAPTCHA Enterprise's free assessment limit are finite; monitor usage and enable billing only if appropriate.

The browser tests exercise encrypted sync and merge across three devices against an in-memory Firestore stand-in and a local Firestore emulator with the supplied rules, including key handover, removal, deletion and unproven writes. Production App Check and physical devices should also be checked when changing the configuration.

## Replay and limits

The included `assets/ust.wasm` is rebuilt from André Michelle's ProTracker repository at `95f93f223ef482abb314ad259240753bcd1b7eba` with ShallowMOD's A1200 filter extension; `assets/ptplay` comes from the same revision. They run Peter “Crayon” Hanning's original ProTracker 2.3A 68000 CIA replay routine inside an Amiga emulator. The default is PAL A500, Paula's original left/right channel placement, A500 output filtering with the tune-controlled LED filter, and no declicking. Settings can select the A1200 model (no fixed A500 low-pass, but the same tune-controlled LED filter approximation) and post-stereo mixing from original stereo (0%) to mono (100%). The mix is applied after emulation and responds immediately; changing models re-renders at the current position. Sound choices persist locally and participate in optional encrypted sync and user-data exports. A worker renders PCM for both playback and the waveform. The control-flow timeline handles speed/tempo, order jumps, pattern breaks, delays, and per-channel E6 pattern-loop state; it detects F00 or a repeated order/row/speed/tempo/loop state. Natural repeat-one playback (and repeat-all with a one-module queue) keeps the emulator running across that estimated boundary, preserving replay, sample and Paula state; other repeat-all queues use the boundary to advance. Timing is estimated from tracker ticks and can differ slightly from the emulated CIA's exact timing. Pathological timelines are limited to 45 minutes/200,000 rows.

The target is classic four-channel, 31-instrument ProTracker MODs with `M.K.`, `M!K!`, `M&K!`, or `N.T.` signatures, up to 1 MiB. Other module formats, larger files, malformed/truncated files, and unsupported signatures receive an error rather than being sent to the replay routine. Not every file indexed by Modland is necessarily a valid classic ProTracker MOD.

## Verification

```sh
npm ci                     # browser tests only; the app itself has no build step
npm test                   # parser, MOD validation, timeline, actual WASM
npm run test:browser       # Chrome/Chromium, Modland access and curl required
npm run test:pwa-browser   # install prompts, offline shell and cache boundaries
npm run test:browse-browser # Browse groups, navigation and real archive paths
npm run test:info-browser  # Song-info interactions with a simulated archive
npm run test:sound-browser # Sound controls and Web Audio playback with a simulated archive
npm run test:repeat-browser # Continuous tracker loops, Web Audio scheduling, and playback controls
npm run test:sync-browser  # Settings, backups and simulated Firestore
npm run test:firestore     # local Firestore emulator, Firebase CLI and Java required
# SHALLOWMOD_LIVE_SYNC_TEST=1 SHALLOWMOD_EXPECT_APPCHECK=1 SHALLOWMOD_LIVE_HEADFUL=1 npm run test:live-sync  # visible browser for reCAPTCHA
# The opt-in live test creates and deletes a test vault in the production project.
# Set CHROME_PATH=/path/to/chrome if it is not in a standard location.
```

The browser suite exercises the real `Protracker/4-Mat/06-11-90 crosswind.mod` archive download, mobile and desktop viewports, track-link pages, favorites and playlist persistence, playlist import/export and reordering, keyboard and swipe controls, seek outside cache, PCM replay, track-switch races, malformed downloads, repeat, and download failures. The automated phone check emulates a viewport in desktop Chrome; it is not a test on physical iOS or Android hardware. The full catalogue has not been individually auditioned.

Reference comparison performed on 2026-12-16 using UADE 3.05 and the **shipped WASM**, 48 kHz stereo, 15 seconds of the same Modland track, both renderers unfiltered for a like-for-like comparison:

```sh
curl -fsSL 'https://modland.com/pub/modules/Protracker/4-Mat/06-11-90%20crosswind.mod' -o /tmp/reference.mod
uade123 -f /tmp/uade.wav -e wav --frequency=48000 --filter=NONE --panning=0 -t 15 -1 /tmp/reference.mod
node tools/render_wasm.mjs /tmp/reference.mod /tmp/wasm.wav 15
python3 vendor/protracker/abcompare.py /tmp/uade.wav /tmp/wasm.wav 12
```

Result: **0.993 overall waveform correlation**, −0.3 ms alignment, 0.999 envelope correlation. The app itself uses the A500 filter, unlike this unfiltered comparison. No audio or module files are included as test fixtures.

## Sources and licenses

The independent repository starts with ShallowSID's tracked source at `5a108f5`; the interface styling and structure are adapted from it. The additional sync and Help flows are adapted from its `c95f430` revision. ShallowSID is GPL-2.0; see [LICENSE](LICENSE). The original sibling checkout is not modified.

The pinned replay engine's source, revision, MIT license, Musashi notice, and upstream documentation are in [vendor/protracker](vendor/protracker). Its original ProTracker playroutine is credited to Peter “Crayon” Hanning / Mushroom Studios, 1992; its distribution was released as public domain as described in the upstream README. The files are retained for attribution and inspection; see the upstream repository for its original build layout and rebuild instructions. Modland hosts the module files and remains their source.

## Firebase Hosting and GitHub Actions

The production site is [mod.extend.fi](https://mod.extend.fi/) (also `shallowmod.web.app` and `shallowmod.firebaseapp.com`). The `shallowmod` Firebase project is separate from ShallowSID. No MOD files are mirrored or uploaded: the site contains the app, the replay engine and a metadata-only index; browsers download songs directly from Modland.

[The workflow](.github/workflows/site.yml) tests every pull request and main push, then deploys successful main pushes, manual runs and a daily 03:17 UTC refresh to Firebase Hosting. It rebuilds the catalogue from Modland's `allmods.zip` (a list of paths and sizes, not music) and tests the staged site. A failed download, a suspiciously small index (under 50,000 tracks) or a failed test leaves the previous site in place. Deployments are serialized; older builds are skipped if main has moved on. GitHub may disable scheduled workflows after prolonged repository inactivity; re-enable them in the Actions tab if needed.

`tools/build_site.py` recreates `_site` from an explicit allowlist: HTML, the web manifest, named browser and home-screen icons, top-level CSS/JS/SVG assets, the two replay binaries, and `data/index.json`. It does not copy source trees, archives or music files. If adding a different type of public asset or nested asset directory, update the allowlist and its tests. Rebuild the checked-in browser and device icons from `icons/shallowmod.svg` with `tools/build_icons.sh` (requires librsvg and ImageMagick). To build and test locally:

```sh
npm ci
npm test
python3 tools/build_index.py --output /tmp/shallowmod-index.json
python3 tools/build_site.py --index /tmp/shallowmod-index.json --min-tracks 50000
SHALLOWMOD_WEB_ROOT="$PWD/_site" npm run test:browser
# Preview locally; use a demo project so no cloud project is changed:
firebase emulators:start --only hosting --project demo-shallowmod
```

Deploying manually, if needed, requires Firebase CLI 15.31.0 and Hosting permission on the **ShallowMOD** project: `firebase deploy --only hosting --project shallowmod`. This changes the live site. Always build `_site` first. The workflow compiles and atomically deploys changed Firestore rules before Hosting, then waits a minute for changes to propagate. To inspect or deploy rules locally, use `python3 tools/deploy_rules.py --project shallowmod --dry-run` (omit `--dry-run` to release); this needs the appropriate Google Cloud permissions. Rules releases do not change data.

### Deployment identity

GitHub uses Workload Identity Federation, not a stored service-account key. The configured repo variables are `FIREBASE_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER` and `GCP_SERVICE_ACCOUNT`. The `shallowmod-ci` service account in the ShallowMOD project has Firebase Hosting Admin, Firebase Rules Admin and Firebase Viewer; it has no Firestore data-write role. The identity provider requires this repository's immutable GitHub repository/owner IDs and `refs/heads/main`; pull requests and forks cannot deploy. The `production` GitHub environment can be given additional approval or branch protection in repository settings. Project and GitHub administrators can review or revoke this identity in Google Cloud IAM and GitHub Actions variables.

For a replacement project, enable IAM, IAM Credentials, Security Token Service and Firebase Hosting APIs; create a Hosting site and a dedicated service account with Hosting Admin, Firebase Rules Admin and Firebase Viewer; create an OIDC workload identity pool/provider for `https://token.actions.githubusercontent.com`; restrict the provider using the actual `repository_id`, `repository_owner_id` and main-branch `ref` claims; grant `roles/iam.workloadIdentityUser` on the service account only to that repository's principal set; and set the three repository variables to the new project, provider and service-account email. Update `.firebaserc` and the workflow's environment URL to match. Never reuse ShallowSID's credentials or a service-account JSON key.
