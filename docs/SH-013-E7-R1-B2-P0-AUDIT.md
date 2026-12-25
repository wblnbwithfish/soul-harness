# SH-013 E7.R1-B2-P0 — 存量共享 keyPointer 只读审计报告

- 审计结论：**NOT_VERIFIED（真实存量数据未验证）**
- 审计对象基线：main `340fe9043db71e7d475e52471060930901c54d12`
- 审计执行时间：2026-12-25（Asia/Shanghai）
- 执行方式：纯只读（git 只读检索 + node:sqlite `readOnly` 打开 + SQL 只读统计），未修改任何源码、测试、Migration、Schema、配置或文档；未创建分支、commit 或 PR。
- 审计工具环境：Node v24.14.1（内置 `node:sqlite`，`{ readOnly: true }` 打开），审计脚本存放于系统临时目录，未入库。

---

## 1. 审计基线及完整 SHA

| 项 | 值 | 核验方式 |
|---|---|---|
| 远端 main（github remote） | `340fe9043db71e7d475e52471060930901c54d12` | `git fetch github main` + `git rev-parse github/main`，与任务书一致 |
| 合并 commit | `340fe90` = "Merge pull request #3 from wblnbwithfish/impl/sh013-r1-b1-key-ledger" | `git log --oneline -3 340fe90` |
| PR #3 head | `9ea121dd871a991d876424e17cf3c54e054d2b33` | 与任务书一致 |
| 树内容一致性 | `git diff --stat 340fe90 9ea121d` 输出为空 → 合并后 main 树与 PR head 树完全一致 | 允许直接在当前工作区（分支 `impl/sh013-r1-b1-key-ledger`，HEAD `9ea121d`）做代码只读审计 |
| 工作区状态 | 仅 3 个既有 untracked：`docs/SH-013-E3-PLAN.md`、`docs/adr/ADR-MEM-CONSOLIDATION-002.md`、`soul-harness-backup.bundle` | `git status --porcelain=v1` |

## 2. 审计使用的数据库 / 环境范围

对以下位置做了全量搜索（`F:\6` 递归约 2.2 万项、`C:\Users\Administrator\AppData\Roaming` 与 `...\Local` 各约 2 万项，排除 `node_modules/.git/dist` 等），共定位 **35 个候选 SQLite 库**，全部以只读方式完成审计：

### 2.1 工作区内的库（2 个）

| 库 | 迁移版本 | 内容规模 | 分类 |
|---|---|---|---|
| `_scratch/n22data-3caa49/soul.db` | 0001–0009 | personas=0，memory_nodes=0，memory_fragments=0，factual_records=0 | Node 22 测试 scratch，无任何存量内容 |
| `_backup/legacy-soul-2026-11-15/memory-tree/memory.db` | 无 SH-013 schema | 表为 dream_notes/dream_runs/episodes/links/messages/world_cursor 等前 SH-013 旧记忆树；**不存在** memory_nodes/memory_fragments/factual_records/memory_key_ledger，无任何密钥引用列 | 2026-11-15 旧架构备份，pointer 审计范围外 |

### 2.2 `%TEMP%` 下的测试残留库（32 个）

- `sh-daemon-*`、`sh-persist-*`、`sh-ready*`、`sh-recover-*`、`sh-r1a-restart-*`、`sh-ws-grace-start-*`：全部为测试套件一次性临时库，personas≤1，memory_nodes/memory_fragments/factual_records 均为 0。
- `sh-memread-*`（7 个）：唯一含加密内容行的库，每个库 personas=2、memory_nodes=4、memory_fragments=2（keyed=2）、ledger=2（active），详见 §6。
- `Soul Portable Test 476dda/data/soul.db`：迁移 0001–0009，personas=2，memory_nodes/memory_fragments/factual_records=0。

### 2.3 明确排除项及原因

