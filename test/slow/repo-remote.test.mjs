// Exercises real pack exchange and ref races across a loopback Git server.
import { kernel } from "../kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac, hash } from "node:crypto";
import { add, fixture, git } from "../repo-fixture.mjs";
import { remote } from "../repo-remote.mjs";
import { addTask, move } from "../../modules/task.mjs";
import { openZone } from "../../modules/zone.mjs";
import { credentialHost } from "../../modules/repo/host.mjs";
import { storeOf } from "../../modules/repo/workplace.mjs";

async function setup(t, protect = false) {
  const hub = kernel(t);
  openZone(hub, "core");
  const { root, user, base } = await fixture(t);
  const server = await remote(t, root, user);
  await hub.do("repo.set", { words: ["core"], options: { path: user, remote: "org/project", protected: protect } });
  const config = hub.tables.repo.get("core/default"), store = storeOf(hub, config), uses = [];
  const local = { getSecret: async (h, use) => { uses.push(use); return server.token; } };
  const host = credentialHost(hub, local, server.endpoint);
  const head = add(user, "a", "safe");
  git(store.dir, "fetch", "-q", user, head);
  return { hub, server, user, store, host, config, base, head, uses };
}

test("H1 H2 authorized host publishes only on the expected ref and deletes only an unchanged owned nondefault branch", async t => {
  const { host, server, config, base, head, uses, store } = await setup(t);
  assert.equal(await host.fetch(config), base);
  const data = { branch: "topic", expected_sha: null, head, base: "main", base_sha: base };
  assert.equal(await host.branch(config, data), head);
  assert.equal(git(server.dir, "rev-parse", "topic"), head);
  const branch = { name: "topic", state: "landed", swarm_owned: 1, remote_head: head };
  for (const change of [{ name: "main" }, { fork: 1 }, { swarm_owned: 0 }, { remote_head: base }]) {
    assert.equal(await host.remove(config, { ...branch, ...change }), false);
  }
  server.protected = true;
  assert.equal(await host.remove(config, branch), false);
  server.protected = false;
  server.before = () => git(server.dir, "update-ref", "refs/heads/topic", base, head);
  assert.equal(await host.remove(config, branch), false);
  assert.equal(git(server.dir, "rev-parse", "topic"), base);
  server.before = null;
  git(server.dir, "update-ref", "refs/heads/topic", head, base);
  assert.equal(await host.remove(config, branch), true);
  assert.equal(git(server.dir, "branch", "--list", "topic"), "");
  assert.equal(git(store.dir, "rev-parse", store.ref), base);
  assert(uses.length > 3 && uses.every(u => u.zone === "core" && u.for === "repo/core/default/github"
    && u.digest === hash("sha256", JSON.stringify(["repo", "github", config.id, config.remote_host, config.remote]))));
  const n = uses.length;
  await assert.rejects(async () => host.fetch({ ...config, remote_host: "another" }), /credential host/);
  assert.equal(uses.length, n);
});

test("P6 an authoritative racing writer wins; uncertain and successful outcomes reconcile without another write", async t => {
  const { host, server, config, base, head, user, store } = await setup(t);
  const row = { id: 1, tip: base, made: head, trunk: "main", repo: config.id, expected_sha: base };
  assert.equal((await host.confirm(config, row, "uncertain")).status, "unknown");
  assert.equal((await host.confirm(config, row)).status, "absent");
  git(user, "checkout", "-qb", "competing", base);
  const competing = add(user, "human", "change");
  git(server.dir, "fetch", "-q", user, competing);
  server.before = () => git(server.dir, "update-ref", "refs/heads/main", competing, base);
  assert.equal((await host.advance(config, row)).status, 409);
  assert.equal((await host.confirm(config, row, "refused")).status, "refused");
  assert.equal(git(server.dir, "rev-parse", "main"), competing);
  assert.equal(git(store.dir, "rev-parse", store.ref), base);
  server.before = null;
  git(server.dir, "update-ref", "refs/heads/main", base, competing);
  assert.equal((await host.advance(config, row)).status, 200);
  assert.equal((await host.confirm(config, row, "uncertain")).status, "confirmed");
  assert.equal(server.writes.length, 2);
  await assert.rejects(host.advance(config, { ...row, made: base, expected_sha: head, tip: head }), /fast.forward/);
});

