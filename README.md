# ShallowMOD

A static, local-first Amiga module player, adapted from ShallowSID's Ionic interface. Search or browse Modland's Protracker composer folders, play a module, keep a queue, favorite tracks, create playlists, and share individual track links. Home follows ShallowSID with composer chips, listening-history shelves, and automatically assembled composer mixes. Playlists and favorites stay in this browser by default; optional encrypted sync needs no account.

## Run locally

```sh
python3 tools/build_index.py --output /tmp/shallowmod-index.json
python3 tools/demozoo.py prepare --index /tmp/shallowmod-index.json --seed data/demozoo-seed.json.gz --output /tmp/shallowmod-index.json
python3 tools/demozoo.py exclude --index /tmp/shallowmod-index.json --file data/demozoo-exclusions.json
curl -fsSL --max-time 120 --max-filesize 67108864 https://modland.com/pub/documents/allmods_md5.zip -o /tmp/modland-md5.zip
python3 tools/modarchive.py prepare --index /tmp/shallowmod-index.json --hashes /tmp/modland-md5.zip
python3 tools/refresh_sample_index.py --previous data/sample-index-seed.json.gz --catalogue /tmp/shallowmod-index.json --checksums /tmp/modland-md5.zip --output /tmp/shallowmod-samples.json.gz
python3 tools/build_site.py --index /tmp/shallowmod-index.json --sample-index /tmp/shallowmod-samples.json.gz --sample-checksums /tmp/modland-md5.zip --allow-partial-samples
python3 -m http.server 8000 --directory _site
# Open http://localhost:8000/
```

The basic local build omits composer real names. To generate a local-only public-name snapshot, run the following once (it downloads the public export, about 197 MiB), then rebuild with the optional file. Set `DEMOZOO_API_KEY` in the environment before the sync step; do not embed it in the site.

```sh
python3 tools/composer_names.py prepare --index /tmp/shallowmod-index.json --exclusions data/composer-exclusions.json --output /tmp/shallowmod-composers.json
python3 tools/demozoo.py reconcile --index /tmp/shallowmod-index.json --names /tmp/shallowmod-composers.json
python3 tools/composer_names.py sync --index /tmp/shallowmod-index.json --names /tmp/shallowmod-composers.json
python3 tools/build_site.py --index /tmp/shallowmod-index.json --composer-names /tmp/shallowmod-composers.json --sample-index /tmp/shallowmod-samples.json.gz --sample-checksums /tmp/modland-md5.zip --allow-partial-samples
```

Serve the staged site over HTTP(S); ES modules and workers do not work reliably from `file://`. Do not serve the repository root if it contains credentials such as `DEMOZOO_API_KEY`: a local web server can expose any file in its served directory. Ionic is loaded from jsDelivr. An internet connection is needed for initial setup and Modland downloads. The included index and seed contain metadata only, not songs.

To regenerate that index from Modland's current `allmods.zip`:

```sh
python3 tools/build_index.py
# Or, using an existing download:
python3 tools/build_index.py --zip /path/to/allmods.zip
```

The builder reads `allmods.txt` and retains `.mod` paths below `Protracker/` and their byte sizes. The app prefers a matched DemoZoo title, then a Mod Archive title, and finally the filename; it retains the Modland composer folder for browsing and navigation. `tools/demozoo.py prepare` adds the local Demozoo seed or preserves metadata from a previous deployment. Neither tool downloads music. The 2026-12-16 live rebuild produced 80,873 entries (3,829,120 bytes) in **0.73 seconds wall-clock**, including the download on this machine. Times depend on network speed. If Python's macOS certificate bundle is missing, the builder falls back to system `curl`, with TLS verification still enabled.

## Optional local Modland research copy

`tools/fetch_modland.py` can download **all filenames ending in `.mod`** from Modland, including formats and folders outside the app's Protracker catalogue. It is separate from the site build and is not needed for playback. The 2026-12-21 index contained 85,222 files totalling 12.61 GB; allow at least 15–20 GB including filesystem overhead and growth. Confirm the applicable terms before republishing files or extracted text.

```sh
# Run in the foreground; Ctrl-C stops it. Rerun the same command to resume.
python3 tools/fetch_modland.py --dest _modland-work

# For a small trial, download at most three missing files.
python3 tools/fetch_modland.py --dest _modland-work --limit 3
```

The tool freezes Modland's file list and checksum list as `allmods.zip` and `allmods_md5.zip` inside the work directory and stores files under `modules/`, preserving archive paths. By default it divides work between the Antarctica mirror and Modland's primary server over HTTPS, with one connection per source and at least 1.1 seconds between request starts **per source** (over 13 hours for the snapshot above, even without delays). Use `--sources antarctica` or `--sources modland` to select just one. Each mirror's file list is checked before assigning it work; the tool retries missing or mismatched files on the other selected source where possible. A server throttle or repeated network error stops both workers rather than increasing load on the other source. It checks the length and published MD5 before saving, re-verifies existing files on resume, and never overwrites an existing file. These checks detect accidental corruption, not malicious tampering. Check the final summary and rerun to retry missing files. Files changed by Modland after the snapshots may need a fresh work directory and fresh snapshots. Keep the machine awake and connected while downloading.

`_modland-work/` is excluded from Git and from the staged site, but Git exclusion does **not** stop cloud synchronization. If the repository is in Dropbox, choose a destination outside Dropbox or explicitly configure Dropbox to ignore the work directory before adding files. Do not serve the repository root or publish the downloaded modules. Ensure the local filesystem has enough space; the tool checks the estimated remaining size plus a 1 GiB reserve at startup. A different `--dest` is supported, but is not automatically Git- or Dropbox-excluded.

