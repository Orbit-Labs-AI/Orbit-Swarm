import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, root, speaker } from "./kernel.mjs";
import { addTask } from "../modules/task.mjs";
import { message, send } from "../modules/message.mjs";
import { get } from "../modules/type.mjs";
import { play } from "../modules/type/try.mjs";
import { compile } from "../core/rule.mjs";
import { standing } from "../core/mail.mjs";

test("B1 public usage refusals cannot create empty votes or bypass decide", async t => {
  const {hub,writer} = setup(t);
  const caller = speaker(hub,writer);
  hub.tables.zone.add({id:"void",title:"Empty",opened:1});
  for (const [name,words] of [["say",["No address"]],["ask",["No address?"]],["send",["decision","@reader0 Proceed"]]]) {
    await assert.rejects(hub.do(name,{words},caller),{code:"usage"});
  }
  await assert.rejects(hub.do("send",{words:["vote","@void Choice?"],options:{set:["options=a,b"]}}),/nobody/);
  assert.equal(hub.tables.message.count(),0);
});

test("S90 a vote type cannot treat a zero margin as a lead", t => {
  const { hub } = setup(t);
  const vote = get(hub,"message","vote");
  play(vote);
  const changed = compile("count(replies) >= need and margin(replies.choice) >= 0");
  assert.throws(() => play({ ...vote, rule:() => changed }),/tie.*closes/);
});

function setup(t, count = 3) {
  const hub = kernel(t), writer = person(hub, "writer", { state: "blocked" });
  message.types(hub);
  hub.tables.zone.add({ id:"core",title:"Core",opened:1 });
  const names = Array.from({ length: count }, (_, i) => person(hub, "reader" + i, { state: "blocked" }));
  for (const s of [writer, ...names]) speaker(hub, s);
  const post = (type, data, options = {}) => hub.tx(() => send(hub, {
    from: writer, type, to: names.map(s => "@" + s.name), text: "What next?", data, ...options
  }));
  const answer = (id, index, choice, text = "Because", options = {}) =>
    hub.do("answer", { words: [String(id), text], options: { ...(choice ? { choice } : {}), ...options } }, speaker(hub,names[index] ?? index));
  return { hub, writer, names, post, answer, row: id => hub.tables.message.get(id) };
}

test("J3 one registry builds the eleven program types, accepts a narrower reply and fills after routing", t => {
  const { hub } = setup(t);
  message.types(hub);
  const type = get(hub, "message", "vote", 1);
  assert.equal(type.is("question"), true);
  const options = ["fast", "small"];
  assert.equal(type.fill({ options }, { readers: 9 }).need, 9);
  assert.throws(() => type.reply({ choice: "other" }, { options }), /fast/);
  for (const id of ["note","notice","result","answer","announcement","decision","dialogue","relay","approval"])
    assert.equal(get(hub, "message", id).v, 1);
});

test("J3 sending by short name pins the visible scope and version for replies and scheduled delivery", async t => {
  const { hub, post, row, answer } = setup(t,1);
  message.types(hub);
  hub.modules.type.ready(hub);
  const owner = {name:"user",person:"user",role:"user",trust:"own",proof:"terminal",zone:"core"};
  const file = { board:"message", id:"standup", base:":question", title:"Standup",
    about:"Ask for a short update", differs:"Only the addressed reader may answer", rules:{ anyone:false } };
  const made = await hub.do("type.add",{args:{ file:{name:"type.json",text:JSON.stringify(file)},zone:"core" }},owner);
  assert.equal(made.state,"valid");
  const sent = post("standup",{});
  assert.equal(row(sent.id).kind,"core:standup");
  assert.equal(row(sent.id).v,1);
  await answer(sent.id,0,null,"No blockers");
  assert.equal(row(sent.id).result.text,"No blockers");
  const timed = post("message/core:standup@1",{}, {at:hub.now()+10000});
  hub.now = () => row(timed.id).at+11000;
  hub.tx(() => message.step(hub,timed.id));
  assert.equal(row(timed.id).kind,"core:standup");
  assert.equal(row(timed.id).state,"open");
});

test("B1 a vote waits out a tie, rejects an unknown choice and counts one last answer per reader", async t => {
  const { hub, post, answer, row } = setup(t, 9);
  const { id } = post("vote", { options: ["fast","small"], need: 4 });
  assert.equal(row(id).state, "open");
  await assert.rejects(answer(id, 0, "other"), /small/);
  for (const [i, choice] of [[0,"fast"],[0,"small"],[0,"fast"],[1,"small"],[2,"small"],[3,"fast"]]) await answer(id,i,choice);
  assert.equal(row(id).state, "open");
  await answer(id, 4, "small");
  assert.equal(row(id).state, "done");
  assert.deepEqual(row(id).result, { votes: { small: 3, fast: 2 }, choice: "small", valid: true, text: "Because" });
  await answer(id, 5, "fast");
  assert.equal(row(id).result.votes.fast, 2);
  assert.equal(standing(hub, id).filter(w => w.answered).length, 5);
});

