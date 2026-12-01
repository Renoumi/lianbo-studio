const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function measure(viewer, hostApp, seconds) {
  // Decode the visible test-window timestamp on actual delivered video frames.
  // The preamble/checksum reject alignment errors and damaged barcodes.
  await viewer.evaluate(() => {
    const video = document.querySelector(".player video"),
      canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 3;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let active = true;
    const delays = [];
    const inspect = (_, meta) => {
      if (!active) return;
      ctx.drawImage(
        video,
        0,
        Math.floor(video.videoHeight * 0.5),
        video.videoWidth,
        1,
        0,
        0,
        640,
        3,
      );
      const data = ctx.getImageData(0, 1, 640, 1).data;
      const bits = Array.from({ length: 32 }, (_, i) =>
        data[4 * Math.round(640 * (0.05 + (0.9 * (i + 0.5)) / 32))] > 128
          ? 1
          : 0,
      );
      const read = (a, b) => bits.slice(a, b).reduce((v, k) => v * 2 + k, 0);
      const stamp = read(4, 28),
        sum = ((stamp >>> 16) ^ (stamp >>> 8) ^ stamp) & 15;
      if (read(0, 4) === 10 && sum === read(28, 32)) {
        const delay =
          (((Math.round(performance.timeOrigin + meta.expectedDisplayTime) -
            stamp) %
            16777216) +
            16777216) %
          16777216;
        if (delay < 3000) delays.push(delay);
      }
      video.requestVideoFrameCallback(inspect);
    };
    video.requestVideoFrameCallback(inspect);
    window.finishMeasurement = () => {
      active = false;
      delays.sort((a, b) => a - b);
      return {
        n: delays.length,
        p50: delays[Math.floor(delays.length * 0.5)],
        p95: delays[Math.floor(delays.length * 0.95)],
      };
    };
  });
  const samples = [];
  for (let t = 0; t < seconds; t += 5) {
    await sleep(5000);
    const size = await viewer
      .locator(".player video")
      .evaluate((v) => ({
        width: v.videoWidth,
        height: v.videoHeight,
        frames: v.getVideoPlaybackQuality().totalVideoFrames,
      }));
    const workingSetMiB = await hostApp.evaluate(({ app }) =>
      Math.round(
        app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0) /
          1024,
      ),
    );
    samples.push({ seconds: t + 5, ...size, workingSetMiB });
  }
  return {
    samples,
    latencyMs: await viewer.evaluate(() => window.finishMeasurement()),
  };
}
module.exports = { measure };
