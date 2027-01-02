// Protocol lines are strings without a trailing newline. The persisted wire is JSON.
export const empty = {
  id: "", name: "", program: "", talk: "told", env: null,
  can: { steer: false, ask: false, screen: false, move: false, live: [],
    usage: null, cost: false, context: false, limits: false, kit: [], keeps: [], before: false, inner: false },
  probe: async run => ({ version: null, signed: "unknown", why: null, accounts: [], models: [] }),
  start: (session, kit) => ({ argv: [], env: {}, files: {}, lines: [], wire: { v: 1 } }),
  read: (line, wire) => ({ facts: [], lines: [], wire }),
  write: (act, wire) => undefined,
  end: (code, wire) => ({ facts: [] })
};

export const fields = {
  observed: ["request"],
  ready: ["talk", "model", "version"], began: [], heard: ["ids"], said: ["text"],
  step: ["id", "tool", "text", "from"], stepped: ["id", "ok", "ms", "sum", "cut"],
  used: ["id", "model", "input", "read", "write", "output", "cost", "ms", "n"],
  context: ["used", "window"], limit: ["window", "used", "resets"],
  asks: ["id", "what", "tool", "detail", "choices"], asked: ["id"], compacted: [],
  fault: ["class", "code", "thing", "until", "sent", "text"],
  ended: ["how", "text"], gone: ["code"]
};

export function fact(kind, values = {}) {
  if (!Object.hasOwn(fields, kind)) throw new Error("unknown fact: " + kind);
  const row = { kind };
  for (const key of fields[kind]) row[key] = values[key] ?? null;
  if (kind === "step" && row.text != null) row.text = Array.from(String(row.text)).slice(0, 140).join("");
  // Some programs tell a command line, others the fields of a tool. The hub keeps either as one text.
  if (kind === "asks" && row.detail !== null && typeof row.detail !== "string") row.detail = JSON.stringify(row.detail);
  return row;
}
