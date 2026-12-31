import { readFileSync } from "node:fs";
import { say } from "../core/words.mjs";

// Each row is one short assignment, whose words stand at the same place in the story: the file it writes, if it has one, and the row that has to be finished first.
// The words are the editors' copy, not board records. Only the core desk has a Git checkout.
const desks = {
  core: [["title.md"], ["north.md"], ["shore.md", 0], ["caption.md", 0], ["east.md", 1], ["alt.md", 2], ["credit.md", 3]],
  atlas: [[], [], [], [null, 1], [null, 0], [null, 2], [null, 0]],
  quay: [[], [], [], [null, 0], [null, 3], [null, 1], [null, 2]],
  tides: [[], [], [], [null, 0], [null, 1], [null, 2], [null, 3]]
};

/** Hands out the assignments. ZH are the words of the Chinese story, whose titles go beside those of another language. */
export async function openDesks(client, signal, { desks: copy, proof }, zh) {
  const work = Object.fromEntries(await Promise.all(Object.entries(desks).map(async ([zone, rows]) => {
    const ids = [];
    for (const [i, [file, after]] of rows.entries()) {
      const [title] = copy[zone][i];
      signal.throwIfAborted();
      const line = ["priority: 3", "size: S"];
      if (zh) line.push("zh: " + zh.desks[zone][i][0]);
      if (file) line.push("areas: " + file);
      if (after != null) line.push("after: " + ids[after]);
      const { id } = await client.do("task.add", { zone, title, type: "docs", line });
      ids.push(id);
    }
    return [zone, ids];
  })));
  const editions = [
    { zones: ["atlas"], text: proof.pocket },
    { zones: ["quay", "tides"], text: proof.boarding }
  ];
  return async function ready(event, done) {
    const complete = zone => work[zone].every(id => done.has("task/" + id));
    for (const page of editions) {
      if (page.thread) {
        if (event.kind === "message.closed" && event.ref === page.thread) page.ready = true;
      } else if (page.zones.every(complete)) {
        // Waking a sleeping editor claims one core. Keep two free for the sailings.
        const { rows: editors } = await client.read("sessions", { role: "docs", all: true, limit: 100 });
        const seats = Math.floor(10 / page.zones.length);
        const chosen = page.zones.flatMap(zone => {
          const zoneEditors = editors.filter(s => work[zone].includes(s.task));
          const live = zoneEditors.filter(s => !s.ended);
          const pick = live.length >= 2 ? live : [...live, ...zoneEditors.filter(s => s.ended)];
          return pick.slice(0, seats);
        });
        const resumed = chosen.filter(s => s.ended);
        if (resumed.length) {
          await Promise.all(resumed.map(s => client.do("agent.resume", { name: s.name })));
          const pending = new Set(resumed.map(s => s.name));
          while (pending.size) {
            signal.throwIfAborted();
            for (const name of [...pending]) {
              const cur = await client.read("session", { id: name });
              if (cur?.state === "idle") pending.delete(name);
            }
            if (pending.size) await new Promise(r => setTimeout(r, 150));
          }
        }
        const to = chosen.map(s => "@" + s.name);
        const { id } = await client.do("ask", { to, text: page.text, need: "all" });
        page.thread = "message/" + id;
      }
    }
    return complete("core") && editions.every(page => page.ready);
  };
}

export function editNote(swarm, me, task, { desks: copies, proof }, commit, prompt) {
  const i = copies[me.zone].findIndex(([title]) => title === task.title), [title, text] = copies[me.zone][i], [file] = desks[me.zone][i];
  if (me.role === "verify") {
    const copy = file ? readFileSync(file, "utf8").trim() : task.said;
    if (copy !== text) throw Error(say(proof.differs, { title }));
    const reason = say(proof.match, { copy });
    swarm("task", "pass", task.id, reason, ...file ? ["--file", file] : ["--saw", "result:1"]);
    return reason;
  }
  const request = /\[#(\d+)\] from user, question/.exec(prompt);
  if (task.state === "done" && request) {
    const copy = (task.zh ?? task.title) + " · " + task.said;
    swarm("answer", request[1], copy);
    return copy;
  }
  if (task.state !== "doing") return text;
  if (text.includes(" · ")) swarm("say", text, "--task", task.id, "--to", "@pilot");
  swarm("task", "hand", task.id, text, ...file ? ["--commit", commit(file, text + "\n", title)] : []);
  return text;
}
