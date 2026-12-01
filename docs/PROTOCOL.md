# 信令协议 v1

客户端与服务端通过 `/signal` 交换 UTF-8 JSON 文本。所有操作以字符串字段 `t` 标识。每个套接字最多关联一个成员，每个成员只属于一个房间。房主是 offerer，观众是 answerer。服务以套接字绑定的身份推导发件人。

## 入房及管理

| 客户端消息 | 字段 | 服务端行为 |
| --- | --- | --- |
| create | room、name、password、limit、relay | 空 room 自动生成 8 位数字。自定义房间号归一为大写。成功后绑定房主 |
| join | room、name、password、relay | 校验房间、密码、锁房状态及容量，预留观众席位 |
| resume | token | 在保留期内恢复同一成员，替换旧连接 |
| settings | limit、locked | 仅房主可设置。limit 为 1 至 5，降低上限前需移出超额观众 |
| kick | to | 仅房主可将本房间观众移出，立即撤销其恢复令牌 |
| quality | value | 仅影响该观众，服务保存偏好并同步给房主 |
| leave | 无 | 观众离开。房主离开时销毁整个房间 |

局域网模式在建房前查询可见的同号房间。若加入时发现多个不同证书响应同一房间号，会要求房主更换号码。

房间号允许 4–32 个英文字母、数字、短横线和下划线。昵称 1–32 个字符，房间密码最多 128 个字符。房间密码以带服务随机密钥及房间上下文的 HMAC 摘要保存在内存，比较使用恒时函数。每次加入获得独立随机 UUID 与 32 字节随机恢复凭据。

```json
{"t":"create","room":"","name":"房主","password":"","limit":5,"relay":false}
```

服务端以 `welcome` 返回 id、token 及 state。state 包含 room、host、limit、locked、members。每个 member 包含 id、name、online、relay、quality。后续房间更新直接以 `t:"state"` 加上述字段广播。恢复凭据只交给对应客户端。成员名不作为权限依据。已断开信令的观众席位在宽限期内保留，名单区分在线与重连。

## 协商与结束

| 消息 | 方向与内容 |
| --- | --- |
| sdp | 客户端发送 to、desc（type、sdp）。服务校验房主 offer／观众 answer，转发 from、desc |
| ice | 客户端发送 to、ice。仅允许同一房间的房主和观众间互传。ice 包含 candidate、sdpMid、sdpMLineIndex 及可选 usernameFragment |
| restart | 观众请求房主对该连接重新协商，房主也可按连接状态自行启动 |
| error | 操作被拒，message 为可显示的原因 |
| ended | 房主结束、被移出、离开或恢复凭据失效，reason 为原因 |

允许的观众画质为原画、超清、高清、标清、流畅、自动、仅音频。房主通过双方成员的 relay 字段决定每条连接是否许可 TURN。恢复后以最新名单重新核对 PeerConnection。早到或新 ICE 代的候选按代暂存，避免加入错误的描述。

服务只接受文本帧，单消息上限 80 KiB，SDP 上限 65536 字符。每 IP 的入房尝试、连接数请求和消息数分别限流。正常关闭和心跳丢失均触发资源回收。超过写缓冲上限的慢客户端会被断开。服务输出只包含启动状态和错误类别。密码、令牌、SDP 与 ICE 地址均不进入诊断导出。
