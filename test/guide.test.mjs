import { kernel, root } from "./kernel.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { split, take } from "../core/text.mjs";
import { CODE } from "../core/paths.mjs";
import { guide } from "../surface/guides.mjs";

test("each command printed in a role guide matches the installed CLI and takes its arguments", t => {
  const hub = kernel(t), errors = [];
  for (const file of fs.readdirSync(CODE + "/guide").filter(f => f.endsWith(".md"))) {
    const body = fs.readFileSync(CODE + "/guide/" + file, "utf8");
    for (const [, command] of body.matchAll(/(?:`|^)swarm ([^`\n]+)(?:`|$)/gm)) {
      const [first, ...args] = [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
      try {
        if (first === "help") assert.ok(!args.length || [...hub.verbs.keys()].some(k => k.split(".")[0] === args[0]));
        else if (first === "guide") assert.ok(guide(args[0]));
        else if (first === "server") assert.equal(args.length, 0);
        else if (first === "run" && args[0] === "--") assert.ok(args.length > 1);
        else {
          const nested = first + "." + args[0], read = [...hub.reads.values()].find(r => r.command === nested);
          const key = read || hub.verbs.has(nested) ? nested : first;
          const verb = hub.verbs.get(key) ?? read ?? [...hub.reads.values()].find(r => r.command === key);
          if (!verb) throw new Error("unknown command");
          const given = take(verb.parts, split(key === first ? args : args.slice(1)));
          if (key === "need") assert.ok(given.why && ["act", "decide", "read"].includes(given.form));
        }
      } catch (error) { errors.push(`${file}: swarm ${command}: ${error.message}`); }
    }
  }
  assert.deepEqual(errors, []);
});

test("the module printed in the README reads committed work in its zone only", async t => {
  const source = /\x60{3}js\n([\s\S]*?)\n\x60{3}/.exec(fs.readFileSync(CODE + "/README.md", "utf8"))[1];
  fs.mkdirSync(root + "/modules");
  for (const file of fs.readdirSync(CODE + "/modules")) fs.symlinkSync(CODE + "/modules/" + file, root + "/modules/" + file);
  fs.writeFileSync(root + "/modules/finished.mjs", source);
  fs.mkdirSync(root + "/core");
  const file = root + "/core/modules.mjs", registry = fs.readFileSync(CODE + "/core/modules.mjs", "utf8");
  fs.writeFileSync(file, registry.replace('  load("log"),', '  load("log"),\n  load("finished"),'));
  const { MODULES } = await import(file);
  const hub = kernel(t, ":memory:", MODULES);
  for (const id of ["core", "other", "none"]) hub.tables.zone.add({ id, title: id, opened: 1 });
  for (const [zone, text] of [["core", "first"], ["other", "outside"], ["core", "last"]]) hub.events.add({ kind: "task.done", zone, text, at: hub.now() });
  assert.equal(await hub.do("finished", { words: ["core"], options: { limit: 1 } }), "last");
  assert.equal(await hub.do("finished", { words: ["none"] }), "nothing yet");
});

test("T9 the task and verifier skills pass each worked command through the installed command grammar", t => {
  const hub = kernel(t), reads = new Map([...hub.reads.values()].map(r => [r.command, r]));
  const commands = [];
  for (const skill of ["swarm-plan", "swarm-task", "swarm-verify"]) {
    const source = fs.readFileSync(CODE + "/skills/" + skill + "/SKILL.md", "utf8");
    for (const [, line] of source.matchAll(/^swarm (.+)$/gm)) {
      const [verb, ...args] = [...line.replace(/\s+#.*$/, "").matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
      const name = verb + "." + args[0], nested = hub.verbs.get(name) ?? reads.get(name);
      const spec = nested ?? hub.verbs.get(verb) ?? reads.get(verb);
      assert.ok(spec, line);
      const parsed = take(spec.parts, split(nested ? args.slice(1) : args));
      if (name === "task.add") assert.deepEqual(parsed.tags, ["bug"]);
      if (name === "plan.load") assert.equal(parsed.request, "T5");
      if (name === "check.add") {
        const { id } = hub.verbs.get(name).run(hub, parsed, { name: "user", person: "user", role: "user", trust: "own" });
        const check = hub.tables.checks.get(id);
        assert.equal(check.command, "node --test test/undo.test.mjs");
        assert.deepEqual(check.code, ["test/undo.test.mjs"]);
      }
      if (name === "check.judge" && parsed.result === "pass") assert.ok(parsed.saw.length);
      commands.push(nested ? name : verb);
    }
  }
  assert.ok(["plan.check", "task.add", "task.hand", "task.take", "task.split", "check.add", "check.judge", "check.try", "proof.show"].every(k => commands.includes(k)));
});
