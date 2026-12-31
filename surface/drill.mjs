import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { playground } from "./harbour.mjs";
import { guide } from "./guides.mjs";

function assignments(name, table) {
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

async function attempt(world, name, task, commands, signal) {
  signal.throwIfAborted();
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
  return { completed, calls: commands.length, tokens: total.input + total.output };
}

export async function drill(name, signal) {
  const world = await playground();
  try {
    const { client } = world;
    await client.do("zone.open", { id: "core", title: "Example" }, { signal });
    await client.do("set", { name: "startGap", value: "0" }, { signal });
    await client.do("harness.try", { id: "play", model: "play", spend: true }, { signal });
    const tasks = assignments(name, client.table);
    const result = { name, model: "play", simulated: true };
    for (const arm of ["with", "without"]) {
      const total = result[arm] = { completed: 0, calls: 0, tokens: 0 };
      for (const [i, task] of tasks.entries()) {
        const commands = arm === "with" ? [["guide", name], task] : [task];
        const row = await attempt(world, arm + "-" + (i + 1), task, commands, signal);
        total.completed += Number(row.completed);
        total.calls += row.calls;
        total.tokens += row.tokens;
      }
    }
    return result;
  } finally { await world.stop(); }
}
