# 邀请同事

[English](invite.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给已经有看板、想让别人参与其中一部分的人。照做以后，同事在自己的电脑上，用自己的 Agent 和账户工作，只看得到你给他的分区，而你随时可以结束。我们用两台 Mac 在私有网络里走过这些步骤。

## 1. 开一个入口

到现在为止，外面谁也连不上你的看板。如果两台电脑在同一个网络里，写上你这台的地址（默认直接监听 `tls://` 地址中的端口；只有在需要端口转发到不同本地端口时才加 `--port`）：

```sh
swarm public on tls://192.168.1.20:4725 --bind 192.168.1.20
```

如果不在同一个网络，就用 Cloudflare Tunnel 或 Tailscale Funnel 之类的隧道，指向公网入口端口（默认为 `127.0.0.1:4725`，不要指向本地端口 `SWARM_PORT`），再写上隧道的地址。需要成员通过浏览器访问网页时加上 `--pages`，挂在 Cloudflare Tunnel 后面时加上 `--from-header cf-connecting-ip`，让限流按访客真实地址分别计数（在开启 TUN 代理的 macOS 上，给 `cloudflared` 配上 `protocol: http2` 与 `edge-ip-version: "4"`）：

```sh
swarm public on wss://swarm.example.org/line --pages --from-header cf-connecting-ip
swarm public show
```

```text
open: true
at: url: wss://swarm.example.org/line, pin: 525b5e8878ccf80b…
bind: 127.0.0.1
port: 4725
pages: true
guests: false
```

只有受邀的设备能连上 `/line`，每台设备有自己的密钥，内容全程端到端加密，提供隧道的一方什么也看不到。不想从外面打开网页就去掉 `--pages`。开启 `--pages` 后，可以用一次性手机链接登录（有效期五分钟，登录后浏览器会话 Cookie 有效 30 天）：

```sh
swarm open --phone
swarm open --phone --svg
```

## 2. 写邀请

```sh
swarm member invite mara --zone harbour --right work
```

```text
swarm join swarm1-UlteiHjM…
```

用你信得过的方式把这一行发给她。它只能用一次，两天内有效。加上 `--confirm` 时，她的设备在 `swarm join` 后会等待确认并显示六位数字；你在服务器上运行 `swarm member allow mara.laptop 150405`（带空格也可），或在网页的**团队** → **成员与设备**里输入这六位数字放行：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/invited-zh-dark.webp">
    <img src="../assets/steps/invited-zh-light.webp" alt="“邀请成员”的窗口：名字是 iris，分区是无障碍路线，权限是工作，两天内有效，并勾选了首台设备要核对六位数字才能进入。" width="584">
  </picture>
</p>

| 权限 | 她在这个分区里可以做什么 |
| --- | --- |
| see | 查看 |
| say | 还可以写消息 |
| work | 还可以领取、添加、交付任务以及在分区内作决定 |
| lead | 还可以分派工作、跨分区作决定和修改计划 |
| admin | 还可以授予权限和修改设置 |

## 3. 她加入

在她的电脑上装好 Orbit Swarm 后执行（如果她先前运行过不带参数的 `swarm`，先用 `swarm down` 停掉空看板即可加入；如果要保留自己的独立看板，则用单独的 `SWARM_ROOT` 目录运行以下命令）：

```sh
swarm join swarm1-UlteiHjM… --name laptop
swarm up
swarm zone list
```

```text
Joined as mara.laptop. Start with swarm up.
the board: http://127.0.0.1:4724/; sign in with swarm open
harbour  open    0/—  0  海港地图
```

她的看板上只有一个分区，即使你那边有十个。她按[接入你的 Agent](connect.zh-CN.md)接入自己的 Agent，并可用 `swarm member budget '$20'` 设定自己的每日消费上限。她随时可以用 `swarm server show` 和 `swarm me` 查看连接与当前身份。她添加的任务马上出现在你的看板上，由她的 Agent 在她的电脑上完成，费用从她的账户里出。如果她需要在可见分区申请更高权限，可以运行 `swarm member request lead --zone harbour`，管理员会在**待你处理**里直接允许或拒绝，答复也会私密送回她自己的**待你处理**。

## 4. 看看谁能做什么

```sh
swarm member list
swarm member who harbour
swarm member grant mara lead --zone harbour
```

```text
user  open  user
mara  open  mara
```

分区里的每个人都可以用 `swarm member list` 查看看板主人和同分区的同事。`swarm member who harbour` 面向分区负责人（查看名单与级别）和管理员（查看完整授权记录）。

网页上在**团队**里，分区和成员并排列出：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/rights-zh-dark.webp">
    <img src="../assets/steps/rights-zh-light.webp" alt="项目的各个分区，写明协调员和未完成的任务数，以及林曼和西奥在每个分区能做什么：工作、发言，或者什么也看不到。" width="788">
  </picture>
</p>

## 5. 结束

```sh
swarm member cut mara "测绘已经结束"
swarm public off
```

第一行会立即断开她的设备并把你的原因传给她的设备；她本机的 Agent 和登录状态都会保留，她在停掉看板后运行 `swarm down` 和 `swarm server leave` 即可解绑并接受新的邀请。她已经读过的内容收不回来，她交上来的成果留在你这里。第二行对所有人关闭入口。在网页上，也是在**成员与设备**里操作：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/cut-zh-dark.webp">
    <img src="../assets/steps/cut-zh-light.webp" alt="成员列表，写明每个人在哪个分区能做什么、在几台设备上登录；下面是林曼的设备，她的笔记本旁边有“移除”按钮，她的名字旁边有“移除林曼”按钮。" width="868">
  </picture>
</p>

分区和权限怎样起作用、线路断开时会怎样，见 [Wiki 第 7 章](../wiki/07-people-and-machines.zh-CN.md)。
