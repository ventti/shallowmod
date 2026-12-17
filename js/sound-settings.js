const STORAGE_KEY = 'shallowmod.sound';
export const DEFAULT_MODEL = 'A500';
export const DEFAULT_MIX = 0;
export const validModel = model => model === 'A500' || model === 'A1200';
export const validMix = mix => Number.isInteger(mix) && mix >= 0 && mix <= 100;

// 0% preserves Paula's stereo; 100% sums both channels equally to mono.
export function stereoGains(mix) {
  const cross = (validMix(mix) ? mix : DEFAULT_MIX) / 200;
  return {direct: 1 - cross, cross};
}

export class SoundSettings extends EventTarget {
  constructor() {
    super();
    let saved;
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { /* storage unavailable */ }
    this.model = validModel(saved?.machineModel) ? saved.machineModel : DEFAULT_MODEL;
    this.mix = validMix(saved?.stereoMix) ? saved.stereoMix : DEFAULT_MIX;
    this.presets = []; // Required by the shared sync interface; ShallowMOD has no presets.
  }
  setModel(model) { this.update({machineModel:model}); }
  setMix(mix) { this.update({stereoMix:mix}); }
  reset() { this.update({machineModel:DEFAULT_MODEL, stereoMix:DEFAULT_MIX}); }
  get syncPrefs() { return {machineModel:this.model, stereoMix:this.mix}; }
  applySynced({prefs = {}} = {}) { this.update(prefs); }
  update(prefs) {
    prefs = prefs && typeof prefs === 'object' ? prefs : {};
    const model=validModel(prefs.machineModel)?prefs.machineModel:this.model;
    const mix=validMix(prefs.stereoMix)?prefs.stereoMix:this.mix;
    if (model===this.model && mix===this.mix) return;
    this.model=model;this.mix=mix;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.syncPrefs)); } catch { /* keep session choice */ }
    this.dispatchEvent(new Event('change'));
  }
}
