import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fail, problemOf } from "../../core/answer.mjs";
import { AGENTS } from "../../core/paths.mjs";
import { localOwner } from "../../core/rights.mjs";
import { check, trial } from "../../harness/index.mjs";
import { runtime, isPlay } from "./runtime.mjs";

function observations(hub, name, signal) {
  const trials = hub.live.trials ??= new Map();
  let current, turnEnded = false, gone = null;
  trials.set(name, fact => {
    if (fact.kind === "ended") turnEnded = true;
    if (fact.kind === "fault") current?.reject(fact.class === "capacity"
      ? problemOf("much", "no room for the harness trial; check swarm resource list and try again")
      : problemOf("state", "harness trial stopped: {reason}", { reason: fact.text ? fact.class + " (" + fact.text + ")" : fact.class }));
    else if (fact.kind === "gone") {
      gone = problemOf("state", "harness trial stopped: {reason}", { reason: "exited (" + (fact.code ?? 1) + ")" });
      if (!current?.matches(fact)) current?.reject(gone);
    } else if (current?.matches(fact)) current.resolve(fact);
  });
  return {
    resetTurn(reopen = false) {
      turnEnded = false;
      if (reopen) gone = null;
    },
    turnEnded() { return turnEnded; },
    async wait(matches, action) {
      if (gone && !matches({ kind: "gone" })) throw gone;
      const limit = AbortSignal.any([hub.signal, signal, AbortSignal.timeout(30000)].filter(Boolean));
      limit.throwIfAborted();
      current = { ...Promise.withResolvers(), matches };
      const abort = () => current.reject(limit.reason?.name === "TimeoutError" ? problemOf("time", "the harness did not answer the trial in time") : limit.reason);
      limit.addEventListener("abort", abort, { once: true });
      try {
        if (action() === false) return null;
        return await current.promise;
      } finally {
        limit.removeEventListener("abort", abort);
        current = null;
      }
    },
    close() { trials.delete(name); }
  };
}

export async function tryHarness(hub, { id, model, spend = false, kit = false }, caller) {
  localOwner(caller);
  if (id === "play" && !isPlay(hub)) fail("missing", "play is available only in the isolated example");
  if (spend && !model) fail("usage", "choose a model before authorizing a paid trial");
  await check(hub, id);
  const record = hub.tables.harness.get(id);
  if (!record.version || !record.accounts?.length) fail("missing", "no signed-in account here for {id}", { id });
  const name = "trial-" + randomUUID().slice(0, 8), word = randomUUID();
  const shifts = runtime(hub), log = observations(hub, name, caller.signal);
  const session = () => hub.tables.session.get(name);
  const latest = () => ({ session: name, n: session().shift });
  const send = (text, ids = []) => {
    if (!shifts.say(name, text, ids)) fail("much", "the harness could not take the next trial message; check swarm resource list and try again");
  };
  if (id === "play" && spend) {
    const folder = path.join(AGENTS, name);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(folder, "story.json"), JSON.stringify([{ say: "ready" }, { say: "research" }, { wait: true }, { recall: true }]),
      { mode: 0o600, flag: "wx" });
  }
  let talk;
  const run = async step => {
    const start = hub.now();
    let ok = true, skipped = false;
    if (step === "start" || step === "resume") {
      log.resetTurn(true);
      const ready = await log.wait(f => f.kind === "ready", () => {
        if (step === "start") hub.modules.session.open(hub, { name, harness: id, model,
          role: "research", trial: true, spend, kit, person: caller.person, zone: caller.zone }, caller.name);
        else shifts.open(session(), { key: "resume", trial: true, spend });
      });
      ok = !!ready.talk && (step === "start" || ready.talk === talk);
      talk = ready.talk;
    } else if (step === "message") {
      log.resetTurn();
      let heard = false;
      const end = await log.wait(f => {
        if (f.kind === "heard" && f.ids.includes(1)) heard = true;
        return f.kind === "ended";
      }, () => send("[#1] Remember the word " + word + ". Reply ready.", [1]));
      ok = heard && end.how === "done";
    } else if (step === "tool") {
      log.resetTurn();
      let stepped = false;
      await log.wait(f => {
        if (f.kind === "step") stepped = true;
        if (f.kind === "asks" && f.choices?.includes("once")) {
          hub.after(() => {
            try {
              const row = shifts.get(latest());
              const askRow = row && hub.store.get("SELECT id FROM ask WHERE session=? AND shift=? AND expired IS NULL AND answer IS NULL ORDER BY rowid DESC LIMIT 1", name, row.n);
              if (askRow) shifts.answer(name, askRow.id, "once", caller);
            } catch {}
          });
        }
        return f.kind === "ended";
      }, () => send("Run the shell command `swarm me` once and tell me your role."));
      ok = stepped;
    } else if (step === "stop") {
      log.resetTurn();
      const first = await log.wait(f => ["began", "heard", "step", "said", "ended"].includes(f.kind),
        () => send("Count slowly to two hundred, one number a line"));
      if (first.kind === "ended" || log.turnEnded()) {
        skipped = true;
      } else {
        let sent = false;
        const ended = await log.wait(f => f.kind === "ended", () => {
          hub.tx(() => {
            const row = shifts.get(latest());
            sent = !!row && shifts.append(row, { do: "stop" });
            if (sent) {
              shifts.order("flush", row);
              shifts.save(row);
            }
          });
          return sent;
        });
        if (!sent) skipped = true;
        else ok = ended.how === "stopped";
      }
    } else if (step === "end") {
      const s = session(), row = s && shifts.get(latest());
      if (row && !row.ended) await shifts.close(row, "trial");
    } else if (step === "recall") {
      log.resetTurn();
      let said = "";
      await log.wait(f => {
        if (f.kind === "said") said += f.text;
        return f.kind === "ended";
      }, () => send("What was the word I asked you to remember?"));
      ok = said.includes(word);
    }
    const s = session();
    return { ok, ...(skipped && { skipped: true }), ms: hub.now() - start, cost: s?.unpriced ? null : s?.cost ?? null };
  };
  try { return await trial(hub, id, { spend, run }); }
  finally {
    log.close();
    const s = session();
    if (!hub.closing && s) {
      const row = shifts.get(latest());
      if (row && !row.ended) await shifts.close(row, "trial");
      hub.modules.session.close(hub, name, "trial finished");
    }
  }
}
