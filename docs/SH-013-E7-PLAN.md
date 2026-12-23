# SH-013 E7 实施方案（memory-dynamics：遗忘事务 + 睡眠巩固）

| 字段 | 内容 |
| --- | --- |
| 文档 | docs/SH-013-E7-PLAN.md |
| 状态 | **方案稿 v0.1（待独立审查预审＋Owner 核准 DP1–DP7 与附加确认项；不构成实施授权）** |
| 阶段 | P3 记忆网络 · E7（memory-dynamics：真实遗忘事务 + 睡眠巩固） |
| 基线 | PR #42 已合并，当前 `gitee/main` HEAD `a41956c`（PR #42 合并提交，含 E6 任务书增量与 DP4 `seedMode` 澄清）；实施开工基线按任务书取钉死的最新 main HEAD |
| 依据 | SH-013 E7 任务书（方案阶段草稿 v0.1）；`docs/P3-MEMORY-PLAN.md`（E0 FROZEN）§3.4/§3.5/§6/§11 E7；`docs/architecture/MODULES.md` §3；`DATA-MODEL.md` §4–§7；`TRUST-BOUNDARIES.md` §11；`RUNTIME-LIFECYCLE.md`；E1–E6 已合并/待合并输出 |
| 起草 | DSH（方案阶段） |

> 本稿只做方案分析与澄清：**未写实现代码、未新建实现分支、未改任何源码、未改 contracts/migration/architecture 文档**。
> 任务书授权性质为**仅方案阶段**；DP1–DP7 与本稿 §7 附加确认项须 Owner 裁决并另行授权实现后才可开工。
> 效力顺序：P3-MEMORY-PLAN（FROZEN）＞已签 ADR＞任务书；发现冲突或 SQLite 语义不可行处，本稿明确标出并请 Owner 裁定，不静默按字面实现。
>
> **后续增补（2026-12-24）**：原方案稿 v0.1 及历史审批状态原样保留不改；实施后的真实状态、本次 Owner 裁决、安全阻塞项与未决问题见 **§10 实施记录**。§10 与原文不一致处，以 §10 记录的 Owner 最新裁决与事实为准；原 §0–§9 作为历史方案稿保留。

---

## 0. 基线与已核实现状（事实）

以下为对当前工作区只读核实；“表/类型存在”不等于功能完成（AI-DEVELOPMENT-RULES §9）。

1. **PR #42 已合并**：`gitee/main` HEAD 为 `a41956c`（PR #42 合并提交），包含 E6 任务书增量及 DP4 `seedMode` 澄清；实际实施开工时由 Owner 钉死最新 main HEAD。
2. **`packages/memory-dynamics` 不存在**：当前 packages 为 activation、adapter-sdk、attention、contracts、factual-record、memory-graph、perception、persistence、runtime；无 `memory-dynamics`，无睡眠巩固/衰退/重构/遗忘事务实现。
3. **migration 与表**：当前 migration 最大 `0011_adapter_registry_scopes.sql`（0001–0011）；**没有 `erasure_tombstones` 表**（`expected-schema.ts` 也无）。`DATA-MODEL.md` §5 的三期表 DDL 定义了：
   ```sql
   CREATE TABLE erasure_tombstones (
     persona_id   TEXT NOT NULL,
     node_id      TEXT NOT NULL,
     erase_epoch  INTEGER NOT NULL,
     erased_at    INTEGER NOT NULL,
     reason_code  TEXT,
     PRIMARY KEY (persona_id, node_id)
   );
   ```
   任务书验收口径只写 `persona_id / node_id / erased_at`，与 DATA-MODEL §5 的 `erase_epoch`/`reason_code` 存在字段口径差（见 §7-X3）。
4. **SQLite 事务与 checkpoint 现状**：
   - `persistence` 已提供 `withWrite(store, tx => ...)`（同步 `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`；禁止嵌套写、禁止 async 回调）与 `withRead`。
   - **所有现有仓储方法各自内部调用 `withWrite`**（memory-nodes/memory-fragments/memory-edges/activation-states/personas 等）；没有事务作用域内的仓储/UoW API。直接在 `withWrite` 回调里调用现有仓储方法会触发 `nested_write`；而直接把 SQL 放在 memory-dynamics 会违反“不直接写权威库、经仓储接口写”（MODULES §3）。
   - `walCheckpointTruncate(store)` 已存在，但**强制要求在 `idle`（不在任何事务/读作用域）时调用**；在事务内调用抛 `wal_checkpoint_in_transaction`。SQLite 本身也不允许在事务内执行 `PRAGMA wal_checkpoint(TRUNCATE)`。
   - `secure_delete=ON` 已在 `db/pragmas.ts` 的必需 pragmas 中应用并回读校验；`foreign_keys=ON`、WAL 已启用。
5. **personas / 派生状态**：
   - `personas` 有 `version`、`epoch`（初始 1）、`security_mode`；`version` 每次提交变更 +1；当前仓储**没有** `bumpEpoch`/`updateEpoch` 方法，且 `CommitPersonaLifecycleInput` 等不提供设置 epoch 的入口。
   - `activation_states` 有 `listPageByPersona`、`replaceForPersona`、`clear`（各自短事务）；E6 读服务是逐次 `stepActivation` 的只读路径，不持有持久激活状态；`packages/activation` 的 `createActivationEngine` 是进程内可按 persona reset 的引擎，但当前 Daemon 读路径未长期持有它。
   - `createVolatileVectorIndexCache()` 已有 `invalidatePersona/invalidateNode/invalidateFragment/close`；目前 Daemon 读路径未实例化该缓存（E6 只读服务不建向量）。词法索引是 `openLexicalIndexSession` 的临时会话，用后关闭，无常驻全局实例。
6. **memory-graph / 密钥销毁现状**：
   - `KeyProvider.invalidateDomain({ personaId, domain })` 已由 E4 实现（`memory-graph/src/crypto/key-provider.ts`）：按 persona+domain 零化删除全部在内存密钥并写入进程内精确复合键墓碑；**不是 SQLite 持久墓碑，不跨进程持久化**；`domain` 只能 `subjective`/`factual`。
   - `MemoryGraphService` 有 `deleteNode/deleteEdge/forgetFragment/forgetNodeFragments` 等结构原语；这些不是跨仓单事务，也不做 Persona epoch、erasure_tombstones、WAL checkpoint（E3/E4 已明确归 E7）。
   - `updateNode` 可替换 `payload` 并重新加密，但**不自动 bump `contentEpoch`**（`OPEN-SH013-E3-01` 仍留）；仅显式 `changes.contentEpoch` 经 E2 CAS 且必须 +1。无 `replaceNodeContent` 方法。
7. **Daemon 管理路由现状**：
   - `/v1/*` 默认走管理 Bearer hook；只有精确 `CAPABILITY_POST_ROUTES`（`/v1/factual/gate`、`/v1/memory/propose`、`/v1/memory/read`）例外走 per-adapter capability。E4 `security-mode` 管理路由使用 daemon-local protocol（不改 contracts）；当前无 `/v1/memory/forget` 路由/装配。
   - `apps/soul-daemon/package.json` 当前依赖 runtime/memory-graph/persistence 等，未直接依赖 memory-dynamics；Daemon 负责装配与传输，业务在 packages（MODULES §4）。
8. **E5/E6 遗留限制**：密钥仅注入式进程内存（K-A），进程重启后不可解；生产密钥文件/包裹/轮换未交付（E4 归 E7/Daemon 的口径与任务书 §1“E7 不扩围”存在张力，见 §7-X7）；E6 只有只读召回 API，无遗忘入口。

### 0.1 关键缺口与任务书冲突提示

