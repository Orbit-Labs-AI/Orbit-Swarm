import { mailbox } from "../../core/mail.mjs";

function caughtUp(hub, machine) {
  const link = hub.peer?.links.get(machine);
  return link && !link.sealed && !link.info.paused && hub.ledger.seq(machine) >= (link.info.heads?.[machine]?.[0] ?? 0);
}

// One listener per missing peer, no matter how many questions are due.
function onReplay(hub, machine, resume) {
  const waits = mailbox(hub).replay ??= new Map();
  if (!waits.has(machine)) {
    const callbacks = new Set(), event = "online:" + machine;
    let off;
    const close = () => {
      off?.();
      hub.peer.off(event, check);
      waits.delete(machine);
    };
    function check() {
      if (!caughtUp(hub,machine)) {
        if (hub.peer.links.has(machine)) off ??= hub.listen(check);
        return;
      }
      close();
      for (const wake of callbacks) hub.after(wake);
    }
    waits.set(machine, { callbacks, close });
    hub.peer.on(event,check);
    if (hub.peer.links.has(machine)) off = hub.listen(check);
  }
  const {callbacks,close} = waits.get(machine);
  callbacks.add(resume);
  return () => { if (callbacks.delete(resume) && !callbacks.size && waits.get(machine)?.callbacks === callbacks) close(); };
}

export function grace(hub, m, readers, now) {
  const { id } = m, plan = m.plan ?? {};
  if (!hub.ledger || m.due == null || (now < m.due && !plan.graceEnd && !plan.catchUntil)) return;
  const peers = new Set(readers.map(r => hub.tables.session.get(r.name)?.machine).filter(p => p && p !== hub.ledger.id));
  if (!peers.size && !plan.graceEnd && !plan.catchUntil) return;

  const windows = mailbox(hub).deadlines ??= new Map();
  const active = windows.get(id), steady = hub.clock.steady();
  const left = (field, span) => active?.field === field ? Math.ceil(active.end - steady)
    : Math.min(span, (plan[field] ?? now + span) - now);
  const remaining = left("catchUntil",60000);
  const missing = !plan.graceEnd && remaining > 0 ? [...peers].find(peer => !caughtUp(hub,peer)) : undefined;
  const field = missing ? "catchUntil" : "graceEnd";
  if (!plan[field]) {
    plan[field] = now + (missing ? remaining : 5000 + Math.min(remaining,0));
    hub.tables.message.set(id,{plan});
  }
  const ms = missing ? remaining : left("graceEnd",5000);
  if (ms > 0 && (active?.field !== field || active.machine !== missing)) hub.after(() => {
    const key = "message.grace/" + id;
    const wake = () => hub.tx(() => hub.modules.message.step(hub,id));
    windows.get(id)?.stop();
    const off = missing && hub.peer && onReplay(hub,missing,wake);
    windows.set(id,{ field, end: steady + ms, machine:missing, stop() {
      if (off) off();
      hub.clock.later(key);
      windows.delete(id);
    }});
    hub.clock.later(key,ms,wake,false);
  });
  return now + ms;
}

export function endGrace(hub,id) {
  const windows = mailbox(hub).deadlines;
  if (windows?.has(id)) hub.after(() => windows.get(id)?.stop());
}
