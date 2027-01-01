# @soul-harness/persistence

Soul Harness 持久化层：提供 SQLite 打开与迁移、单写入者事务、字段映射与各仓储的类型/接口。

## 状态

**半成品（half-baked）**：P2 已验收，P3 未实现。仅供预览，不保证稳定性。

## 安装

```bash
npm install @soul-harness/persistence@half-baked
```

## 用法

```ts
import { openStore, migrate } from '@soul-harness/persistence';

const store = openStore({ file: './soul.db' });
migrate(store);
store.close();
```

## 许可

LGPL-3.0-only

## 仓库

https://gitee.com/wblnn/soul_-harness_2.0

---

- **地位**：P1 唯一的 SQLite 访问层。任何模块都不得自行打开数据库文件、转换字段名或直接写表。
- **状态**：**批次 A（数据库基础与 Migration）+ 批次 B（事务、字段映射、六表 Repository）+
  批次 C（检查点读写与恢复读取）+ 批次 D（集成验收）已完成**；
  **SH-013 E2（P3 存储底座）已落地**：0007–0009 schema、密钥指针接口、memory/factual/activation/gate-audit
  仓储与 `walCheckpointTruncate` 原语；
  **SH-013 E4 存储增补已合并（P0 复核签署见 E4 方案稿 §16）**：0010 `persona_security_mode_audits`、0011
  `adapter_registry.scopes_json`、`personas.compareAndSetSecurityMode` 共享 `version` CAS、
  切换审计仓储与 adapter scopes（单 persona 绑定）。
  **这不是"记忆功能/遗忘/闸门/加密已实现"**：AEAD 加密与内存密钥管理已由 E3 落地；E4 复用
  `KeyProvider` 实现模式切换/闸门服务编排；生产文件主密钥/包裹/轮换归 E7/Daemon（DP2 A 注入式，
  E4 不交付生产密钥文件）；遗忘事务编排归 E7。恢复 Runtime 对象、认知状态重建与生命周期编排属后续阶段。
  **SH-013 E7 存储增补（additive）**：0012 `erasure_tombstones`（`persona_id, node_id, erase_epoch, erased_at, reason_code`，`PK(persona_id,node_id)`，无 FK 以保留删除后墓碑）；`repos.erasureTombstones` 仓储；`forgetPersonaRecordsInTx(tx, input)` 事务内删除 persona 的 edges/fragments/nodes + 清 activation_states + 墓碑 + epoch/version 递增原语（编排/checkpoint/密钥/派生索引在 `memory-dynamics`）。0001–0011 与既有仓储/方法不改。
  **SH-013 E7.R1-A 存储增补（additive）**：0013 `events.accepted_epoch`（旧行保持 `NULL`，永不回填）；`events.commitP1Envelope` 必填 `admissionEpoch`，在写事务内重读 persona epoch 并仅在一致时写入 `accepted_epoch`，不一致抛 `epoch_conflict` 且不落行；`memoryEncodes.write` 事务内复核 `event.accepted_epoch === persona.epoch`（`NULL`/不等判 stale `event_epoch_mismatch`）；过期/拒绝/attention 等生命周期更新不触碰 `accepted_epoch`。
  **SH-013 E5 存储增补（Owner S1 = P-B / S2）**：仅 additive，不改既有方法与行为、不加 migration/index——
  `events.setAttentionOutcome`（仅 `accepted` 且 `archive_state='none'` 条件写，不写通知）与
  `createMemoryEncodeBatchRepository` / `repos.memoryEncodes.write`（单 `withWrite` 内复核 persona
  RUNNING/version/epoch、event 状态/attention/TTL、逻辑幂等键 `(persona_id, source_event_id)`，
  原子插入 nodes→fragments→edges，任一失败整批回滚）。**本包仍不做加密/密钥/ID 生成/业务编排**；
  幂等无索引 O(N) 扫描（DP3 = A）；持久 memory Outbox 不在 E5（S3 = O-A）。
- **集成验收**：`test/integration.test.ts` 覆盖真实文件的完整链路（open → migrate → 六表读写 →
  检查点 → close → 重新 open → 再 migrate → 读回），并在 `tools/consumer-check` 中以包名导入、
  真实建库跑通一次消费流程。
- **上位文档**：[DATA-MODEL](docs/architecture/DATA-MODEL.md) §1/§3/§6/§8、[MODULES](docs/architecture/MODULES.md) §2–§3、
  [RUNTIME-LIFECYCLE](docs/architecture/RUNTIME-LIFECYCLE.md) §2/§9、[TRUST-BOUNDARIES](docs/architecture/TRUST-BOUNDARIES.md) §5.1/§11.3。

## 1. 负责什么

