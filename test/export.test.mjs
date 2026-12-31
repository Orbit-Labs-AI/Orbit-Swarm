import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { root, kernel } from "./kernel.mjs";
import { recordWipe, sha256FileHex } from "../core/backup.mjs";
import { decommission, exportBoard, validateExportDestination } from "../core/export.mjs";
import { DB } from "../core/paths.mjs";
import { parseSha256Sums } from "../core/release.mjs";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";

const dbName = path.basename(DB);

describe("K7 S149 open-format archive export and graceful decommission", () => {
  test("S149 exports verified open-format archive with clean SQLite, no secrets/erased text, README boundary notice, live service intact, and separate decommission", async t => {
    const dir = fs.mkdtempSync(path.join(root, "s149-board-"));
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    const dbFile = path.join(stateDir, dbName);
    const hub = kernel(t, dbFile);
    await hub.start();

    openZone(hub, "core", {}, "user");
    const task = addTask(hub, { title: "Ship S149 export", zone: "core" }, "user");

    // Seed normal message, erased message, secret/credential rows in private tables, and a large physical object (>64 KiB).
    const fileBytes = Buffer.alloc(70_000, 67);
    const digest = await hub.objects.put(fileBytes, { holder: "test/export-obj" });
    const privateDigest = await hub.objects.put(Buffer.alloc(71000, 53), { holder: "not-exportable" });
    const inline = hub.objects.now("This inline file belongs to the permitted archive.");
    hub.tx(() => {
      hub.store.run("INSERT INTO message (id, kind, sender, \"to\", zone, text, at) VALUES (1, 'note', 'user', '[]', 'core', 'Keep this public note', ?)", hub.now());
      hub.store.run("INSERT INTO message (id, kind, sender, \"to\", zone, text, at) VALUES (2, 'note', 'user', '[]', 'core', 'ERASED-SECRET-PHRASE-999', ?)", hub.now());
      hub.tables.artifact.add({ kind: "doc", title: "Spec", bytes: fileBytes.length, digest, zone: "core", at: hub.now() });
      // Seed sensitive operational/credential tables that MUST NOT leak into board.sqlite.
      hub.tables.artifact.add({ kind: "doc", title: "Inline", digest: inline, zone: "core", at: hub.now() });
      hub.tables.artifact.add({ kind: "doc", title: "Held", held: 1, digest: privateDigest, zone: "core", at: hub.now() });
      hub.store.run("INSERT OR REPLACE INTO identity (id, own) VALUES (1, ?)", JSON.stringify({ privateKey: "SUPER-SECRET-PRIVATE-KEY-XYZ" }));
      hub.store.run("INSERT OR REPLACE INTO neighbor (id, host, pin) VALUES ('peer-x', '10.0.0.5', 'SECRET-PEER-PIN-777')");
      hub.store.run("INSERT OR REPLACE INTO session (name, role, state, zone, model, since) VALUES ('sess-secret', 'build', 'idle', 'core', 'astra', ?)", hub.now());
      hub.store.run("INSERT OR REPLACE INTO setting (name, value) VALUES ('test.secretKey', ?)", JSON.stringify("TEST-SECRET-KEY-888"));
    });

    // Commit erasure of message/2 in state/erased.ndjson BEFORE export.
    await recordWipe(stateDir, { ref: "message/2", digests: [], at: hub.now(), seq: 10 });

    const destBase = fs.mkdtempSync(path.join(root, "s149-exports-"));
    const destDir = path.join(destBase, "archive-2026");

    // Non-owner admin, agent, and remote caller MUST be refused!
    await assert.rejects(exportBoard(hub, destDir, { name: "ops", role: "admin" }), e => e.code === "right");
    await assert.rejects(exportBoard(hub, destDir, { name: "ada", role: "build", agent: true }), e => e.code === "right");
    await assert.rejects(exportBoard(hub, destDir, { name: "user", role: "user", remote: true }), e => e.code === "right");

    // Path traversal / symlink escape rejected!
    const outside = fs.mkdtempSync(path.join(root, "s149-outside-"));
    const symEscape = path.join(destBase, "escape-link");
    fs.symlinkSync(outside, symEscape);
    assert.throws(() => validateExportDestination(path.join(destBase, "..", "escape"), { allowedBase: destBase }), e => e.code === "right");
    assert.throws(() => validateExportDestination(symEscape, { allowedBase: destBase }), e => e.code === "right");

    // Local installation owner exports cleanly!
    const res = await exportBoard(hub, destDir, { name: "user", role: "user" }, { allowedBase: destBase });
    assert.equal(res.ok, true);
    assert.equal(res.serviceRunning, true);
    assert.ok(res.files >= 8);
    assert.ok(res.bytes > 0);

    // Exports cleanly into an existing empty directory allowed by validateExportDestination
    const emptyDest = path.join(destBase, "empty-existing");
    fs.mkdirSync(emptyDest);
    const emptyRes = await exportBoard(hub, emptyDest, { name: "user", role: "user" }, { allowedBase: destBase });
    assert.equal(emptyRes.ok, true);
    assert.equal(fs.existsSync(path.join(emptyDest, "SHA256SUMS")), true);

    // Refuses overwriting non-empty export destination!
    await assert.rejects(exportBoard(hub, destDir, { name: "user", role: "user" }, { allowedBase: destBase }), e => e.code === "clash");

    // Independent SHA256SUMS verification of EVERY file in archive!
    const sums = parseSha256Sums(fs.readFileSync(path.join(destDir, "SHA256SUMS"), "utf8"));
    assert.ok(sums.has("board.sqlite"));
    assert.ok(sums.has("messages.jsonl"));
    assert.ok(sums.has("messages.md"));
    assert.ok(sums.has("tasks.jsonl"));
    assert.ok(sums.has("tasks.md"));
    assert.ok(sums.has("audit.jsonl"));
    assert.ok(sums.has("README.txt"));
    assert.ok(sums.has(`files/${digest}`));
    assert.equal(sums.has("files/" + privateDigest), false);
    assert.equal(fs.readFileSync(path.join(destDir, "files", inline), "utf8"), "This inline file belongs to the permitted archive.");
    for (const [rel, expectedSha] of sums.entries()) {
      assert.equal(sha256FileHex(path.join(destDir, rel)), expectedSha, `SHA256 mismatch for ${rel}`);
    }

    // Independent SQLite reader verifies clean board.sqlite: business tables present, NO private/secret tables or erased text!
    const db = new DatabaseSync(path.join(destDir, "board.sqlite"), { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      const exportedTables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(r => r.name));
      assert.ok(exportedTables.has("task"));
      assert.ok(exportedTables.has("message"));
      for (const forbidden of ["identity", "neighbor", "session", "setting", "answer", "outbox", "ballot", "key_ack", "server_key_state"]) {
        assert.equal(exportedTables.has(forbidden), false, `forbidden table ${forbidden} leaked into export`);
      }
      const msgs = db.prepare("SELECT * FROM message").all();
      assert.equal(msgs.length, 1);
      assert.equal(msgs[0].text, "Keep this public note");
      const tasks = db.prepare("SELECT * FROM task").all();
      assert.ok(tasks.some(x => x.id === task.id));
    } finally {
      db.close();
    }

    // Verify open-format text/JSONL files contain NO erased text, NO private keys, NO test keys, and README warns of erasure boundary!
    const allText = ["messages.jsonl", "messages.md", "tasks.jsonl", "tasks.md", "audit.jsonl", "README.txt"]
      .map(f => fs.readFileSync(path.join(destDir, f), "utf8"))
      .join("\n");
    assert.match(allText, /Keep this public note/);
    assert.match(allText, /Ship S149 export/);
    assert.doesNotMatch(allText, /ERASED-SECRET-PHRASE-999|SUPER-SECRET-PRIVATE-KEY-XYZ|SECRET-PEER-PIN-777|TEST-SECRET-KEY-888/);
    assert.match(fs.readFileSync(path.join(destDir, "README.txt"), "utf8"), /Future erasures.*CANNOT reach/i);

    // Verify hub.exported event carries ONLY { files, bytes } (NO destination path or content digest!).
    const expEv = hub.store.get("SELECT data FROM event WHERE kind = 'hub.exported' ORDER BY seq DESC LIMIT 1");
    assert.ok(expEv);
    const expData = JSON.parse(expEv.data);
    assert.deepEqual(Object.keys(expData).sort(), ["bytes", "files"]);
    assert.doesNotMatch(expEv.data, /archive-2026/);

    // Live service is STILL running and accepts writes after export!
    const t2 = addTask(hub, { title: "Work continues after export", zone: "core" }, "user");
    assert.ok(t2.id);

    // Separate human-confirmed decommission step: requires owner + confirm=true.
    await assert.rejects(decommission(hub, { confirm: false }, { name: "user", role: "user" }), e => e.code === "usage");
    await assert.rejects(decommission(hub, { confirm: true }, { name: "ops", role: "admin" }), e => e.code === "right");
    const notified = [];
    hub.live.memberLines = new Map([["ana.desk", {}]]);
    hub.peer = { ids: () => ["copy"], stop() {} };
    hub.ask = async function* (id, kind, body) {
      assert.equal(fs.existsSync(path.join(stateDir, "hub.down")), false);
      notified.push([id, kind, body.why]);
      yield { ok: true };
    };
    const ret = await decommission(hub, { confirm: true, stateDir }, { name: "user", role: "user" });
    assert.equal(ret.ok, true);
    assert.deepEqual(notified.sort(), [["ana.desk", "bye", "retired"], ["copy", "bye", "retired"]]);
    assert.deepEqual(ret.pending, []);
    assert.equal(fs.existsSync(path.join(stateDir, "hub.down")), true);
    assert.equal(hub.store.value("SELECT count(*) FROM identity"), 0);
    const stopEv = hub.store.get("SELECT data FROM event WHERE kind = 'hub.stopped' ORDER BY seq DESC LIMIT 1");
    assert.equal(JSON.parse(stopEv.data).why, "retired");
  });
});

