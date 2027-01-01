import { createHmac, hash, randomBytes, randomUUID } from "node:crypto";
import { clock } from "../../core/text.mjs";
import { fail } from "../../core/answer.mjs";
import { AGENTS, HOME, ROOT, TMP } from "../../core/paths.mjs";
import { mask } from "../../core/scrub.mjs";
import { addKey, dropKey, listKeys } from "../../host/key.mjs";
import * as harness from "../../harness/index.mjs";
import { access, allows, need, localOwner } from "../../core/rights.mjs";
import { describeAsk, drop, retirePermission } from "./ask.mjs";
import { reopen } from "./care.mjs";
import { runtime } from "./runtime.mjs";
import { tryHarness } from "./trial.mjs";
import { visit, register, back } from "./visit.mjs";
import { enter, leave, terminal } from "./own.mjs";
import { pageSize } from "../view.mjs";
import { boundaryOf } from "../zone.mjs";
import { saveSession } from "../task/save.mjs";
import { previewHalt } from "../human/halt-scope.mjs";

export function spoken(hub, s, { since, after, size }, { owner, caller } = {}) {
  const limit = pageSize(size, 200, 200);
  const past = after ?? 0;
  const order = since != null || after != null ? "ASC" : "DESC";
  const rows = hub.store.all(`SELECT id,zone,at,kind,text,ok,ms FROM spoken
    WHERE session=? AND at>=? AND id>? ORDER BY id ${order} LIMIT ?`, s.name, since ?? 0, past, limit);
  if (order === "DESC") rows.reverse();
  const redactPaths = text => {
    if (typeof text !== "string") return text;
    let out = mask(text);
    const prefixes = [s.dir, s.cwd, AGENTS, TMP, ROOT, HOME].filter(Boolean).sort((a, b) => b.length - a.length);
    for (const prefix of prefixes) {
      if (!out.includes(prefix)) continue;
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped + String.raw`(?:/[^\s"'<>|,;)\]}]+)?`, "g"), "<local-path>");
    }
    out = out.replace(/\/(?:Users|home|private\/tmp|var\/folders)\/[^\s"'<>|,;)\]}]+/g, "<local-path>");
    return out;
  };
  const visible = owner ? rows : rows.filter(r => !r.zone || r.zone === s.zone || caller && allows(access(hub, caller), "work", r.zone));
  const facts = visible.map(({ at, kind, text, ok, ms }) => ({
    at, kind, text: owner ? text : redactPaths(text), ok, ms
  }));
  return { last: rows.at(-1)?.id ?? after ?? null, facts };
}

const namesOf = value => Array.isArray(value) ? value : value.split(/[\s,]+/);
function session(hub, name) {
  const id = typeof name === "string" ? name.replace(/^@/, "") : name;
  const s = hub.tables.session.get(id);
  if (!s) fail("missing", "there is no such session");
  return s;
}

const started = ({ name, harness, model, effort }) => ({ name, harness, model, effort });

export const callerSession = (hub, who) => who.name === who.person ? undefined : hub.tables.session.get(who.name);

function ownSession(hub, caller, s, { self = false } = {}) {
  const a = access(hub, caller), owner = s.person || "user";
  if (a.human) return need(hub, caller, "own", { ...s, person: owner });
  if (self && caller.name === s.name && (caller.person ?? "user") === owner) return;
  if ((caller.person ?? "user") === owner && allows(a, "lead", s.zone ?? "*")) return;
  fail("right", "only its owner can do this");
}

function start(hub, args, caller) {
  const parent = callerSession(hub, caller);
  const { text, name, task, model, harness, trust, title } = args;
  if (!text && !args.after) fail("usage", "describe what the agent should do");
  const work = task && hub.modules.task.resolve(hub, task);
  const prior = args.after && session(hub, args.after);
  const zone = args.zone ?? work?.zone ?? prior?.zone ?? parent?.zone ?? caller.zone;
  if (work && work.zone !== zone) fail("place", "the task belongs to another zone");
  const role = args.role ?? prior?.role ?? (work?.state === "ready" ? work.kind === "request" ? "plan" : work.kind : "research");

  if (prior) {
    if (parent?.name !== prior.name) need(hub, caller, "lead", prior.zone ?? "*");
    ownSession(hub, caller, prior, { self: true });
    return started(hub.modules.session.succeed(hub, prior.name, { ...args, zone, caller, by: caller.name, key: caller.key ?? caller.once }));
  }
  const slot = work?.state === "ready" ? (work.kind === "request" ? "plan" : "work") : role === "plan" ? "plan" : role === "verify" ? "verify" : "work";
  const s = hub.modules.session.open(hub, { name, text, role, zone, title, task: work?.id ?? parent?.task, model, slot: work?.state === "ready" ? slot : undefined,
    harness: harness ?? parent?.harness, trust, parent: parent?.name, person: caller.person, key: caller.key ?? caller.once }, caller.name, caller);
  let epoch;
  if (work?.state === "ready") {
    epoch = hub.modules.task.give(hub, { task: work.id, what: slot, person: work.person }, { session: s.name });
    if (!s.end) {
      hub.store.run("UPDATE shift SET epoch=? WHERE session=? AND n=?", JSON.stringify(epoch), s.name, s.shift);
      const sh = hub.store.get("SELECT lease FROM shift WHERE session=? AND n=?", s.name, s.shift);
      if (sh?.lease) hub.tables.lease.set(sh.lease, { epoch });
    }
  }
  if (s.end && hub.modules.dispatch?.sendAgent) {
    const terms = hub.modules.resource.agentTerms(s, { slot });
    hub.modules.dispatch.sendAgent(hub, s, { ...terms, what: slot, zone: s.zone, task: epoch ? work.id : undefined, epoch: epoch ?? [1, 1] }, work ? [work.id] : []);
  }
  return started(s);
}

