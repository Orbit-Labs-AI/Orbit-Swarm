# Modules

<!-- Generated from the installed modules for 0.1.0-rc.3. Run node tools/docs.mjs --installed to refresh. -->

Registration order follows `core/modules.mjs` (37 modules). Each entry lists declared tables, operations (verbs and reads), events, declared `needs`, and cross-module `hub.tables` / `hub.modules` references scanned from its files.

Module | Tables | Verbs | Reads | Events | Needs | Other tables | Other modules
--- | --- | --- | --- | --- | --- | --- | ---
`log` | 0 | 1 | 3 | 1 | 0 | 4 | 0
`extension` | 3 | 4 | 2 | 2 | 0 | 1 | 0
`type` | 2 | 4 | 3 | 7 | 0 | 5 | 2
`peer` | 6 | 7 | 1 | 6 | 0 | 1 | 0
`node` | 8 | 0 | 0 | 0 | 0 | 1 | 3
`lead` | 1 | 4 | 0 | 0 | 0 | 0 | 4
`member` | 7 | 9 | 7 | 12 | 0 | 10 | 4
`zone` | 6 | 6 | 2 | 7 | 2 | 4 | 5
`session` | 11 | 26 | 9 | 27 | 13 | 18 | 14
`guard` | 16 | 10 | 8 | 13 | 0 | 8 | 4
`post` | 3 | 3 | 2 | 4 | 1 | 6 | 4
`surface` | 3 | 25 | 7 | 1 | 3 | 4 | 2
`env` | 0 | 0 | 0 | 0 | 0 | 5 | 5
`task` | 5 | 13 | 6 | 24 | 7 | 10 | 10
`message` | 5 | 8 | 5 | 10 | 4 | 6 | 6
`context` | 20 | 12 | 9 | 15 | 5 | 9 | 7
`price` | 3 | 1 | 1 | 1 | 0 | 0 | 0
`usage` | 4 | 0 | 0 | 0 | 0 | 3 | 2
`alert` | 1 | 2 | 1 | 3 | 0 | 1 | 0
`telemetry` | 5 | 2 | 1 | 3 | 0 | 1 | 1
`stats` | 14 | 3 | 1 | 4 | 0 | 3 | 4
`allowance` | 2 | 0 | 0 | 9 | 1 | 3 | 1
`machine` | 1 | 0 | 0 | 15 | 0 | 3 | 0
`resource` | 14 | 6 | 3 | 7 | 4 | 4 | 3
`share` | 2 | 2 | 2 | 5 | 2 | 4 | 0
`run` | 2 | 4 | 3 | 10 | 5 | 8 | 6
`check` | 3 | 7 | 5 | 18 | 3 | 9 | 9
`repo` | 11 | 8 | 5 | 21 | 8 | 11 | 7
`dispatch` | 0 | 6 | 1 | 4 | 11 | 20 | 14
`search` | 2 | 0 | 1 | 0 | 1 | 1 | 0
`board` | 6 | 2 | 6 | 4 | 15 | 4 | 6
`human` | 21 | 27 | 9 | 28 | 6 | 11 | 11
`trouble` | 13 | 9 | 2 | 11 | 13 | 8 | 7
`watch` | 7 | 12 | 2 | 22 | 10 | 5 | 10
`learn` | 0 | 0 | 0 | 2 | 0 | 4 | 1
`translate` | 1 | 1 | 0 | 1 | 2 | 0 | 0
`history` | 5 | 4 | 8 | 0 | 4 | 9 | 1

## `log`
- **Files:** `modules/log.mjs`, `modules/log/told.mjs`
- **Needs:** none
- **Tables:** none
- **Verbs:** `log.note`
- **Reads:** `log.list` (`log`), `log.show` (`event`), `log.trace` (`trace`)
- **Events:** `note`
- **Uses of others:** tables: `message` (message), `proof` (check), `session` (session), `zone` (zone); modules: none

## `extension`
- **Files:** `modules/extension.mjs`, `modules/extension/program.mjs`
- **Needs:** none
- **Tables:** `program_extension`, `rest`, `stuck`
- **Verbs:** `extension.add`, `extension.drop`, `extension.off`, `extension.on`
- **Reads:** `extension.list` (`extensions`), `extension.show` (`extension`)
- **Events:** `extension.back`, `extension.rests`
- **Uses of others:** tables: `zone` (zone); modules: none

## `type`
- **Files:** `modules/type.mjs` and 13 files under `modules/type/`
- **Needs:** none
- **Tables:** `type`, `type_held`
- **Verbs:** `type.add`, `type.allow`, `type.drop`, `type.try`
- **Reads:** `type.list` (`types`), `type.show` (`type`), `why` (`why`)
- **Events:** `type.added`, `type.allowed`, `type.aside`, `type.back`, `type.dropped`, `type.proposed`, `type.refused`; listens to `type.added`, `type.proposed`
- **Uses of others:** tables: `hold` (guard), `message` (message), `person` (member), `session` (session), `zone` (zone); modules: `message`, `post`

