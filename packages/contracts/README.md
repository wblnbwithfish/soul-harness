# @soul-harness/contracts

Soul Harness 协议契约包：提供 wire 类型、JSON Schema、枚举与标识格式的类型/接口。

## 状态

**半成品（half-baked）**：P2 已验收，P3 未实现。仅供预览，不保证稳定性。

## 安装

```bash
npm install @soul-harness/contracts@half-baked
```

## 用法

```ts
import { CONTRACTS_VERSION } from '@soul-harness/contracts';

console.log(CONTRACTS_VERSION);
```

## 许可

LGPL-3.0-only

## 仓库

https://gitee.com/wblnn/soul_-harness_2.0

---

- **地位**：线协议（HTTP / WS / IPC / JSON）的**唯一权威定义**。任何模块需要跨边界传数据，
  类型与 Schema 都取自本包，不得各自复制一份。
- **状态**：**已实现（协议层）**。类型、枚举、34 份 JSON Schema 与纯格式校验已落地并有测试；
  测试路径 `packages/contracts/test/`，命令见本文末尾。
- **契约版本**：`CONTRACTS_VERSION = 1.3.0`（1.3.0 加入 SH-013 E1 的 P3 记忆网络与 factual gate wire 契约；不表示运行时已实现）。

- **上位文档**：`docs/architecture/IDENTITY-PROTOCOL.md`、`DATA-MODEL.md`、`RUNTIME-LIFECYCLE.md` §7、
  `TRUST-BOUNDARIES.md` §5.4–§5.5 与 §6（输入信任边界）、`MODULES.md` §2–§3。

> "已实现"仅指**契约**已实现并经过测试，**不表示**运行时、存储、Ingress 或 Archive Writer 存在。
> 本包不启动任何进程，不打开任何文件。
>
> **v2 边界（1.2.0）**：`soul.ws.v2` 只提供 wire Schema、严格类型、子协议常量与纯选择函数；不提供 Daemon 接线、订阅状态、投影状态、socket/HTTP 或数据库读取。v1 的 Schema／类型／fixtures 不变。
>
> **E1 边界（1.3.0）**：`memory` / `factual` 只提供 wire Schema、类型、纯格式/成员校验与能力 scope 常量；不实现提交器、加密、activation、迁移、隐私过滤、闸门执行或读取接口。

---

## 1. 负责什么

| 类别 | 内容 |
|---|---|
| 标识符 | 六类核心 ID、`tsk` / `cnf` / `mem` / `edg` / `frg` 辅助 ID、`FactualRecordId`、`archiveRef` / `bootId` 的**格式**与品牌类型 |
| 枚举 | `EventStatus` / `AttentionOutcome` / `ArchiveState` / `ArchiveWriterState` / `ArchiveDisposition` / `RetentionClass` / `StatusReason` / `Channel`；`SecurityMode` / `MemoryLifecycle` / `SourceImpression` / `SubjectiveTime` |
| 信封 | **两层**：`StimulusInputV1`（适配器提交，无 `receivedAt`）与 `StimulusV1`（Ingress 归一化，`receivedAt` 必填） |
| 响应 | `AckResponse`（只有 `eventId` + `status`）、`ErrorResponse`（`ErrorCode` + **固定的** `message`） |
| Archive IPC | `append` / `status` / `compare` **三套独立的请求与响应**；`append` 响应是四型判别联合 |
| Memory wire | `memory.encode` proposal、只读 active set/request/response、`RenderedMemoryView`、emotion v1、node/fragment/edge 完整视图 |
| Factual gate | `factual.gate` request/response；只含一次性明文与必要元数据，不含 Archive/密文/密钥/哈希 |
| Capability | `memory:read` / `memory:propose` / `factual:gate` 的 scope 常量与纯成员校验 |
| Schema | 34 份 draft-07 JSON Schema（既有 21 份 + SH-013 E1 11 份 + SH-015 S1 2 份），按 `$id` 注册在 `SCHEMAS` 中 |
| 常量 | 两个协议版本、错误码到 HTTP 状态码的映射、错误文案目录、可重试错误码 |

## 2. 不负责什么（硬边界）

1. **不生成 ID**。生成属于 `runtime`（IDENTITY-PROTOCOL §2）。本包只有 `parse*` / `is*` 校验，
   没有 `newXxxId()`。
