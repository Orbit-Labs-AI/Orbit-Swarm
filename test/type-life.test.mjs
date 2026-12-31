import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { local, through, closeWindows } from "../core/rights.mjs";
import { authorizeUse, gather } from "../modules/type.mjs";
import { compile } from "../core/rule.mjs";
import { board, get, list, types, unread } from "../modules/type.mjs";
import { lifecycle, estimate } from "../modules/type/life.mjs";

const root = { board:"tag", id:"bug", title:"Bug", about:"Something failed", differs:"A problem" };
const writer = { name:"author", person:"author", role:"work" };
const lead = { name:"judge", person:"judge", role:"lead" };
const report = { board:"tag", id:"flaky", base:"bug", title:"Flaky", about:"Intermittent", differs:"Same input, different answers", rules:{ colour:"gold" } };
export function setup(t) {
  const hub = kernel(t);
  hub.use(types);
  for (const zone of ["red","blue","red.sub"]) hub.store.run("INSERT INTO zone(id,title,state,opened) VALUES (?,?,'open',1)",zone,zone);
  board(hub, "tag", { builtins:[root], keys:{ colour:{ type:"one", order:"free", choices:["grey","gold","red"], value:"grey", about:"colour" } } });
  types.ready(hub);
  const actions = lifecycle({
    may: (_,user,level) => ["say","work","lead"].indexOf(user.role) >= ["say","work","lead"].indexOf(level),
    through: h => h,
    screen: (_,file) => file.about === "quarantine" ? { held:true } : { file }
  });
  const add = (file,zone="red",user=writer) => hub.tx(() => actions.add(hub,file,{ zone },user));
  return { hub, actions, add };
}

test("B10 saved evidence distinguishes an unknown list position from a known empty value", t => {
  const { hub, actions } = setup(t);
  const outputs = new Map([[0, { counts:[null, undefined] }]]);
  hub.commit(() => actions.add(hub, report, { zone:"red", outputs }, writer));
  const stored = JSON.parse(hub.store.value("SELECT evidence FROM type WHERE id='flaky'"));
  assert.deepEqual(stored.missing, [[0, 1, "counts", 1]]);
  assert.equal(get(hub, "tag", "red:flaky").id, "flaky");
});

test("B2 C13 program rows, scoped pinned versions, independent siblings, drops and re-registration", t => {
  const {hub,add,actions} = setup(t);
  assert.equal(hub.store.value("SELECT count(*) FROM type WHERE [by]='program' AND board='tag'"),1);
  assert.equal(add(report).v,1);
  assert.equal(add(report).v,1);
  assert.equal(add({ ...report, rules:{ colour:"red" } }, "blue").v,1);
  const original = get(hub,"tag","flaky",undefined,{ zone:"red.sub" });
  assert.equal(original.scope,"red");
  assert.equal(original.is("bug"),true);
  assert.equal(original.is("flaky"),false);
  assert.equal(original.is("red:flaky"),true);
  add({ ...report, id:"follow", base:"flaky", differs:"A subtype", about:"Repeat" });
  assert.equal(add({ ...report, rules:{ colour:"red" } }).v,2);
  assert.equal(get(hub,"tag","red:flaky@1").take("colour"),"gold");
  assert.equal(get(hub,"tag","red:follow").take("colour"),"gold");
  assert.equal(get(hub,"tag","red:flaky").take("colour"),"red");
  assert.throws(() => add({ ...report, id:"bad", base:"blue:flaky" }), /no tag type/);
  assert.throws(() => actions.drop(hub,"tag/:bug","old",lead),/program/);
  hub.tx(() => actions.drop(hub,"tag/red:flaky","retire",writer));
  assert.throws(() => get(hub,"tag","red:flaky"),/no tag type/);
  assert.equal(get(hub,"tag","red:flaky@2").v,2);
  assert.equal(add(report).v,3);
  assert.ok(list(hub,"tag",{ zone:"red" }).some(t => t.id === "flaky" && t.v === 3));
});

