# SH-013 E5 实施方案（编码提交器侧 · 微批次 · One-Shot · 幂等）

| 字段 | 内容 |
| --- | --- |
| 文档 | docs/SH-013-E5-PLAN.md |
| 状态 | **方案稿（待 Owner 核准 DP2–DP7 与附加确认项；不构成实施授权）** |
| 阶段 | P3 记忆网络 · E5（Daemon 侧记忆编码提交器、微批次调度、TTL、幂等、重试降级、提案路由、门禁） |
| 基线 | 撰写时 main HEAD `3a278ef24cd8c53d338097bfb3032194d4266b34`（post-E4，PR #32 已合并）；PR #33（Gitee Go CI）与 #34（docs sync）当时仍 open 未合并。实施基线由 Owner 授权时另行钉死 |
| 依据 | SH-013 E5 任务书（草案 v1）＋ **DP1 裁决（Owner 2026-12-22：A）**；`docs/P3-MEMORY-PLAN.md`（E0 FROZEN）§5.3/§5.4/§7/§11 E5 行；`DATA-MODEL.md` §3.1/§4/§6/§7；`RUNTIME-LIFECYCLE.md` §7.1/§7.5/§9；`TRUST-BOUNDARIES.md` §6/§9/§10；`MODULES.md` §3；E1–E4 已合并输出 |
| 起草 | DSH（方案阶段） |

> 本稿只做方案设计：**未写实现代码、未新建实现分支、未改任何源码、未新增/修改 migration、未改 contracts**。
> DP1 已由 Owner 裁决解除硬前置；**DP2–DP7 与 §0.1 附加确认项仍须 Owner 裁决并另行授权实现后才可开工**。裁决前不预设实现结论。
> 效力顺序：P3-MEMORY-PLAN（FROZEN）＞已签 ADR＞任务书；发现冲突一律停手上报（规则 §10）。

---

## 0. 基线与已核实现状（事实）

以下均来自基线 `3a278ef` 的仓库现状（只读核实）：

1. **E1 contracts 已有**（不可改）：
   - `memoryEncodeProposalSchema`（`soul.memory.encode.proposal.v1`，`additionalProperties:false`）已固定：`personaId / sourceEventId / baseVersion / baseEpoch / nodes[] / edges[]`；节点草稿字段仅 `tempId/kind/text?/sourceImpression?/emotionJson?/subjectiveTime?/vividness?/accessibility?/stability?/salience?/subjectiveConfidence?`；边草稿仅 `tempId/fromTempId/toTempId/relation/weight?/confidence?`。系统字段（`nodeId`/`lifecycle`/`contentEpoch`/`stateVersion`/`sourceGroup`/`causalRootId`/`payloadEnc` 等）不在 Schema 中，提交将因 `additionalProperties:false` 被拒。
   - `ERROR_CODES` 已含 `memory_kind_unregistered`(400)、`memory_relation_unregistered`(400)、`memory_proposal_stale`(409)，以及既有 `auth_failed/schema_invalid/rate_limited/untrusted_source/internal_error`。
   - `MEMORY_KIND_SEEDS`（Experience/Person/Concept/Emotion/Event）与 `MEMORY_RELATION_SEEDS`（Episodic/Semantic/Emotional/Causal/Temporal/CoOccurrence）与 `isRegisteredMemoryKind/Relation` 已存在；注释明确"成员校验是提交期职责"。
   - `CAPABILITY_SCOPES` 已含 `memory:propose`；`MEMORY_TEMP_ID_PATTERN`、`EVENT_ID_PATTERN`、`mem_/edg_/frg_` 正则已定。
   - **没有** memory encode 提交响应 schema（contracts README 未定义）；**没有** `text` 字段 `maxLength`；**没有**额外预算错误码。
2. **E2 persistence 已有**：`0007–0011`（含 `0008_memory_graph.sql`、`0009_factual_records.sql`、`0010_security_mode_audits.sql`、`0011_adapter_registry_scopes.sql`）；memory 节点/片段/边/激活仓储、密钥指针接口、`withWrite/withRead`。
   - `withWrite` 为 `BEGIN IMMEDIATE`＋同步回调＋**嵌套写拒绝**（`nested_write`），每个仓储方法各自开启短事务。
   - `memory_nodes` 有 `source_event_id` 但**无索引**；`ux_fragments_node_ordinal(node_id, ordinal)` 唯一；`memory_edges` 不校验同 persona 端点（注释写归 E5）。
   - `tasks` 仓储已有 `insertQueuedTask/claimNext/completeTask/failTask/recoverRunningTask/setTaskState/list*/nextDueAt`；**没有**修改 `scheduled_at`/`priority` 的接口；`payload_json` 仅允许 `eventId/threadId` 引用。任务 `claimNext` 只在 `state='queued' AND scheduled_at<=now AND persona RUNNING` 时领取，`ORDER BY priority DESC, scheduled_at IS NULL, scheduled_at, id`。
   - `events` 仓储有 `commitP1Envelope/expireActive/expireIfActive/rejectIfActive` 等；**没有**写 `attention_outcome` 的方法（Ingress 提交后该列恒为 NULL）。
   - 通知 Outbox `event_status_notifications` 只由 Persistence 的 Event 写事务追加（`appendEventStatusNotification`，要求 Event 已处于终态/新状态）；**没有** memory 域通知类型/表/契约。
   - `sessions` 仓储有 `close(...)`；但当前 runtime/daemon **没有**调用会话关闭的生产路径。
3. **E3 memory-graph 已有**：AES-256-GCM（AAD 绑定 `subjective` 域/persona/entity/entityId/field）、内存 `KeyProvider`（`resolveKey/invalidate/invalidateDomain/injectKey/destroyAll`）、`createMemoryGraphService`（节点/片段/边读写、片段级遗忘原语、临时词法索引）；每个写方法走 E2 仓储各自短事务。README 明确：约定每节点/片段独立 `subjective:` 指针；若共享 keyId 由 E5 密钥供给保证唯一；`updateNode` 替换正文不自动 bump `contentEpoch`（`OPEN-SH013-E3-01` 归 E5）。
4. **E4 已有**：`factual-record` 独立包、`createEmptyKeyProvider()`（默认空 provider，失败关闭）、Daemon `POST /v1/factual/gate` 能力闸门模式（per-adapter capability、scope `factual:gate` 绑定单 persona、per-capability 限流、contracts 固定错误码面、豁免管理 Bearer）、`adapter_registry.scopes_json`（0011）与管理端签发。Daemon 装配已注入 `KeyProvider`（默认空 provider；测试经 `injectKey`）。
5. **runtime 现状**：`createScheduler`（进程内任务调度，Handler Map 在 Daemon 装配处为空、不可运行时注册；固定 `maxAttempts`/`retryBackoffMs` 重试；无 TTL 感知；handler 不 settle 时 `stop()` 等待）；`createStimulusIngress`（P1 入站；正文仅在进程内 TTL 缓冲；TTL 到期写 `expired(ttl_expired)`；队列满写 `expired(queue_overflow)`；`close()` 清缓冲）；`allocateMemoryNodeId/EdgeId/FragmentId` 已存在；runtime 已依赖 `ajv@^8.20.0`（运行依赖）。
6. **attention / perception 包不存在**（`packages/` 下无目录）；`attention_outcome` 当前没有生产写入路径。
7. **Daemon 配置**：`ingressBufferTtlMs` 最小 1、最大 86_400_000、**fallback 300_000（300s）**；`taskRetryBackoffMs` 无默认必填；已有 per-capability 限流工厂（stimulus / factual gate 各自独立配置）；尚未有 memory encode 相关配置项。
8. **流程/分支现状**：PR #33/#34 open；分支命名要求 `feature/sh013-e5-encode`；禁 push main / auto-merge。

### 0.1 现状差口与授权缺口（必须显式上报，不自行扩围）

