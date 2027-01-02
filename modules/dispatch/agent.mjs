import { randomUUID } from "node:crypto";
import { need } from "../../core/rights.mjs";
import { digest } from "../../core/call.mjs";
import { fail } from "../../core/answer.mjs";
import { mask } from "../../core/scrub.mjs";
import { briefing } from "../task.mjs";
import { proposal } from "./lease.mjs";
import { ended } from "./loan.mjs";
import { stillAssigned } from "./purse.mjs";
import { endRemote } from "./wire.mjs";
import { controlOf } from "./member-agent.mjs";
import { bindDelivery, delivery, registerDelivery } from "../history/member.mjs";

const denied = () => fail("right", "An agent needs a current assignment on its own member device.");

async function waitFor(hub, name, kind) {
  const job = hub.work.table.first("WHERE ref=? AND kind=? ORDER BY id DESC", "session/" + name, "session." + kind);
  if (job?.state === "failed") throw Error(job.why);
  if (job && job.state !== "done") await hub.work.wait(job.id);
}

async function* order(hub, { action, id, epoch, name, spec, query, text, batch, request }, from) {
  const lease = hub.tables.lease.get(id), local = hub.modules.resource.here(hub);
  const profile = hub.tables.node_line.get(1);
  if (profile?.state !== "open" || profile.device !== hub.live.node?.device || from.trust !== "swarm" ||
      profile.server !== from.end || !lease?.request.remote || lease.trace !== from.end ||
      lease.node !== local || lease.person !== profile.person || lease.session !== name ||
      JSON.stringify(epoch) !== JSON.stringify(lease.epoch) || !["work", "plan", "repair", "verify"].includes(lease.what)) denied();
  const prior = hub.tables.session.get(name);
  const existing = hub.store.get("SELECT lease,pid FROM shift WHERE session=? ORDER BY n DESC LIMIT 1", name);
  if (prior && existing?.lease !== id) denied();
  if (action === "end") {
    if (prior && !prior.ended) hub.modules.session.close(hub, name, "the task home ended the assignment");
    if (prior) await waitFor(hub, name, "close");
    if (!hub.tables.lease.get(id).ended) await hub.modules.resource.release(hub, id, { clean: true, why: "withdrawn" });
    yield { name, id, ended: true };
    return;
  }
  if (lease.ended != null || lease.state !== "held" || ended(hub, lease) || prior?.ended) denied();
  if (action !== "open") {
    if (!prior || prior.end || prior.person !== lease.person || prior.zone !== lease.zone) denied();
    if (action === "said") {
      yield { name, id, page: hub.modules.session.spoken(hub, prior, query) };
      return;
    }
    if (action === "hand") {
      if (typeof text !== "string" || !text || batch?.ids && !Array.isArray(batch.ids)) denied();
      registerDelivery(hub, lease, request, text);
      const token = batch?.ids?.length && digest([id, batch.ids]);
      const taken = token && prior.noted?.lastBatch === token || await hub.hand(prior, text, batch);
      if (token && taken) {
        const current = hub.tables.session.get(name);
        hub.tables.session.set(name, { noted: { ...current.noted, lastBatch: token } });
      }
      yield { name, id, taken: !!taken };
      return;
    }
    if (!["hold", "go"].includes(action) || !spec?.key) denied();
    if (prior.noted?.controlled !== spec.key) hub.tx(() => {
      if (action === "hold") hub.modules.session.hold(hub, name, spec.why);
      else {
        registerDelivery(hub, lease, spec.request, spec.text);
        hub.modules.session.go(hub, name, spec.text, spec.more);
      }
      const current = hub.tables.session.get(name);
      hub.tables.session.set(name, { noted: { ...current.noted, controlled: spec.key } });
    });
    await waitFor(hub, name, action === "hold" ? "close" : "launch");
    yield { name, id, key: spec.key };
    return;
  }
  if (digest(spec) !== lease.request.digest || spec.account !== lease.request.account ||
      !["plan", "build", "design", "research", "fix", "docs", "verify"].includes(spec.role)) denied();
  if (!prior) {
    const { harness, account, model, effort, role, text, title, boundary, required = [] } = spec;
    if (!hub.modules.context.approved(hub, profile.person, required))
      fail("right", "Review the kit on this device before starting the agent.");
    registerDelivery(hub, lease, spec.request, spec.shared);
    hub.modules.session.open(hub, { name, key: id, person: lease.person, zone: lease.zone, lease: id,
      epoch, slot: lease.what, role, boundary, trust: "work", harness, account, model, effort, text, title,
      kitApprovals: required, shared: spec.shared });
  }
  await waitFor(hub, name, "launch");
  const row = hub.store.get("SELECT n,pid,ended FROM shift WHERE session=? AND lease=?", name, id);
  if (!row?.pid || row.ended) fail("state", "The assigned agent did not start.");
  yield { name, id, shift: row.n };
}

