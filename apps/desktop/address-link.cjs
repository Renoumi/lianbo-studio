"use strict";
const { isIP } = require("node:net");
const os = require("node:os");
const { roomPattern } = require("../../packages/protocol/wire.cjs");
const roomPort = 43918;
const mediaPorts = { min: 43920, max: 43951 };

function validAddress(value) {
  if (typeof value !== "string" || value.includes("%") || !isIP(value))
    return false;
  if (isIP(value) === 4) {
    const first = Number(value.split(".")[0]);
    return first > 0 && first !== 127 && first < 224;
  }
  const addr = new URL("http://[" + value + "]").hostname.slice(1, -1);
  return /^[23][\da-f]{3}:|^f[cd][\da-f]{2}:/i.test(addr);
}
function listAddresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, rows]) =>
    (rows || [])
      .filter((row) => !row.internal && validAddress(row.address))
      .map((row) => ({ name, address: row.address })),
  );
}
function parseAddressLink(text) {
  if (typeof text !== "string" || text.length > 320)
    throw Error("主机直连链接无效");
  const m =
    /^lianbo:\/\/direct\/([a-z0-9_-]{4,32})\?host=([\da-fA-F:.]+)&port=(\d{1,5})#([\da-fA-F]{64})$/i.exec(
      text.trim(),
    );
  if (!m || !validAddress(m[2]) || +m[3] < 1 || +m[3] > 65535)
    throw Error("请粘贴完整的主机直连链接");
  const addr = m[2],
    port = +m[3];
  return {
    room: m[1],
    address: addr,
    url:
      "wss://" +
      (isIP(addr) === 6 ? "[" + addr + "]" : addr) +
      ":" +
      port +
      "/signal",
    pin: m[4].toUpperCase().match(/../g).join(":"),
  };
}
function makeAddressLink(room, addr, port, pin) {
  if (!roomPattern.test(room) || !validAddress(addr))
    throw Error("请选择本机网卡地址，或输入已映射到房主的公网 IP");
  const url =
    "lianbo://direct/" +
    room +
    "?host=" +
    addr +
    "&port=" +
    port +
    "#" +
    pin.replace(/:/g, "");
  parseAddressLink(url);
  return url;
}
// In a routed LAN or across a port-forward, the host's .local ICE name
// may be unreachable. Also try its original media port at the pinned host.
function addressCandidate(line, address) {
  const words = line.split(" ");
  if (
    !/^candidate:[^ ]+$/.test(words[0]) ||
    words[2]?.toLowerCase() !== "udp" ||
    words[6] !== "typ" ||
    words[7] !== "host" ||
    words[4] === address ||
    !/^\d+$/.test(words[5]) ||
    +words[5] < mediaPorts.min ||
    +words[5] > mediaPorts.max
  )
    return;
  words[0] = "candidate:d" + words[0].slice(10, 40);
  words[4] = address;
  return words.join(" ");
}
module.exports = {
  roomPort,
  mediaPorts,
  listAddresses,
  makeAddressLink,
  parseAddressLink,
  addressCandidate,
};
