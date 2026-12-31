# WorldForge 标准错误码

> 状态：Approved  
> 目标：使Renderer能够稳定展示错误、判断是否重试，并避免将内部堆栈和敏感路径直接暴露给用户。  
> 更新日期：2026-08-13

## 1. 格式

```text
<DOMAIN>_<CATEGORY>_<NUMBER>
```

错误对象：

```ts
interface WorldForgeError {
  code: string;
  message: string;
  retryable: boolean;
  userAction?: string;
  details?: Record<string, unknown>;
}
```

`message`面向用户，`details`只允许安全字段。内部堆栈写入受控诊断日志，不通过IPC返回。

## 2. 通用错误

| 错误码 | 含义 | 可重试 | 推荐处理 |
|---|---|---:|---|
| `COMMON_INVALID_INPUT_001` | 输入未通过Schema校验 | 否 | 标记字段或提示操作无效 |
| `COMMON_NOT_FOUND_002` | 目标不存在或已删除 | 否 | 刷新页面并返回安全位置 |
| `COMMON_CONFLICT_003` | 当前状态与操作基线冲突 | 否 | 打开冲突处理或重新加载 |
| `COMMON_CANCELLED_004` | 用户取消任务 | 否 | 结束进度，保留可用结果 |
| `COMMON_TIMEOUT_005` | Core未在等待窗口内返回最终结果，操作可能仍已完成 | 否 | 刷新权威状态，确认结果后再决定是否重试 |
| `COMMON_INTERNAL_999` | 未分类内部错误 | 视情况 | 记录诊断ID，不显示堆栈 |

## 3. 项目与路径

| 错误码 | 含义 |
|---|---|
| `PROJECT_ALREADY_OPEN_001` | 项目已打开 |
| `PROJECT_PATH_MISSING_002` | 工作空间路径不存在 |
| `PROJECT_PATH_OUTSIDE_SCOPE_003` | 路径不在允许范围 |
| `PROJECT_ID_MISMATCH_004` | 命令项目ID与活动项目不一致 |
| `PROJECT_READ_ONLY_005` | 项目处于只读状态 |
| `PROJECT_MOVE_FAILED_006` | 项目迁移失败，原项目未修改 |
| `PROJECT_INCOMPATIBLE_NEWER_007` | 项目Schema高于当前应用支持版本 |

## 4. 数据库与Migration

| 错误码 | 含义 | 推荐处理 |
|---|---|---|
| `DB_OPEN_FAILED_001` | 数据库无法打开 | 提供恢复或只读打开 |
| `DB_BUSY_TIMEOUT_002` | 写入等待超时 | 重试并记录性能指标 |
| `DB_INTEGRITY_FAILED_003` | 完整性检查失败 | 停止写入，进入恢复 |
| `DB_FOREIGN_KEY_FAILED_004` | 外键检查失败 | 阻止提交 |
| `DB_MIGRATION_FAILED_005` | Migration失败 | 恢复迁移前备份 |
| `DB_MIGRATION_CHECKSUM_006` | 已应用Migration校验值不一致 | 只读诊断 |
| `DB_SCHEMA_UNSUPPORTED_007` | Schema版本不受支持 | 提示升级应用或恢复 |
| `DB_WRITE_QUEUE_STOPPED_008` | 写队列已停止 | 重新打开项目 |

## 5. 当前稿、锁定与历史版本

| 错误码 | 含义 |
|---|---|
| `DRAFT_REVISION_CONFLICT_001` | 保存序号与当前保存序号不一致 |
| `DRAFT_BLOCK_HASH_CONFLICT_002` | 目标正文块内容已变化 |
| `DRAFT_BLOCK_LOCKED_003` | 操作涉及锁定正文块；`details.lockConflict`列出安全冲突摘要 |
| `DRAFT_PATCH_INVALID_004` | 正文补丁结构或顺序无效 |
| `DRAFT_NO_ACTIVE_005` | 章节没有活动当前稿 |
| `VERSION_IMMUTABLE_001` | 尝试修改不可变历史版本 |
| `VERSION_CREATE_FAILED_002` | 历史版本创建事务失败 |
| `CANDIDATE_ALREADY_RESOLVED_001` | 建议稿已采用或丢弃 |
| `CANDIDATE_BASE_CONFLICT_002` | 建议稿基线已过期 |
| `CANDIDATE_PARTIAL_RESTRICTED_003` | 未完成建议稿不能执行该操作 |

## 6. AI与Provider

