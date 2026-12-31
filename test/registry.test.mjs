import "./home.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { board, get, list, types } from "../modules/type.mjs";
import { build } from "../modules/type/registry.mjs";
import { check } from "../modules/type/fields.mjs";
import { kernel } from "./kernel.mjs";

test("Y2 build with readers keeps percentage count preset dynamic for later fills", () => {
  const hub = {};
  board(hub, "m", { keys: {} });
  const vote = build(hub, {
    board: "m", id: "vote", title: "Vote", about: "a", differs: "d",
    fields: { need: { type: "count", value: "60%", min: 1 } }
  }, undefined, { program: true, readers: 4 });
  assert.equal(vote.fields.need.value, "60%");
  assert.equal(vote.fill({}, { readers: 10 }).need, 6);
});

test("Y2 clock-time preset like 09:00 is not frozen to registration-day epoch ms", () => {
  const hub = {};
  board(hub, "m", { keys: { at: { type: "time", order: "free", about: "when" } } });
  const standup = build(hub, {
    board: "m", id: "standup", title: "Standup", about: "a", differs: "d",
    rules: { at: "09:00" }
  }, undefined, { program: true });
  assert.equal(standup.rules.at.value, "09:00");
});

test("Y2 testPattern measures each external pattern by CPU time independently and list JSON errors carry code content", () => {
  assert.throws(
    () => check({ type: "text", match: ["a*a*a*a*a*a*b"] }, "a".repeat(256) + "!", "note"),
    err => err.code === "content" && /time limit/.test(err.message)
  );
  const ctx = {};
  for (let i = 0; i < 25; i++) {
    assert.equal(check({ type: "text", match: ["[a-z0-9](?:-?[a-z0-9])*"] }, "skill-" + i, "name", {}, ctx), "skill-" + i);
  }
  assert.throws(
    () => check({ type: "list" }, "[bad", "items"),
    err => err.code === "content"
  );
});

test("Y2 S94 starts digest changes when a referenced kin environment version changes", () => {
  const hub1 = {}, hub2 = {};
  for (const [h, net] of [[hub1, "none"], [hub2, "open"]]) {
    board(h, "env", {
      keys: { net: { type: "one", choices: ["open", "none"], order: "up", about: "net" } },
      builtins: [{ board: "env", id: "work", title: "Work", about: "a", differs: "d", rules: { net } }]
    });
    board(h, "task", {
      keys: { env: { type: "one", order: "kin", kin: "env", starts: true, about: "env" } }
    });
  }
  const t1 = build(hub1, { board: "task", id: "run", title: "Run", about: "a", differs: "d", rules: { env: "work" } }, undefined, { program: true });
  const t2 = build(hub2, { board: "task", id: "run", title: "Run", about: "a", differs: "d", rules: { env: "work" } }, undefined, { program: true });
  assert.notEqual(t1.starts, t2.starts);
});

const file = (id, more = {}) => ({ board: "review", id, title: id, about: "a check", differs: "its purpose is " + id, ...more });
const base = file("basic", {
  fields: {
    options: { type: "list", each: { type: "text", max: 4 }, min: 1 },
    vote: { type: "one", of: "options" }, note: { type: "text", match: "[a-z]+", fixed: true },
    need: { type: "count", value: "60%", min: 1 }, kind: { type: "one", choices: ["pass","fail"] }
  },
  rules: { holds: "code == 0", unknown: "lost", most: 8, due: { value: "4h" }, done: ["proof: ok"], result: { yes: "code == 0" } }
});
const child = more => file("strict", { base: "basic", ...more });
function setup(files, keys = {}) {
  const hub = {};
  board(hub, "review", { builtins: files, facts: { code: "number", lost: "flag" }, keys: {
    most: { type: "number", order: "less", max: 100, about: "round limit" },
    due: { type: "span", order: "less", max: "1d", about: "time" },
    done: { type: "conditions", order: "adds", about: "conditions" },
    holds: { type: "rule", gives: "flag", order: "and", about: "passes" },
    unknown: { type: "rule", gives: "flag", order: "or", about: "no result" },
    result: { type: "rules", order: "adds", about: "outcome" }, ...keys
  } });
  types.ready(hub);
  return hub;
}

