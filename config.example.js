// Template for your own settings. Copy it and fill it in:
//   cp config.example.js config.local.js
// config.local.js is git-ignored. When it's missing, the build uses this file as is:
// the extension then works with no sign-in and without Gemini Live (captions and Deepgram still work).

// Firebase project used for Google sign-in and Gemini Live speech-to-text.
// Firebase console → Project settings → Your apps → Web app → SDK setup and configuration.
// Leave apiKey empty to turn off Firebase (no sign-in, no Gemini Live).
export const firebaseConfig = {
  apiKey: "",
  authDomain: "", // "<project-id>.firebaseapp.com"
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};

// Who may use the extension after signing in with Google.
// A user is allowed if their verified email is listed, or its domain is listed.
// If both lists are empty, any Google account is allowed.
export const access = {
  allowedEmails: [], // e.g. ["someone@example.com"]
  allowedDomains: [], // e.g. ["example.com"]
};

// OAuth 2.0 "Web application" client ID from Google Cloud console → APIs & Services → Credentials
// (Firebase creates one named "Web client (auto created by Google Service)").
// Add https://<your-extension-id>.chromiumapp.org/ to its Authorized redirect URIs.
// Leave empty to skip sign-in.
export const googleOAuthClientId = "";

// Optional: public key that fixes the extension ID, so the OAuth redirect URI never changes.
// Without it Chrome picks an ID from the folder path when you Load unpacked.
// See "Fix the extension ID" in the README.
export const manifestKey = "";
