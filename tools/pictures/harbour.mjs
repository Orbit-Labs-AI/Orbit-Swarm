// One working day on the harbour map, as all pictures tell it. The words come from harbour.en.mjs or harbour.zh.mjs; who does what, and when, stands here.
// It goes through the same doors as a real swarm, with a clock of its own: every picture shows the same Tuesday, ten past three.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chances } from "./chance.mjs";
import { answers } from "./terminal.mjs";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const NOW = Date.UTC(2026, 11, 15, 15, 10), BEGAN = NOW - 6.7 * HOUR;

const HARNESS = { opus: "claude", astra: "codex", neon: "pi", kimi: "pi", deepseek: "pi", helium: "pi" };
const PROGRAM = { claude: "Claude Code", codex: "Codex", pi: "Pi" };
const ACCOUNT = { opus: "anthropic-1/claude-opus-5-6", astra: "openai-1/gpt-6.3-astra", neon: "google-1/gemini-4-neon", kimi: "kimi-1/k3.2-flash", deepseek: "deepseek-1/deepseek-flash", helium: "google-1/gemini-helium" };
const REQUESTS = ["ashore", "quick", "clear"];
/** Module: its zone, the request and the point it serves. */
const MODULES = { ashore: ["paths", "ashore", 1], sailings: ["ferry", "ashore", 2], offline: ["app.offline", "ashore", 3], fast: ["speed", "quick", 1], trust: ["speed", "quick", 2], drawing: ["map", "clear", 1], find: ["app", "clear", 2], guide: ["words", "clear", 3] };
/** Modules that part a zone with the one before them, so that its work hangs together in more than one way and its galaxy has arms: zone, request, point, and their tasks. */
const PARTS = { barriers: ["paths", "ashore", 1, "kerbs", "doors", "toilets", "gates", "stairs", "bench"], shore: ["map", "clear", 1, "lights", "quays", "turn", "oneway", "order"], colors: ["map", "clear", 1, "sun", "night", "print"] };
/**
 * What is finished: each lane is a row of tasks one after the other, from BEGIN minutes before now. A task is [name, module, type, size, author, minutes], and "back" if its
 * first round is returned. Lanes run side by side.
 */
