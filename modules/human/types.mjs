/** Built-in notice forms and sources, board registration, narrowing checks, template causes and fixed descriptions. */
import fs from "node:fs";
import path from "node:path";
import { board, get } from "../type.mjs";

export const FORMS = Object.freeze(["decide", "allow", "review", "act", "read"]);
export const SOURCES = Object.freeze([
  "question", "plan", "stuck", "permission", "held", "spend", "device", "access", "access-reply",
  "load", "send", "finished", "signin", "repair", "step", "news", "telemetry"
]);
export const NEVER_STANDING = new Set(["device", "access", "load", "send", "spend", "finished"]);

const SILENCE_ORDER = ["option", "drop", "no", "wait"];
const KEEP_ORDER = ["alike", "exact", "no"];
const PROOF_ORDER = ["terminal", "device", "touch"];
const SPAN_UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const BUILTIN_DIR = path.resolve(import.meta.dirname, "../../types/notice");

export const NOTICE_BOARD = {
  folder: BUILTIN_DIR,
  keys: {
    to: { type: "list", order: "free", about: "who is asked: whose work or machine it is, or addresses" },
    cause: { type: "template", order: "finer", about: "one open notice for each cause" },
    group: { type: "template", order: "free", about: "notices of one group stand in one line of the list; display only" },
    says: { type: "words", order: "free", about: "the words for the person by language; act, target and purpose stay program-rendered" },
    silence: { type: "one", choices: ["option", "drop", "no", "wait"], order: "up", value: "option", about: "what silence means" },
    due: { type: "span", order: "more", about: "after which time silence counts" },
    keep: { type: "one", choices: ["alike", "exact", "no"], order: "up", value: "alike", about: "whether an answer may stand for the future" },
    proof: { type: "one", choices: PROOF_ORDER, order: "up", value: "terminal", about: "what an answer needs" },
    voices: { type: "number", min: 1, max: 9, order: "more", value: 1, about: "how many persons have to say yes" },
    climbs: { type: "flag", order: "on", value: false, about: "whether it lies with whoever leads first" },
    agent: { type: "flag", order: "off", value: true, about: "whether agents may raise this notice type" },
    choices: { type: "list", order: "free", about: "allowed choice keys for this notice type" }
  },
  facts: { zone: "text", weight: "number", seen: "number", due: "number", count: "number" }
};

export function registerNoticeBoard(hub) {
  if (board(hub, "notice")) return;
  board(hub, "notice", NOTICE_BOARD);
}

export function parseSpan(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(String(value).trim());
  if (!match) throw fail("usage", `invalid span: ${value}`);
  return Math.round(Number(match[1]) * SPAN_UNITS[match[2]]);
}

export function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  err.say = message;
  return err;
}

export function placeholdersOf(template) {
  if (typeof template !== "string") return [];
  return [...template.matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)].map(m => m[1]);
}

export function renderTemplate(template, data = {}, { encode = false } = {}) {
  if (typeof template !== "string") return "";
  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (_, key) => {
    const raw = data[key];
    const str = raw == null ? "" : String(raw);
    return encode ? encodeURIComponent(str) : str;
  });
}

function checkProof(proof) {
  if (!PROOF_ORDER.includes(proof)) throw fail("usage", `unknown proof level: ${proof}`);
}

