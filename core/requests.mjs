import zlib from "node:zlib";
import { once } from "node:events";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import pkg from "../package.json" with { type: "json" };
import { atomic, canOffer, charge, read, refusal } from "./access.mjs";
import { displayPage, errorBody, fail, format, isProblem, problemOf, rowLimit, statusCode } from "./answer.mjs";
import { digest, targetOf } from "./call.mjs";
import { batch, repeatInfo, terminalOnly, waitForRead } from "./calls.mjs";
import { clock } from "./text.mjs";
import { record } from "./guard.mjs";
import { stateDirOf } from "./move.mjs";
import { PROTOCOL } from "./release.mjs";
import { isAccessReviewPending } from "./restore.mjs";
import { copiedMessage, copyStatus } from "./picture.mjs";
import { revision } from "./revision.mjs";
import { access, isLocalOwner, local, reading, through } from "./rights.mjs";
import { channel, SOON, stream } from "./stream.mjs";
import { pageVisit } from "./browser.mjs";
import { language } from "./guard-words.mjs";
import { canPreview, canTransact, table } from "./table.mjs";
import { missing, releaseMember, transfer } from "./transfer.mjs";
import { argumentsOf, partsOf } from "./usage.mjs";
import { withWords } from "./words.mjs";
import { deprecation, negotiate, spellings, versionHeader } from "./wire.mjs";

const protocol = PROTOCOL.major + "." + PROTOCOL.max;
const maxJSON = 1024 * 1024;
const object = value => value && typeof value === "object" && !Array.isArray(value);
const fields = (obj, allowed) => object(obj) && Object.keys(obj).every(k => allowed.includes(k));
const device = (hub, who) => who.end ?? hub.ledger?.name ?? "here";
const routeName = /^\/(do|api)\/([a-z][\w.-]*)$/;

const LEAST = 4096, FAST = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } };
const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);

async function json(res, status, value, send = write => write()) {
  const etag = status === 200 && value?.etag && res.req.url.split("?")[0] === "/api/figures" ? value.etag : null;
  if (etag && res.req.headers["if-none-match"] === etag)
    return send(() => res.writeHead(304, { ETag: etag }).end());
  const bytes = Buffer.from(JSON.stringify(value));
  const takes = bytes.length < LEAST ? "" : res.req.headers["accept-encoding"] ?? "";
  const [encoding, body] = /\bbr\b/.test(takes) ? ["br", await brotli(bytes, FAST)] :
    /\bgzip\b/.test(takes) ? ["gzip", await gzip(bytes, { level: 1 })] : [null, bytes];
  return send(() => {
    if (etag) res.setHeader("ETag", etag);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": body.length,
      ...(encoding && { "Content-Encoding": encoding, Vary: "Accept-Encoding" }) });
    res.end(body);
  });
}

async function bytesOf(req, maximum = maxJSON) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximum) { req.resume(); fail("large", "the request exceeds {bytes} bytes", { bytes: maximum }); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function input(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) {
    throw Object.assign(Error("send JSON"), { status: 415 });
  }
  const bytes = await bytesOf(req);
  let body;
  try { body = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)); }
  catch { fail("usage", "send one UTF-8 JSON object"); }
  if (!object(body)) fail("usage", "send one JSON object");
  return body;
}

function params(query, fn) {
  const options = Object.create(null);
  for (const [key, value] of query) {
    const argument = fn?.args.find(a => a.name === key);
    const item = argument?.kind === "flag" && !value ? "1" : value;
    options[key] = Object.hasOwn(options, key) ? [options[key], item].flat() : item;
  }
  return options;
}

function queryArguments(fn, options, now = Date.now()) {
  const words = [];
  let skipped = false;
  for (const { word, rest } of partsOf(fn)) {
    if (!word) continue;
    if (!Object.hasOwn(options, word)) { skipped = true; continue; }
    if (skipped || !rest && Array.isArray(options[word])) fail("usage", "invalid positional query argument " + word);
    words.push(...[options[word]].flat());
    delete options[word];
  }
  return argumentsOf(fn, { words, options }, now);
}

function envelope(body, many) {
  const allowed = many ? ["calls", "together"] : ["args", "on", "trace", "as", "cwd", "secret"];
  if (!fields(body, ["key", "form", "dry", ...allowed])) fail("usage", "unknown call field");
  if (body.key !== undefined && (typeof body.key !== "string" || !body.key.length || body.key.length > 200)) fail("usage", "invalid call key");
  if (body.dry !== undefined && typeof body.dry !== "boolean") fail("usage", "dry is a flag");
  const form = body.form ?? {};
  if (!fields(form, ["as", "room", "zone", "wide", "lang", "tty", "alias", "old", "page", "rejected", "doNotTrack"]) ||
      form.doNotTrack !== undefined && form.doNotTrack !== true ||
      form.as && !["json", "words"].includes(form.as) ||
      form.rejected !== undefined && (many || !["usage", "unknown", "content"].includes(form.rejected)) ||
      form.page !== undefined && (form.as !== "words" || typeof form.page !== "string" || !displayPage.test(form.page)) ||
      form.room !== undefined && (!Number.isSafeInteger(form.room) || form.room < 100 || form.room > 20000)) fail("usage", "invalid answer form");
  if (body.as !== undefined && (typeof body.as !== "string" || !body.as)) fail("usage", "supply a person for --as");
}

