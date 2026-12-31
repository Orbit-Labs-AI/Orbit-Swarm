/** Fault taxonomy (12 classes, section 4.2 codes), adapter mapping, canonical cause keys and G4 validation. */
import { mask } from "../../core/scrub.mjs";

export const CLASSES = Object.freeze([
  "machine", "network", "allowance", "provider", "refusal", "hang",
  "crash", "test", "repository", "hub", "data", "access"
]);
const CLASS_SET = new Set(CLASSES);

export const CLASS_TITLES = Object.freeze({
  machine:    { en: "The computer lacks resources", zh: "机器资源不足" },
  network:    { en: "A network line failed", zh: "网络连接中断" },
  allowance:  { en: "An account allowance ran out", zh: "账户额度用尽" },
  provider:   { en: "An outside service failed", zh: "外部服务异常" },
  refusal:    { en: "The model or harness declined", zh: "模型或工具拒答" },
  hang:       { en: "An agent made no headway", zh: "智能体停滞" },
  crash:      { en: "A program ended unexpectedly", zh: "程序意外退出" },
  test:       { en: "A check did not hold", zh: "检查未通过" },
  repository: { en: "Repository work could not join", zh: "代码库合入受阻" },
  hub:        { en: "The hub hit an internal fault", zh: "调度服务内部故障" },
  data:       { en: "Stored data needs attention", zh: "存储数据异常" },
  access:     { en: "An access or secret boundary tripped", zh: "访问或安全边界告警" }
});

function entry(cls, code, en, zh, opts = {}) {
  return [`${cls}/${code}`, Object.freeze({
    class: cls,
    code,
    en,
    zh,
    group: opts.group ?? code,
    retryable: opts.retryable ?? false,
    humanOnly: opts.humanOnly ?? false,
    neverSilence: opts.neverSilence ?? (cls === "access" || cls === "data"),
    then: opts.then ?? "coordinator",
    severity: opts.severity ?? 2
  })];
}

