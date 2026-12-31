import { hash, randomUUID } from "node:crypto";
import { check, second } from "../../core/guard.mjs";
import { validateName } from "../../host/key.mjs";
import { digest as guardDigest, machine } from "../guard/common.mjs";
import { quarantined } from "../guard/quarantine.mjs";
import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { problemOf } from "../../core/answer.mjs";
import { ROOT } from "../../core/paths.mjs";
import { local, may, need } from "../../core/rights.mjs";
import { branch, filePath, git, oid } from "./git.mjs";
import { borrow, checkedOut, integrate, openStore } from "./store.mjs";
import { handNear, intake, snapshot, standalone } from "./bundle.mjs";
import { policy } from "./diagnosis.mjs";
import { beforeRule, requireForge } from "./conditions.mjs";
import { materialize } from "./inputs.mjs";
import { includePeer } from "./pair.mjs";
import { signer } from "./provenance.mjs";
import { inspect, reclaim, remove } from "./clean.mjs";
import { checkStuckIndexLocks } from "./maintenance.mjs";

export const localId = (zone, name = "default") => name.startsWith(zone + "/") ? name : zone + "/" + name;
export const branchId = (repo, name) => repo + ":" + name;
const right = message => problemOf("right", message);
function isLocalTerminalOwner(hub, caller) {
  const owner = hub.person ?? "user";
  return Boolean(caller && caller.name === owner && caller.person === owner && caller.trust === "own" &&
    caller.proof === "terminal" && !caller.remote && !caller.end && !caller.page && !caller.external && caller.as == null);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const workEpoch = task => task?.given?.work ?? task?.epoch;
export const alias = task => task?.spec?.git?.repo ?? task?.spec?.repo;

export function binding(hub, { zone, repo }) {
  const row = hub.tables.repo.get(localId(zone, repo ?? "default"));
  if (!row || row.zone !== zone) throw problemOf("state", "No repository in this zone");
  return row;
}

export function storeOf(hub, row) {
  const local = hub.tables.repo_local.get(row.id);
  if (!local || !/^[a-f0-9]{64}$/.test(row.store_id)) throw problemOf("state", "This machine has no authorized repository store");
  const shared = hub.tables.repo.all("WHERE store_id=? AND id!=?", row.store_id, row.id);
  for (const other of shared) checkSharing(hub, row.zone, other.zone);
  const id = row.store_id;
  return { root: ROOT, dir: join(ROOT, "state/repos", id + ".git"), id, base: row.base,
    ref: "refs/heads/swarm/" + row.base, tip: row.trunk_tip, replay: Boolean(local.replay), quiet: Boolean(local.quiet) };
}

function checkSharing(hub, zone, other) {
  if (zone === other) return;
  const a = hub.tables.zone.get(zone), b = hub.tables.zone.get(other);
  const people = hub.tables.person?.all("WHERE state='open'") ?? [];
  const readers = [local, { name: "guest", person: "guest", trust: "outside" },
    ...people.filter(p => !["user", "guest"].includes(p.id)).map(p => ({ name: p.id, person: p.id, trust: "member" }))];
  if (!a || !b || a.home !== b.home || !hub.tables.person ||
      readers.some(person => may(hub, person, "see", zone) !== may(hub, person, "see", other))) {
    throw right("Sharing a Git store requires the same home and full history access for both zones");
  }
}

export async function set(hub, args, caller) {
  const { zone, name = "default", remote, base = "main", into, path, merge, pulls, batch, before } = args;
  need(hub, caller, "admin", zone);
  if (!isLocalTerminalOwner(hub, caller)) throw right("Only the local owner at this machine's terminal may bind a local repository path");
  if (!hub.tables.zone.get(zone)) throw problemOf("missing", "there is no zone " + zone);
  if (hub.ledger && !hub.ledger.owns("repo", { zone }))
    throw problemOf("place", "Bind this folder at the local terminal of the zone's home.");
  if (!/^[\w.-]+$/.test(name) || name === "." || name === ".." || !path || !isAbsolute(path)) throw problemOf("usage", "Give an absolute local repository path and an alias");
  requireForge({ remote }, { protected: args.protected, pull: pulls });
  if (remote && (into || !/^[\w-]+\/[\w.-]+$/.test(remote))) throw problemOf("usage", "A remote needs owner/repo and no local --into");
  if (into && branch(into) !== base) throw problemOf("usage", "Local fast-forward consent is only for the configured base");
  if (args.subpath) filePath(args.subpath.replace(/\/$/, ""));
  if (batch < 1 || batch > 16 || args["land-minutes"] < 1) throw problemOf("usage", "Use a batch of 1 to 16 and a positive time limit");
  if (before) beforeRule(before);
  if (args["hook-secret"]) validateName(args["hook-secret"]);
  let auto;
  if (args.bisect === "off") auto = null;
  else if (args.bisect) {
    const check = hub.tables.checks.get(Number(String(args.bisect).replace(/^C/, "")));
    if (!check || check.zone !== zone) throw problemOf("missing", "No such check in this zone");
    auto = policy(check, args);
  } else if (args["auto-revert"] || args.detection || args.probes) throw problemOf("usage", "Select a cheap check with --bisect first");
  const user_path = await realpath(path).catch(error => {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) throw problemOf("missing", "Choose an existing Git repository folder.");
    if (["EPERM", "EACCES"].includes(error.code)) throw problemOf("right", "Choose a Git repository folder you can read.");
    throw error;
  });
  const id = localId(zone, name), store = await openStore(ROOT, user_path, base);
  const signing = args.sign && await signer(store, args.sign);
  const busy = into ? await checkedOut(user_path, into) : false;
  return caller.commit(() => {
    need(hub, caller, "admin", zone);
    if (!isLocalTerminalOwner(hub, caller)) throw right("Only the local owner at this machine's terminal may bind a local repository path");
    const known = hub.tables.repo.get(id);
    if (known && (known.store_id !== store.id || known.base !== base || (known.remote ?? undefined) !== remote)) {
      throw problemOf("state", "Choose a new repository alias for a different history or target");
    }
    for (const other of hub.tables.repo.all("WHERE store_id=?", store.id)) checkSharing(hub, zone, other.zone);
    const prevLocal = hub.tables.repo_local.get(id);
    const row = { id, zone, name, auto, store_id: store.id, base, subpath: args.subpath, remote,
      local_into: into ?? null, protected: Boolean(args.protected), remote_host: remote ? hub.ledger?.id ?? "here" : null,
      merge, pulls, batch, before: before ?? null, land_minutes: args["land-minutes"], on_hosts: args.on,
      author_mode: args.author, coauthor: Boolean(args.coauthor), show_model: Boolean(args["show-model"]),
      sign_key: signing?.fingerprint ?? null, hook_secret: args["hook-secret"], submodules: Boolean(args.submodules), lfs: Boolean(args.lfs),
      updated: hub.now(), trunk_tip: store.tip };
    hub.tables.repo.put(row);
    hub.tables.repo_local.put({ id, user_path, delivered: prevLocal?.delivered ?? null, into_state: busy ? "checked_out" : null,
      replay: store.replay, quiet: store.quiet, next: hub.now() + 3_600_000 });
    hub.emit("repo.bound", { ref: "repo/" + id, zone, data: { repo: id } });
    const say = into && busy
      ? `${id} tracks ${base} (${into} is currently checked out; landings update refs/swarm/${base} until you switch branches, then run git merge --ff-only refs/swarm/${base})`
      : into ? `${id} tracks ${base} (advances ${into} when not checked out)` : id + " tracks " + base;
    return { id, say, ...(busy && { into_state: "checked_out" }), next: ["swarm repo show --zone " + zone] };
  });
}

