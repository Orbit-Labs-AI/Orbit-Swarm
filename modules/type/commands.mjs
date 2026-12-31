import { record } from "../../core/guard.mjs";
import { may, through, zones } from "../../core/rights.mjs";
import { actions, follow, installType, outputs, previewFile, recordHeld, screenSubmission } from "./approval.mjs";
import { allow, collect, label, resolve } from "./pack.mjs";
import { digest, list, registry, syncProgram, unread } from "./registry.mjs";
import { paired, proposals } from "./storage.mjs";
import { page } from "../../core/answer.mjs";
import { clock } from "../../core/text.mjs";
import { draw } from "./draw.mjs";
import { translated } from "./chinese.mjs";
import { object, refuse } from "./fields.mjs";
import { trial } from "./try.mjs";
import { why } from "./why.mjs";

function readFile(hub, file) {
  const text = typeof file === "string" ? file : file?.text ?? (file?.digest ? hub.objects.inline(file.digest).toString("utf8") : undefined);
  if (typeof text !== "string" || Buffer.byteLength(text) > 1 << 20) refuse("a type needs a JSON file");
  try { return JSON.parse(text); } catch { refuse("a type needs a JSON file"); }
}


function tryZone(hub, args, caller) {
  if (args.zone) return args.zone;
  if (caller.zone) return caller.zone;
  if (may(hub, caller, "say", "*")) return "";
  const list = [...zones(hub, caller, "say")].sort();
  if (list.length === 1) return list[0];
  if (list.length > 1) refuse("name a zone: --zone " + list[0], "usage");
  refuse("unavailable", "missing");
}

function tryPlace(args, caller, window) {
  if (args.zone) return args.zone;
  if (caller.zone) return caller.zone;
  if (may(window, caller, "say", "*")) return "*";
  const list = [...zones(window, caller, "say")].sort();
  if (list.length === 1) return list[0];
  if (list.length > 1) refuse("name a zone: --zone " + list[0], "usage");
  return "*";
}

async function validate(hub,args,caller,file = readFile(hub,args.file)) {
  const options = { zone:args.zone ?? caller.zone ?? "", prefix:args.prefix };
  return { file, options:{ ...options, ...await outputs(hub,file,options,caller) } };
}

async function validateTry(hub,args,caller) {
  const file = readFile(hub,args.file), options = { zone:tryZone(hub,args,caller), prefix:args.prefix };
  return { file, options:{ ...options, ...await outputs(hub,file,options,caller) } };
}

async function accept(hub,args,caller) {
  const file = readFile(hub,args.file), zone = args.zone ?? caller.zone ?? "";
  const screened = screenSubmission(hub,file,zone,caller,{ prefix:args.prefix, next:args.next });
  if (screened.held && !caller.dry) return { local:true, hold:screened };
  const ready = await validate(hub,args,caller,file);
  return caller.dry ? ready : {
    ...ready,
    after: () => {
      for (const c of screened.checked) if (c.answer.action !== "hold") hub.tx(() => record(hub,c.answer,{ zone:c.zone, scope:c.visibility }));
    }
  };
}

function add(hub,args,caller,{ hold, file, options }) {
  if (hold) return recordHeld(hub,hold,caller);
  return installType(hub,file,{ ...options, prefix:args.prefix, next:args.next },caller);
}

async function attempt(hub,args,caller,{ file:body, options }) {
  const file = previewFile(hub,body,options.zone,caller);
  const { type } = actions.prepare(hub,file,options,caller);
  return trial(hub,type,through(hub,caller),{ of:args.of, since:args.since });
}
const sources = {
  message: ["message", "kind", "at", "state NOT IN ('done','dropped')", "v"],
  context: ["artifact", "kind", "at", "gone IS NULL", "v"],
  notice: ["notice", "type", "at", "state='open'", "v"],
  task: ["task", "kind", "created", "state NOT IN ('done','dropped')", "json_extract(spec,'$.v')"],
  tag: ["tagged JOIN task ON task.id=tagged.task", "tag", "created", "state NOT IN ('done','dropped')"],
  role: ["session", "role", "since", "ended IS NULL"],
  env: ["run", "env", "at", "ended IS NULL"],
  check: ["checks", "read", "created", "state!='dropped'"]
};

