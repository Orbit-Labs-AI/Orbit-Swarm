import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";

const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };

test("D1b confirmation expires on an in-place edit or grant change, even at the same timestamp", async t => {
  const h = kernel(t);
  h.now = () => 1000;
  openZone(h, "work", {}, "user");
  const msg = h.tables.message.add({ at: h.now(), sender: "user", to: ["@work"], zone: "work", kind: "note", text: "Earlier" });
  const seal = yes => h.do("zone.set", { args: { id: "work", isolated: true, yes } }, user);
  await seal(false);
  h.tables.message.set(msg, { text: "New" });
  await assert.rejects(seal(true), /changed since preview/);
  h.tables.person.add({ id: "reader", salt: "salt", at: h.now() });
  await seal(false);
  h.tables.granted.add({ person: "reader", zone: "work", level: 1, by: "user", at: h.now() });
  await assert.rejects(seal(true), /changed since preview/);
  assert.equal(h.tables.zone.get("work").isolated, 0);
});

test("D1b isolation toggle requires preview + snapshot-bound --yes, rejects intervening changes, stops sessions and invalidates windows", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.staff", { title: "Staff" }, "user");
  openZone(hub, "core.staff.sub", { title: "Sub" }, "user");
  const w = person(hub, "staff-1", { zone: "core.staff", role: "coord", person: "user", trust: "own" });
  await hub.do("agent.join", { words: ["@staff-1", "core.staff/coord"], options: {} }, user);

  // Even a zone coordinator agent cannot toggle isolation -> person 403
  await assert.rejects(
    hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes" } }, w),
    err => err.code === "person" || /administrator|person/.test(err.message)
  );

  // --yes without prior preview is rejected
  await assert.rejects(
    hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes", yes: true } }, user),
    /preview/
  );

  // Step 1: Preview does not mutate zone
  const prev = await hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes" } }, user);
  assert.equal(prev.preview, true);
  assert.ok(prev.snapshot);
  assert.deepEqual(prev.affectedSessions, ["staff-1"]);
  assert.equal(hub.tables.zone.get("core.staff").isolated, 0);

  // Intervening content change invalidates the snapshot!
  hub.tables.message.add({ at: hub.now(), sender: "staff-1", to: ["@core.staff"], zone: "core.staff", kind: "note", text: "new msg" });
  await assert.rejects(
    hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes", yes: true } }, user),
    /changed since preview/
  );

  // Step 2: Re-preview and confirm with --yes -> seals subtree, stops sessions, invalidates windows
  const prev2 = await hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes" } }, user);
  assert.notEqual(prev2.snapshot, prev.snapshot);
  await hub.do("zone.set", { words: ["core.staff"], options: { isolated: "yes", yes: true } }, user);

  assert.equal(hub.tables.zone.get("core.staff").isolated, 1);
  assert.equal(hub.tables.zone.get("core.staff.sub").isolated, 1, "descendant sealed together");
  assert.equal(hub.tables.session.get("staff-1").state, "closed", "active session stopped before boundary change");

  // Never unseal a child while ancestor is isolated
  await assert.rejects(
    hub.do("zone.set", { words: ["core.staff.sub"], options: { isolated: "no" } }, user),
    /cannot be unsealed/
  );

  // Mixed active session holding posts inside & outside blocks sealing
  openZone(hub, "other", { title: "Other" }, "user");
  person(hub, "mixed", { zone: "core", role: "build" });
  await hub.do("agent.join", { words: ["@mixed", "core/build"], options: {} }, user);
  await hub.do("agent.join", { words: ["@mixed", "other/build"], options: {} }, user);
  await assert.rejects(
    hub.do("zone.set", { words: ["other"], options: { isolated: "yes" } }, user),
    err => err.code === "clash" && /mixed/.test(err.message)
  );
});

