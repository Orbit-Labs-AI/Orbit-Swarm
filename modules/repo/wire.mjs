import { ancestor, branch, git, oid, raw, readRef, update, zero } from "./git.mjs";

const limit = 50 << 20;

function lines(bytes) {
  const result = [];
  let at = 0;
  while (at < bytes.length) {
    const length = bytes.toString("ascii", at, at + 4);
    if (!/^[\da-f]{4}$/i.test(length)) throw new Error("Invalid Git response");
    const size = parseInt(length, 16);
    if (!size) { at += 4; continue; }
    if (size < 4 || at + size > bytes.length) throw new Error("Incomplete Git response");
    result.push(bytes.toString("utf8", at + 4, at + size).trimEnd());
    at += size;
  }
  return result;
}

async function packets(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 8 << 20) throw new Error("Git response too large");
    chunks.push(chunk);
  }
  return lines(Buffer.concat(chunks));
}

export function wire(store, { url, token, signal }) {
  const { dir } = store;
  const authorize = async () => "Basic " + Buffer.from("x-access-token:" + await token()).toString("base64");
  async function request(path, body) {
    const headers = { authorization: await authorize() };
    if (body) headers["content-type"] = "application/x-git-receive-pack-request";
    const response = await fetch(url + "/" + path, { method: body ? "POST" : "GET", headers, body,
      redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Git transfer failed: " + response.status);
    }
    return packets(response);
  }
  return {
    async read(source, target, expected) {
      const pin = "refs/swarm/incoming/" + branch(source);
      await git(dir, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules",
        "--negotiation-tip=" + store.ref, "--", url, "+refs/" + source + ":" + pin],
        { signal, http: { url, authorization: await authorize() } });
      const head = oid(await readRef(dir, pin));
      if (expected && head !== oid(expected)) throw new Error("Remote head changed");
      if (target) {
        const old = await readRef(dir, target);
        if (old !== head) await update(store, target, head, old ?? zero);
      }
      return head;
    },
    async write(name, expected, next, base) {
      const ref = "refs/heads/" + branch(name), old = expected == null ? zero : oid(expected);
      const value = next == null ? zero : oid(next);
      if (value !== zero && (!await ancestor(dir, oid(base), value) || old !== zero && !await ancestor(dir, old, value))) {
        throw new Error("Only fast-forward publication is permitted");
      }
      const advertised = await request("info/refs?service=git-receive-pack");
      const capabilities = advertised.find(line => line.includes("\0"))?.split("\0")[1]?.split(" ") ?? [];
      if (!capabilities.includes("report-status") || value === zero && !capabilities.includes("delete-refs")) {
        throw new Error("No conditional Git update available");
      }
      const head = advertised.find(line => line.slice(41).split("\0")[0] === ref)?.slice(0, 40) ?? zero;
      if (old !== head || old === value) return { status: 409 };
      // GitHub REST cannot compare the old object ID. Receive-pack checks this pair under its ref lock.
      const cmd = Buffer.from(old + " " + value + " " + ref + "\0report-status\n");
      const payload = [Buffer.from((cmd.length + 4).toString(16).padStart(4, "0")), cmd, Buffer.from("0000")];
      if (value !== zero) {
        const range = value + "\n^" + oid(base) + "\n";
        const { out } = await raw(dir, ["pack-objects", "--stdout", "--revs"], { stdin: range, max: limit, signal });
        payload.push(out);
      }
      const [unpack, result] = await request("git-receive-pack", Buffer.concat(payload));
      if (unpack === "unpack ok" && result === "ok " + ref) return { status: 200 };
      if (result?.startsWith("ng " + ref + " ")) return { status: 409 };
      throw new Error("Unconfirmed Git transaction");
    },
  };
}
