import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { hash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "orbit-swarm/client";

async function host(t, receive) {
  const path = mkdtempSync(join(tmpdir(), "client-")), door = join(path, "d");
  const server = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    assert.match(req.headers["swarm-version"], /protocol="1\.1";min=1;max=1/);
    if (req.url === "/api/table?schema=1") {
      if (req.headers["if-none-match"] === '"abc"') return res.writeHead(304).end();
      return res.writeHead(200, { ETag: '"abc"' }).end(JSON.stringify({ version: "1", functions: [], digest: "abc" }));
    }
    receive(req, res, Buffer.concat(data));
  });
  server.listen(door);
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(path, { recursive: true, force: true }); });
  return { door, path };
}

test("J4 a broken response reuses exactly the original call and scope; errors keep their fields", async t => {
  const calls = [];
  const { door } = await host(t, (req, res, body) => {
    const call = JSON.parse(body);
    calls.push(call);
    if (calls.length === 1) return res.destroy();
    if (req.url === "/do/other") return res.writeHead(403).end(JSON.stringify({ error: "right", status: 403, say: "ask for access", option: "zone" }));
    res.end(JSON.stringify({ id: "T14", again: true }));
  });
  const client = await connect({ door });
  t.after(() => client.close());
  assert.equal(client.table.digest, "abc");
  assert.equal((await client.refresh()).digest, "abc");
  assert.equal((await client.do("task.take", { id: "T14" })).id, "T14");
  assert.deepEqual(calls[0], calls[1]);
  assert.ok(calls[0].key);
  await client.do("task.take", { id: "T14" }, { once: "daily" });
  assert.equal(calls[2].key, "once:daily");
  await assert.rejects(client.do("other"), { error: "right", status: 403, option: "zone" });
  await assert.rejects(connect({ door: "" }), { error: "auth" });
  await assert.rejects(connect({ door: null, endpoint: "http://example.org" }), { error: "auth" });
});

test("J4 one page is one read and all consumes exactly its next cursors, including an empty page", async t => {
  const seen = [];
  const { door } = await host(t, (req, res) => {
    const query = new URL(req.url, "http://swarm").searchParams;
    assert.deepEqual(query.getAll("state"), ["ready", "doing"]);
    const page = query.get("page");
    seen.push(page);
    res.end(JSON.stringify(page === null ? { rows: [1, 2], page: "p1" } : page === "p1" ? { rows: [], page: "p2" } : { rows: [3] }));
  });
  const client = await connect({ door });
  t.after(() => client.close());
  const args = { state: ["ready", "doing"] };
  assert.deepEqual((await client.read("tasks", args)).rows, [1, 2]);
  assert.deepEqual(await Array.fromAsync(client.all("tasks", args)), [1, 2, 3]);
  assert.deepEqual(seen, [null, null, "p1", "p2"]);
});

test("J4 staged uploads resume from the server offset; file redirects stay within the authenticated route", async t => {
  const body = Buffer.from("sample"), digest = "sha256:" + hash("sha256", body, "hex");
  const { door, path } = await host(t, (req, res, data) => {
    if (req.method === "HEAD") return res.writeHead(204, { "Upload-Offset": 2 }).end();
    if (req.method === "PATCH") {
      assert.equal(req.url, "/object/" + digest);
      assert.equal(req.headers["upload-length"], "6");
      assert.equal(req.headers["upload-offset"], "2");
      assert.equal(data.toString(), "mple");
      return res.writeHead(201).end();
    }
    if (req.url === "/file/A2") return res.writeHead(302, { Location: "https://example.org/" }).end();
    if (req.url === "/file/A12") return res.writeHead(302, { Location: "/file/A12@1" }).end();
    assert.equal(req.url, "/file/A12@1");
    return res.end(body);
  });
  const client = await connect({ door });
  t.after(() => client.close());
  const file = join(path, "sample");
  writeFileSync(file, body);
  assert.equal(await client.put(file), digest);
  assert.deepEqual(await client.file("A12"), body);
  await assert.rejects(client.file("A2"), { error: "missing" });
});

