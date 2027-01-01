import { problemOf } from "../core/answer.mjs";
import { inventory } from "../core/succession.mjs";
import { fencedHeads, heldBySlot } from "../core/closing.mjs";
import { randomUUID } from "node:crypto";
import { oneOf } from "../core/text.mjs";
import { changeFrom, changeVote, configuration, requireHelm as helm } from "../core/group.mjs";
import { assign, finishMove, homeOf, writer } from "../core/home.mjs";
import { sum } from "../core/ledger.mjs";
import { SealedTail, open, seal } from "../core/witness.mjs";
import { contact, durable, step } from "../core/helm.mjs";

const BEAT = 3000;
const quorum = "no majority: invitations, rights and new top-level zones wait";
const unavailable = (message = quorum) => Object.assign(Error(message), { status: 503, code: "away" });
const pending = () => Object.assign(Error("pending: confirm the outcome with the same key"), { code: "maybe" });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

class Helm {
  beat = 0;
  #writing = Promise.resolve();
  #finishing;
  #pulse;
  #transfer;

  constructor(hub) {
    this.hub = hub;
    this.id = hub.ledger.id;
    if (hub.peer.own?.witness) this.tail = new SealedTail(hub.store);
    hub.store.declare("CREATE TABLE IF NOT EXISTS ballot (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL)");
    const saved = JSON.parse(hub.store.value("SELECT state FROM ballot WHERE id=1") ?? "null");
    this.state = { id: this.id, witnesses: hub.peer.witnesses?.() ?? [], voters: hub.peer.voters?.().toSorted() ?? [hub.peer.seed], config: 0, term: 0, named: hub.peer.seed,
      hours: 0, last: hub.ledger.last(hub.ledger.group), ...saved };
    if (!hub.peer.own?.recovery?.pending) Object.assign(this.state, configuration(hub.store));
    if (!this.tail && !hub.ledger.seq(hub.ledger.seed) && !this.state.voters.includes(this.id)) this.state.last = [0, ""];
    this.enroll();
    hub.peer.handle("helm", (msg, from) => this.receive(msg, from));
    this.schedule(0);
  }

  enroll() {
    const generation = this.hub.peer.own?.generation;
    if (!generation) return;
    const { life, incarnation } = generation;
    if (this.state.incarnation && (this.life !== life || this.state.incarnation !== incarnation))
      throw Error("The ballot belongs to another board generation");
    const witnesses = [...new Set([...this.state.witnesses, ...this.hub.peer.witnesses?.() ?? []])].sort();
    Object.assign(this.state, { life, incarnation, witnesses });
  }

  get life() { return this.state.life; }
  voters() { return this.state.voters; }
  copies() { return (this.hub.peer.copies?.() ?? this.voters()).filter(id => !this.hub.ledger.closedAt(id)); }
  held(line) { return heldBySlot(this.state.slot, line); }
  term() { return this.state.term; }
  domain() {
    const { life, incarnation, config, term } = this.state;
    return { life, incarnation, config, term };
  }

  now() { return { wall: this.hub.now(), mono: this.hub.clock.steady() }; }
  lead() {
    if (this.hub.live.successor) return;
    const { vote, leader } = this.state;
    if (vote === this.id && !leader) return;
    if (contact(this.sent, this.now())) return vote;
  }

