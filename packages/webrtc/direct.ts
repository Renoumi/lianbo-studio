import { iceServers } from "./peer";
import type { Incoming, Network } from "../protocol/types";

const prefix = { offer: "LB1-I.", answer: "LB1-A." };
type Kind = keyof typeof prefix;
const maxCode = 32768;
const failed =
  "未能建立直连。可重新交换邀请；若两端网络限制打洞，可改用同一局域网或已配置的中继。";

function unpack(
  text: string,
  kind: Kind,
): { id: string; room: string; sdp: string } {
  try {
    const code = text.trim();
    if (code.length > maxCode || !code.startsWith(prefix[kind])) throw Error();
    const { id, room, sdp } = JSON.parse(atob(code.slice(prefix[kind].length)));
    if (
      typeof id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(id) ||
      typeof room !== "string" ||
      !/^[A-Za-z0-9_-]{4,32}$/.test(room) ||
      typeof sdp !== "string" ||
      !sdp.startsWith("v=0") ||
      !/^m=application /m.test(sdp) ||
      /^m=(audio|video) /m.test(sdp) ||
      !/^a=candidate:/m.test(sdp) ||
      /^a=candidate:.* typ relay\b/im.test(sdp)
    )
      throw Error();
    return { id, room, sdp };
  } catch {
    throw Error(
      kind === "offer"
        ? "请粘贴房主复制的完整直连邀请"
        : "请粘贴观众复制的完整应答",
    );
  }
}

// The first connection carries room negotiation only. Media peers continue to
// use the normal room protocol, permissions, quality controls and statistics.
export class DirectLink {
  private pc: RTCPeerConnection;
  private channel: RTCDataChannel;
  private deadline: number;
  private closed = false;
  private off?: () => void;
  private messages = Promise.resolve();
  onSignal?: (m: Incoming) => void;
  onReady?: () => void;
  onClose?: (reason: string) => void;

  private constructor(
    readonly id: string,
    readonly room: string,
    net: Network,
    private host: boolean,
  ) {
    this.pc = new RTCPeerConnection({ iceServers: iceServers(net, false) });
    this.channel = this.pc.createDataChannel("room", {
      negotiated: true,
      id: 0,
    });
    this.deadline = window.setTimeout(
      () => this.close("直连邀请已过期，请重新生成"),
      600000,
    );
    this.channel.onclose = () => this.close("直连已断开，请重新交换邀请");
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === "failed") this.close(failed);
    };
    if (host) {
      this.off = window.studio.onDirect(({ id, message }) => {
        if (id !== this.id || this.closed) return;
        if (!message) {
          this.waitForClose();
          return;
        }
        if (message.t === "welcome") clearTimeout(this.deadline);
        if (message.t === "ended") this.channel.onclose = () => this.close();
        void this.send(message).catch(() => this.close(failed));
      });
    }
    this.channel.onopen = () => {
      clearTimeout(this.deadline);
      this.deadline = window.setTimeout(
        () => this.close("直连入房超时，请重新交换邀请"),
        35000,
      );
      if (host)
        void window.studio
          .directGuest(id, "open")
          .then(() => this.send({ t: "direct-ready" }))
          .catch(() => this.close("无法打开房主的本机房间"));
    };
    this.channel.onmessage = ({ data }) => {
      this.messages = this.messages
        .then(async () => {
          if (this.closed) return;
          if (typeof data !== "string" || data.length > 81920) throw Error();
          const m = JSON.parse(data);
          if (host) await window.studio.directGuest(id, "send", m);
          else if (m.t === "direct-ready") this.onReady?.();
          else {
            if (m.t === "welcome") clearTimeout(this.deadline);
            this.onSignal?.(m);
          }
        })
        .catch(() => this.close("直连房间消息无效"));
    };
  }

  static host(room: string, net: Network) {
    return new DirectLink(crypto.randomUUID(), room, net, true);
  }
  static viewer(code: string, net: Network) {
    const { id, room, sdp } = unpack(code, "offer");
    return { link: new DirectLink(id, room, net, false), offer: sdp };
  }
  async code(offer?: string) {
    if (offer)
      await this.pc.setRemoteDescription({ type: "offer", sdp: offer });
    const desc = offer
      ? await this.pc.createAnswer()
      : await this.pc.createOffer();
    await this.pc.setLocalDescription(desc);
    if (this.pc.iceGatheringState !== "complete") {
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          this.pc.removeEventListener("icegatheringstatechange", changed);
          done();
        };
        const changed = () => {
          if (this.pc.iceGatheringState === "complete") finish();
        };
        const timer = setTimeout(finish, 8000);
        this.pc.addEventListener("icegatheringstatechange", changed);
        changed();
      });
    }
    const sdp = this.pc.localDescription?.sdp;
    if (this.closed || !sdp || !/^a=candidate:/m.test(sdp))
      throw Error("未收集到直连地址，请检查网络后重试");
    const code =
      prefix[offer ? "answer" : "offer"] +
      btoa(JSON.stringify({ id: this.id, room: this.room, sdp }));
    if (code.length > maxCode)
      throw Error("直连地址过多，请减少网络接口后重试");
    return code;
  }
  async accept(code: string) {
    const { id, room, sdp } = unpack(code, "answer");
    if (id !== this.id || room !== this.room)
      throw Error("应答不属于这份邀请，请核对后重试");
    await this.pc.setRemoteDescription({ type: "answer", sdp });
    clearTimeout(this.deadline);
    if (this.channel.readyState !== "open")
      this.deadline = window.setTimeout(() => this.close(failed), 35000);
  }
  async send(message: object) {
    if (
      this.channel.readyState !== "open" ||
      this.channel.bufferedAmount > 262144
    )
      throw Error("直连暂不可用");
    this.channel.send(JSON.stringify(message));
  }
  private waitForClose() {
    clearTimeout(this.deadline);
    this.deadline = window.setTimeout(() => this.close(), 1200);
  }
  async finish() {
    if (this.closed || this.channel.readyState !== "open") return this.close();
    try {
      await this.send({ t: "ended", reason: "房主结束了直播" });
      await new Promise<void>((done) => {
        const end = () => {
          clearTimeout(timer);
          done();
        };
        const timer = setTimeout(end, 750);
        this.channel.addEventListener("close", end, { once: true });
      });
    } finally {
      this.close();
    }
  }
  close(reason = "") {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.off?.();
    this.channel.onmessage = this.channel.onopen = this.channel.onclose = null;
    this.pc.close();
    if (this.host)
      void window.studio.directGuest(this.id, "close").catch(() => {});
    this.onClose?.(reason);
  }
}
