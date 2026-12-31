import { clock, short } from "../../core/text.mjs";
import { boundary, chiefOf } from "../../core/address.mjs";
import { mask } from "../../core/scrub.mjs";
import { offers as harnessOffers } from "../../harness/index.mjs";
import { isPlay } from "../session/runtime.mjs";
import { tell } from "../message.mjs";
import { addTask, move } from "../task.mjs";
import { codeInfo, isHumanOnly, titleOf } from "./codes.mjs";
import { admitTraceAttempt, decide, RECURRENCE_REPAIR_AT, utcDay } from "./retry.mjs";
import { planRelease, active, nameOf, upstream } from "./behind.mjs";
import { BURST_WINDOW_MS, freshGate, gateClaimProbe, gateDue, gateFail, gateWake } from "./gate.mjs";
import { ExpectRegistry } from "./expect.mjs";
import { EffortTracker, diagnostic } from "./effort.mjs";
import { roomForRepair, shouldEscalateRepair } from "./repair.mjs";
import { titleZh } from "./views.mjs";

const isZh = hub => Boolean(hub.settings?.has("userLanguage") && hub.setting("userLanguage") === "zh");

export function hasAnySignedInAgent(hub) {
  if (isPlay(hub)) return true;
  const hasMachines = hub.tables.resource?.count("kind='machine'") > 0;
  const hasHarnessRows = hub.tables.harness?.count() > 0;
  if (!hasMachines && !hasHarnessRows && !hub.setting("dispatch")) return true;
  if (hub.tables.harness?.count("state='good' AND use=1") > 0) return true;
  for (const list of hub.live.remoteHarnesses?.values() ?? []) if (list?.length) return true;
  return false;
}

export function noSignedInAgent(hub, person = "user", zone = null) {
  if (isPlay(hub)) return false;
  const hasMachines = hub.tables.resource?.count("kind='machine'") > 0;
  const hasHarnessRows = hub.tables.harness?.count() > 0;
  if (!hasMachines && !hasHarnessRows && !hub.setting("dispatch")) return false;
  const supplies = hub.modules.resource?.usable?.(hub, { person, zone }) ?? [];
  const machineIds = new Set(supplies.filter(x => x.resource.kind === "machine").map(x => x.resource.node));
  const opts = { person, zone, ...(machineIds.size ? { machines: machineIds } : {}) };
  return harnessOffers(hub, opts).length === 0;
}

const STORM_TROUBLES_PER_10M = 50;

const FALLBACK_COORDINATOR_MS = 60_000;

export function expectsOf(hub) {
  return (hub.live.expectRegistry ??= new ExpectRegistry(hub.store));
}

export function effortOf(hub) {
  return (hub.live.effortTracker ??= new EffortTracker());
}

export function notifyChief(hub, { zone, task }, text, urgent = true) {
  const chief = chiefOf(hub, zone);
  if (boundary(hub, zone) !== boundary(hub, chief?.zone)) return;
  tell(hub, chief?.name ?? "lead", text, { zone, task, urgent });
}

/** What went wrong and what follows from it. What a person reports and the name of a fault don't always end like a sentence. */
function tellChief(hub, row, next, about = row) {
  notifyChief(hub, about, row.what.replace(/(?<![.!?。！？])$/, ".") + " " + next);
}

const withheld = task => task?.held || task?.private || task?.spec?.private;

export function watchEffort(hub, session, facts) {
  const s = hub.tables.session.get(session.name);
  if (hub.closing || !s || s.ended || s.held || s.shift !== session.shift) return;
  const tracker = effortOf(hub), now = hub.now();
  const task = s.task && hub.tables.task.get(s.task);
  if (withheld(task)) return;
  const previous = tracker.has(s.name) && tracker.state(s.name);
  if (previous && previous.task !== s.task) tracker.clear(s.name);
  const state = tracker.state(s.name, now);
  if (previous && previous !== state) state.lastJudgeAt = previous.lastJudgeAt;
  state.task = s.task;
  const taskId = task && "T" + task.number;
  const ctx = { now, taskFiles: task?.spec?.areas, checkFiles: task?.spec?.checkFiles,
    ownNotes: [s.dir, "agents/" + s.name].filter(Boolean),
    usual: () => hub.modules.dispatch.usual(hub, { type: task?.kind, class: task?.class, model: s.model }) };
  for (const fact of facts) {
    const signal = tracker.accept(s.name, fact, ctx);
    const code = signal?.signal;
    if (!code || state.warned.has(code) && !signal.escalate) continue;
    state.warned.add(code);
    const zh = hub.setting("userLanguage") === "zh";
    const text = {
      circle: zh ? "相同的操作反复得到相同的结果。" : "Repeated calls returned the same result.",
      adrift: zh ? "最近的修改大多在任务范围之外。" : "Most recent edits were outside the task files.",
      fruitless: zh ? "这项工作已超过通常的用时和费用，尚未看到进展。" : "Time and cost exceed the usual range without recorded progress."
    }[code];
    if (state.escalated) continue;
    hub.emit("session.stuck", { ref: "session/" + s.name, by: "hub", zone: s.zone, text, level: 1,
      data: { who: s.name, code, task: s.task, review: !signal.confirmed } });
    const progress = state.lastAdvanceAt;
    const current = () => {
      if (hub.closing || !state.warned.has(code) || state.lastAdvanceAt !== progress || !tracker.has(s.name) || tracker.state(s.name) !== state) return false;
      const live = hub.tables.session.get(s.name);
      const work = s.task && hub.tables.task.get(s.task);
      return live && !live.ended && !live.held && live.shift === s.shift && live.task === s.task && live.person === s.person &&
        (!task || work && !withheld(work) && work.epoch === task.epoch && work.state === task.state && work.owner === task.owner);
    };
    hub.after(async () => {
      if (!current()) return;
      if (!signal.confirmed && state.lastJudgeAt == null) {
        state.lastJudgeAt = hub.store.value("SELECT max(at) FROM usage_seen WHERE session=? AND item GLOB 'effort:*'", s.name);
      }
      const ask = signal.confirmed ? undefined : diagnostic(hub, s, task);
      const decision = await tracker.evaluate(s.name, signal, {
        now, taskId, sheet: task?.why || task?.title || "", hasModel: Boolean(ask), ask, current
      });
      if (!current()) return;
      if (decision.action === "nudge") {
        const next = code === "circle" ? "请说明卡在哪里，或换个办法。" : code === "adrift"
          ? "请用一句话说明原因，或回到任务范围内。" : "请用一句话说明还缺什么。";
        await hub.hand(s, zh ? text + next : decision.message);
      }
      if (decision.action === "coordinator") notifyChief(hub, s, s.name + ": " + text + " " + decision.commands.join("; "));
    });
  }
}

