const {
  app,
  BrowserWindow,
  protocol,
  ipcMain,
  desktopCapturer,
  session,
  screen,
  dialog,
  clipboard,
} = require("electron");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { execFile, spawn } = require("node:child_process"),
  { promisify } = require("node:util");
const { WebSocket } = require("ws"),
  { valid, roomPattern } = require("../../packages/protocol/wire.cjs");
const {
  hostLan,
  discover,
  availableCode,
  pinnedOptions,
} = require("./lan.cjs");
const { openTunnelMedia } = require("./tunnel-media.cjs");
const {
  mediaPorts,
  listAddresses,
  makeAddressLink,
  parseAddressLink,
  addressCandidate,
} = require("./address-link.cjs");
const execAsync = promisify(execFile),
  origin = "app://studio";
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      codeCache: true,
    },
  },
]);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const codecPrefs = path.join(app.getPath("userData"), "encoding.json");
let softwareNext = false;
try {
  softwareNext =
    JSON.parse(require("node:fs").readFileSync(codecPrefs, "utf8")).software ===
    true;
} catch {}
const softwareActive =
  softwareNext || process.argv.includes("--software-encoding");
if (softwareActive)
  app.commandLine.appendSwitch("disable-accelerated-video-encode");
const root = path.resolve(__dirname, "../.."),
  dist = path.join(root, "dist");
const helper = () =>
  path.join(
    app.isPackaged ? process.resourcesPath : path.join(root, "build/native"),
    "lianbo-audio.exe",
  );
let win,
  socket,
  local,
  endpoint,
  openedSource,
  activeAudio,
  authorized = new Set(),
  audioChoices = new Set(),
  connEpoch = 0,
  activeWatch;
