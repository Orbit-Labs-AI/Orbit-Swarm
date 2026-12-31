import pkg from "../../package.json" with { type: "json" };
import { canOffer, charge } from "../../core/access.mjs";
import { errorBody, isProblem, problemOf, rowLimit } from "../../core/answer.mjs";
import { digest } from "../../core/call.mjs";
import { memberPurpose } from "../../core/secret.mjs";
import { terminalOnly } from "../../core/calls.mjs";
import { Link, lineAddress } from "../../core/link.mjs";
import { stateDirOf } from "../../core/move.mjs";
import { PROTOCOL } from "../../core/release.mjs";
import { isAccessReviewPending } from "../../core/restore.mjs";
import { access, allows, deviceWrite, fail, onRevoke, personCaller, reading, seesErasure, ticket } from "../../core/rights.mjs";
import { channel, stream } from "../../core/stream.mjs";
import { pageVisit } from "../../core/browser.mjs";
import { fileRef, releaseMember } from "../../core/transfer.mjs";
import { table } from "../../core/table.mjs";
import { bindsCheckout, isDestination } from "../../core/usage.mjs";

const bodyLimit = 1024 * 1024;
const closed = () => fail(403, "this entrance is closed");
const invalid = () => fail(400, "check the invitation and try again");
const missing = () => fail(404, "nothing here");
const small = value => typeof value === "string" && value.length > 0 && value.length <= 128;

function currentHubMode(hub) {
  if (hub.readOnly) return "read";
  if (hub.mode) return hub.mode;
  if (hub.trial) return "trial";
  if (hub.rest) return "rest";
  return "normal";
}

function checkMemberAdmissionGate(hub) {
  const mode = currentHubMode(hub);
  if (mode !== "normal") {
    throw problemOf("away", "server is in {mode} mode; retry later", { mode }, { case: "retry-later", mode, wait: 5000 });
  }
  if (isAccessReviewPending(stateDirOf(hub))) {
    throw problemOf("away", "access review pending after restore; complete swarm server access-review --approve", {}, { case: "review-pending", wait: 5000 });
  }
}

export function invitation(secret, { pin, url }) {
  lineAddress(url);
  if (!/^[a-f0-9]{64}$/.test(pin) || !/^[\w-]{22}$/.test(secret)) throw invalid();
  return "swarm1-" + Buffer.concat([Buffer.from(pin, "hex"), Buffer.from(secret, "base64url"), Buffer.from(url)]).toString("base64url");
}

export function unpack(code) {
  if (typeof code !== "string" || code.length > 2048 || !/^swarm1-[\w-]+$/.test(code)) throw invalid();
  const data = Buffer.from(code.slice(7), "base64url");
  if (data.length <= 48 || data.toString("base64url") !== code.slice(7)) throw invalid();
  const pin = data.subarray(0, 32).toString("hex"), secret = data.subarray(32, 48).toString("base64url");
  const url = data.subarray(48).toString();
  lineAddress(url);
  return { pin, secret, url };
}

function protocol({ protocol: range }, hub, peer) {
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) ||
      range[0] > range[1] || range[0] > PROTOCOL.max || range[1] < PROTOCOL.min) {
    if (hub && !hub.closing && !hub.store?.readOnly && !hub.rest) {
      const target = "line/" + (peer || "member");
      try {
        hub.emit("network.version", {
          ref: target, by: "hub", level: 2, class: "network", code: "version.old", thing: target,
          text: `Peer ${peer || "member"} uses an incompatible protocol version (${JSON.stringify(range)}).`,
          data: { peer: peer || null, range, local: [PROTOCOL.min, PROTOCOL.max], code: "version.old" }
        });
      } catch {}
    }
    throw problemOf("old", "update the older installation before joining");
  }
  const negotiated = Math.min(range[1], PROTOCOL.max);
  if (negotiated < PROTOCOL.max && hub && !hub.closing && !hub.store?.readOnly && !hub.rest) {
    const target = "line/" + (peer || "member");
    try {
      hub.emit("network.version", {
        ref: target, by: "hub", level: 2, class: "network", code: "version.old", thing: target,
        text: `Peer ${peer || "member"} negotiated older protocol version ${negotiated} (current ${PROTOCOL.max}).`,
        data: { peer: peer || null, negotiated, current: PROTOCOL.max, code: "version.old" }
      });
    } catch {}
  }
  return negotiated;
}