test("Approval forwarding confers no authority; a single objection or timeout stops the step", async t => {
  const { hub, post, answer, row, writer } = setup(t);
  const { id } = post("approval", { need: "all" });
  const fourth = person(hub, "fourth", { state: "blocked" });
  await hub.do("forward", { words: [String(id), "@fourth"] }, speaker(hub,writer));
  await assert.rejects(answer(id, fourth, "yes"), /reader|voice|addressed/);
  await answer(id, 0, "yes"); await answer(id, 1, "yes"); await answer(id, 2, "no");
  assert.equal(row(id).result.yes, false);
  const other = post("approval", {}, { text: "Again?" });
  hub.now = () => other.due;
  hub.tx(() => message.step(hub, other.id));
  assert.equal(row(other.id).result.yes, false);
});

test("B8.2 identical retries use the same number; identical answers to different questions do not", async t => {
  const { post, answer, row } = setup(t);
  const first = post("question", {}), again = post("question", {});
  assert.equal(first.id, again.id);
  const second = post("question", {}, { text: "Another?" });
  await answer(first.id, 0);
  assert.equal(row(second.id).state, "open");
  await answer(second.id, 0);
  assert.equal(row(second.id).result.text, "Because");
});

test("B10 archived open rows have no live timers and cannot generate new reminders", t => {
  const { hub, post, row } = setup(t);
  const { id } = post("question",{});
  const before = hub.tables.message.count();
  hub.tables.message.set(id,{ era:"earlier" });
  hub.now = () => 2000000000000;
  hub.tx(() => message.step(hub,id));
  assert.equal(row(id).wake,null);
  assert.equal(hub.tables.message.count(),before);
  assert.equal(hub.store.value("SELECT count(*) FROM stuck"),0);
});

test("B10 planned rules stop watching and waking when their sender has left", t => {
  const {hub,writer,post} = setup(t);
  hub.modules.task.types(hub);
  const task = addTask(hub,{zone:"core",title:"Still waiting",kind:"build",id:"pending"},"user");
  const plan = post("note",{}, {task:task.id,when:"task.state == 'done'"});
  assert.equal(hub.tables.message.get(plan.id).state,"planned");
  hub.tables.session.set(writer.name,{state:"closed",ended:hub.now()});
  hub.tx(() => message.watch["message.rules"].look(hub,plan.id));
  const row = hub.tables.message.get(plan.id);
  assert.equal(row.state,"dropped");
  assert.equal(row.wake,null);
  assert.equal(hub.tables.receipt.count("message=?",plan.id),0);
});

test("B10 a stored task id subscribes to its public task number and releases on the committed change", t => {
  const h = kernel(t, root + "/linked-rule.db");
  h.tables.zone.add({id:"core",title:"Core",opened:1});
  h.modules.task.types(h);
  const a = person(h, "author", { state:"blocked",person:"user" });
  speaker(h, a);
  speaker(h, person(h, "recipient", { state:"blocked",person:"user" }));
  const task = addTask(h,{zone:"core", title:"Confirm the input", kind:"build", id:"local-id"},"user");
  const msg = h.tx(() => send(h,{from:a,to:["@recipient"],task:task.id,text:"The input is ready.",when:"task.state == 'done'"}));
  assert.equal(h.tables.message.get(msg.id).state,"planned");
  h.tx(() => {
    h.tables.task.set(task.id,{state:"done"});
    h.touch("task/" + task.id);
  });
  h.reactions.settle();
  assert.equal(h.tables.message.get(msg.id).state,"done");
  assert.equal(h.tables.receipt.count("message=?",msg.id),1);
});

test("B10 the kernel deadline queue owns the next message wake", async t => {
  const { hub, post, row } = setup(t);
  const scheduled = post("note", {}, {at:hub.now()+100000});
  assert.equal(hub.dueAt("deadlines"),row(scheduled.id).wake);
  assert.equal(hub.dueAt("message.step"),undefined);
  hub.emit("unrelated");
  assert.equal(row(scheduled.id).state,"planned");
});

