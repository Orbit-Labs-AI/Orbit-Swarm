import { localParts } from "../../core/clock.mjs";

export const ASK = ["person", "isolation", "machine", "walls", "harness", "model", "effort", "size",
  "rule", "apart", "signin", "gate", "allowance", "lent", "width", "room"];
const lasting = (1 << 10) - 1;
const bit = Object.fromEntries(ASK.map((name, i) => [name, 1 << i]));
const dimensions = ["cores", "memory", "disk", "gpu", "ports"];
const large = (claim, room) => dimensions.find(k => claim[k] > (room?.[k] ?? 0));
const includes = (values, key) => Array.isArray(values) ? values.includes(key) : !!values?.[key];

export function ask(claim, o) {
  const a = claim.agent ?? claim, apart = a.apart, session = o.session?.name ?? o.session;
  let bits = 0;
  const fail = key => bits |= bit[key];
  if (claim.person !== o.person && (claim.private || !o.share) || o.denied) fail("person");
  const boundary = claim.isolated === true ? claim.zone : claim.isolated || null;
  const current = o.boundary ?? (o.isolated === true ? o.zone : o.isolated || null);
  if (session && current !== boundary) fail("isolation");
  if (claim.on && ![claim.on].flat().includes(o.machine) || claim.has?.some(h => !o.has?.includes(h))) fail("machine");
  if (claim.walls && ![claim.walls].flat().some(w => includes(o.walls, w))) fail("walls");
  if (a.harness && a.harness !== o.harness || a.can?.some(k => !includes(o.can, k) && !includes(o.keeps, k)) ||
      a.not?.some(k => !includes(o.denies, k)) || a.kit?.some(k => !includes(o.kit, k))) fail("harness");
  const tail = s => String(s ?? "").split("/").at(-1).toLowerCase();
  if (a.model && a.model !== o.model && a.model !== o.id && tail(a.model) !== tail(o.model) && tail(a.model) !== tail(o.id) ||
      a.family && a.family !== o.family || a.window > (o.window ?? 0)) fail("model");
  if (a.effort && !o.levels?.includes(a.effort)) fail("effort");
  if (large(claim, o.most)) fail("size");
  if (claim.only && !claim.only.includes(o.model) || claim.never?.includes(o.model) || o.forbidden) fail("rule");
  if (apart?.names?.includes(session) || apart?.must && apart.families?.includes(o.family)) fail("apart");
  if (o.signed === false) fail("signin");
  if (o.gate) fail("gate");
  if (o.rests) fail("allowance");
  if (o.lentOut) fail("lent");
  if (o.taken) fail("width");
  if (o.away || o.battery || o.there || large(claim, o.free)) fail("room");
  return bits;
}

function wishes(c) {
  const a = c.agent ?? c;
  return {
    person: c.private ? "it is private" : "no machine or account is connected or shared for it",
    isolation: "the zone is isolated",
    machine: c.on ? "it needs " + c.on : "it needs " + c.has?.join(" and "),
    walls: "it needs the walls of " + c.walls,
    harness: "it needs " + (a.harness ?? a.can?.join(" and ") ?? "a compatible harness"),
    model: a.model || a.family ? "only " + (a.model ?? a.family) + " may" : "it needs a larger context",
    effort: "it wants effort " + a.effort, size: "no machine offers the requested amounts",
    rule: "a placement rule excludes the other offers", apart: "it needs an independent reviewer"
  };
}

export function moment(at, tz) {
  const { year, month, day, hour, minute } = localParts(at, tz);
  const two = n => String(n).padStart(2, "0");
  return [year, two(month), two(day)].join("-") + " " + two(hour) + ":" + two(minute);
}
const time = (until, tz) => until == null ? "" : " until " + (typeof until === "number" ? moment(until, tz) : until);

function formatAmount(value) {
  const n = Math.max(0, Number(value ?? 0));
  return Number.isFinite(n) ? String(Number(n.toFixed(2))) : "0";
}

