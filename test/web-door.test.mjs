import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import { once } from "node:events";
import path from "node:path";
import { kernel, root, stop } from "./kernel.mjs";
import { atTerminal, local, localOwner, may } from "../core/rights.mjs";
import { admit } from "../core/browser.mjs";
import { login, webDoor } from "../core/door.mjs";
import { signIn } from "./login.mjs";

test("S132 WebAuthn at a signed-in page binds a single answer, choice, actor, origin and revision", async t => {
  const { generateKeyPairSync, randomBytes, createHash, sign } = await import("node:crypto");
  const { handler } = await import("../core/http.mjs");
  const { openZone } = await import("../modules/zone.mjs");
  const hub = kernel(t);
  await hub.start();
  hub.setTo("userLanguage", "en");
  openZone(hub, "core", {}, "user");
  const source = { board: "notice", id: "touchcheck", base: "question", title: "Release", about: "A release",
    differs: "One extra confirmation", rules: { proof: "touch", silence: "wait" } };
  await hub.do("type.add", { args: { zone: "core", file: { name: "touch.json", text: JSON.stringify(source) } } }, local);
  const opts = { type: "touchcheck", zone: "core", why: "Choose a release date.", option: ["yes|Ship|Go", "no|Wait|Hold"],
    recommend: "yes", because: "Ready.", to: ["user"] };
  const ask = title => hub.do("need", { words: ["decide", title], options: opts }, local);
  const n = await ask("Ship today?");
  const route = handler(hub);
  const httpd = http.createServer(webDoor(hub, (req, res, caller) => req.url === "/identity"
    ? res.end(caller.csrf) : route(req, res, caller)));
  await once(httpd.listen(0, "127.0.0.1"), "listening");
  t.after(() => { httpd.closeAllConnections(); httpd.close(); });
  const origin = "http://localhost:" + httpd.address().port;
  async function page() {
    const cookie = await signIn(hub, origin);
    const token = await (await fetch(origin + "/identity", { headers: { cookie } })).text();
    return async (verb, args, touch) => {
      const res = await fetch(origin + "/do/" + verb, { method: "POST", signal: AbortSignal.timeout(3000),
        headers: { origin, cookie, "content-type": "application/json", "x-swarm-token": token,
          ...(touch && { "x-swarm-touch": JSON.stringify(touch) }) },
        body: JSON.stringify({ key: randomBytes(12).toString("hex"), args }) });
      return { status: res.status, ...await res.json() };
    };
  }
  const post = await page(), other = await page();
  const id = "N" + n.id, args = { id, rev: 1, answer: "yes" };
  const begin = async (operation = args) => {
    const response = await post("passkey.begin", { id: operation.id, operation });
    assert.equal(response.status, 200, response.say);
    return response;
  };
  const hash = value => createHash("sha256").update(value).digest();
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const credential = randomBytes(20).toString("base64url");
  const prove = ({ challenge, create, rpId }, { site = origin, flags = 5, count = 1 } = {}) => {
    const client = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin: site, crossOrigin: false }));
    const signed = client("webauthn.get", challenge);
    const auth = Buffer.concat([hash(rpId), Buffer.from([flags, 0, 0, 0, count])]);
    const to64 = b => b.toString("base64url");
    return { id: credential, client: to64(signed), auth: to64(auth), signature: to64(sign("sha256", Buffer.concat([auth, hash(signed)]), privateKey)),
      ...(create && { registration: { client: to64(client("webauthn.create", create)),
        key: to64(publicKey.export({ type: "spki", format: "der" })),
        auth: to64(Buffer.concat([hash(rpId), Buffer.from([69]), Buffer.alloc(20), Buffer.from([0, 20]), Buffer.from(credential, "base64url")])) } }) };
  };
  assert.equal(hub.read("notices", {}, local).rows.find(row => row.id === n.id).proof, "touch");
  assert.throws(() => hub.modules.human.settleNotice(hub, id, args, { ...local, proof: "touch" }));
  await assert.rejects(hub.do("passkey.begin", { args: { id, operation: args } }, local));
  assert.notEqual((await post("settle", args)).status, 200);
  const wrong = prove(await begin());
  assert.notEqual((await post("settle", { ...args, answer: "no" }, wrong)).status, 200);
  assert.notEqual((await post("settle", args, wrong)).status, 200);
  assert.notEqual((await post("settle", args, prove(await begin(), { site: "https://elsewhere.example" }))).status, 200);
  assert.notEqual((await post("settle", args, prove(await begin(), { flags: 1 }))).status, 200);
  const invalid = prove(await begin());
  invalid.signature = randomBytes(64).toString("base64url");
  assert.notEqual((await post("settle", args, invalid)).status, 200);
  const stale = prove(await begin());
  const now = hub.now;
  hub.now = () => now() + 180000;
  assert.notEqual((await post("settle", args, stale)).status, 200);
  hub.now = now;
  assert.notEqual((await other("settle", args, prove(await begin()))).status, 200);
  assert.equal(hub.tables.notice.get(n.id).queued, null);
  const proof = prove(await begin());
  const accepted = await post("settle", args, proof);
  assert.equal(accepted.status, 200, accepted.say);
  const pending = hub.tables.notice.get(n.id).queued;
  assert.equal(pending.proof, "touch");
  assert.doesNotMatch(JSON.stringify(pending), /registration|signature|clientData/);
  assert.notEqual((await post("settle", args, proof)).status, 200);
  hub.now = () => pending.due + 1;
  const { tickNoticeWake } = await import("../modules/human/followup.mjs");
  tickNoticeWake(hub, n.id);
  assert.equal(hub.tables.notice.get(n.id).state, "settled");
  const next = await ask("Ship tomorrow?");
  const again = { ...args, id: "N" + next.id };
  const use = await begin(again);
  assert.equal(use.credential, credential);
  assert.ok(!use.create);
  assert.notEqual((await post("settle", again, prove(use, { count: 1 }))).status, 200);
  const fresh = prove(await begin(again), { count: 2 });
  hub.tables.notice.set(next.id, { rev: 2 });
  assert.notEqual((await post("settle", { ...again, rev: 2 }, fresh)).status, 200);

  // Bare Host: localhost (no port) + Origin: http://localhost on a non-80 port must be refused (403)
  const bareCookie = await signIn(hub, origin);
  const bareToken = await (await fetch(origin + "/identity", { headers: { cookie: bareCookie } })).text();
  const bareRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: httpd.address().port, method: "POST", path: "/do/passkey.begin",
      headers: { host: "localhost", origin: "http://localhost", cookie: bareCookie, "content-type": "application/json", "x-swarm-token": bareToken }
    }, res => {
      let body = "";
      res.on("data", c => body += c).on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject).end(JSON.stringify({ key: randomBytes(12).toString("hex"), args: { id: again.id, operation: again } }));
  });
  assert.equal(bareRes.status, 403, "bare Host: localhost on non-80 port must be rejected");
  assert.equal(hub.tables.human_passkey.count(), 1);

  // A second local port on the same hub reuses the enrolled localhost passkey and never issues a create challenge
  const httpd2 = http.createServer(webDoor(hub, (req, res, caller) => req.url === "/identity"
    ? res.end(caller.csrf) : route(req, res, caller)));
  await once(httpd2.listen(0, "127.0.0.1"), "listening");
  t.after(() => { httpd2.closeAllConnections(); httpd2.close(); });
  const origin2 = "http://localhost:" + httpd2.address().port;
  const cookie2 = await signIn(hub, origin2);
  const token2 = await (await fetch(origin2 + "/identity", { headers: { cookie: cookie2 } })).text();
  const begin2Res = await fetch(origin2 + "/do/passkey.begin", {
    method: "POST", signal: AbortSignal.timeout(3000),
    headers: { origin: origin2, cookie: cookie2, "content-type": "application/json", "x-swarm-token": token2 },
    body: JSON.stringify({ key: randomBytes(12).toString("hex"), args: { id: again.id, operation: { ...again, rev: 2 } } })
  });
  const begin2 = await begin2Res.json();
  assert.equal(begin2Res.status, 200);
  assert.equal(begin2.credential, credential, "different localhost port must reuse enrolled passkey");
  assert.equal(begin2.create, undefined, "different localhost port must not allow registering a new software passkey");
  assert.equal(hub.tables.human_passkey.count(), 1);

  // Legacy 0.1.0 exact-origin passkey row still resolves without forcing re-enrollment
  const { digest } = await import("../core/call.mjs");
  const legacyOrigin = "http://localhost:" + httpd2.address().port;
  const legacyRow = hub.tables.human_passkey.all()[0];
  hub.tables.human_passkey.drop(legacyRow.id);
  hub.tables.human_passkey.add({ ...legacyRow, id: digest([legacyOrigin, "user", undefined]) });
  const beginLegacyRes = await fetch(origin2 + "/do/passkey.begin", {
    method: "POST", signal: AbortSignal.timeout(3000),
    headers: { origin: origin2, cookie: cookie2, "content-type": "application/json", "x-swarm-token": token2 },
    body: JSON.stringify({ key: randomBytes(12).toString("hex"), args: { id: again.id, operation: { ...again, rev: 2 } } })
  });
  const beginLegacy = await beginLegacyRes.json();
  assert.equal(beginLegacyRes.status, 200);
  assert.equal(beginLegacy.credential, credential);
  assert.equal(beginLegacy.create, undefined);
});