| 编号 | 事实 | 影响 | 本稿处理建议 |
| --- | --- | --- | --- |
| **S1** | **原子批提交通道缺失**：E2/E3 每个仓储/服务方法各自 `withWrite`，嵌套写被拒；提交器需要"节点＋片段＋边"整批原子提交（Schema/校验失败或任一约束失败不得部分写入） | D1 短事务原子提交 | 见 §4.6 选项 P-A/P-B；**若选 P-B 需 Owner 窄批扩大允许修改文件到 `packages/persistence/src/**`**；若坚持现允许清单，只能 P-A（在 `memory-graph` 加密写入口内用 `withWrite` 直接 prepared statements 写 memory 表） |
| **S2** | `attention_outcome` 无仓储写入方法 | D7 门禁需要真实写入路径 | DP2 若选最小门禁，见 §6 DP2：需 `persistence` 增条件写方法（并入 S1 窄批）或在 runtime 以现有仓储不可达；不得以直改测试库冒充真实路径 |
| **S3** | **Outbox 载体缺口**：ADR-002 Outbox 仅有 `event_status_notifications`，要求 Event 行状态写入；memory 提交无事件状态语义可挂；无 memory 通知契约/表 | D1"提交后 Outbox 通知" | 选项 O-A（推荐，不扩围）：E5 提交后仅做进程内 post-commit 回调/结构化日志（元数据），**如实写"未新增持久 Outbox 通知，归后续契约/迁移批"**；O-B：另立 contracts/migration 批新增 memory 通知（超出 E5 红线，需 Owner 明确改派） |
| **S4** | **主观密钥供给未定**：E4 只交付注入式 provider；E3 约定每记录独立指针；生产默认空 provider；无密钥持久化 | D1 "AEAD 加密"落点 | 见 §4.4 选项 K-A（推荐）：E5 在提交时用 `node:crypto` 生成每节点/片段独立 32 字节内容密钥、`injectKey` 注入进程内 provider、指针持久化；**重启后密钥不持久→已写密文不可解，持久密钥托管归 E7/Daemon**；必须如实声明；若 Owner 要求 E5 不做密钥生成，则需先由 E7/Daemon 供钥，E5 仅校验/加密失败关闭 |
| **S5** | **派生索引刷新无落点**：P3 §3.4 定案 A（无常驻明文 FTS/向量）；0008 未建 `memory_fts` | D1"派生索引刷新" | E5 明确写"派生索引刷新步骤为显式 no-op（不写任何常驻索引/明文）；节点 `contentEpoch = persona.epoch`；索引/检索实现归 E6" |
| **S6** | **会话关闭无生产入口**：`sessions.close` 仓储存在，但 runtime/daemon 无调用路径；Ingress 的 TTL 缓冲当前不感知会话关闭 | D2"会话关闭即清" | 选项 C-A（推荐）：`perception` 提供 `clearSession(personaId, sessionId)` 清理暂存/取消待派发编码任务，Ingress 新增可选 `onSessionClosed` 钩子；由后续持有会话关闭的路径调用；E5 测试经真实服务入口验证；不新增 HTTP 路由；当前没有自动关闭路径一事如实写入限制 |
| **S7** | **TTL 默认口径不一致**：P3 §7.2 写"TTL 默认 60s"；Daemon `ingressBufferTtlMs` fallback 为 300s | 微批次窗口 `min(30s, TTL/2)` 与验收 | 建议 E5 以实际配置的 `bufferTtlMs` 计算窗口，不硬编码 TTL；是否把 Daemon fallback 调成 60s 属共享配置变更，请 Owner 在 DP4 一并裁定（本稿不擅改） |
| **S8** | 提交响应契约缺失 | D6 路由响应 | 路由返回 daemon 本地最小 JSON（如 `{status, sourceEventId, nodeIds?, edgeIds?}`，**不回显正文**，错误按 contracts 固定码/文案）；不改 contracts；是否需契约另立批 |
| **S9** | 任务无 `scheduled_at` 改期/合并接口 | D2 短窗合并 | 见 DP4：以"按窗口入队 + Scheduler 批量领取扩展"实现合并，或仅延迟派发不合并；不新增私有队列 |

> 结论：**S1/S2/S3/S4/S6** 是必须先由 Owner 拍板的落地前置，其中 **S1/S2 涉及是否窄批扩大 `packages/persistence/src` 允许修改范围**；不拍板则 E5 的部分验收项无法真实落地（不得用 mock 或测试直改库冒充）。

---

## 1. 目标、范围与边界

### 1.1 E5 交付（获授权后实现）

- **D1 提交器**（`packages/runtime` 内，符合 MODULES"runtime：提案提交入口"）：
  - 接收 `memory.encode` 提案（经 Daemon HTTP 路由，事务外）；
  - ajv 严格校验 `memoryEncodeProposalSchema`（`strict`/`additionalProperties:false`），失败**拒绝整批、无部分写入**；
  - R2 链：权限/单 persona 绑定 → persona 存在与 `baseVersion/baseEpoch` → 未注册 kind/relation → event 归属/状态/TTL/attention 门禁 → 批结构（tempId 唯一、边引用存在）→ 字节预算；
  - 临时 ID 换发正式 ID（`mem_/edg_/frg_`，复用 runtime 分配器）；
  - AEAD 加密（复用 memory-graph 原语/KeyProvider；事务外）；
  - 批内幂等（同 `sourceEventId` 不产生重复节点；禁内容哈希/指纹）；
  - 短事务提交（单写入者、事务内禁 IO/模型/网络）；
  - 派生索引刷新（按 S5 明确为 no-op，不建常驻明文索引）；
  - 提交后通知（按 S3 裁决：O-A 进程内回调/日志，不冒充持久 Outbox）。
- **D2 微批次**：经 `tasks.kind='stimulus.encode'`＋`scheduled_at/priority` 短窗合并；窗口 `min(30s, TTL/2)`，动态计算，**严格 < TTL**；会话关闭即清；非私有队列（只用 `tasks` 表与 Scheduler）。
- **D3 TTL/溢出**：TTL 到期未编码 → 事件 `expired(ttl_expired)`（沿用 Ingress 真实路径），编码任务/迟到提案不再产生写入；队列溢出 → `expired(queue_overflow)`（沿用）；不旁路留存原文。
- **D4 幂等**：`memory_nodes.source_event_id` 溯源；批内去重/复合键；非全局唯一；禁内容哈希/内容长度指纹/关键词幂等。
- **D5 重试/降级**：外部适配器模型失败/超时（由提交器等待窗口感知）→ 编码任务 `failed`/Scheduler 有界重试，可重试性受 TTL 约束（缓冲失效即 `expired`）；编码失败不阻塞事件管线（事件保持 `accepted` 不被回滚）；通知失败走既有 ADR-002 DLQ/retention（仅复用既有 Event 通知设施时）；禁 mock 冒充真实编码。
- **D6 提案路由**：Daemon `POST /v1/memory/propose`（capability `memory:propose`＋单 persona 绑定＋per-capability 限流；contracts 固定错误面）；适配器 `models.propose` 在外部适配器、事务外。
- **D7 门禁**（DP2 裁决范围）：`attentionOutcome ∈ {partially_aware, fully_aware, forced_control}` 才进编码；encode 任务由 perception 创建。
- **D8**：各包 README＋`tools/consumer-check`＋真实 E2E（真实 SQLite；真实 Daemon HTTP；真实适配器客户端调用 propose）。

### 1.2 明确不做（防扩围）

- 激活引擎/只读记忆 API（E6）；遗忘事务/墓碑/epoch 提升/wal_checkpoint 编排/金丝雀恢复（E7）；隐私过滤/出境脱敏/刻意检索/完整外部适配器集成（E8）。
- 不改 `packages/contracts/**`（E1 冻结）；不改 `packages/persistence/migrations/**`（0001–0011 一字不改）；不新增 migration/index（DP3 若需索引 → 停手上报）；不改 `docs/architecture/**`、`adr/**`、`P3-MEMORY-PLAN.md`、`reviews/**`；不改根工具链/依赖/CI；不新增第三方运行时依赖（ajv 已在 runtime 依赖中）。
- 不改 E2/E3/E4 既有行为（E3 既有测试必须零修改全绿；E4 factual 路径不受影响）。
- 不实现完整 attention 认知算法（仅 DP2 核准的最小门禁/判定）；不实现 perception 的完整内容规范化语义（仅编码判定/TTL 衔接/任务创建）。
- 不持久化原文：提案正文只在 HTTP 请求内存与加密前的短暂缓冲；不进日志、错误体、`tasks.payload_json`、`events.summary`、checkpoint。
- 不实现生产密钥文件/包裹/轮换/备份隔离（E7/Daemon）；不承诺重启后密文可解（见 S4）。

### 1.3 状态口径（诚实）

- 只有 Owner 核准方案并另行授权实现、通过独立审查与验收后，才可写"E5 编码提交器已落地"。
- 即使实现完成，也**不得**写"认知循环/记忆功能/遗忘已完成"；README 只写"编码提交器（提交器侧）已落地"及明确限制（无生产密钥托管、无持久 Outbox、无 E6 只读 API 等）。

---

## 2. DP1 裁决落地：认知适配器即提交人

