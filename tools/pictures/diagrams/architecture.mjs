import { readFileSync } from "node:fs";
import { MODULES } from "../../../core/modules.mjs";
import acp from "../../../harness/acp.json" with { type: "json" };
import { agent, box, dot, line, lock, path, sign, text, way, wide } from "../pen.mjs";
import { mix } from "../style.mjs";

/**
 * Every installed module in core/modules.mjs maps cleanly to one architectural subsystem
 * shown in this diagram. Adding or removing a module triggers a drift error.
 */
export const ARCHITECTURE_DOMAINS = Object.freeze({
  accessGate: ["surface", "board", "guard", "member"],
  messageBoard: ["message", "human", "translate"],
  taskBoard: ["task", "session", "history", "learn"],
  artifactLibrary: ["context", "search", "type", "extension"],
  dispatchBudgets: ["dispatch", "allowance", "price", "usage", "resource", "share", "machine"],
  zonesIsolation: ["zone", "post"],
  checksRepo: ["check", "run", "env", "repo"],
  watchTelemetry: ["watch", "trouble", "stats", "alert", "telemetry"],
  storageReplication: ["log", "peer", "lead", "node"],
});

const moduleNames = MODULES.map((one) => one.name);
const mappedModules = Object.values(ARCHITECTURE_DOMAINS).flat();
const acpNames = acp.filter((one) => one.id !== "gemini").map((one) => one.name);

function verifyCoverage() {
  const seen = new Set();
  for (const name of mappedModules) {
    if (seen.has(name)) throw Error("Architecture maps module twice: " + name);
    seen.add(name);
  }
  const missing = moduleNames.filter((name) => !seen.has(name));
  const extra = mappedModules.filter((name) => !moduleNames.includes(name));
  if (missing.length) throw Error("Architecture does not map modules: " + missing.join(", "));
  if (extra.length) throw Error("Architecture maps unknown modules: " + extra.join(", "));
  const expectedAcp = ["Antigravity", "OpenCode", "DeepSeek Harness", "goose", "Qwen Code", "Kimi", "GitHub Copilot CLI"];
  if (!expectedAcp.every((name) => acpNames.includes(name))) {
    throw Error("ACP harness list drifted from harness/acp.json: " + acpNames.join(", "));
  }
}
verifyCoverage();

