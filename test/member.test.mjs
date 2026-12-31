import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { local, may, through } from "../core/rights.mjs";
import { member } from "../modules/member.mjs";
import { unpack } from "../modules/member/line.mjs";
import { argumentsOf } from "../core/usage.mjs";

function setup(t) {
  const h = kernel(t);
  h.now = () => 1000;
  h.live.public = { at: [{ url: "tls://127.0.0.1:4000", pin: "a".repeat(64) }] };
  for (const [id, parent, isolated] of [["docs"], ["docs.api", "docs"], ["lab", null, 1], ["lab.api", "lab"]])
    h.tables.zone.add({ id, title: id, parent, isolated, opened: 1 });
  return h;
}
const call = (hub, name, args, caller = local, key) => hub.do("member." + name, { args, key }, caller);
const invite = (h, name, zone, extra = {}, caller, key) => call(h, "invite", { name, ...(zone && { zone: [zone] }), ...extra }, caller, key);
const join = (h, code, device, pin) => h.tx(() => member.joinDevice(h, { code: unpack(code).secret, device, pin }));
const who = (person, end) => ({ person, name: person, end, role: "member", trust: "member", proof: "device" });

test("S41 a waiting device can be confirmed from a notice without saving the code", async t => {
  const hub = setup(t);
  const pending = join(hub, (await invite(hub, "ana", "docs", { confirm: true })).code, "desk", "desk-pin");
  const n = hub.tables.notice.first("WHERE type='device' AND state='open'");
  assert.ok(n);
  await hub.do("settle", { args: { id: "N" + n.id, answer: pending.code } }, { ...local, proof: "device" });
  assert.equal(hub.tables.device.get(pending.id).state, "open");
  const result = hub.tables.notice.get(n.id);
  assert.notEqual(result.state, "open");
  assert.ok(!JSON.stringify(result).includes(pending.code));
  const next = join(hub, (await invite(hub, "bob", "docs", { confirm: true })).code, "desk", "bob-pin");
  const other = hub.tables.notice.first("WHERE type='device' AND state='open'");
  const input = { args: { id: "N" + other.id, answer: next.code === "000000" ? "111111" : "000000" } };
  for (let i = 0; i < 3; i++) await assert.rejects(hub.do("settle", input, { ...local, proof: "device" }), /code did not match/);
  assert.equal(hub.tables.device.get(next.id).state, "cut");
  assert.notEqual(hub.tables.notice.get(other.id).state, "open");
});

test("S41 grant use is coalesced, expires idle devices and sends one monthly review for stale grants", async t => {
  const h = setup(t), day = 86400000;
  let now = Date.UTC(2026, 0, 10);
  h.now = () => now;
  const timers = new Map();
  const at = h.at.bind(h);
  h.at = (key, when, run) => key.startsWith("member ") ? timers.set(key, run) : at(key, when, run);
  await member.start(h);
  const a = join(h, (await invite(h, "ana", "docs")).code, "desk", "pin1");
  const b = join(h, (await invite(h, "bob", "docs")).code, "desk", "pin2");
  h.tables.granted.add({ person: "lead", zone: "lab", level: 4, by: "user", at: now });
  const grant = () => h.tables.granted.first("WHERE person='ana' AND zone='docs'");
  const actor = who("ana", a.id);
  assert.equal(h.setting("deviceRest"), 90);
  now += 80 * day;
  h.read("tasks", { zone: "docs.api" }, { ...local, as: "ana" });
  assert.equal(timers.has("member activity"), false);
  h.read("tasks", { zone: "docs.api" }, actor);
  assert.equal(grant().seen, null);
  await timers.get("member activity")();
  const first = grant().seen;
  assert.equal(Number(first), now);
  now += 500;
  h.read("tasks", { zone: "docs" }, actor);
  assert.equal(grant().seen, first);
  now += 11 * day;
  for (let i = 0; i < 2; i++) await timers.get("member review")();
  assert.equal(h.tables.device.get(a.id).state, "open");
  assert.equal(h.tables.device.get(b.id).state, "cut");
  assert.equal(h.tables.granted.count("person='bob'"), 1);
  const notices = h.tables.notice.all("WHERE cause LIKE 'unused-grants:%'");
  assert.equal(notices.length, 1);
  assert.match(notices[0].title, /bob/);
  assert.doesNotMatch(notices[0].title, /ana/);
  await call(h, "grant", { person: "ana", right: "lead", zone: ["docs"] });
  assert.equal(grant().seen, null);
});

test("M2.1 an invitation needs an entrance before it can consume a name or issue a code", async t => {
  const h = setup(t);
  delete h.live.public;
  await assert.rejects(invite(h, "ana", "docs"), { status: 409, message: /swarm public on/ });
  assert.equal(h.tables.invite.count(), 0);
});

test("M2.1 a zone administrator can turn away a device they invited but cannot cut an admitted member", async t => {
  const h = setup(t);
  const admin = join(h, (await invite(h, "ops", "docs", { right: "admin" })).code, "desk", "ops");
  const actor = who("ops", admin.id);
  const pending = join(h, (await invite(h, "bea", "docs", { confirm: true }, actor)).code, "desk", "bea");
  await call(h, "cut", { who: pending.id }, actor);
  assert.equal(h.tables.device.get(pending.id).state, "cut");
  const active = join(h, (await invite(h, "cal", "docs", {}, actor)).code, "desk", "cal");
  await assert.rejects(call(h, "cut", { who: active.id }, actor), { status: 404 });
  assert.equal(h.tables.device.get(active.id).state, "open");
});

test("M2 one-use invitations never grant on replay or re-expose their secret", async t => {
  const h = setup(t), { code } = await invite(h, "ana", "docs", {}, local, "invite-one");
  assert.ok(code.length >= 22);
  const issued = h.store.value("SELECT body FROM answer WHERE key='invite-one'");
  assert.ok(!issued.includes(code));
  assert.ok(!JSON.stringify(h.tables.invite.all()).includes(code));
  await assert.rejects(invite(h, "ana", "docs", {}, local, "invite-one"), /already issued/);
  const device = join(h, code, "desk", "pin-1");
  assert.equal(device.state, "open");
  assert.equal(may(h, who("ana", device.id), "work", "docs.api"), true);
  const invalid = /this invitation does not work any more/;
  assert.throws(() => join(h, code, "desk", "pin-1"), invalid);
  assert.throws(() => member.joinDevice(h, { code: "unknown", device: "desk", pin: "pin-2" }), invalid);
  await assert.rejects(invite(h, "ana", "docs"), /unavailable/);
  await assert.rejects(invite(h, "docs", "docs"), /unavailable/);
  const self = who("ana", device.id);
  await assert.rejects(invite(h, "ana", "docs", {}, self));
  const more = await invite(h, "ana", null, {}, self);
  const phone = join(h, more.code, "phone", "pin-2");
  assert.equal(phone.state, "open");
  assert.equal(h.tables.granted.count("person='ana'"), 1);
});

