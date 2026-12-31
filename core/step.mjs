export function stepper({ item, waits, gather, next, apply }) {
  return function look(hub, id) {
    for (let effects = 0; ; effects++) {
      const row = item(hub, id);
      if (!row || !waits(row)) return;
      if (row.type?.aside) {
        const { board, scope, id: name, v } = row.type;
        return { refs: ["type/" + board + "/" + (scope ?? "") + ":" + name + "@" + v] };
      }
      const { values, refs, blocked, next: at } = gather(hub, row);
      if (blocked) return at == null ? { refs } : { refs, next: at };
      const step = next(row, values, hub.now());
      if (step.do === "wait") return { refs, next: step.at };
      if (effects === 32) throw Object.assign(new Error(id + " took 32 steps without settling"), { code: "broken" });
      apply(hub, row, step);
    }
  };
}
