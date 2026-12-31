import { bars, columns, curves, heat, key as keyOf, set, still, valid } from "./chart.js";
import { fleetView } from "./fleet-view.js";
import { h } from "./dom.js";
import { family, MODELS } from "./icons.js";
import { signed } from "./legend.js";
import { inner } from "./pane.js";
import { amounts, clusterChoice, zoneChoice } from "./parted.js";
import { blank, empty, group, opening, pick, select, tabs, zoneName } from "./parts.js";
import { refine } from "./route.js";
import { progress } from "./scale.js";
import { language, learn, t } from "./say.js";
import { isPast, isWork, present, slice, state, use } from "./store.js";
import { CLASS } from "./trouble-page.js";
import { typeName } from "./types.js";
import { amount, clock, count, day, MESSAGE, money, percent, machineName, ROLE, some, span } from "./words.js";

learn({
  Statistics: "统计", Flow: "进度", "Tokens and value": "用量与费用", Models: "模型", "Machines and troubles": "机器与故障", "1 h": "1小时", "6 h": "6小时", "24 h": "24小时", "7 days": "7天", All: "全部", "Time range": "时间范围", "Selected time": "选定时段",
  "Split by": "分组", "Not split": "不分组", None: "无", "By zone": "按分区", "By model": "按模型", "By role": "按角色", "By machine": "按机器", "By account": "按账户", Other: "其他", "Not recorded": "未记录",
  "Statistics are unavailable.": "暂时无法读取统计数据。", "No observations in this interval.": "该时段暂无记录。", "Nothing to count yet": "暂无统计", "The first finished task, message and test begin the pictures here.": "第一个任务完成、第一条消息发出或第一次测试之后，图表从这里开始。",
  "Compared with the previous {span}": "与前{span}相比", "No change": "持平", "Each point covers {span}; drag to zoom.": "每点代表{span}，拖动可放大。", "It rests on {n} records.": "依据 {n} 条记录。", "Between {low} and {high} with 95% certainty.": "95% 的把握在{low}到{high}之间。", "no price known for {n} answers": "{n} 次回答价格未知",
  "Tasks finished": "任务完成", "Passed first time": "一次通过", "Time to finish": "完成用时", "Agents at work": "工作中的 Agent", "Where the time goes": "用时构成", Rounds: "轮次", "API value": "等效 API 金额", "Tokens used": "Token用量", "Cache hits": "缓存命中率", "Value per task": "每任务等效 API 金额", "Full contexts": "上下文占用",
  "Messages sent": "消息", "Questions answered": "提问得到回答", "Time to read": "送达与阅读", "Messages held back": "拦下的消息", "Missed by the checks": "漏拦", "Machine load": "机器负载", Troubles: "故障", "New troubles": "新增故障", "Time to mend": "修复用时",
  Total: "总数", Finished: "已完成", Reopened: "重新打开", Dropped: "已取消", Working: "工作中", Waits: "等待", Blocked: "受阻", Idle: "空闲", Input: "输入", "Read from cache": "读取缓存", "Written to cache": "写入缓存", Output: "输出", Median: "中位数", "95% within": "95%以内",
  "Finished by zone": "各分区完成情况", "Value by zone": "各分区等效 API 金额", "Messages by zone": "各分区消息", "Troubles by zone": "各分区故障", "Most at {clock}: {n}": "最忙 {clock}，{n}", "Modules and requests": "模块与需求", "Unfinished tasks": "未完成的任务", "Models compared": "模型对比", "Who tests how well": "测试员对比", "Zones compared": "分区对比",
  Checks: "检查", "By kind of message": "按消息类型", "{n} rounds": "{n} 轮", "1 round": "1 轮", "{n} more": "另有 {n} 项",
});

