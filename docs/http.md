# HTTP

<!-- Generated from the installed command table for 0.1.0-rc.3. Run node tools/docs.mjs --installed to refresh. -->

Protocol `1.1`. Authenticate before each request. Use one stable key per write.

GET /api/table?schema=1 returns the visible commands and schemas. Send the negotiated Swarm-Version header and application/json for calls.

POST /do/NAME accepts an args object and a key for writes. Reuse the key only for the same operation. GET and HEAD do not mark messages read. POST /do submits a batch.

GET /api/stream follows changes. Resume with Last-Event-ID from the last applied update. Treat restricted positions as opaque. On a reset, reload the authorized snapshot.

Use GET or HEAD on /file/REF for a file, and HEAD, PUT or PATCH on /object/DIGEST to stage content.

## `POST /do/address.list` or `GET /api/addresses`

    whom you may write to
    [q]

## `POST /do/agent.adopt`

    continue a conversation of your own on this machine
    <harness> <talk> --zone:zone --role --cwd

## `POST /do/agent.allow`

    allow the exact operation displayed
    <name:agent> --ask! --for=once

## `POST /do/agent.asks` or `GET /api/asks`

    requests for permission on this machine; with --all the last 200, answered ones included
    --all:flag

## `POST /do/agent.back`

    hand the conversation back after terminal exit
    <name:agent> --shift!:int

## `POST /do/agent.close`

    end the session and give open work back
    <names:agent...> --why:text

## `POST /do/agent.find`

    find words in a conversation
    <name:agent> <words...> --last:int=6 --period

## `POST /do/agent.go`

    continue with the same conversation
    <names:agent...> --say:text --more:num

## `POST /do/agent.hold`

    pause the agent and its helpers
    <names:agent...> --why:text --now?

## `POST /do/agent.join`

    add a post, request approval, or approve a pending request
    <agent:agent> <post:post> [why:text...] --ends:time --approve:text

## `POST /do/agent.leave`

    leave a post (draining bound tasks unless --now) or decline/withdraw a pending request
    <agent:agent> <post:post> [why:text...] --now? --decline:text

## `POST /do/agent.list` or `GET /api/sessions`

    one line for each visible session
    --zone:zone --machine:machine --role --state --harness --mine? --all? --limit:int --page --period --from:int --to:int --kind --open? --cluster --before --model --task:task --outside?

## `POST /do/agent.move`

    move a post to a new zone/role; drains bound work by default, or use --now or --with
    <agent:agent> <post:post> [why:text...] --from:post --now? --with:task

## `POST /do/agent.posts` or `GET /api/posts`

    active or historical posts of an agent, lineage, zone or role
    [agent:agent] --zone:zone --role --ended? --lineage?

## `POST /do/agent.record` or `GET /api/record`

    visible lineage track record grouped by assignment zone and role
    <agent:agent> --zone:zone --since:time

## `POST /do/agent.refuse`

    refuse this operation
    <name:agent> [why:text...] --ask!

## `POST /do/agent.register`

    register the gated process of a local terminal
    <name:agent> --shift!:int --pid!:int --pgid!:int --born!:int

## `POST /do/agent.resume`

    reopen a closed conversation
    <name:agent> [text:text...]

## `POST /do/agent.said` or `GET /api/said`

    visible words and steps
    <id:agent> --since:time --limit:int=200 --page

## `POST /do/agent.set`

    apply model or trust at the next turn
    <name:agent> --model --effort --trust --harness

## `POST /do/agent.show` or `GET /api/session`

    one session and its current work
    <id:agent> --period

## `POST /do/agent.start`

    ask an agent to work on a task
    [text:text...] --role --zone:zone --task:task --model --harness --class --trust --name --title:text --after:agent --wait?

## `POST /do/agent.visit`

    use the native interface
    <name:agent> --now?

## `POST /do/alert.add`

    adds a figure rule that notifies recipients or holds new work
    <rule:rule> --zone:zone --tell:address, --then:(tell,hold)=tell --why:text

## `POST /do/alert.drop`

    removes an alert and releases only its own hold
    <id:int> [why:text...]

## `POST /do/alert.list` or `GET /api/alerts`

    active figure alerts visible to the caller
    FILTERS

## `POST /do/answer`

    answers a message, votes, approves or adds a part to a relay
    <n:message> [text:text...] --choice --done? --set* --file:file* --history:json

## `POST /do/ask`

    asks something you need; wakes the readers and stays open until it is answered
    <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --need --option:text* --recommend --because:text --propose:text --due:time --at:time --when:rule --every:span --until:rule --most:int --replaces:message --history:json

## `POST /do/away.off`

    ends an active away delegation early

## `POST /do/away.on`

    delegates eligible notices to a deputy while away
    --ends!:time --to!:person --may:(decide,review,allow),

## `POST /do/away.seen`

    acknowledges the away summary up to its returned watermark
    <to:text>

## `POST /do/away.show` or `GET /api/away`

    visible changes since the last acknowledged summary with an opaque watermark
    --since:time

## `POST /do/bell.set`

    configures notification level, quiet hours, language, preview and push endpoint
    --calls:(all,urgent,none) --quiet:text --language:(en,zh) --words:(yes,no) --after:int --end:end --push:json --timezone:text

## `POST /do/bell.show` or `GET /api/bell`

    his devices and hours

