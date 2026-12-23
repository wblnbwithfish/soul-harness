# `@soul-harness/memory-dynamics` — 记忆动力学（SH-013 E7）

- **地位**：P3 记忆网络 L2 认知包（`MODULES` §3 允许依赖 `contracts` + `persistence` + `memory-graph`；零第三方运行时依赖）。
- **当前状态**：**真实遗忘事务已落地（E7）+ `replaceNodeContent` contentEpoch 栅栏（承接 OPEN-SH013-E3-01）**。
- **不声称**：记忆功能完整、遗忘完成、认知循环完成、睡眠巩固已实现。**睡眠巩固事务行为规格尚未冻结，本包不提供空壳实现**（见 §4）；不涉及梦境本体 / P7、编织渲染 / P5、持续多焦点联想 / P4、Archive / Action / P8、适配器集成 / E8、生产文件主密钥/包裹/轮换。

## 1. 交付内容

- **`createMemoryDynamics({ store, keyProvider, now?, derivedIndexes? })`**：
  - `forgetPersona({ personaId, reasonCode?, now? })`：按 persona 执行真实遗忘事务。
    1. 单个 `withWrite` 事务内（同步、无 IO）：删除该 persona 的 `memory_edges` → `memory_fragments` → `memory_nodes`，清空 `activation_states`，为每个被删节点写 `erasure_tombstones`（`persona_id, node_id, erase_epoch, erased_at, reason_code`；`erase_epoch`＝遗忘后的新 epoch，主键冲突幂等），并将 `personas.epoch + 1`、`version + 1`；通过 `forgetPersonaRecordsInTx` 复用 persistence 的仓储原语，不在本包直接写 SQL。
    2. **事务提交后同一调用流程同步**：`walCheckpointTruncate(store)`（事务外，SQLite 要求）；`keyProvider.invalidateDomain({ personaId, domain: 'subjective' })`；依次调用注入的 `derivedIndexes[i].invalidatePersona(personaId)`。
    3. 返回固定结构计数与 `checkpoint` 结果；不含正文、密钥、密文、路径或节点内容。
  - 固定错误（`MemoryDynamicsError`）：`memory_dynamics_invalid_argument`、`memory_dynamics_persona_not_found`、`memory_dynamics_checkpoint_failed`、`memory_dynamics_key_invalidation_failed`、`memory_dynamics_derived_invalidation_failed`；不回显底层异常文本/内容。
- **持久化 additive**：
  - migration `0012_erasure_tombstones.sql`（`expected-schema.ts` 同步；不改 0001–0011）；
  - `persistence` 导出 `forgetPersonaRecordsInTx` 与 `repos.erasureTombstones` 仓储（`insert`/`getById`/`listPageByPersona`）。
- **`memory-graph.replaceNodeContent(input)`（additive）**：
  - 必须是内容替换：输入 `expectedContentEpoch` 与 `expectedStateVersion`；在 E2 CAS 内强制 `contentEpoch = expectedContentEpoch + 1`，旧 `keyId` 在新密文 CAS 成功后失效；
  - metadata-only 更新继续用 `updateNode`，**不 bump** `contentEpoch`；E3 既有行为/测试保持通过。
- **Daemon 管理路由**：`POST /v1/memory/forget`（管理 Bearer；不加入 capability 豁免表、不改 contracts；daemon-local 固定错误信封）。
  - 请求 `{ personaId, reasonCode? }`；响应 `{ personaId, epoch, version, deletedNodes, deletedFragments, deletedEdges, clearedActivationStates, tombstonesWritten, checkpoint, invalidatedKeys, invalidatedDerivedIndexes }`；`Cache-Control: no-store`。
  - 错误映射：缺失/错误管理 Bearer → server-wide 401 `unauthorized`；非法字段/类型 → 400 `invalid_request`；persona 不存在 → 404 `not_found`；checkpoint 失败 → 503 `unavailable`；其它内部失败 → 500 `internal_error`。

## 2. 顺序与失败语义（诚实记录）