2. **不生成 `receivedAt`**。时间戳由 Ingress 在受信任路径内打；本包只声明"输入层没有这个字段"。
3. **不访问数据库、不做列映射**。`snake_case ⇄ camelCase` 由 `persistence` 负责。
4. **不做 IO**：不读文件、不连网络、不读时钟、不读环境变量。
5. **不持有状态**：所有导出要么是常量，要么是纯函数。
6. **不查注册表**：`adapterId` / `source` 是否**已注册**由 `adapter-sdk` 判定；本包只校验**格式**。
7. **不承担业务语义**：不判断"该不该记"、不判断归档范围、不解释内容。

## 3. 依赖

- **运行时依赖：无**（`"dependencies": {}`）。
- 开发依赖由 Monorepo 根统一提供：`typescript`、`vitest`、`ajv`（**仅测试**）、`@types/node`。
- 包管理器与 Node 版本在根 `package.json` 中锁定（`packageManager` / `engines`），见根 README。

## 4. 目录

```
packages/contracts/
├─ src/
│  ├─ index.ts               # 唯一公共入口
│  ├─ version.ts             # 输入层 / 归一化层 两个协议版本
│  ├─ json.ts                # JsonValue（payload 的类型上界）
│  ├─ ack.ts                 # AckResponse
│  ├─ ids/{patterns,types,validate}.ts
│  ├─ events/{enums,status-reason}.ts
│  ├─ errors/{codes,error-response}.ts
│  ├─ envelope/v1.ts         # StimulusInputV1 + StimulusV1
│  ├─ archive/ipc.ts         # 三接口 + append 判别联合
│  ├─ memory/{enums,registry,types}.ts
│  ├─ factual/types.ts
│  ├─ capability/scopes.ts
│  └─ schemas/               # 34 份 draft-07 Schema + SCHEMAS 注册表（含 v2/memory/factual wire）
└─ test/                     # vitest + fixtures
```

## 5. 用法

```ts
import {
  SCHEMAS,
  STIMULUS_INPUT_VERSION,
  isPersonaId,
  isCoreId,
  parseEventId,
  ERROR_MESSAGES,
  type StimulusInputV1,
} from '@soul-harness/contracts';

// 1) 适配器入口只校验输入层（无 receivedAt）
validate(SCHEMAS['soul.stimulus.input.v1'], incoming);

// 2) Ingress 归一化后可再校验一次内部信封
validate(SCHEMAS['soul.stimulus.v1'], normalized);

// 3) 纯格式校验（不生成、不改写）
isPersonaId('psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC'); // true
isCoreId('tsk_01JQ8Z6B7P9R1T3V5X7Z9A2BDF');     // false —— 辅助 ID 不属于六类核心

// 4) 错误文案只能是目录里的固定值
ERROR_MESSAGES.archive_unavailable; // 'archive is temporarily unavailable'
```

## 6. 关键设计决策

### B1 — `payload` 是开放的扩展区，不是聊天消息白名单

信封负责**稳定字段与事件身份**；`payload` 是适配器/插件自己的版本化 JSON 对象，只要求：

- 必须是 JSON 对象；
- 必须带 `kind`（小写带命名空间，如 `qq.message` / `mc.world`）与 `version`（整数 ≥ 1）；
- 其余字段自由。

核心 **不枚举**任何平台事件类型。**扩展不能绕过核心约束**：身份、鉴权、Persona 作用域全部在信封顶层校验，
核心从不从 `payload` 里读身份；请求体大小限制属于 Ingress 运行时职责。

### B2 — 顶层封闭，`payload` 开放

两层信封的顶层都是 `additionalProperties: false`：未知顶层字段返回 `schema_invalid`，不得静默忽略。
开放区只有 `payload` 一处。

### B3 — ACK 只有 `eventId` + `status`

即时失败走 `ErrorResponse` + `ErrorCode`；事件的后续状态与原因码由**状态查询**负责，不混进 ACK。
Schema 用 `additionalProperties: false` 把这条变成硬失败。

### B4 — `receivedAt` 只能由 Ingress 生成（双层信封）

| 层 | Schema | 有 `receivedAt`？ | 谁能构造 |
|---|---|---|---|
| 适配器输入 | `soul.stimulus.input.v1` | **没有该字段** | 任何外部适配器 |
| 归一化 | `soul.stimulus.v1` | **必填** | 只有 Ingress |

