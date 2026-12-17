// Audio mode: captures the meeting tab's audio (the other participants) and your microphone
// (you), mixes them into a 2-channel stream — left = you, right = the call — and sends it to
// Deepgram's streaming speech-to-text. Because each side has its own channel, the copilot always
// knows who is speaking, on any web meeting app (Meet, Zoom, Teams, ...).

const DEEPGRAM_URL = "wss://api.deepgram.com/v1/listen";
const SAMPLE_RATE = 16000;
export const MIC_SPEAKER = "You (mic)";

async function captureTabAudio() {
  // Preferred: chrome.tabCapture on the active tab. Works without a picker when the side panel
  // was opened from that tab with the toolbar icon.
  if (typeof chrome !== "undefined" && chrome.tabCapture?.getMediaStreamId) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
        video: false,
      });
      // tabCapture mutes the tab for the user, so we must play it back.
      return { stream, needsPlayback: true };
    } catch (err) {
      console.warn("tabCapture unavailable, falling back to the share picker:", err);
    }
  }
  // Fallback: Chrome's share picker. The user picks the meeting tab and keeps "Share tab audio" on.
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { suppressLocalAudioPlayback: false },
    selfBrowserSurface: "exclude",
  });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No audio was shared. Choose the meeting tab and leave "Also share tab audio" on.');
  }
  return { stream, needsPlayback: false };
}

async function captureMic() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
}

export class AudioTranscriber {
  /**
   * @param {object} opts
   * @param {string} opts.apiKey      Deepgram API key
   * @param {string} [opts.model]     Deepgram model, default nova-3
   * @param {string} [opts.language]  e.g. "en", "multi"
   * @param {(turn: {id, speaker, text, role}) => void} opts.onTurn  called on every transcript update
   * @param {(status: {level: "ok"|"warn"|"error"|"", text: string, code?: string}) => void} opts.onStatus
   */
  constructor({ apiKey, model = "nova-3", language = "en", onTurn, onStatus, WebSocketImpl = WebSocket }) {
    Object.assign(this, { apiKey, model, language, onTurn, onStatus, WebSocketImpl });
    this.running = false;
    this.channels = [null, null]; // current open utterance per channel
    this.seq = 0;
    this.retries = 0;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    try {
      this.onStatus({ level: "", text: "Starting audio capture…" });
      const tab = await captureTabAudio();
      this.tabStream = tab.stream;
      // If the user stops sharing from Chrome's bar, stop cleanly.
      this.tabStream.getTracks().forEach((t) => t.addEventListener("ended", () => this.stop()));

      try {
        this.micStream = await captureMic();
      } catch (err) {
        console.warn("Microphone unavailable:", err);
        this.micStream = null;
      }

      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      await this.ctx.audioWorklet.addModule(
        typeof chrome !== "undefined" && chrome.runtime?.getURL ? chrome.runtime.getURL("pcm-worklet.js") : "pcm-worklet.js",
      );
      const merger = this.ctx.createChannelMerger(2);
      const mono = (stream, channel) => {
        const src = this.ctx.createMediaStreamSource(stream);
        const g = this.ctx.createGain();
        g.channelCount = 1;
        g.channelCountMode = "explicit";
        g.channelInterpretation = "speakers"; // downmix stereo to mono
        src.connect(g).connect(merger, 0, channel);
      };
      if (this.micStream) mono(this.micStream, 0);
      mono(this.tabStream, 1);
      this.worklet = new AudioWorkletNode(this.ctx, "pcm-encoder", { channelCount: 2, channelCountMode: "explicit" });
      merger.connect(this.worklet);
      // Keep the graph pulled by the destination without making any sound.
      const silent = this.ctx.createGain();
      silent.gain.value = 0;
      this.worklet.connect(silent).connect(this.ctx.destination);
      this.worklet.port.onmessage = (e) => this.sendAudio(e.data);

      if (tab.needsPlayback) {
        this.playCtx = new AudioContext();
        this.playCtx.createMediaStreamSource(this.tabStream).connect(this.playCtx.destination);
      }

      await this.connect();
      if (!this.micStream) {
        this.onStatus({
          level: "warn",
          code: "mic-denied",
          text: "Hearing the call, but not your microphone, so your questions won't be transcribed.",
        });
      }
    } catch (err) {
      this.stop({ quiet: true });
      const msg = err?.name === "NotAllowedError" ? "Audio capture was cancelled or blocked." : err?.message || String(err);
      this.onStatus({ level: "error", text: msg });
      throw err;
    }
  }

