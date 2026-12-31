import { halt as placeHalt } from "./halt.mjs";
import { isPerson } from "./point.mjs";
import { dropStanding, listStanding, localHubId } from "./standing.mjs";
import { fail } from "./types.mjs";

const ALLOWED_PROOFS = new Set(["terminal", "device"]);
const NON_HUMAN_ROLES = new Set(["build", "plan", "coord", "lead", "verify", "test", "helper", "program", "agent"]);

export const PROOF_SQL = `
CREATE TABLE IF NOT EXISTS human_echo (
  id INTEGER PRIMARY KEY,
  notice_id INTEGER NOT NULL,
  person TEXT NOT NULL,
  from_machine TEXT NOT NULL,
  target_end TEXT NOT NULL,
  choice TEXT,
  message TEXT NOT NULL,
  at INTEGER NOT NULL,
  disputed INTEGER
);
CREATE INDEX IF NOT EXISTS human_echo_person ON human_echo(person, at);
CREATE INDEX IF NOT EXISTS human_echo_notice ON human_echo(notice_id, person);
`;

export function assertHumanProof(caller, type = null, { allowBelowLeader = false } = {}) {
  const requiredProof = type?.take?.("proof") ?? type?.rules?.proof ?? null;
  if (requiredProof === "touch") {
    throw fail("state", "This answer needs a passkey on the signed-in page.");
  }
  if (!caller || typeof caller !== "object") {
    throw fail("person", "only an authenticated person may perform this action");
  }
  if (allowBelowLeader && !caller.agent && ["lead", "coord"].includes(caller.role)) {
    return { proof: null, human: false };
  }
  if (caller.agent || caller.origin === "program" || caller.origin === "hub" || caller.isolatedChild) {
    throw fail("person", "agents, program doors and isolated children cannot act as a person");
  }
  if (NON_HUMAN_ROLES.has(caller.role)) {
    throw fail("person", "non-human session cannot settle a human decision");
  }
  if (caller.authenticated === false || (caller.surface === "web" && !caller.proof)) {
    throw fail("person", "unauthenticated local page cannot act as a person");
  }
  if (caller.proof === "touch") {
    throw fail("state", "A proof label cannot replace a passkey confirmation.");
  }
  if (caller.proof === "program" || caller.proof === "agent") {
    throw fail("person", "program and agent doors never issue human proof");
  }
  if (!isPerson(caller)) {
    throw fail("person", "only an authenticated person may perform this action");
  }
  const proof = caller.proof ?? (caller.role === "user" ? "terminal" : null);
  if (!proof || !ALLOWED_PROOFS.has(proof)) {
    throw fail("person", "missing valid human proof (terminal or device)");
  }
  return { proof, human: true };
}

export function echoTerminalAnswer(hub, notice, answer, caller) {
  if (!answer || answer.proof !== "terminal") return [];
  const person = answer.by ?? caller?.person ?? caller?.name;
  if (!person) return [];
  const machine = caller?.machine ?? localHubId(hub);
  const originEnd = caller?.end ?? machine;
  const now = hub.now();
  const choiceLabel = answer.choice ?? answer.text ?? answer.how;
  const message = `N${notice.id} was answered at the terminal of ${machine}: ${choiceLabel}. Not you?`;

  const targets = hub.store.all("SELECT end FROM bell WHERE person=? AND end!=?", person, originEnd);
  if (!targets.length) return [];
  const echoes = targets.map(({ end }) => {
    const { lastInsertRowid: id } = hub.store.run(
      "INSERT INTO human_echo(notice_id,person,from_machine,target_end,choice,message,at) VALUES(?,?,?,?,?,?,?)",
      notice.id, person, machine, end, choiceLabel, message, now);
    return { id, noticeId: notice.id, targetEnd: end, message, at: now };
  });
  hub.emit("notice.echoed", { ref: "notice/" + notice.id, by: person, zone: notice.zone,
    data: { noticeId: notice.id, machine, n: targets.length } });
  return echoes;
}

export function claimNotYou(hub, id, caller, { undoFn, correctFn } = {}) {
  assertHumanProof(caller);
  const person = caller.person ?? caller.name;
  const row = hub.tables.notice.get(Number(String(id).replace(/^N/i, "")));
  const answer = row?.queued ?? row?.answers.at(-1);
  if (!row || row.era || answer?.by !== person || !row.queued && answer.proof !== "terminal") {
    throw fail("missing", "there is no such terminal answer");
  }
  return hub.tx(() => {
    const report = { noticeId: row.id, cancelledUndo: false, revokedStanding: [], haltedAgents: [],
      troubleOpened: false, alreadyHappened: [] };
    const { data, did, about } = row;
    hub.store.run("UPDATE human_echo SET disputed=? WHERE notice_id=? AND person=?", hub.now(), row.id, person);
    if (row.queued) {
      undoFn(hub, row.id, caller);
      report.cancelledUndo = true;
    } else {
      if (did?.action) report.alreadyHappened.push("action executed: " + did.action);
      if (did?.ready?.length) report.alreadyHappened.push("tasks released: " + did.ready.join(", "));
      if (did?.letter) report.alreadyHappened.push("answer letter #" + did.letter + " sent");
      for (const rule of listStanding(hub, person)) if (rule.notice === row.id) {
        dropStanding(hub, { id: rule.id, why: `disputed via Not you? on N${row.id}` }, caller);
        report.revokedStanding.push(rule.id);
      }
      if (correctFn) {
        const choice = row.type === "held" ? "drop" : row.form === "allow" ? "no" : undefined;
        try {
          hub.isolate("dispute", undefined, () => correctFn(hub, row.id, {
            choice, rev: row.rev, instead: true, text: "Disputed: not you"
          }, caller));
        } catch (error) {
          if (!["clash","usage","state","right"].includes(error.code)) throw error;
          report.alreadyHappened.push("Could not reverse: " + error.message);
        }
      }
    }
    const agents = new Set([row.by, data.agent]);
    for (const ref of about) {
      if (ref.startsWith("task/")) agents.add(hub.tables.task.get(ref.slice(5))?.owner);
      else if (ref.startsWith("agent/")) agents.add(ref.slice(6));
    }
    for (const agent of agents) if (agent && hub.tables.session.get(agent)) {
      placeHalt(hub, "agent/" + agent, { why: `disputed terminal answer on N${row.id} (Not you?)`, now: true }, caller);
      report.haltedAgents.push(agent);
    }
    hub.emit("notice.disputed", { ref: "notice/" + row.id, zone: row.zone, by: person,
      class: "access", level: 2, code: "not.you", thing: "person/" + person,
      text: `${person} disputed terminal answer on N${row.id} (Not you?).`,
      data: { noticeId: row.id, haltedAgents: report.haltedAgents, code: "not.you" } });
    report.troubleOpened = true;
    return report;
  });
}

export function noWallsWarning({ hasWalls = false, language = "en" } = {}) {
  if (hasWalls) return null;
  if (language === "zh") {
    return "当前未启用系统隔离墙：同一系统用户下的任意程序都可以冒用你的身份操作；进程血缘和事后回显无法阻止该行为。";
  }
  return "Running without OS walls: any program running as the same OS user may act as you. Process ancestry or later echo cannot authenticate or prevent that act.";
}