export function allow(hub, { name, ask, choice, why, permit: prior, fromNotice }, caller) {
  return hub.tx(() => {
    const { next, permit } = runtime(hub).answer(name, ask, choice, caller, { why, permit: prior });
    if (!fromNotice) retirePermission(hub, name, ask);
    hub.modules.session.change(hub, name, { ask: next, state: next ? "blocked" : "working" }, { by: caller.name });
    return { name, ask, choice, permit };
  });
}

async function waitForResult(hub, launched, caller) {
  const { name } = launched, waiting = Promise.withResolvers();
  const signal = AbortSignal.any([hub.signal, caller.signal, AbortSignal.timeout(540000)].filter(Boolean));
  const abort = () => waiting.reject(signal.reason);
  const inspect = () => {
    const s = hub.tables.session.get(name);
    if (!s || s.ended || s.state === "idle") waiting.resolve({ ...launched, result: s?.facts?.said ?? null });
    else if (s.state === "held" || s.after) waiting.reject(Error("the requested session is no longer active"));
  };
  const shifts = runtime(hub), parent = callerSession(hub, caller);
  const lease = parent && shifts.get({ session: parent.name, n: parent.shift })?.lease;
  const rest = lease && hub.modules.resource.rest(hub, lease);
  if (rest) shifts.resting.add(parent.name);
  const off = hub.listen(({ refs }) => { if (refs.has("session/" + name)) inspect(); });
  signal.addEventListener("abort", abort, { once: true });
  let done;
  try {
    signal.throwIfAborted();
    inspect();
    done = await waiting.promise;
  } finally {
    off();
    signal.removeEventListener("abort", abort);
    if (rest) {
      shifts.resting.delete(parent.name);
      if (!hub.closing && !hub.modules.resource.wake(hub, lease) && done) done.rested = true;
    }
  }
  return done;
}

function previewSessions(hub, names, action) {
  const facts = [], agents = [];
  for (const name of namesOf(names)) {
    const p = previewHalt(hub, "agent/" + name, { now: false });
    agents.push(...p.agents);
    for (const f of p.facts) if (!facts.includes(f)) facts.push(f);
  }
  facts.push(action === "close" ? "ends the session and gives open work back" : "pauses the session until resumed");
  return { preview: true, agents: [...new Set(agents)], facts, summary: facts.join("; "), say: facts.join("; ") };
}

function changeMany(hub, args, caller, action) {
  return namesOf(args.names).map(name => {
    const s = session(hub, name);
    if (s.origin !== "hub") fail("state", "only a managed session can be changed");
    if (caller.name === name && action === "close") fail("state", "cannot close your own session");
    need(hub, caller, "lead", s.zone ?? "*");
    if (action === "go") {
      ownSession(hub, caller, s);
      hub.modules.session.go(hub, name, args.say, args.more, caller);
    }
    else hub.modules.session[action](hub, name, args.why, caller.name);
    return name;
  });
}

async function closeAgents(hub, args, caller) {
  if (caller?.dry) return previewSessions(hub, args.names, "close");
  for (const name of namesOf(args.names)) {
    const s = session(hub, name);
    if (s.origin !== "hub") fail("state", "only a managed session can be changed");
    if (caller.name === name) fail("state", "cannot close your own session");
    need(hub, caller, "lead", s.zone ?? "*");
    await saveSession(hub, name);
  }
  const closed = caller.commit(() => changeMany(hub, args, caller, "close"));
  if (hub.rest) {
    const shifts = runtime(hub);
    for (const name of closed) {
      const s = hub.tables.session.get(name);
      const row = s && shifts.get({ session: name, n: s.shift });
      if (row && row.ended == null) await shifts.close({ session: name, n: s.shift }, args.why ?? "closed");
    }
  }
  return closed;
}

const terminalOnly = () => fail("place", "this command runs at the terminal, not on the hub");

function atSession(hub, { names, name }) {
  const writers = new Set(namesOf(names ?? name).map(n => session(hub, n).hub));
  if (writers.size !== 1) fail("place", "change sessions on one machine at a time");
  return writers.values().next().value;
}

function atStart(hub, { after, task, zone }, caller) {
  const place = zone ?? (task && hub.modules.task.resolve(hub, task)?.zone) ?? (after && session(hub, after).zone) ?? caller.zone;
  if (place) return hub.live.helm?.writer?.(place, hub.ledger.vector()) ?? hub.ledger.homeOf(place)?.hub;
  if (after) return session(hub, after).hub;
  return hub.ledger.name;
}