function send(k, v) {
  if (win && !win.isDestroyed()) win.webContents.send(k, v);
}
function dropSocket() {
  if (socket) {
    socket.removeAllListeners("message");
    socket.on("error", () => {});
    socket.terminate();
    socket = null;
  }
}
function stopAudio() {
  const a = activeAudio;
  activeAudio = null;
  if (a) a.kill();
}
function closeRoomTunnel(room) {
  if (!room?.tunnel) return;
  room.tunnel.close();
  if (win && !win.isDestroyed())
    win.webContents.setWebRTCUDPPortRange(mediaPorts);
}
async function stopRoom() {
  connEpoch++;
  const closing = socket,
    lan = local;
  socket = null;
  local = null;
  endpoint = null;
  closeRoomTunnel(lan);
  if (closing) {
    if (closing.inRoom && closing.readyState === WebSocket.OPEN) {
      await new Promise((done) => {
        function finish() {
          clearTimeout(timeout);
          closing.off("message", ack);
          closing.off("close", finish);
          done();
        }
        function ack(bytes) {
          try {
            if (JSON.parse(bytes).t === "ended") finish();
          } catch {}
        }
        const timeout = setTimeout(finish, 1800);
        closing.on("message", ack);
        closing.once("close", finish);
        closing.send(JSON.stringify({ t: "leave" }), (err) => {
          if (err) finish();
        });
      });
    }
    closing.on("error", () => {});
    if (closing.readyState === WebSocket.OPEN) closing.close(1000);
    else closing.terminate();
  }
  if (lan) await lan.close();
  for (const id of directGuests.keys()) closeGuest(id);
}
async function cleanup() {
  for (const v of videos.values()) v.stop();
  videos.clear();
  stopAudio();
  stopWatch();
  openedSource = null;
  await stopRoom();
}
function ipc(name, fn) {
  ipcMain.handle(name, (ev, ...args) => {
    if (
      !win ||
      ev.sender !== win.webContents ||
      ev.senderFrame !== win.webContents.mainFrame
    )
      throw Error("无权访问");
    if (!ev.senderFrame.url.startsWith(origin + "/"))
      throw Error("页面来源无效");
    return fn(...args);
  });
}
const isCustomUrl = (v) => {
  if (typeof v !== "string" || v.length > 1024) throw Error("信令地址无效");
  const u = new URL(v);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(
      u.protocol === "wss:" ||
      (u.protocol === "ws:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw Error("公网信令需要 wss:// 地址");
  if (u.pathname === "/") u.pathname = "/signal";
  return u.toString();
};
async function connect(kind, room, url) {
  const epoch = ++connEpoch;
  dropSocket();
  if (kind !== "resume") {
    if (local) {
      closeRoomTunnel(local);
      await local.close();
      local = null;
    }
    endpoint = null;
    if (
      kind === "viewer" &&
      typeof url === "string" &&
      url.startsWith("lianbo://direct/")
    ) {
      const direct = parseAddressLink(url);
      if (direct.room !== room) throw Error("链接房间号不匹配");
      endpoint = direct;
    } else if (url) {
      endpoint = { url: isCustomUrl(url) };
    } else if (kind === "host") {
      const l = await hostLan();
      if (connEpoch !== epoch) {
        await l.close();
        throw Error("操作已取消");
      }
      local = l;
      endpoint = l;
    } else if (kind === "viewer" && roomPattern.test(room)) {
      endpoint = await discover(room);
    } else throw Error("房间号须为 4～32 位字母、数字、下划线或短横线");
  }
  if (!endpoint || connEpoch !== epoch) throw Error("连接已取消");
  const address = endpoint.address;
  const s = new WebSocket(endpoint.url, {
    ...pinnedOptions(endpoint.url, endpoint.pin),
    origin,
    handshakeTimeout: 7000,
    maxPayload: 81920,
    perMessageDeflate: false,
  });
  socket = s;
  s.on("message", (bytes, binary) => {
    if (s !== socket || binary) return;
    try {
      const m = JSON.parse(bytes.toString());
      if (address && m.t === "sdp" && m.desc?.type === "offer") {
        m.desc.sdp = m.desc.sdp
          .split("\r\n")
          .flatMap((line) => {
            const extra =
              line.startsWith("a=candidate:") &&
              addressCandidate(line.slice(2), address);
            return extra ? [line, "a=" + extra] : [line];
          })
          .join("\r\n");
      }
      if (m.t === "welcome") {
        s.inRoom = true;
        s.hostRoom = m.id === m.state.host ? m.state.room : null;
        s.hostRelay =
          m.state.members.find((p) => p.id === m.id)?.relay === true;
      } else if (m.t === "ended") {
        s.inRoom = false;
        s.hostRoom = null;
      }
      if (local && (m.t === "welcome" || m.t === "state")) {
        const roster = m.t === "welcome" ? m.state : m;
        local.directViewers = new Set(
          roster.members
            .filter((p) => p.addressOnly && p.id !== roster.host)
            .map((p) => p.id),
        );
        local.tunnel?.retain(local.directViewers);
      }
      send("signal-in", m);
      if (address && m.t === "ice" && typeof m.ice?.candidate === "string") {
        const extra = addressCandidate(m.ice.candidate, address);
        if (extra)
          send("signal-in", { ...m, ice: { ...m.ice, candidate: extra } });
      }
      if (m.t === "welcome" && local?.discovery === false)
        send("signal-in", {
          t: "error",
          message: "局域网发现不可用，请使用直连邀请加入。",
        });
    } catch {
      s.terminate();
    }
  });
  s.on("close", () => {
    if (s === socket) send("signal-lost", null);
  });
  await new Promise((ok, bad) => {
    s.once("open", ok);
    s.once("error", () =>
      bad(
        Error(
          address
            ? "联系不到链接中的房主。请确认房主仍在直播、地址可从观众网络访问，并检查 TCP 端口映射和房间证书。"
            : "无法连接信令服务器，请检查地址、证书和网络。",
        ),
      ),
    );
    s.once("close", () => bad(Error("信令连接已关闭")));
  });
  s.on("error", () => {});
}
ipc("connect", connect);
ipc("address-room", (link) => parseAddressLink(link).room);
ipc("host-addresses", () => {
  if (!local || !socket?.hostRoom) throw Error("请先在本机开播");
  return { addresses: listAddresses(), port: local.port };
});
ipc("host-address-link", async (address, mapping) => {
  if (!local || !socket?.hostRoom) throw Error("请先在本机开播");
  const room = local;
  if (mapping === undefined)
    return makeAddressLink(socket.hostRoom, address, local.port, local.pin);
  if (
    !mapping ||
    ![mapping.tcp, mapping.udp, mapping.localUdp].every(
      (p) => Number.isInteger(p) && p > 0 && p <= 65535,
    )
  )
    throw Error("请输入隧道的公网 TCP 和 UDP 端口（1–65535）");
  const link = makeAddressLink(socket.hostRoom, address, mapping.tcp, room.pin);
  if (room.tunnel) {
    if (
      room.tunnel.address !== address ||
      room.tunnel.publicPort !== mapping.udp ||
      room.tunnel.localPort !== mapping.localUdp
    )
      throw Error("隧道已启用，更换节点或 UDP 端口前请重新开播");
    return link;
  }
  if (room.openingTunnel || room.directViewers?.size)
    throw Error("请在观众入房前启用隧道，再复制链接");
  room.openingTunnel = true;
  try {
    const tunnel = await openTunnelMedia(
      address,
      mapping.udp,
      mapping.localUdp,
    );
    if (local !== room || room.directViewers?.size) {
      tunnel.close();
      throw Error("房间状态已变化，请在观众入房前启用隧道");
    }
    room.tunnel = tunnel;
    if (
      mapping.localUdp >= mediaPorts.min &&
      mapping.localUdp <= mediaPorts.max
    ) {
      const lower = mapping.localUdp - mediaPorts.min;
      const upper = mediaPorts.max - mapping.localUdp;
      win.webContents.setWebRTCUDPPortRange(
        lower > upper
          ? { min: mediaPorts.min, max: mapping.localUdp - 1 }
          : { min: mapping.localUdp + 1, max: mediaPorts.max },
      );
    }
    return link;
  } catch (e) {
    if (e.code === "EADDRINUSE")
      throw Error(
        "本地 UDP " +
          mapping.localUdp +
          " 已被占用，请先关闭占用端口的直播或观众连接",
      );
    throw e;
  } finally {
    room.openingTunnel = false;
  }
});
ipc("signal", async (m) => {
  if (!valid(m) || socket?.readyState !== WebSocket.OPEN)
    throw Error("信令未连接");
  const current = socket;
  if (local?.discovery && m.t === "create")
    m = { ...m, room: await availableCode(m.room) };
  if (current !== socket || current.readyState !== WebSocket.OPEN)
    throw Error("信令连接已更改");
  const messages =
    local?.tunnel && local.directViewers?.has(m.to)
      ? local.tunnel.decorate(m)
      : [m];
  for (const message of messages) current.send(JSON.stringify(message));
});
ipc("disconnect", stopRoom);
// Each accepted invitation gets a separate viewer socket to this host's room.
// The renderer cannot choose its endpoint or use it as a host or resume socket.
const directGuests = new Map();
function closeGuest(id) {
  const guest = directGuests.get(id);
  if (!guest) return;
  directGuests.delete(id);
  if (guest.readyState === WebSocket.OPEN) {
    guest.send(JSON.stringify({ t: "leave" }));
    guest.close();
  } else if (guest.readyState === WebSocket.CONNECTING) guest.terminate();
}
ipc("direct-guest", async (id, action, value) => {
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
    throw Error("无效的直连邀请");
  if (action === "close") return closeGuest(id);
  if (!local || !socket?.hostRoom) throw Error("请先在本机创建房间");
  if (action === "open") {
    if (value !== undefined && typeof value !== "boolean")
      throw Error("无效的中继许可");
    if (directGuests.has(id) || directGuests.size >= 6)
      throw Error("直连邀请已使用或观众已满");
    const guest = new WebSocket(local.url, {
      ...pinnedOptions(local.url, local.pin),
      origin,
      handshakeTimeout: 5000,
      maxPayload: 81920,
      perMessageDeflate: false,
    });
    directGuests.set(id, guest);
    guest.relayAllowed = value === true && socket.hostRelay === true;
    guest.on("message", (bytes) => {
      if (directGuests.get(id) === guest)
        send("direct-in", { id, message: JSON.parse(bytes.toString()) });
    });
    guest.on("error", () => {});
    guest.once("close", () => {
      if (directGuests.get(id) !== guest) return;
      directGuests.delete(id);
      send("direct-in", { id, message: null });
    });
    await new Promise((ok, bad) => {
      guest.once("open", ok);
      guest.once("error", () => bad(Error("本机房间连接失败")));
      guest.once("close", () => bad(Error("本机房间已关闭")));
    });
    return;
  }
  const guest = directGuests.get(id);
  if (
    action !== "send" ||
    guest?.readyState !== WebSocket.OPEN ||
    !valid(value) ||
    !["join", "leave", "quality", "restart", "sdp", "ice"].includes(value.t)
  )
    throw Error("直连房间消息无效");
  if (value.t === "join") {
    if (guest.joinStarted || value.room !== socket.hostRoom)
      throw Error("邀请已使用或不属于当前房间");
    guest.joinStarted = true;
    guest.relayAllowed = guest.relayAllowed && value.relay === true;
  }
  const candidate =
    value.t === "ice"
      ? value.ice.candidate
      : value.t === "sdp"
        ? value.desc.sdp
        : "";
  if (
    !guest.relayAllowed &&
    /^(?:a=)?candidate:.* typ relay\b/im.test(candidate)
  )
    throw Error("直连邀请不接受中继候选地址");
  guest.send(
    JSON.stringify(
      value.t === "join" ? { ...value, relay: guest.relayAllowed } : value,
    ),
  );
});
ipc("sources", async () => {
  const [list, physical] = await Promise.all([
    desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 240, height: 144 },
    }),
    execAsync(helper(), ["monitors"], { windowsHide: true, timeout: 3000 }),
  ]);
  const monitors = physical.stdout
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split(" ").map(Number));
  const ds = screen.getAllDisplays();
  authorized = new Set(list.map((s) => s.id));
  return list.map((s) => {
    const d = ds.find((d) => String(d.id) === s.display_id);
    const point =
      d &&
      screen.dipToScreenPoint({
        x: d.bounds.x + Math.floor(d.size.width / 2),
        y: d.bounds.y + Math.floor(d.size.height / 2),
      });
    const native =
      point &&
      monitors.find(
        ([x, y, right, bottom]) =>
          point.x >= x && point.x < right && point.y >= y && point.y < bottom,
      );
    return {
      id: s.id,
      name: s.name,
      kind: s.id.startsWith("screen:") ? "screen" : "window",
      thumbnail: s.thumbnail.toDataURL(),
      display: native
        ? {
            w: native[2] - native[0],
            h: native[3] - native[1],
            scale: d.scaleFactor,
          }
        : null,
    };
  });
});
const videos = new Map();
ipc("wgc-start", async (id) => {
  if (!authorized.has(id) || videos.size >= 2) throw Error("采集源不可用");
  const sources = await desktopCapturer.getSources({
    types: [id.startsWith("screen:") ? "screen" : "window"],
    thumbnailSize: { width: 0, height: 0 },
  });
  const src = sources.find((s) => s.id === id);
  if (!src) throw Error("来源已关闭");
  let args;
  if (id.startsWith("window:")) args = ["window", id.split(":")[1]];
  else {
    const d = screen
      .getAllDisplays()
      .find((d) => String(d.id) === src.display_id);
    if (!d) throw Error("找不到显示器");
    const pt = screen.dipToScreenPoint({
      x: d.bounds.x + Math.floor(d.size.width / 2),
      y: d.bounds.y + Math.floor(d.size.height / 2),
    });
    args = ["screen", String(pt.x), String(pt.y)];
  }
  const key = require("crypto").randomUUID(),
    v = await require("./native-video.cjs").startVideo(
      path.join(path.dirname(helper()), "lianbo-video.exe"),
      args,
    );
  videos.set(key, v);
  return { key, width: v.width, height: v.height };
});
ipc("wgc-frame", (key) => {
  const v = videos.get(key);
  if (!v) throw Error("采集已结束");
  return v.read();
});
ipc("wgc-stop", (key) => {
  videos.get(key)?.stop();
  videos.delete(key);
});
ipc("select-source", (id) => {
  if (!authorized.has(id)) throw Error("采集源已失效");
  openedSource = id;
});
function stopWatch() {
  const w = activeWatch;
  activeWatch = null;
  if (w) w.kill();
}
ipc("watch-source", (id) => {
  stopWatch();
  if (!id || !authorized.has(id) || !id.startsWith("window:")) return;
  const w = spawn(helper(), ["window", id.split(":")[1]], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  activeWatch = w;
  let state = "";
  w.stdout.on("data", (part) => (state += part));
  w.on("error", () => {
    if (activeWatch === w)
      send("source-lost", { id, message: "无法检查窗口状态" });
  });
  w.once("close", () => {
    if (activeWatch !== w) return;
    activeWatch = null;
    send("source-lost", {
      id,
      message:
        state.trim() === "closed"
          ? "窗口已关闭"
          : state.trim() === "minimized"
            ? "窗口已最小化"
            : "窗口监视已中断",
    });
  });
});
ipc("audio-list", async () => {
  const { stdout } = await execAsync(helper(), ["list"], {
    windowsHide: true,
    timeout: 5000,
    encoding: "utf8",
  });
  const rows = stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const [kind, id, name] = line.split("\t");
      return { kind, id, name };
    });
  const processSupported = Number(os.release().split(".")[2]) >= 20348;
  audioChoices = new Set(
    rows
      .filter((r) => processSupported || r.kind !== "process")
      .map((r) => r.kind + ":" + r.id),
  );
  return { rows, processSupported };
});
ipc("audio-start", async (mode, id) => {
  if (!(mode === "default" || audioChoices.has(mode + ":" + id)))
    throw Error("音频源无效");
  stopAudio();
  const p = spawn(helper(), [mode, String(id)], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeAudio = p;
  await new Promise((ok, bad) => {
    let ready = false;
    const timer = setTimeout(() => {
      p.kill();
      bad(Error("音频启动超时"));
    }, 8500);
    p.stderr.on("data", (data) => {
      if (data.toString().includes("READY")) {
        ready = true;
        clearTimeout(timer);
        ok();
      }
    });
    p.stdout.on("data", (b) => {
      if (activeAudio === p) send("pcm", b);
    });
    p.on("error", () => {
      clearTimeout(timer);
      bad(Error("音频助手无法启动"));
    });
    p.once("close", () => {
      clearTimeout(timer);
      if (activeAudio === p) {
        activeAudio = null;
        if (ready) send("audio-lost", "音频设备或进程已停止，请重新选择音频源");
      }
      if (!ready) bad(Error("WASAPI 无法打开所选设备或进程"));
    });
  });
});
ipc("audio-stop", stopAudio);
ipc("pin", (v) => win.setAlwaysOnTop(v === true));
ipc("copy", (v) => {
  if (typeof v !== "string" || v.length > 32768) throw Error("复制内容过长");
  clipboard.writeText(v);
});
ipc("engine", async (mode) => {
  if (mode !== undefined) {
    if (!["auto", "software"].includes(mode)) throw Error("编码模式无效");
    const value = mode === "software";
    await fs.mkdir(path.dirname(codecPrefs), { recursive: true });
    await fs.writeFile(codecPrefs, JSON.stringify({ software: value }));
    softwareNext = value;
  }
  return {
    next: softwareNext ? "software" : "auto",
    active: softwareActive ? "software" : "auto",
    status: app.getGPUFeatureStatus().video_encode,
  };
});
let gpuReadAt = 0,
  gpuLoad = {},
  gpuPending;
ipc("performance", async () => {
  const metrics = app.getAppMetrics();
  if (Date.now() - gpuReadAt > 5000 && !gpuPending) {
    gpuReadAt = Date.now();
    gpuPending = execAsync(
      helper(),
      ["gpu", ...metrics.map((m) => String(m.pid))],
      { windowsHide: true, timeout: 3000 },
    )
      .then(({ stdout }) => {
        const [encode, decode] = stdout.trim().split(/\s+/).map(Number);
        gpuLoad = {
          gpuEncode: encode >= 0 ? encode : undefined,
          gpuDecode: decode >= 0 ? decode : undefined,
        };
      })
      .catch(() => {
        gpuLoad = {};
      })
      .finally(() => {
        gpuPending = null;
      });
  }
  return {
    cpu: metrics.reduce((n, p) => n + p.cpu.percentCPUUsage, 0),
    gpu: app.getGPUFeatureStatus().video_encode,
    ...gpuLoad,
  };
});
ipc("export", async (rows) => {
  if (!Array.isArray(rows) || rows.length > 600) throw Error("诊断数据无效");
  const safe = rows.map((r) =>
    Object.fromEntries(
      Object.entries(r).filter(
        ([k, v]) =>
          ([
            "sample",
            "width",
            "height",
            "fps",
            "kbps",
            "rtt",
            "loss",
            "jitter",
            "bandwidth",
            "cpu",
            "audioKbps",
            "iceRequests",
            "iceResponses",
            "gpuEncode",
            "gpuDecode",
          ].includes(k) &&
            typeof v === "number" &&
            isFinite(v)) ||
          (k === "route" &&
            [
              "局域网直连",
              "公网 P2P 直连",
              "TURN 中继",
              "UDP 隧道",
              "直连（地址不可见）",
              "等待连接",
              "正在协商",
              "媒体连接失败",
              "探测暂无响应",
            ].includes(v)) ||
          (["localType", "remoteType"].includes(k) &&
            ["host", "srflx", "prflx", "relay"].includes(v)) ||
          (k === "codec" &&
            ["video/H264", "video/VP8", "video/VP9", "video/AV1"].includes(v)),
      ),
    ),
  );
  const f = await dialog.showSaveDialog(win, {
    defaultPath: "联播-诊断.json",
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (!f.canceled)
    await fs.writeFile(f.filePath, JSON.stringify(safe, null, 2), "utf8");
  return !f.canceled;
});
app.whenReady().then(() => {
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
  };
  protocol.handle("app", async (req) => {
    const u = new URL(req.url);
    if (u.hostname !== "studio" || req.method !== "GET")
      return new Response(null, { status: 403 });
    const file = path.resolve(
      dist,
      "." + decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname),
    );
    if (!file.startsWith(dist + path.sep))
      return new Response(null, { status: 403 });
    try {
      return new Response(await fs.readFile(file), {
        headers: {
          "Content-Type":
            mime[path.extname(file)] || "application/octet-stream",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://ntfy.sh; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  const trusted = (w) => w === win?.webContents;
  session.defaultSession.setPermissionRequestHandler((w, p, reply) =>
    reply(
      trusted(w) &&
        ["display-capture", "speaker-selection", "fullscreen"].includes(p),
    ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (w, p) =>
      trusted(w) &&
      ["display-capture", "speaker-selection", "fullscreen"].includes(p),
  );
  session.defaultSession.setDisplayMediaRequestHandler(async (req, reply) => {
    const id = openedSource;
    openedSource = null;
    if (
      !id ||
      req.frame !== win?.webContents.mainFrame ||
      !req.videoRequested
    ) {
      reply({});
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({
        types: [id.startsWith("window:") ? "window" : "screen"],
        thumbnailSize: { width: 0, height: 0 },
      });
      const source = sources.find((s) => s.id === id);
      reply(source ? { video: source } : {});
    } catch {
      reply({});
    }
  });
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 830,
    minHeight: 620,
    backgroundColor: "#101821",
    autoHideMenuBar: true,
    title: "联播 Studio",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("render-process-gone", () => void cleanup());
  let closingWindow = false;
  win.on("close", (e) => {
    if (closingWindow) return;
    e.preventDefault();
    closingWindow = true;
    win.hide();
    void cleanup().finally(() => {
      if (win && !win.isDestroyed()) win.destroy();
    });
  });
  win.on("closed", () => {
    win = null;
    void cleanup();
  });
  win.webContents.setWebRTCUDPPortRange(mediaPorts);
  win.loadURL(origin + "/");
});
app.on("window-all-closed", () => app.quit());
