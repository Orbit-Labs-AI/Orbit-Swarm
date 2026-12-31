import { now, state } from "./store.js";

/** What is asked of this reader, and how much work each of it holds up. */
export const isMine = (n) => !state.who?.person || !n.to || n.to.includes(state.who.person) || n.person === state.who.person, holds = (n) => n.blocks?.now ?? 0;
export const pressing = (a, b) => Boolean(b.urgent) - Boolean(a.urgent) || holds(b) - holds(a) || (a.due ?? Infinity) - (b.due ?? Infinity) || a.at - b.at;
/** What waits for his word: open, for him, and more than something to read. What he has just answered no longer counts, what he asked back counts again when it returns. */
export const openNotices = () => (state.notices ?? []).filter((n) => n.state === "open" && n.form !== "read" && !n.queued && isMine(n) && !(n.rest > now())).sort(pressing);
