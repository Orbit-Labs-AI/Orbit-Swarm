import { parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { Store } from "../../core/store.mjs";
import { Hub } from "../../core/hub.mjs";
import { MODULES } from "../../core/modules.mjs";
import { CLASSES, CODES } from "../trouble/codes.mjs";

const targets = {
  machine: "machine/demo", network: "line/demo", allowance: "account/demo", provider: "provider/play@here",
  refusal: "task/T1", hang: "session/slow", crash: "session/gone", test: "check/C1",
  repository: "repo/demo", hub: "site/demo.mjs#run", data: "store/demo", access: "device/demo"
};

// This example never starts services, notices, dispatch, peer lines or real harnesses.
let now = Date.now(), retries = 0;
const timers = new Map(), results = [];
if (!parentPort || !workerData?.example || workerData.example !== process.env.SWARM_ROOT) throw Error("Start through swarm doctor --drill");
const hub = new Hub(new Store(join(workerData.example, "example.db")), { now: () => now }).use(...MODULES);
hub.at = (key, at, run) => at == null ? timers.delete(key) : timers.set(key, { at, run });
hub.modules.session.recover = () => { retries++; };
hub.tables.zone.add({ id: "demo", title: "Example", opened: now, isolated: 0, auto: false });
hub.tables.session.add({ name: "play", zone: "demo", hub: "here", model: "play", role: "build", state: "idle", since: now });

try {
  for (const cls of CLASSES) {
    const provider = cls === "provider";
    const { code } = Object.values(CODES).find(c => c.class === cls);
    const fields = { class: cls, zone: "demo", code, thing: targets[cls] };
    const { trouble } = hub.modules.trouble.take(hub, {
      ...fields, kind: provider ? "session.waiting" : "trouble.reported",
      data: { sent: "no" }, ref: provider ? "session/play" : fields.thing, level: 2, by: provider ? "play" : "hub", text: "Example: " + code
    }, { strict: true });
    const noticed = trouble?.class === cls && trouble.code === code && trouble.first === now;
    if (provider && noticed) {
      const retry = timers.get("trouble " + trouble.id);
      if (retry) { now = retry.at; await retry.run(); }
    }
    const handled = trouble && hub.tables.trouble.get(trouble.id).state;
    // A successful check has to match the original cause through the ordinary proof handler,
    // enter the watch window, and close to solved only on clean expiry.
    hub.emit("run.passed", { ...fields, by: "hub", level: 0, data: { thing: fields.thing, code } });
    const afterProof = trouble && hub.tables.trouble.get(trouble.id);
    if (afterProof?.state === "watched") {
      const watchTimer = timers.get("trouble " + trouble.id);
      if (watchTimer) {
        timers.delete("trouble " + trouble.id);
        now = watchTimer.at;
        await watchTimer.run();
      }
    }
    const closed = !!trouble && hub.tables.trouble.get(trouble.id).state === "solved";
    results.push({ class: cls, code, noticed, handled, ...(provider && { retried: retries === 1 }), closed });
  }
} finally {
  await hub.close();
  hub.store.close();
}
parentPort.postMessage(results);
