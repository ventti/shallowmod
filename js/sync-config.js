// Public ShallowMOD Firebase web settings; these identify the app, not a secret.
// Firestore rules and App Check control access. Never use ShallowSID credentials.
export const FIREBASE = {
  apiKey: "AIzaSyBs15OsGmykwURyBcw5ajUsqW2Q0oCtaEU", // gitleaks:allow (public Firebase web key; restricted by domain and API)
  projectId: "shallowmod",
  appId: "1:886170670180:web:eb69f2ecf84a95001a7b71",
  recaptchaSiteKey: "6Lc3N0ouAAAAAOGPwl4d6q0jaqRHZm3BdvpAs_vO",
  // endpoint: 'http://127.0.0.1:8089', // Firestore emulator only
};
