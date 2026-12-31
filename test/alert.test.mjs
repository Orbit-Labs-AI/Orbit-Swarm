import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { MODULES } from "../core/modules.mjs";
import { book } from "../modules/usage.mjs";
import { addAlert, dropAlert, evaluateAlert, evaluateAllAlerts, heldByAlerts, listAlerts } from "../modules/alert.mjs";
import { DAY, HOUR } from "../modules/stats/time.mjs";

function makeAlertHub(startNow = Date.UTC(2026, 11, 15, 14, 0)) {
  let clock = startNow;
  const store = new Store(":memory:");
  const hub = new Hub(store, { now: () => clock });
  hub.use(...MODULES);
  store.run("INSERT INTO zone(id,title,isolated,parent,opened) VALUES ('core','Core',0,NULL,0),('core.db','DB',0,'core',0)");
  return { hub, store, setNow: t => { clock = t; }, now: () => clock };
}

test("S57: cost.today > 1 holds new assignments, late yesterday usage never trips today, unknown releases hold without re-arming", () => {
  const { hub, store, now, setNow } = makeAlertHub();
  const events = [];
  hub.listen(({ events: evs }) => events.push(...evs.filter(e => e.kind.startsWith("alert."))));

  // Invalid figure name fails with exact 'usage' error & near suggestion.
  assert.throws(
    () => addAlert(hub, { rule: "costs.today > 1", zone: "core", then: "hold" }),
    err => err.code === "usage" && /costs\.today/.test(err.message) && /cost\.today/.test(err.message)
  );

  // Add hold alert on core (covers descendant core.db too).
  const a1 = addAlert(hub, { rule: "cost.today > 1", zone: "core", then: "hold", why: "runaway loop" });
  assert.equal(a1.state, "quiet");
  assert.equal(heldByAlerts(hub, "core.db"), null);

  // Late usage from YESTERDAY ($5.00) must NOT trip today's alert!
  book(hub, { name: "s1", zone: "core" }, [
    { id: "yest", at: now() - DAY, zone: "core", model: "opus", input: 100, read: 0, write: 0, output: 100, cost: "5.00", source: "harness" }
  ]);
  evaluateAlert(hub, store.get("SELECT * FROM alert WHERE id = ?", a1.id));
  assert.equal(store.value("SELECT state FROM alert WHERE id = ?", a1.id), "quiet");
  assert.equal(heldByAlerts(hub, "core.db"), null);

  // Today usage ($2.00) trips alert, sets armed=0, emits alert.held once, and holds core & core.db!
  book(hub, { name: "s1", zone: "core" }, [
    { id: "today1", at: now() - 1000, zone: "core", model: "opus", input: 100, read: 0, write: 0, output: 100, cost: "2.00", source: "harness" }
  ]);
  const tripped = evaluateAlert(hub, store.get("SELECT * FROM alert WHERE id = ?", a1.id));
  assert.equal(tripped.state, "true");
  assert.equal(tripped.armed, 0);
  assert.equal(heldByAlerts(hub, "core.db").length, 1);
  const heldEventsBefore = events.filter(e => e.kind === "alert.held").length;
  assert.equal(heldEventsBefore, 1);

  // Unknown (e.g. creator loses authority temporarily): releases ONLY this hold, reports once, keeps armed=0!
  const revoked = evaluateAlert(hub, tripped, { callerFor: () => ({ owner: false, person: "revoked", zones: new Map() }) });
  assert.equal(revoked.state, "unknown");
  assert.equal(revoked.armed, 0);
  assert.equal(heldByAlerts(hub, "core.db"), null);
  const toldAfterUnknown = events.filter(e => e.kind === "alert.told").length;
  assert.equal(toldAfterUnknown, 1);
  // Repeating unknown does NOT duplicate the unavailable notice.
  evaluateAlert(hub, revoked, { callerFor: () => ({ owner: false, person: "revoked", zones: new Map() }) });
  assert.equal(events.filter(e => e.kind === "alert.told").length, 1);

  // Returning to true after unknown re-enforces hold WITHOUT repeating alert.held notification!
  const backTrue = evaluateAlert(hub, store.get("SELECT * FROM alert WHERE id = ?", a1.id));
  assert.equal(backTrue.state, "true");
  assert.equal(heldByAlerts(hub, "core.db").length, 1);
  assert.equal(events.filter(e => e.kind === "alert.held").length, 1);

  // A second overlapping hold still blocks dispatch when the first alert is dropped!
  const a2 = addAlert(hub, { rule: "cost.today > 0.5", zone: "core", then: "hold", why: "second cap" });
  assert.equal(heldByAlerts(hub, "core.db").length, 2);
  dropAlert(hub, { id: a1.id, why: "cleared" });
  assert.equal(heldByAlerts(hub, "core.db").length, 1);
  assert.equal(heldByAlerts(hub, "core.db")[0].id, a2.id);

  // Next local day: cost.today becomes 0 -> genuine false re-arms a2 and releases hold!
  setNow(now() + DAY);
  const nextDay = evaluateAlert(hub, store.get("SELECT * FROM alert WHERE id = ?", a2.id));
  assert.equal(nextDay.state, "quiet");
  assert.equal(nextDay.armed, 1);
  assert.equal(heldByAlerts(hub, "core.db"), null);

  // Rights check on alert.list: reader without 'work' on core cannot see cost alerts!
  const limited = listAlerts(hub, { zone: "core" }, { owner: false, person: "viewer", zones: new Map([["core", 1]]) });
  assert.equal(limited.rows.length, 0);
  store.close();
});

test("S2: holds survive a background review and end when the creator loses lead", t => {
  const hub = kernel(t);
  hub.tables.zone.add({ id:"core", title:"Core", opened:1 });
  hub.tables.person.add({ id:"lea", salt:"test", at:1 });
  hub.tables.granted.add({ person:"lea", zone:"core", level:4, by:"user", at:1 });
  const caller = { name:"lea", person:"lea", trust:"member", proof:"device" };
  addAlert(hub,{ zone:"core", rule:"cost.today >= 0", then:"hold" },caller);
  assert.equal(evaluateAllAlerts(hub)[0].state,"true");
  assert.equal(heldByAlerts(hub,"core").length,1);
  hub.store.run("UPDATE granted SET level=1 WHERE person='lea'");
  assert.equal(evaluateAllAlerts(hub)[0].state,"unknown");
  assert.equal(heldByAlerts(hub,"core"),null);
});
