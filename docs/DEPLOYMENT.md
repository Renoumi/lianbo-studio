# 部署独立信令与可选 TURN

## 同一局域网

客户端默认使用局域网自动发现。房主创建房间时才启动内置 WSS 服务，并在 UDP 43917 上响应指定房间号的 IPv4 组播查询。允许联播在 Windows 防火墙的专用网络中通信。无线客户端隔离、访客网络、VPN 或禁用组播的交换机会影响发现。局域网发现依赖可信网络，旁听者或同网段恶意设备可能伪造发现回复。共享公网服务器模式使用系统信任的 TLS 证书。

## 无云 IP 直连（0.1.3 起）

房主开播，在「房间」选择观众可访问的 IP 并复制链接。观众在同版本客户端粘贴即可进房。房间凭链接内的临时证书指纹验证房主，建议通过私聊发送。音视频由 WebRTC 在两台电脑之间传输。

| 网络 | 房主填什么 | 需要可达的端口 |
| --- | --- | --- |
| 同一局域网或已打通的自建虚拟局域网 | 房主在该网络内的 IP | 界面显示的房间 TCP 端口及 UDP 43920–43951 |
| 双方都有 IPv6 | 房主可从外网访问的全局 IPv6 | 房主主机和路由器防火墙允许上述入站端口 |
| 房主路由器拥有公网 IPv4 | 路由器公网 IPv4 | 在房主路由器把上述 TCP 和 UDP 端口原号映射到房主电脑 |

