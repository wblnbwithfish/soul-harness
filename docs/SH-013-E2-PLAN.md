# SH-013 E2 — persistence 实施方案（草案 v1，待 Owner 核准）

| 字段 | 内容 |
|---|---|
| 任务编号 | SH-013 E2 |
| 文档状态 | **方案草案，待 Owner 核准。不是实施授权**；未建分支、未改代码、未开 PR |
| 基线 | 待 Owner 授权时钉死 post-#25 `main` HEAD；本方案核对基于当前工作区（E1 已合并提交 `51935d0`，分支 `feature/sh013-e1-contracts`） |
| 上位依据 | `docs/P3-MEMORY-PLAN.md`（FROZEN，§3.4/§3.5/§3.6/§4.1–4.3/§11 E2 行）＞已签 ADR＞任务书 SH-013 E2；`DATA-MODEL.md` §1/§4/§4.1–4.3/§8；`TRUST-BOUNDARIES.md` §11.3；`MODULES.md` §3；`IDENTITY-PROTOCOL.md` §1 第 5 条/§3.1；E1 contracts（`packages/contracts` 已合并） |
| 工作区提示 | 当前工作区存在 `git status` 报告的 `M docs/P3-MEMORY-PLAN.md`（内容 diff 为空）与未跟踪 `soul-harness-backup.bundle`。**实施开工前须由 Owner 钉死基线 commit，并从干净基线建 `feature/sh013-e2-persistence`；不得把这些残留带入 E2** |

---

## 1. 范围与原则

本批只在 `packages/persistence` 落地**存储底座**：

- D1 `0007_personas_security_mode.sql`
- D2 `0008_memory_graph.sql`
- D3 `0009_factual_records.sql`
- D4 密钥指针接口（只存指针，密钥材料不入库）
- D5 新增仓储（memory / factual / activation / gate-audit）＋条件写原语
- D6 `PRAGMA wal_checkpoint(TRUNCATE)` 原语
- D7 `verifySchema` / `expected-schema` 扩展
- D8 `packages/persistence/README.md` ＋ `tools/consumer-check`

**不做**（红线）：0001–0006 一字不改；不改 `packages/contracts/**`、`packages/runtime/**`、`packages/adapter-sdk/**`、`apps/**`、`docs/architecture/**`、`docs/adr/**`、`docs/P3-MEMORY-PLAN.md`、`docs/reviews/**`；不建常驻 FTS 表；不建 archive/action/dream/erasure 表；不实现 AEAD、密钥生成/包裹/销毁、ID 生成、闸门执行/模式切换、提交器、activation 引擎、遗忘事务；不暴露 `DatabaseSync`；事务内禁 IO。

**状态诚实口径**：README 与交付报告只写"P3 存储底座已落地"；E2 完成后仍**没有**记忆功能、遗忘、闸门、加密或认知循环。

---

## 2. 现状核实（只读事实）

| 项 | 事实 | 证据 |
|---|---|---|
| 最大 migration | `0006_adapter_registry_audit.sql`；`migrate()` 会应用目录内全部 `.sql` | `packages/persistence/migrations/`、`src/migrations/load.ts` |
| 空库/旧库测试 | 多处测试硬编码 `[1,2,3,4,5,6]` / `currentVersion=6` / 6 个表；E2 必须同步更新这些测试期望 | `test/migrate.{fresh,idempotent,reopen,checksum,usability,array-source}.test.ts`、`test/integration.test.ts`、`test/repositories.test.ts` |
| `verifySchema` | 对照 `P1_TABLE_COLUMNS`（列顺序）、`P1_INDEXES`（存在性）、`P1_SCHEMA_SQL`（`sqlite_master.sql` 归一化指纹，覆盖 CHECK/FK/UNIQUE/部分索引谓词） | `src/migrations/{migrator,expected-schema}.ts` |
| 结构校验覆盖 | 当前 `expected-schema.ts` 已覆盖 0001–0006 全部表/索引；列名机械映射测试遍历 `P1_TABLE_COLUMNS` | `test/mapping.test.ts` |
| personas 仓储 | `PersonaRow` / `COLUMNS` / `mapPersona` 目前不含 `security_mode`；`insert` 不写该列（依赖表默认值即可） | `src/repositories/personas.ts`、`src/types/rows.ts` |
| WAL checkpoint | 无显式 `PRAGMA wal_checkpoint`；`openStore` 已 `secure_delete=ON` 并读回断言 | `src/db/pragmas.ts`、`src/db/open-store.ts`、`README.md` §9 #5 |
| 事务协调器 | `withWrite` 使用 `BEGIN IMMEDIATE` + 同步回调 + 嵌套拒绝；`Tx` 无 `exec`；协调器内部持有 `mode: 'idle'\|'write'\|'read'`（未导出） | `src/tx/coordinator.ts` |
| 错误分类 | `PERSISTENCE_ERROR_CODES` 为封闭集合；SQLite 错误经 `classifyDatabaseError` 分类 | `src/errors.ts`、`src/db/classify.ts` |
| JSON 列工具 | `encodeJsonColumn` 拒绝 payload 自带 `schema` 键；contracts `EmotionJson` 类型**自带** `schema: 'soul.memory.emotion.v1'`，两者不能直接混用（见 §6.4） | `src/mapping.ts`、`packages/contracts/src/memory/types.ts` |
| Daemon 启动 | `MIGRATING` 阶段调用 `migrate(store)` → `verifySchema(store)`；合并后重启会自动应用 0007–0009 | `apps/soul-daemon/src/daemon.ts:467-468` |
| contracts E1 可用件 | `SecurityMode`/`MemoryLifecycle`/`SourceImpression`/`SubjectiveTime`/`EmotionLabel` 枚举与守卫、`EmotionJson`、`ContentEpoch`/`StateVersion`、`MemoryNodeId`/`MemoryEdgeId`/`MemoryFragmentId`/`FactualRecordId` 品牌与校验、`FACTUAL_GATE_CALLER_PATTERN`、`FACTUAL_GATE_AUDIT_RESULTS`、`MEMORY_GROUP_ID_PATTERN`、`isMemoryKind`/`isMemoryRelation`、`FACTUAL_RECORD_ID_PATTERN` | `packages/contracts/src/{memory,factual,ids}/**` |
| 既有仓储边界惯例 | 写入经 `withWrite`；读取经 `readDatabaseOf`（usable 检查）；列表默认 50/上限 500；参数在开事务前校验；返回 `null`/`false` 表示未命中 | `src/repositories/{shared,tasks,personas,adapter-audit}.ts` |

