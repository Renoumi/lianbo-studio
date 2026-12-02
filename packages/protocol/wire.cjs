"use strict";
const qualities = ["原画", "超清", "高清", "标清", "流畅", "自动", "仅音频"];
const roomPattern = /^[A-Za-z0-9_-]{4,32}$/;
const isId = (v) => typeof v === "string" && idPattern.test(v);
const idPattern = /^[0-9a-f-]{36}$/i;
function string(v, max) {
  return typeof v === "string" && v.length <= max;
}
function integer(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max;
}
function valid(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  switch (m.t) {
    case "create":
    case "join":
      return (
        ((m.t === "create" && m.room === "") ||
          (typeof m.room === "string" && roomPattern.test(m.room))) &&
        string(m.name, 32) &&
        m.name.trim().length > 0 &&
        string(m.password, 128) &&
        typeof m.relay === "boolean" &&
        (m.addressOnly === undefined || typeof m.addressOnly === "boolean") &&
        (m.t !== "create" || integer(m.limit, 1, 5))
      );
    case "resume":
      return typeof m.token === "string" && /^[\w-]{43}$/.test(m.token);
    case "settings":
      return integer(m.limit, 1, 5) && typeof m.locked === "boolean";
    case "kick":
      return isId(m.to);
    case "quality":
      return qualities.includes(m.value);
    case "sdp":
      return (
        isId(m.to) &&
        m.desc &&
        ["offer", "answer"].includes(m.desc.type) &&
        string(m.desc.sdp, 65536) &&
        m.desc.sdp.startsWith("v=0") &&
        Object.keys(m.desc).every((k) => k === "sdp" || k === "type")
      );
    case "ice":
      return (
        isId(m.to) &&
        m.ice &&
        string(m.ice.candidate, 2048) &&
        m.ice.candidate.startsWith("candidate:") &&
        Object.keys(m.ice).every((k) =>
          ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"].includes(
            k,
          ),
        ) &&
        (m.ice.usernameFragment == null ||
          string(m.ice.usernameFragment, 256)) &&
        (m.ice.sdpMid == null || string(m.ice.sdpMid, 16)) &&
        (m.ice.sdpMLineIndex == null || integer(m.ice.sdpMLineIndex, 0, 16))
      );
    case "restart":
    case "leave":
      return true;
    default:
      return false;
  }
}
module.exports = { valid, qualities, roomPattern };