/** What a figure says, for whoever rests on its name. */
const TIPS = {
  accepted: "Tasks that were finished in this time, without those that were reopened. The dashed line is all there was to do: what was open when this time began, and what has come in since. The room between the two is still open.", first: "Of the tasks that somebody judged, the share that passed without a round because of a fault.", flow: "From the wish to the main line, with every wait and every round.",
  agents: "How many agents were there on average, by what they were doing.", rounds: "How many rounds a task took because of a fault.", cost: "Estimated US dollars at API prices, not the bill of a subscription.", tokens: "What models read and wrote. What comes from the cache costs a tenth.", hit: "Of all that models read, the share that came from the cache.",
  "cost.task": "What was spent in this time for each task that was accepted in it.", context: "How full the contexts were with each answer. Full ones answer worse and cost more.", messages: "Messages sent; a message to three readers makes three letters.", answers: "Of the questions that were closed, the share that got an answer.",
  delivery: "From sending until an agent had read it.", guard: "Messages held back for each thousand that were checked.", missed: "What later turned out to belong held back, in samples that were looked through.", load: "Processor and memory in use on each machine.", faults: "Troubles opened in this time, by what broke.", mended: "From the first sign of a trouble until it was over.",
};
learn({
  "Tasks that were finished in this time, without those that were reopened. The dashed line is all there was to do: what was open when this time began, and what has come in since. The room between the two is still open.": "这段时间完成的任务，已扣除重新打开的。虚线是要做的总数：开始时尚未完成的，加上其后新增的。两条线之间就是仍未完成的。", "{n} of them came in during this time.": "其中{n}个是这段时间新增的。", "Of the tasks that somebody judged, the share that passed without a round because of a fault.": "经过验证的任务中，没有因缺陷返工就通过的比例。", "From the wish to the main line, with every wait and every round.": "从提出到合入主线，包含全部等待与返工。", "How long a finished task took on average, by what it was doing or waiting for.": "一个完成的任务平均用了多久，按它在做什么或等什么划分。",
  "How many agents were there on average, by what they were doing.": "平均有多少 Agent，按它们当时的状态划分。", "How many rounds a task took because of a fault.": "一个任务因缺陷经过了几轮。", "Estimated US dollars at API prices, not the bill of a subscription.": "按 API 价格估算的美元金额，不是订阅账单。", "What models read and wrote. What comes from the cache costs a tenth.": "模型读入与写出的总量，来自缓存的部分只需十分之一的费用。",
  "Of all that models read, the share that came from the cache.": "模型读入的内容中来自缓存的比例。", "What was spent in this time for each task that was accepted in it.": "这段时间的花费，平均到其间通过的每个任务。", "How full the contexts were with each answer. Full ones answer worse and cost more.": "每次回答时上下文用了多少。越满，回答越差，费用越高。",
  "Messages sent; a message to three readers makes three letters.": "发出的消息；发给三个收件人的一条消息算三份。", "Of the questions that were closed, the share that got an answer.": "已结束的提问中得到回答的比例。", "From sending until an agent had read it.": "从发出到 Agent 读到的时间。", "Messages held back for each thousand that were checked.": "每检查一千条消息拦下多少条。",
  "What later turned out to belong held back, in samples that were looked through.": "抽查中发现本应拦下的内容。", "Processor and memory in use on each machine.": "每台机器的处理器与内存占用。", "Troubles opened in this time, by what broke.": "这段时间出现的故障，按原因归类。", "From the first sign of a trouble until it was over.": "从故障首次出现到结束的时间。",
});

/** With fewer readings than this there is nothing to see in a picture: the figure alone says it. */
const FEW = 3;
const HOUR = 3_600_000, DAY = 24 * HOUR, STEP = { quarter: HOUR / 4, hour: HOUR, day: DAY, week: 7 * DAY }, MOST = 8, PARTS = 8;
const tone = (name) => "var(--" + name + ")", mixed = (name, share, other = "ground") => "color-mix(in srgb, var(--" + name + ") " + share + "%, var(--" + other + "))";
const decimal = (n) => (n > 0 && n < 0.01 ? "<0.01" : n < 10 ? String(+n.toFixed(1)) : count(n)), FORMAT = { count, share: percent, ms: span, dollar: money, tokens: (n) => (n >= 10_000 ? amount(n) : count(n)), agents: decimal, rounds: decimal };
const formatOf = (unit) => FORMAT[unit] ?? decimal, num = (value) => (value === null || value === undefined ? null : Number(value));
const said = (one, fallback) => (language() === "zh" && one.zh) || one.title || fallback;

