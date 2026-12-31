import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CODE } from "../core/paths.mjs";
import { help } from "../surface/help.mjs";

const code = value => {
  const fence = String.fromCharCode(96).repeat(1 + Math.max(0, ...[...value.matchAll(/\x60+/g)].map(m => m[0].length)));
  return fence + value + fence;
};
const block = lines => lines.trimEnd().split("\n").map(s => s.trimEnd() ? "    " + s.trimEnd() : "").join("\n");
export function reference(table) {
  const generated = "<!-- Generated from the installed command table for " + table.version + ". Run node tools/docs.mjs --installed to refresh. -->";
  const commands = ["# Commands", generated,
    "Run " + code("swarm help GROUP") + " for a list or " + code("swarm help COMMAND") + " for options and examples. Only commands available to your identity appear in live help.",
    "Angle brackets indicate required input, square brackets optional input, and three dots the remaining words. Use " + code("--json") + " for a machine-readable answer. A signed-in owner can do more than a program or an agent.",
    "Use " + code("--room") + " to budget text and " + code("--help") + " for help. Administrative " + code("--as PERSON") + " applies only to reads. " + code("--once KEY") + " retries a call without repeating its effect; never supply a secret in a key.",
    block(help(table))];
  const version = typeof table.protocol === "string" ? table.protocol : table.protocol.major + "." + table.protocol.max;
  const http = ["# HTTP", generated, "Protocol " + code(version) + ". Authenticate before each request. Use one stable key per write.",
    "GET /api/table?schema=1 returns the visible commands and schemas. Send the negotiated Swarm-Version header and application/json for calls.",
    "POST /do/NAME accepts an args object and a key for writes. Reuse the key only for the same operation. GET and HEAD do not mark messages read. POST /do submits a batch.",
    "GET /api/stream follows changes. Resume with Last-Event-ID from the last applied update. Treat restricted positions as opaque. On a reset, reload the authorized snapshot.",
    "Use GET or HEAD on /file/REF for a file, and HEAD, PUT or PATCH on /object/DIGEST to stage content."];
  const described = new Set(), routes = new Set();
  for (const fn of table.functions) {
    if (!fn.quiet && !described.has(fn.name)) {
      commands.push("## " + code(fn.name.replaceAll(".", " ")), block(help(table, [fn.name], { shared: false })));
      described.add(fn.name);
    }
    if (fn.offline) continue;
    const paths = [];
    if (!routes.has(fn.name)) paths.push("POST /do/" + fn.name);
    routes.add(fn.name);
    if (fn.kind === "read") paths.push("GET /api/" + fn.read);
    if (!paths.length) continue;
    http.push("## " + paths.map(code).join(" or "), block(fn.say + "\n" + (fn.usage ?? "")));
  }
  const errors = ["# Errors", "", generated, "", "Use the error code, not the wording, in scripts. HTTP 202 with held or kept is an accepted request, not a failure.", "", "Code | HTTP | Exit | Meaning\n--- | --- | --- | ---"];
  for (const [name, e] of Object.entries(table.errors)) {
    errors.push([code(name), e.status, e.exit, String(e.say ?? "").replaceAll("|", "\\|")].join(" | "));
  }
  return { "commands.md": commands.join("\n\n") + "\n", "http.md": http.join("\n\n") + "\n", "errors.md": errors.join("\n") + "\n" };
}

const stripComments = text => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/gm, "$1");
const CREATE_TABLE = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?([a-zA-Z_][a-zA-Z0-9_]*)["`\]]?/gi;

function walkMjs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walkMjs(full);
      return entry.name.endsWith(".mjs") ? [full] : [];
    });
}

function sqlTables(text) {
  const found = [];
  for (const match of String(text ?? "").matchAll(CREATE_TABLE)) {
    const name = match[1];
    if (name && !name.startsWith("sqlite_") && name !== "_schema_columns") found.push(name);
  }
  return found;
}

function scanHubRefs(sources, prop) {
  const found = new Set();
  const direct = new RegExp("\\bhub\\." + prop + "\\??\\.([A-Za-z_][A-Za-z0-9_]*)", "g");
  const destruct = new RegExp("(?:const|let|var)\\s*\\{([^{}]+)\\}\\s*=\\s*hub\\." + prop + "(?!\\.)\\b", "g");
  for (const src of sources) {
    for (const m of src.matchAll(direct)) found.add(m[1]);
    for (const m of src.matchAll(destruct)) {
      for (const part of m[1].split(",")) {
        const key = part.trim().split(/\s*[:=]\s*/)[0].trim();
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) found.add(key);
      }
    }
  }
  return [...found].sort();
}

const list = items => items.length ? items.map(code).join(", ") : "none";

