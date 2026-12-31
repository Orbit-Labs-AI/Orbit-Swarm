import { h } from "./dom.js";
import { link, taskName } from "./parts.js";
import { refine } from "./route.js";
import { learn, t } from "./say.js";
import { slice, taskAt, use } from "./store.js";
import { count, some, span } from "./words.js";

learn({
  "{n} before it, {done} done": "前面 {n} 个，已完成 {done}", "nothing before it": "没有前置任务", "{n} after it": "后面 {n} 个", "nothing after it": "没有后续任务", "the longest way takes {steps} more": "最长的一条还有 {steps}", "the longest way takes about {span} more": "最长的一条约还需 {span}",
  "It was dropped": "这个任务已取消", "Only this chain": "只看这条链", "Everything again": "显示全部", "Open it": "打开", Cancel: "取消", "Its chain": "它的任务链",
});
/** All that comes before and after a task, however far: {id, ids, before, after, longest, done, left}. Until the answer is there it is the task alone, and there is none of a task that nobody knows. */
export function chainOf(id) {
  if (!id) return undefined;
  const { data, error } = use("chain", "chain", { id, period: slice().period });
  return error || (!data && !taskAt(id)) ? undefined : { id, ids: data ? [...data.before, ...data.after] : [], ...data };
}

/** The chain that one keeps in sight, in words, and what one can do with it. `alone` says that the place shows nothing else. */
export function chainBar({ id, before, after, done, left, hours, alone }) {
  const facts = before && [taskAt(id)?.state === "dropped" && t("It was dropped"), before.length ? t("{n} before it, {done} done", { n: count(before.length), done: count(done) }) : t("nothing before it"), after.length ? t("{n} after it", { n: count(after.length) }) : t("nothing after it"),
    left > 1 && (hours ? t("the longest way takes about {span} more", { span: span(3_600_000 * hours) }) : t("the longest way takes {steps} more", { steps: some(left, "step") }))];
  return h("div", { class: "chain-bar", key: "chain", role: "group", "aria-label": t("Its chain") }, h("b", null, taskName(id)), h("p", null, facts?.filter(Boolean).map((fact) => h("span", null, fact))),
    h("div", null, h("button", { type: "button", class: "button quiet-one", onclick: () => refine({ only: alone ? undefined : "chain" }) }, t(alone ? "Everything again" : "Only this chain")), link("task/" + id, t("Open it"), { class: "button quiet-one" }),
      h("button", { type: "button", class: "button quiet-one", onclick: () => refine({ chain: undefined, only: alone ? undefined : new URLSearchParams(location.hash.split("?")[1]).get("only") }) }, t("Cancel"))));
}
