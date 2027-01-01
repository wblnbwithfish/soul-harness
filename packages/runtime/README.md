# @soul-harness/runtime

Soul Harness 认知运行时：提供 ID 分配、Persona 生命周期、进程内 P1 Ingress、恢复与调度器的类型/接口。

## 状态

**半成品（half-baked）**：P2 已验收，P3 记忆链路和 SH-015 联想入口已接入工程验证。仅供预览，不保证稳定性。

## 安装

```bash
npm install @soul-harness/runtime@half-baked
```

## 用法

```ts
import { RUNTIME_ERROR_CODES } from '@soul-harness/runtime';

console.log(RUNTIME_ERROR_CODES);
```

## 许可

LGPL-3.0-only

## 仓库

https://gitee.com/wblnn/soul_-harness_2.0

---

- **地位**：L3 编排层。业务逻辑在这里，不在 Daemon（[MODULES](../../docs/architecture/MODULES.md) §2–§4）。
- **状态**：包内已有代码：SH-008A ID 分配器；SH-008B 进程内 Persona 生命周期；SH-008C 进程内 P1 Ingress；SH-008D D2 的 `recoverRuntime`（D2.R1–R4 已通过最终独立代码复审）；SH-008D D3 的 `createScheduler`（D3.R1 已通过独立复审）。D1 的任务条件写在 persistence，D1.R1 已通过独立复审。SH-008D 已完成并通过独立复审与整批验收（D4 `8c10f39`，D4.R1 `4f290e8`）；Recovery 与 Scheduler 均通过包根公共入口 `recoverRuntime` / `createScheduler` 使用，共享同一 Store lease 互斥，集成验证已进入 consumer-check。扫描 A/B、检查点装载/写出不在本包。Daemon 装配是 SH-008E，未开始；HTTP/WebSocket 属未开始的 SH-009。本目录没有扫描 A/B、检查点编排或 Daemon 的空类。
- **上位文档**：[RUNTIME-LIFECYCLE](../../docs/architecture/RUNTIME-LIFECYCLE.md) §4–§5、§7、§9，[IDENTITY-PROTOCOL](../../docs/architecture/IDENTITY-PROTOCOL.md) §3、§4.2、§4.5、§4.5.1，[DATA-MODEL](../../docs/architecture/DATA-MODEL.md) §3、§3.1、§6，[PLAN](../../docs/PLAN.md) §6.3，[MODULES](../../docs/architecture/MODULES.md) §2–§3。

## 1. 负责什么

### 1.1 标识分配（SH-008A）

按身份协议 §3 的冻结算法分配标识：

| 前缀 | 函数 | 身份 |
|---|---|---|
| `psn` `ses` `thr` `run` `evt` `act` | `allocatePersonaId` 等 | 六类核心身份 |
| `tsk` | `allocateTaskId` | 逻辑任务（辅助，§4.4） |
| `cnf` | `allocateConflictRecordId` | 归档冲突记录（辅助，§3.1） |
| `mem` `edg` `frg` | `allocateMemoryNodeId` / `allocateMemoryEdgeId` / `allocateMemoryFragmentId` | 记忆图节点/边/片段（辅助，SH-013 E3 D8） |

算法（不得改）：

1. Unix 毫秒取 48 bit，大端，**高位补零到 50 bit**，编成 10 个 Crockford Base32 字符。因此时间前缀的首字符只能是 `0-7`。
2. `crypto.randomBytes(10)`（80 bit）编成 16 个字符。
3. 加前缀。总长 30。字母表与 `contracts` 的 `ID_ALPHABET` 是同一份，排除 `I L O U`，只输出大写。

碰撞：调用方用 `isOccupied` 告诉分配器「这个 ID 已经被占」。分配器换一对新的时间戳和熵再试。默认最多 **8** 次（`ID_ALLOCATION_MAX_ATTEMPTS`）；显式预算是 `1..128`。耗尽抛 `id_collision`，**不返回已占用的 ID，也不写库**。数据库主键 / 唯一索引仍是最终防线（§3.3）。创建人格时，占用谓词就是 `personas.getById`。预检查通过之后、插入之前若有别人写入同一个 id，插入得到 `unique_conflict`，创建路径按**同一个**上限重新分配再插入。这 8 次都撞上唯一约束才抛 `id_collision`。不是唯一约束的错误不重试，原样抛出。两种失败都不覆盖已有行，失败的那次插入也不会留下 `personas` 或 `runtime_state`。

时钟默认 `Date.now`，熵默认 `node:crypto`。两者都可以注入，供测试锁住时间前缀。没有 `isOccupied` 时只取一次，不空转。

### 1.2 Persona 生命周期（SH-008B）

`createPersonaLifecycle({ store, logger, bootId, now?, randomBytes?, beforeInsert?, beforeCommit?, duringRead? })` 返回进程内生命周期。`bootId` 由调用方提供（协议 §3.4：Daemon 每进程一个），本包不另造一个。

| 操作 | 行为 |
|---|---|
| `createPersona({ displayName })` | 分配 `personaId`，插入 `CREATED`，并在同一事务写入 `runtime_state`（epoch 为表默认值 1，version 为 0）。预检查或插入撞上已有 id 时换一个新 id 再试，上限是分配器的 `ID_ALLOCATION_MAX_ATTEMPTS`。不接受调用方传入的 id |
| `getPersona` / `listPersonas` / `queryPersonas({ state? })` | 读取。列表按主键升序走 `listPage`，把每一页拼起来，避免 500 行上限把后面的人格截掉 |
| `startPersona` | 仅 `CREATED` 或 `STOPPED`。先提交 `STARTING`（写入当前 `bootId`），再提交 `RUNNING`。中间态会落库 |
| `suspendPersona` / `resumePersona` | 仅 `RUNNING` → `SUSPENDED`，以及 `SUSPENDED` → `RUNNING`。恢复时盖上当前 `bootId` |
| `stopPersona` | **任意状态**都可以调用。除下面两种之外，先 `STOPPING` 再 `STOPPED`。已是 `STOPPING` 则直接收成 `STOPPED`。已是 `STOPPED` 则成功返回，version 不变 |
| `restorePersona` | 按已有 id 读回。不分配、不插入。没有这行则 `not_found` |
| `normalizeCrashedPersonas` | 把**其它 boot**（含尚未盖 `bootId`）留下的 `STARTING` / `STOPPING` 直接收成 `STOPPED`。`bootId` 已经是本生命周期的行视为本进程正在进行的启停，不归一。不自动 start。其它状态不动 |

写路径：

