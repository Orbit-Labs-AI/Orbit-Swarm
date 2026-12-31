import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.document = { documentElement: { lang: "en", dataset: {} }, addEventListener() {}, querySelector: () => null };
globalThis.innerWidth = 1440;
globalThis.location = { hash: "#/stats", search: "" };
globalThis.addEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { colorsOf, grid, stats } = await import("../web/stats.js");
const { bars, columns, curves, heat, joined, scale, set } = await import("../web/chart.js");
const { signs } = await import("../web/legend.js");
const { amount, money, percent, span } = await import("../web/words.js");
const { t } = await import("../web/say.js");
const { state } = await import("../web/store.js");
const nodes = data => [data].flat(Infinity).flatMap(node => node?.props ? [node, ...nodes(node.children)] : []);
const clock = { start: 3600000, step: 10000, count: 4 };
const HOUR = 3_600_000, slots = [HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 5 * HOUR];
const figure = (name, more) => ({ name, title: name, zh: name, unit: "count", adds: true, value: 1, low: null, high: null, n: 1, all: 1, before: null, goal: null, beside: null, over: null, lines: [], parts: [], spread: null, grid: [], columns: [], rows: [], gaps: {}, more: null, ...more });
const line = (key, points, value = points.reduce((a, b) => a + (b ?? 0), 0)) => ({ key, value, low: null, high: null, n: 1, points });
/** The page with an answer of the hub that holds these figures. */
async function drawn(params, figures, more = {}) {
  globalThis.fetch = async (path) => Response.json(/^\/api\/figures\?/.test(path) ? { at: 5 * HOUR, since: HOUR, until: 5 * HOUR, step: "hour", slots, split: null, marks: [], choices: { zone: 3, model: 9 }, figures, ...more } : []);
  state.range = { from: HOUR };
  stats(params);
  await new Promise((resolve) => setImmediate(resolve));
  return nodes(stats(params));
}
const text = (node) => [node?.children ?? node].flat(Infinity).map((part) => (part?.children ? text(part) : part)).join("");

test("one model has one color in every picture, irrespective of the order a query returned and of who named it", async () => {
  const keys = ["gpt-6.3-astra", "opus", "gemini-4-neon", "other", "k3.2-flash", "deepseek-flash", "gemini-helium", "claude-opus-5-5", "MiniMax-M4"], lines = keys.map((key) => line(key, [10, 20, 60, 100]));
  const list = await drawn({ tab: "models" }, [figure("cost", { unit: "dollar", lines }), figure("flow", { unit: "ms", adds: false, lines: lines.toReversed().map((one) => (one.key === "opus" ? { ...one, key: "claude-opus-5-6" } : one)) })], { split: { by: "model", keys, titles: keys } });
  const colorOf = (n) => /var\(--(?!tone)[\w-]+\)/.exec(n.props.style)[0], columns = new Map(list.filter((n) => n.props.class === "sc-part").map((n) => [n.props.key.slice(5), n])), values = new Map(list.filter((n) => n.tag === "i" && n.props.key?.endsWith(" bar")).map((n) => [n.props.key.slice(0, -4), n]));
  assert.equal(columns.size, keys.length);
  assert.deepEqual([...values.keys()], [...columns.keys()].slice(0, 8), "times are compared side by side, in the order of the names");
  for (const [id, bar] of values) assert.equal(colorOf(bar), colorOf(columns.get(id)));
  assert.equal(new Set([...columns.values()].map(colorOf)).size, keys.length, "two models look alike");
  assert.deepEqual([colorOf(columns.get("other")), colorOf(columns.get("opus"))], ["var(--soft)", "var(--opus)"]);
  const names = list.filter((n) => n.props.class === "sc-key").map((n) => n.props.key);
  assert.deepEqual([names.length, new Set(names).size], [keys.length, keys.length], "the page names its parts once and not in every picture");
});

test("a duration axis keeps one unit and distinct ticks; missing values never join two strokes", () => {
  for (const peak of [80000, 126000000]) {
    const tree = curves("time", "Time", clock, [{ key: "x", values: [5,null,peak,10], name: "x", tone: "black" }], span);
    const rows = nodes(tree), labels = rows.find(n => n.props.class === "sc-y").children.map(n => n.children.join("")).filter(label => label !== "0");
    assert.equal(new Set(labels).size, labels.length);
    assert.equal(new Set(labels.map(n => n.split(" ").at(-1))).size, 1);
    assert.equal(rows.find(n => n.props.class === "sc-data").props.d.split("M").length, 3);
  }
});