function principal(hub, device, name = device.person, programEnd) {
  if (!small(name)) throw closed();
  if (programEnd != null) {
    if (!small(programEnd)) throw closed();
    const dev = hub.tables.device.get(programEnd);
    if (!dev || dev.kind !== "program" || dev.state !== "open" || dev.person !== device.person ||
        dev.session !== name || !(dev.until > hub.now())) throw fail(401, "program token is not valid");
    return personCaller(hub, device.person, programEnd, name);
  }
  return personCaller(hub, device.person, device.id, name);
}

function welcome(hub, details, device, version, acceptedPin) {
  const { at, board, life, incarnation, server } = details;
  const { id: you, person } = device, who = principal(hub, device), now = hub.now();
  const watch = hub.modules.watch, next = watch?.getKeyRotationState(hub).next;
  if (acceptedPin && next?.fingerprint === acceptedPin)
    watch.acknowledgeKeyPin(hub, { device: you, fingerprint: acceptedPin });
  const needAck = next && hub.tables.key_ack.get(you)?.key_id !== next.keyId;
  const agents = hub.tables.session.all("WHERE [end]=? AND ended IS NULL AND state!='closed'", you).filter(row => {
    if (row.origin !== "program") return true;
    const p = hub.tables.program?.get(row.name);
    return p && p.dropped == null && !p.token && p.until > now;
  });
  const programs = agents.filter(row => row.origin === "program").map(row => row.name);
  const grants = hub.tables.granted.all("WHERE person=? AND (until IS NULL OR until>?) ORDER BY zone", person, now);
  const expires = Math.min(...grants.map(g => g.until ?? Infinity), device.until ?? Infinity);
  const windows = [who, ...agents.map(row => principal(hub, device, row.name))].map(caller => {
    const a = access(hub, caller);
    const offline = [...hub.verbs.values(), ...hub.reads.values()].filter(fn =>
      (fn.later || fn.command === "task.show" || fn.command === "read") && portable(fn) && canOffer(fn, a))
      .map(fn => fn.command ?? fn.name);
    return { who: caller.name, offline, window: digest([you, caller.name, a.all, [...a.reach], [...a.names]]),
      revision: digest(grants.map(g => [g.zone, g.level, g.until])), expires: Number.isFinite(expires) ? expires : null };
  });
  const scope = access(hub, who);
  hub.modules.member.used(hub, scope);
  const erased = hub.tables.wipe.all().filter(row => seesErasure(hub, scope, row)).map(row => row.ref);
  const boardTitle = hub.setting("boardTitle") || undefined;
  const hostBy = hub.tables.person.get(person)?.by ?? "user";
  return { you, device: you, person, server, erased, programs, turn: hub.tables.attached?.get(you)?.turn ?? 0, protocol: version, version: pkg.version, features: [], board, ...(boardTitle && { boardTitle }), by: hostBy, life, incarnation,
    state: "open", at: next ? [...at, ...at.map(({ url }) => ({ url, pin: next.fingerprint }))] : at,
    ...(needAck && { ackPin: next.fingerprint }),
    windows, seq: channel(hub, who).position(), salt: hub.tables.person.get(person)?.salt,
    limits: { calls: hub.setting("callRate"), body: bodyLimit, gigabytes: hub.setting("memberDisk") } };
}

const preparedLocal = value => Array.isArray(value)
  ? value.every(v => v && typeof v === "object" && !Array.isArray(v))
  : Boolean(value && typeof value === "object" && !Array.isArray(value));

function portable(fn, args) {
  return fn && !fn.offline && !fn.secret && !terminalOnly(fn) &&
    !fn.parts?.some(p => {
      if (!p.kinds.includes("local")) return false;
      if (bindsCheckout(fn, p)) return true;
      const key = p.option ?? p.word;
      if (isDestination(fn, p)) return Boolean(args && Object.hasOwn(args, key));
      return Boolean(args && Object.hasOwn(args, key) && !preparedLocal(args[key]) && !(p.kinds.includes("file") && typeof args[key] === "string"));
    }) &&
    !(fn.right === "own" && fn.place === "*");
}

