import { execFile } from "node:child_process";
import { problemOf } from "../../core/answer.mjs";
import { hash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ancestor, git, oid, raw, readRef, taskRef, update, zero } from "./git.mjs";
import { quarantine } from "./bundle.mjs";

function plain(text) {
  return String(text ?? "").split(/[\r\n]/).filter(s => !/^\s*(?:signed-off-by|co-authored-by|swarm-[\w-]+)\s*:/i.test(s))
    .join(" ").replace(/[\0<>]/g, "").trim();
}

export function message({ task, title, why, summary, proof_digest, agent, coauthor, model, show_model }) {
  taskRef(task);
  if (!/^sha256:[a-f0-9]{64}$/.test(proof_digest)) throw new Error("Missing task or proof identity");
  const body = [task + ": " + plain(title), plain(why), plain(summary)].filter(Boolean).join("\n\n");
  const trailers = ["Swarm-Task: " + task, "Swarm-Proof: " + proof_digest];
  if (coauthor && agent) trailers.unshift("Co-authored-by: " + plain(agent) + (show_model && model ? " (" + plain(model) + ")" : "") + " <agent@swarm.local>");
  return [body, "", ...trailers, ""].join("\n");
}

export function author({ author_mode, person, agent }) {
  if (author_mode === "agent" && agent) return { name: plain(agent), email: "agent@swarm.local" };
  if (!person?.name || !/^[^\s<>]+@[^\s<>]+$/.test(person.email)) throw new Error("Missing authorized Git author");
  return { name: plain(person.name), email: person.email };
}

function agentCommand(program, args, socket, stdin) {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, {
      env: { PATH: process.env.PATH, SSH_AUTH_SOCK: socket, SSH_ASKPASS_REQUIRE: "never" }, timeout: 15_000
    }, (error, data) => error ? reject(problemOf("state", "{why}", { why: "The SSH signing agent refused the request. Check the agent and its loaded keys." })) : resolve(data));
    child.stdin.on("error", error => { if (error.code !== "EPIPE") reject(error); });
    child.stdin.end(stdin);
  });
}

export async function signer(store, name, socket = process.env.SSH_AUTH_SOCK) {
  if (!socket?.startsWith("/") || !name) throw problemOf("state", "{why}", { why: "No local signing agent is available. Load a key in the local SSH agent before using --sign." });
  const keys = await agentCommand("ssh-add", ["-L"], socket);
  const matches = [];
  for (const line of keys.split("\n")) {
    const match = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) ([A-Za-z0-9+/=]+)(?: (.*))?$/.exec(line);
    if (!match) continue;
    const fingerprint = "SHA256:" + hash("sha256", Buffer.from(match[2], "base64"), "base64").replace(/=+$/, "");
    if (name === match[3] || name === fingerprint) matches.push({ publicKey: match[1] + " " + match[2], fingerprint });
  }
  if (matches.length !== 1) throw problemOf("usage", "{why}", { why: "Select one local SSH signing key by name or SHA256 fingerprint." });
  const [{ publicKey, fingerprint }] = matches;
  return { socket, publicKey, fingerprint, async sign(bytes) {
    const dir = await mkdtemp(join(store.dir, "sign-"));
    try {
      const file = join(dir, "signer.pub");
      await writeFile(file, publicKey + "\n", { flag: "wx" });
      const signature = await agentCommand("ssh-keygen", ["-Y", "sign", "-f", file, "-n", "swarm-attestation"], socket, bytes);
      return Buffer.from(signature).toString("base64");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } };
}

function statementFor(item) {
  const commit = oid(item.landed_commit), payloadType = "application/vnd.in-toto+json";
  const statement = { _type: "https://in-toto.io/Statement/v1", subject: [{ name: item.task, digest: { gitCommit: commit } }],
    predicateType: "https://in-toto.io/attestation/test-result/v0.1", predicate: { result: "passed", proof: item.proof_digest,
      landing: item.landing, round: item.round, epoch: item.epoch, head: item.head } };
  return { commit, payloadType, bytes: Buffer.from(JSON.stringify(statement)) };
}

async function attach(store, item, packet) {
  const { commit, bytes, payloadType } = statementFor(item);
  const envelope = JSON.parse(packet);
  if (envelope.payloadType !== payloadType || envelope.payload !== bytes.toString("base64") || !envelope.signatures?.[0]?.sig) {
    throw new Error("Unexpected attestation for this landing");
  }
  const existing = await raw(store.dir, ["notes", "--ref=swarm", "show", commit], { ok: [0, 1] });
  if (existing.code) await git(store.dir, ["notes", "--ref=swarm", "add", "-F", "-", commit], { stdin: packet });
  else {
    const saved = existing.out.toString().trimEnd();
    if (saved !== packet) throw new Error("A different attestation already exists");
  }
  return packet;
}

export async function note(item, sign) {
  const { payloadType, bytes } = statementFor(item);
  const preamble = Buffer.from("DSSEv1 " + payloadType.length + " " + payloadType + " " + bytes.length + " ");
  const sig = await sign(Buffer.concat([preamble, bytes]));
  if (!sig) throw new Error("No attestation signature");
  const envelope = { payloadType, payload: bytes.toString("base64"), signatures: [{ sig }] };
  return JSON.stringify(envelope);
}

export async function restoreNotes(store, items, packets) {
  if (items.length !== packets.length) throw new Error("Missing signed attestation");
  for (const [i, item] of items.entries()) await attach(store, item, packets[i]);
}

export async function transferNotes(store, user) {
  const ref = "refs/notes/swarm", tip = await readRef(store.dir, ref);
  if (!tip) return;
  const old = await readRef(user, ref);
  if (old === tip) return;
  if (old && !await ancestor(store.dir, old, tip)) throw new Error("The local proof notes diverged");
  await git(user, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance",
    "--", pathToFileURL(store.dir).href, ref], { file: true });
  await update({ dir: user }, ref, tip, old ?? zero);
}

export async function inLine(dir, tip, base, commit) {
  const history = (await git(dir, ["rev-list", "--first-parent", oid(tip), "--not", oid(base) + "^@"])).split("\n");
  const start = history.indexOf(base), end = history.indexOf(oid(commit));
  return start > end && end >= 0;
}

export async function reconcile(store, landing, item, expected, io) {
  if (!landing || !item || landing.state !== "landed" || item.landing !== landing.id || landing.repo !== expected.repo ||
    landing.trunk !== expected.trunk || !landing.landed_bundle || !item.landed_commit || !item.landed_base) return false;
  for (const field of ["task", "head", "proof_digest", "round", "epoch"]) {
    if (item[field] == null || JSON.stringify(item[field]) !== JSON.stringify(expected[field])) return false;
  }
  const commit = landing.actual ?? landing.made;
  if (!await inLine(store.dir, expected.tip, landing.tip, commit)) return false;
  return quarantine(store, { base: landing.tip, commit, bundle: landing.landed_bundle }, io,
    incoming => inLine(incoming.dir, commit, item.landed_base, item.landed_commit));
}