const LANES = [
  [388, ["tiles", "drawing", "build", "L", "astra", 47], ["zoom", "drawing", "fix", "S", "kimi", 26, "back"], ["contour", "drawing", "build", "M", "neon", 38], ["depth", "drawing", "build", "M", "astra", 52], ["pins", "drawing", "build", "S", "deepseek", 21], ["names", "drawing", "build", "M", "opus", 49]],
  [372, ["ramps", "ashore", "research", "S", "opus", 34], ["steps", "ashore", "build", "M", "neon", 51], ["gravel", "ashore", "build", "M", "astra", 44, "back"], ["sun", "drawing", "design", "M", "opus", 55]],
  [381, ["read", "sailings", "build", "M", "astra", 42], ["ends", "sailings", "build", "M", "opus", 48, "back"], ["clocks", "sailings", "fix", "S", "deepseek", 29], ["fares", "sailings", "docs", "S", "helium", 18], ["replay", "trust", "test", "M", "neon", 36]],
  [366, ["pack", "offline", "build", "L", "astra", 58], ["age", "offline", "build", "S", "kimi", 23], ["dots", "trust", "test", "M", "deepseek", 47], ["machines", "trust", "build", "M", "astra", 39], ["back", "find", "build", "S", "kimi", 27]],
  [377, ["list", "find", "design", "M", "opus", 45], ["typo", "find", "build", "M", "deepseek", 37, "back"], ["near", "find", "build", "S", "kimi", 24], ["big", "find", "design", "S", "opus", 31], ["kiosk", "find", "docs", "S", "helium", 19]],
  [359, ["signs", "guide", "docs", "S", "helium", 26], ["boarding", "guide", "docs", "M", "helium", 33], ["alt", "guide", "docs", "S", "kimi", 28], ["help", "guide", "docs", "S", "helium", 17], ["short", "guide", "docs", "M", "helium", 35]],
  [392, ["lights", "drawing", "build", "S", "deepseek", 24], ["quays", "drawing", "build", "M", "neon", 43], ["turn", "drawing", "build", "S", "kimi", 31], ["oneway", "drawing", "build", "M", "astra", 37], ["order", "drawing", "build", "M", "neon", 48], ["verify", "offline", "build", "S", "deepseek", 22]],
  [384, ["kerbs", "ashore", "research", "S", "kimi", 28], ["doors", "ashore", "build", "S", "deepseek", 21], ["toilets", "ashore", "build", "S", "kimi", 26], ["gates", "ashore", "build", "S", "neon", 33], ["stairs", "ashore", "build", "M", "astra", 41], ["crossing", "sailings", "build", "S", "deepseek", 19], ["holidays", "sailings", "build", "M", "neon", 30]],
  [390, ["berth", "sailings", "build", "S", "neon", 27], ["bikes", "sailings", "docs", "S", "helium", 16], ["local", "sailings", "build", "M", "astra", 40], ["forget", "offline", "build", "S", "kimi", 20], ["last", "offline", "build", "S", "deepseek", 25], ["link", "find", "build", "S", "kimi", 34], ["nothing", "find", "build", "S", "neon", 29]],
  [363, ["recent", "find", "build", "S", "deepseek", 23], ["number", "find", "build", "M", "astra", 45], ["ticket", "guide", "docs", "S", "helium", 21], ["glossary", "guide", "docs", "S", "helium", 24], ["large", "guide", "design", "M", "opus", 36], ["spoken", "guide", "docs", "M", "kimi", 38]],
  [354, ["method", "fast", "docs", "S", "helium", 19], ["folder", "trust", "build", "S", "kimi", 26], ["slow", "trust", "build", "S", "deepseek", 22], ["parts", "fast", "build", "M", "neon", 44], ["plant", "trust", "test", "M", "astra", 35], ["keep", "trust", "build", "S", "kimi", 24]],
  [369, ["measure", "fast", "research", "S", "neon", 31], ["both", "fast", "build", "L", "astra", 68], ["memory", "fast", "build", "M", "opus", 46], ["clock", "trust", "fix", "S", "deepseek", 25], ["drop", "fast", "build", "M", "neon", 41]]
];
/** What is under way: [name, module, type, size, author, begun, handed in]; both in minutes before now. */
const UNDERWAY = [["way", "ashore", "build", "L", "opus", 96, 12, "astra"], ["slope", "ashore", "build", "S", "opus", 34], ["changed", "sailings", "build", "M", "neon", 71, 6, "opus"], ["wind", "sailings", "build", "S", "deepseek", 41], ["delta", "offline", "build", "L", "astra", 58],
  ["plane", "offline", "test", "M", "kimi", 66, 9, "neon"], ["shortcuts", "fast", "build", "M", "neon", 23], ["shaky", "trust", "fix", "M", "astra", 52], ["night", "drawing", "design", "M", "opus", 29], ["voice", "find", "build", "M", "kimi", 37], ["chinese", "guide", "docs", "M", "helium", 31]];
/** What nobody has begun: [name, module, type, size, what it needs first]. */
const TO_COME = [["bench", "ashore", "build", "S"], ["lift", "ashore", "build", "S", "way"], ["detour", "ashore", "build", "M", "lift"], ["next", "sailings", "build", "S", "changed"], ["broken", "offline", "fix", "S"], ["room", "offline", "design", "S", "delta"], ["again", "fast", "research", "S", "shortcuts"], ["thumb", "find", "design", "M"], ["print", "drawing", "build", "S", "night"], ["match", "guide", "docs", "S", "chinese"]];
/** Whoever has a zone or the whole: name, zone, model. */
const LEADERS = [["pilot", "", "lead", "opus"], ["ada", "map", "coord", "opus"], ["ben", "ferry", "coord", "astra"], ["cora", "app", "coord", "opus"]];