test("P6 protected merges require strict checks on this head and tree; the actual first-parent interval survives a lost reply", async t => {
  const { host, server, config, base, head, store } = await setup(t, true);
  const repo = { full_name: config.remote }, dir = server.dir;
  git(dir, "fetch", "-q", store.dir, head + ":refs/heads/topic");
  const tree = git(dir, "rev-parse", head + "^{tree}");
  const merge = title => git(dir, "commit-tree", tree, "-p", base, "-p", head, "-m", title);
  const candidate = merge("proposed");
  server.merged = merge("actual");
  git(dir, "update-ref", "refs/pull/12/merge", candidate);
  git(dir, "update-ref", "refs/pull/12/head", head);
  const row = { id: 2, repo: config.id, tip: base, expected_sha: base, made: candidate, trunk: "main", protected: true, tree, pull: 12,
    groups: [[{ head, branch: "topic", merge_mode: "merge" }]] };
  server.pr = { number: 12, mergeable: true, mergeable_state: "clean", state: "open", draft: false, merged: false,
    head: { repo, ref: "topic", sha: head }, base: { repo, ref: "main", sha: base }, merge_commit_sha: candidate };
  server.rules = { enforce_admins: { enabled: true }, required_status_checks: { strict: false, contexts: ["suite"] } };
  server.checks = [{ context: "suite", sha: head, state: "success" }];
  assert.equal((await host.confirm(config, row)).gated, false);
  server.rules.required_status_checks.strict = true;
  server.pr.head.repo = { full_name: "fork/project" };
  assert.equal((await host.advance(config, row)).status, 409);
  assert.equal(await host.fork(config, 12, head), head);
  assert.equal(git(store.dir, "rev-parse", "refs/swarm/fork/PR-12"), head);
  server.pr.head.repo = repo;
  server.checks[0].sha = base;
  assert.equal((await host.confirm(config, row)).gated, false);
  server.checks[0].sha = head;
  assert.equal((await host.confirm(config, row)).gated, true);
  assert.equal((await host.advance(config, { ...row, tree: git(dir, "rev-parse", base + "^{tree}") })).status, 409);
  assert.equal((await host.advance(config, row)).status, 200);
  const actual = await host.confirm(config, row, "uncertain");
  assert.equal(actual.status, "confirmed");
  assert.equal(actual.actual, server.merged);
  assert.equal(actual.base, base);
  assert.equal(actual.head, head);
  assert.equal(git(store.dir, "rev-parse", store.ref), base);
  assert.deepEqual(server.writes, ["merge"]);
});

test("H1 a signed fork bell supplies only a number; the authenticated head is pinned without running the fork", async t => {
  const { hub, host, server, config, base, head, store } = await setup(t);
  git(server.dir, "fetch", "-q", store.dir, head + ":refs/pull/12/head");
  server.pr = { number: 12, state: "open", title: "untrusted", body: "content", html_url: "https://example.invalid/12",
    user: { login: "outside" }, head: { repo: { full_name: "outside/project" }, ref: "feature", sha: head },
    base: { repo: { full_name: config.remote }, ref: config.base, sha: base } };
  const timers = new Map();
  hub.later = (id, delay, fn) => { if (fn) timers.set(id, fn); else timers.delete(id); };
  hub.tables.repo.set(config.id, { hook_secret: "hook" });
  t.after(hub.modules.repo.connect(hub, config.remote_host, host));
  const route = hub.modules.repo.routes["POST /hook/github"];
  const bytes = Buffer.from(JSON.stringify({ repository: { full_name: config.remote }, number: 12, pull_request: { head: { sha: base } } }));
  const headers = { "x-github-event": "pull_request", "x-hub-signature-256": "sha256=" + createHmac("sha256", server.token).update(bytes).digest("hex") };
  assert(await route.proof(headers, bytes));
  assert.equal(route.run(hub, headers, bytes).status, 202);
  assert.equal(server.calls.length, 0);
  await timers.get("forge/" + config.remote_host)();
  const record = hub.tables.pull.get(config.id + "#12");
  assert.equal(record?.head, head);
  assert.equal(record.fork, 1);
  assert.equal(record.origin, 0);
  assert.equal(git(store.dir, "rev-parse", "refs/swarm/fork/PR-12"), head);
  assert.equal(hub.tables.run.count(), 0);
  assert.equal(hub.tables.task.count(), 0);
  assert.equal(server.writes.length, 0);
});