export function listen(hub) {
  if (hub.tables.node_line.get(1)) hub.answer("agent", (body, from) => order(hub, body, from));
}

export function sendAgent(hub, session, request, tasks) {
  const { name, account, harness, model, effort, role, title } = session;
  const target = session.end ?? session.machine;
  const spec = { account, harness, model, effort, role, title, boundary: session.boundary };
  const claim = { ...request, session: name, account, on: target };
  claim.id = proposal(hub, target, claim).id;
  hub.order("dispatch.agent", { side: "agent/" + name, ref: "session/" + name, key: claim.id, data: { claim, spec, tasks } });
}

export function endAgent(hub, { ref }) {
  const name = ref.slice("session/".length), session = hub.tables.session.get(name);
  if (!session?.end) return;
  const lease = hub.tables.lease.first("WHERE session=? AND node=? AND ended IS NULL", name, session.end);
  if (lease) hub.order("dispatch.end", { side: "agent/" + name, ref, key: lease.id, data: { id: lease.id } });
}

async function exchange(hub, lease, action, data, signal) {
  const { id, epoch, node, session: name } = lease;
  const [answer, extra] = await Array.fromAsync(hub.ask(node, "agent", { action, id, epoch, name, ...data }, { signal }));
  if (extra || answer?.name !== name || answer.id !== id) throw Error("Invalid agent receipt");
  return answer;
}

function assigned(hub, s) {
  if (!s?.end || s.ended) return;
  const lease = hub.tables.lease.first("WHERE session=? AND node=? AND person=? AND run IS NULL AND ended IS NULL ORDER BY asked DESC",
    s.name, s.end, s.person);
  if (lease && stillAssigned(hub, lease)) return lease;
}

const SPOKEN_KINDS = new Set(["said", "step"]);
const MAX_WORDS_SIZE = 200;

function cleanWords(page, maxSize) {
  if (!page || typeof page !== "object" || Array.isArray(page)) throw Error("Invalid agent receipt");
  if (!Array.isArray(page.facts) || page.facts.length > maxSize) throw Error("Invalid agent receipt");
  if (page.last != null && (!Number.isSafeInteger(page.last) || page.last < 0)) throw Error("Invalid agent receipt");
  const facts = [];
  for (const item of page.facts) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("Invalid agent receipt");
    if (!Number.isSafeInteger(item.at) || item.at < 0) throw Error("Invalid agent receipt");
    if (typeof item.kind !== "string" || !SPOKEN_KINDS.has(item.kind)) throw Error("Invalid agent receipt");
    if (typeof item.text !== "string") throw Error("Invalid agent receipt");
    if (item.ok != null && item.ok !== 0 && item.ok !== 1 && typeof item.ok !== "boolean") throw Error("Invalid agent receipt");
    if (item.ms != null && (!Number.isFinite(item.ms) || item.ms < 0)) throw Error("Invalid agent receipt");
    facts.push({
      at: item.at,
      kind: item.kind,
      text: mask(item.text),
      ok: item.ok ?? null,
      ms: item.ms ?? null
    });
  }
  return { last: page.last ?? null, facts };
}

export function agentWords(hub, name, query = {}, caller, { localOnly = false } = {}) {
  const s = hub.tables.session.get(name);
  if (!s?.end) return;
  const check = () => { if (caller) need(hub, caller, "work", s.zone); };
  check();
  const maxSize = Number.isSafeInteger(query?.size) && query.size >= 1 && query.size <= MAX_WORDS_SIZE
    ? query.size : MAX_WORDS_SIZE;
  const cleanQuery = {
    ...(query?.since != null && { since: query.since }),
    ...(query?.after != null && { after: query.after }),
    size: maxSize
  };
  const lease = assigned(hub, s);
  if (lease?.state === "held") {
    return exchange(hub, lease, "said", { query: cleanQuery }).then(({ page }) => {
      check();
      if (assigned(hub, hub.tables.session.get(name))?.id !== lease.id) denied();
      return cleanWords(page, maxSize);
    });
  }
  if (!localOnly && !s.ended && hub.peer?.request) {
    const here = hub.ledger?.id ?? hub.peer?.id ?? "here";
    const copies = hub.peer.copies?.() ?? [];
    const candidates = [...new Set([hub.tables.attached?.get(s.end)?.hub, s.hub])]
      .filter(id => id && id !== here && copies.includes(id) && !hub.ledger?.closedAt?.(id));
    if (candidates.length) {
      if (caller && (caller.trust === "outside" || caller.person === "guest" || caller.as === "guest"))
        fail("right", "this entrance is closed");
      const who = caller
        ? { name: caller.name, person: caller.person, trust: caller.trust, end: caller.end, ...(caller.as && { as: caller.as }) }
        : null;
      return (async () => {
        let lastError;
        for (const peer of candidates) {
          try {
            const page = await hub.peer.request(peer, "agent.said", {
              name, query: cleanQuery, who, seen: hub.ledger?.vector?.()
            }, 8000);
            check();
            if (!hub.peer.copies?.().includes(peer) || hub.ledger?.closedAt?.(peer)) fail("away", "its machine is away");
            const latest = hub.tables.session.get(name);
            if (!latest?.end || latest.ended) fail("away", "its machine is away");
            return cleanWords(page, maxSize);
          } catch (error) {
            if (error.code === "right" || error.status === 403 || error.status === 404) throw error;
            lastError = error;
          }
        }
        if (lastError?.message === "Invalid agent receipt") throw lastError;
        fail("away", "its machine is away");
      })();
    }
  }
  fail("away", "its machine is away");
}

