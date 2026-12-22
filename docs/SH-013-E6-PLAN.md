# SH-013 E6 实施方案（activation 数值引擎 · 只读记忆 API）

| 字段 | 内容 |
| --- | --- |
| 文档 | docs/SH-013-E6-PLAN.md |
| 状态 | **方案稿（待独立审查预审＋Owner 核准 DP1–DP6 与附加确认项；不构成实施授权）** |
| 阶段 | P3 记忆网络 · E6（activation 数值扩散引擎＋能力门控只读记忆 API） |
| 基线 | 任务书基线 `eede7c2`（post-E5）；撰写时 Gitee main HEAD `daa6ce01ea54cc9cd73fef0af56d40e226b66727`（含 E5 验收记录 PR `#37` 合并）；实施基线由 Owner 授权时另行钉死 |
| 依据 | SH-013 E6 任务书（草案 v0.1）；`docs/P3-MEMORY-PLAN.md`（E0 FROZEN）§2.3/§3.4/§5.3/§6/§11 E6；`docs/architecture/MODULES.md` §3；`DATA-MODEL.md` §4/§6/§7；`TRUST-BOUNDARIES.md` R1–R4/§2.1/§9/§11；`RUNTIME-LIFECYCLE.md` §4/§9；`ADR-MEM-ARCH-001`、`ADR-MEM-WEAVER-001`；E1–E5 已合并输出 |
| 起草 | DSH（方案阶段） |

> 本稿只做方案设计：**未写实现代码、未新建实现分支、未改任何源码、未改 contracts/migration/MODULES/DATA-MODEL**。
> 任务书授权性质为**仅方案阶段**；DP1–DP6 与 §12 附加确认项须 Owner 裁决并另行授权实现后才可开工。裁决前不预设实现结论。
> 效力顺序：P3-MEMORY-PLAN（FROZEN）＞已签 ADR＞任务书；发现冲突一律停手上报（规则 §10）。

---

## 0. 基线与已核实现状（事实）

以下来自基线 `daa6ce0` 的只读核实。**"契约/表/类型存在"不等于功能完成（AI-DEVELOPMENT-RULES §9）**。

1. **E1 contracts 已有只读记忆 API Schema，但未实现路由**：
   - `MemoryReadRequest { personaId: PersonaId, limit?: 1..128 }`（`soul.memory.read.request.v1`，顶层 `additionalProperties:false`）。
   - `MemoryReadResponse { baseVersion: integer ≥0, activeSet }`（`soul.memory.read.response.v1`）。
   - `ActiveMemorySet { personaId, baseEpoch, nodes≤128, edges≤128, fragments≤256 }`（`soul.memory.active_set.v1`）；节点仅含 `nodeId/kind/activation/sourceImpression/emotionJson/subjectiveTime`（无 lifecycle/version）；边仅含 `edgeId/srcId/dstId/relation/activation`；片段 `text` 标 `x-ephemeral`（可空字符串）。
   - **缺口**：请求 Schema **没有入口种子/查询/焦点字段**；`ActiveMemorySet.baseEpoch` 的 TypeScript 品牌类型是 `ContentEpoch`，而 E0/WEAVER 的 H13 丢弃语义需要的是 **Persona 遗忘代际**；响应无截断标记、无片段字节上限（仅条数上限）。
2. **capability 词表已有 `memory:read`**：`CAPABILITY_SCOPES = ['memory:read','memory:propose','factual:gate']`；`adapter_registry.scopes_json` 可承载；签发层约束"带 scope 时 personaIds 必须恰好 1 个"；但 Daemon 尚无 `memory:read` 路由/限流配置/服务装配。当前 capability POST 豁免仅精确匹配 `/v1/factual/gate`、`/v1/memory/propose`（外加 `/v1/stimuli`）。
3. **memory-graph（E3）已有读/解密原语与向量接口占位**：
   - `createMemoryGraphService` 提供 `listNodes`/`listEdges` 分页读、`listFragmentsByNode`/`getFragment`（返回 `EphemeralText`，无明文缓存）、`serviceInternals` 内含临时词法索引。
   - `packages/memory-graph/src/index/vector-index.ts` 仅有接口占位（`VectorIndexEntry/Session/Factory`、`search/upsert/remove/close`），**无实现、无表、无嵌入生成**。
   - 依赖仅 `contracts`、`persistence`；不读环境/文件/网络；`OPEN-SH013-E3-01` 仍留：`updateNode` 替换 payload 不自动 bump `contentEpoch`（仅显式 `changes.contentEpoch` 走 E2 CAS 且强制 +1）。
4. **persistence（E2）已有表与只读/快照原语**：
   - `0008_memory_graph.sql` 建 `memory_nodes`（含 `content_epoch`、`state_version`、`lifecycle`）、`memory_fragments`、`memory_edges`（`weight/gain/decay/confidence/last_coactivated_at`）、`activation_states`（易失缓存表，非权威）；无常驻 FTS/向量表；当前最大 migration 仍 `0011`，没有 `0012+`。
   - 仓储：`memoryNodes.listPageByPersona({personaId,lifecycle?,afterId?,limit≤500})`、`memoryEdges.listPageByPersona({personaId,afterId?,limit≤500})`、`memoryFragments.listByNode`（单页上限 500）、`activationStates.listPageByPersona/replaceForPersona/clear`（批量快照原语；E6 未使用）。
   - `memory_nodes.source_event_id` 无索引；`memory_edges` 不设每节点边数硬上限（靠 Hub 抑制/衰减）；`memory_nodes` 不存储节点级 `lastCoactivatedAt`（仅边有）。
5. **关注点：node `content_epoch` 当前实际写法**：E5 提交器 `packages/runtime/src/memory/submitter.ts` 新建节点时设 `contentEpoch = persona.epoch`，`stateVersion=0`、`lifecycle='ACTIVE'`；E5 不提供既有节点正文替换路径。DATA-MODEL §6 明确 `memory_nodes.content_epoch` 是节点内容/索引代际、**不得用 Persona epoch 代替**；E3 已登记 `OPEN-SH013-E3-01`，E5 方案 §10 将该一致性归 E6/E7。
6. **activation 包不存在**：MODULES §3 规定 `activation` 允许依赖仅 `contracts, memory-graph`，对外 `step(dt) → 活跃集`；`runtime` 允许依赖 `activation`；不生成回答/不写权威库。`packages/` 当前只有 adapter-sdk、attention、contracts、factual-record、memory-graph、perception、persistence、runtime（无 apps/activation）。
7. **Daemon 现有装配模式可复用**：capability 路由独立 Bearer 校验→registry.authenticate→scope/单 persona 绑定→独立 per-capability 令牌桶→业务服务；错误体用 contracts 固定 `ErrorResponse`；`Cache-Control: no-store`；管理 Bearer 不被 capability 路由接受；结构化日志白名单只输出元数据。当前无 `SOUL_MEMORY_READ_*` 配置。
8. **测试/证据基线**：Vitest＋真实 SQLite＋真实 SoulDaemon E2E；E5 干净 checkout（Node `v24.21.0`）`pnpm run check` exit 0（138 files / 1560 passed / 9 skipped）；consumer-check 已有真实 SQLite 冒烟与金丝雀扫描。尚无 activation 基准脚本/口径。

### 0.1 现状缺口

