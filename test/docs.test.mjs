import "./home.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CODE } from "../core/paths.mjs";
import { currentTarget, generateKeyPair, sha256 } from "../core/release.mjs";
import { declare, split, take } from "../core/text.mjs";
import { OFFLINE_COMMANDS } from "../surface/program.mjs";
import { packCore } from "../tools/pack.mjs";
import { signRelease } from "../tools/sign.mjs";
import { MODULES } from "../core/modules.mjs";
import { local } from "../core/rights.mjs";
import { kernel } from "./kernel.mjs";
import { testOwnerEnv } from "./cleanup.mjs";

/** The pages for people, by their English path; each has a Chinese one beside it. */
const PAGES = ["README.md", "CONTRIBUTING.md", "SECURITY.md", ...["docs", "docs/guide", "docs/wiki", "docs/release"].flatMap(dir => fs.readdirSync(path.join(CODE, dir))
  .filter(name => name.endsWith(".md") && !name.endsWith(".zh-CN.md") && (dir !== "docs" || name === "README.md")).map(name => dir + "/" + name))];
const chinese = file => file.replace(/\.md$/, ".zh-CN.md");
const DOC_FILES = PAGES.flatMap(file => [file, chinese(file)]);
/** The module that the README shows, as whoever saves it has it. */
const shown = async file => (await import("data:text/javascript;base64," + Buffer.from(/\x60{3}js\n([\s\S]*?)\n\x60{3}/.exec(page(file))[1]).toString("base64"))).finished;
const page = file => fs.readFileSync(path.join(CODE, file), "utf8");
const prose = file => page(file).replace(/\x60{3}[\s\S]*?\x60{3}/g, "");
/** The name by which GitHub lets one jump to a heading. */
const anchors = file => new Set([...prose(file).matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-")));

function makeTemp(t, prefix = "swarm-docs-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function tokenizeCommand(line) {
  const stripped = line.replace(/\s+#.*$/, "").trim();
  const tokens = [...stripped.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
  let i = 0;
  while (i < tokens.length && /^[A-Z_][A-Z0-9_]*=/.test(tokens[i])) i++;
  return tokens.slice(i);
}

function extractSwarmCommands(markdown) {
  const found = [];
  // 1. Fenced shell code blocks
  for (const match of markdown.matchAll(/\x60{3}(?:sh|bash|shell)\n([\s\S]*?)\n\x60{3}/g)) {
    for (const rawLine of match[1].split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const tokens = tokenizeCommand(line);
      if (tokens[0] === "swarm") found.push({ raw: line, args: tokens.slice(1) });
    }
  }
  // 2. Inline backtick swarm commands (exclude templates like swarm <cmd> or swarm: ...)
  const withoutFences = markdown.replace(/\x60{3}[\s\S]*?\x60{3}/g, "");
  for (const match of withoutFences.matchAll(/\x60([^\x60\n]+)\x60/g)) {
    const text = match[1].trim();
    if (!/(?:^|\s)swarm\s+/.test(text) || /^swarm:/.test(text)) continue;
    if (/[<>|]/.test(text)) continue;
    const tokens = tokenizeCommand(text);
    if (tokens[0] === "swarm" && tokens.length > 1) found.push({ raw: text, args: tokens.slice(1), named: true });
  }
  return found;
}

test("L1 public repository metadata, mark, MIT licence, bilingual READMEs, wiki pages, and zero broken links", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CODE, "package.json"), "utf8"));
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.engines?.node, ">=26");
  assert.ok(pkg.description && pkg.description.length > 20 && !pkg.description.includes("\n"));
  assert.equal(pkg.exports?.["./client"], "./surface/client.mjs");

  const license = fs.readFileSync(path.join(CODE, "LICENSE"), "utf8");
  assert.match(license, /MIT License/);
  assert.match(license, /Orbit Labs/);

  const mark = fs.readFileSync(path.join(CODE, "web/mark.svg"), "utf8");
  assert.match(mark, /<svg\b/);
  assert.match(mark, /<\/svg>/);
  const brand = JSON.parse(fs.readFileSync(path.join(CODE, "docs/assets/brand/manifest.json"), "utf8")), digest = (data) => crypto.createHash("sha256").update(data).digest("hex");
  assert.equal(digest(/ d="([^"]+)"/.exec(mark)[1]), brand.mark.path, "the O is the one of the brand");
  assert.doesNotMatch(mark, /stroke/, "never bolder");
  assert.equal(digest(mark), brand.mark.sha256, "champagne on a transparent ground, on light and dark");
  assert.doesNotMatch(mark, /<rect|<circle|<image/, "no tile");
  for (const { file, sha256 } of brand.pictures) assert.equal(digest(fs.readFileSync(path.join(CODE, file))), sha256, file + " was made from the mark");

  for (const rel of DOC_FILES) {
    const full = path.join(CODE, rel);
    assert.ok(fs.existsSync(full), `missing documentation file: ${rel}`);
    const body = fs.readFileSync(full, "utf8");
    assert.ok(body.trim().length > 200, `documentation file too short: ${rel}`);
  }

  const enReadme = page("README.md"), zhReadme = page("README.zh-CN.md");
  assert.match(enReadme, /web\/mark\.svg/);
  assert.match(enReadme, /README\.zh-CN\.md/);
  assert.match(enReadme, /docs\/README\.md/);
  assert.match(enReadme, /LICENSE/);
  assert.match(zhReadme, /web\/mark\.svg/);
  assert.match(zhReadme, /README\.md/);
  assert.match(zhReadme, /docs\/README\.zh-CN\.md/);
  assert.match(zhReadme, /LICENSE/);

  // Every link, jump and picture leads somewhere
  const broken = [];
  for (const rel of DOC_FILES) {
    const targets = [...prose(rel).matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)|\b(?:href|src|srcset)="([^"]+)"/g)].map(m => m[1] ?? m[2]);
    for (const target of targets) {
      if (/^(?:https?:|mailto:)/.test(target)) continue;
      const [file, jump] = target.split("#"), there = file ? path.relative(CODE, path.resolve(CODE, path.dirname(rel), file)) : rel;
      if (!fs.existsSync(path.join(CODE, there))) broken.push(rel + " -> " + target);
      else if (jump && !anchors(there).has(decodeURIComponent(jump))) broken.push(rel + " -> no heading " + target);
    }
  }
  assert.deepEqual(broken, []);
});

