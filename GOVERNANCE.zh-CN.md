# 项目治理

[English](GOVERNANCE.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

Orbit Swarm 是由 Haoyang Ye（`@yhyfhgs`）在 Orbit Labs 下创建并主导维护的开源项目，依据 [MIT 许可证](LICENSE) 发布，版权归 Haoyang Ye / Orbit Labs 所有。本文规定仓库变更的决策权限、破坏性变更与协议提案流程、发布签名授权，以及公开仓库卫生规范。

## 角色与职责

| 角色 | 职责 |
| --- | --- |
| 贡献者 | 按 [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) 提交 Issue、RFC 提案、文档改进、测试与合并请求 |
| 项目创建者与首席维护者（`Haoyang Ye`，`@yhyfhgs`） | 负责项目方向决策、分诊 Issue、评审并批准合并请求、维护仓库规范、放行外部 Fork 的 CI 运行，以及处理私密安全报告 |
| 代码所有者（`@yhyfhgs`，`.github/CODEOWNERS`） | 对受保护路径提供必选批准，包括 `core/`、`modules/guard/`、`modules/member/`、`host/`、`.github/`、`install.sh`、`tools/pack.mjs`、`tools/sign.mjs`、`SECURITY*` 与 `GOVERNANCE*` |
| 发布签名授权人 | 在本机钥匙串中持有离线 Ed25519 发布签名私钥、负责发布经核验版本的 Haoyang Ye（`@yhyfhgs`）及获授权组织管理员 |

维护者与代码所有者名单由项目创建者 Haoyang Ye（`@yhyfhgs`）及现有组织管理员通过 `Orbit-Labs-AI` 组织权限管理。

## 决策与 RFC 流程

1. **常规改动与缺陷修复：** 通过聚焦单一主题的合并请求直接提交至 `main`，附带测试并经维护者批准后合入。
2. **破坏性变更、协议或架构提案（RFC）：** 任何修改通信协议（`Swarm-Version`）、破坏 CLI/HTTP 契约、提升 SQLite 架构版本下限（`PRAGMA user_version`）、在 `core/modules.mjs` 中增删注册模块，或改变信任与沙盒边界的改动，均须先使用 `.github/ISSUE_TEMPLATE/feature.yml` 提交 Issue 提案。
3. **评审与共识：** 小型提案在维护者惰性共识及讨论收敛后推进。破坏性变更、安全边界改动、数据迁移以及治理条款修订必须获得代码所有者 `@yhyfhgs`（或 `.github/CODEOWNERS` 中指定的其他维护者）的明确批准。
4. **高风险验证：** 涉及 `core/`、`modules/guard/`、`modules/member/`、`host/`、数据迁移、外部网络通信、凭据或发布打包与签名的改动，合入前必须经过独立评审（在自动化协作流程中须由与作者不同的另一模型家族验证）。

## 仓库权限与分支保护

`Orbit-Labs-AI/Orbit-Swarm` 在人工评审之外同时启用了以下 GitHub 技术门禁：

- **分支只进不退：** 规则集 `Guard: main forward-only, no extra branches` 在上游仓库禁止新建分支、删除分支与非快进推送。
- **保护发布标签：** 规则集 `Guard: no accidental tags` 在无管理员绕过时禁止创建、修改与删除标签。
- **合并请求与 CI 门禁：** 规则集 `Main: PR review, code owners & CI gate` 要求经合并请求合入 `main`、至少 1 人批准、代码所有者评审、有新推送时撤销旧批准、解决全部评审讨论、未归属改动需额外批准，且必选检查须基于最新提交。
- **Actions 与供应链权限：** `sha_pinning_required` 强制所有 GitHub Actions 锁定 40 位完整提交 SHA，`GITHUB_TOKEN` 默认只读且无权批准合并请求，每个 `actions/checkout` 配置 `persist-credentials: false`，外部贡献者工作流须经维护者人工批准（`all_external_contributors`）。
- **自动化安全扫描：** 持续启用密钥扫描、推送保护、Dependabot 安全告警，以及通过 `.github/dependabot.yml` 每周提交 `github-actions` 更新。

## 发布签名授权

- **CI 仅构建未签名产物：** 推送 `v*` 标签或手动触发 `.github/workflows/release.yml` 时，CI 会在四个目标平台（`linux-x64`、`linux-arm64`、`darwin-arm64`、`darwin-x64`）各构建两次并逐字节比对压缩包与 `MANIFEST`。若 CI 输出中出现任何 `.sig` 文件，构建立即失败。CI 绝不持有发布签名私钥，且仅上传未签名草稿。
- **离线钥匙串签名：** 获授权维护者将校验后的未签名产物下载到受控本机，运行 `tools/sign.mjs --keychain` 从 macOS 钥匙串读取 Ed25519 私钥完成离线签名（私钥绝不存入仓库文件、CI 环境变量或云端密钥库）。
- **上传与人工发布：** 维护者将 `.sig` 文件、`SHA256SUMS`、`releases.json`、`releases.json.sig`、`install.sh` 与 `install.sh.sig` 上传至 GitHub 草稿发布，并用固化于 `core/release.mjs` 与 `install.sh` 的公钥核验通过后再手动点击发布。
- **密钥轮换与撤回：** 密钥代际轮换通过已签名的 `releases.json` 中的 `next_key` 字段完成。若某版本存在严重缺陷或密钥受损，通过更新并重新签名 `releases.json` 中的 `yanked` 列表予以撤回。

## 公开仓库卫生规范

- **源码与历史均不含隐私数据：** 贡献者与维护者必须避免在文件内容及 Git 提交元数据中写入个人姓名、本机路径、Agent 缓存路径、私有主机名（`.local` / `.internal`）、个人邮箱、会话记录与任何凭据。`test/docs.test.mjs` 的 L1 扫描与 GitHub 推送保护共同守卫此边界。
- **guard 评测隔离：** `tools/check-guard-commit.mjs` 阻止任何单一提交同时修改 `guard` 规则与封存评测集。
- **零运行时 npm 依赖：** 未经批准的 RFC 修订本治理文档前，不得引入第三方运行时包或构建管线。
- **双语对齐：** 治理、安全、贡献与用户文档均以英文和简体中文成对维护。
- **安全升级通道：** 安全漏洞与行为准则举报均通过 GitHub 私密安全通告处理，详见 [SECURITY.zh-CN.md](SECURITY.zh-CN.md) 与 [CODE_OF_CONDUCT.zh-CN.md](CODE_OF_CONDUCT.zh-CN.md)。
