import { createServer } from "node:http";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import net from "node:net";
import fs from "node:fs/promises";
import path from "node:path";
import { variable } from "./secret.mjs";
import { wall } from "./walls.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const privateNet = new net.BlockList();
for (const cidr of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
  "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]) {
  const [address, prefix] = cidr.split("/");
  privateNet.addSubnet(address, +prefix, net.isIPv6(address) ? "ipv6" : "ipv4");
}
const publicIP = address => net.isIPv4(address) ? !privateNet.check(address)
  : net.isIPv6(address) && /^[23]/.test(address) && !privateNet.check(address, "ipv6");

export async function proxy(sources, { socket, lookup: resolve = lookup, connect = net.connect } = {}) {
  const names = new Set(sources), active = new Set();
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (_, res) => res.writeHead(403).end());
  const track = s => {
    active.add(s);
    s.once("close", () => active.delete(s));
    s.setTimeout(30000, () => s.destroy());
    s.on("error", () => s.destroy());
    return s;
  };
  let used = false;
  server.on("connection", socket => { used = true; track(socket); });
  server.on("connect", async ({ url }, client, head) => {
    const refuse = () => client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const host = /^([a-z0-9.-]+):443$/i.exec(url)?.[1].toLowerCase();
    if (!host || !names.has(host) || net.isIP(host)) return refuse();
    try {
      const answers = await resolve(host, { all: true });
      if (client.destroyed || !server.listening) return;
      if (!answers.length || !answers.every(row => publicIP(row.address))) return refuse();
      // Use the checked address, not a second DNS lookup at connect time.
      const peer = track(connect({ host: answers[0].address, port: 443 }));
      client.once("close", () => peer.destroy());
      peer.once("close", () => client.destroy());
      await once(peer, "connect");
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) peer.write(head);
      peer.pipe(client).pipe(peer);
    } catch { refuse(); }
  });
  server.listen(socket ?? { host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  return {
    get listening() { return server.listening; },
    get used() { return used; },
    port: server.address().port,
    async close() {
      if (!server.listening) return;
      const ended = once(server, "close");
      server.close();
      for (const s of active) s.destroy();
      await ended;
    }
  };
}

function relay() {
  const net = require("node:net"), { spawn } = require("node:child_process");
  const [socket, exe, ...args] = process.argv.slice(1);
  const server = net.createServer(client => {
    const other = net.connect(socket);
    client.on("error", () => other.destroy());
    other.on("error", () => client.destroy());
    client.pipe(other).pipe(client);
  });
  server.listen(0, "127.0.0.1", () => {
    const url = "http://127.0.0.1:" + server.address().port;
    const env = { ...process.env, HTTPS_PROXY: url, https_proxy: url };
    const child = spawn(exe, args, { stdio: "inherit", env });
    child.once("exit", code => process.exit(code ?? 1));
  });
}

export async function allowedHosts(hosts, dir, image) {
  if (!Array.isArray(hosts) || !hosts.length) return;
  const native = process.platform === "darwin" && !image;
  const socket = native ? undefined : path.join(dir, "proxy-" + randomUUID().slice(0, 8));
  const server = await proxy(hosts, { socket });
  const url = "http://127.0.0.1:" + server.port;
  return {
    get used() { return server.used; },
    access: { relay: socket, proxyPort: server.port },
    apply(place) {
      if (native) Object.assign(place.vars, { HTTPS_PROXY: url, https_proxy: url });
      else {
        const wrap = place.wrap;
        place.wrap = (argv, vars) => wrap([image ? "node" : process.execPath, "-e", "(" + relay + ")()", "--", socket, ...argv], vars);
      }
    },
    close: server.close
  };
}

function wake(hub, signal, id) {
  const done = Promise.withResolvers();
  const stop = () => done.reject(signal.reason);
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  hub.later(id, 200, done.resolve);
  return done.promise.finally(() => { hub.later(id); signal.removeEventListener("abort", stop); });
}

export async function servicePlans({ launch, ports }, env, limits, network) {
  const list = Object.entries(env.services ?? {});
  const plans = [];
  if (!list.length) return plans;
  if (env.net !== "local") throw Error("services require local networking");
  if (list.length > 20 || ports.length < 10 + list.length) throw Error("not enough service ports");
  if (!env.image && process.platform !== "darwin") throw Error("local services need a shared private container network");
  for (const [name, def] of list) {
    if (!/^[a-z][a-z0-9_]*$/.test(name) || !def.ready || !def.command && !def.image) throw Error("invalid service");
    for (const key of Object.keys(def.vars ?? {})) variable(key);
    const data = path.join(launch.folder, "data-" + name);
    await fs.mkdir(data);
    const image = env.image && (def.image ?? env.image);
    if (!image && !def.command) throw Error("a service needs a private image network or a local command");
    const container = image && launch.intent("container");
    const boundary = await wall({ ...launch.needs, ...limits, place: data, denyRead: [path.dirname(launch.folder)], image, name: container, network, ports, net: "local" });
    if (image) await promisify(execFile)("docker", ["image", "inspect", "--format", "{{.Id}}", image], { timeout: 5000 });
    const internal = image && def.image;
    const port = internal ? def.port : ports[10 + plans.length];
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error("invalid service port");
    plans.push({ name, def, boundary, container, data, port: String(port), internal });
  }
  return plans;
}

export async function services(hub, spec, env, place, plans) {
  const { launch } = spec;
  for (const { name, def, boundary, container, data, port, internal } of plans ?? await servicePlans(spec, env)) {
    const deadline = "ready/" + randomUUID(), retry = deadline + "/retry";
    const controller = new AbortController(), ready = new AbortController();
    const signal = AbortSignal.any([controller.signal, launch.signal]);
    const prefix = "SWARM_" + name.toUpperCase() + "_";
    const vars = { ...place.vars, ...def.vars, HOME: data, TMP: data, TMPDIR: data, PORT: port, DATA: data };
    const service = { ...boundary, cwd: data, vars };
    const probe = container ? { ...service, wrap: argv => ["docker", "exec", container, ...argv] } : service;
    const command = internal ? [] : ["/bin/sh", "-c", def.command];
    const host = container ?? "127.0.0.1";
    let lines = "";
    const output = (_, data) => { lines = (lines + data.toString()).slice(-60000).split("\n").slice(-50).join("\n"); };
    const run = launch.exec(service, command, { signal, output }).then(() => {
      controller.abort(Error("service stopped: " + name));
    }, error => controller.abort(error));
    launch.onClose(async () => { controller.abort(); await run; });
    const checking = AbortSignal.any([signal, ready.signal]);
    hub.later(deadline, 30000, () => ready.abort(Error("service not ready: " + name)));
    try {
      while (true) {
        checking.throwIfAborted();
        const reply = await launch.exec(probe, ["/bin/sh", "-c", def.ready], { signal: checking, output });
        checking.throwIfAborted();
        if (reply.code === 0) break;
        await wake(hub, checking, retry);
      }
    } catch (error) {
      controller.abort();
      await run;
      throw Object.assign(error, { lines });
    } finally { hub.later(deadline); }
    Object.assign(place.vars, { [prefix + "PORT"]: port, [prefix + "HOST"]: host });
    controller.signal.addEventListener("abort", () => {
      if (!launch.signal.aborted && controller.signal.reason?.name !== "AbortError") launch.fail(controller.signal.reason);
    }, { once: true });
  }
}
