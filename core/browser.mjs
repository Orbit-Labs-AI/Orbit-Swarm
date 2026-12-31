import { createHmac, hash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { problemOf } from "./answer.mjs";
import { language } from "./guard-words.mjs";
import { stateDirOf } from "./move.mjs";
import { isAccessReviewPending } from "./restore.mjs";
import { access, deviceWrite, fail, isLocalOwner, onRevoke } from "./rights.mjs";

export const pageProof = Symbol("signed-in page");
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]), PROXIED = ["cf-ray", "cf-connecting-ip", "x-forwarded-for", "forwarded"];
/** Whether somebody sits at this Mac. What comes through a tunnel or under another name doesn't, whatever it says. */
export function isAtHome(request) {
  const host = request.headers.host?.toLowerCase(), port = request.socket.localPort;
  const local = ["localhost", "127.0.0.1"].some(name => host === `${name}:${port}` || port === 80 && host === name);
  return local && LOOPBACK.has(request.socket.remoteAddress) && !PROXIED.some(name => name in request.headers);
}

const minute = 60_000, day = 1440 * minute;
const pin = value => hash("sha256", value, "hex");
function revokedStore(hub) {
  return hub.live.revokedPins ??= { key: randomBytes(32), seen: new Set() };
}
export function rememberRevokedPin(hub, hashedPin) {
  if (!hashedPin) return;
  const store = revokedStore(hub);
  const tag = createHmac("sha256", store.key).update(hashedPin).digest("hex");
  store.seen.add(tag);
  if (store.seen.size > 4096) store.seen.delete(store.seen.values().next().value);
}
function isRevokedPin(hub, hashedPin) {
  const store = hub.live.revokedPins;
  if (!store || !hashedPin) return false;
  return store.seen.has(createHmac("sha256", store.key).update(hashedPin).digest("hex"));
}
/** A browser sends a cookie to every port of a computer: with the port in its name, the demo or a second board doesn't sign anybody out of the first. */
const cookieName = (req, external) => external ? "__Host-swarm" : "swarm-" + req.socket.localPort;
const cookie = (pair, external) => pair + "; HttpOnly; SameSite=Strict; Path=/" + (external ? "; Secure; Max-Age=2592000" : "; Max-Age=31536000");
const notHere = () => fail(403, "this entrance is closed");
const nothing = "nothing here";
/** A demo has nothing to protect and ends with its terminal: until then its link is good, in every browser of this computer. */
const isDemo = () => process.env.SWARM_DEMO === "1";
const hint = () => isDemo() ? "Open the link from the terminal where the demo runs." : "Run swarm open to get a new link.";
const entryText = {
  demo: ["Open the link from the terminal where the demo runs.", "请打开运行演示的终端里显示的链接。"],
  login: ["Sign in with a new link.", "请使用新链接登录。"],
  used: ["This link has already been used. Get a new one.", "这个链接已使用，请重新获取。"],
  expired: ["This link has expired. Get a new one.", "这个链接已失效，请重新获取。"],
  revoked: ["Your access has ended. Ask an administrator for a new invitation.", "你的访问权限已结束，请向管理员索取新的邀请。"],
  guest: ["You can view this board as a guest.", "你可以访客身份查看看板。"],
  invite: ["Use this invitation in a terminal with swarm join.", "请在终端用 swarm join 接受邀请。"]
};

/** Whoever comes from outside is spoken to in the language of his browser: Chinese where he reads it, otherwise English. */
const spoken = req => { const reads = req.headers["accept-language"]; return reads && (/\b(?:zh|en)\b/i.exec(reads)?.[0].toLowerCase() ?? "en"); };

function allowed(hub, issuer) {
  try {
    const identity = access(hub, issuer);
    return identity.human && issuer.trust !== "outside" && ["terminal", "device"].includes(issuer.proof);
  } catch (error) {
    if (error.status !== 403) throw error;
    return false;
  }
}

