import { reviewGuest, send, tell } from "./send.mjs";
import { scopeOfMessage } from "./types.mjs";
import { pendingReview } from "../../core/call.mjs";
import { fail } from "../../core/answer.mjs";
import { canReceive, destinations, parse as parseAddress, route } from "../../core/address.mjs";
import { leaving } from "../../core/leaving.mjs";

function scope(hub, args, caller) {
  if (args.zone) return args.zone;
  if (caller.zone) return caller.zone;
  if (args.task) {
    const z = hub.tables.task.get(args.task)?.zone;
    if (z) return z;
  }
  const inline = typeof args.text === "string" && args.text !== "-" ? args.text : "";
  const addresses = destinations(args.to, inline).addresses;
  if (!addresses.length) return undefined;
  const { zone, found } = route(hub, caller, addresses, { task: args.task });
  if (zone) return zone;
  const places = new Set(found.map(r => hub.tables.session.get(r.name)?.zone));
  if (places.size === 1) return places.values().next().value;
}

function decisionHome(hub, args, caller, incoming) {
  let home;
  try { home = hub.ledger.target({ at:"zone" }, { ...args, zone:scope(hub,args,caller) }, caller); }
  catch (error) { if (error.code !== "away") throw error; }
  if (home && (incoming || home === hub.ledger.name || hub.peer?.links.has(home))) return home;
  fail("away", "kept for later: no; send a note with swarm say, then decide when the line is back");
}

export const decide = (file, write) => ({
  say: "settles something for your zone and sends the decision", eg: ['swarm decide "Keep the small parser."'], skill: "swarm-message",
  about: { all: "Apply this decision across the whole swarm" },
  args: "<text:text> [why:text...] --zone:zone --to:address, --task:task --replaces:file --all? --urgent?",
  right: "work", at: decisionHome, holds: true, waits: true, preview: true,
  place(args, caller, window) {
    if (args.zone) return args.zone;
    if (!window?.tables) return undefined;
    const zones = new Set();
    if (args.task) { const z = window.tables.task?.get(args.task)?.zone; if (z) zones.add(z); }
    const text = typeof args.text === "string" && args.text !== "-" ? args.text : "";
    for (const via of destinations(args.to, text).addresses) {
      let parsed;
      try { parsed = parseAddress(via); } catch { continue; }
      if (parsed.zone) { const z = parsed.zone === "here" ? caller?.zone : parsed.zone; if (z && z !== "*" && window.tables.zone?.get(z)) zones.add(z); }
      else if (parsed.name && window.tables.zone?.get(parsed.name)) zones.add(parsed.name);
      else if (parsed.name && window.tables.session?.get(parsed.name)?.zone) zones.add(window.tables.session.get(parsed.name).zone);
    }
    return zones.size ? [...zones] : undefined;
  },
  async run(hub, args, caller) {
    const { why, all, task, urgent } = args;
    const zone = scope(hub,args,caller);
    const ref = args.replaces?.ref ?? args.replaces?.path ?? args.replaces;
    let prior, replaces;
    if (ref) {
      const pinned = file(hub,caller,ref)?.ref;
      if (!pinned) fail("missing", "name a current decision in this zone");
      prior = hub.store.get(`WITH RECURSIVE chain(id,files) AS (
        SELECT id,files FROM message WHERE kind='decision' AND zone IS ? AND state='done'
          AND json_extract(files,'$[0]')=?
        UNION SELECT m.id,m.files FROM message m JOIN chain c ON m.replaces=c.id
          WHERE m.state='done' AND m.zone IS ? AND m.kind='decision')
        SELECT id,json_extract(files,'$[0]') ref FROM chain c WHERE NOT EXISTS
          (SELECT 1 FROM message m WHERE m.replaces=c.id AND m.state='done')`,zone,pinned,zone);
      if (!prior?.ref) fail("missing", "name a current decision in this zone");
      replaces = prior.ref;
    }
    const title = args.text === "-" ? caller.stdin : args.text;
    const text = why ? title + "\n" + why : title;
    const commit = caller.commit ?? (task => hub.tx(task));
    const inline = destinations(undefined, text).addresses;
    const to = all ? ["@all"] : args.to?.length ? args.to : inline.length ? undefined : zone ? ["@" + zone + "/*"] : undefined;
    if (!to && !inline.length) fail("place", "say which zone this decision is for: --zone ZONE, --to ADDRESS, or --all");
    const recipients = destinations(to, text).addresses;
    const hasGuest = recipients.includes("@guest");
    const nonGuest = recipients.filter(a => a !== "@guest");
    if (caller.dry) {
      if (hasGuest) {
        if (!canReceive(hub, "guest", zone)) fail("right", "A guest cannot read this message.");
        const answer = leaving(hub, { text, to: "guest", by: caller, task, zone });
        if (answer.action === "refuse") fail("content", answer.say || "Remove private details before sending this to a guest.");
        const kinds = new Set(answer.replaced ?? []);
        if (caller.checked?.text?.action === "mask" || caller.checked?.stdin?.action === "mask" || caller.checked?.why?.action === "mask")
          kinds.add("secret");
        const replaced = [...kinds];
        const say = replaced.length ? "Private details were replaced (" + replaced.join(", ") + ")." : "Ready to publish decision to @guest.";
        return caller.json
          ? { dry: true, to: recipients, zone, text: answer.text, replaced, warnings: replaced.length ? [say] : undefined, say }
          : say + "\n" + answer.text;
      }
      return caller.json ? { dry: true, to: recipients, zone, text } : "Ready to publish decision.";
    }
    function publish(entry, review) {
      if (entry.state !== "head" && entry.state !== "same") fail("state", "resolve the decision entry before publishing it");
      const files = ["A" + entry.id + "@" + entry.version];
      let sent;
      if (hasGuest && nonGuest.length) {
        sent = send(hub, { type: "decision", decision: true, from: caller, text, zone, task, urgent,
          to: nonGuest, files }, { explicit: true });
        if (sent.state !== "done") fail("content", "Review this decision before publishing it to the library.");
        const guestSent = send(hub, { type: "decision", decision: true, from: caller, text, zone, task, urgent,
          to: ["@guest"] }, { review, explicit: true });
        if (guestSent.state !== "done") fail("content", "Review this decision before publishing it to the library.");
        if (guestSent.warnings?.length) {
          sent.warnings = [...(sent.warnings ?? []), ...guestSent.warnings];
          sent.say += "; " + guestSent.warnings.join("; ");
        }
        if (guestSent.replaced?.length) sent.replaced = guestSent.replaced;
        sent.guest = guestSent.id;
      } else {
        sent = send(hub, { type: "decision", decision: true, from: caller, text, zone, task, urgent,
          to: hasGuest ? ["@guest"] : to, files: hasGuest ? undefined : files }, { review, explicit: hasGuest });
        if (sent.state !== "done") fail("content", "Review this decision before publishing it to the library.");
      }
      if (prior && sent.id !== prior.id) hub.tables.message.set(sent.id, { replaces: prior.id });
      hub.emit("decision.made", { ref: "message/" + sent.id, zone, by: caller.name, level: 1, data: { file: files[0] } });
      return caller.json ? sent : sent.say;
    }
    return write(hub, { type: "decision", title, why, text, task, zone, replaces },
      { ...caller, commit: save => commit(() => {
        if (prior && hub.tables.message.count("replaces=? AND state='done'",prior.id)) fail("clash", "the decision changed; read it again");
        const review = hasGuest && reviewGuest(hub, caller, "decide",
          { text, to: recipients, zone, task, urgent, replaces }, { redact: true });
        if (review?.[pendingReview]) return review;
        return publish(save(), review);
      }) });
  }
});