export function files(hub, who, scope) {
  const owner = scope.all;
  const view = through(hub, who);
  const staging = { device: device(hub, who), who: who.name, person: who.person, boundary: hub.modules.zone.boundaryOf(hub, who.zone) ?? "" };
  return {
    file: (ref, path) => ref.startsWith("T") ? hub.modules.repo?.copyFile(view, who, ref, path) : hub.modules.context?.file(view, who, ref, path),
    stream: (key, range) => view.objects.stream(key, range),
    head: key => hub.modules.context.head(hub, staging, key.slice(7)),
    upload(key, source, options) {
      if (!owner && ![...scope.reach.values()].some(level => level >= 2)) fail("right", "no permission to upload");
      return hub.modules.context.upload(hub, staging, key.slice(7), source, options);
    }
  };
}

function callBatch(hub, who, visible, body) {
  const service = {
    device: device(hub, who), caller: who.name, functions: visible.functions,
    commit: (scope, run) => hub.dispatch(() => hub.commit(run, scope)),
    quarantine: (answer, details) => {
      const item = record(hub, answer, details);
      return item?.id != null ? "G" + item.id : undefined;
    },
    home(fn, args) {
      if (!hub.ledger || fn.kind === "read") return "here";
      return targetOf(hub, hub.verbs.get(fn.name), args, who) === hub.ledger.name ? "here" : undefined;
    },
    run(fn, given, together) {
      const descriptor = fn.kind === "read" ? hub.reads.get(fn.read) : hub.verbs.get(fn.name);
      const args = argumentsOf(descriptor, { args: given.args }, hub.now(), { resolveRelative: false });
      if (fn.kind === "read") return read(hub, fn.read, args, who);
      if (together) return atomic(hub, fn.name, { args }, who);
      return hub.do(fn.name, { args, key: given.key }, who);
    }
  };
  return batch(service, body);
}

function windowId(hub, who, scope) {
  const windows = hub.live.surfaceWindows ??= new Map();
  const eff = scope ?? access(hub, who);
  const session = who.session ? hub.tables.session?.get(who.session) : null;
  const device = who.end ? hub.tables.device?.get(who.end) : null;
  const id = digest([
    who.person, who.name, who.end, who.trust, who.as, who.page, who.proof,
    eff.all, eff.human, eff.global, [...eff.reach].sort(), [...eff.names].sort(),
    session?.shift, session?.ended, device?.state, device?.until,
    hub.live.erasure, hub.peer?.own?.generation
  ]);
  if (!windows.has(id)) {
    if (windows.size >= 4096) windows.delete(windows.keys().next().value);
    windows.set(id, randomUUID());
  }
  return windows.get(id);
}

function current(hub, who, fn, args, on) {
  if (!fn.fresh) return;
  const type = fn.name.split(".")[0], id = args.id ?? args.name ?? args.n ?? args[type];
  if (!fields(on, ["ref", "changed"]) || id == null || on.ref !== type + "/" + id || !Number.isSafeInteger(on.changed)) {
    fail("usage", "the displayed target and revision are required");
  }
  const row = through(hub, who).row(on.ref, who);
  if (!row) fail("missing", "there is no such item");
  if (row.changed !== on.changed) fail("clash", "that item changed; look again", { case: "changed" });
}

function readCommand(fn, args) {
  const words = ["swarm", ...fn.command.split(".")];
  const quote = value => {
    const s = typeof value === "object" ? JSON.stringify(value) : String(value);
    return /^[\w./:@-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\"'\"'") + "'";
  };
  for (const p of partsOf(fn)) {
    const key = p.word ?? p.option, value = args[key];
    if (value === undefined || key === "page") continue;
    if (p.many === "?") words.push("--" + (value ? "" : "no-") + key);
    else for (const item of [value].flat()) {
      if (p.option) words.push("--" + key);
      words.push(quote(p.kinds?.includes("local") && item && typeof item === "object" && typeof item.name === "string" ? item.name : item));
    }
  }
  return words.join(" ");
}

