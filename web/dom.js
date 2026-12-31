const SVG = "http://www.w3.org/2000/svg";
const given = (child) => child !== null && child !== undefined && child !== false && child !== "";

/**
 * A wish for an element. `key` keeps its identity in a list; with an equal `memo` its whole subtree is left alone. `html` is the safe
 * HTML of the catalogue in place of children; `drawn` gets the node each time its children stand, when it can be measured. `tip` is one
 * sentence about it for whoever rests on it (tip.js). With `flows` its children with a key come, go and change places in a movement (flow.js).
 * An element that `stays` outlives the page on which it stood: whoever wants one with its key again gets the same, with all that was drawn in it.
 * What goes wrong inside an element with `fails` goes no further: what that function makes of the error stands there instead (guarded.js).
 */
export const h = (tag, props, ...children) => ({ tag, props: props ?? {}, children: children.flat(Infinity).filter(given) });

let flow = null;
/** How the children of an element with `flows` move: the page says it once (flow.js); without a page nothing moves. */
export const moveWith = (how) => { flow = how; };

const isText = (want) => typeof want !== "object";
const fits = (node, want) =>
  isText(want) ? node.nodeType === 3 : node.nodeType === 1 && node.localName === want.tag && node.key === want.props.key;

const OWN = new Set(["key", "memo", "html", "drawn", "fails", "stays"]), staying = new Map();

function setProp(node, name, value, before) {
  if (OWN.has(name)) return;
  if (name === "tip") {
    if (value === before) return;
    for (const at of ["data-tip", "aria-description"]) if (value) node.setAttribute(at, value); else node.removeAttribute(at);
  } else if (name === "flows") node.toggleAttribute("data-flows", Boolean(value));
  else if (name.startsWith("on")) { if (!value !== !before) node[name] = value ? (event) => void node.props[name](event) : null; } // it finds the one of the last drawing by itself; one that returns false would cancel the event
  else if (name === "value") {
    if (node.value !== value) node.value = value ?? "";
  } else if (value === before) return;
  else if (value === undefined || value === null || value === false) node.removeAttribute(name);
  else node.setAttribute(name, value === true ? "" : value);
}

function create(want, svg) {
  if (isText(want)) return document.createTextNode(want);
  const { key, stays } = want.props;
  if (stays && staying.has(key)) return staying.get(key);
  const node = svg || want.tag === "svg" ? document.createElementNS(SVG, want.tag) : document.createElement(want.tag);
  node.key = key;
  node.props = {};
  if (stays) staying.set(key, node);
  return node;
}

function update(node, want) {
  if (isText(want)) {
    if (node.data !== String(want)) node.data = want;
    return;
  }
  const before = node.props ?? {};
  if (want.props.memo !== undefined && want.props.memo === before.memo) return;
  for (const name in before) if (!(name in want.props)) setProp(node, name, undefined, before[name]);
  const { value, ...others } = want.props;
  for (const name in others) setProp(node, name, others[name], before[name]);
  node.props = want.props;
  const { html, drawn, fails } = want.props;
  try {
    if (html === undefined) render(node, want.children);
    else if (html !== before.html) node.innerHTML = html;
    if ("value" in want.props) setProp(node, "value", value); // a select knows its options only now
    drawn?.(node);
  } catch (error) {
    if (!fails) throw error;
    render(node, fails(error));
  }
}

/** Makes the children of PARENT what WANTED says and touches only what differs, so focus, selection and scroll places stay. */
export function render(parent, wanted) {
  const list = (Array.isArray(wanted) ? wanted : [wanted]).flat(Infinity).filter(given);
  const old = [...parent.childNodes].filter((node) => !node.isLeaving);
  const keyed = new Map(old.filter((node) => node.key !== undefined).map((node) => [node.key, node]));
  const loose = old.filter((node) => node.key === undefined);
  const next = list.map((want) => {
    const key = isText(want) ? undefined : want.props.key;
    if (key !== undefined) return keyed.has(key) && fits(keyed.get(key), want) ? keyed.get(key) : null;
    const place = loose.findIndex((node) => fits(node, want));
    return place < 0 ? null : loose.splice(0, place + 1).at(-1);
  });
  const kept = new Set(next), isOther = next.length !== old.length || next.some((node, i) => node !== old[i]), motion = isOther && parent.props?.flows ? flow?.(parent, old, next) : undefined;
  for (const node of old) if (!kept.has(node)) motion ? motion.leave(node) : node.remove();
  const svg = parent.namespaceURI === SVG && parent.localName !== "foreignObject";
  list.forEach((want, place) => {
    const node = next[place] ?? create(want, svg);
    if (parent.childNodes[place] !== node) parent.insertBefore(node, parent.childNodes[place] ?? null);
    update(node, want);
  });
  motion?.end();
}
