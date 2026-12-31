import { oneOf } from "../../core/text.mjs";
import { lists, remember, scope, TASK_MACHINE } from "../view.mjs";

/** With a state only what stands in it is counted; "open" is all that is not over. Tasks and messages are counted by their state as well. */
function pyramid(hub, args, view) {
  const of = oneOf(args.of, Object.keys(lists), "a list"), [table, , , kind, bad, open] = lists[of], state = ["tasks", "messages"].includes(of) ? ", state" : "";
  const { where, values, and } = scope(of, args, view);
  if (of === "sessions" && args.state === "open") and(open);
  else if (of === "sessions" && args.state && args.state !== "all") and("state = ?", args.state);
  if (of === "log" && args.level) and("level >= ?", Number(args.level));
  if (of === "log" && args.class) and("class = ?", args.class);
  if (of === "troubles" && args.state !== "all") and("state != 'solved'");
  const machineCol = of === "tasks" ? `${TASK_MACHINE} AS machine` : "machine";
  const groupMachine = of === "tasks" ? TASK_MACHINE : "machine";
  return hub.store.all(`SELECT ${machineCol}, zone, ${kind} AS kind${state}, count(*) AS n, sum(${bad}) AS bad
    FROM ${table} WHERE ${where.join(" AND ")} GROUP BY ${groupMachine}, zone, ${kind}${state} ORDER BY 1, zone, ${kind}${state}`, ...values);
}

export const parts = {
  command: "page.parts", right: "see", say: "how many rows of a list lie in each zone, by kind, state and machine",
  args: "--of:(tasks,messages,files,sessions,log,troubles,runs) --zone:zone --machine:machine --period --state --kind --class --level:int --cluster --tag --from:int --to:int",
  about: { of: "Which list to count (tasks, messages, files, sessions, log, troubles, or runs)", level: "Minimum event severity level number", cluster: "A request or module with everything below it", from: "Count from this moment on", to: "Count up to this moment" },
  eg: ["swarm page parts --of tasks"], run: remember(pyramid)
};