/** Validate that child rules strictly narrow base rules according to board 'notice'. */
export function narrowNoticeType(child, base) {
  const baseRules = base?.rules ?? {};
  const childRules = child.rules ?? {};
  const form = base ? (base.form ?? (FORMS.includes(base.id) ? base.id : null)) : (FORMS.includes(child.id) ? child.id : null);
  if (!form) throw fail("usage", `notice type ${child.id} must descend from one of the five forms`);

  const rules = { ...baseRules, ...childRules };

  if (childRules.proof !== undefined) {
    checkProof(childRules.proof);
    if (baseRules.proof !== undefined && PROOF_ORDER.indexOf(childRules.proof) < PROOF_ORDER.indexOf(baseRules.proof)) {
      throw fail("usage", `${child.id}: proof '${childRules.proof}' widens base '${baseRules.proof}'`);
    }
  } else if (rules.proof) {
    checkProof(rules.proof);
  }

  if (childRules.silence !== undefined) {
    if (!SILENCE_ORDER.includes(childRules.silence)) throw fail("usage", `${child.id}: invalid silence '${childRules.silence}'`);
    if (form === "allow" && childRules.silence !== "no") {
      throw fail("usage", `${child.id}: allow notices must use silence 'no'`);
    }
    if ((form === "review" || form === "act" || form === "read") && !["wait", "no"].includes(childRules.silence)) {
      throw fail("usage", `${child.id}: ${form} notices cannot auto-choose on silence`);
    }
    if (baseRules.silence !== undefined) {
      const b = baseRules.silence, c = childRules.silence;
      if (b === "no" && c !== "no") throw fail("usage", `${child.id}: cannot relax silence from 'no' to '${c}'`);
      if (b === "wait" && !["wait", "no"].includes(c)) throw fail("usage", `${child.id}: cannot relax silence from 'wait' to '${c}'`);
      if (b === "drop" && c === "option") throw fail("usage", `${child.id}: cannot relax silence from 'drop' to 'option'`);
    }
  }

  if (baseRules.due !== undefined && childRules.due !== undefined) {
    if (parseSpan(childRules.due) < parseSpan(baseRules.due)) {
      throw fail("usage", `${child.id}: due '${childRules.due}' is shorter than base '${baseRules.due}'`);
    }
  }

  if (childRules.keep !== undefined) {
    if (!KEEP_ORDER.includes(childRules.keep)) throw fail("usage", `${child.id}: invalid keep '${childRules.keep}'`);
    if (baseRules.keep !== undefined && KEEP_ORDER.indexOf(childRules.keep) < KEEP_ORDER.indexOf(baseRules.keep)) {
      throw fail("usage", `${child.id}: keep '${childRules.keep}' widens base '${baseRules.keep}'`);
    }
  }
  const rootId = base && !FORMS.includes(base.id) ? base.rootType ?? base.id : child.id;
  if ((NEVER_STANDING.has(child.id) || NEVER_STANDING.has(rootId)) && rules.keep !== "no") {
    throw fail("usage", `${child.id}: standing answers are forbidden for ${rootId}`);
  }

  if (childRules.voices !== undefined) {
    if (!Number.isInteger(childRules.voices) || childRules.voices < 1 || childRules.voices > 9) {
      throw fail("usage", `${child.id}: voices must be an integer from 1 to 9`);
    }
    if (baseRules.voices !== undefined && childRules.voices < baseRules.voices) {
      throw fail("usage", `${child.id}: voices ${childRules.voices} is less than base ${baseRules.voices}`);
    }
  }

  if (childRules.climbs !== undefined) {
    if (typeof childRules.climbs !== "boolean") throw fail("usage", `${child.id}: climbs must be boolean`);
    if (childRules.climbs && (form !== "decide" || rootId === "plan")) {
      throw fail("usage", `${child.id}: ${rootId === "plan" ? "plan" : form} notices cannot climb below a person`);
    }
    if (baseRules.climbs === true && childRules.climbs === false) {
      throw fail("usage", `${child.id}: cannot turn climbs off when base has it on`);
    }
  }

  if (childRules.to !== undefined) {
    if (!Array.isArray(childRules.to) || !childRules.to.length) {
      throw fail("usage", `${child.id}: rules.to must be a non-empty list`);
    }
    if (baseRules.to !== undefined) {
      const baseTo = baseRules.to;
      const baseSpecific = baseTo.every(t => t !== "order" && t !== "own");
      if (baseTo.length === 1 && baseTo[0] === "own" && (childRules.to.length !== 1 || childRules.to[0] !== "own")) {
        throw fail("usage", `${child.id}: owner-only notice cannot broaden recipients beyond 'own'`);
      }
      if (baseSpecific && childRules.to.some(t => !baseTo.includes(t))) {
        throw fail("usage", `${child.id}: recipients must be a subset of base recipients`);
      }
    }
  }

  if (baseRules.cause && childRules.cause) {
    const childPh = new Set(placeholdersOf(childRules.cause));
    for (const ph of placeholdersOf(baseRules.cause)) {
      if (!childPh.has(ph)) {
        throw fail("usage", `${child.id}: cause '${childRules.cause}' must retain base placeholder {${ph}}`);
      }
    }
  }

  const fields = { ...(base?.fields ?? {}), ...(child.fields ?? {}) };
  const mergedSays = baseRules.says || childRules.says
    ? { ...(baseRules.says ?? {}), ...(childRules.says ?? {}) }
    : undefined;
  if (mergedSays) rules.says = mergedSays;

  const agentFlag = rules.agent !== undefined ? Boolean(rules.agent) : Boolean(child.agent ?? base?.agent ?? false);

  return {
    ...child,
    form,
    rootType: FORMS.includes(child.id) ? null : rootId,
    agent: agentFlag,
    v: child.v ?? 1,
    fields,
    rules,
    take(key) { return this.rules[key]; },
    is(name) { return this.id === name || this.rootType === name || this.form === name; }
  };
}

