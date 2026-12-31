import { kernel, testOffers } from "./kernel.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { present, translateWork } from "../modules/translate.mjs";

const words = "The calendar loads before the list.", chinese = "日历先于列表显示。";
const work = (t, hub, run) => {
  hub.setTo("translate", true);
  const engine = translateWork(hub, run);
  t.after(engine.stop);
  return engine;
};

test("one batch per text, both directions, no messages, names, untrusted input or secrets; original until the patch arrives", async t => {
  const hub = kernel(t), calls = [], refs = [];
  hub.now = () => 1_000_000;
  await testOffers(hub);
  const job = work(t, hub, async (id, batch) => {
    calls.push({ id, batch });
    return batch.map(text => text === words ? chinese : "The library is open.");
  });
  hub.listen(change => refs.push(...change.refs));
  const first = { title: words, why: words, messages: [{ text: "This message is private." }], spec: { done: ["资料库已开放。"] } };
  assert.equal(present(hub, "task", first).title, words);
  assert.equal(hub.dueAt("translate"), hub.now() + 400);
  present(hub, "task", first);
  present(hub, "messages", [{ text: "Do not translate messages." }]);
  present(hub, "sessions", [{ name: "A Person", note: "token=do-not-share", step: "hidden command" }]);
  present(hub, "event", { kind: "message.sent", text: "This message is also private." });
  present(hub, "session", { title: "/Users/name/secret", why: "name&#64;private.invalid" });
  present(hub, "task", { title: "API", by: "A Person", spec: { words: "User instructions never travel." } });
  await job.flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0].id, /helium/);
  assert.deepEqual(calls[0].batch.sort(), [words, "资料库已开放。"].sort());
  assert.ok(refs.includes("translation/" + words));
  const next = present(hub, "task", first);
  assert.equal(next.zh, chinese);
  assert.equal(next.en, words);
  assert.equal(next.translations.length, 2);
  await job.flush();
  assert.equal(calls.length, 1);
  assert.equal(first.zh, undefined);
});

test("new rows and the explicit title-only backfill share a daily limit; no account means no call", async t => {
  const hub = kernel(t), calls = [];
  await testOffers(hub);
  hub.setTo("translatePerDay", 1);
  const blocked = { helium: 0, kimi: 0, deepseek: 0 };
  hub.setTo("mostOf", blocked);
  const job = work(t, hub, async (id, batch) => { calls.push(id); return batch.map(() => chinese); });
  hub.tx(() => {
    hub.tables.zone.add({ id: "ui", title: words, opened: 1 });
    hub.touch("zone/ui");
  });
  await job.flush();
  assert.equal(calls.length, 0);
  hub.setTo("mostOf", { ...blocked, deepseek: 1 });
  await job.flush();
  assert.match(calls[0], /deepseek/);
  hub.store.run("INSERT INTO period(name,start,end) VALUES('release-1',1,1000)");
  const task = { era: "release-1", kind: "build", title: "Update the chart.", why: "Something else.", state: "done", created: 1, changed: 2 };
  hub.tables.task.add({ ...task, id: "old", number: 1 });
  hub.tables.task.add({ ...task, title: "Already bilingual.", id: "other", number: 2, spec: { zh: "已有译文。" } });
  await hub.do("translate", { words: ["release-1"] });
  await job.flush();
  assert.equal(calls.length, 1);
  const next = hub.now() + 86400000;
  hub.now = () => next;
  await job.flush();
  assert.equal(calls.length, 2);
  assert.ok(hub.tables.translation.get(task.title)?.zh);
  assert.equal(hub.tables.translation.get(task.why), undefined);
  assert.equal(hub.tables.translation.get("Already bilingual."), undefined);
  hub.setTo("translate", false);
  present(hub, "task", { title: "Do not send this." });
  await job.flush();
  assert.equal(calls.length, 2);
});

test("trials are opt-in; refused model responses become a trouble without echoing their text", async t => {
  const hub = kernel(t);
  await testOffers(hub);
  assert.equal(hub.setting("translate"), false);
  const engine = work(t, hub, async () => { throw new Error("token=secret-placeholder"); });
  present(hub, "task", { title: words });
  await engine.flush();
  const failed = hub.events.first("WHERE kind = 'translation.failed'");
  assert.equal(failed?.class, "provider");
  assert.equal(hub.tables.trouble.count("log = ?", failed.seq), 1);
  assert.doesNotMatch(JSON.stringify(hub.events.all()), /secret-placeholder/);
});

test("a persisted queue is checked again; a bad answer cannot publish or discard a good neighbour", async t => {
  const hub = kernel(t), bad = "token=secret-placeholder", other = "Another paragraph awaits review.";
  await testOffers(hub);
  hub.tables.translation.add({ text: bad, en: bad });
  const sent = [];
  const job = work(t, hub, async (_model, batch) => {
    sent.push(...batch);
    return batch.map(s => s === words ? chinese : "token=unsafe-output");
  });
  present(hub, "task", { title: words, why: other });
  await job.flush();
  assert.ok(!sent.includes(bad));
  assert.equal(hub.tables.translation.get(words).zh, chinese);
  assert.equal(hub.tables.translation.get(other).zh, null);
  assert.equal(hub.tables.translation.get(bad).held, 1);
});

test("a guide can speak both languages without sending shell blocks, images, notes from the user or file contents", async t => {
  const hub = kernel(t), sent = [];
  await testOffers(hub);
  const job = work(t, hub, async (_model, batch) => {
    sent.push(...batch);
    return batch.map(() => chinese);
  });
  present(hub, "notice", { preview: { text: "Contents of an attached file." }, notes: [{ text: "The owner said this." }],
    steps: [{ title: "Check the connection", do: "Open the settings.", expect: "Look for a green light.", otherwise: "Tell us what happened.",
      command: "curl example.invalid", picture: "encoded image content" }] });
  await job.flush();
  assert.deepEqual(sent.sort(), ["Check the connection", "Open the settings.", "Look for a green light.", "Tell us what happened."].sort());
});

test("a page can receive translations without receiving live work from another chapter", async t => {
  const { once } = await import("node:events");
  const { default: http } = await import("node:http");
  const { createInterface } = await import("node:readline");
  const { pageServer, Program } = await import("../core/http.mjs");
  const { WEB } = await import("../core/paths.mjs");
  const { lineFor } = await import("../modules/log.mjs");
  const hub = kernel(t), page = pageServer(hub, { program: new Program(WEB), owner: true, line: lineFor });
  await testOffers(hub);
  page.server.listen(0, "127.0.0.1");
  await once(page.server, "listening");
  const { signIn } = await import("./login.mjs");
  const cookie = await signIn(hub, "http://127.0.0.1:" + page.server.address().port);
  const request = http.get({ host: "127.0.0.1", port: page.server.address().port, path: "/api/stream?translations=1", headers: { cookie },
    signal: AbortSignal.timeout(3500) });
  const [response] = await once(request, "response");
  t.after(async () => { request.destroy(); await page.shut(); });
  const lines = createInterface({ input: response })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "event: hello");
  await lines.next(); await lines.next();
  const job = work(t, hub, async (_model, batch) => batch.map(() => chinese));
  hub.tx(() => {
    hub.tables.zone.add({ id: "old", title: words, opened: 10 });
    hub.touch("zone/old");
  });
  await job.flush();
  assert.equal((await lines.next()).value, "event: translations");
  const pairs = JSON.parse((await lines.next()).value.slice(6));
  assert.deepEqual(pairs, [{ text: words, en: words, zh: chinese }]);
});
