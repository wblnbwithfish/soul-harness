# 记忆编码与巩固流程设计（原"记忆固化流程"）
# 记忆编码与巩固流程设计（原"记忆固化流程"）

| 字段 | 内容 |
| :--- | :--- |
| **文档编号** | ADR-MEM-CONSOLIDATION-001（沿用已提交文件名；标题已更正，见 §0） |
| **状态** | DRAFT v2（重写稿，整体替换 2026-12-11 版；未接受，不得据此实现） |
| **阶段归属** | 编码/提交：P3；睡眠巩固：MODULES §7 允许先于梦境门槛实施（梦境本体 P7） |
| **关联模块** | perception、models、runtime（提交器/编排）、memory-graph、memory-dynamics、sleep-dream、persistence |
| **文档编号** | ADR-MEM-CONSOLIDATION-001（沿用已提交文件名；标题已更正，见 §0） |
| **状态** | DRAFT v2（重写稿，整体替换 2026-12-11 版；未接受，不得据此实现） |
| **阶段归属** | 编码/提交：P3；睡眠巩固：MODULES §7 允许先于梦境门槛实施（梦境本体 P7） |
| **关联模块** | perception、models、runtime（提交器/编排）、memory-graph、memory-dynamics、sleep-dream、persistence |
| **起草** | 独立架构审查员 |
| **日期** | 2026-12-20 |

> **待按 P3-MEMORY-PLAN 冻结决议修订/被取代（2026-12-20）；当前仍 DRAFT v2，未接受，不得据此实现。**

## 0.1 与已签 ADR-MEM-ARCH-001 / MODE-001 对齐（仍 DRAFT）

本文仍为 **DRAFT v2，未接受**，不得据此实现；以下仅是安全模式对齐说明，不改变本文 DRAFT 状态。

- **模式①（默认，主观遗忘）**：编码与巩固只处理主观 `memory-graph`；**不得创建/读取完整事实记录**；真实遗忘链（D9）完整适用，仍须销毁内容密钥。
- **模式②（完整记录）**：主观记忆的编码/巩固路径不变；**可额外写入/读取独立完整事实存储 `factual-record`**（按 MODE-001 M-6；具体写入接口与提交者归属 P3 E0 细化）。完整事实是独立新存储，不是 Archive，也不是主观记忆；须 AEAD 按人格密钥、模式闸门、访问审计（日志无明文）。
- **模式②不保证真实遗忘**；完整事实的删除/保留按用户模式切换数据处置（MODE-001 D6）。R1（Archive 封死）、R2（模型只提案/提交器唯一写入）、R3/R4 两模式不变；模式②只放宽经闸门的完整事实读取与记录，不放宽动作授权。
- 两模式都不得把 Sealed Archive 内容导入主观记忆或完整事实；`cognition → factual-record` 的新依赖仅用于模式②路径，具体接口随 P3 E0 冻结。

## 0. 重写声明（v1 勘误）

v1 存在两类错误：
1. **失实引用**：不存在的 cognitive-architecture-r1.md；虚构模块 Memory Network / Immediate Cognition；硬编码类型枚举；明文 narrative_summary/emotion_tag。
2. **架构违规**：
   - 私有"固化队列"持有原始对话 → 违反原文旁路禁令（DATA-MODEL §3.1；RUNTIME-LIFECYCLE §7.2）；
   - 引擎直接事务写入 → 违反 R2（模型只提案，提交器唯一写入）；
   - 私有定时 Worker → 与 Scheduler/tasks 及 sleep-dream 职责重叠；
   - 概念混淆：本架构中"从对话生成痕迹"是**编码**（P3 交付物"选择性编码、记忆提交器"），"巩固"是 memory-dynamics 对既有节点的事务。本版拆分为两条流。

**证据基线**：MODULES.md §2/§3/§7；DATA-MODEL.md §3/§3.1/§4/§4.2/§6/§7/§8；TRUST-BOUNDARIES.md R1/R2/§4/§5.2；
PLAN.md §3（R03/R08）、§7（P3）、§8（H03/H05/H06/H12/H13/H16）、§9；RUNTIME-LIFECYCLE.md §7/§7.2/§8.1；AI-DEVELOPMENT-RULES.md §3/§8/§10。

