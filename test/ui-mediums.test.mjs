import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";
import { kernel } from "./kernel.mjs";
import { addTask, task } from "../modules/task.mjs";
import { tickHaltWake } from "../modules/human/halt.mjs";
import { local } from "../core/rights.mjs";

const WEB = path.join(import.meta.dirname, "../web");
const chains = (...lens) => {
  const out = [];
  lens.forEach((len, c) => {
    for (let i = 0; i < len; i++) {
      out.push({ id: `c${c}-${i}`, n: out.length + 1, strand: `s${c}`, needs: i ? [`c${c}-${i - 1}`] : [] });
    }
  });
  return out;
};

test("M10 galaxy formOf distinguishes 5+ long parallel lines (ring) from short chains (flock)", async () => {
  const { formOf } = await import("../web/galaxy.js");
  assert.deepEqual(formOf(chains(8, 8, 8, 8, 8, 8)), { form: "ring", arms: 1 });
  assert.deepEqual(formOf(chains(12, 12, 12, 12, 12)), { form: "ring", arms: 1 });
  assert.deepEqual(formOf(chains(3, 3, 3, 3, 3, 3)), { form: "flock", arms: 1 });
  assert.deepEqual(formOf(chains(6, 6, 5, 5, 4, 4)), { form: "flock", arms: 1 });
  assert.deepEqual(formOf(chains(12, 10, 4, 4, 4)), { form: "barred", arms: 2 });
});

