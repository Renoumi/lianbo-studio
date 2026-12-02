import { useEffect, useState } from "react";
import type { Network, Encoding } from "../../../packages/protocol/types";
import { Field } from "../../../packages/ui/controls";
import { iceServers, supportedCodecs } from "../../../packages/webrtc/peer";
export const defaultNet: Network = {
  url: "",
  stun: "stun:stun.l.google.com:19302",
  allowRelay: false,
  turn: "",
  user: "",
  credential: "",
};
export const defaultEnc: Encoding = {
  height: 1080,
  width: 0,
  fps: 30,
  videoKbps: 6000,
  audioKbps: 128,
  codec: "auto",
  priority: "delay",
  content: "motion",
};
export function stored<T extends object>(name: string, fallback: T): T {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(name) || "{}") };
  } catch {
    return fallback;
  }
}
export function save(name: string, v: object) {
  localStorage.setItem(name, JSON.stringify(v));
}
export function NetworkSettings({
  value,
  close,
  apply,
}: {
  value: Network;
  close: () => void;
  apply: (v: Network) => void;
}) {
  const [draft, set] = useState(value),
    [custom, mode] = useState(!!value.url),
    [err, error] = useState("");
  const change = <K extends keyof Network>(k: K, v: Network[K]) =>
    set({ ...draft, [k]: v });
  return (
    <div className="backdrop">
      <section className="dialog" role="dialog" aria-label="网络设置">
        <header>
          <h2>网络设置</h2>
          <button onClick={close}>关闭</button>
        </header>
        <Field label="房间发现">
          <select
            value={custom ? "public" : "lan"}
            onChange={(e) => mode(e.target.value === "public")}
          >
            <option value="lan">局域网自动发现</option>
            <option value="public">自定义信令服务器</option>
          </select>
        </Field>
        {custom ? (
          <Field label="信令服务器地址">
            <input
              value={draft.url}
              placeholder="wss://live.example.com/signal"
              onChange={(e) => change("url", e.target.value.trim())}
            />
          </Field>
        ) : (
          <p>
            同一局域网内可输入房间号。房主也可分享带 IP 的直连链接，适用于自建虚拟局域网、可达公网地址或已配置端口映射的网络。
          </p>
        )}
        <Field label="STUN 地址（多项用空格分隔）">
          <input
            value={draft.stun}
            onChange={(e) => change("stun", e.target.value)}
          />
        </Field>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.allowRelay}
            onChange={(e) => change("allowRelay", e.target.checked)}
          />
          允许本次会话通过 TURN 中继媒体
        </label>
        {draft.allowRelay && (
          <>
            <p>双方均允许时，WebRTC 可以选择中继。</p>
            <Field label="TURN 地址">
              <input
                value={draft.turn}
                placeholder="turn:turn.example.com:3478"
                onChange={(e) => change("turn", e.target.value)}
              />
            </Field>
            <div className="grid">
              <Field label="TURN 用户名">
                <input
                  value={draft.user}
                  onChange={(e) => change("user", e.target.value)}
                />
              </Field>
              <Field label="TURN 密钥">
                <input
                  type="password"
                  value={draft.credential}
                  onChange={(e) => change("credential", e.target.value)}
                />
              </Field>
            </div>
          </>
        )}
        {err && <p role="alert">{err}</p>}
        <button
          className="primary"
          onClick={() => {
            try {
              const net = { ...draft, url: custom ? draft.url : "" };
              if (custom) {
                const u = new URL(net.url);
                if (
                  !(
                    u.protocol === "wss:" ||
                    (u.protocol === "ws:" &&
                      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
                  ) ||
                  u.username ||
                  u.password ||
                  u.search ||
                  u.hash
                )
                  throw Error("请输入有效的 WSS 地址");
              }
              if (net.allowRelay && !net.turn.trim())
                throw Error("请填写 TURN 地址");
              const probe = new RTCPeerConnection({
                iceServers: iceServers(net, net.allowRelay),
              });
              probe.close();
              apply(net);
            } catch (e) {
              error((e as Error).message);
            }
          }}
        >
          保存设置
        </button>
      </section>
    </div>
  );
}
export function EncodingForm({
  enc,
  set,
  custom,
  setCustom,
}: {
  enc: Encoding;
  set: (v: Encoding) => void;
  custom: boolean;
  setCustom: (v: boolean) => void;
}) {
  const [gpu, setGpu] = useState({
      next: "auto",
      active: "auto",
      status: "检测中",
    }),
    [engineError, engineNotice] = useState("");
  useEffect(() => {
    void window.studio
      .engine()
      .then(setGpu)
      .catch((e) => engineNotice(e.message));
  }, []);
  const put = <K extends keyof Encoding>(k: K, v: Encoding[K]) =>
    set({ ...enc, [k]: v });
  return (
    <>
      <div className="grid">
        <Field label="输出分辨率">
          <select
            value={custom ? "custom" : enc.height}
            onChange={(e) => {
              const c = e.target.value === "custom";
              setCustom(c);
              set({
                ...enc,
                width: c ? 1280 : 0,
                height: c ? 720 : Number(e.target.value),
              });
            }}
          >
            <option value="0">源分辨率</option>
            {[480, 720, 1080, 1440, 2160].map((n) => (
              <option key={n} value={n}>
                {n}p
              </option>
            ))}
            <option value="custom">自定义边界</option>
          </select>
        </Field>
        <Field label="帧率上限">
          <select value={enc.fps} onChange={(e) => put("fps", +e.target.value)}>
            {[15, 24, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} FPS
              </option>
            ))}
          </select>
        </Field>
      </div>
      {custom && (
        <div className="grid">
          <Field label="最大宽度">
            <input
              type="number"
              value={enc.width}
              onChange={(e) => put("width", +e.target.value)}
            />
          </Field>
          <Field label="最大高度">
            <input
              type="number"
              value={enc.height}
              onChange={(e) => put("height", +e.target.value)}
            />
          </Field>
        </div>
      )}
      <div className="grid">
        <Field label="视频上限 (kbps)">
          <input
            type="number"
            min="100"
            max="100000"
            value={enc.videoKbps}
            onChange={(e) => put("videoKbps", +e.target.value)}
          />
        </Field>
        <Field label="音频上限 (kbps)">
          <input
            type="number"
            min="64"
            max="256"
            value={enc.audioKbps}
            onChange={(e) => put("audioKbps", +e.target.value)}
          />
        </Field>
        <Field label="视频编码">
          <select
            value={enc.codec}
            onChange={(e) => put("codec", e.target.value)}
          >
            <option value="auto">自动协商</option>
            {supportedCodecs().map((c) => (
              <option key={c} value={c}>
                {c === "H264" ? "H.264" : c}
              </option>
            ))}
          </select>
        </Field>
        <Field label="内容模式">
          <select
            value={enc.content}
            onChange={(e) =>
              put("content", e.target.value as Encoding["content"])
            }
          >
            <option value="detail">文字清晰</option>
            <option value="motion">运动流畅</option>
          </select>
        </Field>
        <Field label="传输偏好">
          <select
            value={enc.priority}
            onChange={(e) =>
              put("priority", e.target.value as Encoding["priority"])
            }
          >
            <option value="delay">低延迟优先</option>
            <option value="quality">画质优先</option>
          </select>
        </Field>
        <Field label="编码加速">
          <select
            value={gpu.next}
            onChange={(e) =>
              void window.studio
                .engine(e.target.value)
                .then(setGpu)
                .catch((err) => engineNotice(err.message))
            }
          >
            <option value="auto">自动 · 优先硬件</option>
            <option value="software">软件编码</option>
          </select>
        </Field>
      </div>
      <small>
        {engineError ||
          "视频编码加速状态：" +
            gpu.status +
            (gpu.next !== gpu.active ? " · 更改将在下次启动时生效" : "")}
      </small>
    </>
  );
}
export function validateEncoding(v: Encoding) {
  for (const [n, min, max] of [
    [v.width, 0, 8192],
    [v.height, 0, 8192],
    [v.videoKbps, 100, 100000],
    [v.audioKbps, 64, 256],
  ])
    if (!Number.isInteger(n) || n < min || n > max)
      throw Error("编码参数超出有效范围");
  if (v.width && (v.height < 2 || v.width < 2))
    throw Error("自定义尺寸至少为 2 像素");
}