| 能力 | 说明 |
|---|---|
| 连接与生命周期 | `openStore()` / `Store.close()`；自动创建父目录；不自动执行迁移 |
| 连接不变量 | `journal_mode=WAL`、`foreign_keys=ON`、`secure_delete=ON`、`busy_timeout`；打开后**读回断言** |
| Migration | 目录或数组来源统一校验、版本唯一、升序、checksum、逐文件事务 |
| 结构校验 | `verifySchema()` 对照 0001–0017 全部表、索引、触发器、列顺序与 schema 指纹 |
| 事务 | `withWrite` / `withRead`；单写者、同步回调、嵌套拒绝、句柄失效保护 |
| 字段映射 | snake↔camel 纯机械转换；JSON 列带 schema 标识；布尔 0/1 |
| Repository | 六张 P1 表的基础 CRUD；错误分类；分页上限 |
| P3 存储底座（SH-013 E2） | 0007–0009、`personas.security_mode`、`memory_nodes`/`memory_fragments`/`memory_edges`/`activation_states`/`factual_records`/`factual_gate_audits` 仓储、行内密钥指针（只存指针）、`state_version`/`content_epoch` CAS、`emotion-codec` |
| WAL 截断原语（SH-013 E2） | `walCheckpointTruncate(store)`：事务外执行 `PRAGMA wal_checkpoint(TRUNCATE)`；遗忘事务编排仍属 E7 |
| E4 存储增补（SH-013 E4） | 0010 `persona_security_mode_audits`（切换审计，不自动裁剪）、0011 `adapter_registry.scopes_json`、`personas.compareAndSetSecurityMode`（模式+version CAS）、adapter scopes 校验与单 persona 绑定（业务编排在 `factual-record`） |
| E5 存储增补（SH-013 E5，additive） | `events.setAttentionOutcome`（仅 accepted 条件写）；`memoryEncodes.write` 单事务批写 nodes/fragments/edges（事务内重核 persona/event/attention/TTL 与逻辑幂等键；stale/duplicate 不写；失败整批回滚）。不改既有仓储方法、不加 migration/index |
| E7 存储增补（SH-013 E7，additive） | 0012 `erasure_tombstones`；`repos.erasureTombstones`；`forgetPersonaRecordsInTx(tx, input)`（单写事务内删边/片段/节点、清 activation_states、写墓碑、epoch/version+1；缺失 persona 返回 null）；不改既有仓储方法/0001–0011 |
| E7.R1-A 存储增补（SH-013 E7.R1-A，additive） | 0013 `events.accepted_epoch`；`commitP1Envelope` 必填 `admissionEpoch`、写事务内复核 persona epoch（不一致 `epoch_conflict` 拒绝且不落行）；`memoryEncodes.write` 事务内校验 `event.accepted_epoch === persona.epoch`（NULL/不等 stale）；生命周期更新不改写 `accepted_epoch`；不改既有迁移/公开错误面 |
| E7.R1-B1 存储增补（SH-013 E7.R1-B1，additive） | 0014 `memory_key_ledger`＋`memory_forget_aftercare`（七状态账本、staged/active/pending_destroy/destroying/destroyed 原语、persona 域唯一索引 `ux_ledger_persona_pointer`、内容表 partial unique `ux_nodes/fragments_persona_key`）；legacy 回填前置只读审计 fail-closed |
| E7.R1-B2 存储增补（SH-013 E7.R1-B2，OD-6=A/OD-9=A） | 0015 `ux_factual_persona_key`（factual 行级独占；前置审计 `auditFactualKeyPointers` 同 Persona 重复/非法指针 fail-closed）；`retireContentKeyInTx` fail-closed 原语；`memoryNodes.updateCas/deleteById`、`memoryFragments.deleteById`/`forgetByNodeId` 在同事务内将旧 key 转入 `pending_destroy`（缺失/非 active/owner 不匹配整体回滚）；factual 仓储插入预检查（`key_pointer_occupied`）。内容替换/清空/删除/遗忘与账本状态迁移同事务；`forgetPersonaRecordsInTx` 不在本批范围（R1-C）。R1-B2.R1 修订：`updateCas` 的 CAS 前置校验先于任何账本迁移（CAS miss 不产生无内容引用的 active 孤儿 key）；`memoryNodes.deleteById` 返回 `{ deleted, retiredKeyPointer }`，`retiredKeyPointer` 为本次删除事务实际退役的指针，供调用方做即时 Provider 失效（`memoryFragments.deleteById` 仍返回 boolean，片段内容不可变故无需该契约）。R1-B2.R2 修订：`updateCas` 成功返回 `{ updated, retiredKeyPointer }`（原 `MemoryNodeRow`），`retiredKeyPointer` 为本次 CAS 事务实际从内容行移除并退役的指针（未退役为 `null`），CAS miss 仍返回 `null` 且无任何账本迁移 |
| E7.R1-C 精确领取增补（SH-013 E7.R1-C.2/C.3，additive） | `memoryKeyLedger.claimDestroy` 接受 `ClaimDestroyInput`（含可选精确目标过滤 `{ personaId, keyPointer }`，必须成对提供；仅收窄候选集，状态资格/锁内采样/租约判断/generation CAS 与全局领取一致，全局 `LIMIT 20` 行为不变）；`claimReclaiming` 保持 `ClaimKeyWorkInput`（不接受精确过滤字段，B1 orphan reclaim 状态机与领取资格不变）；`memoryForgetAftercare.claimExact({ personaId, eraseEpoch, workerId, leaseMs? })` 与 `claimNext` 共用统一资格谓词、退避/租约判断与 CAS；无新 Migration/Schema，既有方法契约不变 |
| E7C 主观记忆巩固 | 0016 `memory_consolidation_watermarks`。`memoryConsolidation.snapshot` 读取至多 5,000 个候选节点的指标与版本，超限拒绝。`commit` 在同一个写事务核对人格状态、代次、版本和周期边界，再条件更新节点与已结算时间。没有节点级回忆历史。显式遗忘同步清除本人格进度。详见 [E7C 方案](../../docs/SH-013-E7C-PLAN.md)。 |
| 检查点 | 版本化 envelope 的保存/读取；epoch 校验；损坏与不支持版本的明确判定 |

## 2. 不负责什么

1. **不判断业务语义**：不决定事件是否该被注意、是否形成记忆、人格该做什么。
2. **不访问 Archive**：无连接、无密钥、无解密能力；P1 的 archive 三列恒为 NULL/NULL/`none`。
3. **不暴露裸句柄**：`DatabaseSync` 不在包入口；事务回调只拿到有生命周期的 `Tx`。
4. **不做进程级单实例锁**：属 Daemon（RUNTIME §9 第 4 步）。
5. **不保存 P1 正文**：P1 六表无任何正文字段。
6. **不实现检查点语义**：只按 envelope 存取 `runtime_state.checkpoint_json`；不决定何时保存、不根据它重建 Runtime。
7. **不实现 P3 业务语义（E2 边界）**：不做 AEAD 加/解密、密钥生成/包裹/销毁/轮换（E3/E4）、ID 生成（runtime E3/E5）、
   闸门执行/`security_mode` 切换编排（E4 编排归 `factual-record`，本包只提供 CAS 与审计/仓储原语）、提交器/幂等执行（E5）、activation 引擎与读 API（E6）、遗忘事务/墓碑（E7）。
   密钥材料**不入库**：行内只有 `key_id`/`enc_key_id` 指针；Archive 密钥 Daemon 永不持有，本包无 Archive 密钥域。

