import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { nodes, wordsIn } from "./browser.mjs";
import { fields as declare, fill } from "../modules/type/fields.mjs";
import { board, draw, list } from "../modules/type.mjs";
import { types as checks } from "../modules/check/store.mjs";
import { contextBoard } from "../modules/context/fields.mjs";
import { types as environments } from "../modules/env/types.mjs";
import { NOTICE_BOARD } from "../modules/human/types.mjs";
import { types as messages } from "../modules/message/types.mjs";
import { types as jobs } from "../modules/task/types.mjs";

const { control, field, filled, firstWrong, withOffset, wrong } = await import("../web/form.js"), { msOf, shaped } = await import("../web/wire.js"), { writtenFields } = await import("../web/kinds.js");
/** A generator with a fixed seed: the same types and the same mistakes in every run. */
let seed = 20261231;
const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }, pick = (all) => all[Math.floor(rnd() * all.length)], whole = (from, to) => from + Math.floor(rnd() * (to - from + 1));
const letters = (n) => Array.from({ length: n }, () => pick([..."abcdef 选项é🔎"])).join("");
const hub = (spec, data) => { try { return { data: fill(spec, data, { readers: 9 }) }; } catch (error) { return { error: error.message }; } };

const SPEC = {
  text: () => { const max = pick([undefined, 5, 140]); return { type: "text", ...(max && { max }), ...(rnd() < 0.3 && { min: 2 }) }; },
  number: () => { const min = whole(-5, 5); return { type: "number", ...(rnd() < 0.7 && { min, max: min + whole(1, 40) }) }; },
  flag: () => ({ type: "flag" }), count: () => ({ type: "count" }), time: () => ({ type: "time" }), address: () => ({ type: "address" }),
  one: () => ({ type: "one", choices: ["low", "middle", "high", "a", "b", "c", "d"].slice(0, whole(2, 7)) }),
  list: () => ({ type: "list", min: whole(0, 2), max: whole(3, 6), ...(rnd() < 0.3 && { each: { type: "text", max: 2 } }) }),
  span: () => ({ type: "span", ...(rnd() < 0.6 && { min: 60_000, max: 86_400_000 }) })
};
/** What somebody could enter, right or wrong, in the form in which the controls keep it. */
const VALUE = {
  text: () => letters(whole(1, 8)), number: () => String(whole(-20, 60) / pick([1, 2])), flag: () => rnd() < 0.5, count: () => pick(["all", "50%", "3", "0", "x", "120%"]), time: () => "2027-01-0" + whole(1, 9) + "T09:30", address: () => pick(["@core/*", "@ben", "@core/build"]),
  one: ({ choices }) => pick([...choices, "none of them"]), list: () => Array.from({ length: whole(1, 7) }, () => letters(whole(1, 3))), span: () => pick(["30m", "2h", "5s", "3d", "soon", 1_800_000])
};
const asForm = (spec) => Object.entries(spec).map(([name, { type, ...one }]) => ({ name, kind: type, ...one }));

test("pages 9 what the page finds wrong in a form is what the hub finds wrong, over 200 types of any making", () => {
  let right = 0, bad = 0;
  for (let i = 0; i < 200; i++) {
    const given = {}, data = {};
    for (let n = whole(1, 5); n--;) { const kind = pick(Object.keys(SPEC)); given[kind + n] = { ...SPEC[kind](), ...(rnd() < 0.3 && { must: true }) }; }
    if (given.list1) given.own = { type: "one", of: "list1" };
    const spec = declare({}, given), form = asForm(spec);
    for (const one of form) if (rnd() < 0.8) data[one.name] = one.of ? pick([...(data[one.of] ?? []), "else"]) : VALUE[one.kind](one);
    const said = firstWrong(form, data), there = hub(spec, filled(form, data));
    assert.equal(Boolean(said), Boolean(there.error), JSON.stringify({ given, data, said, there }));
    if (said) bad++; else right++;
    for (const one of form) { const drawn = nodes(field(one, data, () => {}, { error: wrong(one, data[one.name], data) })); assert.ok(drawn.some((node) => ["input", "textarea", "button"].includes(node.tag)) || (one.of && !data[one.of]?.length), one.kind); }
  }
  assert.ok(right > 40 && bad > 40, right + " right, " + bad + " wrong");
});

