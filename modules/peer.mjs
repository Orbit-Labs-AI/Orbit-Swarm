import { EventEmitter, once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { checkFile, receipt, renameCopy, resumeTakeover, successionSQL, takeLead } from "../core/succession.mjs";
import { witnessKey } from "../core/backup-crypto.mjs";
import { dirname } from "node:path";
import { nextLocalHourSchedule } from "../core/watch-policy.mjs";
import { CopyProgress } from "../core/copy-progress.mjs";
import { problemOf } from "../core/answer.mjs";
import { hold, originalObject, originals, recover, retire, retired } from "../core/retirement.mjs";
import { visibleObjects } from "../core/window.mjs";
import { cut, prefix } from "../core/closing.mjs";
import { move, resumeMoves } from "../core/home.mjs";
import { PROTOCOL, compareSemver } from "../core/release.mjs";
import pkg from "../package.json" with { type: "json" };
import { expectWipes } from "../core/erasure.mjs";
import { fingerprint, identity, Link, listener, negotiate, records, secure, ssh } from "../core/link.mjs";

const name = /^[a-zA-Z0-9][a-zA-Z0-9._~-]{0,63}$/;
async function* journal(hub, have, from, stream, link) {
  const stop = new AbortController(), end = () => stop.abort();
  const sent = new Set();
  stream.once("close", end);
  try {
    for await (const raw of hub.ledger.stream(have, from, stop.signal)) {
      const entry = JSON.parse(raw);
      if (entry.ack) {
        yield JSON.stringify({ ...entry, objects: [...link.kept] }) + "\n";
        continue;
      }
      for (const digest of entry.snapshot ? [] : hub.ledger.digests(entry)) {
        if (sent.has(digest)) continue;
        const info = hub.peer.content.info(digest);
        if (!info) throw Error("Missing body for the ledger");
        if (info.form < 2) yield JSON.stringify(hub.objects.frame(digest)) + "\n";
        if (sent.size >= 4096) sent.clear();
        sent.add(digest);
      }
      yield raw + "\n";
    }
  } finally {
    stream.off("close", end);
    end();
  }
}

export class Peers extends EventEmitter {
  #night;
  #syncFailures = new Map();
  #drops = new Map();
  #stalled = new Map();
  #offClock;
  #nightSteady = 0;
  #comparing = new Set();
  #remoteComparing = 0;
  links = new Map();
  handlers = new Map();
  sockets = new Set();

  constructor(hub, own) {
    super();
    const { id, seed = id } = own;
    Object.assign(this, { hub, id, seed, own });
    if (hub.store.file === ":memory:") {
      let saved;
      this.keyStore = { read: () => saved, write: record => { saved = record; } };
    } else this.stateDir = dirname(hub.store.file);
    if (id === seed) own.generation = receipt(hub, own.generation);
    hub.peer = this;
    this.handle("ledger", ({ have }, from, stream) => journal(hub, have, from, stream, this.link(from)));
    this.handle("prefix", args => prefix(hub, args));
    this.handle("seal", ({ term, kid, bytes }, from) => {
      const helm = hub.live.helm;
      if (!helm || this.own.witness || !this.copies().includes(from) || from !== helm.state.vote
        || term !== helm.term() || typeof bytes !== "string" || bytes.length !== 44) throw Error("Not the current full-copy lead");
      const install = { kid, key: Buffer.from(bytes, "base64") };
      this.sealKey = witnessKey({ stateDir: this.stateDir, store: this.keyStore, install });
      return { kid: this.sealKey.kid };
    });
    this.handle("object", ({ digest, from }) => this.content.stream(digest, { from }));
    const receive = preview => (msg, from) => hub.ledger.receive(msg.verb, msg.args, msg.caller, msg.key, from, msg, preview);
    this.handle("call", receive(false));
    this.handle("preview", receive(true));
    this.handle("compared", ({ night }, from) => {
      if (this.own.witness || !this.copies().includes(from) || typeof night !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(night))
        throw Error("invalid comparison receipt");
      hub.store.run("UPDATE neighbor SET compared=? WHERE id=?", night, from);
      hub.ledger?.scheduleTrim?.();
      return { ok: true };
    });
    hub.join(id);
    if (!own.witness) this.progress = new CopyProgress(hub);
    if (!own.witness && hub.settings.has("compareAt")) this.#schedule();
    this.content = visibleObjects(hub, hub.store, { shared: true });
    this.#offClock = hub.listen(({ events }) => {
      if (events.some(e => e.kind === "hub.clock" && (!e.origin || e.origin === this.id))) this.recheckClocks();
    });
    hub.signal.addEventListener("abort", () => this.stop(), { once: true });
  }

  handle(kind, fn) { this.handlers.set(kind, fn); }
  syncError(id) { return this.#syncFailures.get(id)?.message; }
  #stalledFollowing(remote, link) {
    const { hub, own } = this, { ledger } = hub, info = link?.info;
    if (!ledger || !info || link.sealed || own.witness) return;
    let older = false;
    try { older = compareSemver(info.version, pkg.version) < 0; } catch {}
    const fresh = !info.heads?.[ledger.seed];
    const behind = ledger.acked(remote, ledger.seed) < ledger.seq(ledger.seed);
    if (!fresh || !behind) { this.#stalled.delete(remote); return; }
    const now = hub.now(), prior = this.#stalled.get(remote);
    const entry = prior && now - prior.at <= 60000 && prior.version === info.version
      ? { ...prior, count: prior.count + 1, at: now }
      : { count: 1, at: now, version: info.version, reported: false };
    this.#stalled.set(remote, entry);
    if (entry.count < 3 || entry.reported) return;
    entry.reported = true;
    const update = older
      ? remote + " runs " + info.version + ", older than this machine's " + pkg.version +
        ", and cannot apply this board's newer built-in types and rulesets. Run swarm update on " + remote + ", then reconnect."
      : remote + " runs " + info.version + " and cannot apply this board's built-in types and rulesets after 3 tries. " +
        "Run swarm update on " + remote + " if it is an older installation, or check it for local work, then reconnect.";
    hub.emit("peer.drift", {
      by: "hub", ref: "machine/" + remote, thing: "machine/" + remote, level: 2, class: "network", code: "version.old",
      text: update, data: { peer: remote, version: info.version, attempts: entry.count }
    });
  }
  #syncFailed(remote, link, error) {
    if (this.hub.closing || link.done || !error || error.name === "AbortError" || error.code === "away"
        || error.message === "ledger stream ended" || error.message === "link closed during replay") return;
    const message = error.message || String(error);
    const prev = this.#syncFailures.get(remote);
    this.#syncFailures.set(remote, { message, count: (prev?.count ?? 0) + 1 });
    if (prev?.message === message) return;
    this.hub.emit("peer.drift", { by: "hub", ref: "machine/" + remote, level: 3, class: "data", code: "peer.sync",
      thing: "machine/" + remote, text: "Sync with " + remote + " failed: " + message, data: { peer: remote, error: message } });
  }
  ids() { return [...this.links.keys()]; }
  voters() { return this.hub.live.helm?.voters() ?? [this.seed]; }
  topology() { return machines(this.hub); }
  witnesses() {
    const other = this.hub.store.all("SELECT id FROM neighbor_witness").map(r => r.id);
    return this.own.witness ? [this.id, ...other] : other;
  }

  sealingKey(kid, optional = false) {
    if (this.own.witness) throw Error("A witness cannot read group lines");
    const active = kid ?? this.hub.store.value("SELECT kid FROM sealing WHERE id=1");
    if (this.sealKey && (!active || active === this.sealKey.kid)) return this.sealKey;
    const selected = witnessKey({ stateDir: this.stateDir, store: this.keyStore, kid: active, optional });
    if (!kid) this.sealKey = selected;
    return selected;
  }

  async distributeKey(exclude, only) {
    const { hub } = this, helm = hub.live.helm;
    if (!helm.state.leader || this.own.witness) throw Error("Only the full-copy lead can provide a witness key");
    const current = exclude ? witnessKey({ stateDir: this.stateDir, store: this.keyStore, rotate: true }) : this.sealingKey();
    const targets = this.copies().filter(id => id !== this.id && id !== exclude && (!only || only === id) && this.links.has(id)
      && !hub.store.value("SELECT 1 FROM closing WHERE ledger=?", id));
    for (const id of targets) {
      const link = this.link(id);
      if (!helm.state.leader || link.sealed) throw Error("The lead or witness role changed");
      const result = await link.request("seal", { term: helm.term(), kid: current.kid, bytes: current.key.toString("base64") });
      if (result?.kid !== current.kid) throw Error("The copy did not confirm the sealing key");
      link.shared = current.kid;
    }
    return current.kid;
  }
  copies() {
    const names = this.hub.store.all("SELECT id FROM neighbor WHERE retired IS NULL").map(p => p.id);
    const excluded = new Set([...this.witnesses(), ...this.hub.live.helm?.state.witnesses ?? []]);
    return [...new Set([this.id, this.seed, ...names])].filter(id => !excluded.has(id) && !this.hub.ledger.closedAt(id));
  }
  recheckClocks() {
    if (this.hub.closing) return;
    for (const [remote, link] of this.links) {
      this.hub.later("clock:" + remote, 0, async () => {
        if (this.links.get(remote) === link) await this.check(link, remote).catch(error => link.close(error));
      });
    }
  }

  recordDrop(remote, error, now = this.hub.now(), { emitBroken = true } = {}) {
    const { hub } = this;
    if (!remote || hub.closing || hub.store?.readOnly || hub.rest) return { broken: false, unsteady: false };
    const thing = "line/" + remote;
    let broken = false, unsteady = false;
    if (emitBroken && error && error.name !== "AbortError") {
      try {
        hub.emit("network.broken", {
          by: "hub", ref: "machine/" + remote, level: 2, class: "network", code: "line.broken", thing,
          text: `Connection to ${remote} broke: ${error.message || String(error)}`,
          data: { peer: remote, error: error.message || String(error), code: "line.broken" }
        });
        broken = true;
      } catch {}
    }
    const list = this.#drops.get(remote) ?? [];
    const cutoff = now - 600_000;
    while (list.length && list[0] < cutoff) list.shift();
    list.push(now);
    this.#drops.set(remote, list);
    if (list.length >= 5) {
      const lastUnsteady = this.hub.live.unsteadyAt?.get(remote) ?? -Infinity;
      if (now - lastUnsteady >= 600_000) {
        (this.hub.live.unsteadyAt ??= new Map()).set(remote, now);
        try {
          hub.emit("network.unsteady", {
            by: "hub", ref: "machine/" + remote, level: 2, class: "network", code: "line.unsteady", thing,
            text: `Connection to ${remote} dropped ${list.length} times within 10 minutes.`,
            data: { peer: remote, drops: list.length, windowSec: 600, code: "line.unsteady" }
          });
          unsteady = true;
        } catch {}
      }
    }
    return { broken, unsteady };
  }

  stop() {
    this.#offClock?.();
    this.#offClock = undefined;
    this.progress?.stop();
    this.hub.at("compare copies");
    this.listener?.close();
    for (const link of this.sockets) link.close();
  }

  async dial({ host, remote, pin, id, witness }) {
    const socket = remote ? ssh(host, remote) : await secure(this.own, host, pin);
    if (this.hub.closing) { socket.destroy(); throw new Error("hub stopped"); }
    return this.attach(socket, { dial: true, expected: id, host, remote, witness });
  }

  retry(id, wait = 500) {
    const { hub } = this, peer = hub.store.get("SELECT * FROM neighbor WHERE id = ?", id);
    if (!peer?.host || hub.closing || peer.recovered || peer.rival || !peer.retired && hub.ledger.closedAt(id)) return;
    hub.later("link:" + id, Math.floor(wait * (1 + Math.random() / 5)), async () => {
      if (this.links.has(id)) return;
      try { await this.dial(peer); }
      catch (error) {
        if (wait === 500 && !(peer.retired && ["ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT"].includes(error.cause?.code)))
          hub.log("restoring link to " + id + ":", error.message);
        this.retry(id, Math.min(30000, wait * 2));
      }
    });
  }
  accept(socket, expected) { this.attach(socket, { expected }).catch(error => this.hub.log("link refused:", error.message)); }

  #hello(clock, generation = this.own.generation, sealed = false) {
    const { hub } = this, helm = hub.live.helm;
    return { hub: this.id, protocol: [PROTOCOL.major, PROTOCOL.max], version: pkg.version, system: process.platform,
      board: generation?.board, life: generation?.life, incarnation: generation?.incarnation,
      capabilities: sealed ? ["sealed"] : ["ledger", "object", "history-v1"], lead: helm?.lead(), term: helm?.term() ?? 0,
      heads: sealed ? undefined : hub.ledger.heads(), erased: sealed ? undefined : hub.ledger.picture.erased,
      at: sealed ? [] : this.own.at ?? [], mark: this.own.mark, clock };
  }

  async trackCompare(fn) {
    this.#remoteComparing++;
    try { return await fn(); }
    finally {
      this.#remoteComparing--;
      if (!this.#remoteComparing) this.hub.ledger?.scheduleTrim?.();
    }
  }

  comparing() {
    if (this.own.witness) return false;
    if (this.#comparing.size || this.#remoteComparing > 0) return true;
    const active = [...this.links.entries()].filter(([, link]) => !link.sealed && !link.info?.paused);
    if (!active.length) return false;
    const compareDue = this.hub.dueAt?.("compare copies");
    if (compareDue != null && compareDue <= this.hub.now()) return true;
    const night = this.#night;
    if (!night) return false;
    const steady = this.hub.clock?.steady?.() ?? Date.now();
    for (const [name, link] of active) {
      if (link.comparing) return true;
      if (this.hub.store.value("SELECT compared FROM neighbor WHERE id=?", name) === night) continue;
      if (this.id < name) return true;
      const since = Math.max(this.#nightSteady, link.onlineSteady ?? 0);
      if (steady - since < 120_000) return true;
    }
    return false;
  }

  async compare(name) {
    const link = this.link(name);
    if (link.sealed) return;
    this.#comparing.add(name);
    try {
      const { hub } = this, picture = hub.ledger.picture;
      const remote = await this.request(name, "digest", {}), here = picture.sums();
      const differences = picture.compare(remote, here);
      const report = link.compared = { at: hub.now(), equal: !differences.length, differences };
      if (!differences.length) return;
      report.repaired = picture.repair(remote, differences) || await this.request(name, "repair", here, 10000);
      hub.emit("peer.drift", { by: "hub", ref: "machine/" + name, level: report.repaired ? 1 : 3,
        class: "data", code: "copies.differ", thing: "store/" + name,
        text: report.repaired ? "Repaired a differing copy from verified history." : "Copies differ. Restore a verified picture before continuing.",
        data: { peer: name, repaired: report.repaired, buckets: differences.length, code: "copies.differ" } });
    } finally {
      this.#comparing.delete(name);
      this.hub.ledger?.scheduleTrim?.();
    }
  }

  // A night's comparison is owed until it is done: a line that is away, paused or behind at that hour makes up for it.
  #schedule() {
    const { hub } = this, nowMs = hub.now(), targetHour = hub.setting("compareAt");
    const timeZone = hub.settings.has("tz") ? hub.setting("tz") : undefined;
    let next = nextLocalHourSchedule({ nowMs, timeZone, targetHour });
    const night = next.at <= nowMs ? next.localDate : Temporal.PlainDate.from(next.localDate).subtract({ days: 1 }).toString();
    if (night !== this.#night) {
      this.#night = night;
      this.#nightSteady = hub.clock?.steady?.() ?? Date.now();
    }
    for (const name of this.links.keys()) this.#owed(name);
    if (next.at <= nowMs) {
      next = nextLocalHourSchedule({ nowMs, timeZone, targetHour, lastRanLocalDate: next.localDate });
    }
    hub.at("compare copies", next.at, () => this.#schedule());
  }

  async #owed(name) {
    const { hub } = this, link = this.links.get(name), night = this.#night;
    if (!night || !link || link.sealed || link.info?.paused || this.id > name || link.comparing) return;
    if (hub.store.value("SELECT compared FROM neighbor WHERE id=?", name) === night) return;
    link.comparing = true;
    let done = false;
    try {
      await this.compare(name);
      hub.store.run("UPDATE neighbor SET compared=? WHERE id=?", night, name);
      await link.request?.("compared", { night }, 5000)?.catch(() => {});
      link.compareDelay = 0;
      done = true;
    } catch (error) {
      if (hub.closing || link.done) return;
      if (error.code !== "cut" && error.code !== "away") return hub.fault("checking copy " + name, error);
      link.compareDelay = Math.min(600000, 2 * (link.compareDelay || 2500));
      hub.later("compare " + name, link.compareDelay, () => this.#owed(name));
    } finally {
      link.comparing = false;
      hub.ledger?.scheduleTrim?.();
      if (done && !hub.closing && !link.done && this.links.get(name) === link && this.#night && this.#night !== night)
        void this.#owed(name);
    }
  }

  async check(link, remote) {
    const { hub, own } = this;
    const sent = this.#hello([hub.now()], own.generation, link.sealed);
    let reply;
    try { reply = await link.request("hello", sent); }
    catch (error) {
      if (!link.done && error.name !== "AbortError" && error.name !== "TimeoutError") throw error;
      throw problemOf("away", "The line to {name} closed. Check swarm link show and try again.", { name: remote });
    }
    if (reply.hub !== remote || !own.generation && hub.ledger.seq(this.seed)) throw problemOf("state", "Missing board history for this copy.");
    if (!link.sealed && hub.tables.history_control?.get(1) && !reply.capabilities?.includes("history-v1"))
      throw problemOf("old", "This board requires shared history support on every full copy.");
    const { board, life, incarnation } = reply;
    const generation = own.generation ?? { board, life, incarnation };
    const info = negotiate({ ...sent, ...generation }, reply, hub.now(), {
      clockWarn: hub.setting("clockWarn"), clockStop: hub.setting("clockStop")
    });
    if (!own.generation) {
      hub.store.tx(() => {
        receipt(hub, generation);
        hub.store.run("UPDATE identity SET own=? WHERE id=1", JSON.stringify({ ...own, generation }));
      });
      own.generation = generation;
      hub.beat?.();
      hub.live.helm?.enroll();
    }
    if (!link.sealed && !info.paused) expectWipes(hub, reply.erased);
    const paused = link.info?.paused;
    link.info = { ...reply, ...info, since: link.info?.since ?? hub.now() };
    if (info.warn) this.emit("clock", remote, info);
    if (Array.isArray(reply.protocol) && reply.protocol[1] < PROTOCOL.max && !hub.closing && !hub.store?.readOnly && !hub.rest) {
      try {
        hub.emit("network.version", {
          by: "hub", ref: "machine/" + remote, level: 2, class: "network", code: "version.old", thing: "line/" + remote,
          text: `Peer ${remote} runs an older protocol version (${reply.protocol[1]} < ${PROTOCOL.max}).`,
          data: { peer: remote, remoteProtocol: reply.protocol, localMax: PROTOCOL.max, code: "version.old" }
        });
      } catch {}
    }
    if (paused !== undefined && paused !== info.paused) return link.close(Error("Peer clock state changed; reconnect"));
    hub.later("clock:" + remote, info.paused ? 2000 : 600000, async () => {
      if (this.links.get(remote) === link) await this.check(link, remote).catch(error => link.close(error));
    });
    return link.info;
  }

  async attach(socket, { dial = false, expected, host, remote: command, witness } = {}) {
    const { hub, id, seed } = this;
    let remote, returning;
    const accepted = Promise.withResolvers();
    const link = new Link(socket, {
      dial, hello: [id, seed, this.own.pin, this.own.witness ? "witness" : "copy"].join(":"),
      handle: async (kind, arg, _, stream) => {
        if (kind === "retire" || kind === "return" || kind === "return.object") {
          if (!await accepted.promise || returning !== "parent") throw Error("Not a verified recovery link");
          return kind === "retire" ? retire(hub, expected, remote, arg)
            : kind === "return" ? originals(hub, arg) : originalObject(hub, arg);
        }
        if (returning) throw Error("Only verified recovery records may travel on this link");
        retired(hub);
        if (kind === "hello" && remote && arg.hub === remote) {
          const received = hub.now();
          const generation = this.own.generation ?? { board: arg.board, life: arg.life, incarnation: arg.incarnation };
          return this.#hello([arg.clock?.[0], received, hub.now()], generation, link.sealed);
        }
        if (!await accepted.promise || link.info.paused) throw Error("Check the peer clocks before proceeding");
        if (link.sealed && (!this.own.witness || kind !== "helm")) throw Error("A witness holds sealed group lines only");
        if (hub.ledger.closedAt(remote)) throw Error("The peer was closed");
        const run = this.handlers.get(kind);
        if (!run || this.links.get(remote) !== link) throw new Error("no such request on this link");
        return run(arg, remote, stream);
      },
      closed: error => {
        accepted.resolve(false);
        this.sockets.delete(link);
        if (this.links.get(remote) !== link) return;
        this.links.delete(remote);
        this.#stalledFollowing(remote, link);
        hub.later("clock:" + remote);
        this.emit("offline", remote, error);
        if (error && !hub.closing) this.recordDrop(remote, error, hub.now(), { emitBroken: false });
        const fail = this.#syncFailures.get(remote);
        this.retry(remote, fail ? Math.min(30000, 500 * 2 ** Math.min(6, fail.count)) : 500);
      }
    });
    this.sockets.add(link);
    try {
      const [other, lead, pin, role] = (await link.ready).split(":");
      if (socket.encrypted && fingerprint(socket.getPeerX509Certificate()) !== pin) throw problemOf("auth", "The certificate does not match the announced code.");
      if (!name.test(other) || other === id) throw problemOf("state", "Check the two hub names and the lead.");
      let paired = expected && hub.store.get("SELECT pin,retired FROM neighbor WHERE id=?", expected);
      // An older takeover may have discarded the address. Re-pair by explicit
      // certificate code only, and never enable the ordinary replication path.
      if (!paired && dial && host && !command && socket.encrypted && expected === other && role === "copy"
        && this.own.recovery?.kind === "takeover" && hub.ledger.closedAt(other)?.why === "takeover") {
        const saved = hub.store.value("SELECT pin FROM hub WHERE id=?", other);
        if (saved && saved !== pin) throw problemOf("auth", "The former machine has a different certificate.");
        paired = { pin, retired: this.own.recovery.id };
        hub.store.tx(() => hub.store.run("INSERT INTO neighbor(id,pin,host,retired) VALUES(?,?,?,?)", other, pin, host, paired.retired));
      }
      if (socket.encrypted && paired?.pin === pin && role === "copy" && !this.own.witness && !this.witnesses().includes(expected)) {
        if (paired.retired && paired.retired === this.own.recovery?.id && lead === other &&
            other.startsWith(expected + "~") && /^[1-9]\d*$/.test(other.slice(expected.length + 1))) {
          const error = this.#split(expected, other);
          // The caller must receive our identity in /return before this side destroys the HTTP/2 session.
          if (!dial) await pause(1000, undefined, { ref: false });
          throw error;
        }
        if (paired.retired && paired.retired === this.own.recovery?.id && other === expected) returning = "heir";
        else if (!paired.retired && !hub.ledger.closedAt(expected) && !hub.store.value("SELECT 1 FROM closing WHERE ledger=?", expected)
          && other === expected + "~" + (this.own.generation?.life + 1) && lead === other) returning = "parent";
        if (returning) {
          remote = other;
          accepted.resolve(true);
          if (returning === "heir") {
            await recover(hub, link, other);
            link.close();
          }
          return other;
        }
      }
      retired(hub);
      if (lead !== seed || (expected && other !== expected) || paired?.retired) throw problemOf("state", "Check the two hub names and the lead.");
      if (hub.ledger.closedAt(other)) throw problemOf("state", "This machine was closed; reconcile its history first.");
      const expectWitness = witness ?? this.witnesses().includes(other);
      if ((role === "witness") !== expectWitness || this.own.witness && expectWitness) throw problemOf("state", "Check the witness role on both machines.");
      link.sealed = !!(this.own.witness || expectWitness);
      remote = other;
      const known = hub.store.value("SELECT pin FROM neighbor WHERE id = ?", remote);
      if (known && known !== pin) throw problemOf("auth", "The certificate changed. Check the other machine's pairing code.");
      link.dial = dial;
      link.kept = new Set();
      await this.check(link, remote);
      const otherLink = this.links.get(remote);
      if (otherLink && (otherLink.dial === dial || (id < remote) !== dial)) throw problemOf("state", "Already connected to {remote}.", { remote });
      if (link.done || hub.closing) throw problemOf("away", "The line to {name} closed. Check swarm link show and try again.", { name: remote });
      this.remember(remote, pin, host, command, expectWitness);
      link.onlineSteady = hub.clock?.steady?.() ?? Date.now();
      this.links.set(remote, link);
      this.progress?.refresh();
      accepted.resolve(true);
      otherLink?.close();
      this.emit("online:" + remote);
      this.#owed(remote);
      if (!link.sealed && !link.info.paused) this.#follow(link, remote).catch(error => {
        this.#syncFailed(remote, link, error);
        link.close(error);
      });
      return remote;
    } catch (error) {
      link.close(error);
      if (dial && expected && !command && !link.remote && !hub.closing) {
        const [listener, dialer] = id === seed && this.own.port ? [id, expected] : [expected, id];
        throw problemOf("state", "The link did not open. On {listener}, run {accept} without --at. Then on {dialer}, run {connect}.", {
          listener, dialer, accept: "swarm link add " + dialer + "=CODE", connect: "swarm link add " + listener + "=CODE --at HOST:PORT"
        });
      }
      throw error;
    }
  }

  // Both have taken over from the same board, so there are two of it. Neither may follow the other: only the owner knows which one goes on.
  #split(id, other) {
    const { hub } = this;
    if (hub.store.value("SELECT rival FROM neighbor WHERE id=?", id) !== other) hub.tx(() => {
      hub.store.run("UPDATE neighbor SET rival=? WHERE id=?", other, id);
      hub.emit("peer.split", { by: "hub", ref: "machine/" + other, level: 3, class: "data", code: "two.boards", data: { own: this.id, other, code: "two.boards" },
        text: other + " took over the same board on its own: there are two boards now. Choose the one that goes on. On the other machine run swarm server export FOLDER, then swarm server retire --yes." });
    });
    return problemOf("state", "{other} took over the same board on its own. Choose which of the two goes on.", { other });
  }
  remember(id, pin, host, remote, witness = false) {
    const { store } = this.hub;
    const known = store.value("SELECT pin FROM neighbor WHERE id = ?", id);
    if (known && known !== pin) throw problemOf("auth", "The certificate changed. Check the other machine's pairing code.");
    store.run("INSERT OR IGNORE INTO neighbor(id,pin) VALUES (?,?)", id, pin);
    if (witness) {
      store.run("INSERT OR IGNORE INTO neighbor_witness VALUES(?)", id);
      this.hub.live.helm?.enroll();
    }
    if (host) store.run("UPDATE neighbor SET host=?,remote=? WHERE id=?", host, remote ?? null, id);
  }

  async #follow(link, from) {
    const { ledger, objects } = this.hub;
    const stream = await link.stream("ledger", { have: ledger.vector() });
    const frames = new Map();
    let buffered = 0;
    let first = true;
    for await (const { raw, entry } of records(stream, 256 * 1024 * 1024)) {
      if (entry.ack) {
        const { board, life, incarnation } = link.info;
        ledger.ack(from, entry.ack, this.copies(), { board, life, incarnation, objects: entry.objects });
        if (ledger.acked(from, ledger.seed) > 0) this.#stalled.delete(from);
        const helm = this.hub.live.helm, initial = first && !!ledger.seq(ledger.seed);
        const kid = helm?.state.leader && ledger.acked(from, ledger.group) >= ledger.seq(ledger.group)
          && this.hub.store.value("SELECT kid FROM sealing");
        const share = kid && link.shared !== kid && !link.sharing && !helm.state.slot;
        if (initial || share) {
          first = false;
          if (share) link.sharing = true;
          this.hub.after(async () => {
            try {
              if (initial && (this.seed === this.id && !helm?.state.leader || helm?.state.leader && !helm.state.slot)) await helm?.tick();
              if (link.done) return;
              if (share) {
                await helm.barrier();
                link.shared = await this.distributeKey(undefined, from);
              }
              if (initial && !helm?.state.slot) await ledger.numbers.refill();
              if (initial && !link.done) {
                this.emit("copyReady", from);
                await ledger.calls.retry();
              }
            } catch (error) {
              if (this.hub.closing || error.code === "maybe" || link.done && (error.name === "AbortError" || error.code === "away")) return;
              if (share && error.code === "away") link.keyPending = true;
              else throw error;
            } finally {
              if (share) {
                link.sharing = false;
                if (link.shared === kid) link.keyPending = false;
              }
            }
          });
        }
      } else if (entry.object) {
        buffered += raw.length;
        if (buffered > 16 * 1024 * 1024) throw Error("Too many unclaimed bodies");
        frames.set(entry.object, entry);
      } else if (!entry.tick) {
        const digests = ledger.digests(entry);
        for (const digest of digests) {
          if (frames.has(digest) || entry.objects?.some(frame => frame.object === digest) || objects.info(digest)?.kept) continue;
          const body = await link.stream("object", { digest, from: 0 }, AbortSignal.timeout(30000));
          await objects.put(body, { digest, kept: true });
        }
        if (this.links.get(from) !== link || link.info.paused) throw Error("link closed during replay");
        let verifiedClock = false;
        if (!entry.snapshot && ledger.future(entry)) {
          const known = link.info.heads?.[entry.from]?.[0] ?? 0;
          if (entry.n > known) {
            await this.check(link, from);
            if (link.done || this.links.get(from) !== link || link.info.paused) throw Error("link closed during replay");
          }
          verifiedClock = true;
        }
        ledger.apply(entry.snapshot ? entry : raw, {
          source: from, decided: entry.from === ledger.group, verifiedClock,
          frames: frames.size ? new Map(frames) : undefined
        });
        this.#syncFailures.delete(from);
        if (entry.snapshot || entry.rows?.some(([table]) => table === "home" || table === "ended")) await resumeMoves(this.hub);
        frames.clear();
        buffered = 0;
        for (const digest of digests) {
          if (link.kept.size >= 4096) link.kept.delete(link.kept.values().next().value);
          link.kept.add(digest);
        }
      }
    }
    throw new Error("ledger stream ended");
  }

  link(id) {
    const link = this.links.get(id);
    if (link?.info?.paused) throw problemOf("away", "Check the peer clocks before proceeding");
    if (!link) throw problemOf("away", "no link to {name}; check swarm link show or work in a local zone", { name: id });
    return link;
  }

  async request(id, kind, arg, timeout) { return this.link(id).request(kind, arg, timeout); }

  async call(id, verb, args, caller, key) {
    const signal = AbortSignal.timeout(30000);
    for (;;) {
      const link = this.link(id);
      try {
        const reply = await link.request("call", { verb, args, caller, key }, 30000);
        await this.hub.ledger.wait(reply.origin, reply.seq, signal);
        return reply.result;
      } catch (error) {
        if (!link.done || signal.aborted) throw error;
        if (!this.links.has(id)) await once(this, "online:" + id, { signal });
      }
    }
  }
}

