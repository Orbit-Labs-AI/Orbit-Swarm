import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";
globalThis.fetch = async () => Response.json([]);

const { graph, place, tiesOf } = await import("../web/graph.js"), { blocksOf } = await import("../web/blocks.js"), { grouped } = await import("../web/ways.js"), { forget, state, use } = await import("../web/store.js"), { chainBar, chainOf } = await import("../web/chained.js");
beforeEach(() => { speak("en"); state.tasks.clear(); Object.assign(state, { notices: [], queue: [] }); });

const WIDE = 216, TALL = { doing: 52, waiting: 32 };
/** Some work with random needs, that of a zone and that of a module mixed: no two worlds of one seed differ. */
function world(seed, n) {
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (list) => list[Math.floor(rnd() * list.length)], tasks = [];
  for (let i = 0; i < n; i++) tasks.push({ id: "t" + i, n: i, zone: pick(["core", "ui", "docs"]), parent: pick([undefined, "m1", "m2"]), owner: pick([undefined, undefined, "ada", "ben"]), type: "build", size: pick(["S", "M", "L"]), state: pick(["doing", "waiting", "ready", "held"]), needs: tasks.filter(() => rnd() < 1.6 / n).map((one) => one.id) });
  return tasks;
}
const tallOf = (one) => TALL[one.state] ?? 40;

const isOf = (name) => (one) => one.props?.class?.split(" ").includes(name), cardsIn = (drawing) => nodes(drawing).filter(isOf("node")), zones = (some) => grouped(some, "zone");
test("P10 whatever has no line stands below the chains, in its zone and those that move first, never in a column of theirs", () => {
  const order = ["doing", "held", "ready", "waiting"];
  for (let seed = 1; seed <= 24; seed++) {
    const tasks = world(seed, 40), picture = graph(tasks, zones), [chains] = nodes(picture).filter(isOf("chains")), below = nodes(picture).filter(isOf("tiles")), ids = (cards) => cards.map(({ props }) => props.key);
    assert.deepEqual(ids(cardsIn(chains)).sort(), tiesOf(tasks).tied.map((one) => one.id).sort());
    assert.deepEqual([...ids(cardsIn(chains)), ...below.flatMap((one) => ids(cardsIn(one)))].sort(), tasks.map((one) => one.id).sort());
    for (const one of below) {
      const own = ids(cardsIn(one)).map((id) => tasks.find((task) => task.id === id)), moves = own.map((task) => order.indexOf(task.state));
      assert.equal(new Set(own.map((task) => task.zone)).size, 1);
      assert.deepEqual(moves, moves.toSorted((a, b) => a - b));
    }
  }
});

test("P10 a waiting card says for what, unless a line of the picture shows it", () => {
  const first = { id: "t1", n: 1, title: "Split a log", state: "doing", needs: [] }, second = { id: "t2", n: 2, title: "Read a line", state: "waiting", needs: ["t1"] }, third = { id: "t3", n: 3, title: "Count them", state: "ready", needs: [] };
  for (const one of [first, second, third]) state.tasks.set(one.id, one);
  state.queue = [{ task: "t3", why: "the account is not signed in", code: "signin" }];
  const said = (tasks) => cardsIn(graph(tasks, zones)).map((one) => wordsIn(one));
  assert.deepEqual(said([first, second, third]), ["Split a log", "Read a line", "Count them The account is not signed in"]);
  assert.deepEqual(said([second]), ["Read a line Waits for “Split a log”"]);
});

