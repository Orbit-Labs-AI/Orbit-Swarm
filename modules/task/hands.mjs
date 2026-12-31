const quarter = 15 * 60_000;

export function splitHands(hub, parent, kind, by) {
  const { limits, tags, areas, kit, data, v, done, sheet } = parent.spec;
  const { hands, budget, ...part } = limits;
  if (hands.count > 100) throw Error("split more than 100 hands into smaller modules");
  for (let i = 0; i < hands.count; i++) {
    const name = parent.id + "-hand-" + (i + 1);
    const who = hands.who ? [hands.who[i]] : part.who;
    if (part.who && !who.every(a => part.who.includes(a))) throw Error("a hand cannot widen who may work");
    hub.modules.task.add(hub, {
      zone: parent.zone, parent: parent.id, title: parent.title + " (" + (i + 1) + ")", kind,
      model: parent.model, class: parent.class, priority: parent.priority, due: parent.due, size: parent.size,
      branch: hands.best ? name : undefined, proof: !hands.best && sheet?.conditions.length ? "none" : undefined, state: "waiting", id: name,
      spec: { areas, tags, kit, data, v, repo: parent.spec.repo, private: parent.spec.private, limits: { ...part, who },
        ...(hands.best && { rival: true, done, sheet }) }
    }, by);
  }
}

export function rivals(hub, id) {
  const { task } = hub.tables, module = task.get(id);
  if (!module?.spec?.limits?.hands?.best || module.state !== "doing") return;
  const parts = task.all("WHERE parent=? AND era IS NULL", id);
  const passed = parts.filter(t => t.state === "done" && t.spec?.candidate).sort((a,b) => a.spec.candidate.order - b.spec.candidate.order);
  const live = parts.filter(t => !["held", "done", "dropped"].includes(t.state));
  const { move } = hub.modules.task, key = "task.rival/" + id;
  if (!passed.length) {
    if (live.length) return;
    hub.later(key);
    return move(hub, id, module.spec.limits.else === "drop" ? "dropped" : "held", "hub", { text: "no rival passed" });
  }
  const first = passed[0], base = first.finished + (first.finished - (first.started ?? first.finished));
  const due = {}, times = [];
  for (const t of live) {
    const deadline = t.started == null ? null : module.spec.rivalDue?.[t.id] ?? Math.max(base, t.started + quarter);
    if (deadline != null && deadline <= hub.now()) {
      move(hub, t.id, "dropped", "hub", { text: "the time for this candidate ended" });
      for (const lease of hub.tables.lease.all("WHERE task=? AND ended IS NULL", t.id))
        hub.after(() => hub.modules.resource.release(hub, lease.id, { why: "withdrawn" }));
    } else {
      due[t.id] = deadline;
      if (deadline != null) times.push(deadline);
    }
  }
  hub.at(key, times.length ? Math.min(...times) : undefined, () => hub.tx(() => rivals(hub, id)));
  if (Object.keys(due).length) {
    task.set(id, { spec: { ...module.spec, rivalDue: due } });
    return;
  }
  const winner = passed.reduce((a, b) => b.spec.candidate.best > a.spec.candidate.best ? b : a);
  const spec = { ...module.spec, rivalDue: {}, winner: winner.id, commit: winner.spec.commit, subject: winner.spec.subject };
  spec.participants = hub.modules.task.participants(hub, winner.id);
  const repo = hub.modules.repo;
  const landing = repo.configured(hub, module) && repo.moduleHead(hub, module, spec, winner);
  if (landing === null) return move(hub, id, "held", "hub", { text: "The winning submission is no longer available." });
  move(hub, id, landing ? "landing" : "done", "hub", { ...landing, spec, met: true, score: winner.score, bundle: winner.bundle });
  for (const t of passed) if (t !== winner) move(hub, t.id, "dropped", "hub", { text: "another candidate was selected" });
}