async function start(hub, own, fresh = false) {
  let server;
  if (own.port != null) {
    server = listener(own, (socket, pin) => {
      const id = hub.store.value("SELECT id FROM neighbor WHERE pin = ?", pin);
      if (!id) return socket.destroy();
      hub.peer.accept(socket, id);
    });
    server.listen(own.port, own.bind);
    try { await once(server, "listening"); }
    catch (error) {
      if (error.code === "EADDRINUSE") throw problemOf("clash", "The link port is busy. Choose another port or use --port 0.");
      throw error;
    }
    own.port = server.address().port;
  }
  try {
    const peers = hub.store.tx(() => {
      if (fresh && own.seed !== own.id) {
        const tables = Object.values(hub.modules).flatMap(m => m.shared ?? []);
        if (tables.some(t => hub.store.value(`SELECT 1 FROM ${t} LIMIT 1`))) throw new Error("join from a fresh root; cannot merge two histories");
      }
      const peers = new Peers(hub, own);
      if (fresh) hub.store.run("INSERT INTO identity VALUES (1,?)", JSON.stringify(own));
      return peers;
    });
    peers.listener = server;
    const successor = hub.store.value("SELECT successor FROM superseded WHERE id=1");
    if (successor) hold(hub, successor);
    else await resumeTakeover(hub);
    for (const { id } of hub.store.all("SELECT id FROM neighbor WHERE host IS NOT NULL")) peers.retry(id);
    return peers;
  } catch (error) { server?.close(); throw error; }
}