- 合法与否在本包判断。persistence 的 `commitLifecycle` 只做条件写，不懂状态机。
- 每次成功提交 `version + 1`。期望 version 或状态已经变了 → `version_conflict`，不覆盖。
- **不提升 epoch。** 提交时 persistence 从人格行抄出现有 epoch。
- `runtime_state` 在同一次写事务里镜像 `state` / `boot_id` / `epoch` / `updated_at`。`checkpoint_json` 不在这条语句里，已有检查点不会被生命周期写掉，本批也不装载、也不新写检查点。
- 同一 `personaId` 的写操作进一条内存队列，按调用顺序一个接一个执行。不同人格各用各的队列，不共用缓冲。SQLite 仍是全库单写入者。
- 日志只有 id、状态、version、epoch、bootId、操作名。不写 `displayName`。诊断日志走 `safeLog`：日志实现抛错时吞掉，不改变已提交的结果，也不把 `illegal_transition` 换成日志异常。
- `get` / `list` / `query` / `restore` 在同一次 `withRead` 里读 `personas` 和 `runtime_state`。另一次连接在这两次读取之间提交，本连接仍返回进入读事务时的那一对。
- 返回 Promise 的方法（创建、start / suspend / resume / stop、归一）在参数不合法时**拒绝这个 Promise**，不在调用当场抛出。读操作和 `restorePersona` 仍是同步的。

归一的进程级前提（SH-008E 才由 Daemon 强制，本批只写明并在 boot 边界上守住）：Supervisor 在独占的 `RECOVERING` 阶段调用 `normalizeCrashedPersonas`，并且发生在本 boot 对任何人格 `start` / `stop` 之前。bootId 检查避免把本进程已经盖上章的启停收成 `STOPPED`；它不能代替「只有一个 Supervisor」这条约定。条件写仍是 version CAS，扫描之后被别人改过的行不会被覆盖。

`FAILED` 可以被 `stop`（任意状态都允许停），但不能 `start` / `suspend` / `resume`。本批没有「进入 FAILED」的操作：启动路径上没有认知装载可以失败。其它 boot 留下的 `STARTING` 靠归一收到 `STOPPED`，再显式 `start`。

### 1.3 进程内事件总线（SH-008C）

`createStimulusIngress({ store, logger, config, now?, randomBytes?, timers?, beforePersist?, duringRead?, beforeExpire? })` 返回进程内 Ingress。没有适配器注册表，也没有鉴权。**只能被同一进程和测试调用。** SH-009 才把它挂到 loopback HTTP。

配置是必填的。`queueCapacity`、`bufferTtlMs` 与 `personaAdmissionCapacity` 都必须是大于等于 1 的安全整数。`channels` 按 `source` 覆盖前两项，覆盖项自己也必须两项都合法。`personaAdmissionCapacity` 不按 source 拆。缺配置、0、负数、小数、非法 source，构造时抛 `invalid_argument`。没有「不填就无限」的默认值。

在途受理有两级上限，都在进入人格队列**之前**检查。超出则 `outcome: 'backpressure'`、`reason: 'queue_overflow'`，不落库、不分配 `eventId`、不保留正文：

1. **每个 source。** 同一 `personaId` 同一 `source` 上，已经通过入口、还没跑完的任务最多 `queueCapacity` 个。
2. **整个人格。** 同一 `personaId` 上，所有 source 加在一起的在途受理最多 `personaAdmissionCapacity` 个。底层队列按人格串行，只限制单个 source 挡不住换一个合法 source 再投。

另外，内存里还没过期的正文，每个 source 最多 `queueCapacity` 份。任务真正执行时若缓冲已满，信封会落成 `expired` + `queue_overflow`，结果是 `refused`。这是已经拿到队列之后的事，和上面的 `backpressure` 不是同一条路径。

`acceptStimulus({ stimulus, externalSessionRef? })` 返回 Promise。参数不合法时拒绝这个 Promise，不在调用当场抛出。校验通过后会立刻深拷贝并冻结信封，再用当时的时钟写入 `receivedAt`。之后调用方改原对象，不会改排队键、去重键、落库字段或缓冲正文。`receivedAt` 是入口时间，不是任务开始执行的时间。

| 步骤 | 行为 |
|---|---|
| 校验 | 用 contracts 的 `soul.stimulus.input.v1` 校验 `stimulus`。带 `receivedAt` 或未知顶层字段 → `schema_invalid`，不落库。通过后立刻快照 |
| 时钟 | 入队前用可注入时钟写入 `receivedAt`，再校验 `soul.stimulus.v1`。`occurredAt` 原样保留，包括它远早于 `receivedAt` 的情况 |
| 背压 | 该 source 的在途数达到 `queueCapacity`，或该人格全部 source 的在途数达到 `personaAdmissionCapacity` → `backpressure`，不入队 |
| 去重 | 键是 `(personaId, adapterId, source, adapterEventRef)`，在同一次 `withRead` 里和人格行一起读。命中则返回既有 `eventId` 与 `status`，`bodyVerified` 恒为 `false`，指标 `dedupe.body_unverifiable` +1。不读正文、不写正文、不调用 `archive.compare`。`expired` / `rejected` 保持终态 |
| 会话 | 有 `externalSessionRef` 时，复用 `(personaId, adapterId, externalSessionRef)` 上仍开着的 `sessionId`。已关闭的不复活，另分配新 id。没有这个字段则 `sessionId` 为 null |
| 落库 | 未命中时分配 `eventId`（占用则重试；唯一约束冲突再读去重键，命中则按上面的幂等返回）。短事务里先写 `received`，同一提交进入 `accepted`（`archive_state='none'`、`disposition` 与 `archive_ref` 皆 NULL）。缓冲已满则同一提交进入 `expired` + `queue_overflow`，结果是 `refused` |
| ACK | 事务提交之后才返回，而且返回值跟库里的行一致。提交之后的时钟或登记异常不会把这次调用变成 rejected Promise。若提交前 TTL 已经过了，正文不进缓冲，行收成 `expired` + `ttl_expired`，结果是 `outcome: 'expired'`。定时器登记或重注册失败同样不留正文，并收成 `rejected` + `processing_failed`。`buffer_lost` 仍只属于崩溃恢复，本批不用。收口写库或时钟失败时，行保持库里的 `accepted`，事件 id 进入不含正文的重试名单，返回值也是 `accepted` |
| TTL | `readBuffered` 自己看时钟。`expiresAt <= now` 时先从内存删掉正文并返回 `null`，然后再尝试把活跃行收成 `ttl_expired`。数据库写失败不会把正文放回去；失败记 `ingress.ttl_persist_failed`，事件 id 留在不含正文的重试名单里，之后的 `evictExpired` 或同人格的下一次受理会再写元数据。已经是终态的行不改。`close()` 取消定时器并丢掉缓冲 |

`accepted` 只表示信封已经落库。`audited` 恒为 `false`。本批不会把事件推进到 `noticed` / `understood` / `response_committed` / `acted`。

同一 `personaId` 的受理和 TTL 收口进同一条内存队列。别的人格不用这条队列，缓冲也不交叉。`readBuffered(personaId, eventId)` 用错人格，或正文已经过了 `expiresAt`，得到 `null`。

诊断日志走 `safeLog`。日志实现抛错不会改掉已提交的受理、幂等命中或校验错误。日志字段只有 id、adapter、source、状态和指标名，没有正文。幂等命中的日志写 `bodyVerified: false`，不把它说成内容已经核对过。

`externalSessionRef` 会写入 `sessions.external_id`。它是适配器自己的会话键，长度 1..256，不能含空白或控制字符。不要把消息正文放进去。

