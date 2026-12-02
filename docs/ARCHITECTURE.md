# 架构与数据流

## 一对多直播

一名房主共享一组本地采集轨道，每名观众拥有独立的 RTCPeerConnection、音视频 Sender、ICE 状态与 RTCP 拥塞反馈。房主上行开销接近各观众实际码率之和，编码器数量与负载取决于 Chromium 和硬件能力。第一版限制为五名观众。

```mermaid
flowchart LR
    S[显示器或窗口] --> C[屏幕采集与裁剪]
    A[输出设备或进程树] --> W[WASAPI 本地 PCM]
    W --> M[AudioWorklet 与音量控制]
    C --> H[房主 WebRTC]
    M --> H
    H == DTLS-SRTP ==> V1[观众 1]
    H == DTLS-SRTP ==> V2[观众 2]
    H -. WSS .-> R[房间与信令]
    V1 -. WSS .-> R
    V2 -. WSS .-> R
```

跨网链接包含房间号、随机主题和房主临时公钥。每位观众与房主以 ECDH P-256 派生独立的 AES-GCM 密钥，经 ntfy.sh 的 HTTPS 发布和 SSE 订阅交换加密消息。发布时关闭消息缓存和移动推送。房主通过受限 IPC 把观众接入本机房间，沿用密码、人数和权限校验。房间接纳观众后，双方交换媒体 SDP 和 ICE 候选，每位观众使用一个 WebRTC 连接。媒体通路建立后，小型房间消息可走同一连接的 DataChannel。公网服务只处理联机消息。兼容旧版的手动邀请仍以单独的 DataChannel 完成入房。

## 模块

0.1.3 的 IP 直连链接携带房主地址、实际 TCP 端口、房间号及证书指纹，观众直接以 WSS 连接房主。双方对这名成员使用空的 ICE 服务列表。Electron 将本地媒体 UDP 端口限制为 43920–43951。观众保留房主原始候选，同时对其 host/UDP 候选在链接指定的 IP 上尝试相同端口。这使已路由的网络可以在无法解析远端 mDNS 名称时工作，也支持公网 IPv4 同端口映射。TLS 验证先于发送房间密码。

| 目录 | 职责 |
| --- | --- |
| apps/desktop | Electron 本地协议、受限 preload、原生进程管理、WSS 客户端、局域网发现与 React 界面 |
| apps/signaling | 房间、消息校验、会话恢复、容量、权限、限流和健康检查 |
| packages/protocol | 线协议校验、客户端类型和原生桥接接口 |
| packages/webrtc | 每观众独立的协商、编码控制、断线恢复、真实统计 |
| packages/capture | 视频源与区域变换、PCM 接入、音量及采集生命周期 |
| packages/native-windows | WASAPI Endpoint / Process Loopback、WGC、窗口存活检查及 GPU 计数器 |
| packages/ui | 视频预览、表单和统计面板 |
| tests | Windows 真采集探针、多进程播放器测试、协议测试与压力测试 |

## 从来源到发送轨道

默认视频路径由 Electron 枚举屏幕、窗口，再按房主选定的 ID 批准一次显示媒体请求。完整画面优先复用 Chromium 原生轨道，使用实际源尺寸计算保持比例的输出边界。区域模式把选定矩形画到画布，按视频帧回调产生输出轨道。区域选择器在单个显示器的缩略图上工作，坐标以该显示器的物理像素计量。通过每屏的 DIP 中心点匹配 Win32 EnumDisplayMonitors 返回的物理边界，避免从缩放比例反推奇数尺寸时的取整误差。客户端比较枚举尺寸与实际视频尺寸，发现不一致即暂停并要求重新选区。

