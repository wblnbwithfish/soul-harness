# `@soul-harness/memory-graph` — 记忆图加解密能力（SH-013 E3）

- **地位**：记忆域能力包（[MODULES](../../docs/architecture/MODULES.md) §3：`memory-graph`＝contracts＋persistence 之上的领域能力）。
- **当前状态**：**记忆图加解密能力已落地（E3）；E4 增补 factual_record AAD 实体与域级密钥失效/注入原语；E6 增补进程内易失向量索引、`EmbeddingProvider` 端口、确定性非语义嵌入基线与易失缓存失效（DP3-A）**。本包提供 AEAD 原语、内存注入式 `KeyProvider`、节点/片段/边的加解密读写服务、一次性明文句柄、临时词法索引会话、进程内向量索引会话/缓存，以及片段级遗忘结构原语。
- **不声称**：记忆功能已完成、遗忘已完成、闸门已实现。本包不含认知、闸门/模式切换实现（E4 归 `factual-record`）、提交器/幂等/编码管线（E5 归 `runtime`）、activation 数值引擎/只读 API 路由（E6 归 `activation` / `runtime` / Daemon；本包只提供向量索引与嵌入端口）、遗忘事务编排/墓碑/epoch 提升/检查点/金丝雀恢复（E7 编排归 `memory-dynamics`）、适配器集成（E8）。E7 在本包 additively 增加 `replaceNodeContent`（内容替换强制 `contentEpoch=expectedContentEpoch+1`，metadata-only 仍走 `updateNode` 不 bump）。

## 1. 负责什么 / 不负责什么

负责：

- **D2 AEAD 原语**：AES-256-GCM（`node:crypto`），32 字节内容密钥，12 字节随机 nonce，16 字节 tag；blob 布局 `0x01 || nonce || ciphertext || tag`。AAD 强制绑定规范化上下文 `soul.memory.aead.v1\n<domain>\n<personaId>\n<entity>\n<entityId>\n<field>`（`entity='factual_record'` 时使用固定 E4 前缀 `soul.factual.aead.v1\nfactual\n<personaId>\nfactual_record\n<recordId>\ncontent_enc`），防止跨 persona/跨行/跨字段/跨域/跨实体密文替换。
- **D3 KeyProvider**：接口 `resolveKey` / `invalidate` / `invalidateDomain` / `injectKey`（按 `(personaId, domain, keyPointer)` 作用域）＋内存注入实现 `createMemoryKeyProvider(seeds)`。`invalidateDomain` 零化删除该 persona 该域全部既有密钥，并为每个被销毁指针写精确复合键墓碑（旧指针不可复用）；`injectKey` 走同构校验，墓碑命中抛 `memory_key_invalidated`，重复指针拒绝，新指针可用。只支持 `subjective` / `factual` 两个域，**无 Archive 域（R1）**。密钥只来自调用方注入，**不读文件、不读环境变量、不写盘、不进日志**。
- **D4 加解密服务**：`createMemoryGraphService({ store, keyProvider, now?, randomBytes? })`。节点/片段写入前加密并落 E2 仓储（密文＋指针）；读取时按 persona 作用域取行、解析指针、解密并返回 `EphemeralText`；每次读取重新解密，**无明文缓存层**。边无密文列，只做结构读写。
- **D5 索引抽象（方案 A）**：`openLexicalIndexSession` 从解密片段在进程内存构建倒排词表，会话关闭即清空；不建表、不写 WAL、不落盘。E6（DP3-A）实现进程内易失向量索引：`createInMemoryVectorIndexFactory`、`openVectorIndexSession`、`createDeterministicEmbeddingProvider`、`createVolatileVectorIndexCache`；仅返回片段 ID/分数，不返回正文或向量；不建常驻表、无新 migration、无模型/网络/文件 IO。
- **D6 来源分组一致性**：`sourceGroup` / `originGroup` 为 `null` 或匹配 `MEMORY_GROUP_ID_PATTERN` 的不透明 token；`causalRootId` 必须为 `mem_` 且同 persona 存在；边端点必须同 persona 存在。分组赋值策略归 E5。
- **D7 片段级遗忘结构原语**：`forgetFragment` 删除片段行＋失效该行指针对应密钥；`forgetNodeFragments` 分页清空节点全部片段＋失效收集到的指针。**不做**节点/边删除、节点 payload 密钥失效、epoch 提升、墓碑、检查点或恢复流程（E7）。
- **明确边界**：`deleteNode` / `deleteEdge` 是 E2 仓储的结构删除（不级联、不做遗忘语义、不销毁密钥），**不得用作遗忘路径**（遗忘属 E7，须经 `forgetFragment` / `forgetNodeFragments` 及 E7 事务编排）。