test("pages 9 every built-in type of every board has a form that can be filled in and that the hub takes", (t) => {
  const own = {}, some = { text: "ab", number: 1, flag: true, count: "1", time: "2027-01-04T09:00", span: "30m", list: ["one", "two"], address: "@core/*", ref: "T12" };
  for (const add of [messages, environments, jobs, checks]) add(own);
  board(own, "notice", NOTICE_BOARD);
  board(own, "context", contextBoard);
  board(own, "role", { folder: new URL("../types/role/", import.meta.url), keys: {} });
  let all = 0;
  for (const of of ["message", "task", "env", "check", "notice", "context", "role"]) for (const type of list(own, of)) {
    if (type.aside) continue;
    const { form } = draw(type), data = {};
    for (const one of form.fields) data[one.name] = one.kind === "one" ? (one.of ? data[one.of]?.[0] : one.choices[0]) : one.kind === "list" ? (one.each?.type === "address" ? ["@core/*"] : some.list) : some[one.kind];
    assert.equal(firstWrong(form.fields, data), undefined, type.id);
    assert.doesNotThrow(() => type.fill(filled(form.fields, data)), type.id);
    all++;
  }
  t.diagnostic(all + " types");
});

test("a kind that nobody knows is a line of text that the hub checks, so a new kind never breaks a form", () => {
  const drawn = field({ name: "shape", kind: "polygon", about: "its corners" }, {}, () => {});
  assert.ok(nodes(drawn).some((node) => node.tag === "input"));
  assert.match(wordsIn(drawn), /The hub checks this field/);
  assert.equal(wrong({ name: "shape", kind: "polygon" }, "3 4 5"), undefined);
});

test("up to five choices stand side by side, more of them open as a list, and choices follow the field that they come from", () => {
  const parts = (tree) => nodes(tree).filter((node) => node.props), one = (choices) => parts(control({ name: "risk", kind: "one", choices }, {}, () => {}));
  assert.equal(one(["a", "b", "c", "d", "e"]).filter((node) => node.props.role === "radio").length, 5);
  assert.equal(one(["a", "b", "c", "d", "e", "f"]).filter((node) => node.props.role === "option").length, 6);
  const from = parts(control({ name: "own", kind: "one", of: "options" }, { options: ["small", "fast"] }, () => {}, { scope: "x" }));
  assert.deepEqual(from.filter((node) => node.props.role === "radio").map((node) => wordsIn(node)), ["small", "fast"]);
});

test("S6-03 a press on what is chosen takes it back, but not where an answer is needed", () => {
  const press = (field) => { let data = { right: "lead" }; const pressed = nodes(control(field, data, (name, value) => { data = { ...data, [name]: value }; })).filter((one) => one.props?.role === "radio"); pressed.find((one) => one.props["aria-checked"] === "true").props.onclick(); return data.right; }, field = { name: "right", kind: "one", choices: ["lead", "admin"] };
  assert.deepEqual([press(field), press({ ...field, must: true })], [undefined, "lead"]);
});

test("a sender recommends one of the choices that an answer has, and suggests words only where it has none", () => {
  const fields = ["options", "recommend", "because", "propose"].map((name) => ({ name, kind: name === "options" ? "list" : "text" })), names = (reply, data) => writtenFields({ form: { fields }, rules: { reply: { value: reply } } }, data).map(({ name }) => name).join();
  assert.equal(names({ choice: { type: "one", of: "options" } }, {}), "options");
  assert.equal(names({ choice: { type: "one", of: "options" } }, { options: ["a", "b"] }), "options,recommend");
  assert.equal(names({ choice: { type: "one", of: "options" } }, { options: ["a", "b"], recommend: "a" }), "options,recommend,because");
  assert.equal(names({}, {}), "options,propose");
});

test("a span is read as somebody writes it, and a time goes out with the offset of its place", () => {
  assert.deepEqual(["45m", " 2 h", "1d", "7", "1.5h", 1800000].map(msOf), [2_700_000, 7_200_000, 86_400_000, NaN, NaN, 1_800_000]);
  assert.equal(new Date(withOffset("2027-01-04T09:00")).getTime(), new Date(2027, 0, 4, 9).getTime());
});

test("a time to answer that a type sets in milliseconds is one of the usual ones, in words, and one's own is typed as 90m", () => {
  const due = (value, data = {}) => nodes(control({ name: "due", kind: "span", value }, data, () => {})).filter((node) => node.props), chosen = (all) => all.filter((node) => node.props.role === "option" && node.props["aria-selected"] === "true").map((node) => wordsIn(node));
  assert.match(chosen(due(14_400_000)).join(), /^in 4 h, \d\d:\d\d$/);
  assert.match(chosen(due(86_400_000)).join(), /^in 1 day, /);
  assert.equal(due(14_400_000, { due: 5_400_000 }).find((node) => node.tag === "input").props.value, "90m");
});