| 编号 | 事实/冲突 | 影响 | 本稿处置 |
| --- | --- | --- | --- |
| **G1** | 任务书要求遗忘事务“单事务完成 ... + wal_checkpoint(TRUNCATE) 在单事务内完成，不跨事务”，但 SQLite 与现有 `walCheckpointTruncate` 要求 checkpoint 必须在事务外；`invalidateDomain`/内存缓存失效也不是 SQLite 事务可回滚操作 | 验收口径不可按字面同时满足；若强行在事务内调用会抛 `wal_checkpoint_in_transaction` | **必须请 Owner 修正口径**：SQL 删除/墓碑/epoch/activation_states 在同一 `withWrite` 事务提交；提交后同一调用流程立即同步执行 `walCheckpointTruncate`（及密钥/缓存失效），并定义幂等/失败恢复；见 §4.1 与 §7-X1 |
| **G2** | 现有仓储各自 `withWrite`，无事务作用域仓储/UoW；memory-dynamics 又不得直接写权威表 | 无法实现“单事务跨仓储” | 需 Owner 允许 additive persistence 事务内仓储接口或受限 UoW（不暴露 `DatabaseSync`）；见 §2 与 §7-X2 |
| **G3** | `erasure_tombstones` 当前不存在；DATA-MODEL §5 字段与任务书三字段不一致；无 `erase_epoch` 用法定义 | 0012 DDL/仓储/测试口径需先定 | 推荐按 DATA-MODEL §5 全字段建 0012（含 `erase_epoch`/`reason_code`）；`erase_epoch` 语义见 §7-X3 |
| **G4** | E4 已有 `KeyProvider.invalidateDomain`（按 persona+domain，进程内墓碑）；任务书写“memory-graph 增 invalidateDomain 跨 persona 失效方法（如 E3 未提供）” | 无需重造；但遗忘是否只销毁 `subjective` 域、是否触及 `factual`/模式②需明确 | 推荐复用现有 `invalidateDomain({personaId, domain:'subjective'})`，不触碰 factual 域/不读 Archive；见 §7-X4 |
| **G5** | `invalidateDomain`/内存缓存无法随 SQLite 回滚；若先销毁密钥后 SQL 回滚，会留下“有行无钥”；若先提交后销毁，存在极短提交后失效窗口/异常路径 | 跨资源原子性语义需定义 | 推荐顺序与失败语义：事务内完成 SQL；提交成功后同步立即 `invalidateDomain` + 失效内存缓存；若提交失败则不销毁；若提交后失效抛错需固定错误并登记可重试/第 2 次调用幂等；测试注入失败；见 §4.1 |
| **G6** | 任务书写“睡眠巩固事务（巩固/衰退/重构）”但未给算法、输入输出、参数、事务范围、调度接口与验收测试；DP4 只裁决归属 | 无法据任务书唯一实现/验收，容易扩围或造空壳 | 方案冻结前需 Owner/独立审查补充巩固行为规范；本稿给出接口边界与最小占位建议，不预设公式；见 §4.3 与 §7-X5 |
| **G7** | `replaceNodeContent` 落点/内容范围未定：任务书 §5 允许修改 `memory-graph` 仅列 invalidateDomain，§6 又要求 E7 提供 replaceNodeContent；节点 `payload_enc` 与 fragments 哪部分算“正文”未明 | 文件范围与测试断言需要明确 | 推荐在 memory-graph additive 增加 `replaceNodeContent`（加密/密钥/AAD 归它），memory-dynamics 只编排/测试；正文范围暂按 node payload，片段替换不在本批；见 §7-X6 |
| **G8** | 金丝雀恢复测试：内存密钥 K-A 下备份恢复后密钥天然不存在；且 AEAD 密文库里本来不含明文金丝雀字节，“扫 soul.db/-wal 命中=0”不足以单独证明删除 | 容易产生“看起来通过但证据弱”的测试 | 测试须同时断言：行/边/片段删除、墓碑/epoch、密钥 `memory_key_invalidated`、vault 原始字节扫描（库+WAL）=0、备份恢复后扫描=0 且无法解密；见 §4.5 与 §7-X8 |
| **G9** | 任务书“派生索引失效（activation 状态 + 向量缓存 + 词法索引缓存按 persona 失效）”与当前代码落点不完全对应：`activation_states` 表可清；volatile vector cache 未在 Daemon 读路径持有；词法索引无全局缓存 | 需定义注入/失效契约才可真实测试 | memory-dynamics 提供注入式 `onPersonaInvalidated`/失效端口；事务内清 `activation_states`；同步关闭/失效已注册 vector/lexical 缓存；Daemon 装配实际实例（若存在）；见 §4.4 |
| **G10** | 遗忘管理 API 未定请求体/响应体/错误面/Persona 状态/幂等；管理路由是否允许 capability Bearer 需遵循现有边界 | 路由/测试口径不完整 | 推荐 daemon-local 协议（不改 contracts）；管理 Bearer only；给出 §4.6 草案与 §7-X9/X10 |

---

## 1. 目标、范围与边界

### 1.1 交付（获授权后实现）

- **D1 `packages/memory-dynamics` 新包（DP1-A）**：L2 认知包，依赖仅 `contracts`、`persistence`、`memory-graph`（workspace），零第三方运行时依赖；公开导出面受控。
- **D2 真实遗忘事务（DP2-A / DP5-A / DP6-A / DP7-A）**：
  - 按 persona 触发：单次 `withWrite` 事务内删除该 persona 的 memory_edges、memory_fragments、memory_nodes，写入 `erasure_tombstones`，Persona `epoch + 1`（并递增 `version`），清理 `activation_states`；
  - 事务提交后同步执行 `walCheckpointTruncate`（事务外，固定顺序），并销毁 subjective 内容密钥（`invalidateDomain`）与失效派生缓存；
  - 失败/重试/幂等语义固定；不跨 persona 影响；不触碰 factual/Archive。
- **D3 contentEpoch 替换 bump（DP3-A，承接 OPEN-SH013-E3-01）**：
  - 提供 `replaceNodeContent`（落点待 Owner 确认，推荐 memory-graph additive）：内容替换必须 `contentEpoch + 1` 且经 `expectedContentEpoch` 栅栏；metadata-only 更新不 bump；
  - 测试覆盖 bump / 不 bump / CAS 失败 / 旧密钥指针处理。
- **D4 睡眠巩固事务（DP4-A，范围待补）**：按任务书归属 E7；但巩固/衰退/重构具体行为、参数与验收在任务书草稿中未定义，需方案冻结前补充，**不得以空壳或未定义算法冒充交付**。
- **D5 派生索引失效**：事务内清 `activation_states`；提交后同步失效 memory-graph volatile vector cache（若持有）与词法索引会话/缓存（若持有）；通过注入端口支持真实缓存实例测试与 Daemon 装配。
- **D6 HTTP 管理 API**：`POST /v1/memory/forget`（管理 Bearer），Daemon 装配 memory-dynamics 服务；无 contracts 实质改动（daemon-local 管理协议，错误用既有 daemon-local 固定 envelope）。
- **D7 金丝雀恢复测试**：真实 SQLite + 真实加密链；遗忘后及备份恢复后 `soul.db` + `-wal` 原始字节扫描金丝雀命中=0，行/密钥/解密不可得；真实 Daemon E2E；测试禁用 mock 冒充。
- **D8 consumer-check、README、证据/回滚/迁移说明同步**；状态口径诚实。

### 1.2 不包含（防扩围）

- 编织渲染（P5）；持续多焦点联想（P4）；梦境本体/睡眠周期调度器实现（P7；`sleep-dream` 与 memory-dynamics 互不依赖）；
- Archive / Action 启用（P8）；适配器集成/隐私过滤/出境脱敏（E8）；
- 生产密钥文件/包裹/轮换/备份隔离（按任务书 §1 不扩围；见 §7-X7 的既有口径张力）；
- 不改 contracts 实质、不改 0001–0011 migration、不改 E3/E4/E5/E6 已验收行为、不改 adapter-sdk / 既有管理路由语义；不引入第三方运行时依赖/ORM/常驻明文 FTS。

### 1.3 状态诚实（预先约定）

即使 E7 实施与验收通过，只可写“**memory-dynamics 遗忘事务 + 睡眠巩固已落地**”（在其定义与验收齐全前提下）；不得写“记忆功能完整 / 遗忘完成 / 认知循环完成 / 梦境完成”。不涉及梦境本体/P7、编织渲染/P5；生产密钥托管未交付的限制如实登记。

---

## 2. 模块、依赖与事务设计

```text
apps/soul-daemon (HTTP 管理路由/管理 Bearer/装配/日志白名单)
   ├─ runtime (可选：若需 runtime 编排；runtime 已有 KeyProvider/memoryGraph/readService 装配)
   └─ memory-dynamics (新 L2；提供 forgetPersona / replaceNodeContent 接口? / sleep consolidation 接口)
        ├─ contracts (类型/ID/错误固定面；不新增实质契约时仅复用)
        ├─ persistence (Store、withWrite、tx-scoped 仓储/UoW、walCheckpointTruncate、erasure_tombstones 仓储、personas/activation_states/memory 仓储)
        └─ memory-graph (KeyProvider 类型/实例、AEAD/Ephemeral 能力、memory-graph service、vector/lexical 失效契约)
```

### 2.1 需要新增的 persistence 窄接口（G2 前提）

现有仓储所有写方法各自 `withWrite`，无法组合进一个事务。推荐由 persistence 提供**事务内仓储/UoW**（additive，不改既有方法/测试）：

- 方案 A（推荐）：新增 `withWriteRepositories(store, (repos, tx) => ...)` 或等价 `createTxRepositories(tx)`；返回只含本批所需受限操作的事务内仓储：
  - memoryEdges: 删除某 persona 全部边（按 persona 作用域）；
  - memoryFragments: 删除某 persona 全部片段（或先按 nodeId 列举删除）；
  - memoryNodes: 删除某 persona 全部节点；
  - activationStates: 清空某 persona；
  - erasureTombstones: 批量插入（幂等 `INSERT OR IGNORE`/冲突策略待定）；
  - personas: `compareAndSetEpoch`/`bumpEpoch`（原子 `epoch = epoch + 1, version = version + 1, updated_at = ?`，可带 expected epoch/version，并返回新行）；
  - 读辅助：获取 persona 当前 epoch/version、确认 persona 存在。
- 方案 B：为 memory-dynamics 专用单个 persistence 方法 `erasePersonaMemoryInTx`（把事务 SQL 放 persistence，memory-dynamics 只做流程编排）。缺点：遗忘语义泄漏进 persistence，且降低 memory-dynamics 编排归属，不推荐，除非 Owner 认为新 UoW 面过大。
- 禁止：memory-dynamics 直接 import `DatabaseSync`/执行原始 SQL 写权威表；不得绕开 `withWrite` 单写入协调器；不得在事务内执行异步/IO（事务内保持同步）。