function counts(window) {
  const boards = new Map();
  return t => {
    const name = t.scope ? t.scope + ":" + t.id : t.id;
    const conf = registry(window).boards.get(t.board);
    if (conf?.uses) return conf.uses(window,t.id,t.scope,t.v);
    const source = sources[t.board];
    if (!source || !window.tables[source[0].split(" ")[0]]) return;
    if (!boards.has(t.board)) {
      const [table, kind, at, open, version] = source;
      const rows = window.store.all(`SELECT ${kind} AS name, ${version ?? "NULL"} AS v,
        count(*) AS items, max(${at}) AS last, sum(${open}) AS open FROM ${table} GROUP BY 1,2`);
      const totals = new Map();
      for (const { name, v, items, last, open } of rows) {
        const key = v == null ? name : name + "@" + v;
        totals.set(key, { items, last, open });
      }
      boards.set(t.board, totals);
    }
    const totals = boards.get(t.board);
    return totals.get(name + "@" + t.v) ?? totals.get(t.board + "/" + t.scope + ":" + t.id + "@" + t.v) ??
      totals.get(name) ?? { items: 0, open: 0, last: null };
  };
}

function show(window,args) {
  const type = resolve(window,args.type,args.zone,{ read:true });
  if (type.aside) return type;
  if (args.file) return type.body;
  if (args.pack) return collect(window,type);
  const uses = counts(window)(type);
  return { ...type, ...translated(type), ...draw(type), uses, used: { n: uses?.items ?? null, last: uses?.last ?? null } };
}
const cursorAfter = row => digest([row.board, row.scope, row.id, row.v]).slice(7);