export function advanceEffort(hub, e) {
  const tracker = hub.live.effortTracker;
  if (!tracker) return;
  if (e.kind === "session.closed" || e.kind === "session.gone") return tracker.clear(nameOf(e.ref, "session"));
  const kind = e.kind === "repo.landed" ? "repo.commit" : e.kind === "message.sent" && e.data?.kind === "answer" ?
    "message.answered" : /^task\.(doing|verify|waiting|held|done|dropped|ready)$/.test(e.kind) ? "task.state" : e.kind;
  const who = e.by === "hub" && e.ref?.startsWith("task/") ? hub.tables.task.get(e.ref.slice(5))?.owner : e.by;
  if (tracker.has(who)) tracker.recordAdvance(who, kind, hub.now());
}

export function step(hub, row, change, say, { by = "hub", source, detail, ...values } = {}) {
  const last = hub.now();
  Object.assign(row, change, { last });
  hub.tables.trouble.set(row.id, { ...change, last, held: null });
  hub.emit("trouble." + row.state, {
    ref: "trouble/" + row.id,
    machine: row.machine,
    zone: row.zone,
    class: row.class,
    by,
    detail,
    trace: row.trace ?? undefined,
    data: { say, title: row.title, source, trouble: row.id, task: row.task ?? row.helper ?? undefined, ...values }
  });
}

export function releaseBehind(hub, rootId) {
  const zh = isZh(hub);
  const open = hub.tables.trouble.all(`WHERE ${active} AND behind=?`, rootId);
  const released = planRelease(rootId, open, hub.now());
  for (const item of released) {
    const child = hub.tables.trouble.get(item.id);
    if (!child) continue;
    const next = zh ? "上游故障已恢复，正在复查此项。" : "Upstream recovered; checking this item.";
    step(hub, child, { state: "retrying", behind: null, due: item.reassessAt, next },
      "Upstream trouble recovered; reassessing “{title}”.");
    arm(hub, child);
  }
}

export function solved(hub, row, e, { how = "itself", remedy } = {}) {
  if (!row || row.solved != null) return;
  const zh = isZh(hub);
  hub.at(timer(row));
  const now = hub.now();
  hub.count("fault.healed." + how);
  // Mark solved before dropping helper tasks so task.dropped never re-raises a cancelled-repair notice.
  step(hub, row, {
    state: "solved", solved: now, due: null, notice: null, how,
    remedy: remedy ?? row.remedy ?? (zh ? "已恢复。" : "Recovered."),
    next: zh ? "可以继续工作了。" : "Work can continue."
  }, "The hub confirmed recovery from “{title}”; work can continue.", { source: e?.seq });
  hub.modules.human?.settle?.(hub, "trouble/" + row.id, "solved");
  hub.modules.human?.settle?.(hub, "trouble:" + row.id, "solved");
  const helpers = hub.tables.task.all(
    "WHERE era IS NULL AND state NOT IN ('done','dropped') AND json_extract(spec, '$.trouble') = ?",
    row.id
  );
  for (const helper of helpers) {
    move(hub, helper.id, "dropped", "hub", { text: zh ? "问题已自行恢复，无需继续修复。" : "The work has recovered without help." });
    hub.modules.dispatch?.clearExplain?.(hub, helper.id, "trouble solved");
  }
  releaseBehind(hub, row.id);
}

function inRepairStorm(hub) {
  return hub.store.value("SELECT 1 FROM trouble WHERE era IS NULL AND first>=? LIMIT 1 OFFSET ?",
    hub.now() - 10 * 60_000, STORM_TROUBLES_PER_10M);
}

