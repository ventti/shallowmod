// ShallowSID's Help and About layout, describing the features in this app.
export const HELP = [
  {id:'search',title:'Search',icon:'search-outline',html:`
    <p>Search for a module title, composer or folder name.</p>
    <h2>Titles and composers</h2><p>Combine words to narrow the results, for example <code>4-mat crosswind</code>. Search ignores capitals and accents. Use the sort button to sort by name or folder.</p>
    <h2>Tips</h2><p>Open the search results’ More menu to save matches as a new playlist. Browse groups Modland’s Protracker composer folders by first letter; nested archive folders are kept intact.</p>`},
  {id:'sync',title:'Sync',icon:'cloud-outline',html:`
    <p>Playlist cloud sync keeps playlists, favorites, sound, appearance and play history across devices. Create a sync key on the first device, then enter it or scan its QR code on your other devices. You can also import or export local user data in <a href="#/settings/sync">Playlist cloud sync</a>.</p>
    <h2>Connect another device</h2><ol><li>On your first device, choose <strong>Create New Sync Key</strong>.</li><li>On the other device, scan its QR code or choose <strong>Enter Sync Key</strong>.</li></ol><p>Use the same key on every device. Existing data is merged when you join.</p>
    <h2>Keep your key safe</h2><p>There are no accounts. Data is encrypted on your device before upload. Anyone with the key can access the synced data. Keep a safe copy: without the key, the server copy cannot be recovered.</p>
    <h2>Pause or retry</h2><p>Turn off <strong>Sync This Device</strong> to pause only that device. Its key and local data stay in place. Turn it back on to catch up. If sync fails, check your connection and choose <strong>Sync Now</strong>.</p>
    <h2>Remove a device or change keys</h2><p>Tap a device to remove it. Sync switches to a new key that the removed device does not receive. Other devices switch when they next sync; devices that missed an earlier update may need the key entered by hand.</p><p><strong>Generate New Key</strong> starts a new copy. Other devices must join with the new key. The old server copy remains; delete it first if you no longer need it.</p>
    <h2>Delete the server copy</h2><p><strong>Delete Synced Data</strong> deletes the current encrypted server copy, turns sync off and forgets the key on this device. Data stored on your devices stays.</p>`},
];
export const ABOUT={id:'about',title:'About',html:`
  <header class="ion-text-center"><img class="notice-logo" src="icons/shallowmod.svg" width="88" height="88" alt=""><h1 class="notice-title">ShallowMOD</h1><p class="muted">The easy Amiga music web player<br>Version <code>dev</code></p></header>
  <h2>Ideology</h2><p>We deliberately keep your private playlists and listening history on your device. Optional encrypted sync keeps them in step across your devices without an account.</p>
  <h2>Music</h2><p>Modules come from <a href="https://modland.com/" target="_blank" rel="noopener">Modland</a> and its contributors. The index covers the Protracker folder; not every indexed file is a supported four-channel module.</p>
  <h2>Player engine</h2><p>Peter “Crayon” Hanning’s ProTracker 2.3A 68000 replay routine, running in <a href="https://github.com/andremichelle/protracker" target="_blank" rel="noopener">André Michelle’s ProTracker emulator</a> built for WebAssembly. The replay routine is public domain; the emulator is MIT licensed.</p>
  <h2>Libraries</h2><ul><li><a href="https://ionicframework.com/" target="_blank" rel="noopener">Ionic</a> for the interface.</li><li><a href="https://www.dicebear.com/" target="_blank" rel="noopener">DiceBear</a> Critters for composer avatars, CC0.</li><li><a href="https://github.com/kazuhikoarase/qrcode-generator" target="_blank" rel="noopener">qrcode-generator</a> and <a href="https://github.com/cozmo/jsQR" target="_blank" rel="noopener">jsQR</a> for sync key QR codes when sync is configured.</li></ul>
  <h2>Credits</h2><p>Adapted from ShallowSID, idea and production by Vent. Thanks to the Modland and ProTracker contributors.</p>
  <h2>License</h2><p>ShallowMOD is free software under the <a href="https://www.gnu.org/licenses/old-licenses/gpl-2.0.html" target="_blank" rel="noopener">GNU GPL, version 2 or later</a>.</p>`};
