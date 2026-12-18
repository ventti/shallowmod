const STORAGE_KEY = "shallowmod.appearance";
export const DEFAULT_HUE = 253;
const validHue = (hue) => Number.isInteger(hue) && hue >= 0 && hue <= 360;

// Keep the accent's brightness and saturation as the hue changes.
export function accentRgb(hue) {
  const sector = (validHue(hue) ? hue : DEFAULT_HUE) / 60;
  const secondary = 92 * (1 - Math.abs(sector % 2 - 1));
  return [[92, secondary, 0], [secondary, 92, 0], [0, 92, secondary],
    [0, secondary, 92], [secondary, 0, 92], [92, 0, secondary]][Math.floor(sector) % 6]
    .map((v) => Math.round(153 + v));
}

export class AppearanceSettings extends EventTarget {
  constructor() {
    super();
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    } catch {
      // Unreadable or blocked storage: start with the default hue.
    }
    this.hue = validHue(saved?.accentHue) ? saved.accentHue : DEFAULT_HUE;
  }

  setHue(hue) {
    if (!validHue(hue) || hue === this.hue) return;
    this.hue = hue;
    this.save();
  }

  get syncPrefs() {
    return { accentHue: this.hue };
  }

  applySynced(prefs = {}) {
    this.setHue(prefs.accentHue);
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.syncPrefs));
    } catch {
      // Storage blocked: keep the choice for this session.
    }
    this.dispatchEvent(new Event("change"));
  }
}
