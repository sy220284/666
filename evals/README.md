# WorldForge 公共 Eval Fixture

本目录只保存公开、合成、可确定性复现的中文测试输入，不包含用户作品、真实项目正文、凭据或真实 Provider 输出。

- `fixtures/common/`：通用中文章节与连续性输入。
- `fixtures/protocol/`：T0/T1 Schema、Cleaner和协议边界输入。
- `fixtures/safety/`：越权知识、私人数据和输出边界用例。
- `fixtures/catalog.json`：Fixture 版本、来源和授权元数据。
- `baselines/`：任务与Prompt版本绑定的最低协议/质量阈值。
- `model-support/`：Provider + Model + Task + PromptVersion支持档案样例。
- `reports/`：可复现结果、Fixture明细、环境和人工复核。

Fixture 内容采用 CC0-1.0；测试工具代码仍遵循仓库主许可证。

M0-07中的`deterministic-stub`档案只证明本地协议行为可复现，不代表任何真实模型的写作质量或兼容性。

## M13-01 独立长篇创作评测

`fixtures/common/m13-longform-creative-001.json` 是单独版本化的 CC0-1.0 合成评测（`m13-01-creative-v1`）。它保留原 M0-07 目录、基线及真实模型支持档案，不覆盖历史结论。评测使用临时作品数据库、正式 Migration、现有约束包、Prompt Registry、Provider Adapter 和文风分析，不读取作者真实作品。

在已恢复的仓库权威工具链上执行：

```bash
pnpm test:prepare
pnpm exec vitest run tests/performance/m13-01-creative-quality-eval.test.ts --no-file-parallelism
```

默认模式不接入真实模型。输出一行带 fixture SHA-256 的 JSON，并自动运行以下检查：

- 561 个章节位置、6 份合成定稿（其余章节未写，**不是** 500 万字规模测试）；对照 `cebd131` 原始摘要检索 SQL，实测当前原文、别名、伏笔依赖召回。保留无词汇重叠且没有作者关联的开放语义未命中样例，不把它从结果中删除。对照只覆盖历史检索算法及历史 Prompt 定义，不冒充完整历史版本端到端测试。
- 检查当前定稿版本、人物健康和知情边界、伏笔、时间线前置条件、未来定稿和废稿的确切泄露信号；检查实际上下文预算，确保裁剪可选内容时保留必需章节目标与场景。
- 比较 `worldforge.chapter` v1 的事件投影与 v2 的完整作者骨架，记录实际保留字段。
- 将人工编写的好、坏控制文本通过正式 Provider Adapter 的注入式 SSE 模拟传输，检查评价信号能否区分已知问题；固定控制文本不代表模型生成质量。通过同句长、段长、对话比例的文风样本测试新增叙述视点统计。时间为当前运行实际耗时，自动检查仅是证据/协议/明确文本信号。

### 明确启用可选真实模型盲评

只有运行者主动设置 `WORLDFORGE_EVAL_LIVE=1` 时才执行真实模型分支；它使用已提交的合成故事，**恰好一对候选请求**，相同模型、相同当前上下文、相同 1024 输出 Token 上限、温度 0，隔离比较旧 Prompt 与新 Prompt。没有自动重试或其他付费模型调用。模型本身仍有随机性；单对结果不是统计意义上的质量提升证明。

先在自己的本地会话中设置下列环境变量，勿将凭据写入仓库或报告：

- `WORLDFORGE_EVAL_MODEL`：作者明确选择的模型名称。
- `WORLDFORGE_EVAL_BASE_URL`：明确配置的接口地址。
- `WORLDFORGE_EVAL_PROTOCOL`：`openai_compatible` 或 `anthropic`。
- `WORLDFORGE_EVAL_CONTEXT_TOKENS`：实际模型上下文容量，整数。
- `WORLDFORGE_EVAL_API_KEY`：按所选接口需要填入，未设置则无凭据。
- `WORLDFORGE_EVAL_OUTPUT_DIR`（可选）：仓库以外的本地目录，用于作者盲评。未指定时不保存模型正文，只输出候选 Hash、Token（接口未提供则为 null）、耗时、完成原因及明确文本信号。

明确同意该次模型请求及可能费用后，**仅对这一条命令**启用：

```bash
WORLDFORGE_EVAL_LIVE=1 pnpm exec vitest run tests/performance/m13-01-creative-quality-eval.test.ts --no-file-parallelism
```

端点仍由生产 Provider Adapter 校验绑定，发送前先检查两份请求的预算。若指定输出目录，两个候选使用随机分配的 A/B 文件名，版本映射和指标保存在 `reveal-after-human-review.json`；该目录不属于 Git，不自动上传。打开映射前按 fixture 的 `humanRubric` 对每项独立打分：0 = 违背或缺失，1 = 部分实现，2 = 充分兑现且给出正文证据；另记录无法判断的项，不以固定关键词补分。盲评完成再揭示版本并比较。未完成盲评、Token 截断或单次模型样本的结果不能宣传为真实长篇创作质量提升。


## 设置中的六段模型试写

作者可在“设置 → 智能连接 → 模型试写”主动确认并开始六段内置练习。它沿用本目录公开合成故事、正式章节Prompt和生产接口适配器，展示每段回复与可重复检查结果。不会自动执行，不读取作品正文；每次最多六次请求、总时限三分钟，可停止。

此入口检测输出是否完整、是否符合正文分段格式、是否达到最低长度以及是否出现明确禁止词，完成后在当前作品保存 `chapter-adaptation-v1` 档案。六段全部通过时可启用结构化正文；状态仍是 `limited`，`independentQualityEvaluated = 0`。场景标签用于覆盖不同请求，不意味着机器已经证明模型处理因果、人物、悬念或文风的水平。独立创作质量评估继续使用上面的隔离评测及作者盲评，不与连通性和短格式测试混算。

修改连接、模型或章节Prompt版本需重新试写。失败或取消保留上次完整记录，设置页标明“写作水平尚未独立评估”；重启后读取聚合档案而不会重新调用模型或伪造上次样本。
