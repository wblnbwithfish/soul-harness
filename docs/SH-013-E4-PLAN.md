# SH-013 E4 实施方案（factual-record · security_mode · 切换 · 闸门）

| 字段 | 内容 |
| --- | --- |
| 文档 | docs/SH-013-E4-PLAN.md |
| 状态 | **方案稿（待独立审查方预审、待 Owner 核准；不构成实施授权）** |
| 阶段 | P3 记忆网络 · E4（完整事实记录＋安全模式＋切换＋读取闸门） |
| 基线 | gitee/main `46e42c7b4344ba93d8986ea26bf5bf3f3932f1b6`（post-E3，PR #30 合并后） |
| 依据 | SH-013-E4-TASKBOOK（草稿）、`docs/P3-MEMORY-PLAN.md`（E0 FROZEN）、已签 ADR、`docs/architecture/*` |
| 起草 | DSH（方案阶段） |

> 本稿只做方案设计：**未写实现代码、未建实现分支、未改任何源码、未新增 migration**。
> §13 的 DP1–DP6 须由 Owner 裁决并另行授权实现后才可开工；裁决前一切实现细节以本稿"选项"为准，不预设结论。

---

## 0. 基线与已核实现状（事实）

【事实】以下均来自基线 `46e42c7` 的仓库现状，非设想：

1. **E1 contracts 已有**：`CAPABILITY_SCOPES = ['memory:read','memory:propose','factual:gate']` 与 `isCapabilityScope`；`FactualGateRequest` / `FactualGateResponse`（`content` 带 `x-ephemeral`）；`factualGateRequestSchema` / `factualGateResponseSchema`；`FACTUAL_GATE_CALLER_PATTERN`、`FACTUAL_GATE_AUDIT_RESULTS`；错误码 `factual_gate_denied`（403，`ERROR_MESSAGES.factual_gate_denied = 'factual gate denied'`）；`SecurityMode = 'subjective_forgetting' | 'complete_record'`；`isFactualRecordId`（`FACTUAL_RECORD_ID_PATTERN = '^[A-Za-z0-9._:-]{1,128}$'`，无新 ID 前缀）。**没有**模式切换 wire schema（contracts README 明示"模式切换契约归 E4"）。
2. **E2 persistence 已有**：`0007_personas_security_mode.sql`（默认 `subjective_forgetting`，`PersonaRow.securityMode` 只读）；`0009_factual_records.sql`（`factual_records` 8 列＋`ix_factual_records_persona`；`factual_gate_audits` 6 列＋2 索引）；`createFactualRecordRepository`（`insert`/`getById`/`listPageByPersona`/`deleteById`，persona 作用域）；`createFactualGateAuditRepository`（`append`/`listPageByPersona`，无自动裁剪）；`isKeyPointerFor('factual', pointer)`；`walCheckpointTruncate` 原语。**没有** `personas` 模式写方法、`deleteByPersona`、按 persona 批量失效密钥的能力。
3. **E3 memory-graph 已有**：AES-256-GCM AEAD（布局 `0x01 || nonce(12) || ciphertext || tag(16)`；AAD 规范串 `soul.memory.aead.v1\n<domain>\n<personaId>\n<entity>\n<entityId>\n<field>`，但 `AeadEntity` 仅 `node|fragment`、`AeadField` 仅 `payload_enc|content_enc` 且实体 ID 只接受 `mem_`/`frg_`）；`EphemeralText`（`#private` 明文 Buffer、一次性 `take()`、`dispose()`）；`createMemoryKeyProvider`（域 `subjective|factual`，`resolveKey`/`invalidate`/`destroyAll`，**无按 persona+域批量失效**）；`MemoryGraphError` 闭集 16 码；公开导出面含 `encrypt(..., options?: { randomBytes? })` 与 `createMemoryGraphService({ randomBytes? })`（E3 F4 遗留）。
4. **SH-010 Adapter Registry 现状**：`0005_adapter_registry.sql` 只有 `sources_json` / `persona_ids_json`，**没有** DATA-MODEL §3.6 所记的 `scopes_json` 列；`AdapterRegistryService.authorize` 只校验 `adapterId/source/personaId`；`authenticate` 校验摘要、状态与过期；管理端签发/轮换/吊销写 `adapter_registry_audits`。`packages/adapter-sdk` 没有 gate / 模式切换能力。
5. **Daemon 现状**：Fastify 5，`logger:false`；`onRequest` 对 `/v1/*`（除 `/v1/health/*` 与 `/v1/stimuli`）统一校验管理 Bearer；`/v1/stimuli` 在路由内用 per-adapter capability；错误信封是 daemon 本地 `ApiError` 词汇（无 `factual_gate_denied`）；`PersonaView` / `PersonaSnapshot` 不含 `securityMode`；daemon `package.json` 当前**不依赖** `memory-graph`；memory-graph 未接入 daemon。
6. **E3 最终状态**：PR #29 已合并、Owner 验收签署；`OPEN-SH013-E3-01`（`contentEpoch` bump 义务）归 E5，不在本批；`deleteNode`/`deleteEdge` 不得用作遗忘路径。

### 0.1 需在方案阶段显式上报的既存错位（不自行扩大范围）

| 编号 | 事实 | 与 E4 的关系 | 本稿处理 |
| --- | --- | --- | --- |
| X1 | `docs/SH-013-E2-PLAN.md` 曾写"E4 负责 `factual:` 指针与模式②密钥文件"；E3 实际只做内存注入，E3 审查 I2 与任务书 DP2 将文件主密钥/包裹/轮换归 E7/Daemon | 影响 DP2 与事实密钥文件归属 | 列入 DP2 选项与后果；若选注入式，建议 Owner 授权后同步修正 E2 计划/README 的过期措辞 |
| X2 | DATA-MODEL §3.6 文档列有 `adapter_registry.scopes_json`（"代码留 E1"），但 `0005` migration 未建该列 | `factual:gate` scope 若要持久化绑定 personaId，需补列或换方案 | 列入 DP6 子问题（含新 migration DDL 草案） |
| X3 | contracts README 写"E8 负责 scope 与闸门运行时校验"；E4 任务书把 `factual:gate` scope 签发绑定与闸门二次校验纳入 E4 | 职责切分口径不一致 | 本稿按 E4 任务书设计；建议获批后做 contracts README/doc-fix（不改契约实质） |
| X4 | 闸门契约要求固定错误码/固定文案（`factual_gate_denied` 属 contracts `ErrorResponse`），但 daemon `ApiError` 是本地词汇且不带该码 | 闸门路由的错误面 | 见 §4.3：闸门路由按 contracts `ErrorResponse` 固定码/文案输出；管理 API 维持 daemon 本地信封 |
| X5 | `PersonaSnapshot` / `PersonaView` 不暴露 `securityMode` | 管理端读模式 | 见 §7.2：默认不改 runtime；由 daemon 组合读取 `personas.securityMode`（DP5 选项 A） |
| X6 | E3 `AeadEntity/AeadField` 不接受 factual record；`KeyProvider` 无按 persona 域批量失效 | DP1 复用 memory-graph 的直接成本 | 列入 DP1 两个选项的改动面 |
| X7 | 任务书 §3"②→①销毁密钥＋金丝雀"与 §1"金丝雀恢复全流程归 E7"张力 | 边界 | 见 §5.5：E4 做密钥销毁＋范围内的负向证据；完整遗忘事务/墓碑/epoch/wal_checkpoint 编排/恢复流程留 E7 |

---

## 1. 目标、范围与边界

### 1.1 E4 交付（实现阶段）

- 新建 `packages/factual-record`（名称待核准）：模式②完整事实的**服务级写入**、**读取闸门**、**模式切换编排**、**闸门审计**、**切换审计**；不读 Sealed Archive。
- `personas.security_mode` 的**用户命令切换**（管理 API，Bearer）＋数据处置＋审计。
- 闸门 HTTP 路由（per-adapter capability，`factual:gate` scope 绑定单一 `personaId`）＋闸门二次校验 `security_mode`。
- 既有 `factual_records` / `factual_gate_audits` 仓储复用；按 DP4/DP6 裁决结果决定是否新增 migration。
- Daemon 仅为传输与授权装配，业务下沉 `factual-record`；capability 校验在 Daemon 层。

