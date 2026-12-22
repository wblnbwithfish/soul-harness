# SH-013 E5 — 编码提交器（提交器侧）审查留痕与验收记录

日期：2026-12-22
批次：SH-013 E5（编码提交器 · 提交器侧；微批次 · One-Shot 密钥 · 幂等）
方案：`docs/SH-013-E5-PLAN.md`（PR `#35`，合并 `6b0ca0e`）
交付：分支 `feature/sh013-e5-encode`，PR `#36`；交付 tip `c3cc121e16302da71718857df218841dd1cb9c5f`；合并 `eede7c277ddee695a4f92ca934e86d3cec72aa17`（2026-12-22T17:18:46+08:00）
基线：Gitee `main` post-E4（`3a278ef`；合并时 main 含 #33/#34）
性质：**审查留痕 + 验收记录**；Owner 已签署（PASS，2026-12-22）。本记录不修改业务代码、contracts、migration、架构文档或 ADR；结论按 Owner 2026-12-22 的书面指示落盘。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **PR `#36` 已合并**：`eede7c2`（合并 `6b0ca0e` + `c3cc121`） | Gitee PR `#36`；`c3cc121..eede7c2` 仅含 mainline 文档/CI 文件，E5 业务文件无差异 |
| 审查留痕 | **源码级逐行复核完成（见 §4/§5）**；PR 合并时 Gitee 上无审查意见记录，本记录据源码核对与干净 checkout 证据补录 | §4 审查项与观察项；§5 证据 |
| Owner 签署 | **已签署（PASS，2026-12-22）** | §8 签署表 |

说明：本次审查为源码级静态逐行复核＋已记录干净 checkout 证据核对，**不冒充外部独立第三方复跑**；全量测试与金丝雀数据来自实施方在干净 checkout（`c3cc121`、Node `v24.21.0`）的实测记录（§5）。最终验收决定由 Owner 作出。

## 2. 范围与边界

包含（Owner 授权 S1–S8 / DP1–DP7）：

- **S1 = P-B**：`packages/persistence/src` 窄批 additive——`events.setAttentionOutcome`（仅 `accepted` + `archive_state='none'` 条件写）与 `memoryEncodes.write` 单 `withWrite` 原子批写（事务内复核 persona RUNNING/version/epoch、event 状态/attention/TTL、逻辑幂等键 `(persona_id, source_event_id)`，插入 nodes→fragments→edges）；不改既有方法/行为，无 migration/index。
- **DP2 = A**：新建 `packages/attention`（最小门禁，仅信封非内容元数据＋受信任配置）与 `packages/perception`（选择性编码判定、动态窗口 `min(30s, TTL/2)` 严格 `<TTL`、`clearSession` 服务入口；依赖仅 contracts，端口注入）。
- **D1 提交器**：runtime `createMemorySubmitter`（ajv 严格校验→单 persona 绑定→注册 kind/relation→结构/8KiB 片段与 32KiB 批预算→persona/event/attention/TTL/缓冲校验→逻辑幂等预查→ID 分配→每片段随机 32B 密钥注入内存 KeyProvider＋AEAD 加密（均事务外）→短事务→进程内 post-commit 回调/元数据日志）。
- **D2–D5**：`stimulus.encode` 任务经既有 Scheduler（DP4 = A，无私有队列/无 Scheduler 改动）；`createEncodeTaskHandler` 等待提案结算，超时/拒绝交既有有界重试且受 TTL 约束；`createMemoryEncodeSessionCleanup`＋Ingress `onAccepted`/`onSessionClosed` 可选钩子、`hasBuffered`/`closeSession`。
- **D6**：`POST /v1/memory/propose`（capability `memory:propose`、单 persona 绑定、独立 per-capability 限流默认 5/s、burst 10；`SOUL_MEMORY_PROPOSE_RATE_PER_SECOND/BURST`；contracts 固定错误面）；响应为 daemon-local interim `{status, sourceEventId, nodeIds, edgeIds, fragmentIds}`（S8，不回正文）。
- **S7**：Daemon `ingressBufferTtlMs` fallback 300000→60000，配置测试显式断言。
- **D8**：真实 SQLite＋真实 SoulDaemon E2E 测试、consumer-check E5 批次/金丝雀 E2E、各包 README 诚实限制。