export function help(hub, row, work, sourceEvent = null) {
  const zh = isZh(hub);
  hub.at(timer(row));
  if (row.code === "clock.jump" && row.class === "machine") return;
  const orig = (row.log && hub.events.get(row.log)) || (sourceEvent?.seq === row.log ? sourceEvent : null);
  if (row.session && hub.tables.session.get(row.session)?.role === "lead" &&
      orig && ["session.lost", "session.failed", "session.unreachable"].includes(orig.kind)) {
    return ask(hub, row, "lead");
  }
  const info = codeInfo(row.class, row.code);
  if (info?.humanOnly || info?.then === "person") return ask(hub, row, "person");
  if (info?.then === "none") return;
  if (row.behind != null && inRepairStorm(hub)) {
    const next = zh ? "短时间内故障过多，正在等待根因恢复。" : "Too many troubles opened; waiting for root resolution.";
    return step(hub, row, { state: "helped", due: null, next },
      "Repair deferred during fault storm for “{title}”.");
  }
  const chief = chiefOf(hub, row.zone);
  const author = work?.owner && hub.tables.session.get(work.owner);
  if (author && !author.ended && !author.after && row.helper !== work.id && ["landing", "verify"].includes(work.state) &&
      ["test", "repository"].includes(row.class) && (work.tries ?? 0) + 1 < hub.setting("tries")) {
    const next = zh ? author.name + " 会修改后重新提交。" : author.name + " will correct the work and hand it in again.";
    step(hub, row, { state: "helped", helper: work.id, session: author.name, due: null, next },
      "The hub returned “{title}” to {who} for correction.", { who: author.name });
    return;
  }
  const assigned = row.helper && hub.tables.task.get(row.helper);
  if (assigned?.spec?.trouble === row.id && !["done", "dropped"].includes(assigned.state)) {
    const next = zh ? "负责修复的 Agent 会查看复发情况。" : "The repair agent will review the recurrence.";
    step(hub, row, { state: "helped", due: null, next },
      "The assigned repair agent will review the recurrence of “{title}”.");
    return;
  }
  const fixes = Math.max(row.fixes, hub.tables.task.count("json_extract(spec, '$.trouble') = ?", row.id));
  if (shouldEscalateRepair({ fixes }, { maxRepairs: hub.setting("automaticRepairs") }).escalate) {
    const next = zh ? "多次修复未成功，主管会先复查再安排。" : "The lead will review the failed repairs before assigning more work.";
    step(hub, row, { state: "helped", helper: null, due: null, next },
      "The automatic repairs for “{title}” did not hold; the lead must review the evidence.");
    tellChief(hub, row, "The automatic repairs did not hold. Review what failed before assigning another repair.");
    return;
  }
  const targetZone = row.zone ?? (hub.tables.zone.get("swarm") ? "swarm" : null);
  if ((hub.live.helm || targetZone?.includes(".")) && (!targetZone || !hub.tables.zone.get(targetZone))) {
    const next = zh ? "请看板所有者复核此故障。" : "The owner will review the fault on this board.";
    step(hub, row, { state: "helped", helper: null, due: null, next },
      "The hub asked the owner to review “{title}”.");
    return;
  }
  if (noSignedInAgent(hub, work?.person ?? row.person ?? "user", targetZone)) {
    return ask(hub, row, "noAgent");
  }
  if (!roomForRepair(hub, targetZone)) {
    const next = zh ? "当前修复位已满，待其他修复完成后开始。" : "A repair will start when another repair finishes.";
    step(hub, row, { state: "open", helper: null, due: null, next }, "A repair will start when another repair finishes.");
    return;
  }
  const stepName = orig?.kind === "hub.fault" && typeof orig.data?.step === "string" ? mask(orig.data.step) : null;
  const zhTitle = titleZh(row, work?.zh ?? work?.spec?.zh ?? work?.title ?? stepName ?? row.session);
  const doneLine = zh ? "说明故障原因和修复方法，并复现检查以证明已恢复。" : "Report the cause and remedy, then reproduce the check that proves recovery.";
  const helper = addTask(hub, {
    person: work?.person ?? "user",
    zh: zhTitle,
    zone: targetZone, kind: "fix", priority: 0,
    title: zh ? "修复：" + zhTitle : "Resolve: " + row.title,
    why: row.what,
    spec: { trouble: row.id, done: [doneLine] }
  }, "hub");
  const next = zh ? "将指派 Agent 排查并验证修复结果。" : "A repair agent will investigate and verify the remedy.";
  step(hub, row, { state: "helped", helper: helper.id, due: null, next }, "The hub assigned an urgent repair for “{title}”.");
  if (chief) tellChief(hub, row, "A repair agent will investigate and verify the remedy.", { zone: targetZone, task: helper.id });
}

export const delays = {
  landing: [5, 15],
  verify: [5, 15],
  "session.waiting": [60, 120, 180, 240],
  "session.blocked": [0],
  "session.still": [30, 90],
  "session.lost": [0, 10],
  "session.unreachable": [30, 60, 90],
  "session.failed": [10, 30]
};

