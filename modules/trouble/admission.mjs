import { boundEvidence, mask } from "../../core/scrub.mjs";
import { short } from "../../core/text.mjs";
import { causeKey, codeInfo, isNeverRetried, titleOf, validateFault } from "./codes.mjs";
import { errors } from "../../core/answer.mjs";
import { scheduled } from "../../core/frame.mjs";
import { checkRecurrence, shouldReopenLeft } from "./retry.mjs";
import { active, find, nameOf, symptoms } from "./behind.mjs";
import { notifyChief, step, help, delays, humanAction, timer, watchForRelapse, escalate, respond } from "./response.mjs";

const STORM_SAMPLES_PER_MIN = 10;

export const KIND_TO_CODE = Object.freeze({
  "session.still": "still",
  "session.stuck": "empty.turns",
  "session.lost": "ended",
  "session.failed": "start.failed",
  "session.refused": "declined",
  "session.waiting": "failing",
  "session.interrupted": "failing",
  "session.blocked": "still",
  "limit.empty": "empty",
  "limit.hit": "empty",
  "limit.low": "burning",
  "run.lost": "run.lost",
  "run.unknown": "undecided",
  "proof.undecided": "undecided",
  "check.shaky": "shaky",
  "repo.red": "trunk.red",
  "repo.diverged": "moved",
  "repo.locked": "locked",
  "repo.left": "tree.left",
  "repo.failed": "push.refused",
  "hub.away": "slept",
  "hub.clock": "clock.jump",
  "hub.crash": "crash",
  "hub.loop": "avalanche",
  "hub.heavy": "slower",
  "hub.wal": "wal.grows",
  "hub.disk": "disk.short",
  "hub.corrupt": "damaged",
  "hub.overdue": "missing",
  "hub.front": "front.away",
  "hub.backup": "backup.offsite",
  "data.missing": "object.missing",
  "peer.drift": "copies.differ",
  "peer.split": "two.boards",
  "peer.gap": "ledger.gap",
  "machine.behind": "copy.behind",
  "machine.full": "cpu.short",
  "machine.leftover": "leftover",
  "machine.port": "port.taken",
  "network.broken": "line.broken",
  "network.unsteady": "line.unsteady",
  "network.away": "net.away",
  "network.cert": "certificate.ending",
  "network.version": "version.old",
  "access.refused": "refused",
  "access.flood": "flood",
  "access.secret": "secret.seen",
  "guard.held": "held.run",
  "guard.worse": "guard.worse",
  "notice.disputed": "not.you",
  "message.waiting": "waiting",
  "message.chatter": "chatter",
  "type.aside": "type.unreadable"
});

export function resolveCode(e) {
  return e?.code ?? e?.data?.code ?? KIND_TO_CODE[e?.kind] ?? "unknown";
}

const RULES = [
  ["machine", /^machine\./, /ENOSPC|no space left|disk (?:is )?full|out of memory/i, "The machine is out of resources"],
  ["refusal", /^session\.refused$/, /refused to complete|safeguards? flagged|flagged for possible/i, "The model declined the work"],
  ["allowance", /^limit\./,
    /usage limit|out of (?:extra )?usage|insufficient.balance|quota (?:is )?(?:exceeded|exhausted|reached)|exceeded_current_quota|rate limit|用量上限|余额不足/i,
    "The account has little or no time left"],
  ["network", /^network\./, /ECONN|ENETUNREACH|EAI_AGAIN|ENOTFOUND|network (?:error|unreachable)|connection (?:reset|refused)/i, "The connection failed"],
  ["hang", /^session\.(?:still|stuck|loop|silent)$/, null, "The agent stopped making progress"],
  ["crash", /^session\.(?:failed|lost|reopened)$|^run\.lost$/, null, "The work stopped unexpectedly"],
  ["provider", /^session\.(?:waiting|interrupted|blocked)$/, null, "The provider did not complete the request"],
  ["test", /^run\.failed$|^task\.held$/, null, "A check failed"],
  ["repository", /^repo\./, null, "The changes could not land"],
  ["data", /^data\./, /SQLITE_CORRUPT|database disk image is malformed/i, "Stored data needs attention"],
  ["access", /^access\.|^guard\.held/, null, "An access boundary tripped"],
  ["hub", /^hub\./, null, "The hub could not finish an operation"]
];

