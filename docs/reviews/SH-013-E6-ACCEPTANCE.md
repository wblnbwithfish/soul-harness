# SH-013 E6 — activation 数值引擎与只读主观召回 API 审查留痕与验收记录

日期：2026-12-23
批次：SH-013 E6（activation 数值引擎 · 只读主观召回 API；最终 DP 落定）
方案：`docs/SH-013-E6-PLAN.md`（方案稿提交 `36033c2`；PR `#38`，合并 `cec1680`）
交付：分支 `feature/sh013-e6-activation-read`，PR `#39`；代码 tip `f3cd24bc78effea7b0fe0b7e607bcdc36be0ee6a`（`d4c3749` → `f3cd24b`）；合并 `6e47770fe854fbfb22ee5667819789aeab984925`（2026-12-23T01:27:51+08:00）
基线：Gitee `main` post-E5（`daa6ce01ea54cc9cd73fef0af56d40e226b66727`；含 E5 验收记录 PR `#37`）
性质：**审查留痕 + 验收记录**；Owner 已签署（PASS，2026-12-23；按 Owner 书面指示落盘）。本记录不修改业务代码、contracts、migration、架构文档或 ADR；结论按 Owner 指示落盘。**A1 验收记录已由 Owner 签署生效。**

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **PR `#39` 已合并**：`f3cd24b`（contracts 窄批＋C-Fix＋E6 实现）；合并提交 `6e47770`（2026-12-23T01:27:51+08:00） | Gitee PR `#39`；`6e47770` 父提交含方案稿 PR `#38`（`cec1680`）；`git diff f3cd24b 6e47770` 为空 |
| 独立审查 | **源码级逐行 PASS（无已证实缺陷）** | 源码逐项复核见 §5；独立审查方未独立复跑（Owner 已裁决豁免，见 §2） |

> **增量修订（2026-12-23，PR #42，任务书 `SH-013-E6-IMPL-TASKBOOK` + DP4 澄清）**：DP4 为适配器 opt-in `seedMode`（默认 `explicit` 仅显式种子、无自动 fallback；`baseline` 显式选择时才用内核确定性基线）；DP5 为 capability 缺失/过期/撤销/未知/错 scope → 403 `untrusted_source`、管理 Bearer → 401 `auth_failed`；响应 schema 增加 additive `truncated?`/`fragmentBudget?`。§3/§5/§6 中与本修订不一致的旧表述以 §10 为准；本轮增量待审查与 Owner 确认。
| Owner 签署 | **已签署（PASS，2026-12-23）** | §9 签署表；按 Owner 2026-12-23 书面指示落盘 |

**PR `#38` 状态说明（A3）**：经 Gitee API 核实，PR `#38` 已处于 `merged` 状态（合并 `cec1680`，2026-12-23T01:27:34+08:00），方案稿 `36033c2` 内容已入库；不再存在待关闭的 open PR `#38`，无需也无法再执行关闭操作。方案稿已被 PR `#39` 的实现承接并 superseded。

## 2. 证据口径声明（强制、如实）

- **验收依据**＝实施方干净 checkout（`core.autocrlf=false`、Node `v24.21.0`）全链 `pnpm run check`（format / lint / typecheck / test / build / consumer-check）**exit 0**；测试 **142 files / 1581 passed / 9 skipped**；核心引擎基准 **p95≈6.97 ms / 7.20 ms（<10 ms）**（§6 原始口径）。
- **无独立复跑环境，未做独立第三方复跑，不冒充独立复跑证据**（Owner 已裁决豁免）。
- 独立审查结论为**源码级逐行 PASS（无已证实缺陷）**；Owner 已于 2026-12-23 签署（PASS，见 §9）；本记录不写“独立复跑通过”。
- 实施方报告≠独立证据；以上数据如实记自实施方干净 checkout 实测及审查记录。

## 3. D1–D6 核对（最终 DP 落定）

