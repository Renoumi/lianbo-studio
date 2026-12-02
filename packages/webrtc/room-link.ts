import type { Incoming, Network } from "../protocol/types";

const service = "https://ntfy.sh/";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const pub = /^[A-Za-z0-9_-]{87}$/;
const encode = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const decode = (data: string) =>
  Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
type Payload =
  | { t: "hello" | "ready"; relay: boolean }
  | { t: "data" | "error"; value: string };
type Address = { room: string; topic: string; hostKey: string };
type Identity = { keys: CryptoKeyPair; publicKey: string };
async function identity(): Promise<Identity> {
  const keys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveKey"],
  );
  return {
    keys,
    publicKey: encode(
      new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    ),
  };
}
async function pairKey(me: Identity, peer: string) {
  const publicKey = await crypto.subtle.importKey(
    "raw",
    decode(peer),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  return crypto.subtle.deriveKey(
    { name: "ECDH", public: publicKey },
    me.keys.privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export function serverRoomLink(room: string, url: string) {
  return "lianbo://server/" + room + "#" + encodeURIComponent(url);
}
export function parseServerRoomLink(text: string) {
  try {
    const match = /^lianbo:\/\/server\/([A-Za-z0-9_-]{4,32})#(.+)$/.exec(
      text.trim(),
    );
    if (!match) throw Error();
    const url = new URL(decodeURIComponent(match[2]));
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "wss:" ||
        (url.protocol === "ws:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      throw Error();
    return { room: match[1], url: url.toString() };
  } catch {
    throw Error("自定义服务的直播间链接无效");
  }
}
export function parseRoomLink(text: string): Address {
  const match =
    /^lianbo:\/\/join\/([A-Za-z0-9_-]{4,32})#([a-f0-9-]{36})\.([A-Za-z0-9_-]{87})$/.exec(
      text.trim(),
    );
  if (!match || !uuid.test(match[2]))
    throw Error("请粘贴房主复制的完整直播间链接");
  return { room: match[1], topic: match[2], hostKey: match[3] };
}

// Only ephemeral public keys, message framing and authenticated ciphertext go to
// the mailbox. Each viewer derives a distinct key with the host named by the link.
class Mailbox {
  private source?: EventSource;
  private fragments = new Map<
    string,
    { parts: Map<number, string>; count: number; until: number }
  >();
  private controller = new AbortController();
  private get url() {
    return service + "lianbo-" + this.address.topic;
  }
  constructor(
    readonly address: Address,
    readonly me: Identity,
    private host: boolean,
    readonly guestId = "",
  ) {}
  async listen(
    receive: (
      id: string,
      guest: string,
      key: CryptoKey,
      msg: Payload,
    ) => Promise<void>,
    status: (s: string) => void,
  ) {
    if (this.controller.signal.aborted) throw Error("已取消加入");
    const source = new EventSource(this.url + "/sse");
    this.source = source;
    let opened = false;
    source.onmessage = (e) => {
      void this.read(e.data, receive).catch(() => {}); // Ignore other viewers, malformed frames and stale ciphertext.
    };
    await new Promise<void>((ok, bad) => {
      const stop = () => {
        clearTimeout(timer);
        bad(Error("已取消加入"));
      };
      const timer = setTimeout(() => {
        bad(Error("公共联机服务连接超时，请检查网络后重试"));
        this.close();
      }, 15000);
      this.controller.signal.addEventListener("abort", stop, { once: true });
      source.onopen = () => {
        clearTimeout(timer);
        this.controller.signal.removeEventListener("abort", stop);
        opened = true;
        status("联机服务已连接");
        ok();
      };
      source.onerror = () => {
        if (opened) status("公共联机服务正在重连");
      };
    });
  }
  private async read(
    raw: string,
    receive: (
      id: string,
      guest: string,
      key: CryptoKey,
      msg: Payload,
    ) => Promise<void>,
  ) {
    if (raw.length > 10000) return;
    const packet = JSON.parse(raw);
    if (packet.event !== "message" || typeof packet.message !== "string")
      return;
    const [dir, id, guest, iv, i, n, data] = JSON.parse(packet.message);
    if (
      dir !== (this.host ? "v" : "h") ||
      !uuid.test(id) ||
      !pub.test(guest) ||
      (!this.host && (id !== this.guestId || guest !== this.me.publicKey)) ||
      typeof iv !== "string" ||
      !/^[\w-]{16}$/.test(iv) ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > 60 ||
      !Number.isInteger(i) ||
      i < 0 ||
      i >= n ||
      typeof data !== "string" ||
      !/^[\w-]{1,3000}$/.test(data)
    )
      return;
    const aad = [this.address.topic, dir, id, guest].join("/");
    const keyId = aad + "/" + iv;
    const now = Date.now();
    for (const [k, f] of this.fragments)
      if (f.until < now) this.fragments.delete(k);
    let f = this.fragments.get(keyId);
    if (!f) {
      if (this.fragments.size >= 64) return;
      f = { parts: new Map(), count: n, until: now + 45000 };
      this.fragments.set(keyId, f);
    }
    if (f.count !== n) return;
    f.parts.set(i, data);
    if (f.parts.size !== n) return;
    this.fragments.delete(keyId);
    const key = await pairKey(
      this.me,
      this.host ? guest : this.address.hostKey,
    );
    const cipher = decode(
      Array.from({ length: n }, (_, j) => f.parts.get(j)).join(""),
    );
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: decode(iv),
        additionalData: new TextEncoder().encode(aad),
      },
      key,
      cipher,
    );
    let bytes = new Uint8Array(plain);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const stream = new Blob([bytes])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      const reader = stream.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 180000) {
          await reader.cancel();
          return;
        }
        chunks.push(new Uint8Array(value));
      }
      bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    }
    const msg = JSON.parse(new TextDecoder().decode(bytes));
    if (
      !this.controller.signal.aborted &&
      ((["hello", "ready"].includes(msg.t) && typeof msg.relay === "boolean") ||
        (["data", "error"].includes(msg.t) &&
          typeof msg.value === "string" &&
          msg.value.length <= 90000))
    )
      await receive(id, guest, key, msg);
  }
  async send(id: string, guest: string, key: CryptoKey, msg: Payload) {
    const dir = this.host ? "h" : "v";
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aad = new TextEncoder().encode(
      [this.address.topic, dir, id, guest].join("/"),
    );
    const json = new TextEncoder().encode(JSON.stringify(msg));
    const plain =
      json.length > 1200
        ? await new Response(
            new Blob([json])
              .stream()
              .pipeThrough(new CompressionStream("gzip")),
          ).arrayBuffer()
        : json;
    const data = encode(
      new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad },
          key,
          plain,
        ),
      ),
    );
    const pieces = data.match(/.{1,3000}/g)!;
    for (const [i, piece] of pieces.entries()) {
      const res = await fetch(this.url, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(12000),
        ]),
        headers: {
          "Content-Type": "text/plain",
          "X-Cache": "no",
          "X-Firebase": "no",
        },
        body: JSON.stringify([
          dir,
          id,
          guest,
          encode(iv),
          i,
          pieces.length,
          piece,
        ]),
      });
      if (!res.ok)
        throw Error(
          res.status === 429
            ? "公共联机服务达到限额，请稍后重试或使用房间号"
            : "公共联机服务发送失败",
        );
    }
  }
  close() {
    this.source?.close();
    this.controller.abort();
    this.fragments.clear();
  }
}