| 编号 | 事实 | 影响的交付 | 本稿处置 |
| --- | --- | --- | --- |
| **S1** | node `contentEpoch = persona.epoch` 与 DATA-MODEL §6 双代际分离不一致；E1 `ActiveMemorySet.baseEpoch` 品牌类型为 `ContentEpoch` 但语义需为 Persona epoch；正文替换 bump 归属未定 | DP1（硬） | 方案 §4 给语义/初始化/ownership 选项，本批闭合或明确 E7 承接＋E6 消费契约 |
| **S2** | E1 read request 无入口种子字段，而 E0 §6.1 规定入口选择/种子策略归外部适配器 | DP4 | 方案 §6.3 给"保持契约＋基线种子"vs"窄批 contracts 增加可选 seeds"等选项 |
| **S3** | 向量索引仅接口占位；嵌入生成/模型归属未定；无持久向量表 | DP3 | 方案 §5 实现内存易失索引；嵌入来源给选项（本地确定性基线 vs 外部注入） |
| **S4** | `activation_states` 易失快照可用，但高频激活不写盘；E6 是否需要批量快照未定 | DP2 | 方案 §7 给纯内存 vs 批量快照选项 |
| **S5** | contracts 上限（nodes/edges 128、fragments 256、limit 128）与 W-OPEN-05 默认 ≤20 不冲突但需明确默认/可配边界；无片段字节上限 | D1/D4 | 方案 §3 默认 20（可配至契约 128）；§6 增加响应字节/片段预算与截断规则（不改契约则内部上限） |
| **S6** | `activation` 不能依赖 persistence，但读取 Persona `version/epoch/state` 与快照一致性需持久层；读服务落点未定 | 模块设计 | 方案 §2：`activation` 纯数值引擎；`runtime` 新增 read service 负责 Persona/图快照/解密编排；Daemon 只做授权传输 |
| **S7** | 无性能基准脚本/硬件口径；"≤20 节点 <10ms"是 WEAVER v2 建议目标 | DP6 | 方案 §9 定义可复现基准、数据规模、统计口径、证据与独立复跑 |

---

## 1. 目标、范围与边界

### 1.1 交付（获授权后实现）

- **D1 activation 数值扩散引擎**（新建 `packages/activation`）：入口种子传播、1–2 跳扩散、惰性时间衰减、阈值过滤、Hub 抑制、传播预算、活跃子图上限（默认 ≤20、可配）；`step(dt)` 产出携带 `personaId + baseEpoch` 的活跃集；不写权威库、不生成回答、不读正文。
- **D2 contentEpoch 语义与 `OPEN-SH013-E3-01` 承接**（DP1）：闭合或明确 E7 承接＋E6 消费契约（派生缓存 stale 检测、Persona epoch 丢弃、正文替换 bump 归属）。
- **D3 内存易失向量索引**（`memory-graph` E3 占位→实现）：per-persona 内存 store/search/remove/clear/rebuild；嵌入来源按 DP3；无常驻表/无 migration；遗忘同步清理接口契约。
- **D4 只读记忆 HTTP API**：`POST /v1/memory/read`（建议路径，基于 E1 `MemoryReadRequest/Response`）；返回活跃子图＋仅活跃节点的解密片段（`x-ephemeral`）；`cache-control: no-store`；固定错误面；只读无写盘。
- **D5 capability `memory:read` 集成**（DP5）：复用 E4 `adapter_registry`/`scopes_json`、单 persona 绑定、独立 per-capability 限流；与 `factual:gate` 主观/刻意检索分离。
- **D6 性能基准**（DP6）：可复现脚本、数据规模、延迟统计与证据；独立全链复跑（Owner 安排）。
- **D7 测试/consumer-check/README**：真实 SQLite＋真实 Daemon E2E＋金丝雀＋边界/防绕过负例；`tools/consumer-check` 新包/新路由/真实读链冒烟；各 README 诚实限制与状态口径。
- **D8 边界**：不改 contracts（除非 Owner 核准 DP1/DP4 窄批）、不新增 migration、不新增第三方依赖、不改 MODULES/DATA-MODEL/ADR/P3 冻结文档。

### 1.2 不包含（防扩围）

- 认知策略/入口选择/何时激活/预算策略/检索决策（外部适配器；E0 §2.1/§6.1）。
- 编织渲染（P5/WEAVER Layer 1/2）；持续多焦点联想策略（P4）；随机探索策略默认不实现。
- memory-dynamics 巩固/衰退/真实遗忘事务/墓碑/epoch 提升/检查点/金丝雀恢复（E7）；E6 只提供消费契约与失效钩子。
- 适配器集成/隐私过滤/出境脱敏/刻意检索（E8）；梦境（P7）；Archive/Action（P8）；完整事实读取（`factual:gate` 仍独立）。
- 生产密钥托管（E5 S4 K-A 限制不变：密钥仅进程内存，重启后不可解；E6 不修）。
- 不写 `memory_nodes/edges/fragments/factual_records/events`；不建常驻明文 FTS/向量表；不引入 LLM/网络/文件 IO/loopback 自调用（ADR-MEM-ARCH-001 D5）。

### 1.3 状态诚实（预先约定）

实施完成后只可表述"**activation 数值引擎与只读主观记忆召回 API 已落地**"，不得写"认知循环/记忆功能/联想/遗忘已完成/生产记忆可用"。本稿不构成实施授权。

---

## 2. 模块与依赖设计

```text
apps/soul-daemon (HTTP 路由/鉴权限流/装配，仅传输与授权)
   └─ runtime (memory read service：Persona 快照 + 图快照 + 激活 + 片段解密编排)
        ├─ persistence (读 personas/现有仓储；DP2-A 下不写)
        ├─ memory-graph (公开读/解密服务 + E6 内存向量索引实现)
        │    ├─ contracts
        │    └─ persistence
        └─ activation (纯数值引擎；仅 contracts + memory-graph 类型/接口)
             ├─ contracts
             └─ memory-graph
```

- **`packages/activation`（新建）**：依赖仅 `contracts`、`memory-graph`（MODULES §3 已允许）；不依赖 persistence/runtime/daemon/fs/env/network/第三方；不读正文、不写库。只导出公开入口 `.`；不导出内部缓存/默认参数对象内部结构（常量可导出供测试/调用方配置）。
- **`packages/memory-graph`（additive）**：实现 `src/index/vector-index.ts` 占位及内存向量索引工厂/嵌入端口（§5）；新增公开导出仅 additive；不改 E3 既有方法/行为/测试、不改 AAD/KeyProvider 语义、不新增依赖。
- **`packages/runtime`（additive）**：新增 `src/memory/read-service.ts`（或 `memory-read-service.ts`）编排读 API 业务（读 Persona、构建/过滤图快照、调用 activation、调用 memory-graph 解密、响应组装、缓存失效）；不放进路由层。runtime 已允许依赖 `activation`/`memory-graph`/`persistence`（需在 `packages/runtime/package.json` 增 `@soul-harness/activation: workspace:*`）。
- **`apps/soul-daemon`**：仅认证/scope 绑定/限流/Schema 形校验/响应传输/装配/config/日志白名单；业务在 runtime/activation/memory-graph。路由不直接 import `Store` 或 memory-graph 内部。
- **为什么读服务在 runtime 而非 activation**：`activation` 的允许依赖不含 persistence，无法读取 `personas.version/epoch/state` 与统一图快照；runtime 已是 L3 编排与 Persona 生命周期持有者，且 E5 提交器也在 runtime。激活包保持纯数值/确定性。
- **无新 migration/新第三方依赖**：向量索引与激活状态均进程内存；`activation_states` 表保持不使用（DP2-A 时）。唯一 lockfile 变化是 workspace link（activation 包、runtime/daemon 依赖）。

---

## 3. D1：activation 数值引擎设计

### 3.1 公开面（草案）

| 导出 | 作用 |
| --- | --- |
| `ACTIVATION_DEFAULTS` / `ACTIVATION_LIMITS` | 默认参数与硬边界（见 §3.3；P4 校准不改归属） |
| `createActivationEngine(options?)` | 创建进程内引擎；per-persona 独立易失状态；`step(dt)`、`resetPersona(personaId)`、`invalidateNode(personaId,nodeId,contentEpoch?)`、`dispose()` |
| `stepActivation(input)` | 纯函数核心（注入图快照/种子/时钟参数），测试/基准/调用方可控；不持有全局状态 |
| 类型 | `ActivationSeed`、`ActivationNodeInput`、`ActivationEdgeInput`、`ActivationGraphSnapshot`、`ActivationStepInput`、`ActivationResult`、`ActivationParams`、`ActiveSubgraph`（含 `personaId`、`baseEpoch`、nodes/edges 激活分） |

- 输出只含节点/边 ID、激活分、类型/枚举元数据（用于映射 contracts），**不含片段正文/密文/密钥/指针**。
- 错误仅结构化稳定码（如 `activation_invalid_input`/`activation_unknown_persona`/`activation_budget_exceeded`/`activation_state_closed`），不包含内容、路径、栈；不写日志（由 runtime/daemon 记录元数据）。
- `step(dt)` 的状态：按 `personaId` 分桶的 Map；**跨 persona 不复用/不共享任何结构**（RUNTIME-LIFECYCLE §9）；`dispose/reset` 清空；不落盘。

