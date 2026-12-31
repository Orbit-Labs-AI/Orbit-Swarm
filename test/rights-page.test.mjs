import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, speak, wordsIn } from "./browser.mjs";
import { kernel } from "./kernel.mjs";
import { access } from "../core/rights.mjs";

const heard = {};
globalThis.addEventListener = (kind, hear) => { (heard[kind] ??= []).push(hear); };
const gone = () => { for (const hear of heard.hashchange) hear({}); };
const { change, RIGHTS, rightIn } = await import("../web/rights.js"), { answerForm, choicesOf, headingOf, saidIn } = await import("../web/answer.js"), { sureWindow } = await import("../web/deeds.js"), { inviteWindow } = await import("../web/members.js"), { mayAct, verbs } = await import("../web/act.js"), { bar } = await import("../web/bar.js"), { consequences, nameOf } = await import("../web/right-cell.js"), { team } = await import("../web/team.js"), { state } = await import("../web/store.js");
const chance = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test("W16 the page reckons a right as the hub does, whatever was given where", (t) => {
  const hub = kernel(t), rnd = chance(2027), pick = (list) => list[Math.floor(rnd() * list.length)], zones = [];
  hub.now = () => 1000;
  for (let i = 0; i < 40; i++) { const parent = zones.length && rnd() < 0.75 ? pick(zones) : null, id = parent && rnd() < 0.5 ? parent + ".z" + i : "z" + i; hub.tables.zone.add({ id, title: id, parent, isolated: rnd() < 0.2 ? 1 : 0, opened: 1 }); zones.push(id); }
  const zoneAt = (id) => { const row = hub.tables.zone.get(id); return row && { ...row, parent: row.parent ?? undefined }; };
  for (let round = 0; round < 60; round++) {
    const person = "p" + round, grants = ["*", ...zones].filter(() => rnd() < 0.12).map((zone) => ({ zone, right: RIGHTS[1 + Math.floor(rnd() * 5)] }));
    hub.tables.person.add({ id: person, title: person, state: "open", by: "user", at: 1, salt: "s" });
    for (const { zone, right } of grants) hub.tables.granted.add({ person, zone, level: RIGHTS.indexOf(right), by: "user", at: 1 });
    const { reach, global } = access(hub, { person, name: person, role: "member", trust: "member", proof: "device" });
    assert.deepEqual(["*", ...zones].map((id) => rightIn(id, grants, zoneAt).level), [global, ...zones.map((id) => reach.get(id) ?? 0)], person + " " + JSON.stringify(grants));
  }
});

test("S3-08 a member sees who runs the board, by his name or by what he is, never by the word of the machine", () => {
  assert.deepEqual([{ id: "user", title: "user" }, { id: "user", title: "Nora" }, { id: "mara", title: "mara" }, { id: "user", isMe: true }].map(nameOf), ["The board's owner", "Nora", "mara", "You"]);
});

