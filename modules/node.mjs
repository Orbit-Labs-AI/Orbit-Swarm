import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { format, problemOf } from "../core/answer.mjs";
import { Calls, callSQL, digest } from "../core/call.mjs";
import { mask } from "../core/scrub.mjs";
import { records } from "../core/link.mjs";
import { address, fold } from "./context/version.mjs";
import { where } from "./context/read.mjs";
import { MemberClient } from "./member/client.mjs";

const day = 86400000;
const away = message => Object.assign(Error(message), { code: "away" });
const scope = ({ who, revision, window, filter }) => digest([who, revision, window, filter]);

const MEMBER_BOARD_TABLES = [
  "history_control", "history_batch", "history_entry", "history_remote", "history_outbox",
  "shelf", "outbox", "node_offer", "node_window", "attached",
  "session", "spoken", "shift", "session_body", "session_call", "session_budget",
  "external", "talk_boundary", "ask", "permit", "post", "run", "run_file",
  "found",
  "ledger", "head", "stray", "aside", "bookmark", "closed_at",
  "lease", "lease_send", "lease_turn", "lease_renew", "lease_fence", "lease_counter", "dispatch_pause",
  "usage", "usage_scope", "usage_label", "usage_seen",
  "share", "share_revoked", "prefer",
  "object", "part", "pin", "answer", "stuck", "event",
  "zone", "zone_health", "zone_watch", "zone_total", "isolation_preview", "zone_inventory",
  "task", "edge", "edge_need", "edge_ok", "tagged", "point",
  "message", "receipt", "seen", "unread",
  "artifact", "version", "room_hold", "capture_path", "used", "skill_proposal", "skill_result",
  "covered", "named", "file_action", "file_notice", "moved", "reading", "follow",
  "kit_use", "kit", "consent", "brought", "upload", "uploaded",
  "notice", "notice_seen", "human_echo", "human_refusal", "human_hint", "human_asking", "standing", "standing_use",
  "proof", "verdict", "checks",
  "program", "program_extension",
  "board_count", "fold", "stale", "fold_skip", "line", "hour", "hour_space", "miss",
  "task_point", "task_sum", "figure", "fleet", "fleet_seal", "stats_close", "stats_adjustment", "stats_report",
  "person", "granted", "device", "invite", "front",
  "repo", "repo_local", "branch", "place", "landing", "landing_item", "pull", "issue", "repo_copy",
  "wipe", "wipe_done", "wipe_need",
  "trouble", "intake_receipt", "intake_group", "intake_sample", "gate", "silence", "audit_history",
  "report_preview", "report_delivery"
];

function boardRootOf(file) {
  if (!file || file === ":memory:") return null;
  const dir = path.dirname(path.resolve(file));
  return path.basename(dir) === "state" ? path.dirname(dir) : null;
}

function inside(parent, target) {
  if (!parent || !target) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(target));
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

export function purgeMemberBoard(store, { root = boardRootOf(store.file), dropLocalLedger = false } = {}) {
  const tables = new Set(store.all("SELECT name FROM sqlite_schema WHERE type='table'").map(r => r.name));
  const dirs = new Set();
  if (root) {
    const agentsDir = path.join(root, "agents");
    const tmpDir = path.join(root, "tmp");
    const placesDir = path.join(root, "places");
    if (tables.has("session")) {
      for (const row of store.all("SELECT name, dir, cwd FROM session")) {
        if (row.dir && inside(agentsDir, row.dir)) dirs.add(path.resolve(row.dir));
        else if (row.name && !/[\/]/.test(row.name)) dirs.add(path.join(agentsDir, row.name));
        if (row.cwd && (inside(tmpDir, row.cwd) || inside(placesDir, row.cwd))) dirs.add(path.resolve(row.cwd));
      }
    }
    dirs.add(path.join(root, "state", "objects"));
    if (dropLocalLedger) {
      for (const name of ["keeper.json", "rest", "steps", "crash", "diagnostic.json"]) {
        dirs.add(path.join(root, "state", name));
      }
    }
  }
  if (tables.has("words")) {
    try { store.exec("INSERT INTO words(words) VALUES('delete-all');"); } catch {}
  }
  for (const name of MEMBER_BOARD_TABLES) {
    if (tables.has(name)) store.run("DELETE FROM " + name);
  }
  if (tables.has("job")) {
    store.run(dropLocalLedger ? "DELETE FROM job" : "DELETE FROM job WHERE state != 'running'");
  }
  if (tables.has("ledger_size")) store.run("UPDATE ledger_size SET bytes=0");
  if (dropLocalLedger) {
    if (tables.has("ledger_local")) store.run("DELETE FROM ledger_local");
    if (tables.has("reader")) store.run("DELETE FROM reader");
    if (tables.has("setting")) store.run("DELETE FROM setting WHERE name IN ('hub.highWater', 'hub.lastAlive', 'board.id')");
  }
  return [...dirs];
}

