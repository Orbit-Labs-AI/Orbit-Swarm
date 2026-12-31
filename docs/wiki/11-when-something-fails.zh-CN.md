# 11. 出了问题怎么办

[English](11-when-something-fails.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

先运行只读诊断 `swarm doctor`，再按下方故障表、退出码说明、Linux 隔离配置或事件追踪步骤排查。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/operations-zh-dark.webp">
    <img src="../assets/plates/operations-zh-light.webp" alt="两个窗口。上方：全部十个编程 Harness（Codex、Claude Code、Pi、Antigravity、OpenCode、DeepSeek Harness、goose、Qwen Code、Kimi 与 GitHub Copilot CLI）及其 Agent 数量，各自通过从启动到记忆的七步检测。下方：一项故障，ferry 测试约二十次失败一次，已持续 34 分钟，已指派修复，旁边列出受影响的任务和 Agent。" width="100%">
  </picture><br>
  <em>Harness 自检与运行期故障跟踪集中在一个运维视图中。</em>
</p>

```sh
swarm doctor
```

`swarm doctor` 只读检查本机环境、安装状态、目录、调度服务、数据库与备份，并为每项异常给出处理命令。`swarm doctor --install --fix` 可自动执行安全修复。

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` 不在 `PATH` 中 | `export PATH="$HOME/.local/bin:$PATH"` |
| 4724 端口已被占用 | 其他看板或程序占用 | `SWARM_PORT=4725 swarm up` |
| 调度服务已停止 | 此前执行了 `swarm down` | `swarm up` |
| 没有已登录的 Agent 程序 | 缺少可用凭据 | 登录后执行 `swarm connect` |
| 任务没有启动 | 受前置、额度或规则阻塞 | `swarm dispatch show T34` |
| Agent 长期停滞 | 等待人工决定或账户窗口 | `swarm notice list`、`swarm agent show ada` |
| 全局暂停 | 存在生效中的全局暂停 | `swarm halt list`，确认后 `swarm halt --off` |
| 消息被扣留 | guard 命中密钥或注入规则 | `swarm guard list`，核查后放行或丢弃 |
| 网页提示权限已失效 | 链接已用或授权已撤销 | `swarm open` 生成新链接 |
| `the member line is offline` | 无法连接服务或设备已移除 | 联系看板管理员 |
| 更新后页面仍是旧版 | 浏览器缓存未刷新 | 强制刷新标签页 |
| 隧道访问返回 `403` 或 `404` | 隧道指向本地 `SWARM_PORT` 而非对外端口 | 改指 `swarm public show` 打印的端口 |
| 不同访客共享同一个 `429` 限流 | 回环隧道未传 `--from-header` | 用 `--from-header cf-connecting-ip`（或对应代理头）重开 |
| `no bubblewrap (bwrap) on this machine` 或命名空间报错 | Linux 缺少沙盒工具或用户命名空间策略 | 见[Linux 上的隔离](#linux-上的隔离) |
| `the system's keychain is locked or missing` | 无桌面主机缺少系统钥匙串 | `swarm key add anthropic --store file` |
| 手机二维码提示过期 | 登录链接单次有效，5 分钟后过期 | 重新执行 `swarm open --phone` |

### 退出码与错误类别

脚本应按错误码分支，避免依赖提示文案。摘要来自[错误参考](../errors.md)：

| 退出码 | HTTP | 错误码 | 含义 |
| --- | --- | --- | --- |
| `2` | `400`、`404`、`422` | `usage`、`unknown`、`place`、`content` | 参数错误、未知命令、缺少分区或校验/guard 拒绝 |
| `3` | `404` | `missing` | 对象不存在或无权查看 |
| `4` | `401`、`403` | `auth`、`right`、`person` | 需重新登录、权限不足或必须由人执行 |
| `5` | `409` | `state`、`clash`、`again`、`maybe` | 状态已变更、版本冲突、幂等键冲突或结果不确定 |
| `6` | `413`、`429`、`507` | `large`、`much`、`full` | 载荷过大、触发限流或磁盘/配额已满 |
| `7` | `503`、`504` | `away`、`time` | 机器离线或超时；用原 `--once` 键安全重试 |
| `8` | `426` | `old` | 协议版本不兼容，需升级客户端或服务 |
| `9` | `500` | `broken` | 内部错误，请附带故障编号报告 |

## 服务器自己发现的故障

断连、额度耗尽、磁盘告急与随机失败测试会被去重记入故障表。系统会自动重试可恢复问题，并为项目缺陷派发修复任务，仅在无法自行处理时通知人工介入。

```sh
swarm trouble list
swarm trouble add "The ferry office answers with an empty page" --thing ferry-office --zone harbour
swarm trouble note 1 "Since this morning; the old address still works."
swarm trouble close 1 "They have repaired it"
```

端到端追踪某个对象或查看近期事件流：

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

在 Linux 上，Agent 与检查命令在 `bubblewrap` 和限定内存的 systemd 用户单元中运行。任一缺失时任务会立即失败并写明原因。Debian 12 直接安装即可：

```sh
sudo apt install bubblewrap
```

Ubuntu 24.04 默认限制非特权用户命名空间。可通过 AppArmor 仅对 `bubblewrap` 放开：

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

若命令提示“这是我们的缺陷”，请提交 [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues)，并附上以下不含正文、名称或密钥的诊断输出：

```sh
swarm doctor --json
```
