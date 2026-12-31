import "../home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pair } from "../pair.mjs";

const SWARM = new URL("../../bin/swarm", import.meta.url).pathname;

function cli(peer, args, extraEnv = {}) {
  const env = {
    ...process.env,
    HOME: peer.root,
    SWARM_ROOT: peer.root,
    SWARM_PORT: String(peer.port),
    SWARM_DEMO: "1",
    ...(peer.door ? { SWARM_DOOR: peer.door } : {}),
    ...extraEnv,
  };
  return execFileSync(SWARM, args, { env, encoding: "utf8", timeout: 25000 }).trim();
}

async function until(fn, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}

test("E6 E7 E10 P10 S26 files do what their commands promise across two hubs and a member", { timeout: 60000 }, async t => {
  const peers = await pair(0, { demo: true });
  t.after(() => peers.close());
  const { a, b, laptop } = peers;
  const owner = a.client, spare = b.client, reader = laptop.client;

  // (a) write --tell sends a message pinning A<id>@1 in the same commit
  const msgsBefore = (await owner.read("messages", { zone: "core" })).rows.length;
  const dec = await owner.do("write", {
    where: "decision", zone: "core", title: "One database",
    text: "# One database\n\n## Storage\n\nSQLite.\n\n## Indexing\n\nFTS5.\n",
    tell: ["@reader"], why: "initial db decision"
  });
  assert.equal(dec.state, "head");
  const decId = "A" + dec.id;
  const told = await until(async () => (await reader.read("messages", { zone: "core" })).rows.find(m => m.text === "initial db decision"));
  assert.ok(told, "write --tell must reach @reader");
  assert.deepEqual(told.files, [decId + "@1"]);
  assert.ok((await owner.read("messages", { zone: "core" })).rows.length > msgsBefore);

  // (b) Section remark (--file A<id>@1#Indexing) shows on read and read --part Indexing (JSON + CLI text)
  await reader.do("send", { type: "note", to: ["@user"], zone: "core", text: "FTS5 tokenizer needs CJK support.", file: [decId + "@1#Indexing"] });
  const rPart = await owner.read("artifact", { what: [decId], part: "Indexing" });
  assert.equal(rPart.remarks?.length, 1);
  assert.match(rPart.remarks[0].text, /CJK/);
  assert.equal((await owner.read("artifact", { what: [decId], part: "Storage" })).remarks, undefined);
  const wholeText = cli(a, ["read", decId]);
  assert.ok(wholeText.includes("CJK") && wholeText.indexOf("## Indexing") < wholeText.indexOf("CJK"), "CLI read places remark under its heading");
  assert.ok(cli(a, ["read", decId, "--part", "Indexing"]).includes("CJK"));

  // (c) type: view evaluates under reader permissions, secret:/ stays intact, and file list --machine follows home move
  await owner.do("zone.open", { id: "secret", title: "Secret", isolated: true });
  await owner.do("write", { where: "core:/decisions/d1.md", type: "decision", title: "Core Dec", text: "Core decision." });
  await owner.do("write", { where: "secret:/decisions/s1.md", type: "decision", title: "Secret Dec", text: "Secret decision." });
  const viewSpec = JSON.stringify({ from: ["core:/decisions/", "secret:/decisions/"], type: ["decision"] });
  await owner.do("write", { where: "core:/views/all.view.json", type: "view", text: viewSpec });
  const ownerView = await owner.read("artifact", { what: ["core:/views/all.view.json"] });
  assert.ok(ownerView.text.includes("secret:/decisions/"), "secret:/ path must not be masked");
  assert.ok(ownerView.rows.some(r => r.path === "core:/decisions/d1.md"));
  assert.ok(ownerView.rows.some(r => r.path === "secret:/decisions/s1.md"));
  const readerView = await reader.read("artifact", { what: ["core:/views/all.view.json"] });
  assert.ok(readerView.rows.some(r => r.path === "core:/decisions/d1.md"));
  assert.ok(!readerView.rows.some(r => r.path.startsWith("secret:")));

  await owner.do("zone.move", { zone: "core", home: "spare" });
  const movedOnSpare = await until(async () => (await spare.read("artifacts", { zone: "core", machine: "spare" })).rows.length > 0);
  assert.ok(movedOnSpare, "file list --machine spare must list moved core entries on spare");
  const movedOnMain = await until(async () => (await owner.read("artifacts", { zone: "core", machine: "spare" })).rows.length > 0);
  assert.ok(movedOnMain, "file list --machine spare must list moved core entries on main");
  assert.equal((await owner.read("artifacts", { zone: "core", machine: "main" })).rows.length, 0);
  assert.ok((await reader.read("artifacts", { zone: "core", machine: "spare" })).rows.length > 0);

  // (d) file drop refuses entries linked by vault address or markdown link without --anyway; file follow delivers coalesced notice
  await owner.do("write", { where: "core:/notes/old-ref.md", text: "Original target." });
  await owner.do("write", { where: "core:/notes/rel-ref.md", text: "Relative target." });
  await owner.do("write", { where: "core:/notes/linker.md", text: "See core:/notes/old-ref.md and [rel](rel-ref.md)." });
  await assert.rejects(owner.do("file.drop", { what: "core:/notes/old-ref.md", why: "cleanup" }), /needs this file/);
  await assert.rejects(owner.do("file.drop", { what: "core:/notes/rel-ref.md", why: "cleanup" }), /needs this file/);
  await owner.do("file.drop", { what: "core:/notes/old-ref.md", why: "forced", anyway: true });
  await assert.rejects(owner.read("artifact", { what: ["core:/notes/old-ref.md"] }), { status: 404 });

  await reader.do("file.follow", { what: "core:/notes/" });
  await owner.do("file.follow", { what: "core:/notes/" });
  await owner.do("write", { where: "core:/notes/flw.md", text: "Edit 1", why: "e1" });
  await owner.do("write", { where: "core:/notes/flw.md", base: [1], text: "Edit 2", why: "e2" });
  // Reader edits v3 before due: reader did not write all changes, so coalesced notice still fires
  await reader.do("write", { where: "core:/notes/flw.md", base: [2], text: "Edit 3", why: "e3" });
  // Advance clock on both hubs in step past the 1m coalescing window
  await Promise.all([owner.do("demo.clock", { by: "+2m" }), spare.do("demo.clock", { by: "+2m" })]);
  const followNotice = await until(async () =>
    (await reader.read("inbox", {})).find(m => m.from === "hub" && String(m.text).includes("core:/notes/flw.md changed"))
  );
  assert.ok(followNotice, "reader must receive coalesced follow notice even after writing v3");
});
