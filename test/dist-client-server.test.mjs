import { testHomeBase } from "./home.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { kernel, person, speaker, stop } from "./kernel.mjs";
import { signIn } from "./login.mjs";
import { commandServer, handler, pageServer, Program } from "../core/http.mjs";
import { local } from "../core/rights.mjs";
import { arrived, mark as markRead, standing } from "../core/mail.mjs";
import { connect } from "../surface/client.mjs";
import { command, mcpClient } from "../surface/command.mjs";
import { bridge } from "../surface/mcp.mjs";
import { joinServer } from "../surface/join.mjs";

const PORT_POOL = [5460, 5461, 5462, 5463, 5464, 5465, 5466, 5467, 5468, 5469];
const FORBIDDEN_PORTS = new Set([4724, 4801, 4802, 4730, 4731, 4732, 4733, 4734, 4735, 4736, 4737, 4738, 4739, 4740, 4741]);
const reservedPorts = new Set();

async function allocPort(portsToRelease) {
  for (const candidate of PORT_POOL) {
    if (reservedPorts.has(candidate)) continue;
    reservedPorts.add(candidate);
    const free = await new Promise(resolve => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.listen(candidate, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
    if (free) {
      portsToRelease.push(candidate);
      return candidate;
    }
    reservedPorts.delete(candidate);
  }
  // Safe ephemeral fallback only if all 5460-5469 are held by parallel test lanes
  for (let tries = 0; tries < 20; tries++) {
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const { port: p } = probe.address();
        probe.close(() => resolve(p));
      });
    });
    if (!FORBIDDEN_PORTS.has(port) && !reservedPorts.has(port)) {
      reservedPorts.add(port);
      portsToRelease.push(port);
      return port;
    }
  }
  throw new Error("No free port available");
}

async function waitFor(fn, label = "condition", ms = 6000) {
  const deadline = Date.now() + ms;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? ": " + lastErr.message : ""}`);
}

async function createWebClient(origin, cookie) {
  const bootRes = await fetch(origin + "/api/boot", {
    headers: { cookie },
    signal: AbortSignal.timeout(6000)
  });
  assert.equal(bootRes.status, 200, "web /api/boot should return 200");
  const bootJson = await bootRes.json();
  const csrf = bootJson.answerToken;
  assert.ok(csrf, "web session must receive CSRF answerToken");

  const req = async (method, route, body) => {
    const res = await fetch(origin + route, {
      method,
      headers: {
        cookie,
        origin,
        ...(method !== "GET" ? { "x-swarm-token": csrf, "sec-fetch-site": "same-origin" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(6000)
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json };
  };

  function openSse(route = "/api/stream") {
    const frames = [];
    const ac = new AbortController();
    let resolveReady;
    const ready = new Promise(r => { resolveReady = r; });
    const done = (async () => {
      const res = await fetch(origin + route, {
        headers: { cookie, accept: "text/event-stream" },
        signal: ac.signal
      });
      if (res.status !== 200) throw new Error(`SSE ${route} returned ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        while (true) {
          const { value, done: ended } = await reader.read();
          if (ended) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf("\n\n")) !== -1) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const event = raw.match(/^event:\s*(.*)$/m)?.[1] ?? "message";
            const dataRaw = raw.match(/^data:\s*(.*)$/m)?.[1];
            let data = null;
            if (dataRaw) { try { data = JSON.parse(dataRaw); } catch { data = dataRaw; } }
            frames.push({ event, data, raw });
            if (event === "hello") resolveReady?.();
          }
        }
      } catch (err) {
        if (!ac.signal.aborted) throw err;
      } finally {
        resolveReady?.();
        reader.releaseLock();
      }
    })();
    return {
      frames,
      ready,
      close: async () => { ac.abort(); await done.catch(() => {}); }
    };
  }

  return {
    csrf,
    get: route => req("GET", route),
    post: (route, body) => req("POST", route, body),
    openSse
  };
}

const MCP_VERSION = "2026-07-28";
const MCP_META = {
  "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {}
};

function createMcpHarness(doorClient) {
  const sent = [];
  const notif = [];
  const mcp = mcpClient(doorClient);
  const session = bridge(mcp, msg => {
    if (msg.id !== undefined) sent.push(msg);
    else notif.push(msg);
  });
  let nextId = 1;
  async function rpc(method, params = {}) {
    const id = nextId++;
    const before = sent.length;
    await session.receive({ jsonrpc: "2.0", id, method, params: { _meta: MCP_META, ...params } });
    const reply = sent.slice(before).find(m => m.id === id);
    if (!reply) throw new Error(`No MCP reply for ${method}`);
    return reply;
  }
  return {
    rpc,
    notif,
    callTool: (name, args = {}) => rpc("tools/call", { name, arguments: args }),
    readResource: uri => rpc("resources/read", { uri }),
    close: () => { session.close?.(); mcp.close(); }
  };
}

async function listenUnix(cleanups, server, sockPath) {
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o700 });
  server.listen(sockPath);
  await once(server, "listening");
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    try { fs.rmSync(sockPath, { force: true }); } catch {}
  });
  return sockPath;
}

async function listenTcp(cleanups, server, port) {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });
  return server.address().port;
}

