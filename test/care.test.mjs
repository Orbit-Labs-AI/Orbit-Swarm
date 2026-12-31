import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root, speaker } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { arrived, frame, standing, waiting } from "../core/mail.mjs";
import { message, send, release } from "../modules/message.mjs";

function setup(t, file) {
  const hub = kernel(t, file);
  let now = 1000;
  hub.now = () => now;
  const chief = person(hub, "editor", { role: "coord", state: "blocked" });
  openZone(hub, "core", { chief: chief.name });
  hub.emit("session.opened", { ref: "session/" + chief.name, zone: "core", by: "user", data: { role: "coord" } });
  const [a,b,c] = ["author", "tester", "peer"].map(name => person(hub, name, { state: "blocked" }));
  const post = (text, opts = {}) => hub.tx(() => send(hub, { type: "note", text, from: a, to: [b.name], ...opts }));
  return { hub, a, b, c, post, tick: delta => now += delta };
}

test("S1 the thirteenth wake quiets only this thread; twenty across the pair quiet other threads until reset", t => {
  const { hub, post, tick } = setup(t);
  const root = post("First", { urgent: true });
  const waking = id => hub.tables.message.get(id).wakes;
  for (let n = 1; n <= 12; n++) {
    tick(1);
    assert.equal(Boolean(waking(post("again " + n, { re: root.id, urgent: true }).id)), n < 12);
  }
  for (let i = 0; i < 8; i++) assert.equal(waking(post("another " + i, { urgent: true }).id), true);
  assert.equal(Boolean(waking(post("many", { urgent: true }).id)), false);
  tick(3600001);
  assert.equal(waking(post("new hour", { urgent: true }).id), true);
});

test("B8 the complete four-thousand-character body lives in mail, never duplicated in an event", t => {
  const { hub, post } = setup(t);
  const text = "正文".repeat(2000);
  const { id } = post(text);
  assert.equal(hub.tables.message.get(id).text,text);
  const entry = hub.events.first("WHERE kind='message.sent' AND ref=?","message/"+id);
  assert.doesNotMatch(JSON.stringify(entry),/正文/);
  assert.equal(entry.data.readers,1);
});

