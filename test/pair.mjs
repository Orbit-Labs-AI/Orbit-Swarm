import { fork } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../surface/client.mjs";

async function serve() {
  const request = once(process, "message");
  const { begin } = await import("../core/main.mjs");
  const { DB, ROOT, SOCKET } = await import("../core/paths.mjs");
  const [{ invite }] = await request;
  if (invite) {
    const { joinServer } = await import("../surface/join.mjs");
    await joinServer(DB, { code: invite, store: "file" });
  }
  const { hub, page, end } = await begin({ port: 0 });
  const stop = async () => { await end(); process.exit(0); };
  if (!process.connected) return stop();
  process.once("disconnect", stop);
  process.on("message", ({ crash, name, value, lead, zone }) => {
    if (crash) {
      const offer = hub.ledger.offer.bind(hub.ledger);
      hub.ledger.offer = (raw, options) => {
        if (options?.commit && JSON.parse(raw).rows.some(([table]) => table === "group_setting")) process.kill(process.pid, "SIGKILL");
        return offer(raw, options);
      };
      return process.send("armed");
    }
    const helm = hub.live.helm, receive = helm.receive;
    let done = false;
    const check = () => {
      if (done || (zone ? !hub.tables.zone.get(zone) : hub.setting(name) !== value) || lead && helm.lead() !== lead) return;
      done = true;
      off();
      helm.receive = receive;
      process.send("applied");
    };
    if (lead) helm.receive = async function (...args) {
      const response = await receive.apply(this, args);
      check();
      return response;
    };
    const off = hub.listen(() => setImmediate(check));
    check();
  });
  process.send({ root: ROOT, door: SOCKET, port: page.server.address().port });
}

async function roughLine(resources, port) {
  const host = "127.0.0.1", sockets = new Set();
  let seed = 0x62e9;
  const random = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  function send(from, to) {
    const queue = [];
    let timer, pending = 0;
    function flush() {
      timer = null;
      if (to.destroyed || to.writableNeedDrain) return;
      while (queue.length) {
        const { due, part } = queue[0], delay = due - performance.now();
        if (delay > 0) {
          timer = setTimeout(flush, Math.ceil(delay));
          return;
        }
        queue.shift();
        pending -= part.length;
        if (pending < 262144) from.resume();
        if (!to.write(part)) return;
      }
      if (from.readableEnded) to.end();
    }
    from.on("data", bytes => {
      const now = performance.now();
      for (let i = 0; i < bytes.length;) {
        const part = bytes.subarray(i, i + 1 + random(1400));
        queue.push({ due: now + 5 + random(36), part });
        i += part.length;
      }
      pending += bytes.length;
      if (pending >= 262144) from.pause();
      if (!timer) flush();
    });
    to.on("drain", flush);
    from.on("end", () => { if (!queue.length) to.end(); });
    from.once("error", () => to.destroy());
    from.once("close", () => {
      sockets.delete(from);
      clearTimeout(timer);
      to.destroy();
    });
  }
  const server = createServer({ allowHalfOpen: true }, outside => {
    const inside = createConnection({ host, port: port(), allowHalfOpen: true });
    for (const socket of [inside, outside]) sockets.add(socket.setNoDelay());
    send(outside, inside);
    send(inside, outside);
  });
  server.listen(0, host);
  await once(server, "listening");
  resources.defer(() => new Promise(resolve => {
    for (const s of sockets) s.destroy();
    server.close(resolve);
  }));
  return host + ":" + server.address().port;
}

