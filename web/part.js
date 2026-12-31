import { empty } from "./parts.js";
import { changed } from "./store.js";

/**
 * A part of the program that comes when somebody opens it: BRING imports it, NAME is what it draws with. Until it is here it says that it is loading. If it doesn't come, that is said where it
 * would stand, and the next drawing sends for it again (guarded.js). The server finds these imports and names their files in the page, so that all of a part come at once (early.js).
 */
export function part(bring, name) {
  let draw, wrong, coming;
  const send = () => (coming ??= draw ? Promise.resolve() : bring().then((found) => { draw = found[name]; }, (error) => { wrong = error; }).then(() => { coming = undefined; changed(); }));
  const drawn = (...given) => {
    if (draw) return draw(...given);
    const error = wrong;
    wrong = undefined;
    if (error) throw error;
    void send();
    return empty("Loading.");
  };
  return Object.assign(drawn, { send, isHere: () => Boolean(draw) });
}
