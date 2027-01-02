# 功能矩阵数据库

<!-- Generated from docs/reference/features.json by node tools/features.mjs. Do not edit by hand. -->

[English](features.md) | 简体中文 | [文档索引](../README.zh-CN.md) | [Orbit Swarm](../../README.zh-CN.md)

本页由单一数据源 `docs/reference/features.json` 自动生成，并通过 `node tools/features.mjs --check` 与实时模块注册表、命令表、核心数据表及文档链接交叉校验。当前包版本 `0.1.0-rc.3`（协议 `1.1`），功能状态跟踪目标版本 `0.1.0-rc.3`。

## 覆盖概览

| 指标 | 数量 | 对照来源 |
| --- | --- | --- |
| 功能条目 | 69（21 个分类，4 层） | `docs/reference/features.json` |
| 注册模块 | 37 / 37 | [modules.md（英文）](../modules.md) |
| 核心 SQLite 表 | 29 / 29 | `core/*.mjs` |
| 命令函数 | 343 / 343（228 写 / 115 读） | [commands.md（英文）](../commands.md) |
| HTTP 路由 | 431（319 个端点节） | [http.md（英文）](../http.md) |
| 错误码 | 19 | [errors.md（英文）](../errors.md) |
| Agent Harness | 10 编程（3 原生 + 7 ACP）+ 1 内置 play | `harness/index.mjs` / `harness/acp.json` |

## 分层目录