export function moduleMap(modules, { root = CODE, version = "0.1.0" } = {}) {
  const generated = "<!-- Generated from the installed modules for " + version + ". Run node tools/docs.mjs --installed to refresh. -->";
  const coreTables = new Set();
  for (const file of walkMjs(join(root, "core"))) {
    for (const tbl of sqlTables(stripComments(readFileSync(file, "utf8")))) coreTables.add(tbl);
  }

  const ownerOf = new Map([...coreTables].map(t => [t, "core"]));
  const info = modules.map(m => {
    const top = join(root, "modules", m.name + ".mjs");
    const files = [...(existsSync(top) ? [top] : []), ...walkMjs(join(root, "modules", m.name))];
    const sources = files.map(f => stripComments(readFileSync(f, "utf8")));
    const declared = [...new Set([...Object.keys(m.tables ?? {}), ...sqlTables(m.sql)])];
    for (const t of declared) if (!ownerOf.has(t) || ownerOf.get(t) === "core") ownerOf.set(t, m.name);
    const verbs = Object.keys(m.verbs ?? {}).sort();
    const reads = Object.entries(m.reads ?? {})
      .map(([name, spec]) => spec?.command ? spec.command + " (" + name + ")" : name)
      .sort();
    const events = Object.keys(m.events ?? {}).sort();
    const listens = Object.keys(m.on ?? {}).sort();
    const needs = [...(m.needs ?? [])];
    return { name: m.name, files: files.map(f => relative(root, f).replaceAll("\\", "/")), sources, declared, tables: [], verbs, reads, events, listens, needs };
  });
  for (const m of info) {
    const extra = m.sources.flatMap(sqlTables).filter(t => !ownerOf.has(t));
    for (const t of extra) ownerOf.set(t, m.name);
    m.tables = [...new Set([...m.declared, ...extra])].sort();
  }

  const registered = new Set(info.map(m => m.name));
  const libraries = readdirSync(join(root, "modules"), { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith(".mjs") && !registered.has(e.name.slice(0, -4)))
    .map(e => "modules/" + e.name)
    .sort();

  const summary = [
    "Module | Tables | Verbs | Reads | Events | Needs | Other tables | Other modules",
    "--- | --- | --- | --- | --- | --- | --- | ---"
  ];
  const sections = [];
  for (const m of info) {
    const own = new Set(m.tables);
    const otherTables = scanHubRefs(m.sources, "tables").filter(t => !own.has(t));
    const otherModules = scanHubRefs(m.sources, "modules").filter(name => name !== m.name);
    summary.push([
      code(m.name), m.tables.length, m.verbs.length, m.reads.length, m.events.length,
      m.needs.length, otherTables.length, otherModules.length
    ].join(" | "));
    const tableRefs = otherTables.map(t => {
      const owner = ownerOf.get(t);
      return code(t) + (owner ? " (" + owner + ")" : "");
    });
    const lines = [
      "## " + code(m.name),
      "- **Files:** " + (m.files.length <= 4 ? list(m.files) : code(m.files[0]) + " and " + (m.files.length - 1) + " files under " + code("modules/" + m.name + "/")),
      "- **Needs:** " + list(m.needs),
      "- **Tables:** " + list(m.tables),
      "- **Verbs:** " + list(m.verbs),
      "- **Reads:** " + (m.reads.length ? m.reads.map(r => r.includes(" (") ? code(r.split(" (")[0]) + " (" + code(r.slice(r.indexOf("(") + 1, -1)) + ")" : code(r)).join(", ") : "none"),
      "- **Events:** " + list(m.events) + (m.listens.length ? "; listens to " + list(m.listens) : ""),
      "- **Uses of others:** tables: " + (tableRefs.length ? tableRefs.join(", ") : "none") + "; modules: " + list(otherModules)
    ];
    sections.push(lines.join("\n"));
  }

  const kernelOnly = [...coreTables].filter(t => ownerOf.get(t) === "core").sort();
  return [
    "# Modules",
    generated,
    "Registration order follows " + code("core/modules.mjs") + " (" + info.length + " modules). Each entry lists declared tables, operations (verbs and reads), events, declared " + code("needs") + ", and cross-module " + code("hub.tables") + " / " + code("hub.modules") + " references scanned from its files.",
    summary.join("\n"),
    ...sections,
    "## Core tables\n\n" + list(kernelOnly),
    "## Shared libraries\n\nHelper files under " + code("modules/") + " imported directly rather than registered in " + code("core/modules.mjs") + ": " + list(libraries) + "."
  ].join("\n\n") + "\n";
}

if (import.meta.main) {
  const args = process.argv.slice(2), check = args.includes("--check");
  const folder = args.find(word => !word.startsWith("--")) ?? "docs";
  let table, modules;
  if (check || args.includes("--installed")) {
    const [{ declared }, { MODULES }] = await Promise.all([import("../core/frame.mjs"), import("../core/modules.mjs")]);
    table = declared(MODULES);
    modules = MODULES;
  } else table = JSON.parse(readFileSync(0, "utf8"));
  if (!check) mkdirSync(folder, { recursive: true });
  const pages = { ...reference(table), ...(modules ? { "modules.md": moduleMap(modules, { version: table.version }) } : {}) };
  for (const [name, content] of Object.entries(pages)) {
    const file = join(folder, name);
    if (!check) writeFileSync(file, content);
    else if (readFileSync(file, "utf8") !== content) throw Error(file + " is stale; run node tools/docs.mjs --installed");
  }
}