### 1.2 明确不做（防扩围）

- 编码管线/提交器/幂等/临时 ID 换发（E5）；`OPEN-SH013-E3-01`（`contentEpoch` bump）不承接。
- activation 引擎、只读记忆 API 路由（E6）。
- 遗忘事务、墓碑、`epoch` 提升、`wal_checkpoint(TRUNCATE)` 编排、金丝雀恢复全流程（E7）。
- 外部适配器集成、隐私过滤实现、刻意检索渲染、adapter-sdk gate 客户端（E8）。
- 编织渲染（P5）；Archive / Action 启用（P8）；生产主密钥/包裹/轮换与密钥文件管理（DP2 裁决；E0 归 E7/Daemon）。
- 不把主观记忆自动转成完整事实；不提供 Archive 读取接口；不修改 R1–R4。
- 不改已提交 migration 0001–0009；不改冻结 ADR / P3-MEMORY-PLAN / 架构文档（除 Owner 批准的 MODULES §3 / 状态行 doc-fix）。

### 1.3 状态口径

- 只有 Owner 核准方案并另行授权实现、通过独立审查与验收后，才可写"E4 已实现"。
- 即使实现完成，也**不得**声称"记忆功能/遗忘/认知已完成"；模式①默认仍不启用完整事实。
- DP2 若选注入式，不得宣称"模式②生产可用"。

---

## 2. 模块与依赖设计

### 2.1 新包 `packages/factual-record`（建议包名 `@soul-harness/factual-record`）

```text
packages/factual-record/
  package.json
  tsconfig.json
  tsconfig.build.json
  vitest.config.ts
  README.md
  src/
    index.ts                     # 唯一公开导出面（白名单）
    errors.ts                    # FactualRecordError 闭集 + 固定文案
    crypto/                      # 仅 DP1 选"自实现"时存在（见 §2.2 / §3）
    service/
      factual-record-service.ts  # 写入 + 闸门 + 模式切换 + 审计编排
      mode-switch.ts             # 切换合法性/告知文案/处置枚举
      ephemeral.ts               # 仅自实现时存在（复用不重复定义）
    daemon-ports.ts              # 给 Daemon 的窄接口类型（不含 Store/DB）
  test/
    factual-write.test.ts
    factual-gate.test.ts
    mode-switch.test.ts
    audit-metadata.test.ts
    canary.test.ts
    errors-and-boundaries.test.ts
    helpers/fixture.ts
```

- 零第三方运行时依赖（AEAD 只用 `node:crypto`，哈希 `node:crypto`）；`package.json` 镜像现有包：`type:module`、`engines >=24.15 <25`、`exports` 仅 `"."`、`files:["dist"]`、`sideEffects:false`。
- 不导出内部仓储、`Store`、`DatabaseSync`、任何明文缓存；不导出 `tokenize` 等无关内部件。
- 公开导出白名单（草案）：`createFactualRecordService`、`FactualRecordError`、`FACTUAL_RECORD_ERROR_CODES`、`SECURITY_MODE_NOTICE`（告知文案常量）、类型（服务接口、输入输出、视图、处置枚举）。错误返回/成功句柄复用 `EphemeralText`（若 DP1 选复用 memory-graph）。

### 2.2 DP1：AEAD / KeyProvider 来源

| | 选项 A：复用 memory-graph（依赖声明后） | 选项 B：包内自实现 |
| --- | --- | --- |
| 依赖变化 | `factual-record` 允许依赖新增 `memory-graph`；需先改 `MODULES.md §3` 该行并获 Owner 核准（同层依赖显式声明） | 维持 `contracts, persistence`，不改 MODULES |
| 改动面 | `memory-graph` 增补：`AeadEntity` 增 `factual_record`（`AeadField` 允许 `content_enc`，实体 ID 用 `isFactualRecordId` 校验；AAD 可用现有前缀 `soul.memory.aead.v1` 并绑定 `domain=factual`，或新增 factual 规范串——二选一在实现方案中固定并写测试）；`KeyProvider` 增补按 `(personaId, domain='factual')` 整域失效（返回失效数量）；测试/README 同步 | 在 `factual-record` 内复制 AES-256-GCM 布局/AAD 绑定/随机 nonce/所有缓冲零化（含 E3 F1/F2 修复口径）＋内存 `KeyProvider`（仅 `factual` 域）＋一次性句柄；AAD 建议独立规范串 `soul.factual.aead.v1\nfactual\n<personaId>\nfactual_record\n<recordId>\ncontent_enc` |
| 优点 | 单一密码实现、继承 E3 F1/F2 修复与金丝雀测试口径；密钥零化/一次性句柄一致；DP3 收敛可一次覆盖 | 不触碰 E3 已合并包；不改 MODULES；AAD/域隔离更"物理"；迁移风险最小 |
| 代价/风险 | 改共享包（E3 已合并）；需审核 memory-graph AAD 兼容性（新旧实体互不串用）；需 Owner 先批 MODULES §3 | 约两套密码/密钥代码并存，后续修复需双改；需补同等强度的 AEAD/零化/金丝雀测试；跨库 AAD 规范不统一 |
| 边界后果 | 若 Owner 不批 MODULES §3 改动，本选项不可用 | 若后续 E5 需共享，可再评估抽取，不在 E4 做 |

**建议**：选项 A（单一实现更符合"同等 AAD 绑定/零化"的低维护面），前提是 Owner 批准 `MODULES.md §3` 将 `factual-record` 允许依赖写为 `contracts, persistence, memory-graph`；若 Owner 希望 E4 不触碰 memory-graph 与架构文档，则选 B。**两选项都保持域隔离**：factual 密钥指针只允许 `factual:`；永不定义/读取 Archive 域。

---

## 3. 密钥供给设计（DP2）

### 3.1 三域隔离（两模式不变）

- 主观域 `subjective:`（E3，memory-graph）；完整事实域 `factual:`（E4）；Archive 密钥 exclusively 属 Archive Writer（P8），Daemon/Brain 永不持有，本包**无 archive 域**、无 archive 读取接口。
- 指针只是行内列：`factual_records.enc_key_id` 必须 `isKeyPointerFor('factual', ...)`（E2 已强制）；不同域不得混用/派生。

### 3.2 KeyProvider 接口与本批实现（注入式，DP2 选项 A）

- 复用 E3 口径：`createMemoryKeyProvider(seeds)` 纯进程内，仅内存；不读文件、不读环境变量、不写盘、不进日志、不入库、不进检查点、不进异常体。
- 若 DP1 选项 A：在 memory-graph `KeyProvider` 增补一个**按 persona+域整域失效**方法（名称待实现定，如 `invalidateDomain({ personaId, domain })`；语义：零化并删除该 persona 该域全部密钥、写墓碑、返回失效数量）；若选 B 则 `factual-record` 的 provider 直接包含该方法。
- 写入者不自行生成/落盘密钥；只从注入的 provider 解析。密钥副本在 `finally` 中 `fill(0)`；服务不缓存解析结果。

### 3.3 指针约定与销毁语义

- `createFactualRecord` 的受信任调用方提供 `keyPointer`（必须 `factual:` 且等于 provider 注入项；服务不接受原始密钥串、不接受 `subjective:` 指针）。
- 推荐约定：按人格/批次独立指针（例如 `factual:psn_<...>` 风格由测试或未来 E7 供给决定），**不得复用已被 ②→① 销毁过的指针**；①→② 的新记录必须使用新指针（否则旧保留密文可能被新密钥重新解开）。该约束写入 README；E4 测试覆盖"旧指针失效后新记录用新指针"。
- **②→① 销毁**：调用整域失效（覆盖该 persona 无行引用的孤儿密钥），不依赖扫描行指针；若 provider 无该能力，不得声称"模式①无钥"。

### 3.4 DP2 范围选项

