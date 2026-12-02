# 联播 Studio

面向 Windows 11 x64 的私人桌面直播工具。一台电脑充当房主，最多五名观众使用同一客户端，通过直播间链接或房间号观看。支持显示器、窗口、矩形区域和独立的系统／进程音频。默认严格 P2P，媒体由 WebRTC 加密传输。

## 安装及首次直播

在 [GitHub Releases](https://github.com/Renoumi/lianbo-studio/releases/latest) 下载 **Lianbo-Studio-Setup-0.1.4-x64.exe**，按安装向导完成当前用户安装。本地构建后也可直接运行 `release/win-unpacked/Lianbo Studio.exe`，并保留整个目录。

1. 保留默认网络设置。同一局域网内可用房间号加入，跨网络可用直播间链接加入。
2. 房主点击「创建直播」，选择显示器或窗口。选择显示器后可以勾选「仅直播选定区域」，在缩略图上拖出矩形、移动选区、拖动右下角缩放，也可直接输入物理像素坐标。
3. 音频初始为关闭。可选择默认系统输出、具体扬声器／耳机，或指定程序的进程树。进程列表包含 PID，区分同名程序时可对照 Windows 任务管理器。「应用并预览」显示实际采集画面。预览在本机静音以避免反馈。
4. 在「编码」设置输出边界、帧率、最大码率及可用编码器。直播期间点击「应用编码设置」即可提交变更。选择软件编码后需重新启动客户端。清晰文字适合文档，运动流畅适合游戏和视频。
5. 在「房间」设置可选密码、观众上限及自定义房间号。点击「开始直播」。同一局域网内，观众在「加入直播」输入房间号、昵称和可选密码。
6. 房主开播后在「房间」选择观众可访问的房主 IP，点击「复制直播间链接」。同一局域网或自建虚拟网选对应的网卡地址。跨公网可用可达的公网 IPv6，或已将房间和媒体端口映射到房主的公网 IPv4。观众在「加入直播」粘贴链接即可，设有密码时需填写密码。[网络与端口](docs/DEPLOYMENT.md)

播放器可调整画质、音量、输出设备、置顶、画中画与全屏。控制栏在播放时自动隐藏，移动鼠标或键盘聚焦即可显示。房主可暂停／恢复、改换已选来源、移出观众或禁止新观众。窗口关闭或最小化后，请恢复目标窗口或选择新的目标，再点击「应用并预览」。音频源丢失时，重新选择并应用。结束直播会销毁房间并释放采集轨道和原生助手。

## 网络及性能

- 默认按每名观众建立独立直连，房主需要承担各路实发码率之和。公网上若无法打洞，可自行部署 TURN，并由双方在入房前明确许可。未许可时连接失败会显示在界面上。
- 观众的画质指令仅调整对应 Sender。「原画」使用房主上限。自动模式按该连接的测量值选档。「仅音频」停发该观众的视频。诊断面板显示协商结果和实测码率、尺寸、FPS、ICE 类型、RTT 等。具体测试条件、测得延迟与待验项目见[实际测试报告](docs/TEST_REPORT.md)。
- 导出的 JSON 使用统计白名单。房间号、昵称、进程名、目标窗口、IP、房间密码、令牌及 SDP 均不写入导出文件。主题、编码、昵称和网络地址保存在本地。房间密码和 TURN 密钥仅保存在内存。
- 默认 IP 直连链接将房间消息和音视频直接发给房主或观众，这条路径使用两端的网络地址，无需公共信令、STUN 或 TURN。旧版公共信令链接保留在「其他方式」中。

房主使用 SakuraFrp 等端口隧道时，在「房间」填写节点公网 IP，勾选「使用 SakuraFrp 等端口隧道」，填入两条隧道的公网 TCP 和 UDP 端口。UDP 隧道的本地目标默认是 `127.0.0.1:43920`。复制新链接后，0.1.3 及以上版本的观众即可粘贴入房。节点会转发加密媒体并使用隧道流量。[隧道配置](docs/DEPLOYMENT.md)

## 开发与构建

需要 Windows 11 x64、Node.js 24 LTS（含 npm）、现代 x64 MinGW-w64（含 Windows Graphics Capture、WRL、WASAPI 头文件）。本项目在 Win11 Build 26200 上构建。将 `g++` 加入 PATH，或在 PowerShell 设置 `$env:CXX='C:\路径\bin\g++.exe'`。

```powershell
npm ci
npm run native
npm run build
npm start
```

`npm run dev` 依次编译原生助手、构建本地页面并启动桌面端。生产和开发均使用受限的本地 app:// 源。无需安装全局 Electron。本次开发机另保留了工作区内的 npm CLI，在当前 Codex 环境可直接运行 `node .tools/npm/bin/npm-cli.js run build` 或 `node .tools/npm/bin/npm-cli.js start`。首次安装 Electron 可能需要网络下载运行时。

```powershell
npm test
npm run e2e
npm run pack
npm run pack:signal
```

Windows 安装包和独立信令发布包写入 `release`。原生助手在 `build/native`，渲染资源在 `dist`。信令开发入口为 `npm run signal`。JS/TS/CSS 使用 `npm run format` 格式化。

## 测试入口

| 命令 | 验证内容 |
| --- | --- |
| `npm test` | 真 WebSocket 房间协议、权限、限流、恢复超时、LAN 发现及 TLS 指纹 |
| `npm exec -- electron tests/rtc-probe.cjs` | 实际捕获 OS 测试窗口、裁剪、协商及接收端动态缩放 |
| `python tests/audio-probe.py` | 两个独立播放进程同时发声，对照默认设备与指定进程 PCM 频谱 |
| `node tests/capture-controls.cjs` | 显示器物理像素选区、WGC 隐藏光标、指定输出设备采集与 STUN 探针 |
| `npm run e2e` | 独立房主及观众进程、解码、音频能量、独立画质、控制、断线恢复及回收 |
| `node tests/direct-invite.cjs` | 独立客户端通过剪贴板交换直连邀请，验证密码、实际出画、ICE、画质和结束直播 |
| `$env:LIANBO_ADDRESS='1'; node tests/direct-invite.cjs` | 禁用外部 HTTPS 与远端 mDNS 候选，核对 IP 链接、选中 UDP 端口以及观众实际解码 |
| `$env:LIANBO_LINK='1'; node tests/direct-invite.cjs` | 两个 Windows 客户端通过公共联机服务自动入房并验证首帧、画质、下播。加设 `LIANBO_BLOCK_MEDIA=1` 可验证媒体被阻断时仍能入房 |
| `node tests/caddy-gateway.cjs` | 通过 Caddy 建立真实 WSS 连接并建房，需要 `CADDY_EXE` 或 PATH 中的 caddy |

桌面集成测试会短暂打开测试窗口，并播放低音量测试音。使用单独的临时配置目录。可设置 `VIEWERS=5` 增加观众，`LIANBO_EXE` 指向打包版，`LIANBO_LAN=1` 使用内置发现，`LIANBO_PROCESS=1` 改用测试窗口进程树音频，`LIANBO_IMPAIR=1` 在独立回环 TURN 测试服务前注入 UDP 丢包（需配置 LIANBO_TEST_TURN_URL、LIANBO_TEST_TURN_USER、LIANBO_TEST_TURN_PASSWORD）。设置 `LIANBO_SOAK_SECONDS=1800` 可采集持续运行数据。本次实测产物与 JSON 位于 `artifacts`。

[架构](docs/ARCHITECTURE.md) · [协议](docs/PROTOCOL.md) · [部署](docs/DEPLOYMENT.md) · [实际测试](docs/TEST_REPORT.md) · [已知问题](docs/KNOWN_ISSUES.md) · [路线图](docs/ROADMAP.md)