- `soul-harness-backup.bundle`：首行为 `# v2 git bundle`，是 Git 仓库历史备份，**不是数据库**。
- `%TEMP%` 之外的系统库（Thunderbird/QQNT/浏览器缓存等）：与本项目无关，未纳入。

> **关键事实：本环境中不存在任何生产/真实使用的 soul 实例数据库。** 所有可访问库均为 scratch、测试套件残留或旧架构备份。因此真实生产存量数据未验证，这是结论为 NOT_VERIFIED 的直接依据。

## 3. Schema 与代码检查范围

### 3.1 真实数据模型（自 schema 确认，非字段名推断）

| 表 | 密钥引用列 | 明文/密文列 | schema 约束 | 出处 |
|---|---|---|---|---|
| `memory_nodes` | `key_id`（subjective pointer） | `payload_enc BLOB` | 0014 新增 `ux_nodes_persona_key (persona_id, key_id) WHERE key_id IS NOT NULL` partial unique | `packages/persistence/migrations/0008_memory_graph.sql` L6-28、`0014_memory_key_ledger.sql` L91-92 |
| `memory_fragments` | `key_id`（subjective pointer） | `content_enc BLOB` | 同上 `ux_fragments_persona_key` | 0008 L31-41、0014 L93-94 |
| `factual_records` | `enc_key_id`（factual pointer） | `content_enc BLOB NOT NULL` | **无任何 (persona_id, enc_key_id) 唯一约束** | `0009_factual_records.sql` L7-20 |
| `memory_key_ledger` | `key_pointer`，CHECK `domain IN ('subjective')` | 不存密钥材料/密文 | `ux_ledger_persona_pointer (persona_id, domain, key_pointer)` 唯一；七状态 CHECK；无 DELETE 入口 | 0014 L1-69；`memory-key-ledger.ts` `MEMORY_KEY_LEDGER_DELETE_ENTRY = null` |

Pointer 格式契约：`^(subjective|factual):[A-Za-z0-9._:-]{8,120}$`，域前缀强制（[pointer.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/keys/pointer.ts) L14-54）。

### 3.2 代码路径检查清单（创建 / 复用 / 恢复 / 查询 / 回填）

**A. pointer 创建路径（src，非测试）**

