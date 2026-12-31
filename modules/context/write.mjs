import { hash, randomUUID } from "node:crypto";
import { problemOf } from "../../core/answer.mjs";
import { check, record, scan } from "../../core/guard.mjs";
import { get } from "../type.mjs";
import { inline } from "../../core/object.mjs";
import { fields, placement, register, TEXT_LIMIT } from "./fields.mjs";
import { absent, atPlace, boundary, may, resolve, recount, version, where } from "./read.mjs";
import { address, decide, screenAddress } from "./version.mjs";
import { charge, remindClash, sendRateNotice, settleIn, similarTitle, track } from "./fresh.mjs";
import { checkKitText, fixed, kitFields } from "./kit.mjs";
import { enforceRoom, personOf, versionPersonSql, withRoom } from "./room.mjs";
import { fetchUpload, head, uploadScope } from "./upload.mjs";

const sha = data => hash("sha256", data);
const retry = Symbol("optimistic write retry");
const fail = message => { throw problemOf("content", message); };
const changed = (canRetry = true) => {
  const err = problemOf("clash", "the entry changed while writing; read it again");
  if (canRetry) err[retry] = true;
  throw err;
};
const retype = Symbol("change an entry type");
const released = Symbol("guard-approved version");
const relay = Symbol("forwarded relay parts");
const inFolder = Symbol("file from a checked skill folder");
const child = place => /^\/kit\/skill\/[^/]+\/(?!SKILL\.md$).+/i.test(place);
const kit = place => /^\/kit\/([^/]+)\//i.exec(place)?.[1].toLowerCase();
const isCheckedKit = type => type.is("prompt") || type.is("instruction") || type.is("skill");
const forbid = message => { throw problemOf("right", message); };
const setting = (hub, key, value) => hub.settings.has(key) ? hub.setting(key) : value;

export function typeOf(hub, kind, v, zone) {
  register(hub);
  const type = get(hub, "context", kind, v, { zone });
  if (type.aside || type.abstract) fail("choose a writable file type");
  return type;
}
export function isWritableType(hub, name, zone) {
  if (!name || typeof name !== "string") return false;
  register(hub);
  try {
    const type = get(hub, "context", name, undefined, { zone: zone ?? undefined });
    return Boolean(type && !type.aside && !type.abstract);
  } catch { return false; }
}
function writable(hub, caller, row) {
  if (!may(hub, caller, "say", row.zone)) absent();
  const zone = row.zone && hub.tables.zone.get(row.zone);
  if (row.era || row.zone === "program" || zone?.state === "closed") fail("this vault or chapter is read only");
  if (zone?.types?.length && !zone.types.includes(row.kind)) fail("this vault does not take this file type");
  return zone;
}
export function target(hub, caller, input) {
  const zone = input.zone ?? caller.zone ?? null;
  let key = input.path ? address(input.path, zone) : { type: input.type, zone };
  if (key.n || key.part) fail("write to the entry and name its version with --base");
  if (key.name && isWritableType(hub, key.name, zone)) key = { type: key.name, zone };
  let entry = key.place ? atPlace(hub, key) : key.type ? undefined : resolve(hub, caller, key, { dropped: input.back != null }) ?? absent();
  const expected = kit(key.place ?? entry?.place);
  const member = child(key.place ?? entry?.place);
  if (member && !input[inFolder]) fail("write and review a skill folder together");
  const requested = member ? "file" : input.type ?? entry?.kind ?? key.type ?? expected ?? (/\.json$/i.test(key.place) ? "data" : "doc");
  const type = typeOf(hub, requested, undefined, entry?.zone ?? key.zone ?? undefined);
  const kind = type.scope ? type.scope + ":" + type.id : type.id;
  const title = input.title ?? entry?.title ?? input.name ?? key.place?.split("/").at(-1) ?? type.id;
  const generated = !entry && !key.place && placement(type.take("place"), {
    ...input.data, title, name: input.name ?? (input.text ? fields(input.text, "").name : undefined),
    file: input.filename, agent: caller.name, task: input.task, date: new Date(hub.now()).toISOString().slice(0, 10)
  });
  const loc = entry ?? (key.place ? key : address(generated.place, key.zone));
  if (!loc.place || loc.place.endsWith("/")) fail("write to an entry, not a folder");
  if (!entry && !key.place) {
    entry = atPlace(hub, loc);
    if (entry && generated.template.includes("{title}")) fail("use the existing address or another title");
  }
  if (entry?.held) absent();
  if (entry?.era != null) fail("this chapter is closed and cannot be edited");
  if (input[relay] && (entry?.id !== input[relay].entry || entry?.version !== input.base || entry?.beside)) changed(false);
  if (entry && entry.kind !== kind) {
    if (!input[retype] || (typeof input[retype] === "string" && entry.kind !== input[retype]))
      fail("the type at this address differs; use file set");
    for (const spec of [typeOf(hub, entry.kind, entry.v, entry.zone ?? undefined), type]) if (!may(hub, caller, spec.take("change"), entry.zone)) absent();
    if (entry.beside || kit(entry.place) || type.is("kit")) fail("settle pending work and review kit changes separately");
  }
  if (entry?.gone && !input.back) fail("restore the entry with --back");
  const row = { zone: loc.zone, place: loc.place, fold: loc.fold, kind, v: type.v, title, name: input.name ?? entry?.name,
    task: input.task ?? entry?.task, session: input.session ?? (caller.name === caller.person ? null : caller.name) };
  writable(hub, caller, row);
  const slot = kit(row.place);
  if (slot) fixed(hub, row);
  if (!member && (slot ? !type.is(slot) : type.is("kit"))) fail("choose a matching kit path and type");
  return { entry, type, row };
}

