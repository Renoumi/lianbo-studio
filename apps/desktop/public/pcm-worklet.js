class NativePCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 8192;
    this.l = new Float32Array(this.cap);
    this.r = new Float32Array(this.cap);
    this.read = 0;
    this.write = 0;
    this.warm = false;
    this.port.onmessage = ({ data }) => {
      const samples = new Int16Array(data);
      for (let i = 0; i + 1 < samples.length; i += 2) {
        const j = this.write++ % this.cap;
        this.l[j] = samples[i] / 32768;
        this.r[j] = samples[i + 1] / 32768;
      }
      // Bound capture latency after renderer stalls; re-prime after an underrun.
      if (this.write - this.read > 4800) this.read = this.write - 1440;
    };
  }
  process(_inputs, outputs) {
    const [l, r] = outputs[0];
    if (!r) return true;
    if (!this.warm && this.write - this.read >= 960) this.warm = true;
    for (let i = 0; i < l.length && this.warm; i++) {
      if (this.read >= this.write) {
        this.warm = false;
        break;
      }
      const j = this.read++ % this.cap;
      l[i] = this.l[j];
      r[i] = this.r[j];
    }
    return true;
  }
}
registerProcessor("native-pcm", NativePCM);
