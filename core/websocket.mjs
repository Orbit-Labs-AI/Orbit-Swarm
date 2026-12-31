import { createHash, randomBytes } from "node:crypto";
import { request } from "node:https";
import { Duplex } from "node:stream";

const accept = key => createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");

export function encodeWsFrame(opcode, payload = Buffer.alloc(0), { masked = false } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen += 2;
  else if (len > 65535) headerLen += 8;
  const maskLen = masked ? 4 : 0;
  const out = Buffer.allocUnsafe(headerLen + maskLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0;
  let offset = 2;
  if (len < 126) {
    out[1] = maskBit | len;
  } else if (len <= 65535) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = maskBit | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  if (masked) {
    const mask = randomBytes(4);
    mask.copy(out, offset);
    offset += 4;
    for (let i = 0; i < len; i++) out[offset + i] = data[i] ^ mask[i & 3];
  } else {
    data.copy(out, offset);
  }
  return out;
}

export function createWsParser({ requireMasked = true, maxFrameBytes = 256 * 1024, onFrame, onProtocolError }) {
  let buf = Buffer.alloc(0);
  let fragOpcode = null;
  let fragParts = [];
  let fragBytes = 0;

  return function feed(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    while (buf.length >= 2) {
      const b0 = buf[0], b1 = buf[1];
      const fin = Boolean(b0 & 0x80);
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      if (rsv !== 0) return onProtocolError?.("unsupported rsv bits");
      if (masked !== requireMasked) return onProtocolError?.("unexpected WebSocket mask");

      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        if (len < 126) return onProtocolError?.("invalid frame size");
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big < 65536n || big > BigInt(maxFrameBytes)) return onProtocolError?.("frame exceeds limit");
        len = Number(big);
        offset = 10;
      }
      if (len > maxFrameBytes) return onProtocolError?.("frame exceeds limit");
      const maskBytes = masked ? 4 : 0;
      if (buf.length < offset + maskBytes + len) return;

      let payload;
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const raw = buf.subarray(offset + 4, offset + 4 + len);
        payload = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) payload[i] = raw[i] ^ mask[i & 3];
      } else {
        payload = Buffer.from(buf.subarray(offset, offset + len));
      }
      buf = buf.subarray(offset + maskBytes + len);

      // Control frames (close, ping, pong) may appear between fragments and must not be fragmented
      if (opcode >= 0x8) {
        if (!fin || len > 125 || opcode > 10 || opcode === 8 && len === 1) return onProtocolError?.("invalid control frame");
        onFrame({ opcode, payload });
        continue;
      }
      if (opcode === 0x0) {
        if (fragOpcode === null) return onProtocolError?.("unexpected continuation frame");
        if (fragParts.length >= 1024) return onProtocolError?.("too many fragments");
        fragBytes += payload.length;
        if (fragBytes > maxFrameBytes) return onProtocolError?.("fragmented message exceeds limit");
        fragParts.push(payload);
        if (fin) {
          const full = Buffer.concat(fragParts);
          const op = fragOpcode;
          fragOpcode = null;
          fragParts = [];
          fragBytes = 0;
          onFrame({ opcode: op, payload: full });
        }
        continue;
      }
      if (opcode !== 0x1 && opcode !== 0x2) return onProtocolError?.("unknown opcode");
      if (fragOpcode !== null) return onProtocolError?.("interleaved fragmented frame");
      if (!fin) {
        fragOpcode = opcode;
        fragParts = [payload];
        fragBytes = payload.length;
      } else {
        onFrame({ opcode, payload });
      }
    }
  };
}

export function upgrade(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket" ||
      req.headers["sec-websocket-version"] !== "13" || !/^[a-zA-Z0-9+/]{22}==$/.test(key)) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return false;
  }
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    "Sec-WebSocket-Accept: " + accept(key) + "\r\n\r\n");
  socket.setNoDelay(true);
  return true;
}

export function binary(socket, head, masked = false) {
  const frame = (op, data) => encodeWsFrame(op, data, { masked });
  const stream = new Duplex({
    read() { socket.resume(); },
    write(chunk, _, done) {
      let offset = 0;
      function send(error) {
        if (error || offset === chunk.length) return done(error);
        const start = offset;
        offset = Math.min(offset + 64 * 1024, chunk.length);
        socket.write(frame(2, chunk.subarray(start, offset)), send);
      }
      send();
    },
    final(done) { socket.end(frame(8), done); },
    destroy(error, done) { socket.destroy(); done(error); }
  });
  const feed = createWsParser({
    requireMasked: !masked,
    onProtocolError: why => stream.destroy(Error(why)),
    onFrame({ opcode, payload }) {
      if (opcode === 2) { if (!stream.push(payload)) socket.pause(); }
      else if (opcode === 9) socket.write(frame(10, payload));
      else if (opcode === 8) { stream.push(null); stream.end(); }
      else if (opcode !== 10) stream.destroy(Error("binary WebSocket data required"));
    }
  });
  socket.pause();
  if (head.length) socket.unshift(head);
  socket.on("error", error => stream.destroy(error)).on("close", () => stream.destroy())
    .on("end", () => stream.push(null)).on("data", feed);
  return stream;
}

export function tunnel(address, { ca, servername } = {}) {
  const url = new URL(address), key = randomBytes(16).toString("base64");
  url.protocol = "https:";
  return new Promise((resolve, reject) => {
    const req = request(url, { ca, servername, agent: false, headers: {
      Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key
    } });
    req.setTimeout(8000, () => req.destroy(Error("WebSocket upgrade timed out")));
    req.once("error", reject).once("response", res => {
      res.destroy();
      reject(Error("the front refused the line"));
    }).once("upgrade", (res, socket, head) => {
      if (res.statusCode !== 101 || res.headers.upgrade?.toLowerCase() !== "websocket" ||
          res.headers["sec-websocket-accept"] !== accept(key) || res.headers["sec-websocket-extensions"]) {
        socket.destroy();
        return reject(Error("invalid WebSocket upgrade"));
      }
      socket.setTimeout(0);
      resolve(binary(socket, head, true));
    }).end();
  });
}
