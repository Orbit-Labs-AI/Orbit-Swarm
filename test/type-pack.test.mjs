import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { board, get, reconcileTypes, remapReturningItem, types } from "../modules/type.mjs";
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

test("Exchange dual-leader split reconciles conflicting versions into dropped numbers, remaps ancestry, cross-board deps and items, and quarantines unresolved identities", t => {
  const mk = () => {
    const h = setup(t);
    for (const z of ["core", "blue", "core.sub"]) h.store.run("INSERT OR IGNORE INTO zone(id,title,state,opened) VALUES (?,?,'open',1)", z, z);
    board(h, "task", {
      builtins: [{ board: "task", id: "build", title: "Build", about: "Build work", differs: "Base task" }],
      keys: { env: { type: "one", order: "kin", kin: "env", value: "clean", about: "execution environment" } }
    });
    board(h, "message", {
      builtins: [{ board: "message", id: "question", title: "Question", about: "Ask", differs: "Base question" }],
      keys: { due: { type: "span", order: "less", max: 86_400_000, about: "deadline" } }
    });
    types.ready(h);
    return h;
  };
  const hubA = mk(), hubB = mk();
  const addOn = (h, file, zone = "core") => h.tx(() => actions.add(h, file, { zone }, person));

  // Shared pre-split v1 of standup on both hubs.
  const standupV1 = { board: "message", id: "standup", base: "question", title: "Standup", about: "Daily check", differs: "Short sync", rules: { due: "4h" } };
  addOn(hubA, standupV1);
  addOn(hubB, standupV1);

  // Split apart: both leaders create v2 of core:standup with DIFFERENT meanings,
  // different core:python@1 environments, identical core:shared-note@1, and independent sibling blue:standup@1.
  const standupV2A = { ...standupV1, about: "From leader A", rules: { due: "2h" } };
  const standupV2B = { ...standupV1, about: "From leader B", rules: { due: "3h" } };
  addOn(hubA, standupV2A);
  addOn(hubB, standupV2B);

  const childA = { board: "message", id: "eng-standup", base: "standup", title: "Eng Standup", about: "Sub of A v2", differs: "Stricter", rules: { due: "1h" } };
  addOn(hubA, childA);

  const envA = { ...command, id: "py", about: "Env from A", rules: { setup: "setup-a", vars: ["LANG"] } };
  const envB = { ...command, id: "py", about: "Env from B", rules: { setup: "setup-b", vars: ["LANG"] } };
  addOn(hubA, envA);
  addOn(hubB, envB);

  // Cross-board dependency on Hub A: task/core:deploy@1 pins env/core:py@1 (Env from A).
  const deployA = { board: "task", id: "deploy", base: "build", title: "Deploy", about: "Uses py A", differs: "Runs in py A", rules: { env: "py" } };
  addOn(hubA, deployA);

  // Identical definition on both hubs (created on different version numbers after an extra revision on B).
  const sameDef = { board: "message", id: "ping", base: "question", title: "Ping", about: "Same everywhere", differs: "Quick ping", rules: { due: "1h" } };
  addOn(hubA, sameDef); // v1 on A
  addOn(hubB, { ...sameDef, about: "Earlier B v1" }); // v1 on B
  addOn(hubB, sameDef); // v2 on B matches A's v1 digest

  // Sibling zone blue:standup@1 on A does not collide with core:standup.
  addOn(hubA, { ...standupV1, about: "Blue sibling" }, "blue");

  const digestV2A = get(hubA, "message", "core:standup", 2).digest;
  const digestV2B = get(hubB, "message", "core:standup", 2).digest;
  const digestEnvA = get(hubA, "env", "core:py", 1).digest;
  const digestEnvB = get(hubB, "env", "core:py", 1).digest;
  const digestChildA = get(hubA, "message", "core:eng-standup", 1).digest;
  const digestDeployA = get(hubA, "task", "core:deploy", 1).digest;
  assert.notEqual(digestV2A, digestV2B);
  assert.notEqual(digestEnvA, digestEnvB);

  // Collect returning custom rows from Hub A (plus a tampered row and an orphaned-parent row).
  const rowsFromA = hubA.store.all("SELECT * FROM type WHERE [by] != 'program'");
  const tampered = { ...rowsFromA.find(r => r.id === "standup" && r.version === 2 && r.scope === "core"), id: "tampered", digest: "sha256:bad" };
  const badParent = { ...rowsFromA.find(r => r.id === "eng-standup"), id: "orphan", parentDigest: "sha256:wrong-parent" };

  const out = reconcileTypes(hubB, [...rowsFromA, tampered, badParent], { origin: "hub-a" });

  // 1. Conflicting core:standup@2 gets fresh dropped v3; Hub B's v2 stays valid & untouched.
  assert.equal(out.map.get("message/core:standup@2")?.to, 3);
  assert.equal(out.map.get("message/core:standup@2")?.status, "remapped");
  assert.equal(get(hubB, "message", "core:standup").v, 2);
  assert.equal(get(hubB, "message", "core:standup", 2).digest, digestV2B);
  assert.equal(get(hubB, "message", "core:standup", 3).digest, digestV2A);
  assert.equal(hubB.store.value("SELECT state FROM type WHERE board='message' AND scope='core' AND id='standup' AND version=3"), "dropped");

  // 2. Subtype core:eng-standup@1 remapped its parent from v2 -> v3 and resolves with exact digest.
  const childOnB = get(hubB, "message", "core:eng-standup", 1);
  assert.equal(childOnB.digest, digestChildA);
  assert.equal(childOnB.parent.v, 3);
  assert.equal(childOnB.parent.digest, digestV2A);

  // 3. Cross-board dependency: env/core:py@1 remapped to v2 (dropped); task/core:deploy@1 remapped dep pin -> core:py@2.
  assert.equal(out.map.get("env/core:py@1")?.to, 2);
  assert.equal(get(hubB, "env", "core:py", 1).digest, digestEnvB);
  assert.equal(get(hubB, "env", "core:py", 2).digest, digestEnvA);
  const deployOnB = get(hubB, "task", "core:deploy", 1);
  assert.equal(deployOnB.digest, digestDeployA);
  assert.equal(deployOnB.rules.env.pin, "core:py@2");
  assert.equal(deployOnB.rules.env.digest, digestEnvA);

  // 4. Identical core:ping@1 on A deduplicates into existing core:ping@2 on B (no v3 created).
  assert.equal(out.map.get("message/core:ping@1")?.to, 2);
  assert.equal(out.map.get("message/core:ping@1")?.status, "dedup");
  assert.equal(hubB.store.value("SELECT count(*) FROM type WHERE board='message' AND scope='core' AND id='ping'"), 2);

  // 5. Sibling zone blue:standup@1 stays @1 valid without affecting core:standup.
  assert.equal(get(hubB, "message", "blue:standup").v, 1);
  assert.equal(get(hubB, "message", "blue:standup").about, "Blue sibling");

  // 6. Returning items remap cleanly BEFORE lookup, including nested task check/env pins.
  const msgRemapped = remapReturningItem(hubB, "message", { kind: "core:standup", v: 2, zone: "core" }, out);
  assert.equal(msgRemapped.ok, true);
  assert.equal(msgRemapped.row.v, 3);
  const taskRemapped = remapReturningItem(hubB, "task", {
    kind: "core:deploy", zone: "core",
    spec: { v: 1, sheet: { conditions: [{ env: "env/core:py@1" }] } }
  }, out);
  assert.equal(taskRemapped.ok, true);
  assert.equal(taskRemapped.row.spec.sheet.conditions[0].env, "env/core:py@2");

  // 7. Unresolved / tampered / digest-mismatched types and items are quarantined, never executed on local v2.
  assert.ok(out.quarantined.has("message/core:tampered@2"));
  assert.ok(out.quarantined.has("message/core:orphan@1"));
  assert.equal(remapReturningItem(hubB, "message", { kind: "core:tampered", v: 2, zone: "core" }, out).quarantine, true);
  assert.equal(remapReturningItem(hubB, "message", { kind: "core:orphan", v: 1, zone: "core" }, out).quarantine, true);
  assert.equal(remapReturningItem(hubB, "message", { kind: "core:standup", v: 2, zone: "core" }, undefined, { digest: digestV2A }).quarantine, true);
  assert.equal(remapReturningItem(hubB, "message", { kind: "core:unknown", v: 1, zone: "core" }, out).quarantine, true);

  // 8. Re-running reconciliation on the same returning rows is idempotent (no extra versions allocated).
  const countBefore = hubB.store.value("SELECT count(*) FROM type");
  const again = reconcileTypes(hubB, rowsFromA, { origin: "hub-a" });
  assert.equal(hubB.store.value("SELECT count(*) FROM type"), countBefore);
  assert.equal(again.map.get("message/core:standup@2")?.to, 3);
  assert.equal(again.map.get("env/core:py@1")?.to, 2);
});

