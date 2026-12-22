# `@soul-harness/factual-record` — complete record 领域服务（SH-013 E4）

- **地位**：P3 领域能力包（[MODULES](../../docs/architecture/MODULES.md) §3：依赖 `contracts`、`persistence`、`memory-graph`）。
- **当前状态**：**E4 已合并（P0 安全复核签署与 Owner 授权确认见 `docs/SH-013-E4-PLAN.md` §16）**。提供 `security_mode` 读取/切换编排、complete mode notice、服务级 factual record 写入、读取闸门（`readViaGate`）与审计编排，以及装配层默认失败关闭的空 `KeyProvider` 工厂 `createEmptyKeyProvider`。
- **状态诚实**：模式②逻辑已落地、生产待 E7 供钥——生产默认空 provider 下闸门恒失败关闭；不声称"完整记录已可用/记忆功能完成/遗忘完成"。
- **不声称**：不提供适配器 HTTP 写入路由（E4 只服务级写入；外部读取只经 Daemon `POST /v1/factual/gate`）；不提供生产密钥供给（DP2 A 注入式，密钥文件/包裹/轮换归 E7/Daemon；本包只提供空 provider 工厂供装配默认失败关闭）；不提供 `POST /v1/stimuli` 改造（X4）；不做追溯处置与金丝雀清理（E5/E8）；不调 `wal_checkpoint`、不写墓碑、不提升 epoch（E7）。

## 1. 负责什么 / 不负责什么

负责：

- **模式校验与切换**：读取 persona 的 `security_mode`；①→② 要求 `noticeVersion` 精确匹配 `complete_record_notice_v1` 与 `disposition='new_records_only'`；②→① 要求 `disposition` 为 `delete_factual_records` 或 `retain_ciphertext_without_key`。先整域失效密钥（`invalidateDomain`）→ 可选分页删除 `factual_records` → `personas.compareAndSetSecurityMode`（共享 `version` OCC CAS）→ 切换审计（最多 3 次重试；耗尽时告警 `factual_mode_switch_audit_gap`、metric 化日志并返回 `auditRecorded: false`，不失败关闭）。同模式请求幂等返回当前视图，`changed:false, auditRecorded:false`，不写审计、不销毁密钥。
- **告知文案**：`COMPLETE_RECORD_NOTICE`（三条固定中文）与 `COMPLETE_RECORD_NOTICE_VERSION`。
- **服务级写入**：`createRecord` 仅在模式②允许；读取 persona、解析密钥、生成 `fact_`+32 位小写 hex（128-bit 随机）ID、AES-256-GCM 加密、插入 `factual_records`。ID 插入冲突按重试预算 3 次总尝试，耗尽 → `factual_id_collision`，禁止静默覆盖。
- **读取闸门**：`readViaGate` 是唯一解密入口。模式①一律拒绝；校验 persona 作用域、`ciphertext_sha256`、密钥指针域 `factual` 与密钥指针匹配；解密正文放入 `EphemeralText` 一次性句柄；所有拒绝统一 `factual_gate_denied`；写元数据 `granted` 审计（失败则销毁句柄并拒绝明文）；`denied` 审计尽力写。审计只记录 `personaId`/`recordId`/`caller`/结果与时间，不记录正文、密文、密钥或 capability。
- **错误模型**：固定 10 个错误码与固定英文文案，不挂 `cause`/`details`。

不负责：

- Daemon 路由、Bearer/capability 鉴权、per-capability 限流与 `Cache-Control: no-store`（`apps/soul-daemon`）。
- 生产密钥文件/包裹/轮换/销毁状态机（E7/Daemon）；本包只通过构造参数接收注入的 `KeyProvider`，公开入口不暴露 `randomBytes` / 测试 seam（DP3 B：无 `randomBytes` 公开入口）。
- 适配器写接口、追溯模式①归属、`wal_checkpoint`、erasure 墓碑、epoch 提升（E5/E7/E8）。

