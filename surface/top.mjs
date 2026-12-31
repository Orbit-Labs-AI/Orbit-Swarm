import acpHarnesses from "../harness/acp.json" with { type: "json" };
import models from "../harness/models.json" with { type: "json" };
import { stripVTControlCharacters } from "node:util";
import { SOCKET } from "../core/paths.mjs";
import { languageOf } from "../core/words.mjs";
import { amount, clock, money, span } from "../core/text.mjs";
import { localDayBounds } from "../core/clock.mjs";
import { attach } from "./attach.mjs";
import { connect } from "./client.mjs";

const tabs = ["agents", "tasks", "mail"], compact = m => m.cols < 80 || m.rows < 24;
const lists = [["agents", "sessions", "session", 400], ["tasks", "tasks", "task", 1000], ["mail", "messages", "message", 30], ["notices", "notices", "notice", 100]];
const text = (m, en, zh) => m.lang === "zh" ? zh : en;
const keyOf = item => String(item.name ?? item.id);
const localTitle = (m, s) => m.lang === "zh" && typeof s === "string"
  ? s.replace(/^Test of /, "测试：").replace(/^Brief of /, "任务说明：").replace(/^Handover of /, "交接：")
  : s;
const title = (m, row) => m.lang === "zh" && row?.zh || localTitle(m, row?.title);
const zhEvent = s => String(s ?? "")
  .replace(/^Round (\d+) of “(.+)” ended\.$/, (_, n, what) => `“${what.replace(/^Test of /, "测试：")}”第 ${n} 轮结束。`)
  .replace(/^(.+?) joined to work on “(.+)”\.$/, (_, who, what) => `${who} 开始参与“${what.replace(/^Test of /, "测试：")}”。`)
  .replace(/^(.+?) is working on “(.+)”\.$/, (_, who, what) => `${who} 正在处理“${what.replace(/^Test of /, "测试：")}”。`)
  .replace(/^(.+?) finished a turn\.$/, "$1 完成了一轮工作。")
  .replace(/^(.+?) closed the session\.$/, "$1 结束了会话。")
  .replace(/^(.+?) reopened the conversation\.$/, "$1 重新打开了对话。")
  .replace(/^(.+?) handed in “(.+)”\.$/, (_, who, what) => `${who} 交付了“${what.replace(/^Test of /, "测试：")}”。`)
  .replace(/^The hub returned “(.+)” for correction: (.+)\.$/, "调度服务退回了“$1”待修改：$2。")
  .replace(/^Some conditions are not met\.$/, "部分完成条件尚未满足。")
  .replace(/^Test of /, "测试：");
const short = name => name?.replace(/^([^.]+)(?:\.[\w.-]+)?(-t\d+)-(?:claude|codex|pi|agy|dsh|opencode|copilot|qwen|kimi|goose)(-\d+)?$/, "$1$2$3");
const age = (m, from) => !from ? "" : span(Math.max(0, m.now - from)).replace(/s$|min$|h$|days$/, unit =>
  text(m, unit, { s: "秒", min: "分", h: "小时", days: "天" }[unit]));
const visible = (m, row) => !m.zone || row.zone === m.zone || row.zone?.startsWith(m.zone + ".");
const active = row => ["working", "starting", "doing", "verify", "landing", "visited"].includes(row.state);
const ended = row => ["done", "closed", "dropped"].includes(row.state);
const offers = (m, name) => !m.commands || m.commands.has(name);
const labels = {
  starting: ["Starting","启动中"], working: ["Working","工作中"], idle: ["Idle","休息中"], held: ["On hold","已暂停"],
  blocked: ["Needs a person","需要你"], waiting: ["Waiting","等待中"], visited: ["In terminal","终端接管"], lost: ["Pane lost","终端已断开"],
  doing: ["In progress","进行中"], verify: ["In test","验证中"], ready: ["Ready","就绪"], landing: ["Landing","合入中"],
  done: ["Done","已完成"], dropped: ["Dropped","已撤回"], open: ["Open","待答复"], planned: ["Scheduled","已定时"],
  lead: ["Lead","主管"], coord: ["Coordinator","协调员"], build: ["Author","作者"], plan: ["Planner","规划者"],
  design: ["Designer","设计师"], docs: ["Writer","撰写者"], research: ["Researcher","研究者"], fix: ["Fixer","修复者"]
};
const label = (m, name) => labels[name]?.[+(m.lang === "zh")] ?? name;
const harness = {
  claude: "Claude Code", codex: "Codex", pi: "Pi", play: "Play",
  ...Object.fromEntries(acpHarnesses.map(({ id, name }) => [id, name]))
};