test("K10 a browser login expires at the absolute deadline", t => {
  const h = kernel(t);
  h.now = () => 1_700_000_000_000;
  login(h, local);
  assert.equal(h.dueAt("browser logins"), h.now() + 60000);
});

async function server(t, h, external = false, { port = 0, ...policy } = {}) {
  const host = external ? "board.example" : undefined;
  const handler = (_req, res, caller) => res.end(JSON.stringify({
    who: caller.name, end: caller.end, surface: caller.surface, trust: caller.trust, csrf: caller.csrf, admin: may(h, caller, "admin", "docs")
  }));
  const service = http.createServer(webDoor(h, handler, { external, host, pages: true, page: handler, ...policy }));
  await once(service.listen(port, "127.0.0.1"), "listening");
  const close = async () => {
    if (!service.listening) return;
    const closed = once(service, "close");
    service.close();
    service.closeAllConnections();
    await closed;
  };
  t.after(close);
  const url = "http://127.0.0.1:" + service.address().port;
  const origin = external ? "https://" + host : url;
  function ask(route, cookie, data, headers = {}) {
    const body = data && JSON.stringify(data);
    return new Promise((resolve, reject) => {
      const request = http.request(url + route, {
        method: data ? "POST" : "GET",
        headers: { ...(host && { host }), ...(cookie && { cookie }), ...(data && { origin, "content-type": "application/json" }), ...headers }
      }, response => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { text += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, text, cookie: response.headers["set-cookie"]?.[0] }));
      });
      request.setTimeout(4000, () => request.destroy(Error("test request timed out")));
      request.on("error", reject);
      request.end(body);
    });
  }
  return { ask, url, origin, close };
}