> 推荐方案 A 保持既有仓储行为零改动（现有 E2/E3/E4/E5/E6 测试回归），只增事务内受限方法或 UoW；该文件范围扩展需 Owner 批准（§7-X2）。

### 2.2 包与导出

- `packages/memory-dynamics`：`type: module`、`engines >=24.15 <25`、`exports` 仅 `.`；不导出内部 tx/缓存/夹具。
- 依赖：`@soul-harness/contracts`、`@soul-harness/persistence`、`@soul-harness/memory-graph`（均 workspace）；零第三方运行时依赖（使用标准库/内置 crypto）。
- 公开面（草案）：
  - `createMemoryDynamics({ store, memoryGraph?, keyProvider, now?, onPersonaInvalidated? })`；
  - `forgetPersona(input): ForgetPersonaResult`；
  - `replaceNodeContent(input): ...`（若落点定在 memory-dynamics；否则改为调用 memory-graph 方法）；
  - `runSleepConsolidation(input): ...`（待 DP4 行为定义）；
  - `MemoryDynamicsError` + 固定错误码（无内容/路径/密钥/栈泄漏）；
  - 失效端口类型 `DerivedIndexInvalidation`。
- 错误面：固定错误码，不携带明文/密钥/密文/路径；不写正文日志；与 Daemon 映射见 §4.6。

---

## 3. 任务书 DP1–DP7 选项、后果与建议

> 下面保留任务书选项原文语义，补充现状事实、后果与实施建议；最终以 Owner 裁决为准。

| DP | 选项 | 事实/后果 | 建议 |
| --- | --- | --- | --- |
| **DP1 包位置** | A 独立 `packages/memory-dynamics`；B 放 `packages/runtime` 下 | A 符合 MODULES §3 L2 认知包允许依赖表；独立测试/README/依赖边界清晰；需新增 workspace 包/lockfile link。B 让 runtime 变认知层，违背模块职责，且 runtime 不被 packages 依赖，难保持纯编排 | **推荐 A**（需同步 Daemon 或 runtime 装配依赖；MODULES 允许 runtime 依赖 memory-dynamics） |
| **DP2 遗忘触发方式** | A 管理 API `POST /v1/memory/forget`；B 内部定时；C 两者皆可 | A 显式用户命令，与 E4 security-mode 管理路由一致；管理 Bearer 由既有 `/v1/*` hook 强制；无新 capability scope/contracts 改动。B 无显式授权且引入调度（P7 邻域）；C 扩围 | **推荐 A**；实现上不新增定时器/后台任务。请求/响应接口定稿见 §4.6 与 §7-X9/X10 |
| **DP3 contentEpoch bump 时机** | A 内容替换时 bump；B 仅遗忘时 bump | DATA-MODEL §6：`content_epoch` 是节点内容/索引代际，Persona `epoch` 是遗忘代际，不得混淆；E6 已 C-Fix 新建节点 `contentEpoch=1`，替换 bump 结转 E7（OPEN-SH013-E3-01）；B 违反双代际语义且会让派生缓存误命中旧内容 | **推荐 A**；`replaceNodeContent` 强制 `expectedContentEpoch` CAS +1，metadata-only 更新不 bump；见 §4.2 |
| **DP4 睡眠巩固归属** | A 归 E7；B 归 P7 | E0 §7/P3 §6 将巩固/衰退/重构归 memory-dynamics；P3 §3.5 允许睡眠巩固先于梦境门槛、只做“巩固事务＋调度接口”，梦境本体留 P7。但任务书草稿未给巩固算法/参数/验收，A 仍需补充定义才能落地 | **推荐 A（归属），但附前提条件**：任务书/方案必须补充巩固行为与验收规格，否则本项不得宣称完成；见 §4.3、§7-X5 |
| **DP5 派生索引失效时机** | A 事务内失效；B 事务后异步失效 | DB `activation_states` 可在 `withWrite` 内清；但内存缓存/密钥不在 SQLite 事务中，不能在回滚时恢复，且异步存在窗口期。E6/记忆图缓存可通过 epoch bump + 显式失效立即作废 | **推荐 A 的严格实现口径**：SQL 表在事务内清；提交成功后**同步立即**（不异步/不排队）失效密钥与缓存，且在提交前失败则不做内存销毁；详见 §4.1/§4.4 与 §7-X1 |
| **DP6 金丝雀恢复测试** | A 备份恢复后扫描 soul.db + -wal；B 仅进程内验证 | A 符合 TRUST-BOUNDARIES §11.3/§11.4；必须定义备份/恢复时点、密钥状态独立（K-A 无持久密钥）与扫描对象；B 不覆盖崩溃/恢复 | **推荐 A**；测试同时验证行删除/密钥不可解/原始字节扫描/恢复后扫描；见 §4.5 |
| **DP7 erasure_tombstones 写入** | A 事务内写入；B 事务后写入 | A 保证墓碑与删除/epoch 一致、崩溃不留半态；表 DDL/字段口径需按 DATA-MODEL 或任务书确认；`erase_epoch`/`reason_code` 与 `erase_epoch` 取值需定 | **推荐 A**；推荐按 DATA-MODEL §5 建 0012 全字段；`erase_epoch`/幂等策略见 §4.1、§7-X3 |

---

## 4. 关键设计草案（待 Owner 核准）

### 4.1 遗忘事务编排与顺序（DP2-A/DP5-A/DP7-A）

输入（草案）：`{ personaId: PersonaId, reasonCode?: string, actor?: string, now?: number }`；管理路由另加鉴权，不在业务层解析 Bearer。

**建议一致性流程（需 Owner 按 §7-X1 修正任务书字面“单事务内含 checkpoint”）**：

1. 校验 `personaId` 合法；通过 `withWrite` 获取 persona 行（不存在返回固定 `persona_not_found`；不泄露跨 persona 数据）。确定 `oldEpoch`/`nextEpoch = oldEpoch + 1`。
2. 同一 `withWrite` 事务内（同步，不 IO）：
   - 按 FK 顺序删除该 persona 的 `memory_edges` → `memory_fragments` → `memory_nodes`（均按 `persona_id` 限定；确认所有行属于 persona 作用域）；
   - 写入 `erasure_tombstones`：每个被删除节点一行 `(persona_id, node_id, erase_epoch, erased_at, reason_code)`；推荐 `erase_epoch = nextEpoch`（严格语义待 §7-X3 确认）；重复主键用 `INSERT OR IGNORE`/upsert 幂等；
   - 清空该 persona 的 `activation_states`；
   - `personas` 原子 `epoch = nextEpoch, version = version + 1, updated_at = now`（若带 expected epoch/version 校验失败则回滚）；
   - 事务内不调用 `walCheckpointTruncate`、不做文件 IO/网络/事件发射。
3. 事务提交成功后，在**同一调用流程中同步、按固定顺序**：
   - 调用 `walCheckpointTruncate(store)`（事务外；若 `busy !== 0` 抛 `wal_checkpoint_busy`，按固定错误处理；重试/修复策略见下）；
   - 调用 `keyProvider.invalidateDomain({ personaId, domain: 'subjective' })`（销毁该 persona 主观内容密钥，写进程内精确墓碑；不触碰 factual 域）；
   - 调用所有已注册的派生缓存失效回调（同步）：`vectorCache.invalidatePersona(personaId)`、词法索引会话关闭/失效、任何外部 `onPersonaInvalidated`；当前 E6 读路径无持久激活引擎，若有 `activationEngine.resetPersona(personaId)` 亦同步调用；
   - 返回结果（见下）。
4. 返回值（草案）：`{ personaId, epoch: nextEpoch, version, deleted: { nodes, fragments, edges, activationStates }, tombstonesWritten, checkpoint: { logFrames, checkpointedFrames }, invalidatedKeyCount?, invalidatedDerived: ... }`（不包含任何正文/密钥/密文）。
5. **失败/幂等/恢复**：
   - 事务前段失败：SQL 回滚；未执行密钥/缓存失效；返回固定错误，允许安全重试。
   - 提交后 checkpoint/失效失败：SQL 已提交、内容行已删除且 epoch 已提升；旧缓存即使残留也因 epoch/版本不匹配不可用于新读（E6 读会丢弃旧 epoch 活跃集），且下次调用应可重试/继续失效；`walCheckpointTruncate` 返回 `wal_checkpoint_busy` 时不得当成功，固定错误上报，README 明确恢复/重试（不得伪称成功）。
   - 重复 forget：每次成功调用递增 epoch 并返回 tombstone/删除计数；无数据时是否允许仍递增 epoch/新增零墓碑由 Owner 在 §7-X9/§4.6 明确；至少不能复活旧数据。
   - 崩溃：事务未提交 → 回滚；事务已提交但进程随后崩溃 → WAL 尚未截断可能残留旧页，恢复/启动流程不能把未 checkpoint 当成已遗忘；需按 §7-X1 确认是否要求启动恢复补偿或验收只验证正常路径+故障注入口径。
