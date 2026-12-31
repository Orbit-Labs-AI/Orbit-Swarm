import { invocation } from "../../core/frame.mjs";
import { arm, ask, escalate, expectsOf, humanAction, releaseBehind } from "./response.mjs";
import { take } from "./admission.mjs";

export function audit(hub) {
  if (!hub.owner || hub.rest || hub.store.readOnly) return;
  const registry = expectsOf(hub), now = hub.now();
  let mended = 0;
  for (const mod of Object.values(hub.modules)) {
    if (!mod.audits || hub.resting.has(mod.name) || hub.tables.rest?.get(mod.name)) continue;
    for (const [name, spec] of Object.entries(mod.audits)) {
      const scoped = fn => {
        const invoke = invocation(hub, mod, fn);
        return (_, arg) => invoke(() => fn(hub, arg));
      };
      const mend = scoped(spec.mend);
      const audit = {
        sql: spec.sql, subject: spec.subject,
        find: spec.find && scoped(spec.find),
        recheck: spec.recheck && scoped(spec.recheck),
        mend: (_, row) => mend(hub, [row])
      };
      const [result] = hub.tx(() => registry.runAudits({ [mod.name + "/" + name]: audit }, {
        now, apply: true, onLooseEnd: fault => take(hub, {
          ...fault, text: "A state repaired within the last week recurred.",
          data: { audit: fault.data.audit, prior: fault.data.prior }
        })
      }));
      mended += result.mended;
    }
  }
  hub.emit("audit.made", { by: "hub", data: { mended } });
}

export const audits = {
  interrupted: {
    find(hub, limit) {
      return hub.tables.trouble.all(`WHERE hub=? AND solved IS NULL AND era IS NULL AND (
        due < ? OR
        (state='helped' AND due IS NULL AND helper IN (SELECT id FROM task WHERE state IN ('done','dropped'))) OR
        (state='human' AND NOT EXISTS (SELECT 1 FROM notice WHERE 'N'||id=trouble.notice AND state='open' AND era IS NULL)) OR
        (state='behind' AND behind IN (SELECT id FROM trouble WHERE solved < ?))
      ) LIMIT ?`, hub.ledger?.id ?? "here", hub.now() - 300000, hub.now() - 600000, limit);
    },
    mend(hub, [row]) {
      if (row.due != null) arm(hub, row);
      else if (row.state === "behind") releaseBehind(hub, row.behind);
      else if (row.state === "helped" && hub.tables.task.get(row.helper)?.state === "done") escalate(hub, row);
      else ask(hub, row, row.state === "helped" ? "dropped" : humanAction(hub.events.get(row.log) ?? {}));
    }
  }
};