test("#36862 zone isolation preview emits runnable next commands (isolate & unseal, EN & ZH) and apply preserves result details", async t => {
  const { once } = await import("node:events");
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { connect } = await import("orbit-swarm/client");
  const { commandServer } = await import("../core/http.mjs");
  const { command } = await import("../surface/command.mjs");
  const { lex } = await import("../surface/line.mjs");
  const { root } = await import("./kernel.mjs");

  const hub = kernel(t);
  openZone(hub, "secret", { title: "Secret" }, "user");
  hub.tables.message.add({ at: hub.now(), sender: "user", to: ["@secret"], zone: "secret", kind: "note", text: "classified" });
  person(hub, "secret-worker", { zone: "secret", role: "build", person: "user", trust: "own" });
  await hub.do("agent.join", { words: ["@secret-worker", "secret/build"], options: {} }, user);

  const door = join(mkdtempSync(join(root, "iso-")), "h.s");
  const srv = commandServer(hub);
  await once(srv.listen(door), "listening");
  t.after(() => new Promise(resolve => { srv.closeAllConnections(); srv.close(() => resolve()); }));
  const client = await connect({ door });
  t.after(() => client.close());

  const runExact = async (cmdLine, { lang = "en", json = false } = {}) => {
    const tokens = lex(cmdLine);
    assert.equal(tokens[0], "swarm", "next command must start with swarm: " + cmdLine);
    const argv = [...tokens.slice(1), ...(json ? ["--json"] : [])];
    let code = 0;
    const out = await command(client, argv, { lang, exit: n => { code = n; } });
    return { code, out };
  };

  // 1. Missing-preview error suggests exact runnable preview command (isolate, EN & ZH)
  await assert.rejects(
    command(client, ["zone", "set", "secret", "--isolated", "--yes"], { lang: "en" }),
    err => err.error === "state" && err.next?.[0] === "swarm zone set secret --isolated"
  );
  await assert.rejects(
    command(client, ["zone", "set", "secret", "--isolated", "--yes"], { lang: "zh" }),
    err => err.error === "state" && /隔离预览/.test(err.say) && err.next?.[0] === "swarm zone set secret --isolated"
  );

  // 2. EN isolate preview -> exact next command runs exit 0 and returns apply details (not bare "done")
  const isoPrevWords = await command(client, ["zone", "set", "secret", "--isolated"], { lang: "en" });
  assert.match(isoPrevWords, /swarm zone set secret --isolated --yes/);
  assert.doesNotMatch(isoPrevWords, /--isolated yes/);
  const isoPrevJson = JSON.parse(await command(client, ["zone", "set", "secret", "--isolated", "--json"], { lang: "en" }));
  assert.equal(isoPrevJson.preview, true);
  assert.deepEqual(isoPrevJson.next, ["swarm zone set secret --isolated --yes"]);

  const isoApply = await runExact(isoPrevJson.next[0], { lang: "en" });
  assert.equal(isoApply.code, 0);
  assert.notEqual(isoApply.out.trim(), "done");
  assert.match(isoApply.out, /secret is now isolated; stopped 1 session\(s\) and invalidated windows/);
  assert.equal(hub.tables.zone.get("secret").isolated, 1);
  assert.equal(hub.tables.session.get("secret-worker").state, "closed");

  // 3. EN unseal preview -> exact next command (--no-isolated --yes) runs exit 0 and returns JSON & words details
  await assert.rejects(
    command(client, ["zone", "set", "secret", "--no-isolated", "--yes"], { lang: "en" }),
    err => err.error === "state" && err.next?.[0] === "swarm zone set secret --no-isolated"
  );
  const unsealPrevWords = await command(client, ["zone", "set", "secret", "--no-isolated"], { lang: "en" });
  assert.match(unsealPrevWords, /swarm zone set secret --no-isolated --yes/);
  assert.doesNotMatch(unsealPrevWords, /--isolated no/);
  const unsealPrevJson = JSON.parse(await command(client, ["zone", "set", "secret", "--no-isolated", "--json"], { lang: "en" }));
  assert.equal(unsealPrevJson.preview, true);
  assert.deepEqual(unsealPrevJson.next, ["swarm zone set secret --no-isolated --yes"]);

  const unsealApply = await runExact(unsealPrevJson.next[0], { lang: "en", json: true });
  assert.equal(unsealApply.code, 0);
  const unsealJson = JSON.parse(unsealApply.out);
  assert.equal(unsealJson.changed, true);
  assert.equal(unsealJson.preview, false);
  assert.equal(unsealJson.zone, "secret");
  assert.equal(unsealJson.isolated, false);
  assert.deepEqual(unsealJson.stoppedSessions, []);
  assert.match(unsealJson.say, /secret is now non-isolated/);
  assert.equal(hub.tables.zone.get("secret").isolated, 0);

  // 4. ZH isolate & unseal preview + exact next execution + ZH apply details
  person(hub, "secret-worker-zh", { zone: "secret", role: "build", person: "user", trust: "own" });
  await hub.do("agent.join", { words: ["@secret-worker-zh", "secret/build"], options: {} }, user);

  const zhIsoPrev = await command(client, ["zone", "set", "secret", "--isolated"], { lang: "zh" });
  assert.match(zhIsoPrev, /隔离预览/);
  assert.match(zhIsoPrev, /swarm zone set secret --isolated --yes/);
  assert.doesNotMatch(zhIsoPrev, /--isolated yes/);
  const zhIsoPrevJson = JSON.parse(await command(client, ["zone", "set", "secret", "--isolated", "--json"], { lang: "zh" }));
  assert.deepEqual(zhIsoPrevJson.next, ["swarm zone set secret --isolated --yes"]);

  const zhIsoApply = await runExact(zhIsoPrevJson.next[0], { lang: "zh" });
  assert.equal(zhIsoApply.code, 0);
  assert.notEqual(zhIsoApply.out.trim(), "done");
  assert.notEqual(zhIsoApply.out.trim(), "已完成。");
  assert.match(zhIsoApply.out, /secret.*隔离.*1 个会话/);
  assert.equal(hub.tables.zone.get("secret").isolated, 1);

  const zhUnsealPrev = await command(client, ["zone", "set", "secret", "--no-isolated"], { lang: "zh" });
  assert.match(zhUnsealPrev, /隔离预览/);
  assert.match(zhUnsealPrev, /swarm zone set secret --no-isolated --yes/);
  assert.doesNotMatch(zhUnsealPrev, /--isolated no/);
  const zhUnsealPrevJson = JSON.parse(await command(client, ["zone", "set", "secret", "--no-isolated", "--json"], { lang: "zh" }));
  assert.deepEqual(zhUnsealPrevJson.next, ["swarm zone set secret --no-isolated --yes"]);

  const zhUnsealApply = await runExact(zhUnsealPrevJson.next[0], { lang: "zh" });
  assert.equal(zhUnsealApply.code, 0);
  assert.match(zhUnsealApply.out, /secret.*取消隔离.*0 个会话/);
  assert.equal(hub.tables.zone.get("secret").isolated, 0);
});
