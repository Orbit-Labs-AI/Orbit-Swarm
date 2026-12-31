import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, speaker } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { addresses, canReceive, chiefOf, holds, parse, readers, route, taken } from "../core/address.mjs";

function group(t) {
  const hub = kernel(t);
  const lead = person(hub, "planner", { role: "lead", zone: null });
  const chief = person(hub, "editor", { role: "coord" });
  openZone(hub, "core", { chief: chief.name });
  hub.tables.zone.add({ id: "core.ui", title: "UI", parent: "core", state: "open", opened: 1 });
  openZone(hub, "quiet", { isolated: true });
  const author = person(hub, "writer");
  person(hub, "tester", { role: "verify", zone: "core.ui" });
  person(hub, "apart", { role: "verify", zone: "quiet" });
  hub.tables.task.add({ id: "work", number: 12, title: "Test", zone: "core", state: "active", owner: "writer", verifier: "tester", kind: "build", created: 1, changed: 1 });
  for (const s of hub.tables.session.all()) hub.emit("session.opened", { ref: "session/" + s.name, data: { who: s.name } });
  return { hub, author, lead };
}

test("B6 a zone or isolation lead cannot receive mail for the swarm lead", t => {
  const {hub,author,lead} = group(t);
  person(hub,"private",{role:"lead",zone:"quiet",boundary:"quiet",since:lead.since+1});
  person(hub,"zoned",{role:"lead",zone:"core",since:lead.since+2});
  person(hub,"confined",{role:"lead",zone:null,boundary:"quiet",since:lead.since+3});
  const leaders = () => readers(hub,"@lead",author).map(r => r.name);
  assert.deepEqual(leaders(),[lead.name]);
  hub.tables.session.set(lead.name,{ended:hub.now()});
  assert.deepEqual(leaders(),["@lead"]);
});

test("B6 one grammar serves direct, task, zone, role, personal and group addresses", t => {
  const { hub, author, lead } = group(t);
  assert.deepEqual(parse("@core/verify"), { zone: "core", role: "verify" });
  for (const bad of ["@*/*", "@foo/123", "@_bad", "@1", "@x.1", "@bad//role", "@*/", "@me/*", "@all/admin", "@x..y", "@"]) assert.throws(() => parse(bad), /address/);
  assert.equal(taken(hub, "planner"), "agent");
  assert.equal(taken(hub, "core"), "zone");
  assert.equal(taken(hub, "lead"), "word");
  assert.equal(taken(hub, "fresh"), undefined);
  assert.equal(chiefOf(hub, "core.ui").name, "editor");
  for (const [address, names] of [
    ["@tester", ["tester"]], ["@T12", ["tester"]], ["@core", ["editor"]], ["@core.ui", ["editor"]],
    ["@here", ["editor"]], ["@here/*", ["editor", "tester"]], ["@core/*", ["editor", "tester"]],
    ["@core/verify", ["tester"]], ["@here/verify", ["tester"]], ["@*/verify", ["tester"]],
    ["@lead", ["planner"]], ["@user", ["user"]], ["@me", ["writer"]], ["@writer", []]
  ]) assert.deepEqual(readers(hub, address, author).map(x => x.name).sort(), names, address);
  assert.throws(() => readers(hub, "@all", { name: "editor", role: "coord" }), /lead/);
  assert.deepEqual(readers(hub, "@all", lead).map(x => x.name).sort(), ["editor", "tester", "writer"]);
  assert.ok(holds(hub, "@core/verify", "tester"));
  assert.ok(!holds(hub, "@core/verify", "editor"));
  assert.throws(() => readers(hub, "@all", author), /lead/);
  assert.throws(() => readers(hub, "@coer", author), e => /near:.*@core/.test(e.message) && !/quiet|apart/.test(e.message));
});