1. **E5 批量写入（当前唯一生产写入路径）**：[submitter.ts](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/submitter.ts) L437-465 — 每个 `draft.text` fragment 生成 `subjective:frg.${fragmentId}`（L443），fragmentId 由 `allocateWithRetry` + `allocateMemoryFragmentId` 按库内占用重试分配（L416-424），碰撞按 IDENTITY-PROTOCOL 重试；先 `memoryKeyLedger.stage`（L451）再 `keyProvider.injectKey`（L457）再加密。E5 节点 payload 恒为 null（无 node 级 key）。
2. **memory-graph Service**：[memory-graph-service.ts](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts) — `createNode` L614-628、`updateNode` L754-774（仅 `existing.keyId !== payload.keyPointer` 时 stage）、`replaceNodeContent` L893-910：pointer **全部由调用方提供**，经 `assertSubjectiveKeyPointer`（validators.ts L143-146）校验后 `stageKeyReservation`（L433-453）注册 staged；若 pointer 已被任何 ledger 行占用 → `key_pointer_occupied` → 映射 `memory_key_already_owned`（L439-445）。Service 自身**不生成** pointer。
3. **仓储层直接写入**：[memory-nodes.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-nodes.ts) `insert` L351-414 / `updateCas` L458-522、[memory-fragments.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-fragments.ts) `insert` L95-139 — keyed 行强制要求 `keyReservationOwner` 并在同一 `BEGIN IMMEDIATE` 事务内 `activateStagedKeyInTx`，即**绕过 Service 的直写仍被强制先经 ledger stage**，否则插入失败。
4. **factual 域**：[factual-record-service.ts](file:///f:/6/Soul_Harness_2.0/packages/factual-record/src/service/factual-record-service.ts) L365 `encKeyId: keyPointer`、L458 `isKeyPointerFor('factual', ...)` — pointer 由调用方提供并要求已注入 KeyProvider；Service 无占用检查；ledger CHECK 限定 `domain='subjective'`，**factual 域不在 ledger 管辖内，且 factual_records 无 DB 级唯一约束**。当前生产未接入真实密钥（E4 模式②生产不可用），可访问库 factual_records 全部为 0。

**B. 复用 / 独占语义**

- 跨行共享（同 Persona+domain）由三层拦截：① ledger `stage` INSERT 命中 `ux_ledger_persona_pointer` 唯一冲突 → `key_pointer_occupied`（memory-key-ledger.ts L504-537，对**任意已存在状态行**（含 destroyed/abandoned）均不可再注册，pointer 永久不可重用）；② `ux_nodes_persona_key` / `ux_fragments_persona_key` partial unique；③ E5 批写单事务内先激活全部 staged key 再插入，失败整批回滚（memory-encode-batches.ts L256-422）。
- 同行复用自身 pointer：`updateNode`（L771 `existing.keyId === payload.keyPointer` 时不重新 stage）与 `replaceNodeContent`（L902 同）允许——单行复用自身 pointer 不构成跨行共享。
- 跨表共享（node 与 fragment 同 pointer）：表级唯一索引互不覆盖，依赖 ledger 唯一性拦截（两行都想 active 同一 pointer 时第二次 `activateStagedKeyInTx` 失败）；0014 迁移前审计 `crossTableDuplicateKeys` 对存量 fail-closed。
- 跨 Persona 同 pointer 字符串：KeyProvider 复合键 `(personaId, domain, keyPointer)`（[key-provider.ts](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts) L102-108、L158/L183 `findForeignPointer` 隔离守卫），ledger/内容表唯一索引均按 persona 作用域，**属 OD-17 合法隔离命名空间，非异常**。

**C. 恢复 / 查询 / 回填路径**

- 解密读取：`resolveKey` 按复合键解析，persona 隔离 fail-closed。
- 导入/回填：**唯一**入口是 0014 迁移 legacy 回填（0014 L96-152：逐 keyed 内容行插 ledger active 行），且前置 `auditLegacyMemoryKeys` 只读审计（[memory-key-audit.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-key-audit.ts) L91-193：同表重复/跨表重复/非法指针/孤儿 persona/可选 Provider probe），任一 pending migration 前执行，发现异常抛 `migration_legacy_key_audit_failed` 整体回滚（[migrator.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/migrations/migrator.ts) L173-199）。除此之外代码中**不存在**任何会写入 key_id/enc_key_id 的导入、恢复或修正路径。
- 备份恢复为文件级整库替换（OS 层），不经过代码改写 pointer，共享状态与备份时点一致。

### 3.3 测试 / fixture 数据检查

- 测试 fixture 全部使用互异常量 pointer（如 `subjective:key-00000001..06`），未发现任何 fixture 将同一 pointer 注入两个内容行。
- 存在**反向证明**：[forgetting.test.ts](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/test/forgetting.test.ts) L204-228 "rejects reusing a key pointer for a second fragment (ledger ownership)" — 复用 pointer 被拒绝；[r1b1-key-ledger.test.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/test/r1b1-key-ledger.test.ts) L131+ 覆盖 stage 占用/租约/CAS；[r1b1-key-ledger-migration.test.ts](file:///f:/6/Soul_Harness_2.0/packages/persistence/test/r1b1-key-ledger-migration.test.ts) L183-380 覆盖同表/跨表重复审计 fail-closed。

## 4. 检查方法及统计口径

- 方法：① 全盘文件搜索定位候选库；② `node:sqlite { readOnly: true }` 打开（本次 35 库全部直接只读打开成功，无一经副本）；③ `sqlite_master` 枚举表与迁移版本；④ 对每库执行统一 SQL 统计（见 §5/§6 各查询口径）。
- 统计口径：
  - "共享 pointer"：`(persona_id, key_id)` 分组 count>1（同 Persona 共享）；跨表 join（同 Persona 同 pointer 命中两表）；`key_id` 分组 `count(distinct persona_id)>1`（跨 Persona 同字符串，仅统计、按 OD-17 不判为异常）；factual_records 以 `enc_key_id` 同口径。
  - "配对异常"：`(key_id IS NULL) <> (payload_enc/content_enc IS NULL)` 行数。
  - "ledger orphan"：ledger 行 owner 指向的内容行不存在**或**内容行当前 key_id ≠ ledger pointer。
  - "missing ledger"：内容行有 key_id 但对应 `(persona_id, 'subjective', key_id)` 无 ledger 行。
  - "owner mismatch / 状态异常"：内容行与 ledger 行 join 后 `state<>'active'` 或 `owner_kind`/`owner_id` 与实际表不符。
- 敏感信息控制：仅输出计数、ID、pointer 字符串（opaque token，非密钥材料）；未读取、未输出任何密文或明文；Provider probe 未启用（只读审计不触碰 KeyProvider）。

## 5. 各类 pointer 共享情况（可访问库实测）

| 类别 | 结果 |
|---|---|
| 同 Persona 多行共享 pointer（nodes / fragments / factual） | 0 例（全部 35 库） |
| 跨表共享（node ↔ fragment 同 Persona 同 pointer） | 0 例 |
| 跨 Persona 同 pointer 字符串 | 0 例（含 ledger 表） |
| 配对异常（有密文无 key / 有 key 无密文） | 0 例 |
| factual_records | 全部 35 库均无 factual_records 行（E4 生产未接入），无可审计存量 |
| ledger `dup_pointer_same_persona` | 0 例（唯一索引存在下应不可能，仅复核） |

含数据的 7 个 `sh-memread-*` 库均表现为：memory_nodes=4（keyed=0，E5 节点 payload 恒 null）、memory_fragments=2（keyed=2，pointer 形如 `subjective:frg.<fragmentId>`）、ledger active=2，行↔ledger 一一对应。

## 6. orphan / missing / owner mismatch / 状态异常统计（可访问库实测）

| 检查项 | 结果 |
|---|---|
| `ledger_orphan_no_content_row` | 0 |
| `ledger_stale_active_no_content_row` | 0 |
| `content_row_missing_ledger` | 0 |
| `content_row_ledger_state_anomaly`（owner mismatch / 非 active） | 0 |
| ledger 状态分布 | 仅 `active: 2`（×7 库），无 staged/abandoned/reclaiming/pending_destroy/destroying/destroyed 残留 |

## 7. 无法检查的范围和原因

1. **生产/真实使用数据库：完全缺失。** 环境中不存在任何 `SOUL_DATA_DIR` 指向的真实实例或生产备份（唯一 bundle 是 Git 历史备份）。因此"真实存量数据未验证"，**不得以本报告测试库结果冒充生产存量审计**。
2. **未来 0014 迁移时的存量库：尚未出现。** 可访问库中无"迁移版本 <0014 且含 keyed 内容行"的库（scratch 库虽在 0009，但内容为空）；legacy 回填与 fail-closed 审计路径仅能以测试证明（§3.3），未在真实旧库上执行。
3. **factual 域存量：不存在。** 无任何 factual_records 行，E4 生产密钥尚未接入（E7 阶段提供），factual pointer 粒度暂无存量可核。
4. **Worker/异步销毁路径：未运行。** Daemon 未装配 key destruction/aftercare worker（`daemon.ts` L943-989 组装处未实例化 worker），不存在由 worker 产生的存量状态。

## 8. 发现问题的逐项清单（代码级观察，非数据异常；不迁移、不修改，供 Owner/后续 B2 参考）

| # | 级别 | 事实 | 证据位置 | 说明 |
|---|---|---|---|---|
| F1 | 观察 | memory-graph Service 不生成 pointer，接受调用方 pointer；跨行独占完全依赖 ledger stage 占用 + partial unique 索引 | memory-graph-service.ts L614/L754/L893；memory-key-ledger.ts L504-537 | OD-9=A 落地时建议在新写入路径增加"每行独占"显式约束与测试（任务书 §3.3），当前仅占用式间接保证 |
| F2 | 观察 | `updateNode` / `replaceNodeContent` 允许复用该行**自身**既有 pointer（不强制轮换新 key） | memory-graph-service.ts L771/L902 | 单行自复用不构成跨行共享；但 B2 §3.1 要求"替换内容时新内容 key 的建立/激活 + 旧 key 转 pending_destroy"，属 B2 实施需落实项，本批未改 |
| F3 | 已知缺口（B2 范围） | `updateNode`（payload 置空/换 key）、`deleteNode`、`forgetFragment`、`forgetNodeFragments`、`replaceNodeContent` 均不将旧 ledger 行转 `pending_destroy`：内容已删/已换但 ledger 仍 `active`（`markKeyPendingDestroyInTx` 已实现但生产无调用） | memory-graph-service.ts L757-759/L955-959/L1056-1117；memory-key-ledger.ts L366-421 | 属 OD-6=A 统一生命周期事务待实施缺口；可访问库中此类行为 0 例（路径无生产调用方）。**不是共享 pointer，而是 ledger↔内容一致性缺口** |
| F4 | 观察 | `factual_records.enc_key_id` 无 (persona_id, enc_key_id) 唯一约束，Service 无占用检查，ledger 不覆盖 factual 域 | 0009_factual_records.sql L7-20；factual-record-service.ts L365/L458；0014 L4 | OD-9 若同样适用于 factual 域，需后续契约修订明确；当前 factual 生产路径未接入、存量 0 |
| F5 | 观察 | Daemon 生产写入唯一入口为 E5 批写（per-fragment 唯一 pointer + 碰撞重试）；memory-graph 变更 API（createNode/updateNode/replaceNodeContent/deleteNode/forget*）当前无生产调用方 | daemon.ts L952-989/L1244-1254；submitter.ts L416-465 | 当前代码状态下生产路径不可能产生跨行共享 pointer |

## 9. 是否满足进入 B2 实施的前提

- **存量审计结论：NOT_VERIFIED。** 本环境无真实存量数据库，无法对真实存量数据得出 CLEAN 结论；按任务书要求不将 NOT_VERIFIED 写成 CLEAN。
- 可访问范围（35 库，全部只读）：共享 pointer、跨表共享、跨 Persona 共享、配对异常、ledger orphan/missing/owner mismatch/状态异常**均为 0**。
- 代码层证据：当前生产写入路径（E5）pointer 逐行唯一且有碰撞重试；跨行共享被 ledger 占用 + partial unique 索引 + 批写原子性三重拦截，并有测试反向证明。
- **判断：B2-P0 审计的可执行部分已完成且无可访问范围内异常；是否满足 B2 实施开工前提，取决于 Owner 对"真实存量数据未验证"的接受与裁决**（例如：接受"当前无生产部署，故无真实存量"的事实，或指定一个真实存量库位置补验）。按停止条件，本报告提交后立即停止，等待独立审查与 Owner 指令。

## 附录 A：审计查询脚本与执行环境

- 列库脚本：`%TEMP%\sh-b2p0-list.js`；统计脚本：`%TEMP%\sh-b2p0-audit.js`（Node v24.14.1，`node:sqlite` readOnly）。两脚本均未写入仓库，审计原始输出（35 库完整 JSON）留存于 Trae 命令执行日志。
- 全程未执行任何写事务、迁移、`PRAGMA` 写操作或 KeyProvider probe；所有库 `openedReadOnly: true`。