async function startCrossHome(hub, args, caller, prior, zone, role) {
  const parent = callerSession(hub, caller);
  if (parent?.name !== prior.name) need(hub, caller, "lead", prior.zone ?? "*");
  ownSession(hub, caller, prior, { self: true });
  const key = caller.key ?? caller.once ?? randomUUID();
  const callKey = caller.key ?? caller.once;
  const callDigest = callKey && hash("sha256", JSON.stringify({ after: prior.name, zone, role, text: args.text ?? null, title: args.title ?? null, name: args.name ?? null, harness: args.harness ?? null, model: args.model ?? null, trust: args.trust ?? null, effort: args.effort ?? null }));
  if (callKey) {
    const existing = hub.store.get("SELECT * FROM session_call WHERE caller=? AND key=?", caller.name, callKey);
    if (existing) {
      if (existing.digest !== callDigest) fail("again", "different order for this key");
      return { ...started(session(hub, existing.name)), again: true };
    }
  }
  if (prior.ended || prior.after || prior.held || prior.state === "visited") fail("state", "no live predecessor");
  if ((prior.boundary || boundaryOf(hub, prior.zone)) !== boundaryOf(hub, zone))
    fail("state", "an isolated conversation needs a fresh session");
  if (!hub.modules.post.baseRole(hub, role)) fail("usage", "unknown role; run swarm type list --board role");
  if (zone) hub.modules.post.checkZoneCapacity(hub, zone, { caller });
  let targetName = args.name;
  if (!targetName) {
    targetName = prior.name + "-2";
    for (let n = 2; hub.tables.session.get(targetName); n++) targetName = `${prior.name}-${n}`;
  }
  const sourceHub = prior.hub;
  const reserved = await hub.peer.request(sourceHub, "post.succession", {
    op: "reserve", key, predecessor: prior.name, targetHome: hub.ledger.id,
    targetZone: zone, targetRole: role, targetSession: targetName,
    caller: { name: caller.name, person: caller.person }, seen: hub.ledger.vector()
  }, 10000);
  if (reserved.state === "expired") fail("state", "succession reservation expired");
  const chosenName = reserved.target_session ?? targetName;
  const conf = await hub.peer.request(sourceHub, "post.succession", {
    op: "ready", key, predecessor: prior.name, targetSession: chosenName
  }, 10000);
  if (conf.at) await hub.ledger.wait(conf.at[0], conf.at[1], AbortSignal.timeout(5000));
  return caller.commit(() => {
    const opened = hub.modules.session.open(hub, {
      name: chosenName, text: args.text ?? prior.told, role, zone, title: args.title ?? prior.title,
      before: prior.name, root: conf.root, crossHome: true, parent: prior.parent,
      harness: args.harness ?? prior.harness, model: args.model ?? prior.model,
      trust: args.trust ?? prior.trust, effort: args.effort ?? prior.effort,
      person: prior.person, ceiling: prior.ceiling
    }, caller.name, caller);
    if (callKey) hub.store.run("INSERT OR REPLACE INTO session_call(caller,key,digest,name) VALUES(?,?,?,?)", caller.name, callKey, callDigest, opened.name);
    return started(opened);
  });
}

async function runStart(hub, args, caller) {
  const prior = args.after && session(hub, args.after);
  const work = args.task && hub.modules.task.resolve(hub, args.task);
  const parent = callerSession(hub, caller);
  const zone = args.zone ?? work?.zone ?? prior?.zone ?? parent?.zone ?? caller.zone;
  const role = args.role ?? prior?.role ?? (work?.state === "ready" ? work.kind === "request" ? "plan" : work.kind : "research");
  const crossHome = prior && hub.live.helm && prior.hub && prior.hub !== hub.ledger.id;
  const launched = crossHome
    ? await startCrossHome(hub, args, caller, prior, zone, role)
    : await caller.commit(() => start(hub, args, caller));
  return args.wait ? waitForResult(hub, launched, caller) : launched;
}

