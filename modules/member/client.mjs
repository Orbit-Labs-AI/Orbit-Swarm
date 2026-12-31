import pkg from "../../package.json" with { type: "json" };
import { errorBody, problemOf } from "../../core/answer.mjs";
import { createPrivateKey, X509Certificate } from "node:crypto";
import path from "node:path";
import { defaultBackend } from "../../host/key.mjs";
import { fingerprint, identity, Link, lineAddress, records, secure } from "../../core/link.mjs";
import { PROTOCOL } from "../../core/release.mjs";
import { fileRef } from "../../core/transfer.mjs";
import { respond } from "../../core/relay.mjs";
import { fail } from "../../core/rights.mjs";

const hello = { protocol: [PROTOCOL.min, PROTOCOL.max], version: pkg.version, system: process.platform };
const offline = () => fail(503, "the member line is offline");
const retry = "member line";
const nearby = new Set(["host", "run", "env", "machine", "allowance"]);
const localResourceVerbs = new Set(["resource.set", "resource.off", "resource.on", "resource.drop", "share.drop"]);

const keys = (file, store) => defaultBackend(store, { stateDir: path.dirname(file) });
const keyName = pin => "device-" + Buffer.from(pin, "hex").toString("base64url");

export async function makeIdentity(hub, store) {
  const { pin, key, cert } = identity();
  try { await keys(hub.store.file, store).set(keyName(pin), key); }
  catch (error) {
    if (error.code === "KEYCHAIN_UNAVAILABLE") throw fail(409, error.message);
    throw error;
  }
  return { pin, cert, store };
}

export function forgetIdentity(file, own) {
  return keys(file, own.store ?? "file").drop(keyName(own.pin));
}

async function signed(hub, profile) {
  const { cert, pin } = profile.own;
  try {
    const key = await keys(hub.store.file, profile.own.store ?? "file").get(keyName(pin));
    const certificate = new X509Certificate(cert);
    if (key && fingerprint(certificate) === pin && certificate.checkPrivateKey(createPrivateKey(key)))
      return { ...profile, own: { key, cert, pin } };
  } catch (cause) {
    if (!(cause instanceof Error)) throw cause;
  }
  throw Object.assign(fail(401, "the device key is unavailable; restore it or join again with a new invitation"), { keyUnavailable: true });
}

async function dial(profile, at, options = {}) {
  const socket = await secure(profile.own, at.url, at.pin);
  const line = new Link(socket, { dial: true, hello: "node", ...options });
  try {
    await line.ready;
    return line;
  } catch (error) {
    line.close(error);
    throw error;
  }
}

async function remember(hub, line, profile, result) {
  if (result.waits || result.state === "waits") {
    if (profile.device) throw fail(409, "the device is no longer admitted");
    const detail = {
      ...(profile.detail ?? {}),
      by: result.by ?? profile.detail?.by ?? "user",
      since: result.since ?? profile.detail?.since ?? hub.now()
    };
    hub.tables.node_line.set(1, { state: "waits", detail });
    await hub.flushed();
    return { state: "waits", waits: result.waits };
  }
  if (result.state !== "open" || result.you !== result.person + "." + profile.name || !result.board || !result.server ||
      result.device !== result.you || profile.device && profile.device !== result.device ||
      profile.board && profile.board !== result.board || !Array.isArray(result.at) || !result.at.length || result.at.length > 32)
    throw fail(409, "the server returned a different membership");
  const at = result.at.map(({ url, pin }) => {
    if (!/^[a-f0-9]{64}$/.test(pin)) throw fail(409, "the server did not supply a certificate pin");
    return { url: lineAddress(url).href, pin };
  });
  const { device, person, board, server, state } = result;
  const detail = { boardTitle: result.boardTitle ?? null, by: result.by ?? profile.detail?.by ?? "user", since: null, why: null };
  hub.tables.node_line.set(1, { at, person, server, device, board, state, detail });
  await hub.flushed();
  const ackPin = result.ackPin && at.some(item => item.pin === result.ackPin)
    ? result.ackPin
    : at.find(item => !profile.at.some(old => old.pin === item.pin))?.pin;
  if (ackPin) await line.request("hello", { ...hello, acceptedPin: ackPin });
  return { device, person, board, server, state };
}