## 3. 目录

```
packages/persistence/
├─ migrations/0001_init_core.sql          # P1 六表 + 六索引
├─ migrations/0002–0006_*.sql             # 通知 + adapter registry
├─ migrations/0007_personas_security_mode.sql
├─ migrations/0008_memory_graph.sql       # plan A：无常驻 memory_fts；含 ux_fragments_node_ordinal
├─ migrations/0009_factual_records.sql    # factual_records + factual_gate_audits
├─ migrations/0010_security_mode_audits.sql # persona_security_mode_audits（E4）
├─ migrations/0011_adapter_registry_scopes.sql # adapter_registry.scopes_json（E4）
├─ migrations/0012_erasure_tombstones.sql # erasure_tombstones（E7，无 FK，保留删除后墓碑）
├─ migrations/0013_events_accepted_epoch.sql # events.accepted_epoch（E7.R1-A，旧行 NULL fail-closed）
├─ migrations/0014_memory_key_ledger.sql   # memory_key_ledger + memory_forget_aftercare（E7.R1-B1）
├─ migrations/0015_factual_key_exclusivity.sql # ux_factual_persona_key（E7.R1-B2，前置审计 fail-closed）
├─ migrations/0016_memory_consolidation_watermarks.sql # 每人格一条巩固进度（E7C）
├─ migrations/0017_memory_graph_revisions.sql # 每人格一个图快照失效标记（SH-015）
├─ src/
│  ├─ index.ts                     # 唯一公共入口
│  ├─ errors.ts                    # PersistenceError + 受控错误码
│  ├─ mapping.ts                   # snake↔camel、JSON 列、布尔
│  ├─ db/{open-store,store,pragmas,rows,read,classify,wal-checkpoint}.ts
│  ├─ tx/{coordinator,statements,read-guard-fault}.ts
│  ├─ checkpoint/format.ts        # 版本化 envelope 的编码/校验
│  ├─ keys/pointer.ts              # 密钥指针域/形状校验（subjective/factual）
│  ├─ memory/emotion-codec.ts      # emotion_json 编解码（独立模块）
│  ├─ migrations/{types,expected-schema,load,migrator}.ts
│  ├─ repositories/{personas,sessions,events,tasks,runtime-state,checkpoint,schema-migrations,
│  │                 memory-nodes,memory-fragments,memory-edges,activation-states,
│  │                 factual-records,factual-gate-audits,p3-shared,shared,index}.ts
│  └─ types/rows.ts                # camelCase 行类型（复用 contracts 品牌 ID）
└─ test/                           # 44 个测试文件，真实 SQLite 文件
```

## 4. 依赖

- 运行时依赖：`@soul-harness/contracts`（仅类型与枚举；品牌 ID、事件状态等）。
- 数据库驱动：Node 内置 `node:sqlite`，**无第三方数据库依赖、无 ORM**。

## 5. 事务模型

```ts
withWrite(store, (tx) => T): T     // T 必须同步；返回 Promise 视为错误
withRead(store, (tx) => T): T
```

| 保证 | 实现 |
|---|---|
| 单写者 | 单连接 + `BEGIN IMMEDIATE`；回调**同步**执行，JS 单线程下事务不可能被 `await` 打断 |
| 异步回调 | 运行时检测 thenable → `async_callback_unsupported`（回滚），**不做半支持** |
| 嵌套写 | 任何模式下的 `withWrite` 嵌套 → `nested_write` |
| 读嵌套 | `withRead` 在外层事务内**加入**外层（不新开事务、不提交），但叠加**深度计数**的只读守卫：最外层读作用域把 `query_only` 置 ON，全部退出后还原 |
| 只读强制 | 只读作用域（含嵌套）期间 `PRAGMA query_only = ON`（连接层）；读接口另只允许 prepare `SELECT/WITH/VALUES/EXPLAIN` |
| 事务控制权 | 回调**没有** `exec`，只有 `prepare()`；`BEGIN/COMMIT/END/ROLLBACK/SAVEPOINT/RELEASE/PRAGMA/ATTACH/DETACH/VACUUM` 一律 `statement_blocked` |
| 语句生命周期 | 每次 `run/get/all` 与迭代器每次 `next()` 都检查事务是否仍 active；事务结束后 → `transaction_closed` |
| 句柄形态 | `Tx`（`kind: 'write'`）与 `ReadTx`（`kind: 'read'`）是不同类型，不可互换 |
| 清理失败 | 读守卫恢复失败 → Store 标记 `store_unusable`；若回调本身成功，**调用整体失败**并抛出 `store_unusable`，绝不返回正常结果 |
| 事务失效 | Store 一旦 unusable，**当前活动事务同步失效**：新 `prepare` 抛 `store_unusable`，此前已 prepare 的语句抛 `transaction_closed`，`withWrite` 拒绝 COMMIT 并回滚 |
| 全操作失效 | unusable 后 **Repository 读**（`readDatabaseOf`）与 **Migration 公共 API**（`migrate` / `verifySchema`）同样拒绝，不只是写 |
| 错误保真 | 非 SQLite 错误原样抛出（identity 不变）；SQLite 错误分类后带 `cause` |
| 关闭后 | `store_closed`，不会静默重开 |