export function erase(hub, id, why) {
  const row = hub.tables.message.get(id);
  if (!row) fail("missing", "there is no message #" + id);
  if (row.re) {
    const parent = hub.tables.message.get(row.re);
    if (parent?.result && parent.plan?.accepted?.includes(id)) {
      hub.tables.message.set(parent.id, { result: null });
      hub.touch("message/" + parent.id);
    }
  }
  const readBy = hub.store.all(`SELECT DISTINCT reader FROM (
    SELECT reader FROM receipt WHERE message=? AND read IS NOT NULL
    UNION SELECT reader FROM seen WHERE message=? AND read IS NOT NULL
  )`, id, id).map(r => r.reader);
  hub.tables.message.set(id, { text: null, files: null, data: null, result: null, flag: null, returned: null,
    wake: null, closed: hub.now(), state: "dropped", plan: { why, erased: true } });
  const notified = new Set();
  for (const reader of readBy) {
    let target = reader;
    while (target && hub.tables.session?.get(target)?.after) target = hub.tables.session.get(target).after;
    if (!target || target === "hub" || target === "@lead" || notified.has(target)) continue;
    const s = hub.tables.session?.get(target);
    if (s && s.ended != null) continue;
    notified.add(target);
    try { tell(hub, target, "Message #" + id + " was erased (" + why + "); its text is void.", { zone: row.zone }); }
    catch {}
  }
  hub.touch("message/" + id);
  hub.count("message.erased", 1, scopeOfMessage(hub, row));
}
