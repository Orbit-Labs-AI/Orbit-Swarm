import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { kernel, person, speaker } from "./kernel.mjs";
import { exercise } from "./example.mjs";
import { split, take } from "../core/text.mjs";
import { openZone } from "../modules/zone.mjs";
import { guide, skill } from "../surface/guides.mjs";
import { send } from "../modules/message.mjs";

function scratch(t) {
  const hub = kernel(t);
  hub.modules.task.types(hub);
  const lead = person(hub,"chief",{ role:"lead", zone:null });
  hub.tables.post.add({session:lead.name,zone:"",role:"lead",chiefRole:"lead",state:"held",since:lead.since});
  openZone(hub,"core",{chief:lead.name});
  const [writer,ada,ben] = ["writer","ada","ben"].map(n => speaker(hub, person(hub,n,{state:"blocked"})));
  hub.tables.person.add({id:"alice",salt:"synthetic",at:1});
  hub.store.run("INSERT INTO granted(person,zone,level,at,by) VALUES('alice','core',2,1,'user')");
  hub.tables.task.add({id:"parser",number:12,title:"Parser",zone:"core",state:"active",owner:"ben",kind:"build",created:1,changed:1});
  hub.tables.artifact.add({id:12,title:"Parser",kind:"doc",zone:"core",at:1});
  const seed = (id,type,data,to = ["@writer"]) => {
    hub.tables.message.add({id:id-1, at:1, sender:"hub", to:[], kind:"notice", state:"done", text:"Earlier notice"});
    return hub.tx(() => send(hub,{type,from:id === 40 ? writer : ada,to,text:"Which?",data}));
  };
  seed(40,"note",{},["@ben"]);
  return { hub, writer:{ ...writer,json:true }, ben, seed };
}

async function run(t, { command }) {
  const {hub,writer,ben,seed} = scratch(t);
  const [name,...args] = command.match(/"[^"]*"|[^ ]+/g).map(w => w.startsWith('"') ? JSON.parse(w) : w);
  const given = split(args);
  const target = Number(given.words[0]) || 58;
  if (name === "answer") {
    if (given.options.choice) seed(target,"vote",{ options:["small","fast"] });
    else if (given.options.done) seed(target,"dialogue");
    else seed(target,"question");
  }
  if (name === "withdraw") {
    seed(target - 1,"note");
    await hub.do("ask",{words:["@ben done?"]},writer);
  }
  if (["thread","inbox","wait","seen","forward"].includes(name)) seed(58,"question");
  const read = hub.reads.get(name);
  const reply = read?.command === name ? hub.read(name,take(read.parts,given),{caller:writer}) : await hub.do(name,given,writer);
  if (name === "answer") assert.equal(hub.tables.message.get(reply.id).re,target);
  if (name === "withdraw") assert.equal(hub.tables.message.get(target).state,"dropped");
  if (name === "thread" || name === "wait" || name === "inbox") assert.ok(reply.some(m => m.id === 58));
  if (given.options.replaces) assert.equal(hub.tables.message.get(reply.id).replaces,40);
  if (given.options.due) assert.equal(reply.due - hub.tables.message.get(reply.id).plan.since,1800000);
  if (given.options.at) assert.equal(reply.state,"planned");
  if (given.options.every) {
    const loop = hub.tables.message.get(reply.id);
    assert.equal(loop.plan.until, given.options.until);
    assert.equal(loop.plan.most, 8);
    assert.equal(loop.plan.every, 1800000);
  }
  if (name === "send" && given.words[0] === "relay") {
    const via = hub.tables.receipt.first("WHERE message=?",reply.id);
    assert.equal(via.reader,"ada");
    assert.notEqual(via.reader,ben.name);
  }
}

test("B4 every example in the message skill runs on a scratch board", async t => {
  const source = guide("swarm-message");
  const page = skill("swarm-message",source);
  assert.equal(page.name,"swarm-message");
  assert.ok([...page.description].length <= 200, "the program kit limits descriptions to 200 characters");
  assert.ok(await exercise("swarm-message",source,step => run(t,step)) >= 19);
});

test("B4 a reply has a fixed destination and every public command has a runnable example", async t => {
  const {hub,writer,seed} = scratch(t);
  seed(58,"question");
  await assert.rejects(hub.do("answer",{words:["58","yes"],options:{to:"@ben"}},writer),/unknown|not take|option/);
  for (const fn of [...hub.verbs.values(),...hub.reads.values()]) {
    if (fn.skill !== "swarm-message") continue;
    assert.ok(fn.eg?.length,fn.name);
    for (const example of fn.eg) {
      const name = "swarm " + (fn.command ?? fn.name).replace(".", " ") + " ";
      assert.ok(example.startsWith(name));
      const args = example.slice(name.length).match(/"[^"]*"|[^ ]+/g).map(w => w.startsWith('"') ? JSON.parse(w) : w);
      assert.doesNotThrow(() => take(fn.parts,split(args)),example);
    }
  }
});

test("B3 the public message example is the complete envelope emitted by the hub", async t => {
  const source = readFileSync(new URL("../docs/wiki/04-messages-and-questions.md",import.meta.url),"utf8");
  const examples = [...source.matchAll(/\x60\x60\x60json\n([^]*?)\n\x60\x60\x60/g)].map(x => JSON.parse(x[1]));
  const {hub,seed} = scratch(t);
  hub.now = () => 100000;
  seed(58,"vote",{options:["small","fast"]});
  assert.equal(examples.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(hub.read("messages",{limit:1},{caller:{name:"writer",zone:"core",role:"build"}}).rows[0])),examples[0]);
});
