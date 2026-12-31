import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel, person, speaker } from "./kernel.mjs";
import { paired } from "./paired.mjs";
import { local } from "../core/rights.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";

const member = (hub, id, zone, level) => {
  if (!hub.tables.person.get(id)) hub.tables.person.add({ id, title: id, state: "open", salt: id, at: hub.now() });
  hub.tables.granted.add({ person: id, zone, level, by: "user", at: hub.now() });
  return { name: id, person: id, role: "member", trust: "member", proof: "device" };
};

const flatBook = (count, zone = "core") =>
  `# Batch of ${count}\n## ${zone}: ${zone}\n` +
  Array.from({ length: count }, (_, i) => `### item${i + 1}: Task ${i + 1}\ndone: verified ${i + 1}\n`).join("");

const nestedBook = (levels, prefix = "lvl", zone = "core") => {
  const lines = [`# Nested ${levels}`, `## ${zone}: ${zone}`];
  for (let i = 1; i <= levels; i++) {
    lines.push(`${"#".repeat(i + 2)} ${prefix}${i}: Level ${i}`);
    lines.push(`done: level ${i} verified`);
  }
  return lines.join("\n");
};

test("task book allows 300 tasks and refuses 301 in both plan.check and plan.load without writing anything", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const ok = flatBook(300), over = flatBook(301);

  const checkOk = hub.read("plan", { book: { name: "ok.md", text: ok } });
  assert.deepEqual(checkOk.errors, []);
  assert.equal(checkOk.tasks.length, 300);

  const checkOver = hub.read("plan", { book: { name: "over.md", text: over } });
  assert.match(checkOver.errors.join("\n"), /at most 300 tasks.*301/);

  await assert.rejects(
    hub.do("plan.load", { args: { book: { name: "over.md", text: over } } }, local),
    /at most 300 tasks.*301/
  );
  assert.equal(hub.tables.task.count(), 0);

  await hub.do("plan.load", { args: { book: { name: "ok.md", text: ok } } }, local);
  assert.equal(hub.tables.task.count("kind != 'request'"), 300);
});

test("nesting allows 8 levels across books, task.split, task.add --parent and hands, and refuses level 9", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  const worker = speaker(hub, person(hub, "builder", { zone: "core" }));

  // Load 4-level book under a request (levels 1..4)
  await hub.do("plan.load", { args: { book: { name: "top.md", text: nestedBook(4, "top") } } }, local);
  const lvl4 = hub.tables.task.first("WHERE key = ?", "top1/top2/top3/top4");
  assert.ok(lvl4);

  // Split level 4 with another 4-level book -> reaches level 8 (allowed)
  await hub.do("task.take", { args: { id: lvl4.id } }, worker);
  await hub.do("task.split", { args: { id: lvl4.id, book: { name: "sub.md", text: nestedBook(4, "sub") } } }, worker);
  const lvl8 = hub.tables.task.first("WHERE key LIKE ?", "%sub1/sub2/sub3/sub4");
  assert.ok(lvl8, "level 8 task should be created");

  // Adding a child under level 8 -> level 9 (refused)
  await assert.rejects(
    hub.do("task.add", { args: { title: "Too deep", zone: "core", parent: lvl8.id } }, local),
    /at most 8 levels/
  );

  // Splitting level 8 -> level 9 (refused; task.split already assigned lvl8 to worker)
  await assert.rejects(
    hub.do("task.split", { args: { id: lvl8.id, book: { name: "deep.md", text: nestedBook(1, "too") } } }, worker),
    /exceeds 8 levels.*level 9/
  );

  // Splitting level 6 with a 3-level book (reaches 9) is refused, while 2-level (reaches 8) succeeds
  const lvl7 = hub.tables.task.get(lvl8.parent);
  const lvl6 = hub.tables.task.get(lvl7.parent);
  const branch6 = await hub.do("task.add", { args: { title: "Sibling at 6", zone: "core", parent: lvl6.parent } }, local);
  await hub.do("task.take", { args: { id: branch6.id } }, worker);
  await assert.rejects(
    hub.do("task.split", { args: { id: branch6.id, book: { name: "three.md", text: nestedBook(3, "br") } } }, worker),
    /exceeds 8 levels.*level 9/
  );
  await hub.do("task.split", { args: { id: branch6.id, book: { name: "two.md", text: nestedBook(2, "ok") } } }, worker);
  assert.ok(hub.tables.task.first("WHERE key LIKE ?", "%ok1/ok2"));

  // Adding hands: 2 under level 7 puts hands at level 9 (refused atomically)
  const before = hub.tables.task.count();
  await assert.rejects(
    hub.do("task.add", { args: { title: "Hands too deep", zone: "core", parent: lvl7.id, line: ["hands: 2"] } }, local),
    /at most 8 levels/
  );
  assert.equal(hub.tables.task.count(), before);

  // Standalone task.add chain without a request allows 8 levels and refuses level 9
  let parent = null;
  for (let i = 1; i <= 8; i++) {
    const row = await hub.do("task.add", { args: { title: "Chain " + i, zone: "core", ...(parent && { parent }) } }, local);
    parent = row.id;
  }
  await assert.rejects(
    hub.do("task.add", { args: { title: "Chain 9", zone: "core", parent } }, local),
    /at most 8 levels/
  );
});