const requests = {
  dropped: ["Review the cancelled repair", "The repair task was dropped, but recovery has not been verified.",
    "请检查已取消的修复", "修复任务已撤下，但尚未验证故障是否恢复。"],
  lead: ["Please appoint a new lead", "The lead could not reconnect. Open a new assistant in the terminal and ask it to take over coordination.",
    "请让新的助手接任负责人", "负责人无法重新上线。各组仍在工作，请在终端中打开新的助手，让它接手总调度。"],
  login: ["Sign in to the model service again", "Work cannot continue until the service recognises you.", "请重新登录模型服务", "服务需要确认你的身份，工作才能继续。"],
  payment: ["Check the payment for the model service", "The service has suspended work until payment is settled.",
    "请检查模型服务的付款状态", "服务因付款问题暂停，处理后才能继续。"],
  permission: ["Review the request for permission", "The agent must wait for your permission before continuing.",
    "请查看授权请求", "Agent 需要你的许可才能继续。"]
};

export function humanAction(e) {
  if (e.kind === "session.blocked") return "permission";
  if (e.code === "signed.out" || e.data?.code === "signed.out") return "login";
  if (e.code === "credit.empty" || e.data?.code === "credit.empty") return "payment";
  if (e.kind !== "session.waiting") return;
  const message = e.detail ?? e.text;
  if (/sign[ -]?in (?:again|required)|login required|authentication required|invalid api key|please (?:log|sign) in|登录失效/i.test(message)) return "login";
  if (/payment required|billing (?:disabled|suspended)|past due|欠费/i.test(message)) return "payment";
  if (/requires your permission|approval required|需要授权/i.test(message)) return "permission";
}

const EN_CLASS_TITLES = Object.freeze({
  machine: "The machine is out of resources",
  refusal: "The model declined the work",
  allowance: "The account has little or no time left",
  network: "The connection failed",
  hang: "The agent stopped making progress",
  crash: "The work stopped unexpectedly",
  provider: "The provider did not complete the request",
  test: "A check failed",
  repository: "The changes could not land",
  data: "Stored data needs attention",
  access: "An access boundary tripped",
  hub: "The hub could not finish an operation"
});

const SPAN_ZH = { ms: "毫秒", s: "秒", min: "分钟", h: "小时", days: "天" };
const spanZh = s => String(s ?? "").replace(/^([\d.]+) (ms|s|min|h|days)$/, (_, n, u) => `${n} ${SPAN_ZH[u]}`);
const countsZh = s => String(s ?? "").replace(/\b([\d,]+) (passed|failed|skipped)\b/g,
  (_, n, st) => `${n} ${{ passed: "项通过", failed: "项未通过", skipped: "项跳过" }[st]}`);
const speakerZh = who => (who === "The hub" ? "调度服务" : who);

