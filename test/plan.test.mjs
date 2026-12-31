import { readFileSync } from "node:fs";
import { kernel, person, speaker } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { check, parse } from "../modules/task/plan.mjs";

test("zone, request and task keep their supplied Chinese titles independently", async t => {
  const h = kernel(t);
  const stdin = "# Release\nzh: 发布\n## ui: Pages\nzh: 页面\n### chart: Chart\nzh: 图表\ndone: ready";
  await h.do("plan.load", { args: { book: { name: "plan.md", text: stdin } } });
  assert.deepEqual(h.read("tasks").rows.map(r => r.zh), ["发布", "图表"]);
  assert.equal(h.row("zone/ui").zh, "页面");
  await h.do("zone.open", { words: ["other"], options: { zh: "其他" } });
  await h.do("zone.set", { words: ["other"], options: { zh: "更多" } });
  assert.equal(h.row("zone/other").zh, "更多");
  await h.do("task.add", { words: ["More"], options: { zone: "ui", line: ["zh: 其他"] } });
  await h.do("task.set", { words: ["T3"], options: { line: ["zh: 新增"] } });
  assert.equal(h.read("task", { id: "T3" }).zh, "新增");
  h.tables.task.set("chart", { zh: null, spec: { zh: "未审阅" } });
  assert.equal(h.row("task/chart").zh, "未审阅");
  assert.equal(h.row("task/chart", { owner: false }).zh, undefined);
  h.tables.task.set("chart", { held: 1 });
  assert.equal(h.row("task/chart", { owner: false }).zh, undefined);
});

test("a request goes on being called as its person wrote it when a plan with another title is loaded; only one that isn't Chinese gets the Chinese of the plan", async t => {
  for (const [words, zh] of [["误删的日志能找回", null], ["Bring deleted logs back", "日志恢复"]]) {
    const h = kernel(t), { id } = h.modules.human.placeOrder(h, { text: words }, { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true });
    await h.do("plan.load", { args: { request: "T" + h.row("task/" + id).n, book: { name: "plan.md", text: "# Log recovery\nzh: 日志恢复\n## core: Core\n### undo: Undo a deletion\ncovers: 1\ndone: ready" } } });
    const row = h.row("task/" + id);
    assert.deepEqual([row.title, row.zh ?? null], [words, zh]);
  }
});

const book = `# A book
> Do the work
## Points
1. Read
2. Show
## core: Engine
### read: Read it
size: S
makes: data
covers: 1
done when:
- It reads
### show: Show it
size: S
needs: data, theme
after: paint (same format, same screen)
covers: 2
done when: It shows`;

test("links a product, a reasoned predecessor and an existing file, names missing points and makers", () => {
  const plan = parse(book), checked = check(plan, { known: [{ id: "paint" }], artifacts: ["theme"] });
  assert.deepEqual(checked.errors, []);
  assert.deepEqual(checked.tasks[1].edges, [{ needs: "read", why: "data" }, { needs: "paint", why: "same format, same screen" }]);
  assert.equal(checked.facts.packs, 1);
  plan.tasks[1].covers = [];
  const errors = check(plan).errors.join("\n");
  assert.match(errors, /point 2: Show/);
  assert.match(errors, /theme/);
  assert.match(errors, /paint/);
});

test("names cycles, including self-dependencies and impossible user packs", () => {
  for (const line of ["after: read", "needs: data", "after: show"]) {
    const plan = parse(book.replace("makes:", line + "\nmakes:"));
    assert.match(check(plan).errors.join("\n"), /read.*read/);
  }
  const plan = parse(book.replace("data, theme", "data").replace("after: paint", "after: middle") +
    "\n### middle: Middle\nafter: read\ndone: yes");
  plan.tasks[0].pack = plan.tasks[1].pack = "both";
  assert.match(check(plan).errors.join("\n"), /both.*middle|middle.*both/);
});

const fixture = name => readFileSync(new URL("./books/" + name + ".md", import.meta.url), "utf8");

test("C2 C3 a task book previews the whole graph with typed limits and versioned coverage", () => {
  const found = check(parse(fixture("good")));
  assert.deepEqual([...found.errors, ...found.advice], []);
  const [, module, part, restore] = found.tasks;
  assert.equal(module.type, "module");
  assert.equal(module.most, 4);
  assert.equal(part.parent, "search");
  assert.equal(part.id, "search/index");
  assert.equal(part.once, true);
  assert.deepEqual(part.tags, ["feature", "optimization"]);
  assert.deepEqual(part.budget, { cost: 8, tokens: 2e6, hours: 6 });
  assert.deepEqual(part.covers, ["1@1"]);
  assert.deepEqual(restore.needs, ["search/index"]);
  assert.equal(restore.issue, 14);
  assert.equal(found.points.at(-1).mark, "later");
  assert.equal(found.points.at(-1).agreed, undefined);
  assert.equal(found.facts.steps, 3);
});

test("C2 a clash, uncheckable claim, chain, large task and lost wish have actionable diagnostics", () => {
  const { errors, advice } = check(parse(fixture("bad")));
  assert.equal(errors.length + advice.length, 5);
  assert.match(errors.join(" "), /point 2: Prove the speed/);
  for (const hint of [/large/, /both change/, /check/, /waits/]) assert.match(advice.join(" "), hint);
  for (const item of advice) assert.match(item, /^line \d+, /);
});