### 1.4 P1 Runtime Recovery（SH-008D D2）

`recoverRuntime({ store, logger, policy, now?, batchSize?, maxRowsPerRun?, maxScanQueries?, maxPersonasPerRun?, maxProbeQueries?, signal? })` 返回 `Promise<RecoveryReport>`。它只做 P1 的崩溃收敛，**不**做扫描 A/B、不读 Archive、不恢复检查点、不领取任务。

扫描单元（每人格固定 10 次查询，顺序固定）：

| 单元 | 对象 | 动作 |
|---|---|---|
| U1 | `running` task | 先校验 `run_id` / `attempt≥1` / `started_at` / `finished_at`；合法则 `recoverRunningTask`（persona 作用域 CAS）。`attempt < maxAttempts` → `queued`（attempt 不变），否则 → `failed` |
| U2 | `queued` 非法 attempt | 命中即 abort `invalid_task_row`，不写 |
| U3 | `queued` 合法且 `attempt ≥ maxAttempts` | `failExhaustedTask('queued')` → `failed` |
| U4 | `paused` 非法 attempt | abort `invalid_task_row` |
| U4b | `paused` 合法且 `attempt ≥ maxAttempts` | `failExhaustedTask('paused')` → `failed` |
| U5 | `received` / `accepted`（两次查询） | `archive_state !== 'none'` → abort `archive_state_present`；否则 `expireIfActive` → `expired` + `buffer_lost` |
| U6 | `noticed` / `understood` / `response_committed`（三次查询） | 命中即 abort `unexpected_event_status` |

预算与完整性：

| 预算 | 默认 | 行为 |
|---|---|---|
| `batchSize` | 200 | 每页上限 1..500 |
| `maxRowsPerRun` | 10 000 | 正常扫描每次 `limit = min(batchSize, 剩余行预算)`，达到上限即停止正常扫描，**不超读** |
| `maxScanQueries` | 自动：`ceil(maxPersonasPerRun/batchSize) + 1 + 10×maxPersonasPerRun + maxRowsPerRun`（默认 12 002，不因显式上限 1 000 000 被截断） | 显式值须在 1..1 000 000 |
| `maxPersonasPerRun` | 200 | 枚举超出即停 |
| `maxProbeQueries` | 200 | 只用于耗尽后的只读探测 |

正常扫描因任何预算停止后，都会对**全部剩余范围**（未枚举的人格存在性 + 已枚举人格的未完成单元 + 单元游标之后）各做一次 `limit = 1` 探测。只有全部探测为空才报告 `incomplete: null`；探测命中则返回原始停止原因；探测预算耗尽返回 `probe_budget_exceeded`；`signal` 中止返回 `aborted`。

`incomplete.reason` 是封闭集合：`row_budget_exceeded` / `scan_query_budget_exceeded` / `persona_budget_exceeded` / `probe_budget_exceeded` / `aborted` / `archive_state_present` / `unexpected_event_status` / `invalid_task_row` / `concurrent_modification`。条件写返回 `null` 视为并发修改，**不**当作已成功收口。

U1 的 `attempt` 必须是**安全整数**且 `≥ 1`（与 Persistence 的 `recoverRunningTask` 前置条件一致）。超出 `Number.MAX_SAFE_INTEGER` 的 INTEGER 无法被 SQLite 驱动物化成 JS number（读回抛 `RangeError`），这类行同样按 `invalid_task_row` fail closed，既不当成成功，也不把驱动错误泄漏成崩溃。普通扫描（U1–U4b）与全局探测（U1–U4b 的边界探测）共用这条规则；探测阶段发现无法物化的行时，`invalid_task_row` 会覆盖此前的预算停止原因，不会被 `scan_query_budget_exceeded` 遮蔽，也不会被当作「探测为空」而报告完整。

**取消语义**：`signal` 是**边界合作式**的。Recovery 在每个正常扫描查询前、每一行处理前、每次全局探测前读取 `signal.aborted`；一旦为真，立即停止后续查询、写入和探测并返回 `incomplete.reason = 'aborted'`，绝不报 `incomplete: null`；已有停止原因（含预算）会被 `aborted` 覆盖。正在执行的那一条 Repository 调用是同步的，会自然完成（R8.3 未要求 Recovery 让出事件循环，`pnpm run check` 内也无定时器抢占式取消的契约）；已完成的条件迁移保持有效，不做伪造回滚。取消可在运行期由同步回调（`now()`、日志回调）触发。

`policy` 与 Scheduler 共用同一对象：Recovery 只读 `maxAttempts`，不使用 `retryBackoffMs`（退避由 Scheduler 计算 `nextScheduledAt`）。`now()` 每次读取都校验为非负安全整数，非法 → `invalid_clock`；参数非法 → `invalid_argument`，均在数据库操作之前。

前置条件：Runtime 只断言 Store 可用且没有同 Store 的 Scheduler。Recovery 与 Scheduler 通过进程内 Store lease 互斥（见 §1.5）；单实例锁与独占 `RECOVERING` 由 SH-008E 的 Daemon 装配保证，Runtime 不声称验证。

### 1.5 Task Scheduler（SH-008D D3）

`createScheduler({ store, logger, policy, handlers, config?, now?, timers?, randomBytes? })` 返回 `TaskScheduler`。这是已提交的 D3 代码；D3.R1（`86eab59`）已通过独立复审，并随 SH-008D 整批验收通过。Daemon 不调用 `createScheduler`。Scheduler **只**通过 Persistence Repository 的具名方法读取、领取和收口任务；不写 SQL、不改 Migration、不做 Daemon 装配。

**Handler 契约**：`handlers` 是创建时给定的不可变映射（`Map` 或普通对象），key 必须匹配 `^[a-z][a-z0-9._-]{0,63}$`，value 为 `(task, ctx) => void | Promise<void>`。`ctx = { runId, logger, signal }`，`signal.aborted` 恒为 `false`（running 任务不支持取消）。没有运行时 register/unregister；Handler 不得自行修改任务状态。

| API | 语义 |
|---|---|
| `state` | `created` → `running` → `stopping` → `stopped` |
| `start()` | 仅允许从 `created` 调用一次；之后抛 `illegal_transition` |
| `wake()` | 请求一次 pump；非 `running` 时无操作 |
| `tick()` | 单飞执行一次领取/派发；非 `running` 返回零报告且不访问 Store |
| `stop()` | 置 `stopping`、清定时器、等待在途 Handler 收口，然后 `stopped` 并释放 lease |
| `enqueueTask({ personaId, kind, channel, priority?, payloadRefs?, scheduledAt? })` | `kind` 必须已注册（否则 `invalid_argument`，不分配 id、不落库）；分配内部 taskId、经 `insertQueuedTask` 入队并唤醒 |
| `pauseTask` / `resumeTask` / `cancelTask({ personaId, taskId })` | 具名 CAS 迁移；未命中抛 `illegal_transition`，不盲写 |

**领取与排序**：只在 Persona 为 `RUNNING`、任务 `queued` 且已到期、kind 已注册、并发有额度时，通过 `claimNext` 原子领取。排序完全由 Persistence 决定：`priority DESC`，同优先级 `scheduled_at IS NULL` 最后、`scheduled_at` 升序、`id` 升序。