6. **内存缓存/密钥不在 SQLite 事务内**：本稿明确记录跨资源限制；不伪装为 ACID 单事务；通过顺序、fail-closed、epoch 隔离和测试固定。

### 4.2 contentEpoch 替换 bump（DP3-A / OPEN-SH013-E3-01）

- **落点建议（§7-X6）**：在 `memory-graph` additive 增加 `replaceNodeContent`（因为它拥有 AEAD/AAD/KeyProvider 与节点更新原语）；memory-dynamics 若需编排可调用它。若 Owner 要求方法必须在 memory-dynamics，则 memory-graph 仍需暴露原子 CAS + 加密能力，避免 memory-dynamics 自己拼 AAD/密钥。
- 语义（草案）：
  - 输入必须含 `personaId`、`id`、`expectedStateVersion`、`expectedContentEpoch`、新 `payload`（内容范围待 §7-X6 确认）；
  - 在事务/单条 CAS 内验证旧 `contentEpoch === expectedContentEpoch`，强制写入 `contentEpoch = expectedContentEpoch + 1`；调用方不得绕开/伪造（缺失 expectedContentEpoch 或给出非 +1 值拒绝；固定错误）；
  - metadata-only 更新（vividness/accessibility/stability/salience/subjectiveConfidence/sourceImpression/sourceGroup/causalRootId/emotionJson/subjectiveTime/lifecycle 等）不 bump `contentEpoch`；保持 E3 `updateNode` 既有行为不回归；
  - 成功替换后，对旧 `keyId` 指针调用 `keyProvider.invalidate`（或明确保留策略）并在响应中不含密钥/正文；失败不产生半替换；
  - 测试：真实 SQLite + 真 keyProvider：内容替换 `contentEpoch` 1→2、旧内容不可解/新内容可解、旧 key 失效（按定稿）；metadata 更新保持 contentEpoch 不变；错误 expectedContentEpoch/stateVersion 固定失败幂等；E3 既有测试零修改回归。

### 4.3 睡眠巩固事务（DP4-A，行为待补）

- **现状**：任务书只在目标/DP4 提及“巩固/衰退/重构”，验收门槛未列算法、数据变更、幂等、调度接口和测试断言；P3 只说“P3 只做巩固事务＋调度接口，梦境本体留 P7”，且 runtime 允许依赖 memory-dynamics，sleep-dream 与 memory-dynamics 互不依赖。
- **本稿建议**：
  1. 方案阶段先请 Owner/独立审查补充（§7-X5）：巩固事务的输入（personaId/now/预算）、读取哪些字段、如何更新（如时间衰减/边权/accessibility/stability/来源演化/重构规则）、事务内是否读写密文正文（建议不读正文，只做数值/结构事务）、幂等/并发/epoch 校验、runtime 调度接口与任务状态、验收测试/基准口径。
  2. 在行为未冻结前，**不在实施中自行发明算法/参数**，也不以 returns `{status:'ok'}` 的空实现冒充“睡眠巩固已落地”；若 Owner 要缩小 E7 到遗忘事务先行，请明确拆分/登记睡眠巩固延后（状态口径相应限定）。**独立审查报告 R1 落实：行为未冻结前不实现睡眠巩固（不提供空壳）；因此本批实施状态限定为“遗忘事务 + contentEpoch 栅栏已落地”，睡眠巩固归后续规格冻结后的 E7 批次。**
  3. 若补充规格后实现，建议属于 memory-dynamics，通过 runtime 编排（runtime 依赖 memory-dynamics）；事务须单 persona、单写协调器同步事务、无 IO、无网络、不读 Archive、不涉及梦境；与遗忘事务一样不得在事务内提供无界循环/大 IO。
- 验收测试待规格冻结后补充（确定性输入/输出、真实 SQLite、幂等、无跨 persona、失败回滚）；不得以 mock 冒充。

### 4.4 派生索引失效（DP5-A，G9）

- `activation_states`：在遗忘 SQL 事务内删除该 persona 全部行（事务内一致性；不需要事后补偿）。
- `volatile vector cache`：`memory-graph` 已有 `createVolatileVectorIndexCache().invalidatePersona(personaId)`（关闭会话并释放向量）；memory-dynamics 接受注入的失效端口/回调，在提交后同步调用；Daemon 若装配实例必须注册；测试用真实缓存实例验证 `get(personaId) === null`/旧会话关闭（不能仅断言 mock 被调用）。
- 词法索引：当前只有临时 `LexicalIndexSession`（无全局缓存）；若调用方/未来 Daemon 持有会话，通过同一失效端口关闭；测试关闭会话后不可检索旧片段，且不残留明文。
- 进程内 activation engine：`createActivationEngine().resetPersona(personaId)` 作为可选失效回调；因 E6 读路径不长期持有 engine，测试显式持有 engine 验证 reset/不返回旧激活。
- Epoch 提升本身作为最终防复活栅栏：即使缓存未被清，旧 `baseEpoch` 活跃集/派生指纹必须失效，读路径不得返回旧明文（回归 E6 测试）。
- 事务内/后口径按 DP5-A 解释；写入 README 明确内存资源不可回滚与同步失效保证。

### 4.5 金丝雀恢复测试（DP6-A，G8）

建议明确测试场景（需 Owner 确认 §7-X8）：

1. 用真实 SQLite、真实 `memory-graph`/`createMemoryKeyProvider`（注入固定测试密钥）、真实 `createMemoryGraphService`（或 E5 提交链）写入含唯一金丝雀字符串的节点 payload + 片段（密文列只存 AEAD 密文；记录各 `keyId`/行数）；对原始 `soul.db`（及可能 `-wal`）做基线扫描，**明文金丝雀命中应为 0**（证明密文不落明文；若发现命中立即失败，不把问题藏起来）。
2. 调用 `forgetPersona`；断言：
   - `memory_nodes`/`memory_fragments`/`memory_edges` 该 persona 为 0；`erasure_tombstones` 含对应 node_id、`erase_epoch`、`erased_at`；persona `epoch` 递增、version 递增；`activation_states` 清空；
   - `walCheckpointTruncate` 返回成功；检查 `-wal` 文件大小为 0（或 SQLite 无 WAL 时不存在）、再次扫描 `soul.db` + `-wal` 金丝雀命中=0；
   - `keyProvider.resolveKey` 对旧指针抛 `memory_key_invalidated`/固定不可用，且 decrypt/读 API 返回空或固定失败，无旧明文；
   - 缓存/向量/词法失效验证（§4.4）。
3. **备份恢复**：对遗忘后的 `soul.db`（及副本）做文件级备份/恢复（或使用独立新数据目录恢复副本；密钥状态不随备份——K-A 新 provider 无旧密钥），在新 store 上 `migrate`/verify + 扫描 soul.db + -wal 金丝雀命中=0；尝试读取旧 node/fragment 不可得。另测“遗忘前备份恢复”：恢复旧库副本但没有旧密钥（独立新 provider），读取失败/不可解，且不得把恢复出的旧行当作可读内容；若未来持久密钥存在则必须按墓碑/epoch 拒绝（当前 K-A 限制写 README）。
4. 测试不得伪造扫描/仅内存断言；金丝雀值不进日志/错误/测试输出（测试夹具内可断言原始文件字节，不打印正文）。

### 4.6 `POST /v1/memory/forget` 管理接口草案（DP2-A，G10）

- **鉴权**：管理 Bearer only；复用 `/v1/*` onRequest 管理 hook；**不加入** `CAPABILITY_POST_ROUTES`；capability token 访问应被拒绝（401/固定管理错误，按现有管理体系测试）；Host/Origin/bodyLimit/限流与既有管理路由一致。
- **协议**：daemon-local 管理协议（类似 E4 security-mode），不改 contracts 实质；请求体严格字段白名单（未知字段 → 固定 `invalid_request`）。
- 草案：
  ```json
  POST /v1/memory/forget
  Authorization: Bearer <management-token>
  { "personaId": "psn_...", "reasonCode": "user_request", "actor": "operator" }
  ```
  响应 200（草案）：`{ "personaId": "...", "epoch": 2, "deleted": { "nodes": n, "fragments": n, "edges": n, "activationStates": n }, "tombstonesWritten": n, "checkpoint": { "logFrames": n, "checkpointedFrames": n } }`（不返回正文/密钥/密文/路径）。
- 错误面（沿用 daemon-local fixed envelope）：`invalid_request` 400（非法 personaId/未知字段/类型错）、`unauthorized`/既有 401（管理 Bearer 缺失/错误）、`not_found` 404（persona 不存在，避免探测细节）、`conflict`/固定 409（并发 epoch/version 冲突或重试策略冲突，按实现定）、`internal_error` 500（不泄内容/路径）；具体映射与是否使用独立限流待 Owner 确认 §7-X9。
- Persona 状态与幂等（待确认 §7-X9）：是否允许 RUNNING/SUSPENDED/STOPPED 任意存在状态触发；建议在单写协调器内与活跃写互斥，若 RUNNING 有在途编码/提交需防止竞态（可要求 STOPPED 或内部 epoch/事务栅栏；需 Owner 明确）。

---

## 5. 验收测试计划（对应任务书 §4）