| 错误码 | 含义 | 可重试 |
|---|---|---:|
| `AI_PROVIDER_NOT_CONFIGURED_001` | AI连接未配置 | 否 |
| `AI_CREDENTIAL_MISSING_002` | 系统凭据不可用 | 否 |
| `AI_CONNECTION_FAILED_003` | 无法连接模型服务 | 是 |
| `AI_AUTH_FAILED_004` | 认证失败 | 否 |
| `AI_RATE_LIMITED_005` | Provider限流 | 是 |
| `AI_REQUEST_TIMEOUT_006` | 模型请求超时 | 是 |
| `AI_CONTEXT_OVERFLOW_007` | 发送上下文超过模型预算 | 否，需裁剪 |
| `AI_OUTPUT_INVALID_008` | 返回内容无法通过目标Schema或业务输出校验 | 视任务而定 |
| `AI_STREAM_INTERRUPTED_009` | 流式连接中断 | 是，可保存未完成建议稿 |
| `AI_MODEL_UNSUPPORTED_010` | 当前模型不支持生成方式或生成设置 | 否，恢复自动或使用适合的模型 |
| `AI_RUN_NOT_FOUND_011` | GenerationRun不存在 | 否 |
| `AI_RUN_ALREADY_FINISHED_012` | 已结束任务不能再次取消 | 否 |
| `AI_ENDPOINT_UNSAFE_013` | Provider地址、协议、重定向或DNS解析跨越安全边界 | 否 |
| `AI_RESPONSE_TOO_LARGE_014` | 原始Provider总响应或单个SSE事件超过资源安全上限 | 否，需缩小输出或检查服务 |
| `AI_OUTPUT_BUDGET_REACHED_015` | 作者设定的本机可见输出预算已用尽 | 否，需提高预算、恢复自动或缩小生成范围 |
| `LONGFORM_DIGEST_FAILED_001` | 长篇摘要重建失败；已提交的定稿保持成功 | 是，可稍后重建 |
| `LONGFORM_STYLE_SAMPLE_INSUFFICIENT_002` | 文风样本不足或不属于当前作品 | 否，需重新选择样本 |
| `LONGFORM_ROUTE_UNAVAILABLE_003` | 没有满足凭据、模型支持与回退策略的智能连接 | 否，需检查连接或策略 |
| `LONGFORM_SETTINGS_CONFLICT_004` | 长篇智能设置已被其他保存更新 | 是，重新读取后再保存 |

`AI_OUTPUT_INVALID_008`只表达输出格式或业务内容无效，不得用于网络响应资源超限。`AI_RESPONSE_TOO_LARGE_014`触发后必须取消底层响应读取；Renderer提示作者缩小生成范围、降低输出长度或检查服务异常，不得暗示正文已经写入。

## 7. 导入导出

| 错误码 | 含义 |
|---|---|
| `IMPORT_FORMAT_UNSUPPORTED_001` | 格式不支持 |
| `IMPORT_ENCODING_UNCERTAIN_002` | 文本编码无法可靠判断 |
| `IMPORT_ARCHIVE_LIMIT_003` | 文档解包超过安全限制 |
| `IMPORT_CONTENT_EMPTY_004` | 未提取到可用正文 |
| `IMPORT_PLAN_STALE_005` | 预览计划已过期 |
| `IMPORT_COMMIT_FAILED_006` | 导入提交失败且已回滚 |
| `EXPORT_VERSION_REQUIRED_001` | 未选择可导出的历史版本 |
| `EXPORT_TARGET_EXISTS_002` | 目标文件已存在 |
| `EXPORT_WRITE_FAILED_003` | 临时文件或原子重命名失败 |

## 8. 备份与恢复

| 错误码 | 含义 |
|---|---|
| `BACKUP_CREATE_FAILED_001` | 备份创建失败 |
| `BACKUP_VERIFY_FAILED_002` | 备份完整性或Hash失败 |
| `BACKUP_SPACE_LOW_003` | 磁盘空间不足 |
| `BACKUP_LAST_VERIFIED_PROTECTED_004` | 禁止删除最后一份已验证备份 |
| `RESTORE_SOURCE_INVALID_001` | 恢复源无效 |
| `RESTORE_TARGET_CONFLICT_002` | 目标目录冲突 |
| `RESTORE_VERIFY_FAILED_003` | 恢复副本验证失败 |

## 9. 搜索、校验和任务

| 错误码 | 含义 |
|---|---|
| `SEARCH_INDEX_UNAVAILABLE_001` | 全文搜索索引不可用，可重建 |
| `SEARCH_REPLACE_PLAN_STALE_002` | 替换预览已过期 |
| `VALIDATION_INPUT_STALE_001` | 作品检查对应历史版本已变化 |
| `TASK_NOT_CANCELLABLE_001` | 当前阶段不可取消 |
| `TASK_EVENT_GAP_002` | 事件序号缺失，需要任务快照 |
| `TASK_FAILED_003` | 通用长任务失败 |

## 10. UI处理规则

- 数据安全类错误：持续显示并提供恢复动作。
- 可重试网络错误：提供重试，不自动无限重试。
- 保存序号和内容校验冲突：打开冲突处理，不显示为普通Toast。
- 锁定冲突：显示安全的冲突块与整批跳过摘要；不得暗示未冲突操作已写入。
- AI响应超限：说明系统已停止接收且正文未修改，提供缩小范围或检查服务动作。
- 用户取消：不显示红色错误。
- 内部错误：显示诊断ID和安全说明，不泄露本地路径、SQL和正文。

## 11. 维护规则

新增错误码必须：

1. 在`packages/contracts`登记并通过严格Schema。
2. 增加至少一个失败路径测试。
3. 定义Renderer行为和是否可重试。
4. 同步对应协议、安全、测试和作者提示文档。
5. 不复用已发布错误码表达新语义。
