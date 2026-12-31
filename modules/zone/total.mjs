import { TASK_MACHINE } from "../view.mjs";
import { chain } from "./tree.mjs";

const figures = {
  task: {
    fields: "zone,machine,owner,era,state,kind",
    machine: TASK_MACHINE,
    values: { tasks: "1", open: "state NOT IN ('done','dropped')", done: "state='done'",
      work: "state NOT IN ('done','dropped') AND kind NOT IN ('request','decision')" }
  },
  artifact: {
    fields: "zone,machine,era,bytes,beside,stale,held,version,gone",
    hidden: "held IS 1 OR (version IS 0 AND beside=0)",
    values: { files: "1", bytes: "coalesce(bytes,0)", beside: "beside", stale: "stale IS NOT NULL AND stale<>0" }
  }
};
const columns = Object.values(figures).flatMap(f => Object.keys(f.values));

export const totalSQL = `CREATE TABLE IF NOT EXISTS zone_total (
  era TEXT, zone TEXT, machine TEXT, hidden INTEGER,
  ${columns.map(k => k + " INTEGER NOT NULL DEFAULT 0").join(", ")},
  PRIMARY KEY (era,zone,machine,hidden)
) WITHOUT ROWID;`;

function projection(table, { fields, values, hidden = "0", machine = "coalesce(machine,'here')" }, row) {
  const field = expr => row ? expr.replace(new RegExp("\\b(" + fields.split(",").join("|") + ")\\b", "g"), row + ".$1") : expr;
  const keys = ["coalesce(era,'')", "zone", machine, hidden].map(field);
  const sign = row === "OLD" ? "-" : "";
  const deltas = columns.map(k => {
    const expr = field(values[k] ?? "0");
    return row ? sign + "(" + expr + ")" : "sum(" + expr + ")";
  });
  const where = field("zone IS NOT NULL" + (table === "artifact" ? " AND gone IS NULL" : ""));
  return `INSERT INTO zone_total SELECT ${keys}, ${deltas} ${row ? "" : "FROM " + table}
    WHERE ${where} ${row ? "" : "GROUP BY 1,2,3,4"}
    ON CONFLICT DO UPDATE SET ${Object.keys(values).map(k => `${k}=${k}+excluded.${k}`)};`;
}

// Materialize only additive facts. One session can hold a post on both sides of a fork.
export const zoneTotals = {
  made: 2,
  triggers: `CREATE INDEX IF NOT EXISTS session_root ON session(root,since);
    CREATE INDEX IF NOT EXISTS session_tip ON session(root) WHERE after IS NULL AND ended IS NULL;
    CREATE INDEX IF NOT EXISTS session_member ON session(person) WHERE ended IS NULL;
    CREATE INDEX IF NOT EXISTS zone_beside ON artifact(zone,at) WHERE era IS NULL AND gone IS NULL AND beside>0;
    CREATE INDEX IF NOT EXISTS zone_moves ON event(at,ref) WHERE kind IN ('post.held','post.ended');
    CREATE INDEX IF NOT EXISTS zone_hands ON event([by],at) WHERE kind IN ('task.verify','task.done','task.handed');
    CREATE INDEX IF NOT EXISTS zone_active ON task(zone,number) WHERE era IS NULL AND state IN ('doing','verify');
    CREATE INDEX IF NOT EXISTS zone_issued ON task(zone,finished) WHERE era IS NULL AND state='done';`
    + Object.entries(figures).map(([table, spec]) => {
    const add = projection(table, spec, "NEW"), remove = projection(table, spec, "OLD");
    return `CREATE TRIGGER zone_${table}_add AFTER INSERT ON ${table} BEGIN ${add} END;
      CREATE TRIGGER zone_${table}_edit AFTER UPDATE OF ${spec.fields} ON ${table} BEGIN ${remove} ${add} END;
      CREATE TRIGGER zone_${table}_drop AFTER DELETE ON ${table} BEGIN ${remove} END;`;
  }).join("\n"),
  fill: Object.entries(figures).map(([table, spec]) => projection(table, spec)).join("\n")
};

export function totals(db, ids, period, machine) {
  const sums = columns.map(k => `sum(${k}) AS ${k}`);
  return db.all(`SELECT zone,${sums} FROM zone_total WHERE era=? AND zone IN (${ids.map(() => "?")})
    ${machine ? "AND machine=?" : ""} GROUP BY zone`, period ?? "", ...ids, ...machine ? [machine] : []);
}

const bucket = () => ({ open: 0, done: 0, files: 0, bytes: 0, beside: 0, stale: 0, agents: new Set() });

export function sums(window, zones, { period, machine, now = window.now() } = {}) {
  const out = new Map(zones.map(z => [z.id ?? z, { own: bucket(), all: bucket() }]));
  if (!out.size) return out;
  const ids = [...out.keys()], marks = ids.map(() => "?"), db = window.store;
  for (const row of totals(db, ids, period, machine)) {
    const { own } = out.get(row.zone);
    for (const k of Object.keys(own)) if (k !== "agents") own[k] = row[k];
  }
  const atMachine = machine ? "AND s.machine=?" : "";
  const seats = period
    ? `SELECT zone,name FROM session s WHERE era=? AND zone IN (${marks}) ${atMachine}`
    : `SELECT p.zone,s.name FROM post p CROSS JOIN session s ON s.name=p.session
       WHERE (p.until IS NULL OR p.until>?) AND p.zone IN (${marks})
         AND p.state IN ('held','leaving') AND s.ended IS NULL AND s.era IS NULL ${atMachine}`;
  for (const { zone, name } of db.each(seats, period ?? now, ...ids, ...machine ? [machine] : []))
    out.get(zone).own.agents.add(name);
  for (const [zone, { own }] of out) {
    for (const id of chain(zone)) {
      const target = out.get(id)?.all;
      if (!target) continue;
      for (const name of own.agents) target.agents.add(name);
      for (const k of Object.keys(own)) if (k !== "agents") target[k] += own[k];
    }
    own.agents = own.agents.size;
  }
  for (const { all } of out.values()) all.agents = all.agents.size;
  return out;
}
