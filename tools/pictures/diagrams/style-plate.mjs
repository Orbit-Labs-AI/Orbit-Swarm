import { box, line, text, way } from "../pen.mjs";
import { EDGE, GAP, WIDTH as PLATE } from "../plates.mjs";
import { CORNER } from "../style.mjs";

/** What a plate is made of, with its measures. */
export default (say) => {
  const window = (x, y, width, height, name) => box(x, y, width, height, "sheet", 12) + text(x + 20, y + 33, name, "name"), row = (x, y, width) => line(x, y, x + width, y);
  const mark = (x1, x2, y, words) => line(x1, y - 5, x1, y + 5, "way blue") + line(x2, y - 5, x2, y + 5, "way blue") + line(x1, y, x2, y, "way blue") + text((x1 + x2) / 2, y - 10, words, "small strong blue", "middle");
  return {
    height: 376,
    title: say("A plate joins whole windows of one board to one outline", "一张拼图由同一块看板的几个完整窗口拼成，外沿对齐"),
    about: say(`Three windows form one rectangle: a wide one above, two of different width below. The plate is ${PLATE} px wide and written with 2400 dots; ${EDGE} px of transparent edge hold the shadow, ${GAP} px lie between the windows, their corners are ${CORNER} px round.`, `三个窗口拼成一个矩形：上面一个宽的，下面两个宽度不同的。拼图宽 ${PLATE} px，输出 2400 点；四周留 ${EDGE} px 透明边放阴影，窗口之间相距 ${GAP} px，圆角 ${CORNER} px。`),
    body: [
      mark(150, 730, 44, say(PLATE + " px, 2400 dots", PLATE + " px，2400 点")),
      window(162, 64, 556, 150, say("The whole place, with its navigation", "完整的页面，带导航")), row(182, 122, 516), row(182, 152, 516), row(182, 182, 516),
      window(162, 230, 338, 122, say("What is open in it", "页面里打开的内容")), row(182, 288, 298), row(182, 318, 298),
      window(516, 230, 202, 122, say("The same, closer", "再走近一些")), row(536, 288, 162),
      text(752, 236, say(GAP + " px between them", "相距 " + GAP + " px"), "small soft"), way([[748, 232], [724, 232], [724, 222], [719, 222]], { look: "soft", ends: false, from: 0, to: 0 }),
      text(752, 78, say(CORNER + " px round", "圆角 " + CORNER + " px"), "small soft"), way([[748, 74], [718, 74]], { look: "soft", ends: false, from: 0, to: 2 }),
      text(752, 350, say(EDGE + " px for the shadow", "留 " + EDGE + " px 给阴影"), "small soft"), way([[748, 346], [726, 346]], { look: "soft", ends: false, from: 0, to: 0 })
    ]
  };
};
