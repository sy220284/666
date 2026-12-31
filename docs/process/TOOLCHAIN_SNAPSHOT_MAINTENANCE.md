# 工具链快照自动维护

> 状态：Active  
> 适用仓库：`sy220284/666`  
> 机器真源：[`CURRENT_WORKSPACE_TOOLCHAIN.json`](CURRENT_WORKSPACE_TOOLCHAIN.json)  
> 完整性定义：[`DEVELOPMENT_TOOLCHAIN_COMPLETENESS.md`](DEVELOPMENT_TOOLCHAIN_COMPLETENESS.md)

## 1. 目标

工具链与完整工作区恢复快照不得依赖人工续期。机器人持续维护与当前 `main` 对齐的 Linux x64 快照，并持续探测 Linux、Windows、macOS 宿主开发能力，避免 GitHub Actions 制品过期或 Runner 能力漂移后失去可恢复基线。

## 2. 双快照 + 三平台宿主探针

机器人刷新两类制品，并执行一类平台探针：

1. 可移植质量工具链：`.github/workflows/toolchain-export.yml`，包含锁定的格式化、静态检查、类型检查、测试、覆盖率、浏览器测试命令、构建辅助工具、pnpm store、元数据缓存、`node_modules`、清单与 Hash；
2. 完整工作区恢复包：`.github/workflows/workspace-bootstrap-export.yml`，包含当前源码、完整 workspace `node_modules`、pnpm store、Node 运行时、可恢复 pnpm、Playwright Chromium、Knip/jscpd 独立审计工具、清单与 Hash；
3. 宿主能力探针：`.github/workflows/toolchain-host-probe.yml`，在 Linux、Windows、macOS Runner 上验证系统编译、签名/公证和开发命令边界。

统一调度入口：

```text
.github/workflows/toolchain-maintenance.yml
```

机器人不复制打包实现，只调用永久导出与探针工作流。

## 3. 自动维护规则

触发规则固定为：

- 工具链、锁文件、权威清单、完整性规则或导出/探针工作流进入 `main` 时立即刷新；
- 受控合并使用 GitHub Actions 自带令牌，不能依赖其生成的 push 事件启动新工作流。2026-12-31 的受控合并 #452 主线验证与同步成功，但 workflow_run 没有创建维护运行；GitHub 文档明确保证 GITHUB_TOKEN 的 workflow_dispatch 例外。因此成功的 Main Verification 在既有同步派发作业中显式派发 verified-main 模式，不依赖 workflow_run。仅接受同仓、main、精确当前 SHA、机器人派发的维护请求。检查最近成功维护中的两类未过期、带摘要且来源准确的制品；只在全部权威输入相同且制品齐全时复用，否则刷新。缺少历史、元数据查询失败或祖先无法证明均刷新。未通过验证、旧 SHA、其他仓库或分支的事件不触发导出；不增加写权限。
- 每周一、周四 `03:17 UTC` 自动续期；
- 必要时允许在 `main` 手工触发维护工作流。

Artifact 保留期统一为 **14 天**。定时任务最大自然间隔为 4 天，因此正常状态下会保留多轮可恢复快照；单次计划任务延迟或失败不会立即形成空窗。

## 4. 来源与权限

自动维护只允许从当前 `main` 的完整提交 SHA 生成：

```text
source_sha = 当前 main SHA
quality runner = ubuntu-24.04
workspace runner = ubuntu-24.04
host probe = ubuntu-24.04 + windows-latest + macos-latest
```

所有流程保持最小权限；导出流程只上传 GitHub Actions Artifact，禁止 `git push`，禁止向 `main`、`work` 或 `governance` 提交二进制、缓存、`node_modules` 或本地工作区资产。

## 5. 完整恢复包自检

`.github/workflows/workspace-bootstrap-export.yml` 在上传前必须完成：

- 精确提交 SHA 校验；
- `pnpm install --frozen-lockfile` 完整依赖安装；
- Node、pnpm、Electron、Vitest、Playwright、esbuild 可执行检查；
- Knip 6.59.0 与 jscpd 5.5.0 独立工具载荷生成、离线冻结重建与版本检查；
- 与项目锁文件匹配的 Playwright Chromium 下载；
- 源码、依赖、浏览器、独立审计工具与 Node 运行时归档 Hash 校验；
- 在独立临时目录重新解包；
- 检查根依赖、`.pnpm`、pnpm store、Electron、浏览器、审计工具与 Node 运行时存在；
- 断裂符号链接必须为 0；
- 使用解包后的 Node 与 pnpm 再次执行版本检查；
- 使用解包后的 Playwright Chromium 真启动并退出。

只有上述恢复自检通过后才允许上传 Artifact，避免“文件存在但无法恢复”的假快照。

## 6. 漂移防护

`scripts/toolchain-policy.mjs` 与 `scripts/toolchain-completeness-policy.mjs` 持续检查：

