# P3 记忆网络实现设计（E0 设计・冻结版）

> **E0 设计冻结版（2026-12-20）。** 本文是只读设计产出；不写实现代码、不改冻结 ADR 实质、不建表、不写 Migration。
> **实施仍须 E1…E8 逐批 Owner 授权**；本冻结版不是实施授权。任何与冻结文档冲突处一律停手上报（AI-DEVELOPMENT-RULES §10）。
> 标注口径：【事实】＝已核实的仓库现状；【已确认决议】＝已签署 ADR／Owner 已采纳裁决／冻结文档；【C档延后】＝已裁决但不阻塞 P3 冻结的延后项。

| 字段 | 内容 |
| :--- | :--- |
| 文档 | docs/P3-MEMORY-PLAN.md |
| 状态 | **冻结（FROZEN，2026-12-20；Owner 已签署并授权代签；实施逐批授权生效）** |
| 阶段 | P3 记忆网络（PLAN §7）；编织/刻意检索渲染归 P5，契约在 P3 定义 |
| 起草 | 设计方（应 Owner 任务书）；独立审查须另派 |
| 日期 | 2026-12-20 |
| 冻结依据 | Owner 2026-12-20 采纳的 A/B/C 裁决＋签署前交叉核对修正；以本文件与已签 ADR 为准 |

---

## 0. 证据基线与上位约束

【事实】本文据以下真实文档设计，不引用任何 "R1.5"（不存在）；亦不引用 v1 曾虚构的 `cognitive-architecture-r1.md` / `Memory Network` / `Immediate Cognition` 模块。

- `docs/architecture/TRUST-BOUNDARIES.md`、`MODULES.md`、`DATA-MODEL.md`、`RUNTIME-LIFECYCLE.md`、`IDENTITY-PROTOCOL.md`、`AI-DEVELOPMENT-RULES.md`
- `docs/adr/ADR-001-independent-runtime.md`、`ADR-002-…event-status-notifications.md`、`ADR-003-…websocket-state-sync.md`（冻结）
- `docs/adr/ADR-MEM-ARCH-001.md`、`ADR-MEM-MODE-001.md`（Accepted，Owner 2026-12-20）
- `docs/adr/ADR-MEM-WEAVER-001.md`、`ADR-MEM-CONSOLIDATION-001.md`（DRAFT v2；待按本冻结决议修订/被取代，不得据此实现）
- `docs/PLAN.md` §7（P3–P9）、§8（H01–H18）、§9

【已确认决议】不可逾越的上位约束（两模式均适用）：
- R1 Archive 封死；R2 模型只交 Proposal、提交器唯一写入；R3 真实动作只经 Execution Gateway；R4 Dream Sandbox 无真实工具（TRUST-BOUNDARIES §3）。
- 模式①（默认）P0 真实遗忘保证一字不弱；模式②只放宽"经闸门读取完整事实"，不放宽 Archive/动作授权（ADR-MEM-MODE-001 D1–D8）。
- Daemon 纯基础设施：无 LLM、无认知、无出境、无 loopback 自调用、日志禁主观（ADR-MEM-ARCH-001 D2/D5；任务书 §3）。
- 完整事实库独立于 Archive 与主观记忆；主观记忆可真实遗忘（ADR-MEM-ARCH-001 D1/D3；ADR-MEM-MODE-001 D2）。
- 技术栈锁定：Node 24 / TS strict / pnpm / Turborepo / Fastify / WS / SQLite(node:sqlite, WAL, 单写入者) / 无 ORM / JSON Schema / Vitest（AI-DEVELOPMENT-RULES §3）。
- 原文旁路禁令（DATA-MODEL §3.1）；单写入者、短事务、事务内禁模型/网络/文件 IO（DATA-MODEL §7）。
- 每 persona 一个写入协调器，跨 persona 不共享缓存/队列/激活（RUNTIME-LIFECYCLE §9）。

---

## 1. 范围与 P3/P5 边界

【已确认决议】PLAN §7：
- **P3 记忆网络**：MemoryNode/MemoryEdge、选择性编码、记忆提交器、FTS、向量索引抽象、来源分组；双安全模式、独立 `factual-record`（AEAD/按人格密钥/读取闸门/访问审计）、模式切换数据处置。
- **P4 持续激活与联想**：稀疏激活、衰减、抑制、多焦点、联想传播、随机探索、可视化。
- **P5 自主认知**：ThoughtProcess、inner/external、思维调度、前注意、Model Gateway；编织渲染（WEAVER v2 阶段归属＝P5）。
- **P6 遗忘与记忆重构**；**P7 睡眠与梦境**（梦境本体）；**P8 人格演化与外部适配**（含 Action Gateway、Archive 启用）。

【已确认决议】P3 与相邻阶段的切分：
- P3 交付：记忆数据模型＋密文存储＋密钥接口、`factual-record`＋双模式、编码管线（提交器侧）、`activation` 数值引擎基础（供 P4 扩展）、`memory-dynamics` 巩固/衰退/真实遗忘事务、只读记忆 API 与提案/闸门契约、隐私过滤层设计。
- P3 **不**交付：完整认知循环/编织渲染（P5）、持续多焦点联想（P4）、梦境本体（P7）、Archive/Action 启用（P8）、生产托管。
- 睡眠巩固：MODULES §7 允许先于梦境门槛实施（不涉及执行权限）；P3 只做"巩固事务＋调度接口"，梦境本体留 P7。
- 刻意检索：P3 定义 `factual-record` 读取闸门契约；其"渲染进上下文"的消费在 P5。

【已确认决议】P3 **包含** `activation` 数值扩散引擎首版（内核）；认知策略（入口、何时激活、预算策略、检索决策）归外部适配器，P4 扩展联想策略（C6）。

---

## 2. 已裁决项（原停止上报项）——已裁决

> 以下三项已由 Owner 于 2026-12-20 裁决采纳；以本节为准，不再作为停止项。相关勘误附页不改 ADR 实质。

### 2.1 激活扩散算法的归属（已裁决：调和采纳）
- 【事实】任务书 §2 写"激活扩散算法本体＋归属（外部）"。
- 【已确认决议】`MODULES.md §3`：`activation` 是内核 L2，允许依赖 `contracts, memory-graph`，对外暴露 `step(dt) → 活跃集`；`cognition` 依赖 `activation`。
- 冲突点：若把激活算法整体放外部适配器，则与 MODULES 的内核 `activation` 模块定位不一致；若留内核，则与任务书"（外部）"字面不符。
- 【已确认决议】**调和采纳**：**数值扩散引擎**（`step(dt)` 迭代、抑制、预算）留内核 `activation`（基础设施，无 LLM/出境，符合 ARCH-001 D5）；**认知策略**（入口选择、何时激活、传播预算策略、检索决策）归外部适配器。任务书"（外部）"理解为"认知决策外部"；不采用"整引擎外部"。

