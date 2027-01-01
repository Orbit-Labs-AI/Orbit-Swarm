import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";

const { connect } = await import("../web/connect-view.js"), { limits, machines } = await import("../web/resources.js"), { server } = await import("../web/server-view.js"), { verbs } = await import("../web/act.js"), { state } = await import("../web/store.js");
const HOUR = 3_600_000, clock = Date.now, machine = (id, more) => ({ id, kind: "machine", person: "user", have: { cores: 8, memory: 16, disk: 500 }, free: { cores: 4, memory: 8, disk: 300 }, seen: Date.now(), ...more });
let later = 0, ANSWERS;
Date.now = () => clock() + later; // each case comes a minute later, so that the page asks anew
beforeEach(() => {
  later += 60_000;
  speak("en");
  ANSWERS = {
    harnesses: [{ id: "claude", name: "Claude Code", state: "good", tried: [{ step: "start", ok: true }] }, { id: "codex", name: "Codex", state: "bad", why: "not signed in", tried: [] }, { id: "pi", name: "Pi", state: "bad", why: "not signed in" }, { id: "kimi", name: "Kimi", state: "new" }, { id: "goose", name: "goose", state: "gone", why: "not installed" }],
    resources: { rows: [machine("here"), machine("mini", { off: { why: "update" } }), { id: "here/one", kind: "account", person: "user", windows: [{ name: "5h", used: 0.4, resets: Date.now() + HOUR }] }] }, leases: { rows: [] },
    health: { up: 90, version: "0.1.0", backup: {}, database: { check: "ok" }, public: { at: "https://swarm.example.org/" } }, telemetry: { on: false }, backups: { rows: [] },
  };
  globalThis.fetch = async (address) => { const name = /^\/api\/(\w+)/.exec(address)?.[1]; return Response.json(ANSWERS[name] ?? { error: "no such list" }, { status: name in ANSWERS ? 200 : 404 }); };
  Object.assign(state, { ready: true, owner: true, who: { person: "user", rights: { "*": 5 } }, sessions: new Map(), notices: [{ id: 5, type: "signin", state: "open", data: { command: "codex login" } }], seq: (state.seq ?? 0) + 1 });
  verbs.clear();
  for (const [name, right] of [["harness.try", "own"], ["harness.check", "own"], ["resource.on", "own"], ["resource.off", "own"], ["server.backup", "admin"], ["public.off", "own"], ["telemetry.on", "admin"], ["telemetry.off", "admin"], ["halt", "lead"]]) verbs.set(name, { name, right, args: [] });
});
async function drawn(view) { view(); await new Promise((done) => setTimeout(done, 5)); return view(); }
const acts = (page, tag = "button") => nodes(page).filter((one) => one.tag === tag && /button/.test(one.props?.class ?? "")).map((one) => wordsIn(one).trim());

