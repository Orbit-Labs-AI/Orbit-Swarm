# 共享会话历史

[English](shared-history.md) · [命令](commands.md) · [HTTP](http.md)

所有者可为每个逻辑看板启用一个共享会话。每位参与者用自己的 Swarm 身份贡献结构化事件。系统按任务和字节预算选择模型输入，继续执行分区、消息、版本及独立审核规则。完整的原生执行轨迹保留在执行端。

## 启用与暂停

先升级并连接全部完整副本，由所有者执行 `swarm history enable`。主 Hub 负责切换状态。`swarm history status` 返回 `session_id`、`active`、保留周期 `epoch`、首次启用时间 `since` 和缺口 `gaps`。会话标识来自逻辑看板，切换入口后仍有效。完整副本须支持 `history-v1`，成员设备需安装对应适配器才能回传执行证据。

首次提交保存当时符合条件的任务、消息引用和资料版本。启用前的完整对话无法从中还原。`swarm history disable` 暂停采集与自动注入，已有历史仍可按权限读取。重新启用时建立新的基线，保留暂停记录。归档随看板复制和备份，普通账本裁剪会保留归档。擦除和权限变更仍然有效。导出的页面可能含有敏感数据，应独立管理。

## 写入与接收

用 `swarm history context --task T1` 预览上下文。用 `swarm history publish T1 测试通过 --once test-report-1` 主动发布结果，摘要最多 2048 个 UTF-8 字节。只发布允许其他有权参与者看到的内容。JavaScript 客户端复用正常的 Swarm 认证连接。

```js
import { historyRequest } from "orbit-swarm/history";

async function report(client, task, once) {
  const { session_id, active } = await historyRequest(client, "status");
  if (!active) throw Error("shared history is paused");
  const start = await historyRequest(client, "snapshot", { session_id, scope: { task } });
  if (!start.cursor) return start;
  const receipt = await historyRequest(client, "submit", {
    session_id, once, after: start.after, preconditions: { task },
    command: { verb: "history.publish", args: { task, text: "测试通过" } }
  });
  if (receipt.status !== "confirmed") return receipt;
  return historyRequest(client, "changes", {
    session_id, cursor: start.cursor, after: receipt.after
  });
}
```

重试时保持调用者、设备身份、`once`、参数、前置条件和引用一致。丢失响应后可用 `historyRequest(client, "receipt", { session_id, key: "once:" + once })` 查询原提交。`pending` 表示尚未确认或副本尚未追上。收到 `conflict` 或 `rejected` 后先检查原因。支持的命令有 `ask`、`answer`、`say`、`send`、`write`、`task.add`、`task.take`、`task.hand`、`task.pass`、`task.fail` 和 `history.publish`。可用 `refs` 引用证据，用 `preconditions` 校验任务、轮次、岗位、分配代次或状态。原命令的检查仍然生效。

## 读取与恢复

调用 `snapshot` 可指定 `zone`、`task`、`actor`、`kind`、`ref` 或 `thread`。用固定的 `at` 和连续返回的 `page` 调用 `list`，直到没有下一页。用快照的游标调用 `changes`，将新游标与应用后的页面一起保存，`more` 为真时继续读取。分页以完整提交为单位。提交前驱约束展示顺序，`slice` 只根据事件的显式引用追踪证据。`get` 可按事件 ID 或对象引用与版本读取。依赖不可见时，切片标记为 `partial`。

切换入口时带上先前收到的 `after`。直接调用 CLI 或 HTTP 的响应使用 `frontier`，因为传输层已占用 `after`。缺少指定提交时返回 `pending`。游标由签发它的 Hub 在内存中限量保存，并绑定读取身份和权限。收到 `reset` 时清除旧投影，重新获取快照并重建视图。失去访问权限时同样应当清理。服务端无法撤回已经导出到其他位置的数据。

资料正文按需读取。`historyRequest(client, "artifact", { session_id, ref: "artifact/7", version: 1 })` 先定位授权记录，再通过原有资料接口读取 `A7@1` 并核对版本和摘要值。也可以传事件 ID。正文只在本次响应的 `artifact` 中返回。阅读回执、模型输入回显和主动引用分别记录。

## 模型输入与证据

受管 Agent 启动、唤醒和接收后续受控输入时，默认在 8192 字节预算内加入当前任务、定向未读消息、前置任务、决策及相关摘要。必要任务信息超过预算会报错。上下文结果的 `pending` 列出本次未放入的事件 ID。原生消息投递另有预算。其他参与者的文字以引用数据提供。普通程序可为每段原生对话指定稳定的 `stream`。独立审核者看不到其他人的贡献、执行、输入和裁决记录。

预览不会推进输入进度。可信适配器记录准备 `prepared`、发送 `sent` 和原生接口精确回显 `observed`。交付不确定时保留 `unknown`。只有收到回显的非引用条目会在同一执行上下文内抑制重复注入，压缩后可以重新选择。原生回显无法证明模型注意到了内容。`history.input` 仅供本地可信所有者适配器调用。不要向模型提供所有者凭据。

成员设备通过现有调度租约收到选好的输入。任务所在 Hub 只接收与请求、租约和分配匹配的分批报告。未确认的摘要由成员重发。共享历史不保存工具参数、私有路径、原生模型回答、推理过程和原始工具输出。输入清单只保留条目标识、形式、版本等信息和内容摘要值。

## 验证

在具备进程隔离条件的 Linux 主机上，`node --import ./test/home.mjs --test --test-force-exit test/slow/shared-history-member.mjs` 通过 TLS 注册成员，在沙箱里运行两轮 Play，检查输入增量、租约结束后的本地清理以及任务所在 Hub 保留的回执。Play 模拟模型和资源供给。

执行 `node --import ./test/home.mjs --test test/shared-history.test.mjs test/slow/shared-history.test.mjs`。可选的跨语言测试 `node test/slow/shared-history-interop.mjs PYTHON_SDK_DIR PYTHON` 需要包含 `tests/history/shared-v1.json` 和 `tests/history/swarm_interop.py` 的 Python SDK 源码目录。`node test/slow/shared-history-load.mjs` 在同一主机上运行脚本客户端。另行执行的 `node test/slow/shared-history-live.mjs` 会让两个已登录的 Codex 线程处理合成数据，消耗模型额度。
