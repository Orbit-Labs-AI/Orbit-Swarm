import { titled } from "./parts.js";
import { localTitle, valuesOf } from "./plain.js";
import { amid, heard, language, learn, t, translated, valuesIn } from "./say.js";
import { taskAt } from "./store.js";
import { nameOf } from "./tell.js";
import { listing } from "./words.js";

/**
 * The hub writes in English, to agents as well as to people. Its sentences stand here with their {names}, one in a line: what it writes, what a person reads of it in English where that isn't the
 * sentence itself, and in Chinese. A command that only an agent can use is left out. {who} and {other} are names, {what} and {why} are sentences again, T12 and #12 become the thing they mean, ⏎ is a new line.
 */
const NOTICES = `
Please answer #{n}: swarm thread {id} | Please answer #{n}. | 请答复 #{n}。
No answer to #{n}; notified {who} |  | #{n} 没有得到答复，已通知{who}。
No answer to #{n} yet |  | #{n} 仍未得到答复。
No hand-over of #{n} to {who} yet | #{n} has not reached {who} yet. | #{n} 仍未送达{who}。
{who} has not received #{n}; notified {other} |  | {who}没有收到 #{n}，已通知{other}。
Paused automatic wakes after {n} messages; estimated context {tokens} tokens |  | 连续 {n} 条消息后，已暂停自动唤醒。上下文约 {tokens} Token。
{names} waits for {who}. Please answer with what you know |  | {names} 与{who}在相互等待，请先答复已知的部分。
{what}⏎Suggested action: {command} | {what} | {what}
{what} The automatic repairs did not hold. Review what failed before assigning another repair |  | {what}自动修复没有奏效，请先复查失败原因，再安排修复。
{what} No progress followed the repair. Check the blocked work before retrying |  | {what}修复后仍无进展，请先检查受阻的工作，再重试。
{who} is taking over {what}. Pass on your progress and leave the files to them |  | {who}将接手{what}，请交接进展，并停止修改相关文件。
{who} took {tasks}: {title}. Your checkout is {place}. Use swarm task show {id} | {who} took {tasks}. | {who}接手了{tasks}。
{who} took {tasks}: {title}. Use swarm task show {id} | {who} took {tasks}. | {who}接手了{tasks}。
{task} has not moved. What is blocking it? |  | {task}没有进展，受阻于什么？
{who} changed “{title}” ({id}) | {who} changed “{title}”. | {who}更改了“{title}”。
{who} split “{title}” ({id}) | {who} split “{title}”. | {who}拆分了“{title}”。
{who} paused “{title}” ({id}) | {who} paused “{title}”. | {who}暂停了“{title}”。
{who} released “{title}” ({id}) | {who} let “{title}” go on. | {who}让“{title}”继续。
{who} accepted “{title}” ({id}) | {who} accepted “{title}”. | {who}接受了“{title}”。
{who} reopened because {why}: “{title}” ({id}) | {who} opened “{title}” again: {why} | {who}重新打开了“{title}”：{why}
A repair agent has taken over {tasks}. Leave those files to the repair agent |  | {tasks}已由修复 Agent 接手，请不要再改动相关文件。
{tasks} came back from {who}: {why}⏎Correct and hand in each returned task: {command} | {who} returned {tasks}: {why} | {who}退回了{tasks}：{why}
{task} came back: {why}⏎{name} | {task} came back: {why} | {task}被退回：{why}
{who} loaded {task} “{title}” with 1 task | {who} planned “{title}” as one task. | {who}已规划“{title}”，共 1 个任务。
{who} loaded {task} “{title}” with {n} tasks | {who} planned “{title}” as {n} tasks. | {who}已规划“{title}”，共 {n} 个任务。
Point {n} was dropped ({why}); task paused |  | 第 {n} 条需求已取消（{why}），任务已暂停。
Point {n} updated to v{v}: {why} | Point {n} now says: {why} | 第 {n} 条需求已改为：{why}
Approve {who} for {post}: {command} | {who} asks to join {post}. | {who}申请加入 {post}，请批准或拒绝。
Request {id} for {post} expired | The request to join {post} has expired. | 加入 {post} 的申请已过期。
Request {id} for {post} was declined | The request to join {post} was declined. | 加入 {post} 的申请未获批准。
Request {id} for {post} was declined: {why} | The request to join {post} was declined: {why} | 加入 {post} 的申请未获批准：{why}
Please leave a short handover for {tasks} |  | 请为{tasks}写一份简短的交接说明。
Fewer tasks passed at once with A{n}@{v}. Review it, or restore with {command} | Fewer tasks passed at once with the new version of A{n}. Review it or bring the last one back. | 使用 A{n} 的新版本后，一次通过的任务变少。请复查，或恢复上一版。
Fewer tasks passed at once with A{n}@{v}. Review the skill | Fewer tasks passed at once with A{n}. Review the skill. | 使用 A{n} 后，一次通过的任务变少，请复查这项技能。
A{n}@{v} {place} changed | “{file}” has a new version. | “{file}”有新版本。
A{n}@{v} {place}: {why} | “{file}” may be out of date: {why} | “{file}”可能已过时：{why}
Please finish judging P{n} | Please finish the judgement that you began. | 请完成已开始的判断。
P{n} was a tester trial. A known fault was planted at {place} | That was a trial for testers: a known fault had been planted at {place}. | 这是一次测试抽查：{place} 处预先植入了一个已知错误。
Check P{n}: does the change preserve the expected behaviour? | Does the change keep the expected behaviour? | 请检查这次更改是否保持了预期行为。
C{n} missed changes at {places} | A check did not notice changes at {places}. | 有一项检查没有发现这些位置的更改：{places}。
C{n} ({name}) was retired after 30 days aside | The check “{name}” was retired after 30 days aside. | 检查“{name}”搁置 30 天后已停用。
C{n} ({name}) was retired after 30 days aside. Unguarded: {files} | The check “{name}” was retired after 30 days aside. Nothing guards {files} now. | 检查“{name}”搁置 30 天后已停用，{files} 目前没有检查覆盖。
C{n} ({name}) failed on the trunk | The check “{name}” failed on the main line. | 检查“{name}”在主线上未通过。
C{n} ({name}) is advisory until it passes consistently. Unguarded: {files} | The check “{name}” only advises until it passes steadily. Nothing guards {files} meanwhile. | 检查“{name}”结果不稳定，稳定前仅供参考；{files} 暂无检查覆盖。
C{n} ({name}) was retired because its tests disappeared. Unguarded: {files} | The check “{name}” was retired because its tests are gone. Nothing guards {files} now. | 检查“{name}”的测试已不存在，检查已停用；{files} 目前没有检查覆盖。
Testers disagree on {name} in {links}. Please clarify {rubric} | Testers disagree on “{name}”. Please make the standard clearer. | 测试者对“{name}”的判断不一致，请把评分标准写得更明确。
{rubric} changed: {parts}. Existing proofs keep {old} | The standard changed: {parts}. What was judged before stays. | 评分标准已更改：{parts}。已有结论不受影响。
{kind} had {n} false alarms in the last {all} troubles; tune its threshold |  | “{kind}”最近 {all} 次故障中有 {n} 次误报，请调整阈值。
{task}: Order from {who}. {text}⏎Points: {n}. {command} | {who} handed in a request with {n} points: {text} | {who}提交了需求，共 {n} 条：{text}
{task}: Order from {who}. {text} | {who} handed in a request: {text} | {who}提交了需求：{text}
no active coordinator in {zone} for {who} (#{n}) | No active coordinator in {zone} for {who} (#{n}). | 隔离分区 {zone} 当前没有活跃协调员处理发给 {who} 的消息（#{n}）。
no active coordinator or lead for {who} (#{n}) | No active coordinator or lead for {who} (#{n}). | 当前没有活跃的协调员或总管处理发给 {who} 的消息（#{n}）。
`;