type Packet = { seq: number; messages: Record<string, unknown>[] };
export class RoomPipe<Message extends { t: string } = Incoming> {
  onSignal?: (m: Message) => void;
  onClose?: (reason: string) => void;
  private channel?: RTCDataChannel;
  private outgoing: Record<string, unknown>[] = [];
  private sent = 0;
  private next = 1;
  private lastSeen = Date.now();
  private waiting = new Map<number, Packet>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  private queue = Promise.resolve();
  private closed = false;
  private heartbeat: ReturnType<typeof setInterval>;
  constructor(
    readonly relay: boolean,
    private publish: (data: string) => Promise<void>,
    private dispose: () => void,
  ) {
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastSeen > 100000)
        this.close("房间控制连接超时，请重新打开直播间链接");
      else void this.send({ t: "ping" }).catch(() => {});
    }, 40000);
  }
  bind(channel: RTCDataChannel) {
    this.channel = channel;
    channel.onmessage = (e) => {
      if (typeof e.data === "string" && e.data.length <= 90000)
        this.receive(e.data);
    };
  }
  async send(msg: object) {
    if (this.closed) throw Error("房间控制连接已关闭");
    this.outgoing.push(msg as Record<string, unknown>);
    if (!this.flushTimer)
      this.flushTimer = setTimeout(() => void this.flush().catch(() => {}), 80);
  }
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (!this.outgoing.length) return this.queue;
    const packet = JSON.stringify({
      seq: ++this.sent,
      messages: this.outgoing.splice(0),
    });
    this.queue = this.queue
      .then(async () => {
        if (this.closed) return;
        if (
          this.channel?.readyState === "open" &&
          this.channel.bufferedAmount < 131072 &&
          packet.length < 32000
        ) {
          try {
            this.channel.send(packet);
            return;
          } catch {}
        }
        await this.publish(packet);
      })
      .catch((e) => {
        this.close((e as Error).message || "房间控制消息发送失败");
        throw e;
      });
    return this.queue;
  }
  receive(text: string) {
    if (this.closed || text.length > 90000) return;
    try {
      const p: Packet = JSON.parse(text);
      if (
        !Number.isSafeInteger(p.seq) ||
        p.seq < this.next ||
        p.seq > this.next + 32 ||
        !Array.isArray(p.messages) ||
        p.messages.length > 256
      )
        return;
      this.waiting.set(p.seq, p);
      while (this.waiting.has(this.next)) {
        const chunk = this.waiting.get(this.next)!;
        this.waiting.delete(this.next++);
        this.lastSeen = Date.now();
        for (const m of chunk.messages)
          if (m && typeof m.t === "string" && m.t !== "ping")
            this.onSignal?.(m as Message);
      }
    } catch {
      this.close("房间控制消息无效");
    }
  }
  close(reason = "") {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.flushTimer);
    this.dispose();
    this.waiting.clear();
    this.onClose?.(reason);
  }
}

