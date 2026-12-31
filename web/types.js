import { titled } from "./parts.js";
import { language } from "./say.js";
import { use } from "./store.js";

const called = new WeakMap();
/** What the types of a BOARD, or of all of them, are called, what they are for and how they differ from their neighbours, as the hub has them registered: {id, title, zh, about, aboutZh, differs, differsZh}. The id is the name under which their things stand: one that holds in a single zone has that zone before it, "core:release". */
export const typesOf = (board) => { const rows = use("types of " + (board ?? "all"), "types", { board, limit: 500 }, { every: 60_000 }).data?.rows; return rows ? called.get(rows) ?? called.set(rows, rows.map((one) => (one.scope ? { ...one, id: one.scope + ":" + one.id } : one))).get(rows) : []; };
/** The name of one of them; as long as nobody knows it, its id. */
export const typeName = (board, id) => titled(typesOf(board).find((one) => one.id === id), id);
/** What a type is for and how it differs from its neighbours, in the language of the reader. */
export const tellsOf = ({ about, differs, aboutZh, differsZh }) => (language() === "zh" ? [aboutZh ?? about, differsZh ?? differs] : [about, differs]).filter(Boolean);