/** Why the hub refuses something that a person can press or write on the page. */
const REFUSALS = `
The certificate does not match the announced code. |  | 证书与声明的配对码不符。
The peer certificate does not match. Check the code on that machine. |  | 对方机器的证书不匹配，请核对该机器上的配对码。
{name} rests since {since} ({why}): {next} |  | {name} 自 {since} 起休眠（{why}）：{next}
not every reader can see {what}; change the readers or grant access |  | 并非所有收件人都能看到 {what}；请更改收件人或授予权限。
Check the two hub names and the lead. |  | 请检查两台机器的名称及主机设置。
The former machine has a different certificate. |  | 原机器的证书已改变。
This machine was closed; reconcile its history first. |  | 此机器已关闭，请先核对它的历史记录。
Check the witness role on both machines. |  | 请检查两台机器的见证角色是否一致。
Already connected to {remote}. |  | 已连接到 {remote}。
Missing board history for this copy. |  | 此副本缺少看板历史记录。
The other machine sent an invalid protocol version. |  | 对方机器发来的协议版本无效。
{old} runs {version}, too old for this line. Run swarm update there, then link again. |  | {old} 使用的 {version} 版本过旧。请先在该机器上运行 swarm update，再重新连接。
this operation depends on newer {table} fields ({fields}); upgrade Swarm before continuing |  | 此操作依赖新版 {table} 字段（{fields}），请先升级 Swarm 再继续。
Different board or generation. Recover the history before linking. |  | 看板或代次不同，请先恢复历史记录再连接。
use tls://HOST:PORT or wss://HOST/line |  | 请使用 tls://HOST:PORT 或 wss://HOST/line。
use --at HOST:PORT and the peer's certificate code |  | 请使用 --at HOST:PORT 并提供对方机器的证书配对码。
{address} does not answer: {why} |  | {address} 没有响应：{why}。
Decisions wait: {here} of {all} voting machines can be reached. Tasks and messages go on. |  | 暂时无法做出决定：{all} 台有表决权的机器中只有 {here} 台可联系。任务和消息仍可正常使用。
The SSH signing agent refused the request. Check the agent and its loaded keys. |  | SSH 签名代理拒绝了请求，请检查代理及其已加载的密钥。
No local signing agent is available. Load a key in the local SSH agent before using --sign. |  | 本机没有可用的签名代理。使用 --sign 前，请把密钥加载到本机的 SSH 代理中。
Select one local SSH signing key by name or SHA256 fingerprint. |  | 请用名称或 SHA256 指纹选择一把本机的 SSH 签名密钥。
The line to {name} closed. Check swarm link show and try again. |  | 与 {name} 的连接已断开。请用 swarm link show 查看状态后重试。
{other} took over the same board on its own. Choose which of the two goes on. |  | {other} 也独立接管了同一块看板。请从两块看板中选择一块继续使用。
The link did not open. On {listener}, run {accept} without --at. Then on {dialer}, run {connect}. |  | 连接未建立。先在 {listener} 上运行 {accept}，不加 --at。再在 {dialer} 上运行 {connect}。
Use a different backup: {why} |  | 请改用另一份备份，原因是：{why}
this thread belongs to a closed chapter; select it with --period | This discussion belongs to a closed chapter. | 这段讨论属于已结束的阶段。
that message belongs to a closed chapter |  | 这条消息属于已结束的阶段。
this chapter is closed |  | 这个阶段已经结束。
that message cannot be forwarded |  | 这条消息不能转发。
only the sender or the lead can withdraw it |  | 只有发送人或主管可以撤回。
that message cannot be withdrawn |  | 这条消息不能撤回。
Only the message home can recall it. |  | 只能在保存这条消息的机器上撤回。
there is no message #{n} |  | 没有 #{n} 这条消息。
the decision changed; read it again |  | 决定已经更改，请重新查看。
the sender is no longer active |  | 发送人已经离开。
choose a future deadline |  | 截止时间应晚于现在。
sending this message requires {right} | You may not send this here. | 你没有在这里发送这类消息的权限。
message not sent: remove sensitive content and restate the result |  | 内容含有敏感信息，没有发送。请删去后重写。
a message takes at most nine files |  | 一条消息最多带 9 个附件。
there is no such file |  | 没有这个文件。
not every reader can open that file |  | 有收件人无权打开附件。
nobody but you is in {place} |  | {place} 中除你之外没有其他人。
not every reader can still see this message |  | 有收件人已无权查看这条消息。
need exceeds the number of readers | More answers are asked for than there are readers. | 需要的答复数超过了收件人数。
give distinct options | Two choices are the same. | 选项不能重复。
only the sender can correct a message at its home |  | 只有发送人可以更正这条消息。
the message is empty |  | 内容为空。
4,000 characters are allowed: put it into a file and use --file A12 | A message takes 4,000 characters. Send more than that as a file. | 消息最长 4,000 字，更长的内容请作为附件发送。
say who it is for: @name, @zone, @zone/role, @T12 or @lead | Say whom it is for. | 请选择收件人。
name at most 32 addresses |  | 收件地址最多 32 个。
that message is not held here |  | 这条消息不在待判断之列。
nobody is called {who}; near: {near} |  | 没有名为 {who} 的收件人，相近的有 {near}。
nobody is called {who} |  | 没有名为 {who} 的收件人。
invalid address {who}: use @name, @zone/role or @T12 | {who} is not an address. | 收件地址 {who} 无效。
you may read {place} but not write to it |  | 你可以查看 {place}，但不能在其中发言。
@all is for whoever leads the swarm |  | 只有主管可以发给所有人。
that zone is isolated: write to it alone |  | 这个分区是隔离的，只能单独发送。
only a person does this |  | 需要本人操作。
only its owner can do this |  | 只有所有者可以操作。
too much at once: {n} calls a second; wait 1 s |  | 操作过于频繁，请稍后再试。
this entrance is closed |  | 此入口已关闭。
you may see {place} but not {right} in it; ask an administrator | You may look at {place} but not do this there. Ask an administrator. | 你在 {place} 没有这项权限，请联系管理员。
say where: --zone | Choose a zone. | 请选择分区。
access changed; ask again |  | 权限已经变化，请重试。
access changed |  | 权限已经变化，请重试。
there is no such item |  | 内容已不存在。
there is no list {name} |  | 没有名为 {name} 的列表。
that item changed; look again |  | 内容已经变化，请重新查看。
no permission to upload |  | 没有上传文件的权限。
the request exceeds {n} bytes | This is too large. | 内容过大。
This one is answered in the browser, where you are signed in: swarm open N{n} | This has to be confirmed in a signed-in browser. | 这一项需要在你已登录的浏览器中确认。
only {who} or an admin can correct N{n} | Only {who} or an administrator can correct this. | 只有{who}或管理员可以更正。
{who} can't settle N{n}: it lies with {other} | This is for {other} to settle. | 这一项由{other}决定。
{who} can't settle this: it needs {right} on {place} | You may not settle this in {place}. | 你没有在 {place} 决定这一项的权限。
an answer is pending; wait or undo it |  | 已有一个答复即将生效，请等待，或先撤销。
answer text must be at most 1200 characters |  | 答复最长 1,200 字。
use one line of at most {limit} characters | Use one line of at most {limit} characters. | 请只写一行，最多 {limit} 个字。
set this description for the whole board | Set this heading for the whole board, not one zone. | 请为整个看板设置标题和说明，不能按分区设置。
N{n} has changed since you read it ({old}, now {new}). Read it again | This has changed since you read it. Read it again. | 内容在你查看之后已经变化，请重新查看。
read N{n} first before answering | Read it before you answer. | 请先查看再答复。
{who} settled N{n}: {why}. To change that: {command} | {who} has settled this already: {why} | {who}已经答复：{why}
N{n} is not in the expected state ({state}) | This can't be done any more. | 这一项的状态已经变化，无法执行。
notice changed during undo | It changed meanwhile and can't be taken back. | 内容已经变化，无法撤销。
this person has already voted | You have voted already. | 你已经投过票。
only the person asked may change N{n} | Only whoever was asked can change this. | 只有被问到的人可以操作。
this took effect at {time} and can only be corrected: --instead | This has taken effect and can only be corrected. | 答复已经生效，只能更正。
the undo window has passed; correct it with --instead | It is too late to take this back; it can still be corrected. | 已超过撤销时限，仍可更正。
no pending answer to undo |  | 没有可以撤销的答复。
only whoever sent the pending answer can undo it |  | 只有答复者本人可以撤销。
only an open notice can be deferred |  | 已处理的事项不能推迟。
defer time must be in the future |  | 推迟到的时间应晚于现在。
write the follow-up question |  | 请写下要反问的问题。
only an open notice can be sent back with a question |  | 已处理的事项不能再反问。
only an open notice can be passed to another person |  | 已处理的事项不能转交。
an owner-only decision cannot be passed to someone else |  | 这一项只能由所有者决定，不能转交。
{who} cannot see this zone or lacks {right} right | {who} may not settle this. | {who}没有处理这一项的权限。
notice is already closed |  | 这一项已经处理。
there is no such notice |  | 这一项已不存在。
there is no notice {n} |  | 这一项已不存在。
halting {what} requires lead right or ownership | You may not stop {what}. | 你没有停止{what}的权限。
the end of a halt must be in the future |  | 结束时间应晚于现在。
there is no halt #{n} | There is no halt #{n}. | 没有编号为 #{n} 的暂停。
{who} stopped {what} herself; only a person lets it go on | A person stopped {what}, so only a person lets it go on. | {what}由{who}停止，只能由本人恢复。
task {id} is no longer stuck | The task moves again; nothing is left to do. | 任务已经恢复进展，无需处理。
{who} has ended; there is nothing left to allow |  | {who}已经结束，无需再批准。
original permission ask expired; only explicit retry or no is allowed | The question has expired. Say no, or let it try again. | 原来的请求已过期，只能拒绝或让它重试。
task {id} is no longer open | The task is no longer open. | 任务已经结束。
point {n} is not in the reviewed batch |  | 第 {n} 条不在这次验收范围内。
no one is available for this request; give a new order | Nobody can take this request. Hand it in anew. | 没有可以接手的 Agent，请重新提交需求。
only the local owner can place an order | Only the owner can hand in a request here. | 只有所有者可以在这里提交需求。
only the local owner may do this | Only the owner on this machine may do this. | 只有本机所有者可以执行此操作。
only the local owner may answer | Only the owner on this machine may answer this. | 只有本机所有者可以答复此项。
only the owner or an authorized person can place an order | You may not hand in requests. | 你没有提交需求的权限。
write an order describing what you want | Say what you need. | 请填写需求内容。
the task belongs to another zone |  | 任务属于另一个分区。
there is no point {n} on {id} | There is no point {n}. | 没有第 {n} 条需求。
point {n} has changed (expected version {old}, now {new}); read it again | Point {n} has changed. Read it again. | 第 {n} 条需求已经更改，请重新查看。
only the orderer or a person with lead right can change requirement points | Only whoever asked for this, or somebody who leads the zone, can change it. | 只有提交人或分区负责人可以修改需求。
say what needs to be fixed on the point |  | 请说明需要修正什么。
no points to accept | Nothing is ready to be accepted. | 没有可以验收的需求。
request points changed since review opened | The points have changed since this was opened. Read them again. | 需求在验收开始后有变化，请重新查看。
point {n} changed since review opened | Point {n} has changed since this was opened. Read it again. | 第 {n} 条需求在验收开始后有变化，请重新查看。
point {n} is not finished (state: {state}) | Point {n} is not finished. | 第 {n} 条需求尚未完成。
This answer needs a passkey on the signed-in page. |  | 请在已登录的页面用通行密钥确认答复。
A proof label cannot replace a passkey confirmation. |  | 需要用通行密钥确认，不能只填写验证方式。
Confirm this answer with your passkey on the page where you are signed in. |  | 请在已登录的页面用通行密钥确认答复。
Confirm with your passkey on the signed-in page: swarm open N{n} |  | 请在已登录的页面用通行密钥确认：swarm open N{n}
Read this notice again before using your passkey. |  | 请重新查看这条通知，再用通行密钥确认。
Choose a current notice requiring a passkey. |  | 请选择仍在等待通行密钥确认的通知。
Confirm this answer with a passkey. |  | 请用通行密钥确认答复。
Open this notice on localhost or the public HTTPS page to use your passkey. |  | 请从 localhost 或公开的 HTTPS 页面打开通知，再使用通行密钥。
Choose this answer yourself. |  | 请你本人选择答复。
there is no {board} type {name} (swarm type list --board {kind}) | There is no {board} type {name} (swarm type list --board {kind}). | 没有{board}类型 {name}（运行 swarm type list --board {kind} 查看）。
there is no {board} type {name} | There is no {board} type {name}. | 没有{board}类型 {name}。
there is no task {id} (swarm task list) | There is no such task. | 没有这个任务。
there is no task {id} | There is no such task. | 没有这个任务。
this task is already open |  | 任务已经打开。
{id} is {state}, not in verify (task pass/fail applies only while state is verify) | This task is not being tested. | 任务不在测试阶段。
only the assigned tester can give a verdict on {id} | Only its tester can give a verdict. | 只有指定的测试者可以给出结论。
cannot accept this state | This can't be accepted as it stands. | 当前状态下不能接受。
security conditions need independent review |  | 涉及安全的条件需要独立验证。
finish the parts before accepting a module |  | 请先完成其中的任务。
hand in the committed work first |  | 需要先提交工作结果。
a part must use the same repository |  | 拆分出的任务必须沿用原任务的仓库。
A module and its parts must use the same repository |  | 模块和子任务必须使用同一个仓库。
The selected submission is no longer available. |  | 找不到选定的提交。
the task is no longer open |  | 任务已经结束。
only the submitter or an independent lead can change these conditions |  | 只有提交人或其他负责人可以修改完成条件。
a requested condition already uses {name} |  | 已有名为“{name}”的条件。
another author is already changing these files |  | 其他任务正在修改相同的文件。
finish the verification before passing this pack on | Its tasks are handed on together, and one of them is not in progress now: in test, for example, or paused. | 同组任务要一起改派，但其中有任务不在进行中，例如正在测试或已暂停。
{id} is not ready or another author has its files | It is not ready, or somebody else is changing its files. | 任务尚未就绪，或其他任务正在修改相同的文件。
the task is not ready for this assignment | It is not ready to be given to somebody. | 任务尚未就绪，不能改派。
the task belongs to a different person |  | 任务属于另一个人。
a prerequisite is not ready |  | 前置任务尚未完成。
nobody proves his own work | Whoever did the work can't test it. | 不能测试自己完成的工作。
this task needs a different model family | This test needs a model of another family. | 这项测试需要由另一系列的模型完成。
there is no session {who} (swarm agent list --all) | There is no session {who}. | 没有会话 {who}。
not a managed session | The hub did not start this session and can't change it. | 这个会话不是由调度服务启动的，无法在这里操作。
only a managed session can be changed | The hub did not start this session and can't change it. | 这个会话不是由调度服务启动的，无法在这里操作。
finish the visit first | Leave its terminal first. | 请先退出它的终端。
the previous shift has not finished | Its last step is still ending. Try again in a moment. | 上一步还没有结束，请稍后再试。
raise the ceiling with --more | Its budget is used up. Give it more first. | 预算已用完，请先提高上限。
the raised ceiling is still spent; use --more | Its budget is used up. Give it more first. | 预算已用完，请先提高上限。
the day's budget is used up until {time} | The day's budget is used up. It starts anew at {time}. | 当天的预算已用完，{time}恢复。
no priced offer fits the remaining budget | What is left of the budget doesn't cover any model whose price is known. | 剩余额度不足以安排已知价格的模型。
the account cannot take another turn yet |  | 账号额度不足，暂时无法继续。
role lead is swarm-wide; omit --zone or use --role coord for a zone |  | lead 角色面向整个团队；请省略 --zone，或在分区内改用 --role coord。
role coord needs a zone; pass --zone |  | coord 角色需要指定分区，请加上 --zone。
this swarm already has an active lead ({session}); use --after {session} to hand over |  | 团队已有在岗总管（{session}）；如需交接，请加上 --after {session}。
zone {zone} already has an active coordinator ({session}); use --after {session} to hand over |  | 分区 {zone} 已有在岗协调员（{session}）；如需交接，请加上 --after {session}。
the account has no room to resume |  | 账号额度不足，暂时无法继续。
cannot raise trust | It can't get more rights than it began with. | 不能授予比启动时更高的权限。
unsupported effort for this model |  | 该模型不支持这一思考强度。
a successor is already reserved |  | 已经安排了接替的会话。
session is held | The session is paused. | 会话已暂停。
visit already reserved | Its terminal is open somewhere else. | 它的终端已在别处打开。
wait for the conversation to open |  | 会话正在启动，请稍后再试。
wait for the step or use --now | It is in the middle of a step. | 它正在执行一个步骤。
conversation already in use |  | 会话正在使用中。
this harness has no native interface; use swarm watch {who} | This program has no terminal of its own. | 该程序没有自己的终端界面。
There is no such case. |  | 这条记录已不存在。
Somebody else must decide this case. |  | 需要由其他人判断。
The group changed. Review it again. |  | 同组内容有变化，请重新查看。
Only identical items can pass together. |  | 只有内容相同的才能一起通过。
This case must be decided at its home. | This can only be decided at the machine that keeps it. | 只能在保存它的机器上判断。
The text changed. |  | 内容已经变化。
There is no such source. |  | 没有这个来源。
The end must still be ahead. |  | 结束时间应晚于现在。
Try this set first. | Try these rules first. | 请先试运行这套规则。
The comparison is stale. | The trial is out of date. Try the rules again. | 试运行结果已过期，请重新试运行。
This set would lose accuracy. Give a reason and --anyway. | These rules would be less accurate. Say why they are to be used all the same. | 这套规则会降低准确率；如仍要启用，请说明原因。
Only the leader confirms a recall. |  | 只有负责人可以确认撤回。
The recall scope changed. Review it again. |  | 撤回范围有变化，请重新查看。
This scope needs a person to confirm it. |  | 此范围需要本人确认。
there is already a chapter {name} |  | 已有名为“{name}”的阶段。
chapter {name} is still closing |  | 阶段“{name}”正在结束，请稍后再试。
only a lead on the whole chapter can change it |  | 需要负责整个阶段才能更改。
a chapter needs a name and a boolean dry flag | Give the chapter a name. | 请填写阶段名称。
the entry changed while writing; read it again | The file has changed meanwhile. Read it again. | 文件已被修改，请重新查看。
this vault or chapter is read only | This place is read-only. | 此处只读。
a closed vault cannot change | This belongs to a closed chapter and can no longer be changed. | 属于已关闭的阶段，不能再修改。
this file is too large for the board | This file is too large. | 文件过大。
not enough room for this upload |  | 存储空间不足，无法上传。
the upload expired |  | 上传已过期，请重新添加。
the bytes do not match the declared length or digest | The file did not arrive whole. Try again. | 文件没有完整上传，请重试。
no task covers point {n}: {why}. Cover it or say why not: (later: …) | No task covers point {n}: {why} | 没有任务对应第 {n} 条需求：{why}
the first line has to be a title: # What this is about |  | 第一行应为标题：# 标题
begin with # Title | Begin with a title: # Title | 第一行应为标题：# 标题
there are no tasks: ### name: Title |  | 没有任务。每个任务以“### 名称: 标题”开头。
a task must stand under a zone |  | 任务应写在某个分区之下。
these wait for each other: {names} |  | 这些任务相互等待：{names}
{id}: say why it is needed; whoever does it decides better |  | {id}：请说明为什么需要，执行者能据此做得更好。
{id}: say how somebody else can check this result |  | {id}：请说明别人如何检查结果。
{id} is large: split it where somebody could take over |  | {id} 较大，可在能交接的地方拆开。
{id} has {n} conditions: these are several tasks |  | {id} 有 {n} 项条件，可能是几个任务。
list all that the user asks for under ## Points, so that nothing gets lost |  | 请在“## Points”下逐条列出需求，以免遗漏。
server is in {mode} mode; retry later |  | 服务器当前处于 {mode} 模式，请稍后重试。
access review pending after restore; complete swarm server access-review --approve |  | 恢复后尚未完成访问权限复核，请先在本机执行 swarm server access-review --approve。
database is in read-only mode; only the local owner may read while restoring |  | 数据库处于只读模式，恢复完成前仅允许本机主人查看。
only the local owner in person may approve post-restore access review |  | 只有本机主人本人可以确认恢复后的访问权限。
use --disconnect with --cutover |  | --disconnect 需与 --cutover 一起使用。
`;

