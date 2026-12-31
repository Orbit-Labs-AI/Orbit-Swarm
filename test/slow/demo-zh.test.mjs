// The Chinese story of swarm demo is played from its first word to its last, as fast as it goes. demo.test.mjs looks at everything else in English.
import "../home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { startDemo } from "../../surface/demo.mjs";

const HAN = /\p{Script=Han}/u;

test("J8.4 in Chinese every agent writes Chinese, nothing is held back, and an answer is understood", { timeout: 112000 }, async t => {
  const demo = await startDemo({ open: false, pace: 0, language: "zh" });
  t.after(demo.stop);
  const { client } = demo, wrong = [], watching = new AbortController();
  t.after(() => watching.abort());
  const watched = (async () => {
    for await (const e of client.follow({ since: 0 }, { signal: watching.signal })) {
      if (["hub.fault", "session.failed", "message.held", "repo.failed"].includes(e.kind)) wrong.push(e.kind + " " + e.ref + ": " + e.text);
    }
  })().catch(error => { if (!watching.signal.aborted) wrong.push("follow: " + error.message); });
  assert.match(demo.say, /不需要密钥和账户/);
  await Promise.race([demo.finished, new Promise((_, reject) => t.signal.addEventListener("abort", () => reject(Error("The story stood still.")), { once: true }))]);

  const { rows } = await client.read("tasks", { state: "all" }), agents = new Set(["pilot", "ada", "ben", "cora", ...rows.map(task => task.owner)]);
  for (const task of rows) if (task.zone !== "swarm") assert.match(task.title, HAN, task.id);
  const { rows: messages } = await client.read("messages", { limit: 200 }), said = messages.filter(m => agents.has(m.from));
  assert.ok(said.length > 15, "the agents talk");
  for (const { id, text } of said) assert.match(text, HAN, "message " + id);
  const vote = messages.find(m => m.type === "vote");
  assert.ok(vote, "expected vote message in Chinese demo");
  assert.deepEqual([vote.state, vote.result.choice], ["done", "圆点"]);

  const question = messages.find(m => m.from === "pilot" && m.type === "question");
  assert.ok(question, "expected question message from pilot");
  const { seq: since } = await client.read("state");
  await client.do("answer", { n: String(question.id), text: "从小港出发" });
  const followSignal = AbortSignal.any([t.signal, AbortSignal.timeout(30000)]);
  for await (const e of client.follow({ since }, { signal: followSignal })) {
    if (e.kind === "message.sent" && e.by === "pilot") break;
  }
  assert.match((await client.read("artifact", { what: "quay:/departure.md" })).text, /在小港集合/);
  assert.deepEqual(wrong, []);
  watching.abort();
  await watched;
});
