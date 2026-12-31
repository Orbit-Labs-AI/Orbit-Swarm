import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { take } from "./text.mjs";
import { errorBody, problemOf } from "./answer.mjs";
import { conflict } from "./ledger-rows.mjs";
import { stateDirOf } from "./move.mjs";
import { isAccessReviewPending } from "./restore.mjs";
import { access, fail as refusal, personCaller } from "./rights.mjs";
import { retired } from "./retirement.mjs";
import { inline } from "./object.mjs";

export const pendingReview = Symbol("pending review");
const hour = 3600000;
const newKey = () => randomBytes(16).toString("base64url");
const fail = (code, message) => Object.assign(Error(message), { code });
const again = () => fail("again", "this key was used for another call");
const maybe = () => fail("maybe", "this may have happened; look before you repeat it");
const canonical = (_, v) => v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
export const digest = value => createHash("sha256").update(JSON.stringify(value, canonical)).digest("base64url");
const requestSum = ({ who, verb, args, stdin, base, contents }) => digest({ who, verb, args, stdin, base, contents });
const identity = ({ end, who, key }) => [end, who, key];
export const issuesSecret = (verb, args) => Boolean(verb?.secret || verb?.issues && (!/^program\.(?:add|set)$/.test(verb.name) || args?.token));
const generation = hub => hub.live?.node?.generation ?? hub.peer?.own?.generation ?? { life: 1, incarnation: "alone" };
const current = (hub, request) => {
  const { life, incarnation } = generation(hub);
  return request.life === life && request.incarnation === incarnation;
};

export const callSQL = `
  CREATE TABLE IF NOT EXISTS answer (device TEXT, caller TEXT, key TEXT, call TEXT NOT NULL,
    state TEXT NOT NULL, body TEXT, at INTEGER NOT NULL, place TEXT, PRIMARY KEY(device,caller,key)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS outbox (n INTEGER PRIMARY KEY, key TEXT NOT NULL, who TEXT NOT NULL,
    verb TEXT NOT NULL, args TEXT NOT NULL, of TEXT NOT NULL, seen TEXT, life INTEGER NOT NULL,
    incarnation TEXT NOT NULL, base TEXT, at INTEGER NOT NULL, state TEXT NOT NULL, place TEXT, kept INTEGER,
    answer TEXT, destination TEXT NOT NULL, UNIQUE(who,key));
  CREATE INDEX IF NOT EXISTS outbox_state ON outbox(state,n);
`;

function lookup(store, call) {
  return store.get("SELECT * FROM answer WHERE device=? AND caller=? AND key=?", ...identity(call));
}

function cached(row, call) {
  if (row.call !== call.of) throw again();
  if (row.state === "returned") throw fail("returned", "this call came back and waits in the review list");
  if (row.state === "issued") throw fail("again", "already issued");
  if (row.state !== "done" || !row.place) throw maybe();
  const at = JSON.parse(row.place), data = row.body == null ? undefined : JSON.parse(row.body);
  return { at, data, origin: at[0], seq: at[1], result: data };
}

export function evidence(hub, entry, result, staged = false) {
  const { end, who, key, of } = entry, { store } = hub;
  const known = lookup(store, entry);
  if (known && known.call !== of) throw again();
  const state = known?.state ?? (entry.issues ? "issued" : entry.state ?? "done");
  const at = known?.at ?? hub.now();
  let answer = known ? known.body : entry.answer ?? (JSON.stringify(entry.issues ? result?.id : result) ?? null);
  if (!known) store.run("INSERT INTO answer(device,caller,key,call,state,body,at) VALUES (?,?,?,?,?,?,?)",
    end, who, key, of, state, answer, at);
  const bytes = answer ? Buffer.byteLength(answer) : 0;
  if (!staged && bytes > 4096 && bytes <= inline) {
    if (!hub.objects) throw Error("a large reply needs the object store");
    answer = { object: hub.objects.now(answer) };
  }
  return { end, who, key, of, state, answer, at };
}

