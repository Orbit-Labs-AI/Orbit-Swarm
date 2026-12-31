import { MODULES } from "../../../core/modules.mjs";
import acp from "../../../harness/acp.json" with { type: "json" };
import { moduleMap } from "../../docs.mjs";
import { agent, area, box, dot, line, path, sign, stop, text, way, wide } from "../pen.mjs";

/** The names of what is installed, and how much of it there is, in whole hundreds, so that one more command doesn't make the picture old. */
const names = MODULES.map((one) => one.name), hundreds = (sum) => Math.floor(sum / 100) * 100;
const tables = hundreds([...moduleMap(MODULES).matchAll(/^.\w+. \| (\d+) \|/gm)].reduce((sum, [, n]) => sum + Number(n), 0));
const commands = hundreds(MODULES.reduce((sum, one) => sum + Object.keys(one.verbs ?? {}).length, 0));
/** Gemini CLI has left the product. */
const programs = acp.filter((one) => one.id !== "gemini").map((one) => one.name.replace(" CLI", "").replace("GitHub ", ""));

/** WORDS in lines of at most WIDTH; no line begins with a mark that closes. */
function broken(words, width, look = "small") {
  const rows = [""];
  for (const piece of words.match(/[!-~]+[，。；：、）]*|\s|[^!-~\s][，。；：、）]*/gu)) {
    if (wide((rows.at(-1) + piece).trimEnd(), look) > width) rows.push("");
    rows[rows.length - 1] = (rows.at(-1) + piece).trimStart();
  }
  return rows.map((one) => one.trimEnd());
}