test("B6 first address wins, mentions inside the text are not recipients; handovers and fallback are resolved at send time", async t => {
  const { hub, author } = group(t);
  await hub.do("say", { words: ["@core/verify @core/* Read the note from @planner"] }, speaker(hub,author));
  const receipt = () => hub.store.all("SELECT reader,via FROM receipt ORDER BY reader").map(r => [r.reader, r.via]);
  assert.deepEqual(receipt(), [["editor", "@core/*"], ["tester", "@core/verify"]]);
  speaker(hub, person(hub, "next", { before: "tester", root: "tester" }));
  hub.tables.session.set("tester", { after: "next", ended: 1 });
  assert.deepEqual(readers(hub, "@tester", author), [{ name: "next", via: "@tester" }]);
  const fallback = readers(hub, "@core/verify", author);
  assert.equal(fallback[0].name, "editor");
  hub.tables.session.set("next", { ended: 2, task: "work" });
  hub.tables.task.set("work", { owner: "editor" });
  assert.equal(readers(hub, "@next", author)[0].name, "editor");
  hub.tables.task.set("work", { owner: null, verifier: null });
  assert.equal(readers(hub, "@T12", author)[0].name, "editor");
});

test("B6 a message to an isolated group cannot also reach a second zone, even from the owner", async t => {
  const { hub } = group(t);
  await assert.rejects(hub.do("say", { words: ["@quiet/* @writer hello"] }), /isolated/);
  await hub.do("say", { words: ["@quiet/* hello"] });
  assert.equal(hub.tables.message.get(1).zone, "quiet");
  assert.equal(hub.tables.receipt.all().length, 1);
});

test("B6 shared people, personal agents and name conflicts", t => {
  const { hub, author } = group(t);
  hub.tables.person = { get: id => id === "sue" ? { name: "sue" } : undefined };
  speaker(hub, person(hub, "sue/writer"));
  speaker(hub, person(hub, "sue/hidden", { zone: "quiet" }));
  assert.equal(taken(hub, "sue"), "person");
  assert.deepEqual(readers(hub, "@sue", author), [{ name: "sue", via: "@sue" }]);
  for (const a of ["@sue/*", "@sue/writer"]) assert.deepEqual(readers(hub, a, author), [{ name: "sue/writer", via: a }]);
  assert.throws(() => openZone(hub, "sue"), /person/);
});

test("B6 a broadcast stays outside isolation, even from the hub; hidden names and missing names are alike", t => {
  const { hub, author, lead } = group(t);
  assert.ok(holds(hub, "@all", "writer"));
  assert.doesNotThrow(() => hub.tx(() => hub.modules.message.tell(hub, "@all", "hub restart")));
  assert.ok(!route(hub, lead, ["@all"]).found.some(r => r.name === "apart"));
  for (const address of ["@quiet", "@apart", "@unknown"])
    assert.throws(() => readers(hub, address, author), e => e.status === 404 && e.message.startsWith("nobody is called " + address));
  hub.modules.rights = { may: (_h, _c, r) => r === "see" };
  assert.throws(() => readers(hub, "@core", author), /read core.*not write/);
});

test("B6 an isolated lead is not listed for an unrelated member", t => {
  const { hub } = group(t);
  person(hub, "chief", { zone: "quiet", role: "lead" });
  hub.tables.person.add({ id: "visitor", at: 1, salt: "visitor" });
  hub.tables.granted.add({ person: "visitor", zone: "core", level: 2, by: "user", at: 1 });
  const rows = addresses(hub, "", { name: "visitor", person: "visitor", trust: "member", role: "member" });
  assert.ok(rows.some(r => r.address === "@writer"));
  assert.ok(!rows.some(r => r.address === "@chief"));
});

test("B6 a local session and a swarm lead still respect an isolated mail boundary", t => {
  const { hub } = group(t), author = speaker(hub, hub.tables.session.get("apart"));
  assert.equal(canReceive(hub, "writer", "quiet", []), false);
  assert.equal(canReceive(hub, "planner", "quiet", []), false);
  assert.equal(canReceive(hub, "apart", "quiet", []), true);
  for (const via of ["@planner", "@lead"])
    assert.throws(() => route(hub, author, [via], { zone: "quiet" }), /isolated/);
  assert.equal(route(hub, author, ["@user"], { zone: "quiet" }).found[0].name, "user");
});

test("B6 isolation includes descendants, but still permits a private message to the owner or hub", t => {
  const { hub, lead } = group(t);
  const apart = hub.tables.session.get("apart");
  for (const name of ["user", "hub"]) assert.equal(readers(hub, "@" + name, apart)[0].name, name);
  hub.tables.zone.add({ id: "quiet.ui", title: "Quiet UI", parent: "quiet", state: "open", opened: 1 });
  speaker(hub, person(hub, "qsub", { zone: "quiet.ui" }));
  assert.deepEqual(route(hub, lead, ["@quiet/*"]).found.map(r => r.name).sort(), ["apart", "qsub"]);
});

