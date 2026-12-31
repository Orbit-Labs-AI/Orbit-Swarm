/** Why the hub refuses something that a person can press or write on the page. */
export const REFUSALS = `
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
authentication timeout |  | 认证超时。
invalid or expired token |  | 令牌无效或已过期。
protocol error |  | 协议错误。
expected auth frame |  | 需要先发送认证帧。
binary input only |  | 仅接受二进制输入。
server shutting down |  | 服务正在关闭。
`;

export const REFUSAL_BOARDS_ZH = Object.freeze({
  task: "任务",
  notice: "通知",
  message: "消息",
  context: "资料",
  role: "角色",
  check: "检查",
  figure: "指标"
});
