import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";

const { team } = await import("../web/team.js"), { library } = await import("../web/library.js"), { rail } = await import("../web/rail.js"), { state } = await import("../web/store.js");
const ANSWERS = {
  zones: [{ id: "core.store", title: "Store", state: "open", all: { open: 0, done: 4 } }, { id: "core", title: "Core", state: "open", goal: "Reads and writes the log", isolated: true, all: { open: 6, done: 12 } }, { id: "old", title: "Old", state: "closed" }],
  types: { rows: [{ board: "message", id: "vote", title: "Vote", zh: "投票", about: "Decides by counting.", differs: "An approval has only yes and no.", used: { n: 3 } }, { board: "tag", id: "bug", title: "Bug", zh: "缺陷", about: "Corrects behavior.", differs: "Missing features are not bugs.", used: { n: 0 } }] },
  pyramid: [], modules: [], shelves: [{ kind: "report", n: 2, bytes: 2400, beside: 1 }],
};
globalThis.fetch = async (address) => { const name = /^\/api\/(\w+)/.exec(address)?.[1]; return Response.json(ANSWERS[name] ?? { error: "no such list" }, { status: name in ANSWERS ? 200 : 404 }); };
beforeEach(() => { speak("en"); state.ready = true; state.sessions = new Map([["cora", { name: "cora", role: "coord", zone: "core", model: "opus" }], ["ada", { name: "ada", role: "build", zone: "core", model: "astra" }]]); });
/** A place asks for what it shows; it is there with the next drawing. */
async function drawn(place, params) { place(params); await new Promise((done) => setTimeout(done, 5)); return place(params); }

test("W10 the zones stand as a tree, each with its coordinator, its agents and how far it is", async () => {
  const page = await drawn(team, { show: "zones" }), rows = nodes(page).filter((one) => one.tag === "tr").slice(1);
  assert.deepEqual(rows.map((one) => one.props.key), ["core", "core.store"], "what is closed is gone, what lies further in stands below");
  assert.deepEqual(rows.map((one) => nodes(one).find((node) => node.tag === "th").props.style), ["--deep: 0", "--deep: 1"]);
  assert.match(wordsIn(rows[0]), /Reads and writes the log.*cora.*6.*12 \/ 18/);
  assert.match(wordsIn(rows[1]), /the lead.*4 \/ 4/, "a zone without a coordinator is the lead's");
  assert.equal(nodes(rows[0]).filter((one) => /family astra/.test(one.props?.class ?? "")).length, 1);
});
test("S1-08 the team shows who is at it; whoever has done his work stands folded away, and only the models that are here can be chosen", async () => {
  const before = state.tasks, one = (name, more) => [name, { name, role: "build", zone: "core", state: "working", since: 1, ...more }];
  state.tasks = new Map([["t1", { id: "t1", n: 1, title: "Draw", state: "doing" }], ["t2", { id: "t2", n: 2, title: "Print", state: "done" }]]);
  state.sessions = new Map([one("ada", { model: "astra", task: "t1" }), one("ben", { model: "play", state: "idle", task: "t2" }), one("eve", { model: "play", state: "idle", task: "t1" }), one("cora", { role: "coord", model: "opus", state: "idle" }), one("gus", { model: "neon", ended: 5 })]);
  const page = await drawn(team, {}), said = wordsIn(page), rest = nodes(page).find((node) => node.tag === "details");
  assert.match(said, /1 at rest/);
  assert.match(wordsIn(rest), /^1 have done their work and wait for more .*ben/);
  for (const name of ["ada", "eve", "cora"]) { assert.match(said, new RegExp(name)); assert.doesNotMatch(wordsIn(rest), new RegExp(name)); }
  const model = nodes(page).filter((node) => node.props?.role === "listbox").map(wordsIn).find((words) => /All models/.test(words));
  assert.equal(model.replace(/\s+/g, " ").trim(), "All models GPT-6.3 Astra Opus 5.6 play");
  state.tasks = before;
});
test("W9 every type says what it is for and how it differs, in both languages, and one board at a time", async () => {
  assert.match(wordsIn(await drawn(library, { show: "types" })), /Vote vote Decides by counting\. An approval has only yes and no\. used 3 times.*Bug bug.*not used yet/);
  assert.doesNotMatch(wordsIn(library({ show: "types", kind: "tag" })), /Decides by counting/);
  speak("zh");
  assert.match(wordsIn(library({ show: "types" })), /投票 vote.*缺陷 bug/);
});
test("W9 the head of the library says how much lies there and what waits for somebody to choose", async () => {
  assert.match(wordsIn(await drawn(library, {})), /1 with two versions side by side/);
});
test("W10 a phone shows four places and all others behind More, which is lit when one is there", () => {
  const places = ["overview", "notices", "tasks", "messages", "library", "team"].map((id) => ({ id, title: id })), draw = (at) => nodes(rail(places[at], places, [])), more = (page) => page.find((one) => /more-places/.test(one.props?.class ?? ""));
  assert.equal(draw(0).filter((one) => /beyond/.test(one.props?.class ?? "")).length, 2);
  assert.equal(more(draw(0)).props["aria-current"], null);
  assert.equal(wordsIn(draw(0).find((one) => one.props?.key === "notices" && /rail-row/.test(one.props.class))), "notices", "a place has one name at every width");
  assert.equal(more(draw(5)).props["aria-current"], "page");
  assert.deepEqual(nodes(draw(0).find((one) => one.props?.id === "more-places")).filter((one) => one.tag === "a").map((one) => one.props.key), ["library", "team"]);
});
