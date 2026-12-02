# 部署独立信令与可选 TURN

## 同一局域网

客户端默认使用局域网自动发现。房主创建房间时才启动内置 WSS 服务，并在 UDP 43917 上响应指定房间号的 IPv4 组播查询。允许联播在 Windows 防火墙的专用网络中通信。无线客户端隔离、访客网络、VPN 或禁用组播的交换机会影响发现。局域网发现依赖可信网络，旁听者或同网段恶意设备可能伪造发现回复。共享公网服务器模式使用系统信任的 TLS 证书。

## 跨网络免部署直连

保留客户端默认网络设置。房主开播后，在「房间」生成直连邀请并发给观众。观众在「加入直播 → 直连邀请」粘贴邀请、填写房间密码（如有），生成应答并发回。房主粘贴应答并点击「确认直连」。每份邀请对应一位观众。尚未确认的邀请十分钟后失效；关闭客户端或结束直播也会使邀请失效。交换内容包含临时连接凭据及网络候选地址，适合通过私聊发送。

应用默认使用 STUN 发现公网映射。连接需要两端之间有可用的直接网络路径。若需要跨网络只输入房间号，或者网络条件要求中继，可按下面的说明配置公网信令和可选 TURN。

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