function expire(hub, s) {
  let at = Infinity;
  const now = hub.now();
  for (const [key, link] of s.links) {
    if (link.until <= now || !link.used && !allowed(hub, link.issuer)) s.links.delete(key);
    else at = Math.min(at, link.until);
  }
  for (const page of hub.tables.local_page.all()) {
    if (page.until <= now || !allowed(hub, page.issuer)) hub.tables.local_page.drop(page.id);
    else at = Math.min(at, page.until);
  }
  const pages = hub.tables.device.all(`WHERE kind='page' AND state='open' AND (until<=? OR
    via IS NOT NULL AND NOT EXISTS(SELECT 1 FROM device d WHERE d.id=device.via AND d.state='open'
      AND d.person=device.person AND (d.until IS NULL OR d.until>?)))`, now, now);
  if (pages.length && !s.purging && (!hub.ledger || hub.live.helm?.lead() === hub.ledger.name)) {
    s.purging = true;
    void deviceWrite(hub, () => {
      for (const page of pages) {
        const row = hub.tables.device.get(page.id);
        if (row?.state === "open" && row.until === page.until) hub.tables.device.set(page.id, { pin: null, cut: now, state: "cut" });
      }
    }).catch(error => hub.fault("page expiry", error)).finally(() => { s.purging = false; });
  }
  at = Math.min(at, hub.store.value("SELECT min(until) FROM device WHERE kind='page' AND state='open' AND until>?", now) ?? Infinity);
  hub.at("browser logins", Number.isFinite(at) ? at : undefined, () => expire(hub, s));
}

function state(hub) {
  const existing = hub.live.webKeys;
  if (existing?.bound) return existing;
  const s = existing ?? (hub.live.webKeys = { links: new Map(), local: { tries: new Map(), reset: 0 }, external: { tries: new Map(), reset: 0 }, bound: false });
  const bind = () => {
    if (hub.signal.aborted || hub.live.webKeys !== s || s.bound) return;
    s.bound = true;
    const off = onRevoke(hub, () => expire(hub, s));
    hub.signal.addEventListener("abort", () => {
      off();
      s.links.clear();
      s.local.tries.clear();
      s.external.tries.clear();
    }, { once: true });
    expire(hub, s);
  };
  if (hub.store.writing) hub.after(bind);
  else bind();
  return s;
}

export function login(hub, caller, { external = false } = {}) {
  if (!allowed(hub, caller)) throw notHere();
  const issuer = { name: caller.name, person: caller.person, trust: caller.trust, proof: caller.proof, end: caller.end };
  const code = randomBytes(16).toString("base64url"), s = state(hub);
  const lasts = isDemo() && !external;
  s.links.set(pin(code), { issuer, external, lasts, until: lasts ? Infinity : hub.now() + (external ? 5 : 1) * minute });
  expire(hub, s);
  return code;
}

function attempt(hub, req, external) {
  const s = state(hub), bucket = external ? s.external : s.local, now = hub.now(), peer = req.visitor ?? req.socket.remoteAddress;
  if (!bucket.reset || bucket.reset <= now) {
    bucket.reset = now + minute;
    bucket.tries.clear();
  }
  const tries = bucket.tries.get(peer) ?? 0;
  if (tries >= 10 || !tries && bucket.tries.size >= 1000) {
    if (bucket.reported !== bucket.reset) {
      bucket.reported = bucket.reset;
      hub.emit("access.refused", { class: "access", code: "refused", thing: "device/" + (peer ?? "unknown"), level: 2, by: "hub", data: { entrance: "enter", external, why: "rate", code: "refused" } });
    }
    throw fail(429, "too many attempts; try again in a minute");
  }
  bucket.tries.set(peer, tries + 1);
}

/** The login of a browser on this computer, as long as it is good. */
function localPage(hub, value) {
  const row = hub.tables.local_page.get(value.slice(value.indexOf("=") + 1).split(":")[0]);
  return row?.pin === pin(value) && row.until > hub.now() ? row : undefined;
}
const cookiesOf = (req, external) => (req.headers.cookie ?? "").split(/;\s*/).filter(part => part.startsWith(cookieName(req, external) + "="));

