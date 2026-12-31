import { chiefOf, leadOf, participant } from "../../core/address.mjs";
import { problemOf } from "../../core/answer.mjs";
import { through } from "../../core/window.mjs";
import { scan } from "../../core/guard.mjs";
import { posix } from "node:path";
import { address, fold, screenAddress } from "./version.mjs";
import { absent, atPlace, boundary, may, open, resolve, version, where } from "./read.mjs";
import { merge } from "./merge.mjs";
import { batchWrite, changeType, typeOf, write } from "./write.mjs";
import { fixed } from "./kit.mjs";

const minute = 60000, day = minute * 1440;
export const settleIn = 30 * minute;
const terms = text => new Set(fold(text).match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}]+/gu));

export function similarTitle(hub, row, caller) {
  if (!hub.tables.found || !row.title || caller.role === "hub") return;
  const words = [...terms(row.title)].slice(0, 16);
  if (words.length < 2) return;
  const view = through(hub, caller);
  const root = row.zone?.split(".")[0] ?? "";
  const query = "title: (" + words.map(w => '"' + w + '"').join(" OR ") + ")";
  const hits = view.store.all(`SELECT DISTINCT a.id,a.zone,a.place,a.title FROM words JOIN found f ON f.id=words.rowid
    JOIN artifact a ON a.id=substr(f.ref,10)
    WHERE words MATCH ? AND f.kind='artifact' AND a.title IS NOT NULL AND a.era IS NULL
    AND a.gone IS NULL AND a.stale IS NULL AND a.held IS NOT 1 AND a.version>0
    AND (coalesce(a.zone,'')=? OR substr(a.zone,1,length(?)+1)=?||'.') LIMIT 64`, query, root, root, root);
  const candidates = hits.filter(a => boundary(hub, a.zone) === boundary(hub, row.zone))
    .map(a => ({ a, words: terms(a.title) }));
  const rare = words.filter(w => candidates.filter(c => c.words.has(w)).length <= Math.max(2, candidates.length / 2));
  if (rare.length < 2) return;
  let best, most = 0;
  for (const candidate of candidates) {
    const n = rare.filter(w => candidate.words.has(w)).length;
    if (3 * n >= 2 * rare.length && n > most) { best = candidate.a; most = n; }
  }
  if (best) return { id: best.id, title: best.title, path: where(best) };
}

export function remindClash(hub, a, n, by) {
  const at = hub.store.value("SELECT at FROM version WHERE entry=? AND n=?", a.id, n);
  hub.tables.file_notice.add({ reader: "@coord", entry: a.id, n, kind: "clash/" + n, due: at + settleIn, by, wake: 1 });
}
const fail = message => { throw Object.assign(new Error(message), { code: "content", status: 422 }); };
const ref = row => "artifact/" + row.id;
const placeOf = (hub, zone) => hub.live.helm?.writer?.(zone ?? "", hub.ledger?.vector()) ?? hub.ledger?.writer("artifact", { zone: zone ?? null }) ?? hub.ledger?.id ?? "here";
const repoOf = (hub, zone) => hub.modules.zone.chain(zone).reverse().map(id => hub.tables.zone.get(id)?.project?.repo).find(Boolean);

const rateNotice = Symbol("orbit.context.rateNotice");

export function sendRateNotice(hub, error) {
  const notify = error?.[rateNotice];
  if (!notify || hub.store?.inTransaction) return;
  delete error[rateNotice];
  try { notify(); } catch { /* ignore notification failures */ }
}

