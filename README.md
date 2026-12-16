# ShallowMOD

A static, local-first Amiga module player, adapted from ShallowSID's Ionic interface. Search or browse Modland's Protracker composer folders, play a module, keep a queue, favorite tracks, create playlists, and share individual track links. Home follows ShallowSID with composer chips, listening-history shelves, and automatically assembled composer mixes. Playlists and favorites stay in this browser; there are no accounts or cloud services.

## Run locally

```sh
python3 -m http.server 8000
# Open http://localhost:8000/
```

Serve the directory over HTTP(S); ES modules and workers do not work reliably from `file://`. Ionic is loaded from jsDelivr. An internet connection is needed for Ionic and Modland downloads. The included `data/index.json` contains metadata only, not songs.

To regenerate that index from Modland's current `allmods.zip`:

```sh
python3 tools/build_index.py
# Or, using an existing download:
python3 tools/build_index.py --zip /path/to/allmods.zip
```

The builder reads `allmods.txt`, retains `.mod` paths below `Protracker/` and their byte sizes, and derives the display title and composer from the path. It never downloads music. The 2026-12-16 live rebuild produced 80,873 entries (3,829,120 bytes) in **0.73 seconds wall-clock**, including the download on this machine. Times depend on network speed. If Python's macOS certificate bundle is missing, the builder falls back to system `curl`, with TLS verification still enabled.

## Using the player

Tap a result to play it and queue its list. The ellipsis offers favorites, queue, playlist, link, and folder actions. Browse starts at Modland's Protracker composer folders. The mini-player opens Now Playing on phones; on desktop it is a side panel. Settings includes ShallowSID's accent-color control. Local playlists can be reordered and imported or exported as `.m3u`/`.m3u8` files containing Modland paths; unmatched entries are skipped. Tap or drag the waveform to seek; the waveform fills in as audio is rendered. Seeking outside the bounded 32-second PCM cache replays from the beginning in the worker, so a far seek may take a moment. Shuffle and repeat are in Now Playing. The retry button appears when an archive download or replay fails.

Keyboard: **Space** play/pause, **Shift+Left/Right** previous/next, **F** favorite; when the waveform is focused, **Left/Right** seek five seconds and **Home/End** seek to the ends. Track links open ready to play; browsers require a user gesture before starting audio.

Downloads use segment-encoded paths under `https://modland.com/pub/modules/`. Song bytes are requested with `cache: no-store` and, like rendered audio, are held in memory only. Archive availability and CORS depend on Modland. Favorites, playlists, recent tracks, and playback mode use local storage; clearing site data removes them. This version does not include cloud sync, live playlist links, curation, local module-file playback, or SID-specific controls.

## Replay and limits

The included `assets/ust.wasm` and `assets/ptplay` are from André Michelle's ProTracker repository at `95f93f223ef482abb314ad259240753bcd1b7eba`. They run Peter “Crayon” Hanning's original ProTracker 2.3A 68000 CIA replay routine inside an Amiga emulator. The default is PAL A500, Paula's original left/right channel placement, A500 output filtering with the tune-controlled LED filter, and no declicking. A worker renders PCM for both playback and the waveform. The control-flow timeline handles speed/tempo, order jumps, pattern breaks, delays, and per-channel E6 pattern-loop state; it stops on F00 or a repeated order/row/loop state. Timing is estimated from tracker ticks and can differ slightly from the emulated CIA's exact timing. Pathological timelines are limited to 45 minutes/200,000 rows.

The target is classic four-channel, 31-instrument ProTracker MODs with `M.K.`, `M!K!`, `M&K!`, or `N.T.` signatures, up to 1 MiB. Other module formats, larger files, malformed/truncated files, and unsupported signatures receive an error rather than being sent to the replay routine. Not every file indexed by Modland is necessarily a valid classic ProTracker MOD.

## Verification

```sh
npm ci                     # browser tests only; the app itself has no build step
npm test                   # parser, MOD validation, timeline, actual WASM
npm run test:browser       # Chrome/Chromium, Modland access and curl required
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

The independent repository starts with ShallowSID's tracked source at `5a108f5`; the interface styling and structure are adapted from it. ShallowSID is GPL-2.0; see [LICENSE](LICENSE). The original sibling checkout is not modified.

The pinned replay engine's source, revision, MIT license, Musashi notice, and upstream documentation are in [vendor/protracker](vendor/protracker). Its original ProTracker playroutine is credited to Peter “Crayon” Hanning / Mushroom Studios, 1992; its distribution was released as public domain as described in the upstream README. The files are retained for attribution and inspection; see the upstream repository for its original build layout and rebuild instructions. Modland hosts the module files and remains their source.