test("C1 C3 hidden point omissions, stale covers and invalid lines cannot pass a preview", () => {
  const points = [{ n: "1", v: 3, words: "Find a line" }, { n: "2", v: 1, words: "Restore a deletion" }];
  const src = fixture("good").replace("2. Restore a deletion\n", "").replace("covers: 2\n", "");
  const found = check(parse(src), { points });
  assert.match(found.errors.join(" "), /point 2: Restore a deletion/);
  assert.deepEqual(found.tasks[2].covers, ["1@3"]);
  for (const [old, value] of [["covers: 1", "covers: 1@2"], ["most: 4", "most: 101"], ["most: 4", "mots: 2"],
    ["most: 4", "when: now >"], ["most: 4", "best: score and true"], ["once: yes", "once: occasionally"],
    ["budget: $8, 2M tokens, 6 h", "budget: $8, $9"], ["#### index", "##### index"]]) {
    const text = src.replace(old, value), line = text.split("\n").findIndex(s => s.startsWith(value)) + 1;
    assert.ok(check(parse(text), { points }).errors.some(error => error.includes("line " + line + ",")), value);
  }
});

test("C5 a hidden cycle via a module and its parts is refused with the dependency path", () => {
  const text = fixture("good").replace("needs: line", "after: restore");
  assert.match(check(parse(text)).errors.join(" "), /restore.*search\/index.*restore|search\/index.*restore.*search\/index/);
});

test("C3 the JSON preview and loaded tasks agree; a bad line writes no part of the book", async t => {
  const hub = kernel(t), book = fixture("good");
  const view = JSON.parse(JSON.stringify(hub.read("plan", { book })));
  assert.deepEqual(view.errors, []);
  assert.equal(hub.tables.task.count(), 0);
  await assert.rejects(hub.do("plan.load", { args: { book: { name: "plan.md", text: book.replace("most: 4", "most: 101") } } }), /line \d+, search: most/);
  assert.equal(hub.tables.task.count(), 0);
  await hub.do("plan.load", { args: { book: { name: "plan.md", text: book } } });
  for (const t of view.tasks) {
    const row = hub.tables.task.get(t.id);
    assert.equal(row.kind, t.type);
    assert.equal(row.key, t.key);
    assert.equal(row.spec.v, t.v);
    assert.deepEqual(row.spec.covers, t.covers);
    assert.deepEqual(row.spec.tags, t.tags);
    assert.equal(row.spec.limits.most, t.most);
  }
  const part = hub.tables.task.get("search/index");
  assert.equal(part.parent, "search");
  assert.equal(part.state, "waiting");
  assert.deepEqual(part.spec.limits.budget, { cost: 8, tokens: 2e6, hours: 6 });
  assert.deepEqual(hub.read("chain", { id: part.id }).before, ["format"]);
  assert.equal(hub.tables.task.get("restore").spec.git.issue, 14);
});

test("C3 unknown types, fields and tags are errors on their own lines", t => {
  const hub = kernel(t);
  for (const bad of ["type: unknown", "tags: unknown", "tagss: bug", "most: 6\nmost: 7"]) {
    const book = "# Work\n## core: Kernel\n### first: Do it\n" + bad + "\ndone: a sentence";
    assert.match(hub.read("plan", { book }).errors.join("\n"), /line [45], first:/);
  }
});

test("C1.3 a cold book estimates work, the longest chain and dollars without scheduling anything", t => {
  const hub = kernel(t);
  const book = "# Work\n## core: Work\n### one: First\nsize: M\ndone: ready\n### two: Second\nsize: M\ndone: ready";
  assert.equal(hub.read("plan", { book }).facts.dollars, null);
  hub.modules.price.setPrice(hub, { model: "sample", since: 1, input: "2", read: "0.1", write: "1", output: "10" }, { name: "user" });
  const { facts, say } = hub.read("plan", { book });
  for (const [low, high] of [facts.hours, facts.chainHours, facts.dollars]) {
    assert.ok(low > 0 && high === 4 * low);
  }
  assert.ok(facts.hours[0] > facts.chainHours[0]);
  assert.match(say, /hours.*chain.*dollars/);
  assert.equal(hub.tables.task.count(), 0);
});

test("C3 dotted zone names survive planning, and a book cannot configure a repository for a worker", async t => {
  const hub = kernel(t), book = "# Steps\n## core.ui: Interface\n### btn: Button\ndone: fits on a mobile page";
  const preview = hub.read("plan", { book: { name: "steps.md", text: book } });
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.zones[0].id, "core.ui");
  hub.tables.zone.add({ id: "core.ui", title: "Interface", opened: hub.now() });
  const worker = speaker(hub, person(hub, "builder", { zone: "core.ui" }));
  const stdin = book.replace("### btn", "repo: external\n### btn");
  await assert.rejects(hub.do("plan.load", { args: { book: { name: "plan.md", text: stdin } } }, worker), /repo|admin/);
  assert.equal(hub.tables.zone.get("core.ui").project, null);
  assert.equal(hub.verbs.has("plan.check"), false);
});