export function assignment(hub, task, zone) {
  const row = hub.tables.task.get(task);
  if (!row || row.zone !== zone || row.era) throw right("No such task");
  return row;
}

function current(hub, work, hand) {
  const task = hub.tables.task.get(work.task);
  return task && task.zone === work.zone && (!work.session || task.owner === work.session) && !task.era &&
    !["done", "dropped"].includes(task.state) && (task.round ?? 1) === hand.round &&
    same(workEpoch(task) ?? work.epoch, hand.epoch) && work.base_sha === hand.base;
}

async function currentRepo(hub, row) {
  const config = await hub.modules.repo.trunk(hub, row);
  if (!config) throw problemOf("state", "Trunk history changed. Review it before continuing.");
  return config;
}

export function moduleBase(hub, config, task) {
  for (let parent = hub.modules.task.target(hub, task); parent; parent = hub.modules.task.target(hub, parent)) {
    if (parent.zone !== config.zone || localId(parent.zone, alias(parent)) !== config.id)
      throw right("A module and its parts must use the same repository");
    if (parent.spec.staged) return parent.spec.commit;
  }
}

export async function place(hub, args) {
  const { zone, task, reads, session = args.name } = args;
  const job = task ? assignment(hub, task, zone) : null;
  const role = ["run", "verify", "user"].includes(args.role) ? args.role : "work";
  const work = role === "work";
  const repo = args.repo ?? alias(job);
  if (!hub.tables.repo.get(localId(zone, repo)) && !repo && !args.commit) return { cwd: args.cwd ?? undefined };
  const config = await currentRepo(hub, binding(hub, { zone, repo })), store = storeOf(hub, config);
  await checkStuckIndexLocks(hub, config);
  if ((args.lfs || args.submodules) && (role !== "run" || args.lfs && !config.lfs || args.submodules && !config.submodules)) {
    throw right("These verification inputs are not permitted by the repository");
  }
  const name = work && (args.branch || job?.branch || (task && zone + "/" + task));
  const at = hub.now(), epoch = workEpoch(job) ?? args.epoch ?? [1, 1];
  if (work && !name) return { cwd: args.cwd ?? undefined };
  const known = work && hub.tables.branch.get(branchId(config.id, name));
  const continuing = known?.task && task && known.task !== task;
  const follows = row => {
    if (!job?.pack || row?.task !== known.task || row.head !== known.head || row.state !== "handed") return false;
    const prior = hub.tables.task.get(row.task);
    return prior?.state === "landing" && prior.spec?.commit === row.head && prior.branch === name && job.branch === name &&
      prior.zone === job.zone && prior.pack === job.pack && prior.person === job.person && !!prior.private === !!job.private &&
      prior.round === row.round && same(workEpoch(prior), row.epoch);
  };
  if (continuing && !follows(known)) throw right("This branch belongs to a different task");
  const resume = work && job?.saved && job.spec?.handover?.bundle === job.saved ? job.spec.handover.commit : null;
  const review = role === "verify" && job?.spec?.subject?.kind === "tree" ? job.spec.subject : null;
  if (review && (review.repo !== config.id || args.commit && args.commit !== review.commit))
    throw right("The review belongs to another checkout");
  const prior = ["landed", "collected"].includes(known?.state) ? null : known;
  const commit = oid(resume ?? args.commit ?? review?.commit ?? prior?.head ?? (work ? moduleBase(hub, config, job) : null) ?? store.tip);
  const live = () => {
    if (review) {
      const current = assignment(hub, task, zone);
      return current.state === "verify" && current.spec?.proof === job.spec.proof &&
        current.round === job.round && current.spec?.subject?.commit === commit;
    }
    if (!work || !job) return true;
    const current = assignment(hub, task, zone);
    return (!current.owner || current.owner === session) && same(workEpoch(current), workEpoch(job)) &&
      current.round === job.round && current.saved === job.saved && hub.tables.repo.get(config.id).trunk_tip === store.tip;
  };
  let snapshot;
  if (resume) {
    if (!known?.base_sha || !live()) throw right("The saved assignment changed");
    snapshot = { base: known.base_sha, task, commit, bundle: job.saved, epoch: job.spec.handover.epoch,
      sequence: job.spec.handover.sequence, round: job.round };
    const result = await intake(store, snapshot, { ...transport(hub, config, job, { snapshot: true }), live });
    if (result.saved !== job.saved) throw right("Could not confirm the saved assignment");
    snapshot.resumeIndex = job.spec.handover.by === session && same(snapshot.epoch, epoch);
  }
  const sourceDate = role === "run" ? (reads?.length ? 0 : Number(await git(store.dir, ["show", "-s", "--format=%ct", commit]))) : undefined;
  const id = "place-" + randomUUID(), anchor = "refs/swarm/base/" + id;
  const row = { id, store_id: store.id, repo: config.id, zone, task, session, role, epoch, commit_id: commit,
    cwd: join(ROOT, "places", id), branch: name || null, anchor_ref: anchor, trunk_sha: work ? store.tip : null, sparse: config.subpath ? [config.subpath] : args.areas,
    state: "creating", created: at, last_used: at };
  hub.tx(() => hub.tables.place.add(row));
  let view;
  try {
    view = await borrow(store, { id, commit, reads, branch: name, sparse: row.sparse, trunk: row.trunk_sha, snapshot });
    if (role === "run") {
      const companion = await includePeer(hub, config, commit, view);
      if (view.git && !args.lfs && !args.submodules) {
        const refs = await git(view.cwd, ["for-each-ref", "--format=%(refname) %(objectname)"]);
        view.input = hash("sha256", JSON.stringify([config.id, commit, row.sparse, refs, companion]));
      }
    }
    if (args.lfs || args.submodules) {
      await materialize(store, view, { ...args, commit, sparse: row.sparse }, hub.tables.repo_local.get(config.id).user_path, remote => {
        const targets = hub.tables.repo.all("WHERE zone=? AND remote=?", zone, remote);
        if (targets.length === 1) return storeOf(hub, targets[0]);
      });
    }
    hub.tx(() => {
      if (!live()) throw right("The assignment changed before checkout");
      storeOf(hub, config);
      if (work) {
        const key = branchId(config.id, branch(name)), owner = hub.tables.branch.get(key);
        if (continuing ? !follows(owner) : owner && owner.task !== task && owner.task && task) throw right("Branch already in use");
        hub.tables.branch.put({ id: key, repo: config.id, zone, task, name, base: config.base, base_sha: continuing ? commit : prior?.base_sha ?? commit,
          state: "open", round: job?.round ?? 1, epoch, updated: hub.now() });
      }
      hub.tables.place.set(id, { state: "active" });
      hub.emit("repo.place", { zone, ref: "place/" + id, by: session ?? "hub" });
    });
  } catch (error) {
    await view?.drop();
    hub.tx(() => hub.tables.place.set(id, { state: "removed" }));
    throw error;
  }
  return { ...view, base: commit, repo: config.id, branch: name, epoch, sourceDate, async drop() {
    if (work || role === "user" || role === "verify" && session) {
      hub.tx(() => hub.tables.place.set(id, { state: "idle", last_used: hub.now() }));
      return;
    }
    await view.drop();
    hub.tx(() => hub.tables.place.set(id, { state: "removed" }));
  } };
}