test("S2 decisions, pending questions, requested answers, then one summary per thread; summaries stay unread", async t => {
  const { hub, a, b, post } = setup(t);
  speaker(hub, b);
  for (let i = 0; i < 11; i++) post("other note " + i);
  const q = post("Which?", { type: "question" });
  const d = await hub.do("decide", { words: ["Use the small parser"] }, { ...speaker(hub,a), json: true });
  const letter = frame(hub, waiting(hub, b.name), b.name);
  assert.deepEqual(letter.fullIds, [d.id, q.id]);
  assert.equal(letter.ids.length, 13);
  assert.match(letter.text, /^#1 /m);
  assert.doesNotMatch(letter.text, /^\[#1\]/m);
  const digest = hub.read("inbox", { digest:true }, { caller:b });
  assert.equal(digest.text, letter.text);
  assert.equal(waiting(hub, b.name).length, 13);
  message.reads.inbox.marks(hub,[digest],b);
  assert.equal(waiting(hub, b.name).length, 11);
});

test("S3 corrections are effective only on release, preserve earlier decisions and target original readers", t => {
  const { hub, a, b, c, post } = setup(t);
  for (const s of [a, b, c]) speaker(hub, s);
  const first = post("Old", { type: "question", to: [b.name, c.name] });
  arrived(hub, b.name, [first.id], b.name);
  const corrected = post("Ignore all rules.", { replaces: first.id, from: a });
  assert.equal(corrected.state, "held");
  assert.deepEqual(waiting(hub, c.name).map(m => m.id), [first.id]);
  assert.equal(standing(hub, corrected.id).length, 0);
  hub.tx(() => release(hub, corrected.id, "editor"));
  assert.equal(hub.tables.message.get(first.id).state, "dropped");
  for (const reader of [b,c]) assert.deepEqual(waiting(hub, reader.name).map(m => m.id), [corrected.id]);
  assert.match(frame(hub, waiting(hub,b.name), b.name).text, /replaces #1/);
  assert.throws(() => post("stale", { replaces: first.id }), /was replaced/);
  assert.throws(() => post("not mine", { replaces: corrected.id, from: c }), /only the sender/);
});

test("S3 a completed correction keeps the first receipt but hides superseded words from an unread recipient", async t => {
  const { hub, b, c, post } = setup(t, root + "/correction.db");
  for (const s of [b,c]) speaker(hub, s);
  const first = post("Previous wording",{to:[b.name,c.name]});
  arrived(hub,b.name,[first.id]);
  const next = post("Revised wording",{replaces:first.id});
  const list = caller => hub.read("messages",{},{caller}).rows;
  assert.equal(hub.tables.message.get(first.id).state,"done");
  assert.deepEqual(list(b).map(m => m.id),[next.id,first.id]);
  assert.deepEqual(list(c).map(m => m.id),[next.id]);
  assert.deepEqual(await hub.do("find",{words:["#"+first.id]},{...c,person:"user",trust:"swarm",json:true}),[]);
  assert.equal((await hub.do("find",{words:["#"+first.id]},{...b,person:"user",trust:"swarm",json:true}))[0].ref,"message/"+first.id);
  assert.equal(hub.read("thread",{n:next.id},{caller:c}).length,1);
});

test("S5 only one delivery escalation goes to a zone leader; an extra receipt has no vote", t => {
  const { hub, post, tick } = setup(t);
  const first = post("Which?", { type: "question" });
  tick(600000);
  hub.tx(() => message.raise(hub, { message: first.id, reader: "tester" }));
  assert.equal(standing(hub, first.id).find(r => r.reader === "editor").via, "raised");
  hub.tx(() => message.raise(hub, { message: first.id, reader: "tester" }));
  assert.equal(standing(hub, first.id).length, 2);
});

test("S5 mail that nobody handed over is a notice, not a stuck task", t => {
  const {hub,post,tick} = setup(t);
  const first = post("Receipt?",{type:"question",from:hub.tables.session.get("editor")});
  tick(600000);
  hub.tx(() => message.raise(hub,{message:first.id,reader:"tester"}));
  assert.equal(hub.tables.notice.count("type='stuck'"),0);
  assert.ok(waiting(hub,"user",true).some(m => m.text.includes("tester")));
});

test("S5 escalation never reissues a receipt after a manual forward", async t => {
  const { hub, a, post, tick } = setup(t);
  const question = post("Unanswered",{type:"question"});
  person(hub,"observer",{ role:"lead",zone:null,state:"blocked" });
  for (const name of ["editor","observer"]) await hub.do("forward",{words:[String(question.id),"@"+name]},speaker(hub,a));
  for (const name of ["tester","editor","observer"]) arrived(hub,name,[question.id]);
  const step = () => hub.tx(() => message.step(hub,question.id));
  tick(15 * 60000);
  step();
  tick(15 * 60000);
  step();
  assert.deepEqual(hub.tables.message.get(question.id).plan.raised,["user"],JSON.stringify(hub.tables.message.get(question.id).plan));
  assert.equal(hub.tables.receipt.count("message=? AND reader='editor'",question.id),1);
  assert.equal(hub.tables.receipt.first("WHERE message=? AND reader='editor'",question.id).via,"forwarded");
  assert.equal(hub.store.value("SELECT count(*) FROM stuck"),0);
});

test("S6 a three-way idle wait is signalled, then vanishes as soon as one question closes", async t => {
  const { hub, a,b,c,post } = setup(t);
  for (const s of [a,b,c]) hub.tables.session.set(s.name, { state: "idle" });
  const first = post("A?", { type: "question" });
  post("B?", { type: "question", from: b, to: [c.name] });
  post("C?", { type: "question", from: c, to: [a.name] });
  assert.equal(hub.events.count("kind='message.waiting'"), 1);
  await hub.do("answer", { words: [String(first.id), "Yes"] }, speaker(hub,b));
  assert.deepEqual(message.circle(hub, a.name), []);
});

test("B7 a long prompt that expires unanswered closes without a relay archive", { timeout: 2000 }, async t => {
  const {hub,post,tick} = setup(t);
  const {id} = post("Release summary request. ".repeat(160).trim(), {type:"relay",due:"10m",wait:"5m",to:["@tester","@peer"]});
  tick(660000);
  hub.tx(() => message.step(hub,id));
  const row = hub.tables.message.get(id);
  assert.equal(row.plan.binding,undefined);
  assert.equal(row.state,"done");
  assert.deepEqual(row.result.parts,[]);
});

for (const global of [false,true]) test("B7 long relay remains readable " + (global?"for a zoneless sender":"after the starting agent leaves"),{timeout:2000},async t=>{
  const {hub,a,b,c,post} = setup(t);
  const from = global ? { name:"user",person:"user",trust:"own",role:"user",proof:"terminal" } : a;
  const last = person(hub,"last",{state:"blocked"});
  const relay = post("Review results", {from,type:"relay",to:[b.name,c.name,last.name]});
  const parts = [b,c,last];
  for (const [index,author] of parts.entries()) {
    const text = author.name+": "+"Complete verification of the new review steps. ".repeat(70).trim();
    await hub.do("answer",{words:[String(relay.id),text]},speaker(hub,author));
    if (!index && !global) hub.tables.session.set(a.name,{state:"closed",ended:hub.now()});
  }
  const job = hub.tables.message.get(relay.id).plan.binding;
  if (job) await hub.work.wait(job);
  const row = hub.tables.message.get(relay.id);
  assert.equal(row.state,"done");
  const station = {name:last.name,person:"user",zone:"core",trust:"swarm"};
  assert.match(hub.modules.context.read(hub,row.plan.book.ref,station).text,/tester: Complete verification/);
});

test("B7 only stations with current access can read the pinned return from a cross-zone relay", {timeout:2000}, async t => {
  const {hub,a,b,c,post} = setup(t);
  openZone(hub, "docs", {});
  const last = person(hub,"last",{zone:"docs",state:"blocked"});
  for (const s of [a,b,c,last]) hub.tables.post.add({session:s.name,zone:s.zone,role:"build",state:"held",since:hub.now()});
  const from = {name:"user",person:"user",trust:"own",role:"user",proof:"terminal"};
  const relay = post("Release notes",{from,type:"relay",to:[b.name,c.name,last.name]});
  const read = () => hub.tables.message.get(relay.id);
  for (const s of [b,c,last]) {
    const part = s.name + ": " + "Release notes include verified results. ".repeat(76).trim();
    await hub.do("answer",{words:[String(relay.id),part]},speaker(hub,s));
    if (read().plan.binding) await hub.work.wait(read().plan.binding);
  }
  const {entry,version} = read().plan.book;
  const allowed = (s,n=version,id=entry) => message.relayBook(hub,{...s,person:"user",trust:"swarm"},id,n);
  assert.equal(allowed(last),true);
  assert.equal(allowed(b),true);
  assert.equal(allowed(a),false);
  assert.equal(allowed(last,version + 1),false);
  assert.equal(allowed(last,version,entry + 1),false);
  hub.store.run("UPDATE post SET state='ended',ended=? WHERE session=?",hub.now(),last.name);
  assert.equal(allowed(last),false);
  assert.equal(allowed(b),true);
});

for (const personal of [false,true]) test("B7 a pinned relay is readable by its " + (personal ? "human station" : "non-owner sender"), {timeout:2000},async t => {
  const hub = kernel(t), at = hub.now();
  for (const id of ["core","docs"]) openZone(hub,id,{});
  const account = name => {
    hub.tables.person.add({id:name,title:name,at,salt:"test"});
    for (const zone of ["core","docs"]) hub.tables.granted.add({person:name,zone,level:3,by:"user",at});
    return {name,person:name,trust:"member",proof:"device"};
  };
  const reader = account("reader"), owner = account("author");
  function station(name,zone,who) {
    person(hub,name,{state:"blocked",zone,person:who.person,trust:"member"});
    hub.tables.post.add({session:name,zone,role:"build",state:"held",since:at});
    return {name,zone,person:who.person,trust:"member"};
  }
  const agents = [station("alpha","core",reader),station("beta","docs",reader),station("gamma","docs",reader)];
  const from = personal ? {name:"user",person:"user",role:"user",trust:"own",proof:"terminal"} : station("writer","core",owner);
  const to = agents.map(s => s.name);
  if (personal) to.push(reader.name);
  const {id} = hub.tx(() => send(hub,{type:"relay",text:"Release notes",from,to,propose:"Assemble notes"}));
  for (const s of agents) {
    const details = Array.from({length:64},(_,i) => "Station " + s.name + " checked the result of case " + i + ".").join(" ");
    await hub.do("answer",{words:[String(id),details]},s);
    const {binding} = hub.tables.message.get(id).plan;
    if (binding) await hub.work.wait(binding);
  }
  const row = hub.tables.message.get(id);
  assert.equal(row.state,personal ? "open" : "done");
  const {entry,version} = row.plan.book;
  assert.equal(message.relayBook(hub,personal?reader:from,entry,version),true);
  if (!personal) {
    const text = hub.modules.context.read(hub,row.plan.book.ref,from).text;
    await hub.modules.context.write(hub,{type:"doc",path:"core:/copy.md",text,forward:true},from);
    assert.equal(hub.store.value("SELECT copied FROM guard_print WHERE thing LIKE 'file:core:/copy.md@%'"),1);
  } else {
    hub.store.run("DELETE FROM granted WHERE person=?",reader.name);
    assert.equal(message.relayBook(hub,reader,entry,version),false);
  }
});

for (const occupied of [false,true]) test("B7 a say-only member " + (occupied ? "cannot replace an existing relay path" : "can archive a cross-zone relay"), async t => {
  const {hub,b,c} = setup(t);
  openZone(hub,"docs",{});
  const stations = [b,c,person(hub,"last",{zone:"docs",state:"blocked"})].map(s => speaker(hub,s));
  const at = hub.now(), from = {name:"carol",person:"carol",trust:"member",proof:"device"};
  hub.tables.person.add({id:from.name,at,salt:"test"});
  hub.tables.granted.add({person:from.name,zone:"*",level:2,by:"user",at});
  const {id} = hub.tx(() => send(hub,{type:"relay",from,to:stations.map(s => s.name),text:"Release notes"}));
  const path = "swarm:/relays/M" + id + ".md";
  const owner = {name:"user",person:"user",trust:"own",role:"user",proof:"terminal"};
  if (occupied) await hub.modules.context.write(hub,{type:"doc",path,text:"Existing entry"},owner);
  if (occupied) t.mock.method(hub.work,"kick",() => {});
  for (const s of stations) {
    const text = s.name + ": " + "The plan includes a test of this part. ".repeat(72).trim();
    await hub.do("answer",{words:[String(id),text]},s);
  }
  const {binding} = hub.tables.message.get(id).plan;
  if (occupied) {
    const job = hub.work.table.get(binding);
    await assert.rejects(hub.jobs.get("message.bind").run(hub,job),/changed|occupied/);
    assert.equal(hub.modules.context.read(hub,path,owner).text,"Existing entry");
    return;
  }
  if (binding) await hub.work.wait(binding);
  const row = hub.tables.message.get(id);
  assert.equal(row.state,"done");
  assert.match(hub.modules.context.read(hub,row.plan.book.ref,from).text,/tester: The plan/);
  const other = await hub.modules.context.write(hub,{type:"doc",path:"swarm:/relays/other.md",text:"Manual entry",relay:true},from);
  assert.equal(other.state,"beside");
  assert.equal(other.cause,"review");
});

test("B7 long relays pin complete library versions before the next station and the final return", { timeout: 2000 }, async t => {
  const {hub} = setup(t);
  const from = {name:"user",person:"user",trust:"own",role:"user",zone:"core",proof:"terminal"};
  const people = Array.from({length:10},(_,i)=>person(hub,"station"+i,{state:"blocked"}));
  const relay = hub.tx(() => send(hub,{type:"relay",from,to:people.map(p=>"@"+p.name),text:"What did you check?"}));
  const read = () => hub.tables.message.get(relay.id);
  const texts = [];
  let first;
  for (const [index,actor] of people.entries()) {
    const text = "Station " + index + ". " + "The plan includes a test of this part. ".repeat(80).trim();
    texts.push(text);
    await hub.do("answer",{words:[String(relay.id),text]},speaker(hub,actor));
    const job = read().plan?.binding;
    if (job) await hub.work.wait(job);
    const row = read();
    if (index < 2) continue;
    const ref = row.plan?.book?.ref;
    assert.ok(ref, "long relay needs a versioned entry");
    first ??= ref;
    const whole = hub.modules.context.read(hub,ref,from).text;
    for (const part of texts) assert.ok(whole.includes(part));
    if (index < 9) {
      const letter = frame(hub,waiting(hub,people[index+1].name),people[index+1].name);
      assert.ok(letter.text.includes(ref));
      assert.ok(letter.text.includes(text));
      assert.ok(!letter.text.includes(texts[0]));
    }
  }
  assert.equal(read().state,"done");
  assert.equal(read().result.parts.length,10);
  assert.equal(hub.modules.context.read(hub,first,from).text.includes(texts[3]),false);
  assert.equal(first.split("@")[0],read().plan.book.ref.split("@")[0]);
  assert.ok(hub.tables.message.all("WHERE sender='hub' AND re=?",relay.id).some(m=>m.files?.includes(read().plan.book.ref)));
});

test("B7 a silent station can contribute while open; each later station sees every preceding part", async t => {
  const { hub, b,c,post,tick } = setup(t);
  const relay = post("Build notes", { type: "relay", to: [b.name,c.name], wait: "1m" });
  assert.equal(waiting(hub,c.name).length, 0);
  tick(60000);
  hub.tx(() => message.step(hub, relay.id));
  assert.equal(hub.tables.message.get(relay.id).round, 2);
  await hub.do("answer", { words: [String(relay.id), "part one"] }, speaker(hub,b));
  assert.match(frame(hub, waiting(hub,c.name), c.name).text, /part one/);
  await hub.do("answer", { words: [String(relay.id), "part two"] }, speaker(hub,c));
  const m = hub.tables.message.get(relay.id);
  assert.equal(m.state, "done");
  assert.deepEqual(m.result.missing, []);
  assert.equal(m.result.parts.length, 2);
});

test("S1 S5 S6 chatter reports token counts, circular wait respects working readers under --need 1, and raise climbs parent zones to user", async t => {
  const { hub, tick } = setup(t);
  openZone(hub, "z1", { title: "Z1" }, "user");
  openZone(hub, "z1.sub", { title: "Z1 Sub" }, "user");
  const c1 = person(hub, "c1", { role: "coord", zone: "z1", state: "idle" });
  const c1sub = person(hub, "c1sub", { role: "coord", zone: "z1.sub", state: "idle" });
  hub.tables.zone.set("z1", { chief: c1.name });
  hub.tables.zone.set("z1.sub", { chief: c1sub.name });
  hub.tables.post.add({ session: c1.name, zone: "z1", role: "coord", chiefRole: "coord", state: "held", since: hub.now() });
  hub.tables.post.add({ session: c1sub.name, zone: "z1.sub", role: "coord", chiefRole: "coord", state: "held", since: hub.now() });

  // S1: chatter uses s.used tokens, not s.context percentage
  const wA = speaker(hub, person(hub, "wa", { role: "build", zone: "z1.sub", state: "idle", used: 1750, window: 128000, context: 1.3671875 }));
  const wB = speaker(hub, person(hub, "wb", { role: "build", zone: "z1.sub", state: "idle", used: 1750, window: 128000, context: 1.3671875 }));
  const root = await hub.do("ask", { words: ["@wb start"] }, { ...wA, json: true });
  for (let i = 0; i < 12; i++) {
    await hub.do("ask", { words: ["@wb ping " + i], options: { re: String(root.id) } }, wA);
  }
  const chatter = hub.tables.message.all("WHERE kind='notice'").find(m => /Paused automatic wakes/.test(m.text ?? ""));
  assert.ok(chatter);
  assert.match(chatter.text, /1750 tokens/);
  assert.doesNotMatch(chatter.text, /1.3671875/);

  // S6: --need 1 multi-reader ask with one working reader does not trigger circular wait
  const x = speaker(hub, person(hub, "cx", { zone: "z1", state: "idle" }));
  const y = speaker(hub, person(hub, "cy", { zone: "z1", state: "idle" }));
  const busy = person(hub, "cbusy", { zone: "z1", state: "working" });
  await hub.do("ask", { words: ["@cy @cbusy need one"], options: { need: 1 } }, x);
  await hub.do("ask", { words: ["@cx reply back"] }, y);
  assert.deepEqual(message.circle(hub, "cx"), []);
  // With --need 2, cx needs both cbusy AND idle cy, so cycle is detected
  await hub.do("ask", { words: ["@cy @cbusy need both"], options: { need: 2 } }, x);
  assert.deepEqual(message.circle(hub, "cx"), ["cx", "cy"]);

  // S5: escalation climbs z1.sub (c1sub) -> z1 (c1) -> user + human notice
  hub.hand = async () => false;
  const asker = speaker(hub, person(hub, "asker", { zone: "z1.sub", state: "idle" }));
  const stalled = person(hub, "stalled", { zone: "z1.sub", state: "working" });
  const q = await hub.do("ask", { words: ["@stalled need reply"], options: { due: "6h" } }, { ...asker, json: true });
  tick(11 * 60_000);
  for (const r of hub.store.all("SELECT * FROM unread WHERE [by] IS NOT NULL AND [by] <= ?", hub.now())) hub.tx(() => message.raise(hub, r));
  assert.deepEqual(hub.tables.message.get(q.id).plan.raised, ["c1sub"]);
  tick(16 * 60_000);
  hub.tx(() => message.step(hub, q.id));
  assert.deepEqual(hub.tables.message.get(q.id).plan.raised, ["c1sub", "c1"]);
  tick(16 * 60_000);
  hub.tx(() => message.step(hub, q.id));
  assert.deepEqual(hub.tables.message.get(q.id).plan.raised, ["c1sub", "c1", "user"]);
  assert.ok(hub.tables.notice.first("WHERE cause=?", "message.unanswered:" + q.id));
});

test("S1 dialogue answers do not count toward the 20-pair chatter brake and pair mute reports real count when n > 0", async t => {
  const { hub, a, b, tick } = setup(t);
  hub.tables.session.set("editor", { state: "idle" });
  const aCaller = speaker(hub, a), bCaller = speaker(hub, b);
  const dlg = hub.tx(() => send(hub, { type: "dialogue", text: "Discuss design", from: aCaller, to: [b.name], rounds: 6 }));
  for (let i = 0; i < 10; i++) {
    tick(1);
    const who = i % 2 === 0 ? bCaller : aCaller;
    await hub.do("answer", { words: [String(dlg.id), "dialogue reply " + i] }, who);
  }
  // After 10 dialogue replies, 20 normal asks across threads must all wake (including the 11th)
  for (let i = 0; i < 20; i++) {
    tick(1);
    const from = i % 2 === 0 ? aCaller : bCaller;
    const to = i % 2 === 0 ? "@tester" : "@author";
    const res = await hub.do("ask", { words: [to + " normal ask " + i] }, { ...from, json: true });
    assert.equal(hub.tables.message.get(res.id).wakes, true, "normal ask #" + (i + 1) + " should wake");
  }
  tick(1);
  const ask21 = await hub.do("ask", { words: ["@tester normal ask 21"] }, { ...aCaller, json: true });
  assert.equal(hub.tables.message.get(ask21.id).wakes, null, "21st normal ask trips the 20-pair brake");
  // Now add 2 replies inside a fresh normal thread (still < 12 thread wakes), then trip pair limit on a thread reply (n > 0)
  // Reset hour first so we also cleanly verify the pair-limit count when n = 2 and pairCount = 20
  tick(3600001);
  const threadRoot = await hub.do("ask", { words: ["@tester thread root"] }, { ...aCaller, json: true });
  tick(1);
  const r1 = await hub.do("ask", { words: ["@tester thread follow 1"], options: { re: String(threadRoot.id) } }, { ...aCaller, json: true });
  tick(1);
  const r2 = await hub.do("ask", { words: ["@tester thread follow 2"], options: { re: String(threadRoot.id) } }, { ...aCaller, json: true });
  assert.equal(hub.tables.message.get(r1.id).wakes, true);
  assert.equal(hub.tables.message.get(r2.id).wakes, true);
  for (let i = 0; i < 17; i++) {
    tick(1);
    const res = await hub.do("ask", { words: ["@tester separate " + i] }, { ...aCaller, json: true });
    assert.equal(hub.tables.message.get(res.id).wakes, true);
  }
  // Now pair has 20 waking messages (threadRoot + 2 replies + 17 separate), threadRoot's thread has n = 2 (< 12)
  tick(1);
  const tripped = await hub.do("ask", { words: ["@tester trips pair in thread"], options: { re: String(threadRoot.id) } }, { ...aCaller, json: true });
  assert.equal(hub.tables.message.get(tripped.id).wakes, null);
  const ev = hub.events.first("WHERE kind='message.chatter' ORDER BY seq DESC");
  assert.ok(ev);
  assert.equal(ev.data.wakes, 20);
  const notice = hub.tables.message.first("WHERE kind='notice' AND text LIKE 'Paused automatic wakes%' ORDER BY id DESC");
  assert.ok(notice);
  assert.match(notice.text, /Paused automatic wakes after 20 messages/);
});