test("M2 confirmation defers grants, checks the issuer again, and three failures terminate the device", async t => {
  const h = setup(t);
  const pending = join(h, (await invite(h, "bea", "lab")).code, "desk", "pin-1");
  assert.equal(pending.state, "waits");
  assert.match(pending.code, /^\d{6}$/);
  assert.equal(h.tables.person.get("bea"), undefined);
  assert.equal(h.tables.granted.count("person='bea'"), 0);
  const wrong = pending.code === "000000" ? "111111" : "000000";
  for (let i = 1; i <= 3; i++) {
    const answer = await call(h, "allow", { who: pending.id, code: wrong });
    assert.equal(answer.allowed, false);
    assert.equal(h.tables.device.get(pending.id).failures, i);
  }
  assert.equal(h.tables.device.get(pending.id).state, "cut");
  assert.equal(h.tables.device.get(pending.id).code, null);
  const next = join(h, (await invite(h, "bea", "lab")).code, "other", "pin-2");
  assert.equal((await call(h, "allow", { who: next.id, code: next.code })).allowed, true);
  assert.equal(may(h, who("bea", next.id), "work", "lab.api"), true);
  assert.equal(h.tables.device.get(next.id).code, null);
  assert.ok(!JSON.stringify(h.events.all()).includes(next.code));
});

test("M2 grant changes and cuts are immediate, isolated, and re-admission never restores old grants", async t => {
  const h = setup(t), device = join(h, (await invite(h, "ana", "docs", { right: "admin" })).code, "desk", "pin-1");
  const actor = who("ana", device.id), w = through(h, actor);
  const waiting = await invite(h, "bea", "docs", {}, actor);
  await call(h, "grant", { person: "ana", right: "see", zone: ["docs"] });
  assert.throws(() => join(h, waiting.code, "pc", "pin-2"), /this invitation does not work/);
  assert.equal(may(h, actor, "admin", "docs"), false);
  await call(h, "grant", { person: "ana", right: "work", zone: ["lab"] });
  assert.equal(w.tables.zone.count(), 4);
  const pending = await invite(h, "ana", null, {}, actor);
  await call(h, "cut", { who: "ana" });
  assert.throws(() => w.tables.zone.count(), { status: 403 });
  assert.throws(() => join(h, pending.code, "extra", "pin-3"), /this invitation does not work/);
  assert.equal(h.tables.granted.count("person='ana'"), 0);
  const fresh = join(h, (await invite(h, "ana", "docs", { right: "see" })).code, "again", "pin-4");
  assert.equal(may(h, who("ana", fresh.id), "see", "lab"), false);
  assert.equal(h.tables.device.get(device.id).state, "cut");
});

test("M2 a zone administrator can confirm a new device, but cannot reactivate a cut person alone", async t => {
  const h = setup(t);
  const a = join(h, (await invite(h, "ana", "docs", { right: "admin" })).code, "desk", "pin-a");
  const admin = who("ana", a.id);
  const fresh = join(h, (await invite(h, "bea", "docs", { confirm: true }, admin)).code, "desk", "pin-b");
  const confirm = (device, caller) => call(h, "allow", { who: device.id, code: device.code }, caller);
  assert.equal((await confirm(fresh, admin)).allowed, true);
  await call(h, "cut", { who: "bea" });
  const next = join(h, (await invite(h, "bea", "docs", { confirm: true })).code, "phone", "pin-c");
  await assert.rejects(confirm(next, admin), { status: 403 });
  assert.equal(h.tables.person.get("bea").state, "cut");
  assert.equal((await confirm(next, local)).allowed, true);
});

test("M2 a pending self-enrollment is invisible to unrelated members", async t => {
  const h = setup(t);
  const a = join(h, (await invite(h, "ana", "docs")).code, "desk", "pin-a");
  const b = join(h, (await invite(h, "bea", "docs")).code, "desk", "pin-b");
  const self = await invite(h, "ana", null, { confirm: true }, who("ana", a.id));
  const waiting = join(h, self.code, "phone", "pin-c");
  const answer = () => call(h, "allow", { who: "ana", code: waiting.code }, who("bea", b.id))
    .then(() => assert.fail("not an issuer"), e => [e.status, e.message]);
  const before = await answer();
  await call(h, "cut", { who: waiting.id });
  assert.deepEqual(await answer(), before);
});

test("M2 a roster projects visible grants and devices without credentials or private enrollment details", async t => {
  const h = setup(t), deadline = h.now() + 2 * 86400000;
  const first = await invite(h, "ana", "docs", { right: "admin" });
  assert.equal(first.until, deadline);
  const a = join(h, first.code, "desk", "pin-a");
  const admin = who("ana", a.id);
  h.tables.device.set(a.id, { system: "synthetic", seen: "1000" });
  const bea = join(h, (await invite(h, "bea", "docs")).code, "desk", "pin-b");
  const pending = join(h, (await invite(h, "cal", "docs", { confirm: true })).code, "desk", "pin-c");
  const reader = who("bea", bea.id);
  const roster = caller => h.read("people", {}, caller).rows;
  const own = roster(admin).find(row => row.id === "ana");
  assert.equal(own.deviceCount, 1);
  assert.deepEqual(own.grants, [{ zone: "docs", right: "admin", until: null }]);
  assert.deepEqual(roster(reader).find(row => row.id === "ana").grants, [{ zone: "docs", right: "admin", until: null }]);
  assert.equal(roster(reader).find(row => row.id === "ana").deviceCount, null);
  assert.equal(h.read("person", { id: "ana" }, reader).devices, null);
  const [device] = h.read("person", { id: "ana" }, admin).devices;
  assert.equal(device.system, "synthetic");
  assert.equal(device.seen, "1000");
  assert.equal("pin" in device || "code" in device, false);
  const waiting = h.read("invites", {}, admin).rows;
  assert.deepEqual(waiting.map(row => row.device), [pending.id]);
  assert.equal(JSON.stringify(waiting).includes(pending.code), false);
  await call(h, "grant", { person: "guest", right: "see", zone: ["docs"] });
  assert.equal(roster(admin).some(row => row.id === "guest"), false);
  h.live.public = { guests: true };
  assert.equal(roster(admin).find(row => row.id === "guest").grants[0].zone, "docs");
  assert.equal(h.read("person", { id: "guest" }, admin).grants[0].right, "see");
});

test("M2 withdraw an unspent invitation and reuse the name without reviving a lost code", async t => {
  const h = setup(t);
  const ana = join(h, (await invite(h, "ana", "docs", { right: "admin" })).code, "desk", "pin-a");
  const admin = who("ana", ana.id);
  const lost = await invite(h, "bea", "docs", {}, admin);
  await call(h, "cut", { who: "bea" }, admin);
  assert.equal(h.tables.person.get("bea"), undefined);
  const next = await invite(h, "bea", "docs", {}, admin);
  assert.throws(() => join(h, lost.code, "desk", "pin-b"), { status: 403 });
  assert.equal(join(h, next.code, "desk", "pin-b").state, "open");
});

test("M2 a retry with no explicit deadline keeps its original issuance identity", async t => {
  const h = setup(t);
  const issue = () => h.do("member.invite", { key: "same",
    args: argumentsOf(h.verbs.get("member.invite"), { words: ["ana"], options: { zone: "docs" } }, h.now()) }, local);
  await issue();
  h.now = () => 2000;
  await assert.rejects(issue(), /already issued/);
});

test("M2 the owner can inspect and cut their own phone through the reserved user row", async t => {
  const h = setup(t);
  h.tables.device.add({ id: "user.phone", kind: "page", person: "user", state: "open", pin: "synthetic", at: 1, until: h.now() + 5000 });
  assert.equal(h.read("people", {}, local).rows.find(row => row.id === "user")?.deviceCount, 1);
  const [phone] = h.read("person", { id: "user" }, local).devices;
  await call(h, "cut", { who: phone.id });
  assert.equal(h.tables.device.get(phone.id).state, "cut");
  await assert.rejects(call(h, "cut", { who: "user" }));
});

