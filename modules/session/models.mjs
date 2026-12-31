import { inferFamily, keyOf, resolveModel, models as MODELS, offers } from "../../harness/index.mjs";
export { MODELS, keyOf, resolveModel };

export function offeredModels(hub, task) {
  const available = offers(hub, { person: task.person ?? "user", zone: task.zone });
  return [...new Set(available.map(o => keyOf(o.model) ?? o.model))];
}
export const CLASSES = ["plain", "known", "open", "hard"];

export const accountOf = id => String(id ?? "").split("/")[0];
export const windowOf = id => MODELS[keyOf(id)]?.window ?? 200_000;
export const familyOf = inferFamily;
export const sessionFamily = s => s ? (s.family ?? familyOf(s.model) ?? (s.origin === "own" ? familyOf(s.harness) : undefined)) : undefined;

/** How hard a session thinks: by the class of its work, one step more for each time that it came back. */
export function effortOf(name, { class: given, role, tries = 0 } = {}) {
  const m = MODELS[keyOf(name)] ?? { levels: ["low", "medium", "high", "xhigh"] };
  if (m.level) return m.level;
  const start = role === "lead" ? 3 : given ? CLASSES.indexOf(given) : ["plan", "coord", "design"].includes(role) ? 2 : 1;
  return m.levels[Math.min(3, Math.max(0, start) + tries)];
}

const services = { openai: "OpenAI", anthropic: "Anthropic", google: "Google", deepseek: "DeepSeek", kimi: "Kimi", minimax: "MiniMax" };
export const serviceOf = account => services[accountOf(account).split("-")[0]] ?? "The provider";

export function checkModelsAvailable(hub, harness, availableIds, { machine = hub.ledger?.id ?? "here", previousIds } = {}) {
  if (!hub || !harness || !Array.isArray(availableIds) || hub.closing || hub.store?.readOnly || hub.rest) return [];
  const available = new Set(availableIds.map(id => keyOf(id) ?? id));
  const seen = hub.live.knownModels ??= new Map();
  const prev = previousIds ? new Set(previousIds.map(id => keyOf(id) ?? id)) : seen.get(harness);
  seen.set(harness, available);
  if (!prev || !prev.size) return [];
  const gone = [...prev].filter(id => !available.has(id));
  const emitted = [];
  for (const model of gone) {
    const thing = `provider/${harness}@${machine}`;
    emitted.push(hub.emit("session.waiting", {
      ref: thing, by: "hub", level: 2, class: "provider", code: "model.gone", thing,
      text: `Model ${model} disappeared from the available list for ${harness}.`,
      data: { harness, model, code: "model.gone" }
    }));
  }
  return emitted;
}