export function classify({ kind, level, text, detail, class: category }) {
  if (category) return category;
  const words = detail ?? text;
  const rule = RULES.find(([, , pattern]) => pattern?.test(words)) ?? RULES.find(([, events]) => events.test(kind));
  return rule?.[0] ?? (level >= 2 ? "hub" : undefined);
}

export function context(hub, e) {
  const session = nameOf(e.ref, "session") ?? e.data?.session ?? (e.by !== "hub" ? e.by : undefined);
  const agent = session && hub.tables.session.get(session);
  const task = nameOf(e.ref, "task") ?? e.data?.task ?? agent?.task;
  const work = task && hub.tables.task.get(task);
  const zone = e.zone ?? work?.zone ?? agent?.zone;
  const person = e.data?.person ?? work?.person ?? agent?.person ?? "user";
  const scope = work?.private ? `private:${task}` : "zone";
  return { session: agent?.name ?? session, task, zone, work, person, scope };
}

export function causeOf(e, ctx) {
  if (e.data?.thing || e.thing) {
    return causeKey({
      person: ctx.person ?? "user",
      zone: ctx.zone ?? "",
      scope: ctx.scope ?? "zone",
      class: e.class,
      thing: e.thing ?? e.data.thing,
      code: resolveCode(e)
    });
  }
  if (e.kind === "session.unreachable") return "pane/" + nameOf(e.ref, "session");
  if (e.kind.startsWith("limit.")) return e.ref;
  if (e.class === "machine") return "machine/" + e.machine;
  if (e.kind === "hub.fault" || e.kind === "hub.crash") {
    const stepOrWhere = e.data?.step ?? e.data?.where;
    const site = e.data?.site ?? stepOrWhere?.replace(/^session \S+ /, "session ") ?? e.text;
    return JSON.stringify(["hub", e.machine, site, e.data?.code ?? e.data?.sign]);
  }
  if (e.kind.startsWith("run.")) return JSON.stringify(["run", e.machine, e.data?.task ?? e.by, e.zone, e.data?.check ?? e.ref]);
  return JSON.stringify([e.class, e.machine, e.zone, e.ref ?? e.data?.step ?? e.data?.where ?? e.text]);
}

function thingOf(e) {
  if (e.thing) return e.thing;
  if (e.data?.thing) return e.data.thing;
  if (e.kind.startsWith("limit.")) return e.ref ?? "account/default";
  if (e.class === "machine") return "machine/" + (e.machine ?? "here");
  if (e.data?.site) return "site/" + e.data.site;
  return e.ref ?? `module/${e.by ?? "hub"}`;
}

function allowFullEvidence(hub, id, at) {
  const start = Math.floor(at / 60_000) * 60_000;
  return !hub.store.value(`SELECT 1 FROM event WHERE trouble=? AND level>=2 AND at>=? AND at<?
    LIMIT 1 OFFSET ?`, id, start, start + 60_000, STORM_SAMPLES_PER_MIN - 1);
}

