import { kernel } from "./kernel.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { digest as guardDigest } from "../modules/guard/common.mjs";
import { registry } from "../modules/type/registry.mjs";
import { activeSet } from "../modules/guard/sets.mjs";
import { local } from "../core/rights.mjs";

// Rewrite a fresh hub's *1 startup catalogue to simulate a 0.1.0 built-in catalogue:
// - removes 0.1.1-only built-in notice/access-reply
// - strips "cases" from a built-in type (updating digest)
// - changes built-in ruleset 1 base & digest (as core/guard.json changed in 0.1.1)
function simulate010Builtins(hub) {
  const store = hub.store;
  const gLines = store.all("SELECT pos, n, at, body FROM ledger WHERE name='*1' ORDER BY n");
  assert.ok(gLines.length >= 2, "expected fresh *1 bootstrap lines");

  const targetRow = store.get("SELECT * FROM type WHERE board='env' AND scope='' AND id='clean' AND version=1");
  assert.ok(targetRow, "expected built-in env/clean type");
  const strippedBody = JSON.parse(targetRow.body);
  delete strippedBody.cases;
  const strippedJson = JSON.stringify(strippedBody);
  const oldTypeDigest = "sha256:0100000000000000000000000000000000000000000000000000000000000001";

  const rulesetRow = store.get("SELECT * FROM ruleset WHERE id=1");
  assert.ok(rulesetRow, "expected built-in ruleset 1");
  const oldBase = JSON.parse(rulesetRow.base);
  oldBase.families.give = oldBase.families.give.filter(w => w !== "发我");
  const oldBaseJson = JSON.stringify(oldBase);
  const oldRulesetDigest = guardDigest([guardDigest(oldBase), JSON.parse(rulesetRow.body)]);

  store.tx(() => {
    store.run("DELETE FROM type WHERE board='notice' AND scope='' AND id='access-reply' AND version=1");
    store.run("UPDATE type SET body=?, digest=? WHERE board='env' AND scope='' AND id='clean' AND version=1",
      strippedJson, oldTypeDigest);
    store.run("UPDATE ruleset SET base=?, digest=? WHERE id=1", oldBaseJson, oldRulesetDigest);

    let prev = "", lastN = 0, lastSum = "", lastAt = 0;
    for (const row of gLines) {
      const line = JSON.parse(row.body);
      const nextRows = [];
      for (const change of line.rows) {
        const [tbl, op, key, fields] = change;
        if (tbl === "type" && key.board === "notice" && key.id === "access-reply") continue;
        if (tbl === "type" && op === "add" && key.board === "env" && key.id === "clean") {
          nextRows.push([tbl, op, key, { ...fields, body: strippedJson, digest: oldTypeDigest }]);
        } else if (tbl === "ruleset" && op === "add" && key.id === 1) {
          nextRows.push([tbl, op, key, { ...fields, base: oldBaseJson, digest: oldRulesetDigest }]);
        } else {
          nextRows.push(change);
        }
      }
      line.rows = nextRows;
      line.prev = prev;
      const body = JSON.stringify(line);
      const nextSum = hub.localLedger.picture.checksum(body);
      store.run("UPDATE ledger SET sum=?, body=? WHERE pos=?", nextSum, body, row.pos);
      prev = lastSum = nextSum;
      lastN = row.n;
      lastAt = row.at;
    }
    store.run("UPDATE head SET n=?, sum=?, at=? WHERE name='*1'", lastN, lastSum, lastAt);
  });

  // Simulated 0.1.0 binary does not ship 0.1.1-only notice/access-reply in its program catalogue
  registry(hub).boards.get("notice")?.program.delete("access-reply");

  // Refresh active guard cache so it starts warm with the simulated 0.1.0 ruleset
  activeSet(hub);
  return { oldTypeDigest, oldRulesetDigest };
}

async function pairHubs(lead, fol) {
  const [ac, at] = (await lead.do("link.init", { words: ["studio"], options: { port: 0 } })).split(" ");
  const bc = await fol.do("link.init", { words: ["laptop"], options: { lead: "studio" } });
  await lead.do("link.add", { words: [bc] });
  const offline = once(fol.peer, "offline").then(([, error]) => { throw error; });
  await fol.do("link.add", { words: [ac], options: { at } });
  await Promise.race([offline, fol.ledger.wait("studio", 1)]);
  await lead.live.helm.tick();
  await lead.ledger.numbers.refill();
  await fol.ledger.numbers.refill();
  await lead.ledger.reached(fol.ledger.vector());
  await fol.ledger.reached(lead.ledger.vector());
}

