import { logPosition } from "../core/positions.mjs";
import { LEVELS } from "../core/hub.mjs";
import { mask } from "../core/scrub.mjs";
import { fail, selfPerson, through } from "../core/rights.mjs";
import { CLASSES } from "./trouble/codes.mjs";
import { clock, oneOf, short, span } from "../core/text.mjs";
import { tell, UNSAID } from "./log/told.mjs";
import { pageSize, scope } from "./view.mjs";

function position(hub, view, value) {
  if (hub.access) return hub.logPosition(value);
  const who = { ...view, name: view.name ?? view.caller, end: view.end ?? view.device };
  return logPosition(hub, who, value, [view.windowKey, view.rightsRev, view.zones, view.workZones, view.work]);
}

export const encodePosition = (hub, seq, view = {}) => position(hub, view, Number(seq));
export const decodePosition = (hub, id, view = {}) =>
  view.revoked || typeof id !== "string" ? null : position(hub, view, id);

function sequence(hub, id, view) {
  if (view.owner && /^\d+$/.test(id) && Number.isSafeInteger(+id)) return +id;
  return decodePosition(hub, id, view);
}

export function canSeeEvent(hub, row, view = {}) {
  if (!row || view.revoked) return false;
  if (row.kind === "away.seen") return selfPerson(view) === row.by;
  if (row.kind?.startsWith("notice.") && row.data?.type === "access-reply") {
    const self = selfPerson(view);
    return Boolean(self && Array.isArray(row.data.to) && row.data.to.includes(self));
  }
  if (view.owner) return true;
  if (row.held) return false;
  if (hub.access) return true;
  if (view.zones) return row.zone ? view.zones.includes(row.zone) : Boolean(view.person && row.by === view.person);
  return !row.zone || !hub.tables.zone.get(row.zone)?.isolated;
}

export function canSeeDetail(row, view = {}, hub) {
  if (!row || row.held && !view.owner || view.revoked) return false;
  if (view.owner) return true;
  if (hub?.access) {
    const { reach, global, caller, human } = hub.access;
    return row.zone ? reach.get(row.zone) >= 3
      : global >= 3 || row.by === caller.name || human && row.person === caller.person;
  }
  return Boolean(view.work && (!view.workZones || view.workZones.includes(row.zone)));
}

function visible(hub, view, and) {
  if (view.revoked) return and("0");
  const self = selfPerson(view);
  if (self) {
    and("(kind != 'away.seen' OR [by]=?)", self);
    and("(kind NOT LIKE 'notice.%' OR coalesce(json_extract(data,'$.type'),'') != 'access-reply' OR EXISTS (SELECT 1 FROM json_each(data,'$.to') WHERE value=?))", self);
  } else {
    and("kind != 'away.seen'");
    and("(kind NOT LIKE 'notice.%' OR coalesce(json_extract(data,'$.type'),'') != 'access-reply')");
  }
  if (view.owner) return;
  and("NOT coalesce(held,0)");
  if (hub.access) return;
  if (view.zones) and("(zone IN (SELECT value FROM json_each(?)) OR (zone IS NULL AND [by]=?))",
    JSON.stringify(view.zones), view.person ?? null);
  else and("(zone IS NULL OR zone NOT IN (SELECT id FROM zone WHERE isolated))");
}

function taskTrace(hub, id) {
  const task = hub.handles.get("task").find(hub, id);
  return task?.trace ?? task?.parent ?? task?.id ?? id;
}

export function resolveTrace(hub, e) {
  const { ref = "", by, data } = e;
  if (e.trace || data?.trace || hub.trace) return String(e.trace ?? data?.trace ?? hub.trace);
  let task = ref?.startsWith("task/") ? ref.slice(5) : data?.task;
  if (!task && e.kind === "repo.landed") task = /^Swarm-Task:\s*(T\d+)\s*$/m.exec(e.detail)?.[1];
  if (!task && ref?.startsWith("message/")) {
    const message = hub.tables.message.get(Number(ref.slice(8)));
    if (message?.trace) return message.trace;
    task = message?.task;
  }
  const name = ref?.startsWith("session/") ? ref.slice(8) : data?.session ?? by;
  if (!task && name && name !== "hub" && name !== "user") task = hub.tables.session.get(name)?.task;
  return task ? taskTrace(hub, task) : `${hub.ledger?.id ?? "here"}#${e.seq}`;
}