test("Direct requests notify only at dispatch and carry suggestions outside the notice type fields", async t => {
  const {hub,post} = setup(t);
  const request = (text,extra={}) => post("question",{propose:"Keep the existing format"},{to:["@user"],text,...extra});
  const now = hub.now();
  const planned = request("Which format should we use?",{at:now+1000});
  const notices = () => hub.tables.notice.all("WHERE source=?", "message/"+planned.id);
  assert.equal(notices().length,0);
  hub.now = () => now+1000;
  hub.tx(() => message.step(hub,planned.id));
  assert.equal(notices().length,1);
  assert.equal(notices()[0].body.propose,"Keep the existing format");
  assert.deepEqual(notices()[0].to,["user"]);
  const vote = post("vote",{options:["old","new"],recommend:"old",because:"The change adds no value"},{to:["@user"],text:"Which date format?"});
  const item = hub.tables.notice.first("WHERE source=?", "message/"+vote.id);
  assert.deepEqual(item.body.options.map(o=>o.key),["old","new"]);
  assert.equal(item.body.recommend,"old");
  const owner = { name:"user", person:"user", role:"user", proof:"terminal", trust:"own", final:true };
  hub.modules.human.settleNotice(hub,item.id,{choice:"new",rev:item.rev},owner);
  const sent = hub.tables.message.get(vote.id);
  assert.equal(sent.state,"done");
  assert.equal(sent.result.choice,"new");
  assert.deepEqual(sent.result.votes,{new:1});
  assert.equal(hub.tables.message.count("kind='answer' AND re=?",vote.id),1);
  assert.throws(() => post("vote",{options:["old","new"],recommend:"unknown",because:"unsure"},{to:["@user"]}), /recommend/);
});

test("B10 waiting for a rule is immediate on success and never consumes unrelated mail", async t => {
  const { hub, writer } = setup(t,1);
  await hub.do("say",{words:["@writer not a condition"]});
  const success = await hub.do("wait",{options:{for:"now > 0",timeout:0}},{...speaker(hub,writer),json:true});
  assert.equal(success.met,true);
  const failed = await hub.do("wait",{options:{for:"false",timeout:0}},{...speaker(hub,writer),json:true});
  assert.equal(failed.met,false);
  assert.equal(hub.tables.seen.count(),0);
});

test("B12 only declared counters identify a type or delivery form; a retry never adds a send", async t => {
  const { hub, post, answer } = setup(t);
  const counts = new Map();
  hub.count = (key,n=1) => {
    if (key.startsWith("guard.")) return;
    assert.ok(message.counters.includes(key),key);
    counts.set(key,(counts.get(key)??0)+n);
  };
  const first = post("question",{});
  post("question",{});
  await answer(first.id,0);
  assert.equal(counts.get("message.sent.question"),1);
  assert.equal(counts.get("message.repeated"),1);
  assert.equal(counts.get("message.answered.question"),1);
  assert.equal(counts.get("message.form.several"),1);
});

test("B10 quarantine pauses even an already-due plan until guard.freed", async t => {
  const { hub, post, row } = setup(t);
  let now = 1000;
  const owner = { name:"user", person:"user", role:"user", trust:"own", proof:"terminal" };
  hub.now = () => now;
  const planned = post("note",{}, { at: 2000 });
  await hub.do("guard.hold",{ words:["writer","review"] },owner);
  now = 3000;
  hub.tx(() => message.step(hub,planned.id));
  assert.equal(row(planned.id).state,"planned");
  assert.equal(row(planned.id).wake,null);
  assert.equal(hub.tables.receipt.count(),0);
  await hub.do("guard.free",{ words:["writer","ready"] },owner);
  assert.equal(row(planned.id).state,"done");
  assert.equal(hub.tables.receipt.count(),3);
});

test("B10 an answer entered at its deadline cannot change a local decision even when the timer is late", async t => {
  const { hub, post, row, answer } = setup(t,1);
  let now = 1000;
  hub.now = () => now;
  const chosen = post("approval",{}, { due:"1m" });
  now = chosen.due;
  await answer(chosen.id,0,"yes");
  assert.equal(row(chosen.id).result.yes,false);
  assert.equal(hub.tables.message.first("WHERE kind='answer'").plan.late,true);
});

test("B10 send through the declared verb, skip missed calendar times and close a finished plan", async t => {
  const { hub, writer, row } = setup(t);
  let now = 100;
  hub.now = () => now;
  const plan = await hub.do("send", { words: ["note", "@reader0 Look"], options: { at: 1000, every: "1m", most: 2 } }, { ...speaker(hub,writer), json: true });
  assert.equal(row(plan.id).state, "planned");
  assert.equal(hub.tables.receipt.count(), 0);
  now = 1000 + 3 * 60_000;
  hub.tx(() => message.step(hub, plan.id));
  assert.equal(row(plan.id).plan.skipped, 3);
  assert.equal(hub.tables.receipt.count(), 1);
  now += 60_000;
  hub.tx(() => message.step(hub, plan.id));
  assert.equal(row(plan.id).state, "done");
  assert.equal(hub.tables.receipt.count("reader=?", "reader0"), 2);
});