## `peer`
- **Files:** `modules/peer.mjs`
- **Needs:** none
- **Tables:** `board`, `identity`, `neighbor`, `neighbor_witness`, `succession`, `superseded`
- **Verbs:** `lead.take`, `link.add`, `link.check`, `link.cut`, `link.init`, `link.rename`, `zone.move`
- **Reads:** `link.show` (`machines`)
- **Events:** `machine.behind`, `machine.level`, `peer.drift`, `peer.filled`, `peer.gap`, `peer.split`
- **Uses of others:** tables: `history_control` (history); modules: none

## `node`
- **Files:** `modules/node.mjs`
- **Needs:** none
- **Tables:** `answer`, `attached`, `node_identity`, `node_line`, `node_offer`, `node_window`, `outbox`, `shelf`
- **Verbs:** none
- **Reads:** none
- **Events:** none
- **Uses of others:** tables: `session` (session); modules: `context`, `member`, `resource`

## `lead`
- **Files:** `modules/lead.mjs`
- **Needs:** none
- **Tables:** `ballot`
- **Verbs:** `lead.mode`, `lead.pass`, `lead.show`, `lead.vote`
- **Reads:** none
- **Events:** none
- **Uses of others:** tables: none; modules: `dispatch`, `resource`, `type`, `zone`

## `member`
- **Files:** `modules/member.mjs` and 5 files under `modules/member/`
- **Needs:** none
- **Tables:** `device`, `front`, `granted`, `invite`, `local_page`, `person`, `secret`
- **Verbs:** `member.allow`, `member.cut`, `member.deny`, `member.grant`, `member.invite`, `public.off`, `public.on`, `secret.allow`, `secret.deny`
- **Reads:** `member.access` (`access`), `member.invites` (`invites`), `member.list` (`people`), `member.show` (`person`), `member.who` (`who`), `public.show` (`public`), `secret.list` (`secrets`)
- **Events:** `access.flood`, `access.refused`, `access.secret`, `member.changed`, `member.cut`, `member.erased`, `member.handed`, `member.invited`, `member.joined`, `member.waits`, `secret.allowed`, `secret.used`
- **Uses of others:** tables: `attached` (node), `key_ack` (watch), `node_line` (node), `notice` (human), `program` (surface), `resource` (resource), `session` (session), `task` (task), `wipe` (human), `zone` (zone); modules: `human`, `node`, `resource`, `watch`

## `zone`
- **Files:** `modules/zone.mjs` and 7 files under `modules/zone/`
- **Needs:** `type`, `post`
- **Tables:** `isolation_preview`, `zone`, `zone_health`, `zone_inventory`, `zone_total`, `zone_watch`
- **Verbs:** `vault.open`, `vault.set`, `zone.close`, `zone.open`, `zone.set`, `zone.shape`
- **Reads:** `zone.health` (`teamHealth`), `zone.list` (`zones`)
- **Events:** `zone.acting`, `zone.changed`, `zone.closed`, `zone.leaderless`, `zone.moved`, `zone.opened`, `zone.unhealthy`; listens to `context.*`, `message.*`, `post.*`, `session.blocked`, `session.closed`, `session.held`, `session.idle`, `session.lost`, `session.opened`, `session.starting`, `session.succeeded`, `session.waiting`, `session.working`, `task.*`, `zone.closed`, `zone.opened`
- **Uses of others:** tables: `artifact` (context), `granted` (member), `session` (session), `task` (task); modules: `human`, `post`, `session`, `task`, `type`