test("M2 only the issuer can revoke the owner's unspent self-enrollment", async t => {
  const h = setup(t), first = join(h, (await invite(h, "ana", "docs", { right: "see" })).code, "desk", "pin-a");
  const pending = await invite(h, "user");
  await assert.rejects(call(h, "cut", { who: "user" }, who("ana", first.id)), { status: 403 });
  assert.equal(h.tables.invite.get(pending.id).revoked, null);
  await call(h, "cut", { who: "user" });
  assert.equal(h.tables.invite.get(pending.id).revoked, h.now());
});

test("S40 inherited access explains its grant and audit history never names a hidden zone", async t => {
  const h = setup(t);
  const admin = join(h, (await invite(h, "ops", null, { all: true, right: "admin" })).code, "desk", "pin-a");
  const viewer = who("ops", admin.id);
  join(h, (await invite(h, "ana", "docs", { right: "work" })).code, "desk", "pin-b");
  await call(h, "grant", { person: "ana", zone: ["docs.api"], right: "see" });
  const result = await call(h, "deny", { person: "ana", zone: ["docs.api"] });
  assert.equal(result.rows[0].via, "docs");
  h.tables.task.add({ id: "doc", number: 7, state: "ready", kind: "build", zone: "docs.api", title: "Overview", created: 1, changed: 1 });
  for (const what of ["docs.api", "T7"]) {
    const row = h.read("who", { what }, viewer).rows.find(r => r.person === "ana");
    assert.equal(row.right, "work");
    assert.equal(row.via, "docs");
    assert.equal(row.by, "user");
    assert.equal(row.at, 1000);
  }
  await call(h, "grant", { person: "ana", zone: ["lab"], right: "lead" });
  const records = h.read("access", {}, viewer).rows;
  assert.equal(JSON.stringify(records).includes("lab"), false);
  assert.equal(records.filter(r => r.kind === "member.changed" && r.zone === "docs.api").length, 2);
  assert.equal(h.read("access", { zone: "lab" }, local).rows.length, 1);
  assert.throws(() => h.read("who", { what: "lab" }, viewer), { status: 404 });
});

test("S40 a visible access request raises one administrator notice, without granting a right", async t => {
  const h = setup(t);
  const a = join(h, (await invite(h, "ana", "docs", { right: "see" })).code, "desk", "pin-a");
  const actor = who("ana", a.id);
  const ask = () => call(h, "request", { zone: "docs", right: "work" }, actor);
  const request = await ask();
  const notice = h.tables.notice.get(request.notice);
  assert.equal(notice.zone, "docs");
  assert.ok(notice.to.includes("user"));
  assert.equal((await ask()).notice, request.notice);
  assert.equal(may(h, actor, "work", "docs"), false);
  await assert.rejects(call(h, "request", { zone: "lab", right: "work" }, actor), { status: 404 });
});

test("M1.3 the special lead grant discloses only a name and state, never a hidden zone or task row", async t => {
  const h = setup(t);
  h.tables.session.add({ name: "chief", role: "lead", state: "working", since: 1 });
  h.tables.post.add({ session: "chief", zone: "", role: "lead", chiefRole: "lead", state: "held", since: 1 });
  const w = through(h, { name: "chief", person: "user", trust: "own", role: "lead" });
  await call(h, "grant", { person: "lead", zone: ["lab"], right: "lead", ends: 1005 });
  assert.deepEqual(w.leadZones(), [{ id: "lab", state: "open" }]);
  const visible = () => w.read("zones").filter(z => z.id.startsWith("lab"));
  assert.deepEqual(visible(), [{ id: "lab", state: "open" }]);
  assert.throws(() => w.read("zones", { id: "lab" }), { status: 404 });
  assert.equal(w.tables.zone.get("lab"), undefined);
  assert.equal(w.tables.zone.get("lab.api"), undefined);
  h.now = () => 1005;
  assert.deepEqual(w.leadZones(), []);
  assert.deepEqual(visible(), []);
});

test("S40 an agent cannot request more access under its human's name", async t => {
  const h = setup(t);
  join(h, (await invite(h, "ana", "docs", { right: "see" })).code, "desk", "pin-a");
  const bot = { name: "ana-bot", person: "ana", role: "build", zone: "docs", trust: "member" };
  h.tables.session.add({ ...bot, state: "idle", since: 1 });
  h.tables.post.add({ session: bot.name, zone: bot.zone, role: bot.role, state: "held", since: 1 });
  await assert.rejects(call(h, "request", { right: "admin", zone: bot.zone }, bot), { status: 403 });
  assert.equal(h.tables.notice.count(), 0);
});

test("S42 handover is a preview first; only eligible work moves, and a retry touches only unfinished parts", async t => {
  const h = setup(t);
  for (const name of ["ana", "bea", "ops"])
    join(h, (await invite(h, name, "docs", { right: name === "ops" ? "admin" : "work" })).code, "desk", name);
  await call(h, "grant", { person: "ana", right: "work", zone: ["lab"] });
  h.tables.session.add({ name: "helper", person: "ana", zone: "docs", role: "build", state: "idle", since: 1 });
  for (const [number, zone, spec] of [[1, "docs"], [2, "lab"], [3, "docs", { private: true }]])
    h.tables.task.add({ id: "w" + number, number, zone, person: "ana", by: "ana", kind: "build", state: "ready",
      spec, title: "not for a transfer summary", created: 1, changed: 1 });
  h.tables.message.add({ id: 1, zone: "docs", at: 1, sender: "ana", kind: "note", text: "not for a transfer summary",
    state: "planned", plan: { when: 9000 }, wake: 9000, to: ["@user"] });
  h.tables.notice.add({ id: 1, type: "news", form: "read", state: "open", hub: "here", zone: "docs", to: ["ana"],
    person: "ana", by: "hub", cause: "reminder", title: "open", why: "ready", body: {}, at: 1, changed: 1 });
  h.tables.share.add({ resource: "desk", whom: "docs", most: { cores: 1 }, by: "ana", at: 1 });
  h.store.run("INSERT INTO follow VALUES('ana','docs:/shared/',0,1)");
  const hand = (args, actor) => call(h, "hand", { person: "ana", ...args }, actor);
  const preview = await hand({});
  assert.equal(h.tables.task.get("w1").person, "ana");
  assert.equal(h.tables.message.get(1).state, "planned");
  assert.doesNotMatch(JSON.stringify(preview), /not for a transfer summary/);
  for (const kind of ["task", "notice", "message", "agent", "granted", "share", "follow"])
    assert.ok(preview.rows.some(r => r.kind === kind), kind);
  const limited = await hand({}, who("ops", "ops.desk"));
  assert.doesNotMatch(JSON.stringify(limited), /lab|w2/);
  const first = await hand({ to: "bea" });
  assert.ok(first.completed.some(row => row.ref === "task/w1"));
  assert.ok(first.pending.some(row => row.ref === "task/w2"));
  assert.ok(first.nontransferable.some(row => row.ref === "task/w3"));
  assert.equal(h.tables.task.get("w1").person, "bea");
  assert.equal(h.tables.task.get("w1").by, "ana");
  assert.equal(h.tables.task.get("w2").person, "ana");
  assert.equal(h.tables.task.get("w3").person, "ana");
  assert.equal(h.tables.message.get(1).state, "dropped");
  assert.equal(h.tables.notice.get(1).person, "bea");
  assert.equal(h.tables.session.get("helper").person, "ana");
  assert.equal(h.tables.share.get(1).by, "ana");
  assert.equal(h.store.value("SELECT reader FROM follow"), "ana");
  await call(h, "cut", { who: "ana" });
  await call(h, "grant", { person: "bea", right: "work", zone: ["lab"] });
  const retried = await hand({ to: "bea" });
  assert.deepEqual(retried.completed.map(row => row.ref), ["task/w2"]);
  assert.equal(h.tables.task.get("w2").person, "bea");
  assert.deepEqual((await hand({ to: "bea" })).completed, []);
});