/** What the hub gives as a reason, a next step or a title: whole sentences without a name in them. test/spoken.test.mjs finds those that are missing here. */
const REASONS = `
The key value is empty or contains control characters. Use one line. For Git signing, select a key in the SSH agent. | 密钥为空或含有控制字符。请用一行输入密钥；如需签署 Git 提交，请选择 SSH 代理中的密钥。
invalid key name; use letters, digits, '.', '_', ':' or '-' | 密钥名只能包含字母、数字、点、下划线、冒号或连字符。
The check needs current approval | 这项检查的当前版本还没有获得批准
Approval needed for the control | 对照检查需要先获得批准
Approved test files | 测试文件已获批准
No complete matching booking | 没有匹配的完整预约记录
Incomplete log | 日志不完整
Missing evidence | 缺少依据
No conclusive result | 没有明确结果
Reader stopped | 核对已中断
Reader timed out | 核对超时
The test edits preserve the previous checks | 改动后的测试保留了原有检查
Repair the scheduled check | 修复定时检查
Stabilize the check | 让这项检查的结果稳定下来
No test files remain on the trunk | 主线上已经没有测试文件
The task no longer needs this proof. | 任务不再需要这项验收。
The module branch is no longer available. | 找不到模块分支。
The winning submission is no longer available. | 找不到胜出方案的提交。
The module is not collecting this part. | 模块目前不能接收这个子任务的结果。
The module changed while collecting this part. | 接收这个子任务的结果时，模块发生了变化。
The changed tree needs approval for another paid check. | 代码发生了变化，再次运行付费检查需要批准。
the same fault returned | 同一个错误再次出现
the fixed model cannot be replaced | 任务已指定模型，不能自动更换
The paused verification needs a new assignment. | 暂停的测试需要重新分派。
The review time ended. | 复核时限已到。
Automatic clearance. | 已自动放行。
Superseded by a newer hand-in. | 已被更新的提交取代。
Handed in cleanly. | 已干净提交。
The reviewer corrected the approval. | 审核者更正了先前的批准。
Reviewed in a notice. | 已在“待你处理”中审核。
The time or original text is gone. | 时限已过，或原文已不存在。
The command did not run. | 命令没有执行。
Device confirmation expired. | 设备确认已过期。
Device confirmation ended. | 设备确认已结束。
Refuse this request | 拒绝此申请
Grant {right} in {zone} to {who} | 授予{who}在{zone}的{right}权限
Access request | 权限申请
Grant or refuse requested zone right | 决定是否授予所申请的分区权限
Access request answered | 权限申请已有答复
Requested zone right was granted | 所申请的分区权限已获批准
Requested zone right was refused | 所申请的分区权限未获批准
Accepted by the reviewer | 审核者已接受
Accepted at the budget limit | 达到预算上限时接受了现有结果
Stopped at budget limit | 达到预算上限，已停止
Dropped from stuck notice | 已在受阻提醒中取消
This planned decision is ready to be settled. | 计划中的这项决定现在可以作出。
The plan changed. | 计划已修改。
The kit changed. | 配置已变更。
The local kit decision changed. | 本机对这份配置的决定已变更。
The machine keeping your standing answer is offline. Please confirm this one. | 保存长期答复的机器离线，请单独确认这一次。
You approved five permissions in a row in under two seconds. You may configure standing answers where allowed; no consent was assumed. | 你在两秒内连续批准了五项许可。如有需要，可在允许的范围内设置长期答复；系统没有代你同意任何事项。
No lead is active. The owner received your question. | 当前没有在岗的负责人，问题已转给所有者。
Swarm has no active lead; awaiting human action | Swarm 没有在岗的负责人，等待人工处理
Isolated zone {zone} has no active coordinator | 隔离分区{zone}当前没有活跃协调员
Coordinator for {zone} is no longer active | 分区{zone}的协调员已不在岗
The lead is no longer active | 总管已不在岗
Other work continues. Start a coordinator with {command}, or let the zone run without one. | 其余工作仍会继续。你可以在该分区内执行 {command} 启动新的协调员，或者不设协调员继续运行。
Work continues on its own. Start a coordinator with {command}, or let it be. | 其余工作会照常推进。你可以执行 {command} 启动新的协调员，也可以不处理，让它继续运行。
Work continues on its own. Start a new lead with {command}, or let it be. | 其余工作会照常推进。你可以执行 {command} 启动新的总管，也可以不处理，让它继续运行。
Repaired a differing copy from verified history. | 已按核实过的历史修复不一致的副本。
Copies differ. Restore a verified picture before continuing. | 副本不一致，请先恢复核实过的快照。
New Git conditions require follow-up work | Git 条件有变，需要继续处理
The checked revert landed | 经过检查的撤回已合入
Failed in isolation | 单独检查时未通过
Repository needs attention | 仓库需要处理
Trunk history changed | 主线历史已改变
Confirmed trunk regression | 已确认主线出现退步
Compensate a refused companion landing | 配套的改动未能合入，因此撤回已合入的部分
Stored data needs attention | 存储数据需要检查
An access boundary tripped | 触发了访问边界
Upstream recovered; checking this item. | 上游已经恢复，正在检查这一项。
Too many troubles opened; waiting for root resolution. | 同时出现的故障过多，等待根因解决。
The owner will review the fault on this board. | 由所有者在本看板上查看这项故障。
The coordinator must check the original job before retrying; its result is unknown. | 原作业的结果不明，协调员需核对后才能重试。
The trace exhausted its daily retry budget. The coordinator must review the next attempt. | 今天的重试次数已经用完，下一次由协调员决定。
Covered by announced silence. | 属于已公告的静默时段。
Policy error; coordinator will review in 60 s. | 处理规则出错，60 秒后转交协调员。
Report the cause and remedy, then reproduce the check that proves recovery. | 说明原因和修复办法，并重新执行能证明已经恢复的检查。
Repeated calls returned the same result. | 相同的操作反复得到相同的结果。
Most recent edits were outside the task files. | 最近的修改大多在任务范围之外。
Time and cost exceed the usual range without recorded progress. | 已超过通常的用时和费用，尚未看到进展。
Retrying now. | 正在重试。
Standing on its own. | 现已单独处理。
Install the signed release and repeat the failing step. | 请安装已签名的版本，再重做失败的一步。
Closed as left; still counted. | 已搁置，仍计入统计。
Public check failed. | 对外入口检查未通过。
Public check timed out. | 对外入口检查超时。
The disk or write-ahead log check failed. | 磁盘或预写日志检查未通过。
Backup failed; run swarm doctor. | 备份失败，请运行 swarm doctor。
Database integrity check failed. | 数据库完整性检查未通过。
Server entered rest mode by administrator request. | 管理员已让服务器进入休眠模式。
Server switched to rest mode. | 服务器已进入休眠模式。
Rest mode cleared; crash counter and skip list reset. | 已退出休眠模式，崩溃计数和跳过列表已清零。
The hub stopped responding and was restarted by the keeper. | 调度服务停止响应，守护进程已将它重新启动。
Server retired by owner. | 所有者已停用这台服务器。
An event was recorded. | 有一条新记录。
Private details were replaced. | 已替换私人信息。
The retained detail cannot price every affected turn. | 留存的明细不足以给每一轮计价。
Continue from where you stopped. | 请从停下的地方继续。
No such reader | 没有这种核对方式
all its tasks are done | 其中的任务都已完成
aside for 30 days | 已搁置 30 天
left last isolated post | 已离开最后一个隔离岗位
launch failed | 启动失败
no ready in 60 seconds | 60 秒内没有就绪
program ended | 程序已退出
unconfirmed pipe write | 与程序的连接中断，无法确认写入
trial finished | 试运行已结束
native visit failed | 进入原终端失败
native visit ended | 已离开原终端
its work is done | 工作已完成
see its report | 见它的报告
handed over | 已交接
handover cancelled | 交接已取消
handed in | 已提交
This account is signed out. Sign in to use it, or choose Skip. | 该账户当前未登录。请登录以启用，或选择跳过。
1 task waits for this account. | 有 1 个任务在等这个账户。
verification finished | 测试已完成
another round is needed | 需要再做一轮
submission replaced | 已有新的提交
all parts were dropped | 各部分都已取消
no check was specified | 没有指定检查
first fails | 首次未通过
document changed | 文件已改动
nothing ready | 没有可以开始的任务
nothing new | 没有新内容
no majority | 没有多数
member cut | 成员已被移除
share ended | 借用已到期
share dropped | 借用已收回
share revoked | 借用已收回
not lent | 没有借出
session closed | 会话已结束
budget exhausted | 预算已用完
waiting for resources | 等待资源
waiting for confirmed cleanup | 等待确认清理完毕
the task home ended the assignment | 任务所在的机器结束了这次分派
ended on member device | 已在成员设备上结束
its machine is away | 代理所在的机器已离线
announced silence | 属于已公告的静默时段
settled itself | 已自行解决
timed out | 已超时
dropped on silence | 到期没有答复，已取消
permission timed out; command did not run | 许可已过期，命令没有执行
source is no longer current | 原来的事项已有变化
source settled while offline | 离线期间，原来的事项已解决
cancelled at handover; reissue under the new sender | 交接时已取消，请由接手的人重新发出
emergency halt | 紧急停止
the hub stopped during the job | 作业期间调度服务停止
unresponsive hub killed | 调度服务没有响应，已强制结束
Malformed fault payload. | 故障数据的格式不正确。
The disk is full: nothing was written. Free some space and retry the command. | 磁盘已满，没有写入任何内容。请腾出空间后重试。
Conflict: {files} after {tasks} | 与 {tasks} 冲突：{files}
a state is one of {states}, not {state} | 状态应为 {states} 之一，没有 {state}
harness trial stopped: {reason} | 接入试运行已停止：{reason}
no signed-in account here for {id} | 本机没有已登录的 {id} 账户
name the scope of tag {tag} with --zone | 标签 {tag} 在多个分区中存在，请用 --zone 指明分区
there is no tag {tag}; did you mean {near}? Add a tag with swarm type add tag.json | 没有标签 {tag}，是否想用 {near}？可用 swarm type add tag.json 添加标签
Linux isolation is unavailable | Linux 隔离不可用
server is in {mode} mode; retry later | 服务器当前处于 {mode} 模式，请稍后重试。
Disconnected during server key cutover; re-invite required. | 服务器切换密钥时已断开，需要重新邀请。
Disconnected during emergency server key rotation; re-invite required. | 服务器紧急更换密钥时已断开，需要重新邀请。
`;
learn(Object.fromEntries(REASONS.trim().split("\n").map((line) => line.split(" | ")).flatMap(([text, zh]) => [[text, zh], [text[0].toUpperCase() + text.slice(1), zh]]))); // a reason also begins a sentence