export function remember(hub, line, sum, remote = false) {
  if (!line.call) return;
  const { store } = hub, call = line.call, { of, state, at, answer } = call;
  const place = JSON.stringify([line.from, line.n, sum]);
  if (remote) {
    if (![...identity(call), of].every(s => typeof s === "string" && s)
        || !["done", "begun", "issued", "maybe", "returned", "failed"].includes(state) || !Number.isSafeInteger(at))
      conflict("incomplete call evidence");
    const old = lookup(store, call);
    if (old && (old.call !== of || old.state !== "begun" || state === "begun")) conflict("repeated call");
    let body = answer;
    if (answer?.object) body = hub.objects.inline(answer.object).toString();
    if (body != null && typeof body !== "string") conflict("invalid call result");
    store.run(`INSERT OR REPLACE INTO answer(device,caller,key,call,state,body,at,place) VALUES(?,?,?,?,?,?,?,?)`,
      ...identity(call), of, state, body, at, place);
  } else store.run("UPDATE answer SET place=? WHERE device=? AND caller=? AND key=?", place, ...identity(call));
}

export function routeOf(hub, verb, args) {
  const route = verb.at ?? "here";
  return route === "setting" ? hub.settings.get(args.name)?.global ? "lead" : "here" : route;
}

export function targetOf(hub, verb, args, caller, incoming = false) {
  retired(hub);
  const { ledger, live } = hub, route = routeOf(hub, verb, args);
  if (route === "here") {
    if (incoming) throw Error("this command runs only on its own machine");
    return ledger?.name;
  }
  if (["zone.open", "vault.open"].includes(verb.name) && (args.home || !args.id.includes(".")) && !hub.tables.zone.get(args.id))
    live.helm?.requireLead?.();
  let target;
  if (typeof route === "function") target = route(hub, args, caller, incoming);
  else if (route === "lead") target = live.helm?.requireLead();
  else if (route === "zone") {
    const ref = args.task ?? args.id;
    const task = typeof ref === "string" || typeof ref === "number"
      ? hub.handles?.get("task")?.find(hub, ref) ?? hub.tables.task?.get(ref) : undefined;
    const zone = args.zone ?? task?.zone ?? caller.zone;
    if (zone != null) target = live.helm?.writer?.(zone, ledger.vector()) ?? ledger.homeOf(zone)?.hub;
  } else if (route === "agent" || route === "node") {
    const session = hub.tables.session?.get(args.agent ?? args.session ?? caller.name);
    target = session?.hub ?? session?.machine;
  }
  if (!target) throw fail("away", "no lead or home is available; restore the links and try again");
  if (incoming && target !== ledger.name) throw Object.assign(fail("moved", "the home has moved"), { moved: target });
  return target;
}

async function runOnce(hub, entry, run, relay = false) {
  const running = hub.live.runningCalls ??= new Map();
  const id = JSON.stringify(identity(entry)), pending = running.get(id);
  if (pending) {
    if (entry.issues || pending.of !== entry.of || pending.relay !== relay) throw again();
    return pending.promise;
  }
  const promise = Promise.resolve().then(run);
  running.set(id, { of: entry.of, relay, promise });
  try { return await promise; } finally { running.delete(id); }
}