---

## 3. §6 方案点逐项裁决（均给出推荐；标 ★ 的需 Owner 明示确认）

### 3.1 方案点 1 — FTS 归属（定死）

- **决定**：采用 plan A。`0008_memory_graph.sql` **不建** `memory_fts`；E2 **不新增** `0010`；整个 E2 不创建任何 FTS 虚拟表（含 B 标签索引）。
- **落点**：测试断言 `sqlite_master` 中不存在 `memory_fts`（及 `name LIKE 'memory_fts%'`）；本批不改 contracts/其他模块。
- **后续**：B 标签索引是否启用留 E3/E6；若启用必须另立 migration 并满足"不可反推＋同步删除"。

### 3.2 方案点 2 — gate audit 表名/列/保留

- **决定**：表名 `factual_gate_audits`，列 `id / persona_id / record_id / at / caller / result_code`（仅元数据，无任何正文/哈希/密钥/密文）。`id INTEGER PRIMARY KEY AUTOINCREMENT`。
- **约束**：`persona_id NOT NULL REFERENCES personas(id)`；`record_id NOT NULL CHECK(length BETWEEN 1 AND 128)`；`caller NOT NULL CHECK(length BETWEEN 1 AND 128)`；`result_code CHECK IN ('granted','denied')`；**`record_id` 不建到 `factual_records` 的 FK**（拒绝访问时记录可能不存在；记录删除后审计仍需可保留）。
- **校验**：仓储写入边界复用 contracts：`isPersonaId`、`isFactualRecordId`、`FACTUAL_GATE_CALLER_PATTERN`（由常量构造正则，整串匹配）、`FACTUAL_GATE_AUDIT_RESULTS`、`at` 非负安全整数。DB 层仅为长度/枚举兜底（不做正则，符合 DATA-MODEL §5.3 口径）。
- **仓储**：`append`（仅插入）＋`listPageByPersona`（`id` 键集游标）。**E2 不自动裁剪**；保留策略/裁剪归 E4。
- **索引**：`ix_factual_gate_audits_persona(persona_id, at)`、`ix_factual_gate_audits_at(at)`（审计按人格查询 + E4 按时间保留）。

### 3.3 方案点 3 — 密钥指针接口边界 ★

- **决定**：**不建密钥/指针元数据表**。指针只存在行内列：`memory_nodes.key_id`、`memory_fragments.key_id`（可空 TEXT）、`factual_records.enc_key_id`（NOT NULL TEXT）。密钥材料不入库；库中无任何密钥字节/包裹件/路径列；E2 不提供生成/包裹/解密/销毁函数。
- **新增模块** `src/keys/pointer.ts`（从包入口导出）：
  - `KEY_DOMAINS = ['subjective', 'factual'] as const`
  - `KEY_POINTER_PATTERN = '^(subjective|factual):[A-Za-z0-9._:-]{8,120}$'`
  - `isKeyPointer` / `parseKeyPointer` / `isKeyPointerFor(domain, value)`
  - `isKeyPointerFor('subjective', ...)` 用于 `key_id`（非空时）；`isKeyPointerFor('factual', ...)` 用于 `enc_key_id`。
- **三域独立**：持久化层只认识 `subjective` 与 `factual` 两域；**不定义 Archive 域**（Daemon/本包永不持有 Archive 密钥，R1）。跨域指针（例如把 `factual:...` 写入 `memory_nodes.key_id`）在写事务开启前 → `invalid_argument`；写入明文/无前缀原始密钥串同样被拒。
- **边界**：指针的来源、生成算法、包裹文件（`dataDir` 0600/ACL）、轮换与销毁状态机全部归 E3/E4；E2 只做令牌形状与域校验、行内存取。读取路径不重新鉴权（数据库是存储不是鉴权边界，与既有行类型注释一致）。
- **备选**：若 Owner 不接受域前缀格式，退回"纯不透明令牌（`^[A-Za-z0-9._:-]{8,128}$`）＋按表/字段区分域"，其它边界不变。**需 Owner 裁定格式**。

### 3.4 方案点 4 — 0007 单步加列确认 ★

- **决定**：`ALTER TABLE personas ADD COLUMN security_mode TEXT NOT NULL DEFAULT 'subjective_forgetting' CHECK (security_mode IN ('subjective_forgetting','complete_record'))`。
- SQLite 支持带 `NOT NULL DEFAULT` 与 `CHECK` 的 `ADD COLUMN`；单步、非破坏；旧行自动取默认 `'subjective_forgetting'`；既有 `INSERT INTO personas (...)` 不写该列照常工作。
- **本批读取面**（建议纳入）：`PersonaRow` 增加 `securityMode: SecurityMode`；`personas` 的 `COLUMNS`/`mapPersona` 读回该列；`insert` 仍不接收该字段（只能表默认①）。**不提供切换方法/模式写接口**（E4 负责切换、审计与处置）。若 Owner 要求 personas 仓储完全不改，则 `PersonaRow` 不暴露该字段、E4 再加。

### 3.5 方案点 5 — activation_states 仓储原语范围

- **决定**：只提供快照型存储原语，不做迭代逻辑（高频内存迭代与读取 API 归 E6）：
  - `listPageByPersona({ personaId, afterNodeId?, limit? })`：按主键 `(persona_id, node_id)` 的 `node_id` 键集分页。
  - `replaceForPersona(personaId, entries)`：单事务原子 `DELETE persona_id + INSERT entries`；返回写入条数；重复 `nodeId`、超上限、非法值 → `invalid_argument`（开事务前）；条目上限 `MAX_ACTIVATION_SNAPSHOT_ENTRIES = MAX_LIST_LIMIT = 500`。
  - `clear(personaId)`：返回删除行数（供 E7 清活跃子图条目）。
- `activation` 为有限实数；`updatedTick` 为非负安全整数；`nodeId` 需 `isMemoryNodeId`。

### 3.6 方案点 6 — factual `source_event_id` 唯一性

- **决定**：`factual_records.source_event_id` 可空、**不建任何唯一索引**；E2 不建复合唯一键。E4/E5 再按实际提交语义定复合键（另立 migration）。测试覆盖：可空、同值多行允许、非 `EventId` 形状写入被拒（仓储边界）。

### 3.7 方案点 7 — memory_nodes 幂等/查询索引

