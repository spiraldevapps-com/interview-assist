// Gemini Live (Firebase AI Logic) speech-to-text. Uses the same tab + mic capture as the Deepgram
// mode, but opens one Live session per side (your mic, the call), so the speaker is always known.
import { AudioTranscriber, MIC_SPEAKER } from "./audio.js";
import { getLiveModel } from "./firebase.js";

const PAUSE_MS = 1500; // a gap this long between transcript fragments ends a line
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toBase64(int16) {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export class GeminiTranscriber extends AudioTranscriber {
  constructor(opts) {
    super(opts);
    this.sessions = {}; // channel -> { session, handle, reconnecting }
    this.utter = {}; // channel -> { id, text, timer }
    this.getModel = opts.getModel || getLiveModel;
  }

  async connect() {
    const channels = this.micStream ? [0, 1] : [1];
    try {
      await Promise.all(channels.map((ch) => this.openSession(ch)));
    } catch (err) {
      throw new Error(
        `Couldn't start Gemini Live (${err?.message || err}). Check that Firebase AI Logic is enabled for the project.`,
      );
    }
    if (this.micStream) this.onStatus({ level: "ok", text: "Listening to the call and your microphone (Gemini)" });
  }

  async openSession(ch, handle) {
    const session = await this.getModel().connect(handle ? { handle } : {});
    this.sessions[ch] = { session, handle };
    this.pump(ch, session);
  }

  async pump(ch, session) {
    try {
      for await (const msg of session.receive()) {
        const st = this.sessions[ch];
        if (!this.running || st?.session !== session) return;
        if (msg.type === "serverContent") {
          if (msg.inputTranscription?.text) this.fragment(ch, msg.inputTranscription.text);
        } else if (msg.type === "sessionResumptionUpdate") {
          if (msg.resumable && msg.newHandle) st.handle = msg.newHandle;
        } else if (msg.type === "goingAwayNotice") {
          this.reconnect(ch); // the server is about to end this connection
        }
      }
    } catch (err) {
      console.warn("Gemini Live session error:", err);
    }
    if (this.running && this.sessions[ch]?.session === session) this.reconnect(ch);
  }

  async reconnect(ch) {
    const st = this.sessions[ch];
    if (!st || st.reconnecting) return;
    st.reconnecting = true;
    const old = st.session;
    for (let attempt = 1; attempt <= 5 && this.running; attempt++) {
      try {
        await this.openSession(ch, st.handle);
        old.close().catch(() => {});
        this.onStatus({ level: "ok", text: "Listening again (Gemini)" });
        return;
      } catch (err) {
        console.warn(`Gemini Live reconnect ${attempt} failed:`, err);
        this.onStatus({ level: "warn", text: "Speech-to-text connection dropped, reconnecting…" });
        await sleep(1000 * attempt);
      }
    }
    if (this.running) {
      this.stop({ quiet: true });
      this.onStatus({ level: "error", text: "Lost the Gemini Live connection. Press Start listening to try again." });
    }
  }

  fragment(ch, text) {
    let u = this.utter[ch];
    if (!u) u = this.utter[ch] = { id: `gemini-${ch}-${Date.now()}-${this.seq++}`, text: "" };
    u.text += text; // fragments arrive split mid-word ("How a", "re yo", "u today?")
    this.onTurn({
      id: u.id,
      speaker: ch === 0 ? MIC_SPEAKER : "Call audio",
      text: u.text.replace(/\s+/g, " ").trim(),
      role: ch === 0 ? "interviewer" : "candidate",
    });
    clearTimeout(u.timer);
    u.timer = setTimeout(() => {
      if (this.utter[ch] === u) this.utter[ch] = null;
    }, PAUSE_MS);
  }

  sendAudio(buf) {
    const pcm = new Int16Array(buf);
    const n = pcm.length / 2;
    const sides = [new Int16Array(n), new Int16Array(n)];
    for (let i = 0; i < n; i++) {
      sides[0][i] = pcm[2 * i];
      sides[1][i] = pcm[2 * i + 1];
    }
    for (const [ch, st] of Object.entries(this.sessions)) {
      if (st.reconnecting) continue;
      st.session
        .sendAudioRealtime({ mimeType: "audio/pcm;rate=16000", data: toBase64(sides[ch]) })
        .catch(() => {});
    }
  }

  disconnect() {
    for (const st of Object.values(this.sessions || {})) st.session?.close().catch(() => {});
    for (const u of Object.values(this.utter || {})) clearTimeout(u?.timer);
    this.sessions = {};
    this.utter = {};
  }
}
