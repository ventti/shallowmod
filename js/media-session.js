// Adapted from ShallowSID (GPL-2.0). Share playback with system media controls.
import { artworkPng } from './artwork.js';
import { displayCredit } from './mod.js';

export function connectMediaSession(player) {
  const session = navigator.mediaSession;
  if (!session) return;

  const handlers = {
    play: () => player.play(),
    pause: () => player.pause(),
    stop: () => player.pause(),
    nexttrack: () => player.next(),
    previoustrack: () => player.previous(),
    seekto: ({seekTime} = {}) => player.seek(seekTime),
    seekforward: ({seekOffset} = {}) => player.seek(player.position + (seekOffset ?? 10)),
    seekbackward: ({seekOffset} = {}) => player.seek(player.position - (seekOffset ?? 10)),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try { session.setActionHandler(action, handler); } catch { /* Optional browser action. */ }
  }

  let version = 0, lastUpdate = -Infinity, lastPosition = 0, lastDuration = 0;
  function publishPosition(force = false) {
    const {position, duration} = player;
    if (!session.setPositionState || !Number.isFinite(position) || !Number.isFinite(duration)) return;
    if (!force && duration === lastDuration && position >= lastPosition && position - lastPosition < 1 &&
        performance.now() - lastUpdate < 1000) return;
    try {
      if (duration > 0) session.setPositionState({duration, position:Math.max(0, Math.min(position, duration)), playbackRate:1});
      else session.setPositionState();
      lastPosition = position;
      lastDuration = duration;
      lastUpdate = performance.now();
    } catch { /* Browsers may replace their session during a track change. */ }
  }

  player.addEventListener('track', async ({detail:{item}}) => {
    const currentVersion = ++version;
    publishPosition(true);
    if (typeof MediaMetadata !== 'function') return;
    const metadata = {title:item.title, artist:displayCredit(item), album:'ShallowMOD'};
    try {
      const src = await artworkPng(item, 512);
      metadata.artwork = [{src, sizes:'512x512', type:'image/png'}];
    } catch { /* Publish the text even if artwork fails. */ }
    if (currentVersion !== version) return;
    session.metadata = new MediaMetadata(metadata);
    publishPosition(true);
  });

  player.addEventListener('state', ({detail}) => {
    const state = detail?.state ?? player.state;
    session.playbackState = state === 'playing' || (state === 'loading' && player.wantPlay) ? 'playing' :
      state === 'paused' || state === 'loading' ? 'paused' : 'none';
    publishPosition(true);
  });
  player.addEventListener('time', ({detail}) => publishPosition(detail?.immediate));
}
