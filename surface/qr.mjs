// QR byte mode, level L. Versions 4 and 11 both use 20 parity bytes per
// equal-length block; the larger one covers a full DNS name, port and ticket.
function product(a, b) {
  let x = 0;
  for (let bit = 7; bit >= 0; bit--) {
    x = (x << 1) ^ ((x >>> 7) * 0x11d);
    if (b >>> bit & 1) x ^= a;
  }
  return x;
}

function parity(data) {
  let polynomial = [1], root = 1;
  for (let i = 0; i < 20; i++) {
    const next = [...polynomial, 0];
    polynomial.forEach((value, j) => { next[j + 1] ^= product(value, root); });
    polynomial = next;
    root = product(root, 2);
  }
  const check = Array(20).fill(0);
  for (const byte of data) {
    const lead = byte ^ check.shift();
    check.push(0);
    for (let j = 0; j < check.length; j++) check[j] ^= product(lead, polynomial[j + 1]);
  }
  return check;
}

function encode(bytes, large) {
  const blocks = large ? 4 : 1, width = large ? 81 : 80, data = [0x40];
  if (large) data.push(bytes.length >>> 4);
  else data[0] |= bytes.length >>> 4;
  let carry = bytes.length << 4;
  for (const byte of bytes) {
    data.push((carry & 255) | (byte >>> 4));
    carry = byte << 4;
  }
  data.push(carry & 255);
  for (let i = 0; data.length < blocks * width; i++) data.push(i % 2 ? 0x11 : 0xec);
  const chunks = Array.from({ length: blocks }, (_, i) => {
    const part = data.slice(i * width, (i + 1) * width);
    return part.concat(parity(part));
  });
  const words = [];
  for (let i = 0; i < width + 20; i++) for (const chunk of chunks) words.push(chunk[i]);
  return words;
}

function control(value, bits, generator) {
  let rest = value;
  for (let i = 0; i < bits; i++) rest = (rest << 1) ^ ((rest >>> (bits - 1)) * generator);
  return (value << bits) | rest;
}

function matrix(bytes) {
  if (bytes.length > 321) throw RangeError("the phone link is too long for the terminal code");
  const large = bytes.length > 78, size = large ? 61 : 33;
  const words = encode(bytes, large);
  const rows = Array.from({ length: size }, () => Array(size).fill(null));
  function square(cx, cy, radius) {
    for (let y = Math.max(0, cy - radius); y <= Math.min(size - 1, cy + radius); y++) {
      for (let x = Math.max(0, cx - radius); x <= Math.min(size - 1, cx + radius); x++) {
        const d = Math.max(Math.abs(cx - x), Math.abs(cy - y));
        rows[y][x] = radius === 4 ? d !== 4 && d !== 2 : d !== 1;
      }
    }
  }
  for (let i = 0; i < size; i++) rows[i][6] = rows[6][i] = i % 2 === 0;
  square(3, 3, 4);
  square(size - 4, 3, 4);
  square(3, size - 4, 4);
  const centers = large ? [6, 30, 54] : [6, 26];
  for (const x of centers) for (const y of centers) {
    if (x === 6 && y !== 30 || y === 6 && x !== 30) continue;
    square(x, y, 2);
  }
  if (large) {
    const version = control(11, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const x = size - 11 + i % 3, y = Math.floor(i / 3);
      rows[y][x] = rows[x][y] = !!(version & (1 << i));
    }
  }
  const format = control(8, 10, 0x537) ^ 0x5412; // level L and checkerboard mask
  for (let i = 0; i < 15; i++) {
    const dark = !!(format & (1 << i));
    if (i < 8) rows[i < 6 ? i : i + 1][8] = rows[8][size - 1 - i] = dark;
    else rows[8][i === 8 ? 7 : 14 - i] = rows[size - 15 + i][8] = dark;
  }
  rows[size - 8][8] = true;
  let bit = 0, up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) {
      const y = up ? size - i - 1 : i;
      if (rows[y][x] !== null) continue;
      const value = words[bit >>> 3] >>> (7 - bit % 8) & 1;
      rows[y][x] = Boolean(value) !== ((x + y) % 2 === 0);
      bit++;
    }
  }
  return rows;
}

export function phoneCode(url) {
  const rows = matrix(Buffer.from(url)), lines = [];
  for (let y = -4; y < rows.length + 4; y += 2) {
    let line = "";
    for (let x = -4; x < rows.length + 4; x++) {
      line += " ▀▄█"[(rows[y]?.[x] ? 1 : 0) | (rows[y + 1]?.[x] ? 2 : 0)];
    }
    lines.push("\x1b[30;107m" + line + "\x1b[0m");
  }
  return lines.join("\n");
}

export function phoneSvg(url, { scale = 8, margin = 4 } = {}) {
  const rows = matrix(Buffer.from(url)), total = rows.length + margin * 2, pixels = total * scale;
  const parts = [];
  for (let y = 0; y < rows.length; y++) {
    let x = 0;
    while (x < rows.length) {
      if (!rows[y][x]) { x++; continue; }
      let end = x + 1;
      while (end < rows.length && rows[y][end]) end++;
      parts.push(`M${x + margin} ${y + margin}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path fill="#000" d="${parts.join("")}"/></svg>`;
}
