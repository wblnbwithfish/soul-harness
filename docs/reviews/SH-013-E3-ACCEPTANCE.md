# SH-013 E3 — 记忆图加解密能力验收记录

日期：2026-12-21
批次：SH-013 E3（memory-graph）
基线：Gitee `main` `88fded5782647ba21e49116373e7086fa616d0b3`（post-E2，PR #26 合并后）
交付分支：`feature/sh013-e3-memory-graph`，PR `#29`
交付 tip：`0a1e076130e312c3f28baa3b8d8db61db33974a1`（`f32e13a` → `0c008c1` → `0a1e076`）
验收记录提交：`81cec6141d123ad9c7fa8f0245cb5d8da9401ebf`（本文件；经 docs PR 入库）
性质：验收记录；**Owner 已签署（PASS，2026-12-21）**。本记录不修改业务代码、contracts、migration 或 ADR；验收结论按 Owner 2026-12-21 的书面指示落盘。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **PR `#29` 已合并**（merged `2026-12-21T19:03:13+08:00`，代码 tip `0a1e076`）；本验收记录由后续 docs PR 入库（提交 `81cec61`） | Gitee PR `#29` 与分支提交 |
| 独立审查 | **修正项通过倾向**：F1/F2/F6/F7/I4 已证实修复；F3 文档面已对齐冻结基线；F4/F5/F8/I2 待 Owner 裁定 | 独立审查记录与 PR 说明 |
| Owner 签署 | **已签署（PASS，2026-12-21）** | 下方 §8 签署表 |

说明：审查方为源码级静态审查，**未独立复跑** `pnpm run check`；§5 中的测试与金丝雀数据为实施方本地/干净克隆证据，不冒充独立复跑证据。最终裁决由 Owner 作出。

## 2. 范围与边界

包含（E3 任务书 D1–D9）：

- 新增 `@soul-harness/memory-graph`（零第三方运行时依赖，仅 `node:crypto`＋contracts＋persistence）：AEAD 原语、内存注入式 `KeyProvider`、节点/片段/边加解密服务、一次性明文句柄 `EphemeralText`、临时词法索引会话（方案 A）、向量索引接口占位、来源分组/因果根一致性校验、片段级遗忘结构原语、固定错误模型、README 与 7 个测试文件；
- Owner R1 安全要求：`EphemeralText` 明文 Buffer `#private` 不可枚举；`JSON.stringify`/`util.inspect`/模板字符串/`Object.keys` 均不泄露金丝雀；
- AAD 强制绑定 `domain/personaId/entity/entityId/field`；生产 nonce 默认 `crypto.randomBytes(12)`，注入 `randomBytes` 仅限测试确定性；
- D8 经核准扩展：`packages/runtime` 新增 `mem/edg/frg` 分配器（`allocateMemoryNodeId` / `allocateMemoryEdgeId` / `allocateMemoryFragmentId`）及测试/README；
- `tools/consumer-check` 按包名消费验证与负例；根 `package.json`/`pnpm-lock.yaml` 仅增加 workspace 自引用供 consumer-check 解析；
- 零新 migration（仍为 0001–0009）；`sqlite_master` 无 `memory_fts*`/虚拟表；无 Daemon 接线、无 adapter-sdk/contracts 变更。

不包含（防扩围）：

