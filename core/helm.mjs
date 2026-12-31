const positive = n => Number.isSafeInteger(n) && n > 0;
const same = (a, b) => a?.[0] === b[0] && a[1] === b[1];
const position = a => Array.isArray(a) && (positive(a[0]) || a[0] === 0) && typeof a[1] === "string";
const matches = (s, r) => r.life === s.life && r.incarnation === s.incarnation && r.config === s.config;
const union = (s, next = s.slot?.next) => new Set([...s.voters, ...next ?? []]);
const eligible = (s, id) => s.voters.includes(id) && !s.witnesses?.includes(id) && (!s.named || s.named === id);
const domain = ({ id, life, incarnation, config, term }) => ({ from: id, life, incarnation, config, term });
const reply = s => ({ ...domain(s), last: s.last, slot: s.slot });
const result = (state, out = {}) => ({ state, out });
const conflict = (a, b, opaque) => a.sum !== b.sum || !opaque && a.line !== b.line || JSON.stringify(a.next) !== JSON.stringify(b.next);
const fault = s => result({ ...durable(s), fault: "fork" }, { fault: "fork" });
const changed = (s, next) => Array.isArray(next) && next.length > 0 && next.length === new Set(next).size
  && [...union(s, next)].filter(id => s.voters.includes(id) !== next.includes(id)).length === 1
  && next.some(id => !s.witnesses?.includes(id));

export function durable({ leader, campaign, recovery, ...record }) { return record; }

export function contact(sent, now) {
  return !!sent && now.mono >= sent.mono && Math.max(now.mono - sent.mono, now.wall - sent.wall) < 8000;
}

function enough(s, replies, next) {
  const ids = new Set([s.id, ...replies.map(r => r.from)]);
  const majority = voters => voters.filter(id => ids.has(id)).length > voters.length / 2;
  return majority(s.voters) && (!next || majority(next));
}

function receive(s, m) {
  const voting = m.op === "vote";
  const no = () => result(s, { ...reply(s), ...voting ? { yes: false } : {} });
  if (!matches(s, m) || !eligible(s, m.from) || !positive(m.term)
    || !union(s, m.slot?.next ?? m.next).has(s.id)) return no();
  if (m.try && voting) return result(s, { ...domain(s), yes: !m.busy });
  if (m.term < s.term || m.term === s.term && s.vote && s.vote !== m.from) return no();
  if (m.term > s.term || !s.vote) s = { ...durable(s), vote: m.from, term: m.term };
  if (voting) return result(s, { ...reply(s), yes: true });
  if (!same(m.safe, s.last)) return no();
  const v = m.slot;
  if (v) {
    const witness = s.witnesses?.includes(s.id);
    if (v.n !== s.last[0] + 1 || v.prev !== s.last[1] || v.ballot !== s.term || !v.sum
      || v.next && !changed(s, v.next) || (witness ? !v.kid : !m.ready || v.kid)) return no();
    if (s.slot?.ballot === s.term) {
      if (conflict(s.slot, v, witness)) return no();
    } else s = { ...s, slot: v };
  } else if (s.slot) return no();
  return result(s, { ...domain(s), ok: v ? [v.n, v.sum] : s.last, round: m.round });
}

// Promise responses are a cut: first install its longest decided prefix,
// then re-propose the original bytes, not the transaction that produced them.
function recover(s, replies) {
  if (!s.campaign) return result(s);
  const votes = [reply(s), ...replies.filter(r => r.yes && position(r.last))];
  if (!enough(s, votes, s.slot?.next)) return result(s);
  const last = votes.reduce((a, v) => v.last[0] > a[0] ? v.last : a, s.last);
  const slots = new Map();
  for (const v of votes) {
    if (v.last[0] === last[0] && !same(v.last, last)) return fault(s);
    const p = v.slot;
    if (!p || p.n <= last[0]) continue;
    if (p.n !== last[0] + 1 || p.prev !== last[1] || !positive(p.ballot) || p.ballot >= s.term
      || p.next && !changed(s, p.next)) return fault(s);
    const old = slots.get(p.ballot);
    if (old && conflict(old, p)) return fault(s);
    slots.set(p.ballot, p);
  }
  const slot = slots.get(Math.max(...slots.keys()));
  if (slot?.next && !enough(s, votes, slot.next)) return result(s, { joint: slot.next });
  return resume({ ...durable(s), recovery: { last, slot } }, { last: s.last });
}