export async function get(hub, { id }, caller) {
  const task = hub.modules.task.resolve(hub, id);
  const check = () => {
    const current = hub.modules.task.resolve(hub, id);
    need(hub, caller, "see", current.zone);
    if (caller.name !== caller.person || caller.trust === "outside" || current.zone !== task.zone ||
        (current.private || current.spec?.private) && current.person !== caller.person) throw right("Only a reader of this task can export it.");
    return binding(hub, { zone: current.zone, repo: alias(current) });
  };
  const row = await currentRepo(hub, check()), store = storeOf(hub, row);
  await checkStuckIndexLocks(hub, row);
  const source = hub.tables.branch.first("WHERE task=? AND repo=? ORDER BY updated DESC", task.id, row.id);
  const commit = source?.head ?? store.tip;
  const { bytes, notes } = await standalone(store, commit);
  const ref = "T" + task.number + "@" + randomUUID().replaceAll("-", "");
  const digest = await hub.objects.put(bytes, { holder: "checkout/" + ref, ms: 3_600_000 });
  return caller.commit(() => {
    if (storeOf(hub, check()).id !== store.id) throw problemOf("state", "The repository changed. Request a fresh copy.");
    hub.tables.repo_copy.add({ id: ref, zone: task.zone, task: task.id, person: caller.person,
      digest, bytes: bytes.length, until: hub.now() + 3_600_000 });
    return { ref, commit, notes, digest, bytes: bytes.length, say: task.id + " exported to a standalone checkout" };
  });
}

