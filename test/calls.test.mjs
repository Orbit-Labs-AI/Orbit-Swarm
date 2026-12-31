import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { batch, plan, repeat } from "../core/calls.mjs";

const functions = ["task.add", "say"].map(name => ({ name, kind: "verb", args: [], preview: true }));
functions.push({ name: "issue", issues: true, aka: ["give"] }, { name: "touch", final: true },
  { name: "secret", secret: true }, { name: "run", waits: true }, { name: "batch" }, { name: "update", offline: true });
const order = {
  key: "op", calls: [
    { do: "task.add", as: "fix", args: { title: "Fix this" } },
    { do: "say", args: { task: "$fix", text: "@ben $fix is new; $$fix and $5" } }
  ]
};
function fixture() {
  const completed = new Map(), written = [], checked = [];
  const service = {
    functions,
    commit(options, run) {
      const scope = JSON.stringify([options.device, options.caller, options.key]);
      const found = completed.get(scope);
      if (found) {
        if (found.call !== options.call) throw Object.assign(Error("different arguments"), { code: "again" });
        return found.value;
      }
      const before = written.length;
      try {
        const value = run();
        if (options.dry) written.length = before;
        else completed.set(scope, { call: options.call, value });
        return value;
      } catch (error) { written.length = before; throw error; }
    },
    run(fn, given, atomic) {
      checked.push(fn.name);
      const act = () => {
        written.push(given.args);
        return { id: fn.name === "say" ? 61 : "T12 --not-an-option" };
      };
      return atomic ? act() : service.commit(given, act);
    },
    home: () => "here", device: "laptop", caller: "cora",
    async request(body) { return batch(service, body); }
  };
  return { service, completed, written, checked };
}

test("J4 a retry binds even the unfinished suffix, then reconstructs IDs without parsing them as options", async () => {
  const { service, written, checked } = fixture(), dispatch = service.run;
  service.run = (fn, ...rest) => {
    if (fn.name === "say") throw Error("disconnected");
    return dispatch(fn, ...rest);
  };
  await assert.rejects(service.request(order), e => e.line === 2 && e.rows.length === 1);
  assert.equal(written.length, 1);
  const changed = structuredClone(order);
  changed.calls[1].args.text = "different";
  await assert.rejects(service.request(changed), { code: "again" });
  service.run = dispatch;
  const result = await service.request(order);
  assert.equal(result.rows[1].id, 61);
  assert.equal(written.length, 2);
  assert.equal(written[1].text, "@ben T12 --not-an-option is new; $fix and $5");
  assert.deepEqual(checked, ["task.add", "task.add", "say"]);
  service.caller = "ada";
  await service.request(order);
  assert.equal(written.length, 4);
});

test("J4 atomic home checks use the resulting handle, not the reference name", async () => {
  const { service, written } = fixture();
  service.home = (fn, args) => fn.name === "task.add" || args.task === "T12 --not-an-option" ? "core" : null;
  await service.request({ ...order, together: true });
  assert.equal(written.length, 2);
});

test("J4 atomic changes roll back and a repeated hold keeps just one separate case", async () => {
  const { service, written } = fixture(), dispatch = service.run;
  let cases = 0;
  service.run = (fn, ...rest) => {
    if (fn.name === "say") throw Object.assign(Error("held"), { held: { answer: { action: "hold" } } });
    return dispatch(fn, ...rest);
  };
  service.quarantine = () => ++cases;
  const together = { ...order, together: true };
  for (let i = 0; i < 2; i++) await assert.rejects(service.request(together), e => e.case === "held" && e.line === 2 && e.id === 1);
  assert.deepEqual(written, []);
  assert.equal(cases, 1);
  await assert.rejects(service.request({ ...together, dry: true }), e => e.case === "held");
  assert.equal(cases, 1);
});

test("J4 batch preflight excludes every forbidden alias and unresolved or unsafe reference before execution", async () => {
  const { service, written } = fixture();
  for (const name of ["issue", "give", "touch", "secret", "batch", "update", "unknown"]) {
    await assert.rejects(service.request({ ...order, calls: [...order.calls, { do: name }] }), { code: "usage" });
  }
  assert.throws(() => plan(functions, { ...order, calls: [{ do: "say", args: { text: "$unknown" } }] }), { line: 1 });
  assert.throws(() => plan(functions, { ...order, calls: [order.calls[0], order.calls[0]] }), { line: 2 });
  assert.throws(() => plan(functions, { ...order, together: true, calls: [{ do: "run" }] }), { code: "usage" });
  assert.throws(() => plan(functions, { ...order, calls: Array(101).fill({ do: "say" }) }), { code: "usage" });
  assert.throws(() => plan(functions, { ...order, calls: [{ do: "say", args: { text: "x".repeat(1024 ** 2) } }] }), { code: "large" });
  service.home = fn => fn.name;
  await assert.rejects(service.request({ ...order, together: true }), { code: "usage" });
  assert.deepEqual(written, []);
});

test("S128 dry runs have no saved answer or change; S129 fourth identical read suggests waiting", async () => {
  const { service, written, completed } = fixture();
  const reply = await service.request({ ...order, together: true, dry: true });
  assert.equal(reply.rows.length, 2);
  assert.equal(written.length, 0);
  assert.equal(completed.size, 0);
  const history = new Map();
  for (let i = 0; i < 3; i++) assert.equal(repeat(history, "cora", "task.list", {}, { rows: [] }, i), false);
  assert.equal(repeat(history, "ada", "task.list", {}, { rows: [] }, 3), false);
  assert.equal(repeat(history, "cora", "task.list", {}, { rows: [] }, 3), true);
  assert.equal(repeat(history, "cora", "task.list", {}, { rows: [] }, 600004), false);
});