> **设计取舍**：不提供异步事务。`node:sqlite` 是同步 API，允许 `await` 会把事务拉长到跨越提交点之外，
> 正是"异步操作在事务结束后继续写库"的成因。需要异步工作时，应在事务**外**完成。
>
> **SQL 能力闸门**不是子串黑名单：它取注释与空白之后的**首个关键字**判定（`firstKeyword()`），
> 且依赖 `node:sqlite` 只准备第一条语句的行为（实测：`SELECT 1; SELECT 2` 只执行第一条）。
> 关键字闸门只决定"能不能 prepare"，**不承担只读判定**——`WITH … INSERT/UPDATE/DELETE`
> 首关键字是 `WITH`，会被闸门放行，但一定被 `query_only` 在 SQLite 执行层拒绝。
>
> **嵌套读作用域的只读性**：在外层写事务中开启 `query_only` 已在真实 SQLite 上验证——
> 写入（含 `WITH …` 形式）被 SQLite 以 `read_only_violation` 拒绝，读取仍能看到未提交行，
> 还原后外层事务可继续写入并正常提交。守卫按深度计数，连续/嵌套的多个读作用域互不干扰。
>
> **读守卫清理失败的语义**：`query_only` 无法恢复意味着连接状态未知，因此
> ① Store 立即标记为不可用，后续 `withRead`/`withWrite` 一律 `store_unusable`；
> ② 若回调正常返回，`withRead` 抛出 `store_unusable` 而不是返回结果；
> ③ 若回调已经抛错，**原始错误保持 identity 不被覆盖**，清理失败作为后续拒绝时的 `cause` 记录
> （消息只描述操作，不含 SQL 或路径）；
> ④ **正在运行的事务一并失效**：即使外层 `withWrite` 的回调捕获了内层错误并正常返回，
> 该事务也永不被提交——协调器在 COMMIT 前检查 Store 状态，改为 ROLLBACK 并抛出
> `store_unusable`；回调期间的新语句与已 prepare 的语句同样被拒绝。

## 6. 字段映射

| 规则 | 例 |
|---|---|
| camel → snake | `personaId` → `persona_id`、`adapterEventRef` → `adapter_event_ref` |
| snake → camel | `received_at` → `receivedAt` |
| 非法名 | 空、首字母大写、`__`、首尾下划线、含 `-`/空格 → `invalid_field_name`（**不修复**） |
| 行键转换 | `camelizeRow()` 只改键；`null` 原样保留，不转 `undefined` |
| 布尔 | `toDbBoolean` / `fromDbBoolean`；只接受 0/1，其他 → `invalid_column_value` |
| JSON 列 | `encodeJsonColumn(schemaId, payload)` 写入 `schema` 标记；`decodeJsonColumn` 校验；payload 自带 `schema` 被拒绝 |

映射**不生成 SQL**：Repository 用固定语句 + 参数绑定，映射只处理名称与列值形状。

## 7. Repository

| 表 | 方法 |
|---|---|
| `personas` | `insert` / `insertWithRuntimeState` / `getById` / `updateState`（版本自增）/ `compareAndSetState`（条件写）/ `commitLifecycle`（条件写并镜像 `runtime_state`）/ `list(limit)` / `listPage`（键集分页） |
| `sessions` | `insert` / `getById` / `findActiveByExternal` / `openActive`（只返回未关闭映射，关闭后插入新 id）/ `close` / `listByPersona` |
| `events` | `insert`（archive 三列不可设；`summary` 只接受 NULL；`adapterEventRef` 强制格式）/ `getById` / `findByDedupeKey` / `updateStatus` / `expireIfActive`（条件写：必须带 `personaId`，且仅 P1 `archive_state='none'`，只写 `buffer_lost`）/ `commitP1Envelope`（同一事务 `received` → P1 结局）/ `expireActive`（同一守卫，只接受过期原因码）/ `rejectIfActive`（同一守卫，只接受拒绝原因码）/ `listByPersonaStatus` / `listPageByPersonaStatus`（键集分页） |
| `tasks` | `insertQueuedTask`（只能建 `queued`）/ `getById` / `claimNext`（条件领取）/ `completeTask` / `failTask` / `failExhaustedTask` / `recoverRunningTask`（persona 作用域 CAS）/ `setTaskState`（四对迁移）/ `listByPersonaState` / `listPageByPersonaState`（键集分页 + attempt 过滤）/ `nextDueAt` |
| `runtime_state` | `upsert`（不触碰 checkpoint）/ `get` |
| `checkpoints` | `load` / `save`（见 §7.1；**无 clear**） |
| `schema_migrations` | **只读**：`listApplied` / `getLatest` |
| `memoryNodes` | `insert` / `getById` / `listPageByPersona` / `updateCas`（`state_version`+`content_epoch` 条件写）/ `deleteById` |
| `memoryFragments` | `insert`（同 `(node_id, ordinal)` 重复 → `unique_conflict`）/ `getById` / `listByNode` / `deleteById` |
| `memoryEdges` | `insert` / `getById` / `listPageByPersona` / `updateCas`（`state_version`）/ `deleteById` |
| `activationStates` | `listPageByPersona` / `replaceForPersona`（原子全量替换）/ `clear` |
| `factualRecords` | `insert` / `getById` / `listPageByPersona` / `deleteById` |
| `factualGateAudits` | `append`（仅元数据）/ `listPageByPersona`（**不自动裁剪**，DEFAULT 保留、自动裁剪仍不做） |
| `securityModeAudits` | `append`（迁移 + 处置组合/actor/时间/ID 校验）/ `listPageByPersona`（键集分页，默认不裁剪） |
| `adapterRegistry` | `insert`（`scopes` 词表校验/去重；非空 scopes 要求 `personaIds` 恰为 1 个）/ `rotate`（保留 scopes）/ 查询；视图暴露 `scopes` |
| `personas`（E4） | `compareAndSetSecurityMode({ personaId, expectedMode, expectedVersion, ... })`：一条 `UPDATE … WHERE security_mode=? AND version=?` 原子 CAS，成功 `version+1`，失败返回 `null` |

- 所有写入都经过 `withWrite`；Repository 不持有连接、不暴露 `DatabaseSync`。
- 列表查询默认 50、上限 500，越界 → `invalid_argument`，不存在"全表读取"入口。
- 错误区分：`unique_conflict` / `foreign_key_violation` / `check_violation` / `not_null_violation` / `db_error`。
- 返回 `null` 表示"不存在"（`getById`）或"未命中/未变更"（`updateState` 返回 `null`、`close` 返回 `false`）。