## `POST /do/chapter.close`

    close finished work and its history; preview with --dry, carry entries with --keep
    <name:text...> --zone:zone, --request:task --keep, --base:local

## `POST /do/chapter.list` or `GET /api/periods`

    archived chapters projected through the caller's visible window
    --limit:int --page

## `POST /do/chapter.reopen`

    restore a chapter without overwriting entries created since it closed
    <name:text...>

## `POST /do/check.add`

    Record a new check for review
    <condition:text...> --zone!:zone --covers:text, --code:text, --when:(land,behind,ask)=land --every:span --awaits:task

## `POST /do/check.allow`

    Approve the reviewed check definitions
    <id:check...>

## `POST /do/check.drop`

    Retire a check and record why
    <id:check> <why:text...>

## `POST /do/check.judge`

    Record a verdict on an invited condition
    <what:task|proof> <name:text> <result:(pass,fail,unknown)> <text:text...> --value:num --saw:text* --show:text --file:local*

## `POST /do/check.judges` or `GET /api/judges`

    Compare recorded judgements
    FILTERS

## `POST /do/check.list` or `GET /api/checks`

    List recorded checks
    FILTERS --task:task --state

## `POST /do/check.run`

    Judge a check, task or document
    <what:check|task|file...> --with:file --on:resource --again?

## `POST /do/check.set`

    Propose a new version without disabling the current check
    <id:check> --command:text --covers:text, --code:text, --when:(land,behind,ask) --every:span --awaits:task

## `POST /do/check.show` or `GET /api/check`

    Inspect one check
    <id:check> --faults?

## `POST /do/check.try`

    Try planted faults or judge a rubric's examples
    <what:check|file> --faults:int=10 --times:int=20

## `POST /do/condition.add`

    ask for one more condition
    <id:task> <condition:text...>

## `POST /do/condition.drop`

    remove a condition with a reason
    <id:task> <name:text> <why:text...>

## `POST /do/decide`

    settles something for your zone and sends the decision
    <text:text> [why:text...] --zone:zone --to:address, --task:task --replaces:file --all? --urgent?

## `POST /do/demo.clock`

    advance or rewind a demo board's clock without tripping live idle alarms (SWARM_DEMO=1)
    <by> --jump:flag

## `POST /do/dispatch.show` or `GET /api/choice`

    explain offers and waiting work
    [id:task]

## `POST /do/drill.skill`

    Try five paired tasks with and without a bundled skill in an isolated swarm
    <name> --model --harness --spend? --budget:num

## `POST /do/enter`

    register this existing conversation
    --role=build --zone:zone --name --title:text --harness --talk --pid:int --born:int

## `POST /do/env.clear`

    clear unused package caches on this machine
    --older:span

## `POST /do/env.show` or `GET /api/places`

    Show local environment caches
    --on:resource

## `POST /do/env.try`

    compare two fresh setup manifests
    <id:type> --zone:zone --on:resource

## `POST /do/erase`

    Preview and erase one text; a whole zone requires administration
    <what:message|file|task|trouble|agent|zone> <why:text...> --yes?

## `POST /do/erase.status` or `GET /api/wipes`

    List erasures still waiting for local cleanup or a peer

## `POST /do/extension.add`

    inspects or confirms an external program extension by folder digest
    <folder:text> --digest:text

## `POST /do/extension.drop`

    removes a confirmed external program extension and its commands
    <name:text>

## `POST /do/extension.list` or `GET /api/extensions`

    every module, its state and what it failed on
    --state:(works,stuck,rests)

## `POST /do/extension.off`

    lets a module or one step of it rest
    <step:text> <why:text...>

## `POST /do/extension.on`

    lets a module work again and do what it missed
    <step:text>

## `POST /do/extension.show` or `GET /api/extension`

    one module: tables, steps and jobs
    <name:text>

## `POST /do/file.accept`

    accept a version that waits beside the head
    <what:file> [why:text...] --share:int

## `POST /do/file.decline`

    decline or withdraw a proposed version
    <what:file> <why:text...>

## `POST /do/file.drop`

    remove an entry from current lists and kits
    <what:file> <why:text...> --anyway?

## `POST /do/file.follow`

    combine changes to an entry or folder in one notice
    <what:place> --wake? --stop?

## `POST /do/file.list` or `GET /api/artifacts`

    list the newest entries and waiting proposals
    [where:place] FILTERS --task:task --agent:agent --beside? --stale? --dropped?

## `POST /do/file.log` or `GET /api/versions`

    show the versions of an entry
    <what:file>

## `POST /do/file.release`

    release clean text to a different boundary after personal review
    <what:file> --to!:place <why:text...>

## `POST /do/file.set`

    move an entry or record its scope, owner and last review
    <what:file> --to:place --title:text --type:type --name:text --owner:address --covers:text* --due:time --checked:text

## `POST /do/file.undo`

    undo one author's changes without reversing later work
    <who:agent> --since!:time --zone:zone

## `POST /do/find` or `GET /api/search`

    find tasks, messages, files and sessions by their words or number
    <words:text...> FILTERS --of:(file,task,message,agent)

## `POST /do/forward`

    hands a message on to somebody else as well; not a vote
    <n:message> <to:address> [why:text...]

## `POST /do/guard.check`

    Check text without recording a screening or opening a case
    <words:text...> --from:(own,member,outside)=own

