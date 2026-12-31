import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { drill } from "../surface/drill.mjs";

test("H5 drill.skill requires --spend and local owner terminal confirmation for real models, and forwards budget ceiling", async t => {
  const hub = kernel(t);
  const jobs = [];
  hub.jobs.set("drill.skill", {
    ...hub.jobs.get("drill.skill"),
    run: async (_h, job) => {
      jobs.push(job.data);
      return { ok: true, data: job.data };
    }
  });
  await hub.start();

  // Paid model without --spend is rejected with person error
  await assert.rejects(
    hub.do("drill.skill", { args: { name: "swarm-task", model: "claude-sonnet-4" } }, local),
    { error: "person" }
  );

  // Paid model with --spend from non-terminal caller (e.g., web/device surface) is rejected
  const webOwner = { name: "user", person: "user", role: "user", trust: "own", proof: "device", surface: "web" };
  await assert.rejects(
    hub.do("drill.skill", { args: { name: "swarm-task", model: "claude-sonnet-4", spend: true } }, webOwner),
    { error: "person" }
  );

  // Invalid budget ceiling is rejected
  await assert.rejects(
    hub.do("drill.skill", { args: { name: "swarm-task", model: "claude-sonnet-4", spend: true, budget: 0 } }, local),
    { error: "usage" }
  );

  // Local owner terminal with --spend and --budget schedules the real-model drill job
  const res = await hub.do("drill.skill", {
    args: { name: "swarm-task", harness: "pi", model: "claude-sonnet-4", spend: true, budget: 1.5 }
  }, local);
  assert.equal(res.ok, true);
  assert.deepEqual(jobs, [{ name: "swarm-task", model: "claude-sonnet-4", harness: "pi", spend: true, budget: 1.5 }]);
});

test("H5 real-model drill runs paired with/without arms in isolated playground, measures miss rate q, and enforces budget ceiling", async () => {
  let stopped = false;
  const calls = [];
  const fakeWorld = async () => ({
    client: {
      table: {
        functions: [
          { name: "task.add", quiet: false },
          { name: "task.list", quiet: false },
          { name: "task.take", quiet: false },
          { name: "task.hand", quiet: false },
          { name: "task.show", quiet: false }
        ]
      },
      async do() { return {}; }
    },
    async stop() { stopped = true; }
  });

  // Refuses real model when spend !== true
  await assert.rejects(
    drill({ name: "swarm-task", model: "claude-sonnet-4", spend: false, makeWorld: fakeWorld }),
    /spend authorization/
  );

  // Runs paired tasks, tracks completion/calls/missRate/tokens/cost, and stops once budget ceiling is reached
  const result = await drill({
    name: "swarm-task",
    harness: "pi",
    model: "claude-sonnet-4",
    spend: true,
    budget: 0.75,
    makeWorld: fakeWorld,
    async runAttempt({ arm, name, skill, ceiling }) {
      calls.push({ arm, name, hasSkill: Boolean(skill), ceiling: ceiling.cost });
      return arm === "with"
        ? { completed: true, calls: 2, misses: 0, tokens: 500, cost: 0.1 }
        : { completed: false, calls: 4, misses: 2, tokens: 900, cost: 0.2 };
    }
  });

  assert.equal(stopped, true, "isolated playground must always be stopped");
  assert.equal(result.simulated, false);
  assert.equal(result.harness, "pi");
  assert.equal(result.model, "claude-sonnet-4");
  assert.equal(result.budget, 0.75);
  assert.equal(result.budgetExceeded, true);
  // 5 'with' attempts = $0.50, then 2 'without' attempts = $0.40 -> stops after reaching $0.75 ceiling (never runs all 5 without)
  assert.equal(result.with.completed, 5);
  assert.equal(result.with.missRate, 0);
  assert.equal(result.without.calls, 8);
  assert.equal(result.without.misses, 4);
  assert.equal(result.without.missRate, 0.5);
  assert.ok(calls.filter(c => c.arm === "with").every(c => c.hasSkill));
  assert.ok(calls.filter(c => c.arm === "without").every(c => !c.hasSkill));
  assert.equal(calls.filter(c => c.arm === "without").length, 2);
});
