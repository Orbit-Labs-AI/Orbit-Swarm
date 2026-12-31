import { randomUUID } from "node:crypto";
import { revision } from "./revision.mjs";

// Positions are capabilities only for resumption, never for access. A lost binding requires a new snapshot.
export function positions(hub, who, filter) {
  const map = hub.live.positions ??= new Map();
  const rev = revision(hub);
  const key = JSON.stringify([who.name, who.person, who.end, who.trust, who.as, hub.peer?.own?.generation, rev.n, rev.expires, filter]);
  if (map.has(key)) return map.get(key);
  if (map.size >= 1024) map.delete(map.keys().next().value);
  const state = { ids: new Map(), seq: new Map(), receipts: filter ? positions(hub, who).receipts : new Map() };
  map.set(key, state);
  return state;
}

export function positionOf(state, seq) {
  if (!state.ids.has(seq)) {
    if (state.ids.size >= 4096) {
      const oldest = state.ids.keys().next().value;
      state.seq.delete(state.ids.get(oldest));
      state.ids.delete(oldest);
    }
    const id = randomUUID();
    state.ids.set(seq, id);
    state.seq.set(id, seq);
  }
  return state.ids.get(seq);
}
export function logPosition(hub, who, value, filter) {
  const state = positions(hub, who, ["log", filter]);
  if (typeof value === "number") return "ev_" + positionOf(state, value);
  return typeof value === "string" && value.startsWith("ev_") ? state.seq.get(value.slice(3)) ?? null : null;
}