### 写入边界的两条硬校验（SH-006B.R1）

| 规则 | 行为 |
|---|---|
| `events.summary` 在 P1 只能为 NULL | 类型为 `summary?: null`；运行时任何非 NULL 值 → `invalid_column_value`，且**在事务开启前**拒绝，数据库不受影响（DATA-MODEL §3.1：摘要属内容，不得落库） |
| `adapterEventRef` 必须匹配 `^[A-Za-z0-9._:-]{1,64}$` | 复用 contracts 的 `isAdapterEventRef`；空串、超长、空白、换行、中文、非法字符 → `invalid_identifier`；**不 trim、不修复**；去重键行为不变 |

> 未追加数据库层 CHECK（会需要重建表）；当前由写入边界强制，`0001_init_core.sql` 保持原样。

### 7.1 检查点（SH-006C）

```ts
const result = checkpoints.load(personaId);   // 'absent' | 'present' | 'stale'
const stored = checkpoints.save({ personaId, epoch, refs?, updatedAt });
```

**存储格式**（`runtime_state.checkpoint_json`，DATA-MODEL §3.1 只允许游标/队列位置/版本号/活跃 ID 列表）：

```json
{
  "schema": "soul.runtime.checkpoint.v1",
  "version": 1,
  "epoch": 3,
  "refs": { "cursor": "sched:0:17", "threadIds": ["thr_…"], "runIds": ["run_…"] }
}
```

| 规则 | 行为 |
|---|---|
| `schema` | 必须是 `soul.runtime.checkpoint.v1`，否则 `checkpoint_version_unsupported` |
| `version` | 必须是 `1`；其他值（含字符串）→ `checkpoint_version_unsupported` / `checkpoint_invalid` |
| `epoch` | 非负整数；`save` 时**必须等于** `runtime_state.epoch`，否则 `checkpoint_epoch_mismatch` |
| `refs` | 可选；只允许 `cursor`（`^[A-Za-z0-9._:-]{1,128}$`，**整串精确匹配**）、`threadIds`、`runIds`（contracts 品牌 ID，各 ≤256） |
| 未知字段 | 一律拒绝（`checkpoint_invalid`）——防止未来写入方夹带正文 |
| 大小上限 | 64 KiB |
| 缺失 / 损坏 | 缺失 → `absent`；非法 JSON、缺字段、类型错误、超限 → `checkpoint_invalid`（**不得当作空检查点**） |
| 过期 | envelope `epoch` < 行 `epoch` → 返回 `stale`，**不删除**（丢弃是恢复流程的决定，见 RUNTIME-LIFECYCLE §4） |
| 超前 | envelope `epoch` > 行 `epoch` → `checkpoint_epoch_mismatch` |
| 无运行状态行 | `save` → `runtime_state_missing`；`load` → `absent` |

**事务与所有权**：

- `save` 在 `withWrite` 内执行单条 `UPDATE`（原子、失败回滚、旧检查点不变）；载荷在**开启事务前**校验。
- `load` 在 `withRead` 内执行，加入外层事务时能读到未提交的检查点。
- `runtime_state.upsert` 不写 `checkpoint_json`；`checkpoints.save` 只写 `checkpoint_json` 与 `updated_at`，两边互不覆盖。
- 嵌套调用仍受 SH-006B 约束：`save` 在外层事务内 → `nested_write`；Store unusable → `store_unusable`。
- **不提供 `clear()`**：架构只定义了恢复时"丢弃"过期检查点，没有授权删除已存检查点的接口。

### 7.2 键集分页与条件写（SH-008P）

恢复流程需要"能证明读全"和"不覆盖并发修改"，因此新增四个方法；**表结构、索引、迁移均未改动**。

| 方法 | 语义 |
|---|---|
| `personas.listPage({ afterId?, limit? })` | 按主键 `id` 升序的键集分页 |
| `events.listPageByPersonaStatus({ personaId, status, afterId?, limit? })` | 同上，先按 `persona_id` + `status` 过滤 |
| `personas.compareAndSetState({ id, expectedState, expectedVersion, nextState, updatedAt })` | 条件写；`version` 由语句自增（INV-V） |
| `events.expireIfActive({ id, personaId, updatedAt })` | 条件写，**仅** P1 缓冲丢失恢复：同一 `personaId` 下，`received`/`accepted` 且 `archive_state = 'none'` → `expired` + `buffer_lost`。不处理归档恢复（扫描 A / 扫描 B） |

**分页约定**

- 游标与 `ORDER BY` **使用同一列 `id`**（唯一、主键索引），因此翻页不可能跳行或重复；
- 首屏不传 `afterId`；末页返回行数 `< limit` 即结束；空页同样视为结束；
- `id` 之外的排序键（`created_at` / `received_at`）**不可**用作游标——它们不唯一；
  原有的 `list` / `listByPersonaStatus` 保持时间排序，不能用于完整扫描；
- 一次 `withRead` 内连续调用多页 = 同一读事务快照（WAL）：期间其他连接提交的
  插入/删除对本轮扫描不可见。快照外的变化由条件写 + 调用方的复核扫描处理；
- 上限仍为 500/次；非法游标或越界 `limit` → `invalid_argument`，且在**任何数据库访问之前**抛出。

**条件写约定**

- 守卫写在同一条 `UPDATE` 的 `WHERE` 中，不存在"先读后写"的竞态；
- 条件不匹配返回 `null`，**未修改任何字段**；
- `expireIfActive` **严格限于 P1 缓冲丢失恢复**（`archive_state = 'none'`），不处理归档恢复。
  同一条 `UPDATE` 的 `WHERE` 为
  `persona_id = ? AND id = ? AND status IN ('received', 'accepted') AND archive_state = 'none'`：
  - 按 ID 访问事件必须同时带 `personaId`（IDENTITY-PROTOCOL §1 第 5 条）。用人格 A 的 `personaId`
    过期人格 B 的 `eventId` 不会改任何列；`personaId` 在开事务前按 `isPersonaId` 校验，非法值
    → `invalid_identifier`（与 `adapterEventRef` 同一错误码；分页游标仍是 `invalid_argument`）；
  - `archive_state` 不是 `'none'` 的行（`pending` / `archived` / `failed` / `excluded`）一律不改。
    扫描 A（对象是 `pending`）和扫描 B（对象是 `failed` 等）要先对账归档状态；本方法不代替它们，
    也不会把这些行静默标成 `expired`；
  - `SET` 只写 `status`、`status_reason = 'buffer_lost'`、`updated_at`。`attention_outcome` 保持原值。
    终态 `acted` / `rejected` / `expired` 不会被命中；