function grant(hub, caller, zone, digest, bytes) {
  const scope = { ...uploadScope(hub, caller, zone), readable(d) {
    const rows = hub.store.all(`SELECT a.zone,v.bytes FROM version v JOIN artifact a ON a.id=v.entry WHERE v.digest=?
      AND v.cause IS NOT 'guard' AND v.thin IS NULL AND v.erased IS NULL AND a.gone IS NULL AND a.held IS NOT 1`, d);
    return rows.find(a => boundary(hub, a.zone) === scope.boundary && may(hub, caller, "see", a.zone))?.bytes;
  } };
  if (!Number.isSafeInteger(bytes) || !/^[a-f0-9]{64}$/.test(digest) || head(hub, scope, digest)?.bytes !== bytes) absent();
}
function source(hub, caller, input, { entry, row }) {
  if (["text", "digest", "copy", "back"].filter(k => input[k] != null).length !== 1 || input.source != null)
    fail("give exactly one file source");
  if (input.text != null) {
    if (typeof input.text !== "string") fail("give text as the source");
    return { data: Buffer.from(input.text) };
  }
  if (input.digest != null) {
    grant(hub, caller, row.zone, input.digest, input.bytes);
    return { digest: input.digest, origin: 0 };
  }
  const key = input.copy && address(input.copy, caller.zone);
  const a = (key ? resolve(hub, caller, key) : entry) ?? absent();
  if (boundary(hub, row.zone) !== boundary(hub, a.zone)) fail("use file release to leave an isolated zone");
  const v = version(hub, a.id, input.back ?? key.n ?? a.version) ?? absent();
  if (input.back && v.state !== "head") fail("restore only a previous head");
  return { digest: v.digest, origin: v.origin, fields: v.kind === row.kind ? v.data : undefined };
}