**Owner 裁决（2026-12-22）：A — 认知适配器即提交人。** 本稿据此设计：

- 认知适配器使用**自身投递/持有的刺激正文**生成 `memory.encode` 提案，经 `POST /v1/memory/propose` 提交。**不新增 Daemon 正文读取契约**，`packages/contracts/**` 保持冻结。
- 提交器做 Schema / R2（权限/persona/kind/relation）/版本/epoch/事件 TTL/attention 门禁校验，但**不做正文内容核对**：不计算内容哈希/指纹，不比对提案 `text` 与事件原文；正文以适配器副本为准（与既有"去重只保证同一事件、不保证同一段正文"限制一致）。
- 提案须在事件 TTL 内到达；TTL 到期事件 `expired(ttl_expired)`，迟到提案丢弃（H13：`memory_proposal_stale` 409，无写入）。
- **适配器拓扑**：
  - **同一进程（stimulus＋认知适配器合一）**：适配器在调用 `POST /v1/stimuli` 后，于自身内存按 TTL 持有正文副本并生成提案；不落盘、不进日志、TTL 到期即丢。E5 真实 E2E 测试用此拓扑。
  - **分离部署**：刺激由 stimulus 适配器投递，正文由 stimulus 适配器**带外**传给认知适配器（adapter→adapter，不经 Daemon、不新增 Daemon 读取面）；两段各自持有独立 capability（stimulus capability 与绑定同一 `personaId` 的 `memory:propose` capability）。带外通道的传输/安全实现属外部适配器部署（E8），E5 只固定接口边界与不变量：Daemon 不提供正文读取端点、不代持适配器副本。
  - 无论哪种拓扑，Daemon 只在 `POST /v1/memory/propose` 接收提案并校验/加密/落库。

---

## 3. 模块与依赖设计

### 3.1 落点概述（符合 MODULES §3）

| 模块 | E5 改动 | 说明 |
| --- | --- | --- |
| `packages/runtime` | 新增提交器/校验/幂等/微批次编排/encode 任务 handler/与 perception 衔接 | MODULES 定位 runtime 为"提案提交入口"；runtime 已依赖 contracts/persistence/attention/perception/memory-graph；ajv 已是 runtime 运行依赖 |
| `packages/memory-graph` | 仅增补"编码批次加密写入口"（原子写 nodes/fragments/edges，按 S1 选项），不改 E3 既有服务行为 | 复用 AEAD/KeyProvider/EphemeralText 与校验口径 |
| `packages/perception` | 新建最小包（仅 DP2 核准时）：编码判定、微批次窗口任务创建、TTL 衔接、会话关闭清理 | 依赖 `contracts`（MODULES 允许）；如不建包则 stub 放 runtime |
| `packages/attention` | 新建最小包（仅 DP2 核准时）：前注意门禁判定（仅信封非内容元数据＋策略），不实现完整注意机制 | 依赖 `contracts`；不接触正文 |
| `apps/soul-daemon` | 路由 `POST /v1/memory/propose`、server 豁免管理 Bearer、装配提交器/Handler Map/config、限流 | 只做传输与授权装配，业务下沉 packages |
| `tools/consumer-check` | 新包/新路由消费冒烟与类型负例 | 真实 SQLite 冒烟，禁 mock 权威路径 |

### 3.2 提交器内部结构（草案，`packages/runtime/src/memory/`）

```text
packages/runtime/src/memory/
  proposal-validator.ts    # ajv 严格编译/校验 + 结构完整性/注册表/预算检查（纯函数）
  submitter.ts             # 提交流程编排：R2 → ID 换发 → 加密 → 原子批提交 → 通知
  idempotency.ts           # sourceEventId 批级去重规则（禁内容哈希）
  micro-batch.ts           # 窗口计算 min(30s, TTL/2)、任务入队/取消
  encode-task.ts           # stimulus.encode handler：TTL/门禁/等待提案/超时重试
  keys.ts                  # 主观内容密钥生成/注入封装（若 S4 选 K-A）
  errors.ts                # 提交器内部错误码 → contracts/daemon 固定错误映射
  types.ts                 # 提交输入/结果/端口类型（不导出 Store/DB）
```

- 不导出内部仓储、`Store`、`DatabaseSync`、明文缓存；提交器只持有窄接口（`KeyProvider`、被注入的 `Store` 写入端口、Scheduler 端口）。
- 零新增第三方运行时依赖；加密全部经 `memory-graph` 公开原语；schema 校验用 runtime 已有 ajv。
- **事务外**完成：ajv 校验、R2 查询（persona/event/registry/幂等预查）、ID 分配、密钥生成/注入、AEAD 加密、字节预算检查；**短事务内**仅做最终守卫复核＋INSERT（见 §4.6）。
- 全文不写入任何日志字段；只记录 `eventId/personaId/nodeCount/edgeCount/errorCode/latencyMs` 等元数据。

---

## 4. D1 提交器设计

### 4.1 请求与校验顺序（失败即整批拒绝，无部分写入）

`POST /v1/memory/propose` 请求体即 contracts `memoryEncodeProposalSchema`（顶层封闭）。校验在事务外按固定顺序执行：

1. **路由层认证/限流**：capability 鉴权 → `memory:propose` scope＋单 persona 绑定 → per-capability 限流（见 §7）。
2. **ajv 严格校验**：`new Ajv({ allErrors: false, strict: true, allowUnionTypes: false }).compile(memoryEncodeProposalSchema)`；启用 `x-ephemeral` 关键字忽略钩子（仅语义标记，不改变校验）；任何 schema 错误（含系统侧字段、未知字段、类型/范围/pattern 不符）→ `schema_invalid`（400），整批拒绝。
3. **注册表校验**：每个节点 `kind` 必须 `isRegisteredMemoryKind(kind, seeds)` → 否则 `memory_kind_unregistered`（400）；每条边 `relation` 必须 `isRegisteredMemoryRelation(relation, seeds)` → 否则 `memory_relation_unregistered`（400）。注册表为显式传入的开放列表（种子集合可配置扩展但不改契约）。
4. **persona 绑定**：`proposal.personaId` 必须等于 capability 绑定的唯一 `personaId`；否则 `untrusted_source`（403，见 §7 说明）。persona 必须存在且可运行状态要求（按提交语义不强制 RUNNING？见 §5 DP7）。
5. **批结构**：节点 `tempId` 批内唯一；边 `tempId` 批内唯一且不与节点冲突；`fromTempId/toTempId` 必须引用本批节点；不允许自环？允许同节点连边（需 Owner 默认；建议拒绝同端点边以免退化）；`edges` 不得引用未定义 tempId → 否则整批 `schema_invalid`（400，固定文案）。`nodes`/`edges` 允许为空数组（0 节点 0 边视为无操作成功或按 stale？建议空批成功但无写入）。
6. **额度/预算（DP6）**：单片段/单批 UTF-8 字节预算；超限整批拒绝（错误映射见 DP6）。
7. **事件关联/TTL/门禁（H13/DP7 防御纵深）**：
   - `events.getById({personaId, id: sourceEventId})` 必须存在且属于该 persona；缺失/跨 persona 统一按 stale/拒绝（不探测他人事件）；
   - 事件 `status` 必须允许编码（`accepted`；若已 `expired/rejected` → `memory_proposal_stale` 409；`noticed/understood` 等按 DP7 定义）；事件 `archive_state='none'`（P1）；`receivedAt + bufferTtlMs > now` 且缓冲仍存在（若缓冲已丢/已到期 → stale）；注意：**正文不在 Daemon 校验范围**（DP1 A），仅校验事件存在且在 TTL 内；
   - `attentionOutcome` 门禁（D7）：必须 ∈ `{partially_aware, fully_aware, forced_control}`；否则拒绝（`memory_proposal_stale` 或按 DP2 确定的错误码，建议 stale 409 归入"当前状态不接受提案"）。
8. **版本/纪元（DP7）**：读取 `personas.getById`：要求 `proposal.baseVersion === persona.version` 且 `proposal.baseEpoch === persona.epoch`；`<` 或 `>` 均视为 stale → `memory_proposal_stale`（409），**丢弃不覆盖**（H13）。事务内再次复核（见 §4.6）。
9. **幂等预查（D4）**：按批级复合键检查；命中则返回幂等成功（不新建任何节点/边），不视为错误（若 Owner 要求 409 请裁决，建议幂等 200/成功）。

> 校验失败不进入加密与事务；任何一步失败都不会产生节点/片段/边行。

### 4.2 临时 ID 换发正式 ID

