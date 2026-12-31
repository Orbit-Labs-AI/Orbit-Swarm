import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { problemOf } from "../../core/answer.mjs";
import { local, may, need } from "../../core/rights.mjs";
import { span } from "../../core/text.mjs";
import { alias, areasFor, binding, branchId, cleanup, localId, renew, sourceFor, storeOf, transport, workEpoch } from "./workplace.mjs";
import { collect } from "./parts.mjs";
import { assemble, intent, move, undo } from "./land.mjs";
import { choose, decide } from "./queue.mjs";
import { conditions, requireForge, revise } from "./conditions.mjs";
import { deliver } from "./store.mjs";
import { reconcile, restoreNotes, note, signer, transferNotes } from "./provenance.mjs";
import { exclusive, git, readRef, update } from "./git.mjs";
import { behind } from "./trunk.mjs";
import { compensate, paired, providerOf } from "./pair.mjs";
import { follow, health, refresh, splitChecks } from "./guard.mjs";
import { warnConflicts } from "./bundle.mjs";
import { askForSignIn, ensurePull, forgeIO, kick, landed, localHost } from "./sync.mjs";
import { halted } from "../human/halt-scope.mjs";
import { reportSecretSeen } from "../../core/scrub.mjs";

const live = hub => hub.live.repo ??= { lines: new Map(), blocked: new Map(), watching: new Map() };
const onHold = (hub, config) => Boolean(hub.modules.human?.halted?.(hub, { zone: config.zone })?.length);
const digest = data => "sha256:" + hash("sha256", JSON.stringify(data));
const terminal = new Set(["met", "unmet", "undecided"]);
const items = row => row.groups.flat();
const channel = row => row.store_id + ":" + row.base;
const paused = (hub, task) => Boolean(task && halted(hub, "task/" + task.id).length);

