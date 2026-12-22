# SH-013 E5 维护批 01 实施方案（O-1 密钥失败清理 · O-2 并发版本竞态测试）

| 字段 | 内容 |
| --- | --- |
| 文档 | docs/SH-013-E5-MAINT-PLAN.md |
| 状态 | **方案稿（待独立审查预审＋Owner 核准；不构成实施授权）** |
| 批次 | SH-013 E5 维护批 01（不阻塞 E6；另开 PR） |
| 基线 | Gitee `main` `6e47770fe854fbfb22ee5667819789aeab984925`（post-E6 PR `#39` 合并，E5 共享核心 `submitter.ts` 未变） |
| 依据 | `docs/reviews/SH-013-E5-ACCEPTANCE.md` §4 O-1/O-2；Owner 2026-12-23 对 E6 闭环与 B 维护批的书面指示 |
| 起草 | DSH（仅方案阶段） |

> 本稿只做方案设计：**未写实现代码、未改共享核心 submitter、未改 contracts/persistence/migration/文档冻结面**。
> B 批属于共享核心（`packages/runtime/src/memory/submitter.ts`）：**先方案后审查**；Owner 审查并另行授权后才可实施。
> 不影响 E6 验收状态；不改变 E5 既有生产行为语义。

---

## 0. 基线与已核实事实

1. **O-1（失败路径孤儿注入密钥）**：`packages/runtime/src/memory/submitter.ts` 的 `buildAndEncrypt` 在局部数组 `injected` 中记录已注入的 `{keyPointer}`；`submitProposal` 外层 `injected` 仅在 `const built = buildAndEncrypt(...)` 成功返回后赋值 `injected = built.injected`（约 §634–635）。若多片段加密中途抛出（例如第 2 个片段 `keyRandomBytes` 返回非法长度触发 `internal_error`，或 `encrypt` 抛错），已注入的早期密钥未进入外层清理路径，catch 块不会调用 `invalidateInjected`；影响限于当前进程内 `KeyProvider` 残留无行引用的密钥（无明文/密文落盘、无持久指针，但仍应清理）。
2. **现有外层清理**：`submitProposal` 在 `written.status === 'stale'`、`duplicate` 与 catch 块均有 `invalidateInjected` 调用；`invalidateInjected` best-effort 调用 `keyProvider.invalidate({personaId, domain:'subjective', keyPointer})`。`createMemoryKeyProvider` 的 `invalidate` 会零化并删除密钥并记录 tombstone；此后 `resolveKey` 失败关闭（`memory_key_invalidated`）。
3. **O-2（precheck-vs-commit 并发版本竞态）**：`submitProposal` 先执行事务外 `assertFreshOutsideTx`（读 persona version/epoch 与 event 守卫）与幂等预查，再执行 `buildAndEncrypt`，最后调用 `repos.memoryEncodes.write`（单 `withWrite` 事务内再次校验 `state/version/epoch/event/幂等`）。persistence 已有直接 stale 单测（`expectedVersion`/`expectedEpoch` 不等返回 stale），但 runtime 侧尚无“预查通过之后、提交事务之前，由另一条真实 SQLite 连接改变 persona version”的竞态注入测试。
4. **现有测试缝隙**：`MemorySubmitterOptions` 已提供文档化的测试注入缝 `keyRandomBytes`（"Test seam for content keys / AEAD nonces"）与 `idRandomBytes`；它们在 `assertFreshOutsideTx`/幂等预查之后、`repos.memoryEncodes.write` 之前被 `buildAndEncrypt` 调用，可用于在真实 SQLite 上确定性注入第二连接写操作，无需 mock 权威 SQLite，也无需为生产代码新增 hook。
5. **E5 既有约束不变**：不引入持久 memory Outbox（O-A）、重启不可解（K-A）、无生产会话关闭入口（C-A）、无内容哈希幂等、无明文索引、固定错误面；本维护批不改变这些语义。

## 1. 目标、范围与边界

### 1.1 交付（获授权后）

- **B1（O-1）**：修复 `buildAndEncrypt` 中途失败时的已注入密钥清理，使提交失败后 `KeyProvider` 不残留本次提案注入的密钥；补“中途失败后无残留注入密钥”负例测试（真实 SQLite + 真实 `createMemoryKeyProvider`）。
- **B2（O-2）**：新增 precheck-vs-commit 并发 version 变化竞态测试（双真实 SQLite 连接，不用 mock 权威 SQLite），验证提交事务内守卫返回 stale、整批 0 写入、已注入密钥被清理。
- **最小文档同步**：仅在需要时更新 `packages/runtime/README.md` 的维护说明/限制；不改已签署的 `docs/reviews/SH-013-E5-ACCEPTANCE.md` 结论（可另开维护记录或由 Owner 决定）。

### 1.2 不包含（防扩围）