export async function dispatch(hub, verb, args, given, caller, call, run) {
  const ledger = hub.ledger ?? hub.localLedger;
  if (!ledger && (call || !given.key && !given.once)) return run(call);
  const local = ledger?.name ?? "here";
  const target = hub.ledger ? targetOf(hub, verb, args, caller, !!call) : local;
  if (given.dry && target === local) return run();
  if (call) {
    ledger.calls.check(call);
    return run(call);
  }
  const device = caller.end ?? caller.device ?? local, who = caller.name, key = given.key ?? given.once ?? newKey();
  const known = lookup(hub.store, { end: device, who, key });
  const base = known ? given.base : verb.bind?.(hub, args, caller) ?? given.base;
  const request = { ...generation(hub), device, who, key, verb: verb.name,
    args: given.args ? { args: given.args } : { words: given.words, options: given.options },
    stdin: given.stdin, base: given.base, ...(base !== undefined && { intent: base }), seen: ledger?.vector() ?? {},
    caller: { name: who, role: caller.role, person: caller.person } };
  if (target !== local) {
    // A peer that predates previews must never treat one as a write.
    if (given.dry) return hub.peer.request(target, "preview", request);
    const { data, kept, at, after, queued } = await ledger.calls.send(target, request);
    if (queued) return { kept, queued };
    if (typeof after === "string") return { data, after };
    if ((caller.json || after) && caller.owner === true && access(hub, caller).all)
      return { data, kept, at, ...(after && { after }) };
    return after ? { data, pending: true } : data;
  }
  const entry = { end: device, who, key, of: requestSum(request), issues: issuesSecret(verb, args), base };
  if (known && !known.call) throw maybe();
  if (known && known.call !== entry.of) throw again();
  if (known?.state === "issued") throw fail("again", "already issued");
  if (known?.state === "returned") throw Object.assign(fail("returned", "this call came back and waits in the review list"), { status: 409 });
  const replay = known?.state === "done";
  const result = replay ? known.body == null ? undefined : JSON.parse(known.body)
    : verb.waits ? await runOnce(hub, entry, () => run(entry)) : await run(entry);
  await hub.flushed?.();
  const repeated = replay || entry.replayed;
  let receipt;
  if (hub.ledger && caller.json && caller.owner === true && !given.dry && !verb.issues && !verb.secret
      && !result?.[pendingReview] && access(hub, caller).all) {
    const at = entry.reply?.at ?? ledger.calls.recall(entry)?.at;
    if (at) {
      const kept = await ledger.calls.kept(entry, at);
      retired(hub);
      if (!access(hub, caller).all) throw refusal(403, "access changed; ask again");
      receipt = { kept, at };
    }
  }
  if (caller.json && (repeated || receipt)) {
    const meta = { ...(repeated && { again: true }), ...receipt };
    if (typeof result === "string") return { say: result, ...meta };
    if (result && typeof result === "object" && !Array.isArray(result) && !(receipt && ("at" in result || "kept" in result)))
      return { ...result, ...meta };
    return { data: result, ...meta };
  }
  return result;
}

export class Calls {
  #draining;
  #pause = 500;

  constructor(ledger) {
    this.ledger = ledger;
    this.hub = ledger.hub;
    this.store = ledger.store;
  }

  prior(entry) {
    const old = lookup(this.store, entry);
    if (old && !old.call) throw maybe();
    if (old && old.call !== entry.of) throw again();
    return old;
  }

  recall(entry) {
    const old = this.prior(entry);
    return old && cached(old, entry);
  }

  check(entry) {
    const reply = this.recall(entry);
    if (reply) {
      entry.reply = reply;
      throw entry;
    }
  }

  async kept(entry, [origin, n, sum]) {
    const original = entry.objects ? null : this.store.value("SELECT body FROM ledger WHERE name=? AND n=? AND wiped IS NULL", origin, n);
    const objects = entry.objects ?? (original && this.ledger.digests(original));
    return objects && await this.ledger.confirmed({ from: origin, n, sum }, 1, { objects }) ? 2 : 1;
  }

