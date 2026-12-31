/** The person in the swarm: notices, points, standing answers, deputies, halts, calls, away & proof (Book 26). */
import { expectWipes } from "../core/erasure.mjs";
import { eraseCommand, joinErasure, resumeWipes, wipeSQL, wipeStatus } from "../core/erase.mjs";
import { hand, joinHandover } from "./human/handover.mjs";
import { sources } from "./human/sources.mjs";
import { inboxVerbs, noticeContent } from "./human/inbox.mjs";
import { freeze, thaw } from "../host/freeze.mjs";
import { getNoticeType, registerNoticeBoard } from "./human/types.mjs";
import {
  appendPoints, importBookPoints, POINT_SQL, pointAccept, pointAgree, pointVerbs, seedPoints, startPoints
} from "./human/point.mjs";
import { checkPlanCoverage, isRequestReadyForReview, pointReads, pointsOf } from "./human/progress.mjs";
import {
  awayOff, awayOn, dropStanding, isCompleteStructuredPermission, listStanding, permissionDigest,
  STANDING_SQL
} from "./human/standing.mjs";
import { announce, announceRaised, expireNotices, listNotices, NOTICE_SQL, save, shortNotice, showNotice, startNotices } from "./human/notice.mjs";
import { carry, carried, haltHome, withdrawn, workHome } from "./human/conditions.mjs";
import { registerNoticeSource } from "./human/notice-actions.mjs";
import { noticeBack, noticeSeen, resumeFromBack, returnDelegatedNotices, tickNoticeWake, resumeDeputies, deputyChanged } from "./human/followup.mjs";
import { raiseNotice, grantJob, joinGrants } from "./human/raise.mjs";
import { access, fail, levels, may } from "../core/rights.mjs";
import { clock, money } from "../core/text.mjs";
import { beginTouch, settleNotice } from "./human/answer.mjs";
import { PASSKEY_SQL } from "./human/passkey.mjs";
import {
  acknowledgeHalt, confirmMemberHalt, halt, importEmergencyHalt, lift, listHalts, receiveHalt, receiveHaltLift,
  readEmergencyHalt, showHalt, startHalts, tickHaltWake, writeEmergencyHalt
} from "./human/halt.mjs";
import { HALT_SQL, liveHalts, halted, meanwhile } from "./human/halt-scope.mjs";
import { placeOrder, prepareOrder, raiseFinishedReview, syncRequestReview } from "./human/order.mjs";
import {
  BELL_SQL, callsTodayCount, isUrgentNotice, markNotUrgent, nextCallFor,
  recordPersonLook, setBell, showBell
} from "./human/bell.mjs";
import { dispatchCall, escalate, pushJob, reconsider, replanOnSetting, ring, rang, startBells, stopBells } from "./human/calls.mjs";
import { ackAwaySeen, awayBounds, AWAY_SQL, awayReplayBounds, mergedDigested, showAway } from "./human/away.mjs";
import { askingFigures, askingTotals, FIGURES_SQL, returnedQuestion, signalWords } from "./human/figures.mjs";
import { assertHumanProof, claimNotYou, noWallsWarning, PROOF_SQL } from "./human/proof.mjs";

const SQL = [wipeSQL,
  POINT_SQL, NOTICE_SQL, STANDING_SQL, HALT_SQL, BELL_SQL, AWAY_SQL, FIGURES_SQL, PROOF_SQL, PASSKEY_SQL
].join("\n");

const seesNotice = `CASE WHEN type = 'access-reply' THEN
        NOT (SELECT guest FROM meta) AND EXISTS(SELECT 1 FROM json_each([to]) JOIN me ON me.name=value)
      ELSE NOT (SELECT guest FROM meta) AND (zone IS NULL OR zone IN (SELECT zone FROM reach)) AND (
        (form IN ('decide','review') AND (zone IS NOT NULL OR (SELECT global_see FROM meta)))
        OR (zone IS NULL AND (SELECT admin_all FROM meta)) OR zone IN (SELECT zone FROM reach WHERE level>=4)
        OR [by] IN (SELECT name FROM me) OR lies IN (SELECT name FROM me)
        OR EXISTS(SELECT 1 FROM json_each([to]) JOIN me ON me.name=value)) END`;

const personal = (_, caller) => ({ person: caller.person });