## 1. Context

- PLAN P3 交付物：MemoryNode/MemoryEdge、选择性编码、记忆提交器、FTS、向量索引抽象、来源分组。当前 DRAFT/未启动。
- Owner 讨论决议（口头，非仓库既有决议）：
  - 本地仅可运行 0.5B 模型，判定其不适合结构化抽取；默认采用高性价比 API（Owner 表述为 dsv4.1flash 级）；
  - 倾向"间隔短的批量异步"；倾向单次调用完成抽取+摘要+连边；
  - 采纳 universal-body-clock 的惰性求值思想（读取/写入时按时间差补算衰减，不开定时器）。
- 硬约束：R03 主观记忆完全可遗忘；H03 未编码或已遗忘细节从任何接口找不回；H16 反复想象不增加独立外部证据。

## 2. Decision

### D1 两条流分离
- **编码（Encoding）**：事件 → 主观痕迹。路径：attention 门禁 → perception（规范化、编码判定、TTL 缓冲）→ 编码任务 → models 提案 → runtime 提交器 → memory-graph 节点/边。
- **巩固（Consolidation）**：既有节点 → 巩固/重构/衰退/遗忘。由 sleep-dream 的功能周期调度，memory-dynamics 执行事务。
两者不得共用一个"引擎"概念。

### D2 编码管线（对齐 DATA-MODEL §7 一致性协议）
1. 模型解释前提：`attentionOutcome ∈ {partially_aware, fully_aware, forced_control}`（RUNTIME-LIFECYCLE §7；不得先读全文再表演没注意到）。
2. 原文**只存在于 perception 的 TTL 缓冲**；TTL 到期必须删除，不得以索引/日志/检查点变相保留（§7.2）。
3. 编码任务落 `tasks`：`kind='stimulus.encode'`，`payload_json` **只放引用**（eventId 等），禁止任何原文（§3.1）。
4. Scheduler 派发（当前 Handler Map 为空，属 P3 实现内容）。runtime 编排：
   Read Snapshot（事务外，含 version/epoch）→ `models.propose('memory.encode', …)`（事务外）→
   Schema 校验 → 权限/Persona/版本/epoch 校验 → 冲突合并或重算 → 短事务 Commit（单写入者；事务内禁模型/网络/文件 IO）→
   派生索引刷新（向量抽象；FTS 受 §4.1 定案约束）→ 提交后内部通知（ADR-002 Outbox）。

### D3 微批次 = 调度策略，不是私有队列
- 通过 `tasks.scheduled_at`/priority 对编码任务做短窗合并；建议默认：攒 3–5 轮或 30–60s 或会话关闭即清（**均为建议值，未定案**）。
- **硬约束：合并窗口必须小于感知缓冲 TTL**（TTL 精确值以 RUNTIME-LIFECYCLE §7.2 为准，本稿未核实具体数值）。
  TTL 到期未编码 → 事件按既有语义转 `expired(ttl_expired)`，内容丢失是**符合 H03 的设计结果**，不得为保住内容而旁路留存原文。
- 队列溢出沿用既有 `expired(queue_overflow)` 语义。重试走 Scheduler attempt，不另建重试器。

### D4 提案契约（One-Shot 为默认策略）
- 单次 `models.propose` 返回 `{ nodes[], edges[] }` 草稿，节点用 tempId 供内部连边；提交器负责换发正式 ID（IDENTITY-PROTOCOL）。
- `kind`/`relation` 取自**开放注册表**；初始注册清单属 P3 contracts 决议（DDL 注释示例：Experience/Person/Concept/Emotion；Episodic/Semantic/Emotional）。
- 主观叙事正文在**提交时加密**写入 `payload_enc`/`memory_fragments.content_enc`；`emotion_json` 仅数值向量+枚举标签；`source_impression`/`subjective_time` 按 §4.2 定案形态；`source_group` 只放不透明 ID；同源复述/梦境沿用 `causal_root_id`（H16）。
- 边携带 weight/gain/decay/directional/confidence/last_coactivated_at；不设每节点边数硬上限（靠 Hub 抑制与衰减回收，DATA-MODEL §4 注释）。
- "严禁多步调用"降级为**默认策略**：拆分/分档由 models 质量分层与后续任务决定，不是红线。

