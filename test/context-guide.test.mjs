import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { exercise } from "./example.mjs";
import { openZone } from "../modules/zone.mjs";
import { local } from "../core/rights.mjs";
import { split } from "../core/text.mjs";
import { guide } from "../surface/guides.mjs";

test("B4 the bundled context skill and every example work on a fresh board", async t => {
  const h = kernel(t);
  await h.start();
  openZone(h, "core", {}, "user");
  const name = "swarm-context", part = await h.do("kit.show", { args: { zone: "core", role: "build", part: "skill/" + name } }, local);
  const text = guide(name);
  assert.equal((await h.objects.get(part.files[0].digest)).toString(), text);
  const examples = await exercise(name, text, ({ command }) => {
    const [first, ...args] = command.match(/"[^"]*"|'[^']*'|[^ ]+/g).map(w => w.startsWith('"') ? JSON.parse(w) : w);
    const nested = first + "." + args[0], key = h.verbs.has(nested) || [...h.reads.values()].some(r => r.command === nested) ? nested : first;
    return h.do(key, split(key === first ? args : args.slice(1)), local);
  });
  assert.ok(examples >= 6);
  const current = await h.do("read", { args: { what: ["core:/plans/parser.md"] } }, local);
  assert.equal(current.version, 2);
  assert.equal(current.text, "Members can propose.");
});
