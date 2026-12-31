import { compile } from "../../core/rule.mjs";
import { participant } from "../../core/address.mjs";
import { through, zonePeople } from "../../core/rights.mjs";
import { gather } from "../type.mjs";

export function external(hub, m, { rules, facts, type, readers, write = false, viewer }) {
  const plan = m.plan ?? {};
  const expressions = [rules.closes, ...Object.values(rules.result ?? {}),
    plan.when && compile(plan.when), plan.until && compile(plan.until)].filter(Boolean);
  const links = ["task", ...Object.keys(type.fields).filter(key => type.fields[key].type === "ref")];
  const window = name => {
    const who = participant(hub, name);
    if (!who) return;
    try { return through(hub, who); }
    catch (error) {
      if (![403, 404].includes(error.status)) throw error;
    }
  };
  const number = m.task && hub.tables.task.get(m.task)?.number;
  return gather(hub, { rules: expressions, values: { ...facts, task: number ? "T" + number : m.task }, links, write,
    scope() {
      if (viewer) return { author: viewer, audience: [], refs: [] };
      // The message can be read throughout its zone even before it has any receipts.
      const names = new Set(readers().map(r => r.name).filter(name => name !== "@lead"));
      if (m.zone) {
        for (const { person } of zonePeople(hub, m.zone)) names.add(person);
        for (const agent of hub.modules.post.members(hub, m.zone)) names.add(agent);
      }
      names.delete(m.sender);
      const refs = [m.sender, ...names].map(name => "person/" + name);
      if (m.zone) refs.push("zone/" + m.zone);
      return { author: window(m.sender), audience: [...names].map(window), refs };
    }
  });
}