### D5 供应商策略
- 路由、质量分层、用量与失败记录全部归 models；默认档位为高性价比 API（Owner 决议）。本地 0.5B 不作默认抽取器（Owner 判断，未实测）。
- 日志/遥测禁明文私人内容（AI-DEVELOPMENT-RULES §7）；供应商侧数据留存属部署声明事项，参照 README"已知限制"模式披露。

### D6 并发、纪元与幂等
- 提案携带 baseVersion/baseEpoch；迟到结果 `base_epoch < 当前` 直接丢弃（§6.1；H13）。
- 所有节点/边 `persona_id NOT NULL`；双人格并发不串扰（H12）。
- 编码幂等以 **eventId 溯源**为键（同一事件重复编码不得产生重复节点）；**禁止**以正文哈希/内容指纹作幂等键（与 §5.3 确立的"内容派生值不得长期留存"原则一致）。具体机制见 C-OPEN-04。

### D7 新旧节点连边
- 注入 Prompt 的旧节点信息只能是**渲染结果**（TRUST-BOUNDARIES §4：模型读主观记忆仅经渲染结果），不得由引擎直读库拼摘要。
- 永不从 Archive 取内容（R1；H05）。实体对齐（Entity Resolution）延后，见 C-OPEN-08。

### D8 巩固与惰性衰减
- sleep-dream 负责睡眠功能周期调度（R08；H06 动态 4–6 周期；RUNTIME-LIFECYCLE §8.1：早期处理近期痕迹，后期远距联想；夜间不得从 Archive 重读已遗忘经历）。
- **编排归 runtime**：MODULES §3 中 sleep-dream 与 memory-dynamics 互不在允许依赖表内，跨模块组合必须由 runtime 编排。
- memory-dynamics 执行巩固/重构/衰退/真实遗忘事务。
- 惰性求值落点：
  - 读取侧（activation 迭代、渲染）按时间差现场补算衰减，**不写盘**（DATA-MODEL §7"高频激活不写盘"；activation_states 为易失缓存）；
  - 权威字段（vividness/accessibility/stability、边 weight/decay）的持久更新只经 memory-dynamics 事务，在周期/提交边界落库。
- 情绪状态归 personality（情绪读写接口），**不新建"状态账本"模块**；夜间间隔启发式（universal-body-clock 式）只可作为睡眠调度的输入信号，不得替代 §8 睡眠状态机。

### D9 遗忘链（编码不得破坏可遗忘性）
- 遗忘事务 + epoch/墓碑 + 内容密钥销毁 + `PRAGMA secure_delete=ON` + 事务末 `wal_checkpoint(TRUNCATE)` + 库文件/-wal 金丝雀命中=0（DATA-MODEL §4.1 引 TRUST-BOUNDARIES §11）。
- 派生索引（向量/FTS）随遗忘同步删除；FTS 在 §4.1 定案前**禁止"常驻明文 FTS + 可遗忘内容"组合**。
- 编码全程不得在 §3.1 表格所列任何位置留下原文旁路。

### D10 失败语义
- models 失败/超时 → 任务 failed，Scheduler 有界重试；可重试性受 TTL 约束（缓冲失效即不可重试，按 §3.4 语义转 expired）。
- Schema 校验失败 → 拒绝提案，无部分写入；提交冲突 → 重算或丢弃。
- 编码失败不得阻塞事件管线；通知失败走 ADR-002 既有 DLQ/retention 机制。
- 不得以 mock 结果冒充真实编码（十条禁止第 7 条）。

## 3. Consequences