const reviewPending = () => problemOf(
  "away",
  "access review pending after restore; complete swarm server access-review --approve",
  {},
  { case: "review-pending", wait: 5000 }
);

async function redeem(hub, req, external) {
  if (external && isAccessReviewPending(stateDirOf(hub))) throw reviewPending();
  attempt(hub, req, external);
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw notHere();
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > 512) throw notHere();
  }
  let code;
  try { code = JSON.parse(text)?.code; }
  catch (error) { if (error instanceof SyntaxError) throw notHere(); throw error; }
  if (typeof code !== "string") throw notHere();
  const s = state(hub), key = pin(code), link = s.links.get(key);
  if (!link || link.external !== external || link.until <= hub.now()) throw Object.assign(notHere(), { entry: code.startsWith("swarm1-") ? "invite" : "expired" });
  if (link.used) throw Object.assign(notHere(), { entry: "used" });
  if (!allowed(hub, link.issuer)) throw Object.assign(notHere(), { entry: "revoked" });
  if (!link.lasts) s.links.set(key, { external, until: link.until, used: true });
  const name = cookieName(req, external), token = randomBytes(32).toString("base64url");
  const person = link.issuer.person, at = hub.now(), id = person + ".page-" + randomUUID();
  if (!external) {
    if (cookiesOf(req).some(value => localPage(hub, value)?.person === person)) return; // a new login would shut out the tabs that are open with this one
    const pair = name + "=" + id + ":" + token;
    hub.tables.local_page.add({ id, person, issuer: link.issuer, pin: pin(pair), until: at + 365 * day });
    await hub.flushed();
    expire(hub, s);
    return cookie(pair, false);
  }
  await deviceWrite(hub, () => {
    if (!allowed(hub, link.issuer)) throw notHere();
    hub.tables.device.add({ id, person, state: "open", kind: "page", via: link.issuer.end,
      pin: pin(name + "=" + token), at, seen: Math.floor(at / day), until: at + 30 * day });
  });
  if (hub.tables.device.get(id)?.state !== "open") throw notHere();
  return cookie(name + "=" + token, external);
}

function checkHost(req, external, host) {
  if (external ? !host || req.headers.host?.toLowerCase() !== host.toLowerCase() : !isAtHome(req)) throw notHere();
  const origin = (external ? "https://" : "http://") + req.headers.host;
  if (req.headers.origin && req.headers.origin !== origin ||
      !["GET", "HEAD"].includes(req.method) && !req.headers.authorization && req.headers.origin !== origin) throw notHere();
}

function device(hub, value, kind) {
  const row = hub.tables.device.first("WHERE pin=? AND kind=? AND state='open'", pin(value), kind);
  if (!row || !(row.until > hub.now())) throw fail(401, hint());
  return row;
}

async function bearer(hub, header) {
  const token = /^Bearer ([\w-]{43})$/.exec(header)?.[1];
  if (!token) throw Object.assign(fail(401, "invalid authorization token"), { entry: "missing" });
  const digest = pin(token);
  if (hub.live.memberClient) {
    try {
      const info = await hub.live.memberClient.bearer(digest);
      return access(hub, { ...info, role: "program", trust: "member", proof: null, memberProgram: true }).caller;
    } catch (error) {
      if (error.status === 401 || error.status === 403)
        throw Object.assign(fail(401, error.say ?? "invalid or expired token"), { entry: error.entry ?? "revoked" });
      throw error;
    }
  }
  const row = hub.tables.device.first("WHERE pin=? AND kind='program'", digest);
  if (!row) {
    const revoked = isRevokedPin(hub, digest);
    throw Object.assign(fail(401, revoked ? "this token was revoked" : "invalid or expired token"), { entry: revoked ? "revoked" : "missing" });
  }
  if (row.state !== "open" || row.cut != null) throw Object.assign(fail(401, "this token was revoked"), { entry: "revoked" });
  if (!(row.until > hub.now())) throw Object.assign(fail(401, "this token has expired"), { entry: "expired" });
  const session = hub.tables.session.get(row.session);
  if (session?.origin !== "program" || session.end !== row.id || session.ended != null || session.state === "closed")
    throw Object.assign(fail(401, "this token was revoked"), { entry: "revoked" });
  const caller = { person: row.person, name: session.name, session: session.name, role: "program",
    zone: session.zone, end: row.id, trust: row.person === "user" ? "swarm" : "member", proof: null };
  try { return access(hub, caller).caller; }
  catch (error) {
    if (error.status === 403) throw Object.assign(fail(401, "this token was revoked"), { entry: "revoked" });
    throw error;
  }
}

