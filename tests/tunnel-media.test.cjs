const { test } = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const { once } = require("node:events");
const { randomBytes, createHmac } = require("node:crypto");
const { openTunnelMedia } = require("../apps/desktop/tunnel-media.cjs");
const { mediaPorts } = require("../apps/desktop/address-link.cjs");

function check(fragment, password) {
  const user = Buffer.from(fragment + ":viewer");
  const attr = Buffer.alloc(4 + Math.ceil(user.length / 4) * 4);
  attr.writeUInt16BE(6);
  attr.writeUInt16BE(user.length, 2);
  user.copy(attr, 4);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(1);
  header.writeUInt16BE(attr.length + 24, 2);
  header.writeUInt32BE(0x2112a442, 4);
  randomBytes(12).copy(header, 8);
  const mac = createHmac("sha1", password).update(header).update(attr).digest();
  return Buffer.concat([header, attr, Buffer.from([0, 8, 0, 20]), mac]);
}
async function socket(port) {
  const sock = dgram.createSocket("udp4");
  const ready = once(sock, "listening");
  sock.bind(port, "127.0.0.1");
  try {
    await ready;
  } catch (e) {
    sock.close();
    throw e;
  }
  return sock;
}
test(
  "one FRP mapping keeps admitted viewers separate across ICE restarts and removal",
  { timeout: 8000 },
  async (t) => {
    const proxy = await socket(0);
    const ingress = proxy.address().port;
    await new Promise((done) => proxy.close(done));
    const tunnel = await openTunnelMedia("192.0.2.9", 55321, ingress);
    t.after(() => tunnel.close());
    const clients = [],
      targets = [],
      delivered = [0, 0];
    for (
      let p = mediaPorts.max;
      targets.length < 2 && p >= mediaPorts.min;
      p--
    ) {
      const target = await socket(p).catch((e) => {
        if (e.code !== "EADDRINUSE") throw e;
      });
      if (target) {
        targets.push(target);
        t.after(() => target.close());
      }
    }
    assert.equal(targets.length, 2);
    function register(i, generation) {
      const fragment = "host" + i + generation,
        password = "password-" + fragment;
      const target = targets[i].address().port;
      const to = String(i);
      const ice = {
        t: "ice",
        to,
        ice: {
          usernameFragment: fragment,
          candidate: "candidate:1 1 udp 1234 127.0.0.1 " + target + " typ host",
        },
      };
      assert.equal(tunnel.decorate(ice).length, 1);
      const messages = tunnel.decorate({
        t: "sdp",
        to,
        desc: {
          type: "offer",
          sdp:
            "v=0\r\na=ice-ufrag:" +
            fragment +
            "\r\na=ice-pwd:" +
            password +
            "\r\n",
        },
      });
      assert.match(messages[1].ice.candidate, /192\.0\.2\.9 55321 typ host/);
      return check(fragment, password);
    }
    async function roundTrip(i, packet) {
      const response = once(clients[i], "message", {
        signal: AbortSignal.timeout(1800),
      });
      clients[i].send(packet, ingress, "127.0.0.1");
      return (await response)[0];
    }
    for (const [i, target] of targets.entries()) {
      clients.push(await socket(0));
      t.after(() => clients[i].close());
      target.on("message", (packet, source) => {
        delivered[i]++;
        let reply = Buffer.from("viewer-" + i);
        if (packet.length >= 20 && packet.readUInt16BE(0) === 1) {
          reply = Buffer.from(packet.subarray(0, 20));
          reply.writeUInt16BE(0x0101);
          reply.writeUInt16BE(0, 2);
        }
        target.send(reply, source.port, source.address);
      });
      const request = register(i, "a");
      assert.equal((await roundTrip(i, request)).readUInt16BE(0), 0x0101);
    }
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await roundTrip(i, Buffer.from("media"))).toString(),
        "viewer-" + i,
      );
    const next = register(0, "b");
    const before = delivered[0];
    clients[0].send(check("host0b", "wrong"), ingress, "127.0.0.1");
    clients[0].send(check("host0a", "password-host0a"), ingress, "127.0.0.1");
    assert.equal((await roundTrip(0, next)).readUInt16BE(0), 0x0101);
    assert.equal(delivered[0], before + 1);
    tunnel.retain(new Set(["1"]));
    clients[0].send(next, ingress, "127.0.0.1");
    assert.equal(
      (await roundTrip(1, Buffer.from("more"))).toString(),
      "viewer-1",
    );
    await new Promise((done) => setTimeout(done, 40));
    assert.equal(delivered[0], before + 1);
  },
);
