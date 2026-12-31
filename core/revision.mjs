const tracked = {
  local_page: "person,pin,until",
  person: "state,cut", device: "person,kind,pin,via,session,state,until,cut", granted: "person,zone,level,until",
  zone: "parent,isolated", post: "session,role,zone,state,until,ended",
  session: "person,origin,before,after,ended,boundary,end,root,role,zone,state", program: "zones,level,until,dropped,token"
};

// TEMP triggers include raw SQL, savepoints and applied peer transactions, without replicating a local revision.
function watch(hub) {
  const { store } = hub;
  store.exec("CREATE TEMP TABLE rights_revision (n INTEGER NOT NULL); INSERT INTO rights_revision VALUES(0)");
  const expiries = [];
  for (const [name, fields] of Object.entries(tracked)) {
    if (!hub.tables[name]) continue;
    for (const [op, action] of Object.entries({ add: "INSERT", edit: "UPDATE OF " + fields, remove: "DELETE" })) {
      store.exec(`CREATE TEMP TRIGGER rights_${name}_${op} AFTER ${action} ON main."${name}"
        BEGIN UPDATE rights_revision SET n=n+1; END`);
    }
    if (fields.split(",").includes("until") && hub.tables[name].columns.includes("until"))
      expiries.push(`SELECT min(until) AS at FROM "${name}" WHERE until > ?1`);
  }
  const state = { n: 0, expires: Infinity, listeners: new Set(), sql: expiries.length && `SELECT min(at) FROM (${expiries.join(" UNION ALL ")})` };
  hub.live.rights = state;
  schedule(hub, state);
  return state;
}

function deadline(hub, state) {
  return state.sql ? hub.store.value(state.sql, { 1: hub.now() }) ?? Infinity : Infinity;
}

function schedule(hub, state) {
  state.expires = deadline(hub, state);
  if (Number.isFinite(state.expires)) {
    hub.at("access expiry", state.expires, () => changed(hub));
  } else if (hub.dueAt("access expiry") !== undefined) hub.at("access expiry");
}

export function revision(hub) {
  if (hub.store.readOnly) return { n: hub.store.value("PRAGMA data_version"), expires: Infinity };
  // A failed first call rolls back TEMP DDL too. Wait for a committed context before installing triggers.
  if (!hub.live.rights && hub.store.writing) return { n: null, expires: -Infinity };
  const state = hub.live.rights ?? watch(hub);
  const n = hub.store.value("SELECT n FROM rights_revision");
  return { n, expires: n === state.n && hub.now() < state.expires ? state.expires : deadline(hub, state) };
}

export function changed(hub) {
  const state = hub.live.rights;
  if (!state) return;
  const n = hub.store.value("SELECT n FROM rights_revision");
  if (state.n === n && hub.now() < state.expires) return;
  state.n = n;
  schedule(hub, state);
  for (const notify of state.listeners) notify();
}

export function onRevoke(hub, notify) {
  if (hub.store.writing) throw Error("open the listener after the commit");
  const { listeners } = hub.live.rights ?? watch(hub);
  listeners.add(notify);
  return () => listeners.delete(notify);
}