> 全部使用真实 SQLite、真实 memory-graph 密钥/AEAD/仓储与真实 Daemon E2E；禁止 mock 冒充核心行为；独立全链复跑、基准复跑、金丝雀扫描仍由 Owner 安排（实施方证据不冒称独立证据）。

| 编号 | 验收点 | 测试内容（真实组件） |
| --- | --- | --- |
| E7-T1 | 遗忘事务单事务 | 真实 SQLite + memory-dynamics：预置多节点/片段/边/activation_states/密钥；正常 forget 后表计数、tombstone 行、persona epoch/version 断言；事务内使用单一 `withWrite`（可通过测试故障注入/计数器验证不出现嵌套 write 或部分提交）；提交后 `walCheckpointTruncate` 成功 |
| E7-T2 | 事务失败回滚 | 在事务中段注入错误（如 tombstone/epoch 约束冲突或测试钩子）→ 断言节点/片段/边/tombstone/epoch/activation_states 全部回滚、密钥未被销毁（或按定稿顺序语义）、无部分状态；修正后重试成功 |
| E7-T3 | Persona epoch +2 | 遗忘前后 persona.epoch 1→2、version 递增；第二次遗忘递增到 3（或按裁决幂等语义）；不影响其他 persona 的 epoch/数据 |
| E7-T4 | 墓碑 | `erasure_tombstones` 每删除节点一行，字段 `persona_id/node_id/erase_epoch/erased_at/reason_code`（按 X3 定稿）正确；重复遗忘主键不冲突；跨 persona 不混写 |
| E7-T5 | WAL checkpoint | 遗忘事务外调用 `walCheckpointTruncate`；`-wal` 文件大小=0（无 WAL 时允许不存在），busy 失败固定错误不被当成功（可注入/第二连接场景验证，避免依赖不稳定并发） |
| E7-T6 | 金丝雀 + 密钥销毁 | 真实 AEAD 密文含金丝雀；扫描 `soul.db`+`-wal` 明文命中=0；行删除、旧 key `resolveKey` 拒绝、旧画面不可解密；备份恢复后扫描=0 且不可读（按 §4.5 全部步骤）；日志/错误/响应无金丝雀 |
| E7-T7 | 派生索引失效 | 事务内 `activation_states` 清空；真实 `createVolatileVectorIndexCache()` 持有会话后 forget → `get(personaId)===null`/旧会话关闭；真实 `openLexicalIndexSession` 关闭/失效后旧片段不可检索；可选 activation engine `resetPersona` 不返回旧激活；E6 旧 epoch 活跃集隔离回归 |
| E7-T8 | contentEpoch bump | 真实 `replaceNodeContent`（或裁决落点）：内容替换 1→2（expectedContentEpoch 栅栏），错误 expected 拒绝无半写；metadata-only 更新 contentEpoch 不变；旧密钥处置符合定稿；E3 原有测试零修改回归 |
| E7-T9 | 睡眠巩固 | 待 DP4 行为规格补充后制定：确定性输入/输出、真实 SQLite 事务、幂等/失败回滚/跨 persona 隔离/无梦境本体；在规格缺失前不伪造通过 |
| E7-T10 | 真实 Daemon E2E | 启动真实 SoulDaemon：管理 Bearer POST `/v1/memory/forget` 成功；无/错管理 Bearer 401；capability token 不通过；persona 不存在固定 404；schema/未知字段 400；响应无正文/密钥/密文；DB 行/tombstone/epoch/checkpoint/wal 大小/金丝雀扫描/恢复读为空；日志无金丝雀 |
| E7-T11 | 回归与边界 | E3/E4/E5/E6 既有测试全绿；无新 migration 之外的 0001–0011 改动；无新第三方依赖；跨 persona 隔离（另一 persona 节点/密钥/激活/墓碑不受影响）；模式② factual 域不被误销毁（按 X4 裁决）；无 Archive 访问 |
| E7-T12 | consumer-check/基准 | consumer-check 新增 memory-dynamics 真实 SQLite 冒烟（forget+墓碑+epoch+checkpoint+扫描）并更新 package-name/import 检查；既有 activation/read 基准复跑并如实报告；新增 forget 规模基准口径（待 Owner 确认） |

---

## 6. 允许修改范围（实施前定稿建议）

- 新增 `packages/memory-dynamics/**`（源码/测试/README/bench 如需）。
- `packages/memory-graph` 实现 `replaceNodeContent` 的精确文件：`packages/memory-graph/src/service/memory-graph-service.ts`（以及 `src/index.ts` 导出、README/测试）；E3 既有测试必须 100% 通过（独立审查报告 R2 落实）。
- `packages/persistence` additive：
  - `migrations/0012_erasure_tombstones.sql` + `expected-schema.ts`/迁移测试同步（全字段按 X3 定稿）；
  - 新 `repositories/erasure-tombstones.ts` + 导出；
  - **必要窄扩展**：事务内仓储/UoW 原语与 `personas` epoch bump 事务方法、memory edges/fragments/nodes 按 persona 删除的事务方法、activation_states 事务内清除（见 §2.1；需 Owner 批准新增文件范围；不能仅靠旧方法各自 withWrite）；
  - 既有 0001–0011 与既有仓储/测试行为不变。
- `packages/memory-graph` additive：若 X6 定在 memory-graph，新增 `replaceNodeContent`（强制 contentEpoch+1 CAS、metadata 不 bump、旧密钥处置）；补充 invalidation 契约/测试/README；复用已有 `KeyProvider.invalidateDomain`，不重造密钥管理；E3/E4/E6 既有测试零修改回归。
- `packages/runtime`（如 Owner 要求 runtime 编排睡眠巩固/统一服务）：仅 additive service 装配/依赖声明；不改变 E6 read 行为。
- `apps/soul-daemon`：新增 `src/api/routes/memory-forget.ts`（管理 Bearer）、`server.ts` 注册/类型、`daemon.ts` 装配、README、E2E 测试；不改既有路由行为；不把 `/v1/memory/forget` 加到 capability 豁免表；新增 workspace 依赖（memory-dynamics，或经 runtime）。
- `tools/consumer-check/**`：新增导入/类型/真实 SQLite 冒烟与金丝雀扫描；README 同步。
- 各受影响包 README、`docs/SH-013-E7-PLAN.md`（本文件）后续裁决记录与验收文档（实施批另建 `docs/reviews/SH-013-E7-ACCEPTANCE.md`，不改既有 review/architecture/ADR/P3 冻结文档）。
- 禁止：contracts 实质改动、0001–0011 migration 改动、E3/E4/E5/E6 已验收行为改动、adapter-sdk/stimuli/factual-gate/既有管理路由改动、Archive/Action/Dream 代码或表、常驻明文 FTS、第三方运行时依赖、push main/auto-merge。

---

## 7. 需 Owner 裁决的附加确认项（与 DP 一并回复）

| 编号 | 待确认 | 本稿建议 |
| --- | --- | --- |
| **X1** | 修正任务书“wal_checkpoint 在单事务内完成”的不可行表述 | 接受 §4.1 两阶段：单个 `withWrite` 事务（删除+墓碑+epoch+activation_states）提交后，事务外同步 `walCheckpointTruncate`；验收按此口径；若仍坚持字面单事务，需 Owner 明确豁免 SQLite 限制或改验收（本稿不伪造） |
| **X2** | 是否批准 persistence additive 事务内仓储/UoW（新面）以实现单事务跨仓储 | 批准 §2.1 方案 A 窄接口（既有方法零改动）；否则无法同时满足“单事务跨仓储”与“不直接写权威库” |
| **X3** | `erasure_tombstones` DDL 采用 DATA-MODEL §5 全字段（`erase_epoch`/`reason_code`）还是任务书最小三字段；`erase_epoch` 取旧 epoch 还是新 epoch；重复主键/跨 persona 语义 | 采用 DATA-MODEL §5 全字段建 0012；`erase_epoch = 遗忘后新 epoch`；`INSERT ... ON CONFLICT DO NOTHING` 幂等；无 FK（墓碑须在节点删除后保留）；reason_code 可空 |
| **X4** | `invalidateDomain` 作用域：仅 `subjective` 还是同时 `factual`；是否销毁模式②完整事实/记录 | 推荐仅 `subjective`（E7 只做主观记忆遗忘；模式②记录/密钥由 E4 处置/未来批处理，不读 Archive）；如 Owner 要求同时销毁 factual，需另列范围与测试 |
| **X5** | 睡眠巩固行为规格（算法/字段/参数/预算/幂等/调度接口/验收） | 在方案冻结前补充；否则将 E7 拆为“遗忘事务先行”，睡眠巩固另行规格；不实现未定义空壳 |
| **X6** | `replaceNodeContent` 落点与“正文”范围：node payload、fragments 还是两者；旧 key 是否立即失效；允许修改 memory-graph 哪些文件 | 推荐 memory-graph additive 实现（加密/CAS 归其所有），范围仅 node payload；fragments 不在本批（若需替换片段另定义）；旧 key 成功替换后失效；更新允许文件清单 |
| **X7** | E7 生产密钥托管口径：任务书 §1 写“不扩围”，历史文档多写“文件主密钥/包裹归 E7/Daemon” | 按任务书不扩围：E7 只对注入式 KeyProvider 执行销毁与测试；生产密钥文件/包裹/轮换明确未交付并写入 README/验收限制；若 Owner 要求本批交付，请另立安全设计/范围 |
| **X8** | 备份恢复金丝雀测试的具体时点/方式（遗忘前备份 vs 遗忘后备份恢复）、密钥是否独立新 provider、是否接受加密库里同样做的负向明文扫描 | 接受 §4.5 两端场景：遗忘后扫描=0+行/密钥不可读；遗忘前旧备份恢复用新 provider 无旧钥且不可读；不修改真实密钥托管；如要求“恢复后旧内容仍被墓碑/密钥状态拒绝”需先有持久密钥/墓碑契约，超出 K-A |
| **X9** | `/v1/memory/forget` 请求/响应字段、错误码（尤其 persona 不存在/重复 forget/并发）、是否要求 Persona 状态（RUNNING 是否允许）、是否独立限流 | 接受 §4.6 草案；建议允许任意存在状态但由单写事务/Epoch 栅栏保证，若 RUNNING 并发风险不可接受则要求 STOPPED；persona 不存在固定 404 防探测；重复 forget 递增 epoch（幂等删除）；管理 Bearer only；无新 capability scope/contracts |
| **X10** | 失败语义：提交后 `walCheckpointTruncate` busy/缓存失效抛错的固定错误与重试/可观测口径；是否需要启动恢复补偿未 checkpoint 的 WAL | 不让 `wal_checkpoint_busy` 当成功；固定错误上报且 README 说明重试；缓存失效同步执行并在失败时返回固定错误；是否启动补偿需 Owner 明确（本稿不擅自加后台任务） |
| **X11** | 实施基线/分支：实施基线按任务书取最新 main HEAD（由 Owner 授权时钉死）；实施批是否新建 PR（禁 push main/auto-merge） | PR #42 已合并（`a41956c`）；后续实施从钉死最新 main 开新分支/新 PR，不混提交、不 push main |

