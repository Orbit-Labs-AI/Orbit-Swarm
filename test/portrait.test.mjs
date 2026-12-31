import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import "./browser.mjs";
const { animated, imageIn, mixOf } = await import("../web/portrait.js");

const word = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4)), number = (bytes, at, n) => bytes.subarray(at, at + n).reduce((sum, byte, i) => sum + byte * 256 ** i, 0);
/** A WebP file as a browser writes it, with a note on its colors before the picture, and the picture CONTENT. */
function still(content) {
  const parts = [["VP8X", [0x20, 0, 0, 0, 9, 0, 0, 4, 0, 0]], ["ICCP", [1, 2, 3]], ["VP8 ", content]].flatMap(([name, body]) => [...[...name].map((c) => c.charCodeAt(0)), body.length, 0, 0, 0, ...body, ...(body.length % 2 ? [0] : [])]);
  return Uint8Array.from([...[..."RIFF"].map((c) => c.charCodeAt(0)), parts.length + 4, 0, 0, 0, ...[..."WEBP"].map((c) => c.charCodeAt(0)), ...parts]);
}

test("W9 the loop is one WebP file with every frame in it, as large and as long as it was drawn, and nothing beside the pictures", () => {
  const frames = [[7, 8, 9], [1, 2, 3, 4]].map(still), file = animated(frames, { width: 1280, height: 720, ms: 67 });
  assert.deepEqual([word(file, 0), number(file, 4, 4), word(file, 8)], ["RIFF", file.length - 8, "WEBP"]);
  const found = [];
  for (let at = 12; at < file.length;) { const size = number(file, at + 4, 4); found.push([word(file, at), at + 8, size]); at += 8 + size + (size % 2); }
  assert.deepEqual(found.map(([name]) => name), ["VP8X", "ANIM", "ANMF", "ANMF"], "no note of whose picture it is");
  const [, head] = found[0], [, ANIM] = found[1];
  assert.deepEqual([file[head] & 2, number(file, head + 4, 3) + 1, number(file, head + 7, 3) + 1, number(file, ANIM + 4, 2)], [2, 1280, 720, 0], "it goes on for ever");
  for (const [i, content] of [[7, 8, 9, 0], [1, 2, 3, 4]].entries()) {
    const [, at, size] = found[2 + i];
    assert.deepEqual([number(file, at + 6, 3) + 1, number(file, at + 9, 3) + 1, number(file, at + 12, 3), word(file, at + 16)], [1280, 720, 67, "VP8 "]);
    assert.deepEqual([...file.subarray(at + 24, at + size)], content);
  }
  assert.throws(() => imageIn(new Uint8Array(20)), /no WebP/);
});

test("W9 the loop has no seam: where it begins again one sees what one saw last", () => {
  assert.deepEqual(mixOf(0), { at: 0, over: 1 }, "the first frame is wholly what comes after the last one");
  const over = Array.from({ length: 120 }, (_, n) => mixOf(n).over);
  assert.ok(over.every((share, n) => !n || share <= over[n - 1]), "it fades evenly");
  assert.equal(over.findIndex((share) => share === 0), 8);
});