function canonicalHash(obj) {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function projectHubBoard(hub, zones) {
  const zset = new Set(zones);
  const messages = hub.tables.message.all("ORDER BY id")
    .filter(m => zset.has(m.zone))
    .map(m => ({
      id: m.id, kind: m.kind, zone: m.zone, sender: m.sender, state: m.state,
      re: m.re ?? null, thread: m.thread ?? null, text: m.text, result: m.result ?? null
    }));
  const receipts = hub.tables.receipt.all("ORDER BY message, reader")
    .filter(r => messages.some(m => m.id === r.message))
    .map(r => ({ message: r.message, reader: r.reader, via: r.via ?? null }));
  const tasks = hub.tables.task.all("WHERE era IS NULL ORDER BY id")
    .filter(t => zset.has(t.zone))
    .map(t => ({
      id: t.id, n: t.number, zone: t.zone, parent: t.parent ?? null,
      title: t.title, state: t.state, owner: t.owner ?? null, round: t.round ?? 1,
      makes: t.spec?.makes ?? []
    }));
  const edges = hub.store.all("SELECT task, needs, state FROM edge ORDER BY task, needs")
    .filter(e => tasks.some(t => t.id === e.task));
  const artifacts = hub.tables.artifact.all("WHERE gone IS NULL ORDER BY id")
    .filter(a => zset.has(a.zone))
    .map(a => {
      const versions = hub.tables.version.all("WHERE entry=? ORDER BY n", a.id)
        .map(v => ({ n: v.n, state: v.state, base: v.base ?? null, digest: v.digest, by: v.by }));
      return {
        id: a.id, zone: a.zone, place: a.place, version: a.version,
        beside: a.beside, digest: a.digest, versions
      };
    });
  return { messages, receipts, tasks, edges, artifacts };
}

describe("Multi-server + multi-client unified board abstraction (3 hubs, 4 concurrent clients)", () => {
  let cluster;

  before(async () => {
    const dir = fs.mkdtempSync(path.join(testHomeBase, "dist-unified-"));
    const ports = [];
    const cleanups = [];
    const peerHubs = [];
    const fakeT = { after: fn => cleanups.push(fn) };

    const dispose = async () => {
      for (const fn of [...cleanups].reverse()) {
        try { await fn(); } catch {}
      }
      for (const h of [...peerHubs].reverse()) {
        try { await h.live?.closePublic?.(); } catch {}
        try { if (!h.closing) await stop(h); } catch {}
        const srv = h.peer?.listener;
        if (srv?.listening) await new Promise(r => srv.close(r));
      }
      for (const p of ports) reservedPorts.delete(p);
      fs.rmSync(dir, { recursive: true, force: true });
    };

    try {
      const pStudio = await allocPort(ports);
      const pMini = await allocPort(ports);
      const pEdge = await allocPort(ports);
      const pPublic = await allocPort(ports);
      const pWeb = await allocPort(ports);

      const makePeer = async () => {
        const hub = kernel(fakeT, ":memory:");
        await hub.start();
        peerHubs.push(hub);
        return hub;
      };

      const studio = await makePeer("studio");
      const mini = await makePeer("mini");
      const edge = await makePeer("edge");
      const hubs = { studio, mini, edge };

      const studioInit = await studio.do("link.init", { words: ["studio"], options: { port: pStudio, bind: "127.0.0.1" } });
      const miniInit = await mini.do("link.init", { words: ["mini"], options: { lead: "studio", port: pMini, bind: "127.0.0.1" } });
      const edgeInit = await edge.do("link.init", { words: ["edge"], options: { lead: "studio", port: pEdge, bind: "127.0.0.1" } });

      const [studioCode, studioAt] = studioInit.split(" ");
      const [miniCode, miniAt] = miniInit.split(" ");
      const [edgeCode] = edgeInit.split(" ");

      // Full mesh link: studio (leader+voter) <-> mini (voting follower) <-> edge (non-voter full copy)
      await studio.do("link.add", { words: [miniCode] });
      await mini.do("link.add", { words: [studioCode], options: { at: studioAt } });
      await studio.do("link.add", { words: [edgeCode] });
      await mini.do("link.add", { words: [edgeCode] });
      await edge.do("link.add", { words: [studioCode], options: { at: studioAt } });
      await edge.do("link.add", { words: [miniCode], options: { at: miniAt } });

      const syncAll = async (ms = 6000) => {
        const all = [studio, mini, edge];
        await waitFor(async () => {
          const merged = {};
          for (const h of all) {
            for (const [k, v] of Object.entries(h.ledger.vector())) {
              if (v > (merged[k] ?? 0)) merged[k] = v;
            }
          }
          for (const h of all) {
            const vec = h.ledger.vector();
            for (const [k, v] of Object.entries(merged)) {
              if ((vec[k] ?? 0) < v) return false;
            }
          }
          return true;
        }, "3-hub ledger convergence", ms);
      };

      await Promise.all([mini.ledger.wait("studio", 1), edge.ledger.wait("studio", 1)]);
      await studio.live.helm.tick();
      await syncAll();

      // Promote mini to voting follower; keep edge as a non-voting full-copy peer hub.
      await waitFor(async () => {
        try {
          await studio.do("lead.vote", { words: ["mini"] });
          return true;
        } catch (err) {
          if (err?.status === 409 && /behind/i.test(err.message)) return false;
          throw err;
        }
      }, "mini caught up for lead.vote", 6000);

      await Promise.all([studio, mini, edge].map(h => h.ledger.numbers.refill()));

      // Open 3 shared zones hosted across all 3 hubs: core->studio, docs->mini, ui->edge.
      await studio.do("zone.open", { args: { id: "core", title: "Core" } });
      await studio.do("zone.open", { args: { id: "docs", title: "Docs" } });
      await studio.do("zone.open", { args: { id: "ui", title: "UI" } });
      await syncAll();
      await studio.do("zone.move", { args: { zone: "docs", home: "mini" } });
      await studio.do("zone.move", { args: { zone: "ui", home: "edge" } });
      await syncAll();

      const leadInfo = await studio.do("lead.show", { args: {} });
      assert.equal(leadInfo.lead, "studio");
      assert.deepEqual([...leadInfo.voters].sort(), ["mini", "studio"]);
      assert.equal(studio.live.helm.copies().includes("edge"), true);
      assert.equal(leadInfo.voters.includes("edge"), false);

      // 1) Owner CLI client -> studio
      const studioDoor = path.join(dir, "studio", "hub.sock");
      await listenUnix(cleanups, commandServer(studio), studioDoor);
      const ownerCli = await connect({ door: studioDoor, timeout: 6000 });
      cleanups.push(() => ownerCli.close());

      // 2) HTTP/SSE Web client -> mini
      const webPage = pageServer(mini, { program: new Program(process.env.SWARM_WEB), owner: true });
      const webPort = await listenTcp(cleanups, webPage.server, pWeb);
      const webOrigin = `http://127.0.0.1:${webPort}`;
      const ownerCookie = await signIn(mini, webOrigin, local);
      const webClient = await createWebClient(webOrigin, ownerCookie);

      // 3) Member Laptop client (alice.laptop) -> studio public mTLS entrance
      await studio.do("public.on", { args: { url: `tls://127.0.0.1:${pPublic}`, bind: "127.0.0.1", port: pPublic } });
      const { code: inviteCode } = await studio.do("member.invite", {
        args: { name: "alice", zone: ["core", "docs", "ui"], right: "work" }
      });
      await syncAll();
      const memberDb = path.join(dir, "laptop", "state", "board.db");
      fs.mkdirSync(path.dirname(memberDb), { recursive: true, mode: 0o700 });
      const enrolled = await joinServer(memberDb, { code: inviteCode, name: "laptop", store: "file" });
      assert.equal(enrolled.device, "alice.laptop");
      const memberHub = kernel(fakeT, memberDb);
      await memberHub.start();
      cleanups.push(async () => { if (!memberHub.closing) await stop(memberHub); });
      await waitFor(() => memberHub.live.memberClient?.online && memberHub.live.node, "member laptop online", 6000);
      const memberDoor = path.join(dir, "laptop", "hub.sock");
      await listenUnix(cleanups, commandServer(memberHub), memberDoor);
      const laptopCli = await connect({ door: memberDoor, timeout: 6000 });
      cleanups.push(() => laptopCli.close());

      // Member web client on mini (scoped to alice's granted zones ONLY)
      const aliceCaller = { name: "alice", person: "alice", role: "member", trust: "member", end: "alice.laptop", proof: "device" };
      const aliceCookie = await signIn(mini, webOrigin, aliceCaller);
      const aliceWeb = await createWebClient(webOrigin, aliceCookie);

      // 4) MCP/Agent client (cora) -> edge (zone-home posts written on each zone's authoritative writer!)
      const coraSession = person(edge, "cora", { zone: "core", role: "build", model: "neon", state: "idle", hub: "edge" });
      await syncAll();
      studio.tx(() => studio.tables.post.add({ session: "cora", zone: "core", role: "build", state: "held", since: studio.now() }));
      mini.tx(() => mini.tables.post.add({ session: "cora", zone: "docs", role: "build", state: "held", since: mini.now() }));
      edge.tx(() => edge.tables.post.add({ session: "cora", zone: "ui", role: "build", state: "held", since: edge.now() }));
      await syncAll();
      const coraCaller = { name: "cora", person: "user", role: "build", zone: "core", trust: "swarm", hub: "edge" };
      const edgeRoute = handler(edge);
      const edgeAgentSrv = http.createServer((req, res) => edgeRoute(req, res, coraCaller));
      const edgeAgentDoor = path.join(dir, "edge", "cora.sock");
      await listenUnix(cleanups, edgeAgentSrv, edgeAgentDoor);
      const edgeAgentClient = await connect({ door: edgeAgentDoor, timeout: 6000 });
      const mcp = createMcpHarness(edgeAgentClient);
      cleanups.push(() => mcp.close());

      cluster = {
        dir, hubs, studio, mini, edge, memberHub,
        ownerCli, webClient, webOrigin, aliceWeb, laptopCli, mcp,
        coraSession, coraCaller, syncAll, dispose
      };
    } catch (err) {
      await dispose();
      throw err;
    }
  });

  after(async () => {
    await cluster?.dispose();
  });

  test("Dist-1: Concurrent cross-hub message votes & threads with receipts, idempotency, and zero lost/dup sequences", { timeout: 15000 }, async t => {
    const { studio, mini, edge, ownerCli, webClient, laptopCli, mcp, syncAll } = cluster;

    const adaSess = person(studio, "ada", { zone: "core", role: "build", hub: "studio", state: "idle" });
    const benSess = person(mini, "ben", { zone: "core", role: "build", hub: "mini", state: "idle" });
    await syncAll();
    const ada = speaker(studio, adaSess);
    studio.tx(() => {
      if (!studio.tables.post.first("WHERE session=? AND zone='core'", "ben")) {
        studio.tables.post.add({ session: "ben", zone: "core", role: "build", state: "held", since: studio.now() });
      }
    });
    const ben = { ...benSess, person: "user", trust: "swarm" };
    await syncAll();

    const sse = webClient.openSse("/api/stream");
    t.after(() => sse.close());
    await sse.ready;

    // Concurrent writes from all 4 clients across all 3 hubs + member laptop
    const [cliMsg, webRes, lapMsg, mcpRes] = await Promise.all([
      command(ownerCli, ["say", "@ada @ben @cora @alice Kickoff from owner CLI", "--zone", "core", "--once", "kickoff-cli", "--json"]),
      webClient.post("/do/say", { key: "kickoff-web", args: { text: "@ada @ben @cora @alice Kickoff from web on mini", zone: "core" } }),
      laptopCli.do("say", { text: "@ada @ben @cora Kickoff from alice laptop", zone: "core" }, { once: "kickoff-laptop" }),
      mcp.callTool("say", { text: "Kickoff from MCP on edge", to: ["@ada", "@ben", "@alice"] })
    ]);

    assert.equal(webRes.status, 200, webRes.text);
    assert.ok(!mcpRes.error && !mcpRes.result?.isError, JSON.stringify(mcpRes));
    const cliId = JSON.parse(cliMsg).id;
    const webId = webRes.json.id;
    const lapId = lapMsg.id;
    assert.equal(new Set([cliId, webId, lapId]).size, 3, "concurrent cross-hub sends must allocate distinct IDs");

    // Idempotent --once replay returns the exact same ID; altered payload with same key rejected (409/again)
    const cliReplay = JSON.parse(await command(ownerCli, ["say", "@ada @ben @cora @alice Kickoff from owner CLI", "--zone", "core", "--once", "kickoff-cli", "--json"]));
    assert.equal(cliReplay.id, cliId);

    // Cross-hub threaded conversation: Web (mini) replies to CLI (studio), Laptop replies to Web
    const webReply = await webClient.post("/do/say", {
      key: "thread-r1",
      args: { text: "@ada @alice Thread reply from web on mini", zone: "core", re: cliId }
    });
    assert.equal(webReply.status, 200, webReply.text);
    const lapReply = await laptopCli.do("say", {
      text: "@ada @user Thread follow-up from alice laptop",
      zone: "core",
      re: webReply.json.id
    }, { once: "thread-r2" });
    await syncAll();
    const [cliThread, webThread, lapThread] = await Promise.all([
      ownerCli.read("thread", { n: cliId }),
      webClient.get(`/api/thread?n=${cliId}`),
      laptopCli.read("thread", { n: cliId })
    ]);
    assert.equal(webThread.status, 200, webThread.text);
    const expectedThreadIds = [cliId, webReply.json.id, lapReply.id];
    assert.deepEqual(cliThread.map(r => r.id), expectedThreadIds, "owner CLI sees full cross-hub thread");
    assert.deepEqual(webThread.json.map(r => r.id), expectedThreadIds, "web client on mini sees identical cross-hub thread");
    assert.deepEqual(lapThread.map(r => r.id), expectedThreadIds, "member laptop sees identical cross-hub thread");
    await assert.rejects(
      ownerCli.do("say", { text: "@ada Altered body", zone: "core" }, { once: "kickoff-cli" }),
      err => err.status === 409 || err.error === "again"
    );

    // Launch a cross-hub vote from ada (studio) addressed to 4 recipients across all 3 hubs + 2 human people (@user and @alice)
    const vote = await studio.do("send", {
      args: {
        type: "vote",
        zone: "core",
        text: "@user @ben @cora @alice Which parser do we ship?",
        set: ["options=small,fast"],
        recommend: "small",
        because: "same speed with half the code",
        due: "30m"
      }
    }, { ...ada, json: true });
    assert.ok(vote.id, "vote must be created");
    await syncAll();

    // Cross-hub delivery & read receipts (including owner's private human device end)
    arrived(studio, "user", [vote.id], "owner-private-phone");
    markRead(studio, "user", [vote.id], false, "owner-private-phone");
    arrived(mini, "ben", [vote.id], "ben-mini-end");
    markRead(mini, "ben", [vote.id], false, "ben-mini-end");
    arrived(edge, "cora", [vote.id], "cora-edge-end");
    markRead(edge, "cora", [vote.id], false, "cora-edge-end");
    await syncAll();

    // Concurrent cross-hub voting: ben switches fast -> small; user + ben + alice = 3/4 unbeatable majority -> auto-close!
    await mini.do("answer", { words: [String(vote.id), "prefer fast first"], options: { choice: "fast" } }, ben);
    await syncAll();
    await Promise.all([
      ownerCli.do("answer", { n: vote.id, text: "small is cleaner", choice: "small" }),
      mini.do("answer", { words: [String(vote.id), "switching to small"], options: { choice: "small" } }, ben),
      laptopCli.do("answer", { n: vote.id, text: "small from laptop", choice: "small" })
    ]);
    await syncAll();

    await waitFor(() => studio.tables.message.get(vote.id)?.state === "done", "vote settled on studio");
    await syncAll();

    for (const [name, hub] of Object.entries(cluster.hubs)) {
      const row = hub.tables.message.get(vote.id);
      assert.equal(row.state, "done", `vote should be done on ${name}`);
      assert.equal(row.result?.choice, "small", `vote choice should be small on ${name}`);
      const st = standing(hub, vote.id);
      assert.equal(st.length, 4, `4 recipients tracked on ${name}`);
      const byReader = new Map(st.map(r => [r.reader, r]));
      assert.equal(byReader.get("user").answered > 0, true);
      assert.equal(byReader.get("ben").answered > 0, true);
      assert.equal(byReader.get("alice").answered > 0, true);
      assert.ok(byReader.get("user").read > 0);

      // Zero gaps / duplicates in every replicated ledger stream (I1/I2: contiguous from snapshot floor to exact identical head+sum)
      for (const ledgerName of ["*1", "studio", "mini", "edge"]) {
        const seqs = hub.store.all("SELECT n FROM ledger WHERE name=? ORDER BY n", ledgerName).map(r => r.n);
        assert.equal(new Set(seqs).size, seqs.length, `no duplicate seq in ${ledgerName} on ${name}`);
        if (seqs.length) {
          for (let i = 1; i < seqs.length; i++) {
            assert.equal(seqs[i], seqs[i - 1] + 1, `contiguous seq in ${ledgerName} on ${name}`);
          }
          assert.equal(seqs.at(-1), hub.ledger.seq(ledgerName), `ledger tail matches head in ${ledgerName} on ${name}`);
        }
        assert.equal(hub.ledger.seq(ledgerName), studio.ledger.seq(ledgerName), `head seq matches studio for ${ledgerName} on ${name}`);
        assert.equal(hub.ledger.sumAt(ledgerName, hub.ledger.seq(ledgerName)), studio.ledger.sumAt(ledgerName, studio.ledger.seq(ledgerName)), `head hash matches studio for ${ledgerName} on ${name}`);
      }
    }

    const webVote = await webClient.get(`/api/message?n=${vote.id}`);
    assert.equal(webVote.status, 200, webVote.text);
    assert.equal(webVote.json.state, "done");
    assert.equal(webVote.json.result?.choice, "small");

    const laptopVote = await laptopCli.read("message", { n: vote.id });
    assert.equal(laptopVote.state, "done");
    assert.equal(laptopVote.result?.choice, "small");
    // B5.1: alice sees her own device end, sees user's read count, but NEVER sees user's private device end name!
    assert.doesNotMatch(JSON.stringify(laptopVote), /owner-private-phone/);
    const userStanding = laptopVote.who.find(r => r.reader === "user");
    assert.ok(userStanding?.read > 0, "user's read timestamp is visible");
    assert.equal(userStanding?.ends, undefined, "user's private human device end must be redacted for alice");

    const mcpVote = await mcp.readResource(`swarm://message/${vote.id}`);
    assert.ok(!mcpVote.error, JSON.stringify(mcpVote));
    assert.match(JSON.stringify(mcpVote.result), /small/);

    await waitFor(() => sse.frames.some(f => JSON.stringify(f.data ?? "").includes("Which parser do we ship?")), "SSE vote frame");
  });

  test("Dist-2: Cross-hub task DAG (parent/child/needs/makes), cycle rejection, claim contention, hand-in & 2-family verification", { timeout: 15000 }, async () => {
    const { studio, mini, edge, ownerCli, webClient, laptopCli, mcp, coraCaller, syncAll } = cluster;

    const builderASess = person(studio, "builder-a", { zone: "core", role: "build", model: "astra", hub: "studio", state: "idle" });
    const builderBSess = person(mini, "builder-b", { zone: "core", role: "build", model: "astra", hub: "mini", state: "idle" });
    const verF1aSess = person(mini, "ver-f1a", { zone: "core", role: "verify", model: "opus", hub: "mini", state: "idle" });
    const verF1bSess = person(edge, "ver-f1b", { zone: "core", role: "verify", model: "opus", hub: "edge", state: "idle" });
    const verF2Sess = person(edge, "ver-f2", { zone: "core", role: "verify", model: "neon", hub: "edge", state: "idle" });
    await syncAll();
    const agents = [
      ["builder-a", "build"], ["builder-b", "build"],
      ["ver-f1a", "verify"], ["ver-f1b", "verify"], ["ver-f2", "verify"]
    ];
    for (const [homeHub, z] of [[studio, "core"], [mini, "docs"], [edge, "ui"]]) {
      homeHub.tx(() => {
        for (const [name, role] of agents) {
          if (!homeHub.tables.post.first("WHERE session=? AND zone=?", name, z)) {
            homeHub.tables.post.add({ session: name, zone: z, role, state: "held", since: homeHub.now() });
          }
        }
      });
    }
    const builderA = { ...builderASess, person: "user", trust: "swarm" };
    const builderB = { ...builderBSess, person: "user", trust: "swarm" };
    const verifierF1a = { ...verF1aSess, person: "user", trust: "swarm" };
    const verifierF1b = { ...verF1bSess, person: "user", trust: "swarm" };
    const verifierF2 = { ...verF2Sess, person: "user", trust: "swarm" };
    await syncAll();

    // 1) Parent module + security-tagged child task in core (studio) producing "api-spec"
    const parent = await ownerCli.do("task.add", { title: "Unified release module", zone: "core" });
    const schema = await ownerCli.do("task.add", {
      title: "Security-critical schema",
      zone: "core",
      parent: parent.id,
      tags: ["security"],
      line: ["makes: api-spec"],
      done: ["audit: Security invariants verified across hubs"]
    });
    await syncAll();

    // 2) Cross-hub dependent in docs (mini) needing "api-spec" (made by schema on studio) and producing "docs-spec"
    const docsTaskRes = await webClient.post("/do/task.add", {
      key: "add-docs-dep",
      args: { title: "Document api-spec", zone: "docs", line: ["needs: api-spec", "makes: docs-spec"] }
    });
    assert.equal(docsTaskRes.status, 200, docsTaskRes.text);
    const docsTask = docsTaskRes.json;

    // 3) 3rd-hop cross-hub dependent in ui (edge) needing "docs-spec" (made by docsTask on mini)
    const uiTask = await laptopCli.do("task.add", {
      title: "Render api-spec in UI",
      zone: "ui",
      line: ["needs: docs-spec", "makes: ui-spec"]
    });
    await syncAll();

    await waitFor(() => {
      const e1 = mini.store.get("SELECT state FROM edge WHERE task=? AND needs=?", docsTask.id, schema.id);
      const e2 = edge.store.get("SELECT state FROM edge WHERE task=? AND needs=?", uiTask.id, docsTask.id);
      return e1?.state === "valid" && e2?.state === "valid";
    }, "cross-hub edge approval (studio <- mini <- edge)");
    await syncAll();

    assert.equal(mini.tables.task.get(docsTask.id).state, "waiting");
    assert.equal(edge.tables.task.get(uiTask.id).state, "waiting");

    // Cross-hub cycle detection: adding schema -> ui-spec (made by uiTask) would close studio -> edge -> mini -> studio cycle!
    let cycleRejected = false;
    try {
      await studio.do("task.set", { args: { id: schema.id, line: ["needs: ui-spec"] } });
    } catch (err) {
      assert.match(err.message, /wait for each other|circle|cycle/i);
      cycleRejected = true;
    }
    await syncAll();
    if (!cycleRejected) {
      await waitFor(() => !studio.store.get("SELECT 1 FROM edge WHERE task=? AND needs=?", schema.id, uiTask.id), "cyclic cross-hub edge refused");
    }
    for (const h of [studio, mini, edge]) {
      assert.equal(h.store.get("SELECT 1 FROM edge WHERE task=? AND needs=?", schema.id, uiTask.id), undefined);
    }

    // 4) Live claim contention across all 3 hubs on schema
    const races = await Promise.allSettled([
      studio.do("task.take", { words: [schema.id] }, builderA),
      mini.do("task.take", { words: [schema.id] }, builderB),
      edge.do("task.take", { words: [schema.id] }, coraCaller)
    ]);
    const winners = races.filter(r => r.status === "fulfilled");
    const losers = races.filter(r => r.status === "rejected");
    assert.equal(winners.length, 1, `exactly 1 claimant must win contention, got ${winners.length}: ${JSON.stringify(races)}`);
    assert.equal(losers.length, 2, "both losing claimants must be rejected");
    await syncAll();

    const winnerName = studio.tables.task.get(schema.id).owner;
    assert.ok(["builder-a", "builder-b", "cora"].includes(winnerName));
    for (const h of [studio, mini, edge]) {
      const row = h.tables.task.get(schema.id);
      assert.equal(row.state, "doing");
      assert.equal(row.owner, winnerName);
    }

    // 5) Winner hands in schema -> verify + pinned security proof
    const winnerHub = winnerName === "builder-a" ? studio : winnerName === "builder-b" ? mini : edge;
    const winnerCaller = winnerName === "builder-a" ? builderA : winnerName === "builder-b" ? builderB : coraCaller;
    await winnerHub.do("task.hand", { words: [schema.id, "Implemented unified schema"], options: { commit: "deadbeef01" } }, winnerCaller);
    await syncAll();

    const handedRow = studio.tables.task.get(schema.id);
    assert.equal(handedRow.state, "verify");
    const proofId = handedRow.spec?.proof;
    assert.ok(proofId, "hand-in must create pinned proof");

    // Author cannot self-verify
    assert.throws(() => studio.modules.check.invite(studio, proofId, { agent: winnerName, family: "anthropic" }));

    // Verifier 1 (family: anthropic, on mini) passes -> stays verify (2-family required!)
    const epoch1 = studio.tx(() => studio.modules.task.give(studio, { task: schema.id, what: "verify" }, { session: verifierF1a.name }));
    const inv1 = studio.tx(() => studio.modules.check.invite(studio, proofId, { agent: verifierF1a.name, family: "anthropic", epoch: epoch1 }));
    await syncAll();
    mini.tx(() => mini.tables.session.set(verifierF1a.name, { stepAt: inv1.at + 1, step: "checked schema" }));
    await syncAll();
    await mini.do("task.pass", { words: [schema.id, "Verified invariants from family 1"], options: { saw: ["result:1"] } }, verifierF1a);
    await syncAll();
    assert.equal(studio.tables.task.get(schema.id).state, "verify", "single family pass must NOT complete security task");
    assert.equal(studio.tables.proof.get(proofId).state, "asking");

    // Verifier 2 from SAME family (anthropic, on edge) MUST be rejected at invitation time by 2-family security policy (apart=["anthropic"])!
    const epoch1b = studio.tx(() => studio.modules.task.give(studio, { task: schema.id, what: "verify" }, { session: verifierF1b.name }));
    assert.throws(
      () => studio.tx(() => studio.modules.check.invite(studio, proofId, { agent: verifierF1b.name, family: "anthropic", epoch: epoch1b })),
      { status: 409, message: /invitation/i },
      "same-family second verifier must be rejected by 2-family security policy"
    );
    assert.equal(studio.tables.task.get(schema.id).state, "verify", "security task must stay in verify until a second family verifies");

    // Verifier 3 from SECOND family (google, on edge) passes -> converges to done & unblocks cross-hub docsTask on mini!
    const epoch2 = studio.tx(() => studio.modules.task.give(studio, { task: schema.id, what: "verify" }, { session: verifierF2.name }));
    const inv2 = studio.tx(() => studio.modules.check.invite(studio, proofId, { agent: verifierF2.name, family: "google", epoch: epoch2 }));
    await syncAll();
    edge.tx(() => edge.tables.session.set(verifierF2.name, { stepAt: inv2.at + 1, step: "independent family check" }));
    await syncAll();
    await edge.do("task.pass", { words: [schema.id, "Second family independently confirmed"], options: { saw: ["result:1"] } }, verifierF2);
    await syncAll();

    await waitFor(() =>
      studio.tables.task.get(schema.id).state === "done" &&
      mini.tables.task.get(docsTask.id).state === "ready",
      "schema done and cross-hub docsTask unblocked on mini"
    );
    await syncAll();

    for (const h of [studio, mini, edge]) {
      assert.equal(h.tables.task.get(schema.id).state, "done");
      assert.equal(h.tables.task.get(docsTask.id).state, "ready");
      assert.equal(h.tables.task.get(uiTask.id).state, "waiting");
    }
    const mcpShow = await mcp.callTool("task_show", { id: docsTask.id });
    assert.ok(!mcpShow.error && !mcpShow.result?.isError, JSON.stringify(mcpShow));
    assert.match(JSON.stringify(mcpShow.result), /ready/);
    const lapShow = await laptopCli.read("task", { id: docsTask.id });
    assert.equal(lapShow.state, "ready");
  });

  test("Dist-3: Concurrent multi-client artifact auto-merge & clash detection + byte-identical unified board projection", { timeout: 15000 }, async () => {
    const { studio, mini, edge, ownerCli, webClient, laptopCli, mcp, syncAll } = cluster;

    const baseLines = [
      "# Unified Architecture Spec",
      "line-2: alpha",
      "line-3: unchanged",
      "line-4: unchanged",
      "line-5: beta",
      "line-6: unchanged",
      "line-7: unchanged",
      "line-8: unchanged",
      "line-9: gamma"
    ];
    const v1Text = baseLines.join("\n") + "\n";

    const createdCore = await ownerCli.do("write", { where: "core:/specs/unified.md", text: v1Text, why: "initial spec" });
    const createdDocs = await webClient.post("/do/write", {
      key: "docs-v1",
      args: { where: "docs:/guides/arch.md", text: "Docs v1\nkeep\nfooter\n", why: "initial docs" }
    });
    assert.equal(createdDocs.status, 200, createdDocs.text);
    await syncAll();

    // Writing without reading first MUST fail with 409 clash / not-read!
    await assert.rejects(
      laptopCli.do("write", { where: "core:/specs/unified.md", text: "blind overwrite\n", why: "blind" }),
      err => err.status === 409 || /read/i.test(err.message)
    );

    // All 4 clients read v1 cleanly
    const [rCli, rWeb, rLap, rMcp] = await Promise.all([
      ownerCli.read("artifact", { what: ["core:/specs/unified.md"] }),
      webClient.get("/api/artifact?what=core:/specs/unified.md"),
      laptopCli.read("artifact", { what: ["core:/specs/unified.md"] }),
      mcp.callTool("read", { what: ["core:/specs/unified.md"] })
    ]);
    assert.equal(rCli.version, 1);
    assert.equal(rWeb.json.version, 1);
    assert.equal(rLap.version, 1);
    assert.ok(!rMcp.error && !rMcp.result?.isError);

    // 1) Deterministic 3-way auto-merge across hubs from 3 non-overlapping edits based on v1
    const editA = baseLines.with(1, "line-2: alpha-from-cli").join("\n") + "\n";
    const editB = baseLines.with(4, "line-5: beta-from-laptop").join("\n") + "\n";
    const editC = baseLines.with(8, "line-9: gamma-from-mcp").join("\n") + "\n";

    const w1 = await ownerCli.do("write", { where: "core:/specs/unified.md", base: [1], text: editA, why: "cli edits line 2" });
    assert.equal(w1.state, "head");
    await syncAll();

    const w2 = await laptopCli.do("write", { where: "core:/specs/unified.md", base: [1], text: editB, why: "laptop edits line 5" });
    assert.equal(w2.state, "head", "auto-merge must produce a new merged head version");
    assert.equal(w2.version, 4, "raw edit saved as v3 (taken) and merged result as v4 (head)");
    await syncAll();
    const v3 = studio.store.get("SELECT state, by, went FROM version WHERE entry=? AND n=3", createdCore.id);
    const v4 = studio.store.get("SELECT state, by, base, other, why FROM version WHERE entry=? AND n=4", createdCore.id);
    assert.equal(v3.state, "taken");
    assert.equal(v3.by, "alice");
    assert.equal(v3.went, 4);
    assert.equal(v4.state, "head");
    assert.equal(v4.other, 3);
    assert.equal(v4.why, "merged");

    const w3 = await mcp.callTool("swarm", {
      line: 'write core:/specs/unified.md - "mcp edits line 9" --base 1',
      input: editC
    });
    assert.ok(!w3.error && !w3.result?.isError, JSON.stringify(w3));
    await syncAll();

    const expectedMerged = baseLines
      .with(1, "line-2: alpha-from-cli")
      .with(4, "line-5: beta-from-laptop")
      .with(8, "line-9: gamma-from-mcp")
      .join("\n") + "\n";

    const mergedRead = await ownerCli.read("artifact", { what: ["core:/specs/unified.md"] });
    assert.equal(mergedRead.text, expectedMerged, "auto-merged head must contain all 3 disjoint edits");
    const headBeforeClash = mergedRead.version;

    // 2) Deterministic clash detection: Web (mini) and Member Laptop both read headBeforeClash and edit line 3 differently!
    await Promise.all([
      webClient.get("/api/artifact?what=core:/specs/unified.md"),
      laptopCli.read("artifact", { what: ["core:/specs/unified.md"] })
    ]);
    const clashWebText = expectedMerged.replace("line-3: unchanged", "line-3: web-version");
    const clashLapText = expectedMerged.replace("line-3: unchanged", "line-3: laptop-version");

    const webHead = await webClient.post("/do/write", {
      key: "clash-web",
      args: { where: "core:/specs/unified.md", base: [headBeforeClash], text: clashWebText, why: "web edits line 3" }
    });
    assert.equal(webHead.status, 200, webHead.text);
    const webHeadData = webHead.json.data ?? webHead.json;
    assert.equal(webHeadData.state, "head", webHead.text);
    assert.equal(webHead.json.kept, 2, "cross-hub owner write from mini to studio must report durable kept=2 receipt");
    assert.equal(webHead.json.at?.[0], "studio", "routed write must commit on zone home studio");
    await syncAll();

    const lapBeside = await laptopCli.do("write", {
      where: "core:/specs/unified.md",
      base: [headBeforeClash],
      text: clashLapText,
      why: "laptop conflicting edit on line 3"
    });
    assert.equal(lapBeside.state, "beside", "same-line conflicting edit must land beside without overwriting head");
    assert.equal(lapBeside.cause, "clash");
    await syncAll();

    for (const h of [studio, mini, edge]) {
      const art = h.tables.artifact.get(createdCore.id);
      assert.equal(art.beside, 1);
      assert.equal(art.version, webHeadData.version);
    }

    // Clash author (alice on laptop) resolves explicitly with --base covering both head and beside versions
    const resolvedText = expectedMerged.replace("line-3: unchanged", "line-3: web+laptop resolved");
    await assert.rejects(
      ownerCli.do("write", {
        where: "core:/specs/unified.md",
        base: [webHeadData.version, lapBeside.version],
        text: resolvedText,
        why: "non-author premature settle"
      }),
      /settle|30 minutes|author|head/i,
      "non-author must not settle another author's fresh clash immediately"
    );
    const resolved = await laptopCli.do("write", {
      where: "core:/specs/unified.md",
      base: [webHeadData.version, lapBeside.version],
      text: resolvedText,
      why: "resolve line-3 clash"
    });
    assert.equal(resolved.state, "head");
    await syncAll();

    // 3) Byte-identical unified board projection (Message + Task + Artifact boards!) across ALL 3 hubs AND ALL 4 clients!
    const chkStudio = await studio.do("link.check", { args: {} });
    const chkMini = await mini.do("link.check", { args: {} });
    for (const row of chkStudio.rows.filter(r => r.id !== "studio")) {
      assert.equal(row.compared?.equal, true, `studio vs ${row.id} digest mismatch: ${JSON.stringify(row.compared)}`);
    }
    for (const row of chkMini.rows.filter(r => r.id !== "mini")) {
      assert.equal(row.compared?.equal, true, `mini vs ${row.id} digest mismatch: ${JSON.stringify(row.compared)}`);
    }

    const zones = ["core", "docs", "ui"];
    const projStudio = projectHubBoard(studio, zones);
    const projMini = projectHubBoard(mini, zones);
    const projEdge = projectHubBoard(edge, zones);
    assert.ok(projStudio.messages.length >= 5, "unified projection includes message board");
    assert.ok(projStudio.tasks.length >= 4, "unified projection includes task board");
    assert.ok(projStudio.artifacts.length >= 2, "unified projection includes artifact library");
    assert.equal(canonicalHash(projStudio), canonicalHash(projMini), "studio and mini unified projections must be byte-identical");
    assert.equal(canonicalHash(projStudio), canonicalHash(projEdge), "studio and edge unified projections must be byte-identical");

    // Cross-check all 4 clients project identical unified board across Messages, Tasks, and Artifacts!
    const [cliTasks, webTasks, lapTasks, cliArts, webArts, lapArts, cliMsgs, webMsgs, lapMsgs] = await Promise.all([
      ownerCli.read("tasks", { state: ["waiting", "ready", "doing", "verify", "done"] }),
      webClient.get("/api/tasks?state=waiting,ready,doing,verify,done"),
      laptopCli.read("tasks", { state: ["waiting", "ready", "doing", "verify", "done"] }),
      ownerCli.read("artifacts", {}),
      webClient.get("/api/artifacts"),
      laptopCli.read("artifacts", {}),
      ownerCli.read("messages", { zone: "core" }),
      webClient.get("/api/messages?zone=core"),
      laptopCli.read("messages", { zone: "core" })
    ]);
    assert.equal(webTasks.status, 200, webTasks.text);
    assert.equal(webArts.status, 200, webArts.text);
    assert.equal(webMsgs.status, 200, webMsgs.text);
    const listOf = v => Array.isArray(v) ? v : (v?.rows ?? v?.messages ?? []);
    const normTasks = v => listOf(v).filter(r => zones.includes(r.zone)).map(r => [r.id, r.zone, r.state, r.owner ?? null]).sort();
    const normArts = v => listOf(v).filter(r => zones.includes(r.zone)).map(r => [r.id, r.path, r.version, r.beside ?? 0]).sort();
    const normMsgs = v => listOf(v).map(r => [r.id, r.type ?? r.kind, r.state, r.result?.choice ?? null]).sort((a, b) => a[0] - b[0]);
    assert.ok(normTasks(cliTasks).length >= 4);
    assert.ok(normArts(cliArts).length >= 2);
    assert.ok(normMsgs(cliMsgs).length >= 5);
    assert.deepEqual(normTasks(webTasks.json), normTasks(cliTasks), "Web client task board matches Owner CLI");
    assert.deepEqual(normTasks(lapTasks), normTasks(cliTasks), "Member laptop task board matches Owner CLI");
    assert.deepEqual(normArts(webArts.json), normArts(cliArts), "Web client artifact library matches Owner CLI");
    assert.deepEqual(normArts(lapArts), normArts(cliArts), "Member laptop artifact library matches Owner CLI");
    assert.deepEqual(normMsgs(webMsgs.json), normMsgs(cliMsgs), "Web client message board matches Owner CLI");
    assert.deepEqual(normMsgs(lapMsgs), normMsgs(cliMsgs), "Member laptop message board matches Owner CLI");

    // Cross-check all 4 clients read byte-identical final artifact text & version
    const [c1, c2, c3, c4] = await Promise.all([
      ownerCli.read("artifact", { what: ["core:/specs/unified.md"] }),
      webClient.get("/api/artifact?what=core:/specs/unified.md"),
      laptopCli.read("artifact", { what: ["core:/specs/unified.md"] }),
      mcp.callTool("read", { what: ["core:/specs/unified.md"] })
    ]);
    assert.equal(c1.text, resolvedText);
    assert.equal(c2.json.text, resolvedText);
    assert.equal(c3.text, resolvedText);
    assert.equal(c1.version, c2.json.version);
    assert.equal(c1.version, c3.version);
    assert.equal(c4.result.content[0].text, resolvedText, "MCP client must read byte-identical resolved artifact text");
    assert.deepEqual(studio.tables.trouble.all(), [], "studio troubles");
    assert.deepEqual(mini.tables.trouble.all(), [], "mini troubles");
    assert.deepEqual(edge.tables.trouble.all(), [], "edge troubles");
  });

  test("Dist-4: Isolated zone strict non-leakage across replicated ledgers, HTTP/SSE streams, search, MCP, and member clients", { timeout: 15000 }, async t => {
    const { studio, mini, edge, ownerCli, aliceWeb, laptopCli, mcp, syncAll } = cluster;

    const CANARY = "CANARY_ISOLATED_9821_ZYX";
    await ownerCli.do("zone.open", { id: "secret", title: "Secret Vault", isolated: true });
    await syncAll();

    // Open restricted SSE stream for member alice on Hub B (mini) BEFORE writing to isolated zone on Hub A (studio)
    const aliceSse = aliceWeb.openSse("/api/stream");
    t.after(() => aliceSse.close());
    await aliceSse.ready;
    const framesBefore = aliceSse.frames.length;

    const secMsg = await ownerCli.do("say", { text: `@me ${CANARY} private note`, zone: "secret" });
    const secTask = await ownerCli.do("task.add", { title: `${CANARY} secret task`, zone: "secret" });
    const secArt = await ownerCli.do("write", { where: "secret:/vault.md", text: `# Classified\n${CANARY}\n`, why: "vault doc" });
    await syncAll();

    // Confirm full-copy peers replicated the isolated zone for owner
    for (const h of [studio, mini, edge]) {
      assert.equal(h.tables.zone.get("secret")?.isolated, 1);
      assert.ok(h.tables.task.get(secTask.id));
      assert.ok(h.tables.artifact.get(secArt.id));
    }

    await new Promise(r => setTimeout(r, 300));
    assert.equal(
      aliceSse.frames.length,
      framesBefore,
      `restricted SSE stream on mini must emit ZERO frames for isolated writes; got: ${JSON.stringify(aliceSse.frames.slice(framesBefore))}`
    );

    // Member Laptop client: zero leakage in list, boot, search, and direct lookup (404 identical to nonexistent)
    const lapZones = await laptopCli.do("zone.list", {});
    assert.equal(lapZones.some(z => z.id === "secret"), false, "isolated zone must not appear in member zone.list");
    const lapBoot = await laptopCli.read("boot");
    assert.doesNotMatch(JSON.stringify(lapBoot), new RegExp(CANARY + '|"secret"'));
    const lapFind = await laptopCli.read("find", { words: [CANARY] });
    assert.equal(lapFind.rows?.length ?? 0, 0, "member search must return 0 matches for isolated canary");
    await assert.rejects(laptopCli.read("task", { id: secTask.id }), err => err.status === 404);
    await assert.rejects(laptopCli.read("message", { n: secMsg.id }), err => err.status === 404);
    await assert.rejects(laptopCli.read("artifact", { what: ["secret:/vault.md"] }), err => err.status === 404);

    // Member Web client on Hub B (mini): search, tasks, messages, artifacts all leak 0 items
    const webFind = await aliceWeb.get(`/api/find?words=${encodeURIComponent(CANARY)}`);
    assert.equal(webFind.status, 200);
    assert.equal(webFind.json.rows?.length ?? 0, 0);
    const webTask = await aliceWeb.get(`/api/task?id=${encodeURIComponent(secTask.id)}`);
    assert.equal(webTask.status, 404);
    const webMsg = await aliceWeb.get(`/api/message?n=${secMsg.id}`);
    assert.equal(webMsg.status, 404);
    const webArt = await aliceWeb.get("/api/artifact?what=secret:/vault.md");
    assert.equal(webArt.status, 404);

    // MCP Agent client on Hub C (edge, holding posts only in core/docs/ui): zero leakage via tools or resources
    const mcpFind = await mcp.callTool("find", { words: [CANARY] });
    assert.doesNotMatch(JSON.stringify(mcpFind), new RegExp(CANARY));
    const mcpTask = await mcp.callTool("task_show", { id: secTask.id });
    assert.ok(mcpTask.error || mcpTask.result?.isError, "MCP agent must not read isolated task");
    assert.doesNotMatch(JSON.stringify(mcpTask), new RegExp(CANARY));
    const mcpRes = await mcp.readResource(`swarm://task/${secTask.id}`);
    assert.ok(mcpRes.error, "MCP resource for isolated task must fail");

    // Cross-zone contamination blocked: cannot copy isolated artifact into open zone without file.release
    await assert.rejects(
      ownerCli.do("write", { where: "core:/leaked.md", copy: "secret:/vault.md", why: "try leak" }),
      /isolated|release/i
    );
    // Cannot address isolated zone and open zone together in a single message
    await assert.rejects(
      ownerCli.do("say", { text: "@secret @core Mixed broadcast", zone: "secret" }),
      /isolated|outside|separate/i
    );
  });
});
