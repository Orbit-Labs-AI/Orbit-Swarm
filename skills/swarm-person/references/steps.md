# Give the owner a procedure, not a diagnostic

Use `need act` only when the owner must do something. Explain what waits and what happens on confirmation in `--why`.
If there is more than one action, attach a short Markdown file with `--steps`. The owner can check off each step or ask you for help at that step.

Write in the language of `swarm set userLanguage`. Start each step with `## 1. Title`, numbering from one without gaps.
Use one line each for `Do:`, `Expect:` and `If not:` (Chinese: `操作：`, `应看到：`, `否则：`).
Name the button or field, the visible result, and a safe way out if the screen differs. Put one copyable command in a fenced shell block.
The board never runs it. Omit passwords, account details and private keys. For a picture, add `Picture: A12` or `图片：A12` using the actual number
of a PNG, JPEG, GIF or WebP already in the library. Keep each picture under 4 MiB.

## Example

Save the following as `connection.md` for an owner who reads Chinese.

````md
## 1. 查看本机服务
操作：在终端粘贴下面的命令，按回车。
```sh
swarm server
```
应看到：第一行显示“守护进程 …；调度服务 …：正常”（英文环境下以 keeper 开头并显示 healthy）。
否则：如果提示服务没有运行，请停在这里，用“这一步遇到问题”告诉我屏幕上的提示。

## 2. 查看连接状态
操作：回到看板，在左上角查看连接状态。
应看到：“实时”两个字。
否则：刷新一次；若仍显示“已断开”，请记录断开时间并反馈，勿重复刷新。
````

```sh
swarm need act "检查本机服务和看板连接" --why "连接中断时，看板无法显示最新进度。" --steps connection.md
```

For a preview that needs no answer, use `swarm need read "迁移报告" --why "可查看本周迁移结果。" --file A12`.
The hub requests a review when the work is finished. Give `--urgent` a reason only if the owner should interrupt other work.

To correct an open request, repeat the complete command with `--update N12` using its actual number.
If the problem has gone away, withdraw the request with `swarm notice drop N12 "同步已自动恢复。"`.
Withdrawal does not record permission or pretend the owner answered.
