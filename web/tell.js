import { h } from "./dom.js";
import { family, icon, MODELS } from "./icons.js";
import { find, group, hrefOf, titled } from "./parts.js";
import { cutOf, partsOf, plain } from "./plain.js";
import { route } from "./route.js";
import { learn, t, translated } from "./say.js";
import { changed, sessionKnown, state, taskAt, taskKnown, use } from "./store.js";
import { amount, count, listing, money, span } from "./words.js";

learn({
  "a trial of the check itself": "检查试运行", "{name}: {what}": "{name}：{what}", "Held back": "未公开", "The board's owner": "看板所有者", You: "你", "The hub": "调度服务", Task: "任务", "{n} passed": "通过{n}项", "{n} failed": "{n}项未通过", "{n} skipped": "跳过{n}项",
  "Could not run": "无法运行", Queued: "排队中", "Being prepared": "正在准备", "Over its limit": "超出限制", "No result": "无结论", More: "更多", Test: "测试", Tokens: "Token", Cost: "费用", Input: "输入", Output: "输出", Cache: "缓存", "Cache writes": "写缓存", "At the prices of the API": "按 API 价格折算"
});

/** What all pages that open from a list have in common: how they name things, cut texts and fold what is only wanted now and then. */
export const whole = ref => "#/" + ref.slice(0, ref.indexOf("/") + 1) + encodeURIComponent(ref.slice(ref.indexOf("/") + 1));
export const href = ref => route().params.full === true ? whole(ref) : hrefOf(ref);
export const go = (ref, title, cls = "ref") => h("a", { href: href(ref), class: cls }, title);
/** The task of a reference, and that which a text may mean: a number is always one, a word with a hyphen only if it is known. */
export const lookup = taskAt;
export { find };
export const titleOf = task => titled(task) || t(task?.held || task?.title === null ? "Held back" : "Task");
/** What a run was for: which CHECK, by its name, and the TASK that was tested with it. ISTRIAL is one that tries the check itself, before it judges anything. */
export function runOf(r) {
  const [kind, id] = (r.about ?? "").split("/"), task = lookup(r.task ?? (kind === "task" ? id : undefined)), label = plain(r.label ?? "", find), known = !label && r.check ? use("names of checks", "checks", { limit: 500 }, { every: 60_000 }).data : undefined;
  return { task, check: label || (known?.rows ?? known ?? []).find((one) => one.id === r.check)?.name, isTrial: kind === "check" && !task };
}

/** The page is sent only the open sessions. Whoever else a story names comes with it. */
const met = new Map();
export const meet = people => { for (const [name, one] of Object.entries(people ?? {})) met.set(name, one); };
export const whoIs = name => sessionKnown(name) ?? met.get(name);
export const modelOf = name => MODELS[whoIs(name)?.model]?.name;
const OWN = { engine: "The hub", hub: "The hub", swarm: "The hub", user: "The board's owner", checks: "The hub" };
export const nameOf = name => name === state.who?.person ? t("You") : OWN[name] ? t(OWN[name]) : name;
/** The name in an address: @ada means ada. */
export const bare = address => address.replace(/^@/, "");
export const actor = (name, { isMarked = true } = {}) => !name ? null : OWN[name] || name === state.who?.person ? h("b", null, nameOf(name)) : go("session/" + name, [isMarked && family(whoIs(name)?.model), name], "person");

/** One mark for everything that opens in place: the arrow that every choice of the board has. */
export const fold = (head, body, { key, cls = "", open } = {}) =>
  h("details", { key, class: "fold " + cls, open }, h("summary", null, h("span", null, head)), h("div", { class: "fold-body" }, body));

/** A text by its point: what fits into ROOM is there at once, the rest one touch away. */
export function prose(text, { room, fallback = "" } = {}) {
  const parts = partsOf(String(text ?? "").replace(/^\s*(?:@(?:(?:zone|task|item):)?[\w.*:-]+(?:\/[\w.*-]+)?[,:，：]?\s+)+/, "").replace(/(?<=[.!?。！？])\s+[^.!?。！？]{0,40}…\s*$/, ""), find), source = parts.map(p => p.text).join("");
  if (!source.trim()) return fallback;
  const head = [], tail = [];
  let cut = cutOf(source, room);
  for (const { text, ref } of parts) {
    const piece = value => ref ? go(ref, value) : value;
    if (cut > 0) head.push(piece(text.slice(0, cut)));
    if (cut < text.length) tail.push(piece(text.slice(Math.max(0, cut))));
    cut -= text.length;
  }
  return tail.some(one => typeof one === "object" || one.trim()) ? fold(head, tail, { cls: "prose-fold" }) : h("span", { class: "prose-lead" }, head);
}
/** What the work says of itself, by its point and in the language of the reader. Messages are no such text: they stay as they were said. */
export const tells = (text, options) => prose(translated(text), options);