- 正面：完全复用既有 Scheduler/提交器/通知基础设施；原文零旁路；遗忘链不被破坏。
- 代价：微批次窗口受 TTL 硬约束，"晚一点编码"可能合法丢内容（符合 H03，但需 Owner 知情接受）；加密依赖使"先明文跑通 MVP"不可行，密钥接口成为 P3 前置。
- 测试要求：真实 SQLite 集成；H03 金丝雀；同 eventId 幂等重放；Schema 负例；H12 并发；H13 迟到丢弃；TTL 到期路径（expired 原因码配对）。

## 4. 被否决的备选

| 备选 | 否决理由 |
| **日期** | 2026-12-20 |

## 0. 重写声明（v1 勘误）

v1 存在两类错误：
1. **失实引用**：不存在的 cognitive-architecture-r1.md；虚构模块 Memory Network / Immediate Cognition；硬编码类型枚举；明文 narrative_summary/emotion_tag。
2. **架构违规**：
   - 私有"固化队列"持有原始对话 → 违反原文旁路禁令（DATA-MODEL §3.1；RUNTIME-LIFECYCLE §7.2）；
   - 引擎直接事务写入 → 违反 R2（模型只提案，提交器唯一写入）；
   - 私有定时 Worker → 与 Scheduler/tasks 及 sleep-dream 职责重叠；
   - 概念混淆：本架构中"从对话生成痕迹"是**编码**（P3 交付物"选择性编码、记忆提交器"），"巩固"是 memory-dynamics 对既有节点的事务。本版拆分为两条流。

**证据基线**：MODULES.md §2/§3/§7；DATA-MODEL.md §3/§3.1/§4/§4.2/§6/§7/§8；TRUST-BOUNDARIES.md R1/R2/§4/§5.2；
PLAN.md §3（R03/R08）、§7（P3）、§8（H03/H05/H06/H12/H13/H16）、§9；RUNTIME-LIFECYCLE.md §7/§7.2/§8.1；AI-DEVELOPMENT-RULES.md §3/§8/§10。

## 1. Context

- PLAN P3 交付物：MemoryNode/MemoryEdge、选择性编码、记忆提交器、FTS、向量索引抽象、来源分组。当前 DRAFT/未启动。
- Owner 讨论决议（口头，非仓库既有决议）：
  - 本地仅可运行 0.5B 模型，判定其不适合结构化抽取；默认采用高性价比 API（Owner 表述为 dsv4.1flash 级）；
  - 倾向"间隔短的批量异步"；倾向单次调用完成抽取+摘要+连边；
  - 采纳 universal-body-clock 的惰性求值思想（读取/写入时按时间差补算衰减，不开定时器）。
- 硬约束：R03 主观记忆完全可遗忘；H03 未编码或已遗忘细节从任何接口找不回；H16 反复想象不增加独立外部证据。

## 2. Decision

### D1 两条流分离
- **编码（Encoding）**：事件 → 主观痕迹。路径：attention 门禁 → perception（规范化、编码判定、TTL 缓冲）→ 编码任务 → models 提案 → runtime 提交器 → memory-graph 节点/边。
- **巩固（Consolidation）**：既有节点 → 巩固/重构/衰退/遗忘。由 sleep-dream 的功能周期调度，memory-dynamics 执行事务。
两者不得共用一个"引擎"概念。

### D2 编码管线（对齐 DATA-MODEL §7 一致性协议）
1. 模型解释前提：`attentionOutcome ∈ {partially_aware, fully_aware, forced_control}`（RUNTIME-LIFECYCLE §7；不得先读全文再表演没注意到）。
2. 原文**只存在于 perception 的 TTL 缓冲**；TTL 到期必须删除，不得以索引/日志/检查点变相保留（§7.2）。
3. 编码任务落 `tasks`：`kind='stimulus.encode'`，`payload_json` **只放引用**（eventId 等），禁止任何原文（§3.1）。
4. Scheduler 派发（当前 Handler Map 为空，属 P3 实现内容）。runtime 编排：
   Read Snapshot（事务外，含 version/epoch）→ `models.propose('memory.encode', …)`（事务外）→
   Schema 校验 → 权限/Persona/版本/epoch 校验 → 冲突合并或重算 → 短事务 Commit（单写入者；事务内禁模型/网络/文件 IO）→
   派生索引刷新（向量抽象；FTS 受 §4.1 定案约束）→ 提交后内部通知（ADR-002 Outbox）。

