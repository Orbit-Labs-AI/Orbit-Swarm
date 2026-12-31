import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { board, get, types } from "../modules/type.mjs";
import { lifecycle } from "../modules/type/life.mjs";
import { collect, unpack, allow } from "../modules/type/pack.mjs";
import { allowed, consentSQL } from "../modules/context/consent.mjs";

const person = { name: "user", person: "user", trust: "own", proof: "terminal" };
const root = { board:"env", id:"clean", title:"Clean", about:"pinned", differs:"base", rules:{ net:"none" } };
const command = { ...root, id:"python", base:"clean", about:"packages", rules:{ setup:"setup", vars:["LANG"] } };
const job = { ...command, id:"report", base:"python", about:"job", rules:{ setup:"report" } };
const actions = lifecycle({ may:() => true, through:h => h, screen:(_,file) => ({file}) });
function setup(t) {
  const h = kernel(t);
  h.use(types);
  h.store.declare(consentSQL);
  board(h,"env",{ builtins:[root], keys:{
    net:{ type:"one", choices:["all","local","none"], order:"up", about:"network" },
    setup:{ type:"list", order:"adds", starts:true, about:"commands" },
    vars:{ type:"list", order:"part", about:"variables" }
  } });
  types.ready(h);
  return h;
}
const add = (h,file) => h.tx(() => actions.add(h,file,{},person));

test("Exchange checks the full pack, rewrites internal bases and never installs a partial pack", t => {
  const h = setup(t), fresh = setup(t);
  add(h,command); add(h,job);
  const type = get(h,"env","report"), pack = collect(h,type);
  assert.deepEqual(pack.types.map(x => x.id),["python","report"]);
  assert.ok(pack.digests["env/clean"]);
  const bad = structuredClone(pack);
  bad.types[1].rules.setup = "other";
  assert.throws(() => unpack(fresh,bad,{},person,actions),/digest/);
  assert.throws(() => get(fresh,"env","python"),/no env type/);
  unpack(fresh,pack,{},person,actions);
  assert.equal(get(fresh,"env","report").digest,type.digest);
  assert.equal(get(fresh,"env","report").starts,type.starts);
  add(fresh,{ ...command, rules:{ setup:"new" } });
  assert.throws(() => unpack(fresh,pack,{},person,actions),/already.*rules\.setup.*--prefix/);
  unpack(fresh,pack,{ prefix:"x-" },person,actions);
  assert.deepEqual(get(fresh,"env","x-report").take("setup"),["setup","report"]);
  assert.equal(get(fresh,"env","x-report").is("x-python"),true);
});

test("S94 actual local consent requires a fresh preview and follows executable content, not prose", t => {
  const h = setup(t);
  add(h,command);
  const args = { type:"env/python" };
  const first = allow(h,args,person);
  assert.deepEqual(first.actions.setup,["setup"]);
  assert.throws(() => allow(h,args,{ ...person,name:"bot" }),/person/);
  add(h,{ ...command, rules:{ ...command.rules, vars:["LABEL=1"] } });
  assert.throws(() => allow(h,{ ...args,...first },person),/changed/);
  const fresh = allow(h,args,person);
  allow(h,{ ...args,...fresh },person);
  const t2 = get(h,"env","python");
  assert.equal(allowed(h,"user",t2.starts),true);
  add(h,{ ...t2.body, about:"new words" });
  assert.equal(get(h,"env","python").starts,t2.starts);
  const no = allow(h,{ ...args,no:true },person);
  allow(h,{ ...args,no:true,...no },person);
  assert.equal(allowed(h,"user",t2.starts),false);
  assert.throws(() => allow(h,{ ...args,...fresh },person),/changed/);
});
