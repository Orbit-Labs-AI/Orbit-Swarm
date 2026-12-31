import { box, designCss, dot, line, text } from "../pen.mjs";
import { EDGE, GAP, WIDTH as PLATE } from "../plates.mjs";
import { CORNER } from "../style.mjs";

/** What a plate is made of, with its measures. */
export default (say, c) => {
  const window = (x, y, width, height, name) => box(x, y, width, height, "sheet", 12) + text(x + 20, y + 33, name, "name");
  const row = (x, y, width) => line(x, y, x + width, y);
  const mark = (x1, x2, y, words) => line(x1, y - 5, x1, y + 5, "way blue") + line(x2, y - 5, x2, y + 5, "way blue") + line(x1, y, x2, y, "way blue") + text((x1 + x2) / 2, y - 10, words, "small strong blue", "middle");
  const vtick = (x, y1, y2) => line(x - 4, y1, x + 4, y1, "rule") + line(x - 4, y2, x + 4, y2, "rule") + line(x, y1, x, y2, "rule");
  const htick = (x1, x2, y) => line(x1, y - 4, x1, y + 4, "rule") + line(x2, y - 4, x2, y + 4, "rule") + line(x1, y, x2, y, "rule");
  return {
    height: 382,
    style: designCss(c),
    title: say("A plate joins whole windows of one board to one outline", "一张拼图由同一块看板的几个完整窗口拼成，外沿对齐"),
    about: say(`Three windows form one rectangle: a wide one above, two of different width below. The plate is ${PLATE} px wide and written with 2400 dots; ${EDGE} px of transparent edge hold the shadow, ${GAP} px lie between the windows, their corners are ${CORNER} px round.`, `三个窗口拼成一个矩形：上面一个宽的，下面两个宽度不同的。拼图宽 ${PLATE} px，输出 2400 点；四周留 ${EDGE} px 透明边放阴影，窗口之间相距 ${GAP} px，圆角 ${CORNER} px。`),
    body: [
      mark(150, 730, 38, say(PLATE + " px, 2400 dots", PLATE + " px，2400 点")),
      // Dashed outer plate boundary explicitly showing the 12 px shadow edge
      box(150, 52, 580, 312, "nothing", 16),
      window(162, 64, 556, 150, say("The whole place, with its navigation", "完整的页面，带导航")),
      row(182, 122, 516), row(182, 152, 516), row(182, 182, 516),
      window(162, 230, 338, 122, say("What is open in it", "页面里打开的内容")),
      row(182, 288, 298), row(182, 318, 298),
      window(516, 230, 202, 122, say("The same, closer", "再走近一些")),
      row(536, 288, 162),
      // Crisp callouts directly anchored to the exact geometry
      dot(714, 68, 3, "soft"), line(717, 68, 744, 68, "rule"),
      text(752, 72.5, say(CORNER + " px round", "圆角 " + CORNER + " px"), "small soft"),
      vtick(724, 214, 230), line(724, 222, 744, 222, "rule"),
      text(752, 226.5, say(GAP + " px between them", "相距 " + GAP + " px"), "small soft"),
      htick(718, 730, 344), line(730, 344, 744, 344, "rule"),
      text(752, 348.5, say(EDGE + " px for the shadow", "留 " + EDGE + " px 给阴影"), "small soft")
    ]
  };
};
