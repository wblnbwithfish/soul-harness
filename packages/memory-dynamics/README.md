# `@soul-harness/memory-dynamics` — 记忆动力学（SH-013 E7 / E7.R1-C）

- **地位**：P3 记忆网络 L2 认知包（`MODULES` §3 允许依赖 `contracts` + `persistence` + `memory-graph`；零第三方运行时依赖）。
- **当前状态**：**真实遗忘事务（E7）+ 提交后 D3 闭环（R1-C.2～C.4）**：C.1 单事务遗忘与密钥退役/aftercare 入队；C.2 精确密钥销毁；C.3 aftercare 精确领取、worker 级续租、持久退避与结算；C.4 key → derived → checkpoint 独立编排与确定性错误映射。
- R1-C.5 在 [Daemon](../../apps/soul-daemon/README.md) 内装配两个后台 worker。C.6 和 C.7 的读取隔离、崩溃恢复证据与适用范围见 [R1 验收记录](../../docs/SH-013-E7-R1-ACCEPTANCE.md)。生产密钥托管和完整认知循环仍未交付。
- [E7C](../../docs/SH-013-E7C-PLAN.md) 增加显式观察窗口与主观指标结算。运行时默认没有周期任务。

## 1. 交付内容

- **`createMemoryDynamics({ store, keyProvider, now?, derivedIndexes?, logger?, workerId? })`**：
  - `keyProvider` 只要求精确 `invalidate({ personaId, domain, keyPointer })` 能力；**不调用 `invalidateDomain`**（Persona 遗忘禁止 domain-wide 失效）。
  - `forgetPersona({ personaId, reasonCode?, now? })`：按 persona 执行真实遗忘事务与提交后 D3。
    1. **C.1 单事务（`withWrite`，同步、无 IO）**：调用 `forgetPersonaRecordsInTx` 删除 `memory_edges` → `memory_fragments` → `memory_nodes`、清空 `activation_states`、写 `erasure_tombstones`、将本 Persona 被删内容的密钥在 B1 账本中 `active → pending_destroy`（`retireContentKeyInTx` fail-closed）、同事务入队 checkpoint-only `memory_forget_aftercare(personaId, eraseEpoch)`、`personas.epoch + 1`、`version + 1`。缺失 Persona 返回 404 语义；账本不一致/持久化/事务错误整体回滚并按内部失败返回（`memory_dynamics_transaction_failed`，HTTP 500），**不再误分类为请求参数非法**。
    2. **C.4 提交后 D3（SQLite 事务外，各阶段独立尝试、互不短路）**：`key → derived → checkpoint`。
       - **key（C.2）**：仅消费事务返回的 `retiredKeyPointers`（不重扫内容、不调用 `invalidateDomain`、不按全局 worker 计数推断）。通过 key ledger worker 精确领取每个 `(personaId, domain=subjective, keyPointer)`，复用 B1 状态机（`pending_destroy → destroying → destroyed / pending_destroy`、租约过期接管、`claimGeneration` CAS、fencing）。Provider 调用在写事务外；`invalidate` **严格同步 boolean 契约**：仅 `true`（实际移除，计数 +1）与 `false`（已不存在，幂等完成、计数不增）合法；`undefined`/`null`/数字/字符串/对象及 Promise/thenable 等非法返回（含抛错的 `then` getter）均不得视为销毁成功，进入既有失败结算并保留 `pending_destroy` 可恢复状态（`provider_invalid_return` / `async_return_rejected`），单个目标失败继续其余目标；覆盖精确销毁、全局 worker 与 orphan reclaim 路径。`invalidatedKeys` 只统计本次操作 Provider 实际移除的目标密钥数量。
       - **derived（C.4）**：每个注册的 `derivedIndexes[i]` 独立尝试，单个失败不阻断其余 invalidator，也不阻断 checkpoint；无注册对象时为 `not_applicable`（K-A 生产语义）。同步回调返回 Promise/thenable 时拒绝并计入失败（不增加成功计数、继续其余 invalidator 与 checkpoint），已产生的 Promise rejection 被安全观察，不产生 unhandledRejection。
       - **checkpoint（C.3）**：aftercare worker 按 `(personaId, eraseEpoch)` 精确领取本次任务（不借用其它任务结果、不绕过退避/有效租约），在写事务外执行真实 `walCheckpointTruncate(store)` 并保留其返回值；worker 在外部步骤前后执行 fencing `renew`，失败即放弃旧 claim 且不清位/不删除/不覆盖；成功按 B1 契约清位，最后一步直接 CAS DELETE；失败持久化 `attempts`/`lastErrorCode`/`lastFailedAt`/`nextAttemptAt` 并按协议释放 claim，后续恢复依赖持久任务而非再次调用 forget。同步 hook（key/derived/checkpoint）返回 Promise/thenable 时一律失败结算，禁止成功清位或 DELETE；既有同步 void hook 与真实 `WalCheckpointResult` 返回值保持兼容。
    3. **结果与错误**：全部适用步骤成功才返回 200 固定结构（`invalidatedKeys`、`invalidatedDerivedIndexes`、真实 `checkpoint` 等，字段与 E7 兼容）；key/derived 失败 → 500 `internal_error`；仅 checkpoint 失败 → 503 `unavailable`；多项失败保留完整内部失败集合并按 key → derived → checkpoint 优先级映射。日志只记录经校验的元数据（计数、稳定错误码、失败步骤集合），不含正文、密钥材料、密文、路径或原始异常对象；日志实现异常不影响维护结果。
    4. **R1 审查修正（F-01/F-02/F-03/N-01）**：
       - 外部异常（Provider/hook/invalidator 抛出的 code/name/message/stack）一律不直接信任；仅保留闭合内部协议白名单（`persistence`/`memory-graph`/`memory-dynamics`/固定维护码，如 `wal_checkpoint_busy`、`key_ledger_transition_rejected`），其余映射为固定安全码（`key_invalidate_failed`/`derived_invalidation_failed`/`checkpoint_failed` 等）；分类过程对抛错 getter/Proxy/非 Error/null 永不抛错、不阻断剩余目标/步骤/失败结算，不将 `invalidator.name` 等未验证元数据写入日志或持久记录。
       - D3 步骤的**外部执行结果**与**持久结算结果**分开管理：`clearStep`/`complete` 单次结算事务失败时，先以 fencing `renew` 重新核验 claim 所有权；仍持有合法 claim 且 Store 可用则继续后续独立步骤（checkpoint 不被短路），该步骤保留在 `steps_pending` 中可恢复，结算错误纳入内部结果与失败集合（可信持久化码如 `db_error` 保留，未知异常回退 `aftercare_settlement_failed`），不误报全部成功；确认失去所有权/无法确认 claim 时立即停止旧 worker 的所有权依赖操作，不清位、不 DELETE、不覆盖新 worker 状态。仅删除/完成最后剩余步骤时才执行 CAS DELETE，绝不写入空 `steps_pending`。
       - `AftercareWorker.runOnce()` 的 `partiallyCleared` 真实统计：本次未完成（`failed` 或 `lostFencing`）但至少有一个持久步骤被成功清位的任务数（`completed` 不计入，是 `failed + lostFencing` 的子集）。
    5. **R2 回调边界**
       - 每个适用的 hook 在对应步骤内只读取一次，读取后先续租核验所有权，再以原 `hooks` 对象作为 `this` 调用。getter 期间若有其他 worker 接管，旧 worker 不再执行返回的函数。保留同步 `void` 和真实 checkpoint 结果。
       - 业务回调返回原生 Promise 时，即使 `then` 属性被覆盖也按异步失败处理。其他 thenable 只读取一次 `then`，保留接收对象并观察拒绝，包括异步 `then` 方法自身的拒绝。
       - 服务创建时复制并校验派生索引失效器列表。单个回调修改调用方数组不会跳过其余已注册对象或阻断 checkpoint。
       - 仅缺省 `invalidateKeys` 时记录 `not_responsible`。getter 抛错按对应步骤的可信错误码处理，确认仍持有租约后继续其余步骤。密钥失败由账本恢复，缺少账本恢复线索时保留最后一个待处理步骤并退避。
       - Worker 和遗忘服务共用仅记录元数据的日志入口。同步抛错被隔离，异步拒绝被观察，日志不会阻塞处理、递归记录故障或改变业务结算。
  - 固定错误（`MemoryDynamicsError`）：`memory_dynamics_invalid_argument`、`memory_dynamics_persona_not_found`、`memory_dynamics_checkpoint_failed`、`memory_dynamics_key_invalidation_failed`、`memory_dynamics_derived_invalidation_failed`、`memory_dynamics_transaction_failed`（新增内部错误分类，HTTP 映射仍为既有 500 `internal_error`；未新增公开错误码/响应字段）。