- 节点：`allocateMemoryNodeId`（`mem_`）；边：`allocateMemoryEdgeId`（`edg_`）；片段：`allocateMemoryFragmentId`（`frg_`）。均使用 runtime 既有分配器（注入时钟/randomBytes，测试可确定性；生产用 `crypto.randomBytes`）。
- 在事务外建立 `tempId → 正式 nodeId/edgeId` 映射；碰撞按既有分配器重试预算；分配后若后续步骤失败，这些 ID 不落库、不复用。
- 片段：每个带 `text` 的草稿节点创建 1 个片段（`ordinal=0`，`frg_`）；`text` 缺失/空字符串仍可按需建片段（空字符串是合法密文内容）——建议：`text` 为 `undefined` 不建片段，`text === ''` 建 1 个空密文片段（与 E3 语义一致，待评审确认）。
- 边端点由 `fromTempId/toTempId` 映射为正式节点 ID；边的 `srcId/dstId` 必须同 persona 且在本批映射内（E2 仓储注释明确同 persona 端点由 E5 负责）。

### 4.3 字段映射与默认值（模型不得提供系统字段）

- **节点**：
  - `id`＝正式 `mem_*`；`personaId`＝提案；`sourceEventId`＝提案 `sourceEventId`；`kind`＝提案；`lifecycle='ACTIVE'`；`stateVersion=0`；`contentEpoch = persona.epoch`（当前纪元；E3 `OPEN-SH013-E3-01` 在本批仅对新建节点取当前 epoch，不涉及既有节点替换/递增）；`createdAt=updatedAt=now`（毫秒）。
  - `payloadEnc = null`、`keyId = null`（正文统一进片段，避免 node 与 fragment 双份正文/双密钥）。
  - `vividness/accessibility/stability/salience/subjectiveConfidence`：提案有值用值（Schema 已限 0..1），缺省用常量 `0.5`。
  - `sourceImpression/emotionJson/subjectiveTime`：提案有值用值，缺省 `null`；`sourceGroup=null`、`causalRootId=null`（系统侧字段不接受模型提供；`sourceGroup` 赋值策略属 E5/H16，若 Owner 要求用系统不透明 token 赋值另行裁决，默认不填）。
- **片段**：`nodeId`＝对应节点；`ordinal=0`；`contentEnc`＝AEAD 密文；`keyId`＝`subjective:` 指针。
- **边**：`id`＝正式 `edg_*`；`relation`＝提案；`weight`＝提案或 `0.5`；`confidence`＝提案或 `0.5`；`gain=1`、`decay=0.1`、`directional=true`、`originGroup=null`、`lastCoactivatedAt=null`、`stateVersion=0`（缺省常量为提交器常量，README/测试断言；Owner 可在核准时调整数值）。
- 所有数值/枚举在进事务前已由 Schema＋提交器校验；写入仍经 memory-graph/E2 的边界校验（纵深防御）。

### 4.4 AEAD 加密与密钥（S4，DP 另列）

- **选项 K-A（推荐，按当前 E3/E4 注入式口径）**：
  - 每个新建节点片段生成独立 32 字节随机内容密钥（`node:crypto.randomBytes(32)`，仅进程内存）；指针 `subjective:frg.<fragmentId>`（满足 `subjective:` 指针模式与长度 8–120；每片段唯一）。
  - 调用 `keyProvider.injectKey({personaId, domain:'subjective', keyPointer, key})` 注入进程内 provider（`KeyProvider` 需提供 `injectKey`；E4 的 `createEmptyKeyProvider()` 返回的 provider 具该方法）；随后经 memory-graph 加密原语以 AAD `soul.memory.aead.v1\nsubjective\n<personaId>\nfragment\n<fragmentId>\ncontent_enc` 加密，密文与指针随事务落库；密钥副本/明文 Buffer 在 `finally` 中 `fill(0)`。
  - **限制（必须写入 README/报告）**：密钥只存在进程内存，**重启后不可解**已写密文；持久密钥文件/包裹/轮换/销毁状态机归 E7/Daemon。测试在同一 provider 进程内做加密往返与金丝雀；不宣称"生产记忆持久可用"。
  - 失败关闭：若 provider 不支持 `injectKey` 或注入失败/指针冲突/墓碑命中 → 提交失败（固定错误，不写半成品）。
- **选项 K-B**：E5 不生成密钥，要求调用方预先注入每记录密钥；但正式 ID 在提交时才产生，调用方无法预知指针，除非改为稳定/共享指针（与 E3 每记录独立指针约定冲突）或先分配 ID（泄漏半成品映射）。不推荐。
- 加密在事务外完成；事务内只接收已构造的密文与指针。明文提案字符串仅存在于请求处理栈内，不缓存、不进日志/异常体/任务 payload；错误响应只回固定 code/message。

### 4.5 幂等（D4 / DP3）

- **复合键形态（建议 DP3-A）**：批级源事件键 `(persona_id, source_event_id)` 作**逻辑去重键**（不是全局唯一约束，不建唯一索引）：一个事件的一次编码=一个提案批次；若该 persona 下已存在任一 `memory_nodes` 行 `source_event_id = proposal.sourceEventId`，则视为该事件已编码：
  - 整批**幂等跳过**：不新建任何节点/片段/边，不修改既有行；返回幂等成功（含已有节点 ID 可选，不透出正文）；不报 `unique_conflict`、不产生重复节点。
  - 若提案与既有编码内容不同（新 tempId、不同节点数），仍按"同一事件只编码一次"跳过（DP1 A 不核对正文）；如 Owner 期望"允许重编码覆盖"需另立语义（H13/内容版本冲突），不在本稿推荐。
- **批内去重**：节点/边 `tempId` 批内重复 → 整批拒绝（Schema/结构校验）；同 `sourceEventId` 批内所有节点共享来源，不重复建节点（一次批次只落一份）。
- **禁止**：内容哈希/明文指纹/文本长度/关键词/embedding 作为幂等键；不得新增以内容派生的持久元数据。
- **索引（DP3）**：
  - 选项 DP3-A（推荐）：**不新增索引/migration**。查询走既有 `memoryNodes.listPageByPersona` 分页扫描（在事务外预查，事务内用批量写入口的 guarded SELECT 复核），复杂度 O(该 persona 节点数)；单机首期可接受，E6/E7 若做性能基准需要再经新 migration 加非唯一索引 `ix_nodes_persona_source_event(persona_id, source_event_id)`。
  - 选项 DP3-B：加非唯一索引 → 需新 migration（任务书禁止修改 migration 目录，且新增需 Owner 批准并改 expected-schema/测试），本批不推荐；若 Owner 认为扫描不可接受，请走另立 migration 授权并停手等批。
- **写入并发**：单写入者 `BEGIN IMMEDIATE` 内复核同 `(persona_id, source_event_id)` 不存在再 INSERT，防止并发两批重复；若事务内发现已存在→回滚/提交空操作并按幂等返回（不产生重复）。

### 4.6 短事务提交（S1 / 原子性）

- 需求：整批 nodes/fragments/edges 必须在**一个**短事务内原子提交，且在同一事务内复核：
  1. persona 仍存在、`version/baseVersion` 与 `epoch/baseEpoch` 仍一致（否则回滚，`memory_proposal_stale`，H13）；
  2. event 仍存在、同 persona、状态/TTL 允许（否则回滚 stale）；
  3. 幂等键 `(persona_id, source_event_id)` 仍无已存在节点（否则回滚为幂等空操作）；
  4. 插入全部节点→片段→边（顺序满足 FK：node 先于 fragment/edge）；任一约束失败整批回滚；
  5. 事务内**禁**模型/网络/文件 IO；加密/ID/密钥注入全部已在外层完成。
- **选项 P-B（推荐，需 Owner 窄批扩大允许文件）**：在 `packages/persistence/src` 增加一个 additive 批写仓储入口（如 `memoryNodes.insertEncodedBatch(...)` 或 `createMemoryWriteRepository`），在单个 `withWrite` 内完成上述守卫与 INSERT；不改 E2 既有方法/行为；需同步导出类型/测试/expected-schema（无新表/无新索引）。架构归属最清晰：SQL 留在 persistence。
- **选项 P-A（严格按现允许修改清单）**：不改 persistence/src，而在 `packages/memory-graph` 的"提交器加密写入口扩展"中以 `withWrite(store, tx => …)` 直接执行针对 memory 三表的 guarded SELECT/INSERT（SQL 进入 memory-graph；E3 既有方法不改）。代价：绕过 E2 仓储边界校验需在 memory-graph 侧复制同等校验；违背"SQLite 只经 persistence 仓储"的既有风格，需独立审查重点审查 SQL/参数化/同 persona 守卫。
- 不推荐把多个仓储调用简单串起来（各自事务，崩溃会部分写入，违反"Schema 负例拒绝整批/无部分写入"）。
- 提交后：
  - **派生索引刷新（S5）**：显式 no-op（不建/不写任何常驻 FTS 或明文索引；内存词法索引由 E6 按需构建）。
  - **Outbox 通知（S3）**：O-A 下在事务成功后触发进程内 post-commit 回调/元数据日志（失败不回滚已提交数据；不冒充持久 Outbox）；O-B 另立批。

