import { isDeepStrictEqual } from "node:util";
import { Table } from "./store.mjs";

function timeout(limit = 60000) {
  if (typeof limit === "number") return limit;
  const [, n, unit] = /^(\d+)(ms|s|m|h)$/.exec(limit);
  return Number(n) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[unit];
}

export function outcome(state, result) {
  if (state === "done") return result;
  if (state === "unsure" || state === "maybe") throw Object.assign(Error("this may have happened; look before you repeat it"), { code: "maybe" });
  if (state === "returned") throw Object.assign(Error("this call came back and waits in the review list"), { code: "returned", status: 409 });
  throw Object.assign(Error(result?.message ?? "the job failed"), { code: result?.code });
}

export class Jobs {
  #waiters = new Map();
  #running = new Map();
  #queued = false;
  #hold;
  constructor(hub) {
    this.hub = hub;
    this.table = new Table(hub.store, "job", { json: ["data", "more"] });
  }

  #completion(id) {
    const pending = Promise.withResolvers();
    // An order may be fire-and-forget. Construct the rejection only when somebody awaits it.
    this.hub.after(() => {
      if (!this.#waiters.has(id)) this.#waiters.set(id, new Set());
      this.#waiters.get(id).add(pending.resolve);
    });
    let done;
    return () => done ??= pending.promise.then(({ state, result }) => outcome(state, result));
  }

