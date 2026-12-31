import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { clock } from "./text.mjs";
import { sentence } from "./words.mjs";

export const errors = Object.freeze({
  usage: { status: 400, exit: 2, say: "Check the command, arguments and options." },
  unknown: { status: 404, exit: 2, say: "No such command is available to this caller. Check the command table." },
  place: { status: 400, exit: 2, say: "Specify the zone or use the required entrance." },
  content: { status: 422, exit: 2, say: "The supplied content failed validation or a guard rule." },
  missing: { status: 404, exit: 3, say: "The requested item is absent or not visible to this caller." },
  auth: { status: 401, exit: 4, say: "Sign in again. Discard local browser data only on confirmed revocation." },
  right: { status: 403, exit: 4, say: "This action requires additional permission." },
  person: { status: 403, exit: 4, say: "A person must perform or confirm this action." },
  state: { status: 409, exit: 5, say: "The item has moved on. Read its current state." },
  clash: { status: 409, exit: 5, say: "The input version is stale. Read and reconcile it before retrying." },
  again: { status: 409, exit: 5, say: "This key has already been used for another call or a one-time result." },
  maybe: { status: 409, exit: 5, say: "The outcome is uncertain. Check what happened before retrying." },
  large: { status: 413, exit: 6, say: "Reduce the request size or send a file." },
  much: { status: 429, exit: 6, say: "Wait for the indicated interval before retrying." },
  full: { status: 507, exit: 6, say: "Free space or check the applicable quota." },
  away: { status: 503, exit: 7, say: "A machine or connection is unavailable. Retry with the same key." },
  time: { status: 504, exit: 7, say: "The operation exceeded its time limit." },
  old: { status: 426, exit: 8, say: "The protocol ranges do not overlap. Update the indicated client or hub." },
  broken: { status: 500, exit: 9, say: "An internal operation failed. Report the trouble number if provided." }
});