**attempt / runId（D-RT1）**：每次领取由 `claimNext` 原子 `attempt + 1` 并写入新的 runId；运行期间 attempt 不变；失败重试重新领取再 +1；Recovery 的崩溃恢复不增加 attempt。Scheduler 不自行重复实现这些更新。

**失败与退避（P2/P3/D-RT3）**：Handler 抛错或 Promise reject 一律按可重试失败处理，直到 `maxAttempts`；固定退避 `nextScheduledAt = now + retryBackoffMs`，无指数退避/抖动/按 kind 配置。`maxAttempts` 与 `retryBackoffMs` 必须由装配层提供，没有库内默认值；Recovery 与 Scheduler 应传同一个 policy 对象。

**并发（D-SCH2、P4）**：`perPersonaChannelConcurrency` 默认 1（1..64），`maxConcurrentTotal` 默认 8（1..1024），仅进程内计数。Persona × channel 为独立调度单元；tick 从轮转游标开始遍历单元，每单元每轮最多领取一次，兼顾全局额度，避免固定顺序饿死后续单元。

**生命周期与 stop（P5/P8）**：创建时校验配置并取得 Scheduler lease；同一 Store 第二个 Scheduler 抛 `illegal_transition`。`stop()` 后不再领取、清空一次性定时器、不强制取消已运行 Handler；它在途 Handler 自然结束后完成状态收口，`stop()` 才返回并释放 lease。Handler 永不结束时 `stop()` 会一直等待。`stopped` 实例不可重启。

**唤醒（P6）**：事件驱动 + 最早到期时间的一次性定时器：`start`、`enqueueTask`、Handler 收口、pause/resume/cancel 成功都触发 `wake()`；存在未来任务时安排一个定时器；没有可执行任务和未来任务时不轮询。Persona 状态变化由调用方调用 `wake()` 通知（Daemon 装配负责，本包不自动监听）。

**Restore/Recovery 互斥（P7）**：同一 Store 对象上，Recovery 与 Scheduler 不能并行。Recovery 执行期间持有 recovery lease，Scheduler 存在期间持有 scheduler lease；冲突抛 `illegal_transition`。lease 在成功与异常路径都释放，Scheduler 只在整个 `stop()` 完成后释放。该互斥**不跨进程、不跨 Store 对象、不跨数据库连接**；跨进程互斥依赖 SH-007A 单实例锁（SH-008E 装配）。

**明确未实现**：不扫描 A/B、不读写检查点、不装配 Daemon、不启动 HTTP/WebSocket、不提供跨进程并发保证、不对 running 任务发送取消信号。

### 1.6 集成验证（SH-008D D4）

`tools/consumer-check` 分两半验证**构建产物**（`dist/`）：

- **编译期**（`tools/consumer-check/index.ts`）：以包名导入 `recoverRuntime`、`createScheduler`、`RecoverRuntimeOptions`、`RecoveryPolicy`、`SchedulerOptions`、`TaskScheduler`、`TaskHandler`；把同一个 `RecoveryPolicy` 同时传给 Recovery 与 Scheduler，用合法 Handler Map 构造 Scheduler；并保留负向断言（缺少 policy / handlers、非法 policy、公开 `TaskScheduler` 没有 `registerHandler`）。
- **运行期**（`run.mjs`）：在独立临时目录真实调用 `recoverRuntime`（空库返回 `incomplete: null`）与 `createScheduler`（`created` → `running` → `stopped`，`stats()` 无在途 Handler）；验证同一 Store 对象的 lease 双向互斥——Scheduler 存活时 Recovery 以 `illegal_transition` 拒绝且不改数据，Recovery 持租窗口内 Scheduler 创建失败、租约释放后可创建；并验证 `stop()` 在途 Handler 完成前 lease 不提前释放，完成后 Recovery 可取得。

D4 完成的是包内集成验证与文档收尾，并已随 SH-008D 整批验收通过；这不代表 Daemon 已装配（SH-008E），也不代表 SH-008E 或 SH-007B 已完成。

## 2. 不负责什么

1. **不接受外部指定的内部 ID。** 没有把调用方字符串收成 `PersonaId` 的函数。`createPersona` 的多余字段会被忽略。
2. **不在本包写 SQL，不做 snake_case 映射，不读环境变量。** 权威写入只经过 `@soul-harness/persistence`。
3. **不创建会话、思维、动作或冲突记录。** `allocateThreadId` / `allocateActionId` / `allocateConflictRecordId` 只产生符合格式的字符串。
4. **不实现** 扫描 A/B、检查点装载/写出、Daemon 生命周期、HTTP。入口导出 `recoverRuntime` 与 `createScheduler`；不导出 `createRuntime`、`checkpointAll` 或任何内部 lease helper。`acceptStimulus` 不是自由函数，只在 `createStimulusIngress` 返回的对象上；`enqueueTask` 是 Scheduler 实例方法，不是自由函数。
5. **不提升 epoch，不分配 `bootId`。**
6. **不保存历史 run。** OPEN-1 已决定：P1 不建 `runs` 表。
7. **不声称 H12 整条通过。** 本批只保证人格级写队列和状态行互不覆盖。记忆、激活、授权不在这里。

## 3. 与生命周期文档的差异

这些是本批的实现选择，不是把 [RUNTIME-LIFECYCLE](../../docs/architecture/RUNTIME-LIFECYCLE.md) 改写成另一套状态机。

| 点 | 本批做法 |
|---|---|
| 图上只画了 `CREATED → STARTING` | `start` 也接受 `STOPPED`。§4 要求崩溃归一之后显式重启，重启的落点就是 `STOPPED` |
| `stop` 从任意状态进入 `STOPPING` | 已经是 `STOPPED` 时不再绕一圈（version 不变）。已经是 `STOPPING` 时收成 `STOPPED`，只 +1 |
| 启动要装载检查点，停止要先写检查点 | **不做。** 那是 SH-008E。本批的 `STARTING` / `STOPPING` 只提交状态行 |
| 崩溃归一由 Daemon 在 RECOVERING 调用 | 函数在本包，且只收其它 boot 留下的 `STARTING` / `STOPPING`。`phases.ts` 仍是 `not_implemented`。独占 RECOVERING、且先于本 boot 启停，由 SH-008E 接线 |
| 图上有「任意失败 → FAILED」 | 没有 `failPersona`。`FAILED` 只作为已存在的状态被识别 |

`displayName` 长度 1..128（`PERSONA_DISPLAY_NAME_MAX_LENGTH`）、拒绝首尾空白和控制字符，是本批的入口限制。表本身没有这个 CHECK。

`beforeInsert` 是测试缝，生产调用省略。它在候选 id 已经通过占用预检查、`insertWithRuntimeState` 还没开始时运行；返回的 Promise 会在创建队列里被等待。另一个连接可以在这里提交同一个 id，让接下来的插入撞上真实的唯一约束。

