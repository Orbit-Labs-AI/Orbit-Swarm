import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify as cryptoVerify } from "node:crypto";
import test from "node:test";
import path from "node:path";
import { kernel, person, root, stop } from "./kernel.mjs";
import { planBell } from "../modules/human/bell.mjs";
import {
  b64urlDecode, b64urlEncode, encryptPush, generateVapidKeys,
  sendLocalNotice, sendWebPush, signVapid
} from "../core/push.mjs";

function decryptPush(body, { uaPrivateKey, auth }) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const recordSize = buf.readUInt32BE(16);
  const asPublic = buf.subarray(21, 86);
  const ciphertext = buf.subarray(86);
  const authTag = ciphertext.subarray(ciphertext.length - 16);
  const data = ciphertext.subarray(0, ciphertext.length - 16);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(typeof uaPrivateKey === "string" ? b64urlDecode(uaPrivateKey) : uaPrivateKey);
  const uaPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, typeof auth === "string" ? b64urlDecode(auth) : auth,
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(data), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) end--;
  if (end < 0 || padded[end] !== 0x02) throw new Error("invalid aes128gcm padding delimiter");
  return { plaintext: padded.subarray(0, end), recordSize, salt, asPublic };
}
import { Store } from "../core/store.mjs";
import { BELL_SQL } from "../modules/human/bell.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";

const MINUTE = 60_000;
const USER_TERM = { name: "user", person: "user", role: "user", proof: "terminal", final: true };