const clean = s => stripVTControlCharacters(String(s ?? "")).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
export const sanitizeTerminalText = input => clean(input).replace(/\s+/g, " ");
const segments = new Intl.Segmenter();
const wide = /[\p{Emoji_Presentation}\p{Regional_Indicator}\p{Ideographic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60\ufe0f\u20e3]/u;
function split(s, width) {
  if (/^[ -~]*$/.test(s)) return [s.slice(0, width), Math.max(0, width - s.length)];
  let left = width;
  for (const { index, segment } of segments.segment(s)) {
    const n = wide.test(segment) ? 2 : /^[\p{Mark}\p{Cf}]+$/u.test(segment) ? 0 : 1;
    if (n > left) return [s.slice(0, index), left];
    left -= n;
  }
  return [s, left];
}
function fit(s, width, right = false) {
  if (width < 1) return "";
  const full = clean(s);
  let [part, gap] = split(full, width);
  if (part.length < full.length) { [part, gap] = split(full, width - 1); part += "…"; }
  const spaces = " ".repeat(gap);
  return right ? spaces + part : part + spaces;
}
const colors = {
  blue: ["88d2fc","026faa",117,94], gold: ["e9c678","966d10",222,93], red: ["f66b71","b7162d",210,91],
  mark: ["e7ddc4","e7ddc4",223,93], soft: ["9ba6b6","535c6a",248,90], chosen: ["232a37","e9ebee",236,100]
};
function paint(m, s, tone, bg) {
  if (m.noColor || !tone && !bg) return s;
  const tint = name => {
    const [night, day, index, code] = colors[name], base = name === "chosen" ? "48;" : "38;";
    if (m.depth < 24) return m.depth >= 8 ? base + "5;" + index : code;
    return base + "2;" + (m.light ? day : night).match(/../g).map(c => parseInt(c, 16)).join(";");
  };
  const fg = tone === "bold" ? 1 : tone && tint(tone);
  return "\x1b[" + [fg, bg && tint("chosen")].filter(Boolean).join(";") + "m" + s + "\x1b[0m";
}

export function createTopModel({ zone, tab = "agents", cols = 100, rows = 30, noColor, lang = "en", depth = 24, light } = {}) {
  return { tab, zone, cols, rows, noColor, lang, depth, light, filter: "", mode: "normal", input: "", selectedIndex: 0, statusNote: "",
    seq: 0, now: Date.now(), names: {}, events: [], counts: {}, ...Object.fromEntries(lists.map(([key]) => [key, new Map()])) };
}
const items = m => {
  const q = m.filter.trim().toLowerCase();
  return [...m[m.tab].values()].filter(r => visible(m, r) && (!q ||
    [r.name, r.id, r.n && "T" + r.n, r.zone, r.state, r.title, r.zh, r.text, r.from, r.owner, r.model, r.harness].join(" ").toLowerCase().includes(q)));
};
function clamp(m) { m.selectedIndex = Math.max(0, Math.min(m.selectedIndex, items(m).length - 1)); return m; }
function request(m, ask) {
  let op;
  try { if (ask.detail) op = JSON.parse(ask.detail); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  if (op?.executable && Array.isArray(op.argv)) return text(m, "Wants to run ", "请求运行 ") + [op.executable, ...op.argv].join(" ");
  return ask.what === "permission" ? text(m, "Waiting for permission", "等待授权") : ask.what;
}
export function applySnapshot(m, snap) {
  for (const [key, field, , limit] of lists) m[key] = new Map((snap[field] ?? []).slice(0, limit).map(r => [keyOf(r), r]));
  for (const ask of snap.asks ?? []) {
    const r = m.agents.get(ask.session);
    if (r && r.shift === ask.shift && (!r.ask || r.ask.id === ask.id)) m.agents.set(r.name, { ...r, ask });
  }
  return clamp(Object.assign(m, { seq: snap.seq, now: snap.now ?? Date.now(), version: snap.version ?? m.version,
    title: snap.boardTitle, names: snap.names ?? {}, lang: snap.userLanguage ?? m.lang, counts: snap.counts ?? {},
    todayCost: snap.todayCost, events: snap.events ?? [], machines: snap.machines?.length || 1, detail: null, loading: null }));
}
export function applyPatch(m, patch) {
  m.changed = false; m.seq = patch.seq ?? m.seq;
  m.now = patch.at ?? patch.events?.at(-1)?.at ?? m.now;
  for (const [ref, row] of Object.entries(patch.rows ?? {})) {
    const i = ref.indexOf("/"), spec = lists.find(([, , kind]) => kind === ref.slice(0, i));
    if (!spec) continue;
    m.changed = true;
    const [tab, , , limit] = spec, list = m[tab], key = ref.slice(i + 1), old = list.get(key);
    if (tab === "agents" && m.todayCost != null && row?.cost != null) m.todayCost += row.cost - (old?.cost ?? 0);
    if (!row || row.ended || tab === "notices" && !["open", "back"].includes(row.state)) list.delete(key);
    else list.set(key, row);
    if (list.size > limit) list.delete(list.keys().next().value);
  }
  if (patch.events?.length) m.events = [...m.events, ...patch.events].slice(-200);
  return m.changed ? clamp(m) : m;
}
const redraw = { type: "redraw" }, noop = { type: "noop" };
const command = (verb, input) => ({ type: "command", verb, input });
const same = (a, b) => a && b && a.name === b.name && a.shift === b.shift;
const rejected = m => { m.statusNote = text(m, "The request or session changed; refreshed without acting.", "请示或会话已变更，已刷新，未执行操作。"); return redraw; };
function keys(m, row) {
  const hold = row?.state !== "held", ask = row?.ask;
  const can = choice => !!ask?.id && (!ask.choices || ask.choices.includes(choice));
  const actions = m.tab === "agents" && row ? [
    ["Enter","sit in","进入","attach"], ["a","allow","允许一次","agent.allow",can("once")],
    ["s","session","本次会话","agent.allow",can("session")], ["n","refuse","拒绝","agent.refuse",can("no")],
    ["m","write","写信","say"], hold ? ["p","pause","暂停","agent.hold"] : ["p","resume","继续","agent.go"]
  ] : [];
  return [...actions.filter(([, , , verb, enabled = true]) => enabled && offers(m, verb)),
    ["/","search","搜索"], ["Tab","next","切换"], ["?","keys","按键"], ["q","leave","退出"]];
}
export function handleTopKey(m, key) {
  if (key === "\x03" || key === "q" && m.mode === "normal") return { type: "quit" };
  const selected = items(m)[m.selectedIndex], agent = m.tab === "agents" && selected;
  if (m.mode !== "normal") {
    const done = key === "\r" || key === "\n", cancel = key === "\x1b";
    if (key === "\x7f" || key === "\b") m.input = m.input.slice(0, segments.segment(m.input).containing(m.input.length - 1)?.index ?? 0);
    else if (cancel) m.input = "";
    else if (!done && !/[\x00-\x1f\x7f-\x9f]/.test(key)) m.input += key;
    if (m.mode === "filter") { m.filter = m.input; m.selectedIndex = 0; }
    if (!done && !cancel) return redraw;
    const message = m.mode === "compose" && m.input.trim();
    m.mode = "normal"; m.input = "";
    return !message ? redraw : same(m.recipient, agent) ? command("say", { to: ["@" + agent.name], text: message }) : rejected(m);
  }
  key = ({ r: "m", "\r": "Enter", "\n": "Enter", "\x1b[A": "k", "\x1b[B": "j" })[key] ?? key;
  if (key === "\t" || /^[123]$/.test(key)) {
    m.tab = tabs[key === "\t" ? (tabs.indexOf(m.tab) + 1) % 3 : Number(key) - 1]; m.selectedIndex = 0;
  } else if (key === "j" || key === "k") { m.selectedIndex += key === "j" ? 1 : -1; clamp(m); }
  else if (key === "/" || key === "\x1b") { m.mode = key === "/" ? "filter" : "normal"; m.input = m.filter = key === "/" ? m.filter : ""; }
  else if (key === "?") m.help = !m.help;
  else {
    if (/^[asn]$/.test(key) && m.displayed && (!same(m.shown, agent) || agent.ask?.id !== m.displayed)) return rejected(m);
    if (!agent || !keys(m, m.shown).some(([k]) => k === key)) return noop;
    if (!same(m.shown, agent)) return rejected(m);
    if (key === "Enter") return { type: "attach", name: agent.name };
    if (key === "p") return command(agent.state === "held" ? "agent.go" : "agent.hold", { names: [agent.name] });
    if (key === "m") { m.mode = "compose"; m.recipient = agent; }
    else if (m.displayed) return command(key === "n" ? "agent.refuse" : "agent.allow",
      { name: agent.name, ask: String(m.displayed), ...key !== "n" && { for: key === "a" ? "once" : "session" } });
  }
  m.statusNote = ""; return redraw;
}

function line(m, row, cols, selected) {
  const { tab } = m, agent = tab === "agents", msg = tab === "mail", name = msg ? "#" + row.id : agent ? short(row.name) : row.n ? "T" + row.n : row.id;
  const waiting = row.ask?.id || row.state === "blocked" || msg && row.urgent && !ended(row);
  const [sign, tone] = waiting ? ["◆", "red"] : ended(row) ? ["✓", "gold"] : active(row) ? ["●", "blue"] : ["○", "soft"];
  const info = agent ? row.ask ? request(m, row.ask) :
    row.state === "idle" && row.moved ? clock(row.moved, m.now) + text(m, "  Resting", "  开始休息") :
    title(m, m.tasks.get(row.task)) || title(m, row) || row.step || row.note :
    msg ? short(row.from ?? row.sender) + "  " + (row.text ?? "") : title(m, row);
  const wide = cols >= 100, w = Math.min(agent ? wide ? 16 : 12 : 8, Math.floor(cols / 5));
  const extra = cols < 80 ? [] : agent ? [[models[row.model]?.name ?? row.model ?? harness[row.harness], 16], [age(m, row.since), 10],
    ...wide ? [[row.context == null ? "" : Math.round(row.context) + "%", 7], [row.cost == null ? "" : money(row.cost), 10]] : []] :
    msg ? [[row.zone, 16], [row.at && clock(row.at, m.now), 12]] :
    [[label(m, row.state), 14], [short(row.owner), 16], ...wide ? [[row.zone, 18]] : []];
  const body = cols - 4 - w - extra.reduce((n, [, size]) => n + size, 0);
  const part = (s, color) => paint(m, s, color, selected);
  return part((selected && m.noColor ? "›" : " ") + sign + " ", tone) + part(fit(name, w - 1) + " ", selected && "bold") +
    part(fit(info || label(m, row.state), body)) + extra.map(([s, n]) => part(" " + fit(s, n - 1, true), "soft")).join("") + part(" ");
}

function details(m, row, size) {
  const agent = m.tab === "agents", msg = m.tab === "mail", w = m.cols - 2;
  const detail = m.detail?.row === row ? m.detail.value : null, task = agent ? m.tasks.get(row.task) : row;
  const head = msg ? ["#" + row.id, row.from, row.to?.join(", ")] : agent ?
    [row.name, row.role === "verify" ? text(m, "Tester", "测试者") : label(m, row.role), harness[row.harness] ?? row.harness] :
    [row.n ? "T" + row.n : row.id, label(m, row.state), row.owner];
  const out = [paint(m, fit([...head, title(m, m.names["zone/" + row.zone]) || row.zone].filter(Boolean).join("   ·   "), w), "bold")];
  function paragraph(value) {
    let s = sanitizeTerminalText(value);
    while (s && out.length < size) { const [part] = split(s, w); out.push(part); s = s.slice(part.length).trimStart(); }
  }
  if (msg) for (const part of String(detail?.text ?? row.text ?? "").split("\n")) paragraph(part);
  else if (agent) {
    const pct = Math.min(100, Math.max(0, Math.round(row.context))), n = Math.round(pct / 4);
    const tokens = detail?.tokens ?? (row.input + row.output + row.read + row.write);
    const stats = [Number.isFinite(pct) && pct + text(m, "% of its context", "% 上下文占用"), tokens && amount(tokens) + text(m, " tokens", " 个 Token"),
      row.turns && row.turns + text(m, " turns", " 轮"), task?.round && text(m, "round ", "第 ") + task.round + text(m, "", " 轮")];
    const bar = Number.isFinite(pct) ? paint(m, "━".repeat(n), "blue") + paint(m, "─".repeat(25 - n), "soft") + "  " : "";
    if (bar || stats.some(Boolean)) out.push(bar + fit(stats.filter(Boolean).join("   "), w - (bar ? 27 : 0)));
    if (task) paragraph((task.n ? "T" + task.n : task.id) + "   " + title(m, task));
    else if (row.title) paragraph(title(m, row));
    if (row.ask) paragraph(text(m, "Request ", "请示 ") + row.ask.id + "  " + request(m, row.ask));
    if (row.step || row.note && row.note !== row.title) paragraph(row.step || row.note);
    if (row.since) out.push(paint(m, clock(row.since, m.now) + "  " + text(m, "Started", "开始工作"), "soft"));
  } else {
    paragraph(title(m, row));
    paragraph(detail?.why ?? row.why);
    const spec = (detail ?? row).spec;
    for (const c of spec?.done ?? []) paragraph("· " + (c.text ?? c.title ?? c));
    for (const c of spec?.sheet?.conditions ?? []) paragraph("· " + [c.command || c.name, c.rule].filter(Boolean).join("   "));
    for (const child of detail?.related ?? []) if (out.length < size && detail.children?.includes(child.id))
      out.push(paint(m, ended(child) ? "✓ " : active(child) ? "● " : "○ ", ended(child) ? "gold" : active(child) ? "blue" : "soft") + fit("T" + child.n + "  " + title(m, child), w - 2));
  }
  if (!msg && out.length < size) {
    const ref = (agent ? "session/" : "task/") + keyOf(row);
    const history = row.steps ?? detail?.facts ?? detail?.history ?? m.events.filter(e => e.ref === ref).reverse();
    for (const e of history.filter(e => !e.routine && (typeof e === "string" || e.text || e.title)).slice(out.length - size)) {
      const when = e.at ? clock(e.at, m.now) + "  " : "";
      const words = typeof e === "string" ? e : e.text ?? e.title;
      out.push(paint(m, when, "soft") + fit(m.lang === "zh" ? zhEvent(words) : words, w - when.length));
    }
  }
  return out.slice(0, size).map(s => " " + s);
}

export function renderTopFrame(m) {
  const { cols, rows, selectedIndex: i, tab } = m, small = compact(m), w = Math.max(1, cols - 2);
  const list = items(m), row = list[i], people = [...m.agents.values()].filter(s => visible(m, s));
  m.selected = row; m.shown = tab === "agents" && row;
  m.displayed = m.shown?.ask?.id;
  const requests = [...m.notices.values()].filter(n => n.form !== "read" && ["open", "back"].includes(n.state) && !n.queued && !(n.rest > m.now) && visible(m, n));
  const waiting = requests.length + people.filter(s => s.ask && !requests.some(n => n.type === "permission" && n.source === "session/" + s.name)).length;
  const open = m.counts.tasks?.open ?? [...m.tasks.values()].filter(t => !ended(t) && visible(m, t)).length;
  const summary = [people.filter(active).length + text(m, " at work", " 工作中"), open + text(m, " open", " 未完成"),
    m.todayCost != null && text(m, money(m.todayCost) + " today", "今日 " + money(m.todayCost))].filter(Boolean).join("   ");
  const waits = waiting ? waiting + text(m, waiting === 1 ? " waits for you   " : " wait for you   ", " 等你处理   ") : "";
  const left = small ? w : split(waits + summary, w)[1];
  const out = [" " + paint(m, "O ", "mark") + paint(m, fit(m.title || "Orbit Swarm", left - 2), "bold") +
    (small ? "" : paint(m, waits, "red") + summary)];
  const counts = [people.length, m.counts.tasks?.open ?? m.tasks.size, m.counts.messages ?? m.mail.size];
  const names = text(m, ["Agents", "Tasks", "Messages"], ["Agent", "任务", "消息"]);
  const rail = tabs.map((t, j) => paint(m, (m.noColor && t === tab ? "›" : "") + names[j] + " " + counts[j], t === tab ? "blue" : "soft"));
  const bar = " " + rail.join("   ") + (m.filter && "   /" + fit(m.filter, w - 43));
  out.push(...(small ? [cols < 44 ? " " + fit(names[tabs.indexOf(tab)] + " " + list.length, w) : bar] : ["", bar, ""]));
  const room = Math.max(1, rows - out.length - 2), height = small ? room : Math.min(list.length || 1, Math.ceil(room * 0.6));
  const start = Math.max(0, i - height + 1);
  for (const r of list.slice(start, start + height)) out.push(line(m, r, cols, r === row));
  if (!row) out.push(" " + fit(text(m, "Nothing here.", "这里暂无内容。"), w));
  if (!small && row) out.push("", ...details(m, row, room - height - 1));
  while (out.length < rows - 2) out.push("");
  const guide = text(m, "j/k move    1 2 3 choose list    Esc clear    Ctrl-C leave", "j/k 移动    1 2 3 切换列表    Esc 清除    Ctrl-C 退出") + (m.version ? "    v" + m.version : "");
  const note = requests.find(n => !m.displayed && (n.type !== "permission" || !people.some(s => s.ask && n.source === "session/" + s.name)));
  out.push(" " + fit(m.help ? guide : m.statusNote || (note && "N" + note.id + "  " + note.title + "   ·   swarm notice show N" + note.id), w));
  const input = m.mode === "compose" ? text(m, "To ", "发给 ") + "@" + m.recipient.name + "  " : "/ ";
  const actions = keys(m, row).map(([k, en, zh]) => small ? k : k + " " + text(m, en, zh));
  const footer = actions.join(cols >= 110 ? "   " : !small && actions.length > 7 ? " " : "  ");
  out.push(" " + paint(m, fit(m.mode === "normal" ? footer : input + m.input + "_", w), "soft"));
  return "\x1b[2J\x1b[H" + out.join("\r\n");
}

export async function runTop({ socket = SOCKET, zone, tab, stdin = process.stdin, stdout = process.stdout,
  client, runAttach = attach, env = process.env, frameMs = 50 } = {}) {
  client ??= await connect({ door: socket, timeout: 4000 });
  const locale = env.SWARM_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG, depth = stdout.getColorDepth?.(env) ?? 4;
  const m = createTopModel({ zone, tab, depth, noColor: !!env.NO_COLOR || depth < 4, light: /;1[1-5]$/.test(env.COLORFGBG), lang: languageOf(env) });
  const commands = client.table?.functions ?? [], raw = !!stdin.isRaw, signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (commands.length) m.commands = new Set(commands.map(f => f.name));
  const { promise: done, resolve, reject } = Promise.withResolvers();
  let timer, closed = false, active = false, last = -Infinity;
  async function refresh() {
    const snap = await client.read("boot", { zone });
    if (snap.owner && m.commands?.has("agent.asks")) snap.asks = await client.read("asks");
    if (snap.owner && m.commands?.has("stats.show")) {
      const setting = async words => (await client.read("settings", { words })).rows.find(r => r.name === words)?.value;
      if (!locale) snap.userLanguage = await setting("userLanguage");
      const { since: from } = localDayBounds(snap.now, await setting("tz"));
      snap.todayCost = (await client.read("figures", { names: "usage", zone, from })).total.cost;
    }
    applySnapshot(m, snap);
  }
  function draw() {
    timer = null; last = performance.now();
    stdout.write(renderTopFrame(m));
    const row = m.selected, kind = lists[tabs.indexOf(m.tab)][2];
    if (!row || m.loading === row || !commands.some(f => f.read === kind) || compact(m)) return;
    m.loading = row;
    const query = kind === "session" && offers(m, "agent.said") ? client.read("said", { id: row.name, limit: 20 }) :
      client.read(kind, kind === "message" ? { n: row.id } : { id: keyOf(row) });
    query.then(value => { if (m.loading === row) { m.detail = { row, value }; schedule(); } },
      error => { if (m.loading === row) { m.statusNote = error.message; schedule(); } });
  }
  function schedule() {
    if (!active || timer) return;
    const delay = last + frameMs - performance.now();
    if (delay > 0) timer = setTimeout(draw, delay); else draw();
  }
  function resize() { m.cols = stdout.columns || 80; m.rows = stdout.rows || 24; schedule(); }
  function screen(on) {
    if (active === on || closed && on) return;
    active = on; clearTimeout(timer); timer = null;
    if (stdin.isTTY) stdin.setRawMode(on || raw);
    stdout.write(on ? "\x1b[?1049h\x1b[?25l" : "\x1b[?25h\x1b[?1049l");
    if (on) { stdin.resume(); resize(); } else stdin.pause();
  }
  function close(error) {
    if (closed) return;
    closed = true; screen(false);
    for (const signal of signals) process.off(signal, close);
    stdin.off("data", input); stdout.off("resize", resize); client.close();
    if (error instanceof Error) reject(error); else resolve({ ok: true });
  }
  async function input(chunk) {
    if (!active) return;
    const action = handleTopKey(m, chunk.toString("utf8"));
    if (action.type === "quit") return close();
    if (action.type === "noop") return;
    try {
      if (action.type === "command") { await client.do(action.verb, action.input); m.statusNote = text(m, "Done.", "已执行。"); }
      if (action.type === "attach") { screen(false); try { await runAttach(client, { name: action.name }); } finally { screen(true); } }
    } catch (error) { m.statusNote = error.message; }
    schedule();
  }
  async function follow() {
    let reset = true;
    while (reset && !closed) {
      reset = false;
      for await (const patch of client.follow({ zone, rows: true, since: m.seq })) {
        if (patch.reset) { reset = true; await refresh(); schedule(); }
        else if (applyPatch(m, patch).changed) schedule();
      }
    }
  }
  try {
    await refresh();
    stdin.on("data", input); stdout.on("resize", resize);
    for (const signal of signals) process.on(signal, close);
    screen(true);
    follow().catch(close);
  } catch (error) { close(); throw error; }
  return { model: m, done, close };
}
