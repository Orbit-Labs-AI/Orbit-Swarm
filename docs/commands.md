# Commands

<!-- Generated from the installed command table for 0.1.0-rc.3. Run node tools/docs.mjs --installed to refresh. -->

Run `swarm help GROUP` for a list or `swarm help COMMAND` for options and examples. Only commands available to your identity appear in live help.

Angle brackets indicate required input, square brackets optional input, and three dots the remaining words. Use `--json` for a machine-readable answer. A signed-in owner can do more than a program or an agent.

Use `--room` to budget text and `--help` for help. Administrative `--as PERSON` applies only to reads. `--once KEY` retries a call without repeating its effect; never supply a secret in a key.

    swarm COMMAND [--json]

    answer ask attach batch completion connect decide doctor down enter find follow forward guide help inbox join keep leave mcp me need next note open order pi read restart say seen send service set settle state thread top translate uninstall up update version wait watch why withdraw write
    address list
    agent adopt allow asks back close find go hold join leave list move posts record refuse register resume said set show start visit
    alert add drop list
    away off on seen show
    bell set show
    chapter close list reopen
    check add allow drop judge judges list run set show try
    condition add drop
    demo clock
    dispatch show
    drill skill
    env clear show try
    erase status
    extension add drop list off on show
    file accept decline drop follow list log release set undo
    guard check compare drop fine free hold holds list miss pass recall recalls rules sample show trace try use
    halt list
    harness add check drop list set try
    history changes context disable enable get input list publish receipt slice snapshot status
    issue list
    key add drop list
    kit allow show
    landing list show
    lead mode pass show take vote
    lease list
    link add check cut init rename show
    log list note show trace
    member access allow budget cut deny grant hand invite invites list request show who
    message list show
    miss list
    model list
    module list
    notice back drop figures follow later list notyou pass seen show step undo
    page boot counts names parts
    passkey begin
    permit drop list
    plan check load
    point add drop list mark reopen set
    prefer add drop list
    price list set
    program add drop list set
    proof list show
    public off on show
    pull list
    repo free get hold issue land pull revert set show
    resource add drop list off on set show
    run list show stop
    secret allow deny list
    server backup backups check drill export fetch handoff inherit key leave move rest retire show
    setting list
    share add drop list
    skill list
    sky replay
    standing drop list
    stats check close mark show
    talk find list read
    task accept add chain drop fail free give graph hand hold list pass reopen set show split take
    telemetry off on show
    trouble add close fix join list note part quiet retry send show
    type add allow drop list show try
    vault export import list open set
    zone close health list move open set shape

    interactive  claude codex pi  (swarm help codex)

    swarm help GROUP   swarm help COMMAND   swarm guide

## `address list`

    swarm address list [q]
    whom you may write to
    Right: see

    swarm address list core
    swarm guide swarm-message

## `agent adopt`

    swarm agent adopt <harness> <talk> --zone:zone --role --cwd
    continue a conversation of your own on this machine
    Right: own
      --zone  Which zone this belongs to
      --role  Which role to use
      --cwd  The working folder
      --dry  Preview without committing

    swarm agent adopt codex prior --zone core
    swarm guide swarm-team

## `agent allow`

    swarm agent allow <name:agent> --ask! --for=once
    allow the exact operation displayed
    Right: own
      --ask  Permission request ID (for example 7:1)
      --for  How long to allow: once, session, or zone
      --dry  Preview without committing

    swarm agent allow ben --ask 7:1
    swarm guide swarm-team

## `agent asks`

    swarm agent asks --all:flag
    requests for permission on this machine; with --all the last 200, answered ones included
    Right: own
      --all  Include answered and expired requests (last 200)

    swarm agent asks
    swarm guide swarm-team

## `agent back`

    swarm agent back <name:agent> --shift!:int
    hand the conversation back after terminal exit
    Right: own
      --shift  Reserved visit

    swarm agent back ben --shift 1
    swarm guide swarm-team

## `agent close`

    swarm agent close <names:agent...> --why:text
    end the session and give open work back
    Right: lead
      --why  Why this change is needed
      --dry  Preview without committing

    swarm agent close ben --why complete
    swarm guide swarm-team

## `agent find`

    swarm agent find <name:agent> <words...> --last:int=6 --period
    find words in a conversation
    Right: work
      --last  Maximum matching lines
      --period  Which chapter to use
      --dry  Preview without committing

    swarm agent find ben parser
    swarm guide swarm-team

## `agent go`

    swarm agent go <names:agent...> --say:text --more:num
    continue with the same conversation
    Right: lead
      --say  What to tell the agent
      --more  Multiplier above 1 to raise the session ceiling (for example 2 doubles it)
      --dry  Preview without committing

    swarm agent go ben --more 2
    swarm guide swarm-team

## `agent hold`

    swarm agent hold <names:agent...> --why:text --now?
    pause the agent and its helpers
    Right: lead
      --why  Why this change is needed
      --now  Act immediately
      --dry  Preview without committing

    swarm agent hold ben --now
    swarm guide swarm-team

## `agent join`

    swarm agent join <agent:agent> <post:post> [why:text...] --ends:time --approve:text
    add a post, request approval, or approve a pending request
    Right: see
      --ends  When this expires
      --approve  Approve this proposal
      --dry  Preview without committing

    swarm agent join me core.parser/verify "two parsers wait" --ends 2h
    swarm guide swarm-team

## `agent leave`

    swarm agent leave <agent:agent> <post:post> [why:text...] --now? --decline:text
    leave a post (draining bound tasks unless --now) or decline/withdraw a pending request
    Right: see
      --now  Act immediately
      --decline  Decline the proposal
      --dry  Preview without committing

    swarm agent leave @ada core.parser/verify "done" --now
    swarm guide swarm-team

## `agent list`

    swarm agent list --zone:zone --machine:machine --role --state --harness --mine? --all? --limit:int --page --period --from:int --to:int --kind --open? --cluster --before --model --task:task --outside?
    one line for each visible session
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --role  Which role to use
      --state  Which states to include
      --harness  Which harness to run
      --mine  Only items assigned to you
      --all  Include ended sessions too
      --limit  How many rows to return
      --page  Continue from the last answer
      --period  Which chapter to use
      --from  Include sessions starting from this timestamp (ms)
      --to  Include sessions up to this timestamp (ms)
      --kind  Filter sessions by role
      --open  Only things still open
      --cluster  Show work in this request or task pack
      --before  Pagination cursor before this session
      --model  Which model to use
      --task  The related task
      --outside  Leave out isolated zones

    swarm agent list
    swarm guide swarm-team

## `agent move`

    swarm agent move <agent:agent> <post:post> [why:text...] --from:post --now? --with:task
    move a post to a new zone/role; drains bound work by default, or use --now or --with
    Right: see
      --from  Current zone/role post to move from
      --now  Act immediately
      --with  Task to carry along to the new post
      --dry  Preview without committing

    swarm agent move @ada docs/docs "parser done" --from core/build
    swarm guide swarm-team

## `agent posts`

    swarm agent posts [agent:agent] --zone:zone --role --ended? --lineage?
    active or historical posts of an agent, lineage, zone or role
    Right: see
      --zone  Which zone this belongs to
      --role  Which role to use
      --ended  Include ended sessions
      --lineage  Include the history of posts

    swarm agent posts @ada
    swarm agent posts --zone core
    swarm guide swarm-team

## `agent record`

    swarm agent record <agent:agent> --zone:zone --since:time
    visible lineage track record grouped by assignment zone and role
    Right: see
      --zone  Which zone this belongs to
      --since  The beginning of the interval

    swarm agent record @ada
    swarm agent record @ada --zone core
    swarm guide swarm-team

## `agent refuse`

    swarm agent refuse <name:agent> [why:text...] --ask!
    refuse this operation
    Right: own
      --ask  Permission request ID to refuse
      --dry  Preview without committing

    swarm agent refuse ben --ask 7:1
    swarm guide swarm-team

## `agent register`

    swarm agent register <name:agent> --shift!:int --pid!:int --pgid!:int --born!:int
    register the gated process of a local terminal
    Right: own
      --shift  Reserved visit
      --pid  Gated process
      --pgid  Dedicated process group
      --born  OS process start identity

    swarm agent register ben --shift 1 --pid 8000 --pgid 8000 --born 1045
    swarm guide swarm-team

## `agent resume`

    swarm agent resume <name:agent> [text:text...]
    reopen a closed conversation
    Right: lead
      --dry  Preview without committing

    swarm agent resume ben
    swarm guide swarm-team

## `agent said`

    swarm agent said <id:agent> --since:time --limit:int=200 --page
    visible words and steps
    Right: work
      --since  The beginning of the interval
      --limit  How many rows to return
      --page  Continue from the last answer

    swarm agent said ben
    swarm guide swarm-team

## `agent set`

    swarm agent set <name:agent> --model --effort --trust --harness
    apply model or trust at the next turn
    Right: lead
      --model  Which model to use
      --effort  How much reasoning to request
      --trust  What this agent may do
      --harness  Which harness to run
      --dry  Preview without committing

    swarm agent set ben --effort high
    swarm guide swarm-team

## `agent show`

    swarm agent show <id:agent> --period
    one session and its current work
    Right: see
      --period  Which chapter to use

    swarm agent show ben
    swarm guide swarm-team

## `agent start`

    swarm agent start [text:text...] --role --zone:zone --task:task --model --harness --class --trust --name --title:text --after:agent --wait?
    ask an agent to work on a task
    Right: work
      --role  Role to use (plan, build, fix, verify, design, docs, research, reader, lead, coord; see swarm type list --board role)
      --zone  Which zone this belongs to
      --task  The related task
      --model  Which model to use
      --harness  Which harness to run
      --class  Work difficulty class for effort sizing (plain, known, open, hard)
      --trust  What this agent may do
      --name  What to call it
      --title  Short title for this session
      --after  Predecessor session to take over from
      --wait  Wait for the agent's first turn to finish

    swarm agent start "Check the parser" --zone core
    swarm guide swarm-team

## `agent visit`

    swarm agent visit <name:agent> --now?
    use the native interface
    Right: own
      --now  Act immediately

    swarm agent visit ben
    swarm guide swarm-team

## `alert add`

    swarm alert add <rule:rule> --zone:zone --tell:address, --then:(tell,hold)=tell --why:text
    adds a figure rule that notifies recipients or holds new work
    Right: lead
      --zone  Which zone this belongs to
      --tell  Who should hear about it
      --then  What to do afterwards
      --why  Why this change is needed
      --dry  Preview without committing

    swarm alert add "cost.today > 200" --zone core --then hold --why "a loop at night"
    swarm guide swarm-trouble

## `alert drop`

    swarm alert drop <id:int> [why:text...]
    removes an alert and releases only its own hold
    Right: lead
      --dry  Preview without committing

    swarm alert drop 3 "budget increased"
    swarm guide swarm-trouble

## `alert list`

    swarm alert list FILTERS
    active figure alerts visible to the caller
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm alert list --zone core
    swarm guide swarm-trouble

## `answer`

    swarm answer <n:message> [text:text...] --choice --done? --set* --file:file* --history:json
    answers a message, votes, approves or adds a part to a relay
    Right: see
      --choice  The option to choose
      --done  Mark the relay or question complete
      --set  A field and its value
      --file  A file to include
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm answer 58 "Version 2, see A12."
    swarm guide swarm-message

## `ask`

    swarm ask <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --need --option:text* --recommend --because:text --propose:text --due:time --at:time --when:rule --every:span --until:rule --most:int --replaces:message --history:json
    asks something you need; wakes the readers and stays open until it is answered
    Right: say
      --to  Who receives it
      --zone  Which zone this belongs to
      --re  Which message to answer
      --task  The related task
      --file  A file to include
      --need  What must be provided
      --option  One possible answer
      --recommend  Which option you recommend
      --because  Why this is recommended
      --propose  What you propose
      --due  When the work is due
      --at  Time to deliver a scheduled message
      --when  Rule that triggers sending a scheduled message
      --every  How often to repeat
      --until  Rule that stops repeating a scheduled message
      --most  Maximum number of scheduled deliveries
      --replaces  What this takes the place of
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm ask "@ben Which format does the old file use?"
    swarm guide swarm-message

## `attach`

    swarm attach <name:agent> --now:flag
    use the native interface of your local agent
    Right: own
      --now  Act immediately

    swarm attach ben
    swarm guide swarm-team

## `away off`

    swarm away off
    ends an active away delegation early
    Right: own
    Requires personal confirmation.
      --dry  Preview without committing

    swarm away off
    swarm guide swarm-person

## `away on`

    swarm away on --ends!:time --to!:person --may:(decide,review,allow),
    delegates eligible notices to a deputy while away
    Right: own
    Requires personal confirmation.
      --ends  When this expires
      --to  Who receives it
      --may  Which decisions to delegate
      --dry  Preview without committing

    swarm away on --ends 2027-01-06T09:00 --to @bob --may decide,review
    swarm guide swarm-person