test("Concurrent proposals: no self-approval; only the reviewed incumbent may be replaced", t => {
  const { hub, actions, add } = setup(t), proposer = { ...writer, role:"say" };
  const first = add(report,"red",proposer), second = add({ ...report, title:"Retry" },"red",proposer);
  assert.equal(first.state,"proposed");
  assert.throws(() => hub.tx(() => actions.decide(hub,first,false,{ name:"stranger",role:"none" })),/unavailable/);
  assert.equal(hub.store.value("SELECT state FROM type WHERE id=? AND version=?",first.id,first.v),"proposed");
  assert.notEqual(first.v,second.v);
  const decide = (p,who) => hub.tx(() => actions.decide(hub,p,true,who));
  assert.throws(() => decide(first,{ ...lead,person:writer.person }),/own proposal/);
  assert.equal(decide(first,lead).state,"valid");
  assert.equal(decide(second,lead).state,"refused");
  assert.equal(get(hub,"tag","red:flaky").v,first.v);
  assert.equal(hub.store.value("SELECT count(*) FROM type WHERE state='valid' AND id='flaky'"),1);
  assert.equal(add({ ...report, id:"blocked", about:"quarantine" }).held,true);
  assert.equal(hub.store.value("SELECT count(*) FROM type WHERE id='blocked'"),0);
});

test("B2 declined or expired approval is terminal, and a stale question cannot approve another proposal", t => {
  const { hub,add } = setup(t);
  const proposal = add(report,"red",{ ...writer,role:"say" });
  const id = hub.tables.message.add({ at:hub.now(),sender:"author",to:["@lead"],kind:"approval",state:"done",result:{ yes:false },
    data:{ subject:"tag/red:flaky@1" }, plan:{ accepted:[] } });
  const settle = () => types.jobs["type.settle"].run(hub,{ data:{ key:proposal, asked:id } });
  settle(); settle();
  assert.equal(hub.store.value("SELECT state FROM type WHERE id=? AND version=?",proposal.id,proposal.v),"refused");
  assert.throws(() => get(hub,"tag","red:flaky"),/no tag type/);
});
test("S93 unchanged versions are reused, a broken pinned parent holds its children until exact repair", t => {
  const {hub,add} = setup(t);
  add(report);
  add({ ...report, id:"later", base:"flaky", about:"later" });
  const read = () => get(hub,"tag","red:later",1);
  const initial = read();
  assert.ok(initial === read());
  const update = file => hub.store.run("UPDATE type SET body=? WHERE scope='red' AND id='flaky'",JSON.stringify(file));
  update({ ...report, about:"unexpected" });
  assert.ok(read().aside);
  update(report);
  assert.equal(read().take("colour"),"gold");
});

test("S93 damaged child never executes a parent and resumes on exact repair", t => {
  const { hub,add } = setup(t);
  add(report);
  const update = body => hub.store.run("UPDATE type SET body=? WHERE scope='red' AND id='flaky'",JSON.stringify(body));
  update({ ...report, format:2 });
  const broken = get(hub,"tag","red:flaky",1);
  assert.ok(broken.aside);
  assert.equal(broken.take,undefined);
  assert.equal(unread(hub).some(row => row.id === "flaky"),true);
  assert.throws(() => get(hub,"tag","red:flaky"),/set aside/);
  update(report);
  assert.equal(get(hub,"tag","red:flaky",1).take("colour"),"gold");
});

test("S92 S94 restricted windows see published ancestors but not siblings, trials or old grants", t => {
  const { hub,add } = setup(t);
  hub.tables.person.add({ id:"person", at:1, salt:"fixture" });
  hub.store.run("INSERT INTO granted(person,zone,level,at,[by]) VALUES ('person','red.sub',3,1,'user')");
  const caller = { name:"person", person:"person", trust:"member" };
  add(report,"red"); add({ ...report, title:"other" },"blue");
  const rumor = add({ ...report,id:"rumor",about:"private" },"red",{ ...writer,role:"say" });
  const w = through(hub,caller);
  t.after(() => closeWindows(hub));
  const type = get(w,"tag","red:flaky");
  assert.equal(type.take("colour"),"gold");
  assert.equal(type.by,null);
  assert.throws(() => get(w,"tag","blue:flaky"),/no tag type/);
  assert.throws(() => get(w,"tag","red:rumor",rumor.v),/no tag type/);
  assert.equal(w.store.value("SELECT count(*) FROM type WHERE scope<>''"),1);
  hub.store.run("DELETE FROM granted WHERE person='person'");
  assert.throws(() => get(w,"tag","red:flaky"),/no tag type/);
});

