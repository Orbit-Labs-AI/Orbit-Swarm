import { hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { STATE } from "../../core/paths.mjs";
import { guarantees } from "../env/walls.mjs";
import { ended } from "../dispatch/loan.mjs";
import { environment } from "../env/types.mjs";
import { archive } from "../repo/store.mjs";
import { binding, storeOf } from "../repo/workplace.mjs";
import { head, upload } from "../context/upload.mjs";
import { registry } from "../type/registry.mjs";

const receipts = path.join(STATE, "run-receipts");
const digest = input => hash("sha256", JSON.stringify(input, (_, value) =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value), "hex");
const equal = (a, b) => Array.isArray(a) && a.length === 2 && a.every((n, i) => n === b?.[i]);
export const digestOf = ({ from, lease, ...input }) => digest(input);

export function envelope(hub, spec) {
  const { run, epoch, person, zone, repo, commit, command, needs, keep, reads, seed, source, rule, origin,
    check, version, digest: checkDigest, bundle, sourceDate, proof, task, driver, trial } = spec;
  const env = environment(hub, spec.env, zone);
  const id = spec.read ?? "exit";
  if (!registry(hub).boards.has("check")) hub.modules.check.types(hub);
  const type = hub.modules.type.get(hub, "check", id, undefined, { zone });
  if (type.aside) throw Error("unavailable result reader");
  const read = { id: "check/" + type.scope + ":" + type.id + "@" + type.v, rules: spec.reader, digest: type.digest };
  return { run, epoch, person, zone, repo, commit, command, needs, keep, reads, seed, source, rule, origin,
    env, read, check, version, digest: checkDigest, bundle, sourceDate, proof, task, driver, ...(trial && { trial }) };
}

export async function attachSource(hub, packet) {
  const row = binding(hub, packet);
  const { data, sourceDate } = await archive(storeOf(hub, row).dir, packet.commit, packet.reads, row.subpath);
  packet.bundle = hash("sha256", data);
  packet.sourceDate = sourceDate;
  return data;
}

function authorize(hub, body, from) {
  const row = hub.tables.lease.get(body.lease);
  const node = hub.modules.resource.here(hub);
  if (!row || from?.trust !== "swarm" || row.trace !== from.end || row.node !== node || row.id !== body.lease ||
    row.run !== (body.stop ?? body.run) || !equal(row.epoch, body.epoch)) throw Error("invalid run lease");
  if (body.stop) return row;
  if (row.zone !== body.zone || row.person !== body.person || row.request.digest !== digestOf(body)
    || !body.env?.digest || !body.read?.digest || !Number.isSafeInteger(body.from) || body.from < 0
    || ["cores", "memory", "disk"].some(k => body.needs[k] !== row.takes[node][k])
    || row.request.limit !== body.needs.minutes * 60000) throw Error("lease does not match request");
  const owns = hub.modules.resource.isOwner ? hub.modules.resource.isOwner(hub, row.person, true) : row.person === (hub.person ?? "user");
  if (!owns && !row.share) throw Error("unshared run lease");
  return row;
}

function write(file, data) {
  fs.writeFileSync(file + ".new", JSON.stringify(data), { mode: 0o600, flush: true });
  fs.renameSync(file + ".new", file);
}

function begin(hub, body, lease, work, file, id) {
  const controller = new AbortController();
  const state = { controller, lease: lease.id, bytes: 0, rows: [], tick: Promise.withResolvers() };
  const notify = () => { state.tick.resolve(); state.tick = Promise.withResolvers(); };
  const hooks = {
    signal: controller.signal,
    observed(manifest) { state.manifest = manifest; },
    phase(row) { state.phase = row; notify(); },
    tell(data) {
      const text = data.stdout ?? data.stderr;
      if (!text) return;
      const bytes = Buffer.from(text, "base64");
      if (state.bytes + bytes.length > 25_000_000) { state.gap = true; return; }
      if (state.gap) return;
      state.bytes += bytes.length;
      state.rows.push(bytes);
      notify();
    }
  };
  const finish = async () => {
    const owns = hub.modules.resource.isOwner ? hub.modules.resource.isOwner(hub, lease.person, true) : lease.person === (hub.person ?? "user");
    const spec = { ...body, shared: !owns, read: body.read.id, reader: body.read.rules };
    const { output = "", kept = {}, why, ...result } = await work(hub, spec, hooks,
      { lease: lease.id, epoch: lease.epoch, ports: lease.ports, machine: lease.node });
    const current = hub.tables.lease.get(lease.id);
    if (current?.run !== lease.run || !equal(current.epoch, lease.epoch) || current.request.digest !== lease.request.digest) throw Error("stale run lease");
    await hub.modules.resource.release(hub, lease.id, { clean: true, why: result.state ?? "done",
      peak: { memory: result.peak }, used: { seconds: result.seconds, cpu: result.cpu, disk: result.disk } });
    const holder = "receipt/" + id;
    const log = await hub.objects.put(Buffer.from(output), { holder });
    const files = Object.create(null);
    for (const [key, data] of Object.entries(kept)) files[key] = await hub.objects.put(data, { holder });
    const terminal = { ...result, log, kept: files, gap: !!state.gap, run: body.run, epoch: body.epoch, lease: body.lease, ...(state.manifest != null && { manifest: state.manifest }) };
    if (result.code == null) { delete terminal.code; terminal.why = why ?? result.state; }
    else if (why) terminal.text = why;
    write(file, { id, terminal });
    return terminal;
  };
  state.done = finish().catch(async error => {
    if (hub.tables.lease.get(lease.id)?.ended == null)
      await hub.modules.resource.release(hub, lease.id, { clean: true, why: "lost" }).catch(() => {});
    return { run: body.run, lease: body.lease, epoch: body.epoch, why: "lost", text: error.message };
  })
    .then(row => { state.terminal = row; notify(); return row; });
  return state;
}

export async function* answer(hub, body, from, signal, work, root = receipts) {
  if (typeof from === "string") from = { end: from, trust: "swarm" };
  const { part, fetch, ...request } = body;
  body = request;
  const lease = authorize(hub, body, from);
  const key = digest([from.end, lease.run, lease.epoch]), file = path.join(root, key);
  const live = hub.live.executions ??= new Map();
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  const id = digest([body.lease, lease.request.digest]);
  if (old && old.id !== id) throw Error("different request for this run");
  if (fetch) {
    const result = old?.terminal;
    if (!result || fetch !== result.log && !Object.values(result.kept ?? {}).includes(fetch)) throw Error("unrelated run evidence");
    for await (const bytes of hub.objects.stream(fetch)) {
      for (let i = 0; i < bytes.length || i === 0; i += 48000) yield { bytes: bytes.subarray(i, i + 48000).toString("base64") };
    }
    return;
  }
  let state = live.get(key);
  if (body.stop) {
    if (state) state.controller.abort(Error("stopped by home"));
    yield state ? await state.done : old?.terminal ?? { why: "lost", run: body.stop, lease: body.lease, epoch: body.epoch };
    return;
  }
  if (!old) {
    if (lease.state !== "held" || lease.ended != null || lease.until != null && lease.until <= hub.now() || ended(hub, lease)) throw Error("run lease expired");
    guarantees({ ...body.env, shared: !!lease.share, hard: body.needs.hard });
    if (body.bundle) {
      const scope = { device: from.end, who: "lease/" + lease.id, person: lease.person, boundary: lease.zone ?? "" };
      if (part) {
        const data = Buffer.from(part.bytes, "base64");
        yield await upload(hub, scope, body.bundle, data, { length: part.length, offset: part.offset, bytes: data.length });
        return;
      }
      const ready = head(hub, scope, body.bundle);
      if (!ready?.digest) { yield { need: [body.bundle], offset: ready?.offset ?? 0 }; return; }
    }
    fs.mkdirSync(root, { mode: 0o700, recursive: true });
    write(file, { id });
    state = begin(hub, body, lease, work, file, id);
    live.set(key, state);
    state.done.finally(() => live.delete(key));
  }
  if (!state && !old.terminal) {
    yield { why: "lost", run: body.run, lease: body.lease, epoch: body.epoch };
    return;
  }
  yield { state: "preparing" };
  let at = 0, idx = 0, sent = false, announced = false;
  const rows = state ? state.rows : old.terminal.log ? [await hub.objects.get(old.terminal.log)] : [];
  while (true) {
    signal?.throwIfAborted();
    if (state?.phase && !announced) { yield state.phase; announced = true; }
    while (idx < rows.length) {
      const parts = [rows[idx++]];
      let total = parts[0].length;
      while (idx < rows.length && total + rows[idx].length <= 47000) {
        total += rows[idx].length;
        parts.push(rows[idx++]);
      }
      const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, total);
      for (let offset = 0; offset < bytes.length; offset += 47000) {
        const part = bytes.subarray(offset, offset + 47000);
        const skip = Math.max(0, body.from - at);
        at += part.length;
        if (skip >= part.length) continue;
        if (sent) await delay(50, undefined, { signal });
        yield { out: part.subarray(skip).toString("base64"), at };
        sent = true;
      }
    }
    if (!state || state.terminal) break;
    await state.tick.promise;
  }
  const terminal = state?.terminal ?? old.terminal;
  if (body.from > at && !terminal.gap && !terminal.cut) throw Error("log offset past received bytes");
  yield terminal;
}

