// A pretended swarm for looking at the page: node test/trial.mjs [SCENE] [PORT] [ROOT]. Scenes: lively (goes on by itself every second or two), deep (the same with zones in zones), wide (forty zones side by side), small (one zone, three sessions),
// large (14 zones, a hundred sessions, long names), empty, the path of a scene of one's own (tools/pictures/harbour.en.mjs), or that of a board.db, which is copied and only read. A change in web/ is served at once. Whoever starts it from a script, with a line
// of its own, gets {cookie, names} there, signs his browser in with it and finds what a scene of his own has called NAMES; at a terminal the browser opens by itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const [scene = "lively", port = process.env.SWARM_PORT ?? "4890", given] = process.argv.slice(2), root = given ?? fs.mkdtempSync(path.join(os.tmpdir(), "swarm-trial-")), CODE = path.resolve(import.meta.dirname, "..");
const mark = path.join(root, "trial"), isBack = fs.existsSync(mark); // a trial that was stopped goes on where it was
if (given && fs.existsSync(given) && !isBack) throw new Error("ROOT is a new folder of its own: " + given + " is there already");
fs.mkdirSync(path.join(root, "state"), { recursive: true });
fs.writeFileSync(mark, scene);
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
for (const key of ["PI_SESSION_FILE", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION", "ORBIT_ZONE", "REX_BLOCK", "REX_SERVER"]) delete process.env[key];
Object.assign(process.env, { SWARM_HOME: path.join(root, "home"), SWARM_ROOT: root, SWARM_PORT: port, SWARM_INBOXES: path.join(root, "inbox"), SWARM_PI_SESSIONS: path.join(root, "pi"), MCP_POOL_HOME: path.join(root, "pool") });
const load = (file) => import(CODE + "/" + file);
const { DB: dbFile } = await load("core/paths.mjs");
const isCopy = scene.endsWith(".db");
if (isCopy) {
  for (const end of ["", "-wal"]) if (fs.existsSync(scene + end)) fs.copyFileSync(scene + end, dbFile + end);
  const srcObjects = path.join(path.dirname(path.resolve(scene)), "objects");
  if (fs.existsSync(srcObjects)) fs.cpSync(srcObjects, path.join(root, "state", "objects"), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite"), db = new DatabaseSync(dbFile);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='file_mark'").get()) db.exec("DELETE FROM file_mark");
  if (db.prepare("SELECT 1 FROM session WHERE ended IS NULL LIMIT 1").get()) {
    db.exec("UPDATE session SET block = NULL, tab = NULL, state = 'closed', ended = coalesce(ended, since) WHERE ended IS NULL");
  }
  db.close();
}
const { login } = await load("core/door.mjs"), { local } = await load("core/rights.mjs");
const { begin } = await load("core/main.mjs"), { pageServer, Program } = await load("core/http.mjs"), { lineFor } = await load("modules/board.mjs");
const own = scene.endsWith(".mjs") && await import(path.resolve(scene)), isPlayed = !isBack && (own || ["lively", "deep", "wide", "small", "large"].includes(scene)), clock = Date.now;
if (isPlayed) Date.now = () => own ? own.BEGAN : clock() - 10 * 3_600_000; // the clock of a hub never goes back, so one whose last hours are played opens before them
const { hub } = await begin({ db: dbFile, port: null });
Date.now = clock;
hub.clock.sync();
let server = null;
/** Whoever opens a trial on this machine comes in without a link: instead of "no" the address answers with a login. */
function letIn(req, res) {
  const { writeHead } = res;
  if (req.method === "GET" && /^\/(?:$|\?)/.test(req.url)) res.writeHead = (status, ...rest) => {
    if (status !== 401) return writeHead.call(res, status, ...rest);
    const end = res.end, code = login(hub, local);
    res.end = () => end.call(res, `<!doctype html><script>location.replace("/enter"+location.search+"#${code}"+location.hash)</script>`);
    return writeHead.call(res, 200, { "content-type": "text/html", "cache-control": "no-store" });
  };
}
async function serve() {
  await server?.shut();
  server = pageServer(hub, { program: new Program(CODE + "/web"), owner: true, line: lineFor });
  server.server.prependListener("request", letIn);
  await new Promise((done, wrong) => server.server.once("error", wrong).listen(Number(port), "127.0.0.1", done));
}
hub.setTo("dispatch", false);
// hours go by in a moment here, so every job that comes round would be told as overdue, and the copy at night keeps everybody from writing for a moment: a trial needs none of them
hub.tx(() => hub.store.run("UPDATE housekeeping SET check_at = NULL"));
hub.setTo("sampling", false);
hub.hand = async () => true;
let waiting = 0;
fs.watch(CODE + "/web", { recursive: true }, () => { clearTimeout(waiting); waiting = setTimeout(() => serve().then(() => console.log("web again", new Date().toISOString()), console.error), 250); });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
const names = isPlayed && await (own || await import("./scene.mjs")).play(hub, scene, load);
hub.clock.sync();
await serve();
const origin = "http://127.0.0.1:" + port;
if (process.send) process.on("disconnect", () => process.exit(0)).send({ cookie: await (await import("./login.mjs")).signInAt(origin), names });
console.log("ready " + origin + " in " + root);