async function object(hub, who, body, source, release, check) {
  const { files } = await import("../../core/requests.mjs");
  const store = files(hub, who, access(hub, who));
  const { action, key, ref, path = "", digest, range } = body;
  if (action === "upload" || action === "head") {
    if (!/^sha256:[a-f0-9]{64}$/.test(key)) throw missing();
    if (action === "head") return store.head(key);
    if (!source || !body.options) throw missing();
    const { length, bytes, offset } = body.options;
    return store.upload(key, source, { length, bytes, offset });
  }
  if (!fileRef(ref) || typeof path !== "string" || path.split("/").some(p => p === ".." || p === ".")) throw missing();
  const item = await store.file(ref, path);
  if (!item) throw missing();
  if (action === "file") return item;
  if (action !== "stream" || item.ref !== ref || item.digest !== digest || !range ||
      !Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) ||
      range.from < 0 || range.to > item.bytes || range.from >= range.to) throw missing();
  return (async function* () {
    for await (const part of store.stream(digest, range)) yield await release(() => part, check);
  })();
}

async function leaderWrite(hub, run) {
  const result = await deviceWrite(hub, run);
  return { result, at: hub.ledger ? [hub.ledger.group, ...hub.ledger.last(hub.ledger.group)] : undefined };
}

async function memberWrite(hub, op, args, run) {
  if (!hub.ledger) return deviceWrite(hub, run);
  const helm = hub.live.helm;
  const leader = helm && (helm.lead() ?? (helm.state?.vote && helm.state.vote !== hub.ledger.id ? helm.state.vote : undefined));
  if (!leader || leader === hub.ledger.id) return deviceWrite(hub, run);
  const reply = await hub.peer.request(leader, op, args, 15000);
  const at = reply?.at;
  if (!Array.isArray(at) || at.length !== 3) throw fail(503, "the leader cannot confirm this result");
  try {
    await hub.ledger.reached({ [at[0]]: at[1] }, { ms: 5000 });
    if (hub.ledger.sumAt(at[0], at[1]) !== at[2]) throw Error("sum");
  } catch { throw fail(503, "the leader cannot confirm this result"); }
  return reply.result;
}

export function joinWrites(hub) {
  hub.peer?.handle("member.join", async (args, from) => {
    if (!hub.peer.copies().includes(from)) throw closed();
    return leaderWrite(hub, () => hub.modules.member.joinDevice(hub, args));
  });
  hub.peer?.handle("member.withdraw", async (args, from) => {
    if (!hub.peer.copies().includes(from)) throw closed();
    return leaderWrite(hub, () => hub.modules.member.withdrawPending(hub, args.id, args.pin));
  });
}

