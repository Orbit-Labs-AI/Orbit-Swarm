import { hash } from "node:crypto";
import { problemOf } from "../../core/answer.mjs";
import { stateDirOf } from "../../core/move.mjs";
import { isAccessReviewPending } from "../../core/restore.mjs";
import { check } from "../../core/guard.mjs";
import { leaving } from "../../core/leaving.mjs";
import { alias, binding, branchId, storeOf, transport } from "./workplace.mjs";
import { bell, findCreated, signInRequired, mark, planIssue, planPull, poll, readIssue, readPull, ready } from "./forge.mjs";
import { available, enqueue, reserve, result } from "./outbox.mjs";
import { scan } from "./gate.mjs";
import { credentialHost, purpose } from "./host.mjs";
import { queue as refreshTrunk, valid } from "./line.mjs";

const hosts = new WeakMap(), hooks = new Set(), accepted = new WeakMap(), workers = new WeakMap();
const key = object => hash("sha256", JSON.stringify(object));

export function askForSignIn(hub, row, error, hook = false) {
  if (error.service !== "github" && !(hook && [401, 403].includes(error.status))) return false;
  const source = "repo/" + row.id, machine = row.remote_host;
  const use = hook ? "webhook" : "github", name = hook ? row.hook_secret : "github";
  hub.modules.human.raise(hub, { type: "signin", source, zone: row.zone, cause: "signin:" + source + "@" + machine + "/" + use,
    data: { account: hook ? "GitHub webhook" : "GitHub", machine, command: "swarm secret allow " + name + " --zone " + row.zone + " --for " + source + "/" + use },
    why: hub.setting("userLanguage") === "zh" ? "请在仓库所在的机器上登录 GitHub 并授权使用此仓库，然后选择完成以重试。"
      : "Sign in to GitHub on the repository host and authorize this repository, then choose Done to retry." });
  return true;
}

export function localHost(hub) {
  const repoOf = notice => hub.tables.repo.get(notice.source.slice(5));
  hub.modules.human.registerSource(hub, "signin:repo", {
    still: (_, notice) => repoOf(notice)?.remote_host === notice.data.machine,
    answers: {
      done(_, notice) {
        const row = repoOf(notice);
        hub.store.run("UPDATE forge_outbox SET state='queued' WHERE repo=? AND state='signin'", row.id);
        hub.after(() => { kick(hub, row, true, true); refreshTrunk(hub, row, true); });
        return { action: "repo.retry" };
      },
      skip: () => ({ action: "repo.wait" })
    }
  });
  const host = hub.ledger?.id ?? "here";
  if (!hosts.get(hub)?.has(host)) return connect(hub, host, credentialHost(hub));
}

export function connect(hub, host, adapter) {
  if (!hosts.has(hub)) hosts.set(hub, new Map());
  const mapped = hosts.get(hub);
  if (mapped.has(host)) throw new Error("Forge host already connected");
  mapped.set(host, adapter);
  const hook = { hub, host, adapter };
  hooks.add(hook);
  const off = () => {
    hooks.delete(hook);
    mapped.delete(host);
    hub.later("forge/" + host, null);
    workers.get(hub)?.delete(host);
    hub.signal.removeEventListener("abort", off);
  };
  hub.signal.addEventListener("abort", off, { once: true });
  for (const row of hub.tables.repo.all("WHERE remote_host=?", host)) kick(hub, row, false, true);
  return off;
}