function formatFree(free, need) {
  const f = Math.max(0, Number(free ?? 0));
  const n = Math.max(0, Number(need ?? 0));
  if (!Number.isFinite(f) || f <= 0) return "0";
  const d1 = Math.floor(f * 10 + 1e-9) / 10;
  if (d1 > 0 && d1 < n) return String(Number(d1.toFixed(1)));
  const d2 = Math.floor(f * 100 + 1e-9) / 100;
  if (d2 > 0 && d2 < n) return String(Number(d2.toFixed(2)));
  return String(Number(Math.max(0, Math.floor(f * 100) / 100).toFixed(2)));
}

export function reason(claim, offers, tz) {
  const all = offers.map(o => ({ o, bits: ask(claim, o) }));
  if (all.some(r => !r.bits)) return null;
  const visible = all.filter(r => !(r.bits & bit.person));
  const near = visible.filter(r => !(r.bits & lasting));
  const wish = wishes(claim);
  let most = 0, key;
  for (const name of ASK.slice(1, 10)) {
    const count = visible.filter(r => r.bits & bit[name]).length;
    if (count > most) { key = name; most = count; }
  }
  const without = key && !["isolation", "apart", "size"].includes(key) && visible.some(r => r.bits === bit[key]) ? key : null;
  const hint = without ? "; without that it would begin now" : "";
  if (!near.length) {
    const a = claim.agent ?? claim;
    const requested = a.model || a.family ? "model" : claim.on || claim.has?.length ? "machine" :
      a.harness || a.can?.length ? "harness" : a.effort ? "effort" : null;
    if (!all.length && claim.agent && !requested && !claim.private && claim.person === "user")
      return { lasting: true, for: "signin", person: claim.person, say: "No agent program is signed in. Run swarm connect." };
    const why = key ?? (!all.length && requested || "person");
    return { lasting: true, for: why, say: "nobody can do it: " + wish[why] + hint, without };
  }
  const earliest = r => r.o.until ?? r.o.free?.at ?? Infinity;
  const { o, bits } = near.reduce((a, b) => earliest(a) <= earliest(b) ? a : b);
  const why = ASK.slice(10).find(k => bits & bit[k]), until = o.until ?? o.free?.at;
  const words = { signin: "the account is not signed in", gate: "the provider does not answer",
    allowance: "its account is used up", lent: "the share is closed", width: "all its places are taken",
    room: "the machine has no room" };
  const k = large(claim, o.free);
  const narrowed = key ? wish[key] : claim.agent?.model ? wish.model : "";
  if (why === "signin" && o.noAgent) {
    const person = claim.person || "user";
    return { lasting: true, for: "signin", without, person,
      say: person !== "user"
        ? `No agent program is signed in for ${person}. Ask ${person} to run swarm connect.`
        : "No agent program is signed in. Run swarm connect." };
  }
  if (why === "room" && o.away) {
    const label = o.machine ? o.machine + " is offline" : "the machine is offline";
    return { lasting: false, for: "away", until, without, machine: o.machine,
      say: (narrowed ? narrowed + ", and " : "") + label + time(until, tz) + hint };
  }
  if (why === "room" && o.battery) {
    return { lasting: false, for: "battery", until, without, machine: o.machine,
      say: (narrowed ? narrowed + ", and " : "") + "battery is low" + time(until, tz) + hint };
  }
  if (why === "room" && o.there) {
    return { lasting: false, for: "there", until, without, machine: o.machine,
      say: (narrowed ? narrowed + ", and " : "") + "a person is using the machine" + time(until, tz) + hint };
  }
  if (k) words.room = "the machine has " + formatFree(o.free?.[k], claim[k]) + " " + k + " free, " + formatAmount(claim[k]) + " are needed";
  return { lasting: false, for: why, until, without,
    say: (narrowed ? narrowed + ", and " : "") + words[why] + time(until, tz) + hint };
}