---

## 8. 回滚、迁移与证据口径（实施前约定）

- **迁移**：仅新增 `0012_erasure_tombstones.sql`（若 X3 批准）；0001–0011 一字不改；forward-only；新增表为空库可重放、checksum/verifySchema 同步；回滚代码不会自动删除已写墓碑/已删数据（真实遗忘不可逆），回滚/恢复说明须如实写。
- **回滚**：代码可 revert 实现提交；已执行的遗忘删除/墓碑/epoch 提升不可恢复（按设计）；已销毁的进程内密钥不可恢复；WAL 已截断的旧页不可恢复；无生产密钥持久化，重启后本就不可解（写 README）。
- **证据口径**：实施方报告 ≠ 独立证据；需独立全链复跑、基准复跑、金丝雀扫描（库+WAL+备份恢复），恢复 E4/E5 严格口径；`"能跑通"`不算验收；测试故障注入/负例必须真实执行并如实报告，不掩盖 flake/超时（如需 `--testTimeout` 需说明）。
- **状态口径**：验收通过后仅“memory-dynamics 遗忘事务 + 睡眠巩固已落地”（若睡眠巩固规格补齐且验收）；不声称记忆功能完整/遗忘完成/认知循环完成/P4/P5/P7 完成。

---

## 9. 方案阶段下一步

1. 请 Owner 对 DP1–DP7 与本稿 §7 X1–X11 作出裁决/补充（尤其 X1 SQLite checkpoint 语义、X2 persistence 事务接口、X5 睡眠巩固规格、X6 replaceNodeContent 落点）。
2. 裁决后由 Owner 钉死最新 main base commit 并另行授权实施；本稿再更新为方案 PASS 版（记录裁决结果与文件范围定稿）。
3. 实施时按“实现提交 + 验收记录提交”分开；测试/证据如实；独立审查与 Owner 合并前不自动合并、不 push main。

---

## 10. 实施记录、裁决与未决项（2026-12-24 增补）

> **阅读约定**：§0–§9 是原始方案稿 v0.1 的历史原文，其中“方案稿 v0.1（待独立审查预审＋Owner 核准…）”“不构成实施授权”等历史状态**保留不改**。本节只增补实施事实、本次 Owner 裁决和未决项；不得据此把原稿中的待裁决项追认为当时已获 Owner 批准。仓库中未见 DP1–DP7 / X1–X11 的正式历史书面裁决记录，相关状态均按合并代码与测试等落地事实列示并标“正式裁决记录：仓库未见（待核实）”。

### 10.1 原始设计版本与基线

| 项目 | 事实（仓库证据） |
| :--- | :--- |
| 原始方案稿 | v0.1，首次提交 `44f058e`；PR #43 合并 `8466561`（`docs/SH-013-E7-PLAN.md` 原稿 blob `c3c2aab` 起） |
| 原稿基线 | `gitee/main` `a41956c`（PR #42 合并提交）；原稿 §0 的“当前仓库快照”仅代表该历史时点 |
| 实施提交 | `b776728`（feat：memory-dynamics 遗忘事务 + contentEpoch 栅栏；另增 R1/R2 两行于 §4.3/§6）、`5f0449b`（test：遗忘前备份密文在密钥销毁后不可解） |
| 合并结果 | PR #44 合并提交 `66b9791`（父 `8466561` + `5f0449b`）；当前 `docs/SH-013-E7-PLAN.md` 原稿后 blob `73a5fa9`（本次仅在其后追加 §10，不改 §0–§9 原文） |
| 本次文档修订 | 2026-12-24；仅修改 `docs/P3-MEMORY-PLAN.md` 与 `docs/SH-013-E7-PLAN.md`，不含代码/测试/Migration/Contracts/Schema/配置/CI 改动 |

### 10.2 本次 Owner 裁决记录（2026-12-24，D1–D13）

| 编号 | 裁决内容 |
| :--- | :--- |
| D1 | 生产级密钥管理按**方案 A 分阶段交付**：当前 E7 仅交付测试级/运行时范围（注入式进程内 KeyProvider）遗忘机制，不构成生产级真实遗忘完成；生产密钥生命周期、持久化销毁、备份隔离另立明确计划与独立验收；P3 最终安全要求不降低。 |
| D2 | 采纳 **E7A/E7B/E7C 拆分**；单批通过不代表整个 P3 E7 完成；不得宣称 E7A/E7B 已完整验收。 |
| D3 | 提交后处置采用**独立尝试**：建议顺序为密钥失效 → 派生索引失效 → WAL checkpoint；任一步失败不得阻断其余步骤；**当前不扩展 API 错误协议**。 |
| D4 | **暂不引入 `operationId`**；明确当前重复请求会递增 epoch，不能宣称严格请求幂等。 |
| D5 | 将 `keyId` 单一内容所有权列为**目标不变式**，但注明当前底层 API 尚未强制保证、共享场景安全未证明；共享销毁风险列为**安全阻塞项**（见 §10.8）。 |
| D6 | `actor` 使用认证上下文可证明的主体类型，不接受请求体伪造身份；`reasonCode` 受控枚举作为目标要求，具体枚举及 API 改动暂不实施。 |
| D7 | 遗忘后的 Event 重放不得复活已遗忘内容；当前实现存在潜在复活风险，列为 **E7 安全阻塞项**，提出候选方向但不改代码（见 §10.8）。 |
| D8 | 保留 `ERASURE_PENDING` / `ERASED`，明确当前为预留未使用；不引入软删除状态机。 |
| D9 | `source_group` / `causal_root_id` 由系统侧赋值，模型及低信任来源不得直接赋予；具体生成与复用规则继续列为未决。 |
| D10 | 批准追加 Migration 实施映射，保留 §3.6 原始设计基线（P3 §3.6.1）。 |
| D11 | 不扩大修改范围；`docs/PLAN.md` 与 `docs/architecture/MODULES.md` 的漂移只登记待处理。 |
| D12 | 在 E7 实施记录中披露缺少独立验收记录；CI 证据如实标记，不得把未核实或失败状态写成通过。 |
| D13 | 保留原方案稿 v0.1 和历史审批状态，通过新增实施记录补充实际情况。 |

### 10.3 DP1–DP7 落地对照（正式历史裁决记录：仓库未见，待核实）

| DP | 方案建议 | 落地事实与证据 | 状态/偏差 |
| :--- | :--- | :--- | :--- |
| DP1 包位置 | A 独立 `packages/memory-dynamics` | `packages/memory-dynamics/**`（`b776728`） | 已落地；正式裁决记录待核实 |
| DP2 遗忘触发 | A 管理 API `POST /v1/memory/forget` | `apps/soul-daemon/src/api/routes/memory-forget.ts`、`daemon.ts` 装配、`e7-memory-forget.test.ts` | 已落地；草案 `actor` 字段未实现 |
| DP3 contentEpoch bump | A 内容替换时 bump | `memory-graph-service.ts` `replaceNodeContent`、`memory-dynamics.test.ts` | 已落地；正式裁决记录待核实 |
| DP4 睡眠巩固归属 | A 归 E7（附规格前提） | 未实现；§4.3 仅增 R1 说明 | 未实现；规格未冻结 |
| DP5 派生索引失效时机 | A 事务内清表 + 提交后同步失效 | 事务内删 `activation_states`；提交后同步调用 `derivedIndexes` | 已落地；提交后顺序与 D3 不一致（见 §10.5.1） |
| DP6 金丝雀恢复测试 | A 真实 SQLite + 备份恢复 | `memory-dynamics.test.ts` 覆盖库/WAL 扫描、遗忘后备份恢复、遗忘前备份恢复不可解、崩溃残留 | 已有测试；无独立验收记录 |
| DP7 墓碑写入 | A 事务内写入 | `0012` + `forgetPersonaRecordsInTx` 事务内写墓碑 | 已落地；正式裁决记录待核实 |