class Problem extends Error {
  #answer;
  constructor(code, words, more) {
    super(words.say);
    const answer = { error: code, status: errors[code].status, say: words.say };
    for (const key of ["case", "option", "value", "choices", "near", "wait", "trouble", "line", "mode"]) if (Object.hasOwn(more, key)) answer[key] = more[key];
    if (more.next) answer.next = [more.next].flat().slice(0, 2);
    this.#answer = answer;
    Object.assign(this, words, answer);
  }
  answer(lang) {
    return lang === "zh" ? { ...this.#answer, pattern: this.pattern, values: this.values } : { ...this.#answer };
  }
  get code() { return this.error; }
  toJSON() { return problem(this); }
}

export function problemOf(code, pattern, values = {}, more) {
  if (!Object.hasOwn(errors, code)) throw TypeError("unknown error code " + code);
  const words = sentence(pattern, values);
  return new Problem(code, words, more ?? (Object.keys(words.values).length ? {} : values));
}

export function fail(...args) {
  throw problemOf(...args);
}

export const isProblem = error => error instanceof Problem;

export function remoteProblem(body, status) {
  const code = body?.error;
  if (!Object.hasOwn(errors, code) || typeof body.say !== "string") return null;
  const more = {};
  for (const key of ["case", "option", "value", "choices", "near", "wait", "trouble", "next", "mode"]) {
    if (body[key] !== undefined) more[key] = body[key];
  }
  const err = new Problem(code, { say: body.say, pattern: body.pattern ?? body.say, values: body.values ?? {} }, more);
  if (Number.isInteger(status) && status >= 400 && status < 600) err.status = status;
  for (const key of ["line", "rows", "id", "offset", "moved"]) {
    if (body[key] !== undefined) err[key] = body[key];
  }
  return err;
}

const REFUSAL_TOKENS = new Set(["id", "n", "board", "kind"]);
const REFUSAL_BOARDS_ZH = Object.freeze({ task: "任务", notice: "通知", message: "消息", context: "资料", role: "角色", check: "检查", figure: "指标" });

let zhRefusals;
function refusalsZh() {
  if (zhRefusals) return zhRefusals;
  zhRefusals = [];
  try {
    const text = readFileSync(new URL("../web/hub-words.js", import.meta.url), "utf8");
    const match = /const REFUSALS = `([\s\S]*?)`;/.exec(text);
    if (!match) return zhRefusals;
    const bare = s => s.trim().replace(/[.。]$/, "");
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    zhRefusals = match[1].trim().split("\n").map(line => {
      const [pattern, , zh] = line.replaceAll("⏎", "\n").split(" | ");
      if (!pattern || !zh) return null;
      const keys = [];
      const re = new RegExp("^" + esc(bare(pattern)).replace(/\\\{(\w+)\\\}/g, (_, k) => (keys.push(k), REFUSAL_TOKENS.has(k) ? "([^\\s]+)" : "(.+?)")) + "$");
      return { pattern: bare(pattern), keys, re, zh, score: pattern.replace(/\{\w+\}/g, "").length };
    }).filter(Boolean).sort((a, b) => b.score - a.score);
  } catch {}
  return zhRefusals;
}

function translateRefusal(text, lang) {
  if (lang !== "zh" || typeof text !== "string" || !text) return text;
  const own = text.trim().replace(/[.。]$/, "");
  for (const entry of refusalsZh()) {
    if (!entry.keys.length) {
      if (entry.pattern === own) return entry.zh;
      continue;
    }
    const m = entry.re.exec(own);
    if (!m) continue;
    const vals = Object.fromEntries(entry.keys.map((k, i) => [k, m[i + 1]]));
    return entry.zh.replace(/\{(\w+)\}/g, (_, k) => (k === "board" ? REFUSAL_BOARDS_ZH[vals[k]] ?? vals[k] : vals[k]) ?? "");
  }
  return text;
}

export function problem(error, { trouble, lang } = {}) {
  if (!(error instanceof Problem)) {
    const say = "this is a defect of ours";
    return { error: "broken", status: 500, ...(trouble ? { trouble, say: say + ", kept as trouble " + trouble } : { say }) };
  }
  return error.answer(lang);
}

export const isDiskFull = error => error?.code === "ENOSPC" || error?.code === "SQLITE_FULL" || (error?.errcode & 255) === 13;

export function diskAdvice(lang) {
  return lang === "zh" ? "服务器磁盘空间不足。请清理磁盘，运行 swarm server show 检查空间，重试前先核对上次操作的结果。"
    : "The server is short of disk space. Free some space, run swarm server show and check the last operation before retrying.";
}

export function errorBody(error, lang) {
  const codeLang = typeof lang === "object" ? lang?.lang : lang;
  const finish = body => (codeLang === "zh" && body.say ? { ...body, say: translateRefusal(body.say, codeLang) } : body);
  if (isDiskFull(error) || error.code === "full" && isDiskFull(error.cause)) {
    return { error: "full", status: errors.full.status, say: diskAdvice(codeLang), next: ["swarm server show"] };
  }
  const original = problem(error, { lang: codeLang });
  if (original.error !== "broken") {
    if (Number.isInteger(error.line)) {
      original.line = error.line;
      if (Array.isArray(error.rows)) original.rows = error.rows;
    }
    return finish(original);
  }
  if (error.code === "content.missing") {
    const digest = typeof error.digest === "string" && error.digest.length ? error.digest.slice(0, 8) + "…" : "unknown";
    return finish(problemOf("missing", "these contents are gone from every machine we can reach: {digest}", { digest }).answer());
  }
  if (error.status === 415) return finish({ status: 415, error: "usage", say: "send JSON" });
  if ([5, 6].includes(error.errcode & 255)) return finish({ status: 409, error: "clash", say: "the database is locked; retry later" });
  const code = error.error ?? error.code ?? (error.status === 404 ? "missing" : Object.keys(errors).find(k => errors[k].status === error.status));
  if (!Object.hasOwn(errors, code) || code === "broken") return finish(original);
  const result = { error: code, status: errors[code].status, say: error.say ?? error.message };
  for (const key of ["case", "line", "rows", "id", "next", "offset", "wait", "mode"]) if (error[key] !== undefined) result[key] = error[key];
  return finish(result);
}

export const exitCode = result => result?.error ? errors[result.error]?.exit ?? 9 : 0;
export const statusCode = result => result?.error ? errors[result.error]?.status ?? 500 : result?.held || result?.kept === true || result?.kept === 1 && Number.isSafeInteger(result.queued) ? 202 : 200;

const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export function tokens(text) {
  let units = 0;
  for (const ch of text) units += wide.test(ch) ? 12 : 5;
  return Math.ceil(units / 15);
}

function line(value) {
  return String(value ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, " ");
}

function cursor(row, cursorAfter) {
  const key = cursorAfter?.(row);
  if (!key || !/^[\w.~-]+$/.test(key)) fail("broken", "the list needs a continuation from the last row shown");
  return key;
}

export function rowLimit(value, fallback = 50, { coerce = true } = {}) {
  const n = value === undefined ? fallback
    : coerce ? (value === null || typeof value === "boolean" || (typeof value === "string" && !value.trim()) ? NaN : Number(value)) : value;
  if (!Number.isInteger(n) || n < 1 || n > 500) fail("usage", "--limit takes 1 to 500 rows");
  return n;
}

/** The reader supplies rows already ordered by its key and unique ID, with a window-bound cursor. */
export function page(rows, { cursorAfter, limit = 50 } = {}) {
  limit = rowLimit(limit, 50, { coerce: false });
  return { rows: rows.slice(0, limit), count: Math.min(1000, rows.length), ...(rows.length > 1000 && { more: true }),
    ...(rows.length > limit && { page: cursor(rows[limit - 1], cursorAfter) }) };
}

const timeField = /^(?:at|now|since|until|start|end|from|to|first|last|due|when|time|seen|expires|ends|opened|created|changed|finished|began|ended|closed|updated|sent|received|handed|solved|[a-z]+At)$/;
const timestamp = n => typeof n === "number" && n >= 1e12 && n < 1e13;
function describe(value, join = ", ", field) {
  if (timestamp(value) && timeField.test(field)) return clock(value);
  if (Array.isArray(value)) return value.map(v => describe(v)).join(", ");
  if (value == null || typeof value !== "object") return line(value);
  return Object.entries(value).flatMap(([key, v]) => {
    const text = describe(v, ", ", key);
    return text ? [line(key) + ": " + text] : [];
  }).join(join);
}

function summary(row) {
  if (row == null || typeof row !== "object") return describe(row);
  const fields = [row.id ?? row.key, row.state ?? row.status,
    row.title ?? row.name ?? row.subject ?? row.summary ?? row.text ?? row.say,
    row.who ?? row.by ?? row.owner ?? row.agent ?? row.person ?? row.zone,
    describe(row.when ?? row.at ?? row.changed ?? row.since, ", ", "when")];
  return fields.filter(v => v != null && v !== "").map(v => describe(v)).join("  ") || describe(row);
}

function cells(fn, row, lang) {
  if (!fn.row) {
    const text = summary(row);
    const safe = text.trimStart().startsWith("—") ? "| " + text : text;
    const chars = [...safe], short = chars.length > 120;
    return { columns: [short ? chars.slice(0, 119).join("") + "…" : safe], short };
  }
  let short = false;
  const values = fn.row(row, lang);
  const columns = values.map(v => {
    const text = timestamp(v) && Object.keys(row).some(k => timeField.test(k) && row[k] === v) ? clock(v) : describe(v);
    if (v !== row.title || text.length <= 80 || [...text].length <= 80) return text;
    short = true;
    return [...text].slice(0, 79).join("") + "…";
  });
  if (columns[0]?.trimStart().startsWith("—")) columns[0] = "| " + columns[0];
  return { columns, short };
}

const width = s => [...s].reduce((n, c) => n + (wide.test(c) ? 2 : 1), 0);
function rowsOf(lines, tty, color) {
  const widths = [];
  if (tty) for (const { columns } of lines) columns.forEach((s, i) => { widths[i] = Math.max(widths[i] ?? 0, width(s)); });
  return lines.map(({ columns }) => columns.map((s, i) => {
    const text = color && !i ? "\x1b[1m" + s + "\x1b[22m" : s;
    return tty && i + 1 < columns.length ? text + " ".repeat(widths[i] - width(s)) : text;
  }).join("  "));
}

const remarks = items => items.filter(Boolean).map(s => "— " + line(s).replace(/^— /, ""));
function needs(text) {
  fail("large", "the first item and its continuation need " + tokens(text) + " tokens; increase --room or use --json");
}

export const displayPage = /^r~[\w-]{22}(?:~([\w.~-]+))?$/;

// A display cut may occur inside a backend page. Resume within that page, after
// the visible key (including its occurrence for repeated values), not a row offset.
function resume(rows, form, command) {
  if (form.cursorAfter && !form.page) return { rows, after: i => cursor(rows[i], form.cursorAfter) };
  const keys = [], seen = new Map();
  function key(i) {
    for (let n = keys.length; n <= i; n++) {
      const r = rows[n], id = r?.id ?? r?.key ?? r?.name;
      const label = JSON.stringify(id == null ? r : [r.board, r.scope, id, r.v]);
      const occurrence = (seen.get(label) ?? 0) + 1;
      seen.set(label, occurrence);
      const tag = hash("sha256", JSON.stringify([form.scope, command, label, occurrence]), "base64url").slice(0, 22);
      keys.push("r~" + tag + (form.backend && /^[\w.~-]+$/.test(form.backend) ? "~" + form.backend : ""));
    }
    return keys[i];
  }
  if (!form.page) return { rows, after: key };
  const last = rows.findIndex((_, i) => key(i) === form.page);
  if (last < 0) fail("usage", "this page no longer matches; start the list again");
  return { rows: rows.slice(last + 1), after: i => key(last + 1 + i) };
}

function list(fn, answer, form, room, notes, command) {
  const { rows, after } = resume(answer.rows, form, command);
  const { count = answer.rows.length, more } = answer, order = answer.order ?? fn.order;
  const zh = form.lang === "zh";
  if (!rows.length) {
    const filter = command.match(/ --.*/)?.[0] ?? "";
    const emptyNote = zh
      ? "没有匹配的记录" + filter + "；可查看 swarm help " + (fn.name ?? "").replaceAll(".", " ")
      : "no " + (fn.read ?? "rows") + " match" + filter + "; try swarm help " + (fn.name ?? "").replaceAll(".", " ");
    const text = remarks([emptyNote, ...notes]).join("\n");
    if (tokens(text) > room) needs(text);
    return { text, emitted: [] };
  }
  const lines = rows.slice(0, form.limit ?? 50).map(r => cells(fn, r, form.lang));
  const plain = rowsOf(lines);
  let used = plain.reduce((cost, value) => cost + tokens(value + "\n"), 0);
  const tail = (shown, next) => {
    const total = Math.min(count, 1000) + (more || count > 1000 ? "+" : "");
    const nextCmd = command.replace(/ --page(?:=| )[\w.~-]+/, "") + " --page " + next;
    const note = next && (zh ? `已显示 ${shown} / ${total} 条；继续：${nextCmd}`
      : shown + " of " + total + (order ? ", " + order : "") + "; go on: " + nextCmd);
    return remarks([note, ...notes]);
  };
  for (let n = lines.length; n > 0; n--) {
    const next = n === rows.length ? answer.page : after(n - 1);
    const end = tail(n, next);
    if (used <= room && used + tokens(end.join("\n")) <= room + n) {
      const printed = form.tty ? rowsOf(lines.slice(0, n), true, !process.env.NO_COLOR && form.color !== false) : plain.slice(0, n);
      const text = [...printed, ...end].join("\n");
      if (tokens(text) <= room) return { text, emitted: rows.slice(0, n).filter((_, i) => !lines[i].short), ...(next && { page: next }) };
    }
    used -= tokens(plain[n - 1] + "\n");
  }
  const id = line(rows[0]?.id ?? rows[0]?.name ?? lines[0].columns[0]);
  const show = form.show?.(rows[0]) ?? "swarm " + fn.name.split(".")[0] + " show " + id;
  const next = rows.length > 1 ? after(0) : answer.page;
  const text = [id + "  …", ...remarks([(zh ? "已省略一条较长内容：" : "one item shortened: ") + show]), ...tail(1, next)].join("\n");
  if (tokens(text) > room) needs(text);
  return { text, emitted: [], ...(next && { page: next }) };
}

function proseList(fn, answer, form, room, notes, command) {
  const { rows, after } = resume(answer.rows, form, command);
  const { count = answer.rows.length, more } = answer, order = answer.order ?? fn.order, zh = form.lang === "zh";
  const tail = (shown, next) => {
    const total = Math.min(count, 1000) + (more || count > 1000 ? "+" : "");
    const nextCmd = command.replace(/ --page(?:=| )[\w.~-]+/, "") + " --page " + next;
    const note = next && (zh ? `已显示 ${shown} / ${total} 条；继续：${nextCmd}`
      : shown + " of " + total + (order ? ", " + order : "") + "; go on: " + nextCmd);
    return remarks([note, ...notes]);
  };
  if (!rows.length) return prose(fn, [], form, room, notes, command);
  const renderItems = items => String(fn.words(items, form.lang)).split(/\r\n?|\n/).map(s => {
    const safe = line(s);
    return safe.trimStart().startsWith("—") ? "| " + safe : safe;
  });
  for (let n = rows.length; n > 0; n--) {
    const next = n === rows.length ? answer.page : after(n - 1);
    const text = [...renderItems(rows.slice(0, n)), ...tail(n, next)].join("\n");
    if (tokens(text) <= room) return { text, emitted: rows.slice(0, n), ...(next && { page: next }) };
  }
  const first = rows[0];
  const rawId = first?.id ?? first?.name;
  const id = fn.name === "inbox" && rawId != null ? "#" + rawId : line(rawId ?? summary(first));
  const show = form.show?.(first) ?? (fn.name === "inbox" && rawId != null ? "swarm thread " + rawId : "swarm " + fn.name.split(".")[0] + " show " + id);
  const next = rows.length > 1 ? after(0) : answer.page;
  const text = [id + "  …", ...remarks([(zh ? "已省略一条较长内容：" : "one item shortened: ") + show]), ...tail(1, next)].join("\n");
  if (tokens(text) > room) needs(text);
  return { text, emitted: [], ...(next && { page: next }) };
}

function prose(fn, answer, form, room, notes, command) {
  const zh = form.lang === "zh";
  const raw = fn.words?.(answer, form.lang) ?? answer.say ?? answer.text ?? (typeof answer === "string" ? answer : describe(answer, "\n") || (zh ? "暂无内容。" : "Nothing to show."));
  const value = zh && !fn.words && raw === "done" ? "已完成。" : raw;
  const body = String(value).split(/\r\n?|\n/).map(s => {
    const safe = line(s);
    return safe.trimStart().startsWith("—") ? "| " + safe : safe;
  });
  const tail = remarks(notes);
  if (fn.name === "run" && !form.tty && body.length > 120) {
    for (let keep = 120; keep > 0; keep--) {
      const first = Math.ceil(keep / 3), last = keep - first;
      const note = "— " + (body.length - keep) + " lines left out: swarm run show " + line(answer.id) + " --log";
      const text = [...body.slice(0, first), note, ...body.slice(body.length - last), ...tail].join("\n");
      if (!form.room && !form.limit || tokens(text) <= room) return { text, emitted: [] };
      if (keep === 1) needs(text);
    }
  }
  const read = fn.name === "read", all = [...body, ...tail].join("\n");
  if (tokens(all) <= room && (!read || form.room || all.length <= 6000)) return { text: all, emitted: [answer] };
  const part = / --part(?:=| )(\d+)-(\d+)/;
  const from = Number(command.match(part)?.[1] ?? 1);
  const more = n => {
    if (fn.kind === "verb") {
      const hint = form.more ?? fn.more?.(answer);
      if (hint) return zh ? `— 已省略 ${body.length - n} 行；查看：${hint}` : `— ${body.length - n} lines left out; see: ${hint}`;
      return zh ? `— 已省略 ${body.length - n} 行` : "— " + (body.length - n) + " lines left out";
    }
    const next = read ? command.replace(part, "") + " --part " + (from + n) + "-" + (from + body.length - 1) : command + " --json";
    return zh ? `— 已省略 ${body.length - n} 行；继续：${next}` : "— " + (body.length - n) + " lines left out; go on: " + next;
  };
  const prefix = n => body.slice(0, n).join("\n").trimEnd();
  const show = n => [prefix(n), more(n), ...tail].filter(Boolean).join("\n");
  let lo = 0, hi = Math.min(body.length - 1, 3 * room);
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2);
    if (read && !form.room && prefix(n).length > 6000 || tokens(show(n)) > room) hi = n - 1;
    else lo = n;
  }
  if (read && !lo) needs(show(1));
  // Prefer a complete paragraph, but a multi-line first paragraph must still advance.
  for (let n = lo; n > 0; n--) if (!body[n] && prefix(n) && tokens(show(n)) <= room) {
    lo = n;
    break;
  }
  const text = show(lo);
  if (tokens(text) > room) needs(text);
  return { text, emitted: [] };
}