  async receive(verb, args, caller, key, from, request, preview = false) {
    const { ledger, hub } = this, { name, role } = caller ?? {};
    if (isAccessReviewPending(stateDirOf(hub))) {
      throw problemOf("away", "access review pending after restore; complete swarm server access-review --approve", {}, { case: "review-pending", wait: 5000 });
    }
    if (request?.device && (!request.life || !request.incarnation)) throw maybe();
    if (!key || !from || !name) throw Error("a routed call needs a key and an authenticated origin");
    const end = request?.device ?? from, user = name === "user" && role === "user" && end === from;
    const session = !user && hub.tables.session?.get(name);
    const active = () => {
      const d = end !== from && hub.tables.device?.get(end);
      return d?.state === "open" && !d.cut && !d.revoked && (d.until == null || d.until > hub.now()) ? d : undefined;
    };
    const device = active();
    if (request?.who && request.who !== name) throw Error("unverified caller identity");
    if (end !== from) {
      if (!device || !device.person || device.person !== caller.person
          || name !== device.person && !(session?.end === end && session.role === role && !session.ended)) throw Error("unverified device identity");
    } else if (!user && ((session?.hub ?? session?.machine) !== from || session.ended || session.role !== role)) throw Error("unverified session identity");
    if (request?.incarnation && !current(hub, request)) throw maybe();
    if (request?.seen) {
      try { await ledger.reached(request.seen); }
      catch (error) {
        if (error.name !== "TimeoutError") throw error;
        throw fail("away", "waiting for the supplied changes");
      }
    }
    const recheck = () => {
      if (device && active()?.person !== device.person) throw Error("unverified device identity");
      if (request?.incarnation && !current(hub, request)) throw maybe();
    };
    recheck();
    const input = args.args ? { args: args.args } : { words: args.words, options: args.options };
    const given = { ...input, stdin: request?.stdin ?? args.stdin };
    const base = request?.base, intent = request?.intent ?? base;
    const actor = personCaller(hub, device?.person ?? session?.person ?? "user", device?.id, name);
    const via = { ...actor, viaHub: from, proof: user ? "device" : actor.proof, intent };
    if (preview) {
      const fn = hub.verbs.get(verb);
      if (!fn?.waits || !fn.preview) throw fail("usage", "this command has no preview");
      const result = await hub.do(verb, { ...given, dry: true }, via, { preview: true });
      recheck();
      return result;
    }
    const of = requestSum({ who: name, verb, args: input, stdin: given.stdin, base, contents: request?.contents });
    const entry = { end, who: name, key, of, base: intent, issues: issuesSecret(hub.verbs.get(verb), input.args ?? input.options) };
    return runOnce(hub, entry, async () => {
      let result;
      try {
        result = await hub.do(verb, given, via, entry);
        if (!entry.reply) hub.tx(() => result, undefined, entry);
        else if (hub.verbs.get(verb).waits) Object.assign(entry.reply, { result, data: result });
      } catch (error) {
        if (error !== entry) throw error;
      }
      await hub.flushed?.();
      const reply = entry.reply;
      if (!reply) throw maybe();
      const kept = await this.kept(entry, reply.at);
      retired(hub);
      recheck();
      return { ...reply, kept };
    }, true);
  }

