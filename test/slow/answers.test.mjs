import "../home.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { lex, parse } from "../../surface/line.mjs";
import { exampleSwarm } from "../example.mjs";

// Exercise the command table through an isolated door, including the formatting done on the hub.
const local = new Set(["member.invite", "program.add", "task.add", "ask", "say", "stats.mark", "alert.add",
  "price.set", "log.note", "trouble.add", "write", "type.show", "usage", "note", "order", "file.undo"]);

test("J4 spoken examples contain readable words rather than empty fields or internal values", async t => {
  const open = await exampleSwarm(t);
  const { client } = await open("user");
  const broken = {}, tried = new Set();
  for (const fn of client.table.functions) for (const line of fn.eg ?? []) {
    const { name, args } = parse(client.table, lex(line.slice(6)));
    if (fn.secret || name.startsWith("talk.") || name === "agent.find" || (fn.kind !== "read" || fn.waits) && !local.has(name)) continue;
    let result;
    try {
      result = await client.do(name, args, { key: randomUUID(), form: { as: "words" }, signal: AbortSignal.timeout(1800) });
    } catch (error) {
      if (error.status >= 400 && error.status < 500) continue;
      throw Error(name, { cause: error });
    }
    tried.add(name);
    if (name === "agent.show") assert.doesNotMatch(result.text, /\b(?:origin|shift|since|noted|held):/);
    if (name === "me") assert.match(result.text, /You are user/);
    const bad = result.text.split("\n").find(s => /\b(?:\d{13}|undefined)\b|\bnone\b(?! yet)|\[object Object\]/.test(s));
    if (bad || !result.text.trim()) broken[name] = bad?.slice(0, 100) ?? "empty";
  }
  assert.deepEqual(broken, {});
  assert.ok(tried.has("agent.show") && tried.has("task.list") && tried.has("log.list"));
});
