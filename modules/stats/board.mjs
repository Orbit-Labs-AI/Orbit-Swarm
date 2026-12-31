import { openQuestion } from "../message/types.mjs";
import { OVER } from "../task.mjs";
import { scope, TASK_MACHINE, WORK } from "../view.mjs";
import { below } from "../zone/tree.mjs";
import { HOUR } from "./time.mjs";

export const boardSQL = `
  CREATE TABLE IF NOT EXISTS board_count (
    era TEXT, item TEXT, bucket INTEGER, zone TEXT, machine TEXT,
    n INTEGER NOT NULL, questions INTEGER NOT NULL,
    PRIMARY KEY(era,item,bucket,zone,machine)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS board_empty ON board_count(n) WHERE n=0;
`;

// A replaced or held message is visible to individuals, not necessarily to its zone.
// Keep these messages separate and let the message window decide at read time.
export const countTable = {
  key: "json_array(era,item,bucket,zone,machine)",
  sees: `CASE
    WHEN item='messages' AND bucket<>0 THEN EXISTS (SELECT 1 FROM message m WHERE m.id=board_count.bucket)
    WHEN item='files' THEN bucket=0 AND (zone IN (SELECT zone FROM reach) OR (zone='' AND (SELECT admin_all FROM meta)))
    ELSE zone IN (SELECT zone FROM reach) END`
};

const slot = `CASE WHEN era IS NULL THEN CAST(finished/${HOUR} AS INTEGER) ELSE
  coalesce((SELECT min(23,CAST((finished-start)/max(1.0,(end-start)/24.0) AS INTEGER))
    FROM period WHERE name=era AND finished>=start),-1) END`;
const sensitive = "state IN ('held','dropped') OR EXISTS (SELECT 1 FROM message c WHERE c.replaces=id)";
const mail = { table: "message", when: "kind != 'notice'", fields: "era,zone,machine,kind,state,answered,id",
  item: "'messages'", bucket: `CASE WHEN ${sensitive} THEN id ELSE 0 END`,
  questions: openQuestion };
const sets = {
  work: { table: "task", fields: "era,zone,machine,owner,state,kind", item: "'task.'||state", when: WORK, machine: TASK_MACHINE },
  hours: { table: "task", fields: "era,zone,machine,owner,state,kind,finished", item: "'hours'",
    when: `${WORK} AND state='done' AND finished IS NOT NULL`, bucket: slot, machine: TASK_MACHINE },
  sessions: { table: "session", fields: "era,zone,machine", item: "'sessions'" },
  files: { table: "artifact", fields: "era,zone,machine,held,version,beside",
    item: "'files'", bucket: "held IS 1 OR (version IS 0 AND beside=0)" },
  mail
};

function statements(name, spec) {
  const { table, fields, item, bucket = "0", when = "1", questions = "0", machine = "machine" } = spec;
  const cols = new RegExp("\\b(" + fields.replaceAll(",", "|") + ")\\b", "g");
  function delta(row, sign, where, group = bucket) {
    const bind = expr => expr.replace(cols, key => row + "." + key);
    const source = row === "r" ? " FROM " + table + " r" : "";
    const query = [bind("coalesce(era,'')"),bind(item),bind(group),bind("coalesce(zone,'')"),bind(machine)];
    const counts = sign ? `${sign}, ${sign}*(${bind(questions)})` : `count(*),sum(${bind(questions)})`;
    return `INSERT INTO board_count SELECT ${query.join(",")},${counts}${source} WHERE ${where ?? bind(when)}
      ${sign ? "" : "GROUP BY 1,2,3,4,5"}
      ON CONFLICT DO UPDATE SET n=n+excluded.n,questions=questions+excluded.questions;`;
  }
  const add = delta("new",1), remove = delta("old",-1);
  const trigger = (key,on,action) => `CREATE TRIGGER board_${name}_${key} AFTER ${on} ON ${table}
    BEGIN ${action} DELETE FROM board_count WHERE n=0; END;`;
  let triggers = trigger("add","INSERT",add) + trigger("drop","DELETE",remove) +
    trigger("edit","UPDATE OF " + fields,remove + add);
  if (table === "message") {
    const move = (ref, from, to, others) => {
      const match = `r.id=${ref} AND r.kind!='notice' AND coalesce(r.state,'') NOT IN ('held','dropped')
        AND NOT EXISTS (SELECT 1 FROM message c WHERE c.replaces=r.id ${others})`;
      return delta("r",-1,match,from) + delta("r",1,match,to);
    };
    const replaced = move("new.replaces","0","id","AND c.id<>new.id");
    const restored = move("old.replaces","id","0","");
    triggers += trigger("replace","INSERT",replaced) + trigger("restore","DELETE",restored)
      + trigger("retarget","UPDATE OF replaces",restored + replaced);
  }
  return { triggers, fill: delta("r",0) };
}

