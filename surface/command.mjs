import { hash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import timers from "node:timers/promises";
import { fail } from "../core/answer.mjs";
import { languageOf } from "../core/words.mjs";
import { guide, skills } from "./guides.mjs";
import { completion, help } from "./help.mjs";
import { lex, matchCommand, missingCommand, parse, preflight, prepare } from "./line.mjs";
import { deniedCommandMessage } from "./local.mjs";
import { waits } from "./wait.mjs";

function text(value) { return typeof value === "string" ? value : JSON.stringify(value); }

async function checkout(client, folder, result, signal) {
  const { git, oid } = await import("../modules/repo/git.mjs");
  const { ref, commit, notes, digest, bytes } = result;
  if (!/^T\d+@[a-f0-9]{32}$/.test(ref)) fail("content", "The repository export is missing.");
  const content = await client.file(ref, "", { signal });
  if (content.length !== bytes || hash("sha256", content) !== digest) fail("content", "The exported repository changed.");
  await mkdir(folder, { mode: 0o700 });
  try {
    await git(folder, ["init", "-q"], { signal });
    const bundle = join(folder, ".git", "checkout.bundle");
    await writeFile(bundle, content, { flag: "wx", mode: 0o600, signal });
    const refs = ["HEAD"];
    if (notes) refs.push("refs/notes/swarm:refs/notes/swarm");
    await git(folder, ["fetch", "--no-tags", "--no-write-fetch-head", "--", bundle, ...refs], { file: true, signal });
    await unlink(bundle);
    if (notes && await git(folder, ["rev-parse", "refs/notes/swarm"], { signal }) !== oid(notes)) fail("content", "The proof notes changed.");
    await git(folder, ["checkout", "-q", "--detach", oid(commit)], { signal });
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function saveVault(client, folder, { manifest, files }, signal) {
  if (!Array.isArray(files) || typeof manifest !== "string") fail("content", "the archive is incomplete");
  const objects = join(folder, "objects"), made = [];
  for (const { entry, version, digest, bytes, path } of files) {
    if (!/^A\d+$/.test(entry) || !Number.isSafeInteger(version) || version < 1 ||
        !/^sha256:[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(bytes) || bytes < 0 || path !== "objects/" + digest.slice(7)) {
      fail("content", "invalid archive object");
    }
  }
  await mkdir(folder, { mode: 0o700 });
  let created = false;
  try {
    await mkdir(objects, { mode: 0o700 });
    created = true;
    for (const item of files) {
      const bytes = await client.file(item.entry + "@" + item.version, "", { signal });
      if (bytes.length !== item.bytes || "sha256:" + hash("sha256", bytes, "hex") !== item.digest) {
        fail("content", "the exported bytes changed");
      }
      const path = join(folder, item.path);
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      made.push(path);
    }
    await writeFile(join(folder, "manifest.json"), manifest, { flag: "wx", mode: 0o600 });
  } catch (error) {
    for (const file of made) await unlink(file);
    if (created) await rmdir(objects);
    await rmdir(folder);
    throw error;
  }
}

async function openGuide(client, name, signal) {
  if (!name || !client.read || !client.table.functions.some(fn => fn.read === "guide")) return guide(name);
  return (await client.read("guide", { name }, { signal })).text;
}

function docs(client, argv, signal, lang = "en") {
  const { table } = client;
  const [first, ...rest] = argv;
  if (first === "guide") {
    if (rest.length > 1) fail("usage", "swarm guide [name]");
    return openGuide(client, rest[0], signal);
  }
  if (first === "completion") return completion(rest[0]);
  if (["help", "--help", "-h"].includes(first)) {
    const words = rest.filter(w => w !== "--names" && w !== "--json");
    if (rest.includes("--json") && !words.length) return JSON.stringify(table);
    return help(table, words, { names: rest.includes("--names"), lang });
  }
}

async function many(client, call, options) {
  const { plan } = await import("../core/calls.mjs");
  const { table } = client, { input, signal } = options;
  const bytes = call.args.lines === "-" ? await input() : await readFile(call.args.lines);
  if (bytes.length > 1024 * 1024) fail("large", "the batch must fit in 1 MiB");
  let source;
  try { source = new TextDecoder("utf8", { fatal: true }).decode(bytes); }
  catch { fail("usage", "supply a UTF-8 batch"); }
  const lines = [];
  for (const [i, row] of source.split(/\r\n?|\n/).entries()) {
    try {
      const { argv, as } = lex(row, { batch: true });
      if (!argv.length) continue;
      const item = parse(table, argv);
      if (Object.keys(item.form).length) fail("usage", "give common options on the batch, not individual lines");
      lines.push({ ...item, as, line: i + 1 });
    } catch (error) { throw Object.assign(error, { line: i + 1 }); }
  }
  const key = call.form.once ? "once:" + call.form.once : randomUUID();
  const dry = call.form.dry, together = call.args.together;
  const calls = lines.map(({ name, as, args }) => ({ do: name, as, args }));
  plan(table.functions, { key, calls, dry, together });
  const local = { batch: true, confined: true, cwd: client.workspace, upload: dry ? undefined : bytes => client.put(bytes, { signal }) };
  for (const item of lines) await preflight(table, item, local);
  for (const [i, item] of lines.entries()) calls[i].args = (await prepare(table, item, local)).args;
  const reply = await client.batch(calls, { key, dry, together, signal });
  return call.form.json ? text(reply) : reply.rows.map(row => row?.say ?? text(row)).join("\n");
}

export async function command(client, input, options = {}) {
  const { table } = client;
  const env = options.env ?? process.env;
  const lang = options.lang ?? languageOf(env);
  const formLang = options.lang ?? (env.SWARM_LANG ? languageOf(env) : (lang === "zh" ? "zh" : undefined));
  if (Array.isArray(input)) {
    if (options.confined && input[0] === "completion") fail("right", "this command needs a direct invocation");
    const answer = docs(client, input, options.signal, lang);
    if (answer !== undefined) {
      if (options.confined && options.input !== undefined) fail("usage", "input needs a single dash");
      return answer;
    }
  }
  let call;
  try { call = Array.isArray(input) ? parse(table, input) : input; }
  catch (error) {
    if (client.rejected && ["unknown", "usage", "content"].includes(error.error) &&
        !input.some(word => /^--(?:dry|as)(?:=|$)/.test(word))) {
      const [{ MODULES }, { rejectedName }] = await Promise.all([import("../core/modules.mjs"), import("../modules/surface/misses.mjs")]);
      const words = input.filter(word => word !== "--json");
      await client.rejected(rejectedName(MODULES, words), error.error, options.signal);
    }
    if (error.error === "unknown" && !options.confined && Array.isArray(input) && table?.functions) {
      const [{ MODULES }, { declared }] = await Promise.all([import("../core/modules.mjs"), import("../core/frame.mjs")]);
      const words = input.filter(word => word !== "--json");
      const realFn = matchCommand(declared(MODULES), words);
      if (realFn && !table.functions.some(f => f.name === realFn.name)) {
        fail("right", deniedCommandMessage(realFn));
      }
    }
    throw error;
  }
  const { name, form = {}, alias, old } = call;
  if (form.help) return help(table, name.split("."), { lang });
  if (name === "guide") return openGuide(client, call.args?.name, options.signal);
  if (name === "telemetry.on" && process.env.DO_NOT_TRACK === "1") fail("state", "DO_NOT_TRACK=1 is set; telemetry cannot be enabled");
  if (name === "telemetry.on" && process.env.SWARM_TELEMETRY === "0") fail("state", "SWARM_TELEMETRY=0 is set; telemetry cannot be enabled");
  const fn = table.functions.find(f => f.name === name);
  if (!fn) missingCommand(table);
  if (fn.offline && !options.confined && Array.isArray(input)) {
    const [{ MODULES }, { declared }] = await Promise.all([import("../core/modules.mjs"), import("../core/frame.mjs")]);
    const words = input.filter(word => word !== "--json");
    const realFn = matchCommand(declared(MODULES), words);
    if (realFn && realFn.name !== fn.name && !realFn.offline && !table.functions.some(f => f.name === realFn.name)) {
      fail("right", deniedCommandMessage(realFn));
    }
  }
  if (fn.name === "repo.get" && options.confined) fail("right", "use the local terminal to check out a repository");
  if (fn.secret && (options.confined || !options.secret)) fail("right", "this command needs a direct invocation");
  if (fn.secret && (form.once || form.dry)) fail("usage", "a secret cannot be retried or previewed");
  if (name === "batch" && !options.confined) return many(client, call, options);
  const { confined, signal } = options;
  let destination;
  const local = { confined, cwd: confined ? client.workspace : process.cwd(), input: options.input,
    onOutput: path => { destination = path; }, notice: options.notice, upload: bytes => client.put(bytes, { signal }) };
  if (confined && options.input !== undefined && !(await preflight(table, call, local)).some(slot => slot.stdin)) {
    fail("usage", "input needs a single dash");
  }
  if (name === "server.inherit") {
    if (confined || form.as || form.dry || form.once) fail("usage", "Take custody at a fresh local terminal.");
    const { archive } = await import("./program.mjs");
    const result = await archive(client, { action: name, source: call.args.directory, digest: call.args.digest, signal });
    return form.json ? text(result) : result.say;
  }
  const { args } = await prepare(table, call, local);
  if (name === "server.export" || name === "server.handoff") {
    if (confined || !destination || form.as || form.dry || form.once) fail("usage", "Export from the local terminal with a new directory.");
    const { archive } = await import("./program.mjs");
    const result = await archive(client, { action: name, destination, confirm: args.confirm, yes: args.yes, interactive: options.tty && !form.json, signal });
    return form.json ? text(result) : result.say;
  }
  if (["next", "wait"].includes(name) && options.waitSeconds && Array.isArray(input) && !input.some(word => /^--timeout(?:=|$)/.test(word))) {
    args.timeout = Math.max(1, Math.floor(options.waitSeconds) - 10);
  }
  if (name === "follow") {
    if (confined) fail("usage", "subscribe to events instead");
    const { since, ...filters } = args;
    if (since != null) filters.from = since;
    for await (const e of client.follow(filters, { signal })) options.write(form.json ? text(e) : [e.kind, e.ref, e.text].filter(Boolean).join("  "));
    return form.json ? '{"done":true}' : "";
  }
  const key = form.once ? "once:" + form.once : options.key ?? randomUUID();
  const phoneSvgOut = name === "open" && args.svg && !form.json;
  const phone = name === "open" && args.phone && options.tty && !form.json && !phoneSvgOut;
  const as = form.json || destination || phone || phoneSvgOut ? "json" : "words";
  const settings = { key, as: form.as, dry: form.dry, trace: options.trace,
    form: { as, ...(formLang && { lang: formLang }), room: form.room, tty: options.tty, alias, old, page: form.page,
      doNotTrack: name === "telemetry.show" && process.env.DO_NOT_TRACK === "1" || undefined,
      telemetryOff: name === "telemetry.show" && process.env.SWARM_TELEMETRY === "0" || undefined },
    idle: fn.waits ? ((args.timeout ?? 540) + 5) * 1000 : undefined };
  const perform = async signal => {
    signal?.throwIfAborted();
    if (name === "agent.start" && args.trust === "all") options.notice?.(lang === "zh"
      ? "使用 --trust all 后，此 Agent 将拥有与启动者相同的权限。"
      : "With --trust all, this agent can act as the person who started it.");
    options.progress?.("Running " + name.replace(".", " "));
    const run = name === "run" && !confined ? { tell: form.json ? undefined : options.tell, cwd: client.workspace ?? process.cwd() }
      : name === "enter" && !confined ? { cwd: client.workspace ?? process.cwd() } : {};
    if (name === "secret.allow" && !form.dry) {
      if (options.interactive === false) {
        fail("person", lang === "zh"
          ? "授权密钥需要交互式终端确认；请在交互式终端中运行 swarm secret allow。"
          : "Allowing a secret requires interactive terminal confirmation; run swarm secret allow from an interactive terminal.");
      }
      if (options.confirm) {
        const preview = await client.do(name, args, { ...settings, key: randomUUID(), dry: true, form: { ...settings.form, as: "json" }, signal });
        const summary = (preview?.uses ?? []).map(u => `${u.for} in ${u.zone}${u.digest ? ` (${u.digest.slice(0, 19)}…)` : ""}`).join(", ");
        const prompt = lang === "zh"
          ? `确认允许密钥 ${args.name} 用于 ${summary || args.for}？[y/N] `
          : `Allow secret ${args.name} for ${summary || args.for}? [y/N] `;
        if (!await options.confirm(prompt)) {
          fail("usage", lang === "zh" ? "已取消密钥授权。" : "Secret authorization cancelled.");
        }
      }
    }
    const direct = fn.secret ? { secret: await options.secret(), retryFor: 0 } : {};
    const result = await client.do(name, args, { ...settings, ...run, ...direct, signal });
    if (Number.isInteger(result?.exit)) options.exit?.(result.exit);
    if (name === "run") {
      options.exit?.(result.why === "time" ? 124 : result.code ?? (result.state === "passed" ? 0 : 1));
      if (form.json) return text({ ...result, done: true });
    }
    if (phoneSvgOut) {
      const { phoneSvg } = await import("./qr.mjs");
      return phoneSvg(result.url);
    }
    if (phone) {
      const { phoneCode } = await import("./qr.mjs");
      return result.url + "\n" + phoneCode(result.url);
    }
    if (name === "repo.get") {
      if (!form.dry) await checkout(client, destination, result, signal);
      return form.json ? text(result) : result.say;
    }
    if (destination) {
      if (name === "vault.export") await saveVault(client, destination, result, signal);
      else {
        const ref = result.ref ?? (result.id && result.version ? "A" + result.id + "@" + result.version : args.what);
        const content = result.text ?? await client.file(ref, "", { signal });
        await writeFile(destination, content, { flag: "wx", mode: 0o600 });
      }
      if (!form.json) return destination;
    }
    return as === "json" ? text(result) : result.text;
  };
  if (options.wait && fn.waits) return options.wait.start({ key, name, args, form }, client.window, options, perform);
  return perform(signal);
}

export function mcpClient(client) {
  const wait = waits(async (call, signal) => {
    const { functions } = await client.refresh(signal);
    if (functions.some(f => f.name === call.name && !f.issues && !f.secret && !f.final)) return client.window;
  });
  return {
    version: client.version, guides: skills, guide: (name, signal) => openGuide(client, name, signal),
    async describe(signal) { return { ...await client.refresh(signal), task: client.task }; },
    async invoke(input, options) {
      if (input.continuation) return wait.resume(input.continuation, options);
      const call = input.line ? lex(input.line) : { name: input.name, args: input.args, form: {} };
      return command(client, call, { ...options, confined: true, input: input.input, wait });
    },
    async resource({ name, args }, signal) {
      if (name === "guide") return openGuide(client, args.name, signal);
      const table = await client.refresh(signal), fn = table.functions.find(f => f.name === name && f.kind === "read");
      if (!fn) fail("missing", "no such resource");
      return text(await client.read(fn.read, args, { signal }));
    },
    watch(notify) {
      const stop = new AbortController(), { signal } = stop;
      async function watch() {
        let since, backoff = 250;
        while (!signal.aborted) {
          try {
            const emitRef = ref => {
              if (!/^(?:task\/(?:T[1-9]\d*|[a-z][a-z0-9._-]*-[1-9]\d*)|message\/\d+)$/.test(ref)) return;
              notify({ uri: "swarm://" + ref });
              const num = /^task\/[a-z][a-z0-9._-]*-([1-9]\d*)$/.exec(ref)?.[1];
              if (num) notify({ uri: "swarm://task/T" + num });
            };
            for await (const patch of client.follow({ since, rows: true }, { signal })) {
              if (patch.reset) { since = undefined; break; }
              const seenRefs = new Set();
              for (const event of patch.events ?? (patch.kind ? [patch] : [])) {
                if (event.kind?.startsWith("message.")) notify({ uri: "swarm://inbox", mail: event.kind === "message.sent" || event.kind === "message.released" });
                if (event.ref && !seenRefs.has(event.ref)) { seenRefs.add(event.ref); emitRef(event.ref); }
                if (/^(module|extension|type)\./.test(event.kind)) notify({ toolsListChanged: true });
              }
              for (const ref of Object.keys(patch.rows ?? {})) {
                if (!seenRefs.has(ref)) { seenRefs.add(ref); emitRef(ref); }
              }
              if (patch.seq !== undefined) since = patch.seq;
              backoff = 250;
            }
          } catch (error) {
            if (signal.aborted) return;
            if (error.status === 401 || error.status === 403) return notify({ revoked: true });
            if (!(error.status >= 500 || error.error === "away")) throw error;
          }
          await timers.setTimeout(backoff, undefined, { signal });
          backoff = Math.min(backoff * 2, 4000);
        }
      }
      watch().catch(error => { if (!signal.aborted) notify({ error }); });
      return () => stop.abort();
    },
    close() { wait.close(); client.close(); }
  };
}