export function copyFile(view, who, ref, path) {
  if (path || who.name !== who.person || who.trust === "outside") return;
  const row = view.tables.repo_copy.get(ref);
  if (!row || row.person !== who.person || row.until <= view.now()) return;
  const task = view.tables.task.get(row.task);
  if (!task || task.zone !== row.zone || (task.private || task.spec?.private) && task.person !== who.person) return;
  return { ref, digest: row.digest, bytes: row.bytes, type: "application/octet-stream" };
}

function packOf(hub, repo, task) {
  if (!task?.pack || !task.branch || !task.owner) return [];
  return hub.tables.task.all(`WHERE zone=? AND pack=? AND owner=? AND branch=? AND era IS NULL
    AND state IN ('doing','verify','landing')`, task.zone, task.pack, task.owner, task.branch)
    .filter(t => t.person === task.person && !!t.private === !!task.private && localId(t.zone, alias(t)) === repo);
}

export function areasFor(hub, config, task) {
  const own = task?.spec?.areas;
  if (!own?.length || !task.pack) return own;
  return [...new Set([...own, ...packOf(hub, config.id, task).flatMap(t => t.spec?.areas ?? [])])];
}

function shared(hub, work, task) {
  return task?.branch === (work.branch ?? work.name) &&
    packOf(hub, work.repo, task).some(t => t.id === work.task && same(work.epoch, workEpoch(t)));
}

