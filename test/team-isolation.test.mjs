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
