/* A file that a question speaks of, shown where one reads the question: the picture itself, or the first lines of a text. The whole one is one touch away. */
import { fileTitle } from "./file-page.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { markdown } from "./markdown.js";
import { hrefOf } from "./parts.js";
import { learn, t, translated } from "./say.js";
import { use } from "./store.js";

learn({ "A file belongs to it that is not open to you.": "这里附有一份你无权查看的文件。" });

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i, ROOM = 900;
/** The first paragraphs of a text, as many as fit into ROOM, without the heading that says its title again. */
function beginning(text) {
  const parts = text.replace(/^\s*#\s[^\n]*\n/, "").trim().split(/\n{2,}/), own = [];
  for (let size = 0; parts.length && (!own.length || size + parts[0].length <= ROOM);) { size += parts[0].length; own.push(parts.shift()); }
  return own.join("\n\n");
}
/** The picture that FILE is, by its place in the library; null when it is something else. */
export const pictureOf = ({ id, place }, title, version) => (PICTURE.test(place ?? "") ? h("img", { src: "/file/A" + id + (version ? "@" + version : ""), alt: title, loading: "lazy" }) : null);
/** REF is A12, A12@2 for the version that was asked about, or the address of a version, "core:/plans/log.md@5". */
export function enclosed(ref) {
  const [, n, version = /@(\d+)$/.exec(ref)?.[1]] = /^A?(\d+)(?:@(\d+))?$/.exec(ref) ?? [], { data: file, error } = n ? use("enclosed " + ref, "artifact", { id: n, version }, { every: 60_000 }) : use("enclosed " + ref, "read", { what: ref }, { every: 60_000 });
  if (error) return h("p", { class: "soft", key: "file " + ref }, t("A file belongs to it that is not open to you."));
  if (!file) return null;
  const href = hrefOf("artifact/" + file.id), title = translated(fileTitle(file)), name = h("a", { class: "enclosed-name", href }, icon("read"), h("span", null, title));
  const picture = pictureOf(file, title, version), own = picture ? h("a", { href, "aria-label": title }, picture) : file.text ? h("div", { class: "prose" }, markdown(beginning(translated(file.text)))) : null;
  return h("section", { class: "enclosed", key: "file " + ref }, name, own);
}