### 2.2 C-OPEN 编号撞号（已裁决：统一编号）
- 【事实】任务书用 **C-OPEN-03＝隐私过滤层**；`ADR-MEM-ARCH-001 §4` 原误引为 C-OPEN-03，已按勘误附页更正为 **C-OPEN-06**。
- 【事实】仓库 `ADR-MEM-CONSOLIDATION-001 v2 §5` 用 **C-OPEN-03＝TTL 核实**、**C-OPEN-06＝敏感信息过滤**，且 C-OPEN 已到 09。
- 冲突点：同一编号两套语义，逐项处置会错位。
- 【已确认决议】统一采用 **CONSOLIDATION v2 的 C-OPEN-01..09** 编号；隐私过滤层＝**C-OPEN-06**；原 ARCH-001/任务书"隐私=C-OPEN-03"是撞号误引，以 ARCH-001 勘误附页回写，不改 ADR 实质。§10 保留映射表。

### 2.3 认知/LLM 运行时落位 ＋ 只读记忆 API（已裁决：A2 a–d）
- 【已确认决议】ARCH-001 D5：Daemon＝主观记忆存储＋只读 API；认知在外部适配器。任务书 §3：认知/LLM/出境在外部适配器，不共享 SQLite、不 import Daemon 内部。
- 【事实】MODULES §2/§3 原将 `cognition`/`models` 列为内核 L2 包；本冻结版已按 A2a 澄清其职责由外部认知适配器承担（仅 HTTP/WS＋contracts/adapter-sdk，不 import 公开 L2、不共享 SQLite）；`activation` 数值引擎保留内核。
- 缺口：外部适配器在不碰 SQLite、不 import Daemon 内部的前提下，如何取记忆图数据做激活/编织？ARCH-001 §4 已把"只读记忆 API 契约"列为 P3 前置，但契约未定义。
- 【已确认决议】新增**能力门控只读记忆 API**（§5.3）：Daemon 内核 `activation` 数值引擎产出活跃集，经能力闸门以解密片段返回给授权外部适配器；适配器经提案端点回写（提交器校验）。`cognition/models` 职责由外部适配器承担。
- 【已确认决议】(a) 外部适配器**仅经 HTTP/WS＋`contracts`/`adapter-sdk`**；不 import 公开 L2 包，不共享 SQLite；(b) 只读记忆 API＝**HTTP 请求/响应**，WS v2 保持服务端 Push；(c) 新 capability scope＝`memory:read` / `memory:propose` / `factual:gate`，签发绑定 `personaId`，闸门二次校验 `security_mode`；(d) 在途明文＝一次性对象、进程内存短暂、禁落盘/日志/检查点/异常体，contracts 标记 `x-ephemeral`。

---

## 3. 主观记忆数据模型（memory-graph）

### 3.1 表结构（沿用 DATA-MODEL §4 目标 Schema，密文）
【已确认决议】DATA-MODEL §4 已给出目标 DDL：`memory_nodes` / `memory_fragments` / `memory_edges` / `activation_states` / `memory_fts`。本冻结版按 B4 在 DATA-MODEL §4 增 `memory_nodes.source_event_id`；其余列沿用，仅落实加密与索引语义。要点：
- `memory_nodes.payload_enc BLOB`（主观正文密文）、`key_id`（内容密钥标识，遗忘销毁）；`kind` 开放注册表；`lifecycle ∈ ACTIVE/FADING/ERASURE_PENDING/ERASED`；`content_epoch` 与 `state_version` 并存（§6 粒度不同，不得互替）。
- `memory_fragments.content_enc BLOB`＋`key_id`，片段级精确遗忘；`persona_id NOT NULL`。
- `memory_edges`：`relation` 开放注册表；`weight/gain/decay/directional/confidence/last_coactivated_at`；不设每节点边数硬上限（靠 Hub 抑制＋衰减回收）。
- `activation_states`：易失缓存、可重建、非权威；带 `persona_id`。
- 所有人格数据表 `persona_id NOT NULL`（IDENTITY-PROTOCOL §1 第5条）。

【已确认决议】新增辅助前缀 `mem`（node）/`edg`（edge）/`frg`（fragment），沿用 **26 字符 Crockford Base32** 算法；同步修订 IDENTITY-PROTOCOL §3.1 辅助前缀与正则。

> **后续增补 · 生命周期状态（2026-12-24；不改冻结原文）**：`ERASURE_PENDING` / `ERASED` 保留为 `memory_nodes.lifecycle` 的**预留枚举值**；截至本增补，当前 E7 遗忘事务采用硬删除节点并写 `erasure_tombstones`，全仓没有生产方/维护者设置这两个状态，也不引入软删除状态机。二者当前为预留未使用状态，不得描述为现有遗忘流程的一环。

### 3.2 §4.2 加密审查清单逐项定案（P3 记忆层）
【已确认决议】DATA-MODEL §4.2 初判＋冻结定案：

| 列 | 风险 | 定案建议 |
| :--- | :--- | :--- |
| `memory_nodes.source_impression` | 可能带内容叙述 | **限为枚举** `direct/heard/inferred/dream/unknown`；若需叙述则进 `payload_enc`，不落明文列 |
| `memory_nodes.emotion_json` | 情绪附带事由 | **仅数值向量＋枚举标签**，禁自由文本 |
| `memory_nodes.subjective_time` | 夹带事件描述 | **结构化时间或模糊枚举** `today/recently/long_ago`；具体描述进密文 |
| `memory_edges.origin_group` | 来源分组 | **只放不透明 ID** |
| `memory_nodes.source_group` | 来源分组 | 只放不透明 ID（系统侧，用于独立证据判定 H16） |
| `memory_nodes.causal_root_id` | 同源溯源 | 只放节点 ID（H16：反复想象不增独立外部证据） |