### 3.2 算法本体与 `step(dt)` 顺序

1. **校验**：`personaId`/`baseEpoch` 合法；`dtMs`、`now` 为有限非负安全整数；参数在边界内；图快照节点/边均归属同一 `personaId`、边端点存在、忽略/拒绝自环与跨 persona 边；节点仅允许 `ACTIVE/FADING` 参与（`ERASURE_PENDING/ERASED` 一律排除）。
2. **惰性时间衰减**：每节点以上次内存 `updatedTick` 计算 `Δt = max(0, now - updatedTick)`，`activation *= 0.5^(Δt / halfLifeMs)`；**不写盘**、不持久化 `last_coactivated_at`；上一次状态不存在时激活为 0。边 `lastCoactivatedAt` 不参与写回；计算使用只读快照值。
3. **入口种子**：注入种子列表 `[{nodeId, activation}]`（默认来自 DP4 选定的来源；种子必须在图快照内且 lifecycle 允许）；种子激活取 `max(当前衰减值, seed 值)`（不叠加溢出）；超过 `maxSeeds` 截断并返回元数据 `truncatedSeeds`（仅内部，不泄正文）。
4. **传播（1–2 跳，同步按跳迭代）**：
   - 默认 `maxHops=2`；每跳只从上一跳 frontier 的节点沿边向邻居传播，同跳内累加到 `next`，**不回流到同跳**（保证确定性、最大跳数语义清晰）。
   - 边传播系数定义为（首版可调，P4 校准）：
     - `edgeFactor(e) = clamp01(e.weight) × max(0, e.gain) × clamp01(e.confidence) × clamp01(1 − e.decay)`
     - `hubFactor(src) = 1`（若 `degree(src) ≤ hubDegreeThreshold`），否则 `min(1, hubDegreeThreshold / degree(src))`
     - `contribution = activation(src) × edgeFactor(e) × HOP_DAMPING × hubFactor(src)`
     - `HOP_DAMPING = 0.5`；`contribution ≤ 0` 忽略；激活值保持有限并上限钳制（如 `≤ 2.0` 或常量 `ACTIVATION_MAX`）防数值爆炸。
   - `directional=true` 只沿 `src→dst`；`directional=false` 双向各传播一次；每跳 frontier 内先按 `(activation desc, nodeId asc)` 排序后扩展。
   - **Hub 抑制**：`degree` 为该 persona 快照内与节点相邻的唯一边数（忽略方向；自环已排除）；对高度数源节点降低出边权重，防"全图点亮"。
   - **传播预算**：每步最多扩展 `propagationBudget` 条边（默认 256）/访问 `maxVisitedNodes`（默认 128）；按确定性顺序遍历，达到预算即停止并标记内部 `budgetHit`；不得因预算截断导致不确定性。
5. **阈值过滤与子图上限**：
   - 每跳后/最终过滤 `activation < threshold`（默认 0.05）丢弃；种子也不得绕过阈值。
   - 结果节点按 `(activation desc, nodeId asc)` 取前 `maxActiveNodes`（默认 20，范围 1..128；W-OPEN-05）；输出边只保留两端均在活跃节点的边；边按 `(activation desc, edgeId asc)` 最多 `maxActiveEdges`（默认 64，上限 128）；输出激活边分数为聚合后的节点贡献系数（派生非权威）。
   - 输出活跃集记录 `personaId`、`baseEpoch`（Persona 遗忘代际）、节点/边/激活分；**不输出 lifecycle/version 给外部**（映射 contracts 时过滤）。
6. **状态提交**：把本轮节点激活分/`updatedTick` 写入 per-persona 内存状态（仅截断后活跃节点，或 frontier 内的有界集合；明确保留集合 ≤ `maxActiveNodes` 以免无界增长）。若 `baseEpoch` 小于引擎已记录的 epoch 或调用方传入 epoch 变化：丢弃该 persona 旧状态并重新开始。
7. **无写盘承诺**：不调用任何 persistence 写方法、不写文件、不写日志、不发网络、不读片段正文。向量索引读取仅经 memory-graph 公开接口（§5），缓存条目按 `contentEpoch` 失效（§4）。

### 3.3 默认参数（首版；Owner 可改，P4 校准）

| 参数 | 默认值 | 边界/说明 |
| --- | --- | --- |
| `maxHops` | 2 | 1..2（任务书/ E0 §6.2） |
| `hopDamping` | 0.5 | (0,1] |
| `halfLifeMs` | 60_000 | ≥1；惰性衰减半衰期 |
| `threshold` | 0.05 | ≥0 |
| `hubDegreeThreshold` | 8 | ≥1；度数超过即抑制 |
| `propagationBudget` | 256 | 1..1024（边扩展次数） |
| `maxVisitedNodes` | 128 | 1..512 |
| `maxActiveNodes` | **20** | 1..128；与 E1 activeSet maxItems 128 对齐，W-OPEN-05 默认 ≤20、可配 |
| `maxActiveEdges` | 64 | 1..128（E1 maxItems） |
| `maxActiveFragments` | 256 | 1..256（E1 maxItems） |
| `maxSeeds` | 20 | 1..128 |
| 激活值上限 `activationMax` | 2.0 | 防溢出 |
| 图快照分期上限（runtime） | nodes 5_000 / edges 10_000 | 超限按 id 顺序截断并记录元数据；见 §13 限制 |

> 数值为 E6 首版默认，P4 实测校准但不改变"数值引擎在内核/认知策略在外部"的归属（E0 §6.2）。参数暴露为配置（runtime/daemon 可注入；新增 env 仅在 DP6/Owner 要求时列出，默认先用代码常量/构造选项，避免 E6 扩配置面）。

### 3.4 不包含的 activation 语义

- 不做入口策略/当前刺激语义选择/情绪共振策略/检索决策/编织渲染；种子如何产生由调用方（外部适配器/未来 cognition）决定（DP4 见 §6.3）。
- 不实现持续多焦点/随机探索/睡眠周期（P4/P7）；E6 的 `step` 可被未来调用方按 tick 调用，但 E6 不启动自驱 tick/Scheduler 任务。
- 不更新节点/边权威字段（不写 `last_coactivated_at`/`activation_states` 权威语义）。

---

## 4. D2：contentEpoch 语义与 `OPEN-SH013-E3-01` 承接（DP1 硬）

### 4.1 问题事实

- DATA-MODEL §6：`memory_nodes.content_epoch` 是**节点内容/派生索引一致性代际**；Persona `epoch` 是**遗忘代际**；"不得用 Persona epoch 代替"。
- E5 新建节点：`contentEpoch = persona.epoch`。这在 Persona epoch>1 时把两个代际混在一起；E5 无既有节点替换路径，但后续 E7/任何替换路径若沿用会破坏派生索引 stale 检测。
- E1 contracts：`MemoryEncodeProposal.baseEpoch` 与 `ActiveMemorySet.baseEpoch` 都品牌为 `ContentEpoch`；但 E0/WEAVER H13 要求活跃集携带 Persona 遗忘代际并在 `baseEpoch < persona.epoch` 时整体丢弃。
- E3 `memory-graph.updateNode` 替换 payload 不自动 bump `contentEpoch`（仅显式 `changes.contentEpoch` 走 E2 CAS 且必须 +1）；`OPEN-SH013-E3-01` 未闭合。

### 4.2 方案设计（推荐方向，最终由 Owner 裁决）

**A. 双代际严格分离**

