# Writing a module

## From a file to a command

A module belongs to a copy of the source, because it runs inside the server. A package is signed as a whole: `swarm doctor --install` calls a changed file in it broken, and the next update puts a new folder in place of the old one. To an installed server you add [types and scripts](../docs/wiki/10-types-modules-scripts.md) instead.

1. Get the source and put its command first:
   ```sh
   git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
   cd Orbit-Swarm
   export PATH="$PWD/bin:$PATH"
   ```
2. Save the module in `modules/`. The smallest whole one is `finished` in the [README](../README.md#how-it-is-built): one command that reads the log.
3. Register it: add `load("finished"),` to the list in `core/modules.mjs`. The name is that of the file and of what it exports; `load("type", "types")` names the export where the two differ. The place in the list is the order in which modules start, so it stands behind what it needs.
4. Try it on a board of its own:
   ```sh
   export SWARM_ROOT="$(mktemp -d)" SWARM_PORT=4790
   swarm up
   swarm zone open core "Map"
   ```
   ```console
   $ swarm help finished
   swarm finished <zone:zone> --limit:int=3
   the last tasks completed in a zone
   Right: lead
   $ swarm finished core --limit 2
   nothing yet
   ```
5. Write its test. `kernel(t, ":memory:", [...MODULES, finished])` from `test/kernel.mjs` is a whole server in memory, and `hub.do("finished", { words: ["core"] }, local)` calls the command as its owner would. After a change to a command, `node tools/docs.mjs --installed` writes the lists in `docs/` anew.

## Four rules

1. Save anything that must survive in a row before announcing it.
2. Let an event tell you where to look. Read the row for the current state, so looking twice is safe.
3. Order external work in the commit. Wait for durability before it leaves the process.
4. Keep the main thread free: yield between short packets and move slow reads to the reader.

## Choose the declaration

| What follows | Declared as | Guarantee | After a crash |
| --- | --- | --- | --- |
| Rows, events, orders and the answer themselves | the commit | all or nothing; once for one key | there is nothing to do |
| Rows because of an event | `on` | once in effect | goes on behind its place |
| Rows because a moment has come | `due` | once in effect; perhaps late, never lost | the index still holds them |
| Rows because a condition holds | `watch` | once in effect | every open row is looked at again |
| A table a call must see at once | `derived` | part of the commit | there is nothing to do |
| A table that can be made again | `follow` | once in effect; may be behind | goes on behind its place, or is filled anew |
| Something outside, `died: "look"` | `jobs` | once in effect, as far as the outside can be asked | queries the effect; a failed or inconclusive lookup becomes `unsure`, never permission to repeat |
| Something outside, `died: "repeat"` | `jobs` | at least one attempt, harmless if duplicated | does it again |
| Something outside, `died: "leave"` | `jobs` | at most once | does nothing and says so: `unsure` |
| The answer to the caller | `hub.do` | revalidate access for every retry; never repeat issued secrets | the same device and caller repeat the key and rejoin the job or recover its result |
| A line for a peer | the ledger | once in effect, in order | the peer names the last number it has |
| Changed rows for a page | the stream | coalesced, replayable; apply each sequence at most once | resume from the last applied number or reload |
| `touch`, `count` | memory | may be lost; counters lose a minute at most | nothing |

List the modules whose public functions you need in `needs`. The hub checks the declarations before running module SQL and starts dependencies first. Give each verb and read a usage line, a right, an example in `eg` and a one-line `say`. A read also names its `command`. The short key is for the API. Resolve handles in the caller's window. Declare the events you emit and their retention class: `day`, `month`, `year` or `ever`.

## A reminder for an active agent

This example illustrates a planned message. In a real board use the message module's scheduling support. Supply `may` from `core/rights.mjs` and the host's notification function when registering the module. The check at delivery matters: a completed task, a move or a revoked right must cancel the reminder even when the original event was missed.

```js
import { fail } from "../core/answer.mjs";

export function reminderModule({ may, notify }) {
  return {
    name: "remind", needs: ["zone", "session", "task", "message"],

    sql: "CREATE TABLE IF NOT EXISTS reminder (id INTEGER PRIMARY KEY, zone TEXT NOT NULL, person TEXT NOT NULL, by TEXT NOT NULL, task TEXT, text TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open'); CREATE INDEX IF NOT EXISTS reminder_task ON reminder(task) WHERE state = 'open'",
    tables: { reminder: { sees: "zone IN (SELECT zone FROM reach) AND [by] IN (SELECT name FROM me)", writer: "here" } },
    settings: { remindMost: { value: 20, say: "how many open reminders one agent may have" } },
    events: { "remind.set": { keep: "month", data: "at:time" }, "remind.given": { keep: "month" }, "remind.moot": { keep: "day" } },
    counters: ["remind.given"],

    verbs: { "remind.add": { at: "here",
      say: "reminds an active agent unless the task is done before the deadline", args: "<at:time> <text:text...> --task:task", right: "say",
      eg: ["swarm remind add 18:00 'Ask ben about the parser' --task T12"],
      run(hub, { at, text, task }, { name, person, zone: home }) {
        const author = hub.tables.session.get(name);
        if (!author || author.ended || author.origin === "program") fail("right", "use an active agent session");
        const work = task && hub.tables.task.get(task);
        if (task && (!work || work.state === "done")) fail("state", "choose an unfinished task");
        const zone = work ? work.zone : home;
        if (!zone) fail("place", "give a task or use a post with a zone");
        const { reminder } = hub.tables, most = hub.setting("remindMost");
        if (reminder.count("by = ? AND state = 'open'", name) >= most) fail("much", "you have " + most + " open reminders", { next: "swarm remind list" });
        const id = reminder.add({ zone, person, by: name, task, text, at });
        hub.emit("remind.set", { ref: "reminder/" + id, zone, by: name, data: { at } });
        return { id, at, say: "Reminder " + id + " is set", next: ["swarm remind list"] };
      }
    } },
    reads: { reminders: {
      command: "remind.list", say: "your open reminders", args: "--limit:int=20", right: "see", eg: ["swarm remind list"],
      run(window, { limit }, { name }) {
        if (limit < 1) fail("usage", "give a positive limit");
        const rows = window.tables.reminder.all("WHERE [by] = ? AND state = 'open' ORDER BY at, id LIMIT ?", name, limit);
        return { rows, count: rows.length };
      },
      row: r => [r.id, r.at, r.task, r.text]
    } },

    on: { "task.done": { at: () => "each", run(hub, { ref, by }) {
      const id = ref.slice(5);
      if (hub.tables.task.get(id)?.state !== "done") return;
      for (const r of hub.tables.reminder.all("WHERE task = ? AND state = 'open'", id)) if (hub.mine("reminder/" + r.id)) {
        hub.tables.reminder.set(r.id, { state: "moot" });
        hub.emit("remind.moot", { ref: "reminder/" + r.id, zone: r.zone, by });
      }
    } } },

    due: { "remind.give": { table: "reminder", at: "at", open: "state = 'open'", run(hub, r) {
      const row = hub.tables.reminder.get(r.id);
      if (row?.state !== "open" || row.at > hub.now()) return;
      const work = row.task && hub.tables.task.get(row.task);
      const who = hub.tables.session.get(row.by);
      if (!who || who.ended || who.origin === "program" || (who.person ?? "user") !== row.person || !may(hub, who, "say", row.zone)
          || (row.task && (!work || work.state === "done" || work.zone !== row.zone))) {
        hub.tables.reminder.set(row.id, { state: "moot" });
        hub.emit("remind.moot", { ref: "reminder/" + row.id, zone: row.zone, by: "hub" });
        return;
      }
      hub.tables.reminder.set(row.id, { state: "given" });
      hub.modules.message.send(hub, { type: "note", from: { ...who, person: row.person }, to: ["@" + row.by], text: row.text, task: row.task });
      hub.emit("remind.given", { ref: "reminder/" + row.id, zone: row.zone, by: "hub" });
      hub.order("remind.ring", { key: String(row.id), ref: "reminder/" + row.id, data: { who: row.by } });
      hub.count("remind.given");
    } } },

    jobs: { "remind.ring": { died: "repeat", limit: "5s", tries: [2],          // ringing twice does no harm
      run: (hub, { data }, signal) => notify(data.who, "You have a reminder.", signal) } }
  };
}
```

A deadline wakes the hub even after sleep. The row changes before the message and the job are committed, so running the same deadline twice cannot send twice. The external bell contains no message text. Repeating the bell after a crash is harmless.

Start with the working example in `test/reminder.test.mjs`. It checks a completed task, a task or permission changed before delivery, a repeated deadline and the text that reaches the host. `test/frame.test.mjs` covers dependency failures, ordered startup and resumable data changes.