const ZONES = [["core", {}], ["core.store", { parent: "core" }], ["core.store.disk", { parent: "core.store" }], ["core.keys", { parent: "core", isolated: true }], ["docs", {}]].map(([id, more]) => ({ id, title: id, state: "open", all: { open: 1, done: 1 }, ...more }));
let ANSWERS, later = 0;
const clock = Date.now;
Date.now = () => clock() + later; // each case comes a minute later, so that the page asks anew and doesn't keep the answers of the one before
beforeEach(() => {
  later += 60_000;
  speak("en");
  ANSWERS = { zones: ZONES, pyramid: [], person: { devices: [{ id: "ana.desk", kind: "node", state: "open" }] }, invites: { rows: [] },
    people: { rows: [{ id: "bob", title: "Bob", state: "cut", grants: [] }, { id: "ana", title: "Ana", state: "open", deviceCount: 1, grants: [{ zone: "core", right: "work" }] }, { id: "guest", state: "open", grants: [{ zone: "docs", right: "see" }] }] } };
  globalThis.fetch = async (address) => { const name = /^\/api\/(\w+)/.exec(address)?.[1]; return Response.json(ANSWERS[name] ?? { error: "no such list" }, { status: name in ANSWERS ? 200 : 404 }); };
  Object.assign(state, { ready: true, sessions: new Map(), zones: new Map(ZONES.map((one) => [one.id, one])), owner: true, who: { person: "user", rights: { "*": 5 } }, seq: (state.seq ?? 0) + 1 });
  for (const [name, right] of [["member.grant", "admin"], ["member.deny", "admin"], ["member.cut", "own"], ["member.invite", "own"], ["member.allow", "own"], ["member.request", "see"]]) verbs.set(name, { name, right, args: [] });
});
async function drawn(params) { team(params); await new Promise((done) => setTimeout(done, 5)); const page = team(params); await new Promise((done) => setTimeout(done, 5)); return [page, team(params)].at(-1); }
const cells = (page) => nodes(page).filter((one) => /^right(?: none)?$/.test(one.props?.class ?? "")), buttons = (page) => nodes(page).filter((one) => one.tag === "button").map((one) => wordsIn(one).trim());