function whatZh(raw, orig, work) {
  const cleaned = String(raw ?? "").trim().replace(/[.。]+$/, "");
  if (!cleaned) return "";
  const d = orig?.data;
  const title = work?.zh ?? work?.spec?.zh ?? d?.title;
  const who = speakerZh(d?.who);
  if (d?.say === "{who} found a failing check for “{title}” after {time}; the hub will investigate.") {
    return `${who} 在 ${spanZh(d.time)}后发现“${title}”未通过检查，正在排查`;
  }
  if (d?.say === "{who} found a failing check for “{title}” after {time}.") {
    return `${who} 在 ${spanZh(d.time)}后发现“${title}”检查未通过`;
  }
  if (d?.say === "{who} checked “{title}”: {what}; the hub will investigate.") {
    return `${who}检查了“${title}”：${countsZh(d.what)}；正在排查`;
  }
  if (d?.say === "{who} checked “{title}”: {what}; the hub will retry.") {
    return `${who}检查了“${title}”：${countsZh(d.what)}；稍后自动重试`;
  }
  if (d?.say === "{who} checked “{title}”: {what}.") {
    return `${who}检查了“${title}”：${countsZh(d.what)}`;
  }
  if (d?.say === "{who} lost the result for “{title}”; the hub will check the interruption.") {
    return `${who}丢失了“${title}”的检查结果，正在排查中断原因`;
  }
  if (d?.say === "The result of “{title}” is unknown.") {
    return `“${title}”的检查结果尚不明确`;
  }
  let m = /^(.+?) found a failing check for “(.+?)” after ([\d.]+ (?:ms|s|min|h|days)); the hub will investigate$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])} 在 ${spanZh(m[3])}后发现“${work?.zh ?? work?.spec?.zh ?? m[2]}”未通过检查，正在排查`;
  m = /^(.+?) found a failing check for “(.+?)” after ([\d.]+ (?:ms|s|min|h|days))$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])} 在 ${spanZh(m[3])}后发现“${work?.zh ?? work?.spec?.zh ?? m[2]}”检查未通过`;
  m = /^(.+?) checked “(.+?)”: (.+?); the hub will investigate$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])}检查了“${work?.zh ?? work?.spec?.zh ?? m[2]}”：${countsZh(m[3])}；正在排查`;
  m = /^(.+?) checked “(.+?)”: (.+?); the hub will retry$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])}检查了“${work?.zh ?? work?.spec?.zh ?? m[2]}”：${countsZh(m[3])}；稍后自动重试`;
  m = /^(.+?) checked “(.+?)”: (.+?)$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])}检查了“${work?.zh ?? work?.spec?.zh ?? m[2]}”：${countsZh(m[3])}`;
  m = /^(.+?) lost the result for “(.+?)”; the hub will check the interruption$/.exec(cleaned);
  if (m) return `${speakerZh(m[1])}丢失了“${work?.zh ?? work?.spec?.zh ?? m[2]}”的检查结果，正在排查中断原因`;
  return cleaned;
}

function personNotice(hub, row, action, zh) {
  const work = row.task && hub.tables.task.get(row.task);
  const orig = row.log && hub.events.get(row.log);
  const stepName = orig?.kind === "hub.fault" && typeof orig.data?.step === "string" ? mask(orig.data.step) : null;
  const enSubject = work?.title ?? stepName ?? row.session;
  const zhSubject = work?.zh ?? work?.spec?.zh ?? work?.title ?? stepName ?? row.session;
  const knownCode = row.code && row.code !== "unknown" && codeInfo(row.class, row.code);
  const enProblem = knownCode ? titleOf(row.class, row.code, "en") : (EN_CLASS_TITLES[row.class] ?? titleOf(row.class, null, "en"));
  const enFallback = enSubject ? short(enProblem + ": " + enSubject, 150) : enProblem;
  const zhFallback = titleZh(row, zhSubject);
  const titleEn = row.code === "manual" ? row.title
    : (!/\p{Script=Han}/u.test(row.title ?? "") && row.title ? row.title : enFallback);
  const titleZhText = row.code === "manual" ? row.title
    : (!/\p{Script=Han}/u.test(row.title ?? "") ? zhFallback : (row.title || zhFallback));
  const label = zh ? titleZhText : titleEn;
  const rawFull = row.what && row.what !== row.title && row.what !== titleEn && row.what !== titleZhText ? row.what.trim() : "";
  const rawEn = rawFull.replace(/[.。]+$/, "");
  const rawZh = rawFull ? whatZh(rawFull, orig, work) : "";
  const repair = { action, code: row.code ?? null, titleEn, titleZh: titleZhText, ...(rawFull ? { what: rawFull } : {}) };
  if (action === "noAgent") {
    const whyZh = rawZh ? `${titleZhText}（${rawZh}），当前未登录任何 Agent 程序，无法自动修复，请自行排查或运行 swarm connect 接入。` : `${titleZhText}，当前未登录任何 Agent 程序，无法自动修复，请自行排查或运行 swarm connect 接入。`;
    const whyEn = rawEn ? `${titleEn} (${rawEn}); no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.` : `${titleEn}; no agent program is signed in to repair it automatically, so check it yourself or run swarm connect.`;
    const stepZh = "处理完成后点击完成，或运行 swarm connect 接入 Agent 后重试。", stepEn = "Confirm Done once resolved, or run swarm connect to sign in an agent program.";
    const nextStep = zh ? "未登录 Agent 程序，等待人工处理。" : "No agent program is signed in; waiting for a person.";
    return { title: label, why: zh ? whyZh : whyEn, step: zh ? stepZh : stepEn, stepEn, stepZh, nextStep, repair };
  }
  if (row.code === "front.cert") {
    const whyZh = rawZh ? `对外 TLS 证书需要处理（${rawZh}），请检查并更新证书。` : "对外 TLS 证书异常或即将到期，请检查并更新证书。";
    const whyEn = rawEn ? `The public TLS certificate needs attention (${rawEn}); inspect and renew the certificate.` : "The public TLS certificate needs attention; inspect and renew the certificate.";
    const stepZh = "更新证书后点击完成，或等待下次外部检测自动恢复。", stepEn = "Confirm Done after renewing the certificate, or wait for the next check to recover.";
    const nextStep = zh ? "等待人工检查证书。" : "Waiting for a person to check the certificate.";
    return { title: label, why: zh ? whyZh : whyEn, step: zh ? stepZh : stepEn, stepEn, stepZh, nextStep, repair };
  }
  if (row.code?.startsWith("front.")) {
    const whyZh = rawZh ? `公网地址连续外部检测失败（${rawZh}），请检查服务器地址、反向代理或隧道连接。` : "公网地址连续外部检测失败，请检查服务器地址、反向代理或隧道连接。";
    const whyEn = rawEn ? `Repeated external checks of the public address failed (${rawEn}); check the server address, reverse proxy, or tunnel.` : "Repeated external checks of the public address failed; check the server address, reverse proxy, or tunnel.";
    const stepZh = "恢复后故障与通知会自动关闭，也可点击完成立即重试。", stepEn = "The trouble and notice close automatically once reachable, or confirm Done to recheck.";
    const nextStep = zh ? "等待公网地址恢复或人工排查。" : "Waiting for the public address to recover or a person to check it.";
    return { title: label, why: zh ? whyZh : whyEn, step: zh ? stepZh : stepEn, stepEn, stepZh, nextStep, repair };
  }
  const whyZh = rawZh ? `${titleZhText}（${rawZh}），请人工排查处理。` : `${titleZhText}，请人工排查处理。`;
  const whyEn = rawEn ? `${titleEn} (${rawEn}); please inspect and resolve this.` : `${titleEn}; please inspect and resolve this.`;
  const stepZh = "确认后会重试暂停的工作。", stepEn = "After your confirmation the paused work will be tried again.";
  const nextStep = zh ? "等待处理。" : "Waiting for a person.";
  return { title: label, why: zh ? whyZh : whyEn, step: zh ? stepZh : stepEn, stepEn, stepZh, nextStep, repair };
}

export function ask(hub, row, action) {
  const zh = isZh(hub);
  let title, why, stepText, stepEn, stepZh, nextStep, repair;
  if (action === "person" || action === "noAgent") {
    ({ title, why, step: stepText, stepEn, stepZh, nextStep, repair } = personNotice(hub, row, action, zh));
  } else {
    const words = requests[action] ?? requests.permission;
    const [titleEn, whyEn, titleZhText, whyZh] = words;
    title = zh ? titleZhText : titleEn;
    why = zh ? whyZh : whyEn;
    stepEn = action === "lead" ? "Unread messages will pass to the new lead." : "After your confirmation the paused work will be tried again.";
    stepZh = action === "lead" ? "接任后，未读消息会自动转交。" : "确认后会重试暂停的工作。";
    stepText = zh ? stepZh : stepEn;
    nextStep = title + (zh ? "。" : ".");
    repair = { action, code: row.code ?? null, titleEn, titleZh: titleZhText, whyEn, whyZh };
  }
  hub.count("fault.asked");
  const notice = hub.modules.human.raise(hub, {
    type: "repair", source: "trouble/" + row.id, data: { id: String(row.id) }, zone: row.zone,
    title, why, urgent: action === "lead", steps: [{ n: 1, do: stepText, en: stepEn, zh: stepZh }], repair
  });
  step(hub, row, { state: "human", helper: null, due: null, notice: "N" + notice.id, next: nextStep },
    "The hub asked the owner to act on “{title}”; work is paused.");
}

export const timer = row => "trouble " + row.id;


export const isGatedTarget = thing => /^(?:provider|service|net|account)\//.test(String(thing ?? ""));

function recordBurst(hub, target, session, now) {
  const map = (hub.live.gateBursts ??= new Map());
  const list = (map.get(target) ?? []).filter(item => now - item.at <= BURST_WINDOW_MS);
  list.push({ at: now, session: session ?? "unknown" });
  map.set(target, list);
  return list;
}

export function arm(hub, row) {
  const { id, due, attempt = 0 } = row;
  hub.at(timer(row), due, () => hub.tx(() => retry(hub, id, due, attempt)));
}

export function schedule(hub, row, due) {
  const zh = isZh(hub), at = clock(due, hub.now());
  const next = zh ? `将于 ${at} 重试。` : "The hub will try again at " + at + ".";
  step(hub, row, { state: "retrying", due, attempt: (row.attempt ?? 0) + 1, next },
    "The hub will try “{title}” again at {at}.", { at });
  arm(hub, row);
}

export const watchForRelapse = (row, e) => e?.kind === "hub.fault" || row.class === "machine" || row.state === "watched";

export function escalate(hub, row) {
  const zh = isZh(hub);
  hub.at(timer(row));
  const next = zh ? "协调员或主管会查明修复为何没有奏效。" : "The coordinator or lead will review why the repair did not restore progress.";
  step(hub, row, { next, due: null, helper: null }, "The repair for “{title}” has not restored progress; the hub notified the coordinator.");
  tellChief(hub, row, "No progress followed the repair. Check the blocked work before retrying.");
}

function deferRetry(hub, row, next, chiefNote = next) {
  hub.at(timer(row));
  step(hub, row, { state: "helped", due: null, next }, next);
  notifyChief(hub, row, row.title + (isZh(hub) && chiefNote === next ? "。" : ". ") + chiefNote);
}

function escalateRetry(hub, row, work, ev, then = "coordinator") {
  if (then === "repair") return help(hub, row, work, ev);
  if (then === "person") return ask(hub, row, "person");
  const zh = isZh(hub);
  if (then === "none") {
    hub.at(timer(row));
    const next = zh ? "自动重试已结束，等待恢复。" : "Automatic retries ended; waiting for recovery.";
    return step(hub, row, { state: "open", due: null, helper: null, next }, "The hub is waiting for proof of recovery.");
  }
  const next = zh ? "自动重试已用完，请协调员复查。" : "Automatic retries ended; the coordinator will review the fault.";
  return deferRetry(hub, row, next);
}

function unresolved(hub, row, fault) {
  if (!fault || decide(fault, { row, now: hub.now() }).action !== "unsure") return false;
  const zh = isZh(hub);
  const en = "The coordinator must check the original job before retrying; its result is unknown.";
  deferRetry(hub, row, zh ? "原操作结果未知，重试前请协调员先核查。" : en, en);
  return true;
}

function admit(hub, row) {
  if (!row.trace) return true;
  const day = utcDay(hub.now());
  const count = hub.store.value("SELECT used FROM trace_budget WHERE trace=? AND day=?", row.trace, day);
  const attempt = admitTraceAttempt(count);
  if (!attempt.allowed) {
    const zh = isZh(hub);
    const en = "The trace exhausted its daily retry budget. The coordinator must review the next attempt.";
    deferRetry(hub, row, zh ? "该线索已用完今日重试额度，请协调员复查后再试。" : en, en);
    return false;
  }
  hub.store.run("INSERT OR REPLACE INTO trace_budget(trace,day,used) VALUES(?,?,?)", row.trace, day, attempt.used);
  return true;
}

export function retry(hub, id, due, expectedAttempt, sourceEvent = null) {
  const row = hub.tables.trouble.first(`WHERE ${active} AND id = ? AND due = ?`, id, due);
  if (!row || hub.closing) return;
  if (expectedAttempt != null && (row.attempt ?? 0) !== expectedAttempt) return;
  const e = hub.events.get(row.log) ?? (sourceEvent?.seq === row.log ? sourceEvent : null);
  if (row.state === "watched") return solved(hub, row, e, { how: row.fixes > 0 ? "repair" : "itself" });
  if (row.state === "helped") return watchForRelapse(row, e) ? solved(hub, row, e, { how: "repair" }) : escalate(hub, row);
  if (row.state === "open") return escalate(hub, row);
  if (unresolved(hub, row, e)) return;
  if (e?.kind?.startsWith("limit.")) return hub.modules.allowance.back(hub, nameOf(e.ref, "account"));
  if (e?.data?.retry) {
    const task = hub.tables.task.get(row.task);
    if (task?.state !== e.data.retry || task.era) return help(hub, row, task, e);
    if (!admit(hub, row)) return;
    step(hub, row, { tries: row.tries + 1, due: null, next: "The hub is repeating the checks." },
      "The hub is repeating the checks for “{title}”.");
    return hub.after(() => task.state === "landing"
      ? hub.do("repo.land", { words: [task.id, "retry mandatory checks"] }, { name: "hub", role: "hub" })
      : hub.modules.dispatch.verify(hub, task));
  }
  const now = hub.now();
  let probe = false;
  if (isGatedTarget(row.thing) && ["provider", "network", "allowance"].includes(row.class)) {
    const gates = hub.tables.gate;
    let g = gates.get(row.thing);
    if (g && g.mode === "shut") {
      if ((g.wait ?? 0) < 0) return ask(hub, row, row.code === "credit.empty" ? "payment" : "login");
      if (g.due != null && now < g.due) return schedule(hub, row, g.due);
      const transitioned = g.due == null ? gateWake(g, { now }) : gateDue(g, { now, hasEligibleWaiter: true });
      g = transitioned.row;
      gates.put(g);
    }
    if (g && g.mode === "trying") {
      const claim = hub.modules.trouble.claimProbe(hub, row.thing, `trouble-${row.id}-${row.attempt ?? 0}`);
      if (!claim.claimed) {
        // Another caller already holds the single probe slot; wait rather than stampeding
        return schedule(hub, row, g.due);
      }
      probe = true;
    }
  }
  const retrySpec = e?.kind && hub.retries?.get(e.kind);
  if (retrySpec) {
    if (row.tries >= retrySpec.after.length) {
      return escalateRetry(hub, row, row.task && hub.tables.task.get(row.task), e, retrySpec.then ?? "coordinator");
    }
    if (!probe && !admit(hub, row)) return;
    const tries = row.tries + 1;
    const attempt = (row.attempt ?? 0) + 1;
    const zh = hub.setting("userLanguage") === "zh";
    const next = zh ? "调度服务正在重试。" : "The hub is trying again.";
    step(hub, row, { tries, due: null, attempt, next },
      "The hub tried to resume “{title}” and is waiting for a response.", { tries });
    const updated = hub.tables.trouble.get(row.id) ?? row;
    const out = retrySpec.again(hub, updated, e);
    if (out && typeof out.then === "function") out.catch(err => hub.log("module retry failed:", err?.message ?? err));
    return;
  }
  const pauses = delays[e?.kind];
  const s = row.session && hub.tables.session.get(row.session);
  if (!s || s.ended || s.after || !pauses || row.tries >= pauses.length) {
    return help(hub, row, row.task && hub.tables.task.get(row.task), e);
  }
  if (!probe && !admit(hub, row)) return;
  const tries = row.tries + 1, next = now + 1000 * (pauses[tries] ?? 60);
  step(hub, row, { tries, due: next, attempt: (row.attempt ?? 0) + 1, next: "The hub is waiting for a response until " + clock(next, now) + "." },
    "The hub tried to resume “{title}” and is waiting for a response.", { tries });
  arm(hub, row);
  hub.after(() => hub.modules.session.recover(hub, s.name, e.kind));
}

export function respond(hub, row, work, e) {
  const stored = row.log != null ? hub.events.get(row.log) : null;
  const ev = stored ? { ...e, ...stored, detail: stored.detail ?? e?.detail } : e;
  try {
    hub.isolate("trouble decide", ev, () => {
      if (hub.live.faultDecideFail) throw new Error("injected policy failure");

      const now = hub.now();
      const until = ev?.data?.until != null ? Number(ev.data.until)
        : ev?.data?.retryAfter != null ? now + Number(ev.data.retryAfter) * 1000 : null;

      if ((row.back ?? 0) >= RECURRENCE_REPAIR_AT) return help(hub, row, work, ev);

      const exp = expectsOf(hub);
      if (exp.isSilenced({ class: row.class, code: row.code, thing: row.thing }, { zone: row.zone, person: row.person, scope: row.scope, machine: row.machine, now })) {
        return step(hub, row, { state: "quiet", due: null, next: "Covered by announced silence." }, "“{title}” is covered by an announced silence.");
      }

      const rootId = upstream(hub, row);
      if (rootId != null) {
        return step(hub, row, { state: "behind", behind: rootId, due: null, next: `Waiting on root trouble #${rootId}.` },
          `“{title}” stands behind trouble #${rootId}.`, { behind: rootId });
      }

      if (isGatedTarget(row.thing) && ["provider", "network", "allowance"].includes(row.class) && ev?.kind !== "limit.low") {
        const status = ev?.data?.status ?? (row.code === "signed.out" ? 401 : row.code === "credit.empty" ? 402 : null);
        const refused = Boolean(ev?.data?.refused || until != null || status === 429 || status === 503 || status === 529);
        const burstEvents = recordBurst(hub, row.thing, row.session ?? ev?.data?.who ?? row.zone ?? "agent", now);
        const gates = hub.tables.gate;
        const cur = gates.get(row.thing) ?? freshGate(row.thing);
        const { row: nextGate, effect } = gateFail(cur, {
          target: row.thing, now, status, code: row.code, until, refused, burstEvents
        });
        gates.put(nextGate);
        if (effect.stopAccount) {
          return ask(hub, row, (row.code === "credit.empty" || status === 402) ? "payment" : "login");
        }
        if (nextGate.mode === "shut" && nextGate.due != null) {
          if (unresolved(hub, row, ev)) return;
          const floorDue = until != null ? Math.max(nextGate.due, until) : nextGate.due;
          return schedule(hub, row, floorDue);
        }
      }

      if (row.code === "guard.worse") {
        notifyChief(hub, { zone: row.zone }, row.what, false);
        return deferRetry(hub, row, row.what);
      }
      if (row.code === "prompt.waits" && row.class === "hang") return deferRetry(hub, row, row.what);
      if (row.code === "undo" && row.class === "repository") {
        const next = hub.setting("userLanguage") === "zh" ? "请协调员决定保留哪一组改动。" : "Ask the coordinator which changes to keep.";
        return deferRetry(hub, row, next);
      }
      if (row.code === "clock.jump" && row.class === "machine") {
        const next = hub.setting("userLanguage") === "zh"
          ? "请检查本机系统时间同步设置。"
          : "Check the machine's clock synchronization.";
        hub.at(timer(row));
        return step(hub, row, { state: "open", due: null, helper: null, next },
          "The system clock jumped; check clock synchronization on this machine.");
      }
      const action = humanAction(ev);
      if (action) return ask(hub, row, action);
      if (isHumanOnly(row)) return ask(hub, row, "person");
      if (ev?.kind?.startsWith("limit.") && until != null) return schedule(hub, row, until + 5000);

      if (ev?.data?.retry) {
        if (unresolved(hub, row, ev)) return;
        const delay = delays[ev.data.retry]?.[row.tries];
        const due = delay != null ? Math.max(now + delay * 1000, until ?? 0) : null;
        return due != null ? schedule(hub, row, due) : help(hub, row, work, ev);
      }
      const retrySpec = ev?.kind && hub.retries?.get(ev.kind);
      if (retrySpec) {
        if (unresolved(hub, row, ev)) return;
        const delaySec = retrySpec.after[row.tries];
        if (delaySec == null) return escalateRetry(hub, row, work, ev, retrySpec.then ?? "coordinator");
        const due = Math.max(now + delaySec * 1000, until ?? 0);
        if (due > now) return schedule(hub, row, due);
        const attempt = (row.attempt ?? 0) + 1;
        hub.tables.trouble.set(row.id, { state: "retrying", due, attempt });
        return retry(hub, row.id, due, attempt, ev);
      }
      const delay = delays[ev?.kind]?.[row.tries];
      if (delay == null || !row.session || ["refusal", "machine"].includes(row.class)) {
        if (codeInfo(row.class, row.code)?.then === "person") return ask(hub, row, "person");
        return help(hub, row, work, ev);
      }
      if (unresolved(hub, row, ev)) return;
      const due = Math.max(now + delay * 1000, until ?? 0);
      if (due > now) return schedule(hub, row, due);
      const attempt = (row.attempt ?? 0) + 1;
      hub.tables.trouble.set(row.id, { state: "retrying", due, attempt });
      retry(hub, row.id, due, attempt, ev);
    });
  } catch (err) {
    // Fault stays durably committed in open; escalate to coordinator after 60 s.
    const due = hub.now() + FALLBACK_COORDINATOR_MS;
    const attempt = (row.attempt ?? 0) + 1;
    hub.tables.trouble.set(row.id, { state: "open", due, attempt, next: "Policy error; coordinator will review in 60 s." });
    arm(hub, { ...row, due, attempt });
    if (!String(err?.message).includes("No numbers left")) hub.log("trouble decide fallback:", err.message);
  }
}
