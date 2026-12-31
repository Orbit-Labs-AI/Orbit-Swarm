import { createHmac, timingSafeEqual } from "node:crypto";
import { problemOf } from "../../core/answer.mjs";
import { taskRef } from "./git.mjs";

const githubApi = "https://api.github.com";
const encode = encodeURIComponent;
const write = new Set(["write", "maintain", "admin"]);

export function bell(secretFor, ring) {
  return {
    raw: true,
    proof(headers, bytes) {
      const signature = headers["x-hub-signature-256"], secret = secretFor(headers);
      if (!secret || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
      const expected = createHmac("sha256", secret).update(bytes).digest();
      return timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"));
    },
    run(hub, headers) {
      ring(hub, headers);
      return { status: 202, body: { ok: true } };
    }
  };
}

export const poll = (now, attempts, waiting) => waiting ? now + [30, 60, 120, 240, 600][Math.min(4, attempts)] * 1000 : null;

export const signInRequired = () => Object.assign(problemOf("state", "Sign in to GitHub on the repository host and authorize this repository."), { service: "github" });

export function github(remote, { endpoint = githubApi, now = Date.now, authorize, signal } = {}) {
  if (!/^[\w-]+\/[\w.-]+$/.test(remote) || remote.split("/").some(s => s === "." || s === "..")) throw new Error("Invalid GitHub repository");
  if (endpoint !== githubApi && !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) throw new Error("Untrusted forge endpoint");
  return async function request(path, { method = "GET", body, etag, match } = {}) {
    const url = new URL(path === "graphql" ? "/graphql" : "/repos/" + remote + (path ? "/" + path : ""), endpoint);
    if (url.origin !== endpoint || path !== "graphql" && url.pathname !== "/repos/" + remote && !url.pathname.startsWith("/repos/" + remote + "/")) throw new Error("Invalid forge operation");
    const headers = { accept: "application/vnd.github+json", "content-type": "application/json" };
    if (authorize) headers.authorization = await authorize();
    if (!headers.authorization && endpoint === githubApi) throw signInRequired();
    if (etag) headers["if-none-match"] = etag;
    if (match) headers["if-match"] = match;
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch(url, { method, headers, signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      body: body && JSON.stringify(body), redirect: "error" });
    const { status } = response, get = name => response.headers.get(name);
    if (status === 401) {
      await response.body?.cancel();
      throw signInRequired();
    }
    const reply = { status, etag: get("etag"), more: /\brel="next"/.test(get("link") ?? "") };
    if (status === 429 || status === 403) {
      const after = get("retry-after"), reset = Number(get("x-ratelimit-reset")) * 1000;
      const delay = after && (/^\d+$/.test(after) ? now() + Number(after) * 1000 : Date.parse(after));
      if (delay || reset && get("x-ratelimit-remaining") === "0") reply.retry = Math.max(delay || 0, get("x-ratelimit-remaining") === "0" ? reset : 0);
    }
    if (response.ok && status !== 204) {
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        if ((size += chunk.length) > (8 << 20)) throw new Error("Forge response too large");
        chunks.push(chunk);
      }
      reply.data = JSON.parse(Buffer.concat(chunks).toString());
    } else await response.body?.cancel();
    return reply;
  };
}

async function get(request, path, etag) {
  const response = await request(path, { etag });
  if (![200, 304].includes(response.status)) throw Object.assign(new Error("GitHub read failed: " + response.status), { retry: response.retry });
  return response;
}

async function pages(request, path, key) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const { data, more } = await get(request, path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
    rows.push(...(key ? data[key] : data));
    if (!more) return rows;
  }
  throw new Error("Incomplete GitHub response");
}

function permissions(request) {
  const cache = new Map();
  return async login => {
    if (!cache.has(login)) {
      const { status, data } = await request("collaborators/" + encode(login) + "/permission");
      if (status !== 200 && status !== 404) throw new Error("Cannot verify review permission");
      cache.set(login, status === 200 && write.has(data.permission));
    }
    return cache.get(login);
  };
}

