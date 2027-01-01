import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CODE } from "../core/paths.mjs";

export const VALID_LAYERS = Object.freeze(["kernel", "boards", "execution", "operations"]);
export const VALID_STATUSES = Object.freeze(["0.1.0-rc.1", "0.1.0-rc.2", "0.1.0-rc.3", "0.1.0", "experimental", "deprecated"]);
export const VALID_SURFACES = Object.freeze(["CLI", "HTTP", "MCP", "Web", "Host", "Internal"]);
const PROTOCOL_HTTP = new Set([
  "GET /api/table?schema=1", "POST /do/NAME", "POST /do", "GET /api/stream",
  "GET /file/REF", "HEAD /file/REF", "HEAD /object/DIGEST", "PUT /object/DIGEST",
  "PATCH /object/DIGEST", "POST /enter"
]);
const BANNED_PROSE = [
  /\b(?:seamless|robust|delve into|crucial role|testament to|game-changer)\b/i,
  /(?:丝滑|极致|赋能|抓手|闭环|范式|至关重要|意义深远|值得注意的是|未来可期|死死锁住|掰开揉碎)/,
  /!/
];
const PRIVATE_HOME = new RegExp("/" + "(?:Users|home)/[a-zA-Z0-9._-]+/");
const AGENT_CACHE = new RegExp("\\.cache/" + "agents/");
const PERSONAL_MAIL = /[a-zA-Z0-9._%+-]+@(?:gmail|icloud|qq|163)\.com/i;
const PRIVATE_HOST = /(?<![/\w.-])[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.(?:local|internal)\b/i;
const BT = String.fromCharCode(96);
const NL = "\n";
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/gm, "$1");
const CREATE_TABLE = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?([a-zA-Z_][a-zA-Z0-9_]*)["`\]]?/gi;
const slug = title => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const anchorsOf = text => {
  const fence = new RegExp(BT + "{3}[\\s\\S]*?" + BT + "{3}", "g");
  return new Set([...text.replace(fence, "").matchAll(/^#+ (.+)$/gm)].map(([, t]) => slug(t)));
};
const sqlTables = text => [...String(text ?? "").matchAll(CREATE_TABLE)]
  .map(m => m[1])
  .filter(n => n && !n.startsWith("sqlite_") && n !== "_schema_columns");
const cell = value => String(value ?? "").replaceAll("|", "\\|").replaceAll(NL, " ").trim();
const code = value => BT + value + BT;
const cmdToCli = name => name.replaceAll(".", " ");
const cmdAnchor = name => slug(cmdToCli(name));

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

export function scanCoreTables(root = CODE, modules = []) {
  const coreTables = new Set();
  for (const file of walkMjs(join(root, "core"))) {
    for (const tbl of sqlTables(stripComments(readFileSync(file, "utf8")))) coreTables.add(tbl);
  }
  const moduleOwned = new Set();
  for (const m of modules) {
    const top = join(root, "modules", m.name + ".mjs");
    const files = [...(existsSync(top) ? [top] : []), ...walkMjs(join(root, "modules", m.name))];
    for (const tbl of [...Object.keys(m.tables ?? {}), ...sqlTables(m.sql)]) moduleOwned.add(tbl);
    for (const f of files) {
      for (const tbl of sqlTables(stripComments(readFileSync(f, "utf8")))) {
        if (!coreTables.has(tbl)) moduleOwned.add(tbl);
      }
    }
  }
  return [...coreTables].filter(t => !moduleOwned.has(t)).sort();
}

export function scanModulesMdRows(root = CODE) {
  const file = join(root, "docs", "modules.md");
  if (!existsSync(file)) return new Map();
  const text = readFileSync(file, "utf8");
  const rows = new Map();
  const re = new RegExp("^" + BT + "([a-z0-9_]+)" + BT + " \\| (\\d+) \\| (\\d+) \\| (\\d+) \\| (\\d+) \\| (\\d+) \\| (\\d+) \\| (\\d+)$", "gm");
  for (const m of text.matchAll(re)) {
    rows.set(m[1], { tables: +m[2], verbs: +m[3], reads: +m[4], events: +m[5], needs: +m[6], otherTables: +m[7], otherModules: +m[8] });
  }
  return rows;
}

export function scanModulesMd(root = CODE) {
  const file = join(root, "docs", "modules.md");
  if (!existsSync(file)) return [];
  const re = new RegExp("^## " + BT + "([^" + BT + "]+)" + BT + "$", "gm");
  return [...readFileSync(file, "utf8").matchAll(re)].map(m => m[1]);
}

export function scanCommandsMd(root = CODE) {
  const file = join(root, "docs", "commands.md");
  if (!existsSync(file)) return [];
  const re = new RegExp("^## " + BT + "([^" + BT + "]+)" + BT + "$", "gm");
  return [...readFileSync(file, "utf8").matchAll(re)].map(m => m[1].replaceAll(" ", "."));
}

export function scanHttpMd(root = CODE) {
  const file = join(root, "docs", "http.md");
  if (!existsSync(file)) return new Set();
  const text = readFileSync(file, "utf8");
  const routes = new Set();
  const re = new RegExp(BT + "([^" + BT + "]+)" + BT, "g");
  for (const m of text.matchAll(/^## (.+)$/gm)) {
    for (const r of m[1].matchAll(re)) routes.add(r[1]);
  }
  return routes;
}

export function scanHttpMdSections(root = CODE) {
  const file = join(root, "docs", "http.md");
  if (!existsSync(file)) return 0;
  return (readFileSync(file, "utf8").match(/^## /gm) ?? []).length;
}

export function scanAcpHarnesses(root = CODE) {
  const file = join(root, "harness", "acp.json");
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8")).map(d => ({ id: d.id, name: d.name, program: d.program }));
}

export function loadDatabase(file = join(CODE, "docs", "reference", "features.json")) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function docLink(doc, lang, root = CODE) {
  const [rel, anchor] = doc.path.split("#");
  const isZh = lang === "zh";
  const zhRel = rel.endsWith(".md") && !rel.endsWith(".zh-CN.md") ? rel.replace(/\.md$/, ".zh-CN.md") : rel;
  const usesZh = isZh && existsSync(join(root, zhRel));
  const targetRel = usesZh ? zhRel : rel;
  const relHref = relative("docs/reference", targetRel).replaceAll("\\", "/");
  const href = relHref + (anchor ? "#" + anchor : "");
  const label = isZh ? (doc.label.zh + (usesZh ? "" : "（英文）")) : doc.label.en;
  return "[" + label + "](" + href + ")";
}

function checkTextSafety(where, text, errors) {
  if (typeof text !== "string" || !text.trim()) {
    errors.push(where + ": empty text");
    return;
  }
  if (PRIVATE_HOME.test(text)) errors.push(where + ": contains user home path");
  if (AGENT_CACHE.test(text)) errors.push(where + ": contains agent cache path");
  if (PERSONAL_MAIL.test(text)) errors.push(where + ": contains personal email");
  if (PRIVATE_HOST.test(text)) errors.push(where + ": contains private host");
  for (const re of BANNED_PROSE) {
    if (re.test(text)) errors.push(where + ": contains banned prose or exclamation (" + re + ")");
  }
}

function checkDocRef(where, doc, root, errors) {
  if (!doc?.path || typeof doc.path !== "string") {
    errors.push(where + ": doc missing path");
    return;
  }
  if (!doc?.label?.en?.trim() || !doc?.label?.zh?.trim()) {
    errors.push(where + ": doc " + doc.path + " missing bilingual label");
  }
  const [rel, anchor] = doc.path.split("#");
  const abs = resolve(root, rel);
  if (!existsSync(abs)) {
    errors.push(where + ": broken doc path " + rel);
    return;
  }
  if (anchor && !anchorsOf(readFileSync(abs, "utf8")).has(decodeURIComponent(anchor))) {
    errors.push(where + ": missing anchor #" + anchor + " in " + rel);
  }
  const englishOnly = rel.startsWith("guide/") || ["docs/commands.md", "docs/http.md", "docs/errors.md", "docs/modules.md"].includes(rel);
  if (rel.endsWith(".md") && !rel.endsWith(".zh-CN.md") && !englishOnly) {
    const zhAbs = resolve(root, rel.replace(/\.md$/, ".zh-CN.md"));
    if (!existsSync(zhAbs)) errors.push(where + ": missing Chinese sibling for " + rel);
  }
}

export function validateDatabase(db, { root = CODE, modules = [], table } = {}) {
  const errors = [];
  if (!db || typeof db !== "object") return ["database must be a JSON object"];
  if (db.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (db.packageVersion !== pkg.version) errors.push("packageVersion " + db.packageVersion + " != package.json " + pkg.version);
  const proto = typeof table.protocol === "string" ? table.protocol : table.protocol.major + "." + table.protocol.max;
  if (db.protocol !== proto) errors.push("protocol " + db.protocol + " != declared protocol " + proto);
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/.test(String(db.releaseTarget ?? ""))) {
    errors.push("invalid releaseTarget: " + db.releaseTarget);
  }

  const layerIds = (db.layers ?? []).map(l => l.id);
  if (JSON.stringify(layerIds) !== JSON.stringify(VALID_LAYERS)) {
    errors.push("layers must be exactly " + VALID_LAYERS.join(", ") + "; got " + layerIds.join(", "));
  }
  const categoriesByLayer = new Map();
  for (const layer of db.layers ?? []) {
    checkTextSafety("layer." + layer.id + ".title.en", layer.title?.en, errors);
    checkTextSafety("layer." + layer.id + ".title.zh", layer.title?.zh, errors);
    checkTextSafety("layer." + layer.id + ".summary.en", layer.summary?.en, errors);
    checkTextSafety("layer." + layer.id + ".summary.zh", layer.summary?.zh, errors);
    const cats = new Map();
    if (!Array.isArray(layer.categories) || !layer.categories.length) {
      errors.push("layer." + layer.id + ": missing categories");
    } else {
      for (const cat of layer.categories) {
        if (!cat.id || cats.has(cat.id)) errors.push("layer." + layer.id + ": duplicate or empty category " + cat.id);
        checkTextSafety("category." + cat.id + ".en", cat.en, errors);
        checkTextSafety("category." + cat.id + ".zh", cat.zh, errors);
        cats.set(cat.id, cat);
      }
    }
    categoriesByLayer.set(layer.id, cats);
  }

  const liveModules = new Set(modules.map(m => m.name));
  const mdModules = new Set(scanModulesMd(root));
  const liveCommands = new Set(table.functions.map(f => f.name));
  const mdCommands = new Set(scanCommandsMd(root));
  const httpRoutes = scanHttpMd(root);
  const liveCoreTables = new Set(scanCoreTables(root, modules));

  const seenIds = new Set();
  const coveredModules = new Set();
  const coveredTables = new Set();
  const commandOwner = new Map();

  for (const f of db.features ?? []) {
    const where = "feature." + (f?.id ?? "?");
    if (!/^[A-Z]{3}-\d{2}$/.test(String(f.id ?? ""))) errors.push(where + ": id must match AAA-NN");
    if (seenIds.has(f.id)) errors.push(where + ": duplicate feature id");
    seenIds.add(f.id);

    if (!categoriesByLayer.has(f.layer)) errors.push(where + ": unknown layer " + f.layer);
    else if (!categoriesByLayer.get(f.layer).has(f.category)) errors.push(where + ": unknown category " + f.category + " in " + f.layer);

    if (!VALID_STATUSES.includes(f.status)) errors.push(where + ": invalid status " + f.status);
    checkTextSafety(where + ".title.en", f.title?.en, errors);
    checkTextSafety(where + ".title.zh", f.title?.zh, errors);
    checkTextSafety(where + ".summary.en", f.summary?.en, errors);
    checkTextSafety(where + ".summary.zh", f.summary?.zh, errors);
    checkTextSafety(where + ".guarantees.en", f.guarantees?.en, errors);
    checkTextSafety(where + ".guarantees.zh", f.guarantees?.zh, errors);

    if (!Array.isArray(f.surface) || !f.surface.length) errors.push(where + ": surface must be non-empty");
    for (const s of f.surface ?? []) {
      if (!VALID_SURFACES.includes(s)) errors.push(where + ": unknown surface " + s);
    }

    for (const m of f.modules ?? []) {
      if (!liveModules.has(m)) errors.push(where + ": unknown module " + m);
      if (!mdModules.has(m)) errors.push(where + ": module " + m + " absent from docs/modules.md");
      coveredModules.add(m);
    }
    for (const tbl of f.coreTables ?? []) {
      if (!liveCoreTables.has(tbl)) errors.push(where + ": unknown core table " + tbl);
      coveredTables.add(tbl);
    }
    for (const cmd of f.commands ?? []) {
      if (!liveCommands.has(cmd)) errors.push(where + ": unknown command " + cmd);
      if (!mdCommands.has(cmd)) errors.push(where + ": command " + cmd + " absent from docs/commands.md");
      if (commandOwner.has(cmd)) errors.push(where + ": command " + cmd + " assigned to both " + commandOwner.get(cmd) + " and " + f.id);
      commandOwner.set(cmd, f.id);
    }
    for (const route of f.http ?? []) {
      if (!PROTOCOL_HTTP.has(route) && !httpRoutes.has(route)) errors.push(where + ": unknown HTTP route " + route);
    }
    if (!Array.isArray(f.primary) || !f.primary.length) errors.push(where + ": primary CLI/API surface must be non-empty");
    for (const p of f.primary ?? []) {
      if (p.startsWith("swarm ")) {
        const parts = p.slice(6).trim().split(/\s+/);
        const dot2 = parts.length >= 2 ? parts[0] + "." + parts[1] : null;
        if (!liveCommands.has(parts[0]) && !(dot2 && liveCommands.has(dot2))) {
          errors.push(where + ": primary CLI " + p + " does not match a live command");
        }
      } else if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD) \//.test(p)) {
        if (!PROTOCOL_HTTP.has(p) && !httpRoutes.has(p)) errors.push(where + ": primary HTTP " + p + " not in docs/http.md");
      }
    }
    if (!Array.isArray(f.docs) || !f.docs.length) errors.push(where + ": docs must be non-empty");
    for (const doc of f.docs ?? []) checkDocRef(where, doc, root, errors);
  }

  for (const m of liveModules) if (!coveredModules.has(m)) errors.push("uncovered module: " + m);
  for (const m of mdModules) if (!coveredModules.has(m)) errors.push("uncovered docs/modules.md entry: " + m);
  for (const tbl of liveCoreTables) if (!coveredTables.has(tbl)) errors.push("uncovered core table: " + tbl);
  for (const cmd of liveCommands) if (!commandOwner.has(cmd)) errors.push("uncovered command: " + cmd);
  for (const cmd of mdCommands) if (!commandOwner.has(cmd)) errors.push("uncovered docs/commands.md entry: " + cmd);

  const acpLive = new Set(scanAcpHarnesses(root).map(h => h.id));
  const seenHarnesses = new Set();
  for (const h of db.harnesses ?? []) {
    if (!h.id || seenHarnesses.has(h.id)) errors.push("harness: duplicate or empty id " + h.id);
    seenHarnesses.add(h.id);
    if (h.kind === "acp" && !acpLive.has(h.id)) errors.push("harness: ACP id " + h.id + " absent from harness/acp.json");
    checkTextSafety("harness." + h.id + ".role.en", h.role?.en, errors);
    checkTextSafety("harness." + h.id + ".role.zh", h.role?.zh, errors);
  }
  for (const id of acpLive) if (!seenHarnesses.has(id)) errors.push("uncovered ACP harness: " + id);

  return errors;
}

export function summarizeCoverage(db, { root = CODE, modules = [], table } = {}) {
  const features = db.features ?? [];
  const coreTables = scanCoreTables(root, modules);
  const byLayer = Object.fromEntries(VALID_LAYERS.map(id => [id, features.filter(f => f.layer === id).length]));
  const categories = db.layers.reduce((n, l) => n + l.categories.length, 0);
  const coveredModules = new Set(features.flatMap(f => f.modules ?? []));
  const coveredTables = new Set(features.flatMap(f => f.coreTables ?? []));
  const coveredCommands = new Set(features.flatMap(f => f.commands ?? []));
  return {
    features: features.length,
    categories,
    byLayer,
    modules: { covered: coveredModules.size, total: modules.length },
    coreTables: { covered: coveredTables.size, total: coreTables.length },
    commands: { covered: coveredCommands.size, total: table.functions.length },
    verbs: table.functions.filter(f => f.kind === "verb").length,
    reads: table.functions.filter(f => f.kind === "read").length,
    httpRoutes: scanHttpMd(root).size,
    httpSections: scanHttpMdSections(root),
    errors: Object.keys(table.errors).length,
    harnesses: {
      builtIn: (db.harnesses ?? []).filter(h => h.kind === "built-in").length,
      native: (db.harnesses ?? []).filter(h => h.kind === "built-in" && h.id !== "play").length,
      play: (db.harnesses ?? []).filter(h => h.kind === "built-in" && h.id === "play").length,
      acp: (db.harnesses ?? []).filter(h => h.kind === "acp").length,
      coding: (db.harnesses ?? []).filter(h => h.kind === "acp" || (h.kind === "built-in" && h.id !== "play")).length
    }
  };
}

function renderOne(db, lang, { root = CODE, modules = [], table } = {}) {
  const zh = lang === "zh";
  const stats = summarizeCoverage(db, { root, modules, table });
  const generated = "<!-- Generated from docs/reference/features.json by node tools/features.mjs. Do not edit by hand. -->";
  const lines = [];
  const layerHeading = l => zh ? l.title.zh : l.title.en;
  const layerAnchor = l => slug(layerHeading(l));

  lines.push(zh ? "# 功能矩阵数据库" : "# Feature Table Database");
  lines.push(generated);
  lines.push(zh
    ? "[English](features.md) | 简体中文 | [文档索引](../README.zh-CN.md) | [Orbit Swarm](../../README.zh-CN.md)"
    : "English | [简体中文](features.zh-CN.md) | [Documentation](../README.md) | [Orbit Swarm](../../README.md)");
  lines.push(zh
    ? "本页由单一数据源 " + code("docs/reference/features.json") + " 自动生成，并通过 " + code("node tools/features.mjs --check") + " 与实时模块注册表、命令表、核心数据表及文档链接交叉校验。当前包版本 " + code(db.packageVersion) + "（协议 " + code(db.protocol) + "），功能状态跟踪目标版本 " + code(db.releaseTarget) + "。"
    : "Generated from the single source of truth " + code("docs/reference/features.json") + " and verified by " + code("node tools/features.mjs --check") + " against the live module registry, command table, core SQLite tables, and documentation links. Package version " + code(db.packageVersion) + " (protocol " + code(db.protocol) + "), tracked at release status " + code(db.releaseTarget) + ".");

  lines.push(zh ? "## 覆盖概览" : "## Coverage Snapshot");
  lines.push((zh
    ? [
      "| 指标 | 数量 | 对照来源 |",
      "| --- | --- | --- |",
      "| 功能条目 | " + stats.features + "（" + stats.categories + " 个分类，4 层） | " + code("docs/reference/features.json") + " |",
      "| 注册模块 | " + stats.modules.covered + " / " + stats.modules.total + " | [modules.md（英文）](../modules.md) |",
      "| 核心 SQLite 表 | " + stats.coreTables.covered + " / " + stats.coreTables.total + " | " + code("core/*.mjs") + " |",
      "| 命令函数 | " + stats.commands.covered + " / " + stats.commands.total + "（" + stats.verbs + " 写 / " + stats.reads + " 读） | [commands.md（英文）](../commands.md) |",
      "| HTTP 路由 | " + stats.httpRoutes + "（" + stats.httpSections + " 个端点节） | [http.md（英文）](../http.md) |",
      "| 错误码 | " + stats.errors + " | [errors.md（英文）](../errors.md) |",
      "| Agent Harness | " + stats.harnesses.coding + " 编程（" + stats.harnesses.native + " 原生 + " + stats.harnesses.acp + " ACP）+ " + stats.harnesses.play + " 内置 play | " + code("harness/index.mjs") + " / " + code("harness/acp.json") + " |"
    ]
    : [
      "| Metric | Count | Verified Against |",
      "| --- | --- | --- |",
      "| Cataloged features | " + stats.features + " (" + stats.categories + " categories, 4 layers) | " + code("docs/reference/features.json") + " |",
      "| Registered modules | " + stats.modules.covered + " / " + stats.modules.total + " | [modules.md](../modules.md) |",
      "| Core SQLite tables | " + stats.coreTables.covered + " / " + stats.coreTables.total + " | " + code("core/*.mjs") + " |",
      "| Command functions | " + stats.commands.covered + " / " + stats.commands.total + " (" + stats.verbs + " verbs / " + stats.reads + " reads) | [commands.md](../commands.md) |",
      "| HTTP routes | " + stats.httpRoutes + " (" + stats.httpSections + " endpoint sections) | [http.md](../http.md) |",
      "| Error codes | " + stats.errors + " | [errors.md](../errors.md) |",
      "| Agent harnesses | " + stats.harnesses.coding + " coding (" + stats.harnesses.native + " native + " + stats.harnesses.acp + " ACP) + " + stats.harnesses.play + " built-in play | " + code("harness/index.mjs") + " / " + code("harness/acp.json") + " |"
    ]).join(NL));

  lines.push(zh ? "## 分层目录" : "## Layers");
  lines.push((zh
    ? [
      "| 层级 | 职责 | 分类数 | 功能数 |",
      "| --- | --- | --- | --- |",
      ...db.layers.map(l => "| [" + cell(l.title.zh) + "](#" + layerAnchor(l) + ") | " + cell(l.summary.zh) + " | " + l.categories.length + " | " + stats.byLayer[l.id] + " |")
    ]
    : [
      "| Layer | Scope | Categories | Features |",
      "| --- | --- | --- | --- |",
      ...db.layers.map(l => "| [" + cell(l.title.en) + "](#" + layerAnchor(l) + ") | " + cell(l.summary.en) + " | " + l.categories.length + " | " + stats.byLayer[l.id] + " |")
    ]).join(NL));

  for (const layer of db.layers) {
    lines.push("## " + layerHeading(layer));
    lines.push(zh ? layer.summary.zh : layer.summary.en);
    const catLabels = new Map(layer.categories.map(c => [c.id, zh ? c.zh : c.en]));
    const rows = db.features.filter(f => f.layer === layer.id);
    const header = zh
      ? "| 编号 | 分类 | 功能 | 核心能力 | 主要 CLI / API | 关键保证 | 状态 | 文档 |"
      : "| ID | Category | Feature | Capability | Primary CLI / API | Key Guarantees | Status | Docs |";
    const sep = "| --- | --- | --- | --- | --- | --- | --- | --- |";
    const body = rows.map(f => {
      const cliCount = f.primary.filter(p => p.startsWith("swarm ")).length;
      const extra = f.commands.length > cliCount
        ? (zh ? "（共 " + f.commands.length + " 条命令）" : " (" + f.commands.length + " cmds)")
        : "";
      const api = f.primary.map(code).join("<br>") + extra;
      const docs = f.docs.map(d => docLink(d, lang, root)).join(", ");
      return "| " + [
        code(f.id),
        cell(catLabels.get(f.category)),
        cell(zh ? f.title.zh : f.title.en),
        cell(zh ? f.summary.zh : f.summary.en),
        api,
        cell(zh ? f.guarantees.zh : f.guarantees.en),
        code(f.status),
        docs
      ].join(" | ") + " |";
    });
    lines.push([header, sep, ...body].join(NL));
  }

  lines.push(zh ? "## Agent Harness 列表" : "## Agent Harnesses");
  lines.push((zh
    ? [
      "| Harness | 类型 | 程序 / 协议 | 定位 |",
      "| --- | --- | --- | --- |",
      ...db.harnesses.map(h => "| " + code(h.id) + " | " + (h.kind === "built-in" ? "内置" : "ACP") + " | " + code(h.program) + " | " + cell(h.role.zh) + " |")
    ]
    : [
      "| Harness | Kind | Program / Protocol | Role |",
      "| --- | --- | --- | --- |",
      ...db.harnesses.map(h => "| " + code(h.id) + " | " + h.kind + " | " + code(h.program) + " | " + cell(h.role.en) + " |")
    ]).join(NL));

  const modToFeatures = new Map();
  const modRows = scanModulesMdRows(root);
  for (const m of modules) modToFeatures.set(m.name, []);
  for (const f of db.features) {
    for (const m of f.modules ?? []) modToFeatures.get(m)?.push(f.id);
  }
  lines.push(zh ? "## 模块索引" : "## Module Index");
  lines.push(zh
    ? "顺序与 " + code("core/modules.mjs") + " 注册顺序一致；计数取自 [modules.md（英文）](../modules.md)，每行均关联至 " + code("features.json") + " 中对应的功能编号。"
    : "Listed in " + code("core/modules.mjs") + " registration order with counts matching [modules.md](../modules.md), mapping every installed module to its cataloged feature IDs.");
  lines.push([
    zh ? "| 模块 | 表 | 写 | 读 | 事件 | 功能编号 |" : "| Module | Tables | Verbs | Reads | Events | Feature IDs |",
    "| --- | --- | --- | --- | --- | --- |",
    ...modules.map(m => {
      const fids = [...new Set(modToFeatures.get(m.name) ?? [])].map(id => code(id)).join(", ");
      const row = modRows.get(m.name);
      const tablesCount = row ? row.tables : Object.keys(m.tables ?? {}).length;
      const verbsCount = row ? row.verbs : Object.keys(m.verbs ?? {}).length;
      const readsCount = row ? row.reads : Object.keys(m.reads ?? {}).length;
      const eventsCount = row ? row.events : Object.keys(m.events ?? {}).length;
      return "| [" + code(m.name) + "](../modules.md#" + m.name + ") | " + tablesCount + " | " + verbsCount + " | " + readsCount + " | " + eventsCount + " | " + fids + " |";
    })
  ].join(NL));

  lines.push(zh ? "## 核心数据表" : "## Core Tables");
  const tableOwners = db.features.filter(f => (f.coreTables ?? []).length > 0);
  lines.push([
    zh ? "| 功能编号 | 职责 | 数量 | 表名 |" : "| Feature ID | Scope | Count | Table Names |",
    "| --- | --- | --- | --- |",
    ...tableOwners.map(f => "| " + code(f.id) + " | " + cell(zh ? f.title.zh : f.title.en) + " | " + f.coreTables.length + " | " + f.coreTables.map(code).join(", ") + " |")
  ].join(NL));

  lines.push(zh ? "## 命令覆盖清单" : "## Command Coverage");
  lines.push(zh
    ? "以下清单按功能编号列出全部实时命令（共 " + stats.commands.covered + " 条），每条命令均校验存在且仅归属一个功能行；完整参数见 [commands.md（英文）](../commands.md)。"
    : "Every live command (" + stats.commands.covered + " total) maps to exactly one feature row; full flags and examples live in [commands.md](../commands.md).");
  const withCmds = db.features.filter(f => f.commands.length > 0);
  lines.push([
    zh ? "| 功能编号 | 命令数 | 命令 |" : "| Feature ID | Count | Commands |",
    "| --- | --- | --- |",
    ...withCmds.map(f => {
      const links = f.commands.map(c => "[" + code(cmdToCli(c)) + "](../commands.md#" + cmdAnchor(c) + ")").join(", ");
      return "| " + code(f.id) + " | " + f.commands.length + " | " + links + " |";
    })
  ].join(NL));

  return lines.join(NL + NL) + NL;
}

export function renderFeatures(db, options = {}) {
  return {
    "features.md": renderOne(db, "en", options),
    "features.zh-CN.md": renderOne(db, "zh", options)
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const [{ declared }, { MODULES }] = await Promise.all([
    import("../core/frame.mjs"),
    import("../core/modules.mjs")
  ]);
  const table = declared(MODULES);
  const db = loadDatabase();
  const errors = validateDatabase(db, { root: CODE, modules: MODULES, table });
  if (errors.length) {
    console.error("Feature database validation failed (" + errors.length + " error(s)):");
    for (const err of errors) console.error("  - " + err);
    process.exit(1);
  }
  const outDir = join(CODE, "docs", "reference");
  const pages = renderFeatures(db, { root: CODE, modules: MODULES, table });
  if (!check) mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(pages)) {
    const file = join(outDir, name);
    if (!check) {
      writeFileSync(file, content);
    } else if (!existsSync(file) || readFileSync(file, "utf8") !== content) {
      console.error(file + " is stale; run node tools/features.mjs");
      process.exit(1);
    }
  }
  const stats = summarizeCoverage(db, { root: CODE, modules: MODULES, table });
  console.log("features " + (check ? "ok" : "generated") + ": " + stats.features + " features, " + stats.modules.covered + "/" + stats.modules.total + " modules, " + stats.coreTables.covered + "/" + stats.coreTables.total + " core tables, " + stats.commands.covered + "/" + stats.commands.total + " commands");
}