export function charge(hub, entry, actor, kind, { before, after, why } = {}) {
  const created = kind === "create", author = created ? actor.name
    : hub.store.value('SELECT "by" FROM version WHERE entry=? ORDER BY n LIMIT 1', entry.id);
  const counts = created || kind !== "checked" && actor.name !== author;
  if (counts && actor.name !== actor.person) {
    const limit = created ? 60 : 30;
    const n = hub.store.value("SELECT count(*) FROM file_action WHERE actor=? AND charged=? AND at>?", actor.name,
      created ? "new" : "other", hub.now() - 10 * minute);
    if (n >= limit) {
      const err = problemOf("much", "at most " + limit + (created ? " new entries" : " changes to others' entries") + " in ten minutes; ask your coordinator");
      const chief = entry.zone ? chiefOf(hub, entry.zone) : leadOf(hub);
      if (chief?.name && chief.name !== actor.name && hub.modules.message?.tell) {
        const text = hub.setting("userLanguage") === "zh"
          ? `${actor.name} 在 10 分钟内达到资料库限额（${limit} 次${created ? "新建" : "修改他人条目"}），请核对。`
          : `${actor.name} hit the 10-minute library limit (${limit} ${created ? "new entries" : "changes to others' entries"}).`;
        err[rateNotice] = () => hub.modules.message.tell(hub, chief.name, text, { zone: entry.zone });
      }
      throw err;
    }
  }
  hub.tables.file_action.add({ entry: entry.id, zone: entry.zone, actor: actor.name, kind, before, after, why, at: hub.now(),
    charged: counts ? created ? "new" : "other" : null });
}

function canSee(hub, caller, right, zone) {
  if (!caller) return false;
  try { return may(hub, caller, right, zone); }
  catch (error) { if (error.status === 403) return false; throw error; }
}
function queue(hub, entry, reader, kind, wake, delay, by) {
  if (!reader) return;
  const table = hub.tables.file_notice;
  const prior = table.first("WHERE reader=? AND entry=? AND kind=?", reader, entry.id, kind);
  if (prior) table.set(prior.id, { n: entry.version, by: prior.by && prior.by !== reader ? prior.by : by, wake: prior.wake || wake });
  else if (reader !== by) {
    const batch = !kind.startsWith("clash/")
      ? table.first("WHERE reader=? AND kind=? AND due>=? ORDER BY due ASC", reader, kind, hub.now())
      : null;
    table.add({ entry: entry.id, n: entry.version, reader, kind, due: batch ? batch.due : hub.now() + delay, by, wake });
  }
}
export function notify(hub, row) {
  if (!hub.tables.file_notice.get(row.id)) return;
  if (row.kind.startsWith("clash/")) {
    const a = hub.tables.artifact.get(row.entry);
    hub.tables.file_notice.drop(row.id);
    const v = version(hub, row.entry, row.n);
    if (!a || a.gone || a.held || a.era || v?.state !== "beside" || v.cause !== "clash") return;
    const chief = a.zone ? chiefOf(hub, a.zone) : leadOf(hub);
    const caller = chief && participant(hub, chief.name);
    if (!canSee(hub, caller, "lead", a.zone)) return;
    const ref = "A" + row.entry + "@" + row.n;
    const text = hub.setting("userLanguage") === "zh" ? `${ref} 的修改已冲突半小时，请用 swarm read ${ref} --merge 核对。`
      : `The edits to ${ref} still conflict after half an hour. Review them with swarm read ${ref} --merge.`;
    hub.modules.message.tell(hub, chief.name, text, { urgent: true });
    return;
  }
  const cutoff = Math.max(hub.now(), row.due);
  const group = hub.tables.file_notice.all("WHERE reader=? AND kind=? AND due<=? ORDER BY due ASC, id ASC", row.reader, row.kind, cutoff);
  for (const item of group) hub.tables.file_notice.drop(item.id);
  const recipient = hub.tables.session.get(row.reader);
  if (recipient?.ended != null) return;
  const human = !recipient && (row.reader === "user" || hub.tables.person.get(row.reader)?.state === "open");
  if (!recipient && !human) return;
  const caller = participant(hub, row.reader);
  const lines = [];
  let urgent = false;
  for (const item of group) {
    if (item.by === item.reader) continue;
    const a = hub.tables.artifact.get(item.entry);
    if (!a || a.gone || a.era || a.held || !a.version) continue;
    if (!canSee(hub, caller, "see", a.zone)) continue;
    urgent ||= !!item.wake;
    lines.push("A" + a.id + "@" + a.version + " " + where(a) + (item.kind === "stale" ? ": " + a.stale : " changed"));
  }
  if (!lines.length) return;
  const body = lines.length <= 5
    ? lines.join("\n")
    : [...lines.slice(0, 4), `… and ${lines.length - 4} more`].join("\n");
  hub.modules.message.tell(hub, row.reader, body, { urgent });
}
function stale(hub, a, why) {
  if (!a || a.stale || !a.version || a.gone || a.era || !hub.mine(ref(a))) return;
  hub.tables.artifact.set(a.id, { stale: why, due: null });
  hub.emit("context.stale", { ref: ref(a), zone: a.zone, by: "hub", data: { path: where(a), because: why } });
  const owner = a.owner?.replace(/^@/, ""), lead = a.zone && hub.tables.zone.get(a.zone)?.chief;
  queue(hub, a, owner && hub.tables.session.get(owner) ? owner : lead, "stale", false, day, "hub");
}
export function overdue(hub, a) { stale(hub, a, "the review date passed"); }