export async function enroll(hub, secret, first) {
  const profile = await signed(hub, hub.tables.node_line.get(1)), at = profile.at[0];
  let line;
  try { line = await dial(profile, at); }
  catch (error) {
    if (first) {
      await forgetIdentity(hub.store.file, profile.own);
      hub.tables.node_line.drop(1);
      await hub.flushed();
    }
    if (error.status) throw error;
    throw offline();
  }
  try {
    if (!first) {
      try { return await remember(hub, line, profile, await line.request("hello", hello)); }
      catch (error) {
        if (profile.state !== "joining" || error.status !== 403) throw error;
        line.close();
        line = await dial(profile, at);
      }
    }
    let result;
    try { result = await line.request("join", { ...hello, secret, name: profile.name }); }
    catch (error) {
      if (![400, 403, 426].includes(error.status)) throw error;
      hub.tables.node_line.set(1, { state: "refused", own: {}, at: [] });
      await hub.flushed();
      await forgetIdentity(hub.store.file, profile.own);
      const reply = errorBody(error);
      throw problemOf(reply.error, reply.say);
    }
    return await remember(hub, line, profile, result);
  } finally { line.close(); }
}

async function locate(profile) {
  let failure;
  for (const at of profile.at) {
    let line;
    try {
      line = await dial(profile, at);
      const reply = await line.request("hello", hello);
      const same = profile.device ? reply.device === profile.device && (reply.state === "cut" || profile.board === reply.board)
        : profile.state === "waits" && (reply.state === "waits" || reply.device?.endsWith("." + profile.name));
      if (!same) throw fail(409, "confirm this device on its original server before leaving");
      return { line, reply };
    } catch (error) {
      line?.close();
      failure = error;
    }
  }
  throw failure ?? offline();
}

export async function detach(hub, row) {
  const profile = await signed(hub, row);
  const { line, reply } = await locate(profile);
  let failure;
  try {
    if (reply.state === "cut") return reply.device;
    if (reply.state === "waits") await line.request("bye", {});
    else await line.request("do", { verb: "member.cut", key: "leave:" + reply.device, args: { who: reply.device } });
  } catch (error) {
    // A committed cut closes its own line, so the next authenticated hello is the receipt.
    failure = error;
  } finally { line.close(); }
  const verify = await locate(profile);
  verify.line.close();
  if (verify.reply.state !== "cut") throw failure ?? fail(503, "the server did not confirm the cut");
  return verify.reply.device;
}

export class MemberClient {
  #line;
  #lineAbort;
  #connecting;
  #closed = false;
  #delay = 500;
  #next = 0;
  #commands = new Map();
  #pending = new Set();
  #programDoors = new Map();
  #programLock = Promise.resolve();
  #programEpoch = 0;
  #epoch = 0;
  #offlineSince = null;
  #refreshStreak = { cause: null, count: 0, at: 0 };
  #openStreak = { cause: null, count: 0, told: false };

  constructor(hub) { this.hub = hub; }

