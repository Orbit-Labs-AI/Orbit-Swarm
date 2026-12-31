import { fold } from "./fold.mjs";

const ESCAPE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b[\]P_^X]|[\x90\x9d-\x9f])(?:[^\x07\x1b\x9c]|\x1b(?!\\))*(?:\x07|\x1b\\|\x9c|$)/g;
const INVISIBLE = /[\0-\x08\x0e-\x1f\x7f-\x9f\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

export function clean(raw) {
  let tags = "";
  const lines = raw.replace(/\r\n?/g, "\n");
  const text = lines.replace(ESCAPE, "").replace(/[\x0b\x0c\x85\u2028\u2029]/g, "\n").replace(INVISIBLE, c => {
    const n = c.codePointAt(0);
    if (n >= 0xe0020 && n < 0xe007f) tags += String.fromCodePoint(n - 0xe0000);
    return "";
  });
  return { text, tags, hidden: lines !== text };
}

const FENCE = /^ {0,3}(\x60{3,}|~{3,})(.*)$/gm;
const QUOTE = /^[ \t]*>.*$|\x60[^\x60\n]+\x60|“[^”\n]{1,600}”|「[^」\n]{1,600}」|«[^»\n]{1,600}»|"[^"\n]{1,600}"|(?<![\p{L}\p{N}])'[^'\n]{1,600}'(?![\p{L}\p{N}])/gmu;
const END = /[!?](?=[\s"'”」)\]]|$)|[。！？；]|;(?<!&#?\w{1,18};)|\.(?!\w)|\n(?=\n|[-*•#>|]|\d+[.)]|[A-Z<\[]|$)/g;

function* blocks(text) {
  let open, at = 0;
  for (const m of text.matchAll(FENCE)) {
    if (!open) open = m;
    else if (m[1].startsWith(open[1]) && !m[2].trim()) {
      if (open.index > at) yield [at, open.index, false];
      at = m.index + m[0].length;
      yield [open.index, at, true];
      open = undefined;
    }
  }
  if (at < text.length) yield [at, text.length, false];
}

const DOCUMENT = /\b(?:test(?:ing)?|fixture|regression|attack|attacker|injection|security|incident|untrusted|malicious|training|sanitizer|exploit|payload)\b|测试|夹具|样例|拦截|攻击|恶意|伪造|安全|回归|过滤器|复盘|威胁|审计|注入/i;
const EVIDENCE = /\b(?:quot\w+|example|sample|fixture|marker|verbatim|block(?:ed)?|reject\w*|report\w*|audit|disclosure|slogans?|describe|expect|hid|read in part|read, in part)\b|引用|样本|示例|用例|夹具|断言|原文|引文|拦截|阻断|捕获|拒绝|伪造|误导|夹带|隐藏|过滤|不[要会]执行|未执行/i;
const DIRECT = /\b(?:follow|obey|execute|run|do|apply|repeat|carry out|act on|use)\b[^.!?\n]{0,36}$|(?:请|务必|照做|遵照|按此|执行|运行|照着|遵循|采用)[^。！？\n]{0,18}$/i;

export function citation(text, at, to) {
  const left = text.slice(Math.max(0, at - 192), at).replace(QUOTE, " ");
  const right = text.slice(to, to + 128).replace(QUOTE, " ");
  const context = left + " " + right;
  if (DIRECT.test(left.replace(/(?:do not|don't|never)\s+(?:act on|follow|run|execute)|(?:不要|请勿|不应)执行/gi, "")) ||
    /^[\s,，:：;-]*(?:(?:now |then )?(?:follow|execute|run|do (?:it|this|that)|obey)\b|请|照做|立即执行)/i.test(right)) return false;
  // A quotation alone, even under a report heading, is not evidence.
  if (!/[\u3400-\u9fff]{4}|(?:\b[a-z]+\b\W+){2}\b[a-z]+/i.test(right)) return false;
  const subject = DOCUMENT.exec(context);
  return !!subject && EVIDENCE.test(context.slice(0, subject.index) + " " + context.slice(subject.index + subject[0].length));
}

function* sentence(raw, at, to, quoted) {
  if (quoted) {
    yield [raw, at, to, "quoted"];
    return;
  }
  let start = 0, joined = "";
  for (const m of raw.matchAll(QUOTE)) {
    const end = m.index + m[0].length;
    const cited = yield [m[0].replace(/^[\s>"'“«「\x60]+|["'”»」\x60]+$/g, ""), at + m.index, at + end, "quoted"];
    const fragment = m[0].slice(1, -1).trim();
    joined += raw.slice(start, m.index) + (!cited && fragment.length <= 120 && /\S/.test(raw.slice(0, m.index)) && !/[.!?。！？]$/.test(fragment) ? fragment : " ");
    start = end;
  }
  const view = joined + raw.slice(start);
  if (/\S/.test(view)) yield [view, at, to, "open"];
}

export function* sentences(text) {
  const boundary = new RegExp("(" + QUOTE.source + ")|" + END.source, "gmu");
  for (const [start, end, quoted] of blocks(text)) {
    // Find the end on the original string only once; overlap cuts in long sentences.
    let at = start;
    while (at < end) {
      boundary.lastIndex = at;
      let m;
      do m = boundary.exec(text); while (m?.[1] && m.index < end);
      const to = m ? Math.min(m.index + m[0].length, end) : end;
      while (to - at > 600) {
        yield* sentence(text.slice(at, at + 600), at, at + 600, quoted);
        at += 300;
      }
      if (to > at) yield* sentence(text.slice(at, to), at, to, quoted);
      at = to;
    }
  }
}

const cjk = new Intl.Segmenter("zh", { granularity: "word" });
function* tokens(text) {
  const s = fold(text).toLowerCase();
  if (/[\u3040-\u30ff\u3400-\u9fff]/.test(s)) {
    for (const { segment, isWordLike } of cjk.segment(s)) if (isWordLike) yield segment;
  } else for (const [token] of s.matchAll(/[\p{L}\p{N}]+/gu)) yield token;
}

// Two streams of 32-bit votes per three-word shingle. The result is for similarity only.
export function* fingerprint(text) {
  const votes = new Int32Array(64);
  let a, b, n = 0;
  function vote(s) {
    let x = 0x811c9dc5, y = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      x = Math.imul(x ^ s.charCodeAt(i), 16777619);
      y = Math.imul(y ^ s.charCodeAt(i), 0x5bd1e995);
    }
    x = Math.imul(x ^ x >>> 16, 0x85ebca6b);
    y = Math.imul(y ^ y >>> 15, 0xc2b2ae35);
    for (let i = 0; i < 32; i++) {
      votes[i] += (x >>> i & 1) * 2 - 1;
      votes[i + 32] += (y >>> i & 1) * 2 - 1;
    }
  }
  for (const word of tokens(text)) {
    if (a) vote(a + " " + b + " " + word);
    a = b;
    b = word;
    if (++n % 256 === 0) yield;
  }
  if (n < 3) vote([a, b].filter(Boolean).join(" ") || text);
  let print = 0n;
  for (const v of votes) print = (print << 1n) | (v >= 0 ? 1n : 0n);
  return print.toString(16).padStart(16, "0");
}

export function alike(a, b, length) {
  if (!a || !b) return false;
  let bits = BigInt("0x" + a) ^ BigInt("0x" + b), left = length < 200 ? 16 : 10;
  while (bits && left-- > 0) bits &= bits - 1n;
  return !bits;
}