不负责：Daemon 认知装配、闸门/模式切换、提交器/幂等、activation 引擎/记忆 API 路由、遗忘事务、密钥文件主密钥/包裹/轮换/备份隔离、常驻 FTS/向量表、生产语义嵌入模型（E8）、contracts 变更。

## 2. 依赖与被依赖

- 依赖：`@soul-harness/contracts`（ID/枚举/分组模式校验）、`@soul-harness/persistence`（E2 仓储、`Store`、密钥指针原语、`withWrite`/`withRead` 间接消费）。**零第三方运行时依赖**；AEAD 只用 `node:crypto`；不直接持有 `DatabaseSync`。
- 被依赖：`@soul-harness/factual-record`（E4）与本包共享 `KeyProvider`/AEAD/`EphemeralText`；Daemon 通过注入 `KeyProvider` 提供密钥供给（DP2 A）。后续 runtime 记忆提交/遗忘模块将复用同一原语。
- ID 由调用方传入（E3 不依赖 runtime；D8 已在 runtime 提供 `allocateMemoryNodeId` / `allocateMemoryEdgeId` / `allocateMemoryFragmentId`，供上层使用）。
- **零新 migration**：不新增 `migrations/*.sql`，`sqlite_master` 中没有任何 `memory_fts*` 或虚拟表。

## 3. 对外接口（包根单一入口）

```ts
// AEAD
encrypt(plaintext, contentKey, aeadContext, options?): Uint8Array
decrypt(ciphertextBlob, contentKey, aeadContext): Uint8Array
buildAad(aeadContext): Uint8Array

// 密钥
createMemoryKeyProvider(seeds): MemoryKeyProvider
//   resolveKey({ personaId, domain, keyPointer }): Uint8Array（独立副本，调用方用后清零）
//   invalidate({ personaId, domain, keyPointer }): boolean
//   invalidateDomain({ personaId, domain }): number  // 零化删除该域密钥＋精确复合键墓碑，返回数量
//   injectKey({ personaId, domain, keyPointer, key }): void // 同构校验；墓碑命中拒绝
//   destroyAll(): void

// 服务
createMemoryGraphService({ store, keyProvider, now?, randomBytes? }): MemoryGraphService
//   createNode / getNode / listNodes / updateNode / deleteNode
//   createFragment / getFragment / listFragmentsByNode / forgetFragment / forgetNodeFragments
//   createEdge / getEdge / updateEdge / deleteEdge / listEdges

// 一次性明文与索引
EphemeralText // take(): string / dispose(): void / consumed: boolean
openLexicalIndexSession(service, { personaId, budget? }): LexicalIndexSession
// E6 内存向量索引、确定性嵌入与易失缓存（DP3-A）
createInMemoryVectorIndexFactory(): VectorIndexFactory
openVectorIndexSession(service, { personaId, embeddingProvider?, dimension?, budget? }): VectorIndexSession
createDeterministicEmbeddingProvider({ dimension?, id? }): EmbeddingProvider
createVolatileVectorIndexCache(): VolatileVectorIndexCache
// EmbeddingProvider: { id, dimension, embed(text): Float32Array }
```

安全元数据视图（`MemoryNodeView` / `MemoryFragmentView` / `MemoryEdgeView`）不暴露 `payloadEnc` / `contentEnc` 原始 BLOB，也不暴露 `keyId` 指针。包内错误统一为 `MemoryGraphError`（`code` 闭集 + 固定文案，不含明文/密钥/密文/底层异常，不挂 `cause`）。

## 4. 关键约束与实现说明

### 4.1 AEAD / nonce / AAD

- nonce 默认来自 `crypto.randomBytes(12)`；`randomBytes` 注入**仅用于测试确定性**，生产路径不得注入。
- 篡改版本/nonce/密文/tag、截断、错钥、AAD 不匹配统一 `memory_decrypt_failed`；失败路径零化临时明文 Buffer。
- 服务层写/读都强制重建 AAD：`domain='subjective'`、`personaId`、`entity='node'|'fragment'`、`entityId`、`field='payload_enc'|'content_enc'`。跨 persona/跨行搬运密文会因认证失败被拒。
- `entity='factual_record'`（E4 增补）要求 `domain='factual'`、`entityId` 为合法 `isFactualRecordId`、`field='content_enc'`，前缀切换到 `soul.factual.aead.v1`；其余组合在构造上下文时即拒绝（`memory_invalid_argument`）。