- 适配器提交 `receivedAt` → 输入层判为未知顶层字段 → `schema_invalid`。**不是**"可选"，也**不是**"被覆盖"。
- `occurredAt` 两段都可选，属**来源自报**：可缺失、可偏斜、可错误，不作为系统权威时间。

### B5 — `append` 响应是判别联合，非法组合不可表示

| `result` | `archiveRef` | `errorCode` |
|---|---|---|
| `archived` | **必须有** | 禁止 |
| `duplicate` | **必须有** | 禁止 |
| `conflict` | 禁止 | 禁止 |
| `error` | 禁止 | **必须有** |

TypeScript 用四型联合表达，JSON Schema 用四分支 `oneOf`（每支封闭）。两边都把非法组合挡死。

### B6 — 错误文案是固定目录，不是自由文本

`ErrorResponse.error.message` 必须等于 `ERROR_MESSAGES[code]`。Schema 的 `oneOf` 逐码钉死配对关系，
因此**无法**把异常字符串、堆栈、文件路径或输入片段拼进响应——这类文本只会让校验失败。
新增或修改文案属于契约变更，不是运行时决定。

### 附：`compare` 的边界（TRUST-BOUNDARIES §5.5）

- 请求**允许**候选正文（`candidateBody`），并强制绑定 5 个身份字段，使一次调用只能对应"一个事件的一次投递"。
- 响应**只有** `match` / `conflict` / `not_found`，连 `eventId` 都不回显。
- `status` 请求只带 `eventId`，响应三个字段；`append` 请求可带原文，响应只可能多一个 `archiveRef`。

> **E1 的 `SCHEMAS` 新增 11 份**：`soul.memory.node.v1`、`soul.memory.fragment.v1`、`soul.memory.edge.v1`、`soul.memory.emotion.v1`、`soul.memory.active_set.v1`、`soul.memory.read.request.v1`、`soul.memory.read.response.v1`、`soul.memory.encode.proposal.v1`、`soul.memory.rendered_view.v1`、`soul.factual.gate.request.v1`、`soul.factual.gate.response.v1`。

## 7. SH-013 E1 — P3 记忆网络与 factual gate 契约

### 7.1 权威边界

- 本批只定义 wire 契约；**不实现** ID 生成、Migration、提交器、activation、遗忘事务、隐私过滤、闸门执行或刺激正文读取（E5 前置）。E2 以本批契约为 0007–0009 的输入；E4 负责模式切换、`security_mode` 与闸门运行时校验（capability `factual:gate` scope 签发单 persona 绑定与闸门二次校验；路由在 Daemon，沿用本批 `FactualGateRequest/Response` 与 `factual_gate_denied`）；E5 负责提交器/版本校验/tempId 引用；E8 负责适配器集成与外部 transport 接入（不改变 E4 闸门核心语义）。**X3 修订（E4 开工授权 DP6 6-① i）**：模式切换不新增 contracts 契约，E4 以 Daemon 管理 API 本地协议实现。
- **F1 字段名**：完整 `MemoryEdge` 与活跃边使用机械映射列名 **`srcId` / `dstId`**；不另做语义重命名。提案边仍用 `fromTempId` / `toTempId`。
- **S2 可空字段约定**：完整视图/活跃视图的字段全部 required；DB 可空列以 `T | null` 出现在 wire 上，不得省略。提案的可选字段用 `?`。
- **节点正文经片段呈现**：完整 `MemoryNode` 视图不含正文；正文只通过 `MemoryFragment.text`（及活跃片段视图）呈现。E3 负责完整 node/edge/fragment 读取与解密片段；E5 负责提案校验、加密、片段生成、正式 ID 换发与幂等。**完整 node/edge 视图不是适配器端点载荷**；适配器读面只使用 `active_set` 最小视图。

### 7.2 版本与作用域语义