test("openTasks defaults to 10,000, enforces per-person cap across add/plan/reopen/zone-move, and respects member & zone-admin rights", async t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  openZone(hub, "docs", {}, "user");
  openZone(hub, "secret", {}, "user");
  assert.equal(hub.setting("openTasks"), 10000);

  await assert.rejects(hub.do("set", { args: { name: "openTasks", value: "0" } }, local), /positive whole number/);
  await assert.rejects(hub.do("set", { args: { name: "openTasks", value: "-5" } }, local), /positive whole number/);
  await hub.do("set", { args: { name: "openTasks", value: "5" } }, local);

  const alice = member(hub, "alice", "core", 3); // work in core
  hub.tables.granted.add({ person: "alice", zone: "docs", level: 3, by: "user", at: hub.now() });
  const bob = member(hub, "bob", "core", 5); // zone admin in core ONLY

  // Member with few rights cannot raise openTasks globally (404 hidden) or per zone (403/404)
  await assert.rejects(hub.do("set", { args: { name: "openTasks", value: "99" } }, alice), err => err.status === 403 || err.status === 404);
  await assert.rejects(hub.do("set", { args: { name: "openTasks", value: "99", zone: "core" } }, alice), err => err.status === 403 || err.status === 404);

  // Zone admin CAN adjust core's limit, CANNOT adjust global limit
  await assert.rejects(hub.do("set", { args: { name: "openTasks", value: "99" } }, bob), err => err.status === 403 || err.status === 404);
  await hub.do("set", { args: { name: "openTasks", value: "3", zone: "core" } }, bob);
  assert.equal(hub.setting("openTasks", "core"), 3);
  assert.equal(hub.setting("openTasks"), 5);

  // User fills secret zone up to 5 open tasks; alice's limit and preview are unaffected & leak nothing
  for (let i = 1; i <= 5; i++) await hub.do("task.add", { args: { title: "Secret " + i, zone: "secret" } }, local);
  await assert.rejects(hub.do("task.add", { args: { title: "User 6th", zone: "docs" } }, local), { code: "much", message: /open task limit \(5\)/ });
  // Automated hub repair task still succeeds when user is at cap
  const repair = addTask(hub, { zone: "core", kind: "fix", title: "Resolve trouble", person: "user", spec: { trouble: 1 } }, "hub");
  assert.ok(repair.id);

  // Alice adds 3 tasks in core (hits core zone limit 3)
  const a1 = await hub.do("task.add", { args: { title: "Alice core 1", zone: "core" } }, alice);
  const a2 = await hub.do("task.add", { args: { title: "Alice core 2", zone: "core" } }, alice);
  const a3 = await hub.do("task.add", { args: { title: "Alice core 3", zone: "core" } }, alice);
  await assert.rejects(
    hub.do("task.add", { args: { title: "Alice core 4", zone: "core" } }, alice),
    { code: "much", message: /zone core open task limit \(3\)/ }
  );
  // Alice's plan.check also reports core zone limit upfront, and plan.load leaves zero extra rows
  const previewOver = hub.read("plan", { book: { name: "a.md", text: flatBook(1, "core") } }, alice);
  assert.match(previewOver.errors.join("\n"), /zone core open task limit \(3\)/);
  const countBeforeLoad = hub.tables.task.count();
  await assert.rejects(
    hub.do("plan.load", { args: { book: { name: "a.md", text: flatBook(1, "core") } } }, alice),
    { code: "much", message: /zone core open task limit \(3\)/ }
  );
  assert.equal(hub.tables.task.count(), countBeforeLoad);

  // Alice CAN still add 2 tasks in docs (reaching her board-wide limit 5), but cannot move one into core
  const d1 = await hub.do("task.add", { args: { title: "Alice docs 1", zone: "docs" } }, alice);
  await assert.rejects(
    hub.do("task.set", { args: { id: d1.id, line: ["zone: core"] } }, alice),
    { code: "much", message: /zone core open task limit \(3\)/ }
  );
  const d2 = await hub.do("task.add", { args: { title: "Alice docs 2", zone: "docs" } }, alice);
  await assert.rejects(
    hub.do("task.add", { args: { title: "Alice docs 3", zone: "docs" } }, alice),
    { code: "much", message: /open task limit \(5\)/ }
  );

  // Even if zone admin raises core above global (e.g. 20), alice STILL cannot exceed global limit 5
  await hub.do("set", { args: { name: "openTasks", value: "20", zone: "core" } }, bob);
  await assert.rejects(
    hub.do("task.add", { args: { title: "Alice core over global", zone: "core" } }, alice),
    { code: "much", message: /open task limit \(5\)/ }
  );
  await hub.do("set", { args: { name: "openTasks", value: "3", zone: "core" } }, bob);

  // Holding a task keeps it open; freeing/reopening a held task at cap is allowed; dropping frees a slot; reopening dropped at cap is refused
  await hub.do("task.hold", { args: { id: a1.id, why: "pause" } }, alice);
  await hub.do("task.free", { args: { id: a1.id } }, alice);
  hub.modules.task.move(hub, a1.id, "held", "hub", { text: "system hold" });
  await hub.do("task.reopen", { args: { id: a1.id, why: "resume system held" } }, alice);
  await hub.do("task.drop", { args: { id: a2.id, why: "no longer needed" } }, alice);
  const a4 = await hub.do("task.add", { args: { title: "Alice core replacement", zone: "core" } }, alice);
  assert.ok(a4.id);
  await assert.rejects(
    hub.do("task.reopen", { args: { id: a2.id, why: "reopen over cap" } }, alice),
    { code: "much", message: /zone core open task limit \(3\)/ }
  );

  // Updating an existing book that replaces 1 open task with 1 new task (net 0) succeeds at the cap
  await hub.do("set", { args: { name: "openTasks", value: "6" } }, local);
  await hub.do("set", { args: { name: "openTasks", value: "6", zone: "docs" } }, local);
  for (const id of [a1.id, a3.id, a4.id, d1.id, d2.id]) {
    const row = hub.tables.task.get(id);
    if (!["done", "dropped"].includes(row.state)) await hub.do("task.drop", { args: { id, why: "reset" } }, alice);
  }
  const book1 = "# Swap\n## docs: Docs\n### t1: One\ndone: ok\n### t2: Two\ndone: ok\n### t3: Three\ndone: ok\n### t4: Four\ndone: ok\n### t5: Five\ndone: ok";
  await hub.do("plan.load", { args: { book: { name: "swap.md", text: book1 } } }, alice); // 1 request + 5 tasks = 6 open (at cap)
  const req = hub.tables.task.first("WHERE kind='request' AND person='alice'");
  assert.ok(req);
  const bookSwap = "# Swap\n## docs: Docs\n### t1: One\ndone: ok\n### t2: Two\ndone: ok\n### t3: Three\ndone: ok\n### t4: Four\ndone: ok\n### t6: Six\ndone: ok";
  const checkSwap = hub.read("plan", { book: { name: "swap.md", text: bookSwap }, request: req.id }, alice);
  assert.deepEqual(checkSwap.errors, []);
  await hub.do("plan.load", { args: { book: { name: "swap.md", text: bookSwap }, request: req.id } }, alice);
  assert.equal(hub.tables.task.first("WHERE request=? AND key='t5'", req.id).state, "dropped");
  assert.ok(hub.tables.task.first("WHERE request=? AND key='t6'", req.id));
});