【已确认决议】新增列一律先过 §4.2 同款审查；未定案前不得明文自由文本落盘。kind/relation 初始集作为开放注册表种子：kind＝Experience/Person/Concept/Emotion/Event；relation＝Episodic/Semantic/Emotional/Causal/Temporal/CoOccurrence；**未注册类型在提交期拒绝并返回结构化错误码**（与 WEAVER 渲染期未知类型中性模板降级区分，见 §5.4）。

### 3.3 来源分组与同源溯源
【已确认决议】`source_group`＝系统侧不透明分组 ID（区分"独立证据"与"同源复述"）；`causal_root_id` 指向同一原始刺激的根节点，自述→复述→梦境沿用同一 root（H16）。编码幂等以 eventId 溯源（§7.4），不用内容哈希。

> **后续增补 · source_group / causal_root_id 赋值边界（2026-12-24；不改冻结原文）**：两字段由**系统侧**赋值，模型提案及低信任来源不得直接赋予；当前底层仅做不透明令牌/同 persona 节点形状校验，E5 提交器固定写 `null`。**具体生成者、生成时机、允许复用条件以及防止信任等级被隐式提升的规则仍为未决项（待 Owner 裁决）**；本增补不表示 H16 独立证据判定已实现。

### 3.4 FTS / 向量索引抽象＋§11.2 FTS 定案
【已确认决议】DATA-MODEL §4.1 / TRUST-BOUNDARIES §11.2：FTS5 默认明文，`node:sqlite` 无法加密索引；**定案前禁止"常驻明文 FTS＋可遗忘内容"**。三候选 A（临时重建）/B（只索引标签）/C（只服务不可遗忘内容），默认倾向 A，需 P3 基准。

【已确认决议】**A 为主、B 为辅**（C1 基准前硬约束）：
- 可遗忘主观内容**不进常驻 FTS**。检索时从解密片段**临时构建内存索引，用完即弃**（进程内存，不落盘、不进日志/转储）。
- 可选 B 作粗筛：常驻索引只放**概念 ID / 主题标签**（非原文片段），且标签本身不得可反推原文；遗忘时同步删除。
- C 仅用于"明确不可遗忘"的能力/技能文档（P3 主观记忆不属此类，故 C 不作为主观记忆方案）。
- **向量索引**：嵌入可反推语义，属敏感派生数据。建议**内存易失向量索引**（启动/按需从解密内容重建），或密文落盘＋解密入内存检索；遗忘时删除对应条目并重建分片（§11.1）。单机单人格首期规模下内存索引可行。
- 基准仅为性能调优依据；**不得**在 P3 实现常驻明文 FTS 或把可遗忘内容放入常驻索引。方案 A 不建常驻 FTS 表；B 的标签索引若启用须满足不可反推且同步删除。

### 3.5 真实遗忘＝销毁内容密钥＋§11.1 清理位置逐项
【已确认决议】TRUST-BOUNDARIES §11.1 清理位置＋冻结落实：

| 位置 | 动作 |
| :--- | :--- |
| 主观正文（`payload_enc`） | 删密文＋**销毁对应内容密钥** |
| 片段表（`memory_fragments`） | 逐片段删除并销毁密钥 |
| 关系边（`memory_edges`） | 删除以该节点为端点的所有边 |
| FTS 索引 | 按 §3.4 定案：无常驻明文；临时索引用后即弃；标签索引同步删 |
| 向量索引 | 删对应条目＋重建分片 |
| 内存缓存/激活状态 | 失效缓存、清活跃子图条目（`activation_states`） |
| 思维快照/检查点 | 删相关线程状态；检查点不得含正文 |
| 梦境输入 | 睡眠/梦境任务启动前按 epoch 重校验可见性 |
| 历史修订 | 不保留可读历史修订，或修订本身加密 |
| 可读快照/导出 | 导出物临时且受控删除 |
| 备份 | 只存密文；密钥状态独立受控，不随备份还原 |

【已确认决议】§11.3：`PRAGMA secure_delete=ON`；遗忘事务末 `PRAGMA wal_checkpoint(TRUNCATE)`；删除后库文件＋`-wal` 金丝雀命中=0。
【事实】当前 persistence 未实现显式 `wal_checkpoint(TRUNCATE)`（README/§11.3 注明为目标约束）——P3 遗忘事务必须落地该语句。
【已确认决议】遗忘事务由 `memory-dynamics` 执行，经 persona 级单写入协调器；epoch+1、写 `erasure_tombstones`（P6 表，P3 先定契约）、销毁密钥、清派生索引、checkpoint、金丝雀验证，作为一个一致性流程。

> **后续增补 · 实施现状与生产级真实遗忘边界（2026-12-24；Owner D1=A）**：本节及 §4.3、`TRUST-BOUNDARIES.md` §11.4 的最终安全要求**不降低**。截至本增补，E7 仅交付运行时注入式进程内 `KeyProvider`（K-A）下的遗忘事务（SQL 删除、墓碑、epoch/version、提交后处置）；§4.3 要求的人格主密钥库外托管、内容密钥包裹、轮换、持久销毁状态与备份恢复隔离**尚未交付**，因此当前 E7 **不构成生产级真实遗忘完成**。生产级密钥管理与持久化销毁/备份隔离按**分阶段交付（方案 A）**另立明确计划与独立验收标准，不在 E7 扩围。另：进程内密钥墓碑不跨进程持久化，不能描述为跨进程保证；内容密钥 `keyId` 单一内容所有权为目标不变式，但当前底层 API 尚未强制保证，共享场景安全未证明；`actor` 只能取认证上下文可证明的主体类型，`reasonCode` 受控枚举为目标要求、暂未实施。

### 3.6 Migration 续接编号
【事实】当前最大 migration＝`0006_adapter_registry_audit.sql`。
【已确认决议】P3 新增 Migration **0007–0009**：
- `0007_personas_security_mode.sql`（personas.security_mode）
- `0008_memory_graph.sql`（memory_nodes/fragments/edges/activation_states）
- `0009_factual_records.sql`（factual_records＋读取闸门审计表）
- FTS 并入 **0008 或 0010**；若 C1 方案 A 成立（无常驻 FTS 表），不得建常驻 FTS 表；具体归 0008/0010 以 E1/E2 冻结为准。
【已确认决议】DATA-MODEL §8：每变更一文件＋checksum、幂等、空库可重放、禁改已提交 migration、破坏性变更两步、表归属唯一。P3 设计冻结前不得写 Migration；本冻结不授权写迁移。

### 3.6.1 实施映射（2026-12-24 增补；保留 §3.6 原始设计基线原文）

