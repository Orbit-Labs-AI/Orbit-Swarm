import { keeper } from "../../core/guard.mjs";

keeper("task", {
  text: (hub, id) => hub.tables.task.get(id)?.title,
  back(hub, id, why) {
    const task = hub.tables.task.get(id);
    if (!task || task.held || task.era) return;
    hub.modules.task.move(hub, id, task.state === "dropped" ? "dropped" : "held", "guard", { held: 1, text: why });
  },
  release(hub, id, by) {
    const task = hub.tables.task.get(id);
    if (!task?.held || task.era) return;
    hub.tables.task.set(id, { held: 0 });
    if (task.state === "held") hub.modules.task.go(hub, id, by);
  },
  drop(hub, id, by, why) {
    const task = hub.tables.task.get(id);
    if (task?.held && !task.era) hub.modules.task.move(hub, id, "dropped", by, { text: why });
  }
});