const eventCode = e => e.code ?? e.data?.code ?? null;
const eventTrouble = e => e.trouble ?? e.data?.trouble ?? (/^trouble\/\d+$/.test(e.ref) ? Number(e.ref.slice(8)) : null);
const eventTrace = e => e.trace ?? e.data?.trace ?? null;

function parseSince(now, value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const str = String(value).trim();
  const dur = /^(\d+)([smhd])$/.exec(str);
  if (dur) return now - Number(dur[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[dur[2]];
  const parsed = /^\d+$/.test(str) ? Number(str) : Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

export function eventFilter(hub, args = {}, view = { owner: hub.owner }) {
  const now = hub.now();
  const from = args.from ?? parseSince(now, args.since) ?? (args.words ? now - 7 * 86_400_000 : null);
  const to = args.to ?? parseSince(now, args.until);
  const filter = scope("log", { ...args, kind: args.kind ?? args.type, from, to }, view);
  const { and } = filter;
  visible(hub, view, and);
  const level = args.level;
  if (level) and("level>=?", /^\d+$/.test(level) ? +level : LEVELS.indexOf(oneOf(level, LEVELS, "a level")));
  if (args.class != null) {
    for (const one of String(args.class).split(",")) {
      if (!CLASSES.includes(one)) throw fail(404, `no class ${one}: ${CLASSES.join(", ")}`);
    }
  }
  for (const field of ["ref", "by", "class", "code", "trace", "trouble"]) {
    if (args[field] != null) and(`[${field}]=?`, args[field]);
  }
  if (args.cut != null) and("seq<=?", args.cut);
  if (args.words) and("instr(lower(concat_ws(' ',text,kind,ref,class,code)),lower(?))>0", args.words);
  const before = args.before ?? args.page;
  if (before) {
    const seq = sequence(hub, before, view);
    if (seq == null) and("0");
    else and(hub.ledger ? "(at,origin,seq) < (SELECT at,origin,seq FROM event WHERE seq=?)" : "seq<?", seq);
  }
  return { ...filter, from };
}

export function queryAuthorizedEvents(hub, args = {}, view = { owner: hub.owner }) {
  const { where, values, from } = eventFilter(hub, args, view);
  const order = hub.ledger ? "at DESC,origin DESC,seq DESC" : "seq DESC";
  if (hub.ledger) where.push("origin IS NOT NULL");
  const limit = pageSize(args.limit, 100, 500);
  const rows = hub.store.all(`SELECT seq,at,kind,ref,zone,[by],level,machine,class,code,thing,trace,trouble,text,
    data,held,detail IS NOT NULL AS more,origin,sourceSeq FROM event
    WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`, ...values, limit);
  const thinnedBefore = hub.live.thinnedBefore ?? null;
  return { rows: rows.map(row => hub.events.read(row)), thinnedBefore,
    incomplete: thinnedBefore != null && from != null && from < thinnedBefore };
}

export function buildTrace(hub, { ref, steps = false }, view = { owner: hub.owner }) {
  if (!ref || view.revoked) return null;
  const raw = String(ref).trim(), task = raw.startsWith("task/") ? raw.slice(5) : /^T\d+$/.test(raw) ? raw : null;
  const target = task ? "task/" + task : /^#\d+$/.test(raw) ? "message/" + raw.slice(1) : raw;
  const trace = task ? taskTrace(hub, task) : raw;
  const where = [], args = [];
  visible(hub, view, (sql, ...values) => { where.push(sql); args.push(...values); });
  const filter = where.length ? " AND " + where.join(" AND ") : "";
  const hits = hub.store.all(`SELECT seq, at, origin, sourceSeq, kind, ref, zone, [by], trace, trouble,
      text, data, held ${steps ? ",detail" : ""} FROM event WHERE seq IN (
      SELECT seq FROM (SELECT seq FROM event WHERE trace=? ${filter} ORDER BY seq LIMIT 2000)
      UNION SELECT seq FROM (SELECT seq FROM event WHERE ref=? ${filter} ORDER BY seq LIMIT 2000)
    ) ORDER BY seq LIMIT 2000`, trace, ...args, target, ...args);
  const seen = new Set(), rows = [], stream = [];
  let begin = null, previous;
  for (const hit of hits) {
    const e = hub.events.read(hit), id = (e.origin ?? "local") + ":" + (e.sourceSeq ?? e.seq);
    if (seen.has(id)) continue;
    seen.add(id);
    const say = e.text ?? e.kind;
    begin ??= { ref: e.ref ?? trace, by: e.by ?? "hub", say, at: e.at };
    rows.push({ at: e.at, stage: e.kind, ref: e.ref ?? undefined, by: e.by ?? undefined, say,
      ms: Math.max(0, e.at - (previous ?? e.at)), cost: e.data?.cost, trouble: eventTrouble(e),
      ...view.owner ? { seq: e.seq } : { pos: encodePosition(hub, e.seq, view) } });
    previous = e.at;
    if (steps && view.streamRight !== false && canSeeDetail(e, view, hub) && (e.detail || e.data?.steps))
      stream.push({ at: e.at, ref: e.ref, trace: e.trace ?? trace, detail: mask(String(e.detail ?? "")) });
  }
  return { trace, begin, rows, ...(stream.length ? { steps: stream } : {}) };
}

export function traceCoverage(hub) {
  const total = hub.events.count();
  const untraced = hub.events.count("trace IS NULL");
  const untracedFaults = hub.events.count("trace IS NULL AND level>=2");
  return { total, untraced, untracedFaults, ratio: total ? untraced / total : 0 };
}

export const log = {
  name: "log", lineFor, skill: "swarm-trouble",
  needs: [],
  events: { note: { keep: "year" } },
  encodePosition,
  decodePosition,
  buildTrace,
  traceCoverage,
  queryAuthorizedEvents,
  prepare(hub, event) {
    const described = describe(event.kind, event);
    if (!described.text && !event.held) Object.assign(described, tell(hub, event, { speaker: actor, span }));
    if (described.text) described.text = mask(described.text);
    event.trace = resolveTrace(hub, event);
    event.code = eventCode(event);
    event.thing ??= event.data?.thing ?? null;
    event.trouble = eventTrouble(event);
    Object.assign(event, described);
  },
  verbs: {
    "log.note": {
      right: "say", at: "here", later: true,
      say: "records something worth knowing later",
      about: { level: "Severity level for this note (fact, notice, or warning)" },
      args: "<text:text...> --level:(fact,notice,warning)=notice --ref:text --zone:zone",
      eg: ["swarm log note The build is ready --ref task/T1"],
      run(hub, { text, level, ref, zone }, caller) {
        if (ref && !caller.owner) {
          const [kind, id] = ref.split("/");
          const handle = hub.handles.get(kind === "session" ? "agent" : kind);
          if (handle && !(handle.find ?? handle)(through(hub, caller), id, caller)) throw fail(404, "there is no " + ref);
          if (!handle && hub.rows.has(kind) && !hub.row(ref, caller)) throw fail(404, "there is no " + ref);
        }
        hub.emit("note", { data: { what: mask(text) }, ref, zone: zone ?? caller.zone, by: caller.name,
          level: LEVELS.indexOf(oneOf(level, LEVELS, "a level")) });
      }
    },
  },
  reads: {
    log: {
      command: "log.list", right: "see", say: "what happened, newest first",
      about: { by: "Filter events by actor or sender" },
      args: "FILTERS --kind --level --class --code --ref:text --trace:text --trouble:trouble --by --words:text",
      eg: ["swarm log list --level warning"],
      row: e => [e.seq != null ? "#" + e.seq : e.pos, clock(e.at), e.zone, e.text || e.kind].filter(Boolean),
      run(hub, args, view) {
        const messages = new Map();
        return queryAuthorizedEvents(hub, args, view).rows.map(e => logLine(hub, e, view, messages));
      }
    },
    event: {
      command: "log.show", right: "see", say: "one event and its evidence",
      args: "<seq:text>", eg: ["swarm log show 42"],
      words(e, lang) {
        const zh = lang === "zh";
        const id = e.seq != null ? "#" + e.seq : e.pos;
        const head = [id, clock(e.at), e.kind, e.zone, e.by, e.ref].filter(Boolean).join("  ");
        const lines = [head, e.text || e.kind];
        if (e.detail) lines.push("", (zh ? "详情：" : "Detail:"), e.detail);
        return lines.join("\n");
      },
      run(hub, { seq }, view) {
        const id = sequence(hub, seq, view);
        if (id == null) return;
        const e = hub.events.get(id);
        if (!canSeeEvent(hub, e, view)) return;
        return { ...logLine(hub, e, view), detail: canSeeDetail(e, view, hub)
          ? e.detail ?? (e.text?.length > 300 ? e.text : undefined) : undefined };
      }
    },
    trace: {
      command: "log.trace", right: "see", say: "follow one wish from request to landing",
      about: { steps: "Include detailed step evidence" },
      args: "<ref:text> --steps?", eg: ["swarm log trace T12"],
      words(t, lang) {
        const zh = lang === "zh";
        if (!t?.rows?.length) return zh ? `未找到 ${t?.trace ?? ""} 的追踪记录。` : `No events found for trace ${t?.trace ?? ""}.`;
        const lines = [(zh ? "追踪：" : "Trace: ") + t.trace];
        for (const r of t.rows) {
          const delta = r.ms ? " (+" + span(r.ms) + ")" : "";
          lines.push([clock(r.at), r.by, (r.say || r.stage) + delta].filter(Boolean).join("  "));
        }
        if (t.steps?.length) {
          lines.push("", zh ? "步骤证据：" : "Step details:");
          for (const s of t.steps) lines.push([clock(s.at), s.ref, s.detail].filter(Boolean).join("  "));
        }
        return lines.join("\n");
      },
      run: buildTrace
    }
  }
};

function logLine(hub, e, view, messages = new Map()) {
  const line = lineFor(e, view, hub);
  if (e.held || !/^message\/[1-9]\d*$/.test(e.ref) || !view.owner && !hub.access) return line;
  if (!messages.has(e.ref)) {
    const id = Number(e.ref.slice(8)), source = hub.tables.message.get(id);
    const m = source && !source.held && ["open", "done"].includes(source.state) && hub.row(e.ref, view);
    if (m?.text && !m.replaced) {
      const characters = [...m.text.slice(0, 482)];
      const text = characters.length > 240 ? characters.slice(0, 239).join("") + "…" : m.text;
      messages.set(e.ref, { from: m.from, to: m.to, type: m.type, text });
    } else messages.set(e.ref, null);
  }
  const message = messages.get(e.ref);
  return message ? { ...line, message } : line;
}

function facts({ say, routine, ...data }) {
  const visible = { say };
  if (routine) visible.routine = true;
  for (const [, name] of say.matchAll(/\{(\w+)\}/g)) visible[name] = data[name];
  return visible;
}

export function lineFor(e, view = {}, hub = null) {
  const owner = Boolean(view.owner);
  const held = !owner && e.held;
  const base = {
    at: e.at,
    origin: e.origin ?? undefined,
    kind: e.kind,
    ref: e.ref ?? undefined,
    zone: e.zone ?? undefined,
    by: e.by ?? undefined,
    machine: e.machine ?? "here",
    class: e.class ?? undefined,
    code: eventCode(e) ?? undefined,
    thing: e.thing ?? e.data?.thing ?? undefined,
    trace: owner ? (eventTrace(e) ?? undefined) : undefined,
    task: owner ? e.data?.task : undefined,
    trouble: eventTrouble(e) ?? undefined,
    level: e.level || undefined,
    text: held ? undefined : short(e.text, 300),
    data: owner && e.data?.say ? facts(e.data) : undefined,
    more: canSeeDetail(e, view, hub) && (e.more || e.detail || e.text?.length > 300) ? true : undefined,
    held: held ? true : undefined
  };
  if (owner || !hub) {
    return { seq: e.seq, ...base };
  }
  return { pos: encodePosition(hub, e.seq, view), ...base };
}

const routine = {
  "task.added": "{who} added “{title}”.",
  "task.waiting": "“{title}” is waiting for earlier work.",
  "task.ready": "“{title}” is ready to assign.",
  "task.doing": "{who} took “{title}”.",
  "task.verify": "“{title}” is ready to check.",
  "task.landing": "“{title}” is ready to land.",
  "task.done": "{who} finished “{title}”.",
  "session.opened": "{who} joined to work on “{title}”.",
  "session.starting": "{who} reopened the conversation.",
  "session.working": "{who} is working on “{title}”.",
  "session.idle": "{who} finished a turn.",
  "session.closed": "{who} closed the session.",
  "session.free": "{who} is available for another task.",
  "session.gone": "The hub closed the pane for {who}.",
  "zone.opened": "{who} opened “{title}” for work.",
  "zone.closed": "{who} closed “{title}”.",
  "repo.tree": "The hub prepared a separate workspace for {who}."
};

const sentences = {
  ...routine,
  "task.handed": "{who} handed in “{title}”: {what}.",
  "task.accepted": "{who} verified “{title}”: {what}.",
  "task.returned": "{who} returned “{title}” for correction: {what}.",
  "task.repeated": "{who} stopped “{title}” after {n} returns: {what}.",
  "task.finished": "{who} finished “{title}”: {what}.",
  "task.completed": "All parts of “{title}” are done.",
  "task.held": "{who} paused “{title}”: {what}.",
  "task.dropped": "{who} set “{title}” aside: {what}.",
  "task.changed": "{who} revised “{title}”: {what}.",
  "task.orphaned": "{who} dropped “{title}”; {n} dependent tasks need a new plan.",
  "session.lead": "{who} took over coordination of the swarm.",
  "session.moved": "{who} switched to {model} and kept the conversation.",
  "session.compacted": "{who} resumed from a summary of the conversation.",
  "session.damaged": "Some of {who}’s conversation was unreadable. Records skipped: {n}.",
  "session.waiting": "{service} did not answer {who} on “{title}”; the hub will retry.",
  "session.login": "{service} needs the owner to sign in before {who} can continue “{title}”.",
  "session.payment": "{service} paused “{title}” until the owner resolves a payment issue.",
  "session.refused": "{service} declined “{title}” for {who}; a repair agent will investigate.",
  "session.allowance": "{who} paused “{title}” because {service} reached its limit; the hub will look for another account.",
  "session.blocked": "{who} needs the owner’s permission to continue “{title}”.",
  "session.lost": "{who} lost the pane for “{title}”; the hub will reopen the conversation.",
  "session.unreachable": "The hub cannot confirm whether {who} is connected; it will check before reopening the pane.",
  "session.reachable": "The hub can see the terminal for {who} again.",
  "session.failed": "The hub could not open a pane for {who}; it will retry.",
  "session.progress": "{who} is making progress again.",
  "session.stuck": "{who} has not handed in “{title}” after three reminders; a repair agent will investigate.",
  "session.still": "{who} has made no progress on “{title}” for {time}; the hub will check in.",
  "session.succeeded": "{who} handed the work and conversation to {other}.",
  "session.ended": "{who} closed the session: {what}.",
  "limit.low": "{service} has used {percent}% of its allowance; the hub will limit new work.",
  "limit.empty": "{service} has reached its allowance; the hub will use another account or resume at {at}.",
  "limit.hit": "{service} declined more work because the allowance ran out.",
  "limit.back": "The allowance for {service} has renewed; waiting agents can continue.",
  "repo.landed": "{who} landed “{title}” after the checks passed in {time}.",
  "repo.left": "The hub kept a workspace with uncommitted edits so the author can finish.",
  "repo.kept": "Git kept a branch it could not safely remove.",
  "repo.github": "GitHub did not answer; the hub kept the last known review status.",
  "pull.open": "GitHub opened “{title}” for review.",
  "pull.draft": "GitHub marked “{title}” as a draft.",
  "pull.closed": "GitHub closed “{title}” without merging it.",
  "pull.merged": "GitHub merged “{title}”.",
  "message.sent": "{who} sent a message to {other}: {what}.",
  "message.question": "{who} asked {other}: {what}",
  "decision.made": "{who} decided: {what}.",
  "artifact.kept": "{who} added “{title}” to the library.",
  "artifact.renewed": "{who} updated “{title}” in the library.",
  "machine.full": "The hub paused new assignments because {what}.",
  "machine.free": "The machine has room again; the hub can assign more work.",
  "zone.changed": "{who} updated the plan for “{title}”.",
  "zone.ended": "{who} closed “{title}”: {what}.",
  "notice.opened": "{who} asked for a decision on “{title}”.",
  "notice.followed": "{who} added a reply to “{title}”: {what}.",
  "notice.progress": "{who} updated the steps for “{title}”: {what}.",
  "notice.referred": "{who} referred “{title}” to the owner.",
  "notice.answered": "{who} answered “{title}”: {what}.",
  "board.cut": "{who} closed the chapter “{title}”; new work starts with a clean history.",
  "board.join": "{who} restored the chapter “{title}”.",
  "hub.started": "The hub started and resumed unfinished work.",
  "hub.fault": "The hub could not finish an operation; a repair agent will investigate.",
  "hub.disk": "The machine ran out of storage; a repair agent will investigate without deleting work.",
  "setting.changed": "{who} changed the setting for {what}.",
  note: "{who} noted: {what}."
};

/** A name as one reads it: who works for a task is called by its model. It says nothing about which session it was. */
export const actor = name => {
  if (!name || name === "hub") return "The hub";
  if (name === "user") return "The owner";
  if (name === "checks") return "The automated check";
  const model = /-t\d+-(?:test-)?([a-z]+)\d*(?:-\d+)?$/.exec(name)?.[1];
  if (model === "play") return name;
  if (model === "deepseek") return "DeepSeek";
  if (model === "minimax") return "MiniMax";
  return model ? model[0].toUpperCase() + model.slice(1) : name;
};

export function assertion(text) {
  const message = /^\s*AssertionError(?: \[[A-Z_]+\])?:[ \t]*(.+)$/m.exec(text)?.[1];
  return message && !/password|authorization|secret|token|api[_ -]?key/i.test(message) ? summary(message, 100) : undefined;
}

export function summary(value, limit = 130) {
  return short(String(value ?? "").split("\n", 1)[0]
    .replace(/\b[\w-]+-t\d+-(?:test-)?[a-z]+\d*(?:-\d+)?\b/g, actor)
    .replace(/`[^`]*`|\[A\d+\]|\b(?:T\d+|[a-f\d]{7,64})\b|\b[\w-]+(?:\.[a-zA-Z_]\w*)+\([^)]*\)|(?:^|\s)(?:~?\/[\w.-]+\/\S+|[A-Za-z]:\\\S+)/gi, " ")
    .replace(/\b(?:swarm|git|npm|node)\s+\S+.*/i, "")
    .replace(/（(?:提交)?\s*）|\((?:commit)?\s*\)/gi, "").trim(), limit);
}

function describe(kind, fields) {
  const data = { ...fields.data };
  let detail = fields.detail;
  const key = fields.story ?? kind;
  const say = data.say ?? (!fields.text || fields.story ? sentences[key] : undefined);
  let text = fields.text;
  if (say) {
    data.say = say;
    if (routine[key] && !fields.level && !detail) data.routine = true;
    if (say.includes("{who}")) data.who = actor(data.who ?? fields.by);
    if (data.other) data.other = actor(data.other);
    if (say.includes("{title}")) data.title = summary(data.title) || "the work";
    if (say.includes("{what}")) {
      const raw = data.what ?? text;
      const brief = key === "task.returned" || key === "task.repeated" ? assertion(raw) ?? summary(raw) : summary(raw);
      data.what = brief.replace(/[.。]+$/, "") || UNSAID;
      if (brief !== raw) detail ??= raw;
    }
    const missing = [...say.matchAll(/\{(\w+)\}/g)].some(([, k]) => data[k] == null || data[k] === "");
    if (missing) {
      const lead = say.split(": ", 1)[0];
      text = !lead.includes("{") && lead !== say ? lead + "." : text || "An event was recorded.";
      delete data.say;
    } else text = say.replace(/\{(\w+)\}/g, (_, k) => data[k]);
  }
  if (text?.length > 300) detail ??= text;
  return { text: text && short(text, 300), data: Object.keys(data).length ? data : undefined, detail };
}
