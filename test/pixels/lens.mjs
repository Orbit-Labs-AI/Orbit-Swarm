/** Runs inside the page and measures what people see there: the ink of an arrow, the small letters of a word, the body of a Chinese character, never the boxes. */
export function lens() {
  const ARROW = /[\u2190-\u21ff\u2303\u2304\u2335\u25b2-\u25c5\u2039\u203a\u276e\u276f\u2794-\u27be\u27f5-\u27ff\u02c4\u02c5]/u, HAN = /[\u3400-\u9fff]/u;
  const CONTROL = "a[href], button, summary, label, input, textarea, select, [role=option], [role=button], [role=menuitem], [tabindex='0']";
  const HEARS = ["onpointermove", "onpointerenter", "onmousemove", "onmouseover", "onmouseenter"], TURNS = ["transform", "rotate", "translate", "scale", "transition", "animation"];
  const brush = document.createElement("canvas").getContext("2d"), fonts = new Map(), round = (n) => Math.round(n * 10) / 10;
  const things = [];
  let flying = 0;

  const { fetch } = window;
  window.fetch = (...args) => { flying++; return fetch(...args).finally(() => setTimeout(() => flying--, 16)); };
  window.print = window.open = () => null;
  addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "[data-ghost=before]::before, [data-ghost=after]::after { content: none !important; } *, *::before, *::after { transition: none !important; }" })));

  const box = (el) => el.getBoundingClientRect();
  const shown = (el) => { const r = box(el); return r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }); };
  const isSeen = (color) => !/^(transparent|rgba\(.*, 0\)|.*\/ 0\))$/.test(color);
  const hasEdge = (style) => ["Left", "Right", "Top", "Bottom"].filter((side) => parseFloat(style["border" + side + "Width"]) > 0 && style["border" + side + "Style"] !== "none" && isSeen(style["border" + side + "Color"])).length;
  /** Whether something has a ground or a frame of its own, so that the distance to its edge can be seen. */
  const isBoxed = (el, style = getComputedStyle(el)) => isSeen(style.backgroundColor) || hasEdge(style) > 2;

  /** The page is a set of regions, one over the other: the rail, the page, a drawer, a window, a list. */
  const REGION = "[popover], dialog, aside, main, nav";
  const regionOf = (el) => el.closest(REGION) ?? document.body;
  const regionName = (el) => { const above = el.parentElement?.closest("dialog, aside"); return (above ? regionName(above) + " " : "") + el.localName + [...el.classList].slice(0, 2).map((c) => "." + c).join(""); };
  const plainName = (el) => el.localName + [...el.classList].filter((c) => !/\d/.test(c)).slice(0, 2).map((c) => "." + c).join("") + (el.role && !/^(group|list|presentation)$/.test(el.role) ? "[" + el.role + "]" : "");
  /** The same for all rows of a list and all buttons of a row: where a thing stands, without what it says. */
  function wayTo(el) {
    const region = regionOf(el), way = [];
    for (let at = el; at && at !== region && way.length < 3; at = at.parentElement) if (at === el || at.classList.length) way.unshift(plainName(at));
    return regionName(region) + " " + way.join(" ");
  }
  /** What it is by itself, wherever it stands. */
  const partOf = (el) => (el.classList.length || !el.parentElement ? "" : plainName(el.parentElement) + " ") + plainName(el);
  const labelOf = (el) => (el.getAttribute("aria-label") || el.innerText || el.labels?.[0]?.innerText || el.getAttribute("title") || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 44);

  function fontOf(style) {
    const font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    if (!fonts.has(font)) {
      brush.font = font;
      const [x, cap, han, g] = ["x", "H", "国", "g"].map((text) => brush.measureText(text));
      fonts.set(font, { up: x.fontBoundingBoxAscent, down: x.fontBoundingBoxDescent, small: x.actualBoundingBoxAscent, cap: cap.actualBoundingBoxAscent, han: han.actualBoundingBoxAscent, below: han.actualBoundingBoxDescent, tail: g.actualBoundingBoxDescent });
    }
    return fonts.get(font);
  }
  /** Where the letters of a text stand. A sign stands well anywhere between the middle of the small letters and that of the capitals, for Chinese in the middle of a character. */
  function linesOf(node) {
    const range = document.createRange(), font = fontOf(getComputedStyle(node.parentElement)), isHan = HAN.test(node.data);
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((r) => r.width > 1).map((r) => {
      const base = r.top + (r.height * font.up) / (font.up + font.down), top = base - (isHan ? font.han : font.cap), bottom = base + (isHan ? font.below : 0);
      return { left: r.left, right: r.right, base, top, bottom, middle: isHan ? [(top + bottom) / 2 - 0.4, (top + bottom) / 2 + 0.4] : [base - font.cap / 2, base - font.small / 2], y: isHan ? (top + bottom) / 2 : base - (font.small + font.cap) / 4, tail: base + Math.max(isHan ? font.below : 0, /[gjpqy,;()]/.test(node.data) ? font.tail : 0), node };
    });
  }
  function textsIn(el) {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), found = [];
    for (let node; (node = walk.nextNode()); ) {
      if (!node.data.trim() || !node.data.trim().replace(ARROW, "") || node.parentElement.closest("svg") || !shown(node.parentElement)) continue;
      const windows = [];
      let floats = false;
      for (let at = node.parentElement; at && at !== el.parentElement; at = at.parentElement) { const own = getComputedStyle(at); if (own.overflowX !== "visible") windows.push(box(at)); floats ||= at !== el && own.position === "absolute"; }
      if (floats && el.matches(CONTROL)) continue;
      for (const line of linesOf(node)) {
        for (const w of windows) { line.left = Math.max(line.left, w.left); line.right = Math.min(line.right, w.right); }
        if (line.right - line.left > 1 && windows.every((w) => line.y > w.top && line.y < w.bottom)) found.push(line);
      }
    }
    return found;
  }

  /** Corners of the strokes of a path that is made of straight lines. */
  function strokesOf(d) {
    const strokes = [];
    let x = 0, y = 0;
    for (const [, letter, rest] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
      const n = (rest.match(/-?(?:\d*\.\d+|\d+)/g) ?? []).map(Number), isNear = letter === letter.toLowerCase(), kind = letter.toLowerCase();
      if (!"mlhvz".includes(kind)) return [];
      if (kind === "z") continue;
      for (let i = 0; i < n.length; i += kind === "h" || kind === "v" ? 1 : 2) {
        if (kind === "h") x = n[i] + (isNear ? x : 0);
        else if (kind === "v") y = n[i] + (isNear ? y : 0);
        else [x, y] = [n[i] + (isNear ? x : 0), n[i + 1] + (isNear ? y : 0)];
        if (kind === "m" && i === 0) strokes.push([]);
        strokes.at(-1)?.push([x, y]);
      }
    }
    return strokes;
  }
  /** Two arms of one length that meet in a point no blunter than a right angle and a bit: a chevron, the head of an arrow, a triangle, not the edge of a layer. */
  const isPointed = (d) => strokesOf(d).some((s) => { if (s.length !== 3) return false; const [a, b, wide] = [[0, 1], [2, 1], [0, 2]].map(([i, k]) => Math.hypot(s[i][0] - s[k][0], s[i][1] - s[k][1])); return a > 0 && Math.abs(a - b) < 0.15 * a && wide < 1.6 * a; });

  const union = (list) => ({ left: Math.min(...list.map((r) => r.left)), right: Math.max(...list.map((r) => r.right)), top: Math.min(...list.map((r) => r.top)), bottom: Math.max(...list.map((r) => r.bottom)) });
  const inked = (r) => ({ ...r, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
  function inkOfShape(svg) {
    const parts = [...svg.querySelectorAll("path, circle, rect, line, polyline, polygon")].filter((one) => one.getBBox && !one.closest("defs")).map((one) => {
      const b = one.getBBox(), m = one.getScreenCTM(), at = (x, y) => new DOMPoint(x, y).matrixTransform(m), [p, q] = [at(b.x, b.y), at(b.x + b.width, b.y + b.height)];
      return { left: Math.min(p.x, q.x), right: Math.max(p.x, q.x), top: Math.min(p.y, q.y), bottom: Math.max(p.y, q.y) };
    });
    return inked(parts.length ? union(parts) : box(svg));
  }
  const inkOfText = (line, style, text) => {
    brush.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const m = brush.measureText(text);
    return { left: line.left - m.actualBoundingBoxLeft, right: line.left + m.actualBoundingBoxRight, top: line.base - m.actualBoundingBoxAscent, bottom: line.base + m.actualBoundingBoxDescent };
  };
  /** What a style sheet adds before or after an element has no place that a script could ask for: a real element takes its place for the moment. */
  function inkOfGhost(el, which, style, text) {
    const copy = document.createElement("span"), turn = new DOMMatrix(style.transform === "none" ? "" : style.transform), angle = Math.atan2(turn.b, turn.a) + (parseFloat(style.rotate) || 0) * Math.PI / 180, [dx, dy = 0] = style.translate.split(" ").map((n) => parseFloat(n) || 0);
    for (const name of style) copy.style.setProperty(name, style.getPropertyValue(name));
    for (const name of TURNS) copy.style.setProperty(name, "none");
    copy.textContent = text;
    el.dataset.ghost = which;
    el[which === "before" ? "prepend" : "append"](copy);
    const r = box(copy), side = ["Top", "Right", "Bottom", "Left"].filter((s) => parseFloat(style["border" + s + "Width"]) > 0 && isSeen(style["border" + s + "Color"])), [cx, cy] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    let ink = r;
    if (text) ink = inkOfText(linesOf(copy.firstChild)[0] ?? { left: r.left, base: r.bottom }, style, text);
    else if (side.length === 1) ink = { Top: { left: r.left, right: r.right, top: r.top, bottom: cy }, Bottom: { left: r.left, right: r.right, top: cy, bottom: r.bottom }, Left: { left: r.left, right: cx, top: r.top, bottom: r.bottom }, Right: { left: cx, right: r.right, top: r.top, bottom: r.bottom } }[side[0]];
    copy.remove();
    delete el.dataset.ghost;
    const corners = [[ink.left, ink.top], [ink.right, ink.bottom], [ink.left, ink.bottom], [ink.right, ink.top]].map(([x, y]) => [cx + (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle) + dx, cy + (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle) + dy]);
    return inked({ left: Math.min(...corners.map((c) => c[0])), right: Math.max(...corners.map((c) => c[0])), top: Math.min(...corners.map((c) => c[1])), bottom: Math.max(...corners.map((c) => c[1])) });
  }

  /** Everything that has a shape and no words: icons, dots, arrows among the letters, and what the style sheet adds. */
  function marksIn(root) {
    const marks = [], add = (host, shape, isArrow, ink) => marks.push({ host, shape, isArrow, ink });
    for (const el of root.querySelectorAll("*")) {
      if (el.ownerSVGElement || !shown(el)) continue;
      const r = box(el), style = getComputedStyle(el);
      if (el.localName === "svg") {
        if (r.width > 44 || r.height > 44) continue;
        const paths = [...el.querySelectorAll("path")].map((p) => p.getAttribute("d"));
        const isFamily = el.classList.contains("family");
        add(el, isFamily ? "family" : "icon " + [...paths.join()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36), !isFamily && paths.some(isPointed), () => inkOfShape(el));
        continue;
      }
      if (!el.childNodes.length && !el.matches("input, textarea, canvas, img") && r.width <= 18 && r.height <= 18 && r.width >= 3 && style.position !== "absolute" && isBoxed(el, style)) add(el, "dot " + [style.borderRadius, style.rotate, style.transform === "none" ? "" : "turned", Math.round(r.width / r.height)].join(" ").trim(), false, () => inked(box(el)));
      for (const which of ["before", "after"]) {
        const own = getComputedStyle(el, "::" + which), said = own.content;
        if (said === "none" || said === "normal" || own.display === "none") continue;
        const text = /^"(.*)"$/.exec(said)?.[1] ?? "", isTriangle = !text && parseFloat(own.width) === 0 && ["Top", "Right", "Bottom", "Left"].filter((s) => parseFloat(own["border" + s + "Width"]) > 0).length >= 3;
        if (text.trim() || isTriangle) add(el, which + " " + (text || "triangle"), isTriangle || ARROW.test(text), () => inkOfGhost(el, which, own, text));
      }
      if (style.display === "list-item" && el.localName === "summary" && style.listStyleType !== "none") add(el, "marker " + style.listStyleType, true, null);
    }
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode()); ) if (ARROW.test(node.data) && shown(node.parentElement)) {
      const at = node.data.search(ARROW), range = document.createRange(), sign = String.fromCodePoint(node.data.codePointAt(at));
      range.setStart(node, at); range.setEnd(node, at + sign.length);
      const [line] = linesOf(node), r = box(range), host = node.parentElement;
      if (line && r.width) add(host, "letter " + sign, true, () => inked(inkOfText({ left: r.left, base: r.top + (line.base - box(range).top) }, getComputedStyle(host), sign)));
    }
    return marks;
  }

  const spread = (list) => Math.max(...list) - Math.min(...list);
  /** How a mark stands to the words beside it, and how far the outermost ink is from the edges of its control. */
  function measure(control, mark, marks) {
    const r = box(control), style = getComputedStyle(control), lines = textsIn(control), wrong = [], ink = mark?.ink?.(), found = { wide: round(r.width), high: round(r.height) };
    if (ink) {
      const beside = lines.filter((l) => ink.y > l.top - 5 && ink.y < l.bottom + 5), gap = (l) => Math.max(l.left - ink.right, ink.left - l.right), near = beside.sort((a, b) => gap(a) - gap(b))[0];
      if (near) {
        const [high, low] = near.middle, block = union(lines), offLine = ink.y < high ? ink.y - high : Math.max(0, ink.y - low), offBlock = ink.y - (block.top + block.bottom) / 2, off = Math.abs(offBlock) < Math.abs(offLine) && spread(lines.map((l) => l.base)) > 4 ? offBlock : offLine;
        found.off = round(off);
        found.gap = round(gap(near));
        if (Math.abs(off) > 0.9) wrong.push("stands " + Math.abs(round(off)) + " px too " + (off > 0 ? "low" : "high") + " beside its words");
        if (gap(near) < 1 && !/^letter/.test(mark.shape)) wrong.push("touches its words");
      } else if (lines.length) {
        const word = lines.sort((a, b) => Math.abs(a.y - ink.y) - Math.abs(b.y - ink.y))[0], aside = ink.x - (word.left + word.right) / 2;
        if (Math.abs(ink.x - (r.left + r.right) / 2) < 6) { found.aside = round(aside); if (Math.abs(aside) > 1.2) wrong.push("stands " + Math.abs(round(aside)) + " px beside the middle of its word"); }
      } else if (!control.matches("label") && (isBoxed(control, style) || control.matches("button"))) {
        const [dx, dy] = [ink.x - (r.left + r.right) / 2, ink.y - (r.top + r.bottom) / 2];
        found.middle = [round(dx), round(dy)];
        if (Math.hypot(dx, dy) > 1.2 && marks.length === 1) wrong.push("is " + round(dx) + ", " + round(dy) + " px off the middle");
      }
    }
    if (isBoxed(control, style)) {
      const inside = [...lines, ...marks.map((m) => m.ink?.()).filter(Boolean)];
      if (inside.length) { const all = union(inside); found.edges = [round(all.left - r.left), round(r.right - all.right)]; }
    }
    if (!labelOf(control) && !control.matches("[aria-hidden=true], label")) wrong.push("has no name");
    if (mark?.isArrow && control.matches("summary, .opens, [popovertarget], [aria-haspopup], [aria-expanded], [aria-sort] *")) wrong.push("has an arrow; what opens says so by its ground alone");
    for (const el of new Set(lines.map((l) => l.node.parentElement))) {
      const own = getComputedStyle(el);
      if (own.overflowY !== "visible" && !own.animationName.split(", ").includes("tail")) { const low = Math.max(...lines.filter((l) => l.node.parentElement === el).map((l) => l.tail)) - box(el).bottom; if (low > 0.6 && low < 8) wrong.push("the feet of its letters are cut by " + round(low) + " px"); }
    }
    const near = [control, control.parentElement, control.parentElement?.parentElement].filter((el) => el === control || el?.onclick).map((el) => box(el).height); // a line that can be pressed as a whole is as good as its button
    if (innerWidth < 700 && Math.max(...near) < 32 && control.matches("button, summary, [role=option]") && control.offsetParent) wrong.push("is only " + round(r.height) + " px high for a finger");
    if (r.right > innerWidth + 1 && r.left < innerWidth && !scrollerOf(control)) wrong.push("reaches out of the window");
    return { ...found, wrong };
  }
  const scrollerOf = (el) => { for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowX) && at.scrollWidth > at.clientWidth + 1) return at; return null; };

  /** Controls that stand in one line have one height and one middle. */
  function lineUp(controls) {
    const LOW = 64, boxes = new Set(controls.map((el) => { let best = null; for (let at = el; at && at !== document.body && box(at).height <= LOW; at = at.parentElement) if (isBoxed(at)) best = at; return best; }).filter(Boolean)), wrong = [];
    const all = [...boxes].map((el) => ({ el, r: box(el), region: regionOf(el) })).sort((a, b) => a.r.left - b.r.left);
    for (const a of all) {
      const b = all.find((one) => one !== a && one.region === a.region && one.r.left >= a.r.right - 1 && one.r.left - a.r.right < 40 && Math.min(a.r.bottom, one.r.bottom) - Math.max(a.r.top, one.r.top) > 0.6 * Math.min(a.r.height, one.r.height) && !all.some((c) => c.r.left > a.r.right && c.r.right < one.r.left && Math.abs(c.r.top - a.r.top) < 20));
      if (!b) continue;
      let row = a.el;
      while (row && !row.contains(b.el)) row = row.parentElement;
      if (!row || box(row).height > 96) continue;
      const high = Math.abs(a.r.height - b.r.height), mid = Math.abs(a.r.top + a.r.height / 2 - b.r.top - b.r.height / 2);
      if (high > 0.6) wrong.push({ el: b.el, says: "is " + round(b.r.height) + " px high beside " + round(a.r.height) + " px of " + (labelOf(a.el).slice(0, 20) || plainName(a.el)) });
      else if (mid > 0.6) wrong.push({ el: b.el, says: "stands " + round(mid) + " px off the line of " + (labelOf(a.el).slice(0, 20) || plainName(a.el)) });
    }
    return wrong;
  }
  /** A line that scrolls fades only where it goes on, and what is chosen in it can be seen. */
  function goesOn() {
    return [...document.querySelectorAll(".tabs, .views-list, .filters, .cells")].filter(shown).flatMap((el) => {
      const r = box(el), more = el.scrollWidth - el.clientWidth, chosen = [...el.querySelectorAll("[aria-pressed=true], [aria-selected=true], [aria-current], .on")].filter(shown).map(box).at(-1), wrong = [];
      if (more < 4 && Math.max(...["--before", "--after"].map((side) => parseFloat(getComputedStyle(el).getPropertyValue(side)) || 0)) > 4) wrong.push({ el, says: "fades although nothing goes on" });
      if (more > 1 && chosen && (chosen.left < r.left - 2 || chosen.right > r.right + 2)) wrong.push({ el, says: "its chosen entry is out of sight by " + round(Math.max(r.left - chosen.left, chosen.right - r.right)) + " px" });
      return wrong;
    });
  }
  /** What one presses answers on 24 px in both directions, for a finger on 44 px in height, however small it looks. Words within a sentence go by their letters, and what lies in a picture drawn to scale by 24 px everywhere. */
  function reach(controls) {
    return controls.flatMap((el) => {
      const r = box(el), x = r.left + r.width / 2, y = r.top + r.height / 2, least = innerWidth < 700 && el.matches("a, button, summary, input, select, textarea") && !el.closest(".way-steps, .hours-room, .chains") ? 44 : 24, isIn = (at, up) => { const top = document.elementFromPoint(at, up); return Boolean(top) && (el.contains(top) || top.closest("label")?.contains(el)); };
      const free = { top: 0, bottom: innerHeight }, half = least / 2 + 1; // near the edge of what scrolls it can't show all of itself
      for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflowY !== "visible") { const { top, bottom } = box(up); Object.assign(free, { top: Math.max(free.top, top), bottom: Math.min(free.bottom, bottom) }); }
      const isCovered = [r.top + 1, r.bottom - 1].some((at) => { const top = document.elementFromPoint(x, at); return !top || !(isIn(x, at) || top.contains(el)); });
      if (el.disabled || isCovered || (r.height < 60 && (y - half < free.top || y + half > free.bottom) && r.height + 2 < free.bottom - free.top) || !isIn(x, y) || (getComputedStyle(el).display === "inline" && (el.closest("p, .prose, .node") || [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.data.trim())))) return [];
      const far = (dx, dy) => { let n = 0; while (n < least && isIn(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; }, wide = far(-1, 0) + far(1, 0) + 1, high = far(0, -1) + far(0, 1) + 1;
      return high < least - 1 ? [{ el, says: "answers on " + high + " px in height, not on " + least }] : wide < 23 ? [{ el, says: "answers on " + wide + " px in width, not on 24" }] : [];
    });
  }
  /** Edges that nearly share a line look like a mistake. */
  function edges(region) {
    const r = box(region), style = getComputedStyle(region), first = r.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth), last = r.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth), wrong = [];
    for (const el of region.querySelectorAll("*")) {
      if (el.ownerSVGElement || !shown(el) || regionOf(el) !== region) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()), b = box(el), look = getComputedStyle(el), framed = isBoxed(el, look);
      if (!(own || framed) || look.position === "absolute" || look.transform !== "none" || look.rotate !== "none" || el.closest("table, .axis")) continue;
      let above = el.parentElement;
      while (above !== region && !isBoxed(above) && getComputedStyle(above).position !== "absolute" && !(above.scrollWidth > above.clientWidth + 1 && getComputedStyle(above).overflowX !== "visible")) above = above.parentElement;
      if (above !== region) continue;
      const start = b.left + (framed ? 0 : parseFloat(look.paddingLeft)) - first, end = last - b.right + (framed ? 0 : parseFloat(look.paddingRight));
      if (Math.abs(start) > 0.8 && Math.abs(start) < 6) wrong.push({ el, says: "begins " + round(start) + " px beside the line of the page" });
      if (Math.abs(end) > 0.8 && Math.abs(end) < 6 && (framed || look.textAlign === "end")) wrong.push({ el, says: "ends " + round(end) + " px beside the line of the page" });
    }
    return wrong;
  }
  /** Words that lie on other words. What is hidden by a ground of its own doesn't count. */
  function collisions() {
    const lines = textsIn(document.body).filter((l) => l.top > 0 && l.bottom < innerHeight).sort((a, b) => a.top - b.top), wrong = [];
    lines.forEach((a, i) => {
      for (let k = i + 1; k < lines.length && lines[k].top < a.bottom - 2; k++) {
        const b = lines[k], left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
        if (right - left < 3 || Math.min(a.bottom, b.bottom) - b.top < 3) continue;
        const [one, two] = [a.node.parentElement, b.node.parentElement], pile = document.elementsFromPoint((left + right) / 2, (b.top + Math.min(a.bottom, b.bottom)) / 2), first = pile.findIndex((e) => e === one || e === two), second = pile.findIndex((e, n) => n > first && (e === one || e === two));
        if (first < 0 || second < 0 || one === two || pile.slice(0, second).some((e) => isSeen(getComputedStyle(e).backgroundColor) && !e.contains(pile[second]))) continue;
        wrong.push({ el: two, says: "“" + b.node.data.trim().slice(0, 24) + "” lies on “" + a.node.data.trim().slice(0, 24) + "”" });
      }
    });
    return wrong;
  }

  /** The heads at the end of the lines of a graph: they touch what they point at, in its middle. */
  function heads() {
    return [...document.querySelectorAll("[marker-end]")].filter((line) => shown(line) || box(line).width > 0).map((line) => {
      const long = line.getTotalLength(), m = line.getScreenCTM(), at = (n) => line.getPointAtLength(n).matrixTransform(m), [tip, back] = [at(long), at(long - 3)], wrong = [], way = Math.sign(tip.x - back.x) || 1;
      const goal = [...document.querySelectorAll("a, button")].filter((el) => !el.closest("svg")).map((el) => ({ el, r: box(el) })).filter(({ r }) => r.width > 40 && tip.y > r.top && tip.y < r.bottom && Math.abs((way > 0 ? r.left : r.right) - tip.x) < 24).sort((a, b) => Math.abs(a.r.top + a.r.height / 2 - tip.y) - Math.abs(b.r.top + b.r.height / 2 - tip.y))[0];
      if (!goal) wrong.push("points at nothing");
      const gap = goal && way * ((way > 0 ? goal.r.left : goal.r.right) - tip.x), off = goal && tip.y - (goal.r.top + goal.r.height / 2);
      if (goal && Math.abs(off) > 1) wrong.push("ends " + round(Math.abs(off)) + " px beside the middle");
      return { line, tip, off: goal && round(off), gap: goal && round(gap), wrong };
    });
  }

  const layers = () => [...document.querySelectorAll("body *")].filter((el) => !el.ownerSVGElement && el.role !== "tooltip" && shown(el) && (el.matches(":popover-open, dialog[open]") || (/fixed|absolute/.test(getComputedStyle(el).position) && isBoxed(el) && box(el).width > 90 && box(el).height > 30 && el.textContent.trim() && !el.closest(".graph, canvas, nav"))));
  /** A group that takes the focus as a whole is no control; what stands in it is. */
  const inFront = () => [...document.querySelectorAll(":popover-open:not([role=tooltip]), dialog[open], aside")].filter((el) => shown(el) && (el.localName !== "aside" || box(el).width > 0.9 * innerWidth)).at(-1);
  const controlsNow = () => [...document.querySelectorAll(CONTROL)].filter((el) => shown(el) && !el.closest("svg") && !(el.matches("label, [tabindex='0']:not(a, button)") && el.querySelector("button, a")));
  let known = new Set();

  /** Looks at the state of the page as it stands now. */
  function look() {
    const controls = controlsNow(), marks = marksIn(document.body), own = new Map(controls.map((el) => [el, []])), loose = [];
    for (const mark of marks) { const control = mark.host.closest(CONTROL); if (own.has(control)) own.get(control).push(mark); else if (mark.isArrow) loose.push(mark); }
    const list = [], times = new Map(), acts = [], front = inFront();
    const put = (what, el, mark, kind, facts) => { things.push({ el, mark }); list.push({ id: things.length - 1, what, kind, part: partOf(el) + (mark ? " | " + mark.shape : ""), name: labelOf(el) || labelOf(el.parentElement), shape: mark?.shape, isArrow: Boolean(mark?.isArrow), ...facts }); };
    for (const el of controls) {
      const way = wayTo(el), marked = own.get(el), n = (times.get(way) ?? 0) + 1;
      times.set(way, n);
      if (n <= 60) {
        const isList = el.matches("[popovertarget], [aria-haspopup], select"), kinds = marked.filter((m, i) => marked.findIndex((o) => o.shape === m.shape) === i);
        for (const mark of kinds.length ? kinds : [null]) if (mark || el.matches("button, summary, input, textarea, select, [role=option], label")) put(isList ? "list" : "control", el, mark, way + (mark ? " | " + mark.shape : "") + (isList ? " | " + (el.getAttribute("popovertarget") ?? "") : ""), measure(el, mark, marked));
      }
      const link = el.localName === "a" ? new URL(el.href, location.href) : null;
      if (!el.disabled && (front?.contains(el) ?? true)) acts.push({ way, says: labelOf(el), looks: marked.map((m) => m.host.className?.baseVal ?? m.host.className).join(" "), nth: n - 1, href: link && (link.origin === location.origin ? link.href : "elsewhere"), how: el.matches("input:not([type=checkbox], [type=radio], [type=range]), textarea") ? "type" : "click" });
    }
    for (const mark of loose) put("arrow", mark.host, mark, wayTo(mark.host) + " | " + mark.shape, measure(mark.host, mark, [mark]));
    for (const { line, tip, ...facts } of heads()) { things.push({ el: line, tip }); list.push({ id: things.length - 1, what: "head", kind: regionName(regionOf(line)) + " line." + (line.classList[0] ?? "") + " head", name: "head of a line", shape: "head", isArrow: true, ...facts }); }
    for (const el of document.querySelectorAll("canvas")) if (shown(el)) put("canvas", el, null, wayTo(el), { wrong: [] });
    for (const el of document.querySelectorAll("body *")) if (!front && !el.ownerSVGElement && HEARS.some((name) => el[name]) && shown(el)) { const way = wayTo(el), n = times.get("~" + way) ?? 0; times.set("~" + way, n + 1); acts.push({ way, says: labelOf(el), looks: "", nth: n, how: "hover" }); }
    const wrong = [...lineUp(controls), ...reach(controls), ...goesOn(), ...[...new Set(controls.map(regionOf))].filter((el) => el !== document.body).flatMap(edges), ...collisions()].map(({ el, says }) => { things.push({ el }); return { id: things.length - 1, kind: wayTo(el), name: labelOf(el), says }; });
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) wrong.push({ kind: "page", name: document.title, says: "the page scrolls sideways by " + (document.documentElement.scrollWidth - document.documentElement.clientWidth) + " px" });
    return { list, acts, wrong, tips: [...document.querySelectorAll("[title]")].filter(shown).length, layers: layers().map((el) => { things.push({ el }); return { id: things.length - 1, kind: wayTo(el), name: labelOf(el).slice(0, 30), isNew: !known.has(el) && (known.size > 0 || el.matches("dialog, [popover], aside")), title: el.id ? "#" + el.id : "", high: box(el).height, wide: box(el).width }; }) };
  }
  /**
   * How much of the page is small print: letters below 15 px, on the first screen and in all, sentences among them, and rows that say more than one
   * thing beside their title. Times, counts and axes may be small; what is worth reading may not.
   */
  function print() {
    const root = document.querySelector("aside") ?? document.querySelector("main"), sum = { first: 0, firstSmall: 0, all: 0, small: 0, sentences: [], crowded: 0, rows: 0 };
    if (!root) return null;
    for (const node of new Set(textsIn(root).map((l) => l.node))) {
      const el = node.parentElement, text = node.data.trim(), size = parseFloat(getComputedStyle(el).fontSize), many = text.replace(/\s/g, "").length, isSmall = size < 15, top = box(el).top;
      sum.all += many;
      if (isSmall) sum.small += many;
      if (top < innerHeight) { sum.first += many; if (isSmall) sum.firstSmall += many; }
      if (isSmall && !el.closest("time, code, table") && (HAN.test(text) ? (text.match(/[\u3400-\u9fff]/g) ?? []).length > 14 : text.split(/\s+/).length > 7)) sum.sentences.push(text.slice(0, 50));
    }
    for (const row of [...root.querySelectorAll("a, button, li, article")].filter((el) => shown(el) && box(el).height < 90 && el.querySelector(".title, b") && !el.querySelector("a, button, li"))) {
      const title = row.querySelector(".title, b"), beside = new Set(textsIn(row).filter((l) => !title.contains(l.node.parentElement)).map((l) => l.node.parentElement));
      sum.rows++;
      if (beside.size > 1) sum.crowded++;
    }
    return { ...sum, sentences: [...new Set(sum.sentences)] };
  }

  /** What says something as soon as one rests on it: a sentence of its own, or the whole of words that had to be cut. */
  function tips() {
    const front = inFront(), found = new Map();
    for (const el of (front ?? document.body).querySelectorAll("*")) {
      if (el.role === "tooltip" || !shown(el)) continue;
      const style = getComputedStyle(el), isCut = style.animationName.split(", ").includes("tail") && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2);
      if (!el.dataset.tip && !isCut) continue;
      const kind = wayTo(el) + (el.dataset.tip ? " | tip" : " | cut words");
      if (!found.has(kind)) { things.push({ el }); found.set(kind, { id: things.length - 1, kind, name: labelOf(el), says: el.dataset.tip ?? "" }); }
    }
    return [...found.values()];
  }
  const restAt = (id) => { const { el } = things[id]; if (!el.isConnected || !shown(el)) return null; el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); const r = box(el), spots = [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5]].map(([x, y]) => ({ x: r.left + x * r.width, y: r.top + y * r.height })); return spots.find(({ x, y }) => el.contains(document.elementFromPoint(x, y))) ?? null; };
  /** The small window that has opened for a thing: what it says, where it lies, and the piece of the page that shows both. */
  function tip(id) {
    const { el } = things[id], it = [...document.querySelectorAll("[role=tooltip]")].find(shown);
    if (!it) return null;
    const a = box(el), b = box(it), wrong = [], words = (text) => text.replace(/\s+/g, " ").trim();
    if (b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight) wrong.push("its tooltip reaches out of the window");
    if (a.height < 160 && b.bottom > a.top + 1 && b.top < a.bottom - 1 && b.left < a.right && b.right > a.left) wrong.push("its tooltip lies over it");
    if (it.scrollWidth > it.clientWidth + 1 || it.scrollHeight > it.clientHeight + 1) wrong.push("its tooltip is cut");
    if (!words(it.textContent)) wrong.push("its tooltip is empty");
    if (el.dataset.tip && words(it.textContent) === words(el.innerText ?? "")) wrong.push("its tooltip says only what stands there");
    const all = union([a.width < 420 ? a : { left: Math.max(a.left, b.left - 20), right: Math.min(a.right, b.right + 20), top: Math.max(a.top, b.top - 60), bottom: Math.min(a.bottom, b.bottom + 60) }, b]);
    return { text: words(it.textContent), wrong, clips: [{ x: Math.max(0, all.left - 8) + scrollX, y: Math.max(0, all.top - 6) + scrollY, width: Math.min(innerWidth, all.right + 8) - Math.max(0, all.left - 8), height: all.bottom - all.top + 14 }] };
  }
  const remember = () => { known = new Set([document.body, ...layers()]); };

  /** The part of the page to cut out for a thing: the whole of a small one, both ends of a long one. */
  function frame(id, half = 62) {
    const { el, mark, tip } = things[id];
    if (!el.isConnected || !(tip || shown(el))) return null;
    const PAD = 5, TALL = 46, cut = (left, right, top, bottom) => ({ x: left + scrollX, y: top + scrollY, width: right - left, height: bottom - top });
    if (tip) { el.closest(".graph, main")?.querySelector("svg"); const m = el.getScreenCTM(), p = el.getPointAtLength(el.getTotalLength()).matrixTransform(m); return [cut(p.x - half, p.x + half, p.y - 20, p.y + 20)]; }
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const r = box(el), ink = mark?.ink?.(), y = ink ? ink.y : (r.top + r.bottom) / 2, isTall = r.height + 2 * PAD > TALL, top = isTall ? Math.max(r.top - PAD, y - TALL / 2) : r.top - PAD, bottom = isTall ? Math.min(r.bottom + PAD, top + TALL) : r.bottom + PAD;
    const left = Math.max(0, r.left - PAD), right = Math.min(innerWidth, r.right + PAD), wide = 2 * half, words = textsIn(el).filter((l) => l.y > top && l.y < bottom).sort((p, q) => p.left - q.left);
    const part = (middle, size) => { const start = Math.max(left, Math.min(right - size, middle - size / 2)); return cut(start, start + size, top, bottom); };
    if (right - left <= wide + 4) return [cut(left, right, top, bottom)];
    if (!ink) return [part((words[0]?.left ?? left) + half - 14, wide)];
    const near = words.filter((l) => l.right > ink.left - half && l.left < ink.right + half);
    return near.length || !words.length ? [part(ink.x, wide)] : [part(words[0].left + half / 2 - 8, half), part(ink.x, half)];
  }
  /** How high a place is with all that has to be scrolled for. */
  const tall = () => { const drawer = [...document.querySelectorAll("aside")].filter(shown).at(-1), inner = drawer && [drawer, ...drawer.querySelectorAll("*")].filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; return { isDrawer: Boolean(inner), top: inner ? scrollY : 0, tall: inner ? innerHeight + inner.scrollHeight - inner.clientHeight : document.documentElement.scrollHeight }; };
  const whole = (id) => { const { el } = things[id]; if (!el.isConnected) return null; if (el.localName === "canvas") el.scrollIntoView({ block: "center", behavior: "instant" }); const r = box(el), left = Math.max(0, r.left - 6), top = Math.max(0, r.top - 6); return [{ x: left + scrollX, y: top + scrollY, width: Math.min(innerWidth, r.right + 6) - left, height: Math.min(innerHeight, r.bottom + 6) - top }]; };

  const find = ({ way, says, nth, how }) => { const all = (how === "hover" ? [...document.querySelectorAll("body *")].filter((el) => shown(el) && HEARS.some((name) => el[name])) : controlsNow()).filter((el) => wayTo(el) === way); return all.find((el) => labelOf(el) === says) ?? all[Math.min(nth, all.length - 1)]; };
  let aimed = null;
  /** Where to press so that the thing itself is hit, not a link inside it and not what lies over it. */
  function aim(step) {
    const el = (aimed = find(step));
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = box(el), spots = [[0.5, 0.5], [0.12, 0.5], [0.9, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.2], [0.5, 0.85]].map(([x, y]) => [r.left + x * r.width, r.top + y * r.height]);
    const hit = spots.find(([x, y]) => { const top = document.elementFromPoint(x, y); return top && el.contains(top) && (top.closest(CONTROL) === el || step.how === "hover" || top === el) || (el.localName === "canvas" && top?.localName === "canvas"); });
    return hit ? { x: hit[0], y: hit[1] } : { covered: plainName(document.elementFromPoint(...spots[0]) ?? document.body) };
  }

  /** What has just opened, how it stands to what opened it, and what is wrong with it. */
  function opened(id) {
    const { el } = things[id], r = box(el), from = aimed && box(aimed), wrong = [], isList = el.matches("[popover]") && el.querySelector("[role=option], [aria-current]"), options = [...el.querySelectorAll("[role=option], button[aria-current], button")].filter(shown), now = document.activeElement;
    if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) wrong.push("reaches out of the window");
    if (el.scrollWidth > el.clientWidth + 1) wrong.push("scrolls sideways");
    if (isList && from) {
      if (r.width < from.width - 1) wrong.push("is " + round(from.width - r.width) + " px narrower than its button");
      if (Math.min(Math.abs(r.left - from.left), Math.abs(r.right - from.right)) > 1.5 && r.left > 9 && r.right < innerWidth - 9 && r.width < innerWidth - 40) wrong.push("shares no edge with its button (" + round(r.left - from.left) + ", " + round(r.right - from.right) + ")");
      const over = Math.min(r.bottom, from.bottom) - Math.max(r.top, from.top);
      if (over > 0) wrong.push("covers its button by " + round(over) + " px");
      const chosen = options.filter((o) => o.getAttribute("aria-selected") === "true" || o.getAttribute("aria-current") === "true");
      if (!chosen.length) wrong.push("marks no entry as the chosen one");
      const plain = options.find((o) => !chosen.includes(o)), looks = (o) => { const s = getComputedStyle(o); return [s.backgroundColor, s.fontWeight, s.color, Boolean(o.querySelector("svg"))].join(); };
      if (plain && chosen[0] && looks(chosen[0]) === looks(plain)) wrong.push("the chosen entry looks like the others");
      if (innerWidth >= 700 && new Set(options.map((o) => round(box(o).height))).size > 1) wrong.push("entries of different heights: " + [...new Set(options.map((o) => round(box(o).height)))].join(", "));
    }
    const cut = options.filter((o) => [...o.querySelectorAll("span, b")].some((s) => shown(s) && getComputedStyle(s).overflowX !== "visible" && s.scrollWidth > s.clientWidth + 1 && !s.closest("[title]"))).length;
    if (cut) wrong.push(cut + " entries are cut");
    if (!el.contains(now) && el.matches("[popover], dialog")) wrong.push("does not take the focus");
    const spots = [[0.5, 0.5], [0.04, 0.04], [0.96, 0.04], [0.04, 0.96], [0.96, 0.96]].map(([x, y]) => [r.left + x * r.width, r.top + y * r.height]).filter(([x, y]) => x > 0 && y > 0 && x < innerWidth && y < innerHeight);
    if (spots.some(([x, y]) => { const top = document.elementFromPoint(x, y); return top && !el.contains(top) && !top.contains(el); })) wrong.push("something lies over it");
    return { wide: round(r.width), high: round(r.height), at: [round(r.left), round(r.top)], entries: isList ? options.length : undefined, isList: Boolean(isList), isModal: el.matches("dialog"), scrolls: el.scrollHeight > el.clientHeight + 1, x: (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2, y: (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2, wrong };
  }
  /** What moves on the page when the pointer comes near a control, and whether the name that unfolds stands whole inside it, behind its sign. */
  let stood = null;
  function near(id) {
    const { el } = things[id];
    if (!el.isConnected || !shown(el)) return null;
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const r = box(el);
    stood = { el, was: r, words: textsIn(el).length, others: controlsNow().filter((one) => one !== el && !one.contains(el) && !el.contains(one)).map((one) => [one, box(one)]) };
    return { x: r.left + Math.min(r.width / 2, 20), y: r.top + r.height / 2 };
  }
  function moved() {
    const { el, was, words, others } = stood, r = box(el), group = el.parentElement, wrong = [], lines = textsIn(el), sign = [...el.querySelectorAll("svg")].filter(shown).map(inkOfShape)[0];
    for (const [one, before] of others) {
      const now = box(one), far = Math.max(Math.abs(now.left - before.left), Math.abs(now.top - before.top));
      if (far > 0.6 && one.isConnected && !group.parentElement.contains(one)) { wrong.push("“" + labelOf(one) + "” moves by " + round(far) + " px when one comes near"); break; }
      if (Math.min(now.right, r.right) - Math.max(now.left, r.left) > 1 && Math.min(now.bottom, r.bottom) - Math.max(now.top, r.top) > 1 && !(Math.min(before.right, was.right) - Math.max(before.left, was.left) > 1)) { wrong.push("it lies on “" + labelOf(one) + "” when one comes near"); break; }
    }
    if (lines.length > words) {
      const all = union(lines);
      if (all.left < r.left - 0.5 || all.right > r.right + 0.5) wrong.push("its name unfolds outside of it");
      if (sign && all.left < sign.right) wrong.push("its name unfolds in front of its sign");
      if (r.right > innerWidth + 1 || r.left < -1) wrong.push("unfolds out of the window");
    } else if (el.matches(".deed") && !words) wrong.push("its name does not unfold");
    return wrong;
  }
  const isOpen = (id) => things[id].el.isConnected && shown(things[id].el);
  /** Where the focus went, unless it is back on what was pressed, or on something else when that is gone. */
  const hasFocus = () => { const now = document.activeElement ?? document.body; return aimed?.contains(now) || (now !== document.body && !(aimed && shown(aimed))) ? "" : plainName(now); };
  /** Where everything behind the thing is scrolled to. */
  const scrolls = (id) => { const { el } = things[id]; return JSON.stringify([scrollY, ...[...document.querySelectorAll("body *")].filter((one) => !el.contains(one) && one.scrollTop > 0).map((one) => [plainName(one), one.scrollTop])]); };
  /** A place outside of the thing where a press does nothing else. */
  function beside(id) {
    const r = box(things[id].el);
    for (let y = 12; y < innerHeight; y += 24) for (let x = 12; x < innerWidth; x += 24) if (x < r.left - 8 || x > r.right + 8 || y < r.top - 8 || y > r.bottom + 8) { const top = document.elementFromPoint(x, y); if (!top || !top.closest(CONTROL) || top.closest("dialog") === things[id].el) return { x, y }; }
    return null;
  }

  const looksNow = (el) => { const s = getComputedStyle(el); return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.backgroundColor, s.borderColor, s.boxShadow, s.textDecorationLine, s.color].join("|"); };
  let before = null;
  /** The control that has the focus now, and whether the one before looked different while it had it. */
  function stop() {
    const el = document.activeElement, last = before, answer = {};
    if (last && last.el.isConnected && last.el !== el && looksNow(last.el) === last.look && !last.el.matches("input, textarea")) answer.unseen = { way: wayTo(last.el), name: labelOf(last.el) };
    before = el && el !== document.body ? { el, look: looksNow(el) } : null;
    if (!before) return { ...answer, isOut: true };
    const s = getComputedStyle(el), wide = s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset), r = box(el);
    if (wide > 0) for (let at = el.parentElement; at && at !== document.documentElement; at = at.parentElement) { const own = getComputedStyle(at), b = box(at); if (own.overflowX === "visible" || own.position === "static" && s.position === "absolute") continue; const goesOn = [at.scrollWidth > at.clientWidth + 1, at.scrollHeight > at.clientHeight + 1], cut = Math.max(goesOn[0] ? 0 : Math.max(b.left - r.left, r.right - b.right) + wide, goesOn[1] ? 0 : Math.max(b.top - r.top, r.bottom - b.bottom) + wide); if (cut > 0.9) { answer.ring = { way: wayTo(el), name: labelOf(el), says: "its focus ring is cut by " + round(cut) + " px in " + plainName(at) }; break; } if (/auto|scroll/.test(own.overflowX)) break; }
    if (r.bottom < 0 || r.top > innerHeight) answer.away = { way: wayTo(el), name: labelOf(el), says: "has the focus outside of the window" };
    return { ...answer, way: wayTo(el), name: labelOf(el) };
  }

  /** Waits until nothing moves, nothing is fetched and the page has stopped changing. */
  function settled(most = 700, quiet = 28) {
    return new Promise((done) => {
      const began = performance.now();
      let last = began;
      const watch = new MutationObserver(() => { last = performance.now(); });
      watch.observe(document, { subtree: true, childList: true });
      const check = () => {
        const now = performance.now(), isMoving = document.getAnimations().some((a) => a.timeline === document.timeline && a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
        if (now - began > most || (now - last > quiet && !isMoving && !flying && document.querySelector("main")?.children.length)) { watch.disconnect(); requestAnimationFrame(() => done(Math.round(now - began))); } else setTimeout(check, 12);
      };
      check();
    });
  }
  function say(language) {
    localStorage.setItem("swarm language", language);
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
    dispatchEvent(new Event("route"));
  }
  window.lens = { look, print, tips, restAt, tip, near, moved, tall, frame, whole, aim, press: () => aimed?.focus(), opened, isOpen, hasFocus, scrolls, beside, stop, settled, say, remember, element: (id) => things[id].el, forget: () => { before = null; } };
}