test("S42 private flags, personal shares and a cut person with outstanding local work remain distinguishable", async t => {
  const h = setup(t);
  for (const name of ["ana", "bea", "ops"]) join(h, (await invite(h, name, "docs", { right: name === "ops" ? "admin" : "work" })).code, "desk", name);
  const all = join(h, (await invite(h, "global", null, { all: true, right: "admin" })).code, "desk", "global");
  for (const [number, id] of [[1, "personal"], [2, "shared"]])
    h.tables.task.add({ id, number, person: "ana", zone: "docs", kind: "build", state: "ready", private: number === 1, created: 1, changed: 1 });
  h.tables.share.add({ resource: "desk", whom: "bea", most: {}, by: "ana", at: 1 });
  const preview = await call(h, "hand", { person: "ana" }, who("global", all.id));
  assert.ok(preview.rows.some(r => r.kind === "share"));
  await call(h, "cut", { who: "ana" });
  const result = await call(h, "hand", { person: "ana", to: "bea", zone: "docs" }, who("ops", "ops.desk"));
  assert.deepEqual(result.completed.map(row => row.ref), ["task/shared"]);
  assert.ok(result.nontransferable.some(r => r.ref === "task/personal"));
  assert.equal(h.tables.task.get("personal").person, "ana");
});

test("S42 zone administration reaches a cut sender's scheduled message without an open task", async t => {
  const h = setup(t);
  for (const name of ["ana", "bea", "ops"]) join(h, (await invite(h, name, "docs", { right: name === "ops" ? "admin" : "work" })).code, "desk", name);
  h.tables.message.add({ id: 12, zone: "docs", at: 1, sender: "ana", kind: "note", state: "planned", plan: {}, to: ["@user"] });
  await call(h, "cut", { who: "ana" });
  const result = await call(h, "hand", { person: "ana", to: "bea", zone: "docs" }, who("ops", "ops.desk"));
  assert.equal(result.completed[0].ref, "message/12");
  assert.equal(h.tables.message.get(12).state, "dropped");
});

test("S3-05 & S3-09(2) colleagues see owner without owner devices, leads can run member who without grant provenance, address list prints @handles, invites prints full fields", async t => {
  const h = setup(t);
  h.tables.device.add({ id: "user.phone", kind: "page", person: "user", state: "open", pin: "owner-pin", at: 1, until: h.now() + 5000 });
  const a = join(h, (await invite(h, "ana", "docs", { right: "lead" })).code, "desk", "pin-a");
  const leadActor = who("ana", a.id);
  const b = join(h, (await invite(h, "bea", "docs", { right: "work" })).code, "desk", "pin-b");
  const workActor = who("bea", b.id);

  // Colleagues see owner with role "owner" and zero devices/grants; guest sees nobody
  const list = h.read("people", {}, workActor).rows;
  const userRow = list.find(r => r.id === "user");
  assert.equal(userRow?.role, "owner");
  assert.equal(userRow.deviceCount, 0);
  assert.deepEqual(userRow.grants, []);
  const shownOwner = h.read("person", { id: "user" }, workActor);
  assert.equal(shownOwner.role, "owner");
  assert.deepEqual(shownOwner.devices, []);
  assert.deepEqual(shownOwner.grants, []);
  h.live.public = { ...h.live.public, guests: true };
  await call(h, "grant", { person: "guest", right: "see", zone: ["docs"] });
  const guestView = h.read("people", {}, { person: "guest", name: "guest", trust: "outside", role: "guest" }).rows;
  assert.equal(guestView.some(r => r.id === "user"), false);

  // Lead can run member.who (names + levels, no via/by/at/until); admin gets full provenance
  const asLead = h.read("who", { what: "docs" }, leadActor).rows;
  assert.equal(asLead.find(r => r.person === "user")?.right, "owner");
  const anaAsLead = asLead.find(r => r.person === "ana");
  assert.equal(anaAsLead?.right, "lead");
  assert.equal("via" in anaAsLead || "by" in anaAsLead || "at" in anaAsLead, false);
  const asAdmin = h.read("who", { what: "docs" }, local).rows;
  assert.equal(asAdmin.find(r => r.person === "ana")?.by, "user");

  // address.list row formatter includes @handle
  const addrRead = h.reads.get("addresses");
  const addrRows = h.read("addresses", {}, workActor);
  assert.ok(addrRows.some(r => r.address === "@docs"));
  assert.ok(addrRows.some(r => r.address === "@docs/*"));
  const formatted = addrRows.map(r => addrRead.row(r).join("  "));
  assert.ok(formatted.some(line => line.startsWith("@docs  ")));
  assert.ok(formatted.some(line => line.startsWith("@docs/*  ")));

  // member.invites row formatter includes zone, right, confirm, expiry
  await invite(h, "cal", "docs", { right: "say", confirm: true });
  const invRead = h.reads.get("invites");
  const invRows = h.read("invites", {}, local).rows;
  const calRow = invRead.row(invRows.find(r => r.person === "cal")).join("  ");
  assert.match(calRow, /cal.*docs.*say.*confirm/);
});

test("S3-09(5) member.request raises actionable allow notice, replaces prior zone request, re-checks at settle, and grants on allow or leaves unchanged on refuse", async t => {
  const h = setup(t);
  const a = join(h, (await invite(h, "ana", "docs", { right: "see" })).code, "desk", "pin-a");
  const actor = who("ana", a.id);
  const adminWeb = { name: "user", person: "user", role: "user", trust: "own", proof: "device" };

  // 1. Raises actionable allow notice (not read-only news) with choices allow/refuse
  const r1 = await call(h, "request", { zone: "docs", right: "work" }, actor);
  const n1 = h.tables.notice.get(r1.notice);
  assert.equal(n1.type, "access");
  assert.equal(n1.form, "allow");
  assert.equal(n1.data.right, "work");
  assert.equal(may(h, actor, "work", "docs"), false);

  // 2. Second request by same person for same zone replaces the first in place
  const r2 = await call(h, "request", { zone: "docs", right: "lead" }, actor);
  assert.equal(r2.notice, r1.notice);
  const n2 = h.tables.notice.get(r2.notice);
  assert.equal(n2.data.right, "lead");
  assert.equal(n2.rev, 2);

  // 3. Refusing settles without granting
  const refused = await h.do("settle", { args: { id: "N" + r2.notice, answer: "refuse", rev: n2.rev } }, adminWeb);
  assert.equal(refused.state, "settled");
  assert.equal(may(h, actor, "lead", "docs"), false);

  // 4. Allowing grants the requested right via setGrant
  const r3 = await call(h, "request", { zone: "docs", right: "work" }, actor);
  const n3 = h.tables.notice.get(r3.notice);
  const allowed = await h.do("settle", { args: { id: "N" + r3.notice, answer: "allow", rev: n3.rev } }, adminWeb);
  assert.equal(allowed.state, "settled");
  assert.equal(may(h, actor, "work", "docs"), true);

  // 5. Re-checks at settlement: if grant changed externally meanwhile, allow expires notice without granting
  const r4 = await call(h, "request", { zone: "docs", right: "lead" }, actor);
  const n4 = h.tables.notice.get(r4.notice);
  await call(h, "grant", { person: "ana", zone: ["docs"], right: "say" });
  const stale = await h.do("settle", { args: { id: "N" + r4.notice, answer: "allow", rev: n4.rev } }, adminWeb);
  assert.equal(stale.state, "gone");
  assert.equal(may(h, actor, "lead", "docs"), false);

  // 6. Zone admin who gets downgraded below admin cannot settle allow
  const ops = join(h, (await invite(h, "ops", "docs", { right: "admin" })).code, "desk", "pin-ops");
  const r5 = await call(h, "request", { zone: "docs", right: "lead" }, actor);
  const n5 = h.tables.notice.get(r5.notice);
  await call(h, "grant", { person: "ops", zone: ["docs"], right: "lead" });
  await assert.rejects(
    h.do("settle", { args: { id: "N" + r5.notice, answer: "allow", rev: n5.rev } }, who("ops", ops.id)),
    err => err.code === "right"
  );
});