/** Where each task stands at which minute, computed before anything is played. */
function plan() {
  const tasks = LANES.flatMap(([begin, ...row], lane) => {
    const testing = (i) => 5 + (lane + 2 * i) % 6, busy = row.reduce((sum, [, , , , , minutes, back], i) => sum + minutes + testing(i) * (back ? 2 : 1) + (back ? 14 : 0), 0);
    let at = begin;
    const pause = (begin - busy - 9 - 7 * lane % 31) / (row.length - 1); // so that each lane ends within the last half hour
    return row.map(([name, module, kind, size, model, minutes, back], i) => {
      const test = testing(i), one = { name, module, kind, size, model, begin: at, tester: model === "astra" ? "opus" : "astra", rounds: back ? [[at - minutes, at - minutes - test], [at - minutes - test - 14, at - minutes - 2 * test - 14]] : [[at - minutes, at - minutes - test]], after: row[i - 1]?.[0] };
      at = one.rounds.at(-1)[1] - Math.max(3, pause);
      return one;
    });
  });
  for (const [name, module, kind, size, model, begin, handed, tester] of UNDERWAY) tasks.push({ name, module, kind, size, model, begin, tester, rounds: handed ? [[handed]] : [] });
  for (const [name, module, kind, size, after] of TO_COME) tasks.push({ name, module, kind, size, after, rounds: [] });
  return tasks;
}

