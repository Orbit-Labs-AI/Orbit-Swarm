import { pendingReview } from "../../core/call.mjs";
import { language, words } from "../../core/guard-words.mjs";
import { of } from "../../core/origin.mjs";
import { mask } from "../../core/scrub.mjs";
import { count, digest, fail, machine } from "./common.mjs";
import { advanceCase, open } from "./cases.mjs";

export function approve(hub, caller, verb, args) {
  if (caller.name === caller.person && ["terminal", "device"].includes(caller.proof)) return;
  if (verb.far === false || typeof verb.far === "function" && !verb.far(args, caller)) return;
  const origin = caller.origin ?? of(hub, caller);
  const here = machine(hub), device = caller.end ?? caller.device ?? here;
  const targets = { verb: typeof verb === "string" ? verb : verb.name, args, input: caller.stdin, pins: caller.pins, intent: caller.intent, zone: caller.zone };
  const key = caller.key ?? caller.once;
  const value = digest({ device, by: caller.name, person: caller.person, session: caller.session, inputDigest: caller.inputDigest, ...targets });
  const { hold } = hub.tables;
  const notice = row => ({ [pendingReview]: true, case: row.id, key: row.key, state: row.state,
    words: words(language(hub, caller.lang), row.state, { id: row.id, option: "--once " + row.key }) });
  let item = key && hold.first("WHERE kind='act' AND hub=? AND by=? AND device=? AND key=?", here, caller.name, device, key);
  if (item && item.digest !== value) throw fail("clash", "The arguments or input changed.");
  if (!item && !origin.n && !origin.incomplete) return;
  if (!key) throw fail("content", "This act needs a call key.");
  item ||= hold.first("WHERE kind='act' AND hub=? AND by=? AND device=? AND digest=? AND state IN ('held','passed') AND ends>?", here, caller.name, device, value, hub.now());
  if (!item) {
    count(hub, "second", caller.zone);
    return notice(open(hub, { kind: "act", class: "far", zone: caller.zone ?? null, device, key, digest: value, words: mask(JSON.stringify(targets)),
      by: caller.name, person: caller.person, trust: caller.trust, origin: 1, sources: (origin.sources ?? []).slice(0, 64).map(mask),
      incomplete: !!origin.incomplete || !origin.sources?.length || origin.sources.length > 64, ruleset: hub.store.value("SELECT ruleset FROM rule_use ORDER BY n DESC LIMIT 1") ?? 1 }));
  }
  if (item.ends <= hub.now()) {
    advanceCase(hub, item);
    return notice(hold.get(item.id));
  }
  if (item.state !== "passed") return notice(item);
  if (!hub.store.run("UPDATE hold SET used=?,state='used',wake=NULL WHERE id=? AND state='passed' AND ends>?", hub.now(), item.id, hub.now()).changes)
    throw fail("clash", "The approval expired or was already used.");
}
