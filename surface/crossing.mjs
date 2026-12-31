import { writeFileSync } from "node:fs";
import { say } from "../core/words.mjs";

const guide = "quay:/guide.md", board = "tides:/departures.md";

export function quay(swarm, { name, task }, { piers, quay: words }, prompt, turn) {
  if (name === "ada") {
    swarm("write", "quay:/boarding.md", "--text", words.boarding);
    swarm("say", words.boarding, "--to", "@pilot");
    swarm("task", "hand", task, words.boarding);
    return words.boarding;
  }
  if (name === "pilot") {
    if (turn === 1) {
      swarm("write", guide, "--text", words.guide);
      swarm("send", "relay", words.relay, "--to", "@ben,@cora");
      swarm("ask", words.where, "--to", "@user",
        "--option", "bay|" + words.choices[0].join("|"),
        "--option", "cove|" + words.choices[1].join("|"),
        "--recommend", "bay", "--because", words.because);
      return words.asked;
    }
    // Ada's note about the other pier may come in the same prompt: only the words of the answer count.
    const [, answer] = /from user, answer[^\n]*((?:\n\|[^\n]*)+)/.exec(prompt) ?? [];
    if (answer) {
      const [west, east] = piers, lower = answer.toLowerCase();
      const chosen = /\bchosen:\s*([a-z0-9_-]+)/i.exec(answer)?.[1]?.toLowerCase();
      const at = (pier, key) => {
        const i = lower.indexOf(pier.toLowerCase()), j = lower.search(new RegExp(`\\b${key}\\b`));
        return i >= 0 && j >= 0 ? Math.min(i, j) : Math.max(i, j);
      };
      const westAt = at(west, "bay"), eastAt = at(east, "cove");
      const pickedEast = chosen ? chosen === "cove" : eastAt >= 0 && (westAt < 0 || eastAt < westAt);
      const plan = say(words.walk, { pier: pickedEast ? east : west });
      swarm("write", "quay:/departure.md", "--text", plan);
      swarm("say", plan, "--to", "@quay/*");
      return plan;
    }
    return words.known;
  }
  const relay = /\[#(\d+)\] from pilot, relay/.exec(prompt), { from, to, hint, first } = words[name];
  if (relay) {
    const { text } = swarm("read", guide + "@1");
    swarm("write", guide, "--text", text.replace(from, to), "--base", "1");
    swarm("answer", relay[1], hint);
    return hint;
  }
  const note = turn === 1 ? first : words.still;
  if (turn !== 1) swarm("read", guide);
  swarm("say", note, "--to", "@pilot");
  return note;
}

export function tides(swarm, me, task, { piers, tides: words }) {
  const { id, round } = task;
  if (me.role === "plan") {
    writeFileSync("sailings.md", words.book);
    swarm("plan", "load", "sailings.md", "--request", id);
    return words.planned;
  }
  if (me.role === "verify") {
    if (id === "crossings") {
      const { text } = swarm("read", board);
      const clear = piers.every(name => text.includes(name));
      const why = clear ? words.clear : words.vague;
      writeFileSync("review.md", text + "\n\n" + why);
      swarm("check", "judge", "T" + task.n, "clarity", "pass", why, "--value", clear ? "5" : "3", "--file", "review.md");
      return why;
    }
    const reason = id === "crossings/windows" ? words.hours : words[id];
    swarm("task", "pass", id, reason, "--saw", "result:1");
    return reason;
  }
  if (task.state !== "doing") return words.handed;
  const note = id === "crossings/windows" ? words.windows[round === 1 ? 0 : 1] : words[id];
  if (!note) throw Error("No sailing assignment for " + id);
  if (id === "crossings/windows") swarm("write", board, "--text", note, ...round > 1 ? ["--base", String(round - 1)] : []);
  swarm("task", "hand", id, note);
  return note;
}

export function seconds(name, role, zone, task, turn) {
  if (role === "docs") return { core: 36, atlas: turn === 1 ? 42 : 55, quay: 47, tides: 49 }[zone];
  if (zone === "tides") {
    if (role === "plan") return 10;
    if (role === "verify") return task === "crossings" ? 14 : 9;
    return task === "crossings/windows" ? 25 : 13;
  }
  if (zone === "quay" && role === "verify") return 9;
  if (zone === "quay") return name === "pilot" && turn === 1 ? 12 : turn === 1 ? 1 : 4;
  if (role === "plan") return turn === 1 ? 8 : 3;
  if (role === "verify") return 9;
  if (task === "coastline/zoom") return turn === 1 ? 10 : 8;
  if (name === "sounder") return 10;
  return 5;
}