## `POST /do/guard.compare` or `GET /api/guard.compare`

    Show the changes found by a rule trial
    <set:int>

## `POST /do/guard.drop`

    Discard a held item or the reviewed group
    <id:case> <why:text...> --one? --review

## `POST /do/guard.fine`

    Mark sampled messages as safe
    <id:thing...>

## `POST /do/guard.free`

    Stop holding new messages from this sender
    <who:source> <why:text...>

## `POST /do/guard.hold`

    Hold future messages and pause plans from this sender
    <who:source> <why:text...> --ends:time

## `POST /do/guard.holds` or `GET /api/guard.holds`

    List sources currently held by the guard
    FILTERS

## `POST /do/guard.list` or `GET /api/guard.cases`

    List cases visible to you, most urgent first
    FILTERS --state:(held,passed,dropped,expired,all)=held

## `POST /do/guard.miss`

    Report a released text that should have been held
    <id:thing> <why:text...>

## `POST /do/guard.pass`

    Release one reviewed item or an identical group
    <id:case> [why:text...] --one? --review

## `POST /do/guard.recall`

    Preview a recall or confirm the exact list already reviewed
    <id:thing> <why:text...> --since:time --yes? --review

## `POST /do/guard.recalls` or `GET /api/guard.recalls`

    List guard recalls and their steps
    FILTERS

## `POST /do/guard.rules` or `GET /api/guard.rules`

    List the rules and how often their holds were right
    --set:int

## `POST /do/guard.sample` or `GET /api/guard.sample`

    Sample released items near the decision threshold and elsewhere
    FILTERS

## `POST /do/guard.show` or `GET /api/guard.case`

    Show one masked case, earlier decisions and its review key
    <id:case>

## `POST /do/guard.trace` or `GET /api/guard.trace`

    Show who read a text and what they did afterwards
    <id:thing> --until:time

## `POST /do/guard.try`

    Compare a proposed rule set with the active one without changing any case
    [file:local] --set:int --limit:int=10000

## `POST /do/guard.use`

    Activate a reviewed rule set after checking its trial again
    <set:int> <why:text...> --anyway?

## `POST /do/halt`

    halts or lifts a halt on a zone, person, task, agent or the whole swarm
    [what:zone|person|task|agent] --why:text --now? --ends:time --off? --id:int

## `POST /do/halt.list` or `GET /api/halts`

    what stands still, since when, by whom, and which machines have confirmed

## `POST /do/harness.add`

    add a local ACP description
    <file:local>

## `POST /do/harness.check`

    inspect available harnesses without using a model
    [id]

## `POST /do/harness.drop`

    forget an added harness
    <id>

## `POST /do/harness.list` or `GET /api/harnesses`

    harness capabilities and trial status
    --all?

## `POST /do/harness.set`

    set the use and limits of a harness
    <id> --use --path --dir --most:int --trust --home

## `POST /do/harness.try`

    check startup or run the 7-step model trial with --model and --spend
    <id> --model --kit? --spend?

## `POST /do/history.changes` or `GET /api/history.changes`

    read committed history since a position
    --cursor:text --limit:int --board:text --after:text*

## `POST /do/history.context` or `GET /api/history.context`

    preview shared input for an assignment
    --task:text --budget:int --stream:text --board:text --after:text*

## `POST /do/history.disable`

    pause shared task history

## `POST /do/history.enable`

    start retaining shared task history

## `POST /do/history.get` or `GET /api/history.get`

    retrieve an entry or pinned object version
    --ref:text --version:text --board:text --after:text*

## `POST /do/history.input`

    record evidence from a trusted local input adapter
    <manifest:json>

## `POST /do/history.list` or `GET /api/history.list`

    page through a fixed history snapshot
    --zone:zone --task:text --actor:text --kind:text --ref:text --thread:int --at:text --page:text --limit:int --board:text --after:text*

## `POST /do/history.publish`

    share a task result or failure summary with its evidence
    <task:task> <text:text...> --kind:(result,failure,progress)=result --history:json

## `POST /do/history.receipt` or `GET /api/history.receipt`

    locate the commit of a previous submission
    --key:text --board:text --after:text*

## `POST /do/history.slice` or `GET /api/history.slice`

    trace the evidence behind a contribution
    --ref:text --board:text --after:text*

## `POST /do/history.snapshot` or `GET /api/history.snapshot`

    current visible objects and their shared history position
    --zone:zone --task:text --actor:text --kind:text --ref:text --thread:int --board:text --after:text*

## `POST /do/history.status` or `GET /api/history.status`

    show shared session identity and retention periods
    --board:text --after:text*

## `POST /do/inbox` or `GET /api/inbox`

    the last messages to you; --open shows unread mail and open questions
    --zone:zone --machine:machine --period --type:text, --since:time --until:time --limit:int --page --cluster:text --outside? --open? --planned? --digest?

## `POST /do/issue.list` or `GET /api/issues`

    List linked issues
    FILTERS --repo --task:task --state:(open,closed)

## `POST /do/key.add`

    verify and store a local service key without printing it
    <provider> --name --url:text --store:(keychain,file)=keychain --unchecked:flag

## `POST /do/key.drop`

    remove one named local key
    <name>

## `POST /do/key.list` or `GET /api/keys`

    names and ages of stored keys, never their values

