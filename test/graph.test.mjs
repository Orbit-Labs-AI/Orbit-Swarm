import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundle, criticalPath, depths, order, overlap, rank } from "../modules/task/graph.mjs";

const task = (id, needs = [], extra) => ({ id, needs, zone: "work", size: "S", ...extra });

test("graph follows local edges, names just the cycle and ranks the longest path first", () => {
  const tasks = [task("last", ["mid"]), task("mid", ["first"], { size: "L" }), task("first", ["outside"]), task("other")];
  assert.deepEqual(criticalPath(tasks), ["first", "mid", "last"]);
  assert.equal(depths(tasks).get("last"), 2);
  assert.equal(rank(tasks.slice(2).reverse(), tasks)[0].id, "first");
  tasks[2].needs = ["mid"];
  assert.deepEqual(order(tasks).circle, ["mid", "first", "mid"]);
});

test("packing respects the size bound and never turns an outside dependency into a cycle", () => {
  const one = task("one", [], { areas: ["lib"] }), two = task("two", ["one"], { size: "L" });
  const three = task("three", ["two"], { areas: ["lib/a"] });
  assert.equal(bundle([one, two, three]).size, 0);
  const packs = bundle([one, task("four", ["one"]), task("five", ["four"])], 2);
  assert.equal(packs.size, 2);
  assert.equal(packs.get("one"), packs.get("four"));
});

test("a directory, glob or normalized spelling conflicts with the file, a similar prefix does not", () => {
  for (const area of ["src", "./src/", "src/**/*.js", "src/a*", "src/lib/../a.js"]) assert.ok(overlap(area, "src/a.js"), area);
  assert.ok(!overlap("src/a", "src/a.js"));
  assert.ok(!overlap("src", "src2/a"));
});