## Local MOD metadata and sample index

`tools/mod_metadata.py` builds a **separate local SQLite database**, not Firestore. It reads the frozen Modland catalogue and checksum snapshot and the local files in `_modland-work/modules/`; it makes no network requests and does not change the downloaded files. It checks each file against the snapshot before parsing, and records missing, mismatching, invalid and unsupported files instead of inventing metadata. As files arrive, `--watch` rescans every five minutes and only reparses changed files. The current snapshot stays frozen: watching does not discover new Modland additions. Stop the watcher before changing snapshots; a future nightly refresh would also need to obtain matching current catalogue/checksum snapshots and new or changed files.

```sh
python3 tools/mod_metadata.py build --dest _modland-work          # one incremental scan
python3 tools/mod_metadata.py build --dest _modland-work --watch  # keep indexing downloads
python3 tools/mod_metadata.py stats
python3 tools/mod_metadata.py search 'sample text' --limit 20
python3 tools/mod_metadata.py show 'Protracker/4-Mat/06-11-90 crosswind.mod'
python3 tools/mod_metadata.py shared 'Protracker/4-Mat/06-11-90 crosswind.mod' --limit 20
python3 tools/mod_metadata.py export _modland-work/mod-metadata.json.gz
```

Search is case-folded substring matching over all 31 sample-name slots, including messages in zero-length slots and text spanning adjacent slots. `show` includes the embedded title, allocated pattern blocks, positions and all sample slots. Each nonempty sample has a SHA-256 of its exact raw sample bytes; `shared` reports other indexed songs and the number of distinct matching hashes. This finds byte-identical sample data, not similar sounds; loop points, volume and finetune are recorded separately. Hashes are content identifiers, not evidence of authorship. Text uses the same Latin-1/NUL/control-character handling as the app. The parser deliberately accepts only ShallowMOD's classic four-channel 31-sample signatures and its 1 MiB replay limit; other `.mod` formats are counted as unsupported. Counts and per-path status are in the SQLite database.

The gzip export contains metadata and hashes, **not audio bytes**. It exports parsed songs and reports unsupported/invalid counts; it refuses missing, mismatching or unreadable files by default. `--allow-partial` makes a clearly labelled preview. The work folder and its database/export are excluded from Git, but not automatically from cloud syncing.

`tools/sample_index.py` creates a smaller, separate browser index containing Protracker paths, sizes, checksums, original sample text and deduplicated sample hashes. The checked-in `data/sample-index-seed.json.gz` covers the completed frozen 2026-12-21 catalogue: 79,511 parsed, 553 invalid and 812 unsupported Protracker files. Later additions and changed checksums can make a refreshed index partial until they are indexed. `tools/build_site.py --sample-index ... --sample-checksums ...` explicitly stages it only after matching each indexed path, size and checksum to the current catalogue; `--allow-partial-samples` is required for a partial snapshot. The build derives separate label-only and shared-sample indexes. The browser loads labels on demand for `sample:` search; **Find songs with shared samples** in a song's More menu or the magnifying glass in a sample's **Used in** column loads the separate fingerprint index. Processing normally runs in a worker, with an on-page fallback where module workers are unavailable. The indexes are stored independently in the browser's IndexedDB, not Firestore or the offline shell. The page shows partial coverage, and unsupported/malformed formats are not guessed. Individual matching uses indexed copies and compares exact sample bytes, independent of names, volume, finetune and loop settings; it does not find similar sounds. Song info loads a smaller derived occurrence summary: a magnifying glass links to shared samples, a dash means no other indexed song uses the sample, and a question mark means the occurrence is unknown. A dash does not establish global uniqueness while the index is partial. The summary contains no sample text or hashes, and is generated alongside the full index at build time. Old version 1 entries remain searchable but do not have individual slot details until upgraded; missing and changed modules are prioritized before legacy upgrades.

The first text search downloads one labels-only static snapshot. For the checked-in seed, a matching build produced 23.23 MiB of uncompressed JSON, or 6.89 MiB in a gzip test; actual transfer size depends on Hosting compression. A shared-sample lookup separately downloads the larger index, 92.97 MiB uncompressed for that build. IndexedDB storage can require more space. Each index normally checks a small static manifest at most once per 24 hours while in use and downloads only changed chunks. Changes to fingerprints alone do not require downloading label chunks. Simultaneous tabs can start duplicate checks. If the app or relevant view is closed, the next use checks when due; there is no background sync while the app is closed. An unsuccessful update keeps the previous local snapshot, marks it as a saved copy, and retries after five minutes while the view remains open. An initial download still needs a connection. Search and shared-sample lookup make no Firestore requests and do not download MODs. Hosting bandwidth and storage still have their own quotas; this avoids Firestore reads, not all network traffic.

The local copies are shared between tabs, updated atomically, excluded from playlist cloud sync and user-data exports, and removed when site data is cleared. Browsers can also evict them or deny storage. If IndexedDB or the required browser digest support is unavailable, the requested index is used in memory and reported as not saved; a later session must download it again. If the labels index is unavailable but a previous version's combined sample index is already stored locally, search can use that saved copy without downloading fingerprints. Song info's smaller occurrence summary is separate and still needs a connection when it is not already in memory.

Sample messages preserve historical text from publicly available module files, including historical contact details, with the same NUL and control-character interpretation as Song info; details may be outdated. Public availability does not by itself establish that every module or its contents is public domain. The Mod Archive's [copyright FAQ](https://modarchive.org/index.php?faq-licensing) says composers generally retain copyright unless a public-domain attribution is specified; check the applicable rights for reuse.

