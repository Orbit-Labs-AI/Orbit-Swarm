import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../core/store.mjs";
import { ExpectRegistry, SILENCE_MAX_MS } from "../modules/trouble/expect.mjs";

const HOUR = 3_600_000;

test("S108 expected backup missing for 26 h fires one incident; restarts and backward clock jumps never duplicate it", () => {
  const store = new Store(":memory:");
  const reg = new ExpectRegistry(store);
  const t0 = 1_800_000_000_000;

  // Register S145 backup.made every 26 h on machine studio
  reg.register({ kind: "backup.made", machine: "studio", subject: "store/backup", every: 26 * HOUR, class: "data", code: "backup.old", thing: "store/backup", now: t0 });

  // Another machine cannot advance studio's deadline
  assert.equal(reg.succeeded({ kind: "backup.made", machine: "mini", subject: "store/backup", now: t0 + 10 * HOUR }), null);

  // Not overdue at 25 h
  let opened = 0;
  assert.equal(reg.checkDue({ machine: "studio", now: t0 + 25 * HOUR, openIncident: () => ++opened }).length, 0);

  // Overdue at 26 h -> exactly one incident
  const fired1 = reg.checkDue({ machine: "studio", now: t0 + 26 * HOUR, openIncident: () => ++opened });
  assert.equal(fired1.length, 1);
  assert.equal(fired1[0].fault.class, "data");
  assert.equal(fired1[0].fault.code, "backup.old");
  assert.equal(opened, 1);

  // Restart re-registration and repeated due checks do NOT duplicate the incident
  reg.register({ kind: "backup.made", machine: "studio", subject: "store/backup", every: 26 * HOUR, class: "data", code: "backup.old", thing: "store/backup", now: t0 + 27 * HOUR });
  assert.equal(reg.checkDue({ machine: "studio", now: t0 + 28 * HOUR, openIncident: () => ++opened }).length, 0);

  // Backward clock jump does not move due earlier or duplicate
  assert.equal(reg.checkDue({ machine: "studio", now: t0 + 26 * HOUR - 5000, openIncident: () => ++opened }).length, 0);

  // Success on owning machine clears the incident and schedules next 26 h
  const updated = reg.succeeded({ kind: "backup.made", machine: "studio", subject: "store/backup", now: t0 + 29 * HOUR });
  assert.equal(updated.trouble, null);
  assert.equal(updated.due, t0 + 55 * HOUR);

  // Retire on disable prevents future firing
  reg.retire({ kind: "backup.made", machine: "studio", subject: "store/backup" });
  assert.equal(reg.checkDue({ machine: "studio", now: t0 + 100 * HOUR, openIncident: () => ++opened }).length, 0);
  store.close();
});

test("S108 announced silence covers only authorized scope for <= 7 days and NEVER silences access, secrets or data integrity", () => {
  const store = new Store(":memory:");
  const reg = new ExpectRegistry(store);
  const now = 1_800_000_000_000;

  assert.throws(() => reg.addSilence({ thing: "provider/a@studio", by: "lead", why: "maint", starts: now, ends: now + SILENCE_MAX_MS + 1 }), /7 days/);
  reg.addSilence({ thing: "provider/a@studio", zone: "core", scope: "zone", machine: "studio", by: "lead", why: "planned window", starts: now, ends: now + 2 * HOUR });

  // Ordinary transient fault in matching boundary IS silenced
  assert.equal(reg.isSilenced({ class: "provider", code: "overloaded", thing: "provider/a@studio" }, { zone: "core", scope: "zone", machine: "studio", now: now + 1000 }), true);
  // Different zone is NOT silenced
  assert.equal(reg.isSilenced({ class: "provider", code: "overloaded", thing: "provider/a@studio" }, { zone: "other", scope: "zone", machine: "studio", now: now + 1000 }), false);
  // Security/access/data integrity faults are NEVER silenced even if thing matches
  assert.equal(reg.isSilenced({ class: "access", code: "secret.seen", thing: "provider/a@studio" }, { zone: "core", scope: "zone", machine: "studio", now: now + 1000 }), false);
  assert.equal(reg.isSilenced({ class: "data", code: "damaged", thing: "provider/a@studio" }, { zone: "core", scope: "zone", machine: "studio", now: now + 1000 }), false);

  // Expiry reconciles once
  const expired = reg.expireSilences(now + 2 * HOUR);
  assert.equal(expired.length, 1);
  assert.equal(reg.expireSilences(now + 3 * HOUR).length, 0);
  store.close();
});

test("S108 audits run in bounded batches, recheck before mend, and emit loose.end on repetition within a week", () => {
  const store = new Store(":memory:");
  store.declare("CREATE TABLE demo (id INTEGER PRIMARY KEY, orphaned INTEGER)");
  store.run("INSERT INTO demo VALUES (1, 1), (2, 1)");
  const reg = new ExpectRegistry(store);
  const loose = [];
  const audits = {
    "orphaned rows": {
      sql: "SELECT id FROM demo WHERE orphaned = 1",
      recheck: (s, r) => s.value("SELECT orphaned FROM demo WHERE id = ?", r.id) === 1,
      mend: (s, r) => s.run("UPDATE demo SET orphaned = 0 WHERE id = ?", r.id)
    }
  };
  // Read-only mode changes nothing
  const ro = reg.runAudits(audits, { apply: false, now: 1000 });
  assert.equal(ro[0].found, 2);
  assert.equal(ro[0].mended, 0);
  assert.equal(store.value("SELECT count(*) FROM demo WHERE orphaned = 1"), 2);

  // Apply mends both
  const run1 = reg.runAudits(audits, { apply: true, now: 1000 });
  assert.equal(run1[0].mended, 2);
  assert.equal(loose.length, 0);

  // Same row orphaned again within a week -> emits loose.end
  store.run("UPDATE demo SET orphaned = 1 WHERE id = 1");
  reg.runAudits(audits, { apply: true, now: 2000, onLooseEnd: f => loose.push(f) });
  assert.equal(loose.length, 1);
  assert.equal(loose[0].code, "loose.end");
  store.close();
});
