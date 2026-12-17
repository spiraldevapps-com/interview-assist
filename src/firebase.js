// Firebase: Google sign-in with an allowed list, and the Gemini Live model for speech-to-text.
import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  onAuthStateChanged,
  signOut as fbSignOut,
} from "firebase/auth/web-extension";
import { getAI, getLiveGenerativeModel, GoogleAIBackend, ResponseModality } from "firebase/ai";
import { firebaseConfig, access, googleOAuthClientId } from "app-config";

export const GEMINI_LIVE_MODEL = "gemini-3.8-live";

/** False when config has no Firebase project: no sign-in and no Gemini Live. */
export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let app = null;
const getApp = () => (app ??= initializeApp(firebaseConfig));
let auth = null;
const getAuthLazy = () => (auth ??= getAuth(getApp()));

// ---------- sign-in ----------

export function isSignInConfigured() {
  return isFirebaseConfigured && Boolean(googleOAuthClientId);
}

export function isAllowed(user) {
  if (!user?.email || !user.emailVerified) return false;
  const email = user.email.toLowerCase();
  const emails = access.allowedEmails.map((e) => e.toLowerCase());
  const domains = access.allowedDomains.map((d) => d.toLowerCase().replace(/^@/, ""));
  if (!emails.length && !domains.length) return true;
  return emails.includes(email) || domains.includes(email.split("@")[1]);
}

/** Calls back with the signed-in Firebase user, or null. */
export function watchUser(callback) {
  return onAuthStateChanged(getAuthLazy(), callback);
}

/**
 * Google sign-in: Chrome's identity window returns a Google ID token, which signs in to Firebase.
 * Throws if the account is not on the allowed list (and signs it out again).
 */
export async function signInWithGoogle() {
  if (!isSignInConfigured()) {
    throw new Error("Sign-in isn't set up yet: add your Firebase config and OAuth client ID in config.local.js.");
  }
  const nonce = crypto.randomUUID();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: googleOAuthClientId,
    response_type: "id_token",
    redirect_uri: chrome.identity.getRedirectURL(),
    scope: "openid email profile",
    nonce,
    prompt: "select_account",
  });
  const responseUrl = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  const params = new URLSearchParams(new URL(responseUrl).hash.slice(1));
  const idToken = params.get("id_token");
  if (!idToken) throw new Error(params.get("error") || "Google sign-in didn't return a token.");

  const { user } = await signInWithCredential(getAuthLazy(), GoogleAuthProvider.credential(idToken));
  if (!isAllowed(user)) {
    await fbSignOut(getAuthLazy());
    throw new Error(`${user.email} isn't allowed to use Interview Copilot. Ask your admin to add it.`);
  }
  return user;
}

export function signOut() {
  return fbSignOut(getAuthLazy());
}

// ---------- Gemini Live ----------

let liveModel = null;
export function getLiveModel() {
  if (!isFirebaseConfigured) {
    throw new Error("Gemini Live needs a Firebase project. Add it in config.local.js and rebuild, or pick another way to hear the call.");
  }
  liveModel ??= getLiveGenerativeModel(getAI(getApp(), { backend: new GoogleAIBackend() }), {
    model: GEMINI_LIVE_MODEL,
    generationConfig: {
      responseModalities: [ResponseModality.AUDIO],
      inputAudioTranscription: {},
      // Keep the session going past the ~15 min audio limit; we never need earlier context.
      contextWindowCompression: { triggerTokens: 10000, slidingWindow: { targetTokens: 2000 } },
    },
    // We only want the transcript of what is said; ask the model to stay quiet.
    systemInstruction:
      "You are a silent listener in a meeting. Never speak, answer, or comment. Do not produce any output.",
  });
  return liveModel;
}
