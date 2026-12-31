/** Deterministic list-to-points splitter preserving exact half-open UTF-16 offsets and line endings. */

const ZH_NUM = /^[一二三四五六七八九十百千]+$/;

function detectMarker(trimmed) {
  let m;
  // Checkbox: - [ ] foo, * [x] foo, [ ] foo
  if ((m = /^(?:[-*+•·–—]\s+)?\[([ xX])\]\s+(.*)$/.exec(trimmed))) {
    return { family: "bullet", sub: "checkbox", len: m[0].length - m[2].length, rest: m[2], index: null, checked: m[1].toLowerCase() === "x" };
  }
  // Markdown bullet: - foo, * foo, + foo, • foo, · foo, – foo, — foo
  if ((m = /^([-*+•·–—])\s+(.*)$/.exec(trimmed))) {
    return { family: "bullet", sub: m[1], len: m[0].length - m[2].length, rest: m[2], index: null };
  }
  // Explicit hierarchical dotted number: 1.1 foo, 2.1.3 foo
  if ((m = /^(\d+(?:\.\d+)+)[.)、]?\s+(.*)$/.exec(trimmed))) {
    return { family: "dotted", sub: "dotted", len: m[0].length - m[2].length, rest: m[2], index: null, explicit: m[1] };
  }
  // Arabic numbered: 1. foo, 1) foo, 1、foo
  if ((m = /^(\d{1,4})(?:([.)])\s+|([、．])\s*)(.*)$/.exec(trimmed))) {
    return { family: "arabic", sub: m[2] ?? m[3], len: m[0].length - m[4].length, rest: m[4], index: Number(m[1]) };
  }
  // Parenthesized Arabic: (1) foo, （1）foo
  if ((m = /^[（(](\d{1,4})[）)]\s*(.*)$/.exec(trimmed))) {
    return { family: "paren-arabic", sub: "()", len: m[0].length - m[2].length, rest: m[2], index: Number(m[1]) };
  }
  // Chinese numeral: 一、foo, 十二、foo
  if ((m = /^([一二三四五六七八九十百千]+)([、.．])\s*(.*)$/.exec(trimmed)) && ZH_NUM.test(m[1])) {
    return { family: "zh-num", sub: m[2], len: m[0].length - m[3].length, rest: m[3], index: m[1] === "一" ? 1 : 2 };
  }
  // Parenthesized Chinese numeral: （一）foo, (一) foo
  if ((m = /^[（(]([一二三四五六七八九十百千]+)[）)]\s*(.*)$/.exec(trimmed)) && ZH_NUM.test(m[1])) {
    return { family: "paren-zh", sub: "()", len: m[0].length - m[2].length, rest: m[2], index: m[1] === "一" ? 1 : 2 };
  }
  // Circled numerals ①..⑳
  if ((m = /^([\u2460-\u2473])\s*(.*)$/.exec(trimmed))) {
    return { family: "circled", sub: "circled", len: m[0].length - m[2].length, rest: m[2], index: m[1].codePointAt(0) - 0x2460 + 1 };
  }
  // Letter list: a) foo, (a) foo
  if ((m = /^(?:([a-z])[).]\s+|[（(]([a-z])[）)]\s*)(.*)$/.exec(trimmed))) {
    const ch = m[1] ?? m[2];
    return { family: "letter", sub: ")", len: m[0].length - m[3].length, rest: m[3], index: ch.charCodeAt(0) - 96 };
  }
  return null;
}

const TIER = { "zh-num": 1, "paren-zh": 2, arabic: 3, "paren-arabic": 4, circled: 5, letter: 6, bullet: 7, dotted: 8 };

function measureIndent(line) {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 32) col += 1;
    else if (c === 9) col += 2;
    else if (c === 0x3000) col += 2; // full-width ideographic space
    else break;
  }
  return col;
}

function scanLines(text) {
  const lines = [];
  let pos = 0;
  while (pos < text.length) {
    let end = pos;
    while (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) end++;
    let next = end;
    if (next < text.length && text.charCodeAt(next) === 13) next++;
    if (next < text.length && text.charCodeAt(next) === 10) next++;
    const raw = text.slice(pos, end);
    const leadMatch = /^\s*/.exec(raw);
    const trailMatch = /\s*$/.exec(raw);
    const lead = leadMatch[0].length;
    const contentStart = pos + lead;
    const contentEnd = Math.max(contentStart, end - trailMatch[0].length);
    const trimmed = raw.slice(lead, raw.length - trailMatch[0].length);
    lines.push({
      raw, trimmed, start: pos, end, next, contentStart, contentEnd,
      blank: trimmed.length === 0,
      indent: measureIndent(raw)
    });
    pos = next;
  }
  return lines;
}