export const routes = { "POST /hook/github": {
  raw: true,
  async proof(headers, body) {
    if (!/^sha256=[a-f0-9]{64}$/.test(headers["x-hub-signature-256"])) return false;
    for (const { hub, host, adapter } of hooks) {
      if (!adapter.webhook) continue;
      for (const row of hub.tables.repo.all("WHERE remote_host=? AND hook_secret IS NOT NULL", host)) {
        const use = purpose(row, "webhook");
        let secret;
        try { secret = await adapter.webhook(row.hook_secret, use); }
        catch (error) {
          if (!askForSignIn(hub, row, error, true)) hub.fault("forge webhook", new Error("Webhook authorization failed"));
          continue;
        }
        if (bell(() => secret).proof(headers, body)) {
          accepted.set(body, { hub, row });
          return true;
        }
      }
    }
    return false;
  },
  run(hub, headers, body) {
    const verified = accepted.get(body);
    if (verified?.hub !== hub) return { status: 404 };
    accepted.delete(body);
    const event = headers["x-github-event"];
    let number;
    if (event === "pull_request" || event === "pull_request_review") {
      let hint;
      try { hint = JSON.parse(body); }
      catch { return { status: 404 }; }
      if (hint?.repository?.full_name !== verified.row.remote) return { status: 404 };
      number = hint.number ?? hint.pull_request?.number;
      if (!Number.isSafeInteger(number) || number <= 0) return { status: 404 };
    }
    if (event === "push") refreshTrunk(hub, verified.row, true);
    kick(hub, verified.row, number ?? true);
    return { status: 202, body: { ok: true } };
  }
} };

function hostFor(hub, config) {
  const host = hosts.get(hub)?.get(config.remote_host);
  if (!host) throw Object.assign(new Error("The repository's authorized forge host is offline"), { code: "away" });
  return host;
}

function exportPolicy(hub, config, task) {
  const { policy } = transport(hub, config, task);
  return { ...policy, outbound: text => leaving(hub, { text, to: "push", zone: config.zone, task: task?.id }).action === "pass" };
}

function scrubOutbound(hub, value, { to, zone, task }) {
  if (Array.isArray(value)) return value.map(v => scrubOutbound(hub, v, { to, zone, task }));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubOutbound(hub, v, { to, zone, task })]));
  }
  if (typeof value !== "string" || !value) return value;
  const answer = leaving(hub, { text: value, to, zone, task });
  if (answer.action === "refuse") throw problemOf("content", answer.say || "Private details cannot leave the repository");
  return answer.text;
}

export function forgeIO(hub, config) {
  if (!config.remote) return {};
  const adapter = () => hostFor(hub, config);
  return {
    fetch: () => adapter().fetch(config),
    async remote(row) {
      const table = hub.tables.forge_outbox;
      const operation = table.first("WHERE repo=? AND op='advance' AND key=?", config.id,
        key([config.id, "advance", { landing: row.id, task: row.groups[0][0].task }]));
      const facts = await adapter().confirm(config, row, operation?.state);
      if (operation && ["uncertain", "retry"].includes(operation.state) && ["confirmed", "refused"].includes(facts.status))
        hub.tx(() => {
          if (table.get(operation.id)?.state === operation.state)
            table.set(operation.id, { state: facts.status === "confirmed" ? "done" : "refused" });
        });
      return facts;
    },
    push: row => hub.tx(() => queue(hub, config, "advance", { landing: row.id, task: row.groups[0][0].task })),
  };
}

