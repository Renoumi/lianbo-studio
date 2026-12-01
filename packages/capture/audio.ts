import type { AudioMode } from "../protocol/types";
export async function openAudio(mode: AudioMode, id: string) {
  if (mode === "none") return null;
  const ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "interactive",
  });
  let off = () => {};
  try {
    await ctx.audioWorklet.addModule("/pcm-worklet.js");
    const node = new AudioWorkletNode(ctx, "native-pcm", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    const gain = ctx.createGain(),
      meter = ctx.createAnalyser(),
      dest = ctx.createMediaStreamDestination();
    node.connect(gain);
    gain.connect(meter);
    meter.connect(dest);
    meter.fftSize = 256;
    // stdout chunks are byte streams; retain incomplete stereo frames.
    let carry = new Uint8Array(0);
    off = window.studio.onPcm((data) => {
      const all = new Uint8Array(carry.length + data.length);
      all.set(carry);
      all.set(data, carry.length);
      const end = all.length - (all.length % 4);
      carry = all.slice(end);
      const pcm = all.buffer.slice(0, end);
      node.port.postMessage(pcm, [pcm]);
    });
    await ctx.resume();
    await window.studio.audioStart(mode, id);
    const track = dest.stream.getAudioTracks()[0],
      samples = new Float32Array(meter.fftSize);
    return {
      track,
      level() {
        meter.getFloatTimeDomainData(samples);
        return Math.sqrt(
          samples.reduce((s, x) => s + x * x, 0) / samples.length,
        );
      },
      gain(v: number) {
        gain.gain.setTargetAtTime(v, ctx.currentTime, 0.01);
      },
      async stop() {
        off();
        node.disconnect();
        track.stop();
        await Promise.all([ctx.close(), window.studio.audioStop()]);
      },
    };
  } catch (err) {
    off();
    await ctx.close();
    throw err;
  }
}
export type AudioCapture = NonNullable<Awaited<ReturnType<typeof openAudio>>>;