export function observe(hub, e, stored = true) {
  if (e.kind === "alert.held" || e.kind === "alert.told") return;
  if (e.kind === "task.held" && e.data?.how === "undecided") return;
  if (e.kind === "hub.heavy" && !e.code && !e.data?.code && e.data?.step && Number.isFinite(e.data.ms)) return;
  if (e.kind === "hub.fault" && e.data?.step && Object.hasOwn(errors, e.data.code) && errors[e.data.code].status < 500) return;
  const { trouble } = hub.tables;
  const ctx = context(hub, e);
  const { session, task, zone, work, person, scope } = ctx;
  const cause = causeOf(e, ctx);
  const thing = thingOf(e);
  const code = resolveCode(e);

  function link(id, full = true) {
    const fields = { trouble: id, code, thing };
    if (!full) fields.detail = null;
    if (stored) hub.events.set(e.seq, fields);
    Object.assign(e, fields);
  }
  const faultZone = e.zone ?? zone ?? undefined;
  const faultPrivate = Boolean(work?.private || e.data?.private || scope?.startsWith("private:"));
  hub.count("fault." + e.class, 1, { zone: faultZone, private: faultPrivate });
  if (code === "unknown") hub.count("fault.unknown", 1, { zone: faultZone, private: faultPrivate });

  if (work?.spec?.trouble) {
    const root = trouble.first("WHERE era IS NULL AND id = ?", work.spec.trouble);
    if (!root) return root;
    link(root.id);
    const notified = hub.events.count("ref = ? AND json_extract(data, '$.blocked') = ?", "trouble/" + root.id, work.id);
    const next = "The coordinator will review the blocked repair.";
    step(hub, root, root.solved == null ? { next } : {}, "The repair stalled on “{title}”; the coordinator must review it.",
      { source: e.seq, blocked: work.id });
    if (!notified) notifyChief(hub, { zone: root.zone, task: work.id }, root.title + ". " + next);
    return root;
  }

  let row = find(hub, cause);
  const sessionFault = e.kind.startsWith("session.");
  if (!row) {
    const windowMs = (sessionFault && !e.thing && !e.data?.thing) ? hub.setting("quietAfterFix") * 60_000 : 30 * 86_400_000;
    const recent = trouble.first("WHERE hub=? AND cause=? AND era IS NULL AND solved >= ? ORDER BY solved DESC", hub.ledger?.id ?? "here", cause, hub.now() - windowMs);
    if (recent && (sessionFault || e.kind === "hub.fault" || e.class === "machine" || e.thing || e.data?.thing)) {
      row = recent;
    }
  }

  if (row) {
    const keepDetail = allowFullEvidence(hub, row.id, e.at);
    link(row.id, keepDetail);
    if (row.state === "left") {
      const nextCount = row.count + 1;
      if (!shouldReopenLeft(row, nextCount, e.level)) {
        trouble.set(row.id, { count: nextCount, last: e.at });
        return trouble.get(row.id);
      }
      step(hub, row, { state: "open", count: nextCount, log: e.seq, code, what: e.text || row.what },
        "“{title}” doubled or worsened while left; reopening.", { source: e.seq });
      return respond(hub, row, work, e);
    }

    if (row.state === "helped" && row.due != null && !watchForRelapse(row, e)) {
      step(hub, row, { count: row.count + 1, log: e.seq, code }, "The hub saw “{title}” again.", { source: e.seq });
      return escalate(hub, row);
    }

    if (row.solved != null || row.state === "watched" || (row.state === "helped" && row.due != null)) {
      hub.at(timer(row));
      const rec = row.solved != null ? checkRecurrence(row.solved, hub.now(), row.back ?? 0) : { back: row.back ?? 0 };
      const quietMs = hub.setting("quietAfterFix") * 60_000;
      const longHealthy = row.solved != null && (hub.now() - row.solved) >= quietMs;
      const change = {
        state: "open", solved: null, due: null, how: null, count: row.count + 1, tries: longHealthy ? 0 : row.tries,
        back: rec.back ?? row.back ?? 0, log: e.seq, code, what: e.text || row.what
      };
      step(hub, row, change, "“{title}” returned; the hub reopened the same investigation.", { source: e.seq });
      respond(hub, row, work, e);
      return trouble.get(row.id);
    }

    if (!keepDetail) {
      trouble.set(row.id, { count: row.count + 1, last: e.at, code });
      return trouble.get(row.id);
    }

    step(hub, row, { count: row.count + 1, log: e.seq, code, what: e.text || row.what }, "The hub saw “{title}” again.", { source: e.seq });
    if (work && row.helper === work.id && ["landing", "verify"].includes(work.state)) return help(hub, row, work, e);
    if (row.state !== "retrying") return trouble.get(row.id);
    const ev = hub.events.get(e.seq) ?? e;
    const faultView = { ...ev, class: ev?.class ?? row.class, code: ev?.code ?? code, thing: ev?.thing ?? thing };
    const retrySpec = hub.retries?.get(e.kind);
    if (retrySpec) {
      if (row.due != null && row.due > hub.now() && !humanAction(faultView) && !isNeverRetried(faultView)) {
        const until = ev.data?.until != null ? Number(ev.data.until) : null;
        if (until != null && until > row.due) return respond(hub, row, work, ev);
        return trouble.get(row.id);
      }
      return respond(hub, row, work, ev);
    }
    if (!delays[e.kind] || humanAction(faultView) || isNeverRetried(faultView) || row.due == null || row.tries >= delays[e.kind]?.length) {
      return respond(hub, row, work, ev);
    }
    return trouble.get(row.id);
  }

  const zh = hub.settings?.has("userLanguage") && hub.setting("userLanguage") === "zh";
  const lang = zh ? "zh" : "en", sep = zh ? "：" : ": ";
  const stepName = e.kind === "hub.fault" && typeof e.data?.step === "string" ? mask(e.data.step) : null;
  const subject = (zh ? work?.zh ?? work?.spec?.zh : null) ?? work?.title ?? stepName ?? session;
  const guardSubject = e.kind === "guard.worse" ? (e.data?.rule ? `rule ${e.data.rule} (${e.data.wrong}/${e.data.n} wrong)`
    : e.data?.model ? `model ${e.data.model}` : e.data?.class ? `missed ${e.data.class}` : e.data?.kind) : null;
  const known = code && code !== "unknown" && codeInfo(e.class, code);
  const problem = known || e.kind === "guard.worse"
    ? titleOf(e.class, code, lang)
    : zh ? titleOf(e.class, null, "zh") : (RULES.find(([key]) => key === e.class)?.[3] ?? titleOf(e.class, null, "en"));
  const title = code === "manual" && e.text ? short(mask(e.text), 150)
    : guardSubject ? short(problem + sep + guardSubject, 150)
    : subject ? short(problem + sep + subject, 150) : problem;
  const effect = code === "clock.jump"
    ? (zh ? "已按新时间重新核对截止时间和定时器。" : "Deadlines and timers were rechecked against the new time.")
    : subject ? (zh ? `“${subject}”已延迟执行。` : "Work on “" + subject + "” is delayed.")
    : (zh ? "操作无法完成。" : "The operation cannot finish.");
  const id = trouble.add({
    hub: hub.ledger?.id ?? "here",
    cause,
    class: e.class,
    code,
    thing,
    site: e.data?.site ?? null,
    state: "open",
    title,
    what: mask(e.text || problem),
    log: e.seq,
    opened: e.seq,
    zone,
    person,
    scope,
    machine: e.machine ?? "here",
    session,
    task,
    trace: e.trace ?? e.data?.trace ?? null,
    first: e.at,
    last: e.at,
    fixes: 0,
    back: 0,
    apart: 0,
    attempt: 0,
    next: zh ? "调度服务正在排查。" : "The hub is checking the cause.",
    effect
  });
  link(id);
  row = trouble.get(id);
  step(hub, row, {}, "The hub detected “{title}” and is checking the cause.", { source: e.seq });

  for (const childId of symptoms(hub, row)) {
    const child = trouble.get(childId);
    if (child && child.behind !== row.id) {
      hub.at(timer(child));
      const behindNext = zh ? `正在等待根因故障 #${row.id} 恢复。` : `Waiting on root trouble #${row.id}.`;
      step(hub, child, { state: "behind", behind: row.id, due: null, next: behindNext },
        `“{title}” now stands behind trouble #${row.id}.`, { behind: row.id });
    }
  }

  respond(hub, row, work, e);
  return trouble.get(id);
}