- **Persona `epoch`**：只由遗忘事务（E7）递增、只增不减；用于旧检查点/活跃集/梦境输入隔离（H13）。
- **Node `contentEpoch`**：节点级内容/派生索引代际；新节点初始为 **1**（独立于 Persona epoch），任何正文/结构化内容替换必须在同一短事务内通过既有 CAS 将 `contentEpoch` +1（`expectedContentEpoch` 必须等于旧值）；不得静默替换。
- **E6 消费契约**：
  1. 读/激活快照记录 `personaId`、`baseVersion = persona.version`、`baseEpoch = persona.epoch`（Persona 遗忘代际）；响应 `activeSet.baseEpoch` 语义为 Persona epoch。
  2. 内存向量/派生索引条目键包含 `(personaId, nodeId/fragmentId, contentEpoch)`，并仅在 `lifecycle ∈ {ACTIVE,FADING}` 内服务；读取时比对当前行 `contentEpoch`，不等则逐出并重建该节点条目。
  3. 若 Persona epoch 变化/低于快照，整体丢弃该 persona 的内存激活状态/向量缓存与活跃集，不返回旧结果；读取前后复核 epoch（§6.4）。
  4. 任何 E6 路径不得调用会替换 payload 的写方法；E7 或未来替换事务必须带 `expectedContentEpoch+1` CAS 并同步失效向量/激活缓存（E7 合同接口，本批只定契约与测试）。
  5. 既有 E5 已写入的 `content_epoch > 1` 行：视为节点局部代际的单调初始值，**不做 migration 回填**；E6 只按"相等/不等"判断缓存新旧，不将其与 Persona epoch 比较（除 baseEpoch 字段独立使用）。若 Owner 要求严格回填为 1，需另立迁移批（本批不碰 migration）。

**B. 正文替换 bump 归属**

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **B-E7-own（推荐）** | E6 只定义消费契约/失效钩子/真实 SQLite 测试；E7 memory-dynamics 在替换内容的事务中强制 `expectedContentEpoch+1` CAS | E6 保持只读边界不扩围；`OPEN-SH013-E3-01` 以"E6 消费契约＋E7 实现承接"闭合；E6 测试可模拟真实 CAS 写入验证缓存失效 | **推荐**（符合任务书 §3/§1；E6 不写权威库） |
| B-E6-impl | E6 在 memory-graph 增加 `replaceNodeContent`/强制 bump 写原语并测（仍无 HTTP 写路由） | 本批闭环实现，但扩 E6 写入面、触碰 E3 服务/E7 语义，审查/回归面增大 | 不推荐（仅当 Owner 明确要求本批闭合实现） |

**C. 初始化 `contentEpoch`**

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **C-Fix（推荐）** | 在 E6 实施授权中允许对 `runtime/src/memory/submitter.ts` 的节点初始化做小修正：`contentEpoch = 1`（同批节点统一；对应测试/README 更新；无 migration） | 严格符合 DATA-MODEL §6；新增节点局部代际从 1 开始；E5 既有测试断言更新（原断言 persona epoch 值的测试需同步）；共享核心文件需 Owner 窄批与审查 | **推荐**（DP1 本批闭合） |
| C-Keep | 保留 E5 `contentEpoch = persona.epoch`，仅在 E6 按节点局部代际使用并登记偏离 | 不改共享核心/E5 测试；但字面上仍违反 §6 且 Persona epoch 改变时新建节点初值不一致，独立审查可能否决 | 不推荐；若 Owner 选此项须同步修订 DATA-MODEL §6（另批）或在验收明确豁免 |
| C-E7-fix | 保持 E6 不改 E5，E7 再回填/修正 | 推迟初始化语义修正，与"DP1 本批闭合或明确承接"张力大；需 E6 消费契约兼容旧值 | 仅当 Owner 明确决定并记录 |

**D. contracts `baseEpoch` 品牌类型澄清**

- 语义必须明确：`ActiveMemorySet.baseEpoch` = **Persona 遗忘代际**（不是节点内容代际）。E1 TypeScript 品牌 `ContentEpoch` 属命名/类型债，线协议都是 integer（Schema 只约束 ≥1），不影响 JSON 兼容。
- 建议（需 Owner 窄批，若采纳 DP4-B 可合并为一次 contracts additive/clarifying PR）：在 contracts 中增加/澄清 Persona epoch 类型或把 `ActiveMemorySet.baseEpoch` 标注为 `Epoch`/`PersonaEpoch`（仅类型层，运行时无变化；更新 type-assertions 测试）。**若 Owner 不批准本批碰 contracts**：E6 实现以语义为准（`baseEpoch` 填 Persona epoch），在 §13 登记类型命名债，禁止用 node `contentEpoch` 冒充；实现侧通过单一转换点（runtime read service）避免散落 cast。

**DP1 推荐组合**：C-Fix + B-E7-own + 消费契约 §4.2 +（若允许）D 类型澄清；若不批准 C-Fix 或 D，请 Owner 明确豁免/替代并写入验收记录，不能既不修又声称完全符合 DATA-MODEL §6。

---

## 5. D3：内存易失向量索引（DP3）

### 5.1 落点与接口

- 实现 `packages/memory-graph/src/index/vector-index.ts` 的既有接口（`VectorIndexFactory.open({personaId, dimension, budget})` → session：`upsert/remove/search/close`），并新增 additive 公开导出（如 `createInMemoryVectorIndexFactory`、嵌入端口类型）。不建表、不写 SQLite/文件/日志、无 migration。
- 会话按 persona 隔离；维度固定/校验为正整数（默认 64）；`maxEntries` 默认 5_000（可配，参考 E3 词法预算）；超限拒绝（固定错误码，不静默截断/不无限增长）；`search` 采用确定性余弦相似度（Float32Array，零向量跳过/得 0），排序 `(score desc, fragmentId asc)`，返回 id+score，**不返回/不复制正文**；`remove` 立即删除并清零向量；`close` 清空 Map、标记 closed、后续操作拒绝；向量数组 `fill(0)` 后丢弃。
- 向量条目为敏感派生数据：**仅内存**；日志/错误体/响应永不输出向量；`util.inspect` 不暴露内容（仅 id/维度计数）；测试扫描 DB/`-wal`/日志/异常 response 无金丝雀。

### 5.2 嵌入来源（DP3 选项）

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **A：E6 含确定性本地基线嵌入** | 在 memory-graph/activation 内提供无第三方、无模型的确定性 embedder（如 NFKC + 小写 + 字符/词哈希 n-gram → 64 维 Float32Array 并 L2 归一化）作为 `EmbeddingProvider` 默认实现；可注入替换 | 本批可端到端构建/搜索真实向量；纯代码、无出境、无模型；但语义质量有限（非语义模型，CJK 连续词限制类似 E3 词法），后续 E8/models 可替换 provider | **推荐（若 Owner 要本批有可测语义检索基线）** |
| **B：仅索引数据结构，嵌入生成外部注入** | E6 只实现 store/search/remove/rebuild 与 `EmbeddingProvider` 端口；默认无 provider（向量索引为空，图传播/显式种子仍可工作）；基准/测试注入确定性测试向量；生产嵌入由 E8/models 提供 | 严守 models 外部/嵌入生成非内核职责；但 E6 默认运行不产生真实向量搜索，验收只能以注入 provider 证明索引 | 备选推荐（若 Owner 坚持嵌入生成仅在 E8/models） |
| C：适配器随 read/proposal 传向量 | 改 contracts/新增入站字段与校验/存储路径 | 扩围且需 contracts/新接口，超出 E6，不推荐 | 拒绝（除非另批） |

**DP3 推荐**：A（带 `EmbeddingProvider` 端口隔离，标注"确定性基线非语义模型"；若 Owner 将嵌入生成严格划归 E8，则改选 B，E6 验收仍须覆盖端口注入 + 索引/缓存/金丝雀）。

### 5.3 生命周期与遗忘接口契约（E7 衔接）

- 按需重建：针对 persona 读取/查询时从 `memory-graph` 解密允许节点片段并在内存建索引；缓存需标注 `personaId + contentEpoch + fragmentId`；`contentEpoch` 不匹配即淘汰/重建（§4）。
- `invalidatePersona(personaId)`/`invalidateNode(...)` 清空该 persona/节点向量；`close()` 清理。Persona epoch 变化、遗忘事务、会话关闭（E5 hook 扩展可选）触发清理。
- E7 合同（本批只定义 + 测试钩子，不实现遗忘事务）：真实遗忘删除片段/节点后必须调用/触发 `invalidatePersona`/`invalidateNode` 并销毁密钥；重建只看未删除且 lifecycle 允许的行；E7 验收必须验证"遗忘后向量/派生索引同步删除"（E6 提供可调用失效接口与文档契约，E7 真实事务测试覆盖）。
- 无生产遗忘入口前，E6 只通过真实 SQLite 测试/手动失效钩子验证；不得声称遗忘事务已完成。

---