`beforeCommit` 是测试缝，生产调用省略。它在判定合法之后、条件写之前运行；返回的 Promise 会在队列里被等待，用来观察 `version_conflict`。

`duringRead` 也是测试缝。它在同一次读事务里、人格行已经读出、`runtime_state` 尚未读出时运行，用来让另一个连接在中间提交。

## 4. 目录

```
packages/runtime/
├─ src/
│  ├─ index.ts                      # 唯一公共入口
│  ├─ errors.ts                     # RuntimeError
│  ├─ ids/{encode,allocate}.ts      # 冻结编码与分配
│  ├─ persona/{lifecycle,queue}.ts  # 状态机与人格级写队列
│  ├─ events/{schema,buffer,bus}.ts # P1 校验、TTL 缓冲、进程内 Ingress
│  ├─ recovery/{recover,budget}.ts  # P1 Runtime Recovery（SH-008D D2）
│  ├─ scheduler/scheduler.ts        # 进程内 Task Scheduler（SH-008D D3）
│  └─ store-lease.ts                # 进程内 Store lease；不从包根导出
└─ test/                            # 199 项，6 个文件
   ├─ allocator.test.ts             # 29 项。向量、时钟、碰撞、SQLite 主键
   ├─ allocator-sample.test.ts      # 2 项。OPEN-7 大样本
   ├─ persona-lifecycle.test.ts     # 24 项。真实 SQLite 上的生命周期
   ├─ ingress.test.ts               # 33 项。真实 SQLite 上的 P1 Ingress
   ├─ recovery.test.ts              # 61 项。真实 SQLite 上的 P1 Runtime Recovery
   └─ scheduler.test.ts             # 50 项。真实 SQLite 上的进程内 Scheduler
```

## 5. 依赖

| 方向 | 包 | 本批实际情况 |
|---|---|---|
| 允许依赖 | `contracts` | **已依赖**。格式校验、字母表和两份 Stimulus Schema 只引用 contracts，不在这里复制正则 |
| 允许依赖 | `persistence` | **已依赖**。只调用仓储与 `withRead`。`src/` 不导入 `node:sqlite`，也不拼 SQL |
| 校验器 | `ajv` | **已依赖**。只用来执行 contracts 导出的两份 Schema。校验失败对象会立刻丢掉，避免留住正文 |
| 被谁依赖 | 仅 apps | **还没有。** `soul-daemon` 未装配本包 |

`contracts` / `persistence` 不得依赖本包。

## 6. 对外接口

分配器：

```ts
allocateId(prefix, options?): HarnessId
allocatePersonaId(options?): PersonaId
allocateSessionId(options?): SessionId
allocateThreadId(options?): ThreadId
allocateRunId(options?): RunId
allocateEventId(options?): EventId
allocateActionId(options?): ActionId
allocateTaskId(options?): TaskId
allocateConflictRecordId(options?): ConflictRecordId
allocateMemoryNodeId(options?): MemoryNodeId
allocateMemoryEdgeId(options?): MemoryEdgeId
allocateMemoryFragmentId(options?): MemoryFragmentId
```

`AllocateOptions` 见 SH-008A：`now` / `randomBytes` / `isOccupied` / `maxAttempts`。

生命周期（写操作返回 Promise，因为要排队；参数错误也拒绝该 Promise。读操作是同步的）：

```ts
createPersonaLifecycle(options): PersonaLifecycle

createPersona({ displayName }): Promise<PersonaSnapshot>
getPersona(personaId): PersonaSnapshot | null
listPersonas(): readonly PersonaSnapshot[]
queryPersonas({ state? }): readonly PersonaSnapshot[]
startPersona(personaId): Promise<PersonaSnapshot>
suspendPersona(personaId): Promise<PersonaSnapshot>
resumePersona(personaId): Promise<PersonaSnapshot>
stopPersona(personaId): Promise<PersonaSnapshot>
restorePersona(personaId): PersonaSnapshot
normalizeCrashedPersonas(): Promise<readonly PersonaSnapshot[]>
```

Ingress（写操作和 `evictExpired` 返回 Promise；参数错误拒绝该 Promise。`readBuffered` / `listQueued` / `metrics` / `close` 是同步的）：

```ts
createStimulusIngress(options): StimulusIngress

acceptStimulus({ stimulus, externalSessionRef? }): Promise<IngressResult>
readBuffered(personaId, eventId): BufferedStimulus | null
listQueued(personaId): readonly QueuedStimulus[]
evictExpired(): Promise<readonly TtlClose[]>
close(): void
metrics(): { 'dedupe.body_unverifiable': number }
```

Scheduler（包根导出 `createScheduler` 与 `TaskScheduler`、`SchedulerOptions`、`EnqueueTaskInput` 等公共类型。`enqueueTask` 是实例方法，不是包根的独立函数。`acquireStoreLease` / `hasStoreLease` 只在 `store-lease.ts` 内部使用，不从包根导出）：

```ts
createScheduler(options): TaskScheduler

start(): void
wake(): void
tick(): Promise<TickReport>
stop(): Promise<void>
enqueueTask(input): Promise<TaskRow>
pauseTask(input): Promise<TaskRow>
resumeTask(input): Promise<TaskRow>
cancelTask(input): Promise<TaskRow>
stats(): SchedulerStats
```

`IngressResult` 是 `accepted`（`audited: false`）、`duplicate`（`bodyVerified: false`，状态可以是终态）、`expired`（提交后、ACK 前已经收成 `ttl_expired`）、`rejected`（缓冲没能留下，收成 `processing_failed`）、`refused`（缓冲已满，已落成 `expired` + `queue_overflow`）或 `backpressure`（在途受理已满，未入队、未落库）。没有 HTTP 状态码。`buffer_lost` 的定义仍以 DATA-MODEL 为准，只用于崩溃或重启后的恢复扫描。

错误码：`invalid_argument` / `invalid_clock` / `invalid_entropy` / `id_collision` / `id_encoding` / `not_found` / `illegal_transition` / `illegal_task_row` / `task_exhausted` / `version_conflict` / `schema_invalid` / `closed`。消息不回显时钟、熵、候选 ID、display name 或刺激正文。存储层的 `store_closed` 等错误原样抛出，不包装成 RuntimeError（创建人格时只有唯一约束会按分配器上限重试，耗尽才包装成 `id_collision`；Ingress 在去重键冲突时改走幂等返回）。

## 7. 测试