const local = (say, example, args, about, run) => ({
  say, eg: [example], args, about, right: "own", waits: true, at: "here",
  async run(hub, args, caller) {
    if (caller.role !== "user") throw problemOf("right", "only the user can pair machines");
    return run(hub, args);
  }
});

const code = ({ id, pin }) => id + "=" + pin;

function machineRow(row, lang) {
  const zh = lang === "zh", line = [row.id, row.online ? (zh ? "在线" : "online") : (zh ? "离线" : "offline")];
  if (row.pinnedBytes) {
    const mb = Math.ceil(row.pinnedBytes / 1024 / 1024);
    line.push(zh ? `需保留 ${mb} MiB 账本，已暂停大批写入。` : `Keeping ${mb} MiB of ledger history. Bulk writes are paused.`);
  }
  if (row.behind?.seconds >= 300) {
    const n = Math.floor(row.behind.seconds / 60);
    line.push(zh ? `副本落后 ${n} 分钟，尚差 ${row.behind.lines} 条。` : `The copy is ${n} minutes and ${row.behind.lines} lines behind.`);
  }
  if (row.version) {
    line.push(row.version);
    if (row.version !== pkg.version) line.push(zh ? "与本机版本 " + pkg.version + " 不同。" : "different from this machine's " + pkg.version + ".");
  }
  if (row.paused || row.clockWarn) {
    const ms = Math.abs(row.clock), fast = row.clock > 0;
    const [unit, scale] = ms >= 86400000 ? ["day", 86400000] : ms >= 3600000 ? ["hour", 3600000] : ["second", 1000];
    const offset = new Intl.NumberFormat(zh ? "zh" : "en", { style: "unit", unit, unitDisplay: "long", maximumFractionDigits: 1 }).format(ms / scale);
    line.push(zh ? "时钟" + (fast ? "快" : "慢") + "了" + offset + (row.paused ? "，同步已暂停。" : "。")
      : "The clock is " + offset + (fast ? " fast" : " slow") + (row.paused ? "; sync is paused." : "."));
  }
  if (row.compared?.differences.length) line.push(row.compared.repaired
    ? (zh ? "已按历史修复副本。" : "Copy repaired from history.") : (zh ? "副本不一致，需要核对。" : "The copies differ; review is needed."));
  return [...line, row.state, row.title, row.since].filter(v => v != null);
}