## `POST /do/kit.allow`

    review or revoke a local executable part
    <part:text> --no? --ticket --confirmed --zone:zone --role:text

## `POST /do/kit.show` or `GET /api/kit`

    show a session's kit with its sources and restrictions
    [agent:agent] --zone:zone --role:text --task:task --part:text --why? --behind?

## `POST /do/landing.list` or `GET /api/landings`

    List landing batches
    FILTERS --repo --state:(joining,gating,checking,isolating,moving,pushing,landed,split,failed,superseded)

## `POST /do/landing.show` or `GET /api/landing`

    Show the verified commits in a landing
    <id:int>

## `POST /do/lead.mode`

    Choose a named lead, an election, or turns at regular hours
    <how:(named,elected,turns)> --hours:int --to:text

## `POST /do/lead.pass`

    Hand the lead to a hub that has caught up
    <hub>

## `POST /do/lead.show`

    Show the lead, term, voters and waiting decisions

## `POST /do/lead.take`

    review the missing voters, then confirm a disaster takeover on this full copy
    --confirm:text

## `POST /do/lead.vote`

    Give one caught-up machine a vote or take it away
    <hub> --off?

## `POST /do/lease.list` or `GET /api/leases`

    show current and settled leases
    FILTERS --task:task --on --state

## `POST /do/leave`

    leave without ending the external conversation
    [text:text...]

## `POST /do/link.add`

    Pair over SSH or use the other hub's code and address for TLS
    <host:text> --at:text --remote:text --node? --witness?

## `POST /do/link.check`

    Check peer clocks, versions and tables at the same cut
    [hub]

## `POST /do/link.cut`

    Confirm and close a machine at its last verified position
    <hub> --gone? --lost? --confirm:text

## `POST /do/link.init`

    Set up a named hub and print its pairing code
    <name:text> --port:int --bind:text --lead:text --witness?

## `POST /do/link.rename`

    give a copied machine its own name and pairing key
    <name:text>

## `POST /do/link.show` or `GET /api/machines`

    Show paired machines, clocks and progress

## `POST /do/log.list` or `GET /api/log`

    what happened, newest first
    FILTERS --kind --level --class --code --ref:text --trace:text --trouble:trouble --by --words:text

## `POST /do/log.note`

    records something worth knowing later
    <text:text...> --level:(fact,notice,warning)=notice --ref:text --zone:zone

## `POST /do/log.show` or `GET /api/event`

    one event and its evidence
    <seq:text>

## `POST /do/log.trace` or `GET /api/trace`

    follow one wish from request to landing
    <ref:text> --steps?

## `POST /do/me` or `GET /api/me`

    your current identity, task, checkout and what waits

## `POST /do/member.access` or `GET /api/access`

    Access changes visible to the administrator
    FILTERS

## `POST /do/member.allow`

    Confirm a waiting device by its six-digit code
    <who:person|end> <code>

## `POST /do/member.budget`

    View, set or clear your own daily spending limit
    [amount:text] --off?

## `POST /do/member.cut`

    Cut a device or, with server-wide authority, a person; the person sees the reason
    <who:person|end> [why:text...]

## `POST /do/member.deny`

    Withdraw grants and show any remaining inherited right
    <person:person> --zone:zone* --all?

## `POST /do/member.grant`

    Set a right on each named zone
    <person:person> <right> --zone:zone* --all? --ends:time

## `POST /do/member.hand`

    Inspect open work or hand it to another person
    <person:person> --to:person --zone:zone

## `POST /do/member.invite`

    Invite a new member or another device of your own
    <name> --zone:zone* --right:(see,say,work,lead,admin)=work --all? --ends:time=2d --confirm? --title:text

## `POST /do/member.invites` or `GET /api/invites`

    List open invitations without the sign-in codes
    FILTERS

## `POST /do/member.list` or `GET /api/people`

    List people sharing a zone you can see
    FILTERS

## `POST /do/member.request`

    Ask an administrator for access to a visible zone
    <right> --zone!:zone

## `POST /do/member.show` or `GET /api/person`

    Show a person and their visible grants and devices
    <id:person>

## `POST /do/member.who` or `GET /api/who`

    Who can see this (and, for administrators, who granted access)
    <what:zone|file|task>

## `POST /do/message.list` or `GET /api/messages`

    messages, newest first
    --zone:zone --machine:machine --period --type:text, --since:time --until:time --limit:int --page --cluster:text --outside? --state:(held,planned,open,done,dropped) --agent:agent --reader --thread:message --task:task --open?

## `POST /do/message.show` or `GET /api/message`

    one message, its readers and replies
    <n:message>

## `POST /do/miss.list` or `GET /api/misses`

    Commands people guessed and the next successful command
    FILTERS --code:(usage,unknown,content) --skill:text

## `POST /do/model.list` or `GET /api/offers`

    available model offers
    --role --class --harness

## `POST /do/module.list` or `GET /api/modules`

    progress of each module and request
    FILTERS

## `POST /do/need`

    opens or updates a notice asking a person to decide, act or read
    <form:(decide,act,read)> <title:text...> --type:type --why:text --option:text* --recommend --because:text --propose:text --silence=wait --due:time --for:task, --about:task|file|agent|run|zone* --to:person, --file:file* --link:text --steps:local --parts:json --detail:text --urgent:text --again:text --update:notice --zone:zone