/** What each view shows, in its order, first what always has a course. A figure draws itself from its form; here stands only which ones, and by what a view is split of itself. */
const VIEWS = {
  flow: { name: "Flow", shows: ["accepted", "flow", "agents", "flow/parts", "first", "rounds"], tables: ["modules", "open"], zones: ["accepted", "Finished by zone", "good"] },
  tokens: { name: "Tokens and value", shows: ["cost", "tokens", "hit", "context", "cost.task"], tables: [], zones: ["cost", "Value by zone", "ai"] },
  models: { name: "Models", by: "model", shows: ["agents", "cost", "tokens", "first", "flow", "hit"], tables: ["models", "testers"] },
  talk: { name: "Talk", shows: ["messages", "delivery", "answers", "guard", "missed"], tables: ["messages"], zones: ["messages", "Messages by zone", "ai"] },
  machines: { name: "Machines and troubles", shows: ["load", "faults", "mended"], tables: ["checks"], zones: ["faults", "Troubles by zone", "bad"] },
};
/** What is particular to a figure: its name on the page, the place AT which one finds what it counts when the hub names none, how its values become a picture, what its lines are called and how they look. What isn't here is drawn all the same, with the names that the hub gives. */
const LOOKS = {
  accepted: { title: "Tasks finished", adds: true, lines: { accepted: ["Finished", tone("good")], added: ["Total", tone("soft")] }, main: "accepted" }, first: { title: "Passed first time", fixed: 1, lines: { all: ["Passed first time", tone("good")] } },
  flow: { title: "Time to finish", shape: "band", lines: { half: ["Median", tone("ai")], p95: ["95% within", tone("ai-pale")] }, main: "half", parts: "Where the time goes", partsTip: "How long a finished task took on average, by what it was doing or waiting for." }, rounds: { title: "Rounds", nameOf: (key) => (key === "1" ? t("1 round") : t("{n} rounds", { n: key })), tone: tone("good") },
  agents: { title: "Agents at work", at: "team", lines: { working: ["Working", tone("ai")], waiting: ["Waits", tone("warn")], blocked: ["Blocked", tone("bad")], idle: ["Idle", mixed("soft", 45)] } }, cost: { title: "API value", at: "team?who=all", lines: { all: ["API value", tone("ai")] } },
  tokens: { title: "Tokens used", at: "team?who=all", lines: { read: ["Read from cache", mixed("soft", 45)], input: ["Input", tone("ai")], write: ["Written to cache", tone("ai-pale")], output: ["Output", tone("good")] } }, hit: { title: "Cache hits", at: "team?who=all", fixed: 1, lines: { all: ["Cache hits", tone("ai")] } },
  "cost.task": { title: "Value per task", at: "tasks?only=done" }, context: { title: "Full contexts", at: "team" }, messages: { title: "Messages sent", table: "By kind of message", nameOf: (key) => MESSAGE[key] ?? typeName("message", key) }, answers: { title: "Questions answered", fixed: 1, lines: { all: ["Questions answered", tone("ai")] } },
  delivery: { title: "Time to read", at: "messages", shape: "band", lines: { half: ["Median", tone("ai")], p95: ["95% within", tone("ai-pale")] }, main: "half" }, guard: { title: "Messages held back", at: "messages?tab=held" }, missed: { title: "Missed by the checks" }, load: { title: "Machine load", at: "operations?show=machines", fixed: 1, nameOf: (key) => machineName(key) }, faults: { title: "New troubles", nameOf: (key) => CLASS[key] ?? key, tones: ["bad"] }, mended: { title: "Time to mend" },
  modules: { title: "Modules and requests" }, open: { title: "Unfinished tasks", isPlain: true }, models: { title: "Models compared", heads: { standardized: "Same-mix pass rate", hours: "Hours at work" } }, testers: { title: "Who tests how well" }, checks: { title: "Checks" },
};
/** Kinds of messages in the colors that such things have everywhere: a question waits, a result is done, an answer is at work. */
const KINDS = { result: tone("good"), answer: tone("ai"), decision: tone("series-1"), question: tone("warn"), notice: tone("ai-pale"), note: mixed("soft", 45) };
const modelOf = (id) => Object.keys(MODELS).find((key) => key === id || MODELS[key].id === id);