test("H6 RFC 8291 Section 5 aes128gcm byte-for-byte test vector, round-trip decrypt, VAPID ES256 and 404/410 cleanup", async () => {
  // RFC 8291 Section 5 exact test vector inputs
  const plaintext = "When I grow up, I want to be a watermelon";
  const uaPrivate = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
  const uaPublic = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
  const auth = "BTBZMqHH6r4Tts7J_aSIgg";
  const asPrivate = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
  const salt = "DGv6ra1nlYgDCS1FRnbzlw";

  // RFC 8291 Section 5 expected intermediate & final outputs
  const expectedAsPublic = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
  const expectedCek = "oIhVW04MRdy2XN9CiKLxTg";
  const expectedNonce = "4h_95klXJ5E_qnoN";

  const sealed = encryptPush(plaintext, {
    p256dh: uaPublic,
    auth,
    asPrivateKey: asPrivate,
    salt,
    recordSize: 4096
  });

  // Independent cross-check against Node.js native hkdfSync
  const refEcdh = createECDH("prime256v1");
  refEcdh.setPrivateKey(b64urlDecode(asPrivate));
  const refShared = refEcdh.computeSecret(b64urlDecode(uaPublic));
  const refIkm = Buffer.from(hkdfSync("sha256", refShared, b64urlDecode(auth), Buffer.concat([
    Buffer.from("WebPush: info\0"), b64urlDecode(uaPublic), refEcdh.getPublicKey()
  ]), 32));
  const refCek = Buffer.from(hkdfSync("sha256", refIkm, b64urlDecode(salt), "Content-Encoding: aes128gcm\0", 16));
  const refNonce = Buffer.from(hkdfSync("sha256", refIkm, b64urlDecode(salt), "Content-Encoding: nonce\0", 12));

  assert.equal(b64urlEncode(sealed.asPublic), expectedAsPublic);
  assert.equal(b64urlEncode(sealed.cek), expectedCek);
  assert.deepEqual(sealed.ikm, refIkm);
  assert.deepEqual(sealed.cek, refCek);
  assert.deepEqual(sealed.nonce, refNonce);
  assert.equal(sealed.header.length, 86);
  // RFC 8291 Section 5 exact complete encrypted body (144 bytes = 86 header + 41 plaintext + 1 delimiter + 16 GCM tag)
  assert.equal(sealed.body.length, 144);
  // RFC 8291 Section 5 exact byte-for-byte encrypted body (144 bytes)
  const expectedRfc8291Body =
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
  assert.equal(b64urlEncode(sealed.nonce), expectedNonce);
  assert.equal(b64urlEncode(sealed.body), expectedRfc8291Body);
  // Decrypt with UA private key to prove byte-for-byte authenticity & padding
  const opened = decryptPush(sealed.body, { uaPrivateKey: uaPrivate, auth });
  assert.equal(opened.plaintext.toString("utf8"), plaintext);
  assert.equal(opened.recordSize, 4096);
  assert.equal(b64urlEncode(opened.asPublic), expectedAsPublic);

  // Benchmark: sealing one push letter must stay well below 2 ms budget (§5)
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) encryptPush("One question waits for you", { p256dh: uaPublic, auth });
  const perLetterMs = (performance.now() - t0) / 50;
  assert.ok(perLetterMs < 2, `expected push seal < 2 ms, got ${perLetterMs.toFixed(3)} ms`);

  // VAPID ES256 signature verification
  const vapid = generateVapidKeys();
  const signed = signVapid({
    endpoint: "https://push.example.net/v1/abc",
    subject: "mailto:owner@example.org",
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
    nowSec: 1_800_000_000
  });
  assert.match(signed.authorization, /^vapid t=[^,]+, k=/);
  const parts = signed.jwt.split(".");
  assert.equal(parts.length, 3);
  const pubRaw = b64urlDecode(vapid.publicKey);
  const pubKeyObj = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: b64urlEncode(pubRaw.subarray(1, 33)), y: b64urlEncode(pubRaw.subarray(33, 65)) },
    format: "jwk"
  });
  const sigValid = cryptoVerify(
    "sha256",
    Buffer.from(parts[0] + "." + parts[1], "utf8"),
    { key: pubKeyObj, dsaEncoding: "ieee-p1363" },
    b64urlDecode(parts[2])
  );
  assert.equal(sigValid, true);

  // sendWebPush sets Topic: swarm, Content-Encoding: aes128gcm, Authorization, and detects 410 dead subscription
  let captured;
  const sub = { endpoint: "https://push.example.net/v1/sub1", keys: { p256dh: uaPublic, auth } };
  const okRes = await sendWebPush(sub, { title: "1 thing waits", tag: "swarm" }, {
    vapid,
    fetchFn: async (url, init) => {
      captured = { url, headers: init.headers, body: init.body };
      return { status: 201 };
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(captured.headers["Content-Encoding"], "aes128gcm");
  assert.equal(captured.headers["Topic"], "swarm");
  assert.match(captured.headers["Authorization"], /^vapid /);
  const dec = decryptPush(captured.body, { uaPrivateKey: uaPrivate, auth });
  assert.deepEqual(JSON.parse(dec.plaintext.toString("utf8")), { title: "1 thing waits", tag: "swarm" });

  const deadRes = await sendWebPush(sub, { title: "x" }, { vapid, fetchFn: async () => ({ status: 410 }) });
  assert.equal(deadRes.dead, true);

  // Local OS fallback uses argv (no shell interpolation)
  let capturedExec;
  const loc = await sendLocalNotice({
    title: 'Swarm $(rm -rf /)', body: '"quoted"', platform: "darwin",
    execFn: (bin, argv, _opts, cb) => { capturedExec = { bin, argv }; cb(null); }
  });
  assert.equal(loc.ok, true);
  assert.equal(capturedExec.bin, "/usr/bin/osascript");
  assert.equal(capturedExec.argv.at(-2), "Swarm $(rm -rf /)");
});

test("H6 bell.show returns only a stable public push key and the requesting device", async t => {
  const db = path.join(root, "push-board.db");
  const first = kernel(t, db);
  await first.start();
  const key = first.read("bell").key;
  assert.equal(Buffer.from(key, "base64url").length, 65);
  await stop(first);
  const hub = kernel(t, db);
  await hub.start();
  hub.tables.device.add({ id: "phone", person: "user", kind: "page", pin: "test-device", state: "open", at: hub.now() });
  const page = { ...USER_TERM, trust: "own", proof: "device", end: "phone" };
  const shown = hub.read("bell", {}, page);
  assert.equal(shown.key, key);
  assert.equal(shown.end, "phone");
  assert.doesNotMatch(JSON.stringify(shown), /privateKey|keys.json/);
  const other = kernel(t, path.join(root, "another.db"));
  await other.start();
  assert.notEqual(other.read("bell").key, key);
});

test("H6 a device set to urgent-only never falls through to a desktop call; read receipts stop pending deliveries", async t => {
  const hub = kernel(t), h = hub.modules.human;
  let now = Date.UTC(2027, 0, 4, 10);
  hub.now = () => now;
  openZone(hub, "core");
  const task = addTask(hub, { title: "Report", state: "ready", zone: "core" }, "user");
  const q = h.raise(hub, { type: "question", title: "Keep it?", why: "Waiting.", for: [task.id], zone: "core" });
  h.setBell(hub, { calls: "urgent", end: "phone", after: 2 }, USER_TERM);
  now += 2 * MINUTE;
  const sent = [];
  await h.dispatchCall(hub, "user", { localFn: () => sent.push("desktop") });
  assert.deepEqual(sent, []);
  assert.equal(h.callsTodayCount(hub, "user"), 0);
  for (const end of ["phone", "tablet"]) {
    h.setBell(hub, { calls: "all", end, push: { endpoint: "https://push.example/" + end,
      keys: { p256dh: "test", auth: "test" } } }, USER_TERM);
  }
  await h.dispatchCall(hub, "user", { pushFn: async sub => {
    sent.push(sub.endpoint);
    h.noticeSeen(hub, [q.id], USER_TERM);
    return { ok: true, status: 201 };
  } });
  assert.equal(sent.length, 1);
  assert.equal(h.callsTodayCount(hub, "user"), 1);
});

test("H6 blocked work creates one deadline and commits a keyed delivery before any network work", async t => {
  const hub = kernel(t), h = hub.modules.human;
  let now = Date.UTC(2027, 0, 4, 10);
  hub.now = () => now;
  await hub.start();
  const jobs = [];
  t.mock.method(hub, "order", (kind, job) => { jobs.push({ kind, job }); return { id: 1 }; });
  h.setBell(hub, { calls: "all", end: "here", after: 3 }, USER_TERM);
  const task = addTask(hub, { title: "Compile report", state: "ready" }, "user");
  h.raise(hub, { type: "question", title: "Keep it?", why: "Waiting.", for: [task.id] });
  hub.reactions.settle();
  assert.equal(hub.store.value("SELECT wake FROM bell_state WHERE person='user'"), now + 3 * MINUTE);
  now += 3 * MINUTE;
  hub.reactions.settle();
  const deliveries = jobs.filter(row => row.kind === "human.push");
  assert.equal(deliveries.length, 1);
  assert.equal(h.callsTodayCount(hub, "user"), 1);
  const call = hub.events.first("WHERE kind='notice.called'");
  assert.ok(deliveries[0].job.key.includes(call.data.callId));
  assert.doesNotMatch(JSON.stringify(deliveries[0].job.data), /Keep it/);
});

test("calls: controlled clock gives 60, 20, 5, 30 min; no call when unblocked; quiet hours, daily cap, partition & 410 cleanup", async t => {
  const mkScenario = (taskCount, coordBlocked = false) => {
    const hub = kernel(t);
    const t0 = Date.UTC(2027, 0, 4, 10, 0, 0); // 10:00 UTC (outside quiet hours 22:30-08:00)
    let now = t0;
    hub.now = () => now;
    const h = hub.modules.human;
    hub.setTo("userLanguage", "en");
    const lead = person(hub, "captain", { role: "lead", zone: null });
    openZone(hub, "core", { chief: lead.name });
    h.setBell(hub, { calls: "all", quiet: "22:30-08:00", timezone: "UTC", language: "en", end: "phone" }, USER_TERM);

    if (taskCount > 0) {
      const ids = [];
      for (let i = 1; i <= taskCount; i++) {
        const task = addTask(hub, { id: "T" + i, title: "Work " + i, zone: "core", state: "ready" }, "user");
        ids.push(task.id);
      }
      h.raise(hub, {
        type: "question", zone: "core", for: ids,
        title: "Choose approach?", why: "Blocks work.",
        options: ["a|Option A|Fast", "b|Option B|Simple"],
        recommend: "a", because: "Better."
      }, lead);
    }
    if (coordBlocked) {
      const coord = person(hub, "core-coord", { role: "coord", zone: "core", state: "blocked" });
      h.raise(hub, {
        type: "permission", zone: "core", source: "session/" + coord.name,
        data: {
          agent: coord.name, ask: "ask-coord-1", tool: "exec", executable: "/usr/bin/git",
          argv: ["status"], options: {}, workspace: "core-ws"
        }
      });
    }
    return { hub, h, t0, setNow: v => { now = v; } };
  };

  // 1 blocked task -> 60 min
  {
    const { hub, h, t0 } = mkScenario(1);
    assert.equal(h.nextCallFor(hub, "user", t0).callAt - t0, 60 * MINUTE);
  }
  // 3 blocked tasks -> 20 min
  {
    const { hub, h, t0 } = mkScenario(3);
    assert.equal(h.nextCallFor(hub, "user", t0).callAt - t0, 20 * MINUTE);
  }
  // 12 blocked tasks -> 5 min
  {
    const { hub, h, t0 } = mkScenario(12);
    assert.equal(h.nextCallFor(hub, "user", t0).callAt - t0, 5 * MINUTE);
  }
  // 1 taskless coordinator -> 30 min (weight = 2)
  {
    const { hub, h, t0 } = mkScenario(0, true);
    assert.equal(h.nextCallFor(hub, "user", t0).callAt - t0, 30 * MINUTE);
  }
  // 0 blocked tasks (open notice blocking nothing) -> no call!
  {
    const { hub, h, t0 } = mkScenario(0, false);
    const lead = hub.tables.session.get("captain");
    h.raise(hub, {
      type: "question", zone: "core",
      title: "FYI question?", why: "Blocks nobody.",
      options: ["a|Option A|Fast", "b|Option B|Simple"],
      recommend: "a", because: "Better."
    }, lead);
    assert.equal(h.nextCallFor(hub, "user", t0).callAt, null);
  }

  // Quiet hours, daily cap, single debit across two devices, 410 cleanup, isolated zone privacy, partition authority
  const { hub, h, t0, setNow } = mkScenario(12);
  const keys1 = generateVapidKeys();
  const keys2 = generateVapidKeys();
  const auth = b64urlEncode(Buffer.alloc(16, 7));
  h.setBell(hub, { end: "phone", calls: "all", words: "yes", push: { endpoint: "https://push.example/1", keys: { p256dh: keys1.publicKey, auth } } }, USER_TERM);
  h.setBell(hub, { end: "tablet", calls: "all", words: "no", push: { endpoint: "https://push.example/2", keys: { p256dh: keys2.publicKey, auth } } }, USER_TERM);

  // bell.show NEVER exposes bell.push!
  const shown = hub.read("bell", {}, { owner: true, person: "user" });
  assert.equal(shown.devices.length, 2);
  assert.equal(shown.devices[0].push, undefined);
  assert.equal(shown.devices[0].hasPush, true);

  // Partition without lead authority defers ordinary calls!
  hub.callAuthority = false;
  setNow(t0 + 5 * MINUTE);
  assert.equal((await h.dispatchCall(hub, "user", { now: t0 + 5 * MINUTE })).reason, "no-lead-authority");
  hub.callAuthority = true;

  // Dispatch across 2 devices: phone returns 410 (dead), tablet gets words=no (empty body) -> ONE debit & ONE event!
  const sent = [];
  const res = await h.dispatchCall(hub, "user", {
    now: t0 + 5 * MINUTE,
    pushFn: async (sub, payload) => {
      sent.push({ endpoint: sub.endpoint, payload });
      if (sub.endpoint.endsWith("/1")) return { ok: false, dead: true, status: 410 };
      return { ok: true, dead: false, status: 201 };
    }
  });
  assert.equal(res.called, true);
  assert.equal(sent.length, 2);
  const [phone, tablet] = ["/1", "/2"].map(end => sent.find(x => x.endpoint.endsWith(end)).payload);
  assert.match(phone.notice, /^N\d+$/);
  assert.equal(phone.body, hub.tables.notice.get(Number(phone.notice.slice(1))).title);
  assert.deepEqual([tablet.body, tablet.notice], ["", undefined]);
  assert.deepEqual(res.deadDevices, ["phone"]);
  assert.equal(res.deadMessage, "your phone no longer takes calls");
  assert.equal(hub.read("bell", {}, { owner: true, person: "user" }).devices.find(d => d.end === "phone").hasPush, false);
  // Only ONE notice.called event & ONE daily debit across both devices!
  assert.equal(hub.store.value("SELECT count(*) FROM event WHERE kind = 'notice.called'"), 1);
  assert.equal(h.callsTodayCount(hub, "user", t0 + 5 * MINUTE, "UTC"), 1);

  // Quiet hours (23:00 UTC -> deferred to 08:00 next day)
  const night = Date.UTC(2027, 0, 4, 23, 0, 0);
  setNow(night);
  const nightPlan = h.nextCallFor(hub, "user", night);
  assert.equal(nightPlan.callAt, Date.UTC(2027, 0, 5, 8, 0, 0));

  // Daily cap (12): exhaust remaining 11 slots -> 13th ordinary call is capped; urgent bypasses cap & quiet hours!
  hub.setTo("callsMost", 2);
  // Record second ordinary call
  setNow(Date.UTC(2027, 0, 4, 12, 0, 0));
  h.recordPersonLook(hub, "user", { at: Date.UTC(2027, 0, 4, 11, 50, 0) });
  await h.dispatchCall(hub, "user", { now: Date.UTC(2027, 0, 4, 12, 0, 0), pushFn: async () => ({ ok: true, status: 201 }) });
  assert.equal(h.callsTodayCount(hub, "user", Date.UTC(2027, 0, 4, 12, 0, 0), "UTC"), 2);
  const capped = h.nextCallFor(hub, "user", Date.UTC(2027, 0, 4, 12, 10, 0));
  assert.equal(capped.capped, true);

  // Urgent bypasses cap and quiet hours and does NOT increment non-urgent count!
  const lead = hub.tables.session.get("captain");
  const urg = h.raise(hub, {
    type: "question", zone: "core", urgent: "domain expires tonight",
    title: "Renew domain tonight?", why: "Expires in 3 hours.",
    options: ["yes|Renew|Keeps service online", "no|Let expire|Service stops"],
    recommend: "yes", because: "Critical."
  }, lead);
  const urgRes = await h.dispatchCall(hub, "user", {
    now: night,
    pushFn: async () => ({ ok: true, status: 201 })
  });
  assert.equal(urgRes.called, true);
  assert.equal(urgRes.urgent, true);
  assert.equal(h.callsTodayCount(hub, "user", night, "UTC"), 2);

  // Marking lead's --urgent as not urgent mutes lead urgent flag for 7 days!
  h.markNotUrgent(hub, urg.id, USER_TERM);
  const urg2 = h.raise(hub, {
    type: "question", zone: "core", urgent: "another urgent claim",
    title: "Second urgent?", why: "Lead thinks urgent.",
    options: ["a|Yes|Do it", "b|No|Skip it"], recommend: "a", because: "Lead says."
  }, lead);
  assert.equal(h.isUrgentNotice(hub, hub.read("notice", { id: urg2.id }, { owner: true }), "user", night + 1000), false);
});

test("declare() adds bell_state.away_from automatically and supports the documented destructive-change recipe", () => {
  const store = new Store(":memory:");
  try {
    // Legacy bell_state without away_from is upgraded by declare(BELL_SQL) without hand-written ALTER
    store.exec(`CREATE TABLE bell_state (
      person TEXT PRIMARY KEY, last_look INTEGER, last_call INTEGER,
      ordinary_since_look INTEGER NOT NULL DEFAULT 0, lead_urgent_muted_until INTEGER,
      page_active_at INTEGER, dead_notice_sent TEXT, wake INTEGER
    )`);
    store.declare(BELL_SQL);
    assert.ok(store.tableInfo("bell_state").some(c => c.name === "away_from"));

    // Destructive change (column rename/drop) is refused by declare(), then succeeds via the documented swap recipe
    store.declare("CREATE TABLE IF NOT EXISTS sample_mig (id INTEGER PRIMARY KEY, old_name TEXT)");
    store.run("INSERT INTO sample_mig (id, old_name) VALUES (1, 'alpha')");
    assert.throws(
      () => store.declare("CREATE TABLE IF NOT EXISTS sample_mig (id INTEGER PRIMARY KEY, new_name TEXT)"),
      /cannot be dropped or renamed/
    );
    const nextSql = "CREATE TABLE IF NOT EXISTS sample_mig (id INTEGER PRIMARY KEY, new_name TEXT); CREATE INDEX IF NOT EXISTS sample_mig_name ON sample_mig(new_name);";
    store.tx(() => {
      store.exec("CREATE TABLE sample_mig_new (id INTEGER PRIMARY KEY, new_name TEXT)");
      store.exec("INSERT INTO sample_mig_new (id, new_name) SELECT id, old_name FROM sample_mig");
      store.exec("DROP TABLE sample_mig");
      store.exec("ALTER TABLE sample_mig_new RENAME TO sample_mig");
      store.run("DELETE FROM _schema_columns WHERE tbl = ?", "sample_mig");
    });
    store.declare(nextSql);
    assert.equal(store.value("SELECT new_name FROM sample_mig WHERE id = 1"), "alpha");
    assert.ok(store.tableInfo("sample_mig").every(c => c.name !== "old_name"));
    store.declare(nextSql);

    // Additive upgrade keeps _schema_columns at baseline so an older release can still roll back
    store.declare("CREATE TABLE IF NOT EXISTS rev_mig (id INTEGER PRIMARY KEY, a TEXT)");
    store.declare("CREATE TABLE IF NOT EXISTS rev_mig (id INTEGER PRIMARY KEY, a TEXT, b INTEGER NOT NULL DEFAULT 0, c TEXT)");
    assert.ok(store.tableInfo("rev_mig").some(c => c.name === "b") && store.tableInfo("rev_mig").some(c => c.name === "c"));
    assert.deepEqual(JSON.parse(store.value("SELECT cols FROM _schema_columns WHERE tbl = ?", "rev_mig")), ["id", "a"]);
    // Older release re-declaring baseline schema succeeds (reverse trial / rollback)
    store.declare("CREATE TABLE IF NOT EXISTS rev_mig (id INTEGER PRIMARY KEY, a TEXT)");
    // Dropping a baseline column is still refused
    assert.throws(
      () => store.declare("CREATE TABLE IF NOT EXISTS rev_mig (id INTEGER PRIMARY KEY, b INTEGER NOT NULL DEFAULT 0)"),
      /cannot be dropped or renamed/
    );
  } finally {
    store.close();
  }
});

test("S5-07(5c) bell.show inherits board tz setting, replans calls on tz change, and preserves explicit --timezone override", async t => {
  const hub = kernel(t), h = hub.modules.human;
  // 16:00 UTC is outside 22:30-08:00 in UTC, but 00:00 (inside quiet hours!) in Asia/Shanghai (UTC+8)
  const now = Date.UTC(2027, 0, 4, 16, 0, 0);
  hub.now = () => now;
  await hub.start();
  assert.equal(hub.read("bell").habits.timezone, "UTC");

  // Changing board setting tz updates bell show without explicit bell set --timezone
  await hub.do("set", { words: ["tz", "Asia/Shanghai"] });
  assert.equal(hub.read("bell").habits.timezone, "Asia/Shanghai");

  // Setting another bell habit (quiet) does not freeze board tz; changing tz again still follows
  h.setBell(hub, { calls: "all", quiet: "22:30-08:00", end: "here", after: 5 }, USER_TERM);
  await hub.do("set", { words: ["tz", "UTC"] });
  assert.equal(hub.read("bell").habits.timezone, "UTC");

  // Raising a blocking notice in UTC schedules wake at 16:05 UTC; switching tz to Asia/Shanghai replans wake past 08:00 CST (00:00 UTC next day)
  const task = addTask(hub, { title: "Blocked work", state: "ready" }, "user");
  h.raise(hub, { type: "question", title: "Proceed?", why: "Waiting.", for: [task.id] });
  hub.reactions.settle();
  const wakeUtc = hub.store.value("SELECT wake FROM bell_state WHERE person='user'");
  assert.equal(wakeUtc, now + 5 * MINUTE);

  await hub.do("set", { words: ["tz", "Asia/Shanghai"] });
  hub.reactions.settle();
  const wakeCst = hub.store.value("SELECT wake FROM bell_state WHERE person='user'");
  assert.equal(wakeCst, Date.UTC(2027, 0, 5, 0, 0, 0));

  // Explicit bell set --timezone overrides board tz
  h.setBell(hub, { timezone: "America/New_York", end: "here" }, USER_TERM);
  assert.equal(hub.read("bell").habits.timezone, "America/New_York");
  await hub.do("set", { words: ["tz", "Europe/London"] });
  assert.equal(hub.read("bell").habits.timezone, "America/New_York");
});

test("planBell keeps an already-due urgent wake stable across millisecond clock ticks (idempotent reaction)", async t => {
  const hub = kernel(t);
  let clock = Date.UTC(2027, 0, 4, 16, 0, 0);
  hub.now = () => clock;
  await hub.start();
  hub.setTo("userLanguage", "en");
  openZone(hub, "core", {});
  await hub.do("need", {
    words: ["decide", "Drop the plan?"],
    options: { zone: "core", why: "Urgent.", option: ["yes|Ship|Go", "no|Wait|Hold"], recommend: "yes", because: "Ready.", to: ["user"], due: "20m", silence: "drop" }
  }, USER_TERM);
  // Exercise planBell twice across a 1 ms tick inside one reaction transaction (as checkIdempotent does on "human on notice.*")
  hub.tx(() => {
    planBell(hub, "user");
    const firstWake = hub.store.value("SELECT wake FROM bell_state WHERE person='user'");
    assert.equal(firstWake, clock);
    hub.checkIdempotent("human on notice.*", null, () => {
      clock += 1;
      planBell(hub, "user");
    });
    assert.equal(hub.store.value("SELECT wake FROM bell_state WHERE person='user'"), firstWake);
  });
});
