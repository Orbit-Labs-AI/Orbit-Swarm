import { MODULES } from "../../../core/modules.mjs";
import acp from "../../../harness/acp.json" with { type: "json" };
import { box, line, text, way, wide } from "../pen.mjs";
import { mix } from "../style.mjs";

/**
 * Every installed module in core/modules.mjs maps cleanly to one architectural subsystem
 * shown in this diagram. Adding or removing a module triggers a drift error.
 */
export const ARCHITECTURE_DOMAINS = Object.freeze({
  accessGate: ["surface", "board", "guard", "member"],
  messageBoard: ["message", "human", "translate"],
  taskBoard: ["task", "session", "learn"],
  artifactLibrary: ["context", "search", "type", "extension"],
  dispatchBudgets: ["dispatch", "allowance", "price", "usage", "resource", "share", "machine"],
  zonesIsolation: ["zone", "post"],
  checksRepo: ["check", "run", "env", "repo"],
  watchTelemetry: ["watch", "trouble", "stats", "alert", "telemetry"],
  storageReplication: ["log", "peer", "lead", "node"],
});

const moduleNames = MODULES.map((one) => one.name);
const mappedModules = Object.values(ARCHITECTURE_DOMAINS).flat();
const acpNames = acp.filter((one) => one.id !== "gemini").map((one) => one.name);

function verifyModuleCoverage() {
  const seen = new Set();
  for (const name of mappedModules) {
    if (seen.has(name)) throw Error("Architecture maps module twice: " + name);
    seen.add(name);
  }
  const missing = moduleNames.filter((name) => !seen.has(name));
  const extra = mappedModules.filter((name) => !moduleNames.includes(name));
  if (missing.length) throw Error("Architecture does not map modules: " + missing.join(", "));
  if (extra.length) throw Error("Architecture maps unknown modules: " + extra.join(", "));
}
verifyModuleCoverage();