## `session`
- **Files:** `modules/session.mjs` and 13 files under `modules/session/`
- **Needs:** `type`, `zone`, `guard`, `post`, `env`, `check`, `task`, `message`, `context`, `usage`, `resource`, `human`, `allowance`
- **Tables:** `ask`, `external`, `harness`, `permit`, `session`, `session_body`, `session_budget`, `session_call`, `shift`, `spoken`, `talk_boundary`
- **Verbs:** `agent.adopt`, `agent.allow`, `agent.back`, `agent.close`, `agent.find`, `agent.go`, `agent.hold`, `agent.refuse`, `agent.register`, `agent.resume`, `agent.set`, `agent.start`, `agent.visit`, `attach`, `enter`, `harness.add`, `harness.check`, `harness.drop`, `harness.set`, `harness.try`, `key.add`, `key.drop`, `leave`, `note`, `permit.drop`, `watch`
- **Reads:** `agent.asks` (`asks`), `agent.list` (`sessions`), `agent.said` (`said`), `agent.show` (`session`), `harness.list` (`harnesses`), `key.list` (`keys`), `me` (`me`), `model.list` (`offers`), `permit.list` (`permits`)
- **Events:** `session.allowed`, `session.asleep`, `session.back`, `session.blocked`, `session.ceiling`, `session.closed`, `session.compacted`, `session.ended`, `session.failed`, `session.free`, `session.gone`, `session.held`, `session.idle`, `session.lost`, `session.moved`, `session.opened`, `session.progress`, `session.refused`, `session.rescued`, `session.starting`, `session.still`, `session.stopped`, `session.stuck`, `session.succeeded`, `session.visited`, `session.waiting`, `session.working`; listens to `context.changed`, `context.dropped`, `context.moved`, `halt.off`, `halt.on`, `hub.away`, `kit.allowed`, `limit.back`, `post.ended`, `post.held`, `resource.free`, `task.doing`, `task.done`, `task.dropped`, `task.held`, `task.verify`
- **Uses of others:** tables: `artifact` (context), `device` (member), `lease` (resource), `message` (message), `node_line` (node), `notice` (human), `place` (repo), `post` (post), `proof` (check), `receipt` (message), `repo` (repo), `repo_local` (repo), `resource` (resource), `run` (run), `task` (task), `trouble` (trouble), `unread` (message), `zone` (zone); modules: `allowance`, `context`, `dispatch`, `env`, `human`, `message`, `post`, `repo`, `resource`, `surface`, `task`, `telemetry`, `trouble`, `usage`

## `guard`
- **Files:** `modules/guard.mjs` and 10 files under `modules/guard/`
- **Needs:** none
- **Tables:** `guard_count`, `guard_effect`, `guard_mark`, `guard_notice`, `guard_pause`, `guard_print`, `guard_sample`, `guard_trial`, `guard_withheld`, `hold`, `quarantine`, `recall`, `rule_use`, `ruleset`, `screening`, `trail`
- **Verbs:** `guard.check`, `guard.drop`, `guard.fine`, `guard.free`, `guard.hold`, `guard.miss`, `guard.pass`, `guard.recall`, `guard.try`, `guard.use`
- **Reads:** `guard.compare` (`guard.compare`), `guard.holds` (`guard.holds`), `guard.list` (`guard.cases`), `guard.recalls` (`guard.recalls`), `guard.rules` (`guard.rules`), `guard.sample` (`guard.sample`), `guard.show` (`guard.case`), `guard.trace` (`guard.trace`)
- **Events:** `guard.freed`, `guard.held`, `guard.joined`, `guard.judged`, `guard.missed`, `guard.quarantined`, `guard.recalled`, `guard.requested`, `guard.ruleFailed`, `guard.set`, `guard.withheld`, `guard.worse`, `origin.marked`
- **Uses of others:** tables: `artifact` (context), `person` (member), `repo` (repo), `seen` (message), `session` (session), `task` (task), `verdict` (check), `zone` (zone); modules: `context`, `human`, `member`, `zone`

## `post`
- **Files:** `modules/post.mjs` and 6 files under `modules/post/`
- **Needs:** `type`
- **Tables:** `handover`, `post`, `post_fact`
- **Verbs:** `agent.join`, `agent.leave`, `agent.move`
- **Reads:** `agent.posts` (`posts`), `agent.record` (`record`)
- **Events:** `post.asked`, `post.ended`, `post.held`, `post.leaving`; listens to `member.cut`, `member.handed`, `session.closed`, `session.opened`, `session.starting`, `task.*`, `zone.closed`, `zone.moved`
- **Uses of others:** tables: `person` (member), `repo` (repo), `session` (session), `task` (task), `zone` (zone), `zone_watch` (zone); modules: `message`, `session`, `task`, `type`

## `surface`
- **Files:** `modules/surface.mjs`, `modules/surface/cohorts.mjs`, `modules/surface/misses.mjs`, `modules/surface/screen.mjs`
- **Needs:** `member`, `zone`, `session`
- **Tables:** `miss`, `program`, `skill_call`
- **Verbs:** `batch`, `completion`, `connect`, `demo`, `doctor`, `down`, `drill.skill`, `join`, `keep`, `mcp`, `open`, `pi`, `program.add`, `program.drop`, `program.set`, `restart`, `server`, `server.leave`, `service`, `set`, `top`, `uninstall`, `up`, `update`, `version`
- **Reads:** `follow` (`events`), `guide` (`guide`), `help` (`table`), `miss.list` (`misses`), `program.list` (`programs`), `setting.list` (`settings`), `state` (`state`)
- **Events:** `setting.changed`
- **Uses of others:** tables: `device` (member), `session` (session), `task` (task), `zone` (zone); modules: `trouble`, `zone`