export function sourceFor(hub, repo, task) {
  const row = task.branch && hub.tables.branch.get(branchId(repo, task.branch));
  const subject = task.spec?.subject, receipt = subject?.packHead;
  if (!row || !receipt) return row?.task === task.id ? row : undefined;
  if (subject.repo !== repo || receipt.pack !== task.pack || receipt.name !== task.branch ||
      receipt.head !== task.spec.commit || receipt.task !== task.id) return;
  return { ...row, task: task.id, head: receipt.head, epoch: receipt.epoch, round: receipt.round, base_sha: receipt.base,
    joined_commit: subject.commit, joined_tree: subject.tree, patch_id: subject.change };
}

function isQuarantined(hub, agent, personId, source) {
  if (!hub.tables.quarantine) return false;
  return Boolean(
    (agent && quarantined(hub, agent, source)) ||
    (personId && personId !== agent && quarantined(hub, personId, source))
  );
}

// One rule for every repo policy approval: bind to verb, zone, repo, task, round, workEpoch, author,
// machine, active ruleset and exact per-path (before, after) protected entries; expire only before first use.
function approvedPolicy(hub, config, scopes, entries, ruleset, held) {
  if (!entries?.length || !scopes?.length) return false;
  const here = machine(hub), zone = config.zone ?? null;
  const covered = new Set();
  let heldApproved = false;
  for (const scope of scopes) {
    if (!scope?.task || !scope.agent) continue;
    const person = scope.personId ?? "user";
    if (isQuarantined(hub, scope.agent, person, "task/" + scope.task)) continue;
    const rows = hub.tables.hold.all(
      `WHERE kind='act' AND hub=? AND device=? AND zone IS ? AND by=? AND person IS ?
       AND ruleset=? AND state='used' AND used IS NOT NULL`,
      here, here, zone, scope.agent, person, ruleset
    );
    for (const row of rows) {
      if (row.ends != null && row.used > row.ends) continue;
      let parsed;
      try { parsed = JSON.parse(row.words); }
      catch { continue; }
      const args = parsed?.args;
      if (parsed?.verb !== "repo.land" || (parsed.zone ?? null) !== zone || !args ||
          args.repo !== config.id || args.task !== scope.task ||
          (args.round ?? 1) !== (scope.round ?? 1) || !same(args.workEpoch ?? null, scope.workEpoch ?? null) ||
          !Array.isArray(args.entries)) continue;
      if (held && scopes.length === 1 && !args.held) continue;
      const expected = guardDigest({
        device: here, by: scope.agent, person, verb: "repo.land", args, zone: config.zone
      });
      if (row.digest !== expected) continue;
      if (args.held) heldApproved = true;
      for (const entry of args.entries) covered.add(JSON.stringify(entry));
    }
  }
  if (held && !heldApproved) return false;
  return entries.every(entry => covered.has(JSON.stringify(entry)));
}

function expireRepoHolds(hub, config, scope, keepKey = null, why = "Superseded by a newer hand-in.") {
  if (!scope?.task || !scope.agent) return;
  hub.modules.guard?.expirePendingActs?.(hub, {
    zone: config.zone ?? null,
    by: scope.agent,
    keepKey,
    why,
    match: parsed => parsed?.verb === "repo.land" && parsed?.args?.repo === config.id &&
      parsed?.args?.task === scope.task && (parsed?.args?.round ?? 1) === (scope.round ?? 1),
  });
}