不包含（红线核对）：`packages/contracts/**`、`packages/persistence/migrations/**`、`docs/architecture/**`、`adr/**`、`docs/P3-MEMORY-PLAN.md`、`reviews/**` 均无 E5 改动；无 E6/E7/E8 实现；无常驻明文 FTS/向量索引；无内容哈希/指纹幂等；无第三方运行时依赖新增；lockfile 仅 workspace link 增补。

## 3. 验收项核对（任务书 §7/§8，T1–T16）

| # | 结论 | 证据 |
|---|---|---|
| T1 幂等 | PASS | `packages/runtime/test/memory-submitter.test.ts`：同 eventId 二次提交返回 `duplicate` 且节点/片段/边行数不变；跨 persona 独立；`apps/soul-daemon/test/e5-memory-encode.test.ts`：HTTP 重复提交 200 `duplicate`、库行数不增 |
| T2 批内去重/结构 | PASS | 同 event 重复 `tempId`、未知边端点、自环、边/节点 `tempId` 冲突均 `schema_invalid` 且 0 行写入；persistence 直接单测同逻辑键去重 |
| T3 TTL 到期 | PASS（附 O-4） | runtime 时钟推进超过 `receivedAt+ttlMs` → `memory_proposal_stale` 无写入；Daemon E2E 在 TTL 后迟到提案 409；事件 `expired(ttl_expired)` 由既有 Ingress TTL 真实定时测试覆盖（见 O-4） |
| T4 队列溢出 | PASS | `packages/runtime/test/ingress-e5-hooks.test.ts`：容量 1 时第二条 `refused`/`expired(queue_overflow)`，不触发 `onAccepted`、无缓冲、无任务 |
| T5 Schema 负例 | PASS | 系统侧字段 `nodeId`、内容哈希字段、未注册 kind/relation、越界/非法数值、8KiB 片段、32KiB 批超限：整批拒绝固定码（`schema_invalid`/`memory_kind_unregistered`/`memory_relation_unregistered`），错误体不含正文且 0 写入 |
| T6 H13 迟到 | PASS（附 O-2） | `baseVersion`/`baseEpoch` 不等、event 非 accepted/attention 不合格/过期均 409 stale；Persistence 事务内再次以 `expectedVersion/expectedEpoch` 复核并有 stale 单测；见 O-2 关于“预查与事务间竞态注入”专项测试的登记 |
| T7 真实 E2E | PASS（附 O-4） | `e5-memory-encode.test.ts`：真实 SoulDaemon＋真实 SQLite＋真实 capability：`POST /v1/stimuli`→`attention_outcome=partially_aware`→`stimulus.encode` 任务→`POST /v1/memory/propose`→AEAD 落库→内存 KeyProvider 解密往返明文→真实 Scheduler 派发并 `done`；E2E 用真实时钟/短 TTL（见 O-4） |
| T8 窗口 < TTL | PASS（附 O-4） | `packages/perception/test/perception.test.ts` 覆盖 60s/20s/11.001s/近到期/1ms：窗口 `min(30s, floor(TTL/2))`、`scheduledAt = min(now+window, expiresAt-1)` 恒 `< expiresAt`；Daemon E2E 实测任务 `scheduled_at` 落在接收后 250–750ms 且 `< receivedAt+800ms`；未单列 300s 用例（同落入 30s 上限，见 O-4） |
| T9 会话关闭 | PASS | `e5-memory-encode.test.ts` 真实 SQLite：`perception.clearSession`→Ingress 清缓冲、事件 `expired(ttl_expired)`、queued/paused 任务 `cancelled`、等待器 `cancelled`、迟到提案 stale、0 记忆行、无金丝雀；无生产会话关闭 HTTP 入口（如实登记） |
| T10 重试/降级 | PASS | 真实 Scheduler 下 handler 两次等待超时 → 任务 `failed`（attempt=2）；事件保持 `accepted` 不被回滚；TTL 到期后 handler 直接跳过不等待/不重试 |
| T11 门禁 | PASS | attention 闭集测试＋runtime 校验：`attention_outcome` 为 NULL/`ignored`/`queued` 均 stale 不写；`partially_aware/fully_aware/forced_control` 可提交；perception 仅对合格结果排任务；attention 不读正文（getter 反证） |
| T12 路由鉴权/限流 | PASS（附 O-3） | E2E：缺 capability 401、管理 Bearer 401、无 `memory:propose` scope 403、persona 不匹配 403、burst=3 第 4 次 429、固定错误体；scope 多 persona 绑定在签发层 400 拒绝（路由长度守卫保留为纵深防御，见 O-3） |
| T13 批写原子性 | PASS | persistence：批内第二节点触发唯一冲突后回滚，三表 0 残留；schema/结构负例 0 写入；批量入口单 `withWrite`、嵌套写拒绝 |
| T14 零回归 | PASS | 干净 checkout 全量 `pnpm run check` exit 0：138 files / 1560 passed / 9 skipped；E2/E3/E4 包行为测试未改；既有 daemon 测试仅更新 E5 明确改变的 Scheduler surface/handler 断言（`handlerKinds=1`、`dispatchesTasks=true`、`taskDispatch=available_stimulus_encode`、`handlers=1`），allocator 测试允许已授权 `@soul-harness/memory-graph` 依赖 |
| T15 干净 checkout（Node 24.21.0） | PASS | 从提交物 `c3cc121` 干净 clone（`core.autocrlf=false`），`pnpm install --frozen-lockfile --offline` + `pnpm run check` exit 0；format/lint/typecheck/build/consumer-check 全过；测试 **138 files / 1560 passed / 9 skipped**；日志无 Unsupported engine/v24.14.1 |
| T16 边界/金丝雀 | PASS | runtime/daemon 测试扫描 `soul.db` 等目录文件、日志、HTTP 响应、任务载荷：明文 canary 命中 0；`tasks.payload_json` 仅 `{schema,eventId}`；密文 BLOB 不含明文；无新 migration、无明文索引/虚拟表；consumer-check 同样执行 E5 批次＋目录金丝雀扫描 |

