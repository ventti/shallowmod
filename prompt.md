# Implement ShallowMOD

Build an independent local Git repo in this dir. Implementation has not started. Use ShallowSID’s
tracked source at commit `5a108f5` (`../shallowsid`) as the starting point.

## Scope

Match ShallowSID’s Ionic interface on phones and desktops. Keep Home,
Search, Browse, queues, favorites, local playlists, track links, and
Now Playing with waveform seeking. Rebrand it for Amiga modules and
replace HVSC browsing with Modland composer folders. Leave cloud sync,
live playlist links, curation, and SID-specific controls out of v1.

## Archive

The user chose a static site. Generate a metadata-only index from
https://modland.com/allmods.zip. It contains `allmods.txt` with
tab-separated byte sizes and paths. Index `.mod` entries under `Protracker/`.
Derive titles from filenames and composers from folder names. Fetch songs
on demand from `https://modland.com/pub/modules/`, URL-encoding each path
segment. Keep song bytes and rendered audio in memory.

The catalogue and a real module download returned
`Access-Control-Allow-Origin: *`. The tested module was
`Protracker/4-Mat/06-11-90 crosswind.mod`, with an `M.K.` signature.

## Playback

Use the original ProTracker 2.3A 68000 replay routine from
https://github.com/andremichelle/ProTracker at
`95f93f223ef482abb314ad259240753bcd1b7eba`. The pinned revision includes
`assets/ust.wasm` and `assets/ptplay`. Preserve upstream notices.

Target classic four-channel ProTracker MODs. Default to PAL Amiga 500,
Paula stereo, the tune-controlled LED filter, and declicking off.
Render in a worker. Feed playback and waveform from the same PCM. End
on `F00` or a repeated order and row with the same pattern-loop state,
so finite loops play through. Bound the PCM cache and replay from the
beginning for seeks outside it. Give users a retry for archive failures
and a clear error for unsupported files.

## Verification

Test catalogue parsing, encoded filenames, direct archive playback,
malformed files, tempo changes, finite loops, song endings, repeat,
seeking, and track switches during downloads. Compare a reference render
with UADE. Check phone and desktop layouts, keyboard controls, favorites,
and playlist persistence. Report build wall-clock time and any checks
you could not run.

Deliver locally. If the workspace sandbox excludes the sibling folder,
use the normal write-approval flow. Leave the ShallowSID source intact.