第一轮探针发现，此版本 Chromium 会报告光标状态，但没有实现可用的 cursor 约束。隐藏光标时，客户端启动独立的 C++ WGC 助手，用 IGraphicsCaptureSession2 对所选目标禁用光标。显示器通过 Electron 的 DIP→物理坐标变换定位 HMONITOR，窗口通过 HWND 定位。助手按请求移交一个 BGRA 帧，渲染端消费完成后才申请下一帧。该路径有 GPU 回读和跨进程复制成本。窗口关闭、最小化或原生画面尺寸变化会触发提示。操作系统的捕获保护始终有效。[Electron 桌面采集](https://www.electronjs.org/docs/latest/api/desktop-capturer/) · [Windows Graphics Capture](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/screen-capture)

音频默认关闭。输出设备回环通过 IMMDevice 激活 IAudioClient。进程树模式通过 ActivateAudioInterfaceAsync 及 INCLUDE_TARGET_PROCESS_TREE 激活虚拟回环设备。Windows 音频引擎处理采样率转换，助手输出 48 kHz 双声道、有符号 16 位 PCM。AudioWorklet 使用有界缓冲吸收线程调度抖动，流经增益、分析器及 MediaStreamAudioDestinationNode。音频、视频使用同一发送同步组和 WebRTC 的 RTP/RTCP 时序。音频设备失效或目标进程退出会清除音频轨道，等待房主重新选择。没有麦克风采集入口。[微软进程回环示例](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) · [WASAPI 回环](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording)

## 编码、清晰度与诊断

源尺寸、裁剪尺寸、输出上界、实际编码尺寸与播放器 CSS 尺寸分别计算。自定义输出按给定矩形等比适配，源画面最多使用其原生尺寸。每名观众的画质选择经信令返回房主，修改其 Sender 的 maxBitrate、maxFramerate、scaleResolutionDownBy。仅音频将该观众的视频 encoding.active 置为 false。自动模式结合该连接的可用带宽、视频实发码率和丢包率，候选档位稳定六秒后调整。原画保留房主上限，所有档位均使用 WebRTC 拥塞控制。房主换源用 replaceTrack，换编码器时重新协商。[W3C WebRTC 规范](https://www.w3.org/TR/webrtc/)

诊断从选中 ICE candidate pair、codec、inbound/outbound RTP 以及 remote-inbound RTP 获取指标。码率按相邻采样的字节差与时间差计算。局域网标签要求选中 host/host 且有本地地址证据。公网映射候选表明使用了公网寻址，NAT 回环仍可能发生。地址被隐藏且无法判断时保留「直连（地址不可见）」。RTT 标为往返时间。界面显示 Electron 进程组 CPU。Windows PDH 提供数据时显示属于这些进程的最忙 GPU 编码／解码引擎利用率。未提供的字段显示横线。最近 600 条采样保存在内存，导出时按固定字段和值域过滤。[WebRTC Stats](https://www.w3.org/TR/webrtc-stats/)

## 安全与恢复

渲染端通过安全的 app://studio 本地源运行，启用 sandbox、contextIsolation、CSP 并关闭 Node 集成。主进程检查 IPC 调用来自当前顶层窗口，白名单控制命令、采集源与设备。信令 WebSocket 在主进程创建，以便在局域网模式校验发现的临时 TLS 指纹。公网使用系统证书链，仅回环开发地址允许明文 WS。STUN 只参与发现公网映射。TURN 在双方明确许可时加入本连接的 ICE 配置。端口由 WebRTC 自动分配。

WebSocket 中断后维持现有 PeerConnection 与采集。客户端退避重连并携带内存中的恢复令牌。服务保留掉线成员 90 秒，恢复时返回权威名单与画质状态。短暂 ICE 故障触发房主 ICE restart。显式退房和踢人立即撤销会话。销毁房间或超时会回收相关成员。服务器不接收 RTP，也没有混流、转码或录像组件。

## 工具链选择

沿用 Electron、React、TypeScript、Vite、WebRTC、Node.js/ws 和 electron-builder。独立主进程及服务入口采用可直接运行的 CommonJS，协议与媒体业务使用 TypeScript。原生组件通过静态链接的 MinGW-w64 x64 构建，以操作系统 COM 接口为边界，避免 Electron ABI 变化要求重编 Node 插件。后续开发其他平台时，可替换 preload 后的采集实现并复用房间协议和 WebRTC 模块。