function splitName(key, by, title) {
  if (key === "other") return t("Other");
  if (!key || key === "unknown") return t(by === "zone" ? "Whole swarm" : "Not recorded");
  if (by === "model") return MODELS[modelOf(key)]?.name ?? title ?? key;
  if (by === "role") return ROLE[key] ?? key;
  if (by === "machine") return machineName(key);
  return by === "zone" ? zoneName(key) : title ?? key;
}
/** Who has which color: the largest parts, in an order that doesn't change with the numbers, and one gray for all others. Models have colors of their own. */
export function colorsOf(keys, by, titles = []) {
  const order = Object.keys(MODELS), named = keys.filter((key) => key !== "other").slice(0, PARTS), looks = new Map(), sorted = by === "model" ? named.toSorted((a, b) => order.indexOf(modelOf(a)) - order.indexOf(modelOf(b))) : named.toSorted();
  for (const key of sorted) looks.set(key, { key, name: splitName(key, by, titles[keys.indexOf(key)]), tone: tone(by === "model" && modelOf(key) ? modelOf(key) : "series-" + (1 + looks.size)), dash: "", sign: "line/stats-" + by + "-" + encodeURIComponent(key) });
  if (keys.length > looks.size) looks.set("other", { key: "other", name: t("Other"), tone: tone("soft"), dash: "1 5", sign: "line/stats-other" });
  return looks;
}
/** What was finished adds up, and above it stands all that there was to do, so what lies between the two LINES of a picture is what is still open. */
function toDo(shown, lines, format) {
  const line = (key) => lines.find((one) => one.key === key), finished = line("done").points, all = line("open").points.map((n, i) => n + finished[i]), came = line("added").value;
  return shown.map((one) => (one.key === "added" ? { ...one, values: all, note: format(all.at(-1)), tip: t("{n} of them came in during this time.", { n: count(came) }) } : { ...one, values: finished, dash: "" }));
}

/** The pictures stand in equal columns, ACROSS of them, each in one; the last one takes what is left of its row, or a row of its own: {across, last, column, wide, plot}, how many columns, and how many pixels (stats.css). */
export function grid(n, room) {
  const across = room >= 960 ? 3 : room >= 560 ? 2 : 1, column = (room - BETWEEN * (across - 1)) / across, last = across - n % across;
  return { across, last, column, wide: last * column + (last - 1) * BETWEEN, plot: Math.max(120, Math.min(200, (column - 52) / 2)) };
}
const BETWEEN = 48;

