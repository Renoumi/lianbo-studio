import { Peer, iceServers } from "./peer";
import { DirectLink } from "./direct";
import type {
  Role,
  Encoding,
  Network,
  Room,
  Incoming,
  Sample,
} from "../protocol/types";
type Handlers = {
  changed: () => void;
  notice: (v: string) => void;
  ended: (v: string) => void;
};
export class LiveSession {
  room: Room | null = null;
  id = "";
  stream: MediaStream | null = null;
  signal = "等待连接";
  peers = new Map<string, Peer>();
  states = new Map<string, string>();
  samples = new Map<string, Sample>();
  history: Sample[] = [];
  private off: (() => void)[] = [];
  private token = "";
  private timer?: ReturnType<typeof setTimeout>;
  private retry = 0;
  private lostSince = 0;
  private stopping = false;
  private connected = false;
  private queue = Promise.resolve();
  private welcome?: { ok: () => void; bad: (e: Error) => void };
  private invitations = new Set<DirectLink>();
  private pendingInvite?: DirectLink;
  inviteCode = "";
  constructor(
    readonly role: Role,
    readonly net: Network,
    private enc: Encoding,
    private tracks: () => [MediaStreamTrack | null, MediaStreamTrack | null],
    private h: Handlers,
    private direct?: DirectLink,
  ) {}
  send(m: Record<string, unknown>) {
    return this.direct ? this.direct.send(m) : window.studio.send(m);
  }
  async createInvite() {
    if (
      this.role !== "host" ||
      this.net.url ||
      !this.room ||
      this.room.locked ||
      this.room.members.length - 1 >= this.room.limit
    )
      throw Error("房间目前不接受直连邀请");
    if (this.pendingInvite) throw Error("请先完成或取消当前邀请");
    if (this.invitations.size >= this.room.limit)
      throw Error("已有观众正在连接，请稍后重试");
    const link = DirectLink.host(this.room.room, this.net);
    this.pendingInvite = link;
    this.invitations.add(link);
    link.onClose = (reason) => {
      this.invitations.delete(link);
      if (this.pendingInvite === link) {
        this.pendingInvite = undefined;
        this.inviteCode = "";
      }
      if (!this.stopping) {
        if (reason) this.h.notice(reason);
        this.h.changed();
      }
    };
    try {
      this.inviteCode = await link.code();
      this.h.changed();
      return this.inviteCode;
    } catch (err) {
      link.close();
      throw err;
    }
  }
  cancelInvite() {
    this.pendingInvite?.close();
  }
  async acceptAnswer(code: string) {
    const link = this.pendingInvite;
    if (!link) throw Error("请先生成直连邀请");
    if (this.room?.locked || this.room!.members.length - 1 >= this.room!.limit)
      throw Error("房间目前不接受新观众");
    await link.accept(code);
    this.pendingInvite = undefined;
    this.inviteCode = "";
    this.h.changed();
  }
  async enter(room: string, name: string, password: string, limit = 5) {
    iceServers(this.net, !this.direct && this.net.allowRelay);
    const incoming = (m: Incoming) => {
      this.queue = this.queue
        .then(() => this.receive(m))
        .catch((e) => this.h.notice(e.message));
    };
    if (this.direct) {
      this.direct.onSignal = incoming;
      this.direct.onClose = (reason) => {
        if (this.stopping) return;
        const msg = reason || "直连已结束";
        if (this.welcome) this.welcome.bad(Error(msg));
        else this.h.ended(msg);
      };
    } else {
      this.off.push(
        window.studio.onSignal(incoming),
        window.studio.onDisconnect(() => {
          this.connected = false;
          if (!this.stopping && this.token) this.reconnect();
        }),
      );
      await window.studio.connect(this.role, room, this.net.url);
    }
    const welcomed = new Promise<void>((ok, bad) => {
      this.welcome = { ok, bad };
    });
    const timeout = setTimeout(
      () => this.welcome?.bad(Error("等待房间响应超时")),
      8000,
    );
    try {
      await this.send({
        t: this.role === "host" ? "create" : "join",
        room,
        name,
        password,
        limit,
        relay: !this.direct && this.net.allowRelay,
      });
      await welcomed;
    } finally {
      clearTimeout(timeout);
      this.welcome = undefined;
    }
  }
  private reconnect() {
    if (!this.lostSince) this.lostSince = Date.now();
    if (
      Date.now() - this.lostSince > 95000 &&
      ![...this.peers.values()].some(
        (p) => p.pc.connectionState === "connected",
      )
    ) {
      this.h.ended("信令恢复超时，请重新进入房间");
      return;
    }
    clearTimeout(this.timer);
    this.signal = "正在重连";
    this.h.changed();
    this.timer = setTimeout(
      async () => {
        try {
          await window.studio.connect("resume", "", this.net.url);
          if (this.stopping) return;
          await window.studio.send({ t: "resume", token: this.token });
          this.timer = setTimeout(() => this.reconnect(), 7000);
        } catch {
          if (!this.stopping) this.reconnect();
        }
      },
      Math.min(8000, 500 * 2 ** Math.min(this.retry++, 4)),
    );
  }
  private async receive(m: Incoming) {
    if (this.stopping) return;
    if (m.t === "welcome") {
      const resuming = !!this.token;
      this.id = m.id;
      this.token = m.token;
      this.connected = true;
      this.signal = this.direct ? "邀请直连" : "信令在线";
      this.retry = 0;
      this.lostSince = 0;
      clearTimeout(this.timer);
      await this.sync(m.state);
      this.welcome?.ok();
      if (resuming) for (const peer of this.peers.values()) peer.recover();
    } else if (m.t === "state") {
      await this.sync(m);
    } else if (m.t === "ended") {
      await this.close();
      this.h.ended(m.reason);
    } else if (m.t === "error") {
      if (this.welcome) this.welcome.bad(Error(m.message));
      else this.h.notice(m.message);
    } else {
      const peer = this.peers.get(m.from);
      if (!peer) return;
      if (m.t === "ice") await peer.candidate(m.ice);
      if (m.t === "sdp") {
        await peer.describe(m.desc);
        if (this.role === "host") await peer.tune(this.enc);
      }
      if (m.t === "restart" && this.role === "host") await peer.offer(true);
    }
    this.h.changed();
  }
  private async sync(r: Room) {
    this.room = r;
    const isHost = this.role === "host",
      wanted = r.members.filter(
        (p) => p.id !== this.id && (isHost || p.id === r.host),
      );
    for (const [id, p] of this.peers)
      if (!wanted.some((m) => m.id === id)) {
        p.close();
        this.peers.delete(id);
        this.states.delete(id);
        this.samples.delete(id);
      }
    for (const m of wanted) {
      let peer = this.peers.get(m.id);
      if (!peer) {
        this.states.set(m.id, "正在协商");
        peer = new Peer(
          m.id,
          isHost,
          this.net,
          !this.direct && this.net.allowRelay && m.relay,
          (data) => this.send(data),
          (stream) => {
            this.stream = stream;
            this.h.changed();
          },
          (s) => {
            this.states.set(m.id, s);
            this.h.changed();
          },
          (s) => this.h.notice(s),
        );
        this.peers.set(m.id, peer);
        peer.quality = m.quality;
        if (isHost) {
          const [v, a] = this.tracks();
          await peer.start(v, a, this.enc);
        }
      } else if (isHost && peer.quality !== m.quality) {
        peer.quality = m.quality;
        await peer.tune(this.enc);
      }
    }
    this.h.changed();
  }
  async replace() {
    const [v, a] = this.tracks();
    await Promise.all(
      [...this.peers.values()].map(async (p) => {
        await p.replace(v, a);
        await p.tune(this.enc);
      }),
    );
  }
  async configure(enc: Encoding) {
    const change = enc.codec !== this.enc.codec;
    this.enc = enc;
    await Promise.all(
      [...this.peers.values()].map(async (p) => {
        if (change) {
          p.codec(enc.codec);
          await p.offer(false);
        }
        await p.tune(enc);
      }),
    );
  }
  async poll() {
    if (!this.peers.size) return;
    const sys = await window.studio.performance();
    await Promise.all(
      [...this.peers].map(async ([id, p]) => {
        const s = await p.stats();
        if (this.stopping || this.peers.get(id) !== p) return;
        if (this.role === "host") await p.adapt(this.enc, s);
        s.cpu = sys.cpu;
        s.gpuEncode = sys.gpuEncode;
        s.gpuDecode = sys.gpuDecode;
        this.samples.set(id, s);
        this.history.push(s);
        if (this.history.length > 600) this.history.shift();
      }),
    );
    this.h.changed();
  }
  async close() {
    if (this.stopping) return;
    this.stopping = true;
    clearTimeout(this.timer);
    this.off.forEach((f) => f());
    for (const p of this.peers.values()) p.close();
    this.peers.clear();
    if (this.direct) {
      await this.direct.send({ t: "leave" }).catch(() => {});
      this.direct.close();
    } else {
      await Promise.allSettled(
        [...this.invitations].map((link) => link.finish()),
      );
      await window.studio.disconnect();
    }
    this.token = "";
  }
}