| 文件 | 覆盖 |
|---|---|
| `test/allocator.test.ts` | 30 项。已知向量、前缀不可混用、时钟进退、碰撞重试、真实 SQLite 主键冲突不覆盖、`src/` 无 SQL / 无环境读取，且只依赖 contracts 与 persistence；SH-013 E3 D8 增加 `mem`/`edg`/`frg` 命名分配器与格式断言 |
| `test/allocator-sample.test.ts` | 2 项。每个前缀（含 `mem`/`edg`/`frg`，共 11 个）10000 个 ID，另加同毫秒突发 10000 个；全部通过 contracts 的 `is*` / `parse*`，样本内唯一 |
| `test/persona-lifecycle.test.ts` | 24 项。真实迁移后的 SQLite：合法与非法转移、任意状态 stop、按 boot 区分的崩溃归一、按 ID 恢复且不新建、多人格隔离、同人格并发、过期 version 不覆盖、epoch 不变、检查点不被生命周期写掉、分页列表、日志失败不掩盖提交、双连接读快照、非法参数拒绝 Promise。创建路径另含：预检查发现 id 已占用时换号、插入撞上真实主键冲突时换号且不留下半截行、重试耗尽返回 `id_collision`、非唯一约束错误原样抛出 |
| `test/ingress.test.ts` | 33 项。真实 SQLite：信封正反例与注入时钟、去重不插第二行且不声称正文一致、终态不重开、唯一约束冲突后的幂等收敛、会话复用与关闭后新建、金丝雀正文只活在 TTL 缓冲里、source 与人格两级在途上限、入队前背压、过期正文不可读、受理期间 TTL 到期时返回值与库一致、提交后时钟抛错仍返回已提交状态并进入无正文收口队列、TTL 元数据失败后的重试且时钟抛错不产生未处理 rejection、定时器登记失败与提前触发后重注册失败都收成 `processing_failed`、快照不被事后篡改、`receivedAt` 取入口时间、人格与 source 隔离、同人格串行、日志失败不掩盖结果、非法配置与非法参数拒绝 Promise |
| `test/recovery.test.ts` | 61 项。真实 SQLite：`recoverRuntime` 的参数与预算、U1–U6、`attempt` 在恢复时不变、取消边界、无法物化的 attempt 按 `invalid_task_row` 失败关闭 |
| `test/scheduler.test.ts` | 50 项。真实 SQLite + 注入时钟/手动定时器：配置与 policy 校验、未注册 kind 不领取、attempt/runId 语义、priority / scheduled_at / id 排序、未到期与人格门控、每单元与全局并发、轮转公平、成功/失败收口、固定退避、maxAttempts 终止、Recovery 不增 attempt、pause/resume/cancel 与 running 取消拒绝、CAS 冲突不盲写、stop 等待与不重启、Store lease 双向互斥与异常释放、最早到期定时唤醒、wake 恢复、零忙轮询、日志不含 payload/异常正文、源码无 SQL、入口不导出 lease 内部件 |
| `test/memory-read-service.test.ts`（E6） | 真实 SQLite＋真实 memory-graph＋真实 keyProvider：请求 schema/绑定、默认 explicit 无有效种子空集（旧请求兼容）、`seedMode:'baseline'` opt-in 确定性基线及排序（`maxSeeds` 截断）、活跃子图与一次性片段解密、响应 `truncated`/`fragmentBudget` 与字节预算、多次读不写库、epoch 变化丢弃活跃集、version 变化重试一次、密钥失效跳过片段且无金丝雀泄漏 |

OPEN-7 的样本量就是那两个 **10000**。不把「统计上永不碰撞」写成验收。

`tools/consumer-check` 以包名导入 `createPersonaLifecycle`、`createStimulusIngress`、`recoverRuntime` 与 `createScheduler`，在构建产物上跑通人格生命周期、一次受理 / 去重、空库 Recovery、Scheduler 生命周期和同 Store lease 双向互斥；并确认 `createRuntime`、`recover`、`checkpointAll` 没有从包根导出，`enqueueTask` 只在 `TaskScheduler` 实例上，`acquireStoreLease` / `hasStoreLease` 不从包根导出。D4 修改了 consumer-check；此前 D3 的构建产物探测只是提交记录，不是 consumer-check 的覆盖。

## 8. 已知限制

1. 分配 `runId` 不会把历史尝试写入 `runs` 表——P1 没有这张表（OPEN-1，2026-11-20）。
2. 占用检测在创建人格时接的是 `getById`。分配器自己看不到唯一索引。索引冲突按 `ID_ALLOCATION_MAX_ATTEMPTS` 重新抽 id，耗尽才是 `id_collision`。其它数据库错误不走这条重试。
3. 重试上限 8 是 SH-008A 的实现选择，不是协议里的新常数。
4. 本包被构建、被测试，**不表示** Daemon 已经在恢复人格或受理事件。`normalizeCrashedPersonas` 不会自己在进程启动时跑。调用它的独占 `RECOVERING` 顺序属于 SH-008E。
5. 读操作不进写队列，因此可能看见 `STARTING` / `STOPPING` 这两个已经提交的中间态。
6. Scheduler 只保证进程内并发上限与 Store lease；跨进程互斥、单实例锁与 `RECOVERING` 顺序属于 SH-007A / SH-008E，本包不声称验证。多个 Store 对象指向同一文件时 lease 也互不可见。
7. 同步 CPU 密集型 Handler 会阻塞事件循环（禁止用法）。没有 Handler 硬超时。`stop()` 会一直等待在途 Handler；Handler 不结束时 `stop()` 也不返回。
8. Scheduler 尚未接入 Daemon（SH-008E）：Persona 变为 `RUNNING` 后需要装配层调用 `wake()`，本包不自动监听状态变化。
9. running 任务不支持取消（D-SCH3）；`cancelTask` 只改 `queued` / `paused`，`signal.aborted` 恒为 `false`，不会向 Handler 发送取消信号。
10. 已经 `STOPPED` 的 `stop` 不会顺便修理一张和人格行不一致的 `runtime_state`。正常路径的写入是一起提交的。
11. 没有扫描 A/B、检查点编排，也没有 HTTP。P1 的 `accepted` 不是审计，也不是已经理解。进程重启后内存缓冲不在。`recoverRuntime` 会把仍为 `received` / `accepted` 且 `archive_state='none'` 的行收成 `expired` + `buffer_lost`；这是包内函数。Daemon 启动时不调用它。把这次调用排进独占的 `RECOVERING` 属于尚未开始的 SH-008E。不调用该函数就重启，这些行会停在原来的活跃状态。
12. 在途上限和正文缓冲都记在本 Ingress 实例的内存里。两个 Ingress 共用一个库时，容量不会加总；生产部署是一个 Daemon、一个 Ingress。入队前的 `backpressure` 不会写成事件行。`personaAdmissionCapacity` 管的是在途受理，不管已经落库的正文份数。
13. 正文过期或缓冲登记失败都不依赖「先把库写成功」。元数据写失败时，正文已经不可读；只把 `eventId` 和原因码留在重试名单里，自动定时重试最多 3 次，之后靠 `evictExpired` 或同人格的下一次受理补写。重试回调里的异常会被接住，不会变成未处理的 rejection。提交已经成功之后，时钟再抛错也不会把这次调用变成失败。`close()` 会再试一次然后丢掉这份名单。进程退出后仍是 `accepted` 的行，要等 SH-008E 按 `buffer_lost` 收口。本批运行期不用 `buffer_lost`；缓冲没能留下时用 `rejected` + `processing_failed`。
14. `externalSessionRef` 会进 `sessions.external_id`。金丝雀测试覆盖的是刺激正文，不是这个适配器会话键。
15. 跨多个 source 的已受理缓冲总条数、总字节数和单条载荷上限留到 SH-010 做插件接入安全验收。本批不引入插件注册表。

