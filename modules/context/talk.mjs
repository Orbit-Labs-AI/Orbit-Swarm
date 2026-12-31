import { Worker } from "node:worker_threads";
import { adapter, list } from "../../harness/index.mjs";
import { access, local, may } from "../../core/rights.mjs";

const machine = hub => hub.peer?.id ?? hub.ledger?.id ?? "here";
const missing = () => Object.assign(new Error("there is no conversation"), { code: "missing" });
function visible(hub, caller, s) {
  return s && !s.held && (s.name === caller.name || may(hub, caller, "work", s.zone ?? "*"));
}

function permitted(hub, caller, query) {
  const allowed = [], personal = access(hub, caller).all;
  const rows = hub.store.all(`SELECT s.name,s.pi,s.zone,s.log,s.since,s.held,s.machine,s.title,
    coalesce(u.harness,s.harness,'pi') AS harness, u.talk AS id FROM ${hub.tables.session.source} s
    LEFT JOIN shift u ON u.session=s.name AND u.talk IS NOT NULL
    WHERE s.era IS ? AND (? IS NULL OR s.name=?) AND s.machine IN ('here',?)`,
    query.period ?? null, query.agent ?? null, query.agent ?? null, machine(hub));
  for (const s of rows) {
    if (s.since < query.since || !visible(hub, caller, s) || query.harness && s.harness !== query.harness) continue;
    const id = s.id ?? s.pi ?? (s.log && s.name);
    if (id) allowed.push({ id, harness: s.harness, agent: s.name, title: s.title, at: s.since, file: s.id ? undefined : s.log });
  }
  return { allowed, personal };
}
async function scan(hub, query, read, caller) {
  const { allowed, personal } = permitted(hub, caller, query);
  const names = list(hub, { all: true }).filter(row => !row.deprecated).map(row => row.id).filter(id => {
    if (query.harness && query.harness !== id) return false;
    const a = adapter(hub, id);
    return a.talks && a.spoken && (personal || allowed.some(t => t.harness === id));
  });
  const here = machine(hub), stopped = { machine: here, rows: [], damaged: 0, more: true, frontier: null };
  if (!names.length || !personal && !allowed.length) return { ...stopped, more: false };
  const worker = new Worker(new URL("./recordings.mjs", import.meta.url), {
    workerData: { query, read, allowed, personal, names, dirs: hub.live.talkDirs },
    resourceLimits: { maxOldGenerationSizeMb: 128 }
  });
  const abort = AbortSignal.any([hub.signal, AbortSignal.timeout(5000)].filter(Boolean));
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", code => { if (code) reject(new Error("the conversation reader stopped")); });
      abort.addEventListener("abort", () => resolve(stopped), { once: true });
    });
    const current = permitted(hub, caller, query);
    const rows = result.rows.filter(t => t.agent ? current.allowed.some(a => a.agent === t.agent && a.harness === t.harness && a.id === t.id)
      : current.personal);
    return { ...result, machine: here, rows: rows.map(row => ({ ...row, machine: here, ref: [here, row.harness, encodeURIComponent(row.id)].join("/") })) };
  } finally { await worker.terminate(); }
}

function args(input, read) {
  const { words, harness, since = 0, period, agent, id, page } = input;
  const limit = Number(input.limit ?? (read ? 20 : 8)), from = Number(page ?? 0);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(from) || from < 0 ||
      read && (typeof id !== "string" || !id) || words != null && typeof words !== "string") throw missing();
  return { words, harness, since, period, agent: agent?.replace(/^@/, ""), id, limit, from };
}

export function join(hub) {
  hub.peer.handle("talks", async ({ query, read, name }, from) => {
    if (!hub.peer.copies().includes(from)) throw missing();
    const human = name === local.name || hub.tables.person.get(name)?.state === "open";
    const session = !human && hub.tables.session.get(name);
    if (!human && (!session || session.ended || session.machine !== from)) throw missing();
    const caller = session ? { name, person: session.person ?? "user", trust: "swarm", end: session.end }
      : { name, person: name, trust: name === local.name ? "swarm" : "member" };
    return scan(hub, args(query, read), read, caller);
  });
}
async function request(hub, peer, caller, query, read) {
  if (peer === machine(hub)) return scan(hub, query, read, caller);
  if (!hub.peer?.copies().includes(peer)) throw missing();
  const scope = access(hub, caller), session = !scope.human && hub.tables.session.get(caller.name);
  if (caller.trust === "outside" || !scope.human && (!session || session.machine !== machine(hub))) throw missing();
  const page = await hub.peer.request(peer, "talks", { name: caller.name, query: { ...query, page: query.from }, read }, 5000);
  const current = access(hub, caller);
  if (!hub.peer.copies().includes(peer)) throw missing();
  page.rows = page.rows.filter(t => t.agent ? visible(hub, caller, hub.tables.session.get(t.agent)) : current.all);
  return page;
}

export async function talks(hub, input, caller) {
  if ("access" in hub) return hub.conversations(input, false);
  const query = args(input, false), targets = input.machine ? [input.machine] : hub.peer?.copies() ?? [machine(hub)];
  const rows = [], missing = [], checked = [];
  let damaged = 0;
  const replies = await Promise.allSettled(targets.map(async id => request(hub, id, caller, query, false)));
  for (const [i, result] of replies.entries()) {
    if (result.status === "rejected") {
      if (targets[i] === machine(hub)) throw result.reason;
      missing.push(targets[i]);
    } else {
      const page = result.value;
      rows.push(...page.rows);
      damaged += page.damaged;
      checked.push({ machine: targets[i], frontier: page.frontier, more: page.more });
    }
  }
  return { rows: rows.sort((a, b) => b.at - a.at).slice(0, query.limit), missing, checked, damaged };
}

export async function talk(hub, input, caller) {
  if ("access" in hub) return hub.conversations(input, true);
  const qualified = /^([\w.-]+)\/([\w.-]+)\/([^/]+)$/.exec(input.id);
  if (qualified) input = { ...input, machine: qualified[1], harness: qualified[2], id: decodeURIComponent(qualified[3]) };
  const query = args(input, true), peer = input.machine ?? machine(hub);
  const result = await request(hub, peer, caller, query, true);
  const [row] = result.rows;
  if (!row) throw missing();
  return { ...row, rows: row.hits, damaged: result.damaged, next: result.more ? row.hits.at(-1)?.n : undefined };
}