The nightly site workflow merges the checked-in seed with the last published static sample index, drops entries whose Modland checksum has changed, and attempts at most **25** missing or changed modules per scheduled run, sequentially with at least 1.1 seconds between starts. Newly added or changed paths take priority over the remaining seed backlog. Only the metadata and fingerprints are retained; temporary MOD downloads are deleted. Other builds make no MOD requests. HTTP throttling or failure to obtain a previously published sample index stops the build instead of silently replacing it. A full rescan would take years at that request budget; the completed local bulk index was used to seed the checked-in snapshot. No production deployment is performed by these local commands.

For the one-time 2014 Internet Archive range import, `tools/fetch_modland_bulk.py` downloads a resumable range and `tools/extract_modland_bulk.py --watch` extracts candidates only after their ZIP CRC and the frozen current checksum agree. The final paced downloader fills mismatches; the archive snapshot is historical and does not cover all current files. The local `finish_modland_research.py` coordinator waited for those workers, reconciled the remaining paths, and created the complete local gzip export; it stops if either worker fails. Its progress and errors are in `_modland-work/finish.log`; the individual logs are `bulk.log`, `extract.log`, `download-remainder.log` and `metadata.log`. Keep the machine awake and online. After an interruption, inspect the logs before resuming; do not bypass server throttling.

## Mod Archive metadata

The Mod Archive provides an additional title, genre and Song info source link where available. Titles from DemoZoo take precedence; a Mod Archive genre is searchable and browsable as a tag. Credits, dates and competition results still come from their respective sources.