> 本节只补充事实，不改写 §3.6 的原始冻结基线（“当前最大 0006、P3 计划新增 0007–0009、FTS 并入 0008 或 0010”）。实际编号以仓库 `packages/persistence/migrations/` 文件为准。

| 实际 Migration | 归属批次与提交（仓库证据） | 与 §3.6 原始设计基线的关系 |
| :--- | :--- | :--- |
| `0001`–`0006`（至 `0006_adapter_registry_audit.sql`） | 既有 P1／早期批次 | 即原稿基线“当前最大 migration＝0006” |
| `0007_personas_security_mode.sql` | E2（`6ed9e3f`） | 对应原计划 0007 |
| `0008_memory_graph.sql` | E2（`6ed9e3f`） | 对应原计划 0008；**未建常驻 FTS 表**（依 §3.4 方案 A 为主、B 为辅） |
| `0009_factual_records.sql` | E2（`6ed9e3f`） | 对应原计划 0009 |
| `0010_security_mode_audits.sql` | E4（`b786ff1`） | 原稿预留“FTS 并入 0008 或 0010”未成立：实际 0010 为 E4 模式切换审计表，非 FTS |
| `0011_adapter_registry_scopes.sql` | E4（`b786ff1`） | 原稿未列出；E4 落地 capability scope 持久化 |
| `0012_erasure_tombstones.sql` | E7（`b776728`） | 原稿未列出；来自 DATA-MODEL §5 三期表、提前在 E7 落地，字段与 §5 DDL 一致，无 FK |

**差异说明（实施事实）**：FTS 按既定技术路线未建常驻明文表；0010/0011 为 E4 新增，不属于 P3 最初 0007–0009 规划；0012 由 E7 新增。原始基线文本保留为历史设计事实，不得回改成“从一开始即存在”。

---

## 4. 完整事实存储细化（factual-record，模式②）

### 4.1 factual_records schema
【已确认决议】DATA-MODEL §4.3 目标 DDL：`id / persona_id / content_enc(AEAD) / enc_key_id / created_at / updated_at`＋`ix_factual_records_persona`。模式在 `personas.security_mode`，记录不冗余模式字段。
【已确认决议】增列 `source_event_id TEXT`（可空；eventId 溯源，非内容派生；用于幂等/对账）与 `ciphertext_sha256 TEXT`（密文完整性，禁原文普通 SHA-256，仿 Archive §5.1）；**不增 `byte_len`**。DATA-MODEL §4.3 已同步；Migration 授权后落地。`source_event_id` 可空（追溯导入无 eventId）；唯一性形态 E4/E5 定清。

### 4.2 personas.security_mode
【已确认决议】DATA-MODEL §4.3 / IDENTITY-PROTOCOL §4.1：`security_mode` 默认 `'subjective_forgetting'`，`CHECK IN ('subjective_forgetting','complete_record')`；P1 无此字段，P3 Migration 落地；仅用户命令切换。

### 4.3 AEAD 按人格密钥层级（独立于 Archive/主观）
【已确认决议】ADR-MEM-MODE-001 D4：AEAD 静态加密、按人格内容密钥、仿 archive-writer 密钥分离；模式②“人格持钥”按勘误附页解释为 **Daemon 代持＋闸门解密**，模式①无钥。DATA-MODEL §4.3：密钥材料不入库，`enc_key_id` 按人格指向独立内容密钥，与 Archive/主观密钥不得混用或派生。
【已确认决议】三套独立密钥域：Daemon 代持**主观＋完整事实**两个人格密钥域；**Archive 密钥 exclusively 属 Archive Writer（P8）**，Daemon/Brain 永不持有（R1）；三域独立、不混用、不派生；外部适配器不持有任何密钥，只接收闸门解密后的一次性明文。MODE-001 D4 的"人格持钥"按勘误附页解释为 Daemon 按人格代持＋闸门解密。
- 人格主密钥（存库外，POSIX 0600／Windows 依赖 dataDir ACL，仿 api.token）→ 包裹该人格的内容密钥；
- 内容密钥按批次/记录，`key_id`/`enc_key_id` 只是指针；
- 销毁内容密钥即不可解（真实遗忘／模式②→①处置）；
- 密钥状态独立于备份管理（§11.4）。

> **后续增补 · 阶段状态（2026-12-24；Owner D1=A）**：本节的人格主密钥库外托管、内容密钥包裹、轮换与备份隔离仍为最终安全要求；当前 E7（K-A 进程内 provider）未交付上述能力，按分阶段交付另立明确计划与独立验收标准。P3 文档不宣称“生产级真实遗忘已完成”，后续生产级遗忘必须有独立验收。

### 4.4 读取闸门契约
【已确认决议】`factual-record` 读取闸门（MODULES §3：依赖 contracts＋persistence）：
1. 校验 `personas.security_mode='complete_record'`；**模式①一律拒绝**（固定错误码，ErrorResponse 固定文案，TRUST-BOUNDARIES §9）。
2. persona 作用域校验（调用者 capability 绑定该 persona）。
3. AEAD 解密入**短暂上下文**（进程内存，用后即弃）；不落日志/检查点/非密文列。
4. **访问审计**：只记元数据（personaId/recordId/时间/调用者/结果码），**日志无明文/正文**。
5. 不读 Sealed Archive；不提供 Archive 读取接口；不参与 Archive 保留/审计语义。
【已确认决议】R1 两模式不变；闸门只放宽模式②的完整事实读取（MODE-001 D5/M-6）。

---

## 5. 双模式落地

### 5.1 模式切换（用户命令）＋数据处置
【已确认决议】MODE-001 D6/D7：仅用户命令切换；切换时数据处理由用户决定；开启②须全部告知＋警告。
【已确认决议】切换经**管理 API（Bearer，用户命令）**，非模型提案、非适配器 stimulus；写切换审计（personaId/from/to/时间/操作者/数据处置选择，无内容）。
- **②→①**：用户二选一——(a) 删除完整事实＋销毁密钥（恢复真实遗忘）；(b) 保留密文但关闭闸门。【已确认决议】无论哪种，**销毁事实内容密钥**使模式①不可读；(a) 额外删行。处置后跑金丝雀（模式①口径）。
- **①→②**：**默认"自此新记"**；追溯存档仅由**管理 API 用户命令＋显式窗口＋用户源＋同提交器校验＋AEAD**执行，窗口外不导入；**禁止**把主观记忆（已失真密文）自动转成"完整事实"（B5）。
- 开启②告知文案（须全部呈现）：不再保证真实遗忘／完整对话以密文保存／人格可经闸门读到。