// Terminal, visit, harness and key commands manage processes and files on this machine.
export const controls = {
  attach: { at: "here", right: "own", offline: true, args: "<name:agent> --now:flag", run: terminalOnly,
    say: "use the native interface of your local agent", eg: ["swarm attach ben"] },
  watch: { at: "here", right: "see", offline: true, args: "<name:agent>", run: terminalOnly,
    say: "follow the words and steps you can read without taking control", eg: ["swarm watch ben"] },
  "key.add": { at: "here", eg: ["swarm key add openai"], right: "own", secret: true, waits: true, say: "verify and store a local service key without printing it",
    args: "<provider> --name --url:text --store:(keychain,file)=keychain --unchecked:flag",
    async run(hub, { provider, name, url, store, unchecked }, caller) {
      terminal(caller);
      if (!caller.secret) fail("state", "provide the secret through the terminal");
      const signal = AbortSignal.any([hub.signal, caller.signal, AbortSignal.timeout(15000)].filter(Boolean));
      const result = await addKey({ provider, name, url, store, unchecked, value: caller.secret, signal, now: hub.now() });
      return { name: result.name, verified: result.verified, store: result.store, until: result.until };
    } },
  "key.drop": { at: "here", eg: ["swarm key drop work"], right: "own", waits: true, say: "remove one named local key", args: "<name>",
    async run(hub, { name }, caller) {
      terminal(caller);
      if (!listKeys().some(row => row.name === name)) fail("missing", "no such key");
      return dropKey(name);
    } },
  enter: { at: "here", skill: "swarm-start", eg: ["swarm enter --role build --zone core"], about: { role: "Role to use (plan, build, fix, verify, design, docs, research, reader, lead, coord; see swarm type list --board role)", talk: "Local conversation identifier", pid: "Parent harness process", born: "Parent process start identity", "title": "Short title for this session" }, right: "work", waits: true, args: "--role=build --zone:zone --name --title:text --harness --talk --pid:int --born:int", say: "register this existing conversation", words: r => [r?.alreadyNote, r?.name && "name: " + r.name, r?.door && "door: " + r.door].filter(Boolean).join("\n"), run: enter },
  leave: { at: "here", skill: "swarm-start", eg: ["swarm leave"], right: "say", args: "[text:text...]", say: "leave without ending the external conversation", run: leave },
  "agent.start": { at: atStart, eg: ["swarm agent start \"Check the parser\" --zone core"], waits: true, right: "work", also: { task: "work", zone: "work" }, say: "ask an agent to work on a task", offers: { role: "role" },
    about: { role: "Role to use (plan, build, fix, verify, design, docs, research, reader, lead, coord; see swarm type list --board role)", class: "Work difficulty class for effort sizing (plain, known, open, hard)", after: "Predecessor session to take over from", wait: "Wait for the agent's first turn to finish", "title": "Short title for this session" },
    args: "[text:text...] --role --zone:zone --task:task --model --harness --class --trust --name --title:text --after:agent --wait?",
    async run(hub, args, caller) { return runStart(hub, args, caller); } },
  "agent.adopt": { at: "here", eg: ["swarm agent adopt codex prior --zone core"], right: "own", say: "continue a conversation of your own on this machine",
    args: "<harness> <talk> --zone:zone --role --cwd", run(hub, args, caller) {
      localOwner(caller);
      const targetBoundary = boundaryOf(hub, args.zone);
      const sealed = hub.store.get("SELECT boundary FROM talk_boundary WHERE harness=? AND talk=?", args.harness, args.talk);
      if (sealed && sealed.boundary !== targetBoundary)
        fail("clash", "cannot adopt a conversation across an isolation boundary");
      const priorShift = hub.store.get(`SELECT s.boundary FROM shift sh LEFT JOIN session s ON s.name=sh.session
        WHERE sh.harness=? AND sh.talk=? LIMIT 1`, args.harness, args.talk);
      if (priorShift) {
        if ((priorShift.boundary || null) !== targetBoundary)
          fail("clash", "cannot adopt a conversation across an isolation boundary");
        fail("state", "this conversation belongs to another session");
      }
      const priorExt = hub.store.get(`SELECT e.session, s.boundary FROM external e LEFT JOIN session s ON s.name=e.session
        WHERE e.harness=? AND e.talk=? LIMIT 1`, args.harness, args.talk);
      if (priorExt) {
        if ((priorExt.boundary || null) !== targetBoundary)
          fail("clash", "cannot adopt a conversation across an isolation boundary");
        fail("state", "this conversation belongs to another session");
      }
      const s = hub.modules.session.open(hub, { ...args, person: caller.person }, caller.name, caller);
      return { name: s.name, harness: s.harness };
    } },
  "agent.hold": { at: atSession, eg: ["swarm agent hold ben --now"], right: "lead", undo: "agent.go", preview: true, say: "pause the agent and its helpers", args: "<names:agent...> --why:text --now?",
    run: (hub, args, caller) => (caller?.dry ? previewSessions(hub, args.names, "hold") : changeMany(hub, args, caller, "hold")) },
  "agent.go": { at: atSession, eg: ["swarm agent go ben --more 2"], right: "lead", say: "continue with the same conversation", about: { more: "Multiplier above 1 to raise the session ceiling (for example 2 doubles it)" }, args: "<names:agent...> --say:text --more:num",
    run: (hub, args, caller) => changeMany(hub, args, caller, "go") },
  "agent.close": { at: atSession, eg: ["swarm agent close ben --why complete"], right: "lead", waits: true, preview: true, say: "end the session and give open work back", args: "<names:agent...> --why:text",
    run: closeAgents },
  "agent.set": { at: atSession, eg: ["swarm agent set ben --effort high"], right: "lead", say: "apply model or trust at the next turn", args: "<name:agent> --model --effort --trust --harness",
    run(hub, args, caller) {
      if (caller) ownSession(hub, caller, session(hub, args.name));
      return hub.modules.session.configure(hub, args, caller);
    } },
  "agent.resume": { at: atSession, eg: ["swarm agent resume ben"], right: "lead", say: "reopen a closed conversation", args: "<name:agent> [text:text...]",
    run(hub, { name, text }, caller) {
      return hub.tx(() => {
        const s = session(hub, name);
        if (caller) {
          need(hub, caller, "lead", s.zone ?? "*");
          ownSession(hub, caller, s);
        }
        if (s.era) fail("state", name + " belongs to chapter " + s.era);
        if (!s.ended) fail("state", name + " is open");
        if (s.after || s.origin !== "hub") fail("state", "this conversation cannot be reopened");
        if ((s.boundary || null) !== boundaryOf(hub, s.zone)) fail("clash", "cannot reopen a conversation after an isolation change");
        if (s.zone) {
          const z = hub.tables.zone.get(s.zone);
          if (z && (z.state !== "open" || z.kind === "vault")) fail("state", `${s.zone} is not an open zone`);
          hub.modules.post.checkZoneCapacity(hub, s.zone, { caller });
        }
        const chiefRole = hub.modules.post.chiefRoleOf(hub, s.role);
        const postZone = chiefRole === "lead" ? "" : s.zone ?? "";
        if (chiefRole && hub.tables.post.first("WHERE zone=? AND chiefRole IN ('lead','coord') AND state='held' AND session!=?", postZone, name))
          fail("clash", `${postZone || "the board"} already has an active ${chiefRole}`);
        reopen(hub, name);
        hub.tables.session.set(name, { ended: null });
        const shift = hub.modules.session.go(hub, name, text);
        hub.modules.post.resumed(hub, { ref: "session/" + name, by: caller?.name ?? "hub" });
        return shift;
      });
    } },
  "agent.allow": { at: atSession, eg: ["swarm agent allow ben --ask 7:1"], right: "own", say: "allow the exact operation displayed", about: { ask: "Permission request ID (for example 7:1)", for: "How long to allow: once, session, or zone" }, args: "<name:agent> --ask! --for=once",
    run: (hub, args, who) => allow(hub, { ...args, choice: args.for }, who) },
  "agent.refuse": { at: atSession, eg: ["swarm agent refuse ben --ask 7:1"], right: "own", say: "refuse this operation", about: { ask: "Permission request ID to refuse" }, args: "<name:agent> [why:text...] --ask!",
    run: (hub, args, who) => allow(hub, { ...args, choice: "no" }, who) },
  "permit.drop": { at: "here", eg: ["swarm permit drop 9"], right: "own", say: "revoke a permission", args: "<id:int>",
    run(hub, { id }, who) { if (!drop(hub, id, who)) fail("missing", "no such active permit"); } },
  "agent.visit": { at: "here", eg: ["swarm agent visit ben"], right: "own", waits: true, say: "use the native interface", args: "<name:agent> --now?", run: visit },
  "agent.register": { at: "here", eg: ["swarm agent register ben --shift 1 --pid 8000 --pgid 8000 --born 1045"], about: { shift: "Reserved visit", pid: "Gated process", pgid: "Dedicated process group", born: "OS process start identity" }, right: "own", waits: true, args: "<name:agent> --shift!:int --pid!:int --pgid!:int --born!:int",
    say: "register the gated process of a local terminal", async run(hub, args, who) { terminal(who); return register(hub, args, who); } },
  "agent.back": { at: "here", eg: ["swarm agent back ben --shift 1"], about: { shift: "Reserved visit" }, right: "own", waits: true, args: "<name:agent> --shift!:int",
    say: "hand the conversation back after terminal exit", async run(hub, args, who) { terminal(who); return back(hub, args, who); } },
  "harness.add": { at: "here", eg: ["swarm harness add example.json"], right: "own", waits: true, say: "add a local ACP description", args: "<file:local>", async run(hub, { file }, who) {
    localOwner(who);
    let description;
    try { description = JSON.parse(file.text ?? file); }
    catch (error) { if (error instanceof SyntaxError) fail("content", "provide an ACP description in JSON"); throw error; }
    const added = harness.add(hub, description, who);
    try {
      const checked = await harness.check(hub, added.id);
      const rec = hub.tables.harness.get(added.id);
      if (checked?.version && rec?.accounts?.length) {
        try {
          const tried = await tryHarness(hub, { id: added.id, spend: false }, who);
          return { ...added, state: tried.state, version: checked.version, steps: tried.steps };
        } catch {
          const after = hub.tables.harness.get(added.id);
          return { ...added, state: after?.state ?? checked.state, version: checked.version };
        }
      }
      return { ...added, state: checked?.state ?? "new", version: checked?.version ?? null };
    } catch {
      return added;
    }
  } },
  "harness.drop": { at: "here", eg: ["swarm harness drop sample"], right: "own", say: "forget an added harness", args: "<id>",
    run: (hub, { id }, who) => harness.drop(hub, id, who) },
  "harness.set": { at: "here", eg: ["swarm harness set pi --most 2"], right: "own", say: "set the use and limits of a harness", about: { use: "Enable or disable this harness (yes or no)", dir: "Configuration folder for this harness account (or 'default' to clear)", most: "Maximum concurrent sessions for this harness", home: "Allow reading the user's home configuration (yes or no)" }, args: "<id> --use --path --dir --most:int --trust --home",
    run: (hub, args, who) => harness.settings(hub, args.id, args, who) },
  "harness.try": { at: "here", eg: ["swarm harness try pi", "swarm harness try codex --model gpt-5.6-luna --spend"], about: { kit: "Include the session kit during the trial", spend: "Authorize the model calls of this trial" }, right: "own", waits: true, far: true, say: "check startup or run the 7-step model trial with --model and --spend",
    args: "<id> --model --kit? --spend?",
    words(r, lang) {
      const zh = lang === "zh";
      const states = { good: "通过", new: "已验证启动（需 --spend 授权模型试用）", bad: "失败", changed: "版本已变更" };
      const steps = (r.steps ?? []).map(s => {
        const mark = s.ok ? (zh ? "通过" : "ok") : (zh ? "失败" : "failed");
        const time = s.ms != null ? ` (${s.ms} ms)` : "";
        return `${s.step} ${mark}${time}`;
      });
      const head = zh ? `试用结果：${states[r.state] ?? r.state}` : `Trial ${r.state}`;
      return steps.length ? head + (zh ? " — " : ": ") + steps.join(zh ? "、" : ", ") : head;
    },
    run: tryHarness },
  "harness.check": { at: "here", eg: ["swarm harness check"], right: "own", waits: true, say: "inspect available harnesses without using a model", args: "[id]",
    async run(hub, { id }, who) {
      localOwner(who);
      const result = [];
      for (const item of id ? [{ id }] : harness.list(hub, { all: true })) result.push(await harness.check(hub, item.id));
      return result;
    } },
  "agent.find": { at: atSession, eg: ["swarm agent find ben parser"], right: "work", looks: true, waits: true, preview: true, about: { last: "Maximum matching lines" }, args: "<name:agent> <words...> --last:int=6 --period", say: "find words in a conversation",
    async run(hub, { name, words, last, period }, who) {
      const s = session(hub, name);
      if (s.era !== (period ?? null)) return "nothing";
      const { facts: rows } = await hub.read("said", { id: name }, viewOf(who));
      const found = rows.filter(r => words.toLowerCase().split(/\s+/).every(w => r.text.toLowerCase().includes(w)));
      return found.slice(-last).map(r => r.text).join("\n\n") || "nothing";
    } }
};