| 项 | 落定方案 | 结论 | 证据 |
|---|---|---|---|
| D1 contracts additive 非破坏＋`baseEpoch` PersonaEpoch 品牌 | DP4-B + DP1-D | PASS | `packages/contracts/src/memory/types.ts`：`PersonaEpoch` 品牌；`ActiveMemorySet.baseEpoch: PersonaEpoch`（线协议仍 integer）；新增 `MemoryReadRequest.seedNodeIds?: MemoryNodeId[]`；`schemas/memory.ts` 约束 array、maxItems 20、uniqueItems；README/type-assertions 同步；兼容负例覆盖无 seed/空 seed/1 seed/20 seeds 合法与 21/重复/错误形状/非数组非法，品牌负例覆盖 `PersonaId` 不可作 seed、`PersonaEpoch` 与 `ContentEpoch` 不可混用；无破坏性线协议变更 |
| D2 C-Fix `contentEpoch=1` 双代际 | DP1（C-Fix + B-E7-own） | PASS | `packages/runtime/src/memory/submitter.ts` 新建节点 `contentEpoch = 1`，与 `personas.epoch` 分离；`memory-submitter.test.ts` 增加 persona epoch=2 时新节点仍 `contentEpoch=1` 回归测试；无 migration；E5 其余行为回归保全；正文替换 bump 明确归 E7 |
| D3 activation 纯内存不写权威 | DP2-A | PASS | 新包 `@soul-harness/activation`：确定性 `stepActivation`/`createActivationEngine`，无 persistence/内容读取/IO/网络/第三方运行时依赖；默认参数、惰性衰减、1–2 跳传播、阈值、Hub 抑制、传播预算、子图/种子上限；测试与 E2E 断言无权威表写入、无 `activation_states` 写入；无新 migration |
| D4 只读 API 授权/防探测/一次性明文 | DP4-B + DP5-A | PASS | `POST /v1/memory/read`：capability `memory:read`、管理 Bearer 401 `auth_failed`、无 scope/跨 persona/多 persona 绑定统一 403 `untrusted_source`、`schema_invalid` 400、独立限流 429 `rate_limited`、`internal_error` 500 固定错误面、`Cache-Control: no-store`；仅使用显式 `seedNodeIds`，不存在/跨 persona/非 ACTIVE/FADING seed 静默不采纳；活跃节点片段经真实 `memoryGraph.getFragment` 返回 `EphemeralText.take()` 一次性明文并 `dispose()`；不写权威库/activation_states；真实 Daemon E2E 覆盖跨 persona 隔离、无写盘、磁盘/日志金丝雀=0 |
| D5 向量内存易失＋失效钩子 | DP3-A | PASS | `memory-graph` 实现 `createInMemoryVectorIndexFactory`、`openVectorIndexSession`、`createDeterministicEmbeddingProvider`（`deterministic-hash-v1` 非语义基线 64 维默认）、`createVolatileVectorIndexCache`、`EmbeddingProvider` 端口；纯内存无表/无 migration；cosine 搜索只返回 `{fragmentId, score}`；替换/删除/关闭 `fill(0)`；预算 `memory_index_budget_exceeded`、关闭 `memory_index_session_closed`；缓存指纹 `baseEpoch + nodeId/contentEpoch/lifecycle + fragmentId@ordinal`（不含正文），变化/失效关闭重建；`invalidatePersona/Node/Fragment` 钩子；真实 SQLite 解密金丝雀与 `contentEpoch` bump/key invalidate/epoch 变化失效测试；不参与 E6 HTTP 读路径 |
| D6 OPEN 消费契约闭合 | OPEN-SH013-E3-01（E6 承接部分） | PASS | E6 已闭合“初始化 `contentEpoch=1`＋消费契约/失效钩子/真实测试”：见 D2/D5 与 `runtime/test/memory-read-service.test.ts`（epoch 变化丢弃活跃集、version 变化重试一次）、`memory-graph/test/vector-index.test.ts`（`contentEpoch` bump CAS、易失缓存指纹失效/重建）、`memory-submitter.test.ts`；正文替换 bump 归 E7（见 §3.1） |