  get epoch() { return this.#epoch; }

  start() {
    return this.#connecting ??= this.#open().finally(() => { this.#connecting = undefined; });
  }

  async #relocate(line, stream, { url, pin, switchNow }) {
    const hub = this.hub, profile = hub.tables.node_line.get(1);
    if (!/^[a-f0-9]{64}$/.test(pin) || !profile.device || profile.state !== "open") throw offline();
    const at = [{ url: lineAddress(url).href, pin }, ...profile.at.filter(item => item.pin !== pin)].slice(0, 32);
    hub.tables.node_line.set(1, { at });
    await hub.flushed();
    if (switchNow) {
      this.#next = 0;
      this.#commands.clear();
      await this.start();
      if (!this.online || line === this.#line) throw offline();
      const prior = [...this.#pending];
      stream.once("finish", () => Promise.allSettled(prior).then(() => line.close()));
    }
    return { accepted: true };
  }

  async #acceptKeyPin({ pins, fingerprint }) {
    const hub = this.hub, profile = hub.tables.node_line.get(1);
    if (!/^[a-f0-9]{64}$/.test(fingerprint) || !profile.device || profile.state !== "open") throw offline();
    const currentPin = typeof pins?.[0] === "string" ? pins[0] : null;
    const urls = [...new Set(profile.at.filter(item => !currentPin || item.pin === currentPin).map(item => item.url))];
    const targets = urls.length ? urls : [...new Set(profile.at.map(item => item.url))];
    const added = targets.map(url => ({ url, pin: fingerprint }))
      .filter(item => !profile.at.some(old => old.url === item.url && old.pin === item.pin));
    if (added.length) {
      const at = [...profile.at, ...added].slice(0, 32);
      hub.tables.node_line.set(1, { at });
      await hub.flushed();
    }
    return { accepted: true, fingerprint };
  }

  async #open(hops = 0) {
    const hub = this.hub, profile = hub.tables.node_line.get(1);
    if (this.#closed || hub.closing || ["cut", "refused"].includes(profile.state) || !profile.at?.length) return;
    let line, from;
    const closed = () => {
      if (!line || line !== this.#line) return;
      this.#line = undefined;
      const abort = this.#lineAbort;
      this.#lineAbort = undefined;
      abort?.abort();
      this.#offlineSince = hub.now();
      this.#commands.clear();
      void this.syncPrograms([]);
      hub.live.node?.disconnect(line);
      this.#retry();
    };
    try {
      const credentials = await signed(hub, profile);
      let failure;
      for (let tries = 0; tries < profile.at.length; tries++) {
        const at = profile.at[(this.#next + tries) % profile.at.length];
        try {
          line = await dial(credentials, at, {
            closed,
            handle: (kind, body, _claimed, stream) => {
              if (!from || line !== this.#line) throw offline();
              if (kind === "move.entrance") return this.#relocate(line, stream, body);
              if (kind === "key.pin") return this.#acceptKeyPin(body);
              return respond(hub, kind, body, from, stream);
            }
          });
          this.#next = (this.#next + tries) % profile.at.length;
          break;
        } catch (error) {
          failure = error;
          if (this.#closed || hub.closing) return;
        }
      }
      if (!line) throw failure ?? offline();
      if (this.#closed || hub.closing) return line.close();
      const auth = await line.request("hello", hello);
      if (auth.state === "moved") {
        if (hops >= 3 || auth.device !== profile.device || auth.board !== profile.board) throw offline();
        await this.#relocate(line, null, { url: auth.url, pin: auth.pin });
        line.close();
        this.#next = 0;
        return this.#open(hops + 1);
      }
      if (auth.state === "cut" && (auth.device === profile.device ||
          profile.state === "waits" && !profile.device && auth.device?.endsWith("." + profile.name))) {
        await hub.live.node?.stopAgents?.();
        hub.live.node?.cut();
        hub.tables.node_line.set(1, {
          state: "cut",
          device: auth.device,
          detail: {
            ...(profile.detail ?? {}),
            by: auth.by ?? profile.detail?.by ?? "user",
            since: auth.since ?? hub.now(),
            why: auth.why ?? null
          }
        });
        await hub.flushed();
        return line.close();
      }
      const status = await remember(hub, line, profile, auth);
      if (status.state === "waits") {
        line.close();
        return this.#retry();
      }
      const node = hub.live.node ?? hub.modules.node.attach(hub, status);
      from = { end: status.server, person: status.person, trust: "swarm" };
      this.#line = line;
      this.#lineAbort = new AbortController();
      this.#epoch++;
      this.#refreshStreak = { cause: null, count: 0, at: 0 };
      this.#openStreak = { cause: null, count: 0, told: false };
      this.refreshPaused = null;
      this.openPaused = null;
      this.server = status.server;
      const windowKey = w => JSON.stringify((w.windows ?? []).map(x => [x.who, x.window, x.revision]));
      let lastWindows = windowKey(auth), lastSeq = auth.seq ?? "";
      const refresh = error => {
        if (line !== this.#line || line.done || this.#closed || hub.closing) return;
        if (error === true) {
          this.#refreshStreak = { cause: null, count: 0, at: 0 };
          return;
        }
        const now = hub.now();
        const cause = (error?.message ?? "closed") + "|" + lastWindows + "|" + lastSeq;
        const count = this.#refreshStreak.cause === cause && now - this.#refreshStreak.at <= 60_000
          ? this.#refreshStreak.count + 1 : 1;
        this.#refreshStreak = { cause, count, at: now };
        if (count >= 3) {
          if (!this.refreshPaused) {
            this.refreshPaused = { cause: error?.message ?? "closed", count };
            hub.log("member projection stopped after 3 failures of the same cause: " + (error?.message ?? "closed"));
          }
          return;
        }
        this.#commands.clear();
        hub.later("member projection", 100, async () => {
          if (line !== this.#line || line.done || this.#closed) return;
          try {
            const epoch = this.#programEpoch;
            const current = await line.request("hello", hello);
            if (current.state !== "open" || current.device !== status.device) throw offline();
            const nextWindows = windowKey(current), nextSeq = current.seq ?? "";
            if (nextWindows !== lastWindows || (nextSeq && nextSeq !== lastSeq)) {
              lastWindows = nextWindows;
              lastSeq = nextSeq;
              this.#refreshStreak = { cause: null, count: 0, at: 0 };
            }
            if (current.ackPin) await remember(hub, line, hub.tables.node_line.get(1), current);
            await node.refresh(line, current, refresh);
            await this.syncPrograms(current.programs ?? [], epoch);
          } catch (err) { this.error = err; line.close(err); }
        });
      };
      const stateReply = await node.connect(line, () => auth, async turn => {
        hub.live.resourceTurn = turn;
        if (hub.modules.resource && !hub.tables.resource.get(hub.modules.resource.here(hub)))
          await hub.modules.resource.report(hub);
        return hub.modules.resource.state(hub, status.server, turn);
      }, refresh);
      await this.syncPrograms(auth.programs ?? []);
      hub.modules.resource?.acknowledgeAgents?.(hub, stateReply);
      if (hub.modules.resource?.applyDropShares?.(hub, stateReply)) await this.syncState().catch(() => {});
      this.#delay = 500;
      this.#next = 0;
      this.#offlineSince = null;
      this.error = undefined;
    } catch (error) {
      line?.close();
      if (!this.#closed && !hub.closing) {
        this.#offlineSince ??= hub.now();
        this.error = error;
        if (error.keyUnavailable) return;
        const permanent = [400, 401, 403, 409, 426].includes(error.status);
        const cause = String(error.status ?? error.code ?? error.message ?? "error");
        const same = this.#openStreak.cause === cause;
        const count = same ? this.#openStreak.count + 1 : 1;
        this.#openStreak = { cause, count, told: same ? this.#openStreak.told : false };
        if (permanent && count >= 3) {
          if (!this.#openStreak.told) {
            this.#openStreak.told = true;
            this.openPaused = { cause, count, message: error.message };
            hub.log("member reconnect stopped after 3 failures of the same cause: " + error.message);
          }
          return;
        }
        this.#next++;
        this.#retry();
      }
    }
  }

  #retry() {
    if (this.#closed || this.hub.closing) return;
    const delay = this.#delay * (1 + Math.random() / 5);
    this.#delay = Math.min(30000, this.#delay * 2);
    this.hub.later(retry, Math.ceil(delay), () => this.start());
  }

  lineStatus() {
    const profile = this.hub.tables.node_line?.get(1);
    if (!profile) return null;
    const detail = profile.detail ?? {};
    const state = profile.state === "cut" ? "cut"
      : profile.state === "waits" ? "waits"
      : this.online ? "open" : "offline";
    return {
      state,
      board: detail.boardTitle ?? profile.board ?? null,
      by: detail.by ?? "user",
      person: profile.person ?? null,
      device: profile.device ?? null,
      since: state === "offline" ? (this.#offlineSince ?? detail.since ?? null) : (detail.since ?? null),
      why: detail.why ?? null
    };
  }

  unavailable() {
    const line = this.lineStatus();
    if (line?.state === "cut") {
      const reason = line.why ? ` (${line.why})` : "";
      return problemOf("right", `this device was cut off from the server${reason}; run swarm down && swarm server leave to unlink this board`, { case: "cut", line });
    }
    if (line?.state === "waits") {
      return problemOf("away", "this device is waiting for confirmation; give your six-digit code to the inviter to run swarm member allow", { case: "waits", line });
    }
    if ([401, 503].includes(this.error?.status)) {
      if (!line) return this.error;
      const body = errorBody(this.error);
      return problemOf(body.error === "broken" ? "away" : body.error, body.say, { case: "offline", line });
    }
    return line ? problemOf("away", "the member line is offline", { case: "offline", line }) : offline();
  }
  get online() { return !!this.#line && !this.#line.done; }
  connectedTo(end) { return this.online && this.server === end; }

  isLocalResource(id) {
    if (typeof id !== "string") return false;
    const hereId = this.hub.modules.resource?.here(this.hub) ?? "here";
    const device = this.hub.live.node?.device ?? this.hub.tables.node_line?.get(1)?.device;
    return id === hereId || id.startsWith(hereId + "/") ||
      !!device && (id === device || id.startsWith(device + "/"));
  }

  remote(fn, args) {
    if (/^(?:harness|key|secret)\./.test(fn.command ?? fn.name)) return false;
    if (fn.command === "server.show" || fn.name === "health") return false;
    if (fn.name === "run" && args && (args.task || args.zone || args.on && !this.isLocalResource(args.on))) return true;
    if (fn.name === "env.try" && args && (args.zone || typeof args.id === "string" && args.id.includes(":") || args.on && !this.isLocalResource(args.on))) return true;
    if (fn.name === "open") return !!args?.phone;
    if (fn.module === "log" || fn.command === "resource.list" || fn.name === "resources" || fn.name === "me" || fn.command === "me") return this.online;
    if (fn.offline || nearby.has(fn.module) || fn.name === "share.add") return false;
    if (localResourceVerbs.has(fn.name) && (!args || this.isLocalResource(args.id))) return false;
    return true;
  }

  async syncState() {
    if (!this.online || !this.server || !this.hub.modules.resource) return;
    return this.hub.modules.resource.publish(this.hub, this.server);
  }

  bearer(pin) { return this.request("bearer", { pin }); }

  syncPrograms(names = [], epoch) {
    return this.#programLock = this.#programLock.then(async () => {
      if (epoch !== undefined && epoch !== this.#programEpoch) return;
      const keep = this.#closed || this.hub.closing || !this.#line ? new Set() : new Set(names);
      for (const [name, close] of [...this.#programDoors]) if (!keep.has(name)) {
        this.#programDoors.delete(name);
        await close().catch(() => {});
      }
      if (!keep.size) return;
      const [{ openMemberProgramDoor }, { handler }] = await Promise.all([
        import("../../core/door.mjs"), import("../../core/http.mjs")
      ]);
      for (const name of keep) if (!this.#programDoors.has(name)) {
        try {
          const close = await openMemberProgramDoor(this.hub, name, this.hub.door(name), handler(this.hub));
          if (this.#closed || this.hub.closing || !this.#line) { await close().catch(() => {}); break; }
          this.#programDoors.set(name, close);
        } catch (error) {
          if (!this.hub.closing) this.hub.log("member program door " + name, error);
        }
      }
    }).catch(() => {});
  }

  openProgramDoor(name) {
    this.#programEpoch++;
    let door;
    return (this.#programLock = this.#programLock.then(async () => {
      if (this.#closed || this.hub.closing || !this.#line) return;
      door = this.hub.door(name);
      if (this.#programDoors.has(name)) return;
      const [{ openMemberProgramDoor }, { handler }] = await Promise.all([
        import("../../core/door.mjs"), import("../../core/http.mjs")
      ]);
      const close = await openMemberProgramDoor(this.hub, name, door, handler(this.hub));
      if (this.#closed || this.hub.closing || !this.#line) { await close().catch(() => {}); door = undefined; return; }
      this.#programDoors.set(name, close);
    })).then(() => door);
  }

  closeProgramDoor(name) {
    this.#programEpoch++;
    return this.#programLock = this.#programLock.then(async () => {
      const close = this.#programDoors.get(name);
      if (!close) return;
      this.#programDoors.delete(name);
      await close().catch(() => {});
    }).catch(() => {});
  }

  async commands(name, refresh = true, as, programEnd) {
    if (!this.#line && !this.#connecting) throw this.unavailable();
    if (!as && !programEnd && !refresh && this.#commands.has(name)) return this.#commands.get(name);
    const commands = new Set(await this.request("read", { read: "table", name, ...(as && { as }), ...(programEnd && { programEnd }) }));
    if (!as && !programEnd) this.#commands.set(name, commands);
    return commands;
  }

  async *follow(body, signal) {
    if (this.#connecting) await this.#connecting.catch(() => {});
    const line = this.#line, lineAbort = this.#lineAbort;
    if (!line) throw this.unavailable();
    const combined = signal && lineAbort ? AbortSignal.any([signal, lineAbort.signal]) : (lineAbort?.signal ?? signal);
    const source = await line.stream("stream", body, combined);
    for await (const { entry } of records(source)) {
      if (line !== this.#line || lineAbort?.signal.aborted) throw this.unavailable();
      yield entry;
    }
  }

  files(name, signal, programEnd) {
    const client = this, extra = programEnd ? { programEnd } : {};
    let selected;
    return {
      async file(ref, path) {
        const item = await client.request("object", { action: "file", name, ref, path, ...extra });
        if (!item) return;
        if (!fileRef(item.ref) || !item.ref.includes("@") || item.ref.split("@")[0] !== ref.split("@")[0] ||
            ref.includes("@") && ref !== item.ref || !Number.isSafeInteger(item.bytes) || item.bytes < 0)
          throw fail(422, "invalid file reply");
        selected = { ref: item.ref, path, line: client.#line };
        return item;
      },
      async *stream(digest, range) {
        const line = client.#line;
        if (!line || line !== selected?.line) throw offline();
        const source = await line.stream("object", { action: "stream", name, ref: selected.ref, path: selected.path, digest, range, ...extra }, signal);
        for await (const chunk of source) {
          if (line !== client.#line) throw offline();
          yield chunk;
        }
      },
      head: key => client.request("object", { action: "head", key, name, ...extra }),
      upload: (key, source, options) => client.request("object", { action: "upload", name, key, options, ...extra }, 60000, source)
    };
  }

  async request(kind, body, timeout = 30000, source) {
    if (this.#connecting) await this.#connecting.catch(() => {});
    const line = this.#line;
    if (!line) throw this.unavailable();
    const pending = line.request(kind, body, timeout, source);
    this.#pending.add(pending);
    try {
      const result = await pending;
      if (line !== this.#line) throw this.unavailable();
      return result;
    } catch (error) {
      if (error.status !== 421 || source || line === this.#line || !this.online ||
          !(kind === "read" || kind === "do" && body.key)) throw error;
      return this.#line.request(kind, body, timeout);
    } finally { this.#pending.delete(pending); }
  }

  stop() {
    this.#closed = true;
    if (!this.hub.closing) {
      this.hub.later(retry);
      this.hub.later("member projection");
      this.hub.later("member session report");
    }
    const abort = this.#lineAbort;
    this.#lineAbort = undefined;
    abort?.abort();
    this.#line?.close();
    return Promise.allSettled([this.#connecting, this.syncPrograms([])]);
  }
}
