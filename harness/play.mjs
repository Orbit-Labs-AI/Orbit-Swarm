import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { AGENTS, CODE } from "../core/paths.mjs";
import { languageOf } from "../core/words.mjs";
import { acp } from "./acp.mjs";
import { fact } from "./shape.mjs";

const adapter = acp({ id: "play", name: "Play", program: process.execPath, keeps: ["look", "asks"],
  start: [import.meta.filename], screen: [import.meta.filename, "screen", "{talk}"] });

function log(id) {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error("invalid play conversation");
  return path.join(AGENTS, id, "play.jsonl");
}

function entries(id, from = 0) {
  const file = log(id);
  if (!fs.existsSync(file)) return { rows: [], next: from };
  const fd = fs.openSync(file, "r");
  try {
    const data = Buffer.alloc(fs.fstatSync(fd).size - from);
    const n = fs.readSync(fd, data, 0, data.length, from);
    const end = data.subarray(0, n).lastIndexOf(10) + 1;
    const rows = data.toString("utf8", 0, end).split("\n").filter(Boolean).map(JSON.parse);
    return { rows, next: from + end };
  } finally { fs.closeSync(fd); }
}

export const play = {
  ...adapter,
  probe: async () => ({ version: "1", signed: "yes", accounts: ["play"], models: [
    { id: "play", family: "play", name: "Play", levels: ["low", "medium", "high", "xhigh", "max"] },
    { id: "play-review", family: "play-review", name: "Play reviewer", levels: ["low", "medium", "high", "xhigh", "max"] }
  ] }),
  start(s, kit) {
    const init = adapter.start(s, kit);
    init.argv.push("acp", s.name);
    const scene = path.join(AGENTS, "atlas.json");
    if (fs.lstatSync(scene, { throwIfNoEntry: false })?.isFile()) {
      const { pace, language } = JSON.parse(fs.readFileSync(scene, "utf8"));
      init.argv.push("atlas", String(pace), s.role, s.zone ?? "", s.task ?? "", language);
    }
    return init;
  },
  async talks({ since = 0, id } = {}) {
    const talks = [];
    for (const name of id ? [id] : await fs.promises.readdir(AGENTS)) {
      if (!/^[a-z0-9_-]+$/i.test(name)) continue;
      const file = log(name);
      if (!fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory()) continue;
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (info?.isFile() && info.size && info.mtimeMs >= since) talks.push({ id: name, at: info.mtimeMs });
    }
    return talks;
  },
  record(id, from = 0) {
    const { rows, next } = entries(id, from);
    return { next, facts: rows.map(({ text }) => fact("said", { text })) };
  },
  async *spoken(id, { from = 0 } = {}) { for (const [i, entry] of entries(id).rows.entries()) if (i >= from) yield { n: i + 1, ...entry }; }
};