function parsed(type, row, text, extra) {
  if (child(row.place)) return {};
  if (text == null && type.is("kit")) fail("a kit part must be readable text");
  const given = text == null ? {} : fields(text, row.place);
  if (type.is("tools")) for (const key of ["allow","deny","code"]) {
    if (given[key] != null && !Array.isArray(given[key])) fail(key + " must be a list");
  }
  const values = { ...given, ...extra };
  const url = text?.trim() ?? "";
  if (type.is("link") && !values.url && /^https?:\/\/\S+$/.test(url)) values.url = url;
  const data = type.is("kit") ? kitFields(type, row, values) : type.is("data") && !type.is("view") ? values : type.fill(values);
  const rule = type.rule("check");
  if (rule && rule.run({ ...data, title: row.title, path: where(row), bytes: Buffer.byteLength(text ?? "") }) !== true)
    fail("the " + row.kind + " check failed: " + rule.source);
  if (type.is("skill") && !data.description?.trim()) fail("a skill needs a description");
  if (type.is("skill") && row.place.split("/").at(-2) !== data.name) fail("use the skill name as its folder");
  return data;
}
export async function checked(hub, caller, target, data, input, holder, origin) {
  const { row, type } = target, under = !!kit(row.place);
  const cap = Math.min(type.take("most"), setting(hub, "entryMost", 64 * 1024 ** 2));
  if (data.length > cap) fail("this version is too large for its type");
  let text, guard, server;
  if (data.length <= TEXT_LIMIT && !data.includes(0) && Buffer.from(data.toString()).equals(data)) {
    const rawText = data.toString();
    if (!type.is("picture")) {
      text = rawText;
      if (/^(?:<{7}|>{7})(?: |$)/m.test(text)) fail("the text still holds a merge marker");
    }
    const candidate = text ?? (input.text != null ? rawText : "");
    if (candidate.trim()) {
      const inspect = data.length > 16384 ? scan : check;
      if (type.is("server")) server = parsed(type, row, text, input.data);
      const secretRefs = server && [...Object.values(server.env ?? {}), ...Object.values(server.headers ?? {})];
      guard = await inspect(hub, { text: candidate, from: caller, origin, secretRefs, forward: !!input[relay], where: under ? "kit" : "file",
        place: row.zone, zone: row.zone, scope: boundary(hub, row.zone), task: input.task ?? row.task, self: true });
      if (guard.action === "refuse") fail(guard.say);
      if (guard.text !== candidate) {
        if (under || input.digest || input.back || input.copy || input[released]) fail("the guard would alter the file; remove the sensitive text first");
        if (text != null) text = guard.text;
        data = Buffer.from(guard.text);
      }
    }
  }
  if (data.length > cap) fail("this version is too large for its type");
  const values = server ?? parsed(type, row, text, input.data);
  if (under && !values.off && isCheckedKit(type)) {
    const nextN = input.accept ?? (target.entry ? (hub.store.value("SELECT coalesce(max(n),0)+1 FROM version WHERE entry=?", target.entry.id) ?? 1) : 1);
    checkKitText(hub, row, text, values, nextN);
  }
  const digest = data.length > inline ? await hub.objects.put(data, { holder }) : sha(data);
  return { text, bytes: data.length, data: values, digest, body: data.length <= inline ? data : undefined,
    origin: guard?.origin ?? origin ?? null, guard, binary: text == null };
}