test("W4 each of the four ways shows every task with a line once, in the band of its group, and every line goes to the right", () => {
  for (let seed = 1; seed <= 24; seed++) for (const by of ["zone", "module", "agent", "state"]) {
    const tasks = world(seed, 40), ties = tiesOf(tasks), groups = grouped(ties.tied, by), plan = place(ties, groups, { head: 28, tallOf });
    assert.deepEqual(grouped(tasks, by).flatMap((group) => group.tasks).map((one) => one.id).sort(), tasks.map((one) => one.id).sort());
    groups.forEach(({ tasks: own, id }, i) => {
      for (const one of own) { const { y } = plan.spots.get(one.id); assert.ok(y >= plan.bands[i] && y + tallOf(one) <= (plan.bands[i + 1] ?? Infinity), `seed ${seed}: ${one.id} leaves the band ${id} of ${by}`); }
    });
    for (const { from, to } of plan.routes) assert.ok(plan.spots.get(from).x + WIDE < plan.spots.get(to).x);
  }
});

test("W4 what belongs to nobody stands last, and states follow the way of the work", () => {
  const tasks = world(3, 60), last = (by) => grouped(tasks, by).at(-1);
  assert.equal(last("agent").title, "Nobody yet");
  assert.equal(last("module").title, "Part of nothing larger");
  assert.deepEqual(grouped(tasks, "state").map((group) => group.id), ["held", "ready", "doing", "waiting"]);
  assert.match(grouped(tasks, "agent")[0].href, /open=session%2F/);
});

test("W4 more tasks than a picture holds are a card for each module and zone, tied without a circle, and no zone is missing", async () => {
  const modules = [{ id: "m1", n: 1, type: "module", title: "Reading", zone: "core", progress: { tasks: { done: 6, doing: 1, waiting: 3 } } }, { id: "m2", n: 2, type: "module", parent: "m1", title: "Pictures", zone: "core", progress: { tasks: { done: 2, ready: 2 } } }];
  globalThis.fetch = async () => Response.json(modules.map((one) => ({ ...one, progress: { all: 1, ...one.progress } })));
  forget("bundles"); // the tests above have asked for it as well
  state.seq++;
  use("bundles", "modules", {}, { every: 5000 });
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
  const task = (id, parent, zone, needs = []) => ({ id, parent, zone, needs, state: "waiting" }), rows = [{ zone: "core", state: "done", n: 6 }, { zone: "ui", state: "doing", n: 2 }, { zone: "ui", state: "done", n: 3 }, { zone: "docs", state: "waiting", n: 4 }];
  const blocks = blocksOf([task("a", "m1", "core", ["c"]), task("b", "m2", "core"), task("c", undefined, "ui", ["b"])], undefined, rows), of = (id) => blocks.find((one) => one.id === id);
  assert.deepEqual(blocks.map((one) => one.title), ["Reading", "ui", "docs"]); // a module inside another one doesn't show from the outside
  assert.deepEqual(of("task/m1").far, { done: 6, busy: 1, all: 10 });
  assert.deepEqual(of("zone/ui").far, { done: 3, busy: 2, all: 5 });
  assert.equal(of("zone/ui").state, "doing");
  const plan = place(tiesOf(blocks), [{ id: "all", tasks: blocks }]);
  assert.equal(plan.routes.length, 1); // each waits for the other: one of the two lines has to go
  assert.deepEqual(blocksOf([task("b", "m2", "core"), task("d", "m1", "core")], "m1", rows.slice(0, 1)).map((one) => one.title), ["Pictures", "core"]);
});

test("W4 the words of a chain count what is before and after, and a chain that nobody knows is none", async () => {
  state.tasks.set("t1", { id: "t1", n: 1, title: "Read a page", state: "waiting" });
  const words = wordsIn(chainBar({ id: "t1", before: ["a", "b", "c"], after: ["d"], done: 2, left: 3 }));
  assert.match(words, /Read a page.*3 before it, 2 done.*1 after it.*the longest way takes 3 steps more/);
  assert.match(wordsIn(chainBar({ id: "t1", before: [], after: [], done: 0, left: 1 })), /nothing before it.*nothing after it/);
  assert.equal(nodes(chainBar({ id: "t1" })).filter((one) => one.tag === "span").length, 0); // its numbers are on their way
  globalThis.fetch = async () => Response.json({ error: "not there" }, { status: 404 });
  chainOf("t404");
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
  assert.equal(chainOf("t404"), undefined);
});