export async function admit(hub, req, { external = false, host, pages = !external, guests = false, renew } = {}) {
  checkHost(req, external, host);
  if (external && isAccessReviewPending(stateDirOf(hub))) throw reviewPending();
  if (req.headers.authorization) {
    if (!pages) throw notHere();
    return bearer(hub, req.headers.authorization);
  }
  const all = cookiesOf(req, external);
  if (!all.length && external && guests && req.method === "GET" && /^\/(?:$|\?|api\/|w\/|file\/)/.test(req.url))
    return { person: "guest", name: "guest", role: "guest", trust: "outside", proof: null };
  if (!pages || all.length !== 1) throw fail(401, hint());
  const row = external ? device(hub, all[0], "page") : localPage(hub, all[0]);
  if (!row) throw fail(401, hint());
  const csrf = createHmac("sha256", row.pin).update(all[0]).digest("base64url");
  if (!["GET", "HEAD"].includes(req.method)) {
    const received = Buffer.from(req.headers["x-swarm-token"] ?? "");
    if (received.length !== csrf.length || !timingSafeEqual(received, Buffer.from(csrf))) throw notHere();
  }
  const owner = row.person === "user", caller = { name: row.person, person: row.person, csrf, proof: "device", surface: external ? "phone" : "web",
    ...(external ? { end: row.id } : { page: row.id, end: row.issuer.end }),
    trust: external ? "outside" : owner ? "own" : "member", role: !external && owner ? "user" : "member" };
  if (req.method === "POST" && req.headers.origin) caller[pageProof] = {
    origin: req.headers.origin, assertion: req.url === "/do/settle" ? req.headers["x-swarm-touch"] : undefined
  };
  access(hub, caller);
  const now = hub.now(), seen = Math.floor(now / day);
  if (external && !["GET", "HEAD"].includes(req.method) && Number(row.seen) !== seen) {
    await deviceWrite(hub, () => {
      access(hub, caller);
      hub.tables.device.set(row.id, { seen, until: now + 30 * day });
    });
    renew?.(cookie(all[0], true));
  }
  return caller;
}

export function pageVisit(hub, who, response, live = false) {
  if (who.as || !who.person || who.name !== who.person || who.person === "guest" || !hub.modules.human) return;
  const streams = hub.live.pageStreams ??= new Map();
  const look = returning => {
    if (hub.closing || response.statusCode >= 400) return;
    try {
      hub.tx(() => hub.modules.human.recordPersonLook(hub, who.person, { pageActive: true, returning }));
    } catch (error) { hub.fault("recording a page visit", error); }
  };
  if (live) {
    const active = streams.get(who.person) ?? 0;
    look(active === 0);
    if (!hub.closing && !(response.statusCode >= 400)) {
      streams.set(who.person, active + 1);
      response.once("close", () => {
        const next = (streams.get(who.person) ?? 1) - 1;
        if (next > 0) streams.set(who.person, next);
        else streams.delete(who.person);
        look(false);
      });
    }
  } else if (typeof response.rstCode === "number") response.once("close", () => {
    if (response.writableEnded && response.rstCode === 0 && !response.aborted) look(!(streams.get(who.person) > 0));
  });
  else response.once("finish", () => look(!(streams.get(who.person) > 0)));
}

