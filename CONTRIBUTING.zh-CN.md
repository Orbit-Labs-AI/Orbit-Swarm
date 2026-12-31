# 参与开发

[English](CONTRIBUTING.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

谢谢你愿意参与。这一页说明怎样从源码运行、一次修改应当是什么样子，以及合并之前会检查什么。

## 从源码运行

需要 Node 26 或更新的版本和 Git，不用安装别的东西。

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

设了 `SWARM_ROOT` 和 `SWARM_PORT`，试验就不会碰到你平时在用的看板。`node test/trial.mjs lively` 在同一个端口打开一块虚构的看板，里面有很多 Agent；你在 `web/` 里改了什么，刷新就能看到。

## 测试

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
```

开发时运行与修改有关的文件，提交之前全部运行一遍；电脑配置不高时，加上 `--test-concurrency=2` 可以给别的程序留出余地。测试不联网，不调用真实的模型，时钟由测试自己控制。整块看板和较长的流程放在 `test/slow` 里。修好一个故障，就补一个不修会失败的用例。

## 程序的结构

`core/` 是记录和各部分共用的机制，`modules/` 是任务、消息等各个部分，`harness/` 是各种 Agent 的适配，`surface/` 是命令、HTTP 和 MCP，`web/` 是网页。模块声明自己的数据表、命令和反应，帮助、权限和 HTTP 地址由此生成。[编写模块](guide/module.md)从一个文件讲到能运行的命令，[Wiki 第 1 章](docs/wiki/01-structure.zh-CN.md)说明为什么这样设计。

## 一次修改应当是什么样子

- 每次只改一件事，并用一句话说明对使用者有什么不同。
- 不增加依赖。已经有办法做到的事，不再添第二种办法。
- 给人看的内容，中英文都要有。每个术语用哪个中文词，以[术语表](docs/glossary.md)为准。
- 命令或模块有变化时，执行 `node tools/docs.mjs --installed`（会更新 `docs/commands.md`、`docs/http.md`、`docs/errors.md` 和 `docs/modules.md`）。图片里的页面有变化时，重新拍摄图片，方法见[图片的统一规范](docs/assets/STYLE.zh-CN.md)。

较大的改动请先开一个 [Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) 商量，免得白做。安全漏洞请看[安全说明](SECURITY.zh-CN.md)。