// Unchanged Orbit O mark read directly from web/mark.svg (champagne gold on transparent ground)
const rawMark = readFileSync(new URL("../../../web/mark.svg", import.meta.url), "utf8");
const markDefs = (rawMark.match(/<defs>([\s\S]*?)<\/defs>/)?.[1] ?? "").replace(/id="o"/g, 'id="orbit-o"');
const markPath = (rawMark.match(/<path[\s\S]*?\/>/)?.[0] ?? "").replace(/url\(#o\)/g, "url(#orbit-o)");
const orbitMark = (x, y, size = 28) => {
  const scale = +(size / 448).toFixed(5);
  return `<defs>${markDefs}</defs><g transform="translate(${x} ${y}) scale(${scale}) translate(-31.4 -30.2)">${markPath}</g>`;
};

const r1 = (n) => Math.round(n * 10) / 10;

/** Minimal 20x20 stroke icons matching web/icons.js (1.65px stroke, round caps/joins). */
const ICONS = {
  terminal: ["M4.5 6.5l3.5 3.5-3.5 3.5", "M10.5 13.5h5"],
  browser: ["M3 4.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 14V6A1.5 1.5 0 0 1 3 4.5Z", "M1.5 8h17"],
  http: ["M4.5 7.5h11m-2.75-2.75L15.5 7.5l-2.75 2.75", "M15.5 12.5h-11m2.75-2.75L4.5 12.5l2.75 2.75"],
  mcp: ["M7.5 4.5v4M12.5 4.5v4M5.5 8.5h9v2.25a4.5 4.5 0 0 1-9 0V8.5ZM10 15.25v2.25"],
  bot: ["M6.5 6.5L3 10l3.5 3.5M13.5 6.5L17 10l-3.5 3.5M11.25 4.75l-2.5 10.5"],
  git: ["M6.5 5.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5ZM13.5 5.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5ZM6.5 12.5a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5Z", "M6.5 8.75v3.75", "M13.5 8.75c0 2.75-7 1.25-7 3.75"],
  cloud: ["M6.25 14.75h8a2.75 2.75 0 0 0 .32-5.48A4.25 4.25 0 0 0 6.2 8.1a3 3 0 0 0 .05 6.65Z"],
  layers: ["M10 3.5 17 7l-7 3.5L3 7l7-3.5Z", "M3 10.25 10 13.75l7-3.5", "M3 13.5 10 17l7-3.5"],
  messages: ["M4.5 4.5h11a1.75 1.75 0 0 1 1.75 1.75v5.5a1.75 1.75 0 0 1-1.75 1.75H9.5l-3 2.5v-2.5H4.5a1.75 1.75 0 0 1-1.75-1.75v-5.5A1.75 1.75 0 0 1 4.5 4.5Z", "M6.5 8h7M6.5 10.5h4.5"],
  pulse: ["M2.5 10.5h3l2-5.5 3.5 10 2-4.5h4.5"],
  shield: ["M10 3.25l5.75 2.4v4.3c0 3.4-2.3 5.55-5.75 6.8-3.45-1.25-5.75-3.4-5.75-6.8v-4.3L10 3.25Z", "m7.5 10 1.7 1.7 3.3-3.4"],
  sync: ["M15.5 8.5A5.75 5.75 0 0 0 5.2 7.2M4.5 11.5a5.75 5.75 0 0 0 10.3 1.3", "M4.5 4.5v3h3M15.5 15.5v-3h-3"],
};

const icon = (name, x, y, look = "ink", size = 18) =>
  `<g transform="translate(${r1(x)} ${r1(y)}) scale(${(size / 20).toFixed(3)})">` +
  ICONS[name].map((d) => `<path class="ico ${look}" d="${d}"/>`).join("") +
  "</g>";

/** Stepped tonal band with optional top/bottom outer rounding (Design Book frame.svg grammar, zero border). */
function band(x, y, w, h, cls, top = false, bottom = false, rad = 14) {
  const tr = top ? rad : 0;
  const br = bottom ? rad : 0;
  const d =
    `M${r1(x)} ${r1(y + tr)}` +
    (tr ? `Q${r1(x)} ${r1(y)} ${r1(x + tr)} ${r1(y)}H${r1(x + w - tr)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + tr)}` : `H${r1(x + w)}`) +
    `V${r1(y + h - br)}` +
    (br ? `Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - br)} ${r1(y + h)}H${r1(x + br)}Q${r1(x)} ${r1(y + h)} ${r1(x)} ${r1(y + h - br)}` : `H${r1(x)}`) +
    "Z";
  return path(d, cls);
}

/** Corner-folded sheet (exact Design Book sheet geometry, custom ear). */
function foldedSheet(x, y, w, h, ear = 14, cls = "sheet") {
  const cr = 8;
  return (
    path(
      `M${r1(x + cr)} ${r1(y)}H${r1(x + w - ear)}L${r1(x + w)} ${r1(y + ear)}V${r1(y + h - cr)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - cr)} ${r1(y + h)}H${r1(x + cr)}Q${r1(x)} ${r1(y + h)} ${r1(x)} ${r1(y + h - cr)}V${r1(y + cr)}Q${r1(x)} ${r1(y)} ${r1(x + cr)} ${r1(y)}Z`,
      cls
    ) +
    path(
      `M${r1(x + w - ear)} ${r1(y)}V${r1(y + ear - 3)}Q${r1(x + w - ear)} ${r1(y + ear)} ${r1(x + w - ear + 3)} ${r1(y + ear)}H${r1(x + w)}`,
      "edge"
    )
  );
}

/** Design Book mini leaf with a highlighted changed line. */
function miniLeaf(x, y, w = 26, h = 34) {
  const ear = 6;
  const rows = [12, 15, 13, 9];
  return (
    foldedSheet(x, y, w, h, ear, "sheet") +
    rows
      .map((len, i) => line(x + 5, y + 10 + i * 5.8, x + 5 + len, y + 10 + i * 5.8, i === 1 ? "way blue" : "hair"))
      .join("")
  );
}

/** Design Book ruled mini-ledger book (exact draw.mjs book motif, gold top/bottom rules when featured). */
function miniBook(x, y, w = 44, rows = 4, step = 8.5, { accentRow = -1, featured = false } = {}) {
  const h = rows * step;
  const parts = [box(x, y, w, h, "sheet", 3)];
  if (accentRow >= 0) {
    parts.push(box(x + 1, y + accentRow * step + 1, w - 2, step - 2, "ledger-hi", 1.5));
  }
  for (let i = 1; i < rows; i++) {
    parts.push(line(x, y + i * step, x + w, y + i * step, "hair"));
  }
  parts.push(line(x + 12, y, x + 12, y + h, "hair"));
  if (featured) {
    parts.push(line(x + 1, y, x + w - 1, y, "way gold"));
    parts.push(line(x + 1, y + h, x + w - 1, y + h, "way gold"));
  }
  return parts.join("");
}

/** Compact address token pill (Design Book slip motif for universal IDs & URIs). */
function tokenPill(x, y, label, tone = "gold") {
  const w = Math.round(wide(label, "code") + 16);
  const h = 24;
  return {
    svg: box(x, y - h / 2, w, h, "slip " + tone, 6) + text(x + w / 2, y + 4.5, label, "code strong " + tone, "middle"),
    w,
  };
}

/** Design Book two orange gate posts directly on the tonal ground (no mismatched backing tile). */
const gatePosts = (x, y, h = 26) =>
  box(x - 7, y - h / 2, 4, h, "fill orange", 2) + box(x + 3, y - h / 2, 4, h, "fill orange", 2);

/** Design Book Mac mini desktop chassis (exact cluster-parts/deploy motif: hairline, 2 slots, blue LED). */
function miniBox(x, y, w = 78, h = 60) {
  return [
    box(x, y, w, h, "sheet", 11),
    line(x, y + h - 14, x + w, y + h - 14, "hair"),
    box(x + w - 32, y + h - 8.5, 6.5, 2.4, "fill soft", 1.2),
    box(x + w - 22.5, y + h - 8.5, 6.5, 2.4, "fill soft", 1.2),
    dot(x + w - 10.5, y + h - 7.3, 1.9, "blue"),
  ].join("");
}

/** Design Book open laptop (screen + tapered base; total height = h + 12). */
function miniLaptop(x, y, w = 44, h = 36) {
  return (
    box(x, y, w, h, "sheet", 5) +
    path(
      `M${r1(x - 7)} ${r1(y + h + 3)}H${r1(x + w + 7)}Q${r1(x + w + 5)} ${r1(y + h + 12)} ${r1(x + w + 1)} ${r1(y + h + 12)}H${r1(x - 1)}Q${r1(x - 5)} ${r1(y + h + 12)} ${r1(x - 7)} ${r1(y + h + 3)}Z`,
      "sheet"
    )
  );
}

/** Design Book smartphone with home bar. */
function miniPhone(x, y, w = 24, h = 48) {
  return box(x, y, w, h, "sheet", 5.5) + line(x + w / 2 - 4, y + h - 5, x + w / 2 + 4, y + h - 5, "way soft");
}

/** Bidirectional vertical arrow cleanly spaced between two points. */
function biArrowV(x, y1, y2, look = "gold") {
  const mid = (y1 + y2) / 2;
  return way([[x, mid], [x, y1]], { look, from: 0, to: 1 }) + way([[x, mid], [x, y2]], { look, from: 0, to: 1 });
}

/** Rounded rectangle drawn as <path> for crisp micro-glyphs inside the Protocol Stack. */
function glyphRect(x, y, w, h, rad, cls) {
  return path(
    `M${r1(x + rad)} ${r1(y)}H${r1(x + w - rad)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + rad)}V${r1(y + h - rad)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - rad)} ${r1(y + h)}H${r1(x + rad)}Q${r1(x)} ${r1(y + h)} ${r1(x)} ${r1(y + h - rad)}V${r1(y + rad)}Q${r1(x)} ${r1(y)} ${r1(x + rad)} ${r1(y)}Z`,
    cls
  );
}

/**
 * Bespoke Design Book visual micro-components for each Protocol Stack layer (zero small subtitle prose!).
 * Every glyph band sits cleanly at x0..x0+174, centered vertically on cy.
 */
function protoVisual(kind, x, cy) {
  if (kind === "ops") {
    // L5 Typed Board Ops: CLI prompt -> [Message | Task Star | Mini Leaf] -> live SSE pulse
    return [
      icon("terminal", x, cy - 9, "blue", 18),
      way([[x + 22, cy], [x + 42, cy]], { look: "blue", from: 0, to: 1 }),
      icon("messages", x + 46, cy - 9, "blue", 18),
      sign(x + 78, cy, "done", 15),
      foldedSheet(x + 96, cy - 10, 15, 20, 4.5, "sheet"),
      line(x + 99, cy - 2, x + 107, cy - 2, "way blue"),
      line(x + 99, cy + 3, x + 105, cy + 3, "hair"),
      way([[x + 116, cy], [x + 136, cy]], { look: "blue", from: 0, to: 1 }),
      icon("pulse", x + 140, cy - 9, "blue", 18),
    ].join("");
  }
  if (kind === "acl") {
    // L4 ACL & Guard: 5 ascending permission steps -> gold lock -> orange gate posts -> verified shield
    const bars = [6, 9, 12, 15, 18].map((bh, i) =>
      glyphRect(x + i * 7, cy + 9 - bh, 4.5, bh, 1.5, i < 3 ? "fill blue" : "fill gold")
    );
    return [
      ...bars,
      way([[x + 40, cy], [x + 60, cy]], { look: "blue", from: 0, to: 1 }),
      lock(x + 72, cy + 1, "gold"),
      way([[x + 86, cy], [x + 106, cy]], { look: "blue", from: 0, to: 1 }),
      glyphRect(x + 112, cy - 10, 3.5, 20, 1.5, "fill orange"),
      glyphRect(x + 120, cy - 10, 3.5, 20, 1.5, "fill orange"),
      way([[x + 128, cy], [x + 146, cy]], { look: "blue", from: 0, to: 1 }),
      icon("shield", x + 149, cy - 9, "blue", 18),
    ].join("");
  }
  if (kind === "frame") {
    // L3 Framing & Addressing: structured wire packet [gold addr header | blue typed payload] -> routed targets
    return [
      glyphRect(x, cy - 10, 108, 20, 5, "sheet"),
      glyphRect(x + 1, cy - 9, 34, 18, 4, "pale gold"),
      line(x + 35, cy - 10, x + 35, cy + 10, "hair gold"),
      line(x + 8, cy - 3, x + 28, cy - 3, "way gold"),
      line(x + 8, cy + 3, x + 22, cy + 3, "hair gold"),
      line(x + 44, cy - 3, x + 76, cy - 3, "way blue"),
      line(x + 44, cy + 3, x + 98, cy + 3, "hair"),
      line(x + 84, cy - 3, x + 98, cy - 3, "way gold"),
      // Fan out to 3 addressed destinations
      way([[x + 108, cy], [x + 124, cy], [x + 124, cy - 9], [x + 142, cy - 9]], { look: "gold", ends: false, from: 0, to: 0, bend: 5 }),
      way([[x + 108, cy], [x + 142, cy]], { look: "blue", ends: false, from: 0, to: 0 }),
      way([[x + 108, cy], [x + 124, cy], [x + 124, cy + 9], [x + 142, cy + 9]], { look: "gold", ends: false, from: 0, to: 0, bend: 5 }),
      dot(x + 147, cy - 9, 3.5, "gold"),
      dot(x + 147, cy, 3.5, "blue"),
      dot(x + 147, cy + 9, 3.5, "gold"),
    ].join("");
  }
  if (kind === "quorum") {
    // L2 Quorum Replication: mini WAL book -> 2-of-3 gold majority cluster -> idempotent sync ring
    return [
      glyphRect(x, cy - 11, 24, 22, 3, "sheet"),
      glyphRect(x + 1, cy - 4, 22, 6, 1, "ledger-hi"),
      line(x, cy - 4, x + 24, cy - 4, "hair"),
      line(x, cy + 3, x + 24, cy + 3, "hair"),
      line(x + 7, cy - 11, x + 7, cy + 11, "hair"),
      line(x + 1, cy - 11, x + 23, cy - 11, "way gold"),
      line(x + 1, cy + 11, x + 23, cy + 11, "way gold"),
      way([[x + 26, cy], [x + 48, cy]], { look: "gold", from: 0, to: 1 }),
      // 2-of-3 majority quorum triangle (two gold committed, one soft witness/lagging)
      line(x + 62, cy - 8, x + 90, cy - 8, "way gold"),
      line(x + 62, cy - 8, x + 76, cy + 9, "hair"),
      line(x + 90, cy - 8, x + 76, cy + 9, "hair"),
      dot(x + 62, cy - 8, 5, "gold"),
      dot(x + 90, cy - 8, 5, "gold"),
      `<circle class="sheet" cx="${r1(x + 76)}" cy="${r1(cy + 9)}" r="4.5"/>`,
      way([[x + 102, cy], [x + 124, cy]], { look: "gold", from: 0, to: 1 }),
      icon("sync", x + 130, cy - 9, "gold", 18),
    ].join("");
  }
  // L1 Transport: PQ-TLS gold lock + encrypted full-duplex h2 multiplexed pipe + local .door Unix socket plug
  return [
    lock(x + 9, cy + 1, "gold"),
    // Full-duplex HTTP/2 multiplexed tunnel
    glyphRect(x + 26, cy - 10, 82, 20, 10, "sheet"),
    way([[x + 34, cy - 4], [x + 98, cy - 4]], { look: "blue", from: 0, to: 0 }),
    way([[x + 98, cy + 4], [x + 34, cy + 4]], { look: "gold", from: 0, to: 0 }),
    // Local .door Unix socket ring + plug
    line(x + 114, cy, x + 128, cy, "way blue"),
    `<circle class="sheet" cx="${r1(x + 141)}" cy="${r1(cy)}" r="10"/>`,
    dot(x + 138, cy - 2.5, 1.8, "blue"),
    dot(x + 144, cy - 2.5, 1.8, "blue"),
    dot(x + 141, cy + 3.5, 1.8, "gold"),
  ].join("");
}

/**
 * Orbit Swarm core architecture in the Design Book visual language:
 * Left: Four stepped tonal strata anchored by the Distributed Unified Abstraction Layer
 * (single-board OS illusion with universal numbering & addressing + WAL/quorum record).
 * Right: Custom 5-layer Swarm Protocol Stack pairing numbered layers with visual components.
 */
export default (say, c) => {
  const W = 1252;
  const H = 724;
  const isDark = c.ground === "#0d1119";
  const goldBand = mix(c.gold, c.ground, isDark ? 0.14 : 0.11);
  const goldBandDeep = mix(c.gold, c.ground, isDark ? 0.19 : 0.16);
  const ledgerHi = mix(c.gold, c.raised, isDark ? 0.34 : 0.24);
  const wallStroke = mix(c.soft, c.ground, isDark ? 0.55 : 0.58);
  const wallFill = mix(c.ground, c.deeper, isDark ? 0.42 : 0.46);
  const subRule = mix(c.line, c.soft, 0.25);
  const goldRule = mix(c.gold, c.ground, isDark ? 0.38 : 0.34);

  const style =
    `.gold-band{fill:${goldBand}}` +
    `.gold-band-2{fill:${goldBandDeep}}` +
    `.ledger-hi{fill:${ledgerHi}}` +
    `.wall{fill:${wallFill};stroke:${wallStroke};stroke-width:1.25;stroke-dasharray:4 4}` +
    `.sub-rule{fill:none;stroke:${subRule};stroke-width:1}` +
    `.gold-rule{fill:none;stroke:${goldRule};stroke-width:1}` +
    `.title{font-size:20px;font-weight:600;fill:${c.ink}}` +
    `.entry{font-size:14px;font-weight:600;fill:${c.ink}}` +
    `.gate-label{font-size:14px;font-weight:600;fill:${c.ink}}` +
    `.mech{font-size:14px;font-weight:600;fill:${c.ink}}` +
    `.proto-name{font-size:14px;font-weight:600;fill:${c.ink}}` +
    `.proto-name.gold{fill:${c.brown}}` +
    `.ico{fill:none;stroke:${c.soft};stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}` +
    `.ico.ink{stroke:${c.ink}}.ico.blue{stroke:${c.blue}}.ico.gold{stroke:${c.gold}}` +
    `.keeper-ring{fill:none;stroke:${c.gold};stroke-width:1.6;stroke-linecap:round}`;

  // Shared horizontal rails
  const bandX = 16;
  const bandW = 964; // x = 16..980
  const labelX = 34;
  const stageL = 192;
  const stageR = 964; // width = 772

  // Right-hand Custom Protocol Stack column (x = 994..1236, width = 242, exact same top=62 & bottom=708)
  const stackX = 994;
  const stackW = 242;

  const moduleCount = moduleNames.length;

  // Header minimal 2-item legend (right-aligned to x=1234)
  const leg2 = say("Ledger & Sync", "账本与集群同步");
  const leg1 = say("Commands & SSE", "命令与实时事件");
  const leg2TextX = 1234 - wide(leg2, "small");
  const leg2LineX = leg2TextX - 30;
  const leg1TextX = leg2LineX - 24 - wide(leg1, "small");
  const leg1LineX = leg1TextX - 30;

  // Stratum 1: Entrances & Gate (y = 62..168, h = 106)
  const entryY = 88;
  const entryXs = [234, 366, 498, 630, 762];
  const entries = [
    ["terminal", say("CLI", "命令行")],
    ["browser", say("Web / PWA", "网页 / PWA")],
    ["http", "HTTP / SSE"],
    ["mcp", "MCP"],
    ["bot", say("Bots", "机器人")],
  ];
  const gateY = 142;
  const g1Name = say("Registry", "声明注册");
  const g2Name = say("5-Level ACL", "五级权限");
  const g3Name = say("Guard", "安全防护");
  const g1X = 270;
  const g1W = 24 + wide(g1Name, "name") * (14 / 15);
  const g2X = 468;
  const g2W = 26 + wide(g2Name, "name") * (14 / 15);
  const g3X = 684;
  const g3W = 28 + wide(g3Name, "name") * (14 / 15);
  const guardExitX = g3X + g3W + 10;
  const dropX = 856;
  const sseX = 938;

  // Stratum 2: Hub Core (y = 172..382, h = 210)
  const sheetX = stageL;
  const sheetY = 186;
  const sheetW = stageR - stageL; // 772
  const sheetH = 108;
  const plugXs = [288, 481, 674, 867];
  const mechanisms = [
    say("Dispatch & Quotas", "调度与配额"),
    say("Zones & Walls", "分区与隔离"),
    say("Checks & Repo", "检查与代码库"),
    say("Watch & Telemetry", "守护与遥测"),
  ];

  // Stratum 3: Distributed Unified Abstraction Layer (y = 386..524, h = 138, warm champagne gold!)
  const addrY = 418;
  const addrTitle = say("Unified Addressing", "统一标号与寻址");
  const addrStartX = stageL + 4 + wide(addrTitle, "name") * (14 / 15) + 16;
  const addrTokens = [
    ["#58", "blue"],
    ["T12", "blue"],
    ["A12", "gold"],
    ["swarm:/zone", "gold"],
  ];
  let curX = addrStartX;
  const renderedTokens = addrTokens.map(([lbl, tone]) => {
    const pill = tokenPill(curX, addrY, lbl, tone);
    curX += pill.w + 8;
    return pill.svg;
  });

  const busY = 488;
  const recItems = [
    { x: 196, iconW: 48, title: "SQLite WAL", sub: "board.db" },
    { x: 406, iconW: 36, title: say("Content Blobs", "内容对象"), sub: "" },
    { x: 594, iconW: 24, title: say("Keychain & Backups", "钥匙串与备份"), sub: "" },
    { x: 822, iconW: 30, title: say("Keeper", "看守进程"), sub: "" },
  ];
  const recEnd = (item) =>
    item.x + item.iconW + 10 + Math.max(wide(item.title, "name"), item.sub ? wide(item.sub, "code") : 0);

  // Stratum 4: Runtime & Distributed Mesh (y = 528..708, h = 180)
  const sbX = stageL;
  const sbY = 550;
  const sbW = 334;
  const sbH = 138;
  const planetItems = [
    [232, "Claude Code"],
    [302, "Codex"],
    [353, "Pi"],
    [418, "Antigravity"],
    [492, "ACP"],
  ];

  // Right Mesh (x = 542..964) — ALL devices grounded on exact shared floor y=620 & axis y=590!
  const deviceFloorY = 620;
  const m1X = 542;
  const m2X = 668;
  const miniW = 74;
  const miniH = 60;
  const miniY = deviceFloorY - miniH; // 560..620, cy=590
  const peerMidX = (m1X + miniW + m2X) / 2; // 642
  const slipW = 48;

  // Laptop (44x36 + 12 base = 48, screen cy=590) & Phone (24x48): shared top y=572 and shared floor y=620!
  const lapX = 766;
  const lapY = deviceFloorY - 48; // 572..620
  const phX = 822;
  const phY = deviceFloorY - 48; // 572..620
  const remoteMidX = 800;
  const extMidX = 920;

  // Custom 5-Layer Swarm Protocol Stack (right column x = 994..1236, y = 62..708)
  // Zero small subtitle text: each numbered layer pairs its bold title with bespoke Design Book visual primitives!
  const protoRungs = [
    { y: 118, h: 114, cls: "area", tag: "L5", tone: "blue", kind: "ops", name: say("Typed Board Ops", "类型化看板操作") },
    { y: 236, h: 114, cls: "deep", tag: "L4", tone: "blue", kind: "acl", name: say("ACL & Guard", "权限与安全防护") },
    { y: 354, h: 114, cls: "gold-band", tag: "L3", tone: "gold", kind: "frame", name: say("Framing & Addressing", "成帧与统一寻址") },
    { y: 472, h: 114, cls: "gold-band-2", tag: "L2", tone: "gold", kind: "quorum", name: say("Quorum Replication", "多数派账本复制") },
    { y: 590, h: 118, cls: "deeper", tag: "L1", tone: "blue", kind: "transport", bottom: true, name: say("PQ-TLS · h2 · Door", "PQ-TLS · h2 · 套接字") },
  ];
  const spineX = stackX + 25;

  const body = [
    // ─── TOP HEADER (transparent ground, official unchanged Orbit O mark) ───
    orbitMark(22, 16, 28),
    text(58, 36.5, say("Orbit Swarm Architecture", "Orbit Swarm 核心架构"), "title"),
    way([[leg1LineX, 31], [leg1LineX + 24, 31]], { look: "blue", from: 0, to: 0 }),
    text(leg1TextX, 35.5, leg1, "small"),
    way([[leg2LineX, 31], [leg2LineX + 24, 31]], { look: "gold", from: 0, to: 0 }),
    text(leg2TextX, 35.5, leg2, "small"),

    // ─── LEFT: FOUR STEPPED TONAL STRATA (zero borders, 4px crisp ground seams) ───
    band(bandX, 62, bandW, 106, "area", true, false),
    band(bandX, 172, bandW, 210, "deep", false, false),
    band(bandX, 386, bandW, 138, "gold-band", false, false),
    band(bandX, 528, bandW, 180, "deeper", false, true),

    // ─── LEFT STRATUM LABELS (shared x=34 rail) ───
    text(labelX, 107, say("Entrances & Gate", "入口与门禁"), "name"),
    text(labelX, 127, say("Single path", "统一入口"), "small soft"),

    text(labelX, 246, say("Hub Core", "Hub 核心"), "name"),
    text(labelX, 266, say(`${moduleCount} modules`, `${moduleCount} 个模块`), "small soft"),

    text(labelX, 434, say("Distributed", "分布式"), "name gold"),
    text(labelX, 454, say("Unified Layer", "统一抽象层"), "name gold"),
    text(labelX, 476, say("Single-board OS", "单看板 · 标号寻址"), "small soft"),

    text(labelX, 608, say("Runtime & Mesh", "执行与多机集群"), "name"),
    text(labelX, 628, say("Local & cluster", "本机与集群"), "small soft"),

    // ─── STRATUM 1: ENTRANCES & INLINE SECURITY GATE ───
    entries.map(([ico, name], i) => {
      const cx = entryXs[i];
      const w = 22 + wide(name, "name") * (14 / 15);
      const startX = cx - w / 2;
      return [
        icon(ico, startX, entryY - 13, "blue", 17),
        text(startX + 22, entryY, name, "entry"),
        i > 0 && i < 4 ? line(cx, entryY + 9, cx, 113, "way blue") : "",
      ];
    }),
    way([[entryXs[4], entryY + 9], [entryXs[4], 113], [entryXs[0], 113]], { look: "blue", ends: false, from: 0, to: 0, bend: 8 }),
    way([[entryXs[0], entryY + 9], [entryXs[0], gateY], [g1X - 4, gateY]], { look: "blue", from: 0, to: 4, bend: 10 }),

    foldedSheet(g1X, gateY - 10, 16, 20, 5, "sheet"),
    line(g1X + 4, gateY - 2, g1X + 12, gateY - 2, "hair blue"),
    line(g1X + 4, gateY + 3, g1X + 10, gateY + 3, "hair"),
    text(g1X + 24, gateY + 5, g1Name, "gate-label"),
    way([[g1X + g1W + 12, gateY], [g2X - 14, gateY]], { look: "blue", from: 0, to: 2 }),

    lock(g2X, gateY + 1, "gold"),
    text(g2X + 16, gateY + 5, g2Name, "gate-label"),
    way([[g2X + g2W + 10, gateY], [g3X - 14, gateY]], { look: "blue", from: 0, to: 2 }),

    gatePosts(g3X, gateY),
    text(g3X + 16, gateY + 5, g3Name, "gate-label"),

    way([[guardExitX, gateY], [dropX, gateY], [dropX, sheetY]], { look: "blue", from: 0, to: 2, bend: 10 }),

    way([[sseX, sheetY], [sseX, entryY - 4]], { look: "blue", from: 2, to: 2 }),
    text(sseX - 10, gateY + 5, "SSE", "code strong blue", "end"),

    // ─── STRATUM 2: HUB CORE (Unified Sheet + 4 Vertical Socket Plugs) ───
    foldedSheet(sheetX, sheetY, sheetW, sheetH, 14, "sheet"),
    text(sheetX + 18, sheetY + 24, say("Three-Board Abstraction", "统一三看板"), "name"),
    text(sheetX + sheetW - 22, sheetY + 24, say("Shared types & rules", "共享类型与规则"), "small soft", "end"),
    line(sheetX + 18, sheetY + 36, sheetX + sheetW - 22, sheetY + 36, "sub-rule"),

    line(sheetX + 257, sheetY + 46, sheetX + 257, sheetY + 95, "sub-rule"),
    line(sheetX + 514, sheetY + 46, sheetX + 514, sheetY + 95, "sub-rule"),

    // Board 1: Message Board
    box(sheetX + 16, sheetY + 57, 40, 24, "slip blue", 6),
    text(sheetX + 36, sheetY + 73.5, "#58", "code strong blue", "middle"),
    text(sheetX + 66, sheetY + 65, say("Message Board", "消息看板"), "name"),
    text(sheetX + 66, sheetY + 85, say("Threads · Votes · Receipts", "讨论 · 表决 · 回执"), "small soft"),

    // Board 2: Task Board
    way([[sheetX + 276, sheetY + 69], [sheetX + 296, sheetY + 60]], { look: "blue", ends: false, off: 0 }),
    way([[sheetX + 276, sheetY + 69], [sheetX + 296, sheetY + 79]], { look: "soft", ends: false, off: 0 }),
    way([[sheetX + 296, sheetY + 60], [sheetX + 314, sheetY + 69]], { look: "gold", ends: false, off: 0 }),
    sign(sheetX + 276, sheetY + 69, "doing", 14),
    dot(sheetX + 296, sheetY + 60, 3.6, "blue"),
    dot(sheetX + 296, sheetY + 79, 3.3, "soft"),
    sign(sheetX + 314, sheetY + 69, "done", 14),
    text(sheetX + 332, sheetY + 65, say("Task Board", "任务看板"), "name"),
    text(sheetX + 332, sheetY + 85, say("DAG · Proof · Landing", "依赖图 · 验证 · 合入"), "small soft"),

    // Board 3: Artifact Library
    miniLeaf(sheetX + 530, sheetY + 52, 26, 34),
    text(sheetX + 568, sheetY + 65, say("Artifact Library", "资料库"), "name"),
    text(sheetX + 568, sheetY + 85, say("Versions · Skills · Search", "版本 · 技能 · 检索"), "small soft"),

    // 4 frame.svg vertical cobalt socket plugs -> 4 quiet Core Mechanisms
    plugXs.map((cx, i) => [
      box(cx - 12, 326, 24, 17, "slip blue", 4),
      line(cx, sheetY + sheetH, cx, 326, "way thick blue"),
      box(cx - 6, 319, 12, 18, "fill blue", 2.5),
      text(cx, 366, mechanisms[i], "mech", "middle"),
    ]),

    // ─── STRATUM 3: DISTRIBUTED UNIFIED ABSTRACTION LAYER (Warm Champagne Gold) ───
    text(stageL + 4, addrY + 4.5, addrTitle, "name gold"),
    renderedTokens,
    text(stageR - 6, addrY + 4.5, say("Per-zone home · Offline --once", "按分区归属 · 离线 --once 队列"), "small soft", "end"),
    line(stageL + 4, 448, stageR - 6, 448, "gold-rule"),

    miniBook(recItems[0].x, 470, 44, 4, 8.5, { accentRow: 1, featured: true }),
    text(recItems[0].x + 54, 484, recItems[0].title, "name gold"),
    text(recItems[0].x + 54, 503, recItems[0].sub, "code soft"),

    foldedSheet(recItems[1].x + 7, 468, 22, 30, 5.5, "sheet"),
    foldedSheet(recItems[1].x, 473, 22, 30, 5.5, "sheet"),
    text(recItems[1].x + 39, 492, recItems[1].title, "name"),

    lock(recItems[2].x + 9, 488, "gold"),
    text(recItems[2].x + 26, 492, recItems[2].title, "name"),

    `<circle class="keeper-ring" cx="${recItems[3].x + 13}" cy="487" r="11" stroke-dasharray="53 16"/>`,
    dot(recItems[3].x + 13, 487, 5, "gold"),
    text(recItems[3].x + 34, 492, recItems[3].title, "name"),

    [0, 1, 2].map((i) => {
      const fromX = recEnd(recItems[i]) + 12;
      const toX = recItems[i + 1].x - 12;
      if (toX <= fromX + 6) return "";
      return line(fromX, busY, toX, busY, "way gold");
    }),

    // Inter-stratum 2 <-> 3 bridge (wide open corridor between Col 2 & Col 3 straight to gold divider y=448)
    way([[590, 382], [590, 448]], { look: "gold", from: 0, to: 1 }),
    way([[606, 448], [606, 382]], { look: "blue", from: 1, to: 0 }),

    // Inter-stratum 3 <-> 4 bridges (all anchored cleanly on Stratum 3 floor y=524)
    way([[352, 524], [352, sbY]], { look: "gold", from: 0, to: 1 }),
    way([[368, sbY], [368, 524]], { look: "blue", from: 1, to: 0 }),
    biArrowV(peerMidX, 524, 577, "gold"),
    way([[extMidX, 524], [extMidX, 574]], { look: "soft", from: 0, to: 1 }),

    // ─── STRATUM 4 LEFT: OS SANDBOX WALL & RINGED AGENT PLANETS ───
    box(sbX, sbY, sbW, sbH, "wall", 12),
    lock(sbX + 20, sbY + 21, "gold"),
    text(sbX + 36, sbY + 25.5, say("OS Sandbox", "系统沙箱"), "name"),
    text(sbX + sbW - 14, sbY + 25.5, "Seatbelt · bubblewrap", "code soft", "end"),

    planetItems.map(([px, name]) => [
      agent(px, sbY + 74, "blue", 7.2),
      text(px, sbY + 112, name, "small strong", "middle"),
    ]),

    // ─── STRATUM 4 RIGHT: DISTRIBUTED MESH (all devices on y=620 floor & y=590 axis) ───
    miniBox(m1X, miniY, miniW, miniH),
    miniBook(m1X + 9, miniY + 12, 28, 3, 8, { accentRow: 1 }),
    agent(m1X + 56, miniY + 24, "blue", 4.6),

    miniBox(m2X, miniY, miniW, miniH),
    miniBook(m2X + 9, miniY + 12, 28, 3, 8, { accentRow: 1 }),
    agent(m2X + 56, miniY + 24, "blue", 4.6),

    line(m1X + miniW, 590, peerMidX - slipW / 2, 590, "way gold"),
    line(peerMidX + slipW / 2, 590, m2X, 590, "way gold"),
    box(peerMidX - slipW / 2, 577, slipW, 26, "slip gold", 6),
    text(peerMidX, 594.5, "*1:57", "code strong gold", "middle"),

    text(peerMidX, 648, say("Peer Hubs", "对等节点"), "name", "middle"),
    text(peerMidX, 668, say("PQ-TLS · Majority", "PQ-TLS · 多数派"), "small soft", "middle"),

    way([[m2X + miniW, 590], [lapX - 6, 590]], { look: "blue", from: 0, to: 2 }),
    miniLaptop(lapX, lapY, 44, 36),
    agent(lapX + 22, lapY + 18, "blue", 4.4),
    miniPhone(phX, phY, 24, 48),
    text(remoteMidX, 648, say("Remote", "远程成员"), "name", "middle"),
    text(remoteMidX, 668, say("Scoped · --once", "受限 · --once"), "small soft", "middle"),

    icon("git", extMidX - 22, 580, "ink", 21),
    icon("cloud", extMidX + 2, 580, "ink", 21),
    text(extMidX, 648, say("GitHub & Models", "GitHub 与模型"), "name", "middle"),
    text(extMidX, 668, say("PRs · Model APIs", "PR · 模型接口"), "small soft", "middle"),

    // ─── RIGHT: CUSTOM 5-LAYER SWARM PROTOCOL STACK (x = 994..1236, y = 62..708) ───
    band(stackX, 62, stackW, 52, "area", true, false),
    icon("layers", stackX + 16, 79, "blue", 18),
    text(stackX + 40, 93, say("Protocol Stack", "自研协议栈"), "name"),
    text(stackX + stackW - 14, 93, say("5 layers", "五层协议"), "small soft", "end"),

    protoRungs.map((rung) => band(stackX, rung.y, stackW, rung.h, rung.cls, false, Boolean(rung.bottom))),

    // Continuous vertical protocol spine threading L5 <-> L4 <-> L3 <-> L2 <-> L1
    protoRungs.slice(0, -1).map((rung, i) => {
      const next = protoRungs[i + 1];
      const y1 = rung.y + 34 + 11;
      const y2 = next.y + 34 - 11;
      const look = i === 1 || i === 2 ? "gold" : "blue";
      return line(spineX, y1, spineX, y2, "way " + look);
    }),

    // Numbered Layer badges + bold titles + rich bespoke visual micro-components (zero tiny subtitles!)
    protoRungs.map((rung) => {
      const headY = rung.y + 34;
      const visY = rung.y + 78;
      const isGold = rung.tone === "gold";
      return [
        box(spineX - 13, headY - 11, 26, 22, "slip " + rung.tone, 6),
        text(spineX, headY + 4.5, rung.tag, "code strong " + rung.tone, "middle"),
        text(spineX + 22, headY + 5, rung.name, isGold ? "proto-name gold" : "proto-name"),
        protoVisual(rung.kind, spineX + 22, visY),
      ];
    }),
  ];

  return {
    width: W,
    height: H,
    style,
    title: say(
      "Orbit Swarm architecture: gated three-board hub core, distributed unified abstraction layer with universal addressing, and custom five-layer protocol stack",
      "Orbit Swarm 核心架构：统一门禁与三看板内核、提供统一标号与寻址的分布式统一抽象层，以及自研五层协议栈"
    ),
    about: say(
      `Wide two-panel architecture in the Design Book visual style. Left panel, four stepped strata: Stratum 1, Entrances and Gate (CLI, Web/PWA, HTTP/SSE, MCP, Bots through Registry, 5-Level ACL, and Guard, with live SSE returning upward); Stratum 2, Hub Core (${moduleCount} modules, one folded Three-Board Abstraction sheet for Message Board, Task Board, and Artifact Library plugged vertically into Dispatch and Quotas, Zones and Walls, Checks and Repo, and Watch and Telemetry); Stratum 3, warm champagne-gold Distributed Unified Abstraction Layer providing the OS-like single-board illusion across devices via Unified Addressing (#58, T12, A12, swarm:/zone), per-zone homes, offline --once queues, single-writer SQLite WAL (board.db), Content Blobs, Keychain and Backups, and Keeper; Stratum 4, Runtime and Mesh pairing an OS Sandbox (Seatbelt and bubblewrap isolating Claude Code, Codex, Pi, Antigravity, and ACP agents) with Mac mini Peer Hubs syncing a gold *1:57 quorum ledger (PQ-TLS, Majority), Remote laptop and phone devices (Scoped, --once), and GitHub and Model APIs. Right panel: Custom five-layer Swarm Protocol Stack pairing each numbered layer with visual primitives—L5 Typed Board Ops (CLI to three boards and live pulse), L4 ACL and Guard (five-level rights ladder, lock, gate posts, and shield), L3 Framing and Addressing (structured frame packet fanning to addressed targets), L2 Quorum Replication (WAL ledger to 2-of-3 majority cluster and sync loop), and L1 PQ-TLS, h2, and Door (encrypted full-duplex multiplexed tunnel and local socket plug).`,
      `采用设计书视觉语言的左右双栏架构图。左栏四层递进色阶：第一层入口与门禁（命令行、网页/PWA、HTTP/SSE、MCP 与机器人经声明注册、五级权限与安全防护进入核心，SSE 实时回传）；第二层 Hub 核心（${moduleCount} 个模块，折角纸面承载统一三看板——消息看板、任务看板、资料库，经四个竖向蓝色插座接入调度与配额、分区与隔离、检查与代码库、守护与遥测）；第三层暖香槟金色分布式统一抽象层，跨设备提供类操作系统的单看板抽象，包含统一标号与寻址（#58、T12、A12、swarm:/zone）、按分区归属、离线 --once 队列，以及单写者 SQLite WAL（board.db）、内容对象、钥匙串与备份与看守进程；第四层执行与多机集群，左侧系统沙箱（Seatbelt 与 bubblewrap 隔离 Claude Code、Codex、Pi、Antigravity 与 ACP 等 Agent），右侧为通过金色 *1:57 多数派账本同步的 Mac mini 对等节点（PQ-TLS、多数派）、笔记本与手机远程成员（受限、--once）以及 GitHub 与模型接口。右栏为自研五层协议栈，每层以编号与直观图形组件呈现：L5 类型化看板操作（命令流向三看板与实时脉冲）、L4 权限与安全防护（五级权限阶梯、锁、门柱与护盾）、L3 成帧与统一寻址（结构化帧与多路寻址分发）、L2 多数派账本复制（WAL 账本到三节点多数派与同步环）及 L1 PQ-TLS、h2 与套接字（加密全双工复用管道与本地套接字接口）。`
    ),
    body,
  };
};