| | 选项 A：本批注入式（同 E3，建议） | 选项 B：含生产主密钥/包裹（扩围） |
| --- | --- | --- |
| 内容 | KeyProvider 由调用方注入（Daemon 组合/测试）；Daemon 默认生产实例无注入密钥 → 模式②写入/闸门因密钥不可用而**失败关闭**（固定拒绝）；文件主密钥、包裹、轮换、销毁持久化、数据目录 ACL 明确归 E7/Daemon（承接 E3 审查 I2） | 在 Daemon 内实现人格主密钥文件（0600/ACL）＋内容密钥包裹/解包＋轮换/销毁状态机，供模式②生产路径使用 |
| 后果 | 不悬空：范围与验收口径明确写"注入式"；不宣称模式②生产可用；需在获批后同步修正 X1 的过期措辞 | 显著扩大范围：密钥文件安全、损坏恢复、并发/重启、Windows ACL 等，超出 E0 §11 E4 门槛；需 Owner 明确改派 I2 归属并追加设计/审查 |
| 状态口径 | README/报告：E4 只交付闸门与注入式密钥供给；生产密钥托管未交付（E7/Daemon） | 需额外安全审查，且不得弱化 R1 三域隔离 |

**建议**：选项 A；不要悬空——在交付报告、README、`docs/PLAN.md` 状态行写明"生产密钥供给未交付，归 E7/Daemon"。若 Owner 选 B，应作为 E4 范围变更单独核准并补充密钥文件设计。

---

## 4. 闸门契约实现设计

### 4.1 生效点：对照 E0 §4.4 五步

| 步骤 | 实现落点 | 要点 |
| --- | --- | --- |
| 1. 模式校验 | `factual-record` 闸门服务读 `personas.getById(personaId)`；仅 `securityMode === 'complete_record'` 放行；模式①**一律拒绝** | 不得以"记录不存在/越权/解密失败"区分返回；统一固定拒绝；模式①即使行/键存在也拒绝（守护测试见 §10） |
| 2. persona 作用域 | Daemon 路由先校验 capability 作用域；服务再按 `(personaId, recordId)` 从仓储取行；`personaId` 必须等于请求 | 双重校验：capability 绑定 + 仓储 persona 过滤 + AAD 绑定；跨 persona 行取不到 → 拒绝（不泄露存在性） |
| 3. AEAD 解密入一次性内存 | 解析行 `enc_key_id` → KeyProvider `resolveKey(personaId,'factual',pointer)` → `decrypt`（AAD 绑定 domain/persona/entity/recordId/field）→ 包装 `EphemeralText`；错误/中间 Buffer 在 `finally` 零化 | 无模块级/实例级明文缓存；每次读取重新解密；不落盘、不进日志/检查点/非密文列/异常体 |
| 4. 访问审计（仅元数据） | 写 `factual_gate_audits.append({personaId, recordId, at, caller, resultCode})`；`caller` 由路由传入受控 `adapterId`（不传 capability 明文/摘要） | 成功写 `granted`；失败写 `denied`；**审计失败则不放行明文**（失败关闭）；行内绝无正文/哈希/密钥/密文；日志仅元数据或为空 |
| 5. 不读 Archive | 包不 import/不查询 Archive 任何表/文件/接口；DB 无 archive 表访问路径 | 测试断言包源码无 archive 引用、运行路径不触碰 archive 存储 |

### 4.2 服务接口（草案，均为同步/短事务）

```ts
interface FactualRecordService {
  // 写入（模式②专用；不是适配器端点；E5 提交器/内部调用）
  createRecord(input: {
    personaId: PersonaId;
    content: string | Uint8Array;
    keyPointer: KeyPointer; // factual: 域，需已注入
    sourceEventId?: EventId | null;
  }): FactualRecordView;

  // 读取闸门（唯一读取路径；返回一次性明文句柄 + 元数据）
  readViaGate(input: {
    personaId: PersonaId;
    recordId: FactualRecordId;
    caller: string; // FACTUAL_GATE_CALLER_PATTERN，元数据
  }): { response: FactualGateResponseMeta; content: EphemeralText };

  getMode(personaId: PersonaId): SecurityModeView;
  getCompleteRecordNotice(): CompleteRecordNotice;

  switchMode(input: {
    personaId: PersonaId;
    targetMode: SecurityMode;
    actor: string;
    disposition: 'delete_factual_records' | 'retain_ciphertext_without_key' | 'new_records_only';
    noticeVersion?: string;
  }): SecurityModeSwitchResult;

  listGateAudits?(input: { personaId: PersonaId; limit?: number }): readonly FactualGateAudit[];
}
```

- **写入路径**：`createRecord` 先读 persona；不存在 → 固定错误；`securityMode !== 'complete_record'` → `factual_write_denied`（模式①不得写入/开启完整事实，ADR-MEM-MODE-001 D3）。`recordId` 由服务生成（`crypto.randomBytes` → 内容无关的受控标记，如 `fact_<32位小写hex>`，经 `isFactualRecordId` 校验；不接受外部调用方指定 ID；内部测试可注入失效随机源见 DP3），`content_enc = encrypt(content, key, AAD)`，`ciphertextSha256 = sha256(ciphertextBlob)`（禁止对原文做普通 SHA-256），`createdAt/updatedAt = now()`；明文/密钥 Buffer 用后零化；`sourceEventId` 可空、不建唯一索引、不去重（幂等 E5）。写入**不暴露适配器 HTTP 端点**（守住 R2：模型只提案，提交器 E5 才是写入入口；E4 只提供受信任服务级写入，供 E5 与测试调用）。
- **闸门读取**：读行前做 `ciphertext_sha256` 与 blob 重算比对（不匹配按解密失败处理）；解析 `encKeyId` 必须 `factual:` 域；`resolveKey` 失败/`decrypt` 失败/跨行密文替换均统一拒绝；成功先写 `granted` 审计再返回；返回响应不含密文/密钥/指针；`EphemeralText` 由路由 `take()` 一次写入 JSON 响应。
- 服务显式拒绝的失败集合（内部闭集码，固定文案，无 `cause`，不携带底层异常/明文/密钥/密文）：`factual_invalid_argument`、`factual_write_denied`、`factual_gate_denied`、`factual_mode_transition_invalid`、`factual_mode_conflict`、`factual_notice_ack_required`、`factual_storage_failed`、`factual_key_unavailable`（外部路由统一折叠为固定拒绝，见 §4.3）。包内错误消息不拼接输入。

### 4.3 HTTP 闸门契约（建议，须 Owner 确认路由与错误面）

- 路由：`POST /v1/factual/gate`（loopback；body 严格匹配 `factualGateRequestSchema`：`{personaId, recordId}`，`additionalProperties:false`）。成功 200，body 匹配 `factualGateResponseSchema`（`personaId/recordId/content/sourceEventId?/createdAt?`）。
- 认证：`Authorization: Bearer <per-adapter capability>`；**不接受管理 Bearer**（管理 Token 不是 capability，registry 认证必失败）；沿用 `registry.authenticate`（摘要恒定比较、吊销/过期拒绝）与 scope 校验（DP6）：entry 必须含 `factual:gate`、`personaId === body.personaId`，且 P3 scope 签发时 `personaIds` 仅单一值（E0 决议）。
- 错误面（对齐 TRUST-BOUNDARIES §9 固定文案；按 contracts `errorResponseSchema` 输出，测试用真实 ajv 校验）：
  - 闸门拒绝（模式①、无 scope/跨 persona、记录不存在、密钥不可用/已失效、解密/完整性失败、跨行密文）：HTTP 403 `{error:{code:'factual_gate_denied',message:'factual gate denied'}}`——**单一码单一文案**，防探测。
  - 缺失/非法/过期 capability：HTTP 401 `auth_failed`（`'authentication failed'`）。
  - body 不合 schema：HTTP 400 `schema_invalid`（`'envelope failed schema validation'`）。
  - 限流：沿用全局 token bucket，429 `rate_limited`。
  - 未预期内部错误：500 `internal_error`（`'internal error'`），不返回异常文本。
  - 说明：现有 `/v1/stimuli` 返回 daemon `ApiError` 本地信封（`unauthorized` 等），与本建议不同；闸门按 E0/契约要求输出 contracts 固定错误；该不一致作为既存现象记录（X4），不顺手改 `/v1/stimuli`。