export function evidence(hub, config, task, branch) {
  const issue = task.spec?.git?.issue;
  const item = hub.tables.landing_item.first("WHERE task=? AND state='landed' ORDER BY landing DESC", task.id);
  return {
    branch, pull: hub.tables.pull.first("WHERE repo=? AND task=? ORDER BY at DESC", config.id, task.id),
    issue: issue && hub.tables.issue.first("WHERE repo=? AND number=? AND task=?", config.id, Number(String(issue).replace(/^#/, "")), task.id),
    landed: item && { ...item, confirmed: hub.tables.landing.get(item.landing)?.state === "landed" && config.trunk_state !== "diverged" },
  };
}

export function want(hub, id, fields, caller, previous) {
  const task = hub.modules.task.resolve(hub, id);
  const who = caller.name === "user" && caller.role === "user" && !caller.person ? local : caller;
  need(hub, who, "work", task.zone);
  const prior = previous ?? task, options = prior.spec?.git ?? {};
  if (fields.issue != null && !/^#?[1-9]\d*$/.test(String(fields.issue))) throw problemOf("usage", "Give a positive issue number");
  if (fields.pull && !["none", "draft", "open"].includes(fields.pull)) throw problemOf("usage", "Unknown pull request mode");
  if (fields.merge && !["merge", "squash", "rebase"].includes(fields.merge)) throw problemOf("usage", "Unknown merge mode");
  const config = binding(hub, { zone: task.zone, repo: fields.repo ?? alias(task) });
  requireForge(config, { ...options, ...fields });
  if (fields.with) fields = { ...fields, with: hub.modules.task.resolve(hub, fields.with).id };
  const branch = hub.tables.branch.first("WHERE task=? AND repo=? ORDER BY updated DESC", task.id, config.id);
  const original = { ...options, state: task.state, head: branch?.head, before: options.before ?? config.before,
    branch: prior.branch, pull: options.pull ?? config.pulls };
  const { reopen } = revise(original, fields, evidence(hub, config, { ...task, spec: { git: { ...options, ...fields } } }, branch),
    { owner: who.name === (task.person ?? task.by), lead: may(hub, who, "lead", task.zone) });
  if (reopen) hub.modules.task.reopen(hub, task.id, caller.name, "New Git conditions require follow-up work");
  const current = hub.tables.task.get(task.id);
  const { branch: name, ...git } = fields;
  return hub.modules.task.move(hub, task.id, current.state, caller.name, {
    spec: { ...current.spec, git: { ...options, ...git } }, ...(name !== undefined && { branch: name }) });
}

export function selectHead(hub, task, spec) {
  const repo = localId(task.zone, alias(task) ?? "default"), source = sourceFor(hub, repo, task);
  if (source?.task !== task.id || !source.head) return "held";
  if (source.state === "landed" || source.state === "collected") return "done";
  if (!["handed", "landing"].includes(source.state) || source.head !== task.spec.commit) return "held";
  if (spec.commit !== source.head || source.round !== task.round) {
    const subject = spec.subject;
    if (!spec.commit || subject?.repo !== repo || subject.kind !== "tree" || !subject.commit) return "held";
    hub.tables.branch.set(source.id, { head: spec.commit, joined_commit: subject.commit, joined_tree: subject.tree,
      patch_id: subject.change, epoch: workEpoch(task), round: task.round, state: "handed", updated: hub.now() });
  }
  return spec.rival ? "done" : "landing";
}

function candidate(hub, row, task, enroll = false) {
  const source = sourceFor(hub, row.id, task);
  if (!source?.head || source.task !== task.id || !["handed", "landing"].includes(source.state) || paused(hub, task) ||
      task.spec?.commit && task.spec.commit !== source.head || !["green", "red"].includes(row.trunk_state) || task.state !== "landing" ||
      task.round !== source.round || hub.modules.trouble?.pending(hub, task.id)) return;
  const submitted = task.spec?.subject;
  const accepted = task.spec?.exception && !task.given?.work && submitted?.kind === "tree" && submitted.commit &&
    submitted.repo === row.id && submitted.commit === source.joined_commit && task.spec.commit === source.head;
  if (!accepted && digest(workEpoch(task)) !== digest(source.epoch)) return;
  const spec = task.spec ?? {}, git = spec.git ?? {}, rules = { ...git, head: source.head, before: git.before ?? row.before, pull: git.pull ?? row.pulls };
  requireForge(row, rules);
  const facts = evidence(hub, row, task, source);
  if (row.protected && rules.pull === "none") rules.pull = "open";
  if (enroll) ensurePull(hub, row, task, source, facts.pull, rules.pull);
  const { before } = conditions(rules, facts);
  const needs = hub.store.all("SELECT e.needs FROM edge e JOIN task t ON e.needs=t.id WHERE e.task=? AND t.state!='done'", task.id);
  const person = task.person ?? task.by, identity = hub.tables.person?.get(person);
  const proof = Number(task.proof);
  const record = proof && hub.tables.proof?.get(proof);
  if (record && record.state !== "met") return;
  const pair = paired(hub, task);
  if (pair === false) return;
  const proof_digest = digest([task.id, source.head, task.epoch, task.round, record?.key, task.proof, spec, pair]);
  return { task: task.id, title: task.title, why: task.why, proof_digest, pair, epoch: task.epoch, workEpoch: source.epoch, round: task.round,
    branch: source.name, base_sha: source.base_sha, head: source.head, repo: row.id, zone: task.zone, pull: facts.pull?.number,
    trunk: git.into ?? row.base, before, merge_mode: git.merge ?? row.merge, priority: task.priority, at: task.changed,
    repair: Boolean(spec.repair || spec.revert), pack: task.pack, areas: areasFor(hub, row, task),
    packSize: task.pack ? hub.tables.task.count("zone=? AND pack=? AND state NOT IN ('done','dropped')", task.zone, task.pack) : 1,
    needs: needs.map(r => r.needs), author_mode: row.author_mode, agent: task.owner, personId: person,
    person: { name: identity?.name ?? person, email: identity?.email ?? person + "@swarm.local" },
    coauthor: row.coauthor, show_model: row.show_model, model: task.model };
}

function sheetFor(hub, row) {
  const files = [...new Set(items(row).flatMap(i => i.files))];
  const check = hub.modules.check;
  const lines = new Set(items(row).flatMap(i => hub.tables.task.get(i.task)?.spec?.checks ?? []));
  const touched = check.touched?.(hub, row.zone, files) ?? [];
  const { land } = splitChecks(touched, row.land_minutes, hub.tables.repo.get(row.repo).auto?.check);
  for (const c of land) lines.add(c.line ?? "check: " + c.name);
  const module = hub.tables.task.get(items(row)[0].task);
  const recheck = module.kind === "module" && module.spec.subject?.tree !== row.tree && !module.spec.exception
    ? module.spec.sheet : null;
  return check.sheet(hub, [...lines], { zone: row.zone, recheck });
}

export function valid(hub, row) {
  const config = hub.tables.repo.get(row.repo);
  if (!config || Boolean(config.protected) !== Boolean(row.protected) || config.remote !== row.remote || config.trunk_tip !== row.tip || config.trunk_state === "red" && items(row).some(i => !i.repair)) return false;
  for (const item of items(row)) {
    const task = hub.tables.task.get(item.task), current = task && candidate(hub, config, task);
    if (paused(hub, task) || !current?.before || current.proof_digest !== item.proof_digest || current.merge_mode !== item.merge_mode) return false;
  }
  if (row.sheet.digest !== sheetFor(hub, row).digest) return false;
  if (row.state === "checking" || row.state === "isolating") return true;
  const proof = hub.tables.proof.get(row.proof);
  return proof?.state === "met" && proof.subject.commit === row.made && proof.sheet.digest === row.sheet.digest;
}

function persist(hub, row, ended = false) {
  const { id, state, proof, made, tree, bundle, landed_bundle, actual, why } = row;
  hub.tables.landing.set(id, { state, proof, made, tree, bundle, landed_bundle, actual, why, journal: row,
    ended: ended ? hub.now() : null });
  if (ended) hub.after(() => {
    const { blocked } = live(hub);
    for (const other of blocked.get(id) ?? []) {
      const config = hub.tables.repo.get(other);
      if (config) queue(hub, config, true);
    }
    blocked.delete(id);
  });
}

function returned(hub, unit, why, files = []) {
  const revisit = [];
  for (const item of unit) {
    hub.tables.branch.set(branchId(item.repo, item.branch), { state: "open", conflict: files.length ? files : null });
    hub.emit(why === "conflict" ? "repo.conflict" : "repo.failed", {
      zone: item.zone, by: "hub", level: 2, ref: "task/" + item.task,
      ...(why === "conflict" && { class: "repository", code: "conflict", thing: "repo/" + item.repo }),
      data: { title: item.title, files, ...(why === "conflict" && { code: "conflict" }) },
      detail: why + (files.length ? ": " + files.join(", ") : "")
    });
    const task = hub.tables.task.get(item.task);
    if (why === "conflict" && task.state === "landing" && task.kind !== "module") revisit.push(task);
    else hub.modules.task.move(hub, item.task, "held", "hub", { text: why });
  }
  if (revisit.length) hub.modules.task.sendBack(hub, revisit, "hub", "Resolve the merge conflict in " + files.join(", "));
}

async function prepare(hub, config, store) {
  const eligible = [];
  for (const task of hub.tables.task.all("WHERE zone=? AND state='landing' AND era IS NULL", config.zone)) {
    if (localId(task.zone, alias(task) ?? "default") !== config.id) continue;
    const parent = hub.modules.task.target(hub, task);
    const item = candidate(hub, config, task, !parent);
    if (!item) continue;
    if (parent) await collect(hub, config, store, item, parent, () =>
      candidate(hub, config, hub.tables.task.get(task.id))?.proof_digest === item.proof_digest);
    else eligible.push(item);
  }
  const { groups, held } = choose(eligible, { ...config, repo: config.id, trunk: config.base });
  for (const { group, why } of held) hub.tx(() => returned(hub, group, why));
  if (!groups.length) return;
  const linked = groups.findIndex(group => group.some(item => item.pair || hub.tables.task.get(item.task).kind === "module"));
  if (linked !== -1) groups.splice(linked || 1);
  const tip = config.trunk_tip;
  const io = transport(hub, config);
  const ssh = config.sign_key && await signer(store, config.sign_key);
  const built = await assemble(store, tip, groups, { policy: io.policy, ssh });
  return hub.tx(() => {
    for (const problem of built.blocked) {
      if (problem.secretLeak) {
        reportSecretSeen(hub, {
          where: "commit", ref: "repo/" + config.id, zone: config.zone, by: "hub",
          file: problem.file, pushed: problem.pushed
        });
      }
      if (problem.why !== "dependency") returned(hub, problem.unit, problem.detail ?? problem.why, problem.files);
    }
    if (!built.groups.length) return;
    const row = { zone: config.zone, store_id: config.store_id, repo: config.id, trunk: config.base, at: hub.now(),
      state: "checking", tip, made: built.made, tree: built.tree, groups: built.groups, answers: {}, remote: config.remote,
      protected: config.protected, pair: built.groups[0][0].pair, pull: built.groups[0][0].pull, signing: ssh?.fingerprint, land_minutes: config.land_minutes };
    row.sheet = sheetFor(hub, row);
    if (row.sheet.conditions.some(c => c.recheck && (c.paid || c.cost > 0 || c.needs?.dollars > 0))) {
      returned(hub, items(row), "The changed tree needs approval for another paid check.");
      return;
    }
    row.id = hub.tables.landing.add(row);
    let seq = 0;
    for (const item of items(row)) {
      const id = row.id + ":" + ++seq;
      hub.tables.landing_item.add({ ...item, id, landing: row.id, seq, at: row.at, state: "checking" });
      hub.tables.branch.set(branchId(row.repo, item.branch), { state: "landing" });
    }
    persist(hub, row);
    return row;
  });
}

async function prove(hub, config, store, row, step) {
  if (step.key !== "full" && row.sheet.conditions.some(c => c.paid || c.cost > 0 || c.needs?.dollars > 0)) {
    throw new Error("An additional paid check needs consent and a budget");
  }
  const selected = step.indices.map(i => row.groups[i]);
  const prefix = step.indices.every((v, i) => v === i);
  let commit = row.tip;
  if (prefix && selected.length) commit = selected.at(-1).at(-1).prefix_commit;
  if (!prefix) {
    const rebuilt = await assemble(store, row.tip, selected, transport(hub, config));
    if (rebuilt.blocked.length) throw new Error("Probe could not be joined");
    commit = rebuilt.made;
  }
  const tree = await git(store.dir, ["rev-parse", commit + "^{tree}"]);
  const subject = { kind: "tree", repo: config.id, commit, base: row.tip, tree };
  const participants = [...new Set(items(row).flatMap(i => hub.modules.task.participants(hub, i.task)))];
  const first = items(row)[0];
  hub.tx(() => {
    row.state = step.key === "full" ? "checking" : "isolating";
    row.probe = { key: step.key, subject };
    row.proof = hub.modules.check.startProof(hub, { about: "landing/" + row.id, round: first.round, epoch: first.epoch,
      subject, sheet: row.sheet, kind: "land", person: first.personId, zone: row.zone, by: "hub", participants,
      private: hub.tables.task.get(first.task).spec?.private,
      only: step.only, trigger: "land/" + row.id + "/" + step.key });
    persist(hub, row);
  });
}

async function verdict(hub, row) {
  const p = hub.tables.proof.get(row.proof);
  if (!p || !terminal.has(p.state)) return false;
  if (digest(p.subject) !== digest(row.probe.subject) || p.sheet.digest !== row.sheet.digest ||
      p.about !== "landing/" + row.id || p.round !== items(row)[0].round || digest(p.epoch) !== digest(items(row)[0].epoch)) {
    throw new Error("The proof no longer belongs to this attempt");
  }
  const facts = hub.modules.check.facts(hub, row.proof), failed = p.lacked ?? facts.failed ?? [];
  const causes = {};
  if (row.probe.key === "full") for (const id of failed) {
    const condition = p.sheet.conditions.find(c => c.name === id);
    causes[id] = condition?.check && await hub.modules.check.again?.(hub, row.proof, condition.check, { joined: p.subject.commit, tip: row.tip });
  }
  row.answers[row.probe.key] = { result: p.state, proof: row.proof, failed, causes };
  row.probe = null;
  return true;
}

async function finish(hub, row) {
  const store = storeOf(hub, hub.tables.repo.get(row.repo)), restores = [];
  for (const item of items(row)) {
    const original = hub.tables.task.get(item.task).spec?.restore;
    if (!original) continue;
    const target = hub.tables.task.get(original);
    if (!target || target.state !== "done") continue;
    const ref = "refs/swarm/reopen/" + row.id + "/" + target.number;
    let head = await readRef(store.dir, ref);
    if (!head) {
      const result = await undo(store, row.actual, [item]);
      if (result.conflict) throw new Error("Reopening requires conflict resolution in " + result.conflict.join(", "));
      head = result.commit;
      await update(store, ref, head);
    }
    restores.push({ target, head });
  }
  hub.tx(() => {
    if (hub.tables.landing.get(row.id).ended != null) return;
    persist(hub, row, true);
    for (const { target, head } of restores) {
      const round = target.round + 1, name = target.branch + "-r" + round;
      hub.modules.task.reopen(hub, target.id, "hub", "The checked revert landed");
      const current = hub.tables.task.get(target.id);
      hub.modules.task.move(hub, target.id, current.state, "hub", { branch: name, round, proof: null });
      hub.tables.branch.set(branchId(row.repo, target.branch), { state: "reverted" });
      hub.tables.branch.add({ id: branchId(row.repo, name), repo: row.repo, name, task: target.id, zone: row.zone, head,
        base: row.trunk, base_sha: row.actual, state: "open", round, epoch: current.epoch, updated: hub.now() });
      hub.emit("repo.reverted", { zone: row.zone, ref: "task/" + target.id, by: "hub", data: { branch: name, round } });
    }
    hub.store.run("UPDATE repo SET trunk_tip=?, updated=? WHERE store_id=? AND base=?", row.actual, hub.now(), row.store_id, row.trunk);
    for (const item of items(row)) {
      const task = hub.tables.task.get(item.task);
      hub.store.run("UPDATE landing_item SET state='landed',landed_commit=? WHERE landing=? AND task=?", item.landed_commit, row.id, task.id);
      hub.tables.branch.set(branchId(row.repo, item.branch), { state: "landed", updated: hub.now() });
      hub.emit("repo.landed", { zone: row.zone, ref: "task/" + task.id, by: task.owner ?? "hub", data: {
        title: task.title, repo: row.repo, commit: item.landed_commit, files: item.files, branch: item.branch, proof: row.proof, time: span(hub.now() - row.at) } });
      landed(hub, row, task, hub.tables.branch.get(branchId(row.repo, item.branch)), item.landed_commit);
      if (!task.spec?.git?.issue) hub.modules.task.move(hub, task.id, "done", "hub", { spec: { ...task.spec,
        staged: undefined, commit: item.landed_commit, subject: { kind: "tree", repo: row.repo, commit: item.landed_commit, tree: item.prefix_tree } } });
    }
  });
}

async function step(hub, config, store, row) {
  if (onHold(hub, config)) return;
  const io = { ...transport(hub, config, undefined, { reviewed: items(row) }), ...forgeIO(hub, config), valid: record => valid(hub, record),
    halted: () => onHold(hub, config),
    persist: record => hub.tx(() => persist(hub, record)), finish: record => finish(hub, record) };
  if (!["moving", "pushing"].includes(row.state)) {
    if (!valid(hub, row)) return hub.tx(() => { persist(hub, { ...row, state: "superseded" }, true); hub.after(() => queue(hub, config, true)); });
    if (row.probe && !await verdict(hub, row)) return;
    if (onHold(hub, config)) return;
    const next = decide(row.groups.length, row.answers);
    if (next.action === "check") return prove(hub, config, store, row, next);
    row.proof = row.answers.full.proof;
    if (next.action === "split") {
      return hub.tx(() => {
        const culprit = row.groups[next.culprit], partner = row.groups[next.partner]?.[0]?.task;
        returned(hub, culprit, "Failed in isolation" + (partner ? " with " + partner : ""));
        hub.tables.landing.set(row.id, { culprit: culprit[0].task, pair_with: partner });
        persist(hub, { ...row, state: "split" }, true);
        hub.after(() => queue(hub, config));
      });
    }
    if (next.action !== "move") {
      return hub.tx(() => {
        const why = next.why ?? next.action;
        persist(hub, { ...row, state: "failed", why }, true);
        for (const item of items(row)) if (hub.tables.task.get(item.task).kind === "module") {
          hub.tables.branch.set(branchId(row.repo, item.branch), { state: "handed" });
          hub.modules.task.move(hub, item.task, "held", "hub", { text: row.answers.full?.failed?.join(", ") || why });
          hub.after(() => queue(hub, config));
        }
      });
    }
    if (onHold(hub, config)) return;
    row = await intent(store, { ...row, state: "gating" }, io);
  }
  if (onHold(hub, config)) return;
  if (items(row).some(item => paused(hub, hub.tables.task.get(item.task))))
    return hub.tx(() => { persist(hub, { ...row, state: "superseded", why: "paused" }, true); hub.after(() => queue(hub, config, true)); });
  const result = await move(store, row, io);
  if (result.paused) return;
  if (result.state === "landed") {
    await deliverOnce(hub, config, store, result);
    await cleanup(hub);
    return queue(hub, config, true);
  }
  if (result.state !== "pushing") hub.tx(() => {
    persist(hub, result, true);
    if (result.competing) {
      for (const item of items(result)) {
        const id = branchId(item.repo, item.branch), branch = hub.tables.branch.get(id);
        if (branch?.head === item.head && branch.state === "landing") hub.tables.branch.set(id, { state: "handed" });
      }
      hub.after(() => queue(hub, config, true));
    }
    if (result.refused) {
      const detail = result.why || `Git push was refused by remote for ${config.id}.`;
      hub.emit("repo.failed", {
        zone: config.zone, ref: "repo/" + config.id, by: "hub", level: 2,
        class: "repository", code: "push.refused", thing: "repo/" + config.id,
        text: detail, detail,
        data: { repo: config.id, why: result.why ?? "push refused", code: "push.refused" }
      });
      for (const item of items(result)) {
        hub.tables.branch.set(branchId(item.repo, item.branch), { state: "handed" });
        hub.modules.task.move(hub, item.task, "held", "hub", { text: result.why });
      }
    }
  });
  if (result.refused) await compensate(hub, result, reverse);
}

function undelivered(hub, config) {
  const latest = hub.tables.landing.first("WHERE repo=? AND state='landed' ORDER BY id DESC", config.id);
  if (latest?.actual && latest.actual !== hub.tables.repo_local.get(config.id)?.delivered) return latest;
}

async function deliverOnce(hub, config, store, row) {
  const local = hub.tables.repo_local.get(config.id);
  if (!row.groups) {
    const retained = row.journal?.groups?.flat();
    const recorded = hub.tables.landing_item.all("WHERE landing=? ORDER BY seq", row.id);
    const tip = await readRef(store.dir, store.ref);
    if (!retained?.length || retained.length !== recorded.length || hub.tables.proof.get(row.proof)?.state !== "met") {
      throw new Error("Missing landing evidence; confirm delivery manually");
    }
    for (const [index, item] of recorded.entries()) {
      const expected = { ...retained[index], tip, repo: config.id, trunk: config.base };
      if (!await reconcile(store, row, item, expected, transport(hub, config, undefined, { reviewed: retained }))) throw new Error("The landing evidence does not match");
    }
  }
  const signing = row.signing ?? row.journal?.signing;
  if (signing) {
    const subjects = (row.groups ?? row.journal.groups).flat().map(item => ({ ...item, landing: row.id }));
    let bytes;
    if (row.notes_digest) {
      bytes = await hub.objects.get(row.notes_digest);
      if (!bytes || hash("sha256", bytes) !== row.notes_digest) throw new Error("Missing retained proof notes");
    } else {
      const ssh = await signer(store, signing), packets = [];
      for (const item of subjects) packets.push(await note(item, ssh.sign));
      bytes = Buffer.from(JSON.stringify(packets));
      const notes_digest = await hub.objects.put(bytes);
      if (notes_digest !== hash("sha256", bytes)) throw new Error("Could not retain proof notes");
      hub.tx(() => hub.tables.landing.set(row.id, { notes_digest }));
    }
    await restoreNotes(store, subjects, JSON.parse(bytes.toString()));
    await transferNotes(store, local.user_path);
  }
  const previous = hub.store.value(`SELECT l.actual FROM landing l JOIN repo_local r ON r.id=l.repo AND r.delivered=l.actual
    WHERE l.store_id=? AND l.trunk=? AND r.user_path=? AND l.state='landed' ORDER BY l.id DESC LIMIT 1`,
    config.store_id, config.base, local.user_path);
  const outcome = await deliver(store, { user: local.user_path, commit: row.actual, previous: previous ?? null, into: config.local_into });
  const into_state = config.local_into ? (outcome.advanced ? "advanced" : outcome.reason) : null;
  hub.tx(() => {
    hub.tables.repo_local.set(config.id, { delivered: row.actual, into_state });
    if (config.local_into && ["checked_out", "diverged", "missing"].includes(outcome.reason)) {
      const zh = hub.setting?.("userLanguage") === "zh";
      const why = outcome.reason === "checked_out"
        ? (zh ? `${config.local_into} 当前已检出，未自动推进。请运行 git merge --ff-only refs/swarm/${config.base}。`
              : `${config.local_into} is checked out, so it was not advanced. Run git merge --ff-only refs/swarm/${config.base}.`)
        : outcome.reason === "diverged"
          ? (zh ? `${config.local_into} 已与 refs/swarm/${config.base} 分叉，未自动推进。请手动合并。`
                : `${config.local_into} has diverged from refs/swarm/${config.base}, so it was not advanced. Merge manually.`)
          : (zh ? `本地分支 ${config.local_into} 不存在，未自动推进。`
                : `Local branch ${config.local_into} does not exist, so it was not advanced.`);
      const title = zh
        ? `已更新 refs/swarm/${config.base}，未推进已配置的 ${config.local_into}`
        : `Updated refs/swarm/${config.base}; ${config.local_into} was not advanced`;
      hub.modules.human?.raise?.(hub, {
        type: "news", zone: config.zone, source: "repo-into/" + config.id, cause: "repo-into:" + config.id,
        title, why, detail: `${config.id} @ ${row.actual.slice(0, 7)} (${outcome.reason})`, data: { file: "repo/" + config.id }
      }, { name: "hub", role: "hub" });
    } else if (config.local_into && (outcome.advanced || outcome.reason === "up_to_date")) {
      hub.modules.human?.settle?.(hub, "repo-into:" + config.id, "local branch updated");
    }
  });
}

async function advance(hub, id) {
  let config = hub.tables.repo.get(id);
  if (hub.closing || !config || onHold(hub, config)) return;
  const open = hub.tables.landing.first("WHERE store_id=? AND trunk=? AND ended IS NULL", config.store_id, config.base);
  if (open && open.repo !== id) {
    const { blocked } = live(hub);
    if (!blocked.has(open.id)) blocked.set(open.id, new Set());
    blocked.get(open.id).add(id);
    return;
  }
  let row = open?.journal;
  if (!row) {
    const pending = undelivered(hub, config);
    if (pending) {
      await deliverOnce(hub, config, storeOf(hub, config), pending);
      if (onHold(hub, config)) return;
    }
  }
  if (!row || !["moving", "pushing"].includes(row.state)) {
    if (["held", "diverged"].includes(config.trunk_state)) return;
    config = await trunk(hub, config, true);
    if (!config || onHold(hub, config)) return;
    if (row && row.tip !== config.trunk_tip) {
      hub.tx(() => persist(hub, { ...row, state: "superseded" }, true));
      row = null;
    }
  }
  const store = storeOf(hub, config);
  if (onHold(hub, config)) return;
  row ??= await prepare(hub, config, store);
  if (row) {
    if (onHold(hub, config)) return;
    await step(hub, config, store, row);
  }
}

export function trunk(hub, initial, landing = false) {
  const { id } = initial;
  return exclusive(channel(initial), async () => {
    let config = hub.tables.repo.get(id);
    if (config.trunk_state === "diverged") return;
    if (config.remote && !landing) return config;
    const store = storeOf(hub, config);
    const source = config.remote ? forgeIO(hub, config).fetch : hub.tables.repo_local.get(id).user_path;
    const event = await refresh(store, source, hub.tables.landing_item.all("WHERE zone=? AND state='landed'", config.zone));
    if (!event.forward || event.tip !== config.trunk_tip) {
      observe(hub, config, event);
      if (!event.forward) return;
      config = hub.tables.repo.get(id);
      const branches = hub.tables.branch.all("WHERE repo=? AND state IN ('open','handed')", id);
      await warnConflicts(store, branches, event.tip, (branch, result, fresh) => hub.tx(() => {
        const current = hub.tables.branch.get(branch.id);
        if (!current || current.head !== branch.head || current.round !== branch.round || current.state !== branch.state) return;
        const task = branch.task && hub.tables.task.get(branch.task);
        if (task && hub.modules.task.target(hub, task)) return;
        if (result.conflict && current.state === "handed" && task?.state === "landing") {
          const group = task.pack ? hub.tables.task.all(`WHERE zone=? AND pack=? AND branch=? AND state='landing' AND era IS NULL`,
            task.zone, task.pack, branch.name).filter(t => localId(t.zone, alias(t)) === id) : [task];
          return returned(hub, group.map(t => ({ repo: id, task: t.id, zone: t.zone, branch: branch.name, title: t.title })),
            "conflict", result.conflict);
        }
        hub.tables.branch.set(branch.id, { conflict: result.conflict ?? null });
        if (fresh) hub.emit("repo.conflict", { zone: branch.zone, ref: "task/" + branch.task, data: { files: result.conflict } });
      }));
    }
    return config;
  });
}

function watchLocal(hub, config) {
  const state = live(hub), { id, base } = config;
  state.watching.get(id)?.controller.abort();
  if (config.remote || !state.off || hub.closing) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, hub.signal]);
  const fault = error => { if (!signal.aborted) hub.fault("watching local Git commits", error); };
  const source = hub.tables.repo_local.get(id).user_path;
  const setup = follow(source, base, signal, () => queue(hub, config, true), fault);
  state.watching.set(id, { controller, ready: setup.catch(fault) });
}

export function observe(hub, config, event) {
  const { repo, effects } = health({ ...config, ...config.health }, event, hub.now());
  hub.tx(() => {
    const { failures, broken, good, red_at, notified, trunk_state, trunk_tip, trunk_why } = repo;
    hub.tables.repo.set(config.id, { trunk_state, trunk_tip, trunk_why, health: { failures, broken, good, red_at, notified } });
    for (const effect of effects) {
      const zone = config.zone, ref = "repo/" + config.id;
      if (effect.kind === "fix") hub.modules.task.add(hub, { zone, kind: "fix", priority: 0, title: "Repair " + config.base,
        spec: { repair: true, repo: config.name } }, "hub");
      if (effect.kind === "due") hub.at("repo.red/" + config.id, effect.at, () => observe(hub, hub.tables.repo.get(config.id), { kind: "due" }));
      if (effect.kind === "human") hub.modules.human?.raise(hub, { source: ref, zone, form: "ask", cause: trunk_state,
        title: "Repository needs attention", why: trunk_why, choices: ["inspect"] });
      const kind = { green: "repo.green", coordinator: "repo.red", touched: "repo.moved", human: "repo.diverged" }[effect.kind];
      if (kind) hub.emit(kind, {
        zone, ref, level: kind === "repo.diverged" || kind === "repo.red" ? 2 : 0,
        ...(kind === "repo.red" && { class: "test", code: "trunk.red", thing: "repo/" + config.id }),
        ...(kind === "repo.diverged" && { class: "repository", code: "moved", thing: "repo/" + config.id }),
        data: { repo: config.id, commit: trunk_tip, ...(kind === "repo.red" && { code: "trunk.red" }), ...(kind === "repo.diverged" && { code: "moved" }), ...effect }
      });
    }
  });
  return effects;
}

export function queue(hub, config, detach = false) {
  if (hub.closing) return;
  const { lines } = live(hub), key = channel(config);
  const pending = (lines.get(key) ?? Promise.resolve()).then(() => advance(hub, config.id))
    .catch(error => {
      if (hub.closing) return;
      if (!askForSignIn(hub, config, error)) hub.emit("repo.failed", { zone: config.zone, ref: "repo/" + config.id, level: 2, detail: error.message });
    })
    .finally(() => { if (lines.get(key) === pending) lines.delete(key); });
  lines.set(key, pending);
  if (!detach) return pending;
}

export function retry(hub, task) {
  if (!task?.zone || task.state !== "landing" || paused(hub, task)) return;
  const row = hub.tables.repo.get(localId(task.zone, alias(task) ?? "default"));
  if (row) return queue(hub, row);
  if (!task.branch) hub.tx(() => hub.modules.task.move(hub, task.id, "done", "hub"));
}

export function begin(hub, args, caller) {
  const task = hub.modules.task.resolve(hub, args.id);
  if (paused(hub, task)) throw problemOf("state", "This task is paused; lift the pause before landing");
  if (!task.branch || task.era || task.state !== "landing") throw problemOf("state", "This task is not ready to land");
  hub.after(() => retry(hub, task));
  return { say: task.id + " queued: " + args.why, next: ["swarm landing list"] };
}

export function freeze(hub, args) {
  const config = binding(hub, args);
  if (["red", "diverged"].includes(config.trunk_state)) {
    throw problemOf("state", "Resolve the trunk failure first");
  }
  const state = args.why ? "held" : "green";
  hub.tables.repo.set(config.id, { trunk_state: state, trunk_why: args.why ?? null });
  if (!args.why) hub.after(() => queue(hub, config));
  return { say: config.id + " " + state, next: ["swarm repo show --zone " + config.zone] };
}

export async function reverse(hub, args) {
  const task = args.id && hub.modules.task.resolve(hub, args.id);
  const config = binding(hub, task ? { zone: task.zone, repo: alias(task) } : args), store = storeOf(hub, config);
  const intervals = hub.store.all("SELECT i.* FROM landing_item i JOIN landing l ON l.id=i.landing WHERE l.repo=? AND i.state='landed' ORDER BY i.landing,i.seq", config.id);
  const wanted = task ? intervals.filter(i => i.task === task.id).slice(-1) : intervals.filter(i => args.commits.includes(i.landed_commit));
  if (!wanted.length || !task && wanted.length !== args.commits.length) throw problemOf("state", "No confirmed landing to undo");
  const tip = await readRef(store.dir, store.ref);
  if (args.expected && tip !== args.expected) throw problemOf("state", "The trunk moved during diagnosis");
  const result = args.prepared ?? await undo(store, tip, wanted);
  if (result.conflict) {
    const later = intervals.filter(i => i.landing > wanted[0].landing && JSON.parse(i.files ?? "[]").some(f => result.conflict.includes(f)));
    throw problemOf("clash", "Conflict: {files} after {tasks}", { files: result.conflict.join(", "), tasks: later.map(i => i.task).join(", ") });
  }
  const revertedTasks = [...new Set([...wanted.map(i => i.task), ...(task ? [task.id] : [])])];
  const dependents = [...new Set(revertedTasks.flatMap(tid =>
    hub.store.all("SELECT task FROM edge WHERE needs = ? AND state = 'valid'", tid).map(r => r.task)
  ))].filter(dep => !revertedTasks.includes(dep));
  const ref = "refs/swarm/revert/" + result.commit;
  if (await readRef(store.dir, ref) !== result.commit) await update(store, ref, result.commit);
  const commit = args.commit ?? (fn => hub.tx(fn));
  const row = commit(() => {
    if (args.expected && hub.tables.repo.get(config.id)?.trunk_tip !== args.expected) throw problemOf("state", "The trunk moved during diagnosis");
    const name = "revert/" + result.commit.slice(0, 16);
    const fix = hub.modules.task.add(hub, { zone: config.zone, kind: "fix", state: "landing", priority: 0,
      branch: name, title: "Revert " + wanted.map(i => i.task).join(", "), why: args.why,
      spec: { repo: config.name, revert: wanted.map(i => i.task), ...(dependents.length && { dependents }), restore: task?.id, checks: args.checks ?? task?.spec?.checks } }, args.by);
    hub.tables.branch.add({ id: branchId(config.id, name), repo: config.id, zone: fix.zone, task: fix.id, name,
      head: result.commit, base: config.base, base_sha: tip, state: "handed", epoch: fix.epoch, round: fix.round, updated: hub.now() });
    hub.after(() => queue(hub, config));
    return fix;
  });
  const depNote = dependents.length ? " (dependent tasks: " + dependents.join(", ") + ")" : "";
  return task ? { id: row.id, dependents, say: row.id + " queued a checked revert" + depNote, next: ["swarm landing list"] } : row.id;
}

export function start(hub) {
  const state = live(hub);
  state.detach = localHost(hub);
  state.off = hub.listen(({ events, remote }) => {
    for (const e of events) {
      if (e.kind === "halt.off") hub.after(() => {
        for (const config of hub.tables.repo.all()) {
          if (!hub.tables.repo_local.get(config.id) || onHold(hub, config)) continue;
          if (undelivered(hub, config) || hub.tables.landing.count("repo=? AND ended IS NULL", config.id) ||
              hub.tables.task.count("zone=? AND state='landing'", config.zone)) queue(hub, config, true);
        }
      });
    }
    if (remote) return;
    for (const e of events) {
      if (e.kind === "repo.bound") watchLocal(hub, hub.tables.repo.get(e.data.repo));
      if (e.kind === "guard.judged" && e.data?.state === "passed") {
        for (const config of hub.tables.repo.all("WHERE zone=? AND remote IS NOT NULL", e.zone)) {
          hub.tx(() => hub.store.run("UPDATE forge_outbox SET state='queued' WHERE repo=? AND state='blocked'", config.id));
          kick(hub, config);
        }
      }
      if (e.kind === "task.doing" || e.kind === "task.changed" && e.data?.epoch) renew(hub, hub.tables.task.get(e.ref.slice(5)));
      if (e.kind === "task.landing" || e.kind === "task.done") {
        const task = hub.tables.task.get(e.ref.slice(5));
        if (task?.state === "landing") {
          retry(hub, task);
          retry(hub, providerOf(hub, task));
        } else if (task?.spec?.git?.with) retry(hub, hub.tables.task.get(task.spec.git.with));
      }
      if (e.kind.startsWith("proof.") && terminal.has(e.kind.slice(6)) && e.data?.about?.startsWith("landing/")) {
        const row = hub.tables.landing.get(Number(e.data.about.slice(8)));
        if (row && !row.ended && e.ref === "proof/" + row.proof) queue(hub, hub.tables.repo.get(row.repo));
      }
      if (e.kind.startsWith("proof.") && e.data?.about?.startsWith("check/") && terminal.has(e.kind.slice(6))) behind(hub, e, observe, reverse);
      if (e.kind === "session.gone") {
        const session = e.ref.slice(8);
        hub.tx(() => hub.store.run("UPDATE place SET state='idle',last_used=? WHERE session=? AND state='active'", hub.now(), session));
        hub.after(() => cleanup(hub));
      }
    }
  });
  for (const refusal of hub.tables.landing.all("WHERE state='held' AND compensation IS NULL AND json_extract(journal,'$.refused')=1")) {
    if (hub.tables.repo_local.get(refusal.repo)) hub.after(() => compensate(hub, refusal.journal, reverse));
  }
  const generation = hub.store.get("SELECT life,note FROM board ORDER BY life DESC LIMIT 1");
  for (const config of hub.tables.repo.all()) {
    const local = hub.tables.repo_local.get(config.id);
    if (!local) continue;
    if (generation?.note === "restore" && !existsSync(join(storeOf(hub, config).dir, "HEAD"))) {
      const zh = hub.setting("userLanguage") === "zh";
      const why = zh ? "备份中没有 Git 仓库。请核对主线，用 swarm repo set 重新绑定后再恢复合入。"
        : "The backup has no Git store. Check the trunk and bind the repository again with swarm repo set before resuming.";
      hub.tx(() => {
        if (config.trunk_state === "green") hub.tables.repo.set(config.id, { trunk_state: "held", trunk_why: why });
        hub.modules.human.raise(hub, { source: "repo/" + config.id, zone: config.zone, form: "ask", cause: "restore:" + config.id + ":" + generation.life,
          title: zh ? "请核对恢复的仓库" : "Review the restored repository", why, choices: ["inspect"] });
      });
      continue;
    }
    watchLocal(hub, config);
    if (local.next == null) hub.tx(() => hub.tables.repo_local.set(config.id, { next: hub.now() + 3_600_000 }));
    if (config.health?.red_at && !config.health.notified) hub.at("repo.red/" + config.id, config.health.red_at + 1_800_000,
      () => observe(hub, hub.tables.repo.get(config.id), { kind: "due" }));
    if (undelivered(hub, config) || hub.tables.landing.count("repo=? AND ended IS NULL", config.id) ||
      hub.tables.task.count("zone=? AND state='landing'", config.zone)) queue(hub, config);
    if (config.remote) kick(hub, config, false, true);
  }
}

export async function stop(hub) {
  const state = live(hub);
  state.off?.();
  state.off = null;
  state.detach?.();
  const watches = [...state.watching.values()];
  for (const watch of watches) watch.controller.abort();
  state.watching.clear();
  await Promise.all(watches.map(watch => watch.ready));
  await Promise.all([...live(hub).lines.values(), ...(hub.live.repoMaintenance ?? [])]);
}
