import {
  useEffect,
  useRef,
  useId,
  cloneElement,
  type ReactElement,
} from "react";
import type { Sample } from "../protocol/types";
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}
export function Video({
  stream,
  muted = true,
  className = "",
}: {
  stream: MediaStream | null;
  muted?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current!;
    v.srcObject = stream;
    if (stream) void v.play().catch(() => {});
    return () => {
      v.srcObject = null;
    };
  }, [stream]);
  return (
    <video ref={ref} autoPlay muted={muted} playsInline className={className} />
  );
}
export function Diagnostic({
  samples,
  exportLog,
}: {
  samples: { name: string; s: Sample }[];
  exportLog: () => void;
}) {
  const n = (v: number | undefined, d = 0) =>
    v == null || !Number.isFinite(v) ? "—" : v.toFixed(d);
  return (
    <section className="panel diagnostics">
      <header>
        <h3>连接诊断</h3>
        <button onClick={exportLog} disabled={!samples.length}>
          导出日志
        </button>
      </header>
      {!samples.length && <p>建立媒体连接后显示实测数据。</p>}
      {samples.map(({ name, s }, i) => (
        <div key={i}>
          <h4>
            {name} · {s.route}
          </h4>
          <dl>
            {Object.entries({
              "ICE 类型":
                s.localType && s.remoteType
                  ? s.localType + " ↔ " + s.remoteType
                  : "—",
              实际视频尺寸:
                s.width && s.height ? s.width + " × " + s.height : "—",
              "帧率 (FPS)": n(s.fps),
              "视频 (kbps)": n(s.kbps),
              "音频 (kbps)": n(s.audioKbps),
              "往返 RTT (ms)": n(s.rtt, 1),
              "丢包率 (%)": n(s.loss, 2),
              "抖动 (ms)": n(s.jitter, 1),
              "可用发送带宽 (kbps)": n(s.bandwidth),
              编解码器: s.codec || "—",
              编解码实现: s.implementation || "—",
              "应用 CPU (%)": n(s.cpu, 1),
              "GPU 编码 (%)": n(s.gpuEncode, 1),
              "GPU 解码 (%)": n(s.gpuDecode, 1),
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