/** The few figures that count here, in one line: a sign, what it is, the number, and at a touch how it comes about. LIST has [name, value, tip, icon]. */
export function sums(list) {
  const all = list.filter(one => one?.[1]);
  return all.length > 0 && h("dl", { class: "story-sums", key: "sums" }, all.map(([name, value, tip, sign]) =>
    h("div", { key: name, tip }, h("dt", null, sign && icon(sign), t(name)), h("dd", null, value))));
}
/** What something used: its tokens, with what they were, and their price. */
export function spent(s) {
  const parts = { input: 0, write: 0, read: 0, output: 0 };
  for (const u of s.usage ?? []) for (const key in parts) parts[key] += u[key] ?? 0;
  if (!Object.values(parts).some(Boolean)) Object.assign(parts, { input: s.input ?? 0, output: s.output ?? 0, read: s.cached ?? 0 });
  const tokens = Object.values(parts).reduce((a, b) => a + b, 0) || s.tokens, tip = Object.entries({ input: "Input", write: "Cache writes", read: "Cache", output: "Output" }).filter(([key]) => parts[key]).map(([key, name]) => t(name) + " " + amount(parts[key]));
  return [tokens > 0 && ["Tokens", amount(tokens), listing(tip), "tokens"], s.cost > 0 && ["Cost", money(s.cost), t("At the prices of the API"), "value"]].filter(Boolean);
}
/** The first few of many, the others behind their number. */
export const some = (items, show, limit = 6) => [items.slice(0, limit).map(show),
  items.length > limit && fold([t("More"), " ", h("small", null, count(items.length - limit))], items.slice(limit).map(show), { key: "more", cls: "rest" })];

export const testCounts = r => listing([r.passed != null && t("{n} passed", { n: count(r.passed) }), r.failed && t("{n} failed", { n: count(r.failed) }), r.skipped && t("{n} skipped", { n: count(r.skipped) })]);
export const RUN = { passed: "Passed", failed: "Failed", broken: "Could not run", running: "Running", lost: "Interrupted", waiting: "Queued", preparing: "Being prepared", stopped: "Stopped", over: "Over its limit", unknown: "No result" };
export const runText = r => listing([t(RUN[r.state] ?? "Test"), testCounts(r), r.seconds != null && span(1000 * r.seconds)]);

/** Parts of a sum are as good as equal when the smaller is so much of the larger. */
const EVEN = 0.85;
/**
 * Which of two columns each section stands in, [name, content, weight, note, side], so that both end at about the same height. What one reads belongs to the left (0), what one looks up to the right (1): of all
 * divisions that are even the one is taken that leaves the most where it belongs, and where none is even the evenest.
 */
