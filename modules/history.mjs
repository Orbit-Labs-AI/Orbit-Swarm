import { randomUUID } from "node:crypto";
import { atTerminal, fail } from "../core/rights.mjs";
import { generation } from "../core/restore.mjs";
import { current } from "./task/round.mjs";
import { capture, control, sql, tables } from "./history/archive.mjs";
import { project, reader, status } from "./history/projection.mjs";
import { recordInput } from "./history/execution.mjs";

function toggle(hub, active) {
  const prior = control(hub);
  if (!!prior?.active === active) return status(hub);
  if (active && hub.ledger) {
    for (const name of hub.peer.copies()) {
      if (name === hub.ledger.name) continue;
      if (!hub.peer.links.get(name)?.info?.capabilities?.includes("history-v1"))
        throw fail(409, "all board replicas must be online and support history-v1");
    }
  }
  const ledger = hub.ledger ?? hub.localLedger;
  if (!ledger) throw fail(503, "the board is not ready");
  const board = prior?.board ?? hub.peer?.own?.generation?.board ?? generation(hub).board;
  const boundaries = [...prior?.boundaries ?? [], { active, at: hub.now(), cut: ledger.vector() }];
  const fields = { board, epoch: (prior?.epoch ?? 0) + Number(active), boundaries, active: Number(active) };
  if (prior) hub.tables.history_control.set(1, fields);
  else hub.tables.history_control.add({ id: 1, ...fields });
  return status(hub);
}

function validate(hub, caller, args, { session_id, preconditions = {}, refs = [] }) {
  const state = control(hub);
  if (!state?.active || session_id !== state.board) throw fail(409, "shared session inactive or changed");
  if (!Array.isArray(refs) || refs.length > 64 || refs.some(id => typeof id !== "string") ||
      !preconditions || Array.isArray(preconditions) || typeof preconditions !== "object" ||
      Object.keys(preconditions).some(k => !["task","round","epoch","slot","state"].includes(k)))
    throw fail(400, "invalid history references or preconditions");
  const view = reader(hub, caller);
  if (Object.keys(preconditions).length) {
    const { slot, round, epoch, state, task: expected } = preconditions;
    if ([slot, state, expected].some(x => x !== undefined && (typeof x !== "string" || !x)) ||
        round !== undefined && (!Number.isSafeInteger(round) || round < 1) ||
        epoch !== undefined && (!Array.isArray(epoch) || epoch.length !== 2 ||
          epoch.some(n => !Number.isSafeInteger(n) || n < 0)))
      throw fail(400, "invalid assignment preconditions");
    const id = args.task ?? args.id ?? (args.n && view.object("message", args.n)?.task);
    const task = id && view.object("task", id);
    if (!task || expected && task.id !== expected || slot && !Object.hasOwn(task.given ?? {}, slot) ||
        state && task.state !== state ||
        !current(hub, task, { round, epoch }, slot)) throw fail(409, "stale assignment");
  }
  return [...new Set(refs)].map(target => {
    if (!view.visible(hub.tables.history_entry.get(target))) throw fail(404, "no visible citation");
    return { kind: "cites", target };
  });
}

const queryFields = "--board:text --after:text*";
const filters = "--zone:zone --task:text --actor:text --kind:text --ref:text --thread:int";
const about = { board: "Shared session identity", after: "Required commit receipts",
  actor: "Identity that contributed the entry", cursor: "Last authorized position",
  budget: "Maximum UTF-8 bytes for shared context", version: "Pinned object version",
  at: "Fixed snapshot position", key: "Original once key", kind: "Entry type", thread: "Root message number",
  stream: "Native stream identifier for the calling program" };

function read(method, say, args = "", example = "") {
  return { command: "history." + method, right: "see", say, about,
    args: [args, queryFields].filter(Boolean).join(" "), eg: ["swarm history " + method + example],
    run(window, { board, ...params }, caller) {
      const args = { session_id: board, ...params };
      const { after, ...result } = window.access ? window.sharedHistory(method, args) : project(window, caller, method, args);
      // The HTTP transport reserves "after" for its own channel receipt.
      return after ? { ...result, frontier: after } : result;
    } };
}

export const history = {
  name: "history", skill: "swarm-context", needs: ["task", "context", "message", "session"], sql, tables,
  captureHistory: capture, validate, project,
  verbs: {
    "history.enable": { right: "own", place: "*", at: "lead", say: "start retaining shared task history",
      eg: ["swarm history enable"], run: hub => toggle(hub, true) },
    "history.disable": { right: "own", place: "*", at: "lead", say: "pause shared task history",
      eg: ["swarm history disable"], run: hub => toggle(hub, false) },
    "history.publish": {
      right: "work", at: "zone", say: "share a task result or failure summary with its evidence",
      args: "<task:task> <text:text...> --kind:(result,failure,progress)=result",
      about: { kind: "Category of task update" }, eg: ["swarm history publish T1 Tests passed"],
      run(hub, { task, text, kind }, caller) {
        if (!control(hub)?.active) throw fail(409, "shared session inactive");
        if (Buffer.byteLength(text) > 2048) throw fail(413, "publish a summary of at most 2048 bytes");
        const t = hub.tables.task.get(task);
        if (!t || t.held || t.era) throw fail(409, "task unavailable");
        const id = randomUUID();
        hub.contribute({ id, kind: "contribution." + kind, ref: "task/" + task, actor: caller.name,
          task, zone: t.zone, version: t.round, summary: text, links: caller.citations ?? [],
          data: { epoch: t.epoch, round: t.round } });
        hub.touch("task/" + task);
        return { id };
      }
    },
    "history.input": {
      right: "own", place: "*", at: "here", say: "record evidence from a trusted local input adapter",
      args: "<manifest:json>", eg: [`swarm history input '{"request":"request-id"}'`],
      run(hub, { manifest }, caller) {
        if (!atTerminal(caller)) throw fail(403, "requires the local execution adapter");
        return recordInput(hub, manifest);
      }
    }
  },
  reads: {
    "history.status": read("status", "show shared session identity and retention periods"),
    "history.snapshot": read("snapshot", "current visible objects and their shared history position", filters),
    "history.list": read("list", "page through a fixed history snapshot", filters + " --at:text --page:text --limit:int", " --at POSITION"),
    "history.changes": read("changes", "read committed history since a position", "--cursor:text --limit:int", " --cursor POSITION"),
    "history.receipt": read("receipt", "locate the commit of a previous submission", "--key:text", " --key KEY"),
    "history.get": read("get", "retrieve an entry or pinned object version", "--ref:text --version:text", " --ref ENTRY"),
    "history.slice": read("slice", "trace the evidence behind a contribution", "--ref:text", " --ref ENTRY"),
    "history.context": read("context", "preview shared input for an assignment", "--task:text --budget:int --stream:text", " --task T12")
  }
};