type Guest = {
  key: string;
  pipe: RoomPipe<{ t: string }>;
  opened: Promise<void>;
  member?: string;
};
export class HostRoomLink {
  private guests = new Map<string, Guest>();
  private channels = new Map<string, RTCDataChannel>();
  private off: () => void;
  private constructor(private box: Mailbox) {
    this.off = window.studio.onDirect(({ id, message }) => {
      const guest = this.guests.get(id);
      if (!guest) return;
      if (!message) {
        void guest.pipe
          .flush()
          .finally(() => guest.pipe.close())
          .catch(() => {});
        return;
      }
      if (message.t === "welcome") {
        guest.member = message.id;
        const ch = this.channels.get(message.id);
        if (ch) guest.pipe.bind(ch);
      }
      void guest.pipe.send(message).catch(() => {});
      if (message.t === "ended")
        void guest.pipe
          .flush()
          .finally(() => guest.pipe.close())
          .catch(() => {});
    });
  }
  bind(member: string, channel: RTCDataChannel) {
    this.channels.set(member, channel);
    channel.addEventListener(
      "close",
      () => {
        if (this.channels.get(member) === channel) this.channels.delete(member);
      },
      { once: true },
    );
    for (const g of this.guests.values())
      if (g.member === member) g.pipe.bind(channel);
  }
  get url() {
    const a = this.box.address;
    return "lianbo://join/" + a.room + "#" + a.topic + "." + a.hostKey;
  }
  static async open(
    room: string,
    allow: (viewerRelay: boolean) => boolean,
    status: (s: string) => void,
  ) {
    const me = await identity();
    const box = new Mailbox(
      { room, topic: crypto.randomUUID(), hostKey: me.publicKey },
      me,
      true,
    );
    const host = new HostRoomLink(box);
    try {
      await box.listen(async (id, guestKey, key, msg) => {
        let g = host.guests.get(id);
        if (g && g.key !== guestKey) return;
        if (msg.t === "hello") {
          try {
            if (!g) {
              if (host.guests.size >= 5) throw Error("房间人数已满");
              const relay = allow(msg.relay);
              const pipe = new RoomPipe<{ t: string }>(
                relay,
                (data) =>
                  box.send(id, guestKey, key, { t: "data", value: data }),
                () => {
                  host.guests.delete(id);
                  void window.studio.directGuest(id, "close").catch(() => {});
                },
              );
              g = {
                key: guestKey,
                pipe,
                opened: window.studio.directGuest(id, "open", relay),
              };
              host.guests.set(id, g);
              let incoming = Promise.resolve();
              pipe.onSignal = (m) => {
                incoming = incoming
                  .then(async () => {
                    // The guest can leave before admission, e.g. after a password error.
                    // Disposing the local socket also releases its server membership.
                    if (m.t === "leave") pipe.close();
                    else await window.studio.directGuest(id, "send", m);
                  })
                  .catch(() => pipe.close("观众房间消息无效"));
              };
            }
            await g.opened;
            await box.send(id, guestKey, key, {
              t: "ready",
              relay: g.pipe.relay,
            });
          } catch (e) {
            g?.pipe.close();
            await box.send(id, guestKey, key, {
              t: "error",
              value: (e as Error).message,
            });
          }
        } else if (msg.t === "data" && g) g.pipe.receive(msg.value);
      }, status);
      return host;
    } catch (e) {
      await host.close();
      throw e;
    }
  }
  async close() {
    this.off();
    await Promise.allSettled(
      [...this.guests.values()].map(async (g) => {
        try {
          await g.pipe.send({ t: "ended", reason: "房主结束了直播" });
          await g.pipe.flush();
        } finally {
          g.pipe.close();
        }
      }),
    );
    this.box.close();
    this.channels.clear();
  }
}