The metadata-only `data/modarchive-seed.json.gz` was derived from the independently published [Mod Archive community snapshot](https://github.com/vivyir/marchive-open-db/tree/5011211f4adf56f6a547903482ae195bed65a59d) of 2021-07-25 and [Modland's checksum list](https://modland.com/pub/documents/allmods_md5.zip). It has 66,579 matches against the checked-in 80,873-track catalogue, of which 2,953 have a specified genre. It joins the exact Modland path to its published MD5 and matches that to the Mod Archive record's MD5, regardless of filename; only four-channel MOD records are used. Conflicting descriptions for the same hash and malformed source rows are omitted. The checksums are used to identify files, not for security; no music is downloaded. These matches do not verify the separate DemoZoo or Scene.org associations.

**The community snapshot has no explicit redistribution licence, and Mod Archive API terms are agreed per application. Confirm the applicable permissions with the source and The Mod Archive before publishing this seed or its derived metadata.** The snapshot is historical: titles, genres and source links may have changed or disappeared since 2021.

For a local preview, the checksum download and `prepare` command in **Run locally** apply the seed. To rebuild the seed from the snapshot's CSV files, concatenate them with one header into a temporary UTF-8 CSV, then run `python3 tools/modarchive.py seed --index data/index.json --hashes /tmp/modland-md5.zip --csv /path/to/combined.csv --output data/modarchive-seed.json.gz`. The CSV and checksum archive are not included in the site. A missing or changed checksum invalidates an old match, even when the file size is unchanged; an incomplete checksum manifest fails the build rather than publishing potentially lost matches. At least 99% of the catalogue paths must be in the manifest for catalogues with 100 or more tracks. Catalogue paths not in the manifest are left unmatched.

The scheduled build optionally refreshes up to 20 distinct hashes per run through [The Mod Archive XML API](https://modarchive.org/index.php?xml-api), with at least 1.1 seconds between requests. Configure the `MODARCHIVE_API_KEY` GitHub Actions secret after obtaining an application-specific key. Without a key, the historical matches remain available but are not refreshed. The key is only passed to the scheduled step and is never included in the site. Failed requests retain existing metadata and are retried; oversized, conflicting or incomplete responses never invent a match. A full pass through the catalogue can take many years at this budget, so the seed should not be assumed current. No API requests come from listeners' browsers.

## Scene.org party results

Scene.org fills gaps in DemoZoo competition results and release dates. Song info links to the original results and release notes. If sources give different dates, results or party attributions, Song info shows both with **Needs curation**. Charts keep DemoZoo placings where present and fill empty placings when Scene.org results agree.

The importer reads the [Scene.org compressed file listing](https://ftp.scene.org/ls-lR.gz). It joins loose MODs in music competition folders to Modland by file size and normalized filename or title, and requires a unique title and credit match in the organizer's results. It supports plain and column-based results. ZIP and RAR entries, ambiguous matches and unrecognized results layouts are skipped. Explicit release dates come from corroborated same-name release notes. Party dates are displayed separately, and archive file timestamps are used only to detect changes.

To generate and preview a one-time seed, prepare the DemoZoo index above, then run these commands.

```sh
python3 tools/sceneorg.py seed --index /tmp/shallowmod-index.json --output /tmp/sceneorg-seed.json.gz
python3 tools/sceneorg.py prepare --index /tmp/shallowmod-index.json --seed /tmp/sceneorg-seed.json.gz
python3 tools/build_site.py --index /tmp/shallowmod-index.json
```

For offline import, pass `--listing /path/to/ls-lR.gz --mirror /path/to/pub`. The optional `data/sceneorg-seed.json.gz` bootstraps production. Production can also build the catalogue incrementally from the daily sync. Sync compares source file sizes and timestamps and rechecks affected matches, with up to 25 text requests per scheduled run. It preserves prior records through temporary download failures. The importer downloads metadata only.

To rerun the full import on demand, open **Actions → Test and deploy site → Run workflow** and enable **Reimport all matching Scene.org metadata**. The build rechecks every eligible Scene.org source even if the listing is unchanged. The refreshed catalogue replaces the published one only after the import and site checks succeed. The equivalent local command is `python3 tools/sceneorg.py sync --index /tmp/shallowmod-index.json --full`.

Scene.org records are stored as source evidence with links to the original files. The full import replaces that source snapshot and keeps the Modland track rows and DemoZoo metadata. A future canonical metadata store can consume this evidence while owning curated decisions separately.

## Using the player

Tap a result to play it and queue its list, or tap its composer in search results to open the corresponding Modland composer folder. The ellipsis offers favorites, queue, playlist, song info, link, and folder actions. Song info is also available from Now Playing and from track links. Browse groups Modland's Protracker composer folders by first letter (0–9 & other, A–Z); the groups are made by ShallowMOD and do not change archive paths. Nested folders remain available. The mini-player opens Now Playing on phones; on desktop it is a side panel. The browser and home-screen icons use ShallowSID’s logo shape with an Amiga-inspired rainbow. Settings includes A500/A1200 sound models, a post-stereo mix slider, ShallowSID-style Help, About, Privacy, accent-color control, and a sync page. Local playlists can be reordered and imported or exported as `.m3u`/`.m3u8` files containing Modland paths; unmatched entries are skipped. Tap or drag the waveform to seek; the waveform shows stereo RMS loudness and fills ahead in the background, even while paused. The overview does not keep rendered audio. Seeking outside the bounded 32-second PCM cache replays from the beginning in the worker, so a far seek may take a moment. Shuffle and repeat are in Now Playing. Repeat-one lets naturally looping modules continue through their tracker loop without restarting the emulator; repeat-all does the same when the queue contains one module, otherwise it repeats the queue. The time display wraps to the detected loop start. F00 is an explicit stop, so repeating a single module restarts it from the already loaded file. The retry button appears when an archive download or replay fails.

Search sample messages with `sample:` followed by words, for example `sample:drums`. A song’s More menu offers **Find songs with shared samples**, which lists indexed modules sharing exact sample bytes; different loops or tuning can still be recorded for the same bytes. The optional index shows its coverage and does not establish authorship.

Song info shows the MOD's embedded title, used patterns, positions and sample slots through the last named or non-empty entry, including sample volume, length and loop markers. Sample names can also contain credits or messages. Matched catalogue metadata supplies titles, release-specific credits, dates, genres and competition results where available. Missing DemoZoo titles fall back to the Mod Archive title when available, then the Modland filename; missing credits fall back to the Modland composer folder. Group membership is not inferred from present-day or undated memberships. Song info retains the Modland folder, the title embedded in the module and a link to the metadata source. Dates can have year, month or day precision; they are not file modification dates. Metadata may be missing or imperfect.

Mod Archive genres use ShallowSID-style chips and tag pages: tap one to browse related modules, or search for `#` followed by part of a tag. The imported **Chiptune** genre is kept when Mod Archive explicitly identifies it; short samples or filenames alone do not establish the genre. The **>350kB** tag marks modules larger than 350 KiB by file size. Competition results are separate: Home shows up to seven events with at least six distinct catalogue modules, chosen across the available decades and refreshed each local calendar day. Open **Competitions** on Home, expand a decade and year, then choose an event and competition, or open the competition from Song info. Groups use the event’s source start date; missing or conflicting dates appear under Year unknown. The event search matches names and known years. Charts contain only modules in this catalogue and retain the recorded placing rather than renumbering incomplete results. Mod Archive categories are matched to the shared Style, Mood, Use and Sound vocabulary; distinctive categories without an equivalent have their own editable tags. Unrecognized or nonspecific categories appear as read-only Style tags until reviewed. The calculated size tag stays read-only. Curators can add or remove categorized tags, including mapped genres. Composer pages show a public real name when a sufficiently recent, unambiguous match is available. When the module is not already playing, Song info requests just its 1,084-byte header using HTTP Range, stopping the response after the header if the server ignores Range. The parsed header stays in memory only. Unsupported or unavailable modules show an error and retry action; available catalogue information remains visible.

Start playback in ShallowMOD to make it available in the phone’s system media controls. Supported browser and device combinations can relay play, pause, next, previous, and seeking to the lock screen, headsets, CarPlay Now Playing, and Android Auto. Controls use the active ShallowMOD queue and display the track title, credits, and artwork. Availability depends on the phone and browser. Dashboard browsing and launching require native apps.

Keyboard: **Space** play/pause, **Shift+Left/Right** previous/next, **F** favorite; when the waveform is focused, **Left/Right** seek five seconds and **Home/End** seek to the ends. Track links open ready to play; browsers require a user gesture before starting audio.

Downloads use segment-encoded paths under `https://modland.com/pub/modules/`. Each source gets a five-second inactivity timeout. If Modland fails, a track with a checksum-matched Mod Archive record is retried there; other tracks with a checksum from the current Modland catalogue use the Internet Archive’s 2014 Modland snapshot when available. Alternate files must match both the catalogue size and checksum; these fingerprints identify files, not authenticate them against an attacker. Without either verified reference, the app tries `ftp.modland.com`, an alternate hostname on the same Modland server, so it cannot protect against a full server outage. The historical Internet Archive snapshot is incomplete. Song info normally requests only the MOD header, but a checksum-verified fallback downloads the complete file to verify it. Song bytes are requested with `cache: no-store` and, like rendered audio, are held in memory only. Archive availability and CORS depend on the providers. Favorites, playlists, recent tracks, playback mode, and sound settings use local storage; clearing site data removes them. Cloud sync is optional and off by default; live playlist links, local module-file playback, and SID-specific controls are not included.

## Install as an app

On supported desktop and Android browsers, use **Install ShallowMOD** on Home or **Install App** in Settings (or the browser's own install menu). On iPhone and iPad, use the install suggestion for instructions, then choose **Share → Add to Home Screen**. The suggestion can be dismissed for 30 days; the Settings action remains available. An installed app opens in its own window. Availability depends on the browser; the localhost development server intentionally does not register the service worker.

The service worker stores the public app shell and catalogue, and caches versioned interface libraries as they are used. Visit again online and open the views you need to make their lazy-loaded library components available when the connection is flaky. An internet connection is still required to download and play modules and to sync; MOD bytes, cloud sync requests, App Check traffic and private data are never saved in the service-worker cache. App assets are requested from the network first and fall back to the saved copy when offline; updates normally arrive on the next online visit. Clear site data to remove the cache. When editing the service worker or its shell list, bump its cache version. The browser test checks that the shell list matches the built files.

## Settings, backups and cloud sync

Settings follows ShallowSID's layout. **Playlist cloud sync** keeps playlists, favorites, recent items, play counts, search history, sound settings and appearance in step across devices. Create a key on the first device, then enter it or scan its QR code on the others. Data is encrypted on the device before upload; no account is required. Keep the sync key private: anyone with it can read, change or delete the synced data, and it cannot be recovered if lost.

Import and export work locally without Firebase. The JSON export is **not encrypted**; keep it private. Sync keys and passkey secrets are excluded. Import merges rather than replacing playlists or summing the same play counts twice; sound and appearance may change. ShallowMOD backups are not ShallowSID backups. Local `.m3u8` playlist import/export remains separate.

Sync uses an independent ShallowMOD Firebase project: Firestore in Finland (`europe-north1`), sync-only [rules](firestore.rules), and App Check with a domain-restricted reCAPTCHA Enterprise key. The public web settings in `js/sync-config.js` identify the app; they are not secrets. The Firebase API key is restricted to the app's domains and the Firestore and App Check APIs. Playback does not contact Firestore. App Check is loaded when sync first makes a request. Localhost uses an App Check debug token printed in the browser console; register that token in the Firebase App Check console before using the real database locally, or use the Firestore emulator for tests.

There is no Firestore TTL policy or scheduled deletion of inactive records. **Delete Synced Data** removes the current online copy, not local data or old encrypted key-transfer records from removing a device. Firestore TTL is optional and requires billing; changing it requires updating the privacy notice. Firebase's free quotas and reCAPTCHA Enterprise's free assessment limit are finite; monitor usage and enable billing only if appropriate.

The browser tests exercise encrypted sync and merge across three devices against an in-memory Firestore stand-in and a local Firestore emulator with the supplied rules, including key handover, removal, deletion and unproven writes. Production App Check and physical devices should also be checked when changing the configuration.

## Tags and curation

ShallowMOD uses its own Firebase project and its own copy of the ShallowSID vocabulary. All Tags is grouped into Style, Mood, Use and Sound, plus calculated file size. Unrecognized or nonspecific source categories appear under Style. Equivalent categories share one tag, including for search and browsing; original source names remain searchable as aliases; distinct categories have their own tag instead of being forced into a broader match. New source categories match a uniquely named vocabulary tag, or appear as read-only Style tags until reviewed. Mod Archive's explicitly named One Hour Compo maps to Compotune; other competition results are not inferred as tags.

Source categories are combined with curator additions and explicit removals. A source category can change or disappear on a later catalogue refresh without removing unrelated curated tags, while a curator's removal stays in effect if that same category returns. Both source and curator updates appear when their respective catalogue and tag indexes are refreshed; see the configuration below. The unspecified Other category, unrecognized categories and the size tag remain read-only. Older whole-set curator choices retain their original override behavior because their source and curator intent cannot be recovered; saving changed choices converts one to the new merge format while preserving its current choices.

Curators open **Edit Tags** in a module's More menu, **Tag** in Now Playing, or press **T**. The sheet is a draft: Done or dismissal saves, while Cancel discards. Changes are public and include a pseudonymous curator ID and edit time. A curator sees live edits; everyone else sees the most recently published static tag index. Accepting a one-use, two-week invite enables encrypted Sync if needed, so the identity is available on other synced devices. **Curation** shows recent edits and lets a curator stop on these devices. **Admin** can invite curators, expire unused invitations, disable or enable curators, and propose tag definitions. Admin invitation notes are private to the admin's local and encrypted sync data. Stopping or disabling curation does not erase public edits. User-data exports exclude curator identities and notes.

### Enable the independent service

These steps are not performed by a local build. Deploy the generated `firestore.rules` to the **ShallowMOD** project, then use an authorized gcloud login to create the first admin invite:

```sh
python3 tools/build_rules.py
python3 tools/curators.py --project shallowmod invite --role admin
```

Open the printed link in ShallowMOD and keep it private. Admins create subsequent curator invites in the app. `tools/curators.py --project shallowmod list`, `off <id>` and `on <id>` manage identities, including admins, with IAM permissions. These commands access the real project; use a demo emulator for testing.

For automatic public updates, set repository variable `SHALLOWMOD_TAG_EXPORT` to `true` and configure `GCP_CURATION_SERVICE_ACCOUNT` as a **separate ShallowMOD** service account with Firestore read access and permission to use the existing repository-restricted workload identity provider. Firestore IAM reader access is project-wide, not limited to tags: it also permits reading encrypted vault documents. Review and grant this access explicitly; do not reuse ShallowSID credentials or grant data access to the existing deployment account implicitly. With this configuration, each deployment exports `tags` to `data/tags-index.json`; failure or missing previously exported records blocks publication rather than silently losing edits. Without it, deployments preserve the last published index and do not publish new edits.

Admins' new or edited definitions remain pending until published. The scheduled **Publish tag definitions** workflow reads them with the curation reader and opens an `automation/tag-definitions` pull request; configure a dedicated `GH_PAT_PR_READWRITE` secret with repository contents and pull-request write access so checks run. Review and merge the PR to publish the vocabulary and matching rules. Alternatively, with authorized gcloud credentials, run `python3 tools/sync_tag_vocab.py` and `python3 tools/build_rules.py`, review and commit the results. Do not delete an accepted tag ID: move it to `retired` in `js/tags-vocab.json` and regenerate rules. Rules deployment refuses to remove IDs that the currently deployed rules accept.

## Replay and limits

The included `assets/ust.wasm` is rebuilt from André Michelle's ProTracker repository at `95f93f223ef482abb314ad259240753bcd1b7eba` with ShallowMOD's A1200 filter extension; `assets/ptplay` comes from the same revision. They run Peter “Crayon” Hanning's original ProTracker 2.3A 68000 CIA replay routine inside an Amiga emulator. The default is PAL A500, Paula's original left/right channel placement, A500 output filtering with the tune-controlled LED filter, and no declicking. Settings can select the A1200 model (no fixed A500 low-pass, but the same tune-controlled LED filter approximation) and post-stereo mixing from original stereo (0%) to mono (100%). The mix is applied after emulation and responds immediately; changing models re-renders at the current position. Sound choices persist locally and participate in optional encrypted sync and user-data exports. Separate workers render playback and the waveform from the same emulated PCM; the overview worker sends only loudness levels and is cancelled on track or model changes. The control-flow timeline handles speed/tempo, order jumps, pattern breaks, delays, and per-channel E6 pattern-loop state; it detects F00 or a repeated order/row/speed/tempo/loop state. Natural repeat-one playback (and repeat-all with a one-module queue) keeps the emulator running across that estimated boundary, preserving replay, sample and Paula state; other repeat-all queues use the boundary to advance. Timing is estimated from tracker ticks and can differ slightly from the emulated CIA's exact timing. Pathological timelines are limited to 45 minutes/200,000 rows.

The target is classic four-channel, 31-instrument ProTracker MODs with `M.K.`, `M!K!`, `M&K!`, or `N.T.` signatures, up to 1 MiB. Other module formats, larger files, malformed/truncated files, and unsupported signatures receive an error rather than being sent to the replay routine. Not every file indexed by Modland is necessarily a valid classic ProTracker MOD.

## Verification

```sh
npm ci                     # browser tests only; the app itself has no build step
npm test                   # parser, MOD validation, timeline, actual WASM
npm run test:browser       # Chrome/Chromium, Modland access and curl required
npm run test:pwa-browser   # install prompts, offline shell and cache boundaries
npm run test:browse-browser # Browse groups, navigation and real archive paths
npm run test:artwork-browser # Curved artwork, playlists, media images and responsive views
npm run test:info-browser  # Song-info interactions with a simulated archive
npm run test:archive-browser # Download timeouts, fallback and checksum verification
npm run test:sample-browser # Sample search, local updates, offline copies and worker fallback
npm run test:tags-browser  # Tags, curation, source links and charts on phone and desktop
npm run test:sound-browser # Sound controls and Web Audio playback with a simulated archive
npm run test:waveform-browser # Waveform, background rendering and seeking on phone and desktop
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

Demozoo and its contributors provide optional titles, credits, release dates, competition results and public composer names; see [Demozoo](https://demozoo.org/) and the per-song source links. The one-time seed was extracted from its public database export dated 2026-12-19, matching only paths in the checked-in Modland catalogue; unrelated records and module files are not retained. Demozoo's [FAQ](https://demozoo.org/pages/faq/) describes the daily export as supporting an open data model, and its [API guidance](https://github.com/demozoo/demozoo/blob/main/users/templates/users/api_keys.html#L12-L34) asks clients to pause one second between requests. Neither identifies a metadata redistribution licence; confirm the applicable terms with Demozoo before publishing this metadata.

The pinned replay engine's source, revision, MIT license, Musashi notice, and upstream documentation are in [vendor/protracker](vendor/protracker). Its original ProTracker playroutine is credited to Peter “Crayon” Hanning / Mushroom Studios, 1992; its distribution was released as public domain as described in the upstream README. The files are retained for attribution and inspection; see the upstream repository for its original build layout and rebuild instructions. Modland hosts the primary module files; The Mod Archive and Internet Archive supply checksum-checked fallback copies where available. The fallback checksum code uses SparkMD5 3.0.2 by André Cruz and contributors; its original license is in [vendor/spark-md5](vendor/spark-md5).

## Versions and commit messages

Production pushes to `main` prepare a release using the pinned `superteppo/release-scripts` toolkit. The first release is `v0.1.0`; afterwards, `feat:` selects a minor bump, `fix:` a patch, and `!` or a `BREAKING CHANGE:` footer a major bump. Other production pushes also get a patch. Tags are the version source, and the deployed version appears in About. Scheduled and manually requested catalogue refreshes do not create releases.

The build prepares a release locally and runs its checks before staging the site. Only after Firebase deployment and any required verification succeed does CI push the release commit and tag and create the GitHub Release. Patch releases have release notes but no changelog commit; minor and major releases also update `CHANGELOG.md`. An older build superseded by a newer `main` does not publish. If publication fails after deployment, rerun the deploy job while that revision is still current. The workflow needs `contents: write` for release publication; the default `GITHUB_TOKEN` does not trigger a second deployment for its release commit.

New commits entering `main` must have a Conventional Commit subject such as `feat(player): add seeking` or `fix: correct timing`. Install [pre-commit](https://pre-commit.com/) and run `./.release-scripts/release setup-hooks` to reject invalid messages locally. CI checks pull request commits and titles, and checks every unreleased commit before deploying or publishing a release, including on manual and scheduled runs. GitHub can still accept a direct push that bypasses the local hook; such a commit blocks deployment until corrected. Give squash merges a conventional title. The pinned toolkit is in `.release-scripts`; its project settings are in `.release.env`.

## Firebase Hosting and GitHub Actions

The production site is [mod.extend.fi](https://mod.extend.fi/) (also `shallowmod.web.app` and `shallowmod.firebaseapp.com`). The `shallowmod` Firebase project is separate from ShallowSID. No MOD files are mirrored or uploaded: the site contains the app, the replay engine and a metadata-only index; browsers download songs directly from Modland.

[The workflow](.github/workflows/site.yml) tests every pull request and main push, then deploys successful main pushes, manual runs and a daily 03:17 UTC refresh to Firebase Hosting. It rebuilds the catalogue from Modland's `allmods.zip` (a list of paths and sizes, not music), carries forward the last deployed DemoZoo, Scene.org and hash-validated Mod Archive metadata, and tests the staged site. Production builds are serialized through deployment to avoid overwriting newer metadata. A failed catalogue or previous-site download, a suspiciously small index (under 50,000 tracks) or a failed test leaves the previous site in place. Older builds are skipped if main has moved on. GitHub may disable scheduled workflows after prolonged repository inactivity; re-enable them in the Actions tab if needed.

The first deployment uses `data/demozoo-seed.json.gz`, a metadata-only snapshot containing 11,006 matches for the checked-in 80,873-track catalogue; 1,811 have competition results. Most have a unique direct Modland link. The remaining 115 have a unique Scene.org music link whose recorded file size matches Modland, whose title matches the normalized MOD filename, and whose credited artist matches the composer folder. Conflicting or non-unique candidates are omitted. These cross-archive matches are strong evidence, **not proof that the files are identical**; for the example “That Meme Again” both public files were compared byte-for-byte. DemoZoo matching and routine updates download no music.

Each daily scheduled run reads Demozoo's added and updated **music** entries since the last completed checkpoint, with an overlapping window, then rechecks matching records and new paths. Existing direct matches are checked by Modland URL; cross-archive matches are checked by their Scene.org link, expected ID, title, artist and catalogue size. A changed catalogue size invalidates a cross-archive match. Newly introduced seed candidates for an already deployed catalogue are queued for verification rather than immediately replacing existing results. Demozoo's change feed includes other formats; those records are discarded locally. Music and composer change-feed pages and exact lookups share a **40-request daily budget**, with at least one second between requests; composer checks use at most 10 of those requests per run. Incomplete pages and unverified paths remain pending. Existing metadata stays visible while a recheck waits; zero or multiple matches remove unverified metadata. No API request is made from a listener's browser.

Every two calendar months after the seed or last successful reconciliation, the scheduled run downloads Demozoo's public SQL dump (currently about 197 MiB compressed) and matches it against the current MOD catalogue. The full dump is temporary and deleted after processing; no music files are downloaded. A valid snapshot refreshes or removes stale matches and resets the change checkpoint with a one-day overlap. Stale, incomplete or suspiciously small snapshots leave existing metadata intact and retry after seven days. A small GitHub Actions cache marker also limits repeated large downloads if later tests or deployment fail. Workflow reruns make no Demozoo requests; the next scheduled run resumes from the last published state.

Source competition-result and event-date edits do not necessarily update a production's API timestamp, so they may not appear in the daily feed; the two-month export reconciliation catches these changes. Title/size/artist matches cannot detect a file replacement of exactly the same size until the next export, and that size still does not prove byte identity.

Composer real names come from public fields in the export, not from guessed aliases. A composer folder must have an exact matching credited handle on an unambiguously linked song, with only one matching person. Names are kept separately in `data/composers.json` in the staged site, never in the checked-in seed or Git history. On the first scheduled build without a name snapshot, the workflow performs one initial export download; later it reuses the regular two-month download. The daily releaser change feed suppresses names of changed records until a fresh export. Names are fetched without browser or service-worker caching and hidden if their change check is over 72 hours old. Record deletions may not appear in the change feed and are reconciled on the next export. Build artifacts containing a snapshot expire after three days. For immediate removal, add the exact composer folder to `data/composer-exclusions.json` and deploy; do not put personal explanations in that public file.

Configure the repository Actions secret `DEMOZOO_API_KEY` with a Demozoo API key. For example, if the ignored local file contains only the key:

```sh
gh secret set DEMOZOO_API_KEY --repo ventti/shallowmod < DEMOZOO_API_KEY
```

The key is passed only to the scheduled API step, not embedded in the published catalogue. Pull requests and ordinary pushes preserve existing metadata without API calls. The key file is Git-ignored but is still a local secret; keep it out of any directory served over HTTP. The dump is not downloaded nightly. For a deliberate new seed, download the public export to a temporary location and run `python3 tools/demozoo.py seed --index data/index.json --dump /path/to/demozoo-export.sql.gz --exported YYYY-MM-DD --output data/demozoo-seed.json.gz`; existing deployed state takes precedence; matching competition results can be backfilled, and new inferred matches are queued for rechecking.

To remove incorrect or sensitive Demozoo metadata promptly, add its exact Modland path to `data/demozoo-exclusions.json` and deploy. Exclusions suppress metadata and API rechecks, survive reconciliation, and do not remove or alter the Modland music file. Removing a path from the list queues it for a fresh API lookup. The exclusion list is part of the public repository, so do not put private explanations in it; request corrections from Demozoo where appropriate.

`tools/build_site.py` recreates `_site` from an explicit allowlist: HTML, the web manifest, named browser and home-screen icons, top-level CSS/JS/SVG assets, the tag vocabulary and public tag index, the two replay binaries, `data/index.json`, and an explicitly supplied optional composer-name snapshot. It does not copy source trees, archives or music files. If adding a different type of public asset or nested asset directory, update the allowlist and its tests. Rebuild the checked-in browser and device icons from `icons/shallowmod.svg` with `tools/build_icons.sh` (requires librsvg and ImageMagick). To build and test locally:

```sh
npm ci
npm test
python3 tools/build_index.py --output /tmp/shallowmod-index.json
curl -fsSL --max-time 40 --max-filesize 67108864 https://shallowmod.web.app/data/index.json -o /tmp/shallowmod-previous-index.json
python3 tools/demozoo.py prepare --index /tmp/shallowmod-index.json --seed data/demozoo-seed.json.gz --previous /tmp/shallowmod-previous-index.json --min-tracks 50000 --output /tmp/shallowmod-index.json
python3 tools/demozoo.py exclude --index /tmp/shallowmod-index.json --file data/demozoo-exclusions.json
python3 tools/sceneorg.py prepare --index /tmp/shallowmod-index.json --previous /tmp/shallowmod-previous-index.json --min-tracks 50000
curl -fsSL --max-time 120 --max-filesize 67108864 https://modland.com/pub/documents/allmods_md5.zip -o /tmp/modland-md5.zip
python3 tools/modarchive.py prepare --index /tmp/shallowmod-index.json --hashes /tmp/modland-md5.zip --previous /tmp/shallowmod-previous-index.json --min-tracks 50000
python3 tools/composer_names.py prepare --index /tmp/shallowmod-index.json --previous-url https://shallowmod.web.app/data/composers.json --exclusions data/composer-exclusions.json --output /tmp/shallowmod-composers.json
python3 tools/prepare_sample_site.py --index /tmp/shallowmod-index.json --previous-index /tmp/shallowmod-previous-index.json --checksums /tmp/modland-md5.zip --seed data/sample-index-seed.json.gz --output /tmp/shallowmod-samples.json.gz
python3 tools/build_site.py --index /tmp/shallowmod-index.json --min-tracks 50000 --composer-names /tmp/shallowmod-composers.json --sample-index /tmp/shallowmod-samples.json.gz --sample-checksums /tmp/modland-md5.zip --allow-partial-samples
SHALLOWMOD_WEB_ROOT="$PWD/_site" npm run test:browser
# Preview locally; use a demo project so no cloud project is changed:
firebase emulators:start --only hosting --project demo-shallowmod
```

For a manual build, the checked-in tag index is empty. Before deploying an existing site, replace `_site/data/tags-index.json` with the last published index, then run `python3 tools/export_tags.py --out _site --project shallowmod` if using the curation reader. Do not deploy the empty seed over an existing published tag index. The first deployment has no previous tag index to preserve.

Deploying manually, if needed, requires Firebase CLI 15.31.0 and Hosting permission on the **ShallowMOD** project: `firebase deploy --only hosting --project shallowmod`. This changes the live site. Always build `_site` first with the previous-site merge shown above; deploying a seed-only local build would discard incremental metadata. For a new project without an existing hosted index, omit the previous-index download and `--previous` options on its first build, omit the previous composer-name URL, and update the workflow URLs for subsequent builds. The workflow compiles and atomically deploys changed Firestore rules before Hosting, then waits a minute for changes to propagate. To inspect or deploy rules locally, use `python3 tools/deploy_rules.py --project shallowmod --dry-run` (omit `--dry-run` to release); this needs the appropriate Google Cloud permissions. Rules releases do not change data.

### Deployment identity

GitHub uses Workload Identity Federation, not a stored service-account key. The configured repo variables are `FIREBASE_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER` and `GCP_SERVICE_ACCOUNT`. The `shallowmod-ci` service account in the ShallowMOD project has Firebase Hosting Admin, Firebase Rules Admin and Firebase Viewer; it has no Firestore data-write role. The identity provider requires this repository's immutable GitHub repository/owner IDs and `refs/heads/main`; pull requests and forks cannot deploy. The `production` GitHub environment can be given additional approval or branch protection in repository settings. Project and GitHub administrators can review or revoke this identity in Google Cloud IAM and GitHub Actions variables.

For a replacement project, enable IAM, IAM Credentials, Security Token Service and Firebase Hosting APIs; create a Hosting site and a dedicated service account with Hosting Admin, Firebase Rules Admin and Firebase Viewer; create an OIDC workload identity pool/provider for `https://token.actions.githubusercontent.com`; restrict the provider using the actual `repository_id`, `repository_owner_id` and main-branch `ref` claims; grant `roles/iam.workloadIdentityUser` on the service account only to that repository's principal set; and set the three repository variables to the new project, provider and service-account email. Update `.firebaserc` and the workflow's environment URL to match. Never reuse ShallowSID's credentials or a service-account JSON key.
