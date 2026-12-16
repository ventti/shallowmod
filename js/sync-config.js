// Configure a separate ShallowMOD Firebase project before enabling sync.
// Never copy ShallowSID's production project into this independent app.
// Deploy firestore.rules and configure App Check before enabling production use.
export const FIREBASE = {
  apiKey: '',
  projectId: '',
  appId: '',
  recaptchaSiteKey: '',
  // endpoint: 'http://127.0.0.1:8089', // Firestore emulator only
};
