const gap = Buffer.from("\n[... log cut ...]\n");

export function log({ retain = 50_000_000, max = 1_000_000_000 } = {}) {
  const head = [], tail = [];
  const half = Math.floor(retain / 2);
  let bytes = 0, size = 0, first = 0;
  return {
    get bytes() { return bytes; },
    get cut() { return bytes > retain; },
    push(chunk) {
      bytes += chunk.length;
      if (bytes > max) throw Object.assign(new Error("output limit"), { why: "log" });
      if (first < half) {
        const n = Math.min(half - first, chunk.length);
        head.push(chunk.subarray(0, n));
        first += n;
        chunk = chunk.subarray(n);
      }
      if (!chunk.length) return;
      tail.push(chunk);
      size += chunk.length;
      const room = retain - half - (bytes > retain ? gap.length : 0);
      while (size > room) {
        const excess = size - room;
        if (tail[0].length > excess) { tail[0] = tail[0].subarray(excess); size = room; }
        else size -= tail.shift().length;
      }
    },
    buffer() { return Buffer.concat(bytes > retain ? [...head, gap, ...tail] : [...head, ...tail]); }
  };
}