test("two linked hubs replicate openTasks settings and enforce per-person open task limits across zones", async t => {
  const { a, b, sync } = await paired(t);
  await a.do("set", { args: { name: "openTasks", value: "3" } }, local);
  await sync(a, b);
  assert.equal(b.setting("openTasks"), 3);

  await a.do("task.add", { args: { title: "On A 1", zone: "core" } }, local);
  await a.do("task.add", { args: { title: "On A 2", zone: "core" } }, local);
  await sync(a, b);
  await b.do("task.add", { args: { title: "On B 3", zone: "pzone" } }, local);

  // 4th open task on B (home of pzone) sees replicated tasks from A and refuses at cap 3
  await assert.rejects(
    b.do("task.add", { args: { title: "On B 4", zone: "pzone" } }, local),
    { code: "much", message: /open task limit \(3\)/ }
  );

  // Zone-specific override on A replicates to B
  await a.do("set", { args: { name: "openTasks", value: "10" } }, local);
  await a.do("set", { args: { name: "openTasks", value: "1", zone: "pzone" } }, local);
  await sync(a, b);
  assert.equal(b.setting("openTasks", "pzone"), 1);
  await assert.rejects(
    b.do("task.add", { args: { title: "On B second in pzone", zone: "pzone" } }, local),
    { code: "much", message: /zone pzone open task limit \(1\)/ }
  );
  // Core on A still has room up to global 10
  const okA = await a.do("task.add", { args: { title: "On A 3", zone: "core" } }, local);
  assert.ok(okA.id);
});
