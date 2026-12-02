export type Quality =
  "原画" | "超清" | "高清" | "标清" | "流畅" | "自动" | "仅音频";
export type Role = "host" | "viewer";
export interface Member {
  addressOnly?: boolean;
  id: string;
  name: string;
  online: boolean;
  relay: boolean;
  quality: Quality;
}
export interface Room {
  room: string;
  host: string;
  limit: number;
  locked: boolean;
  members: Member[];
}
export type Incoming =
  | { t: "welcome"; id: string; token: string; state: Room }
  | {
      t: "state";
      room: string;
      host: string;
      limit: number;
      locked: boolean;
      members: Member[];
    }
  | { t: "ended"; reason: string }
  | { t: "error"; message: string }
  | { t: "sdp"; from: string; desc: RTCSessionDescriptionInit }
  | { t: "ice"; from: string; ice: RTCIceCandidateInit }
  | { t: "restart"; from: string };
export type Rect = { x: number; y: number; w: number; h: number };
export type Source = {
  id: string;
  name: string;
  kind: "screen" | "window";
  thumbnail: string;
  display: { w: number; h: number; scale: number } | null;
};
export type AudioChoice = { kind: string; id: string; name: string };
export type AudioMode = "none" | "default" | "device" | "process";
export type Encoding = {
  height: number;
  width: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
  codec: string;
  content: "detail" | "motion";
  priority: "quality" | "delay";
};
export interface Network {
  url: string;
  stun: string;
  turn: string;
  user: string;
  credential: string;
  allowRelay: boolean;
}
export type Sample = {
  route: string;
  iceProgress?: string;
  iceRequests?: number;
  iceResponses?: number;
  localType?: string;
  remoteType?: string;
  width?: number;
  height?: number;
  fps?: number;
  kbps?: number;
  audioKbps?: number;
  rtt?: number;
  loss?: number;
  jitter?: number;
  bandwidth?: number;
  codec?: string;
  implementation?: string;
  cpu?: number;
  gpuEncode?: number;
  gpuDecode?: number;
  sample: number;
};
interface Studio {
  hostAddresses(): Promise<{
    addresses: { name: string; address: string }[];
    port: number;
  }>;
  hostAddressLink(
    address: string,
    mapping?: { tcp: number; udp: number; localUdp: number },
  ): Promise<string>;
  addressRoom(link: string): Promise<string>;
  wgcStart(id: string): Promise<{ key: string; width: number; height: number }>;
  wgcFrame(key: string): Promise<Uint8Array | null>;
  wgcStop(key: string): Promise<void>;
  connect(kind: Role | "resume", room: string, url: string): Promise<void>;
  send(m: Record<string, unknown>): Promise<void>;
  disconnect(): Promise<void>;
  sources(): Promise<Source[]>;
  selectSource(id: string): Promise<void>;
  watchSource(id: string | null): Promise<void>;
  audioList(): Promise<{ rows: AudioChoice[]; processSupported: boolean }>;
  audioStart(mode: AudioMode, id: string): Promise<void>;
  audioStop(): Promise<void>;
  onSignal(f: (m: Incoming) => void): () => void;
  onDisconnect(f: () => void): () => void;
  onSourceLost(f: (v: { id: string; message: string }) => void): () => void;
  onPcm(f: (v: Uint8Array) => void): () => void;
  onAudioLost(f: (s: string) => void): () => void;
  pin(v: boolean): Promise<void>;
  copy(s: string): Promise<void>;
  directGuest(
    id: string,
    action: "open" | "send" | "close",
    data?: unknown,
  ): Promise<void>;
  onDirect(
    f: (v: { id: string; message: Incoming | null }) => void,
  ): () => void;
  exportLog(rows: Sample[]): Promise<boolean>;
  engine(
    mode?: string,
  ): Promise<{ next: string; active: string; status: string }>;
  performance(): Promise<{
    cpu: number;
    gpu: string;
    gpuEncode?: number;
    gpuDecode?: number;
  }>;
}
declare global {
  interface Window {
    studio: Studio;
  }
}