- SQL 删除/墓碑/epoch/activation_states 在同一 `withWrite` 事务中原子提交。`PRAGMA wal_checkpoint(TRUNCATE)` **不能在事务内执行**（SQLite 限制且 `walCheckpointTruncate` 强制 idle），因此在本流程中紧接事务提交后同步调用；任务书字面“checkpoint 在单事务内”已由方案稿 §4.1/§7-X1 披露，验收按本两阶段口径。
- 提交后 checkpoint/密钥/缓存失效失败会返回固定错误，不伪称成功。此时 SQL 删除与 epoch 提升已持久化，旧缓存可凭 epoch/版本隔离；重试 `forgetPersona` 幂等（删除计数为 0、tombstones 主键不冲突、epoch 继续递增）。
- 密钥销毁/内存缓存失效不是 SQLite 可回滚操作，本包不声称跨资源 ACID；执行顺序固定为：提交 SQL → checkpoint → 销毁密钥 → 同步失效派生索引。
- 重复调用每次成功都会递增 epoch；没有后台定时遗忘任务。

## 3. 派生索引失效

`derivedIndexes` 是同步失效端口。测试使用真实实例验证：
- `memory-graph.createVolatileVectorIndexCache()` 的 `invalidatePersona` 后 `get(personaId) === null`；
- 临时词法索引会话通过回调关闭后 `closed === true`；
- SQLite `activation_states` 由事务内删除保证清空。
当前 Daemon 读路径不长期持有向量/词法/activation engine 实例，故 Daemon 装配未注入额外钩子；后续若持有缓存，必须通过该端口注册。

## 4. 未实现 / 待裁决（防误读）

- **睡眠巩固事务未实现**：任务书草稿仅给“巩固/衰退/重构”范围，未给算法、参数、输入输出、调度接口与验收断言；按报告 R1 与方案稿 §4.3/§7-X5，**行为规格未冻结前不实现空壳**、不宣称“睡眠巩固已落地”。规格冻结后需另行实现/验收。
- **生产密钥托管未交付**：密钥仍为注入式进程内存 `KeyProvider`（K-A）；进程重启/备份恢复后旧密钥不存在（失败关闭）。生产密钥文件、包裹、轮换、备份隔离不在 E7 扩围。
- **金丝雀测试口径**：明文金丝雀本就不应写入密文库；测试同时验证：写入后库+WAL 扫描=0、删除后行/密钥不可用、`-wal` 大小=0、遗忘后备份恢复扫描=0 且行不存在/不可读。扫描=0 不能单独证明行删除，故与行/密钥断言合并。
- **不涉及**：梦境本体/P7、编织渲染/P5、P4 联想、Archive/Action/P8、E8 适配器集成。

## 5. 真实测试

- `test/memory-dynamics.test.ts`（真实 SQLite + 真 AEAD/KeyProvider + 真实 volatile vector cache/lexical session）：
  - 单事务删除节点/片段/边 + 清 activation_states + 墓碑 + epoch/version 递增 + 提交后 checkpoint（`-wal` 大小=0）+ subjective 密钥失效 + factual/其它 persona 不受影响 + 派生索引失效 + 重复遗忘幂等；
  - **命门备份恢复证据**：遗忘前先 checkpoint 并留存含密文 BLOB 的备份；遗忘销毁密钥后恢复该遗忘前备份，断言密文行仍存在、旧密钥报 `memory_key_invalidated`、空 provider 报 `memory_key_not_found`、明文/金丝雀不可得；另覆盖“删除已提交但 checkpoint 前崩溃”残留：主库仍含密文页、进程崩溃丢钥后仍不可解；
  - 遗忘后备份恢复：行仍删除、墓碑仍在、扫描=0；
  - 固定参数/缺 persona 错误；
  - `replaceNodeContent`：metadata 不 bump；内容替换 1→2、旧 key 失效、错误 fence 不落写。
- `apps/soul-daemon/test/e7-memory-forget.test.ts`：真实 store；管理 Bearer 鉴权/无豁免、body 校验、404 映射、成功响应与 DB 状态、响应无金丝雀/密钥。
- `tools/consumer-check`：按包名导入并跑真实 SQLite 遗忘/墓碑/epoch/checkpoint/金丝雀冒烟。