- 响应头：`Cache-Control: no-store`；Content-Type `application/json`；Fastify `logger:false` 保持不记录请求/响应体；路由审计写 DB 元数据（`caller=entry.entry.adapterId`），日志只可记无内容元数据。
- 审计写入时机与失败：`denied` 在返回拒绝前尽力写入（若 persona 存在且 recordId 合法，满足表约束）；`granted` 写入失败时**销毁一次性句柄并返回固定拒绝/错误**，不返回明文。persona 不存在（FK 无法审计）或 schema 不合法时不做 gate 审计；capability 未认证/无 scope 时不做 gate 审计（避免未绑定调用者向目标 persona 写审计污染；拒绝响应仍为固定文案）。

---

## 5. 模式切换设计

### 5.1 管理 API（Bearer 用户命令）

- 路由（均受现有 `/v1/*` 管理 Bearer 保护；adapter capability 不可调用）：
  - `GET /v1/personas/:personaId/security-mode`：返回 `{ personaId, securityMode, completeRecordNotice: { noticeVersion, statements[] } }`（告知文案随读返回，供 UI 完整呈现）。
  - `POST /v1/personas/:personaId/security-mode`：body `{ targetMode, actor, disposition, noticeVersion? }`。
    - `actor`：受控操作者标识（同管理审计风格，1..128、去空白、无控制字符）；`reason` 可选（不入库也可，由 DP4 表决定；最小化）。
    - `targetMode` 必须与当前不同（同模式请求：按幂等/冲突处理——建议返回当前视图且不写审计、不销毁任何东西；或 409 conflict，实现前固定并测试）。
    - ②→①：`disposition` 必填 `delete_factual_records`（a 删行＋销毁密钥）或 `retain_ciphertext_without_key`（b 保留密文但销毁密钥、关闭闸门）；不接受其他值。
    - ①→②：`disposition` 必为 `new_records_only`；`noticeVersion` 必须等于当前告知版本（否则 `factual_notice_ack_required`/400）。
  - 不改 runtime `PersonaLifecycle` 状态机；不提供模型/适配器切换入口（仅用户命令）。
- 开启模式②的告知文案（须**全部**呈现；固定常量、可版本化 `complete_record_notice_v1`，中文文案，Owner 可改字）：
  1. 开启后将**不再保证真实遗忘**；
  2. 完整对话将以**密文**保存；
  3. 人格可经读取闸门读到这些完整记录。
  管理 API 返回时三条全部返回；`POST` 切②必须带 `noticeVersion` 确认（缺/错拒绝）。

### 5.2 ②→① 数据处置与顺序（失败关闭）

- 顺序（建议）：
  1. 读 persona（存在性、当前模式）；CAS 校验前置不写入。
  2. `KeyProvider` 按 `(personaId, 'factual')` **整域销毁**（零化＋墓碑；即使随后删除/切模式失败，闸门也因无钥而拒绝——fail-closed）。
  3. 若 `disposition=delete_factual_records`：按 persona 分页取出 `factual_records` 并逐条 `deleteById`（E2 仓储各自短事务；不做跨仓单事务；完整遗忘事务归 E7）；若 `retain_ciphertext_without_key`：保留行字节不变。
  4. `personas.compareAndSetSecurityMode`（DP5）把模式改为 `subjective_forgetting` 并 `version+1`、`updated_at` 更新；CAS 失配 → 冲突错误（已销毁密钥仍保持销毁状态，安全）。
  5. 写切换审计（DP4；仅元数据：personaId/from/to/at/actor/disposition）。审计失败处理：不把已生效的切换说成失败；建议切换成功后追加审计，失败仅记录无内容告警（同 adapter admin 风格）或按 Owner 偏好改为失败关闭（列出）。
- 重复请求/崩溃恢复：模式已是 ① 时再次 ②→① 为无副作用（幂等 no-op 或冲突，固定其一）；中途崩溃后模式仍为 ② 但密钥已销毁 → 闸门拒绝，可重试完成；**不做** `wal_checkpoint(TRUNCATE)` 编排、不写墓碑、不提升 Persona `epoch`（E7）。
- 密钥销毁持久性限制：E4 密钥仅内存；进程重启后密钥自然不存在（`securityMode` 在 DB 为 ① 时闸门拒绝）；若未来 E7 重新供给密钥，必须使用新指针/新密钥且保留"旧指针已销毁"的持久状态（写入 README 已知限制；E4 不实现持久销毁状态机）。

### 5.3 ①→② 语义（默认自此新记）

- 切②后仅允许**新记录**写入（`createRecord` 受模式校验）；**禁止**把主观记忆（已失真密文）自动转成完整事实（B5）。
- 追溯存档（显式窗口＋用户源＋同提交器校验＋AEAD）依赖 E5 提交器，本批**不实现**；`disposition` 仅接受 `new_records_only`，拒绝任何追溯参数（或 schema `additionalProperties:false`）；在 README/交付报告声明追溯窗口留 E5/E8。
- 模式切换审计须记录 `disposition`（本批固定 `new_records_only`）与操作者。

### 5.4 模式边界强制点

- 闸门第一步按 `personas.security_mode` 校验，模式①一律拒绝；写入路径同样校验（模式①不得新建）。模式①不提供任何读取完整事实的 API；模式②主观路径不变、事实读取只经闸门。
- 跨 persona 不共享缓存/队列/密钥；审计按 persona 隔离查询；错误响应不区分"不存在/越权/被拒"。

### 5.5 金丝雀与 E7 边界

- ②→① 的验收证据（实现阶段测试）：销毁密钥后 `resolveKey` 失败/`readViaGate` 拒绝；对库文件与 `-wal` 原始字节扫描金丝雀明文命中 0（完整事实本来只存 AEAD 密文，明文仅一次性内存）；`retain_ciphertext_without_key` 下行仍在但不可解；`delete_factual_records` 下行删除。
- **不做**：E7 的遗忘事务编排、墓碑、Persona `epoch+1`、`wal_checkpoint(TRUNCATE)`、备份恢复金丝雀全流程。若 Owner 要求 E4 调用 `wal_checkpoint` 或写墓碑，属于范围变更，须另行核准。

---

## 6. capability 集成（DP6）

### 6.1 现状与缺口

- contracts 已有：`CAPABILITY_SCOPES`（含 `factual:gate`）、`isCapabilityScope`、`FactualGateRequest/Response` 与 schema、`factual_gate_denied`、`SecurityMode`；**缺**模式切换 wire schema（E1 README 写"归 E4"）。
- SH-010 Registry：`adapter_registry` 缺 `scopes_json` 列（X2）；一个 adapter 一条 capability；签发只接受 `sources`/`personaIds`；`registry.authenticate` 不返回 scopes。
- `adapter-sdk`：无 gate/模式 API。

### 6.2 DP6 子问题与选项

**6-① contracts 是否变更**

- 选项 i（建议最小）：本批**不改 contracts**。闸门使用既有 `FactualGateRequest/Response`、`factual_gate_denied`、`CAPABILITY_SCOPES`；模式切换沿用管理 API 本地协议（同 SH-009 管理路由先例，管理 API 不属于 Adapter SDK）。后果：E1 README 的"模式切换契约归 E4"需在获批后做 doc-fix（说明 E4 以管理 API 本地协议实现，或登记后续契约批）。
- 选项 ii：在 contracts 增补模式切换 wire schema（如 `soul.persona.security_mode.view.v1` / `soul.persona.security_mode.switch.v1` / notice 常量或 schema）＋测试＋README。后果：共享核心文件改动，契约批扩大；但契约单一权威更完整。需 Owner 先批（AI-DEVELOPMENT-RULES §5/§6）。

**6-② adapter_registry scope 持久化（实现 `factual:gate` scope 的必要前提）**