### 3.1 OPEN-SH013-E3-01 结转登记（A2）

- **E6 已闭合**：“初始化 `contentEpoch=1`＋消费契约/失效钩子/真实测试”——E5 submitter 新节点 `contentEpoch=1`；contracts `baseEpoch` 语义澄清为 Persona epoch；memory-graph 向量缓存指纹含节点 `contentEpoch` 与 `baseEpoch`、`invalidateNode/invalidateFragment/invalidatePersona` 钩子、真实 SQLite 失效测试；runtime read service 的 epoch/version 快照一致性与丢弃/重试测试。
- **正文替换 bump 归 E7**：E6 不实现正文替换写入，不越界修改 E3/E7 写路径；E7 必须在替换正文的事务中强制 `contentEpoch + 1` CAS 并调用消费端失效钩子。
- **最迟决策阶段＝E7 任务书冻结**；不得再无主推迟。登记状态：E6 部分闭合；替换 bump 项结转 E7，保留 OPEN-SH013-E3-01 跟踪直至 E7 任务书冻结。

## 4. 范围与红线

- **无新 migration**：迁移仍为 `0001–0011`（clean checkout 测试断言 currentVersion=11）；无新增 `.sql`；不建常驻明文 FTS/向量表。
- **未触碰**：`adapter-sdk`、`stimuli` 路由/链路、`factual-gate` 路由未改动（`git diff daa6ce0..6e47770 --name-only` 核对）；`docs/architecture/**`、`docs/adr/**`、`docs/P3-MEMORY-PLAN.md`、`reviews/**` 未改动；E5 O-1/O-2、E7/E8/P4/P5 未在 E6 实现。
- **零第三方运行时依赖**：`pnpm-lock.yaml` 仅新增 workspace importer/dependency links（`@soul-harness/activation`、runtime → activation、daemon → memory-graph），无新第三方运行时包；无关 `agent-base` 条目已恢复；`pnpm install --frozen-lockfile --offline` 通过。
- **模块边界**：`activation` 依赖仅 `contracts + memory-graph`；向量索引与易失缓存仅在 `memory-graph` 进程内存；runtime 仅新增已授权 `@soul-harness/activation` workspace 依赖；Daemon 复用同一注入式 `KeyProvider` 装配 `memory-graph` 与 read service，不新增任务 Handler/认知循环。
- **变更概览**：47 个文件（相对 `daa6ce0`），包括 contracts 窄批、E5 C-Fix、新包 activation、memory-graph 向量索引/嵌入/缓存、runtime read service、Daemon `POST /v1/memory/read`（路由/config/logger/装配）、测试/consumer-check/README；`packages/activation` 含基准脚本。

## 5. 审查留痕（源码级逐行复核）

复核对象：`f3cd24b`（与合并 `6e47770` 的 E6 业务文件一致；`git diff f3cd24b 6e47770` 为空）。结论：**源码级逐行 PASS（无已证实缺陷）**。