test("F-08 type pack topologically sorts base and kin dependencies and rejects cycles with zero partial install", t => {
  const mk = () => {
    const h = setup(t);
    board(h, "task", {
      builtins: [{ board: "task", id: "build", title: "Build", about: "Build work", differs: "Base task" }],
      keys: { env: { type: "one", order: "kin", kin: "env", value: "clean", about: "execution environment" } }
    });
    types.ready(h);
    return h;
  };
  const src = mk(), dst = mk();
  add(src, command);
  add(src, job);
  const deploy = { board: "task", id: "deploy", base: "build", title: "Deploy", about: "Runs in report env", differs: "Uses report", rules: { env: "report" } };
  add(src, deploy);
  const pack = collect(src, get(src, "task", "deploy"));
  assert.deepEqual(pack.types.map(x => x.board + "/" + x.id), ["env/python", "env/report", "task/deploy"]);

  // Reverse the pack order so dependents precede both base and kin dependencies
  const reversed = { ...structuredClone(pack), types: [...pack.types].reverse() };
  const installed = unpack(dst, reversed, {}, person, actions);
  assert.deepEqual(installed.types.map(r => r.board + "/" + r.id), ["env/python", "env/report", "task/deploy"]);
  assert.equal(get(dst, "task", "deploy").rules.env.value, "report");
  assert.equal(get(dst, "env", "report").is("python"), true);

  // Self-cycle and 2-node cycle are rejected with usage error and leave zero rows installed
  const dstCycle = mk();
  const selfCycle = {
    format: 1, pack: "env/loop", at: 1,
    types: [{ ...command, id: "loop", base: "loop" }],
    digests: { "env/loop": "sha256:aaa" }
  };
  assert.throws(() => unpack(dstCycle, selfCycle, {}, person, actions), err => err.code === "usage" && /cycle/i.test(err.message));

  const twoCycle = {
    format: 1, pack: "env/a", at: 1,
    types: [
      { ...command, id: "a", base: "b" },
      { ...command, id: "b", base: "a" }
    ],
    digests: { "env/a": "sha256:aaa", "env/b": "sha256:bbb" }
  };
  assert.throws(() => unpack(dstCycle, twoCycle, {}, person, actions), err => err.code === "usage" && /cycle/i.test(err.message));
  assert.equal(dstCycle.store.value("SELECT count(*) FROM type WHERE [by] != 'program'"), 0);
});

