import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { answer, digestOf, receive, remote } from "../modules/run/remote.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "receiver-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const from = { end: "home", person: "tester", trust: "swarm" };
  const request = { zone: "z", run: 31, lease: "local:7", epoch: [1, 2], person: "tester", command: "test",
    env: { id: "env/:clean@1", digest: "env" }, read: { id: "check/:exit@1", digest: "reader" },
    needs: { cores: 1, memory: 2, disk: 1, minutes: 1 }, from: 0 };
  const row = { ...request, id: request.lease, node: "local", trace: "home", state: "held", request: { digest: digestOf(request), limit: 60000 },
    takes: { local: request.needs }, ports: [] };
  const objects = new Map();
  const hub = { now: () => 0, live: {}, person: "tester", modules: { resource: { here: () => "local", release: async (hub, id, args) => {
    assert.equal(id, row.id);
    assert.equal(args.clean, true);
    row.state = "ended";
  } } },
    tables: { lease: { get: () => row } }, objects: { async put(bytes) { const id = "id" + objects.size; objects.set(id, bytes); return id; }, get: id => objects.get(id) } };
  return { hub, from, request, row, root };
}

test("C10 one signed lease, one execution, replay from the redacted byte offset and fence stale stops", async t => {
  const { hub, from, request, row, root } = fixture(t);
  let runs = 0;
  const work = async (_, req, hooks) => {
    runs++;
    hooks.phase({ state: "running", holds: { files: "kept" } });
    hooks.tell({ stdout: Buffer.from("äbc").toString("base64") });
    return { state: "passed", code: 0, seconds: 1, output: "äbc" };
  };
  const call = (data, who = from) => Array.fromAsync(answer(hub, data, who, undefined, work, root));
  const first = await call(request);
  assert.equal(first.at(-1).code, 0);
  assert.equal(row.state, "ended");
  assert.equal(first.find(r => r.out).at, 4);
  const again = await call({ ...request, from: 2 });
  assert.equal(Buffer.from(again.find(r => r.out).out, "base64").toString(), "bc");
  await assert.rejects(call({ ...request, command: "different" }), /request|lease/);
  await assert.rejects(call(request, { ...from, trust: "member" }), /lease/);
  await assert.rejects(call({ stop: 31, lease: row.id, epoch: [1, 1] }), /lease/);
  assert.equal(runs, 1);
});

test("C10 receiving a repeated chunk never duplicates bytes; gaps and stale epochs cannot finish a current run", async t => {
  const { request, root } = fixture(t);
  const frame = { out: Buffer.from("ab").toString("base64"), at: 2 };
  const terminal = { code: 0, epoch: request.epoch, lease: request.lease, run: request.run };
  const get = rows => receive(rows, request, {}, root);
  assert.equal((await get([frame, frame, terminal])).output, "ab");
  await assert.rejects(get([{ ...frame, at: 7 }, terminal]), /gap/);
  await assert.rejects(get([{ ...terminal, epoch: [1, 3] }]), /stale/);
  await assert.rejects(get([terminal, terminal]), /terminal/);
});

test("C10 a finished gapped receipt can resume past its retained prefix without another execution", async t => {
  const { hub, from, request, root } = fixture(t);
  const work = async () => ({ code: 0, seconds: 1, output: "short" });
  await Array.fromAsync(answer(hub, request, from, undefined, work, root));
  const file = path.join(root, fs.readdirSync(root)[0]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  saved.terminal.gap = true;
  fs.writeFileSync(file, JSON.stringify(saved));
  const rows = await Array.fromAsync(answer(hub, { ...request, from: 100 }, from, undefined, assert.fail, root));
  assert.equal(rows.at(-1).code, 0);
  assert.equal(rows.at(-1).gap, true);
});

test("C10 a gapped stop acknowledgement cannot replace the original abort reason", async t => {
  const { hub, request } = fixture(t), controller = new AbortController();
  hub.ask = async (_, kind, body) => (async function* () {
    if (body.stop) {
      yield { why: "stopped", run: request.run, lease: request.lease, epoch: request.epoch, gap: true };
      return;
    }
    yield { state: "running" };
    controller.abort(Error("user cancelled"));
    throw controller.signal.reason;
  })();
  await assert.rejects(remote(hub, { machine: "other", lease: request.lease }, request, { signal: controller.signal }), /user cancelled/);
});
