# P2 事件接入与 WS — 扩展点

> **状态**：当前已实现（SH-010、SH-011、CA-OPEN-15）。
> **边界**：P2 无认知；Studio 只读元数据；Adapter 不注入状态；Adapter SDK 仅入站、不签发 capability。
> **生产公开面优先**：只列生产路由/SDK 导出。测试中的 `issueCapability` / `sendStimulus` 等是 e2e/e3 便利 helper，**非对外扩展面**。
> **签名以代码为准**：见 `packages/adapter-sdk/src/`、`apps/soul-daemon/src/api/`、`apps/soul-studio/src/ws/`。

## Adapter 注册与 capability 生命周期（管理面）

生产路由位于 `apps/soul-daemon/src/api/routes/adapter-management.ts`（rotate ≈ L107、revoke ≈ L120）。**均需管理 Bearer**（`Authorization: Bearer <management token>`），与 Adapter capability 隔离。**当前仅以下三条管理路由；无 `GET /v1/adapters` / list。**

| 操作 | Method / Path | 请求体 | 成功响应 |
|---|---|---|---|
| 签发 issue | `POST /v1/adapters` | 注册字段（`adapterId`、`sources[]`、`personaIds[]`、`actor`、`reason`、`expiresAt?`；以代码为准） | `201`；`adapter`（含 `adapter.capabilityId`）＋初始 `capability` 明文（与 rotate 对称；以代码为准） |
| 轮换 rotate | `POST /v1/adapters/:adapterId/rotate` | `{ actor, reason, operationId?, expiresAt? }` | `200`；`adapter`（`adapter.capabilityId` 更新、`status="active"`、`rotatedAt`、`version` 递增）＋ `capability`（**新签发明文** token） |
| 吊销 revoke | `DELETE /v1/adapters/:adapterId` | `{ actor, reason, operationId? }` | `200`；`adapter`（`status="revoked"`、`revokedAt`、`version` 递增），**不返回明文 capability** |

**关键约定：**
- `capabilityId` 恒在 `adapter.capabilityId`，**无顶层 `capabilityId`**。
- rotate 返回的 `capability` 是新明文 token；响应**不含** `capabilityHash`。
- revoke **不返回**明文 capability；对已 `revoked` 的 adapter 重复 `DELETE` **幂等**，返回 `200` 与当前已吊销对象。
- **绑定**：`(adapterId, sources[], personaIds[])`——`sources` / `personaIds` 为数组（可多值授权）。
- **TTL**：`expiresAt` 可选；默认与上限均为 **30 天**（签发逻辑处的固定上限，非 env 旋钮；具体常量以代码为准）；调用方经请求体 `expiresAt` 可请求更短。
- **轮换重叠**：当前实现默认重叠 **24 小时**，经 **`SOUL_ADAPTER_ROTATION_OVERLAP_MS`** 配置（范围 0–24h；见 `apps/soul-daemon/src/config.ts`）；默认值 0（立即）还是 24h 待 Owner 裁决，裁决前不改变实现。
- **反模式**：不在 URL / 日志 / 响应中暴露 capability；不用管理 Bearer 提交刺激；不用 SDK 签发。

## Adapter SDK（仅入站，`packages/adapter-sdk`）

> SDK **不签发、不校验 capability**（见 `src/index.ts` 抬头）；capability 签发/轮换/吊销走上列管理路由（管理 Bearer）。

**真实导出（`src/index.ts`）：**
- `createAdapterClient(options)`：创建适配器客户端，`client.send(stimulus)` 提交事件（内部注入已有 capability）。
- `validateStimulusInput(value)`：校验外部输入 `soul.stimulus.input.v1`。
- `buildStimulusInput(...)` / `createDelivery(...)`：构造 stimulus 输入 / 投递。
- `generateRequestNonce` / `requireRequestNonce`：请求 nonce。
- `AdapterSdkError`：领域错误类型。
- `createMockAdapter`：位于 **`@soul-harness/adapter-sdk/testing`** 子路径（测试替身），非主入口。

**注**：`issueCapability` / `sendStimulus` 是测试 helper（`test/helpers/` 等），**非 SDK 导出**。

## Stimulus 提交（数据面）

### `POST /v1/stimuli`

- **用途**：外部事件入站（capability-gated）。
- **请求体**：`soul.stimulus.input.v1`（外部输入格式）；Daemon 归一化为内部 `soul.stimulus.v1` 后进 Ingress。
- **约定**：
  - 需有效 capability（`Authorization: Bearer`）。
  - 无/错 capability → `401`；越权 persona/source → `403`。
  - 校验 `soul.stimulus.input.v1` 结构（contracts JSON Schema）。
  - 去重：同 `(adapterId, source, adapterEventRef)` 重投不新增事件；超限 `429`。
  - Host/Origin 校验；错误响应不回显 token/正文。
  - 审计：`adapter_stimulus_accepted` / `adapter_stimulus_denied`（adapterId/source/reason/duplicate 原值；正文仍脱敏）。
- **反模式**：不是匿名开放端点；不是通用 transport；不绕过 capability。

## WS v2 客户端

### `soul.ws.v2` 协议

- **用途**：消费已提交事件状态（Snapshot + Push + Pull）。
- **约定**：
  - 首帧必须 `auth`，否则 close **1008（Policy Violation）**、reason `invalid_auth`；客户端应先修正鉴权，不宜原样重连。
  - 慢客户端 close **1013（Try Again Later）**、reason `server_busy`；客户端应**有界退避后重连**。
  - `stale_snapshot` / `snapshot_too_large` 为**错误帧，不关闭连接**：前者提示以新 Snapshot 重新校准，后者建议缩小 scope 后重拉。
  - 分页 `event_snapshot`（H / C6 / `scope.terminalItems` / watermark）；Snapshot 后 `event_status` Push；重连后新 Snapshot、丢旧 staging。
- **反模式**：不绕过 Snapshot scope / C6 规则自动加入投影。

## Studio

### HTTP / WS v2 客户端

- **用途**：Connection / Overview / Personas / Events 页面。
- **约定**：
  - 只读元数据；不读 Database/Archive/正文。
  - token 存 `sessionStorage`（默认）；不入 URL / Cookie / 日志。
  - API-only；不碰 DB 文件。
- **反模式**：不渲染正文；不注入 Persona 状态。

---

## 变更历史

| 日期 | 变更 | 影响 |
|---|---|---|
| 2026-12-18 | 初始梳理 | P2 扩展点：Adapter 管理 / SDK / Stimulus / WS v2 / Studio |
| 2026-12-18 | 准确性修正 | 管理路由补全 issue/rotate/revoke 规格；SDK 改真实导出（`createAdapterClient` 等，`createMockAdapter` 在 `/testing`）；`issueCapability`/`sendStimulus` 标注为测试 helper；绑定 `sources[]`/`personaIds[]`；外部格式 `soul.stimulus.input.v1`；`capabilityId` 位于 `adapter` 下 |
| 2026-12-18 | 评审改进 | TTL 标明固定 30d 上限＋`expiresAt` 更短（非 env）；重叠用真实 env `SOUL_ADAPTER_ROTATION_OVERLAP_MS`；WS 码补 RFC 6455 名（1008/1013）＋区分关闭码与错误帧＋重连指引 |