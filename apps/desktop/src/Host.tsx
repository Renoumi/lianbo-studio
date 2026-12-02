import { useEffect, useRef, useState } from "react";
import type {
  AudioChoice,
  AudioMode,
  Network,
  Rect,
  Source,
} from "../../../packages/protocol/types";
import { Video, Field, Diagnostic } from "../../../packages/ui/controls";
import { openVideo, type VideoCapture } from "../../../packages/capture/video";
import { openAudio, type AudioCapture } from "../../../packages/capture/audio";
import { Region } from "./region";
import {
  defaultEnc,
  EncodingForm,
  stored,
  save,
  validateEncoding,
} from "./settings";
import { useRoom } from "./session-hook";
import { DirectProgress } from "./DirectProgress";
import { serverRoomLink } from "../../../packages/webrtc/room-link";

export function Host({
  net,
  exit,
}: {
  net: Network;
  exit: (s?: string) => void;
}) {
  const [sources, setSources] = useState<Source[]>([]),
    [sourceId, setId] = useState(""),
    [region, setRegion] = useState(false),
    [rect, setRect] = useState<Rect>({ x: 0, y: 0, w: 640, h: 360 }),
    [cursor, setCursor] = useState(true);
  const [choices, setChoices] = useState<AudioChoice[]>([]),
    [processSupported, setSupport] = useState(false),
    [audioMode, aMode] = useState<AudioMode>("none"),
    [audioId, aId] = useState(""),
    [vol, volume] = useState(100),
    [mute, setMute] = useState(false),
    [level, meter] = useState(0);
  const [enc, setEnc] = useState(() => stored("encode", defaultEnc)),
    [custom, setCustom] = useState(!!enc.width),
    [room, setRoom] = useState(""),
    [pw, setPw] = useState(""),
    [limit, setLimit] = useState(5);
  const [busy, setBusy] = useState(false),
    [paused, pause] = useState(false),
    [lost, setLost] = useState(false),
    [copied, copyStatus] = useState(""),
    [answer, setAnswer] = useState(""),
    [interfaces, setInterfaces] = useState<{ name: string; address: string }[]>(
      [],
    ),
    [address, setAddress] = useState(""),
    [listenPort, setListenPort] = useState(0),
    [useTunnel, setUseTunnel] = useState(false),
    [tunnelTcp, setTunnelTcp] = useState(""),
    [tunnelUdp, setTunnelUdp] = useState(""),
    [localUdp, setLocalUdp] = useState("43920"),
    [tab, setTab] = useState("采集");
  const video = useRef<VideoCapture | null>(null),
    audio = useRef<AudioCapture | null>(null),
    activeAudio = useRef("none:"),
    activeVideo = useRef(""),
    mounted = useRef(true);
  const source = sources.find((s) => s.id === sourceId);
  const { session, enter, notice, setNotice } = useRoom(
    "host",
    net,
    enc,
    () => [video.current?.track || null, audio.current?.track || null],
    exit,
  );
  const live = !!session?.room,
    sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => {
    if (!live || net.url) return;
    let active = true;
    window.studio
      .hostAddresses()
      .then((info) => {
        if (!active) return;
        setInterfaces(info.addresses);
        setListenPort(info.port);
        setAddress(info.addresses[0]?.address || "");
      })
      .catch((e) => {
        if (active) setNotice(e.message);
      });
    return () => {
      active = false;
    };
  }, [live, net.url]);
  function lostVideo(message: string) {
    video.current?.pause(true);
    audio.current?.gain(0);
    setLost(true);
    pause(true);
    setNotice(message + "。请重新选择来源并应用。");
  }
  async function refresh() {
    const [ss, aa] = await Promise.all([
      window.studio.sources(),
      window.studio.audioList(),
    ]);
    if (!mounted.current) return;
    setSources(ss);
    setChoices(aa.rows);
    setSupport(aa.processSupported);
  }
  useEffect(() => {
    mounted.current = true;
    void refresh().catch((e) => setNotice(e.message));
    const off1 = window.studio.onSourceLost((v) => {
      if (v.id === video.current?.source.id) lostVideo(v.message);
    });
    const off2 = window.studio.onAudioLost((s) => {
      setNotice(s);
      const a = audio.current;
      audio.current = null;
      activeAudio.current = "";
      void a?.stop();
      void sessionRef.current?.replace().catch((e) => setNotice(e.message));
    });
    const t = setInterval(() => meter(audio.current?.level() || 0), 150);
    return () => {
      mounted.current = false;
      off1();
      off2();
      clearInterval(t);
      void window.studio.watchSource(null);
      video.current?.stop();
      void audio.current?.stop();
    };
  }, []);
  useEffect(() => {
    audio.current?.gain(mute || paused ? 0 : vol / 100);
  }, [mute, paused, vol]);
  async function run(f: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      await f();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  function choose(id: string) {
    setId(id);
    const s = sources.find((s) => s.id === id);
    setRegion(false);
    if (s?.display)
      setRect({
        x: 0,
        y: 0,
        w: Math.min(640, s.display.w),
        h: Math.min(360, s.display.h),
      });
  }
  async function apply() {
    validateEncoding(enc);
    if (!source) throw Error("请先选择显示器或窗口");
    if ((audioMode === "device" || audioMode === "process") && !audioId)
      throw Error("请选择具体音频来源");
    const vk = JSON.stringify([sourceId, region ? rect : null, cursor]);
    const old = video.current;
    if (activeVideo.current !== vk || !old || lost) {
      const next = await openVideo(
        source,
        region ? rect : null,
        enc,
        lostVideo,
        cursor,
      );
      if (!mounted.current) {
        next.stop();
        return;
      }
      next.pause(paused && !lost);
      video.current = next;
      activeVideo.current = vk;
      try {
        await session?.replace();
      } catch (e) {
        video.current = old;
        activeVideo.current = "";
        next.stop();
        await session?.replace();
        throw e;
      }
      old?.stop();
      await window.studio.watchSource(sourceId);
      if (lost) {
        pause(false);
        setLost(false);
      }
    } else await old.configure(enc);
    const ak = audioMode + ":" + audioId;
    if (ak !== activeAudio.current) {
      const prior = audio.current;
      audio.current = null;
      activeAudio.current = "";
      await prior?.stop();
      await session?.replace();
      const next = await openAudio(audioMode, audioId);
      if (!mounted.current) {
        await next?.stop();
        return;
      }
      audio.current = next;
      activeAudio.current = ak;
    }
    audio.current?.gain(mute || (paused && !lost) ? 0 : vol / 100);
    await session?.replace();
    await session?.configure(enc);
    save("encode", enc);
  }
  async function start() {
    await apply();
    if (mounted.current) {
      await enter(room, "房主", pw, limit);
      setPw("");
      setTab("房间");
    }
  }
  function togglePause() {
    const next = !paused;
    video.current?.pause(next);
    audio.current?.gain(next || mute ? 0 : vol / 100);
    pause(next);
  }
  const state = session?.room,
    viewers = state?.members.filter((p) => p.id !== state.host) || [];
  function confirmApplied() {
    return run(async () => {
      await apply();
      setNotice("已应用采集与编码设置");
    });
  }
  return (
    <main>
      <div className="title">
        <div>
          <span className="eyebrow">房主工作台</span>
          <h1>{live ? "直播控制台" : "创建直播"}</h1>
        </div>
        <button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await session?.close();
              exit(live ? "直播已结束" : "");
            })
          }
        >
          {live ? "结束直播" : "返回首页"}
        </button>
      </div>
      {notice && (
        <div role="status" className="notice">
          {notice}
        </div>
      )}
      <div className="studio-layout">
        <div>
          <section className="preview">
            <header>
              <h3>直播预览</h3>
              <span className={"status " + (live ? "on" : "")}>
                {paused
                  ? "已暂停"
                  : live
                    ? "直播中"
                    : video.current
                      ? "预览中"
                      : "未采集"}
              </span>
            </header>
            <div className="stage">
              {video.current ? (
                <Video stream={video.current.stream} />
              ) : (
                <div className="empty">
                  <strong>等待采集画面</strong>
                  <p>选择视频来源后，点击「应用并预览」。</p>
                </div>
              )}
            </div>
            <footer>
              <span>
                {video.current ? video.current.source.name : "尚未选择来源"}
              </span>
              {video.current && (
                <span>
                  采集 {video.current.sourceWidth} ×{" "}
                  {video.current.sourceHeight}
                  {video.current.rect
                    ? " · 区域 " +
                      video.current.rect.w +
                      " × " +
                      video.current.rect.h
                    : ""}
                </span>
              )}
            </footer>
          </section>
          <div className="toolbar">
            <span>{live ? "房间 " + state!.room : "准备就绪后开始直播"}</span>
            {live ? (
              <button disabled={busy || lost} onClick={togglePause}>
                {paused ? "恢复直播" : "暂停直播"}
              </button>
            ) : (
              <button
                className="primary"
                disabled={busy || !source}
                onClick={() => void run(start)}
              >
                {busy ? "正在处理…" : "开始直播"}
              </button>
            )}
          </div>
          {live && (
            <Diagnostic
              samples={viewers.flatMap((m) =>
                session!.samples.has(m.id)
                  ? [{ name: m.name, s: session!.samples.get(m.id)! }]
                  : [],
              )}
              exportLog={() =>
                void run(async () => {
                  await window.studio.exportLog(session!.history);
                })
              }
            />
          )}
        </div>
        <aside className="panel">
          <nav className="tabs">
            {["采集", "编码", "房间"].map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                {t}
              </button>
            ))}
          </nav>
          {tab === "采集" && (
            <>
              <header>
                <h3>视频来源</h3>
                <button disabled={busy} onClick={() => void run(refresh)}>
                  刷新来源
                </button>
              </header>
              <Field label="显示器或窗口">
                <select
                  value={sourceId}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">请选择采集源</option>
                  {["screen", "window"].map((k) => (
                    <optgroup
                      key={k}
                      label={k === "screen" ? "显示器" : "应用窗口"}
                    >
                      {sources
                        .filter((s) => s.kind === k)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
              {source?.kind === "screen" && source.display && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={region}
                    onChange={(e) => setRegion(e.target.checked)}
                  />
                  仅直播选定区域
                </label>
              )}
              {region && source?.display && (
                <Region source={source} rect={rect} onChange={setRect} />
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={cursor}
                  onChange={(e) => setCursor(e.target.checked)}
                />
                采集鼠标光标
              </label>
              <hr />
              <h3>音频来源</h3>
              <Field label="采集模式">
                <select
                  value={audioMode}
                  onChange={(e) => {
                    aMode(e.target.value as AudioMode);
                    aId("");
                  }}
                >
                  <option value="none">不采集音频</option>
                  <option value="default">默认系统输出</option>
                  <option value="device">指定输出设备</option>
                  <option value="process" disabled={!processSupported}>
                    {processSupported
                      ? "指定进程树"
                      : "指定进程树（系统不支持）"}
                  </option>
                </select>
              </Field>
              {["device", "process"].includes(audioMode) && (
                <Field label={audioMode === "device" ? "输出设备" : "目标进程"}>
                  <select value={audioId} onChange={(e) => aId(e.target.value)}>
                    <option value="">请选择</option>
                    {choices
                      .filter((c) => c.kind === audioMode)
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.kind === "process" ? " · " + c.id : ""}
                        </option>
                      ))}
                  </select>
                </Field>
              )}
              {audioMode !== "none" && (
                <>
                  <Field label={"直播音量 " + vol + "%"}>
                    <input
                      type="range"
                      min="0"
                      max="150"
                      value={vol}
                      onChange={(e) => volume(+e.target.value)}
                    />
                  </Field>
                  <div className="row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={mute}
                        onChange={(e) => setMute(e.target.checked)}
                      />
                      静音
                    </label>
                    <meter
                      aria-label="实际音频电平"
                      min="0"
                      max="1"
                      value={Math.min(1, level * 3)}
                    />
                  </div>
                </>
              )}
              <button
                className="full"
                disabled={!source || busy}
                onClick={confirmApplied}
              >
                {busy ? "正在应用…" : "应用并预览"}
              </button>
            </>
          )}
          {tab === "编码" && (
            <>
              <h3>输出设置</h3>
              <EncodingForm
                enc={enc}
                set={setEnc}
                custom={custom}
                setCustom={setCustom}
              />
              <button
                className="full"
                disabled={!source || busy}
                onClick={confirmApplied}
              >
                应用编码设置
              </button>
            </>
          )}
          {tab === "房间" && (
            <>
              {!live ? (
                <>
                  <h3>房间设置</h3>
                  <Field label="自定义房间号">
                    <input
                      value={room}
                      maxLength={32}
                      onChange={(e) => setRoom(e.target.value)}
                      placeholder="留空自动生成"
                    />
                  </Field>
                  <Field label="房间密码">
                    <input
                      value={pw}
                      type="password"
                      maxLength={128}
                      onChange={(e) => setPw(e.target.value)}
                      placeholder="可选"
                    />
                  </Field>
                </>
              ) : (
                <>
                  <h3>房间号</h3>
                  <div className="room-number" data-testid="room-number">
                    {state!.room}
                  </div>
                  <div className="row">
                    {(net.url
                      ? ["复制房间号", "复制直播间链接"]
                      : ["复制房间号"]
                    ).map((text, i) => (
                      <button
                        key={i}
                        onClick={() =>
                          void run(async () => {
                            await window.studio.copy(
                              i
                                ? serverRoomLink(state!.room, net.url)
                                : state!.room,
                            );
                            copyStatus("已复制");
                          })
                        }
                      >
                        {text}
                      </button>
                    ))}
                    <small>{copied}</small>
                  </div>
                  {!net.url && (
                    <section className="direct-invite">
                      <h3>邀请观众</h3>
                      <Field label="观众可访问的房主 IP">
                        <input
                          list="host-addresses"
                          value={address}
                          onChange={(e) => setAddress(e.target.value)}
                          placeholder="本机、虚拟局域网或已映射的公网 IP"
                        />
                      </Field>
                      <datalist id="host-addresses">
                        {interfaces.map((x) => (
                          <option key={x.name + x.address} value={x.address}>
                            {x.name}
                          </option>
                        ))}
                      </datalist>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={useTunnel}
                          onChange={(e) => setUseTunnel(e.target.checked)}
                        />
                        使用 SakuraFrp 等端口隧道
                      </label>
                      {useTunnel && (
                        <>
                          <p>
                            房主 IP 填节点公网
                            IP。在观众加入前复制链接。节点会转发房间和加密音视频。
                          </p>
                          <Field label="房间隧道公网 TCP 端口">
                            <input
                              type="number"
                              min="1"
                              max="65535"
                              value={tunnelTcp}
                              onChange={(e) => setTunnelTcp(e.target.value)}
                            />
                          </Field>
                          <Field label="媒体隧道公网 UDP 端口">
                            <input
                              type="number"
                              min="1"
                              max="65535"
                              value={tunnelUdp}
                              onChange={(e) => setTunnelUdp(e.target.value)}
                            />
                          </Field>
                          <Field label="媒体隧道本地 UDP 端口">
                            <input
                              type="number"
                              min="1"
                              max="65535"
                              value={localUdp}
                              onChange={(e) => setLocalUdp(e.target.value)}
                            />
                          </Field>
                          <p>
                            隧道本地目标：TCP 127.0.0.1:{listenPort}，UDP
                            127.0.0.1:{localUdp}。
                          </p>
                        </>
                      )}
                      <button
                        className="primary"
                        disabled={busy || state!.locked || !address.trim()}
                        onClick={() =>
                          void run(async () => {
                            const url = await window.studio.hostAddressLink(
                              address.trim(),
                              useTunnel
                                ? {
                                    tcp: Number(tunnelTcp),
                                    udp: Number(tunnelUdp),
                                    localUdp: Number(localUdp),
                                  }
                                : undefined,
                            );
                            await window.studio.copy(url);
                            setNotice(
                              useTunnel
                                ? "直播间链接已复制。观众粘贴链接即可通过隧道入房。"
                                : "直播间链接已复制。观众粘贴链接就会直接连接这台电脑。",
                            );
                          })
                        }
                      >
                        复制直播间链接
                      </button>
                      {!useTunnel && (
                        <p>
                          房间和画面均直接连接房主。局域网或自建虚拟网使用对应网卡的地址。不同网络使用可达公网地址；经路由器映射时，保持内外端口相同（房间
                          TCP {listenPort || "…"}，媒体 UDP 43920–43951）。
                        </p>
                      )}
                      <details>
                        <summary>其他方式：通过公共服务交换连接信息</summary>
                        <p>
                          两端使用 ntfy.sh 交换加密信令，媒体由 WebRTC 传输。
                        </p>
                        <button
                          disabled={busy || state!.locked}
                          onClick={() =>
                            void run(async () => {
                              await window.studio.copy(
                                await session!.shareRoom(),
                              );
                              setNotice("公共联机链接已复制。");
                            })
                          }
                        >
                          复制公共联机链接
                        </button>
                        {session!.publicStatus && (
                          <small>{session!.publicStatus}</small>
                        )}
                      </details>
                      {session!.checkingLinks.map((link) => (
                        <DirectProgress key={link.id} link={link} />
                      ))}
                      <details>
                        <summary>手动交换邀请与应答</summary>
                        {session!.inviteCode ? (
                          <>
                            <Field label="发给观众的直连邀请">
                              <textarea
                                readOnly
                                value={session!.inviteCode}
                                onFocus={(e) => e.target.select()}
                              />
                            </Field>
                            <Field label="粘贴观众的应答">
                              <textarea
                                value={answer}
                                maxLength={32768}
                                onChange={(e) => setAnswer(e.target.value)}
                              />
                            </Field>
                            <div className="row">
                              <button
                                disabled={busy || !answer.trim()}
                                onClick={() =>
                                  void run(async () => {
                                    await session!.acceptAnswer(answer);
                                    setAnswer("");
                                    setNotice("已接收应答，正在与观众直连");
                                  })
                                }
                              >
                                确认直连
                              </button>
                              <button
                                disabled={busy}
                                onClick={() => {
                                  session!.cancelInvite();
                                  setAnswer("");
                                }}
                              >
                                取消邀请
                              </button>
                            </div>
                          </>
                        ) : (
                          <button
                            disabled={
                              busy ||
                              state!.locked ||
                              viewers.length >= state!.limit
                            }
                            onClick={() =>
                              void run(async () => {
                                setAnswer("");
                                const code = await session!.createInvite();
                                await window.studio.copy(code);
                                setNotice(
                                  "直连邀请已复制。发给一位观众，然后粘贴对方的应答。",
                                );
                              })
                            }
                          >
                            生成并复制直连邀请
                          </button>
                        )}
                      </details>
                    </section>
                  )}
                </>
              )}
              <Field label="观众上限">
                <select
                  value={state?.limit ?? limit}
                  onChange={(e) => {
                    const n = +e.target.value;
                    setLimit(n);
                    if (live)
                      void run(() =>
                        window.studio.send({
                          t: "settings",
                          limit: n,
                          locked: state!.locked,
                        }),
                      );
                  }}
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} 人
                    </option>
                  ))}
                </select>
              </Field>
              {live && (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={state!.locked}
                      onChange={(e) =>
                        void run(() =>
                          window.studio.send({
                            t: "settings",
                            limit: state!.limit,
                            locked: e.target.checked,
                          }),
                        )
                      }
                    />
                    关闭新观众加入
                  </label>
                  <hr />
                  <h3>观众 · {viewers.filter((p) => p.online).length} 在线</h3>
                  {!viewers.length && <p>等待观众加入。</p>}
                  {viewers.map((m) => (
                    <div key={m.id} className="member">
                      <div>
                        <strong>{m.name}</strong>
                        <small>
                          {m.online
                            ? session!.states.get(m.id) === "已连接"
                              ? session!.samples.get(m.id)?.route || "已连接"
                              : session!.states.get(m.id)
                            : "信令重连中"}{" "}
                          · {m.quality}
                        </small>
                        {m.online &&
                          session!.samples.get(m.id)?.iceProgress && (
                            <small>
                              {session!.samples.get(m.id)!.iceProgress}
                            </small>
                          )}
                      </div>
                      <button
                        onClick={() =>
                          void run(() =>
                            window.studio.send({ t: "kick", to: m.id }),
                          )
                        }
                      >
                        移出
                      </button>
                    </div>
                  ))}
                  <small>{session!.signal}</small>
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
