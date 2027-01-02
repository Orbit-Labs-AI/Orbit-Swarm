// Usage: node test/slow/shared-history-interop.mjs /path/to/python-sdk /path/to/python
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { pair } from "../pair.mjs";

const layer = resolve(process.argv[2]);
const history = join(layer, "tests", "history");
assert.deepEqual(readFileSync(join(history, "shared-v1.json")), readFileSync(new URL("../shared-v1.json", import.meta.url)));
const peers = await pair();
const data = r => r.data ?? r;
try {
  const hub = peers.a.client;
  await hub.do("set", { name: "dispatch", value: "false" });
  await hub.do("history.enable");
  const { door } = data(await hub.do("program.add", { name: "pyreader", zone: ["core"], right: "work" }));
  const task = data(await hub.do("task.add", { zone: "core", title: "Check SDK" })).id;
  await hub.do("history.publish", { task, text: "Node v2" });
  const where = "core:/check.md";
  const first = data(await hub.do("write", { where, text: "Published text version one." }));
  await hub.do("write", { where, text: "Current text version two.", base: [1] });
  const { stdout } = await promisify(execFile)(resolve(process.argv[3]), [join(history, "swarm_interop.py")], {
    cwd: layer, timeout: 30000,
    env: { ...process.env, PYTHONPATH: layer, ORBIT_HISTORY_TASK: task, ORBIT_ARTIFACT_ID: String(first.id), SWARM_DOOR: door,
      ORBIT_HISTORY_BRIDGE: resolve(import.meta.dirname, "../../surface/history-bridge.mjs") }
  });
  const { checked, published, batches } = JSON.parse(stdout);
  const trace = await hub.read("history.slice", { ref: checked });
  assert.deepEqual(trace.entries.map(e => e.id), [published, checked]);
  assert.ok(trace.entries.every(e => e.actor === "pyreader"));
  console.log("OK", batches, "pages, two-way Python / Node interoperability");
} finally { await peers.close(); }
