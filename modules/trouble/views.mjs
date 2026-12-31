/** Authorized trouble reads, window-scoped holds/changed/like/steps computation and evidence retention predicate. */
import { page, fail } from "../../core/answer.mjs";
import { mask } from "../../core/scrub.mjs";
import { clock, short } from "../../core/text.mjs";
import { pageSize, scope } from "../view.mjs";
import { canSeeDetail, canSeeEvent, encodePosition } from "../log.mjs";
import { CLASSES, CLASS_TITLES, codeInfo, titleOf } from "./codes.mjs";
import { detectSuspectedCause, standsResolver } from "./behind.mjs";
import { gateView } from "./gate.mjs";
import KNOWN_CAUSES from "./known.json" with { type: "json" };
import { lookupKnown } from "./makers.mjs";
import { filterRepairRows, signedReleaseStatus } from "./repair.mjs";

const CHANGE_WINDOW_MS = 10 * 60_000;
const CHANGE_KINDS = new Set([
  "setting.changed", "harness.changed", "repo.landed", "zone.changed",
  "board.cut", "board.join", "rights.changed", "kit.changed", "update.installed"
]);

export function titleZh(row, subject) {
  if (row.code === "manual") return row.title;
  const info = row.code && row.code !== "unknown" ? codeInfo(row.class, row.code) : null;
  if (info) return info.zh + (subject ? "：" + short(subject, 130) : "");
  const base = CLASS_TITLES[row.class]?.zh ?? titleOf(row.class, row.code, "zh");
  const labels = {
    machine: "机器资源不足", refusal: "模型拒绝执行", allowance: "额度即将或已经用尽",
    network: "网络连接中断", hang: "智能体停滞", crash: "工作意外中断",
    provider: "模型服务没有响应", test: "检查未通过", repository: "更改未能合入",
    hub: "调度服务发生故障", data: "存储数据异常", access: "访问安全异常"
  };
  const label = labels[row.class] ?? base ?? "需要关注";
  return label + (subject ? "：" + short(subject, 130) : "");
}

const priorityRow = `SELECT t.id, t.era, t.solved IS NULL, t.state='human',
  (SELECT count(DISTINCT session) FROM (
     SELECT session FROM trouble WHERE id=t.id AND solved IS NULL AND era IS NULL AND NOT coalesce(held,0)
     UNION ALL
     SELECT session FROM trouble WHERE behind=t.id AND solved IS NULL AND era IS NULL AND NOT coalesce(held,0)
  )) FROM trouble t`;
const refresh = ids => `INSERT OR REPLACE INTO trouble_priority ${priorityRow} WHERE t.id IN (${ids});`;

// Only a root and the two ends of a changed link can change rank. Links never cross a visibility boundary.
export const priority = {
  made: 1, fill: "INSERT INTO trouble_priority " + priorityRow,
  triggers: `CREATE TRIGGER priority_add AFTER INSERT ON trouble BEGIN
      ${refresh("new.id,new.behind")}
    END;
    CREATE TRIGGER priority_move AFTER UPDATE OF behind, session, held, era, state, solved ON trouble
    WHEN old.behind IS NOT new.behind OR old.session IS NOT new.session OR old.held IS NOT new.held
      OR old.era IS NOT new.era OR old.state IS NOT new.state OR old.solved IS NOT new.solved BEGIN
      ${refresh("new.id,old.behind,new.behind")}
    END;
    CREATE TRIGGER priority_drop AFTER DELETE ON trouble BEGIN
      DELETE FROM trouble_priority WHERE id=old.id;
      ${refresh("old.behind")}
    END;`
};

function visibility(hub, view, and) {
  if (view.revoked) return and("0");
  if (view.owner || hub.access) return;
  const zones = Array.isArray(view.zones);
  and("NOT coalesce(held,0)");
  and(`(zone IS NULL OR zone ${zones ? "IN (SELECT value FROM json_each(?))" : "NOT IN (SELECT id FROM zone WHERE isolated)"})
    AND (zone IS NOT NULL AND scope NOT LIKE 'private:%' OR person=?)`,
    ...zones ? [JSON.stringify(view.zones)] : [], view.person ?? null);
}

export function troubleFilter(hub, args = {}, view = { owner: hub.owner }) {
  const cls = args.class ?? args.kind ?? args.type;
  if (cls) {
    for (const one of String(cls).split(",")) {
      if (!CLASSES.includes(one)) fail("missing", `no class ${one}: ${CLASSES.join(", ")}`);
    }
  }
  const filter = scope("troubles", { ...args, kind: cls,
    from: args.from ?? args.since, to: args.to ?? args.until }, view);
  const { and } = filter;
  visibility(hub, view, and);
  const open = args.state === "open" || !args.state && !args.all;
  if (open) and("solved IS NULL");
  else if (args.state && args.state !== "all") and("state=?", args.state);
  if (args.thing) and("thing=?", args.thing);
  if (args.code) and("code=?", args.code);
  return { ...filter, open };
}