function pump(hub, config) {
  const timers = new Map();
  let now = hub.now();
  hub.now = () => now;
  hub.later = (key, ms, run) => { if (run) timers.set(key, { ms, run }); else timers.delete(key); };
  return async () => {
    const key = "forge/" + config.remote_host;
    for (let i = 0; i < 18; i++) {
      for (let n = 0; n < 10 && hub.live.repo.lines.size; n++) await Promise.all(hub.live.repo.lines.values());
      assert.equal(hub.live.repo.lines.size, 0);
      const inspections = hub.work.table.all("WHERE kind='check.inspect' AND state IN ('open','begun')");
      if (inspections.length) {
        await Promise.all(inspections.map(row => hub.work.wait(row.id)));
        continue;
      }
      const work = timers.get(key);
      if (!work) break;
      timers.delete(key);
      assert(work.ms < 601_000);
      now += work.ms;
      await work.run();
    }
  };
}

for (const cut of ["before", "after", "race"]) test("P6 recover the exact guarded advance: " + cut, { timeout: 26000 }, async t => {
  const { hub, host, server, config, base, store, user } = await setup(t);
  const repo = hub.modules.repo, drain = pump(hub, config);
  hub.modules.member = { ...hub.modules.member, private: () => false };
  let calls = 0;
  const advance = async (row, intent) => {
    if (++calls === 1) {
      if (cut === "before") throw Error("offline before receiving the pack");
      if (cut === "after") {
        await host.advance(row, intent);
        throw Error("offline before acknowledging the pack");
      }
      git(user, "checkout", "-qb", "racer", base);
      const other = add(user, "person", "keep me");
      git(server.dir, "fetch", "-q", user, other);
      git(server.dir, "update-ref", "refs/heads/main", other, base);
    }
    return host.advance(row, intent);
  };
  t.after(repo.connect(hub, config.remote_host, { ...host, approve: () => true, advance }));
  repo.start(hub);
  const task = addTask(hub, { title: "Guarded advance", zone: "core", branch: "staged", owner: "owner", state: "doing" }, "user");
  const { cwd } = await repo.place(hub, { task: task.id, zone: task.zone, session: "owner", role: "work" });
  const caller = { name: "owner", cwd };
  add(cwd, "original", "accepted");
  const hand = await repo.handNear(hub, { task: task.id }, caller);
  await repo.receive(hub, { zone: task.zone, ...hand }, caller);
  move(hub, task.id, "landing", "hub");
  await drain();
  const outbox = hub.tables.forge_outbox.all("WHERE op='advance' ORDER BY id");
  assert.equal(hub.tables.task.get(task.id).state, "done", JSON.stringify({ writes: hub.tables.forge_outbox.all().map(r => [r.op, r.state, r.tries]), landings: hub.tables.landing.all().map(r => [r.state,r.why]), problems: hub.events.all("WHERE kind IN ('hub.fault','repo.failed')").map(e => e.detail) }));
  assert.equal(calls, cut === "after" ? 1 : 2);
  assert.equal(hub.events.count("kind='repo.landed'"), 1);
  assert.equal(outbox.at(-1).state, "done");
  assert.equal(git(server.dir, "show", "main:original"), "accepted");
  if (cut === "race") assert.equal(git(server.dir, "show", "main:person"), "keep me");
  assert.equal(git(server.dir, "rev-parse", "main"), git(store.dir, "rev-parse", store.ref));
});