## `POST /do/next`

    wait for up to three ready pieces in your zone; task take claims one
    --timeout:int=540

## `POST /do/note`

    one line on what you are doing now; it stands beside your name on the board
    <text:text...> --zone:zone

## `POST /do/notice.back`

    sends a follow-up question back to the asker and waits for more detail
    <id:notice> <question:text...>

## `POST /do/notice.drop`

    withdraws a notice that is no longer needed
    <id:notice> <why:text...>

## `POST /do/notice.figures` or `GET /api/asking`

    asking quality figures and S134 signals
    FILTERS --by:(type,zone,asker,day)

## `POST /do/notice.follow`

    sends more words after a decision without changing the answer
    <id:notice> <text:text...>

## `POST /do/notice.later`

    defers a notice until the stated time without closing it
    <id:notice> <when:time>

## `POST /do/notice.list` or `GET /api/notices`

    what waits, the most pressing first, then what is settled
    FILTERS --state --form, --mine?

## `POST /do/notice.notyou`

    disputes a terminal answer, halts gaining agents and opens an access trouble
    <id:notice>

## `POST /do/notice.pass`

    passes a notice to another person, or one level up without a name
    <id:notice> [to:person] --why:text

## `POST /do/notice.seen`

    records that these notices were displayed on this device
    <ids:notice...>

## `POST /do/notice.show` or `GET /api/notice`

    one notice with its steps, talk, answers and trail
    <id:notice>

## `POST /do/notice.step`

    records progress through a numbered action without performing it
    <id:notice> <step:int> --checked?

## `POST /do/notice.undo`

    cancels a queued answer during its undo window
    <id:notice>

## `POST /do/open`

    Open the board with a one-time link
    [what] --phone? --svg? --browser?=true

## `POST /do/order`

    creates a request with numbered requirement points, or adds points to one
    <text:text...> --zone:zone --task:task --file:file* --request:task --look? --budget:text --due:time --key:text

## `POST /do/page.boot` or `GET /api/boot`

    a bounded snapshot of this window and its stream position
    --zone:zone --machine:machine --period --after --before:int

## `POST /do/page.counts` or `GET /api/counts`

    totals by state for a window and an hourly breakdown of finished tasks
    --zone:zone --machine:machine --period

## `POST /do/page.names` or `GET /api/names`

    title and state of everything that a page speaks of, 200 at most
    --refs:text

## `POST /do/page.parts` or `GET /api/pyramid`

    how many rows of a list lie in each zone, by kind, state and machine
    --of:(tasks,messages,files,sessions,log,troubles,runs) --zone:zone --machine:machine --period --state --kind --class --level:int --cluster --tag --from:int --to:int

## `POST /do/passkey.begin`

    Ask for a one-use passkey confirmation on the signed-in page
    <id:notice> <operation:json>

## `POST /do/permit.drop`

    revoke a permission
    <id:int>

## `POST /do/permit.list` or `GET /api/permits`

    permissions on this machine
    --zone:zone

## `POST /do/plan.check` or `GET /api/plan`

    what is wrong with a book, what it would change, what it may take
    <book:local> --request:task

## `POST /do/plan.load`

    apply a task book or the difference from its active version
    <book:local> --request:task --base:int

## `POST /do/point.add`

    adds a finer sub-point under an existing point, by the assigned planner
    <request:task> <under:text> <words:text...>

## `POST /do/point.drop`

    strikes a requirement point with a reason against its expected version
    <request:task> <n:text> <why:text...> --base!:int

## `POST /do/point.list` or `GET /api/points`

    the points of a request with results
    <id:task> --state,

## `POST /do/point.mark`

    marks a point's disposition (proposed by work, binding by orderer)
    <request:task> <n:text> <mark:(later,already,no,same,note,impossible,none)> [why:text...] --instead:text --same:text --base!:int

## `POST /do/point.reopen`

    sends a completed requirement point back with updated wording
    <request:task> <n:text> <words:text...> --base!:int

## `POST /do/point.set`

    rewrites the wording of a requirement point against its expected version
    <request:task> <n:text> <words:text...> --base!:int

## `POST /do/prefer.add`

    choose who may work on matching tasks
    <when:rule> --only:text --first:text --never:text --why!:text --anyway? --zone:zone --ends:time

## `POST /do/prefer.drop`

    remove a preference
    <id:int>

## `POST /do/prefer.list` or `GET /api/preferences`

    rules for choosing who does what
    FILTERS

## `POST /do/price.list` or `GET /api/prices`

    effective dates and sources; unknown prices first for visible models
    --model:text

## `POST /do/price.set`

    sets each price in USD per million tokens starting on the given day
    <model:text> --input!:num --read!:num --write!:num --output!:num --since!:time [why:text...]

## `POST /do/program.add`

    Give a script or bot an identity of its own
    <name> --zone!:zone, --right:(see,say,work)=say --ends:time=90d --token? --title:text

## `POST /do/program.drop`

    End a program, its door and its token
    <name:agent> [why:text...]

## `POST /do/program.list` or `GET /api/programs`

    Your programs, their permissions and expiry
    --all?

## `POST /do/program.set`

    Change a program's zones or deadline, or rotate its token
    <name:agent> --zone:zone, --right:(see,say,work) --ends:time --token?

## `POST /do/proof.list` or `GET /api/proofs`

    List proofs
    FILTERS --about --state