### 4.2 一次性明文纪律（Owner R1 修正）

- `EphemeralText` 的明文 `Buffer` 位于 **`#private` 字段**，不是可枚举属性；`consumed` 可为公开 getter。
- `JSON.stringify(handle)`、`util.inspect(handle)`、模板字符串/`String(handle)`、`JSON.stringify(read)` 均不包含明文（`toString`/`toJSON` 仅返回 `[EphemeralText consumed=…]` / `{ type, consumed }` 作为纵深防御，结构性保证是私有字段）。
- `take()` 仅首次返回 UTF-8 字符串，并把内部 Buffer `fill(0)`、标记消费；再次调用抛 `memory_plaintext_consumed`。`dispose()` 零化并标记消费。
- JS 字符串不可原地零化：本包承诺「无模块级/实例级明文缓存 + 本地作用域 + Buffer 零化 + 一次性句柄 + 固定错误文案」，不承诺 GC 后物理抹除（对齐 P3 计划 §5.4.5 A2d）。
- **`updateNode` 替换正文不自动提升 `contentEpoch`（Owner E3 R1 指令）**：按 DATA-MODEL §6，`memory_nodes.content_epoch` 是节点内容/派生索引的一致性代际（记忆遗忘代际是 Persona `epoch`，不是它）。E3 不重新定义该字段语义；按 Owner R1 指令，E3 服务在仅替换 payload 时保持 `contentEpoch` 不变，仅当 `changes` 显式包含 `contentEpoch` 时走 E2 CAS（要求 `expectedContentEpoch` 且强制 `+1`）。正文替换何时必须伴随 `contentEpoch +1`（供 E6 派生索引判新旧、H13 迟到丢弃等）需由 **E5 任务书显式承接**；若项目决定把 `content_epoch` 改为遗忘-only，须走 DATA-MODEL 修订并由 Owner 裁决。

### 4.3 密钥材料生命周期

- E3 仅内存密钥库：构造时校验指针域匹配、密钥 32 字节、重复项拒绝，并复制注入字节（不保留调用方引用）。
- `resolveKey` 返回独立副本，服务在 `finally` 中零化；`invalidate` 零化内部 Buffer、删除条目并写墓碑，之后同作用域解析抛 `memory_key_invalidated`。
- `invalidateDomain`（E4）按 persona+domain 批量零化删除，并为每个被销毁指针写精确复合键墓碑 `personaId\ndomain\nkeyPointer`；不影响其它 persona/域。`injectKey` 执行与构造相同的校验：墓碑命中抛 `memory_key_invalidated`（旧指针禁复用），重复指针抛 `memory_invalid_argument('keyPointer')`，新指针可用；不读文件/env/磁盘。E3 的 `resolveKey`/`invalidate`/`destroyAll` 语义不变。
- 跨 persona/跨域解析拒绝：指针属于其他 persona 时抛 `memory_key_scope_mismatch`（不泄露归属）；格式/域不符抛 `memory_key_pointer_invalid`；不存在抛 `memory_key_not_found`。跨 persona `invalidate` 返回 `false`，不影响他人。
- 文件主密钥（0600/ACL）、包裹、轮换、备份隔离、销毁状态机归 E7/Daemon；E3 不读取任何真实密钥文件，测试密钥全部由夹具用 `crypto.randomBytes(32)` 注入。

### 4.4 片段级遗忘结构原语

