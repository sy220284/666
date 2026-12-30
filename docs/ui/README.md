# WorldForge UI 文档索引

> 状态：Approved
> 基线：WorldForge V6.5业务合同；2026-12-30秋山书房UI重构
> 适用：V1.0 桌面端界面、交互、高分屏与无障碍实现

## 文档清单

| 文档                                                                         | 用途                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`UI_SYSTEM.md`](UI_SYSTEM.md)                                               | 现行秋山书房单一设计系统、Token、组件/状态/动效、四种显示模式和验收路径   |
| [`UI_SYSTEM_THEME_B.md`](UI_SYSTEM_THEME_B.md)                               | 历史Theme B冻结记录；已被现行UI_SYSTEM覆盖，不再作为实现方向              |
| [`INFORMATION_ARCHITECTURE.md`](INFORMATION_ARCHITECTURE.md)                 | 页面地图、一级入口、工作台层级和导航规则                                  |
| [`SCREEN_SPECIFICATIONS.md`](SCREEN_SPECIFICATIONS.md)                       | 首页、规划、写作、候选、检查、导入导出、设置等页面规格                    |
| [`M11-06_DAILY_WRITING_MAINTENANCE.md`](M11-06_DAILY_WRITING_MAINTENANCE.md) | M11-06 日常写作工作台减法、入口层级、作者术语、读屏状态与视觉基线维护附录 |
| [`DISPLAY_SUPPORT_MAINTENANCE.md`](DISPLAY_SUPPORT_MAINTENANCE.md)           | 现行 QHD/QHD+/UWQHD/4K 正式显示支持、DPI、窗口与视觉基线维护权威          |
| [`INTERACTION_STATES.md`](INTERACTION_STATES.md)                             | 空、加载、运行、成功、失败、取消、冲突、只读、恢复等状态规范              |
| [`EDITOR_INTERACTION_SPEC.md`](EDITOR_INTERACTION_SPEC.md)                   | 编辑、选区、锁定、保存、撤销、划选改写、场景联动和快捷键                  |
| [`CANDIDATE_REVIEW_SPEC.md`](CANDIDATE_REVIEW_SPEC.md)                       | 候选比较、Diff、局部采用、融合、冲突处理和采用回退                        |
| [`ONBOARDING_SPEC.md`](ONBOARDING_SPEC.md)                                   | 新建向导、新手轻量脚手架、模式切换和上下文帮助                            |
| [`RESPONSIVE_AND_DPI.md`](RESPONSIVE_AND_DPI.md)                             | CSS/DIP响应断点、QHD/高分屏、21:9曲面/超宽屏、混合DPI和窗口恢复           |
| [`ACCESSIBILITY.md`](ACCESSIBILITY.md)                                       | 键盘、焦点、对比度、语义、中文输入法、减少动效和读屏规则                  |
| [`UI_ACCEPTANCE_CHECKLIST.md`](UI_ACCEPTANCE_CHECKLIST.md)                   | UI实现、视觉、交互、高分屏、无障碍和业务闭环验收清单                      |

## 本轮视觉替换范围

2026-12-30用户指定参考图后的全量UI重构，以`UI_SYSTEM.md`和本轮实际页面为现行视觉规范。原A/B皮肤、旧mockups及旧视觉参考不再指导重建，也不用于证明新版验收通过。历史任务和Evidence保持原记录。业务能力、SQLite权威、作者确认、事务/恢复、正式显示支持矩阵不在视觉替换范围内。

## 实现优先级

```text
UI_SYSTEM + INFORMATION_ARCHITECTURE
→ SCREEN_SPECIFICATIONS
→ 当前有效 Maintenance Addendum
→ INTERACTION_STATES
→ EDITOR_INTERACTION_SPEC
→ CANDIDATE_REVIEW_SPEC
→ ONBOARDING_SPEC
→ RESPONSIVE_AND_DPI + ACCESSIBILITY
→ UI_ACCEPTANCE_CHECKLIST
```

## UI权威顺序

```text
V6.5完整设计方案
> 本目录UI实施规格
> 当前有效 Maintenance Addendum（仅覆盖其明确声明的局部范围）
> 功能清单与P0验收矩阵
> 当前任务卡
> 现有组件实现
```

`M11-06_DAILY_WRITING_MAINTENANCE.md` 在 M11-06 明确声明的日常写作工作台范围内覆盖冻结 V1.0 文档中的旧描述；`DISPLAY_SUPPORT_MAINTENANCE.md` 覆盖所有现行文档中的低分辨率硬件支持条款，历史 Evidence 仅保留为历史事实；其他页面与底层业务语义继续以原规格为准。

## 统一原则

1. 正文始终是写作工作台的视觉中心。
2. 新手模式和专业模式共用同一数据与功能，只改变信息披露程度。
3. 沉浸写作是任意模式可进入的视图状态，不创建第三套产品模式。
4. AI文本、AI建议和AI进度使用低饱和蓝紫或中性色表达来源，不使用大面积蓝底。
5. 绿色只表示操作成功或状态正常，不表示AI文本质量更高。
6. 卡片用于首页作品/任务入口及候选、冲突、风险、恢复等独立单元，正文和普通表单不堆叠卡片。
7. 普通设置、表单和信息列表优先使用分组、分隔线和轻量容器。
8. 所有异步状态展示真实程序阶段，不显示伪造倒计时。
9. QHD（2560×1440）为正式最低显示与严格视觉基线，QHD+、UWQHD、4K进入正式体验矩阵；窄 CSS/DIP 视口仅作为高 DPI 与窗口缩放降级路径。
10. 所有界面必须覆盖空、加载、失败、取消、冲突、只读和恢复路径。

## 维护规则

- 新增页面时同步更新`INFORMATION_ARCHITECTURE.md`、`SCREEN_SPECIFICATIONS.md`和验收清单。
- 对冻结规格进行维护时，可新增具名 Maintenance Addendum，但必须在本索引登记覆盖范围和权威关系，禁止仅改实现不留规格依据。
- 新增组件Token时同步更新`UI_SYSTEM.md`，禁止在页面内散落未登记的颜色和尺寸。
- 修改编辑器、候选或高分屏交互时，同步更新对应专项文档或具名维护附录，并同步Playwright截图基线。
- 页面实际实现与文档冲突时，先明确变更依据，再同步文档和验收，不允许长期漂移。