test("M12 overview beside headings define three distinct visual levels with tokens only", () => {
  const css = fs.readFileSync(path.join(WEB, "stage.css"), "utf8");
  const rule = (sel) => { const idx = css.indexOf(sel + " {"); if (idx < 0) return ""; return css.slice(idx, css.indexOf("}", idx)); };
  const needs = rule(".stage .needs .group h2");
  const said = rule(".stage .said-lately .group h2");
  const lately = rule(".stage .lately .group h2");
  assert.match(needs, /font-size:\s*var\(--large\)/);
  assert.match(needs, /font-weight:\s*var\(--bold\)/);
  assert.match(needs, /color:\s*var\(--ink\)/);
  assert.match(said, /font-size:\s*var\(--text\)/);
  assert.match(said, /font-weight:\s*var\(--medium\)/);
  assert.match(said, /color:\s*var\(--ink\)/);
  assert.match(lately, /font-size:\s*var\(--small\)/);
  assert.match(lately, /font-weight:\s*var\(--regular\)/);
  assert.match(lately, /color:\s*var\(--soft\)/);
  assert.notEqual(said, lately);
  assert.notEqual(needs, said);
  assert.doesNotMatch(needs + said + lately, /#[0-9a-f]{3,}|\d+px/i);
});

test("M11 sky back() closes open sheet before stepping near/zoom", async () => {
  const prevHash = location.hash;
  const prevReplace = history.replaceState;
  const prevPush = history.pushState;
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 0;
  history.replaceState = (_, __, url) => { location.hash = url.slice(url.indexOf("#")); };
  history.pushState = (_, __, url) => { location.hash = url.slice(url.indexOf("#")); };
  const { state } = await import("../web/store.js");
  const hadZone = state.zones.has("agent"), hadCore = state.zones.has("core");
  state.zones.set("agent", { id: "agent" });
  state.zones.set("core", { id: "core" });
  try {
    const { back } = await import("../web/stage.js");
    location.hash = "#/overview?zoom=agent&near=task%2Fagent-38&open=task%2Fagent-38";
    back();
    assert.equal(location.hash, "#/overview?zoom=agent&near=task%2Fagent-38");
    back();
    assert.equal(location.hash, "#/overview?zoom=agent");
    back();
    assert.equal(location.hash, "#/overview");
  } finally {
    if (!hadZone) state.zones.delete("agent");
    if (!hadCore) state.zones.delete("core");
    location.hash = prevHash;
    history.replaceState = prevReplace;
    history.pushState = prevPush;
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test("M5 deferred task.drop pauses first via halt.then, drops after undoFor, cancels on undo/reassign/rev", async (t) => {
  const hub = kernel(t);
  task.types(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  for (const name of ["ada", "bob", "carol"]) hub.tables.session.add({ name, zone: "core", role: "build", harness: "pi", model: "m1", origin: "hub", state: "working", since: hub.now() });
  const t1 = addTask(hub, { title: "Drop me", zone: "core" }, "user");
  const t2 = addTask(hub, { title: "Undo me", zone: "core" }, "user");
  const t3 = addTask(hub, { title: "Reassign me", zone: "core" }, "user");
  hub.tables.task.set(t1.id, { state: "doing", owner: "ada" });
  hub.tables.task.set(t2.id, { state: "doing", owner: "ada" });
  hub.tables.task.set(t3.id, { state: "verify", owner: "ada", verifier: "bob" });

  // 1) Defer drop pauses first, then executes automatically after undoFor
  const d1 = await hub.do("task.drop", { args: { id: "T" + t1.number, why: "no longer needed", defer: true } }, local);
  assert.equal(d1.deferred, true);
  assert.equal(hub.tables.task.get(t1.id).state, "held");
  assert.equal(hub.tables.halt.get(d1.haltId).then.verb, "task.drop");
  hub.clock.advance(hub.setting("undoFor") * 1000 + 10);
  await new Promise((r) => setImmediate(r));
  assert.equal(hub.tables.task.get(t1.id).state, "dropped");

  // 2) task.free lifts pause and cancels deferred drop
  const d2 = await hub.do("task.drop", { args: { id: "T" + t2.number, why: "oops", defer: true } }, local);
  await hub.do("task.free", { args: { id: "T" + t2.number } }, local);
  hub.clock.advance(hub.setting("undoFor") * 1000 + 10);
  const w2 = await tickHaltWake(hub, d2.haltId);
  assert.equal(w2.action, "cancelled");
  assert.equal(w2.reason, "lifted");
  assert.notEqual(hub.tables.task.get(t2.id).state, "dropped");

  // 3) Verifier change cancels deferred drop automatically on halt wake (reassigned)
  const d3 = await hub.do("task.drop", { args: { id: "T" + t3.number, why: "wait", defer: true } }, local);
  hub.tables.task.set(t3.id, { verifier: "carol" });
  hub.clock.advance(hub.setting("undoFor") * 1000 + 10);
  await new Promise((r) => setImmediate(r));
  assert.equal(hub.tables.halt_meta.get(d3.haltId).then_done, 1);
  assert.notEqual(hub.tables.task.get(t3.id).state, "dropped");
  // Documented rule: session agent.close follows pages.md (immediate after confirmation, with "Pause instead").
});

test("M6 dry preview works for task.hold, task.give, task.drop, agent.hold, agent.close, and halt without mutating", async (t) => {
  const hub = kernel(t);
  task.types(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  const a = addTask(hub, { title: "Lead task", zone: "core" }, "user");
  const b = addTask(hub, { title: "Waiting task", zone: "core" }, "user");
  hub.tables.edge.add({ task: b.id, needs: a.id, state: "valid" });
  hub.tables.session.add({ name: "ada", zone: "core", role: "build", harness: "pi", model: "m1", origin: "hub", state: "working", task: a.id, since: hub.now() - 3_600_000 });
  hub.tables.task.set(a.id, { state: "doing", owner: "ada" });

  for (const [verb, args] of [
    ["halt", { what: "core" }],
    ["task.hold", { id: "T" + a.number }],
    ["task.give", { id: "T" + a.number, to: "@ada" }],
    ["task.drop", { id: "T" + a.number, why: "test", defer: true }],
    ["agent.hold", { names: ["ada"] }],
    ["agent.close", { names: ["ada"], why: "test" }],
  ]) {
    const r = await hub.do(verb, { args, dry: true }, local);
    assert.equal(r.preview, true, verb);
    assert.ok(Array.isArray(r.facts) && r.facts.length >= 1, verb + " facts");
    assert.ok(typeof r.summary === "string" && r.summary.length > 0, verb + " summary");
  }
  assert.equal(hub.tables.task.get(a.id).state, "doing");
  assert.equal(hub.tables.session.get("ada").ended, null);
  assert.ok(b.id);
});

test("M7 phone blocks native terminal in mayVisit + /api/screen and makes guard rules read-only", async (t) => {
  const origMatch = globalThis.matchMedia;
  const origSession = globalThis.sessionStorage;
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const { state } = await import("../web/store.js");
  const { mayVisit } = await import("../web/screen.js");
  Object.assign(state, { ready: true, owner: true, who: { person: "user", rights: { "*": 5 } } });
  location.hostname = "localhost";
  const s = { name: "ben", origin: "hub", state: "working", machine: "here" };
  try {
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
    assert.equal(mayVisit(s), true);
    globalThis.matchMedia = (q) => ({ matches: q.includes("pointer: coarse"), addEventListener() {} });
    assert.equal(mayVisit(s), false);
  } finally {
    globalThis.matchMedia = origMatch;
    globalThis.sessionStorage = origSession;
  }

  // Server /api/screen rejects phone requests even on localhost loopback
  const { createScreenBridge } = await import("../surface/screen.mjs");
  const hub = kernel(t);
  const bridge = createScreenBridge(hub, { authorizeOwner: () => ({ name: "user", person: "user", proof: "device" }) });
  const makeReq = (headers) => ({
    method: "POST", url: "/api/screen",
    headers: { host: "127.0.0.1:5762", origin: "http://127.0.0.1:5762", "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    socket: { remoteAddress: "127.0.0.1", localPort: 5762 },
    async *iterator() { yield Buffer.from(JSON.stringify({ name: "ben", cols: 80, rows: 24 })); }
  });
  let status, body = "";
  const res = { writeHead(code) { status = code; }, end(chunk) { body = String(chunk); } };
  await bridge.handleRequest(makeReq({ "sec-ch-ua-mobile": "?1" }), res);
  assert.equal(status, 403);
  assert.match(body, /phone/i);
  await bridge.handleRequest(makeReq({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1" }), res);
  assert.equal(status, 403);

  // Guard rules window renders read-only on phone (fresh module load with phone matchMedia)
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { nodes, wordsIn } from "./test/browser.mjs";
    globalThis.matchMedia = (q) => ({ matches: q.includes("max-width: 759px"), addEventListener() {} });
    globalThis.fetch = async () => Response.json({ rows: [{ id: "r1", class: "secret", about: "Secrets", score: 0.5, off: false }], families: {}, patch: {} });
    const { openRules, rulesWindow } = await import("./web/rules.js");
    await openRules();
    const dlg = rulesWindow();
    const text = wordsIn([dlg]);
    assert.match(text, /View only on phone/);
    assert.doesNotMatch(text, /Try it/);
    assert.ok(nodes([dlg]).filter((n) => n.tag === "input").every((n) => n.props.disabled === true));
    console.log("OK");
    process.exit(0);
  `], { cwd: path.join(import.meta.dirname, ".."), encoding: "utf8" });
  assert.match(out, /OK/);
});

test("M8 review card renders cost (never $0 for unknown), difference, proof.by, and decidedWithout", async () => {
  const { state } = await import("../web/store.js");
  const { verbs } = await import("../web/act.js");
  const { answerForm } = await import("../web/answer.js");
  Object.assign(state, { ready: true, owner: true, who: { person: "user", rights: { "*": 5 } } });
  verbs.set("settle", { name: "settle", right: "work", args: [] });
  speak("en");
  const notice = {
    id: 42, form: "review", type: "finished", title: "Review release", zone: "core", by: "hub", rev: 1, state: "open",
    pinnedPoints: [
      { n: 1, words: "Export CSV", proof: { held: 2, of: 2, by: "bob" }, cost: 1.25, other: "Added UTF-8 BOM", result: "Done" },
      { n: 2, words: "Dark mode", proof: { held: 1, of: 1, by: "alice" }, cost: null, result: "Done" },
    ],
    decidedWithout: [
      { id: 7, title: "Use SQLite", how: "silence", choice: "yes" },
      { id: 8, title: "Skip telemetry", how: "deputy", choice: "no" },
    ],
  };
  const tree = answerForm(notice);
  const text = wordsIn([tree]);
  assert.match(text, /judged by bob/);
  assert.match(text, /\$1\.25/);
  assert.match(text, /Price unknown/);
  assert.doesNotMatch(text, /\$0/);
  assert.match(text, /Difference: Added UTF-8 BOM/);
  assert.match(text, /Decided without you/);
  assert.match(text, /Use SQLite/);
  assert.match(text, /nobody answered in time/);
  assert.match(text, /by your deputy/);
});

test("M9 custom task type registers in kinds() and emits task.add with custom schema line", async () => {
  const { state } = await import("../web/store.js");
  const { callOfDraft } = await import("../web/compose.js");
  const { kindAt, kinds } = await import("../web/kinds.js");
  const { typeName } = await import("../web/types.js");
  Object.assign(state, { ready: true, owner: true, who: { person: "user", rights: { "*": 5 } } });
  const customTask = { id: "benchmark", board: "task", title: "Benchmark", about: "Measures a figure.", differs: "Compares with target.", abstract: false, form: { fields: [{ name: "target", kind: "number", must: true }] } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (addr) => {
    if (String(addr).includes("board=task")) return Response.json({ rows: [customTask] });
    if (String(addr).includes("types")) return Response.json({ rows: [] });
    if (String(addr).includes("type=task")) return Response.json(customTask);
    return Response.json({});
  };
  try {
    // Prime cache for typesOf("task") and kindAt("task/benchmark")
    kinds(); kindAt("task/benchmark");
    await new Promise((r) => setTimeout(r, 20));
    const list = kinds();
    assert.ok(list.some((k) => k.id === "task/benchmark" && k.isTask && k.verb === "task.add"));
    assert.equal(typeName("task", "benchmark"), "Benchmark");
    const kind = kindAt("task/benchmark");
    assert.equal(kind.isTask, true);
    const [verb, args] = callOfDraft({ type: "task/benchmark", text: "Measure startup", data: { zone: "core", target: 120 } }, kind);
    assert.equal(verb, "task.add");
    assert.deepEqual(args, { title: "Measure startup", zone: "core", type: "benchmark", line: ["target: 120"] });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("M4 touch outbox record persists needsTouch without assertion, parks instead of posting bare, and confirmTouch retries with same key", async () => {
  const { act, confirmTouch, waiting } = await import("../web/act.js");
  const { bar } = await import("../web/bar.js");
  const { state } = await import("../web/store.js");
  const { box } = await import("../web/keep.js");
  const origFetch = globalThis.fetch;
  const origLocks = navigator.locks;
  const origCreds = navigator.credentials;
  const origPkc = globalThis.PublicKeyCredential;
  const origHost = location.hostname;
  const origProto = location.protocol;
  const origOrigin = location.origin;
  const sent = [];
  const saved = [];
  const origPut = box.put.bind(box);
  box.put = async (one) => { saved.push(structuredClone(one)); return origPut(one); };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (_, fn) => fn() } });
  Object.defineProperty(navigator, "credentials", { configurable: true, value: {
    get: async () => ({ id: "cred1", response: { clientDataJSON: new Uint8Array([1]), authenticatorData: new Uint8Array([2]), signature: new Uint8Array([3]) } }),
    create: async () => ({ id: "cred1", response: { clientDataJSON: new Uint8Array([1]), getAuthenticatorData: () => new Uint8Array([2]), getPublicKey: () => new Uint8Array([3]) } }),
  } });
  globalThis.PublicKeyCredential = class {};
  const prevWin = globalThis.window;
  globalThis.window = globalThis;
  Object.assign(location, { hostname: "localhost", protocol: "http:", origin: "http://localhost" });
  Object.assign(state, { ready: true, live: true, owner: true, mine: "u1", answerToken: "tok", who: { person: "user", rights: { "*": 5 } } });
  let online = false;
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (String(url).includes("/do/passkey.begin")) {
      return Response.json({ origin: "http://localhost", rpId: "localhost", challenge: "AQ", credential: "AQ", create: null, account: "user", handle: "AQ" }, { status: 200 });
    }
    sent.push({ url: String(url), touch: init.headers?.["X-Swarm-Touch"], key: body.key });
    if (!online) throw new Error("offline");
    return Response.json({ seq: 5 }, { status: 200 });
  };
  try {
    const first = await act("settle", { id: "N1", answer: "yes" }, { ref: "notice/1", touch: true });
    assert.equal(first.state, "kept");
    assert.equal(first.next, undefined, "needsTouch act must not arm automatic bare retry timer");
    assert.equal(saved.length >= 1 && saved.every((o) => !("assertion" in o) && !("proof" in o)), true, "assertion must never be persisted");
    assert.equal(saved.at(-1).needsTouch, true);
    assert.ok(sent[0].touch, "first attempt carries X-Swarm-Touch");
    const toastText = wordsIn([bar()]);
    assert.match(toastText, /Confirm with passkey to send/);

    // Reconnect and confirm with fresh passkey ceremony under the same key
    online = true;
    const second = await confirmTouch(first.key);
    assert.equal(second.state, "sent");
    assert.equal(sent.length, 2);
    assert.equal(sent[1].key, first.key, "retry preserves idempotency key");
    assert.ok(sent[1].touch, "retry carries fresh X-Swarm-Touch assertion");
    assert.equal(waiting().length, 1);
  } finally {
    box.put = origPut;
    globalThis.fetch = origFetch;
    Object.defineProperty(navigator, "locks", { configurable: true, value: origLocks });
    Object.defineProperty(navigator, "credentials", { configurable: true, value: origCreds });
    globalThis.PublicKeyCredential = origPkc;
    globalThis.window = prevWin;
    Object.assign(location, { hostname: origHost, protocol: origProto, origin: origOrigin });
  }
});

test("M13 task read includes pulls and taskPage keeps proof blocks before related blocks incl. Discussions & Pull requests", async (t) => {
  const hub = kernel(t);
  task.types(hub);
  hub.tables.zone.add({ id: "core", title: "Core", opened: hub.now() });
  const item = addTask(hub, { title: "Show PRs", zone: "core", done: ["it renders"] }, "user");
  if (hub.tables.pull) {
    hub.tables.pull.put({ id: "core#7", repo: "core/default", zone: "core", task: item.id, number: 7, state: "open", branch: "feat", base: "main", title: "PR seven", url: "https://example.test/pr/7", checks: { ci: true }, approved: 1, refused: 0, at: hub.now(), held: 0 });
  }
  const detail = hub.read("task", { id: "T" + item.number });
  if (hub.tables.pull) assert.equal(detail.pulls?.length, 1);
  const { taskPage } = await import("../web/task-page.js");
  speak("en");
  const page = taskPage({
    ...detail,
    conditions: [{ name: "it renders", text: "it renders", by: "agent" }],
    messages: [{ id: 11, from: "ada", to: ["@core"], type: "note", text: "Ordinary discussion note", at: hub.now() }],
    pulls: [{ id: "core#7", number: 7, zone: "core", state: "open", title: "PR seven", url: "https://example.test/pr/7", checks: { ci: true }, approved: 1, refused: 0, at: hub.now() }],
  });
  const text = wordsIn(page.body);
  const idxDone = text.indexOf("Done when");
  const idxDisc = text.indexOf("Discussions");
  const idxPr = text.indexOf("Pull requests");
  assert.ok(idxDone >= 0 && idxDisc > idxDone && idxPr > idxDone, `DOM order: Done=${idxDone} Disc=${idxDisc} PR=${idxPr}`);
  assert.match(text, /Ordinary discussion note/);
  assert.match(text, /PR seven/);
});