test("M2 member activity flush catches transient away errors and retries without faulting", async t => {
  const { used } = await import("../modules/member/audience.mjs");
  const h = setup(t);
  h.tables.person.add({ id: "alice", title: "Alice", state: "open", at: h.now(), salt: "aa".repeat(16) });
  h.tables.granted.add({ person: "alice", zone: "docs", level: 2, by: "user", at: h.now() });
  h.tables.device.add({ id: "alice.d", person: "alice", kind: "node", pin: "p", state: "open", at: h.now() });
  h.ledger = { id: "b" };
  h.live.helm = { lead: () => "a" };
  h.peer = { async request() { throw Object.assign(Error("the member line is offline"), { code: "away", status: 503 }); } };
  let scheduled, retryAt;
  h.at = (key, at, fn) => { if (key === "member activity" && fn) { scheduled = fn; retryAt = at; } };
  used(h, { caller: { person: "alice", end: "alice.d" }, sources: new Map([["docs", "docs"]]) }, "docs");
  await assert.doesNotReject(() => scheduled());
  assert.equal(retryAt, h.now() + 60000);
  assert.equal(h.events.count("kind='hub.fault'"), 0);
});

test("S6-02 access-request answers reach only the requester under For you, hide from owner/others/agents/guests, reject same/lower right, and skip duplicate log", async t => {
  const h = setup(t);
  await h.do("set", { args: { name: "userLanguage", value: "en" } }, local);
  const maraDev = join(h, (await invite(h, "mara", "docs", { right: "see" })).code, "desk", "pin-mara");
  const claireDev = join(h, (await invite(h, "claire", "docs", { right: "work" })).code, "desk", "pin-claire");
  const noraDev = join(h, (await invite(h, "nora", "docs", { right: "lead" })).code, "desk", "pin-nora");
  const opsDev = join(h, (await invite(h, "ops", "docs", { right: "admin" })).code, "desk", "pin-ops");
  const mara = who("mara", maraDev.id);
  const claire = who("claire", claireDev.id);
  const nora = who("nora", noraDev.id);
  const ops = who("ops", opsDev.id);
  const guest = { name: "guest", person: "guest", trust: "outside" };
  const adminWeb = { name: "user", person: "user", role: "user", trust: "own", proof: "device" };
  await call(h, "grant", { person: "guest", zone: ["docs"], right: "see" });

  // Mara's agent session (must never see Mara's private access-reply notice)
  const maraBot = { name: "mara-bot", person: "mara", role: "build", zone: "docs", trust: "member" };
  h.tables.session.add({ ...maraBot, state: "idle", since: 1 });
  h.tables.post.add({ session: maraBot.name, zone: "docs", role: "build", state: "held", since: 1 });

  // 1. Same/lower right is refused with 409 (not silent exit 0)
  await assert.rejects(call(h, "request", { zone: "docs", right: "see" }, mara), err => err.status === 409 && /already hold see/i.test(err.message));

  // 2. Duplicate identical request does not bump rev or emit extra notice events
  const r1 = await call(h, "request", { zone: "docs", right: "work" }, mara);
  const eventsAfterFirst = h.store.value("SELECT count(*) FROM event WHERE ref=?", "notice/" + r1.notice);
  const r1Again = await call(h, "request", { zone: "docs", right: "work" }, mara);
  assert.equal(r1Again.notice, r1.notice);
  assert.equal(r1Again.alreadyOpen, true);
  assert.equal(h.tables.notice.get(r1.notice).rev, 1);
  assert.equal(h.store.value("SELECT count(*) FROM event WHERE ref=?", "notice/" + r1.notice), eventsAfterFirst);

  // 3. Refusal delivers a private access-reply notice to Mara, with zero @lead messages and zero guest leaks
  const msgCountBefore = h.tables.message.count();
  await h.do("settle", { args: { id: "N" + r1.notice, answer: "refuse Wait until next week.", rev: 1 } }, adminWeb);
  assert.equal(h.tables.message.count(), msgCountBefore, "settling an access request must not post a zone message");

  const maraNotices = h.read("notices", { state: "open" }, mara);
  assert.equal(maraNotices.rows.length, 1);
  const reply = maraNotices.rows[0];
  assert.equal(reply.type, "access-reply");
  assert.equal(reply.form, "read");
  assert.equal(reply.data.place, "docs");
  assert.equal(reply.data.decision, "refuse");
  assert.match(reply.title, /work in docs was refused/);
  assert.match(reply.why, /Wait until next week/);

  // Zone-filtered notice list for Mara still surfaces her access-reply for docs
  assert.equal(h.read("notices", { state: "open", zone: "docs" }, mara).rows.some(n => n.id === reply.id), true);

  // Strict privacy: owner, View-as-mara, other admin/lead/work members, Mara's agent, and guest see ZERO trace
  for (const [label, viewer] of [
    ["owner", local],
    ["owner --as mara", { ...local, as: "mara" }],
    ["other admin ops", ops],
    ["zone lead nora", nora],
    ["other work claire", claire],
    ["mara agent", maraBot],
    ["guest", guest]
  ]) {
    assert.equal(h.read("notices", { state: "open" }, viewer).rows.some(n => n.id === reply.id), false, label + " must not list access-reply");
    assert.throws(() => h.read("notice", { id: "N" + reply.id }, viewer), err => err.status === 404 || err.status === 403, label + " must not show access-reply");
    const logRows = h.read("log", {}, viewer);
    assert.equal(Array.isArray(logRows), true);
    assert.equal(logRows.some(e => e.ref === "notice/" + reply.id), false, label + " must not see access-reply event in log");
  }
  // Guests and non-admin members also never see the access request events in /api/log
  for (const viewer of [guest, claire, nora]) {
    const logRows = h.read("log", {}, viewer);
    assert.equal(logRows.some(e => e.ref === "notice/" + r1.notice), false);
  }
  // Owner and zone admin DO see the access request event in /api/log
  assert.equal(h.read("log", {}, local).some(e => e.ref === "notice/" + r1.notice), true);
  assert.equal(h.read("log", {}, ops).some(e => e.ref === "notice/" + r1.notice), true);
  // Mara herself sees her access-reply event in log and can settle ("Got it") even with see-only right
  assert.equal(h.read("log", {}, mara).some(e => e.ref === "notice/" + reply.id), true);
  assert.ok(h.read("notice", { id: "N" + reply.id }, mara));
  const seen = await h.do("settle", { args: { id: "N" + reply.id, answer: "seen", rev: 1 } }, mara);
  assert.equal(seen.state, "settled");

  // 4. Granting also sends an access-reply notice to Mara and upgrades her right
  const r2 = await call(h, "request", { zone: "docs", right: "work" }, mara);
  await h.do("settle", { args: { id: "N" + r2.notice, answer: "allow", rev: 1 } }, adminWeb);
  assert.equal(may(h, mara, "work", "docs"), true);
  const grantedReply = h.read("notices", { state: "open" }, mara).rows.find(n => n.type === "access-reply");
  assert.ok(grantedReply);
  assert.equal(grantedReply.data.decision, "allow");
  assert.match(grantedReply.title, /work in docs was granted/);
  // Now requesting see or work (same/lower than held work) is rejected with 409 (EN and ZH)
  await assert.rejects(call(h, "request", { zone: "docs", right: "work" }, mara), err => err.status === 409 && /already hold work/i.test(err.message));
  await assert.rejects(call(h, "request", { zone: "docs", right: "see" }, { ...mara, lang: "zh" }), err => err.status === 409 && /已经拥有 work 权限/.test(err.message));

  // 5. Chinese hub language renders localized access and access-reply notices with place in data
  await h.do("set", { args: { name: "userLanguage", value: "zh" } }, local);
  const r3 = await call(h, "request", { zone: "docs", right: "lead" }, { ...mara, lang: "zh" });
  const n3 = h.read("notice", { id: "N" + r3.notice }, local);
  assert.match(n3.title, /mara申请docs的lead权限/);
  assert.equal(n3.data.place, "docs");
  assert.equal(n3.fixed.act, "权限申请");
  await h.do("settle", { args: { id: "N" + r3.notice, answer: "refuse", rev: 1 } }, adminWeb);
  const zhReply = h.read("notices", { state: "open" }, mara).rows.find(n => n.type === "access-reply" && n.data.request === String(r3.notice));
  assert.ok(zhReply);
  assert.match(zhReply.title, /你在docs申请的lead权限未获批准/);
  assert.equal(zhReply.fixed.act, "权限申请答复");

  // #36781: raw SSE channel(h, local) must also exclude other people's private access-reply events, while mara's channel receives hers
  const { channel, stream } = await import("../core/stream.mjs");
  const { EventEmitter } = await import("node:events");
  const ownerCh = channel(h, local, {});
  const ownerStream = ownerCh.page(0, null, e => e).rows;
  assert.equal(ownerStream.some(e => e.data?.type === "access-reply"), false);
  const maraCh = channel(h, mara, {});
  const maraStream = maraCh.page(maraCh.before(0), null, e => e).rows;
  assert.equal(maraStream.some(e => e.data?.type === "access-reply"), true);

  // Live SSE stream with rows:true must neither emit access-reply events nor reset the owner's stream, including when settled via notice.seen
  const sink = () => Object.assign(new EventEmitter(), {
    all: [],
    writeHead() {},
    write(chunk) { this.all.push(chunk); return true; },
    end(chunk) { if (chunk) this.all.push(chunk); this.destroy(); },
    destroy() { this.destroyed = true; this.emit("close"); }
  });
  const r4 = await call(h, "request", { zone: "docs", right: "admin" }, mara);
  const ownerOut = sink(), maraOut = sink();
  const stopOwner = stream(channel(h, local, {}), ownerOut, { send: fn => fn(), line: e => e });
  const stopMara = stream(channel(h, mara, {}), maraOut, { send: fn => fn(), line: e => e });
  t.after(() => { stopOwner(); stopMara(); });
  const ownerBeforeRefuse = ownerOut.all.length;
  await h.do("settle", { args: { id: "N" + r4.notice, answer: "refuse", rev: 1 } }, adminWeb);
  const reply4 = h.read("notices", { state: "open" }, mara).rows.find(n => n.type === "access-reply" && n.data.request === String(r4.notice));
  assert.ok(reply4);
  const ownerAfterRefuse = ownerOut.all.slice(ownerBeforeRefuse).join("");
  assert.equal(ownerOut.destroyed, undefined, "owner live SSE stream must not reset on another member's private access-reply");
  assert.doesNotMatch(ownerAfterRefuse, /event: again|access-reply/);
  assert.equal(ownerAfterRefuse.includes("notice/" + reply4.id), false);
  assert.match(maraOut.all.join(""), /access-reply/);

  const ownerBeforeSeen = ownerOut.all.length;
  await h.do("notice.seen", { args: { ids: ["N" + reply4.id] } }, { ...mara, proof: "device" });
  const ownerAfterSeen = ownerOut.all.slice(ownerBeforeSeen).join("");
  assert.equal(ownerAfterSeen, "", "owner live SSE stream must stay silent when member marks access-reply seen");
  assert.equal(ownerOut.destroyed, undefined);
  assert.equal(channel(h, local, {}).page(0, null, e => e).rows.some(e => e.ref === "notice/" + reply4.id), false);
  // #36795: server.show in a denied colleague's local table must not mask noBoardRights
  const { missingCommand } = await import("../surface/local.mjs");
  assert.throws(() => missingCommand({ functions: [{ name: "server.show", right: "see" }, { name: "member.budget", right: "own" }] }),
    err => err.error === "right" && /You have no right on this board any more/.test(err.say));
});