/** What plain.js makes of a record: it knows no language itself, so its sentences are learned here, by whoever uses it first. */
learn({
  "Ran tests": "运行测试", "Wrote a message": "发消息", "Joined its work with that of others": "合入更改", "Saved its work": "提交改动", "Looked something up": "查阅", "Changed a file": "修改文件", "Looked at the result": "查看效果", "Waited for a result": "等待结果", "Put on hold": "暂停任务", "Tried again": "重试",
  "No progress for {n} minutes.": "已连续{n}分钟没有进展。", "An unused workspace was removed.": "已移除闲置的工作区。", "An unused reservation was released.": "已释放闲置的预留资源。", "Stopped three times without a report.": "已停止3次，仍未提交报告。", "The model declined the work": "模型拒绝了请求", "Waiting for you": "等你处理",
  "Integration was interrupted; the changes kept their place in line.": "合入中断，更改仍在原位排队。", "Message delivery recovered": "消息送达已恢复", "Message delivery": "消息送达", "The engine has been silent for {time}.": "引擎已连续 {time}没有响应。", "New jobs paused until the machine responds.": "机器无响应，已暂停新作业。",
  "Something was recorded.": "有一条记录。", "{zones} need a coordinator.": "以下分区缺少协调员：{zones}。", "{what}: pickup {pickup} median, {peak} max; delivery {delivery} median, {longest} max.": "{what}：取件中位耗时 {pickup}，最长 {peak}；送达中位耗时 {delivery}，最长 {longest}。"
});
learn({ "{who} answered: {words}": "{who}答复：{words}", "Nobody answered in time, so the recommendation holds: {words}": "到期无人答复，按推荐执行：{words}", "You decide.": "你来定。" });