## `away seen`

    swarm away seen <to:text>
    acknowledges the away summary up to its returned watermark
    Right: own
    Requires personal confirmation.
      --dry  Preview without committing

    swarm away seen summary-17
    swarm guide swarm-person

## `away show`

    swarm away show --since:time
    visible changes since the last acknowledged summary with an opaque watermark
    Right: own
      --since  The beginning of the interval

    swarm away show
    swarm guide swarm-person

## `batch`

    swarm batch <lines:local> --together?
    Run one command per line
    Right: see
      --together  Commit the calls together

    swarm batch orders.txt --once orders-1
    swarm guide swarm-script

## `bell set`

    swarm bell set --calls:(all,urgent,none) --quiet:text --language:(en,zh) --words:(yes,no) --after:int --end:end --push:json --timezone:text
    configures notification level, quiet hours, language, preview and push endpoint
    Right: own
      --calls  When to accept calls
      --quiet  Quiet hours range (for example "22:30-08:00" or "none")
      --language  The language to use
      --words  Include message text in push notifications (yes or no)
      --after  Minutes to wait before calling
      --end  Device end ID to configure
      --push  Web Push subscription JSON
      --timezone  IANA time zone for quiet hours and daily limits
      --dry  Preview without committing

    swarm bell set --calls urgent --quiet 22:30-08:00 --words no
    swarm guide swarm-person

## `bell show`

    swarm bell show
    his devices and hours
    Right: own

    swarm bell show
    swarm guide swarm-person

## `chapter close`

    swarm chapter close <name:text...> --zone:zone, --request:task --keep, --base:local
    close finished work and its history; preview with --dry, carry entries with --keep
    Right: lead
      --zone  Which zone this belongs to
      --request  Close this request and its tasks into the chapter
      --keep  Entries or tasks to carry into the new chapter
      --base  Local Markdown summary file for the new chapter
      --dry  Preview without committing

    swarm chapter close "First release" --zone core --keep A31
    swarm guide swarm-start

## `chapter list`

    swarm chapter list --limit:int --page
    archived chapters projected through the caller's visible window
    Right: see
      --limit  How many rows to return
      --page  Continue from the last answer

    swarm chapter list
    swarm guide swarm-start

## `chapter reopen`

    swarm chapter reopen <name:text...>
    restore a chapter without overwriting entries created since it closed
    Right: lead
      --dry  Preview without committing

    swarm chapter reopen "First release"
    swarm guide swarm-start

## `check add`

    swarm check add <condition:text...> --zone!:zone --covers:text, --code:text, --when:(land,behind,ask)=land --every:span --awaits:task
    Record a new check for review
    Right: work
      --zone  Which zone this belongs to
      --covers  Relative paths whose changes trigger this check
      --code  Relative source paths that implement this check
      --when  When to run: land, behind, or ask
      --every  How often to repeat
      --awaits  The task to wait for
      --dry  Preview without committing

    swarm check add 'unit: `node --test` (read tests)' --zone core
    swarm guide swarm-verify

## `check allow`

    swarm check allow <id:check...>
    Approve the reviewed check definitions
    Right: lead
      --dry  Preview without committing

    swarm check allow C4
    swarm guide swarm-verify

## `check drop`

    swarm check drop <id:check> <why:text...>
    Retire a check and record why
    Right: lead
      --dry  Preview without committing

    swarm check drop C4 superseded
    swarm guide swarm-verify

## `check judge`

    swarm check judge <what:task|proof> <name:text> <result:(pass,fail,unknown)> <text:text...> --value:num --saw:text* --show:text --file:local*
    Record a verdict on an invited condition
    Right: work
      --value  What was measured
      --saw  What you observed
      --show  What to show as evidence
      --file  A file to include

    swarm check judge P8 clear pass 'Tested undo' --saw R3
    swarm guide swarm-verify

## `check judges`

    swarm check judges FILTERS
    Compare recorded judgements
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm check judges
    swarm guide swarm-verify

## `check list`

    swarm check list FILTERS --task:task --state
    List recorded checks
    Right: see
      --task  The related task
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm check list
    swarm guide swarm-verify

## `check run`

    swarm check run <what:check|task|file...> --with:file --on:resource --again?
    Judge a check, task or document
    Right: work
      --with  Rubric or check file to judge with
      --on  Where to run
      --again  Repeat the check
      --dry  Preview without committing

    swarm check run C4
    swarm guide swarm-verify

## `check set`

    swarm check set <id:check> --command:text --covers:text, --code:text, --when:(land,behind,ask) --every:span --awaits:task
    Propose a new version without disabling the current check
    Right: work
      --command  What to run
      --covers  Relative paths whose changes trigger this check
      --code  Relative source paths that implement this check
      --when  When to run: land, behind, or ask
      --every  How often to repeat
      --awaits  The task to wait for
      --dry  Preview without committing

    swarm check set C4 --covers src/
    swarm guide swarm-verify

## `check show`

    swarm check show <id:check> --faults?
    Inspect one check
    Right: see
      --faults  Include planted-fault trial results

    swarm check show C4
    swarm guide swarm-verify

## `check try`

    swarm check try <what:check|file> --faults:int=10 --times:int=20
    Try planted faults or judge a rubric's examples
    Right: work
      --faults  Number of planted faults to test against
      --times  How many times to repeat
      --dry  Preview without committing

    swarm check try C4
    swarm guide swarm-verify

## `completion`

    swarm completion <shell:(zsh,bash,fish)>
    Print the completion script for your shell
    Right: see

    swarm completion zsh
    swarm guide swarm-start

## `condition add`

    swarm condition add <id:task> <condition:text...>
    ask for one more condition
    Right: work
      --dry  Preview without committing

    swarm condition add T12 "The page works at 360 px"
    swarm guide swarm-task

## `condition drop`

    swarm condition drop <id:task> <name:text> <why:text...>
    remove a condition with a reason
    Right: work
      --dry  Preview without committing

    swarm condition drop T12 clear "moved to T14"
    swarm guide swarm-task

## `connect`

    swarm connect --try? --dir:text
    discover local harnesses, run cost-disclosed trial with consent, print next commands
    Right: own
      --try  Run a live trial call with consent (use --no-try to inspect only)
      --dir  Configuration folder as <harness>=<folder> (e.g. claude=/path)

    swarm connect
    swarm connect --no-try
    swarm guide swarm-start

## `decide`

    swarm decide <text:text> [why:text...] --zone:zone --to:address, --task:task --replaces:file --all? --urgent?
    settles something for your zone and sends the decision
    Right: work
      --zone  Which zone this belongs to
      --to  Who receives it
      --task  The related task
      --replaces  What this takes the place of
      --all  Apply this decision across the whole swarm
      --urgent  Ask for immediate attention
      --dry  Preview without committing

    swarm decide "Keep the small parser."
    swarm guide swarm-message

## `demo`

    swarm demo --port:int --open? --check:flag --keep:flag
    start an isolated zero-account demo swarm in a temporary folder
    Right: own
      --port  Local port for the demo board (picks a free port if omitted)
      --open  Open the demo board in your browser (use --no-open to skip)
      --check  Run the scripted end-to-end demo check without keeping the board open
      --keep  Keep the temporary demo folder after exit instead of deleting it

    swarm demo
    swarm demo --no-open
    swarm demo --check
    swarm guide swarm-start

    demo       clock

## `demo clock`

    swarm demo clock <by> --jump:flag
    advance or rewind a demo board's clock without tripping live idle alarms (SWARM_DEMO=1)
    Right: own
      by  Span to advance or rewind, such as +26h, +7d, or -1h (up to 1 year)
      --jump  Move only wall time without advancing elapsed timers and record a clock jump

    swarm demo clock +26h
    swarm demo clock +7d --jump
    swarm guide swarm-trouble

## `dispatch show`

    swarm dispatch show [id:task]
    explain offers and waiting work
    Right: see

    swarm dispatch show T12
    swarm guide swarm-resource

## `doctor`

    swarm doctor --install:flag --fix:flag --agent:text --drill:flag
    check this computer, installation, server, board, and backups
    Right: own
      --install  Check only the offline installation files, permissions, and PATH
      --fix  Apply safe automatic repairs (permissions, missing CLI link, stale backup)
      --agent  Prepare a masked offline diagnosis case for a registered harness
      --drill  Enable monthly fault drills on an isolated example; --no-drill turns them off

    swarm doctor
    swarm doctor --install
    swarm doctor --install --fix
    swarm guide swarm-start

## `down`

    swarm down --agents?
    Stop the hub until swarm up
    Right: own
      --agents  Also stop the managed agents

    swarm down
    swarm guide swarm-start

## `drill skill`

    swarm drill skill <name> --model --harness --spend? --budget:num
    Try five paired tasks with and without a bundled skill in an isolated swarm
    Right: own
      --model  Which model to use
      --harness  Harness to run the paired tasks with
      --spend  Authorize paid model calls for a real-model drill
      --budget  Maximum dollar ceiling for a paid drill (default 2)

    swarm drill skill swarm-message
    swarm drill skill swarm-task --harness pi --model claude-sonnet-4 --spend --budget 2
    swarm guide swarm-start

## `enter`

    swarm enter --role=build --zone:zone --name --title:text --harness --talk --pid:int --born:int
    register this existing conversation
    Right: work
      --role  Role to use (plan, build, fix, verify, design, docs, research, reader, lead, coord; see swarm type list --board role)
      --zone  Which zone this belongs to
      --name  What to call it
      --title  Short title for this session
      --harness  Which harness to run
      --talk  Local conversation identifier
      --pid  Parent harness process
      --born  Parent process start identity

    swarm enter --role build --zone core
    swarm guide swarm-start

## `env clear`

    swarm env clear --older:span
    clear unused package caches on this machine
    Right: own
      --older  Include items older than this

    swarm env clear --older 30d
    swarm guide swarm-verify

## `env show`

    swarm env show --on:resource
    Show local environment caches
    Right: own
      --on  Where to run

    swarm env show
    swarm guide swarm-verify

## `env try`

    swarm env try <id:type> --zone:zone --on:resource
    compare two fresh setup manifests
    Right: work
      --zone  Which zone this belongs to
      --on  Where to run

    swarm env try folder
    swarm guide swarm-verify

## `erase`

    swarm erase <what:message|file|task|trouble|agent|zone> <why:text...> --yes?
    Preview and erase one text; a whole zone requires administration
    Right: lead
    Requires personal confirmation.
      --yes  Confirm that you read the warning

    swarm erase M58 'wrong attachment'
    swarm guide swarm-person

    erase      status

## `erase status`

    swarm erase status
    List erasures still waiting for local cleanup or a peer
    Right: own

    swarm erase status
    swarm guide swarm-person

## `extension add`

    swarm extension add <folder:text> --digest:text
    inspects or confirms an external program extension by folder digest
    Right: own
      --digest  The content digest to match
      --dry  Preview without committing

    swarm extension add ./jira
    swarm extension add ./jira --digest 0123456789abcdef
    swarm guide swarm-script

## `extension drop`

    swarm extension drop <name:text>
    removes a confirmed external program extension and its commands
    Right: own
      --dry  Preview without committing

    swarm extension drop jira
    swarm guide swarm-script

## `extension list`

    swarm extension list --state:(works,stuck,rests)
    every module, its state and what it failed on
    Right: admin
      --state  Which states to include

    swarm extension list
    swarm guide swarm-script

## `extension off`

    swarm extension off <step:text> <why:text...>
    lets a module or one step of it rest
    Right: admin
      --dry  Preview without committing

    swarm extension off 'learn on task.*' too loud
    swarm guide swarm-script

## `extension on`

    swarm extension on <step:text>
    lets a module work again and do what it missed
    Right: admin
      --dry  Preview without committing

    swarm extension on learn
    swarm guide swarm-script

## `extension show`

    swarm extension show <name:text>
    one module: tables, steps and jobs
    Right: admin

    swarm extension show task
    swarm guide swarm-script

## `file accept`

    swarm file accept <what:file> [why:text...] --share:int
    accept a version that waits beside the head
    Right: work
      --share  Which shared revision to accept

    swarm file accept A12@2 "checked"
    swarm guide swarm-context

## `file decline`

    swarm file decline <what:file> <why:text...>
    decline or withdraw a proposed version
    Right: say
      --dry  Preview without committing

    swarm file decline A13@2 "superseded"
    swarm guide swarm-context

## `file drop`

    swarm file drop <what:file> <why:text...> --anyway?
    remove an entry from current lists and kits
    Right: work
      --anyway  Continue despite the warning
      --dry  Preview without committing

    swarm file drop A12 superseded
    swarm guide swarm-context

## `file follow`

    swarm file follow <what:place> --wake? --stop?
    combine changes to an entry or folder in one notice
    Right: see
      --wake  Wake the agent when it changes
      --stop  Stop following this item
      --dry  Preview without committing

    swarm file follow core:/plans/
    swarm guide swarm-context

## `file list`

    swarm file list [where:place] FILTERS --task:task --agent:agent --beside? --stale? --dropped?
    list the newest entries and waiting proposals
    Right: see
      --task  The related task
      --agent  The agent to include
      --beside  Only entries with competing side-by-side versions
      --stale  Include outdated entries
      --dropped  Include dropped entries
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm file list --zone core
    swarm guide swarm-context

