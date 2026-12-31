import { admission, settlementHome } from "./sources.mjs";
import { noticeHome, receive, workHome } from "./conditions.mjs";
import { local } from "../../core/rights.mjs";
import { post } from "../message.mjs";
import { fail } from "./types.mjs";
import { claimNotYou } from "./proof.mjs";
import { noticeBack, noticeDrop, noticeLater, noticePass, noticeSeen, noticeUndo } from "./followup.mjs";
import { showNotice } from "./notice.mjs";
import { raiseNotice } from "./raise.mjs";
import { settleNotice } from "./answer.mjs";

const actions = /\b(?:then|afterwards|and (?:open|click|enable|confirm|check|select|log|sign|restart))\b|[两二三四五六七八九十\d]步|然后|接着|[再并]且?(?:打开|点|选择|确认|检查|登录|重启|授权|输入|提交)/i;

function need(hub, { form, option, file, steps, ...args }, caller) {
  if (caller.role === "plan") {
    const request = caller.task && hub.tables.task.get(caller.task);
    const about = "task/" + request?.id;
    if (!request?.spec?.order || request.kind !== "request" || request.state !== "doing" || request.era ||
        request.owner !== caller.name || form !== "decide" || args.for?.length ||
        (args.zone && args.zone !== request.zone) || args.about?.some(ref => ref !== request.id && ref !== about) ||
        (args.update && !showNotice(hub, args.update, caller)?.about.includes(about))) {
      throw fail("right", "only ask about the order you are planning");
    }
    args.about = [about];
    args.zone = request.zone;
  }
  if (form === "act" && !steps && actions.test(args.title)) throw fail("usage", "use --steps for several actions");
  if (steps && typeof steps.text !== "string") throw fail("usage", "send a Markdown guide as a prepared local file");
  if (args.parts && !Array.isArray(args.parts) && typeof args.parts === "object") {
    const choices = new Map((option ?? []).map(item => [item.split("|")[0], item]));
    args.parts = Object.values(args.parts).map(p => {
      if (!p || typeof p !== "object" || p.options && !Array.isArray(p.options)) throw fail("usage", "give each question a title and choices");
      return { why: args.why, because: args.because, ...p, options: p.options?.map(key => choices.get(key) ?? key) };
    });
  }
  const result = raiseNotice(hub, { ...args, manual: true, form, options: option, files: file, steps: steps?.text }, caller);
  const ids = (result.ids ?? [result.id]).map(id => "N" + id);
  return { ...result, say: `${ids.join(", ")} (${result.state})` };
}

function annotate(hub, id, actor, change) {
  return hub.tx(() => {
    const notice = showNotice(hub, id, actor);
    if (!notice || !notice.to.includes(actor.person ?? actor.name)) throw fail("missing", "there is no such notice");
    const body = hub.tables.notice.get(notice.id).body;
    const say = change(notice, body);
    hub.tables.notice.set(notice.id, { body, changed: hub.now() });
    hub.emit("notice.changed", { ref: "notice/" + notice.id, zone: notice.zone, by: actor.name,
      data: { type: notice.type, form: notice.form, to: notice.to, v: notice.v, rev: notice.rev } });
    return { id: notice.id, say };
  });
}

/** A notice with the title and the text of the first file that belongs to it, as far as its reader may open that. Pictures stay references: whoever shows them gets them at /file/A12. */
export function noticeContent(hub, id, view) {
  const n = showNotice(hub, id, view);
  if (!n?.files?.length) return n;
  const viewer = hub.access?.caller ?? (view.name ? view : local);
  const file = hub.modules.context.file(hub, viewer, String(n.files[0]).replace(/^(\d+)$/, "A$1"));
  if (file) {
    const { title, text } = hub.modules.context.read(hub, file.ref, viewer);
    n.preview = { title, text };
  }
  return n;
}