test("W16 before a right changes the page says what somebody gets, what he loses and where else it holds", () => {
  const ana = { id: "ana", title: "Ana", grants: [{ zone: "core", right: "work" }] }, facts = (zone, right, who = ana) => consequences({ person: who, zone }, right).facts;
  assert.deepEqual(facts("core", "lead"), ["Ana can then assign and pause work and accept results.", "core.store, core.store.disk change along with it."], "the isolated zone below keeps what it had");
  assert.deepEqual(facts("core", "see"), ["Ana can no longer take tasks, change files and run checks.", "Ana can no longer write messages there and propose files.", "core.store, core.store.disk change along with it."]);
  assert.deepEqual(facts("core", "none"), ["Ana no longer knows that it exists.", "core.store, core.store.disk change along with it."]);
  assert.deepEqual(facts("docs", "see"), ["Ana can then read its tasks, messages and files."]);
  assert.match(facts("core", "none", { ...ana, isMe: true }).at(-1), /your own right/);
  assert.deepEqual(change("core.store", "see", ana.grants, ["core", "core.store"], (id) => state.zones.get(id)), { was: 3, will: 3, along: [] }, "less than what comes from above changes nothing");
  speak("zh");
  assert.deepEqual(facts("core", "lead"), ["Ana可以分派和暂停工作、验收结果。", "core.store、core.store.disk随之改变。"]);
});
test("W16 the owner sees what each may do in every zone and changes it there; whoever was cut off is gone", async () => {
  const page = await drawn({ show: "zones" }), rows = nodes(page).filter((one) => one.tag === "tr").map(wordsIn);
  assert.match(rows[0], /You.*Ana.*Guests/);
  assert.doesNotMatch(rows[0], /Bob/);
  assert.match(rows.find((row) => /core\.store /.test(row)), /works inherited/);
  assert.match(rows.find((row) => /core\.keys/.test(row)), /manages.*sees nothing.*sees nothing/);
  assert.deepEqual(cells(page).map((one) => one.tag), ZONES.toSorted((a, b) => (a.id < b.id ? -1 : 1)).flatMap(({ isolated }) => ["span", "button", isolated ? "span" : "button"]), "nobody changes the owner, and guests never see an isolated zone");
  assert.match(wordsIn(page), /2 members and guests/);
});
test("W10 an agent stands in every zone in which he holds a post, not where his session began", async () => {
  const posts = [{ zone: "docs", role: "verify", state: "held" }, { zone: "core.store", role: "coord", state: "held" }, { zone: "core", role: "build", state: "asked" }]; // they come with the session itself, so that a move is there at once
  state.sessions = new Map([["ada", { name: "ada", role: "build", zone: "core", model: "astra", posts }]]);
  ANSWERS.people = { rows: [] };
  const rows = nodes(await drawn({ show: "zones" })).filter((one) => one.tag === "tr").slice(1), at = (id) => rows.find((row) => row.props.key === id), shapes = (id) => nodes(at(id)).filter((one) => /^family/.test(one.props?.class ?? "")).length;
  assert.match(wordsIn(at("core.store")), /ada/);
  assert.deepEqual(["core", "docs"].map(shapes), [0, 1]);
});
test("W16 a member reads the rights that he sees, and finds nothing to press but his own devices and the way to ask for more", async () => {
  Object.assign(state, { owner: undefined, who: { person: "ana", rights: { core: 3, "core.store": 3 } } });
  const page = await drawn({ show: "members" }), said = wordsIn(page);
  assert.match(said, /You .*works core.*on 1 device/);
  assert.match(said, /Your devices .*Add a device .*desk .*Remove .*Your rights .*core .*works, Can also take tasks, change files and run checks\. Ask for more/);
  assert.doesNotMatch(said, /Who wants to come in|sees nothing/);
  assert.ok(!buttons(page).some((words) => /^Remove ./.test(words)));
  assert.deepEqual(cells(await drawn({ show: "zones" })).filter((one) => one.tag === "button"), []);
});
test("W16 whoever is alone sees his zones without rights, and in one more view his devices and how to invite somebody", async () => {
  ANSWERS.people = { rows: [] };
  const page = await drawn({ show: "zones" });
  assert.deepEqual(cells(page), []);
  assert.match(wordsIn(page), /How far/);
  assert.ok(!buttons(page).includes("Invite"));
  assert.ok(buttons(await drawn({ show: "members" })).some((words) => /Invite/.test(words)));
});
test("S3-06 a member who sees nobody else still finds his devices and his rights, and none to ask for where he has them all", async () => {
  ANSWERS.people = { rows: [{ id: "mara", title: "Mara", state: "open", deviceCount: 1, grants: [{ zone: "core", right: "work" }, { zone: "docs", right: "see" }] }] };
  Object.assign(state, { owner: undefined, who: { person: "mara", rights: { "*": 0, core: 3, docs: 1 } }, zones: new Map([["core", ZONES.find(({ id }) => id === "core")], ["docs", ZONES.find(({ id }) => id === "docs")]]) });
  const page = await drawn({ show: "members" });
  assert.match(wordsIn(page), /Members and devices 1 .*You .*works core .*sees docs .*Your devices .*Your rights 2/);
  state.who.rights = { "*": 0, core: 3 };
  assert.equal(buttons(page).filter((words) => words === "Ask for more").length, 2);
});
test("S3-09 nobody is invited into the whole swarm by not choosing: a zone has to be named, and the whole stands last with what it means", async () => {
  const { inviteWindow } = await import("../web/members.js"), open = async () => { nodes(await drawn({ show: "members" })).find((one) => one.tag === "button" && wordsIn(one).trim() === "Invite").props.onclick(); return inviteWindow(); }, send = (page) => nodes(page).find((one) => one.tag === "form").props.onsubmit({ preventDefault() {} });
  globalThis.requestAnimationFrame ??= () => {};
  assert.match(wordsIn(await open()), /Zone Zone Choose a zone Choose a zone .*core\.store .*the whole swarm Every zone, also those that open later/);
  await send(inviteWindow());
  assert.match(wordsIn(inviteWindow()), /Choose the zone that the invitation is for\./);
  location.search = "?zone=docs";
  assert.match(wordsIn(await open()), /Zone Zone docs /, "what one looks at is there beforehand");
  location.search = "";
  Object.assign(state, { owner: undefined, who: { person: "ana", rights: { "*": 0, core: 5 } }, zones: new Map([["core", ZONES.find(({ id }) => id === "core")]]) });
  assert.match(wordsIn(await open()), /Zone Zone core core /, "and so is the only one that there is");
  assert.doesNotMatch(wordsIn(inviteWindow()), /whole swarm/);
});
test("M1.4 an administrator sees a View as entry on Members and preview mode renders a read-only banner with Exit preview", async () => {
  const membersPage = await drawn({ show: "members" });
  assert.ok(buttons(membersPage).some((words) => /View as Ana/.test(words)));
  Object.assign(state, { owner: undefined, who: { person: "ana", as: "ana", rights: { core: 3 } } });
  assert.equal(mayAct(), false);
  const previewMembers = await drawn({ show: "members" });
  assert.ok(!buttons(previewMembers).some((words) => /View as/.test(words)));
  const banner = bar();
  assert.match(wordsIn(banner), /Viewing as ana \(read-only\)\..*Exit preview/);
});