/** What the heading of a figure says: its value, how that changed against the time before, and the one number beside it. */
function leadOf(figure, { since, until }) {
  const { value, before, beside, unit, low, high, n, gaps, more: behind } = figure, format = formatOf(unit), now = num(value), then = num(before), part = now !== null && then ? (now - then) / Math.abs(then) : null, more = beside && num(beside.value) !== null ? said(beside, beside.name) + " " + formatOf(beside.unit)(num(beside.value)) : null;
  return {
    href: placeOf(behind) ?? (LOOKS[figure.name]?.at && location.search + "#/" + LOOKS[figure.name].at), figure: now === null ? undefined : format(now), says: gaps?.unpriced ? t("no price known for {n} answers", { n: count(gaps.unpriced) }) : more,
    // from almost nothing to a little is no change that says something
    change: part === null || Math.abs(part) > 2 ? null : { text: !part ? t("No change") : (part < 0 ? "−" : "+") + percent(Math.abs(part)), tip: t("Compared with the previous {span}", { span: span(until - since) }) },
    tip: [TIPS[figure.name] && t(TIPS[figure.name]), num(low) !== null && num(high) !== null && t("Between {low} and {high} with 95% certainty.", { low: format(num(low)), high: format(num(high)) }), n > 0 && t("It rests on {n} records.", { n: count(n) })].filter(Boolean).join(" "),
  };
}
/** A figure as the picture that its form asks for: lines or columns over time, a field, a distribution, or its parts one below the other. Nothing where there is too little to see. PLACE is the room for it (grid). */
function picture(figure, data, looks, tab, isParts, place) {
  const { name, unit, adds, n, lines = [], parts = [], spread, grid: fields = [] } = figure, own = LOOKS[name] ?? {}, format = formatOf(unit), title = own.title ? t(own.title) : said(figure, name), { tip, ...lead } = leadOf(figure, data), axisTip = t("Each point covers {span}; drag to zoom.", { span: span(data.series.step) }), id = tab + name;
  const beside = (rows, more) => (rows.length > 1 ? bars(id, title, rows, format, { tip, lead, tone: own.tone ?? tone("ai"), ...more }) : null), hasFew = (all) => data.series.edges.filter((_, i) => all.some((values) => values[i])).length < FEW;
  if (isParts || (!lines.length && parts.some((one) => num(one.value)))) {
    const all = parts.map((one) => ({ key: one.key, name: own.nameOf?.(one.key) ?? said(one, one.key), value: num(one.value), share: one.share })).filter((one) => one.value > 0 && !(one.share < 0.001)), sorted = name === "rounds" ? all : all.sort((a, b) => b.value - a.value);
    return n < FEW ? null : isParts ? bars(id + "parts", t(own.parts), sorted, format, { tip: t(own.partsTip), lead: { figure: format(all.reduce((sum, one) => sum + one.value, 0)), href: lead.href }, tone: tone("ai") }) : beside(sorted);
  }
  if (spread) return n < FEW ? null : columns(id, title, spread, formatOf(spread.unit ?? unit), { tip, lead });
  if (fields.length) {
    const rows = fields.slice(0, 7).map((row) => ({ key: row.key, name: own.nameOf?.(row.key) ?? said(row, row.key), values: row.points.map(num), end: num(row.value), value: num(row.value) }));
    return hasFew(rows.map((row) => row.values)) ? beside(rows.filter((row) => valid(row.value))) : heat(id, title, data.series, rows, format, { tone: "ai", full: unit === "share" ? 1 : undefined, adds, wide: place.column, high: place.plot, tip, lead });
  }
  const isSplit = looks && lines.some((one) => data.split.keys.includes(one.key));
  if (isSplit && !adds) return beside([...looks.values()].map((look) => ({ ...look, value: num(lines.find((one) => one.key === look.key)?.value) })).filter((one) => valid(one.value))); // times and shares of few cases make no line; side by side they can be compared
  const shown = isSplit
    ? [...looks.values()].flatMap((look) => { const found = lines.filter(({ key }) => (looks.has(key) ? key : "other") === look.key); return found.length ? [{ ...look, shared: "part/" + look.key, values: data.series.edges.map((_, i) => { const all = found.map((one) => num(one.points[i])).filter(valid); return all.length ? all.reduce((a, b) => a + b, 0) : null; }) }] : []; })
    : lines.filter((one) => (!own.lines || own.lines[one.key]) && (!adds || num(one.value) !== 0 || lines.length === 1)).map((one, i) => { const [called, color] = own.lines?.[one.key] ?? []; return { key: one.key, name: called ? t(called) : own.nameOf?.(one.key) ?? said(one, one.key), tone: color ?? (name === "messages" ? KINDS[one.key] : null) ?? (own.tones ? mixed(own.tones[0], [100, 62, 36, 20][Math.min(i, 3)]) : tone("series-" + (1 + (i % 8)))), values: one.points.map(num), note: one.key === own.main || (lines.length === 1) || num(one.value) === null ? undefined : format(num(one.value)), isTitled: one.key === own.main && !own.shape, sign: "line/stats-" + name + "-" + one.key }; })
      .sort((a, b) => (own.lines ? Object.keys(own.lines).indexOf(a.key) - Object.keys(own.lines).indexOf(b.key) : 0));
  if (hasFew(shown.map((one) => one.values))) return null;
  const drawn = own.adds && !isSplit ? toDo(shown, lines, format) : shown;
  return curves(id, title, data.series, drawn, format, { tip, axisTip, lead, fixed: own.fixed, isNamed: !isSplit, integral: unit === "count", shape: adds && !own.adds ? "pile" : isSplit ? "lines" : own.shape ?? (drawn.length === 1 || own.adds ? "ground" : "lines") });
}