export const inboxVerbs = {
  need: { at: workHome, later: true,
    right: "work", say: "opens or updates a notice asking a person to decide, act or read",
    about: { type: "Agent-allowed notice type (question, step, news, or a custom subtype; allow and review types are raised by the hub)", about: "Related task, file, agent, run, or zone", steps: "Local file listing numbered action steps", parts: "JSON list of structured parts to display", again: "Reason for asking again after a prior answer", urgent: "Reason this needs immediate attention" },
    boards: { type: "notice" },
    args: "<form:(decide,act,read)> <title:text...> --type:type --why:text --option:text* --recommend --because:text --propose:text --silence=wait --due:time " +
      "--for:task, --about:task|file|agent|run|zone* --to:person, --file:file* --link:text --steps:local --parts:json --detail:text --urgent:text --again:text --update:notice --zone:zone",
    eg: ['swarm need decide "Which parser?" --why "Blocks two tasks." --option "a|Small|Simple" --option "b|Fast|Complex" --recommend a --because "Less code"'],
    run: need
  },
  settle: { at: settlementHome, later: true, validate: admission,
    right: "see", undo: "notice.undo",
    say: "answers an open notice (interactive terminal or browser), or amends with --instead",
    about: {
      yours: "Let the agent decide (use its recommendation)",
      notmine: "Hand the question back to the zone lead (not for me)",
      point: "Send back a point of a finished request: N=reason",
      keep: "Save as a standing answer (exact or alike)",
      in: "Scope where a standing answer applies",
      most: "Maximum times a standing answer may apply",
      ends: "When a standing answer expires",
      rev: "Revision number you read (filled automatically after swarm notice show)",
      instead: "Amend a notice that is already settled"
    },
    args: "<id:notice> [answer:text...] --yours? --notmine? --point:text* --keep:(exact,alike) " +
      "--in:zone|task|machine --most:int --ends:time --rev:int --instead?",
    eg: ['swarm settle N12 small "Keep the tests" --rev 2'],
    run(hub, { id, ...args }, caller, admitted) {
      if (admitted) return admitted;
      if (caller.intent?.carry) return receive(hub, id, caller);
      const result = settleNotice(hub, id, args, caller);
      const status = result.pending ? "queued" : result.state;
      return { ...result, say: result.statusLine ?? `N${result.id} ${status}` };
    }
  },
  "notice.step": { at: noticeHome, later: true,
    right: "see", final: true, say: "records progress through a numbered action without performing it",
    about: { checked: "Mark this step as checked (omit to clear)" },
    args: "<id:notice> <step:int> --checked?", eg: ["swarm notice step N12 1 --checked"],
    run(hub, { id, step, checked }, caller) {
      return annotate(hub, id, caller, (n, body) => {
        if (n.state !== "open" || !body.steps?.[step - 1]) throw fail("usage", "choose an open step");
        const marked = new Set(body.checked);
        if (checked) marked.add(step);
        else marked.delete(step);
        body.checked = [...marked];
        return `${marked.size} of ${body.steps.length} steps checked`;
      });
    }
  },
  "notice.follow": { at: noticeHome, later: true,
    right: "see", final: true, say: "sends more words after a decision without changing the answer",
    args: "<id:notice> <text:text...>", eg: ['swarm notice follow N9 "Please inform finance"'],
    run(hub, { id, text }, caller) {
      return annotate(hub, id, caller, (n, body) => {
        if (n.state !== "settled" || !text.trim()) throw fail("state", "choose a settled notice and add a note");
        post(hub, { from: { name: caller.name, role: "hub" }, to: [n.by], zone: n.zone, kind: "notice", text: `N${n.id}: ${text}` });
        (body.notes ??= []).push({ at: hub.now(), by: caller.name, text });
        return `N${n.id} note sent`;
      });
    }
  },
  "notice.undo": { at: noticeHome, later: true,
    right: "see", final: true,
    say: "cancels a queued answer during its undo window",
    args: "<id:notice>",
    eg: ["swarm notice undo N15"],
    run(hub, { id }, caller) {
      const r = noticeUndo(hub, id, caller);
      return { id: r.id, state: r.state, say: `N${r.id} pending answer undone` };
    }
  },
  "notice.later": { at: noticeHome, later: true,
    right: "see", final: true,
    say: "defers a notice until the stated time without closing it",
    args: "<id:notice> <when:time>",
    eg: ["swarm notice later N12 2027-01-04T09:00"],
    run(hub, { id, when }, caller) {
      const r = noticeLater(hub, id, when, caller);
      return { id: r.id, state: r.state, rest: r.rest, say: `N${r.id} deferred` };
    }
  },
  "notice.back": { at: noticeHome, later: true,
    right: "see", final: true,
    say: "sends a follow-up question back to the asker and waits for more detail",
    args: "<id:notice> <question:text...>",
    eg: ['swarm notice back N12 "How many files exceed 100 MB?"'],
    run(hub, { id, question }, caller) {
      const r = noticeBack(hub, id, question, caller);
      return { id: r.id, state: r.state, say: `N${r.id} sent back to asker` };
    }
  },
  "notice.pass": { at: noticeHome, later: true,
    right: "see",
    say: "passes a notice to another person, or one level up without a name",
    args: "<id:notice> [to:person] --why:text",
    eg: ['swarm notice pass N14 --why "Changes the release date"', 'swarm notice pass N12 @bob --why "You know the customer"'],
    run(hub, { id, to, why }, caller) {
      const r = noticePass(hub, id, { to, why }, caller);
      const say = r.state === "open" ? `N${r.id} passed to ${r.to.join(", ")}` : `N${r.id} passed to ${r.lies}`;
      return { id: r.id, state: r.state, ...(r.to ? { to: r.to } : {}), ...(r.lies ? { lies: r.lies } : {}), say };
    }
  },
  "notice.drop": { at: noticeHome, later: true,
    right: "work",
    say: "withdraws a notice that is no longer needed",
    args: "<id:notice> <why:text...>",
    eg: ['swarm notice drop N12 "The customer already answered"'],
    run(hub, { id, why }, caller) {
      const r = noticeDrop(hub, id, why, caller);
      return { id: r.id, state: r.state, say: `N${r.id} withdrawn` };
    }
  },
  "notice.seen": { at: noticeHome, later: true,
    right: "see", final: true,
    say: "records that these notices were displayed on this device",
    args: "<ids:notice...>",
    eg: ["swarm notice seen N12 N15"],
    run(hub, { ids }, caller) {
      const r = noticeSeen(hub, ids, caller);
      return { marked: r.marked, say: `marked ${r.marked.length} seen` };
    }
  },
  "notice.notyou": { at: noticeHome, later: true,
    right: "own", final: true,
    say: "disputes a terminal answer, halts gaining agents and opens an access trouble",
    args: "<id:notice>",
    eg: ["swarm notice notyou N9"],
    run(hub, { id }, caller) {
      const r = claimNotYou(hub, id, caller, { undoFn: noticeUndo, correctFn: settleNotice });
      const say = r.cancelledUndo ? `N${r.noticeId} undone` : `N${r.noticeId} disputed; halted ${r.haltedAgents.length} agent(s)`;
      return { ...r, id: r.noticeId, say };
    }
  }
};