/** Resolve a notice type through the hub's type registry when registered, falling back to built-ins. */
export function getNoticeType(hub, id, v, opts) {
  let raw = null;
  if (hub) {
    try {
      const reg = get(hub, "notice", id, v, opts);
      const form = FORMS.find(f => reg.is(f));
      const rootType = SOURCES.find(s => reg.is(s)) ?? (FORMS.includes(reg.id) ? null : reg.id);
      const effectiveRules = {};
      for (const k of Object.keys(NOTICE_BOARD.keys)) {
        const val = reg.take(k);
        if (val !== undefined) effectiveRules[k] = val;
      }
      return {
        ...reg,
        id: reg.scope ? reg.scope + ":" + reg.id : reg.id,
        form,
        rootType,
        agent: Boolean(effectiveRules.agent),
        rules: effectiveRules,
        fill: (given, ctx) => reg.fill(given, ctx),
        take: (key, given) => reg.take(key, given),
        is: name => reg.is(name)
      };
    } catch (err) {
      if (err.code === "state") throw err;
    }
  }
  raw = BUILTIN_NOTICE_TYPES.get(id);
  if (!raw || (v !== undefined && raw.v !== v)) throw fail("usage", `unknown notice type '${id}'`);
  return raw;
}

export function validateNoticeData(type, data = {}) {
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    throw fail("usage", "notice data must be an object");
  }
  if (typeof type.fill === "function") {
    const clean = { ...data };
    const filled = type.fill(clean, {});
    return { ...clean, ...filled };
  }
  const clean = { ...data };
  for (const [key, spec] of Object.entries(type.fields ?? {})) {
    const val = clean[key];
    if (val === undefined || val === null || val === "") {
      if (spec.must) throw fail("usage", `${type.id} requires field '${key}'`);
      continue;
    }
    if (spec.type === "number" && (typeof val !== "number" || !Number.isFinite(val))) {
      throw fail("usage", `${type.id}.${key} must be a number`);
    }
    if (spec.type === "text" && typeof val !== "string") {
      throw fail("usage", `${type.id}.${key} must be text`);
    }
    if (spec.type === "list" && !Array.isArray(val)) {
      throw fail("usage", `${type.id}.${key} must be a list`);
    }
  }
  return clean;
}

