import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { read } from "../core/access.mjs";
import { local, through, closeWindows } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { book } from "../modules/usage.mjs";
import { closeMonth, scheduleClose } from "../modules/stats/close.mjs";
import { HOUR } from "../modules/stats/time.mjs";

const at = Date.UTC(2026,11,15,2);
const worker = { name:"worker", person:"worker", trust:"member" };

function seed(t) {
  const h = kernel(t);
  t.after(() => { h.modules.stats.stop(h); closeWindows(h); });
  h.now = () => Date.UTC(2027,1,10);
  h.modules.stats.start(h);
  h.tables.person.add({ id:worker.name, at:1, salt:"test" });
  for (const [zone,level] of [["core",3],["other",1]]) {
    openZone(h,zone);
    h.tables.granted.add({ person:worker.name, zone, level, by:"user", at:1 });
    const turns = [0,2].flatMap(hour => Array.from({length:6},(_,i) => ({
      id:hour+"-"+i, at:at+hour*HOUR+i*1000, input:100, read:0, write:0, output:50, cost:.01,
      context:level===3 ? 90 : 10, window:100, ms:500
    })));
    book(h,{ name:zone+"-agent", zone, person:"user", account:"private", model:"luna" },turns);
  }
  closeMonth(h,{ month:"2026-12" });
  return h;
}

async function context(h, hours = 1, who = local, zone = "core", step = "hour") {
  const result = await read(h,"figures",{ names:"context", ...(zone && { zone }), since:at, until:at+hours*HOUR, step },who);
  return result.figures[0];
}

test("S4.1 stripping verified detail keeps its bins readable; a real correction still marks the hour", async t => {
  const h = seed(t);
  const stale = () => h.store.value("SELECT count(*) FROM stale WHERE book='turns'");
  assert.equal(stale(),0);
  const f = await context(h);
  assert.deepEqual([f.n,f.value],[6,1]);
  h.tx(() => {
    h.store.run("UPDATE usage SET input=input+1 WHERE hour=? AND zone='core'",at);
    assert.equal(stale(),1);
  });
});

test("S4.2 an unrelated chapter does not disable retained turn distributions", async t => {
  const h = seed(t);
  h.store.run("INSERT INTO period(name,start,end) VALUES('nov',?,?)",Date.UTC(2026,10,1),Date.UTC(2026,10,15));
  const f = await context(h);
  assert.deepEqual([f.n,f.value],[6,1]);
  h.store.run("UPDATE usage SET era='nov' WHERE zone='other'");
  assert.equal((await context(h)).n,6, "a chapter cut in a different zone cannot affect the same hour here");
});

test("S4.3 a verified idle hour has no gap, but a cut through stripped observations does", async t => {
  const h = seed(t);
  const f = await context(h,3);
  assert.deepEqual([f.n,f.value,f.gaps.detail],[12,1,undefined]);
  const cut = await context(h,.25,local,"core","quarter");
  assert.deepEqual(cut.gaps.detail,[[at,at+HOUR/4]]);
});

test("S4.4 a work grant exposes only that zone's folds, without other people's account identities", async t => {
  const h = seed(t);
  const f = await context(h,1,worker,null);
  assert.deepEqual([f.n,f.value],[6,1]);
  const window = through(h,worker);
  assert.equal(window.store.value("SELECT count(*) FROM line WHERE zone!='core' OR account IS NOT NULL"),0);
  assert.equal(window.store.value("SELECT sum(n) FROM hour h JOIN line l ON h.line=l.id WHERE l.name='fill'"),12);
  assert.equal(window.store.value("SELECT count(*) FROM fold"),0);
  await assert.rejects(context(h,1,worker,"other"), { code:"right" });
});

test("S4.5 closing January also finishes retention for December, never early or twice", t => {
  const h = kernel(t);
  h.setTo("autoClose",true);
  h.now = () => Date.UTC(2027,0,5);
  book(h,{ name:"writer",zone:"core" },[{ at, input:10, read:0, write:0, output:5, cost:.01 }]);
  scheduleClose(h);
  const state = () => h.store.value("SELECT stripped FROM stats_close WHERE month='2026-12'");
  assert.equal(state(),0);
  h.now = () => Date.UTC(2027,1,5);
  scheduleClose(h);
  scheduleClose(h);
  assert.equal(state(),1);
  assert.equal(h.store.value("SELECT count(*) FROM usage WHERE samples IS NOT NULL"),0);
  assert.equal(h.store.value("SELECT count(*) FROM stats_report WHERE month='2026-12'"),1);
});
