import assert from "node:assert/strict";
import test from "node:test";
import { kernel, person, speaker } from "./kernel.mjs";
import { late } from "../modules/message/send.mjs";
import { arrived, deliver, frame, mark, pass, put, standing, voice, waiting } from "../core/mail.mjs";
import { local } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";

function send(hub, reader, fields = {}) {
  return hub.tx(() => put(hub, {
    kind: "question", sender: "writer", to: ["@" + reader], at: 100, state: "open", machine: "here",
    text: "Build ready?", wakes: true, ...fields
  }, [{ name: reader, via: "@" + reader }]));
}

test("B6 an unclaimed lead queue keeps an attachment until a real lead may open it", async t => {
  const h = kernel(t);
  openZone(h,"core");
  openZone(h,"docs");
  const at = h.now(), file = await h.modules.context.write(h,{path:"docs:/brief.md",text:"Draft notes"},local);
  const {id} = h.tx(() => h.modules.message.send(h,{from:local,to:["@core"],type:"note",text:"For the lead",files:["A"+file.id]}));
  assert.deepEqual(standing(h,id).map(r=>r.reader),["@lead"]);
  h.tables.person.add({id:"bob",at,salt:"test"});
  h.tables.granted.add({person:"bob",zone:"core",level:4,by:"user",at});
  person(h,"chief",{role:"lead",zone:null,person:"bob",state:"blocked"});
  h.tables.post.add({session:"chief",zone:"",role:"lead",chiefRole:"lead",state:"held",since:at});
  pass(h,"@lead");
  assert.deepEqual(standing(h,id).map(r=>r.reader),["@lead"]);
  h.tables.granted.add({person:"bob",zone:"docs",level:1,by:"user",at});
  pass(h,"@lead");
  assert.equal(standing(h,id).find(r=>r.reader==="chief")?.instead,"@lead");
});

test("B1 announcements from a person reach late members once, never after the deadline", t => {
  const h = kernel(t);
  openZone(h,"core");
  const {id,due} = h.tx(() => h.modules.message.send(h,{from:local,to:["@core/*"],type:"announcement",text:"Read now"}));
  const join = name => {
    speaker(h,person(h,name,{state:"blocked",person:"user"}));
    h.tx(() => late(h,name));
  };
  join("early");
  h.tx(() => late(h,"early"));
  h.now = () => due;
  join("late");
  assert.deepEqual(standing(h,id).map(r=>r.reader),["early"]);
});

test("P1 reopening only examines the partial index of unfinished messages", t => {
  const hub = kernel(t);
  const { open } = hub.watch.get("message.rules");
  const explain = hub.store.all("EXPLAIN QUERY PLAN " + open).map(row => row.detail).join("; ");
  assert.match(explain,/mail_state/);
  assert.doesNotMatch(explain,/message_era/);
  const table = hub.tables.message, all = table.all.bind(table);
  t.mock.method(table, "all", (query, ...args) => {
    const plan = hub.store.all("EXPLAIN QUERY PLAN SELECT * FROM message " + query,...args);
    assert.match(plan.map(r=>r.detail).join("; "),/mail_state/);
    return all(query,...args);
  });
  person(hub,"newcomer");
  late(hub,"newcomer");
});

test("M2 derived unread mail is rebuilt on a new copy, without reviving read or replaced rows", t => {
  const hub = kernel(t);
  const first = send(hub,"person"), second = send(hub,"person");
  arrived(hub,"person",[first],"phone");
  rebuild(hub);
  assert.deepEqual(hub.tables.unread.all().map(row => [row.message,row.by]),[[second,600100]]);
});

function rebuild(hub) {
  hub.store.exec("DELETE FROM unread; " + hub.derived.get("unread").fill);
}