## 4. 审查留痕（源码级逐行复核）

复核对象：`c3cc121`（与 `eede7c2` 的 E5 业务文件一致）。

| 审查点 | 结论 | 核对要点 |
|---|---|---|
| S1 批写 SQL 原子性/同 persona 守卫 | 通过 | `repositories/memory-encode-batches.ts`：单 `withWrite` 内依次读 persona（state/version/epoch）→ event（同 persona、accepted、archive none、attention 集合、`now < received_at+ttlMs`）→ 逻辑幂等查询 `(persona_id, source_event_id)` → 插入 nodes/fragments/edges；fragments/edges 引用必须在本批节点集合内，任意异常整批回滚；无既有仓储方法改动 |
| S2 `events.setAttentionOutcome` | 通过 | `status='accepted' AND archive_state='none'` 条件 UPDATE；miss 返回 null 不写；不写通知、不改状态；评测代码不暴露跨 persona 写 |
| S4 密钥/明文生命周期 | 通过（附 O-1） | 密钥每片段 `crypto.randomBytes(32)`，指针 `subjective:frg.<frgId>` 唯一；`injectKey` 后立即 AEAD 加密，局部 key `finally fill(0)`；写事务 stale/duplicate/异常路径 `invalidateInjected` 清理；错误体/日志/任务载荷均无正文；本地 Buffer 明文零化，JS string 不可原地零化已如实登记；见 O-1 观察项 |
| 校验/预算/错误面 | 通过 | ajv strict `additionalProperties:false` 冻结 schema；失败丢弃 ajv errors；注册表校验 kind/relation；结构（tempId 唯一、边引用、禁自环）与 UTF-8 字节预算（8192/32768）在加密与事务前；错误码映射 contracts 固定码/文案；空批 `noop_empty` 无写入；`text undefined` 不建片段、`text===''` 建空密文片段 |
| 幂等无内容哈希 | 通过 | `memory/idempotency.ts` 经既有分页扫描匹配 `(persona_id, source_event_id)`；无索引无 migration；未对正文计算哈希/长度/关键词指纹；错误响应不回显正文 |
| 路由授权/限流/响应 | 通过 | `memory-propose.ts`：Bearer→registry.authenticate→scope＋单 persona 绑定→限流→submitter；401/403/429/400/409 均 contracts `ErrorResponse`；响应仅 `{status, sourceEventId, nodeIds, edgeIds, fragmentIds}`；server 豁免仅精确 `POST /v1/memory/propose`；管理 Bearer 不被当作 capability；限流器按 capability 独立桶 |
| Scheduler/handler/等待器 | 通过 | 等待器按 `(personaId,eventId)` 注册、提交结算/拒绝/stale/取消/超时均解除；超时/拒绝抛出交既有有界重试；TTL 到期/事件非 accepted/attention 不合格直接完成；等待上限 `min(remainingTtl, waitTimeout)`；`unref` 定时器避免挂住进程 |
| 会话清理/Ingress 钩子 | 通过 | `closeSession` 按 persona+session 仅处理本会话事件，丢弃缓冲正文并 `expired(ttl_expired)`；`onSessionClosed` 取消 queued/paused 任务并解除等待器；钩子异常仅日志不影响已提交刺激；`onAccepted` 仅信封元数据 |
| 日志/指标白名单 | 通过 | logger 白名单新增事件/键/错误码；仅元数据（计数/ID/结果码），无正文、密钥、能力令牌；测试断言日志 canary/令牌为 0 |
| 模块边界/依赖 | 通过 | attention/perception 仅依赖 contracts；perception 通过结构化端口访问外部；runtime 仅新增已授权 `@soul-harness/memory-graph` workspace 依赖；无新第三方运行时依赖；无常驻明文索引 |
| 红线/范围 | 通过 | `git diff 3a278ef..c3cc121 -- packages/contracts packages/persistence/migrations docs/architecture adr docs/P3-MEMORY-PLAN.md reviews` 为空；只允许文件内的 additive 变更 |

