# 安全政策

[English](SECURITY.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

## 报告安全漏洞

请勿在公开的 GitHub Issue、讨论区或合并请求中披露安全漏洞。请通过 GitHub 私密安全通告报告：打开[报告安全漏洞](https://github.com/Orbit-Labs-AI/Orbit-Swarm/security/advisories/new)（或在 `Orbit-Labs-AI/Orbit-Swarm` 仓库中依次选择 **Security** -> **Report a vulnerability**）。

为便于维护者尽快复现与定级，请在报告中提供：

- 当前安装版本（`swarm version`）、操作系统与处理器架构。
- 潜在影响，以及攻击者所需的最少权限。
- 最小复现步骤，尽量基于 `swarm demo`，不要附带真实密钥、令牌或私有数据。

## 响应时效

| 阶段 | 目标时限 |
| --- | --- |
| 首次确认收到 | 48 小时内（2 个工作日） |
| 复现分诊与严重度评估 | 5 个工作日内 |
| 严重（Critical）修复与通告 | 目标 7 天内 |
| 高危（High）修复与通告 | 目标 14 天内 |
| 中低危修复 | 纳入下一小版本或补丁版本发布 |

上述时限反映开源维护者的尽力承诺。除非已存在活跃利用而必须提前提示风险，协调披露会等待修复版本与签名产物发布后同步公开。

## 处理范围

| 类别 | 处理方式 |
| --- | --- |
| 跨分区或跨成员的未授权读取、修改或发送 | 私密通告（属于漏洞范围） |
| 绕过 Agent 或测试运行周围的系统隔离 | 私密通告（属于漏洞范围） |
| 泄露存储的密钥、凭据或会话令牌 | 私密通告（属于漏洞范围） |
| 安装程序或更新器接受未签名或被篡改的产物 | 私密通告（属于漏洞范围） |
| CI/CD 投毒、绕过 SHA 锁定或替换发布产物 | 私密通告（属于漏洞范围） |
| `guard` 漏检的提示词注入样本 | 普通 GitHub Issue（已知边界，会补充至样本库） |

`guard` 的已知局限与完整威胁模型见 [Wiki 第 9 章](docs/wiki/09-safety-and-privacy.zh-CN.md)。

## 支持版本

| 版本范围 | 是否支持 |
| --- | --- |
| `0.1.x`（`v0.1.0-rc.1` 预发布、`v0.1.0` 与后续 `v0.1.1-rc.1`+） | 是 |
| 更早的开发构建 | 否 |

安全修复面向最新受支持的 `0.1.x` 版本发布。

## 本地离线核验发布签名

发布压缩包与安装脚本仅使用维护者本机钥匙串中的 Ed25519 私钥离线签名（`tools/sign.mjs --keychain`）。CI 在每个目标平台将未签名产物构建两次以验证可复现性，且绝不持有签名私钥。

第 1 代受信任 Ed25519 公钥（32 字节原始公钥的 base64 编码，固化于 `core/release.mjs` 与 `install.sh`）为：

```text
xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM=
```

每次签名发布均附带 `SHA256SUMS`、`releases.json` 与 `releases.json.sig`、`install.sh` 与 `install.sh.sig`、各压缩包的 `.sig` 签名，以及包内 `MANIFEST` 与 `MANIFEST.sig`。在执行任何下载脚本前，可按如下方式离线校验 `install.sh`、`releases.json` 与压缩包：

```sh
# 1. 按 SHA256SUMS 校验压缩包摘要
sha256sum -c SHA256SUMS --ignore-missing   # Linux（macOS 请使用：shasum -a 256 -c SHA256SUMS --ignore-missing）

# 2. 使用 Node 26 内置加密模块离线校验 Ed25519 签名（可同样加入压缩包文件名）
node -e '
const crypto = require("node:crypto"), fs = require("node:fs");
const pub = "xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM=";
const key = crypto.createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "base64")]),
  format: "der", type: "spki"
});
for (const file of ["install.sh", "releases.json"]) {
  const ok = crypto.verify(null, fs.readFileSync(file), key, fs.readFileSync(file + ".sig"));
  if (!ok) { console.error("INVALID signature:", file); process.exit(1); }
  console.log("OK:", file);
}
'
```

将压缩包文件名加入上述列表即可用同一命令核验 `<archive>.sig`。`install.sh` 在解包或切换 `~/.orbit-swarm/current` 前也会自动执行上述 Ed25519 与 SHA-256 校验。

## 供应链与运行时防线

| 防线 | 强制机制 |
| --- | --- |
| 零运行时 npm 依赖 | `package.json` 无 `dependencies` 与 `devDependencies`，仅依赖 Node 26 内置模块 |
| GitHub Actions SHA 锁定 | 仓库策略 `sha_pinning_required` 强制锁定 40 位提交 SHA，并由 `.github/dependabot.yml` 每周提交更新 |
| 最小权限 CI 令牌 | 默认只读 `GITHUB_TOKEN`，每个 checkout 步骤配置 `persist-credentials: false`，禁止 Actions 批准合并请求 |
| Fork 工作流人工门禁 | 外部贡献者提交的合并请求须经维护者人工批准才运行工作流（`all_external_contributors`） |
| 离线发布签名 | CI 构建阶段拒绝任何 `.sig` 文件；签名仅通过 `tools/sign.mjs --keychain` 在本机离线完成并上传草稿 |
| 密钥与隐私扫描 | 启用 GitHub 密钥扫描、推送保护、Dependabot 安全更新及 `test/docs.test.mjs` 的 L1 隐私扫描 |
| guard 提交隔离 | `tools/check-guard-commit.mjs` 阻止同一提交同时修改 `guard` 规则与封存评测集 |
| 系统沙盒隔离 | macOS 使用 Seatbelt、Linux 使用 `bubblewrap` 与 systemd 用户 slice 隔离 Agent 与测试进程，阻止访问用户密钥与邻近工作树 |
| 存储与凭据边界 | `board.db` 仅由单进程调度服务加锁打开并启用 `secure_delete=ON` 与 `trusted_schema=OFF`；凭据保存于系统钥匙串、Secret Service 或 `0600` 文件 |

## 披露与致谢

修复发布后，除非报告者要求匿名，我们会在发布说明与安全通告中署名致谢。