### 4.7 结果返回（S8）

- 成功：`200 { status: 'committed' | 'duplicate' | 'noop_empty', sourceEventId, nodeIds: string[], edgeIds: string[], fragmentIds?: string[] }`（daemon 本地响应；不含正文、密文、密钥指针；不修改 contracts）。
- stale：`409 memory_proposal_stale`（固定文案）；未注册 kind/relation：`400 memory_kind_unregistered/memory_relation_unregistered`；schema/结构/预算：`400 schema_invalid`；未授权/绑定不符：`401 auth_failed`/`403 untrusted_source`；限流：`429 rate_limited`；内部失败：`500 internal_error`（固定文案，不泄漏异常/路径/正文）。
- 幂等重复返回 200（`status:'duplicate'`，可选返回既有 nodeIds）；不返回任何原文或内容派生值。

---

## 5. D2/D3 微批次、TTL、会话关闭与 D5 重试

### 5.1 微批次（非私有队列）

- 触发链路：刺激经 `POST /v1/stimuli` → Ingress 提交 `accepted` 并写 TTL 缓冲 → **perception 编码判定**（attention 门禁通过才创建编码任务）→ 在 `tasks` 插入 `kind='stimulus.encode'`、`channel='external'`、`payload_json={"eventId":...}`（只放引用，E2 `TaskPayloadRefs` 已强制）、`scheduled_at = min(now + windowMs, eventExpiresAt - 1)`、`priority` 由 salience/来源策略给出（至少 0）。
- 窗口：`windowMs = min(30_000, floor(ttlMs / 2))`（动态随该 source 的 `bufferTtlMs`；`ttlMs<=1` 时窗口为 0 立即到期）；始终 `scheduled_at < eventExpiresAt`（严格 < TTL）；若计算值不小于 `expiresAt`，钳制为 `min(now, expiresAt - 1)`（或立即到期），并在测试中断言 `scheduledAt < receivedAt + ttlMs`。
- 合并：经 `tasks.scheduled_at/priority` 自然把同一短窗内到期的任务聚集；Scheduler 到 due 时领取。**不使用私有队列/内存队列**；不修改任务 `scheduled_at`（无需 reschedule 接口）。是否"一个 handler 调用批量处理多条 due 任务"由 DP4 决定（选项 B1 批量领取 vs B2 逐任务）。
- 会话关闭即清（S6/DP2）：
  - Ingress 提供可选 `onSessionClosed({personaId, sessionId})` 钩子（或 perception 直接持有取消端口）：清除该会话名下未派发编码暂存/待处理条目、取消 `queued/paused` 的 `stimulus.encode` 任务（`setTaskState → cancelled`，仅 queued/paused），并对仍在缓冲的关联事件丢弃正文（按既有 `expireActive(ttl_expired)` 语义写 `expired(ttl_expired)`，因 contracts 无 `session_closed` 原因码；不新增 reason）。
  - 运行中 handler 在等待提案时收到会话关闭：立即 settle 为失败/取消并清理等待者（不调用适配器、不落库）；该行为不依赖 handler 信号（现有 `signal.aborted` 恒 false，E5 可在提交器内部等待器上实现取消端口，不改 Scheduler 既有语义）。
  - 当前无生产会话关闭入口（S6）：E5 只实现钩子/服务方法与真实测试；建议后续由会话生命周期批接入，README 如实登记。

### 5.2 TTL/溢出（D3）

- 已有 Ingress 行为（不重写）：
  - `queueCapacity`/`personaAdmissionCapacity` 溢出 → 事件 `expired(queue_overflow)`（或准入 backpressure 不建事件行），不创建编码任务、不把正文写入任何持久表。
  - 缓冲 TTL 到期 → Ingress 丢弃正文并写事件 `expired(ttl_expired)`（以及 `evictExpired`/`close` 路径）。
- E5 补齐：
  - 编码任务到期派发时，先查事件行与 TTL：若已 `expired`/缓冲已丢/超过 `receivedAt+ttlMs` → 不进入提案等待、不调用适配器；任务以 `done`（无操作）或 `cancelled` 收敛（建议 `cancelled` 仅限未运行；派发后直接 `done` 并记元数据），不将事件从 expired 改回；不 lingering 保存正文。
  - 迟到提案在路由/提交器层被 stale 拒绝（§4.1/§7），即使适配器持有副本也无法写入（TTL 到期后事件已 expired）。
  - 测试断言：TTL 到期后库文件/`-wal`/日志/`tasks.payload_json`/`events` 非密文列无原文标记（不含新建的密文节点）；密文节点中标记不以明文出现。

### 5.3 提案等待、超时与重试（D5）

- 编码任务由 Scheduler 派发（`stimulus.encode` handler 注册到 Daemon Handler Map；替换当前空 Map 的 `handlerKinds=0` 状态为 1 个 handler；`taskDispatch` 状态更新为可用）。无外部适配器调用/无 network/无 loopback：Daemon 不主动调用模型（ADR-001 D5）。
- handler 行为（选项 E-A，推荐）：
  - 事务外先做事件/TTL/门禁快检；不满足 → 直接完成/取消（不等待）。
  - 满足 → 在内存注册一个 `sourceEventId` 等待者（绑定 personaId/capability? 不绑定 capability，提案到达由路由校验后通知），等待提交器完成该事件的提案提交（成功/幂等/stale/被拒）；
  - 等待上限 `encodeWaitMs = min(remainingTtl, encodeAttemptTimeoutMs)`（常量/配置，建议默认 30s 或由 DP4 常数；等待纯内存定时，不占事务、不阻塞事件管线）；
  - 期间若提案成功提交/幂等返回 → handler 正常完成（Scheduler 标 `done`）；
  - 超时或适配器报告失败（无契约，故超时即失败）→ handler 抛可重试错误 → Scheduler 按既有 `maxAttempts/retryBackoffMs` 有界重试；**重试前检查 TTL**：若事件已过期/剩余 TTL 不足一次退避→ 不再重试，任务转 `failed`（超限）或把事件已由 Ingress 标 `expired(ttl_expired)`，handler 在重试时直接完成不再等待；事件管线（`/v1/stimuli` ACK）从不等待编码、不被阻塞。
  - handler 必须**始终在有限时间 settle**（等待者有上限），避免 `Scheduler.stop()` 无限等待（RUNTIME §2 已知限制）。
  - 幂等/重复：同一 `sourceEventId` 重复任务（若未来恢复/重入）命中等待者或幂等直接完成；不产生重复节点。
- 选项 E-B（不推荐）：handler 只做派发标记立即完成，不等待/无失败重试；无法满足 D5"models 失败/超时→任务 failed，Scheduler 有界重试"与 H13 迟到语义的可测性。若 Owner 选 E-B，需缩减 D5 验收并如实登记。
- **禁 mock 冒充真实编码**：E2E 必须是真实 SQLite＋真实 Daemon HTTP＋测试用"真实适配器客户端"（通过 `/v1/stimuli` 投递，再用自身正文经真实 `/v1/memory/propose` 提交）；不得在权威路径注入假提交器/假加密/假持久层。测试可注入确定性时钟/随机源/等待超时常量（不改变生产正确性）；真实适配器客户端 = 模拟外部适配器的 HTTP 客户端，不是替身业务实现。

---

## 6. 方案点 DP2–DP7（待 Owner 裁决）

> 每项给选项、建议与后果。**Owner 核准前不实现**。

### DP1（已裁决，备查）
A — 认知适配器即提交人；无新正文读取契约；提交器不核对正文内容；拓扑与带外边界见 §2。

### DP2 ★ attention/perception 范围与编码任务创建