async function withText(hub, v) {
  return !v || v.binary ? v : { ...v, text: (await hub.objects.get(v.digest)).toString() };
}
function review(hub, caller, type, zone, input) {
  return !input[relay] && !may(hub, caller, type.take("change"), zone) || !input.back &&
    (type.is("skill") || type.take("review") && !may(hub, caller, "lead", zone));
}
function authError(hub, a, v, caller) {
  const whereZone = a.zone ?? "the swarm";
  if (v.cause === "clash" && v.by !== caller.name && (hub.now() - v.at < settleIn || !may(hub, caller, "lead", a.zone)))
    return "only the author or whoever leads " + whereZone + " after 30 minutes can settle this clash";
  const type = typeOf(hub, v.kind, v.v, a.zone ?? undefined);
  if (v.cause === "returned" && !may(hub, caller, "lead", a.zone))
    return "only somebody who leads " + whereZone + " can settle returned work";
  const skill = type.is("skill") || child(a.place);
  if ((skill || type.take("review")) && v.by === caller.name)
    return "you wrote version " + v.n + " yourself: somebody else accepts a " + (skill ? "skill" : type.id);
  if (skill && caller.name !== caller.person) {
    const session = hub.tables.session.get(v.by);
    const author = session ? session.person || "user" : v.by.split("/")[0];
    if (author === caller.person)
      return "another agent of the same person cannot accept a skill; ask the person or another member to review it";
  }
  const need = type.take("change");
  if (!may(hub, caller, need, a.zone))
    return need === "lead"
      ? "only somebody who leads " + whereZone + " accepts a " + type.id
      : "only somebody with " + need + " access in " + whereZone + " accepts a " + type.id;
  return null;
}
const SHORT_DATA = { status: "status", tag: "tag", tags: "tag", title: "title", reason: "reason", why: "reason" };
function screenShort(hub, caller, zone, key, where, value) {
  if (typeof value !== "string" || !value.trim()) return value;
  const checked = key && caller.checked?.[key];
  if (checked && checked.text === value && checked.action !== "hold" && checked.action !== "refuse") return checked.text;
  const ans = check(hub, { text: value, from: caller, where, zone, place: zone ?? "file", self: true });
  if (ans.action === "refuse" || ans.action === "hold") fail(ans.say ?? "the text needs review");
  return ans.text;
}
function screenData(hub, caller, zone, value, where = "file") {
  if (Array.isArray(value)) return value.map(item => screenData(hub, caller, zone, item, where));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, screenData(hub, caller, zone, v, SHORT_DATA[k] ?? "file")]));
  }
  return typeof value === "string" ? screenShort(hub, caller, zone, null, where, value) : value;
}
async function plan(hub, input, caller, holder) {
  const t = target(hub, caller, input), { row, type, entry } = t;
  if (!input[released]) {
    if (input.why != null) input = { ...input, why: screenShort(hub, caller, row.zone, "why", "reason", input.why) };
    if (input.title != null) {
      const cleanTitle = screenShort(hub, caller, row.zone, "title", "title", input.title);
      input = { ...input, title: cleanTitle };
      row.title = cleanTitle;
    }
    if (input.name != null) {
      const cleanName = screenShort(hub, caller, row.zone, "name", "title", input.name);
      input = { ...input, name: cleanName };
      row.name = cleanName;
    }
    if (input.data != null) {
      input = { ...input, data: screenData(hub, caller, row.zone, input.data) };
    }
  }
  const head = entry?.version ? version(hub, entry.id, entry.version) ?? absent() : null;
  const pending = input[released] ?? (input.accept ? version(hub, entry.id, input.accept) ?? absent() : null);
  if (pending && !input[released]) {
    if (pending.state !== "beside") absent();
    const denied = authError(hub, entry, pending, caller);
    if (denied) forbid(denied);
  }
  const old = !input.offline && entry && (caller.intent?.entry === entry.id ? caller.intent.n : hub.store.value("SELECT n FROM reading WHERE reader=? AND entry=?", caller.name, entry.id));
  const basis = pending ? pending.base : input.base ?? (input.back ? head?.n : old);
  const parents = basis ? [basis].flat().map(n => version(hub, entry?.id ?? absent(), +n) ?? absent()) : [];
  const [base, other] = parents;
  if (parents.length > 2 || other && (other.state !== "beside" || base.n !== head?.n || authError(hub, entry, other, caller)))
    fail("give the current head and a version you may settle");
  if (input.digest && !input[released]) await fetchUpload(hub, caller, row.zone, input);
  const src = input[released] ? { digest: pending.digest, origin: pending.origin, fields: pending.data } : source(hub, caller, input, t);
  const data = src.data ?? await hub.objects.get(src.digest);
  const checkReview = (!pending || !!input[released]) && (child(row.place) || review(hub, caller, type, row.zone, input));
  let body, decision, merged;
  try {
    body = await checked(hub, caller, t, data, { ...input, data: src.fields ?? (input.replaces ? { ...input.data, replaces: input.replaces } : input.data) }, holder, src.origin);
  } catch (error) {
    if (!input[released] || !["content", "large"].includes(error?.code)) throw error;
    body = { text: pending.binary ? undefined : data.toString(), bytes: pending.bytes, data: pending.data, digest: pending.digest, origin: pending.origin, binary: !!pending.binary };
    decision = { state: "beside", cause: "clash" };
  }
  if (!decision) {
    const [latest, prior] = head && base && head.n !== base.n && !body.binary
      ? await Promise.all([withText(hub, head), withText(hub, base)]) : [head, base];
    decision = decide({ head: latest, base: prior, held: !input[released] && body.guard?.action === "hold", offline: input.offline,
      propose: input.propose, effect: !!(other || pending || input.back || input.replaces || (input[retype] && entry && entry.kind !== row.kind)), review: checkReview, digest: body.digest, text: body.text });
    if (decision.merged !== undefined) {
      const origins = [body.origin, head.origin, base.origin].filter(n => n != null);
      try {
        merged = await checked(hub, caller, t, Buffer.from(decision.merged), {}, holder, origins.length ? Math.min(...origins) : null);
        if (merged.guard?.action === "hold") {
          if (!input[released]) fail("the guard held the combined text; resolve it by hand");
          merged = undefined;
          decision = { state: "beside", cause: "clash" };
        }
      } catch (error) {
        if (!input[released] || !["content", "large"].includes(error?.code)) throw error;
        merged = undefined;
        decision = { state: "beside", cause: "clash" };
      }
    }
  }
  if (pending && !input[released] && decision.state !== "head") fail("compare the versions before accepting");
  return { ...t, src, body, decision, merged, pending, base, other, checkReview, input };
}