  #reachable(id) {
    return id === this.id || (this.hub.peer.ids().includes(id) && !this.hub.peer.links?.get(id)?.info?.paused);
  }

  requireLead() {
    const id = this.lead();
    if (!id || !this.#reachable(id)) {
      this.#checkMajority();
      throw unavailable();
    }
    if (id === this.id) this.#checkMajority();
    return id;
  }

  #checkMajority() {
    const all = this.voters().length;
    const here = this.voters().filter(id => this.#reachable(id)).length;
    if (here <= all / 2) throw problemOf("away", "Decisions wait: {here} of {all} voting machines can be reached. Tasks and messages go on.", { here, all });
  }

  homeOf(ref, seen) {
    if (ref == null || ref === "") return homeOf(this.hub.ledger, "", seen);
    const [kind, id] = ref.split("/");
    if (id === undefined) return homeOf(this.hub.ledger, ref, seen);
    const zone = kind === "zone" ? id : this.hub.tables[kind]?.get(id)?.zone;
    return zone == null ? this.lead() : this.writer(zone, seen);
  }

  writer(zone, seen) { return writer(this.hub.ledger, zone, seen); }
  fence(zone) { return this.homeOf(zone).epoch; }

  // The same transaction makes a decided line visible and removes its acceptance.
  async #save({ state, out }, learned, options) {
    const { hub } = this, before = this.state;
    if (state !== before) {
      const record = JSON.stringify(durable(state));
      const slot = out.decided ?? learned;
      const commit = () => {
        hub.store.run("INSERT OR REPLACE INTO ballot VALUES (1,?)", record);
        if (slot && this.tail) this.tail.learn(slot, before);
      };
      if (slot && !this.tail) {
        const applied = hub.ledger.offer(slot.line, { source: state.vote, decided: true, commit, verifiedClock: options?.verifiedClock });
        if (applied === "known") hub.store.tx(commit);
        else if (applied !== "done") throw Error("Group line could not be applied: " + applied);
      } else if (slot || record !== this.saved) hub.store.tx(commit);
      if (slot?.next && !this.tail) Object.assign(state, configuration(hub.store));
      this.state = state;
      this.saved = record;
      if (before.term !== state.term || before.vote !== state.vote) {
        this.sent = this.plan = this.received = this.lastBeat = undefined;
      }
    }
    await hub.flushed();
    if (out.fault) throw Error("Conflicting group histories; recovery is required");
    return out;
  }

  #sync() {
    if (this.tail || !this.hub.ledger.seq(this.hub.ledger.seed)) return;
    const s = this.state;
    const last = this.hub.ledger.last(this.hub.ledger.group);
    if (last[0] > s.last[0]) {
      const membership = configuration(this.hub.store);
      this.state = { ...membership && membership.config > s.config ? durable(s) : s, ...membership, last,
        slot: s.slot?.n > last[0] ? s.slot : undefined };
    } else if (!same(s.last, last)) throw Error("Missing group prefix; recover this copy before voting");
  }

  async #verifyClock(slot, from) {
    if (this.tail || !slot || typeof slot.line !== "string" || !from) return false;
    let line;
    try { line = JSON.parse(slot.line); } catch { return false; }
    const { ledger, peer } = this.hub;
    if (!ledger.future(line)) return false;
    const link = peer.links?.get(from);
    if (!link || link.done || link.sealed || link.info?.paused) return false;
    const known = link.info.heads?.[line.from]?.[0] ?? 0;
    if (line.n > known) {
      try { await peer.check(link, from); } catch { return false; }
      if (link.done || peer.links.get(from) !== link || link.info?.paused) return false;
    }
    return true;
  }

  async #prepare(slot, from) {
    const verifiedClock = await this.#verifyClock(slot, from);
    if (this.#ready(slot, { verifiedClock })) return true;
    if (this.tail || !slot || typeof slot.line !== "string" || sum(slot.line) !== slot.sum) return false;
    let line;
    try { line = JSON.parse(slot.line); } catch { return false; }
    const { ledger } = this.hub;
    if (line.from !== ledger.group || line.n !== slot.n || line.prev !== slot.prev || !line.seen || typeof line.seen !== "object") return false;
    const missing = Object.fromEntries(Object.entries(line.seen).filter(([id, n]) => id !== ledger.group && ledger.seq(id) < n));
    if (!Object.keys(missing).length || !Object.keys(missing).some(id => id === from || this.#reachable(id))) return false;
    try { await ledger.reached(missing, { ms: 400 }); }
    catch (error) { if (error.name !== "TimeoutError") throw error; }
    return this.#ready(slot, { verifiedClock: verifiedClock || await this.#verifyClock(slot, from) });
  }

  #ready(slot, options) {
    if (this.tail) return !!slot?.kid && typeof slot.line === "string";
    if (!slot || typeof slot.line !== "string" || sum(slot.line) !== slot.sum) return false;
    const line = JSON.parse(slot.line), { from, n, prev } = line;
    if (!same(changeFrom(line, this.voters()), slot.next)) return false;
    const sealing = line.rows.find(([name]) => name === "sealing");
    if (sealing && (!sealing[3]?.kid || this.hub.peer.sealingKey(sealing[3].kid, true)?.kid !== sealing[3].kid)) return false;
    const { ledger } = this.hub;
    return from === ledger.group && n === slot.n && prev === slot.prev && ledger.ready(slot.line, options);
  }

  async receive(m, from) {
    const { hub } = this;
    if (hub.closing || hub.live.restarting || hub.live.successor || !this.state.incarnation) return {};
    if (m.life !== this.life || m.incarnation !== this.state.incarnation) return {};
    this.#sync();
    if (this.tail && m.op === "seed" && !this.voters().includes(this.id) && this.copies().includes(from)
      && m.voters.includes(from) && (!m.named || m.named === from)) {
      if (m.term < this.term() || this.state.slot || m.voters.includes(this.id) || !m.witnesses.includes(this.id)) return {};
      const state = { ...durable(this.state), config: m.config, voters: m.voters, witnesses: m.witnesses,
        named: m.named, term: m.term, vote: from };
      await this.#save({ state, out: {} });
      if (m.record) {
        const slot = m.record;
        if (!slot.kid || slot.n !== state.last[0] + 1 || slot.prev !== state.last[1]) return {};
        await this.#save(step(state, { op: "learn", slot }), slot);
      }
      return { last: this.state.last };
    }
    if (!this.voters().includes(from) && !(this.copies().includes(from) && ["heads", "check", "appoint", "borrow", "audit", "confirm"].includes(m.op))) return {};
    if (m.config !== this.state.config) return {};
    if (m.op === "confirm") {
      if (this.tail || !this.copies().includes(from)) return {};
      await this.#ordered(() => this.#barrier());
      return { ok: true, at: [hub.ledger.group, ...hub.ledger.last(hub.ledger.group)] };
    }
    const s = this.state, now = this.now();
    if (m.op === "audit") {
      await hub.flushed();
      return this.tail ? { heads: { [hub.ledger.group]: s.last }, term: s.term } : inventory(hub);
    }
    if (this.tail) {
      if (m.op === "sealed") return this.tail.read(m.n);
      if (m.op === "check") return { [hub.ledger.group]: s.last };
      if (m.op !== "append" && m.op !== "vote") return {};
    }
    if (m.op === "end" && s.vote === from && m.term === s.term) return finishMove(hub, m);
    if (m.op === "fenced" && s.vote === from && s.term === m.term) return fencedHeads(hub, m);
    if (m.op === "heads") {
      if (m.through) {
        try { await hub.ledger.reached(m.through, { ms: 2000 }); }
        catch (error) { if (error.name !== "TimeoutError") throw error; }
      }
      return hub.ledger.vector();
    }
    if (m.op === "check") { await hub.flushed(); return hub.ledger.heads(); }
    if (m.op === "borrow") return hub.modules.dispatch.spare(hub, m, from);
    if (m.op === "take") {
      if (s.term !== m.term || s.vote !== from || s.slot) return false;
      return !!await this.elect(this.id, m.named, m.hours, false, from);
    }
    if (m.op === "appoint") return this.lead() === this.id && s.term === m.term && this.#place(m.zone, from);
    if (m.op === "place") {
      if (s.term !== m.term || s.vote !== from || !this.copies().includes(m.home)) return {};
      const reply = hub.modules.zone.reserve(hub, m);
      await hub.flushed();
      return reply;
    }
    if (m.op === "vote") {
      const transfer = m.transfer && m.transfer === s.vote;
      const stale = m.vector && Object.entries(hub.ledger.vector()).some(([name, n]) => name !== hub.ledger.group && (m.vector[name] ?? 0) < n);
      const busy = !m.nominate && !transfer && s.vote !== from &&
        (this.lead() === this.id || this.received != null && now.mono - this.received < 9000);
      if (!m.try && busy) return { ...this.domain(), from: this.id, yes: false };
      const candidate = transfer || m.nominate ? { ...s, named: m.named, hours: m.hours } : s;
      const change = step(candidate, { ...m, from, busy: busy || stale });
      if (m.try || !change.out.yes) return change.out;
      const out = await this.#save(change);
      if (this.state === change.state) this.received = now.mono;
      return out;
    }
    if (m.op !== "append" || !Number.isSafeInteger(m.beat)) return {};
    if (!s.voters.includes(this.id) && !m.slot?.next?.includes(this.id) && !m.learn?.next?.includes(this.id)) {
      if (m.term < s.term || m.term === s.term && s.vote && s.vote !== from) return {};
      const reconnect = !contact(this.sent, now);
      if (reconnect) this.filled = undefined;
      this.state = { ...durable(s), term: m.term, vote: from, share: m.share ?? s.share };
      this.sent = now;
      if (m.share && !same(s.share, m.share)) hub.modules.dispatch.soon(hub);
      if (m.active && hub.ledger.seq(hub.ledger.seed) && (this.filled !== m.term || hub.ledger.numbers.needsRefill())) this.#refill(m.term);
      return { ...this.domain(), from: this.id, offer: m.active ? hub.modules.dispatch.capacity(hub) : undefined };
    }
    if (m.learn && s.vote === from && s.term === m.term && m.learn.n > s.last[0]) {
      const verifiedClock = await this.#verifyClock(m.learn, from);
      if (this.#ready(m.learn, { verifiedClock })) {
        const learned = step(s, { op: "learn", slot: m.learn });
        if (!learned.out.fault && !learned.out.fetch) await this.#save(learned, m.learn, { verifiedClock });
      }
    }
    const ready = m.slot ? await this.#prepare(m.slot, from) : false;
    if (hub.closing || hub.live.restarting || hub.live.successor) return {};
    this.#sync();
    const cur = this.state;
    if (m.config !== cur.config) return {};
    const change = step(cur, { ...m, from, ready });
    const { out } = change;
    const fresh = out.ok && (m.term > cur.term || m.beat > (this.lastBeat ?? -1));
    if (out.ok && !fresh && !m.slot) return { ...this.domain(), from: this.id };
    // Invalidate a probe that started before this beat, even when the
    // promise did not change and the disk still has a pending flush.
    if (fresh) change.state = { ...change.state, share: m.share ?? change.state.share };
    const flushed = this.#save(change);
    if (fresh) {
      this.lastBeat = m.beat;
      this.received = now.mono;
    }
    await flushed;
    if (!fresh || this.state !== change.state) return out;
    const reconnect = !contact(this.sent, now);
    if (reconnect) this.filled = undefined;
    this.sent = now;
    if (m.share && !same(s.share, m.share)) hub.modules.dispatch.soon(hub);
    if (this.tail) {
      this.tail.trim(m.trim);
      return out;
    }
    if (m.active && hub.ledger.seq(hub.ledger.seed) && (this.filled !== m.term || hub.ledger.numbers.needsRefill())) this.#refill(m.term);
    if (m.active) out.offer = hub.modules.dispatch.capacity(hub);
    return out;
  }

  #refill(term) {
    this.hub.later("helm numbers", 0, async () => {
      try {
        if (await this.hub.ledger.numbers.refill()) this.filled = term;
      } catch (error) {
        if (this.hub.closing || error.name === "AbortError" || error.code === "away" || error.code === "maybe") return;
        this.hub.log("reserving numbers:", error.message);
      }
    });
  }

  async seedWitness(id) {
    const { ledger, peer } = this.hub;
    const { voters, witnesses, named } = this.state;
    const seed = record => this.request(id, { op: "seed", voters, witnesses, named, record });
    const { last } = await seed();
    if (!last || ledger.sumAt(ledger.group, last[0]) !== last[1]) throw Error("Verify the witness prefix before admission");
    let prior = [ledger.seed];
    for (const line of ledger.follow(ledger.group)) {
      const next = changeFrom(line, prior);
      if (next) prior = next;
      if (line.n <= last[0]) continue;
      const slot = { line: ledger.bytes(line), n: line.n, sum: sum(line), prev: line.prev, ballot: line.term, next };
      const stored = await seed(seal(this.state, slot, peer.sealingKey()));
      if (!same(stored.last, [slot.n, slot.sum])) throw Error("The witness is behind");
    }
  }

  request(id, msg) {
    const timeout = msg.op === "fenced" || msg.op === "confirm" ? 10000 : ["appoint", "take"].includes(msg.op) ? 6000 : 2400;
    return this.hub.peer.request(id, "helm", { ...this.domain(), ...msg }, timeout);
  }

  async #reports(msg, next = this.state.slot?.next) {
    const links = msg.op === "append" ? this.copies() : [];
    const ids = [...new Set([...this.voters(), ...next ?? [], ...links])].filter(id => id !== this.id);
    const scope = this.state;
    const replies = await Promise.allSettled(ids.map(async id => {
      if (!scope.witnesses.includes(id))
        return this.request(id, { ...msg, share: msg.active ? this.plan?.[id] : undefined });
      const { ledger, peer } = this.hub;
      const packet = { ...msg, vector: undefined, active: false };
      for (const field of ["slot", "learn"]) if (msg[field]) {
        const kid = JSON.parse(msg[field].line).rows.find(([table]) => table === "sealing")?.[3]?.kid;
        packet[field] = seal(scope, msg[field], peer.sealingKey(kid));
      }
      if (msg.op === "append") {
        packet.trim = Object.fromEntries(this.copies().map(v => {
          const n = v === this.id ? scope.last[0] : ledger.acked(v, ledger.group);
          return [v, [n, ledger.sumAt(ledger.group, n)]];
        }));
      }
      return this.request(id, packet);
    }));
    return replies.flatMap(({ value }, i) => {
      if (!value || value.from !== ids[i]) return [];
      if (value.slot && scope.witnesses.includes(value.from))
        value = { ...value, slot: open(scope, value.slot, this.hub.peer.sealingKey(value.slot.kid)) };
      return [value];
    });
  }

  async #append(m) {
    const sent = this.now(), { term, last: safe } = this.state;
    const reports = await this.#reports({ op: "append", term, safe, beat: ++this.beat, ...m });
    if (this.hub.closing || this.term() !== term || !same(this.state.last, safe) || this.state.vote !== this.id) return [];
    const full = reports.filter(r => !this.state.witnesses.includes(r.from));
    if (m.active && full.length + 1 === this.copies().length && full.every(r => r.offer && r.term === term)) {
      const { hub } = this;
      this.plan = hub.modules.dispatch.divide(hub, [hub.modules.dispatch.capacity(hub), ...full.map(r => r.offer)]);
    }
    if (contact(sent, this.now()) && 1 + reports.filter(r => this.voters().includes(r.from) && same(r.ok, safe) && r.term === term).length > this.voters().length / 2)
      this.#leads(sent);
    return reports;
  }

  // What waits for this machine to lead looks again, after an election and after a silence.
  #leads(sent) {
    const began = this.lead() !== this.id;
    this.sent = sent;
    if (began) {
      this.hub.touch("lead");
      this.hub.later("lead sync", 0, () => this.hub.modules.type?.syncProgram?.(this.hub));
    }
  }

  #ordered(submit) {
    const result = this.#writing.then(submit, submit);
    this.#writing = result;
    return result;
  }

  barrier(fenced) {
    if (this.state.leader) return this.#ordered(() => this.#barrier(fenced));
    const { hub } = this;
    if (fenced || this.tail || hub.closing || hub.live.successor || hub.live.restarting || hub.peer.own?.recovery?.pending)
      return Promise.reject(unavailable());
    const leader = this.lead() ?? (this.state.vote && this.state.vote !== this.id ? this.state.vote : undefined);
    if (!leader) return Promise.reject(unavailable());
    return this.request(leader, { op: "confirm" }).then(async reply => {
      const at = reply?.ok && Array.isArray(reply.at) && reply.at.length === 3 ? reply.at : null;
      if (!at || typeof at[0] !== "string" || !Number.isInteger(at[1]) || at[1] < 0) throw unavailable();
      await hub.ledger.reached({ [at[0]]: at[1] }, { ms: 5000 });
      if (hub.ledger.sumAt(at[0], at[1]) !== at[2]) throw unavailable();
      return true;
    }, () => { throw unavailable(); });
  }

  async #barrier(fenced) {
    this.#sync();
    if (this.hub.live.successor || this.hub.live.restarting || this.hub.peer.own?.recovery?.pending || !this.state.leader || this.state.slot) throw unavailable();
    const round = randomUUID(), term = this.term(), last = this.state.last;
    await this.hub.flushed();
    const replies = await this.#append({ round });
    // A witness can attest to the decided fence; a full voter must also
    // have reported its own pinned data prefix, not merely answered a beat.
    const reports = fenced ? replies.map(r => fenced.has(r.from) || this.state.witnesses.includes(r.from)
      ? r : { ...r, ok: undefined }) : replies;
    const out = await this.#save(step(this.state, { op: "barrier", round, reports }));
    if (!out.release || !this.state.leader || this.term() !== term || !same(this.state.last, last)
      || this.hub.closing || this.hub.live.successor || this.hub.live.restarting)
      throw unavailable();
    return true;
  }

  propose(run, call, change = {}) {
    return this.#ordered(() => this.#propose(run, call, change));
  }

  async #propose(run, call, change) {
    this.#sync();
    if (!this.state.leader || this.hub.closing || this.hub.live.restarting || this.hub.live.successor) throw unavailable();
    if (this.state.slot) throw pending();
    this.#checkMajority();
    const { ledger } = this.hub;
    const prior = call?.end && ledger.calls.recall(call);
    if (prior) {
      await this.#barrier();
      return prior.data;
    }
    const { line, result } = ledger.stage(run, call, { term: this.term() });
    const slot = { n: line.n, prev: line.prev, ballot: this.term(), line: ledger.bytes(line), sum: sum(line), next: change.next };
    const proposal = step(this.state, { op: "propose", slot, ready: this.#ready(slot), caught: change.caught });
    if (!proposal.state.slot) throw unavailable();
    await this.#save(proposal);
    if (!await this.#finish(slot)) throw pending();
    if (line.call) ledger.receipt(call, line, result);
    return result;
  }

  async #finish(slot) {
    if (this.#finishing?.slot === slot) return this.#finishing.result;
    const work = this.#finishing = { slot, result: this.#decide(slot) };
    try { return await work.result; }
    finally { if (work === this.#finishing) this.#finishing = undefined; }
  }

  async #decide(slot) {
    if (slot !== this.state.slot || slot.ballot !== this.term()) return false;
    const reports = await this.#append({ slot });
    if (slot !== this.state.slot) return false;
    const config = this.state.config;
    const out = await this.#save(step(this.state, { op: "decide", reports }));
    if (!out.decided) return false;
    await this.#append({ learn: slot, config });
    return true;
  }

  async #resume() {
    this.#sync();
    const { recovery, witnesses } = this.state, { ledger, peer } = this.hub;
    for (let i = 0; i < 32 && recovery === this.state.recovery && this.state.last[0] < recovery.last[0]; ++i) {
      const n = this.state.last[0] + 1;
      const records = await Promise.allSettled(witnesses.map(id => this.request(id, { op: "sealed", n })));
      const record = records.find(r => r.value?.slot?.n === n)?.value;
      if (!record || recovery !== this.state.recovery) return false;
      const { scope } = record;
      if (scope.life !== this.life || scope.incarnation !== this.state.incarnation) throw Error("Wrong witness generation");
      const prior = open(scope, record.slot, peer.sealingKey(record.slot.kid));
      if (!this.#ready(prior)) return false;
      if (ledger.offer(prior.line, { decided: true }) !== "done") return false;
      await this.hub.flushed();
      this.#sync();
    }
    if (recovery !== this.state.recovery) return false;
    const { last } = this.state;
    await this.#save(step(this.state, { op: "resume", last, ready: this.#ready(recovery.slot) }));
    if (this.state.slot?.ballot === this.term()) await this.#finish(this.state.slot);
    return this.state.leader;
  }

  schedule(ms) {
    this.hub.later("helm", ms, async () => {
      try { await this.tick(); }
      finally {
        const delay = this.state.leader || this.state.recovery ? BEAT
          : Math.max(BEAT, 9000 - (this.now().mono - (this.received ?? -Infinity))) + Math.floor(Math.random() * BEAT);
        this.schedule(delay);
      }
    });
  }

  async tick() {
    if (this.#pulse) return this.#pulse;
    if (this.#transfer) return this.#transfer;
    this.#pulse = this.#tick();
    try { return await this.#pulse; }
    finally { this.#pulse = undefined; }
  }

  async #tick() {
    const { hub, id } = this;
    if (this.tail || hub.closing || hub.live.successor || !this.state.incarnation || !hub.ledger.seq(hub.peer.seed) || !this.voters().includes(id)) return;
    if (this.state.recovery && !await this.#resume()) return;
    if (this.state.leader) {
      if (this.state.slot && !await this.#finish(this.state.slot)) return;
      const share = this.plan?.[id];
      if (share && !same(share, this.state.share)) {
        await this.#save({ state: { ...this.state, share }, out: {} });
        hub.modules.dispatch.soon(hub);
      }
      const reports = await this.#append({ active: true });
      await this.#save(step(this.state, { op: "observe", reports }));
      if (this.lead() !== id) return;
      const { hours } = this.state;
      if (hours && hub.now() >= this.since + hours * 3600000) {
        const ids = this.voters().filter(v => !this.state.witnesses?.includes(v) && (v === id || hub.peer.ids().includes(v)));
        if (ids.length > 1) await this.elect(ids[(ids.indexOf(id) + 1) % ids.length]);
      }
      return;
    }
    if (this.state.named && this.state.named !== id || this.received != null && this.now().mono - this.received < 9000) return;
    await this.elect();
  }

  async elect(...args) {
    if (this.#transfer) throw pending();
    this.#transfer = this.#elect(...args);
    try { return await this.#transfer; }
    finally { this.#transfer = undefined; }
  }

  async #elect(vote = this.id, named = this.state.named ? vote : null, hours = this.state.hours, nominate = false, transfer) {
    const { hub, id } = this;
    oneOf(vote, this.voters(), "the next lead");
    if (this.state.slot && this.state.leader && !await this.#finish(this.state.slot)) throw pending();
    if (vote !== id) {
      if (!this.state.leader || this.state.witnesses?.includes(vote)) throw unavailable();
      const through = hub.ledger.vector(), term = this.term();
      const vector = await this.request(vote, { op: "heads", through });
      if (!this.state.leader || this.term() !== term || this.state.slot) throw unavailable();
      if (Object.entries(through).some(([name, n]) => n > (vector[name] ?? 0))) throw problemOf("state", "The target is behind; let it catch up.");
      await this.#save(step(this.state, { op: "resign" }));
      if (!await this.request(vote, { op: "take", named, hours })) throw unavailable();
      return this.status();
    }
    const s = this.state;
    const ballot = { op: "vote", named, hours, transfer: transfer ?? (s.leader ? id : undefined), nominate, vector: hub.ledger.vector() };
    const probes = await this.#reports({ ...ballot, try: true, term: s.term + 1 });
    if (s !== this.state) return;
    const start = step({ ...s, named, hours }, { op: "stand", reports: probes });
    if (start.state.term === s.term) {
      if (nominate || transfer || s.leader) throw unavailable();
      return;
    }
    const sent = this.now();
    await this.#save(start);
    const reports = await this.#reports(ballot);
    if (this.state !== start.state || !contact(sent, this.now())) return;
    const outcome = await this.#save(step(this.state, { op: "recover", reports }));
    if (outcome.joint && this.state.campaign) {
      const next = outcome.joint;
      const votes = await this.#reports({ ...ballot, next }, next);
      await this.#save(step(this.state, { op: "recover", next, reports: votes }));
    }
    if (this.state.recovery) await this.#resume();
    if (!this.state.leader) {
      if (nominate || transfer || s.leader) throw unavailable();
      return;
    }
    this.since = sent.wall;
    this.#leads(sent);
    this.schedule(BEAT);
    const replies = await this.#append({});
    await this.#save(step(this.state, { op: "observe", reports: replies }));
    return this.status();
  }

  async #place(zone, home) {
    const replies = await Promise.allSettled(this.voters().map(id => {
      const msg = { ...this.domain(), op: "place", zone, home };
      return id === this.id ? this.receive(msg, id) : this.request(id, msg);
    }));
    const yes = replies.filter(r => r.value?.ok);
    if (yes.length <= this.voters().length / 2 || !yes.some(r => r.value.backed)) return false;
    return this.propose(() => assign(this.hub, zone, home));
  }

  async place(zone, requested) {
    const split = zone.lastIndexOf(".");
    if (!requested && split > 0) {
      const parent = zone.slice(0, split);
      if (this.writer(parent) !== this.id) throw unavailable("The parent is at another home");
      return { home: this.id, epoch: this.fence(parent) };
    }
    const home = this.id, leader = this.lead(), term = this.term();
    if (!leader) throw unavailable();
    const ok = leader === home ? await this.#place(zone, home) : await this.request(leader, { op: "appoint", zone });
    if (!ok || ok.hub !== home || this.term() !== term || this.lead() !== leader) throw unavailable("Cannot assign this home. " + quorum);
    if (this.hub.ledger.seq(ok.line[0]) < ok.line[1]) await this.hub.ledger.reached({ [ok.line[0]]: ok.line[1] });
    await this.hub.ledger.numbers.refill();
    return { home, epoch: ok.epoch };
  }

  status() {
    const mode = this.state.named ? "named" : this.state.hours ? `turns (${this.state.hours}h)` : "elected";
    const two = this.voters().length === 2 ? ". Both hubs must agree on changes. Each can keep working in its own zones while disconnected." : "";
    return `Lead: ${this.lead() ?? "no majority"}, term ${this.term()}, ${mode}${two}`;
  }
}

export const lead = {
  name: "lead", skill: "swarm-team", needs: [],
  join(hub) { if (hub.peer) { hub.live.helm ??= new Helm(hub); if (!hub.live.successor && !hub.ledger?.picture?.dirty) hub.modules.resource?.syncSupplies?.(hub); } },
  verbs: {
    "lead.show": { right: "see", place: "*", say: "Show the lead, term, voters and waiting decisions",
      eg: ["swarm lead show"], at: "here",
      run(hub) {
        const live = helm(hub);
        return { lead: live.lead(), term: live.term(), voters: live.voters(), pending: !!live.state.slot, summary: live.status() };
      } },
    "lead.vote": {
      right: "own", place: "*", say: "Give one caught-up machine a vote or take it away", eg: ["swarm lead vote studio"],
      args: "<hub> --off?", at: "lead", waits: true,
      async run(hub, { hub: id, off }, caller) {
        if (caller.role !== "user") throw problemOf("right", "Only the owner changes votes");
        return changeVote(hub, id, off);
      }
    },
    "lead.pass": {
      right: "admin", place: "*",
      say: "Hand the lead to a hub that has caught up", eg: ["swarm lead pass studio"], args: "<hub>", may: "lead", waits: true,
      at: (hub, { hub: id }) => helm(hub).lead() ?? id,
      async run(hub, { hub: id }, caller) {
        const local = helm(hub);
        if ((local.state.named || !local.lead()) && caller.role !== "user") throw problemOf("right", "only the user can name a lead");
        return local.lead() ? local.elect(id) : local.elect(id, id, 0, true);
      }
    },
    "lead.mode": {
      right: "own", place: "*",
      say: "Choose a named lead, an election, or turns at regular hours", eg: ["swarm lead mode turns --hours 8"],
      about: { hours: "Rotation interval in hours (turns mode)", to: "Named leader machine ID" },
      args: "<how:(named,elected,turns)> --hours:int --to:text", at: "lead", may: "lead", waits: true,
      async run(hub, { how: mode, hours = 0, to }, caller) {
        if (caller.role !== "user") throw problemOf("right", "only the user changes how the lead is chosen");
        oneOf(mode, ["named", "elected", "turns"], "mode");
        if (hours < 0 || hours && mode === "named" || !hours && mode === "turns") throw problemOf("usage", "give a positive number of hours in turns mode");
        const local = helm(hub);
        return local.elect(to ?? local.id, mode === "named" ? to ?? local.id : null, hours);
      }
    }
  }
};