async function run(mode, name, scene, pace, role, zone, task, language) {
  const input = createInterface({ input: process.stdin });
  let talk = name, turn, job, part = 0;
  const save = (who, text, extra) => fs.appendFileSync(log(talk), JSON.stringify({ at: Date.now(), who, text, turn: part, ...extra }) + "\n", { mode: 0o600 });
  const briefPattern = /^You are (?:[a-z]+ in |[^\n,]+, [a-z]+ in the swarm\. Read )/m;
  const isBrief = entry => Boolean(entry.brief) || (entry.who === "person" && briefPattern.test(entry.text));
  if (mode === "screen") {
    const visible = entries(talk).rows.filter(entry => !isBrief(entry));
    if (visible.length) {
      for (const entry of visible) console.log(entry.who + ": " + entry.text);
    } else {
      const zh = languageOf(process.env) === "zh";
      console.log(zh ? `已接入 ${talk}。输入消息对话，输入 /exit 返回。` : `Attached to ${talk}. Type a message, or /exit to return.`);
    }
    for await (const text of input) {
      if (text === "/exit") break;
      save("person", text);
      console.log("received");
    }
    return;
  }
  const file = path.join(AGENTS, name, "story.json");
  const story = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  const atlas = scene === "atlas" ? await import("../surface/atlas.mjs") : null, told = await atlas?.story(language);
  if (atlas && !process.env.SWARM_DOOR) throw Error("The map requires an assigned agent door.");
  let timer;
  const swarm = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), ...args, "--json"],
    { encoding: "utf8", timeout: 25_000, stdio: "pipe" }));
  const send = message => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const reply = (id, result) => send({ id, result });
  const update = (sessionUpdate, data) => send({ method: "session/update",
    params: { sessionId: talk, update: { sessionUpdate, ...data } } });
  const words = (who, text) => update(who + "_message_chunk", { content: { type: "text", text } });
  function finish(stopReason = "end_turn") {
    clearTimeout(timer);
    if (!turn) return;
    const id = turn;
    turn = null;
    try {
      if (stopReason === "end_turn" && atlas) job.say = atlas.act(swarm, job.say, part, told, story[0]);
      if (stopReason === "end_turn") for (const args of job.commands ?? []) {
        if (!process.env.SWARM_DOOR) throw Error("play commands require an assigned door");
        execFileSync(process.execPath, [path.join(CODE, "bin/swarm"), ...args], { timeout: 25_000, stdio: "pipe" });
      }
      update("tool_call_update", { toolCallId: String(id), status: stopReason === "end_turn" ? "completed" : "failed",
        content: [{ type: "text", text: String(job.result ?? job.say ?? "") }] });
      if (stopReason === "end_turn") {
        words("agent", job.say);
        save("agent", job.say);
      }
      update("usage_update", { used: part * 16, size: 8192 });
      reply(id, { stopReason, usage: { inputTokens: 10, outputTokens: 6, cachedReadTokens: 0, cachedWriteTokens: 0 } });
    } catch (e) {
      if (atlas) save("error", e.message + " " + (e.stdout ?? ""));
      send({ id, error: { code: -32603, message: e.message, data: { class: "program" } } });
    }
  }
  for await (const line of input) {
    const { method, params, id, result } = JSON.parse(line);
    if (method === "initialize") reply(id, { protocolVersion: 1, agentInfo: { version: "1" }, agentCapabilities: { loadSession: true } });
    if (method === "session/load" || method === "session/new") {
      talk = params.sessionId ?? name;
      for (const row of entries(talk).rows) {
        part = Math.max(part, row.turn ?? 0);
        words(row.who === "agent" ? "agent" : "user", row.text);
      }
      reply(id, { sessionId: talk, configOptions: [{ id: "mode", currentValue: "plan", options: [{ value: "plan" }] }] });
    }
    if (method === "session/prompt") {
      const text = params.prompt[0].text;
      job = { say: text, ...story[part++] };
      turn = id;
      save("person", text, part === 1 && briefPattern.test(text) ? { brief: true } : undefined);
      words("user", text);
      update("tool_call", { toolCallId: String(id), title: job.tool ?? "play", kind: "other" });
      if (job.wait) continue;
      if (job.recall) job.say = entries(talk).rows.find(row => row.who === "person")?.text ?? "";
      if (job.die) process.exit(1);
      if (job.fail) {
        turn = null;
        send({ id, error: { code: -32603, message: job.fail } });
      }
      else if (job.ask) {
        const toolCall = typeof job.ask === "object"
          ? { title: job.ask.title ?? job.ask.what ?? "permission", name: job.ask.tool ?? job.ask.name, rawInput: job.ask.rawInput ?? job.ask.detail }
          : { title: job.ask, ...(job.tool && { name: job.tool }), ...(job.rawInput && { rawInput: job.rawInput }) };
        send({ method: "session/request_permission", id: "permission", params: {
          sessionId: talk, toolCall, options: ["allow_once", "allow_always", "reject_once"]
            .map(kind => ({ kind, optionId: kind })) } });
      }
      else if (atlas && +pace > 0)
        timer = setTimeout(finish, 1000 * +pace * atlas.seconds(name, role, zone, task, part));
      else finish();
    }
    if (method === "session/cancel") finish("cancelled");
    if (id === "permission") finish(result?.outcome?.optionId?.startsWith("allow_") ? "end_turn" : "refusal");
  }
}

if (import.meta.main) await run(...process.argv.slice(2));