export function authorizedRows(hub, args = {}, view = { owner: hub.owner }, paged = false) {
  const { where, values, and, open } = troubleFilter(hub, args, view);
  const single = args.id != null;
  if (single) and("id=?", Number(args.id));
  const fields = view.owner ? `, json_extract(e.data,'$.checkName') AS "check", json_extract(e.data,'$.passed') AS passed,
    json_extract(e.data,'$.failed') AS failed, json_extract(e.data,'$.skipped') AS skipped` : "";
  const subject = view.owner ? "coalesce(w.zh,json_extract(w.spec,'$.zh'),w.title)" : "CASE WHEN NOT coalesce(w.held,0) THEN coalesce(w.zh,w.title) END";
  const source = hub.ledger ? "e.origin=t.hub AND coalesce(e.sourceSeq,e.seq)=t.log" : "e.seq=t.log";
  const params = [...values];
  let after = "";
  if (!single) {
    params.push(args.period || null);
    if (args.page != null) {
      const parts = /^([01])\.(\d+)\.([1-9]\d*)$/.exec(args.page)?.slice(1).map(Number);
      if (!parts?.every(Number.isSafeInteger)) fail("usage", "invalid trouble page; start the list again");
      after = "AND (p.human,p.agents,p.id)<(?,?,?)";
      params.push(...parts);
    }
    params.push(pageSize(args.limit, 100, 500) + Number(paged));
  }
  const rank = paged ? ",p.human AS rankHuman,p.agents AS rankAgents" : "";
  return hub.store.all(`SELECT t.*, coalesce(e.seq,t.log) AS resolvedLog, ${subject} AS subject${fields}${rank}
    FROM ${single ? "" : "trouble_priority p CROSS JOIN"} (SELECT * FROM trouble WHERE ${where.join(" AND ")}) t
    LEFT JOIN task w ON w.id=t.task AND w.era IS t.era
    LEFT JOIN event e ON ${source}
    ${single ? "LIMIT 1" : `WHERE t.id=p.id AND p.era IS ? ${open ? "AND p.active=1" : ""}
      ${after} ORDER BY p.human DESC,p.agents DESC,p.id DESC LIMIT ?`}`, ...params);
}

function holds(hub, row, view) {
  const where = ["solved IS NULL", "era IS NULL"], values = [];
  visibility(hub, view, (sql, ...p) => { where.push(sql); values.push(...p); });
  const members = hub.store.get(`SELECT count(DISTINCT session) AS agents, count(DISTINCT task) AS tasks,
    json_group_array(DISTINCT person ORDER BY person) FILTER (WHERE person IS NOT NULL) AS persons,
    json_group_array(DISTINCT zone ORDER BY zone) FILTER (WHERE zone IS NOT NULL) AS zones
    FROM (SELECT session,task,person,zone FROM trouble WHERE id=? AND ${where.join(" AND ")}
      UNION ALL SELECT session,task,person,zone FROM trouble WHERE behind=? AND ${where.join(" AND ")})`,
      row.id, ...values, row.id, ...values);
  return { ...members, persons: JSON.parse(members.persons), zones: JSON.parse(members.zones) };
}

function changed(hub, row, view) {
  const events = hub.store.all(`SELECT at, kind, zone, text, held, [by] FROM event
    WHERE at BETWEEN ? AND ? AND (machine=? OR zone=?) AND kind IN (${[...CHANGE_KINDS].map(() => "?")})
    ORDER BY at DESC LIMIT 50`, row.first - CHANGE_WINDOW_MS, row.first, row.machine, row.zone, ...CHANGE_KINDS);
  return events.filter(e => canSeeEvent(hub, e, view)).slice(0, 10).reverse()
    .map(e => ({ at: e.at, kind: e.kind, say: e.text ?? e.kind }));
}

function like(hub, row, view) {
  const where = ["id!=?", "class=?", "solved IS NOT NULL", "era IS NULL"], values = [row.id, row.class];
  const and = (sql, ...p) => { where.push(sql); values.push(...p); };
  if (row.code) and("code=?", row.code);
  visibility(hub, view, and);
  return hub.store.all(`SELECT id,solved,coalesce(how,'itself') AS how, coalesce(remedy,next) AS remedy
    FROM trouble WHERE ${where.join(" AND ")} ORDER BY solved DESC LIMIT 3`, ...values);
}