test("S6-04 cutting a member closes their open access and device notices, and granting/denying closes fulfilled or unseeable access notices", async t => {
  const h = setup(t);
  const maraDev = join(h, (await invite(h, "mara", "docs", { right: "work" })).code, "laptop", "pin-mara");
  const mara = who("mara", maraDev.id);

  // Mara opens an access request AND starts a second --confirm device waiting for admission
  const req = await call(h, "request", { zone: "docs", right: "lead" }, mara);
  const secondInv = await call(h, "invite", { name: "mara", confirm: true }, mara);
  join(h, secondInv.code, "tablet", "pin-mara2");
  assert.equal(h.tables.notice.get(req.notice).state, "open");
  const devNotice = h.tables.notice.first("WHERE type='device' AND source=?", "device/mara.tablet");
  assert.equal(devNotice?.state, "open");

  // Cutting Mara closes BOTH her open access request and her open device confirmation notice
  await call(h, "cut", { who: "mara", why: "The survey is over" });
  assert.equal(h.tables.notice.get(req.notice).state, "gone");
  assert.equal(h.tables.notice.get(devNotice.id).state, "settled");

  // Granting the requested right (or denying zone access) closes an open access notice immediately
  const claireDev = join(h, (await invite(h, "claire", "docs", { right: "see" })).code, "desk", "pin-claire");
  const claire = who("claire", claireDev.id);
  const r2 = await call(h, "request", { zone: "docs", right: "work" }, claire);
  assert.equal(h.tables.notice.get(r2.notice).state, "open");
  await call(h, "grant", { person: "claire", zone: ["docs"], right: "work" });
  assert.equal(h.tables.notice.get(r2.notice).state, "gone");

  const r3 = await call(h, "request", { zone: "docs", right: "lead" }, claire);
  assert.equal(h.tables.notice.get(r3.notice).state, "open");
  await call(h, "deny", { person: "claire", zone: ["docs"] });
  assert.equal(h.tables.notice.get(r3.notice).state, "gone");
});