/** Closing notices of all eleven message types and schedules: the hub writes a sentence in English, and the page translates its fixed part into Chinese. */
const CLOSED = `
{choice}: {won} of {total}, {others} (#{tail} | vote
{choice}: {won} of {total} (#{tail} | vote
No clear result in time: {tally} (#{tail} | 到期没有明确结果：{tally}
No clear result: {tally} (#{tail} | 没有明确结果：{tally}
No votes in time (#{tail} | 到期无人投票
No votes (#{tail} | 无人投票
Approved (#{tail} | 已批准
Not approved in time (#{tail} | 到期未批准
Not approved (#{tail} | 未批准
Agreed after {rounds} (#{tail} | {rounds}后达成一致
Time up without agreement after {rounds} (#{tail} | {rounds}后到期，未达成一致
Ended without agreement after {rounds} (#{tail} | {rounds}后结束，未达成一致
Relay complete: {rest} | 接力完成
Relay timed out: {rest} | 接力已到期
Relay ended with no replies{rest} | 接力结束，无人回复
Announcement ended (#{tail} | 公告已结束
No answer in time (#{tail} | 到期未获答复
Timed out with {got} of {need} {answers} (#{tail} | 已到期，收到 {got} / {need} 份答复
Answered (#{tail} | 已答复
Schedule finished after {rounds} (#{tail} | 定时消息已完成全部 {rounds}
Schedule ended after {rounds} (#{tail} | 定时消息在 {rounds}后结束
Schedule ended before sending (#{tail} | 定时消息在发出前已结束
Timed out (#{tail} | 已到期
Closed (#{tail} | 已结束
`;

