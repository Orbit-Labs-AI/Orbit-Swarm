import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { say } from "../core/words.mjs";
import { quay, tides } from "./crossing.mjs";
import { editNote } from "./desks.mjs";
export { seconds } from "./crossing.mjs";
export { story } from "./story.mjs";

const listed = names => names.map(name => JSON.stringify(name)).join(", ");

export const scale = ({ piers }, factor, distance) => `export const units = ${factor};
export const scale = distance => ${distance};

export const ports = [${listed(piers)}];
`;

export const unit = ({ zoom }) => `import assert from "node:assert/strict";
import { scale, units } from "./map.mjs";
assert.equal(scale(3), 3 * units, ${JSON.stringify(zoom.unit)});
`;

const zoom = "coastline/zoom", pins = "coastline/pins";

function commit(file, body, why) {
  const git = (...args) => execFileSync("git", ["-c", "user.name=Map desk", "-c", "user.email=map@example.invalid", ...args],
    { timeout: 4000, encoding: "utf8", stdio: "pipe" }).trim();
  writeFileSync(file, body);
  git("add", "--", file);
  // Dispatch may pause a shift after the commit but before its hand-in.
  if (git("diff", "--cached", "--name-only", "--", file)) git("commit", "-qm", why);
  return git("rev-parse", "HEAD");
}

/** The labels in their three wordings: an initial, the whole name, and the name with a prefix that the legend explains. */
function markers({ prefix, legend, hands }, revision) {
  const name = ["name[0]", "name", JSON.stringify(prefix) + " + name"][revision - 1];
  const explained = revision === 3 ? "export const legend = " + JSON.stringify(legend) + ";\n" : "";
  return ["export const marker = name => " + name + ";\n" + explained, hands[revision - 1]];
}

function build(swarm, task, words, draftLabels) {
  const { id, round } = task, { legend } = words;
  const fixed = round > 1;
  if (id === zoom || id === pins) {
    const file = id === zoom ? "map.mjs" : "pins.mjs";
    const [text, note] = id === pins ? markers(words.pins, draftLabels ? Math.min(round, 3) : 3)
      : [scale(words, 2, fixed ? "distance * units" : "distance + units"), fixed ? words.zoom.again : words.zoom.first];
    const head = commit(file, text, note);
    swarm("task", "hand", id, note, "--commit", head);
    return note;
  }
  const note = legend[id] ?? task.title;
  if (!legend[id] && existsSync(".git")) {
    const file = "notes-" + id.replace(/[^a-z0-9_-]/gi, "-") + ".md";
    const head = commit(file, note + "\n", task.title);
    swarm("task", "hand", id, note, "--commit", head);
    return note;
  }
  swarm("task", "hand", id, note);
  return note;
}

function verify(swarm, task, words) {
  const { id } = task;
  if (id === zoom && !readFileSync("map.mjs", "utf8").includes("units = 2;")) throw Error(words.zoom.lost);
  if (id === pins) {
    const text = readFileSync("pins.mjs", "utf8"), initial = text.includes("name[0]");
    const why = initial ? words.pins.initial : !text.includes("legend") ? words.pins.unsaid : null;
    if (why) {
      swarm("check", "judge", "T" + task.n, initial ? "names" : "labels", "fail", why, "--saw", "pins.mjs:1");
      return why;
    }
  }
  if (id === "coastline") {
    const map = readFileSync("map.mjs", "utf8"), labels = readFileSync("pins.mjs", "utf8");
    if (!map.includes(listed(words.piers)) || !labels.includes(JSON.stringify(words.pins.prefix) + " + name")) throw Error(words.chart.lost);
    swarm("task", "pass", id, words.chart.seen, "--file", "map.mjs", "--file", "pins.mjs");
    return words.chart.seen;
  }
  const noteFile = "notes-" + id.replace(/[^a-z0-9_-]/gi, "-") + ".md";
  const [reason, ref] = id === zoom ? [words.zoom.seen, "map.mjs:2"]
    : id === pins ? [words.pins.seen, "pins.mjs:1"]
    : [say(words.legend.seen, { what: words.legend[id] ?? task.title }), existsSync(noteFile) ? noteFile + ":1" : "result:1"];
  swarm("task", "pass", id, reason, "--saw", ref);
  return reason;
}

let invitedVote = false, pendingVote = null;

