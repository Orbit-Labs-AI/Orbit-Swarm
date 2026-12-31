import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { kick } from "../modules/repo/sync.mjs";
import { bell, checks, github, mark, planPull, poll, readIssue, readPull, reconcileCreate, votes } from "../modules/repo/forge.mjs";
import { enqueue, reserve, result } from "../modules/repo/outbox.mjs";

async function fixture(t) {
  const calls = [], outside = [];
  const pr = { number: 12, title: "work", state: "open", head: { ref: "topic", sha: "a", repo: { full_name: "other/project" } },
    base: { ref: "main", repo: { full_name: "org/project" } }, body: "human", draft: false, user: { login: "other" } };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const path = req.url.replace("/repos/org/project/", "").split("?")[0];
    calls.push({ path, data, method: req.method });
    res.setHeader("Content-Type", "application/json");
    if (req.headers["if-none-match"] === '"latest"') { res.writeHead(304); return res.end(); }
    res.setHeader("ETag", '"latest"');
    const docs = {
      pulls: [pr], "pulls/12": pr, "pulls/12/reviews": [{ id: 1, user: { login: "other" }, commit_id: "a", state: "APPROVED", body: "stranger" }],
      "collaborators/other/permission": { permission: "read" }, "commits/a/status": { statuses: [] }, "commits/a/check-runs": { check_runs: [] },
      "issues/14": { number: 14, title: "outside", body: "message", state: "open", user: { login: "other" } },
      "issues/14/comments": [{ body: "comment", user: { login: "other" } }]
    };
    if (path === "throttle") { res.writeHead(429, { "retry-after": "11" }); return res.end("{}"); }
    if (req.method === "PATCH" && path === "pulls/12") {
      if (req.headers["if-match"] !== '"latest"') { res.writeHead(412); return res.end("{}"); }
      Object.assign(pr, data);
    }
    if (!(path in docs)) { res.writeHead(404); return res.end("{}"); }
    res.end(JSON.stringify(docs[path]));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server, "close"); });
  const request = github("org/project", { endpoint: "http://127.0.0.1:" + server.address().port, now: () => 20 });
  const guard = data => { outside.push(data); return { text: data.text }; };
  return { request, guard, outside, calls, pr };
}

test("G6.1 the newest check run on this exact head supersedes earlier results in either response order", () => {
  const old = { id: 10, name: "ci", head_sha: "current", status: "completed", conclusion: "success" };
  const latest = { ...old, id: 11, conclusion: "failure" };
  for (const runs of [[old, latest], [latest, old]]) {
    assert.deepEqual(checks("current", [], runs), { ci: false, failed: 1 });
    assert.deepEqual(checks("current", [], [...runs, { ...old, id: 12 }]), { ci: true, failed: 0 });
  }
});

test("H1 signed bells only schedule work, conditional reads preserve a 304 and strangers never approve", async t => {
  const { request, guard, outside } = await fixture(t);
  const secret = randomBytes(32), raw = Buffer.from("not a trusted instruction");
  let rings = 0;
  const route = bell(() => secret, () => { rings++; });
  assert.equal(route.proof({}, raw), false);
  const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(route.proof({ "x-hub-signature-256": signature }, Buffer.from("other")), false);
  assert.equal(route.proof({ "x-hub-signature-256": signature }, raw), true);
  assert.equal(route.run({}, {}, raw).status, 202);
  assert.equal(rings, 1);
  const pull = await readPull(request, 12, guard);
  assert.equal(pull.fork, true);
  assert.equal(pull.origin, 0);
  assert.equal(pull.approved, 0);
  assert.equal(pull.ci, null);
  assert.equal((await request("pulls/12", { etag: pull.etag })).status, 304);
  const issue = await readIssue(request, 14, guard);
  assert.equal(issue.origin, 0);
  assert.equal(issue.comments[0].text, "comment");
  assert(outside.length >= 4 && outside.every(value => value.origin === 0));
  const rev = { reviewer: "one", write_access: 1, head: "a", state: "APPROVED" };
  assert.deepEqual(votes("a", [rev, { ...rev, state: "COMMENTED" }]), { approved: 1, refused: 0 });
  assert.equal(votes("a", [rev, { ...rev, state: "DISMISSED" }]).approved, 0);
  assert.equal(votes("b", [rev]).approved, 0);
  assert.equal((await request("throttle")).retry, 11_020);
  assert.equal(poll(0, 1, false), null);
  assert.equal(poll(0, 10, true), 600_000);
});

test("H1 update only the unique marked section on a matching revision; never recreate after lost response", async t => {
  const { request, pr } = await fixture(t);
  const wanted = { task: "T12", head: "a", base: "main", branch: "topic", verdict: "round two", repo: "org/project" };
  pr.head.repo.full_name = wanted.repo;
  pr.body = "before\n" + mark("T12", "round one") + "\nafter";
  const edit = planPull(wanted, { ...pr, etag: '"latest"' }, true);
  const updated = await request(edit.path, edit);
  assert.equal(updated.data.body, "before\n" + mark("T12", "round two") + "\nafter");
  assert.equal(planPull(wanted, { ...pr, body: "no markers" }, true).path, "issues/12/comments");
  assert.equal(planPull(wanted, { ...pr, body: pr.body.repeat(2) }, true).path, "issues/12/comments");
  assert.equal(planPull({ ...wanted, head: "b" }, pr, true).state, "stale");
  assert.equal(reconcileCreate(wanted, [pr]).number, 12);
  assert.equal(reconcileCreate(wanted, []).state, "uncertain");
  assert.equal(reconcileCreate(wanted, [pr, pr]).state, "uncertain");
});