| | 选项 A：最小门禁实现（推荐） | 选项 B：stub |
| --- | --- | --- |
| 内容 | 新建最小 `packages/attention`（仅确定性前注意判定/门禁：只读信封非内容元数据＋策略，禁止读取/转述正文）与最小 `packages/perception`（编码判定、微批次窗口计算、创建/取消 `stimulus.encode` 任务、会话关闭清理）；`events.attention_outcome` 由最小 attention 判定后经 persistence 条件写写入（需 S2 窄批：新增 `events.setAttentionOutcome` 条件写方法，仅 accepted→可写，不改既有方法）；仅 `{partially_aware, fully_aware, forced_control}` 进入编码 | 不实现 attention/perception 行为；两包保持缺失或仅放门禁谓词常量；`attention_outcome` 无生产写路径，真实 E2E 无法经由真实链路产生非 NULL outcome（只能测试直改库，违反"真实 E2E"证据口径） |
| 谁创建 encode 任务 | `perception.decideEncoding`：门禁通过后调用 runtime micro-batch/task 端口插入 `stimulus.encode` | 无；须由测试/外部手工建任务，D7 门禁不可证据化 |
| 默认策略建议 | 最小 attention 判定策略（可注入/可配置，默认保守）：普通已接受的外部刺激判 `partially_aware`（以便 E5 真实 E2E 可走通）；来源策略可配置 `ignored/queued/partially_aware/fully_aware/forced_control`；`forced_control` 只由受信任配置/来源规则产生；不接触正文 | — |
| 后果 | 需要 S2 的 persistence 窄写方法；新增两个小包与测试；不在 E5 实现完整注意/感知认知算法，README 明确"仅最小门禁" | D7 无法通过真实 E2E；需 Owner 明确接受并缩减 D7/验收项 |

**建议**：选项 A（最小门禁），前提 Owner 批准 S2 的窄批 persistence 变更；attention 判定只使用信封非内容元数据与配置，不实现完整注意机制。若 Owner 不接受改 persistence/src 且不接受 any SQL in packages，则 DP2 只能 B，并须相应缩减 D7 与真实 E2E 门槛（不推荐，会使验收失真）。

### DP3 ★ 幂等复合键形态与索引

| | 选项 A：无新索引（推荐） | 选项 B：新非唯一索引 |
| --- | --- | --- |
| 复合键 | 逻辑批级键 `(persona_id, source_event_id)`；批内 tempId 唯一；同 event 重复提案整批幂等跳过（不重复建节点）；不设全局唯一约束 | 同左，另加非唯一索引 `(persona_id, source_event_id)` |
| 落点 | 事务外预查（`listPageByPersona` 分页过滤/新批写入口内 guarded SELECT）＋事务内复核；无 migration | 需新 migration（0021? 实际下一号 `0012_*`）＋改 expected-schema；**违反任务书"禁止修改 persistence/migrations/**"** → 停手上报另批 |
| 代价 | 大 persona O(N) 扫描；单机首期可接受；E6/E7 性能批再加索引 | 性能好但本批红线不可碰 |
| 限制 | 非全局唯一，允许不同 persona 同 eventId；不同 event 碰巧同内容不判重；禁内容哈希/指纹 | 同左 |

**建议**：选项 A；若 Owner 认为必须索引，请明确批准新增 migration 的例外（并需 E2 expected-schema/空库重放/旧库升级/回滚测试），否则本批不做索引。

### DP4 ★ 微批次窗口 × TTL × Scheduler 扩展点

| | 选项 A：不改 Scheduler，只按窗口入队（延迟派发，逐任务处理） | 选项 B：Scheduler 加最小批量领取扩展点（推荐） | 选项 C：perception 自建内存合并队列 |
| --- | --- | --- | --- |
| 机制 | 每个 eligible 事件插一条 `stimulus.encode`，`scheduled_at = min(now + min(30s, TTL/2), expiresAt-1)`；Scheduler 既有 `claimNext` 到 due 逐条派发；无跨任务合并处理 | 在 `createScheduler` 增加**可选** batch 扩展：对声明为 batch 的 kind，`runTick` 在一次 tick 内为同一 persona×channel 连续 claim 至多 `maxTasks`/`maxBytes` 条 due 任务并批量交给 handler（handler 仍收到任务数组，按 task 分别 settle；未启用时不改变既有行为/测试）；或保留逐任务 handler＋窗口分组语义；重试仍用既有 `attempt/maxAttempts/retryBackoffMs`，TTL 约束由 handler/门禁在重试前判定 | perception 进程内短窗队列聚合，窗口到点再写 tasks；**违反 D2"非私有队列"且重启丢任务** |
| 窗口/合并 | 窗口来自 `tasks.scheduled_at`；多事件同一窗口由调度器按 due 自然处理，但不算"合并成一批" | 真正按短窗汇聚 due tasks 并批量处理；不另建队列；不改表 | 不推荐 |
| 会话关闭 | 取消 queued/paused 任务＋清缓冲 | 同左＋清批次暂存 | — |
| 代价 | D2"短窗合并"较弱（仅派发时序聚集），可能不满足审查预期 | 改 Scheduler 共享核心（runtime），须保证现有 Scheduler 测试零回归；新增 batch 配置默认关闭 | 违背冻结口径 |

**建议**：选项 B（最小批量领取扩展，默认关闭；E5 启用 `stimulus.encode` 批量）。同时请 Owner 在 DP4 裁定 **S7 TTL 默认值**：是否将 Daemon `ingressBufferTtlMs` fallback 从 300_000 改为 60_000 以对齐 P3 §7.2（改 config 属共享核心变更，需 Owner 批准；不改则按实际配置动态算窗口，测试同时覆盖 60s/300s 与窗口<TTL 不变量）。

### DP5 ★ 提案路由 capability/scope 与限流

| | 选项 A（推荐） | 选项 B |
| --- | --- | --- |
| 路径/方法 | `POST /v1/memory/propose`（与 `/v1/factual/gate` 风格一致；`server.ts` 精确豁免管理 Bearer） | 复用管理 Bearer/其他路径（不推荐，违背适配器能力面） |
| 认证 | `Authorization: Bearer <adapter capability>`；Registry `authenticate`；与 `/v1/stimuli`、`/v1/factual/gate` 一致 | — |
| scope/绑定 | 必须具备 `memory:propose`；`entry.personaIds.length===1 && personaIds[0]===proposal.personaId`（单 persona 绑定；不符合 → 拒绝，不写） | — |
| 限流 | 独立 per-capability Token Bucket（沿用 `createAdapterRateLimiter`；新增配置项 `SOUL_MEMORY_PROPOSE_RATE_PER_SECOND`/`SOUL_MEMORY_PROPOSE_RATE_BURST`，建议默认 5/s、burst 10，与 factual gate 同档；超限 `rate_limited` 429） | 复用 stimulus 限流桶（相互影响，不推荐） |
| 错误面 | contracts `ErrorResponse` 固定 `code`/`message`：`auth_failed` 401；`rate_limited` 429；`schema_invalid` 400；`memory_kind_unregistered` 400；`memory_relation_unregistered` 400；`memory_proposal_stale` 409；scope/persona 不匹配建议 `untrusted_source` 403（固定文案；因 contracts 无 `forbidden/memory_propose_denied`，若 Owner 偏好 `auth_failed` 401 或不暴露差异请裁决）；内部错误 `internal_error` 500；响应头 `cache-control: no-store` | — |
| 日志/审计 | 仅元数据（adapterId、personaId、eventId 如可得、结果码、计数）；禁正文/密钥/密文；与 factual gate 同等禁日志纪律 | — |
| 请求体大小 | 复用 Fastify 全局 64 KiB 限制（另由 DP6 批量文本预算先拒）；413 映射沿用现有 API 行为 | — |

**建议**：选项 A；请 Owner 确认 scope/persona 不匹配的错误码选择（`untrusted_source` 403 建议）与限流默认值。

### DP6 ★ N2 字节预算落点

> 说明：任务书 DP6 称"N2 字节预算"，仓库文档未检索到 N2 的既有数值定义；本稿按 P3 §7.3 与 64 KiB 请求上限给出可落地的预算定义，供 Owner 钉死数值。

| 项 | 建议值（草案常量，可配置） | 落点/时机 | 超限行为 |
| --- | --- | --- | --- |
| 单片段（单节点 `text` UTF-8 字节） | `MEMORY_ENCODE_MAX_FRAGMENT_BYTES = 8_192`（8 KiB） | 提交器事务外、加密前按 UTF-8 字节计数（Buffer.byteLength） | 整批拒绝 `schema_invalid` 400（不新增 contracts 错误码；内部审计码 `memory_budget_exceeded` 仅日志元数据） |
| 单提案批次正文总字节 | `MEMORY_ENCODE_MAX_BATCH_TEXT_BYTES = 32_768`（32 KiB，为 64 KiB HTTP body 留 JSON/元数据余量） | 同上，遍历全部节点 `text` 汇总 | 整批拒绝 `schema_invalid` 400 |
| 节点/边数量 | 已由 E1 Schema 固定：nodes ≤128、edges ≤256 | ajv | `schema_invalid` 400 |
| HTTP 请求体 | 既有 64 KiB（不新增/不改路由全局限制） | Fastify | 413（既有行为） |