test("what a form holds goes out as the hub reads it: moments and spans in milliseconds, numbers as numbers, and nonsense as it was typed", () => {
  const send = { name: "send", args: [["text", "text"], ["due", "time"], ["at", "time"], ["every", "span"], ["most", "int"], ["to", "address"]].map(([name, kind]) => ({ name, kind })) }, at = 1_000_000;
  assert.deepEqual(shaped(send, { text: "2h", due: "2h", at: "10m", every: "30m", most: "8", to: ["@ada"], zone: undefined }, at), { text: "2h", due: "2h", at: 1_600_000, every: 1_800_000, most: 8, to: ["@ada"] }, "a message leaves its time to answer to the hub, because it begins when the message goes out");
  const later = { name: "notice.later", args: [{ name: "id", kind: "notice" }, { name: "when", kind: "time" }] };
  assert.deepEqual(shaped(later, { id: "N9", when: "2027-01-04T09:00" }, at), { id: "N9", when: new Date(2027, 0, 4, 9).getTime() });
  assert.deepEqual(shaped(later, { id: "N9", when: "soon" }, at), { id: "N9", when: "soon" }, "so the hub can say what is wrong");
});

test("S1-05 a request goes where the swarm decides unless a zone was chosen; whoever may hand it in only here and there sees which one it is", async () => {
  const { callOfDraft, composer, draftOf } = await import("../web/compose.js"), { verbs } = await import("../web/act.js"), { state } = await import("../web/store.js"), before = { ...state }, kind = { id: "order", verb: "order" };
  verbs.set("order", { name: "order", kind: "verb", right: "work", args: [{ name: "text" }, { name: "zone" }] });
  Object.assign(state, { ready: true, live: true, zones: new Map([["core", { id: "core", title: "Kernel", state: "open" }], ["ui", { id: "ui", title: "Pages", state: "open" }], ["old", { id: "old", title: "Past", state: "closed" }]]), who: { person: "user", rights: { "*": 5 } } });
  const draft = draftOf("new"), zone = () => { const all = nodes(composer("new")), at = all.find((one) => one.props?.["data-field"] === "zone"); return at && wordsIn(at); }, sent = () => callOfDraft(draft, kind)[1].zone;
  Object.assign(draft, { type: "order", text: "Draw it larger", data: {} });
  nodes(composer("new")).find((one) => one.props?.type === "button" && wordsIn(one) === "More").props.onclick();
  assert.equal(zone(), "Zone Zone The swarm decides The swarm decides Kernel Pages");
  assert.equal(sent(), undefined);
  draft.data.zone = "ui";
  assert.match(zone(), /^Zone Zone Pages The swarm decides /);
  assert.equal(sent(), "ui");
  draft.data = {};
  state.who = { person: "mara", rights: { "*": 0, core: 2, ui: 3 } };
  assert.equal(zone(), "Zone Zone Pages Pages", "she sees where it goes, and that nobody else decides");
  assert.equal(sent(), "ui");
  verbs.delete("order");
  Object.assign(state, before);
});

test("a message stands in the zone of its readers where its sender needs a right for it; whoever may write everywhere names none", async () => {
  const { callOfDraft } = await import("../web/compose.js"), { verbs } = await import("../web/act.js"), { state } = await import("../web/store.js"), before = { ...state };
  const zoneFor = (to, data = {}) => callOfDraft({ type: "note", to, text: "Look", data }, { id: "note", verb: "send", form: { fields: [], options: [] } })[1].zone;
  verbs.set("send", { name: "send", kind: "verb", right: "say", args: [{ name: "to" }, { name: "text" }, { name: "zone" }] });
  Object.assign(state, { ready: true, zones: new Map([["core", { id: "core" }], ["ui", { id: "ui" }]]), sessions: new Map([["ada", { name: "ada", zone: "ui" }]]), tasks: new Map([["t1", { id: "t1", n: 1, title: "One", zone: "core" }]]) });
  state.who = { person: "alice", rights: { "*": 0, core: 3, ui: 2 } };
  assert.deepEqual([["@lead"], ["@ada"], ["@core/build"], ["@T1"], ["@ada", "@T1"]].map((to) => zoneFor(to)), ["core", "ui", "core", "core", "core"]);
  assert.equal(zoneFor(["@lead"], { zone: "ui" }), "ui", "what she chose holds");
  state.who = { person: "user", rights: { "*": 5 } };
  assert.equal(zoneFor(["@ada"]), undefined);
  verbs.delete("send");
  Object.assign(state, before);
});