test("Cost holds actual delivery if a low-cost registration acquires a larger audience", t => {
  const { hub } = setup(t);
  hub.tables.person.add({ id:"person", at:1, salt:"fixture" });
  hub.store.run("INSERT INTO granted(person,zone,level,at,[by]) VALUES ('person','red',3,1,'user')");
  const who = { name:"person",person:"person",trust:"member" };
  const type = { board:"message", rules:{ back:{value:"often"},every:{value:1},most:{value:20} } };
  assert.equal(authorizeUse(hub,who,type,{ zone:"red",readers:2 }),24000);
  assert.throws(() => authorizeUse(hub,who,type,{ zone:"red",readers:40 }), /lead/);
  assert.throws(() => authorizeUse(hub,who,type,{ zone:"red" }), /lead/);
  assert.equal(authorizeUse(hub,local,type,{ zone:"red",readers:40 }),9600000);
});

test("Scope: operations on the table target only one compound identity", t => {
  const { hub, add } = setup(t);
  add(report,"red"); add(report,"blue");
  const first = JSON.stringify(["tag","red","flaky",1]);
  assert.equal(hub.tables.type.get(first)?.scope,"red");
  assert.equal(hub.tables.type.drop("flaky"),false);
  assert.equal(hub.tables.type.drop(first),true);
  assert.equal(get(hub,"tag","blue:flaky").scope,"blue");
});

test("S94 inheriting a program preset without executable actions does not widen an environment", t => {
  const { hub,add } = setup(t);
  const common = { title:"Work", about:"a", differs:"d" };
  board(hub, "runtime", { builtins: [
    { ...common, board:"runtime", id:"clean", rules:{ net:"none" } },
    { ...common, board:"runtime", id:"open", rules:{ net:"all" } }
  ],keys:{ net:{ type:"one", order:"up", choices:["all","none"], about:"network" } } });
  board(hub, "work", { builtins: [{ ...common, board:"work", id:"build", rules:{ env:{ value:"clean" }, most:3 } }],
    keys:{ env:{ type:"one",order:"kin",kin:"runtime",starts:true,about:"runtime" },most:{ type:"number",order:"less",about:"rounds" } } });
  const quick = { ...common, board:"work", id:"quick", base:"build", rules:{ most:2 } };
  assert.equal(add(quick).state,"valid");
  assert.equal(add({ ...quick, id:"wider", rules:{ env:"open" } }).state,"proposed");
});

test("S92 dependency refs include both real callers from their restricted windows", t => {
  const { hub } = setup(t);
  for (const person of ["first","second"]) {
    hub.tables.person.add({ id:person, at:1, salt:"fixture" });
    hub.store.run("INSERT INTO granted(person,zone,level,at,[by]) VALUES (?,'red',3,1,'user')",person);
  }
  board(hub,"record",{ public:{ T:{ kind:{ parts:{ state:"text" } }, read:(_,id) => ({ ref:"record/"+id, values:{ state:"ready" } }) } } });
  const view = name => through(hub,{ name, person:name, trust:"member" });
  t.after(() => closeWindows(hub));
  const result = gather(hub,{ rules:[compile("T9.state == 'ready'")], author:view("first"),audience:[view("second")],ref:"message/1" });
  assert.equal(result.blocked,false);
  assert.ok(result.refs.has("person/first") && result.refs.has("person/second"));
});

test("Cost is recomputed for real recipients, rounds and forwarding", () => {
  assert.equal(estimate({ readers:40, most:1000, every:1, back:"often" }),480000000);
  assert.equal(estimate({ readers:9, most:20, every:1, back:"none" }),54000);
  assert.equal(estimate({ readers:2, most:1000, back:"none" }),600);
  assert.equal(estimate({}),Infinity);
});
