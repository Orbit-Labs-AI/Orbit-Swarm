# 报告安全漏洞

[English](SECURITY.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

请不要把安全漏洞写在 Issue 里，那里谁都能看到。请单独告诉我们：在这个仓库的页面上选择 **Security**，再选择 **Report a vulnerability**。GitHub 会打开一段不公开的对话，我们可以在那里一起查看并准备修复。

最能帮到我们的是

- 你用的版本（`swarm version`）和操作系统，
- 别人能借此做什么，需要先有哪些权限，
- 重现的步骤，最好在 `swarm demo` 的看板上，不要带真实的密钥和内容。

修复只针对最新的版本。我们会在发布说明里写上你的名字，除非你不希望这样。

我们认为属于漏洞的有：没有权限却能看到、改动或发送内容，绕过 Agent 周围的隔离，取得密钥，以及安装或更新时接受了没有我们签名的文件。guard 会漏掉一些误导 Agent 的内容，这是已知的，见 [Wiki 第 9 章](docs/wiki/09-safety-and-privacy.zh-CN.md)；请用普通的 Issue 告诉我们，我们会把它加进样本。