test("F-08 differing built-in base explains difference, re-runs examples against local base, and rolls back whole pack on failure", t => {
  const mkMessage = (maxDue, baseCheck) => {
    const h = kernel(t);
    h.use(types);
    h.store.declare(consentSQL);
    board(h, "message", {
      builtins: [{
        board: "message", id: "question", title: "Question", about: "Ask", differs: "Base question",
        rules: { due: { value: "1h", max: maxDue }, ...(baseCheck && { check: baseCheck }) }
      }],
      keys: {
        due: { type: "span", order: "less", max: 86_400_000, about: "deadline" },
        check: { type: "rule", order: "and", gives: "flag", about: "must hold" }
      },
      facts: { got: "number", need: "number" }
    });
    types.ready(h);
    return h;
  };
  const src = mkMessage("24h", "need >= 1");
  const dstCompatible = mkMessage("8h", "need >= 1");
  const dstStricterCase = mkMessage("8h", "need >= 3");

  const standup = {
    board: "message", id: "standup", base: "question", title: "Standup", about: "Daily check", differs: "2h deadline",
    rules: { due: "2h", check: "got >= need" },
    cases: [
      { say: "enough replies", facts: { got: 2, need: 2 }, then: { check: true } },
      { say: "waiting", facts: { got: 1, need: 2 }, then: { check: false } }
    ]
  };
  const child = {
    board: "message", id: "eng-standup", base: "standup", title: "Eng standup", about: "Stricter", differs: "1h",
    rules: { due: "1h" }
  };
  add(src, standup);
  add(src, child);
  const pack = collect(src, get(src, "message", "eng-standup"));

  // Compatible local built-in base (max 8h >= 2h, need >= 1): succeeds, reports baseDiffs & notes, examples re-checked
  const res = unpack(dstCompatible, pack, {}, person, actions);
  assert.equal(res.types.length, 2);
  assert.deepEqual(res.types.map(r => r.state), ["valid", "valid"]);
  assert.equal(res.baseDiffs.length, 1);
  assert.equal(res.baseDiffs[0].type, "message/question");
  assert.notEqual(res.baseDiffs[0].packDigest, res.baseDiffs[0].localDigest);
  assert.ok(res.notes[0].includes("message/question"));

  // Stricter local built-in base (need >= 3) breaks standup's "enough replies" case (need: 2): rejects & rolls back whole pack
  assert.throws(() => unpack(dstStricterCase, pack, {}, person, actions), /enough replies/i);
  assert.equal(dstStricterCase.store.value("SELECT count(*) FROM type WHERE [by] != 'program'"), 0);
});

