import type { Encoding, Rect, Source } from "../protocol/types";
import { fit } from "./video";
export async function openCursorless(
  source: Source,
  rect: Rect | null,
  enc: Encoding,
  onLost: (s: string) => void,
) {
  const { key, width: w, height: h } = await window.studio.wgcStart(source.id);
  const canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d", { alpha: false })!;
  const box = rect || { x: 0, y: 0, w, h };
  let config = enc,
    closed = false,
    paused = false,
    timer = 0;
  const resize = () => {
    const size = fit(box.w, box.h, config);
    canvas.width = size.w;
    canvas.height = size.h;
  };
  if (
    box.x < 0 ||
    box.y < 0 ||
    box.w < 2 ||
    box.h < 2 ||
    box.x + box.w > w ||
    box.y + box.h > h ||
    (rect &&
      source.display &&
      (source.display.w !== w || source.display.h !== h))
  ) {
    await window.studio.wgcStop(key);
    throw Error("区域超出实际屏幕尺寸");
  }
  resize();
  const stream = canvas.captureStream(0),
    track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  track.contentHint = enc.content;
  async function paint() {
    const data = await window.studio.wgcFrame(key);
    if (!data || closed || paused) return false;
    const image = new VideoFrame(new Uint8Array(data).buffer, {
      format: "BGRA",
      codedWidth: w,
      codedHeight: h,
      timestamp: Math.round(performance.now() * 1000),
    });
    try {
      ctx.drawImage(
        image,
        box.x,
        box.y,
        box.w,
        box.h,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      track.requestFrame();
    } finally {
      image.close();
    }
    return true;
  }
  function stop() {
    if (!closed) {
      closed = true;
      clearTimeout(timer);
      track.stop();
      void window.studio.wgcStop(key);
    }
  }
  function pause(v: boolean) {
    paused = v;
    track.enabled = !v;
    if (v) {
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      track.requestFrame();
    }
  }
  async function tick() {
    const start = performance.now();
    try {
      if (!paused) await paint();
    } catch {
      if (!closed) {
        pause(true);
        onLost("原生采集中断，请重新选择来源");
      }
      return;
    }
    if (!closed)
      timer = window.setTimeout(
        tick,
        Math.max(1, 1000 / config.fps - (performance.now() - start)),
      );
  }
  try {
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) ok = await paint();
    if (!ok) throw Error("未能获取所选来源的画面");
    void tick();
    return {
      stream,
      source,
      sourceWidth: w,
      sourceHeight: h,
      rect,
      track,
      stop,
      pause,
      async configure(next: Encoding) {
        config = next;
        resize();
        track.contentHint = next.content;
      },
    };
  } catch (e) {
    stop();
    throw e;
  }
}