- **决定**：E2 建 DATA-MODEL §4 列明的索引：`ix_nodes_persona_lifecycle`、`ix_edges_src`、`ix_edges_dst`；按 Owner R1 追加唯一索引 `ux_fragments_node_ordinal ON memory_fragments (node_id, ordinal)`；另加 D3 的 `ix_factual_records_persona` 与 §3.2 的 gate audit 两索引。**不预建** `source_event_id` 复合/查询索引，也不预建其它额外非唯一索引；E5（幂等/查询形态定清后）或 E3/E6 需要时经新 migration 追加。

### 3.8 方案点 8 — 条件写 / 版本 CAS 原语范围

- **决定**：仅对带 `state_version` 的表提供窄化 CAS，不实现业务状态机/E5 提交/E7 遗忘：
  - `memoryNodes.updateCas(input)`：
    - 必填：`personaId`、`id`、`expectedStateVersion`、`updatedAt`、`changes`（非空对象）。
    - 可选栅栏：`expectedContentEpoch`（提供时附加 `AND content_epoch = ?`）。
    - `changes` 白名单仅限：`payloadEnc`、`keyId`、`vividness`、`accessibility`、`stability`、`salience`、`subjectiveConfidence`、`sourceImpression`、`sourceGroup`、`causalRootId`、`emotionJson`、`subjectiveTime`、`lifecycle`、`contentEpoch`（`contentEpoch` 变化时必须同时提供 `expectedContentEpoch` 且 `contentEpoch === expectedContentEpoch + 1`，禁止倒退/跳变）。
    - 禁改：`id` / `persona_id` / `source_event_id` / `kind` / `state_version` / `created_at`。
    - 单条守卫 `UPDATE ... WHERE persona_id = ? AND id = ? AND state_version = ?`，`SET state_version = state_version + 1`；未命中返回 `null`（零修改），命中返回更新后整行。
  - `memoryEdges.updateCas(input)`：
    - 必填：`personaId`、`id`、`expectedStateVersion`、`changes`（非空对象）。
    - 白名单：`relation`、`weight`、`gain`、`decay`、`directional`、`originGroup`、`confidence`、`lastCoactivatedAt`。
    - 禁改：`id` / `persona_id` / `src_id` / `dst_id` / `state_version`。
    - 同上守卫，`state_version + 1`；边表无 `updated_at` 列，不伪造时间。
  - 所有输入在事务开启前校验；`state_version` 严格 +1（保持与 personas 一致的 ABA 防护）。
  - 删除原语：`deleteById(personaId, id)` 按人格作用域删除，返回 boolean；不级联、不销毁密钥、不执行 checkpoint（E7 编排遗忘事务时按 FK 顺序清边/片段/节点）。

### 3.9 方案点 9 — wal_checkpoint 原语

- **位置**：新文件 `src/db/wal-checkpoint.ts`；从包入口导出 `walCheckpointTruncate` 与类型（不导出内部 helper）。
- **签名**：
  ```ts
  export interface WalCheckpointResult {
    readonly logFrames: number;
    readonly checkpointedFrames: number;
  }
  export function walCheckpointTruncate(store: Store): WalCheckpointResult;
  ```
- **行为**：
  1. `assertStoreUsable` + `databaseOf`（关闭 → `store_closed`；不可用 → `store_unusable`）。
  2. 若协调器存在活动读写事务（协调器新增内部函数 `currentTransactionMode(store)`，仅内部 import，不从包入口导出）→ `PersistenceError('wal_checkpoint_in_transaction')`。
  3. 执行 `PRAGMA wal_checkpoint(TRUNCATE)`；返回行 `busy/log/checkpointed`。
  4. `busy !== 0` → `PersistenceError('wal_checkpoint_busy')`（调用方/E7 不得把它当成功）；成功返回 `{ logFrames, checkpointedFrames }`（SQLite 无 WAL 时可返回 `-1`，文档注明，不算错误）。
  5. SQLite 执行异常经 `classifyDatabaseError` 分类抛出。
- **错误码**：`PERSISTENCE_ERROR_CODES` 追加 `'wal_checkpoint_in_transaction'`、`'wal_checkpoint_busy'`（封闭集合内扩展，属本包改动）。
- **事务边界**：只允许在 `withWrite` 返回之后调用；E2 不实现遗忘事务，也不修改 `Store.close()` 的自动行为。

### 3.10 方案点 10 — FK 范围 ★

- **决定**：
  - `memory_nodes.persona_id → personas(id)`（NOT NULL）
  - `memory_fragments.persona_id → personas(id)`；`memory_fragments.node_id → memory_nodes(id)`
  - `memory_edges.persona_id → personas(id)`；`src_id → memory_nodes(id)`；`dst_id → memory_nodes(id)`
  - `factual_records.persona_id → personas(id)`
  - `factual_gate_audits.persona_id → personas(id)`
  - **`activation_states.persona_id → personas(id)`（建议加，见待确认）**；`activation_states.node_id` 不加 FK（易失缓存/可重建；E7 清活跃子图）。
  - 不加 FK：`memory_nodes.source_event_id`、`memory_nodes.causal_root_id`、`factual_records.source_event_id`、`factual_gate_audits.record_id`（依 §4 DDL 与审计出存活语义）。
- **注意（与 DATA-MODEL §4 DDL 的字面差异）**：DATA-MODEL §4 `activation_states` DDL 未写 `REFERENCES personas(id)`，但任务书 D2 写 "persona_id NOT NULL FK"、§6.10 列 "persona_id→personas.id"。**本方案按任务书/§6.10 加 FK，请 Owner 确认**；若坚持逐字照 §4 DDL，去掉该 `REFERENCES` 即可（其余不变，指纹随之调整）。
- **同 persona 校验**：FK 只保证被引用行存在，不保证同人格（例如 A 的 edge 指向 B 的 node 在 FK 层可通过）。**同 persona 校验归 E5 提交器**；E2 负向测试只验证"作用域内按 `personaId` 过滤取不到/改不到"，不断言存储层允许跨人格引用。

### 3.11 方案点 11 — 回滚说明（forward-only）

