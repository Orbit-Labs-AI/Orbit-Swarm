import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root } from "./kernel.mjs";
import { table } from "../core/table.mjs";
import { errorBody } from "../core/answer.mjs";

test("K5 wrong arguments and missing objects never become internal defects", async t => {
  const hub = kernel(t);
  await hub.start();
  await hub.do("zone.open", { words: ["core", "Core"] });
  await hub.do("task.add", { words: ["Unassigned"], options: { zone: "core" } });
  person(hub, "ben");
  await hub.do("say", { words: ["@ben", "First message"] });

  const broken = {};
  async function check(name, input) {
    try {
      await hub.do(name, input);
    } catch (error) {
      if (errorBody(error).error === "broken") broken[name] = error.message;
    }
  }

  for (const { name, args } of table(hub, { visible: () => true }).functions) {
    await check(name, { options: { unknownOption: true } });
    await check(name, { args: { [args[0]?.name ?? "extra"]: {} } });
    if (args.some(a => a.must)) await check(name, {});
  }

  const wrong = "not an id";
  for (const [name, words = [], options] of [
    ["lead.show"], ["lead.mode", ["elected"]], ["lead.vote", ["spare"]], ["lead.pass", ["spare"]],
    ["lead.take"], ["link.rename", ["spare"]], ["link.cut", ["spare"]], ["link.check"], ["link.add", ["xx"]], ["zone.move", ["core"], { home: "nowhere" }],
    ["agent.set", ["ben"], { model: wrong }], ["agent.set", ["ben"], { trust: wrong }],
    ["agent.go", ["ben"]], ["agent.hold", ["ben"]], ["answer", ["1"]], ["withdraw", ["1", "why"]],
    ["chapter.list", [], { page: wrong }], ["guard.try", [], { set: "1" }], ["kit.allow", ["missing"]],
    ["log.trace", [""]], ["stats.check"], ["translate", ["missing"]], ["stats.show", ["usage"], { by: wrong }],
    ["prefer.add", ["priority =="], { never: "bad", why: "test" }],
    ["prefer.add", ["priority == 1"], { only: "offer.family = bad", why: "test" }],
    ["repo.free", ["core"]], ["repo.hold", ["core", "why"]], ["repo.issue"], ["repo.pull", ["T1"]],
    ["repo.land", ["T1", "main"]], ["repo.revert", ["T1", "main"]], ["repo.set", ["core"], { path: root + "/missing" }],
    ["trouble.add", ["what"]], ["trouble.fix", ["1", "why"]], ["trouble.join", ["1", "1"]],
    ["trouble.send", ["1"]], ["trouble.retry", ["1"]]
  ]) await check(name, { words, options });
  for (const name of ["task.graph", "task.list"])
    await check(name, { options: { period: wrong } });
  for (const name of ["usage", "window", "series"]) await check("stats.show", { words: [name], options: { period: wrong } });
  assert.deepEqual(broken, {});
});