/** Trusted, program-rendered action summary (act, target, purpose) that custom type wording cannot replace. */
export function renderFixed(type, data = {}, lang = "en") {
  const zh = lang === "zh";
  const id = type.rootType ?? type.id;
  switch (id) {
    case "permission": {
      const cmd = typeof data.command === "string" && data.command.trim() ? data.command.trim() : "";
      const structured = [data.executable ?? data.tool, ...(Array.isArray(data.argv) ? data.argv : [])].filter(Boolean).join(" ");
      const action = typeof data.action === "string" && data.action.trim() ? data.action.trim() : "";
      return {
        act: zh ? "允许执行命令" : "Run command",
        target: cmd || structured || action || (zh ? "请在本机查看具体命令" : "inspect on the local machine"),
        purpose: zh ? `会话 ${data.agent ?? ""} 的操作许可` : `Permission for session ${data.agent ?? ""}`
      };
    }
    case "held":
      return { act: zh ? "放行被拦内容" : "Release held content", target: String(data.case ?? ""), purpose: zh ? "防护规则拦截复核" : "Guard hold review" };
    case "spend":
      return { act: zh ? "批准追加预算" : "Approve budget", target: String(data.task ?? ""), purpose: zh ? "任务预算上限确认" : "Task budget approval" };
    case "device":
      return { act: zh ? "确认新设备接入" : "Confirm new device", target: String(data.end ?? ""), purpose: zh ? "设备身份验证" : "Device enrollment" };
    case "access":
      return {
        act: zh ? "权限申请" : "Access request",
        target: [data.who, data.right, data.place ?? data.zone].filter(Boolean).join(" · "),
        purpose: zh ? "决定是否授予所申请的分区权限" : "Grant or refuse requested zone right"
      };
    case "access-reply":
      return {
        act: zh ? "权限申请答复" : "Access request answered",
        target: [data.right, data.place ?? data.zone].filter(Boolean).join(" · "),
        purpose: zh
          ? (data.decision === "allow" ? "所申请的权限已获批准" : "所申请的权限未获批准")
          : (data.decision === "allow" ? "Requested zone right was granted" : "Requested zone right was refused")
      };
    case "load":
      return { act: zh ? "允许加载外来配置" : "Load external kit", target: `${data.name ?? ""} (${data.digest ?? ""})`.trim(), purpose: zh ? "按校验值确认外来可执行配置" : "Digest-pinned kit approval" };
    case "send":
      return { act: zh ? "对外发送或发布" : "Send externally", target: [data.what, data.target].filter(Boolean).join(" → "), purpose: zh ? "永久外部操作确认" : "Irreversible outbound action" };
    case "finished":
      return { act: zh ? "验收需求" : "Accept request", target: String(data.request ?? ""), purpose: zh ? "按要求条目验收结果" : "Final requirement acceptance" };
    case "signin":
      return { act: zh ? "手动重新登录" : "Sign in", target: `${data.account ?? ""}@${data.machine ?? ""}`, purpose: zh ? "恢复账户会话" : "Restore signed-out account" };
    case "repair":
      return { act: zh ? "处理故障" : "Manual repair", target: String(data.id ?? ""), purpose: zh ? "恢复停滞工作" : "Resolve trouble case" };
    default:
      return { act: zh ? type.zh ?? type.title : type.title, target: String(data.request ?? data.task ?? data.about ?? ""), purpose: type.about ?? "" };
  }
}

export function loadNoticeTypes(custom = []) {
  const raw = new Map();
  for (const file of fs.readdirSync(BUILTIN_DIR).filter(f => f.endsWith(".json")).sort()) {
    const def = JSON.parse(fs.readFileSync(path.join(BUILTIN_DIR, file), "utf8"));
    raw.set(def.id, def);
  }
  for (const def of custom) raw.set(def.id, def);

  const resolved = new Map();
  const visiting = new Set();

  function resolve(id) {
    if (resolved.has(id)) return resolved.get(id);
    if (visiting.has(id)) throw fail("usage", `cycle in notice type '${id}'`);
    const def = raw.get(id);
    if (!def) throw fail("usage", `unknown notice type '${id}'`);
    visiting.add(id);
    const base = def.base ? resolve(def.base) : null;
    const built = narrowNoticeType(def, base);
    visiting.delete(id);
    resolved.set(id, built);
    return built;
  }

  for (const id of raw.keys()) resolve(id);
  return resolved;
}

export const BUILTIN_NOTICE_TYPES = loadNoticeTypes();