export function removeMemberDirs(dirs = []) {
  for (const dir of dirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

class MemberNode {
  #streams = [];
  #connection;
  #serial = 0;
  #pendingScrub = false;

  constructor(hub, { device, board }) {
    if (!device || !board || hub.peer) throw Error("A member device needs its own board and cannot be a full copy");
    this.hub = hub;
    this.store = hub.store;
    this.calls = new Calls(this);
    this.device = device;
    this.board = board;
    this.store.run("INSERT OR IGNORE INTO node_identity(id,device,board,turn) VALUES(1,?,?,0)", device, board);
    const saved = this.store.get("SELECT * FROM node_identity WHERE id=1");
    if (saved.device !== device || saved.board !== board) throw Error("A different identity owns this shelf");
    this.generation = { board, life: saved.life, incarnation: saved.incarnation };
    this.trim();
  }

  #window(who) {
    return this.store.get("SELECT * FROM node_window WHERE who=? AND (expires IS NULL OR expires>?)", who, this.hub.now());
  }

  offers(name) {
    const who = name ?? this.hub.tables.node_line.get(1)?.person;
    if (!who || !this.#window(who)) return;
    const names = this.store.value("SELECT names FROM node_offer WHERE who=?", who);
    if (names) return new Set(JSON.parse(names));
  }

  #save(who, { ref, row, isolated }) {
    let merged = row;
    if (isolated === false && row && ref.startsWith("artifact/") && !Object.hasOwn(row, "text") && !Object.hasOwn(row, "marked")) {
      const prior = this.store.value("SELECT row FROM shelf WHERE who=? AND ref=?", who, ref);
      if (prior) {
        const old = JSON.parse(prior);
        if (old.version === row.version) merged = { ...old, ...row };
      }
    }
    this.store.run("DELETE FROM shelf WHERE who=? AND ref=?", who, ref);
    if (isolated !== false || !merged) return;
    const text = JSON.stringify(merged);
    if (JSON.stringify(mask.deep(merged)) !== text) return;
    const now = this.hub.now();
    this.store.run("INSERT INTO shelf VALUES(?,?,?,?,?,?)", who, ref, text, now, now, Buffer.byteLength(text));
  }

  #ref(who, type, word) {
    if (type === "message") return "message/" + String(word).replace(/^[M#]/, "");
    if (type === "file") {
      const { id, zone, place, fold: folded } = address(word);
      if (id) return "artifact/" + id;
      if (place) {
        const target = where({ zone, place: folded });
        for (const row of this.store.all(`SELECT ref, json_extract(row,'$.path') AS path FROM shelf
          WHERE who=? AND ref LIKE 'artifact/%' ORDER BY asOf DESC,ref`, who)) {
          if (typeof row.path !== "string") continue;
          const i = row.path.indexOf(":");
          if (i > 0 && row.path.slice(0, i + 1) + fold(row.path.slice(i + 1)) === target) return row.ref;
        }
      }
    }
    if (type === "task") return /^T?\d+$/.test(word)
      ? this.store.value("SELECT ref FROM shelf WHERE who=? AND ref LIKE 'task/%' AND json_extract(row,'$.n')=?",
        who, Number(String(word).replace(/^T/, ""))) : "task/" + word;
  }

  async #allowKit(remote, request) {
    const { args, form } = request;
    const line = this.hub.tables.node_line.get(1);
    if (!remote.online || line?.state !== "open" || line.device !== this.device) throw remote.unavailable();
    if (request.name || request.programEnd || request.as || request.dry || request.on)
      throw problemOf("person", "Only the person at this machine can review a kit.");
    const caller = { name: line.person, person: line.person, trust: line.person === "user" ? "swarm" : "member", proof: "device", end: this.device };
    const context = this.hub.modules.context, partName = fold(String(args.part ?? ""));
    let reply;
    if (args.ticket) {
      const prior = context.checkPreview(this.hub, caller, { name: partName, confirmed: args.confirmed, ticket: args.ticket, no: !!args.no });
      prior.pending = true;
      try {
        reply = await remote.request("do", { ...request, form: { ...form, as: "json" } });
      } catch (error) {
        this.hub.live.consents?.delete(args.ticket);
        throw error;
      } finally {
        prior.pending = false;
      }
      if (reply?.name !== partName || reply.digest !== args.confirmed || reply.no !== !!args.no || this.hub.tables.node_line.get(1)?.state !== "open") {
        this.hub.live.consents?.delete(args.ticket);
        throw problemOf("state", "The part or its confirmation changed; show it again.");
      }
      const done = context.consent(this.hub, caller, { ...reply, ticket: args.ticket, confirmed: args.confirmed }, { allowExpired: true });
      this.hub.emit("kit.allowed", { by: caller.name, data: done });
    } else {
      reply = await remote.request("do", { ...request, form: { ...form, as: "json" } });
      if (reply?.name !== partName || reply.no !== !!args.no || !reply.ticket || reply.confirmed !== reply.digest || this.hub.tables.node_line.get(1)?.state !== "open")
        throw problemOf("state", "Show the exact kit part again.");
      context.preview(this.hub, caller, reply, reply.ticket);
    }
    if (form?.as !== "words") return reply;
    const { text } = format(this.hub.verbs.get("kit.allow"), reply, form);
    return { text, seq: reply.seq };
  }

  async command(remote, kind, request) {
    const { name, verb, key, form } = request;
    if (kind === "do" && verb === "kit.allow") return this.#allowKit(remote, request);
    const args = !request.command && request.read === "artifact"
      ? this.hub.reads.get(request.read).query(request.args) : request.args;
    const who = name ?? this.hub.tables.node_line.get(1).person;
    const plain = !request.as && !request.dry && !request.on;
    const shelf = plain && kind === "read" && Object.keys(args).length === 1 &&
      (verb === "task.show" || verb === "read" && args.what?.length === 1 && typeof args.what[0] === "string" && !/[#@]/.test(args.what[0]));
    if (remote.online) {
      try {
        const reply = await remote.request(kind, { ...request, shelf });
        if (!shelf || !reply?.record) return reply;
        if (this.#window(who)) this.store.tx(() => { this.#save(who, reply.record); this.trim(); });
        return reply.value;
      } catch (error) {
        if (!shelf || remote.online || error?.status !== 503) throw error;
      }
    }
    if (!plain || !this.offers(who)?.has(verb)) throw remote.unavailable();
    const zh = form?.lang === "zh", words = form?.as === "words";
    if (kind === "do") {
      const receipt = await this.send(who, verb, args, { key });
      if (!receipt.queued) return receipt.data;
      return { ...receipt, ...(words && { text: zh ? "已存入本机，重新连接后将按顺序发送。" : "Saved here. It will be sent in order after reconnecting." }) };
    }
    if (!shelf) throw remote.unavailable();
    const ref = verb === "task.show" ? this.#ref(who, "task", args.id)
      : this.#ref(who, "file", args.what[0]);
    const cached = ref && this.read(who, ref);
    if (!cached) throw problemOf("away", "No offline copy is available. Reconnect to read this item; private work stays on the server.");
    const { row, asOf } = cached;
    if (!words) return { ...row, asOf, offline: true };
    const date = new Date(asOf).toISOString();
    return { text: (zh ? "离线副本，保存于 " + date + "。" : "Offline copy saved at " + date + ".") + "\n" +
      (verb === "read" ? row.marked ?? row.text ?? row.title : "T" + row.n + " " + row.title) };
  }

  read(who, ref) {
    if (!this.#window(who)) return;
    const item = this.store.get("SELECT row,asOf FROM shelf WHERE who=? AND ref=?", who, ref);
    if (!item) return;
    if (this.hub.now() - item.asOf >= this.hub.setting("shelfMost")[1] * day) return this.trim();
    this.store.run("UPDATE shelf SET used=? WHERE who=? AND ref=?", this.hub.now(), who, ref);
    return { row: JSON.parse(item.row), asOf: item.asOf };
  }

  trim() {
    const [mb, days] = this.hub.setting("shelfMost");
    this.store.run("DELETE FROM shelf WHERE asOf<=?", this.hub.now() - days * day);
    let excess = this.store.value("SELECT coalesce(sum(bytes),0) FROM shelf") - mb * 1024 * 1024;
    while (excess > 0) {
      const old = this.store.get("SELECT who,ref,bytes FROM shelf ORDER BY used,who,ref LIMIT 1");
      this.store.run("DELETE FROM shelf WHERE who=? AND ref=?", old.who, old.ref);
      excess -= old.bytes;
    }
  }

  #clear(who, dropOutbox = false) {
    const tables = dropOutbox ? ["shelf", "node_offer", "node_window", "outbox"] : ["shelf", "node_offer", "node_window"];
    for (const table of tables)
      this.store.run("DELETE FROM " + table + " WHERE who=?", who);
  }

  #wipe(ref) {
    this.store.run("DELETE FROM shelf WHERE ref=?", ref);
    if (ref.startsWith("message/")) {
      const id = Number(ref.slice(8));
      const writes = [...this.hub.verbs].filter(([, fn]) => fn.boards?.type === "message").map(([name]) => name);
      this.store.run(`DELETE FROM outbox WHERE verb IN (SELECT value FROM json_each(?))
        AND (json_extract(answer,'$.data.id')=? OR ltrim(json_extract(args,'$.args.re'),'M#')=?)`,
        JSON.stringify(writes), id, String(id));
    }
    this.store.run(`DELETE FROM outbox WHERE EXISTS (SELECT 1 FROM json_tree(outbox.args) WHERE atom=?)
      OR EXISTS (SELECT 1 FROM json_tree(outbox.answer) WHERE atom=?)
      OR EXISTS (SELECT 1 FROM json_tree(outbox.base) WHERE atom=?)`, ref, ref, ref);
  }

  scrub(force = false) {
    if (!force && !this.#pendingScrub) return;
    try {
      if (!this.store.get("PRAGMA wal_checkpoint(TRUNCATE)")?.busy) {
        this.#pendingScrub = false;
        return;
      }
    } catch {
      this.#pendingScrub = false;
      return;
    }
    this.#pendingScrub = true;
    if (!this.hub.closing) this.hub.later("node wipe checkpoint", 250, () => this.scrub());
  }

  #purgeDirs = [];

  async stopAgents() {
    await this.hub.live.memberClient?.syncPrograms?.([]).catch?.(() => {});
    const shifts = this.hub.live.shifts;
    if (!shifts) return;
    let open = [];
    try { open = this.store.all("SELECT session, n FROM shift WHERE ended IS NULL"); } catch {}
    for (const ref of open) {
      await shifts.close(ref, "closed").catch(() => {});
    }
  }

  #reconcile(auth, reconnect = true) {
    const { store, board, device } = this;
    if (auth.device !== device || board !== auth.board) throw Error("Wrong board or device");
    if (auth.state === "cut") {
      this.#purgeDirs.push(...purgeMemberBoard(store));
      store.run("UPDATE node_identity SET cut=1");
      return;
    }
    const saved = store.get("SELECT turn,cut FROM node_identity WHERE id=1");
    if (saved.cut || auth.state !== "open") throw Error("Member device is not admitted");
    if (!Number.isSafeInteger(auth.life) || !auth.incarnation || !Array.isArray(auth.windows)) throw Error("Missing scope");
    if (this.generation.life && (this.generation.life !== auth.life || this.generation.incarnation !== auth.incarnation))
      throw Error("Reconcile this board generation before reconnecting");
    const turn = reconnect ? 1 + Math.max(saved.turn, auth.turn ?? 0) : saved.turn;
    if (!Number.isSafeInteger(turn)) throw Error("Invalid attachment turn");
    store.run("UPDATE node_identity SET turn=?,life=?,incarnation=? WHERE id=1", turn, auth.life, auth.incarnation);
    for (const row of store.all("SELECT who,binding FROM node_window")) {
      const current = auth.windows.find(w => w.who === row.who);
      if (!current) this.#clear(row.who, true);
      else if (row.binding !== scope(current)) this.#clear(row.who, false);
    }
    for (const w of auth.windows) {
      if (!w.who || w.window == null || w.revision == null) throw Error("Missing permission binding");
      store.run("INSERT OR REPLACE INTO node_offer VALUES(?,?)", w.who, JSON.stringify(w.offline ?? []));
      store.run(`INSERT INTO node_window(who,binding,expires) VALUES(?,?,?)
        ON CONFLICT(who) DO UPDATE SET binding=excluded.binding,expires=excluded.expires`, w.who, scope(w), w.expires ?? null);
    }
    for (const ref of auth.erased ?? []) this.#wipe(ref);
    this.trim();
    return turn;
  }

  cut() {
    this.disconnect();
    this.store.tx(() => this.#reconcile({ device: this.device, board: this.board, state: "cut" }));
    if (this.#purgeDirs.length) removeMemberDirs(this.#purgeDirs.splice(0));
    this.scrub(true);
  }

  disconnect(link) {
    if (link && link !== this.#connection?.link) return;
    ++this.#serial;
    this.#connection?.stop.abort();
    this.#connection = undefined;
  }

  async connect(link, authenticate, state, refresh) {
    this.disconnect();
    const serial = this.#serial, stop = new AbortController();
    const auth = await authenticate(link);
    if (serial !== this.#serial) throw away("Superseded connection");
    const turn = this.store.tx(() => this.#reconcile(auth));
    await this.hub.flushed();
    if (auth.state === "cut" || auth.erased?.length) this.scrub(true);
    if (auth.state === "cut") throw Error("This device was cut");
    this.generation = { board: this.board, life: auth.life, incarnation: auth.incarnation };
    if (serial !== this.#serial) throw away("Superseded connection");
    const result = await link.request("state", { ...await state(turn), full: true, turn });
    if (serial !== this.#serial) throw away("Superseded attachment");
    const connection = this.#connection = { link, stop, turn };
    try {
      await this.calls.retry();
      if (serial !== this.#serial) throw away("Superseded attachment");
      this.#subscribe(auth, connection, refresh);
      return result;
    } catch (error) {
      this.disconnect(link);
      throw error;
    }
  }

  #subscribe(auth, connection, refresh) {
    let notified = false;
    const ended = error => {
      if (notified || connection.stop.signal.aborted) return;
      notified = true;
      if (refresh) return refresh(error);
      if (error) {
        this.disconnect(connection.link);
        this.hub.fault("member stream", error);
      }
    };
    this.#streams = auth.windows.map(w => this.#follow(w.who, connection, refresh));
    for (const stream of this.#streams) stream.then(() => ended(), ended);
  }

  async refresh(link, auth, refresh) {
    const connection = this.#connection;
    if (connection?.link !== link) return;
    connection.stop.abort();
    const turn = this.store.tx(() => this.#reconcile(auth, false));
    await this.hub.flushed();
    if (auth.state === "cut" || auth.erased?.length) this.scrub(true);
    if (this.#connection !== connection) return;
    this.#subscribe(auth, this.#connection = { link, turn, stop: new AbortController() }, refresh);
  }

  settled() { return Promise.all(this.#streams); }

  async #follow(who, connection, onProgress) {
    const { link, turn, stop } = connection;
    const w = this.#window(who);
    if (!w) return;
    const cached = this.store.all("SELECT ref FROM shelf WHERE who=? LIMIT 201", who).map(row => row.ref);
    const stream = await link.stream("stream", { who, turn, since: w.since, shelf: true, cached }, stop.signal);
    for await (let { entry: batch } of records(stream)) {
      if (stop.signal.aborted) return;
      if (batch.beat) continue;
      const changed = value => value.binding != null && value.binding !== w.binding;
      const reload = batch.reload || batch.again || batch.gap > 400;
      if (reload && !batch.cut && !changed(batch)) batch = await link.request("read", { who, turn, reload: true });
      if (stop.signal.aborted) return;
      if (batch.cut || changed(batch)) {
        this.disconnect(link);
        if (batch.cut) await this.stopAgents();
        this.store.tx(() => batch.cut ? this.#reconcile({ device: this.device, board: this.board, state: "cut" }) : this.#clear(who));
        if (this.#purgeDirs.length) removeMemberDirs(this.#purgeDirs.splice(0));
        await this.hub.flushed();
        if (batch.cut) this.scrub(true);
        return;
      }
      const prevWindow = this.#window(who);
      if (!prevWindow) return;
      batch.position ??= batch.seq;
      if (typeof batch.position !== "string" || !batch.position) throw Error("Missing opaque stream position");
      const advanced = batch.position !== prevWindow.since;
      this.store.tx(() => {
        if (reload) this.store.run("DELETE FROM shelf WHERE who=?", who);
        if (batch.erase) this.#wipe(batch.erase);
        for (const ref of batch.erased ?? []) this.#wipe(ref);
        if (Array.isArray(batch.rows)) for (const entry of batch.rows)
          if (entry.ref !== batch.erase && !batch.erased?.includes(entry.ref)) this.#save(who, entry);
        this.store.run("UPDATE node_window SET since=? WHERE who=?", batch.position, who);
        this.trim();
      });
      await this.hub.flushed();
      if (batch.erase || batch.erased?.length) this.scrub(true);
      if (advanced || Array.isArray(batch.rows) || batch.erase || batch.erased?.length) onProgress?.(true);
    }
  }

  async send(who, verb, args, { key = randomUUID(), base, stdin } = {}) {
    if (!this.#window(who)) throw Error("No current member window");
    const refs = [];
    for (const part of this.hub.verbs.get(verb)?.parts ?? []) {
      const words = args[part.word ?? part.option];
      if (words == null) continue;
      for (const word of [words].flat()) {
        const ref = this.#ref(who, part.type, word);
        if (ref) refs.push(ref);
      }
    }
    const request = { ...this.generation, device: this.device, who, verb, key, args, base, stdin, refs };
    if (digest(mask.deep(request)) !== digest(request)) throw problemOf("content", "Credentials cannot be queued on a member device");
    return this.calls.send("door", request);
  }

  async forward({ who, verb, key, args, base, stdin, replayed }) {
    const connection = this.#connection;
    if (!connection || !this.#window(who)) throw away("The member door is offline");
    const reply = await connection.link.request("do", { name: who, verb, key, args, base, stdin, ...(replayed && { replayed: true }) });
    if (connection !== this.#connection || !this.#window(who)) throw away("The attachment changed");
    if (reply.after != null && typeof reply.after !== "string") throw Error("Invalid member receipt");
    return { data: reply.data, kept: reply.kept, after: reply.after };
  }
}

export const node = {
  name: "node",
  settings: { shelfMost: { value: [200, 30], say: "offline shelf limit in megabytes and days" } },
  tables: { node_line: { json: ["own", "at", "detail"] }, attached: { key: "device", writer: "agent" } },
  sql: callSQL + `
    CREATE TABLE IF NOT EXISTS attached (device TEXT PRIMARY KEY, hub TEXT NOT NULL, turn INTEGER NOT NULL, since INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS node_line (id INTEGER PRIMARY KEY CHECK(id=1), own TEXT NOT NULL, at TEXT NOT NULL,
      name TEXT NOT NULL, issued TEXT NOT NULL, state TEXT NOT NULL, device TEXT, person TEXT, server TEXT, board TEXT, detail TEXT);
    CREATE TABLE IF NOT EXISTS node_identity (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT, board TEXT, life INTEGER,
      incarnation TEXT, turn INTEGER NOT NULL, cut INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS node_offer (who TEXT PRIMARY KEY,names TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS node_window (who TEXT PRIMARY KEY,binding TEXT NOT NULL,expires INTEGER,since TEXT);
    CREATE TABLE IF NOT EXISTS shelf (who TEXT,ref TEXT,row TEXT NOT NULL,asOf INTEGER NOT NULL,used INTEGER NOT NULL,
      bytes INTEGER NOT NULL,PRIMARY KEY(who,ref)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS shelf_used ON shelf(used);
    CREATE INDEX IF NOT EXISTS shelf_age ON shelf(asOf);`,
  start(hub) {
    const saved = hub.store.get("SELECT device,board FROM node_identity WHERE id=1");
    if (saved && !hub.live.node) node.attach(hub, saved);
    if (hub.tables.node_line.get(1)) {
      const client = hub.live.memberClient = new MemberClient(hub);
      return client.start();
    }
  },
  state(hub, caller, report) {
    return hub.tx(() => {
      const device = caller.end, here = hub.ledger?.name ?? "here";
      const last = hub.tables.attached.get(device);
      const { turn } = report;
      if (!Number.isSafeInteger(turn) || turn < 1 || last && (turn < last.turn || turn === last.turn && last.hub !== here))
        throw problemOf("state", "This device connected elsewhere. Reconnect to resume work.");
      const result = hub.modules.resource.receiveState(hub, report, caller);
      if (!result.stale && !result.full && (!last || turn > last.turn)) {
        hub.tables.attached.put({ device, hub: here, turn, since: hub.now() });
        for (const session of hub.tables.session.all("WHERE [end]=? AND ended IS NULL AND turn<?", device, turn))
          hub.tables.session.set(session.name, { hub: here, turn });
      }
      return result;
    });
  },
  record(hub, ref, row) {
    const [kind, id] = ref.split("/");
    if (kind !== "task" && kind !== "artifact") return;
    if (!row) return { ref, row: null, isolated: true };
    const source = hub.tables[kind].get(kind === "task" ? id : Number(id));
    const isolated = !source || !source.zone || !!source.held || !!source.gone ||
      hub.modules.member.private(hub, kind === "task" ? { task: id } : source);
    if (isolated) return { ref, isolated, row: null };
    const fields = kind === "task" ? ["id", "n", "zone", "title", "zh", "kind", "state", "p"] :
      ["id", "path", "version", "title", "type", "state", "text", "marked"];
    return { ref, isolated, row: Object.fromEntries(fields.filter(k => Object.hasOwn(row, k)).map(k => [k, row[k]])) };
  },
  attach(hub, identity) {
    if (hub.live.node) throw Error("Already attached to a member identity");
    return hub.live.node = new MemberNode(hub, identity);
  },
  stop(hub) { hub.live.node?.disconnect?.(); hub.live.node?.scrub?.(); return hub.live.memberClient?.stop?.(); }
};