| 审查点 | 结论 | 核对要点 |
|---|---|---|
| contracts 窄批兼容性 | 通过 | `PersonaEpoch` 仅类型层品牌，响应线协议 `baseEpoch` 仍 integer；`seedNodeIds?` 可选，缺省/空数组合法，既有请求不变；schema strict `additionalProperties:false`、maxItems 20、uniqueItems、nodeId 格式；type-assertions 与兼容/品牌负例覆盖；README 说明 additive 无破坏性变更 |
| C-Fix 双代际与 E5 回归 | 通过 | submitter 新节点 `contentEpoch=1`；persona `epoch` 仍独立推进；回归测试断言 persona epoch=2 时新节点仍 1；替换 bump 未在 E6 偷渡实现；E5 其余行为/测试不变 |
| activation 算法与边界 | 通过 | `stepActivation`/`createActivationEngine` 参数校验、默认值/上限、惰性衰减 `0.5^(dt/halfLife)`、frontier 同步按跳传播、边因子含 weight/gain/confidence/decay、Hub factor、阈值过滤、种子 max 聚合/截断、结果排序、活跃节点/边/片段/种子/传播预算上限；拒绝跨 persona/自环/重复边；生命周期过滤；纯内存、无写盘、无内容读取；8 tests 通过 |
| 向量索引/嵌入/缓存 | 通过 | 内存向量维度/预算/关闭错误固定；upsert 复制向量、替换/删除/关闭 `fill(0)`；search 只返回 `{fragmentId, score}` 不含正文/向量；`openVectorIndexSession` 分页读取真实节点仅 ACTIVE/FADING，解密 `EphemeralText` 取一次并丢弃；解密失败按已知码跳过；缓存指纹不含正文；`contentEpoch`/`baseEpoch`/生命周期/密钥失效/遗忘变化触发关闭重建；`invalidateNode/Fragment` 参数校验与关闭；5 tests 通过；索引/缓存不参与 HTTP 读路径 |
| runtime read service | 通过 | 严格 ajv（含 `x-ephemeral` keyword）与绑定交叉校验；缺省/空/无效 seed 合法空集，格式非法 `schema_invalid`；不存在/跨 persona/非 ACTIVE/FADING seed 静默不采纳；`limit` 默认 20 作 `maxActiveNodes`；图快照分页与截断元数据；`dtMs=0` 单次激活；重读 persona：epoch 变化丢弃活跃集并返回最新 base 值，version 变化重试一次仍不一致返空集；片段逐节点解密一次、跳过失败、片段≤256、响应≤256KiB；无权威写入；`MemoryReadError` 固定错误；6 tests 通过 |
| Daemon 路由/授权/装配/日志 | 通过 | `memory-read.ts`：Bearer→authenticate→`memory:read` scope＋单 persona 绑定→独立 per-capability 限流→readService；管理 Bearer 不被接受；固定错误映射与 `Cache-Control: no-store`；server 精确路径豁免与 error handler 同步；config 可选 env 默认 5/s burst 10（范围 1–1000 fallback）；daemon 用同一 `KeyProvider` 建 memoryGraph/readService；logger 白名单仅元数据事件/键，无正文/密钥/密文；真实 E2E 2 tests 通过（含 `[1, 0.45]` 激活、二次读、无写盘、跨 persona、429、金丝雀=0） |
| 测试/consumer-check/README | 通过 | 新包/路由/向量/真实 SQLite smoke 与负例加入 consumer-check；E3 边界测试仅按 DP3-A 允许 `createVolatileVectorIndexCache` 公开导出；runtime allocator 边界测试允许已授权 activation 依赖；memory-graph/runtime/daemon/activation README 状态与限制诚实；未发现声称范围外能力 |
| 红线/范围 | 通过 | 无新 migration（0001–0011）；adapter-sdk/stimuli/factual-gate 未触碰；无新第三方运行时依赖；docs/architecture、docs/adr、P3-MEMORY-PLAN、reviews 未改；仅授权文件清单内变更 |

## 6. 验证与证据（实施方干净 checkout 实测）

- 干净 checkout 提交物 `f3cd24b`（`git -c core.autocrlf=false clone`；Node `v24.21.0`）：
  - `pnpm install --frozen-lockfile --offline` 通过；
  - `pnpm run check` **exit 0**：`format:check` / `lint` / `typecheck` / `test` / `build` / `check:consumer` 全过；
  - 测试摘要：**142 test files passed (142)；1581 tests passed，9 skipped（1590）**；
  - `consumer-check ok`：包含 memory-graph vector、E5 submitter、E6 activation/read/vector 真实 SQLite smoke 与负例。
