import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Host } from "./Host";
import { Viewer } from "./Viewer";
import { defaultNet, NetworkSettings, save, stored } from "./settings";
import "./studio.css";
function App() {
  const [page, setPage] = useState<"home" | "host" | "viewer">("home"),
    [settings, open] = useState(false),
    [net, setNet] = useState(() => ({
      ...stored("network", defaultNet),
      allowRelay: false,
      credential: "",
    }));
  const [theme, setTheme] = useState(localStorage.getItem("theme") || "dark"),
    [message, notice] = useState("");
  const exit = (s = "") => {
    notice(s);
    setPage("home");
  };
  return (
    <div id="shell" data-theme={theme}>
      <div className="shellbar">
        <div className="brand">
          <i aria-hidden="true">
            <b />
            <b />
            <b />
          </i>
          联播 <em>Studio</em>
        </div>
        <div className="actions">
          {page === "home" && (
            <button onClick={() => open(true)}>网络设置</button>
          )}
          <button
            onClick={() => {
              const t = theme === "dark" ? "light" : "dark";
              setTheme(t);
              localStorage.setItem("theme", t);
            }}
          >
            {theme === "dark" ? "浅色模式" : "深色模式"}
          </button>
        </div>
      </div>
      {page === "host" ? (
        <Host net={net} exit={exit} />
      ) : page === "viewer" ? (
        <Viewer net={net} exit={exit} />
      ) : (
        <main className="home">
          {message && (
            <div className="notice" role="status">
              {message}
            </div>
          )}
          <div className="home-title">
            <h1>私人直播间</h1>
            <p>分享你的桌面，或粘贴直播间链接观看。</p>
          </div>
          <div className="cards">
            <button
              className="entry host"
              onClick={() => {
                notice("");
                setPage("host");
              }}
            >
              <span className="monitor-icon" aria-hidden="true">
                ↑
              </span>
              <h2>创建直播</h2>
              <p>选择屏幕、窗口或区域，邀请观众加入。</p>
              <strong>
                进入房主工作台 <b>→</b>
              </strong>
            </button>
            <button
              className="entry viewer"
              onClick={() => {
                notice("");
                setPage("viewer");
              }}
            >
              <span className="monitor-icon" aria-hidden="true">
                ▷
              </span>
              <h2>加入直播</h2>
              <p>粘贴直播间链接，或输入局域网房间号。</p>
              <strong>
                打开播放器 <b>→</b>
              </strong>
            </button>
          </div>
          <footer className="home-foot">
            <span>
              <i /> {net.allowRelay ? "已允许 TURN 中继" : "严格 P2P 直连"}
            </span>
            <span>{net.url ? "自定义信令服务器" : "局域网自动发现"}</span>
          </footer>
        </main>
      )}
      {settings && (
        <NetworkSettings
          value={net}
          close={() => open(false)}
          apply={(n) => {
            setNet(n);
            save("network", {
              url: n.url,
              stun: n.stun,
              turn: n.turn,
              user: n.user,
            });
            open(false);
          }}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