### D3 微批次 = 调度策略，不是私有队列
- 通过 `tasks.scheduled_at`/priority 对编码任务做短窗合并；建议默认：攒 3–5 轮或 30–60s 或会话关闭即清（**均为建议值，未定案**）。
- **硬约束：合并窗口必须小于感知缓冲 TTL**（TTL 精确值以 RUNTIME-LIFECYCLE §7.2 为准，本稿未核实具体数值）。
  TTL 到期未编码 → 事件按既有语义转 `expired(ttl_expired)`，内容丢失是**符合 H03 的设计结果**，不得为保住内容而旁路留存原文。
- 队列溢出沿用既有 `expired(queue_overflow)` 语义。重试走 Scheduler attempt，不另建重试器。

### D4 提案契约（One-Shot 为默认策略）
- 单次 `models.propose` 返回 `{ nodes[], edges[] }` 草稿，节点用 tempId 供内部连边；提交器负责换发正式 ID（IDENTITY-PROTOCOL）。
- `kind`/`relation` 取自**开放注册表**；初始注册清单属 P3 contracts 决议（DDL 注释示例：Experience/Person/Concept/Emotion；Episodic/Semantic/Emotional）。
- 主观叙事正文在**提交时加密**写入 `payload_enc`/`memory_fragments.content_enc`；`emotion_json` 仅数值向量+枚举标签；`source_impression`/`subjective_time` 按 §4.2 定案形态；`source_group` 只放不透明 ID；同源复述/梦境沿用 `causal_root_id`（H16）。
- 边携带 weight/gain/decay/directional/confidence/last_coactivated_at；不设每节点边数硬上限（靠 Hub 抑制与衰减回收，DATA-MODEL §4 注释）。
- "严禁多步调用"降级为**默认策略**：拆分/分档由 models 质量分层与后续任务决定，不是红线。

### D5 供应商策略
- 路由、质量分层、用量与失败记录全部归 models；默认档位为高性价比 API（Owner 决议）。本地 0.5B 不作默认抽取器（Owner 判断，未实测）。
- 日志/遥测禁明文私人内容（AI-DEVELOPMENT-RULES §7）；供应商侧数据留存属部署声明事项，参照 README"已知限制"模式披露。

### D6 并发、纪元与幂等
- 提案携带 baseVersion/baseEpoch；迟到结果 `base_epoch < 当前` 直接丢弃（§6.1；H13）。
- 所有节点/边 `persona_id NOT NULL`；双人格并发不串扰（H12）。
- 编码幂等以 **eventId 溯源**为键（同一事件重复编码不得产生重复节点）；**禁止**以正文哈希/内容指纹作幂等键（与 §5.3 确立的"内容派生值不得长期留存"原则一致）。具体机制见 C-OPEN-04。

### D7 新旧节点连边
- 注入 Prompt 的旧节点信息只能是**渲染结果**（TRUST-BOUNDARIES §4：模型读主观记忆仅经渲染结果），不得由引擎直读库拼摘要。
- 永不从 Archive 取内容（R1；H05）。实体对齐（Entity Resolution）延后，见 C-OPEN-08。

### D8 巩固与惰性衰减
- sleep-dream 负责睡眠功能周期调度（R08；H06 动态 4–6 周期；RUNTIME-LIFECYCLE §8.1：早期处理近期痕迹，后期远距联想；夜间不得从 Archive 重读已遗忘经历）。
- **编排归 runtime**：MODULES §3 中 sleep-dream 与 memory-dynamics 互不在允许依赖表内，跨模块组合必须由 runtime 编排。
- memory-dynamics 执行巩固/重构/衰退/真实遗忘事务。
- 惰性求值落点：
  - 读取侧（activation 迭代、渲染）按时间差现场补算衰减，**不写盘**（DATA-MODEL §7"高频激活不写盘"；activation_states 为易失缓存）；
  - 权威字段（vividness/accessibility/stability、边 weight/decay）的持久更新只经 memory-dynamics 事务，在周期/提交边界落库。
