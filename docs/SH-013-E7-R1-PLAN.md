# SH-013 E7.R1 — Memory Dynamics 安全加固实施计划（R9 修订稿）

> 状态：**实施计划稿 R9（R1-A 合并后与 main 实际状态对齐；R1-B1/B2/C 尚未开始）**。本文件描述计划与已落地状态：R1-A 已实现、独立审查通过并合并；R1-B1、R1-B2、R1-C 未获授权、未开始，更不代表 P3 D1 生产级密钥工作已完成。
>
> 结论标签约定：
> - **【代码事实】**：已在当前 HEAD 代码/迁移/测试中核对确认。
> - **【代码推断】**：基于代码路径推导，尚未做动态复现。
> - **【设计建议】**：本计划建议但未获 Owner 批准的方案。
> - **【待 Owner 裁决】**：必须先决策才能开工的冲突或范围事项。
>
> 本计划不修改 P3/E7 冻结设计，也不把任何候选方向写成已批准方案。
>
> **R1 → R2 修订摘要**（对应独立审查阻断项）：R1-B 拆分为 **R1-B1（密钥所有权与销毁协议）** 与 **R1-B2（内容生命周期接入）**；新增 **keyId 永久不可重用不变量与密钥账本（`memory_key_ledger`）设计**（§5.3）；新增**创建失败孤儿密钥 staged 登记/补偿恢复协议**（§5.3.4）；补全 **outbox→账本任务状态机、并发执行、幂等重试与长期失败暴露**（§5.3.5）；R1-A 改为 **admission 捕获 epoch ＋ 提交事务内二次确认、不一致即拒绝** 的保守方案（§4.3–4.5，OD-2）；明确 `derived_invalidate`/`wal_checkpoint` **不持久化为任务**（§5.3.6）；R1-C 补齐**确定性错误映射与启动对账边界**（§6.2–6.3）；补 **updateNode contentEpoch/缓存一致性审计**（§5b.3）、**deleteNode 遇 fragments 拒绝**（§5b.4）、**factual_records 范围声明**（§8.3）、**P3 §4.3/E3 契约正式修订方案**（§10.4）；修正 A-02 笔误并补 admission 并发测试（§4.7）。
>
> **R2 → R3 修订摘要**（对应独立复审三个阻断项，详见 §13.2）：R1-B1 账本新增 **staged reservation 身份与租约**（`reservation_owner`/`reservation_expires_at`，I-K5）：staged 行只能由登记者本人条件升级，**废除"超龄即回收"**，改为"显式放弃（`abandoned`）或租约过期且保守核查通过才可回收，无法确认一律保留并暴露"（阻断项 1，§5.2/§5.3.1–5.3.4）；销毁租约引入 **fencing token**（`claim_generation` 行级单调递增，销毁侧全部状态写入带 CAS 校验），被取代的旧 worker 写权即刻作废（阻断项 2，§5.3.2/§7.2）；`derived_invalidate`/`wal_checkpoint` 恢复协议重写：区分 **A 类易失缓存**（进程内 Map，重启即消失，无需持久恢复）与 **B 类持久派生索引**（与 forget 同事务写 `memory_forget_aftercare` 持久标记，启动对账续跑），checkpoint 建立持久 pending 标记与明确崩溃恢复路径，**不再依赖"下一次 forget 顺带重试"**（阻断项 3，§5.3.6/§6.3）。另按完善项补充：账本状态 DB CHECK 约束（§5.3.1）、创建路径逐点协议（§5.3.4）、重复遗忘/重试语义（§5.3.8）、账本与 KeyProvider 不一致 fail-closed 与运维暴露（§5.3.9、§6.3）、迁移前只读审计与账本回填规则及异常停止条件（§8.2）、OD-14–OD-16（§10.3）。
>
> **R3 → R4 修订摘要**（对应 R3 独立复审，详见 §13.3）：staged 回收时序修正——**先经条件事务原子取得独占回收权（新增 `reclaiming` 中间态，与 owner 的 `staged → active` 互斥），再执行 invalidate**，废除 R3 "先 invalidate 后 CAS"顺序（该顺序下回收者 invalidate 后 owner 仍可升级成功，内容提交但密钥已销毁）；reclaiming 失败保留可恢复状态并支持重新 claim（generation+1）；补充 owner 存活判定的**持久事实来源**（编码批次持久行状态/操作上下文租约/续租规则）与"核查＋转换同事务"要求（阻断项 1）；I-K6 扩展为**销毁侧全部写入口覆盖证明**（attempt/错误/回退/完成/异常全带本代 CAS）并区分 abandoned 与 staged 回收路径（阻断项 2 补强）；新增 **I-K7 A 类缓存隔离闭环**（失效失败→清条目＋禁用＋读取绕过缓存仅以权威库为准，不依赖重启）（阻断项 3 问题 A）；**运行期与启动对账统一 D3 顺序**（key → derived → checkpoint，修正 R3 §6.3 先 checkpoint 后 derived 的矛盾）（问题 B）；aftercare 补 **claim/`claim_generation` fencing**（清位/删行 CAS 本代，运行期与对账互斥）；账本 CHECK 补齐七状态 owner 字段完整组合（pending_destroy/destroyed owner 字段明确为销毁溯源语义）；§8.2 审计规则可执行化（判定语句＋停止条件）；OD-1–OD-16 状态按复审意见更新（§10.3）。
>
> **R4 → R5 修订摘要**（对应 R4 独立复审四项阻断，详见 §13.4）：**阻断 1**——账本七状态 owner 组合逐一入 DDL CHECK：`owner_kind/owner_id` 与 `claimed_by/claimed_at` 强制成对；staged/abandoned/reclaiming 无内容 owner 的理由显式化（不虚构填充）；reclaiming 保留原登记者溯源；pending_destroy/destroying/destroyed 的销毁责任主体（当前 claim 持有者 → worker 池/对账 → 终态无主体）与生命周期入语义表；状态表/DDL/恢复规则逐项对齐（§5.3.1/§5.3.2）。**阻断 2**——aftercare 完整租约协议（§5.3.11 新增）：首次 claim/过期接管（`claimed_at < now - lease_duration`，崩溃行到期必可接管不永久卡住）/续租（本代＋本人）/清位/删行/失败释放（保留步骤位、退避、阈值告警）**全部写入口携带 generation CAS**；DDL 补 claim 成对/`claim_generation >= 0`/`steps_pending` 枚举约束（§5.3.1）。**阻断 3**——KeyProvider 命名空间定性为 **Persona 隔离（方案 B）**：【代码事实】复合键三元组＋`memory_key_scope_mismatch`＋`invalidate`/`invalidateDomain` persona 前缀作用域（§5.3.10 新增）；唯一索引维持 `(persona_id, domain, key_pointer)`；新增跨 persona 同 pointer 隔离测试证明项；迁移审计删除"跨 persona 即共享"误判（§8.2）；新增 OD-17。**阻断 4**——`staged → active` 激活补 owner 存活校验：同事务内校验租约有效与 owner 资格（**修正 R4 事实错误**：不存在持久批次行，E5 登记与批量写在同一 `submitProposal` 同步链内，存活判定以租约为准）；激活与 reclaiming 同行原子 CAS 竞争；激活失败清理责任与恢复明确；新增 7 项激活竞态测试（§5.3.3/§5.3.4/§5.4）。另完成全局一致性复核清单（§7.4）与 OD-1–OD-17 状态更新（§10.3）。
>
> **R5 → R6 修订摘要**（对应 R5 独立复审三项阻断，详见 §13.5）：**阻断 1（reclaiming → destroyed 终态不可达）**——新增 `destruction_origin` 字段区分两类销毁来源：内容密钥 `'content'`（`active → pending_destroy → destroying → destroyed`，保留内容 owner 溯源）与未绑定密钥 `'orphan'`（`staged/abandoned → reclaiming → destroyed`，不虚构内容 owner，保留原 `reservation_owner` 溯源）；`destroyed` CHECK 按来源分两支；明确终态保留的审计信息、不可重用检查 SQL 与终态记录不清理策略（§5.3.1/§5.3.2/§5.3.3/§7.4）。**阻断 2（staged → active 租约线性化语义）**——激活事务取得 `BEGIN IMMEDIATE` 写锁后，在事务内完成资格与租约检查，**该检查时刻即激活的线性化点**：检查时有效则激活成功（提交前时钟经过过期点不改变结果），检查时已过期则拒绝；激活与 reclaiming 竞争同一账本行仅一方成功；删除"事务期间过期必然拒绝"的旧断言并统一测试（§5.3.2/§5.3.3/§5.4/§7.4）。**阻断 3（aftercare 退避持久化）**——`memory_forget_aftercare` 新增 `next_attempt_at`、`last_error_code`、`last_failed_at`（含 DDL 约束）；首次领取与过期接管统一条件 `(claimed_by IS NULL OR claimed_at < now - lease_duration) AND (next_attempt_at IS NULL OR next_attempt_at <= now)`；失败释放同事务写 attempts/错误码/下一次重试时间并保留步骤位；成功清位不增加失败次数；重启不重置退避状态（§5.3.1/§5.3.11/§6.3/§5.4/§7.4）。另重写 §7.4 为可验证 SQL/约束逐项清单（12 项），更新 OD-5/OD-14/OD-16 状态（§10.3）。
>
> **R6 → R7 修订摘要**（对应 R6 独立复审两项阻断，详见 §13.6）：**R7-1（激活租约时间采样）**——废除 R6「事务入口取 `now` 随事务传入」；改为**取得 `BEGIN IMMEDIATE` 写锁之后、在事务内采样本次资格检查使用的时间**（`withWrite` 回调在写锁内执行，【代码事实】[coordinator.ts L288-L296](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L288-L296)；时钟读取为内存操作非 IO），再在同一事务内完成 owner 资格检查、租约检查与 CAS；时间采样点与线性化点关系明确化（采样在锁后、检查前；线性化点 = 锁内检查完成时刻），激活与回收使用同一规则（各自事务锁后采样、同一时钟源），**禁止使用等待写锁之前取得的旧时间判断租约有效性**（§5.3.2/§5.3.3/§7.2/§7.4）。**R7-2（aftercare 最后一步完成）**——`steps_pending` CHECK 禁止空值：仍有步骤 → `claim_generation + claimed_by` CAS 更新为非空剩余步骤；**最后一步 → 同一事务内直接 `claim_generation + claimed_by` CAS `DELETE` 任务行，禁止先 UPDATE 为空集合再 DELETE**；删除 0 行即 CAS 失败安全放弃；删除事务失败回滚后行原样保留可安全重试；旧 generation 不能删除新 worker 的任务（§5.3.1/§5.3.11/§5.4/§7.4）。另补充锁等待期间租约过期、最后一步并发完成/真实 SQLite CHECK 测试，更新 OD-5/OD-14/OD-16 为「R7 已关闭 R6 复审阻断、待独立复审」。
>
> **R7 → R8 修订摘要**（对应 R7 独立审查意见，详见 §13.7）：**修改一（时间采样顺序与线性化点统一）**——R7 写「取锁后先采样 `now` 再读账本/做资格检查，线性化点=检查完成时刻」，两者口径不一致；R8 统一为严格顺序：**取写锁 → 锁内读取账本记录 → 完成全部非时间资格检查（记录存在/状态/`reservation_owner`/其余非时间条件）→ 立即调用注入同步时钟取得唯一 `now` → 用该 `now` 判租约（`>= now` 允许、`< now` 拒绝）→ 用同一 `now` 执行 CAS → 同事务提交**；**线性化点 = 持写锁且完成全部非时间资格检查后取得 `now` 的时刻**（不再表述为"检查完成时"或"CAS 成功时"）；禁止锁前/读前/资格检查前采样、禁止租约判断与 CAS 之间重新采样、禁止多时间值混用、禁止采样后插入 IO/异步/等待；补充时钟函数契约与验收测试 **T-R8-1 至 T-R8-4**（§5.3.3/§5.3.2/§5.4/§7.2/§7.4）。**修改二**——§7.4 第 11 项由「与 R6 修订一致」更新为与 R8 当前状态一致并引用 R7/R8 修订记录（§13.6/§13.7）；保留 §13.5 等 R6 历史章节不改（§7.4）。OD-5/OD-14/OD-16 更新为「R8 已关闭 R7 复审阻断、待独立复审」（§10.3）；R7 的 aftercare 最后一步直接 CAS DELETE 协议保持原样未改。
>
> **R8 → R9 修订摘要**（R1-A 合并后计划对齐，详见 §13.8）：**仅状态对齐，不改动 R8 已审查通过的账本状态机、租约、fencing、aftercare 协议与技术方案**。当前 main 基线更新为 `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`（PR #1 合并提交，最终 head `c587a45d541a712e93befe21eff24d914c312d6a`，base `66b9791023be6479dfae76e564fbc36834ae6919`）；R1-A 已实现、独立审查通过并合并，Migration 0013 已进入 main（§1.3、§8.1）；A-01–A-17 验收结论与 A-17 Worker 测试边界、Studio E2E M2 既有失败如实记录（§1.3）；OD-1/OD-2 记录 R1-A 按批准原则实施并合并（不扩大为整个 R1 完成）、OD-5/OD-14/OD-16/OD-17 仍须 Owner 正式批准、OD-15 保留既有原则批准（§10.3）；新增 **R1-B1 开工门槛**（须先获 Owner 明确批准 OD-5/OD-14/OD-16/OD-17，§10.3.1）；R1-B1/B2/C 均未开始；R8 全部历史修订记录与旧基线事实原样保留。
---

## 0. 计划摘要

E7 代码已在 `main` 合并，但完整审查确认其安全目标尚未闭合：Event 重放可复活已遗忘内容（S1）、共享 `keyId` 可被局部替换/删除误销毁且旧钥销毁缺少可靠失败恢复（S2）、`forgetPersona` 提交后处理存在失败短路（S3）。E7.R1 不重写 E7，而是按四个可独立审查批次补齐安全不变量：

| 批次 | 目标 | 新增 Migration（候选） | 前置依赖 |
| :--- | :--- | :--- | :--- |
| **R1-A** | Event 遗忘代际绑定（admission 捕获 epoch ＋ 提交事务二次确认） | `0013`：`events.accepted_epoch` | 无（可最先独立实施） |
| **R1-B1** | 密钥所有权与销毁协议落地：账本表（reservation 租约/存活判定/reclaiming 独占回收权/claim fencing/七状态 owner 约束/`destruction_origin` 双销毁来源）、keyId 不可重用、唯一约束（persona 作用域，§5.3.10）、staged 登记与 reclaiming 回收（含激活锁内线性化与 owner 存活校验）、状态机、aftercare 完整租约与持久退避协议、失败运维、旧数据审计 | `0014`：`memory_key_ledger` ＋ `memory_forget_aftercare` ＋ 两表 partial unique index | 依赖 R1-A 占用 0013 编号；代码无硬依赖 |
| **R1-B2** | 内容生命周期接入：replace / forget / update / delete / 直接仓储写入 / E5 全部接入账本与校验；契约收紧 | 无新表；如审计后需要另行 Owner 裁决 | **依赖 R1-B1 落地并验收** |
| **R1-C** | 遗忘后处理与故障恢复（D3 语义） | 无新表（复用 0014；如需独立另裁决） | 依赖 R1-B1 账本与销毁任务模型 |

推荐顺序：**R1-A → R1-B1 →（复审关口）→ R1-B2 → R1-C**。R1-B1 完成后必须经独立审查确认销毁协议成立，才允许 R1-B2 开工；每批独立提交、独立审查、独立验收；单批通过不代表整个 E7.R1 完成，更不代表生产级真实遗忘完成。

**实施状态（R9 更新）**：**R1-A 已完成**（实现、独立审查修正、验收通过并合并 main `d48367a`；Migration `0013` 已进入 main）；**R1-B1、R1-B2、R1-C 均尚未开始**（无分支、无 commit、无迁移、无实施授权）。`0014` 仍为 R1-B1 候选编号，已核对与当前迁移序列 `0001`–`0013` 无冲突（§8.1）。

---

## 1. 基线与现状核对

### 1.1 开工基线（R3 修订时再次核对）

| 项目 | 本次核对结果 |
| :--- | :--- |
| 当前分支 | `feature/sh013-e7-memory-dynamics` |
| 当前 HEAD | `6d3c8063a5e4c48fc90066a8b51b98f2d2a93fc2`（E7 文档冻结提交，父 `5f0449be283dba58a77df0afb558fa47e0a56d0c`） |
| 本地 `main` | `66b9791023be6479dfae76e564fbc36834ae6919` |
| `main` 是否包含 E7 实现 | 是（`66b9791` 为 PR !44 合并提交） |
| R1 计划稿 | `docs/SH-013-E7-R1-PLAN.md`：R1 blob `971f8fb403fc499295581b2c74f64cef4c311579` → R2 blob `19d31c79f72ac7368dca0c183e47228932956e6e` → R3 blob `34cd8ea4aac22c58ab64b52a47a31b7a51b41297` → R4 blob `6146881267408f431d7fc1482f4a52f0a6642d53` → R5 blob `0ae2ce0260945b540475016194d4a97d2e776bec` → R6 blob `49fd0217f5f225b04b1fdf9a0cae858795765820` → R7 blob `c256b39e63ab836f2b1ec6bd5203494edcb1477e`（R6 起纳入 Git 版本管理，R8 在 R7 上修订） |
| 工作区状态 | 无已跟踪文件修改；未跟踪文件：`docs/SH-013-E3-PLAN.md`、`docs/adr/ADR-MEM-CONSOLIDATION-002.md`、`soul-harness-backup.bundle`（本计划文档自 R6 起已跟踪） |
| 当前 Migration | `0001`–`0012`（最新 `0012_erasure_tombstones.sql`） |
| 验收记录 | `docs/reviews` 有 E3/E5/E6；**无 `SH-013-E7-ACCEPTANCE.md`** |

### 1.2 E7 实际合并证据（与 R1 相同，要点复述）

- 合并提交 `66b9791023be6479dfae76e564fbc36834ae6919`：`packages/memory-dynamics/**`、`0012_erasure_tombstones.sql`、`erasure-tombstones.ts`、`memory-graph-service.ts` `replaceNodeContent`、daemon `memory-forget.ts` 路由与装配、E7 测试与 consumer-check。
- 冻结文档状态（【代码事实】）：`docs/SH-013-E7-PLAN.md` §10 明确 E7A/E7B 仅代码合并、未完整独立验收、S1/S2 安全阻塞未解决；§10.9 记录 CI run `#51346433699` 为 `failure`（Studio E2E 失败、consumer check 跳过），本计划不把它改写为通过。

### 1.3 R9 基线核对（R1-A 合并后，本次修订时点）

> 说明：§1.1/§1.2 为 R3/R8 当时核对事实的历史记录，**原样保留不改写**；本节为 R9 当前基线。

| 项目 | R9 核对结果（【代码事实】） |
| :--- | :--- |
| 远端 `main` 基线 | `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`（与任务书一致） |
| PR #1 | `wblnbwithfish/soul-harness` PR #1：`merged=true`，`state=closed`，base `main`（`66b9791023be6479dfae76e564fbc36834ae6919`），head `impl/sh013-r1-a-event-epoch` 最终 SHA `c587a45d541a712e93befe21eff24d914c312d6a`，merge commit `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`（即当前 main） |
| R1-A 实施 commits | `5fc49d487f407f0a2a629106ea2d14d54d5c196e`（主实现，父 `66b9791…`）→ `c587a45d541a712e93befe21eff24d914c312d6a`（独立审查修正：A-13 真实恢复、A-17 并发遗忘事务，父 `5fc49d48…`） |
| 当前 Migration | `0001`–`0013`；**`0013_events_accepted_epoch.sql` 已进入 main**（`events.accepted_epoch INTEGER`，旧行 NULL、不回填）；`0014` 仍为 R1-B1 候选，与现有序列无编号冲突 |
| R1-A 生产代码 | `accepted_epoch` 已进入 main：`expected-schema.ts`、`events.ts`（`commitP1Envelope` 必填 `admissionEpoch`、写事务重读 persona epoch、不一致 `epoch_conflict` 不落行、写 `accepted_epoch`）、`memory-encode-batches.ts`（事务内 `event.accepted_epoch === persona.epoch`，NULL/不等 `event_epoch_mismatch`）、runtime ingress/submitter、daemon stimuli 错误映射与 `ingress.epoch_conflict` 日志 |
| R8 计划原文 | `docs/SH-013-E7-R1-PLAN.md` R8 不在 main 树中；R8 原文位于提交 `63bfd1912d65d677db02f8ae97aaed1a3139e97c`（blob `992a45c6b1334d65d6aa718766ba6aedbc183341`）。R9 分支从最新 main 创建后恢复 R8 原文再修订，未 rebase 旧 R8 分支 |
| 冻结文档 | `docs/P3-MEMORY-PLAN.md`（main blob `25366dde24eb53f33347dd148bf7a40018ab127d`）与 `docs/SH-013-E7-PLAN.md`（main blob `73a5fa9aa48dba3378d02686001bb9e7c6cfaf8a`）在 main 上保持不变，本批未修改；**R1-A 完成不等于 P3 D1 生产级密钥管理完成** |
| R1-A 验收结论 | **A-01 至 A-17 全部通过**：persistence 层（真实 0012→0013 升级、NULL fail-closed、commit 双重确认/epoch_conflict、生命周期不可变、批量写入事务内 `event_epoch_mismatch`）、runtime 层（admission 并发两顺序真实独立连接、外层与事务内双层守卫、重复投递/TTL、A-13 真实 `recoverRuntime` 恢复为 `expired(buffer_lost)` 且 `accepted_epoch`/persona epoch 不变、后续提案 stale 且 0 记忆行）、daemon 真实 HTTP E2E（HTTP 接受/真实 forget/旧事件 409 `memory_proposal_stale`/新 epoch 正常编码/重放不复活/并发 409 `conflict` 且日志与磁盘无金丝雀） |
| A-17 Worker 测试边界 | HTTP 并发用例中，worker 在独立 SQLite 连接上以单事务执行与生产 `forgetPersonaRecordsInTx` **同一组语句**的完整遗忘事务（删除 edges/fragments/nodes/activation_states、写墓碑、epoch/version CAS），并先经真实 HTTP 创建记忆节点验证确实被清除与写入墓碑；受限于 Daemon 未暴露 admission 内部 seam，HTTP 层未能直接调用 `POST /v1/memory/forget` 路由制造确定性暂停，runtime 层 A-02/A-10 则直接调用生产 `forgetPersonaRecordsInTx` 原语。该边界在独立审查修正中记录，不夸大为“通过 forget HTTP 路由并发验证” |
| CI 状态（不记为全绿） | 本地串行全仓测试通过（147 files / 1613 passed / 9 skipped），`typecheck`/`lint`/`format:check` 通过；GitHub CI run `51644325246` 等为 **failure**，失败步骤为 `Studio E2E (real daemon)` 的 M2 用例（等待 Studio 列表新增 Persona 行超时），此前基线提交 `77c12b0`/`63bfd19`/`5fc49d4` 亦在同类步骤失败（既有问题，后续独立跟踪），**不得记为 CI 全绿** |
| R1-B1/B2/C | **均尚未开始**：无实施分支、无实现 commit、无 0014 迁移；R1-B1 开工须先满足 §10.3.1 的 Owner 批准门槛 |