| 层级 | 职责 | 分类数 | 功能数 |
| --- | --- | --- | --- |
| [内核、存储与集群](#内核存储与集群) | 单文件 SQLite 调度服务、守护进程、内容寻址对象库、多机账本复制、多数派选举、分层权限与自定义类型扩展。 | 5 | 21 |
| [看板：消息、任务、资料库与团队](#看板消息任务资料库与团队) | 围绕定向消息、依赖驱动的任务状态机、版本化资料库、Agent 岗位与人工待办队列构建的协作看板。 | 4 | 16 |
| [执行：Harness、隔离墙、检查、代码库与运行](#执行harness隔离墙检查代码库与运行) | 面向内置与 ACP Harness 的隔离执行、操作系统沙箱隔离墙、资源租约、独立检查证明与批量 Git 合入主线。 | 6 | 16 |
| [运维：Web 界面、星空、移动端、安全、遥测与更新](#运维web-界面星空移动端安全遥测与更新) | Web 工作台、星空拓扑与历史回放、统一 CLI/HTTP/MCP 接口、PWA 移动端配对、注入防护、故障自愈、统计分析与签名更新。 | 6 | 16 |

## 内核、存储与集群

单文件 SQLite 调度服务、守护进程、内容寻址对象库、多机账本复制、多数派选举、分层权限与自定义类型扩展。

| 编号 | 分类 | 功能 | 核心能力 | 主要 CLI / API | 关键保证 | 状态 | 文档 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `KRN-01` | 内核与运行时 | SQLite 调度服务与原子写入管道 | 单一 SQLite 写入连接在同一事务内提交状态变更、事件、触发反应、定时任务、后台作业与可重放的命令结果。 | `core/store.mjs`<br>`core/hub.mjs`<br>`--once KEY` | WAL 上限 8 MiB；预留 64 MiB 磁盘应急空间；--once 键防止重复写入；无数据库、队列与缓存分裂状态。 | `0.1.0-rc.1` | [结构](../wiki/01-structure.zh-CN.md), [模块参考（英文）](../modules.md) |
| `KRN-02` | 内核与运行时 | Keeper 守护与崩溃恢复 | 常驻守护进程负责拉起并监控调度服务、注册系统自启服务、轮转日志、识别休眠时钟跳跃，并在故障时提供应急诊断页。 | `swarm up`<br>`swarm doctor`<br>`swarm service`（共 6 条命令） | 调度服务崩溃后约 1 秒自动重启且不中断 Agent 写步骤日志；数据库损坏时仍可打开只读应急诊断页。 | `0.1.0-rc.1` | [结构](../wiki/01-structure.zh-CN.md), [服务器教程](../guide/server.zh-CN.md) |
| `KRN-03` | 内核与运行时 | 模块框架与实时注册表 | 按 core/modules.mjs 依赖顺序加载 36 个注册模块，并从单一声明生成 CLI 帮助、HTTP 路由、MCP 模式与参考文档。 | `swarm help`<br>`GET /api/table?schema=1`<br>`core/frame.mjs`（共 3 条命令） | 运行时校验、CLI 用法、HTTP 端点与生成文档同源，并由 --check 自动核验。 | `0.1.0-rc.1` | [编写模块（英文）](../../guide/module.md), [模块参考（英文）](../modules.md) |
| `KRN-04` | 内核与运行时 | 事件日志与因果追踪 | 只追加的操作事件流，串联消息、会话、分区与测试证明的因果链路，并支持写入人工或脚本备注。 | `swarm log list`<br>`swarm log trace`<br>`swarm log note`（共 4 条命令） | 命令写入与对应事件共享同一 SQLite 序号；追踪查询严格遵循调用者分区可见范围。 | `0.1.0-rc.1` | [结构](../wiki/01-structure.zh-CN.md), [命令参考（英文）](../commands.md) |
| `KRN-05` | 内核与运行时 | 内容寻址对象库 | 按 SHA-256 摘要对文件内容去重，64 KiB 以内内联存储，支持 zstd 压缩、8 MiB 分块与引用计数回收。 | `PUT /object/DIGEST`<br>`GET /file/REF`<br>`core/object.mjs` | 分块断点续传并校验 SHA-256；固定引用的摘要受保护不被清理，并与彻底删除流程联动。 | `0.1.0-rc.1` | [资料库](../wiki/05-library.zh-CN.md), [HTTP 参考（英文）](../http.md) |
| `STR-01` | 存储与持久性 | 加密备份与一致性快照 | 生成经校验的 SQLite 快照与基于 32 字节密钥认证加密的 SWB1 备份包，并支持在线完整性检查。 | `swarm server backup`<br>`swarm server backups`<br>`swarm server check` | SWB1 文件头记录 8 字节密钥标识；校验步骤可在恢复前识别损坏页与缺失对象。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md), [服务器教程](../guide/server.zh-CN.md) |
| `STR-02` | 存储与持久性 | 恢复演练、导出与整机迁移 | 支持自动恢复演练、从已校验备份单条取回、经摘要确认的新机交接、分步迁往对等节点以及受控退役。 | `swarm server drill`<br>`swarm server move`<br>`swarm server export`（共 8 条命令） | 交接与退役须确认摘要；维护休眠模式退出时自动重置崩溃计数。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md), [服务器教程](../guide/server.zh-CN.md) |
| `STR-03` | 存储与持久性 | 保留策略、瘦身与容量预测 | 后台巡检基于近 30 天采样预测磁盘耗尽时间，按 256/512 MB 阈值监控 WAL 增长并输出健康状态。 | `swarm server show`<br>`core/watch-policy.mjs` | 在剩余空间 20/10/2 GB 档位告警；绝不清理安全记录、待确认擦除或固定引用对象。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md) |
| `STR-04` | 存储与持久性 | 可核验的数据擦除 | 统筹消息、资料、任务、会话、通知、拦截记录、代码副本与无引用对象的彻底擦除。 | `swarm erase`<br>`swarm erase status` | 存在待确认擦除时调度服务以 HTTP 503 暂停对外访问，直至实时表与关联摘要核验清空。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `STR-05` | 存储与持久性 | 阶段封存与回开 | 将已完成的任务与历史封存为可读阶段，支持 --dry 预览与不覆盖新增记录的安全回开。 | `swarm chapter list`<br>`swarm chapter close`<br>`swarm chapter reopen` | 封存支持 --keep 结转条目；回开绝不覆盖封存之后新建的记录。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md) |
| `CLU-01` | 集群与复制 | 多机账本复制与快照追赶 | 在已配对调度服务之间复制有序账本条目、因果书签、分区归属与快照画面，并记录分叉与缺口。 | `core/ledger.mjs`<br>`core/picture.mjs`<br>`GET /api/stream` | 识别看板与代际不匹配并屏蔽受限流位置；触发重置时重新加载授权快照。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `CLU-02` | 集群与复制 | 节点互联、双向 TLS 与分区归属 | 通过证书固定的双向 TLS 连接多台调度服务，协商协议与时钟偏差，监控落后节点并迁移分区写入归属。 | `swarm link init`<br>`swarm link add`<br>`swarm zone move`（共 8 条命令） | 时钟偏差 2 秒告警、60 秒拒绝互联；主协议版本不兼容时直接拒连并提示升级。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `CLU-03` | 集群与复制 | 主节点选举与多数派共识 | 基于任期的领导机制，支持指定主节点、多数派自动选举或定时轮换，含见证节点与分叉检测。 | `swarm lead show`<br>`swarm lead mode`<br>`swarm lead pass`（共 4 条命令） | 每个槽位仅变更一名投票成员；心跳超过 8 秒判定失联；同任期冲突立即触发分叉故障。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `CLU-04` | 集群与复制 | 成员节点登记与离线发件箱 | 维护已登记成员节点身份、有时限的访问窗口、跨节点离线发件箱以及暂存回执。 | `modules/node.mjs`<br>`core/leaving.mjs` | 发件箱条目在断线重连后保留，设备离线或撤销时保持干净的退出与撤销语义。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md), [模块参考（英文）](../modules.md) |
| `IAM-01` | 身份与权限 | 成员、设备与一次性邀请 | 通过绑定设备密钥的一次性邀请接入成员，管理分区授权、身份交接与即时吊销。 | `swarm member invite`<br>`swarm member grant`<br>`swarm member cut`（共 12 条命令） | 一次性邀请码绑定设备密钥；移除成员立即关闭其活动访问窗口并终止权限。 | `0.1.0-rc.1` | [邀请教程](../guide/invite.zh-CN.md), [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `IAM-02` | 身份与权限 | 分层权限、入口与访客视图 | 在 CLI、Unix 套接字、HTTP、MCP、Web 与可选公开只读视图上统一执行六级权限模型（none/see/say/work/lead/admin）。 | `swarm public on`<br>`swarm public show`<br>`core/rights.mjs`（共 3 条命令） | 无权资源与不存在资源返回一致错误避免探测；管理用 --as 仅限读取，绝不用于写入。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md), [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `IAM-03` | 身份与权限 | 多分区隔离与独立资料库 | 将项目划分为隔离分区，提供健康汇总、树形结构、隔离预览以及不可派发任务的独立资料库。 | `swarm zone open`<br>`swarm zone health`<br>`swarm vault open`（共 8 条命令） | 独立资料库限制允许类型、MB 配额与清理周期，且绝不作为任务派发目标。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `IAM-04` | 身份与权限 | 受控密钥登记表 | 登记经所有者批准的具名密钥授权，严格限定于已审核检查与可信提交。 | `swarm secret allow`<br>`swarm secret list`<br>`swarm secret deny` | 密钥不进入代码库、提示词与日志，且不对共享、非所有者或未审核检查注入。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `EXT-01` | 扩展与类型 | 自定义类型与动态表单 | 定义带双语标签的自定义消息与记录结构，自动生成 CLI 命令，支持试运行、审批流程与等待原因查询。 | `swarm type add`<br>`swarm type try`<br>`swarm why`（共 7 条命令） | 新类型落库前严格校验字段，扩大权限或全局启用前须经过批准。 | `0.1.0-rc.1` | [自定义类型教程](../guide/types.zh-CN.md), [类型、模块与脚本](../wiki/10-types-modules-scripts.zh-CN.md) |
| `EXT-02` | 扩展与类型 | 受监控的程序扩展 | 挂载可选外部程序扩展，提供显式启停开关、卡死检测与休眠熔断保护。 | `swarm extension add`<br>`swarm extension list`<br>`swarm extension off`（共 6 条命令） | 故障扩展自动进入休眠而不阻塞核心调度服务写入；重新启用时按序补做遗漏步骤。 | `0.1.0-rc.1` | [类型、模块与脚本](../wiki/10-types-modules-scripts.zh-CN.md) |
| `EXT-03` | 扩展与类型 | 任务标题翻译队列 | 仅对当前阶段缺少中文标题的任务排队翻译，并缓存结果供双语看板展示。 | `swarm translate` | 按阶段增量排队避免重复翻译；失败时发出 translation.failed 事件。 | `0.1.0-rc.1` | [命令参考（英文）](../commands.md) |

## 看板：消息、任务、资料库与团队

围绕定向消息、依赖驱动的任务状态机、版本化资料库、Agent 岗位与人工待办队列构建的协作看板。

| 编号 | 分类 | 功能 | 核心能力 | 主要 CLI / API | 关键保证 | 状态 | 文档 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `MSG-01` | 消息 | 定向消息、会话线程与回执 | 向 Agent、岗位、分区或成员投递持久化消息，支持线程聚合、转发、撤回、已读回执与地址查询。 | `swarm send`<br>`swarm say`<br>`swarm thread`（共 9 条命令） | GET/HEAD 读取绝不触发已读标记；每次投递均在 SQLite 记录逐接收者回执。 | `0.1.0-rc.1` | [消息与提问](../wiki/04-messages-and-questions.zh-CN.md) |
| `MSG-02` | 消息 | 结构化提问、等待与决策 | 允许 Agent 先向同行提问、再按期限升级至人工，支持预设选项、阻塞等待与持久化决策记录。 | `swarm ask`<br>`swarm answer`<br>`swarm inbox`（共 4 条命令） | 每条提问保留期限与决策轨迹；MCP 等待支持通过 continuation 令牌安全恢复。 | `0.1.0-rc.1` | [消息与提问](../wiki/04-messages-and-questions.zh-CN.md), [回答与决定教程](../guide/answer.zh-CN.md) |
| `MSG-03` | 消息 | 共享会话历史 | 在原提交中保留任务变化、消息引用、资料版本和执行摘要。Agent 按任务选取有权读取的上下文并登记输入回执。 | `swarm history status`<br>`swarm history context`<br>`swarm history publish`（共 12 条命令） | 由所有者显式启用。读取时重新校验权限，分别记录提交依赖与显式证据引用。 | `experimental` | [共享历史](../shared-history.zh-CN.md) |
| `TSK-01` | 任务 | 任务生命周期与状态机 | 管理任务从创建到可开始、进行中、测试中、合入中、已完成、已暂停、失败、重开与已取消的完整状态流转。 | `swarm task add`<br>`swarm task hand`<br>`swarm task list`（共 12 条命令） | 禁止开发者自审通过；未通过的测试结论会连同原因与返工次数退回任务。 | `0.1.0-rc.1` | [需求与任务](../wiki/02-requests-and-tasks.zh-CN.md) |
| `TSK-02` | 任务 | 依赖图、验收条件与模块汇总 | 维护任务前置依赖边、附加验收条件、上下游链路以及跨分区的模块进度汇总。 | `swarm task graph`<br>`swarm condition add`<br>`swarm module list`（共 5 条命令） | 修订或重开子任务时会阻止其上级任务被提前验证或合入主线。 | `0.1.0-rc.1` | [需求与任务](../wiki/02-requests-and-tasks.zh-CN.md) |
| `TSK-03` | 任务 | 需求条目与任务书导入 | 将用户输入的编号需求列表转为持久跟踪条目，并在应用任务书前校验覆盖完整性与变更差异。 | `swarm order`<br>`swarm plan check`<br>`swarm plan load`（共 9 条命令） | 遗漏任一有效需求条目的计划会被拒收；条目编号保持不变直至人工最终验收。 | `0.1.0-rc.1` | [提出需求教程](../guide/request.zh-CN.md), [需求与任务](../wiki/02-requests-and-tasks.zh-CN.md) |
| `LIB-01` | 资料库 | 版本化资料、授权与单作者撤销 | 管理带版本历史的项目资料，支持乐观并发、冲突记录、订阅跟随、跨边界发布审核以及不回滚他人后续修改的单作者撤销。 | `swarm write`<br>`swarm read`<br>`swarm file undo`（共 12 条命令） | 并发修改绝不静默覆盖；file.release 要求人工复核后才能跨可见边界释放。 | `0.1.0-rc.1` | [资料库](../wiki/05-library.zh-CN.md) |
| `LIB-02` | 资料库 | 上下文包与资料库导出导入 | 按分区装配精简上下文包并对可执行部件进行授权审核，支持将资料库版本历史导出或校验导入本地目录。 | `swarm kit show`<br>`swarm kit allow`<br>`swarm vault export`（共 5 条命令） | 上下文包中的可执行部件须经 kit.allow 明确批准后方可加载。 | `0.1.0-rc.1` | [资料库](../wiki/05-library.zh-CN.md) |
| `LIB-03` | 资料库 | 分区范围全文检索 | 基于 SQLite 全文索引检索资料库内容，并严格按调用者所属分区与权限过滤结果。 | `swarm find` | 检索结果绝不泄露调用者无权读取分区的标题、片段或记录存在性。 | `0.1.0-rc.1` | [资料库](../wiki/05-library.zh-CN.md) |
| `LIB-04` | 资料库 | 对话记录与技能评估 | 记录可检索的会话过程，列出可复用技能提案，并通过五组成对模拟任务评估技能收益。 | `swarm talk find`<br>`swarm skill list`<br>`swarm drill skill`（共 5 条命令） | 技能评估在隔离的 play Swarm 内运行，绝不触碰真实项目代码库。 | `0.1.0-rc.1` | [资料库](../wiki/05-library.zh-CN.md) |
| `TEM-01` | 团队 | Agent 岗位、任期与交接 | 将运行会话绑定到持久岗位（主管、协调员、开发者、测试员），记录交接文档与换届继承轨迹。 | `swarm agent join`<br>`swarm agent posts`<br>`swarm agent record`（共 5 条命令） | 接替者继承岗位身份与待办义务，同时保留历史操作者的原始归属。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md) |
| `TEM-02` | 团队 | 人工待处理队列与通知 | 将审批、升级与分步操作聚合为统一的待处理通知队列，支持延后、转交、异议拦截、撤销与进度登记。 | `swarm need`<br>`swarm settle`<br>`swarm notice list`（共 14 条命令） | notice.notyou 可对终端答复提出异议，立即暂停借此获权的 Agent 并创建权限故障。 | `0.1.0-rc.1` | [回答与决定教程](../guide/answer.zh-CN.md), [消息与提问](../wiki/04-messages-and-questions.zh-CN.md) |
| `TEM-03` | 团队 | 常设授权与代理审批 | 查看与撤销带有效期和代理人的限定预授权规则，并完整审计每次自动套用记录。 | `swarm standing list`<br>`swarm standing drop` | 仅限人工拍板的终审决定不可绕过；每次自动匹配均记录规则来源。 | `0.1.0-rc.1` | [回答与决定教程](../guide/answer.zh-CN.md) |
| `TEM-04` | 团队 | 离开模式、提醒与通行密钥 | 管理免打扰提醒策略、离开期间交接、RFC 8291/8292 Web Push 推送以及一次性 WebAuthn 通行密钥确认。 | `swarm away on`<br>`swarm bell set`<br>`swarm passkey begin`（共 7 条命令） | 推送载荷采用 aes128gcm 与 VAPID 签名，不向推送中继传递消息正文。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `TEM-05` | 团队 | 分区与全局急停 | 按任务、会话、分区或整个看板范围立即冻结或干净中断运行中的 Agent 进程树。 | `swarm halt`<br>`swarm halt list` | 依赖宿主进程树快照与持久化急停文件，防止重启后静默恢复已叫停的 Agent。 | `0.1.0-rc.1` | [回答与决定教程](../guide/answer.zh-CN.md), [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `TEM-06` | 团队 | 看板首屏聚合与层级计数 | 提供首屏聚合数据、按分区/状态/机器拆分的实时计数、名称映射以及连接断开重连事件。 | `swarm page boot`<br>`swarm page counts`<br>`swarm page parts`（共 4 条命令） | 所有聚合计数均在离开调度服务前按调用者权限过滤，杜绝跨分区数量泄露。 | `0.1.0-rc.1` | [结构](../wiki/01-structure.zh-CN.md) |

## 执行：Harness、隔离墙、检查、代码库与运行

面向内置与 ACP Harness 的隔离执行、操作系统沙箱隔离墙、资源租约、独立检查证明与批量 Git 合入主线。

| 编号 | 分类 | 功能 | 核心能力 | 主要 CLI / API | 关键保证 | 状态 | 文档 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `HRN-01` | Harness 与会话 | 内置编程 Agent 适配器 | 原生适配 Claude Code、Codex、Pi 以及用于演示与离线测试的确定性模拟 Harness（play）。 | `swarm harness list`<br>`swarm model list`<br>`harness/index.mjs` | 每个适配器均在沙箱内通过七步生命周期校验（启动、消息、工具、停止、结束、恢复、召回）。 | `0.1.0-rc.1` | [接入教程](../guide/connect.zh-CN.md), [0.1.0-rc.1 发布说明](../release/0.1.0-rc.1.zh-CN.md) |
| `HRN-02` | Harness 与会话 | ACP 多 Harness 注册表 | 内置 Antigravity、OpenCode、DeepSeek Harness、goose、Qwen Code、Kimi 与 GitHub Copilot CLI 的 ACP 描述，并支持登记自定义 v1 ACP Harness。 | `swarm harness add`<br>`swarm harness check`<br>`swarm harness try`（共 5 条命令） | 严格校验 ACP 可执行文件路径避免注入字符，并显式拒绝已废弃的 Harness 标识。 | `0.1.0-rc.1` | [接入教程](../guide/connect.zh-CN.md), [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md) |
| `HRN-03` | Harness 与会话 | Agent 会话生命周期、密钥与许可 | 启动、接管、恢复、暂停、查看与关闭编程 Agent 会话，并管理受控工具许可、模型密钥引用与终端附着。 | `swarm agent start`<br>`swarm agent list`<br>`swarm attach`（共 28 条命令） | 每个会话绑定明确预算、许可与状态流转；权限过宽（非 0600）的密钥文件以退出码 5 拒收。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md), [接入教程](../guide/connect.zh-CN.md) |
| `HRN-04` | Harness 与会话 | 宿主进程管道、PTY 与抗崩溃日志 | 通过消息管道、只追加步骤文件与命令套接字连接每个 Agent，结合操作系统级进程身份核验与原生 PTY 辅助程序。 | `host/process.mjs`<br>`host/identity.mjs`<br>`host/terminal.mjs` | Agent 绝不直接打开 board.db；借助 Darwin libproc 与 Linux boot_id 防止重启后误杀复用 PID。 | `0.1.0-rc.1` | [结构](../wiki/01-structure.zh-CN.md) |
| `HRN-05` | Harness 与会话 | 任务派发调度器与偏好路由 | 综合分区、偏好、成本、额度余量、机器健康与历史表现派发可开始任务，并支持拆分、转交与认领。 | `swarm next`<br>`swarm dispatch show`<br>`swarm task take`（共 7 条命令） | 当无可用 Agent 或资源时发出 dispatch.impossible 诊断，避免任务静默饥饿。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md) |
| `WAL-01` | 隔离墙与环境 | 操作系统隔离墙与网络围栏 | 在 macOS 与 Linux（bubblewrap 与 systemd 用户会话）启用沙箱隔离墙，并对测试服务实施私有网段 SSRF 拦截。 | `modules/env/walls.mjs`<br>`modules/env/serve.mjs` | 将 Agent 文件写入限制在专属工作树内，并阻断对回环与私有网段地址的越界访问。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md), [故障排查](../wiki/11-when-something-fails.zh-CN.md) |
| `WAL-02` | 隔离墙与环境 | 构建缓存与环境试运行 | 管理按摘要寻址的构建缓存、通过试运行检验执行环境，并安全注入经所有者批准的检查密钥。 | `swarm env show`<br>`swarm env try`<br>`swarm env clear` | 拒绝覆盖保留的动态链接与宿主环境变量（LD_、DYLD_、PATH、HOME、NODE_OPTIONS、SWARM_）。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md) |
| `RES-01` | 资源与额度 | 资源租约、栅栏计数与成员预算 | 以可续约、带栅栏计数的租约分配独占或计额资源，支持排队、峰值统计与成员预算上限。 | `swarm resource add`<br>`swarm lease list`<br>`swarm member budget`（共 9 条命令） | 租约过期或成员撤销时栅栏计数立即令旧持有者失效。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md) |
| `RES-02` | 资源与额度 | 跨成员资源共享 | 支持成员跨分区共享或收回本机与账户池资源，并配套查询派发偏好列表。 | `swarm share add`<br>`swarm share list`<br>`swarm prefer list`（共 4 条命令） | 撤销共享会发出 share.dropped 并干净停止依赖该共享的排队运行。 | `0.1.0-rc.1` | [成员与多台机器](../wiki/07-people-and-machines.zh-CN.md) |
| `RES-03` | 资源与额度 | 账户额度监控与宿主探测 | 跟踪模型账户额度消耗、故障与限流恢复窗口，并探测宿主处理器、磁盘、内存、句柄、端口、电量、休眠与缺失工具。 | `modules/allowance.mjs`<br>`modules/machine.mjs` | 结果直接输入调度器，在限流或资源紧张时将新任务避开异常机器。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md), [长期运行](../wiki/08-running-for-months.zh-CN.md) |
| `CHK-01` | 检查与验证 | 声明式检查、评审标准与证明 | 基于已审核的检查定义摘要运行独立命令检查与评审标准，为每个任务记录可核验的测试结论与证明。 | `swarm check add`<br>`swarm check run`<br>`swarm proof show`（共 11 条命令） | 开发者与协助者不得自审；修改后的检查定义须经 check.allow 重新批准。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md) |
| `CHK-02` | 检查与验证 | 稳定性检测与植入缺陷验证 | 基于独立种子与运行记录（20 次窗口、7 天衰减）识别不稳定检查，并用植入缺陷与评审样例检验测试有效性。 | `swarm check try`<br>`modules/check/steady.mjs`<br>`modules/check/plant.mjs` | 单次审计最多注入 10 处受控变异缺陷，绝不改动真实工作分支。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md) |
| `REP-01` | 代码库与合入主线 | 隔离工作树与批量原子合入主线 | 为每个任务分配独立 Git 工作树，将通过校验的改动批量合入 refs/swarm/main，失败时二分定位并支持一键回退与独立导出。 | `swarm repo land`<br>`swarm repo revert`<br>`swarm landing list`（共 9 条命令） | 内置 Git 2.40 以下版本的 merge-tree 回放兼容；未显式采纳前绝不改动用户主分支。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md), [提出需求教程](../guide/request.zh-CN.md) |
| `REP-02` | 代码库与合入主线 | 代码内容闸门与来源核验 | 在合入前扫描提交，拦截密钥文件（.env、.pem、.key、SSH 私钥）、超过 5 MiB 的大文件、高熵令牌及敏感 CI 与锁文件修改。 | `modules/repo/gate.mjs`<br>`modules/repo/provenance.mjs` | 超大文件返回 HTTP 422 内容闸门错误而非内部故障；报错输出前自动脱敏路径。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `REP-03` | 代码库与合入主线 | GitHub 议题、合并请求与 Webhook | 通过持久化外部同步发件箱对接议题与合并请求，并以 HMAC-SHA256 签名校验传入的 GitHub Webhook。 | `swarm repo pull`<br>`swarm pull list`<br>`swarm issue list`（共 4 条命令） | 恒定时间签名比对拒绝伪造 Webhook；出站同步可在临时断网后安全重试。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md) |
| `RUN-01` | 运行 | 隔离的本地与远程运行 | 在租约环境中于本机或经授权的远程分区节点执行构建与测试，支持状态查询与随时终止。 | `swarm run`<br>`swarm run list`<br>`swarm run stop`（共 4 条命令） | 所有者远程运行未显式指定 --env 时保持本地默认环境；失联运行自动归还租约并重排。 | `0.1.0-rc.1` | [检查与合入主线](../wiki/03-checks-and-landing.zh-CN.md) |

