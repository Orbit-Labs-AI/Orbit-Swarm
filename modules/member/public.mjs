import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { BlockList, isIP } from "node:net";
import path from "node:path";
import { entrance } from "../../core/entrance.mjs";
import { identity, lineAddress } from "../../core/link.mjs";
import { STATE, WEB } from "../../core/paths.mjs";
import { isAccessReviewPending } from "../../core/restore.mjs";
import { fail } from "../../core/rights.mjs";
import { missing } from "../../core/transfer.mjs";
import { acceptMember } from "./line.mjs";

const timer = "public entrance";
const proxyNet = new BlockList();
for (const cidr of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7", "fe80::/10"
]) {
  const [address, prefix] = cidr.split("/");
  proxyNet.addSubnet(address, +prefix, isIP(address) === 6 ? "ipv6" : "ipv4");
}
function isProxyHop(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  const addr = mapped ?? ip;
  const family = isIP(addr);
  return family ? proxyNet.check(addr, family === 6 ? "ipv6" : "ipv4") : false;
}
export function visitorIp(value, header) {
  const raw = Array.isArray(value) ? value.join(",") : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (header !== "x-forwarded-for") return isIP(trimmed) ? trimmed : undefined;
  const ips = trimmed.split(",").map(s => s.trim()).filter(s => isIP(s));
  if (!ips.length) return undefined;
  for (let i = ips.length - 1; i >= 0; i--) {
    if (!isProxyHop(ips[i])) return ips[i];
  }
  return ips[0];
}
const pending = hub => isAccessReviewPending(hub.store.file === ":memory:" ? STATE : path.dirname(hub.store.file));

function policy(hub, args) {
  let address;
  try { address = lineAddress(args.url); }
  catch { throw fail(400, "use tls://HOST:PORT or wss://HOST/line"); }
  const port = args.port ?? (address.protocol === "tls:" ? Number(address.port) : 4725);
  const { bind, ends: until, pages = false, guests = false } = args;
  const header = args["from-header"]?.toLowerCase();
  if (!isIP(bind) || port < 0 || port > 65535 || until != null && until <= hub.now())
    throw fail(400, "choose a local address, a valid port and a future deadline");
  if ((pages || guests || header) && address.protocol !== "wss:")
    throw fail(400, "use a secure WebSocket front for browser access");
  if (header != null && (!["127.0.0.1", "::1"].includes(bind) || !/^[a-z][a-z0-9-]{0,63}$/.test(header)))
    throw fail(400, "trust a visitor header only behind a loopback front");
  return { address: address.href, bind, port, pages, guests, until, header };
}

function endpoint(hub) {
  const front = hub.live.public;
  return front && (front.until == null || front.until > hub.now()) ? front.at?.[0] : undefined;
}

export function joinEntrances(hub) {
  hub.peer?.handle("member.entrance", (_, from) => {
    if (!hub.peer.copies().includes(from)) throw fail(403, "this entrance is closed");
    return endpoint(hub) ?? null;
  });
}

export async function destination(hub, _args, caller) {
  const own = endpoint(hub);
  if (own) return own;
  if (hub.peer) {
    const peers = hub.peer.ids().filter(id => hub.peer.copies().includes(id));
    const answers = await Promise.allSettled(peers.map(id => hub.peer.request(id, "member.entrance", {}, 2000)));
    const live = answers.find(reply => reply.status === "fulfilled" && reply.value);
    if (live) return live.value;
    if (answers.some(reply => reply.status === "rejected")) throw fail(503, "A server could not confirm its entrance. Try again when it is connected.");
  }
  throw fail(409, caller.lang === "zh" ? "还没有可用的入口。请让主人先用 swarm public on 打开入口。" :
    "There is no open entrance. Ask the owner to open one with swarm public on first.");
}

export function showPublic(hub) {
  return hub.live.public ?? { open: false };
}