function suspected(hub, row, view) {
  const where = ["solved IS NULL", "era IS NULL", "hub=?", "last BETWEEN ? AND ?"];
  const values = [row.hub, row.last - 60_000, row.last];
  visibility(hub, view, (sql, ...p) => { where.push(sql); values.push(...p); });
  const recent = hub.store.all(`SELECT last AS at, class, code, thing, machine FROM trouble WHERE ${where.join(" AND ")}`, ...values);
  return detectSuspectedCause(recent, standsResolver(hub), row.last);
}

function formatRow(hub, raw, view) {
  const { cause, due, notice, held, era, subject, resolvedLog, ...rest } = raw;
  const position = n => view.owner ? n : n == null ? undefined : encodePosition(hub, n, view);
  const gate = raw.thing && gateView(hub.store.get("SELECT mode,places,due FROM gate WHERE target=?", raw.thing));
  return { ...rest, log: position(resolvedLog), opened: position(rest.opened ?? resolvedLog), gate,
    apart: Boolean(rest.apart), zh: titleZh(rest, subject ?? rest.session) };
}

export function listTroubles(hub, args = {}, view = { owner: hub.owner }) {
  const result = page(authorizedRows(hub, args, view, true), {
    limit: pageSize(args.limit, 100, 500), cursorAfter: r => [r.rankHuman, r.rankAgents, r.id].join(".")
  });
  result.rows = result.rows.map(({ rankHuman, rankAgents, ...r }) => ({
    ...formatRow(hub, r, view), holds: holds(hub, r, view)
  }));
  return result;
}

export function describeTrouble(row, lang) {
  const zh = lang === "zh";
  const label = (en, cn) => (zh ? cn : en);
  const lines = [[row.id, row.state, row.class, row.code, row.zone, zh && row.zh ? row.zh : row.title].filter(Boolean).join("  ")];
  if (row.what) lines.push(label("What: ", "原因：") + row.what);
  if (row.effect) lines.push(label("Effect: ", "影响：") + row.effect);
  if (row.holds) {
    const parts = [];
    if (row.holds.agents) parts.push(label(`agents=${row.holds.agents}`, `智能体=${row.holds.agents}`));
    if (row.holds.tasks) parts.push(label(`tasks=${row.holds.tasks}`, `任务=${row.holds.tasks}`));
    if (row.holds.persons?.length) parts.push(label("persons=", "成员=") + row.holds.persons.join(","));
    if (row.holds.zones?.length) parts.push(label("zones=", "分区=") + row.holds.zones.join(","));
    lines.push(label("Holds: ", "受阻：") + (parts.length ? parts.join(", ") : label("none", "无")));
  }
  if (row.helper) lines.push(label("Helper: ", "修复任务：") + row.helper);
  if (row.next) lines.push(label("Next: ", "下一步：") + row.next);
  if (row.changed?.length) {
    lines.push(label("Changed: ", "近期变更：") + row.changed.slice(0, 5)
      .map(c => [clock(c.at), c.kind, c.say].filter(Boolean).join(" ")).join(" | "));
  }
  if (row.suspected?.length) {
    lines.push(label("Suspected: ", "疑似根因：") + row.suspected.map(s => s.thing).join(", "));
  }
  if (row.known?.say) {
    lines.push(label("Known: ", "已知问题：") + row.known.say + (row.known.fixed ? ` (${row.known.fixed})` : ""));
  }
  if (row.like?.length) {
    lines.push(label("Like: ", "历史相似：") + row.like.slice(0, 3)
      .map(l => `#${l.id} (${l.how})${l.remedy ? ": " + l.remedy : ""}`).join(" | "));
  }
  if (row.runbook) lines.push(label("Runbook: ", "排查手册：") + row.runbook);
  const evidence = Array.isArray(row.evidence) ? row.evidence : [];
  for (const step of [...(row.steps ?? []), ...evidence]) {
    if (step.unavailable) lines.push(step.reason);
    else if (step.text || step.detail) lines.push([clock(step.at), step.by, step.text, step.detail].filter(Boolean).join("  "));
  }
  if (row.evidence?.unavailable) lines.push(row.evidence.reason);
  if (row.rows) lines.push(zh ? "加上 --json 查看相关记录。" : "Use --json to inspect the related records.");
  return lines.join("\n");
}