test("G9.1 only the local owner's page may answer harness requests, never perform terminal-only maintenance", async t => {
  const h = kernel(t);
  for (const external of [false, true]) {
    const { ask, url } = await server(t, h, external);
    const { cookie } = await ask("/enter", null, { code: login(h, local, { external }) });
    const port = Number(new URL(url).port);
    const headers = { cookie: cookie.split(";")[0], host: external ? "board.example" : "localhost:" + port };
    const caller = await admit(h, { headers, method: "GET", socket: { remoteAddress: "127.0.0.1", localPort: port } },
      { external, host: headers.host, pages: true });
    assert.equal(atTerminal(caller), false);
    if (external) assert.throws(() => localOwner(caller), { status: 403 });
    else assert.doesNotThrow(() => localOwner(caller));
  }
});

test("B10 the door names its case and the command that helps; what stands there is told by web/enter.js", async t => {
  const h = kernel(t), { ask, url } = await server(t, h);
  h.setTo("userLanguage", "zh");
  const missing = await ask("/?period=archive", null, null, { "accept-language": "en-GB" });
  assert.equal(missing.status, 401);
  assert.match(missing.text, /lang="zh"[^>]*data-case="login"/, "in the language of the board, whatever the browser speaks");
  assert.match(missing.text, /swarm open/);
  h.setTo("userLanguage", "en");
  assert.match((await ask("/", null, null, { "accept-language": "zh-CN" })).text, /lang="en"/);
  assert.match((await ask("/", "swarm-" + new URL(url).port + "=old")).text, /data-case="revoked"/);
  const outside = await server(t, h, true, { guests: true });
  assert.match((await outside.ask("/enter")).text, /data-case="guest"/);
  for (const [reads, language] of [["zh-CN,zh;q=0.9,en;q=0.8", "zh"], ["en-GB,en;q=0.9,zh;q=0.5", "en"], ["fr-FR,fr;q=0.9", "en"]])
    assert.match((await outside.ask("/enter", null, null, { "accept-language": reads })).text, new RegExp('lang="' + language + '"'), "whoever comes from outside reads the language of his browser");
  const rejected = async code => JSON.parse((await ask("/enter", null, { code })).text).case;
  const code = login(h, local);
  await ask("/enter", null, { code });
  assert.equal(await rejected(code), "used");
  assert.equal(await rejected("old"), "expired");
  assert.equal(await rejected("swarm1-unused"), "invite");
});