## `env`
- **Files:** `modules/env.mjs` and 5 files under `modules/env/`
- **Needs:** none
- **Tables:** none
- **Verbs:** none
- **Reads:** none
- **Events:** none
- **Uses of others:** tables: `checks` (check), `lease` (resource), `node_line` (node), `proof` (check), `repo` (repo); modules: `check`, `context`, `member`, `repo`, `resource`

## `task`
- **Files:** `modules/task.mjs` and 15 files under `modules/task/`
- **Needs:** `type`, `zone`, `log`, `check`, `context`, `message`, `post`
- **Tables:** `edge`, `edge_need`, `edge_ok`, `tagged`, `task`
- **Verbs:** `condition.add`, `condition.drop`, `plan.load`, `task.accept`, `task.add`, `task.drop`, `task.fail`, `task.free`, `task.hand`, `task.hold`, `task.pass`, `task.reopen`, `task.set`
- **Reads:** `module.list` (`modules`), `plan.check` (`plan`), `task.chain` (`chain`), `task.graph` (`graph`), `task.list` (`tasks`), `task.show` (`task`)
- **Events:** `edge.asked`, `edge.decided`, `edge.marked`, `edge.refused`, `edge.valid`, `plan.loaded`, `task.added`, `task.changed`, `task.doing`, `task.done`, `task.dropped`, `task.held`, `task.landing`, `task.late`, `task.orphaned`, `task.ready`, `task.round`, `task.saved`, `task.spent`, `task.stuck`, `task.verify`, `task.waiting`, `task.waits`, `task.wanted`; listens to `edge.*`, `plan.loaded`, `session.failed`, `task.*`, `task.dropped`, `zone.moved`
- **Uses of others:** tables: `artifact` (context), `lease` (resource), `place` (repo), `point` (human), `proof` (check), `pull` (repo), `repo` (repo), `session` (session), `trouble` (trouble), `zone` (zone); modules: `check`, `context`, `dispatch`, `env`, `human`, `log`, `post`, `repo`, `resource`, `trouble`

## `message`
- **Files:** `modules/message.mjs` and 8 files under `modules/message/`
- **Needs:** `type`, `guard`, `post`, `zone`
- **Tables:** `message`, `message_file`, `receipt`, `seen`, `unread`
- **Verbs:** `answer`, `ask`, `forward`, `say`, `seen`, `send`, `wait`, `withdraw`
- **Reads:** `address.list` (`addresses`), `inbox` (`inbox`), `message.list` (`messages`), `message.show` (`message`), `thread` (`thread`)
- **Events:** `advice.question`, `decision.made`, `message.chatter`, `message.closed`, `message.dropped`, `message.held`, `message.planned`, `message.released`, `message.sent`, `message.waiting`; listens to `guard.freed`, `message.sent`, `post.ended`, `post.held`, `session.*`
- **Uses of others:** tables: `artifact` (context), `device` (member), `person` (member), `post` (post), `session` (session), `task` (task); modules: `context`, `guard`, `human`, `post`, `type`, `zone`

## `context`
- **Files:** `modules/context.mjs` and 19 files under `modules/context/`
- **Needs:** `zone`, `post`, `type`, `guard`, `message`
- **Tables:** `artifact`, `brought`, `capture_path`, `consent`, `covered`, `file_action`, `file_notice`, `follow`, `kit`, `kit_use`, `moved`, `named`, `reading`, `room_hold`, `skill_proposal`, `skill_result`, `upload`, `uploaded`, `used`, `version`
- **Verbs:** `decide`, `file.accept`, `file.decline`, `file.drop`, `file.follow`, `file.release`, `file.set`, `file.undo`, `kit.allow`, `vault.export`, `vault.import`, `write`
- **Reads:** `file.list` (`artifacts`), `file.log` (`versions`), `kit.show` (`kit`), `read` (`artifact`), `skill.list` (`skills`), `talk.find` (`talks`), `talk.list` (`recentTalks`), `talk.read` (`recording`), `vault.list` (`shelves`)
- **Events:** `context.beside`, `context.changed`, `context.checked`, `context.dropped`, `context.missing`, `context.moved`, `context.released`, `context.settled`, `context.stale`, `context.undone`, `kit.allowed`, `kit.changed`, `kit.tried`, `skill.judged`, `skill.proposed`; listens to `kit.tried`, `repo.landed`
- **Uses of others:** tables: `found` (search), `message` (message), `message_file` (message), `person` (member), `post` (post), `session` (session), `task` (task), `type` (type), `zone` (zone); modules: `dispatch`, `message`, `post`, `task`, `type`, `watch`, `zone`

## `price`
- **Files:** `modules/price.mjs`
- **Needs:** none
- **Tables:** `price`, `stats_adjustment`, `stats_close`
- **Verbs:** `price.set`
- **Reads:** `price.list` (`prices`)
- **Events:** `price.set`; listens to `price.set`
- **Uses of others:** tables: none; modules: none