test("B6 a zone reports a live recipient, not its sender or the unclaimed lead queue", t => {
  const h = kernel(t), caller = { name: "user", role: "user", person: "user" };
  openZone(h, "core");
  const count = who => addresses(h, "@core", who).find(x => x.address === "@core").readers;
  assert.equal(count(caller), 0);
  const lead = person(h, "planner", { role: "lead", zone: null });
  h.tables.post.add({ session: lead.name, zone: "", role: "lead", chiefRole: "lead", state: "held", since: 1 });
  assert.equal(count(caller), 1);
  assert.equal(count(lead), 0);
  assert.throws(() => readers(h, "@corr", caller), e => e.code === "missing" && e.status === 404 && e.message.includes("@core"));
});

test("B6 address list includes visible human members and @user while respecting isolation and cut state", t => {
  const { hub } = group(t);
  hub.tables.person.add({ id: "reader", title: "Reader", state: "open", at: 1, salt: "r" });
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", at: 1, salt: "a" });
  hub.tables.person.add({ id: "insider", title: "Insider", state: "open", at: 1, salt: "i" });
  hub.tables.person.add({ id: "former", title: "Former", state: "cut", at: 1, salt: "f" });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 3, by: "user", at: 1 });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 2, by: "user", at: 1 });
  hub.tables.granted.add({ person: "insider", zone: "quiet", level: 3, by: "user", at: 1 });

  const ownerAddrs = hub.read("addresses", {}, { owner: true, name: "user", person: "user", role: "user" }).map(r => r.address);
  assert.ok(ownerAddrs.includes("@reader"));
  assert.ok(ownerAddrs.includes("@alice"));
  assert.ok(ownerAddrs.includes("@insider"));
  assert.ok(!ownerAddrs.includes("@user"));
  assert.ok(!ownerAddrs.includes("@former"));

  const memberView = { owner: false, name: "reader", person: "reader", trust: "member", role: "member" };
  const memberAddrs = hub.read("addresses", {}, memberView).map(r => r.address);
  assert.ok(memberAddrs.includes("@user"));
  assert.ok(memberAddrs.includes("@alice"));
  assert.ok(!memberAddrs.includes("@reader"));
  assert.ok(!memberAddrs.includes("@insider"));
  assert.ok(!memberAddrs.includes("@former"));

  const directAddrs = addresses(hub, "", memberView).map(r => r.address);
  assert.ok(directAddrs.includes("@user"));
  assert.ok(directAddrs.includes("@alice"));
  assert.ok(!directAddrs.includes("@insider"));

  const guestAddrs = addresses(hub, "", { owner: false, name: "guest", person: "guest", trust: "outside" }).map(r => r.address);
  assert.ok(!guestAddrs.includes("@user"));
  assert.ok(!guestAddrs.includes("@reader"));
});

test("B6 @person/agent and @person/* resolve the person's own live agents", t => {
  const hub = kernel(t);
  openZone(hub, "core", {}, "user");
  hub.tables.person.add({ id: "alice", title: "Alice", state: "open", at: 1, salt: "synthetic" });
  hub.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: 1 });
  person(hub, "writer", { zone: "core", role: "build", person: "alice" });
  person(hub, "alice-2", { zone: "core", role: "verify", person: "alice" });
  const ada = speaker(hub, person(hub, "ada", { zone: "core" }));
  assert.deepEqual(readers(hub, "@alice/*", ada).map(r => r.name).sort(), ["alice-2", "writer"]);
  assert.deepEqual(readers(hub, "@alice/writer", ada).map(r => r.name), ["writer"]);
  assert.deepEqual(readers(hub, "@alice/alice-2", ada).map(r => r.name), ["alice-2"]);
  assert.ok(holds(hub, "@alice/writer", "writer"));
  assert.deepEqual(route(hub, ada, ["@alice/writer"]).found.map(r => r.name), ["writer"]);
  const listed = addresses(hub, "", ada).map(r => r.address);
  assert.ok(listed.includes("@alice/*") && listed.includes("@alice/writer") && listed.includes("@alice/alice-2"));
  assert.throws(() => readers(hub, "@alice/missing", ada), e => e.status === 404 && /@alice\/missing/.test(e.message));
});