- `version` 严格自增是持久化不变式：CAS 以 `version` 为令牌，若允许写入后版本不变会引入 ABA。

### 7.3 人格行与 `runtime_state` 同事务写入（SH-008B）

`compareAndSetState` 仍然只改 `personas`，不写 `boot_id`，也不碰 `runtime_state`。生命周期需要「状态、版本、boot id、runtime 行」一次落地，因此新增两个方法。它们不判断转移是否合法，也不接受调用方传入的 `epoch`。

| 方法 | 语义 |
|---|---|
| `insertWithRuntimeState(input)` | 同一事务插入 `personas` 与 `runtime_state`。`version` / `epoch` 用表默认值（0 / 1）。不写检查点 |
| `commitLifecycle({ id, expectedState, expectedVersion, nextState, updatedAt, bootId? })` | 条件写。命中则 `version` 严格 +1，并把结果行镜像到 `runtime_state`。未命中返回 `null`，两表都不变 |

`bootId` 省略时保留 `personas.boot_id`；传入 `null` 则清空；传入合法 `BootId` 则覆盖。镜像行的 `boot_id` 与 `epoch` 取自刚写完的人格行，因此 epoch 不会在这里被增加。两条语句都不包含 `checkpoint_json`，已有检查点保持原样。

参数在打开事务之前校验：非法 `PersonaId`、`BootId`、状态名或非安全整数 → `invalid_identifier` / `invalid_argument`，库不变。

### 7.4 会话复用与 P1 信封提交（SH-008C）

Ingress 需要两件现有方法做不到的事：在一个写事务里区分「活跃会话」和「已关闭会话」，以及把事件从 `received` 推进到 P1 结局之后再提交。表结构没有变。

| 方法 | 语义 |
|---|---|
| `sessions.openActive({ id, personaId, adapterId, externalId, openedAt })` | 已有 `closed_at IS NULL` 的同键行则返回它（`created: false`），不使用调用方这次带来的 `id`。没有则插入 `id`（`created: true`）。已关闭的行不会被打开。唯一冲突若能再读到活跃行，返回那一行；主键被别的外部引用占用则抛 `unique_conflict`，调用方另分配 id |
| `events.commitP1Envelope(input)` | 同一 `withWrite` 内先插入 `status='received'`（归档列不出现在语句里，保持 NULL / NULL / `'none'`），再更新为 `accepted`，或 `expired` + `queue_overflow`。提交后看不到中间的 `received`。不接收正文。去重键或主键冲突 → `unique_conflict`，事务回滚 |
| `events.expireActive({ id, personaId, updatedAt, reason })` | 与 `expireIfActive` 同一条守卫：`persona_id` + `id` + `status IN ('received','accepted')` + `archive_state='none'`。`reason` 只能是过期原因码。未命中返回 `null`，终态和非 `none` 的归档状态都不改 |
| `events.rejectIfActive({ id, personaId, updatedAt, reason })` | 同一条守卫，但写成 `rejected`。`reason` 只能是拒绝原因码。不写 `buffer_lost`。未命中返回 `null` |

`expireIfActive` 仍只写 `buffer_lost`，语义与 SH-008P / PR #3 相同，没有改成通用方法。运行期把活跃事件收成 `rejected` 走 `rejectIfActive`，不借用 `buffer_lost`。`openActive` 的 `externalId` 必须是去掉首尾空白、不含空白或控制字符、长度 1..256 的字符串（`ACTIVE_SESSION_EXTERNAL_ID_MAX_LENGTH`）。这是写入边界，不是协议里的新字符集；超限在开事务前拒绝。原有 `sessions.insert` 不套用这条长度限制。

`commitP1Envelope` 的 `outcome` 只允许 `accepted`，或 `expired` 且原因为 `queue_overflow`。其它形状在开事务前 → `invalid_argument`。

### 7.5 任务状态机与条件写（SH-008D D1）

`tasks` 不再有通用状态写入：`insert` 与 `updateState` 已移除。每条边只对应一个方法，且守卫写在同一条 `UPDATE` 里，不存在「先读后写」的窗口。

