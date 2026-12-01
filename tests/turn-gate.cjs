// Test-only loopback packet loss. The independent TURN server still performs
// all authentication, allocation and relaying. No packets leave this machine.
const dgram = require("node:dgram");
async function createTurnGate(upstreamUrl) {
  const match = /^turn:127\.0\.0\.1:(\d+)(?:\?transport=udp)?$/.exec(
    upstreamUrl || "",
  );
  if (!match)
    throw Error("LIANBO_IMPAIR requires an isolated TURN server on 127.0.0.1");
  const server = dgram.createSocket("udp4"),
    links = new Map();
  await new Promise((ok, bad) => {
    server.once("error", bad);
    server.bind(0, "127.0.0.1", ok);
  });
  const gate = {
    url: "turn:127.0.0.1:" + server.address().port + "?transport=udp",
    blocked: false,
    drops: 0,
    close() {
      for (const l of links.values()) l.close();
      server.close();
    },
  };
  server.on("message", (packet, client) => {
    if (gate.blocked) {
      gate.drops++;
      return;
    }
    let link = links.get(client.port);
    if (!link) {
      link = dgram.createSocket("udp4");
      links.set(client.port, link);
      link.on("error", () => {});
      link.on("message", (reply) => {
        if (gate.blocked) gate.drops++;
        else server.send(reply, client.port, "127.0.0.1", () => {});
      });
    }
    link.send(packet, +match[1], "127.0.0.1", () => {});
  });
  return gate;
}
module.exports = { createTurnGate };