test("S6-06 help zone open right, member.budget enforcement & boundaries, uppercase device error, and ZH member allow", async t => {
  const { help } = await import("../surface/help.mjs");
  const { declared } = await import("../core/frame.mjs");
  const { MODULES } = await import("../core/modules.mjs");
  const { report, reserve } = await import("../modules/resource.mjs");
  const { daily } = await import("../modules/dispatch/day.mjs");
  const { allot, budgetWait } = await import("../modules/dispatch/purse.mjs");
  const { zhError } = await import("../surface/zh.mjs");
  const { joinServer } = await import("../surface/join.mjs");

  const table = declared(MODULES);
  assert.match(help(table, ["zone", "open"]), /^Right: work$/m);
  assert.match(help(table, ["zone", "open"], { lang: "zh" }), /^权限：协作 \(work\)$/m);
  assert.match(help(table, ["vault", "open"]), /^Right: lead$/m);
  assert.match(help(table, ["member", "budget"]), /daily spending limit/i);
  assert.match(help(table, ["member", "budget"], { lang: "zh" }), /每日消费上限/);

  const h = setup(t);
  await report(h, { cores: 8, cpu: 0, memory: 32, free: 28, disk: 70, totalDisk: 80 });
  const maraDev = join(h, (await invite(h, "mara", "docs", { right: "work" })).code, "laptop", "pin-mara");
  const noraDev = join(h, (await invite(h, "nora", "docs", { right: "say" })).code, "desk", "pin-nora");
  const mara = who("mara", maraDev.id), nora = who("nora", noraDev.id);

  // zone.open enforces work for child zones and lead for root zones (never "see")
  await h.do("zone.open", { args: { id: "docs.sub", title: "Sub" } }, mara);
  assert.equal(h.tables.zone.get("docs.sub")?.state, "open");
  await assert.rejects(h.do("zone.open", { args: { id: "rogue", title: "Rogue" } }, mara),
    err => err.status === 403 && /requires lead on the whole board/i.test(err.say));
  await assert.rejects(h.do("zone.open", { args: { id: "docs.nora", title: "Nora" } }, nora),
    err => err.status === 404 || err.status === 403);

  // member.budget CRUD & EN/ZH words
  assert.deepEqual(await call(h, "budget", {}, mara), { person: "mara", budget: "" });
  const setRes = await call(h, "budget", { amount: "$1" }, mara);
  assert.deepEqual(setRes, { person: "mara", budget: "$1" });
  const fn = h.verbs.get("member.budget");
  assert.match(fn.words(setRes, "en"), /Your personal daily budget is \$1\./);
  assert.match(fn.words(setRes, "zh"), /你的个人每日预算是 \$1。/);
  await assert.rejects(call(h, "budget", { amount: "unlimited" }, mara), { status: 400 });
  await assert.rejects(call(h, "budget", { amount: "$5", off: true }, mara), { status: 400 });

  // Strict privacy & caller boundaries: other colleague, agent, guest, --as
  assert.deepEqual(through(h, nora).tables.person_budget.all(), []);
  assert.equal(through(h, mara).tables.person_budget.all().length, 1);
  const maraAgent = { name: "mara-bot", person: "mara", role: "build", trust: "swarm", zone: "docs" };
  await assert.rejects(call(h, "budget", { amount: "$99" }, maraAgent), { status: 403 });
  await assert.rejects(call(h, "budget", { amount: "$99" }, { person: "guest", name: "guest", trust: "outside" }), { status: 403 });
  await assert.rejects(call(h, "budget", { amount: "$99" }, { ...local, as: "mara" }), { status: 403 });

  // Owner can manage own budget independently (and enforce it in reserve())
  assert.equal((await call(h, "budget", { amount: "$1" }, local)).budget, "$1");
  h.modules.usage.book(h, "user-run", [{ at: h.now(), person: "user", input: 4, write: 0, output: 2, read: 0, cost: 0.8 }]);
  assert.equal(reserve(h, { person: "user", what: "work", expected: { dollars: 0.4 } }).why, "budget exhausted");
  assert.equal((await call(h, "budget", { off: true }, local)).budget, "");
  assert.ok(reserve(h, { person: "user", what: "work", expected: { dollars: 0.4 } }).held);

  // Mara's personal daily budget enforcement (no board cap)
  h.modules.usage.book(h, "mara-run", [{ at: h.now(), person: "mara", input: 4, write: 0, output: 2, read: 0, cost: 0.8 }]);
  assert.equal(allot(daily(h, { person: "mara" }), { dollars: 0.4 }, { person: "mara", what: "work" }), null);
  assert.ok(allot(daily(h, { person: "mara" }), { dollars: 0.1 }, { person: "mara", what: "work" }));

  // Personal budget NEVER bypasses a stricter board dayBudget
  h.setTo("dayBudget", "$1");
  await call(h, "budget", { amount: "$50" }, mara);
  assert.equal(allot(daily(h, { person: "mara" }), { dollars: 0.4 }, { person: "mara", what: "work" }), null);

  // Personal $0 cap produces personal budgetWait pointing to swarm member budget
  h.setTo("dayBudget", "$50");
  await call(h, "budget", { amount: "$0" }, mara);
  const wait = budgetWait(h, { person: "mara" }, daily(h, { person: "mara" }), [{ dollars: 0.2, tokens: 1000, hours: 0.1 }]);
  assert.equal(wait.for, "day");
  assert.equal(wait.zero, true);
  assert.equal(wait.personal, true);
  assert.match(wait.say, /swarm member budget '\$20'/);

  // Clearing with --off restores capacity under board $50 dayBudget
  assert.equal((await call(h, "budget", { off: true }, mara)).budget, "");
  assert.ok(allot(daily(h, { person: "mara" }), { dollars: 0.4 }, { person: "mara", what: "work" }));

  // ZH member.allow messages + preserved English why ("Device confirmation ended.")
  const confirmInv = await invite(h, "iris", "docs", { right: "work", confirm: true });
  const irisDev = join(h, confirmInv.code, "desk", "pin-iris");
  const wrongCode = irisDev.code === "000000" ? "111111" : "000000";
  const w1 = await call(h, "allow", { who: "iris.desk", code: wrongCode }, { ...local, lang: "zh" });
  assert.equal(w1.allowed, false);
  assert.match(w1.say, /确认码错误（还剩 2 次机会）/);
  await call(h, "allow", { who: "iris.desk", code: wrongCode }, { ...local, lang: "zh" });
  const w3 = await call(h, "allow", { who: "iris.desk", code: wrongCode }, { ...local, lang: "zh" });
  assert.match(w3.say, /连续三次错误后该设备已断开/);
  const cutEvt = h.events.all("WHERE kind='member.cut' ORDER BY seq DESC LIMIT 1")[0];
  assert.equal(cutEvt.data.why, "Device confirmation ended.");
  const okInv = await invite(h, "jules", "docs", { right: "work", confirm: true });
  const julesDev = join(h, okInv.code, "desk", "pin-jules");
  const okRes = await call(h, "allow", { who: "jules.desk", code: julesDev.code }, { ...local, lang: "zh" });
  assert.equal(okRes.allowed, true);
  assert.match(okRes.say, /已放行 jules.desk。/);

  // Uppercase device name error is clear in EN and ZH
  await assert.rejects(joinServer("/nonexistent.db", { code: okInv.code, name: "raceA", store: "file" }),
    err => err.status === 400 && /lowercase letter/.test(err.say) && /小写字母/.test(zhError(err)));
});