test("Trial 5 (#36890): cross-version 0.1.0-built-ins lead pairs cleanly with 0.1.1 follower", { timeout: 15000 }, async t => {
  const lead = kernel(t), fol = kernel(t);
  await lead.start();
  await fol.start();
  const { oldTypeDigest, oldRulesetDigest } = simulate010Builtins(lead);

  // Follower initially has 0.1.1 notice/access-reply and newer ruleset digest
  assert.ok(fol.store.get("SELECT 1 FROM type WHERE board='notice' AND id='access-reply'"));
  assert.notEqual(fol.store.get("SELECT digest FROM ruleset WHERE id=1").digest, oldRulesetDigest);

  await pairHubs(lead, fol);

  // Follower adopted lead's 0.1.0 catalogue bit-for-bit, dropped 0.1.1-only built-in, and refreshed active ruleset
  assert.equal(fol.store.get("SELECT 1 FROM type WHERE board='notice' AND id='access-reply'"), undefined);
  assert.equal(fol.store.get("SELECT digest FROM type WHERE board='env' AND id='clean' AND version=1").digest, oldTypeDigest);
  assert.equal(fol.store.get("SELECT digest FROM ruleset WHERE id=1").digest, oldRulesetDigest);
  assert.equal(activeSet(fol).id, 1);
  assert.deepEqual(lead.ledger.picture.compare(fol.ledger.picture.sums()), []);
});

test("Trial 5 (#36890): cross-version 0.1.1 lead pairs cleanly with 0.1.0-built-ins follower", { timeout: 15000 }, async t => {
  const lead = kernel(t), fol = kernel(t);
  await lead.start();
  await fol.start();
  simulate010Builtins(fol);

  const leadTypeDigest = lead.store.get("SELECT digest FROM type WHERE board='env' AND id='clean' AND version=1").digest;
  const leadRulesetDigest = lead.store.get("SELECT digest FROM ruleset WHERE id=1").digest;

  // Follower initially lacks 0.1.1 notice/access-reply
  assert.equal(fol.store.get("SELECT 1 FROM type WHERE board='notice' AND id='access-reply'"), undefined);

  await pairHubs(lead, fol);

  // Follower adopted lead's 0.1.1 catalogue bit-for-bit including new built-in type and updated ruleset
  assert.ok(fol.store.get("SELECT 1 FROM type WHERE board='notice' AND id='access-reply'"));
  assert.equal(fol.store.get("SELECT digest FROM type WHERE board='env' AND id='clean' AND version=1").digest, leadTypeDigest);
  assert.equal(fol.store.get("SELECT digest FROM ruleset WHERE id=1").digest, leadRulesetDigest);
  assert.equal(activeSet(fol).id, 1);
  assert.deepEqual(lead.ledger.picture.compare(fol.ledger.picture.sums()), []);
  assert.equal(lead.tables.trouble.count("code='version.old'"), 0);
  assert.equal(fol.tables.trouble.count("code='version.old'"), 0);
});