## `usage`
- **Files:** `modules/usage.mjs`
- **Needs:** none
- **Tables:** `usage`, `usage_label`, `usage_scope`, `usage_seen`
- **Verbs:** none
- **Reads:** none
- **Events:** none
- **Uses of others:** tables: `session` (session), `task` (task), `zone` (zone); modules: `board`, `task`

## `alert`
- **Files:** `modules/alert.mjs`
- **Needs:** none
- **Tables:** `alert`
- **Verbs:** `alert.add`, `alert.drop`
- **Reads:** `alert.list` (`alerts`)
- **Events:** `alert.held`, `alert.over`, `alert.told`
- **Uses of others:** tables: `session` (session); modules: none

## `telemetry`
- **Files:** `modules/telemetry.mjs`
- **Needs:** none
- **Tables:** `tally`, `telemetry_local`, `telemetry_meta`, `telemetry_pending`, `telemetry_sent`
- **Verbs:** `telemetry.off`, `telemetry.on`
- **Reads:** `telemetry.show` (`telemetry`)
- **Events:** `telemetry.off`, `telemetry.on`, `telemetry.sent`; listens to `notice.settled`, `telemetry.off`, `telemetry.on`
- **Uses of others:** tables: `notice` (human); modules: `human`

## `stats`
- **Files:** `modules/stats.mjs` and 28 files under `modules/stats/`
- **Needs:** none
- **Tables:** `board_count`, `course`, `figure`, `fleet`, `fleet_seal`, `fold`, `fold_skip`, `hour`, `hour_space`, `line`, `stale`, `stats_report`, `task_point`, `task_sum`
- **Verbs:** `stats.check`, `stats.close`, `stats.mark`
- **Reads:** `stats.show` (`figures`)
- **Events:** `stats.closed`, `stats.forecast`, `stats.marked`, `stats.wrong`; listens to `setting.changed`, `stats.closed`, `task.added`
- **Uses of others:** tables: `task` (task), `trouble` (trouble), `usage_scope` (usage); modules: `context`, `dispatch`, `trouble`, `type`

## `allowance`
- **Files:** `modules/allowance.mjs`
- **Needs:** `learn`
- **Tables:** `allowance`, `outage`
- **Verbs:** none
- **Reads:** none
- **Events:** `allowance.burning`, `allowance.credit.empty`, `allowance.empty`, `allowance.fault`, `limit.back`, `limit.empty`, `limit.hit`, `limit.low`, `limit.observed`
- **Uses of others:** tables: `harness` (session), `resource` (resource), `usage` (usage); modules: `learn`

## `machine`
- **Files:** `modules/machine.mjs`
- **Needs:** none
- **Tables:** `sample`
- **Verbs:** none
- **Reads:** none
- **Events:** `machine.clock.jump`, `machine.closed`, `machine.cpu.short`, `machine.disk.short`, `machine.fault`, `machine.free`, `machine.full`, `machine.handles.short`, `machine.leftover`, `machine.memory.short`, `machine.port.taken`, `machine.power.low`, `machine.slept`, `machine.tool.missing`, `machine.watch.short`
- **Uses of others:** tables: `harness` (session), `lease` (resource), `resource` (resource); modules: none

## `resource`
- **Files:** `modules/resource.mjs`
- **Needs:** `machine`, `allowance`, `task`, `type`
- **Tables:** `dispatch_pause`, `lease`, `lease_cancel`, `lease_counter`, `lease_fence`, `lease_renew`, `lease_report`, `lease_send`, `lease_turn`, `peak`, `person_budget`, `resource`, `share_revoked`, `slice`
- **Verbs:** `member.budget`, `resource.add`, `resource.drop`, `resource.off`, `resource.on`, `resource.set`
- **Reads:** `lease.list` (`leases`), `resource.list` (`resources`), `resource.show` (`resource`)
- **Events:** `lease.lapsed`, `resource.away`, `resource.empty`, `resource.free`, `resource.here`, `resource.off`, `resource.on`; listens to `limit.back`, `limit.empty`, `limit.observed`, `member.cut`, `session.*`, `share.*`, `type.added`, `type.allowed`
- **Uses of others:** tables: `device` (member), `harness` (session), `node_line` (node), `share` (share); modules: `allowance`, `context`, `machine`

## `share`
- **Files:** `modules/share.mjs`
- **Needs:** `resource`, `zone`
- **Tables:** `prefer`, `share`
- **Verbs:** `share.add`, `share.drop`
- **Reads:** `prefer.list` (`preferences`), `share.list` (`shares`)
- **Events:** `prefer.added`, `prefer.dropped`, `share.added`, `share.dropped`, `share.ended`
- **Uses of others:** tables: `node_line` (node), `person` (member), `resource` (resource), `zone` (zone); modules: none