export function transport(hub, config, task, { snapshot = false, preview = false, reviewed } = {}) {
  const branchRemoteTips = config.remote && hub.tables.branch
    ? hub.store.all("SELECT DISTINCT remote_head FROM branch WHERE repo=? AND remote_head IS NOT NULL", config.id).map(r => r.remote_head)
    : [];
  const remoteTips = config.remote ? [...new Set([config.trunk_tip, ...branchRemoteTips].filter(Boolean))] : [];
  return {
    policy: { zone: config.zone, trunk: task ? config.trunk_tip : undefined, submodules: Boolean(config.submodules), ref: task && "task/" + task.id, areas: snapshot ? undefined : areasFor(hub, config, task), reviewed,
      remoteTips,
      onPushedSecret({ commit, path: leakPath }) {
        if (!config.remote || !hub.modules.human?.raise) return;
        const zh = hub.setting("userLanguage") === "zh";
        const shortSha = String(commit ?? "").slice(0, 12);
        const where = leakPath ? ` (${leakPath})` : "";
        hub.tx(() => hub.modules.human.raise(hub, {
          type: "step",
          source: "repo/" + config.id,
          zone: config.zone,
          urgent: "exposed secret",
          cause: "secret-rotate:" + config.id + ":" + shortSha + ":" + (leakPath ?? "commit"),
          title: zh ? "检测到已推送到远端的密钥，请立即更换" : "Rotate exposed secret immediately",
          why: zh
            ? `提交 ${shortSha}${where} 已存在于远端历史中，请立即吊销并更换对应的密钥或凭据。`
            : `Commit ${shortSha}${where} is already reachable on the remote; revoke and rotate the exposed credential immediately.`,
          steps: [{
            n: 1,
            do: zh
              ? "立即吊销并更换已泄露的密钥，并按需清理远端历史。"
              : "Revoke and rotate the exposed credential immediately and purge it from remote history if needed."
          }]
        }));
      },
      approve(request, items) {
        const scopes = items?.length ? items : task ? [{
          task: task.id,
          round: task.round ?? 1,
          workEpoch: workEpoch(task) ?? null,
          agent: task.owner ?? "hub",
          personId: task.person ?? task.by ?? "user",
        }] : [];
        const sole = scopes.length === 1 ? scopes[0] : null;
        if (sole && isQuarantined(hub, sole.agent, sole.personId, request.ref ?? "task/" + sole.task)) return false;
        const checkCaller = {
          name: sole?.agent ?? "hub",
          person: sole?.personId ?? "user",
          trust: "swarm",
          zone: config.zone,
          origin: { n: 1, sources: [request.ref ?? config.id] },
        };
        const answer = check(hub, { ...request, from: checkCaller, where: "repo", origin: 0 });
        if (["mask", "refuse"].includes(answer.action)) return false;
        if (answer.forced === "quarantine" || answer.forced === "timeout") return false;
        const ruleset = answer.set, held = answer.action === "hold";
        if (held) request.held = true;
        if (approvedPolicy(hub, config, scopes, request.entries, ruleset, held)) return true;
        if (items?.length || !sole || preview) return false;
        // Purely out-of-area changes (e.g., scratch/report files) with no policy file or guard hold are refused directly without creating a guard case.
        if (request.policyChange === false && !held) return false;
        const actArgs = {
          repo: config.id ?? null,
          task: sole.task ?? null,
          round: sole.round,
          workEpoch: sole.workEpoch,
          paths: request.paths ?? [],
          entries: request.entries ?? null,
          change: request.change ?? null,
          held,
          text: answer.text,
        };
        const key = hash("sha256", JSON.stringify([
          "repo.land", config.zone ?? null, actArgs.repo, actArgs.task, actArgs.round,
          actArgs.workEpoch, sole.agent, sole.personId, ruleset, held,
          actArgs.entries ?? request, hash("sha256", answer.text)
        ]));
        const caller = { ...checkCaller, key };
        const pending = hub.tx(() => {
          expireRepoHolds(hub, config, sole, key);
          return second(hub, caller, { name: "repo.land", far: true }, actArgs);
        });
        return !pending;
      } },
    put: data => hub.objects.put(data), get: id => hub.objects.get(id),
  };
}

export function renew(hub, task) {
  const epoch = task?.given?.work;
  if (!epoch || !task.owner || task.state !== "doing" || task.era) return;
  const repo = localId(task.zone, alias(task) ?? "default");
  const places = hub.tables.place.all("WHERE task=? AND session=? AND repo=? AND role='work' AND state='active'", task.id, task.owner, repo);
  if (places.length !== 1) return;
  const [place] = places;
  const source = hub.tables.branch.get(branchId(repo, place.branch));
  const roundOk = source && (source.round + 1 === task.round && task.round >= 2 || source.round === task.round && source.state === "open");
  if (!source || source.task !== task.id || task.branch && source.name !== task.branch ||
    !["handed", "open"].includes(source.state) || !roundOk || !same(place.epoch, source.epoch) ||
    !Array.isArray(source.epoch) || epoch[0] < source.epoch[0] || epoch[0] === source.epoch[0] && epoch[1] <= source.epoch[1]) return;
  hub.tx(() => {
    hub.tables.place.set(place.id, { epoch, last_used: hub.now() });
    hub.tables.branch.set(source.id, { epoch, round: task.round, state: "open", joined_commit: null, joined_tree: null,
      patch_id: null, updated: hub.now() });
  });
}