function resultOf(hub, who, fn, args, body, result, notes, res, valid) {
  if (result === undefined) fail("missing", "there is no such item");
  const form = body.form ?? {}, words = form.as === "words";
  const descriptor = (fn.kind === "read" ? hub.reads.get(fn.read) : hub.verbs.get(fn.name));
  const c = channel(hub, who);
  const seq = c.position();
  let value = typeof result === "string" ? { say: result, seq } : result;
  if (object(result)) {
    value = { ...result, seq };
    if (!c.owner) {
      delete value.seen;
      delete value.after;
      if (fn.kind === "verb" && !body.dry) value.after = c.receipt();
    }
  }
  const lang = language(hub, form.lang), zh = lang === "zh";
  if (body.dry) {
    if (who.unscreened) notes.push(zh ? "提交时将执行安全筛查" : "guard screening runs on submission");
    if (object(value)) {
      if (typeof value.say === "string" && !value.say.startsWith("would: ")) value.say = "would: " + value.say;
      if (who.unscreened) value.screening = "deferred";
    }
  }
  const now = hub.now();
  const repeated = words && !who.as && fn.kind === "read" && !body.dry
    ? repeatInfo(hub.live.sameReads ??= new Map(), windowId(hub, who), fn.name, args, result, now)
    : null;
  if (repeated) {
    const since = clock(repeated.since, now), waitCmd = waitForRead(fn.name, args, result);
    notes.push(zh
      ? `自 ${since} 起无变化；改用 ${waitCmd} 等待新情况`
      : `unchanged since ${since}; ${waitCmd} tells you when something needs you`);
  }
  const mailKey = windowId(hub, who);
  const remembered = hub.live.remarkedMail ??= new Map();
  const mail = !who.as && (hub.modules.message?.unreadInfo?.(hub, who.name) ?? (() => {
    const count = hub.modules.message?.unread?.(hub, who.name) ?? 0;
    return { count, latest: count };
  })());
  if (words && mail && mail.count > 0 && !descriptor.marks) {
    const seen = remembered.get(mailKey) ?? 0;
    if (mail.latest > seen) {
      notes.push(zh
        ? `${mail.count} 条新消息等待查看：swarm inbox`
        : `${mail.count} ${mail.count === 1 ? "message waits" : "messages wait"}: swarm inbox`);
      remembered.delete(mailKey);
      remembered.set(mailKey, mail.latest);
      if (remembered.size > 2048) remembered.delete(remembered.keys().next().value);
    }
  }
  const shown = fn.name === "run" && words
    ? { id: "R" + result.id, say: (!res.headersSent && result.output ? result.output.trimEnd() + "\n" : "") + "R" + result.id + " " + result.summary }
    : result;
  const kind = descriptor.looks || fn.name.endsWith(".list") ? "read" : fn.kind;
  const more = typeof descriptor.more === "function" ? descriptor.more(result, args) : undefined;
  const { text, emitted } = format({ ...descriptor, name: fn.name, kind }, shown, {
    json: !words, lang, dry: body.dry, as: who.as, limit: args.limit, room: form.room, tty: form.tty, remarks: notes,
    cursorAfter: descriptor.cursorAfter, ...(more && { more }),
    ...(words && fn.kind === "read" && {
      scope: digest([windowId(hub, who), fn.name, args]), command: readCommand(descriptor, args),
      page: form.page, backend: args.page
    })
  });
  if (descriptor.marks && emitted.length && !body.dry) {
    let marked = false;
    const mark = () => {
      if (marked || !valid()) return;
      marked = true;
      try {
        hub.tx(() => descriptor.marks(hub, emitted, who));
        const highest = emitted.flat().reduce((max, row) => Math.max(max, Number(row?.id) || 0), 0);
        if (highest > (remembered.get(mailKey) ?? 0)) {
          remembered.delete(mailKey);
          remembered.set(mailKey, highest);
          if (remembered.size > 2048) remembered.delete(remembered.keys().next().value);
        }
      } catch (cause) { hub.fault("marking delivered rows", cause); }
    };
    res.once("finish", mark);
    // Node ServerHttp2Stream closes cleanly on stream.end() without always emitting "finish".
    if (typeof res.rstCode === "number") res.once("close", () => {
      if (res.writableEnded && res.rstCode === 0 && !res.aborted) mark();
    });
  }
  return words ? { text: body.dry && !text.startsWith("would: ") ? "would: " + text : text, seq, ...(result?.code !== undefined && { code: result.code }),
    ...(result?.exit !== undefined && { exit: result.exit }) } : value;
}

export function delivery(hub, who, res, valid = reading(hub, who)) {
  const check = () => !res.destroyed && !hub.closing && valid();
  return action => {
    if (who.external || who.trust === "outside") return releaseMember(hub, check, action);
    if (!check()) throw Object.assign(Error("access changed"), { status: 403 });
    return action();
  };
}

async function execute(hub, who, fn, given, form) {
  const actor = form?.lang ? { ...who, lang: form.lang } : who;
  try {
    if (fn.kind === "read") return await withWords(form, () => read(hub, fn.read, given.args,
      form?.doNotTrack ? { ...actor, doNotTrack: true } : actor));
    if (given.dry && canTransact(hub.verbs.get(fn.name)))
      return await hub.dispatch(() => hub.commit(() => atomic(hub, fn.name, given, actor), { dry: true }));
    return await withWords(form, () => hub.do(fn.name, given, fn.secret ? local : { ...actor, json: form?.as !== "words" }));
  } finally {
    if (actor !== who && actor.unscreened) who.unscreened = true;
  }
}