- **现实**：合并后 Daemon 重启在 `MIGRATING` 阶段自动 `migrate()`（应用 0007–0009）并 `verifySchema()`（`apps/soul-daemon/src/daemon.ts:467-468`）。
- **已升级库**：
  - 0001–0006 文件不可改（checksum 会拒）；0007–0009 均为**增量/非破坏**（加列带默认、只建新表/新索引），不丢 P1 现有数据；升级前仍建议备份库文件（含 `-wal`/`-shm` 时停进程后备份）。
  - **直接 revert PR 不是回滚**：旧代码的 migration 目录缺 0007–0009，对已升级库会在迁移校验报 `migration_not_found`（即便绕过，旧 `verifySchema` 也会因 `personas` 多出 `security_mode` 列报 `schema_mismatch`），Daemon 启动在 MIGRATING 失败并走既有清理路径。
  - 恢复路径只有：① 用升级前备份恢复（丢失升级后写入）；② 前向补偿（新 commit/新 migration 修正；遵循 DATA-MODEL §8 禁改已提交文件、破坏性变更两步）。不存在 down migration。
  - 仅对**从未应用 0007–0009 的空/旧库**，revert 代码才等价于回到原状态（代码路径与库均未变）。
- **PR 必须写清**：影响面、回滚方式（上述现实）、是否需迁移（是，自动应用）、是否影响另一 AI 在研任务（无并发核心文件改动）。

### 3.12 方案点 12 — 行类型主键 `id` 与 wire 语义名

- **决定**：持久化行类型/输入/输出一律机械映射 DB 列名：主键为 `id`（`memory_nodes.id` / `memory_fragments.id` / `memory_edges.id` / `factual_records.id`）；**不做语义重命名**（不把列映射成 `nodeId`/`edgeId`/`fragmentId`）。wire 的 `nodeId`/`edgeId`/`fragmentId` 与密文明文视图转换归 E3（memory-graph）/E6（读 API）/E4（闸门），由它们桥接。
- **行含密文与指针**：`memoryNodes`/`memoryFragments`/`factualRecords` 行类型含 `payloadEnc`/`contentEnc`（`Uint8Array`）与 `keyId`/`encKeyId`；**不复用、不构造** contracts 的 wire 视图类型（`MemoryNode`/`MemoryFragment`/`MemoryEdge`/`FactualGateResponse` 等不含密文列）；仅复用 contracts 的枚举、ID 品牌与数值/形状约定。

---

## 4. Migration DDL 草案（D1–D3）

> 说明：0001–0006 不动。以下为 0007–0009 的草案文本；`expected-schema.ts` 的归一化指纹必须在真实 `sqlite_master` 读回后逐字写入（不得手改猜测）。SQL 注释用英文（规则 §7）。

### 4.1 `0007_personas_security_mode.sql`

```sql
-- 0007_personas_security_mode.sql — P3 persona security mode (DATA-MODEL §4.3)
--
-- Additive and non-destructive: existing rows take the default mode (1).
-- Rollback: forward-only; see persistence README migration rollback notes.

ALTER TABLE personas
  ADD COLUMN security_mode TEXT NOT NULL DEFAULT 'subjective_forgetting'
  CHECK (security_mode IN ('subjective_forgetting','complete_record'));
```

### 4.2 `0008_memory_graph.sql`

```sql
-- 0008_memory_graph.sql — P3 memory graph storage (DATA-MODEL §4)
--
-- Plan A (frozen): no resident memory_fts table is created in this migration.
-- Ciphertext columns hold opaque bytes; key_id is a pointer, never key material.

CREATE TABLE memory_nodes (
  id                    TEXT PRIMARY KEY,
  persona_id            TEXT NOT NULL REFERENCES personas(id),
  source_event_id       TEXT,
  kind                  TEXT NOT NULL,
  payload_enc           BLOB,
  key_id                TEXT,
  vividness             REAL NOT NULL,
  accessibility         REAL NOT NULL,
  stability             REAL NOT NULL,
  salience              REAL NOT NULL,
  subjective_confidence REAL NOT NULL,
  source_impression     TEXT,
  source_group          TEXT,
  causal_root_id        TEXT,
  emotion_json          TEXT,
  subjective_time       TEXT,
  content_epoch         INTEGER NOT NULL,
  state_version         INTEGER NOT NULL,
  lifecycle             TEXT NOT NULL CHECK (lifecycle IN ('ACTIVE','FADING','ERASURE_PENDING','ERASED')),
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX ix_nodes_persona_lifecycle ON memory_nodes (persona_id, lifecycle, kind);

CREATE TABLE memory_fragments (
  id          TEXT PRIMARY KEY,
  persona_id  TEXT NOT NULL REFERENCES personas(id),
  node_id     TEXT NOT NULL REFERENCES memory_nodes(id),
  ordinal     INTEGER NOT NULL,
  content_enc BLOB,
  key_id      TEXT
);
-- Owner R1: one fragment per (node_id, ordinal); duplicate inserts are rejected
-- by SQLite (unique_conflict) so fragment ordering cannot silently collide.
CREATE UNIQUE INDEX ux_fragments_node_ordinal
  ON memory_fragments (node_id, ordinal);

CREATE TABLE memory_edges (
  id                  TEXT PRIMARY KEY,
  persona_id          TEXT NOT NULL REFERENCES personas(id),
  src_id              TEXT NOT NULL REFERENCES memory_nodes(id),
  dst_id              TEXT NOT NULL REFERENCES memory_nodes(id),
  relation            TEXT NOT NULL,
  weight              REAL NOT NULL,
  gain                REAL NOT NULL,
  decay               REAL NOT NULL,
  directional         INTEGER NOT NULL DEFAULT 1,
  origin_group        TEXT,
  confidence          REAL NOT NULL DEFAULT 0.5,
  last_coactivated_at INTEGER,
  state_version       INTEGER NOT NULL
);
CREATE INDEX ix_edges_src ON memory_edges (persona_id, src_id);
CREATE INDEX ix_edges_dst ON memory_edges (persona_id, dst_id);

-- Volatile cache, rebuildable, not authoritative. persona_id FK per task §6.10
-- (see plan §3.10 for the deliberate delta from DATA-MODEL §4 DDL).
CREATE TABLE activation_states (
  persona_id   TEXT NOT NULL REFERENCES personas(id),
  node_id      TEXT NOT NULL,
  activation   REAL NOT NULL,
  updated_tick INTEGER NOT NULL,
  PRIMARY KEY (persona_id, node_id)
);
```

### 4.3 `0009_factual_records.sql`