### 5.2 模式边界强制（无跨模式泄漏）
【已确认决议】TRUST-BOUNDARIES §2.1：模式边界禁跨模式泄漏；模式①人格绝不可越界获得模式②访问（MODE-001 D1）。
【已确认决议】强制点：
- 闸门按 persona 校验模式；模式①请求事实读取→拒绝（不区分"不存在/越权"，避免探测）。
- 编码/巩固：模式①不得创建/读取完整事实（CONSOLIDATION v2 §0.1）；模式②主观路径不变，额外事实写入经闸门。
- 渲染：模式①只从 attention/activation 选出的主观片段；模式②主观路径不变，事实读取另经闸门（WEAVER v2 §0.1）。
- 跨 persona 不共享缓存/队列/激活（RUNTIME-LIFECYCLE §9）；审计按人格隔离。

### 5.3 外部认知适配器契约（能力门控）
【已确认决议】任务书 §2/§3：固化/编织/刻意检索决策＝外部认知适配器（capability-gated stimulus＋WS v2，不共享 SQLite、不 import Daemon 内部）。
【已确认决议】新增能力门控接口（契约在 P3 定义，实现逐批授权）：

| 接口 | 方向 | 用途 | 门控 |
| :--- | :--- | :--- | :--- |
| `POST /v1/stimuli`（已有） | 适配器→Daemon | 观察入站 | capability（SH-010） |
| WS v2（已有） | Daemon→适配器 | 已提交 Event 状态通知 | 订阅注册 |
| 只读记忆 API（新） | 适配器→Daemon | 取活跃子图/解密片段（主观召回；模式①/②均可用） | `memory:read`（绑定 personaId）＋模式 |
| 提案提交（新） | 适配器→Daemon | `memory.encode`/事实写入提案→提交器校验 | `memory:propose`（绑定 personaId）；R2 |
| 事实闸门读取（新） | 适配器→Daemon | 模式②刻意检索完整事实 | `factual:gate`（绑定 personaId）＋模式②＋闸门二次校验 |

【已确认决议】新 scope 为 `memory:read` / `memory:propose` / `factual:gate`；capability 签发绑定 `personaId`，闸门二次校验 `security_mode`。只读记忆 API 为 **HTTP 请求/响应**；WS v2 保持服务端 Push。适配器仅经 HTTP/WS＋contracts/adapter-sdk，不 import 公开 L2 包、不共享 SQLite。在途明文为一次性对象、进程内存短暂、禁落盘/日志/检查点/异常体，contracts 标 `x-ephemeral`。
【已确认决议】主观召回与刻意检索**两条分离路径**：主观＝attention/activation→渲染（会忘会偏）；刻意＝模式②闸门→未编织完整事实。二者不得混用同一接口绕过闸门。

### 5.4 语义澄清（第五节，5 条）

1. **factual_records.source_event_id 可空**：追溯导入可能没有 eventId；其唯一性形态在 E4/E5 定清，不设全局唯一约束。
2. **FTS Migration 前置**：B8 的 FTS migration（0008/0010）以 C1 定案为前置；方案 A 不建常驻 FTS 表。
3. **提交期拒绝 vs 渲染期降级**：B2 未注册 kind/relation 在**提交期拒绝**并返回结构化错误码；WEAVER 对未知类型采用**渲染期中性模板降级**，两者不是同一语义。
4. **刺激正文到认知适配器路径（E5 前置）**：必须定清"认知适配器即提交人"或新增正文读取契约；若新增契约，须 capability-gated、短暂、禁日志，并经提交器校验。
5. **A2d 证据口径**：金丝雀日志/缓存/检查点命中=0＋无保留引用的代码审查；不直测 GC 不可达。

---

## 6. 激活扩散算法本体＋归属

### 6.1 归属
【已确认决议】§2.1 已裁决：数值引擎留内核 `activation`（MODULES §3），认知策略归外部适配器；`step(dt)→活跃集`，活跃集携带 `personaId`＋`baseEpoch`（WEAVER v2 D2）。

### 6.2 算法本体（数值引擎）
【已确认决议】扩散激活（Spreading Activation）冻结首版；参数为默认值，P4 实测校准（不改变 P3 数值引擎归属）：
1. **入口种子**：当前刺激经向量/概念召回 Top-N 种子＋情绪共振入口（personality 当前情绪）＋精确实体命中；入口策略由外部适配器决定。
2. **传播**：`energy(dst) += activation(src) × edge_weight × decay_factor`，沿 `memory_edges` 扩散 **1–2 跳**（建议 max_hops=2）。
3. **惰性时间衰减**：读取侧按 `Δt = now − last_coactivated_at/updated` 现场补算（`base × 0.5^(Δt/half_life)`），**不写盘**（DATA-MODEL §7"高频激活不写盘"；CONSOLIDATION v2 D8）。权威字段持久更新只经 memory-dynamics 事务。
4. **抑制**：阈值过滤（低于 threshold 丢弃）；**Hub 抑制**（高度数节点降低出边传播权重，防全图点亮）；传播预算上限。
5. **输出**：活跃集（节点＋边＋激活分），上限见 §6.3；交渲染（P5）或只读 API。
【已确认决议】activation 不生成回答、不写权威库（MODULES §2）；高频激活内存迭代、批量快照（DATA-MODEL §7）。

### 6.3 子图上限（W-OPEN-05）
【已确认决议】活跃集节点上限默认 **≤20（可配）**，与 WEAVER v2 性能目标（≤20 节点 <10ms）对齐；最终上限与传播预算在 **P4 校准**（C2），不阻塞 P3 冻结。

---

## 7. 编码（固化）管线

> 术语依 CONSOLIDATION v2 §0：**编码**＝事件→主观痕迹（P3）；**巩固**＝既有节点事务（memory-dynamics）。不共用"引擎"概念。

