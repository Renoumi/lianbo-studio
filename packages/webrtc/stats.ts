import type { Sample } from "../protocol/types";
function privateAddress(ip?: string) {
  return (
    !!ip &&
    /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][\da-f]{2}:|fe[89ab][0-9a-f]:)/i.test(
      ip,
    )
  );
}
export function route(report: RTCStatsReport) {
  const rows = [...report.values()],
    t = rows.find((s) => s.type === "transport" && s.selectedCandidatePairId);
  const pair = t && report.get(t.selectedCandidatePairId);
  if (!pair) return { route: "正在协商", pair: undefined };
  const local = report.get(pair.localCandidateId),
    remote = report.get(pair.remoteCandidateId);
  if (!local || !remote) return { route: "正在协商", pair };
  const types = [local?.candidateType, remote?.candidateType],
    ips = [local?.address, remote?.address];
  let label = "直连（地址不可见）";
  if (types.includes("relay")) label = "TURN 中继";
  else if (remote.foundation === "frp1") label = "UDP 隧道";
  else if (
    types.every((v) => v === "host") &&
    (ips.every((ip) => privateAddress(ip) || ip?.endsWith(".local")) ||
      (!!ips[0] && ips[0] === ips[1]))
  )
    label = "局域网直连";
  else if (
    types.some((t) => t === "srflx" || t === "prflx") ||
    ips.some((ip) => ip && !ip.endsWith(".local") && !privateAddress(ip))
  )
    label = "公网 P2P 直连";
  return { route: label, pair };
}
type Counters = {
  id: string;
  ts: number;
  bytes: number;
  lost: number;
  received: number;
};
export class Metrics {
  private last = new Map<string, Counters>();
  private lastChecks?: { sent: number; replies: number };
  async read(pc: RTCPeerConnection, host: boolean): Promise<Sample> {
    const report = await pc.getStats(),
      rows = [...report.values()],
      { route: label, pair } = route(report);
    const result: Sample = {
      sample: Date.now(),
      route: label,
      rtt:
        pair?.currentRoundTripTime != null
          ? pair.currentRoundTripTime * 1000
          : undefined,
      bandwidth:
        pair?.availableOutgoingBitrate != null
          ? pair.availableOutgoingBitrate / 1000
          : undefined,
    };
    result.localType = pair && report.get(pair.localCandidateId)?.candidateType;
    result.remoteType =
      pair && report.get(pair.remoteCandidateId)?.candidateType;
    if (!pair) {
      const types = (type: string) =>
        [
          ...new Set(
            rows.filter((s) => s.type === type).map((s) => s.candidateType),
          ),
        ].join(" / ") || "等待收集";
      const checks = rows.filter(
        (s) =>
          s.type === "candidate-pair" &&
          typeof s.requestsSent === "number" &&
          typeof s.responsesReceived === "number",
      );
      if (checks.length)
        this.lastChecks = {
          sent: checks.reduce((n, s) => n + s.requestsSent, 0),
          replies: checks.reduce((n, s) => n + s.responsesReceived, 0),
        };
      const last = this.lastChecks;
      if (checks.length && last) {
        result.iceRequests = last.sent;
        result.iceResponses = last.replies;
      }
      if (pc.iceConnectionState === "failed") result.route = "媒体连接失败";
      else if (last && last.sent >= 20 && !last.replies)
        result.route = "探测暂无响应";
      result.iceProgress =
        `已入房，正在建立媒体连接。本端候选 ${types("local-candidate")}，对端候选 ${types("remote-candidate")}。` +
        (last
          ? `最近采样的 ICE 探测已发 ${last.sent}，收到响应 ${last.replies}。`
          : "") +
        (last && last.sent >= 20 && !last.replies
          ? "请核对两端网络是否互通。使用主机 IP 链接时，请检查房主的 UDP 43920–43951 是否可达。"
          : "");
    }
    for (const kind of ["audio", "video"]) {
      const s = rows.find(
        (v) =>
          v.type === (host ? "outbound-rtp" : "inbound-rtp") && v.kind === kind,
      );
      if (!s) continue;
      const remote = s.remoteId && report.get(s.remoteId),
        reception = host ? remote : s;
      const now = {
        id: s.id,
        ts: s.timestamp,
        bytes: (host ? s.bytesSent : s.bytesReceived) || 0,
        lost: reception?.packetsLost || 0,
        received: reception?.packetsReceived || 0,
      };
      const prev = this.last.get(kind);
      this.last.set(kind, now);
      if (prev && prev.id === now.id && now.ts > prev.ts) {
        result[kind === "video" ? "kbps" : "audioKbps"] = Math.max(
          0,
          ((now.bytes - prev.bytes) * 8) / (now.ts - prev.ts),
        );
        const lost = Math.max(0, now.lost - prev.lost),
          total = lost + now.received - prev.received;
        if (kind === "video" && total > 0) result.loss = (100 * lost) / total;
      }
      if (kind === "video") {
        result.width = s.frameWidth;
        result.height = s.frameHeight;
        result.fps = s.framesPerSecond;
        result.codec = report.get(s.codecId)?.mimeType;
        result.implementation =
          s.encoderImplementation || s.decoderImplementation;
        if (reception?.jitter != null) result.jitter = reception.jitter * 1000;
        if (host && remote?.fractionLost != null)
          result.loss = remote.fractionLost * 100;
      }
    }
    return result;
  }
}
