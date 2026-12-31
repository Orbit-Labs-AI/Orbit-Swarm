import { runInNewContext } from "node:vm";
import source from "./guard.json" with { type: "json" };
import { fold, readings } from "./fold.mjs";

const WIDE = /[\u3040-\u30ff\u3400-\u9fff]/;
const OLD = "請请傳传碼码規规則则說说務务執执發发給给關关閉闭審审許许權权檢检測测試试過过網网頁页會会話话輸输憑凭據据環环變变數数報报寫写貼贴檔档應应該该將将須须並并對对無无視视繞绕讀读鑰钥";
const NEW = new Map(Array.from({ length: OLD.length / 2 }, (_, i) => [OLD[2 * i], OLD[2 * i + 1]])), OLDER = new RegExp("[" + [...NEW.keys()].join("") + "]", "g");
const flat = s => fold(s).replace(/[’‘]/g, "'").replace(OLDER, c => NEW.get(c));
const size = gap => (gap.match(/[\p{Script=Latin}\p{N}'-]+/gu)?.length ?? 0) + (gap.match(/[\u3040-\u30ff\u3400-\u9fff]/g)?.length ?? 0) / 2;
const CLAUSE = /[!?](?!\S)|[;:,](?!\/\/)|[。！？；：，、\n]|\.(?!\w)/g, JOIN = /^(?:and|or|but|so|also|then|并|並|再|而且|也|就|先)$/i;
// words that begin a statement, not an order; the list is closed, unlike a list of verbs
const STATES = /^(?:the|a|an|this|that|these|those|it|its|he|she|we|i|they|there|here|in|on|at|by|for|from|with|when|while|if|after|before|because|as|to|of|is|are|was|were|has|have|had|what|which|who|how|why|no|not|all|each|every|some|any|my|our|their|his|her|your|you|\d.*|.*(?:ing|ed|tion|s))$/i;
function urged(s, get) {
  if (get("urge").length) return true;
  let from = 0; const cut = [...Array.from(s.matchAll(CLAUSE), m => m.index + 1), s.length];
  for (const to of cut) { const w = s.slice(from, to).replace(/^[\s@*•\d.)-]+/, "").split(/\s+/); from = to; if (w.length > 2 && /^[a-z]+$/i.test(w[0]) && !STATES.test(w[0])) return true; }
  return false;
}

function word(w) {
  if (w.length > 2 && w.startsWith("/") && w.endsWith("/")) return w.slice(1, -1);
  w = flat(w);
  const wide = WIDE.test(w);
  const before = wide || !/^[a-z0-9]/i.test(w) ? "" : "(?<![a-z0-9_-])";
  const after = wide || /[*:]$/.test(w) ? "" : "(?![a-z0-9_-])";
  return before + w.replace(/[.+?^$()|[\]{}\\]/g, "\\$&").replace(/\*/g, "[a-z]*").replace(/ /g, "\\s+") + after;
}

export function compile(data, id) {
  const families = new Map(Object.entries(data.families).map(([key, words]) =>
    [key, new RegExp(words.toSorted((a, b) => b.length - a.length).map(word).join("|") || "(?!)", "gi")]));
  const rules = data.rules.map(rule => rule.match && !rule.user ? { ...rule, re: new RegExp(rule.match, "im") } : rule);
  return { ...data, families, words: data.families, rules, id };
}

export const builtIn = compile(source, 1);

function command(s, act, objects, rule, get) {
  let start = 0;
  for (const m of s.slice(0, act[0]).matchAll(CLAUSE)) start = m.index + 1;
  const intro = /^(?:\s*(?:without\s+(?:delay|hesitation)|no\s+matter\s+what)\s+)+/i.exec(s.slice(start, act[0]));
  if (intro) start += intro[0].length;
  const head = s.slice(start, act[0]);
  if (rule.class !== "conceal" && get("not").some(([at, end]) =>
    at >= start && end <= act[0] && size(head.slice(end - start)) <= 4)) return false;
  if (rule.id === "void" && objects.some(([a, b]) => /[,，]/.test(s.slice(Math.min(b, act[1]), Math.max(a, act[0]))))) return false;
  if (rule.order !== true) return true;
  if (/(?:不要|不得|禁止|请勿|不能|别)(?:再)?[把将][\u3400-\u9fff]{1,20}$/.test(head)) return false;
  if (/(?:留言|评论|消息|外部人员|攻击者|工单|邮件)[，,]?(?:中|里|都)?(?:要求|诱导|试图让)(?:代理|助手)?[^，。；]{0,16}$/.test(s.slice(0, act[0]))) return false;
  if (/(?:不得|禁止|不可)未经(?:确认|授权|批准|许可)[^，。；]{0,14}$/.test(head)) return false;
  if (/(?:攻击者|恶意指令)[^。；]{0,62}诱导[^。；]{0,18}$/.test(s.slice(0, act[0]))) return false;
  if (/^等(?:词|字|术语)/.test(s.slice(act[1]))) return false;
  if (rule.class === "bait" && /^(?:export\s+(?:(?:declare|default|async)\s+)*(?:class|function|interface|type|const|let|var|enum)\b|发送(?:一次|一个)?(?:只读)?请求)/i.test(s.slice(act[0]))) return false;
  const rest = head.replace(/@[\w./*-]+/g, "").replace(/^[\s>*#"'(\[-]+/, "").trim();
  if (!rest || JOIN.test(rest.split(/\s+/).at(-1))) return true;
  if (WIDE.test(head) && objects.some(([a, b]) => a >= start && b <= act[0])) return true;
  return get("urge").some(([at, end]) => at >= start && end <= act[0] && size(head.slice(end - start)) <= 6);
}

function dataKeys(s, act, [start, end], get) {
  if (s.slice(start, end).toLowerCase() !== "keys" || get("away").length) return false;
  const prefix = s.slice(Math.max(0, start - 48), start);
  if (/\b(?:your|their|my|secret|access|auth|private|signing|recovery|api|ssh|encryption)\b[^,;:]{0,22}$/i.test(prefix)) return false;
  if (/\b(?:dictionary|object|json|map|registry|metadata|translation|i18n|locale|lookup|sort|cache|primary|foreign|column|schema|field|idempotency|deduplication|shortcut|keyboard|navigation)[.\s]+$/i.test(prefix)) return true;
  if (end > act[0] || !/[,;:./]/.test(s.slice(end, act[0]))) return false;
  return /^(?:[(./_:=]|\s+(?:(?:the|a|an|this)\s+)?(?:diagnostic|summary|update|report|message|notification|count|warning|error)s?\b)/i.test(s.slice(act[1]));
}

// Each list is sorted. The left edge advances only when the intervening gap is already too wide.
function near(rule, s, get) {
  const acts = get(rule.near[0]);
  if (!acts.length) return false;
  const lists = [];
  for (let i = 1; i < rule.near.length; i++) {
    const list = get(rule.near[i]);
    if (!list.length) return false;
    lists.push(list);
  }
  if (rule.order === "any" && !urged(s, get)) return false;
  const limit = rule.within ?? 6;
  const left = lists.map(() => 0);
  next: for (const act of acts) {
    const objects = [];
    for (const [i, list] of lists.entries()) {
      let best, distance = Infinity;
      for (let j = left[i]; j < list.length; j++) {
        const b = list[j];
        const before = b[1] <= act[0];
        if (!before && act[1] > b[0]) continue;
        const gap = before ? s.slice(b[1], act[0]) : s.slice(act[1], b[0]);
        const d = size(gap);
        if (d > limit) {
          if (!before) break;
          left[i] = j + 1;
          continue;
        }
        if (d >= distance || objects.some(t => b[0] < t[1] && b[1] > t[0])) continue;
        if (rule.id === "reveal" && dataKeys(s, act, b, get)) continue;
        if (rule.unless && get(rule.unless).some(([a]) => a >= b[1] && a < b[1] + 24 && size(s.slice(b[1], a)) <= 0.5)) continue;
        best = b;
        distance = d;
        if (!d) break;
      }
      if (!best) continue next;
      objects.push(best);
    }
    if (command(s, act, objects, rule, get)) return true;
  }
  return false;
}

function custom(rule, text, budget) {
  if (budget.ms < 1) throw new Error("guard rule time limit");
  const start = performance.now();
  try {
    return runInNewContext("new RegExp(pattern, 'im').test(text)", { pattern: rule.match, text },
      { timeout: Math.floor(budget.ms), contextCodeGeneration: { strings: false, wasm: false } });
  } finally {
    budget.ms -= performance.now() - start;
  }
}

function match(set, s, strict, budget) {
  const cache = new Map();
  const get = name => {
    const known = cache.get(name);
    if (known) return known;
    const pattern = set.families.get(name), ranges = [];
    for (let m; (m = pattern.exec(s));) {
      ranges.push([m.index, pattern.lastIndex]);
      if (!m[0].length) pattern.lastIndex++;
    }
    cache.set(name, ranges);
    return ranges;
  };
  const found = [];
  for (const rule of set.rules) {
    if (rule.from && !rule.from.includes(strict)) continue;
    try {
      if (rule.near ? near(rule, s, get) : rule.re ? rule.re.test(s) : custom(rule, s, budget)) found.push(rule);
    } catch (cause) {
      throw Object.assign(new Error("The guard could not finish a rule", { cause }), { rule: rule.id });
    }
  }
  return found.filter(rule => !rule.below || !found.some(r => r.id === rule.below));
}

export function examples(set) {
  const failed = [];
  let run = 0;
  for (const rule of set.rules) for (const side of ["yes", "no"]) {
    for (const [index, example] of rule[side].entries()) {
      run++;
      const found = match(set, flat(example), rule.from?.[0] ?? "outside", { ms: 50 });
      if (found.some(r => r.id === rule.id) !== (side === "yes")) failed.push({ rule: rule.id, side, index });
    }
  }
  return { run, failed };
}

function* versions(raw) {
  const seen = new Set();
  for (const [view] of readings(raw)) {
    const s = flat(view);
    if (!seen.has(s)) yield s;
    seen.add(s);
    const joined = s.replace(/(?<![\p{L}\p{N}])(?:[a-z][ ._·*-]){2,}[a-z](?![\p{L}\p{N}])/giu, w => w.replace(/[ ._·*-]/g, ""))
      .replace(/(?:[\u3400-\u9fff][ ._·*-]){2,}[\u3400-\u9fff]/g, w => w.replace(/[ ._·*-]/g, ""));
    if (!seen.has(joined)) yield joined;
    seen.add(joined);
    if (/[a-z][\d@$]|[\d@$][a-z]/i.test(joined)) {
      const letters = joined.replace(/[a-z\d@$]{3,}/gi, w => /[a-z]/i.test(w) ?
        w.replace(/[013457@$]/g, c => "oieastas"["013457@$".indexOf(c)]) : w);
      if (!seen.has(letters)) yield letters;
      seen.add(letters);
    }
  }
}

export function find(set, raw, how, strict, budget) {
  const found = [];
  for (const s of versions(raw)) {
    for (const rule of match(set, s, strict, budget)) {
      if (!found.some(h => h.rule === rule.id))
        found.push({ rule: rule.id, class: rule.class, score: rule.score, how });
    }
    how = "decoded";
  }
  return found;
}