export function acceptMember(hub, details) {
  const lines = hub.live.memberLines ??= new Map();
  let reset = 0, attempts = 0;
  return (socket, pin, admit) => {
    const device = () => hub.tables.device.first("WHERE pin=? AND kind='node'", pin);
    const shelves = new Map();
    let end, turn, attempted = false, opened = false;
    const current = () => !line.done && !socket.destroyed && (!end || lines.get(end) === line)
      && (turn == null || hub.tables.attached.get(end)?.turn === turn);
    const release = (action, valid) => releaseMember(hub, valid ? () => current() && valid() : current, action);
    function bind(row) {
      checkMemberAdmissionGate(hub);
      if (!row || row.state === "cut" || row.until != null && row.until <= hub.now()) throw closed();
      if (end && end !== row.id) throw closed();
      end = row.id;
      const previous = lines.get(end);
      lines.set(end, line);
      if (previous !== line) previous?.close();
      admit();
      opened = row.state === "open";
    }
    async function speak(kind, body, response, source) {
      checkMemberAdmissionGate(hub);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "supply a request");
      let row = device();
      if (!row) {
        if (attempted) throw closed();
        attempted = true;
        if (kind !== "join") throw closed();
        if (hub.now() >= reset) { attempts = 0; reset = hub.now() + 60000; }
        if (++attempts > 30) throw fail(429, "too many attempts; wait a minute");
        const version = protocol(body, hub, body.name || pin);
        if (!small(body.name) || !small(body.secret) || !small(body.version) || body.system != null && !small(body.system)) throw invalid();
        const joiner = { code: body.secret, device: body.name, pin, version: body.version, system: body.system };
        const result = await release(() => memberWrite(hub, "member.join", joiner, () => {
          if (!current()) throw closed();
          return hub.modules.member.joinDevice(hub, joiner);
        }));
        return release(() => {
          row = device();
          bind(row);
          return opened ? welcome(hub, details, row, version) : { waits: result.code.slice(0, 3) + " " + result.code.slice(3) };
        });
      }
      if (kind === "hello") {
        const version = protocol(body, hub, row?.id ?? pin);
        if (row.state === "cut") return release(() => {
          const person = hub.tables.person.get(row.person);
          const events = hub.store.all(
            "SELECT [by], at, data FROM event WHERE kind='member.cut' AND ref=? ORDER BY seq DESC LIMIT 10",
            "person/" + row.person
          );
          const match = events.map(e => ({ by: e.by, at: e.at, data: e.data ? JSON.parse(e.data) : null }))
            .find(e => !e.data?.end || e.data.end === row.id);
          const by = match?.by ?? null;
          const since = row.cut ?? (person?.state === "cut" ? person.cut : null) ?? match?.at ?? null;
          const why = match?.data?.why ?? (person?.state === "cut" ? person.why : null) ?? null;
          return { state: "cut", device: row.id, ...(by && { by }), ...(since != null && { since }), ...(why && { why }) };
        });
        return release(() => {
          row = device();
          bind(row);
          if (opened) return welcome(hub, details, row, version, body.acceptedPin);
          const inv = hub.tables.invite.first("WHERE device=? ORDER BY at DESC", row.id);
          return { state: "waits", by: inv?.by ?? "user", ...(row.at != null && { since: row.at }) };
        });
      }
      if (kind === "bye" && row.id === end && row.state === "waits")
        return release(() => memberWrite(hub, "member.withdraw", { id: end, pin }, () => hub.modules.member.withdrawPending(hub, end, pin)));
      if (!opened || !current() || row.id !== end || row.state !== "open") throw closed();
      if (kind === "bearer") {
        if (typeof body.pin !== "string" || !/^[a-f0-9]{64}$/.test(body.pin)) throw closed();
        return release(() => {
          const dev = hub.tables.device.first("WHERE pin=? AND kind='program' AND state='open'", body.pin);
          if (!dev || dev.person !== row.person || !(dev.until > hub.now())) throw fail(401, "program token is not valid");
          const session = hub.tables.session.get(dev.session);
          if (session?.origin !== "program" || session.end !== dev.id) throw closed();
          access(hub, personCaller(hub, dev.person, dev.id, session.name));
          return { name: session.name, session: session.name, person: dev.person, zone: session.zone, end: dev.id };
        });
      }
      const who = principal(hub, row, body.name ?? body.who, body.programEnd);
      if (body.as != null) {
        if (!["read", "stream"].includes(kind)) throw fail(403, "a preview is read-only");
        who.as = body.as;
      }
      let check = kind === "read" || kind === "object" || kind === "state" ? reading(hub, who) : ticket(hub, who);
      const guard = recheck => { check = () => { recheck(); return true; }; };
      if (kind === "stream") {
        charge(hub, who);
        const c = channel(hub, who, body.filters);
        let seen;
        if (body.shelf) {
          const cached = body.cached ?? [];
          if (who.as || body.filters || !Array.isArray(cached) || cached.length > 201 ||
              !cached.every(ref => small(ref) && /^(task|artifact)\/[^/]+$/.test(ref))) throw invalid();
          seen = new Set(cached);
          shelves.set(who.name, seen);
        }
        stream(c, response, {
          seen, since: body.since, once: body.once === true, rows: body.rows !== false, translations: body.translations === true,
          send: action => release(action, c.valid),
          packet: (data, event) => {
            if (event === "again") return { again: true };
            if (event === "beat" || body.shelf && (event === "translations" || event === "figures")) return { beat: true };
            if (!body.shelf && event === "translations") return { translations: data };
            if (!body.shelf && event === "figures") return { figures: data };
            if (!body.shelf || !data.rows) return data;
            const rows = Object.entries(data.rows).map(([ref, row]) => hub.modules.node.record(hub, ref, row)).filter(Boolean);
            return { seq: data.seq, rows };
          }
        });
        if (body.pageVisit && !body.shelf) pageVisit(hub, who, response, true);
        return response;
      }
      const data = await release(async () => {
        if (kind === "purpose") {
          charge(hub, who);
          return memberPurpose(hub, body, who);
        }
        if (kind === "object") {
          charge(hub, who);
          return object(hub, who, body, source, release, check);
        }
        if (kind === "read" && body.read === "table") {
          charge(hub, who);
          const scope = access(hub, who);
          return table(hub, { visible: fn => portable(fn) && canOffer(fn, scope) }).functions.map(fn => fn.name);
        }
        if (kind === "read" && body.read === "events") {
          charge(hub, who);
          const cursor = channel(hub, who, body.args ?? {});
          const limit = rowLimit(body.args?.limit ?? undefined, 400);
          return cursor.page(body.args?.page ?? body.args?.since ?? cursor.position(cursor.gap()), body.args?.through, undefined, limit);
        }
        if (kind === "read" && body.reload) {
          charge(hub, who);
          return { position: channel(hub, who).position() };
        }
        if (kind === "read" || kind === "do") {
          if (kind === "do" && !small(body.key)) throw fail(400, "supply a call key");
          const fn = kind === "read" ? hub.reads.get(body.read) : hub.verbs.get(body.verb);
          if (!portable(fn, body.args)) throw missing();
          const { onLine } = await import("../../core/requests.mjs");
          if (!check()) throw closed();
          let result;
          try {
            result = await onLine(hub, who, kind, fn, body, response, guard, () => check());
            if (body.pageVisit && body.snapshot && body.read === "boot") pageVisit(hub, who, response);
          }
          catch (error) {
            if (kind === "do" && body.replayed === true) {
              const reason = errorBody(error);
              if (reason.status >= 400 && reason.status < 500 && reason.status !== 429 && hub.modules.human?.raise) {
                try {
                  const scope = access(hub, who), rawZone = body.args?.zone;
                  const zone = typeof rawZone === "string" && rawZone !== "*" && allows(scope, "see", rawZone) ? rawZone : null;
                  const zh = hub.setting("userLanguage") === "zh";
                  hub.tx(() => hub.modules.human.raise(hub, {
                    type: "news", to: [row.person], zone, requiredRight: "see", source: "device/" + row.id,
                    cause: "outbox:" + row.id + ":" + body.key,
                    title: zh ? `离线排队的 ${body.verb} 已被拒绝` : `Queued offline ${body.verb} was refused`,
                    why: reason.say
                  }));
                } catch {}
              }
            }
            throw error;
          }
          if (body.shelf && !who.as && result?.record?.row) {
            const seen = shelves.get(who.name);
            if (seen && seen.size <= 4096) seen.add(result.record.ref);
          }
          return result;
        }
        if (kind === "state" && hub.modules.resource?.receiveState) {
          charge(hub, who);
          const state = hub.modules.node.state(hub, { end, person: row.person, trust: "member" }, body);
          if (!state.stale && !state.full) turn = body.turn;
          return state;
        }
        throw missing();
      }, check);
      return release(() => kind === "do" && !body.command ? { data, kept: true, after: channel(hub, who).receipt() } : data, check);
    }
    const unwatch = onRevoke(hub, () => {
      if (!end) return;
      const row = device();
      if (!row || row.state === "cut" || row.until != null && row.until <= hub.now()) line.close();
    });
    const line = new Link(socket, {
      hello: "member", limit: bodyLimit, uploads: true,
      async handle(kind, body, _claimed, response, source) {
        if (hub.live.moving) await hub.live.moving;
        const forward = hub.live.forward;
        if (forward) {
          const row = device();
          if (kind === "hello" && row?.state === "open" && (row.until == null || row.until > hub.now()))
            return { state: "moved", device: row.id, board: details.board, ...forward };
          throw Object.assign(Error("The member entrance moved."), { status: 421 });
        }
        if ((kind === "read" || kind === "do") && body?.verb !== "server.move") {
          const calls = hub.live.memberCalls ??= new Set();
          const call = Promise.withResolvers();
          calls.add(call.promise);
          response.once("close", () => {
            calls.delete(call.promise);
            call.resolve();
          });
        }
        try { return await speak(kind, body, response, source); }
        catch (error) {
          const answer = errorBody(error);
          if (answer.status === 500 && !isProblem(error) && !hub.closing) hub.fault("member line", error);
          throw Object.assign(Error(answer.say), answer);
        }
      },
      closed() {
        unwatch();
        if (end && lines.get(end) === line) {
          lines.delete(end);
          hub.modules.resource?.disconnected?.(hub, end);
        }
      }
    });
    line.ready.catch(error => line.close(error));
  };
}
