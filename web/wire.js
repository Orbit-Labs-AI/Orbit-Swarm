const UNITS = { ms: 1, s: 1000, m: 60_000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
/** A span as somebody writes it ("30m") or as the hub keeps it (1800000), in milliseconds; NaN if it is neither. */
export function msOf(value) {
  if (typeof value === "number") return value;
  const [, n, unit] = /^\s*(\d+)\s*(ms|s|min|m|h|d|w)\s*$/.exec(value ?? "") ?? [];
  return n ? Number(n) * UNITS[unit] : NaN;
}

/**
 * The arguments of a verb as the hub reads them on the wire: moments and spans in milliseconds, numbers as numbers. A form keeps the words that somebody has typed or chosen; ABOUT, the verb
 * out of the table, says what each of them is, and a span that stands for a moment counts from AT. What makes no sense goes along as it is, so that the hub can say what is wrong with it.
 */
export function shaped(about, args, at) {
  const kinds = new Map(about?.args.map(({ name, kind }) => [name, kind]));
  const turned = (name, value) => {
    if (typeof value !== "string") return value;
    const kind = kinds.get(name), n = kind === "time" ? (Number.isNaN(msOf(value)) ? Date.parse(value) : at + msOf(value)) : kind === "span" ? msOf(value) : kind === "int" || kind === "num" ? Number(value) : NaN;
    return Number.isNaN(n) || (name === "due" && about.name === "send" && !Number.isNaN(msOf(value))) ? value : n; // the time that a message leaves for its answer begins when it goes out, and only the hub knows when
  };
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined).map(([name, value]) => [name, turned(name, value)]));
}