### 7.1 管线（对齐 DATA-MODEL §7 / RUNTIME-LIFECYCLE §7.1）
【已确认决议】CONSOLIDATION v2 D1/D2：
attention 门禁（`attentionOutcome ∈ {partially_aware, fully_aware, forced_control}`）→ perception（规范化/编码判定/TTL 缓冲）→ 编码任务（`tasks.kind='stimulus.encode'`，`payload_json` 只放 eventId 引用）→ Scheduler 派发 → **外部认知适配器经 HTTP/WS 调 `models.propose('memory.encode',…)`（事务外）**→ Schema/权限/persona/版本/epoch 校验 → 冲突合并或重算 → 短事务 Commit（单写入者）→ 派生索引刷新 → 提交后内部通知（ADR-002 Outbox）。
【已确认决议】LLM 调用在外部适配器（§2.3）：Daemon 侧提交器负责校验/加密/换发正式 ID/落库；适配器负责生成提案。提案携带 `baseVersion/baseEpoch`，迟到结果丢弃（H13）。

### 7.2 微批次＝调度策略（非私有队列）
【已确认决议】CONSOLIDATION v2 D3：经 `tasks.scheduled_at/priority` 短窗合并；**合并窗口必须 < 感知缓冲 TTL**。
【事实】RUNTIME-LIFECYCLE §7.1 [2]：**TTL 默认 60s，可配**。
【已确认决议】默认窗口 **`min(30s, TTL/2)` 动态计算**（先到先触发），会话关闭即清；始终严格 `< TTL`（C3）。TTL 到期未编码→`expired(ttl_expired)`，内容丢失是 H03 的设计结果，不得旁路留存原文。队列溢出沿用 `expired(queue_overflow)`；重试走 Scheduler attempt，不另建重试器。

### 7.3 One-Shot 提案契约＋JSON Schema 容错
【已确认决议】CONSOLIDATION v2 D4：单次 `models.propose` 返回 `{nodes[], edges[]}` 草稿，tempId 内部连边，提交器换发正式 ID；kind/relation 开放注册表；正文提交时加密入 `payload_enc`/`content_enc`；"严禁多步"降级为默认策略（分档由 models 质量分层决定）。
【已确认决议】提案 JSON Schema 由 contracts 定义（E1）；提交器用 ajv 严格校验，**校验失败拒绝整批、无部分写入**；节点/边字段对齐 §3.1/§3.2（emotion_json 仅数值＋枚举、source_impression 枚举等）。kind/relation 初始集为开放注册表种子；**未注册类型提交期拒绝并返回结构化错误码**（B2；与渲染期降级区分见 §5.4）。

### 7.4 幂等（eventId 溯源）
【已确认决议】CONSOLIDATION v2 D6：编码幂等以 eventId 溯源为键，**禁内容哈希/指纹**。
【已确认决议】使用 `memory_nodes.source_event_id` 记录来源 eventId（不增独立映射表）；**一 event 可产生多节点**，因此采用**批内去重/复合键**，**不设全局唯一约束**；同 eventId 重复编码在批内不产生重复节点。`source_group`/`causal_root_id` 用于同源判定（H16）。DATA-MODEL §4 DDL 已同步（B4）。

> **后续增补 · 跨请求/跨进程重试与遗忘后重放（2026-12-24；E7 安全阻塞项）**：当前编码幂等仅在 `(persona_id, source_event_id)` 范围内通过提交事务内查询已有节点实现（无全局唯一约束、无稳定 batch ID、扫描为 O(N)）；批写事务原子失败回滚。跨请求/跨进程重试尚无持久 batch ID/唯一性约束。**安全阻塞项（Owner D7）**：E7 遗忘删除节点后，同一 `source_event_id` 的 Event 若仍在 TTL/有效窗口内重放，当前实现会因查不到节点而重新编码，**存在复活已遗忘内容的风险**。注意现有 `erasure_tombstones` 只记录 `persona_id`、`node_id`、`erase_epoch`、`erased_at`、`reason_code`，**没有 `source_event_id`**，单纯“查墓碑”无法判断某 Event 是否曾生成被遗忘内容；单纯检查当前 Persona epoch 亦可能被“用遗忘后新 epoch 重新生成的提案”绕过。候选解决方向（仅登记，不改代码/Schema/Migration）：(a) 为 Event 建立遗忘后仍可查询的持久化编码/处置标记（须能按 persona + `source_event_id` 查询且不随节点删除消失；若选择新增独立持久化映射/标记结构，属于对 §7.4 冻结设计“不增独立映射表”的正式调整，须另行裁决并修订设计，不得视为已批准候选）；(b) 在 Event 接受阶段记录其所属 epoch，确保遗忘前 Event 不能以新 epoch 重新提交；(c) 设计等效的不可复活机制。具体方案待 Owner 裁决并另行授权；修复前不得宣称遗忘对 Event 重放安全。

### 7.5 重试/降级
【已确认决议】CONSOLIDATION v2 D10：models 失败/超时→任务 failed，Scheduler 有界重试，可重试性受 TTL 约束（缓冲失效即 `expired`）；Schema 失败拒绝提案；提交冲突重算或丢弃；编码失败不阻塞事件管线；通知失败走 ADR-002 DLQ/retention；**不得 mock 冒充真实编码**（十条禁止 §7）。

### 7.6 供应商策略
【已确认决议】CONSOLIDATION v2 D5：路由/质量分层/用量/失败记录归 models；默认高性价比 API（Owner 决议，dsv4.1flash 级）；本地 0.5B 不作默认抽取器；日志禁明文；供应商侧留存属部署声明。

【已确认决议】睡眠巩固经 **runtime 编排**（runtime 负责任务/调度；sleep-dream 调度与 memory-dynamics 事务的接口经契约）；**sleep-dream 与 memory-dynamics 互不在彼此允许依赖表**（B7）。

---

## 8. 编织（主观注入）＋刻意检索

### 8.1 编织（P5 渲染，P3 定契约）
【已确认决议】WEAVER v2 D3/D4：
- **Layer 1 纯代码渲染（必选，零 LLM）**：激活分降序、同分近期优先；确定性幂等；关系模板按**已注册关系类型**查表，未知类型走中性模板不抛错；零新增事实（只用解密片段＋枚举标签）；预算超限按激活分截断低分节点。
- 输出 `RenderedMemoryView { text, sourceNodeIds, truncated, personaId, baseEpoch }`，**仅进程内存**，禁写日志/检查点/`tasks.payload_json`/`events.summary`，禁作权威记忆提交（R2）。
- **Layer 2 可选润色（默认关闭）**：外部适配器经 `models.propose`，过 Schema；护栏超时（建议≤2s）/失败/长度比（建议≤2.0）→降级 Layer 1＋结构化原因码（不含内容）；润色结果只是渲染文本，永不写回记忆。
【已确认决议】双层召回（ARCH-001 D3/D4）：主观注入会忘会偏（召回偏移来自 attention/activation 选择性激活）；模式②想查可经闸门取完整事实。
【已确认决议】**C档延后**：W-OPEN-02 初始模板/多语言→P5，保留 locale 占位（C4）；W-OPEN-03 润色默认 API、本地 0.5B 仅实验、默认关闭（C5）；W-OPEN-04 渲染预算为**输入侧选择性注入**，不是输出侧 Token 截断质量（B6）。