- **持久化 additive（R1-C 无新 Migration/Schema）**：
  - `memory-key-ledger`：`claimDestroy` 接受 `ClaimDestroyInput`（在 `ClaimKeyWorkInput` 基础上增加可选精确目标过滤 `{ personaId, keyPointer }`，必须成对提供；与全局领取共用状态资格、锁内采样、租约判断、generation CAS）；`claimReclaiming` 保持 `ClaimKeyWorkInput`，不声明也不暗示未实现的精确过滤能力，B1 orphan reclaim 状态机与领取资格不变。
  - `memory-forget-aftercare`：新增 `claimExact({ personaId, eraseEpoch, workerId, leaseMs? })`，与 `claimNext` 共用统一资格谓词、租约/退避判断与 CAS。
  - `forgetPersonaRecordsInTx`、`repos.erasureTombstones`、`repos.memoryKeyLedger`、`repos.memoryForgetAftercare` 既有契约不变。
- **`memory-graph.replaceNodeContent(input)`（additive）**：
  - 必须是内容替换：输入 `expectedContentEpoch` 与 `expectedStateVersion`；在 E2 CAS 内强制 `contentEpoch = expectedContentEpoch + 1`，旧 `keyId` 在新密文 CAS 成功后失效；
  - metadata-only 更新继续用 `updateNode`，**不 bump** `contentEpoch`；E3 既有行为/测试保持通过。
