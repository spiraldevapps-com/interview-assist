// AudioWorklet: takes 2-channel float audio and posts interleaved 16-bit PCM chunks (~100 ms).
class PcmEncoder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = Math.round(sampleRate / 10); // frames per chunk
    this.buf = new Int16Array(this.chunk * 2);
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const left = input[0];
    const right = input[1] || input[0];
    for (let i = 0; i < left.length; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      this.buf[this.n * 2] = l < 0 ? l * 0x8000 : l * 0x7fff;
      this.buf[this.n * 2 + 1] = r < 0 ? r * 0x8000 : r * 0x7fff;
      if (++this.n === this.chunk) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(this.chunk * 2);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm-encoder", PcmEncoder);
