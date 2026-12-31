import { problemOf } from "./answer.mjs";
export const groupSQL = `
  CREATE TABLE IF NOT EXISTS sealing(id INTEGER PRIMARY KEY CHECK(id=1),kid TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS hub (id TEXT PRIMARY KEY, pin TEXT NOT NULL, ledger TEXT NOT NULL, copy INTEGER NOT NULL,
    votes INTEGER NOT NULL, always INTEGER NOT NULL, at TEXT NOT NULL, mark TEXT, state TEXT NOT NULL DEFAULT 'open',
    config INTEGER NOT NULL);`;

export function configuration(store) {
  const rows = store.all("SELECT id,votes,copy,config FROM hub WHERE state='open' ORDER BY id");
  if (!rows.length) return;
  const voters = rows.filter(r => r.votes);
  return { voters: voters.map(r => r.id), witnesses: rows.filter(r => !r.copy).map(r => r.id),
    config: Math.max(...rows.map(r => r.config)) };
}

export function recordGroup(hub, voters, witnesses = [], config = hub.ledger.seq(hub.ledger.group) + 1) {
  const { peer, store } = hub;
  for (const id of new Set([...hub.live.helm.copies(), ...voters, ...witnesses])) {
    const pin = id === peer.id ? peer.own.pin : store.value("SELECT pin FROM neighbor WHERE id=?", id);
    store.run(`INSERT INTO hub(id,pin,ledger,copy,votes,always,at,config) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET votes=excluded.votes,copy=excluded.copy,config=excluded.config`,
      id, pin ?? "", id, Number(!witnesses.includes(id)), Number(voters.includes(id)), Number(id === peer.seed), "[]", config);
  }
}

export function changeFrom(line, voters) {
  const next = new Set(voters);
  for (const [table, op, key, fields] of line.rows) {
    if (table !== "hub") continue;
    if (op === "drop" || op === "wipe" || fields.votes === 0) next.delete(key.id);
    else if (fields.votes === 1) next.add(key.id);
  }
  if (next.size !== voters.length || voters.some(id => !next.has(id))) return [...next].sort();
}

export const sameVoters = (a, b) => a.length === b.length && a.every(id => b.includes(id));

export function requireHelm(hub) {
  if (!hub.live.helm) throw problemOf("state", "Set up this machine with swarm link init before using a group command.");
  return hub.live.helm;
}

export async function changeVote(hub, id, off) {
  const helm = requireHelm(hub), { ledger } = hub;
  const voters = helm.voters();
  if (off && id === helm.id) throw problemOf("state", "Pass the lead before removing its vote");
  if (!helm.copies().includes(id) && !helm.state.witnesses?.includes(id)) throw problemOf("missing", "Unknown machine");
  if (voters.includes(id) === !off) return helm.status();
  const next = off ? voters.filter(v => v !== id) : [...voters, id].sort();
  if (!off) {
    if (helm.state.witnesses.includes(id)) await helm.seedWitness(id);
    const heads = await helm.request(id, { op: "check" });
    for (const [name, [n, sum]] of Object.entries(ledger.heads())) {
      if (helm.state.witnesses.includes(id) && name !== ledger.group) continue;
      const pair = heads[name];
      if (!pair || pair[0] !== n || pair[1] !== sum) throw problemOf("state", "The new voter is behind; let it catch up first");
    }
  }
  const kid = !off && helm.state.witnesses.length ? await hub.peer.distributeKey() : undefined;
  await helm.propose(() => {
    if (!sameVoters(voters, helm.voters())) throw problemOf("clash", "The voter set changed; try again");
    recordGroup(hub, next, helm.state.witnesses);
    if (kid) hub.store.run("INSERT INTO sealing VALUES(1,?) ON CONFLICT(id) DO UPDATE SET kid=excluded.kid", kid);
  }, null, { next, caught: off ? [] : [id] });
  return helm.status();
}