function received(root, request) {
  return path.join(root, digest([request.lease, request.epoch]) + ".log");
}

export async function receive(rows, request, hooks, root = receipts) {
  fs.mkdirSync(root, { mode: 0o700, recursive: true });
  const file = received(root, request);
  let at = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  let terminal, gap = false;
  for await (const row of rows) {
    if (terminal) throw Error("unexpected row after terminal result");
    if (row.state === "preparing" || row.state === "running") { hooks.phase?.(row); continue; }
    if (row.out != null) {
      const bytes = Buffer.from(row.out, "base64");
      if (!Number.isSafeInteger(row.at) || row.at < bytes.length || bytes.length > 48000) throw Error("invalid log offset");
      if (row.at <= at) continue;
      if (row.at > at + bytes.length) { gap = true; continue; }
      const next = bytes.subarray(bytes.length - (row.at - at));
      if (row.at > 50_000_000) throw Error("log limit");
      fs.appendFileSync(file, next, { mode: 0o600, flush: true });
      at = row.at;
      await hooks.tell?.({ stdout: next.toString("base64") });
      continue;
    }
    if (["code", "why", "need"].filter(k => Object.hasOwn(row, k)).length !== 1) throw Error("invalid terminal result");
    if (!row.need && (row.run !== request.run || !equal(request.epoch, row.epoch) || row.lease !== request.lease)) throw Error("stale run result");
    terminal = row;
  }
  if (!terminal) throw Error("missing terminal result");
  if (terminal.need) return terminal;
  if (hooks.stop) {
    fs.rmSync(file, { force: true });
    return terminal;
  }
  const cached = at ? fs.readFileSync(file) : Buffer.alloc(0);
  const pulled = terminal.log && hooks.fetch ? (hash("sha256", cached) === terminal.log ? cached : await hooks.fetch(terminal.log)) : undefined;
  if ((gap || terminal.gap || terminal.cut) && !pulled) throw Error("gap in remote log");
  fs.rmSync(file, { force: true });
  return { ...terminal, output: (pulled ?? cached).toString() };
}