test("B10 the link of a demo is good as long as the demo, in every browser and tab, and signs nobody out of another board", async t => {
  const before = process.env.SWARM_DEMO, h = kernel(t), { ask, url } = await server(t, h), own = kernel(t), { ask: askOwn, url: ownUrl } = await server(t, own);
  const kept = await signIn(own, ownUrl);
  process.env.SWARM_DEMO = "1";
  h.setTo("userLanguage", "en");
  t.after(() => { if (before === undefined) delete process.env.SWARM_DEMO; else process.env.SWARM_DEMO = before; });
  const code = login(h, local), door = await ask("/");
  assert.match(door.text, /terminal where the demo runs/);
  assert.doesNotMatch(door.text, /swarm open|<code>/);
  const first = (await ask("/enter", null, { code })).cookie.split(";")[0];
  const start = h.now();
  h.now = () => start + 86_400_000;
  const other = await ask("/enter", null, { code });
  assert.equal(other.status, 200, "another browser, a day later");
  assert.notEqual(other.cookie.split(";")[0], first);
  const again = await ask("/enter", kept + "; " + first, { code });
  assert.deepEqual([again.status, again.cookie], [200, undefined], "a tab that is open keeps the login it has");
  assert.equal(JSON.parse((await ask("/", kept + "; " + first)).text).who, "user");
  assert.equal(JSON.parse((await askOwn("/", kept + "; " + first)).text).who, "user", "the board that was open before");
  assert.equal(JSON.parse((await ask("/enter", null, { code: "of-another-demo" })).text).case, "expired");
});