## 6. D4/D5：只读记忆 API 与 capability 集成（DP4/DP5）

### 6.1 路由与请求/响应

- **路由**：`POST /v1/memory/read`（与 `memory:propose`/`factual:gate` 一致的 POST 风格；请求/响应 JSON；不把内容放 query）；在 `CAPABILITY_POST_ROUTES` 精确注册 `/v1/memory/read`，server 豁免只匹配 `POST` + 精确路径，management Bearer 不被接受；管理路由错误处理器对解析层失败按固定 `ErrorResponse` 映射。
- **请求**：校验 contracts `memoryReadRequestSchema`（strict/additionalProperties:false；`personaId` 合法；`limit` 省略默认 `ACTIVATION_DEFAULTS.maxActiveNodes`（20），上限 128；超出/未知字段 `schema_invalid` 400）。若 DP4 选 B，Schema 增可选 seeds 字段（§6.3）并同批校验。
- **响应**：符合 `memoryReadResponseSchema`；`baseVersion = persona.version`；`activeSet.personaId`、`activeSet.baseEpoch = persona.epoch`（Persona 遗忘代际，按 DP1 语义）；`nodes/edges/fragments` 条数遵守契约上限（nodes≤min(limit,128) 且默认 ≤20；edges≤128、默认 ≤64；fragments≤256 且内部另有片段/总响应字节预算）；仅返回活跃节点及其片段；片段 `text` 为 `EphemeralText.take()` 后的字符串（`x-ephemeral`），**不返回密文/keyId/指针/向量/上游错误详情**；`cache-control: no-store`；不缓存响应对象。
- 只读：不写 events/tasks/notifications/memory三表/activation_states；不调用提交器/遗忘/通知；不读 `factual_records`/Archive。

### 6.2 路由层鉴权/限流顺序与固定错误面（DP5）

固定顺序（失败均不写库、不返回正文/栈/路径）：

1. 精确 `Authorization: Bearer <capability>` 解析失败 → `401 auth_failed`。
2. `registry.authenticate(capability)` 失败（未知/吊销/过期/格式）→ 统一 `401 auth_failed`（不区分原因，防探测）。
3. scope + 单 persona 绑定：必须 `scopes.includes('memory:read')` 且 `personaIds.length === 1`；否则 → `403 untrusted_source`。请求体 JSON 解析后，`body.personaId` 必须等于绑定 persona，否则 → `403 untrusted_source`（与 `memory:propose` 口径一致；多 persona 在签发层已 400，路由守卫保留纵深防御）。
4. 独立 per-capability 令牌桶 `SOUL_MEMORY_READ_RATE_PER_SECOND/BURST`（默认 5/s、burst 10，min 1/max 1000，fallback 规则同 memory-propose；与 stimulus/factual-gate/memory-propose 桶独立）；超限 → `429 rate_limited`。
5. 请求 Schema 严格校验：未知字段/类型/limit 越界/seeds 非法 → `400 schema_invalid`。
6. 业务只读失败/内部故障 → `500 internal_error`；不泄漏任何内部字符串/栈/文件路径/内容。

错误体仅 `{ error: { code, message } }`，code/message 取 contracts 固定表；不新增错误码。`memory:read` 服务不可用或未装配时路由不注册/统一 `internal_error` 固定体。

### 6.3 入口种子（DP4 选项）

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **A：不改 contracts，内核计算基线种子** | 请求仍仅 `{personaId, limit?}`；runtime read service/activation 用确定性非策略基线选取入口种子（例如按节点持久 `accessibility × salience`、`vividness`、近期 `updatedAt` 排序取前 `maxSeeds`，同分按 nodeId），仅作"无外部策略基线" | 零契约改动，立即有可调用只读 API；但**入口种子选择发生内核**，与 E0 §6.1/任务书"入口选择归外部适配器"存在偏离，必须由 Owner 明示接受并在 README 声明"基线退化，不是认知策略"；后续 E8 传种子仍需契约变更 | 仅当 Owner 禁止本批改 contracts 时选用 |
| **B：窄批 contracts 增加可选入口种子（推荐，保边界）** | 在 `memoryReadRequestSchema` 增加可选 `seedNodeIds?: MemoryNodeId[]`（最多 20 个、唯一、合法 ID；不改变现有必填字段；缺省时空活跃集，或由 Owner 明确选择叠加 A 的 fallback）；contracts additive 变更 + 测试；E6 仅把该字段用于种子校验 | 坚持入口选择外部决策；路由只读；需 Owner 批准窄批改 contracts（共享核心）并更新 E1 schema/类型测试；E6 实现仍不依赖模型/正文 | **推荐**（若 Owner 希望严格守 E0 §6.1）；需在实施授权前单独核准并更新 contracts |
| **C：由 runtime/其他内部信号推导种子** | 从最近事件/attention/session 当前状态选种子，无请求字段 | 需读 events/session 并引入隐式耦合/策略，可能引入跨域与隐私面；不透明 | 不推荐 |

> 无论选 A/B，activation `step` 核心 API 必须支持显式种子数组（供未来 P5/P4 cognition 与测试）；HTTP 只映射选定的契约字段。DP4 还需确认：`memory:read` 主观召回对模式①/②均可用（P3 §5.3；不校验 security_mode，不读完整事实）；persona 不存在/绑定不符统一 `untrusted_source`（防探测）；是否要求 persona 为 RUNNING（建议仅要求存在，STOPPED 可读历史主观召回；若 Owner 要求 RUNNING 则加条件并测）。

- **DP4 澄清（2026-12-23，任务书增量）**：入口种子改为适配器 opt-in（`seedMode`），入口策略决定权仍在外部，符合 E0 §6.1，无偏离；原自动 fallback 作废。

### 6.4 读取编排、快照与明文生命周期

1. runtime read service 接收 `{personaId, limit, seedNodeIds?}`：读取 persona（不存在或绑定不符 → 固定拒绝）；记录 `baseVersion/baseEpoch`；种子处理规则固定为：**格式非法（非数组/超 20/重复/非法 ID 形状）→ Schema 层 `schema_invalid`；格式合法但节点不存在、跨 persona 或 lifecycle 不允许 → 不采纳该 seed（不报错、不泄漏存在性）**；过滤后无有效种子则返回合法空活跃集（若 DP4-B 叠加 fallback，则按 Owner 核准的 fallback 规则执行）。
2. 构建图快照：通过 memory-graph 公开读接口分页读取本 persona 节点/边（仅 `ACTIVE/FADING`）；分页遵守 `MAX_LIST_LIMIT`，超过图扫描上限（§3.3 默认 5k/10k）按 id 顺序截断并记元数据；不读片段正文进入 activation。
3. 调用 activation **单次只读 step**（`dtMs=0`、初始激活状态为空，仅用本次有效种子；不继承其他读取请求的激活状态，避免跨请求/跨调用方串扰；P4 连续状态引擎不参与 E6 read API；无持久化）得到活跃节点/边（节点 ≤ `limit`/默认 20）。
4. **快照一致性复核**：在解密片段并返回前重新读取 persona 的 `epoch/version`；若 `epoch` 已变化（遗忘/epoch bump 并发）→ 丢弃活跃集与已解密临时句柄（dispose），返回空活跃集并携带最新 `baseVersion/baseEpoch`，不得返回旧 epoch 的明文；若仅 `version` 变化，最多有界重取快照一次，重取后仍不一致则返回空活跃集＋最新 `baseVersion/baseEpoch`；不无限循环。
5. 对活跃节点按 ordinal 读取片段视图，逐个经 `memory-graph.getFragment` 解密为 `EphemeralText`；每次 `take()` 一次并立即进入响应组装；解密失败（如密钥不可用/损坏）跳过该片段并记录仅元数据警告（不含正文/密钥/指针），节点保留在活跃集但无该片段；不得把密文/指针/异常放响应；`dispose()` 未消费句柄。
6. 组装响应前检查条数/字节预算（防单个大片段撑爆）：内部 `maxResponseBytes` 默认如 256 KiB；超出时按激活分保留节点/片段并截断，记录元数据；不改变 contracts 字段（无 truncated 标志，E1 契约限制）。不得回显正文到日志/异常/缓存。
7. 返回 JSON 后局部变量/临时字符串生命周期由调用者负责（JS string 不可原地零化，不承诺 GC 物理抹除）；`EphemeralText` 内部缓冲已清零；响应文本仅存在本次序列化作用域。

