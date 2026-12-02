const dgram = require("node:dgram"),
  os = require("node:os"),
  tls = require("node:tls");
const { X509Certificate, randomUUID, randomInt } = require("node:crypto");
const { startServer } = require("../signaling/server.cjs");
const { roomPort } = require("./address-link.cjs");
const GROUP = "239.255.73.24",
  PORT = 43917;
const addresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a?.family === "IPv4")
    .map((a) => a.address);
const bind = (s, port) =>
  new Promise((ok, bad) => {
    s.once("error", bad);
    s.bind(port, () => {
      s.removeListener("error", bad);
      ok();
    });
  });
async function hostLan() {
  const { generate } = require("selfsigned");
  const cert = await generate([{ name: "commonName", value: "Lianbo LAN" }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
  });
  const pin = new X509Certificate(cert.cert).fingerprint256;
  const listen = async (host) => {
    const open = (port) =>
      startServer({ port, host, tls: { key: cert.private, cert: cert.cert } });
    try {
      return await open(roomPort);
    } catch (e) {
      if (e.code !== "EADDRINUSE") throw e;
      return open(0);
    }
  };
  let server;
  try {
    server = await listen("::");
  } catch (e) {
    if (!["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"].includes(e.code))
      throw e;
    server = await listen("0.0.0.0");
  }
  const udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
  let discovery = true;
  try {
    await bind(udp, PORT);
    udp.on("error", () => {});
    let joined = 0;
    for (const ip of addresses()) {
      try {
        udp.addMembership(GROUP, ip);
        joined++;
      } catch {}
    }
    if (!joined) throw Error("局域网组播不可用");
    udp.on("message", (buf, r) => {
      if (buf.length > 150) return;
      const [magic, nonce, room] = buf.toString().split(" ");
      if (
        magic === "LIANBO/1" &&
        /^[\da-f-]{36}$/.test(nonce) &&
        server.hasRoom(room)
      )
        udp.send(
          Buffer.from([magic, nonce, server.port, pin].join(" ")),
          r.port,
          r.address,
          () => {},
        );
    });
  } catch {
    discovery = false;
    try {
      udp.close();
    } catch {}
  }
  return {
    url: "wss://127.0.0.1:" + server.port + "/signal",
    port: server.port,
    pin,
    discovery,
    close: async () => {
      if (discovery) udp.close();
      await server.close("房主结束了直播");
    },
  };
}
async function discover(room, timeoutMs = 3500) {
  const udp = dgram.createSocket("udp4"),
    nonce = randomUUID();
  await bind(udp, 0);
  return new Promise((ok, bad) => {
    const query = Buffer.from("LIANBO/1 " + nonce + " " + room.toUpperCase());
    function scan() {
      for (const ip of addresses()) {
        try {
          udp.setMulticastInterface(ip);
          udp.setMulticastTTL(1);
          udp.send(query, PORT, GROUP, () => {});
        } catch {}
      }
      udp.send(query, PORT, "127.0.0.1", () => {});
    }
    let found, confirm;
    const retry = setInterval(scan, 350),
      timeout = setTimeout(
        () =>
          finish(
            Object.assign(
              Error("未发现本地房间。请检查房间号、同一局域网和防火墙设置。"),
              { code: "ROOM_NOT_FOUND" },
            ),
          ),
        timeoutMs,
      );
    let settled = false;
    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearInterval(retry);
      clearTimeout(timeout);
      clearTimeout(confirm);
      udp.close();
      if (err) bad(err);
      else ok(value);
    }
    udp.on("error", finish);
    udp.on("message", (buf, r) => {
      const [magic, n, port, pin] = buf.toString().split(" ");
      if (
        magic !== "LIANBO/1" ||
        n !== nonce ||
        !Number.isInteger(+port) ||
        +port < 1 ||
        +port > 65535 ||
        !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(pin)
      )
        return;
      if (found && found.pin !== pin) {
        finish(Error("局域网中出现同名房间，请房主更换房间号"));
        return;
      }
      if (!found) {
        found = { url: "wss://" + r.address + ":" + port + "/signal", pin };
        clearTimeout(timeout);
        confirm = setTimeout(() => finish(null, found), 180);
      }
    });
    scan();
  });
}
async function availableCode(requested) {
  for (let i = 0; i < 4; i++) {
    const code =
      requested.toUpperCase() || String(randomInt(10000000, 100000000));
    try {
      await discover(code, 800);
    } catch (e) {
      if (e.code === "ROOM_NOT_FOUND") return code;
      throw e;
    }
    if (requested) throw Error("局域网房间号已被占用");
  }
  throw Error("暂时无法分配局域网房间号，请重试");
}
function pinnedOptions(url, pin) {
  if (!pin) return {};
  const u = new URL(url);
  return {
    createConnection: (_opts, callback) => {
      const sock = tls.connect({
        host: u.hostname.replace(/^\[|\]$/g, ""),
        port: Number(u.port),
        rejectUnauthorized: false,
      });
      const fail = (e) => callback(e);
      sock.once("error", fail);
      sock.once("secureConnect", () => {
        sock.removeListener("error", fail);
        if (sock.getPeerCertificate().fingerprint256 !== pin) {
          sock.destroy();
          callback(Error("房间证书指纹不匹配"));
          return;
        }
        callback(null, sock);
      });
    },
  };
}
module.exports = { hostLan, discover, availableCode, pinnedOptions };
