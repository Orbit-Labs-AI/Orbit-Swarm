# 邀请同事

[English](invite.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程通过局域网或隧道安全开放看板入口，签发一次性分区邀请码，在另一台机器上使用对方自己的 Agent 和账户加入，调整分区权限，并随时撤销访问。以下步骤已在私有网络中的两台 Mac 上完整验证。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 15 分钟 |
| 前置条件 | 一块运行中的所有者看板，以及另一台已安装 Orbit Swarm 的机器 |
| 上一篇 / 下一篇 | [回答与决定](answer.zh-CN.md) / [照看服务器](server.zh-CN.md) |

## 1. 开启公网入口

默认情况下看板仅接受本机连接。同一局域网内直接绑定本机地址（默认监听 `tls://` URL 中的端口；仅在路由器转发到不同本地端口时传 `--port`）：

```sh
swarm public on tls://192.168.1.20:4725 --bind 192.168.1.20
```

跨网络时，使用 Cloudflare Tunnel 或 Tailscale Funnel 指向公网入口端口（默认为 `127.0.0.1:4725`，切勿指向本地所有者端口 `SWARM_PORT`）。需要成员用浏览器访问网页时加上 `--pages`，位于 Cloudflare Tunnel 后时加上 `--from-header cf-connecting-ip` 以按访客真实地址独立限流（开启 TUN 代理的 macOS 上，给 `cloudflared` 配 `protocol: http2` 与 `edge-ip-version: "4"`）：

```sh
swarm public on wss://swarm.example.org/line --pages --from-header cf-connecting-ip
swarm public show
```

预期输出：

```text
公网入口已开启。
页面地址：https://swarm.example.org
连接地址：wss://swarm.example.org/line
已开启网页 · 禁止访客
```

> **内部机制：** 单个 TCP 监听端口通过嗅探首字节同时复用两种协议：`0x16` 进入双向 TLS 对等通道，其余进入 HTTP/1.1 并仅允许 `/line` 升级为 WebSocket。待完成握手限制为单地址 16 个、全局 128 个，超时 4 秒。`/line` 上的流量使用固定设备密钥端到端加密，隧道运营商无法读取载荷。

不需要从外部打开网页时去掉 `--pages`。开启 `--pages` 后，可生成 5 分钟有效的一次性手机登录链接（登录后会话 Cookie 有效 30 天）：

```sh
swarm open --phone
swarm open --phone --svg
```

## 2. 生成一次性邀请

签发限定单个分区与权限级别的邀请码：

```sh
swarm member invite mara --zone harbour --right work
```

预期输出：

```text
swarm join swarm1-UlteiHjM…
```

通过可信渠道发给对方。邀请码仅可使用一次，两天后失效。

> **内部机制：** 每段 `swarm1-` 邀请码打包了服务器的 32 字节 SHA-256 证书指纹、16 字节一次性密钥与服务器 URL。加入方直接校验服务器指纹，无需依赖外部证书颁发机构。

加上 `--confirm` 后，对方加入后会暂停并显示六位数字；你在服务器上运行 `swarm member allow mara.laptop 150405`（可带空格），或在网页的**团队** → **成员与设备**中核对放行：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/invited-zh-dark.webp">
    <img src="../assets/steps/invited-zh-light.webp" alt="“邀请成员”的窗口：名字是 iris，分区是无障碍路线，权限是工作，两天内有效，并勾选了首台设备要核对六位数字才能进入。" width="584">
  </picture>
</p>

| 权限 | 分区内允许的操作 |
| --- | --- |
| `see` | 只读查看 |
| `say` | 查看并发送消息 |
| `work` | 领取、添加和提交任务，并在分区内作决定 |
| `lead` | 分派工作、跨分区决策并修改计划 |
| `admin` | 授予权限并修改设置 |

## 3. 在同事的机器上加入

在同事的电脑上执行（若对方此前跑过空 `swarm`，先运行 `swarm down` 停止空看板；若对方需保留独立个人看板，请指定单独的 `SWARM_ROOT`）：

```sh
swarm join swarm1-UlteiHjM… --name laptop
swarm up
swarm zone list
```

预期输出：

```text
已作为 mara.laptop 加入。请运行 swarm up 启动。
看板地址：http://127.0.0.1:4724/；运行 swarm open 获取登录链接
harbour  open    0/—  0  海港地图
```

即使你的服务器有十个分区，她的看板上也只出现 `harbour`。她按[接入你的 Agent](connect.zh-CN.md)接入自己的 Agent，用 `swarm member budget '$20'` 设定个人每日预算，并可随时用 `swarm server show` 和 `swarm me` 检查状态。她添加的任务即时同步到你的看板，在她本机运行并消耗她的账户额度。

当她需要在可见分区申请更高权限时，运行 `swarm member request lead --zone harbour`。管理员会在**待你处理**收到通知及**允许** / **不允许**按钮，决定结果私密送回她的**待你处理**。

## 4. 查看与调整权限

列出成员、查看分区授权并提升权限：

```sh
swarm member list
swarm member who harbour
swarm member grant mara lead --zone harbour
```

预期输出：

```text
user  owner  user
mara  open  mara  harbour:work
```

分区内任何成员都能运行 `swarm member list` 查看所有者与同区同事。`swarm member who harbour` 向分区负责人显示名单与权限级别，向管理员显示完整授权来源。网页端可在**团队**查看同一矩阵：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/rights-zh-dark.webp">
    <img src="../assets/steps/rights-zh-light.webp" alt="项目的各个分区，写明协调员和未完成的任务数，以及林曼和西奥在每个分区能做什么：工作、发言，或者什么也看不到。" width="788">
  </picture>
</p>

## 5. 撤销访问并关闭入口

立即移除成员访问权限，并在不再需要外部连接时关闭公网入口：

```sh
swarm member cut mara "测绘已经结束"
swarm public off
```

移除成员会立即断开她的设备并送达撤销原因。她本机的 Agent 配置和登录状态保持不变；停掉看板后运行 `swarm down` 和 `swarm server leave` 即可解绑并接受新的邀请。她此前已读取的内容无法撤回，已提交的成果留在看板上。网页端同样在**成员与设备**中操作：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/cut-zh-dark.webp">
    <img src="../assets/steps/cut-zh-light.webp" alt="成员列表，写明每个人在哪个分区能做什么、在几台设备上登录；下面是林曼的设备，她的笔记本旁边有“移除”按钮，她的名字旁边有“移除林曼”按钮。" width="868">
  </picture>
</p>

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| `swarm join` 停在等待确认状态 | 邀请码创建时启用了 `--confirm` | 在所有者服务器执行 `swarm member allow <成员.设备> <六位数字>` |
| 隧道意外暴露了网页界面 | 开启了 `--pages` 或隧道指向了所有者端口 | 将隧道指向 `4725`（而非 `SWARM_PORT`），不需要外部网页时去掉 `--pages` |
| 同事因已有看板无法加入 | 默认 `SWARM_ROOT` 已存在看板 | 未使用的空看板先 `swarm down`；需保留旧看板则设置独立 `SWARM_ROOT` |
| 限流把所有访客算作同一地址 | 反向代理隐藏了客户端真实 IP | 加上 `--from-header cf-connecting-ip` 或对应的可信代理头 |

## 下一步

- **上一篇 / 下一篇：** [回答与决定](answer.zh-CN.md) / [照看服务器](server.zh-CN.md)。
- **架构原理：** [Wiki 第 7 章：人与机器](../wiki/07-people-and-machines.zh-CN.md)说明分区隔离、复制协议与断线恢复。
- **接口参考：** [命令清单](../commands.md)与[HTTP 地址](../http.md)。