- `MemoryEncodeProposal` 的 `baseVersion` / `baseEpoch` 为**批级必填**，语义固定为参照 `personas.version` / `personas.epoch`；`baseVersion ≥ 0`、`baseEpoch ≥ 1`。
- `soul.memory.read.response.v1` 顶层必填 `baseVersion`（`personas.version` 快照）；`soul.memory.active_set.v1` 自身携带 `personaId` + `baseEpoch`，不得无作用域单独使用。**SH-013 E6 窄批澄清**：`ActiveMemorySet.baseEpoch` 的语义与品牌类型为 `PersonaEpoch`（Persona 遗忘代际），线协议仍为 `integer ≥ 1`，与节点 `contentEpoch` 不可互换。
- **SH-013 E6 additive 入口种子**：`MemoryReadRequest` 新增可选 `seedNodeIds?: MemoryNodeId[]`（最多 20 个、唯一、合法节点 ID；缺省/空数组合法，保持既有 `{ personaId, limit? }` 请求兼容）；Schema 不校验节点归属/lifecycle（归 E6 读服务，跨 persona/不存在 seed 不采纳且不泄漏）。**DP4 澄清**：新增可选 `seedMode?: 'explicit' | 'baseline'`（默认 `explicit`；旧请求不带该字段仍合法且行为＝仅显式种子；`baseline` 由适配器显式 opt-in 选择内核确定性基线，入口策略决定权仍在适配器/外部，符合 E0 §6.1）。`soul.memory.read.request.v1` 仍为 34 份 Schema 之一，无破坏性线协议变更。
- **SH-013 E6 additive 响应预算字段（TASKBOOK 增量）**：`soul.memory.read.response.v1` 新增可选顶层 `truncated?: boolean` 与 `fragmentBudget?: { maxFragments, maxBytes, returnedFragments, returnedBytes, truncated }`（`additionalProperties:false`）；旧响应 `{ baseVersion, activeSet }` 仍合法，属非破坏性 additive；具体预算计算与截断语义归 runtime read service。
- `MemoryNode.contentEpoch ≥ 1`；`stateVersion ≥ 0`。`ContentEpoch`、`PersonaEpoch` 与 `StateVersion` 在类型上不可互换。
- 提案 `nodes` 允许 `minItems: 0`；空批由 E5 校验 `edges=0` 后作 no-op done。提案节点 `text` 可选（B2）。
- `tempId` 只保证形状；批内唯一、端点 ∈ 本批、空批规则与未注册 kind/relation 的拒绝均归 E5。`tempId` 可以形似正式 ID，但绝不可用来查库。

**SH-015 S1** 新增 `soul.memory.association.request.v1` 和 `soul.memory.association.response.v1`。`prepare` 返回按选择读取的限量正文和回执，`resolve` 提交回执、原选择、有限分数与可选情绪，返回最多三个联想节点及对应片段。`SEMANTIC_WINDOW` 定义单段字节数、候选数量和强度门槛。请求不接受查询正文、模型地址或嵌入向量。回执、正文、分数和情绪输入仅供本次使用。见 [协议正反例](test/memory.test.ts)和 [S1 范围](../../docs/reviews/SH-015-SEMANTIC.md)。

### 7.3 错误与 `x-ephemeral`

新增错误码（均不可重试）：`memory_kind_unregistered`（400）、`memory_relation_unregistered`（400）、`factual_gate_denied`（403）、`memory_proposal_stale`（409）。`factual_gate_denied` 对模式①、跨 persona、记录不存在统一拒绝；H13 迟到提案以 409 `memory_proposal_stale` 拒绝且不落 DB 审计。`RETRYABLE_ERROR_CODES` 不变。

`x-ephemeral` 是**注解型关键字**，落点为：提案节点 `text`、片段 `text`、闸门响应 `content`、渲染视图 `text`。未经注册的 ajv 在 `strict:true` 下会编译失败；消费方必须注册（本仓库以真实 ajv v8 实测通过的关键字定义形态为准）：

```ts
import Ajv from 'ajv';
import { EPHEMERAL_KEYWORD } from '@soul-harness/contracts';

const ajv = new Ajv({ allErrors: true, strict: true });
ajv.addKeyword(EPHEMERAL_KEYWORD);
```

该关键字只做注解，不改变字段类型校验；测试 helper 与 README 使用同一形态。明文只存在于一次性对象/进程内存；本包不写日志、检查点或异常体。

### 7.4 枚举与受限 JSON

- `SecurityMode`、`MemoryLifecycle`、`SourceImpression`、`SubjectiveTime` 在本批封闭；E1 只定义 `SecurityMode`，模式切换契约归 E4（DP6 6-① i：以 Daemon 管理 API 本地协议实现，不改 contracts），`erasure_tombstones` 契约归 E7。
- `subjectiveTime` v1 仅有 `today` / `recently` / `long_ago`；**有意收窄**，结构化时间留 v2。
- `emotionJson` v1 恰为 `{ schema: 'soul.memory.emotion.v1', vector: [3 个数，-1..1], labels: ['positive'|'negative'|'neutral'|'mixed']（0..4 去重） }`；`additionalProperties:false`，禁自由文本事件描述。`mixed` 表示混合/矛盾情绪；v2 扩展路径为先新增 schema 版本，再扩展向量/标签集合。