/** Minimal 20x20 stroke icons matching web/icons.js (1.5px stroke language, round caps/joins). */
const ICONS = {
  terminal: ["M4.5 6.5l3.5 3.5-3.5 3.5", "M10.5 13.5h5"],
  window: ["M3.25 4.5h13.5a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5V6a1.5 1.5 0 0 1 1.5-1.5Z", "M1.75 8h16.5"],
  http: ["M4.5 7.5h11m-2.75-2.75L15.5 7.5l-2.75 2.75", "M15.5 12.5h-11m2.75-2.75L4.5 12.5l2.75 2.75"],
  mcp: ["M7.5 4.5v4M12.5 4.5v4M5.5 8.5h9v2.25a4.5 4.5 0 0 1-9 0V8.5ZM10 15.25v2.25"],
  bot: ["M6.5 6.5L3 10l3.5 3.5M13.5 6.5L17 10l-3.5 3.5M11.25 4.75l-2.5 10.5"],
  registry: ["M6 3.5h5.5L15.5 7.5v9a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 6 3.5Z", "M11.5 3.5v4h4M7.5 10.5h5M7.5 13.25h3.5"],
  lock: ["M6 9h8a1.5 1.5 0 0 1 1.5 1.5v4.5a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 15v-4.5A1.5 1.5 0 0 1 6 9Z", "M7 9V6.5a3 3 0 0 1 6 0V9"],
  shield: ["M10 3.25l6 2.5v4.5c0 3.5-2.4 5.75-6 7-3.6-1.25-6-3.5-6-7v-4.5l6-2.5Z", "m7.5 10 1.75 1.75 3.25-3.5"],
  messages: ["M5 4h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9.5L6.25 16.75V14H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z", "M6.75 7.75h6.5M6.75 10.5h4"],
  tasks: ["M5.5 3.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9A2.25 2.25 0 0 1 5.5 3.25Z", "m6.75 10.25 2.25 2.25 4.25-4.75"],
  library: ["M10 6v10.5M10 6C8.5 4.7 6 4.25 3 4.25v10.5c3 0 5.5.45 7 1.75 1.5-1.3 4-1.75 7-1.75V4.25c-3 0-5.5.45-7 1.75Z"],
  clock: ["M10 3.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5Z", "M10 6.25V10l2.75 1.75"],
  scope: ["m10 3.25 6.75 3.5L10 10.25 3.25 6.75z", "m3.25 10 6.75 3.5L16.75 10M3.25 13.25 10 16.75l6.75-3.5"],
  checks: ["m3.25 5.75 1.25 1.25 2.25-2.5M3.25 13l1.25 1.25 2.25-2.5M10 6h6.75M10 13.25h6.75"],
  operations: ["M2.75 10.5h3l2-6 4 11.5 2-5.5h3.5"],
  db: ["M4.5 6c0-1.4 2.46-2.5 5.5-2.5s5.5 1.1 5.5 2.5-2.46 2.5-5.5 2.5S4.5 7.4 4.5 6Z", "M4.5 6v8c0 1.4 2.46 2.5 5.5 2.5s5.5-1.1 5.5-2.5V6", "M4.5 10c0 1.4 2.46 2.5 5.5 2.5s5.5-1.1 5.5-2.5"],
  blob: ["M10 3.25l6 3.25v7l-6 3.25-6-3.25v-7l6-3.25Z", "M10 10v6.75M10 10l6-3.5M10 10L4 6.5"],
  backup: ["M4.5 6.5h11v9a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5v-9Z", "M3.5 4h13v2.5h-13V4ZM8.25 10.5h3.5"],
  keeper: ["M16 8.25A6.25 6.25 0 0 0 4.65 7M4 11.75A6.25 6.25 0 0 0 15.35 13", "M4.25 3.75V7h3.25M15.75 16.25V13H12.5"],
  cluster: ["M10 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM5 12.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM15 12.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z", "M8.8 7.1 6.2 12.7M11.2 7.1l2.6 5.6M7 14.5h6"],
  people: ["M7.75 9.5a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM2.75 16c.2-2.65 2.2-4 5-4s4.8 1.35 5 4", "M12.75 4.3a2.5 2.5 0 0 1 0 4.9M14.5 12.2c1.7.5 2.65 1.75 2.75 3.8"],
  cloud: ["M6.5 15h7.75a3 3 0 0 0 .35-5.98A4.5 4.5 0 0 0 6 8.25 3.25 3.25 0 0 0 6.5 15Z"],
};

const icon = (name, x, y, look = "soft", size = 16) =>
  `<g transform="translate(${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}) scale(${(size / 20).toFixed(3)})">` +
  ICONS[name].map((d) => `<path class="ico ${look}" d="${d}"/>`).join("") +
  "</g>";

/** A crisp bidirectional vertical connector with arrowheads at both ends. */
const biWay = (x, y1, y2, look) => {
  const mid = (y1 + y2) / 2;
  return way([[x, mid], [x, y1]], { look, from: 0, to: 1 }) + way([[x, mid], [x, y2]], { look, from: 0, to: 1 });
};

/** Small crisp chevron separator inside the security gate strip. */
const chevron = (x, cy, look = "blue") =>
  `<path class="ico ${look}" d="M${Math.round((x - 3) * 10) / 10} ${cy - 5}l5 5-5 5"/>`;

/** Width helper scaled cleanly to 14px (pen.mjs wide uses 15px for base, 13px for small/code). */
const wide14 = (words, bold = false) => wide(words, bold ? "name" : "") * (14 / 15);

/**
 * Orbit Swarm core architecture: 4 crisp horizontal layers with a split bottom runtime/cluster tier.
 * Wide 1200x804 composition tuned for 5-second scannability on GitHub README (light & dark, EN & ZH).
 */
