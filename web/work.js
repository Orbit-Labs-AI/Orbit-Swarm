export const OVER = ["done", "dropped"], BUSY = ["doing", "verify", "landing"];
/** What somebody builds, repairs or finds out. What was asked for, what holds other tasks together and what waits for the user's word are told apart from it everywhere. A row of the totals calls the type its `kind`. */
const APART = new Set(["request", "module", "decision"]);
export const isWork = ({ type, kind }) => !APART.has(type ?? kind);
/** How much a task counts where large and small ones are added up. */
export const WEIGHT = ({ size }) => ({ S: 1, M: 2, L: 5 })[size] ?? 2;
export const isOpen = (task) => isWork(task) && !OVER.includes(task.state);
