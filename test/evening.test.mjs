import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { kernel, root, next, acting } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { open } from "../modules/session.mjs";
import { load, move } from "../modules/task.mjs";
import { stop } from "../host/process.mjs";

const BOOK = `# 日志要能读能写
> 请让日志既能写又能读
## Points
1. 能写
2. 能读
## log: The log
goal: One line at a time.
### log-format: Decide how a line looks
why: both sides begin at once
done when:
- a page shows a line
makes: log-format
areas: docs/log.md
covers: 1, 2
type: design
size: M
### write-lines: Write lines
why: nothing is read before
done when:
- two write at once
needs: log-format
areas: write.mjs
covers: 1
size: M
### read-lines: Read lines
why: somebody wants to know
done when:
- the last line comes too
needs: log-format
areas: read.mjs
covers: 2
size: M
`;
test("J5 a book survives an author crash, a permission stop and an independent review returning a task", { timeout: 10000 }, async t => {
  let hub;
  t.after(async () => {
    const host = hub.live.shifts;
    host.detach();
    for (const row of hub.store.all("SELECT * FROM shift WHERE ended IS NULL AND pid IS NOT NULL"))
      await stop(host.folder(row), row);
  });
  hub = kernel(t);
  hub.live.play = true;
  hub.live.writerHome = path.join(root, "local");
  delete hub.hand;
  await hub.start();
  const { task } = hub.tables;
  const { request } = hub.tx(() => load(hub, BOOK, local));
  async function agent(name, role, story) {
    const folder = path.join(root, "agents", name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify(story));
    const ref = "session/" + name, idle = next(hub, "session.idle", ref);
    const blocked = story.some(step => step.ask) && next(hub, "session.blocked", ref);
    const s = open(hub, { name, role, zone: "log", text: "Work on the log.", harness: "play",
      model: role === "verify" ? "astra" : "opus" });
    if (blocked) {
      await blocked;
      await hub.do("agent.allow", { words: [name], options: { ask: hub.tables.session.get(name).ask.id } });
    }
    await idle;
    return acting(s);
  }
  const author = await agent("author", "build", [{ die: true }, { ask: "Do lines count from 1?", say: "From 1." }]);
  assert.equal(hub.store.value("SELECT count(*) FROM shift WHERE session='author'"), 2);
  const reviewer = await agent("reader", "verify", [{ say: "Check every line." }]);
  const invite = id => {
    const epoch = hub.modules.task.give(hub, { task: id, what: "verify" }, { session: reviewer.name });
    hub.modules.check.invite(hub, task.get(id).spec.proof, { agent: reviewer.name, family: "gpt", epoch });
  };
  for (const id of ["log-format", "write-lines", "read-lines"]) {
    assert.equal(task.get(id).state, "ready");
    move(hub, id, "doing", "hub", { owner: author.name, proof: "agent" });
    await hub.do("task.hand", { words: [id, "one function, three cases"] }, author);
    await assert.rejects(hub.do("task.pass", { words: [id, "my own work"] }, author), /own/);
    invite(id);
    if (id === "read-lines") {
      await hub.do("task.fail", { words: [id, "the last line is lost"] }, reviewer);
      assert.equal(task.get(id).state, "doing");
      await hub.do("task.hand", { words: [id, "last line included"] }, author);
      invite(id);
    }
    const checked = next(hub, "session.idle", "session/" + reviewer.name);
    assert.equal(await hub.hand(reviewer, "Review the result of " + id), true);
    await checked;
    await hub.do("task.show", { words: [id] }, reviewer);
    await hub.do("task.pass", { words: [id, "three independent cases"], options: { saw: ["result:1"] } }, reviewer);
    const after = task.get(id);
    assert.equal(after.state, "done", JSON.stringify({ id, state: after.state, proof: hub.tables.proof.get(after.spec.proof)?.state }));
  }
  assert.equal(task.get(request.id).state, "done", JSON.stringify({
    points: hub.modules.human.points(hub, request.id).map(p => [p.n, p.state]),
    failures: hub.store.all("SELECT step,why FROM stuck WHERE step LIKE '%task%'")
  }));
  assert.equal(task.get("read-lines").tries, 1);
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind='session.lost'"), 1);
  assert.equal(hub.store.value("SELECT count(*) FROM ask WHERE answer='once' AND by='user'"), 1);
  assert.ok(hub.store.value("SELECT sum(turns) FROM usage") >= 2);
  assert.deepEqual(hub.store.all("SELECT ref,text,detail,data FROM event WHERE kind='hub.fault'"), []);
});