export async function connectRoomLink(
  address: Address,
  net: Network,
  signal: AbortSignal,
  status: (s: string) => void,
) {
  const id = crypto.randomUUID(),
    me = await identity(),
    key = await pairKey(me, address.hostKey);
  const box = new Mailbox(address, me, false, id);
  let pipe: RoomPipe | undefined;
  let resolve!: (p: RoomPipe) => void, reject!: (e: Error) => void;
  const ready = new Promise<RoomPipe>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  void ready.catch(() => {});
  const cancel = () => {
    box.close();
    reject(Error("已取消加入"));
  };
  signal.addEventListener("abort", cancel, { once: true });
  let retry: ReturnType<typeof setInterval> | undefined,
    sending = false;
  const timeout = setTimeout(
    () =>
      reject(Error("房主未响应。请确认房主仍在直播，或重新复制直播间链接。")),
    45000,
  );
  const wantRelay = net.allowRelay && !!net.turn.trim();
  try {
    if (signal.aborted) throw Error("已取消加入");
    await box.listen(
      async (_, guest, k, msg) => {
        if (msg.t === "error") {
          reject(Error(msg.value));
          return;
        }
        if (msg.t === "ready" && !pipe) {
          if (msg.relay && !wantRelay) {
            reject(Error("本端未许可 TURN"));
            return;
          }
          pipe = new RoomPipe(
            msg.relay,
            (data) => box.send(id, guest, k, { t: "data", value: data }),
            () => box.close(),
          );
          resolve(pipe);
        } else if (msg.t === "data") pipe?.receive(msg.value);
      },
      (s) => {
        if (!pipe) status(s);
      },
    );
    async function request() {
      if (sending || pipe) return;
      sending = true;
      try {
        await box.send(id, me.publicKey, key, { t: "hello", relay: wantRelay });
      } catch (e) {
        reject(e as Error);
      } finally {
        sending = false;
      }
    }
    status("正在联系房主客户端");
    await request();
    retry = setInterval(() => void request(), 9000);
    return await ready;
  } catch (e) {
    pipe?.close();
    box.close();
    throw e;
  } finally {
    clearTimeout(timeout);
    clearInterval(retry);
    signal.removeEventListener("abort", cancel);
  }
}