function noticeWords(n, lang) {
  if (!n) return "";
  const zh = lang === "zh";
  const lines = [`N${n.id} (${n.state})  ${n.title}`];
  if (n.why) lines.push(n.why);
  if (n.fixed?.act) {
    const { act, target, purpose } = n.fixed;
    lines.push(target ? `${act}: ${target}${purpose ? ` (${purpose})` : ""}` : purpose ? `${act} (${purpose})` : act);
  }
  if (n.detail) lines.push(n.detail);
  if (n.pinnedPoints?.length) {
    lines.push(zh ? "条目：" : "Points:");
    for (const p of n.pinnedPoints) {
      const check = p.proof
        ? (zh
          ? `检查 ${p.proof.held}/${p.proof.of}${p.proof.by ? "，" + p.proof.by : ""}`
          : `checks ${p.proof.held}/${p.proof.of}${p.proof.by ? " by " + p.proof.by : ""}`)
        : null;
      const meta = [p.state, check].filter(Boolean).join(", ");
      lines.push(`  ${p.n}. ${p.words}${meta ? (zh ? `（${meta}）` : ` (${meta})`) : ""}`);
      if (p.result) lines.push((zh ? "     结果: " : "     result: ") + p.result);
      if (p.see?.length) lines.push((zh ? "     文件: " : "     files: ") + p.see.join(", "));
    }
  }
  if (n.steps?.length) {
    const checked = new Set(n.checked ?? []);
    for (const [i, step] of n.steps.entries()) {
      const text = typeof step === "string"
        ? step
        : [step.title, step[zh ? "zh" : "en"] ?? step.do].filter(Boolean).join(zh ? "：" : ": ");
      lines.push(`  [${checked.has(i + 1) ? "x" : " "}] ${step?.n ?? i + 1}. ${text}`);
    }
  }
  for (const o of n.options ?? []) {
    const rec = o.key === n.recommend ? (zh ? "（推荐）" : " (recommended)") : "";
    lines.push(`- ${o.key}: ${o.text}${rec}${o.then ? " — " + o.then : ""}`);
  }
  if (n.because) lines.push((zh ? "理由: " : "because: ") + n.because);
  if (n.propose && !n.options?.length) lines.push((zh ? "建议: " : "propose: ") + n.propose);
  const open = ["below", "open", "back"].includes(n.state);
  if (open && !n.options?.length && n.may?.length) {
    const choices = n.may.filter(k => !["later", "back", "pass", "keep", "seen"].includes(k) || (n.type === "finished" && k === "back") || (n.type === "held" && k === "pass"));
    if (choices.length) lines.push((zh ? "选项: " : "choices: ") + choices.join(", "));
  }
  for (const t of n.talk ?? []) lines.push(`  ${t.by}: ${t.text}`);
  for (const a of n.answers ?? []) {
    const text = [a.choice, a.text].filter(Boolean).join(" ");
    lines.push(`${a.by}: ${text}`);
  }
  const withdrawn = n.did?.correction?.withdrawn;
  if (withdrawn) {
    const item = withdrawn.thing ? `${withdrawn.case} (${withdrawn.thing})` : withdrawn.case;
    const readers = withdrawn.readers?.length ? withdrawn.readers.join(", ") : (zh ? "无人读取" : "none");
    lines.push(zh ? `已撤回：${item}；已读：${readers}` : `withdrawn: ${item}; readers: ${readers}`);
  } else if (!open && n.state === "settled" && n.type === "held" && n.may?.includes("drop")) {
    lines.push(zh ? `撤回放行: swarm settle N${n.id} drop --instead` : `withdraw: swarm settle N${n.id} drop --instead`);
  }
  if (open) {
    if (n.type === "finished") {
      lines.push(zh
        ? `处理: swarm settle N${n.id} accept  |  退回条目: swarm settle N${n.id} back --point "1=原因"`
        : `next: swarm settle N${n.id} accept  |  send back: swarm settle N${n.id} back --point "1=reason"`);
    } else if (n.type === "permission" && n.data?.agent && n.data?.ask) {
      lines.push(zh
        ? `处理: swarm agent allow ${n.data.agent} --ask ${n.data.ask}  |  拒绝: swarm agent refuse ${n.data.agent} --ask ${n.data.ask}  |  浏览器: swarm open N${n.id}`
        : `next: swarm agent allow ${n.data.agent} --ask ${n.data.ask}  |  refuse: swarm agent refuse ${n.data.agent} --ask ${n.data.ask}  |  browser: swarm open N${n.id}`);
    } else if (n.type === "held") {
      const g = n.data?.case ? "G" + String(n.data.case).replace(/^G/, "") : null;
      lines.push(zh
        ? `处理: swarm open N${n.id}（放行或丢弃）` + (g ? `  |  终端放行: swarm guard pass ${g} "<原因>" --one  |  丢弃: swarm guard drop ${g} "<原因>" --one` : "")
        : `next: swarm open N${n.id} (pass or drop)` + (g ? `  |  terminal pass: swarm guard pass ${g} "<reason>" --one  |  drop: swarm guard drop ${g} "<reason>" --one` : ""));
    } else if (n.form !== "read") {
      const pick = n.recommend ?? n.options?.[0]?.key;
      const yours = n.may?.includes("yours") ? `  |  swarm settle N${n.id} --yours` : "";
      lines.push(zh
        ? `处理: swarm settle N${n.id} ${pick ?? "<回答>"}${yours}`
        : `next: swarm settle N${n.id} ${pick ?? "<answer>"}${yours}`);
    }
  }
  return lines.join("\n");
}