export function showTrouble(hub, { id, log: wantLog = false, rows: wantRows = false }, view = { owner: hub.owner }) {
  const numId = Number(id);
  if (!Number.isSafeInteger(numId)) return;
  const [matched] = authorizedRows(hub, { id: numId, state: "all" }, view);
  if (!matched) return;
  const row = formatRow(hub, matched, view);
  const allowDetail = canSeeDetail(matched, view, hub);
  const source = hub.ledger ? "source.origin = e.origin AND coalesce(source.sourceSeq,source.seq)" : "source.seq";
  const steps = hub.store.all(
    `SELECT e.at, substr(e.kind, 9) AS state, e.by,
      CASE WHEN ? OR NOT coalesce(e.held, 0) THEN e.text END AS text,
      CASE WHEN ? THEN coalesce(e.detail, source.detail) END AS detail
      FROM event e LEFT JOIN event source ON ${source} = json_extract(e.data, '$.source')
      WHERE e.ref = ? ORDER BY e.seq LIMIT 2000`,
    +Boolean(view.owner), +Boolean(allowDetail), "trouble/" + row.id
  ).map(s => ({ ...s, detail: s.detail ? mask(s.detail) : undefined }));

  const suspectedList = suspected(hub, matched, view);
  const sourceEvent = matched.log != null ? hub.events.get(matched.resolvedLog ?? matched.log) : null;
  const known = sourceEvent?.data?.sign
    ? lookupKnown(hub.live.knownCauses ?? KNOWN_CAUSES, sourceEvent.data.sign, { verified: Boolean(signedReleaseStatus(hub)?.verified) })
    : null;
  const result = {
    ...row,
    holds: holds(hub, matched, view),
    changed: changed(hub, matched, view),
    like: like(hub, matched, view),
    ...(suspectedList.length && { suspected: suspectedList }),
    ...(known && { known }),
    steps,
    runbook: `skills/swarm-trouble/runbooks/${row.class}.md`
  };

  if (wantLog) {
    if (!allowDetail) {
      result.evidence = { unavailable: true, reason: "work right required to inspect evidence" };
    } else {
      const evs = hub.store.all(
        `SELECT seq, at, kind, code, thing, text, detail FROM event
         WHERE (trouble = ? OR seq = ?) AND (? OR NOT coalesce(held, 0)) ORDER BY seq DESC LIMIT 20`,
        row.id, matched.resolvedLog ?? matched.log ?? -1, +Boolean(view.owner)
      );
      result.evidence = evs.length
        ? evs.map(e => ({ seq: view.owner ? e.seq : encodePosition(hub, e.seq, view), at: e.at, kind: e.kind, code: e.code, text: e.text, detail: e.detail ? mask(e.detail) : "no evidence recorded" }))
        : [{ unavailable: true, reason: "no evidence recorded for this fault" }];
    }
  }

  if (wantRows) {
    if (!allowDetail) {
      result.rows = [];
      result.rowsUnavailable = "work right required to inspect touched rows";
    } else {
      const touched = [];
      if (matched.task) {
        const t = hub.tables.task.get(matched.task);
        if (t) touched.push({ table: "task", ...t });
      }
      if (matched.session) {
        const s = hub.tables.session.get(matched.session);
        if (s) touched.push({ table: "session", ...s });
      }
      result.rows = filterRepairRows(touched, {
        canReadRow: r => view.owner || (!r.held && (!Array.isArray(view.zones) || !r.zone || view.zones.includes(r.zone))),
        canReadCol: (_r, col) => col !== "secret" && col !== "token" && col !== "key"
      });
    }
  }

  return result;
}

export function troubleById(hub, id, view = { owner: hub.owner }) {
  const numId = Number(id);
  if (!Number.isSafeInteger(numId)) return;
  const [matched] = authorizedRows(hub, { id: numId, state: "all" }, view);
  return matched ? formatRow(hub, matched, view) : undefined;
}

/**
 * Condition for events whose evidence must remain protected during log thinning (section 4.9):
 * open troubles, decisions, access faults, and first/last 3 samples of retained troubles.
 */
export function protectedCondition() {
  return {
    sql: `(
      kind = 'decision.made'
      OR class = 'access'
      OR trouble IN (SELECT id FROM trouble WHERE solved IS NULL)
      OR seq IN (SELECT opened FROM trouble WHERE opened IS NOT NULL)
      OR seq IN (SELECT log FROM trouble WHERE log IS NOT NULL)
    )`,
    isProtected(store, event) {
      if (!event) return false;
      if (event.kind === "decision.made" || event.class === "access") return true;
      const tid = event.trouble ?? event.data?.trouble;
      if (tid == null) return false;
      const t = store.get("SELECT id, solved, opened, log FROM trouble WHERE id = ?", tid);
      if (!t) return false;
      if (t.solved == null) return true;
      if (event.seq === t.opened || event.seq === t.log) return true;
      // Protect first 3 and last 3 samples while the trouble row itself is retained
      const first3 = store.all("SELECT seq FROM event WHERE trouble = ? ORDER BY seq ASC LIMIT 3", tid).map(r => r.seq);
      if (first3.includes(event.seq)) return true;
      const last3 = store.all("SELECT seq FROM event WHERE trouble = ? ORDER BY seq DESC LIMIT 3", tid).map(r => r.seq);
      return last3.includes(event.seq);
    }
  };
}