export function votes(head, reviews) {
  const decisions = new Map();
  for (const r of reviews) {
    if (r.head !== head || !r.write_access) continue;
    if (r.state === "DISMISSED") decisions.delete(r.reviewer);
    if (["APPROVED", "CHANGES_REQUESTED"].includes(r.state)) decisions.set(r.reviewer, r.state);
  }
  const approved = [...decisions.values()].filter(s => s === "APPROVED").length;
  return { approved, refused: decisions.size - approved };
}

export function checks(head, statuses, runs, required) {
  const states = new Map();
  for (const status of statuses) if ((!status.sha || status.sha === head) && !states.has(status.context)) {
    states.set(status.context, status.state);
  }
  const latest = new Map();
  const time = run => Date.parse(run.started_at ?? run.completed_at) || 0;
  for (const run of runs) if (run.head_sha === head) {
    const old = latest.get(run.name);
    if (!old || time(run) > time(old) || time(run) === time(old) && run.id > old.id) latest.set(run.name, run);
  }
  for (const run of latest.values()) {
    const conclusion = run.status === "completed" ? run.conclusion : "pending";
    if (!states.has(run.name) || states.get(run.name) === "success" || conclusion === "failure") states.set(run.name, conclusion);
  }
  const names = required?.length ? required : [...states.keys()];
  const failed = names.filter(name => ["error", "failure", "cancelled", "timed_out", "action_required"].includes(states.get(name))).length;
  return { ci: failed ? false : names.length && names.every(n => states.get(n) === "success") ? true : null, failed };
}

async function outside(guard, text, origin) {
  const result = await guard({ text: text ?? "", origin });
  if (!result || result.held || typeof result.text !== "string") return { text: null, held: true };
  return { text: result.text, held: false };
}

export async function requiredChecks(request, head, rules) {
  const contexts = new Set(rules.contexts ?? []);
  const bound = rules.checks ?? [];
  for (const entry of bound) contexts.add(entry.context);
  if (!contexts.size) return false;
  const [statuses, runs] = await Promise.all([
    pages(request, "commits/" + encode(head) + "/status", "statuses"),
    pages(request, "commits/" + encode(head) + "/check-runs", "check_runs")
  ]);
  if (!checks(head, statuses, runs, [...contexts]).ci) return false;
  return bound.every(({ context, app_id }) => !(app_id > 0) ||
    checks(head, [], runs.filter(run => run.app?.id === app_id), [context]).ci === true);
}

export async function readPull(request, number, guard, { etag, required, cached } = {}) {
  const path = "pulls/" + number, response = await get(request, path, etag);
  if (response.status === 304) {
    if (!cached) return { unchanged: true };
    return { ...cached, unchanged: true, ...await reviewState(request, path, cached.head, guard, required) };
  }
  const data = response.data;
  const { sha: head, ref: branch } = data.head;
  const fork = !data.head.repo || data.head.repo.full_name !== data.base.repo?.full_name;
  const mayWrite = permissions(request), origin = Number(!fork && await mayWrite(data.user.login));
  const title = await outside(guard, data.title, origin);
  const body = await outside(guard, data.body, origin);
  const state = data.merged ? "merged" : data.state === "closed" ? "closed" : data.draft ? "draft" : "open";
  return { number, branch, head, base: data.base.ref, fork, origin, state, title: title.text, body: body.text, url: data.html_url,
    held: body.held || title.held, ...await reviewState(request, path, head, guard, required, mayWrite), etag: response.etag ?? etag };
}

async function reviewState(request, path, head, guard, required, mayWrite = permissions(request)) {
  const reviews = [];
  for (const r of await pages(request, path + "/reviews")) {
    const reviewer = r.user.login, access = Number(await mayWrite(reviewer));
    const text = await outside(guard, r.body, access);
    reviews.push({ id: r.id, reviewer, association: r.author_association, write_access: access, head: r.commit_id,
      state: r.state, origin: access, held: text.held, at: Date.parse(r.submitted_at) });
  }
  const statuses = await pages(request, "commits/" + encode(head) + "/status", "statuses");
  const runs = await pages(request, "commits/" + encode(head) + "/check-runs", "check_runs");
  const decisions = votes(head, reviews);
  return { reviews, ...decisions, ...checks(head, statuses, runs, required) };
}

