import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { problemOf } from "./answer.mjs";
import { hash } from "node:crypto";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { once } from "node:events";
import { AGENTS, ROOT, SWARM_HOME } from "./paths.mjs";
import { access, fail, onRevoke } from "./rights.mjs";
import { scheduled } from "./frame.mjs";

export { admit, login, webDoor } from "./browser.mjs";

const fits = file => Buffer.byteLength(file) < (process.platform === "darwin" ? 104 : 108);

export function door(name) {
  if (!/^[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)?$/i.test(name)) throw Error("invalid session name");
  const near = path.join(AGENTS, name, ".door", "socket");
  if (fits(near)) return near;
  const key = hash("sha256", ROOT + "\0" + name).slice(0, 24);
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "u";
  for (const candidate of [
    path.join(SWARM_HOME, "doors", key, "socket"),
    path.join(SWARM_HOME, "d", key.slice(0, 16), "s"),
    path.join(SWARM_HOME, "d", key.slice(0, 12), "s"),
    path.join(os.tmpdir(), "osw-" + uid + "-" + key.slice(0, 16), "s"),
    path.join("/tmp", "osw-" + uid + "-" + key.slice(0, 16), "s")
  ]) {
    if (fits(candidate)) return candidate;
  }
  throw problemOf("place", "the installation path is too long for an agent socket");
}