  // ----- Deepgram backend (subclasses override connect / sendAudio / disconnect) -----

  sendAudio(buf) {
    if (this.ws?.readyState === 1) this.ws.send(buf);
  }

  disconnect() {
    try {
      if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "CloseStream" }));
      this.ws?.close();
    } catch {}
    this.ws = null;
  }

  connect() {
    const params = new URLSearchParams({
      model: this.model,
      language: this.language,
      encoding: "linear16",
      sample_rate: String(SAMPLE_RATE),
      channels: "2",
      multichannel: "true",
      diarize: "true", // tells apart several people on the call side (e.g. a co-interviewer)
      smart_format: "true",
      interim_results: "true",
      endpointing: "400",
      utterance_end_ms: "1500",
      vad_events: "true",
    });
    // Browsers can't set an Authorization header on a WebSocket; Deepgram accepts the key as a subprotocol.
    const ws = new this.WebSocketImpl(`${DEEPGRAM_URL}?${params}`, ["token", this.apiKey]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retries = 0;
      if (this.micStream) this.onStatus({ level: "ok", text: "Listening to the call and your microphone" });
    };
    ws.onmessage = (e) => this.handle(JSON.parse(e.data));
    ws.onclose = (e) => {
      if (!this.running || ws !== this.ws) return;
      if ((!opened && this.retries === 0) || this.retries >= 5) {
        const text = this.retries > 0
          ? `Transcription stopped (${e.reason || `code ${e.code}`}).`
          : "Couldn't connect to Deepgram. Check the Deepgram API key in Setup and your connection.";
        this.stop({ quiet: true });
        this.onStatus({ level: "error", text });
        return;
      }
      this.retries++;
      this.onStatus({ level: "warn", text: "Transcription connection dropped, reconnecting…" });
      setTimeout(() => this.running && this.connect(), 1000 * this.retries);
    };
  }

  handle(msg) {
    if (msg.type === "UtteranceEnd") {
      for (const ch of msg.channel || []) this.close(ch);
      return;
    }
    if (msg.type !== "Results") return;
    const ch = msg.channel_index?.[0] ?? 0;
    const alt = msg.channel?.alternatives?.[0];
    const text = alt?.transcript?.trim();
    if (!text) {
      if (msg.speech_final) this.close(ch);
      return;
    }
    const speaker = ch === 0 ? MIC_SPEAKER : callSpeaker(alt.words);
    let cur = this.channels[ch];
    if (cur && cur.speaker !== speaker) {
      this.close(ch);
      cur = null;
    }
    if (!cur) {
      cur = this.channels[ch] = { id: `audio-${ch}-${Date.now()}-${this.seq++}`, speaker, finalText: "", interim: "" };
    }
    if (msg.is_final) {
      cur.finalText = `${cur.finalText} ${text}`.trim();
      cur.interim = "";
    } else {
      cur.interim = text;
    }
    this.onTurn({
      id: cur.id,
      speaker,
      text: `${cur.finalText} ${cur.interim}`.trim(),
      role: ch === 0 ? "interviewer" : "candidate",
    });
    if (msg.speech_final) this.close(ch);
  }

  close(ch) {
    this.channels[ch] = null;
  }

  stop({ quiet = false } = {}) {
    const wasRunning = this.running;
    this.running = false;
    this.disconnect();
    this.worklet?.disconnect();
    this.ctx?.close().catch(() => {});
    this.playCtx?.close().catch(() => {});
    [this.tabStream, this.micStream].forEach((s) => s?.getTracks().forEach((t) => t.stop()));
    this.tabStream = this.micStream = this.ctx = this.playCtx = this.worklet = null;
    this.channels = [null, null];
    if (wasRunning && !quiet) this.onStatus({ level: "", text: "Audio stopped", code: "stopped" });
  }
}

function callSpeaker(words = []) {
  const counts = {};
  for (const w of words) if (w.speaker != null) counts[w.speaker] = (counts[w.speaker] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return top ? `Call speaker ${Number(top[0]) + 1}` : "Call audio";
}