test("M2 home requires a single-use code, the exact origin, a private cookie and a CSRF token", async t => {
  const h = kernel(t), { ask, url } = await server(t, h);
  assert.equal((await ask("/api/boot")).status, 401);
  const link = login(h, local);
  assert.equal((await ask("/enter", null, { code: link }, { origin: "https://other.test" })).status, 403);
  const entered = await ask("/enter", null, { code: link });
  assert.equal(entered.status, 200);
  assert.match(entered.cookie, /^swarm-\d+=.*HttpOnly.*SameSite=Strict/);
  assert.doesNotMatch(entered.cookie, /Secure|__Host-/);
  assert.equal((await ask("/enter", null, { code: link })).status, 403);
  const cookie = entered.cookie.split(";")[0], page = JSON.parse((await ask("/api/boot", cookie)).text);
  assert.equal(page.who, "user");
  assert.equal(page.surface, "web");
  assert.equal(page.admin, true);
  assert.ok(page.csrf.length >= 32);
  assert.equal((await ask("/do/change", cookie, {})).status, 403);
  const headers = { "x-swarm-token": page.csrf };
  assert.equal((await ask("/do/change", cookie, {}, headers)).status, 200);
  assert.equal((await ask("/do/change", cookie, {}, { ...headers, origin: "null" })).status, 403);
  assert.equal((await ask("/api/boot", cookie, null, { forwarded: "host=localhost" })).status, 403);
  assert.equal((await ask("/logout", cookie, {}, headers)).status, 200);
  assert.equal((await ask("/api/boot", cookie)).status, 401);
  assert.match(await signIn(h, url), /^swarm-\d+=/);
});

test("M2 an external page remains below admin and a cut cancels both the issued page and unspent links", async t => {
  const h = kernel(t);
  h.tables.person.add({ id: "reader", at: 1, salt: "test" });
  h.tables.zone.add({ id: "docs", title: "docs", opened: 1 });
  h.tables.granted.add({ person: "reader", zone: "docs", level: 5, by: "user", at: 1 });
  h.tables.device.add({ id: "reader.desk", kind: "node", state: "open", person: "reader", at: 1, pin: "fixture" });
  const reader = { name: "reader", person: "reader", trust: "member", end: "reader.desk", proof: "device" };
  const { ask } = await server(t, h, true);
  const open = () => login(h, reader, { external: true });
  const first = open(), second = open();
  const reply = await ask("/enter", null, { code: first });
  assert.equal(reply.status, 200);
  assert.match(reply.cookie, /^__Host-swarm=.*Secure/);
  const generation = h.store.generation;
  const cookie = reply.cookie.split(";")[0], boot = await ask("/api/boot", cookie), who = JSON.parse(boot.text);
  assert.equal(boot.cookie, undefined);
  assert.equal(h.store.generation, generation);
  assert.equal(who.trust, "outside");
  assert.equal(who.surface, "phone");
  assert.equal(who.admin, false);
  const record = h.tables.device.get(who.end);
  assert.equal(record.via, reader.end);
  assert.ok(!JSON.stringify(record).includes(cookie.split("=")[1]));
  h.tables.device.set(reader.end, { state: "cut" });
  for (const path of ["/api/boot", "/api/stream?rows=1"]) {
    const revoked = await ask(path, cookie);
    assert.equal(revoked.status, 401);
    assert.deepEqual(JSON.parse(revoked.text), { error: "auth", case: "revoked" });
    assert.match(revoked.cookie, /^__Host-swarm=;.*Secure.*Max-Age=0/);
  }
  assert.equal((await ask("/api/boot")).status, 404);
  assert.equal((await ask("/api/boot", cookie, null, { origin: "https://other.test" })).status, 404);
  assert.equal((await ask("/enter", null, { code: second })).status, 404);
});

test("M2 guest access requires opt-in, never writes, and expired links fail before the timer runs", async t => {
  const h = kernel(t);
  h.now = () => 100;
  const { ask } = await server(t, h, true, { pages: false, guests: true });
  assert.equal(JSON.parse((await ask("/api/tasks")).text).who, "guest");
  assert.equal((await ask("/do/change", null, {})).status, 404);
  assert.equal((await ask("/enter")).status, 404);
  assert.equal((await ask("/file/A1@1")).status, 200);
  const home = await server(t, h), code = login(h, local);
  h.now = () => 60100;
  assert.equal((await home.ask("/enter", null, { code })).status, 403);
});