const ZH_EXACT = {
  "No agent program is signed in. Run swarm connect.": "尚未登录任何 Agent 程序。请运行 swarm connect。",
  "this work is on hold": "这项工作已暂停",
  "this zone is on hold": "所在分区已暂停",
  "it is private": "它是私有的，只能在提交者自己的机器上做",
  "no machine or account is connected or shared for it": "没有可用的个人机器或共享资源",
  "the zone is isolated": "分区是隔离的",
  "it needs a larger context": "需要更大的上下文",
  "it needs a compatible harness": "需要合适的代理程序",
  "it needs an independent reviewer": "需要一位没有参与过的测试员",
  "no machine offers the requested amounts": "没有机器能提供所需的资源",
  "a placement rule excludes the other offers": "分派规则排除了其他选择",
  "the account is not signed in": "账户尚未登录",
  "the provider does not answer": "模型服务没有响应",
  "its account is used up": "账户额度已用完",
  "the share is closed": "共享资源暂不可用",
  "all its places are taken": "账户并发名额已满",
  "the machine has no room": "机器没有空余资源",
  "the machine is offline": "机器已离线",
  "a person is using the machine": "有人正在使用这台机器",
  "battery is low": "电池电量过低",
  "this machine takes no new work": "这台机器暂不接收新工作",
  "the day's budget is used up": "当天的预算已用完",
  "no priced offer fits the remaining budget": "剩余预算不足以安排已知价格的模型",
  "Earlier usage is unpriced. Set its rate with swarm price set.": "先前的调用缺少价格，请用 swarm price set 补充单价。"
};

function clauseZh(part) {
  if (ZH_EXACT[part]) return ZH_EXACT[part];
  let m;
  if ((m = /^No agent program is signed in for (.+)\. Ask \1 to run swarm connect\.$/.exec(part)))
    return `尚未为 ${m[1]} 登录任何 Agent 程序。请由 ${m[1]} 运行 swarm connect。`;
  if ((m = /^Earlier usage is unpriced\. Set its rate with swarm price set (.+)\.$/.exec(part)))
    return `先前的调用缺少价格，请用 swarm price set ${m[1]} 补充单价。`;
  if ((m = /^nobody can do it: (.+)$/.exec(part))) return "目前没有人能做：" + clauseZh(m[1]);
  if ((m = /^(.+?) until ((?:\d{4}-\d\d-\d\d )?\S+)$/.exec(part))) return `${clauseZh(m[1])}，${m[2]} 恢复`;
  if ((m = /^(.+) is offline$/.exec(part))) return `${m[1]} 已离线`;
  if ((m = /^(.+) is off$/.exec(part))) return `${m[1]} 已停用`;
  if ((m = /^(.+) is away$/.exec(part))) return `${m[1]} 已离线`;
  if ((m = /^(.+) is due to go off$/.exec(part))) return `${m[1]} 即将停用`;
  if ((m = /^it needs the walls of (.+)$/.exec(part))) return `需要“${m[1]}”隔离环境`;
  if ((m = /^it needs (.+)$/.exec(part))) return `需要 ${m[1]}`;
  if ((m = /^only (.+) may$/.exec(part))) return `只能由 ${m[1]} 执行`;
  if ((m = /^it wants effort (.+)$/.exec(part))) return `要求思考强度为 ${m[1]}`;
  if ((m = /^the machine has ([\d.]+) (\w+) free, ([\d.]+) are needed$/.exec(part))) {
    const unit = { cores: "核", memory: " GB 内存", disk: " GB 磁盘空间", gpu: " 块 GPU", ports: " 个端口" }[m[2]] ?? (" " + m[2]);
    return `机器还剩 ${m[1]}${unit}，需要 ${m[3]}${unit}`;
  }
  return part;
}

export function sayReason(failure, lang = "en") {
  const text = typeof failure === "string" ? failure : failure?.say;
  if (!text || lang !== "zh") return text ?? "";
  if (ZH_EXACT[text]) return ZH_EXACT[text];
  const [, main, hinted] = /^(.*?)(; without that it would begin now)?$/s.exec(text);
  const translated = main.split(", and ").map(clauseZh).join("，");
  return hinted ? translated + "；没有这个限制，现在就能开始" : translated;
}