export async function onLine(hub, who, kind, descriptor, body, res, beforeDelivery, valid) {
  const fn = kind === "read" ? { ...descriptor, kind: "read", read: body.read, name: descriptor.command ?? body.read }
    : { ...descriptor, kind: "verb", name: body.verb };
  const args = body.args ?? {};
  if (kind === "read" && body.read === "boot" && body.snapshot) return snapshot(hub, who, args);
  if (body.dry && !canPreview(fn)) fail("usage", "this call cannot run dry");
  current(hub, who, fn, args, body.on);
  const given = { key: body.key, args, dry: body.dry, stdin: body.stdin, base: body.base, on: body.on, beforeDelivery };
  let result = await execute(hub, who, fn, given, body.form);
  if (!valid()) fail("right", "access changed");
  if (kind === "do" && result === undefined) result = { say: "done" };
  const record = kind === "read" && body.shelf && result?.id != null
    ? hub.modules.node.record(hub, body.read + "/" + result.id, result) : undefined;
  if (body.command) result = resultOf(hub, who, fn, args, body, result, [], res, valid);
  else if (kind === "read" && object(result)) {
    result = { ...result, seq: channel(hub, who).position() };
    delete result.seen;
    delete result.after;
  }
  return record ? { value: result, record } : result;
}

const STREAM_BRAKE_LIMIT = 3, STREAM_BRAKE_WINDOW = 60_000;

function streamBrake(hub, key) {
  const map = hub.live.memberStreamBrake ??= new Map();
  const now = hub.now();
  for (const [k, v] of map) if (now - v.at > STREAM_BRAKE_WINDOW) map.delete(k);
  if (map.size > 256) map.delete(map.keys().next().value);
  return { map, entry: map.get(key), now };
}

async function memberStream(hub, client, who, req, res, filters, send, signal, hello) {
  const since = req.headers["last-event-id"] ?? filters.since ?? filters.after;
  const programEnd = who.memberProgram ? who.end : undefined;
  const brakeKey = JSON.stringify([who.person ?? "", who.session ?? "", who.as ?? "", since ?? "", client.epoch ?? 0]);
  const { map, entry, now } = streamBrake(hub, brakeKey);
  if (entry && entry.count >= STREAM_BRAKE_LIMIT && now - entry.at <= STREAM_BRAKE_WINDOW) {
    if (!entry.told) {
      entry.told = true;
      hub.log("member stream paused after repeated resets for " + (who.session ?? who.person ?? "member"));
    }
    fail("away", "the member stream reset repeatedly; wait for a change before retrying");
  }
  const once = filters.once === "1";
  const source = client.follow({ name: who.session, filters, since, pageVisit: Boolean(who.csrf), rows: filters.rows !== "0", translations: filters.translations === "1", ...(once && { once: true }), ...(who.as && { as: who.as }), ...(programEnd && { programEnd }) }, signal);
  let first = true, delivered = false, sentAgain = false;
  try { for await (const data of source) {
    if (res.writableEnded || res.destroyed) break;
    const kind = data.again ? "again" : data.beat ? "beat" : data.erase ? "erase" : data.translations ? "translations" : data.figures ? "figures" : first ? "hello" : null;
    const payload = kind === "hello" ? { ...hello, ...data }
      : kind === "translations" ? data.translations
      : kind === "figures" ? data.figures
      : data;
    first = false;
    if (!kind) {
      delivered = true;
      map.delete(brakeKey);
    }
    const prefix = kind ? "event: " + kind + "\n" : /^[\w-]+$/.test(data.seq) ? "id: " + data.seq + "\n" : "";
    await send(() => {
      if (res.writableEnded || res.destroyed) return;
      if (!res.headersSent) res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
      if (res.writableLength > maxJSON) return res.destroy();
      res.write(prefix + "data: " + JSON.stringify(payload) + "\n\n");
    });
    if (data.again) {
      sentAgain = true;
      if (!delivered) {
        const prev = map.get(brakeKey);
        const count = (prev && hub.now() - prev.at <= STREAM_BRAKE_WINDOW ? prev.count : 0) + 1;
        map.set(brakeKey, { count, at: hub.now(), told: prev?.told ?? false });
      }
      break;
    }
  } } catch (error) {
    if (!res.headersSent || res.destroyed || res.writableEnded) throw error;
    if (!sentAgain) {
      sentAgain = true;
      res.write(SOON); // the line between the two machines has ended, or this hub goes: the page asks again, and hears then how things stand
    }
  }
  if (!once && res.headersSent && !res.destroyed && !res.writableEnded && !sentAgain && !signal?.aborted) {
    res.write(SOON);
  }
  if (!res.writableEnded && !res.destroyed) res.end();
}