## `run`
- **Files:** `modules/run.mjs` and 5 files under `modules/run/`
- **Needs:** `resource`, `env`, `type`, `dispatch`, `human`
- **Tables:** `run`, `run_file`
- **Verbs:** `env.clear`, `env.try`, `run`, `run.stop`
- **Reads:** `env.show` (`places`), `run.list` (`runs`), `run.show` (`run`)
- **Events:** `run.failed`, `run.lost`, `run.over`, `run.passed`, `run.preparing`, `run.secret`, `run.started`, `run.stopped`, `run.unknown`, `run.waiting`; listens to `halt.on`, `share.dropped`
- **Uses of others:** tables: `checks` (check), `lease` (resource), `place` (repo), `proof` (check), `repo` (repo), `resource` (resource), `session` (session), `task` (task); modules: `check`, `dispatch`, `env`, `human`, `resource`, `type`

## `check`
- **Files:** `modules/check.mjs` and 15 files under `modules/check/`
- **Needs:** `type`, `context`, `post`
- **Tables:** `checks`, `proof`, `verdict`
- **Verbs:** `check.add`, `check.allow`, `check.drop`, `check.judge`, `check.run`, `check.set`, `check.try`
- **Reads:** `check.judges` (`judges`), `check.list` (`checks`), `check.show` (`check`), `proof.list` (`proofs`), `proof.show` (`proof`)
- **Events:** `check.added`, `check.allowed`, `check.aside`, `check.changed`, `check.dropped`, `check.judged`, `check.shaky`, `check.steady`, `check.turned`, `check.weak`, `judge.missed`, `judge.thin`, `proof.asked`, `proof.met`, `proof.needed`, `proof.revised`, `proof.undecided`, `proof.unmet`; listens to `check.allowed`, `context.changed`, `repo.landed`, `repo.moved`, `repo.reverted`, `secret.allowed`
- **Uses of others:** tables: `artifact` (context), `place` (repo), `repo` (repo), `resource` (resource), `run` (run), `secret` (member), `session` (session), `task` (task), `zone` (zone); modules: `context`, `env`, `message`, `post`, `repo`, `resource`, `run`, `task`, `type`

## `repo`
- **Files:** `modules/repo.mjs` and 25 files under `modules/repo/`
- **Needs:** `task`, `check`, `run`, `member`, `guard`, `human`, `trouble`, `post`
- **Tables:** `branch`, `forge_outbox`, `issue`, `landing`, `landing_item`, `place`, `pull`, `pull_review`, `repo`, `repo_copy`, `repo_local`
- **Verbs:** `repo.free`, `repo.get`, `repo.hold`, `repo.issue`, `repo.land`, `repo.pull`, `repo.revert`, `repo.set`
- **Reads:** `issue.list` (`issues`), `landing.list` (`landings`), `landing.show` (`landing`), `pull.list` (`pulls`), `repo.show` (`repos`)
- **Events:** `issue.closed`, `issue.opened`, `pull.closed`, `pull.draft`, `pull.merged`, `pull.open`, `repo.bound`, `repo.conflict`, `repo.diagnosed`, `repo.diverged`, `repo.failed`, `repo.gate`, `repo.green`, `repo.landed`, `repo.left`, `repo.locked`, `repo.moved`, `repo.place`, `repo.red`, `repo.reverted`, `review.recorded`
- **Uses of others:** tables: `checks` (check), `hold` (guard), `lease` (resource), `person` (member), `proof` (check), `quarantine` (guard), `run` (run), `session` (session), `task` (task), `verdict` (check), `zone` (zone); modules: `check`, `guard`, `human`, `member`, `run`, `task`, `trouble`

## `dispatch`
- **Files:** `modules/dispatch.mjs` and 18 files under `modules/dispatch/`
- **Needs:** `task`, `zone`, `session`, `machine`, `allowance`, `resource`, `share`, `learn`, `check`, `human`, `stats`
- **Tables:** none
- **Verbs:** `next`, `prefer.add`, `prefer.drop`, `task.give`, `task.split`, `task.take`
- **Reads:** `dispatch.show` (`choice`)
- **Events:** `dispatch.aside`, `dispatch.chosen`, `dispatch.impossible`, `dispatch.possible`; listens to `alert.over`, `alert.told`, `board.cut`, `board.join`, `halt.off`, `halt.on`, `lease.lapsed`, `limit.back`, `limit.hit`, `machine.free`, `machine.full`, `prefer.*`, `price.set`, `proof.met`, `proof.needed`, `proof.undecided`, `proof.unmet`, `resource.*`, `session.asleep`, `session.closed`, `session.free`, `session.idle`, `session.opened`, `session.succeeded`, `session.waiting`, `session.working`, `setting.changed`, `share.*`, `task.*`, `zone.*`
- **Uses of others:** tables: `attached` (node), `device` (member), `gate` (trouble), `halt` (human), `harness` (session), `history_remote` (history), `lease` (resource), `node_line` (node), `notice` (human), `person` (member), `person_budget` (resource), `post` (post), `prefer` (share), `proof` (check), `resource` (resource), `run` (run), `session` (session), `share` (share), `task` (task), `zone` (zone); modules: `check`, `context`, `human`, `learn`, `post`, `repo`, `resource`, `run`, `session`, `share`, `stats`, `task`, `trouble`, `usage`