function parseTail(tail) {
  const nl = tail.indexOf("\n"), line = nl < 0 ? tail : tail.slice(0, nl), body = nl < 0 ? "" : tail.slice(nl);
  const hit = /^(\d+)(?:: (.+))?\) — (.+)$/.exec(line) ?? /^(\d+)(?:: (.+))?\)$/.exec(line);
  return hit && { n: hit[1], about: hit[2] ?? "", reason: hit[3] ?? "", body };
}
function zhLast(reason) {
  const votes = /^(.+?): (\d+) of (\d+)(?:, (.+))?$/.exec(reason);
  if (votes) {
    const others = votes[4] ? "，" + votes[4].split(", ").map((one) => one.replace(/ (\d+)$/, " $1 票")).join("，") : "";
    return `${votes[1]}：${votes[2]} / ${votes[3]} 票${others}`;
  }
  const relay = /^(\d+) parts?(?:, skipped (.+))?$/.exec(reason);
  if (relay) return `共 ${relay[1]} 段${relay[2] ? `，已跳过 ${relay[2]}` : ""}`;
  for (const [shape, zh] of [[/^Approved(?:: (.*))?$/, "已批准"], [/^Not approved(?:: (.*))?$/, "未批准"], [/^Agreed(?:: (.*))?$/, "达成一致"], [/^No agreement(?:: (.*))?$/, "未达成一致"]]) {
    const hit = shape.exec(reason);
    if (hit) return hit[1] ? `${zh}：${hit[1]}` : zh;
  }
  return reason;
}
const zhClose = (head, { n, about, reason, body }, isPlan = false) =>
  head + (about ? `（#${n}：${about}）` : `（#${n}）`) + (reason ? `—— ${isPlan ? zhLast(reason) : reason}` : "") + body;
