import { createServer } from "node:net";
import { AsyncLocalStorage } from "node:async_hooks";
import { createServer as http } from "node:http";
import { listener } from "./link.mjs";
import { binary, upgrade } from "./websocket.mjs";

function missing(_req, res) {
  res.writeHead(404).end("nothing here");
}

export function entrance(own, accept, request = missing) {
  const sockets = new Set(), waiting = new Map(), pending = new Map(), opening = new AsyncLocalStorage();
  const tls = listener(own, (line, pin) => {
    const admit = opening.getStore();
    if (!admit) return line.destroy();
    opening.exit(() => accept(line, pin, admit));
  });
  const receive = (transport, admit) => opening.run(admit, () => tls.emit("connection", transport));
  const pages = http((req, res) => {
    waiting.get(req.socket)?.();
    request(req, res);
  });
  pages.on("upgrade", (req, socket, head) => {
    if (req.url !== "/line" || !waiting.has(socket))
      return socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\nnothing here");
    if (upgrade(req, socket)) {
      receive(binary(socket, head), waiting.get(socket));
    }
  });
  const server = createServer(socket => {
    const address = socket.remoteAddress, count = pending.get(address) ?? 0;
    if (count >= 16 || waiting.size >= 128) return socket.destroy();
    pending.set(address, count + 1);
    const timeout = AbortSignal.timeout(4000), expire = () => socket.destroy();
    const admit = () => {
      if (!waiting.delete(socket)) return;
      timeout.removeEventListener("abort", expire);
      const remaining = pending.get(address) - 1;
      if (remaining) pending.set(address, remaining);
      else pending.delete(address);
    };
    sockets.add(socket);
    waiting.set(socket, admit);
    timeout.addEventListener("abort", expire, { once: true });
    socket.on("error", expire).once("close", () => {
      admit();
      sockets.delete(socket);
    });
    socket.once("readable", () => {
      const first = socket.read(1);
      if (!first) return socket.destroy();
      socket.unshift(first);
      if (first[0] === 0x16) receive(socket, admit);
      else {
        pages.emit("connection", socket);
        socket.resume();
      }
    });
  });
  server.closeAllConnections = () => {
    for (const socket of sockets) socket.destroy();
  };
  return server;
}
