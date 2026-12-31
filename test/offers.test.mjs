import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { acp } from "../harness/acp.mjs";
import { add, adapter, check, drop, list, offers, settings, trial, unrecognized } from "../harness/index.mjs";
const owner = { role: "user", name: "user", proof: "terminal" };
const sample = { v: 1, id: "test", name: "Sample", speaks: "acp", program: "acptest", start: ["acp"], keeps: ["asks"] };
const probe = async () => ({ version: "1", signed: "yes", accounts: [{ id: "account" }], models: [{ id: "gpt-6.3-astra" }] });

test("J5 local descriptions are argv, never shell fragments; seven built-in ACP harnesses (Gemini CLI retired, dsh graduated)", t => {
  const hub = kernel(t);
  assert.equal(list(hub, { all: true }).filter(h => h.speaks === "acp").length, 7);
  assert.equal(list(hub, { all: true }).find(h => h.id === "gemini"), undefined);
  assert.equal(list(hub, { all: true }).find(h => h.id === "dsh").experimental, false);
  assert.throws(() => add(hub, sample, { ...owner, role: "lead" }), /owner/);
  assert.throws(() => add(hub, { ...sample, program: "one; two" }, owner), /program/);
  assert.throws(() => add(hub, { ...sample, id: "codex" }, owner), /registered/);
  add(hub, sample, owner);
  assert.deepEqual(adapter(hub, "test").start({}).argv, ["acptest", "acp"]);
  drop(hub, "test", owner);
  assert.throws(() => adapter(hub, "test"), /unknown/);
});

test("J1 a fresh machine advertises only the accounts it observed, and never offers a switched-off account", async t => {
  const hub = kernel(t);
  const fresh = () => hub.modules.allowance.accounts(hub, { owner: true }).map(o => o.account);
  assert.deepEqual(fresh(), []);
  await check(hub, "pi", { probe: async () => ({ version: "1", signed: "yes",
    models: [{ id: "lab/gpt-new", family: "gpt" }], accounts: ["lab"] }) });
  hub.tables.harness.set("pi", { state: "good", good: { version: "1" } });
  assert.deepEqual(fresh(), ["lab"]);
  assert.equal(hub.modules.dispatch.account(hub, "gpt-new"), "lab/gpt-new");
  hub.setTo("offAccounts", ["lab"]);
  assert.deepEqual(offers(hub), []);
  assert.equal(fresh().length, 1);
});

test("M10 signing out creates one actionable notice, skipping disables only this harness", async t => {
  const hub = kernel(t);
  await hub.start();
  add(hub, sample, owner);
  const out = async () => ({ version: "2", signed: "no", accounts: [] });
  await check(hub, "test", { probe: out });
  await check(hub, "test", { probe: out });
  const list = hub.tables.notice.all("WHERE type='signin' AND state='open'");
  assert.equal(list.length, 1);
  const [notice] = list;
  assert.equal(notice.data.account, "test");
  assert.equal(notice.data.tasks, 0);
  assert.doesNotMatch(notice.why, /^\s*tasks wait|有个任务在等/);
  hub.modules.human.settleNotice(hub, notice.id, { choice: "skip", rev: notice.rev },
    { ...owner, person: "user", trust: "own", proof: "device", final: true });
  assert.equal(hub.tables.harness.get("test").use, 0);
});