export function take(hub, draft, { strict = false } = {}) {
  return scheduled(() => takeInner(hub, draft, { strict }));
}

function takeInner(hub, draft, { strict = false } = {}) {
  if (draft?.seq != null) {
    if (!hub.owner || hub.live.takingFault) return null;
    hub.live.takingFault = true;
    try {
      const copy = { ...draft, class: draft.class ?? classify(draft) };
      const row = hub.isolate("trouble take", draft, () => observe(hub, copy, false));
      Object.assign(draft, copy);
      return row;
    } catch (err) {
      if (!String(err?.message).includes("No numbers left")) hub.log("trouble take deferred:", err.message);
      return null;
    } finally {
      hub.live.takingFault = false;
    }
  }
  const checked = validateFault(draft, { strict });
  const fault = checked.ok ? checked.fault : checked.fallback;
  const bounded = fault.detail ? boundEvidence(fault.detail) : null;
  return hub.tx(() => {
    const e = hub.emit(fault.kind, {
      ...fault,
      detail: bounded?.text ?? fault.detail,
      data: {
        ...(fault.data ?? {}),
        code: fault.code,
        thing: fault.thing,
        ...(bounded?.truncated ? { evidenceTruncated: true, evidenceBytes: bounded.originalBytes } : {})
      }
    });
    if (e.trouble != null) {
      return { event: e, trouble: hub.tables.trouble.get(e.trouble) };
    }
    if (hub.live.takingFault) return { event: e, trouble: null };
    hub.live.takingFault = true;
    try {
      const row = observe(hub, e);
      return { event: e, trouble: row ?? (e.trouble && hub.tables.trouble.get(e.trouble)) };
    } finally {
      hub.live.takingFault = false;
    }
  });
}
