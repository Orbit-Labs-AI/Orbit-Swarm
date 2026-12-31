import { hash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { filesOnly } from "./store.mjs";
import { alias, binding, branchId, storeOf } from "./workplace.mjs";

export function providerOf(hub, task) {
  const providers = hub.tables.task.all("WHERE zone=? AND era IS NULL AND state!='dropped' AND json_extract(spec,'$.git.with')=?", task.zone, task.id);
  if (providers.length > 1) throw new Error("A paired change needs exactly one provider");
  return providers[0];
}

function sibling(hub, task, peer) {
  if (!peer || task.zone !== peer.zone || task.parent !== peer.parent || peer.era || task.id === peer.id ||
    Boolean(task.private || task.spec.private) !== Boolean(peer.private || peer.spec.private) ||
    (task.person ?? task.by) !== (peer.person ?? peer.by)) throw new Error("A paired change needs two authorized sibling tasks");
  const repo = binding(hub, { zone: task.zone, repo: alias(peer) });
  const primary = binding(hub, { zone: task.zone, repo: alias(task) });
  if (repo.store_id === primary.store_id || task.pack || peer.pack) throw new Error("A paired change needs two independent repositories");
  return repo;
}

export function paired(hub, task) {
  const target = task.spec.git?.with;
  if (target) {
    const peer = hub.tables.task.get(target), repo = sibling(hub, task, peer);
    if (peer.spec.git?.with || providerOf(hub, peer)?.id !== task.id) throw new Error("A pair cannot form a chain");
    const branch = peer.branch && hub.tables.branch.get(branchId(repo.id, peer.branch));
    if (peer.state !== "landing" || repo.trunk_state !== "green" || branch?.state !== "handed" ||
      branch.task !== peer.id || !branch.joined_commit || branch.conflict || branch.round !== peer.round) return false;
    return { role: "provider", task: target, repo: repo.id, head: branch.head, commit: branch.joined_commit, tip: repo.trunk_tip,
      digest: hash("sha256", JSON.stringify([peer.round, peer.epoch, peer.spec])) };
  }
  const provider = providerOf(hub, task);
  if (!provider) {
    const undo = hub.tables.landing.first("WHERE compensation=?", task.id);
    if (!undo) return null;
    const prior = hub.tables.landing.get(undo.journal.pair.landing);
    return { ...prior.journal.pair, role: "undo" };
  }
  const repo = sibling(hub, task, provider);
  if (provider.state !== "done" || repo.trunk_state !== "green") return false;
  const item = hub.tables.landing_item.first("WHERE task=? AND state='landed' ORDER BY landing DESC", provider.id);
  const landed = item && hub.tables.landing.get(item.landing);
  const pin = landed?.journal?.pair, branch = hub.tables.branch.get(branchId(pin?.repo, task.branch));
  if (landed?.state !== "landed" || landed.repo !== repo.id || landed.actual !== repo.trunk_tip || pin?.task !== task.id ||
    !branch?.head || pin.head !== branch.head || pin.tip !== binding(hub, { zone: task.zone, repo: alias(task) }).trunk_tip) return false;
  return { role: "consumer", task: provider.id, repo: repo.id, commit: landed.actual, landing: landed.id };
}

export async function includePeer(hub, config, commit, view) {
  const row = hub.tables.landing.first("WHERE repo=? AND made=? AND ended IS NULL", config.id, commit);
  const pair = row?.journal?.pair;
  if (!pair) return;
  if (!view.git) throw new Error("A path-only check cannot receive a second repository");
  const other = binding(hub, { zone: config.zone, repo: pair.repo });
  const store = storeOf(hub, other);
  if (other.name === "." || other.name === "..") throw new Error("Invalid companion repository name");
  const root = join(view.cwd, ".swarm-peer");
  await mkdir(root, { mode: 0o700 });
  const input = await filesOnly(store.dir, join(root, other.name), pair.commit);
  if (hub.tables.landing.get(row.id)?.ended != null) throw new Error("The paired check is no longer active");
  return [other.name, input];
}

export async function compensate(hub, refused, reverse) {
  const pair = refused.pair;
  if (!refused.refused || pair?.role !== "consumer" || hub.tables.landing.get(refused.id)?.compensation) return;
  const first = hub.tables.landing.get(pair.landing);
  if (first?.actual !== pair.commit || first.state !== "landed" || first.journal.pair.task !== refused.groups[0][0].task) {
    throw new Error("Unconfirmed paired landing");
  }
  await reverse(hub, { id: pair.task, expected: first.actual, why: "Compensate a refused companion landing", by: "hub",
    commit: fn => hub.tx(() => {
      const current = hub.tables.landing.get(refused.id);
      if (current.compensation || !current.journal?.refused) throw new Error("Compensation is no longer pending");
      const fix = fn();
      hub.tables.landing.set(refused.id, { compensation: fix.id });
      return fix;
    }) });
}