/** The whole of Orbit Swarm: the hub with its entrances, modules and core, and below it the machine, the disk and the other computers. */
export default (say) => {
  const at = (i) => 72 + i * 126, left = 32, right = 848, step = 21, missing = new Set(names);
  const small = (x, y, words, width, most, look = "small soft") => {
    const rows = broken(words, width, look);
    if (rows.length > most) throw Error("No room for: " + words);
    return rows.map((one, i) => text(x, y + i * 17, one, look));
  };
  const cell = (x, y, name, remark, { width = 116, most = 3, code = false } = {}) => [text(x, y, name, code ? "code strong" : "name"), small(x, y + 19, remark, width, most)];
  const title = (y, name, remark, x = at(0)) => text(x, y, [[name, "large"], [remark, "small soft", 12]]);
  const known = (name) => { if (!missing.delete(name)) throw Error("No module is called " + name + ", or it stands here twice."); return name; };
  const station = (i, y, n, look, name, remark, code) => [stop(at(i) + 11, y, n, look), cell(at(i), y + 32, code ? known(name) : name, remark, { most: code ? 2 : 3, code })];

  const doors = 116, block = 178, gold = block + 78, rows = gold + 96, floor = rows + 14 * step + 20, core = floor + 62, second = core + 100, hub = second + 54;
  const group = (column, unit, name) => text(at(column * 2), rows + unit * step, name, "name");
  const list = (column, unit, all) => all.map(([name, remark], i) => {
    if (wide(remark, "small") > 162) throw Error("No room for: " + remark);
    return text(at(column * 2), rows + (unit + i) * step, known(name), "code strong") + text(at(column * 2) + 78, rows + (unit + i) * step, remark, "small soft");
  });

  const here = hub + 18, chain = here + 62, crew = chain + 66, disk = crew + 170, end = disk + 176, copy = at(3) + wide("board.db", "code strong") + 14;
  const speaks = [["Claude Code", say("stream-json over stdin", "stdin 上的 stream-json")], ["Codex", say("app-server, JSON-RPC", "app-server，JSON-RPC")], ["Pi", say("RPC, one JSON line each", "RPC，每条一行 JSON")]];
  const outside = [[say("Members", "成员的计算机"), say("own agents and keys, no copy", "自己的 Agent 和密钥，不存副本")], ["GitHub", say("branches, pull requests, issues", "分支、合并请求、议题")], [say("Notices", "通知"), say("Web Push, or the system's own", "Web Push 或系统通知")], [say("Telemetry", "遥测"), say("anonymous, daily, can be off", "每天一次，匿名，可以关闭")], [say("Models", "模型服务商"), say("all that agents read and write", "Agent 读写的内容")]];

  const body = [
    line(at(0) - 32, 24, at(0) - 8, 24, "way thick blue"), text(at(0), 28.6, say("A write, from command to page", "一次写入：从命令到网页"), "small"),
    line(at(2) - 8, 24, at(2) + 16, 24, "way thick gold"), text(at(2) + 24, 28.6, say("A request becomes merged code", "一份需求变成合入的代码"), "small"),
    line(at(4) + 8, 24, at(4) + 32, 24, "way thick ink"), text(at(4) + 40, 28.6, say("The copy on a second computer", "第二台计算机上的副本"), "small"),

    area(16, 44, 848, hub - 44), area(56, block, 768, floor - block, "deeper"),
    path("M" + [left, doors].join(" ") + "V" + (core - 16) + "Q" + [left, core, left + 16, core].join(" ") + "H" + (right - 16) + "Q" + [right, core, right, core - 16].join(" ") + "V" + doors, "way thick blue"),
    path("M" + [66, doors + 32.5].join(" ") + "H56Q" + [44, doors + 32.5, 44, doors + 44.5].join(" ") + "V" + (gold - 12) + "Q" + [44, gold, 56, gold].join(" ") + "H" + 806, "way thick gold"),

    title(78, say("Entrances", "入口"), say("all call the same functions, with the same rights", "调用同一组函数，受同样的权限约束")),
    stop(left, doors - 5, 1, "blue"), stop(right, doors - 5, 8, "blue"),
    text(at(0), doors, say("Command line", "命令行"), "name"), text(at(0), doors + 19, "swarm send", "code blue"), text(at(0), doors + 37, "swarm order", "code gold"),
    text(at(1), doors, "HTTP", "name"), text(at(1), doors + 19, "/do  /api", "code soft"), small(at(1), doors + 37, say("safe to repeat", "重试不会重复执行"), 116, 1),
    text(at(2), doors, "MCP", "name"), text(at(2), doors + 19, "swarm mcp", "code soft"), small(at(2), doors + 37, say("tools for agents", "给 Agent 的工具"), 116, 1),
    text(at(3), doors, say("Programs", "其他程序"), "name"), text(at(3), doors + 19, "program add", "code soft"), small(at(3), doors + 37, say("rights of its own", "单独命名和授权"), 116, 1),
    text(at(4), doors, say("Phone", "手机"), "name"), text(at(4), doors + 19, ":4725", "code soft"), small(at(4), doors + 37, say("by invitation", "凭邀请进入"), 116, 1),
    text(at(5), doors, say("Page", "网页"), "name"), text(at(5), doors + 19, "127.0.0.1:4724", "code soft"), small(at(5), doors + 37, say("follows the events", "随事件更新"), 116, 1),

    title(block + 30, say("Modules", "模块"), say(names.length + " modules, over " + tables + " tables and " + commands + " commands; they ask each other through functions", names.length + " 个模块，" + tables + " 多张数据表，" + commands + " 多个命令；彼此通过函数调用")),
    text(at(0), block + 58, say("Tasks and plans", "任务与规划"), "name"), text(at(2), block + 58, say("Agents and dispatch", "Agent 与调度"), "name"), text(at(4), block + 58, say("Checks and landing", "检查与合入"), "name"),
    sign(808, gold, "done", 22),
    station(0, gold, 1, "gold", "human", say("requests and your answers", "需求、提问和你的答复"), true), station(1, gold, 2, "gold", "task", say("the plan, and what waits for what", "任务、条件和先后关系"), true),
    station(2, gold, 3, "gold", "dispatch", say("chooses model, account, machine", "选定模型、账户和计算机"), true), station(3, gold, 4, "gold", "session", say("starts an agent, takes it up again", "启动 Agent，中断后接着做"), true),
    station(4, gold, 5, "gold", "check", say("tests each condition", "逐条测试验收条件"), true), station(5, gold, 6, "gold", "repo", say("merges it, syncs GitHub", "合入主线，同步 GitHub"), true),

    group(0, 1, say("Messages", "消息")), list(0, 2, [["message", say("what is said, and receipts", "消息、提问与回执")], ["guard", say("keys and smuggled orders", "拦下密钥和夹带指令")], ["translate", say("texts in your language", "把内容译成你的语言")]]),
    group(0, 6, say("Zones and people", "分区与成员")), list(0, 7, [["zone", say("parts of the project", "项目的各个部分")], ["member", say("people, devices, rights", "成员、设备与授权")], ["post", say("roles and handovers", "职位与交接")]]),
    group(0, 11, say("Troubles and watch", "故障与守护")), list(0, 12, [["trouble", say("faults, until solved", "故障，直到解决")], ["watch", say("backups, moves, drills", "备份、搬迁与演练")], ["log", say("what happened, in words", "用文字写下发生的事")]]),
    list(1, 0, [["resource", say("what is free, and leases", "余量与租约")], ["allowance", say("limits of each account", "各账户的额度")], ["share", say("what you lend to others", "借给别人用的部分")], ["learn", say("what earlier tasks teach", "从做过的任务里学")]]),
    group(1, 6, say("Context and library", "上下文与资料库")), list(1, 7, [["context", say("files, versions, skills", "文件、版本与技能")], ["search", say("one index over everything", "全文索引")]]),
    group(1, 10, say("Machines", "计算机")), list(1, 11, [["machine", say("load, memory, disk", "负载、内存与磁盘")], ["node", say("computers of members", "成员的计算机")], ["peer", say("your other computers", "你的其他计算机")], ["lead", say("vote of the majority", "按多数选出主机")]]),
    list(2, 0, [["run", say("test runs and their output", "测试的运行与输出")], ["env", say("walls, caches, services", "隔离、缓存与服务")]]),
    group(2, 3, say("Figures", "统计")), list(2, 4, [["stats", say("counted from the events", "由事件累计")], ["usage", say("tokens of every task", "每个任务的 token")], ["price", say("prices of the models", "各模型的价格")], ["board", say("what the page shows", "网页显示的内容")], ["alert", say("a figure over its limit", "数值越界时提醒")], ["telemetry", say("anonymous daily counts", "每天的匿名计数")]]),
    group(2, 11, say("Extensions", "扩展")), list(2, 12, [["type", say("your own types and rules", "自定义类型与规则")], ["extension", say("programs of your own", "自己写的程序")], ["surface", say("commands, page, settings", "命令、网页与设置")]]),

    title(core - 24, say("Core", "公共机制"), say("a write is saved whole before anybody hears of it", "一次写入先完整保存，再通知别人")),
    [[say("Declaration", "模块声明"), say("gives help, HTTP, MCP and rights", "生成帮助、HTTP、MCP 和权限")], [say("Rights", "权限"), say("five levels, from see to admin", "see 到 admin 五级，按分区授予")], ["Guard", say("looks for keys and false orders", "检查密钥和夹带的指令")], [say("Transaction", "事务"), say("one writer, all or nothing", "单一写入者，全部成功或全部撤回")], [say("Ledger", "账本"), say("a line names the sum of the last", "每行带有上一行的摘要")], [say("Events", "事件"), say("kept first, then told to all", "先保存，再发出")]].map(([name, remark], i) => station(i, core, i + 2, "blue", name, remark)),
    [[say("Clock", "时钟"), say("one deadline each, no polling", "到点执行，不轮询")], [say("Types", "类型"), say("fields of tasks and messages", "任务和消息的字段")], [say("Rule language", "规则语言"), say("true, false or not yet known", "真、假或尚未可知")], [say("Leases", "租约"), say("a place, lent for a time", "名额借出有期限")], [say("Objects", "文件内容"), say("each once, by its SHA-256", "相同内容只存一份")], [say("Jobs", "后台作业"), say("work that outlives a restart", "重启后仍能继续")]].map(([name, remark], i) => cell(at(i), second, name, remark, { most: 2 })),

    area(16, here, 528, end - here),
    title(here + 30, say("This computer", "这台计算机"), say("who starts whom, and what lies on disk", "谁启动谁，磁盘上有什么")),
    text(at(0), chain, say("Processes", "进程"), "name"),
    [[say("Keeper", "守护进程"), say("started by launchd or systemd", "由 launchd 或 systemd 启动")], [say("Hub", "调度服务"), say("all of the above in one process", "即上面的全部")], [say("Helpers", "辅助进程"), say("copies, tests, terminal", "备份、测试、终端")]].map(([name, remark], i, all) => [cell(at(i + 1), chain, name, remark, { width: i === 2 ? 88 : 116, most: 2 }), i < 2 ? way([[at(i + 1) + wide(name, "name") + 4, chain - 5], [at(i + 2) - 4, chain - 5]], { look: "soft" }) : ""]), way([[at(2) + 8, chain + 42], [at(2) + 8, crew]], { look: "soft", from: 0 }),
    agent(at(0) + 78, crew + 17, "blue"), text(at(0), crew + 22, "Agents", "name"), small(at(0), crew + 42, say("a process group each, behind Seatbelt or bubblewrap", "各有进程组，由 Seatbelt 或 bubblewrap 隔离"), 106, 4),
    box(at(1) - 14, crew, 352, 136, "sheet", 10), box(at(1) - 14, crew, 352, 136, "way soft", 10),
    speaks.map(([name, how], i) => text(at(1), crew + 24 + i * step, name, "small strong") + text(at(1) + 92, crew + 24 + i * step, how, "small soft")),
    text(at(1), crew + 24 + 3 * step, "ACP", "small strong"), small(at(1) + 92, crew + 24 + 3 * step, programs.join(", "), 236, 3),
    text(at(0), disk, say("Disk", "磁盘"), "name"), text(at(0), disk + 19, "~/.orbit-swarm", "code soft"), small(at(0), disk + 37, say("or SWARM_ROOT", "或 SWARM_ROOT"), 116, 1),
    [["wt", say("a checkout for each task", "每个任务一份检出")], ["objects", say("contents of files", "文件内容")], [say("Keychain", "钥匙串"), say("your keys", "密钥只在这里")]].map(([name, remark], i) => cell(at(i + 1), disk, name, remark, { code: i < 2, width: i === 2 ? 88 : 112, most: 2 })),
    [["live", say("each step as a line", "每一步一行记录")], ["backups", say("7 days, 4 weeks", "保留 7 天和 4 周")], ["board.db", say("tables, ledger", "数据表、账本")]].map(([name, remark], i) => cell(at(i + 1), disk + 68, name, remark, { code: true, width: i === 2 ? 88 : 112, most: 1 })),

    text(at(4), here + 30, say("Outside", "外部"), "large"),
    outside.map(([name, what], i) => [text(at(4), here + 62 + i * 42, name, "name"), text(at(4), here + 81 + i * 42, what, "small soft")]),
    way([[at(1) + 338, here + 62 + 4 * 42 - 5], [at(4) - 2, here + 62 + 4 * 42 - 5]], { look: "soft" }),
    text(at(0), disk + 136, say("Sockets", "端口"), "name"),
    [["hub.sock", say("for commands", "命令行")], [":4724 :4725", say("page, devices", "网页，外部设备")], [":4545", say("computers", "其他计算机")]].map(([name, remark], i) => cell(at(i + 1), disk + 136, name, remark, { code: true, width: i === 2 ? 88 : 112, most: 1 })),
    area(560, disk - 36, 304, end - disk + 36), text(at(4), disk - 6, say("Your other computers", "你的其他计算机"), "large"), text(at(4), disk + 16, say("each zone is written by one of them", "每个分区只由其中一台写入"), "small soft"),
    dot(copy, disk + 63, 5), way([[copy, disk + 63], [at(4) + 4, disk + 63]], { from: 5, to: 0 }),
    box(at(4) + 18, disk + 46, 40, 27, "sheet", 4), line(at(4) + 12, disk + 78, at(4) + 64, disk + 78, "way soft"),
    box(at(4) + 24, disk + 114, 28, 28, "sheet", 6), dot(at(4) + 38, disk + 128, 4, "ink"),
    [[say("The second", "第二台"), say("the whole record, over TLS 1.3", "全部记录，经 TLS 1.3 传输")], [say("The third", "第三台"), say("a vote: two of three decide", "只投票：三票中两票决定")]].map(([name, what], i) => [text(at(4) + 82, disk + 60 + i * 64, name, "name"), text(at(4) + 82, disk + 79 + i * 64, what, "small soft")])
  ];
  if (missing.size) throw Error("The architecture doesn't show the modules " + [...missing].join(", "));
  return {
    height: end + 16,
    title: say("All of Orbit Swarm: every module in one process, the core that they share, and the computers it runs on", "Orbit Swarm 全貌：所有模块在一个进程里，共用一套机制，下面是它运行的计算机"),
    about: say("Three parts of one process lie below each other. Entrances: command line, HTTP, MCP, programs, phone and page. Modules, by name: tasks and plans, agents and dispatch, checks and landing, messages, zones and people, troubles and watch, context and library, machines, figures, extensions. Core: declaration, rights, guard, transaction, ledger, events, clock, types, rule language, leases, objects, jobs. Blue: a write runs from the command swarm send through rights, guard, transaction, ledger and events to the page. Gold: swarm order runs through human, task, dispatch, session, check and repo to merged code. Below: the keeper starts the hub, the hub starts helpers and agents, which run behind the wall of the system; checkouts, contents, backups and board.db lie on the disk. Outside: members' computers, GitHub, notices, telemetry and models. Black: a second computer of your own keeps the whole record, a third one votes.", "同一个进程由上到下分三部分。入口：命令行、HTTP、MCP、其他程序、手机和网页。模块逐个列出名称：任务与规划、Agent 与调度、检查与合入、消息、分区与成员、故障与守护、上下文与资料库、计算机、统计、扩展。公共机制：模块声明、权限、guard、事务、账本、事件、时钟、类型、规则语言、租约、文件内容、后台作业。蓝线：一次写入从命令 swarm send 经过权限、guard、事务、账本和事件到达网页。金线：swarm order 经过 human、task、dispatch、session、check 和 repo 变成合入的代码。下方：守护进程启动调度服务，调度服务启动辅助进程和 Agent，Agent 在系统的隔离中运行；检出、文件内容、备份和 board.db 在磁盘上。外部：成员的计算机、GitHub、通知、遥测和模型服务商。黑线：你的第二台计算机保存全部记录，第三台参与投票。"),
    body
  };
};