for (const revised of [false, true]) test("H1 H2 P6 hand-in through the host queue confirms trunk, issue and owned ref: " + (revised ? "human edits" : "new PR"), async t => {
  const { hub, host, server, config, base, store } = await setup(t);
  const repo = hub.modules.repo;
  hub.modules.member = { ...hub.modules.member, private: () => false };
  const drain = pump(hub, config);
  const approvals = [];
  const off = repo.connect(hub, config.remote_host, { ...host, approve: request => { approvals.push(request.repo); return true; } });
  t.after(off);
  server.reply = ({ route, req, input, send }) => {
    if (route === "issues/12/comments" && req.method === "POST") {
      server.writes.push("review comment");
      send(201, { id: 73, body: JSON.parse(input).body });
      return true;
    }
    if (revised && route === "pulls/12" && req.method === "GET") {
      server.pr.head.sha = git(server.dir, "rev-parse", "topic");
      send(200, server.pr);
      return true;
    }
    if (route === "issues/14/comments" && req.method === "POST") {
      server.writes.push("comment");
      send(201, { body: JSON.parse(input).body });
      return true;
    }
    if (route === "issues/14" && req.method === "PATCH") {
      server.writes.push("close");
      send(200, { number: 14, state: JSON.parse(input).state, title: "Work", user: { login: "member" }, html_url: "https://example.invalid/14" });
      return true;
    }
    if (route !== "pulls" || req.method !== "POST") return false;
    const data = JSON.parse(input), repo = { full_name: config.remote };
    server.writes.push("pull");
    server.pr = { ...data, user: { login: "member" }, number: 12, state: "open", html_url: "https://example.invalid/12",
      head: { sha: git(server.dir, "rev-parse", data.head), ref: data.head, repo },
      base: { sha: base, ref: data.base, repo } };
    send(201, server.pr);
    return true;
  };
  repo.start(hub);
  const task = addTask(hub, { title: "Change original", zone: "core", branch: "topic", owner: "owner", state: "doing",
    spec: { git: { pull: "open", issue: 14 } } }, "user");
  const place = await repo.place(hub, { task: task.id, zone: task.zone, session: "owner", role: "work" });
  const caller = { name: "owner", cwd: place.cwd };
  if (revised) {
    git(server.dir, "update-ref", "refs/heads/topic", base);
    const remote = { full_name: config.remote };
    server.pr = { number: 12, state: "open", title: "Change", body: "Keep my edits", user: { login: "member" },
      html_url: "https://example.invalid/12", head: { sha: base, ref: "topic", repo: remote },
      base: { sha: base, ref: "main", repo: remote } };
    hub.tables.branch.set(config.id + ":topic", { remote_head: base });
    hub.tables.pull.add({ id: config.id + "#12", at: hub.now(), repo: config.id, zone: "core", number: 12,
      title: "Change", url: server.pr.html_url, task: task.id, branch: "topic", base: "main", head: base, state: "open" });
  }
  add(place.cwd, "original", "accepted");
  const hand = await repo.handNear(hub, { task: task.id }, caller);
  await repo.receive(hub, { zone: task.zone, ...hand }, caller);
  move(hub, task.id, "landing", "hub");
  await drain();
  assert.equal(hub.tables.task.get(task.id).state, "done", JSON.stringify(hub.events.all("WHERE kind='repo.failed'").map(e => e.detail)));
  assert.deepEqual(server.writes, ["refs", revised ? "review comment" : "pull", "refs", "refs", "comment", "close"]);
  if (revised) assert.equal(server.pr.body, "Keep my edits");
  assert.equal(hub.tables.issue.get(config.id + "#14").closed_commit, git(server.dir, "rev-parse", "main"));
  assert.equal(git(server.dir, "rev-parse", "main"), git(store.dir, "rev-parse", store.ref));
  assert.equal(git(server.dir, "branch", "--list", "topic"), "");
  assert.equal(hub.tables.forge_outbox.count("state!='done'"), 0, JSON.stringify(hub.tables.forge_outbox.all().map(r => [r.op, r.state])));
  const sent = hub.tables.forge_outbox.all("ORDER BY id").map(r => r.sent);
  assert(sent.every((at, i) => !i || at - sent[i-1] >= 1000));
  assert(approvals.length && approvals.every(id => id === config.id));
});