test("the parts of a sum and a distribution are drawn with signs that are explained in both languages", () => {
  const list = [bars("a", "Parts", [{ key: "x", name: "X", value: 3, share: 0.75 }, { key: "y", name: "Y", value: 1, share: 0.25 }], String, { tone: "red" }), columns("b", "Sizes", { edges: [0, 1, 2, 3], n: [1, 4, 0] }, String)].flatMap((one) => nodes(one));
  assert.deepEqual(list.filter((n) => n.tag === "i" && n.props.style?.startsWith("--share")).map((n) => n.props.style), ["--share:1.000", "--share:0.333"]);
  assert.deepEqual(list.filter((n) => n.props.style?.startsWith("height:")).map((n) => n.props.style), ["height:25%", "height:100%", "height:0%"]);
  assert.equal(bars("a", "Parts", [], String), null);
  for (const id of new Set(list.flatMap((n) => n.props["data-sign"]?.split(" ") ?? []))) for (const said of [signs.get(id).name, signs.get(id).says]) {
    document.documentElement.lang = "zh-CN";
    assert.match(t(said), /[\p{Script=Han}]/u);
    document.documentElement.lang = "en";
    assert.equal(t(said), said);
  }
});

test("the heading of a picture says its value, how that changed and what stands beside it; what was finished adds up over time", async () => {
  const list = await drawn({ tab: "flow" }, [figure("accepted", { value: 6, before: 3, adds: false, lines: [line("added", [9, 0, 0, 1]), line("accepted", [3, null, 1, 2]), line("reopened", [0, 0, 1, 0]), line("open", [7, 7, 7, 6]), line("done", [3, 3, 3, 5])] }), figure("agents", { unit: "agents", value: 2.5, beside: { name: "working", title: "share working", zh: "工作占比", unit: "share", value: 0.8 }, lines: [line("working", [1, 2, 3, 3], 2.5), line("blocked", [0, 0, 0, 0])] })]);
  const names = list.filter((n) => n.props.class === "sc-name");
  assert.deepEqual(names.map(text), ["Tasks finished6+100%", "Agents at work2.5"]);
  assert.match(nodes(names[0])[1].props.tip, /^Tasks that were finished in this time.* It rests on 1 records\.$/);
  assert.deepEqual(list.filter((n) => n.props.class === "sc-key").map(text), ["Total11"], "what is zero all the time has no name");
  assert.deepEqual(list.filter((n) => n.props.class === "sc-says").map(text), ["share working 80%"]);
  const [finished, all] = ["accepted", "added"].map((key) => list.find((n) => n.props["data-sign"] === "line/stats-accepted-" + key).props.d.match(/ [\d.]+(?=L|$)/g).map((y) => Math.round(12 * (1 - y / 240))));
  assert.deepEqual([finished, all], [[3, 3, 3, 5], [10, 10, 10, 11]], "B1 what was finished, less what was opened again, and above it that with all that is still open");
});

test("a field is as strong as its hour, an hour without a record stays empty, and each row ends with its sum", () => {
  const tree = heat("h", "Hours", clock, [{ key: "a", name: "A", values: [10, 0, null, 5] }, { key: "b", name: "B", values: [1, null, null, null] }], String, { tone: "good" });
  const fields = Object.fromEntries(nodes(tree).filter(n => n.props.class === "sc-field").map(n => [n.props.style, n.props.d.split("M").length - 1]));
  assert.deepEqual(fields, { "--strong:0%": 1, "--strong:40%": 1, "--strong:80%": 1, "--strong:100%": 1 });
  assert.deepEqual(nodes(tree).find(n => n.props.class === "sc-sums").children.map(n => n.children.join("")), ["15", "1"]);
  assert.equal(heat("h", "Hours", clock, [{ key: "a", name: "A", values: [0, null, 0, 0] }], String, { tone: "good" }), null);
  assert.deepEqual(["4.1 hours", "$1,200", "22:00", "−5%"].map(text => set(text)[0]), ["4.1", "$1,200", "22:00", "−5"]);
});

test("a table draws itself from its columns: how far something is as one picture, a column without a number not at all, and names lead to what is behind them", async () => {
  const units = [["title", "module"], ["done", "done", "count"], ["all", "all", "count"], ["held", "held", "count"], ["cost", "cost", "dollar"]].map(([key, title, unit]) => ({ key, title, zh: title, unit }));
  const list = await drawn({ tab: "flow", time: "h" }, [figure("modules", { unit: "count", rows: [{ title: "Reading", done: 3, all: 4, held: 0, cost: "12.500000000", more: "/tasks?module=T5&since=1" }], columns: units }), figure("first", { unit: "share", adds: false, value: null })]);
  const rows = list.filter((n) => n.tag === "tr").map((row) => row.children.map(text));
  assert.deepEqual(rows, [["Module", "How far", "Cost"], ["Reading", "3 / 4", "$12.50"]]);
  assert.equal(list.find((n) => n.tag === "a" && text(n) === "Reading").props.href, "#/task/T5");
});

