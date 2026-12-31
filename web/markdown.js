import { h } from "./dom.js";

const INLINE = /(`[^`]+`)|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g;
function inline(text) {
  const parts = [];
  let from = 0;
  for (const m of text.matchAll(INLINE)) {
    parts.push(text.slice(from, m.index));
    const [all, code, bold, slanted, label, target] = m;
    parts.push(code ? h("code", null, code.slice(1, -1)) : bold ? h("b", null, inline(bold)) : slanted ? h("i", null, slanted) : /^https?:\/\//.test(target) ? h("a", { href: target, rel: "noreferrer", target: "_blank" }, label) : h("span", { title: target }, label));
    from = m.index + all.length;
  }
  return [...parts, text.slice(from)];
}
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll("\\|", "|"));

/** Reads the Markdown of reports and task books. Everything becomes text in elements, so nothing in a file can do anything here. */
export function markdown(source) {
  const lines = source.replace(/^---\n[\s\S]*?\n---\n/, "").split("\n"), out = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i], fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1], [, marks, title] = /^(#{1,6})\s+(.*)$/.exec(line) ?? [];
    if (!line.trim()) { i++; continue; }
    if (fence) {
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) code.push(lines[i]);
      i++;
      out.push(h("pre", null, h("code", null, code.join("\n"))));
    } else if (marks) { out.push(h("h" + Math.min(6, marks.length + 1), null, inline(title))); i++; }
    else if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+$/.test(lines[i + 1] ?? "")) {
      const head = cells(line), rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(h("div", { class: "table" }, h("table", null, h("thead", null, h("tr", null, head.map((c) => h("th", null, inline(c))))), h("tbody", null, rows.map((r) => h("tr", null, r.map((c) => h("td", null, inline(c)))))))));
    } else if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const isNumbered = /^\s*\d/.test(line), items = [];
      for (; i < lines.length && lines[i].trim(); i++) {
        const [, depth, text] = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]) ?? [];
        if (text !== undefined) items.push({ depth: Math.min(3, Math.floor(depth.length / 2)), text });
        else if (items.length) items.at(-1).text += " " + lines[i].trim();
      }
      out.push(h(isNumbered ? "ol" : "ul", null, items.map(({ depth, text }) => h("li", { style: depth ? `margin-inline-start: ${depth * 1.4}em` : null }, inline(text.replace(/^\[( |x)\]\s+/i, (_, x) => (x === " " ? "☐ " : "☑ ")))))));
    } else if (/^\s*>/.test(line)) {
      const said = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) said.push(lines[i].replace(/^\s*>\s?/, ""));
      out.push(h("blockquote", null, inline(said.join(" "))));
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(h("hr")); i++; }
    else {
      const words = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*(`{3,}|~{3,})|\s*\||\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]) || (!words.length && i < lines.length); i++) words.push(lines[i].trim());
      out.push(h("p", null, inline(words.join(" "))));
    }
  }
  return out;
}
