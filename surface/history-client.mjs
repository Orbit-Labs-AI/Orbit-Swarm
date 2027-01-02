// Same authenticated client as the CLI. No local database or owner credential is needed.
const commands = new Set(["ask","answer","say","send","write","task.add","task.take","task.hand",
  "task.pass","task.fail","history.publish"]);
const reads = new Set(["status","snapshot","list","changes","get","slice","context","receipt"]);
const clean = fields => Object.fromEntries(Object.entries(fields)
  .filter(([, v]) => v != null && (!Array.isArray(v) || v.length)));

export async function historyRequest(client, method, params = {}) {
  const { session_id, scope, filter, after, ...rest } = params;
  const query = async (name, fields = {}) => {
    if (fields.version != null) fields.version = String(fields.version);
    const { frontier, seq, ...reply } = await client.read("history." + name, clean({ ...fields, board: session_id, after }));
    return frontier ? { ...reply, after: frontier } : reply;
  };
  if (reads.has(method)) return query(method, { ...scope, ...filter, ...rest });
  if (method === "artifact") {
    const result = await query("get", { ref: params.ref, version: params.version });
    if (result.status === "pending") return result;
    const { entry } = result;
    const id = /^artifact\/(\d+)$/.exec(entry.ref)?.[1];
    if (!id || !Number.isSafeInteger(entry.version) || !entry.data.digest)
      throw Object.assign(Error("expected a pinned artifact"), { status: 400 });
    // Keep the existing authorized read, including its normal reading receipt.
    const file = await client.read("artifact", { what: ["A" + id + "@" + entry.version] });
    if (file.version !== entry.version || file.digest !== entry.data.digest)
      throw Object.assign(Error("the artifact version changed"), { status: 409 });
    const { version, digest, bytes, type, text } = file;
    return { ...result, artifact: { version, digest, bytes, type, text } };
  }
  if (!["submit","input"].includes(method)) throw Error("unknown history request");
  const { once, command, refs = [], preconditions = {}, manifest } = params;
  if (method === "input") {
    const info = await query("status");
    if (info.status === "pending") return info;
    if (!info.active || info.session_id !== session_id) throw Error("wrong board or inactive session");
    const key = [manifest.actor, manifest.request, manifest.stage].join(":");
    const result = await client.do("history.input", { manifest }, { once: key });
    return { ...await query("receipt", { key: "once:" + key }), entry: result.data ?? result };
  }
  if (!once || !commands.has(command?.verb)) throw Error("a supported command and once key are required");
  // Avoid changing the idempotency digest when the same command is retried after a new read.
  const state = await query("status");
  if (state.status === "pending") return state;
  if (!state.active || state.session_id !== session_id) throw Error("wrong board or inactive session");
  const history = { session_id, refs, preconditions };
  try {
    const result = await client.do(command.verb, { ...command.args, history }, { once });
    const receipt = await query("receipt", { key: "once:" + once });
    const pending = result?.pending || result?.queued || result?.pendingReview;
    return { ...receipt, ...(pending && { status: "pending" }), result: result?.data ?? result };
  } catch (e) {
    if (![400,403,404,409,422].includes(e.status)) throw e;
    return { v: 1, session_id, status: e.status === 409 ? "conflict" : "rejected", reason: e.message };
  }
}
