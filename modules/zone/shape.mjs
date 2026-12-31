import { access, allows } from "../../core/rights.mjs";
import { open, atPlace, resolve } from "../context/read.mjs";
import { write } from "../context/write.mjs";
import { address } from "../context/version.mjs";
import { below, fail, limits, openZone, zoneOf } from "../zone.mjs";

const fields = ["kind", "title", "zh", "goal", "joins", "most", "types", "room", "old", "keep"];
const properties = row => Object.fromEntries(fields.filter(k => row[k] != null).map(k => [k, row[k]]));
const schema = "swarm.shape.v1";
const missing = id => fail("missing", `there is no saved shape ${id}`, { next: ["swarm file list"] });

function snapshot(hub, id, caller) {
  const scope = access(hub, caller);
  if (!allows(scope, "see", id)) throw fail("missing", `there is no zone ${id}`);
  zoneOf(hub, id);
  const { sql, values } = below("id", id);
  const nodes = hub.tables.zone.all(`WHERE state='open' AND ${sql} ORDER BY id`, ...values)
    .filter(z => allows(scope, "see", z.id))
    .map(z => ({ rel: z.id.slice(id.length + 1), ...properties(z), auto: !!z.auto, isolated: !!z.isolated }));
  return { schema, root: id, nodes };
}

function destination(id, to) {
  const [zone, name] = to.includes(":") ? to.split(":") : [id, to];
  return zone + ":" + (name.startsWith("/") ? name : "/" + name);
}

export function exportShape(hub, id, { to, dry }, caller) {
  const shape = snapshot(hub, id, caller);
  if (!to || dry) return caller.commit(() => ({ dry, shape, say: `exported shape of ${id} (${shape.nodes.length} zones)`,
    next: to ? [`swarm zone shape ${id} --to ${to}`] : [] }));
  const path = destination(id, to), key = address(path), text = JSON.stringify(shape);
  function available() {
    const scope = access(hub, caller);
    if (!hub.tables.zone.get(key.zone) || !allows(scope, "see", key.zone)) throw missing(to);
    if (!allows(scope, "work", key.zone)) throw fail("right", `work right on ${key.zone} is required to save this shape`);
    if (atPlace(hub, key)) throw fail("clash", "the destination is occupied");
  }
  available();
  return write(hub, { path, type: "data", title: "Zone shape: " + id, text }, { ...caller,
    commit: save => caller.commit(() => {
      available();
      if (JSON.stringify(snapshot(hub, id, caller)) !== text) throw fail("clash", "The zone tree changed. Export it again.");
      const row = save();
      if (row.state !== "head") throw fail("content", "Review the zone titles and goals before exporting this shape.");
      const entry = "A" + row.id;
      return { dry: false, shape, entry, to, say: `saved shape of ${id} (${shape.nodes.length} zones) to ${to} (${entry})`,
        next: [`swarm zone shape ${id} --to ${to} --apply --under <zone> --dry`] };
    })
  });
}

export async function readShape(hub, { id, to }, caller) {
  const source = to ?? id, ref = /^A\d+/.test(source) ? source : destination(id, source);
  const file = resolve(hub, caller, address(ref));
  if (!file) throw missing(source);
  if (caller.dry && hub.objects.missing([file.digest]).length)
    throw fail("away", "Open the saved shape on this machine before previewing it.");
  const entry = await open(hub, ref, caller);
  if (entry.type !== "data" || typeof entry.text !== "string") throw missing(source);
  let shape;
  try { shape = JSON.parse(entry.text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw fail("usage", "Choose a saved zone shape in JSON format.");
  }
  if (shape?.schema !== schema || !Array.isArray(shape.nodes) || !shape.nodes.length || typeof shape.root !== "string" ||
      shape.nodes.some(node => typeof node?.rel !== "string"))
    throw fail("usage", "shape must follow schema swarm.shape.v1 with at least one node");
  return { source, entry, shape };
}

export function applyShape(hub, { source, entry, shape }, { under, dry = false }, caller) {
  const scope = access(hub, caller), row = hub.tables.artifact.get(entry.id);
  if (!row || row.gone || row.held || row.digest !== entry.digest || !allows(scope, "see", row.zone)) throw missing(source);
  const root = under ? under + "." + shape.root.split(".").at(-1) : shape.root;
  const above = under ?? (root.includes(".") ? root.slice(0, root.lastIndexOf(".")) : "*");
  const admin = scope.human && allows(scope, "admin", above);
  if ((shape.nodes.some(node => node.isolated) || under && limits(hub, under).isolated) && !admin)
    throw fail(scope.human ? "right" : "person", "only a human administrator can open isolated zones");
  const need = above === "*" || shape.nodes.some(n => n.kind === "vault") ? "lead" : "work";
  if (!allows(scope, need, above)) throw fail("right", `${need} right on ${above} is required to open ${root}`);
  const ordered = shape.nodes.sort((a, b) => a.rel.localeCompare(b.rel));
  if (ordered[0].rel !== "") throw fail("usage", "the shape needs a root");
  // Preview runs the same admissions, including earlier siblings, in a rolled-back frame transaction.
  const plan = ordered.map(node => {
    const id = node.rel ? root + "." + node.rel : root;
    if (hub.tables.zone.get(id)) throw fail("clash", "This name is unavailable; choose another.");
    if (node.most != null && (!Number.isSafeInteger(node.most) || node.most < 1)) throw fail("usage", `invalid --most on ${id}`);
    const fields = { ...properties(node), auto: node.kind !== "vault" && node.auto !== false, isolated: !!node.isolated };
    if (hub.live.helm) {
      if (!under) throw fail("usage", "Choose an existing parent zone with --under on a linked board.");
      fields.home = hub.ledger.id;
      fields.epoch = hub.live.helm.fence(under);
    }
    const { parent, kind, isolated, most } = openZone(hub, id, fields, caller.name, { uniform: !admin });
    return { id, parent, kind, isolated: !!isolated, most };
  });
  const created = plan.map(p => p.id);
  return { dry, ok: true, ...(dry ? { plan } : { created }),
    say: `${dry ? "dry run passed: would create" : "created"} ${created.length} zones: ${created.join(", ")}`,
    next: [dry ? `swarm zone shape ${shape.root} --to ${source} --apply${under ? " --under " + under : ""}` : `swarm zone list ${root}`] };
}