### 观察项 / 保留项（非阻塞）

- **O-1（S4 失败路径清理边界）**：`packages/runtime/src/memory/submitter.ts` 的 `buildAndEncrypt` 在局部数组累计已注入密钥，外层 `injected = built.injected` 仅在函数成功返回后赋值；若在加密多个片段中途抛出（如注入的 `keyRandomBytes` 非法或 `encrypt` 失败），已注入的早期密钥不会走 `invalidateInjected` 清理。影响仅限进程内 KeyProvider 残留未被任何行引用的密钥（指针含新生成的唯一 fragmentId；无明文/密文落盘、无持久指针、下次重试使用新 ID），不构成内容泄露或幂等破坏。建议后续小修：由外层传入清理收集器或 try/catch 内清理。本项不阻塞 E5。
- **O-2（T6 竞态专项测试）**：事务内 `expectedVersion/expectedEpoch` 复核实现正确且有 stale 单测，但未有计划 T6 提到的“预查与提交之间以钩子/并发连接改变 version”的竞态注入测试。单进程单写者短事务下提交路径同步执行，风险低；建议后续补并发/钩子测试。
- **O-3（路由多 persona 守卫覆盖方式）**：管理签发层已先拒绝带 scope 的多 persona 绑定（E2E 断言 400），路由内 `personaIds.length !== 1` 检查作为纵深防御保留但未被独立触发；单 persona 不匹配 403 与无 scope 403 已覆盖。
- **O-4（测试计划证据口径差异）**：T3 的 Daemon E2E 断言迟到提案 409，但未在该用例断言事件已转 `expired(ttl_expired)`（该状态由既有 Ingress 真实定时测试覆盖）；T7 的 Daemon E2E 使用真实时钟与 800ms 短 TTL（非注入可控时钟），提案在刺激 accepted 后立即发出，任务随后经真实 Scheduler 领取到 `done`；T8 未单列 300s 用例（60s 与 300s 均取 30s 窗口上限，公式由 60s/20s/奇数 TTL/近到期/1ms 用例覆盖）。以上不改变实现正确性判断，作为测试口径差异如实登记。
- **OPEN-SH013-E3-01**：E5 仅创建新节点并置 `contentEpoch = persona.epoch`，不替换既有节点正文；内容替换与派生索引代际递增仍待 E6/E7 承接；派生索引刷新为显式 no-op（S5）。
- **既有诚实限制不变**：重启不可解（S4 = K-A）、无持久 memory Outbox（S3 = O-A）、无生产会话关闭入口（S6 = C-A）、幂等无索引 O(N)（DP3 = A）、适配器版本来源待 E6（DP7）、daemon-local 响应 interim（S8）；只可表述“编码提交器（提交器侧）已落地”，不得写“记忆功能/认知循环/遗忘已完成”。