## 9. SH-013 E5 编码提交器（提交器侧）

**状态口径：编码提交器（提交器侧）已落地；不表示"记忆功能/认知循环/遗忘已完成"。**

新增（`src/memory/**`，全部为 E5 additive；原有 E1–E4 行为保持不变）：

- `createMemorySubmitter`：严格 ajv 校验 `soul.memory.encode.proposal.v1` → 单 persona 绑定 → 注册 kind/relation → 结构（tempId 唯一、边引用、拒绝自环）→ UTF-8 字节预算（片段 8 KiB / 整批 32 KiB，加密前校验）→ 事务外 persona RUNNING/version/epoch、event accepted/archive/attention 门禁/TTL/缓冲存活校验 → 逻辑幂等预查 `(persona_id, source_event_id)` → 分配 `mem_/edg_/frg_` → 每片段随机 32B 密钥注入 `KeyProvider` 并 AEAD 加密（事务外）→ 调用 persistence 单短事务 `memoryEncodes.write` 复核并原子写入 → 进程内 post-commit 回调/元数据日志 → 通知等待器。空批（0 节点 0 边）返回 `noop_empty` 无写入；重复事件返回 `duplicate` 无写入；stale（版本/epoch/事件/TTL/attention/缓冲）返回 `memory_proposal_stale` 无写入。
- `createEncodeTaskHandler`：`stimulus.encode` 处理器；先查事件行与剩余 TTL（过期/不可编码直接完成，不调用适配器等待），在 `min(剩余TTL, 30s)` 内等待提案结算；成功/重复/stale/取消均完成任务，超时或提案被拒抛出交由既有 Scheduler 有界重试（重试受 TTL 约束）。编码失败不回滚事件。
- `createMemoryEncodeSessionCleanup`：会话关闭时取消该会话事件对应的 queued/paused `stimulus.encode` 任务并解除等待器。
- `createStimulusIngress` 新增可选 `onAccepted`（仅信封元数据，无 payload）与 `onSessionClosed` 钩子、`hasBuffered` 与 `closeSession` 方法（`closeSession` 丢弃该会话缓冲正文、按 `expired(ttl_expired)` 收口事件并触发钩子）。钩子失败只记日志，不影响已提交刺激。
- 提交器依赖新增 `@soul-harness/memory-graph`（仅复用 AEAD 加密原语与 `KeyProvider` 类型）；公开入口不导出任何测试 seam 或内部实现。

### E5 诚实限制

1. **E5 记忆重启不可解（S4 = K-A）**：每个片段使用提交时生成的随机 32B 密钥并注入进程内 `KeyProvider`；密钥不持久化，Daemon 重启后已写密文不可解。持久密钥托管/包裹/轮换归 E7。
2. **无持久 memory Outbox（S3 = O-A）**：提交后仅进程内 post-commit 回调与元数据日志；不写持久通知表，偏离冻结 §7.1 Outbox 措辞（Owner 已知悉接受）。
3. **派生索引刷新为显式 no-op（S5）**：E5 不写常驻明文 FTS/向量/索引。自 SH-013 E6 DP1 C-Fix 起，新建节点 `contentEpoch = 1`（节点局部内容/索引代际），与 Persona 遗忘代际 `personas.epoch` 分离；正文替换 bump 归 E7。E6 只读召回 API 的向量索引在 `memory-graph` 进程中易失构建，不参与 HTTP 读路径；生产语义嵌入归 E8。
4. **无生产会话关闭入口（S6 = C-A）**：`perception.clearSession` 与 Ingress 可选钩子已落地，但当前无生产路径自动调用。
5. **幂等无索引 O(N)（DP3 = A）**：`(persona_id, source_event_id)` 通过既有分页扫描查找；未新增 migration/index；禁止内容哈希/指纹。
6. **适配器版本来源待 E6（DP7）**：E5 仅以提案构造的 `baseVersion/baseEpoch` 与 persona 行版本/epoch 做事务外＋事务内双校验。
7. **事务内禁 IO/模型/网络**：加密、ID 分配、校验全部在事务外；事务只做守卫复核＋ INSERT。
8. **正文不旁路留存**：正文只在请求内存、加密前短暂缓冲与密文中；不进日志、错误体、`tasks.payload_json`、`events.summary`、checkpoint；错误消息固定。
9. **单写入者／SQLite 同步**：短事务以 `withWrite` 单写者保证；无跨进程分布式锁语义。
10. **降级边界**：等待器超时抛出由 Scheduler 重试；外部适配器模型失败/超时不会阻塞 `/v1/stimuli`，事件保持 `accepted`；TTL 到期后重试自动停止。

### SH-013 E7.R1-A Event 遗忘代际绑定（runtime 侧）

- Ingress admission 在只读事务读取 persona 并捕获 `epoch`（`admissionEpoch`），提交事务内由 persistence 重读 persona epoch 复核；不一致拒绝（内部 `version_conflict`，Daemon 映射既有 `conflict` 409），不落有效 Event，并记录结构化日志 `ingress.epoch_conflict`（仅 `personaId`/`admissionEpoch`/`commitEpoch`，无正文）。
- 提交器外层守卫与批写事务内守卫均校验 `event.acceptedEpoch === persona.epoch`；`NULL`（旧 Event）或不等按既有 `memory_proposal_stale` 处理，不写入任何记忆行。
- 过期、拒绝、attention 更新、重复投递、TTL 与重启恢复均不刷新 `accepted_epoch`；旧 Event 不会因重放、迟到或并发提交复活已遗忘记忆。

## 10. SH-013 E6 只读主观记忆召回服务（runtime 侧）

**状态口径：activation 数值引擎＋只读主观召回 API 已落地；不表示"记忆功能/认知循环/遗忘已完成"，也不表示 P4 或自动召回策略已实现。**

新增（`src/memory/read-service.ts`、`read-errors.ts`，均为 E6 additive；E1–E5 既有行为保持）：