- 选项 i（建议）：新增 migration（建议编号 0011，见 §9）给 `adapter_registry` 加 `scopes_json TEXT NOT NULL DEFAULT '[]'`（`CHECK(json_valid AND json_type='array')`），仓储/管理签发/轮换/视图同步承载 `scopes: CapabilityScope[]`；校验用 contracts `isCapabilityScope`、去重、非数组拒绝；既有行默认 `[]`（只影响新 scope，不影响 `/v1/stimuli`）。签发规则：请求任意 P3 scope（`memory:read`/`memory:propose`/`factual:gate`）时 `personaIds` 必须**恰好 1 个**（"新 scope 绑定单一 personaId"）；不含新 scope 时维持既有规则。轮换保留 scopes；吊销/过期沿用既有语义。
- 选项 ii：不改表，gate 只按 `persona_ids_json` 判定 → 不能满足"`factual:gate` scope 签发"；拒绝未授权 adapters 的 gate 调用只能始终拒绝或依赖额外配置，**不建议**（不满足 E4 任务书）。
- 选项 iii：新建独立 scope 表 → 与 DATA-MODEL §3.6 的 `scopes_json` 设计不符、表/仓储/迁移面更大；不建议。

**6-③ adapter-sdk 是否变更**

- 建议本批**不改**：适配器集成/gate 客户端归 E8；避免引入未在 E4 验收范围内的 SDK 表面。若 Owner 要求 E4 提供最小 gate client，须另行列入允许修改文件并加测试（默认不列）。

**6.3 闸门二次校验顺序（DP6 选项 i 落地后）**

1. 解析 `Authorization: Bearer` 并 `registry.authenticate`（摘要恒定比较、吊销/过期拒绝）。
2. 校验 entry `scopes` 含 `factual:gate` 且 `entry.personaIds` 恰为请求 `personaId`（单一绑定）；不满足 → 固定 `factual_gate_denied`（403），不做 gate 审计。
3. 调用 `factual-record` 闸门服务；服务再查 DB `personas.security_mode`（**第二重**），模式①一律拒绝并写 denied 审计（persona 存在时）。
4. 解密并返回一次性明文；审计 `caller = entry.entry.adapterId`。

---

## 7. Daemon 装配设计

### 7.1 依赖与装配

- `apps/soul-daemon/package.json` 增依赖 `@soul-harness/factual-record: workspace:*`（若 DP1 选项 A，传递依赖 memory-graph 由 workspace 解析）；根 `package.json` devDependencies 增 `@soul-harness/factual-record` 供 consumer-check；`pnpm-lock.yaml` 同步（离线 `--frozen-lockfile` 可复现）。
- 装配位置：Daemon 组合层（`daemon.ts`/`components.ts` 的装配路径）创建 `factual-record` 服务所需依赖（`Store`→persistence 仓储、`KeyProvider`（DP2 注入）、`now`），但**不把 Store/Provider 暴露给路由**；路由只拿服务窄接口（仿 `StimulusServices` / `AdapterManagementServices`）。若 DP2 选注入式，Daemon 组合接受可选注入的 `KeyProvider`（测试注入；生产默认无密钥，相关操作失败关闭），不读取 env/文件生成密钥。
- `LocalApiServerOptions` 增可选 `factualGate?: FactualGateRouteServices`（路由用）与 `management` 复用/新服务（模式切换走管理 Bearer）：未装配时路由不注册（既有 v1-only 测试不受影响）。

### 7.2 路由注册与 Bearer 豁免（安全关键）

- `server.ts` onRequest：`management` 判定为 `path.startsWith('/v1/') && !path.startsWith('/v1/health/')`；当前仅 `path === '/v1/stimuli'` 豁免管理 Bearer。E4 必须把 **`POST /v1/factual/gate`**（精确路径，非前缀）加入豁免并在路由内做 capability 认证；同时保证管理路由不接受 adapter capability（既有 Bearer 校验不变）。可维护一个显式常量白名单（`/v1/stimuli`、`/v1/factual/gate`）避免散落字符串；测试覆盖：
  - 管理 Bearer 打 `/v1/factual/gate` → 401；
  - adapter capability 打 `/v1/personas/:id/security-mode` → 401；
  - 缺/错 capability → 401 `auth_failed` 固定文案；
  - 带 `/v1/factual/gate/` 等变形路径不绕过（Fastify 404 固定信封）。
- 新路由文件：`src/api/routes/factual-gate.ts`（注册 `POST /v1/factual/gate`，校验 schema、认证/scope、调用服务、映射固定错误、`no-store`、`take()` 一次）；`src/api/routes/security-mode.ts`（`GET/POST /v1/personas/:personaId/security-mode`，Bearer 已由 server hook 强制；解析/校验 body；错误映射 daemon 本地枚举——403/400/409/404 固定文案）。
- 管理端 `PersonaView` 增 `securityMode`（由 daemon facade 通过 factual-record/或 persistence personas 读取组合；不改 runtime `PersonaSnapshot`）。若 Owner 不希望改 `PersonaView`，可仅由 `GET /security-mode` 返回（见 DP5 后果）。

### 7.3 日志

- Daemon `logger:false` 保持；路由与装配**不记录请求/响应体**；闸门拒绝/审计只有 DB 元数据表（`factual_gate_audits`）与无内容结构化日志；模式切换同理。禁止把明文、密钥、密文、capability 明文/摘要写入日志或错误体（沿用 A4）。

---

## 8. F4 处置（DP3：randomBytes 注入公开面收敛）

背景：E3 `encrypt` 公开签名带 `options.randomBytes`，`createMemoryGraphService` 也接受 `randomBytes`；E4 审查项 F4 要求闸门 API 不得暴露生产可注入确定性 nonce 的表面。

| | 选项 A：`./testing` 子路径 | 选项 B：内部符号/模块（不导出） | 选项 C：维持现状 |
| --- | --- | --- | --- |
| 做法 | `packages/factual-record/package.json` 增 `exports["./testing"]`，只在该子路径导出可注入 `randomBytes` 的测试工厂；主入口 `"."` 无注入参数。若 DP1 选项 A 且 Owner 同意同步改造 memory-graph，也把其确定性 seam 移到 `./testing` | 生产入口与公开类型都**不含** `randomBytes`；测试缝放在非导出内部模块，包内测试用相对路径导入；外部无法通过包名引入。无需新增子路径 export | 公开 API 带可选注入参数，靠代码审查/约定保证 Daemon 不传 |
| 优点 | 测试契约显式、可跨包消费；生产面干净 | 攻击面最小（包外完全不可达）；不改 exports 语义；实现简单 | 改动最小 |
| 代价/风险 | 新增子路径属于公开 API 面（需锁 `files`/exports/consumer-check 负例） | 外部测试无法用确定性 nonce；仅包内测试可用（E4 足够） | 仍违反"生产不得可注入确定性 nonce"的收敛要求；不推荐 |
| 对 memory-graph 的影响 | 若同步改造：改 E3 已合并包导出面（需 Owner 批准，属于共享核心改动）；不改则仅 factual-record 干净 | 同上，可不改 memory-graph，只保证 factual-record 入口无注入；E3 F4 作为既有项记录 | 无 |

**建议**：factual-record 选 **选项 B**（公开入口从不接受 `randomBytes`，确定性只存在于包内测试螺栓，例如内部 `createFactualRecordServiceForTest` 或注入到内部 crypto 模块）；若 DP1 选 A，实现时调用 memory-graph `encrypt` 时**不传 options**，生产固定走 `crypto.randomBytes(12)`。是否同步收敛 memory-graph 公开面（选项 A/B）请 Owner 在 DP3 中一并裁决；若不改，在 README/验收记录中记录为遗留项，不阻断 E4（闸门 API 本身无注入面）。consumer-check 需加类型负例：闸门服务创建/写入/闸门/切换参数不接受 `randomBytes`。

---

## 9. 数据模型 / migration

### 9.1 直接复用（无需新 migration 的部分）

