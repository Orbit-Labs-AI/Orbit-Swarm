import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { behind, chain, criticalPath, order, reviewEdges } from "../modules/task/graph.mjs";

const task = (id, needs = [], extra) => ({ id, needs, size: "S", ...extra });

test("C5 C11 inherited gates, a circle through a module and both sides of a chain", () => {
  const tasks = [task("outer", ["input"]), task("inner", [], { parent: "outer" }),
    task("part", [], { parent: "inner" }), task("input"), task("use", ["outer"]), task("solo")];
  assert.deepEqual(criticalPath(tasks), ["input", "part", "inner", "outer", "use"]);
  assert.deepEqual(chain(tasks, "inner"), {
    before: ["input", "part"], after: ["outer", "use"], longest: criticalPath(tasks)
  });
  assert.deepEqual(chain(tasks, "solo"), { before: [], after: [], longest: [] });
  assert.equal(chain(tasks, "absent"), undefined);
  tasks[3].needs.push("part");
  assert.deepEqual(order(tasks).circle, ["input", "part", "input"]);
});

test("C11 a deep chain uses neither recursion nor the transitive closure of all tasks", () => {
  const tasks = Array.from({ length: 12000 }, (_, i) => task(i, [i + 1]));
  assert.equal(chain(tasks, 1).before.length, tasks.length - 2);
});

test("J2 pulls count descendants once, compared with a walk from every task on seeded graphs", () => {
  let seed = 914;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let run = 0; run < 30; run++) {
    const tasks = [];
    for (let id = 0; id < 70; id++) tasks.push(task(id, tasks.filter(() => random() < .09).map(t => t.id)));
    const cost = t => 1 + t.id % 4, weights = behind(tasks.toReversed(), cost);
    for (const root of tasks) {
      let total = 0;
      const seen = new Set([root.id]);
      for (const t of tasks) if (t.needs.some(id => seen.has(id))) {
        seen.add(t.id);
        total += cost(t);
      }
      assert.equal(weights.get(root.id), total);
    }
  }
});

test("C5 Several homes: local edits need the lead only on a path between outside marks", () => {
  const local = [task("u"), task("v", ["out"]), task("out", ["away"]), task("in", ["u"])]
    .map(t => ({ ...t, home: "one" }));
  const other = { ...task("away"), home: "two" };
  const rows = [...local, other], proposed = rows.map(t => t.id === "u" ? { ...t, needs: ["v"] } : t);
  assert.deepEqual(reviewEdges(rows, proposed), { lead: false });
  assert.deepEqual(reviewEdges(rows, proposed, ["in"]), { lead: true });
  assert.deepEqual(reviewEdges(local, rows), { lead: true });
  const edited = rows.map(t => t.id === "in" ? { ...t, parent: "v" } : t);
  assert.deepEqual(reviewEdges(rows, edited, ["in"]), { lead: true });
  other.needs = ["in"];
  assert.deepEqual(reviewEdges(rows, proposed).circle, ["u", "v", "out", "away", "in", "u"]);
});