export function joinAgent(hub) {
  hub.peer?.handle?.("agent.said", async ({ name, query, who, seen }, from) => {
    if (!hub.peer.copies?.().includes(from) || hub.ledger?.closedAt?.(from)) fail("right", "a full copy is required");
    if (typeof name !== "string" || !name) fail("missing", "there is no such session");
    if (seen && hub.ledger?.reached) await hub.ledger.reached(seen, { ms: 3000 }).catch(() => {});
    let caller = null;
    if (who != null) {
      if (typeof who !== "object" || Array.isArray(who) || typeof who.name !== "string" || !who.name)
        fail("right", "this entrance is closed");
      if (who.trust === "outside" || who.person === "guest" || who.as === "guest")
        fail("right", "this entrance is closed");
      if (who.end != null && (typeof who.end !== "string" || !who.end))
        fail("right", "this entrance is closed");
      const human = who.name === "user" || hub.tables.person.get(who.name)?.state === "open";
      const session = !human && hub.tables.session.get(who.name);
      if (!human && (!session || session.ended || (session.machine !== from && session.hub !== from)))
        fail("right", "this entrance is closed");
      if (session && who.end && session.end && who.end !== session.end)
        fail("right", "this entrance is closed");
      caller = session
        ? { name: session.name, person: session.person ?? "user", trust: session.person && session.person !== "user" ? "member" : "swarm", end: session.end ?? who.end }
        : { name: who.name, person: who.name, trust: who.name === "user" ? "swarm" : "member", ...(who.end && { end: who.end }), ...(who.as && { as: who.as }) };
    }
    const page = await agentWords(hub, name, query ?? {}, caller, { localOnly: true });
    if (!page) fail("away", "its machine is away");
    return page;
  });
}

export async function handAgent(hub, s, text, batch) {
  const lease = assigned(hub, s);
  if (lease?.state !== "held" || s.held || hub.modules.human?.halted(hub, s).length) return false;
  try {
    const input = delivery(hub, s, lease, text, batch?.fullIds ?? batch?.ids,
      [lease.id, "hand", batch?.ids?.length ? batch.ids : randomUUID()]);
    bindDelivery(hub, input, lease);
    const { taken } = await exchange(hub, lease, "hand", { text: input.text, request: input.request, batch });
    return taken === true;
  } catch (error) {
    if (error.status === 503 || error.status === 421 || hub.closing) return false;
    throw error;
  }
}

export function controlAgent(hub, s, action, spec = {}, opts = {}) {
  const lease = assigned(hub, s);
  if (!lease && action === "hold") return;
  if (!lease || action === "go" && lease.state !== "held") fail("away", "its machine is away");
  const key = randomUUID();
  const current = hub.tables.session.get(s.name) ?? s;
  const order = { key, action, spec, ...(opts.halt != null && { halt: opts.halt }) };
  hub.tables.session.set(s.name, { noted: { ...current.noted, control: order } });
  hub.order("dispatch.control", { side: "agent/" + s.name, ref: "session/" + s.name, key,
    data: { id: lease.id, name: s.name, action, spec: { ...spec, key }, ...(opts.halt != null && { halt: opts.halt }) } });
  return key;
}