test("S148 change custody through two local terminals, without transferring authority or live work", async t => {
  const { archive } = await import("../surface/program.mjs");
  const { local } = await import("../core/rights.mjs");
  async function owner() {
    const state = fs.mkdtempSync(path.join(root, "custody-"));
    const hub = kernel(t, path.join(state, dbName));
    await hub.start();
    const client = { do: (verb, args, { key }) => hub.do(verb, { args, key }, local) };
    return { hub, run: options => archive(client, { state, ...options }), state };
  }
  const old = await owner(), fresh = await owner(), h = old.hub;
  openZone(h, "core", {}, "user");
  openZone(h, "private", { isolated: true }, "user");
  openZone(h, "private.sub", {}, "user");
  addTask(h, { zone: "core", title: "Check the join" }, "user");
  addTask(h, { zone: "core", title: "Member task" }, "alice");
  const closedTask = addTask(h, { zone: "core", title: "Closed chapter task" }, "user");
  h.tables.task.set(closedTask.id, { era: "chapter-1" });
  h.tables.message.add({
    sender: "alice", kind: "announcement", v: 1, to: ["@core/*"], zone: "core",
    at: h.now(), text: "Open announcement", data: {}, plan: {}, state: "open"
  });
  h.tables.message.add({
    sender: "alice", kind: "announcement", v: 1, to: ["@core/*"], zone: "core",
    at: h.now(), text: "Closed chapter announcement", data: {}, plan: {}, state: "done", era: "chapter-1"
  });
  addTask(h, { zone: "private.sub", title: "off limits" }, "user");
  const hidden = addTask(h, { zone: "core", title: "individual matter" }, "user");
  h.tables.task.set(hidden.id, { private: 1 });
  const destination = path.join(old.state, "package");
  const preview = await old.run({ destination, action: "server.handoff" });
  assert.match(preview.say, /core/);
  assert.match(preview.say, /previous\/alice/, "confirmation preview must show exported author handles");
  assert.match(preview.say, /Open announcement/);
  assert.doesNotMatch(preview.say, /Closed chapter task|Closed chapter announcement/, "closed-chapter era rows must be excluded from preview");
  assert.doesNotMatch(preview.say, /private.sub|off limits|individual matter/);
  assert.equal(fs.existsSync(destination), false);
  for (const caller of [{ ...local, name: "other", person: "other" }, { ...local, agent: true }, { ...local, remote: true }])
    await assert.rejects(h.do("server.handoff", { args: { confirm: preview.digest } }, caller));
  addTask(h, { zone: "core", title: "New item" }, "user");
  await assert.rejects(old.run({ destination, action: "server.handoff", confirm: preview.digest }), { error: "clash" });
  const { digest } = await old.run({ destination, action: "server.handoff" });
  await old.run({ destination, action: "server.handoff", confirm: digest });
  const file = path.join(destination, "history.json"), body = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(body, /off limits|individual matter|private.sub|salt|session|device|Closed chapter task|Closed chapter announcement/);
  assert.match(body, /Check the join/);
  assert.match(body, /previous\/alice/);
  assert.match(body, /Open announcement/);
  const incoming = { source: destination, action: "server.inherit", digest };
  fs.appendFileSync(file, " ");
  await assert.rejects(fresh.run(incoming), { error: "clash" });
  assert.equal(fresh.hub.tables.zone.get("core"), undefined);
  fs.writeFileSync(file, body);
  await assert.rejects(old.run(incoming), { error: "state" });
  const accepted = await fresh.run(incoming);
  assert.equal(fresh.hub.tables.zone.get("core").auto, 0);
  assert.equal(fresh.hub.tables.zone.get("private"), undefined);
  assert.equal(fresh.hub.store.value("SELECT COUNT(*) FROM task"), 0);
  assert.equal(fresh.hub.store.value("SELECT COUNT(*) FROM granted"), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fresh.state, accepted.history))).tasks[0].by, "previous/user");
  await assert.rejects(fresh.run(incoming), { error: "state" });
});