test("W11 a harness is tried, or signed in where that is missing: over the steps that the hub has laid out, otherwise with the command that shows them", async () => {
  const page = await drawn(connect), rows = nodes(page).filter((one) => one.tag === "tr").slice(1);
  assert.deepEqual(rows.map((row) => [...acts(row), ...acts(row, "a")]), [["Try it"], ["Sign in"], ["Sign in"], ["Try it"], []]);
  assert.match(nodes(rows[1]).find((one) => one.tag === "a" && /strong/.test(one.props.class)).props.href, /notice/);
});
test("W11 whoever owns a machine or an account takes it out of service and back, and nobody else finds a button there", async () => {
  assert.deepEqual(acts(await drawn(machines)), ["Take no new work", "Take work again"]);
  assert.deepEqual(acts(await drawn(limits)), ["Don't use it"]);
  Object.assign(state, { owner: undefined, who: { person: "ana", rights: { "*": 3 } } });
  assert.deepEqual([acts(machines()), acts(limits())], [[], []]);
});
test("S1-08 this Mac is never away while its server answers, and both pages tell the same of its disk", async () => {
  Object.assign(ANSWERS.resources.rows[0], { seen: Date.now() - 300_000, free: { cores: 4, memory: 8, disk: 16 } });
  Object.assign(ANSWERS.resources.rows[1], { seen: Date.now() - 300_000, off: undefined });
  ANSWERS.health.disk = { freeGb: 571.4 };
  await drawn(machines);
  const lines = nodes(await drawn(machines)).filter((one) => /^machine-line/.test(one.props?.class ?? "")).map(wordsIn);
  assert.match(lines[0], /^This machine Nobody works here now.*571 GB free/);
  assert.match(lines[1], /^mini Away for 5 min .*300 GB free/);
  assert.match(wordsIn(await drawn(server)), /571 GB are free/);
});
test("S1-08 a run says which check it was and what was tested with it; one that has neither says its command", async () => {
  const { runs } = await import("../web/work-view.js"), run = (id, more) => ({ id, at: Date.now(), state: "passed", command: "node unit.mjs", ...more });
  state.tasks = new Map([["t32", { id: "t32", n: 32, title: "Draw it larger", state: "doing" }]]);
  Object.assign(ANSWERS, { checks: { rows: [{ id: 1, name: "unit" }] }, pyramid: [], runs: { rows: [run(5, { check: 1, about: "task/T32" }), run(4, { check: 1, about: "check/1" }), run(3, { label: "Screens", task: "t32" }), run(2, {})] } });
  await drawn(() => runs({}));
  const page = await drawn(() => runs({}));
  assert.deepEqual(nodes(page).filter((one) => one.props?.class === "title").map((one) => wordsIn(one).trim()), ["unit Draw it larger", "unit a trial of the check itself", "Screens Draw it larger", "node unit.mjs"]);
});
test("after a restore Operations says on every view what is left to do at the terminal, and why a board writes nothing or rests; only the owner reads it", async () => {
  const { operations } = await import("../web/operations.js"), page = (show) => wordsIn(operations({ show }));
  Object.assign(ANSWERS.health, { accessReviewPending: true });
  await drawn(() => operations({ show: "server" }));
  for (const show of ["server", "machines", "connect"]) assert.match(page(show), /Other devices can't come in yet The board has been restored\. .*then enter in a terminal: +swarm server access-review --approve/);
  for (const [why, says] of [["full", /The disk is full/], ["read", /SWARM_ROOT=NEW_FOLDER swarm server restore BACKUP/], ["history", /older than what the server has last seen.* swarm server rest --off/], ["rest", /Somebody has paused it.* swarm server rest --off/]]) {
    later += 60_000; state.seq++;
    Object.assign(ANSWERS.health, { blockedBy: why });
    await drawn(() => operations({ show: "server" }));
    assert.match(page("server"), says);
  }
  speak("zh");
  assert.match(page("server"), /服务器已暂停工作.*其他设备暂时无法接入 .*在终端输入： +swarm server access-review --approve/);
  Object.assign(state, { owner: undefined });
  assert.doesNotMatch(page("machines"), /access-review/);
});
test("W11 the page of the server has one act for each line that needs one, and never offers telemetry against the wish of the system", async () => {
  assert.deepEqual(acts(await drawn(server)), ["Stop everything", "Back up now", "Close it", "Switch on"]);
  later += 120_000;
  Object.assign(state, { seq: state.seq + 1 });
  Object.assign(ANSWERS, { telemetry: { on: false, doNotTrack: true }, health: { ...ANSWERS.health, public: { at: null } } });
  assert.deepEqual(acts(await drawn(server)), ["Stop everything", "Back up now"]);
  const told = async (telemetry) => { later += 120_000; Object.assign(state, { seq: state.seq + 1 }); Object.assign(ANSWERS, { telemetry }); const page = await drawn(server); return [acts(page).slice(2), /Telemetry (.*?)(?= Switch|  |$)/.exec(wordsIn(nodes(page).find((one) => one.tag === "li" && one.props?.key === "telemetry")))?.[1]]; }, at = Date.now() + later;
  assert.deepEqual(await told({ on: true, first: at + 86_400_000 * 2, sent: [] }).then(([deeds, says]) => [deeds, /^Anonymous counts once a day, the first not before /.test(says)]), [["Switch off"], true]);
  assert.deepEqual(await told({ on: true, first: at - 86_400_000, sent: [{ at: at - 3_600_000 }] }).then(([deeds, says]) => [deeds, /^Anonymous counts once a day, the last /.test(says)]), [["Switch off"], true]);
  assert.deepEqual(await told({ on: false, off: "no" }), [["Switch on"], "Off. Nothing leaves this machine."]);
  for (const [off, says] of Object.entries({ SWARM_TELEMETRY: "SWARM_TELEMETRY=0 keeps it off on this server.", demo: "The demo sends nothing.", member: "The owner of the server decides for it; this device sends nothing." })) assert.deepEqual(await told({ on: false, off }), [[], says], "where it can't be switched on nothing offers it");
});
test("linked cluster uses state.machine for local machine/harness actions and queries typed resources beyond 50 rows", async () => {
  const seenUrls = [];
  globalThis.fetch = async (address) => {
    seenUrls.push(address);
    const name = /^\/api\/(\w+)/.exec(address)?.[1];
    return Response.json(ANSWERS[name] ?? { error: "no such list" }, { status: name in ANSWERS ? 200 : 404 });
  };
  Object.assign(state, { machine: "macmini", seq: state.seq + 1 });
  ANSWERS.resources = { rows: [machine("macmini", { node: "macmini" }), machine("mbp", { node: "mbp" }), { id: "macmini/one", node: "macmini", kind: "account", person: "user", windows: [{ name: "5h", used: 0.4, resets: Date.now() + HOUR }] }] };
  ANSWERS.harnesses = [{ id: "pi", name: "Pi", machine: "macmini", state: "good", tried: [{ step: "start", ok: true }] }, { id: "pi", name: "Pi", machine: "mbp", state: "good", tried: [{ step: "start", ok: true }] }];
  const mPage = await drawn(machines);
  assert.deepEqual(acts(mPage), ["Take no new work"]);
  const cPage = await drawn(connect);
  const cRows = nodes(cPage).filter((one) => one.tag === "tr").slice(1);
  assert.deepEqual(cRows.map((row) => acts(row)), [["Try it"], []]);
  assert.ok(seenUrls.some(u => u.includes("/api/resources?") && u.includes("type=machine") && u.includes("limit=200")));
  Object.assign(state, { machine: undefined });
});