export async function pair(port = 0, { three = false, elected = three, line, demo = false, reverse = false } = {}) {
  if (line && line !== "rough") throw Error("Use --line rough to simulate a fragmented connection.");
  const names = three ? ["main", "spare", "third"] : ["main", "spare"];
  if (!Number.isInteger(port) || port < 0 || port + names.length > 65535) throw Error("Choose enough consecutive ports for the hubs and laptop.");
  const root = mkdtempSync(join(tmpdir(), "pair-"));
  const resources = new AsyncDisposableStack();
  resources.defer(() => rmSync(root, { recursive: true, force: true }));
  async function machine(name, offset, invite) {
    const home = join(root, name);
    const child = fork(import.meta.filename, ["--hub"], {
      env: { PATH: process.env.PATH, HOME: home, MCP_POOL_HOME: join(home, "pool"), SWARM_HOME: home,
        SWARM_ROOT: home, SWARM_PORT: String(port && port + offset),
        ...(demo && { SWARM_DEMO: "1" }),
        ...(line && { TZ: offset ? "UTC" : "Asia/Kolkata" }) },
      execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"]
    });
    const exit = once(child, "exit");
    resources.defer(async () => {
      if (child.connected) child.disconnect();
      const deadline = setTimeout(() => child.kill("SIGKILL"), 3000);
      try { await exit; } finally { clearTimeout(deadline); }
    });
    child.send({ invite });
    const [info] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(7000) }),
      exit.then(() => { throw Error(name + " stopped during setup."); })
    ]);
    const client = resources.use(await connect({ door: info.door, timeout: 5000 }));
    async function expect(request, reply, signal) {
      const received = once(child, "message", { signal });
      child.send(request);
      if ((await received)[0] !== reply) throw Error("Unexpected hub response.");
    }
    return { ...info, client, child, restart: () => machine(name, offset),
      armCrash: () => expect({ crash: true }, "armed", AbortSignal.timeout(3000)),
      visible: zone => expect({ zone }, "applied", AbortSignal.timeout(4000)),
      applied: (name, value, signal, lead) => expect({ name, value, lead }, "applied", signal) };
  }
  try {
    const peers = {}, hosts = [];
    const bootOrder = reverse ? [...names.keys()].reverse() : [...names.keys()];
    for (const i of bootOrder) {
      const id = "abc"[i];
      peers[id] = await machine(id, i);
    }
    for (const [i, name] of names.entries()) {
      const id = "abc"[i], node = peers[id];
      const { say } = await node.client.do("link.init", { name, lead: names[0], port: 0 });
      const [host, at] = say.split(" ");
      for (const remote of hosts) {
        await remote.client.do("link.add", { host });
        const at = line ? await roughLine(resources, () => Number(new URL("tls://" + remote.at).port)) : remote.at;
        await node.client.do("link.add", { host: remote.host, at });
      }
      hosts.push({ host, at, client: node.client });
    }
    const { a } = peers;
    await a.client.do("zone.open", { id: "core", title: "Core" });
    await Promise.all(Object.values(peers).map(peer => peer.visible("core")));
    let publicPort;
    const address = line ? await roughLine(resources, () => publicPort) : "127.0.0.1:0";
    await a.client.do("public.on", { url: "tls://" + address, port: 0 });
    publicPort = (await a.client.read("public")).port;
    const { code } = await a.client.do("member.invite", { name: "reader", zone: ["core"], right: "work" });
    peers.laptop = await machine("m", names.length, code);
    if (elected) {
      for (const hub of names.slice(1)) await a.client.do("lead.vote", { hub });
      await a.client.do("lead.mode", { how: "elected" });
    }
    return { ...peers, close: () => resources.disposeAsync() };
  } catch (error) {
    await resources.disposeAsync();
    throw error;
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--hub") await serve();
  else {
    const stopped = Promise.withResolvers();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, stopped.resolve);
    const three = process.argv.includes("--three");
    const args = process.argv.slice(2), at = args.indexOf("--line");
    const line = at < 0 ? undefined : args.splice(at, 2)[1] ?? "";
    const peers = await pair(Number(args.find(arg => arg !== "--three") ?? 0), { three, line });
    try {
      for (const name of Object.keys(peers).filter(key => key !== "close")) {
        const { root, door, port } = peers[name];
        console.log(name + ": SWARM_ROOT=" + root + " SWARM_DOOR=" + door + " SWARM_PORT=" + port);
      }
      await stopped.promise;
    } finally { await peers.close(); }
  }
}