function isFence(trimmed) {
  const m = /^(`{3,}|~{3,})/.exec(trimmed);
  return m ? { char: m[1][0], len: m[1].length } : null;
}

function isColonHeading(trimmed) {
  if (!trimmed || trimmed.length > 80) return false;
  if (!/[:：]$/.test(trimmed)) return false;
  if (/[。！？!?]/.test(trimmed.slice(0, -1))) return false;
  return true;
}

/** A short line without the marks of a sentence, right above a list, is what that list is called. With them it may be a wish of its own, and a wish is never lost as a heading. */
const isListName = trimmed => trimmed.length <= 40 && !/[，、；。！？]|[,;.!?](?:\s|$)/.test(trimmed);

/**
 * Split raw order text into numbered requirement points and headings.
 * Invariants:
 *   - Every non-whitespace character belongs to exactly one point or one heading (half-open UTF-16 [from, to)).
 *   - Line endings inside multi-line points are preserved verbatim in text.slice(p.from, p.to).
 *   - Fenced code blocks are never split as list items or headings.
 */
export function splitPoints(text) {
  if (typeof text !== "string" || !text.trim()) return { points: [], headings: [] };
  const lines = scanLines(text);

  // First pass: tag fence state, headings, and list markers.
  let fence = null;
  const tagged = lines.map(line => {
    if (fence) {
      const close = isFence(line.trimmed);
      if (close && close.char === fence.char && close.len >= fence.len && line.trimmed.slice(close.len).trim() === "") {
        fence = null;
      }
      return { ...line, inFence: true, marker: null, mdHeading: null };
    }
    const open = isFence(line.trimmed);
    if (open) {
      fence = open;
      return { ...line, inFence: true, fenceOpen: true, marker: null, mdHeading: null };
    }
    const h = /^(#{1,6})\s+(.+)$/.exec(line.trimmed);
    if (h) return { ...line, inFence: false, mdHeading: { level: h[1].length, text: h[2].trim() }, marker: null };
    const marker = line.blank ? null : detectMarker(line.trimmed);
    return { ...line, inFence: false, mdHeading: null, marker };
  });

  const hasAnyListMarker = tagged.some(l => l.marker !== null);
  const headings = [];
  const rawItems = []; // { kind: "point"|"heading", indent, marker, wordsLines, from, to, under }

  if (!hasAnyListMarker) {
    // Paragraph fallback: each non-empty paragraph (respecting headings & fences) is a point.
    let currentHeading = null;
    let cur = null;
    const flush = () => { if (cur) { rawItems.push(cur); cur = null; } };

    for (let i = 0; i < tagged.length; i++) {
      const l = tagged[i];
      if (l.blank && !l.inFence) { flush(); continue; }
      if (l.mdHeading) {
        flush();
        currentHeading = l.mdHeading.text;
        headings.push({ text: currentHeading, from: l.contentStart, to: l.contentEnd, level: l.mdHeading.level });
        continue;
      }
      if (!cur && !l.inFence && isColonHeading(l.trimmed)) {
        // Check if another non-blank line follows so a lone colon line is not dropped.
        const hasFollow = tagged.slice(i + 1).some(x => !x.blank && !x.mdHeading);
        if (hasFollow) {
          currentHeading = l.trimmed.replace(/[:：]$/, "").trim();
          headings.push({ text: currentHeading, from: l.contentStart, to: l.contentEnd, level: 2 });
          continue;
        }
      }
      if (!cur) {
        cur = { indent: l.indent, marker: null, words: [l.inFence ? l.raw : l.trimmed], from: l.contentStart, to: l.contentEnd, under: currentHeading };
      } else {
        cur.words.push(l.inFence ? l.raw : l.trimmed);
        if (!l.blank) cur.to = l.contentEnd;
      }
    }
    flush();

    // If input had only headings and zero points, keep them as points so nothing is lost.
    if (!rawItems.length && headings.length) {
      const h = headings.pop();
      rawItems.push({ indent: 0, marker: null, words: [h.text], from: h.from, to: h.to, under: null });
    }

    const points = rawItems.map((item, idx) => ({
      n: String(idx + 1),
      words: item.words.join("\n").trim(),
      from: item.from,
      to: item.to,
      under: item.under,
      depth: 0
    }));
    return { points, headings };
  }

  // List mode: parse headings, colon-intro headings, list items and continuation lines/code blocks.
  // Look ahead to know which marker families recur at each indent level.
  const familyCounts = new Map();
  for (const l of tagged) {
    if (!l.marker) continue;
    const k = l.indent + ":" + l.marker.family;
    familyCounts.set(k, (familyCounts.get(k) ?? 0) + 1);
  }

  let currentHeading = null;
  let cur = null;
  const flush = () => { if (cur) { rawItems.push(cur); cur = null; } };

  for (let i = 0; i < tagged.length; i++) {
    const l = tagged[i];
    if (l.blank) {
      if (l.inFence && cur) cur.words.push(l.raw);
      continue;
    }
    if (l.mdHeading) {
      flush();
      currentHeading = l.mdHeading.text;
      headings.push({ text: currentHeading, from: l.contentStart, to: l.contentEnd, level: l.mdHeading.level });
      continue;
    }
    if (l.marker) {
      flush();
      cur = {
        indent: l.indent,
        marker: l.marker,
        words: [l.marker.rest.trim()],
        from: l.contentStart,
        to: l.contentEnd,
        under: currentHeading
      };
      continue;
    }
    // A line that ends with a colon, or a bare name at the beginning of a group, introduces the list below it (not inside a fence, not indented under the current item).
    const isBare = (!cur || tagged[i - 1].blank && l.indent <= cur.indent) && isListName(l.trimmed);
    if (!l.inFence && (isBare || isColonHeading(l.trimmed))) {
      const nextReal = tagged.slice(i + 1).find(x => !x.blank);
      if (nextReal && (nextReal.marker || !isBare && nextReal.indent > l.indent)) {
        flush();
        currentHeading = l.trimmed.replace(/[:：]$/, "").trim();
        headings.push({ text: currentHeading, from: l.contentStart, to: l.contentEnd, level: 2 });
        continue;
      }
    }
    if (cur) {
      // Continuation line (including fenced code block) belongs to the active point.
      cur.words.push(l.inFence ? l.raw : l.trimmed);
      cur.to = l.contentEnd;
    } else {
      // Leading prose line before the first list marker becomes a point so zero signs are uncovered.
      cur = {
        indent: l.indent,
        marker: null,
        words: [l.inFence ? l.raw : l.trimmed],
        from: l.contentStart,
        to: l.contentEnd,
        under: currentHeading
      };
      // If followed by blank line before a list, keep as its own paragraph point.
      const next = tagged[i + 1];
      if (!next || next.blank || next.marker || next.mdHeading) flush();
    }
  }
  flush();

  // Assign hierarchical point numbers (1, 2, 2.1, 2.2, 3, ...).
  // Stack entries: { indent, family, count }
  const stack = [];
  const points = [];

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    const fam = item.marker?.family ?? "prose";

    if (!stack.length) {
      stack.push({ indent: item.indent, family: fam, count: 1 });
    } else {
      // Pop deeper indents first.
      while (stack.length > 1 && item.indent < stack.at(-1).indent) stack.pop();
      const top = stack.at(-1);

      if (item.indent > top.indent) {
        stack.push({ indent: item.indent, family: fam, count: 1 });
      } else if (item.indent < top.indent) {
        // Dedented below root indent: reset root level.
        top.indent = item.indent;
        top.family = fam;
        top.count += 1;
      } else {
        // Same indent as top of stack.
        const ancestorIdx = stack.findLastIndex(s => s.indent === item.indent && s.family === fam);
        if (ancestorIdx >= 0) {
          stack.length = ancestorIdx + 1;
          stack[ancestorIdx].count += 1;
        } else if (fam === "bullet" && top.family === "bullet") {
          top.count += 1;
        } else {
          const topTier = TIER[top.family] ?? 9;
          const curTier = TIER[fam] ?? 9;
          const outerRenews = rawItems.slice(i + 1).some(later => later.indent === item.indent && (later.marker?.family ?? "prose") === top.family);
          const chineseOutlineNest = (top.family === "zh-num" || top.family === "paren-zh") && curTier > topTier;
          const subNest = curTier > topTier && (chineseOutlineNest || outerRenews);
          if (subNest) {
            stack.push({ indent: item.indent, family: fam, count: 1 });
          } else {
            top.family = fam;
            top.count += 1;
          }
        }
      }
    }

    const n = stack.map(s => s.count).join(".");
    points.push({
      n,
      words: item.words.join("\n").trim(),
      from: item.from,
      to: item.to,
      under: item.under,
      depth: stack.length - 1
    });
  }

  return { points, headings };
}
