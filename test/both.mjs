// Two files of words that have to say the same: what to compare in them.

/** What stands where, without the words themselves. */
export const shape = one => Array.isArray(one) ? one.map(shape)
  : one && typeof one === "object" ? Object.fromEntries(Object.entries(one).map(([name, value]) => [name, shape(value)])) : typeof one;

/** Every text in it with its place. */
export const sentences = (one, at = "") => typeof one === "string" ? [[at, one]]
  : one && typeof one === "object" ? Object.entries(one).flatMap(([name, value]) => sentences(value, at ? at + "." + name : name)) : [];