const signedCursor = s => /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/.test(s);

export function format(fn, answer, form = {}) {
  const name = (fn.name ?? "").replace(".", " "), command = form.command ?? "swarm " + name;
  const next = answer.next ? [answer.next].flat().filter(item => typeof item === "string" && !signedCursor(item)).slice(0, 2) : [];
  const aliasNote = form.alias && (form.lang === "zh" ? `${form.alias} 的正式命令为 ${name}` : form.alias + " is called " + name);
  const notes = [...next, aliasNote, ...form.remarks ?? []];
  if (!form.json && fn.remarks) notes.push(...fn.remarks(answer, form.lang));
  const listRows = Array.isArray(answer) ? answer : Array.isArray(answer.rows) ? answer.rows : undefined;
  const structuredWords = !Array.isArray(answer) && Boolean(fn.words) && !fn.row;
  const rows = structuredWords ? undefined : listRows;
  if (form.page && !rows) fail("usage", "this command has no list to continue");
  const room = form.room ?? (form.limit ? 10000 : rows ? 1500 : fn.kind === "verb" ? 300 : 3000);
  const output = form.json ? { text: JSON.stringify(answer), emitted: listRows ?? [answer] } :
    rows && (!fn.words || fn.row) ? list(fn, Array.isArray(answer) ? { rows } : answer, form, room, notes, command) :
      rows && fn.words ? proseList(fn, Array.isArray(answer) ? { rows } : answer, form, room, notes, command) :
        prose(fn, answer, form, room, notes, command);
  if (form.as || form.dry || form.preview || form.summary || answer.error) output.emitted = [];
  return output;
}
