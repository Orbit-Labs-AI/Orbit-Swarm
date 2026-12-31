import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { hash } from "node:crypto";
import { kernel } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { local } from "../core/rights.mjs";
import { routes } from "../core/requests.mjs";
import { start as startProof } from "../modules/check.mjs";
import { sheet } from "../modules/check/sheet.mjs";
import { addTask } from "../modules/task.mjs";

function listen(hub, caller) {
  const handler = routes(hub, {});
  const server = http.createServer((req, res) => handler(req, res, caller));
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
    url: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise(r => server.close(r))
  })));
}

test("C9 check.judge --file accepts HTTP-uploaded binary evidence in an isolated zone", async t => {
  const h = kernel(t);
  openZone(h, "core");
  openZone(h, "iso", { isolated: true });
  const srv = await listen(h, local);
  t.after(() => srv.close());

  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const d = hash("sha256", payload, "hex");
  const put = await fetch(srv.url + "/object/sha256:" + d, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(payload.length) },
    body: payload
  });
  assert.ok([200, 201].includes(put.status), "PUT /object should succeed: " + put.status);


  const tCore = addTask(h, { zone: "core", title: "Control check" }, "user");
  const sCore = sheet(h, ["clear: Output matches (person user)"], { zone: "core", caller: local });
  const pCore = startProof(h, {
    zone: "core", person: "user", by: "writer", about: "task/T" + tCore.number, kind: "real",
    subject: { kind: "entry", place: "core:/a.md", version: 1, digest: "d1" }, sheet: sCore
  });
  const okRes = await fetch(srv.url + "/do/check.judge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: "judge-core-1",
      args: { what: "P" + pCore, name: "clear", result: "pass", text: "Verified screenshot in core",
        file: [{ name: "shot.png", bytes: payload.length, digest: "sha256:" + d }] }
    })
  });
  assert.equal(okRes.status, 200, "control in non-isolated zone should succeed: " + await okRes.clone().text());


  const tIso = addTask(h, { zone: "iso", title: "Isolated check" }, "user");
  const sIso = sheet(h, ["clear: Output matches (person user)"], { zone: "iso", caller: local });
  const pIso = startProof(h, {
    zone: "iso", person: "user", by: "writer", about: "task/T" + tIso.number, kind: "real",
    subject: { kind: "entry", place: "iso:/a.md", version: 1, digest: "d1" }, sheet: sIso
  });
  const res = await fetch(srv.url + "/do/check.judge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: "judge-iso-1",
      args: { what: "P" + pIso, name: "clear", result: "pass", text: "Verified screenshot in iso",
        file: [{ name: "shot.png", bytes: payload.length, digest: "sha256:" + d }] }
    })
  });
  const body = await res.text();
  assert.equal(res.status, 200, "check.judge with HTTP-uploaded binary file in isolated zone failed: " + res.status + " " + body);
});

test("C10 run.show --log allows a non-owner member to read their own zone-less private run log", async t => {
  const h = kernel(t);
  openZone(h, "core");
  h.tables.person.add({ id: "alice", salt: "s", state: "open", at: h.now() });
  h.tables.granted.add({ person: "alice", zone: "core", level: 3, by: "user", at: h.now() });
  const alice = { name: "alice", person: "alice", trust: "member" };

  const logDigest = await h.objects.put(Buffer.from("private run stdout line 1\n"));
  const runId = h.tables.run.add({
    at: h.now(), command: "echo ok", machine: "here", zone: null, person: "alice",
    state: "passed", code: 0, seconds: 0.1, log: logDigest
  });

  const meta = await h.read("run", { id: "R" + runId }, alice);
  assert.equal(meta.id, runId);

  const withLog = await h.read("run", { id: "R" + runId, log: true }, alice);
  assert.match(withLog.output, /private run stdout line 1/);
  h.tables.person.add({ id: "bob", salt: "s", state: "open", at: h.now() });
  h.tables.granted.add({ person: "bob", zone: "core", level: 3, by: "user", at: h.now() });
  await assert.rejects(async () => h.read("run", { id: "R" + runId, log: true },
    { name: "bob", person: "bob", trust: "member" }), /no such|not found|there is no/i);
});

test("C10 run.list uses list formatting and --page continuation under --room", async t => {
  const h = kernel(t);
  openZone(h, "core");
  for (let i = 1; i <= 12; i++) {
    h.tables.run.add({
      at: h.now() + i, command: "node --test suite-" + i, label: "suite-label-long-name-" + i,
      machine: "here", zone: "core", person: "user", state: "passed", code: 0, seconds: 1.5, passed: i, failed: 0
    });
  }
  const srv = await listen(h, local);
  t.after(() => srv.close());

  const res = await fetch(srv.url + "/do/run.list", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ args: { zone: "core" }, form: { as: "words", room: 100 } })
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.text, /--page /);
  const first = h.read("runs", { zone: "core", limit: 3 }, local);
  const second = h.read("runs", { zone: "core", limit: 3, page: first.page }, local);
  assert.deepEqual(first.rows.map(r => r.id), [12, 11, 10]);
  assert.deepEqual(second.rows.map(r => r.id), [9, 8, 7]);
});

test("C10 run.list rejects non-numeric --page instead of silently returning [] via NaN", async t => {
  const h = kernel(t);
  openZone(h, "core");
  h.tables.run.add({
    at: h.now(), command: "node --test", machine: "here", zone: "core", person: "user",
    state: "passed", code: 0, seconds: 0.2, passed: 1, failed: 0
  });
  await assert.rejects(
    async () => h.read("runs", { zone: "core", page: "not-a-number" }, local),
    /page|invalid|usage/i,
    "non-numeric --page silently returned empty list instead of failing"
  );
});