- 情绪状态归 personality（情绪读写接口），**不新建"状态账本"模块**；夜间间隔启发式（universal-body-clock 式）只可作为睡眠调度的输入信号，不得替代 §8 睡眠状态机。

### D9 遗忘链（编码不得破坏可遗忘性）
- 遗忘事务 + epoch/墓碑 + 内容密钥销毁 + `PRAGMA secure_delete=ON` + 事务末 `wal_checkpoint(TRUNCATE)` + 库文件/-wal 金丝雀命中=0（DATA-MODEL §4.1 引 TRUST-BOUNDARIES §11）。
- 派生索引（向量/FTS）随遗忘同步删除；FTS 在 §4.1 定案前**禁止"常驻明文 FTS + 可遗忘内容"组合**。
- 编码全程不得在 §3.1 表格所列任何位置留下原文旁路。

### D10 失败语义
- models 失败/超时 → 任务 failed，Scheduler 有界重试；可重试性受 TTL 约束（缓冲失效即不可重试，按 §3.4 语义转 expired）。
- Schema 校验失败 → 拒绝提案，无部分写入；提交冲突 → 重算或丢弃。
- 编码失败不得阻塞事件管线；通知失败走 ADR-002 既有 DLQ/retention 机制。
- 不得以 mock 结果冒充真实编码（十条禁止第 7 条）。

## 3. Consequences

- 正面：完全复用既有 Scheduler/提交器/通知基础设施；原文零旁路；遗忘链不被破坏。
- 代价：微批次窗口受 TTL 硬约束，"晚一点编码"可能合法丢内容（符合 H03，但需 Owner 知情接受）；加密依赖使"先明文跑通 MVP"不可行，密钥接口成为 P3 前置。
- 测试要求：真实 SQLite 集成；H03 金丝雀；同 eventId 幂等重放；Schema 负例；H12 并发；H13 迟到丢弃；TTL 到期路径（expired 原因码配对）。

## 4. 被否决的备选

| 备选 | 否决理由 |
| :--- | :--- |
| 私有原文微批次队列 | 原文旁路禁令（§3.1/§7.2） |
| 引擎直接写库 | R2；提交器唯一写入 |
| 硬编码类型枚举 | 开放注册表（DATA-MODEL §4） |
| 明文摘要列/自由文本情绪 | §4.2 加密审查清单 |
| Postgres/pgvector/Neo4j/Redis | 技术栈锁定（AI-DEVELOPMENT-RULES §3） |
| 本地 0.5B 作默认抽取器 | Owner 决议（能力/服从性不足） |
| 正文哈希去重 | 内容派生值留存与"不留原文"自相矛盾（§5.3 原则） |
| 私有睡眠定时器 | 与 sleep-dream/Scheduler 职责重叠（§8.1） |

## 5. 未决问题

| 编号 | 问题 | 状态 |
| :--- | :--- | :--- |
| C-OPEN-01 | 主观记忆加密/密钥接口（persistence 密钥指针未交付）；P3 前置 | 待定 |
| C-OPEN-02 | 初始 kind/relation 注册清单（contracts 决议） | 待定 |
| C-OPEN-03 | TTL 精确默认值核实；微批次窗口与 TTL 的定量关系 | 待核实 |
| C-OPEN-04 | eventId 溯源幂等的具体机制（source_group/causal_root_id 用法） | 待定 |
| C-OPEN-05 | FTS §4.1 三方案定案（P3 前必须）；向量索引的遗忘语义与嵌入可反推风险审查 | 待定 |
| C-OPEN-06 | 敏感信息过滤：不得引入内容派生的持久元数据 | 待定 |
| C-OPEN-07 | 睡眠巩固的周期内任务拆分与 runtime 编排接口 | 待定 |
| C-OPEN-08 | 新旧节点实体对齐（仅经渲染视图注入） | 延后 |
| C-OPEN-09 | 已提交 v1 是否缺失 §6（本次抓取未显示，需 Owner 本地核对） | 待核实 |

## 6. 实施门槛

P3 DRAFT/未启动；DATA-MODEL §3 明令"不要提前建记忆表"。