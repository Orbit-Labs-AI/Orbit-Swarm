/** The address of a view: #/tasks?state=ready&open=task/T12. OPEN is what lies beside the place, looked at closely. */
const lists = { task: "tasks", session: "team", message: "messages", artifact: "library", trouble: "operations", run: "operations" };

export function route(hash = location.hash) {
  const path = /^#\/(task|session|message|artifact|trouble|run)\/([^?]+)/.exec(hash);
  if (path) {
    const [, kind, encoded] = path;
    try { return { view: lists[kind], params: { open: kind + "/" + decodeURIComponent(encoded), full: true } }; }
    catch { return { view: lists[kind], params: {} }; }
  }
  const [, view = "overview", args = ""] = /^#\/([\w-]*)(?:\?(.*))?$/.exec(hash) ?? [];
  return { view: view || "overview", params: Object.fromEntries(new URLSearchParams(args)) };
}
const address = (view, params) => {
  const args = new URLSearchParams(Object.entries(params).filter(([name, value]) => name !== "full" && value !== undefined && value !== "")).toString();
  return `#/${view}${args ? "?" + args : ""}`;
};
const tell = () => dispatchEvent(new Event("route"));
/** Changes a choice of the present view without a step in the history. */
export function refine(change) {
  const { view, params } = route();
  history.replaceState(null, "", location.search + address(view, { ...params, ...change }));
  tell();
}
/** The same as a step that one can go back. */
export function step(change) {
  const { view, params } = route();
  history.pushState(null, "", location.search + address(view, { ...params, ...change }));
  tell();
}
export const open = (ref) => step({ open: ref });
/** The address of a place in another cut through the swarm; whatever else narrows it stays. */
export function cutTo(change, view, params = {}) {
  const args = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(change)) if (value) args.set(key, value); else args.delete(key);
  return `${args.size ? "?" + args : ""}${address(view, params)}`;
}
/** Another zone or another stretch of time, at the same place. KEEP takes the choices of the place along, or, as {name: value}, with these changes. */
export function choose(change, { keep = false } = {}) {
  const { view, params } = route();
  history.pushState(null, "", location.pathname + cutTo(change, view, keep ? { ...params, open: undefined, ...keep } : {}));
  dispatchEvent(new Event("scope"));
}
