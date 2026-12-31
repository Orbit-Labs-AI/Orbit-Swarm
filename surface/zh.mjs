import { CMD_ZH, WORDS_ZH } from "./help-zh.mjs";

export { CMD_ZH, WORDS_ZH };

export const ZH_RIGHT = Object.freeze({
  see: "查看 (see)",
  say: "发言 (say)",
  work: "协作 (work)",
  lead: "主管 (lead)",
  admin: "管理员 (admin)",
  own: "本机主人 (own)"
});

export function zhSay(fn) {
  return CMD_ZH[fn.name]?.say ?? fn.say;
}

export function zhOption(fn, key, enDesc) {
  if (fn?.about && Object.hasOwn(fn.about, key)) {
    return CMD_ZH[fn.name]?.about?.[key] ?? enDesc;
  }
  return WORDS_ZH[key] ?? enDesc;
}

const ZH_BOARD = Object.freeze({ task: "任务", notice: "通知", message: "消息", context: "资料", role: "角色", check: "检查", figure: "指标" });

const ZH_PATTERNS = Object.freeze({
  "there is no task {id}": "没有任务 {id}",
  "there is no zone {id}": "没有分区 {id}",
  "there is no session {who}": "没有会话 {who}",
  "there is no notice {n}": "没有通知 {n}",
  "there is no halt #{n}": "没有编号为 #{n} 的暂停。",
  "there is no message #{n}": "没有 #{n} 这条消息",
  "there is no point {n} on {id}": "{id} 中没有第 {n} 条需求",
  "no guide named {role}; try swarm guide": "没有名为 {role} 的指南，请运行 swarm guide 查看",
  "this harness has no native interface; use swarm watch {name}": "该 Harness 没有原生交互界面，请改用 swarm watch {name}",
  "{name} has an active visit in the {surface} since {at}; leave there first, or use --now": "{name} 自 {at} 起已在 {surface} 中被接管；请先退出，或加 --now 切换",
  "use one line of at most {limit} characters": "请使用不超过 {limit} 个字符的单行内容"
});

const ZH_EXACT_ERRORS = Object.freeze({
  "unknown command: swarm help": "未知命令，请运行 swarm help 查看帮助。",
  "give a command: swarm help": "请提供一个命令；运行 swarm help 查看全部命令。",
  "The hub was stopped. Start it with swarm up.": "调度服务已停止，请运行 swarm up 启动。",
  "start the hub with swarm up": "请先运行 swarm up 启动调度服务。",
  "only the local owner controls this installation": "只有本机主人可以管理此安装。",
  "only the local person controls this installation": "只有本机主人可以管理此安装。",
  "only the local owner can take over an agent": "只有本机主人可以接管 Agent。",
  "answer at the local terminal or on the board": "请在本机终端或网页看板上答复。",
  "use the local terminal": "请在本机终端执行此命令。",
  "start the conversation from the local terminal": "请在本机终端发起对话。",
  "the native interface needs an interactive terminal": "原生交互界面需要交互式终端。",
  "this session needs an assigned SWARM_DOOR": "当前会话需要已分配的 SWARM_DOOR。",
  "wait for the step or use --now": "请等待当前步骤结束，或加 --now 立即接管。",
  "wait for the conversation to open": "请等待对话建立后再试。",
  "no local agent": "本机没有找到该 Agent。",
  "no harness is connected; run swarm connect": "尚未接入任何 Harness，请先运行 swarm connect。",
  "choose an open zone": "请指定一个已打开的分区（--zone）。",
  "there is no such item": "内容不存在。",
  "there is no such file": "没有这个文件。",
  "there is no such local file": "没有这个本地文件。",
  "there is no own session here": "这里没有自己登记的对话。",
  "play is available only in the isolated example": "play 模拟代理仅在独立示例（swarm demo）中可用。",
  "Gemini CLI is no longer supported; use Antigravity (agy) instead.": "Gemini CLI 已不再支持，请改用 Antigravity（agy）。",
  "the member line is offline": "成员连接当前离线。",
  "Stop the running board with swarm down before joining or leaving.": "加入或离开前请先运行 swarm down 停止运行中的看板。",
  "use a new root for a member device; this installation already has a board": "此目录已有看板；作为成员设备加入请使用新的 SWARM_ROOT。",
  "device names must start with a lowercase letter and use only lowercase letters, digits, hyphens or underscores (up to 48 characters)": "设备名称必须以小写字母开头，只能包含小写字母、数字、连字符或下划线（最多 48 个字符）。",
  "the connection ended; check the result before another call": "连接已断开；再次执行前请先确认结果。",
  "could not open the board; try swarm open --no-browser": "无法自动打开浏览器；请尝试 swarm open --no-browser。",
  "Choose bash, zsh or fish": "请选择 bash、zsh 或 fish。",
  "Start the selected board with swarm up before opening top.": "打开 top 前请先运行 swarm up 启动所选看板。",
  "Use --agent for board diagnosis, not with --install.": "--agent 用于诊断运行中的看板，不能与 --install 同时使用。",
  "There is no board to retire.": "没有可退役的看板。",
  "Only the local owner may retire this server.": "只有本机主人可以退役此服务器。",
  "Retirement is permanent. Verify your export first, then re-run with --yes.": "退役操作不可逆。请先核验导出内容，再加 --yes 重新运行。",
  "this command has no list to continue": "此命令没有可继续翻页的列表。",
  "this page no longer matches; start the list again": "该分页已失效，请重新查询列表。",
  "this is a defect of ours": "这是程序内部缺陷。",
  "uninstall cancelled": "已取消卸载。",
  "--confirm-path requires --detach": "--confirm-path 必须与 --detach 一起使用。",
  "installation inventory changed; review the new inventory before uninstalling": "安装清单已变化，请复核新清单后再卸载。",
  "service file changed; check the service before uninstalling": "服务配置已变化，请检查服务后再卸载。",
  "worktrees changed during shutdown; aborting uninstall so you can review the new inventory": "停止期间工作树有变动，已中止卸载以便复核清单。",
  "only the local owner may do this": "只有本机主人可以执行此操作。",
  "only the local owner may answer": "只有本机主人可以答复。",
  "Allowing a secret requires interactive terminal confirmation; run swarm secret allow from an interactive terminal.": "授权密钥需要交互式终端确认；请在交互式终端中运行 swarm secret allow。",
  "Secret authorization cancelled.": "已取消密钥授权。",
  "key file permissions are too open; expected mode 0600": "密钥文件权限过于宽松，应为 0600。",
  "Ask another lead to edit this check": "请让另一位主管修改此检查。",
  "Ask an independent lead to approve": "请让独立主管批准此检查。",
  "Ask another lead to retire this check": "请让另一位主管退役此检查。",
  "this task needs a different model family": "此任务需要由不同模型家族执行或验证。"
});