  wait(id) { return this.#completion(id)(); }

  stop(error) {
    this.resume();
    for (const waiters of this.#waiters.values())
      for (const resolve of waiters) resolve({ state: "failed", result: error });
    this.#waiters.clear();
  }

  order(kind, { key, data = null, side = null, ref = null, by = null, at, trace }, cause) {
    const h = this.hub, spec = h.jobs.get(kind);
    if (!spec) throw Error("unknown job " + kind);
    if (key == null || !String(key)) throw Error("a job needs a key");
    key = String(key);
    const now = h.now(), next = at ?? now, hop = cause?.hop ?? 0;
    trace ??= cause?.trace ?? null;
    const prior = this.table.first("WHERE kind=? AND key=?", kind, key);
    let id = prior?.id;
    if (!prior) {
      id = this.table.add({ kind, key, side, ref, data, by, at: now, next, trace, hop, state: "open" });
    } else {
      if (side !== prior.side || ref !== prior.ref || !spec.coalesce && !isDeepStrictEqual(data, prior.data))
        throw Object.assign(Error("this key was used for another command"), { code: "again" });
      if (prior.state === "unsure" || prior.state === "failed") outcome(prior.state, { message: prior.why });
      if (spec.coalesce) {
        if (prior.state === "open" && !prior.attempt) this.table.set(id, { data, next, trace, hop });
        else this.table.set(id, { more: { data, next, trace, hop: Math.max(hop, prior.hop + 1) } });
      }
    }
    h.after(() => this.kick());
    const complete = this.#completion(id);
    return { id, get done() { return complete(); } };
  }

  retry(id, { absent = false, fenced = false } = {}) {
    const h = this.hub;
    return h.commit(() => {
      const row = this.table.get(id);
      if (row?.state === "unsure" && !(absent && fenced)) outcome("unsure");
      if (row?.state !== "failed" && row?.state !== "unsure") throw Error("the job is not waiting for a retry");
      this.table.set(id, { state: "open", tries: 0, began: null, next: h.now(), why: null });
      h.after(() => this.kick());
      const complete = this.#completion(id);
      return { id, get done() { return complete(); } };
    });
  }

  resume() {
    this.#hold?.resolve();
    this.#hold = undefined;
  }

  #gate() {
    const gate = this.hub.live.far;
    if (gate?.fence) return gate.fence.promise;
    if (gate?.truncating && gate.checking) return gate.checking;
    if (!gate?.full) return;
    return gate.checking ?? (this.#hold ??= Promise.withResolvers()).promise;
  }

  kick() {
    if (this.#queued || this.hub.closing || this.hub.rest) return;
    this.#queued = true;
    queueMicrotask(() => {
      const gate = this.#gate();
      this.#queued = false;
      if (this.hub.starting || this.hub.closing || this.hub.rest) return;
      if (gate) gate.then(() => this.kick(), error => this.hub.fault("starting jobs", error));
      else this.#pump();
    });
  }

  #pump() {
    const h = this.hub, now = h.now();
    const kinds = new Map();
    for (const { kind } of this.#running.values()) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    for (const [kind, spec] of h.jobs) {
      if (this.#running.size >= 64) break;
      const count = kinds.get(kind) ?? 0, slots = Math.min(64 - this.#running.size, (spec.most ?? 8) - count);
      if (slots <= 0 || h.resting?.has(spec.module)) continue;
      if (h.store.value("SELECT 1 FROM rest WHERE step IN (?,?)", "job " + kind, spec.module)) continue;
      const ready = this.table.all(`WHERE kind=? AND (state='begun' OR (state='open' AND next<=? AND
        (side IS NULL OR NOT EXISTS (SELECT 1 FROM job AS other WHERE other.kind=job.kind
         AND other.side=job.side AND other.state IN ('begun','unsure'))))) ORDER BY state,next,id LIMIT ?`,
        kind, now, slots + count);
      let left = slots;
      for (const job of ready) {
        const { id, side } = job;
        if (this.#running.has(id)) continue;
        const recovering = job.state === "begun";
        if (!recovering) {
          if (side != null && this.table.first("WHERE kind=? AND side=? AND state IN ('begun','unsure')", kind, side)) continue;
          Object.assign(job, { attempt: job.attempt + 1, state: "begun", began: now });
          h.commit(() => this.table.set(id, { attempt: job.attempt, state: "begun", began: now }));
        }
        this.#running.set(id, job);
        this.#launch(spec, job, recovering).then(() => {
          this.#running.delete(id);
          if (!h.readOnly) this.kick();
        }, error => {
          this.#running.delete(id);
          if (!h.closing && !h.readOnly) h.fault(kind, error);
        });
        if (!--left) break;
      }
    }
    const next = h.store.value("SELECT min(next) FROM job WHERE state='open' AND next>?", now);
    h.at("jobs", next ?? undefined, () => this.kick());
  }

  async #launch(spec, job, recovering) {
    const h = this.hub;
    await h.flushed();
    if (h.closing) return;
    const cancel = new AbortController(), grace = new AbortController(), key = "job " + job.id;
    const signal = AbortSignal.any([h.signal, cancel.signal]);
    const fenced = Promise.withResolvers();
    signal.addEventListener("abort", () => {
      if (h.closing) fenced.resolve("stop");
      else h.clock.later(key, 10000, () => {
        grace.abort();
        fenced.resolve("unsure");
      }, false);
    }, { once: true });
    h.clock.later(key, timeout(spec.limit), () => cancel.abort(), false);
    const execute = async () => {
      let failure;
      if (!recovering) {
        try { return { state: "done", result: await spec.run(h, job, signal) }; }
        catch (error) { failure = error; }
        if (failure.gateUntil) return { state: "gate", result: failure };
        if (failure.noEffect || failure.retryAfter != null) return { state: "retry", result: failure };
      }
      if (spec.died === "repeat") return { state: "retry", result: failure };
      if (spec.died === "look") {
        try {
          const lookup = AbortSignal.any([h.signal, grace.signal]);
          lookup.throwIfAborted();
          const got = await spec.look(h, job, lookup);
          if (got?.absent && got.fenced) return { state: "retry", result: failure };
          if (got != null && got !== false && !got.absent && !got.unsure) return { state: "done", result: got };
        } catch (error) { failure = error; }
      }
      return { state: "unsure", result: failure };
    };
    const outcome = await Promise.race([execute(), fenced.promise]);
    h.at(key);
    if (h.closing || h.readOnly) return;
    for (let gate; (gate = this.#gate());) {
      await gate;
      if (h.closing || h.readOnly) return;
    }
    const { state = "unsure", result } = outcome;
    const finish = (state, result) => h.commit(() => {
      const current = this.table.get(job.id);
      if (current?.state !== "begun" || current.attempt !== job.attempt) return;
      this.#finish(spec, current, state, result);
    });
    try { finish(state, result); }
    catch (error) {
      if (h.closing || h.store.failure || state === "unsure") throw error;
      // A failed acknowledgement does not undo a successful action outside this process.
      finish("unsure", error);
    }
  }

  #finish(spec, job, state, result) {
    const { id } = job, h = this.hub, now = h.now();
    if (state === "gate" && result.gateUntil > now) return this.table.set(id, { state: "open", next: result.gateUntil });
    if (state === "gate") state = "retry";
    const tries = job.tries + 1;
    let why = result?.message ?? "the hub stopped during the job";
    if (state !== "done") {
      const code = result?.code ?? result?.error;
      if (state !== "retry" || result) {
        h.emit("hub.fault", { ref: job.ref, level: 2, text: why, code, data: { step: job.kind, ...(code && { code }) } });
        h.count("hub.fault");
      }
      if (state === "retry") {
        const backoff = spec.tries ?? [1, 10, 60];
        const delay = Array.isArray(backoff) ? backoff[tries - 1] : tries < backoff ? 1 : undefined;
        if (delay != null || result == null) return this.table.set(id, {
          state: "open", next: now + (result ? (result.retryAfter ?? delay * 1000) : 0), tries, why,
        });
        state = "failed";
      }
      if (state === "failed" || state === "unsure" && spec.unsure === true) {
        try {
          h.isolate(job.kind, job, () => spec.failed?.(h, job, result ?? Error(why)));
        } catch (error) {
          if (h.closing || h.store.failure) throw error;
          // The hook's savepoint rolled back. End the attempt without replaying the effect.
          state = "unsure";
          why = error.message;
          h.emit("hub.fault", { ref: job.ref, level: 2, text: why, code: error.code, data: { step: job.kind, ...(error.code && { code: error.code }) } });
          h.count("hub.fault");
        }
      }
      this.table.set(id, { state, tries, why });
      result = { message: why, code };
    } else {
      const value = h.isolate(job.kind, job, () => spec.done?.(h, job, result));
      if (value !== undefined) result = value;
      const more = this.table.get(id).more;
      if (!more) this.table.drop(id);
      else this.table.set(id, { ...more, state: "open", more: null, tries: 0, why: null, began: null });
    }
    h.store.run("UPDATE answer SET state=?,body=?,at=? WHERE state='begun' AND body=?",
      state, JSON.stringify(result) ?? null, now, String(id));
    const waiters = this.#waiters.get(id);
    h.after(async () => {
      // A manual retry can acquire the same id while the old outcome waits for disk.
      this.#waiters.delete(id);
      const settled = await h.flushed().then(() => ({ state, result }), error => ({ state: "failed", result: error }));
      for (const resolve of waiters ?? []) resolve(settled);
    });
  }
}