async function open(hub, row, caller, reusePort) {
  if (hub.live.public || hub.live.openingPublic) throw fail(409, "close the existing public entrance first");
  if (pending(hub) || hub.live.node || hub.peer?.own?.witness) throw fail(403, "review access on the server before opening this entrance");
  const { own, policy: config } = row;
  const { bind, port, pages, guests, until, header } = config, address = lineAddress(config.address);
  hub.live.openingPublic = true;
  let service, web, current;
  const enabled = () => !!current && hub.live.public === current && !hub.closing && (until == null || until > hub.now());
  async function close() {
    if (current && hub.live.public === current) {
      delete hub.live.public;
      delete hub.live.closePublic;
      if (!hub.closing) hub.at(timer);
    }
    await web?.shut();
    if (hub.live.memberLines?.size) {
      for (const line of [...hub.live.memberLines.values()]) line.socket?.destroy();
    }
    service?.closeAllConnections();
    if (service?.listening) await new Promise(resolve => service.close(resolve));
  }
  try {
    const { pageServer, Program } = await import("../../core/http.mjs");
    web = pageServer(hub, { program: new Program(WEB), owner: false, host: address.host, pages, guests });
    const { board, life, incarnation } = hub.peer?.own?.generation ?? row;
    const details = { server: hub.peer?.id ?? "here", board, life, incarnation };
    const accept = acceptMember(hub, details);
    service = entrance(own, (socket, pin, admit) => enabled() ? accept(socket, pin, admit) : socket.destroy(),
      (req, res) => {
        if (!enabled()) return missing(res);
        if (header && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) {
          const ip = visitorIp(req.headers[header], header);
          if (ip) req.visitor = ip;
        }
        if (req.url === "/healthz" && req.method === "GET")
          return res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end('{"ok":true}');
        if (req.url.split("?")[0] === "/healthz") return missing(res);
        web.server.emit("request", req, res);
      });
    service.listen(port === 0 && reusePort ? reusePort : port, bind);
    await once(service, "listening");
    const actual = service.address().port;
    if (address.protocol === "tls:" && address.port === "0") address.port = String(actual);
    const baseAt = details.at = [{ url: address.href, pin: own.pin }];
    const next = hub.modules.watch?.getKeyRotationState(hub).next;
    const at = next && next.fingerprint !== own.pin ? [...baseAt, { url: address.href, pin: next.fingerprint }] : baseAt;
    current = { open: true, at, bind, port: actual, pages, guests, until, header,
      ...(pages && { url: "https://" + address.host }) };
    if (caller) {
      let saved = false;
      const result = caller.commit(() => { hub.tables.front.put(row); saved = true; return current; });
      if (!saved) { await close(); return result; }
      await hub.flushed();
    }
    if (hub.closing) throw fail(503, "the server is stopping");
    hub.live.public = current;
    hub.live.closePublic = close;
    if (until != null) hub.at(timer, until, close);
    return current;
  } catch (error) {
    await close();
    throw error;
  } finally { delete hub.live.openingPublic; }
}

export function syncPublicPins(hub) {
  const front = hub.live.public;
  const next = hub.modules.watch?.getKeyRotationState(hub).next;
  if (!front?.at?.length || !next) return;
  const url = front.at[0].url;
  if (!front.at.some(link => link.url === url && link.pin === next.fingerprint)) {
    front.at.push({ url, pin: next.fingerprint });
  }
}

export async function reloadPublic(hub) {
  const port = hub.live.public?.port;
  await hub.live.closePublic?.();
  await startPublic(hub, port);
}

export async function startPublic(hub, reusePort) {
  const row = hub.tables.front.get(1);
  if (!row?.policy || row.policy.until != null && row.policy.until <= hub.now() || pending(hub)) return;
  await open(hub, row, undefined, reusePort);
}

const control = { at: "here", right: "own", place: "*", final: true, waits: true, preview: false };
export const controls = {
  "public.on": { ...control, say: "Open the member entrance here; browser access is opt-in",
    args: "<url> --port:int --bind=127.0.0.1 --pages? --guests? --from-header --ends:time",
    about: {
      port: "Local TCP port to listen on (defaults to the tls:// URL port, or 4725 for wss://)",
      bind: "Local IP address to bind (default 127.0.0.1)",
      pages: "Also serve the web board over this wss:// front",
      guests: "Allow read-only guest access on this wss:// front",
      "from-header": "Trusted reverse-proxy header with the visitor IP (loopback bind only)",
      ends: "Close the entrance automatically at this time"
    },
    eg: ["swarm public on wss://swarm.example.org/line"],
    async run(hub, args, caller) {
      const config = policy(hub, args);
      const row = hub.tables.front.get(1) ?? { id: 1, board: randomUUID(), incarnation: randomUUID(), life: 1, own: identity() };
      return open(hub, { ...row, policy: config }, caller);
    } },
  "public.off": { ...control, say: "Close the member entrance and all of its connections",
    args: "", eg: ["swarm public off"],
    async run(hub, _args, caller) {
      if (hub.live.openingPublic) throw fail(409, "the entrance is still opening");
      let close;
      const result = caller.commit(() => {
        if (hub.tables.front.get(1)) hub.tables.front.set(1, { policy: null });
        close = hub.live.closePublic;
        return { open: false };
      });
      await close?.();
      return result;
    } }
};