const sums = Object.entries(sets).map(([name, spec]) => statements(name,spec));
export const boardTotals = {
  made: 3,
  triggers: sums.map(s => s.triggers).join("\n"),
  fill: sums.map(s => s.fill).join("\n")
};

export function boardCounts(hub, args, view) {
  const { zone, machine, period } = args;
  const where = ["era=?"], values = [period ?? ""];
  if (zone) {
    const filter = below("zone",zone);
    where.push(filter.sql);
    values.push(...filter.values);
  }
  if (machine) { where.push("machine=?"); values.push(machine); }
  if (args.outside) where.push("zone NOT IN (SELECT id FROM zone WHERE isolated)");
  const match = where.join(" AND ");
  const tasks = {}, hours = Array(24).fill(0);
  const counts = { tasks,hours,messages: 0,files: 0,sessions: 0,warnings: 0,errors: 0,questions: 0 };
  const rows = hub.store.each(`SELECT item,sum(n) n,sum(questions) questions FROM board_count
    WHERE ${match} AND item IN ('sessions','messages','files') GROUP BY item`, ...values);
  for (const row of rows) {
    counts[row.item] = row.n;
    counts.questions += row.questions;
  }
  for (const row of hub.store.each(`SELECT item,sum(n) n FROM board_count
      WHERE ${match} AND item GLOB 'task.*' GROUP BY item`, ...values)) tasks[row.item.slice(5)] = row.n;
  tasks.open = Object.entries(tasks).reduce((n,[state,k]) => n + (OVER.includes(state) ? 0 : k),0);
  const start = period ? 0 : Math.floor(hub.now()/HOUR)-23;
  for (const row of hub.store.each(`SELECT bucket,sum(n) n FROM board_count
      WHERE ${match} AND item='hours' AND bucket>=? GROUP BY bucket`,...values,start)) {
    hours[Math.min(23,row.bucket-start)] += row.n;
  }
  if ("access" in hub) {
    const filter = scope("messages",args,view);
    const extra = hub.store.get(`SELECT count(*) n, sum(${openQuestion}) questions FROM message
      WHERE ${filter.where.join(" AND ")} AND coalesce(zone,'') NOT IN (SELECT zone FROM reach)
      AND kind!='notice' AND state IS NOT 'held' AND state IS NOT 'dropped' AND id IN (
        SELECT id FROM message WHERE sender IN (SELECT name FROM me)
        UNION SELECT message FROM receipt WHERE reader IN (SELECT name FROM me))
      AND NOT EXISTS (SELECT 1 FROM board_count c WHERE c.item='messages' AND c.era=? AND c.bucket=message.id)`,
      ...filter.values,period ?? "");
    counts.messages += extra.n;
    counts.questions += extra.questions ?? 0;
  }
  const log = scope("log",args,view);
  for (const r of hub.store.each(`SELECT level,count(*) n FROM event
      WHERE level>0 AND level IN (2,3) AND ${log.where.join(" AND ")} GROUP BY level`, ...log.values)) {
    counts[r.level === 2 ? "warnings" : "errors"] = r.n;
  }
  return counts;
}