test("S6-03 whoever is removed is told why if somebody writes it, inviting has a way out, and another page puts the question away", async () => {
  const page = await drawn({ show: "members" }), press = (name) => nodes(page).find((one) => one.tag === "button" && wordsIn(one).trim() === name).props.onclick(), words = () => wordsIn(sureWindow());
  press("Remove Ana");
  await new Promise((done) => setTimeout(done, 5));
  assert.match(words(), /Remove Ana.*Reason, which Ana reads.*Cancel/);
  gone();
  assert.equal(words(), "");
  press("Invite");
  assert.match(wordsIn(inviteWindow()), /Invite somebody.*Invite Cancel/);
});

test("S6-05 a request for a right reads in the language of the page and with the names that a person knows, however the hub wrote it", () => {
  const notice = { id: 5, by: "hub", type: "access", form: "decide", zone: "core", title: "ana asks for lead in core", why: "Decide whether ana may hold lead in core.", data: { who: "ana", right: "lead", level: 4 }, options: [{ key: "allow", text: "Grant lead in core to ana" }, { key: "refuse", text: "Refuse this request" }] };
  state.zones.set("core", { ...state.zones.get("core"), title: "Harbour" });
  const read = () => [headingOf(notice), saidIn(notice, "why"), ...choicesOf(notice).map(({ text }) => text)].join(" | ");
  assert.equal(read(), "ana asks for the right “leads” in Harbour | With it ana can assign and pause work and accept results. | Allow it | Don't allow it");
  speak("zh");
  assert.equal(read(), "ana申请Harbour的“主持”权限 | 获准后，ana可以分派和暂停工作、验收结果。 | 允许 | 不允许");
  assert.equal(headingOf({ id: 6, by: "hub", type: "news", form: "read", title: "Isolated zone core has no active coordinator" }), "隔离分区Harbour当前没有活跃协调员");
  assert.equal(headingOf({ id: 7, by: "hub", type: "finished", form: "review", title: "Review Add a percent formatter helper." }), "请验收 Add a percent formatter helper.");
  speak("en");
  assert.equal(headingOf({ id: 8, by: "hub", type: "finished", form: "review", title: "请验收把地图比例尺放大一倍。" }), "Review 把地图比例尺放大一倍。");
});