---

## 2. E7 已完成部分与 R1 新增工作的边界

| 范围 | 当前状态 | E7.R1 关系 |
| :--- | :--- | :--- |
| E7A 遗忘事务、墓碑、epoch/version、WAL 处置、进程内密钥失效、路由 | 代码已合并（K-A 范围） | **不重新实现**；R1-B1/B2 加固密钥所有权与销毁协议，R1-C 修后处理故障语义 |
| E7B `replaceNodeContent` contentEpoch 栅栏 | 代码已合并；旧 key 失效同指针不同时执行、失败无恢复、同指针复用被允许 | R1-B2 加固并统一生命周期 |
| E7C 睡眠巩固/衰退 | 未实现、规格未冻结 | **不在 E7.R1 范围** |
| S1 Event 重放复活 | 安全阻塞项，未修复 | R1-A |
| S2 共享 keyId 误销毁 ＋ 旧钥销毁失败恢复 | 安全阻塞项，未修复 | R1-B1（协议）＋ R1-B2（接入） |
| S3 forgetPersona 后处理失败短路 | 已知设计偏差，代码未修复 | R1-C |
| P3 D1 生产密钥管理 | 未交付（D1=A 分阶段） | **不在本轮完成**；R1-B1/C 的账本/任务不是生产级密钥权威（§5.3.7、§11） |
| 公开 API 错误码/错误信封变更 | 禁止 | 四个批次均沿用既有错误信封（`conflict`/`internal_error`/`unavailable` 等既有码）；内部错误码新增受 OD-12 约束 |

---

## 3. S1/S2/S3 问题根因与代码证据

（根因证据与 R1 稿一致，此处保留要点；全部行号基于本次 HEAD `6d3c806…` 复核。）

### 3.1 S1 — Event 重放复活已遗忘内容

【代码事实】