- **Daemon 管理路由**：`POST /v1/memory/forget`（管理 Bearer；不加入 capability 豁免表、不改 contracts；daemon-local 固定错误信封）。
  - 请求 `{ personaId, reasonCode? }`；响应 `{ personaId, epoch, version, deletedNodes, deletedFragments, deletedEdges, clearedActivationStates, tombstonesWritten, checkpoint, invalidatedKeys, invalidatedDerivedIndexes }`；`Cache-Control: no-store`。
  - 错误映射：缺失/错误管理 Bearer → server-wide 401 `unauthorized`；非法字段/类型 → 400 `invalid_request`；persona 不存在 → 404 `not_found`；checkpoint 失败 → 503 `unavailable`；key/derived/事务等内部失败 → 500 `internal_error`。

## 2. 顺序与失败语义（诚实记录）

- SQL 删除/墓碑/epoch/activation_states/密钥退役/aftercare 入队在同一 `withWrite` 事务中原子提交。`PRAGMA wal_checkpoint(TRUNCATE)` **不能在事务内执行**，由提交后 D3 的 checkpoint 阶段（aftercare worker）在事务外执行；其结算（清位/删除 aftercare 行）是 checkpoint 之后的独立写事务，因此成功后 `-wal` 可能保留这些元数据帧（安全不变量是无明文金丝雀，见 §4）。
- **提交后处理失败不回滚已提交遗忘事实**，也不短路后续独立步骤：key 失败仍执行 derived 与 checkpoint（恢复线索为 key ledger 行）；derived 失败仍执行 checkpoint；checkpoint 失败保留 aftercare 行与持久退避；物理 checkpoint 成功但持久结算失败按未完成处理并保留重试路径。
- 提交前不得执行外部密钥销毁；事务提交失败整体回滚并返回内部错误。
- 重复调用 `forgetPersona` 每次成功都会递增 epoch（不是请求幂等承诺）；清理/重试续跑走持久任务（key ledger / aftercare），不重新执行遗忘事务、不递增 epoch。
- Daemon 启动和运行期间只续跑已登记的清理任务。它先运行密钥账本 worker，再运行 aftercare worker。不会定时发起新的遗忘请求。K-A 不装配易失缓存。

## 3. 派生索引失效

`derivedIndexes` 是同步失效端口。测试使用真实实例验证：
- `memory-graph.createVolatileVectorIndexCache()` 的 `invalidatePersona` 后 `get(personaId) === null`；
- 临时词法索引会话通过回调关闭后 `closed === true`；
- SQLite `activation_states` 由事务内删除保证清空。
当前 Daemon 读路径不长期持有向量/词法/activation engine 实例，故 Daemon 装配未注入额外钩子；后续若持有缓存，必须通过该端口注册。

## 4. E7C 主观记忆巩固与限制

- `openConsolidationWindow` 面向可信进程内编排，产品接入优先用 Runtime 的 `beginObservedConsolidation`。开窗时固定人格、代次、版本、数值快照和规则，信号只携带被观察的节点 ID。调用 `record` 不写库，`finish(true)` 需要调用方能证明整个窗口观察完整。中断时使用 `cancel()`，缺失记录不能视为没被回忆。
- 默认按实际渲染计一次回忆。一个完整周期内增加稳定性和可达性，未回忆节点按半衰期降低可达性。低于阈值只标为 `FADING`，不会自动删除、改写正文或更改完整事实。实际删除仍由原有显式遗忘流程负责。
- 调度方在 `endMs` 后结算一次。提前结算返回 `not_due`。不完整观察返回 `incomplete`，窗口已释放返回 `closed`。人格过期返回 `stale`，重叠窗口返回 `overlap`。`committed` 中 `updated` 是落盘的节点数，`skipped` 是发生变化但条件写时已经失效的节点数，未发生数值或生命周期变化的节点不计入两者。
- [真实 SQLite 测试](test/e7c-consolidation.test.ts) 覆盖阈值和时间边界、内容替换、显式遗忘、跨人格隔离、真实密文及金丝雀。自动睡眠调度、梦境、扭曲、自动擦除和生产密钥管理均未启用。
- **生产密钥托管未交付**：密钥仍为注入式进程内存 `KeyProvider`（K-A）；进程重启/备份恢复后旧密钥不存在（失败关闭）。生产密钥文件、包裹、轮换、备份隔离不在 E7 扩围。
- **金丝雀测试口径**：明文金丝雀本就不应写入密文库；测试同时验证：写入后库+WAL 扫描=0、删除后行/密钥不可用、遗忘后备份恢复扫描=0 且行不存在/不可读、成功响应与维护日志不含金丝雀/密钥指针。扫描=0 不能单独证明行删除，故与行/密钥断言合并。
- I-K7 的隔离与重建测试限于 [独立的易失向量缓存](../memory-graph/README.md)。Daemon 没有常驻派生索引，K-A 只登记 checkpoint。梦境本体/P7、编织渲染/P5、P4 联想、Archive/Action/P8 和 E8 适配器集成不在本阶段范围内。

