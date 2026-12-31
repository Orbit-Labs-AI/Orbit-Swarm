---
name: swarm-type
description: Define a type from an existing message, task, entry, check, environment, tag or role. Use when you repeat a set of options, need required fields or want to explain a waiting rule.
---

# Own types

Look first. An option is often enough (`swarm help send`), or the type exists already:

    swarm type list --board message
    swarm type show vote

Write only what differs from the base:

```json
{ "board": "message", "id": "handoff", "base": "approval",
  "title": "Handoff", "zh": "交接确认",
  "about": "The next owner of a piece of work confirms that nothing is missing.",
  "differs": "An approval allows a step. A handoff is confirmed by whoever goes on with the work, within the hour.",
  "fields": { "subject": { "must": true }, "missing": { "type": "list", "about": "what is known to be open" } },
  "rules": { "due": "1h", "tells": "all" },
  "cases": [ { "say": "a yes closes it", "facts": { "readers": 1, "replies": [ { "choice": "yes" } ] }, "then": { "closes": true, "result.yes": true } } ] }
```

    swarm type show message/approval
    swarm type try handoff.json                    # replay if this board provides history
    swarm type add handoff.json --zone core        # look for valid or proposed
    swarm send core:handoff "@owner The parser is yours." --set subject=T12 --set missing=docs,windows
    swarm type drop message/core:handoff "we use the relay"     # no new ones; open ones go on

- Write `differs` as a comparison with the nearest type. It decides whether others pick the right one.
- A type is only ever stricter than its base: smaller ranges, a shorter `due`, fewer rounds, a higher right. `"due": "1h"` is preset and limit; `"due": { "value": "1h" }` only a preset.
- Fields are `text number flag time span list one count ref address`, with `must value min max choices of match each kinds fixed about zh`.
- Conditions speak of facts: `count(replies.choice, 'no') > 0`, `subject.state == 'done'`, `now >= due - 10min`. Unknown is never true. An empty field is `none`: `blocked != none`.
- Give at least three cases: it holds, it doesn't yet, and the one you are afraid of. For a loop, always the first round.
- If a type starts commands (`setup`, `done`), whoever leads the zone has to agree, and so does each person whose machine runs it.
- It needs a fact that doesn't exist, or should *do* something afterwards? Then a type is the wrong tool: write to @lead.

# It hangs

    swarm why M58        # the rule, the values, who is missing, the latest end
    swarm why T12

If a value is unknown, get it: run the check, ask the one who is missing. Don't change the rule to make it pass.