export function near(hub, args, caller) {
  const id = args.task ?? args.id, task = hub.modules.task.resolve(hub, id);
  const config = binding(hub, { zone: task.zone, repo: alias(task) });
  if (!args.stale && task.owner && task.owner !== caller.name) throw right("Not the task owner");
  if (!args.stale) renew(hub, task);
  const work = hub.tables.place.first(
    `WHERE session=? AND repo=? AND cwd=? AND role='work' AND ${args.stale ? "state IN ('active','idle')" : "state='active'"} ORDER BY created DESC`,
    caller.name, config.id, caller.cwd ?? null);
  if (!work || (work.task !== task.id ? !shared(hub, work, task) : !args.stale && !same(work.epoch, workEpoch(task)))) {
    const assigned = hub.tables.place.first(
      "WHERE session=? AND task=? AND role='work' AND state='active' ORDER BY created DESC",
      caller.name, task.id
    ) ?? hub.tables.place.first(
      "WHERE session=? AND repo=? AND role='work' AND state='active' ORDER BY created DESC",
      caller.name, config.id
    );
    throw right(assigned?.cwd ? "Use the assigned workplace: " + assigned.cwd : "Use the assigned workplace");
  }
  const source = hub.tables.branch.get(branchId(config.id, work.branch));
  return handNear({ task: task.id, cwd: work.cwd, base: source?.base_sha ?? config.trunk_tip, round: task.round ?? 1, epoch: work.task === task.id ? work.epoch : workEpoch(task), preview: Boolean(args.preview) }, transport(hub, config, task, { preview: Boolean(args.preview) }));
}

export async function receive(hub, hand, caller, { preview = false } = {}) {
  const task = assignment(hub, hand.task, hand.zone), row = binding(hub, { zone: hand.zone, repo: alias(task) });
  const branch = task.branch ? hub.tables.branch.get(branchId(row.id, task.branch)) :
    hub.tables.branch.first("WHERE task=? AND repo=? AND state IN ('open','handed')", task.id, row.id);
  if (!branch || !["open", "handed"].includes(branch.state) || task.owner && task.owner !== caller.name) throw right("Stale assignment");
  const sibling = branch.task !== task.id;
  if (sibling && !shared(hub, branch, task)) throw right("Stale assignment");
  const work = sibling ? { ...branch, task: task.id, epoch: workEpoch(task), round: task.round } : branch;
  if (!same(hand.epoch, work.epoch) || hand.round !== work.round) throw right("Stale assignment");
  const store = storeOf(hub, await currentRepo(hub, row));
  const replaces = hand.sequence == null && task.state === "verify" && task.spec?.proof;
  if (replaces && hand.commit === work.head) throw problemOf("state", "This commit is already under review.");
  const requireChangeFrom = !preview && hand.sequence == null ? hand.base : null;
  const noChangeError = () => problemOf("state",
    `T${task.number} has no committed changes to hand in. Commit your changes in the assigned checkout and run swarm task hand T${task.number} again, or if no repository change is needed, tell your lead (or mark the point already / drop the task).`);
  if (requireChangeFrom && hand.commit === requireChangeFrom) throw noChangeError();
  const io = { ...transport(hub, row, task, { snapshot: hand.sequence != null, preview }), preview, replaces, requireChangeFrom, noChangeError, live: attempt =>
    (!replaces || hub.tables.task.get(task.id)?.spec?.proof === replaces) &&
    (!sibling || shared(hub, branch, hub.tables.task.get(task.id))) && current(hub, { ...work, session: task.owner }, attempt) };
  if (hub.modules.task.target(hub, task)) {
    const base = moduleBase(hub, row, task) ?? work.base_sha;
    io.join = (store, input) => integrate(store, { ...input, base });
  }
  const result = await intake(store, hand, io);
  if (result.stale || !io.live(hand)) throw problemOf("state", "Stale assignment; retained as evidence only");
  if (hand.sequence != null) return { saved: result.saved };
  const subject = { commit: result.joined_commit, tree: result.joined_tree, base: store.tip, change: result.patch_id, repo: row.id,
    conflict: result.conflict };
  if (task.pack) subject.packHead = { task: task.id, pack: task.pack, name: work.name, head: hand.commit, base: hand.base, round: hand.round, epoch: hand.epoch };
  if (preview) {
    if (result.conflict) throw problemOf("clash", "The task assignment changed");
    return subject;
  }
  const counts = await git(store.dir, ["rev-list", "--left-right", "--count", hand.commit + "..." + store.ref]);
  const [ahead, behind] = counts.split(/\s+/).map(Number);
  const joined = hub.tx(() => {
    if (!io.live(hand)) throw right("The task assignment changed");
    expireRepoHolds(hub, row, { task: task.id, round: task.round ?? 1, agent: task.owner ?? "hub" }, null, "Handed in cleanly.");
    hub.tables.branch.set(work.id, { head: hand.commit, state: "handed", joined_commit: result.joined_commit,
      joined_tree: result.joined_tree, patch_id: result.patch_id, conflict: result.conflict ?? null, ahead, behind, updated: hub.now() });
    if (result.conflict) hub.emit("repo.conflict", { zone: task.zone, ref: "task/" + task.id, level: 2, data: { files: result.conflict } });
    return subject;
  });
  if (joined.conflict) throw Object.assign(new Error("Conflict in " + joined.conflict.slice(0, 8).join(", ")), { code: "clash" });
  return joined;
}

