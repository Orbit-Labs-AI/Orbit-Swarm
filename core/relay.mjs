import { records } from "./link.mjs";
import { fail } from "./rights.mjs";
import { releaseMember } from "./transfer.mjs";

const methods = new Set(["agent", "run", "mail", "object", "state", "lease", "renew", "release", "bye"]);

export async function* respond(hub, op, body, from, stream) {
  const answer = hub.live.answers?.get(op);
  const controller = new AbortController();
  const stop = () => controller.abort();
  stream.once("close", stop);
  const signal = AbortSignal.any([hub.signal, controller.signal]);
  try {
    if (answer) {
      for await (const row of await answer(body, from, signal)) {
        signal.throwIfAborted();
        yield JSON.stringify(row) + "\n";
      }
    } else if (["state", "lease", "renew", "release"].includes(op)) {
      const row = await hub.modules.resource.receive(hub, op, body, from);
      yield JSON.stringify(row) + "\n";
    } else throw fail(404, "nothing here");
  } finally { stream.off("close", stop); }
}

function register(hub, op) {
  if (!hub.peer || ["object", "state", "lease", "renew", "release"].includes(op)) return;
  hub.peer.handle(op, (body, end, stream) => respond(hub, op, body, { end, person: "user", trust: "swarm" }, stream));
}

export function bindAnswers(hub) {
  for (const op of hub.live.answers?.keys() ?? []) register(hub, op);
}

export function answer(hub, op, run) {
  if (!methods.has(op) || typeof run !== "function") throw Error("unknown line operation");
  const replies = hub.live.answers ??= new Map();
  if (replies.has(op)) throw Error("a handler already owns " + op);
  replies.set(op, run);
  register(hub, op);
  return () => replies.delete(op);
}

export async function* ask(hub, end, op, body, { signal = hub.signal } = {}) {
  signal.throwIfAborted();
  if (!methods.has(op)) throw fail(404, "nothing here");
  if (op === "state" && hub.live.memberClient?.connectedTo(end)) {
    yield await hub.live.memberClient.request(op, body, 8000);
    return;
  }
  const lines = hub.live.memberLines, member = lines?.get(end);
  let stream;
  if (member) {
    const current = () => {
      const row = hub.tables.device.get(end);
      return lines.get(end) === member && row?.kind === "node" && row.state === "open" &&
        (row.until == null || row.until > hub.now());
    };
    stream = await releaseMember(hub, current, () => member.stream(op, body, signal));
  } else {
    const peer = hub.peer?.links?.get(end);
    if (!peer || peer.info?.paused || peer.sealed) throw fail(503, "the machine is offline");
    stream = await peer.stream(op, body, signal);
    if (op === "object") { yield* stream; return; }
  }
  for await (const { entry } of records(stream)) {
    if (member && member !== lines.get(end)) throw fail(503, "the machine disconnected");
    yield entry;
  }
}