- 自动维护计划、Runner、Profile、保留期与机器真源一致；
- 调度器同时调用质量工具链、完整工作区恢复和三平台 Host Probe；
- 两类导出保持只读、制品化；
- 完整恢复包包含浏览器、可恢复 pnpm 与独立审计工具；
- 所有根项目工具仍以 `package.json` / `pnpm-lock.yaml` 为版本真源；
- Knip/jscpd 使用机器权威中的精确稳定版，并拥有独立生成锁；
- 完整恢复工作流不得再出现固定 `BASELINE_SHA`。

任一项漂移都会让治理校验失败。

## 7. 与 `/mnt/data` 的关系

机器人维护的是 GitHub Actions 可下载快照，不直接覆盖当前 ChatGPT 工作空间中的 `/mnt/data/666-toolchain` 或 `/mnt/data/666-workspace-dependencies`。

本地恢复时必须选择与目标仓库提交/锁文件匹配的最新 Artifact，校验 Hash 后再解包，并继续执行仓库既有完整验证流程。旧快照不允许强制覆盖新锁文件。

## 8. 受控候选依赖锁刷新（手工、只读）

普通 Agent 不直接联网解析新锁。依赖修复需在已授权的同仓 `work → main` PR 提交精确依赖版本或 overrides/catalog 声明，暂保留当前 main 的 lock。由永久维护工作流手工模式 `lock-refresh` 解析候选锁；自动快照期限、触发和权限不变。

输入：当前真实 main SHA、work PR Head SHA、开放 PR 编号、按已提交工作区所有 package.json 与 pnpm-workspace.yaml 计算的 fingerprint：

```bash
node scripts/controlled-lock-refresh.mjs manifest-hash <full-source-sha>
```

手工派发只能选择已合规的可信 main；不得通过 work ref 手工执行候选维护代码。首次治理合并死锁仅允许下述 owner 明确指纹授权的受限 Draft PR 自举入口。仅允许创建 artifact，不授予分支、提交、状态或审批写权限；候选生产代码、项目脚本、依赖生命周期脚本均不执行。运行开始、结束均复查同仓开放 PR 的 head/base 与实际远端 ref、SHA/工作流提交、main 祖先关系及 source manifest fingerprint；任一失配拒绝输出。

在首次修复合并死锁或维护者无法使用手动派发时，永久工作流也提供受限的 owner 授权 Draft PR 自举入口。仅接受同仓 work→main、owner本人创建且同一owner触发 opened/synchronize/edited、仍处于Draft 的真实PR；正文必须包含唯一完整标记（精确绑定已提交的 source Git SHA 与上述 manifest SHA256）：

```text
<!-- worldforge-lock-refresh: <40-character-head-sha> <64-character-manifest-sha256> -->
```

普通 pull_request 的 workflow SHA 是 GitHub 合成 merge 提交；不得把它当 work Head。初次 checkout 必须是该合成提交且 Git 两父分别对应精确base/head、base是head祖先、合成树与候选head树一致，验证后才本地 detach 到候选head。开始及结束都再次由 GitHub API 核对当前 owner/PR Draft/marker/head/base 与真实远端 ref；换Head后旧marker失效。只读权限、无用户secret、禁止候选生产脚本或依赖生命周期执行，与手工入口相同。此路径执行的是owner明确授权、精确指纹受审的候选维护代码，不声称是已合并main的发布权威；主线已可正常派发时优先可信main路径。候选锁仍需正常提交并重新过四项门禁，不改变任何发布或同步规则。普通快照续期不会在PR自举事件执行。

在 runner.temp 中仅复制提交的根/各 workspace package.json、pnpm-workspace.yaml 以及可信 main 原 lock；拒绝非正规文件、非精确依赖、工作区布局或工具链版本变化；源 checkout 必须保持干净。严格版本、minimumReleaseAge、engineStrict、strictPeerDependencies 与 preferFrozenLockfile 保持原策略。解析阶段只允许 lockfile-only，随后执行冻结安装预热；使用隔离目录内已实际安装、且与可信基线精确版本一致的 Prettier/YAML 按已核对的静态格式配置规范化 lock，严格比较变更前后 YAML 解析语义完全一致及格式幂等；再用规范化后的 lock 全新临时目录离线冻结重建，核对输入和 lock 字节不变；最终真实 high audit 的退出码必须为0且 high/critical 计数均为0。另以 low 阈值获取完整审计 JSON 作为诊断（保留实际退出码、stdout/stderr、Hash；中低危导致非零不替代正式 high 审计）。此阶段不运行生命周期脚本、不声称产品测试已经通过。

生成产物仅在全部通过时上传：`pnpm-lock.yaml`、`manifest.json`、`audit.json`、`audit-full.json`、`audit-full.stderr.txt`、`SHA256SUMS.txt`；失败仅输出可用诊断。清单记录来源 work/main、PR、工具链权威清单、源依赖 manifest 与旧/新 lock SHA256、版本、audit 及离线复验。读取产物须复核 SHA256、当前PR Head及声明完全一致；将唯一 lock 文件通过原 work PR 提交，继续正常 CI 四项门禁和受控合并。此候选制品不是可直接恢复的正式工具链，合并验证完成后仍由现有正式快照流程生成可恢复资产。
