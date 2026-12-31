import { pathToFileURL } from "node:url";

const [file, moduleName, watchName] = process.argv.slice(2);

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

async function main() {
  const settings = await readStdin();
  const loaded = await import(pathToFileURL(file).href);
  const mod = loaded.default?.name === moduleName ? loaded.default
    : loaded[moduleName]?.name === moduleName ? loaded[moduleName]
    : Object.values(loaded).find(v => v && typeof v === "object" && v.name === moduleName);
  const spec = mod?.watch?.[watchName];
  if (typeof spec?.look !== "function") {
    throw Error(`watch "${watchName}" not found in module "${moduleName}"`);
  }
  const res = await spec.look(settings);
  const out = {
    ok: Boolean(res?.ok),
    what: res?.what != null ? String(res.what) : null,
    class: typeof res?.class === "string" ? res.class : null,
    next: res?.next != null ? String(res.next) : null,
    pid: process.pid
  };
  process.stdout.write(JSON.stringify(out) + "\n");
}

main().catch(err => {
  const out = {
    ok: false,
    what: String(err?.message ?? err),
    class: "machine",
    next: null,
    pid: process.pid
  };
  process.stdout.write(JSON.stringify(out) + "\n");
});
