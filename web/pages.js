import { filePage } from "./file-page.js";
import { messagePage } from "./message-page.js";
import { modulePage } from "./module-page.js";
import { runPage } from "./run-page.js";
import { sessionPage } from "./session-page.js";
import { taskPage } from "./task-page.js";
import { troublePage } from "./trouble-page.js";

const PAGES = { task: (task) => (task.type === "module" ? modulePage : taskPage)(task), session: sessionPage, message: ({ rows }, id) => messagePage(rows, id), artifact: filePage, trouble: troublePage, run: runPage };
/** What one thing says of itself, looked at closely (sheet.js). These pages lead to each other, so they come together, with the first that is opened. */
export const page = (kind, data, id) => PAGES[kind](data, id);