export default (say, c) => {
  const W = 1200, H = 804;
  const isDark = c.ground === "#0d1119";
  const layerFill = isDark ? "#121822" : "#f4f5f7";
  const cardFill = isDark ? "#161e2b" : "#ffffff";
  const subBandFill = isDark ? "#0f1520" : "#fafbfc";
  const border = isDark ? "#222a36" : "#dce0e6";
  const cardBorder = isDark ? "#273244" : "#dce0e6";
  const blueBorder = mix(c.blue, c.ground, isDark ? 0.42 : 0.34);
  const goldBorder = mix(c.gold, c.ground, isDark ? 0.44 : 0.38);
  const blueTint = mix(c.blue, c.ground, isDark ? 0.14 : 0.08);
  const goldTint = mix(c.gold, c.ground, isDark ? 0.12 : 0.09);

  // Strict 4-step editorial type scale: 21px title, 15px section/card titles, 14px body/sub-copy, 13px technical code tokens
  const style =
    `.outer{fill:none;stroke:${border};stroke-width:1}` +
    `.layer{fill:${layerFill};stroke:${border};stroke-width:1}` +
    `.layer-gold{fill:${goldTint};stroke:${goldBorder};stroke-width:1}` +
    `.sub-band{fill:${subBandFill};stroke:${blueBorder};stroke-width:1}` +
    `.card{fill:${cardFill};stroke:${cardBorder};stroke-width:1}` +
    `.card-blue{fill:${cardFill};stroke:${blueBorder};stroke-width:1.15}` +
    `.card-gold{fill:${cardFill};stroke:${goldBorder};stroke-width:1.15}` +
    `.gate-strip{fill:${blueTint};stroke:${blueBorder};stroke-width:1}` +
    `.wall-strip{fill:${goldTint};stroke:${goldBorder};stroke-width:1}` +
    `.arch-title{font-size:21px;font-weight:600;fill:${c.ink}}` +
    `.sec-title{font-size:15px;font-weight:600;fill:${c.ink}}` +
    `.sec-title.gold{fill:${c.brown}}` +
    `.card-title{font-size:14px;font-weight:600;fill:${c.ink}}` +
    `.body{font-size:14px;font-weight:400;fill:${c.ink}}` +
    `.body.soft{fill:${c.soft}}.body.blue{fill:${c.blue}}.body.gold{fill:${c.brown}}` +
    `.body.strong{font-weight:600}` +
    `.ico{fill:none;stroke:${c.soft};stroke-width:1.85;stroke-linecap:round;stroke-linejoin:round}` +
    `.ico.blue{stroke:${c.blue}}.ico.gold{stroke:${c.gold}}.ico.ink{stroke:${c.ink}}` +
    `.div{stroke:${border};stroke-width:1}`;

  // Header legend (right-aligned dynamically from exact measured 14px text widths)
  const leg2Label = say("Durable ledger & sandbox runtime", "持久化账本与沙箱运行流");
  const leg1Label = say("Command, write & live SSE", "命令写入与 SSE 实时事件");
  const leg2TextX = 1172 - wide14(leg2Label);
  const leg2ArrowStart = leg2TextX - 34;
  const leg1TextX = leg2ArrowStart - 24 - wide14(leg1Label);
  const leg1ArrowStart = leg1TextX - 34;

  // Layer 1: 5 aligned entry cards across x=40..1160 (total 1120px)
  const entryW = 214, entryGap = 12.5, entryY = 98, entryH = 48;
  const entries = [
    ["terminal", say("CLI", "命令行"), "swarm", true],
    ["window", say("Web & Mobile PWA", "网页与移动端 PWA"), ":4724 / :4725 SSE", true],
    ["http", "HTTP API", "/do  /api  SSE", true],
    ["mcp", say("MCP", "MCP 工具"), "swarm mcp", true],
    ["bot", say("Program Bots", "程序身份与脚本"), say("Scoped tokens, SDK", "独立令牌与 SDK"), false],
  ];

  // Layer 1 Gate strip stages (x=40..1160, y=160..194) — mathematically balanced spacing!
  const gateY = 160, gateH = 34, gateMid = gateY + gateH / 2, gateTextY = gateY + 21.5;
  const s1Title = say("Declaration Registry", "模块声明注册表");
  const s1Sub = say("schema & routes", "路由与参数");
  const s2Title = say("5-Level Rights (ACL)", "五级权限 (ACL)");
  const s2Sub = "see / say / work / lead / admin";
  const s3Title = say("Guard", "guard 防护");
  const s3Sub = say("secrets & prompt defense", "密钥拦截与提示词防御");

  // Stage 1 aligns its icon at x=52 and text at x=74 — exact same left rail as CLI & swarm above!
  const s1IcoX = 52;
  const s1W = 22 + wide14(s1Title, true) + 8 + wide14(s1Sub);
  const s2W = 22 + wide14(s2Title, true) + 8 + wide(s2Sub, "code");
  const s3W = 22 + wide14(s3Title, true) + 8 + wide14(s3Sub);
  const gateSpan = 1148 - s1IcoX;
  const stageGap = (gateSpan - (s1W + s2W + s3W)) / 2;
  const chev1X = s1IcoX + s1W + stageGap / 2;
  const s2IcoX = s1IcoX + s1W + stageGap;
  const chev2X = s2IcoX + s2W + stageGap / 2;
  const s3IcoX = s2IcoX + s2W + stageGap;

  // Layer 2A: Three Unified Boards (x=52..1148, total 1096px -> 3 x 356 + 2 x 14)
  const boardY = 294, boardH = 66, boardW = 356, boardGap = 14;
  const boards = [
    [
      "messages",
      say("Message Board", "消息看板"),
      say("Threads, quorum votes & asks", "讨论串、表决与人工问答"),
      say("Delivery & read receipts", "按成员记录投递与已读回执"),
    ],
    [
      "tasks",
      say("Task Board", "任务看板"),
      say("Plan DAG, rounds & briefs", "任务依赖图、轮次与说明"),
      say("2-family verify & Git landing", "双模型族验证与原子合入主线"),
    ],
    [
      "library",
      say("Artifact Library", "资料库与产物"),
      say("Versioned docs, kits & skills", "版本化文档、资料包与技能"),
      say("Auto-merge & FTS search", "版本自动合并与全站全文检索"),
    ],
  ];

  // Layer 2B: 4 Orchestration & Control Plane cards (x=40..1160, total 1120px -> 4 x 271 + 3 x 12)
  const ctrlY = 398, ctrlH = 66, ctrlW = 271, ctrlGap = 12;
  const controls = [
    [
      "clock",
      say("Dispatch & Budgets", "调度与额度"),
      say("Model, account & host routing", "模型、账户与机器择优派发"),
      say("Quotas, leases & spend caps", "配额管控、租约与消费上限"),
    ],
    [
      "scope",
      say("Zones & Isolation", "分区与隔离"),
      say("Hierarchy, posts & handovers", "层级分区、职位与交接"),
      say("ACL walls & hidden zones", "严格权限墙与隐藏分区"),
    ],
    [
      "checks",
      say("Checks & Repo", "检查与代码库"),
      say("Verifiers, rubrics & flake gates", "验收条件、评分与稳态门禁"),
      say("Worktrees & GitHub PR sync", "独立工作树与 GitHub 同步"),
    ],
    [
      "operations",
      say("Watch, Troubles & Telemetry", "守护、故障与遥测"),
      say("Self-healing & backup drills", "故障自愈与定期备份演练"),
      say("Event metrics & opt-out counts", "事件指标与可关闭匿名计数"),
    ],
  ];

  // Layer 3: Durable Storage & Replication Foundation (5 cards across x=40..1160, total 1120px)
  const storeY = 532, storeH = 54;
  const storeCards = [
    {
      x: 40, w: 352, gold: true, ico: "db",
      title: say("SQLite WAL Ledger", "SQLite WAL 账本"),
      badge: "board.db",
      sub: say("Single-writer atomic commits & events", "单写者原子提交、fullfsync 与事件流"),
    },
    {
      x: 402, w: 182, ico: "blob",
      title: say("Content Blobs", "内容寻址存储"),
      sub: say("SHA-256 deduplicated", "SHA-256 去重对象"),
    },
    {
      x: 594, w: 182, ico: "lock",
      title: say("OS Keychain", "系统钥匙串"),
      sub: say("Secrets stay off disk", "密钥不落明文与日志"),
    },
    {
      x: 786, w: 182, ico: "backup",
      title: say("Encrypted Backups", "加密备份"),
      sub: say("AES-256-GCM, 7d+4w", "AES-256-GCM 7天+4周"),
    },
    {
      x: 978, w: 182, ico: "keeper",
      title: say("Keeper", "看守进程"),
      sub: say("<1s auto-restart", "<1s 自动拉起与回滚"),
    },
  ];

  // Verify ACP list matches harness/acp.json
  const hasAllAcp = ["Antigravity", "OpenCode", "DeepSeek Harness", "goose", "Qwen Code", "Kimi", "GitHub Copilot CLI"]
    .every((name) => acpNames.includes(name));
  if (!hasAllAcp) throw Error("ACP harness list drifted from harness/acp.json: " + acpNames.join(", "));

  const moduleCount = moduleNames.length;
  const wallPrefix = say("OS Walls:", "系统隔离墙：");
  const wallCodeX = 74 + wide14(wallPrefix, true) + 8;

  const body = [
    // Crisp outer hairline frame
    box(0.5, 0.5, W - 1, H - 1, "outer", 14),

    // Top Header Bar
    text(28, 39, say("Orbit Swarm — Core Architecture", "Orbit Swarm 核心架构"), "arch-title"),
    way([[leg1ArrowStart, 34], [leg1ArrowStart + 26, 34]], { look: "blue", from: 0, to: 0 }),
    text(leg1TextX, 38.5, leg1Label, "body"),
    way([[leg2ArrowStart, 34], [leg2ArrowStart + 26, 34]], { look: "gold", from: 0, to: 0 }),
    text(leg2TextX, 38.5, leg2Label, "body"),
    line(24, 54, W - 24, 54, "div"),

    // ─── LAYER 1: Unified Access & Security Gate (y=66..206) ───
    box(24, 66, 1152, 140, "layer", 12),
    text(40, 88, say("Layer 1 — Unified Access & Security Gate", "接入层 — 统一入口与安全门禁"), "sec-title"),
    text(1160, 88, say("One authenticated dispatch path for every client", "全部入口经同一鉴权派发链路进入调度服务"), "body soft", "end"),

    // 5 Entry Cards + short downward cobalt funnel arrows
    entries.map(([ico, name, sub, isCode], i) => {
      const x = 40 + i * (entryW + entryGap);
      const cx = x + entryW / 2;
      return [
        box(x, entryY, entryW, entryH, "card", 8),
        icon(ico, x + 12, entryY + 8, "blue", 16),
        text(x + 34, entryY + 21, name, "card-title"),
        text(x + 34, entryY + 39, sub, isCode ? "code soft" : "body soft"),
        way([[cx, entryY + entryH], [cx, gateY]], { look: "blue", from: 0, to: 1 }),
      ];
    }),

    // Unified horizontal Security Gate Strip
    box(40, gateY, 1120, gateH, "gate-strip", 8),
    icon("registry", s1IcoX, gateMid - 8, "blue", 16),
    text(s1IcoX + 22, gateTextY, [[s1Title, "body strong blue"], [s1Sub, "body soft", 8]]),
    chevron(chev1X, gateMid, "blue"),
    icon("lock", s2IcoX, gateMid - 8, "blue", 16),
    text(s2IcoX + 22, gateTextY, [[s2Title, "body strong blue"], [s2Sub, "code soft", 8]]),
    chevron(chev2X, gateMid, "blue"),
    icon("shield", s3IcoX, gateMid - 8, "blue", 16),
    text(s3IcoX + 22, gateTextY, [[s3Title, "body strong blue"], [s3Sub, "body soft", 8]]),

    // ─── Bridge 1 -> 2 (y=206..232) ───
    way([[568, 206], [568, 232]], { look: "blue", from: 0, to: 1 }),
    text(556, 223.5, say("Authorized commands & writes", "鉴权命令与写操作"), "body blue", "end"),
    way([[632, 232], [632, 206]], { look: "blue", from: 0, to: 1 }),
    text(644, 223.5, say("Live SSE event deltas", "SSE 实时增量事件"), "body blue"),

    // ─── LAYER 2: Durable Hub Core (y=232..476) ───
    box(24, 232, 1152, 244, "layer", 12),
    text(40, 254, [
      [say("Layer 2 — Durable Hub Core", "核心层 — 持久化调度服务内核"), "sec-title"],
      [say(`Single Hub Process (${moduleCount} Modules, Zero-Polling Event Bus)`, `单一调度进程（${moduleCount} 个模块，事件驱动零轮询）`), "body soft", 12],
    ]),
    text(1160, 254, "Node 26, hub.sock", "code soft", "end"),

    // Sub-band 2A: Unified Three-Board Abstraction
    box(40, 266, 1120, 104, "sub-band", 10),
    text(54, 285, [
      [say("Unified Three-Board Abstraction", "统一三看板抽象"), "body strong blue"],
      [say("Shared type & rule engine", "共享类型系统与规则引擎"), "body soft", 10],
    ]),
    boards.map(([ico, name, l1, l2], i) => {
      const x = 52 + i * (boardW + boardGap);
      return [
        box(x, boardY, boardW, boardH, "card-blue", 8),
        icon(ico, x + 13, boardY + 10, "blue", 16),
        text(x + 35, boardY + 23, name, "card-title"),
        text(x + 14, boardY + 42, l1, "body soft"),
        text(x + 14, boardY + 59, l2, "body soft"),
      ];
    }),

    // Sub-band 2B: Orchestration & Control Plane
    text(40, 390, [
      [say("Orchestration & Control Plane", "编排与控制平面"), "body strong"],
      [say("Deterministic rules in hub; judgement stays with agents & humans", "确定性规则留在服务端，判断交给 Agent 与人"), "body soft", 10],
    ]),
    controls.map(([ico, name, l1, l2], i) => {
      const x = 40 + i * (ctrlW + ctrlGap);
      return [
        box(x, ctrlY, ctrlW, ctrlH, "card", 8),
        icon(ico, x + 12, ctrlY + 9, "soft", 16),
        text(x + 33, ctrlY + 22, name, "card-title"),
        text(x + 12, ctrlY + 42, l1, "body soft"),
        text(x + 12, ctrlY + 59, l2, "body soft"),
      ];
    }),

    // ─── Bridge 2 -> 3 (y=476..502) ───
    way([[568, 476], [568, 502]], { look: "gold", from: 0, to: 1 }),
    text(556, 493.5, say("Atomic commit before broadcast", "先原子落盘提交，再广播事件"), "body gold", "end"),
    way([[632, 502], [632, 476]], { look: "blue", from: 0, to: 1 }),
    text(644, 493.5, say("Durable cursors & event replay", "持久化游标与断点事件重放"), "body blue"),

    // ─── LAYER 3: Durable Storage & Replication Foundation (y=502..598) ───
    box(24, 502, 1152, 96, "layer-gold", 12),
    text(40, 523, say("Layer 3 — Durable Storage & Replication Foundation", "存储层 — 持久化存储与高可用底座"), "sec-title gold"),
    text(1160, 523, "~/.orbit-swarm/data", "code soft", "end"),

    storeCards.map(({ x, w, gold, ico, title, badge, sub }) => [
      box(x, storeY, w, storeH, gold ? "card-gold" : "card", 8),
      icon(ico, x + 12, storeY + 9, "gold", 16),
      badge
        ? text(x + 34, storeY + 22, [[title, "card-title"], [badge, "code gold", 8]])
        : text(x + 34, storeY + 22, title, "card-title"),
      text(x + 12, storeY + 44, sub, "body soft"),
    ]),

    // ─── Bridge 3 -> 4 (y=598..626) ───
    way([[286, 598], [286, 626]], { look: "gold", from: 0, to: 1 }),
    text(274, 616.5, say("Sandboxed spawn & wt/", "沙箱启动与独立工作树"), "body gold", "end"),
    way([[330, 626], [330, 598]], { look: "blue", from: 0, to: 1 }),
    text(342, 616.5, say("Transcript & .door/socket", "轨迹日志与 .door/socket"), "body blue"),

    biWay(870, 598, 626, "gold"),
    text(858, 616.5, say("PQ-TLS 1.3 (:4545) ledger sync", "PQ-TLS 1.3 (:4545) 账本复制"), "body gold", "end"),
    biWay(914, 598, 626, "blue"),
    text(926, 616.5, say("Scoped API & HTTPS (:4725)", "受限视图与 HTTPS (:4725)"), "body blue"),

    // ─── LAYER 4 LEFT: Sandboxed Agent Runtime (y=626..788) ───
    box(24, 626, 568, 162, "layer", 12),
    text(40, 648, say("Sandboxed Agent Runtime", "沙箱化 Agent 运行时"), "sec-title"),
    text(576, 648, say("Isolated Git worktrees (wt/)", "任务级独立 Git 工作树 (wt/)"), "body soft", "end"),

    // OS Sandbox Wall Strip (icon at x=52, text at x=74 — aligned with Layer 1 rail!)
    box(40, 658, 536, 30, "wall-strip", 8),
    icon("lock", 52, 665, "gold", 16),
    text(74, 677.5, wallPrefix, "body strong gold"),
    text(wallCodeX, 677.5, "macOS Seatbelt  /  Linux bubblewrap + cgroups", "code"),

    // Dedicated Adapters card
    box(40, 696, 224, 80, "card-blue", 8),
    text(54, 716, say("Dedicated Adapters", "专用适配器"), "body strong blue"),
    text(54, 738, "Claude Code, Codex, Pi", "card-title"),
    text(54, 759, say("JSON-RPC & stream-json", "JSON-RPC 与流式通信"), "body soft"),

    // ACP Harnesses card
    box(276, 696, 300, 80, "card", 8),
    text(290, 716, [
      [say("ACP Harnesses", "ACP 协议接入"), "body strong"],
      [say("JSON config", "JSON 声明配置"), "body soft", 8],
    ]),
    text(290, 738, "Antigravity, Copilot, OpenCode", "card-title"),
    text(290, 759, "DSH, Qwen Code, Kimi, goose", "body soft"),

    // ─── LAYER 4 RIGHT: Distributed Peers & Remote Members (y=626..788) ───
    box(608, 626, 568, 162, "layer", 12),
    text(624, 648, say("Distributed Peers & Remote Members", "分布式对等集群与远程成员"), "sec-title"),
    text(1160, 648, say("Zero-trust links", "零信任互联"), "body soft", "end"),

    // Peer Hubs card (x=624, w=172)
    box(624, 658, 172, 118, "card-gold", 8),
    icon("cluster", 636, 668, "gold", 16),
    text(657, 681, say("Peer Hubs", "对等调度节点"), "card-title"),
    text(636, 706, say("PQ-TLS 1.3 (h2)", "PQ-TLS 1.3 全双工"), "body strong gold"),
    text(636, 728, say("Majority failover", "多数派见证切换"), "body soft"),
    text(636, 750, say("1 writer per zone", "按分区单写者"), "body soft"),

    // Member Devices card (x=808, w=178)
    box(808, 658, 178, 118, "card-blue", 8),
    icon("people", 820, 668, "blue", 16),
    text(841, 681, say("Member Devices", "成员机器与手机"), "card-title"),
    text(820, 706, say("Scoped zone views", "按分区裁剪视图"), "body strong blue"),
    text(820, 728, say("Offline --once queue", "离线 --once 队列"), "body soft"),
    text(820, 750, say("Local keys & PWA", "本地密钥与手机端"), "body soft"),

    // GitHub & Models card (x=998, w=162)
    box(998, 658, 162, 118, "card", 8),
    icon("cloud", 1010, 668, "soft", 16),
    text(1031, 681, say("GitHub & Models", "GitHub 与模型"), "card-title"),
    text(1010, 706, say("PRs & issues sync", "分支、PR 与议题"), "body soft"),
    text(1010, 728, say("Model APIs", "模型 API 服务商"), "body soft"),
    text(1010, 750, say("Web Push notices", "Web Push 通知"), "body soft"),
  ];

  return {
    width: W,
    height: H,
    style,
    title: say(
      "Orbit Swarm core architecture: unified access and security gate, single hub with three boards and control plane, SQLite WAL ledger, and sandboxed agents with distributed peers",
      "Orbit Swarm 核心架构：统一入口与安全门禁、含三看板与控制平面的单一调度进程、SQLite WAL 账本，以及沙箱 Agent 运行时与分布式对等集群"
    ),
    about: say(
      `Four horizontal layers in a wide layout. Layer 1, Unified Access and Security Gate: CLI (swarm), Web and Mobile PWA (:4724 and :4725 SSE), HTTP API, MCP, and Program Bots funnel through one horizontal gate strip of Declaration Registry, 5-Level Rights (ACL), and Guard (secrets and prompt defense). Layer 2, Durable Hub Core: one Node 26 process housing all ${moduleCount} modules on a zero-polling event bus, organized into the Unified Three-Board Abstraction (Message Board, Task Board, Artifact Library sharing a type and rule engine) and four Orchestration and Control Plane pillars (Dispatch and Budgets, Zones and Isolation, Checks and Repo, Watch, Troubles and Telemetry). Layer 3, Durable Storage and Replication Foundation: SQLite WAL Ledger (board.db) with atomic single-writer commits, Content-Addressed Blobs (SHA-256), OS Keychain, AES-256-GCM Encrypted Backups, and Keeper with sub-second auto-restart. Layer 4 splits into Sandboxed Agent Runtime on the left (macOS Seatbelt and Linux bubblewrap plus cgroups walls isolating Git worktrees for Claude Code, Codex, Pi, Antigravity, Copilot, OpenCode, DSH, Qwen Code, Kimi, and goose) and Distributed Peers and Remote Members on the right (Peer Hubs over full-duplex PQ-TLS 1.3 with majority voter failover, Member Devices with scoped views and offline --once queues, plus GitHub and Model APIs). Cobalt paths trace commands, writes, and live SSE events; gold paths trace atomic storage, ledger replication, and sandboxed execution.`,
      `自上而下分为四层的宽幅核心架构图。第一层统一入口与安全门禁：命令行 swarm、网页与移动端 PWA（:4724 与 :4725 SSE）、HTTP API、MCP 工具和程序身份统一汇入横向门禁条，依次通过模块声明注册表、五级分区权限（ACL）与 guard 防护（密钥拦截与提示词防御）。第二层持久化调度服务内核：单一 Node 26 进程承载全部 ${moduleCount} 个模块与零轮询事件总线，上方为共享类型系统与规则引擎的统一三看板抽象（消息看板、任务看板、资料库与产物），下方为编排与控制平面四支柱（调度与额度、分区与隔离、检查与代码库、守护、故障与遥测）。第三层持久化存储与高可用底座：SQLite WAL 账本（board.db 单写者原子提交与事件流）、SHA-256 内容寻址存储、系统钥匙串、AES-256-GCM 加密备份与小于 1 秒自动拉起的看守进程。第四层左右分栏：左侧为沙箱化 Agent 运行时，通过 macOS Seatbelt 与 Linux bubblewrap 加 cgroups 隔离独立 Git 工作树，运行 Claude Code、Codex、Pi 专用适配器以及 Antigravity、Copilot、OpenCode、DSH、Qwen Code、Kimi、goose 等 ACP 协议 Agent；右侧为分布式对等集群与远程成员，涵盖 PQ-TLS 1.3 全双工与多数派见证故障切换的对等调度节点、带分区裁剪视图与离线 --once 队列的成员设备，以及 GitHub 与模型服务商。蓝色连线表示命令写入与 SSE 实时事件流，金色连线表示持久化账本复制与沙箱执行流。`
    ),
    body,
  };
};