test("J4 progress frames are delivered before the terminal reply and never replayed after a broken stream", async t => {
  let requests = 0;
  const { door } = await host(t, (req, res) => {
    requests++;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.write(JSON.stringify({ stdout: Buffer.from("first").toString("base64") }) + "\n");
    if (requests > 1) return res.end();
    res.end(JSON.stringify({ done: true, result: { code: 0, text: "finished" } }) + "\n");
  });
  const client = await connect({ door });
  t.after(() => client.close());
  const seen = [], tell = row => seen.push(Buffer.from(row.stdout, "base64").toString());
  const result = await client.do("run", { command: "first" }, { tell });
  assert.equal(result.code, 0);
  assert.deepEqual(seen, ["first"]);
  await assert.rejects(client.do("run", { command: "second" }, { tell }), { error: "away" });
  assert.equal(requests, 2);
});

test("S129 fifty disconnects over 2000 events preserve one copy across paged history and live delivery", async t => {
  let streams = 0, pages = 0;
  const rows = (first, n) => Array.from({ length: n }, (_, i) => ({ seq: "p" + (first + i) }));
  const { door } = await host(t, (req, res) => {
    const url = new URL(req.url, "http://example");
    if (url.pathname === "/api/events") {
      pages++;
      assert.equal(url.searchParams.get("through"), "p600");
      assert.equal(url.searchParams.get("since"), "p0");
      if (pages === 1) return res.end(JSON.stringify({ rows: rows(1, 400), page: "p400" }));
      assert.equal(url.searchParams.get("page"), "p400");
      return res.end(JSON.stringify({ rows: rows(401, 200) }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (streams++ === 0) return res.end('event: hello\ndata: {"seq":"p0"}\n\nevent: again\ndata: {"history":"p600"}\n\n');
    const last = 600 + (streams - 2) * 28;
    assert.equal(req.headers["last-event-id"], "p" + last);
    res.end("id: p" + (last + 28) + "\ndata: " + JSON.stringify({ events: rows(last, 29) }) + "\n\n");
  });
  using client = await connect({ door });
  assert.deepEqual(await Array.fromAsync(client.follow({ limit: 2000, since: "p0" })), rows(1, 2000));
  assert.deepEqual([pages, streams], [2, 51]);
});

test("S129 a disconnect immediately after hello or a row-only update keeps the cursor", async t => {
  const seen = [];
  const { door } = await host(t, (req, res) => {
    seen.push(req.headers["last-event-id"]);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (seen.length === 1) res.end('event: hello\ndata: {"seq":100}\n\n');
    else if (seen.length === 2) res.end('id: 101\ndata: {"rows":{}}\n\n');
    else res.end('id: 102\ndata: {"events":[{"seq":102}]}\n\n');
  });
  const client = await connect({ door });
  t.after(() => client.close());
  assert.deepEqual(await Array.fromAsync(client.follow({ limit: 1 })), [{ seq: 102 }]);
  assert.deepEqual(seen, [undefined, "100", "101"]);
});

test("S129 row streams resume from the last patch and request a fresh snapshot on reset", async t => {
  const seen = [];
  const { door } = await host(t, (req, res) => {
    assert.match(req.url, /rows=1/);
    seen.push(req.headers["last-event-id"]);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (seen.length === 1) res.end('data: {"seq":"page2","rows":{"task/T1":null}}\n\n');
    else res.end('event: again\ndata: {"history":"page3"}\n\n');
  });
  using client = await connect({ door });
  assert.deepEqual(await Array.fromAsync(client.follow({ rows: true, since: "page1" })), [
    { seq: "page2", rows: { "task/T1": null } }, { reset: true }
  ]);
  assert.deepEqual(seen, [undefined, "page2"]);
});

test("S129 follow resumes by the last applied opaque cursor and never repeats events", async t => {
  let requests = 0;
  const { door } = await host(t, (req, res) => {
    assert.ok(req.url.startsWith("/api/stream?"));
    requests++;
    const seq = "pos" + requests;
    if (requests > 1) assert.equal(req.headers["last-event-id"], "pos" + (requests - 1));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('event: hello\ndata: {}\n\nevent: beat\ndata: {}\n\nid: ' + seq + "\ndata: ");
    res.end(JSON.stringify({ seq, events: [{ seq: seq + "a" }, { seq: seq + "b" }] }) + "\n\n");
  });
  const client = await connect({ door });
  t.after(() => client.close());
  const rows = await Array.fromAsync(client.follow({ kind: ["task.*"], limit: 6 }));
  assert.deepEqual(rows.map(r => r.seq), ["pos1a", "pos1b", "pos2a", "pos2b", "pos3a", "pos3b"]);
  assert.equal(requests, 3);
});
