# P2 事件接入与 WS — 扩展点

> **状态**：当前已实现（SH-010、SH-011、CA-OPEN-15）。
> **边界**：P2 无认知；Studio 只读元数据；Adapter 不注入状态。
> **生产公开面优先**：本文只列生产路由/SDK。测试中出现的 `issueCapability(...)` 等是 e2e/e3 便利 helper，**不是对外扩展面**。
> **签名以代码为准**：见 `packages/adapter-sdk/src/`、`apps/soul-daemon/src/api/`、`apps/soul-studio/src/ws/`。

## Adapter 注册与 capability 生命周期（管理面）

- **生产路由**：adapters 管理路由（`apps/soul-daemon/src/api/routes/adapter-management.ts`）：
  - **签发**（issue，`POST /v1/adapters`）
  - **轮换**（rotate）
  - **吊销**（revoke）
- **约定**：
  - 需**管理 Bearer**；与 Adapter capability 隔离。
  - capability 绑定 `(adapterId, source, personaId)`；有效期 30 天（强制），过期需轮换。
  - 不泄露正文；只记录元数据。
- **注**：测试里的 `issueCapability(...)` 是 e2e/e3 便利 helper；生产签发走上列管理路由。
- **反模式**：不在 URL / 日志 / 响应中暴露 capability；不用管理 Bearer 提交刺激。

## Stimulus 提交（数据面）

### `POST /v1/stimuli`

- **用途**：外部事件入站（capability-gated）。
- **约定**：
  - 需有效 capability（`Authorization: Bearer`）。
  - 无/错 capability → `401`；越权 persona/source → `403`。
  - 校验 `soul.stimulus.v1` 结构（contracts JSON Schema）。
  - 去重：同 `(adapterId, source, adapterEventRef)` 重投不新增事件；超限 `429`。
  - Host/Origin 校验；错误响应不回显 token/正文。
  - 审计：`adapter_stimulus_accepted` / `adapter_stimulus_denied`（adapterId/source/reason/duplicate 原值；正文仍脱敏）。
- **Adapter SDK 构建块**：stimulus 校验、nonce 生成、capability client（具体方法名以 `packages/adapter-sdk` 代码为准）。
- **反模式**：不是匿名开放端点；不是通用 transport；不绕过 capability。

## WS v2 客户端

### `soul.ws.v2` 协议

- **用途**：消费已提交事件状态（Snapshot + Push + Pull）。
- **约定**：
  - 首帧必须 `auth`（否则 `1008 invalid_auth`）。
  - 分页 `event_snapshot`（H / C6 / scope.terminalItems / watermark）。
  - Snapshot 后 `event_status` Push；重连后新 Snapshot、丢旧 staging。
  - 慢客户端 `1013`；旧快照 `stale_snapshot`；超预算 `snapshot_too_large`。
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
| 2026-12-18 | 初始梳理 | P2 扩展点：Adapter 管理 / Stimulus / WS v2 / Studio |
| 2026-12-18 | 准确性修正 | `issueCapability` 为测试 helper，改以管理路由 issue/rotate/revoke 表述 |