## `POST /do/proof.show` or `GET /api/proof`

    Inspect a proof and its verdicts
    <what:task|proof>

## `POST /do/public.off`

    Close the member entrance and all of its connections

## `POST /do/public.on`

    Open the member entrance here; browser access is opt-in
    <url> --port:int --bind=127.0.0.1 --pages? --guests? --from-header --ends:time

## `POST /do/public.show` or `GET /api/public`

    Show this installation's entrance and expiry

## `POST /do/pull.list` or `GET /api/pulls`

    List linked pull requests
    FILTERS --repo --task:task --state:(draft,open,merged,closed)

## `POST /do/read` or `GET /api/artifact`

    read a version, compare edits or select a section
    <what:file...> --part:text --diff:int --merge:int --to:local --period:text

## `POST /do/repo.free`

    resume a healthy landing queue
    <zone:zone> --repo

## `POST /do/repo.get`

    export a standalone copy into a new folder
    <id:task> <folder:local>

## `POST /do/repo.hold`

    freeze this repository's landing queue
    <zone:zone> --repo <why:text...>

## `POST /do/repo.issue`

    link an issue to a task, or import an issue
    [n:int] --zone:zone --repo --task:task --title:text

## `POST /do/repo.land`

    requeue a task for mandatory checks
    <id:task> <why:text...>

## `POST /do/repo.pull`

    open or update a pull request
    <id:task> --draft? --title:text

## `POST /do/repo.revert`

    submit a checked reversal of a landed task
    <id:task> <why:text...>

## `POST /do/repo.set`

    bind a zone to a local Git repository and its landing policy
    <zone:zone> --name --path:local --subpath --base --into --remote --protected? --on:resource* --pulls:(none,draft,open)=none --merge:(merge,squash,rebase)=merge --before:rule --batch:int=8 --land-minutes:int=10 --author:(person,agent)=person --coauthor? --show-model? --sign --hook-secret --submodules? --lfs? --bisect:check --detection:num --probes:int --auto-revert?

## `POST /do/repo.show` or `GET /api/repos`

    Show the configured repository and branches
    --zone:zone --repo

## `POST /do/resource.add`

    count a limited resource
    <name:text> --type:type=thing --jobs:int=1 --has:text, --zone:zone

## `POST /do/resource.drop`

    remove an unused counted resource
    <id:resource>

## `POST /do/resource.list` or `GET /api/resources`

    lists the resources you can use
    --zone:zone --machine:machine --period --type:text --since:time --until:time --limit:int --page --cluster:text --outside? --person:person --free?

## `POST /do/resource.off`

    drain a resource before planned maintenance
    <id:resource> --at:time --for:span --now? [why:text...]

## `POST /do/resource.on`

    take new work again
    <id:resource>

## `POST /do/resource.set`

    limits what the swarm may take of a resource
    <id:resource> --most:text --keep:text --same:resource

## `POST /do/resource.show` or `GET /api/resource`

    shows capacity, limits and recent load
    <id:resource>

## `POST /do/run`

    Run a command with the declared limits
    <command:text...> --zone:zone --task:task --label:text --env:type --on:resource --cores:num=1 --memory:num=2 --minutes:num=10 --read:type=tests --keep?

## `POST /do/run.list` or `GET /api/runs`

    List command runs and their results
    FILTERS --task:task --state

## `POST /do/run.show` or `GET /api/run`

    Read one run and a bounded log excerpt
    <id:run> --log? --tail:int --from:int

## `POST /do/run.stop`

    stop a waiting or running command
    <id:run> <why:text...>

## `POST /do/say`

    tells something that can wait; wakes nobody
    <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent? --history:json

## `POST /do/secret.allow`

    Allow a specific use of a secret on its owner's machine
    <name> --zone!:zone* --for! --ends:time

## `POST /do/secret.deny`

    Withdraw permission to use a secret on this machine
    <name>

## `POST /do/secret.list` or `GET /api/secrets`

    List approved uses and expiry times without showing values

## `POST /do/seen`

    mark messages handed or read on this device
    <ids:message...> --handed?

## `POST /do/send`

    sends a message of any type; swarm type list shows them
    <type:type> <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --set* --data:json --recommend --because:text --propose:text --due:time --wait:span --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent? --history:json

## `POST /do/server.backup`

    creates and trial-verifies a consistent backup right now
    --why:text=hand

## `POST /do/server.backups` or `GET /api/backups`

    lists verified local backups with sizes, dates and sync status

## `POST /do/server.check`

    checks database integrity in a child process
    --full?

## `POST /do/server.drill`

    Run monthly fault drills on a disposable example or turn them off
    --on:flag --now:flag

## `POST /do/server.export`

    exports an open-format archive to a fresh local directory
    <directory:local> --yes?

## `POST /do/server.fetch`

    imports one item from a verified backup as a new entry
    <backup:local> <ref>

## `POST /do/server.handoff`

    Review shared zones, tasks and announcements; confirm the digest to pack them
    <directory:local> --confirm:text

## `POST /do/server.inherit`

    Take over approved zones and history on a fresh installation
    <directory:local> <digest>

## `POST /do/server.key`

    rotates server TLS identity with confirmed dual-pin overlap
    --next? --cutover? --now? --disconnect?

