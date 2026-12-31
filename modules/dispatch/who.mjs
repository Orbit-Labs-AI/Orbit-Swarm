import { localParts } from "../../core/clock.mjs";

export const ASK = ["person", "isolation", "machine", "walls", "harness", "model", "effort", "size",
  "rule", "apart", "signin", "gate", "allowance", "lent", "width", "room"];
const lasting = (1 << 10) - 1;
const bit = Object.fromEntries(ASK.map((name, i) => [name, 1 << i]));
const dimensions = ["cores", "memory", "disk", "gpu", "ports"];
const large = (claim, room) => dimensions.find(k => claim[k] > (room?.[k] ?? 0));
const includes = (values, key) => Array.isArray(values) ? values.includes(key) : !!values?.[key];

export function ask(claim, o) {
  const a = claim.agent ?? claim, apart = a.apart, session = o.session?.name ?? o.session;
  let bits = 0;
  const fail = key => bits |= bit[key];
  if (claim.person !== o.person && (claim.private || !o.share) || o.denied) fail("person");
  const boundary = claim.isolated === true ? claim.zone : claim.isolated || null;
  const current = o.boundary ?? (o.isolated === true ? o.zone : o.isolated || null);
  if (session && current !== boundary) fail("isolation");
  if (claim.on && ![claim.on].flat().includes(o.machine) || claim.has?.some(h => !o.has?.includes(h))) fail("machine");
  if (claim.walls && ![claim.walls].flat().some(w => includes(o.walls, w))) fail("walls");
  if (a.harness && a.harness !== o.harness || a.can?.some(k => !includes(o.can, k) && !includes(o.keeps, k)) ||
      a.not?.some(k => !includes(o.denies, k)) || a.kit?.some(k => !includes(o.kit, k))) fail("harness");
  const tail = s => String(s ?? "").split("/").at(-1).toLowerCase();
  if (a.model && a.model !== o.model && a.model !== o.id && tail(a.model) !== tail(o.model) && tail(a.model) !== tail(o.id) ||
      a.family && a.family !== o.family || a.window > (o.window ?? 0)) fail("model");
  if (a.effort && !o.levels?.includes(a.effort)) fail("effort");
  if (large(claim, o.most)) fail("size");
  if (claim.only && !claim.only.includes(o.model) || claim.never?.includes(o.model) || o.forbidden) fail("rule");
  if (apart?.names?.includes(session) || apart?.must && apart.families?.includes(o.family)) fail("apart");
  if (o.signed === false) fail("signin");
  if (o.gate) fail("gate");
  if (o.rests) fail("allowance");
  if (o.lentOut) fail("lent");
  if (o.taken) fail("width");
  if (o.away || large(claim, o.free)) fail("room");
  return bits;
}

function wishes(c) {
  const a = c.agent ?? c;
  return {
    person: c.private ? "it is private" : "no machine or account is connected or shared for it",
    isolation: "the zone is isolated",
    machine: c.on ? "it needs " + c.on : "it needs " + c.has?.join(" and "),
    walls: "it needs the walls of " + c.walls,
    harness: "it needs " + (a.harness ?? a.can?.join(" and ") ?? "a compatible harness"),
    model: a.model || a.family ? "only " + (a.model ?? a.family) + " may" : "it needs a larger context",
    effort: "it wants effort " + a.effort, size: "no machine offers the requested amounts",
    rule: "a placement rule excludes the other offers", apart: "it needs an independent reviewer"
  };
}

export function moment(at, tz) {
  const { year, month, day, hour, minute } = localParts(at, tz);
  const two = n => String(n).padStart(2, "0");
  return [year, two(month), two(day)].join("-") + " " + two(hour) + ":" + two(minute);
}
const time = (until, tz) => until == null ? "" : " until " + (typeof until === "number" ? moment(until, tz) : until);

function formatAmount(value) {
  const n = Math.max(0, Number(value ?? 0));
  return Number.isFinite(n) ? String(Number(n.toFixed(2))) : "0";
}

function formatFree(free, need) {
  const f = Math.max(0, Number(free ?? 0));
  const n = Math.max(0, Number(need ?? 0));
  if (!Number.isFinite(f) || f <= 0) return "0";
  const d1 = Math.floor(f * 10 + 1e-9) / 10;
  if (d1 > 0 && d1 < n) return String(Number(d1.toFixed(1)));
  const d2 = Math.floor(f * 100 + 1e-9) / 100;
  if (d2 > 0 && d2 < n) return String(Number(d2.toFixed(2)));
  return String(Number(Math.max(0, Math.floor(f * 100) / 100).toFixed(2)));
}

export function reason(claim, offers, tz) {
  const all = offers.map(o => ({ o, bits: ask(claim, o) }));
  if (all.some(r => !r.bits)) return null;
  const visible = all.filter(r => !(r.bits & bit.person));
  const near = visible.filter(r => !(r.bits & lasting));
  const wish = wishes(claim);
  let most = 0, key;
  for (const name of ASK.slice(1, 10)) {
    const count = visible.filter(r => r.bits & bit[name]).length;
    if (count > most) { key = name; most = count; }
  }
  const without = key && !["isolation", "apart", "size"].includes(key) && visible.some(r => r.bits === bit[key]) ? key : null;
  const hint = without ? "; without that it would begin now" : "";
  if (!near.length) {
    const a = claim.agent ?? claim;
    const requested = a.model || a.family ? "model" : claim.on || claim.has?.length ? "machine" :
      a.harness || a.can?.length ? "harness" : a.effort ? "effort" : null;
    if (!all.length && claim.agent && !requested && !claim.private && claim.person === "user")
      return { lasting: true, for: "signin", person: claim.person, say: "No agent program is signed in. Run swarm connect." };
    const why = key ?? (!all.length && requested || "person");
    return { lasting: true, for: why, say: "nobody can do it: " + wish[why] + hint, without };
  }
  const earliest = r => r.o.until ?? r.o.free?.at ?? Infinity;
  const { o, bits } = near.reduce((a, b) => earliest(a) <= earliest(b) ? a : b);
  const why = ASK.slice(10).find(k => bits & bit[k]), until = o.until ?? o.free?.at;
  const words = { signin: "the account is not signed in", gate: "the provider does not answer",
    allowance: "its account is used up", lent: "the share is closed", width: "all its places are taken",
    room: "the machine has no room" };
  const k = large(claim, o.free);
  const narrowed = key ? wish[key] : claim.agent?.model ? wish.model : "";
  if (why === "signin" && o.noAgent) {
    const person = claim.person || "user";
    return { lasting: true, for: "signin", without, person,
      say: person !== "user"
        ? `No agent program is signed in for ${person}. Ask ${person} to run swarm connect.`
        : "No agent program is signed in. Run swarm connect." };
  }
  if (why === "room" && o.away) {
    const label = o.machine ? o.machine + " is offline" : "the machine is offline";
    return { lasting: false, for: "away", until, without, machine: o.machine,
      say: (narrowed ? narrowed + ", and " : "") + label + time(until, tz) + hint };
  }
  if (k) words.room = "the machine has " + formatFree(o.free?.[k], claim[k]) + " " + k + " free, " + formatAmount(claim[k]) + " are needed";
  return { lasting: false, for: why, until, without,
    say: (narrowed ? narrowed + ", and " : "") + words[why] + time(until, tz) + hint };
}