房间默认 TCP 43918。如果端口已被另一房间占用，请以「房间」实际显示的端口为准。不同网络无法仅凭房主家里的 192.168.x.x 或 10.x.x.x 地址建立连接。可在房主路由器管理页查看 WAN IPv4；如果 WAN 地址也在私网或 100.64.0.0/10，需使上游网络提供可达路径。此方式不会改动路由器。能进房但收不到画面时，应单独检查房主的 UDP 范围。可参考 [Piik 的 IPv6、路由器与虚拟局域网说明](https://github.com/TNTcraftHIM/Piik/blob/main/docs/guide/network.zh-CN.md)。

## SakuraFrp 等 TCP／UDP 端口隧道

房主使用 0.1.4 或更新版本，在同一公网节点开启两条普通隧道。TCP 指向房主电脑的 `127.0.0.1` 和房间面板显示的 TCP 端口。UDP 指向同一台电脑的 `127.0.0.1:43920`。隧道客户端运行在房主电脑上。两个公网端口可以由节点分配。

开播后、观众加入前，在「房间」填写节点对观众开放的公网 IP，勾选「使用 SakuraFrp 等端口隧道」，照填节点的公网 TCP、UDP 端口。如果更改了隧道本地 UDP 端口，也要在房间面板填上相同的值。复制链接发给观众。0.1.3 及以上版本的观众均可使用该链接，无需安装隧道客户端。

房间连接使用邀请中的 TCP 端口。房主会在 WebRTC 协商时告诉观众正确的公网 UDP 端口，并通过 ICE 凭据将从本机隧道客户端收到的数据交给相应的观众连接。媒体通过节点时会消耗隧道流量。节点需同时支持房间的加密 WebSocket 与 UDP。

## 通过公共服务交换连接信息（可选）

需要公共信令时，0.1.3 房主在「房间 → 其他方式」中点击「复制公共联机链接」。观众在 0.1.2 或更新的客户端粘贴该链接，填写房主设置的密码（如有），点击「进入房间」。房主结束直播后链接失效。

两端需能访问 ntfy.sh。它传递端到端加密的入房及协商消息，音视频走双方的 WebRTC 连接。出现「已通过链接入房」时房主已接纳该观众。「正在观看」在视频出现后显示。若停在「等待直播画面」，查看下方两端候选类型与 ICE 探测响应计数。两端都有公网映射但响应持续为零时，可让一端换到另一条宽带或热点，再用同一链接加入。需要中继时可按下文部署自己的 TURN，并在两端明确许可后重开房间。

「手动交换邀请与应答」保留给旧版客户端。房主和每位观众各交换一次连接信息，使用此方式时仅尝试直连。

## 通过公网房间号加入

准备一台可从两端访问的 Linux 服务器，将自己的域名 A／AAAA 记录指向它，开放 TCP 80、443。安装带 Compose 的 Docker Engine。在源码根目录或独立信令压缩包的解压目录执行以下命令，把域名替换成自己的域名。

```sh
export SIGNAL_DOMAIN=live.example.com
docker compose -f deploy/compose.yaml config
docker compose -f deploy/compose.yaml up -d --build
curl -fsS "https://$SIGNAL_DOMAIN/health"
```

健康检查成功时返回 `{"ok":true}`。Caddy 自动申请并续期证书，将 `/signal` 的 WebSocket Upgrade 和 `/health` 转给私有容器端口 8787。证书保存在 Docker 卷中。两端在首页「网络设置」选择「自定义信令服务器」，填写 `wss://live.example.com/signal`。然后房主创建房间，观众输入同一房间号。房间号在所选服务内唯一。

```sh
docker compose -f deploy/compose.yaml logs --tail 80
docker compose -f deploy/compose.yaml down
```

单实例运行。服务把房间及恢复令牌保存在内存中，重启会清空房间。需要升级时先结束直播。部署文件仅把 80、443 暴露给公网。代理会覆盖客户端地址头，信令服务仅在受控反代后使用该头执行按 IP 限流。将信令进程单独暴露时移除 `TRUST_PROXY=1`。

## 使用 Node.js 独立运行

独立压缩包内附 `ws` 运行依赖。安装 Node.js 24 后执行以下命令即可运行。使用源码时，先运行 `npm ci --prefix apps/signaling`。

```sh
node apps/signaling/start.cjs
```

`HOST` 控制监听接口，`PORT` 默认为 8787。在 PowerShell 中使用 `$env:HOST='127.0.0.1'`。本机开发地址为 `ws://127.0.0.1:8787/signal`。公网需要接入受信任的 WSS 反向代理。服务器只需要 Node.js，可独立于桌面客户端和图形会话运行。部署文档中的 `example.com` 是占位域名。

## 单独部署 TURN

严格 P2P 默认开启。当运营商 NAT 或防火墙阻止直连时，界面会显示重连或连接失败。若房主和观众都同意使用中继，可使用现有 TURN 服务或在独立 Linux 主机上运行 coturn。

1. 将 `deploy/turn/turnserver.conf.example` 复制为同目录的 `turnserver.conf`。将 realm 设为自己的域名，设置 `user=账号:强随机密码`，限制该文件读取权限。部署在 NAT 后时配置 `external-ip=公网IP/内网IP`。
2. 在防火墙开放 TCP/UDP 3478 及 UDP 49160–49260。示例配置使用 Linux host 网络，禁止中继到回环、私有地址及组播目的地。
3. 运行 `docker compose -f deploy/turn/compose.yaml up -d`。独立的信令 Compose 不会启动 TURN。
4. 房主与需要中继的观众分别在网络设置中勾选 TURN 并填写地址，例如 `turn:turn.example.com:3478?transport=udp`，以及各自有效的账号、密码。需要 TCP 时可增加 `?transport=tcp`。已有 TLS TURN 服务也可填写 `turns:` 地址。内置示例只配置了 UDP/TCP。
5. 两端重新建房／加入，查看连接诊断中的选中候选类型。在其中一端出现 `relay` 时显示「TURN 中继」。许可中继后仍由 ICE 选择可用路径。中继会产生额外带宽开销，WebRTC 保持 DTLS-SRTP 加密。

客户端每次启动默认关闭 TURN，仅在本次运行内保留 TURN 密钥。可在网络设置中清空 STUN 地址，以便在不访问外部 STUN 服务的局域网内使用。

配置依据见 [Caddy WebSocket 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)、[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https) 和 [coturn 官方工程](https://github.com/coturn/coturn)。