export const scene = (words) => async function play(hub, name, load) {
  const [{ addTask, move, close, handIn, judge }, { book }, { openZone }, { keep, write }, { noted }, { record }, { send }, asking, { unpack }, { probeFront }] = await Promise.all(["task", "usage", "zone", "context", "allowance", "machine", "message/send", "session/ask", "member/line", "watch/monitor"].map((part) => load("modules/" + part + ".mjs")));
  const { roll, pick } = chances(11), { human, member } = hub.modules, acts = [], ids = {}, by = {}, files = join(process.env.SWARM_ROOT, "files");
  const owner = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true };
  const agent = (who) => ({ ...hub.tables.session.get(by[who] ?? who), person: "user", trust: "swarm" });
  const say = (type, from, to, text, more = {}) => { const one = agent(from), readers = [to].flat().map((who) => by[who] ?? who); return hub.tx(() => send(hub, { type, text, to: readers.map((who) => "@" + who), zone: one.zone ?? hub.tables.session.get(readers[0])?.zone, from: one, ...more })); };
  const answer = (id, from, text, more) => hub.tx(() => send(hub, { type: "answer", re: id, text, from: agent(from), ...more }));
  let now = BEGAN;
  hub.now = () => now;
  hub.clock.pulse = () => {}; // the day passes within seconds, and the watch over the clock would call that a trouble
  hub.later("machine", 1e9, () => {}); hub.tx(() => hub.store.run("DELETE FROM sample")); // the machines of the story, not the one it is played on
  mkdirSync(files, { recursive: true });
  /** ACT happens AGO minutes before the picture is taken. */
  const at = (ago, act) => acts.push([ago, acts.length, act]);
  const said = (kind, one, data = {}, more = {}) => hub.emit("session." + kind, { ref: "session/" + one, zone: hub.tables.session.get(one).zone, by: "hub", data: { who: PROGRAM[hub.tables.session.get(one).harness], title: hub.tables.session.get(one).title, ...data }, ...more });
  const opens = (one, { role, zone, title, model, task, note, context = 6 }) => {
    hub.tables.session.add({ name: one, hub: hub.ledger?.name ?? "here", role, zone, title, model, task, note, harness: HARNESS[model], account: ACCOUNT[model], effort: "high", state: "working", since: now, moved: now, noted: {}, turns: 1, context });
    hub.tables.post.add({ session: one, zone: zone ?? "", role, state: "held", since: now, by: "hub" });
    said("opened", one); said("working", one);
  };
  const ends = (one) => { hub.tables.session.set(one, { state: "closed", ended: now, moved: now }); said("closed", one); };

  at(401, () => { for (const [name, value] of [["userLanguage", words.language], ["boardTitle", words.board.title], ["boardDescription", words.board.about]]) hub.setTo(name, value); });
  const setupHarnesses = (atTime) => {
    const steps = ["start", "message", "tool", "stop", "end", "resume", "recall"].map((step) => ({ step, ok: true, ms: Math.round(900 + 700 * roll()) }));
    for (const [id, version, models] of [
      ["claude", "2.1.358", ["Opus", "Haiku"]],
      ["codex", "0.180.0", ["GPT-6.3"]],
      ["pi", "1.12.0", ["Gemini 4", "Kimi", "DeepSeek"]],
      ["agy", "1.6.6", ["Gemini 4", "Helium"]],
      ["copilot", "1.0.129", ["GPT-4.1"]],
      ["dsh", "0.4.0-rc.2", ["DeepSeek"]],
      ["opencode", "2.7.0", ["DeepSeek", "Kimi"]],
      ["qwen", "0.35.1", ["Qwen"]],
      ["kimi", "2.12.0", ["Kimi"]],
      ["goose", "1.64.0", ["Claude"]]
    ]) hub.tables.harness.put({ id, use: 1, checked: atTime, version, state: "good", good: { version }, accounts: [{ id: "1" }], models: models.map((name) => ({ id: name, name })), proof: { live: true, steps } });
    for (const [id, cores, memory, disk, free] of [["here", 16, 64, 994, { cores: 6, memory: 21, disk: 412 }], ["mini", 10, 16, 460, { cores: 7, memory: 7, disk: 96 }]]) hub.tables.resource.put({ id, kind: "machine", person: "user", node: id, have: { cores, memory, disk }, has: ["git"], free, most: {}, load: {}, state: "ready", n: 1, seen: atTime });
  };
  at(400, () => {
    setupHarnesses(now);
    opens("pilot", { role: "lead", model: "opus", title: words.board.title, note: words.notes.lead, context: 12 });
    for (const [id, title] of Object.entries(words.zones)) openZone(hub, id, { title, auto: 0 }, "pilot");
    for (const [one, zone, role, model] of LEADERS.slice(1)) opens(one, { role, zone, model, title: words.zones[zone], note: words.notes[zone], context: 9 });
  });
  for (const [i, name] of REQUESTS.entries()) at(399 - i, () => { ids[name] = human.placeOrder(hub, { text: words.requests[name] }, owner).id; });
  const tasks = plan();
  at(396, () => {
    const module = (name, [zone, request, point]) => {
      const [title, why, ...done] = words.modules[name];
      if (hub.tables.task.get(ids[request]).state !== "doing") move(hub, ids[request], "doing", "pilot");
      ids["module " + name] = addTask(hub, { kind: "module", zone, title, why, parent: ids[request], state: "doing", spec: { covers: [String(point)], done, ...(name === "fast" && fastSpec(words)) } }, "pilot").id;
    };
    for (const [name, of] of Object.entries(MODULES)) module(name, of);
    for (const { name, module, kind, size, after } of tasks) {
      const [zone, , point] = MODULES[module], sheet = words.checks.sheet[name];
      const conditions = sheet && [{ name: "unit", by: "command", text: words.checks.unit, command: "node --test " + zone, rule: "failed == 0", must: true, weight: 1 }, ...sheet.map((text, i) => ({ name: "view" + (i + 1), by: "agent", text, must: true, weight: 1 }))];
      ids[name] = addTask(hub, { kind, zone, size, title: words.tasks[name], why: words.modules[module][1], parent: ids["module " + module], priority: 2, spec: { covers: [String(point)], ...(module === "fast" && { limits: { once: true } }), ...(conditions ? { sheet: { pass: "must", until: null, wants: [], conditions } } : { done: [words.modules[module][2 + (size === "S" ? 1 : 0)] ?? words.modules[module][2]].filter(Boolean) }) }, needs: after ? [{ needs: ids[after] }] : [] }, "pilot").id;
    }
    for (const [name, [zone, request, point, ...own]] of Object.entries(PARTS)) { // after the tasks, so that these keep their numbers
      module(name, [zone, request, point]);
      for (const one of own) hub.tables.task.set(ids[one], { parent: ids["module " + name] });
    }
  });
  /** The name a hub gives: zone, task and harness, with a number behind it if somebody has it. */
  function named(name, model) {
    const { zone, number } = hub.tables.task.get(ids[name]), plain = [zone, "t" + number, HARNESS[model]].join("-");
    let one = plain;
    for (let n = 2; hub.tables.session.get(one); n++) one = plain + "-" + n;
    return one;
  }
  for (const task of tasks) if (task.begin) works(task);
  function works({ name, module, model, begin, rounds, tester, kind }) {
    const [zone] = MODULES[module], title = words.tasks[name], notes = words.hand[name] ?? words.hand.any;
    at(begin, () => {
      by[name] = named(name, model);
      opens(by[name], { role: kind === "test" ? "verify" : kind, zone, title, model, task: ids[name], note: words.notes[name] ?? title });
      move(hub, ids[name], "doing", "hub", { owner: by[name] });
    });
    for (const [i, [handed, judged]] of rounds.entries()) {
      let test;
      at(handed, () => { test = named(name, tester); move(hub, ids[name], "verify", by[name], { text: words.hand[name]?.[i] ?? pick(notes), story: "task.handed" }); hub.tables.session.set(by[name], { state: "idle", moved: now }); opens(test, { role: "verify", zone, title, model: tester, task: ids[name], note: title }); });
      if (judged === undefined) continue;
      const isLast = i === rounds.length - 1;
      at(judged + 1.5, () => runs(name, test, isLast));
      at(judged, () => {
        const why = words.returned[name], round = hub.tables.task.get(ids[name]).round ?? 1;
        if (isLast) { close(hub, ids[name], "enough", { met: true, score: 1, unit: { is: true, code: 0, passed: 36, failed: 0 }, view1: { is: true, text: words.checks.found[name]?.[0] }, view2: { is: true, text: words.checks.found[name]?.[1] } }, [], { by: test }); if (hub.tables.task.get(ids[name]).state === "verify") move(hub, ids[name], "landing", test, { met: true, score: 1 }); }
        else { close(hub, ids[name], "again", { met: false, score: 0.5, unit: { is: true, code: 0 }, view1: { is: false }, view2: { is: true } }, [why], { by: test }); if (hub.tables.task.get(ids[name]).state !== "doing") move(hub, ids[name], "doing", test, { owner: by[name], round: round + 1, tries: 1, text: why, story: "task.returned" }); hub.tables.session.set(by[name], { state: "working", moved: now }); }
        ends(test);
      });
      if (isLast) at(judged - 2, () => { if (hub.tables.task.get(ids[name]).state !== "done") move(hub, ids[name], "done", "hub"); ends(by[name]); });
    }
  }
  /** The tests of a task ran on one of the two machines. */
  function runs(name, who, passes) {
    const task = hub.tables.task.get(ids[name]), zone = task.zone.split(".")[0], passed = words.checks.sheet[name] ? 36 : 18 + Math.floor(roll() * 60), failed = passes ? 0 : 1 + Math.floor(roll() * 2), seconds = 6 + roll() * 50;
    const id = hub.tables.run.add({ at: now, command: "node --test " + zone, label: words.runs[zone] ?? words.checks.unit, machine: roll() < 0.4 ? "mini" : "here", weight: 1, task: task.id, zone: task.zone, session: who, state: failed ? "failed" : "passed", code: failed ? 1 : 0, seconds, passed, failed, skipped: 0 });
    hub.emit("run." + (failed ? "failed" : "passed"), { ref: "run/" + id, zone: task.zone, by: who, level: failed ? 1 : 0, data: { task: task.id, title: task.title, who, time: Math.round(seconds) + " s", say: failed ? "{who} found a failing check for “{title}” after {time}; the hub will investigate." : "{who} checked “{title}” in {time}; it passed." } });
  }

  // One module is worked on again and again until a figure is good enough: two of its rounds are over
  for (const [i, [ago, p95, cost]] of [[205, 410, 5.1], [68, 230, 6.7]].entries()) at(ago, () => {
    const id = ids["module fast"];
    move(hub, id, "verify", "pilot");
    close(hub, id, "again", { met: false, score: (2 + i) / 4, cost, unit: { is: true, code: 0 }, speed: { is: false, p95 }, memory: { is: i > 0 } }, ["speed: p95 is " + p95 + " ms"], { by: "pilot" });
  });

  const { talk, asks } = words;
  /** Whoever is at work and isn't testing just now, those of ZONE first. */
  const crew = (zone) => hub.tables.session.all("WHERE ended IS NULL AND role NOT IN ('verify', 'lead') AND name != 'cora' ORDER BY zone = ? AND role != 'coord' DESC, since, name", zone ?? "").map((one) => one.name);
  const asked = (ago, zone, to, [type, text, reply]) => { let id; at(ago, () => { id = say(type, crew(zone)[0], to, text).id; }); at(ago - 3, () => answer(id, to, reply)); };
  asked(352, "ferry", "pilot", talk.midnight);
  asked(309, "paths", "ada", talk.ground);
  at(262, () => { ids.store = say("vote", "cora", crew().slice(0, 7), talk.store.text, { data: { options: talk.store.options } }).id; });
  at(259, () => { for (const [i, who] of crew().slice(0, talk.store.votes.length).entries()) { const [choice, why] = talk.store.votes[i]; answer(ids.store, who, why, { choice }); } });
  at(204, () => say("announcement", "pilot", "app/*", talk.friday, { zone: "app", due: "3d" }));
  at(126, () => { ids.walk = say("relay", "pilot", ["ada", "ben", "cora"], talk.walk.text).id; });
  for (const [i, who] of ["ada", "ben", "cora"].entries()) at(121 - 4 * i, () => answer(ids.walk, who, talk.walk.steps[i]));
  at(57, () => { ids.split = say("dialogue", "cora", "delta", talk.split.text, { data: { rounds: 6 } }).id; });
  at(54, () => answer(ids.split, "delta", talk.split.turns[1]));
  at(49, () => { const { number } = hub.tables.task.get(ids.way); ids.lifts = say("question", "way", "pilot", talk.lift[0], { every: "30m", until: "T" + number + ".state == 'done'", most: 8 }).id; });
  at(46, () => { for (const { id } of hub.store.all("SELECT id FROM message WHERE id > ? AND text = ?", ids.lifts, talk.lift[0])) answer(id, "pilot", talk.lift[1]); });
  at(24, () => say("note", "ben", "cora", talk.field));
  at(16, () => say("note", "ada", "voice", talk.ready));
  at(7, () => say("note", "delta", "cora", talk.thanks));

  const raise = (ago, from, given) => at(ago, () => { ids[given.key] = human.raise(hub, { zone: agent(from).zone, silence: "wait", ...given }, agent(from)).id; });
  at(300, () => { const { id } = human.raise(hub, { type: "question", zone: "ferry", about: ["point/" + ids.ashore + "/2"], silence: "wait", ...asks.fridays }, agent("ben")); ids.fridays = id; });
  at(288, () => human.settleNotice(hub, ids.fridays, { rev: 1, answer: "yes" }, owner));
  at(61, () => { ids["lift?"] = human.raise(hub, { type: "question", zone: "paths", for: [ids.lift, ids.detour], silence: "around", due: "6h", ...asks.lift }, agent("pilot")).id; });
  raise(66, "pilot", { key: "news", type: "news", form: "read", ...asks.news });
  at(43, () => human.raise(hub, { type: "signin", zone: "speed", data: { account: "openai-1", machine: "mini", command: "codex login" }, title: asks.signin.title, why: asks.signin.why, steps: asks.signin.steps.map(([title, does, command, expect, otherwise], i) => ({ n: i + 1, title, do: does, ...(command && { command }), expect, otherwise })) }));
  at(27, () => say("approval", "wind", "user", asks.delete.text, { to: ["@user"], due: "3h", recommend: "yes", because: asks.delete.because }));
  at(9, () => {
    hub.tables.session.set(by.shaky, { state: "blocked" });
    const row = hub.tables.session.get(by.shaky), { id } = asking.ask(hub, row, { id: 1, tool: "shell", choices: ["once", "no"], detail: JSON.stringify({ executable: "/usr/local/bin/npm", argv: ["install", "pmtiles@4"], workspace: "/work/harbour-map", options: {}, shell: false }) });
    ids["permission?"] = asking.raisePermission(hub, row, id)?.id;
  });

  const { timetable, ...papers } = words.files, place = "ferry:/timetable.md";
  for (const [ago, who, one, two, base] of [[318, "ben", 0, 0], [246, "pilot", 0, 1, 1], [171, "ben", 1, 0, 1], [98, "pilot", 2, 0, 1]]) at(ago, async () => {
    const i = [318, 246, 171, 98].indexOf(ago);
    await write(hub, { path: place, type: "plan", title: timetable.title, text: timetable.body(timetable.who[one], timetable.when[two]), base, why: timetable.by[i] }, agent(who));
  });
  for (const [ago, key, who, zone, kind] of [[330, "ramps", "ramps", "paths", "report"], [252, "decision", "cora", "app.offline", "decision"], [233, "boarding", "boarding", "words", "doc"], [66, "speed", "memory", "speed", "report"]]) at(ago, () => {
    const { title, body } = papers[key], file = join(files, key + ".md"), one = hub.tables.session.get(by[who] ?? who);
    writeFileSync(file, body);
    keep(hub, { path: file, kind, title, session: one.name, zone, task: one.task ?? undefined }, one.name);
  });

  at(34, async () => { const { trouble } = words; await hub.do("trouble.add", { args: { what: trouble.what, class: "test", zone: "speed", task: "T" + hub.tables.task.get(ids.shaky).number } }, agent("shaky")); });
  const invite = (args) => hub.do("member.invite", { args }, owner);
  const joins = async (who, device, args) => { const { code } = await invite({ name: who, title: words.people[who], ...args }); hub.tx(() => member.joinDevice(hub, { code: unpack(code).secret, device, pin: who + "." + device })); };
  // The entrance for members stands open since the morning. Behind the address it names, it listens on this machine alone, and the look from outside is only told
  at(341, async () => { await hub.do("public.on", { args: { url: "wss://harbour.example.org/line", port: 0 } }, owner); });
  at(4, async () => { await probeFront(hub, { probeFn: async () => ({ ok: true }) }); });
  at(340, async () => { await joins("mara", "laptop", { zone: ["paths"], right: "work" }); await hub.do("member.grant", { args: { person: "mara", right: "say", zone: ["map"] } }, owner); await joins("theo", "desk", { zone: ["ferry"], right: "work" }); });
  at(330, () => hub.tables.device.add({ id: "user.phone", person: "user", kind: "page", state: "open", pin: "user.phone", at: NOW - 330 * MINUTE, seen: Math.floor(NOW / (24 * HOUR)), until: NOW + 720 * HOUR })); // the owner's own phone
  at(20, async () => { await invite({ name: "noor", title: words.people.noor, zone: ["words"], right: "say" }); });
  // What the server does by itself is done until the coming night
  at(1, async () => { await hub.do("server.backup", {}, owner); });
  at(0, () => hub.store.run("UPDATE housekeeping SET last_ok = ?, next_due = ?", NOW - HOUR, NOW + 12 * HOUR));

  // Every three minutes whoever works has used something, and every six the machines say how they are
  for (let ago = 396; ago >= 0; ago -= 3) at(ago, () => {
    for (const one of hub.tables.session.all("WHERE ended IS NULL AND state = 'working'")) {
      const price = { opus: 1, astra: 0.7, neon: 0.35, kimi: 0.12, deepseek: 0.05, helium: 0.06 }[one.model], lead = one.role === "lead" || one.role === "coord" ? 0.4 : 1;
      hub.tables.session.set(one.name, { context: Math.min(74, one.context + roll() * 2.4 * lead), turns: one.turns + 2, moved: now });
      book(hub, one, [{ at: now, account: one.account, input: 900 + Math.floor(roll() * 7000), output: 700 + Math.floor(roll() * 2600), read: Math.floor(60000 * roll()), write: Math.floor(3000 * roll()), cost: price * lead * (0.05 + roll() * 0.22), ms: 4000 + roll() * 30000 }]);
    }
    hub.store.run("UPDATE receipt SET handed = coalesce(handed, ?), read = coalesce(read, ?) WHERE read IS NULL AND reader != 'user'", now, now);
    if (ago % 6) return;
    const wave = Math.sin(ago / 47);
    record(hub, "here", { cpu: 44 + 22 * wave + 7 * roll(), cores: 16, load: 9 + 5 * wave, free: 24 - 8 * wave, memory: 64, pressure: 1, disk: 412 });
    record(hub, "mini", { cpu: 31 - 16 * wave + 6 * roll(), cores: 10, load: 4 - 2 * wave, free: 7 + 2 * wave, memory: 16, pressure: 1, disk: 96 });
  });

  at(0, () => {
    for (const [account, used, hours] of [["anthropic-1", 0.58, 2.4], ["openai-1", 0.71, 1.2], ["google-1", 0.26, 3.6], ["kimi-1", 0.09, 20]]) noted(hub, account, [{ window: "5h", used, resets: NOW + hours * HOUR }, { window: "week", used: used * 0.6, resets: NOW + 62 * HOUR }]);
    setupHarnesses(NOW - 12 * MINUTE);
    for (const id of ["here", "mini"]) hub.tables.resource.set(id, { seen: NOW });
    hub.live.queue = new Map(); hub.touch("queue/now");
    human.recordPersonLook(hub, "user", { at: NOW - 1.1 * HOUR });
  });

  const calm = async (act) => { for (;;) { await hub.live.far?.fence?.promise; try { return await act(); } catch (error) { if (error.status !== 503) throw error; } } };
  acts.sort(([a, i], [b, j]) => b - a || i - j);
  for (const [ago, , act] of acts) {
    now = Math.max(now, Math.round(NOW - ago * MINUTE));
    await calm(async () => act.constructor.name === "AsyncFunction" ? act() : hub.tx(act));
  }
  hub.now = () => NOW;
  const terminal = await answers(hub, load, owner, ["swarm task show T" + hub.tables.task.get(ids.ends).number, "swarm message show " + ids.store]);
  hub.clock.close(); hub.clock.later = () => {}; // time stands still from here on
  return { terminal, ...ids, ...Object.fromEntries(Object.entries(by).map(([name, one]) => ["at " + name, one])) };
};

/** The conditions of the module that goes round. */
const fastSpec = (words) => ({ limits: { until: "speed.p95 < 200ms", most: 4, budget: { cost: 30 } }, sheet: { pass: "must", until: "speed.p95 < 200ms", wants: [], conditions: [{ name: "unit", by: "command", text: words.checks.unit, command: "node --test speed", rule: "failed == 0", must: true, weight: 1 }, { name: "speed", by: "command", text: words.checks.fast.speed, command: "node measure.mjs", rule: "p95 < 200ms", must: true, weight: 2 }, { name: "memory", by: "command", text: words.checks.fast.memory, command: "node measure.mjs --memory", rule: "mb < 120", must: true, weight: 1 }] } });