test("what is only a number stands in one line, and a value that nobody knows is no zero", async () => {
  const list = await drawn({ tab: "talk", time: "day" }, [figure("answers", { unit: "share", value: 0.6, beside: { name: "reply", title: "half answer time", zh: "", unit: "ms", value: 120_000 } }), figure("guard", { value: null })]);
  assert.deepEqual(list.filter((n) => n.props.class === "sc-loose").map(text), ["Questions answered60%half answer time 2 min"]);
});

test("a swarm that has finished nothing yet shows the figures it has", async () => {
  const list = await drawn({ tab: "flow", time: "six" }, [figure("accepted", { value: 0, adds: false }), figure("agents", { unit: "agents", lines: [line("working", [1, 1, 2, 2])] })]);
  assert.deepEqual(list.filter((n) => n.tag === "figure").map((n) => n.props.key), ["flowagents"]);
});

test("the axis ends just above the highest value, in few round steps of one unit", () => {
  const steps = (peak, format, fixed, integral) => { const [top, ticks, label] = scale(peak, format, fixed, integral); return ticks.map(v => label(v * top)); };
  assert.deepEqual(steps(2101, amount, 0, true), ["2,400", "1,600", "800", "0"]);
  assert.deepEqual(steps(2.5e9, amount), ["3B", "2B", "1B", "0"]);
  assert.deepEqual(steps(.36, money), ["$0.40", "$0.20", "$0"]);
  assert.deepEqual(steps(1, amount, 0, true), ["2", "1", "0"]);
  assert.deepEqual(steps(.4, percent, 1), ["100%", "50%", "0%"]);
  for (const peak of [3, 17, 99, 1234, 56e6]) { const [top, ticks] = scale(peak, amount); assert.ok(top >= peak && top <= 1.7 * peak && ticks.length <= 5, String(peak)); }
});