test("H1 the signed raw route only rings after approval and a lost create reconciles without another write", async t => {
  const { pr, calls, request } = await fixture(t);
  const hub = kernel(t), repo = hub.modules.repo;
  openZone(hub, "core");
  const config = { id: "core/default", name: "default", store_id: "a".repeat(64), zone: "core", base: "main",
    updated: 1, remote: "org/project", hook_secret: "bell", remote_host: "here" };
  hub.tables.repo.add(config);
  const timers = new Map();
  hub.later = (id, at, fn) => { if (fn) timers.set(id, fn); else timers.delete(id); };
  const secret = randomBytes(32);
  const off = repo.connect(hub, "here", { request, webhook: async () => secret });
  t.after(off);
  const raw = Buffer.from("untrusted");
  const route = repo.routes["POST /hook/github"];
  assert.equal(await route.proof({}, raw), false);
  assert.equal(route.run(hub, {}, raw).status, 404);
  const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(await route.proof({ "x-hub-signature-256": signature }, raw), true);
  assert.equal(route.run(hub, {}, raw).status, 202);
  assert.equal(route.run(hub, {}, raw).status, 404);
  assert.equal(calls.length, 0);
  const payload = { task: "T12", title: "work", verdict: "pass", branch: "topic", head: "a", base: "main", repo: "org/project" };
  pr.head.repo.full_name = payload.repo;
  pr.body = mark(payload.task, payload.verdict);
  pr.html_url = "https://example.invalid/12";
  const id = hub.tables.forge_outbox.add({ key: "lost", op: "pull", repo: config.id, state: "sending", host: "here", sent: 0, at: 0, next_at: 0, payload });
  kick(hub, config, false, true);
  await timers.get("forge/here")();
  assert.equal(hub.tables.forge_outbox.get(id).state, "done");
  assert.equal(hub.tables.pull.get("core/default#12").head, "a");
  assert(calls.length > 0 && calls.every(r => r.method === "GET"));
});

test("H1 a definite sign-in refusal parks a write until its owner asks to retry", async t => {
  const h = kernel(t), timers = new Map();
  openZone(h, "core");
  h.later = (key, at, run) => run ? timers.set(key, run) : timers.delete(key);
  const row = { id: "core/default", name: "default", store_id: "a".repeat(64), zone: "core", base: "main",
    updated: 1, remote: "org/project", remote_host: "here" };
  h.tables.repo.add(row);
  const off = h.modules.repo.connect(h, "here", { request: async () => ({ status: 401 }), approve: async () => true });
  t.after(off);
  h.modules.repo.start(h);
  const id = h.tables.forge_outbox.add({ key: "publish", op: "issue", repo: row.id, state: "queued",
    host: "here", at: 0, next_at: 0, payload: { task: "T1", title: "work", verdict: "pass" } });
  kick(h, row);
  await timers.get("forge/here")();
  assert.equal(h.tables.forge_outbox.get(id).state, "signin");
  assert.equal(h.events.count("kind='hub.fault'"), 0);
  const notice = h.tables.notice.first("WHERE type='signin' AND state='open'");
  h.modules.human.settleNotice(h, notice.id, { choice: "done", rev: notice.rev },
    { name: "user", role: "user", person: "user", trust: "own", proof: "device", final: true });
  assert.equal(h.tables.forge_outbox.get(id).state, "queued");
  await h.modules.repo.stop(h);
});

test("H1 keyed host outbox serializes writes, honors retry limits and does not retry an ambiguous create", () => {
  const rows = [];
  const one = enqueue(rows, { key: "one", host: "box", op: "pull", payload: {} }, 0);
  assert.equal(enqueue(rows, { ...one }, 0), one);
  enqueue(rows, { key: "two", host: "box", op: "close", payload: {} }, 0);
  assert.equal(reserve(rows, "box", 0).key, "one");
  assert.equal(reserve(rows, "box", 5000), null);
  result(one, { status: 429, retry: 10_000 }, 0);
  assert.equal(reserve(rows, "box", 9999), null);
  assert.equal(reserve(rows, "box", 10_000).key, "one");
  result(one, { status: 0 }, 10_000);
  assert.equal(one.state, "uncertain");
  assert.equal(reserve(rows, "box", 10_999), null);
  assert.equal(reserve(rows, "box", 11_000).key, "two");
});

test("github('') requests /repos/<owner>/<repo> without trailing slash (GitHub API returns 404 on trailing slash)", async t => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/repos/org/project") return res.end(JSON.stringify({ default_branch: "main" }));
    res.writeHead(404);
    res.end(JSON.stringify({ message: "Not Found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.close(); await once(server, "close"); });
  const request = github("org/project", { endpoint: "http://127.0.0.1:" + server.address().port });
  const reply = await request("");
  assert.equal(reply.status, 200);
  assert.equal(reply.data.default_branch, "main");
  assert.deepEqual(seen, ["/repos/org/project"]);
});