const RAW_CODES = [
  // machine
  entry("machine", "cpu.short", "Processor load is saturated", "处理器负载过高", { then: "coordinator" }),
  entry("machine", "memory.short", "Memory is under pressure", "内存紧张", { then: "coordinator" }),
  entry("machine", "disk.short", "Disk space is running low", "磁盘空间不足", { then: "person", severity: 3 }),
  entry("machine", "watch.short", "File watcher limit reached", "文件监听上限已满", { then: "person" }),
  entry("machine", "handles.short", "Open file handles are nearly full", "打开句柄接近上限", { then: "repair" }),
  entry("machine", "leftover", "A leftover process was still running", "发现遗留进程", { then: "coordinator" }),
  entry("machine", "clock.jump", "The system clock jumped", "系统时钟跳变", { then: "person" }),
  entry("machine", "slept", "The machine woke from sleep", "机器从休眠恢复", { then: "none" }),
  entry("machine", "power.low", "Battery charge is below 20%", "电量低于 20%", { then: "person" }),
  entry("machine", "tool.missing", "A required tool is missing", "缺少所需工具", { then: "coordinator" }),
  entry("machine", "port.taken", "The port is already in use", "端口已被占用", { then: "person", severity: 3 }),

  // network
  entry("network", "copy.behind", "A copy is an hour behind", "副本已落后一小时", { then: "coordinator" }),
  entry("network", "line.broken", "The connection broke", "连接中断", { group: "transient", retryable: true, then: "coordinator" }),
  entry("network", "line.unsteady", "The connection dropped repeatedly", "连接反复断开", { group: "transient", retryable: true, then: "person" }),
  entry("network", "net.away", "The machine lost outside network access", "机器失去外网连接", { retryable: true, then: "person" }),
  entry("network", "front.away", "The public entry did not answer", "对外入口无响应", { retryable: true, then: "person" }),
  entry("network", "front.tunnel", "The public address did not answer", "对外公网地址无响应", { retryable: true, humanOnly: true, then: "person" }),
  entry("network", "front.dns", "The public address could not be resolved", "对外公网地址无法解析", { retryable: true, humanOnly: true, then: "person" }),
  entry("network", "front.tls", "The public HTTPS connection failed", "对外 HTTPS 连接失败", { retryable: true, humanOnly: true, then: "person" }),
  entry("network", "front.cert", "The public TLS certificate needs attention", "对外 TLS 证书异常或即将到期", { humanOnly: true, then: "person", severity: 3 }),
  entry("network", "front.handshake", "The public address returned an unexpected response", "对外公网地址返回异常响应", { retryable: true, humanOnly: true, then: "person" }),
  entry("network", "certificate.ending", "A TLS certificate is expiring soon", "证书即将到期", { humanOnly: true, then: "person" }),
  entry("network", "version.old", "The other program runs an older version", "对端程序版本过旧", { humanOnly: true, then: "person" }),

  // allowance
  entry("allowance", "empty", "The account reached its window limit", "账户窗口额度已用尽", { retryable: true, then: "coordinator" }),
  entry("allowance", "credit.empty", "The account is out of credit", "账户余额不足", { humanOnly: true, then: "person", severity: 3 }),
  entry("allowance", "burning", "One agent is consuming most of the allowance", "单个智能体消耗过半额度", { then: "coordinator" }),

  // provider
  entry("provider", "overloaded", "The provider is overloaded", "服务商过载", { group: "transient", retryable: true, then: "coordinator" }),
  entry("provider", "failing", "The provider returned server errors", "服务商返回错误", { group: "transient", retryable: true, then: "coordinator" }),
  entry("provider", "slow", "The provider stopped answering in time", "服务商响应过慢", { group: "transient", retryable: true, then: "coordinator" }),
  entry("provider", "signed.out", "The account needs to sign in again", "账户需要重新登录", { humanOnly: true, then: "person", severity: 3 }),
  entry("provider", "forbidden", "The provider refused access by policy or region", "服务商因策略或地区拒绝访问", { humanOnly: true, then: "person", severity: 3 }),
  entry("provider", "model.gone", "The requested model is no longer available", "所需模型不可用", { then: "coordinator" }),
  entry("provider", "format.new", "The harness output format changed", "工具输出格式发生变化", { then: "repair", severity: 3 }),
  entry("provider", "answer.empty", "The model returned empty turns twice", "模型连续两次空回复", { retryable: true, then: "coordinator" }),
  entry("provider", "model.worse", "Model pass rate dropped sharply", "模型通过率明显下降", { then: "coordinator" }),
  entry("provider", "service.away", "An outside service is unreachable", "外部依赖服务不可达", { retryable: true, then: "coordinator" }),

  // refusal
  entry("refusal", "declined", "The model declined the request", "模型拒绝执行该请求", { then: "coordinator", severity: 3 }),
  entry("refusal", "denied", "The harness refused permissions repeatedly", "权限被连续拒绝", { neverSilence: true, then: "coordinator" }),

  // hang
  entry("hang", "still", "The agent has made no step", "智能体长时间无步骤", { retryable: true, then: "coordinator" }),
  entry("hang", "empty.turns", "Three turns ended without output or a question", "连续三轮无进展也无提问", { retryable: true, then: "coordinator" }),
  entry("hang", "circle", "The agent repeated the same call without progress", "智能体原地循环", { then: "coordinator" }),
  entry("hang", "adrift", "The agent edited files outside its task", "智能体偏离任务文件", { then: "coordinator" }),
  entry("hang", "fruitless", "The agent spent turns with no advance", "智能体持续投入却无进展", { then: "coordinator" }),
  entry("hang", "prompt.waits", "A command is waiting for interactive input", "命令正在等待交互输入", { then: "none" }),
  entry("hang", "start.slow", "The agent took too long to become ready", "智能体启动超时", { retryable: true, then: "repair" }),
  entry("hang", "waiting", "Agents are waiting in a circle", "智能体互相等待成环", { then: "coordinator" }),
  entry("hang", "chatter", "Agents are exchanging messages without end", "智能体持续对话无终止", { then: "coordinator" }),

  // crash
  entry("crash", "ended", "The session process ended unexpectedly", "会话进程意外退出", { retryable: true, then: "repair" }),
  entry("crash", "killed.memory", "The process was killed due to memory shortage", "进程因内存不足被结束", { retryable: true, then: "none" }),
  entry("crash", "start.failed", "The program failed to start", "程序无法启动", { retryable: true, then: "repair", severity: 3 }),
  entry("crash", "run.lost", "A test run ended without reporting a result", "运行中断未返回结果", { retryable: true, then: "repair" }),
  entry("crash", "kit.broken", "A kit server or plugin failed to answer", "工具包组件无响应", { then: "coordinator", severity: 3 }),

  // test
  entry("test", "trunk.red", "A recorded check failed twice on the trunk", "主干检查连续两次失败", { then: "repair", severity: 3 }),
  entry("test", "tries.used", "The task used all its verification tries", "任务已用完验证次数", { then: "coordinator" }),
  entry("test", "same.check", "One check failed for three different authors", "同一检查在三位作者处均失败", { then: "repair" }),
  entry("test", "shaky", "The check both passed and failed on identical files", "同一文件上检查结果不稳定", { then: "coordinator" }),
  entry("test", "undecided", "The check verdict is unknown", "检查结论未知", { then: "coordinator" }),
  entry("test", "setup.failed", "Environment setup failed", "测试环境初始化失败", { retryable: true, then: "coordinator", severity: 3 }),
  entry("test", "slower", "The check ran far slower than usual", "检查耗时显著变慢", { then: "coordinator" }),

  // repository
  entry("repository", "conflict", "The branch has a merge conflict", "分支合入冲突", { then: "coordinator" }),
  entry("repository", "push.refused", "Git push was refused by the remote", "远端拒绝推送", { retryable: true, then: "coordinator" }),
  entry("repository", "tree.left", "A departed agent left uncommitted files", "离线智能体遗留未提交改动", { then: "none" }),
  entry("repository", "locked", "The repository index lock is stuck", "代码库索引锁未释放", { then: "coordinator" }),
  entry("repository", "undo", "Two authors repeatedly undid each other's changes", "两位作者反复撤销彼此改动", { then: "coordinator" }),
  entry("repository", "moved", "The remote trunk no longer contains our last landing", "远端主干已改写历史", { then: "coordinator", severity: 3 }),
  entry("repository", "objects.broken", "Git reported damaged or missing objects", "代码库对象损坏或缺失", { then: "repair", severity: 3 }),

  // hub
  entry("hub", "crash", "The hub process crashed", "调度服务崩溃", { retryable: true, then: "repair", severity: 3 }),
  entry("hub", "deaf", "The hub main thread stopped responding", "调度服务主线程失去响应", { retryable: true, then: "repair", severity: 3 }),
  entry("hub", "leak", "Hub memory or handles grew steadily", "调度服务内存或句柄持续增长", { then: "repair" }),
  entry("hub", "avalanche", "One trace produced an event storm", "单条线索触发事件风暴", { then: "repair", severity: 3 }),
  entry("hub", "slower", "Hub verbs or commits ran far slower than usual", "调度服务处理显著变慢", { then: "repair" }),
  entry("hub", "stuck", "Ready work and free capacity produced no assignment", "有空位与就绪任务却未调度", { then: "repair" }),
  entry("hub", "missing", "An expected periodic event did not arrive", "预期定期事件逾期未到", { retryable: true, then: "repair" }),
  entry("hub", "loose.end", "An audit found orphaned state", "巡检发现悬空状态", { then: "repair" }),
  entry("hub", "guard.worse", "Guard accuracy degraded", "防护规则准确率下降", { then: "coordinator" }),
  entry("hub", "unknown", "An unclassified hub fault occurred", "调度服务发生未知故障", { then: "repair", severity: 3 }),

  // data
  entry("data", "two.boards", "Two machines took over the same board", "两台机器各自接手了同一块看板", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("data", "damaged", "The database failed integrity checks", "数据库完整性检查失败", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("data", "disk.lies", "Durable progress fell behind the last flushed beat", "落盘进度落后于已确认心跳", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("data", "wal.grows", "The write-ahead log grew past its threshold", "预写日志超出阈值", { then: "repair" }),
  entry("data", "object.missing", "A stored object is missing or failed its hash", "内容对象缺失或校验失败", { retryable: true, neverSilence: true, then: "person", severity: 3 }),
  entry("data", "backup.old", "No recent backup succeeded", "备份已逾期", { retryable: true, neverSilence: true, then: "repair" }),
  entry("data", "backup.offsite", "Offsite backup copy failed", "异地备份副本失败", { retryable: true, neverSilence: true, then: "person", severity: 2 }),
  entry("data", "ledger.gap", "A ledger line is missing", "账本缺少记录", { neverSilence: true, then: "repair" }),
  entry("data", "copies.differ", "Hub replicas disagreed on stored state", "多机副本校验不一致", { neverSilence: true, then: "repair", severity: 3 }),
  entry("data", "type.unreadable", "A type cannot be read by this program", "本程序无法读取某个类型定义", { neverSilence: true, then: "coordinator", severity: 3 }),
  entry("data", "second.writer", "A row arrived from an unauthorized writer", "出现非主写者的非法写入", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("data", "sum.wrong", "A precomputed total disagreed with its source rows", "预计算汇总与明细不符", { neverSilence: true, then: "repair" }),

  // access
  entry("access", "refused", "Repeated authentication refusals detected", "连续检测到认证拒绝", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("access", "flood", "Request rate exceeded protection limits", "请求频率超过防护上限", { neverSilence: true, then: "person", severity: 3 }),
  entry("access", "held.run", "One sender triggered repeated guard holds", "同一发送者多次触发安全扣留", { neverSilence: true, then: "coordinator", severity: 3 }),
  entry("access", "not.you", "A person repudiated an answer given in their name", "用户否认以其名义给出的回复", { humanOnly: true, neverSilence: true, then: "person", severity: 3 }),
  entry("access", "secret.seen", "A secret appeared in output, message or commit", "输出、消息或提交中暴露了密钥", { humanOnly: true, neverSilence: true, then: "person", severity: 3 })
];

export const CODES = Object.freeze(Object.fromEntries(RAW_CODES));

const customCodes = new Map();

export function registerCodes(map) {
  if (!map || typeof map !== "object") return () => {};
  const prior = [];
  for (const [key, spec] of Object.entries(map)) {
    const slash = key.indexOf("/");
    if (slash <= 0) throw new Error(`code key must be "class/code": ${key}`);
    const cls = key.slice(0, slash), code = key.slice(slash + 1);
    if (!CLASS_SET.has(cls)) throw new Error(`unknown fault class in code key: ${key}`);
    if (!code || code.length > 40) throw new Error(`invalid fault code length: ${key}`);
    prior.push([key, customCodes.get(key)]);
    customCodes.set(key, Object.freeze({
      class: cls, code,
      en: spec.en ?? spec.title ?? code,
      zh: spec.zh ?? spec.en ?? code,
      group: spec.group ?? code,
      retryable: Boolean(spec.retryable),
      humanOnly: Boolean(spec.humanOnly),
      neverSilence: Boolean(spec.neverSilence ?? (cls === "access" || cls === "data")),
      then: spec.then ?? "coordinator",
      severity: spec.severity ?? 2
    }));
  }
  return () => {
    for (const [key, prev] of prior.reverse()) {
      if (prev === undefined) customCodes.delete(key);
      else customCodes.set(key, prev);
    }
  };
}

export function codeInfo(cls, code) {
  const key = `${cls}/${code}`;
  return CODES[key] ?? customCodes.get(key) ?? null;
}

export function groupOf(cls, code) {
  const info = codeInfo(cls, code);
  if (info) return info.group;
  return code || "unknown";
}

export function causeKey({ person = "", zone = "", scope = "zone", class: cls, thing, code }) {
  return JSON.stringify([person || "", zone || "", scope || "zone", cls, thing, groupOf(cls, code)]);
}

const THING_TO_CLASS = {
  machine: "machine",
  line: "network",
  net: "network",
  front: "network",
  account: "allowance",
  provider: "provider",
  service: "provider",
  harness: "provider",
  session: "crash",
  run: "crash",
  kit: "crash",
  check: "test",
  env: "test",
  task: "refusal",
  repo: "repository",
  site: "hub",
  module: "hub",
  expect: "hub",
  store: "data",
  table: "data",
  device: "access",
  person: "access",
  secret: "access"
};

export function classOfThing(thing) {
  if (typeof thing !== "string" || !thing) return null;
  const kind = thing.split("/", 1)[0];
  return THING_TO_CLASS[kind] ?? null;
}

export function mapAdapterFault(word, ctx = {}) {
  const machine = ctx.machine ?? "here";
  const account = ctx.account ?? "default";
  const provider = ctx.provider ?? "unknown";
  const harness = ctx.harness ?? "unknown";
  const session = ctx.session ?? "unknown";
  switch (word) {
    case "allowance":
      return { class: "allowance", code: "empty", thing: `account/${account}` };
    case "pay":
      return { class: "allowance", code: "credit.empty", thing: `account/${account}` };
    case "busy":
      return { class: "provider", code: "overloaded", thing: `provider/${provider}@${machine}` };
    case "provider": {
      const code = ["failing", "slow", "model.gone"].includes(ctx.code) ? ctx.code : "failing";
      return { class: "provider", code, thing: `provider/${provider}@${machine}` };
    }
    case "login": {
      const code = ["signed.out", "forbidden"].includes(ctx.code) ? ctx.code : "signed.out";
      return { class: "provider", code, thing: `account/${account}` };
    }
    case "network":
      return { class: "network", code: "line.broken", thing: `provider/${provider}@${machine}` };
    case "protocol":
      return { class: "provider", code: "format.new", thing: `harness/${harness}@${machine}` };
    case "program": {
      const code = ["ended", "start.failed"].includes(ctx.code) ? ctx.code : "ended";
      return { class: "crash", code, thing: `session/${session}` };
    }
    default:
      return null;
  }
}

const EXTERNAL_CLASSES = new Set(["provider", "network", "allowance"]);
const VALID_SENT = new Set(["no", "yes", "maybe"]);

export function validateFault(draft, { strict = false } = {}) {
  const missing = [];
  if (!draft || typeof draft !== "object") {
    if (strict) throw new Error("fault must be an object");
    return {
      ok: false,
      missing: ["draft"],
      fallback: {
        kind: "hub.fault", level: 2, class: "hub", code: "unknown",
        thing: "module/unknown", by: "hub", text: "Malformed fault payload.", data: { malformed: true }
      }
    };
  }
  if (typeof draft.kind !== "string" || !draft.kind.trim()) missing.push("kind");
  if (draft.level !== 2 && draft.level !== 3) missing.push("level");
  if (!CLASS_SET.has(draft.class)) missing.push("class");
  if (typeof draft.code !== "string" || !draft.code.trim() || draft.code.length > 40) missing.push("code");
  if (typeof draft.thing !== "string" || !draft.thing.trim()) missing.push("thing");
  if (typeof draft.by !== "string" || !draft.by.trim()) missing.push("by");
  if (typeof draft.text !== "string" || !draft.text.trim()) missing.push("text");

  if (missing.length) {
    const msg = `fault is missing or invalid: ${missing.join(", ")}`;
    if (strict) throw new Error(msg);
    const mod = typeof draft.by === "string" && draft.by.trim() ? draft.by.trim().replace(/[^A-Za-z0-9_.-]/g, "") : "unknown";
    return {
      ok: false,
      missing,
      fallback: {
        kind: "hub.fault",
        level: 2,
        class: "hub",
        code: "unknown",
        thing: `module/${mod || "unknown"}`,
        by: "hub",
        text: mask(msg).slice(0, 300),
        data: { malformed: true, missing, sent: "maybe" }
      }
    };
  }

  const data = draft.data && typeof draft.data === "object" ? { ...draft.data } : {};
  if (EXTERNAL_CLASSES.has(draft.class)) {
    data.sent = VALID_SENT.has(data.sent) ? data.sent : "maybe";
  } else if (data.sent !== undefined && !VALID_SENT.has(data.sent)) {
    data.sent = "maybe";
  }
  const maskedText = mask(draft.text);
  return {
    ok: true,
    fault: {
      ...draft,
      code: draft.code.trim(),
      thing: draft.thing.trim(),
      text: maskedText.slice(0, 300),
      data
    }
  };
}

const NEVER_RETRY_CODES = new Set([
  "provider/signed.out", "provider/forbidden", "provider/model.gone", "provider/format.new", "provider/model.worse",
  "allowance/credit.empty", "refusal/declined", "refusal/denied",
  "repository/conflict", "repository/moved", "repository/undo",
  "test/trunk.red", "test/tries.used",
  "data/damaged", "data/disk.lies", "data/second.writer",
  "access/refused", "access/flood", "access/held.run", "access/not.you", "access/secret.seen",
  "network/certificate.ending", "network/front.cert", "network/version.old", "machine/port.taken"
]);

export function isNeverRetried(fault, { zoneHeld = false, halted = false, stepCrashes = 0 } = {}) {
  if (zoneHeld || halted || stepCrashes >= 2) return true;
  const sent = fault?.data?.sent;
  if (sent === "yes" || sent === "maybe") return true;
  if (fault?.data?.tooLong) return true;
  if (NEVER_RETRY_CODES.has(`${fault?.class}/${fault?.code}`)) return true;
  return false;
}

export function isHumanOnly(fault) {
  const info = codeInfo(fault?.class, fault?.code);
  return Boolean(info?.humanOnly);
}

export function isNeverSilenced(fault) {
  if (fault?.data?.halt || fault?.data?.permission) return true;
  const info = codeInfo(fault?.class, fault?.code);
  if (info) return info.neverSilence;
  return fault?.class === "access" || fault?.class === "data";
}

export function titleOf(cls, code, lang = "en") {
  const info = codeInfo(cls, code);
  if (info) return lang === "zh" ? info.zh : info.en;
  const base = CLASS_TITLES[cls];
  return base ? (lang === "zh" ? base.zh : base.en) : (lang === "zh" ? "未知故障" : "Unknown fault");
}