- 核心引擎基准（干净 checkout，Node `v24.21.0`，`bench/run.mjs`：1000 nodes / 5000 edges / 20 seeds / 2 hops，100 warmup + 1000 iterations）：
  - 第一轮：activeNodes=20（≤20），p50=6.0189 ms，**p95=6.9743 ms（<10 ms）**，p99=9.1932 ms，max=13.8339 ms；
  - 第二轮：p95=7.2015 ms（仍 <10 ms）；
  - 端到端信息性报告不构成硬门（DP6-A）。
- PR `#39` 合并记录：2026-12-23T01:27:51+08:00（合并提交 `6e47770`）；方案 PR `#38` 合并记录：2026-12-23T01:27:34+08:00（`cec1680`）。
- **独立审查方未独立复跑**；以上为实施方干净 checkout 实测证据，不冒充独立复跑证据。

## 7. 状态声明与保留项登记

- **状态诚实**：本记录验收范围仅 SH-013 E6；只可表述为 **“activation 数值引擎＋只读主观召回 API 已落地”**；**不声称**记忆功能、认知循环、遗忘、P4/P5、自动召回策略或生产语义嵌入已完成。
- **E5 O-1/O-2（B 维护批）**：不阻塞 E6；单独维护批另开 PR，先方案后审查（共享核心 submitter）：B1 中途加密失败孤儿密钥清理＋无残留注入密钥负例；B2 precheck-vs-commit 并发 version 变化竞态测试（双连接/故障注入、不 mock 权威 SQLite）。
- **E4 F4（D1）**：`memory-graph` `randomBytes` 公开面维持登记，不改代码；另批收敛由 Owner 决定。
- **E5 继承限制（D2）**：K-A（重启不可解）、O-A（无持久 Outbox）、C-A（无会话关闭生产入口）等维持登记，不属 E6。
- **E7/E8 衔接**：正文替换 `contentEpoch + 1` CAS、遗忘事务/墓碑/epoch bump/检查点/金丝雀恢复、持久密钥与缓存/激活失效接线归 E7；生产语义嵌入归 E8。
- **P3 末 doc-sync（C）**：PLAN/README 总文档口径回填、`docs/SH-013-E3-PLAN.md` 入库、`soul-harness-backup.bundle` 处置均属 Owner 已延后的 P3 末批次，本记录不执行这些事项。
- `activation_states` 表保持未使用（DP2-A）；激活状态与向量索引/缓存均进程内易失，重启即空。

## 8. 关联记录