### 8.2 刻意检索（模式②，经闸门取未编织完整事实）
【已确认决议】模式②下，外部适配器经 `factual-record` 闸门（§4.4）取**未编织的完整事实**，解密入短暂上下文；与主观编织路径分离；仍受有限视角/预算约束，**不得全量注入**（WEAVER v2 §0.1）；访问审计无明文。模式①无此路径。

---

## 9. 🔴 隐私安全（C-OPEN-06 冻结级）

【已确认决议】ARCH-001 §4：隐私过滤层设计冻结是 P3 前置。TRUST-BOUNDARIES §6.2/§9；AI-DEVELOPMENT-RULES §7（结构化 logger 禁明文私人内容）。
【已确认决议】四层：
1. **出境前脱敏**（在外部适配器 LLM 出境侧）：确定性规则过滤密码/银行卡/密钥/PII（正则＋模式，非模型判定）；脱敏在途内存，不落盘。
2. **不得引入内容派生的持久元数据**（C-OPEN-06）：脱敏命中只记**计数**（结构化日志），**禁**存命中片段/原文哈希/指纹/长度入长期库；Daemon 禁主观日志（A4）。
3. **API key 管理**：LLM key 在外部适配器侧，POSIX 0600／Windows dataDir ACL；**不进日志、不进 argv、不入 Daemon**（Daemon 无出境）。
4. **日志禁主观＋最小出境**：Daemon 与适配器均禁主观内容入日志/trace/dump/错误体；出境只送当前刺激＋必要激活片段，不送全量历史/无关人格；供应商留存按 README"已知限制"披露。
【已确认决议】脱敏在**外部适配器出境前**完成；确定性正则/模式覆盖凭据＋金融标识＋常见 PII；命中只记计数；规则集由 **Owner 后续迭代**；脱敏层归外部适配器，不进 Daemon（A4）。

---

## 10. 未决逐项处置（含编号映射）

### 10.1 编号映射（§2.2 已统一以 v2 为准）
| 语义 | 任务书/ARCH-001 编号 | CONSOLIDATION v2 编号 |
| :--- | :--- | :--- |
| 隐私过滤层（冻结级） | C-OPEN-03 | C-OPEN-06 |
| TTL 核实/微批次窗口 | — | C-OPEN-03 |
| 加密/密钥接口 | C-OPEN-01（部分） | C-OPEN-01 |
| kind/relation 注册 | C-OPEN-02（部分） | C-OPEN-02 |

### 10.2 W-OPEN-01..05（WEAVER v2）
| 编号 | 问题 | 处置 |
| :--- | :--- | :--- |
| W-OPEN-01 | 解密接口与主观密钥归属；渲染明文生命周期 | 【已确认决议】Daemon 代持主观/完整事实密钥域＋闸门解密入一次性短暂内存；适配器不持钥（A3；§4.3/§5.3） |
| W-OPEN-02 | 初始关系模板＋多语言 | 【C档延后】P5 处理，保留 locale 占位（C4） |
| W-OPEN-03 | 润色档位/本地 0.5B | 【C档延后】默认 API 润色；本地 0.5B 仅实验、默认关闭（C5） |
| W-OPEN-04 | 渲染预算 vs PLAN §9 边界 | 【已确认决议】输入侧选择性注入预算；非输出侧 Token 截断质量（B6） |
| W-OPEN-05 | 活跃集节点上限 | 【已确认决议】≤20 可配；P4 校准（C2） |

### 10.3 C-OPEN（v2 编号）
| 编号 | 问题 | 处置 |
| :--- | :--- | :--- |
| C-OPEN-01 | 加密/密钥接口（P3 前置） | 【已确认决议】Daemon 代持两域；Archive 独立；外部适配器不持钥（A3） |
| C-OPEN-02 | 初始 kind/relation 注册清单 | 【已确认决议】开放注册表种子：kind Experience/Person/Concept/Emotion/Event；relation Episodic/Semantic/Emotional/Causal/Temporal/CoOccurrence；未注册提交期拒绝（B2） |
| C-OPEN-03 | TTL 默认/窗口定量 | 【已确认决议】窗口 `min(30s, TTL/2)` 动态（C3）；TTL 默认 60s |
| C-OPEN-04 | eventId 溯源幂等机制 | 【已确认决议】`memory_nodes.source_event_id`；批内去重/复合键，非全局唯一（B4） |
| C-OPEN-05 | FTS 三方案定案＋向量遗忘/嵌入反推 | 【已确认决议】A 为主 B 为辅＋内存易失向量为基准前硬约束（C1） |
| C-OPEN-06 | 敏感过滤（＝任务书 C-OPEN-03） | 【已确认决议】外部适配器出境前确定性脱敏；规则集 Owner 后续迭代（A4） |
| C-OPEN-07 | 睡眠巩固任务拆分/runtime 编排 | 【已确认决议】runtime 编排；sleep-dream 与 memory-dynamics 互不在彼此依赖表，接口经契约（B7） |
| C-OPEN-08 | 新旧节点实体对齐 | 【已确认决议】延后（仅经渲染视图注入，D7） |
| C-OPEN-09 | v1 是否缺 §6 | 【C档延后】Owner 本地核对项（C7）；不阻塞 P3 冻结 |

---

## 11. 分批 E1…En＋验收门槛＋证据口径

【已确认决议】批次（每批须 Owner 逐批授权；共享核心文件先方案后实现后审查，AI-DEVELOPMENT-RULES §5/§6）：