1. `events` 表无代际字段；去重键 `ux_events_dedupe(persona_id, adapter_id, source, adapter_event_ref)`（[0001_init_core.sql L45-L89](file:///f:/6/Soul_Harness_2.0/packages/persistence/migrations/0001_init_core.sql#L45-L89)）。
2. `readAdmission` 在独立只读事务读 persona/已有 Event（[bus.ts L647-L662](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/events/bus.ts#L647-L662)）；`commitP1Envelope` 在独立 `withWrite` 事务内做归属校验、INSERT、UPDATE、回读与通知（[events.ts L525-L571](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/events.ts#L525-L571)）；**当前写事务不读 persona.epoch**。`withWrite` 为 `BEGIN IMMEDIATE` 且禁嵌套（[coordinator.ts L273-L317](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L273-L317)）。
3. Event 行持久保留；正文仅在进程内 buffer，TTL 默认 60s（[config.ts L81](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/config.ts#L81)）；恢复将活跃事件置 `expired(buffer_lost)`（[recover.ts L10](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/recovery/recover.ts#L10)、[L722-L749](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/recovery/recover.ts#L722-L749)）。未发现 Event 行删除路径。
4. 编码入口 `POST /v1/memory/propose` → 提交器（[memory-propose.ts L67-L114](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/routes/memory-propose.ts#L67-L114)）；`assertFreshOutsideTx` 只比较当前 persona `version/epoch`、Event accepted/attention/TTL/buffer（[submitter.ts L342-L377](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/submitter.ts#L342-L377)）；节点级去重仅查 `memory_nodes.source_event_id`（[idempotency.ts L14-L42](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/idempotency.ts#L14-L42)）；批量写事务内复核 persona/event/TTL/已有节点（[memory-encode-batches.ts L237-L285](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-encode-batches.ts#L237-L285)）。
5. 遗忘只删节点/片段/边/激活并写 node 级墓碑与 `epoch+1/version+1`（[erasure-tombstones.ts L157-L241](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/erasure-tombstones.ts#L157-L241)）；不触碰 Event 行、ingress buffer、编码任务/waiter（[memory-forget.ts L91-L104](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/routes/memory-forget.ts#L91-L104)、[daemon.ts L969-L973](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/daemon.ts#L969-L973)）。
6. 调用方可经 `memory:read` 响应取得当前 `baseVersion`/`baseEpoch`（[read-service.ts L307-L345](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/read-service.ts#L307-L345)）；`GET /v1/personas/:id` 不暴露 epoch（[wire.ts L167-L176](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/wire.ts#L167-L176)）。

【代码推断】复活路径：Event 接受（epoch E）→ 已编码或未编码 → forget（E+1，节点删除/不存在）→ TTL 内同 `sourceEventId` ＋ 新 `baseEpoch=E+1` 重提 → 外层与事务内均查无节点且 epoch 相符 → 重新写入。“已接受未生成节点”的 Event 同样可重放；仅 node-derived 的墓碑/状态方案无法覆盖。

### 3.2 S2 — 共享 keyId 误销毁

【代码事实】

1. keyId 仅为域前缀不透明令牌，不绑定实体（[pointer.ts L19](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/keys/pointer.ts#L19)、[validators.ts L143](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/validators.ts#L143)）。
2. 数据库无 keyId 唯一约束：`memory_nodes.key_id`、`memory_fragments.key_id` 普通 `TEXT`（[0008 L6-L41](file:///f:/6/Soul_Harness_2.0/packages/persistence/migrations/0008_memory_graph.sql#L6-L41)）。
3. E3 允许共享 pointer（[memory-graph-service.ts L453-L476](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L453-L476)、[L538-L604](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L538-L604)、[L832-L870](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L832-L870)）；测试明确共享 `KEY_1`（[forgetting.test.ts L203-L217](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/test/forgetting.test.ts#L203-L217)）。
4. 失效无引用检查：`replaceNodeContent` CAS 后直接 invalidate 旧钥且**新旧指针相同时跳过失效**（[L772-L824](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L772-L824)）；`forgetFragment` 先删行再无条件 invalidate（[L902-L923](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L902-L923)）；`forgetNodeFragments` 逐条删除后统一 invalidate（[L925-L963](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L925-L963)）。
5. `updateNode` 替换/清空 payload 不 invalidate 旧钥（[L652-L770](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L652-L770)）；`deleteNode` 只删行不失效钥（[L826-L830](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L826-L830)）。
6. KeyProvider 为进程内 `Map`+`Set` 墓碑（[key-provider.ts L142-L249](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L142-L249)），非生产级。
7. E5 每 fragment 独立随机 32B 钥、指针 `subjective:frg.<fragmentId>`，node payload 为 null（[submitter.ts L379-L519](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/submitter.ts#L379-L519)）；密钥在事务外生成/注入（E5 约定）。
8. E7B 只替换 node payload，不处理 fragments；P3 §4.3 存在“按批次/记录”粒度表述。

【代码推断】失败窗口：`replaceNodeContent` DB 提交后 invalidate 失败/崩溃（同版本重试因 CAS 已前进无法补做）；`forgetFragment` 行已删后 invalidate 失败且重试丢失 pointer 线索；`forgetNodeFragments` 跨多次持久化调用的部分成功；`updateNode`/`deleteNode` 永不销毁旧钥；创建失败时已注入 provider 的密钥残留（事务回滚不回收外部资源）。

### 3.3 S3 — forgetPersona 后处理失败短路

【代码事实】[memory-dynamics/src/service.ts L130-L224](file:///f:/6/Soul_Harness_2.0/packages/memory-dynamics/src/service.ts#L130-L224)：事务提交后同步 checkpoint（L169-L181）→ `invalidateDomain`（L183-L195）→ 遍历 `derivedIndexes`（L197-L209），任一步抛错即中止后续；`derivedIndexes` 默认 `[]`（L127）且 daemon 装配未传入（[daemon.ts L969-L973](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/daemon.ts#L969-L973)），当前真实 daemon 该步为 no-op。对外错误映射沿用既有信封（[memory-forget.ts L52-L68](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/routes/memory-forget.ts#L52-L68)）：checkpoint 失败 → `unavailable` 503；密钥/派生失败 → `internal_error` 500。

---

## 4. R1-A — Event 遗忘代际绑定

### 4.1 范围与文件

| 类型 | 计划修改文件/函数（本次不实施） |
| :--- | :--- |
| Migration（候选 `0013`） | 新增 `packages/persistence/migrations/0013_events_accepted_epoch.sql`（编号待 OD-1 批准） |
| Schema/仓储 | `expected-schema.ts`；`events.ts`（`EventRow`/`COLUMNS`/`mapEvent`/`commitP1Envelope` 及 admission 输入链路类型） |
| Runtime | `bus.ts`（admission 捕获 epoch 并传入 commit）、`submitter.ts`（`assertFreshOutsideTx`）、`encode-task.ts`（可选预检提示） |
| Persistence 事务内校验 | `memory-encode-batches.ts`（批量写 guard） |
| 测试 | persistence 迁移/repo/batch guard 测试、runtime submitter 测试、daemon E5/E2E 测试、新增并发测试（§4.7） |
| 文档（批内同步） | persistence/runtime README、`SH-013-E7-PLAN.md` §10 实施记录、`P3-MEMORY-PLAN.md`（仅 OD-9 批准的正式修订） |

### 4.2 最小 Migration 方案（【设计建议】，编号【待 OD-1】）

```sql
ALTER TABLE events ADD COLUMN accepted_epoch INTEGER;
```

- 可空 additive 列；不修改 0001–0012；不新增独立 Event 映射表（保持 P3 §7.4 冻结字面）。
- 不新增索引（提案按 `(persona_id, id)` 点查；去重沿用既有唯一索引）。
- 同步 `expected-schema.ts` 指纹与迁移测试（fresh/upgrade/idempotent/checksum）。
- 不采用 `NOT NULL` 重建方案（旧行回填语义未决前不安全；见 §4.6）。

### 4.3 两段式 epoch 捕获与确认（【设计建议】，保守方案——对应审查意见 4）

采用**admission 捕获 ＋ 提交事务内二次确认、不一致即拒绝**，不把旧 ingress 自动升级为新 epoch：

1. **Admission 捕获**：`readAdmission` 只读事务（[bus.ts L647-L662](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/events/bus.ts#L647-L662)）中读取 `persona.epoch` 作为 `admissionEpoch`，随准入上下文传递。此值**仅用于边界检测，不是安全校验**。
2. **提交事务内二次确认**：`commitP1Envelope` 写事务（`BEGIN IMMEDIATE`）内重新 `SELECT epoch FROM personas WHERE id = ?` 得 `commitEpoch`：
   - `admissionEpoch === commitEpoch`：INSERT `accepted_epoch = commitEpoch`，事务照常提交；
   - `admissionEpoch !== commitEpoch`（说明 admission 之后、提交之前 persona epoch 已变化，即发生了遗忘或跨代事件）：**拒绝本次接受**——不 INSERT、不产生 eventId，事务回滚，向调用方返回失败。对外复用**既有** `conflict` 错误信封（409，[errors.ts L17-L45](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/errors.ts#L17-L45)，`conflict` 已存在于固定错误码集合与状态映射），**不新增公开错误码**；内部原因以结构化元数据日志记录（`persona_id`、两个 epoch 值、无正文）。
3. **语义效果**：任何在 forget 之前进入 Daemon/ingress 的内容，其 Event 持久化若落在 forget 提交之后，将被拒绝而不是被归类为“遗忘后新 Event”；只有 admission 与提交都发生在 forget 之后的真正新 Event 才会取得新 epoch。排队的旧内容不会跨过遗忘边界。
4. **边界声明**：本方案把“Event 接受时刻”定义为 admission 与提交跨越**同一个人代际**，而不是“写事务提交时刻”；这是产品安全语义选择，必须由 OD-2 明确批准（R1 稿仅以 SQLite 单写者语义为由默认线性化升级，R2 已按审查意见改为保守拒绝）。

### 4.4 写入点与事务边界（【设计建议】）

- `commitP1Envelope` 现有 `withWrite` 事务内：归属校验 → 重读 epoch（§4.3）→ INSERT（含 `accepted_epoch`）→ 状态 UPDATE → 回读 → 通知记录，全部同一事务；不复用 `readAdmission` 旧值作为最终值；不嵌套 `withWrite`。
- 重复投递：去重冲突回滚后返回已有 Event（[bus.ts L751-L762](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/events/bus.ts#L751-L762)），不刷新已有 `accepted_epoch`。
- `expireActive`/`expireIfActive`/`rejectIfActive`/`setAttentionOutcome`/恢复路径（[events.ts L493-L660](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/events.ts#L493-L660)）不得改写 `accepted_epoch`。
- `queue_overflow` 分支插入的 expired 行同样写入当时 `commitEpoch`（不影响提案：提案要求 status accepted）。

### 4.5 读取与校验点、并发语义（【设计建议】）

1. `assertFreshOutsideTx`（[submitter.ts L342-L377](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/submitter.ts#L342-L377)）：现有检查外，增加 `event.acceptedEpoch !== null && event.acceptedEpoch === persona.epoch`（`baseEpoch` 相等性已由现有检查覆盖）；NULL/不等按既有 stale 路径拒绝（`memory_proposal_stale`），不新增外部错误码。
2. `memory-encode-batches.ts` 事务内 guard（[L237-L285](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-encode-batches.ts#L237-L285)）：重读 persona/event 后同样校验 `event.accepted_epoch === persona.epoch`，防 gate 与写入之间 epoch 变化。
3. 非 Event 入口结论（【代码事实】）：生产编码入口仅 `memory:propose`；`createMemoryEncodeBatch` 仅 submitter 调用；`memoryGraph.createNode/createFragment` 等直接写入不是 Event 编码，不经过 `accepted_epoch`；若未来需限制无 Event 写主观记忆另案裁决。
4. 并发/提交顺序语义（修订后）：

| 场景 | 期望行为 |
| :--- | :--- |
| admission 与提交均在 forget 前 | Event 取旧 epoch E；forget 后提案一律拒绝（即使新 baseEpoch）。 |
| admission 在 forget 前、提交在 forget 后 | **拒绝接受**（conflict，不产生 Event）；旧 ingress 不跨遗忘边界。 |
| admission 与提交均在 forget 后 | 新 Event，`accepted_epoch=E+1`，正常编码。 |
| forget 与接受事务竞争 | 两者均 `BEGIN IMMEDIATE`，SQLite 写锁串行化；结果为上述三类之一，无撕裂 epoch。 |
| 提案写入与 forget 并发 | 批量写事务内二次校验拒绝或编码先提交后被 forget 删除；无 TOCTOU 中间态。 |
| 同 Event 重复投递 | duplicate 返回既有 Event，epoch 不刷新。 |

### 4.6 历史 Event 兼容策略（【设计建议】＋【待 OD-1】）

- 迁移旧行 `accepted_epoch=NULL`：**失败关闭**——submitter 外层与批量事务内均将 NULL 视为 stale 拒绝；**禁止回填当前 epoch**（会把遗忘前旧 Event 伪装为遗忘后 Event）。
- 本地 daemon 升级停机、buffer 不保留、恢复流程 expire 活跃事件，fail-closed 不牺牲正常升级路径；如 Owner 要求“升级前已接收未编码事件”的受控交接，需单独批准方案（默认不做）。

### 4.7 R1-A 测试矩阵（真实 SQLite；修订 A-02 并新增 admission 用例）

| 编号 | 场景 | 操作 | 断言 |
| :--- | :--- | :--- | :--- |
| A-01 | 接受写 epoch | persona epoch=1，POST stimulus | 行 `accepted_epoch=1`；proposal(baseEpoch=1) 成功 |
| A-02 | epoch 捕获与 INSERT 同事务（修正笔误） | 用独立连接与可控同步点，使 `readAdmission` 完成后、`commitP1Envelope` 写事务开始前插入一次 forget 提交；再放行接受事务 | 接受被拒绝（conflict），无 Event 行产生、无 eventId 返回；不存在“旧 admission 值被写入新事务”的撕裂状态；两值比较逻辑被真实触发 |
| A-02b | epoch 捕获与 INSERT 同事务（无并发） | 正常接受 | `admissionEpoch === commitEpoch`，行写入 epoch；证明正常路径不被误拒 |
| A-03 | 接受后、首次编码前遗忘 | accept(E) → forget(E+1) → 提案(baseEpoch=E+1) | stale；nodes/fragments/edges 0 行 |
| A-04 | 已编码后遗忘重放（核心） | accept→编码→forget→TTL 内同 `sourceEventId`＋新 baseEpoch 提案 | stale；0 新节点；金丝雀不出现 |
| A-05 | 旧 baseEpoch 重放 | accept→forget→提案 baseEpoch=E | stale；0 写入（双拒绝） |
| A-06 | 重复投递（forget 前） | 同 dedupe 四元组两次 POST | duplicate；仅 1 行；epoch 不变 |
| A-07 | 重复投递（forget 后 TTL 内） | accept→forget→同 dedupe POST | duplicate 返回旧 Event；提案 stale |
| A-08 | TTL 过期后重复投递 | 触发 ttl_expired 后同 dedupe POST | 返回 expired 既有行；不重新 buffer；提案 stale |
| A-09 | 遗忘后新 Event | forget 后新 adapterEventRef 提交 | 新 eventId、epoch=新；正常编码/读取 |
| A-10 | 接受/遗忘并发两种顺序 | 独立连接＋同步点 | 先接受后遗忘→拒绝；先遗忘后接受（admission 亦在 forget 后）→新 epoch；无撕裂 |
| A-11 | 编码/遗忘并发 | 提案过 gate 后暂停，插入 forget，恢复批量写 | 事务内二次校验失败回滚；无节点 |
| A-12 | 事务内二次校验 | gate 通过后人为改 epoch/accepted_epoch | batch guard 拒绝；全回滚 |
| A-13 | 重启恢复 | accepted event 后崩溃恢复 | `expired(buffer_lost)`；epoch 保持；提案 stale |
| A-14 | 旧库迁移 NULL | 0012 库写 accepted event → 迁移 0013 | 旧行 NULL；提案 stale 且 0 写入；新行非空；Schema 校验通过 |
| A-15 | 多节点 Event | 一 event 多节点 → forget → 重放 | 全删；重放 stale；0 新节点 |
| A-16 | 金丝雀/日志边界 | 全程金丝雀＋触发 conflict/stale | 错误/日志/DB/WAL 扫描无金丝雀；仅既有错误信封 |
| A-17 | 真实 Daemon HTTP E2E | 真实 Store/Migration/Daemon/HTTP | 端到端符合 A-02/A-03/A-04/A-09；conflict 拒绝可观测 |

### 4.8 R1-A 验收标准

- Migration 空库重放/0012→0013 升级/幂等/checksum 通过；旧行 NULL fail-closed。
- epoch 捕获、二次确认与 INSERT 在同一 `BEGIN IMMEDIATE` 事务；审查可证明未把 admission 旧值当最终值；admission≠commit 时拒绝而非升级。
- 外层 submitter 与 batch guard 双校验；A-01–A-17 全过；真实 HTTP E2E 通过。
- 不新增公开错误码（复用 `conflict`/`memory_proposal_stale`）；不改 0001–0012；不新增 Event 独立映射表。

---

## 5. R1-B1 — 密钥所有权与销毁协议落地

### 5.1 所有权模型比较（结论同 R1：推荐 A，附条件批准）

前提（【代码事实】）与四模型对比表见 R1 稿 §5.1，要点保留：

- A（每个加密内容行独占：node payload 与每 fragment 各一钥）与 E7B 单 payload 替换、片段级真实遗忘天然一致；E5 现状即按 fragment 唯一，改动最小。
- B（node 级共享）与 E7B 冲突（替换 payload 无法销毁旧钥）；C（批次/记录共享）与局部删除/替换冲突；D（显式 ownership 实体）作为长期方向留待 D1 评估。
- **A 附条件**：必须先落地本节不可重用与销毁恢复协议（R1-B1），并由 OD-3/OD-4 批准契约收紧；不得把 A 当已批准设计直接实施。

### 5.2 R1-B1 安全不变量（新增，响应审查阻断项 1）

> 以下为 R1-B1 必须成立的安全不变量；实现方式按本节设计，最终以 OD-5(R8) 批准为准。

- **I-K1（keyId 永久不可重用）**：keyId 一旦进入销毁流程（账本中出现 `pending_destroy` 及之后状态），即**永久不可再分配或注册给任何新内容**——包括 E3 create、E5 编码、`replaceNodeContent` 新 payload、直接仓储写入。检查点在**持久化边界**（内容写入事务内查询账本），不依赖内容表唯一索引（内容行删除后索引占用消失，账本行不随内容删除而消失）。
- **I-K2（staged 分配登记）**：任何“先注入密钥、后写内容”的路径（E5 编码为典型），必须在注入前把 keyId 以 `staged` 状态登记进账本（独立小事务）；批量写事务把 staged 转 `active` 并与内容行同事务提交；创建失败/回滚后 staged 行保留，作为孤儿密钥补偿清理的可靠线索（响应审查阻断项 2）。
- **I-K3（invalidate 幂等）**：`keyProvider.invalidate` 对不存在/已失效 key 返回“absent”而非错误；销毁任务重试允许重复执行 invalidate 而不产生副作用；配合 I-K1，重试绝不误伤新内容（pending 期间 keyId 不可能被新内容占用）。
- **I-K4（账本即占用权威）**：K-A 阶段，keyId 可分配性的权威判定 = 内容表唯一索引 ＋ 账本状态双重检查；账本为数据库持久状态。**账本不等于生产级密钥权威**：数据库备份恢复会回退账本状态，生产级销毁状态必须外置（D1，§5.3.7、§11）。
- **I-K5（staged reservation：身份/租约/存活判定与 reclaiming 独占回收权）**：`staged` 行必须携带登记者身份（`reservation_owner`）与租约到期时间（`reservation_expires_at`）；只有**同一 reservation_owner** 能把该行条件升级为 `active` 或显式标记 `abandoned`。回收**必须先经条件事务原子取得独占回收权**（`staged → reclaiming`，与 owner 的 `staged → active` 互斥；R4 修正 R3 的"先 invalidate 后 CAS"顺序缺陷——该顺序下回收者 invalidate 后 owner 仍可升级成功，内容提交但密钥已销毁）：只有持有当前 generation 的 `reclaiming` worker 才能 invalidate；owner 即使在租约过期后恢复，也无法升级已进入 `reclaiming` 的 reservation（其 CAS 条件 `state='staged'` 必然失败）。owner 存活/失效判定必须基于**持久状态事实来源**（§5.3.3：租约为准——E5 同步调用链租约/E3 操作上下文租约，无独立批次生命周期表），不得以"检查活跃批次"等不可审计的内存依据代替；无法确认失效时保留 staged 并按 §5.3.9 暴露，绝不销毁（响应复审阻断项 1 与 R3 复审意见）。**R5 补充（阻断项 4）**：`staged → active` 激活路径同样必须在**同一写事务内**校验 owner 存活与资格——E5 为同步调用链租约有效，E3 为操作上下文租约有效；owner 已失效、租约已过期或状态不符时禁止激活；激活与 `staged → reclaiming` 回收在同一账本行上原子 CAS 竞争，只有一方成功（§5.3.2/§5.3.3/§5.3.4）。**R6 补充（线性化）→ R8 统一**：激活事务取得 `BEGIN IMMEDIATE` 写锁后，在事务内完成读取与非时间资格检查，随后采样 `now`；**线性化点 = 持写锁并完成全部非时间资格检查后取得 `now` 的时刻**——该时刻租约有效则激活成功（CAS/提交前时钟经过过期点不改变结果），该时刻已过期则必须拒绝；不依赖事务外预读的旧状态（§5.3.3）。**R7/R8 补充（时间采样）**：`now` 在取得写锁之后、**完成锁内读取与非时间资格检查之后**在事务内采样一次，用于同一事务的租约判断及 CAS（含时间字段写入）；**禁止使用等待写锁之前、读取账本之前或非时间资格检查完成之前取得的旧时间**判断租约有效性；线性化点即该采样时刻（§5.3.3）。
- **I-K6（销毁租约 fencing token，全覆盖）**：持有独占处理权的状态（`destroying`、`reclaiming`）都携带行级单调递增 `claim_generation`（每次 claim 事务内 +1）；**所有**销毁侧状态写入口——claim、attempt/last_error 更新、回退（`destroying → pending_destroy`、`reclaiming` 失败保留）、完成（`→ destroyed`）、异常处理——都必须带 `claim_generation = <本代>` CAS 条件，**不允许存在任何绕过 fencing 的写路径**（响应 R3 复审"覆盖证明"要求）。旧 worker 在被取代后仍可能执行幂等外部 invalidate（无害，I-K3），但**账本状态只能由当前 generation 修改**。`abandoned` 回收路径（owner 已明确放弃，无租约竞争）与 `staged` 回收路径（涉及租约回收竞争，附加持久事实核查与升级互斥）在转移条件上区分（§5.3.2），但都经 `reclaiming` 取得独占权与 fencing，不共用未经防护的流程。
- **I-K7（A 类缓存失效失败的读取安全闭环）**：A 类易失缓存的 invalidate 失败**不得以"重启后消失"或"下一次 forget"作为进程存活期的安全依据**（响应 R3 复审问题 A）：失效失败时必须立即把该 persona 的缓存置为**隔离状态**——强制清除该 persona 全部缓存条目并标记禁用（进程内标志，随缓存生命周期）；读取路径对被隔离 persona **绕过缓存、仅以权威库为准**重建/返回（forget 已提交后库中无被遗忘内容，权威库读取不可能返回旧内容）；隔离仅在成功全量重建后解除；隔离事件计数并进入健康暴露（§5.3.9）。
- **I-K8（KeyProvider 命名空间 Persona 隔离，R5 新增，阻断项 3）**：keyPointer 命名空间按 **persona 隔离**——【代码事实】`createMemoryKeyProvider` 全部接口（`injectKey`/`resolveKey`/`invalidate`/`invalidateDomain`）以三元组复合键 `personaId + domain + pointer` 定位密钥（[key-provider.ts L142-L249](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L142-L249)），`resolveKey` 对"pointer 存在但归属其他 persona"显式返回 `memory_key_scope_mismatch` 而非当作共享密钥（[L158-L191](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L158-L191)）；`invalidate`/`invalidateDomain` 严格按 persona 前缀作用域，不触碰其他 persona 同名 pointer。唯一索引维持 `(persona_id, domain, key_pointer)`；跨 persona 同 pointer 为合法隔离命名空间，迁移审计不得判为共享密钥（§5.3.10、§8.2、OD-17）。

### 5.3 密钥账本 `memory_key_ledger` 设计（【设计建议】，待 OD-5(R8) 批准）

> R1 稿的 `memory_cleanup_tasks` 表结构被审查判定不足以构成可靠恢复协议（阻断项 3）；R2 以**密钥账本**替代：一张表同时承载 keyId 生命周期状态与销毁任务语义，避免“pending 任务行”与“keyId 不可重用状态”两套状态不一致。

#### 5.3.1 DDL（候选 `0014`，不执行；R7 修订：aftercare 最后一步直接 DELETE 语义＋退避/租约字段）

```sql
CREATE TABLE memory_key_ledger (
  id             TEXT PRIMARY KEY,          -- ledger row id
  persona_id     TEXT NOT NULL REFERENCES personas(id),
  domain         TEXT NOT NULL CHECK (domain IN ('subjective')),  -- 本轮仅主观域（§8.3）
  key_pointer    TEXT NOT NULL,             -- 仅指针，不含密钥材料
  state          TEXT NOT NULL CHECK (state IN
                   ('staged','abandoned','reclaiming','active','pending_destroy','destroying','destroyed')),
  destruction_origin TEXT CHECK (destruction_origin IN ('content','orphan')),
                                            -- R6：进入销毁/回收流程时写入：内容密钥='content'（经 pending_destroy/destroying），
                                            -- 未绑定密钥='orphan'（经 reclaiming）；staged/abandoned/active 为 NULL
  owner_kind     TEXT CHECK (owner_kind IN ('node_payload','fragment')),
  owner_id       TEXT,                      -- active 时为 node/fragment id；pending_destroy/destroying/destroyed('content') 保留为销毁溯源
  reservation_owner      TEXT,              -- staged/abandoned 登记者身份；reclaiming 保留为原登记者溯源（NOT NULL）
  reservation_expires_at INTEGER,           -- staged/abandoned 租约到期；取得回收权/升级/进入销毁流程后必须清空
  claimed_by     TEXT,                      -- reclaiming/destroying 时非空（当前回收/销毁责任主体）
  claimed_at     INTEGER,                   -- reclaiming/destroying 租约时间戳
  claim_generation INTEGER NOT NULL DEFAULT 0 CHECK (claim_generation >= 0),  -- fencing token（I-K6）
  attempt_count  INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  -- R5 全局成对约束（阻断项 1）：owner 字段禁止只填其一；claim 字段禁止只填其一
  CHECK ((owner_kind IS NULL) = (owner_id IS NULL)),
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
  -- R6 七状态组合（两类销毁来源分开表达；理由见下方语义表）：
  CHECK (
    (state = 'staged'
       AND destruction_origin IS NULL
       AND owner_kind IS NULL AND owner_id IS NULL          -- 尚无内容所有权：密钥已分配未绑定内容行，不得虚构 owner
       AND reservation_owner IS NOT NULL AND reservation_expires_at IS NOT NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'abandoned'
       AND destruction_origin IS NULL
       AND owner_kind IS NULL AND owner_id IS NULL          -- 同 staged；owner 已显式放弃升级
       AND reservation_owner IS NOT NULL AND reservation_expires_at IS NOT NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'reclaiming'
       AND destruction_origin = 'orphan'                    -- R6：未绑定密钥回收来源
       AND owner_kind IS NULL AND owner_id IS NULL          -- 内容从未存在（来源仅 staged/abandoned，均无内容 owner）
       AND reservation_owner IS NOT NULL                    -- 保留原登记者溯源（两来源态均非空，转换不清除来源身份）
       AND reservation_expires_at IS NULL                   -- 租约已被回收权取代
       AND claimed_by IS NOT NULL AND claimed_at IS NOT NULL)  -- 回收责任主体=当前回收者（租约＋fencing）
    OR (state = 'active'
       AND destruction_origin IS NULL
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL  -- 有效内容所有权
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL  -- 升级即转移完毕，不残留
       AND claimed_by IS NULL AND claimed_at IS NULL)
    OR (state = 'pending_destroy'
       AND destruction_origin = 'content'                   -- R6：内容密钥销毁来源
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL  -- 保留销毁溯源（标识销毁对象）
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)       -- 无处理者：销毁责任归账本 worker 池/启动对账（非行级主体）
    OR (state = 'destroying'
       AND destruction_origin = 'content'
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL  -- 保留销毁溯源
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NOT NULL AND claimed_at IS NOT NULL)  -- 销毁责任主体=当前处理者（租约＋fencing，可接管）
    -- R6：终态按销毁来源分两支，两条路径都能合法落终态，且都不得虚构内容 owner：
    OR (state = 'destroyed' AND destruction_origin = 'content'
       AND owner_kind IS NOT NULL AND owner_id IS NOT NULL  -- 内容销毁：保留内容 owner 溯源
       AND reservation_owner IS NULL AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)       -- 终态：无未竟责任主体
    OR (state = 'destroyed' AND destruction_origin = 'orphan'
       AND owner_kind IS NULL AND owner_id IS NULL          -- 孤儿回收：从未绑定内容行，不虚构 owner
       AND reservation_owner IS NOT NULL                    -- 保留原登记者溯源（staged/abandoned→reclaiming 一路保留）
       AND reservation_expires_at IS NULL
       AND claimed_by IS NULL AND claimed_at IS NULL)       -- 终态：无未竟责任主体
  )
);
CREATE UNIQUE INDEX ux_ledger_persona_pointer
  ON memory_key_ledger (persona_id, domain, key_pointer);
CREATE INDEX ix_ledger_state ON memory_key_ledger (state, updated_at);
CREATE INDEX ix_ledger_reservation ON memory_key_ledger (state, reservation_expires_at);
-- 内容表 partial unique index（与 R1 相同，防并发双写；persona 作用域口径见 §5.3.10）：
CREATE UNIQUE INDEX ux_nodes_persona_key
  ON memory_nodes (persona_id, key_id) WHERE key_id IS NOT NULL;
CREATE UNIQUE INDEX ux_fragments_persona_key
  ON memory_fragments (persona_id, key_id) WHERE key_id IS NOT NULL;

CREATE TABLE memory_forget_aftercare (         -- 候选；R6 补持久退避字段（OD-16），仅元数据，无正文/密钥/密文
  persona_id     TEXT NOT NULL REFERENCES personas(id),
  erase_epoch    INTEGER NOT NULL,           -- 对应 forget 写入的新 epoch
  steps_pending  TEXT NOT NULL
    CHECK (steps_pending IN ('derived','checkpoint','derived,checkpoint')),  -- 枚举约束；空值非法：
                                            -- R7：最后一步完成必须在同一事务内直接 CAS DELETE 任务行，
                                            -- 不存在 UPDATE steps_pending 为空集合的路径（§5.3.11）
  claimed_by     TEXT,                       -- 当前处理者（未领取时为空）
  claimed_at     INTEGER,                    -- claim 时间戳（续租即更新；接管即覆盖）
  claim_generation INTEGER NOT NULL DEFAULT 0 CHECK (claim_generation >= 0),  -- fencing：全部写入口 CAS（§5.3.11）
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER CHECK (next_attempt_at IS NULL OR next_attempt_at >= 0),
                                            -- R6：下一次允许领取时间；NULL=无退避（首次任务/正在执行）；时间单位与全表 now 来源统一
  last_error_code TEXT,                      -- R6：最近一次失败的受控内部错误码（仅元数据）
  last_failed_at INTEGER,                    -- R6：最近一次失败时间
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (persona_id, erase_epoch),
  -- claim 字段成对（未领取/已领取字段一致性）：
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
  -- R6：已领取的行不得同时处于退避等待（领取/接管即置 next_attempt_at=NULL）：
  CHECK (claimed_by IS NULL OR next_attempt_at IS NULL),
  -- R6：错误码必须与失败计数/时间成组出现（失败释放同事务写入）：
  CHECK (last_error_code IS NULL OR (attempts > 0 AND last_failed_at IS NOT NULL))
);
```

**七状态 owner 语义表（R6：含 `destruction_origin` 双销毁来源，与 DDL CHECK、转移表逐项对齐）**：

| 状态 | `destruction_origin` | owner_kind/owner_id | reservation 身份 | claim（回收/销毁执行责任主体） | 理由 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `staged` | NULL | 空（成对为空） | 登记者（NOT NULL）＋租约 | 无 | 密钥已分配但未绑定内容行，不存在合法内容 owner，**不虚构填充**；登记者是存活判定与升级资格的依据 |
| `abandoned` | NULL | 空 | 登记者保留（溯源） | 无 | 同 staged；owner 已放弃，登记者身份保留供审计 |
| `reclaiming` | `'orphan'` | 空（内容从未存在，不虚构 owner） | 原登记者保留（NOT NULL：两来源态均非空，转换不清除） | 当前回收者（NOT NULL，租约＋fencing，可接管） | 未绑定密钥回收路径；回收权持有者是唯一可 invalidate 者 |
| `active` | NULL | 成对非空（node_payload/fragment＋行 id） | 清空（升级即转移完毕） | 无 | 有效内容所有权；责任主体即内容行本身 |
| `pending_destroy` | `'content'` | 成对非空（销毁溯源，标识销毁对象） | 清空 | 无（责任归账本销毁 worker 池/启动对账，非行级主体） | 内容密钥销毁路径起点；内容已删除，溯源供审计与重试定位 |
| `destroying` | `'content'` | 成对非空（销毁溯源） | 清空 | 当前处理者（租约＋fencing，可接管） | 处理中；责任主体随 claim 转移 |
| `destroyed`（`'content'`） | `'content'` | 成对非空（销毁溯源） | 清空 | 无（终态无未竟责任；历史执行次数见 `claim_generation`） | 内容密钥销毁终态，保留内容 owner 与销毁责任溯源；不可重用 |
| `destroyed`（`'orphan'`） | `'orphan'` | 空（从未绑定内容行，**不虚构 owner**） | 原登记者保留（NOT NULL，溯源） | 无（终态无未竟责任；历史执行次数见 `claim_generation`） | 未绑定密钥回收终态，保留原登记者来源身份与责任溯源；不可重用 |

**reservation 身份保留/转移规则（不存在无意丢失来源身份的路径）**：

- `staged → active`：清空 reservation 字段（所有权转移至内容行，owner 字段接管），`destruction_origin` 保持 NULL；
- `staged → abandoned`：保留 `reservation_owner` 与租约（溯源），`destruction_origin` 保持 NULL；
- `staged/abandoned → reclaiming`：**保留** `reservation_owner`（原登记者溯源）、清空 `reservation_expires_at`（回收权取代租约）、写 `destruction_origin='orphan'`；
- `active → pending_destroy`：清空 reservation 字段、写 `destruction_origin='content'`（保留 `owner_kind/owner_id` 为销毁溯源）；
- `destroying → pending_destroy` / `destroying/reclaiming → destroyed`：清空 claim 字段（责任主体移交/终结）；`destruction_origin` 与 `owner`/`reservation_owner` 按来源保留，**终态不得清空来源溯源**；
- reclaiming 及 orphan 终态始终可追溯到原登记者；content 终态始终可追溯到原内容行；处理者更替历史由 `claim_generation/attempt_count` 与结构化审计日志（仅元数据）承担，不落在单一字段上。

**终态不可重用证据与清理策略（R6，响应阻断项 1 要求 5/6）**：

- 不可重用检查：可分配性判定为 `SELECT 1 FROM memory_key_ledger WHERE persona_id=? AND domain=? AND key_pointer=?` ——**行存在（无论状态，含 destroyed 两支）即不可分配给任何新内容**；配合 `ux_ledger_persona_pointer` 唯一索引，数据库层面无法为同一 pointer 再插入任何行；
- **K-A 不允许清理终态记录**：账本不提供任何 `DELETE` 写入口（全部状态写入为条件 `UPDATE`；`INSERT` 仅当 pointer 无任何状态行时成功，冲突即拒绝；禁止 `INSERT OR REPLACE`/UPSERT 覆盖终态）；`destroyed` 行即不可重用证据，删除它等于取消不可重用约束；
- 若未来生产化需要归档/清理终态（D1），必须先把不可重用证据迁移到外部持久墓碑/密钥权威并完成恢复对账（§11），经 Owner 裁决后方可；在此之前终态清理不在 K-A 范围，登记为后续 D1 边界（§11、OD-5 附注）。

- 账本按 `(persona_id, domain, key_pointer)` 唯一：同一 keyId 全生命周期只有一行，状态机单行演进，天然避免“任务行与占用状态不一致”。
- 内容表唯一索引仅负责同表并发双写防护；**跨表与跨生命周期的占用判定由账本承担**。
- 状态字段一致性由 DB CHECK 兜底（七状态组合＋`destruction_origin` 双销毁来源＋owner/claim 成对规则），转移合法性由 §5.3.2 的条件 UPDATE 保证：**任何账本状态写入都必须是带状态/身份/fencing 条件的单行 UPDATE**，不满足条件的写入在事务内失败，而非静默通过。
- `claim_generation` 为行级单调递增值，**跨状态保留、不随状态清零**，作为 reclaiming/destroying 租约与 aftercare 的 fencing token（I-K6）。
- `memory_forget_aftercare` 的**全部写入口**（claim/接管/续租/清位/删行/释放/attempt 更新）均携带 generation CAS，协议见 §5.3.11；运行期 forget 后处理与启动对账经 claim 互斥，被取代的旧处理者无法覆盖新状态。

#### 5.3.2 状态机与转移（R6 修订：双销毁来源＋终态可达＋激活锁内线性化）

```
[注入密钥前] staged ──仅 reservation_owner 条件升级（内容同事务）──► active ──内容删除/替换（同一写事务）──► pending_destroy
     │  ▲                                                                                │  ▲
     │  └─ owner 显式放弃（独立小事务，I-K5）──────────────────────────────────────────────┘  │ worker claim（claim_generation+1）
     │                                                                                      ▼
     │              ┌─ 重新 claim（gen+1，失败保留可恢复重试）─┐                         destroying
     │              ▼                                          │    invalidate 成功（CAS 本代）  │
     ├─────────► reclaiming ──────────────────────────────────► destroyed ◄─────────────────────┘
     │   （回收者 CAS 取得独占回收权，gen+1；                ▲
     │     invalidate 仅限本状态、本代执行）                 └── 失败/租约超时回退（CAS 本代）──► pending_destroy
     ├─ staged → reclaiming：租约过期＋持久事实核查（同一事务，与 staged → active 原子互斥）
     └─ abandoned → reclaiming：无租约等待（owner 已明确放弃）
```

（图为概览；精确语义以下方转移表为准。）

**两类销毁来源（R6）**：`active → pending_destroy → destroying → destroyed` 为**内容密钥销毁**（`destruction_origin='content'`，保留 `owner_kind/owner_id` 溯源）；`staged/abandoned → reclaiming → destroyed` 为**未绑定密钥回收**（`destruction_origin='orphan'`，不虚构内容 owner，保留原 `reservation_owner` 溯源）。两条路径在终态 CHECK 各自合法可达。

| 转移 | 触发事务 | 条件（全部为带状态条件的单行 UPDATE） | 语义 |
| :--- | :--- | :--- | :--- |
| → `staged` | 注入密钥前的独立小事务（创建路径逐点见 §5.3.4） | 唯一索引保证 pointer 未被任何状态占用 | 分配意图登记：携带 `reservation_owner` 与 `reservation_expires_at` 租约；此时 keyId 已不可被他人分配 |
| `staged` → `active` | 内容写入事务（批量写/`createNode`/`createFragment`） | **取得 `BEGIN IMMEDIATE` 写锁后、事务内严格顺序（R8）**：①锁内读取账本行 ②完成全部非时间资格检查（行存在、`state='staged'`、`reservation_owner=<调用方身份>`、其余非时间资格）③**上述完成后立即调用注入同步时钟取得唯一 `now`** ④用该 `now` 判租约：`reservation_expires_at >= now` 允许、`< now` 拒绝 ⑤用同一 `now` 执行 CAS：`UPDATE ... SET state='active', owner_kind=?, owner_id=?, reservation_owner=NULL, reservation_expires_at=NULL, updated_at=? WHERE id=? AND state='staged' AND reservation_owner=? AND reservation_expires_at >= ?`（后两个 `?` 均为第③步 `now`）；填 `owner_kind/owner_id`、清空 reservation 字段 ⑥同一事务提交 | **线性化点 = 持写锁并完成全部非时间资格检查后取得 `now` 的时刻**（§5.3.3）：该时刻租约有效则激活可继续（CAS/提交前现实时间越过到期点不改变结果）；该时刻已过期则拒绝（含等待写锁期间、读取/非时间检查期间过期）；**与 `staged → reclaiming` 原子互斥**——同一行同刻只能成功其一（写锁串行化） |
| `staged` → `abandoned` | owner 自身失败处理（创建失败/回滚后，独立小事务） | `WHERE state='staged' AND reservation_owner = <调用方身份>` | 显式放弃：声明本钥绝不升级为内容 |
| `staged` → `reclaiming` | 回收者取得独占回收权（**先取得回收权，再 invalidate**） | 同一写事务内严格同序（R8）：①锁内读取账本行 ②完成非时间资格与持久事实核查（§5.3.3）③**上述完成后立即调用注入同步时钟取得唯一 `now`** ④用该 `now` 判租约过期：`reservation_expires_at < now` ⑤用同一 `now` 执行 CAS：`UPDATE ... SET state='reclaiming', destruction_origin='orphan', claimed_by=?, claimed_at=?, claim_generation=claim_generation+1, updated_at=? WHERE id=? AND state='staged' AND reservation_expires_at < ?`（`<` 比较值与 `claimed_at/updated_at` 均为第③步 `now`）；清空 `reservation_expires_at`、**保留 `reservation_owner`** | 与 `staged → active` 原子互斥；两者使用同一时钟源与相互一致的租约边界（`>= now` vs `< now`，各自锁内、非时间检查后采样）；owner 恢复后升级 CAS 失败（状态已非 staged），内容不写入；invalidate 仅限本代 |
| `abandoned` → `reclaiming` | 回收者 | `WHERE state='abandoned'`；写 claim 字段、`destruction_origin='orphan'`、`claim_generation+1`、清空 `reservation_expires_at`、保留 `reservation_owner` | owner 已放弃，无租约等待；同样独占＋fencing（不与 staged 共用模糊流程） |
| `reclaiming` → `reclaiming` | 重新 claim（恢复/重试） | `WHERE state='reclaiming' AND claimed_at < <now> - 租约阈值`；`claim_generation+1` | 旧 reclaim 写权作废（I-K6）；失败保留 reclaiming 可恢复重试；`destruction_origin`/`reservation_owner` 不变 |
| `reclaiming` → `destroyed` | invalidate 成功后的单写事务 | `WHERE state='reclaiming' AND claim_generation = <本代> AND destruction_origin='orphan'`（I-K6 fencing）；**清空 claim 字段**（责任终结）；保留 `reservation_owner` | 终态（`destruction_origin='orphan'`：owner 为空、reservation_owner 保留），永久不可重用 |
| `active` → `pending_destroy` | 内容删除/替换/payload 清空的**同一写事务** | `WHERE state='active' AND owner_id = <内容行>`；清空 claim/reservation 字段、写 `destruction_origin='content'`、保留 `owner_kind/owner_id` | I-K1 生效起点：此状态起 keyId 不可分配；内容销毁来源确立 |
| `pending_destroy` → `destroying` | worker 单写事务内 claim | `WHERE state='pending_destroy' OR (state='destroying' AND claimed_at < <now> - 租约阈值)`；写 `claimed_by/claimed_at`，`claim_generation+1` | 取代超时旧租约时 generation 前进，旧 worker 写权即刻作废；`destruction_origin='content'` 不变 |
| `destroying` → `destroyed` | invalidate 成功后的单写事务 | `WHERE state='destroying' AND claim_generation = <本代> AND destruction_origin='content'`（I-K6 fencing）；**清空 claim 字段**（责任终结）；保留 `owner_kind/owner_id` 溯源 | 终态（`destruction_origin='content'`：owner 溯源保留），永久不可重用 |
| `destroying` → `pending_destroy` | invalidate 失败或处理异常（`attempt_count+1`、`last_error_code`） | `WHERE state='destroying' AND claim_generation = <本代>`；**清空 claim 字段**（责任移交 worker 池/对账）；保留 `destruction_origin='content'` 与 owner 溯源 | 回退待重试；被取代的旧 worker 写入失败，不污染新处理者状态 |

**终态写保护（R6）**：`destroyed`（两支）无任何出边转移；所有状态写入均以 `WHERE state IN (...)` 限定非终态，旧 worker 对终态行的任何 UPDATE 均 0 行命中——**终态溯源字段（`destruction_origin`/`owner_kind`/`owner_id`/`reservation_owner`）不可被旧 worker 清除或覆盖**；账本无 `DELETE` 写入口（§5.3.1 终态清理策略）。

- **invalidate 时序铁律（R4 修正）**：invalidate 只能由持有当前 generation 的 `reclaiming`/`destroying` worker 执行；**禁止"先 invalidate 后 CAS 取得状态"**（R3 顺序缺陷）。回收竞态被事务互斥消除：owner 先升级则回收者 CAS 失败且从未 invalidate；回收者先取得 reclaiming 则 owner 升级 CAS 失败且内容不写入。
- **销毁侧写入口全覆盖（I-K6 覆盖证明，响应复审意见）**：claim、attempt/last_error 更新、回退、完成（destroyed）、异常处理路径全部带本代 CAS；无任何绕过 fencing 的写路径。旧 worker 被取代后仍可执行幂等外部 invalidate（无害，I-K3），但账本状态只能由当前代修改。
- **abandoned 与 staged 回收路径区分（响应复审意见）**：`abandoned` 无租约等待（owner 已明确放弃），`staged` 需租约过期＋持久事实核查＋与升级互斥；两者都经 `reclaiming` 取得独占权与 fencing。
- **条件互斥**：全部转移为带状态/身份/fencing 条件的单行 UPDATE，事务原子性保证互斥；DB CHECK（§5.3.1）兜底字段一致性。**不存在任何无条件的状态写入。**
- **并发执行防护**：K-A 单 daemon 进程＋SQLite 单写者；`claim_generation` fencing 使"旧 worker 暂停后恢复覆盖新处理者状态"不可能（阻断项 2）；多进程/多 worker 的生产化租约仲裁归 D1（§11）。
- **长期失败暴露**：`attempt_count` 超阈值（如 ≥5）或 `pending_destroy/abandoned/staged/reclaiming` 滞留超时限 → 结构化日志 `warn/error`（仅 persona/pointer/错误码元数据）＋ daemon 内部健康状态暴露（§5.3.9）；**绝不静默忽略**。

#### 5.3.3 崩溃窗口与恢复（R8 修订：读后/非时间检查后采样 `now`＋线性化点统一定义＋双销毁来源终态恢复）

R3/R4 的回收方向保留：回收权必须先经 `staged/abandoned → reclaiming` 原子取得，invalidate 在取得回收权**之后**执行。R5 修正 R4 事实错误：R4 曾写"以 `memory_encode_batches` 持久行状态为准"判定 E5 owner 存活，【代码事实】**该持久批次行不存在**：E5 批量编码是单次 `withWrite` 事务内直接插入 nodes/fragments/edges（[memory-encode-batches.ts L288-L337](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/memory-encode-batches.ts#L288-L337)），无独立批次生命周期表。R6 统一 `staged → active` 激活与 `staged → reclaiming` 回收的**线性化语义**，且两类销毁来源各有合法终态恢复路径（`destruction_origin`，§5.3.1/§5.3.2）。**R7 修正时间采样**：R6 写「`now` 在进入事务前取得并传入」——若在等待写锁期间租约过期，锁内仍用等待前旧时间会误判有效；R7 改为**取得 `BEGIN IMMEDIATE` 写锁之后在事务内采样 `now`**（【代码事实】`withWrite` 先执行 `BEGIN IMMEDIATE` 再调用回调，[coordinator.ts L288-L296](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L288-L296)；时钟读取是内存操作，非 IO/模型调用，不违反事务内约束），再于同一事务完成 owner 资格检查、租约检查与 CAS。**R8 统一采样顺序与线性化点**：R7 写「取锁后先采样 `now` 再读账本/做资格检查，线性化点=检查完成时刻」——两处口径不一致；R8 统一为严格顺序「**取写锁 → 锁内读账本 → 完成全部非时间资格检查 → 立即采样唯一 `now` → 租约判断 → 同一 `now` 执行 CAS → 同事务提交**」，并规定**线性化点 = 持写锁且完成全部非时间资格检查后取得 `now` 的时刻**（不再表述为「完成租约检查时」或「CAS 成功时」）。

**owner 存活/失效判定事实来源（R8 修订版）**：

1. **E5 编码 owner**：staged 登记与内容写事务发生在**同一次 `submitProposal` 同步调用链内**（【代码事实】[submitter.ts](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/submitter.ts)：buildAndEncrypt → 登记小事务 → 批量写事务，中间无跨请求队列等待）。存活判定 = **租约**：租约覆盖该同步链最坏时延＋余量（实施前经测试校准）；激活在写锁内、完成读取与非时间资格检查后采样 `now` 并校验 `reservation_expires_at >= now`（**R8：采样时刻即线性化点**，见下），采样时已过期即拒绝激活（含等待写锁期间、读取/非时间检查期间过期的情形；进程崩溃或调度异常一律保守视为失效）。**不实现 E5 跨请求续租**；若未来引入异步等待，必须在等待前续租并在激活前复查——续租与激活均以 `state='staged' AND reservation_owner=<自身>` 条件 CAS 串行化（`BEGIN IMMEDIATE`），无撕裂窗口。
2. **E3 操作上下文 owner**：create 为同步请求内调用；以租约为准（覆盖请求最坏在途时间＋余量，实施前经测试校准）；激活在写锁内、非时间资格检查完成后采样 `now` 并校验 `reservation_expires_at >= now`（同一 R8 顺序与线性化点语义）；单次调用链内无续租需求，续租（如未来需要）与激活的并发语义同上（CAS 串行化）。
3. **owner 已失效/租约已过期/状态不符 → 禁止激活**——以线性化点（持写锁且完成全部非时间资格检查后取得 `now` 的时刻）的租约状态为准：该时刻已过期或 owner 资格不符，激活 CAS 失败，staged 保留、内容未写入；owner 失败处理路径显式 `abandoned`；owner 已死 → 启动对账经 reclaiming 回收（清理责任见下方窗口表）。
4. **回收侧核查与 `staged/abandoned → reclaiming` 在同一写事务内完成**；核查依据限于上述租约事实（`reservation_expires_at` 为持久行字段）与内容表点查，不得使用内存状态等不可审计依据；回收同样在完成读取与非时间核查后才采样 `now`。

**激活线性化点与并发语义（R8 修订：唯一严格顺序＋线性化点=采样时刻）**：

**严格顺序（唯一协议）**：在 `withWrite` 对应的 `BEGIN IMMEDIATE` 已成功取得 SQLite 写锁之后，**严格按以下顺序**执行：

1. **取得写锁**（`BEGIN IMMEDIATE`；【代码事实】`withWrite` 先 `BEGIN IMMEDIATE` 再调用回调，[coordinator.ts L288-L296](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L288-L296)；写锁可能因其他写者而等待 busy_timeout）；
2. **在事务内读取目标 key ledger 记录**；
3. **完成所有不依赖当前时间的状态检查**：ledger 记录存在；当前状态符合 `staged` 激活前置条件；`reservation_owner` 与本次激活请求的 owner 一致；其他已定义的非时间资格条件（内容表唯一索引占用检查等，见 §5.3.4）；
4. **完成上述读取和非时间资格检查后，立即调用注入的同步时钟函数取得唯一的 `now`**（`const now = clock()`；调用点位于第 2/3 步之后，中间不得插入其他操作）；
5. **使用该 `now` 检查 reservation 租约是否有效**：`reservation_expires_at >= now` 允许继续；`reservation_expires_at < now` 拒绝激活（边界为 `>=`，等于允许，不得改为严格大于）；
6. **使用同一个 `now` 执行激活所需的 CAS 更新**（含协议要求写入的时间字段，现有为 `updated_at`，不新增字段）：`UPDATE ... SET state='active', owner_kind=?, owner_id=?, reservation_owner=NULL, reservation_expires_at=NULL, updated_at=? WHERE id=? AND state='staged' AND reservation_owner=? AND reservation_expires_at >= ?`（租约比较与 `updated_at` 均绑定第 4 步 `now`）；
7. **在同一事务内完成提交**。

**禁止事项（R8 明确）**：

- 不得在取得写锁之前采样 `now`；
- 不得在读取 ledger 之前采样 `now`；
- 不得在非时间资格检查完成之前采样 `now`；
- 不得在租约判断与 CAS 之间重新采样时钟；
- 不得用多个不同时间值分别判断租约、记录激活时间或执行回收；
- 不得在取得 `now` 之后插入网络访问、异步等待、外部 I/O 或其他不必要操作；
- 激活与回收必须继续使用**同一时钟来源**和**相互一致的租约边界定义**（`>= now` 允许 vs `< now` 过期）。

**线性化点（R8 统一定义）**：

- **线性化点 = 持有 SQLite 写锁、完成所有非时间资格检查后，取得 `now` 的那个时刻**；
- 线性化点采样时租约仍有效（`reservation_expires_at >= now`）→ 本次激活可以继续，即使 CAS 执行或事务提交前现实时间已越过租约到期时刻；
- 线性化点采样时租约已过期（`reservation_expires_at < now`）→ 本次激活必须拒绝；
- 由于写锁已持有，其他写事务不能在此期间改变该 ledger 记录的状态；因此租约判断与后续 CAS 使用的是同一事务内受保护的记录状态；
- **不得**再将线性化点表述为「完成租约检查时」或「CAS 成功时」；统一采用上述采样时刻定义。

**回收方同序（R8）**：`staged/abandoned → reclaiming` 同样以 `BEGIN IMMEDIATE` 写锁串行化，并严格按「取写锁 → 锁内读行 → 完成非时间资格与持久事实核查 → 采样唯一 `now` → 用该 `now` 判租约过期（`reservation_expires_at < now` 才允许回收）→ 同一 `now` 执行 CAS 并写入 `claimed_at` 等时间字段 → 提交」：

`UPDATE ... SET state='reclaiming', destruction_origin='orphan', claimed_by=?, claimed_at=?, claim_generation=claim_generation+1, updated_at=? WHERE id=? AND state='staged' AND reservation_expires_at < ?`

（`claimed_at`/`updated_at`/`<` 比较值均为本事务第 4 步采样的同一 `now`）。激活与回收竞争同一账本行，**只有一方成功**（写锁串行化保证）；同一时钟源、一致边界（同一 `now` 下 `>=` 与 `<` 互补）。

**其余并发语义（沿用）**：

- 回收方取得 reclaiming 并提交后，旧 owner 的激活 CAS 因 `state != 'staged'` 失败，**不能绕过 reclaiming 重新激活**；
- 激活事务回滚 → staged 行与租约保持原状（可被合法 owner 再次激活，或到期后回收）；回收事务回滚 → 行保持原状态（可被合法 owner 激活或再次回收）；
- 互斥不依赖时钟精度：等待锁期间若回收方先提交，激活 CAS 因状态不符失败。

**时钟函数契约（R8 补充）**：

- `clock()` 必须是**同步、确定性可测试**的时间来源（测试可注入受控推进时钟）；
- 调用时**不得**执行网络访问、磁盘访问、异步操作或其他外部 I/O；
- **一次激活事务只采样一次**，并将该值用于本次全部时间相关判断与写入（租约比较、`claimed_at`/`updated_at` 等）；
- 不得通过缓存事务开始前的时间值规避锁后采样。

**限制核对**：【代码事实】`withWrite` 回调在 `BEGIN IMMEDIATE` 成功后执行（[coordinator.ts L288-L296](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L288-L296)），且现有代码在写事务内已有 `Date.now()` 调用（[migrator.ts L94](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/migrations/migrator.ts#L94)），故「非时间检查后锁内采样一次」不违反现有事务约束，无需重设计线性化语义或事务协调器。

**staged/abandoned 回收前置条件（全部满足才允许进入 reclaiming）**：

1. 租约过期且持久事实判定 owner 失效（上表来源；abandoned 无需此项——owner 已显式放弃）；
2. 该 `(persona_id, key_pointer)` 在两内容表中均无引用行（同一回收事务内点查）；
3. **保守原则**：无法确认失效时**不回收**——保留 staged、按 §5.3.9 暴露，等待人工/下次对账处置；
4. 回收权经 `→ reclaiming` CAS 取得：若 owner 在核查与转换之间完成升级，转换失败、回收放弃且**从未 invalidate**（事务原子性保证无中间态）。

| 窗口 | 后果 | 恢复协议 |
| :--- | :--- | :--- |
| staged 提交后、内容事务前崩溃 | 密钥可能已注入 provider，无内容行 | **不按超龄销毁**：租约过期＋持久事实核查 → CAS 取 reclaiming → invalidate（幂等）→ CAS destroyed；核查不通过保留并暴露 |
| owner 崩溃且未显式放弃 | staged 行带租约残留 | 同第一行；**owner 在 reclaiming 取得后恢复**：`staged → active` CAS 失败（状态已非 staged，§5.3.3 严格顺序第 3 步非时间资格检查不通过），内容不写入，密钥由 reclaiming 流程安全处置（终态 `destruction_origin='orphan'`，保留原 `reservation_owner` 溯源） |
| 内容事务回滚（含 COMMIT 失败） | staged→active 一并回滚，staged 行保留 | owner 失败处理路径显式 `staged → abandoned` → 回收；`invalidateInjected` 保留为尽力而为第一层，账本为可靠第二层 |
| reclaiming worker 在 invalidate 前崩溃/失败 | 行停留 reclaiming | 新 claim（generation+1）续跑；旧 reclaim 写权作废（I-K6）；成功后 `reclaiming('orphan') → destroyed('orphan')`，保留原登记者溯源 |
| reclaiming invalidate 成功、标 destroyed 前崩溃 | 密钥已失效，行停留 reclaiming | 重试 invalidate（I-K3 幂等，absent 非错误）→ CAS 本代标 destroyed；因 I-K1 不可重用，重试不会误伤新内容 |
| 内容删除/替换事务提交后、invalidate 前崩溃 | 账本行 `pending_destroy` | 重启对账继续 claim→invalidate→destroyed；claim 使 `claim_generation` 前进，I-K1 保证期间不可被新内容占用 |
| invalidate 成功后、标 destroyed 前崩溃（destroying） | 密钥已失效但账本仍 destroying | 新 claim（generation+1）→ 重试 invalidate → CAS 本代标 destroyed |
| 旧 worker 暂停后恢复（逻辑"崩溃"） | 旧 worker 持过期 generation | 其一切销毁侧状态写入 CAS（`claim_generation = 本代`）失败被拒；不得覆盖新处理者状态（I-K6） |
| 标 destroyed 失败 | attempt_count+1 | 重试收敛；长期失败按 §5.3.2/§5.3.9 暴露 |
| forget 提交后、checkpoint/derived 后置步骤前崩溃 | 数据/epoch 已提交；aftercare 残留（§5.3.6） | 启动对账按 **D3 顺序**续跑 aftercare（§6.3）；与密钥销毁续跑互不阻塞 |
| 激活等待写锁期间租约过期（R8 / T-R8-1） | 取得写锁并完成读取/非时间资格检查后采样，看到 `reservation_expires_at < now` → 激活 CAS 被拒（0 行命中），staged 保留、内容未写入 | **不使用等待前的旧时间**；owner 失败处理路径显式 `abandoned` → 回收；owner 已死 → 启动对账经 reclaiming 回收；清理失败 `attempt_count+1`/告警（§5.3.9） |
| 取得写锁时租约有效、读取 ledger / 非时间资格检查期间租约过期（R8 / T-R8-2） | 非时间检查完成后采样，看到 `reservation_expires_at < now` → 激活 CAS 被拒（0 行命中），staged 保留、内容未写入 | **采样必须在读取与非时间资格检查之后**（不得提前缓存或预采样）；owner 失败路径同上 |
| 取得写锁、读取与非时间检查完成后采样时租约已过期/owner 失效（R8 线性化点） | 激活 CAS 被拒（0 行命中），staged 保留、内容未写入 | 同上 |
| 采样时租约有效、CAS/提交前现实时间越过到期点（R8 / T-R8-3） | **不拒绝**：线性化点采样时租约有效，激活成立并正常提交 | 无特殊恢复；若事务随后回滚见下一行 |
| 采样时 `reservation_expires_at === now`（R8 / T-R8-4） | 按 `>=` 边界**允许**激活 | 边界不得改为严格大于；其余同上 |
| 激活事务回滚 / 回收事务回滚（R6） | staged 行与租约（或 reclaiming 行）保持事务前状态 | 激活回滚 → staged 可被合法 owner 在租约内再次激活，或到期后经 reclaiming 回收；回收回滚 → staged/abandoned 保持原状，可再次回收或被激活 |
| 数据库备份恢复回退账本 | 账本状态可能回到 destroy 前 | **K-A 已知限制**：生产级销毁状态必须外置于 D1 外部密钥状态并做恢复对账（§5.3.7、§11）；K-A 文档如实声明 |

#### 5.3.4 创建路径协议（逐点枚举，响应复审完善项 2）

统一协议：**staged 登记先于密钥注入**（独立小事务，携带 `reservation_owner` 与 `reservation_expires_at`；I-K2/I-K5），升级/放弃仅限登记者本人（§5.3.2）：

| # | 路径 | 协议要点 |
| :--- | :--- | :--- |
| 1 | E5 编码器（submitter → 批量写） | 生成 pointer → 独立小事务写 staged（`reservation_owner`=批次 id，租约覆盖同步调用链最坏时延＋余量；【代码事实】登记与批量写在同一次 `submitProposal` 调用链内，无跨请求队列等待，无需中途续租）→ 注入/加密 → 批量写事务（内容行插入＋staged→active 含 owner 存活校验：租约有效，§5.3.3＋仅限本 owner＋内容表唯一索引校验）→ 提交。批量写失败/回滚 → staged 保留，owner 显式 abandoned → 回收 |
| 2 | E3 `createNode`（payload 密钥） | 注入前 staged 登记（`reservation_owner`=操作上下文 id，租约覆盖同步请求最坏在途时间）；写事务内升级 active 按 §5.3.3 R8 严格顺序：取写锁 → 读行 → 非时间资格检查（含 owner 与占用校验）→ 采样唯一 `now` → `reservation_expires_at >= now` 判租约 → 同一 `now` 执行 CAS；校验账本无该 pointer 的 pending_destroy/destroyed/他者占用且两内容表无同 persona 同 pointer |
| 3 | E3 `createFragment`（fragment 密钥） | 同 #2，`owner_kind='fragment'` |
| 4 | `replaceNodeContent` 新 payload key | 新 key 走 staged→active（OD-4 强制新旧不同）；旧 key 更新同事务转 pending_destroy；新旧相同拒绝 |
| 5 | `updateNode` 新 payload key | 同 #4（若涉及新 key）；复用旧 keyId 拒绝（§5b.1）；旧 key 清空/替换同事务转 pending_destroy |
| 6 | 直接仓储写入（memory-nodes/memory-fragments/memory-encode-batches） | 持久化边界强制账本检查（R1-B1 落地、R1-B2 全面接入）：无 staged/active 账本行的 `key_id` 写入被拒绝——绕过服务层的路径同样被拦截 |

- 任何路径绕过 staged 登记（先注入后登记、或不登记）视为实现缺陷；R1-B1 测试矩阵必须包含"未登记 key_id 写入被拒"负例。
- 账本登记为事务外小写入（本地 SQLite），不违反"事务内无 IO/模型调用"约束（E5 约定不变）。
- 旧库迁移（0014）回填规则见 §8.2：迁移时点内容表现存 `key_id` 登记为 `active`（owner 从内容行回填），此后即受账本状态机与不可重用约束管辖。

#### 5.3.5 `forgetFragment` / `forgetNodeFragments`（重点检查 1、5）

- 两者重写为**单一 `withWrite` 事务**：查询目标行 → 删除行 → 同事务把对应账本行转 `pending_destroy` → 提交；提交后由账本 worker（或同步路径）执行 invalidate 并推进状态。
- `forgetFragment` 失效失败不再丢失线索：账本行持久存在，重试/启动对账可续跑；重试 `forgetFragment` 时行已不存在但账本 pending 可查询，返回值包含可解释的销毁状态（内部）。
- `forgetNodeFragments` 消除部分成功：全部删除与账本转移在同一事务，任一失败整批回滚。

#### 5.3.6 `derived_invalidate` / `wal_checkpoint` 崩溃恢复（R3 重写，响应复审阻断项 3）

R2 "二者不持久化、失败由下一次 forget 重试"被复审判定存在**永久漏执行**风险：forget 提交后进程崩溃，可能再也没有下一次同 persona forget。R3 按对象性质区分：

**A 类——易失派生缓存（【代码事实】：memory-graph vector/lexical 索引均为进程内 Map，重启即消失、不持久化、无明文）**：

- 进程存活期内失败（R4 补读取安全闭环，响应复审问题 A）：invalidate 失败时立即进入 **I-K7 隔离状态**——强制清除该 persona 全部缓存条目并标记禁用（进程内标志，随缓存生命周期）；读取路径对被隔离 persona **绕过缓存、仅以权威库为准**重建/返回（forget 已提交后库中无被遗忘内容，权威库读取不可能返回旧内容）；隔离仅在成功全量重建后解除；隔离事件计数并进入健康暴露（§5.3.9）。**"重启后缓存消失"只作为跨重启恢复依据，不作为进程存活期的安全依据**；
- 进程崩溃/重启：缓存整体消失，**不存在跨进程残留**，恢复路径 = 重启后空缓存＋真实读取验证（§6.4）；无需也不得为其持久化任务。

**B 类——持久派生索引（当前无注册者；若未来引入持久派生结构）**：

- 必须持久化恢复线索：`memory_forget_aftercare`（§5.3.1，OD-16）——**与 forget 提交同一事务写入**（`forgetPersonaRecordsInTx` 内），保证"提交即有恢复线索"；
- 每步独立成功后条件清除对应步骤位；全部完成删除行；启动对账扫描残留行续跑（§6.3）；
- 崩溃发生在"提交后、任一步前"：行已随事务持久化，重启必然续跑——堵住 R2 的永久漏执行窗口。

**WAL checkpoint**：

- 安全目标：forget 提交后尽快 `wal_checkpoint(TRUNCATE)`，使已删除密文不长期残留于 WAL；
- checkpoint 为全局操作、事务外原语（【代码事实】`walCheckpointTruncate` 事务外执行、busy 抛 `wal_checkpoint_busy`），失败可安全重试；
- 恢复路径：随 aftercare 行持久化 `checkpoint` 步骤位——提交后尝试 TRUNCATE，成功清位；崩溃/失败由启动对账续跑（§6.3），**不再依赖"下一次 forget 顺带重试"**；
- 事实披露：【代码事实】当前未显式设置 `wal_autocheckpoint`，SQLite 默认 1000 页自动 checkpoint 存在，但**既非 TRUNCATE 语义也无时效保证**，不作为安全依赖，仅作兜底事实说明。

- aftercare 行仅存 persona/epoch/步骤位/计数等元数据，不含正文/密钥/密文；其滞留告警按 §5.3.9。
- **处理顺序（R4 修正，响应复审问题 B）**：aftercare 各步骤执行顺序遵守 **D3（key → derived → checkpoint）**；启动对账与运行期后处理同序（§6.2/§6.3），不因进入恢复流程改变步骤优先级。

#### 5.3.7 权威与 D1 边界

- K-A 权威：账本（数据库持久行）＋ 内容表唯一索引 ＋ 进程内 provider。账本解决运行时失败恢复与防重用，**不是生产级销毁权威**——数据库备份恢复会回退账本。
- 生产级：销毁状态/墓碑必须外置于可随 DB 备份恢复的状态之外（P3 §4.3/§11.4），账本与外部状态对账、备份恢复后金丝雀校验，归 D1（§11）。不得把账本描述为跨备份的生产级保证。

#### 5.3.8 重复遗忘与重试语义（响应复审完善项 3）

- **清理续跑 ≠ 请求幂等**：账本驱动的销毁续跑（重启对账、重试）是内部恢复机制，不是对外请求幂等承诺。`forgetPersona` 重复调用仍按既有 D4 口径 `epoch+1`；对外文档不得把清理续跑描述为"幂等"。
- 内容行已不存在时的重复调用语义（逐点）：

| 调用 | 内容行状态 | 对外行为 |
| :--- | :--- | :--- |
| `forgetFragment` / `forgetNodeFragments` | 行已删、账本 pending_destroy/destroying/destroyed | 既有 `not_found` 信封；内部元数据日志记录该 pointer 的账本状态；不产生第二次 epoch 变更 |
| `replaceNodeContent` | 节点已删或 baseVersion 过期 | 既有 CAS/不存在错误路径，不变更 |
| `deleteNode` | 已删 | 既有 `not_found`；其 payload key 若仍 pending 由账本续跑，与本次调用无关 |
| `forgetPersona`（第二次调用） | 多数目标已不存在 | 正常执行：epoch 仍 +1、写墓碑（新 erase_epoch）、已 destroyed 行无新操作；后置步骤照常（checkpoint 幂等） |

- 重试语义：账本状态机重试（claim→invalidate→destroyed）允许收敛尝试，受 §5.3.9 阈值告警约束；对外错误映射不因重试改变（§6.2）。

#### 5.3.9 账本一致性、失败暴露与运维语义（响应复审完善项 5）

- **账本 vs KeyProvider 不一致 → fail-closed**：
  - 账本 active/合法但 provider 查无此钥：读取/解密路径如实返回既有内部错误（如 `memory_key_not_found`），不伪造内容、不静默重建密钥；
  - provider 存在密钥但账本无行（未登记残留，如升级前注入）：创建/写入路径拒绝该 pointer（账本即占用权威，I-K4）；启动对账发现时按孤儿密钥保守处理（对齐 §5.3.3 staged 规则：无法确认归属不得销毁，登记暴露等待处置）；
  - 两种不一致均计数并进入健康暴露，**不得静默自愈**。
- **长期失败告警**：`attempt_count` ≥ 阈值（如 5）或行滞留（pending_destroy/abandoned/staged/aftercare 残留）超时限（如 5 分钟）→ 结构化日志升级 `warn/error`（仅 persona/pointer/错误码/状态元数据）＋ daemon 内部健康探针暴露计数；不新增公开 API。
- **启动对账**：覆盖 pending_destroy/destroying/reclaiming 续跑、staged/abandoned 回收（经 reclaiming 独占权）、aftercare 残留续跑（D3 顺序＋claim fencing）、一致性检测；不阻塞 readiness（§6.3）。
- **多 worker 竞争**：K-A 单进程；`claim_generation` fencing 已使并发 claim 互斥安全；跨进程多 worker 归 D1 生产化（§11）。
- **进程重启**：租约/generation/attempt 状态全部以账本行为准恢复，无内存态依赖；A 类缓存随重启自然清空。

#### 5.3.10 KeyProvider keyPointer 命名空间契约（R5 新增，响应复审阻断项 3）

**【代码事实】KeyProvider 为 Persona 隔离命名空间——方案 B 成立**：

- 全部接口以三元组复合键 `personaId + domain + pointer` 定位：`compositeKey`（[key-provider.ts L121-L139](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L121-L139)），`createMemoryKeyProvider` 的 keys/tombstones Map/Set 均按复合键存取（[L142-L249](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L142-L249)）；
- `resolveKey` 对"pointer 存在但归属其他 persona"显式返回 `memory_key_scope_mismatch`（[L158-L191](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L158-L191)）——即同一 pointer 字符串在不同 persona 下是**不同密钥槽位**，provider 原生区分并拒绝跨 persona 取钥；
- `invalidate(input)` 按请求中的 personaId＋domain＋pointer 精确失效（[L193-L204](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L193-L204)）；`invalidateDomain(input)` 按 `personaId + domain` 前缀批量失效（[L206-L226](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/crypto/key-provider.ts#L206-L226)）——两者均不触碰其他 persona 的同名 pointer；
- 调用链 Persona 身份传递：memory-graph 服务层加密/解密/失效均从内容行 `persona_id` 取值并显式传入 provider（E3/E5 既有契约）。

**裁决（方案 B，OD-17）**：

1. 唯一索引维持 `(persona_id, domain, key_pointer)`（§5.3.1）——同 persona 同 pointer 全局唯一；跨 persona 同 pointer 合法且互不影响；
2. 新写入拒绝同 persona 同 pointer 重复（唯一索引＋账本双重检查，I-K1/I-K4）；
3. **invalidate 严格 persona 隔离为实施证明项**：R1-B1 测试矩阵必须包含跨 persona 同 pointer 隔离测试——persona A invalidate 后 persona B 同 pointer 仍可正常解密；`invalidateDomain` 不影响其他 persona（§5.4）；
4. 迁移审计修订（§8.2）：跨 persona 同 pointer **不再判为共享密钥/阻断项**（合法隔离命名空间）；共享判定仅限**同 persona** 内跨行/跨表复用。

R4 中"唯一索引 vs 跨 persona 审计"的矛盾就此消除：索引与审计均以 persona 作用域为准，与 provider 真实契约一致；不存在"只改索引不改语义"的情况。

#### 5.3.11 aftercare 完整租约与持久退避协议（R7 修订：锁后采样＋最后一步直接 DELETE）

`memory_forget_aftercare` 的**全部写入口（无一例外）**均携带 generation CAS；**时间基准 `now` 在各自事务取得写锁之后采样一次**（R8，与 §5.3.3 同一时钟源与一致租约边界：禁止使用等待写锁前取得的旧时间；aftercare 的领取/续租/失败释放为单条条件 UPDATE，不存在分步资格读取，采样在其执行前于锁内完成且只采样一次）；时间单位与全表 `now` 注入来源统一（实施时核对现有存储时间单位并全表一致，不混用秒/毫秒）；租约长度 `lease_duration`（候选 60s）、退避参数（`base` 候选 30s、`max` 候选 5min）、告警阈值（候选 `attempts >= 5`）均为配置常量，实施前经测试校准。

**退避字段语义（R6 新增，持久化）**：

- `next_attempt_at`：下一次允许领取时间；初始行（forget 事务内写入）为 NULL（首次任务立即可领取）；失败释放写入 `now + backoff(attempts)`；领取/接管置 NULL；
- `last_error_code`：最近一次失败的受控内部错误码（仅元数据，不含正文/密钥/密文）；`last_failed_at`：最近一次失败时间；
- `backoff(n) = min(base * 2^(n-1), max)`（n 为失败后的 attempts 值）；
- 退避只限制"领取"，不限制已持有有效租约的 worker 续租/清位/删行；
- 时间单位：`claimed_at`、`next_attempt_at`、`last_failed_at` 与账本 `created_at/updated_at/claimed_at` 同单位，由统一 `now` 注入提供。

**统一领取条件（首次领取与过期接管共用同一谓词、同一仓储函数；运行期后处理与启动对账共用）**：

```
steps_pending 非空（枚举 CHECK 保证）
AND (claimed_by IS NULL OR claimed_at < now - lease_duration)
AND (next_attempt_at IS NULL OR next_attempt_at <= now)
```

- 首次任务：`claimed_by IS NULL` 且 `next_attempt_at IS NULL` → 立即可领取；
- worker 崩溃：租约过期后可接管（崩溃行 `next_attempt_at` 通常为 NULL；若此前失败释放已写入退避时间，则**过期接管同样不能绕过 `next_attempt_at <= now`**）；
- worker 主动报告失败：释放 claim 并写入 `next_attempt_at`；退避未到期时运行期 worker 与启动对账均不可领取；
- 到期后：`next_attempt_at <= now` 且无有效租约 → 可重新领取（generation 前进）。

| 写入口 | 原子条件（单行 UPDATE/DELETE） | 同事务字段变更 | 语义 |
| :--- | :--- | :--- | :--- |
| 首次领取 / 过期接管 | `WHERE (claimed_by IS NULL OR claimed_at < now - lease_duration) AND (next_attempt_at IS NULL OR next_attempt_at <= now)`（`steps_pending` 非空由枚举 CHECK 保证） | `claimed_by=自身`、`claimed_at=now`、`claim_generation+1`、`next_attempt_at=NULL` | 领取/接管后成为唯一责任主体；generation 前进使旧 worker 写权作废 |
| 续租 | `WHERE claimed_by=<自身> AND claim_generation=<本代>` | `claimed_at=now` | 仅当前持有者可续；旧代失败；不改 attempts/`next_attempt_at` |
| 清除步骤位（**仍有剩余步骤**） | `WHERE claim_generation=<本代> AND claimed_by=<自身>`（CAS 本代＋本人） | `steps_pending` 更新为**非空剩余步骤集合**（如 `'derived,checkpoint' → 'checkpoint'`）；**不增加 attempts、不写 `last_error_code`、不设 `next_attempt_at`** | 成功完成一步不记失败；仍在同代 claim 下按 D3 顺序继续下一步；**不得更新为空/空字符串** |
| **最后一步完成（删除任务行，R7）** | **同一事务内直接** `DELETE FROM memory_forget_aftercare WHERE persona_id=? AND erase_epoch=? AND claim_generation=<本代> AND claimed_by=<自身>`（CAS 本代＋本人） | DELETE 任务行（无先前 UPDATE） | 终局清理：**不得先 UPDATE 成空步骤集合再 DELETE**（`steps_pending` CHECK 禁止空值，空集合 UPDATE 必然被 SQLite 拒绝）；DELETE 0 行 = CAS 失败（旧代/已被接管）→ 安全放弃，不视为成功；DELETE 抛错/提交失败 → 事务回滚，任务行与 `steps_pending` 原样保留，可安全重试；旧 generation 不能删除新 worker 的任务 |
| 失败释放 | `WHERE claim_generation=<本代> AND claimed_by=<自身>` | `claimed_by=NULL`、`claimed_at=NULL`、`attempts=attempts+1`、`last_error_code=<受控码>`、`last_failed_at=now`、`next_attempt_at=now + backoff(attempts+1)`、**保留 `steps_pending`** | 释放 claim 并持久化退避；达到阈值按 §5.3.9 告警，但**保留 pending 任务、不静默删除**，继续按 max 间隔重试 |
| attempt / 错误 / 退避字段更新 | 仅通过失败释放（同 CAS）路径写入 | 同上 | 全入口覆盖，无正常路径豁免；旧 worker 不能修改 `last_error_code`/`next_attempt_at`/`attempts` |

- **旧 worker 防护**：旧 worker 恢复后任何写入口（续租、清位、删行、释放、attempt 更新）因 `claim_generation != <其代>` 或 `claimed_by != 自身` 而 0 行命中；不得使用旧 generation 修改任务状态、清除步骤、删除任务，或改写 `last_error_code`/`next_attempt_at`；
- **崩溃恢复**：崩溃行在租约到期后（且满足退避时间）可被启动对账或运行期后处理接管，不永久卡住；
- **启动恢复**：不阻塞 readiness（§6.3）；只领取满足统一领取条件的任务；未到 `next_attempt_at` 的任务保留 pending 状态等待到期，到期后可重新领取；**重启不重置 attempts / `last_error_code` / `last_failed_at` / `next_attempt_at` / `claim_generation`**（全部为持久字段）；
- DDL 约束兜底（§5.3.1）：claim 成对；`claimed_by IS NOT NULL → next_attempt_at IS NULL`；`last_error_code IS NOT NULL → attempts > 0 AND last_failed_at IS NOT NULL`；`steps_pending` 枚举非空；`claim_generation >= 0`、`attempts >= 0`。
- **最后一步完成的原子语义（R7，响应 R6 复审阻断 R7-2）**：
  1. 仍有步骤未完成 → 使用本代＋`claimed_by` CAS 更新为剩余非空集合；
  2. 完成记录显示已无剩余步骤（最后一步在本次执行中完成）→ **在同一事务内直接** `DELETE` 任务行（条件 `claim_generation=<本代> AND claimed_by=<自身>`），不执行任何 `UPDATE steps_pending`；`steps_pending` 的 CHECK 使空值 UPDATE 不可能成功，DDL 与协议互证；
  3. 删除失败安全重试：DELETE 命中 0 行（代际不符/已被接管）→ 放弃并记录（非错误升级）；DELETE 事务抛错/提交失败 → 事务整体回滚，任务行、`steps_pending`、claim 字段保持事务前状态，下一轮可被当前或新 worker 重新领取并重试；不出现"步骤已清空但任务行残留"的中间态；
  4. 旧 generation 不能删除新 worker 的任务：DELETE 条件含 `claim_generation=<本代> AND claimed_by=<自身>`，旧代 0 行命中；并发最后一步完成/接管由写锁串行化，仅一方成功（先完成者删行，接管者领取条件因行不存在失败；先接管者 generation 前进，旧代删行 0 行命中）。

### 5.4 R1-B1 范围、文件与测试

| 类型 | 内容 |
| :--- | :--- |
| Migration（候选 `0014`） | 账本表 ＋ `memory_forget_aftercare` ＋ 2 个内容表 partial unique index（编号待 OD-5(R8)/OD-1 批准） |
| Persistence | `expected-schema.ts`；新账本仓储（登记/状态转移/claim/扫描/补偿查询）；`memory-nodes.ts`/`memory-fragments.ts`/`memory-encode-batches.ts` 写入路径接入账本与唯一性校验 |
| memory-graph | `key-provider` 保持；`memory-graph-service.ts` 的 create/replace 接入 staged/active/pending 协议（本批仅协议落地，全面接入在 R1-B2 逐路径完成并回归） |
| 测试 | 账本状态机全转移（含 staged→abandoned、staged→reclaiming、CHECK 七状态负例＋owner/claim 成对约束负例）、**reclaiming 竞态核心测试**（staged→reclaiming 与 staged→active 原子互斥两种顺序；未取得 reclaiming 先 invalidate 被拒——时序铁律负例；owner 在 reclaiming 后恢复升级失败且内容未写入）、**staged→active 激活竞态与时间线性化（R8 修订，T-R8-1 至 T-R8-4 为必测验收项）**：①owner 正常提交激活成功；②owner 终止后回收成功；③激活与回收同时发生仅一方成功；**T-R8-1 等待写锁期间租约过期**：激活事务开始等待写锁时租约仍有效、等待期间租约过期，获锁后才完成读取/非时间检查再采样 `now` → **激活拒绝**（不得使用等待前旧时间激活）；**T-R8-2 读取 ledger / 非时间资格检查期间租约过期**：取得写锁时租约仍有效，测试时钟在读取 ledger 或完成非时间资格检查期间推进到租约过期之后，完成非时间资格检查后才采样 `now` → **激活拒绝**（该测试必须证明时钟采样发生在 ledger 读取和非时间资格检查之后，而非只验证最终返回值）；**T-R8-3 采样有效、CAS/提交前过期**：完成非时间资格检查后采样 `now` 时租约有效，随后在 CAS 或提交前推进测试时钟越过到期时刻 → **本次激活仍成功**（线性化点已在有效租约期间通过）；**T-R8-4 采样时恰好等于到期时间**：`reservation_expires_at === now` → 按现有 `>=` 边界**允许激活**（不得擅自改成严格大于）；④c 采样时已过期→拒绝；⑤回收取得 reclaiming 后 owner 旧调用激活失败；⑥回收 worker 崩溃后恢复续跑；⑦owner 恢复后不能绕过 reclaiming 重新激活；另含 激活事务回滚→staged 可再次被合法 owner 激活或回收、回收事务回滚→staged 可被激活或再次回收、owner 存活判定（E5 同步链租约/E3 操作上下文租约）、并发 claim 与 `claim_generation` fencing（旧代写入被拒，覆盖 attempt/回退/完成/异常全部写入口）、staged 孤儿补偿（含失败注入/重启）、崩溃窗口矩阵（§5.3.3 每行，含 reclaiming、激活失败、激活回滚、回收回滚窗口）、**两类销毁来源终态（R6，阻断项 1）**：①内容密钥 `active → pending_destroy → destroying → destroyed('content')` 真实 SQLite DDL CHECK 通过；②孤儿密钥 `staged → reclaiming → destroyed('orphan')` 通过；③`abandoned → reclaiming → destroyed('orphan')` 通过；④销毁来源与 owner 字段不匹配的组合被 CHECK 拒绝（如 `destroyed` + `origin='orphan'` + owner 非空、`destroyed` + `origin='content'` + owner 为空、`reclaiming` + `origin='content'`）；⑤`destroyed` 行不能被重新激活或重新分配（账本无 `destroying/destroyed → active` 路径，唯一索引拒绝同 pointer 新 INSERT）；⑥终态溯源字段（origin/owner/reservation_owner）不能被旧 worker 清除或覆盖；⑦账本无 DELETE 清理入口；aftercare 持久标记与启动续跑（D3 顺序断言）＋**aftercare 退避与租约全入口（R6，阻断项 3）**：①首次任务立即可领取；②主动失败后同事务写入 attempts/last_error_code/last_failed_at/next_attempt_at 且保留 steps_pending；③退避未到期时运行期 worker 不能领取；④退避未到期时启动对账不能领取；⑤到期后可重新领取；⑥worker 崩溃后租约到期可以接管；⑦崩溃接管仍尊重 next_attempt_at；⑧旧 generation 不能修改 last_error_code/next_attempt_at/attempts 或清位删行；⑨连续失败达阈值后任务保留且告警（不静默删除）；⑩重启后 attempts/错误码/失败时间/退避时间/claim_generation 保持；⑪成功完成一步不被计为失败（attempts 与 next_attempt_at 不变）；**aftercare 最后一步完成与锁后采样（R7，阻断 R7-1/R7-2）**：①仍有剩余步骤→CAS 本代+claimed_by UPDATE 为非空剩余集合；②最后一步→同一事务直接 CAS DELETE 删行（无 UPDATE 空集合）；③真实 SQLite：尝试 UPDATE steps_pending 为空集合被 CHECK 拒绝；④旧 generation DELETE 0 行，不删除新 worker 任务；⑤最后一步完成与接管/重领取并发→写锁串行化仅一方成功、无重复删行；⑥DELETE 事务抛错回滚→任务行与 steps_pending 原样保留，重试成功；⑦领取/续租/失败释放的 `now` 为锁后采样（构造等待写锁期间越过租约/退避边界的场景，断言不基于旧时间误领取）；另含 A 类隔离闭环（失效失败→读取不返回旧内容→重建解除）、**跨 persona 同 pointer 隔离（R5，阻断项 3）**：persona A invalidate 后 B 同 pointer 正常解密、invalidateDomain 不越界、唯一索引/同表跨表占用、I-K1 防重用（pending/destroyed keyId 再分配被拒）、未登记 key_id 写入被拒、重复遗忘语义（§5.3.8）、账本/Provider 不一致 fail-closed、旧数据同 persona 重复审计与回填、金丝雀 |
| 验收关口 | **R1-B1 独立审查通过后，R1-B2 才可开工**（对应审查“审查关口”要求） |

---

## 5b. R1-B2 — 内容生命周期接入

### 5b.1 范围

在 R1-B1 协议验收后，把账本与唯一性校验接入全部内容生命周期路径并完成契约收紧：

| 路径 | 接入内容（【设计建议】） |
| :--- | :--- |
| `replaceNodeContent`（[L772-L824](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L772-L824)） | 新 key staged→active；旧 key 同事务 `pending_destroy`；强制新旧不同（OD-4）；CAS 失败不写；提交后销毁失败由账本续跑 |
| `forgetFragment` / `forgetNodeFragments`（[L902-L963](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L902-L963)） | 单事务原子（§5.3.5）；消除部分成功 |
| `updateNode`（[L652-L770](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L652-L770)） | payload 替换/清空同事务转旧 key `pending_destroy`；复用旧 keyId 拒绝；**contentEpoch 语义不变**（E3 R1），但必须完成 §5b.3 缓存一致性审计 |
| `deleteNode`（[L826-L830](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/service/memory-graph-service.ts#L826-L830)） | **遇 fragments 存在时拒绝**（OD-6 采纳审查建议：拒绝而非静默级联，避免遗留；内部错误码＋既有对外信封）；节点 payload key 同事务转 `pending_destroy`；无 fragments 时方可删除 |
| 直接仓储写入 / E5 批量写 | `memory-encode-batches.ts` 与仓储层强制账本检查（防绕过服务层）；E5 staged 协议全链路 |
| E3 契约 | 共享 pointer 收紧后的错误面（内部码＋既有信封）、README/契约说明、旧测试更新（OD-4） |

### 5b.2 R1-B2 测试范围（要点）

- 共享 pointer 旧契约场景（同节点两 fragment 共享 `KEY_1`，[forgetting.test.ts L203-L217](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/test/forgetting.test.ts#L203-L217)）按新契约行为更新并验证拒绝路径。
- 全路径失败注入：DB 提交前后、invalidate 前后、进程重启；验证无“已删行无账本记录”“销毁任务丢失”“pending 期间被重用”状态。
- 并发：独立连接下同表/跨表 keyId 竞争、替换与删除竞争、pending 期间新内容分配被拒。
- E5 回归（正常编码/失败清理）、E7B 替换回归、真实 Daemon HTTP E2E、金丝雀扫描。

### 5b.3 `updateNode` contentEpoch / 缓存一致性审计（响应审查意见 OD-6 提醒）

【代码事实】

- `updateNode` 替换 payload 不 bump `contentEpoch`（E3 R1 既有裁决）；E6 读服务为**每次请求无状态**编排，请求内 `nodeViews` Map 不跨请求留存明文（[read-service.ts L14-L16](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/read-service.ts#L14-L16)、[L155-L212](file:///f:/6/Soul_Harness_2.0/packages/runtime/src/memory/read-service.ts#L155-L212)）。
- memory-graph 内存向量索引为易失缓存，按 persona epoch / 内容元数据组织并支持 `invalidatePersona`（[vector-index.ts](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/src/index/vector-index.ts)）。

【待验证】向量索引/未来派生缓存的条目键是否包含 `contentEpoch` 或 `keyId`/`payload_enc` 指纹；若仅按 persona epoch 失效，`updateNode` 替换 payload（epoch 不变、contentEpoch 不变）可能使缓存继续提供**旧明文/旧向量**。

处理约定（写入 R1-B2 开工前置）：

1. R1-B2 实施前完成只读审计并给出结论（缓存键构成、失效条件）；
2. 若确认存在“payload 替换后旧缓存仍可读”的不一致：**不得**为掩盖而维持旧行为——提交 Owner Decision 重新裁决 `updateNode` 是否需要 bump `contentEpoch`（或缓存键改造），批准后方可实施；E3 R1“不 bump”语义的任何改变都必须是正式裁决（OD-6 修订项）；
3. 若确认无不一致（例如向量缓存按节点行重算或含 contentEpoch），审计证据写入测试与文档。

### 5b.4 R1-B2 验收标准

- I-K1–I-K4 在全部路径成立；销毁一个内容对象的密钥不误伤其他内容（A 契约下共享创建被拒绝，存量经审计处理）；替换/删除成功后旧密钥不因异常路径永久失去销毁机会；`updateNode`/`deleteNode` 语义按 OD-6 落地且缓存审计闭合；E5/E7B 回归与真实 E2E、CI 全绿。

---

## 6. R1-C — 遗忘后处理与故障恢复

### 6.1 范围与文件

- `packages/memory-dynamics/src/service.ts` `forgetPersona` 后处理重写；
- `forgetPersonaRecordsInTx`（[erasure-tombstones.ts L157-L241](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/repositories/erasure-tombstones.ts#L157-L241)）：删除前收集该 persona 全部主观 `key_id`，同一事务把对应账本行转 `pending_destroy`（复用 R1-B1）；
- 启动对账入口（daemon 内部，不新增公开路由/错误协议）；
- 真实 derived invalidator 接入评估（§6.4）；
- 文档：`memory-dynamics/README.md` 修正旧顺序与“重复遗忘幂等”表述。

### 6.2 后处理顺序与确定性错误映射（【设计建议】，依 D3 与审查意见 5）

提交后独立尝试顺序：**密钥失效 → 派生索引失效 → WAL checkpoint**；任一步失败不跳过其余步骤；每步结果 `{step, ok, internalErrorCode?}` 全量记录。

- 失败组合的固定对外映射（不新增公开错误码；沿用 [memory-forget.ts L52-L68](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/routes/memory-forget.ts#L52-L68)）：

| 失败组合 | 对外返回 | HTTP |
| :--- | :--- | :--- |
| 全部成功 | 成功 | 200 |
| 仅 checkpoint 失败（key/derived 均成功） | `unavailable` | 503 |
| key 或 derived 任一失败（checkpoint 无论成败） | `internal_error` | 500 |
| 多项失败 | 同上行优先级：`internal_error` 优先于 `unavailable`；**完整内部失败集合**写结构化日志，不得只报第一个错误 | 500 |

- 结构化元数据日志：personaId、epoch、每步 ok/内部错误码、账本 pending 数量；不含正文/密钥/密文/路径。
- **只有全部后置步骤成功才返回 200**；数据删除/epoch 已提交是事实，不因后处理失败回滚。
- R3 补充：checkpoint/derived 失败的对外映射不变，但恢复**不再依赖"下一次 forget"**——forget 事务内已写 `memory_forget_aftercare` 持久标记（§5.3.6），启动对账必然续跑；对外信封与字段零新增（OD-12），对账续跑只在内部日志与元数据中体现。
- R4 补充（响应复审问题 B）：启动对账/恢复流程与运行期后处理遵守**同一 D3 顺序**（key → derived → checkpoint），不因进入恢复流程改变步骤优先级（OD-7 批准条件，§6.3 已统一）。

### 6.3 启动对账边界（R4 修订，响应复审阻断项 3 问题 A/B 与 aftercare 并发缺口）

- 启动对账**不阻塞 Daemon readiness**：对账为后台步骤；启动日志输出 pending/destroying/reclaiming/staged/abandoned 账本行与 aftercare 残留行计数。
- 对账职责清单（R4 修订）：
  1. 账本 `pending_destroy`/`destroying`/`reclaiming` 行续跑（claim → invalidate → destroyed，`claim_generation` fencing CAS）；
  2. `abandoned` 行与 `staged` 行回收：经 `reclaiming` 取得独占回收权（§5.3.2/§5.3.3 持久事实核查），满足前置条件才回收，否则保留并暴露；
  3. `memory_forget_aftercare` 残留行：按 **D3 顺序**处理——先 B 类 derived，后 checkpoint TRUNCATE（事务外原语）；每步成功后条件清位（仍有步骤→CAS 更新为非空剩余集合；**R7：最后一步→同一事务内直接 CAS DELETE，禁止先清空再删行**）；
  4. 账本/KeyProvider 不一致检测与暴露（§5.3.9，fail-closed，不自愈）。
- **aftercare 租约与持久退避（R7 协议化，§5.3.11）**：全部写入口携带 generation CAS；**`now` 为取得写锁后的事务内采样**（R7）；统一领取条件 `(claimed_by IS NULL OR claimed_at < now - lease_duration) AND (next_attempt_at IS NULL OR next_attempt_at <= now)`（首次领取与过期接管共用同一谓词、同一仓储函数）；续租、清位、失败释放均 CAS 本代＋本人；**最后一步完成同一事务直接 CAS DELETE（R7）**；失败释放同事务写 `attempts/last_error_code/last_failed_at/next_attempt_at` 并保留步骤位；成功清位不计失败。**启动对账规则**：(1) 不阻塞 Daemon readiness；(2) 只领取满足租约与退避条件的任务；(3) 尊重 `next_attempt_at`——未到重试时间的任务保留 pending 状态等待到期；(4) 到期后可重新领取（generation 前进）；(5) 重启不重置 `attempts/claim_generation/last_error_code/next_attempt_at`。运行期 forget 后处理与启动对账经同一 claim 谓词互斥，旧处理者任何写入被拒。
- checkpoint 时序：在 D3 顺序下位于最后（先 derived 后 checkpoint）；对账不阻塞 readiness；TRUNCATE 失败（busy）按退避重试，持续失败按 §5.3.9 暴露。
- A 类缓存隔离的跨重启语义：隔离标志随进程消失；重启后缓存为空、重建以权威库为准，天然恢复；进程存活期由 I-K7 闭环覆盖（§5.3.6）。
- 清理任务持续失败：按 §5.3.2/§5.3.9 阈值升级日志级别并暴露内部健康状态；**不静默忽略 pending 销毁任务**。
- 对账重试幂等：invalidate（I-K3）、B 类 derived（幂等接口）、checkpoint（事务外可重跑）、aftercare 清位（CAS 本代的条件更新）。
- 重试 ≠ 请求幂等：清理任务续跑不重复 bump epoch；再次调用 `forgetPersona` 仍会 `epoch+1`（既有 D4 口径不变，§5.3.8）。

### 6.4 派生索引真实接入验证（OD-8，响应审查“不能只用 spy”）

【代码事实】daemon 未传 `derivedIndexes`（no-op）；memory-graph 易失向量索引支持 `invalidatePersona`。

R1-C 验收要求：先审计真实读取路径的缓存构成（含 §5b.3 结论），再决定接入方式；E2E 必须以**真实读取行为**断言遗忘后不再返回旧内容（读取结果为空/不可解），spy 仅作为失败注入的辅助手段，不作为唯一证据。若 K-A 下确无持久缓存需要注册，如实记录该事实并以真实 E2E 读取路径证据替代。

### 6.5 R1-C 测试与验收

- 失败注入矩阵：key/derived/checkpoint 单步失败、两/三项同时失败、提交后崩溃（事务提交后、各步骤前后）、A 类缓存隔离（I-K7）触发与解除；断言每步均被独立尝试、失败集合全量记录、对外映射符合 §6.2、金丝雀零命中。
- 重启恢复：pending/destroying/reclaiming 账本行续跑至 destroyed；aftercare 按 **D3 顺序**续跑且 claim fencing 生效（旧处理者清位被拒）；数据/epoch 不重复变更；§5.3.3 各窗口覆盖。
- 真实 Daemon HTTP E2E（真实 Store/SQLite/Migration/HTTP）；不把单元通过等同于生产级真实遗忘通过。

---

## 7. 横向事务、并发与失败恢复设计

### 7.1 事务边界总表（R2/R3 修订）

| 操作 | 当前边界（【代码事实】） | R1 目标边界（【设计建议】） |
| :--- | :--- | :--- |
| Event 接受 | admission 只读 ＋ commitP1Envelope 独立写，写事务不含 epoch 读 | admission 捕获 epoch ＋ 写事务内重读确认，不一致拒绝（R1-A） |
| 批量编码 | 写事务内复核 persona/event/TTL/节点 | ＋ accepted_epoch 校验（R1-A）＋ 账本 staged→active ＋ 唯一性校验（R1-B1/B2） |
| replaceNodeContent | updateCas 独立事务 → 后置 invalidate | 更新＋旧 key pending_destroy 同事务；新 key staged→active；销毁由账本续跑（R1-B2） |
| forgetFragment(s) | 逐条独立删除 → 统一 invalidate | 单事务原子删除＋账本转移（R1-B2） |
| forgetPersona | 单写事务删除/墓碑/epoch；后处理 throw 短路 | 事务内＋账本 pending_destroy；提交后独立尝试 key→derived→checkpoint（R1-C） |
| 密钥销毁执行 | 无恢复 | 账本状态机 reclaiming/claim（`claim_generation` fencing，先取回收权再 invalidate）/invalidate/destroyed ＋ aftercare（claim fencing，D3 顺序）＋ 启动对账（R1-B1/C） |

### 7.2 并发与锁语义

- 全部写事务 `BEGIN IMMEDIATE`（[coordinator.ts L273-L317](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/tx/coordinator.ts#L273-L317)）；禁嵌套；并发测试用独立连接/可控同步点证明真实写锁串行化。
- **激活/回收线性化（R8）**：`staged → active` 与 `staged → reclaiming` 竞争同一账本行、同一写锁串行化；严格顺序：**取 `BEGIN IMMEDIATE` 写锁 → 锁内读取账本 → 完成全部非时间资格检查 → 立即调用注入同步时钟采样唯一 `now` → 租约判断 → 同一 `now` 执行 CAS → 提交**（§5.3.3）；**线性化点 = 持写锁且完成全部非时间资格检查后取得 `now` 的时刻**（不是「完成租约检查时」也不是「CAS 成功时」）；采样时租约有效则 CAS/提交前现实时间越过到期点不改变结果，采样时已过期则拒绝（含等待写锁期间、读取/非时间检查期间过期）；**禁止使用等待写锁前、读取账本前或非时间资格检查完成前取得的旧时间**；回收方先提交 reclaiming 后，旧 owner 激活 CAS 因 `state != 'staged'` 失败。
- 事务内禁止 IO/模型调用（E5 约定）；账本登记为本地 SQLite 写，属允许范围；时间基准 `now` 在取得写锁后、非时间资格检查完成后由注入同步时钟采样一次（内存读取，非 IO；采样后不得插入网络/异步等待/外部 IO；§5.3.3 严格顺序与时钟契约）。
- 故障注入覆盖：事务 COMMIT 前（回滚）、COMMIT 后、invalidate 前/后、derived 前/后、checkpoint 前/后、启动对账中；激活事务回滚/回收事务回滚（R6）。

### 7.3 错误协议边界

- 既有公开信封码（【代码事实】：`conflict` 409、`internal_error`、`unavailable`、`invalid_request`、`not_found`、`rate_limited` 等，[errors.ts](file:///f:/6/Soul_Harness_2.0/apps/soul-daemon/src/api/errors.ts#L17-L45)）；R1-A 拒绝复用 `conflict`；R1-B/B2/C 对外仅用既有码映射；内部错误码新增（如 key 所有权冲突、pending 不可重用拒绝）受 OD-12 约束：**可新增内部码，不得新增公开 API 错误码或信封字段**。

### 7.4 R8 全局一致性复核清单（逐项可验证 SQL / 约束）

| # | 复核项 | 可验证条件 / 结论 | 依据 |
| :--- | :--- | :--- | :--- |
| 1 | DDL CHECK 与七状态 owner 语义表一致 | 成对约束：`CHECK ((owner_kind IS NULL)=(owner_id IS NULL))`、`CHECK ((claimed_by IS NULL)=(claimed_at IS NULL))`；逐状态条件：`staged/abandoned`: `destruction_origin IS NULL ∧ owner NULL ∧ reservation_owner NOT NULL ∧ reservation_expires_at NOT NULL ∧ claim NULL`；`reclaiming`: `origin='orphan' ∧ owner NULL ∧ reservation_owner NOT NULL ∧ reservation_expires_at NULL ∧ claim NOT NULL`；`active`: `origin IS NULL ∧ owner NOT NULL ∧ reservation NULL ∧ claim NULL`；`pending_destroy`: `origin='content' ∧ owner NOT NULL ∧ reservation NULL ∧ claim NULL`；`destroying`: `origin='content' ∧ owner NOT NULL ∧ reservation NULL ∧ claim NOT NULL`；`destroyed`: `(origin='content' ∧ owner NOT NULL ∧ reservation NULL ∧ claim NULL) ∨ (origin='orphan' ∧ owner NULL ∧ reservation_owner NOT NULL ∧ reservation_expires_at NULL ∧ claim NULL)` ——与语义表逐字段一致 | §5.3.1 |
| 2 | 两类 destroyed 路径都能合法完成 | content：`active → pending_destroy(origin='content', owner 保留) → destroying → destroyed(origin='content', owner 保留)` 每步行 CHECK 合法；orphan：`staged/abandoned → reclaiming(origin='orphan', owner NULL, reservation_owner 保留) → destroyed(origin='orphan', owner NULL, reservation_owner 保留)` 每步行 CHECK 合法；两条路径均不虚构 owner | §5.3.1/§5.3.2 |
| 3 | 两类销毁来源均保留不可重用证据 | 可分配性判定 `SELECT 1 FROM memory_key_ledger WHERE persona_id=? AND domain=? AND key_pointer=?`——行存在（含 destroyed 两支）即不可分配；`ux_ledger_persona_pointer` 唯一索引拒绝同 pointer 新行；账本无 `DELETE`、禁止 `INSERT OR REPLACE`/UPSERT；destroyed 两支均保留 `destruction_origin` 溯源 | §5.3.1/§5.3.2 |
| 4 | 所有状态转换都有合法入边、CAS 和恢复路径 | 转移 CAS 逐条：→active `WHERE state='staged' AND reservation_owner=? AND reservation_expires_at>=?`；→reclaiming `WHERE state='staged' AND reservation_expires_at<?` 或 `WHERE state='abandoned'`；reclaiming 重 claim `WHERE state='reclaiming' AND claimed_at<?-lease`；reclaiming→destroyed `WHERE state='reclaiming' AND claim_generation=? AND destruction_origin='orphan'`；active→pending_destroy `WHERE state='active' AND owner_id=?`；claim `WHERE state='pending_destroy' OR (state='destroying' AND claimed_at<?-lease)`；destroying→destroyed/→pending_destroy `WHERE state='destroying' AND claim_generation=?`；destroyed 无出边。入边：staged(INSERT)、abandoned(←staged)、reclaiming(←staged/abandoned/自)、active(←staged)、pending_destroy(←active/destroying)、destroying(←pending_destroy/自)、destroyed(←reclaiming/destroying)；上列出现 `?` 或 `<now>` 的比较值均为**本事务取得写锁、完成锁内读取与非时间资格检查后采样的 `now`**（R8） | §5.3.2 |
| 5 | 激活与回收的线性化点唯一且一致（R8 时间采样顺序） | 两者均在 `withWrite` 回调内执行严格顺序：`BEGIN IMMEDIATE` 成功 → **读行 → 完成全部非时间资格检查 → `const now = clock()`**（采样一次，内存读取非 IO）→ 租约判断 → 同一 `now` 执行 CAS（`updated_at`/`claimed_at` 同值）；**线性化点 = 该采样时刻**；互斥谓词：激活 `reservation_expires_at >= ?` 与回收 `reservation_expires_at < ?`，`?` 均为各自采样值、同一时钟源，同一行不可能同时满足；等待锁期间、读取/非时间检查期间过期的租约在采样时必然 `< now` 被拒（不存在采样早于读取/资格检查的路径）；回收提交后激活 CAS 因 `state!='staged'` 0 行命中 | §5.3.2/§5.3.3/§7.2 |
| 6 | lease 过期、事务回滚和 worker 崩溃的处理没有矛盾 | 等待写锁期间过期 → 完成读取/非时间检查后采样 `reservation_expires_at < now` → CAS 0 行、staged 保留；读取/非时间检查期间过期 → 同被拒（T-R8-2）；采样时有效 → 成功且 CAS/提交前不重采样/不重读时钟（T-R8-3）；`=== now` → `>=` 允许（T-R8-4）；激活回滚 → staged 原状；回收回滚 → 原状；worker 崩溃 → 租约过期且满足 `next_attempt_at` 条件即可接管 | §5.3.3 窗口表/§5.3.11 |
| 7 | aftercare claim、接管、续租、成功、失败释放均使用 generation CAS | 领取/接管：`WHERE (claimed_by IS NULL OR claimed_at<? - lease_duration) AND (next_attempt_at IS NULL OR next_attempt_at<=?)` + `claim_generation=claim_generation+1`；续租/清位/删行/失败释放：`WHERE claim_generation=? AND claimed_by=?`；attempt/错误/退避字段仅经失败释放同 CAS 写入 | §5.3.11 |
| 8 | 退避状态跨重启保留 | `next_attempt_at`/`last_error_code`/`last_failed_at`/`attempts`/`claim_generation` 为持久列；启动对账不执行任何重置语句；领取谓词始终含 `(next_attempt_at IS NULL OR next_attempt_at <= ?)`；DDL `CHECK (claimed_by IS NULL OR next_attempt_at IS NULL)`、`CHECK (last_error_code IS NULL OR (attempts > 0 AND last_failed_at IS NOT NULL))` 兜底 | §5.3.1/§5.3.11/§6.3 |
| 9 | 运行期与启动对账共用同一领取条件 | 统一谓词由同一仓储函数/单处 SQL 提供，运行期后处理与启动对账复用；不存在两套领取条件 | §5.3.11/§6.3 |
| 10 | D3 顺序仍为 key invalidation → derived invalidation → WAL checkpoint | §6.2 映射与 §6.3 职责 3 同序：key → derived → checkpoint（checkpoint 在 derived 之后、事务外 TRUNCATE）；R6 未改动该顺序 | §6.2/§6.3 |
| 11 | OD-1 至 OD-17 状态与 R8 修订一致 | §10.3 逐项：OD-5/OD-14/OD-16 更新为「R8 已关闭 R7 复审阻断、待独立复审」（R7 修订结果见 §13.6，R8 见 §13.7）；OD-1–OD-4/OD-7/OD-15/OD-17 状态不变；OD-6/OD-8/OD-13 保持待审计/待验证；OD-9 仍需单独批准；OD-17 维持需批准 | §10.3/§13.6/§13.7 |
| 12 | P3 冻结的生产级真实遗忘边界没有变化 | 账本/aftercare 声明为 K-A 非生产权威（§5.3.7）；D1 外部密钥状态/恢复对账/生产化范围未变（§11）；未修改 P3 或其他冻结文档 | §5.3.7/§11 |
| 13 | aftercare 最后一步完成原子语义（R7） | 仍有剩余步骤：`UPDATE ... SET steps_pending=<非空剩余> WHERE persona_id=? AND erase_epoch=? AND claim_generation=? AND claimed_by=?`；最后一步：**同一事务直接** `DELETE FROM memory_forget_aftercare WHERE persona_id=? AND erase_epoch=? AND claim_generation=? AND claimed_by=?`，无空集合 UPDATE（DDL `CHECK (steps_pending IN ('derived','checkpoint','derived,checkpoint'))` 拒绝空值）；DELETE 0 行 = CAS 失败安全放弃；DELETE 事务抛错回滚后行与步骤位原样保留可重试；旧代 0 行命中 | §5.3.1/§5.3.11/§5.4 |
| 14 | 全系统 `now` 采样点一致（R8） | 账本激活/回收的 `now` 在取得 `BEGIN IMMEDIATE` 写锁、完成锁内读取与非时间资格检查后立即采样一次（§5.3.3 严格顺序第 4 步），租约判断与 CAS（含 `updated_at`/`claimed_at`）使用同一值；aftercare 领取/续租/失败释放的 `now` 在取得写锁后、执行条件 UPDATE 前采样一次（§5.3.11）；全部来自同一注入同步时钟源；不存在使用等待锁前、读取前或资格检查前旧时间的路径；不存在租约判断与 CAS 之间重新采样 | §5.3.3/§5.3.11/§7.2 |

---

## 8. Migration 与旧数据兼容策略

### 8.1 Migration 顺序与编号（【待 OD 批准】）

| 顺序 | 候选文件 | 内容 | 归属批次 |
| :--- | :--- | :--- | :--- |
| 1 | `0013_events_accepted_epoch.sql` | `events.accepted_epoch` 可空列（**R9：已应用并合并 main `d48367a`**） | R1-A（已完成） |
| 2 | `0014_memory_key_ledger.sql` | `memory_key_ledger` ＋ `memory_forget_aftercare` ＋ `ux_nodes_persona_key`/`ux_fragments_persona_key` | R1-B1（未开始；编号已核对与 0001–0013 无冲突） |
| 3 | （可选 `0015`） | 仅当 R1-B2/C 审计后确需独立结构，另行裁决 | R1-B2/C |

- 全部 additive；支持空库重放/0012→0013→0014 升级/幂等/checksum；同步 `expected-schema.ts`；不修改已提交 migration。
- `0014` 索引创建前**必须先做重复数据只读审计**（同表及跨表 `(persona_id,key_id)`）；存在重复时不得静默清洗，策略（阻止/清理/重加密/豁免）由 Owner 裁决（§8.2）。

### 8.2 旧数据兼容（R3 扩充：审计清单、回填与停止条件，响应复审完善项 4）

- **迁移前只读审计（0014 应用前必须执行并留存结果，仅元数据不取正文/密文；判定规则可执行，R4 落实）**：
  1. 同表重复（停止条件）：`SELECT persona_id, key_id, COUNT(*) c FROM memory_nodes WHERE key_id IS NOT NULL GROUP BY persona_id, key_id HAVING c > 1`（`memory_fragments` 同理）——任一行命中即中止迁移、不建唯一索引、不静默清洗；
  2. 跨表重复（停止条件）：node payload 与 fragment 的 `(persona_id, key_id)` 集合交集非空即中止；
  3. 内容表 vs 账本：0014 建表时账本为空，内容表现存 `key_id` 全量未登记——按回填规则处理（下条）；
  4. 无法归属旧 key（停止条件，逐条入审计报告）：`key_id` 指针格式校验失败、KeyProvider 只读查询无此钥（迁移工具可访问 provider 域）——任一命中**不回填、不销毁**；默认停止条件：无法归属计数 > 0 即中止迁移，等待 Owner 逐案裁决；
  5. **命名空间口径（R5 修订，§5.3.10/OD-17）**：跨 persona 同 pointer 为合法隔离命名空间（KeyProvider 复合键契约与 `memory_key_scope_mismatch` 证明），**不得判为共享密钥或阻断项**；共享/重复判定仅限同 persona 内（审计项 1/2 口径不变）。
- **账本回填规则**：0014 迁移在同一事务内把内容表现存 `(persona_id, domain='subjective', key_pointer=key_id)` 登记为 `active`（`owner_kind/owner_id` 从内容行回填）；回填后这些 keyId 即受状态机与不可重用约束管辖；0013 旧行 `accepted_epoch` 维持 NULL fail-closed（§4.6）。
- **异常停止条件汇总**：上述 1/2/4 任一命中 → 迁移**中止**、不建唯一索引、不静默清洗——处置策略（阻止升级/人工清理/重加密拆分/豁免登记）由 Owner 逐案裁决；回填事务失败完整回滚（additive 迁移既有约定）。
- R1-A：NULL fail-closed（§4.6）。R1-B1/B2：E3 既有共享 pointer 测试契约将变更（OD-4）；E5 正常数据按 fragment 唯一，预期无冲突但需实测。
- R1-C：无破坏性迁移；账本/aftercare/墓碑对账兼容旧库。

### 8.3 factual_records 范围声明（响应审查意见 OD-10）

- **本轮不将 `factual_records.enc_key_id` 纳入 R1-B**。理由（【代码事实】＋设计边界）：
  1. `forgetPersona` 的密钥失效仅 `invalidateDomain(subjective)`（E7 X4）；factual 域按 P3/ADR 边界**永久保真、不参与遗忘周期**，本轮“遗忘保证”不含 factual 域；
  2. factual 域有独立的 KeyProvider 域与闸门路径（`factual-record` 包），所有权语义需独立设计；
  3. 账本 DDL `domain CHECK IN ('subjective')` 显式收窄，防止误扩。
- **风险声明**：若 factual 域存在共享 `enc_key_id`，理论上存在同 S2 的误销毁风险；本轮不修复、不宣称覆盖，登记为已知限制，归后续批次/D1 统一裁决。不得因本声明宣称 factual 域“安全”。

---

## 9. 横向验收要求（与 R1 相同，要点保留）

1. 真实 SQLite（真实 Store/事务/Migration），不得以 mock 仓储替代权威路径；
2. 并发测试用独立连接/可控同步点证明真实写锁语义；
3. 故障注入覆盖 DB 提交前后、invalidate 前/后、checkpoint 前/后、启动对账；
4. 金丝雀文本不得出现在错误/日志/DB/`-wal`/索引扫描；
5. 真实 Daemon HTTP E2E（非仅 package 单测）；
6. 完整 CI 证据：不得沿用历史失败运行 #51346433699 当作通过；每批提供对应提交全绿证据或如实报告；
7. 文档事实同步（`P3-MEMORY-PLAN.md`、`SH-013-E7-PLAN.md`、相关 README）；冻结文本修订仅按 OD-9 批准执行；
8. 单元通过 ≠ 生产级真实遗忘通过。
9. **R8 时间线性化必测验收项（§5.3.3/§5.4）**：**T-R8-1** 等待写锁期间租约过期 → 获锁后采样 → 激活拒绝（不得用等待前旧时间）；**T-R8-2** 取得写锁时有效、读取 ledger / 完成非时间资格检查期间租约过期 → 完成非时间检查后采样 → 激活拒绝，且测试须证明采样发生在 ledger 读取与非时间检查之后（非仅断言返回值）；**T-R8-3** 完成非时间检查后采样有效、CAS/提交前现实时间越过到期时刻 → 激活仍成功；**T-R8-4** `reservation_expires_at === now` → 按 `>=` 边界允许激活（不得改为严格大于）。

各批测试矩阵：R1-A §4.7（A-01–A-17）；R1-B1 §5.4；R1-B2 §5b.2；R1-C §6.5。

---

## 10. 实施依赖、批次顺序与 Owner Decision（R2/R3 修订）

### 10.1 批次顺序与审查关口（采纳审查意见）

1. **R1-A**：**已完成**——实现、独立审查修正、验收通过并合并 main `d48367a`（0013 已进入 main，§1.3）。
2. **R1-B1**：**已完成**——实现、独立审查修正、验收通过并合并 main `340fe90`（PR #3，0014 账本/aftercare/worker 库能力已进入 main；Daemon 尚未装配 worker/启动对账，见 §10.5）。
3. **R1-B2**：**已实施，待独立审查**——内容生命周期统一接入（replace/forget/update/delete/直接仓储/E5）＋ OD-9 factual 行级独占（0015）；交付状态与边界见 §10.5。
4. **R1-C**：Persona 遗忘后独立后处理与恢复（复用 0014）。**尚未开始**。

不在单个大批次内同时改变密钥分配规则、数据库约束、内容生命周期与恢复机制。

### 10.2 风险与回滚策略（要点保留）

- 0013 NULL fail-closed 的升级行为需文档说明；0014 迁移前重复审计，失败完整回滚；E3 契约破坏经 OD-4 批准并同步测试；账本仅存指针/元数据；K-A 重启丢钥不得作为生产级销毁证明；后处理失败时数据已提交、错误返回不回滚、清理可续跑；forward-only migration，不写回滚 SQL、不改已应用 migration。

### 10.3 Owner Decision 清单（R9 按 R1-A 合并后实际状态更新；其余 OD 原状保留）

> R9 说明：本节仅更新实施状态，不改变任何 OD 的批准范围。R1-A 合并（main `d48367a`）不自动批准其他 OD；**R8 文档/技术审查通过不等于 Owner 已批准账本方案**。R1-B1 开工门槛见 §10.3.1。

| 编号 | 事项 | 当前状态（R9） |
| :--- | :--- | :--- |
| **OD-1** | R1-A：`accepted_epoch`＋0013＋NULL fail-closed | **已按批准原则实施并合并（R9 记录）**：R1-A 已实现、独立审查通过并合并 main `d48367a`（PR #1，Migration 0013 已进入 main）；按 R3 原则批准内容（admission 捕获 epoch＋提交事务内二次确认、不一致即拒绝）实施，A-01–A-17 验收通过；该结论仅限 R1-A，**不扩大为整个 R1 完成**（R1-B1/B2/C 均尚未开始） |
| **OD-2** | Event/forget 并发语义 | **已按批准原则实施并合并（R9 记录）**：R1-A 按“admission 捕获 epoch＋提交事务内二次确认、不一致即拒绝”（§4.3）实现并合并 main `d48367a`（PR #1）；语义仍为“同代际跨越”，未升级为 SQLite 默认线性化；该结论仅限 R1-A，不扩大为整个 R1 完成 |
| **OD-3** | 密钥所有权粒度 A | **原则批准（R3 复审意见）**：最终依赖销毁协议（R1-B1/R4）闭合验收 |
| **OD-4** | 收紧 E3 共享 pointer；替换必须新 key | **原则批准（R3 复审意见）**：最终依赖销毁协议闭合；同步旧数据审计与兼容契约修订 |
| **OD-5** | 新增 cleanup 任务表 | **暂不批准（Owner 正式批准仍待；R9 记录）**：R3 暂不批准；R6 新增 `destruction_origin` 双销毁来源（`content`/`orphan`）使 `reclaiming → destroyed` 终态可达且不虚构 owner（§5.3.1/§5.3.2）、租约线性化语义（§5.3.3）、aftercare 持久退避字段（§5.3.1/§5.3.11）；终态记录 K-A 不清理（保留不可重用证据，清理归 D1，§5.3.1/§11）；R7 激活/回收 `now` 改为取得写锁后采样（§5.3.3）、aftercare 最后一步直接 CAS DELETE（§5.3.11）；R8 已关闭 R7 审查意见：采样顺序统一为「取锁 → 读行 → 非时间资格检查 → 采样唯一 `now` → 租约判断 → CAS」（§5.3.3）、§7.4 第 11 项同步更新（§7.4）；**R8 技术审查意见已关闭，但仍须 Owner 正式批准账本及 aftercare 表设计（`memory_key_ledger`＋`memory_forget_aftercare`＋I-K1–I-K8，§5.3）后方可开工 R1-B1（§10.3.1）；R8 文档审查通过 ≠ Owner 已批准账本方案** |
| **OD-6** | `updateNode`/`deleteNode` 生命周期 | **Owner 已批准 A（统一事务生命周期）并随 R1-B2 实施（§10.5）**：内容变更与旧 key 账本迁移同事务、fail-closed；`deleteNode` 遇 fragments/edges 保留既有 FK 拒绝；contentEpoch/缓存一致性审计结论 A（无旧明文/旧向量返回路径），不改变 E3 语义（§5b.3） |
| **OD-7** | R1-C 独立尝试与失败汇总 | **原则批准（R3 复审意见）**：D3 既定顺序（key→derived→checkpoint）＋既有错误协议（§6.2 映射表）；**启动恢复流程必须遵守相同 D3 顺序**（R4 §6.2/§6.3 已统一） |
| **OD-8** | daemon 派生索引失效 | **保持待验证（R3 复审意见）**：先审计真实读取路径（§6.4、§5b.3），再决定实际 invalidator 接入方式 |
| **OD-9** | P3 §4.3 密钥粒度修订 | **Owner 已批准 A（每个加密内容行独占 keyPointer）并随 R1-B2 实施（§10.5）**：P3 §4.3 已按 §10.4 草案正式修订；B2-P0 存量审计结论 NOT_VERIFIED（无真实存量库），共享指针发现时逐案裁决不自动迁移 |
| **OD-10** | `factual_records.enc_key_id` | **行级独占已随 R1-B2 落地（Owner B2 指令）**：0015 唯一索引＋fail-closed 迁移审计＋仓储/服务校验（§10.5）；factual 销毁账本/worker 契约接入仍不在本轮，另行裁决 |
| **OD-11** | 批次验收流程 | **可批准**：A/B1/B2/C 分批、分提交、分审查、分验收；安全相关 CI 不允许跳过 |
| **OD-12** | 内部错误码 | **可批准**：可新增内部错误码；不得新增公开 API 错误码或错误信封字段 |
| **OD-13（新增）** | `updateNode` contentEpoch 与缓存一致性（若 §5b.3 审计发现不一致） | **Owner 已批准 A（保留现有 contentEpoch 语义）并随 R1-B2 落地（§10.5）**：不引入 payload 替换 epoch bump；§5b.3 审计确认无旧明文/旧向量返回路径；组合回归测试已补 |
| **OD-14（R8 更新）** | staged reservation：身份/租约/存活判定＋`reclaiming` 独占回收权＋激活锁内线性化＋严格顺序时间采样（I-K5） | **暂不批准（Owner 正式批准仍待；R9 记录）**：R3 暂不批准；R8 已关闭 R7 审查意见：严格顺序「取写锁 → 锁内读 ledger → 完成全部非时间资格检查 → 立即采样唯一 `now` → 用该 `now` 判租约（`>=` 允许/`<` 拒绝）→ 同一 `now` 执行 CAS → 同事务提交」；**线性化点 = 持写锁且完成非时间检查后取得 `now` 的时刻**（不再写成检查完成时/CAS 成功时）；禁止锁前/读前/资格检查前采样、禁止租约判断与 CAS 间重新采样、禁止多时间值混用、禁止采样后插入 IO/异步；时钟契约与 T-R8-1–T-R8-4 验收测试入计划（§5.3.2/§5.3.3/§5.4/§7.2/§7.4/§9）；**R8 技术审查意见已关闭，但仍须 Owner 正式批准后方可开工 R1-B1（§10.3.1）** |
| **OD-15（R4 修订）** | 销毁租约 fencing：`claim_generation` 单调递增＋销毁侧全部状态写入 CAS（I-K6） | **原则批准（R3 复审意见）**：claim_generation 方案保留；R4 补齐全状态写入口覆盖证明（attempt/错误/回退/完成/异常全带本代 CAS）与 abandoned/staged 回收路径区分（§5.3.2） |
| **OD-16（R8 更新）** | `memory_forget_aftercare` 完整租约与持久退避协议＋最后一步原子 DELETE＋锁后采样＋A 类隔离闭环（I-K7）＋D3 顺序统一 | **暂不批准（Owner 正式批准仍待；R9 记录）**：R3 暂不批准；R7 的最后一步直接 CAS DELETE 协议保持原样未改；R8 仅同步 aftercare 的 `now` 采样口径为「取得写锁后、执行条件 UPDATE 前采样一次」（与 §5.3.3 同一时钟源/一致边界；§5.3.11/§7.4 第 7/8/14 项）；**R8 技术审查意见已关闭，但仍须 Owner 正式批准后方可开工 R1-B1（§10.3.1）** |
| **OD-17（新增，R5）** | KeyProvider keyPointer 命名空间：**Persona 隔离（方案 B）**；唯一索引维持 `(persona_id, domain, key_pointer)`；迁移审计删除"跨 persona 即共享"口径 | **仍需 Owner 正式批准（R9 记录）**：【代码事实】provider 复合键三元组＋`memory_key_scope_mismatch`＋invalidate/invalidateDomain persona 前缀作用域（§5.3.10）；附跨 persona 隔离测试证明要求；R1-A 合并不改变本项状态；批准后方可开工 R1-B1 并按 §8.2 审计口径执行 |

#### 10.3.1 R1-B1 开工门槛（R9 明确）

R1-A 合并（main `d48367a`）**不自动批准**任何其他 OD。R1-B1 开工前至少须 Owner 明确批准以下事项：

| 编号 | 事项 | 当前状态 |
| :--- | :--- | :--- |
| **OD-5** | 账本及 aftercare 表设计（`memory_key_ledger`＋`memory_forget_aftercare`＋I-K1–I-K8，§5.3） | R8 技术审查意见已关闭；**待 Owner 正式批准** |
| **OD-14** | staged reservation 身份、租约、回收和激活线性化协议（§5.3.2/§5.3.3/§7.2/§7.4/§9） | R8 技术审查意见已关闭；**待 Owner 正式批准** |
| **OD-16** | aftercare 租约、持久退避、最后一步 CAS DELETE 与 D3 恢复顺序（§5.3.11/§6.3） | R8 技术审查意见已关闭；**待 Owner 正式批准** |
| **OD-17** | KeyProvider Persona 隔离（方案 B）及唯一索引口径 `(persona_id, domain, key_pointer)`（§5.3.10） | **待 Owner 正式批准**（附跨 persona 隔离测试证明） |

边界说明：

- OD-3、OD-4、OD-15 已有的原则批准按原文保留，不擅自扩大其范围；OD-3/OD-4 最终仍依赖 R1-B1 销毁协议落地并通过独立验收（§10.3）。
- OD-9（P3 §4.3 密钥粒度正式修订）继续按其自身单独批准门槛处理；不因启动 R1-B1 而提前假定其已获批准；P3 冻结文档不变。
- OD-6、OD-13（`updateNode`/`deleteNode` 生命周期审计与 contentEpoch/缓存一致性审计）继续按其自身待审计门槛处理，与 R1-B2 生命周期接入相关，不提前假定已获批准。
- 其他 OD 按 §10.3 原有状态保留，不因 R1-A 合并而自动批准。
- **“R8 文档/技术审查通过”不等于“Owner 已批准账本方案”**；在 OD-5、OD-14、OD-16、OD-17 获得 Owner 正式批准前，不得开始 R1-B1 实施（不新增迁移 `0014`、不修改源码/测试/配置）。

### 10.4 P3 §4.3 与 E3 契约的正式修订方案（响应审查意见 10，【设计建议】，需 OD-9 批准后随实施批次提交）

- **P3 §4.3 增补块（草案）**：
  > 后续增补 · 内容密钥粒度定案（E7.R1，20XX-XX-XX；Owner OD-3/OD-9 批准后生效）：主观记忆域内容密钥采用**每个加密内容行独占**（memory node payload 与每个 content fragment 分别独占 keyId）；§4.3 原表述“内容密钥按批次/记录”按本决议修订为“按加密内容行”；keyId 单一内容所有权为持久化不变式，由内容表唯一索引与密钥账本共同强制；keyId 一经进入销毁流程即永久不可重用。本修订不降低 §4.3/§11.4 生产级密钥要求；生产密钥托管仍归 D1。
- **E3 契约修订要点**：`MemoryPayloadInput.keyPointer` 由“调用方任意合法指针”修订为“未被账本 pending_destroy/destroyed 占用且未被其他内容行占用的唯一指针”；`replaceNodeContent` 强制新旧 keyId 不同；`updateNode` payload 变更纳入密钥生命周期；`deleteNode` 遇 fragments 拒绝；同步 E3 README/错误码说明与受影响测试清单（含 [forgetting.test.ts L203-L217](file:///f:/6/Soul_Harness_2.0/packages/memory-graph/test/forgetting.test.ts#L203-L217) 共享用例改造）。
- 修订文本随对应批次 PR 提交，不在本计划任务内改动 P3/E7 文档。

### 10.5 R1-B2 交付状态（实施批次记录）

**已交付（本次批次，待独立审查）**：

1. **OD-6=A 统一生命周期事务**：`memoryNodes.updateCas`/`deleteById`、`memoryFragments.deleteById`/`forgetByNodeId` 在同一 `BEGIN IMMEDIATE` 事务内完成内容变更与旧 key `active → pending_destroy`（`retireContentKeyInTx` fail-closed 原语，内部码 `key_ledger_transition_rejected` → 公开码 `memory_key_scope_mismatch`）；服务层 `replaceNodeContent`/`updateNode`/`deleteNode`/`forgetFragment`/`forgetNodeFragments` 全部经仓储事务路径，无旁路；`forgetNodeFragments` 改为单事务批量原子（任一 ledger 不一致整体回滚，无部分删除）；提交后 Provider invalidate 为即时卫生措施，非账本销毁替代。
2. **OD-4/OD-9 收紧**：`replaceNodeContent` 与 `updateNode` payload 变更强制新指针（同指针复用拒绝，`memory_invalid_argument`）；跨行/跨表复用由 ledger 占用＋唯一索引拦截并测试证明；`deleteNode` 保留既有 FK 拒绝边界（fragments/edges）。
3. **OD-9=A factual 行级独占**：0015 迁移 `ux_factual_persona_key`（前置只读审计 `auditFactualKeyPointers`，同 Persona 重复/非法指针 fail-closed 回滚）；仓储插入预检查（内部码 `key_pointer_occupied`）＋服务层映射 `factual_invalid_argument`；`expected-schema.ts` 同步登记。
4. **OD-13=A**：`contentEpoch` 语义不变（payload 替换不 bump）；新增组合回归测试（payload 替换后读取、缓存 refresh/get 一致性、lifecycle/fragment 元数据/persona epoch 指纹覆盖）。
5. 文档：P3 §4.3 已按 OD-9=A 修订；本节为 B2 交付记录。

**尚未完成的边界（诚实声明）**：

1. **`forgetPersonaRecordsInTx`（E7 遗忘事务）不转账本状态**：persona 级遗忘仍直接删除内容行、ledger 行残留 `active`，属 R1-C 范围（§6.1），本批未触碰。
2. **Daemon 未装配 key destruction/aftercare worker 与启动对账**：ledger 行止于 `pending_destroy`，实际密钥销毁（Provider 层）由请求路径 invalidate 即时完成，账本终态推进归 R1-C/D1 装配后由 worker 完成。
3. **factual 域未接入 B1 账本**：仅落地行级独占（0015＋校验）；factual 销毁账本/worker 契约如需扩展（domain CHECK 等）另行 Owner 裁决。
4. **B2-P0 存量审计结论为 NOT_VERIFIED**（`docs/SH-013-E7-R1-B2-P0-AUDIT.md`）：Owner 已接受当前环境无真实存量数据库；未来发现真实存量库必须在迁移/写入前重新只读审计。
5. 生产级密钥托管、外部密钥权威、备份隔离仍归 D1（§11），不因本批改变。

---

## 11. 仍属于 P3 D1 后续生产化范围（不在 E7.R1 完成）

1. 生产级 Persona 主密钥库外托管、内容密钥包裹/轮换；
2. 持久密钥存储与跨进程销毁状态机；**外部销毁状态/墓碑与数据库备份隔离**（账本随 DB 备份可回退，不是生产权威）；**终态账本记录归档/清理**（K-A 不允许清理 `destroyed` 行——行即不可重用证据；任何清理必须先迁移不可重用证据到外部持久墓碑并完成恢复对账，归 D1 并经 Owner 裁决）；
3. 备份恢复后的密钥状态对账、恢复拒绝旧密钥、启动金丝雀校验；
4. 生产级密钥所有权权威（含多 worker 租约仲裁、`factual` 域所有权、批次共享策略若未来采纳）；
5. 生产级“销毁内容密钥→旧备份不可恢复”的独立验收；
6. D1 持久派生缓存的生产级恢复语义（K-A 以 `memory_forget_aftercare` 持久标记为最小闭环 §5.3.6，生产化对账/多 worker 仲裁归 D1）；
7. E7C 睡眠巩固/衰退（未冻结、未实现）；
8. 若未来决定新增独立 Event 映射表，必须走 P3 §7.4 正式修订（R1-A 采用 accepted_epoch 不触碰该冻结设计）。

---

## 12. 未验证假设与备注

- 真实/生产库是否存在重复或共享 `(persona_id, key_id)`（0014 迁移前只读审计）；
- 生产适配器是否同时持有 `memory:propose`/`memory:read` 或其他获取新 epoch 渠道；
- memory-graph 向量索引及未来派生缓存的失效键是否包含 `contentEpoch`/payload 指纹（§5b.3 审计）；
- CI #51346433699 Studio E2E 失败根因未调查，R1 批次需独立复跑证据；
- 所有测试矩阵/并发/故障注入场景均为计划设计，尚未新增或运行；
- 租约与阈值参数（staged 租约时长、续期间隔、保守核查窗口、claim 租约阈值、aftercare `lease_duration`/退避 `base`/`max`、告警阈值）为计划值，实施前需经测试校准（§5.3.3/§5.3.9/§5.3.11）；
- 时间单位与时钟来源：`now` 由统一注入提供，`claimed_at`/`next_attempt_at`/`last_failed_at` 与账本时间列同单位（实施时核对现有存储约定，全表一致、不混用秒/毫秒）；**`now` 在事务取得 `BEGIN IMMEDIATE` 写锁、完成锁内读取与非时间资格检查后立即采样一次**（同步确定性注入时钟，内存读取非 IO；§5.3.3 严格顺序第 4 步与时钟函数契约），不使用等待锁前/读取前/非时间检查前的旧时间；
- `memory_forget_aftercare` 的粒度（persona×erase_epoch 单行、步骤位字符串）与清理语义需 OD-16 批准；
- 回填规则假定 0012 库内容表 `key_id` 均为主观域 fragment/payload 指针；跨域或异常 key_id 归入"无法归属"类，由 Owner 逐案处置（§8.2）；
- 本任务（R8 修订）仅修改本计划文档；不改源码、Migration、Schema、测试、配置或其他文档；按版本管理规则在 `feature/sh013-e7-memory-dynamics` 对本文件创建普通 commit；不 push、不建 PR、不 merge、不开始 R1-A/B1/B2/C 实施。

---

## 13. 审查意见落实对照

### 13.1 R1 → R2

| 审查阻断项/要求 | R2 落实位置 |
| :--- | :--- |
| 1. pending 销毁期间 keyId 重用 | §5.2 I-K1、§5.3.1–5.3.3（账本状态机、创建/替换检查点、崩溃窗口） |
| 2. 创建失败孤儿密钥恢复 | §5.2 I-K2、§5.3.3 窗口表、§5.3.4 staged 协议 |
| 3. outbox 协议不完整 | §5.3.2 状态机/claim/租约/长期失败暴露、§5.3.6（derived/checkpoint 不持久化） |
| 4. R1-A 提交线性化须正式裁决 | §4.3 两段式捕获＋拒绝（OD-2 修订）、§4.5 语义表 |
| 5. R1-C 错误汇总与启动恢复写实 | §6.2 映射表、§6.3 启动对账边界、§6.4 真实读取路径验证 |
| 具体修改 1–10 | 1→§5.2/§5.3；2→§5.3.3/§5.3.4；3→§5.3.2；4→§4.3/§4.7；5→§5b.3/OD-6/OD-13；6→§5b.1 deleteNode 拒绝；7→§6.2；8→§8.3；9→A-02 修正＋A-02b；10→§10.4 |
| 批次拆分 R1-B1/B2 | §0、§5.4 验收关口、§10.1 |
| Owner Decision 边界化 | §10.3 状态更新 |

### 13.2 R2 → R3（本次修订，响应独立复审三阻断项＋五完善项）

| 复审阻断项/完善项 | R3 落实位置 |
| :--- | :--- |
| 1. staged 超龄回收可能误销毁在用密钥（需 reservation 身份/租约/条件互斥） | §5.2 I-K5（reservation 身份/租约/仅 owner 可升级/显式放弃）、§5.3.1（`reservation_owner`/`reservation_expires_at`＋CHECK）、§5.3.2（`staged → abandoned`、仅 owner 条件升级、保守回收 CAS）、§5.3.3（废除超龄规则、保守回收前置条件 1–4、租约续期） |
| 2. destroying 租约缺 fencing token（需 `claim_generation` 单调递增＋全部状态写入 CAS） | §5.2 I-K6、§5.3.1（`claim_generation` 列、跨状态保留）、§5.3.2（claim +1、destroying→destroyed/回退均 CAS 本代）、§7.1/§7.2 |
| 3. derived invalidation / WAL checkpoint 崩溃后可能永久漏执行（需区分易失/持久并明确恢复路径） | §5.3.6（A 类易失缓存：重启即消失＋真实读取验证；B 类持久派生：`memory_forget_aftercare` 与 forget 同事务写入＋启动续跑；checkpoint 持久 pending 位＋TRUNCATE 恢复路径＋`wal_autocheckpoint` 事实披露）、§6.2 R3 补充、§6.3（对账职责清单）、§5.3.3 崩溃窗口对应行 |
| 完善项 1：账本状态约束（active 必有 owner、destroying 必有 claim、非 destroying 清空、DB 约束＋事务条件双保护） | §5.3.1（DB CHECK 四组状态约束）、§5.3.2（"条件互斥"要点：无条件写入不存在） |
| 完善项 2：创建路径逐一列出（E3 先注入须改为注入前 staged 登记） | §5.3.4（六路径表：E5/E3 createNode/createFragment/replace/updateNode/直接仓储；staged 先于注入统一协议；未登记写入拒绝负例；回填引 §8.2） |
| 完善项 3：重复遗忘语义（续跑≠请求幂等） | §5.3.8（逐调用行为表、D4 口径不变、重试语义） |
| 完善项 4：迁移前只读审计（重复/不一致/无法归属、停止条件与人工处置） | §8.2（四类审计清单、账本回填规则、异常停止条件、Owner 逐案裁决） |
| 完善项 5：失败与运维（告警、启动对账、多 worker、重启、账本/Provider 不一致 fail-closed） | §5.3.9（fail-closed 双向不一致、告警阈值、对账/多 worker/重启）、§6.3（对账职责与时序） |
| Owner Decision | §10.3：OD-5 改审 R3 账本方案；新增 OD-14/OD-15/OD-16（均"需批准"）；OD-1–OD-13 状态不变 |
| 测试矩阵扩充 | §5.4 测试行（fencing/保守回收/aftercare/CHECK 负例/未登记拒绝/重复遗忘/fail-closed）；§6.5 与 §9 不变口径下覆盖新窗口 |

### 13.3 R3 → R4（本次修订，响应 R3 独立复审）

| 复审问题 | R4 落实位置 |
| :--- | :--- |
| 1. staged 回收竞态：回收者先 invalidate、owner 仍可升级成功（内容提交但密钥已销毁） | §5.2 I-K5（先经条件事务原子取得独占回收权）、§5.3.1（`reclaiming` 状态＋CHECK）、§5.3.2（`staged/abandoned → reclaiming` 与 `staged → active` 原子互斥；invalidate 时序铁律：只有当前代 reclaiming/destroying 可 invalidate；失败保留 reclaiming 可恢复＋重新 claim gen+1）、§5.3.3（窗口表：owner 在 reclaiming 后恢复升级失败）、§5.4（reclaiming 竞态核心测试＋时序铁律负例） |
| 2. owner 存活证明事实来源缺失（"检查活跃批次"不可审计） | §5.3.3（R4 当时写"`memory_encode_batches` 持久行状态"——**R5 修正：该持久批次行不存在**，存活判定改为以租约为准，见 §5.3.3 更正声明；核查与 `→ reclaiming` 同事务原子） |
| 3. fencing 覆盖证明与路径区分 | §5.2 I-K6（全部销毁侧写入口覆盖＋旧 worker 幂等 invalidate 无害声明＋账本状态仅当前代可改）、§5.3.2（abandoned 与 staged 回收路径区分，均经 reclaiming） |
| 4. A 类缓存失效失败无读取安全闭环（依赖重启/下一次 forget） | §5.2 I-K7、§5.3.6（隔离：清条目＋禁用＋读取绕过缓存仅以权威库为准＋成功全量重建后解除＋健康暴露） |
| 5. 恢复顺序违反 D3（§6.3 先 checkpoint 后 derived） | §6.3 职责 3（先 B 类 derived 后 checkpoint）、§6.2 R4 补充、§5.3.6 处理顺序声明 |
| 6. aftercare 缺并发 claim/旧 worker 防护 | §5.3.1（aftercare `claimed_by/claimed_at/claim_generation` 列）、§6.3（claim 互斥＋清位/删行 CAS 本代） |
| 7. 账本 owner 字段约束不完整 | §5.3.1 CHECK 七状态全组合＋`pending_destroy/destroyed` owner 字段销毁溯源语义 |
| 8. §8.2 审计规则需可执行化 | §8.2（可执行判定语句＋停止条件：同表/跨表重复、无法归属计数 > 0 即中止迁移） |
| OD 状态更新 | §10.3（OD-1–OD-16 按 R3 复审意见逐项更新） |

### 13.4 R4 → R5（本次修订，响应 R4 独立复审四项阻断）

| 复审阻断项 | R5 落实位置 |
| :--- | :--- |
| 1. 账本七状态 owner 约束不完整 | §5.3.1（`owner_kind/owner_id` 与 `claimed_by/claimed_at` 成对 CHECK＋七状态逐一组合＋`claim_generation/attempt_count >= 0`）、七状态 owner 语义表（各状态理由显式化，staged/abandoned/reclaiming 无内容 owner 不虚构填充）、reservation 身份保留/转移规则（无路径丢失来源身份）、`pending_destroy/destroying/destroyed` 销毁责任主体生命周期（当前 claim 持有者 → worker 池/对账 → 终态无主体）、转移表 claim 清空规则对齐（§5.3.2）、恢复规则对齐（§5.3.3） |
| 2. aftercare 租约恢复协议不完整 | §5.3.11 新增（首次 claim/过期接管 `claimed_at < now - lease_duration`/续租本代＋本人/清位/删行 CAS 本代＋本人/失败释放保留步骤位＋退避＋阈值告警/attempt 更新——全部写入口 generation CAS；崩溃行到期必可接管；旧 worker 全入口防护）；DDL 补 claim 成对/`claim_generation >= 0`/`steps_pending` 枚举约束（§5.3.1）；§6.3 对账协议化引用 |
| 3. KeyProvider 命名空间矛盾 | §5.3.10 新增：定性为 **Persona 隔离（方案 B）**——【代码事实】`compositeKey` 三元组、`memory_key_scope_mismatch`（L158-L191）、`invalidate`/`invalidateDomain` persona 前缀作用域（L193-L226）；唯一索引维持 `(persona_id, domain, key_pointer)`；跨 persona 隔离测试证明项（§5.4）；迁移审计删除"跨 persona 即共享"误判、新增口径项 5（§8.2）；OD-17 新增（§10.3）；I-K8 新增（§5.2） |
| 4. staged → active 缺 owner 存活检查 | §5.3.3（**修正 R4 事实错误**：无持久批次行，E5 登记与批量写同 `submitProposal` 同步链、以租约为准；激活事务内校验 `reservation_expires_at >= now`；owner 失效/租约过期/状态不符禁止激活）、§5.3.2（激活与 reclaiming 同行原子 CAS 竞争）、§5.3.4（E5/E3 路径协议更新）、§5.4（激活竞态七场景）、崩溃窗口新增"激活失败"行（清理责任：owner 显式 abandoned → 对账 reclaiming → 清理失败告警）、I-K5 扩展（§5.2） |
| 全局一致性复核 | §7.4 新增复核清单（DDL/转移表/写入口/CAS/存活验证/租约接管/invalidate 恢复/旧 worker 防护/审计口径/OD 状态逐项核对）；D3 顺序未变（§5.3.6/§6.2/§6.3）；P3 冻结边界未触碰 |

### 13.5 R5 → R6（本次修订，响应 R5 独立复审三项阻断）

| 复审阻断项 | R6 落实位置 |
| :--- | :--- |
| 1. `reclaiming → destroyed` 终态不可达（staged/abandoned/reclaiming 无 owner，但 destroyed CHECK 要求 owner 非空） | §5.3.1（新增 `destruction_origin('content','orphan')`；`destroyed` CHECK 按来源分两支：`content` 保留 owner 溯源、`orphan` owner 为空且保留 `reservation_owner`；七状态语义表含 `destruction_origin` 列与两行 destroyed 说明；终态保留审计信息/不可重用检查 SQL/K-A 不清理策略）、§5.3.2（转移表写入 origin、终态写保护、两类来源标记）、§5.3.3（reclaiming 窗口注明 orphan 终态保留来源）、§5.4（两类 destroyed 路径 7 项测试）、§7.4 第 1/2/3 项 |
| 2. `staged → active` 租约线性化语义矛盾（事务开始检查 vs 事务期间过期必拒） | §5.3.3（新增"激活线性化点与并发语义"8 点：取得 `BEGIN IMMEDIATE` 写锁后事务内完成资格与租约检查，检查时刻为线性化点；检查时有效→成功且提交前不重读时钟；检查时已过期→拒绝；`now` 随事务传入；回滚语义）、§5.3.2（→active/→reclaiming 条件改为锁内谓词与同一 `now`）、§5.4（④改为锁内有效成功、新增④b 锁前过期拒绝、回滚/回收回滚场景）、§5.3.3 窗口表（新增"检查通过后时钟过点"与"激活/回收事务回滚"行）、§7.2（线性化条目）、§7.4 第 5/6 项；I-K5 R6 补充（§5.2） |
| 3. aftercare 退避未持久化（无下一重试时间/失败原因） | §5.3.1（aftercare 新增 `next_attempt_at`/`last_error_code`/`last_failed_at`＋CHECK：claim 成对、已领取则 `next_attempt_at IS NULL`、错误码与 attempts/last_failed_at 成组）、§5.3.11（退避字段语义、统一领取条件含 `(next_attempt_at IS NULL OR next_attempt_at <= now)`、写入口表逐项同事务字段、成功清位不计失败、失败释放保留步骤位＋退避＋阈值告警不删任务、旧 worker 不可改写退避、启动恢复不重置）、§6.3（启动对账尊重 `next_attempt_at`）、§5.4（退避与租约 11 项测试）、§7.4 第 7/8/9 项 |
| 全局一致性复核 | §7.4 重写为 12 项可验证 SQL/约束清单（DDL↔语义表、两类 destroyed 可达、不可重用证据、全状态入边/CAS/恢复、线性化点唯一、过期/回滚/崩溃无矛盾、aftercare 全入口 CAS、退避跨重启、运行期/对账同谓词、D3 顺序、OD-1–OD-17、P3 冻结边界）；D3 顺序未变；P3 冻结边界未触碰 |
| OD 状态更新 | §10.3（OD-5/OD-14/OD-16 更新为 R6 已关闭阻断待独立复审；OD-1–OD-17 逐项核对一致；OD-17 维持需批准）；§11 增终态清理归 D1 边界 |

### 13.6 R6 → R7（本次修订，响应 R6 独立复审两项阻断）

| 复审阻断项 | R7 落实位置 |
| :--- | :--- |
| R7-1：激活租约时间采样（事务外取 `now`，锁等待期间过期仍用旧时间） | §5.3.3（重写「激活线性化点与并发语义」10 点：①取得 `BEGIN IMMEDIATE` 写锁；②**锁后回调内 `now = clock()` 采样**（内存读取非 IO，【代码事实】`withWrite` 先取锁再回调 L288-L296）；③④同一事务锁内校验与 CAS，比较值为锁后采样；⑤⑥线性化点与回收同规则同一时钟源；⑨采样点与线性化点关系；⑩限制核对：`withWrite` 回调在锁后执行且 [migrator.ts L94](file:///f:/6/Soul_Harness_2.0/packages/persistence/src/migrations/migrator.ts#L94) 已在写事务内调用 `Date.now()`，无需重设计）、§5.3.2（→active/→reclaiming 条件写明锁后采样与互斥谓词补集）、§5.3.3 窗口表（新增「等待写锁期间租约过期」行；检查行改为锁后采样）、§5.4（④改为锁后采样有效成功；④b 新增锁等待期间过期必须被拒的反例；④c 锁后采样已过期拒绝；aftercare ⑦ 领取/续租/释放锁后采样）、§7.2（线性化条目改为锁后采样且禁用旧时间）、§7.4（第 5/6 项改为锁后采样验证；新增第 14 项全局 `now` 采样一致）、§5.3.11（`now` 锁后采样）、§5.2 I-K5 R7 补充、§12 时钟来源假设更新 |
| R7-2：aftercare 最后一步完成（`steps_pending` CHECK 不允许空值） | §5.3.1（`steps_pending` CHECK 注释明确：最后一步直接 CAS DELETE，不存在 UPDATE 空集合路径）、§5.3.11 写入口表（拆为「清除步骤位（仍有剩余步骤）→ CAS 更新非空剩余集合」与「最后一步完成→同一事务直接 `DELETE ... WHERE claim_generation=<本代> AND claimed_by=<自身>`」；DELETE 0 行=CAS 失败安全放弃；抛错回滚后原样保留可重试；旧代不能删新 worker 任务）＋新增「最后一步完成的原子语义」4 点、§6.3 职责 3 与 aftercare 条目、§5.4（新增最后一步 6 项测试：非空剩余更新/直接 CAS DELETE/真实 SQLite CHECK 拒绝空集合/旧代 0 行/并发仅一方成功/DELETE 回滚可重试）、§7.4（新增第 13 项最后一步 CAS DELETE 验证） |
| 全局一致性复核 | §7.4 扩展为 14 项（新增 13 最后一步完成、14 全局 `now` 采样一致），第 4/5/6 项按 R7 更新；D3 顺序未变；P3 冻结边界未触碰 |
| OD 状态更新 | §10.3（标题/表头更新为 R7；OD-5/OD-14/OD-16 更新为「R7 已关闭 R6 复审阻断、待独立复审」；其余 OD 状态不变） |

### 13.7 R7 → R8（本次修订，响应 R7 独立审查意见）

| 审查意见 | R8 落实位置 |
| :--- | :--- |
| 修改一：彻底统一 staged 激活的时间采样与线性化语义 | §5.3.3（重写「激活线性化点与并发语义（R8 修订：唯一严格顺序＋线性化点=采样时刻）」：严格顺序 1–7「取写锁 → 锁内读 ledger → 完成全部非时间资格检查 → 立即采样唯一 `now` → 用该 `now` 判租约 `>= now` 允许/`< now` 拒绝 → 同一 `now` 执行 CAS（含 `updated_at`）→ 同事务提交」；禁止事项 7 条（锁前/读前/非时间检查前采样、租约判断与 CAS 间重新采样、多时间值混用、采样后插入网络/异步/外部 IO/不必要操作）；线性化点统一定义=持写锁且完成全部非时间资格检查后取得 `now` 的时刻（不再写成检查完成时/CAS 成功时）；回收方同序；时钟函数契约 4 条）、§5.3.2（→active/→reclaiming 条件改为 R8 严格顺序）、§5.3.3 窗口表（新增/更新 T-R8-1–T-R8-4 对应行）、§5.3.4 路径 #2、§5.3.11（同步 `now` 采样口径）、§5.2 I-K5（R7/R8 补充）、§5.4（新增 T-R8-1–T-R8-4 必测验收项并标注测试证明要求）、§7.2（线性化条目重写）、§7.4（第 4/5/6/14 项按 R8 更新）、§9 第 9 条、§12 时钟假设更新 |
| 修改二：§7.4 第 11 项 R6 陈旧表述 | §7.4 第 11 项（更新为「OD-1 至 OD-17 状态与 R8 修订一致」，引用 R7 修订结果 §13.6 与 R8 §13.7，OD-5/OD-14/OD-16 描述与 §10.3 R8 记录一致）；§13.5 等 R6 历史章节原样保留未改写 |
| OD 状态更新 | §10.3（标题/表头更新为 R8；OD-5/OD-14/OD-16 更新为「R8 已关闭 R7 审查意见、待独立复审」；其余 OD 状态不变；aftercare 最后一步直接 CAS DELETE 协议保持原样未改） |

### 13.8 R8 → R9（R1-A 合并后计划对齐）

> 本批只做计划文档状态对齐，不实施 R1-B1；不改动 R8 已审查通过的账本状态机、租约、fencing、aftercare 协议与技术方案。

| 对齐项 | R9 落实位置 |
| :--- | :--- |
| 核对事实 | 远端 main = `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`；PR #1 已合并（`merged=true`，最终 head `c587a45d541a712e93befe21eff24d914c312d6a`，merge commit `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`，base `66b9791023be6479dfae76e564fbc36834ae6919`）；Migration `0013_events_accepted_epoch.sql` 已进入 main；`docs/P3-MEMORY-PLAN.md` 与 `docs/SH-013-E7-PLAN.md` 冻结文档 blob 未变；R8 计划原文位于 `63bfd1912d65d677db02f8ae97aaed1a3139e97c`（blob `992a45c6b1334d65d6aa718766ba6aedbc183341`），不在 main 树中，本分支从最新 main 创建后恢复 R8 原文再修订（§1.3） |
| 实施状态 | R1-A 已实现、独立审查通过并合并；A-01–A-17 验收结论及 A-17 Worker 测试边界如实记录；Studio E2E M2 为既有失败（此前基线同类失败），**不记为 CI 全绿**，后续独立跟踪；R1-B1、R1-B2、R1-C 均尚未开始（标题、§0、§1.3、§10.1） |
| 基线与迁移状态 | 当前 main 基线更新为 `d48367a6fc5671a4df4cd3005eb88135e4a85c0a`；最新 migration 更新为 `0013`（R9 已应用并合并 main）；R1-B1 候选 migration `0014` 规划保持不变，已确认与 `0001`–`0013` 序列无编号冲突；旧基线/旧迁移状态（§1.1/§1.2、§8.1 原 R8 描述）保留为历史记录，未篡改 R8 当时事实（§1.3、§8.1） |
| Owner Decision 状态 | OD-1/OD-2 记录 R1-A 已按批准原则实施并合并（不扩大为整个 R1 完成）；OD-5/OD-14/OD-16 R8 技术审查意见已关闭但仍需 Owner 正式批准；OD-17 仍需 Owner 正式批准；OD-15 保留既有原则批准；其他 OD 原状保留，不因 R1-A 合并自动批准；明确“R8 文档审查通过”不等于“Owner 已批准账本方案”（§10.3） |
| R1-B1 开工门槛 | 新增 §10.3.1：开工前至少须 Owner 明确批准 OD-5、OD-14、OD-16、OD-17；OD-3/OD-4/OD-15 已有原则批准按原文保留不扩大；OD-9/OD-6/OD-13 继续按各自审批门槛处理，不提前假定已批准 |
| 历史与范围保护 | 保留 R8 全部历史修订记录及审查依据（§1.1/§1.2、§13.1–§13.7 原文不改）；不重写 ADR、不改 P3/E7 冻结文档；不改源码/Migration/Schema/测试/配置或其他文档；不自行裁决未批准 OD；未发现 R8 设计与 R1-A 合并后实际代码存在新的冲突 |