export function webDoor(hub, handler, options = {}) {
  const { external = false, pages = !external, program, page, host } = options;
  // What stands at the door is public like every file of the page: web/enter.js has the words, and these here are for a browser without scripts.
  const own = program && "/w/" + program.version + "/", styles = own ? `<link rel="icon" type="image/svg+xml" href="${own}mark.svg">` + ["type", "style", "door"].map(name => `<link rel="stylesheet" href="${own}${name}.css">`).join("") : "", script = own ? `<script type="module" src="${own}enter.js"></script>` : "";
  if (!hub.store.readOnly) state(hub);
  return async (req, res) => {
    const clear = () => res.setHeader("Set-Cookie", cookieName(req, external) + "=; HttpOnly; SameSite=Strict; Path=/" + (external ? "; Secure" : "") + "; Max-Age=0");
    const reply = (status, text, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" });
      res.end(text);
    };
    const entry = (status, reason) => {
      const zh = (external ? spoken(req) ?? language(hub) : language(hub)) === "zh", ofDemo = isDemo(), command = ofDemo ? "swarm demo" : external ? "swarm open --phone" : "swarm open";
      const note = entryText[ofDemo ? "demo" : reason][Number(zh)];
      return reply(status, `<!doctype html><html lang="${zh ? "zh" : "en"}" data-case="${reason}" data-command="${command}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="dark"><meta name="theme-color" content="#06080e"><title>Orbit Swarm</title>${styles}<div id="door"><main><span class="mark"></span><h1>Orbit Swarm</h1><p>${note}</p>${ofDemo ? "" : `<p><code>${command}</code></p>`}</main></div>${script}</html>`, "text/html; charset=utf-8");
    };
    try {
      checkHost(req, external, host);
      const path = req.url.split("?")[0];
      if (pages && path === "/enter") {
        if (req.method === "GET") return entry(200, external && options.guests ? "guest" : "login");
        if (req.method !== "POST" || req.headers.authorization) throw notHere();
        const given = await redeem(hub, req, external);
        if (given) res.setHeader("Set-Cookie", given);
        return reply(200, '{"ok":true}', "application/json");
      }
      let caller;
      try { caller = await admit(hub, req, { ...options, renew: value => res.setHeader("Set-Cookie", value) }); }
      catch (error) {
        if (pages && path === "/" && req.method === "GET" && !req.headers.authorization && [401, 403].includes(error.status)) {
          const known = cookiesOf(req, external).length > 0;
          if (known) clear();
          return entry(external ? 404 : error.status, known ? "revoked" : "login");
        }
        if (external && pages && [401, 403].includes(error.status) && !req.headers.authorization &&
            req.method === "GET" && ["/api/boot", "/api/stream"].includes(path) &&
            /(?:^|;\s*)__Host-swarm=[\w-]{43}(?:;|$)/.test(req.headers.cookie ?? "")) {
          clear();
          return reply(401, '{"error":"auth","case":"revoked"}', "application/json");
        }
        throw error;
      }
      if (path === "/logout" && req.method === "POST" && caller.csrf) {
        if (caller.page) {
          hub.tables.local_page.drop(caller.page);
          await hub.flushed();
        }
        else await deviceWrite(hub, () => hub.tables.device.set(caller.end, { state: "cut", cut: hub.now(), pin: null }));
        clear();
        return reply(200, '{"ok":true}', "application/json");
      }
      if (isAccessReviewPending(stateDirOf(hub)) && !(!external && isLocalOwner(caller))) throw reviewPending();
      if (page && (req.method === "GET" || req.method === "HEAD") && (path === "/" || path.startsWith("/w/"))) return await page(req, res, caller);
      return await handler(req, res, caller);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (!error.status) hub.log("browser admission", error);
      if (error.case === "review-pending") {
        if (error.wait != null) res.setHeader("Retry-After", Math.ceil(error.wait / 1000));
        return reply(503, JSON.stringify({ error: "away", status: 503, case: "review-pending", wait: error.wait ?? 5000, say: error.say ?? error.message }), "application/json");
      }
      const status = external ? 404 : error.status ?? 500;
      if (error.entry) return reply(status, JSON.stringify({ error: "auth", case: error.entry, status, say: error.say ?? error.message }), "application/json");
      return reply(status, status === 401 ? hint() : nothing);
    }
  };
}