- 不改 E5 校验、幂等、加密格式、TTL、attention 门禁、Scheduler/handler、HTTP 路由、Daemon、contracts、persistence（含 `memory-encode-batches.ts`）、migration、architecture/ADR/P3-MEMORY-PLAN/reviews。
- 不实现 E7/E8/P4/P5，不做 P3 末 doc-sync（C 批延后），不改 E6 代码/activation/memory-graph/向量索引。
- 不新增 DDL/索引/migration/第三方依赖；不改变 `MemoryEncodeSubmitResult`、错误码、日志字段或响应形状；不改变成功路径密钥生命周期（提交成功后密钥保留以供 E6 读解密）。
- 不处理 E4 F4（D1 仅登记）、E5 K-A/O-A/C-A（D2 仅登记）。

## 2. B1（O-1）设计：中途失败清理

### 2.1 现状失败路径

- 第 1 个片段：`keyRandomBytes` 成功 → `injectKey` 成功 → `injected.push` → `encrypt` 成功 → 加入 `fragments`。
- 第 2 个片段：`keyRandomBytes` 返回非法长度（或 `encrypt` 失败）→ 抛 `MemorySubmitError('internal_error')`（或底层异常）；`buildAndEncrypt` 内的局部 `injected` 随异常栈丢弃，`submitProposal` 外层 `injected` 仍为 `[]`，catch 块不清理第 1 个片段的密钥。

### 2.2 方案选项

| 选项 | 做法 | 评价 |
| --- | --- | --- |
| **A（推荐）** | 在 `submitProposal` 创建可变收集器数组并传入 `buildAndEncrypt(proposal, now, contentEpoch, injected)`；在每次成功 `injectKey` 后（或注入前登记指针，视 `KeyProvider` 原子性约定）将 `{keyPointer}` 写入该共享数组；`buildAndEncrypt` 不再返回独立 `injected`（或返回同一引用）；外层 catch 统一调用 `invalidateInjected(personaId, injected)` | 最小改动、单一清理入口；覆盖 build 阶段失败与 write 阶段异常；不新增生产 API/选项；需注意 `personaId` 已在调用前赋值，catch 可清理 |
| B | 在 `buildAndEncrypt` 内部 try/catch，失败时遍历局部 `injected` 调用 `invalidateInjected` 后 rethrow；外层保持原样 | 不改函数签名；但清理路径分散（内层+外层），且需传入 `personaId`/访问清理函数；不如 A 清晰 |
| C | 仅对 `keyRandomBytes`/`encrypt` 局部 try/catch 清理当前 key | 不能清理此前多个片段已注入的密钥，不满足“中途失败后无残留注入密钥” |

**推荐 A**；具体细节待 Owner 审查确认：

- 登记时机：建议在 `injectKey` 调用前将 `{keyPointer}` 推入收集器，或至少在 `injectKey` 成功后立即推入；若采用“成功注入后推入”，需明确 `injectKey` 失败不产生残留（真实 provider 校验后写入，抛错前不落表）；若采用“注入前推送”，`invalidate` 对不存在指针幂等返回 false，可覆盖 `injectKey` 部分失败的理论边界。请审查方选择其一。
- 重复清理：当前 stale 路径先 `invalidateInjected` 再 throw，外层 catch 又清理一次；`invalidate` 幂等安全。可在本批顺带避免显式路径重复清理，但仅限不改变错误/日志行为；若希望最小 diff，可保留现有幂等双清理。推荐**仅修 O-1，最小化不相关改动**（保留现有显式路径，除非审查认为应去重）。
- 不记录密钥/明文；清理仍为 best-effort（与现有 `invalidateInjected` 一致，吞掉清理异常不改变原错误）。

## 3. B2（O-2）设计：真实 SQLite 并发版本竞态测试

### 3.1 推荐测试做法（不改生产代码）

- 新建 runtime 测试（放在 `packages/runtime/test/memory-submitter.test.ts` 或独立测试文件）：
  1. 真实 SQLite fixture（`openStore` + `migrate`）种子 persona（`version=0, epoch=1`）与 accepted/eligible event；
  2. 构造合法提案（`baseVersion=0, baseEpoch=1`）；
  3. 通过已公开测试缝 `keyRandomBytes`（或 `idRandomBytes`）回调，在 `assertFreshOutsideTx` 预查已通过、`buildAndEncrypt` 执行期间，使用**第二条真实 SQLite 连接**（`node:sqlite` `DatabaseSync` 指向同一 `soul.db`，或等价第二连接，不 mock 权威 SQLite）执行 `UPDATE personas SET version = version + 1 WHERE id = ?`（真实提交，读回确认 version=1）；回调仍返回合法 32 字节密钥；
  4. 提交继续执行 `repos.memoryEncodes.write`：事务内读到 `version=1 !== expectedVersion=0` → `{status:'stale', reason:'persona_version_mismatch'}`；
  5. 断言 `submitProposal` 抛出 `MemorySubmitError('memory_proposal_stale')`；`memory_nodes/memory_fragments/memory_edges` 均为 0；persona version=1（保留第二连接的真实更新）；本次提案注入的密钥均被清理（`resolveKey` 抛 `memory_key_invalidated`/`memory_key_not_found`，可用记录装饰器验证）；日志无正文/密钥；真实 SQLite 无 mock。
