/** The board: its chapters, the sums of its zones, and the reads of the page, each in a file of its own. */
import { boot, links } from "./board/first.mjs";
import { counts } from "./board/counts.mjs";
import { names } from "./board/names.mjs";
import { parts } from "./board/parts.mjs";
import { sky } from "./board/replay.mjs";
import { records } from "./post/facts.mjs";
import { chapterBoard, chapters, periods } from "./period.mjs";
import { inventoryOf } from "./zone/isolation.mjs";
import { boardTotals } from "./stats/board.mjs";
import { zoneTotals } from "./zone/total.mjs";
export { lineFor } from "./log.mjs";

export const board = {
  name: "board", skill: "swarm-start",
  needs: ["stats", "task", "zone", "session", "context", "message", "run", "human", "trouble", "search", "usage", "machine", "allowance", "dispatch", "watch"],
  counters: ["chapter.closed", "chapter.reopened"],
  ...chapterBoard, links,
  settings: {
    boardTitle: { global: true, value: "", line: 60, say: "short public title visible to everyone who can read this board" },
    boardDescription: { global: true, value: "", line: 160, say: "one public sentence about the work on this board" }
  },
  derived: { zone_total: zoneTotals, zone_inventory: inventoryOf, post_fact: records, board_count: boardTotals },
  health(hub) {
    return {
      activity: { sessions: hub.tables.session.count("ended IS NULL AND era IS NULL"), jobs: hub.live.run?.active.size ?? 0 }
    };
  },
  verbs: chapters,
  reads: {
    periods: {
      command: "chapter.list", right: "see",
      say: "archived chapters projected through the caller's visible window",
      args: "--limit:int --page",
      eg: ["swarm chapter list"],
      row: p => [p.name, p.state, p.tasks + " tasks", p.sessions + " sessions", p.messages + " messages", p.files + " files"],
      run: (hub, args, view) => periods(hub, view, args)
    },
    boot, replay: sky, names, counts, pyramid: parts
  }
};