## 运维：Web 界面、星空、移动端、安全、遥测与更新

Web 工作台、星空拓扑与历史回放、统一 CLI/HTTP/MCP 接口、PWA 移动端配对、注入防护、故障自愈、统计分析与签名更新。

| 编号 | 分类 | 功能 | 核心能力 | 主要 CLI / API | 关键保证 | 状态 | 文档 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `WEB-01` | Web 界面与星空 | Web 工作台与终端仪表盘 | 双语响应式 Web 看板，支持实时 SSE 推送与任务、会话、消息、资料、故障、运行详情页，并附带 ANSI 终端仪表盘。 | `swarm open`<br>`swarm top`<br>`swarm follow`（共 4 条命令） | swarm top 通过本地 Unix 套接字事件驱动更新而不轮询；界面按钮与 CLI 调用同一受校验的调度服务接口。 | `0.1.0-rc.1` | [最初十分钟](../guide/start.zh-CN.md), [结构](../wiki/01-structure.zh-CN.md) |
| `WEB-02` | Web 界面与星空 | 星空拓扑图与历史回放 | 将分区呈为星系、任务呈为星点（冰蓝进行中、金色已完成），支持基于历史事件的任意时段回放。 | `swarm sky replay`<br>`web/galaxy.js`<br>`web/reel.js` | 回放查询严格按观看者当前分区权限过滤事件。 | `0.1.0-rc.1` | [最初十分钟](../guide/start.zh-CN.md) |
| `WEB-03` | Web 界面与星空 | 免账户演示与内置指南 | 一键启动免账户的隔离演示 Swarm，内置模拟时钟推进与可通过 CLI 及 MCP 查阅的双语区域指南。 | `swarm demo`<br>`swarm demo clock`<br>`swarm guide` | demo.clock 仅在 SWARM_DEMO=1 时生效，防止误改生产看板的空闲计时与告警。 | `0.1.0-rc.1` | [最初十分钟](../guide/start.zh-CN.md) |
| `API-01` | CLI、HTTP 与 MCP | 统一 CLI、批处理与脚本身份 | 单一 swarm 命令提供 JSON 输出、长度预算（--room）、批量调用、Shell 补全、配置写入、独立脚本身份及误输命令统计。 | `swarm batch`<br>`swarm completion`<br>`swarm program add`（共 8 条命令） | 脚本身份拥有独立于所有者终端的受限权限；--once 防止批量写入重复执行。 | `0.1.0-rc.1` | [命令参考（英文）](../commands.md), [类型、模块与脚本](../wiki/10-types-modules-scripts.zh-CN.md) |
| `API-02` | CLI、HTTP 与 MCP | HTTP API、SSE 流与分块传输 | 基于协议 1.1 的 JSON HTTP 接口，提供模式发现、POST /do/NAME、批量 POST /do、可续订 SSE 流与二进制对象传输。 | `POST /do/NAME`<br>`POST /do`<br>`GET /api/stream` | 每次请求校验 Swarm-Version 与身份凭据；Last-Event-ID 支持断点续订且不泄露越权事件。 | `0.1.0-rc.1` | [HTTP 参考（英文）](../http.md), [错误码参考（英文）](../errors.md) |
| `API-03` | CLI、HTTP 与 MCP | MCP 服务接口 | 按 MCP 2026-07-28、2025-11-25、2025-06-18 与 2025-03-26 协议暴露命令、提示词及可订阅的任务与资源流。 | `swarm mcp`<br>`surface/mcp.mjs` | 通用 swarm 工具严格校验 line 与 continuation 参数互斥，权限判定与 CLI 及 HTTP 完全一致。 | `0.1.0-rc.1` | [命令参考（英文）](../commands.md), [结构](../wiki/01-structure.zh-CN.md) |
| `API-04` | CLI、HTTP 与 MCP | 本地接入、设备入网与 Pi 安装 | 自动发现本机 Harness 并在明示费用后试运行，支持成员设备携带自有密钥入网、管理内置 Pi 以及安全解绑。 | `swarm connect`<br>`swarm join`<br>`swarm pi`（共 5 条命令） | 设备入网将本地生成密钥绑定至一次性邀请码；server.leave 解绑后保留本机工具。 | `0.1.0-rc.1` | [接入教程](../guide/connect.zh-CN.md), [邀请教程](../guide/invite.zh-CN.md) |
| `MOB-01` | 移动端与离线 | PWA 离线外壳与零正文推送 | 按版本白名单缓存 /w/<ver>/* 静态资源的 Service Worker，仅在网络错误时回退空壳页，并在存在未提交草稿时延后更新。 | `web/sw.js`<br>`core/push.mjs` | 绝不在 Service Worker 中缓存 API 响应或私密数据；推送唤醒消息不含正文。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `MOB-02` | 移动端与离线 | 二维码配对与内嵌终端 | 零依赖二维码编码器（字节模式 L 级、版本 4 与 11）用于移动端配对票据，并提供基于 xterm 的浏览器终端视图。 | `surface/qr.mjs`<br>`web/device.js`<br>`web/xterm.js` | 版本 11 可容纳完整域名、端口与短时票据，全程本地生成不依赖外部二维码服务。 | `0.1.0-rc.1` | [邀请教程](../guide/invite.zh-CN.md) |
| `SEC-01` | 安全与防护 | 提示词注入与内容防护 | 按信任层级（own/member/outside）阈值扫描文本，隔离可疑内容，标记数据来源，支持影子规则试运行与召回审计。 | `swarm guard check`<br>`swarm guard holds`<br>`swarm guard recall`（共 18 条命令） | 规则更新须经 guard.compare 对比验证后方可由 guard.use 启用；已放行内容可通过 guard.trace 追踪后续行为。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md) |
| `SEC-02` | 安全与防护 | 浏览器源校验、代理防伪与 TLS 加固 | 在回环判定中拒绝伪造代理头，执行 Origin/Cookie CSRF 防护，支持双证书固定轮换并校验本地密钥权限。 | `swarm server key`<br>`core/browser.mjs`<br>`core/entrance.mjs` | 存在代理头时自动取消回环豁免；双证书重叠期避免轮换期间断连。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md), [安全报告](../../SECURITY.zh-CN.md) |
| `OPS-01` | 故障与遥测 | 故障跟踪、静默窗口与自愈 | 基于内置已知问题库归类异常，支持父子故障关联、退避重试、最长 7 天维护静默窗口以及预览后脱敏提交的诊断报告。 | `swarm trouble list`<br>`swarm trouble fix`<br>`swarm trouble send`（共 11 条命令） | 诊断报告须经预览确认，离开本机前自动剔除私密名称、路径与令牌。 | `0.1.0-rc.1` | [故障排查](../wiki/11-when-something-fails.zh-CN.md) |
| `OPS-02` | 故障与遥测 | 计价、用量核算与阈值告警 | 维护模型单价表，按会话、任务与分区归集 Token 与等效 API 金额，并触发可配置的阈值告警。 | `swarm price set`<br>`swarm alert add`<br>`swarm alert list`（共 5 条命令） | 已结账周期通过显式调整项修正，不篡改历史用量记录。 | `0.1.0-rc.1` | [Agent 与账户](../wiki/06-agents-and-accounts.zh-CN.md) |
| `OPS-03` | 故障与遥测 | 统计分析、预测与多机汇总 | 汇总小时与日级工作序列、返工率、沟通指标、容量预测与月度封账报表，并支持变更节点标记。 | `swarm stats show`<br>`swarm stats check`<br>`swarm stats close`（共 4 条命令） | 月度封账剥离陈旧明细前，stats.check 会将小时汇总与原始记录对账校验。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md) |
| `OPS-04` | 故障与遥测 | 默认开启的匿名遥测（一键关闭） | 正式发行版首次告知后默认开启；首份报告满 24 小时后按日发送取整的使用与故障计数（含版本与系统），可通过 swarm telemetry off 一键永久关闭。 | `swarm telemetry show`<br>`swarm telemetry off`（共 3 条命令） | 不上传名称、文本、路径或地址；从源码直接运行时不发送任何遥测数据。 | `0.1.0-rc.1` | [安全与隐私](../wiki/09-safety-and-privacy.zh-CN.md), [0.1.0-rc.1 发布说明](../release/0.1.0-rc.1.zh-CN.md) |
| `UPD-01` | 更新与打包 | 签名发布、原子更新与回滚 | 安装自带 Node 26 的独立发行包，校验 Ed25519 签名，拒绝已撤回版本或不受信任的 key_epoch，并在启动自检失败时自动回滚。 | `swarm update`<br>`swarm uninstall`<br>`surface/update.mjs` | 已撤回版本与不可信 key_epoch 以退出码 4 拒装；原子目录切换保留数据与在途 Agent。 | `0.1.0-rc.1` | [长期运行](../wiki/08-running-for-months.zh-CN.md), [0.1.0-rc.1 发布说明](../release/0.1.0-rc.1.zh-CN.md) |

## Agent Harness 列表

| Harness | 类型 | 程序 / 协议 | 定位 |
| --- | --- | --- | --- |
| `claude` | 内置 | `claude` | Claude Code 原生适配器 |
| `codex` | 内置 | `codex` | Codex 原生适配器 |
| `pi` | 内置 | `pi` | Pi 原生适配器（可通过 swarm pi 安装） |
| `play` | 内置 | `built-in` | 用于演示与测试的确定性模拟 Harness |
| `agy` | ACP | `agy` | Antigravity ACP 适配器 |
| `opencode` | ACP | `opencode` | OpenCode ACP 适配器 |
| `dsh` | ACP | `dsh` | DeepSeek Harness ACP 适配器 |
| `goose` | ACP | `goose` | goose ACP 适配器 |
| `qwen` | ACP | `qwen` | Qwen Code ACP 适配器 |
| `kimi` | ACP | `kimi` | Kimi ACP 适配器 |
| `copilot` | ACP | `copilot` | GitHub Copilot CLI ACP 适配器 |

## 模块索引

顺序与 `core/modules.mjs` 注册顺序一致；计数取自 [modules.md（英文）](../modules.md)，每行均关联至 `features.json` 中对应的功能编号。

| 模块 | 表 | 写 | 读 | 事件 | 功能编号 |
| --- | --- | --- | --- | --- | --- |
| [`log`](../modules.md#log) | 0 | 1 | 3 | 1 | `KRN-04` |
| [`extension`](../modules.md#extension) | 3 | 4 | 2 | 2 | `EXT-02` |
| [`type`](../modules.md#type) | 2 | 4 | 3 | 7 | `EXT-01` |
| [`peer`](../modules.md#peer) | 6 | 7 | 1 | 6 | `CLU-02` |
| [`node`](../modules.md#node) | 8 | 0 | 0 | 0 | `CLU-04` |
| [`lead`](../modules.md#lead) | 1 | 4 | 0 | 0 | `CLU-03` |
| [`member`](../modules.md#member) | 7 | 9 | 7 | 12 | `IAM-01`, `IAM-02`, `IAM-04` |
| [`zone`](../modules.md#zone) | 6 | 6 | 2 | 7 | `IAM-03` |
| [`session`](../modules.md#session) | 11 | 26 | 9 | 27 | `HRN-01`, `HRN-02`, `HRN-03` |
| [`guard`](../modules.md#guard) | 16 | 10 | 8 | 13 | `SEC-01` |
| [`post`](../modules.md#post) | 3 | 3 | 2 | 4 | `TEM-01` |
| [`surface`](../modules.md#surface) | 3 | 25 | 7 | 1 | `KRN-02`, `KRN-03`, `LIB-04`, `WEB-01`, `WEB-03`, `API-01`, `API-03`, `API-04`, `UPD-01` |
| [`env`](../modules.md#env) | 0 | 0 | 0 | 0 | `WAL-01`, `WAL-02` |
| [`task`](../modules.md#task) | 5 | 13 | 6 | 24 | `TSK-01`, `TSK-02`, `TSK-03` |
| [`message`](../modules.md#message) | 5 | 8 | 5 | 10 | `MSG-01`, `MSG-02` |
| [`context`](../modules.md#context) | 20 | 12 | 9 | 15 | `LIB-01`, `LIB-02`, `LIB-04` |
| [`price`](../modules.md#price) | 3 | 1 | 1 | 1 | `OPS-02` |
| [`usage`](../modules.md#usage) | 4 | 0 | 0 | 0 | `OPS-02` |
| [`alert`](../modules.md#alert) | 1 | 2 | 1 | 3 | `OPS-02` |
| [`telemetry`](../modules.md#telemetry) | 5 | 2 | 1 | 3 | `OPS-04` |
| [`stats`](../modules.md#stats) | 14 | 3 | 1 | 4 | `OPS-03` |
| [`allowance`](../modules.md#allowance) | 2 | 0 | 0 | 9 | `RES-03` |
| [`machine`](../modules.md#machine) | 1 | 0 | 0 | 15 | `RES-03` |
| [`resource`](../modules.md#resource) | 14 | 6 | 3 | 7 | `RES-01` |
| [`share`](../modules.md#share) | 2 | 2 | 2 | 5 | `RES-02` |
| [`run`](../modules.md#run) | 2 | 4 | 3 | 10 | `WAL-02`, `RUN-01` |
| [`check`](../modules.md#check) | 3 | 7 | 5 | 18 | `CHK-01`, `CHK-02` |
| [`repo`](../modules.md#repo) | 11 | 8 | 5 | 21 | `REP-01`, `REP-02`, `REP-03` |
| [`dispatch`](../modules.md#dispatch) | 0 | 6 | 1 | 4 | `HRN-05` |
| [`search`](../modules.md#search) | 2 | 0 | 1 | 0 | `LIB-03` |
| [`board`](../modules.md#board) | 6 | 2 | 6 | 4 | `STR-05`, `TEM-06`, `WEB-02` |
| [`human`](../modules.md#human) | 21 | 27 | 9 | 28 | `STR-04`, `IAM-01`, `TSK-03`, `TEM-02`, `TEM-03`, `TEM-04`, `TEM-05` |
| [`trouble`](../modules.md#trouble) | 13 | 9 | 2 | 11 | `OPS-01` |
| [`watch`](../modules.md#watch) | 7 | 12 | 2 | 22 | `STR-01`, `STR-02`, `STR-03`, `WEB-03`, `SEC-02` |
| [`learn`](../modules.md#learn) | 0 | 0 | 0 | 2 | `HRN-05` |
| [`translate`](../modules.md#translate) | 1 | 1 | 0 | 1 | `EXT-03` |
| [`history`](../modules.md#history) | 5 | 4 | 8 | 0 | `MSG-03` |

## 核心数据表

| 功能编号 | 职责 | 数量 | 表名 |
| --- | --- | --- | --- |
| `KRN-01` | SQLite 调度服务与原子写入管道 | 6 | `event`, `group_setting`, `job`, `made`, `reader`, `setting` |
| `KRN-05` | 内容寻址对象库 | 3 | `object`, `part`, `pin` |
| `CLU-01` | 多机账本复制与快照追赶 | 19 | `aside`, `block`, `bookmark`, `closed`, `closed_at`, `closing`, `ended`, `file_mark`, `head`, `home`, `hub`, `ledger`, `ledger_local`, `ledger_size`, `recovery`, `returned`, `sealing`, `stray`, `used_block` |
| `CLU-03` | 主节点选举与多数派共识 | 1 | `sealed` |

## 命令覆盖清单

以下清单按功能编号列出全部实时命令（共 343 条），每条命令均校验存在且仅归属一个功能行；完整参数见 [commands.md（英文）](../commands.md)。

| 功能编号 | 命令数 | 命令 |
| --- | --- | --- |
| `KRN-02` | 6 | [`up`](../commands.md#up), [`down`](../commands.md#down), [`restart`](../commands.md#restart), [`keep`](../commands.md#keep), [`service`](../commands.md#service), [`doctor`](../commands.md#doctor) |
| `KRN-03` | 3 | [`help`](../commands.md#help), [`version`](../commands.md#version), [`setting list`](../commands.md#setting-list) |
| `KRN-04` | 4 | [`log list`](../commands.md#log-list), [`log show`](../commands.md#log-show), [`log trace`](../commands.md#log-trace), [`log note`](../commands.md#log-note) |
| `STR-01` | 3 | [`server backup`](../commands.md#server-backup), [`server backups`](../commands.md#server-backups), [`server check`](../commands.md#server-check) |
| `STR-02` | 8 | [`server drill`](../commands.md#server-drill), [`server export`](../commands.md#server-export), [`server fetch`](../commands.md#server-fetch), [`server handoff`](../commands.md#server-handoff), [`server inherit`](../commands.md#server-inherit), [`server move`](../commands.md#server-move), [`server rest`](../commands.md#server-rest), [`server retire`](../commands.md#server-retire) |
| `STR-03` | 1 | [`server show`](../commands.md#server-show) |
| `STR-04` | 2 | [`erase`](../commands.md#erase), [`erase status`](../commands.md#erase-status) |
| `STR-05` | 3 | [`chapter list`](../commands.md#chapter-list), [`chapter close`](../commands.md#chapter-close), [`chapter reopen`](../commands.md#chapter-reopen) |
| `CLU-02` | 8 | [`link init`](../commands.md#link-init), [`link add`](../commands.md#link-add), [`link check`](../commands.md#link-check), [`link cut`](../commands.md#link-cut), [`link rename`](../commands.md#link-rename), [`link show`](../commands.md#link-show), [`zone move`](../commands.md#zone-move), [`lead take`](../commands.md#lead-take) |
| `CLU-03` | 4 | [`lead show`](../commands.md#lead-show), [`lead mode`](../commands.md#lead-mode), [`lead vote`](../commands.md#lead-vote), [`lead pass`](../commands.md#lead-pass) |
| `IAM-01` | 12 | [`member invite`](../commands.md#member-invite), [`member invites`](../commands.md#member-invites), [`member list`](../commands.md#member-list), [`member show`](../commands.md#member-show), [`member who`](../commands.md#member-who), [`member allow`](../commands.md#member-allow), [`member deny`](../commands.md#member-deny), [`member grant`](../commands.md#member-grant), [`member cut`](../commands.md#member-cut), [`member access`](../commands.md#member-access), [`member request`](../commands.md#member-request), [`member hand`](../commands.md#member-hand) |
| `IAM-02` | 3 | [`public on`](../commands.md#public-on), [`public off`](../commands.md#public-off), [`public show`](../commands.md#public-show) |
| `IAM-03` | 8 | [`zone open`](../commands.md#zone-open), [`zone close`](../commands.md#zone-close), [`zone list`](../commands.md#zone-list), [`zone set`](../commands.md#zone-set), [`zone shape`](../commands.md#zone-shape), [`zone health`](../commands.md#zone-health), [`vault open`](../commands.md#vault-open), [`vault set`](../commands.md#vault-set) |
| `IAM-04` | 3 | [`secret allow`](../commands.md#secret-allow), [`secret deny`](../commands.md#secret-deny), [`secret list`](../commands.md#secret-list) |
| `EXT-01` | 7 | [`type add`](../commands.md#type-add), [`type allow`](../commands.md#type-allow), [`type drop`](../commands.md#type-drop), [`type try`](../commands.md#type-try), [`type list`](../commands.md#type-list), [`type show`](../commands.md#type-show), [`why`](../commands.md#why) |
| `EXT-02` | 6 | [`extension add`](../commands.md#extension-add), [`extension drop`](../commands.md#extension-drop), [`extension list`](../commands.md#extension-list), [`extension show`](../commands.md#extension-show), [`extension on`](../commands.md#extension-on), [`extension off`](../commands.md#extension-off) |
| `EXT-03` | 1 | [`translate`](../commands.md#translate) |
| `MSG-01` | 9 | [`send`](../commands.md#send), [`say`](../commands.md#say), [`forward`](../commands.md#forward), [`withdraw`](../commands.md#withdraw), [`seen`](../commands.md#seen), [`thread`](../commands.md#thread), [`message list`](../commands.md#message-list), [`message show`](../commands.md#message-show), [`address list`](../commands.md#address-list) |
| `MSG-02` | 4 | [`ask`](../commands.md#ask), [`answer`](../commands.md#answer), [`wait`](../commands.md#wait), [`inbox`](../commands.md#inbox) |
| `MSG-03` | 12 | [`history enable`](../commands.md#history-enable), [`history disable`](../commands.md#history-disable), [`history status`](../commands.md#history-status), [`history snapshot`](../commands.md#history-snapshot), [`history list`](../commands.md#history-list), [`history changes`](../commands.md#history-changes), [`history get`](../commands.md#history-get), [`history slice`](../commands.md#history-slice), [`history context`](../commands.md#history-context), [`history publish`](../commands.md#history-publish), [`history input`](../commands.md#history-input), [`history receipt`](../commands.md#history-receipt) |
| `TSK-01` | 12 | [`task add`](../commands.md#task-add), [`task set`](../commands.md#task-set), [`task show`](../commands.md#task-show), [`task list`](../commands.md#task-list), [`task hand`](../commands.md#task-hand), [`task accept`](../commands.md#task-accept), [`task pass`](../commands.md#task-pass), [`task fail`](../commands.md#task-fail), [`task hold`](../commands.md#task-hold), [`task free`](../commands.md#task-free), [`task reopen`](../commands.md#task-reopen), [`task drop`](../commands.md#task-drop) |
| `TSK-02` | 5 | [`task graph`](../commands.md#task-graph), [`task chain`](../commands.md#task-chain), [`condition add`](../commands.md#condition-add), [`condition drop`](../commands.md#condition-drop), [`module list`](../commands.md#module-list) |
| `TSK-03` | 9 | [`order`](../commands.md#order), [`point add`](../commands.md#point-add), [`point set`](../commands.md#point-set), [`point mark`](../commands.md#point-mark), [`point reopen`](../commands.md#point-reopen), [`point drop`](../commands.md#point-drop), [`point list`](../commands.md#point-list), [`plan check`](../commands.md#plan-check), [`plan load`](../commands.md#plan-load) |
| `LIB-01` | 12 | [`write`](../commands.md#write), [`read`](../commands.md#read), [`decide`](../commands.md#decide), [`file list`](../commands.md#file-list), [`file log`](../commands.md#file-log), [`file set`](../commands.md#file-set), [`file accept`](../commands.md#file-accept), [`file decline`](../commands.md#file-decline), [`file drop`](../commands.md#file-drop), [`file follow`](../commands.md#file-follow), [`file release`](../commands.md#file-release), [`file undo`](../commands.md#file-undo) |
| `LIB-02` | 5 | [`kit show`](../commands.md#kit-show), [`kit allow`](../commands.md#kit-allow), [`vault list`](../commands.md#vault-list), [`vault export`](../commands.md#vault-export), [`vault import`](../commands.md#vault-import) |
| `LIB-03` | 1 | [`find`](../commands.md#find) |
| `LIB-04` | 5 | [`talk list`](../commands.md#talk-list), [`talk find`](../commands.md#talk-find), [`talk read`](../commands.md#talk-read), [`skill list`](../commands.md#skill-list), [`drill skill`](../commands.md#drill-skill) |
| `TEM-01` | 5 | [`agent join`](../commands.md#agent-join), [`agent leave`](../commands.md#agent-leave), [`agent move`](../commands.md#agent-move), [`agent posts`](../commands.md#agent-posts), [`agent record`](../commands.md#agent-record) |
| `TEM-02` | 14 | [`need`](../commands.md#need), [`settle`](../commands.md#settle), [`notice list`](../commands.md#notice-list), [`notice show`](../commands.md#notice-show), [`notice figures`](../commands.md#notice-figures), [`notice seen`](../commands.md#notice-seen), [`notice later`](../commands.md#notice-later), [`notice step`](../commands.md#notice-step), [`notice pass`](../commands.md#notice-pass), [`notice back`](../commands.md#notice-back), [`notice drop`](../commands.md#notice-drop), [`notice notyou`](../commands.md#notice-notyou), [`notice follow`](../commands.md#notice-follow), [`notice undo`](../commands.md#notice-undo) |
| `TEM-03` | 2 | [`standing list`](../commands.md#standing-list), [`standing drop`](../commands.md#standing-drop) |
| `TEM-04` | 7 | [`away on`](../commands.md#away-on), [`away off`](../commands.md#away-off), [`away show`](../commands.md#away-show), [`away seen`](../commands.md#away-seen), [`bell show`](../commands.md#bell-show), [`bell set`](../commands.md#bell-set), [`passkey begin`](../commands.md#passkey-begin) |
| `TEM-05` | 2 | [`halt`](../commands.md#halt), [`halt list`](../commands.md#halt-list) |
| `TEM-06` | 4 | [`page boot`](../commands.md#page-boot), [`page counts`](../commands.md#page-counts), [`page names`](../commands.md#page-names), [`page parts`](../commands.md#page-parts) |
| `HRN-01` | 2 | [`harness list`](../commands.md#harness-list), [`model list`](../commands.md#model-list) |
| `HRN-02` | 5 | [`harness add`](../commands.md#harness-add), [`harness set`](../commands.md#harness-set), [`harness drop`](../commands.md#harness-drop), [`harness check`](../commands.md#harness-check), [`harness try`](../commands.md#harness-try) |
| `HRN-03` | 28 | [`agent adopt`](../commands.md#agent-adopt), [`agent allow`](../commands.md#agent-allow), [`agent asks`](../commands.md#agent-asks), [`agent back`](../commands.md#agent-back), [`agent close`](../commands.md#agent-close), [`agent find`](../commands.md#agent-find), [`agent go`](../commands.md#agent-go), [`agent hold`](../commands.md#agent-hold), [`agent list`](../commands.md#agent-list), [`agent refuse`](../commands.md#agent-refuse), [`agent register`](../commands.md#agent-register), [`agent resume`](../commands.md#agent-resume), [`agent said`](../commands.md#agent-said), [`agent set`](../commands.md#agent-set), [`agent show`](../commands.md#agent-show), [`agent start`](../commands.md#agent-start), [`agent visit`](../commands.md#agent-visit), [`attach`](../commands.md#attach), [`enter`](../commands.md#enter), [`leave`](../commands.md#leave), [`note`](../commands.md#note), [`watch`](../commands.md#watch), [`me`](../commands.md#me), [`key add`](../commands.md#key-add), [`key drop`](../commands.md#key-drop), [`key list`](../commands.md#key-list), [`permit list`](../commands.md#permit-list), [`permit drop`](../commands.md#permit-drop) |
| `HRN-05` | 7 | [`next`](../commands.md#next), [`dispatch show`](../commands.md#dispatch-show), [`prefer add`](../commands.md#prefer-add), [`prefer drop`](../commands.md#prefer-drop), [`task give`](../commands.md#task-give), [`task split`](../commands.md#task-split), [`task take`](../commands.md#task-take) |
| `WAL-02` | 3 | [`env show`](../commands.md#env-show), [`env try`](../commands.md#env-try), [`env clear`](../commands.md#env-clear) |
| `RES-01` | 9 | [`resource add`](../commands.md#resource-add), [`resource set`](../commands.md#resource-set), [`resource drop`](../commands.md#resource-drop), [`resource on`](../commands.md#resource-on), [`resource off`](../commands.md#resource-off), [`resource list`](../commands.md#resource-list), [`resource show`](../commands.md#resource-show), [`lease list`](../commands.md#lease-list), [`member budget`](../commands.md#member-budget) |
| `RES-02` | 4 | [`share add`](../commands.md#share-add), [`share drop`](../commands.md#share-drop), [`share list`](../commands.md#share-list), [`prefer list`](../commands.md#prefer-list) |
| `CHK-01` | 11 | [`check add`](../commands.md#check-add), [`check set`](../commands.md#check-set), [`check drop`](../commands.md#check-drop), [`check allow`](../commands.md#check-allow), [`check run`](../commands.md#check-run), [`check list`](../commands.md#check-list), [`check show`](../commands.md#check-show), [`check judge`](../commands.md#check-judge), [`check judges`](../commands.md#check-judges), [`proof list`](../commands.md#proof-list), [`proof show`](../commands.md#proof-show) |
| `CHK-02` | 1 | [`check try`](../commands.md#check-try) |
| `REP-01` | 9 | [`repo get`](../commands.md#repo-get), [`repo set`](../commands.md#repo-set), [`repo show`](../commands.md#repo-show), [`repo hold`](../commands.md#repo-hold), [`repo free`](../commands.md#repo-free), [`repo land`](../commands.md#repo-land), [`repo revert`](../commands.md#repo-revert), [`landing list`](../commands.md#landing-list), [`landing show`](../commands.md#landing-show) |
| `REP-03` | 4 | [`repo issue`](../commands.md#repo-issue), [`repo pull`](../commands.md#repo-pull), [`issue list`](../commands.md#issue-list), [`pull list`](../commands.md#pull-list) |
| `RUN-01` | 4 | [`run`](../commands.md#run), [`run stop`](../commands.md#run-stop), [`run list`](../commands.md#run-list), [`run show`](../commands.md#run-show) |
| `WEB-01` | 4 | [`open`](../commands.md#open), [`top`](../commands.md#top), [`state`](../commands.md#state), [`follow`](../commands.md#follow) |
| `WEB-02` | 1 | [`sky replay`](../commands.md#sky-replay) |
| `WEB-03` | 3 | [`demo`](../commands.md#demo), [`demo clock`](../commands.md#demo-clock), [`guide`](../commands.md#guide) |
| `API-01` | 8 | [`batch`](../commands.md#batch), [`completion`](../commands.md#completion), [`set`](../commands.md#set), [`program add`](../commands.md#program-add), [`program set`](../commands.md#program-set), [`program drop`](../commands.md#program-drop), [`program list`](../commands.md#program-list), [`miss list`](../commands.md#miss-list) |
| `API-03` | 1 | [`mcp`](../commands.md#mcp) |
| `API-04` | 5 | [`connect`](../commands.md#connect), [`join`](../commands.md#join), [`pi`](../commands.md#pi), [`server`](../commands.md#server), [`server leave`](../commands.md#server-leave) |
| `SEC-01` | 18 | [`guard check`](../commands.md#guard-check), [`guard drop`](../commands.md#guard-drop), [`guard fine`](../commands.md#guard-fine), [`guard free`](../commands.md#guard-free), [`guard hold`](../commands.md#guard-hold), [`guard miss`](../commands.md#guard-miss), [`guard pass`](../commands.md#guard-pass), [`guard recall`](../commands.md#guard-recall), [`guard try`](../commands.md#guard-try), [`guard use`](../commands.md#guard-use), [`guard compare`](../commands.md#guard-compare), [`guard holds`](../commands.md#guard-holds), [`guard list`](../commands.md#guard-list), [`guard recalls`](../commands.md#guard-recalls), [`guard rules`](../commands.md#guard-rules), [`guard sample`](../commands.md#guard-sample), [`guard show`](../commands.md#guard-show), [`guard trace`](../commands.md#guard-trace) |
| `SEC-02` | 1 | [`server key`](../commands.md#server-key) |
| `OPS-01` | 11 | [`trouble add`](../commands.md#trouble-add), [`trouble close`](../commands.md#trouble-close), [`trouble fix`](../commands.md#trouble-fix), [`trouble join`](../commands.md#trouble-join), [`trouble list`](../commands.md#trouble-list), [`trouble note`](../commands.md#trouble-note), [`trouble part`](../commands.md#trouble-part), [`trouble quiet`](../commands.md#trouble-quiet), [`trouble retry`](../commands.md#trouble-retry), [`trouble send`](../commands.md#trouble-send), [`trouble show`](../commands.md#trouble-show) |
| `OPS-02` | 5 | [`price set`](../commands.md#price-set), [`price list`](../commands.md#price-list), [`alert add`](../commands.md#alert-add), [`alert drop`](../commands.md#alert-drop), [`alert list`](../commands.md#alert-list) |
| `OPS-03` | 4 | [`stats show`](../commands.md#stats-show), [`stats check`](../commands.md#stats-check), [`stats close`](../commands.md#stats-close), [`stats mark`](../commands.md#stats-mark) |
| `OPS-04` | 3 | [`telemetry show`](../commands.md#telemetry-show), [`telemetry on`](../commands.md#telemetry-on), [`telemetry off`](../commands.md#telemetry-off) |
| `UPD-01` | 2 | [`update`](../commands.md#update), [`uninstall`](../commands.md#uninstall) |