export const agentJobs = {
  "dispatch.agent": {
    died: "repeat", tries: [5, 30], limit: "2m",
    async run(hub, { data: { claim, spec, tasks } }, signal) {
      const current = () => hub.tables.session.get(claim.session);
      const active = () => {
        const row = current();
        if (!row || row.end !== claim.on || row.person !== claim.person || row.ended || row.held ||
            hub.modules.human?.halted?.(hub, row)?.length || !stillAssigned(hub, claim)) return false;
        if (!claim.proof) return true;
        const proof = hub.tables.proof.get(claim.proof);
        return proof?.state === "asking" && proof.asked.some(a => a.agent === row.name && !a.void);
      };
      if (!active()) return;
      const taskRows = (tasks ?? []).map(id => hub.tables.task.get(id)).filter(Boolean);
      // The assignment binds the required approvals, never executable files or secret values.
      const required = [];
      const kit = hub.modules.context.of(hub, current(), { required });
      const note = hub.modules.context.waitsNote(kit, hub.setting("userLanguage") === "zh");
      spec.text = [current().told, taskRows.length ? briefing(hub, taskRows, current()) : "", note].filter(Boolean).join("\n\n");
      const existing = hub.tables.lease.get(claim.id);
      const input = delivery(hub, current(), claim, "", [], [claim.id, "open", existing?.ended]);
      spec = { ...spec, required, ...(input.request && { request: input.request, shared: input.text }) };
      const specDigest = digest(spec);
      const request = existing && (existing.ended != null || existing.digest !== specDigest)
        ? { ...claim, id: proposal(hub, claim.on, { ...claim, id: undefined, digest: specDigest }).id, digest: specDigest }
        : { ...claim, digest: specDigest };
      await hub.modules.resource.claim(hub, { ...request, kitApprovals: required }, { signal });
      const lease = hub.tables.lease.get(request.id);
      if (!active()) return endAgent(hub, { ref: "session/" + claim.session });
      bindDelivery(hub, input, lease);
      const receipt = await exchange(hub, lease, "open", { spec }, signal);
      if (!Number.isSafeInteger(receipt.shift) || receipt.shift < 1) throw Error("Invalid agent receipt");
      if (!active()) return endAgent(hub, { ref: "session/" + claim.session });
      if (current().state === "starting" || current().noted?.far?.lease !== lease.id)
        hub.modules.session.change(hub, claim.session, { state: "working", opened: hub.now(), shift: receipt.shift });
    },
    failed(hub, { data: { claim } }, error) {
      if (!hub.tables.session.get(claim.session)?.ended) hub.modules.session.hold(hub, claim.session, error.message);
    }
  },
  "dispatch.control": {
    died: "repeat", tries: [5, 30], limit: "2m",
    async run(hub, { data: { id, name, action, spec, halt: haltId } }, signal) {
      const s = hub.tables.session.get(name);
      if (!s || s.ended) return;
      const pending = controlOf(s);
      if (pending && pending.key !== spec.key) return;
      const lease = assigned(hub, s);
      if (lease?.id !== id) return;
      if (action === "go" && spec.text) {
        const input = delivery(hub, s, lease, spec.text, [], [id, "go", spec.key]);
        bindDelivery(hub, input, lease);
        spec = { ...spec, text: input.text, request: input.request };
      }
      const answer = await exchange(hub, lease, action, { spec }, signal);
      if (answer.key !== spec.key) throw Error("Invalid agent receipt");
      if (action === "hold") {
        const latest = hub.tables.session.get(name);
        const cur = controlOf(latest);
        if (latest && !latest.ended && cur?.key === spec.key)
          hub.tables.session.set(name, { noted: { ...latest.noted, control: { ...cur, delivered: true, owed: false } } });
        if (haltId != null) hub.modules.human?.confirmMemberHalt?.(hub, haltId, lease.node);
      }
    },
    failed(hub, { data: { name, action, spec, halt: haltId } }, error) {
      const s = hub.tables.session.get(name);
      const pending = controlOf(s);
      if (!s || s.ended || pending?.key !== spec.key) return;
      if (action === "hold" || s.held) {
        const stillHalted = haltId != null && hub.modules.human?.halted?.(hub, s)?.some(h => h.id === haltId);
        const nextControl = (s.held || stillHalted) ? { ...pending, owed: true } : null;
        hub.tables.session.set(name, { noted: { ...s.noted, control: nextControl } });
        return;
      }
      hub.modules.session.change(hub, name, { state: "waiting", why: error.message, noted: { ...s.noted, control: null } });
    }
  },
  "dispatch.end": {
    died: "repeat", tries: [5, 30], limit: "2m",
    async run(hub, { data: { id } }, signal) {
      const lease = hub.tables.lease.get(id);
      if (!lease || lease.ended != null) return;
      const receipt = await exchange(hub, lease, "end", {}, signal);
      if (receipt.ended !== true) throw Error("Invalid agent receipt");
      await endRemote(hub, lease, "ended at home");
    }
  }
};
