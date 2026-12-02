"use strict";
const http = require("node:http");
const crypto = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");
const { valid } = require("../../packages/protocol/wire.cjs");

function startServer({
  port = 8787,
  host = "127.0.0.1",
  graceMs = 90000,
  tls,
  trustProxy = false,
} = {}) {
  const rooms = new Map(),
    tokens = new Map(),
    rates = new Map();
  const secret = crypto.randomBytes(32);
  const serve = (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    } else {
      res.writeHead(404);
      res.end();
    }
  };
  const server = tls
    ? require("node:https").createServer(tls, serve)
    : http.createServer(serve);
  const clientAddress = (req) =>
    trustProxy && require("node:net").isIP(req.headers["x-lianbo-client"])
      ? req.headers["x-lianbo-client"]
      : req.socket.remoteAddress;
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 80 * 1024,
    perMessageDeflate: false,
  });
  function allow(key, max, ms) {
    const now = Date.now();
    let slot = rates.get(key);
    if (!slot || slot.until <= now) {
      slot = { n: 0, until: now + ms };
      rates.set(key, slot);
    }
    return ++slot.n <= max;
  }
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/signal" ||
      ws.clients.size >= 600 ||
      !allow("open:" + clientAddress(req), 100, 60000) ||
      (req.headers.origin && req.headers.origin !== "app://studio")
    ) {
      socket.destroy();
      return;
    }
    ws.handleUpgrade(req, socket, head, (s) => ws.emit("connection", s, req));
  });
  const digest = (room, pw) =>
    crypto
      .createHmac("sha256", secret)
      .update(room + "\0" + pw)
      .digest();
  function send(sock, msg) {
    if (sock?.readyState === WebSocket.OPEN) {
      if (sock.bufferedAmount > 262144) sock.terminate();
      else sock.send(JSON.stringify(msg));
    }
  }
  function roster(r) {
    return {
      t: "state",
      room: r.code,
      host: r.host,
      limit: r.limit,
      locked: r.locked,
      members: [...r.members.values()].map((p) => ({
        id: p.id,
        name: p.name,
        online: !!p.sock,
        relay: p.relay,
        ...(p.addressOnly ? { addressOnly: true } : {}),
        quality: p.quality,
      })),
    };
  }
  function broadcast(r) {
    const m = roster(r);
    for (const p of r.members.values()) send(p.sock, m);
  }
  function forget(p) {
    clearTimeout(p.expiry);
    tokens.delete(p.token);
    p.room.members.delete(p.id);
    if (p.sock) {
      p.sock.member = null;
      p.sock = null;
    }
  }
  function remove(p, reason) {
    const r = p.room;
    if (p.id === r.host) {
      for (const other of [...r.members.values()]) {
        send(other.sock, { t: "ended", reason });
        forget(other);
      }
      rooms.delete(r.code);
    } else {
      send(p.sock, { t: "ended", reason });
      forget(p);
      broadcast(r);
    }
  }
  function attach(s, p) {
    clearTimeout(p.expiry);
    if (p.sock && p.sock !== s) {
      p.sock.member = null;
      p.sock.close(1000);
    }
    p.sock = s;
    s.member = p;
    send(s, {
      t: "welcome",
      id: p.id,
      token: p.token,
      ...{ state: roster(p.room) },
    });
    broadcast(p.room);
  }
  function join(s, r, m) {
    const p = {
      id: crypto.randomUUID(),
      room: r,
      name: m.name.trim(),
      relay: m.addressOnly !== true && m.relay,
      addressOnly: m.addressOnly === true,
      quality: "自动",
      token: crypto.randomBytes(32).toString("base64url"),
    };
    if (!r.host) r.host = p.id;
    r.members.set(p.id, p);
    tokens.set(p.token, p);
    attach(s, p);
  }
  ws.on("connection", (s, req) => {
    const ip = clientAddress(req);
    s.alive = true;
    s.on("error", () => {});
    s.on("pong", () => {
      s.alive = true;
    });
    const error = (message) => send(s, { t: "error", message });
    s.on("message", (bytes, binary) => {
      if (binary || !allow("msg:" + ip, 1800, 10000)) {
        s.close(1008);
        return;
      }
      let m;
      try {
        m = JSON.parse(bytes.toString());
      } catch {
        s.close(1007);
        return;
      }
      if (!valid(m)) {
        error("无效的信令消息");
        return;
      }
      const p = s.member;
      if (!p) {
        if (!allow("entry:" + ip, 60, 60000)) {
          error("请求过于频繁，请稍后重试");
          return;
        }
        if (m.t === "resume") {
          const prev = tokens.get(m.token);
          if (prev) attach(s, prev);
          else send(s, { t: "ended", reason: "恢复期限已过或信令服务已重启" });
          return;
        }
        if (m.t === "create") {
          let code = m.room.toUpperCase();
          if (code && rooms.has(code)) {
            error("房间号已被占用");
            return;
          }
          if (rooms.size >= 250) {
            error("服务器房间已满");
            return;
          }
          while (!code || rooms.has(code))
            code = String(crypto.randomInt(10000000, 100000000));
          const r = {
            code,
            limit: m.limit,
            locked: false,
            password: digest(code, m.password),
            members: new Map(),
          };
          rooms.set(code, r);
          join(s, r, m);
          return;
        }
        if (m.t === "join") {
          const r = rooms.get(m.room.toUpperCase());
          if (!allow("join:" + ip, 24, 60000)) {
            error("加入尝试过多，请稍后重试");
            return;
          }
          if (
            !r ||
            !crypto.timingSafeEqual(r.password, digest(r.code, m.password))
          ) {
            error("房间号或密码错误");
            return;
          }
          if (r.locked || !r.members.get(r.host)?.sock) {
            error("房间目前不接受加入");
            return;
          }
          if (r.members.size - 1 >= r.limit) {
            error("房间人数已满");
            return;
          }
          join(s, r, m);
          return;
        }
        error("请先加入房间");
        return;
      }
      const r = p.room,
        isHost = p.id === r.host;
      switch (m.t) {
        case "leave":
          remove(p, isHost ? "房主结束了直播" : "已离开房间");
          break;
        case "settings":
          if (!isHost) {
            error("需要房主权限");
            break;
          }
          if (m.limit < r.members.size - 1) {
            error("请先移出超出上限的观众");
            break;
          }
          r.limit = m.limit;
          r.locked = m.locked;
          broadcast(r);
          break;
        case "kick": {
          if (!isHost || m.to === r.host) {
            error("需要房主权限");
            break;
          }
          const other = r.members.get(m.to);
          if (other) remove(other, "房主已将你移出房间");
          break;
        }
        case "quality":
          if (!isHost) {
            p.quality = m.value;
            broadcast(r);
          }
          break;
        case "restart":
          if (!isHost)
            send(r.members.get(r.host).sock, { t: "restart", from: p.id });
          break;
        case "sdp":
        case "ice": {
          const other = r.members.get(m.to);
          if (!other || other === p || (!isHost && other.id !== r.host)) {
            error("无效的协商对象");
            break;
          }
          if (m.t === "sdp" && m.desc.type !== (isHost ? "offer" : "answer")) {
            error("协商方向错误");
            break;
          }
          send(
            other.sock,
            m.t === "ice"
              ? { t: "ice", from: p.id, ice: m.ice }
              : { t: "sdp", from: p.id, desc: m.desc },
          );
          break;
        }
        default:
          error("当前状态不支持此操作");
      }
    });
    s.on("close", () => {
      const p = s.member;
      if (!p || p.sock !== s) return;
      p.sock = null;
      p.expiry = setTimeout(() => remove(p, "信令恢复超时"), graceMs);
      broadcast(p.room);
    });
  });
  const sweep = setInterval(() => {
    for (const [k, v] of rates) if (v.until < Date.now()) rates.delete(k);
    for (const s of ws.clients) {
      if (!s.alive) s.terminate();
      else {
        s.alive = false;
        s.ping();
      }
    }
  }, 15000);
  sweep.unref();
  return new Promise((resolve, reject) => {
    server.once("error", (e) => {
      clearInterval(sweep);
      reject(e);
    });
    server.listen(port, host, () =>
      resolve({
        port: server.address().port,
        hasRoom: (code) => rooms.has(code),
        close: async (reason) => {
          clearInterval(sweep);
          if (reason)
            for (const r of [...rooms.values()]) {
              const owner = r.members.get(r.host);
              if (owner) remove(owner, reason);
            }
          for (const p of [...tokens.values()]) forget(p);
          // WebSocket close frames follow queued room-end notifications.
          const flushed = new Promise((done) => ws.close(done));
          const stopped = new Promise((done) => server.close(done));
          for (const s of ws.clients) s.close(1001);
          const deadline = setTimeout(() => {
            for (const s of ws.clients) s.terminate();
          }, 1500);
          try {
            await Promise.all([flushed, stopped]);
          } finally {
            clearTimeout(deadline);
          }
        },
      }),
    );
  });
}
module.exports = { startServer };
