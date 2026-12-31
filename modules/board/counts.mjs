import { remember } from "../view.mjs";
import { boardCounts } from "../stats/board.mjs";

export const counts = {
  command: "page.counts", right: "see", say: "totals by state for a window and an hourly breakdown of finished tasks",
  args: "--zone:zone --machine:machine --period", eg: ["swarm page counts --zone core"], run: remember(boardCounts)
};