### 6.5 DP5 capability 结论

| 选项 | 内容 | 建议 |
| --- | --- | --- |
| **A（推荐）** | 复用 E4 `adapter_registry`/`scopes_json`/registry 服务与单 persona 签发约束；`memory:read` 独立 scope、独立限流桶；与 `factual:gate` 严格分离（sync 不读 factual/Archive；错误也用同一固定表） | **推荐**；不另造授权源/不使用管理 Bearer；模式①/②均可用主观召回 |
| B：新读授权源/独立 token 文件 | 另建授权机制 | 拒绝（违反 SH-010/E4 复用与单授权源；增面） |

---

## 7. D2 写边界：activation 持久化选项（DP2）

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **A：纯内存，不写盘（推荐）** | activation 状态与向量索引仅进程内存、可重建；不写 `activation_states`；`activation_states` 仓储保留不用；每次读取/未来 tick 从图快照＋种子重建/更新 | 完全满足"高频激活不写盘"/不写权威库；无写事务/单写者/迁移/锁问题；重启丢失、读取延迟重新计算（E6 基准覆盖）；activation 包零持久化依赖；易做金丝雀（DB 无正文） | **推荐** |
| B：批量快照 `activation_states` | 按周期/阈值由 runtime 用 persistence 事务批量 `replaceForPersona`；仍非权威、启动可重建 | 需要额外激活 tick/刷盘调度（E6 无自驱 tick）、写事务与一致性/失败回滚/单写者/清理策略，增加 E6 复杂度；读 API 若每次写快照违反高频不写盘；若仅未来批接入则 E6 实际还是 A | 不推荐；如 Owner 要求可留接口但 E6 不启用 |

> 无论选 A/B：**activation 绝不写 `memory_nodes/memory_edges/memory_fragments/memory_events/tasks`**；不得写检查点/日志正文；读取接口本身不得产生写盘（除 SQLite WAL 读副作用由存储层既有决定）。DP2=A 下 `activation_states` 表继续仅作为 E2 快照原语存在，README 如实登记未被 E6 使用。

---

## 8. Daemon 装配、配置与日志

- 新路由文件 `apps/soul-daemon/src/api/routes/memory-read.ts`：仅做 §6.2 鉴权/绑定/限流/校验与调用注入的 `{ readMemory(input): MemoryReadResponse }` 窄接口；错误码映射固定；`Cache-Control: no-store`；不打印 body/响应/异常原文。
- `server.ts`：`LocalApiServerOptions` 增 `memoryRead?: MemoryReadRouteServices`；`CAPABILITY_POST_ROUTES` 增 `/v1/memory/read`；解析层错误处理器把该路径按固定 `schema_invalid/internal_error` 映射；路由注册仅在 provided 时；不影响既有路由/测试（如现有 daemon 测试对路由列表/错误面有断言，仅做必要最小更新并如实登记）。
- `config.ts`：增 `CONFIG_ENV_VARS.memoryReadRatePerSecond/Burst`（`SOUL_MEMORY_READ_RATE_PER_SECOND`/`SOUL_MEMORY_READ_RATE_BURST`），limits `{min:1,max:1000,fallback:5/10}`；`MemoryReadConfig`/`memoryRead`；配置解析测试枚举/默认/越界。
- `daemon.ts`/`components.ts`：在 API 装配处创建独立 `createAdapterRateLimiter`；构造 memory-graph service（已有 keyProvider 注入，与 E4/E5 共享同一个内存 KeyProvider 实例以复用 E5 生成的片段密钥）、activation 引擎、runtime read service；注入 `memoryRead` 路由服务；关闭时清理内存激活/向量状态并可调用 dispose；不新增 Scheduler handler/任务/自驱 tick。
- 日志 `logger.ts`：新增白名单元数据事件（建议 `memory_read_completed`/`memory_read_failed`/`memory_read_fragment_skipped`/`memory_read_graph_truncated`）与字段（`nodeCount`/`edgeCount`/`fragmentCount`/`readBytes`/`outcome`/`code`/`latencyMs`/`seedCount` 等 ID/计数；不加入任何自由文本/seed 列表/正文/向量）；新增错误码仅允许固定 contracts 码（如 `internal_error`/`untrusted_source`/`rate_limited`/`schema_invalid`/`auth_failed`）；日志白名单默认拒绝未知字段；测试断言日志无正文/令牌/向量。
- readiness/status surface：E6 不改 `SchedulerSurface`/现有状态字段（路由是 capability API，仅在 API RUNNING 时可用）；若 Owner 要求新增 `memoryRead` 可用性字段，需单独列状态面兼容影响（默认不新增，保持既有 daemon 断言不扩）。
- `packages/activation/README.md`、`packages/memory-graph/README.md`（追加 E6 向量/只读能力说明）、`packages/runtime/README.md`、`apps/soul-daemon/README.md` 更新状态与诚实限制；`tools/consumer-check/run.mjs` 增加 activation 导入/导出面断言、真实 SQLite 读链 smoke、向量索引金丝雀、路由能力/错误面 smoke（按实施授权执行）。

---

## 9. D6：性能基准口径（DP6）

### 9.1 建议基准

- **Benchmark A（核心引擎；门槛）**：`activation.step` 纯内存；固定确定性图（默认 1,000 节点 / 5,000 边，按固定 PRNG 种子生成，无网络/无持久层）；种子 20；`maxHops=2`；输出 ≤20 活跃节点；Node `v24.21.0`；预热 100 次后计时 1,000 次；报告 p50/p95/p99/max；门槛 **p95 < 10ms**（对齐"≤20 节点 <10ms" WEAVER v2 建议目标，P4 校准）。
- **Benchmark B（端到端只读 API；信息性/可另定门槛）**：真实 Daemon HTTP loopback＋真实 SQLite＋真实片段解密＋≤20 节点；固定图/真实 SQLite fixture；报告 p50/p95（含 HTTP/解密/响应），默认仅报告不设硬门槛（或 Owner 指定如 p95 < 100ms）；单列以免把 DB/HTTP 误差混入引擎门槛。
- **环境/方法证据**：干净 checkout commit＋Node 版本＋OS/CPU（可脱敏）＋命令＋脚本输出原值＋样本数；benchmark 脚本放 `packages/activation/bench/`（或 `tools/`）并以 `pnpm --filter @soul-harness/activation run bench` 运行；不纳入默认 `pnpm run check` 硬门槛（避免 CI 机器波动假红；若 Owner 要 CI 门禁，可加宽松 smoke 阈值，方案需注明）。独立验收由 Owner 安排审查方在干净 checkout 复跑并附原始输出（实施方报告≠独立证据，纠正 E5 口径）。

### 9.2 DP6 选项

| 选项 | 内容 | 后果 | 建议 |
| --- | --- | --- | --- |
| **A（推荐）** | A 核心门槛 p95<10ms + B 端到端信息性报告；可复现脚本/种子/环境证据；不纳入默认 check 硬门 | 可复现且不因硬件波动误红；完整报告既能验证引擎又能观察真实读链成本 | **推荐** |
| B | 端到端 HTTP+SQLite+解密同样设 <10ms 硬门 | 对 Node/SQLite/机器极敏感，CI/独立复跑易 flake；可能迫使缓存/削弱解密金丝雀路径 | 不推荐（除非 Owner 指定且接受硬件限定） |
| C | 仅手工记录，无脚本 | 不可复现/不可审计，不满足任务书验收 | 拒绝 |

> 默认参数值（§3.3）与基准规模/门槛由 Owner 在 DP6 核准；P4 可校准参数，不改变内核归属。

---

## 10. 测试矩阵与证据口径

> 证据口径（任务书 §5＋E0 §11）：权威路径真实 SQLite/真实 Daemon，禁 mock 冒充；边界测试必须在旧实现上可失败；金丝雀覆盖日志/DB/`-wal`/错误体/检查点（E6 不写检查点）；"能跑通"不算验收；**E6 验收须 Owner 安排独立全链复跑＋金丝雀＋基准，实施方报告≠独立证据**（纠正 E5 口径）。