test("Trial 5 (#36890): real bootstrap failure is surfaced cleanly and lead never leaks *1 block reservations on retry", { timeout: 15000 }, async t => {
  const lead = kernel(t), fol = kernel(t);
  await lead.start();
  await fol.start();

  // Add a real non-builtin group write on follower's *1 ledger so bootstrap MUST refuse to hide it
  fol.tx(() => {
    fol.store.run("INSERT OR REPLACE INTO group_setting(name, value) VALUES ('custom_boot_test', '1')");
  });

  const [ac, at] = (await lead.do("link.init", { words: ["studio"], options: { port: 0 } })).split(" ");
  const bc = await fol.do("link.init", { words: ["laptop"], options: { lead: "studio" } });
  await lead.do("link.add", { words: [bc] });

  const failed = once(fol.peer, "offline");
  await fol.do("link.add", { words: [ac], options: { at } });
  const [, err] = await failed;
  assert.match(err.message, /local branch|trimmed frontier/);

  // Real bootstrap failure is surfaced in events (deduplicated peer.drift with code peer.sync) and link.show state
  const driftEvents = fol.events.all("WHERE kind='peer.drift'");
  assert.equal(driftEvents.length, 1);
  assert.equal(driftEvents[0].code, "peer.sync");
  assert.match(driftEvents[0].text, /local branch|trimmed frontier/);
  const shown = fol.read("machines", {}, local);
  assert.match(shown.rows.find(r => r.id === "studio")?.state ?? "", /local branch|trimmed frontier/);

  // Lead refuses numbers.grant for an unsynced peer (0 leaked *1 block reservations!)
  await lead.live.helm.tick();
  const groupBefore = lead.ledger.seq(lead.ledger.group);
  await assert.rejects(
    lead.ledger.numbers.grant({ requests: [{ kind: "task", small: true, large: 1000 }] }, "laptop"),
    e => e.code === "away" && /initial sync/.test(e.message)
  );
  assert.equal(lead.ledger.seq(lead.ledger.group), groupBefore);
  assert.equal(lead.store.value("SELECT count(*) FROM block WHERE ledger='laptop'"), 0);

  // Even after a peer syncs, repeated grant() while the previous *1 grant is unacked returns idempotently without leaking
  const reqs = [{ kind: "task", small: true, large: 1000 }];
  const firstSeq = await lead.ledger.numbers.grant({ requests: reqs, seed: 1 }, "laptop");
  const blocksAfterFirst = lead.store.value("SELECT count(*) FROM block WHERE ledger='laptop'");
  assert.ok(blocksAfterFirst > 0);
  const retrySeq = await lead.ledger.numbers.grant({ requests: reqs, seed: 1 }, "laptop");
  assert.equal(retrySeq, firstSeq);
  assert.equal(lead.store.value("SELECT count(*) FROM block WHERE ledger='laptop'"), blocksAfterFirst);
});

test("Trial 5 (#36933): the leader raises an actionable upgrade trouble when an older follower rejects its picture", { timeout: 15000 }, async t => {
  const lead = kernel(t), fol = kernel(t);
  await lead.start();
  await fol.start();
  const [ac, at] = (await lead.do("link.init", { words: ["studio"], options: { port: 0 } })).split(" ");
  const bc = await fol.do("link.init", { words: ["laptop"], options: { lead: "studio" } });

  // A shipped 0.1.0 follower rejects the newer built-in catalogue in its strict #bootstrap and loops.
  fol.ledger.picture.install = () => { throw new Error("the picture would hide a local branch or trimmed frontier"); };

  await lead.do("link.add", { words: [bc] });
  const offline = once(fol.peer, "offline");
  await fol.do("link.add", { words: [ac], options: { at } });
  await offline;

  const until = async (fn, ms = 6000) => {
    const stop = Date.now() + ms;
    while (Date.now() < stop) {
      const value = fn();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("timed out waiting for the leader trouble");
  };
  const trouble = await until(() => lead.tables.trouble.all().find(row => row.code === "version.old"));
  assert.equal(trouble.class, "network");
  assert.equal(trouble.thing, "machine/laptop");
  assert.match(trouble.what, /laptop/);
  assert.match(trouble.what, /0\.1\.0/);
  assert.match(trouble.what, /swarm update/);
  assert.equal(trouble.state, "human");
  const events = () => lead.events.count("kind='peer.drift' AND code='version.old'");
  assert.equal(events(), 1);
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.equal(events(), 1);
  assert.equal(lead.tables.trouble.all().filter(row => row.code === "version.old").length, 1);
});

test("fresh release follower with untouched solo telemetry:notice pairs cleanly with seed", { timeout: 15000 }, async t => {
  const lead = kernel(t), fol = kernel(t);
  await lead.start();
  await fol.start();
  for (const h of [lead, fol]) {
    h.modules.human.raise(h, { type: "telemetry", source: "telemetry/notice", cause: "telemetry:notice", requiredRight: "admin" });
  }
  await pairHubs(lead, fol);
  assert.equal(fol.tables.notice.get(1)?.source, "telemetry/notice");
  assert.deepEqual(lead.ledger.picture.compare(fol.ledger.picture.sums()), []);
});
