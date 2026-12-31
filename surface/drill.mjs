import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { playground } from "./harbour.mjs";
import { guide } from "./guides.mjs";

export function assignments(name, table) {
  const page = guide(name);
  const mentioned = table.functions.filter(fn => !fn.quiet && page.includes("swarm " + fn.name.replace(".", " ")));
  const names = [...new Set(mentioned.map(fn => fn.name))];
  const tasks = names.slice(0, 5).map(cmd => ["help", ...cmd.split(".")]);
  for (const example of [["state"], ["task", "list"], ["inbox"], ["zone", "list"], ["me"]]) {
    if (tasks.length === 5) break;
    tasks.push(example);
  }
  return tasks;
}

async function playAttempt(world, name, task, commands, signal) {
  signal?.throwIfAborted();
  const dir = join(world.agents, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "story.json"), JSON.stringify([{ say: "finished", commands }]));
  const { client } = world;
  await client.do("agent.start", {
    name, text: "Check the available command: " + task.join(" "), zone: "core", harness: "play", model: "play", wait: true
  }, { signal });
  const turns = (await readFile(join(dir, "play.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const completed = turns.some(turn => turn.who === "agent" && turn.text === "finished");
  const { total } = await client.do("stats.show", { names: "usage", session: name }, { signal });
  await client.do("agent.close", { names: [name], why: "trial finished" }, { signal });
  return { completed, calls: commands.length, misses: 0, tokens: total.input + total.output, cost: total.cost ?? 0 };
}

async function realAttempt(world, { name, arm, task, skill, harness, model, ceiling, signal }) {
  signal?.throwIfAborted();
  const { client } = world;
  const prompt = [
    skill ? "Use the following skill guide:\n\n" + skill + "\n\n" : "",
    "In this isolated example swarm, inspect and run the appropriate command for: swarm " + task.join(" ") + ".",
    "Reply with a concise summary when done."
  ].join("");
  await client.do("agent.start", {
    name, text: prompt, zone: "core",
    ...(harness && { harness }),
    model,
    ceiling,
    wait: true
  }, { signal });
  let completed = false, calls = 0, misses = 0, tokens = 0, cost = 0;
  try {
    const info = await client.read("session", { id: name }, { signal }).catch(() => null);
    completed = Boolean(info && (info.turns > 0 || info.state === "idle" || info.state === "closed") && !info.why?.includes("failed"));
    const said = await client.read("said", { id: name }, { signal }).catch(() => null);
    const facts = Array.isArray(said?.facts) ? said.facts : [];
    const toolSteps = facts.filter(f => f.kind === "step" || f.kind === "command" || f.kind === "tool");
    calls = toolSteps.length || Math.max(1, info?.turns ?? 0);
    misses = toolSteps.filter(f => f.ok === 0 || f.ok === false).length;
    const usage = await client.do("stats.show", { names: "usage", session: name }, { signal }).catch(() => ({ total: {} }));
    const total = usage?.total ?? {};
    tokens = (total.input ?? 0) + (total.output ?? 0);
    cost = Number(total.cost ?? 0);
  } finally {
    await client.do("agent.close", { names: [name], why: "drill finished" }, { signal }).catch(() => {});
  }
  return { completed, calls, misses, tokens, cost };
}

function summarizeArm(acc) {
  const missRate = acc.calls > 0 ? Number((acc.misses / acc.calls).toFixed(4)) : 0;
  return { ...acc, missRate };
}

export async function drill(spec, signal) {
  const opts = typeof spec === "string" ? { name: spec } : (spec ?? {});
  const { name, model = "play", harness, spend = false, budget = 2, runAttempt, makeWorld } = opts;
  const isReal = model !== "play";
  if (isReal && !spend) throw Error("paid model drill requires spend authorization");
  const cap = Number.isFinite(budget) && budget > 0 ? budget : 2;
  const world = await (makeWorld ? makeWorld() : playground());
  try {
    const { client } = world;
    await client.do("zone.open", { id: "core", title: "Example" }, { signal });
    await client.do("set", { name: "startGap", value: "0" }, { signal });
    if (!isReal) {
      await client.do("harness.try", { id: "play", model: "play", spend: true }, { signal });
    } else if (harness && !runAttempt) {
      await client.do("harness.check", { id: harness }, { signal }).catch(() => {});
    }
    const tasks = assignments(name, client.table);
    const skillText = guide(name);
    let spent = 0, budgetExceeded = false;
    const result = {
      name,
      ...(harness && { harness }),
      model,
      simulated: !isReal,
      ...(isReal && { budget: cap, spent: 0, budgetExceeded: false })
    };
    for (const arm of ["with", "without"]) {
      const total = { completed: 0, calls: 0, misses: 0, tokens: 0, ...(isReal && { cost: 0 }) };
      for (const [i, task] of tasks.entries()) {
        signal?.throwIfAborted();
        if (isReal && spent >= cap) {
          budgetExceeded = true;
          break;
        }
        const sessionName = arm + "-" + (i + 1);
        let row;
        if (!isReal) {
          const commands = arm === "with" ? [["guide", name], task] : [task];
          row = await playAttempt(world, sessionName, task, commands, signal);
        } else {
          const remaining = Math.max(0.01, cap - spent);
          const attemptArgs = {
            world, name: sessionName, arm, task,
            skill: arm === "with" ? skillText : null,
            harness, model,
            ceiling: { cost: remaining, turns: 12, hours: 0.25 },
            signal
          };
          row = runAttempt ? await runAttempt(attemptArgs) : await realAttempt(world, attemptArgs);
        }
        total.completed += Number(Boolean(row.completed));
        total.calls += Number(row.calls ?? 0);
        total.misses += Number(row.misses ?? 0);
        total.tokens += Number(row.tokens ?? 0);
        if (isReal) {
          const cost = Number(row.cost ?? 0);
          total.cost = Number((total.cost + cost).toFixed(6));
          spent = Number((spent + cost).toFixed(6));
          if (spent >= cap) budgetExceeded = true;
        }
      }
      result[arm] = summarizeArm(total);
    }
    if (isReal) {
      result.spent = spent;
      result.budgetExceeded = budgetExceeded;
      result.delta = {
        completed: result.with.completed - result.without.completed,
        calls: result.with.calls - result.without.calls,
        missRate: Number((result.with.missRate - result.without.missRate).toFixed(4)),
        tokens: result.with.tokens - result.without.tokens,
        cost: Number((result.with.cost - result.without.cost).toFixed(6))
      };
    }
    return result;
  } finally { await world.stop(); }
}

if (import.meta.main) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const spec = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  const out = await drill(spec);
  process.stdout.write(JSON.stringify(out));
}