| 编号 | 测试 | 预期/证据 |
| --- | --- | --- |
| E6-T1 | activation 核心算法（纯单元/属性测试） | 0/1/2 跳传播、方向边、权重/衰减公式、阈值过滤、同分排序/确定性（同输入同输出）、空图/无种子/孤立节点/重复种子/非法参数/非有限数值、Persona epoch 不匹配重置；每次不写任何外部状态 |
| E6-T2 | Hub 抑制＋传播预算＋子图上限 | 构造星型/高连接 hub + 大量节点图：不出现全图点亮（非 hub 边缘节点低分/被阈值过滤）；Hub 节点出边贡献按 `hubFactor` 降低；预算耗尽提前停止且确定性；`maxActiveNodes` 默认/可配（含 `limit` 1/20/128）；超上限按激活分截断；边/片段上限；不泄漏内部预算错误到响应正文 |
| E6-T3 | 高频不写盘/只读证据 | 真实 SQLite/真实 Daemon：重复调用 activation/read 前后各表行数、数据库文件关键行/字节不变；`activation_states` 行数 0；不生成 tasks/events/notifications；不新增文件/wal 无正文；activation/向量状态仅内存（源码检查无 persistence 写调用） |
| E6-T4 | contentEpoch/OPEN 消费契约 | 真实 SQLite：节点 `contentEpoch` 变化（经真实 `memory-graph.updateNode` 显式 `expectedContentEpoch` CAS +1 模拟 E7 替换）后，向量/激活缓存淘汰并重建；同 contentEpoch 命中缓存；Persona `epoch` 变化后整个缓存/活跃集丢弃、旧片段不返回；缓存键/失效断言；旧 E5 值初始策略按 Owner 裁决测试；不自动写节点 |
| E6-T5 | 向量索引内存实现（DP3 选定方案） | 真实解密片段构建/upsert/search/remove/clear/close/budget 上限/维度/空向量/跨 persona 隔离；按 deterministic embedder 或注入 provider 命中/分数排序；close 后拒绝且内存清空；无新表/migration/无 FTS；向量不写日志/错误；遗忘失效接口删除对应条目并可重建 |
| E6-T6 | 只读 API 鉴权/限流/错误面（真实 Daemon） | 缺 capability 401、错/过期/吊销 capability 401、管理 Bearer 401、无 `memory:read` scope 403、persona 不匹配 403、多 persona 签发 400、未知字段/limit 129/seeds 非法 400 `schema_invalid`、burst 429 `rate_limited`、独立桶不挤占 propose/factual/stimulus；固定 `ErrorResponse` 文案；无正文/栈/路径；错误请求不写库 |
| E6-T7 | 真实读链 E2E（真实 Daemon＋SQLite） | 预置真实加密节点/片段/边（经 memory-graph/E5 真实写入或测试真实加密 fixture）＋内存 KeyProvider；`POST /v1/memory/read` 返回 `MemoryReadResponse` 通过 contracts Schema；仅活跃节点/边及片段；片段解密为原文（证明真实 AEAD 往返）且 `x-ephemeral`；响应 `baseVersion/baseEpoch`（Persona）正确；二次请求不因 EphemeralText consumed 失败；跨 persona 数据不出现在响应；模式①/②均可用主观读取，不读取 factual/Archive |
| E6-T8 | 明文一次性/金丝雀/日志 | 片段中植入唯一金丝雀：响应明文按 `x-ephemeral` 返回一次；扫描 `soul.db`/`-wal`/`-shm`/日志/错误体/任务 payload/检查点/缓存内部结构均无金丝雀；密文/密钥指针不出响应；解密失败（无钥/损坏）跳过片段、日志只有元数据、错误体固定、无金丝雀；`cache-control:no-store`；重复读重新解密无明文缓存 |
| E6-T9 | 遗忘/E7 失效接口契约 | 真实 SQLite 模拟片段/节点删除＋keyProvider.invalidate＋调用 E6 失效钩子：向量/激活缓存条目消失、后续读不含已删节点/片段、无金丝雀；Persona epoch bump 后旧活跃集被丢弃/不返回旧明文；文档记录 E7 必需调用契约（E6 不实现真实遗忘事务） |
| E6-T10 | 分页/快照上限/边界 | >500 节点/边跨页读取正确（键集分页）；图快照达到扫描上限时确定性截断并日志元数据、响应仍合法且 ≤20 节点；空 persona/无记忆/无种子（按 DP4 选择）响应合法空集；limit 边界；片段字节预算截断行为；跨 persona seed/不存在 seed 不泄漏存在性 |
| E6-T11 | 性能基准（DP6 选定口径） | 可复现脚本/固定种子/固定环境记录；核心引擎 p95 <10ms（≤20 活跃节点，1,000 节点/5,000 边）；端到端报告延迟/内存；原始输出入 PR/验收证据；独立审查方干净 checkout 复跑（Owner 安排）结果一致或说明环境差异 |
| E6-T12 | 回归/干净 checkout/consumer-check | E1–E5 既有测试全绿（仅允许因明确状态面/依赖新增做最小更新并逐条登记，不得改 E2/E3/E4/E5 行为断言绕过）；新增包导出白名单/子路径负例；consumer-check 真实 SQLite 读链 smoke＋activation 导入/类型负例；干净 checkout Node `v24.21.0` `pnpm run check` exit 0（记录 files/tests/skipped）；README 状态与限制诚实 |
| E6-T13 | 防绕过/边界自检（必须能在旧实现失败） | 若读链路偷写 `activation_states`/memory 表则 T3 失败；若路由漏 scope/管理 Bearer 被接受则 T6 失败；若 Hub 抑制/预算缺失则 T2 全图点亮断言失败；若缓存不按 contentEpoch/Persona epoch 失效则 T4/T9 失败；若响应/日志泄漏正文或密钥则 T8 失败；若跨 persona 未过滤则 T7/T10 失败；若未实现向量/只读切面则 T5/T7 失败；源码审查清单（TRUST-BOUNDARIES §10）逐项回答 |

---

## 11. 允许修改文件清单、共享核心标记与回滚

### 11.1 允许修改（获实施授权后；按 DP 裁决细化）

- **新建**：`packages/activation/**`（`package.json`/`tsconfig*.json`/`vitest.config.ts`/`src/**`/`test/**`/`README.md`/可选 `bench/**`）。
- **additive**：`packages/memory-graph/src/index/vector-index.ts`＋新增向量/嵌入实现文件、`src/index.ts`（导出 additive）、`test/vector-index*.test.ts`、`README.md`；不改 E3 既有方法/AAD/KeyProvider/测试预期。
- **共享核心（先方案后审查）**：`packages/runtime/src/memory/read-service.ts`＋相关类型/测试/`README.md`；若 DP1 选 C-Fix，包含 `packages/runtime/src/memory/submitter.ts` 的 `contentEpoch=1` 小修＋对应测试；若 Owner 将 E5 O-1/O-2 纳入 E6，包含 `packages/runtime/src/memory/submitter.ts` 的失败清理小修＋竞态测试。`packages/runtime/package.json` 增 activation workspace 依赖。
- **`apps/soul-daemon`**：新增 `src/api/routes/memory-read.ts`；修改 `src/api/server.ts`、`src/config.ts`、`src/daemon.ts`、`src/logger.ts`、可选 `src/components.ts`＋`test/**`、`README.md`。
- **工具/根**：`tools/consumer-check/run.mjs`（及必要时 tsconfig/package 入口）；根 `package.json`/`pnpm-lock.yaml` 仅 workspace link（activation、runtime/daemon 依赖）；根 devDependencies 增 `@soul-harness/activation` 以支持测试导入（如需要）。
- **文档**：`docs/SH-013-E6-PLAN.md`（本稿）；实施后经 Owner 同意更新 `docs/PLAN.md` 状态行与各 README；验收记录另落 `docs/reviews/`（按既有签署流程，不代签）。
- **需 Owner 额外窄批（未批不得改）**：
  - `packages/contracts/**`：仅当 DP4 选 B（additive read request seeds 字段）和/或 DP1-D 类型澄清；必须列明 Schema 变更与 E1 测试更新，无迁移影响。
  - `packages/persistence/src/**`：仅 DP2 选 B（批量快照）才需要；默认 DP2-A **不改 persistence**、不碰 migrations。
  - `packages/memory-graph/**` 的写原语（若 DP1 选 B-E6-impl）。
  - E5 O-1/O-2 若纳入 E6：`packages/runtime/src/memory/submitter.ts`＋测试。