function covers(hub, a, patterns = []) {
  hub.store.run("DELETE FROM covered WHERE entry=?", a.id);
  for (const pattern of patterns ?? []) {
    if (!pattern || pattern.length > 500 || pattern.startsWith("/") || pattern.split("/").includes("..")) fail("give a relative path to cover");
    const first = pattern.search(/[*?{\[]/), fixed = first < 0 ? pattern : pattern.slice(0, first);
    const prefix = fixed.slice(0, fixed.lastIndexOf("/") + 1);
    hub.store.run("INSERT OR IGNORE INTO covered VALUES(?,?,?)", prefix, a.id, pattern);
  }
}

export function landed(hub, event) {
  const { repo, files = [], directories = [] } = event.data;
  const project = repo ?? repoOf(hub, event.zone);
  if (!project) return;
  const dirs = Array.isArray(directories) ? directories : [], touched = new Set();
  for (const item of [...files, ...dirs]) {
    const name = typeof item === "string" ? item : item.path;
    if (!name) continue;
    const dir = name.endsWith("/") || directories === true || dirs.includes(item) || item.directory;
    const prefix = dir && !name.endsWith("/") ? name + "/" : name;
    const parents = ["", ...[...prefix.matchAll(/\//g)].map(m => prefix.slice(0, m.index + 1))];
    const matches = parents.flatMap(p => hub.store.all("SELECT entry,pattern FROM covered WHERE prefix=?", p));
    if (dir) matches.push(...hub.store.all("SELECT entry,pattern FROM covered WHERE prefix>=? AND prefix<?", prefix, prefix.slice(0, -1) + "0"));
    for (const { entry, pattern } of matches) {
      if (touched.has(entry) || !dir && !posix.matchesGlob(name, pattern)) continue;
      const a = hub.tables.artifact.get(entry);
      if (a && repoOf(hub, a.zone) === project) {
        stale(hub, a, "a covered file changed");
        touched.add(entry);
      }
    }
  }
}

function notices(hub, a, by) {
  const parts = a.fold.split("/");
  const keys = ["A" + a.id, ...parts.slice(0, -1).map((_, i) => (a.zone ?? "swarm") + ":" + parts.slice(0, i + 1).join("/") + "/")];
  for (const row of hub.store.all("SELECT reader,max(wake) wake FROM follow WHERE what IN (SELECT value FROM json_each(?)) GROUP BY reader", JSON.stringify(keys)))
    queue(hub, a, row.reader, "changed", row.wake, minute, by);
}
export function track(hub, a, body, by) {
  const { owner, due, covers: paths, replaces } = body.data;
  const deadline = due ? Date.parse(due) : null;
  if (due && !Number.isSafeInteger(deadline)) fail("give a day for the next review");
  hub.tables.artifact.set(a.id, { stale: null, owner: owner ?? a.owner ?? null, due: deadline ?? a.due });
  if (paths != null) covers(hub, a, paths);
  hub.store.run("DELETE FROM named WHERE source=?", ref(a));
  if (body.text) {
    const names = new Set([...body.text.matchAll(/\bA([1-9]\d*)(?:@\d+)?\b/g)].map(m => Number(m[1])));
    const ownBoundary = boundary(hub, a.zone);
    const linkTarget = raw => {
      const clean = raw.replace(/[.,;:!?]+$/, "").split("#")[0].replace(/@\d+$/, "");
      if (!clean || /^[a-z][a-z0-9+.-]*:\/\//i.test(clean) || /^mailto:/i.test(clean)) return;
      let word = clean;
      if (!clean.includes(":")) {
        const place = clean.startsWith("/") ? posix.normalize(clean) : posix.normalize(posix.join(posix.dirname(a.place), clean));
        if (!place.startsWith("/") || place.startsWith("/../") || place === "/..") return;
        word = (a.zone ?? "swarm") + ":" + place;
      }
      let key;
      try { key = address(word, a.zone); } catch { return; }
      if (key.id) return key.id;
      if (!key.place || key.place.endsWith("/") || boundary(hub, key.zone) !== ownBoundary) return;
      const found = atPlace(hub, key) ?? (() => {
        const moved = hub.store.value("SELECT entry FROM moved WHERE zone=? AND fold=?", key.zone ?? "", key.fold);
        return moved && hub.tables.artifact.get(moved);
      })();
      if (found && !found.gone && !found.held && boundary(hub, found.zone) === ownBoundary) return found.id;
    };
    for (const m of body.text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/g)) {
      const id = linkTarget(m[1]);
      if (id) names.add(id);
    }
    for (const m of body.text.matchAll(/(?:^|[\s"'(\[<{,])([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*:\/[^\s"'<>()\[\]{},;]+)/g)) {
      const id = linkTarget(m[1]);
      if (id) names.add(id);
    }
    for (const id of names) if (id !== a.id) hub.store.run("INSERT OR IGNORE INTO named VALUES(?,?)", ref(a), id);
  }
  if (replaces) {
    const key = address(replaces, a.zone), old = key.id && hub.tables.artifact.get(key.id);
    if (!old || old.zone !== a.zone || old.id === a.id) fail("replace a different entry in the same vault");
    stale(hub, old, "a newer entry replaced it");
  }
  notices(hub, a, by);
}

function requireChange(hub, a, caller, zone = a.zone) {
  const type = typeOf(hub, a.kind, a.v, zone ?? undefined);
  if (!may(hub, caller, type.take("change"), zone)) absent();
  if (a.era || zone === "program" || zone && hub.tables.zone.get(zone)?.state !== "open") fail("a closed vault cannot change");
  if (a.place.startsWith("/kit/")) fixed(hub, { ...a, zone });
}

export function follow(hub, { what, wake, stop }, caller) {
  const key = address(what, caller.zone);
  let item;
  if (key.place?.endsWith("/")) {
    if (!may(hub, caller, "see", key.zone)) absent();
    item = (key.zone ?? "swarm") + ":" + key.fold;
  } else item = "A" + (resolve(hub, caller, key) ?? absent()).id;
  if (stop) hub.store.run("DELETE FROM follow WHERE reader=? AND what=?", caller.name, item);
  else hub.store.run("INSERT OR REPLACE INTO follow VALUES(?,?,?,?)", caller.name, item, +!!wake, hub.now());
  return { what: item, following: !stop };
}

function targets(hub, key, caller) {
  if (!key.place?.endsWith("/")) return [resolve(hub, caller, key) ?? absent()];
  if (!may(hub, caller, "see", key.zone)) absent();
  const rows = hub.tables.artifact.all(`WHERE zone IS ? AND fold>=? AND fold<? AND era IS NULL AND gone IS NULL AND held IS NOT 1 AND (version>0 OR beside>0) ORDER BY fold`,
    key.zone, key.fold, key.fold.slice(0, -1) + "0");
  if (!rows.length || rows.some(a => a.held)) absent();
  return rows;
}
export function change(hub, args, caller) {
  const key = address(args.what, caller.zone);
  if (args.type) {
    const { type, what, ...rest } = args;
    const entry = resolve(hub, caller, key) ?? absent();
    requireChange(hub, entry, caller);
    return changeType(hub, entry, type, caller, result => Object.keys(rest).length ? change(hub, { what, ...rest }, { ...caller, commit: undefined }) : result);
  }
  try {
    return (caller.commit ?? (fn => hub.tx(fn)))(() => {
    const entries = targets(hub, key, caller), results = [];
    for (const a of entries) {
      requireChange(hub, a, caller);
      const update = {};
      if (args.to) {
        const suffix = key.place?.endsWith("/") ? a.place.slice(key.place.length) : "";
        if (suffix && !args.to.endsWith("/")) fail("move a folder to a folder");
        const dest = address(args.to + suffix, a.zone);
        if (!dest.place || dest.place.endsWith("/") || dest.part || dest.n) fail("give a new entry address");
        requireChange(hub, a, caller, dest.zone);
        screenAddress(hub, dest, caller);
        if (boundary(hub, dest.zone) !== boundary(hub, a.zone)) fail("use file release to leave an isolated zone");
        if (placeOf(hub, dest.zone) !== placeOf(hub, a.zone)) fail("copy, verify and then drop the original on a different home");
        if (atPlace(hub, dest) || pending(hub, a)) fail("the destination is occupied or this entry has pending changes");
        if (dest.fold.startsWith("/kit/") || a.fold.startsWith("/kit/")) fail("write and review a new kit part instead");
        hub.store.run("INSERT OR REPLACE INTO moved VALUES(?,?,?,?)", a.zone ?? "", a.fold, a.id, hub.now());
        Object.assign(update, dest);
      }
      for (const field of ["owner","title","name"]) if (args[field] != null) update[field] = args[field];
      if (args.due != null) update.due = args.due;
      if (args.covers) covers(hub, a, args.covers);
      if (args.checked) update.stale = null;
      const to = where({ ...a, ...update });
      const checkedAfter = args.checked && a.version ? to + "@" + a.version : to;
      charge(hub, a, caller, args.checked ? "checked" : "move", { before: where(a), after: checkedAfter, why: args.checked });
      hub.tables.artifact.set(a.id, update);
      hub.emit(args.checked ? "context.checked" : "context.moved", { zone: a.zone, ref: ref(a), by: caller.name,
        data: args.checked ? { path: to, why: args.checked } : { from: where(a), to } });
      results.push({ id: a.id, path: to });
    }
    return results;
  });
  } catch (error) {
    sendRateNotice(hub, error);
    throw error;
  }
}

const pending = (hub, a) => hub.store.value("SELECT 1 FROM version WHERE entry=? AND state='beside'", a.id);
const needed = (hub, a) => hub.store.value(
  "SELECT 1 FROM named n LEFT JOIN artifact s ON n.source='artifact/'||s.id " +
  "WHERE n.entry=? AND (n.source NOT LIKE 'artifact/%' OR (s.id IS NOT NULL AND s.gone IS NULL AND s.era IS NULL))", a.id)
  || hub.store.value("SELECT 1 FROM kit_use WHERE entry=?", a.id);

export function drop(hub, { what, why, anyway }, caller) {
  try {
    return hub.tx(() => targets(hub, address(what, caller.zone), caller).map(a => {
      requireChange(hub, a, caller);
      if (!why?.trim()) fail("say why the file goes");
      if (pending(hub, a)) fail("settle pending changes before dropping this file");
      if (!anyway && needed(hub, a))
        fail("an entry or kit still needs this file");
      charge(hub, a, caller, "drop", { before: where(a), why });
      hub.tables.artifact.set(a.id, { gone: hub.now(), due: null });
      hub.emit("context.dropped", { zone: a.zone, ref: ref(a), by: caller.name, data: { path: where(a), why } });
      return { id: a.id, path: where(a), dropped: true };
    }));
  } catch (error) {
    sendRateNotice(hub, error);
    throw error;
  }
}

export async function release(hub, { what, to, why }, caller) {
  if (!caller.person || caller.name !== caller.person || !["terminal", "device"].includes(caller.proof))
    throw Object.assign(new Error("only a person can release a file"), { code: "person", status: 403 });
  const key = address(what, caller.zone), a = resolve(hub, caller, key) ?? absent();
  const source = boundary(hub, a.zone), dest = address(to);
  if (!source || !dest.zone || !dest.place || dest.place.endsWith("/") || dest.fold.startsWith("/kit/") ||
      boundary(hub, dest.zone) === source || !may(hub, caller, "lead", a.zone) || !may(hub, caller, "work", dest.zone)) absent();
  if (!why?.trim() || atPlace(hub, dest)) fail("give a reason and a new address");
  const file = await open(hub, what, caller);
  if (file.text == null || file.part || file.state !== "head") fail("release a complete approved text");
  const verdict = await scan(hub, { where: "file", from: caller, text: file.text, zone: dest.zone, place: dest.zone });
  const named = [source, a.zone].some(z => fold(file.text).includes(fold(z)));
  if (named || verdict.action !== "pass" || /<secret\b/.test(file.text))
    throw Object.assign(new Error("guard blocked release" + (named ? ": isolated zone name" : "")), { code: "clash" });
  const commit = caller.commit ?? (fn => hub.tx(fn));
  return write(hub, { path: to, type: "doc", text: file.text }, { ...caller, commit: save => commit(() => {
    const current = resolve(hub, caller, key);
    if (!current || current.id !== a.id || current.version !== a.version || !may(hub, caller, "lead", a.zone) ||
        boundary(hub, a.zone) !== source || atPlace(hub, dest)) absent();
    const saved = save();
    if (saved.version !== 1 || saved.state !== "head") fail("the release needs another review");
    hub.emit("context.released", { ref: ref(a), zone: a.zone, by: caller.name,
      data: { to, version: file.version, digest: file.digest, why } });
    return { released: "A" + saved.id, version: 1, zone: dest.zone, text: file.text };
  }) });
}

export async function undo(hub, who, since, why, caller, { dry, zone } = {}) {
  const by = who.replace(/^@/, ""), rows = hub.store.all(`SELECT h.entry,h.n,h.base FROM version h
    JOIN artifact a ON a.id=h.entry LEFT JOIN version t ON t.entry=h.entry AND t.n=h.other AND t.state='taken' AND t.went=h.n
    WHERE h.state='head' AND coalesce(h.ended,h.at)>=? AND (h."by"=? OR (h."by"='hub' AND t."by"=?))
      AND a.era IS NULL AND a.gone IS NULL AND (? IS NULL OR a.zone=?) ORDER BY h.entry,coalesce(h.ended,h.at) DESC,h.n DESC`,
    since, by, by, zone ?? null, zone ?? null);
  const entries = [], unresolved = [], writes = [];
  for (const [id, items] of Map.groupBy(rows, row => row.entry)) {
    const a = hub.tables.artifact.get(id), path = "A" + id;
    if (!may(hub, caller, "see", a.zone) || !hub.mine(ref(a))) continue;
    if (!may(hub, caller, "lead", a.zone) || !may(hub, caller, typeOf(hub, a.kind, a.v, a.zone ?? undefined).take("change"), a.zone) ||
        a.zone === "program" || a.zone && hub.tables.zone.get(a.zone)?.state !== "open") {
      unresolved.push(path);
      continue;
    }
    let current = version(hub, id, a.version), text, remove = false, conflict = false;
    if (current && !current.binary) text = (await hub.objects.get(current.digest)).toString();
    for (const step of items) {
      const after = version(hub, id, step.n), before = version(hub, id, step.base);
      if (!step.base) {
        const allHeads = hub.store.value("SELECT count(*) FROM version WHERE entry=? AND state='head'", id);
        remove = allHeads === items.length && !pending(hub, a) && !needed(hub, a);
        conflict = !remove;
        break;
      }
      if (text == null || !before || !after || before.binary || after.binary || after.batch) { conflict = true; break; }
      const previous = (await hub.objects.get(before.digest)).toString(), changed = (await hub.objects.get(after.digest)).toString();
      const result = merge(changed, previous, text);
      if (result.places) { conflict = true; break; }
      text = result.text;
    }
    if (conflict || hub.tables.artifact.get(id)?.version !== a.version) { unresolved.push(path); continue; }
    entries.push({ path, version: a.version, remove });
    if (!remove) writes.push({ path, base: a.version, text, why });
  }
  if (dry) return { entries, unresolved };
  return batchWrite(hub, writes, caller, null, () => {
    for (const item of entries) if (item.remove) {
      const row = hub.tables.artifact.get(Number(item.path.slice(1)));
      if (!row || row.version !== item.version) fail("the entry changed during undo");
      drop(hub, { what: item.path, why }, caller);
    }
    return { entries, unresolved };
  });
}