## 5. 真实测试

- `test/memory-dynamics.test.ts`（真实 SQLite + 真 AEAD/KeyProvider + 真实 volatile vector cache/lexical session）：
  - 单事务删除节点/片段/边 + 清 activation_states + 墓碑 + epoch/version 递增 + 提交后 D3 精确销毁密钥（账本 `destroyed`）与 aftercare 结算删除 + factual/其它 persona 不受影响 + 派生索引失效；
  - 时钟口径：遗忘事务内单次持锁采样驱动事务时间戳；post-commit worker 各自在独立写事务内采样（不复用冻结时间），显式 `input.now` 只作用于事务；
  - **命门备份恢复证据**：遗忘前先 checkpoint 并留存含密文 BLOB 的备份；遗忘销毁密钥后恢复该遗忘前备份，断言密文行仍存在、旧密钥报 `memory_key_invalidated`、空 provider 报 `memory_key_not_found`、明文/金丝雀不可得；另覆盖“删除已提交但 checkpoint 前崩溃”残留：主库仍含密文页、进程崩溃丢钥后仍不可解；
  - 遗忘后备份恢复：行仍删除、墓碑仍在、扫描=0；
  - 固定参数/缺 persona 错误；
  - `replaceNodeContent`：metadata 不 bump；内容替换 1→2、旧 key 失效、错误 fence 不落写。
- `test/r1c2-key-destruction.test.ts`：K-01～K-12（精确销毁、无密钥/absent 幂等、单/多失败继续、Provider 成功但账本结算中断可恢复、过期接管与旧 generation fencing、新 epoch/跨 persona 隔离、>LIMIT 20 积压、有效租约不误报成功、禁止 `invalidateDomain` 且旧密文不可解）。
- `test/r1c3-aftercare-worker.test.ts`：W-01～W-12（精确领取、历史 epoch 隔离、worker 级 renew、renew 失败/失去所有权安全行为、过期接管、旧 generation 全部写入拒绝、最后一步 CAS DELETE、真实 SQLite checkpoint busy 退避重试、重开 SQLite 保留 attempts/generation/退避、checkpoint 成功但结算失败可重试、legacy derived 缺少 invalidator 不假成功）。
- `test/r1c4-post-commit.test.ts`：D-01～D-16（执行顺序、失败不短路、完整失败集合、错误映射、账本不一致回滚、公开字段兼容、日志/响应无敏感材料、显式时间与 worker 采样兼容、延迟恢复不误伤新内容）。
- `test/r1c-review-fixes.test.ts`：R1 审查修正回归（Provider 严格 true/false 与非法/异步返回、thenable 与抛错 `then` getter、无 unhandledRejection；hook/invalidator 异步拒绝；异常分类 canary/getter/非 Error/logger 抛错防护；真实 SQLite 触发器注入 `clearStep`/DELETE 失败后的 D3 独立执行、所有权核验与接管；`partiallyCleared` 四种场景）。
- `test/r1c-r2-callback-boundaries.test.ts` 覆盖 hook 的接收对象与读取次数、getter 异常后的独立执行与租约接管、真实密钥账本恢复，以及不同日志故障下的 SQLite 状态、业务响应和未处理拒绝检查。
- `apps/soul-daemon/test/r1c4-memory-forget-http.test.ts`：真实 HTTP 路由验证 503/500/400/404 映射、失败集合日志与敏感信息约束。
- `packages/persistence/test/r1c-exact-claim.test.ts`：精确领取仓储原语与全局谓词/退避/租约/generation 一致性。
- `tools/consumer-check`：按包名导入并跑真实 SQLite 遗忘/墓碑/epoch/checkpoint/金丝雀冒烟。