| 方法 | 守卫 | 结果 |
|---|---|---|
| `insertQueuedTask({ id, personaId, kind, channel, priority?, payloadRefs?, scheduledAt? })` | 无 state/attempt 入参 | 只能生成 `queued`、`attempt=0`、`run_id`/`started_at`/`finished_at` 全 NULL |
| `claimNext({ personaId, channel, now, runId, maxAttempts, kinds })` | queued + 同 channel + 到期 + `typeof(attempt)='integer'` + `0 ≤ attempt < max` + `kind IN (…)` + 人格 `RUNNING` | 单条 `UPDATE … RETURNING id`：`attempt+1`、写新 `run_id`、`started_at=now`、清 `finished_at`。`kinds` 为空 → 返回 `null` 且**不访问数据库** |
| `completeTask({ id, runId, expectedAttempt, finishedAt })` | `state='running'` + `run_id` + `attempt` | `done` |
| `failTask({ id, runId, expectedAttempt, maxAttempts, retry, finishedAt, nextScheduledAt })` | 同上 | `nextScheduledAt` **必填**（`number \| null`，`null` 表示立即到期）；`attempt < max` 时退回 `queued`（`finished_at=NULL`、`scheduled_at=nextScheduledAt`）；否则 `failed`。**即使 `retry=true`，到上限也只会 `failed`**。省略该字段 → `invalid_argument`，Persistence 不推导退避 |
| `failExhaustedTask({ id, expectedState, expectedAttempt, maxAttempts, finishedAt })` | `state ∈ {queued, paused}` + `attempt = ?` + `attempt ≥ max` | `failed` |
| `recoverRunningTask({ id, personaId, expectedRunId, expectedAttempt, maxAttempts, finishedAt })` | `state='running'` + `persona_id` + `run_id` + `attempt` + attempt 合法性 | `attempt < max` → `queued`（attempt 不变）；否则 `failed`（`finished_at=finishedAt`） |
| `setTaskState({ id, expectedState, nextState, at, maxAttempts? })` | 仅四对：`queued→paused`、`paused→queued`、`queued→cancelled`、`paused→cancelled` | 取消写 `finished_at=at`；`paused→queued` 额外要求 attempt 合法且 `< maxAttempts` |
| `listPageByPersonaState({ personaId, state, afterId?, limit?, attemptFilter? })` | 键集分页（`id` 游标） | `attemptFilter` **形状严格**：`{kind:'atLeast',value}` 恰好两个键（value 为非负安全整数），只匹配合法 attempt；`{kind:'invalid'}` 恰好一个键，匹配 `claimNext` 永远领不到的行。额外键、`null`、数组、非对象 → `invalid_argument`，在查询前拒绝 |
| `nextDueAt({ after })` | `queued` + `scheduled_at > after` + 合法 attempt | 最早未来到期时间或 `null` |

约束：

- 所有状态迁移都是**条件写**；条件不匹配返回 `null` 且零修改，不抛错（参数非法才抛 `invalid_argument`，且在开事务前）。
- `run_id` / `attempt` 是执行身份与并发令牌；`version` 不参与 tasks（该表没有 version 列）。
- `payload_json` 只允许 `{ eventId?, threadId? }`；未知键、非品牌 ID → `invalid_argument`，数据库零修改（DATA-MODEL §3.1）。
- `attempt` 合法性谓词统一为 `typeof(attempt)='integer' AND attempt >= 0 AND attempt <= 9007199254740991`；非法 attempt 既不会被领取，也不会被 `atLeast` 过滤误当成「已达上限」。
- 删除 `updateState` 后，没有任何公开方法能无条件改写 `tasks.state`；已有测试与调用点已改用上述方法。

## 8. Migration 机制

1. 文件命名 `NNNN_<snake_desc>.sql`；目录来源与数组来源**共用** `normalizeMigrations()`（校验 + 去重 + 升序）。
2. checksum = 归一化（CRLF/CR → LF）后内容的 SHA-256；始终由 SQL 文本推导，调用方无法注入。
3. 已应用迁移先校验 checksum；不匹配 → `migration_checksum_mismatch`，且不执行任何新迁移。
4. 待应用迁移逐个 `BEGIN IMMEDIATE … COMMIT`；失败回滚，不留半成品表与记账行。
5. 缺失版本 → `migration_not_found`；待应用版本低于已应用最高版本 → `migration_out_of_order`。
6. 允许版本不连续；追踪表由迁移器自举，`0001` 以 `IF NOT EXISTS` 重复同一 DDL。

### 回滚说明（forward-only，SH-013 E2 现实）

- 已应用迁移**永不回滚**（DATA-MODEL §8.3）；修正靠新增迁移/前向补偿。
- `0001_init_core.sql` 文件头写明测试环境的 DROP 顺序。
- **0007–0009 合并后**：Daemon 重启在 `MIGRATING` 阶段自动 `migrate()` 并 `verifySchema()`
  （`apps/soul-daemon/src/daemon.ts`），新库自动应用 0007–0009；0007 是带默认值的 `ADD COLUMN`，
  0008/0009 只新建表与索引，对 0001–0006 既有数据非破坏。
- **revert PR 不是回滚**：对已经升级的库，旧代码的 migration 源缺少 0007–0009 会报
  `migration_not_found`；即便绕过，旧 `verifySchema` 也会因 `personas` 多出 `security_mode` 列报
  `schema_mismatch`，Daemon 启动失败。恢复只能：① 停进程后恢复升级前备份（含 `-wal`/`-shm` 一起处理，
  会丢失升级后写入）；或 ② 前向补偿提交/新 migration。不存在 down migration。
- 只有**从未应用 0007–0009 的空库/旧库**，revert 代码才等价于回到原状态。
- 升级前建议停 Daemon 备份数据库文件，再启动让其自动迁移。

### 7.6 P3 存储底座（SH-013 E2）

- **Schema**：`personas.security_mode`（`subjective_forgetting` 默认① / `complete_record`②，
  `PersonaRow.securityMode` 只读暴露；E2 **不提供切换写方法**，切换/审计/处置归 E4）。
  `memory_nodes`、`memory_fragments`、`memory_edges`、`activation_states`、`factual_records`、
  `factual_gate_audits`；**不建常驻 `memory_fts`**（plan A）；`source_event_id` 可空且无全局唯一索引；
  `factual_records` 无 `byte_len`；`memory_fragments` 有唯一索引 `ux_fragments_node_ordinal(node_id, ordinal)`（Owner R1）。
- **密钥指针（D4）**：行内只存 `key_id`/`enc_key_id` 文本指针，格式
  `^(subjective|factual):[A-Za-z0-9._:-]{8,120}$`（`src/keys/pointer.ts`）。写边界按域强制：
  `memory_nodes`/`memory_fragments` 只收 `subjective:`，`factual_records` 只收 `factual:`；
  原始密钥串/跨域指针 → `invalid_argument`。没有密钥材料列、没有指针元数据表、没有 Archive 域。
- **行类型**：主键机械命名为 `id`（不是 wire 的 `nodeId`/`edgeId`/`fragmentId`），行含密文
  （`payloadEnc`/`contentEnc`，`Uint8Array`）与指针；wire 视图与加解密由 E3/E4/E6 桥接。