export async function readIssue(request, number, guard, etag) {
  const path = "issues/" + number, response = await get(request, path, etag);
  if (response.status === 304) return { unchanged: true };
  const { data } = response;
  if (data.pull_request) throw new Error("Expected an issue, not a pull request");
  const mayWrite = permissions(request), author = data.user.login, origin = Number(await mayWrite(author));
  const title = await outside(guard, data.title, origin), body = await outside(guard, data.body, origin), comments = [];
  for (const comment of await pages(request, path + "/comments")) {
    const login = comment.user.login, trust = Number(await mayWrite(login));
    comments.push({ author: login, origin: trust, ...await outside(guard, comment.body, trust) });
  }
  return { number, author, origin, title: title.text, body: body.text, held: title.held || body.held,
    comments, state: data.state, etag: response.etag, url: data.html_url };
}

function markers(task) {
  taskRef(task);
  return ["<!-- swarm:begin " + task + " -->", "<!-- swarm:end " + task + " -->"];
}

export function mark(task, verdict) {
  const [start, end] = markers(task);
  if (/<!--\s*swarm:/i.test(verdict)) throw new Error("Unexpected nested marker");
  return [start, verdict, end].join("\n");
}

function section(body, task) {
  const [start, end] = markers(task), begin = body.indexOf(start), last = body.indexOf(end);
  if (begin < 0 || last < begin || body.lastIndexOf(start) !== begin || body.lastIndexOf(end) !== last) return null;
  return { begin, after: last + end.length };
}

export function planPull(wanted, current, conditional = false) {
  const { task, verdict, title, base, branch, draft } = wanted, block = mark(task, verdict);
  if (!current) return { method: "POST", path: "pulls", body: { title, head: branch, base, draft: Boolean(draft), body: block } };
  if (current.head.sha !== wanted.head || current.head.ref !== branch || current.base.ref !== base ||
      current.head.repo?.full_name !== wanted.repo) return { state: "stale" };
  const { number, body = "", etag } = current, region = section(body ?? "", task);
  if (!region || !etag || !conditional) return { method: "POST", path: "issues/" + number + "/comments", body: { body: block } };
  const replacement = body.slice(0, region.begin) + block + body.slice(region.after);
  return { method: "PATCH", path: "pulls/" + number, match: etag, body: { body: replacement } };
}

export async function findCreated(request, wanted) {
  const owner = wanted.repo.split("/")[0];
  const query = "pulls?state=all&base=" + encode(wanted.base) + "&head=" + encode(owner + ":" + wanted.branch);
  const matches = await pages(request, query);
  const result = reconcileCreate(wanted, matches);
  return result.state === "confirmed" ? matches.find(pr => pr.number === result.number) : null;
}

export function reconcileCreate(wanted, matches) {
  const exact = matches.filter(pr => pr.head?.repo?.full_name === wanted.repo && pr.head.ref === wanted.branch &&
    pr.base?.ref === wanted.base && pr.head.sha === wanted.head && section(pr.body ?? "", wanted.task));
  return exact.length === 1 ? { state: "confirmed", number: exact[0].number } : { state: "uncertain" };
}

export function planIssue({ number, task, title, verdict, commit, commented }) {
  if (!number) return { method: "POST", path: "issues", body: { title, body: mark(task, verdict) } };
  if (!commented) return { method: "POST", path: "issues/" + number + "/comments", body: { body: mark(task, verdict + "\n" + commit) } };
  return { method: "PATCH", path: "issues/" + number, body: { state: "closed", state_reason: "completed" } };
}

export function ready(id) {
  return { method: "POST", path: "graphql", body: { query: "mutation Ready($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }", variables: { id } } };
}