- [SH-013 E6 实施方案](../SH-013-E6-PLAN.md)（方案稿 `36033c2`；PR `#38` 已合并 `cec1680`）
- [SH-013 E6 PR #39](https://gitee.com/wblnn/soul_-harness_2.0/pulls/39)（已合并 `6e47770`，代码 tip `f3cd24b`）
- [SH-013 E5 验收记录](SH-013-E5-ACCEPTANCE.md)（已签署；本记录不改其内容）
- [SH-013 E3 验收记录](SH-013-E3-ACCEPTANCE.md)（已签署；本记录不改其内容）
- [SH-013 E4 方案与 P0 签署](../SH-013-E4-PLAN.md) §16（已签署，不修改）

## 9. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-23 | Owner 书面指示；按 Owner 授权代为录入签署 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-23 的书面指示落盘；Owner 签署生效（PASS，2026-12-23）。**

## 10. 任务书增量修订（SH-013-E6-IMPL-TASKBOOK，2026-12-23，PR #42）

依据 Owner 下发的 `SH-013-E6-IMPL-TASKBOOK` 实施授权（增量）；本节记录对 §3/§5/§6 旧口径的修订，不改变原 E6 已合并记录与 Owner 原签署。增量内容待本轮 PR #42 审查及 Owner 确认。

1. **DP4 入口种子（最终澄清：适配器 opt-in）**：保持 contracts additive `seedNodeIds?: MemoryNodeId[]`（≤20 唯一、`additionalProperties:false`），并新增可选 `seedMode?: 'explicit' | 'baseline'`（默认 **`explicit`**；旧请求不带该字段仍合法且行为＝仅显式种子，无破坏性）。`explicit`：只用合法显式 `seedNodeIds`，缺省/空/全部无效返回合法空活跃集，**无自动 fallback**；`baseline`：仅当适配器显式 opt-in 时才用内核确定性基线种子（忽略 `seedNodeIds`）——仅从绑定 persona 图快照的 `ACTIVE`/`FADING` 节点中按 `accessibility × salience` 降序、`vividness` 降序、`updatedAt` 降序、`nodeId` 字典序升序取前 `maxSeeds`（默认 20，`activation=1`），入口策略决定权仍在外部适配器（符合 E0 §6.1）。不存在/跨 persona/非 ACTIVE/FADING 显式 seed 仍静默不采纳；无候选节点时返回合法空活跃集。已同步计划书 DP4 澄清（“原自动 fallback 作废”）、默认无 fallback/opt-in 基线/旧请求兼容测试及真实 Daemon E2E。
2. **DP5 固定错误面**：`POST /v1/memory/read` 上 capability 缺失、过期/撤销/未知、错 scope、跨 persona 绑定统一 403 `untrusted_source`（固定防探测文案）；管理 Bearer 打 read 保留 401 `auth_failed`（路由通过管理 token verifier 区分，不复用 capability 授权）；`schema_invalid` 400、独立 per-capability 限流 429 `rate_limited`、`internal_error` 500、`Cache-Control: no-store` 不变。真实 Daemon E2E 覆盖缺失/过期/错 scope/persona 不符 403 与管理 Bearer 401。
3. **响应 schema additive 字段**：contracts `soul.memory.read.response.v1` 增加可选顶层 `truncated?: boolean` 与 `fragmentBudget?: { maxFragments, maxBytes, returnedFragments, returnedBytes, truncated }`（`additionalProperties:false`，`maxFragments`/`returnedFragments` ≤256）；旧 `{ baseVersion, activeSet }` 响应仍合法；runtime read service 返回预算结果与截断聚合布尔，含 epoch/version 丢弃空集路径；contracts/type-assertions/consumer-check/runtime/Daemon 测试同步。无破坏性线协议变更。
4. **红线保持**：无新 migration（仍 0001–0011）；不写权威记忆表/`activation_states`；无新第三方依赖；不改 adapter-sdk/stimuli/factual-gate；E4 F4、E5 K-A/O-A/C-A 仅登记；状态口径仍仅为“activation 数值引擎＋只读主观召回 API 已落地”（含上述任务书增量），不声称记忆功能/认知循环/遗忘/P4/P5 完成。
5. **增量验证（实施方证据，如实）**：seedMode 澄清后在本工作区（`F:`，Node `v24.14.1`，engine warning）运行 `format:check` / `lint` / `typecheck` / `runtime build` / `check:consumer` 全部通过；contracts 240 tests（12 files）、runtime read-service **8 tests**、Daemon E6 E2E **3 tests** 通过；全量 `vitest run --testTimeout=15000` **142 files / 1584 passed / 9 skipped（1593）**。说明：本机并发 SQLite 环境下 `pnpm run check` 中全量测试偶发无关 5s 默认超时（persistence/runtime/stimuli 旧测试），失败单测在默认超时下单独复跑均通过；本轮全量测试以 `--testTimeout=15000` 通过（未修改仓库测试超时配置）。此前自动 fallback 增量版本曾在干净 checkout（`core.autocrlf=false`、Node `v24.21.0`）通过 `format:check`/`lint`/`typecheck`/`build`/`check:consumer` 及全量 142 files / 1583 passed / 9 skipped；核心基准 Node 24.21.0 p95=7.0745 ms（<10 ms；activation 未改）。seedMode 澄清后未再于 Node 24.21.0 干净 checkout 复跑；无独立第三方复跑，不冒充独立证据（Owner 已裁决豁免）；增量待本轮审查与 Owner 确认。