function catalogue(window,args) {
  if (args.board && !registry(window).boards.has(args.board)) refuse("there is no such board","missing");
  const words = String(args.words ?? "").toLowerCase().split(/\s+/);
  const rows = [], usage = counts(window);
  let seeking = args.page != null;
  for (const t of list(window,args.board,args)) {
    const zh = translated(t);
    if (t.aside || !words.every(w => [t.id,t.title,t.zh,t.about,t.differs,zh.aboutZh,zh.differsZh].join(" ").toLowerCase().includes(w))) continue;
    const stats = usage(t);
    const used = { n:stats?.items ?? stats?.n ?? null, last:stats?.last ?? null };
    if (!args.all && t.program !== t && stats?.items && !stats.open && used.last < window.now() - window.setting("typeRest") * 86400000) continue;
    if (seeking) {
      if (cursorAfter(t) === args.page) seeking = false;
      continue;
    }
    const rules = Object.fromEntries(["reply","due","most","every","way","says"].filter(k => Object.hasOwn(t.rules,k)).map(k => [k,t.take(k)]));
    rows.push({ name:label(t), board:t.board, id:t.id, v:t.v, scope:t.scope, base:t.base, title:t.title, zh:t.zh, about:t.about, differs:t.differs, ...zh,
      abstract:t.abstract, ...(t.program !== t && { own:true }), used, fields:t.fields, rules, form:draw(t).form });
  }
  if (seeking) refuse("the page does not belong to this type list","usage");
  return page(rows,{ limit:args.limit, cursorAfter });
}
const pinned = type => type.board + "/" + type.scope + ":" + type.id + "@" + type.v;
function reason(window,{ what }) {
  const key = String(what)
    .replace(/^#?(\d+)$/, "message/$1")
    .replace(/^file\/A?(\d+)(?:@\d+)?$/, "context/$1")
    .replace(/^([TMCAR])(\d+)(?:@\d+)?$/, (_,tag,id) =>
      ({ T:"task", M:"message", C:"check", A:"context", R:"run" })[tag] + "/" + id);
  if (/^[a-z][\w-]*\/[\w.-]*:[a-z][\w-]*@\d+$/.test(key)) {
    const t = resolve(window,key);
    if (t.aside) refuse("unavailable","missing");
    const state = window.store.value("SELECT state FROM type WHERE board=? AND scope=? AND id=? AND version=?",t.board,t.scope,t.id,t.v);
    return { what:"type/" + pinned(t), type:pinned(t), state, based:t.chain.slice(0,-1) };
  }
  return why(window,key.includes("/") ? key : "task/" + key,window);
}

function typeWords(result, lang) {
  const zh = lang === "zh";
  if (result.held) return (zh ? "等待审核：" : "Waiting for review: ") + result.case;
  if (result.types && !result.pack) {
    const lines = result.types.map(r => typeWords(r,lang));
    if (result.baseDiffs?.length) {
      for (const d of result.baseDiffs) {
        lines.push(zh
          ? `内置父类型 ${d.type} 与包中版本不同（本机 v${d.localVersion}），已按本机版本重跑示例。`
          : `Built-in base ${d.type} differs from the pack (local v${d.localVersion}); examples were re-checked against the local base.`);
      }
    }
    return lines.join("\n");
  }
  if (!result.form && !result.state) return JSON.stringify(result);
  const title = (zh && result.zh) || result.title || result.form?.title;
  const heading = [result.form?.type ?? label(result), result.state, title].filter(Boolean).join("  ");
  const n = Array.isArray(result.cases) ? result.cases.length : result.cases;
  const checks = n == null ? "" : zh ? "已检查 " + n + " 个示例。" : "Checked examples: " + n + ".";
  const cost = result.cost == null ? "" : (zh ? "预计用量：" : "Estimated cost: ") + result.cost;
  return [heading, zh && result.aboutZh || result.about, zh && result.differsZh || result.differs, checks, cost, result.help].filter(Boolean).join("\n");
}

function reasonWords(result, lang) {
  const zh = lang === "zh";
  const why = result.waits?.map(step => {
    if (typeof step.values?.[step.says] === "boolean") return step.says + " = " + step.is;
    const values = Object.entries(step.values ?? {}).map(([k,v]) => k + " = " + (v ?? "none"));
    return step.says + (values.length ? " (" + values.join(", ") + ")" : "");
  }) ?? [];
  const say = zh && /^not every reader can see (.+); change the readers or grant access$/.test(result.say ?? "")
    ? result.say.replace(/^not every reader can see (.+); change the readers or grant access$/, "并非所有收件人都能看到 $1；请更改收件人或授予权限。")
    : result.say;
  return [[result.what, result.state, result.type].filter(Boolean).join("  "), say, ...why,
    result.for?.length && (zh ? "还在等待：" : "Still missing: ") + (Array.isArray(result.for) ? result.for.join(", ") : result.for),
    result.until && (zh ? "最晚结束于 " : "Ends at the latest: ") + clock(result.until),
    result.based?.length && (zh ? "基于：" : "Based on: ") + result.based.join(", ")].filter(Boolean).join("\n");
}

export const verbs = {
  "type.add": { right:"say", say:"adds a type or the next version from a file or pack", at:"lead", holds:true, validate:accept,
    about:{ "next":"Add as the next version of an existing type" },
    args:"<file:local> --zone:zone --prefix --next?", eg:["swarm type add standup.json --zone core"], words:typeWords, run:add },
  "type.try": { right:"say", at:"here", place:tryPlace, say:"plays a candidate over finished items visible to you", waits:true, validate:validateTry,
    about:{ of:"Existing type whose finished items to replay" },
    args:"<file:local> --zone:zone --of:type --since:time=30d", eg:["swarm type try standup.json --since 14d"],
    words:r => r.why ?? r.items + " checked; " + r.changed + " changed, " + r.same + " unchanged" + (r.skipped ? ", " + r.skipped + " skipped" : ""), run:attempt },
  "type.drop": { right:"work", say:"stops new uses without changing open items", at:"lead",
    args:"<type:type> <why:text...>", eg:["swarm type drop message/standup we use the relay"],
    run(hub,args,caller) { const t = resolve(through(hub,caller),args.type,caller.zone); return actions.drop(hub,pinned(t),args.why,caller); } },
  "type.allow": { right:"own", at:"here", place:(_,who) => ({ person:who.person }), say:"reviews or confirms what a type starts on this machine",
    about:{ ticket:"One-use ticket from the local preview.", confirmed:"Digest of the exact actions shown in the preview." },
    args:"<type:type> --no? --ticket --confirmed", eg:["swarm type allow env/python"], run:allow }
};
export const reads = {
  types: { command:"type.list",right:"see",say:"lists types and how they differ",about:{ board:"Type board to filter (for example message, task, context, notice)" },args:"FILTERS [words:text...] --board --all?",
    eg:["swarm type list --board message"], cursorAfter, row:t => [t.name, "v" + t.v, t.title], run:catalogue },
  type: { command:"type.show",right:"see",say:"shows the inherited rules, fields and use of one type",about:{ file:"Print the raw JSON definition", pack:"Show every type in the pack" },args:"<type:type> --file? --pack?",
    eg:["swarm type show message/vote"],words:typeWords,run:show },
  why: { command:"why",right:"see",say:"shows visible reasons for a wait or a decision",args:"<what:message|task|file|check|run|type>",eg:["swarm why T12"],words:reasonWords,run:reason }
};
export const handles = { type:{
  id: pinned,
  place: type => type.scope || undefined,
  find: (window,ref,caller,read) => resolve(window,ref,caller?.zone,{ read })
} };
/** A definition that this program cannot read holds everything that stands on it. That is said once, and taken back as soon as it can be read again. */
function reportAside(hub) {
  const last = new Map(hub.events.all("WHERE kind IN ('type.aside','type.back') ORDER BY seq").map(e => [e.ref, e]));
  const aside = new Map(unread(hub).map(t => ["type/" + pinned(t), t]));
  const back = [...last.entries()].filter(([ref, e]) => e.kind === "type.aside" && !aside.has(ref));
  const fresh = [...aside.entries()].filter(([ref]) => last.get(ref)?.kind !== "type.aside");
  if (!back.length && !fresh.length) return;
  const usage = fresh.length ? counts(hub) : undefined;
  hub.tx(() => {
    for (const [ref, prev] of back) {
      const { board, scope, id, version, zone } = prev.data ?? {};
      hub.emit("type.back", { by: "hub", ref, zone: zone ?? null, data: { board, scope, id, version, zone: zone ?? null } });
    }
    for (const [ref, t] of fresh) {
      const { board, scope, id, v: version, aside: why } = t, zone = scope || null, open = usage(t)?.open ?? 0;
      hub.emit("type.aside", { by: "hub", ref, zone, level: 3, class: "data", code: "type.unreadable", thing: ref,
        data: { board, scope, id, version, zone, why, open },
        text: id + " is set aside: " + why + ". " + (open ? open + " open items wait until it can be read." : "It cannot be used.") });
    }
  });
}
export const on = {
  "type.proposed": { at: () => "each", run: (hub, { data }) => follow(hub, data) },
  "type.added": { at: () => "each", run: hub => reportAside(hub) }
};
export const start = hub => {
  if (paired(hub)) hub.care("type.program", ["lead"], () => syncProgram(hub));
  for (const row of proposals(hub)) hub.tx(() => follow(hub, row));
  reportAside(hub);
};
export const settings = {
  typeMost:{ global: true, value:200,say:"own types per board" }, typeRest:{ global: true, value:90,say:"unused days before hiding a type from short lists" },
  typeCost:{ global: true, value:1000000,say:"estimated tokens per use requiring a lead" }
};
export const events = Object.fromEntries(["added","proposed","refused","dropped","aside","back","allowed"].map(kind =>
  ["type." + kind,{ keep:"year",local:["allowed","aside","back"].includes(kind),data:"board scope id version:int zone" }]));
