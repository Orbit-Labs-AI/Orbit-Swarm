import { kernel, stop } from "./kernel.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { build, get, registry, unread } from "../modules/type/registry.mjs";
import { local } from "../core/rights.mjs";

async function waitFor(fn, maxMs = 6000, stepMs = 40) {
  const until = Date.now() + maxMs;
  let last;
  while (Date.now() < until) {
    last = await fn();
    if (last) return last;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return last;
}

// Rewrite a freshly started solo hub's DB, *1 ledger, and in-memory program catalogue to exact 0.1.0 notice types:
// - notice/read@1 and its children have no cases (0.1.0 digests)
// - notice/access@1 lacks place field and cases (0.1.0 says with {zone})
// - notice/signin@1 lacks tasks field and cases (0.1.0 says with {weight})
// - notice/access-reply does not exist
function downgradeTo010Catalog(hub) {
  const store = hub.store;
  const gLines = store.all("SELECT pos, n, at, body FROM ledger WHERE name='*1' ORDER BY n");
  assert.ok(gLines.length >= 1, "expected solo *1 bootstrap ledger lines");

  const updatedRows = new Map();
  const oldProgram = new Map();
  const track = (board, id, version, patch) => updatedRows.set(board + "/" + id + "@" + version, patch);

  const readRow = store.get("SELECT * FROM type WHERE board='notice' AND scope='' AND id='read' AND version=1");
  const readBody = JSON.parse(readRow.body);
  delete readBody.cases;
  const readBuilt = build(hub, readBody, undefined, { program: true, v: 1 });
  const readDigest = readBuilt.digest;
  oldProgram.set("read", readBuilt);
  track("notice", "read", 1, { body: JSON.stringify(readBody), digest: readDigest });

  for (const child of store.all("SELECT * FROM type WHERE board='notice' AND scope='' AND base=':read' AND id<>'access-reply'")) {
    const body = JSON.parse(child.body);
    delete body.cases;
    const built = build(hub, body, readBuilt, { program: true, v: child.version });
    oldProgram.set(child.id, built);
    track("notice", child.id, child.version, { body: JSON.stringify(body), digest: built.digest, parentDigest: readDigest });
  }

  for (const [id, dropField, oldVar, baseId] of [["access", "place", "zone", "allow"], ["signin", "tasks", "weight", "act"]]) {
    const baseType = get(hub, "notice", baseId);
    const curRow = store.get("SELECT * FROM type WHERE board='notice' AND scope='' AND id=? AND version=1", id);
    const oldBody = JSON.parse(curRow.body);
    delete oldBody.fields[dropField];
    delete oldBody.cases;
    for (const lang of ["en", "zh"]) for (const k of ["title", "why"]) {
      oldBody.rules.says[lang][k] = oldBody.rules.says[lang][k].replaceAll("{" + dropField + "}", "{" + oldVar + "}");
    }
    const oldBuilt = build(hub, oldBody, baseType, { program: true, v: 1 });
    oldProgram.set(id, oldBuilt);
    track("notice", id, 1, { body: JSON.stringify(oldBody), digest: oldBuilt.digest, starts: oldBuilt.starts });
  }

  store.tx(() => {
    store.run("DELETE FROM type WHERE board='notice' AND scope='' AND id='access-reply'");
    for (const [key, patch] of updatedRows) {
      const [board, rest] = key.split("/");
      const [id, vStr] = rest.split("@");
      const cols = Object.keys(patch);
      store.run(
        "UPDATE type SET " + cols.map(c => c + "=?").join(",") + " WHERE board=? AND scope='' AND id=? AND version=?",
        ...cols.map(c => patch[c]), board, id, Number(vStr)
      );
    }

    let prev = "", lastN = 0, lastSum = "", lastAt = 0;
    for (const row of gLines) {
      const line = JSON.parse(row.body);
      const nextRows = [];
      for (const change of line.rows) {
        const [tbl, op, key, fields] = change;
        if (tbl === "type" && key.board === "notice" && key.id === "access-reply") continue;
        const p = tbl === "type" && op === "add" ? updatedRows.get(key.board + "/" + key.id + "@" + key.version) : null;
        nextRows.push(p ? [tbl, op, key, { ...fields, ...p }] : change);
      }
      line.rows = nextRows;
      line.prev = prev;
      const body = JSON.stringify(line);
      const nextSum = (hub.ledger ?? hub.localLedger).picture.checksum(body);
      store.run("UPDATE ledger SET sum=?, body=? WHERE pos=?", nextSum, body, row.pos);
      prev = lastSum = nextSum;
      lastN = row.n;
      lastAt = row.at;
    }
    store.run("UPDATE head SET n=?, sum=?, at=? WHERE name='*1'", lastN, lastSum, lastAt);
  });

  // Update in-memory program map so this running process genuinely behaves as a 0.1.0 binary
  const noticeProg = registry(hub).boards.get("notice").program;
  noticeProg.delete("access-reply");
  for (const [id, built] of oldProgram) noticeProg.set(id, built);
}

async function openPaired010(t, { twoVoters = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peer-upgrade-"));
  const live = new Set();
  const track = h => { live.add(h); return h; };
  const closeOne = async h => { live.delete(h); if (!h.closing) await stop(h); };
  t.after(async () => {
    for (const h of [...live]) await closeOne(h);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const dbA = path.join(dir, "a.db"), dbB = path.join(dir, "b.db");

  const a = track(kernel(t, dbA)), b = track(kernel(t, dbB));
  await a.start();
  await b.start();
  downgradeTo010Catalog(a);
  downgradeTo010Catalog(b);

  const [ac, at] = (await a.do("link.init", { words: ["studio"], options: { port: 0 } })).split(" ");
  const bc = await b.do("link.init", { words: ["laptop"], options: { lead: "studio" } });
  await a.do("link.add", { words: [bc] });
  const offline = once(b.peer, "offline").then(([, err]) => { throw err; });
  await b.do("link.add", { words: [ac], options: { at } });
  await Promise.race([offline, b.ledger.wait("studio", 1)]);
  await a.live.helm.tick();
  await a.ledger.numbers.refill();
  await b.ledger.numbers.refill();
  await a.ledger.reached(b.ledger.vector());
  await b.ledger.reached(a.ledger.vector());

  if (twoVoters) {
    await a.do("lead.vote", { words: ["laptop"] }, local);
    await a.ledger.reached(b.ledger.vector());
    await b.ledger.reached(a.ledger.vector());
  }

  await a.do("zone.open", { args: { id: "dock", title: "Dock" } }, local);
  await b.ledger.reached(a.ledger.vector());
  const chk = await a.do("link.check", {}, local);
  assert.equal(chk.rows.find(r => r.id === "laptop")?.compared?.equal, true);

  return { dir, dbA, dbB, a, b, track, closeOne };
}

async function waitSynced(a, b) {
  const ok = await waitFor(async () => {
    if (!a.peer?.links.has("laptop") || !b.peer?.links.has("studio")) return false;
    if (a.live.helm?.lead() !== "studio") return false;
    const va = a.ledger.vector(), vb = b.ledger.vector();
    return Object.keys({ ...va, ...vb }).every(k => (va[k] ?? 0) === (vb[k] ?? 0));
  }, 8000, 50);
  assert.ok(ok, "peers must reconnect and reach identical ledger vectors");
}

function noticeTypes(hub) {
  return hub.store.all(
    "SELECT board, scope, id, version, state, by, digest, parentDigest, at, ended FROM type WHERE board='notice' AND id IN ('access','access-reply','signin') ORDER BY id, version"
  );
}

test("#36899 rolling 0.1.0 -> 0.1.1 leader-first upgrade syncs built-in types via group ledger with 0 drift and 0 troubles", { timeout: 20000 }, async t => {
  let { dbA, dbB, a, b, track, closeOne } = await openPaired010(t);

  // Step 1: Upgrade leader A to 0.1.1 while follower B stays running on 0.1.0
  await closeOne(a);
  a = track(kernel(t, dbA));
  await a.start();

  // Wait for A to upgrade notice types via *1 and replicate to B
  const upgraded = await waitFor(() =>
    a.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access-reply' AND state='valid'")?.version === 1
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='signin' AND state='valid'")?.version === 2
  , 8000, 50);
  assert.ok(upgraded, "leader A must upgrade notice/access@2, access-reply@1, signin@2 via *1 and replicate to B");
  await waitSynced(a, b);

  // Mixed state (A=0.1.1, B=0.1.0) must have compared.equal === true and 0 troubles
  const chkMixed = await a.do("link.check", {}, local);
  assert.equal(chkMixed.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.deepEqual(chkMixed.rows.find(r => r.id === "laptop")?.compared?.differences, []);
  assert.deepEqual(noticeTypes(a), noticeTypes(b), "timestamps and rows must match identically between A and B");
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);
  assert.deepEqual(unread(b), []);

  // Step 2: Now upgrade follower B to 0.1.1
  await closeOne(b);
  b = track(kernel(t, dbB));
  await b.start();
  await waitSynced(a, b);

  // Both on 0.1.1 must have compared.equal === true, 0 troubles, identical rows, still at v2 (no v3)
  const chkBoth = await a.do("link.check", {}, local);
  assert.equal(chkBoth.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.deepEqual(chkBoth.rows.find(r => r.id === "laptop")?.compared?.differences, []);
  assert.deepEqual(noticeTypes(a), noticeTypes(b));
  assert.equal(a.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'").version, 2);
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);

  // 0.1.0-compatible cases preserved on upgraded rows for --back rollback safety
  for (const id of ["access", "access-reply", "signin"]) {
    const row = a.store.get("SELECT body FROM type WHERE board='notice' AND id=? AND state='valid'", id);
    for (const c of JSON.parse(row.body).cases ?? []) {
      assert.notEqual(c.then, "accepted");
      assert.equal(c.take, undefined);
    }
  }
});

test("#36899 rolling 0.1.0 -> 0.1.1 follower-first upgrade never writes types on follower before leader upgrades", { timeout: 20000 }, async t => {
  let { dbA, dbB, a, b, track, closeOne } = await openPaired010(t);

  // Step 1: Upgrade follower B to 0.1.1 FIRST while leader A stays running on 0.1.0
  await closeOne(b);
  b = track(kernel(t, dbB));
  await b.start();
  await waitSynced(a, b);

  // Follower B must NOT have locally inserted access@2, access-reply@1, or signin@2
  assert.equal(b.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'").version, 1);
  assert.equal(b.store.get("SELECT version FROM type WHERE board='notice' AND id='signin' AND state='valid'").version, 1);
  assert.equal(b.store.get("SELECT 1 FROM type WHERE board='notice' AND id='access-reply'"), undefined);

  // Mixed state (A=0.1.0, B=0.1.1) must have compared.equal === true and 0 troubles
  const chkMixed = await a.do("link.check", {}, local);
  assert.equal(chkMixed.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.deepEqual(chkMixed.rows.find(r => r.id === "laptop")?.compared?.differences, []);
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);

  // Step 2: Now upgrade leader A to 0.1.1 -> A upgrades via *1 and replicates to B
  await closeOne(a);
  a = track(kernel(t, dbA));
  await a.start();

  const upgraded = await waitFor(() =>
    a.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access-reply' AND state='valid'")?.version === 1
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='signin' AND state='valid'")?.version === 2
  , 8000, 50);
  assert.ok(upgraded, "leader A must upgrade notice types via *1 and replicate to already-0.1.1 follower B");
  await waitSynced(a, b);

  const chkBoth = await a.do("link.check", {}, local);
  assert.equal(chkBoth.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.deepEqual(chkBoth.rows.find(r => r.id === "laptop")?.compared?.differences, []);
  assert.deepEqual(noticeTypes(a), noticeTypes(b));
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);
});

test("#36899 stopped-board 2-voter upgrade -> restart idempotency ends with compared.equal: true and 0 troubles", { timeout: 20000 }, async t => {
  let { dbA, dbB, a, b, track, closeOne } = await openPaired010(t, { twoVoters: true });

  // Stop both, then start both on 0.1.1 simultaneously (2-voter quorum required for helm.propose)
  await closeOne(b);
  await closeOne(a);
  a = track(kernel(t, dbA));
  b = track(kernel(t, dbB));
  await a.start();
  await b.start();

  const upgraded = await waitFor(() =>
    a.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'")?.version === 2
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='access-reply' AND state='valid'")?.version === 1
    && b.store.get("SELECT version FROM type WHERE board='notice' AND id='signin' AND state='valid'")?.version === 2
  , 10000, 50);
  assert.ok(upgraded, "2-voter leader must upgrade notice types through quorum consensus and replicate to voter B");
  await waitSynced(a, b);

  const chk1 = await a.do("link.check", {}, local);
  assert.equal(chk1.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.deepEqual(noticeTypes(a), noticeTypes(b));
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);

  // Restart both again (simulating forward/restart idempotency): no v3, no extra *1 lines, 0 drift
  const groupSeqBefore = a.ledger.seq(a.ledger.group);
  await closeOne(b);
  await closeOne(a);
  a = track(kernel(t, dbA));
  b = track(kernel(t, dbB));
  await a.start();
  await b.start();
  await waitSynced(a, b);
  await new Promise(r => setTimeout(r, 200));

  assert.equal(a.ledger.seq(a.ledger.group), groupSeqBefore, "restarting already-upgraded cluster must not append extra *1 lines");
  assert.equal(a.store.get("SELECT version FROM type WHERE board='notice' AND id='access' AND state='valid'").version, 2);
  const chk2 = await a.do("link.check", {}, local);
  assert.equal(chk2.rows.find(r => r.id === "laptop")?.compared?.equal, true);
  assert.equal(a.tables.trouble.count(), 0);
  assert.equal(b.tables.trouble.count(), 0);
});
