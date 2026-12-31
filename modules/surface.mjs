import { spawn } from "node:child_process";
import { hash, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { createScreenBridge } from "./surface/screen.mjs";
import { cohortSQL, openedSkills } from "./surface/cohorts.mjs";
import { guide, skills } from "../core/guides.mjs";
import { OFFLINE_COMMANDS } from "../core/offline-commands.mjs";
import { taken } from "../core/address.mjs";
import { checkFilters } from "./view.mjs";
import { login } from "../core/door.mjs";
import { rememberRevokedPin } from "../core/browser.mjs";
import { CODE, PORT } from "../core/paths.mjs";
import { fail } from "../core/answer.mjs";
import { accessReviewAdvice } from "../core/restore.mjs";
import { blockedAdvice } from "../core/watch-policy.mjs";
import { atTerminal, levels, may } from "../core/rights.mjs";
import { observe, misses, missSQL } from "./surface/misses.mjs";
export { observe };
let drillRunner = null;
export function registerDrill(fn) { drillRunner = typeof fn === "function" ? fn : null; }
function runSkillDrill(spec, signal) {
  if (drillRunner) return drillRunner(spec, signal);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(CODE, "surface", "drill.mjs")], {
      stdio: ["pipe", "pipe", "pipe"], signal
    });
    let out = "", err = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { err += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) return reject(new Error(err.trim() || "skill drill exited with code " + code));
      try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
    });
    child.stdin.end(JSON.stringify(spec ?? {}));
  });
}