- **每个加密内容行独占一个密钥指针（SH-013 E7.R1-B2 / OD-9=A）**：`memory_nodes.key_id`、`memory_fragments.key_id` 与 factual `enc_key_id` 的同一指针不得被同 Persona 下多个内容行引用（跨 Persona 同名字符串按隔离命名空间仍合法）。占用由 R1-B1 key ledger（`staged`/`active`/`pending_destroy`/`destroyed` 等状态持有指针，**一经占用永久不可重用**）、0014/0015 唯一索引与仓储/服务校验共同强制；`replaceNodeContent` 与 `updateNode` payload 变更强制使用新指针（同指针复用拒绝）。
- **内容生命周期与账本同事务（OD-6=A）**：内容替换/清空/删除/片段遗忘在同一条 `BEGIN IMMEDIATE` 事务内把旧指针转入 `pending_destroy`（`retireContentKeyInTx` fail-closed：ledger 行缺失/非 `active`/owner 不匹配即整体回滚，错误码 `memory_key_scope_mismatch`）；`forgetNodeFragments` 为单事务批量原子（任一行不一致整体回滚，无部分删除）；`updateCas` 的 CAS 前置校验先于任何账本迁移——CAS miss 不激活新 key，绝不留下无内容引用的 active 孤儿（R1-B2.R1）。提交后的 Provider `invalidate` 仅是即时卫生措施，不是账本销毁的替代；其目标一律取自仓储事务返回的**实际退役指针**（`deleteById` 返回 `retiredKeyPointer`、`updateCas` 成功返回 `{ updated, retiredKeyPointer }`，R1-B2.R1/R2），而非 Service 事务外旧快照；账本终态推进由持久账本 worker 接手（装配归 R1-C/D1）。
- `deleteNode` 保留既有边界：节点仍有 fragments 或 edges 时经既有外键拒绝（`memory_invalid_argument`），无级联、无部分删除。
- **Persona 级遗忘（E7 `forgetPersonaRecordsInTx`）的账本/aftercare 接入在 persistence + memory-dynamics 完成（SH-013 E7.R1-C）**：本包不直接实现该路径；`forgetPersonaRecordsInTx` 在同事务内将本 Persona 被删内容的密钥 `active → pending_destroy` 并入队 checkpoint-only aftercare，提交后由 memory-dynamics 精确销毁与结算（SH-013-E7-R1-PLAN §10.5 的 ledger 残留 `active` 边界已由 R1-C 关闭）。

### 4.5 临时索引（方案 A）

- 默认预算：`maxNodes=500`、`maxFragments=5000`、`maxTotalChars=2_000_000`、`maxQueryTerms=32`；超限抛 `memory_index_budget_exceeded` / `memory_index_query_too_large`，不静默截断。
- 分词无第三方依赖：NFKC + lower-case，按连续 Unicode 字母/数字段成词；查询按词元 AND，空查询返回空。CJK 不做词库分词（连续汉字段视为一个词元），属已知限制，E6 基准后可替换。
- 命中只返回 `{ fragmentId, nodeId, ordinal, score }`，不复制正文；`close()` 幂等并清空词表/元数据，之后 `search` 抛 `memory_index_session_closed`。
- 持久化限制：E2 `memoryFragments.listByNode` 单次上限 `MAX_LIST_LIMIT=500`，索引按该上限逐节点读取片段。

### 4.6 易失向量索引与确定性嵌入基线（SH-013 E6 DP3-A）

- **纯内存、不写盘**：`createInMemoryVectorIndexFactory().open({ personaId, dimension, budget? })` 只存在进程内；无 SQLite 表、无 migration、无文件/WAL/网络/日志 IO。`dimension` 范围 1..1024（默认 64），`maxEntries` 默认 5000、最大 100000；超预算抛 `memory_index_budget_exceeded`，关闭后操作抛 `memory_index_session_closed`，非法参数抛 `memory_invalid_argument`。
- **检索纪律**：`upsert/remove/search/close`；`search` 按 cosine 相似度只返回 `{ fragmentId, score }`，不返回正文、节点 ID 或向量。插入时复制向量；替换/删除/关闭时对持有的 `Float32Array` `fill(0)`。`close()` 幂等并用 `closed` 可观察。
- **EmbeddingProvider 端口**：`{ id, dimension, embed(text): Float32Array }`。默认 `createDeterministicEmbeddingProvider()` 为 `deterministic-hash-v1`、维度 64：NFKC + lower、token 特征与字符 trigram 的 FNV 签名哈希、L2 归一化。它是**确定性非语义基线**，不加载模型、不联网、不持久化、不写日志；生产语义嵌入归 E8，可注入替换。
- **真实 SQLite 构建**：`openVectorIndexSession(service, { personaId, ... })` 分页读取该 persona 节点，仅索引 `ACTIVE` / `FADING` 生命周期；逐片段 `getFragment` 解密为一次性 `EphemeralText`，立即嵌入后 `take()/dispose()` 并丢弃明文。密钥不可用/失效/解密失败（`memory_key_not_found` / `memory_key_invalidated` / `memory_key_invalid` / `memory_decrypt_failed` / `memory_key_scope_mismatch`）跳过该片段并继续，不将明文或错误底层信息写入索引/缓存。
- **易失缓存失效**：`createVolatileVectorIndexCache()` 按 persona 保存会话；`refresh({ service, personaId, baseEpoch, ... })` 读取图指纹（`baseEpoch` + 节点 `nodeId/contentEpoch/lifecycle` + 片段 `fragmentId@ordinal`，**不含正文**）；指纹未变复用会话，变化则关闭旧会话并重建。支持 `invalidatePersona` / `invalidateNode` / `invalidateFragment`（关闭相关会话，后续 refresh 重建）与 `close()`。
- **R1-C.6 失败隔离**。失效时先移除条目，用创建会话时保留的关闭函数清零向量并撤销旧句柄，再调用可能被包装的关闭方法。即使回调重入或抛错，旧句柄也无法查询。读取图指纹失败、重建期间失效、构建前后指纹不一致或重建失败都会隔离该人格。`get` 对隔离中、重建中和已关闭的会话返回 `null`。独立的 `openVectorIndexSession` 仍可跳过无法解密的片段，缓存 `refresh` 遇到解密错误则拒绝发布不完整索引。成功重建后解除隔离。包内诊断仅统计当前隔离人格数 `isolatedPersonas` 和累计失败次数 `failures`，包入口和公开缓存对象保持原有接口。
- **使用边界**。缓存由创建它的调用方持有。图变更后调用方须主动失效或刷新，`get` 本身不会查询数据库。Daemon 按 OD-18=A 不装配向量缓存或词法会话。`POST /v1/memory/read` 在显式种子和 `baseline` 两种模式下均从权威库读图，不自动向量召回。缓存重启即空，不改变权威库。