- 预算在提交器（runtime）强制，不依赖 HTTP 层单独限制；错误体不包含文本长度/内容片段（避免侧信道）；不把长度/哈希写入任何持久表。
- 建议同时落 `tasks` 编码批次内存上限（批量 handler 每次聚合上限，例如 `maxTasks=16` / 文本字节预算同源）——并入 DP4 扩展配置；具体数值请 Owner 确认。

### DP7 ★ baseVersion/baseEpoch 过期判定与 H13 丢弃语义

| 项 | 建议规则 |
| --- | --- |
| 比较对象 | `personas.version`（persona 状态版本，生命周期 CAS 递增）与 `personas.epoch`（内容纪元，遗忘 +1）；**不使用** `memory_nodes.contentEpoch` 替代 persona epoch，也不新增全局版本计数器 |
| 判定 | 接受仅当 `proposal.baseVersion === persona.version` 且 `proposal.baseEpoch === persona.epoch`；任一不等（`<` 或 `>`，含 `baseEpoch < epoch` 迟到、`baseVersion < version` 快照过期）→ **stale 丢弃**：`memory_proposal_stale` 409，不写入、不合并、不覆盖新状态 |
| 双重校验 | 事务外先校验（快速拒绝）；短事务内再次读取 persona 行复核 version/epoch（单写入者下防止校验与提交之间被生命周期/遗忘改变）；事务内失配→回滚，返回 stale |
| H13 语义 | 迟到结果不覆盖新状态；若同时存在新状态/新节点，旧提案整批丢弃；不产生部分节点；记录元数据日志（事件 ID/persona/原因码），不含正文 |
| event 校验 | `sourceEventId` 必须同 persona 存在、状态可编码（建议仅 `accepted`）、TTL 未过、attentionOutcome ∈ 允许集；不满足按 stale/对应错误处理（与 DP2/DP5 一致） |
| persona 状态 | proposal 是否要求 persona `RUNNING`？建议：只要求存在且（如需）`RUNNING` 时提交；非 RUNNING 可 stale/拒绝或允许入队，请 Owner 一并确认（建议要求 `RUNNING`，与 Scheduler 领取条件一致；persona 暂停期间不落新记忆或返回 stale） |
| 提案读取快照 | 适配器如何获得 `baseVersion/baseEpoch`：E6 只读 API 之前，只能由事件通知/适配器侧快照获取；E5 路由不新增读取端点；E2E 中测试适配器通过既有管理/事件读取或构造当前值获取；若 Owner 认为 E5 必须提供版本读取入口，则与 E6 只读 API 衔接另议（不擅自扩 E6） |

**建议**：按上表；要求 persona `RUNNING` 请 Owner 确认。

### 附加确认项（不另占 DP 编号，请 Owner 一并回复）

1. **S1 原子批写通道**：选 P-B（窄批允许修改 `packages/persistence/src`，新增 additive 批写入口，推荐）还是 P-A（保持现允许清单，在 `memory-graph` 用 `withWrite` 直接 SQL，需接受 SQL 离开 persistence）？
2. **S2 attention_outcome 写入**：DP2 选 A 时是否批准在 persistence 增加 `events.setAttentionOutcome`（仅 additive、无 migration）？
3. **S3 Outbox**：接受 O-A（E5 不做持久 memory Outbox，只做提交后进程内通知/日志，如实登记缺口）还是另立批 O-B？
4. **S4 密钥供给**：接受 K-A（E5 生成每记录随机密钥并注入内存 provider；重启不可解，持久密钥归 E7；README 显式声明）还是要求先由 E7/Daemon 供钥（可能需缩减 E5 加密落库验收）？
5. **S6 会话关闭即清**：接受 C-A（新增 perception `clearSession`＋Ingress 可选钩子；无生产关闭入口，仅服务入口＋测试，后续批次接线）？
6. **S7 TTL 默认**：是否将 Daemon `ingressBufferTtlMs` fallback 改为 60_000（对齐 P3 §7.2）还是保持 300_000（窗口动态按实际 TTL 计算）？
7. **错误码映射**：`untrusted_source` 403 用于 `memory:propose` scope/persona 不匹配是否接受？
8. **默认常量**：`text` 缺省不建片段 vs 空串建空片段；节点/边数值默认（§4.3）；位图/预算常量（DP6）；等待超时/批量上限（DP4/D5）；是否由 Owner 指定其他数值？
9. **`sourceGroup`/`causalRootId`**：本批是否保持 null（不生成来源分组/因果根）；E5 是否需为同一事件节点填系统不透明 `sourceGroup`（H16）？
10. **实现基线**：请 Owner 钉死实施分支起点 commit（`3a278ef` 或含 #33/#34 的更新 main HEAD），并指派独立审查方。

---

## 7. 测试计划（真实 SQLite＋真实 E2E，禁 mock 权威路径）

> 证据口径：权威写入用真实 SQLite；E2E 经真实 Daemon HTTP 路由；若在某旧实现上无法失败则测试无效；"能跑通"不算验收。

### 7.1 必测清单（对应任务书 §7）

| # | 测试 | 预期/证据 |
| --- | --- | --- |
| T1 | **同 eventId 幂等**：真实 SQLite 下同一 `sourceEventId` 提交两次（相同/不同 tempId） | 第一次落 1 批节点/边/片段；第二次返回 `duplicate`/幂等成功，库中节点数/边数不变、无重复节点；不依赖任何内容哈希（源码检查/负例字段测试） |
| T2 | **批内去重**：重复 `tempId`、重复边 tempId、未知 from/to tempId | 整批拒绝、0 行写入（事务前/后断言行数不变） |
| T3 | **TTL 到期**：注入时钟推进超过 `receivedAt + ttlMs`（真实 Ingress 定时/`evictExpired`） | 事件 `status='expired', status_reason='ttl_expired'`；迟到提案 409 `memory_proposal_stale`、无节点写入；库/`-wal`/日志/`tasks.payload_json`/`events` 无原文标记 |
| T4 | **队列溢出**：占满 `queueCapacity` 后继续投递 | 事件 `expired(queue_overflow)`；不创建 encode 任务；不写正文任何非密文位置 |
| T5 | **Schema 负例**：带系统侧字段（`nodeId/lifecycle/contentEpoch/stateVersion/payloadEnc` 等）、未知字段、越界数值、非法 tempId、超预算、未注册 kind、未注册 relation、内容哈希/指纹字段 | 分别返回 `schema_invalid`/`memory_kind_unregistered`/`memory_relation_unregistered` 等固定码；每种均断言**无部分写入**（节点/边/片段 0 新增），错误体不含输入正文 |
| T6 | **H13 迟到提案**：提交前修改 persona version 或 epoch（经真实生命周期/遗忘模拟/管理接口/仓储真实写入路径），或直接构造旧 `baseVersion/baseEpoch` 提案 | 409 `memory_proposal_stale`，不覆盖/不新增任何节点；新状态保持不变；事务内竞争窗口另有 CAS 测试（在预查与提交间改变 version 的钩子/并发连接测试） |
| T7 | **真实 E2E**：真实 Daemon（Fastify）＋真实 SQLite＋真实 capability（含 `memory:propose` 与单一 persona 绑定）＋测试适配器通过真实 `POST /v1/stimuli` 投递并保留自身正文，等待 `stimulus.encode` 任务（真实 Scheduler 派发，注入可控时钟/定时）→ 经真实 `POST /v1/memory/propose` 提交 → 真实提交器校验/ID 换发/AEAD 加密/短事务落库 → 查询 SQLite 验证节点/片段/边行与密文（BLOB 不含明文标记、AAD 解密往返成功） | 全链路真实，无 mock 持久层/加密/提交器；证据含请求/响应码、DB 行数、密文/明文金丝雀；DA/日志无正文 |
| T8 | **微批次窗口 < TTL**：不同 TTL（含 60s/300s/极小 TTL） | 计算 `scheduledAt` 严格小于事件 TTL 到期；窗口为 `min(30s, TTL/2)`（按配置公式验证）；到点前不派发、到点后由真实 Scheduler 领取 |
| T9 | **会话关闭即清**：创建任务/缓冲后调用真实会话关闭服务入口 | 缓冲正文清除、`queued/paused` 编码任务 cancelled、不落任何记忆行；后续迟到提案 stale；无残留原文标记 |
| T10 | **重试/降级**：适配器不提案（等待超时）→ 任务失败/重试；耗尽或 TTL 到期后不再重试；事件管线 ACK/状态不被编码失败阻塞或回滚 | 真实 Scheduler `attempt`/`state` 变化符合既有策略；事件仍为 `accepted`（或到期 `expired(ttl_expired)`）；无 mock 编码结果 |
| T11 | **门禁**（DP2 A）：`attention_outcome` 为 `ignored/queued/not_evaluated/null` → 不创建编码任务、提案被拒；`partially_aware/fully_aware/forced_control` → 可创建并提交 | 真实 attention/perception 写入路径不断言直改库；四值正反例 |
| T12 | **路由鉴权/限流**：缺 capability、错 capability、scope 不含 `memory:propose`、binding 多 persona 或 persona 不匹配、超限 | 分别 `auth_failed` 401/`untrusted_source` 403/`rate_limited` 429；错误体符合 contracts `ErrorResponse`；不泄漏正文/栈/路径；不写库 |
| T13 | **批写原子性/回滚**：在插入第 N 行失败（约束/注入故障） | 整批 0 行写入；无半批节点；错误固定文案 |
| T14 | **不回归**：E2/E3/E4 既有测试零修改全绿；`memory-graph` 既有行为不变；E4 闸门/模式切换测试全绿 | 全部既有测试通过 |
| T15 | **干净 checkout 全绿**：提交物（非本地工作区）在 **Node 24.21.0** 上跑 `pnpm run check`（含 format/lint/typecheck/test/build/consumer-check）exit 0；串行 `--maxWorkers=1` 可接受（注释原因） | 证据：干净 clone HEAD＋Node 版本＋命令＋退出码＋测试统计 |
| T16 | **边界/金丝雀**：源码审查＋运行时测试确认：无正文日志/错误体；`tasks.payload_json` 只有 `eventId`；`events` 无非白名单元数据；无 `memory_fts`/虚拟表/明文索引；无新 migration（0012+）被创建；无 Archive 读取路径；导出面白名单；零第三方新依赖 | 自动断言 + 代码审查清单 |