export function balanced(sections) {
  const all = sections.map(([name, , weight = 1, , side = 0]) => ({ name, weight: weight + 3, side })), whole = all.reduce((n, one) => n + one.weight, 0);
  let best;
  for (let moved = 0; moved < 2 ** all.length; moved++) {
    const isMoved = (i) => moved >> i & 1, left = all.reduce((n, { weight, side }, i) => n + ((isMoved(i) ? 1 - side : side) ? 0 : weight), 0), cost = all.reduce((n, { weight }, i) => n + (isMoved(i) ? weight : 0), 0);
    const rank = Math.min(EVEN, Math.min(left, whole - left) / Math.max(left, whole - left));
    if (!best || rank > best.rank || (rank === best.rank && cost < best.cost)) best = { rank, cost, isMoved };
  }
  return new Map(all.map(({ name, side }, i) => [name, best.isMoved(i) ? 1 - side : side]));
}
/** Balanced division using measured pixel heights [name, height, naturalSide] and exact inter-section GAP. */
export function balancedHeights(parts, gap = 32) {
  let best;
  for (let moved = 0; moved < 2 ** parts.length; moved++) {
    let lh = 0, rh = 0, ln = 0, rn = 0, cost = 0;
    for (let i = 0; i < parts.length; i++) {
      const [, h, side] = parts[i], flip = (moved >> i) & 1, to = flip ? 1 - side : side;
      if (flip) cost += h;
      if (to === 0) { lh += h; ln++; } else { rh += h; rn++; }
    }
    if (ln > 1) lh += (ln - 1) * gap;
    if (rn > 1) rh += (rn - 1) * gap;
    const hi = Math.max(lh, rh, 1), rank = Math.min(EVEN, Math.min(lh, rh) / hi);
    if (!best || rank > best.rank || (rank === best.rank && cost < best.cost)) best = { rank, cost, moved };
  }
  return new Map(parts.map(([name, , side], i) => [name, ((best.moved >> i) & 1) ? 1 - side : side]));
}
/** Where the sections of a page stand, by its reference, and since when it stands there: so many ms its parts still come. */
const places = new Map(), naturals = new Map(), since = new Map(), lows = new Set(), lengths = new Map(), tries = new Map(), LOW = 400, YOUNG = 1200, USUAL = 9;
export const headed = (head, sign) => { if (sign) head.children.unshift(icon(sign)); return head; };
/** How many rows a list shows whose column is OVER px higher than the other one, each row being HIGH: no fewer than one needs to see what goes on, and no more than one reads. */
export const rowsFor = (over, high, now = USUAL) => Math.max(5, Math.min(14, Math.round(now - over / high)));
/** The weight of a section is only the number of its lines; as soon as it stands there its height is known. Where all of it together is lower than LOW, two or three short sections, it stands in one column. Only while its parts still come, before anybody has begun to read. */
const evened = (of) => (node) => {
  const now = performance.now(), begun = since.get(of) ?? now;
  since.set(of, begun);
  if (now - begun > YOUNG || !node.offsetHeight) return;
  if (node.classList.contains("single")) { if (node.offsetHeight > 1.5 * LOW && lows.delete(of)) changed(); return; }
  const cols = [...node.children], natural = naturals.get(of);
  const gap = cols.map(c => c.children.length > 1 ? Math.max(0, Math.round(c.children[1].getBoundingClientRect().top - c.children[0].getBoundingClientRect().bottom)) : 0).find(g => g > 0) ?? 32;
  const parts = cols.flatMap((column, side) => [...column.children].map((one) => [one.key, one.offsetHeight, natural?.get(one.key) ?? side, side]));
  const high = cols.map((column) => column.lastElementChild.getBoundingClientRect().bottom - column.firstElementChild.getBoundingClientRect().top);
  if (high[0] + high[1] < LOW) { lows.add(of); return changed(); }
  if (Math.min(...high) >= EVEN * Math.max(...high)) return;
  const found = balancedHeights(parts, gap);
  if (parts.some(([name, , , side]) => found.get(name) !== side)) {
    places.set(of, found);
    lengths.delete(of);
    tries.delete(of);
    return changed();
  }
  // no division is even: a list that may be longer or shorter makes up for it (count visible rows only)
  const tried = tries.get(of) ?? 0;
  const list = tried >= 2 ? null : node.querySelector("[data-rows]"), ol = list?.querySelector(":scope > ol");
  const rows = ol?.querySelectorAll(":scope > .step").length ?? 0, side = cols.findIndex((column) => column.contains(list));
  if (!rows || !ol?.offsetHeight || side < 0) return;
  const total = Number(list.dataset.rows) || rows;
  const next = rowsFor(high[side] - high[1 - side], ol.offsetHeight / rows, rows);
  if (next === rows || (next > rows && rows >= total)) return;
  lengths.set(of, next);
  tries.set(of, tried + 1);
  changed();
};
/** Sections in two columns, [name, content, weight, note, side, icon]; the weight is the number of lines. CONTENT may ask how many rows it has room for, (most) => …. Where a section once stood it stays, so that nothing moves over while one reads. */
export function columns(of, sections) {
  const all = sections.map((one) => (typeof one?.[1] === "function" ? one.with(1, one[1](lengths.get(of) ?? USUAL)) : one)).filter(one => one?.[1]), sides = [[], []];
  if (places.size > 40) { places.clear(); naturals.clear(); since.clear(); lows.clear(); lengths.clear(); tries.clear(); }
  naturals.set(of, new Map(all.map(([name, , , , side = 0]) => [name, side])));
  const sideOf = ([name, , , , side = 0]) => places.get(of)?.get(name) ?? side;
  if (!places.has(of) || (all.length > 1 && new Set(all.map(sideOf)).size < 2)) places.set(of, balanced(all)); // what a section asked for may have come to nothing
  for (const one of all) {
    const [name, content, , note, , sign] = one;
    sides[lows.has(of) ? 0 : sideOf(one)].push(h("section", { key: name }, headed(group(name, note), sign), content));
  }
  return h("div", { class: "sides" + (sides[0].length && sides[1].length ? "" : " single"), key: "sides", drawn: evened(of) }, sides.map((side, i) => side.length > 0 && h("div", { key: i }, side)));
}
/** About how many lines a text takes in a column. */
export const lines = text => Math.min(5, Math.ceil(String(text ?? "").replace(/\p{Script=Han}/gu, "xx").length / 48)) || 0;
