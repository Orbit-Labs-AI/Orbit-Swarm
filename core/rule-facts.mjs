export function snapshot(facts) {
  const missing = [];
  function visit(value, path) {
    if (value === undefined) { missing.push(path); return null; }
    if (Array.isArray(value)) return Array.from(value, (v, i) => visit(v, [...path, i]));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, visit(v, [...path, k])]));
  }
  return { value: visit(facts, []), missing };
}

export function restore({ value, missing = [] }) {
  if (!missing.length) return value;
  const copy = structuredClone(value);
  for (const path of missing) {
    if (Array.isArray(path) && !path.length && copy === null && missing.length === 1) return undefined;
    if (!Array.isArray(path) || !path.length) throw new Error("invalid missing path");
    let current = copy;
    for (const key of path.slice(0, -1)) {
      if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) throw new Error("invalid missing path");
      current = current[key];
    }
    const slot = path.at(-1);
    if (!Array.isArray(current) || !Number.isInteger(slot) || current[slot] !== null) throw new Error("invalid missing path");
    current[slot] = undefined;
  }
  return copy;
}