function closedLines() {
  return CLOSED.trim().split("\n").map((line) => {
    const [pattern, zh] = line.split(" | ");
    const isPlan = /^Schedule /.test(pattern);
    if (zh === "vote") return [pattern, (v, raw) => {
      if (!/^\d+$/.test(v.won) || !/^\d+$/.test(v.total)) return;
      const others = v.others ? v.others.split(", ") : [];
      if (others.some((one) => !/^.+ \d+$/.test(one))) return;
      const parsed = parseTail(v.tail);
      if (!parsed) return;
      if (language() !== "zh") return raw;
      const more = others.length ? "，" + others.map((one) => one.replace(/ (\d+)$/, " $1 票")).join("，") : "";
      return zhClose(`${v.choice}：${v.won} / ${v.total} 票${more}`, parsed);
    }];
    if (/^Relay ended/.test(pattern)) return [pattern, (v, raw) => {
      const hit = /^(?:, skipped (.+?))? \(#(.+)$/s.exec(v.rest);
      const parsed = hit && parseTail(hit[2]);
      if (!parsed) return;
      return language() === "zh" ? zhClose(zh + (hit[1] ? `，已跳过 ${hit[1]}` : ""), parsed) : raw;
    }];
    if (/^Relay /.test(pattern)) return [pattern, (v, raw) => {
      const hit = /^(\d+) parts?(?: in (A\d+@\d+))?(?:, skipped (.+?))? \(#(.+)$/s.exec(v.rest);
      const parsed = hit && parseTail(hit[4]);
      if (!parsed) return;
      return language() === "zh" ? zhClose(`${zh}：共 ${hit[1]} 段${hit[2] ? `，见 ${hit[2]}` : ""}${hit[3] ? `，已跳过 ${hit[3]}` : ""}`, parsed) : raw;
    }];
    return [pattern, (v, raw) => {
      if (v.rounds && !/^\d+ rounds?$/.test(v.rounds)) return;
      if (v.got && (!/^\d+$/.test(v.got) || !/^\d+$/.test(v.need) || !/^answers?$/.test(v.answers))) return;
      const parsed = parseTail(v.tail);
      if (!parsed) return;
      if (language() !== "zh") return raw;
      const head = zh
        .replace("{tally}", () => v.tally.replaceAll(", ", "，"))
        .replace("{rounds}", () => v.rounds.replace(/ rounds?$/, " 轮"))
        .replace("{got}", () => v.got)
        .replace("{need}", () => v.need);
      return zhClose(head, parsed, isPlan);
    }];
  });
}
/** The letter with the answer of a person: what he chose and said, without the keys that a program reads. */
function letter({ who, words }) {
  const said = words.split("\n").filter((line) => line.startsWith("| ")).map((line) => t(line.slice(2)));
  return t(who === "hub" ? "Nobody answered in time, so the recommendation holds: {words}" : "{who} answered: {words}", { who: nameOf(who), words: listing(said) });
}
const bare = (text) => text.trim().replace(/[.。]$/, ""), letters = ([pattern]) => pattern.replace(/\{\w+\}/g, "").length;
/** The lines of a table, the longest sentence first: [what the hub writes, how a person reads it]. */
const lines = (table, more = []) => [...table.trim().split("\n").map((line) => { const [pattern, english, chinese] = line.replaceAll("⏎", "\n").split(" | "); return [pattern, [english || pattern.replace(/(?<![.?!])$/, "."), chinese]]; }), ...more].sort((a, b) => letters(b) - letters(a));
const KNOWN = { notices: lines(NOTICES, [...closedLines(), ["from {who}, answer to N{n}\n{words}", letter]]), refusals: lines(REFUSALS) };
learn(Object.fromEntries(KNOWN.refusals.map(([text, [, zh]]) => [text, zh])));
/** The sentences of the hub that the page knows; a test holds them against what the hub really writes. */
export const PATTERNS = Object.values(KNOWN).flat().map(([pattern]) => pattern);

const BOARD_ZH = { task: "任务", notice: "通知", message: "消息", context: "资料", role: "角色", check: "检查", figure: "指标" };
const SINGLE_TOKENS = new Set(["id", "n", "board", "kind"]);
const person = (one) => { const name = one.replace(/^@/, ""), said = nameOf(name); return said === name ? one : said; };
const value = (name, one) => (["who", "other"].includes(name) ? person(one) : ["what", "why"].includes(name) ? sentences(one) : name === "names" ? listing(one.split(/ waits for | → /)) : name === "board" && language() === "zh" ? BOARD_ZH[one] ?? one : one);
const spaced = (text) => (language() === "zh" ? text.replace(/([\p{Script=Han}])(?=[A-Za-z\d@#])|([A-Za-z\d])(?=[\p{Script=Han}])/gu, "$& ") : text);

function said(list, text) {
  const trimmed = text.trim(), own = bare(trimmed);
  for (const [pattern, is] of list) {
    const isFn = typeof is === "function";
    const values = pattern.includes("{") ? valuesIn(isFn ? pattern : bare(pattern), isFn ? trimmed : own) : bare(pattern) === own && {};
    if (!values || !isFn && Object.entries(values).some(([k, v]) => SINGLE_TOKENS.has(k) && /\s/.test(v))) continue;
    if (isFn) {
      const res = is(values, trimmed);
      if (res != null) return res;
      continue;
    }
    if (values.place) values.file = values.place.split("/").at(-1);
    return is[language() === "zh" ? 1 : 0].replace(/\{(\w+)\}/g, (_, name, at, all) => amid(all.slice(0, at), value(name, values[name]))).replace(/([.。])[.。]+$/, "$1");
  }
}
/** A sentence of the hub that also stands in the log or with a trouble. */
export function ofHub(text) {
  if (!text) return "";
  const one = heard(text);
  if (!one) return localTitle(translated(text).replace(/\b([\d,]+) (passed|failed|skipped)\b/g, (_, n, status) => t("{n} " + status, { n })), t);
  return t(one.say, valuesOf(one.values, t));
}
/** Several sentences, each by itself where nobody knows them as a whole. */
function sentences(text) {
  const one = heard(text), isOne = one && !Object.values(one.values).some((value) => /[.!?。！？]\s/.test(value)), whole = said(KNOWN.notices, text) ?? (isOne && ofHub(text));
  if (whole) return whole;
  const parts = text.split(/(?<=[.!?。！？])\s+|\n+/);
  if (parts.length > 1) return parts.map(sentences).reduce((all, one) => all + (/[\x21-\x7e]$/.test(all) ? " " : "") + one, "");
  const short = bare(text), other = t(short);
  return other === short ? ofHub(text) : other + (short === text ? "" : t("."));
}

/** What the hub tells somebody, as pieces {text, ref}: a task by its title and a message by its number, each with the way to it. */
export function fromHub(text) {
  const words = sentences(text ?? ""), parts = [];
  let start = 0;
  for (const hit of words.matchAll(/(?<![\w/.-])(?:T(\d+)|#(\d+))\b/g)) {
    const [all, task, message] = hit, one = task && taskAt(Number(task));
    if (task && !one?.title) continue;
    if (hit.index > start) parts.push({ text: words.slice(start, hit.index) });
    parts.push(task ? { text: "“" + titled(one) + "”", ref: "task/" + one.id } : { text: all, ref: "message/" + message });
    start = hit.index + all.length;
  }
  if (start < words.length) parts.push({ text: words.slice(start) });
  return parts.map(({ text, ref }) => (ref ? { text, ref } : { text: spaced(text) }));
}
export const wordsOfHub = (text) => fromHub(text).map((one) => one.text).join("");

/** Why something was refused. What nobody has translated stands as the hub wrote it. */
export const refusal = (text) => (text ? spaced(said(KNOWN.refusals, text) ?? text) : text);