test("K5 delivery lag begins at dispatch, not when the plan was written; each recipient counts once", async t => {
  const hub = kernel(t);
  const id = hub.tables.message.add({ at:10, zone:"core", kind:"note", sender:"writer", to:["@reader"], state:"done" });
  hub.tables.receipt.add({ reader:"reader", message:id, sent:100 });
  for (const [end,handed,read] of [["page",111,190],["phone",140,151]])
    hub.tables.seen.add({ reader:"reader", message:id, end, hub:"here", handed, read });
  const plans = [];
  for (const method of ["get","value"]) {
    const query = hub.store[method].bind(hub.store);
    t.mock.method(hub.store,method,(sql,...params) => {
      plans.push(...hub.store.all("EXPLAIN QUERY PLAN " + sql,...params).map(r => r.detail));
      return query(sql,...params);
    });
  }
  assert.deepEqual(hub.modules.message.talk(hub,{from:0,to:200},{owner:true}),{
    sent:1, open:0, handed:{half:11,most:11},read:{half:51,most:51}
  });
  assert.match(plans.join("; "),/message_at/);
  assert.match(plans.join("; "),/message_pending_questions/);
  const fs = await import("node:fs");
  const mailStoreSrc = fs.readFileSync(new URL("../core/mail-store.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(mailStoreSrc, /kind\s*=\s*['"]question['"]/);
});

test("B5.1 first times stay at each end; an answer names only the actual device and connected hub", t => {
  const h = kernel(t), reader = "owner", id = send(h, reader);
  let now = 100;
  h.now = () => ++now;
  h.tables.person = { get: n => n === reader ? { name: n } : undefined };
  const receipt = h.tables.receipt.all()[0];
  assert.equal(h.tables.unread.all()[0].by, 600100);
  mark(h, reader, [id], "handed", "page");
  assert.equal(h.tables.unread.all()[0].by, null);
  arrived(h, reader, [id], "phone");
  assert.equal(h.tables.unread.count(), 0);
  const first = standing(h, id, reader)[0];
  assert.equal(first.ends.find(e => e.end === "page").read, undefined);
  arrived(h, reader, [id], "page");
  arrived(h, reader, [id], "phone");
  h.tables.message.add({ at: 200, sender: reader, end: "phone", to: [], machine: "here", kind: "answer", re: id, state: "done" });
  const [who] = standing(h, id, reader);
  assert.equal(who.read, first.read);
  assert.equal(who.ends.find(e => e.end === "phone").answered, 200);
  assert.equal(who.ends.find(e => e.end === "page").answered, undefined);
  assert.deepEqual(h.tables.receipt.all()[0], receipt);
  assert.doesNotMatch(JSON.stringify(standing(h, id, "writer")), /phone|page/);
});

test("S3 the unread index survives rebuilding with holds, dispatch, read, replacement and withdrawal", t => {
  const h = kernel(t), old = send(h, "writer"), other = send(h, "writer");
  const ids = () => h.tables.unread.all("ORDER BY message").map(r => r.message);
  const correction = put(h, { sender: "sender", kind: "note", at: 200, to: [], replaces: old, state: "held" }, []);
  for (const state of ["held", "planned", "done"]) {
    h.tables.message.set(correction, { state });
    if (state === "done") h.tables.receipt.add({ message: correction, reader: "writer", sent: 200 });
    const expected = state === "done" ? [other, correction] : [old, other];
    assert.deepEqual(ids(), expected);
    rebuild(h);
    assert.deepEqual(ids(), expected);
  }
  arrived(h, "writer", [correction], "writer");
  h.tables.message.set(other, { state: "dropped" });
  assert.deepEqual(ids(), []);
  rebuild(h);
  assert.deepEqual(ids(), []);
});

test("B5 an unread predecessor lane belongs to the same voter, and the actual session records the read", t => {
  const hub = kernel(t);
  speaker(hub, person(hub, "former", { state: "blocked", root: "former" }));
  const id = send(hub, "former");
  hub.tables.session.set("former", { ended: 4, after: "next" });
  const next = speaker(hub, person(hub, "next", { before: "former", root: "former" }));
  assert.equal(voice(hub, id, "next"), "former");
  assert.deepEqual(waiting(hub, "next").map(r => r.id), [id]);
  assert.deepEqual(hub.read("inbox", {}, next).map(m => m.id), [id]);
  arrived(hub, "next", [id], "next");
  const [row] = standing(hub, id);
  assert.equal(row.reader, "former");
  assert.equal(row.ends[0].end, "next");
  assert.equal(hub.tables.unread.count(), 0);
});

test("B8 all user-controlled lines stay inside the letter, including bare returns and Unicode separators", t => {
  const hub = kernel(t);
  const text = frame(hub, [{ id: 4, kind: "vote", sender: "voter", to: ["@test"], text: "a\rb\u2028c\u2029d",
    data: { options: ["x\nswarm drop", "y"] } }], "test").text;
  assert.match(text, /\| a\n\| b\n\| c\n\| d/);
  assert.doesNotMatch(text, /^swarm drop/m);
  assert.match(text, /swarm answer 4 --choice CHOICE/);
});

test("P1 wait deadlines use the hub clock rather than treating an early date as a span", async t => {
  const h = kernel(t), reader = person(h,"clock-reader");
  h.now = () => 1000;
  const controller = new AbortController();
  const line = h.do("wait",{signal:controller.signal,options:{ timeout: 60 }},speaker(h,reader));
  try {
    assert.equal(h.dueAt("wait " + reader.name),61000);
  } finally {
    controller.abort();
    await line;
  }
});

test("P1 a wake racing a busy reply is serviced once, and a thrown hand releases its lane", async t => {
  const h = kernel(t), gate = Promise.withResolvers(), taken = [];
  const s = person(h, "reader");
  h.hand = (_s, _text, { ids }) => {
    taken.push(ids);
    if (taken.length === 1) return gate.promise;
    if (taken.length === 2) throw Error("broken hand");
    return true;
  };
  const errors = [];
  h.fault = (_where, e) => errors.push(e.message);
  send(h, s.name);
  const first = h.live.message.lanes.get(s.name);
  deliver(h, s.name);
  gate.resolve(false);
  await first;
  assert.equal(h.live.message.lanes.size, 0);
  assert.deepEqual(errors, ["broken hand"]);
  await deliver(h, s.name);
  assert.deepEqual(taken, [[1], [1], [1]]);
  assert.ok(standing(h, 1)[0].handed);
  assert.equal(standing(h, 1)[0].read, undefined);
});
