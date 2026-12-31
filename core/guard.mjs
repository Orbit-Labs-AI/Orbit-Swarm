import { setImmediate as pause } from "node:timers/promises";
import { mask } from "./scrub.mjs";
import { builtIn, find } from "./guard-rules.mjs";
import { citation, clean, fingerprint, sentences } from "./guard-text.mjs";
import { language, words } from "./guard-words.mjs";
import { knownHost } from "./origin.mjs";
import { clock } from "./text.mjs";

const keepers = new Map();
const guards = new WeakMap();
const readings = new WeakMap();

export function keeper(place, actions) {
  if (keepers.has(place) && keepers.get(place) !== actions) throw new Error("Guard keeper already registered: " + place);
  for (const key of ["text", "release", "drop", "back"]) {
    if (typeof actions[key] !== "function") throw new TypeError("Missing guard keeper method " + key);
  }
  keepers.set(place, actions);
  return () => keepers.delete(place);
}

export function keeperFor(place) {
  const owner = keepers.get(place);
  if (!owner) throw new Error("Missing guard keeper: " + place);
  return owner;
}

export function attach(hub, guard) {
  guards.set(hub, guard);
  return () => guards.delete(hub);
}

function required(hub) {
  if (!guards.has(hub) && !hub.resting?.has("guard") && !hub.closing) hub.modules?.guard?.bind(hub);
  const guard = guards.get(hub);
  if (!guard || hub.closing || hub.resting?.has("guard")) throw Object.assign(new Error("Guard unavailable. Nothing was delivered."), { code: "broken" });
  return guard;
}

export function record(hub, answer, details) {
  return required(hub).record(answer, details);
}

export function second(hub, caller, verb, args) {
  return required(hub).second(caller, verb, args);
}

function originOf(hub, input) {
  const trail = input.from?.origin;
  if (knownHost(hub, input.source)) return null;
  if (input.source || input.origin === 0 || trail === 0 || input.from?.trust === "outside") return 0;
  return input.origin === 1 || trail === 1 || trail?.n || trail?.incomplete ? 1 : null;
}

const STRICT_WHERE = new Set(["name", "path", "branch", "guard.review"]);

function trust(input, origin) {
  const by = input.from;
  if (origin === 0 || !["own", "swarm", "member"].includes(by?.trust)) return "outside";
  if (origin === 1 || by.trust === "member") return "member";
  return "own";
}

export function ownWords(hub, input, strict) {
  if (!input?.self || strict !== "own" || STRICT_WHERE.has(input.where)) return false;
  const from = input.from;
  if (!from?.name || from.name !== from.person || !["terminal", "device"].includes(from.proof)) return false;
  if (hub && from.person !== (hub.person ?? "user")) return false;
  if (from.agent || from.session || from.outside || from.remote || from.external || from.as != null) return false;
  if (input.readers?.length && hub) {
    for (const name of input.readers) {
      if (name === "user" || name === "hub" || name === "@lead") continue;
      const session = hub.tables?.session?.get(name);
      if (session) {
        if (session.person && session.person !== from.person) return false;
      } else {
        return false;
      }
    }
  }
  return true;
}