test("#36861 member.deny --all revokes all named-zone and global grants immediately and respects isolated-zone admin boundaries", async t => {
  const { EventEmitter } = await import("node:events");
  const { closeWindows } = await import("../core/rights.mjs");
  const { channel, stream } = await import("../core/stream.mjs");
  const { openDoor } = await import("../core/door.mjs");
  const { handler } = await import("../core/http.mjs");
  const { mkdtempSync } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  const { root } = await import("./kernel.mjs");

  const h = setup(t);
  t.after(() => closeWindows(h));
  h.tables.zone.add({ id: "core", title: "core", parent: null, isolated: 0, opened: 1 });

  // 1. Reader holds only named-zone grants (core:work, docs:see), plus an open access notice, rights view, SSE stream, and agent door
  const readerDev = join(h, (await invite(h, "reader", "core", { right: "work" })).code, "desk", "pin-reader");
  await call(h, "grant", { person: "reader", zone: ["docs"], right: "see" });
  const reader = who("reader", readerDev.id);
  const reqNotice = await call(h, "request", { zone: "docs", right: "work" }, reader);
  assert.equal(h.tables.notice.get(reqNotice.notice).state, "open");

  // Reader can write a task in core before denial
  const beforeTask = await h.do("task.add", { args: { title: "before deny", zone: "core" } }, reader);
  assert.ok(beforeTask.id);

  // Active rights view, SSE stream, and agent door for reader
  const view = through(h, reader);
  assert.deepEqual(view.tables.zone.all("ORDER BY id").map(z => z.id), ["core", "docs", "docs.api"]);

  const out = Object.assign(new EventEmitter(), {
    chunks: [],
    writeHead() {},
    write(data) { this.chunks.push(data); return true; },
    end(data) { if (data) this.chunks.push(data); this.destroy(); },
    destroy() { this.destroyed = true; this.emit("close"); }
  });
  const sseDone = Promise.withResolvers();
  out.once("close", sseDone.resolve);
  stream(channel(h, reader), out, { send: fn => fn() });

  h.tables.session.add({ name: "reader-bot", person: "reader", zone: "core", role: "build", state: "idle", since: 1 });
  h.tables.post.add({ session: "reader-bot", zone: "core", role: "build", state: "held", since: 1, by: "user" });
  const doorClosed = Promise.withResolvers();
  const doorPath = joinPath(mkdtempSync(joinPath(root, "d-")), "s");
  const closeDoor = await openDoor(h, "reader-bot", doorPath, handler(h), undefined, () => doorClosed.resolve());
  t.after(() => closeDoor());

  // Deny --all revokes EVERY named-zone grant for reader
  const denied = await call(h, "deny", { person: "reader", all: true });
  assert.deepEqual(denied.rows.map(r => r.zone), ["core", "docs"]);
  assert.ok(denied.rows.every(r => r.explicit === "none" && r.right === "none" && !r.inherited));

  // member.show and granted table have zero grants left
  assert.deepEqual(h.read("person", { id: "reader" }, local).grants, []);
  assert.equal(h.tables.granted.count("person='reader'"), 0);
  assert.equal(may(h, reader, "see", "core"), false);
  assert.equal(may(h, reader, "work", "core"), false);
  assert.equal(may(h, reader, "see", "docs"), false);

  // Subsequent write in core is immediately blocked
  await assert.rejects(
    h.do("task.add", { args: { title: "after deny", zone: "core" } }, reader),
    err => err.status === 403 || err.status === 404
  );

  // Rights view, SSE stream, agent door, and open access notice immediately reflect revocation
  assert.deepEqual(view.tables.zone.all(), []);
  await sseDone.promise;
  assert.ok(out.chunks.some(c => /event: again/.test(c)), "SSE stream must terminate with event: again on deny --all");
  await doorClosed.promise;
  assert.equal(h.tables.notice.get(reqNotice.notice).state, "gone");

  // Repeating member.deny --all when no grants remain still returns cleanly
  const repeat = await call(h, "deny", { person: "reader", all: true });
  assert.deepEqual(repeat.rows.map(r => ({ zone: r.zone, right: r.right })), [{ zone: "*", right: "none" }]);

  // 2. Owner member.deny --all revokes *, named, AND isolated grants together
  join(h, (await invite(h, "mixed", "core", { right: "work" })).code, "desk", "pin-mixed");
  await call(h, "grant", { person: "mixed", all: true, right: "see" });
  await call(h, "grant", { person: "mixed", zone: ["lab"], right: "lead" });
  const mixedDenied = await call(h, "deny", { person: "mixed", all: true });
  assert.deepEqual(mixedDenied.rows.map(r => r.zone), ["*", "core", "lab"]);
  assert.equal(h.tables.granted.count("person='mixed'"), 0);

  // 3. Non-owner global admin (admin on *, NOT on isolated lab) revokes non-isolated grants without touching or leaking isolated lab
  const gadminDev = join(h, (await invite(h, "gadmin", null, { all: true, right: "admin" })).code, "desk", "pin-gadmin");
  const gadmin = who("gadmin", gadminDev.id);
  const isoDev = join(h, (await invite(h, "iso", "docs", { right: "work" })).code, "desk", "pin-iso");
  await call(h, "grant", { person: "iso", zone: ["lab"], right: "lead" });
  const gDenied = await call(h, "deny", { person: "iso", all: true }, gadmin);
  assert.deepEqual(gDenied.rows.map(r => r.zone), ["docs"]);
  assert.equal(JSON.stringify(gDenied).includes("lab"), false);
  assert.equal(may(h, who("iso", isoDev.id), "see", "docs"), false);
  assert.equal(may(h, who("iso", isoDev.id), "lead", "lab"), true);
});

test("M4.1 (#36891): member client forwards zone-scoped run and env.try calls while keeping local runs local", async t => {
  const { MemberClient } = await import("../modules/member/client.mjs");
  const h = setup(t);
  h.live.node = { device: "alice.laptop" };
  const client = new MemberClient(h);
  const runFn = h.verbs.get("run");
  const envTryFn = h.verbs.get("env.try");

  // Purely local run without zone/task/remote on stays local
  assert.equal(client.remote(runFn, { command: "echo hi" }), false);
  assert.equal(client.remote(runFn, { command: "echo hi", on: "alice.laptop" }), false);
  assert.equal(client.remote(envTryFn, { id: "env/clean" }), false);
  assert.equal(client.remote(envTryFn, { id: "env/clean", on: "alice.laptop" }), false);

  // Zone-scoped run (with or without --task / --on) and env.try forward to the hub
  assert.equal(client.remote(runFn, { command: "echo ok", zone: "core" }), true);
  assert.equal(client.remote(runFn, { command: "echo ok", zone: "core", on: "alice.laptop", env: "clean" }), true);
  assert.equal(client.remote(runFn, { command: "echo ok", task: "core-1" }), true);
  assert.equal(client.remote(runFn, { command: "echo ok", on: "other.host" }), true);
  assert.equal(client.remote(envTryFn, { id: "env/clean", zone: "core" }), true);
  assert.equal(client.remote(envTryFn, { id: "env/core:custom" }), true);
  assert.equal(client.remote(envTryFn, { id: "env/clean", on: "other.host" }), true);

  // Remote run envelope preserves trial flag and remote() forwards observed manifest back to hooks
  const { envelope, remote: runRemote } = await import("../modules/run/remote.mjs");
  const baseSpec = { run: 1, epoch: [1, 1], person: "alice", zone: "docs", command: ":", env: "clean", read: "exit", needs: { cores: 1, memory: 2, disk: 1, minutes: 5 } };
  assert.equal("trial" in envelope(h, baseSpec), false);
  assert.deepEqual(envelope(h, { ...baseSpec, trial: {} }).trial, {});
  let seenManifest = null;
  h.ask = async function* () {
    yield { state: "preparing" };
    yield { state: "running", envd: "sha256:abc", holds: [], setup: 0.1 };
    yield { code: 0, seconds: 0.1, run: 1, epoch: [1, 1], lease: 7, manifest: "sha256:manifest-1" };
  };
  const reply = await runRemote(h, { lease: 7, machine: "alice.laptop" }, envelope(h, { ...baseSpec, trial: {} }), {
    signal: new AbortController().signal,
    observed(m) { seenManifest = m; }
  });
  assert.equal(reply.code, 0);
  assert.equal(seenManifest, "sha256:manifest-1");
});