function grantSnapshot(hub, person, zone) {
  const row = hub.store.get("SELECT level, until, at FROM granted WHERE person=? AND zone=?", person, zone);
  return row ? `${row.level}:${row.until ?? ""}:${row.at}` : "none";
}

function requestAccess(hub, { right, zone }, caller) {
  if (!caller.person || caller.person === "guest" || caller.name !== caller.person) throw fail(403, "ask for access in person");
  const level = levels.indexOf(right);
  if (level < 1) throw fail(400, "choose see, say, work, lead or admin");
  const person = caller.person;
  const zh = caller.lang === "zh";
  const scope = access(hub, caller);
  const held = scope.all ? levels.length - 1 : Math.max(scope.global ?? 0, scope.reach.get(zone) ?? 0);
  if (held >= level) {
    throw fail(409, zh
      ? `你在 ${zone} 已经拥有 ${levels[held]} 权限。`
      : `you already hold ${levels[held]} in ${zone}`);
  }
  const prior = grantSnapshot(hub, person, zone);
  const hubZh = hub.setting("userLanguage") === "zh";
  const options = [
    { key: "allow", text: hubZh ? `授予 ${person} 在 ${zone} 的 ${right} 权限` : `Grant ${right} in ${zone} to ${person}` },
    { key: "refuse", text: hubZh ? "拒绝此申请" : "Refuse this request" }
  ];
  const admins = [
    ...(hub.owner ? ["user"] : []),
    ...hub.tables.person.all("WHERE state='open'").map(p => p.id)
      .filter(id => id !== person && may(hub, { name: id, person: id }, "admin", zone))
  ];
  const cause = "access:" + person + ":" + zone;
  const existing = hub.tables.notice.first(
    "WHERE type='access' AND cause=? AND era IS NULL AND state IN ('below','open','back')",
    cause
  );
  if (existing) {
    if (existing.data?.level === level && existing.data?.prior === prior) {
      return {
        notice: existing.id, person, zone, right, alreadyOpen: true,
        say: zh
          ? `你在 ${zone} 申请 ${right} 权限的请求（N${existing.id}）已在等待审批；答复会出现在“待你处理”。`
          : `Your request for ${right} in ${zone} (N${existing.id}) is already waiting for approval; the answer will appear in For you.`
      };
    }
    const title = hubZh ? `${person}申请${zone}的${right}权限` : `${person} asks for ${right} in ${zone}`;
    const why = hubZh ? `决定是否授予${person}在${zone}的${right}权限。` : `Decide whether ${person} may hold ${right} in ${zone}.`;
    const data = { who: person, right, level, place: zone, prior };
    const row = save(hub, existing, {
      title, why, data,
      ...(admins.length && { to: admins, person: admins[0] }),
      body: { ...existing.body, options },
      answers: [], rev: existing.rev + 1, changed: hub.now()
    });
    announce(hub, "changed", row, person);
    return {
      notice: row.id, person, zone, right,
      say: zh
        ? `已更新你在 ${zone} 的权限申请为 ${right}（N${row.id}）；答复会出现在“待你处理”。`
        : `Updated your access request for ${right} in ${zone} (N${row.id}); the answer will appear in For you.`
    };
  }
  const result = raiseNotice(hub, {
    type: "access", zone, requiredRight: "admin", source: "person/" + person, cause,
    ...(admins.length && { to: admins }),
    data: { who: person, right, level, place: zone, prior },
    options
  });
  if (result.dropped || result.id == null) {
    throw fail(409, zh ? `你在 ${zone} 已满足 ${right} 权限或申请不再有效。` : `you already hold ${right} in ${zone} or the request is no longer valid`);
  }
  return {
    notice: result.id, person, zone, right,
    say: zh
      ? `已申请 ${zone} 的 ${right} 权限（N${result.id}）；答复会出现在“待你处理”。`
      : `Requested ${right} in ${zone} (N${result.id}); the answer will appear in For you.`
  };
}

