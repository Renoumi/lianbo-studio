import { openCursorless } from "./cursorless";
import type { Encoding, Rect, Source } from "../protocol/types";
export function fit(w: number, h: number, enc: Encoding) {
  const scale = Math.min(
    1,
    enc.height > 0 ? enc.height / h : 1,
    enc.width > 0 ? enc.width / w : 1,
  );
  return {
    w: Math.max(2, 2 * Math.floor((w * scale) / 2)),
    h: Math.max(2, 2 * Math.floor((h * scale) / 2)),
  };
}
export async function openVideo(
  source: Source,
  rect: Rect | null,
  enc: Encoding,
  onLost: (s: string) => void,
  cursor = true,
) {
  if (!cursor) return openCursorless(source, rect, enc, onLost);
  await window.studio.selectSource(source.id);
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { ideal: 8192 },
      height: { ideal: 8192 },
      frameRate: { ideal: enc.fps, max: enc.fps },
    },
    audio: false,
  });
  const input = stream.getVideoTracks()[0],
    video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  const canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d", { alpha: false })!;
  let output: MediaStreamTrack | undefined,
    frame = 0,
    closed = false,
    paused = false,
    last = -Infinity;
  let box = rect,
    config = enc,
    outputStream: MediaStream | undefined;
  function stop() {
    if (closed) return;
    closed = true;
    video.cancelVideoFrameCallback(frame);
    video.pause();
    stream.getTracks().forEach((t) => t.stop());
    output?.stop();
    video.srcObject = null;
  }
  try {
    await video.play();
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!w || !h) throw Error("源画面尚未就绪");
    if (!box) {
      // Keep the native capture track on Chromium's accelerated path for full sources.
      // A single constraint set bounds output; each viewer can scale down independently.
      const configure = async (next: Encoding) => {
        const bounds = fit(w, h, next);
        await input.applyConstraints({
          width: { ideal: bounds.w, max: bounds.w },
          height: { ideal: bounds.h, max: bounds.h },
          frameRate: { ideal: next.fps, max: next.fps },
        });
        input.contentHint = next.content;
      };
      await configure(enc);
      const pause = (value: boolean) => {
        input.enabled = !value;
      };
      const lost = (reason: string) => {
        if (!closed) {
          pause(true);
          onLost(reason);
        }
      };
      input.onended = () => lost("所选采集源已关闭");
      input.onmute = () => lost("采集已中断");
      return {
        source,
        sourceWidth: w,
        sourceHeight: h,
        rect,
        track: input,
        stream,
        configure,
        stop,
        pause,
      };
    }
    if (
      box &&
      source.display &&
      (w !== source.display.w || h !== source.display.h)
    )
      throw Error("当前屏幕像素尺寸已变化，请刷新来源后重新选择区域");
    const bounds = box || { x: 0, y: 0, w, h };
    if (
      bounds.x < 0 ||
      bounds.y < 0 ||
      bounds.w < 2 ||
      bounds.h < 2 ||
      bounds.x + bounds.w > w ||
      bounds.y + bounds.h > h
    )
      throw Error("截取区域超出了采集源");
    function resize() {
      const r = box || { w: video.videoWidth, h: video.videoHeight };
      const size = fit(r.w, r.h, config);
      canvas.width = size.w;
      canvas.height = size.h;
    }
    resize();
    function draw() {
      const b = box || {
        x: 0,
        y: 0,
        w: video.videoWidth,
        h: video.videoHeight,
      };
      ctx.drawImage(
        video,
        b.x,
        b.y,
        b.w,
        b.h,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    }
    draw();
    outputStream = canvas.captureStream(0);
    output = outputStream.getVideoTracks()[0];
    output.contentHint = config.content;
    function request() {
      (output as CanvasCaptureMediaStreamTrack).requestFrame();
    }
    function tick(time: number) {
      if (closed) return;
      if (!paused && time - last >= 1000 / config.fps - 2) {
        draw();
        request();
        last = time;
      }
      frame = video.requestVideoFrameCallback(tick);
    }
    function lost(reason: string) {
      if (!closed) {
        pause(true);
        onLost(reason);
      }
    }
    function pause(value: boolean) {
      paused = value;
      if (output) output.enabled = !value;
      if (value) {
        ctx.fillStyle = "black";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        request();
      } else {
        draw();
        request();
      }
    }
    video.onresize = () => {
      if (box && (w !== video.videoWidth || h !== video.videoHeight)) {
        lost("屏幕尺寸已改变，请重新选择区域");
        return;
      }
      resize();
    };
    input.onended = () => lost("所选采集源已关闭");
    input.onmute = () => lost("采集已中断，请重新选择来源");
    frame = video.requestVideoFrameCallback(tick);
    request();
    return {
      stream: outputStream,
      source,
      sourceWidth: w,
      sourceHeight: h,
      rect,
      track: output,
      stop,
      pause,
      async configure(next: Encoding) {
        await input.applyConstraints({
          frameRate: { ideal: next.fps, max: next.fps },
        });
        config = next;
        resize();
        output!.contentHint = next.content;
        if (!paused) {
          draw();
          request();
        }
      },
    };
  } catch (e) {
    stop();
    throw e;
  }
}
export type VideoCapture = Awaited<ReturnType<typeof openVideo>>;