function converse(swarm, me, task, words, prompt, turn) {
  const { vote, survey } = words;
  const inviteEditor = voteId => {
    if (invitedVote || !voteId) return;
    const editor = swarm("task", "show", pins).owner;
    if (!editor) return;
    invitedVote = true;
    swarm("say", say(vote.call, { n: voteId }), "--to", "@" + editor, "--urgent");
  };
  const notes = [...prompt.matchAll(/\[#(\d+)\] from [^\n,]+, (question|vote|relay)\b/g)];
  for (const [, n, kind] of notes) {
    if (kind === "question" && me.role === "plan") {
      swarm("answer", n, words.plan.prefix);
      if (!invitedVote) {
        const voteId = pendingVote ?? (swarm("message", "list", "--type", "vote", "--state", "open")?.rows ?? [])[0]?.id;
        if (voteId) inviteEditor(voteId);
      }
    }
    if (kind === "vote" && me.role === "plan") {
      swarm("answer", n, "--choice", vote.square, vote.grid);
      // Two matching ballots close a vote early. Invite the label editor after the first comparison.
      pendingVote = n;
      inviteEditor(n);
    }
    if (kind === "vote" && task.id === zoom) swarm("answer", n, "--choice", vote.circle, vote.clear);
  }
  const called = new RegExp(RegExp.escape(vote.call).replace("\\{n\\}", "(\\d+)")).exec(prompt);
  if (task.id === pins && called) swarm("answer", called[1], "--choice", vote.circle, vote.room);
  if (me.name === "sounder" && task.id === "key") return survey.found + survey.so;
  if (task.id === pins && turn === 1) {
    swarm("ask", words.pins.ask, "--to", "@core/plan");
    return words.pins.asked;
  }
  if (task.id === "key" && turn === 1) {
    swarm("agent", "start", survey.ask, "--name", "sounder", "--harness", "play", "--model", "play-review");
    return survey.asked;
  }
  if (task.id === "key" && prompt.includes(survey.found)) {
    const args = ["send", "vote", vote.ask, "--to", "@core/plan,@core/build", "--urgent", "--set", "options=" + vote.circle + "," + vote.square, "--set", "need=3"];
    for (let tries = 0; ; tries++) {
      try {
        swarm(...args);
        break;
      } catch (error) {
        const text = String(error.stderr ?? "") + String(error.stdout ?? "") + String(error.message ?? "");
        if (!/need exceeds the number of readers|More answers are asked for than there are readers|需要的答复数超过了收件人数/.test(text) || tries >= 40) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
      }
    }
  }
}

// Play runs inside the assigned checkout. It knows no hub API or owner credentials.
export function act(swarm, prompt, turn, words, { draftLabels } = {}) {
  const me = swarm("me");
  const task = me.task && swarm("task", "show", me.task);
  if (task?.kind === "docs") return editNote(swarm, me, task, words, commit, prompt);
  if (me.zone === "quay" && ["ada", "ben", "cora", "pilot"].includes(me.name)) return quay(swarm, me, words, prompt, turn);
  if (me.zone === "tides" && (!task || ["crossings", "crossings/windows", "fares", "shelter"].includes(task.id) || task.spec?.words === words.tides.order))
    return tides(swarm, me, task, words);
  if (!task || task.kind === "fix") return words.patience;
  if (prompt.includes("Resolve the merge conflict")) return words.repo.clash;
  if (me.role === "verify") return verify(swarm, task, words);
  const response = converse(swarm, me, task, words, prompt, turn);
  if (response) return response;
  if (me.role !== "plan") return task.state === "doing" ? build(swarm, task, words, draftLabels) : words.handed;
  const points = () => {
    const raw = swarm("point", "list", me.task);
    return (Array.isArray(raw) ? raw : raw?.rows ?? []);
  };
  const planFor = list => {
    const all = list.length ? list : [{ n: "1", v: 1, words: task.title }];
    const rawZones = swarm("zone", "list");
    const zones = Array.isArray(rawZones) ? rawZones : rawZones?.rows ?? [];
    const preferred = zones.find(z => z.id === "atlas") ?? zones.find(z => z.id !== "core" && z.id !== "swarm") ?? zones[0];
    const zone = me.zone || preferred?.id || "core";
    const zoneTitle = zones.find(z => z.id === zone)?.title || zone[0].toUpperCase() + zone.slice(1);
    const sections = all.map(p => [
      `### req-t${task.n}-p${String(p.n).replace(/[^a-z0-9-]/gi, "-").toLowerCase()}: ${p.words}`,
      `type: research`,
      `why: Requested by the user.`,
      `covers: ${p.n}@${p.v ?? 1}`,
      `done when:`,
      `- Completed and verified for point ${p.n}.`
    ].join("\n")).join("\n\n");
    const book = `# ${task.title}\n\n## ${zone}: ${zoneTitle}\n\n${sections}\n`;
    writeFileSync("plan.md", book);
    swarm("plan", "load", "plan.md", "--request", me.task);
    return words.plan.whole;
  };
  const missing = () => points().filter(p => p.accepted == null && !p.mark && !p.tasks?.length);
  if (turn > 1) {
    const open = missing();
    return open.length ? planFor(open) : words.plan.same;
  }
  if (task.spec?.words && task.spec.words !== words.order) return planFor(missing());
  const draft = words.book.replace("covers: 3\n", "").replace("covers: 2, 3", "covers: 2");
  writeFileSync("plan.md", draft);
  const first = swarm("write", "core:/plans/T" + task.n + ".md", "plan.md", "--type", "context/plan", "--task", me.task);
  const load = () => swarm("plan", "load", "plan.md", "--request", me.task, "--base", String(first.version));
  let rejection;
  try { load(); }
  catch (error) {
    const reason = error.stderr + error.stdout;
    if (!/no task covers point 3/i.test(reason)) throw error;
    rejection = words.plan.gap;
  }
  if (!rejection) throw Error("The incomplete plan was accepted");
  swarm("say", rejection, "--to", "@user", "--zone", "core");
  writeFileSync("plan.md", words.book);
  load();
  return words.plan.whole;
}