## `POST /do/server.move`

    migrates zones and leadership step-by-step to a paired peer hub
    <hub:end>

## `POST /do/server.rest`

    switches rest mode on or off and resets crashes on --off
    --on? --off?

## `POST /do/server.retire`

    notify connected machines and permanently retire this server after export
    --yes?

## `POST /do/server.show` or `GET /api/health`

    shows cached server health, memory, disk, WAL, backups and probes

## `POST /do/set`

    Change a setting here or for a zone; omit the value to reset it
    <name> [value:text...] --zone:zone

## `POST /do/setting.list` or `GET /api/settings`

    Settings, their current value and preset
    [words:text...]

## `POST /do/settle`

    answers an open notice (interactive terminal or browser), or amends with --instead
    <id:notice> [answer:text...] --yours? --notmine? --point:text* --keep:(exact,alike) --in:zone|task|machine --most:int --ends:time --rev:int --instead?

## `POST /do/share.add`

    lend a local resource within a limit
    <id:resource> <whom:address> --most!:text --hours:text --ends:time --yes?

## `POST /do/share.drop`

    stop lending
    <id:resource> <whom:address> --now?

## `POST /do/share.list` or `GET /api/shares`

    what is lent and what remains
    FILTERS

## `POST /do/skill.list` or `GET /api/skills`

    show current skills and their observed results
    FILTERS

## `POST /do/sky.replay` or `GET /api/replay`

    what happened between two moments: the record behind the picture of the Overview
    --zone:zone --machine:machine --period --since:time --until:time --part:(message,event)

## `POST /do/standing.drop`

    lifts a standing answer rule so future notices ask again
    <id:int>

## `POST /do/standing.list` or `GET /api/standing`

    his standing answers with their use

## `POST /do/state` or `GET /api/state`

    Work, people, machines and decisions in this window
    --zone:zone --machine:machine

## `POST /do/stats.check`

    compares retained hours with original rows and repairs complete differences
    --since:time --until:time

## `POST /do/stats.close`

    verifies and closes a month, writes scoped reports, strips aged detail
    <month:text>

## `POST /do/stats.mark`

    records a visible change mark for before-and-after comparisons
    <title:text...> --zone:zone --at:time

## `POST /do/stats.show` or `GET /api/figures`

    figures of a zone, a module or a span, with what they rest on
    [names:text...] FILTERS --module:task --tag:type --model:text --role:type --session:agent --task:task --class:text --code:text --thing:text --check:text --person:text --author:text --cut:int --hours:int --last:int --from:int --to:int --span:span --tab --by:(zone,module,type,tag,size,class,model,harness,role,person,account,machine,check,rule,origin,cause,version,system,how,code,thing,level,by,kind,task,session,all) --step:(auto,quarter,hour,day,week)=auto --tz:text --mark:int

## `POST /do/talk.find` or `GET /api/talks`

    find a conversation by its words
    [words:text...] --agent:agent --harness:text --machine:machine --since:time --limit:int=8

## `POST /do/talk.list` or `GET /api/recentTalks`

    list the newest conversations
    [words:text...] --agent:agent --harness:text --machine:machine --since:time --limit:int=8

## `POST /do/talk.read` or `GET /api/recording`

    read an authorized conversation on the machine that keeps it
    <id:text> --page:text --limit:int=20

## `POST /do/task.accept`

    record an exception without overriding a person or a landing check
    <id:task> <why:text...>

## `POST /do/task.add`

    adds one task: new work, a fault, a second thought
    <title:text...> --zone!:zone --type:type --tags:type, --done:text* --set:text* --line:text* --parent:task --history:json

## `POST /do/task.chain` or `GET /api/chain`

    all that comes before and after a task
    <id:task>

## `POST /do/task.drop`

    it will not be done
    <id:task> <why:text...> --defer?

## `POST /do/task.fail`

    your verdict as its tester: what is wrong, how you saw it, what you expected
    <id:task> <text:text...> --file:local* --history:json

## `POST /do/task.free`

    resume a paused task or start a new round after a failed check
    <id:task>

## `POST /do/task.give`

    pass a task and its pack to another session
    <id:task> <to:agent>

## `POST /do/task.graph` or `GET /api/graph`

    what can begin, what holds most up, the longest chain
    FILTERS

## `POST /do/task.hand`

    hand in committed work for verification
    <id:task> [note:text...] --commit:text --file:local* --learned:text --used:file* --wrong:file* --history:json

## `POST /do/task.hold`

    pause the task until it is freed
    <id:task> [why:text...]

## `POST /do/task.list` or `GET /api/tasks`

    tasks, the most pressing first
    FILTERS --state:text, --tag:type --module:task --chain:task --owner:agent --mine? --all?

## `POST /do/task.pass`

    your verdict as its tester: it does what it has to; say what you ran
    <id:task> <text:text...> --file:local* --saw:text* --history:json

## `POST /do/task.reopen`

    return finished work to the queue and tell its author why
    <id:task> <why:text...>

## `POST /do/task.set`

    changes lines of a task, written as in the book
    <id:task> --line:text* --set:text* --remove:text,

## `POST /do/task.show` or `GET /api/task`

    the current round and outstanding conditions; --rounds all for the full sheet and history
    <id:task> --period --rounds:text

## `POST /do/task.split`

    split your work from a task book and keep the first ready part or --keep ID
    <id:task> <book:local> --keep:text