function fillPattern(template, values = {}) {
  return template.replace(/\{([a-zA-Z][\w-]*)\}/g, (_, key) => Object.hasOwn(values, key) ? String(values[key]) : `{${key}}`);
}

export function zhError(details) {
  if (!details) return "";
  if (details.pattern && Object.hasOwn(ZH_PATTERNS, details.pattern)) {
    return fillPattern(ZH_PATTERNS[details.pattern], details.values);
  }
  const say = String(details.say ?? details.message ?? "");
  if (Object.hasOwn(ZH_EXACT_ERRORS, say)) return ZH_EXACT_ERRORS[say];
  const rules = [
    [/^unknown command; near: (.+)$/, (_, near) => `未知命令；相近命令：${near}`],
    [/^unknown command; use swarm (.+)$/, (_, cmd) => `未知命令；请改用 swarm ${cmd}。`],
    [/^multiple boards registered \((.+)\); detach extra boards with 'swarm uninstall --detach ROOT' first$/, (_, list) => `已注册多个看板（${list}）；请先运行 'swarm uninstall --detach ROOT' 解除多余看板注册。`],
    [/^processes survived shutdown \((.+)\); uninstall aborted$/, (_, list) => `停止后仍有进程残留（${list}），已中止卸载。`],
    [/^refusing uninstall: unclear ownership of (.+)$/, (_, dir) => `拒绝卸载：无法确认 ${dir} 的归属。`],
    [/^No command (.+); try swarm help$/, (_, cmd) => `没有命令 ${cmd}；请运行 swarm help 查看帮助。`],
    [/^there is no setting (.+)$/, (_, name) => `没有设置项 ${name}。`],
    [/^there is no zone (.+?); choose (.+)$/, (_, name, options) => `没有分区 ${name}；可选分区：${options}。`],
    [/^there is no zone (.+)$/, (_, name) => `没有分区 ${name}。`],
    [/^there is no halt #(\S+)$/, (_, n) => `没有编号为 #${n} 的暂停。`],
    [/^there is no (\S+) type (.+?) \(swarm type list --board (\S+)\)$/, (_, board, name, kind) => `没有${ZH_BOARD[board] ?? board}类型 ${name}（运行 swarm type list --board ${kind} 查看）。`],
    [/^there is no (\S+) type (.+)$/, (_, board, name) => `没有${ZH_BOARD[board] ?? board}类型 ${name}。`],
    [/^there is no task (?!type )(.+?)(?: \(swarm task list\))?$/, (_, id) => `没有任务 ${id}（运行 swarm task list 查看）。`],
    [/^there is no session (.+?)(?: \(swarm agent list --all\))?$/, (_, who) => `没有会话 ${who}（运行 swarm agent list --all 查看）。`],
    [/^there is no notice (?!type )(.+)$/, (_, id) => `没有通知 ${id}。`],
    [/^only the hub may raise (.+) notices; use swarm need decide, act or read$/, (_, type) => `只有调度服务可以发起 ${type} 通知；请改用 swarm need decide、act 或 read。`],
    [/^(.+) asks to (decide|act|read): swarm need (decide|act|read)$/, (_, type, form) => `${type} 属于 ${form} 类型，请改用：swarm need ${form}。`],
    [/^there is no person (.+)$/, (_, name) => `没有成员 ${name}。`],
    [/^(.+) has no option --(.+); to include it in the text put -- before it$/, (_, cmd, opt) => `${cmd} 不支持选项 --${opt}；若作为正文内容，请在其前加 --。`],
    [/^--(.+) needs a value$/, (_, opt) => `选项 --${opt} 需要提供参数值。`],
    [/^--(.+) takes no value$/, (_, opt) => `选项 --${opt} 不接受参数值。`],
    [/^--(.+) can stand there once$/, (_, opt) => `选项 --${opt} 只能指定一次。`],
    [/^a ([a-z][\w-]*) needs ([a-z][\w-]*): --set ([a-z][\w-]*)=…$/, (_, kind, field, opt) => `${({ vote: "投票", approval: "审批", relay: "接力", question: "提问", announcement: "公告", decision: "决策" })[kind] ?? kind}缺少必填字段 ${field}：请加 --set ${opt}=…。`],
    [/^(.+) is missing; write the number without #: (.+)$/, (_, label, cmd) => `缺少必需参数：${label}；请直接写编号（不要加 #）：${cmd}。`],
    [/^(.+) is missing$/, (_, label) => `缺少必需参数：${label}。`],
    [/^missing (.+)$/, (_, what) => `缺少必需参数：${what}。`],
    [/^approve check (C\d+) first \((swarm check allow C\d+)\) before allowing a secret for it$/, (_, id, cmd) => `请先批准检查 ${id}（运行 ${cmd}），再授权该检查使用密钥。`],
    [/^this is a defect of ours, kept as trouble (\d+)$/, (_, id) => `这是程序内部缺陷，已记录为故障 #${id}。`],
    [/^unknown service action: (.+) \(use show, on, or off\)$/, (_, act) => `未知的服务操作：${act}（可用 show、on 或 off）。`],
    [/^point ([^ ]+) of (T\d+) was already accepted; send it back for changes with (swarm point reopen .+?), or add a new point with (swarm order .+)$/, (_, n, ref, reopenCmd, orderCmd) => `${ref} 的第 ${n} 条要求已验收，不能静默改写；请用 ${reopenCmd} 退回修改，或用 ${orderCmd} 新增一条要求。`],
    [/^point ([^ ]+) of (T\d+) was already accepted; reopen it with (swarm point reopen .+?)(?:, or revert landed work with (swarm repo revert T\d+))?$/, (_, n, ref, reopenCmd, revertCmd) => `${ref} 的第 ${n} 条要求已验收，不能直接划掉；请用 ${reopenCmd} 退回修改${revertCmd ? `，或用 ${revertCmd} 回退已合入的改动` : ""}。`],
    [/^(T\d+) has no committed changes to hand in\. Commit your changes in the assigned checkout and run swarm task hand T\d+ again, or if no repository change is needed, tell your lead \(or mark the point already \/ drop the task\)\.$/, (_, ref) => `${ref} 没有可提交的代码改动。请先在分配的工作目录提交变更后再运行 swarm task hand ${ref}；如无需改动代码，请告知负责人（或将对应要点标记为 already / 取消任务）。`]
  ];
  for (const [re, format] of rules) {
    const m = re.exec(say);
    if (m) return format(...m);
  }
  return say;
}