const viewOf = caller => ({ owner: caller.role === "user" && caller.name === "user" && !caller.outside, caller });

export const details = {
  me: { skill: "swarm-start", command: "me", right: "see", args: "", say: "your current identity, task, checkout and what waits", eg: ["swarm me"],
    words(s, lang) {
      const zh = lang === "zh";
      if (s.state === "waits") {
        const dev = s.device ? (zh ? `（${s.device}）` : ` (${s.device})`) : "";
        const board = s.board ? (zh ? `，看板 ${s.board}` : ` on ${s.board}`) : "";
        const since = s.since ? (zh ? `，自 ${clock(s.since)} 起` : ` since ${clock(s.since)}`) : "";
        return zh
          ? `正在等待确认${dev}${board}${since}。请将 6 位配对码交给 ${s.by ?? "邀请人"} 运行 swarm member allow。`
          : `Waiting for confirmation${dev}${board}${since}. Give your six-digit code to ${s.by ?? "the inviter"} to run swarm member allow.`;
      }
      if (s.state === "cut") {
        const dev = s.device ? (zh ? `（${s.device}）` : ` (${s.device})`) : "";
        const since = s.since ? (zh ? `，自 ${clock(s.since)} 起` : ` since ${clock(s.since)}`) : "";
        const why = s.why ? (zh ? `（${s.why}）` : ` (${s.why})`) : "";
        return zh
          ? `已与${s.board ? `看板 ${s.board}` : "服务器"}断开${dev}${since}${why}。请运行 swarm down && swarm server leave 解除连接。`
          : `Cut off from ${s.board ?? "the server"}${dev}${since}${why}. Run swarm down && swarm server leave to unlink this board.`;
      }
      if (s.state === "offline") {
        const dev = s.device ? (zh ? `（${s.device}）` : ` (${s.device})`) : "";
        const since = s.since ? (zh ? `，自 ${clock(s.since)} 起` : ` since ${clock(s.since)}`) : "";
        return zh
          ? `与${s.board ? `看板 ${s.board}` : "服务器"}的连接当前离线${dev}${since}。正在等待重新连接。`
          : `Offline from ${s.board ?? "the server"}${dev}${since}. Waiting to reconnect.`;
      }
      const taskLabel = s.taskId ? (s.task && s.task !== s.taskId ? `${s.taskId} ${s.task}` : s.taskId) : s.task;
      const where = [s.role, s.zone, taskLabel].filter(Boolean).join(" · ");
      const lines = [zh ? `当前身份是 ${s.name}（${where}）。` : `You are ${s.name} (${where}).`];
      if (s.checkout || s.branch) {
        const loc = [s.checkout, s.branch && (zh ? `分支 ${s.branch}` : `branch ${s.branch}`)].filter(Boolean).join(" · ");
        lines.push((zh ? "副本目录：" : "Checkout: ") + loc);
      }
      if (s.tasks?.length) {
        lines.push((zh ? "当前任务：" : "Tasks: ") + s.tasks.map(t => `${t.id} [${t.state}] ${t.title}`).join(zh ? "；" : "; "));
      }
      if (s.waiting?.length) {
        lines.push((zh ? "待处理：" : "Waiting: ") + s.waiting.map(w => zh ? w.zh : w.en).join(zh ? "；" : "; "));
      }
      return lines.join("\n");
    },
    run(hub, args, who) {
      const caller = who.caller ?? who;
      if (hub.live?.memberClient && !hub.live.memberClient.online) {
        const line = hub.live.memberClient.lineStatus();
        if (line) {
          return {
            name: line.person ?? line.device ?? who.name,
            ...(line.device && { device: line.device }),
            role: "member",
            state: line.state,
            ...(line.by && { by: line.by }),
            ...(line.since != null && { since: line.since }),
            ...(line.why && { why: line.why }),
            ...(line.board && { board: line.board })
          };
        }
      }
      const s = callerSession(hub, who);
      const taskRow = s?.task && hub.tables.task?.get(s.task);
      const taskId = taskRow?.number ? "T" + taskRow.number : undefined;
      const localPaths = !caller.as && !caller.remote;
      const ownedTasks = hub.tables.task
        ? hub.tables.task.all("WHERE era IS NULL AND state IN ('doing','verify') AND (owner=? OR verifier=?) ORDER BY priority, number", who.name, who.name)
        : [];
      const placeFor = t => {
        if (!localPaths || !hub.tables.place) return undefined;
        const role = t.verifier === who.name && t.state === "verify" ? "verify" : "work";
        return hub.tables.place.first("WHERE task=? AND session=? AND role=? AND state='active' ORDER BY created DESC", t.id, who.name, role)?.cwd;
      };
      const tasks = ownedTasks.map(t => {
        const checkout = placeFor(t) ?? (localPaths && s?.task === t.id ? s.cwd ?? undefined : undefined);
        return {
          id: "T" + t.number, key: t.id, title: t.title, state: t.state,
          role: t.verifier === who.name && t.state === "verify" ? "verify" : "author",
          ...(t.branch && { branch: t.branch }), ...(checkout && { checkout })
        };
      });
      const checkout = localPaths ? (s?.cwd || tasks.find(t => t.checkout)?.checkout || undefined) : undefined;
      const branch = s?.branch ?? taskRow?.branch ?? undefined;
      const unread = !caller.as && hub.tables.unread
        ? hub.store.value("SELECT count(DISTINCT message) FROM unread WHERE reader=?", who.name) ?? 0
        : 0;
      const openQuestions = !caller.as && hub.tables.message && hub.tables.receipt
        ? hub.store.value(`SELECT count(DISTINCT m.id) FROM message m JOIN receipt r ON r.message=m.id
            WHERE r.reader=? AND m.era IS NULL AND m.state='open' AND m.kind='question'`, who.name) ?? 0
        : 0;
      const waiting = [];
      if (unread > 0) waiting.push({
        kind: "unread", count: unread,
        en: `${unread} unread message${unread === 1 ? "" : "s"} (swarm inbox --open)`,
        zh: `${unread} 条未读消息（swarm inbox --open）`
      });
      if (openQuestions > 0) waiting.push({
        kind: "questions", count: openQuestions,
        en: `${openQuestions} open question${openQuestions === 1 ? "" : "s"}`,
        zh: `${openQuestions} 个待答复问题`
      });
      if (!tasks.length && s && s.role !== "user") waiting.push({
        kind: "work", count: 0,
        en: "no task assigned (swarm next)",
        zh: "暂无分配任务（swarm next）"
      });
      return {
        name: who.name, role: s?.role ?? who.role, zone: s?.zone, task: s?.task,
        ...(taskId && { taskId }),
        ...(checkout && { checkout }),
        ...(branch && { branch }),
        ...(tasks.length && { tasks }),
        unread, openQuestions, waiting
      };
    } },
  permits: { command: "permit.list", right: "own", args: "--zone:zone", say: "permissions on this machine",
    eg: ["swarm permit list"],
    row: (p, lang) => ["#" + p.id, p.zone, p.session || "*", p.tool, p.pattern, p.until ? (lang === "zh" ? "截至 " : "until ") + clock(p.until) : ""].filter(Boolean),
    run(hub, { zone }, caller) {
      if (!caller.owner) fail("right", "only the local owner may do this");
      return hub.store.all("SELECT * FROM permit WHERE ended IS NULL AND (? IS NULL OR zone=?)", zone ?? null, zone ?? null);
    } },
  keys: { eg: ["swarm key list"], right: "own", command: "key.list", args: "", say: "names and ages of stored keys, never their values",
    row: (k, lang) => [k.name, k.provider, k.until ? (lang === "zh" ? "截至 " : "until ") + clock(k.until) : ""].filter(Boolean),
    run(hub, args, who) {
      if (!who.owner) fail("right", "only the local owner may do this");
      return listKeys({ now: hub.now() }).map(({ name, provider, ageMs, checked, until }) => ({ name, provider, ageMs, checked, until }));
    } },
  harnesses: { eg: ["swarm harness list"], right: "see", command: "harness.list", about: { all: "Include disabled and unavailable harnesses" }, args: "--all?", say: "harness capabilities and trial status",
    words(rows) {
      const many = new Set(rows.map(r => r.machine ?? "here")).size > 1;
      return rows.map(({ name, id, version, state, tried, use, why, fallback, machine }) => {
        const tested = tried.length ? (tried.filter(step => step.ok).length + "/" + tried.length + " steps passed") : "not tried";
        const warn = fallback ? "using " + fallback.version + " (canary failed)" : null;
        return [many ? machine : null, name ?? id, version, state, use ? null : "off", tested, warn, why].filter(Boolean).join(" · ").replace(/\s+/g, " ").slice(0, 120);
      }).join("\n") || "No harness found. Run swarm harness check.";
    },
    run: (hub, args, view) => harness.list(hub, args, view) },
  offers: { eg: ["swarm model list"], right: "see", command: "model.list", about: { class: "Filter models suited to a work class (plain, known, open, hard)" }, args: "--role --class --harness", say: "available model offers",
    row: (o, lang) => [o.model, o.harness, o.account, o.family, o.machine, o.ready === false ? (lang === "zh" ? "未试用" : "not tried") : null].filter(Boolean),
    run(hub, args, view) {
      if (!view.owner) return [];
      return harness.offers(hub, { ...args, person: view.caller?.person ?? "user", includeUntried: true });
    } },
  asks: { eg: ["swarm agent asks"], command: "agent.asks", right: "own", about: { all: "Include answered and expired requests (last 200)" }, args: "--all:flag", say: "requests for permission on this machine; with --all the last 200, answered ones included",
    words(rows, lang) {
      const zh = lang === "zh";
      if (!rows.length) return zh ? "没有等待处理的权限请求。" : "No permission requests are waiting.";
      return rows.map(r => {
        const info = describeAsk(r);
        const title = info.action ?? (zh ? "权限请求" : "permission");
        const lines = [`${r.session}  ${r.id}  ${clock(r.at)}  ${title}`];
        if (info.command) lines.push((zh ? "  命令: " : "  command: ") + info.command);
        if (info.folder) lines.push((zh ? "  目录: " : "  folder: ") + info.folder);
        if (r.answer != null) {
          lines.push((zh ? "  结果: " : "  answer: ") + r.answer + (r.by ? (zh ? `（${r.by}）` : ` (${r.by})`) : ""));
        } else if (r.expired != null) {
          lines.push(zh ? "  状态: 已过期" : "  state: expired");
        } else {
          if (r.choices?.length) lines.push((zh ? "  选项: " : "  choices: ") + r.choices.join(", "));
          lines.push(zh
            ? `  允许: swarm agent allow ${r.session} --ask ${r.id}  |  拒绝: swarm agent refuse ${r.session} --ask ${r.id}`
            : `  allow: swarm agent allow ${r.session} --ask ${r.id}  |  refuse: swarm agent refuse ${r.session} --ask ${r.id}`);
        }
        return lines.join("\n");
      }).join("\n\n");
    },
    run(hub, { all }, view) {
      if (!view.owner) fail("right", "only the local owner may do this");
      return hub.store.all(
        `SELECT a.session,a.shift,a.id,a.at,a.what,a.tool,a.detail,a.choices,a.answer,a.by,a.answered,a.permit,a.expired,
          coalesce(s.cwd, b.cwd) AS cwd
         FROM ask a LEFT JOIN session s ON s.name = a.session
         LEFT JOIN shift b ON b.session = a.session AND b.n = a.shift `
        + (all ? "ORDER BY a.at DESC, a.rowid DESC LIMIT 200" : "WHERE a.expired IS NULL AND a.answer IS NULL ORDER BY a.at ASC, a.rowid ASC")
      ).map(r => ({ ...r, choices: JSON.parse(r.choices) }));
    } },
  said: { eg: ["swarm agent said ben"], command: "agent.said", right: "work", args: "<id:agent> --since:time --limit:int=200 --page", say: "visible words and steps",
    words(s, lang) {
      return s.facts.map(f => [clock(f.at), f.kind, f.text].join("  ")).join("\n") ||
        (lang === "zh" ? `${s.name} 尚未发言。` : `${s.name} has not spoken yet.`);
    },
    run(hub, { id, since, limit, page }, view) {
    const s = session(hub, id);
    const caller = view.owner ? { name: "user" } : (view.caller ?? (view.name ? view : null));
    if (!view.owner) {
      if (!caller) fail("missing", "there is no such session");
      need(hub, caller, "work", s.zone);
    }
    const size = pageSize(limit, 200, 200);
    const sinceAt = since ?? 0;
    const rev = view.revision ?? 0;
    const secret = hub.live.saidCursorKey ??= randomBytes(32);
    const sign = payload => {
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const sig = createHmac("sha256", secret).update(body).digest("base64url").slice(0, 22);
      return body + "." + sig;
    };
    const decode = token => {
      if (typeof token !== "string" || !token.includes(".")) fail("usage", "invalid page cursor");
      const [body, sig] = token.split(".");
      const expected = createHmac("sha256", secret).update(body).digest("base64url").slice(0, 22);
      if (sig !== expected) fail("usage", "invalid page cursor");
      let data;
      try { data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); }
      catch { fail("usage", "invalid page cursor"); }
      if (data.id !== id || data.who !== (caller?.name ?? "user") || data.since !== sinceAt || data.rev !== rev)
        fail("clash", "page cursor does not match this request");
      return data;
    };
    const query = { since, size, after: page ? decode(page).after : null };
    const answer = ({ last, facts }) => {
      const next = last == null ? null : sign({ id, who: caller?.name ?? "user", since: sinceAt, rev, after: last });
      return { name: s.name, ended: s.ended, next, facts };
    };
    const remote = hub.access ? hub.agentWords(s.name, query) : s.end && hub.modules.resource.agentWords(hub, s.name, query, view.owner ? null : caller);
    return remote ? remote.then(answer) : answer(spoken(hub, s, query, { owner: view.owner, caller }));
  } }
};
