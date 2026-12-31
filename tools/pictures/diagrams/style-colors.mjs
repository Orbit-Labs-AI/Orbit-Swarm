import { designCss, dot, line, text } from "../pen.mjs";

/** The colors with what they mean, and the letters with their sizes, as they are on this ground. */
export default (say, colors) => {
  const meanings = [
    ["ink", "ink", say("what one reads", "正文")],
    ["soft", "soft", say("what accompanies it", "辅助文字")],
    ["blue", "blue", say("at work, in test, chosen", "进行中、测试中、已选中")],
    ["gold", "gold", say("done", "已完成")],
    ["orange", "orange", say("waits, or is worth a look", "在等待，或需要留意")],
    ["red", "red", say("went wrong, or needs a person", "出了错，或需要人处理")]
  ];
  const names = { ink: say("Ink", "墨色"), soft: say("Soft", "浅墨"), blue: say("Blue", "蓝"), gold: say("Gold", "金"), orange: say("Orange", "橙"), red: say("Red", "红") };
  return {
    height: 268,
    style: designCss(colors),
    title: say("Four colors have a meaning, everything else is ink", "只有四种颜色有含义，其余都是墨色"),
    about: say("Six colors with their values and meanings, and five sizes of letters from 13 to 30 px.", "六种颜色的数值与含义，以及 13 到 30 px 的五种字号。"),
    body: [
      meanings.map(([color, look, meaning], i) => {
        const y = 34 + i * 40;
        return dot(40, y, 11, look) + text(66, y + 5, names[color], "strong") + text(132, y + 5, colors[color], "code soft") + text(216, y + 5, meaning, "");
      }),
      line(486, 22, 486, 246, "rule"),
      `<text x="520" y="48" style="font-size:30px;font-weight:600">${say("Harbour map", "海港地图")}</text>`,
      text(520, 92, say("21 open tasks", "21 个未完成任务"), "head"),
      text(520, 128, say("Ferry times", "渡轮时刻"), "large"),
      text(520, 164, say("Show the first and the last ferry", "在码头旁显示首末班渡轮")),
      text(520, 196, say("Tester, 7 min", "测试员，7 分钟"), "small soft"),
      text(520, 232, "swarm task show T23", "code"),
      [[48, "30 / 600"], [92, "22 / 600"], [128, "18 / 600"], [164, "15 / 400"], [196, "13 / 400"], [232, "Source Code 13"]].map(([y, size]) => text(846, y, size, "small soft", "end"))
    ]
  };
};