test("B2 C7 board order does not decide inheritance; presets may move inside limits", () => {
  const hub = setup([child({ fields: { options: { each: { max: 3 } } }, rules: { due: "5h", done: ["manual: ok"], holds: "not lost", unknown: "code > 2", result: { yes: "not lost" } } }), base]);
  const type = get(hub, "review", "strict", 1);
  assert.deepEqual(type.chain, [":basic@1",":strict@1"]);
  assert.equal(type.is("basic"), true);
  assert.equal(type.v, 1);
  assert.equal(type.aside, null);
  assert.equal(list(hub, "review").length, 2);
  assert.equal(type.take("due"), 18000000);
  assert.equal(type.take("due", "20m"), 1200000);
  assert.throws(() => type.take("due", "6h"), /due/);
  assert.deepEqual(type.take("done"), ["proof: ok","manual: ok"]);
  assert.equal(type.rule("holds").run({ code: 1, lost: false }), false);
  assert.equal(type.rule("result","yes").run({ code: 0, lost: true }), false);
  assert.equal(type.rule("unknown").run({ code: 3, lost: false }), true);
  assert.equal(type.rule("other"), undefined);
  assert.deepEqual(type.fill({ vote: "a", options: ["a","b"] }, { readers: 4 }), { options: ["a","b"], vote: "a", need: 3, kind: null, note: null });
  assert.throws(() => type.fill({ vote: "a" }, { readers: 4 }), /vote/);
  assert.throws(() => type.fill({ options: ["abcd"] }, { readers: 4 }), /options/);
  assert.equal(get(hub, "review", ":basic@1").fields.options.each.max, 4);
  assert.throws(() => { type.fields.options.each.max = 12; }, TypeError);
  assert.throws(() => get(hub, "review", "strict", 2), /no review type/);
});

test("Order refuses erased limits, invalid presets, unknown names and malformed boards", () => {
  for (const [more, why] of [
    [{ fields: { options: { each: null } } }, /each/],
    [{ fields: { kind: { of: "options" } } }, /choices/],
    [{ fields: { note: { match: ".*" } } }, /fixed/],
    [{ fields: { vote: { of: "vote" } } }, /vote/],
    [{ fields: { bad: { type: "one", of: "missing" } } }, /missing/],
    [{ fields: { count: { type: "text" } } }, /count/],
    [{ fields: { code: { type: "text" } } }, /code/],
    [{ rules: { done: null } }, /done/],
    [{ rules: { most: 9 } }, /most/],
    [{ rules: { most: { max: 7 } } }, /most/],
    [{ rules: { most: { value: 9 } } }, /most/],
    [{ rules: { holds: "cod == 0" } }, /cod.*near: code/],
    [{ rules: { holds: "code == '0'" } }, /compared/],
    [{ rules: { guard: true } }, /guard/],
    [{ rules: { result: { yes: "code" } } }, /expected/],
    [{ base: "ghost" }, /ghost/], [{ format: 2 }, /format/]
  ]) assert.throws(() => setup([base, child(more)]), why, JSON.stringify(more));
  assert.throws(() => setup([base,base]), /basic/);
  assert.throws(() => setup([base], { bad: { type: "number" } }), /bad/);
  assert.throws(() => setup([base, ...Array.from({ length: 5 }, (_, i) => file("c" + i, { base: i ? "c" + (i-1) : "basic" }))]), /five levels/);
});

test("Order fixed keys cannot be loosened by writing the first value as a preset", () => {
  const root = file("basic",{ rules:{ join:{ value:true } } });
  const keys = { join: { type:"flag", order:"fixed", value:false, about:"join continuations" } };
  const t = get(setup([root],keys),"review","basic");
  assert.equal(t.take("join"),true);
  assert.throws(() => t.take("join",false),/fixed/);
  assert.throws(() => setup([root,child({ rules:{join:{value:false}} })],keys),/fixed/);
});
test("Order per-item templates cannot forge the declared cause of a notice", () => {
  const root = file("basic",{ fields:{ what:{ type:"text" } },rules:{ cause:"review:{what}" } });
  const keys = { cause: { type:"template",order:"finer",about:"which review" } };
  const t = get(setup([root],keys),"review","basic");
  assert.throws(() => t.take("cause","other:{what}"),/type/);
});

test("Order random accepted child projections satisfy the parent", () => {
  let seed = 251;
  const draw = n => (seed = (1664525 * seed + 1013904223) >>> 0) % n;
  for (let i = 0; i < 300; i++) {
    const min = draw(10), max = min + draw(10), hub = setup([file("basic", { fields: { cost: { type: "number", min, max } } }),
      child({ fields: { cost: { min: min + draw(max-min+1) }, extra: { type: "flag" } } })]);
    const c = get(hub, "review", "strict"), b = get(hub, "review", "basic");
    for (let cost = c.fields.cost.min; cost <= max; cost++) {
      const data = c.fill({ cost, extra: !!draw(2) });
      assert.equal(b.fill({ cost: data.cost }).cost, cost);
    }
  }
});

test("B2 reply options resolve against item fields and do not alter the base shape", () => {
  const hub = {};
  board(hub, "review", { facts: { replies: { list: { parts: { by: "text" } } } }, keys: {
    reply: { type: "fields", order: "fields", about: "reply" }, closes: { type: "rule", order: "free", gives: "flag", about: "end" }
  }, builtins: [file("basic"), child({ fields: { options: { type: "list" } }, rules: {
    reply: { choice: { type: "one", of: "options", must: true } }, closes: "count(replies.choice,'yes') > 0"
  } })] });
  const t = get(hub, "review", "strict");
  assert.deepEqual(t.reply({ choice: "yes" }, { options: ["yes","no"] }), { choice: "yes" });
  assert.throws(() => t.reply({ choice: "none" }, { options: ["yes","no"] }), /choice/);
  assert.equal(t.rule("closes").run({ replies: [{ choice: "yes" }] }), true);
  assert.throws(() => get(hub, "review", "basic").shape(["replies","choice"]), /choice/);
});