test("both languages of a page have the same parts, commands and pictures, and each picture is told to whoever can't see it", () => {
  const shape = file => ({
    parts: [...prose(file).matchAll(/^(#+) /gm)].map(([, level]) => level.length),
    commands: extractSwarmCommands(page(file)).map(({ raw }) => raw.replace(/"[^"]*(?:"|$)|'[^']*'/g, "…").replace(/[\u3400-\u9fff].*/, "")),
    pictures: [...page(file).matchAll(/assets\/([\w/-]+?)-(?:en|zh)(-light|-dark)?\.(\w+)"/g)].map(m => m[1] + (m[2] ?? "") + "." + m[3])
  });
  for (const file of PAGES) {
    assert.ok(fs.existsSync(path.join(CODE, chinese(file))), chinese(file) + " is missing");
    assert.deepEqual(shape(chinese(file)), shape(file), chinese(file));
    for (const [rel, language] of [[file, "en"], [chinese(file), "zh"]]) for (const [tag, alt] of page(rel).matchAll(/<img [^>]*\balt="([^"]*)"[^>]*>/g)) {
      if (!/assets\/(?:plates|diagrams|steps)\//.test(tag)) continue;
      assert.match(tag, new RegExp("-" + language + "-(?:light|dark)\\."), rel + " shows a picture in the other language");
      assert.ok(alt.length > (language === "zh" ? 24 : 60), rel + ": " + tag.slice(0, 90) + " says too little");
    }
  }
});

const SYNTHETIC_USERS = new Set(["alice", "bob", "carol", "dave", "dev", "example", "me", "name", "owner", "person", "secretuser", "someone", "test", "user", "you"]);
const REPO_LOCAL_FILES = new Set(["modules/repo/line.mjs", "modules/repo/provenance.mjs"]);

function loadPrivateWords() {
  const raw = [];
  if (process.env.SWARM_PRIVATE_WORDS_FILE && fs.existsSync(process.env.SWARM_PRIVATE_WORDS_FILE)) {
    raw.push(...fs.readFileSync(process.env.SWARM_PRIVATE_WORDS_FILE, "utf8").split(/\r?\n/));
  }
  if (process.env.SWARM_PRIVATE_WORDS) {
    raw.push(...process.env.SWARM_PRIVATE_WORDS.split(/\r?\n/));
  }
  return raw.map(w => w.trim()).filter(Boolean).map(w => new RegExp(w, "i"));
}

function scanTrackedText(rel, text, { privateWords = [] } = {}) {
  const hits = [];
  const isTestFixture = rel.startsWith("test/");
  const homePathRe = new RegExp("/" + "(?:Users|home)/([a-zA-Z0-9._-]+)/", "g");
  const agentCacheRe = new RegExp("\\.cache/" + "agents/");
  for (const m of text.matchAll(homePathRe)) {
    if (!isTestFixture || !SYNTHETIC_USERS.has(m[1].toLowerCase())) {
      hits.push(`${rel}: user-home-path (${m[1]})`);
      break;
    }
  }
  if (!rel.startsWith("test/guard/") && agentCacheRe.test(text)) {
    hits.push(`${rel}: agent-cache-path`);
  }
  if (!isTestFixture && /[a-zA-Z0-9._%+-]+@(?:gmail|icloud|qq|163)\.com/i.test(text)) {
    hits.push(`${rel}: personal-mail`);
  }
  if (!isTestFixture) {
    const internalRe = /(?<![/\w.-])([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.internal)\b/gi;
    const internalMatch = internalRe.exec(text);
    if (internalMatch) hits.push(`${rel}: private-host (${internalMatch[1]})`);
    const isJs = /\.m?js$/i.test(rel);
    const localRe = isJs
      ? /(?:["'`]|:\/\/|@|\/\/|\/\*)[^\n"'`]*?(?<![/\w.-])([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.local)\b/gi
      : /(?<![/\w.-])([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.local)\b/gi;
    for (const m of text.matchAll(localRe)) {
      const host = m[1].toLowerCase();
      if (host === "swarm.local" && REPO_LOCAL_FILES.has(rel)) continue;
      hits.push(`${rel}: private-host (${m[1]})`);
      break;
    }
  }
  for (const pattern of privateWords) {
    if (pattern.test(text)) {
      hits.push(`${rel}: private-word (${pattern.source})`);
      break;
    }
  }
  return hits;
}

function firstPublication(cwd, privateWords = loadPrivateWords()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", timeout: 5000 }).trim();
  assert.equal(git("rev-parse", "--is-shallow-repository"), "false", "A shallow checkout cannot attest history");
  assert.equal(git("rev-list", "--all", "--count"), "1", "First publication requires exactly one commit across all refs");
  const metadata = git("log", "-1", "--format=%an %ae %cn %ce%n%B");
  assert.ok(!/\b[^\s@]+\.(?:local|internal)\b|@(?:gmail|icloud|qq|163)\.com|\.cache\/agents\/|\/(?:Users|home)\//i.test(metadata),
    "Review private names, paths or email addresses in the first commit");
  for (const pattern of privateWords) {
    assert.ok(!pattern.test(metadata), `Private word matched first commit metadata: ${pattern.source}`);
  }
  return git("log", "-1", "--format=%s");
}

test("L1 the publication gate rejects an earlier history, shallow clone, private paths, local/internal hosts, and private words", t => {
  const dir = makeTemp(t), git = (...args) => execFileSync("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.invalid", ...args],
    { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "First public tree");
  assert.equal(firstPublication(dir, []), "First public tree");
  assert.throws(() => firstPublication(dir, [/public tree/i]), /Private word/);
  git("commit", "--allow-empty", "-qm", "Second tree");
  assert.throws(() => firstPublication(dir, []), /one commit/);
  git("clone", "--depth=1", "file://" + dir, "short");
  assert.throws(() => firstPublication(path.join(dir, "short"), []), /shallow/);

  assert.equal(scanTrackedText("docs/guide.md", "See /home/realperson/repo").length, 1);
  assert.equal(scanTrackedText("docs/guide.md", "Connect to office-box.local:4725").length, 1);
  assert.equal(scanTrackedText("core/net.mjs", 'const host = "ci.internal";').length, 1);
  assert.equal(scanTrackedText("core/net.mjs", 'const host = "workstation.local";').length, 1);
  assert.equal(scanTrackedText("docs/guide.md", "Internal codename secret-zebra", { privateWords: [/secret-zebra/i] }).length, 1);
  assert.deepEqual(scanTrackedText("core/store.mjs", "return this.local.get(id);"), []);
  assert.deepEqual(scanTrackedText("install.sh", 'export PATH="$HOME/.local/bin:$PATH"'), []);
  assert.deepEqual(scanTrackedText("test/example.test.mjs", "/home/alice/work"), []);
});

test("L1 private-word hygiene scan finds zero personal paths, agent caches, local/internal hosts, private words, or private emails across tracked files", () => {
  const privateWords = loadPrivateWords();
  if (process.env.SWARM_FIRST_PUBLICATION === "1") firstPublication(CODE, privateWords);
  const tracked = execFileSync("git", ["ls-files"], { cwd: CODE, encoding: "utf8" }).split("\n").filter(Boolean);
  const candidates = new Set([...tracked, ...DOC_FILES, "test/docs.test.mjs"]);
  const hits = [];
  for (const rel of candidates) {
    if (rel === "test/docs.test.mjs") continue;
    const full = path.join(CODE, rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) continue;
    hits.push(...scanTrackedText(rel, buf.toString("utf8"), { privateWords }));
  }
  assert.deepEqual(hits, []);
});

/** What a printed line calls: a function of the hub, or a command that works without one, with its arguments. */
function lookUp(hub, [first, second, ...rest]) {
  const reads = new Map([...hub.reads.values()].filter(r => r.command).map(r => [r.command, r]));
  const find = name => hub.verbs.has(name) ? { name, spec: hub.verbs.get(name) } : reads.has(name) ? { name, spec: reads.get(name) } : undefined;
  const nested = second && find(first + "." + second);
  if (nested) return { ...nested, words: rest };
  const own = OFFLINE_COMMANDS[first], words = second === undefined ? [] : [second, ...rest];
  return own ? { spec: { ...own, parts: declare(own.args ?? "") }, words } : find(first) && { ...find(first), words };
}
const PLAIN = new Set(["up", "down", "restart"]);

test("L2 every swarm command and client snippet in the documents is one that the program has, with the arguments it takes", async t => {
  const hub = kernel(t, ":memory:", [...MODULES, await shown("README.md")]), errors = [];
  let checked = 0;
  for (const rel of DOC_FILES) {
    for (const { raw, args, named } of extractSwarmCommands(page(rel))) {
      if (!args.length) continue;
      checked++;
      const words = args.filter(word => !["--json", "--dry", "--help"].includes(word)).map(word => word.replace(/^--no-/, "--"));
      try {
        if (words[0] === "guide") {
          const inGuide = path.join(CODE, "guide", words[1] + ".md");
          if (!fs.existsSync(inGuide)) fs.accessSync(path.join(CODE, "skills", words[1], "SKILL.md"));
        }
        else if (words[0] === "help") assert.ok(lookUp(hub, words.slice(1)) ?? [...hub.verbs.keys()].some(name => name.startsWith(words[1] + ".")), "no help for it");
        else if (!PLAIN.has(words[0])) {
          const found = lookUp(hub, words);
          if (!found) throw new Error("there is no such command");
          if (!named || found.words.length) take(found.spec.parts, split(found.words));
        }
      } catch (error) { errors.push(rel + ": " + raw + " -> " + error.message); }
    }
    const client = page("surface/client.mjs");
    for (const [, code] of page(rel).matchAll(/\x60{3}mjs\n([\s\S]*?)\n\x60{3}/g)) {
      assert.match(code, /from "orbit-swarm\/client"/);
      for (const [, method] of code.matchAll(/client\.(\w+)\(/g)) assert.ok(client.includes(method + "("), rel + ": the client has no " + method);
    }
  }
  assert.deepEqual(errors, []);
  assert.ok(checked >= 200, "only " + checked + " commands were found");
});

test("the module in the README is whole: registered as the guide says, it has its help, its right and its answer", async t => {
  const hub = kernel(t, ":memory:", [...MODULES, await shown("README.md")]), ask = caller => hub.do("finished", { words: ["core"] }, caller);
  assert.equal(...(await Promise.all(["README.md", "README.zh-CN.md"].map(shown))).map(one => String(one.verbs.finished.run)));
  assert.match(page("guide/module.md"), /load\("finished"\),[^\n]*core\/modules\.mjs/);
  await hub.start();
  await hub.do("zone.open", { words: ["core", "Map"] }, local);
  assert.match(JSON.stringify(await ask(local)), /nothing yet/);
  hub.tx(() => hub.emit("task.done", { ref: "task/core-1", zone: "core", by: "user", data: { title: "Draw the pier" } }));
  assert.match(JSON.stringify(await ask(local)), /Draw the pier/);
});

/** These ask a person, another machine, the keeper or an agent's own files; the stranger's walk below and the tests of their parts go through them. */
const ELSEWHERE = /^(?:run|wait|next|follow|key\.add|harness\.try|talk\.|link\.|public\.on|server\.)/;

test("L2 a running board understands every printed command: it may lack the number, but nothing is misread and nothing is a defect", async t => {
  const tmp = makeTemp(t, "swarm-lines-"), misread = [], hub = kernel(t, path.join(tmp, "board.db"));
  await hub.start();
  for (const [id, title] of [["core", "Map"], ["quay", "Harbour walk"], ["harbour", "Harbour map"]]) await hub.do("zone.open", { words: [id, title] }, local);
  for (const rel of PAGES) {
    const body = page(rel), json = /\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(body)?.[1];
    for (const { raw, args, named } of extractSwarmCommands(body)) {
      const found = !named && lookUp(hub, args.filter(word => word !== "--json" && word !== "--dry").map(word => word.replace(/^~/, tmp)));
      if (!found?.name || ELSEWHERE.test(found.name)) continue;
      const file = found.words.find(word => /\.(?:json|md)$/.test(word) && !word.includes(":")), given = split(found.words), from = file && path.join(CODE, file);
      const text = file && { name: path.basename(from), text: fs.existsSync(from) ? fs.readFileSync(from, "utf8") : json ?? "# Nothing" };
      const call = file && /^(?:type|plan)\./.test(found.name) ? { args: Object.fromEntries(Object.entries(take(found.spec.parts, given)).map(([name, value]) => [name, value === file ? text : value])) } : given;
      try { await Promise.race([hub.do(found.name, call, local), delay(1500, undefined, { ref: false }).then(() => { throw new Error("no answer within 1.5 s"); })]); }
      catch (error) { if (!error.error && !error.status || ["usage", "unknown", "broken"].includes(error.error)) misread.push(rel + ": " + raw + " -> " + (error.error ?? error.name) + ", " + (error.say ?? error.message)); }
    }
  }
  assert.deepEqual(misread, []);
});

test("L2 stranger installs from a signed mirror in a clean temp HOME and runs README commands through uninstall", async t => {
  const tmp = makeTemp(t, "s-");
  const key = generateKeyPair();
  const target = currentTarget();
  const pkg = JSON.parse(fs.readFileSync(path.join(CODE, "package.json"), "utf8"));

  const native = process.env.SWARM_RELEASE_TARGET;
  if (native) assert.equal(target, native);
  const nodeBin = native ? process.execPath : path.join(tmp, "node-stub");
  if (!native) fs.writeFileSync(nodeBin, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const mirror = path.join(tmp, "mirror");
  const build = dir => packCore({ repoDir: CODE, outDir: path.join(tmp, dir), version: pkg.version, target, keyEpoch: 1, nodeBin, archives: false });
  const packed = build("stage");
  if (native) assert.equal(sha256(build("repeat").manifest), sha256(packed.manifest));
  const { index } = signRelease({
    coreTrees: [packed.treeDir],
    piTrees: [],
    outDir: mirror,
    privateKeyPem: key.private_pem,
    keyEpoch: 1,
    version: pkg.version,
    minVersion: pkg.version,
    publishedAt: "2026-12-31T00:00:00Z",
    installShPath: path.join(CODE, "install.sh"),
    xz: !!native,
    allowPartial: true
  });
  for (const { file, sha256: expected } of Object.values(index.releases[pkg.version].targets[target]))
    assert.equal(sha256(fs.readFileSync(path.join(mirror, file))), expected, file);

  // Fresh stranger HOME with pre-existing shell profile that must stay untouched
  const fakeHome = path.join(tmp, "home");
  fs.mkdirSync(fakeHome, { recursive: true });
  const zshrc = path.join(fakeHome, ".zshrc");
  fs.writeFileSync(zshrc, "# stranger profile\n");
  const beforeZsh = sha256(fs.readFileSync(zshrc));

  const swarmHome = path.join(tmp, "h");
  const swarmRoot = path.join(swarmHome, "data");
  const binDir = path.join(fakeHome, ".local/bin");
  const port = await freePort();

  const env = {
    ...testOwnerEnv(),
    HOME: fakeHome,
    PATH: `${binDir}:/usr/bin:/bin:/opt/homebrew/bin:${path.dirname(process.execPath)}`,
    SWARM_HOME: swarmHome,
    SWARM_ROOT: swarmRoot,
    SWARM_PORT: String(port),
    SWARM_NO_OPEN: "1",
    DO_NOT_TRACK: "1",
    NO_COLOR: "1"
  };

  const installOut = execFileSync("sh", [], {
    input: fs.readFileSync(path.join(mirror, "install.sh")), timeout: native ? 120000 : 15000,
    env: { ...env, SWARM_NO_XZ: "1", SWARM_FROM: mirror }, encoding: "utf8"
  });
  assert.match(installOut, /installed \(gz, SHA-256 verified\)/);

  const swarmBin = path.join(binDir, "swarm");
  const runSwarm = (args) => execFileSync(swarmBin, args, { env, encoding: "utf8", timeout: 15_000 });

  t.after(() => {
    try { execFileSync(swarmBin, ["down"], { env, stdio: "ignore", timeout: 5_000 }); } catch {}
  });

  // Offline commands documented in README
  assert.match(runSwarm(["version"]), new RegExp(`orbit-swarm ${pkg.version}`));
  assert.match(runSwarm(["help"]), /swarm COMMAND/);
  assert.match(runSwarm(["help", "task", "hand"]), /swarm task hand/);
  assert.ok(runSwarm(["guide", "build"]).length > 50);
  assert.match(runSwarm(["doctor", "--install"]), /install\./);
  assert.match(runSwarm(["service", "show"]), /installed:\s*false|service|launchd|systemd/i);
  assert.match(runSwarm(["pi", "show"]), /not installed|pi/i);
  assert.ok(runSwarm(["connect", "--no-try"]).length > 0);

  // Live board lifecycle documented in README
  const upOut = runSwarm(["up"]);
  assert.match(upOut, new RegExp(`127\.0\.0\.1:${port}`));
  assert.match(runSwarm(["server"]), /healthy/);
  runSwarm(["zone", "open", "docs", "Documentation", "--goal", "Public guides"]);
  assert.match(runSwarm(["zone", "list"]), /docs/);
  runSwarm(["task", "add", "Write a page", "--zone", "docs", "--done", "The example runs"]);
  const tasks = JSON.parse(runSwarm(["task", "list", "--zone", "docs", "--json"]));
  assert.equal(tasks.count, 1);
  assert.equal(tasks.rows[0].title, "Write a page");
  runSwarm(["say", "Draft ready for check", "--to", "@docs"]);
  const logOut = runSwarm(["log", "list", "--since", "1h"]);
  assert.match(logOut, /task\.added|Write a page|message/i);
  assert.ok(runSwarm(["inbox"]).length > 0);
  assert.match(runSwarm(["server", "check"]), /^ok:/);
  assert.match(runSwarm(["server", "backup"]), /^ok:/);
  assert.match(runSwarm(["down"]), /ended/);

  // Clean uninstall keeps board data by default, and --remove-data removes it cleanly
  runSwarm(["uninstall", "--yes"]);
  assert.equal(fs.existsSync(swarmBin), false);
  assert.equal(fs.existsSync(path.join(swarmHome, "current")), false);
  assert.equal(fs.existsSync(swarmRoot), true);
  execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), "uninstall", "--remove-data", "--yes"], { env, encoding: "utf8", timeout: 15_000 });
  assert.equal(fs.existsSync(swarmHome), false);
  assert.equal(sha256(fs.readFileSync(zshrc)), beforeZsh);
});

test("L2 every documented Wiki command family executes cleanly in a live kernel", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-wiki-"));
  const hub = kernel(t, path.join(tmp, "board.db"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const call = (verb, body = {}) => hub.do(verb, body, local);

  await call("zone.open", { words: ["core", "Core"], options: { goal: "Core work" } });
  await call("zone.open", { words: ["docs", "Docs"], options: { goal: "Docs work" } });
  await call("zone.open", { words: ["private", "Private"], options: { isolated: true } });

  await call("task.add", { words: ["Verify wiki"], options: { zone: "core", done: ["All checks pass"] } });
  const taskShow = await call("task.show", { words: ["T1"] });
  assert.match(taskShow.title, /Verify wiki/);
  assert.ok(await call("task.graph"));

  await call("say", { words: ["Draft ready"], options: { to: "@docs" } });
  await call("ask", { words: ["Approve release notes?"], options: { to: "@lead", zone: "docs", propose: "Approve" } });
  await call("answer", { words: ["2", "Approved"] });
  await call("decide", { words: ["Keep offline checks read-only", "Prevents surprises"], options: { to: "@docs" } });
  assert.ok(await call("inbox"));
  assert.ok(await call("state"));
  assert.ok(await call("set", { words: ["dispatch", "false"] }));
  assert.ok(await call("find", { words: ["wiki"] }));
  const recent = hub.read("log", { limit: 10 });
  assert.ok(recent.length > 0 && recent.length <= 10 && recent.every(event => event.kind));

  const preview = hub.commit(() => hub.modules.board.cut(hub, { name: "release", zone: "docs", dry: true }, local), { dry: true });
  assert.equal(preview.dry, true);
  assert.deepEqual(hub.read("periods"), []);
  await call("chapter.close", { words: ["release"], options: { zone: "docs" } });
  assert.equal(hub.read("periods")[0].name, "release");
  await call("chapter.reopen", { words: ["release"] });
  assert.deepEqual(hub.read("periods"), []);

  // Custom type example from repository
  const releaseTypeJson = fs.readFileSync(path.join(CODE, "examples/types/release.json"), "utf8");
  const file = { name: "release.json", text: releaseTypeJson };
  await call("type.try", { args: { file, zone: "core", since: hub.now() - 60 * 86400000 } });
  await call("type.add", { args: { file, zone: "core" } });

  // Guard, trouble, halt, bell, telemetry, server checks & export
  assert.ok(await call("guard.check", { words: ["Please review T1"], options: { from: "member" } }));
  await call("trouble.add", { words: ["Provider 529 overload"], options: { thing: "provider/anthropic", zone: "core" } });
  await call("trouble.retry", { words: ["1"] });
  await call("trouble.note", { words: ["1", "Switched quota"] });
  await call("trouble.close", { words: ["1", "Recovered"] });
  await call("halt", { words: ["core"], options: { why: "Checking retries" } });
  await call("halt", { options: { off: true, id: 1 } });
  await call("bell.set", { options: { calls: "urgent", quiet: "23:00-07:00" } });
  await call("telemetry.off");
  await call("telemetry.on");
  await call("telemetry.off");
  assert.ok(await call("server.check"));
  const exportDir = path.join(tmp, "export");
  const { archive } = await import("../surface/program.mjs");
  await archive({ do: (name, args, { key }) => call(name, { args, key }) }, { destination: exportDir, yes: true, state: tmp });
  assert.ok(fs.existsSync(exportDir));
});

const NON_UI_WEB = new Set(["xterm.js", "hub-words.js", "log-words.js"]);
const EN_LABEL_CUE = /\b(?:open|under|in|beside|above|page|pages|tab|button|buttons|switch|bell|choose|click|press|stands|shows|lists|bar|menu|window|check|dialog|section|row|line)\b/i;
const ZH_LABEL_CUE = /(?:打开|在|里|中|下方|上方|旁边|网页|页面|按钮|开关|标签|菜单|选中|点击|按|出现|显示|核对|查看|铃铛|框|页|栏|一行)/;

function collectUiAndCommandLabels() {
  const en = new Set(["Swarm", "Orbit Swarm"]), zh = new Set(["Swarm", "Orbit Swarm"]);
  const enToZh = new Map([["Swarm", new Set(["Swarm"])], ["Orbit Swarm", new Set(["Orbit Swarm"])]]);
  const add = (e, z) => {
    if (e) en.add(e);
    if (z) zh.add(z);
    if (e && z) {
      if (!enToZh.has(e)) enToZh.set(e, new Set());
      enToZh.get(e).add(z);
    }
  };
  for (const name of fs.readdirSync(path.join(CODE, "web"))) {
    if (!name.endsWith(".js") || NON_UI_WEB.has(name)) continue;
    const src = fs.readFileSync(path.join(CODE, "web", name), "utf8");
    for (const m of src.matchAll(/\blearn\(\{([\s\S]*?)\}\)/g)) {
      for (const kv of m[1].matchAll(/(?:"((?:[^"\\]|\\.)*)"|([A-Za-z_][A-Za-z0-9_]*))\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
        const k = kv[1] ?? kv[2], v = kv[3];
        if (!k || k.includes("{") || /[.。?!？！]$/.test(k)) continue;
        add(k, v);
      }
    }
  }
  for (const entry of fs.readdirSync(path.join(CODE, "types"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const file of fs.readdirSync(path.join(CODE, "types", entry.name))) {
      if (!file.endsWith(".json")) continue;
      const spec = JSON.parse(fs.readFileSync(path.join(CODE, "types", entry.name, file), "utf8"));
      add(spec.title, spec.zh);
    }
  }
  for (const mod of MODULES) {
    for (const name of [...Object.keys(mod.verbs ?? {}), ...Object.values(mod.reads ?? {}).map(r => r.command).filter(Boolean)]) {
      const spaced = name.replaceAll(".", " ");
      for (const form of [name, spaced, "swarm " + spaced]) add(form, form);
    }
  }
  for (const name of Object.keys(OFFLINE_COMMANDS)) {
    for (const form of [name, "swarm " + name]) add(form, form);
  }
  return { en, zh, enToZh };
}

function extractPressOrOpenLabels(markdown, lang) {
  const lines = markdown.replace(/\x60{3}[\s\S]*?\x60{3}/g, "").split("\n");
  const found = [];
  let inButtonTable = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\|\s*(?:Button|按钮)\s*\|/.test(line)) { inButtonTable = true; continue; }
    if (inButtonTable) {
      if (/^\|\s*---/.test(line)) continue;
      const cell = /^\|\s*([^|]+?)\s*\|/.exec(line);
      if (cell) { found.push({ label: cell[1].trim(), line: i + 1, kind: "table" }); continue; }
      inButtonTable = false;
    }
    if (/^#/.test(line.trim())) continue;
    const plain = line.replace(/\x60[^\x60\n]+\x60/g, m => " ".repeat(m.length));
    for (const m of plain.matchAll(/\*\*([^*\n]+)\*\*|「([^」\n]+)」/g)) {
      const isBracket = m[2] !== undefined;
      const label = (m[1] ?? m[2]).trim();
      if (!label) continue;
      if (isBracket) { found.push({ label, line: i + 1, kind: "bracket" }); continue; }
      if (/[.。:：!?！？]$/.test(label)) continue;
      const start = m.index, end = start + m[0].length;
      const near = plain.slice(Math.max(0, start - 40), start) + " " + plain.slice(end, Math.min(plain.length, end + 40));
      const isBreadcrumb = /→\s*$/.test(plain.slice(0, start)) || /^\s*→/.test(plain.slice(end));
      if (!isBreadcrumb) {
        if (lang === "en" && /^[a-z][a-z\s-]+$/.test(label)) continue;
        if (!(lang === "en" ? EN_LABEL_CUE : ZH_LABEL_CUE).test(near)) continue;
        const atStart = /^\s*(?:[-*+]\s+)?$/.test(plain.slice(0, start));
        if (atStart && !/^(?:\*\*[^*]+\*\*\s*(?:,\s*\*\*[^*]+\*\*\s*)?(?:shows|lists|opens|把|的|里|中|上|下|旁边))/i.test(plain.slice(start))) continue;
      }
      found.push({ label, line: i + 1, kind: "bold" });
    }
  }
  return found;
}

test("L2 every UI label in bold, 「」 or a button table in the README, guides and release notes exists on a page or command of that language", () => {
  const { en, zh, enToZh } = collectUiAndCommandLabels();
  const guidePages = PAGES.filter(rel => !rel.startsWith("docs/wiki/") && rel !== "SECURITY.md");
  const errors = [];
  let checked = 0;
  for (const rel of guidePages) {
    const zhRel = chinese(rel);
    const enLabels = extractPressOrOpenLabels(page(rel), "en");
    const zhLabels = extractPressOrOpenLabels(page(zhRel), "zh");
    for (const { label, line } of enLabels) {
      checked++;
      if (!en.has(label)) errors.push(rel + ":" + line + " unknown EN label \"" + label + "\"");
    }
    for (const { label, line } of zhLabels) {
      checked++;
      if (!zh.has(label)) errors.push(zhRel + ":" + line + " unknown ZH label \"" + label + "\"");
    }
    if (enLabels.length !== zhLabels.length) {
      errors.push(rel + " vs " + zhRel + ": UI label count differs (" + enLabels.length + " EN vs " + zhLabels.length + " ZH)");
    } else {
      for (let i = 0; i < enLabels.length; i++) {
        const mapped = enToZh.get(enLabels[i].label);
        if (mapped && !mapped.has(zhLabels[i].label)) {
          errors.push(zhRel + ":" + zhLabels[i].line + " maps \"" + enLabels[i].label + "\" to \"" + zhLabels[i].label + "\", expected " + [...mapped].join(" / "));
        }
      }
    }
  }
  assert.ok(checked >= 70, "expected at least 70 UI labels checked, got " + checked);
  assert.deepEqual(errors, []);

  // Negative checks: invented labels in bold or 「」 and mismatched EN/ZH labels must be caught
  assert.equal(en.has(extractPressOrOpenLabels("Open **Operations**, **No Such Tab**.", "en")[1].label), false);
  assert.equal(zh.has(extractPressOrOpenLabels("在「不存在的页面」里查看。", "zh")[0].label), false);
  assert.equal(enToZh.get("For you")?.has("等你处理") ?? false, false);
  assert.equal(enToZh.get("For you")?.has("待你处理"), true);
});