```sql
-- 0009_factual_records.sql — P3 complete factual records + gate audit (DATA-MODEL §4.3)
--
-- Mode (1/2) lives on personas.security_mode; records do not duplicate it.
-- No byte_len column. source_event_id is nullable and has no global unique index.
-- enc_key_id is a pointer only; key material never enters the database.

CREATE TABLE factual_records (
  id                TEXT PRIMARY KEY,
  persona_id        TEXT NOT NULL REFERENCES personas(id),
  content_enc       BLOB NOT NULL,
  enc_key_id        TEXT NOT NULL,
  source_event_id   TEXT,
  ciphertext_sha256 TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX ix_factual_records_persona ON factual_records (persona_id, created_at);

-- Metadata-only gate audit. No content, hash, key or ciphertext columns.
-- record_id is intentionally not a FK: denied attempts may reference a missing
-- record, and audit rows may outlive deleted records until E4 retention prunes.
CREATE TABLE factual_gate_audits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id  TEXT NOT NULL REFERENCES personas(id),
  record_id   TEXT NOT NULL CHECK (length(record_id) BETWEEN 1 AND 128),
  at          INTEGER NOT NULL,
  caller      TEXT NOT NULL CHECK (length(caller) BETWEEN 1 AND 128),
  result_code TEXT NOT NULL CHECK (result_code IN ('granted','denied'))
);
CREATE INDEX ix_factual_gate_audits_persona ON factual_gate_audits (persona_id, at);
CREATE INDEX ix_factual_gate_audits_at ON factual_gate_audits (at);
```

---

## 5. 密钥指针接口（D4）

见 §3.3。要点复述：

- 新增 `src/keys/pointer.ts`；仅导出常量/类型/校验函数，无 IO、无密钥操作。
- 行内指针列：`memory_nodes.key_id`（可空；非空时必须 `subjective:` 域）、`memory_fragments.key_id`（同）、`factual_records.enc_key_id`（NOT NULL；必须 `factual:` 域）。
- E3 负责生成/管理 `subjective:` 指针与内存密钥库；E4 负责 `factual:` 指针与模式②切换/闸门编排。**X1 修订（E4 开工授权 DP2 A）**：E4 采用注入式 `KeyProvider`，不交付模式②生产密钥文件；文件主密钥/包裹/轮换/备份隔离归 E7/Daemon。Archive 密钥不在本包出现（R1）。
- 测试断言：表列集合不存在密钥材料语义列（只有 `key_id`/`enc_key_id` 指针 TEXT）；原始密钥串/跨域指针写入被拒；无任何导出函数接收/返回密钥字节（行内密文为 AEAD 输出，E2 不解释其格式）。

---

## 6. 仓储与类型（D5）

### 6.1 目录与导出

- 新增：
  - `src/repositories/memory-nodes.ts`
  - `src/repositories/memory-fragments.ts`
  - `src/repositories/memory-edges.ts`
  - `src/repositories/activation-states.ts`
  - `src/repositories/factual-records.ts`
  - `src/repositories/factual-gate-audits.ts`
  - `src/memory/emotion-codec.ts`（Owner R2：导出 `encodeEmotionJson` / `decodeEmotionJson`）
  - `src/keys/pointer.ts`
  - `src/db/wal-checkpoint.ts`
- 修改：`src/repositories/index.ts`（工厂与 `createRepositories` 扩展）、`src/types/rows.ts`（行类型 + `PersonaRow.securityMode`）、`src/index.ts`（导出面）、`src/errors.ts`（两个新错误码）、`src/tx/coordinator.ts`（内部 `currentTransactionMode`，不导出到包入口）、`src/migrations/expected-schema.ts`、`src/migrations/migrator.ts`（必要时仅文案）。
- `createRepositories(store)` 返回新增键：`memoryNodes`、`memoryFragments`、`memoryEdges`、`activationStates`、`factualRecords`、`factualGateAudits`。

### 6.2 行类型（`src/types/rows.ts`）

复用 contracts 品牌/枚举；**主键机械使用 `id`**：

- `MemoryNodeRow`：`id: MemoryNodeId`, `personaId`, `sourceEventId: EventId | null`, `kind`, `payloadEnc: Uint8Array | null`, `keyId: string | null`, `vividness/accessibility/stability/salience/subjectiveConfidence: number`, `sourceImpression: SourceImpression | null`, `sourceGroup: string | null`, `causalRootId: MemoryNodeId | null`, `emotionJson: EmotionJson | null`, `subjectiveTime: SubjectiveTime | null`, `contentEpoch: ContentEpoch`, `stateVersion: StateVersion`, `lifecycle: MemoryLifecycle`, `createdAt`, `updatedAt`。
- `MemoryFragmentRow`：`id: MemoryFragmentId`, `personaId`, `nodeId: MemoryNodeId`, `ordinal: number`, `contentEnc: Uint8Array | null`, `keyId: string | null`。
- `MemoryEdgeRow`：`id: MemoryEdgeId`, `personaId`, `srcId: MemoryNodeId`, `dstId: MemoryNodeId`, `relation`, `weight/gain/decay/confidence: number`, `directional: boolean`, `originGroup: string | null`, `lastCoactivatedAt: number | null`, `stateVersion: StateVersion`。
- `ActivationStateRow`：`personaId`, `nodeId: MemoryNodeId`, `activation: number`, `updatedTick: number`。
- `FactualRecordRow`：`id: FactualRecordId`, `personaId`, `contentEnc: Uint8Array`, `encKeyId: string`, `sourceEventId: EventId | null`, `ciphertextSha256: string`, `createdAt`, `updatedAt`。
- `FactualGateAuditRow`：`id: number`, `personaId`, `recordId: FactualRecordId`, `at: number`, `caller: string`, `resultCode: FactualGateAuditResult`。
- `PersonaRow` 追加 `securityMode: SecurityMode`（见 §3.4）。

### 6.3 方法清单