test("F-08 non-lead caller imports multi-type pack into local proposed approval state without carrying remote consent", t => {
  const hSrc = setup(t);
  add(hSrc, command);
  add(hSrc, job);
  const pack = collect(hSrc, get(hSrc, "env", "report"));

  const hDst = setup(t);
  hDst.store.run("INSERT OR IGNORE INTO zone(id,title,state,opened) VALUES ('core','Core','open',1)");
  const writer = { name: "alice", person: "alice", trust: "member" };
  const lead = { name: "bob", person: "bob", trust: "member" };
  const gatedActions = lifecycle({
    may: (_hub, who, right) => who.person === "bob" ? true : right === "say" || right === "work",
    through: h => h,
    screen: (_, file) => ({ file })
  });

  // Alice (non-lead) imports executable [python, report] pack -> enters local 'proposed' state without rollback!
  const imported = unpack(hDst, pack, { zone: "core" }, writer, gatedActions);
  assert.equal(imported.types.length, 2);
  assert.deepEqual(imported.types.map(r => [r.id, r.state]), [["python", "proposed"], ["report", "proposed"]]);
  assert.throws(() => get(hDst, "env", "core:python", undefined, { zone: "core" }), /no env type/);

  // Lead (Bob) approves parent then child independently; local consent is NOT carried over from pack
  hDst.tx(() => gatedActions.decide(hDst, { board: "env", scope: "core", id: "python", version: 1 }, true, lead));
  hDst.tx(() => gatedActions.decide(hDst, { board: "env", scope: "core", id: "report", version: 1 }, true, lead));
  const report = get(hDst, "env", "core:report", undefined, { zone: "core" });
  assert.equal(report.is("core:python"), true);
  assert.equal(allowed(hDst, "user", report.starts), false, "consent never transfers with a type pack");
});