test("J5 a handshake alone, missing permissions or a changed version provide no offer", async t => {
  const hub = kernel(t);
  add(hub, sample, owner);
  await check(hub, "test", { probe });
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  assert.equal(offers(hub, { harness: "test", native: true })[0].account, "account");
  const steps = [];
  const run = async step => { steps.push(step); return { ok: true }; };
  await trial(hub, "test", { spend: false, run });
  assert.ok(!steps.includes("message"));
  await trial(hub, "test", { spend: true, run });
  assert.ok(steps.includes("resume"));
  const proof = hub.read("harnesses", {}, { owner: true }).find(row => row.id === "test");
  assert.deepEqual([proof.machine, proof.accounts, proof.live], ["here", 1, true]);
  assert.ok(proof.checked);
  assert.ok(proof.models.length === 1 && proof.tried.some(s => s.step === "resume" && s.ok));
  assert.equal(hub.read("harnesses", {}, { owner: false }).find(row => row.id === "test").accounts, 0);
  const command = hub.reads.get("harnesses");
  assert.match(command.words([proof]), /Sample.*good.*7\/7/);
  assert.doesNotMatch(command.words([proof]), /"accounts"|\[\{/);
  assert.match(command.words([]), /swarm harness check/);
  assert.deepEqual(offers(hub, { harness: "test", needs: ["alone"] }), []);
  const [offer] = offers(hub, { harness: "test", needs: ["asks"] });
  assert.deepEqual([offer.account, offer.family, offer.model], ["account", "gpt", "gpt-6.3-astra"]);
  assert.equal(offer.window, 1050000);
  for (const apart of ["gpt", ["gpt", "claude"]]) assert.deepEqual(offers(hub, { harness: "test", apart }), []);
  settings(hub, "test", { use: "no" }, owner);
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  settings(hub, "test", { use: "yes" }, owner);
  assert.equal(unrecognized(hub, "test", 1, 100), false);
  assert.equal(unrecognized(hub, "test", 2, 100), true);
  await check(hub, "test", { probe: async () => ({ ...await probe(), version: "2" }) });
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  const partial = await trial(hub, "test", { spend: true, run: async step => ({ ok: step !== "stop" }) });
  assert.equal(partial.exit, 1);
  assert.equal(partial.steps.at(-1).step, "end");
  assert.equal(list(hub).find(r => r.id === "test").state, "new");
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  const failed = await trial(hub, "test", { spend: true, run: async step => ({ ok: step !== "message" }) });
  assert.equal(failed.exit, 1);
  assert.equal(failed.steps.at(-1).step, "end");
  assert.equal(list(hub).find(r => r.id === "test").state, "bad");
});

test("J5 no new session in the last hour of an account; trial cannot promote a replaced version", async t => {
  const hub = kernel(t);
  add(hub, sample, owner);
  await check(hub, "test", { probe: async () => ({ ...await probe(), accounts: [{ id: "soon", until: hub.now() + 100 }] }) });
  await trial(hub, "test", { spend: true, run: async () => ({ ok: true }) });
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  await trial(hub, "test", { spend: true, run: async step => {
    if (step === "message") await check(hub, "test", { probe: async () => ({ ...await probe(), version: "2" }) });
    return { ok: true };
  } });
  assert.deepEqual(offers(hub, { harness: "test" }), []);
});

test("J5 ACP probe reads the actual model list, and thought_level applies to the session only", async () => {
  const a = acp(sample);
  const reply = { id: 2, result: { sessionId: "s", configOptions: [
    { category: "model", id: "models", options: [{ value: "m", name: "Model" }], currentValue: "m" },
    { category: "thought_level", id: "effort", options: [{ value: "high" }], currentValue: "normal" }
  ] } };
  const result = await a.probe(async (argv, { input }) => {
    assert.deepEqual(argv, ["acptest", "acp"]);
    assert.ok(input.includes("initialize"));
    return { code: 0, out: ['{"id":1,"result":{"agentInfo":{"version":"1"}}}', JSON.stringify(reply)].join("\n") };
  });
  assert.equal(result.models[0].id, "m");
  const init = a.start({ model: "m", effort: "high" });
  const next = a.read('{"id":1,"result":{}}', init.wire);
  const set = a.read(JSON.stringify(reply), next.wire);
  assert.deepEqual(JSON.parse(set.lines[0]).params, { sessionId: "s", configId: "effort", value: "high" });
});

test("S5-07(1) model.list shows discovered untried models as not tried without making them dispatchable", async t => {
  const { format } = await import("../core/answer.mjs");
  const hub = kernel(t);
  add(hub, sample, owner);
  await check(hub, "test", { probe });
  // Dispatch offers() stays empty until trial passes
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  // model.list (offers read) for owner lists discovered models with ready: false
  const pre = hub.read("offers", { harness: "test" }, { owner: true });
  assert.equal(pre.length, 1);
  assert.equal(pre[0].model, "gpt-6.3-astra");
  assert.equal(pre[0].ready, false);
  // Non-owner still sees nothing
  assert.deepEqual(hub.read("offers", { harness: "test" }, { owner: false }), []);
  // Text formatting marks untried models clearly in EN and ZH
  const desc = hub.reads.get("offers");
  assert.match(format({ ...desc, name: "model.list", kind: "read" }, pre, { lang: "en" }).text, /gpt-6.3-astra.*not tried/);
  assert.match(format({ ...desc, name: "model.list", kind: "read" }, pre, { lang: "zh" }).text, /gpt-6.3-astra.*未试用/);
  // After passing trial, ready flips to true and not tried disappears
  hub.tables.harness.set("test", { state: "good", good: { version: "1" } });
  const post = hub.read("offers", { harness: "test" }, { owner: true });
  assert.equal(post.length, 1);
  assert.equal(post[0].ready, true);
  assert.doesNotMatch(format({ ...desc, name: "model.list", kind: "read" }, post, { lang: "en" }).text, /not tried/);
  // Version drift revokes dispatch eligibility and marks not tried again
  hub.tables.harness.set("test", { version: "2", state: "new" });
  assert.deepEqual(offers(hub, { harness: "test" }), []);
  assert.equal(hub.read("offers", { harness: "test" }, { owner: true })[0].ready, false);
});