| 仓储 | 方法（契约形状） | 说明 |
|---|---|---|
| `memoryNodes` | `insert(input): MemoryNodeRow` | 全列显式写入；`contentEpoch`/`stateVersion` 由调用方提供（E5 决定初值）；返回机械映射行（含密文/指针） |
| | `getById(personaId, id): MemoryNodeRow \| null` | 强制 persona 作用域 |
| | `listPageByPersona({ personaId, lifecycle?, afterId?, limit? })` | `id` 键集分页；可选 lifecycle 过滤；默认 50 / 上限 500 |
| | `updateCas(input): MemoryNodeRow \| null` | 见 §3.8；`state_version` 严格 +1 |
| | `deleteById(personaId, id): boolean` | 作用域删除；不级联、不做遗忘语义 |
| `memoryFragments` | `insert(input): MemoryFragmentRow` | `ordinal` 非负安全整数；FK `node_id`；同 `(node_id, ordinal)` 重复 → `unique_conflict`（`ux_fragments_node_ordinal`） |
| | `getById(personaId, id): MemoryFragmentRow \| null` | 作用域 |
| | `listByNode(personaId, nodeId, limit?): readonly MemoryFragmentRow[]` | 固定 `ORDER BY ordinal ASC, id ASC LIMIT ?`；上限沿用 |
| | `deleteById(personaId, id): boolean` | 片段级删除原语（不销毁密钥） |
| `memoryEdges` | `insert(input): MemoryEdgeRow` | `directional` 经 `toDbBoolean` 写 0/1，读回经 `fromDbBoolean` 转 boolean |
| | `getById(personaId, id): MemoryEdgeRow \| null` | 作用域 |
| | `listPageByPersona({ personaId, afterId?, limit? })` | `id` 键集分页 |
| | `updateCas(input): MemoryEdgeRow \| null` | 见 §3.8 |
| | `deleteById(personaId, id): boolean` | 作用域删除 |
| `activationStates` | `listPageByPersona({ personaId, afterNodeId?, limit? })` | `node_id` 键集分页 |
| | `replaceForPersona(personaId, entries): number` | 原子全量替换；重复 nodeId/超上限/非法值 → `invalid_argument` |
| | `clear(personaId): number` | 返回删除行数 |
| `factualRecords` | `insert(input): FactualRecordRow` | `contentEnc` 必填 `Uint8Array`；`encKeyId` 必须 `factual:` 域；`ciphertextSha256` 必须 `^[0-9a-f]{64}$`（写入边界校验，DDL 仅 NOT NULL） |
| | `getById(personaId, id): FactualRecordRow \| null` | 作用域 |
| | `listPageByPersona({ personaId, afterId?, limit? })` | `id` 键集分页 |
| | `deleteById(personaId, id): boolean` | 裸删除；模式切换处置/密钥销毁/金丝雀归 E4（X1 修订：E4 密钥仅为注入式内存 `KeyProvider`，生产密钥文件归 E7/Daemon；E4 只做密钥销毁＋范围内金丝雀） |
| `factualGateAudits` | `append(input): FactualGateAuditRow` | 元数据审计；事务内插入并读回；无自动裁剪 |
| | `listPageByPersona({ personaId, afterId?, limit? })` | `id`（整数）键集分页；`afterId` 非负安全整数 |

### 6.4 写入边界校验与机械映射

- **机械映射**：所有列名走既有 `toCamelCase`；行值不改写。`camelizeRow` 对 BLOB 值原样传递（node:sqlite 返回 `Uint8Array`）；写入只接受 `Uint8Array`（拒绝 `Buffer` 以外手误如字符串/数组？——实现时统一 `value instanceof Uint8Array`，`Buffer` 是 `Uint8Array` 子类照常接受；空字节数由调用方/E3 决定，E2 不解释 AEAD 格式）。
- **枚举/ID 校验（事务前）**：
  - `personaId`：`isPersonaId`；`id` 相应 `isMemoryNodeId` / `isMemoryEdgeId` / `isMemoryFragmentId` / `isFactualRecordId`；`sourceEventId`：`isEventId`；`causalRootId`：`isMemoryNodeId`；`nodeId`（fragment/activation）：`isMemoryNodeId`。
  - `lifecycle`：`isMemoryLifecycle`；`sourceImpression`：`isSourceImpression`；`subjectiveTime`：`isSubjectiveTime`；`kind`：`isMemoryKind`（仅形状；开放注册表成员判定归 E5）；`relation`：`isMemoryRelation`（仅形状）；`sourceGroup`/`originGroup`：`MEMORY_GROUP_ID_PATTERN`（不透明令牌，整串匹配）。
  - 数值：安全整数/有限实数；对照 E1 schema 范围（`vividness/accessibility/stability/salience/subjectiveConfidence/weight/decay/confidence ∈ [0,1]`，`gain ≥ 0`，`contentEpoch ≥ 1`，`stateVersion ≥ 0`，`ordinal ≥ 0`，`activation` 有限数，`updatedTick ≥ 0`）。非法 → `invalid_argument`（字段名，不含值）；ID 格式 → `invalid_identifier`（沿用既有口径）。
  - **`emotionJson` 特殊处理（Owner R2）**：contracts `EmotionJson` 自身带 `schema: 'soul.memory.emotion.v1'`，而 `encodeJsonColumn` 禁止 payload 自带 `schema`。因此**不复用** `encodeJsonColumn/decodeJsonColumn` 存该列；**新建 `src/memory/emotion-codec.ts`**，导出 `encodeEmotionJson` / `decodeEmotionJson`；**`memory-nodes.ts` 必须调用它，禁止在仓储内联编解码逻辑**：
    - 写（`encodeEmotionJson(value: EmotionJson | null): string | null`）：非 null 时校验对象按键严格为 `{schema, vector, labels}`，`schema === 'soul.memory.emotion.v1'`，`vector` 为 3 个有限数，`labels` 为 `EMOTION_LABELS` 枚举值数组（按 E1 schema 形状校验，未知键拒绝），然后 `JSON.stringify(emotionJson)`（保留 `schema` 标签）；`null` → `null`；非法 → `invalid_json_column`（与 `encodeJsonColumn` 既有编码错误码一致）。
    - 读（`decodeEmotionJson(column: string, text: unknown): EmotionJson | null`）：`null` → `null`；`JSON.parse` → 校验对象与 `schema` 标签、字段形状 → 返回完整 `EmotionJson`（含 `schema`）；损坏/标签不符 → `invalid_json_column`。
- **作用域**：所有按 ID 的读写/条件写/删除的 `WHERE` 同时带 `persona_id = ?`；跨 persona 查询返回 `null` / `false` / `0` 行；非法 `personaId` 在 DB 访问前拒绝（读接口同样校验，避免跨人格误用）。
- **事务**：写方法一律 `withWrite`；读方法走 `readDatabaseOf`（usable 检查）；批次/原子替换 `replaceForPersona` 单事务；参数校验全部在开事务前完成。新仓储不暴露任何 `DatabaseSync`、不提供任意 SQL。

---

## 7. wal_checkpoint 原语（D6）

见 §3.9。补充测试口径：真实文件上插入/删除带金丝雀标记的行（`secure_delete=ON`）后调用 `walCheckpointTruncate(store)`，断言 `-wal` 文件不存在或长度为 0；在 `withWrite`/`withRead` 回调内调用 → `wal_checkpoint_in_transaction`；另一个连接持有未结束读事务导致 busy 时 → `wal_checkpoint_busy`（若测试可控）；`Store.close()` 行为不改。