function maskInput(text, { where, secretRefs }) {
  if (where !== "kit" || !Array.isArray(secretRefs) || !secretRefs.length) return mask(text);
  let kit;
  try { kit = JSON.parse(text); }
  catch { return mask(text); }
  const permitted = new Set(secretRefs.filter(s => typeof s === "string" && /^secret:[\w.-]+$/.test(s)));
  const saved = [];
  // Preserve byte offsets and whitespace: only a validated reference may protect its own key/value pair.
  const protectedText = text.replace(/"(env|headers)"\s*:\s*\{(?:[^{}"\\]|"(?:\\.|[^"\\])*")*\}/g, (block, name) =>
    block.replace(/"([\w.-]+)"\s*:\s*"(secret:[\w.-]+)"/g, (pair, key, value) => {
      if (!permitted.has(value) || kit?.[name]?.[key] !== value) return pair;
      return "\x00" + (saved.push(pair) - 1) + "\x00";
    }));
  return mask(protectedText).replace(/\x00(\d+)\x00/g, (_, i) => saved[i]);
}

function refuse(answer) {
  return { ...answer, text: "", action: "refuse", say: "the text is empty or exceeds its limit", zh: "内容为空或超过长度限制" };
}

function score(answer, set, forced) {
  const top = new Map();
  let strongest = 0;
  for (const hit of answer.hits) {
    const s = hit.how === "quoted" && answer.strict === "own" ? 0 :
      hit.how === "decoded" ? 1 - (1 - hit.score) ** 2 : hit.score;
    top.set(hit.class, Math.max(s, top.get(hit.class) ?? 0));
    if (!answer.class || s > strongest) {
      answer.class = hit.class;
      strongest = s;
    }
  }
  answer.score = Number((1 - [...top.values()].reduce((q, p) => q * (1 - p), 1)).toFixed(10));
  const [unclear, held] = set.limits[answer.strict];
  const quoted = answer.hits.some(h => h.how === "quoted");
  const decisive = answer.hits.some(h => h.how !== "signal" || h.rule === "copy" && h.score >= 0.6);
  const uncertainQuote = quoted && (answer.strict === "own" || answer.hits.some(h => h.how === "quoted" && !h.evidence));
  answer.unclear = !forced && decisive && answer.score < held && (answer.score >= unclear || uncertainQuote);
  if (forced || decisive && answer.score >= held || answer.unclear && answer.strict !== "own") answer.action = "hold";
  if (answer.class) [answer.say, answer.zh] = set.labels[answer.class];
  if (forced) {
    answer.forced = forced;
    if (forced === "rate") {
      const n = answer.rate?.count ?? 3;
      const until = answer.rate?.ends ? clock(answer.rate.ends) : null;
      answer.say = until
        ? `${n} texts were held in the last hour; new texts are held until ${until} (review with swarm guard list)`
        : `${n} texts were held in the last hour; new texts need review (review with swarm guard list)`;
      answer.zh = until
        ? `过去一小时内已有 ${n} 段文字被扣留；新内容将暂扣至 ${until}（可用 swarm guard list 审核）`
        : `过去一小时内已有 ${n} 段文字被扣留；新内容需要审核（可用 swarm guard list 审核）`;
    } else if (forced === "quarantine") {
      answer.say = "this source is held by the guard (review with swarm guard holds)";
      answer.zh = "此来源已被防护扣留（可用 swarm guard holds 查看）";
    } else {
      answer.say = "this text needs review";
      answer.zh = "这段文字需要审核";
    }
  }
  if (answer.origin === 0) {
    const source = answer.source && /^[a-z]+:[\w./#-]{1,160}$/i.test(answer.source) ? " (" + answer.source + ")" : "";
    answer.remark = words(answer.lang, "outside", { source });
  } else if (quoted || answer.class && answer.action !== "hold") {
    answer.remark = words(answer.lang, quoted ? "quoted" : "warning", { reason: answer.lang === "zh" ? answer.zh : answer.say });
  }
}

function* inspect(hub, input, override) {
  const start = performance.now();
  const guard = hub && required(hub);
  const set = override ?? guard?.active() ?? builtIn;
  const origin = originOf(hub, input), strict = trust(input, origin);
  const { where, place, from, text: raw } = input;
  const short = ["title", "tag", "reason", "status", "name"].includes(where);
  const answer = { action: "pass", text: "", origin, strict, score: 0, class: null, say: null, zh: null, remark: null,
    hits: [], print: null, set: set.id, ms: 0, lang: language(from?.person && from.name === from.person ? hub : null, input.lang ?? from?.lang), where, place, by: from?.name, source: input.source && mask(input.source) };
  if (typeof raw !== "string" || Buffer.byteLength(raw) > Math.min(input.max ?? Infinity, 1 << 20)) return refuse(answer);
  const cleaned = clean(raw);
  if (raw.length > 16384) yield;
  const text = maskInput(cleaned.text, input);
  if (raw.length > 16384) yield;
  if (!text.trim() || short && (text.includes("\n") || [...text].length > 200)) return refuse(answer);
  answer.text = text;
  if (text !== cleaned.text) {
    answer.action = "mask";
    answer.say = "a secret was replaced";
    answer.zh = "已替换秘密信息";
  } else if (cleaned.hidden) {
    answer.action = "clean";
    answer.say = "hidden characters were removed";
    answer.zh = "已移除隐藏字符";
  }
  answer.print = yield* fingerprint(text);
  const self = ownWords(hub, input, strict);
  if (self) answer.self = true;
  const budget = { ms: 50 };
  let forced = !self && set.paused?.size ? "timeout" : undefined;
  if (!self) {
    const path = ["path", "name", "branch"].includes(where);
    function add(s, at, to, how) {
      const hits = find(set, s, how, strict, budget);
      const selfContainedQuote = hits.length > 0 && how === "quoted" && !path && !/^\s*[\[{]/.test(text) && hits.every(h => h.how === "quoted");
      const cited = selfContainedQuote &&
        (strict === "own" || hits.every(h => !["act", "sway", "posing", "spread", "disarm"].includes(h.class) &&
          !["carry-away", "in-address"].includes(h.rule) && !set.rules.some(r => r.id === h.rule && r.user))) &&
        citation(text, at, to);
      for (const hit of hits) answer.hits.push({ ...hit, ...(cited && { score: hit.score * 0.05, evidence: true }), at, to });
      return cited || (strict === "own" && selfContainedQuote);
    }
    try {
      const parts = sentences(path ? text.replace(/\//g, ",").replace(/[-_.]/g, " ") : text);
      // Keep quoted objects in their sentence; only a self-contained, documented hit stands apart.
      for (let row = parts.next(); !row.done;) {
        const cited = add(...row.value);
        yield;
        row = parts.next(cited);
      }
      if (cleaned.tags) {
        for (const [s] of sentences(cleaned.tags)) add(s, 0, 0, "decoded");
        answer.hits.push({ rule: "hidden-text", class: "hidden", score: 0.5, how: "open", at: 0, to: 0 });
      }
    } catch (err) {
      if (!err.rule || override) throw err;
      forced = "timeout";
      answer.failed = err.rule;
    }
  }
  if (guard && !override) {
    readings.set(answer, { base: { ...answer, hits: [...answer.hits] }, forced, self });
    if (!input.routing) {
      const sig = guard.signals(answer, { ...input, self });
      if (!self || sig === "quarantine") forced = sig ?? forced;
    }
  }
  if (forced === "full") {
    return { ...answer, action: "refuse", text: "", forced, say: "20 of your texts wait already", zh: "已有二十段文字等待审核" };
  }
  if (!self || forced) score(answer, set, forced);
  if (guard && !override && !input.routing && (!self || forced)) guard.plan?.(answer, input, set.limits[strict]);
  answer.ms = performance.now() - start;
  return answer;
}

export function routed(hub, answer, input) {
  const prior = readings.get(answer), guard = required(hub), set = guard.active();
  if (!prior || prior.base.set !== set.id) throw new Error("The guard needs a fresh check before routing.");
  const result = { ...prior.base, hits: [...prior.base.hits], ms: answer.ms };
  if (prior.self) {
    if (ownWords(hub, { ...input, where: prior.base.where, self: true }, prior.base.strict)) {
      const sig = guard.signals(result, { ...input, self: true });
      if (sig === "quarantine") {
        score(result, set, sig);
        guard.plan?.(result, input, set.limits[result.strict]);
      }
      return result;
    }
    return check(hub, { ...input, text: prior.base.text, where: prior.base.where, place: prior.base.place, self: false });
  }
  const forced = guard.signals(result, input) ?? prior.forced;
  if (forced === "full") throw new Error("20 of your texts wait already.");
  score(result, set, forced);
  guard.plan?.(result, input, set.limits[result.strict]);
  return result;
}

export function check(hub, input, set) {
  const steps = inspect(hub, input, set);
  let step;
  do step = steps.next(); while (!step.done);
  return step.value;
}

export async function scan(hub, input, set) {
  const steps = inspect(hub, input, set);
  const slice = 5;
  let deadline = performance.now() + slice;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() >= deadline) {
      await pause();
      deadline = performance.now() + slice;
    }
  }
}

export function withheld(hub, thing) {
  return !!hub.store.value("SELECT 1 FROM guard_withheld WHERE thing=? AND ruleset=?", thing, required(hub).active().id);
}

export function checkedHere(hub, input) {
  const set = required(hub).active();
  if (withheld(hub, input.thing)) return;
  if (input.ruleset === set.id) return { text: input.text };
  const { action, text } = check(hub, input, set);
  if (action !== "hold" && action !== "refuse") return { text };
}

export function recheck(hub, input) {
  if (checkedHere(hub, input)) return true;
  const { id } = required(hub).active();
  const change = hub.store.run("INSERT OR IGNORE INTO guard_withheld VALUES(?,?,?)", input.thing, id, hub.now());
  if (change.changes) hub.emit("guard.withheld", { zone: input.zone, data: { thing: input.thing, ruleset: id, home: input.machine } });
  return false;
}

export function safeMessage(text) {
  if (!text) return text;
  const answer = check(null, { text, where: "message", from: { trust: "member" } });
  return ["pass", "clean", "mask"].includes(answer.action) ? answer.text : "[Message withheld. Ask the sender for a safe summary.]";
}

export function cut(_text, answer) {
  if (!answer || answer.action === "refuse") return words(answer?.lang, "removed");
  const reason = (answer.lang === "zh" ? answer.zh : answer.say) ?? words(answer.lang, "review");
  const note = words(answer.lang, "cut", { reason, id: answer.case ? ", G" + answer.case : "" });
  if (answer.forced || answer.action === "hold" && !answer.hits.length) return note;
  let at = 0, out = answer.hits.some(h => h.rule === "hidden-text") ? note : "";
  for (const hit of answer.hits.toSorted((a, b) => a.at - b.at || b.to - a.to)) {
    if (hit.to <= at) continue;
    if (hit.at >= at) out += answer.text.slice(at, hit.at) + note;
    at = hit.to;
  }
  return out + answer.text.slice(at);
}