### 10.4 X1–X11 落地对照（正式历史裁决记录：仓库未见，待核实）

| 编号 | 计划建议 | 实际落地/文档事实 | 判定 |
| :--- | :--- | :--- | :--- |
| X1 | 两阶段：SQL 事务提交后事务外同步 checkpoint | 实现为提交后同步 `walCheckpointTruncate`；README §2 披露 | 落地事实；正式裁决记录待核实 |
| X2 | 批准 persistence additive 事务内仓储/UoW（方案 A） | 实际为 persistence 单个专用原语 `forgetPersonaRecordsInTx`（方案 B 形态），既有仓储未改 | **实施偏差**；采用原因仓库无记录（待补充说明） |
| X3 | DATA-MODEL §5 全字段、`erase_epoch=新 epoch`、冲突幂等、无 FK | 0012 DDL 与实现一致（`ON CONFLICT DO NOTHING`，`erase_epoch=nextEpoch`） | 已落地 |
| X4 | 仅 `subjective` 域失效 | 仅 `invalidateDomain({domain:'subjective'})`；测试断言其他 persona 与 factual 密钥不受影响 | 已落地 |
| X5 | 睡眠巩固需规格否则延后 | 未实现；README §4 明示不造空壳；本机未跟踪的 `ADR-MEM-CONSOLIDATION-002` 草案未签署、不在 `main` | 未实现，待规格冻结 |
| X6 | `replaceNodeContent` 落 memory-graph additive，仅 node payload，旧 key 失效 | 已实现（`memory-graph-service.ts`）；测试覆盖 metadata 不 bump、1→2、旧 key 失效、错误 fence 不写入 | 已落地；keyId 共享安全未证明（见 §10.8） |
| X7 | 按任务书不扩围：生产密钥未交付并写入限制 | README §4 明示未交付；D1=A 明确分阶段 | 已按不扩围落地；与 P3 §4.3 最终要求存在未闭合缺口 |
| X8 | 遗忘前/后备份恢复测试 | 测试覆盖遗忘后备份恢复（行删除、墓碑仍在、扫描 0）与遗忘前备份恢复（不可解密）、崩溃残留 | 已有测试；仅进程内 K-A 范围 |
| X9 | 路由字段/错误码/任意存在状态/重复 forget 递增 epoch/管理 Bearer only | 路由仅接受 `personaId`、`reasonCode`；错误映射 400/401/404/503/500；重复调用递增 epoch；管理 Bearer 强制 | 部分落地；`actor` 未实现、`reasonCode` 非枚举（D6） |
| X10 | checkpoint busy 固定错误、重试、补偿口径 | 有固定错误码与 README 重试说明；但当前代码 checkpoint 失败会阻断密钥/派生失效；无启动补偿 | 部分落地；按 D3 需修正语义（代码未改） |
| X11 | 按最新 main 基线开 PR，不混提交、不 push main | `a41956c` 基线开发，PR #44 合并 `66b9791` | 已落地 |

### 10.5 裁决后语义口径（不改写 §0–§9 原文；代码现状差异如实标注）

#### 10.5.1 遗忘事务失败语义（D3）

- **自本增补起的目标语义（修正 §4.1 第 3/5 项失败处理口径）**：SQL 事务提交后，后置处置为**独立尝试**，建议顺序：**密钥失效 → 派生索引失效 → WAL checkpoint**；任一步失败不得阻断其余步骤，应继续尝试全部剩余步骤。当前**不扩展 API 错误协议/响应结构**。
- **多失败确定性返回与记录规则**：所有失败步骤都必须被记录，不得只报告第一个错误而丢失其他失败信息。核对当前实现：`memory_dynamics_key_invalidation_failed`、`memory_dynamics_derived_invalidation_failed`、`memory_dynamics_checkpoint_failed` 仅存在于 memory-dynamics 内部错误面（`packages/memory-dynamics/src/errors.ts`），**不是对外协议错误码**；对外 `POST /v1/memory/forget` 使用 daemon-local 既有固定错误信封（`invalid_request` 400 / `not_found` 404 / `unavailable` 503 / `internal_error` 500），当前映射为 `checkpoint_failed` → `unavailable`、密钥/派生失效 → `internal_error`。为遵守 D3“不扩展 API 错误协议/响应字段/对外错误码集合”：响应不得暴露上述内部码，也不新增对外错误码；多失败时对外确定性返回规则沿用既有错误码——只要密钥失效或派生索引失效任一失败返回 `internal_error`（500），否则仅 checkpoint 失败时返回 `unavailable`（503）；全部后置步骤成功才返回成功（200）。全部失败步骤集合及各自内部错误码写入结构化元数据日志（仅含 personaId、epoch、失败步骤/内部错误码等审计元数据，不含正文/密钥/密文/路径），不得据单个响应码推断仅一步失败。内部优先级（密钥失效 ＞ 派生索引失效 ＞ checkpoint）仅作为内部处理/日志排序规则，且为本轮文档新增的实现细化（非既有 Owner 裁决原文，不构成对外协议变更，保留待 Owner 确认）。**只有全部后置步骤成功，才允许报告遗忘处置完整成功**；任一步失败必须报告失败，不得伪称成功。
- 重试或恢复路径：重试可再次执行前向处置（数据删除与墓碑幂等），但**每次调用仍会递增 epoch/version，不得因此称为请求幂等**（见 §10.5.2）；当前无后台补偿任务或启动对账。
- **崩溃语义**：SQL 提交后、密钥失效前进程崩溃时，SQL 删除/墓碑/epoch 已持久化；当前 K-A 下进程内密钥随进程消失（重启后解密失败关闭），**进程内墓碑不跨进程持久化，不能描述为跨进程保证**。未来持久化密钥方案需按持久墓碑/epoch 做启动对账（未实现，按 D1 另立计划）。
- **代码现状差异（如实披露）**：当前 `packages/memory-dynamics/src/service.ts` 实际执行顺序仍为 checkpoint → 密钥失效 → 派生失效，且每一步抛错都会直接中止后续步骤；多失败时当前只抛出首个错误，尚无上述全失败记录与既有错误码确定性返回规则。与 D3 目标语义不一致，属未修复项（本次纯文档任务未改代码/测试）。

#### 10.5.2 重复 forget 与请求幂等（D4）

当前不引入 `operationId`/幂等键。每次成功调用都会 `epoch + 1`、`version + 1`；重复调用删除计数为 0、墓碑因主键冲突不新增、`erase_epoch` 保持首次擦除 epoch。因此**不能宣称严格请求幂等**；响应丢失后重试会再次递增 epoch。墓碑与 epoch 的关联不构成请求去重。

#### 10.5.3 contentEpoch 与 keyId 所有权（D5）

`keyId` 单一内容所有权列为**目标不变式**，但当前底层 API（`MemoryPayloadInput.keyPointer` 由调用方传入、`replaceNodeContent` 无条件失效旧指针、`key_id` 无数据库唯一约束/引用计数）**尚未强制保证**；E5 当前按 fragment 生成唯一指针属于实际使用约定，不构成机制保证。共享场景安全未证明，列为安全阻塞项（§10.8 S2）。

#### 10.5.4 管理接口审计身份与 reasonCode（D6）

- `actor` 不接受请求体传入，只能来自认证上下文可证明的主体类型；当前服务只有单一管理 Bearer，无法区分具体操作者，不得伪造更精确身份。当前路由白名单拒绝 `actor` 字段（实际实现与 §4.6 草案不同）。
- `reasonCode` 受控枚举为目标要求，具体枚举与 API 校验改动暂不实施；当前为自由字符串（≤200），不得据此写入私密正文；墓碑仍只保留必要最小审计字段。
- 当前 `POST /v1/memory/forget` 未写单独操作审计记录（仅墓碑字段与响应）。

#### 10.5.5 Event 重放不得复活（D7）

见 §10.8 S1：当前实现存在潜在复活风险，为 E7 遗忘语义安全阻塞项；候选方向列入 §10.8，未改代码。

#### 10.5.6 生命周期状态（D8）

`ERASURE_PENDING` / `ERASED` 保留为预留枚举值，当前未使用、无生产方/维护者、不引入软删除状态机；E7 以硬删除节点＋`erasure_tombstones` 实现（P3 §3.1 后续增补）。

#### 10.5.7 source_group / causal_root_id（D9）

两字段由系统侧赋值，模型提案及低信任来源不得直接赋予；E5 提交器当前固定写 `null`，底层仅做形状/同 persona 校验。具体生成者、复用条件与防止信任等级隐式提升的规则仍为未决项。

