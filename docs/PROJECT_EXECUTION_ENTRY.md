# WorldForge 项目执行统一入口

> 状态：Active  
> 面向：Codex、开发者、审查者、测试人员

## 1. 固定启动顺序

AGENTS.md → 本文 → docs/tasks/TASK_AUTHORIZATION.json（仅永久分支及合并授权）→ 当前PR需求、验收标准、验证证据 → 专项真源、代码、测试及最近变更。

代码结构与维护性执行 [CODE_QUALITY_GOVERNANCE.md](architecture/CODE_QUALITY_GOVERNANCE.md)。工具资产使用 [CURRENT_WORKSPACE_TOOLCHAIN.md](process/CURRENT_WORKSPACE_TOOLCHAIN.md) 和 [机器清单](process/CURRENT_WORKSPACE_TOOLCHAIN.json)。

## 2. 动态状态解析

读取main、work、governance Ref及各lane真实开放PR；核对最新main-verification、来源lane同步状态、兄弟lane开放工作及永久分支库存。任务卡、TASK_INDEX、Runtime、历史Evidence及task marker仅作只读档案，不作为产品PR启动、合并、发布或分支同步前提。旧历史状态如实保留，不补造Context。已有旧格式PR可以保留其标记和既有附件，按新规则验收当前变更。

## 3. 合并资格与最新验证轮次

Ready PR不得只按Commit SHA上残留的Context判断合并资格。同一Head可以先经历Draft诊断、`full-validation-draft`完整诊断，再转Ready；因此Controlled Merge必须读取当前Head最新的Quality、Security、Performance Workflow Run。

服务器永久Context保持最小四项：

```text
pr-policy=success
+ quality / quality=success
+ security=success
+ performance=success
```

`quality / quality`必须是Quality Workflow的服务器可见最终聚合门，依赖Core Quality、`quality / release-audit`与 Core 内的三平台打包检查。Ready状态下任一内部权威失败，最终`quality / quality`必须失败；禁止让服务器Ruleset看到的Quality与Controlled Merge额外读取的Release Audit形成两套互不一致的合并判断。

Controlled Merge在四个永久Context成功后仍必须读取当前Head最新的Quality、Security、Performance Workflow Run，并交叉核验最新Quality中的最终`quality / quality`、`quality / release-audit`和三个平台的 `quality-core / package-smoke-*`。这层复核负责验证轮次新鲜度，防止旧Draft成功结果被Ready同SHA复用；它不再补偿服务器Context缺失的业务门禁。

每个Ready PR都要求正文包含明确的“需求”“验收标准”“验证证据”，且由当前Quality运行绑定真实PR base/head和变更文件，同时执行风险路由与四项永久门禁。历史缺失或过期状态不进入阻断链。当前PR修改的历史格式Evidence仍需核查文件Hash与提交来源；不得依赖过期验证闭包。

## 4. 仓库闭环

当前Ready PR需求与验收标准确认 → 当前Head四项永久门禁与最新Quality/Security/Performance轮次成功 → Controlled Merge（Squash）→ main-verification=success → Integration Branch Synchronization → 来源lane与main一致，另一lane开放工作保留，分支库存严格为main/work/governance。

## 5. Main Verification

Main Verification仅核实本次合并的来源PR、受检Head、最终main文件树一致性、最新Ready验证轮次和四项永久门禁，通过后发布main-verification。历史任务Context不生成、不补写、不参与判断。失败仍阻断同步。同步保留原CAS与快进限制；来源lane只按真实合并事实重置，开放兄弟lane不可覆盖。

## 6. 稳定历史基线

以下SHA只表示历史审计或任务启动点，不表示当前仓库Head：

- M10-02全量审计矩阵：`ca83d48c7493bba21252a37f9aec024d6aa0ca79`。
- M10-03启动基线：`bb415f3da773160928efda20b877083b321601a0`。
- M10-04启动基线：`8f54dc4e5ed46d6ffca999fda29887f2302b1030`。
- M10-05启动基线：`f6197ed9b3c6c01ddabd5d42f6703c289b41cbc7`。
- M10-07合并主线：`21625e1e11e7c50071f0860d791e902637f0531f`。

当前Head必须从Git Ref读取，禁止从上述历史记录推断。

## 7. 当前治理边界

- 产品工作走work，治理维护走governance；不新增第四分支。
- 任务历史归档按需读取；不再新建强制任务卡、Runtime、marker或历史Context，保留已有真实记录。
- 当前PR必须给出具体需求、验收标准、验证证据；真实验证绑定checkout SHA、PR base和当前风险路由。任何实际验证失败会阻断四门禁。Archive Audit只读，不影响当前合并。
- Release不读取任务Runtime作为产品发布权威；Release资格仍需main-verification及原产品、三平台打包和发行信任门禁。
- 分支同步仍执行真实Squash来源确认、原Head租约、结果复读，保护并行开放工作。
- SQLite逐级Migration、未来Schema只读打开、Provider适配和协议版本门禁继续保留。
- Toolchain Export保持只读检出和Artifact-only；禁止向正式分支提交工具链或二进制分片。
- Foundation打包入口读取workspace真实package.json exports；打包前清理Renderer与Preload的TSC影子运行JS。

## 8. 产品与架构不变量

- AI输出先进入建议稿，作者明确采用后才能进入当前稿。
- `project.sqlite`是作品唯一权威真源。
- Renderer不得获得Node、文件系统、SQLite、环境变量或凭据能力。
- 数据、索引、日志、备份和配置只保存在本地。
- 未通过真实命令和永久门禁，不得声明验证成功。

## 9. 代码质量与结构规则

- Prettier必须覆盖TS、TSX、测试、CSS和配置文件，禁止因Glob遗漏形成假绿。
- Renderer的TS与TSX必须进入真实Coverage分母。
- ESLint关键规则写入配置，不得只通过命令行临时注入。
- CSS与SQL使用高置信静态检查，不能替代运行测试和Migration测试。
- 循环依赖、反向依赖、Feature私有穿透、深层导入绕过公共入口和多写入真源继续阻断。
- 文件行数、导出数量和依赖数量只报告、不阻断；不得为了缩短文件机械拆散完整功能。

## 10. 当前ChatGPT工作空间工具链

`docs/process/CURRENT_WORKSPACE_TOOLCHAIN.md`是当前ChatGPT持久化工作空间内666工具资产、绝对存储位置、激活命令、依赖恢复、浏览器替代路径、验证命令和更新规则的专项权威文档；`docs/process/CURRENT_WORKSPACE_TOOLCHAIN.json`是工具Profile与永久工作流关联的机器真源。

固定入口：

```bash
source /mnt/data/activate-666-tools.sh
/mnt/data/restore-666-workspace-dependencies.sh /path/to/666
/mnt/data/verify-project-tools.sh full
```

使用前必须确认目标仓库`pnpm-lock.yaml`与离线依赖快照一致。锁文件不匹配时重新通过GitHub Actions导出，禁止强制挂载旧依赖或修改锁文件迎合缓存。