function machines(hub) {
  const { peer, ledger, live: { helm } } = hub;
  if (!peer || !helm) return { lead: null, term: 0, voters: [], waits: [], rows: [] };
  const online = new Set(peer.ids()), voters = helm.voters(), heads = ledger.vector();
  const homes = new Map();
  for (const { zone, hub: name } of hub.store.all(`SELECT zone,hub FROM home h
    WHERE NOT EXISTS (SELECT 1 FROM home WHERE zone=h.zone AND epoch>h.epoch)`)) {
    if (!homes.has(name)) homes.set(name, []);
    homes.get(name).push(zone);
  }
  const rows = [...new Set([...helm.copies(), ...voters])].sort().map(id => {
    const own = id === helm.id, link = peer.links?.get(id), info = link?.info;
    const behind = !own && peer.progress && !helm.state.witnesses?.includes(id) ? peer.progress.behind(id, heads) : { lines: 0, seconds: 0 };
    return { id, kind: helm.state.witnesses?.includes(id) ? "witness" : "copy", votes: voters.includes(id), always: id === peer.seed,
      online: own || online.has(id), since: info?.since, behind, homes: homes.get(id) ?? [],
      pinnedBytes: own ? ledger.pinnedBytes() : undefined,
      clock: own ? 0 : info?.offset, clockWarn: !!info?.warn, uncertainty: info?.uncertainty, paused: !!info?.paused,
      version: own ? pkg.version : info?.version, protocol: own ? [PROTOCOL.major, PROTOCOL.max] : info?.protocol,
      compared: link?.compared, keyPending: !!link?.keyPending, strays: hub.store.value("SELECT count(*) FROM stray WHERE name=?", id),
      ...(!own && !online.has(id) && peer.syncError(id) ? { state: peer.syncError(id) } : {}) };
  });
  const former = hub.store.all("SELECT id,recovered,rival FROM neighbor WHERE retired IS NOT NULL");
  for (const { id, recovered, rival } of former) if (!rows.some(r => r.id === id))
    rows.push({ id, kind: "former", votes: false, online: false, recovered, state: rival ? "took over too, as " + rival + ": choose one" : recovered ? "returned" : "awaiting return" });
  return { lead: helm.lead() ?? null, term: helm.term(), voters, waits: helm.state.slot ? ["decision"] : [],
    successor: hub.live.successor, rows };
}

