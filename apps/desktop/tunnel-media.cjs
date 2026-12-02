"use strict";
const dgram = require("node:dgram");
const { createHmac, timingSafeEqual } = require("node:crypto");
const { listAddresses, mediaPorts } = require("./address-link.cjs");

// The FRP client delivers all viewers to one loopback port. The first ICE
// binding request identifies the viewer's PeerConnection. Keep each DTLS/SRTP
// flow on its own local socket so replies return to the same FRP endpoint.
function authenticatedPeer(packet, peers) {
  if (
    packet.length < 20 ||
    packet.readUInt16BE(0) !== 1 ||
    packet.readUInt32BE(4) !== 0x2112a442 ||
    packet.readUInt16BE(2) !== packet.length - 20
  )
    return;
  let peer;
  for (let pos = 20; pos + 4 <= packet.length;) {
    const type = packet.readUInt16BE(pos),
      size = packet.readUInt16BE(pos + 2);
    const end = pos + 4 + size;
    if (end > packet.length) return;
    if (type === 6) {
      const fragment = packet.toString("ascii", pos + 4, end).split(":")[0];
      peer = [...peers.values()].find((p) => p.fragment === fragment);
    }
    if (type === 8 && size === 20 && peer) {
      const header = Buffer.from(packet.subarray(0, 20));
      header.writeUInt16BE(end - 20, 2);
      const mac = createHmac("sha1", peer.password)
        .update(header)
        .update(packet.subarray(20, pos))
        .digest();
      return timingSafeEqual(mac, packet.subarray(pos + 4, end))
        ? peer
        : undefined;
    }
    pos += 4 + Math.ceil(size / 4) * 4;
  }
}

async function openTunnelMedia(address, publicPort, localPort) {
  const ingress = dgram.createSocket("udp4"),
    peers = new Map(),
    routes = new Map(),
    early = new Map();
  const locals = new Set([
    "127.0.0.1",
    ...listAddresses()
      .map((x) => x.address)
      .filter((ip) => !ip.includes(":")),
  ]);
  await new Promise((resolve, reject) => {
    ingress.once("error", reject);
    ingress.bind(localPort, "127.0.0.1", () => {
      ingress.removeListener("error", reject);
      resolve();
    });
  });
  function remove(id) {
    const peer = peers.get(id);
    if (!peer) return;
    for (const [port, route] of routes) {
      if (route.peer !== peer) continue;
      routes.delete(port);
      route.socket.close();
    }
    peers.delete(id);
  }
  function close() {
    for (const id of peers.keys()) remove(id);
    try {
      ingress.close();
    } catch {}
  }
  ingress.on("error", close);
  ingress.on("message", (packet, from) => {
    if (from.address !== "127.0.0.1") return;
    let route = routes.get(from.port);
    const binding =
      packet.length >= 20 &&
      packet.readUInt16BE(0) === 1 &&
      packet.readUInt32BE(4) === 0x2112a442;
    const verified = binding && authenticatedPeer(packet, peers);
    if (binding && !verified) return;
    if (route && verified && verified !== route.peer) {
      routes.delete(from.port);
      route.socket.close();
      route = null;
    }
    if (!route) {
      const peer = verified;
      if (!peer || !peer.targets.size) return;
      // Bound the state of an admitted viewer even if its source ports change.
      const existing = [...routes.entries()].filter(([, r]) => r.peer === peer);
      if (existing.length >= 4) {
        routes.delete(existing[0][0]);
        existing[0][1].socket.close();
      }
      const socket = dgram.createSocket("udp4");
      route = { peer, socket, target: null };
      routes.set(from.port, route);
      socket.on("error", () => {
        if (routes.get(from.port) === route) routes.delete(from.port);
        socket.close();
      });
      socket.on("message", (response, source) => {
        if (
          !peer.targets.has(source.address + ":" + source.port) ||
          routes.get(from.port) !== route
        )
          return;
        if (!route.target) {
          // Only a STUN Binding Success can select the local ICE socket.
          if (
            response.length < 20 ||
            response.readUInt16BE(0) !== 0x0101 ||
            response.readUInt32BE(4) !== 0x2112a442
          )
            return;
          route.target = source;
        }
        if (
          source.address === route.target.address &&
          source.port === route.target.port
        )
          ingress.send(response, from.port, from.address, () => {});
      });
    }
    if (route.target)
      route.socket.send(
        packet,
        route.target.port,
        route.target.address,
        () => {},
      );
    else {
      if (!verified) return;
      for (const target of route.peer.targets.values())
        route.socket.send(packet, target.port, target.address, () => {});
    }
  });
  function registerCandidate(peer, candidate) {
    const fields = candidate.split(" "),
      port = Number(fields[5]);
    if (
      !/^candidate:\S+$/.test(fields[0]) ||
      fields[1] !== "1" ||
      fields[2]?.toLowerCase() !== "udp" ||
      fields[6] !== "typ" ||
      fields[7] !== "host" ||
      !Number.isInteger(port) ||
      port === localPort ||
      port < mediaPorts.min ||
      port > mediaPorts.max
    )
      return;
    const targets = locals.has(fields[4])
      ? [fields[4]]
      : fields[4].endsWith(".local")
        ? [...locals]
        : [];
    for (const ip of targets)
      peer.targets.set(ip + ":" + port, { address: ip, port });
    if (!targets.length) return;
    fields[0] = "candidate:frp1";
    fields[4] = address;
    fields[5] = String(publicPort);
    return fields.join(" ");
  }
  function decorate(m) {
    let peer = peers.get(m.to);
    if (m.t === "sdp" && m.desc.type === "offer") {
      const fragment = /^a=ice-ufrag:([^\s]+)\r?$/m.exec(m.desc.sdp)?.[1];
      const password = /^a=ice-pwd:([^\s]+)\r?$/m.exec(m.desc.sdp)?.[1];
      if (!fragment || !password) return [m];
      if (!peer || peer.fragment !== fragment || peer.password !== password) {
        remove(m.to);
        peer = { fragment, password, targets: new Map() };
        peers.set(m.to, peer);
      }
      const sdp = m.desc.sdp
        .split("\r\n")
        .flatMap((line) => {
          const extra =
            line.startsWith("a=candidate:") &&
            registerCandidate(peer, line.slice(2));
          return extra ? [line, "a=" + extra] : [line];
        })
        .join("\r\n");
      const messages = [{ ...m, desc: { ...m.desc, sdp } }];
      for (const item of early.get(m.to) || []) {
        if (item.ice.usernameFragment && item.ice.usernameFragment !== fragment)
          continue;
        const extra = registerCandidate(peer, item.ice.candidate);
        if (extra)
          messages.push({ ...item, ice: { ...item.ice, candidate: extra } });
      }
      early.delete(m.to);
      return messages;
    }
    if (
      m.t === "ice" &&
      (!peer ||
        (m.ice.usernameFragment && peer.fragment !== m.ice.usernameFragment))
    ) {
      const list = early.get(m.to) || [];
      if (list.length < 32) list.push(m);
      early.set(m.to, list);
    } else if (m.t === "ice" && peer) {
      const extra = registerCandidate(peer, m.ice.candidate);
      if (extra) return [m, { ...m, ice: { ...m.ice, candidate: extra } }];
    }
    return [m];
  }
  return {
    address,
    publicPort,
    localPort,
    decorate,
    close,
    retain(ids) {
      for (const id of peers.keys()) if (!ids.has(id)) remove(id);
      for (const id of early.keys()) if (!ids.has(id)) early.delete(id);
    },
  };
}
module.exports = { openTunnelMedia };
