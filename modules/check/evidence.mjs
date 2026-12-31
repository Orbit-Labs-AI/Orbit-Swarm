import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { hash } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { through } from "../../core/rights.mjs";
import { sameReview, reusable } from "./keep.mjs";
import { eligible } from "./decide.mjs";
import { head } from "../context/upload.mjs";
import { boundary } from "../context/read.mjs";

const fileDigest = value => typeof value === "string" && /^(?:sha256:)?[a-f0-9]{64}$/.test(value) ? value.slice(-64) : undefined;
const maxFile = 2 ** 20;
const lineRef = /^(.+):[1-9]\d*$/;
const pathOf = ref => lineRef.exec(ref)?.[1];
const parts = path => path.split("/").every(p => p && p !== "." && p !== ".." && !/[\0\\]/.test(p));

async function safeRead(root, rel) {
  const prefix = root.endsWith(sep) ? root : root + sep;
  let cur = root;
  const segments = rel.split("/");
  for (const seg of segments.slice(0, -1)) {
    cur = join(cur, seg);
    const dir = await lstat(cur);
    if (!dir.isDirectory()) return null;
  }
  const file = join(cur, segments.at(-1));
  const info = await lstat(file);
  if (!info.isFile() || info.size > maxFile) return null;
  const resolved = await realpath(file);
  if (!resolved.startsWith(prefix)) return null;
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const seen = await fd.stat();
    if (!seen.isFile() || seen.ino !== info.ino || seen.dev !== info.dev || seen.size > maxFile) return null;
    return await fd.readFile();
  } finally { await fd.close(); }
}

async function treeLines(hub, p, paths, read) {
  const { zone, subject: { repo, commit } } = p;
  let place;
  try {
    place = await hub.modules.repo.place(hub, { zone, repo, commit, reads: paths, role: "verify" });
  } catch (error) {
    if (/regular files/i.test(error?.message)) return;
    throw error;
  }
  try {
    const root = await realpath(place.cwd);
    for (const rel of paths) {
      try {
        const data = await safeRead(root, rel);
        if (data) read(rel, data);
      } catch (error) {
        if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw error;
      }
    }
  } finally { await place.drop(); }
}

export async function evidence(hub, p, { saw = [], file = [] }, caller) {
  const files = [file].flat(), refs = [...saw];
  if (!files.length && !refs.length || refs.length + files.length > 64) fail("usage", "A pass says what you did. Add --saw or --file");
  const attached = new Set();
  let bytes = 0;
  for (const f of files) {
    const inline = typeof f?.text === "string", size = inline ? Buffer.byteLength(f.text) : f?.bytes;
    if (!Number.isSafeInteger(size) || size < 1 || (bytes += size) > 100_000_000) fail("usage", "Give a nonempty file within the evidence limit");
    let d;
    if (inline) d = await hub.objects.put(Buffer.from(f.text));
    else {
      d = fileDigest(f.digest);
      const scope = { device: caller.end ?? hub.ledger?.name ?? "here", who: caller.name, boundary: boundary(hub, caller.zone) };
      if (!d || head(hub, scope, d)?.bytes !== size) fail("missing", "No such uploaded file");
    }
    attached.add(d);
    refs.push("sha256:" + d);
  }
  const view = through(hub, caller);
  const lines = Object.create(null), cited = Object.create(null), objects = [];
  const { subject } = p;
  const known = new Set(Object.values(subject.files ?? {}).map(fileDigest));
  const read = (path, data) => {
    if (!data.length || data.includes(0)) return;
    const text = data.toString("utf8");
    lines[path] = text.split("\n").length - Number(text.endsWith("\n"));
    cited[path] = hash("sha256", data);
  };
  const paths = new Set();
  const places = subject.kind === "tree" ? new Set(hub.tables.place.all(
    "WHERE role='verify' AND session=? AND zone=? AND repo=? AND commit_id=? AND state='active'",
    caller.name, p.zone, subject.repo, subject.commit).map(row => row.id)) : null;
  for (const [i, original] of refs.entries()) {
    const [prefix] = original.split("/", 1);
    const ref = refs[i] = places?.has(prefix) ? original.slice(prefix.length + 1) : original;
    const d = fileDigest(ref);
    if (d && ref.startsWith("sha256:")) {
      const owner = known.has(d) || attached.has(d) ? hub : view;
      if (owner.objects.info(d)?.bytes > 0) objects.push(ref);
      continue;
    }
    if (/^R\d+$/.test(ref)) continue;
    const path = pathOf(ref);
    if (!path) fail("usage", "Use --saw path:line for the pinned revision, or attach your own script with --file.");
    if (subject.kind === "tree" && parts(path)) paths.add(path);
    else {
      const key = fileDigest(subject.kind === "entry" && path === subject.place ? subject.digest : subject.files?.[path]);
      if (key && hub.objects.info(key)?.bytes <= maxFile) read(path, await hub.objects.get(key));
    }
  }
  if (paths.size) await treeLines(hub, p, [...paths], read);
  const complete = refs.every(ref => cited[pathOf(ref)] || objects.includes(ref) && known.has(fileDigest(ref)));
  for (const ref of objects) cited[ref] = fileDigest(ref);
  return { refs, objects, lines, review: { complete, cited, reviewed: snapshot(subject) } };
}

function snapshot(subject) {
  if (subject.kind === "tree") return subject.tree ? { tree: subject.tree } : {};
  if (subject.kind === "entry") return { [subject.place]: subject.digest };
  return subject.files;
}

function current(hub, v, before, subject) {
  const had = v.facts?.review, reviewed = snapshot(subject);
  if (!had || !v.saw?.length || !sameReview(before, subject, had, { ...had, reviewed })) return false;
  if (subject.kind === "tree") return true;
  return reviewed && Object.values(reviewed).every(value => {
    const d = fileDigest(value);
    return d && hub.objects.info(d);
  });
}

export function reuseReviews(hub, p, conditions, policy) {
  if (!p.about || p.kind !== "real" || p.sheet.trigger || p.subject.kind === "world") return;
  const names = new Map(conditions.filter(c => !c.command).map(c => [c.name, c]));
  if (!names.size) return;
  const seen = new Set();
  for (const prior of hub.tables.proof.all("WHERE about=? AND zone=? AND person=? AND kind='real' AND id<? ORDER BY id DESC LIMIT 20",
    p.about, p.zone, p.person, p.id)) {
    if (prior.sheet.private !== p.sheet.private || prior.subject.kind !== p.subject.kind || prior.subject.origin !== p.subject.origin) continue;
    for (const v of hub.tables.verdict.all("WHERE proof=? AND how IN ('agent','person') AND took IS NULL ORDER BY id DESC", prior.id)) {
      const c = names.get(v.name), key = JSON.stringify([v.by, v.name]);
      if (!c || v.digest !== c.digest || seen.has(key) || v.own || v.why === "thin" || !eligible(v, policy)) continue;
      seen.add(key);
      if (!reusable(v, c, hub.now()) || !current(hub, v, prior.subject, p.subject)) continue;
      const { at, by, how, class: group, family, text, saw, facts, result, value, until } = v;
      hub.modules.check.record(hub, p, c, { at, by, how, class: group, family, text, saw, facts, result, value, until, took: v.id });
    }
  }
}

export function holdEvidence(hub, v, id) {
  for (const ref of v.saw ?? []) {
    const d = fileDigest(ref);
    if (d && ref.startsWith("sha256:") && hub.objects.info(d)?.bytes) hub.objects.pin(d, "verdict/" + id);
  }
}