- `0007`：`personas.security_mode` 读取（`PersonaRow.securityMode`）；E4 仅增加切换写方法。
- `0009`：`factual_records` 写入/读取/删除；`factual_gate_audits` 追加/分页读取（保留策略见 §9.4）。
- `source_event_id`：沿用 E2 决定——可空、无唯一索引；E4 不做幂等/唯一约束（E5 另立 migration）。
- 不修改 0001–0009 任何字节。

### 9.2 条件新增 migration（仅当选对应 DP 选项）

**（DP4 选项 A）`0010_security_mode_audits.sql`**：

```sql
-- 0010_security_mode_audits.sql — persona security mode switch audit (metadata only)
CREATE TABLE persona_security_mode_audits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id  TEXT NOT NULL REFERENCES personas(id),
  from_mode   TEXT NOT NULL CHECK (from_mode IN ('subjective_forgetting','complete_record')),
  to_mode     TEXT NOT NULL CHECK (to_mode IN ('subjective_forgetting','complete_record')),
  at          INTEGER NOT NULL,
  actor       TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  disposition TEXT NOT NULL CHECK (disposition IN ('delete_factual_records','retain_ciphertext_without_key','new_records_only')),
  CHECK (from_mode <> to_mode),
  CHECK (
    (from_mode = 'complete_record' AND to_mode = 'subjective_forgetting'
      AND disposition IN ('delete_factual_records','retain_ciphertext_without_key'))
    OR
    (from_mode = 'subjective_forgetting' AND to_mode = 'complete_record'
      AND disposition = 'new_records_only')
  )
);
CREATE INDEX ix_persona_security_mode_audits_persona ON persona_security_mode_audits (persona_id, at);
CREATE INDEX ix_persona_security_mode_audits_at ON persona_security_mode_audits (at);
```

- 仅元数据，无正文/哈希/密钥/密文；保留策略：E4 默认不自动裁剪（如需时间窗口/30 天保留请 Owner 指定，另加仓储裁剪与测试）。

**（DP6 6-② 选项 i）`0011_adapter_registry_scopes.sql`**：

```sql
-- 0011_adapter_registry_scopes.sql — DATA-MODEL §3.6 scopes_json 落地
ALTER TABLE adapter_registry
  ADD COLUMN scopes_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array');
```

- 既有行默认 `[]`（保持 `/v1/stimuli` 行为不变）；新 scope 的取值/唯一性/单 persona 绑定由仓储与 Registry 服务校验（DDL 只做 JSON 数组类型兜底）。若 Owner 不希望 E4 触碰 adapter_registry，则 6-② 被迫选 ii，E4 的 `factual:gate` 适配器闸门无法满足 E0，需缩小范围并写明。

### 9.3 schema 校验与升级测试（实现阶段）

- `expected-schema.ts` 更新表/列/索引（含新增表/列的机械列顺序）；`verifySchema` 覆盖截断到新末版；空库重放与"旧库（仅含 0001–0009）→ 升级"测试；结构漂移负例（删列/改 CHECK/少索引）报 `schema_mismatch`；每 migration 幂等与 checksum 校验按 E2 机制。
- migration 编号在建实现 PR 时按实际文件顺序最终确认（0010/0011 仅当对应选项生效；不可跳号或复用）。

### 9.4 审计保留（默认建议）

- `factual_gate_audits`：E2 归 E4 的保留策略明确为**本批不自动裁剪**（append-only）；如需保留窗口（例如 30 天）请 Owner 在附加确认项中给出数值与准入条件，再实现按时间裁剪仓储与测试。
- `persona_security_mode_audits`：同上，不自动裁剪。

---

## 10. 测试矩阵与证据口径

**总口径**：权威路径一律真实 SQLite（`openStore` + `migrate` 到当前末版，含 `secure_delete=ON`），禁止用 mock 冒充安全功能；禁止只测"能跑通"。金丝雀测试使用唯一 ASCII+UTF-8 标记串；扫描对象包括库文件、`-wal`、非密文列、审计行、错误体/异常体、结构化日志与 `JSON.stringify/inspect/模板字符串` 输出。

| 编号 | 范围 | 关键断言 | 否决/防绕过 |
| --- | --- | --- | --- |
| T1 | 模式① P0 守护（写入） | 默认/① persona：注入合法 factual 密钥后调用 `createRecord` 仍拒绝（`factual_write_denied`）；`factual_records` 行数为 0；HTTP 上不存在可让①写入的路径 | **否决项 V1a**：若去掉模式校验，注入 key 下写入会成功 → 测试必须失败；真实 SQLite/真实 KeyProvider，无 mock |
| T2 | 模式① P0 守护（读取/闸门） | ① persona（含绕过写入直接经仓储插入行＋注入可解 key 的场景）：`readViaGate` 与 `POST /v1/factual/gate` 一律 403 `factual_gate_denied`＋固定文案；写 `denied` 审计；不返回明文 | **否决项 V1b**：若去掉模式校验，闸门会解密出明文 → 测试必须失败；②对照 persona 同路径成功，证明非因环境恒失败 |
| T3 | 跨模式/跨 persona 无泄漏 | capability 绑定 A 请求 B 的 recordId/personaId 被拒（不区分不存在/越权）；把 B 行密文复制进 A 行（不同 persona/key/AAD）→ 解密拒绝；②→① 后（保留密文）仍拒绝且无 key；审计按 persona 隔离；任何响应/错误/审计不含 B 明文 | **否决项 V2**：旧实现（无 persona/AAD/mode 校验的直读）会返回明文或泄露存在性 → 测试失败；覆盖同 key 换行/换 persona 的 AAD 负例 |
| T4 | 闸门成功契约 | body 严格 schema；200 响应匹配 `factualGateResponseSchema`（ajv + `EPHEMERAL_KEYWORD`）；`content` 与写入一致（Unicode/空串）；`sourceEventId`/`createdAt` 语义正确；`Cache-Control:no-store` | 用真实 schema 校验，不能只断言字段存在 |
| T5 | 闸门固定错误面 | 401 `auth_failed`、403 `factual_gate_denied`、400 `schema_invalid`、429 `rate_limited`、500 `internal_error` 均匹配 contracts `errorResponseSchema`；所有失败路径 body/审计/日志无金丝雀；错误对象无 `cause`/堆栈/底层文本 | 所有失败路径参数化扫描金丝雀=0 |
| T6 | 一次性明文与无缓存 | `EphemeralText` 重复 `take()` 抛固定错误；`JSON.stringify`/`util.inspect`/模板字符串不含明文；篡改库中密文/密文 sha 后下一次读取失败（证明无实例/模块缓存）；服务不保存句柄 | 金丝雀扫描 + inspect/stringify 断言 |
| T7 | 密文落盘与审计元数据 | 写入后库文件与 `-wal` 无明文标记；`factual_records.content_enc` 为 AEAD 密文、`ciphertext_sha256` 只对密文计算；`factual_gate_audits` 行仅 6 列元数据（无正文/哈希/密钥/密文）；`caller`=`adapterId` 不出现 capability 明文/摘要 | 直接读仓储行与原始 DB 字节扫描 |
| T8 | AEAD/AAD 完整性 | 篡改 nonce/密文/tag/版本/截断、错密钥、错 AAD（persona/entityId/field/domain 任一改动）、跨行 blob 替换 → 统一拒绝且无 oracle；同 blob 连续两次解密成功（E3 F1 口径回归） | 若 DP1 复用，factual 实体 AAD 必须绑定 recordId |
| T9 | 模式切换 ②→① | 两种 disposition 行为正确：删行后行计数 0；保留时行字节不变；两者销毁后 `resolveKey` 失败/闸门拒绝/`denied` 审计；切换审计行字段正确（from/to/actor/disposition/at，无内容）；重复请求无副作用 | 真实 SQLite＋真实 provider；金丝雀命中=0（库＋`-wal`） |
| T10 | 模式切换 ①→② | 缺/错 `noticeVersion` 拒绝；成功切②后写路径即刻可用、历史行不会自动生成/迁移（无主观→事实通道）；审计 `new_records_only`；`target==current` 固定行为；CAS 并发冲突返回冲突且状态一致 | 断言返回的告知包含三条完整文案 |
| T11 | 模式切换失败关闭 | 模拟删除/审计/切换步骤失败（在不 mock 权威 SQLite 前提下用约束/关闭 store/注入故障点）验证：密钥已销毁不可回退、模式不半更新或失败关闭、错误固定文案 | 不 mock 权威路径 |
| T12 | capability 与 scope | 无 capability/过期/吊销/错摘要 → 401；无 `factual:gate` scope → 403 不写审计；scope 绑定 A 请求 B → 403；签发含 `factual:gate` 时 `personaIds` 必须恰 1 个；既有不含 scope 的 adapter 仍可发 stimulus（回归） | 真实 registry＋真实 SQLite 迁移测试；管理 Bearer 与 capability 互不通用（§7.2 四例） |
| T13 | 边界/依赖 | factual-record 不 import Archive/不读 archive 表；公开导出面无 `randomBytes`/仓储/Store/缓存；`sqlite_master` 无多余表；不新增 `memory_fts*`；无第三方运行时依赖 | consumer-check 类型负例＋包导出白名单断言 |
| T14 | 持久化与升级 | 空库重放＋0001–0009 旧库升级到新末版；`verifySchema` 通过；迁移 checksum 不可改；旧行默认模式①、旧数据不变；新表/列/索引结构漂移负例 | 真实 SQLite 迁移测试（E2 同款口径） |
| T15 | Daemon 路由 E2E | 真实 Daemon/Fastify（loopback、管理 Bearer、adapter capability、真实 store）：切换路由、闸门路由、PersonaView `securityMode`（如采纳）、`/v1/stimuli` 不回归、磁盘/日志金丝雀扫描 | 不以 unit mock 替代路由 E2E |
| T16 | consumer-check 与全量 | 按包名导入 `@soul-harness/factual-record` 做真实 SQLite 冒烟（写→闸门→②→①→金丝雀；契约 schema 校验）；负例：子路径拒绝/无 randomBytes 参数；干净克隆 `pnpm run check`（如遇既有并发超时按 E3 口径用 `--maxWorkers=2` 复跑并记录） | 提交物上干净 checkout 执行，工作区代证无效 |

