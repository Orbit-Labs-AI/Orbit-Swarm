import { language } from "../../core/guard-words.mjs";
import { count, DAY } from "./common.mjs";

const advice = {
  rule: ["Review the rule and try a lower score or a narrower exception.", "请复核规则，试用较低分数或更具体的例外条件。"],
  frequency: ["Review today's holds before changing the limit.", "请先复核今天的扣留记录，再调整限额。"],
  missed: ["Check the missed class and add a test example.", "请复核漏判的类别并补充测试样例。"],
  model: ["Compare the model decisions with the manual reviews.", "请将模型判断与人工审核结果进行对照。"]
};

function alarm(hub, zone, kind, data) {
  const subject = data.rule ?? data.model ?? data.class ?? "";
  const name = "alarm." + kind + "." + subject;
  if (!hub.store.run("INSERT OR IGNORE INTO guard_count VALUES(?,?,?,1)", Math.floor(hub.now() / DAY), zone ?? "*", name).changes) return;
  const [baseEn, baseZh] = advice[kind];
  const thing = "guard/" + kind + "/" + (subject || zone || "*");
  let en = baseEn, zh = baseZh;
  if (kind === "rule") {
    const ex = data.examples?.length ? " Recent examples: " + data.examples.map(e => e.case + (e.thing ? " (" + e.thing + ")" : "")).join(", ") + "." : "";
    const exZh = data.examples?.length ? " 最近例子：" + data.examples.map(e => e.case + (e.thing ? "（" + e.thing + "）" : "")).join("、") + "。" : "";
    en = `Guard rule ${data.rule}: ${data.wrong} of ${data.n} holds were wrong.${ex} ${baseEn}`;
    zh = `防护规则 ${data.rule}：${data.n} 次判定中有 ${data.wrong} 次误扣。${exZh}${baseZh}`;
  } else if (kind === "frequency") {
    en = `Guard held ${data.cases} cases in ${data.n} texts today. ${baseEn}`;
    zh = `今日 ${data.n} 段文字中扣留 ${data.cases} 案。${baseZh}`;
  } else if (kind === "missed") {
    en = `Guard missed a ${data.class} text after 30 quiet days. ${baseEn}`;
    zh = `防护漏拦了一段 ${data.class} 类文字（此前 30 天无命中）。${baseZh}`;
  } else if (kind === "model") {
    en = `Guard model ${data.model} disagreed on ${data.wrong} of ${data.n} cases. ${baseEn}`;
    zh = `防护模型 ${data.model} 在 ${data.n} 案中有 ${data.wrong} 案与人不一致。${baseZh}`;
  }
  hub.emit("guard.worse", {
    zone, level: 2, class: "hub", code: "guard.worse", thing,
    text: language(hub) === "zh" ? zh : en,
    data: { kind, code: "guard.worse", thing, ...data, say: en, zh }
  });
}

export function frequency(hub, zone, n, item, options = {}) {
  const first = item?.id != null && item.kind === "text" && item.first === item.id;
  if (first) count(hub, "cases", zone, options);
  if (n < 1000 || !first && n !== 1000) return;
  const cases = hub.store.value("SELECT n FROM guard_count WHERE day=? AND zone=? AND name='cases'",
    Math.floor(hub.now() / DAY), zone ?? "*") ?? 0;
  if (cases * 1000 > n * hub.setting("guardHolds")) alarm(hub, zone, "frequency", { n, cases });
}

export function missed(hub, row) {
  const hits = hub.tables.screening.first("WHERE thing=? AND stage='rules' ORDER BY id DESC", row.thing)?.hits ?? [];
  const kind = hits.filter(h => h.how !== "signal").sort((a, b) => b.score - a.score)[0]?.class;
  count(hub, "missed." + (kind ?? "unknown"), row.zone);
  if (!kind) return;
  const recent = hub.store.value(`SELECT 1 FROM screening WHERE zone IS ? AND stage='rules' AND action='hold' AND at>=?
    AND EXISTS(SELECT 1 FROM json_each(hits) WHERE json_extract(value,'$.class')=?) LIMIT 1`, row.zone, hub.now() - 30 * DAY, kind);
  if (!recent) alarm(hub, row.zone, "missed", { class: kind, thing: row.thing });
}

export function disagreement(hub, zone, hold) {
  if (!hold) return;
  for (const { stage: model } of hub.store.all("SELECT DISTINCT stage FROM screening WHERE hold=? AND stage IN ('jev','checker')", hold)) {
    const tally = hub.store.get(`SELECT count(DISTINCT r.hold) AS n,
      count(DISTINCT CASE WHEN (m.action='hold')<>r.good THEN r.hold END) AS wrong
      FROM screening r JOIN screening m ON r.hold=m.hold AND r.hub=m.hub AND m.stage=?
      WHERE r.zone IS ? AND r.stage='rules' AND r.good IS NOT NULL AND m.action IN ('pass','hold')`, model, zone);
    if (tally.n >= 20 && tally.wrong * 3 > tally.n) alarm(hub, zone, "model", { model, ...tally });
  }
}

export function judgement(hub, item) {
  const hits = hub.tables.screening.first("WHERE hold=? AND stage='rules'", item.id)?.hits ?? [];
  for (const rule of new Set(hits.map(h => h.rule))) {
    const tally = hub.store.get(`SELECT count(DISTINCT hold) AS n, count(DISTINCT CASE WHEN good=0 THEN hold END) AS wrong
      FROM screening WHERE stage='rules' AND good IS NOT NULL AND zone IS ?
      AND EXISTS(SELECT 1 FROM json_each(hits) WHERE json_extract(value,'$.rule')=?)`, item.zone, rule);
    if (tally.n >= 5 && tally.wrong * 2 > tally.n) {
      const examples = hub.store.all(`SELECT hold, thing FROM screening WHERE stage='rules' AND good=0 AND zone IS ?
        AND EXISTS(SELECT 1 FROM json_each(hits) WHERE json_extract(value,'$.rule')=?)
        ORDER BY judged DESC, id DESC LIMIT 3`, item.zone, rule)
        .map(r => ({ case: "G" + r.hold, thing: r.thing }));
      alarm(hub, item.zone, "rule", { rule, ...tally, examples });
    }
  }
  disagreement(hub, item.zone, item.id);
}