/** What is only a number, without a course or parts: all of them in one line above the pictures. */
function loose(figures, data) {
  const shown = figures.map((one) => ({ one, lead: leadOf(one, data) })).filter(({ lead }) => lead.figure !== undefined);
  return shown.length > 0 && h("div", { class: "sc-loose", key: "loose" }, shown.map(({ one, lead }) => h("div", { key: one.name, class: "sc-name" }, h("h3", { tip: lead.tip, tabindex: lead.href ? null : 0 }, h(lead.href ? "a" : "span", { href: lead.href }, LOOKS[one.name]?.title ? t(LOOKS[one.name].title) : said(one, one.name))), h("strong", null, h(lead.href ? "a" : "span", { href: lead.href }, set(lead.figure))), lead.says && h("small", null, lead.says))));
}

/** Which zone did how much in which stretch of time, in what the other pictures leave of the last row. */
function byZone(data, [name, title, color], { last, wide, plot }) {
  const figure = data?.figures.find((one) => one.name === name), rows = (figure?.lines ?? []).filter((one) => data.split?.keys.includes(one.key)).map((one) => ({ key: one.key, name: splitName(one.key, "zone"), values: one.points.map(num), end: num(one.value) }));
  if (rows.flatMap(({ values }) => values.filter(Boolean)).length < FEW) return null;
  const COUNTED = { accepted: "task", messages: "message", faults: "trouble" }, format = formatOf(figure.unit), peakOf = (n) => (COUNTED[name] ? some(n, COUNTED[name]) : format(n)), busiest = (cells, at) => {
    const sums = cells[0].values.map((_, i) => cells.reduce((n, { values }) => n + (values[i] ?? 0), 0)), high = Math.max(...sums), when = at(sums.indexOf(high));
    return { says: t("Most at {clock}: {n}", { clock: day(when) === day(present()) ? clock(when) : labelAt(when), n: peakOf(high) }) };
  };
  return heat("zones " + name, t(title), data.series, rows, format, { tone: color, wide, high: plot, lead: busiest, across: last });
}

/** The places of the page behind an address of the hub: the list with what cuts it. */
const PLACES = { tasks: ["tasks", { type: "kind", state: "only" }], messages: ["messages", { type: "kind", kind: "kind" }], runs: ["operations?show=tests", {}], troubles: ["operations?show=troubles", { class: "class" }], log: ["operations?show=log", {}] };
function placeOf(more) {
  const { pathname, searchParams } = new URL(more ?? "", "http://hub"), [, list, id] = pathname.split("/"), [place, names] = PLACES[list] ?? [];
  if (!place) return null;
  if (id) return location.search + "#/tasks?open=task/" + id;
  const args = new URLSearchParams(Object.entries(names).filter(([own]) => searchParams.get(own)).map(([own, name]) => [name, searchParams.get(own)])), module = searchParams.get("module");
  if (module) return location.search + "#/task/" + module;
  return location.search + "#/" + place + (args.size ? (place.includes("?") ? "&" : "?") + args : "");
}
/** The rows of a figure as a table that needs to know nothing about it: names at the left, each number with its share of the largest one. How far something is stands as one picture. */
function tableOf({ name, title, zh, rows: all = [], columns: given = [] }) {
  const own = LOOKS[name] ?? {}, counted = given.filter(({ unit }) => unit), rows = all.filter((row) => (name !== "open" || isWork(row)) && (!counted.length || counted.some(({ key }) => num(row[key])))), shown = rows.slice(0, MOST), isFar = given.some(({ key }) => key === "done") && given.some(({ key }) => key === "all");
  if (!rows.length) return null;
  const heads = given.filter(({ key, unit }) => !(isFar && key === "all") && !(unit === "count" && rows.every((row) => !num(row[key]))) && !(unit === "share" && rows.every((row) => num(row[key]) === null))).map((one) => (isFar && one.key === "done" ? { key: "far", title: t("How far") } : one));
  const tops = Object.fromEntries(heads.filter((one) => one.unit && !own.isPlain).map(({ key, unit }) => [key, unit === "share" ? 1 : Math.max(...shown.map((row) => num(row[key]) ?? 0))]));
  const cell = (row, { key, unit }, i) => {
    const value = row[key], href = i === 0 ? placeOf(row.more) : null, text = unit ? (num(value) === null ? "—" : set(formatOf(unit)(num(value)))) : key === "model" ? splitName(value, "model") : key === "type" ? (name === "messages" ? MESSAGE[value] ?? typeName("message", value) : typeName("task", value)) : key === "part" ? figurePart(value) : value;
    if (key === "far") return h("td", { key }, h("span", { class: "far-it-is", ...signed("bar/progress") }, progress(row.done, 0, row.all, 112), h("small", null, count(row.done) + " / " + count(row.all))));
    if (i === 0) return h("th", { key, scope: "row" }, key === "model" ? family(modelOf(value)) : null, h(href ? "a" : "span", { href }, text), row.slow ? h("em", { class: "mark warn", tip: t("It has stood there longer than 85 of 100 finished tasks of its kind.") }, t("Slow")) : null);
    return h("td", { key, class: tops[key] && num(value) ? "sc-bar" : null, style: tops[key] && num(value) ? "--share:" + Math.min(1, num(value) / tops[key]).toFixed(3) + ";--tone:var(--ai)" : null }, text);
  };
  return h("section", { key: "table " + name, class: "sc-table" }, group(own.table ?? own.title ? t(own.table ?? own.title) : said({ title, zh }, name), rows.length > MOST ? t("{n} more", { n: count(rows.length - MOST) }) : null), h("div", { class: "scroll", tabindex: 0 }, h("table", null, h("thead", null, h("tr", null, heads.map((one) => h("th", { key: one.key, scope: "col" }, own.heads?.[one.key] ? t(own.heads[one.key]) : said(one, one.key).replace(/^[a-z]/, (first) => first.toUpperCase()))))), h("tbody", null, shown.map((row, i) => h("tr", { key: i }, heads.map((one, j) => cell(row, one, j))))))));
}
const parts = new Map(), figurePart = (key) => parts.get(key) ?? key;
learn({ "Same-mix pass rate": "同口径通过率", "Hours at work": "工作小时", "How far": "进度", Slow: "偏慢", "It has stood there longer than 85 of 100 finished tasks of its kind.": "停留时间超过同类任务的 85%。" });