test("#36951 repair notices render steps without undefined or empty Expect/If-not and localize titles, bodies and row.what cleanly in EN and ZH", () => {
  verbs.set("settle", { name: "settle", kind: "verb", right: "work", args: [] });
  state.owner = true;
  state.who = { person: "ada", rights: { "*": 9 } };
  const repairNotice = {
    id: 41, by: "hub", type: "repair", form: "act", state: "open", rev: 1, zone: "core", may: ["done", "cant"],
    title: "检查未通过：Keep the index right",
    why: "检查未通过：Keep the index right（Kimi 在 41 秒后发现“Keep the index right”未通过检查，正在排查），当前未登录任何 Agent 程序，无法自动修复，请自行排查或运行 swarm connect 接入。",
    repair: {
      action: "noAgent", code: "unknown",
      titleEn: "A check failed: Keep the index right",
      titleZh: "检查未通过：Keep the index right",
      what: "Kimi found a failing check for “Keep the index right” after 41 s; the hub will investigate."
    },
    steps: [{
      n: 1,
      do: "处理完成后点击完成，或运行 swarm connect 接入 Agent 后重试。",
      en: "Confirm Done once resolved, or run swarm connect to sign in an agent program.",
      zh: "处理完成后点击完成，或运行 swarm connect 接入 Agent 后重试。"
    }]
  };

  // EN UI on a ZH board: clean English title, body, and step with zero Han characters or empty placeholders
  speak("en");
  assert.equal(headingOf(repairNotice), "A check failed: Keep the index right");
  const enWhy = saidIn(repairNotice, "why");
  assert.equal(enWhy, "A check failed: Keep the index right (Kimi found a failing check for “Keep the index right” after 41 s; the hub will investigate); no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.");
  assert.doesNotMatch(enWhy, /\p{Script=Han}/u);
  const enForm = wordsIn(answerForm(repairNotice));
  assert.match(enForm, /1\. Confirm Done once resolved, or run swarm connect to sign in an agent program\./);
  assert.doesNotMatch(enForm, /undefined|What you should see|If not/);
  assert.match(enForm, /I'm stuck here/);

  // ZH UI: translates row.what via log-words with zero raw English sentence inside Chinese parentheses
  speak("zh");
  assert.equal(headingOf(repairNotice), "检查未通过：Keep the index right");
  const zhWhy = saidIn(repairNotice, "why");
  assert.match(zhWhy, /检查未通过：Keep the index right（Kimi 在 41秒后发现“Keep the index right”未通过检查，正在排查），当前未登录任何 Agent 程序/);
  assert.doesNotMatch(zhWhy, /found a failing check|the hub will investigate/);
  const zhForm = wordsIn(answerForm(repairNotice));
  assert.match(zhForm, /1\u3000处理完成后点击完成，或运行 swarm connect 接入 Agent 后重试。/);
  assert.doesNotMatch(zhForm, /undefined|应看到|否则/);
  assert.match(zhForm, /这一步遇到问题/);

  // Raw string steps (legacy or direct array) render safely as do without "1. undefined" or empty Expect/If-not
  speak("en");
  const legacyStringSteps = { ...repairNotice, id: 42, repair: undefined, steps: ["Check the service and confirm Done."] };
  const legacyWords = wordsIn(answerForm(legacyStringSteps));
  assert.match(legacyWords, /1\. Check the service and confirm Done\./);
  assert.doesNotMatch(legacyWords, /undefined|What you should see|If not/);
  assert.match(legacyWords, /I'm stuck here/);

  // Full structured step keeps title, do, Expect and If-not
  const fullStep = {
    ...repairNotice, id: 43, by: "ada", repair: undefined,
    steps: [{ n: 1, title: "Renew TLS", do: "Run certbot renew", expect: "Certificate is valid", otherwise: "Check DNS records" }]
  };
  const fullWords = wordsIn(answerForm(fullStep));
  assert.match(fullWords, /1\. Renew TLS.*Run certbot renew.*What you should see\s+Certificate is valid.*If not\s+Check DNS records.*I'm stuck here/);

  // Request-based repair notice (lead) switches cleanly between EN and ZH
  const leadRepair = {
    id: 44, by: "hub", type: "repair", form: "act", state: "open", rev: 1, may: ["done", "cant"],
    title: "请让新的助手接任负责人", why: "负责人无法重新上线。",
    repair: { action: "lead", titleEn: "Please appoint a new lead", titleZh: "请让新的助手接任负责人", whyEn: "The lead could not reconnect.", whyZh: "负责人无法重新上线。" }
  };
  speak("en");
  assert.equal(headingOf(leadRepair), "Please appoint a new lead");
  assert.equal(saidIn(leadRepair, "why"), "The lead could not reconnect.");
  speak("zh");
  assert.equal(headingOf(leadRepair), "请让新的助手接任负责人");
  assert.equal(saidIn(leadRepair, "why"), "负责人无法重新上线。");
});