- **`emotion_json`**：`EmotionJson` 自带 `schema: 'soul.memory.emotion.v1'`，由独立模块
  `src/memory/emotion-codec.ts` 的 `encodeEmotionJson`/`decodeEmotionJson` 编解码；仓储不内联（Owner R2）。
- **作用域与约束**：所有按 ID 的读写/CAS/删除都带 `persona_id = ?`，跨人格返回 `null`/`false`/`0` 行；
  `lifecycle` CHECK 四值、`persona_id` FK、fragment/edge 引用 `memory_nodes(id)`、`factual_gate_audits.record_id`
  无 FK（拒绝访问可能引用不存在的 record，审计可存活于记录删除之后）。同 persona 端点一致性归 E5 提交器，
  E2 的 FK 只保证被引用行存在。
- **activation 原语**：`listPageByPersona`（`node_id` 键集）/ `replaceForPersona`（单事务 DELETE+INSERT，
  上限 500）/ `clear`；高频迭代与读 API 归 E6。
- **WAL 原语（D6）**：`walCheckpointTruncate(store)` 只在事务/读作用域之外调用；事务内 →
  `wal_checkpoint_in_transaction`；被其他连接阻塞导致截断失败 → `wal_checkpoint_busy`；
  成功返回 `{ logFrames, checkpointedFrames }`（无 WAL 时可为 -1）。`secure_delete` 仍在 `openStore` 读回断言。

### 7.7 E4 存储增补（SH-013 E4，DP4/DP6）

- **0010 `persona_security_mode_audits`**：`id` / `persona_id` / `from_mode` / `to_mode` / `at` /
  `actor` / `disposition`，CHECK 限定合法迁移组合（①→② 仅 `new_records_only`；②→① 仅
  `delete_factual_records` / `retain_ciphertext_without_key`），含 persona+时间索引与键集分页查询；
  **默认不自动裁剪**（保留策略暂未启用）。仓储 `securityModeAudits.append` 在开事务前校验
  actor（去空白后 1..128、无控制字符）、迁移/处置组合、时间与 ID，`listPageByPersona` 按
  `id ASC` 键集分页。0010 不修改 0001–0009。
- **0011 `adapter_registry.scopes_json`**：`TEXT NOT NULL DEFAULT '[]'`，CHECK `json_valid` 且
  `json_type='array'`；`adapterRegistry.insert` 校验 scopes 属于 contracts capability scope 词表、
  去重，且**非空 scopes 要求 `personaIds` 恰为 1 个**（P3 单 persona 绑定）；`rotate` 保留原 scopes；
  视图返回 `scopes`。未知 scope 或组合非法 → `invalid_argument`（事务前拒绝）。0011 不修改 0001–0009。
- **`personas.compareAndSetSecurityMode`**：`UPDATE personas SET security_mode=?, version=version+1,
  updated_at=? WHERE id=? AND security_mode=? AND version=?`；命中返回新行，未命中返回 `null`（共享
  `version` OCC：与生命周期写入并发时由调用方映射 `factual_mode_conflict`）；不触碰 `runtime_state`/
  `checkpoint_json`，不改 runtime 代码。
- Daemon 重启迁移自动应用到 0011；上述新增对既有 0001–0010 数据非破坏。已升级库 revert 旧代码时，
  `verifySchema` 会因缺少 0010/0011 结构与 `scopes_json` 列报 `schema_mismatch`，恢复仍只能备份或前向补偿。

## 9. 已知限制

1. **事务回调必须同步**（见 §5）；异步调用方需要在事务外完成 IO。
2. `verifySchema()` 覆盖 0001–0017 全部表、索引、触发器、列顺序与指纹；新增迁移必须同步更新 `expected-schema.ts`。
3. 行类型里的 ID 使用 contracts 品牌类型，但**读取不再校验格式**：数据库是存储，不是鉴权边界。
4. `PersonaState` / `TaskState` 目前定义在本包（contracts 未提供）；迁入 contracts 属后续契约变更。
5. **WAL checkpoint**：E2 已提供 `walCheckpointTruncate(store)` 显式原语（事务外），但**遗忘事务编排不在 E2**
   （归 E7）；`Store.close()` 仍只关闭 `DatabaseSync`，其默认自动 checkpoint 不保证 `TRUNCATE`、也不等于遗忘语义。
   单实例锁已在 `apps/soul-daemon`（SH-007A）实现，不属于本包。
6. 检查点只提供 envelope 存取：**业务载荷（调度器的具体游标语义、活跃思维集合的判定）由后续 Runtime 批次定义**；本包不解释 `refs` 的含义，只校验形状。
7. 检查点保存是**独立事务**：SH-006B 规定事务回调必须同步且禁止嵌套写，因此运行期无法把 checkpoint 保存并入更大的事务；若未来需要，属于事务契约变更。
8. `factual_gate_audits` 与 `persona_security_mode_audits` 都只追加、**默认不自动裁剪**；E4 未启用自动裁剪，保留窗口与裁剪仍待后续策略决定。
9. P3 部分只有**存储底座**：没有加解密/密钥管理/闸门/模式切换/提交器/activation 引擎/遗忘/隐私过滤/常驻 FTS；
   这些分别属于 E3–E8。`PersonaRow.securityMode` 目前只读。

## 10. SH-015 只读联想快照

`openAssociationSnapshot(store, personaId)` 仅向受信任的运行时提供当前人格可激活的数值图及 `isCurrent()`。只在事务之外调用。节点或边数量超限时拒绝截断。查询不选取密文、密钥指针、片段、事实或事件正文。读事务结束后只复核人格状态、代际、版本、图标记和数据库结构版本。

0017 在写入事务里维护 `memory_graph_revisions`，为现有人格补一条初始记录。调用 `migrate` 会自动升级，即使当前没有联想会话，图写入也会维护标记。旧版程序会拒绝已升级的库。不要手动删除迁移记录或回退遗忘代际。升级、并发失效、上限与前向修复见 [SH-015 说明](../../docs/reviews/SH-015-ASSOCIATION.md)。