export const peer = {
  name: "peer", skill: "swarm-team", needs: [],
  events: {
    "peer.drift": { keep: "year", local: true }, "peer.split": { keep: "ever", local: true },
    "machine.behind": { keep: "month", local: true }, "machine.level": { keep: "month", local: true },
    "peer.gap": { keep: "year", local: true }, "peer.filled": { keep: "month", local: true }
  },
  settings: {
    ledgerKeep: { value: 24, say: "hours to keep confirmed ledger lines", validate(hours) {
      if (!Number.isSafeInteger(hours) || hours < 0) throw problemOf("usage", "Give a nonnegative number of hours.");
    } },
    ledgerMost: { value: [1024, 14], say: "megabytes and days to retain for a lagging copy", validate(limits) {
      if (!Array.isArray(limits) || limits.length !== 2 || !limits.every(n => Number.isSafeInteger(n) && n > 0))
        throw problemOf("usage", "Give a positive number of megabytes and days.");
    } },
    compareAt: { value: 3, say: "local hour of the nightly comparison between full copies", validate(hour) {
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw problemOf("usage", "Give a whole hour from 0 to 23.");
    } },
    clockWarn: { value: 2, say: "seconds of clock disagreement before warning" },
    clockStop: { value: 60, say: "seconds of clock disagreement before pausing replication" }
  },
  sql: successionSQL + `CREATE TABLE IF NOT EXISTS neighbor (id TEXT PRIMARY KEY, host TEXT, pin TEXT, remote TEXT, retired TEXT, recovered INTEGER, rival TEXT, compared TEXT);
    CREATE TABLE IF NOT EXISTS superseded(id INTEGER PRIMARY KEY CHECK(id=1),receipt TEXT,successor TEXT,incarnation TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS neighbor_witness (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, own TEXT NOT NULL);`,
  start(hub) {
    const own = hub.store.value("SELECT own FROM identity WHERE id=1");
    if (own) {
      const saved = JSON.parse(own);
      if (checkFile(hub, saved)) return start(hub, saved);
    }
  },
  check(hub, verb) {
    if (hub.live.restarting && verb.name !== "lead.take") throw problemOf("state", "Restart to open the new machine.");
    if (hub.live.copied && verb.name !== "link.rename") throw problemOf("state", "This is a copy. Choose a new name before use.");
  },
  reads: {
    machines: { command: "link.show", row: machineRow, right: "admin", place: "*", say: "Show paired machines, clocks and progress",
      eg: ["swarm link show"], run(hub, _, view = {}) {
      if (hub.access) {
        if (hub.access.global !== 5) throw Error("Only an administrator can read machines");
        return hub.machines ?? machines(hub);
      }
      if (!view.owner) throw Error("Only an administrator can read machines");
      const result = machines(hub);
      if (hub.peer?.own?.pin && !hub.live.successor) result.code = code(hub.peer.own);
      if (hub.ledger) {
        result.returns = hub.store.all(`SELECT ledger,n,ref,became,at FROM returned
          ORDER BY at DESC,ledger,n DESC LIMIT 200`);
        result.returnedTotal = hub.store.value("SELECT count(*) FROM returned");
        for (const row of result.rows) {
          if (row.id === hub.peer?.id && result.successor) row.state = "superseded by " + result.successor;
          if (row.kind !== "former") continue;
          const first = result.returns.find(item => item.ledger === row.id && item.became === "listed" && item.ref);
          if (first) row.title = "Review " + first.ref + " with swarm --json link show";
        }
      }
      return result;
    } }
  },
  verbs: {
    "lead.take": { right: "own", at: "here", waits: true, args: "--confirm:text", eg: ["swarm lead take"],
      say: "review the missing voters, then confirm a disaster takeover on this full copy", run: takeLead },
    "link.rename": { right: "own", at: "here", waits: true, args: "<name:text>", eg: ["swarm link rename study"],
      say: "give a copied machine its own name and pairing key", async run(hub, args, caller) {
        if (!name.test(args.name) || args.name in Object.prototype) throw problemOf("usage", "Choose a short machine name");
        return renameCopy(hub, args.name, caller);
      } },
    "link.cut": {
      right: "own", place: "*", at: "lead", waits: true, args: "<hub> --gone? --lost? --confirm:text",
      say: "Confirm and close a machine at its last verified position", eg: ["swarm link cut studio --gone"],
      run: async (hub, { hub: id, ...options }, caller) => cut(hub, { ...options, id }, caller)
    },
    "zone.move": {
      right: "admin", args: "<zone:zone> --home!:text", at: "lead", waits: true,
      say: "Hand a zone to another full copy", eg: ["swarm zone move docs --home studio"],
      run: async (hub, { zone, home }, caller) => move(hub, zone, home, caller)
    },
    "link.check": { row: machineRow,
      right: "admin", place: "*", at: "here", waits: true, args: "[hub]", eg: ["swarm link check"],
      say: "Check peer clocks, versions and tables at the same cut",
      async run(hub, { hub: id }) {
        const peer = hub.peer;
        if (!peer) throw problemOf("state", "Run link init before checking the links");
        for (const name of id ? [id] : peer.ids()) {
          const link = peer.links.get(name);
          if (!link) throw problemOf("away", "no link to {name}; check swarm link show or work in a local zone", { name });
          const info = await peer.check(link, name);
          if (info && !info.paused) {
            try { await peer.compare(name); }
            catch (error) {
              if (error.code !== "cut") throw error;
              throw problemOf("state", "The copies are at different positions. Wait for them to catch up before comparing.");
            }
          }
        }
        return machines(hub);
      }
    },
    "link.init": local("Set up a named hub and print its pairing code", "swarm link init studio --port 4545",
      "<name:text> --port:int --bind:text --lead:text --witness?", { lead: "Name of the first full copy" }, async (hub, args) => {
      const { name: id, lead: seed = id, port, bind = "127.0.0.1", witness } = args;
      if (port != null && (port < 0 || port > 65535)) throw problemOf("usage", "Choose a port from 0 to 65535.");
      if (witness && seed === id) throw problemOf("usage", "A witness needs the name of a full copy as --lead");
      if (hub.peer) throw problemOf("state", "already set up; run swarm link show");
      if (![id, seed].every(x => name.test(x) && !(x in Object.prototype))) throw problemOf("usage", "use short machine names such as main and mini");
      const own = { id, seed, port, bind, witness, ...identity() };
      await start(hub, own, true);
      return code(own) + (own.port ? " " + bind + ":" + own.port : "");
    }),
    "link.add": local("Pair over SSH or use the other hub's code and address for TLS", "swarm link add studio",
      "<host:text> --at:text --remote:text --node? --witness?", { at: "The peer's host and port" }, async (hub, args) => {
      if (args.node) throw problemOf("usage", "Use swarm join CODE on a member machine. A member never receives a full peer link.");
      if (!hub.peer) throw problemOf("state", "run swarm link init first");
      const { host, at, remote, witness } = args;
      if (!host.includes("=") && !at) return "linked to " + await hub.peer.dial({ host, remote: remote ?? "swarm", witness });
      const [id, pin] = host.split("=");
      if (!name.test(id) || id === hub.peer.id || !/^[0-9a-f]{64}$/.test(pin)) throw problemOf("usage", "paste the other hub's code from swarm link show");
      if (at) {
        await hub.peer.dial({ host: at, pin, id, witness });
        return hub.store.value("SELECT recovered FROM neighbor WHERE id=?", id) ? "recovered from " + id : "linked to " + id;
      }
      hub.peer.remember(id, pin, null, null, witness);
      return "listening for " + id;
    }),
  }
};
