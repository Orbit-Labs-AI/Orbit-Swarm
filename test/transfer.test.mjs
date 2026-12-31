import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { hash } from "node:crypto";
import { transfer, deliveries } from "../core/transfer.mjs";

const body = Buffer.from("ready"), digest = "sha256:" + hash("sha256", body, "hex");
async function fixture(t) {
  const staging = new Map();
  let member = true;
  const bytes = {
    file(ref, path) {
      if (member && /^A12(@9)?$/.test(ref) && (!path || path === "pic/a.png")) {
        return { ref: "A12@9", digest, bytes: body.length, type: path ? "image/png" : "text/html" };
      }
    },
    async *stream(key, { from, to }) { assert.equal(key, digest); yield body.subarray(from, to); },
    head: key => staging.get(key),
    async upload(key, source, { length, bytes, offset }) {
      const parts = [];
      for await (const chunk of source) parts.push(chunk);
      assert.equal(Buffer.concat(parts).length, bytes);
      const next = (offset ?? 0) + bytes;
      const result = next === length ? { bytes: next, digest: key } : { offset: next };
      staging.set(key, result);
      return result;
    }
  };
  const server = createServer(async (req, res) => {
    await transfer(req, res, bytes, action => action());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (path, headers = {}, method = "GET", body) => fetch("http://127.0.0.1:" + server.address().port + path,
    { headers, method, redirect: "manual", body, signal: AbortSignal.timeout(1200) });
  return { get, revoke() { member = false; } };
}

test("J4 file visibility precedes redirects, HEAD, range, validators and length", async t => {
  const { get, revoke } = await fixture(t);
  const initial = await get("/file/A12");
  assert.equal(initial.status, 302);
  assert.equal(initial.headers.get("location"), "/file/A12@9");
  assert.equal(initial.headers.get("cache-control"), "no-store");
  const ref = "/file/A12@9", full = await get(ref);
  assert.match(full.headers.get("content-disposition"), /attachment/);
  assert.equal(await full.text(), "ready");
  const tag = full.headers.get("etag");
  assert.equal(tag, '"' + digest + '"');
  const image = await get(ref + "/pic/a.png", { range: "bytes=1-3", "if-range": tag });
  assert.equal(image.status, 206);
  assert.equal(image.headers.get("content-range"), "bytes 1-3/5");
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("cache-control"), "no-store");
  assert.equal(image.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal(image.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await image.text(), "ead");
  assert.equal((await get(ref, { range: "bytes=-2", "if-range": '"other"' })).status, 200);
  assert.equal(await (await get(ref, { range: "bytes=-2" })).text(), "dy");
  assert.equal((await get(ref, { range: "bytes=9-" })).status, 416);
  assert.equal((await get(ref, { range: "bytes=1-2,4-4" })).status, 416);
  const conditional = await get(ref, { "if-none-match": tag });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.get("cache-control"), "no-store");
  revoke();
  for (const url of ["/file/A12", "/file/A404", ref, ref + "/pic/a.png"]) {
    for (const method of ["HEAD", "GET"]) {
      const response = await get(url, { "if-none-match": tag, range: "bytes=1-2" }, method);
      assert.equal(response.status, 404);
      for (const key of ["location", "content-range", "etag"]) assert.equal(response.headers.get(key), null);
      assert.notEqual(response.headers.get("content-length"), "5");
      assert.equal(await response.text(), method === "HEAD" ? "" : "nothing here");
    }
  }
});

test("J4 object HEAD shows only this scope; chunks require exact lengths and offsets", async t => {
  const { get } = await fixture(t), path = "/object/" + digest;
  assert.equal((await get(path, {}, "HEAD")).status, 404);
  const chunk = (offset, length, data) => get(path, { "upload-offset": offset, "upload-length": length }, "PATCH", data);
  assert.equal((await chunk(-1, 5, "re")).status, 400);
  assert.equal((await chunk("1e0", 5, "re")).status, 400);
  assert.equal((await chunk(0, 5, "re")).status, 204);
  const partial = await get(path, {}, "HEAD");
  assert.equal(partial.status, 204);
  assert.equal(partial.headers.get("upload-offset"), "2");
  assert.equal((await chunk(2, 5, "ady")).status, 201);
  assert.equal((await get(path, {}, "HEAD")).status, 200);
  assert.equal((await get(path, {}, "PUT", body)).status, 201);
});

test("J4 a slow quorum cannot let the next batch overtake the first", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = Promise.withResolvers(), sent = [];
  let calls = 0;
  const release = deliveries(() => ++calls === 1 ? first.promise : Promise.resolve());
  const a = release(() => true, () => sent.push("a"));
  t.mock.timers.tick(100);
  const b = release(() => true, () => sent.push("b"));
  t.mock.timers.tick(100);
  await Promise.resolve();
  first.resolve();
  await a;
  t.mock.timers.tick(100);
  await b;
  assert.deepEqual(sent, ["a", "b"]);
});

test("J4 each sealed member batch uses its own fresh quorum and rechecks tickets before release", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rounds = [], sent = [];
  const release = deliveries(() => {
    const round = Promise.withResolvers();
    rounds.push(round);
    return round.promise;
  });
  let live = true;
  const a = release(() => live, () => sent.push("a"));
  const b = release(() => true, () => sent.push("b"));
  t.mock.timers.tick(100);
  assert.equal(rounds.length, 1);
  const c = release(() => true, () => sent.push("c"));
  live = false;
  rounds[0].resolve();
  await assert.rejects(a, /access/);
  await b;
  assert.deepEqual(sent, ["b"]);
  t.mock.timers.tick(100);
  assert.equal(rounds.length, 2);
  rounds[1].reject(Error("no quorum"));
  await assert.rejects(c, /quorum/);
  assert.deepEqual(sent, ["b"]);
});