export function recordServiceFailure(hub, service, error, { now = hub.now(), zone = null } = {}) {
  if (!hub || !service || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const fails = hub.live.serviceFails ??= new Map();
  const list = fails.get(service) ?? [];
  const cutoff = now - 60_000;
  while (list.length && list[0] < cutoff) list.shift();
  list.push(now);
  fails.set(service, list);
  if (list.length >= 3) {
    const reported = hub.live.serviceAwayAt ??= new Map();
    if (now - (reported.get(service) ?? -Infinity) >= 60_000) {
      reported.set(service, now);
      const machine = hub.ledger?.id ?? "here";
      const thing = `service/${service}@${machine}`;
      return hub.emit("repo.failed", {
        ref: thing, zone, by: "hub", level: 2,
        class: "provider", code: "service.away", thing,
        text: `External service ${service} failed ${list.length} times within 60 seconds.`,
        detail: String(error?.message ?? error ?? ""),
        data: { service, count: list.length, windowSec: 60, code: "service.away" }
      });
    }
  }
  return null;
}

function requestFor(hub, config) {
  const host = hostFor(hub, config);
  return async (path, args) => {
    try {
      const result = await host.request(path, args, config);
      if (result.status === 401) throw signInRequired();
      if (result.status >= 500) recordServiceFailure(hub, "github", new Error("HTTP " + result.status), { zone: config.zone });
      return result;
    } catch (error) {
      if (error.service === "github") error.repository = config.id;
      if (error.status !== 401 && error.status !== 403 && !error.signIn) {
        recordServiceFailure(hub, "github", error, { zone: config.zone });
      }
      throw error;
    }
  };
}

function guard(hub, row) {
  return fields => {
    if (!fields.text) return { text: "" };
    const verdict = check(hub, { ...fields, zone: row.zone, where: "forge", source: "github:" + row.remote });
    return { text: verdict.text, held: ["hold", "refuse"].includes(verdict.action) };
  };
}

function queue(hub, config, op, payload) {
  requireRemote(config);
  const id = key([config.id, op, payload]);
  const rows = hub.tables.forge_outbox.all("WHERE key=?", id);
  const row = enqueue(rows, { key: id, op, payload, host: config.remote_host, repo: config.id }, hub.now());
  if (!row.id) row.id = hub.tables.forge_outbox.add(row);
  hub.after(() => kick(hub, config));
  return row.id;
}

export function pull(hub, args, caller) {
  const task = hub.modules.task.resolve(hub, args.id);
  const config = binding(hub, { zone: task.zone, repo: alias(task) });
  const branch = hub.tables.branch.get(branchId(config.id, task.branch));
  if (!branch?.head || branch.task !== task.id || branch.state === "landed") throw problemOf("state", "Hand in a current branch before opening a pull request");
  const previous = hub.tables.pull.first("WHERE repo=? AND task=?", config.id, task.id);
  const data = { task: task.id, repo: config.remote, branch: branch.name, head: branch.head, base: branch.base,
    title: args.title ?? task.title, verdict: task.title + "\nRound " + task.round, draft: Boolean(args.draft), number: previous?.number };
  return caller.commit(() => {
    const id = queue(hub, config, branch.remote_head === data.head ? "pull" : "branch", data);
    return { id, say: task.id + " queued a pull request", next: ["swarm pull list"] };
  }, data);
}

export async function issueEvidence(hub, task, number, repo = alias(task)) {
  const config = binding(hub, { zone: task.zone, repo });
  requireRemote(config);
  const issue = await readIssue(requestFor(hub, config), number, guard(hub, config));
  if (issue.held) throw problemOf("state", "This issue is waiting for review");
  return { issue, repo: config.id, remote: config.remote, task: task.id };
}

function requireRemote(config) {
  if (!config.remote) throw problemOf("state", "Configure a forge remote first");
}

export function rememberIssue(hub, config, task, number, verified) {
  if (!config || task.zone !== config.zone || verified.repo !== config.id || verified.remote !== config.remote || verified.task !== task.id || verified.issue.number !== number)
    throw problemOf("state", "The task assignment changed");
  const id = config.id + "#" + number, { issue } = verified;
  const prior = hub.tables.issue.get(id);
  if (prior?.task && prior.task !== task.id) throw problemOf("clash", "The task assignment changed");
  const item = hub.tables.landing_item.first("WHERE task=? AND state='landed' ORDER BY landing DESC", task.id);
  const commit = item?.landed_commit;
  const cited = issue.state === "closed" && commit && /^[a-f0-9]{40,64}$/.test(commit) &&
    issue.comments.some(c => c.origin && !c.held && c.text?.match(/\b[a-f0-9]{40,64}\b/g)?.includes(commit));
  hub.tables.issue.put({ ...issue, id, zone: config.zone, repo: config.id, task: task.id,
    closed_commit: cited ? commit : null, at: hub.now() });
  return id;
}

export async function issue(hub, args, caller) {
  const task = args.task && hub.modules.task.resolve(hub, args.task);
  const config = binding(hub, { zone: task?.zone ?? args.zone, repo: alias(task) ?? args.repo });
  if (!args.n && task) {
    const data = { task: task.id, title: args.title ?? task.title, verdict: task.title };
    return caller.commit(() => {
      const id = queue(hub, config, "issue", data);
      return { id, say: task.id + " queued an issue", next: ["swarm issue list"] };
    }, { ...data, repo: config.remote });
  }
  if (!Number.isSafeInteger(args.n) || args.n <= 0) throw problemOf("usage", "Give an issue number or a task");
  const verified = await issueEvidence(hub, task ?? { zone: config.zone }, args.n, config.id);
  const { issue } = verified;
  return caller.commit(() => {
    const previous = hub.tables.issue.get(config.id + "#" + args.n);
    const linked = task?.id ?? previous?.task ?? hub.modules.task.add(hub, { zone: config.zone, title: issue.title, origin: issue.origin,
      spec: { git: { repo: config.name, issue: args.n } } }, caller.name).id;
    const id = rememberIssue(hub, config, { id: linked, zone: config.zone }, args.n, { ...verified, task: linked });
    hub.emit("issue.opened", { ref: "issue/" + id, zone: config.zone, by: caller.name });
    return { id, task: linked, say: linked + " linked to issue #" + args.n, next: ["swarm task show " + linked] };
  });
}

export function ensurePull(hub, config, task, branch, previous, mode) {
  if (!config.remote || !mode || mode === "none" || !branch?.head || branch.state !== "handed") return;
  if (previous?.fork || previous?.head === branch.head && (previous.state !== "draft" || mode === "draft")) return;
  if (previous && previous.head !== branch.remote_head && previous.head !== branch.head) return;
  pull(hub, { id: task.id, draft: mode === "draft" }, { commit: fn => hub.tx(fn) });
}

export function landed(hub, row, task, branch, commit) {
  const config = hub.tables.repo.get(row.repo);
  if (config.remote && branch.swarm_owned && branch.remote_head === branch.head) {
    queue(hub, config, "delete", { task: task.id, branch: branch.name, head: branch.head });
  }
  if (task.spec?.git?.issue) closing(hub, row, task, commit);
}

function closing(hub, row, task, commit) {
  const config = hub.tables.repo.get(row.repo);
  return queue(hub, config, "issue.comment", { task: task.id, number: Number(String(task.spec.git.issue).replace(/^#/, "")),
    verdict: task.title, commit });
}

async function prepare(hub, config, request, operation) {
  const data = operation.payload;
  if (operation.op === "ready") return ready(data.node);
  if (operation.op === "pull") {
    const head = hub.tables.branch.get(branchId(config.id, data.branch));
    if (head?.head !== data.head || head.task !== data.task) throw new Error("Pull head changed");
    if (head.remote_head !== data.head) throw new Error("Remote branch was not confirmed");
    const old = data.number && await request("pulls/" + data.number);
    if (old && old.status !== 200) throw new Error("Pull revision unavailable");
    const current = old && { ...old.data, etag: old.etag };
    return planPull(data, current, hostFor(hub, config).conditional === true && !data.comment);
  }
  return planIssue(data);
}

function apply(hub, config, operation, data, plan) {
  if (operation.op === "advance") return;
  const value = operation.payload, id = config.id + "#" + (value.number ?? data.number);
  const common = { id, zone: config.zone, repo: config.id, task: value.task, number: value.number ?? data.number, at: hub.now() };
  if (operation.op === "delete") {
    const branch = hub.tables.branch.get(branchId(config.id, value.branch));
    if (data.removed && branch?.remote_head === value.head) hub.tables.branch.set(branch.id, { remote_head: null });
    return;
  }
  if (operation.op === "branch") {
    const branch = hub.tables.branch.get(branchId(config.id, value.branch));
    if (!branch || branch.head !== value.head || branch.task !== value.task) throw new Error("Pull head changed");
    hub.tables.branch.set(branch.id, { remote_head: value.head, swarm_owned: data.owned });
    queue(hub, config, "pull", value);
    return;
  }
  if (operation.op === "pull") {
    const expectedBody = plan.body?.body ?? mark(value.task, value.verdict);
    if (plan.path.endsWith("/comments")) {
      const prior = hub.tables.pull.get(id);
      if (prior?.task !== value.task || prior.branch !== value.branch || prior.base !== value.base ||
          data.body !== expectedBody) throw Error("The pull request changed during publication");
      hub.tables.pull.set(id, { comment_head: value.head });
      return;
    }
    if (data.head?.sha !== value.head || data.base?.ref !== value.base ||
        !(data.body?.includes(expectedBody) || data.body?.includes(mark(value.task, value.verdict)))) {
      throw new Error("The pull request changed during publication");
    }
    const state = data.draft ? "draft" : "open";
    hub.tables.pull.put({ ...common, state, branch: value.branch, base: value.base, title: value.title, head: value.head,
      url: data.html_url, body_hash: key(data.body), comment_head: null, approved: 0, refused: 0, checks: null });
    if (data.draft && !value.draft) queue(hub, config, "ready", { ...value, number: data.number, node: data.node_id });
    hub.emit("pull." + state, { ref: "pull/" + id, zone: config.zone });
  } else if (operation.op === "ready") {
    if (data.data?.markPullRequestReadyForReview?.pullRequest?.isDraft === false) hub.tables.pull.set(id, { state: "open" });
  } else if (operation.op === "issue.comment") {
    queue(hub, config, "issue.close", { ...value, commented: true });
  } else {
    hub.tables.issue.put({ ...common, state: data.state, title: data.title, author: data.user.login, url: data.html_url,
      closed_commit: data.state === "closed" ? value.commit : null });
    hub.emit(data.state === "closed" ? "issue.closed" : "issue.opened", { ref: "issue/" + id, zone: config.zone });
    if (value.commit && data.state === "closed") {
      const task = hub.tables.task.get(value.task);
      if (task?.state === "landing") hub.modules.task.move(hub, task.id, "done", "hub", { spec: { ...task.spec, commit: value.commit } });
    }
  }
}

async function sync(hub, config, request, numbers, publish = false) {
  const pulls = numbers?.size ? [...numbers].map(number => {
    const id = config.id + "#" + number;
    return hub.tables.pull.get(id) ?? { id, number, zone: config.zone, repo: config.id, at: hub.now() };
  }) : hub.tables.pull.all("WHERE repo=? AND state IN ('open','draft')", config.id);
  for (const previous of pulls) {
    const fresh = await readPull(request, previous.number, guard(hub, config), { etag: previous.etag, cached: previous });
    if (fresh.fork && previous.head !== fresh.head) await hostFor(hub, config).fork(config, previous.number, fresh.head);
    hub.tx(() => {
      const checks = { ci: fresh.ci, failed: fresh.failed };
      hub.tables.pull.put({ ...previous, ...fresh, checks, title: fresh.title ?? "", asked: hub.now(),
        comment_head: !fresh.held && !fresh.fork && fresh.head === previous.comment_head &&
          fresh.base === previous.base && fresh.branch === previous.branch ? fresh.head : null,
        body_hash: !fresh.held && fresh.head === previous.head && (fresh.unchanged || key(fresh.body) === previous.body_hash) ? previous.body_hash : null });
      for (const r of fresh.reviews) hub.tables.pull_review.put({ ...r, at: Number.isFinite(r.at) ? r.at : hub.now(), id: previous.id + "/" + r.id, pull: previous.id,
        zone: config.zone, repo: config.id, association: r.association ?? "NONE" });
      const task = previous.task && hub.tables.task.get(previous.task);
      if (!publish && task?.state === "landing") hub.after(() => hub.modules.repo.retry(hub, task));
    });
  }
}

function interrupted(hub, operation) {
  // Only an unprotected exact-ref update is conditional on both old and new object IDs.
  if (operation.op !== "advance" || operation.tries >= 3 || hub.tables.repo.get(operation.repo)?.protected)
    return { state: "uncertain" };
  return { state: "retry", next_at: hub.now() + (operation.tries === 1 ? 1000 : 5000) };
}

async function reconcileWrites(hub, host) {
  const table = hub.tables.forge_outbox;
  hub.tx(() => {
    for (const row of table.all("WHERE host=? AND (state='sending' OR state='uncertain' AND op='advance')", host))
      table.set(row.id, interrupted(hub, row));
  });
  for (const row of table.all("WHERE host=? AND state='uncertain' AND op='branch'", host)) {
    const config = hub.tables.repo.get(row.repo), request = requestFor(hub, config);
    const actual = await request("branches/" + encodeURIComponent(row.payload.branch));
    if (actual.status !== 200 || actual.data.name !== row.payload.branch || actual.data.commit?.sha !== row.payload.head) continue;
    hub.tx(() => {
      apply(hub, config, row, { owned: 0 });
      table.set(row.id, { state: "done" });
    });
  }
  for (const row of table.all("WHERE host=? AND state='uncertain' AND op='pull'", host)) {
    if (row.payload.number) continue;
    const config = hub.tables.repo.get(row.repo), request = requestFor(hub, config);
    const actual = await findCreated(request, row.payload);
    if (!actual || !actual.body?.includes(mark(row.payload.task, row.payload.verdict))) continue;
    hub.tx(() => {
      if (table.get(row.id)?.state !== "uncertain") return;
      apply(hub, config, row, actual, { path: "pulls" });
      table.set(row.id, { state: "done", result: { number: actual.number } });
    });
  }
}

async function perform(hub, row, operation) {
  const host = hostFor(hub, row), data = operation.payload, request = requestFor(hub, row);
  const task = data.task && hub.tables.task.get(data.task), policy = exportPolicy(hub, row, operation.op === "advance" ? undefined : task);
  const store = () => storeOf(hub, row);
  const permit = async (body, to = "push") => {
    const clean = to === "push" ? body : scrubOutbound(hub, body, { to, zone: row.zone, task: task?.id });
    const text = JSON.stringify(clean);
    if (to === "push" && !policy.outbound(text)) throw problemOf("content", "Private details cannot leave the repository");
    const grant = await host.approve({ repo: row.id, task: data.task, zone: row.zone, far: true, text });
    if (grant !== true) throw Object.assign(new Error("Forge write requires approval"), { code: "approval" });
    return clean;
  };
  if (operation.op === "advance") {
    const record = hub.tables.landing.get(data.landing), intent = record?.journal;
    if (!intent || record.state !== "pushing" || intent.repo !== row.id) return { status: 409 };
    if (operation.tries > 1 && !row.protected) {
      const facts = await host.confirm(row, intent);
      if (facts.status === "confirmed") return { status: 200 };
      if (facts.status !== "absent" || facts.tip !== intent.tip) return { status: 409 };
    }
    if (!valid(hub, intent)) return { status: 409 };
    const batchItems = intent.groups.flat();
    await scan(store(), { base: intent.tip, commit: intent.made }, { ...policy, reviewed: batchItems,
      outbound: text => batchItems.every(item => leaving(hub, { text, to: "push", zone: row.zone, task: item.task }).action === "pass") });
    await permit({ operation: "advance", remote: row.remote, trunk: row.base, tip: intent.tip, made: intent.made, pull: intent.pull });
    const pulls = new Set(intent.groups.flat().map(item => item.pull).filter(Boolean));
    if (pulls.size) await sync(hub, row, request, pulls, true);
    if (!valid(hub, intent)) return { status: 409 };
    return host.advance(row, { ...intent, expected_sha: intent.tip });
  }
  if (operation.op === "delete" || operation.op === "branch") {
    const id = branchId(row.id, data.branch), branch = hub.tables.branch.get(id);
    if (!branch || branch.task !== data.task || branch.head !== data.head) return { status: 409 };
    if (operation.op === "delete") {
      if (branch.remote_head !== branch.head || branch.state !== "landed" || !branch.swarm_owned) return { status: 409 };
      const pr = hub.tables.pull.first("WHERE repo=? AND task=?", row.id, data.task);
      if (pr?.fork) return { status: 409 };
      return { status: 200, data: { removed: await host.remove(row, branch) } };
    }
    await scan(store(), { base: branch.base_sha, commit: data.head }, policy);
    await permit({ operation: "branch", remote: row.remote, branch: data.branch, head: data.head, expected: branch.remote_head });
    if (hub.tables.branch.get(id)?.head !== data.head) return { status: 409 };
    const confirmed = await host.branch(row, { ...data, expected_sha: branch.remote_head, base_sha: branch.base_sha });
    if (confirmed !== data.head) throw new Error("Remote branch was not confirmed");
    return { status: 200, data: { owned: branch.remote_head == null ? 1 : branch.swarm_owned } };
  }
  const plan = await prepare(hub, row, request, operation);
  if (plan.state === "stale") return { status: 409 };
  plan.body = await permit(plan.body, "comment");
  return { ...await request(plan.path, plan), plan };
}

async function send(hub, host) {
  if (isAccessReviewPending(stateDirOf(hub))) return false;
  const table = hub.tables.forge_outbox;
  const operation = hub.tx(() => {
    const next = reserve(table.all("WHERE host=? ORDER BY id", host), host, hub.now());
    if (next) table.set(next.id, next);
    return next;
  });
  if (!operation) return;
  const row = hub.tables.repo.get(operation.repo);
  try {
    const response = await perform(hub, row, operation);
    hub.tx(() => {
      if (response.status >= 200 && response.status < 300) apply(hub, row, operation, response.data, response.plan);
      if (response.status === 412 && operation.op === "pull") queue(hub, row, "pull", { ...operation.payload, comment: true });
      const next = result(operation, response, hub.now());
      table.set(operation.id, next.state === "uncertain" ? interrupted(hub, next) : next);
    });
  } catch (error) {
    if (error.service === "github") {
      hub.tx(() => {
        table.set(operation.id, { state: "signin" });
        askForSignIn(hub, row, error);
      });
      return;
    }
    if (error.code === "approval") hub.tx(() => table.set(operation.id, { state: "blocked" }));
    else {
      const next = interrupted(hub, operation);
      hub.tx(() => table.set(operation.id, next));
      if (next.state === "uncertain") hub.fault("forge write", error);
    }
  }
  if (operation.op === "advance") await hub.modules.repo.retry(hub, hub.tables.task.get(operation.payload.task));
}

export function kick(hub, config, bell = false, recover = false) {
  const host = config.remote_host;
  if (hub.closing || !hosts.get(hub)?.has(host)) return;
  if (!workers.has(hub)) workers.set(hub, new Map());
  const workersHere = workers.get(hub);
  if (!workersHere.has(host)) workersHere.set(host, { bells: new Map(), attempts: 0 });
  const job = workersHere.get(host), timer = "forge/" + host;
  if (bell) {
    if (!job.bells.has(config.id)) job.bells.set(config.id, new Set());
    if (Number.isSafeInteger(bell)) job.bells.get(config.id).add(bell);
  }
  if (recover) job.recover = true;
  if (job.running) return;
  const run = async () => {
    if (job.running || hub.closing || workersHere.get(host) !== job) return;
    job.running = true;
    try {
      if (job.recover) { job.recover = false; await reconcileWrites(hub, host); }
      await send(hub, host);
      let waiting = false;
      for (const row of hub.tables.repo.all("WHERE remote_host=?", host)) {
        const active = hub.tables.pull.count("repo=? AND state IN ('open','draft') AND task IN (SELECT id FROM task WHERE state='landing')", row.id);
        const ring = job.bells.get(row.id);
        job.bells.delete(row.id);
        if (ring || active && (!job.poll || hub.now() >= job.poll)) await sync(hub, row, requestFor(hub, row), ring);
        if (active) waiting = true;
      }
      if (!waiting) { job.attempts = 0; job.poll = null; }
      else if (!job.poll || hub.now() >= job.poll) job.poll = poll(hub.now(), job.attempts++, true);
    } catch (error) {
      if (askForSignIn(hub, error.repository ? hub.tables.repo.get(error.repository) : config, error)) job.poll = null;
      else {
        hub.fault("forge sync", error);
        job.poll = Math.max(error.retry ?? 0, poll(hub.now(), job.attempts++, true));
      }
    } finally {
      job.running = false;
      const rows = hub.tables.forge_outbox.all("WHERE host=? ORDER BY id", host);
      const due = rows.some(r => ["queued", "retry"].includes(r.state)) ? available(rows, host) : Infinity;
      const next = Math.min(due, job.poll ?? Infinity, job.bells.size || job.recover ? 0 : Infinity);
      if (!hub.closing && workersHere.get(host) === job && Number.isFinite(next)) hub.later(timer, Math.max(0, next - hub.now()), run);
    }
  };
  hub.later(timer, 0, run);
}