- 测试还应覆盖 stale 原因或至少提交结果；若实现/审查希望更显式，可另加 persistence 层已有 stale 单测引用，不重复改写 persistence 生产代码。
- 备选：若 Owner/审查认为复用 `keyRandomBytes` 作为 SQL 交错点语义不够直观，可在 `MemorySubmitterOptions` 新增**仅测试文档化**的可选回调（如 `beforeWrite?: () => void`）在 `buildAndEncrypt` 后、`write` 前调用；但这扩大共享核心 API 面，**不推荐**，除非审查明确要求。推荐复用现有缝，保持生产代码零新增 hook。
- 测试不依赖时间 sleep/忙等；用同步回调与真实第二连接保证确定性；若 SQLite busy，可设置合理 `busy_timeout`，但预查阶段无第一连接写事务，不应冲突。

## 4. 允许修改文件清单（获授权后）

- `packages/runtime/src/memory/submitter.ts`：仅 B1 失败清理所需最小改动（推荐选项 A；不改成功路径、错误码、日志、预算/校验、E6 C-Fix 的 `contentEpoch=1`）。
- `packages/runtime/test/memory-submitter.test.ts`（或同包新增测试文件）：B1 负例＋B2 竞态测试。
- `packages/runtime/README.md`：仅必要维护说明（不夸大状态）。
- **禁止/未触碰**：contracts、persistence、migrations、apps/soul-daemon、activation、memory-graph、docs/architecture/**、docs/adr/**、docs/P3-MEMORY-PLAN.md、reviews/**、E6 实现文件、package manifests/lockfile（无依赖变更）。

## 5. 验证矩阵与验收口径

| 项 | 预期 |
| --- | --- |
| B1 中途失败 | 第 1 片段已注入并加密后第 2 片段密钥生成失败 → 抛既有固定错误（`internal_error`），内存表 0 行；所有本次已注入指针被 invalidate，`resolveKey` 不返回密钥（失败关闭）；无正文/密钥入日志/磁盘 |
| B1 成功回归 | 正常多片段提交仍 `committed`，节点/片段/边完整，密钥可用于解密；`contentEpoch=1` C-Fix 与其他 E5 测试不变 |
| B2 并发版本竞态 | 第二真实 SQLite 连接在预查后提交 version+1 → 提交返回/抛出 stale（`memory_proposal_stale`），0 记忆行写入；已注入密钥清理；persona 版本保留真实更新 |
| 回归 | `packages/runtime` 全量测试与根 `pnpm run check`（干净 checkout、`core.autocrlf=false`、Node `v24.21.0`）exit 0；记录 files/tests/skipped；E6/consumer-check 不回归 |
| 边界/金丝雀 | 无新 migration/依赖；测试扫描无明文 canary 泄漏；未改 contracts/路由/其他包行为 |

## 6. 回滚与风险

- 回滚：B1 可独立回退收集器改动（恢复旧行为；仅影响失败路径残留密钥，不影响成功提交）；B2 仅测试，可独立回退。
- 风险：清理收集器登记时机若处理不当可能误删已提交密钥？仅在提交失败/异常路径清理；成功路径不调用清理，现有成功行为不变。需审查确认 `injected` 在成功提交后不被 catch 清理（无异常时不清理）；`duplicate`/`stale` 仍清理；`fireCommitted` 后异常不再进入 cleanup 前需确认现有结构（`try` 包裹范围）——审查逐行核对。若 `invalidateInjected` 清理异常，保留吞错 best-effort，不改变主错误。
- 无 migration、无契约/线协议变化、无第三方依赖。

## 7. 流程与状态诚实

1. 本方案稿单独提 PR（另开 PR，不混入 E6 验收 PR #40）；等待独立审查预审与 Owner 核准（含 §2.2 方案选项、§3 测试缝选择）。
2. 核准后另开实现 PR（或按 Owner 指示分支），先自测/干净 checkout 全链复跑，再由审查方审查；不自动合并、不 push main。
3. 状态口径：本批仅维护 E5 O-1/O-2；E5 仍只称“编码提交器（提交器侧）已落地”，E6 仍只称“activation 数值引擎＋只读主观召回 API 已落地”，不声称记忆功能/认知循环/遗忘/P4/P5 完成；E4 F4、E5 K-A/O-A/C-A 维持登记。
4. 本方案不改变 E6 验收记录（PR #40）或 E5 已签署验收结论；完成后的证据与结论另行落盘。