## `POST /do/task.take`

    take a ready task and its whole pack
    <id:task> --history:json

## `POST /do/telemetry.off`

    turns off daily telemetry and discards pending sends and unsent counts

## `POST /do/telemetry.on`

    enables daily anonymous telemetry for the swarm; requires personal proof

## `POST /do/telemetry.show` or `GET /api/telemetry`

    shows telemetry status, exact frozen next report if any, and recent outcomes

## `POST /do/thread` or `GET /api/thread`

    a whole discussion, by the number of any message in it
    <n:message> --period

## `POST /do/translate`

    queue only the task titles that have no Chinese title in this chapter
    <period>

## `POST /do/trouble.add`

    reports a fault that the hub cannot observe directly
    <what:text...> --thing:text --class:(machine,network,allowance,provider,refusal,hang,crash,test,repository,hub,data,access) --zone:zone --task:task --urgent?

## `POST /do/trouble.close`

    closes a trouble as left or false alarm
    <id:trouble> <why:text...> --false?

## `POST /do/trouble.fix`

    submits a remedy with its independent proof run
    <id:trouble> <how:text...> --run:run --patch:local

## `POST /do/trouble.join`

    marks one trouble as standing behind another
    <id:trouble> <cause:trouble> [why:text...]

## `POST /do/trouble.list` or `GET /api/troubles`

    open troubles, those needing a person first
    FILTERS --class --state --thing:text --all?

## `POST /do/trouble.note`

    adds a finding to a trouble
    <id:trouble> <text:text...>

## `POST /do/trouble.part`

    detaches a trouble so it stands on its own
    <id:trouble> [why:text...]

## `POST /do/trouble.quiet`

    announces a maintenance silence for a thing (up to 7 days)
    <thing:text> --ends!:time --zone:zone [why:text...]

## `POST /do/trouble.retry`

    wakes the original retry owner under all limits
    <id:trouble>

## `POST /do/trouble.send`

    previews or confirms sending a scrubbed crash report to the makers
    <id:trouble> --preview --yes?

## `POST /do/trouble.show` or `GET /api/trouble`

    the cause, affected work, evidence and repair steps
    <id:trouble> --log? --rows?

## `POST /do/type.add`

    adds a type or the next version from a file or pack
    <file:local> --zone:zone --prefix --next?

## `POST /do/type.allow`

    reviews or confirms what a type starts on this machine
    <type:type> --no? --ticket --confirmed

## `POST /do/type.drop`

    stops new uses without changing open items
    <type:type> <why:text...>

## `POST /do/type.list` or `GET /api/types`

    lists types and how they differ
    FILTERS [words:text...] --board --all?

## `POST /do/type.show` or `GET /api/type`

    shows the inherited rules, fields and use of one type
    <type:type> --file? --pack?

## `POST /do/type.try`

    plays a candidate over finished items visible to you
    <file:local> --zone:zone --of:type --since:time=30d

## `POST /do/vault.export`

    export the visible version history to a new local folder
    <zone:zone> <to:local>

## `POST /do/vault.import`

    import a checked version history into a vault
    <from:local> --zone!:zone

## `POST /do/vault.list` or `GET /api/shelves`

    list entries and bytes by type
    [zone:zone]

## `POST /do/vault.open`

    open a standalone vault for entries (never an assignment target)
    <id:text> [title:text...] --types:type, --quota:int --old:int --isolated? --home

## `POST /do/vault.set`

    set allowed entry types, storage quota (MB) and thinning age (days) on a vault
    <id:zone> --types:type, --quota:int --old:int

## `POST /do/wait`

    waits for mail or a condition without polling, then prints the result
    --for:rule --timeout:int=540

## `POST /do/why` or `GET /api/why`

    shows visible reasons for a wait or a decision
    <what:message|task|file|check|run|type>

## `POST /do/withdraw`

    takes back what is planned or still open
    <n:message> <why:text...>

## `POST /do/write`

    write a new entry or a version at an address
    <where:place> [source:local|--text|--copy|--back] [why:text...] --text:text --copy:file --back:int --base:int, --type:type --title:text --name:text --zone:zone --task:task --tell:address, --replaces:file --set* --propose? --history:json

## `POST /do/zone.close`

    closes a zone; with --anyway also drops open tasks and closes child zones
    <id:zone> [why:text...] --anyway?

## `POST /do/zone.health` or `GET /api/teamHealth`

    organisational health metrics and signals for a visible zone subtree
    [id:zone]

## `POST /do/zone.list` or `GET /api/zones`

    tree rows with effective limits and visible own/all rollups
    [id:zone] --all? --machine:machine --period

## `POST /do/zone.move`

    Hand a zone to another full copy
    <zone:zone> --home!:text

## `POST /do/zone.open`

    open a zone or a part; --home chooses its hub and --isolated keeps its work private
    <id:text> [title:text...] --zh:text --goal:text --isolated? --keep? --most:int --joins:(near,free,ask)=near --home

## `POST /do/zone.set`

    changes a zone
    <id:zone> --title:text --zh:text --goal:text --most --isolated:flag --keep:flag --joins:(near,free,ask) --chief --retention:json --yes?

## `POST /do/zone.shape`

    export a zone tree without sessions or secrets, or apply a saved shape under --under
    <id:zone> --to:place --apply? --under:zone