## `search`
- **Files:** `modules/search.mjs`
- **Needs:** `context`
- **Tables:** `found`, `words`
- **Verbs:** none
- **Reads:** `find` (`search`)
- **Events:** none
- **Uses of others:** tables: `zone` (zone); modules: none

## `board`
- **Files:** `modules/board.mjs` and 5 files under `modules/board/`
- **Needs:** `stats`, `task`, `zone`, `session`, `context`, `message`, `run`, `human`, `trouble`, `search`, `usage`, `machine`, `allowance`, `dispatch`, `watch`
- **Tables:** `period`, `period_ack`, `period_job`, `period_skip`, `period_zone`, `span`
- **Verbs:** `chapter.close`, `chapter.reopen`
- **Reads:** `chapter.list` (`periods`), `page.boot` (`boot`), `page.counts` (`counts`), `page.names` (`names`), `page.parts` (`pyramid`), `sky.replay` (`replay`)
- **Events:** `board.cut`, `board.cut.hub`, `board.join`, `board.join.hub`; listens to `board.cut`, `board.cut.hub`, `board.join`, `board.join.hub`
- **Uses of others:** tables: `device` (member), `post` (post), `session` (session), `zone` (zone); modules: `allowance`, `dispatch`, `human`, `machine`, `message`, `watch`

## `human`
- **Files:** `modules/human.mjs` and 25 files under `modules/human/`
- **Needs:** `zone`, `task`, `message`, `context`, `post`, `guard`
- **Tables:** `away_stamp`, `bell`, `bell_log`, `bell_state`, `bell_urgent`, `halt`, `halt_live`, `halt_meta`, `human_asking`, `human_echo`, `human_hint`, `human_passkey`, `human_refusal`, `notice`, `notice_seen`, `point`, `standing`, `standing_use`, `wipe`, `wipe_done`, `wipe_need`
- **Verbs:** `away.off`, `away.on`, `away.seen`, `bell.set`, `erase`, `halt`, `member.hand`, `member.request`, `need`, `notice.back`, `notice.drop`, `notice.follow`, `notice.later`, `notice.notyou`, `notice.pass`, `notice.seen`, `notice.step`, `notice.undo`, `order`, `passkey.begin`, `point.add`, `point.drop`, `point.mark`, `point.reopen`, `point.set`, `settle`, `standing.drop`
- **Reads:** `away.show` (`away`), `bell.show` (`bell`), `erase.status` (`wipes`), `halt.list` (`halts`), `notice.figures` (`asking`), `notice.list` (`notices`), `notice.show` (`notice`), `point.list` (`points`), `standing.list` (`standing`)
- **Events:** `away.seen`, `halt.off`, `halt.on`, `halt.reached`, `human.carried`, `human.rang`, `notice.back`, `notice.called`, `notice.changed`, `notice.corrected`, `notice.disputed`, `notice.echoed`, `notice.gone`, `notice.overload`, `notice.passed`, `notice.raised`, `notice.settled`, `point.added`, `point.agreed`, `point.changed`, `point.dropped`, `point.marked`, `point.reopened`, `request.accepted`, `request.taken`, `standing.ended`, `standing.made`, `standing.used`; listens to `halt.off`, `halt.on`, `halt.reached`, `human.carried`, `human.rang`, `kit.allowed`, `kit.changed`, `member.changed`, `member.cut`, `member.joined`, `member.waits`, `notice.*`, `notice.back`, `notice.gone`, `notice.raised`, `notice.settled`, `plan.loaded`, `point.added`, `point.agreed`, `point.changed`, `point.dropped`, `point.marked`, `point.reopened`, `repo.reverted`, `setting.changed`, `standing.ended`, `standing.made`, `task.changed`, `task.doing`, `task.done`, `task.dropped`, `task.held`, `task.landing`, `task.ready`, `task.spent`, `task.stuck`, `task.verify`, `task.waiting`
- **Uses of others:** tables: `device` (member), `edge` (task), `hold` (guard), `message` (message), `person` (member), `session` (session), `share` (share), `shift` (session), `task` (task), `trouble` (trouble), `zone` (zone); modules: `board`, `check`, `context`, `guard`, `message`, `post`, `resource`, `session`, `task`, `type`, `zone`

