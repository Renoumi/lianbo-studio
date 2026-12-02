import { useEffect, useRef, useState } from "react";
import type { Network, Quality } from "../../../packages/protocol/types";
import { Diagnostic, Field } from "../../../packages/ui/controls";
import { qualityList } from "../../../packages/webrtc/peer";
import { defaultEnc } from "./settings";
import { useRoom } from "./session-hook";
import { DirectLink } from "../../../packages/webrtc/direct";
import {
  connectRoomLink,
  parseRoomLink,
  parseServerRoomLink,
  type RoomPipe,
} from "../../../packages/webrtc/room-link";
import { DirectProgress } from "./DirectProgress";
export function Viewer({
  net,
  exit,
}: {
  net: Network;
  exit: (s?: string) => void;
}) {
  const [room, roomNo] = useState(""),
    [hasPicture, setPicture] = useState(false),
    [directMode, setDirectMode] = useState(false),
    [invitation, setInvitation] = useState(""),
    [answer, setAnswer] = useState(""),
    [pw, password] = useState(""),
    [name, nickname] = useState(localStorage.getItem("nickname") || "观众"),
    [busy, setBusy] = useState(false),
    [quality, q] = useState<Quality>("自动");
  const [volume, vol] = useState(1),
    [muted, mute] = useState(false),
    [pin, top] = useState(false),
    [diag, showDiag] = useState(false),
    [devices, outputs] = useState<MediaDeviceInfo[]>([]),
    [sink, setSink] = useState(""),
    [controls, showControls] = useState(true);
  const v = useRef<HTMLVideoElement>(null),
    attempt = useRef<AbortController | null>(null),
    pending = useRef<DirectLink | null>(null),
    stage = useRef<HTMLDivElement>(null),
    timer = useRef(0);
  const { session, enter, notice, setNotice } = useRoom(
    "viewer",
    net,
    defaultEnc,
    () => [null, null],
    exit,
  );
  const live = !!session?.room,
    media = session?.stream || null;
  function cancelDirect() {
    const link = pending.current;
    pending.current = null;
    link?.close();
    setAnswer("");
  }
  async function join() {
    if (!directMode) {
      if (room.trim().startsWith("lianbo://direct/")) {
        const link = room.trim();
        const id = await window.studio.addressRoom(link);
        await enter(id, name, pw, 5, undefined, {
          ...net,
          url: link,
          stun: "",
          turn: "",
          allowRelay: false,
        });
      } else if (room.trim().startsWith("lianbo://server/")) {
        const s = parseServerRoomLink(room);
        await enter(s.room, name, pw, 5, undefined, { ...net, url: s.url });
      } else if (room.trim().startsWith("lianbo:")) {
        const address = parseRoomLink(room);
        const abort = new AbortController();
        attempt.current = abort;
        let link: RoomPipe | undefined;
        try {
          setNotice("正在联系公共联机服务");
          link = await connectRoomLink(address, net, abort.signal, setNotice);
          setNotice("已联系房主，正在加入房间");
          await enter(address.room, name, pw, 5, link);
          setNotice("");
        } catch (e) {
          link?.close();
          throw e;
        } finally {
          attempt.current = null;
        }
      } else await enter(room, name, pw, 5);
      localStorage.setItem("nickname", name);
      password("");
      return;
    }
    const { link, offer } = DirectLink.viewer(invitation, net);
    pending.current = link;
    link.onClose = (reason) => {
      if (pending.current !== link) return;
      pending.current = null;
      setAnswer("");
      if (reason) setNotice(reason);
    };
    link.onReady = () => {
      if (pending.current !== link) return;
      link.onReady = undefined;
      void run(async () => {
        try {
          await enter(link.room, name, pw, 5, link);
          localStorage.setItem("nickname", name);
          password("");
          setInvitation("");
        } finally {
          pending.current = null;
          setAnswer("");
        }
      });
    };
    try {
      const code = await link.code(offer);
      setAnswer(code);
      await window.studio.copy(code);
      setNotice("应答已复制。发回给房主，保持此页打开，连接后会自动播放。");
    } catch (err) {
      link.close();
      throw err;
    }
  }
  async function run(f: () => Promise<void>) {
    try {
      setNotice("");
      await f();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  useEffect(() => {
    setPicture(false);
    if (v.current) {
      v.current.srcObject = media;
      if (media)
        void v.current.play().catch(() => setNotice("请点击播放器继续播放"));
    }
  }, [media, live]);
  useEffect(() => {
    if (v.current) {
      v.current.volume = volume;
      v.current.muted = muted;
    }
  }, [volume, muted, live]);
  useEffect(() => {
    const list = async () =>
      outputs(
        (await navigator.mediaDevices.enumerateDevices()).filter(
          (d) => d.kind === "audiooutput",
        ),
      );
    void list().catch(() => {});
    navigator.mediaDevices.addEventListener("devicechange", list);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", list);
      clearTimeout(timer.current);
      attempt.current?.abort();
      const link = pending.current;
      pending.current = null;
      link?.close();
      void window.studio.pin(false);
    };
  }, []);
  const host = session?.room?.host || "",
    s = session?.samples.get(host),
    state = session?.states.get(host);
  useEffect(() => {
    if (live) wake();
  }, [live]);
  function wake() {
    showControls(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => showControls(false), 2700);
  }
  return (
    <main>
      <div className="title">
        <div>
          <span className="eyebrow">观众播放器</span>
          <h1>
            {live
              ? hasPicture || quality === "仅音频"
                ? "正在观看"
                : "已进入直播间"
              : "加入直播"}
          </h1>
        </div>
        <button
          disabled={busy && !attempt.current}
          onClick={() =>
            void run(async () => {
              setBusy(true);
              try {
                attempt.current?.abort();
                await session?.close();
                exit();
              } finally {
                setBusy(false);
              }
            })
          }
        >
          {live ? "退出房间" : "返回首页"}
        </button>
      </div>
      {notice && (
        <div role="status" className="notice">
          {notice}
        </div>
      )}
      {!live && answer && pending.current && (
        <DirectProgress link={pending.current} />
      )}
      {!live ? (
        <form
          className="panel join"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || answer) return;
            setBusy(true);
            void run(join).finally(() => setBusy(false));
          }}
        >
          <h2>选择加入方式</h2>
          <div className="tabs">
            <button
              type="button"
              aria-pressed={!directMode}
              disabled={busy}
              onClick={() => {
                cancelDirect();
                setDirectMode(false);
                setNotice("");
              }}
            >
              直播间链接或房间号
            </button>
            <button
              type="button"
              aria-pressed={directMode}
              disabled={busy || directMode}
              onClick={() => {
                setDirectMode(true);
                setNotice("");
              }}
            >
              直连邀请
            </button>
          </div>
          {answer ? (
            <>
              <Field label="发回房主的应答">
                <textarea
                  readOnly
                  value={answer}
                  onFocus={(e) => e.target.select()}
                />
              </Field>
              <button
                type="button"
                onClick={() => {
                  cancelDirect();
                  setNotice("");
                }}
              >
                取消直连
              </button>
            </>
          ) : (
            <>
              {directMode ? (
                <Field label="房主的直连邀请">
                  <textarea
                    required
                    maxLength={32768}
                    value={invitation}
                    onChange={(e) => setInvitation(e.target.value)}
                    placeholder="粘贴房主发来的 LB1-I. 邀请"
                  />
                </Field>
              ) : (
                <Field label="直播间链接或房间号">
                  <input
                    autoFocus
                    required
                    maxLength={1024}
                    value={room}
                    onChange={(e) => roomNo(e.target.value)}
                    placeholder="粘贴直播间链接，或输入房间号"
                  />
                </Field>
              )}
              <Field label="观众昵称">
                <input
                  maxLength={32}
                  required
                  value={name}
                  onChange={(e) => nickname(e.target.value)}
                />
              </Field>
              <Field label="房间密码">
                <input
                  maxLength={128}
                  type="password"
                  value={pw}
                  onChange={(e) => password(e.target.value)}
                  placeholder="无密码可留空"
                />
              </Field>
              <button disabled={busy} className="primary full">
                {busy
                  ? "正在准备连接…"
                  : directMode
                    ? "生成并复制应答"
                    : "进入房间"}
              </button>
            </>
          )}
        </form>
      ) : (
        <>
          <div
            className="player"
            ref={stage}
            onMouseMove={wake}
            onFocus={wake}
            onMouseLeave={() => {
              if (media) showControls(false);
            }}
          >
            <video
              ref={v}
              autoPlay
              playsInline
              onLoadedData={(e) => setPicture(e.currentTarget.videoWidth > 0)}
              onResize={(e) => setPicture(e.currentTarget.videoWidth > 0)}
              onClick={() => {
                wake();
                void v.current?.play();
              }}
            />
            {(!hasPicture || quality === "仅音频" || state === "连接失败") && (
              <div className="overlay">
                {quality === "仅音频"
                  ? "仅音频播放"
                  : state === "已连接"
                    ? "媒体已连接，等待首帧"
                    : state === "连接失败"
                      ? "媒体连接失败"
                      : "等待直播画面"}
              </div>
            )}
            <div className={"player-controls " + (!controls ? "hidden" : "")}>
              <Field label="接收画质">
                <select
                  value={quality}
                  onChange={(e) => {
                    const value = e.target.value as Quality;
                    void run(async () => {
                      await session!.send({ t: "quality", value });
                      q(value);
                    });
                  }}
                >
                  {qualityList.map((i) => (
                    <option key={i}>{i}</option>
                  ))}
                </select>
              </Field>
              <button onClick={() => mute(!muted)}>
                {muted ? "取消静音" : "静音"}
              </button>
              <input
                aria-label="播放音量"
                type="range"
                min="0"
                max="1"
                step=".01"
                value={volume}
                onChange={(e) => vol(+e.target.value)}
              />
              <button
                aria-pressed={pin}
                onClick={() =>
                  void run(async () => {
                    await window.studio.pin(!pin);
                    top(!pin);
                  })
                }
              >
                置顶
              </button>
              <button
                disabled={
                  !media ||
                  quality === "仅音频" ||
                  !document.pictureInPictureEnabled
                }
                onClick={() =>
                  void run(async () => {
                    if (document.pictureInPictureElement)
                      await document.exitPictureInPicture();
                    else await v.current!.requestPictureInPicture();
                  })
                }
              >
                画中画
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    if (document.fullscreenElement)
                      await document.exitFullscreen();
                    else await stage.current!.requestFullscreen();
                  })
                }
              >
                全屏
              </button>
            </div>
          </div>
          <div className="toolbar">
            <span>
              房间 {session!.room!.room} ·{" "}
              {state === "已连接" ||
              (state === "正在协商" && s?.route === "探测暂无响应")
                ? s?.route || state
                : state}{" "}
              · {session!.signal}
            </span>
            {state === "连接失败" && (
              <button
                onClick={() => void run(() => session!.send({ t: "restart" }))}
              >
                重新协商
              </button>
            )}
            <button onClick={() => showDiag(!diag)}>连接诊断</button>
          </div>
          {!hasPicture && quality !== "仅音频" && s?.iceProgress && (
            <p role="status" className="notice">
              {s.iceProgress}
            </p>
          )}
          <div className="panel output">
            <Field label="播放设备">
              <select
                value={sink}
                onChange={(e) => {
                  const id = e.target.value;
                  void run(async () => {
                    await v.current!.setSinkId(id);
                    setSink(id);
                  });
                }}
              >
                <option value="">默认输出设备</option>
                {devices
                  .filter((d) => d.deviceId && d.deviceId !== "default")
                  .map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || "输出设备 " + (i + 1)}
                    </option>
                  ))}
              </select>
            </Field>
            {"selectAudioOutput" in navigator.mediaDevices && (
              <button
                onClick={() =>
                  void run(async () => {
                    const device = await (
                      navigator.mediaDevices as MediaDevices & {
                        selectAudioOutput(): Promise<MediaDeviceInfo>;
                      }
                    ).selectAudioOutput();
                    await v.current!.setSinkId(device.deviceId);
                    outputs(
                      await navigator.mediaDevices
                        .enumerateDevices()
                        .then((ds) =>
                          ds.filter((d) => d.kind === "audiooutput"),
                        ),
                    );
                    setSink(device.deviceId);
                  })
                }
              >
                选择其他设备
              </button>
            )}
          </div>
          {diag && (
            <Diagnostic
              samples={s ? [{ name: "接收端", s }] : []}
              exportLog={() =>
                void run(async () => {
                  await window.studio.exportLog(session!.history);
                })
              }
            />
          )}
        </>
      )}
    </main>
  );
}