  async #request(home, message, verb) {
    const { hub } = this, peer = hub.peer, link = peer.links?.get(home);
    try { return await peer.request(home, "call", message, 20000); }
    catch (error) {
      if (!link?.done || hub.signal.aborted) throw error;
      if (verb.later) throw fail("away", "waiting for the link to return");
      if (verb.issues || verb.secret || verb.waits || !message.key) throw maybe();
      if (!peer.links.has(home)) {
        const signal = AbortSignal.any([hub.signal, AbortSignal.timeout(30000)]);
        await once(peer, "online:" + home, { signal });
      }
      if (!current(hub, message) || !peer.links.get(home) || peer.links.get(home) === link) throw maybe();
      return peer.request(home, "call", message, 20000);
    }
  }

  async #forward(target, request) {
    const { hub, ledger } = this, verb = hub.verbs.get(request.verb);
    if (!verb) throw fail("unknown", "no such command");
    if (isAccessReviewPending(stateDirOf(hub))) {
      throw problemOf("away", "access review pending after restore; complete swarm server access-review --approve", {}, { case: "review-pending", wait: 5000 });
    }
    if (!current(hub, request)) throw maybe();
    if (hub.live.node && target === "door") return hub.live.node.forward(request);
    const caller = request.caller ?? { name: request.who, role: "user" };
    const args = request.args.args ?? take(verb.parts, request.args);
    let home = targetOf(hub, verb, args, caller) ?? target;
    for (let moves = 0; moves < 4; moves++) {
      try {
        const msg = { ...request, caller };
        const reply = home === ledger.name ? await this.receive(msg.verb, msg.args, caller, msg.key, msg.device, msg)
          : await this.#request(home, msg, verb);
        const [name, n, sum] = reply.at;
        if (ledger.seq(name) < n) {
          try { await ledger.reached({ [name]: n }, { ms: 2000 }); }
          catch (error) {
            if (error.name !== "TimeoutError") throw error;
            return { ...reply, after: reply.at };
          }
        }
        if (!sum || ledger.sumAt(name, n) !== sum) throw maybe();
        return reply;
      } catch (error) {
        if (error.code !== "moved" || !error.moved) throw error;
        home = error.moved;
      }
    }
    throw fail("away", "waiting for the new home");
  }

  async send(target, request) {
    const { hub, store } = this, { verb: name, key, who, seen, life, incarnation, base } = request;
    const verb = hub.verbs.get(name);
    if (!verb?.later || verb.issues || verb.waits || name.startsWith("lease.")) return this.#forward(target, request);
    if (!current(hub, request)) throw maybe();
    const of = requestSum(request);
    let row = store.get("SELECT * FROM outbox WHERE who=? AND key=?", who, key);
    if (row && row.of !== of) throw again();
    if (row && !current(hub, row)) throw maybe();
    if (row?.state === "maybe") throw maybe();
    if (row?.state === "done" && JSON.parse(row.answer)?.pendingReview)
      store.run("UPDATE outbox SET state='waiting',answer=NULL WHERE n=?", row.n);
    if (!row) {
      if (store.value("SELECT count(*) FROM outbox WHERE state='waiting'") >= 1000) throw fail("full", "the outbox is full");
      store.run(`INSERT INTO outbox(key,who,verb,args,of,seen,life,incarnation,base,at,state,destination)
        VALUES(?,?,?,?,?,?,?,?,?,?,'waiting',?)`, key, who, name, JSON.stringify(request), of, JSON.stringify(seen ?? {}),
        life, incarnation, JSON.stringify(base ?? null), hub.now(), target);
      await hub.flushed?.();
    }
    await this.retry(key);
    row = store.get("SELECT * FROM outbox WHERE who=? AND key=?", who, key);
    if (row.state === "done") return JSON.parse(row.answer);
    if (row.state === "maybe") throw maybe();
    if (row.state === "returned") throw Object.assign(fail("returned", "this call waits in the review list"), { status: 409 });
    if (row.state === "refused") {
      const reason = JSON.parse(row.answer);
      throw fail(reason?.error ?? "state", reason?.say ?? "The call was refused. Its text is kept in the outbox.");
    }
    return { kept: 1, queued: row.n };
  }

  async retry(waitKey) {
    if (this.#draining) {
      await this.#draining;
      if (this.#draining) return this.#draining;
    }
    this.#draining = this.#drain(waitKey);
    try { await this.#draining; } finally { this.#draining = undefined; }
  }

  async #drain(waitKey) {
    const { hub, store } = this, held = new Set();
    if (isAccessReviewPending(stateDirOf(hub))) {
      const pending = store.value("SELECT 1 FROM outbox WHERE state IN ('waiting','maybe') LIMIT 1");
      if (pending && !hub.live.node) {
        hub.later("outbox", this.#pause, () => this.retry());
        this.#pause = Math.min(30000, this.#pause * 2);
      }
      return;
    }
    for (const row of store.all("SELECT * FROM outbox WHERE state='waiting' ORDER BY n LIMIT 1000")) {
      const order = JSON.stringify([row.who, row.destination]);
      if (held.has(order)) continue;
      try {
        if (hub.now() - row.at >= 7 * 24 * hour) throw maybe();
        const request = JSON.parse(row.args);
        if (requestSum(request) !== row.of) throw maybe();
        const reply = await this.#forward(row.destination, row.key !== waitKey ? { ...request, replayed: true } : request);
        store.run("UPDATE outbox SET state='done',place=?,kept=?,answer=? WHERE n=?",
          JSON.stringify(reply.at ?? null), reply.kept ?? null, JSON.stringify(reply), row.n);
      } catch (error) {
        if (["away", "ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT"].includes(error.code)
            || error.name === "TimeoutError" || /^no link to |^Check the peer clocks before proceeding/.test(error.message)) held.add(order);
        else if (["maybe", "returned"].includes(error.code))
          store.run("UPDATE outbox SET state=? WHERE n=?", error.code, row.n);
        else {
          const reason = errorBody(error);
          if (reason.status === 429 || reason.status >= 500) held.add(order);
          else store.run("UPDATE outbox SET state='refused',answer=? WHERE n=?", JSON.stringify(reason), row.n);
        }
      }
    }
    store.run("DELETE FROM outbox WHERE state='done' AND at<?", hub.now() - 48 * hour);
    if (held.size && !hub.live.node) {
      hub.later("outbox", this.#pause, () => this.retry());
      this.#pause = Math.min(30000, this.#pause * 2);
    } else this.#pause = 500;
  }
}