- **`createMemoryReadService({ store, memoryGraph, logger?, now?, activationDefaults?, maxGraphNodes?, maxGraphEdges?, maxResponseBytes? })`**：只读单次 `stepActivation`（`dtMs=0`、初始状态为空），不持有跨请求激活状态；`read({ body, boundPersonaId })` 同步返回 `MemoryReadResponse`。
- **请求纪律（DP4 澄清 / seedMode 适配器 opt-in）**：严格 ajv 校验 `soul.memory.read.request.v1`（严格模式＋注册 `x-ephemeral` 注解 keyword）与 persona 绑定交叉校验；`seedMode` 可选，默认 **`explicit`**（旧请求无该字段仍合法且行为＝仅显式种子）：只用合法显式 `seedNodeIds`，缺省/空/全部无效返回合法空活跃集，**无自动 fallback**。仅当适配器显式传 `seedMode: 'baseline'` 时才使用**内核确定性基线种子**（忽略 `seedNodeIds`）：从图快照中仅 `ACTIVE`/`FADING` 节点按 `accessibility × salience` 降序、`vividness` 降序、`updatedAt` 降序、`nodeId` 字典序升序排序，取前 `maxSeeds`（默认 20）个且 `activation=1`；这是非认知确定性基线，入口策略决定权仍在外部适配器。不存在、跨 persona、非 `ACTIVE`/`FADING` 的显式 seed 仍**静默不采纳**；格式非法（重复 seed、超 20 个、额外字段、非法 `seedMode`）由 contracts schema 统一 `schema_invalid` 400，不泄露内部原因。`limit` 省略默认 20，作为激活 `maxActiveNodes`。
- **图快照**：通过 `memoryGraph.listNodes` / `listEdges` 分页读取绑定 persona 的图（默认上限 5000 节点 / 10000 边，可配置；截断记录元数据 `memory_read_graph_truncated`），不跨 persona。激活传播/子图上限/Hub 抑制遵循 `@soul-harness/activation` 默认参数与硬上限。
- **快照一致性**：读 persona `version`/`epoch` → 读图快照 → 激活 → 解密前复核 → 解密并释放临时句柄 → 返回结果前再次复核。任一次复核发现 `epoch` 变化，丢弃整批节点、边和片段，返回空集及最新 `baseVersion`/`baseEpoch`。仅 `version` 变化时整个请求最多重取一次，仍不一致返回空集及最新值。`baseVersion = personas.version`，`baseEpoch = personas.epoch`（contracts `PersonaEpoch` 品牌语义）。
- **一次性片段解密**：仅活跃节点经 `memoryGraph.listFragmentsByNode` + `getFragment` 解密，逐个 `EphemeralText.take()` 一次并 `dispose()`；密钥不可用/失效/解密失败跳过该片段并记录仅元数据日志（`memory_read_fragment_skipped`，不记正文/密钥/底层错误）；响应片段数 ≤256、UTF-8 响应预算默认 256 KiB（超限截断并记录元数据）；响应返回 additive `truncated` 与 `fragmentBudget`（`maxFragments`/`maxBytes`/`returnedFragments`/`returnedBytes`/`truncated`），不缓存明文、不写权威库、不改 persona version/epoch/记忆行、不写 `activation_states`、无新 migration、无第三方运行时依赖。
- **审计日志**：只写元数据事件 `memory_read_completed` / `memory_read_failed` / `memory_read_fragment_skipped` / `memory_read_graph_truncated`（`personaId`、`baseVersion`、`baseEpoch`、`nodeCount`、`edgeCount`、`fragmentCount`、`skippedFragmentCount`、`readBytes`、`seedCount`、`code`、`outcome` 等）；不记录片段正文、节点正文、密钥或密文。

### E6 诚实限制

1. **只读主观召回、默认 explicit＋baseline 适配器 opt-in**：没有 entry policy、认知策略、自动向量召回、渲染或认知循环；默认仅使用调用方提供的 `seedNodeIds`（无有效种子为空活跃集，无自动 fallback）；只有适配器显式 `seedMode: 'baseline'` 时才使用排序公式固定的内核基线种子（非语义/非认知，入口策略决定权仍在外部）。`POST /v1/memory/read` 是能力门控只读 API，不是完整记忆功能。
2. **向量索引不参与 HTTP 读路径**：E6 在 `memory-graph` 落地进程内易失向量索引与确定性非语义嵌入基线，但读服务只做图上的 spreading activation；向量索引供后续 E8/上层使用，无持久索引/向量表。
3. **激活状态为易失/单步**：runtime 读服务不持久化激活状态、不写 `activation_states`；`@soul-harness/activation` 的 per-persona 引擎为纯内存，重启即空。
4. **快照不一致按失败关闭**：epoch 变化或重试后 version 仍变化时返回合法空活跃集与最新 base 值，不返回可能跨越遗忘代际的活跃节点。
5. **无片段/密钥则无正文**：默认 Daemon `KeyProvider` 为空（失败关闭），重启后 E5 随机密钥不持久化（S4），片段解密失败按跳过处理；持久密钥与正文替换 bump 归 E7，生产语义嵌入归 E8。

## 11. SH-013 E7C 显式巩固观察窗口

`beginObservedConsolidation({ store, personaId, reader, policy?, now? })` 为可信运行时提供单个人格的调度接口。只在有完整观察来源时开启，使用同一 Store 的 E6 读取服务。普通 `readService.read()` 和 HTTP 请求保持原样，未自动接入巩固。没有常驻定时器。上层在返回的 `endMs` 调用结算，并在停止、撤权、关闭或中断时取消。

1. 只有 `status === 'ready'` 才开始观察。人格未运行、候选节点超过 5,000 个或时间与已结算区间重叠时不开窗。
2. 在窗口内通过 `window.read({ body, boundPersonaId })` 读取。沿用 E6 Schema、人格绑定和限额。默认 `rendered`，在实际向上下文渲染后调用一次 `read.rendered(ids)`。只允许本次活跃集内的节点。明确没有渲染时传入空数组。最多同时保留 64 条待确认读取及合计 5,000 个节点 ID，不保留正文。
3. 明确指定 `policy.recallTrigger = 'activated'` 时，使用 E6 本次实际选中的节点，不提供渲染确认函数。两种触发方式都不会把事实闸门访问计为主观回忆。
4. 调用 `window.finish(true)` 前必须确认整个周期观察完整。未确认的读取、丢失信号、停机或重启不能补造观察。存在缺口时调用 `window.finish(false)` 或 `window.cancel()`。当次写入失败会回滚并关闭窗口，不凭估计值补跑。
5. 结果与故障边界见 [E7C 方案](../../docs/SH-013-E7C-PLAN.md)。[读取与巩固用例](test/memory-read-service.test.ts) 验证读取和确认阶段不写库、只强化渲染子集、结算后 E6 排序变化、确认丢失与错配处理。

## 12. SH-015 连续联想

受信任的进程内调用方可使用 `openMemoryAssociation({ store, personaId, explorationSeed? })`。只有 `status === 'ready'` 才能推进。图变化、人格停用、换代或遗忘会使旧会话在下一次核对时关闭。结束、撤权及关库前均应主动 `dispose()`。调用方自行释放已收到的帧和向量。

该入口只返回 ID、数值和运行标志。该进程内会话没有常驻计时器或新权限。E6 召回结果及巩固观察窗口保持请求隔离。见 [接口示例与完整失效条件](../../docs/reviews/SH-015-ASSOCIATION.md)。

## 13. SH-015 S1 按需语义读取

`createAssociationReadService({store, reads})` 供鉴权后的传输层调用，不能将 `boundPersonaId` 和 `capabilityId` 交给请求方指定。`prepare` 用 E6 选出有限片段，`resolve` 用一次性回执、原选择和有序分数重新读库并核对状态。会话只推进最多九帧，释放前后均检查有效性。每凭证最多一批，全局 32 批，60 秒到期。关闭时调用 `dispose()`。此入口不确认呈现、不触发巩固、不保存正文或模型索引。

[运行时测试](test/memory-read-service.test.ts)覆盖跨凭证、内容替换、预算、失效与结果释放期间遗忘。详见 [S1 运行条件](../../docs/reviews/SH-015-SEMANTIC.md)。