## 2. 安全边界

- **AAD 固定唯一串**（DP1 A，与 E3 共用 `KeyProvider`）：
  `soul.factual.aead.v1\nfactual\n<personaId>\nfactual_record\n<recordId>\ncontent_enc`
  跨 persona/跨记录/跨域/跨实体搬运密文均认证失败。
- **factual record ID**：opaque 非身份令牌，形状 `FACTUAL_RECORD_ID_PATTERN=^[A-Za-z0-9._:-]{1,128}$`；约定生成 `fact_` + 32 位小写 hex；不是 IDENTITY-PROTOCOL §3.1 辅助前缀。
- **密钥作用域**：只使用 `domain='factual'` 的指针；模式②→① 时整域失效为零化删除并写精确复合键 `personaId\ndomain\nkeyPointer` 墓碑，旧指针不可复用；新指针可经 `injectKey` 注入。`KeyProvider` 不读文件/env/磁盘，不写日志。
- **明文纪律**：正文只在本地作用域与一次性 `EphemeralText` 中；失败路径与审计失败路径均销毁句柄；金丝雀不可出现在 SQLite/WAL、日志、错误体或审计行。

## 3. 对外接口（包根单一入口）

```ts
createFactualRecordService({
  store,        // persistence Store（真实 SQLite）
  keyProvider,  // memory-graph KeyProvider（注入式）
  now?,         // () => number
  logger?,      // { warn(event, fields) }
}): FactualRecordService
// createRecord / readViaGate / getMode / switchMode / getCompleteRecordNotice
// 类型：CreateFactualRecordInput、FactualRecordView、ReadViaGateInput、
//       FactualGateReadResult、SecurityModeView、SwitchSecurityModeInput、
//       SecurityModeSwitchResult、FactualRecordLogger

createEmptyKeyProvider(): KeyProvider // 空密钥库工厂（装配层默认失败关闭；支持 injectKey）
COMPLETE_RECORD_NOTICE_VERSION // 'complete_record_notice_v1'
COMPLETE_RECORD_NOTICE         // frozen { version, statements: [三条中文] }
FACTUAL_RECORD_ERROR_CODES     // 10 个固定错误码
FACTUAL_RECORD_ERROR_MESSAGES  // 固定英文文案
FactualRecordError / isFactualRecordError
```

公开入口不导出 `createFactualRecordServiceInternal` 或测试 seam；`randomBytes`/时钟失败注入仅包内测试可见。子路径导入被 `exports` 拒绝。

## 4. 错误码闭集（10）

`factual_invalid_argument`、`factual_not_found`、`factual_write_denied`、`factual_gate_denied`、`factual_mode_transition_invalid`、`factual_mode_conflict`、`factual_notice_ack_required`、`factual_id_collision`、`factual_storage_failed`、`factual_key_unavailable`（HTTP 映射在 Daemon：闸门 403 `factual_gate_denied`；管理切换 400/404/409/500 固定信封）。

## 5. 测试与验证

`packages/factual-record/test`（真实 SQLite 临时文件、禁 mock）：

| 文件 | 覆盖 |
|---|---|
| `test/write-mode-guard.test.ts` | 模式①写入拒绝、模式②加密落库、ID 格式/冲突重试耗尽、密钥失败、金丝雀=0 |
| `test/gate.test.ts` | 模式①拒绝、跨 persona/跨行/缺记录/篡改/密钥失效拒绝、一次性句柄、granted/denied 元数据审计、caller、审计失败销毁句柄 |
| `test/mode-switch.test.ts` | ①→② notice/disposition 校验、②→① retain/delete、整域失效与删除、CAS 冲突、审计重试与失败告警、同模式幂等 |
| `test/boundaries.test.ts` | 导出面/子路径/无 `randomBytes` 公开入口/错误闭集/无 runtime 依赖 |

全量 `pnpm run check` 与 `tools/consumer-check` 覆盖真实 SQLite 消费冒烟及负例。