## `file log`

    swarm file log <what:file>
    show the versions of an entry
    Right: see

    swarm file log A12
    swarm guide swarm-context

## `file release`

    swarm file release <what:file> --to!:place <why:text...>
    release clean text to a different boundary after personal review
    Right: lead
      --to  Destination zone and path

    swarm file release A12 --to core:/summary.md "for review"
    swarm guide swarm-context

## `file set`

    swarm file set <what:file> --to:place --title:text --type:type --name:text --owner:address --covers:text* --due:time --checked:text
    move an entry or record its scope, owner and last review
    Right: work
      --to  New address or zone to move the entry to
      --title  A title for this item
      --type  Entry type
      --name  What to call it
      --owner  Who owns it
      --covers  What the proof covers
      --due  When the work is due
      --checked  Note confirming the entry was reviewed and is current

    swarm file set A12 --covers src/parser/**
    swarm guide swarm-context

## `file undo`

    swarm file undo <who:agent> --since!:time --zone:zone
    undo one author's changes without reversing later work
    Right: lead
      --since  The beginning of the interval
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm file undo ada --since 2h
    swarm guide swarm-context

## `find`

    swarm find <words:text...> FILTERS --of:(file,task,message,agent)
    find tasks, messages, files and sessions by their words or number
    Right: see
      --of  Which kinds to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm find parser --of file
    swarm guide swarm-context

## `follow`

    swarm follow [of:thing...] --kind, --zone:zone --mine? --since:time --until:rule --limit:int
    Events as they happen
    Right: see
      --kind  The kind of item
      --zone  Which zone this belongs to
      --mine  Only items assigned to you
      --since  The beginning of the interval
      --until  Rule expression that stops following
      --limit  How many rows to return

    swarm follow --kind task.done --limit 1
    swarm guide swarm-start

## `forward`

    swarm forward <n:message> <to:address> [why:text...]
    hands a message on to somebody else as well; not a vote
    Right: say
      --dry  Preview without committing

    swarm forward 58 @ada
    swarm guide swarm-message

## `guard check`

    swarm guard check <words:text...> --from:(own,member,outside)=own
    Check text without recording a screening or opening a case
    Right: lead
      --from  Whose text to simulate
      --dry  Preview without committing

    swarm guard check 'Review the build' --from outside
    swarm guide swarm-trouble

## `guard compare`

    swarm guard compare <set:int>
    Show the changes found by a rule trial
    Right: lead

    swarm guard compare 4
    swarm guide swarm-trouble

## `guard drop`

    swarm guard drop <id:case> <why:text...> --one? --review
    Discard a held item or the reviewed group
    Right: lead
      --one  Apply to this item only
      --review  The key of the reviewed snapshot
      --dry  Preview without committing

    swarm guard drop G41 'asks for a verdict' --one
    swarm guide swarm-trouble

## `guard fine`

    swarm guard fine <id:thing...>
    Mark sampled messages as safe
    Right: lead
      --dry  Preview without committing

    swarm guard fine 62
    swarm guide swarm-trouble

## `guard free`

    swarm guard free <who:source> <why:text...>
    Stop holding new messages from this sender
    Right: lead
      --dry  Preview without committing

    swarm guard free writer 'case reviewed'
    swarm guide swarm-trouble

## `guard hold`

    swarm guard hold <who:source> <why:text...> --ends:time
    Hold future messages and pause plans from this sender
    Right: lead
      --ends  When this expires
      --dry  Preview without committing

    swarm guard hold writer 'repeated instructions' --ends 2h
    swarm guide swarm-trouble

## `guard holds`

    swarm guard holds FILTERS
    List sources currently held by the guard
    Right: lead
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm guard holds
    swarm guide swarm-trouble

## `guard list`

    swarm guard list FILTERS --state:(held,passed,dropped,expired,all)=held
    List cases visible to you, most urgent first
    Right: lead
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm guard list --state held
    swarm guide swarm-trouble

## `guard miss`

    swarm guard miss <id:thing> <why:text...>
    Report a released text that should have been held
    Right: lead
      --dry  Preview without committing

    swarm guard miss 61 'asks for a key'
    swarm guide swarm-trouble

## `guard pass`

    swarm guard pass <id:case> [why:text...] --one? --review
    Release one reviewed item or an identical group
    Right: lead
      --one  Apply to this item only
      --review  The key of the reviewed snapshot
      --dry  Preview without committing

    swarm guard pass G41 'quoted report' --one
    swarm guide swarm-trouble

## `guard recall`

    swarm guard recall <id:thing> <why:text...> --since:time --yes? --review
    Preview a recall or confirm the exact list already reviewed
    Right: lead
      --since  The beginning of the interval
      --yes  Confirm that you read the warning
      --review  The key of the reviewed snapshot

    swarm guard recall 58 'unexpected instructions'
    swarm guide swarm-trouble

## `guard recalls`

    swarm guard recalls FILTERS
    List guard recalls and their steps
    Right: lead
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm guard recalls
    swarm guide swarm-trouble

## `guard rules`

    swarm guard rules --set:int
    List the rules and how often their holds were right
    Right: lead
      --set  The rule set number

    swarm guard rules
    swarm guide swarm-trouble

## `guard sample`

    swarm guard sample FILTERS
    Sample released items near the decision threshold and elsewhere
    Right: lead
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm guard sample --limit 20
    swarm guide swarm-trouble

## `guard show`

    swarm guard show <id:case>
    Show one masked case, earlier decisions and its review key
    Right: lead

    swarm guard show G41
    swarm guide swarm-trouble

## `guard trace`

    swarm guard trace <id:thing> --until:time
    Show who read a text and what they did afterwards
    Right: lead
      --until  When the interval ends

    swarm guard trace 61
    swarm guide swarm-trouble

## `guard try`

    swarm guard try [file:local] --set:int --limit:int=10000
    Compare a proposed rule set with the active one without changing any case
    Right: lead
      --set  The rule set number
      --limit  How many rows to return

    swarm guard try --set 1
    swarm guide swarm-trouble

## `guard use`

    swarm guard use <set:int> <why:text...> --anyway?
    Activate a reviewed rule set after checking its trial again
    Right: admin
      --anyway  Continue despite the warning
      --dry  Preview without committing

    swarm guard use 4 'fewer wrong holds'
    swarm guide swarm-trouble

## `guide`

    swarm guide [name]
    A page for each area and role
    Right: see

    swarm guide
    swarm guide swarm-start

## `halt`

    swarm halt [what:zone|person|task|agent] --why:text --now? --ends:time --off? --id:int
    halts or lifts a halt on a zone, person, task, agent or the whole swarm
    Right: work
      --why  Why this change is needed
      --now  Act immediately
      --ends  When this expires
      --off  Turn this off
      --id  Halt record identifier to lift
      --dry  Preview without committing

    swarm halt core --why "Check budget"
    swarm halt core --off
    swarm halt
    swarm guide swarm-person

    halt       list

## `halt list`

    swarm halt list
    what stands still, since when, by whom, and which machines have confirmed
    Right: see

    swarm halt list
    swarm guide swarm-person

## `harness add`

    swarm harness add <file:local>
    add a local ACP description
    Right: own

    swarm harness add example.json
    swarm guide swarm-team

## `harness check`

    swarm harness check [id]
    inspect available harnesses without using a model
    Right: own

    swarm harness check
    swarm guide swarm-team

## `harness drop`

    swarm harness drop <id>
    forget an added harness
    Right: own
      --dry  Preview without committing

    swarm harness drop sample
    swarm guide swarm-team

## `harness list`

    swarm harness list --all?
    harness capabilities and trial status
    Right: see
      --all  Include disabled and unavailable harnesses

    swarm harness list
    swarm guide swarm-team

## `harness set`

    swarm harness set <id> --use --path --dir --most:int --trust --home
    set the use and limits of a harness
    Right: own
      --use  Enable or disable this harness (yes or no)
      --path  The path on this machine
      --dir  Configuration folder for this harness account (or 'default' to clear)
      --most  Maximum concurrent sessions for this harness
      --trust  What this agent may do
      --home  Allow reading the user's home configuration (yes or no)
      --dry  Preview without committing

    swarm harness set pi --most 2
    swarm guide swarm-team

## `harness try`

    swarm harness try <id> --model --kit? --spend?
    check startup or run the 7-step model trial with --model and --spend
    Right: own
      --model  Which model to use
      --kit  Include the session kit during the trial
      --spend  Authorize the model calls of this trial

    swarm harness try pi
    swarm harness try codex --model gpt-5.6-luna --spend
    swarm guide swarm-team

## `help`

    swarm help [name...] --names?
    All commands, a group or a single command
    Right: see
      --names  Show other names too

    swarm help
    swarm help task
    swarm guide swarm-start

## `history changes`

    swarm history changes --cursor:text --limit:int --board:text --after:text*
    read committed history since a position
    Right: see
      --cursor  Last authorized position
      --limit  How many rows to return
      --board  Shared session identity
      --after  Required commit receipts

    swarm history changes --cursor POSITION
    swarm guide swarm-context

## `history context`

    swarm history context --task:text --budget:int --stream:text --board:text --after:text*
    preview shared input for an assignment
    Right: see
      --task  The related task
      --budget  Maximum UTF-8 bytes for shared context
      --stream  Native stream identifier for the calling program
      --board  Shared session identity
      --after  Required commit receipts

    swarm history context --task T12
    swarm guide swarm-context

## `history disable`

    swarm history disable
    pause shared task history
    Right: own
      --dry  Preview without committing

    swarm history disable
    swarm guide swarm-context

## `history enable`

    swarm history enable
    start retaining shared task history
    Right: own
      --dry  Preview without committing

    swarm history enable
    swarm guide swarm-context

## `history get`

    swarm history get --ref:text --version:text --board:text --after:text*
    retrieve an entry or pinned object version
    Right: see
      --ref  The item to look up
      --version  Pinned object version
      --board  Shared session identity
      --after  Required commit receipts

    swarm history get --ref ENTRY
    swarm guide swarm-context

## `history input`

    swarm history input <manifest:json>
    record evidence from a trusted local input adapter
    Right: own
      --dry  Preview without committing

    swarm history input '{"request":"request-id"}'
    swarm guide swarm-context

## `history list`

    swarm history list --zone:zone --task:text --actor:text --kind:text --ref:text --thread:int --at:text --page:text --limit:int --board:text --after:text*
    page through a fixed history snapshot
    Right: see
      --zone  Which zone this belongs to
      --task  The related task
      --actor  Identity that contributed the entry
      --kind  Entry type
      --ref  The item to look up
      --thread  Root message number
      --at  Fixed snapshot position
      --page  Continue from the last answer
      --limit  How many rows to return
      --board  Shared session identity
      --after  Required commit receipts

    swarm history list --at POSITION
    swarm guide swarm-context

## `history publish`

    swarm history publish <task:task> <text:text...> --kind:(result,failure,progress)=result --history:json
    share a task result or failure summary with its evidence
    Right: work
      --kind  Category of task update
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm history publish T1 Tests passed
    swarm guide swarm-context

## `history receipt`

    swarm history receipt --key:text --board:text --after:text*
    locate the commit of a previous submission
    Right: see
      --key  Original once key
      --board  Shared session identity
      --after  Required commit receipts

    swarm history receipt --key KEY
    swarm guide swarm-context

## `history slice`

    swarm history slice --ref:text --board:text --after:text*
    trace the evidence behind a contribution
    Right: see
      --ref  The item to look up
      --board  Shared session identity
      --after  Required commit receipts

    swarm history slice --ref ENTRY
    swarm guide swarm-context

## `history snapshot`

    swarm history snapshot --zone:zone --task:text --actor:text --kind:text --ref:text --thread:int --board:text --after:text*
    current visible objects and their shared history position
    Right: see
      --zone  Which zone this belongs to
      --task  The related task
      --actor  Identity that contributed the entry
      --kind  Entry type
      --ref  The item to look up
      --thread  Root message number
      --board  Shared session identity
      --after  Required commit receipts

    swarm history snapshot
    swarm guide swarm-context

## `history status`

    swarm history status --board:text --after:text*
    show shared session identity and retention periods
    Right: see
      --board  Shared session identity
      --after  Required commit receipts

    swarm history status
    swarm guide swarm-context

## `inbox`

    swarm inbox --zone:zone --machine:machine --period --type:text, --since:time --until:time --limit:int --page --cluster:text --outside? --open? --planned? --digest?
    the last messages to you; --open shows unread mail and open questions
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  One type or several, with commas.
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results
      --open  Show unread messages and open questions waiting for you
      --planned  Include scheduled items
      --digest  Return a compact digest of waiting messages

    swarm inbox --open
    swarm guide swarm-message

## `issue list`

    swarm issue list FILTERS --repo --task:task --state:(open,closed)
    List linked issues
    Right: see
      --repo  The repository to use
      --task  The related task
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm issue list --zone core
    swarm guide swarm-git

## `join`

    swarm join <code> --name --store:(keychain,file)=keychain
    Join a trusted server with a one-time invitation and this device’s own key
    Right: own
      --name  What to call it
      --store  Where to keep the credential

    swarm join CODE --name laptop
    swarm guide swarm-start

## `keep`

    swarm keep
    Run the keeper in the foreground
    Right: own

    swarm keep
    swarm guide swarm-start

## `key add`

    swarm key add <provider> --name --url:text --store:(keychain,file)=keychain --unchecked:flag
    verify and store a local service key without printing it
    Right: own
      --name  What to call it
      --url  The address to use
      --store  Where to keep the credential
      --unchecked  Skip the optional trial

    swarm key add openai
    swarm guide swarm-team

## `key drop`

    swarm key drop <name>
    remove one named local key
    Right: own

    swarm key drop work
    swarm guide swarm-team

## `key list`

    swarm key list
    names and ages of stored keys, never their values
    Right: own

    swarm key list
    swarm guide swarm-team

## `kit allow`

    swarm kit allow <part:text> --no? --ticket --confirmed --zone:zone --role:text
    review or revoke a local executable part
    Right: own
      --no  Decline this change
      --ticket  The authorization for this exact request
      --confirmed  The decision confirming this version
      --zone  Which zone this belongs to
      --role  Which role to use
      --dry  Preview without committing

    swarm kit allow server/docs
    swarm guide swarm-context

## `kit show`

    swarm kit show [agent:agent] --zone:zone --role:text --task:task --part:text --why? --behind?
    show a session's kit with its sources and restrictions
    Right: see
      --zone  Which zone this belongs to
      --role  Which role to use
      --task  The related task
      --part  The part to read
      --why  Explain why each part was included or skipped
      --behind  List sessions running an older kit

    swarm kit show --zone core --role build --why
    swarm guide swarm-context

## `landing list`

    swarm landing list FILTERS --repo --state:(joining,gating,checking,isolating,moving,pushing,landed,split,failed,superseded)
    List landing batches
    Right: see
      --repo  The repository to use
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm landing list --zone core
    swarm guide swarm-git

## `landing show`

    swarm landing show <id:int>
    Show the verified commits in a landing
    Right: see

    swarm landing show 1
    swarm guide swarm-git

## `lead mode`

    swarm lead mode <how:(named,elected,turns)> --hours:int --to:text
    Choose a named lead, an election, or turns at regular hours
    Right: own
      --hours  Rotation interval in hours (turns mode)
      --to  Named leader machine ID

    swarm lead mode turns --hours 8
    swarm guide swarm-team

## `lead pass`

    swarm lead pass <hub>
    Hand the lead to a hub that has caught up
    Right: admin

    swarm lead pass studio
    swarm guide swarm-team

## `lead show`

    swarm lead show
    Show the lead, term, voters and waiting decisions
    Right: see
      --dry  Preview without committing

    swarm lead show
    swarm guide swarm-team

## `lead take`

    swarm lead take --confirm:text
    review the missing voters, then confirm a disaster takeover on this full copy
    Right: own
      --confirm  Confirm the stated consequence

    swarm lead take
    swarm guide swarm-team

## `lead vote`

    swarm lead vote <hub> --off?
    Give one caught-up machine a vote or take it away
    Right: own
      --off  Turn this off

    swarm lead vote studio
    swarm guide swarm-team

## `lease list`

    swarm lease list FILTERS --task:task --on --state
    show current and settled leases
    Right: see
      --task  The related task
      --on  Filter leases by machine or resource ID
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm lease list --task T12
    swarm guide swarm-resource

## `leave`

    swarm leave [text:text...]
    leave without ending the external conversation
    Right: say
      --dry  Preview without committing

    swarm leave
    swarm guide swarm-start

## `link add`

    swarm link add <host:text> --at:text --remote:text --node? --witness?
    Pair over SSH or use the other hub's code and address for TLS
    Right: own
      --at  The peer's host and port
      --remote  Which remote to use
      --node  Use this machine as a node
      --witness  Use this machine as a witness

    swarm link add studio
    swarm guide swarm-team

## `link check`

    swarm link check [hub]
    Check peer clocks, versions and tables at the same cut
    Right: admin

    swarm link check
    swarm guide swarm-team

## `link cut`

    swarm link cut <hub> --gone? --lost? --confirm:text
    Confirm and close a machine at its last verified position
    Right: own
      --gone  Mark this machine as gone
      --lost  Mark the machine as lost
      --confirm  Confirm the stated consequence

    swarm link cut studio --gone
    swarm guide swarm-team

## `link init`

    swarm link init <name:text> --port:int --bind:text --lead:text --witness?
    Set up a named hub and print its pairing code
    Right: own
      --port  The port to listen on
      --bind  The local address to listen on
      --lead  Name of the first full copy
      --witness  Use this machine as a witness

    swarm link init studio --port 4545
    swarm guide swarm-team

## `link rename`

    swarm link rename <name:text>
    give a copied machine its own name and pairing key
    Right: own

    swarm link rename study
    swarm guide swarm-team

## `link show`

    swarm link show
    Show paired machines, clocks and progress
    Right: admin

    swarm link show
    swarm guide swarm-team

## `log list`

    swarm log list FILTERS --kind --level --class --code --ref:text --trace:text --trouble:trouble --by --words:text
    what happened, newest first
    Right: see
      --kind  The kind of item
      --level  The lowest event level to include
      --class  The category to include
      --code  The code to match
      --ref  The item to look up
      --trace  Which chain of events to follow
      --trouble  The trouble to inspect
      --by  Filter events by actor or sender
      --words  Words to look for
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm log list --level warning
    swarm guide swarm-trouble

## `log note`

    swarm log note <text:text...> --level:(fact,notice,warning)=notice --ref:text --zone:zone
    records something worth knowing later
    Right: say
      --level  Severity level for this note (fact, notice, or warning)
      --ref  The item to look up
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm log note The build is ready --ref task/T1
    swarm guide swarm-trouble

## `log show`

    swarm log show <seq:text>
    one event and its evidence
    Right: see

    swarm log show 42
    swarm guide swarm-trouble

## `log trace`

    swarm log trace <ref:text> --steps?
    follow one wish from request to landing
    Right: see
      --steps  Include detailed step evidence

    swarm log trace T12
    swarm guide swarm-trouble

## `mcp`

    swarm mcp [server]
    Serve MCP for an agent without a shell
    Right: see

    swarm mcp
    swarm guide swarm-script

## `me`

    swarm me
    your current identity, task, checkout and what waits
    Right: see

    swarm me
    swarm guide swarm-start

## `member access`

    swarm member access FILTERS
    Access changes visible to the administrator
    Right: admin
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm member access --limit 10
    swarm guide swarm-team

## `member allow`

    swarm member allow <who:person|end> <code>
    Confirm a waiting device by its six-digit code
    Right: own
    Requires personal confirmation.
      --dry  Preview without committing

    swarm member allow alice 384116
    swarm guide swarm-team

## `member budget`

    swarm member budget [amount:text] --off?
    View, set or clear your own daily spending limit
    Right: own
      amount  Daily spending limit in dollars or tokens (for example $20 or 5M tokens)
      --off  Clear your personal daily spending limit
      --dry  Preview without committing

    swarm member budget '$20'
    swarm member budget
    swarm member budget --off
    swarm guide swarm-resource

## `member cut`

    swarm member cut <who:person|end> [why:text...]
    Cut a device or, with server-wide authority, a person; the person sees the reason
    Right: own
    Requires personal confirmation.
      why  reason shown to the person when their device is cut off
      --dry  Preview without committing

    swarm member cut alice.laptop lost
    swarm guide swarm-team

## `member deny`

    swarm member deny <person:person> --zone:zone* --all?
    Withdraw grants and show any remaining inherited right
    Right: admin
    Requires personal confirmation.
      --zone  Which zone this belongs to
      --all  Apply across all zones (*)
      --dry  Preview without committing

    swarm member deny alice --zone core
    swarm guide swarm-team

## `member grant`

    swarm member grant <person:person> <right> --zone:zone* --all? --ends:time
    Set a right on each named zone
    Right: admin
    Requires personal confirmation.
      --zone  Which zone this belongs to
      --all  Apply across all zones (*)
      --ends  When this expires
      --dry  Preview without committing

    swarm member grant alice work --zone core
    swarm guide swarm-team

## `member hand`

    swarm member hand <person:person> --to:person --zone:zone
    Inspect open work or hand it to another person
    Right: admin
    Requires personal confirmation.
      --to  Who receives it
      --zone  Which zone this belongs to

    swarm member hand alice --zone core
    swarm guide swarm-person

## `member invite`

    swarm member invite <name> --zone:zone* --right:(see,say,work,lead,admin)=work --all? --ends:time=2d --confirm? --title:text
    Invite a new member or another device of your own
    Right: own
    Requires personal confirmation.
      --zone  Zone to grant access to (repeat for multiple zones)
      --right  Access level to grant in those zones (default work)
      --all  Grant access to the whole board instead of named zones
      --ends  How long the one-time invitation remains valid (default 2d)
      --confirm  Require comparing a six-digit code with swarm member allow before the device connects
      --title  display name shown for this colleague on the board

    swarm member invite alice --zone core --right work
    swarm guide swarm-team

## `member invites`

    swarm member invites FILTERS
    List open invitations without the sign-in codes
    Right: admin
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm member invites
    swarm guide swarm-team

## `member list`

    swarm member list FILTERS
    List people sharing a zone you can see
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm member list
    swarm guide swarm-team

## `member request`

    swarm member request <right> --zone!:zone
    Ask an administrator for access to a visible zone
    Right: see
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm member request work --zone docs
    swarm guide swarm-person

## `member show`

    swarm member show <id:person>
    Show a person and their visible grants and devices
    Right: see

    swarm member show alice
    swarm guide swarm-team

## `member who`

    swarm member who <what:zone|file|task>
    Who can see this (and, for administrators, who granted access)
    Right: lead

    swarm member who core
    swarm guide swarm-team

## `message list`

    swarm message list --zone:zone --machine:machine --period --type:text, --since:time --until:time --limit:int --page --cluster:text --outside? --state:(held,planned,open,done,dropped) --agent:agent --reader --thread:message --task:task --open?
    messages, newest first
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  One type or several, with commas.
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  The number of the last message of the page before.
      --cluster  A request, a module, kind:NAME or pack:ZONE/NAME.
      --outside  Exclude isolated zones from the results
      --state  Which states to include
      --agent  The agent to include
      --reader  Which reader to include
      --thread  The conversation to include
      --task  The related task
      --open  Only things still open

    swarm message list --zone core --open
    swarm guide swarm-message

## `message show`

    swarm message show <n:message>
    one message, its readers and replies
    Right: see

    swarm message show 58
    swarm guide swarm-message

## `miss list`

    swarm miss list FILTERS --code:(usage,unknown,content) --skill:text
    Commands people guessed and the next successful command
    Right: lead
      --code  The code to match
      --skill  Compare first attempts by sessions that opened this skill and those that did not
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm miss list --since 7d
    swarm miss list --skill swarm-task
    swarm guide swarm-start

## `model list`

    swarm model list --role --class --harness
    available model offers
    Right: see
      --role  Which role to use
      --class  Filter models suited to a work class (plain, known, open, hard)
      --harness  Which harness to run

    swarm model list
    swarm guide swarm-team

## `module list`

    swarm module list FILTERS
    progress of each module and request
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm module list
    swarm guide swarm-task

## `need`

    swarm need <form:(decide,act,read)> <title:text...> --type:type --why:text --option:text* --recommend --because:text --propose:text --silence=wait --due:time --for:task, --about:task|file|agent|run|zone* --to:person, --file:file* --link:text --steps:local --parts:json --detail:text --urgent:text --again:text --update:notice --zone:zone
    opens or updates a notice asking a person to decide, act or read
    Right: work
      --type  Agent-allowed notice type (question, step, news, or a custom subtype; allow and review types are raised by the hub)
      --why  Why this change is needed
      --option  One possible answer
      --recommend  Which option you recommend
      --because  Why this is recommended
      --propose  What you propose
      --silence  What to do if nobody answers
      --due  When the work is due
      --for  Which tasks this concerns
      --about  Related task, file, agent, run, or zone
      --to  Who receives it
      --file  A file to include
      --link  The related link
      --steps  Local file listing numbered action steps
      --parts  JSON list of structured parts to display
      --detail  Include supporting detail
      --urgent  Reason this needs immediate attention
      --again  Reason for asking again after a prior answer
      --update  Which item to change
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm need decide "Which parser?" --why "Blocks two tasks." --option "a|Small|Simple" --option "b|Fast|Complex" --recommend a --because "Less code"
    swarm guide swarm-person

## `next`

    swarm next --timeout:int=540
    wait for up to three ready pieces in your zone; task take claims one
    Right: work
      --timeout  How long to wait

    swarm next --timeout 30
    swarm guide swarm-resource

## `note`

    swarm note <text:text...> --zone:zone
    one line on what you are doing now; it stands beside your name on the board
    Right: say
      --zone  Zone where you are working (optional when your session already has one)
      --dry  Preview without committing

    swarm note checking
    swarm note "checking parser" --zone core
    swarm guide swarm-start

## `notice back`

    swarm notice back <id:notice> <question:text...>
    sends a follow-up question back to the asker and waits for more detail
    Right: see
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice back N12 "How many files exceed 100 MB?"
    swarm guide swarm-person

## `notice drop`

    swarm notice drop <id:notice> <why:text...>
    withdraws a notice that is no longer needed
    Right: work
      --dry  Preview without committing

    swarm notice drop N12 "The customer already answered"
    swarm guide swarm-person

## `notice figures`

    swarm notice figures FILTERS --by:(type,zone,asker,day)
    asking quality figures and S134 signals
    Right: see
      --by  How to group the figures
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm notice figures --by zone
    swarm guide swarm-person

## `notice follow`

    swarm notice follow <id:notice> <text:text...>
    sends more words after a decision without changing the answer
    Right: see
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice follow N9 "Please inform finance"
    swarm guide swarm-person

## `notice later`

    swarm notice later <id:notice> <when:time>
    defers a notice until the stated time without closing it
    Right: see
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice later N12 2027-01-04T09:00
    swarm guide swarm-person

## `notice list`

    swarm notice list FILTERS --state --form, --mine?
    what waits, the most pressing first, then what is settled
    Right: see
      --state  Which states to include
      --form  The kind of answer requested
      --mine  Only items assigned to you
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm notice list
    swarm notice list --state open --mine
    swarm guide swarm-person

## `notice notyou`

    swarm notice notyou <id:notice>
    disputes a terminal answer, halts gaining agents and opens an access trouble
    Right: own
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice notyou N9
    swarm guide swarm-person

## `notice pass`

    swarm notice pass <id:notice> [to:person] --why:text
    passes a notice to another person, or one level up without a name
    Right: see
      --why  Why this change is needed
      --dry  Preview without committing

    swarm notice pass N14 --why "Changes the release date"
    swarm notice pass N12 @bob --why "You know the customer"
    swarm guide swarm-person

## `notice seen`

    swarm notice seen <ids:notice...>
    records that these notices were displayed on this device
    Right: see
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice seen N12 N15
    swarm guide swarm-person

## `notice show`

    swarm notice show <id:notice>
    one notice with its steps, talk, answers and trail
    Right: see

    swarm notice show N12
    swarm guide swarm-person

## `notice step`

    swarm notice step <id:notice> <step:int> --checked?
    records progress through a numbered action without performing it
    Right: see
    Requires personal confirmation.
      --checked  Mark this step as checked (omit to clear)
      --dry  Preview without committing

    swarm notice step N12 1 --checked
    swarm guide swarm-person

## `notice undo`

    swarm notice undo <id:notice>
    cancels a queued answer during its undo window
    Right: see
    Requires personal confirmation.
      --dry  Preview without committing

    swarm notice undo N15
    swarm guide swarm-person

## `open`

    swarm open [what] --phone? --svg? --browser?=true
    Open the board with a one-time link
    Right: own
      what  Optional notice or task to open directly, such as N12 or T5
      --phone  Offer a link for a phone
      --svg  Print the login QR code as a standalone SVG image
      --browser  Open the page in a browser

    swarm open --no-browser
    swarm open N12
    swarm guide swarm-start

## `order`

    swarm order <text:text...> --zone:zone --task:task --file:file* --request:task --look? --budget:text --due:time --key:text
    creates a request with numbered requirement points, or adds points to one
    Right: work
    Requires personal confirmation.
      --zone  Which zone this belongs to
      --task  The related task
      --file  A file to include
      --request  Existing request task to add points to
      --look  Hold the plan for your approval before work starts
      --budget  The spending limit
      --due  When the work is due
      --key  Idempotency key for safe retries
      --dry  Preview without committing

    swarm order "1. Export PDF
    2. Export CSV" --zone core
    swarm guide swarm-person

## `page boot`

    swarm page boot --zone:zone --machine:machine --period --after --before:int
    a bounded snapshot of this window and its stream position
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --after  Stream event cursor to start after
      --before  Upper event sequence bound

    swarm page boot --zone core
    swarm guide swarm-start

## `page counts`

    swarm page counts --zone:zone --machine:machine --period
    totals by state for a window and an hourly breakdown of finished tasks
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use

    swarm page counts --zone core
    swarm guide swarm-start

## `page names`

    swarm page names --refs:text
    title and state of everything that a page speaks of, 200 at most
    Right: see
      --refs  Comma-separated references to name

    swarm page names --refs task/T9,zone/core
    swarm guide swarm-start

## `page parts`

    swarm page parts --of:(tasks,messages,files,sessions,log,troubles,runs) --zone:zone --machine:machine --period --state --kind --class --level:int --cluster --tag --from:int --to:int
    how many rows of a list lie in each zone, by kind, state and machine
    Right: see
      --of  Which list to count (tasks, messages, files, sessions, log, troubles, or runs)
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --state  Which states to include
      --kind  The kind of item
      --class  The category to include
      --level  Minimum event severity level number
      --cluster  A request or module with everything below it
      --tag  Which tag to match
      --from  Count from this moment on
      --to  Count up to this moment

    swarm page parts --of tasks
    swarm guide swarm-start

## `passkey begin`

    swarm passkey begin <id:notice> <operation:json>
    Ask for a one-use passkey confirmation on the signed-in page
    Right: see
    Requires personal confirmation.

    swarm passkey begin N12 '{"id":"N12","answer":"yes","rev":1}'
    swarm guide swarm-person

## `permit drop`

    swarm permit drop <id:int>
    revoke a permission
    Right: own
      --dry  Preview without committing

    swarm permit drop 9
    swarm guide swarm-team

## `permit list`

    swarm permit list --zone:zone
    permissions on this machine
    Right: own
      --zone  Which zone this belongs to

    swarm permit list
    swarm guide swarm-team

## `pi`

    swarm pi <action:(install,show,drop)> --from:text
    install, inspect, or drop the signed built-in Pi archive
    Right: own
      --from  Release URL or local mirror directory to install Pi from

    swarm pi install
    swarm pi show
    swarm pi drop
    swarm guide swarm-start

## `plan check`

    swarm plan check <book:local> --request:task
    what is wrong with a book, what it would change, what it may take
    Right: see
      --request  Request task this plan belongs to

    swarm plan check book.md --request T5
    swarm guide swarm-plan

## `plan load`

    swarm plan load <book:local> --request:task --base:int
    apply a task book or the difference from its active version
    Right: work
      --request  Request task this plan belongs to
      --base  What this change is based on

    swarm plan load book.md --request T5
    swarm guide swarm-plan

## `point add`

    swarm point add <request:task> <under:text> <words:text...>
    adds a finer sub-point under an existing point, by the assigned planner
    Right: work
      --dry  Preview without committing

    swarm point add T5 3 "Preserve undo history across restart"
    swarm guide swarm-person

## `point drop`

    swarm point drop <request:task> <n:text> <why:text...> --base!:int
    strikes a requirement point with a reason against its expected version
    Right: work
    Requires personal confirmation.
      --base  What this change is based on
      --dry  Preview without committing

    swarm point drop T5 3 "No longer needed" --base 1
    swarm guide swarm-person

## `point list`

    swarm point list <id:task> --state,
    the points of a request with results
    Right: see
      --state  Which states to include

    swarm point list T5
    swarm guide swarm-person

## `point mark`

    swarm point mark <request:task> <n:text> <mark:(later,already,no,same,note,impossible,none)> [why:text...] --instead:text --same:text --base!:int
    marks a point's disposition (proposed by work, binding by orderer)
    Right: work
      --instead  Alternative approach or replacement text
      --same  Existing point number that this point duplicates
      --base  What this change is based on
      --dry  Preview without committing

    swarm point mark T5 3 impossible "No platform API" --instead "Daily import" --base 1
    swarm guide swarm-person

## `point reopen`

    swarm point reopen <request:task> <n:text> <words:text...> --base!:int
    sends a completed requirement point back with updated wording
    Right: work
    Requires personal confirmation.
      --base  What this change is based on
      --dry  Preview without committing

    swarm point reopen T5 3 "The button is too small on a phone" --base 1
    swarm guide swarm-person

## `point set`

    swarm point set <request:task> <n:text> <words:text...> --base!:int
    rewrites the wording of a requirement point against its expected version
    Right: work
    Requires personal confirmation.
      --base  What this change is based on
      --dry  Preview without committing

    swarm point set T5 3 "Undo a deletion, also after a restart" --base 1
    swarm guide swarm-person

## `prefer add`

    swarm prefer add <when:rule> --only:text --first:text --never:text --why!:text --anyway? --zone:zone --ends:time
    choose who may work on matching tasks
    Right: own
      --only  Limit the choice to this
      --first  What to try first
      --never  What must not be used
      --why  Why this change is needed
      --anyway  Continue despite the warning
      --zone  Which zone this belongs to
      --ends  When this expires
      --dry  Preview without committing

    swarm prefer add 'priority == 1' --only blue --why review
    swarm guide swarm-resource

## `prefer drop`

    swarm prefer drop <id:int>
    remove a preference
    Right: own
      --dry  Preview without committing

    swarm prefer drop 4
    swarm guide swarm-resource

## `prefer list`

    swarm prefer list FILTERS
    rules for choosing who does what
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm prefer list
    swarm guide swarm-resource

## `price list`

    swarm price list --model:text
    effective dates and sources; unknown prices first for visible models
    Right: see
      --model  Which model to use

    swarm price list
    swarm guide swarm-resource

## `price set`

    swarm price set <model:text> --input!:num --read!:num --write!:num --output!:num --since!:time [why:text...]
    sets each price in USD per million tokens starting on the given day
    Right: admin
      --input  USD per million input tokens
      --read  USD per million cached-read tokens
      --write  USD per million cache-write tokens
      --output  USD per million output tokens
      --since  The beginning of the interval
      --dry  Preview without committing

    swarm price set gpt-5.6-luna --input 0.2 --read 0.02 --write 0.25 --output 1.2 --since 2026-12-01 "list of the provider"
    swarm guide swarm-resource

## `program add`

    swarm program add <name> --zone!:zone, --right:(see,say,work)=say --ends:time=90d --token? --title:text
    Give a script or bot an identity of its own
    Right: own
      --zone  Which zone this belongs to
      --right  The permission to grant
      --ends  Expiry time; defaults to the program lifetime at issuance, at most 90 days
      --token  Use a separate token
      --title  A title for this item

    swarm program add triage --zone core
    swarm guide swarm-script

## `program drop`

    swarm program drop <name:agent> [why:text...]
    End a program, its door and its token
    Right: own
      --dry  Preview without committing

    swarm program drop triage "no longer needed"
    swarm guide swarm-script

## `program list`

    swarm program list --all?
    Your programs, their permissions and expiry
    Right: own
      --all  Include every matching item

    swarm program list
    swarm guide swarm-script

## `program set`

    swarm program set <name:agent> --zone:zone, --right:(see,say,work) --ends:time --token?
    Change a program's zones or deadline, or rotate its token
    Right: own
      --zone  Which zone this belongs to
      --right  The permission to grant
      --ends  When this expires
      --token  Use a separate token

    swarm program set triage --ends 30d
    swarm guide swarm-script

## `proof list`

    swarm proof list FILTERS --about --state
    List proofs
    Right: see
      --about  What this proof describes
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm proof list
    swarm guide swarm-verify

## `proof show`

    swarm proof show <what:task|proof>
    Inspect a proof and its verdicts
    Right: see

    swarm proof show P8
    swarm guide swarm-verify

## `public off`

    swarm public off
    Close the member entrance and all of its connections
    Right: own
    Requires personal confirmation.

    swarm public off
    swarm guide swarm-team

## `public on`

    swarm public on <url> --port:int --bind=127.0.0.1 --pages? --guests? --from-header --ends:time
    Open the member entrance here; browser access is opt-in
    Right: own
    Requires personal confirmation.
      --port  Local TCP port to listen on (defaults to the tls:// URL port, or 4725 for wss://)
      --bind  Local IP address to bind (default 127.0.0.1)
      --pages  Also serve the web board over this wss:// front
      --guests  Allow read-only guest access on this wss:// front
      --from-header  Trusted reverse-proxy header with the visitor IP (loopback bind only)
      --ends  Close the entrance automatically at this time

    swarm public on wss://swarm.example.org/line
    swarm guide swarm-team

## `public show`

    swarm public show
    Show this installation's entrance and expiry
    Right: own

    swarm public show
    swarm guide swarm-team

## `pull list`

    swarm pull list FILTERS --repo --task:task --state:(draft,open,merged,closed)
    List linked pull requests
    Right: see
      --repo  The repository to use
      --task  The related task
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm pull list --zone core
    swarm guide swarm-git

## `read`

    swarm read <what:file...> --part:text --diff:int --merge:int --to:local --period:text
    read a version, compare edits or select a section
    Right: see
      --part  The part to read
      --diff  Compare with this version
      --merge  Competing side-by-side version number to merge
      --to  Local file path to write the entry to
      --period  Which chapter to use

    swarm read A12
    swarm guide swarm-context

## `repo free`

    swarm repo free <zone:zone> --repo
    resume a healthy landing queue
    Right: lead
      --repo  The repository to use
      --dry  Preview without committing

    swarm repo free core
    swarm guide swarm-git

## `repo get`

    swarm repo get <id:task> <folder:local>
    export a standalone copy into a new folder
    Right: see

    swarm repo get T12 ~/review-T12
    swarm guide swarm-git

## `repo hold`

    swarm repo hold <zone:zone> --repo <why:text...>
    freeze this repository's landing queue
    Right: lead
      --repo  The repository to use
      --dry  Preview without committing

    swarm repo hold core "release freeze"
    swarm guide swarm-git

## `repo issue`

    swarm repo issue [n:int] --zone:zone --repo --task:task --title:text
    link an issue to a task, or import an issue
    Right: work
      --zone  Which zone this belongs to
      --repo  The repository to use
      --task  The related task
      --title  A title for this item

    swarm repo issue 14 --zone core
    swarm guide swarm-git

## `repo land`

    swarm repo land <id:task> <why:text...>
    requeue a task for mandatory checks
    Right: lead
      --dry  Preview without committing

    swarm repo land T12 "checks green after rebase"
    swarm guide swarm-git

## `repo pull`

    swarm repo pull <id:task> --draft? --title:text
    open or update a pull request
    Right: work
      --draft  Keep this as a draft
      --title  A title for this item

    swarm repo pull T12 --draft
    swarm guide swarm-git

## `repo revert`

    swarm repo revert <id:task> <why:text...>
    submit a checked reversal of a landed task
    Right: lead

    swarm repo revert T12 "p95 regression on main"
    swarm guide swarm-git

## `repo set`

    swarm repo set <zone:zone> --name --path:local --subpath --base --into --remote --protected? --on:resource* --pulls:(none,draft,open)=none --merge:(merge,squash,rebase)=merge --before:rule --batch:int=8 --land-minutes:int=10 --author:(person,agent)=person --coauthor? --show-model? --sign --hook-secret --submodules? --lfs? --bisect:check --detection:num --probes:int --auto-revert?
    bind a zone to a local Git repository and its landing policy
    Right: admin
      --name  What to call it
      --path  The path on this machine
      --subpath  The folder in the repository
      --base  Base branch name to branch from
      --into  Where to merge the work
      --remote  Which remote to use
      --protected  Protect the target branch
      --on  Resources allowed to run checks for this repository
      --pulls  How to open pull requests
      --merge  How to integrate landed changes (merge, squash, or rebase)
      --before  Rule required to pass before landing
      --batch  Maximum changes to test together in one landing batch
      --land-minutes  How long landing may take
      --author  Who writes the commit
      --coauthor  Include a co-author
      --show-model  Name the model used
      --sign  Which signing identity to use
      --hook-secret  The hook credential to use
      --submodules  Include submodules
      --lfs  Use large file storage
      --bisect  Select an approved free regression check for finding a broken landing
      --detection  Minimum probability that an independent run catches the regression
      --probes  Maximum number of fresh runs per diagnosis
      --auto-revert  Queue a checked undo only after an independent passing inverse

    swarm repo set core --path ~/logbook --base main --remote orbit/logbook --merge squash
    swarm guide swarm-git

## `repo show`

    swarm repo show --zone:zone --repo
    Show the configured repository and branches
    Right: see
      --zone  Which zone this belongs to
      --repo  The repository to use

    swarm repo show --zone core
    swarm guide swarm-git

## `resource add`

    swarm resource add <name:text> --type:type=thing --jobs:int=1 --has:text, --zone:zone
    count a limited resource
    Right: own
      --type  Resource type
      --jobs  How many jobs can run
      --has  Capability tags this resource provides
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm resource add staging --jobs 1
    swarm guide swarm-resource

## `resource drop`

    swarm resource drop <id:resource>
    remove an unused counted resource
    Right: own
      --dry  Preview without committing

    swarm resource drop bench
    swarm guide swarm-resource

## `resource list`

    swarm resource list --zone:zone --machine:machine --period --type:text --since:time --until:time --limit:int --page --cluster:text --outside? --person:person --free?
    lists the resources you can use
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results
      --person  Which person to include
      --free  Only available resources

    swarm resource list --free
    swarm guide swarm-resource

## `resource off`

    swarm resource off <id:resource> --at:time --for:span --now? [why:text...]
    drain a resource before planned maintenance
    Right: own
      --at  When planned maintenance starts
      --for  How long to keep the resource drained
      --now  Act immediately
      --dry  Preview without committing

    swarm resource off here update
    swarm guide swarm-resource

## `resource on`

    swarm resource on <id:resource>
    take new work again
    Right: own
      --dry  Preview without committing

    swarm resource on here
    swarm guide swarm-resource

## `resource set`

    swarm resource set <id:resource> --most:text --keep:text --same:resource
    limits what the swarm may take of a resource
    Right: own
      --most  Maximum share the swarm may take (for example cores=4)
      --keep  Reserve kept free for the host
      --same  Account resource that shares the same underlying account
      --dry  Preview without committing

    swarm resource set here --most cores=4
    swarm guide swarm-resource

## `resource show`

    swarm resource show <id:resource>
    shows capacity, limits and recent load
    Right: see

    swarm resource show here
    swarm guide swarm-resource

## `restart`

    swarm restart
    Reload the running hub
    Right: own

    swarm restart
    swarm guide swarm-start

## `run`

    swarm run <command:text...> --zone:zone --task:task --label:text --env:type --on:resource --cores:num=1 --memory:num=2 --minutes:num=10 --read:type=tests --keep?
    Run a command with the declared limits
    Right: work
      --zone  Which zone this belongs to
      --task  The related task
      --label  A short name for this run
      --env  Environment to use (default: here for local owner; work, clean or folder for agents)
      --on  Machine resource to run on (see swarm resource list)
      --cores  How many CPU cores to reserve
      --memory  How much memory to reserve
      --minutes  How many minutes to allow
      --read  Output reader type (for example tests or exit)
      --keep  Retain the run workspace on failure

    swarm run 'node --test'
    swarm guide swarm-verify

    run        list show stop

## `run list`

    swarm run list FILTERS --task:task --state
    List command runs and their results
    Right: see
      --task  The related task
      --state  Which states to include
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm run list --state failed
    swarm guide swarm-verify

## `run show`

    swarm run show <id:run> --log? --tail:int --from:int
    Read one run and a bounded log excerpt
    Right: see
      --log  Show the log
      --tail  How many lines from the end
      --from  Offset in the run log to start reading from

    swarm run show R4 --log
    swarm guide swarm-verify

## `run stop`

    swarm run stop <id:run> <why:text...>
    stop a waiting or running command
    Right: work
      --dry  Preview without committing

    swarm run stop R4 'Wrong input'
    swarm guide swarm-verify

## `say`

    swarm say <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent? --history:json
    tells something that can wait; wakes nobody
    Right: say
      --to  Who receives it
      --zone  Which zone this belongs to
      --re  Which message to answer
      --task  The related task
      --file  A file to include
      --at  Time to deliver a scheduled message
      --when  Rule that triggers sending a scheduled message
      --every  How often to repeat
      --until  Rule that stops repeating a scheduled message
      --most  Maximum number of scheduled deliveries
      --replaces  What this takes the place of
      --urgent  Ask for immediate attention
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm say "@ben The parser is in A12."
    swarm guide swarm-message

## `secret allow`

    swarm secret allow <name> --zone!:zone* --for! --ends:time
    Allow a specific use of a secret on its owner's machine
    Right: own
    Requires personal confirmation.
      --zone  Which zone this belongs to
      --for  Allowed check, tool, or command target (for example check/C4)
      --ends  When this expires
      --dry  Preview without committing

    swarm secret allow DEPLOY --zone docs --for check/C4
    swarm guide swarm-team

## `secret deny`

    swarm secret deny <name>
    Withdraw permission to use a secret on this machine
    Right: own
    Requires personal confirmation.
      --dry  Preview without committing

    swarm secret deny DEPLOY
    swarm guide swarm-team

## `secret list`

    swarm secret list
    List approved uses and expiry times without showing values
    Right: own

    swarm secret list
    swarm guide swarm-team

## `seen`

    swarm seen <ids:message...> --handed?
    mark messages handed or read on this device
    Right: see
      --handed  Confirm delivery to the recipient
      --dry  Preview without committing

    swarm seen 58 --handed
    swarm guide swarm-message

## `send`

    swarm send <type:type> <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --set* --data:json --recommend --because:text --propose:text --due:time --wait:span --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent? --history:json
    sends a message of any type; swarm type list shows them
    Right: say
      --to  Who receives it
      --zone  Which zone this belongs to
      --re  Which message to answer
      --task  The related task
      --file  A file to include
      --set  A field and its value
      --data  Structured fields to include
      --recommend  Which option you recommend
      --because  Why this is recommended
      --propose  What you propose
      --due  When the work is due
      --wait  How long to wait for an answer
      --at  Time to deliver a scheduled message
      --when  Rule that triggers sending a scheduled message
      --every  How often to repeat
      --until  Rule that stops repeating a scheduled message
      --most  Maximum number of scheduled deliveries
      --replaces  What this takes the place of
      --urgent  Ask for immediate attention
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm send vote "@core/* Which parser?" --set options=small,fast
    swarm guide swarm-message

## `server`

    swarm server [action:text...] --approve? --import? --yes? --erased:text --ack-gap?
    Check health, back up, or restore into an empty root
    Right: own
      --approve  Approve the pending access review
      --import  Read the backup key from standard input
      --yes  Confirm permanent server retirement
      --erased  Path to the erasure records
      --ack-gap  Acknowledge missing erasure history

    swarm server
    swarm server leave
    swarm server try
    swarm server restore /path/to/backup
    swarm server backup-key show
    swarm server access-review
    swarm server retire --yes
    swarm guide swarm-start

    server     backup backups check drill export fetch handoff inherit key leave move rest retire show

## `server backup`

    swarm server backup --why:text=hand
    creates and trial-verifies a consistent backup right now
    Right: admin
      --why  Why this change is needed

    swarm server backup
    swarm guide swarm-trouble

## `server backups`

    swarm server backups
    lists verified local backups with sizes, dates and sync status
    Right: admin

    swarm server backups
    swarm guide swarm-trouble

## `server check`

    swarm server check --full?
    checks database integrity in a child process
    Right: admin
      --full  Run full SQLite integrity check instead of quick check

    swarm server check --full
    swarm guide swarm-trouble

## `server drill`

    swarm server drill --on:flag --now:flag
    Run monthly fault drills on a disposable example or turn them off
    Right: own
    Requires personal confirmation.
      --on  Where to run
      --now  Act immediately

    swarm server drill --on
    swarm server drill --on --now
    swarm guide swarm-trouble

## `server export`

    swarm server export <directory:local> --yes?
    exports an open-format archive to a fresh local directory
    Right: own
    Requires personal confirmation.
      --yes  Confirm that you read the warning

    swarm server export /path/to/archive --yes
    swarm guide swarm-trouble

## `server fetch`

    swarm server fetch <backup:local> <ref>
    imports one item from a verified backup as a new entry
    Right: own
    Requires personal confirmation.

    swarm server fetch state/backups/2026-12-31 T14
    swarm guide swarm-trouble

## `server handoff`

    swarm server handoff <directory:local> --confirm:text
    Review shared zones, tasks and announcements; confirm the digest to pack them
    Right: own
    Requires personal confirmation.
      --confirm  Confirm the stated consequence

    swarm server handoff /path/to/package
    swarm guide swarm-trouble

## `server inherit`

    swarm server inherit <directory:local> <digest>
    Take over approved zones and history on a fresh installation
    Right: own
    Requires personal confirmation.

    swarm server inherit /path/to/package DIGEST
    swarm guide swarm-trouble

## `server key`

    swarm server key --next? --cutover? --now? --disconnect?
    rotates server TLS identity with confirmed dual-pin overlap
    Right: own
    Requires personal confirmation.
      --next  Stage the next TLS key before cutover
      --cutover  Begin using the new key
      --now  Act immediately
      --disconnect  Cut unacknowledged devices and require re-invite during cutover

    swarm server key --next
    swarm server key --cutover
    swarm server key --cutover --disconnect
    swarm guide swarm-trouble

## `server leave`

    swarm server leave
    Unlink this member device from its server while keeping local tools
    Right: own

    swarm server leave
    swarm guide swarm-start

## `server move`

    swarm server move <hub:end>
    migrates zones and leadership step-by-step to a paired peer hub
    Right: admin
    Requires personal confirmation.

    swarm server move peer-b
    swarm guide swarm-trouble

## `server rest`

    swarm server rest --on? --off?
    switches rest mode on or off and resets crashes on --off
    Right: admin
      --on  Put the server into read-only rest mode
      --off  Turn this off
      --dry  Preview without committing

    swarm server rest --off
    swarm guide swarm-trouble

## `server retire`

    swarm server retire --yes?
    notify connected machines and permanently retire this server after export
    Right: own
    Requires personal confirmation.
      --yes  Confirm that you read the warning

    swarm server retire --yes
    swarm guide swarm-trouble

## `server show`

    swarm server show
    shows cached server health, memory, disk, WAL, backups and probes
    Right: admin

    swarm server show
    swarm guide swarm-trouble

## `service`

    swarm service [action:(on,off,show)=show] --boot:flag --control? --label:text
    manage user startup service or prepare --boot system commands
    Right: own
      --boot  Print system boot service commands
      --control  Apply the change to the running service
      --label  Custom service label (such as org.example.swarm)

    swarm service show
    swarm service on
    swarm service on --boot
    swarm guide swarm-start

## `set`

    swarm set <name> [value:text...] --zone:zone
    Change a setting here or for a zone; omit the value to reset it
    Right: admin
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm set callRate 40
    swarm guide swarm-start

## `setting list`

    swarm setting list [words:text...]
    Settings, their current value and preset
    Right: admin

    swarm setting list disk
    swarm guide swarm-start

## `settle`

    swarm settle <id:notice> [answer:text...] --yours? --notmine? --point:text* --keep:(exact,alike) --in:zone|task|machine --most:int --ends:time --rev:int --instead?
    answers an open notice (interactive terminal or browser), or amends with --instead
    Right: see
      --yours  Let the agent decide (use its recommendation)
      --notmine  Hand the question back to the zone lead (not for me)
      --point  Send back a point of a finished request: N=reason
      --keep  Save as a standing answer (exact or alike)
      --in  Scope where a standing answer applies
      --most  Maximum times a standing answer may apply
      --ends  When a standing answer expires
      --rev  Revision number you read (filled automatically after swarm notice show)
      --instead  Amend a notice that is already settled
      --dry  Preview without committing

    swarm settle N12 small "Keep the tests" --rev 2
    swarm guide swarm-person

## `share add`

    swarm share add <id:resource> <whom:address> --most!:text --hours:text --ends:time --yes?
    lend a local resource within a limit
    Right: own
    Requires personal confirmation.
      --most  Maximum capacity of the resource to lend
      --hours  Allowed local hours window (for example "22:00-07:00")
      --ends  When this expires
      --yes  Confirm that you read the warning
      --dry  Preview without committing

    swarm share add studio core --most cores=4,memory=8
    swarm guide swarm-resource

## `share drop`

    swarm share drop <id:resource> <whom:address> --now?
    stop lending
    Right: own
      --now  Act immediately
      --dry  Preview without committing

    swarm share drop here core
    swarm guide swarm-resource

## `share list`

    swarm share list FILTERS
    what is lent and what remains
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm share list
    swarm guide swarm-resource

## `skill list`

    swarm skill list FILTERS
    show current skills and their observed results
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm skill list --zone core
    swarm guide swarm-context

## `sky replay`

    swarm sky replay --zone:zone --machine:machine --period --since:time --until:time --part:(message,event)
    what happened between two moments: the record behind the picture of the Overview
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --since  The beginning of the interval
      --until  When the interval ends
      --part  Only the words of its messages or log rows

    swarm sky replay --zone core
    swarm guide swarm-start

## `standing drop`

    swarm standing drop <id:int>
    lifts a standing answer rule so future notices ask again
    Right: own
      --dry  Preview without committing

    swarm standing drop 3
    swarm guide swarm-person

## `standing list`

    swarm standing list
    his standing answers with their use
    Right: own

    swarm standing list
    swarm guide swarm-person

## `state`

    swarm state --zone:zone --machine:machine
    Work, people, machines and decisions in this window
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include

    swarm state
    swarm state --zone core
    swarm guide swarm-start

## `stats check`

    swarm stats check --since:time --until:time
    compares retained hours with original rows and repairs complete differences
    Right: admin
      --since  The beginning of the interval
      --until  When the interval ends
      --dry  Preview without committing

    swarm stats check --since 24h
    swarm guide swarm-team

## `stats close`

    swarm stats close <month:text>
    verifies and closes a month, writes scoped reports, strips aged detail
    Right: admin

    swarm stats close 2026-11
    swarm guide swarm-team

## `stats mark`

    swarm stats mark <title:text...> --zone:zone --at:time
    records a visible change mark for before-and-after comparisons
    Right: work
      --zone  Which zone this belongs to
      --at  Timestamp for this change mark (defaults to now)
      --dry  Preview without committing

    swarm stats mark "switched default model" --zone core
    swarm guide swarm-team

## `stats show`

    swarm stats show [names:text...] FILTERS --module:task --tag:type --model:text --role:type --session:agent --task:task --class:text --code:text --thing:text --check:text --person:text --author:text --cut:int --hours:int --last:int --from:int --to:int --span:span --tab --by:(zone,module,type,tag,size,class,model,harness,role,person,account,machine,check,rule,origin,cause,version,system,how,code,thing,level,by,kind,task,session,all) --step:(auto,quarter,hour,day,week)=auto --tz:text --mark:int
    figures of a zone, a module or a span, with what they rest on
    Right: see
      names  Use usage, window or series, or choose up to twelve figures: progress, accepted, modules, flow, open, first, rounds, checks, testers, cost.task, cost, tokens, hit, context, allowance, messages, delivery, answers, guard, missed, agents, models, load, faults, mended, log, fleet.installs, fleet.use, fleet.faults, fleet.quality.
      --module  The group of tasks to include
      --tag  Which tag to match
      --model  Which model to use
      --role  Which role to use
      --session  The agent session to include
      --task  The related task
      --class  The category to include
      --code  The code to match
      --thing  The item to look up
      --check  Filter figures by check ID or name
      --person  Which person to include
      --author  Filter figures by commit or task author
      --cut  Upper event sequence bound for consistent log snapshots
      --hours  How many hours to include
      --last  How many groups to list
      --from  Start timestamp (ms)
      --to  End timestamp (ms)
      --span  Time before the end to include
      --tab  Saved view or preset name
      --by  How to group the figures
      --step  Time bucket size (auto, quarter, hour, day, or week)
      --tz  The time zone for the clock
      --mark  Change mark sequence number to compare before and after
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm stats
    swarm stats show flow --zone core --since 7d
    swarm stats show first --by model
    swarm stats show usage --by model --hours 24
    swarm stats show window --by zone
    swarm stats show series --by model
    swarm guide swarm-team

## `talk find`

    swarm talk find [words:text...] --agent:agent --harness:text --machine:machine --since:time --limit:int=8
    find a conversation by its words
    Right: work
      --agent  The agent to include
      --harness  Which harness to run
      --machine  Which machine to include
      --since  The beginning of the interval
      --limit  How many rows to return

    swarm talk find "importer"
    swarm guide swarm-context

## `talk list`

    swarm talk list [words:text...] --agent:agent --harness:text --machine:machine --since:time --limit:int=8
    list the newest conversations
    Right: work
      --agent  The agent to include
      --harness  Which harness to run
      --machine  Which machine to include
      --since  The beginning of the interval
      --limit  How many rows to return

    swarm talk list
    swarm guide swarm-context

## `talk read`

    swarm talk read <id:text> --page:text --limit:int=20
    read an authorized conversation on the machine that keeps it
    Right: work
      --page  Continue from the last answer
      --limit  How many rows to return

    swarm talk read main/pi/abc
    swarm guide swarm-context

## `task accept`

    swarm task accept <id:task> <why:text...>
    record an exception without overriding a person or a landing check
    Right: lead
      --dry  Preview without committing

    swarm task accept T9 "good enough for the demo"
    swarm guide swarm-task

## `task add`

    swarm task add <title:text...> --zone!:zone --type:type --tags:type, --done:text* --set:text* --line:text* --parent:task --history:json
    adds one task: new work, a fault, a second thought
    Right: work
      --zone  Which zone this belongs to
      --type  Task type
      --tags  Which tags to apply
      --done  What counts as finished
      --set  A field and its value
      --line  Task book field line (for example 'needs: T1')
      --parent  The parent task
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm task add "Import loses the last line" --zone core --type fix --tags bug
    swarm guide swarm-task

## `task chain`

    swarm task chain <id:task>
    all that comes before and after a task
    Right: see

    swarm task chain T12
    swarm guide swarm-task

## `task drop`

    swarm task drop <id:task> <why:text...> --defer?
    it will not be done
    Right: work
      --defer  Pause first and drop after the undo window
      --dry  Preview without committing

    swarm task drop T14 "nobody needs it"
    swarm guide swarm-task

## `task fail`

    swarm task fail <id:task> <text:text...> --file:local* --history:json
    your verdict as its tester: what is wrong, how you saw it, what you expected
    Right: work
      --file  A file to include
      --history  Shared session ID, citations and assignment preconditions

    swarm task fail T9 "Loses the last line"
    swarm guide swarm-task

## `task free`

    swarm task free <id:task>
    resume a paused task or start a new round after a failed check
    Right: work
      --dry  Preview without committing

    swarm task free T11
    swarm guide swarm-task

## `task give`

    swarm task give <id:task> <to:agent>
    pass a task and its pack to another session
    Right: lead
      --dry  Preview without committing

    swarm task give T12 @ben
    swarm guide swarm-resource

## `task graph`

    swarm task graph FILTERS
    what can begin, what holds most up, the longest chain
    Right: see
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm task graph --zone core
    swarm guide swarm-task

## `task hand`

    swarm task hand <id:task> [note:text...] --commit:text --file:local* --learned:text --used:file* --wrong:file* --history:json
    hand in committed work for verification
    Right: work
      --commit  The commit that contains the work
      --file  A file to include
      --learned  What this work taught you
      --used  What helped with the work
      --wrong  Which files need correction
      --history  Shared session ID, citations and assignment preconditions

    swarm task hand T12 "Reads a line of every kind"
    swarm guide swarm-task

## `task hold`

    swarm task hold <id:task> [why:text...]
    pause the task until it is freed
    Right: work
      --dry  Preview without committing

    swarm task hold T12
    swarm guide swarm-task

## `task list`

    swarm task list FILTERS --state:text, --tag:type --module:task --chain:task --owner:agent --mine? --all?
    tasks, the most pressing first
    Right: see
      --state  Which states to include
      --tag  Which tag to match
      --module  The group of tasks to include
      --chain  The task chain to show
      --owner  Who owns it
      --mine  Only items assigned to you
      --all  Include every matching item
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm task list --zone core
    swarm guide swarm-task

## `task pass`

    swarm task pass <id:task> <text:text...> --file:local* --saw:text* --history:json
    your verdict as its tester: it does what it has to; say what you ran
    Right: work
      --file  A file to include
      --saw  What you observed
      --history  Shared session ID, citations and assignment preconditions

    swarm task pass T9 "Tried empty, one line and 1 GB" --saw result:1
    swarm guide swarm-task

## `task reopen`

    swarm task reopen <id:task> <why:text...>
    return finished work to the queue and tell its author why
    Right: work
      --dry  Preview without committing

    swarm task reopen T9 "fails on empty files"
    swarm guide swarm-task

## `task set`

    swarm task set <id:task> --line:text* --set:text* --remove:text,
    changes lines of a task, written as in the book
    Right: work
      --line  Task book field line to set (for example 'most: 5')
      --set  A field and its value
      --remove  What to remove
      --dry  Preview without committing

    swarm task set T12 --line 'most: 5'
    swarm guide swarm-task

## `task show`

    swarm task show <id:task> --period --rounds:text
    the current round and outstanding conditions; --rounds all for the full sheet and history
    Right: see
      --period  Which chapter to use
      --rounds  Which rounds to include

    swarm task show T12
    swarm guide swarm-task

## `task split`

    swarm task split <id:task> <book:local> --keep:text
    split your work from a task book and keep the first ready part or --keep ID
    Right: work
      --keep  Subtask ID from the book to keep assigned to you
      --dry  Preview without committing

    swarm task split T12 parts.md
    swarm guide swarm-resource

## `task take`

    swarm task take <id:task> --history:json
    take a ready task and its whole pack
    Right: work
      --history  Shared session ID, citations and assignment preconditions
      --dry  Preview without committing

    swarm task take T14
    swarm guide swarm-resource

## `telemetry off`

    swarm telemetry off
    turns off daily telemetry and discards pending sends and unsent counts
    Right: admin
      --dry  Preview without committing

    swarm telemetry off
    swarm guide swarm-script

## `telemetry on`

    swarm telemetry on
    enables daily anonymous telemetry for the swarm; requires personal proof
    Right: admin
      --dry  Preview without committing

    swarm telemetry on
    swarm guide swarm-script

## `telemetry show`

    swarm telemetry show
    shows telemetry status, exact frozen next report if any, and recent outcomes
    Right: admin

    swarm telemetry show
    swarm guide swarm-script

## `thread`

    swarm thread <n:message> --period
    a whole discussion, by the number of any message in it
    Right: see
      --period  Which chapter to use

    swarm thread 58
    swarm guide swarm-message

## `top`

    swarm top --zone:zone --tab:(agents,tasks,mail)=agents
    event-driven ANSI terminal dashboard over Unix socket stream
    Right: see
      --zone  Which zone this belongs to
      --tab  Which page to open

    swarm top
    swarm top --zone core --tab tasks
    swarm guide swarm-start

## `translate`

    swarm translate <period>
    queue only the task titles that have no Chinese title in this chapter
    Right: lead
      --dry  Preview without committing

    swarm translate release-1
    swarm guide swarm-context

## `trouble add`

    swarm trouble add <what:text...> --thing:text --class:(machine,network,allowance,provider,refusal,hang,crash,test,repository,hub,data,access) --zone:zone --task:task --urgent?
    reports a fault that the hub cannot observe directly
    Right: say
      --thing  Affected entity reference (for example machine/studio)
      --class  Trouble category
      --zone  Which zone this belongs to
      --task  The related task
      --urgent  Ask for immediate attention
      --dry  Preview without committing

    swarm trouble add Network unavailable --class network --zone core
    swarm guide swarm-trouble

## `trouble close`

    swarm trouble close <id:trouble> <why:text...> --false?
    closes a trouble as left or false alarm
    Right: lead
      --false  Mark it as a false alarm
      --dry  Preview without committing

    swarm trouble close 7 planned maintenance --false
    swarm guide swarm-trouble

## `trouble fix`

    swarm trouble fix <id:trouble> <how:text...> --run:run --patch:local
    submits a remedy with its independent proof run
    Right: work
      --run  The related run
      --patch  The patch to apply
      --dry  Preview without committing

    swarm trouble fix 7 restored the index --run R31
    swarm guide swarm-trouble

## `trouble join`

    swarm trouble join <id:trouble> <cause:trouble> [why:text...]
    marks one trouble as standing behind another
    Right: work
      --dry  Preview without committing

    swarm trouble join 8 7 same outage
    swarm guide swarm-trouble

## `trouble list`

    swarm trouble list FILTERS --class --state --thing:text --all?
    open troubles, those needing a person first
    Right: see
      --class  The category to include
      --state  Which states to include
      --thing  The item to look up
      --all  Include every matching item
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm trouble list --class provider
    swarm guide swarm-trouble

## `trouble note`

    swarm trouble note <id:trouble> <text:text...>
    adds a finding to a trouble
    Right: work
      --dry  Preview without committing

    swarm trouble note 7 The link is back
    swarm guide swarm-trouble

## `trouble part`

    swarm trouble part <id:trouble> [why:text...]
    detaches a trouble so it stands on its own
    Right: work
      --dry  Preview without committing

    swarm trouble part 8 independent cause
    swarm guide swarm-trouble

## `trouble quiet`

    swarm trouble quiet <thing:text> --ends!:time --zone:zone [why:text...]
    announces a maintenance silence for a thing (up to 7 days)
    Right: lead
      --ends  When this expires
      --zone  Which zone this belongs to
      --dry  Preview without committing

    swarm trouble quiet machine/studio --ends 1h --zone core
    swarm guide swarm-trouble

## `trouble retry`

    swarm trouble retry <id:trouble>
    wakes the original retry owner under all limits
    Right: work
      --dry  Preview without committing

    swarm trouble retry 7
    swarm guide swarm-trouble

## `trouble send`

    swarm trouble send <id:trouble> --preview --yes?
    previews or confirms sending a scrubbed crash report to the makers
    Right: admin
    Requires personal confirmation.
      --preview  Show what would change
      --yes  Confirm that you read the warning
      --dry  Preview without committing

    swarm trouble send 7
    swarm guide swarm-trouble

## `trouble show`

    swarm trouble show <id:trouble> --log? --rows?
    the cause, affected work, evidence and repair steps
    Right: see
      --log  Show the log
      --rows  Include related affected tasks, sessions, and troubles

    swarm trouble show 7 --log
    swarm guide swarm-trouble

## `type add`

    swarm type add <file:local> --zone:zone --prefix --next?
    adds a type or the next version from a file or pack
    Right: say
      --zone  Which zone this belongs to
      --prefix  The prefix for new names
      --next  Add as the next version of an existing type
      --dry  Preview without committing

    swarm type add standup.json --zone core
    swarm guide swarm-type

## `type allow`

    swarm type allow <type:type> --no? --ticket --confirmed
    reviews or confirms what a type starts on this machine
    Right: own
      --no  Decline this change
      --ticket  One-use ticket from the local preview.
      --confirmed  Digest of the exact actions shown in the preview.
      --dry  Preview without committing

    swarm type allow env/python
    swarm guide swarm-type

## `type drop`

    swarm type drop <type:type> <why:text...>
    stops new uses without changing open items
    Right: work
      --dry  Preview without committing

    swarm type drop message/standup we use the relay
    swarm guide swarm-type

## `type list`

    swarm type list FILTERS [words:text...] --board --all?
    lists types and how they differ
    Right: see
      --board  Type board to filter (for example message, task, context, notice)
      --all  Include every matching item
      --zone  Which zone this belongs to
      --machine  Which machine to include
      --period  Which chapter to use
      --type  The kind of item to include
      --since  The beginning of the interval
      --until  When the interval ends
      --limit  How many rows to return
      --page  Continue from the last answer
      --cluster  Narrow the results to a request, pack or task kind
      --outside  Exclude isolated zones from the results

    swarm type list --board message
    swarm guide swarm-type

## `type show`

    swarm type show <type:type> --file? --pack?
    shows the inherited rules, fields and use of one type
    Right: see
      --file  Print the raw JSON definition
      --pack  Show every type in the pack

    swarm type show message/vote
    swarm guide swarm-type

## `type try`

    swarm type try <file:local> --zone:zone --of:type --since:time=30d
    plays a candidate over finished items visible to you
    Right: say
      --zone  Which zone this belongs to
      --of  Existing type whose finished items to replay
      --since  The beginning of the interval

    swarm type try standup.json --since 14d
    swarm guide swarm-type

## `uninstall`

    swarm uninstall --detach:text --confirm-path:text --keep-data:flag --remove-data:flag --force:flag --yes:flag
    cleanly uninstall owned files or detach a stopped board registration
    Right: own
      --detach  Unregister the specified board
      --confirm-path  The exact board path to detach
      --keep-data  Keep board data (default)
      --remove-data  Also delete board data, worktrees and keychain entries
      --force  Deprecated; does not bypass the unsaved git work audit
      --yes  Confirm that you read the warning

    swarm uninstall
    swarm uninstall --remove-data
    swarm uninstall --detach /path/to/board
    swarm guide swarm-start

## `up`

    swarm up
    Start the keeper and the hub, even after a deliberate stop
    Right: own

    swarm up
    swarm guide swarm-start

## `update`

    swarm update --to --channel:(stable,beta) --from:text --back:flag --check:flag --bundle:local --all:flag
    check, stage, verify, trial, switch, roll back or export offline bundle
    Right: own
      --to  Target release version to install
      --channel  Which releases to follow
      --from  Release URL or local mirror directory
      --back  Roll back to the previously installed version
      --check  Check whether an update is available without installing
      --bundle  The package to use
      --all  Switch all registered boards together

    swarm update --check
    swarm update --back
    swarm update --bundle ./mirror
    swarm guide swarm-start

## `vault export`

    swarm vault export <zone:zone> <to:local>
    export the visible version history to a new local folder
    Right: see

    swarm vault export core backup
    swarm guide swarm-context

## `vault import`

    swarm vault import <from:local> --zone!:zone
    import a checked version history into a vault
    Right: lead
      --zone  Which zone this belongs to

    swarm vault import backup --zone archive
    swarm guide swarm-context

## `vault list`

    swarm vault list [zone:zone]
    list entries and bytes by type
    Right: see

    swarm vault list core
    swarm guide swarm-context

## `vault open`

    swarm vault open <id:text> [title:text...] --types:type, --quota:int --old:int --isolated? --home
    open a standalone vault for entries (never an assignment target)
    Right: lead
      --types  Which types are allowed
      --quota  How much space is allowed
      --old  How many old versions to keep
      --isolated  Keep this zone separate
      --home  Where this lives

    swarm vault open core.archive "Archive" --quota 512
    swarm guide swarm-team

## `vault set`

    swarm vault set <id:zone> --types:type, --quota:int --old:int
    set allowed entry types, storage quota (MB) and thinning age (days) on a vault
    Right: lead
      --types  Which types are allowed
      --quota  How much space is allowed
      --old  How many old versions to keep
      --dry  Preview without committing

    swarm vault set core.archive --quota 1024
    swarm guide swarm-team

## `version`

    swarm version
    installed version, protocol range, Node version and active channel
    Right: see

    swarm version
    swarm guide swarm-start

## `wait`

    swarm wait --for:rule --timeout:int=540
    waits for mail or a condition without polling, then prints the result
    Right: see
      --for  Rule expression to wait until true
      --timeout  How long to wait

    swarm wait --timeout 60
    swarm guide swarm-message

## `watch`

    swarm watch <name:agent>
    follow the words and steps you can read without taking control
    Right: see

    swarm watch ben
    swarm guide swarm-team

## `why`

    swarm why <what:message|task|file|check|run|type>
    shows visible reasons for a wait or a decision
    Right: see

    swarm why T12
    swarm guide swarm-type

## `withdraw`

    swarm withdraw <n:message> <why:text...>
    takes back what is planned or still open
    Right: say
      --dry  Preview without committing

    swarm withdraw 58 "solved in the meantime"
    swarm guide swarm-message

## `write`

    swarm write <where:place> [source:local|--text|--copy|--back] [why:text...] --text:text --copy:file --back:int --base:int, --type:type --title:text --name:text --zone:zone --task:task --tell:address, --replaces:file --set* --propose? --history:json
    write a new entry or a version at an address
    Right: say
      --text  The text to use
      --copy  The entry to copy
      --back  The version to restore
      --base  What this change is based on
      --type  Entry type
      --title  A title for this item
      --name  What to call it
      --zone  Which zone this belongs to
      --task  The related task
      --tell  Who should hear about it
      --replaces  What this takes the place of
      --set  A field and its value
      --propose  Write as a proposal for review instead of updating head
      --history  Shared session ID, citations and assignment preconditions

    swarm write core:/plan.md --text "A first draft"
    swarm guide swarm-context

## `zone close`

    swarm zone close <id:zone> [why:text...] --anyway?
    closes a zone; with --anyway also drops open tasks and closes child zones
    Right: lead
      --anyway  Continue despite the warning
      --dry  Preview without committing

    swarm zone close core.parser "done"
    swarm guide swarm-team

## `zone health`

    swarm zone health [id:zone]
    organisational health metrics and signals for a visible zone subtree
    Right: see

    swarm zone health core
    swarm guide swarm-team

## `zone list`

    swarm zone list [id:zone] --all? --machine:machine --period
    tree rows with effective limits and visible own/all rollups
    Right: see
      --all  Include every matching item
      --machine  Which machine to include
      --period  Which chapter to use

    swarm zone list
    swarm guide swarm-team

## `zone move`

    swarm zone move <zone:zone> --home!:text
    Hand a zone to another full copy
    Right: admin
      --home  Where this lives

    swarm zone move docs --home studio
    swarm guide swarm-team

## `zone open`

    swarm zone open <id:text> [title:text...] --zh:text --goal:text --isolated? --keep? --most:int --joins:(near,free,ask)=near --home
    open a zone or a part; --home chooses its hub and --isolated keeps its work private
    Right: work
      --zh  The title in Chinese
      --goal  What to achieve
      --isolated  Keep this zone separate
      --keep  Keep this zone open after all tasks finish (disable auto-close)
      --most  Maximum concurrent agents in this zone
      --joins  How people may join
      --home  Machine ID that hosts this zone

    swarm zone open core.parser "Parser" --most 6
    swarm guide swarm-team

## `zone set`

    swarm zone set <id:zone> --title:text --zh:text --goal:text --most --isolated:flag --keep:flag --joins:(near,free,ask) --chief --retention:json --yes?
    changes a zone
    Right: lead
      --title  A title for this item
      --zh  The title in Chinese
      --goal  What to achieve
      --most  Maximum concurrent agents in this zone (or auto)
      --isolated  Keep this zone separate
      --keep  Keep this zone open after all tasks finish (disable auto-close)
      --joins  How people may join
      --chief  Who is in charge
      --retention  How long to keep each kind
      --yes  Confirm that you read the warning
      --dry  Preview without committing

    swarm zone set core --most 6
    swarm guide swarm-team

## `zone shape`

    swarm zone shape <id:zone> --to:place --apply? --under:zone
    export a zone tree without sessions or secrets, or apply a saved shape under --under
    Right: see
      --to  Library file address to export to or apply from
      --apply  Apply the proposed change
      --under  The new parent zone
      --dry  Preview without committing

    swarm zone shape core --to core:shape.json
    swarm zone shape core --to core:shape.json --apply --under v2 --dry
    swarm guide swarm-team