## 5. 测试与验证

- `test/aead.test.ts`：往返、随机 nonce（同明文密文不同）、布局/版本、篡改/截断/错钥/错 AAD 失败语义、错误无内容。
- `test/key-provider.test.ts`：注入校验、副本隔离、跨 persona/跨域拒绝、invalidate 墓碑、destroyAll。
- `test/factual-aead.test.ts`：E4 固定 AAD 规范串、round-trip、跨 persona/跨行/跨域/跨实体负例、密钥配对错误。
- `test/key-provider-domain.test.ts`：`invalidateDomain` 计数/作用域/精确复合键墓碑、旧指针禁用与新指针注入、重复注入、跨 persona 同 token 隔离、`destroyAll` 语义。
- `test/memory-graph-service.test.ts`：节点/片段/边 CRUD、CAS、**R1 序列化金丝雀（JSON.stringify / util.inspect / 模板字符串）**、`updateNode` 替换正文不提升 epoch、分组/causalRoot 校验、AAD 跨 persona/跨行替换拒绝。
- `test/forgetting.test.ts`：删片段＋invalidate 后不可解密、其余片段/节点 payload 不受影响、跨 persona 隔离、共享指针拒绝。
- `test/r1b2-lifecycle.test.ts`（E7.R1-B2）：统一生命周期（替换/清空/删除/遗忘与 `pending_destroy` 同事务）、ledger 一致性 fail-closed（缺行/错 owner/非 active 回滚）、重试恢复、同指针复用拒绝、跨表/跨 Persona 独占、双连接竞争、B1 不可重用不回退。
- `test/r1b2-cache-consistency.test.ts`（E7.R1-B2 / OD-13）：payload 替换不 bump epoch 且缓存不误失效、读取不返回旧明文、`contentEpoch`/lifecycle/片段元数据/persona epoch 指纹驱动重建。
- `test/r1c6-cache-isolation.test.ts` 用真实 SQLite 和独立向量索引覆盖关闭异常、指纹读取失败、缺钥、嵌入失败、重建期间失效或提交遗忘以及跨人格隔离。Daemon 读取边界见 [C.6 HTTP 回归](../../apps/soul-daemon/test/r1c6-read-isolation.test.ts)。
- `test/index-session.test.ts`：检索命中/AND/大小写/计数评分、关闭后拒绝与清空、预算、无 FTS/虚拟表、迁移仍为 0001–0009。
- `test/canary.test.ts`：真实 SQLite 写节点与片段后扫描库文件、`-wal`/`-shm` 与 BLOB 列，金丝雀标记命中=0；错误消息不含标记。
- `test/vector-index.test.ts`（E6）：确定性嵌入基线、会话预算/搜索/删除/关闭与零化语义、真实 SQLite `openVectorIndexSession` 解密金丝雀、注入 provider/预算负例、易失缓存在 `contentEpoch` bump/`baseEpoch` 变化/密钥失效/片段遗忘时刷新重建与 `invalidateNode` 关闭重建、命中/会话不泄漏正文。
- `test/errors-and-boundaries.test.ts`：导出面/子路径/依赖边界、源码不读文件/env/不写日志、固定错误码表、所有失败路径金丝雀=0、console 零输出。
- 全量 `pnpm run check`（format/lint/typecheck/test/build/consumer-check）在提交物干净 checkout 上通过；`tools/consumer-check` 按包名导入并做真实 SQLite 冒烟与负例校验。
