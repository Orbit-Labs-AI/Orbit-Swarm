import fs from "node:fs";
import { TEXT_LIMIT } from "./fields.mjs";
import path from "node:path";
import { short } from "../../core/text.mjs";
import { inline } from "../../core/object.mjs";
import { check, scan } from "../../core/guard.mjs";
import { machineOf } from "../../core/hub.mjs";
import { address, fold, screenAddress } from "./version.mjs";
import { atPlace, where } from "./read.mjs";
import { personOf } from "./room.mjs";
import { fail } from "../../core/answer.mjs";

const PICTURE = /\.(png|jpe?g|webp|gif|svg)$/i, TEXT = /\.(md|txt|log|json|jsonl|csv|html|mjs|js|ts|css|yml|yaml|sh|py)$/i;
const NAMES = [[/(^|\/)(brief|task)\.md$/, "brief"], [/(^|\/)report\.md$/, "report"], [/(^|\/)handover\.md$/, "handover"], [/(^|\/)verdict\b/, "verdict"], [/\.log$/, "run"], [PICTURE, "picture"], [/\.(json|jsonl|csv)$/, "data"]];
const MOST = 400_000;

export const kindOf = file => NAMES.find(([pattern]) => pattern.test(file))?.[1] ?? "doc";
export const titleOf = text => {
  if (/^\s*(\{|\[\s*["{[])/.test(text)) return undefined; // data has no title
  const line = text.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n").find(l => /[\p{L}\p{N}]/u.test(l));
  return line && short(line.replace(/^\s*(?:#{1,6}|>|[-*])\s+/, "").replace(/[*`_[\]]/g, ""), 160);
};
export function textOf(file, most = MOST, extension = file) {
  if (!file || !TEXT.test(extension ?? file)) return "";
  try {
    const { size } = fs.statSync(file), handle = fs.openSync(file, "r");
    try {
      const buffer = Buffer.alloc(Math.min(size, most));
      fs.readSync(handle, buffer, 0, buffer.length, 0);
      return buffer.toString("utf8");
    } finally { fs.closeSync(handle); }
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}


const safeName = name => name.normalize().replace(/[^\p{L}\p{N} _.\-]/gu, "-").replace(/^[ .]+/, "").trim().slice(0, 64) || "entry";
function generatedPlace(hub, row, file) {
  const title = safeName(file ? path.basename(file) : row.title ?? row.kind);
  const suffix = row.kind === "link" ? ".url" : file ? "" : ".md";
  const base = "/files/" + title;
  let place = base + suffix, count = 0;
  while (hub.store.value("SELECT id FROM artifact WHERE coalesce(zone,'')=? AND fold=? AND era IS ? AND gone IS NULL AND id!=?",
    row.zone ?? "", fold(place), row.era ?? null, row.id ?? 0)) {
    const tag = "-" + row.id + (count ? "-" + count : "") + suffix;
    place = "/files/" + title.slice(0, 80 - tag.length) + tag;
    count++;
  }
  return address(place, row.zone);
}

function publish(hub, row, digest, bytes, binary, data) {
  const { artifact } = hub.tables;
  const n = hub.store.value("SELECT coalesce(max(n),0)+1 FROM version WHERE entry=?", row.id);
  hub.store.run(`INSERT INTO version(entry,n,state,base,kind,v,extension,digest,bytes,data,"by",person,task,at,binary)
    VALUES (?,?,'head',?,?,1,?,?,?,?,?,?,?,?,?)`, row.id, n, row.version || null, row.kind, row.extension ?? null, digest,
    bytes, JSON.stringify(data), row.by, personOf(hub, row.by), row.task ?? null, row.at, +binary);
  artifact.set(row.id, { ...row, digest, bytes, version: n, data, v: 1 });
  hub.emit("context.changed", { ref: "artifact/" + row.id, zone: row.zone, by: row.by,
    data: { type: row.kind, title: row.title, path: where(row), task: row.task, version: n, before: row.version ?? 0, new: !row.version } });
}

export const capture = {
  died: "repeat", limit: 60000, most: 2,
  async run(hub, { id, data: { row, binary, size, modified, inode } }, signal) {
    const file = hub.store.value("SELECT path FROM capture_path WHERE entry=?", row.id);
    if (!file) throw new Error("the source document is no longer available");
    const checked = async () => {
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.ino !== inode || stat.mtimeMs !== modified || stat.size !== size) throw new Error("the source document changed");
    };
    await checked();
    const data = binary || size > TEXT_LIMIT;
    let source;
    if (data) source = fs.createReadStream(file, { signal });
    else {
      const text = await fs.promises.readFile(file, { encoding: "utf8", signal });
      const answer = await scan(hub, { text, from: { name: row.by, trust: "swarm" }, where: "file", zone: row.zone });
      if (answer.action === "hold" || answer.action === "refuse") throw new Error(answer.say);
      source = answer.text;
    }
    const digest = await hub.objects.put(source, { holder: "job/capture/" + id });
    await checked();
    return { digest, binary: data };
  },
  done(hub, { id, data: { row } }, result) {
    const entry = hub.tables.artifact.get(row.id);
    if (entry && !entry.gone && entry.version === row.version && entry.digest !== result.digest)
      publish(hub, row, result.digest, hub.objects.info(result.digest).bytes, result.binary, {});
    hub.objects.free("job/capture/" + id);
    return { entry: row.id };
  },
  failed(hub, { id }) { hub.objects.free("job/capture/" + id); }
};

export function keep(hub, { path: file, url, text, kind, title, name, task, session, zone, place }, by) {
  const { artifact, task: tasks, session: sessions } = hub.tables;
  if (!file && !url && text == null) throw new Error("name a file or an address");
  const info = file && fs.lstatSync(file, { throwIfNoEntry: false });
  if (file && !info?.isFile()) throw new Error("there is no local file");
  const actor = sessions.get(session ?? by), work = task && tasks.get(task);
  const vault = zone ?? work?.zone ?? actor?.zone ?? null;
  const dest = place && address(place, vault);
  if (dest && (!dest.place || dest.zone !== vault || dest.n || dest.part)) fail("usage", "choose a file address in the target zone");
  const known = dest ? atPlace(hub, dest) : text != null ? (task || name) && artifact.first("WHERE era IS NULL AND gone IS NULL AND zone IS ? AND task IS ? AND name IS ? AND kind=?", vault, task ?? null, name ?? null, kind)
    : file ? artifact.first("WHERE era IS NULL AND gone IS NULL AND zone IS ? AND id IN (SELECT entry FROM capture_path WHERE path=?)", vault, file)
    : artifact.first("WHERE era IS NULL AND gone IS NULL AND zone IS ? AND json_extract(data,'$.url')=?", vault, url);
  if (dest && known) fail("clash", "the destination is occupied");
  const at = hub.now();
  const row = { zone: vault, machine: hub.ledger?.id ?? (vault && hub.tables.zone.get(vault)?.home) ?? machineOf(hub, session ?? by), extension: file && path.extname(file),
    kind: kind ?? known?.kind ?? (url ? "link" : kindOf(file)), title: title ?? (titleOf(text ?? textOf(file, 20000)) || path.basename(file ?? url ?? name ?? kind)),
    task: task ?? known?.task, session: session ?? actor?.name ?? known?.session, name: name ?? known?.name, by: by ?? "hub", at, made: known?.made ?? at };
  const data = url ? { url } : {};
  return hub.tx(() => {
    row.id = known?.id ?? artifact.add({ ...row, version: 0 });
    const loc = dest ?? (known?.place ? known : kind === "lesson" && work
      ? { place: "/lessons/T" + work.number + ".md", fold: "/lessons/t" + work.number + ".md" }
      : generatedPlace(hub, row, file));
    if (!known) screenAddress(hub, loc, { name: row.by, trust: "swarm" });
    Object.assign(row, { place: loc.place, fold: loc.fold, version: known?.version ?? 0 });
    if (file) hub.store.run("INSERT OR REPLACE INTO capture_path VALUES(?,?)", row.id, file);
    const binary = !!file && !TEXT.test(file);
    if (info?.size > inline) {
      hub.order("context.capture", { key: [row.id, row.version, info.ino, info.mtimeMs].join("/"),
        side: String(row.id), ref: "artifact/" + row.id, data: { row, binary, size: info.size, modified: info.mtimeMs, inode: info.ino } });
    } else {
      let bytes = file ? fs.readFileSync(file) : Buffer.from(text ?? url);
      if (!binary && bytes.length) {
        const answer = check(hub, { text: bytes.toString(), from: { name: row.by, trust: "swarm" }, where: "file" });
        if (["hold", "refuse"].includes(answer.action)) throw new Error(answer.say);
        bytes = Buffer.from(answer.text);
      }
      const digest = hub.objects.now(bytes);
      if (digest !== known?.digest) publish(hub, row, digest, bytes.length, binary, data);
    }
    return artifact.get(row.id);
  });
}