export async function prepareDoor(file) {
  if (!fits(file)) throw Error("the door path is too long");
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const folder = await lstat(dir);
  if (!folder.isDirectory() || folder.uid !== process.getuid() || folder.mode & 0o077)
    throw Error("the door needs a private directory");
  let old;
  try { old = await lstat(file); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (!old.isSocket() || old.uid !== process.getuid()) throw Error("another file is in the door's place");
  const client = net.connect(file);
  client.setTimeout(1000, () => client.destroy(Error("the previous door did not answer")));
  try {
    await once(client, "connect");
    throw Error("the door is already open");
  } catch (error) {
    if (error.code !== "ECONNREFUSED") throw error;
    const now = await lstat(file);
    if (now.dev !== old.dev || now.ino !== old.ino) throw Error("the previous door changed");
    await unlink(file);
  } finally { client.destroy(); }
}

function identity(hub, name, bindingKey) {
  const session = hub.tables.session.get(name), person = session?.person || "user";
  if (!session || person === name || session.ended != null || session.state === "closed" ||
      session.origin === "program" && hub.tables.program?.get(name)?.token)
    throw fail(403, "this entrance is closed");
  const who = { name, session: name, person, zone: session.zone, role: session.role, task: session.task,
    end: session.end ?? undefined, trust: person === "user" ? "swarm" : "member", proof: null };
  if (hub.live.memberClient && session.origin === "hub" && (who.trust === "member" || who.trust === "swarm")) {
    const memberLease = hub.store.value("SELECT lease FROM shift WHERE session=? AND n=?", name, session.shift);
    if (!memberLease) throw fail(403, "this entrance is closed");
    return access(hub, { ...who, memberLease }).caller;
  }
  const scope = access(hub, who);
  if (person === "user" && session.origin === "hub" && hub.live.trials?.has(name)) {
    return { ...scope.caller, trial: true };
  }
  if (!scope.reach.size) {
    const root = person === "user" && session.role === "lead" && !session.zone && hub.tables.post?.first(
      "WHERE session=? AND state='held' AND zone IN ('','*') AND role='lead' AND ended IS NULL AND (until IS NULL OR until>?)", name, hub.now());
    // A staged successor needs a bound socket to launch. No request receives the binding key.
    const prior = bindingKey && session.origin === "hub" && session.before && hub.tables.session.get(session.before);
    const reserved = prior && !prior.held && (!prior.after || prior.after === name) && prior.boundary === session.boundary &&
      (prior.person || "user") === person && prior.noted?.target === name && prior.noted.handoff === bindingKey;
    if (!root && !reserved && !scope.rootPlan) throw fail(403, "this entrance is closed");
  }
  return scope.caller;
}

export async function openAgentDoor(hub, name, handler, bindingKey) {
  const file = hub.door(name), doors = hub.live.agentDoors ??= new Map();
  // Check each caller's handoff before sharing the socket bind between post.held and launch.
  const first = identity(hub, name, bindingKey);
  let entry = doors.get(name);
  if (!entry) {
    entry = {};
    const forget = () => { if (doors.get(name) === entry) doors.delete(name); };
    // All openers receive the same error. A concurrent release only has to close a successful bind.
    entry.ready = listenDoor(hub, name, file, handler, bindingKey, forget, first).then(
      close => { entry.close = close; },
      error => { forget(); entry.error = error; }
    );
    doors.set(name, entry);
  }
  await entry.ready;
  if ("error" in entry) throw entry.error;
  if (entry.closing || doors.get(name) !== entry) throw fail(403, "this entrance is closed");
  return file;
}

export async function closeAgentDoor(hub, name) {
  const entry = hub.live.agentDoors?.get(name);
  if (!entry) return;
  entry.closing = true;
  if (!entry.close) await entry.ready;
  await entry.close?.();
}

export async function openDoor(hub, name, file, handler, bindingKey, onClose) {
  return listenDoor(hub, name, file, handler, bindingKey, onClose, identity(hub, name, bindingKey));
}

async function listenDoor(hub, name, file, handler, bindingKey, onClose, first) {
  await prepareDoor(file);
  const caller = key => {
    const who = identity(hub, name, key);
    if (who.trial !== first.trial || who.person !== first.person || who.end !== first.end || who.memberLease !== first.memberLease) throw fail(403, "this entrance is closed");
    return who;
  };
  const server = http.createServer(async (req, res) => {
    try {
      if (first.trial && !["/api/table", "/api/me", "/do/me"].includes(req.url.split("?")[0])) {
        const error = fail(403, "a harness trial can only read its own identity");
        return res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify(error));
      }
      await scheduled(() => handler(req, res, caller()));
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error.status !== 403) hub.log("door", error);
      res.writeHead(error.status === 403 ? 403 : 500).end();
    }
  });
  let closed, off;
  function close() {
    if (closed) return closed;
    off?.();
    onClose?.();
    hub.signal.removeEventListener("abort", close);
    closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    // Stop accepting immediately. A self-closing session can still flush its acknowledgement in this commit.
    queueMicrotask(() => server.closeAllConnections());
    return closed;
  }
  await once(server.listen(file), "listening");
  try {
    hub.signal.throwIfAborted();
    caller(bindingKey);
    off = onRevoke(hub, () => {
      try { caller(bindingKey); }
      catch (error) {
        if (error.status !== 403) hub.log("door", error);
        void close().catch(e => hub.log("closing door", e));
      }
    });
    hub.signal.addEventListener("abort", close, { once: true });
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

export async function openMemberProgramDoor(hub, name, file, handler) {
  const who = () => {
    const node = hub.tables.node_line?.get(1);
    if (!hub.live.memberClient || node?.state !== "open" || !node.person) throw fail(403, "this entrance is closed");
    return access(hub, { name, session: name, person: node.person, role: "program", trust: "member", proof: null, memberProgram: true }).caller;
  };
  who();
  await prepareDoor(file);
  const server = http.createServer(async (req, res) => {
    try { await scheduled(() => handler(req, res, who())); }
    catch (error) {
      if (res.headersSent) return res.destroy();
      if (error.status !== 403) hub.log("door", error);
      res.writeHead(error.status === 403 ? 403 : 500).end();
    }
  });
  let closed;
  function close() {
    if (closed) return closed;
    hub.signal.removeEventListener("abort", close);
    closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    queueMicrotask(() => server.closeAllConnections());
    return closed;
  }
  await once(server.listen(file), "listening");
  try {
    hub.signal.throwIfAborted();
    hub.signal.addEventListener("abort", close, { once: true });
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

export async function programDoors(hub, handler) {
  const open = new Map();
  let pending = Promise.resolve(), stopped = false;
  async function refresh() {
    if (stopped || hub.closing) return;
    const live = new Set();
    for (const { name } of hub.tables.program.all("WHERE dropped IS NULL AND token=0 AND until>?", hub.now())) {
      const session = hub.tables.session.get(name);
      if (session?.end && hub.tables.device?.get(session.end)?.kind === "node") continue;
      try { identity(hub, name); live.add(name); }
      catch (error) { if (error.status !== 403) hub.fault("checking program door " + name, error); }
    }
    for (const [name, close] of open) if (!live.has(name)) {
      open.delete(name);
      await close();
    }
    for (const name of live) if (!open.has(name)) {
      try {
        if (!handler) handler = (await import("./http.mjs")).handler(hub);
        open.set(name, await openDoor(hub, name, hub.door(name), handler));
      } catch (error) {
        if (!hub.closing && error.status !== 403) hub.fault("opening program door " + name, error);
      }
    }
  }
  const off = onRevoke(hub, () => {
    pending = pending.then(refresh).catch(error => hub.log("program doors", error));
  });
  async function stop() {
    stopped = true;
    off();
    await pending;
    await Promise.all([...open.values()].map(close => close()));
    open.clear();
  }
  try {
    pending = refresh();
    await pending;
    return { stop, settled: () => pending };
  } catch (error) {
    pending = Promise.resolve();
    await stop();
    throw error;
  }
}