export function save(hub, args) {
  const work = hub.tables.place.get(args.place);
  if (!work || work.task !== args.task || !same(work.epoch, args.epoch)) throw right("Stale workplace");
  const task = assignment(hub, args.task, work.zone), config = binding(hub, work);
  const source = hub.tables.branch.get(branchId(config.id, work.branch));
  return snapshot({ ...args, cwd: work.cwd, branch: work.branch, base: source.base_sha, round: source.round }, transport(hub, config, task, { snapshot: true }));
}

function retained(hub, row, detail) {
  hub.tx(() => {
    const current = hub.tables.place.get(row.id);
    if (current?.state !== row.state || current.recovery?.retained) return;
    hub.tables.place.set(row.id, { recovery: { ...current.recovery, retained: true } });
    hub.emit("repo.left", { zone: row.zone, ref: "place/" + row.id, level: 1, detail });
  });
}

export async function cleanup(hub, budget = {}) {
  let bytes = 0;
  for (const row of hub.tables.place.all("WHERE state IN ('idle','removing') ORDER BY last_used")) {
    const task = row.task && hub.tables.task.get(row.task);
    const closed = ["done", "dropped"].includes(task?.state);
    const exclusive = () => Boolean(row.session && hub.tables.session.get(row.session)?.ended != null &&
      !hub.tables.session.count("cwd=? AND ended IS NULL", row.cwd) &&
      !hub.store.value("SELECT count(*) FROM shift WHERE session=? AND ended IS NULL", row.session) &&
      !hub.tables.lease.count("(task=? OR session=?) AND ended IS NULL", row.task, row.session));
    if (!exclusive() || !closed && hub.now() - row.last_used < 7 * 86_400_000) continue;
    const store = storeOf(hub, binding(hub, row));
    const branch = hub.tables.branch.get(branchId(row.repo, row.branch));
    let proof;
    try {
      proof = await inspect(store, row, branch);
    } catch (error) {
      retained(hub, row, error.message);
      continue;
    }
    if (!reclaim(row, { ...proof, exclusive: exclusive(), closed }, hub.now())) {
      retained(hub, row);
      continue;
    }
    const released = await remove(store, row, () => hub.tx(() => {
      const current = hub.tables.place.get(row.id);
      if (!exclusive() || branch && hub.tables.branch.get(branch.id)?.head !== branch.head ||
          current?.state !== row.state || current.commit_id !== row.commit_id || hub.tables.task.get(row.task)?.state !== task?.state) return false;
      return hub.tables.place.set(row.id, { state: "removing", bytes: proof.bytes });
    }));
    if (!released) continue;
    hub.tx(() => hub.tables.place.set(row.id, { state: "removed" }));
    bytes += proof.bytes;
    if (budget.bytes && bytes >= budget.bytes) break;
  }
  return { bytes };
}
