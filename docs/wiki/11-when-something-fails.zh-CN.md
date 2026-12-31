# 11. 出了问题怎么办

[English](11-when-something-fails.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给现在就遇到问题的人。先执行第一条命令；没有帮助的话，在表里找你的情况。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/operations-zh-dark.webp">
    <img src="../assets/plates/operations-zh-light.webp" alt="两个窗口。上：Codex、Claude Code 和 Pi，各有几个 Agent 在工作，从启动到跨会话记忆七个步骤都已试通。下：一个故障，渡轮测试大约每二十次失败一次，已持续 34 分钟，已经安排修复，旁边列出受影响的任务和 Agent。" width="100%">
  </picture><br>
  <em>连接了什么、正在修什么。</em>
</p>

```sh
swarm doctor
```

它检查电脑、程序、文件夹、服务器、看板和备份，不改动任何东西，并为发现的每个问题写明怎么解决。`swarm doctor --install --fix` 会修复可以放心修复的问题。

| 你看到 | 原因 | 怎么办 |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` 不在 `PATH` 里 | `export PATH="$HOME/.local/bin:$PATH"` |
| Port 4724 is already in use | 另一块看板或别的程序占用了端口 | `SWARM_PORT=4725 swarm up` |
| The hub was stopped | 有人执行过 `swarm down` | `swarm up` |
| No agent program is signed in | 没有能做这个任务的 Agent | 登录以后执行 `swarm connect` |
| 任务一直不开始 | 它的页面写明了原因 | `swarm dispatch show T34` |
| 一个 Agent 很久没有动静 | 它在等你，或者在等账户 | `swarm notice list`、`swarm agent show ada` |
| 全都停着 | 有人让一切停下了 | `swarm halt list`、`swarm halt --off` |
| 一条消息被扣下 | guard 认为它可疑 | `swarm guard list`，再决定放行或丢弃 |
| 网页说你的权限已经结束 | 链接用过了，或者权限被收回 | `swarm open` 生成新的链接 |
| `the member line is offline` | 连不上服务器，或者你的设备被断开 | 问邀请你的人 |
| 更新以后网页还是旧的 | 浏览器还留着旧的网页 | 重新加载 |
| 经隧道访问返回 `403` 或 `404` | 隧道指到了本地 `SWARM_PORT` 而不是 `public on` 端口 | 把隧道指向 `swarm public show` 显示的端口 |
| 不同的外部访客共用同一个 `429` 限流 | 环回隧道后未配置 `--from-header` | 重新开启并加上 `--from-header cf-connecting-ip`（或对应代理头） |
| `no bubblewrap (bwrap) on this machine`，或者 `cannot create an isolated namespace` | 这台 Linux 上没有供 Agent 和测试使用的隔离 | 见 [Linux 上的隔离](#linux-上的隔离) |
| `the system's keychain is locked or missing` | 没有桌面的电脑上没有钥匙串 | `swarm key add anthropic --store file` 把密钥存进只有你能读的文件 |
| 手机扫码提示已过期 | 手机登录码一次有效、五分钟后过期 | 用 `swarm open --phone` 重新生成 |

## 服务器自己发现的故障

连接断开，账户用完，硬盘满了，测试时好时坏：每个原因，服务器只记一次；再试一次有用的，它自己重试；属于你项目里的错误，就派 Agent 去修。只有别人都无能为力时才会通知你。

```sh
swarm trouble list
swarm trouble add "渡轮公司的网页返回空白" --thing ferry-office --zone harbour
swarm trouble note 1 "从今天早上开始，旧地址还能用。"
swarm trouble close 1 "他们修好了"
```

想从需求一直查到结果，或者看最近一小时发生了什么：

```sh
swarm log trace T32
swarm log list --since 1h
```

```text
#92  14:13  core  The hub returned “Double the scale” for correction: unit.
#91  14:13  core  Round 1 of “Double the scale” ended.
#90  14:13  core  Some conditions are not met.
```

## Linux 上的隔离

在 Linux 上，Agent 和测试都在 `bubblewrap` 里运行，并放进你的 systemd 用户会话中的一个单元，内存也由它限制。缺少其中任何一个，它们都不会启动，任务的页面会写明原因。Debian 12 只要装上这个软件包：

```sh
sudo apt install bubblewrap
```

Ubuntu 24.04 默认不允许程序自己建立这样的隔离。下面这份 AppArmor 配置只对 `bubblewrap` 放行：

```sh
sudo tee /etc/apparmor.d/bwrap > /dev/null <<'END'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
END
sudo systemctl reload apparmor
```

## 报告 Orbit Swarm 的故障

命令回答“这是程序内部缺陷。”（英文环境下为“this is a defect of ours”）时，确实是我们的错误。请提交 [Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues)，并附上下面这条命令的输出，里面没有文字内容、名称和密钥：

```sh
swarm doctor --json
```