export const human = {
  name: "human", skill: "swarm-person", resumeWipes, expectWipes, confirmMemberHalt,
  join(hub) { joinHandover(hub); joinErasure(hub); joinGrants(hub); },
  handles: { notice: { find: showNotice, id: row => row.id, place: (row, caller) => row.zone ?? (row.person === caller?.person || (Array.isArray(row.to) && row.to.includes(caller?.person)) || row.lies === caller?.name ? undefined : "*") } },
  needs: ["zone", "task", "message", "context", "post", "guard"],
  sql: SQL,
  derived: { human_asking: askingTotals, halt_live: liveHalts },
  tables: {
    wipe: { writer: "here", json: ["digests"] },
    wipe_done: {},
    wipe_need: { key: "hub" },
    human_passkey: { local: true, sees: "0" },
    human_asking: { sees: seesNotice },
    human_refusal: { sees: "zone" },
    point: {
      key: "request",
      sees: "request IN (SELECT id FROM task WHERE zone IS NULL OR zone IN (SELECT zone FROM reach))",
      writer: "zone",
      home: (hub, row) => hub.tables.task.get(row.request)?.zone ?? ""
    },
    notice: {
      json: ["data","to","about","body","queued","answers","did","trail"],
      sees: seesNotice,
      writer: "here"
    },
    standing: {
      key: "id",
      sees: "person IN (SELECT name FROM me)",
      writer: "here"
    },
    halt: {
      json: ["then"], writer: "here",
      sees: `scope='*' OR scope IN (SELECT 'zone/'||zone FROM reach)
        OR scope IN (SELECT 'person/'||name FROM me)
        OR (scope LIKE 'task/%' AND EXISTS (SELECT 1 FROM task WHERE id=substr(halt.scope,6)))
        OR (scope LIKE 'agent/%' AND EXISTS (SELECT 1 FROM session WHERE name=substr(halt.scope,7)))`
    },
    halt_live: { sees: "id IN (SELECT id FROM halt)" },
    halt_meta: {
      key: "halt_id", json: ["reached","frozen_pids"], sees: "halt_id IN (SELECT id FROM halt)",
      hides: { call_key: "never", frozen_pids: "never" }
    },
    bell_state: { key: "person", sees: "person IN (SELECT name FROM me)" },
    bell_log: { key: "call_id", json: ["notice_ids"] },
    bell: {
      key: "person",
      sees: "person IN (SELECT name FROM me)",
      hides: { push: "never" },
      writer: "end"
    }
  },
  events: {
    "away.seen": { keep: "month" },
    "human.carried": { keep: "month" },
    "human.rang": { keep: "month" },
    "notice.raised": { keep: "year" },
    "notice.overload": { keep: "month" },
    "notice.passed": { keep: "year" },
    "notice.back": { keep: "year" },
    "notice.changed": { keep: "year" },
    "notice.settled": { keep: "ever" },
    "notice.corrected": { keep: "ever" },
    "notice.gone": { keep: "year" },
    "notice.called": { keep: "month" },
    "notice.echoed": { keep: "year" },
    "notice.disputed": { keep: "ever" },
    "request.taken": { keep: "ever" },
    "request.accepted": { keep: "ever" },
    "point.added": { keep: "ever" },
    "point.changed": { keep: "ever" },
    "point.marked": { keep: "ever" },
    "point.agreed": { keep: "ever" },
    "point.dropped": { keep: "ever" },
    "point.reopened": { keep: "ever" },
    "halt.on": { keep: "ever" },
    "halt.reached": { keep: "ever" },
    "halt.off": { keep: "ever" },
    "standing.made": { keep: "ever" },
    "standing.used": { keep: "ever" },
    "standing.ended": { keep: "ever" }
  },
  settings: {
    userLanguage: { value: "zh", say: "the language for questions to the user: zh or en" },
    undoFor: { value: 8, say: "seconds during which an answer or stop from a page can be undone" },
    climbAfter: { value: 5, say: "minutes a question lies with a leader before climbing" },
    asksOpen: { value: 5, say: "open questions of one zone before a person" },
    asksDaily: { value: 3, say: "questions of one agent a day that auto-climb" },
    callAfter: { value: 60, say: "minutes of work standing still for a person before calling" },
    callsMost: { value: 12, say: "non-urgent calls per person per local day" },
    permitAfter: { value: 30, say: "minutes after which an unanswered permission is refused for now" },
    freezeFor: { value: 60, say: "seconds a step may stay frozen before its turn is cut" },
    alarmTo: { value: "", say: "address that receives one content-free line when an urgent call stays unseen" },
    alarmAfter: { value: 10, say: "minutes an urgent call may stay unseen before alarming" },
    habits: { value: { quiet: ["22:30", "08:00"], language: "en" }, say: "default notification hours and language" }
  },
  types(hub) {
    registerNoticeBoard(hub);
  },
  on: { ...sources, "halt.on": { at: () => "each", run: receiveHalt }, "halt.off": { at: () => "each", run: receiveHaltLift },
    "halt.reached": { at: () => "each", run: acknowledgeHalt }, "notice.*": { at: () => "each", run: reconsider }, "notice.raised": returnedQuestion, "notice.back": returnedQuestion, "notice.settled": returnedQuestion, "human.carried": carried, "human.rang": rang, "notice.gone": withdrawn,
    "standing.made": deputyChanged, "standing.ended": deputyChanged, "setting.changed": { at: () => "each", run: replanOnSetting } },
  jobs: { "human.push": pushJob, "human.carry": carry, "human.grant": grantJob },
  due: {
    "bell.call": { table: "bell_state", at: "wake", open: "wake IS NOT NULL", run: ring },
    "bell.alarm": { table: "bell_log", at: "wake", open: "wake IS NOT NULL", run: escalate },
    "notice.wake": {
      table: "notice", at: "wake", open: "wake IS NOT NULL AND era IS NULL",
      run(hub, row) { tickNoticeWake(hub, row.id); }
    }
  },
  async start(hub) {
    expectWipes(hub);
    await resumeWipes(hub);
    await startBells(hub);
    startNotices(hub);
    resumeDeputies(hub);
    startHalts(hub);
    startPoints(hub);
  },
  stop(hub) {
    stopBells(hub);
    hub.live.forgetHalts?.();
    hub.live.haltWatch?.close();
    return hub.live.finishingWipes;
  },
  rows: {
    notice: shortNotice,
    halt: (hub, id, view) => showHalt(hub, id, view)
  },

  raise: raiseNotice, settle: expireNotices, settleNotice, registerSource: registerNoticeSource,
  points: pointsOf, seedPoints, appendPoints, importBookPoints, checkPlanCoverage, isRequestReadyForReview,
  pointAgree, pointAccept, placeOrder, raiseFinishedReview, syncRequestReview,
  halted, halt, lift, meanwhile, freeze, thaw, readEmergencyHalt, writeEmergencyHalt, importEmergencyHalt,
  tickNoticeWake, tickHaltWake, resumeFromBack, noticeBack, noticeSeen,
  getNoticeType, listStanding, isCompleteStructuredPermission, permissionDigest,
  callsTodayCount, dispatchCall, isUrgentNotice, markNotUrgent, nextCallFor, recordPersonLook, setBell,
  showAway, awayBounds, awayReplayBounds, ackAwaySeen, mergedDigested, assertHumanProof, claimNotYou, noWallsWarning,

  verbs: {
    ...inboxVerbs,
    "passkey.begin": { at: "here", right: "see", final: true, issues: true, preview: false,
      args: "<id:notice> <operation:json>", say: "Ask for a one-use passkey confirmation on the signed-in page",
      eg: ['swarm passkey begin N12 \'{"id":"N12","answer":"yes","rev":1}\''], run: beginTouch },
    erase: { ...eraseCommand, at: "here" },
    "member.hand": { at: "here", right: "admin", final: true, waits: true, place: args => args.zone, say: "Inspect open work or hand it to another person",
      args: "<person:person> --to:person --zone:zone", eg: ["swarm member hand alice --zone core"], run: hand },
    "member.request": { right: "see", at: "zone", say: "Ask an administrator for access to a visible zone",
      args: "<right> --zone!:zone", eg: ["swarm member request work --zone docs"], run: requestAccess },
    ...pointVerbs,
    "standing.drop": { at: "here",
      right: "own", place: personal,
      say: "lifts a standing answer rule so future notices ask again",
      args: "<id:int>",
      eg: ["swarm standing drop 3"],
      run(hub, { id }, caller) {
        const r = dropStanding(hub, { id }, caller);
        return { id: r.id, say: `standing #${r.id} lifted` };
      }
    },
    "away.on": { at: "here",
      right: "own", place: personal, final: true,
      say: "delegates eligible notices to a deputy while away",
      args: "--ends!:time --to!:person --may:(decide,review,allow),",
      eg: ["swarm away on --ends 2027-01-06T09:00 --to @bob --may decide,review"],
      run(hub, { ends, to, may }, caller) {
        const r = awayOn(hub, { ends, to, may }, caller);
        return { id: r.id, deputy: r.deputy, ends: r.until, say: `away delegation #${r.id} active to ${r.deputy}` };
      }
    },
    "away.off": { at: "here",
      right: "own", place: personal, final: true,
      say: "ends an active away delegation early",
      args: "",
      eg: ["swarm away off"],
      run(hub, _args, caller) {
        const r = awayOff(hub, caller, { onReturn: returnDelegatedNotices });
        return { returned: r.returned, say: `away ended (${r.returned} notices returned)` };
      }
    },
    "away.seen": { at: "here",
      right: "own", place: personal, final: true,
      say: "acknowledges the away summary up to its returned watermark",
      args: "<to:text>",
      eg: ["swarm away seen summary-17"],
      run(hub, { to }, caller) {
        const r = ackAwaySeen(hub, to, caller);
        return { watermark: r.watermark, digested: r.digested, say: `away summary acknowledged (${r.watermark})` };
      }
    },
    "bell.set": { at: "here",
      right: "own", place: personal,
      say: "configures notification level, quiet hours, language, preview and push endpoint",
      args: "--calls:(all,urgent,none) --quiet:text --language:(en,zh) --words:(yes,no) --after:int --end:end --push:json --timezone:text",
      about: { timezone: "IANA time zone for quiet hours and daily limits", quiet: 'Quiet hours range (for example "22:30-08:00" or "none")', words: "Include message text in push notifications (yes or no)", after: "Minutes to wait before calling", end: "Device end ID to configure", push: "Web Push subscription JSON" },
      eg: ['swarm bell set --calls urgent --quiet 22:30-08:00 --words no'],
      run(hub, args, caller) {
        const r = setBell(hub, args, caller);
        return { person: r.person, devices: r.devices, say: `bell updated for ${r.person} (${r.devices.length} device(s))` };
      }
    },
    order: {
      right: "work", at: workHome, later: true,
      final: true,
      place(args, _caller, window) {
        if (args.zone || args.task || args.request) return undefined;
        const a = window.access;
        if (!a || a.all || a.global >= 3) return undefined;
        return [...a.reach.entries()].find(([, l]) => l >= 3)?.[0];
      },
      say: "creates a request with numbered requirement points, or adds points to one",
      args: "<text:text...> --zone:zone --task:task --file:file* --request:task --look? --budget:text --due:time --key:text",
      about: { key: "Idempotency key for safe retries", look: "Hold the plan for your approval before work starts", request: "Existing request task to add points to" },
      eg: ['swarm order "1. Export PDF\n2. Export CSV" --zone core'],
      validate: prepareOrder,
      run(hub, args, caller, place) {
        const result = place();
        if (result.dry) {
          return {
            preview: true,
            title: result.title,
            points: result.points.map(p => ({ n: p.n, words: p.words })),
            headings: result.headings,
            say: `${result.points.length} point(s): ${result.title}`
          };
        }
        if (result.confirm) return result;
        const where = { coord: "coordinator", plan: "planner", queued: "next lead" };
        const say = `T${result.n} goes to the ${where[result.to] ?? "lead"}`;
        return {
          id: result.id,
          n: result.n,
          to: result.to,
          ...(result.points ? { points: result.points.map(p => ({ n: p.n, words: p.words })) } : {}),
          say
        };
      }
    },
    halt: {
      right: "work", at: haltHome, later: true,
      say: "halts or lifts a halt on a zone, person, task, agent or the whole swarm",
      args: "[what:zone|person|task|agent] --why:text --now? --ends:time --off? --id:int",
      filterHandle(_window, name, id) { if (name === "what" && id === "*") return { id, place: "*" }; },
      about: { id: "Halt record identifier to lift" },
      eg: ['swarm halt core --why "Check budget"', "swarm halt core --off", "swarm halt"],
      run(hub, { what, why, now, ends, off, id, dry }, caller) {
        if (off) {
          const r = lift(hub, id ?? what ?? "*", caller, { why });
          return { lifted: r.lifted, thawed: r.thawed, say: `lifted ${r.lifted.length} halt(s)` };
        }
        const r = halt(hub, what ?? "*", { why, now, ends, key: caller.key, dry: Boolean(dry || caller?.dry) }, caller);
        if (r.dry) return { preview: true, scope: r.scope, facts: r.facts, summary: r.summary, say: r.summary };
        const zh = hub.setting("userLanguage") === "zh";
        const missing = (r.unreached ?? []).map(({ machine, agents }) => {
          const why = hub.live.memberLines?.has(machine)
            ? (zh ? "（成员设备）" : " (member device)") : (zh ? "（离线）" : " (offline)");
          return zh
            ? `未送达：${machine}${why}${agents.length ? "，" + agents.join("、") + " 可能仍在工作" : ""}`
            : `not reached: ${machine}${why}${agents.length ? ", where " + agents.join(", ") + " may still work" : ""}`;
        });
        const say = [`halt #${r.id} on ${r.scope}${r.now ? " (now)" : ""}`, ...missing].join(zh ? "；" : "; ");
        return { id: r.id, scope: r.scope, reached: r.reached ?? {}, unreached: r.unreached, say };
      }
    }
  },
  reads: {
    wipes: wipeStatus,
    ...pointReads,
    notices: {
      command: "notice.list",
      right: "see",
      args: "FILTERS --state --form, --mine?",
      say: "what waits, the most pressing first, then what is settled",
      eg: ["swarm notice list", "swarm notice list --state open --mine"],
      remarks(answer, lang) {
        const o = answer?.overload;
        if (!o) return [];
        return [lang === "zh"
          ? `${o.person} 现有 ${o.open} 件未了结事项（上限 ${o.limit}）；重复最多的原因：${o.cause}（${o.count} 件），说明归并可能没有生效。`
          : `${o.open} open notices for ${o.person} (limit ${o.limit}); most repeated cause: ${o.cause} (${o.count}). Check why grouping is not merging them.`];
      },
      run(hub, args, view) {
        return listNotices(hub, args, view);
      }
    },
    notice: {
      command: "notice.show",
      right: "see",
      args: "<id:notice>",
      say: "one notice with its steps, talk, answers and trail",
      eg: ["swarm notice show N12"],
      words: noticeWords,
      marks(hub, emitted, caller) {
        if (!caller || caller.as || caller.agent || caller.session || caller.origin === "program" || caller.origin === "hub") return;
        if (!["terminal", "device"].includes(caller.proof)) return;
        if (caller.person && caller.person !== caller.name) return;
        const ids = emitted.flat().map(n => n?.id).filter(id => id != null);
        if (ids.length) noticeSeen(hub, ids, caller);
      },
      run(hub, { id }, view) {
        return noticeContent(hub, id, view);
      }
    },
    standing: {
      command: "standing.list",
      row(r, lang) {
        const zh = lang === "zh", title = r.match?.fields?.title;
        const scope = r.place ? (zh ? " 在 " : " in ") + r.place : "";
        const until = r.until && new Date(r.until).toISOString().slice(5, 16).replace("T", " ") + " UTC";
        const subject = r.deputy ? (zh ? "委托" : "delegate") : r.type;
        const detail = r.deputy ? r.may.join(", ") : [
          zh ? (r.match.mode === "exact" ? "完全相同" : "相似") : r.match.mode,
          zh ? `已用 ${r.used}${r.most ? " / " + r.most : ""} 次` : `used ${r.used}${r.most ? " of " + r.most : ""}`
        ].join(zh ? "，" : ", ");
        return [`#${r.id} ${r.person}:`, subject + scope + (title ? " " + JSON.stringify(title) : ""),
          "→", r.deputy ?? r.answer, detail, until ? (zh ? "截至 " : "until ") + until : ""];
      },
      right: "own", place: personal,
      args: "",
      say: "his standing answers with their use",
      eg: ["swarm standing list"],
      run(hub, _args, view) {
        const person = view?.person ?? view?.name ?? (view?.owner ? "user" : null);
        return person ? listStanding(hub, person) : [];
      }
    },
    halts: {
      command: "halt.list",
      row(r, lang) {
        const zh = lang === "zh";
        const notes = [];
        if (r.now) notes.push(zh ? "立即" : "now");
        if (r.until) notes.push((zh ? "截至 " : "until ") + new Date(r.until).toISOString().slice(5, 16).replace("T", " ") + " UTC");
        if (r.lifted?.length) notes.push((zh ? "已部分解除：" : "lifted: ") + r.lifted.join(", "));
        if (r.unconfirmed?.length) {
          const list = r.unconfirmed.map(u => u.agents ? `${u.machine} (${u.agents})` : u.machine).join(", ");
          notes.push((zh ? "未确认：" : "unconfirmed: ") + list);
        }
        return ["#" + r.id, r.scope, r.why || "—", r.by, r.at, ...(notes.length ? [notes.join("; ")] : [])];
      },
      right: "see",
      args: "",
      say: "what stands still, since when, by whom, and which machines have confirmed",
      eg: ["swarm halt list"],
      run(hub, _args, view) {
        return listHalts(hub, view);
      }
    },
    bell: {
      command: "bell.show",
      right: "own", place: personal,
      args: "",
      say: "his devices and hours",
      eg: ["swarm bell show"],
      words(r, lang) {
        const zh = lang === "zh", h = r.habits ?? {};
        const quiet = Array.isArray(h.quiet) ? h.quiet.join("-") : h.quiet;
        const lines = [
          zh ? `通知设置（${r.person ?? "当前用户"}，设备 ${r.end ?? "本机"}）` : `Notifications for ${r.person ?? "you"} (device ${r.end ?? "here"})`,
          zh
            ? `免打扰：${quiet || "未开启"} · 等待呼叫：${h.after ?? "默认"} 分钟${h.timezone ? " · 时区：" + h.timezone : ""}`
            : `Quiet hours: ${quiet || "off"} · Wait before calling: ${h.after ?? "default"} min${h.timezone ? " · Timezone: " + h.timezone : ""}`
        ];
        if (!r.devices?.length) {
          lines.push(zh ? "尚未配置接收设备。" : "No devices configured yet.");
        } else {
          for (const d of r.devices) {
            const parts = [
              d.end,
              zh ? ({ all: "全部", urgent: "仅紧急", none: "静默" }[d.calls] ?? d.calls) : d.calls,
              d.words ? (zh ? "含详情" : "with text") : (zh ? "仅标题" : "without text"),
              d.hasPush ? (zh ? "已开启推送" : "push on") : (zh ? "无推送" : "no push")
            ];
            lines.push("  " + parts.join(" · "));
          }
        }
        return lines.join("\n");
      },
      run(hub, _args, view) {
        const person = view?.person ?? view?.name ?? (view?.owner ? "user" : null);
        return person ? showBell(hub, person, view) : { devices: [], habits: {} };
      }
    },
    away: {
      command: "away.show",
      right: "own", place: personal,
      args: "--since:time",
      say: "visible changes since the last acknowledged summary with an opaque watermark",
      eg: ["swarm away show"],
      words(r, lang) {
        const zh = lang === "zh", more = r.more ?? {};
        const extra = k => more[k] ? (zh ? `（另有 ${more[k]} 项）` : ` (+${more[k]} more)`) : "";
        const lines = [zh ? `离开期间摘要：${clock(r.from)} 至 ${clock(r.to)}` : `Away summary: ${clock(r.from)} to ${clock(r.to)}`];
        if (r.waiting?.length) lines.push((zh ? "等待决定：" : "Waiting for you: ") + r.waiting.map(id => "N" + id).join(", ") + extra("waiting"));
        if (r.without?.length) {
          lines.push((zh ? "已代为处理：" : "Settled while away:") + extra("without"));
          for (const n of r.without) lines.push(`  N${n.id} [${n.how}] ${n.title}${n.choice ? " → " + n.choice : ""}`);
        }
        if (r.done?.length) {
          lines.push((zh ? "已完成进展：" : "Completed work:") + extra("done"));
          for (const d of r.done) lines.push(`  ${d.request}: ${d.points}/${d.of}${zh ? " 项要点完成" : " points done"}`);
        }
        if (r.wrong?.length) {
          lines.push((zh ? "未解决故障：" : "Open troubles:") + extra("wrong"));
          for (const w of r.wrong) lines.push(`  ${w.ref} [${w.state}] ${w.title}`);
        }
        if (r.spent && (r.spent.cost > 0 || r.spent.unpriced > 0)) {
          const cost = r.spent.cost > 0 ? money(r.spent.cost) : "";
          const unp = r.spent.unpriced > 0 ? (zh ? `${r.spent.unpriced} 次未计价` : `${r.spent.unpriced} unpriced`) : "";
          lines.push((zh ? "费用：" : "Spent: ") + [cost, unp].filter(Boolean).join(zh ? "，" : ", "));
        }
        if (lines.length === 1) lines.push(zh ? "这段时间内没有新的变更。" : "Nothing changed while you were away.");
        return lines.join("\n");
      },
      run(hub, args, view) {
        return showAway(hub, args, view);
      }
    },
    asking: {
      command: "notice.figures", remarks: signalWords,
      row: (r, lang) => [r.key, lang === "zh"
        ? `提出 ${r.raised}，已答 ${r.answered}，合并 ${r.joined}，拒绝 ${r.refused}，不归我决定 ${r.notmine}，退回 ${r.askedBack}，两秒内答复 ${r.underTwoSec}，等待 ${r.waitingHours} 小时`
        : `${r.raised} raised, ${r.answered} answered, ${r.joined} joined, ${r.refused} refused, ${r.notmine} not mine, ${r.askedBack} sent back, ${r.underTwoSec} under 2 s, ${r.waitingHours} hours waiting`],
      right: "see",
      args: "FILTERS --by:(type,zone,asker,day)",
      say: "asking quality figures and S134 signals",
      eg: ["swarm notice figures --by zone"],
      run(hub, args, view) {
        return askingFigures(hub, args, view);
      }
    }
  }
};