## 8. 测试与命令

```bash
# 仓库根
pnpm install --frozen-lockfile
pnpm --filter @soul-harness/contracts typecheck
pnpm --filter @soul-harness/contracts test
pnpm --filter @soul-harness/contracts build
```

覆盖内容：

| 测试文件 | 覆盖 |
|---|---|
| `test/ids.test.ts` | 六类核心 ID 正反例、长度、字母表（排除 `I/L/O/U`）、跨类前缀 |
| `test/auxiliary.test.ts` | `tsk` / `cnf` / `mem` / `edg` / `frg` 与核心 ID **双向分离** |
| `test/identifiers.test.ts` | `requestNonce` / `adapterEventRef` / `adapterId` / `source` / `archiveRef` / `bootId` / `payload.kind` 的长度与字符边界 |
| `test/enums.test.ts` | 枚举完备性、去重、原因码分组、`ErrorCode` 与 `StatusReason` **类型级分离** |
| `test/envelope.test.ts` | **双层信封**：输入层拒绝 `receivedAt`、归一化层必须带 `receivedAt`；`payload` 规则；字段格式 |
| `test/ack-error.test.ts` | ACK 最小性；**错误文案目录**：拒绝自造文案、异常串、回显正文、错误配对 |
| `test/archive-ipc.test.ts` | 三接口独立性；`append` 四型合法 + 13 种非法组合；`compare` 三值判定 |
| `test/type-assertions.test.ts` | `append` 响应联合与 memory/factual 边界的**编译期**负例（`@ts-expect-error`） |
| `test/schemas.test.ts` | 注册表结构一致性、Schema 的 meta-schema 合法性、`$id` 与注册表一致、双层差异、错误文案钉死、响应无内容字段 |
| `test/fixtures.test.ts` | 30 个正反 fixture 逐一过真实 ajv 校验器 |
| `test/memory.test.ts` | E1 的 ID/注册表/枚举、11 份 E1 和 2 份 S1 Schema 正反例、系统字段禁入、x-ephemeral 注册与存在性、新错误码不可重试、34 份注册表 |

**测试是真实调用 Schema 校验器**（ajv，`strict: true`），没有 mock 校验结果。

## 9. 已知限制

1. **`body` 必须逐字节一致**：`append` 与 `compare` 的 HMAC 比对依赖序列化结果完全一致；
   这是 Ingress 的编码责任，本包只能约束它是 `string`。
2. **不表达大小上限**：请求体上限由 Ingress 在传输层限制，JSON Schema 无法表达"整个对象多大"。
3. **不校验 `adapterId` / `source` 是否注册**：只校验格式；注册表属 `adapter-sdk`。
4. **`archiveRef` 生成算法未定**（OPEN-8）：本包只固定其形状（1–128 不透明 token）。
5. **错误文案目录是封闭的**：新增错误码必须同时新增文案，属契约变更。
6. **不校验 `occurredAt` 与 `receivedAt` 的先后关系**：那是 Ingress 的判定（可拒绝或标注），不是格式问题。
7. **kind/relation 未注册、tempId 引用/唯一性、空批 no-op、版本/epoch 冲突**：均不在 Schema 内判定，归 E5 提交器；本包不查注册表。
8. **不实现 activation / 闸门 / 加密 / 读取**：`active_set.activation` 与边 `activation` 是标注为计算值、非权威的 wire 字段；具体实现归 E6/E8。`truncated`/`fragmentBudget` 仅为预算观测字段，具体截断与预算计算归 E6 读服务。
9. **`FactualGateAudit` 是类型而非 wire Schema**：`resultCode` 闭集为 `granted` / `denied`；表/仓储落盘归 E2（E4 增补 `persona_security_mode_audits`），闸门元数据审计写入归 E4。
10. **不定义模式切换或 erasure_tombstones 契约**：分别归 E4、E7（E1 只定义 `SecurityMode`）；E4 模式切换走 Daemon 管理 API 本地协议，不改 contracts。