function emit(hub, row, kind, by, data) {
  hub.emit("context." + kind, { ref: "artifact/" + row.id, zone: row.zone, by, data: { path: where(row), ...data } });
}
function settle(hub, row, n, how, caller, why, went) {
  if (!hub.store.run(`UPDATE version SET state=?,judge=?,ended=?,said=?,went=? WHERE entry=? AND n=? AND state='beside'`,
    how, caller.name, hub.now(), why ?? null, went ?? null, row.id, n).changes) changed();
  recount(hub, row.id);
  emit(hub, row, "settled", caller.name, { version: n, how, went, why });
}
function save(hub, row, n, body, state, meta) {
  if (body.body && hub.objects.now(body.body) !== body.digest) changed();
  hub.store.run(`INSERT INTO version(entry,n,state,cause,base,other,went,kind,v,extension,digest,bytes,data,origin,"by",person,task,why,batch,at,proposed,binary)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, row.id, n, state, meta.cause ?? null, meta.base ?? null, meta.other ?? null,
    meta.went ?? null, row.kind, row.v, row.place.split(".").at(-1), body.digest, body.bytes, JSON.stringify(body.data), body.origin,
    meta.by, meta.person ?? null, row.task ?? null, meta.why ?? null, meta.batch ?? null, hub.now(), +!!meta.propose, +body.binary);
}
function commit(hub, p, caller, batch) {
  const { input, row, entry, type, body, base, other, pending } = p;
  let { decision, merged } = p;
  const current = target(hub, caller, input);
  if (current.entry?.id !== entry?.id || current.entry?.version !== entry?.version || current.entry?.beside !== entry?.beside ||
      current.row.zone !== row.zone || current.row.fold !== row.fold || current.type.v !== type.v ||
      (!pending || input[released]) && p.checkReview !== (child(row.place) || review(hub, caller, type, row.zone, input)) ||
      pending && !input[released] && authError(hub, entry, pending, caller) || other && authError(hub, entry, other, caller)) changed(!input[relay]);
  const person = personOf(hub, caller);
  const nextFor = () => {
    const maxN = entry ? (hub.store.value("SELECT coalesce(max(n),0) FROM version WHERE entry=?", entry.id) ?? 0) : 0;
    const baseN = pending?.n ?? maxN + 1;
    return merged ? Math.max(baseN, maxN) + 1 : baseN;
  };
  if (input[released]) {
    if (!hub.store.value("SELECT 1 FROM version WHERE entry=? AND n=? AND state='beside' AND cause='guard' AND digest=?",
      entry.id, pending.n, body.digest)) changed();
    const live = merged ?? body;
    if (decision.state === "head" && kit(row.place) && !live.data?.off && isCheckedKit(type)) {
      try { checkKitText(hub, row, live.text, live.data, nextFor()); }
      catch (error) {
        if (!["content", "large"].includes(error?.code)) throw error;
        merged = undefined;
        decision = { state: "beside", cause: "clash" };
      }
    }
    if (decision.state === "beside") {
      enforceRoom(hub, row.zone, 0, { entry: entry.id, base: base?.n });
      hub.store.run("UPDATE version SET cause=?,judge=? WHERE entry=? AND n=?", decision.cause, input.judge, entry.id, pending.n);
      notifyBeside(hub, entry, pending.n, pending.by, decision, pending.batch);
      return { id: entry.id, state: "beside", cause: decision.cause, version: pending.n };
    }
  } else if (p.src.digest && source(hub, caller, input, current).digest !== p.src.digest) changed();
  const { artifact } = hub.tables, by = caller.name, at = hub.now(), before = entry?.version ?? 0;
  if (decision.state === "same") return { id: entry.id, path: where(entry), state: "same", version: before, head: before };
  writable(hub, caller, row);
  const live = merged ?? body;
  if (!input[released] && decision.state === "head" && kit(row.place) && !live.data?.off && isCheckedKit(type))
    checkKitText(hub, row, live.text, live.data, nextFor());
  if (!entry) screenAddress(hub, row, caller);
  const restoredBy = restored(hub, entry);
  enforceRoom(hub, row.zone, (pending ? 0 : body.bytes) + (merged?.bytes ?? 0), {
    entry: entry?.id, base: base?.n, person,
    memberAdded: (pending ? 0 : body.bytes) + (merged?.bytes ?? 0),
    restoredBy, excludeDigest: input.digest ? body.digest : null
  });
  const machine = hub.ledger?.id ?? (row.zone && hub.tables.zone.get(row.zone)?.home) ?? "here";
  row.id = entry?.id ?? artifact.add({ ...row, machine, by, made: at, at, version: 0 });
  if (!pending) charge(hub, row, caller, entry ? "edit" : "create", { why: input.why });
  const n = pending?.n ?? hub.store.value("SELECT coalesce(max(n),0)+1 FROM version WHERE entry=?", row.id);
  let next = n;
  if (merged) next = Math.max(n, hub.store.value("SELECT max(n) FROM version WHERE entry=?", row.id) ?? 0) + 1;
  const { state, cause, places } = decision;
  if (pending) {
    if (input[released]) hub.store.run("UPDATE version SET cause=NULL WHERE entry=? AND n=?", row.id, n);
    settle(hub, row, n, merged ? "taken" : "head", input[released] ? { name: input.judge } : caller, input[released] ? (input.remark ?? input.why) : input.why, merged && next);
  }
  else save(hub, row, n, body, merged ? "taken" : state, { ...input, propose: input.propose || p.checkReview, batch, by, person, cause, base: base?.n, other: other?.n, went: merged && next });
  const mark = (item, number) => {
    if (item.guard) record(hub, item.guard, { thing: "file:" + where(row) + "@" + number, zone: row.zone, scope: boundary(hub, row.zone) });
  };
  if (!pending) mark(body, n);
  if (merged) mark(merged, next);
  if (state === "beside") {
    notifyBeside(hub, row, n, by, decision, batch, before);
  } else {
    if (merged) save(hub, row, next, merged, "head", { base: before, other: n, by: "hub", person, why: "merged", batch });
    if (other) settle(hub, row, other.n, "taken", caller, input.why, next);
    const result = merged ?? body;
    artifact.set(row.id, { ...row, ...(entry?.machine === "here" && machine !== "here" && { machine }),
      by: merged ? "hub" : pending?.by ?? by, at, version: next, why: input.why,
      gone: null, digest: result.digest, bytes: result.bytes, data: result.data });
    if (input.share != null) hub.store.run("UPDATE version SET share=?,previous=? WHERE entry=? AND n=?", input.share, before, row.id, next);
    track(hub, artifact.get(row.id), result, by);
    emit(hub, row, "changed", by, { type: row.kind, title: row.title, version: next, before, task: row.task, new: !before, merged: !!merged });
    {
      const taskRow = row.task && hub.tables.task?.get(row.task);
      const scope = { zone: row.zone, private: Boolean(taskRow && (taskRow.private || taskRow.spec?.private)) };
      const roots = ["brief", "briefing", "data", "decision", "doc", "evidence", "file", "handover", "instruction", "kit", "lesson", "link", "picture", "plan", "plugin", "prompt", "report", "rubric", "run", "server", "skill", "tools", "verdict", "view"];
      const custom = type.by !== "program" || Boolean(type.scope);
      const root = custom || !roots.includes(type.id) ? "own" : type.id;
      hub.count("context." + (merged ? "merged" : !before ? "added" : "updated") + "." + root, 1, scope);
      if (custom) hub.countOwnType?.(type, (board, name) => get(hub, board, name), scope);
    }
    if (input.tell?.length && hub.modules.message?.send) {
      const ref = "A" + row.id + "@" + next;
      const text = input.why?.trim() || where(row) + " (" + ref + ")";
      hub.modules.message.send(hub, {
        from: caller, to: [input.tell].flat(), type: "note",
        zone: row.zone ?? undefined, task: row.task ?? undefined, files: [ref], text
      });
    }
  }
  const result = { id: row.id, path: where(row), state, version: next, head: state === "beside" ? before : next, cause, places, batch };
  if (p.similar) {
    result.similar = p.similar;
    result.say = hub.setting("userLanguage") === "zh" ? `已写入 A${row.id}。A${p.similar.id}「${p.similar.title}」的标题相近，请核对是否重复。`
      : `Saved A${row.id}. Check A${p.similar.id} “${p.similar.title}” for a possible duplicate.`;
  }
  return result;
}

function notifyBeside(hub, row, n, by, { cause, places }, batch, head = row.version) {
  recount(hub, row.id);
  if (cause === "clash") remindClash(hub, row, n, by);
  if (cause !== "guard") emit(hub, row, "beside", by, { type: row.kind, version: n, head, cause, batch, places });
}

export async function resume(hub, v, caller, judge, holder, remark) {
  const input = { path: where(hub.tables.artifact.get(v.entry)), [released]: v, [inFolder]: !!v.batch, judge, remark, why: v.why,
    propose: !!v.proposed || !!v.batch, offline: !v.base && !!hub.tables.artifact.get(v.entry)?.version };
  const prepared = await plan(hub, input, caller, holder);
  return () => commit(hub, prepared, caller, v.batch);
}
function folder(input, caller) {
  const { files, path, text, copy, digest, back, ...rest } = input;
  if ([text, copy, digest, back].some(v => v != null) || !Array.isArray(files) || !files.length || files.length > 2000)
    fail("use one folder with at most 2,000 files");
  const key = address(path, caller.zone), names = new Set();
  if (!key.place?.endsWith("/") || key.n || key.part) fail("choose one folder address");
  const entries = files.map(item => {
    if (!item || typeof item.path !== "string" || item.path.startsWith("/") || item.path.endsWith("/") ||
      Object.keys(item).some(k => !["path", "digest", "bytes", "base"].includes(k))) fail("invalid folder member");
    const dest = address(path + item.path, caller.zone);
    if (dest.part || dest.n || names.has(dest.fold)) fail("two paths refer to the same entry");
    names.add(dest.fold);
    return { ...rest, [inFolder]: true, path: path + item.path, digest: item.digest?.replace(/^sha256:/, ""),
      bytes: item.bytes, base: item.base ?? rest.base };
  });
  for (const name of names) if (child(name) && !names.has(name.split("/").slice(0, 4).join("/") + "/skill.md"))
    fail("a skill folder needs SKILL.md");
  return entries;
}

function restored(hub, entry) {
  return entry?.gone ? hub.store.all(`SELECT ${versionPersonSql(hub, "")} who, coalesce(sum(bytes),0) bytes FROM version
    WHERE entry=? AND bytes IS NOT NULL AND erased IS NULL AND thin IS NULL AND (cause IS NOT 'guard' OR state='beside') GROUP BY who`, entry.id) : [];
}

export async function batchWrite(hub, inputs, caller, batch, finish) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const holder = "call/" + randomUUID();
    try {
      const plans = [];
      for (const input of inputs) plans.push(await plan(hub, input, caller, holder));
      if (plans.some(p => p.decision.state === "beside")) {
        for (const p of plans) if (p.decision.state === "head") {
          p.decision = { state: "beside", cause: "review" };
          p.merged = undefined;
        }
      }
      const person = personOf(hub, caller);
      const additions = plans.flatMap(({ decision, entry, pending, body, merged }) => decision.state === "same" ? [] : [
        { person, bytes: (pending ? 0 : body.bytes) + (merged?.bytes ?? 0), digest: body.digest },
        ...restored(hub, entry).map(({ who, bytes }) => ({ person: who, bytes }))
      ]);
      return await withRoom(hub, holder, additions, () => {
        const [p] = plans;
        if (!batch && plans.length === 1 && !p.entry && p.decision.state === "head") p.similar = similarTitle(hub, p.row, caller);
        return (caller.commit ?? (task => hub.tx(task)))(() => {
          const entries = plans.map(p => commit(hub, p, caller, batch));
          return finish ? finish(entries) : batch ? { entries, batch } : entries[0];
        });
      });
    } catch (error) {
      if (error?.[retry] && attempt < 4) continue;
      sendRateNotice(hub, error);
      throw error;
    } finally { hub.objects.free(holder); }
  }
}
export async function changeType(hub, a, type, caller, after) {
  const path = "A" + a.id;
  const commit = caller.commit ?? (fn => hub.tx(fn));
  return write(hub, { path, copy: path + "@" + a.version, base: a.version, type, [retype]: true }, {
    ...caller, commit: save => commit(() => {
      const result = save();
      if (result.state !== "head") fail("this type needs a review before it can be used");
      return after(result);
    })
  });
}

export function writePlan(hub, input, caller) {
  return write(hub, { ...input, type: "plan", [retype]: "doc" }, caller);
}

export function writeRelay(hub, message, text, caller) {
  const { id, zone, task, plan: { book } } = message;
  const path = (zone ?? "swarm") + ":/relays/M" + id + ".md";
  return write(hub, { type:"doc", path, title:"Relay #" + id, text, task,
    base:book?.version, [relay]:{ entry:book?.entry } }, caller);
}
export function taskInput(hub, input) {
  if (!/^T\d+$/.test(input.task ?? "")) return input;
  const id = hub.store.value("SELECT id FROM task WHERE number=?", Number(input.task.slice(1)));
  return id ? { ...input, task: id } : input;
}

export async function write(hub, input, caller) {
  if (!caller.person && caller.since != null) {
    const s = hub.tables.session.get(caller.name);
    if (!s || s.since !== caller.since || s.ended != null) absent();
    caller = { ...caller, person: s.person ?? "user", trust: s.trust ?? "swarm", end: s.end };
  }
  input = taskInput(hub, input);
  if (input.files != null) return batchWrite(hub, folder(input, caller), caller, randomUUID());
  return batchWrite(hub, [input], caller);
}
function waiting(hub, word, caller) {
  const key = address(word, caller.zone), a = resolve(hub, caller, key) ?? absent();
  const v = version(hub, a.id, key.n) ?? absent();
  if (v.state !== "beside") fail("choose a version beside the head");
  if (!v.batch) return [{ a, v }];
  return hub.store.all("SELECT entry,n FROM version WHERE batch=? AND state='beside' ORDER BY entry", v.batch).map(item => ({
    a: resolve(hub, caller, { id: item.entry }) ?? absent(), v: version(hub, item.entry, item.n) ?? absent()
  }));
}
export async function accept(hub, word, why, caller, share) {
  if (share === 100) {
    const key = address(word, caller.zone), a = resolve(hub, caller, key) ?? absent();
    const v = version(hub, a.id, key.n);
    if (v?.n === a.version && v.share && v.share < 100 && kit(a.place)) {
      if (!may(hub, caller, typeOf(hub, v.kind, v.v, a.zone ?? undefined).take("change"), a.zone)) absent();
      if (a.era != null) fail("this chapter is closed and cannot be edited");
      if (a.zone && hub.tables.zone.get(a.zone)?.state === "closed") fail("this vault or chapter is read only");
      return (caller.commit ?? (fn => hub.tx(fn)))(() => {
        const group = v.batch ? hub.store.all("SELECT entry,n FROM version WHERE batch=? AND state='head'", v.batch) : [v];
        for (const member of group) {
          const row = hub.tables.artifact.get(member.entry);
          if (!row || row.gone || row.era != null || row.version !== member.n || row.zone !== a.zone || !kit(row.place) ||
              row.zone && hub.tables.zone.get(row.zone)?.state === "closed" ||
              !may(hub, caller, typeOf(hub, row.kind, row.v, row.zone ?? undefined).take("change"), row.zone)) changed();
          hub.store.run("UPDATE version SET share=100 WHERE entry=? AND n=?", row.id, member.n);
          emit(hub, row, "changed", caller.name, { version: member.n, before: member.n, type: row.kind, share: 100 });
        }
        return { id: a.id, version: v.n, share: 100 };
      });
    }
  }
  const group = waiting(hub, word, caller);
  const inputs = group.map(({ a, v }) => {
    const denied = authError(hub, a, v, caller);
    if (denied) forbid(denied);
    if (share != null && (!kit(a.place) || !Number.isInteger(share) || share < 1 || share > 100)) fail("choose a kit share from 1 to 100");
    if (kit(a.place) === "skill" && !why?.trim()) fail("say how you tried this skill");
    const path = "A" + a.id;
    return { path, copy: path + "@" + v.n, accept: v.n, why, share, [inFolder]: !!v.batch };
  });
  return batchWrite(hub, inputs, caller, group[0].v.batch);
}
export function decline(hub, word, why, caller) {
  return hub.tx(() => {
    const group = waiting(hub, word, caller);
    for (const { a, v } of group) {
      if (!why?.trim()) fail("say why you decline this version");
      if (v.by !== caller.name) {
        const denied = authError(hub, a, v, caller);
        if (denied) forbid(denied);
      }
      if (a.era != null) fail("this chapter is closed and cannot be edited");
      if (a.zone && hub.tables.zone.get(a.zone)?.state === "closed") fail("this vault or chapter is read only");
      settle(hub, a, v.n, "declined", caller, why);
    }
    return { id: group[0].a.id, version: group[0].v.n, state: "declined" };
  });
}