---

## 8. `verifySchema` / `expected-schema` 扩展（D7）

- `P1_TABLE_COLUMNS`：`personas` 末尾追加 `security_mode`；新增 `memory_nodes`（21 列，顺序按 §4.2）、`memory_fragments`（6 列）、`memory_edges`（14 列）、`activation_states`（4 列）、`factual_records`（8 列）、`factual_gate_audits`（6 列）。
- `P1_INDEXES` 追加（共 7 个）：`ix_nodes_persona_lifecycle`、`ux_fragments_node_ordinal`（Owner R1）、`ix_edges_src`、`ix_edges_dst`、`ix_factual_records_persona`、`ix_factual_gate_audits_persona`、`ix_factual_gate_audits_at`。
- `P1_SCHEMA_SQL`：新增 6 张表与 7 个索引的归一化指纹；更新 `personas` 指纹（SQLite 把 `ADD COLUMN` 追加到 `CREATE TABLE` SQL 尾部）。**实现时以 `migrate()` 后读回的真实 `sqlite_master.sql` 为准**。
- `verifySchema()` 保持"缺表/列顺序不符/缺索引/指纹不符"四类发现问题；错误消息把 "expected P1 shape" 改为 "expected schema shape"（仅文案；测试断言 code/细节，不依赖旧文案）。
- 导出名 `P1_TABLE_COLUMNS`/`P1_INDEXES`/`P1TableName` 保持不变（避免破坏既有导入与 consumer-check），文档注明其现在覆盖 0001–0009。

---

## 9. README 与 consumer-check（D8）

- `packages/persistence/README.md`：
  - 状态行更新为 "SH-006A–D 基础 + SH-013 E2 P3 存储底座已落地（0007–0009、密钥指针接口、memory/factual/activation/gate-audit 仓储、wal_checkpoint 原语）"；明确"不是记忆功能/遗忘/闸门/加密已实现；加密/密钥管理归 E3/E4，遗忘事务归 E7"。
  - 目录树、§7 仓储表、§8 回滚说明（forward-only 现实）、§9 已知限制更新（#5 改为"已有 `walCheckpointTruncate` 原语；遗忘事务编排仍属 E7；`verifySchema` 覆盖 0001–0009"）；新增 gate audit 保留归 E4、FTS plan A 无常驻表、`PersonaRow.securityMode` 只读。
- `tools/consumer-check/index.ts`：按包名导入新增类型/常量/函数（如 `KEY_DOMAINS`、`walCheckpointTruncate`、仓储返回类型）；负向类型断言（`Tx` 无 `exec` 保持；`MemoryNodeRow` 主键为 `id` 而非 `nodeId` 可作为类型层验证）。
- `tools/consumer-check/run.mjs`：真实库 `migrate()` 后断言 `currentVersion === 9`；新仓储冒烟（插入 persona → 插入 node/fragment/edge（含 BLOB 密文与域指针、emotionJson）→ `updateCas` 成功/旧版本返回 null → activation 替换/读取/清空 → factual record insert/get + 跨人格取不到 → gate audit append/list → `walCheckpointTruncate`）；断言内部符号不泄露（`databaseOf`、`readDatabaseOf`、`assertStoreUsable`、`currentTransactionMode`、`createGuardedStatement` 等不在导出面）。

---

## 10. 测试计划（真实 SQLite，禁 mock）

新增测试文件（`packages/persistence/test/`）：

1. `migrate.p3.test.ts`（或按现有命名拆分）：
   - 空库重放 `0001→0009`，`applied [1..9]`、`currentVersion 9`、`verifySchema` 通过。
   - 旧库升级：先用仅含 0001–0006 的迁移源建库并写入 persona（及 P1 行）→ 再用默认目录 `migrate()` → `applied [7,8,9]`；旧行 `security_mode='subjective_forgetting'`；旧数据不变。
   - checksum 篡改（复制目录改 0008 文本）→ `migration_checksum_mismatch`；版本重复/乱序（既有机制 + 新版本 7/8/9 场景）→ 对应错误码。
   - 中途失败：自定义迁移源在 0009 阶段失败 → 0007/0008 已应用、0009 相关表不存在、`schema_migrations` 无 9（逐文件事务，无半表）。
2. `schema.verify.p3.test.ts`：
   - 新表/新索引/列顺序通过；结构漂移发现（删 `ix_factual_records_persona`、删 `ux_fragments_node_ordinal`、`memory_nodes` 加列、重建 `memory_nodes` 去掉 lifecycle CHECK 使指纹不符、`factual_records` 加 `byte_len` 列 → `schema_mismatch`）。
3. `emotion-codec.test.ts`（Owner R2 独立 codec 测试文件）：
   - 直接单测 `src/memory/emotion-codec.ts` 导出的 `encodeEmotionJson`/`decodeEmotionJson`：合法 `EmotionJson` 往返保留 `schema: 'soul.memory.emotion.v1'`；`null` → `null`；非法 schema/未知键/vector 长度非 3/非有限数/非法枚举 label/损坏 JSON → `invalid_json_column`；并断言 `memory-nodes.ts` 调用 codec（仓储测试覆盖同一错误码与往返）。
4. `memory-repositories.test.ts`：
   - 约束：`lifecycle` CHECK 四值（非法值被 DB 拒）、`persona_id NOT NULL`＋FK（不存在 persona → `foreign_key_violation`）、`source_event_id` 可空且重复允许、fragment/edge FK（不存在 node → FK 违规）、`activation_states` 复合主键（同 persona+node 重复拒、不同 persona 同 node 允许）。
   - **`memory_fragments` 同 `(node_id, ordinal)` 重复插入被 DB 拒（`unique_conflict`，`ux_fragments_node_ordinal`）**（Owner R1）。
   - 机械映射往返：BLOB 密文字节完全一致、`emotionJson` 带 schema 标签往返且非法标签/未知键被拒（经 `emotion-codec`）、`directional` 0/1↔boolean、可空列 null 往返、`keyId` 可空/非空。
   - 密钥指针：无密钥材料列（`pragma_table_info` 断言列集合）；非法/跨域指针写入被拒；合法域指针写入成功。
   - CAS：node `updateCas` 命中 +1 / 旧 `stateVersion` 返回 null 零修改 / `expectedContentEpoch` 栅栏 / `contentEpoch` 只允许 +1；edge 同理；不可改列不在白名单；事务前校验。
   - 分页/上限：默认 50、上限 500、超限 `invalid_argument`、键集翻页无跳重；跨人格：B 用 A 的行 id 查询/更新/删除均为 `null`/`false`。
   - 单写入者：仓储写方法嵌套在外层 `withWrite` → `nested_write`；关闭 store 后 → `store_closed`；新仓储不导出 DB 句柄。
