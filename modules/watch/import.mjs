import { chunk } from "../../core/object.mjs";
import { boundary } from "../context/read.mjs";
import { upload } from "../context/upload.mjs";

// Use the normal writer and guard, never let an archive install live rows or trigger an old delivery.
export async function importItem(hub, kind, row, source, caller) {
  const { title, zone, digest } = row;
  const commit = caller.commit ?? (fn => hub.tx(fn));
  if (kind === "task") {
    const task = commit(() => hub.modules.task.add(hub, { zone, title, kind: row.kind, why: row.why }, caller.name));
    return { kind, id: task.id, ref: "task/" + task.id };
  }
  if (kind === "message") {
    const message = commit(() => hub.modules.message.send(hub, {
      from: caller, type: "note", zone, to: ["@" + caller.name], text: row.text
    }));
    return { kind, id: message.id, ref: "message/" + message.id };
  }
  const input = { zone, type: row.kind, title, path: row.place || "/recovered/A" + row.id };
  if (!digest) input.text = row.body;
  else {
    const scope = { device: caller.end ?? hub.ledger?.id ?? "here", who: caller.name, boundary: boundary(hub, zone) };
    const { bytes: length } = source.info(digest);
    for (let offset = 0; offset < length || !offset; offset += chunk) {
      const bytes = Math.min(length - offset, chunk);
      const stream = source.stream(digest, { from: offset, to: offset + bytes });
      await upload(hub, scope, digest, stream, { length, bytes, offset: length > chunk ? offset : undefined });
    }
    Object.assign(input, { digest, bytes: length });
  }
  const { id, version } = await hub.modules.context.write(hub, input, caller);
  return { kind, id, version, ref: "artifact/" + id, digest };
}