## `trouble`
- **Files:** `modules/trouble.mjs` and 14 files under `modules/trouble/`
- **Needs:** `log`, `human`, `task`, `message`, `zone`, `post`, `type`, `session`, `dispatch`, `allowance`, `member`, `usage`, `resource`
- **Tables:** `audit_history`, `expect_deadline`, `gate`, `intake_group`, `intake_receipt`, `intake_sample`, `report_delivery`, `report_preview`, `silence`, `trace_budget`, `trouble`, `trouble_changes`, `trouble_priority`
- **Verbs:** `trouble.add`, `trouble.close`, `trouble.fix`, `trouble.join`, `trouble.note`, `trouble.part`, `trouble.quiet`, `trouble.retry`, `trouble.send`
- **Reads:** `trouble.list` (`troubles`), `trouble.show` (`trouble`)
- **Events:** `trouble.behind`, `trouble.helped`, `trouble.human`, `trouble.left`, `trouble.open`, `trouble.opened`, `trouble.quiet`, `trouble.reported`, `trouble.retrying`, `trouble.solved`, `trouble.watched`; listens to `*`, `machine.level`, `peer.filled`
- **Uses of others:** tables: `harness` (session), `lease` (resource), `resource` (resource), `rest` (extension), `run` (run), `session` (session), `task` (task), `zone` (zone); modules: `allowance`, `dispatch`, `human`, `repo`, `resource`, `session`, `usage`

## `watch`
- **Files:** `modules/watch.mjs` and 6 files under `modules/watch/`
- **Needs:** `guard`, `zone`, `machine`, `trouble`, `peer`, `context`, `task`, `message`, `member`, `human`
- **Tables:** `board`, `drill_schedule`, `housekeeping`, `key_ack`, `server_key_state`, `server_move`, `zone_fence`
- **Verbs:** `demo.clock`, `server.backup`, `server.check`, `server.drill`, `server.export`, `server.fetch`, `server.handoff`, `server.inherit`, `server.key`, `server.move`, `server.rest`, `server.retire`
- **Reads:** `server.backups` (`backups`), `server.show` (`health`)
- **Events:** `audit.made`, `audit.repeated`, `backup.made`, `data.missing`, `data.writer`, `drill.made`, `hub.backup`, `hub.corrupt`, `hub.custody`, `hub.exported`, `hub.front`, `hub.key`, `hub.overdue`, `hub.rest`, `hub.stopped`, `hub.wal`, `network.away`, `network.broken`, `network.cert`, `network.unsteady`, `network.version`, `store.checked`; listens to `backup.made`, `hub.clock`, `store.checked`
- **Uses of others:** tables: `device` (member), `rest` (extension), `session` (session), `trouble` (trouble), `zone` (zone); modules: `context`, `env`, `guard`, `human`, `message`, `session`, `stats`, `task`, `trouble`, `zone`

## `learn`
- **Files:** `modules/learn.mjs`
- **Needs:** none
- **Tables:** none
- **Verbs:** none
- **Reads:** none
- **Events:** `advice.model`, `model.degraded`; listens to `session.opened`, `session.working`, `task.*`
- **Uses of others:** tables: `message` (message), `session` (session), `task` (task), `zone` (zone); modules: `context`

## `translate`
- **Files:** `modules/translate.mjs`
- **Needs:** `task`, `dispatch`
- **Tables:** `translation`
- **Verbs:** `translate`
- **Reads:** none
- **Events:** `translation.failed`
- **Uses of others:** tables: none; modules: none

## `history`
- **Files:** `modules/history.mjs` and 5 files under `modules/history/`
- **Needs:** `task`, `context`, `message`, `session`
- **Tables:** `history_batch`, `history_control`, `history_entry`, `history_outbox`, `history_remote`
- **Verbs:** `history.disable`, `history.enable`, `history.input`, `history.publish`
- **Reads:** `history.changes` (`history.changes`), `history.context` (`history.context`), `history.get` (`history.get`), `history.list` (`history.list`), `history.receipt` (`history.receipt`), `history.slice` (`history.slice`), `history.snapshot` (`history.snapshot`), `history.status` (`history.status`)
- **Events:** none
- **Uses of others:** tables: `artifact` (context), `lease` (resource), `message` (message), `node_line` (node), `proof` (check), `session` (session), `task` (task), `verdict` (check), `version` (context); modules: `zone`

## Core tables

`aside`, `block`, `bookmark`, `closed`, `closed_at`, `closing`, `ended`, `event`, `file_mark`, `group_setting`, `head`, `home`, `hub`, `job`, `ledger`, `ledger_local`, `ledger_size`, `made`, `object`, `part`, `pin`, `reader`, `recovery`, `returned`, `sealed`, `sealing`, `setting`, `stray`, `used_block`

## Shared libraries

Helper files under `modules/` imported directly rather than registered in `core/modules.mjs`: `modules/period.mjs`, `modules/story.mjs`, `modules/view.mjs`.