## 5. 验证与证据（如实记录）

- 干净 checkout 提交物 `c3cc121`（`core.autocrlf=false`）、Node `v24.21.0`：`pnpm install --frozen-lockfile --offline` + `pnpm run check` **exit 0**；`format:check`/`lint`/`typecheck`/`build`/`check:consumer` 全过；**138 test files passed / 1560 tests passed / 9 skipped**；日志无 Unsupported engine / v24.14.1。
- E5 新增测试文件：`packages/persistence/test/memory-encode-batches.test.ts`、`packages/attention/test/attention.test.ts`、`packages/perception/test/perception.test.ts`、`packages/runtime/test/memory-submitter.test.ts`、`packages/runtime/test/ingress-e5-hooks.test.ts`、`apps/soul-daemon/test/e5-memory-encode.test.ts`；consumer-check 增加 E5 真实提交器批次、幂等、canary 目录扫描与子路径负例。
- PR `#36` 合并记录：2026-12-22T17:18:46+08:00；方案 PR `#35` 合并 17:16:55+08:00。
- 本次审查未修改业务代码，故未重跑全量测试；以上为提交物实测证据。

## 6. 状态声明

- 本记录验收范围仅 **SH-013 E5 编码提交器（提交器侧）**；不表示“记忆功能/认知循环/遗忘/只读记忆 API 已完成”。
- E5 生产语义限制以各包 README 与 `docs/SH-013-E5-PLAN.md` §10 为准；E6/E7/E8 仍未实现。
- 本记录不修改任何已合并实现；观察项 O-1/O-2/O-3/O-4 不阻塞本批验收，建议纳入后续维护/测试补强。

## 7. 关联记录

- [SH-013 E5 实施方案](../SH-013-E5-PLAN.md)
- [SH-013 E3 验收记录](SH-013-E3-ACCEPTANCE.md)（已签署，不修改）
- [SH-013 E4 方案与 P0 签署](../SH-013-E4-PLAN.md) §16（已签署，不修改）

## 8. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-22 | Owner 书面指示；本记录如实落盘 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-22 的书面指示落盘；非阻塞观察项 O-1/O-2/O-3/O-4 已登记，不改变本批 PASS 结论。**