- 认知/闸门/模式切换（E4）、提交器/幂等/编码管线（E5）、activation 数值引擎/只读记忆 API 路由（E6）、遗忘事务/墓碑/epoch 提升/`wal_checkpoint` 编排/金丝雀恢复全流程（E7）、适配器集成/隐私过滤/刻意检索（E8）；
- 文件主密钥（0600/ACL）、密钥包裹/轮换/备份隔离/销毁状态机（E7/Daemon）；
- 常驻 FTS/向量表（方案 A 冻结）；contracts 扩展；apps/** 改动。

## 3. 代码与审查

| 批次 | 内容 | PR | 合并 | 独立审查 |
|---|---|---|---|---|
| SH-013 E3 | memory-graph 加解密/密钥/索引抽象/来源分组/片段遗忘原语 + D8 runtime 分配器 | `#29` | 已合并（`2026-12-21T19:03:13+08:00`，代码 tip `0a1e076`） | 一轮源码级静态审查＋修正复审；F1/F2/F6/F7/I4 已证实修复，F3 文档面已对齐；倾向“修正项通过”；未独立复跑 |

修正记录：

- `0c008c1`：修复审查 F1（`decrypt()` 不再清零调用方 blob 的 nonce，补同 blob 二次解密回归）、F2（成功路径零化中间明文分片）、F6（新增 `memory_storage_failed` 区分存储失败）、F7（索引构建失败清理临时词表）、I4（非法 `emotionJson` 跨层负例）及 README/注释修正。
- `0a1e076`：F3 测试注释措辞同步为 DATA-MODEL §6 的“节点内容/索引代际”（Persona `epoch` 才是遗忘代际）。

## 4. 验收项核对（任务书 §8 / D1–D9）

| 项 | 结论 | 证据 |
|---|---|---|
| D1 包骨架/单一入口/零第三方依赖 | PASS | `packages/memory-graph/package.json`：依赖仅 contracts/persistence；`exports` 仅 `"."`；consumer-check 负例验证内部符号不泄露 |
| D2 AEAD 原语 | PASS | AES-256-GCM，`0x01 \|\| nonce(12) \|\| ciphertext \|\| tag(16)`；同明文两次密文不同；篡改/截断/错钥/错 AAD 统一 `memory_decrypt_failed`；F1/F2 已修复 |
| D3 KeyProvider | PASS | 仅 `subjective`/`factual`；无 Archive 域；纯内存注入，不读文件/env/不写盘/不进日志；三元组作用域；`invalidate` 零化＋墓碑；`destroyAll`；跨 persona 拒绝 |
| D4 加解密服务 | PASS | 节点/片段写加密落密文+指针；读重建 AAD 解密返回 `EphemeralText`；每次读重新解密无明文缓存；边无密文列；`updateNode` 替换正文不自动 bump `contentEpoch`（见 §6 OPEN 项） |
| D5 索引抽象（方案 A） | PASS | 临时词法会话进程内存构建、关闭清空、预算上限、无 FTS/虚拟表；向量仅接口占位；F7 清理已补 |
| D6 来源分组一致性 | PASS | `sourceGroup`/`originGroup` 按 `MEMORY_GROUP_ID_PATTERN` 校验；`causalRootId` 必须 `mem_` 且同 persona；边端点同 persona 存在 |
| D7 片段级遗忘原语 | PASS | `forgetFragment`/`forgetNodeFragments` 删除行＋`invalidate` 联动；其余片段/节点 payload 不受影响；无 epoch/墓碑/检查点（归 E7） |
| D8 ID 分配器 | PASS | runtime 新增 `mem`/`edg`/`frg` 与命名分配器；样本测试每前缀 10000＋同毫秒突发 |
| D9 README/consumer-check | PASS | README 能力边界与状态诚实；consumer-check 包名导入＋类型负例＋真实 SQLite 冒烟（AEAD/篡改/invalidate/无 FTS/零新迁移/金丝雀/子路径拒绝） |
| 密文落盘金丝雀 | PASS | 标记 `SH013_E3_CANARY_9f3a7c1e5b2d_明文标记_7f2e4a`；扫描 `soul.db`、`soul.db-wal`、`soul.db-shm`（关闭前后）命中 **0**；BLOB 列原始字节无标记；错误消息/console 命中 0；读回含标记证明非数据丢失 |
| R1 序列化防护 | PASS | 明文 Buffer 为 `#private` 字段；`JSON.stringify`、`util.inspect`（含 showHidden）、模板字符串、`String`、`Object.keys`、`JSON.stringify(read)` 均不含金丝雀 |
| 零新 migration / E2 不回归 | PASS | 迁移仍为 0001–0009；无新增 `migrations/*.sql`；E2 仓储/事务/指针行为未改；runtime 分配器测试通过 |

## 5. 验证与证据（如实记录）

- 实施方本地 `pnpm run check`：exit 0；`Test Files 123 passed (123)`、`Tests 1467 passed | 9 skipped (1476)`；build 与 `consumer-check ok`（32 schemas，含 memory-graph E2E）。
- 干净克隆验证（提交物 `0c008c1`，`git -c core.autocrlf=false clone`，`pnpm install --frozen-lockfile --offline` 成功）：
  - 默认并发 `pnpm run check` 曾三次命中既有 5s 测试超时/`EADDRINUSE`（落在 persistence/runtime/soul-daemon 既有测试，非本批新增或修改文件；归入既有 flake-hygiene 项跟踪）；
  - `pnpm exec vitest run --maxWorkers=2` 全量 **exit 0：123 files / 1467 passed / 9 skipped**；`pnpm run build` 与 `pnpm run check:consumer` 通过。
- `0a1e076` 相对 `0c008c1` 仅改 `packages/memory-graph/test/memory-graph-service.test.ts` 注释；`@soul-harness/memory-graph` check 7 files / 57 tests passed。
- 金丝雀扫描（clean build 实测）：标记 `SH013_E3_CANARY_9f3a7c1e5b2d_明文标记_7f2e4a`；关闭前 `soul.db=0`、`soul.db-shm=0`、`soul.db-wal=0`，关闭后 `soul.db=0`，`totalHits=0`；`payload_enc`/`contentEnc` 原始字节命中 -1；`roundTrip=true`。
- **独立审查方未独立复跑**；以上为实现方报告。审查方确认了源码级 F1/F2/F6/F7/I4 修复与 F3 文档对齐。

## 6. 保留项与 OPEN 项

| 项 | 状态与处置 |
|---|---|
| **OPEN-SH013-E3-01**：正文替换时 `contentEpoch` bump 义务 | **OPEN**；最迟决策阶段：**E5 任务书冻结**。按 DATA-MODEL §6，`content_epoch` 是节点内容/索引代际（Persona `epoch` 为遗忘代际）；E3 按 Owner R1 指令不自动 bump，显式变更经 `expectedContentEpoch` 栅栏 +1。E5 提交器须在正文替换且派生索引需重算时携带 bump 并测试；若项目决定改为遗忘-only，须走 DATA-MODEL 修订 + Owner 裁决。登记文本已起草于本地方案稿 `docs/SH-013-E3-PLAN.md` §14，入库待 Owner 确认。 |
| F4：`randomBytes` 注入公开面 | 保留；当前仅测试确定性注入，生产默认 `crypto.randomBytes(12)`；是否收紧为测试子路径/内部符号待 Owner 后续裁定。 |
| F5：>500 片段/节点索引单页上限 | 保留并已在 README §4.5 披露；分页需 E2 扩展，待 Owner/E2 后续安排。 |
| F8：跨 persona 指针存在性 oracle | 保留；当前仅进程内可信调用；E6 暴露 API 前评估是否统一为 `memory_key_not_found`。 |
| I2：E2 计划提及的密钥文件管理 | E3 仅内存注入 `KeyProvider`；文件主密钥/包裹/轮换/备份隔离/销毁状态机由 E7/Daemon 接管，待 E7 任务书确认。 |
| `deleteNode` / `deleteEdge` | 明确为 E2 结构删除（不级联、不销毁密钥），**不得用作遗忘路径**；遗忘属 E7。 |
| `forgetNodeFragments` 多步序列 | 非单一跨仓事务；完整事务/恢复/检查点/epoch 提升/墓碑/金丝雀恢复归 E7。 |
| 干净克隆默认并发 flake | 归入既有 flake-hygiene 项跟踪；独立复跑采用 CI 等价配置。 |

以上保留项不阻塞 E3“记忆图加解密能力已落地”的本批验收；其裁决/承接按表中阶段归属后续 Owner 决策或任务书。

## 7. 状态声明

- 本记录仅验收 **SH-013 E3 记忆图加解密能力**；不表示“记忆功能/遗忘/闸门已完成”。
- 未改变运行时行为（无 Daemon 接线）；runtime 仅新增 D8 分配器。
- 本记录不代签、不修改审查方结论；Owner 签署以 §8 为准。

## 8. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-21 | Owner 书面指示；本记录如实落盘 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-21 的书面指示落盘；审查方与实施方未自行作出验收决定。**