export function snapshot(hub, who, args) {
  if (hub.live.memberClient) {
    const programEnd = who.memberProgram ? who.end : undefined;
    return hub.live.memberClient.request("read", { read: "boot", args, name: who.session, snapshot: true, pageVisit: Boolean(who.csrf), ...(who.as && { as: who.as }), ...(programEnd && { programEnd }) })
      .then(data => {
        const line = hub.live.memberClient.lineStatus();
        return { ...data, ...(line && { line }), ...(who.as ? {} : { answerToken: who.csrf }) };
      });
  }
  const c = channel(hub, who), { after, ...query } = args;
  const first = read(hub, "boot", query, who);
  if (!first) fail("missing", "the page is unavailable");
  const data = { ...first, seq: c.position(), ...(who.as ? {} : { answerToken: who.csrf }), applied: c.applied(after) };
  if (!c.owner) { delete data.seen; delete data.after; }
  return hub.modules.translate?.present(hub, "boot", data) ?? data;
}

export function routes(hub, security) {
  return async function route(req, res, caller) {
    for (const [name, value] of Object.entries(security)) res.setHeader(name, value);
    res.setHeader("Cache-Control", "no-store");
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    let send, observation, who, commandRoute, requestLang;
    try {
      const url = new URL(req.url, "http://swarm"), path = url.pathname;
      const get = req.method === "GET" || req.method === "HEAD";
      if (path === "/healthz") return get ? json(res, 200, {
        ok: true, version: pkg.version, protocol, ...(hub.live.instance && { instance: hub.live.instance })
      }) : res.writeHead(405).end();
      if (path === "/api/server" && get && caller === local) return json(res, 200, {
        ok: true, pid: process.pid, seq: hub.seq, uptime: process.uptime(), rss: process.memoryUsage.rss(),
        readers: hub.live.browser?.readers ?? 0, ...hub.modules.board.health(hub),
        ...(hub.live.root && { root: hub.live.root }),
        ...(hub.live.port != null && { port: hub.live.port }),
        ...(hub.live.instance && { instance: hub.live.instance }),
        ...(hub.live.memberClient && { line: hub.live.memberClient.lineStatus() }),
        ...(!hub.live.memberClient && hub.store.value("SELECT value FROM setting WHERE name='node.left'") === "true" &&
          !hub.store.value("SELECT 1 FROM zone LIMIT 1") && { nodeLeft: true }),
        ...hub.modules.watch?.operationStatus(hub), ...copyStatus(hub.live.copied)
      });
      const routeKey = req.method + " " + path;
      const declared = Object.values(hub.modules).find(m => Object.hasOwn(m.routes ?? {}, routeKey))?.routes[routeKey];
      if (declared?.raw) {
        const enabled = () => declared.gate ? hub.settings.has(declared.gate) && hub.setting(declared.gate) : !!declared.proof;
        if (!enabled()) return missing(res);
        const bytes = await bytesOf(req, declared.maximum);
        if (declared.proof && !await declared.proof(req.headers, bytes) || !enabled()) return missing(res);
        const result = await declared.run(hub, req.headers, bytes, req.visitor ?? req.socket.remoteAddress);
        if (result.status === 404) return missing(res);
        if (result.status === 204) return res.writeHead(204).end();
        return json(res, result.status, result.body);
      }
      if (!caller) fail("auth", "sign in");
      const asValues = url.searchParams.getAll("as");
      const asHeader = typeof req.headers["x-swarm-as"] === "string" ? req.headers["x-swarm-as"] : undefined;
      if (asValues.length > 1 || asValues.length === 1 && !asValues[0] || asHeader !== undefined && (!asHeader || asValues.length && asValues[0] !== asHeader))
        fail("usage", "supply a person for --as");
      const asParam = asValues[0] ?? asHeader;
      if (asParam !== undefined) url.searchParams.delete("as");
      if (asParam !== undefined && !get) fail("right", "a preview is read-only");
      const remote = hub.live.memberClient;
      let scope = access(hub, caller);
      const viewer = scope.caller;
      if (isAccessReviewPending(stateDirOf(hub)) && !(!caller.external && isLocalOwner(viewer))) {
        throw problemOf("away", "access review pending after restore; complete swarm server access-review --approve", {}, { case: "review-pending", wait: 5000 });
      }
      const previewCaller = asParam !== undefined ? { ...viewer, as: asParam } : viewer;
      if (!remote && asParam !== undefined) scope = access(hub, previewCaller);
      who = previewCaller;
      let valid = reading(hub, !remote ? previewCaller : viewer, scope);
      send = delivery(hub, !remote ? previewCaller : viewer, res, () => valid());
      const sidecar = /^\/mcp\/([a-zA-Z0-9_-]+)$/.exec(path)?.[1];
      if (sidecar && req.method === "POST") {
        if (!who.session || who.name !== who.session || who.trust === "outside") return missing(res);
        const { shift } = hub.tables.session.get(who.session);
        if (req.headers["swarm-shift"] !== encodeURIComponent(who.session + "/" + shift)) return missing(res);
        const handle = hub.live.serverHost?.get(who.session, shift, sidecar);
        if (!handle) return missing(res);
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.flushHeaders();
        const bridge = handle.bridge(req, res);
        res.once("close", bridge.close);
        await bridge.done;
        return res.end();
      }
      if (declared) {
        if (!scope.all || declared.right !== "own") return missing(res);
        const result = await declared.run(hub, get ? params(url.searchParams) : await input(req), who);
        return await json(res, result.status ?? 200, result.body ?? result, send);
      }
      const minor = req.headers["swarm-version"] ? negotiate(req.headers["swarm-version"]) : PROTOCOL.max;
      const node = hub.live.node;
      const programEnd = who.memberProgram ? who.end : undefined;
      const commands = remote?.online ? await remote.commands(who.session, path === "/api/table", asParam, programEnd) : node?.offers(who.session);
      const visible = table(hub, { schema: url.searchParams.get("schema") === "1", protocol,
        window: path === "/api/table" && get ? through(hub, who) : undefined,
        visible: fn => remote?.remote(fn) ? commands?.has(fn.name) : (!fn.secret || caller === local) && canOffer(fn, scope) });
      res.setHeader("Swarm-Version", versionHeader(visible.digest, minor));
      if (path === "/api/table" && get) {
        const etag = '"' + visible.digest + '"';
        const release = action => send(() => {
          res.setHeader("ETag", etag);
          res.setHeader("Swarm-Window", windowId(hub, who, scope));
          if (who.session && who.trust !== "outside") {
            const session = hub.tables.session.get(who.session);
            if (session?.cwd) res.setHeader("Swarm-Workspace", Buffer.from(session.cwd).toString("base64url"));
            if (/^(?:T[1-9]\d*|[a-z][a-z0-9._-]*-[1-9]\d*)$/.test(session?.task)) res.setHeader("Swarm-Task", session.task);
          }
          res.setHeader("Cache-Control", "private, no-cache");
          return action();
        });
        if (req.headers["if-none-match"] === etag) return await release(() => res.writeHead(304).end());
        return await json(res, 200, visible, release);
      }
      const restingNode = !remote && hub.rest && hub.tables.node_line?.get(1)?.state && hub.tables.node_line.get(1).state !== "refused";
      if (path.startsWith("/file/") || path.startsWith("/object/")) {
        if (hub.live.copied) fail("state", copiedMessage(hub.live.copied));
        if (restingNode) fail("away", "the member line is offline");
        return await transfer(req, res, remote ? remote.files(who.session, abort.signal, programEnd) : files(hub, who, scope), send);
      }
      if (path === "/api/stream" && req.method === "GET") {
        if (hub.live.copied) fail("state", copiedMessage(hub.live.copied));
        if (restingNode) fail("away", "the member line is offline");
        const filters = params(url.searchParams);
        const hello = { machine: hub.ledger?.name ?? "here", version: who.pageVersion ?? pkg.version, protocol, table: visible.digest };
        if (remote) return await memberStream(hub, remote, who, req, res, filters, send, abort.signal, hello);
        const source = channel(hub, who, filters);
        const since = req.headers["last-event-id"] ?? filters.since ?? filters.after ?? (filters.from == null ? undefined : source.before(filters.from) ?? "");
        stream(source, res, { since, send: delivery(hub, who, res, source.valid),
          rows: filters.rows !== "0", translations: filters.translations === "1", once: filters.once === "1", hello });
        if (who.csrf) pageVisit(hub, who, res, true);
        return;
      }
      if (path === "/api/events" && get) {
        commandRoute = true;
        if (hub.live.copied) fail("state", copiedMessage(hub.live.copied));
        if (restingNode) fail("away", "the member line is offline");
        const args = params(url.searchParams);
        const limit = rowLimit(args.limit, 400);
        const result = remote ? await remote.request("read", { read: "events", args: { ...args, limit }, name: who.session, ...(asParam && { as: asParam }), ...(programEnd && { programEnd }) })
          : (() => {
            const c = channel(hub, who, args);
            return c.page(args.page ?? args.since ?? c.position(c.gap()), args.through, undefined, limit);
          })();
        return await json(res, 200, result, send);
      }
      if (path === "/do" && req.method === "POST") {
        commandRoute = true;
        const body = await input(req);
        envelope(body, true);
        if (hub.live.copied) fail("state", copiedMessage(hub.live.copied));
        if (restingNode) fail("away", "the member line is offline");
        if (remote) fail("place", "send member calls one at a time");
        const result = await callBatch(hub, who, visible, body);
        return await json(res, 200, result, send);
      }
      if (path === "/api/boot" && get) {
        if (restingNode && !hub.live.copied) fail("away", "the member line is offline");
        if (!remote && who.csrf && req.method === "GET" && !hub.live.copied) {
          hub.modules.telemetry?.ensurePageNotice?.(hub, who);
        }
        const data = await snapshot(hub, who, params(url.searchParams));
        if (!remote && who.csrf && req.method === "GET") pageVisit(hub, who, res);
        return await json(res, 200, data, send);
      }
      const match = routeName.exec(path);
      if (!match) return missing(res);
      const [, entrance, name] = match;
      const post = entrance === "do";
      if (!(post ? req.method === "POST" : get)) return res.writeHead(405).end();
      const short = hub.reads.get(name);
      const nodeOnly = fn => !fn.offline && fn.name !== "open" && !/^(?:harness|key|secret)\./.test(fn.command ?? fn.name) && fn.command !== "resource.list" && !["harness", "host", "run", "env", "machine", "allowance", "log", "watch"].includes(fn.module) && fn.name !== "me";
      const canShort = short && (remote?.remote(short) && (who.memberProgram || who.memberLease)
        ? Boolean(commands && (!short.command || commands.has(short.command))) : canOffer(short, scope, name));
      if (!post && short && (!short.command || short.query) && canShort) {
        commandRoute = true;
        if (restingNode && !hub.live.copied && nodeOnly(short)) fail("away", "the member line is offline");
        const args = short.command && !short.query ? queryArguments(short, params(url.searchParams), hub.now()) : params(url.searchParams);
        const request = { read: name, verb: short.command, name: who.session, args, ...(asParam && { as: asParam }), ...(programEnd && { programEnd }) };
        const data = !remote?.remote(short) ? await read(hub, name, args, who)
          : node && !who.memberProgram ? await node.command(remote, "read", request) : await remote.request("read", request);
        if (data === undefined) return missing(res);
        await json(res, 200, hub.modules.translate?.present(hub, name, data) ?? data, send);
        if (short.command && !short.secret && !short.issues && !who.as && hub.modules.surface) {
          hub.modules.surface.observe(hub, who, { name: short.command, key: randomUUID(), opened: short.command === "guide" ? args.name : undefined });
        }
        return;
      }
      const functions = post ? visible.functions : visible.functions.filter(f => f.kind === "read");
      const fn = functions.find(f => f.name === name || !post && f.read === name) ??
        functions.find(f => !f.final && f.aka.includes(name));
      if (!post && (!fn || fn.offline)) {
        if (remote && !remote.online) {
          const hiddenRead = short ?? [...hub.reads.values()].find(read => read.command === name);
          if (hiddenRead && remote.remote(hiddenRead)) throw remote.unavailable();
        }
        return missing(res);
      }
      commandRoute = true;
      const body = post ? await input(req) : {};
      if (typeof body?.form?.lang === "string") requestLang = body.form.lang;
      envelope(body, false);
      const hidden = !fn && (hub.verbs.get(name) ?? [...hub.reads.values()].find(read => read.command === name));
      if (hidden && remote?.remote(hidden) && (!remote.online || !commands)) throw remote.unavailable();
      if (hidden && refusal(hidden, scope, name) === "person") fail("person", "only a person does this");
      if (body.form?.rejected) {
        if (!Array.isArray(body.args) || body.args.length) fail("usage", "a refused call has no arguments");
        charge(hub, who);
        if (!hidden && !body.as && !body.dry && !fn?.secret && !fn?.issues) {
          hub.modules.surface?.observe(hub, who, { key: body.key, name, code: body.form.rejected });
        }
        return await json(res, 200, {}, send);
      }
      if (body.as !== undefined) {
        if (fn?.kind !== "read") fail("right", "a preview is read-only");
        if (!remote) {
          who = { ...who, as: body.as };
          valid = reading(hub, who);
          send = delivery(hub, who, res, valid);
        }
      } else if (!hidden && hub.modules.surface) observation = { name: fn?.name ?? name, key: body.key ?? randomUUID(), dry: body.dry };
      if (!fn || fn.offline) fail("unknown", "unknown command: swarm help");
      const descriptor = fn.kind === "read" ? hub.reads.get(fn.read) : hub.verbs.get(fn.name);
      if (body.form?.page && fn.kind !== "read") fail("usage", "only reads have text pages");
      if (fn.kind === "verb" && !body.key) fail("usage", "supply a key for this call");
      if (body.dry && !canPreview(fn)) fail("usage", "this call cannot run dry");
      const notes = [], options = params(url.searchParams, fn), formLang = body.form?.lang;
      for (const word of spellings(fn, name, body.form, post ? body.args ?? {} : options)) {
        const old = deprecation(fn, word, visible.version, hub.now(), formLang);
        for (const [key, value] of Object.entries(old?.headers ?? {})) res.setHeader(key, value);
        notes.push(old?.say ?? (formLang === "zh"
          ? `${word.replace(".", " ")} 的正式命令为 ${fn.name.replace(".", " ")}`
          : word.replace(".", " ") + " is called " + fn.name.replace(".", " ")));
      }
      if (!post && fn.read === "boot") delete options.after;
      const args = post ? argumentsOf(descriptor, { args: body.args ?? {} }, hub.now(), { resolveRelative: false }) : queryArguments(descriptor, options, hub.now());
      if (restingNode && !hub.live.copied && nodeOnly(descriptor)) fail("away", "the member line is offline");
      if (remote?.remote(descriptor, args)) {
        if (body.secret != null || body.cwd != null && fn.name !== "run") fail("place", "this command belongs on the local machine");
        const kind = fn.kind === "read" ? "read" : "do";
        const request = { name: who.session, read: fn.read, verb: fn.name, args,
          key: body.key, command: post, form: body.form, dry: body.dry, on: body.on, as: body.as ?? asParam, ...(programEnd && { programEnd }) };
        let value = node && !who.memberProgram ? await node.command(remote, kind, request) : await remote.request(kind, request);
        if (post && !body.dry && statusCode(value) < 400) {
          if (fn.name === "program.add" && !args.token) {
            const door = await remote.openProgramDoor(args.name);
            if (door && value && typeof value === "object") {
              if (typeof value.text === "string") value = { ...value, text: value.text ? value.text + "\ndoor: " + door : "door: " + door };
              else if (!value.door && !value.token) value = { ...value, door };
            }
          } else if (fn.name === "program.drop" || fn.name === "program.set" && args.token) {
            await remote.closeProgramDoor(args.name);
          }
        }
        return await json(res, statusCode(value), value, send);
      }
      if (remote && (body.as ?? asParam) != null) fail("right", "a preview applies only to the server");
      current(hub, who, fn, args, body.on);
      const given = { key: body.key, args, dry: body.dry, on: body.on, trace: body.trace, signal: abort.signal,
        beforeDelivery(recheck) {
          const erased = hub.live.erasure;
          valid = () => { recheck(); return erased === hub.live.erasure; };
        }
      };
      if (fn.name === "leave" && who.session && !body.dry) {
        // No channel, sequence, unread count or other data may follow a session's own revocation.
        who.acknowledgeLeave = (released = []) => {
          if (res.destroyed) return;
          const note = released.length ? `left (released unfinished tasks back to the queue: ${released.join(", ")})` : "left";
          json(res, 200, body.form?.as === "words" ? { text: note } : { name: who.name, ...(released.length && { released }) });
        };
      }
      if (fn.secret) {
        if (caller !== local) fail("person", "use the local terminal");
        if (typeof body.secret !== "string" || !body.secret || /[\r\n\0]/.test(body.secret) || body.key.startsWith("once:")) {
          fail("usage", "supply the secret through the terminal once");
        }
        given.secret = body.secret;
      } else if (body.secret !== undefined) fail("usage", "this command does not take a secret");
      if (who.session && (fn.name === "run" || fn.name === "task.hand"))
        given.cwd = hub.tables.session.get(who.session)?.cwd;
      if (fn.name === "run") {
        if (caller === local) given.cwd = body.cwd;
        if (req.headers.accept === "application/x-ndjson") given.tell = row => {
          if (!valid() || res.destroyed || res.writableEnded) return;
          if (!res.headersSent) res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          if (!res.write(JSON.stringify(row) + "\n")) return once(res, "drain", { signal: abort.signal });
        };
      } else if (fn.name === "enter" && caller === local) given.cwd = body.cwd;
      else if (fn.name === "enter") {
        if (who.session) fail("state", "already inside swarm session " + who.session + "; use swarm me or swarm next");
        fail("person", "use the local terminal");
      }
      else if (body.cwd !== undefined) fail("usage", "this command does not take a working directory");
      if (terminalOnly(fn) && caller !== local) fail("person", "use the local terminal");
      let result = await execute(hub, who, fn, given, body.form);
      if (remote?.online && fn.kind === "verb" && !body.dry && (["resource", "share"].includes(descriptor.module) || fn.name.startsWith("harness.")))
        await remote.syncState().catch(() => {});
      if (fn.kind === "verb" && result === undefined) result = { say: "done" };
      if (!post) {
        result = hub.modules.translate?.present(hub, fn.read, result) ?? result;
        const c = channel(hub, who, options);
        if (object(result)) {
          result = { ...result, seq: c.position() };
          if (!c.owner) { delete result.seen; delete result.after; }
          if (fn.read === "boot") result.applied = c.applied(url.searchParams.get("after"));
        }
      }
      const status = statusCode(result);
      const answer = post ? resultOf(hub, who, fn, args, body, result, notes, res, valid) : result;
      if (answer === undefined) return missing(res);
      if (res.headersSent) await send(() => res.end(JSON.stringify({ done: true, result: answer }) + "\n"));
      else await json(res, status, answer, send);
      if (observation) hub.modules.surface.observe(hub, who, observation);
    } catch (error) {
      if (res.writableEnded && error.status === 403) return;
      if (res.headersSent || res.destroyed) return res.destroy();
      const answer = errorBody(error, requestLang);
      if (answer.status === 500 && !isProblem(error) && !hub.closing) hub.fault("serving a request", error);
      if (observation && ["unknown", "usage", "content"].includes(answer.error)) {
        hub.modules.surface.observe(hub, who, { ...observation, code: answer.error });
      }
      if (answer.status === 404 && !commandRoute) return missing(res);
      if (answer.offset !== undefined) res.setHeader("Upload-Offset", answer.offset);
      if (answer.wait !== undefined) res.setHeader("Retry-After", Math.ceil(answer.wait / 1000));
      if (!send || answer.status === 403 || answer.status === 503) return json(res, answer.status, answer);
      try { await json(res, answer.status, answer, send); }
      catch { res.destroy(); }
    }
  };
}