test("S94 environment limits: only a subset of hosts or passthrough names, fixed variables may be added", () => {
  const h = {};
  const make = (id,rules,base) => ({ board:"env", id, title:id, about:id, differs:id, rules, base });
  board(h,"env",{ keys:{
    net:{ type:"one", order:"up", choices:["all","local","none"], value:"none", about:"access" },
    vars:{ type:"list", order:"part", about:"names" }, lfs:{ type:"flag", order:"off", about:"large files" }
  },builtins:[make("work",{net:"all",vars:["LANG","PATH"]})] });
  const root = get(h,"env","work");
  const narrow = (parent,rules) => build(h,make("n"+parent.id,rules,parent.id),parent,{by:"author"});
  const child = narrow(root,{ net:["one","two"], vars:["PATH","LABEL=one"], lfs:false });
  assert.deepEqual(child.take("net"),["one","two"]);
  assert.throws(() => narrow(child,{ net:["new"] }),/net/);
  assert.throws(() => narrow(child,{ net:{value:"all"} }),/net/);
  assert.throws(() => narrow(child,{ vars:["LANG"] }),/vars/);
  assert.throws(() => narrow(child,{ lfs:true }),/lfs/);
  assert.equal(narrow(child,{ net:"local" }).take("net"),"local");
  assert.notEqual(narrow(child,{ vars:["PATH","LABEL=two"] }).starts,child.starts);
});

test("C13 a tag cannot declare an executable rule; its colour remains editable", () => {
  const tag = { ...file("bug"), board: "tag", rules: { colour: "red" } };
  const register = file => {
    const hub = {};
    board(hub, "tag", { builtins: [file], keys: { colour: { type: "one", choices: ["grey","red"], order: "free", about: "colour" } } });
    return get(hub, "tag", "bug");
  };
  assert.equal(register(tag).take("colour"), "red");
  assert.throws(() => register({ ...tag, rules: { closes: "true" } }), /closes/);
});

test("Y2 built-in and stored types bypass pattern time probes and full hub start succeeds under CPU load", { timeout: 15000 }, async t => {
  const hub = {};
  board(hub, "review", { keys: {} });
  const slow = { board: "review", id: "legacy", title: "Legacy", about: "a", differs: "d",
    fields: { code: { type: "text", match: "a*a*a*a*a*a*b" } } };
  const built = build(hub, slow, undefined, { program: true });
  assert.deepEqual(built.fields.code.match, ["a*a*a*a*a*a*b"]);
  const restored = build(hub, { ...slow, id: "stored", base: "legacy" }, built, { stored: true });
  assert.deepEqual(restored.fields.code.match, ["a*a*a*a*a*a*b", "a*a*a*a*a*a*b"]);
  assert.throws(
    () => build(hub, { ...slow, id: "outside", base: "legacy" }, built, { by: "writer" }),
    err => err.code === "content" && /time limit/.test(err.message)
  );

  // Spin busy worker processes beside startup to reproduce wall-clock scheduling pressure.
  const burners = [];
  const killBurners = () => {
    for (const p of burners.splice(0)) {
      if (p.pid) try { process.kill(p.pid, "SIGKILL"); } catch {}
    }
  };
  t.after(killBurners);
  for (let i = 0; i < 6; i++) {
    burners.push(spawn(process.execPath, ["-e", "const end = Date.now() + 8000; let x = 0; while (Date.now() < end) x = (x + 1) | 0;"], { stdio: "ignore" }));
  }
  try {
    const live = kernel(t);
    await live.start();
    assert.deepEqual([...live.resting], [], "no module may rest during startup under CPU load");
    const skill = get(live, "context", "skill");
    assert.equal(skill.fill({ name: "my-skill", description: "Checks patterns" }).name, "my-skill");
    const custom = { board: "context", id: "pattern-check", base: "skill", title: "Pattern Check", about: "a", differs: "d",
      fields: { name: { match: "[a-z0-9-]+" } } };
    const ext = build(live, custom, skill, { scope: "core", by: "writer" });
    assert.equal(ext.fill({ name: "ok-1", description: "Valid" }).name, "ok-1");
    assert.throws(
      () => build(live, { ...custom, id: "bad-pat", fields: { name: { match: "a*a*a*a*a*a*b" } } }, skill, { scope: "core", by: "writer" }),
      err => err.code === "content" && /time limit/.test(err.message)
    );
  } finally {
    killBurners();
  }
});