const day = 86400000;
const offline = () => fail("place", "this command runs at the terminal, not on the hub");
const personal = (_, who) => ({ person: who.person });
function openTarget(hub, what) {
  if (!what) return "";
  const ref = String(what).trim();
  const notice = /^N(\d+)$/i.exec(ref);
  if (notice) return "#/notices?item=" + notice[1];
  const task = /^T(\d+)$/i.exec(ref);
  if (task) {
    const row = hub.tables.task?.first("WHERE number = ?", Number(task[1]));
    return "#/tasks" + (row ? "?open=" + encodeURIComponent("task/" + row.id) : "");
  }
  if (/^#\/[\w/?=&%-]+$/.test(ref)) return ref;
  fail("usage", "name a notice or task such as N12 or T5, or omit it to open the board");
}

function open(hub, { phone, what }, who) {
  const enrolled = phone && who.proof === "device" && who.end && hub.tables.device.get(who.end)?.kind === "node";
  if (who.name !== who.person || who.proof !== "terminal" && !enrolled) fail("person", "open the board from the local terminal");
  const external = !!phone, address = hub.live.public?.url;
  if (external && (!hub.live.public?.pages || !address)) fail("state", "enable outside pages before opening on a phone");
  const localPort = hub.live.browser?.port ?? (hub.live.instance ? null : (PORT ?? 4724));
  if (!external && !localPort) fail("state", "the local web page is disabled; start the hub with a non-zero SWARM_PORT");
  const host = /^N\d+$/i.test(what) ? "localhost" : "127.0.0.1";
  const origin = external ? new URL(address.replace(/^wss:/, "https:")).origin : "http://" + host + ":" + localPort;
  if (external && !origin.startsWith("https://")) fail("state", "outside pages require HTTPS");
  const target = openTarget(hub, what);
  const code = login(hub, who, { external });
  return { id: "page", url: origin + "/enter#" + code + target };
}

function actor(caller) {
  if (!caller.person || caller.name !== caller.person || caller.person === "guest") fail("person", "only a person can manage a program");
  return caller.person;
}

function owned(hub, caller, name) {
  const person = actor(caller), row = hub.tables.program.get(name);
  if (row?.person !== person || row.dropped != null) fail("missing", "there is no such program");
  return row;
}

function cut(hub, name) {
  for (const device of hub.tables.device.all("WHERE kind='program' AND session=? AND state='open'", name)) {
    rememberRevokedPin(hub, device.pin);
    hub.tables.device.set(device.id, { cut: hub.now(), state: "cut", pin: null });
  }
}

function save(hub, args, caller, create) {
  const { name } = args, person = actor(caller), now = hub.now();
  if (create && (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || taken(hub, name))) fail("usage", "choose another program name");
  const old = create ? undefined : owned(hub, caller, name);
  const zones = [...new Set(args.zone ?? old?.zones)];
  const level = args.right === undefined ? old?.level ?? 2 : levels.indexOf(args.right);
  const days = Math.min(hub.setting("programDays"), 90);
  const until = args.ends ?? old?.until ?? now + days * day;
  if (level < 1 || level > 3) fail("usage", "programs can see, say or work");
  if (!Number.isSafeInteger(until) || until <= now || until > now + days * day) fail("usage", "choose a deadline within " + days + " days");
  if (!zones.length || zones.some(id => !may(hub, caller, levels[level], id) || hub.tables.zone.get(id)?.state !== "open" ||
      hub.modules.zone.boundaryOf(hub, id))) fail("missing", "that zone is not available to a program");

  const token = args.token ? randomBytes(32).toString("base64url") : undefined;
  const bearer = !!(old?.token || token);
  const remoteDoor = !bearer && caller.end && hub.tables.device?.get(caller.end)?.kind === "node" ? caller.end : undefined;
  let doorPath;
  if (!bearer && !remoteDoor) {
    if (typeof hub.door !== "function") fail("away", "the program door is not available");
    try { doorPath = hub.door(name); }
    catch (error) { fail("state", error.message); }
  }
  const title = args.title ?? old?.title ?? name;
  const row = { name, person, title, zones, level, until, token: bearer };
  const identity = { name, person, origin: "program", zone: zones[0], title };
  if (create) {
    hub.tables.session.add({ ...identity, ...(remoteDoor && { end: remoteDoor }), role: "program", state: "idle", since: now, hub: (hub.ledger ?? hub.localLedger)?.name ?? "here" });
    hub.tables.program.add(row);
  } else {
    hub.tables.session.set(name, identity);
    hub.tables.program.set(name, row);
  }
  if (token) {
    cut(hub, name);
    const id = randomUUID();
    hub.tables.device.add({ id, session: name, kind: "program", person, state: "open", pin: hash("sha256", token, "hex"), at: now, until });
    hub.tables.session.set(name, { end: id });
  } else if (bearer) {
    const { end } = hub.tables.session.get(name);
    const device = hub.tables.device.get(end);
    if (!device || device.state !== "open" || device.until <= now) fail("state", "rotate this program's token");
    hub.tables.device.set(end, { until });
  }
  return { id: name, ends: until, ...(token && { token }), ...(doorPath && { door: doorPath }) };
}

function drop(hub, { name, why }, caller) {
  owned(hub, caller, name);
  cut(hub, name);
  hub.tables.program.set(name, { dropped: hub.now() });
  hub.tables.session.set(name, { state: "closed", ended: hub.now(), why });
  return { id: name, say: name + " is no longer connected" };
}

function programs(hub, { all }, caller) {
  const now = hub.now();
  const list = hub.tables.program.all("WHERE person=? ORDER BY name", actor(caller));
  return { rows: list.filter(p => all || (p.dropped == null && p.until > now)).map(p => ({
    id: p.name, title: p.title, state: p.dropped != null ? "dropped" : p.until <= now ? "expired" : "open",
    zone: p.zones, right: levels[p.level], ends: p.until, touched: p.touched
  })) };
}

function set(hub, args, who) {
  const { name, value, zone } = args;
  if (!hub.settings.has(name)) fail("missing", "there is no setting " + name);
  const { line, validate, zoned } = hub.settings.get(name);
  if (zone && !zoned) fail("usage", line ? "set this description for the whole board" : name + " applies to the whole board; omit --zone");
  let parsed;
  if (value !== undefined) {
    if (typeof hub.setting(name) === "string" && !value.startsWith('"')) parsed = value;
    else {
      try { parsed = JSON.parse(value); }
      catch { fail("usage", "give a JSON value for " + name); }
    }
    if (line) {
      if (typeof parsed !== "string" || /[\r\n\u2028\u2029]/u.test(parsed) || [...parsed].length > line)
        fail("usage", "use one line of at most {limit} characters", { limit: line });
      parsed = parsed.trim();
    }
    validate?.(parsed, who, hub);
  }
  hub.setTo(name, parsed, zone);
  hub.settings.get(name).afterSet?.(hub, parsed, who, zone);
  const result = hub.setting(name, zone);
  hub.emit("setting.changed", { by: who.name, zone, level: 1, data: { name, what: hub.settings.get(name).say } });
  return { name, value: result, say: name + " = " + JSON.stringify(result) };
}

function settings(hub, { words = "" }) {
  const query = words.toLowerCase().split(/\s+/);
  const rows = [...hub.settings].filter(([name, spec]) => query.every(word => (name + " " + spec.say).toLowerCase().includes(word)))
    .map(([name, spec]) => ({ name, value: hub.setting(name), preset: spec.value, say: spec.say }));
  return { rows };
}

export const surface = {
  name: "surface", createScreenBridge, observe, openedSkills, skill: "swarm-start", needs: ["member", "zone", "session"],
  sql: cohortSQL + missSQL + "CREATE TABLE IF NOT EXISTS program(name TEXT PRIMARY KEY, person TEXT NOT NULL, title TEXT NOT NULL," +
    "zones TEXT NOT NULL, level INTEGER NOT NULL, until INTEGER NOT NULL, touched INTEGER, dropped INTEGER, token INTEGER NOT NULL DEFAULT 0);",
  tables: {
    program: { key: "name", json: ["zones"], writer: "group", sees: "person IN (SELECT name FROM me)" },
    skill_call: { key: "day", local: true, sees: "zone IN (SELECT zone FROM reach WHERE level>=4)" },
    miss: { key: "day", local: true, sees: "zone IN (SELECT zone FROM reach WHERE level>=4) OR (zone='' AND (SELECT admin_all FROM meta))" }
  },
  settings: {
    programDays: { global: true, value: 90, say: "Maximum lifetime in days of a program identity",
      validate(days) {
        if (!Number.isInteger(days) || days < 1 || days > 90) fail("usage", "choose 1 to 90 days");
      } },
    missDays: { value: 180, say: "Days to remember anonymous command mistakes" }
  },
  events: { "setting.changed": { keep: "year" } },
  jobs: {
    "drill.skill": { at: "here", died: "repeat", tries: [], most: 1, limit: 300000, async run(_hub, job, signal) {
      return runSkillDrill(job.data, signal);
    } }
  },
  verbs: {
    ...Object.fromEntries(Object.entries(OFFLINE_COMMANDS).map(([name, fn]) => [name, { ...fn, at: "here", run: offline }])),
    "drill.skill": { at: "here",
      right: "own", waits: true, place: personal, args: "<name> --model --harness --spend? --budget:num",
      about: { harness: "Harness to run the paired tasks with", spend: "Authorize paid model calls for a real-model drill", budget: "Maximum dollar ceiling for a paid drill (default 2)" },
      say: "Try five paired tasks with and without a bundled skill in an isolated swarm",
      eg: ["swarm drill skill swarm-message", "swarm drill skill swarm-task --harness pi --model claude-sonnet-4 --spend --budget 2"],
      run(hub, { name, model = "play", harness, spend = false, budget }, caller) {
        actor(caller);
        if (model !== "play") {
          if (!spend || !atTerminal(caller)) fail("person", "paid model drill requires --spend and local owner terminal confirmation");
          const cap = budget ?? 2;
          if (!Number.isFinite(cap) || cap <= 0 || cap > 50) fail("usage", "choose a positive budget up to 50 dollars");
        }
        if (!skills().some(page => page.name === name)) fail("missing", "choose a bundled skill from swarm guide");
        const data = model === "play"
          ? { name, model, ...(harness && { harness }) }
          : { name, model, ...(harness && { harness }), spend: true, budget: budget ?? 2 };
        return hub.order("drill.skill", { by: caller.name, key: caller.key, data });
      }
    },
    set: { at: "setting", right: "admin", place: args => args.zone ?? "*", args: "<name> [value:text...] --zone:zone",
      say: "Change a setting here or for a zone; omit the value to reset it", eg: ["swarm set callRate 40"], run: set },
    open: { at: "here", right: "own", place: personal, issues: true, preview: false, args: "[what] --phone? --svg? --browser?=true",
      about: { what: "Optional notice or task to open directly, such as N12 or T5", svg: "Print the login QR code as a standalone SVG image" },
      say: "Open the board with a one-time link",
      eg: ["swarm open --no-browser", "swarm open N12"], run: open, words: result => result.url },
    keep: { at: "here", right: "own", offline: true, run: offline, say: "Run the keeper in the foreground", eg: ["swarm keep"] },
    up: { at: "here", right: "own", offline: true, run: offline, say: "Start the keeper and the hub, even after a deliberate stop", eg: ["swarm up"] },
    down: { at: "here", right: "own", offline: true, run: offline, say: "Stop the hub until swarm up", args: "--agents?",
      about: { agents: "Also stop the managed agents" }, eg: ["swarm down"] },
    restart: { at: "here", right: "own", offline: true, run: offline, say: "Reload the running hub", eg: ["swarm restart"] },
    server: { at: "here", right: "own", offline: true, run: offline, say: "Check health, back up, or restore into an empty root",
      args: "[action:text...] --approve? --import? --yes? --erased:text --ack-gap?",
      about: { approve: "Approve the pending access review", import: "Read the backup key from standard input",
        yes: "Confirm permanent server retirement", erased: "Path to the erasure records", "ack-gap": "Acknowledge missing erasure history" },
      eg: ["swarm server", "swarm server leave", "swarm server try", "swarm server restore /path/to/backup", "swarm server backup-key show",
        "swarm server access-review", "swarm server retire --yes"] },
    "server.leave": { at: "here", right: "own", offline: true, run: offline, args: "",
      say: "Unlink this member device from its server while keeping local tools", eg: ["swarm server leave"] },
    completion: { at: "here", right: "see", offline: true, run: offline, say: "Print the completion script for your shell",
      args: "<shell:(zsh,bash,fish)>", eg: ["swarm completion zsh"] },
    batch: { at: "here", right: "see", offline: true, run: offline, skill: "swarm-script", args: "<lines:local> --together?", say: "Run one command per line",
      eg: ["swarm batch orders.txt --once orders-1"] },
    mcp: { at: "here", right: "see", offline: true, run: offline, skill: "swarm-script", waits: true, args: "[server]", say: "Serve MCP for an agent without a shell", eg: ["swarm mcp"] },
    "program.add": { at: "lead", right: "own", place: personal, issues: true, preview: false, skill: "swarm-script", say: "Give a script or bot an identity of its own",
      args: "<name> --zone!:zone, --right:(see,say,work)=say --ends:time=90d --token? --title:text",
      about: { ends: "Expiry time; defaults to the program lifetime at issuance, at most 90 days" },
      eg: ["swarm program add triage --zone core"], run: (hub, args, caller) => save(hub, args, caller, true) },
    "program.set": { at: "lead", right: "own", place: personal, issues: true, preview: false, skill: "swarm-script", say: "Change a program's zones or deadline, or rotate its token",
      args: "<name:agent> --zone:zone, --right:(see,say,work) --ends:time --token?",
      eg: ["swarm program set triage --ends 30d"], run: (hub, args, caller) => save(hub, args, caller, false) },
    "program.drop": { at: "lead", right: "own", place: personal, skill: "swarm-script", say: "End a program, its door and its token",
      args: "<name:agent> [why:text...]", eg: ['swarm program drop triage "no longer needed"'], run: drop }
  },
  reads: {
    state: { command: "state", right: "see", args: "--zone:zone --machine:machine", skill: "swarm-start",
      say: "Work, people, machines and decisions in this window", eg: ["swarm state", "swarm state --zone core"],
      run(view, args, caller) {
        checkFilters(view, view.reads.get("state"), args);
        const { counts, zones: visible, tasks, sessions, machines, talk, queue, notices, accessReviewPending, blockedBy } = view.read("boot", args, caller);
        const reach = view.access?.reach;
        const zones = reach ? visible.filter(z => reach.has(z.id)) : visible;
        if (reach && !args.zone && !args.machine) {
          for (const { id, state } of view.leadZones()) zones.push({ id, state });
        }
        return { counts, zones, sessions, machines, talk, queue, notices, ...(accessReviewPending && { accessReviewPending }), ...(blockedBy && { blockedBy }),
          tasks: tasks.map(({ id, number, zone, title, state, owner, type }) => ({ id, number, zone, title, state, owner, type })) };
      },
      words({ counts, zones, sessions, machines, notices, tasks, accessReviewPending, blockedBy }, lang) {
        const zh = lang === "zh";
        const { open, ...states } = counts.tasks;
        const openRequests = (tasks ?? []).filter(t => t.type === "request").length;
        const byState = Object.entries(states).map(([state, n]) => n + " " + state).join(zh ? "、" : ", ");
        const reqNote = openRequests ? (zh ? `（另有 ${openRequests} 项需求进行中）` : ` (${openRequests} open ${openRequests === 1 ? "request" : "requests"})`) : "";
        const taskLine = zh
          ? `${open} 项进行中任务${reqNote}${byState ? "：" + byState : ""}。`
          : `${open} open ${open === 1 ? "task" : "tasks"}${reqNote}.${byState ? " " + byState : ""}`;
        const lines = [
          zones.length
            ? (zh ? `${zones.length} 个分区，${sessions.length} 个活跃会话` : zones.length + " zones, " + sessions.length + " active sessions")
            : (zh ? "尚无打开的分区" : "no zone is open"),
          ...zones.filter(z => z.title == null && z.state).map(z => z.id + ": " + z.state),
          taskLine,
          ...(blockedBy ? [blockedAdvice(blockedBy, lang)] : []),
          ...(accessReviewPending ? [accessReviewAdvice(lang)] : []),
          zh
            ? `${counts.questions} 个待答问题，${counts.notices} 条待处理通知，${counts.errors} 个错误`
            : counts.questions + " questions without an answer, " + counts.notices +
              (counts.notices === 1 ? " notice for you, " : " notices for you, ") + counts.errors + " errors",
          ...machines.slice(0, 5).map(m => m.id + (zh ? "：占用 " : ": ") + Math.round(m.cpu ?? 0) + (zh ? "%" : "% busy")),
          ...(notices ?? []).slice(0, 5).map(n => (n.form === "read" ? (zh ? "通知：" : "Notice: ") : (zh ? "决定：" : "Decision: ")) + n.title.slice(0, 80)),
          ...sessions.slice(0, 6).map(s => s.name + " " + s.state + ": " + (s.note ?? s.step ?? "").slice(0, 70))
        ];
        if (sessions.length > 6) lines.push(zh ? "更多：swarm agent list" : "More: swarm agent list");
        return lines.join("\n");
      }
    },
    settings: { right: "admin", place: "*", command: "setting.list", args: "[words:text...]",
      say: "Settings, their current value and preset", eg: ["swarm setting list disk"],
      row: r => [r.name, JSON.stringify(r.value), JSON.stringify(r.preset), r.say], run: settings },
    table: { right: "see", command: "help", offline: true, run: offline, args: "[name...] --names?", skill: "swarm-start",
      say: "All commands, a group or a single command", eg: ["swarm help", "swarm help task"] },
    guide: { right: "see", command: "guide", offline: true, query: args => args, run: (_window, args) => ({ text: guide(args.name) }), args: "[name]", skill: "swarm-start",
      say: "A page for each area and role", eg: ["swarm guide", "swarm guide swarm-start"] },
    events: { right: "see", command: "follow", offline: true, run: offline, about: { until: "Rule expression that stops following" }, args: "[of:thing...] --kind, --zone:zone --mine? --since:time --until:rule --limit:int",
      say: "Events as they happen", eg: ["swarm follow --kind task.done --limit 1"] },
    programs: { right: "own", place: personal, command: "program.list", args: "--all?", skill: "swarm-script", say: "Your programs, their permissions and expiry",
      eg: ["swarm program list"], row: p => [p.id, p.state, p.zone.join(","), p.right, p.ends], run: programs },
    misses
  }
};
