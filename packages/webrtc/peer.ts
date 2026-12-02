import type { Encoding, Network, Quality, Sample } from "../protocol/types";
import { Metrics } from "./stats";
export const qualityList: Quality[] = [
  "自动",
  "原画",
  "超清",
  "高清",
  "标清",
  "流畅",
  "仅音频",
];
const presets: Partial<Record<Quality, [number, number, number]>> = {
  超清: [1080, 6000, 60],
  高清: [720, 3000, 30],
  标清: [480, 1300, 30],
  流畅: [360, 600, 15],
};
export function supportedCodecs() {
  return [
    ...new Set(
      (RTCRtpSender.getCapabilities("video")?.codecs || [])
        .map((c) => c.mimeType.split("/")[1])
        .filter((c) => ["H264", "VP8"].includes(c)),
    ),
  ];
}
export function iceServers(net: Network, relay: boolean): RTCIceServer[] {
  const urls = net.stun.trim().split(/\s+/).filter(Boolean),
    turn = net.turn.trim().split(/\s+/).filter(Boolean);
  if (urls.some((u) => !/^stuns?:[^\s/]+$/i.test(u)))
    throw Error("STUN 地址格式无效");
  if (relay && turn.some((u) => !/^turns?:[^\s/]+$/i.test(u)))
    throw Error("TURN 地址格式无效");
  return [
    ...(urls.length ? [{ urls }] : []),
    ...(relay && turn.length
      ? [{ urls: turn, username: net.user, credential: net.credential }]
      : []),
  ];
}
function stereo(desc: RTCSessionDescriptionInit) {
  const opus = desc.sdp?.match(/^a=rtpmap:(\d+) opus\/48000\/2/im)?.[1];
  if (!opus) return desc;
  const re = new RegExp("^a=fmtp:" + opus + " ([^\\r\\n]*)", "m");
  if (re.test(desc.sdp!))
    return {
      ...desc,
      sdp: desc.sdp!.replace(
        re,
        (_, params) =>
          "a=fmtp:" +
          opus +
          " " +
          params
            .split(";")
            .filter((p: string) => !/^s?prop-stereo=|^stereo=/.test(p.trim()))
            .concat("stereo=1", "sprop-stereo=1")
            .join(";"),
      ),
    };
  return desc;
}
export class Peer {
  readonly pc: RTCPeerConnection;
  readonly remoteStream = new MediaStream();
  private syncGroup = new MediaStream();
  quality: Quality = "自动";
  private pending: RTCIceCandidateInit[] = [];
  private video?: RTCRtpTransceiver;
  private audio?: RTCRtpTransceiver;
  private metrics = new Metrics();
  private busy = Promise.resolve();
  private again = false;
  private timer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private closed = false;
  private adaptive: Quality = "原画";
  private proposed: Quality = "原画";
  private proposedAt = 0;
  constructor(
    readonly id: string,
    private host: boolean,
    network: Network,
    relay: boolean,
    private send: (m: Record<string, unknown>) => Promise<void>,
    private media: (s: MediaStream) => void,
    private status: (s: string) => void,
    private fail: (s: string) => void,
    roomChannel?: (channel: RTCDataChannel) => void,
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: iceServers(network, relay),
      bundlePolicy: "max-bundle",
    });
    if (roomChannel) {
      if (host) roomChannel(this.pc.createDataChannel("lianbo-room-v2"));
      else
        this.pc.ondatachannel = ({ channel }) => {
          if (channel.label === "lianbo-room-v2") roomChannel(channel);
        };
    }
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate)
        void this.send({ t: "ice", to: id, ice: candidate.toJSON() }).catch(
          () => {},
        );
    };
    this.pc.ontrack = ({ track, receiver }) => {
      this.remoteStream.addTrack(track);
      this.media(this.remoteStream);
      if ("jitterBufferTarget" in receiver) {
        try {
          receiver.jitterBufferTarget = 50;
        } catch {}
      }
    };
    this.pc.onconnectionstatechange = () => {
      switch (this.pc.connectionState) {
        case "connected":
          clearTimeout(this.timer);
          this.retries = 0;
          this.status("已连接");
          break;
        case "failed":
        case "disconnected":
          this.status("正在重连");
          this.arm(1800);
          break;
        default:
          this.status("正在协商");
      }
    };
    this.arm(30000);
  }
  private arm(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.closed || this.pc.connectionState === "connected") return;
      if (++this.retries > 4) {
        this.status("连接失败");
        return;
      }
      this.status("正在重连");
      void (this.host ? this.offer(true) : this.send({ t: "restart" })).catch(
        () => {},
      );
      this.arm(30000);
    }, ms);
  }
  private queue<T>(f: () => Promise<T>): Promise<T> {
    const next = this.busy.then(f);
    this.busy = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  async start(
    v: MediaStreamTrack | null,
    a: MediaStreamTrack | null,
    enc: Encoding,
  ) {
    this.video = this.pc.addTransceiver(v || "video", {
      direction: "sendonly",
      streams: [this.syncGroup],
    });
    this.audio = this.pc.addTransceiver(a || "audio", {
      direction: "sendonly",
      streams: [this.syncGroup],
    });
    this.codec(enc.codec);
    await this.tune(enc);
    await this.offer(false);
  }
  codec(value: string) {
    if (!this.video) return;
    const all = RTCRtpSender.getCapabilities("video")!.codecs;
    const preferred = all.filter(
      (c) => c.mimeType.toLowerCase() === "video/" + value.toLowerCase(),
    );
    if (value !== "auto" && !preferred.length)
      throw Error("本机不支持所选编码器");
    this.video.setCodecPreferences(
      value === "auto"
        ? []
        : [
            ...preferred,
            ...all.filter(
              (c) =>
                !preferred.includes(c) &&
                c.mimeType.toLowerCase().endsWith("/rtx"),
            ),
          ],
    );
  }
  offer(restart: boolean): Promise<void> {
    return this.queue(async () => {
      if (this.closed) return;
      if (restart) {
        // A lost answer can be retried with the same offer, including all
        // candidates gathered since its original transmission.
        if (
          this.pc.signalingState === "have-local-offer" &&
          this.pc.localDescription
        ) {
          await this.send({
            t: "sdp",
            to: this.id,
            desc: this.pc.localDescription.toJSON(),
          });
          return;
        }
        this.pc.restartIce();
      }
      if (this.pc.signalingState !== "stable") {
        this.again = true;
        return;
      }
      await this.pc.setLocalDescription(stereo(await this.pc.createOffer()));
      await this.send({
        t: "sdp",
        to: this.id,
        desc: this.pc.localDescription!.toJSON(),
      });
    });
  }
  describe(desc: RTCSessionDescriptionInit): Promise<void> {
    return this.queue(async () => {
      if (this.closed) return;
      if (
        this.host &&
        this.pc.signalingState === "stable" &&
        desc.type === "answer"
      )
        return;
      await this.pc.setRemoteDescription(desc);
      for (const c of this.pending.splice(0)) await this.candidateNow(c);
      if (!this.host) {
        await this.pc.setLocalDescription(stereo(await this.pc.createAnswer()));
        await this.send({
          t: "sdp",
          to: this.id,
          desc: this.pc.localDescription!.toJSON(),
        });
      } else if (this.again) {
        this.again = false;
        void this.offer(true).catch((e) => this.fail(e.message));
      }
    });
  }
  private async candidateNow(c: RTCIceCandidateInit) {
    const fragment = c.usernameFragment;
    if (
      fragment &&
      !this.pc.remoteDescription?.sdp.includes("a=ice-ufrag:" + fragment)
    )
      return;
    await this.pc.addIceCandidate(c);
  }
  candidate(c: RTCIceCandidateInit) {
    return this.queue(async () => {
      if (
        !this.pc.remoteDescription ||
        (c.usernameFragment &&
          !this.pc.remoteDescription.sdp.includes(
            "a=ice-ufrag:" + c.usernameFragment,
          ))
      ) {
        if (this.pending.length < 128) this.pending.push(c);
      } else await this.candidateNow(c);
    });
  }
  recover() {
    this.retries = 0;
    if (this.pc.connectionState !== "connected") this.arm(200);
  }
  replace(v: MediaStreamTrack | null, a: MediaStreamTrack | null) {
    return this.queue(async () => {
      await this.video?.sender.replaceTrack(v);
      await this.audio?.sender.replaceTrack(a);
    });
  }
  tune(enc: Encoding) {
    return this.queue(async () => {
      if (!this.video || !this.audio || this.closed) return;
      const sender = this.video.sender,
        settings = sender.track?.getSettings(),
        p = sender.getParameters(),
        preset =
          presets[this.quality === "自动" ? this.adaptive : this.quality];
      const ceiling = enc.height || settings?.height || 2160;
      const height = Math.min(ceiling, preset?.[0] || ceiling);
      if (!p.encodings.length) p.encodings = [{}];
      Object.assign(p.encodings[0], {
        active: this.quality !== "仅音频",
        maxBitrate:
          1000 * Math.min(enc.videoKbps, preset?.[1] || enc.videoKbps),
        maxFramerate: Math.min(enc.fps, preset?.[2] || enc.fps),
        scaleResolutionDownBy: Math.max(
          1,
          (settings?.height || height) / height,
        ),
      });
      p.degradationPreference =
        enc.priority === "quality"
          ? "maintain-resolution"
          : enc.content === "motion"
            ? "maintain-framerate"
            : "balanced";
      await sender.setParameters(p);
      const a = this.audio.sender.getParameters();
      if (!a.encodings.length) a.encodings = [{}];
      a.encodings[0].maxBitrate = 1000 * enc.audioKbps;
      await this.audio.sender.setParameters(a);
    });
  }
  async adapt(enc: Encoding, s: Sample) {
    if (
      this.quality !== "自动" ||
      this.pc.connectionState !== "connected" ||
      s.bandwidth == null
    )
      return;
    const budget =
      Math.max(s.bandwidth, s.kbps || 0) * ((s.loss || 0) > 5 ? 0.6 : 0.85);
    const next: Quality =
      budget >= enc.videoKbps * 0.92
        ? "原画"
        : budget < 900
          ? "流畅"
          : budget < 2000
            ? "标清"
            : budget < 4200
              ? "高清"
              : "超清";
    if (next !== this.proposed) {
      this.proposed = next;
      this.proposedAt = performance.now();
      return;
    }
    if (next === this.adaptive || performance.now() - this.proposedAt < 6000)
      return;
    this.adaptive = next;
    await this.tune(enc);
  }
  stats(): Promise<Sample> {
    return this.metrics.read(this.pc, this.host);
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.pc.close();
    this.remoteStream.getTracks().forEach((t) => t.stop());
    this.pending = [];
  }
}