test("S127 bearer authentication is tied to the named live program; rotation ends the first credential", async t => {
  const h = kernel(t), { ask } = await server(t, h);
  h.tables.zone.add({ id: "docs", title: "docs", opened: 1 });
  const issue = verb => h.tx(() => h.verbs.get(verb).run(h, { name: "bot", token: true, zone: ["docs"] }, local)).token;
  const check = token => ask("/api/boot", null, null, { authorization: "Bearer " + token });
  const token = issue("program.add");
  const closed = await server(t, h, true, { pages: false });
  assert.equal((await closed.ask("/api/boot", null, null, { authorization: "Bearer " + token })).status, 404);
  const who = JSON.parse((await check(token)).text);
  assert.equal(who.who, "bot");
  assert.equal(who.admin, false);
  assert.equal(who.csrf, undefined);
  const next = issue("program.set");
  assert.equal((await check(token)).status, 401);
  assert.equal((await check(next)).status, 200);
});

test("M2 external cookie renewal follows actual use; the original device and origin remain mandatory", async t => {
  const h = kernel(t), { ask } = await server(t, h, true);
  h.now = () => 100;
  const { cookie } = await ask("/enter", null, { code: login(h, local, { external: true }) });
  h.now = () => 86400001;
  const returned = await ask("/api/boot", cookie.split(";")[0]);
  assert.equal(returned.status, 200);
  assert.ok(!returned.cookie);
  const next = await ask("/do/action", cookie.split(";")[0], {}, { "x-swarm-token": JSON.parse(returned.text).csrf });
  assert.equal(next.cookie, cookie);
  h.now = () => 86400001 + 30 * 86400000;
  assert.equal((await ask("/api/boot", cookie.split(";")[0])).status, 401);
});

test("M2 a local owner page can sign in on a peer without making a group write, and logout ends the ticket", async t => {
  const h = kernel(t), { ask } = await server(t, h);
  h.peer = { id: "a", seed: "a", own: { generation: { board: "board", life: 1, incarnation: "a" } },
    handle() {}, voters: () => ["a"], stop() {} };
  h.join("a");
  const response = await ask("/enter", null, { code: login(h, local) });
  assert.equal(response.status, 200);
  const cookie = response.cookie.split(";")[0], boot = JSON.parse((await ask("/api/boot", cookie)).text);
  assert.equal(h.tables.device.count("kind='page'"), 0);
  assert.equal((await ask("/logout", cookie, {}, { "x-swarm-token": boot.csrf })).status, 200);
  assert.equal((await ask("/api/boot", cookie)).status, 401);
});

test("M2 local browser sessions survive a restart for one year, while unused entry links do not", async t => {
  const file = path.join(root, "login.db"), first = kernel(t, file);
  first.now = () => 1000;
  const home = await server(t, first);
  const issued = await home.ask("/enter", null, { code: login(first, local) });
  const cookie = issued.cookie.split(";")[0], pending = login(first, local);
  const { csrf } = JSON.parse((await home.ask("/api/boot", cookie)).text);
  await home.close();
  await stop(first);
  const next = kernel(t, file);
  next.now = () => 1000 + 364 * 86400000;
  const restored = await server(t, next, false, { port: new URL(home.url).port });
  assert.equal((await restored.ask("/enter", null, { code: pending })).status, 403);
  const boot = await restored.ask("/api/boot", cookie);
  assert.equal(boot.status, 200);
  assert.equal(JSON.parse(boot.text).csrf === csrf, true);
  assert.match(issued.cookie, /Max-Age=31536000/);
  next.now = () => 1000 + 365 * 86400000;
  assert.equal((await restored.ask("/api/boot", cookie)).status, 401);
});

test("M2 the first refusal at the login limit leaves a content-free access event", async t => {
  const h = kernel(t), { ask } = await server(t, h);
  for (let n = 0; n < 15; n++) {
    const response = await ask("/enter", null, { code: "unused-link" });
    assert.equal(response.status, n < 10 ? 403 : 429);
  }
  assert.equal(h.events.count("kind='access.refused'"), 1);
  assert.doesNotMatch(JSON.stringify(h.store.all("SELECT * FROM event WHERE kind='access.refused'")), /unused-link/);
});