5. `factual-repositories.test.ts`：
   - `factual_records`：`content_enc NOT NULL`、`enc_key_id NOT NULL`、`ciphertext_sha256 NOT NULL`、无 `byte_len`、`source_event_id` 可空非唯一、BLOB 往返、`ciphertextSha256` 格式校验、persona 作用域/CAS 无版本。
   - `factual_gate_audits`：仅元数据列、`result_code` CHECK、`caller` 正则校验（contracts 常量）、`record_id` 无 FK（可记录不存在的 recordId）、`listPageByPersona` 分页、追加不自动裁剪。
   - 跨人格取不到 factual record / audit；`deleteById` 作用域。
6. `wal-checkpoint.test.ts`：
   - `secure_delete` 读回 ON；真实文件写入/删除后调用 `walCheckpointTruncate` → `-wal` 不存在或 0 字节；事务内调用报 `wal_checkpoint_in_transaction`；关闭后报 `store_closed`；不可用 store 拒绝。
7. 既有回归更新：将硬编码 `[1..6]`/`6` 的测试（`migrate.fresh`、`migrate.idempotent`、`migrate.reopen`、`migrate.checksum`、`migrate.usability`、`migrate.array-source`、`integration`、`repositories`）更新为 1..9 或由 `loadMigrationsFromDir(defaultMigrationsDir())` 推导；`schema.verify.test.ts` 的期望表/索引集合随 `P1_*` 自动扩展并通过。
8. 全量 `pnpm run check`（format/lint/typecheck/test/build/consumer）exit 0。

---

## 11. 验收对照（任务书 §7/§8）

| 验收项 | 对应落点 |
|---|---|
| 空库重放 0001→0009 | §10.1 |
| 旧库（0006）升级→0009，旧行① | §10.1 + D1 |
| checksum 篡改/重复/乱序/中途失败回滚 | §10.1 + 既有迁移测试回归 |
| verifySchema 新表/索引/列＋漂移发现 | §8 + §10.2 |
| 约束抽查（security_mode/lifecycle/FK/source_event_id 可空非唯一/ciphertext_sha256 NOT NULL/无 byte_len/activation 复合主键/fragment (node_id,ordinal) 唯一） | §4 + §10.4/§10.5 |
| secure_delete 读回 ON；wal_checkpoint TRUNCATE 真实文件截断 | §7 + §10.6 |
| 密钥材料不入库 | §3.3/§5 + §10.4 |
| 跨人格隔离负例 | §6.4 + §10.4/§10.5 |
| 单写入者短事务/事务内禁 IO/嵌套拒绝/句柄失效 | 既有回归 + 新仓储嵌套测试 |
| 机械映射往返（BLOB/emotionJson 标签/bool/可空） | §6.4 + §10.3/§10.4 |
| consumer-check 真实库 migrate→0009＋新仓储冒烟＋内部符号不泄漏 | §9 |
| 零认知/零 Daemon 代码变更（合并后 Daemon 重启自动建表属 schema 演进） | 允许修改范围；交付报告明说 |
| 回滚说明覆盖 forward-only 现实 | §3.11 + README |

---

## 12. 实施顺序（Owner 核准后）

1. Owner 钉死基线 commit → 建 `feature/sh013-e2-persistence`（从干净基线）。
2. 新增 0007–0009 文件；扩展 `expected-schema.ts`（真实读回指纹）；扩展 `rows.ts`、`errors.ts`、`coordinator.ts` 内部只读 helper。
3. 新增 `keys/pointer.ts`、`db/wal-checkpoint.ts`、六个仓储；扩展 `repositories/index.ts`、`index.ts`。
4. 更新既有测试期望 + 新增测试；`pnpm run check` 全绿。
5. 更新 README、consumer-check（`index.ts` + `run.mjs`）。
6. 提交 PR（引用 SH-013 E2，写清影响面/回滚/迁移说明/E3 衔接），交独立审查方逐行审；禁 push main/auto-merge。

---

## 13. 需 Owner 拍板事项汇总（★）

| # | 事项 | 推荐 | 备选 |
|---|---|---|---|
| 1 | 密钥指针格式 | 域前缀 `^(subjective\|factual):[A-Za-z0-9._:-]{8,120}$`，持久化写入边界强制域匹配 | 纯不透明令牌（不强制前缀，仅按表/字段区分域） |
| 2 | `activation_states.persona_id` FK | 按任务书 §6.10 加 `REFERENCES personas(id)`（比 DATA-MODEL §4 DDL 多一外键） | 严格逐字照 §4 DDL，不加 FK |
| 3 | `PersonaRow` 是否本批暴露 `securityMode` | 是（只读；不提供切换写方法，E4 再加切换） | 不改 personas 仓储，E4 统一处理 |
| 4 | `factual_gate_audits` 定义 | 表名/列按 §3.2；`record_id` 无 FK；两索引；不自动裁剪（E4 定保留） | 若需保留策略细节在 E2 定，请给出裁剪窗口 |
| 5 | `memory_nodes` 额外查询索引 | E2 不预建（除 Owner R1 的 `ux_fragments_node_ordinal` 与 §4 列明三索引）；E5/E6 另立 migration | 预建非唯一 `source_event_id`/`fragment node_id` 索引 |
| 6 | factual `ciphertext_sha256` 格式 | 仓储写边界校验 `^[0-9a-f]{64}$`（DDL 仅 NOT NULL） | 若 E3/E4 产出格式不同（如带前缀），请在核准时指明 |

---

## 14. 交付报告占位（实现后按规则 §12 回填）

1. 做了什么（文件清单＋一句话作用）
2. 现在什么状态（存储底座/不是记忆功能）
3. 测试情况（真实 SQLite 测试 + `pnpm run check` 结果）
4. 是否修改运行时代码（persistence 库层；Daemon 重启自动建表属 schema 演进，须明说）
5. 是否涉及边界与安全（密钥材料不入库/persona 作用域/secure_delete/wal_checkpoint）
6. 未解决的问题
7. 下一步建议（E3 衔接）

最终变更摘要: （实现后回填）
基线 commit: （Owner 授权时钉死）
Owner 签署: （E2 授权记录引用，不代签）