**证据口径（沿 E3/规则 §8）**：实施方测试报告不是独立复跑证据；独立审查方的独立复跑＋金丝雀扫描由 Owner 安排。否决项测试须证明"若移除该防护，测试会失败"（旧实现/去掉校验变体会失败），不能写成仅"返回 403"的弱断言。

---

## 11. 允许修改文件清单与共享核心标记

> 最终清单随 Owner 对 DP1–DP6 的裁决在实施前定稿；实现严格限制在清单内，先方案后代码。

### 11.1 新增（非共享核心）

- `packages/factual-record/**`：`package.json`、`tsconfig.json`、`tsconfig.build.json`、`vitest.config.ts`、`README.md`、`src/**`、`test/**`。
- `apps/soul-daemon/src/api/routes/factual-gate.ts`、`src/api/routes/security-mode.ts`、对应 `apps/soul-daemon/test/**` 新测试文件。
- `docs/SH-013-E4-PLAN.md`（本稿）；实施后新增 `docs/reviews/SH-013-E4-ACCEPTANCE.md`（验收阶段）。

### 11.2 修改既有文件（[共享核心] 须按规则 §5/§6 先方案后审查）

| 文件 | 改动 | 触发条件 |
| --- | --- | --- |
| `docs/architecture/MODULES.md` | §3 `factual-record` 允许依赖增 `memory-graph`；§2 状态行更新（另含 E4 落地状态 doc-fix） | 仅 DP1 选项 A；改前先获 Owner 核准 |
| `packages/memory-graph/src/crypto/aead.ts`、`src/index.ts`、`test/**`、`README.md` | 增 `factual_record` 实体/字段/AAD 测试；`KeyProvider` 增按 persona 域失效；若 DP3 同步收敛则迁 randomBytes 注入面 | 仅 DP1 选项 A 或 DP3 同步改造 |
| `packages/memory-graph/src/crypto/key-provider.ts`、`src/service/memory-graph-service.ts` | 同上（接口/实现/测试） | 同上 |
| `packages/persistence/migrations/0010_security_mode_audits.sql`（新增，不是改旧文件） | 切换审计表 | 仅 DP4 选项 A |
| `packages/persistence/migrations/0011_adapter_registry_scopes.sql`（新增） | `adapter_registry.scopes_json` | 仅 DP6 6-② 选项 i |
| `packages/persistence/src/migrations/expected-schema.ts` | 新表/列/索引与 schema 指纹 | 触发任一 migration |
| `packages/persistence/src/repositories/personas.ts` | 增 `compareAndSetSecurityMode`（CAS：当前模式匹配→更新模式、`version+1`、`updated_at`；返回更新行或 null） | DP5 选项 A（必经） |
| `packages/persistence/src/types/rows.ts`、`src/repositories/index.ts`、`src/index.ts` | 新审计行类型/仓储工厂/导出（`PersonaSecurityModeAuditRow`、`createPersonaSecurityModeAuditRepository`） | DP4 选项 A |
| `packages/persistence/src/repositories/security-mode-audits.ts`（新增） | 元数据审计 append/listPageByPersona | DP4 选项 A |
| `packages/persistence/src/repositories/adapter-registry.ts`、`apps/soul-daemon/src/adapters/registry.ts`、`admin.ts`、`api/routes/adapter-management.ts` | `scopes` 字段解析/校验/签发/轮换/视图；P3 scope 单 persona 规则 | DP6 6-② 选项 i |
| `packages/persistence/test/**` | 新 migration/新仓储/新写方法/registry scopes 测试 | 对应触发 |
| `packages/contracts/**` | 仅若 DP6 6-① 选 ii：模式切换 schema/常量/tests/README | 非默认；须 Owner 批准 |
| `packages/adapter-sdk/**` | 默认不改 | 仅 Owner 另批 |
| `apps/soul-daemon/package.json`、根 `package.json`、`pnpm-lock.yaml` | 增 `@soul-harness/factual-record` 依赖（根 devDependency 供 consumer-check）、lockfile 手工/`pnpm install` 更新 | 必经 |
| `apps/soul-daemon/src/api/server.ts` | 注册新路由；`/v1/factual/gate` 精确豁免管理 Bearer；服务选项注入 | 必经 |
| `apps/soul-daemon/src/api/daemon-api.ts`、`src/api/wire.ts`、`src/components.ts`、`src/daemon.ts`（及 `main.ts` 如装配需要） | 管理 facade 读/切模式（经 factual-record 服务）；`PersonaView.securityMode`；装配注入 KeyProvider/服务 | 必经（若 Owner 不采纳 PersonaView 改动则相应缩减） |
| `apps/soul-daemon/src/api/errors.ts` | 如需管理本地码（如固定 `factual_gate_denied`/`notice` 相关映射）或新增网关错误映射 | 实现前定稿 |
| `apps/soul-daemon/test/**` | 路由 E2E、Bearer/capability 隔离、契约 schema、金丝雀 | 必经 |
| `tools/consumer-check/index.ts`、`run.mjs` | 新包消费冒烟＋类型负例 | 必经 |
| `README`/状态行 | `packages/factual-record/README.md`（新）；`packages/persistence/README.md`、`packages/memory-graph/README.md`（若改）、`apps/soul-daemon/README.md`、`docs/PLAN.md` 状态行（E4 落地口径、生产密钥未交付、限制） | 实施后（doc-fix 同批或单独小 PR，经 Owner 确认） |

### 11.3 明确禁止（未经新授权）

- 0001–0009 migration 文件；已冻结 ADR、`docs/P3-MEMORY-PLAN.md`；`docs/architecture/*` 除 Owner 先批的 MODULES §3/状态行；`packages/runtime/src/**`（默认不动）；`packages/adapter-sdk/src/**`；Archive/action/dream 任何表或代码；新增第三方运行时依赖；`memory_fts*`；读取 Sealed Archive 的任何路径；任何 `git push main`/auto-merge。

---

## 12. 回滚说明（forward-only 现实）