### 7.2 测试与验收门禁

- 不通过 T1–T16 不得宣称 E5 可验收；任何"仅能跑通"或 mock 权威路径的结果无效。
- 独立审查逐行审查（含 §4.6 原子写 SQL/边界、§4.4 密钥/明文生命周期、§7 路由授权/错误面）；审查通过后 Owner 合并（禁 auto-merge/代签/push main）。

---

## 8. 允许修改文件与回滚

### 8.1 允许修改（任务书 §1；待 S1/S2 裁决后细化）

- `packages/runtime/src/**`（提交器/校验/幂等/微批次/encode handler）＋`packages/runtime/test/**`、`packages/runtime/README.md`。
- `packages/perception/**`、`packages/attention/**`（仅 DP2 选项 A；否则不建/stub）。
- `packages/memory-graph/**`（仅 S1 P-A 或提交器所需加密写入口扩展；不改 E3 既有服务行为/测试）。
- `apps/soul-daemon/src/**`（路由、server 豁免、config、components/daemon 装配）＋`apps/soul-daemon/test/**`、`apps/soul-daemon/README.md`。
- `tools/consumer-check/**`。
- `docs/PLAN.md` 状态行（经 Owner 同意）。
- **需 Owner 额外窄批**：若 S1 选 P-B，`packages/persistence/src/**`（仅新增批写入口/条件写方法 additive）＋对应 `packages/persistence/test/**`/README；若 DP2 A 选 S2，`packages/persistence/src/repositories/events.ts` 增 `setAttentionOutcome`（additive，不改 E2 既有行为/migration）。
- 根 `package.json`/`pnpm-lock.yaml` 仅在新增 workspace 包或 daemon 依赖 `@soul-harness/memory-graph`/`@soul-harness/perception`/`@soul-harness/attention` 时最小更新（是否需新增 runtime→memory-graph 依赖：MODULES 已允许 runtime 依赖 memory-graph，package.json 需加 workspace 依赖并更新 lockfile；属任务书"不新增第三方依赖"允许范围，请 Owner/CI 确认）。

### 8.2 明确禁止

- `packages/contracts/**`、`packages/persistence/migrations/**`、已提交 migration、`docs/architecture/**`（除 §1 允许外的 `docs/PLAN.md` 状态行，且先经 Owner 同意）、`adr/**`、`docs/P3-MEMORY-PLAN.md`、`reviews/**`、根工具链/CI/依赖来源、E2/E3/E4 既有行为、Archive/Action/Dream 任何代码或表、`memory_fts*` 常驻表、E6/E7/E8 实现；禁 push main/auto-merge。

### 8.3 回滚

- 本批不新增 migration：`git revert` 实现提交即可恢复代码行为；但**已写入的密文节点/边/片段行与事件通知数据保留在库中**，回滚不会撤销已发生编码（需 E7 遗忘事务另批处理）；已编码密文因 S4 K-A 密钥仅存进程内存，重启/回滚后不可解（如实声明）。
- 若 Owner 对 DP3 例外批准新 migration，则回滚须按 forward-only 说明（先前 E4 现实：不得直接回落旧代码若无补偿 migration/备份恢复）。
- 回滚后 E2/E3/E4 既有功能保持；新增 Daemon 路由卸载；Scheduler Handler Map 回到空（`handlerKinds=0`）；不影响已有事件/会话/管理 API。

---

## 9. 实施步骤（获授权后，供 Owner 排程）

1. Owner 裁决 DP2–DP7＋§6 附加确认项（尤其 S1/S2/S3/S4/S6/S7）＋钉死基线 commit；授权创建 `feature/sh013-e5-encode`。
2. 若 S1/S2 选 persistence 窄批：先提交小方案/清单获 Owner 确认再改（additive 批写入口/attention outcome 条件写/测试）。
3. 实现 runtime 提交器/校验/幂等/加密/批写；memory-graph 批写入口（按 S1）；DP2 A 时建最小 attention/perception；Daemon 路由/装配/config/限流；README/consumer-check；测试 T1–T16。
4. 自测：本地真实 SQLite/E2E；干净 checkout Node 24.21.0 `pnpm run check` 全绿（串行可接受并注明）。
5. 提 PR（引用 SH-013 E5；四要素：影响面/回滚/迁移说明/E6 衔接）；独立审查逐行审；Owner 合并；交付报告按规则 §12 模板（如实写"编码提交器已落地"及全部限制/未决）。

---

## 10. 已知限制 / 状态诚实（预登记）

- 本稿只是方案，未实施；实施完成后也只可写"**编码提交器（提交器侧）已落地**"，不得写"记忆功能/认知循环/遗忘已完成"或"记忆可用"。
- 生产密钥托管未交付（E7/Daemon）：若 S4 选 K-A，密文密钥仅进程内存，重启后不可解；Daemon 默认空 provider/或新生成密钥不持久；不得宣称生产持久记忆可用。
- 无持久 memory Outbox（S3 O-A）；派生索引刷新为显式 no-op（S5）；无只读记忆 API（E6）；无遗忘/墓碑/epoch 提升（E7）；无隐私过滤/完整适配器（E8）。
- 无生产会话关闭入口（S6）；当前只能经 perception 服务方法/钩子清理，后续接线。
- 幂等查询无索引（DP3 A），大 persona 性能受限；"同一事件只编码一次、不保证同一正文"（DP1 A）；不阻止同事件不同正文的迟到提案除非先到者已提交。
- 外部适配器若分离部署，正文带外传输安全与隐私过滤属 E8/外部部署；Daemon 不读取/不留存正文。
- `contentEpoch` 仅新建节点置为当前 persona epoch；既有节点内容替换/递增及派生索引一致性归 E6/E7（`OPEN-SH013-E3-01` 仅部分承接并如实登记）。

---

## 11. 交付报告模板要求（实施后回填）

按任务书 §10：1 做了什么／2 状态／3 测试（幂等/TTL/H13/E2E 证据）／4 是否改运行时／5 边界安全／6 未决／7 E6 衔接；最终变更摘要、基线 commit、Owner 签署（不代签）。PR 四要素：影响面/回滚/迁移说明/E6 衔接；引用 SH-013 E5；禁 push main/auto-merge。
