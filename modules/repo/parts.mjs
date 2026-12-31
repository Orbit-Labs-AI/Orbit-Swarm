import { branch, readRef, update } from "./git.mjs";
import { assemble } from "./land.mjs";
import { alias, branchId, localId, moduleBase, transport, workEpoch } from "./workplace.mjs";

export function keepPart(hub, parent, part, epoch) {
  const repo = localId(parent.zone, alias(parent) ?? "default");
  const source = hub.tables.branch.get(branchId(repo, parent.branch));
  const place = hub.tables.place.first("WHERE task=? AND repo=? AND branch=? AND session=? AND role='work' AND state='active'",
    parent.id, repo, parent.branch, parent.owner);
  if (!place || source?.task !== parent.id || source.state !== "open" || part.parent !== parent.id || part.pack) return;
  hub.tables.place.set(place.id, { task: part.id, epoch });
  hub.tables.branch.set(source.id, { task: part.id, epoch, round: part.round });
  return hub.modules.task.move(hub, part.id, part.state, "hub", { branch: parent.branch });
}

export function moduleHead(hub, parent, spec, winner) {
  const repo = localId(parent.zone, alias(parent) ?? "default"), name = branch(parent.branch ?? parent.zone + "/" + parent.id);
  const id = branchId(repo, name), old = hub.tables.branch.get(id), config = hub.tables.repo.get(repo);
  const { subject, commit } = spec;
  if (!config || !commit || subject?.repo !== repo || subject.kind !== "tree") return null;
  const source = winner && hub.tables.branch.get(branchId(repo, winner.branch));
  if (winner && (source?.task !== winner.id || source.head !== commit || source.state !== "handed")) return null;
  if (old && old.task !== parent.id) {
    const kept = hub.tables.task.get(old.task);
    if (!spec.splitOf || kept?.parent !== parent.id || !["done", "dropped"].includes(kept.state)) return null;
    if (kept.branch === name) hub.modules.task.move(hub, kept.id, kept.state, "hub", { branch: null, finished: kept.finished });
  }
  hub.tables.branch.put({ id, name, repo, zone: parent.zone, task: parent.id, epoch: workEpoch(parent), round: parent.round,
    head: commit, joined_commit: subject.commit, joined_tree: subject.tree, base: config.base,
    base_sha: source?.base_sha ?? subject.base, state: "handed", updated: hub.now() });
  return { branch: name };
}

// Parts use the same content and merge gates, but never a pull request, a trunk landing or an external issue.
export async function collect(hub, config, store, item, parent, current) {
  const { task } = hub.modules;
  const valid = () => {
    const row = hub.tables.task.get(parent.id);
    return row?.state === "doing" && row.round === parent.round && row.spec.commit === parent.spec.commit &&
      task.target(hub, hub.tables.task.get(item.task))?.id === parent.id && current();
  };
  const hold = text => hub.tx(() => {
    if (current()) task.move(hub, item.task, "held", "hub", { text });
  });
  if (!valid()) return hold("The module is not collecting this part.");
  const part = hub.tables.task.get(item.task);
  try {
    const tip = moduleBase(hub, config, part) ?? item.base_sha;
    const result = await assemble(store, tip, [[{ ...item, merge_mode: "squash" }]], transport(hub, config, part));
    const blocked = result.blocked[0];
    if (blocked) return hold(blocked.detail ?? [blocked.why, ...blocked.files ?? []].join(" "));
    const ref = "refs/swarm/module/" + parent.number + "/" + parent.round;
    await update(store, ref, result.made, await readRef(store.dir, ref) ?? undefined);
    hub.tx(() => {
      if (!valid()) return hold("The module changed while collecting this part.");
      const spec = hub.tables.task.get(parent.id).spec;
      const subject = { kind: "tree", repo: config.id, commit: result.made, tree: result.tree,
        base: spec.staged ? spec.subject.base : tip };
      const participants = [...new Set([...task.participants(hub, parent.id), ...task.participants(hub, part.id)])];
      task.move(hub, parent.id, "doing", "hub", { spec: { ...spec, participants, staged: true, commit: result.made, subject } });
      hub.tables.branch.set(branchId(config.id, item.branch), { state: "collected", updated: hub.now() });
      task.move(hub, part.id, "done", "hub", { spec: { ...part.spec, staged: undefined } });
    });
  } catch (error) {
    hold(error.message);
  }
}