const labelAt = (at) => day(at) + " " + clock(at), timeOf = ({ since, until }) => labelAt(since) + " – " + (day(since) === day(until) ? clock(until) : labelAt(until));
/** An answer ready to be drawn: its slots as one even scale, of which the first and the last may be cut short by the time that was asked for, and each model under one key, whether an account or a session named it. */
const ready = new WeakMap();
function seriesOf(data) {
  if (!ready.has(data)) {
    const step = STEP[data.step], { slots, split } = data, isModel = split?.by === "model", key = (one) => (isModel ? modelOf(one) ?? one : one);
    ready.set(data, { ...data, split: split && { ...split, keys: [...new Set(split.keys.map(key))] }, figures: isModel ? data.figures.map((one) => ({ ...one, lines: one.lines?.map((line) => ({ ...line, key: key(line.key) })) })) : data.figures, series: { step, start: slots.length > 2 ? slots[1] - step : slots[0], count: slots.length - 1, edges: slots.slice(0, -1) } });
  }
  return ready.get(data);
}
const SPANS = { h: HOUR, six: 6 * HOUR, day: DAY, week: 7 * DAY }, TIMES = { h: "1 h", six: "6 h", day: "24 h", week: "7 days", all: "All" }, SPLITS = { zone: "By zone", model: "By model", role: "By role", machine: "By machine", account: "By account" };