function resume(s, m) {
  if (!s.recovery) return result(s);
  const { last, slot } = s.recovery;
  if (m.last[0] < last[0]) return result(s, { fetch: last });
  if (!same(m.last, last)) return fault(s);
  if (slot && !m.ready) return result(s, { need: slot });
  const current = { ...durable(s), last, slot: undefined };
  if (!slot) return result({ ...current, leader: true });
  return result({ ...current, slot: { ...slot, ballot: s.term }, recovery: s.recovery });
}

function propose(s, { slot, ready, caught }) {
  if (!s.leader || s.slot || !ready || slot.ballot !== s.term || slot.n !== s.last[0] + 1
    || slot.prev !== s.last[1] || !slot.sum) return result(s);
  if (slot.next && (!changed(s, slot.next) || slot.next.some(id => !s.voters.includes(id) && !caught?.includes(id)))) return result(s);
  return result({ ...s, slot });
}

function learn(s, slot) {
  if (slot.n <= s.last[0]) return slot.n === s.last[0] && slot.sum !== s.last[1] ? fault(s) : result(s);
  if (slot.n !== s.last[0] + 1) return result(s, { fetch: [slot.n - 1, slot.prev] });
  if (slot.prev !== s.last[1] || s.slot?.ballot === slot.ballot && s.slot.sum !== slot.sum) return fault(s);
  const state = { ...s, last: [slot.n, slot.sum], slot: undefined };
  if (slot.next) return result({ ...durable(state), config: slot.n, voters: slot.next });
  return result(state);
}

function decide(s, reports) {
  const { slot } = s;
  if (!(s.leader || s.recovery) || !slot || slot.ballot !== s.term || s.vote !== s.id) return result(s);
  const last = [slot.n, slot.sum];
  if (!enough(s, reports.filter(r => same(r.ok, last)), slot.next)) return result(s);
  const { state } = learn(durable(s), slot);
  return result({ ...state, leader: eligible(state, state.id) }, { decided: slot });
}

// The caller must flush the returned durable state and install a decision
// atomically before releasing any output. Only authenticated links supply from.
export function step(s, m) {
  if (s.fault) return result(s, { fault: s.fault });
  if (m.op === "vote" || m.op === "append") return receive(s, m);
  if (m.op === "learn") return learn(s, m.slot);
  if (m.op === "resume") return resume(s, m);
  if (m.op === "propose") return propose(s, m);
  if (m.op === "resign") return result(durable(s));
  const voters = union(s, m.next ?? s.slot?.next);
  const reports = (m.reports ?? []).filter(r => matches(s, r) && voters.has(r.from) && r.from !== s.id
    && Number.isSafeInteger(r.term) && r.term >= 0);
  const highest = Math.max(s.term, ...reports.map(r => r.term));
  if (m.op === "stand") {
    if (!eligible(s, s.id) || !positive(highest + 1) || !enough(s, reports.filter(r => r.yes), s.slot?.next)) return result(s);
    return result({ ...durable(s), term: highest + 1, vote: s.id, campaign: true });
  }
  if (highest > s.term) return result({ ...durable(s), term: highest, vote: undefined });
  const current = reports.filter(r => r.term === s.term);
  if (m.op === "recover") return recover(s, current);
  if (m.op === "decide") return decide(s, current);
  if (m.op === "barrier" && s.leader && !s.slot && m.round) {
    const contradicts = ([n, sum]) => n > s.last[0] || n === s.last[0] && sum !== s.last[1];
    if (current.some(r => r.slot && contradicts([r.slot.n, r.slot.sum]) || r.last && contradicts(r.last)))
      return result(durable(s));
    const release = enough(s, current.filter(r => same(r.ok, s.last) && r.round === m.round));
    return result(s, { release });
  }
  return result(s);
}