- **若实施包含新 migration（DP4/DP6）**：直接 revert 代码不是回滚——旧代码缺少新 migration 会触发迁移校验失败（`migration_not_found`）或 `verifySchema` `schema_mismatch`，Daemon 启动在 MIGRATING 阶段失败并走既有清理路径。正确回滚：前向补偿新 migration（或备份恢复），已升级库不得手改；回滚说明随 migration 提交写入 README。
- **若仅纯代码（无新 migration 的选项组合）**：可 revert 实现提交；新增 `packages/factual-record` 与 daemon 路由卸载后模式①默认行为不变，已有 DB `security_mode` 仍保持 `subjective_forgetting` 默认；但已发生切换的 persona 的状态数据保留在 DB（无法通过回滚代码"取消"已切模式或已销毁密钥）。
- **数据处置不可逆**：②→① 后密钥销毁/行删除不可恢复（真实遗忘方向）；回滚不恢复密钥；备份恢复需按 TRUST-BOUNDARIES §11.4 做金丝雀校验（E7 流程，E4 不实现）。
- **改动 memory-graph（DP1 A/DP3）**：属附加 API（新实体/新方法）或导出面收敛；回滚需同步撤销调用方并保留已存在的密文可读性测试（若已写入 factual 记录且回滚到旧版 memory-graph，旧代码无法解密 factual 记录——须按前向补偿处理，并在 README 说明）。

---

## 13. 需 Owner 拍板事项汇总（DP1–DP6 与附加确认）

| # | 决策点 | 选项 | 建议 | 边界后果摘要 |
| --- | --- | --- | --- | --- |
| DP1 | factual-record 的 AEAD/KeyProvider 来源 | A 复用 memory-graph（先改 MODULES §3＋增补 factual 实体/域失效）；B 包内自实现（不改 MODULES/不动 memory-graph） | A | A 需批 MODULES §3 并改共享包；B 代码双份/需同强度测试。两者都保持域隔离、无 archive 域 |
| DP2 | 事实密钥供给范围 | A 本批注入式（同 E3；生产文件主密钥/包裹/轮换/销毁持久化归 E7/Daemon）；B 本批含生产主密钥/包裹（扩围） | A | A 必须显式写"生产密钥未交付"，模式②生产默认失败关闭；B 需范围变更与密钥文件安全设计。二者不得悬空 |
| DP3 | F4：闸门 API 的 `randomBytes` 注入收敛 | A `./testing` 子路径；B 内部符号（不导出）；C 维持现状（不推荐）；并裁定是否同步收敛 memory-graph 公开面 | B（factual-record）；memory-graph 是否同步由 Owner 定 | 生产 API 不得可注入确定性 nonce；A 需新增 exports 子路径与负例；B 外部测试不可用确定性 |
| DP4 | 切换审计持久化形态 | A 新表 `persona_security_mode_audits`（migration 0010，DDL 见 §9.2）；B 复用既有审计（语义不符，不推荐）；C 仅结构化日志（不推荐） | A | A 引入新 migration（forward-only 回滚现实）、expected-schema 更新；仅元数据无内容 |
| DP5 | `security_mode` 切换写路径与表归属 | A persistence `personas` 仓储加 CAS 写方法、`factual-record` 服务编排（runtime 不动，单一表写入口仍在 persistence）；B 放 runtime `PersonaLifecycle`（需改 runtime，且 runtime 依赖不含 factual-record，需额外依赖/编排变更） | A | A 不触碰 runtime；`PersonaView.securityMode` 由 daemon 组合读取。B 需批 MODULES/runtime 改动，且切换处置跨层顺序更难保证 |
| DP6 | contracts / adapter-sdk / Registry scope | 6-① contracts：i 不改（管理切换本地协议，闸门用既有契约）或 ii 增模式切换契约；6-② Registry：i 新 migration 0011 加 `scopes_json` 并按规则签发/校验，或 ii 不改（无法满足 `factual:gate` scope 门控）；6-③ adapter-sdk：不改（E8） | 6-① i、6-② i、6-③ 不改 | 6-② i 引入第二张/第二个 migration（0011）并改 adapter registry 仓储/管理端/测试；若 6-② ii，则 E4 适配器闸门无法按 E0 验收，需缩范围并记录 |

### 附加确认项（不另占 DP 编号，请 Owner 一并回复）

1. **闸门路由与错误面**：`POST /v1/factual/gate`；错误按 contracts `ErrorResponse` 固定码/文案输出（`factual_gate_denied` 403 等），与现有 `/v1/stimuli` 本地信封不同（X4）；是否同意闸门采用 contracts 错误面，且不顺手改 stimuli。
2. **写入路径暴露面**：E4 只做 `factual-record` 服务级写入（E5 提交器/内部调用），不开适配器 HTTP 写入端点（R2）；是否确认。
3. **追溯窗口**：①→② 本批只接受 `new_records_only`；追溯存档（显式窗口/用户源/提交器校验/AEAD）留 E5/E8；是否确认。
4. **金丝雀与 E7 边界**：E4 只做密钥销毁＋范围内的金丝雀证据；不调用 `wal_checkpoint`、不写墓碑、不提升 `epoch`；是否确认。
5. **审计保留**：`factual_gate_audits` 与切换审计本批默认不自动裁剪；如需保留窗口（如 30 天）请给数值。
6. **`PersonaView.securityMode`**：是否同意管理 API 的 persona 视图增加 `securityMode`（daemon 组合读取，不改 runtime）。
7. **切换审计失败与同模式请求语义**：切换已生效但审计写入失败时的处理（告警并继续 vs 失败关闭）、同模式请求（幂等 200 vs 409）请固化。
8. **DP2 若选 A**：授权后在 docs/PLAN、persistence/README、E2 计划中做 X1 措辞同步（doc-fix，不改 ADR/契约实质）。

---

## 14. 已知限制 / 状态诚实

- 本文件是方案稿；**未获得实施授权**；在 Owner 对 DP1–DP6 与附加项裁决前，不进行任何代码实现、migration 编写或分支/PR 实现提交。
- 实现完成且通过审查前，不得声称"E4 完成/闸门可用/模式②可用/记忆功能完成/遗忘完成/认知完成"。
- 模式①默认不启用完整事实；模式②只有用户命令可开启，且开启文案三条须全部呈现。
- DP2 选 A 时：Daemon 默认无生产密钥供给；模式②写入/读取需注入的 KeyProvider，否则失败关闭；生产密钥托管/包裹/轮换/销毁持久化未交付（E7/Daemon）。
- 密钥/明文受 JS 字符串不可原地零化限制（沿 E3 A2d 口径）：保证为无缓存、短作用域、Buffer 零化、一次性句柄、固定错误文案及金丝雀扫描命中=0，不声称 GC 物理抹除。
- ①→② 追溯存档、E5 提交器幂等、E7 遗忘事务（墓碑/epoch/wal_checkpoint/备份恢复金丝雀）均不在本批；`OPEN-SH013-E3-01` 归 E5。
- ②→① 保留密文后，若未来密钥重新供给（E7），必须使用新指针/新密钥且持久记忆"旧指针已销毁"；E4 仅内存墓碑，重启后旧密文不可被闸门读取的前提是模式仍为①或密钥未重新供给。

---

## 15. 流程与后续（待 Owner 指令）

1. 本方案稿提交独立审查方预审（AI 架构审查）。
2. Owner 依据审查意见与 §13 裁决 DP1–DP6 及附加项，核准方案。
3. Owner 另行授权实施（从基线 `46e42c7b4344ba93d8986ea26bf5bf3f3932f1b6` 创建实现分支）→ DSH 实现 → PR → 独立审查逐行审查 → Owner 合并 → Owner 整批验收签署。
4. 共享核心文件（MODULES/persistence/memory-graph/contracts/daemon 装配）按规则 §5/§6 先方案后审查；禁 push main、禁 auto-merge。
5. 实施交付报告按 AI-DEVELOPMENT-RULES §12 模板（做了什么/状态/测试/是否改运行时/边界安全/未决/下一步），证据口径按 §10。
