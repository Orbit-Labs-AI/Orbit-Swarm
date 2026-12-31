import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { MODULE_FILE, registerTypes } from "./frame.mjs";
import { Store } from "./store.mjs";
import { Hub } from "./hub.mjs";
import { MODULES } from "./modules.mjs";
import { through } from "./rights.mjs";

const { source, modules, userFiles = [], id } = workerData;
const store = new Store(source, { readOnly: true });
const hub = new Hub(store).use(...MODULES.filter(m => modules.includes(m.name)));
for (const file of userFiles) {
  try {
    const loaded = await import(pathToFileURL(file).href);
    const fallback = path.basename(file, ".mjs");
    const mod = loaded.default ?? loaded[fallback] ?? Object.values(loaded).find(v => v && typeof v === "object" && typeof v.name === "string");
    if (mod && typeof mod.name === "string" && !Object.hasOwn(hub.modules, mod.name)) {
      if (!mod[MODULE_FILE]) Object.defineProperty(mod, MODULE_FILE, { value: file });
      hub.use(mod);
    }
  } catch {}
}
await registerTypes(hub);
if (id) hub.ledger = { id };

function checkpoint() {
  using writer = new DatabaseSync(source, { timeout: 0 });
  writer.exec("PRAGMA synchronous=NORMAL; PRAGMA checkpoint_fullfsync=ON");
  using copy = writer.prepare("PRAGMA wal_checkpoint(PASSIVE)");
  return copy.get();
}

parentPort.on("message", async ({ name, args, caller, at }) => {
  try {
    hub.now = () => at;
    const value = caller ? await through(hub, caller).read(name, args, caller) : checkpoint();
    parentPort.postMessage({ value });
  } catch (error) {
    const { status, code, message } = error;
    parentPort.postMessage({ error: { status, code, message } });
  }
});