### 11.2 明确禁止

`packages/persistence/migrations/**`、已提交 migration、`docs/architecture/**`、`docs/adr/**`、`docs/P3-MEMORY-PLAN.md`、`reviews/**` 未获 Owner 同意不得修改；不得新增第三方依赖/工具链来源；不得创建常驻 `memory_fts`/向量表/migration；不得实现 E7 遗忘事务/墓碑/检查点/E8 适配器/隐私过滤/P4/P5；不得在事务内做 IO/模型/网络；不得日志/错误体/检查点输出正文/密钥/向量；不得 push main/auto-merge；不得代签。

### 11.3 回滚说明

- **无 migration**：回滚实现提交即可移除 activation 包、路由、配置/依赖与内存向量实现；已写权威数据不变（E6 不写权威表），进程重启即清除任何内存激活/向量状态。
- 若 DP1 C-Fix 改了 E5 新建节点 `contentEpoch` 初始值：回滚恢复旧初始化行为；已存在行不回写；无 schema 变化。若 contracts 窄批已合入：需同步回退 contracts 与消费端（接口 additive，回滚不影响既有 wire 兼容；若字段被外部使用需按变更管理）。
- 路由卸载后 E1 既有读 Schema/其他路由不受影响；`memory:read` capability 仍可签发但不被任何路由接受（失败关闭）；`activation_states`/memory 表不变。
- 若 Owner 选 DP2-B（不推荐）：回滚需额外清理 `activation_states` 快照行并说明非权威缓存可重建。

---

## 12. 需 Owner 拍板事项汇总（DP1–DP6＋附加确认）

| 编号 | 需裁决/确认 | 选项与建议 |
| --- | --- | --- |
| **DP1（硬）** | contentEpoch 语义与 `OPEN-SH013-E3-01` 闭合；正文替换 bump 归属；E6 消费契约 | 语义严格分离（Persona epoch vs node contentEpoch）；建议 **C-Fix（新节点 contentEpoch=1，小改 E5 submitter）＋B-E7-own（E7 实现替换 bump，E6 消费契约/测试）**＋若允许 D（contracts `baseEpoch` 类型/语义澄清）；若不批准 C-Fix/D，请明确豁免或替代方案，不能假装合规 |
| **DP2** | activation 写边界 | **A 纯内存不写盘（推荐）**；B 批量快照 activation_states（不推荐，需额外 tick/写入/清理） |
| **DP3** | 向量索引与嵌入来源 | A E6 含确定性本地基线嵌入（推荐，带 EmbeddingProvider 端口，非语义模型）；B 仅索引数据结构、嵌入外部注入（若 Owner 坚持嵌入归 E8/models）；C 拒绝 |
| **DP4** | 只读 API 契约＋入口种子 | 路由建议 `POST /v1/memory/read`；入口种子建议 **B 窄批 contracts additive `seedNodeIds?: MemoryNodeId[]`（≤20 唯一）**（保 E0 §6.1 外部策略，需 Owner 批准改 contracts）；若禁止改 contracts 则 A 内核确定性基线种子（Owner 明示接受偏离）；另确认模式①/②均可用、persona 存在即可读（不强制 RUNNING）、格式非法 `schema_invalid` 与无效/跨 persona seed 静默不采纳且不泄漏存在性 |
| **DP5** | `memory:read` capability 集成 | **A 复用 E4 scopes_json/registry＋单 persona 绑定＋独立限流桶（推荐）**；与 `factual:gate` 分离；错误 `untrusted_source` 403 口径；rate 默认 5/s burst 10 是否接受 |
| **DP6** | 性能基准口径 | **A 核心引擎 p95<10ms（1,000 节点/5,000 边，≤20 活跃节点）＋端到端信息性报告（推荐）**；B 端到端硬门槛；C 拒绝；确认默认参数 §3.3 与 P4 校准 |
| **附加 1** | E5 O-1/O-2 归属 | 建议单独维护批（不阻塞 E6 方案）；若 Owner 纳入 E6，实施前窄批修改 runtime submitter（O-1 失败清理/O-2 竞态注入测试）并计入 E6 改动面 |
| **附加 2** | E4 F4（memory-graph randomBytes 公开面） | E6 只读 API 不暴露 `randomBytes`/KeyProvider/密文/密钥指针；F4 仍遗留但未扩大暴露面；建议维持现状并登记，或 Owner 授权另批收敛公开注入面 |
| **附加 3** | 实现基线/分支/审查方 | 请钉死实施基线 commit（当前 main `daa6ce0` 或实施时最新 main）、指派独立审查方；方案预审通过后另行授权实现；禁 push main/auto-merge |

---

## 13. 已知限制 / 状态诚实（预登记）

- 本稿只是方案，未实施；**不得声称"认知循环/记忆功能/联想/遗忘已完成"**。即使实施验收通过，也只可写"activation 数值引擎与只读主观记忆召回 API 已落地"；activation 仅数值引擎，认知策略外部；只读 API 仅主观召回（非事实检索/编织渲染）。
- **E5 密钥限制继承**：E5 K-A 密钥仅进程内存、重启后不可解；E6 只读 API 在重启后可能无法解密片段（按设计跳过并登记），不修复持久密钥托管（E7/Daemon 归口）。
- **E7 未实现**：真实遗忘事务/墓碑/epoch 提升/WAL checkpoint 未落地；E6 只提供消费契约、缓存失效钩子与模拟测试；遗忘后金丝雀恢复由 E7 验收承担；不得把 E6 失效测试当 E7 真实遗忘完成。
- **派生缓存/向量**：仅进程内存；重启/epoch 变化/手动失效后重建；图快照分页与扫描上限可能截断大图（元数据日志）；`maxActiveNodes` 默认 20 可配至契约 128，WEAVER 推荐上限/预算 P4 校准；无随机探索/持续多焦点。
- **E1 契约限制**：read 响应无 truncated 字段/无片段字节字段；若 DP4-A 选择内核基线种子存在与 E0 §6.1 的偏离；`baseEpoch` 品牌类型若未澄清存在类型债；请求无查询文本/实体种子（除非 Owner 批 DP4-B 增字段）。响应片段明文在 JSON 中为一次性在途明文（`x-ephemeral`），调用方/序列化层不能保证 GC 物理抹除（JS string 不可原地零化）。
- **E5 已知限制不变**：无持久 memory Outbox、会话关闭无生产入口、幂等 O(N)、contentEpoch/替换一致性按 DP1 处置；E5 观察项 O-1/O-2 若未纳入 E6 仍遗留；E4 F4 仍遗留（评估见附加 2）。
- **性能**：基准依赖机器/Node 版本；核心 <10ms 不等于端到端延迟；端到端报告仅信息性（DP6-A）；CI 默认不设硬件敏感硬门。
- **隐私/边界**：memory-graph `updateNode` 直接替换 payload 不自动 bump 是 E3 既有行为；E6 不调用该写路径；未来任何替换路径若不按 §4 合同 bump 会导致缓存不失效（登记为 E7/调用方义务，E6 测试覆盖合规 bump 路径）。

---

## 14. 流程与后续（待 Owner 指令）

1. 将本方案稿提 PR（`docs/sh013-e6-plan`），由 Owner 指派的独立审查方预审（重点：DP1 硬闭合、activation 公式/默认、向量/缓存生命周期、读 API 授权/明文边界、性能口径）。
2. Owner 预审后核准 DP1–DP6＋§12 附加确认，钉死实施基线并**另行授权实现**（此前不写代码/不改 contracts/migrations/package）。
3. 授权后按批次实现：activation/向量→runtime read service→Daemon 路由/config/日志→测试/consumer-check/README→干净 checkout Node `v24.21.0` 全量 `pnpm run check`。
4. 提实现 PR（四要素：影响面/回滚/迁移说明/E7 衔接；引用 SH-013 E6）；独立审查逐行审查；Owner 合并。
5. 独立验收（Owner 安排）：干净 checkout 全链复跑＋金丝雀＋benchmark 原始证据；实施方报告不等于独立证据；验收记录按既有流程签署（不代签）。