| 批 | 范围 | 验收门槛 | 证据口径 |
| :--- | :--- | :--- | :--- |
| E0 | 本设计冻结 | A/B/C 裁决已采纳；Owner 设计冻结；签署表留空 | 本冻结版＋Owner 裁决记录 |
| E1 | contracts：记忆/事实/提案/闸门/渲染 Schema＋kind/relation 注册＋ID 前缀 | Schema 正反 fixtures；注册表校验 | contracts 测试（真实，非 mock） |
| E2 | persistence：0007–0009 Migration＋密钥指针接口＋仓储 | 空库重放＋旧库升级＋回滚说明；secure_delete/wal_checkpoint | 真实 SQLite 集成测试 |
| E3 | memory-graph：CRUD/查询/索引抽象/来源分组＋解密接口 | 密文落盘；FTS 按定案；片段级遗忘 | 真实 SQLite；金丝雀 |
| E4 | factual-record＋security_mode＋切换＋闸门 | 模式①拒绝；②告知＋审计；边界无泄漏 | **模式① P0 守护测试**；跨模式泄漏测试 |
| E5 | 编码管线（提交器侧）＋微批次＋One-Shot＋幂等 | 同 eventId 幂等；TTL 到期 expired；Schema 负例 | 真实 E2E；H13 迟到丢弃 |
| E6 | activation 数值引擎＋只读记忆 API | 子图上限；Hub 抑制；不写盘 | 真实 SQLite；性能基准 |
| E7 | memory-dynamics：巩固/衰退/真实遗忘事务 | 遗忘后金丝雀命中=0；epoch/墓碑；密钥销毁 | **金丝雀恢复测试**（库＋-wal＋索引＋缓存＋备份恢复） |
| E8 | 外部适配器集成＋隐私过滤＋刻意检索契约 | 出境脱敏；日志禁主观；capability 门控 | **真实 E2E**；隐私过滤验证；**金丝雀按模式** |

【已确认决议】证据口径（AI-DEVELOPMENT-RULES §8）：权威写入用真实 SQLite 不用 mock；边界安全测试须能在旧实现上失败；遗忘用金丝雀恢复测试；外部动作幂等重放=0；**"能跑通"不算验收**。
【已确认决议】P3 整批验收对齐 PLAN §7 P3 通过标准＋H03/H05/H12/H13/H16/H17；模式① P0 守护与隐私过滤为**否决项**。

> **后续增补 · E7 拆分与验收口径（2026-12-24；Owner D2）**：E7 按建议拆分为 **E7A**（遗忘事务、墓碑、密钥失效、epoch、缓存失效、WAL 处置）、**E7B**（`contentEpoch` 内容替换栅栏）、**E7C**（睡眠巩固/衰退事务与调度契约）。**单批通过不等于整个 P3 E7 完成。** 截至本增补：E7A/E7B 仅有代码合并记录，缺少独立验收记录，且存在安全阻塞项（Event 重放复活风险、keyId 共享销毁风险，详见 `docs/SH-013-E7-PLAN.md` §10）；不得宣称 E7A/E7B 已完整验收。E7C 规格未冻结、未实现、未验收。E7 计划书原始方案稿 v0.1 及其历史“待审查/待核准”状态保留不改，实施状态以 E7 计划书 §10 增补记录为准。

---

## 12. 已确认决议汇总＋延后项＋非目标＋停止条件

### 12.1 已确认决议与 C 档延后项

**已确认（A/B/C）**：

1. §2.1 激活归属：数值扩散引擎留内核 `activation`；认知策略归外部适配器（调和采纳）。
2. §2.2 编号：统一以 CONSOLIDATION v2 C-OPEN-01..09 为准；隐私＝C-OPEN-06，TTL＝C-OPEN-03。
3. §2.3 认知/LLM 落位：外部适配器仅 HTTP/WS＋contracts/adapter-sdk；只读记忆 API 为 HTTP 请求/响应；scope＝memory:read/memory:propose/factual:gate；在途明文 `x-ephemeral`。
4. §3.1 ID 前缀：mem/edg/frg，26 字符 Crockford Base32。
5. §3.4 FTS：A 为主、B 为辅＋内存易失向量（C1 基准前硬约束）。
6. §4.1 factual_records：增 source_event_id（可空）＋ciphertext_sha256；不增 byte_len。
7. §4.3/§5.3 密钥：Daemon 代持主观＋完整事实两域＋闸门解密；Archive 密钥 exclusively Archive Writer；适配器不持钥（A3）。
8. §5.1 ①→② 默认自此新记；追溯仅管理 API 用户命令＋显式窗口＋用户源＋同提交器校验＋AEAD（B5）。
9. §6.3 子图 ≤20 可配，P4 校准（C2）；§7.2 窗口 `min(30s, TTL/2)` 动态（C3）。
10. §7.4 幂等：`memory_nodes.source_event_id`；批内去重/复合键，非全局唯一（B4）。
11. §8.1 模板/多语言 P5（C4）；润色默认 API、本地 0.5B 实验、默认关（C5）；渲染预算＝输入侧选择性注入（B6）。
12. §9 脱敏：外部适配器出境前确定性正则/模式；命中只计数；规则集 Owner 后续迭代（A4）。

**C 档延后项（不阻塞 P3 冻结）**：W-OPEN-02 模板/多语言→P5；W-OPEN-03 润色实验；C-OPEN-09 v1 §6 由 Owner 本地核对（C7）。



### 12.2 非目标
- 不做 P5 完整认知循环/编织渲染实现（P3 只定契约）。
- 不做 P4 持续多焦点联想策略（P3 只给数值引擎基础）。
- 不做梦境本体（P7）、Archive/Action 启用（P8）、生产托管。
- 不引入 Postgres/Neo4j/Redis/ORM（技术栈锁定）。
- 不把主观记忆自动转为"完整事实"；不从 Archive 反读正文。
- 不在本次冻结中建表/写 Migration/实现读取接口；实施须 E1…E8 逐批授权。

### 12.3 停止条件
- 与已签 ADR／本冻结版冲突→停，上报 Owner。
- 需 Owner 新裁决（超出本冻结的隐私规则迭代、模型选型、模式切换细节等）→停，列 Owner 未决项。
- 需改代码才能验证→停（本 E0 只读设计，不写实现）。
- 实施前须 Owner 对 E1…E8 逐批授权；本冻结不授权实施。

---
*本稿为 E0 只读设计**冻结版**，不是实施授权。A/B/C 裁决已采纳；实施须 E1…E8 逐批 Owner 授权。与冻结文档冲突处以冻结文档为准并上报。*

---

## 13. Owner 签署

| 角色 | 姓名 | 结论 | 日期 |
|---|---|---|---|
| Owner | wblnn | 通过（授权 DSH 代签） | 2026-12-20 |
| 验收人 |  |  |  |

**Owner 已于 2026-12-20 授权 DSH 代签，实施逐批授权生效。**