### 10.6 实际实施内容与偏差

- 新增 `packages/memory-dynamics/**`（`createMemoryDynamics`、`forgetPersona`、错误面、测试、README、配置）。
- 新增 `packages/persistence/migrations/0012_erasure_tombstones.sql`、`src/repositories/erasure-tombstones.ts`（`erasureTombstones` 仓储与 `forgetPersonaRecordsInTx`）及 `expected-schema.ts`/迁移测试同步（0001–0011 未改）。
- `packages/memory-graph/src/service/memory-graph-service.ts` 新增 `replaceNodeContent` 与导出。
- `apps/soul-daemon/src/api/routes/memory-forget.ts`、`server.ts`、`daemon.ts`、README、`test/e7-memory-forget.test.ts`、依赖声明。
- `tools/consumer-check` 增加导入与真实 SQLite E7 冒烟；根 `package.json`/`pnpm-lock.yaml` 增加 workspace 链接。
- **偏差**：§2.1 推荐的方案 A（事务内仓储/UoW）未采用，改为方案 B 单个 persistence 原语（原因未记录，待核实）；§4.6 草案 `actor` 字段未实现；后置步骤执行顺序/阻断行为未按 D3 修正（代码未改）；睡眠巩固未实现（不出空壳）。

### 10.7 交付范围与验收状态（E7A / E7B / E7C）

| 批次 | 范围 | 当前代码/文档状态 | 验收状态（如实） |
| :--- | :--- | :--- | :--- |
| **E7A** | 遗忘事务、墓碑、密钥失效、epoch、缓存失效、WAL 处置 | 代码已合并（`b776728`/`5f0449b`/`66b9791`）；运行时 K-A 范围；D3 目标后置处置语义尚未进入代码 | **未完整验收**：无 `docs/reviews/SH-013-E7-ACCEPTANCE.md`；存在安全阻塞项 S1、S2；生产级密钥/备份隔离未交付（D1=A）；不得宣称已完成 |
| **E7B** | `contentEpoch` 内容替换栅栏 | `replaceNodeContent` 已合并；测试覆盖 | **未完整验收**：无独立验收记录；keyId 共享销毁安全未证明（S2） |
| **E7C** | 睡眠巩固/衰退事务及调度契约 | 未实现；规格草案未签署、未入 `main` | 未开始、未验收 |

**单批通过（含未来 E7A 或 E7B 单独通过）不等于整个 P3 E7 完成。** 当前诚实状态口径仅限：“**E7A 遗忘事务 + E7B contentEpoch 栅栏代码已合并（运行时进程内密钥范围），尚未完成独立验收，存在安全阻塞项；E7C 未实现**”；不得写“E7 完成/生产级真实遗忘完成/睡眠巩固已实现”。

**三个概念须明确区分**：① **代码已合并**（`b776728`/`5f0449b`/`66b9791`）；② **独立验收尚未完成**（缺 `docs/reviews/SH-013-E7-ACCEPTANCE.md`）；③ **存在安全阻塞项**（S1、S2）。特别地，**E7A 的代码合并不代表 D3 目标语义已经实现**：D3 规定的提交后独立尝试顺序、失败不阻断后续步骤、全失败记录与多失败既有错误码确定性返回规则尚未进入代码，当前 WAL 后置处置仍为旧顺序且失败即中止；E7A 当前不具备“完整后置处置保障”，不得据代码合并宣称已交付。

### 10.8 安全阻塞项

**S1 · Event 重放复活已遗忘内容（D7）——安全阻塞项**

- 证据：编码幂等仅通过查询 `memory_nodes` 是否仍存在 `(persona_id, source_event_id)` 判断（`packages/runtime/src/memory/idempotency.ts`、`packages/runtime/src/memory/submitter.ts` 与 `packages/persistence/src/repositories/memory-encode-batches.ts`）；E7 遗忘硬删除节点行并写 `erasure_tombstones`/递增 persona epoch，但提交器不检查墓碑/epoch。若同一 `source_event_id` 的 Event 仍在 TTL/有效窗口内重放，查不到已有节点会重新编码，可能复活已遗忘内容。
- 约束细节（核对源码）：现有 `erasure_tombstones` 仅记录 `persona_id`、`node_id`、`erase_epoch`、`erased_at`、`reason_code`，**没有 `source_event_id`**，删除节点后墓碑本身不能直接告知提交器某 Event 是否曾生成被遗忘的内容；仅检查当前 Persona epoch 亦不足，重放流程若重新生成提案并使用遗忘后的当前 epoch，可能绕过旧提案的 epoch 栅栏。
- 候选方向（仅登记，不实施、不改代码/Schema/Migration）：(a) 为 Event 建立遗忘后仍可查询的持久化编码/处置标记（须可按 persona + `source_event_id` 查询且不随节点删除消失；若新增独立持久化映射/标记结构，属于对 P3 §7.4 冻结设计“不增独立映射表”的正式调整，须另行裁决并修订设计，不得当作已批准设计）；(b) 在 Event 接受阶段记录其所属 epoch，确保遗忘前的 Event 不能以新 epoch 重新提交；(c) 设计等效的不可复活机制。
- 状态：**未解决**；在修复并验证前不得宣称遗忘能抵抗 Event 重放。

**S2 · 共享 keyId 被误销毁（D5）——安全阻塞项**

- 证据：`keyId` 由调用方传入的 `keyPointer` 指定，`memory_nodes.key_id` 无唯一约束；`replaceNodeContent` 成功后直接 `keyProvider.invalidate(oldKeyId)`，不检查其他节点/片段是否仍引用同一 `keyId`（`packages/memory-graph/src/service/memory-graph-service.ts`）。E5 每个 fragment 独立密钥仅是当前调用约定，不构成强制保证。
- 候选方向（仅登记，不实施）：强制 keyId 与内容实体一对一并在替换前校验占用/残留引用；引入引用计数或占用查询；按 P3 §4.3 制定内容密钥管理粒度（配合 D1 生产密钥计划）。
- 状态：**未解决**；共享场景安全未证明前不得宣称安全。

### 10.9 测试与 CI 证据（如实口径）

- 仓库现有测试：`packages/memory-dynamics/test/memory-dynamics.test.ts`（4 个 `it`：真实 SQLite 遗忘事务主流程/重复遗忘、遗忘前备份恢复与崩溃残留、非法输入与缺 persona、`replaceNodeContent` 栅栏）；`apps/soul-daemon/test/e7-memory-forget.test.ts`（2 个 `it`：管理 Bearer 401、body 校验/404/成功响应与 DB 状态）；`tools/consumer-check` 含 E7 真实 SQLite 冒烟。
- 提交证据：`b776728`、`5f0449b`、合并 `66b9791`；PR #44 已合并。
- 现有测试**未覆盖**提交后后置步骤失败注入（checkpoint/密钥/派生失效抛错）、Event 重放复活、keyId 共享销毁。
- CI：仓库存在 `.workflow/pipeline-ci.yml`（Node 24.21.0 下 `pnpm run check`）。**已有可查的 GitHub Actions 运行失败证据**：run **#51346433699**，对应提交 `66b9791023be6479dfae76e564fbc36834ae6919`（`main` 合并提交），运行结论 **`failure`**；其中 Format check、Lint、Typecheck、Test、Build 均通过，**Studio E2E (real daemon) 失败**，**Cross-package consumer check 因前序失败被跳过**。**本次文档修订没有重新运行 CI**；仓库内没有持久化的 CI 验收记录。因此：不能写成整个 CI 通过，也不能把已有失败证据归为完全未知；当前 CI 门禁状态为失败，需修复/复跑后另补证据。
- **D12 披露**：缺少独立的 `docs/reviews/SH-013-E7-ACCEPTANCE.md` 验收记录（`docs/reviews` 仅有 E3/E5/E6 等），E7A/E7B 未完成独立验收签署。

### 10.10 未解决问题与漂移登记

- 未解决：S1（Event 重放复活）、S2（共享 keyId 销毁）、D3 失败顺序代码未对齐（含多失败全记录与既有错误码确定性返回未实现）、D4 严格请求幂等未提供、D6 `reasonCode` 枚举与审计身份 API 未实施、D9 `source_group`/`causal_root_id` 生成与复用规则未定、D1 生产密钥管理计划与独立验收待立、E7C 睡眠巩固规格待冻结（本机未跟踪 `ADR-MEM-CONSOLIDATION-002` 草案未签署、未入 `main`）、E7 独立验收记录缺失、CI 运行 #51346433699 失败（Studio E2E 失败，Cross-package consumer check 被跳过）且本次未重跑，需修复/复跑后补证。
- 漂移登记（按 D11 本次不修改）：`docs/PLAN.md`（L6、L420、L598 仍写 E5–E8 未开始/仅至 E4 合并）与 `docs/architecture/MODULES.md`（`memory-dynamics` 行仍标“未实现”）已过期；`packages/memory-dynamics/README.md` §2 仍写旧顺序“checkpoint → 销毁密钥 → 派生索引失效”并使用“重复遗忘幂等”表述，与本次 D3/D4 新裁决直接冲突（本轮不扩大修改范围，不改该 README）。以上均仅登记待后续授权同步。
