const { spawn } = require("node:child_process");
async function startVideo(exe, args) {
  const child = spawn(exe, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let width,
    height,
    dead = false,
    wait,
    ready,
    fail,
    frame,
    used = 0;
  const startup = new Promise((ok, bad) => {
    ready = ok;
    fail = bad;
  });
  function stop() {
    if (dead) return;
    dead = true;
    child.kill();
    const err = Error("原生采集已结束，窗口可能已关闭、最小化或尺寸改变");
    fail(err);
    wait?.bad(err);
    wait = null;
  }
  child.once("exit", stop);
  child.once("error", stop);
  child.stdin.on("error", stop);
  child.stderr.on("data", (b) => {
    const match = b.toString().match(/READY (\d+) (\d+)/);
    if (match) {
      width = +match[1];
      height = +match[2];
      ready();
    }
  });
  child.stdout.on("data", (chunk) => {
    if (!wait) return;
    if (!frame) {
      if (chunk[0] === 0) {
        const w = wait;
        wait = null;
        w.ok(null);
        return;
      }
      frame = Buffer.allocUnsafe(width * height * 4);
      used = 0;
      chunk = chunk.subarray(1);
    }
    chunk.copy(frame, used);
    used += chunk.length;
    if (used === frame.length) {
      const result = frame,
        w = wait;
      frame = null;
      wait = null;
      w.ok(result);
    }
  });
  const timeout = setTimeout(stop, 8000);
  try {
    await startup;
  } finally {
    clearTimeout(timeout);
  }
  return {
    width,
    height,
    stop,
    read() {
      if (wait || dead) throw Error("采集源已不可用");
      return new Promise((ok, bad) => {
        wait = { ok, bad };
        child.stdin.write(Buffer.from([1]));
      });
    },
  };
}
module.exports = { startVideo };
