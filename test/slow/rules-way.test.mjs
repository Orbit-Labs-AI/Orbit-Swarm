import "../home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { pair } from "../pair.mjs";

test("S92 B10 a rule may name only tasks that all readers can see, by number or full id", async t => {
  const peers = await pair(0, { demo: true });
  t.after(() => peers.close());
  const { a: { client: owner }, laptop: { client: reader } } = peers;
  await owner.do("zone.open", { id: "secret", title: "Secret", isolated: true });
  const secret = await owner.do("task.add", { title: "Hidden work", zone: "secret" });
  const visible = await owner.do("task.add", { title: "Shared work", zone: "core" });
  const send = (client, to, when, zone = "core") => client.do("send", { type: "note", text: "Finished", to: [to], zone, when });
  const hidden = secret.id + ".state == 'done'";
  const before = (await owner.read("messages")).rows.map(m => m.id);
  for (const ref of [secret.id, "T" + secret.id.split("-").at(-1)]) {
    await assert.rejects(send(owner, "@reader", ref + ".state == 'done'"), { status: 403, message: /not every reader can see/ });
  }
  for (const to of ["@core", "@core/*", "@all", "@me"]) {
    await assert.rejects(send(owner, to, hidden), { status: 403, message: /not every reader can see/ });
  }
  assert.deepEqual((await owner.read("messages")).rows.map(m => m.id), before);
  const privatePlan = await send(owner, "@user", hidden, "secret");
  assert.equal(privatePlan.state, "planned");
  for (const rule of [hidden, "secret-99999.state == 'done'"]) {
    await assert.rejects(send(reader, "@user", rule), { status: 404, message: /unavailable/ });
  }
  await assert.rejects(send(owner, "@reader", "T1.state = 'done'"), { status: 422, message: /--when: .*character 10/ });
  const plan = await send(owner, "@reader", visible.id + ".state == 'dropped'");
  assert.equal(plan.state, "planned");
  const group = await send(owner, "@core", visible.id + ".state == 'dropped'");
  const why = (client, message) => client.read("why", { what: "M" + message.id });
  const vote = await owner.do("send", { type: "vote", text: "Which?", zone: "core", to: ["@me", "@reader"], set: ["options=red,blue", "need=2"] });
  await owner.do("answer", { n: vote.id, text: "Red", choice: "red" });
  for (const client of [owner, reader]) {
    const waiting = await why(client, plan);
    assert.equal(waiting.waits[0].key, "when");
    assert.ok(waiting.waits[0].says.includes(visible.id));
    assert.equal(waiting.waits[0].values[waiting.waits[0].says], false);
    assert.deepEqual((await why(client, group)).waits, waiting.waits);
    const ballot = await why(client, vote);
    assert.deepEqual(ballot.for, ["reader"]);
    assert.ok(ballot.waits.some(w => w.key === "closes" && Object.values(w.values).some(Number.isFinite)));
    assert.ok(ballot.until);
  }
  assert.equal((await why(owner, privatePlan)).waits[0].key, "when");
  await assert.rejects(why(reader, privatePlan), { status: 404 });
  const since = (await reader.read("boot")).seq;
  await owner.do("task.drop", { id: visible.id, why: "No longer needed" });
  for await (const e of reader.follow({ since }, { signal: AbortSignal.timeout(8000) })) {
    if (e.kind === "message.sent" && e.ref === "message/" + plan.id) break;
  }
  const delivered = (await reader.read("messages")).rows.find(m => m.id === plan.id);
  assert.equal(delivered?.state, "done");
  await t.waitFor(async () => assert.equal((await reader.read("message", { n: group.id })).state, "done"), { timeout: 5000 });
});