export function listen(hub, execute) {
  hub.answer("run", (body, from, signal) => answer(hub, body, from, signal, (hub, spec, hooks, grant) => {
    if (!hub.modules.type?.get || !["clean", "container"].includes(spec.env.base) || !spec.commit || spec.agent || spec.door ||
      digestOf(envelope(hub, spec)) !== digestOf(body)) throw Error("unavailable remote environment or reader");
    return execute(hub, spec, hooks, grant);
  }));
}

export async function remote(hub, grant, request, hooks, source) {
  const body = { ...request, lease: grant.lease };
  const { signal } = hooks;
  const { machine } = grant;
  let remaining = 150_000_000;
  const fetch = async digest => {
    async function* chunks() {
      for await (const row of hub.ask(machine, "run", { ...body, fetch: digest }, { signal })) {
        const bytes = Buffer.from(row.bytes, "base64");
        if (bytes.length > 48000 || (remaining -= bytes.length) < 0) throw Error("remote evidence limit");
        yield bytes;
      }
    }
    await hub.objects.put(chunks(), { digest, holder: "run/" + body.run });
    return hub.objects.get(digest);
  };
  let terminal;
  try {
    body.from = fs.statSync(received(receipts, body), { throwIfNoEntry: false })?.size ?? 0;
    const execute = async () => receive(await hub.ask(machine, "run", body, { signal }), body, { ...hooks, fetch });
    let reply = await execute();
    if (reply.need) {
      if (!source || reply.need.length !== 1 || reply.need[0] !== request.bundle ||
          !Number.isSafeInteger(reply.offset) || reply.offset < 0 || reply.offset >= source.length) throw Error("invalid export request");
      for (let offset = reply.offset; offset < source.length;) {
        const bytes = source.subarray(offset, offset + 384 * 1024);
        const part = { offset, length: source.length, bytes: bytes.toString("base64") };
        const [ack] = await Array.fromAsync(hub.ask(machine, "run", { ...body, part }, { signal }));
        offset += bytes.length;
        if (offset === source.length ? ack?.digest !== request.bundle : ack?.offset !== offset) throw Error("invalid export receipt");
      }
      reply = await execute();
      if (reply.need) throw Error("missing authorized export");
    }
    terminal = reply;
    if (terminal.manifest != null) hooks.observed?.(terminal.manifest);
    const kept = Object.create(null);
    for (const [key, id] of Object.entries(terminal.kept ?? {})) {
      if (key !== request.source && !request.keep?.includes(key)) throw Error("unexpected remote evidence");
      kept[key] = await fetch(id);
    }
    const { code, text, why, seconds, peak, cpu, disk, setup, cut, output, state, signal: killed } = terminal;
    const result = { code, signal: killed, seconds, peak, cpu, disk, setup, cut, output, kept, why: why ?? text };
    if (code == null) result.state = ["over", "lost", "stopped"].includes(state) ? state : "unknown";
    return result;
  } finally {
    if (!terminal && signal.aborted && !signal.reason?.lapsed) {
      const stop = { stop: body.run, lease: body.lease, epoch: body.epoch };
      const reply = await hub.ask(machine, "run", stop, { signal: AbortSignal.timeout(5000) });
      await receive(reply, body, { stop: true });
    }
  }
}