/** The last answer of each view: until the next one is there it stays, so that nothing jumps when one takes another time. */
const last = new Map(), stays = (key, { data }) => { if (data) last.set(key, data); return last.has(key) ? seriesOf(last.get(key)) : undefined; };
/** A view asks for its figures in one question. Only what changes on the board can refresh them. */
export function stats(params) {
  const hasFleet = Boolean(state.collect && (state.owner || (state.who?.rights?.["*"] ?? 0) >= 5));
  const views = hasFleet ? { fleet: { name: "Fleet" }, ...VIEWS } : VIEWS;
  const fallback = hasFleet && !(state.counts.tasks?.all > 0) && !(state.counts.messages > 0) ? "fleet" : "flow";
  const tab = Object.hasOwn(views, params.tab) ? params.tab : fallback;
  if (tab === "fleet") return fleetView(params, views, tab);
  const view = views[tab], isCustom = params.time === "range" && Number(params.from) < Number(params.to), time = isCustom ? "range" : Object.hasOwn(TIMES, params.time) ? params.time : "all";
  const until = isCustom ? Number(params.to) : isPast() ? state.range.to : undefined, end = until ?? present(), since = isCustom ? Number(params.from) : SPANS[time] ? Math.max(end - SPANS[time], state.range?.from ?? 0) : state.range?.from, long = end - (since ?? end - 7 * DAY), step = long <= 2 * DAY ? "quarter" : long <= 16 * DAY ? "hour" : "day";
  const by = Object.hasOwn(SPLITS, params.by) ? params.by : params.by === "none" ? undefined : view.by, names = [...new Set([...view.shows.map((one) => one.split("/")[0]), ...view.tables])], kind = params.of?.startsWith("kind:") ? params.of.slice(5) : undefined;
  const cut = { ...slice(), module: kind ? undefined : params.of, kind, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, round = (at) => (at === undefined ? undefined : isCustom || isPast() ? at : Math.floor(at / 60_000) * 60_000);
  const answer = use("stats " + tab, "figures", { ...cut, names: names.join(","), since: round(since), until, step, by }, { every: 5000 }), zones = view.zones && !by && stays("zones " + tab, use("stats zones " + tab, "figures", { ...cut, names: view.zones[0], since: round(since), until, step, by: "zone" }, { every: 15_000 }));
  const data = stays(tab, answer), of = (name) => data.figures.find((one) => one.name === name.split("/")[0]);
  for (const one of data?.figures.find(({ name }) => name === "flow")?.parts ?? []) parts.set(one.key, said(one, one.key));
  const looks = data?.split?.keys.length ? colorsOf(data.split.keys, data.split.by, data.split.titles) : null;
  const room = inner(), place = grid(0, room), pictures = data ? view.shows.map((name) => of(name) && picture(of(name), data, looks, tab, name.includes("/"), place)) : view.shows.slice(0, place.across).map((name) => still(tab + name, t(LOOKS[name].title))), drawn = pictures.filter(Boolean), bare = data ? loose(view.shows.filter((name, i) => !pictures[i] && !name.includes("/") && of(name)).map(of), data) : null, tables = data ? view.tables.map((name) => of(name) && tableOf(of(name))).filter(Boolean) : [];
  return [
    opening("Statistics", [data && timeOf(data)], {
      cuts: [tabs("Time range", isCustom ? { ...TIMES, range: "Selected time" } : TIMES, time, (choice) => refine({ time: choice, from: undefined, to: undefined })), clusterChoice(params.of), zoneChoice(amounts("tasks", undefined, { cluster: params.of }).filter(isWork))],
      views: ["Statistics", Object.fromEntries(Object.entries(views).map(([id, { name }]) => [id, name])), tab, pick("tab")],
      how: select("Split by", { "": { name: "Not split", shown: t("None") }, ...Object.fromEntries(Object.entries(SPLITS).filter(([key]) => data?.choices?.[key] > 1 || key === by).map(([key, name]) => [key, { name, shown: t(name), note: data?.choices?.[key] ? count(data.choices[key]) : undefined }])) }, by ?? "", (value) => refine({ by: value || (view.by ? "none" : undefined) })) }),
    answer.error ? empty("Statistics are unavailable.") : data && !bare && !tables.length && !drawn.length ? (time === "all" ? blank("Nothing to count yet", "The first finished task, message and test begin the pictures here.") : empty("No observations in this interval.")) : h("div", { class: "sc-body", key: tab, "aria-busy": answer.data ? null : "true" },
      looks && h("div", { class: "sc-parts", key: "parts", role: "group", "aria-label": t(SPLITS[data.split.by] ?? "Split by") }, [...looks.values()].map((look) => keyOf({ ...look, id: "part/" + look.key, isArea: true }))),
      bare, h("div", { class: "sc-charts", key: "charts", style: "--across: " + place.across }, drawn, zones && !looks && byZone(zones, view.zones, grid(drawn.length, room))), tables.length > 0 && h("div", { class: "sc-tables", key: "tables" }, tables)),
  ];
}