test("columns stand upon each other, and what one takes out leaves no gap", () => {
  const parts = [{ key: "a", name: "A", values: [1, 2, null, 4], tone: "x" }, { key: "b", name: "B", values: [3, null, null, 4], tone: "y" }], draw = () => nodes(curves("pile", "Pile", clock, parts, String, { shape: "pile" }));
  const heights = list => list.filter(n => n.props.class === "sc-part").map(n => [...n.props.d.matchAll(/M[\d.]+ ([\d.]+)V([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]));
  const [low, high] = heights(draw());
  assert.equal(low.length, 3);
  assert.equal(high.length, 2);
  assert.equal(high[0][0], low[0][1], "the second part begins where the first ends");
  draw().find(n => n.props.class === "sc-key").props.onclick();
  const left = heights(draw());
  assert.equal(left.length, 1);
  assert.equal(left[0][0][0], 240, "it stands on the ground");
  draw().find(n => n.props.class === "sc-key").props.onclick();
});

test("of many parts the largest keep a color each and the rest is one, in an order that no number changes", () => {
  const many = Array.from({ length: 11 }, (_, i) => "zone" + (10 - i)), looks = colorsOf(many, "zone"); // the hub names the largest first
  assert.deepEqual([...looks.keys()], ["zone10", "zone3", "zone4", "zone5", "zone6", "zone7", "zone8", "zone9", "other"]);
  assert.deepEqual([...colorsOf([...many.slice(0, 8).toReversed(), ...many.slice(8)], "zone")].map(([key, look]) => [key, look.tone]), [...looks].map(([key, look]) => [key, look.tone]));
  assert.equal(new Set([...looks.values()].map(look => look.tone)).size, 9);
});

test("P2 every plot is about twice as wide as high on whatever screen, and the last picture fills its row", () => {
  for (let room = 320; room <= 1440; room++) for (let n = 0; n <= 7; n++) {
    const { across, last, column, wide, plot } = grid(n, room), looks = (column - 52) / plot;
    assert.ok(looks >= 1.6 && looks <= 2.6, room + " px: " + looks.toFixed(2));
    assert.ok(last >= 1 && last <= across && (n + last) % across === 0 && wide <= room + 0.01, n + " pictures and one more on " + room + " px");
  }
});

test("P2 cells of a field are about as wide as high, begin at round hours and lose nothing", () => {
  let seed = 7;
  const chance = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const step = [900_000, HOUR, 24 * HOUR][Math.floor(3 * chance())], n = 3 + Math.floor(200 * chance()), names = 1 + Math.floor(8 * chance()), wide = 150 + Math.floor(800 * chance()), high = names * (20 + Math.floor(8 * chance())), start = Date.UTC(2026, 11, 30) + step * Math.floor(90 * chance());
    const rows = Array.from({ length: names }, (_, j) => ({ key: String(j), values: Array.from({ length: n }, () => (chance() < 0.2 ? null : Math.floor(9 * chance()))) })), { series, rows: own } = joined({ start, step, count: n }, rows, wide, high), sum = (list) => list.reduce((a, b) => a + (b ?? 0), 0);
    assert.deepEqual(own.map((row) => sum(row.values)), rows.map((row) => sum(row.values)));
    assert.ok(series.start <= start && series.start + series.count * series.step >= start + n * step && own[0].values.length === series.count);
    const looks = wide / series.count / (high / names), isFree = series.step > step && series.step < 72 * HOUR; // it can't be divided further than what was counted
    if (isFree) assert.ok(looks > 0.45 && looks < 2.1, looks.toFixed(2) + " for " + n + " times " + step / HOUR + " h");
    if (series.step > step) assert.equal((series.start - new Date(series.start).getTimezoneOffset() * 60_000) % Math.min(series.step, 24 * HOUR), 0, "a round hour of the clock where one lives");
  }
  assert.deepEqual(joined({ start: 0, step: HOUR, count: 4 }, [{ values: [0.2, 0.4, null, null] }], 40, 20, false).rows[0].values.map((v) => v && +v.toFixed(2)), [0.3, null], "of a share the mean counts, and where nothing was read there is nothing");
});

test("P2 a swarm of two minutes has figures and no empty pictures, and nothing is told of a change from almost nothing", async () => {
  const list = await drawn({ tab: "flow", time: "day" }, [figure("accepted", { value: 1, before: 1, adds: false, lines: [line("accepted", [null, null, 0, 1]), line("added", [null, null, 4, 1])] }), figure("agents", { unit: "agents", value: 3, before: 0.5, lines: [line("working", [null, null, 2, 3])] }),
    figure("flow", { unit: "ms", n: 1, value: 60_000, lines: [line("half", [null, null, null, 60_000])], parts: [{ key: "work", value: 50_000, share: 0.8 }, { key: "test", value: 10_000, share: 0.2 }] })]);
  assert.deepEqual(list.filter((n) => n.tag === "figure"), []);
  assert.deepEqual(list.filter((n) => n.props.class === "sc-loose").flatMap((n) => n.children.map(text)), ["Tasks finished1", "Time to finish1 min", "Agents at work3"]);
  const grown = await drawn({ tab: "flow", time: "week" }, [figure("agents", { unit: "agents", value: 3, before: 0.5, lines: [line("working", [1, 1, 2, 3])] })]);
  assert.deepEqual(grown.filter((n) => n.props.class === "sc-name").map(text), ["Agents at work3"]);
});

test("P2 while the first answer is on its way the pictures have their places, and while another time is asked for the last ones stay", async () => {
  let give;
  globalThis.fetch = (path) => (/^\/api\/figures\?/.test(path) ? new Promise((done) => { give = done; }) : Promise.resolve(Response.json([])));
  const names = (list) => list.filter((n) => n.tag === "h3").map(text), before = nodes(stats({ tab: "machines" }));
  assert.deepEqual([names(before), before.find((n) => n.props.class === "sc-body").props["aria-busy"]], [["Machine load", "New troubles", "Time to mend"], "true"]);
  const seen = await drawn({ tab: "tokens" }, [figure("cost", { unit: "dollar", value: 5, lines: [line("all", [1, 1, 2, 1])] })]);
  globalThis.fetch = () => new Promise(() => {});
  const next = nodes(stats({ tab: "tokens", time: "h" }));
  assert.deepEqual([names(next), next.find((n) => n.props.class === "sc-body").props["aria-busy"]], [names(seen), "true"]);
  give?.(Response.json([]));
});

test("K1 to K9 every figure leads to what it counts, also one that stands alone, one whose records have no list of their own, and the sum of its parts", async () => {
  const leads = (list) => Object.fromEntries(list.filter((n) => n.props.class === "sc-name" && n.children.some((one) => one?.tag === "strong")).map((n) => [text(n.children[0]), nodes(n).filter((one) => one.tag === "a").map((one) => one.props.href)]));
  const four = [1, 1, 2, 3];
  assert.deepEqual(leads(await drawn({ tab: "tokens", time: "day" }, [figure("cost", { unit: "dollar", value: 9, more: "/usage?since=1", lines: [line("all", four)] }), figure("cost.task", { unit: "dollar", value: 3, more: "/tasks?state=done&since=1" })])), { "API value": ["#/team?who=all", "#/team?who=all"], "Value per task": ["#/tasks?only=done", "#/tasks?only=done"] });
  assert.deepEqual(leads(await drawn({ tab: "flow", time: "range", from: String(HOUR), to: String(4 * HOUR) }, [figure("flow", { unit: "ms", n: 9, value: 60_000, more: "/tasks?state=done", lines: [line("half", four), line("p95", four)], parts: [{ key: "work", value: 50_000, share: 0.8 }, { key: "test", value: 10_000, share: 0.2 }] })]))["Where the time goes"], ["#/tasks?only=done", "#/tasks?only=done"]);
});
