# ROUTE-AUDIT-01 — Adapter Management 路由核对报告（durable）

日期：2026-12-18
审计基线：Gitee `main` `e815eb72773028e3bc701b28f9fc25744b70132f`（E5 PR #13 已合并）
本次落盘基线：Gitee `main` `9e6c0d698ea393c228c7ff0ed835059a717bcfea`（SH-012 签署 PR #17 已合并）
性质：只读审计的 durable 记录；不新增生产接口、不修改已签署验收记录。轮换重叠默认值后由 Owner 决定为 0（见 §5.1）。

> 本报告是 ROUTE-AUDIT-01 会话报告的 durable 版本。SH-012 验收记录签署时，本报告尚未落盘；该已签署记录不改写，本文件为后续落盘。

## 1. 真实注册路由

以 [registerAdapterManagementRoutes](../apps/soul-daemon/src/api/routes/adapter-management.ts#L82) 源码为准；服务端装配见 [server.ts](../apps/soul-daemon/src/api/server.ts#L160)。当前仅三条：

| Method / Path | 鉴权 | Handler | 请求体 | 成功响应 | 证据 |
|---|---|---|---|---|---|
| `POST /v1/adapters` | 管理 Bearer；`actor`/`reason`/可选 `operationId` 是审计字段，不是第二认证 | `services.admin.issue` | `adapterId`、`sources[]`、`personaIds[]`、可选 `expiresAt`；`actor`、`reason`、可选 `operationId`；手写校验，无 JSON Schema；未知字段忽略 | **201** `{ adapter: AdapterView, capability: string }` | [adapter-management.ts:86](../apps/soul-daemon/src/api/routes/adapter-management.ts#L86)、[admin.ts:113](../apps/soul-daemon/src/adapters/admin.ts#L113) |
| `POST /v1/adapters/:adapterId/rotate` | 同上 | `services.admin.rotate` | `actor`、`reason`、可选 `operationId`、可选 `expiresAt` | **200** `{ adapter: AdapterView, capability: string }`（新 capability 明文） | [adapter-management.ts:107](../apps/soul-daemon/src/api/routes/adapter-management.ts#L107)、[admin.ts:122](../apps/soul-daemon/src/adapters/admin.ts#L122) |
| `DELETE /v1/adapters/:adapterId` | 同上 | `services.admin.revoke` | `actor`、`reason`、可选 `operationId`；请求体必须为对象 | **200** `{ adapter: AdapterView }`；已吊销时重复调用仍为 200（幂等） | [adapter-management.ts:120](../apps/soul-daemon/src/api/routes/adapter-management.ts#L120)、[admin.ts:132](../apps/soul-daemon/src/adapters/admin.ts#L132) |

`AdapterView` 字段：[admin.ts:25](../apps/soul-daemon/src/adapters/admin.ts#L25)。没有顶层 `capabilityId`；`capabilityId` 在 `adapter.capabilityId`。响应不含 `capabilityHash`。

## 2. 鉴权与隔离

- 服务端 `onRequest` 对 `/v1/*`（除 `/v1/health/*`）执行管理 Bearer 检查；`/v1/stimuli` 明确交给 capability verifier：[server.ts:187](../apps/soul-daemon/src/api/server.ts#L187)。
- `assertBearer` 只接受精确的管理 token：[auth.ts:6](../apps/soul-daemon/src/api/http/auth.ts#L6)。Adapter capability 不能调用三条管理路由；管理 Bearer 也不能提交 Stimulus。
- Host 精确匹配 `127.0.0.1:18700`；Origin 可省略，存在时必须命中允许列表，否则 403：[host-origin.ts:14](../apps/soul-daemon/src/api/http/host-origin.ts#L14)、[host-origin.ts:20](../apps/soul-daemon/src/api/http/host-origin.ts#L20)。
- 三条管理路由无匿名操作路径；全局 `OPTIONS` 预检为匿名 204：[server.ts:214](../apps/soul-daemon/src/api/server.ts#L214)。
- 管理 Bearer 与 Adapter capability 隔离的测试证据：[adapter-management.test.ts:126](../apps/soul-daemon/test/adapter-management.test.ts#L126)、[e2-m5-untrusted.test.ts:230](../apps/soul-daemon/test/e2-m5-untrusted.test.ts#L230)。

## 3. CORS DELETE 缺陷与修复

审计发现：`DELETE /v1/adapters/:adapterId` 已注册，但 `Access-Control-Allow-Methods` 仅允许 `GET, POST, OPTIONS`，允许的 Studio Origin 无法预检 DELETE。

- 缺陷证据（审计时）：`host-origin.ts` 的 CORS 方法列表。
- 修复：**F-03 / PR #14**，将 `DELETE` 加入 `Access-Control-Allow-Methods`。
- 回归：`apps/soul-daemon/test/api-http.test.ts` 覆盖允许 Origin + `Access-Control-Request-Method: DELETE` 返回包含 `DELETE`，坏 Origin 仍 403。
- 状态：**已修复并合并**；本报告不重复修改代码。

## 4. capability 生命周期

- 签发：`POST /v1/adapters`；token 为 `soul_apt_...`，仅响应中出现明文，持久层保存摘要：[capability.ts:14](../apps/soul-daemon/src/adapters/capability.ts#L14)、[admin.ts:113](../apps/soul-daemon/src/adapters/admin.ts#L113)。
- TTL：默认 30 天、上限 30 天；`expiresAt` 可选且可请求更短；不可永久有效：[registry.ts:173](../apps/soul-daemon/src/adapters/registry.ts#L173)、[capability.ts:14](../apps/soul-daemon/src/adapters/capability.ts#L14)。
- 轮换：返回新 capability；旧 capability 仅保留一个，重叠上限 24h、可配置。**Owner 已决默认 0（立即失效）**；Daemon 装配把 `config.adapters.rotationOverlapMs` 传入 Registry，有效默认落在 config fallback 0：[config.ts:99](../apps/soul-daemon/src/config.ts#L99)、[daemon.ts:1020](../apps/soul-daemon/src/daemon.ts#L1020)。Registry 直接构造且省略 `rotationOverlapMs` 时内部默认仍为 24h，仅非 Daemon 装配路径；本批不改 Registry。
- 吊销：立即吊销；已吊销 adapter 的 DELETE 仍返回 200（幂等）；不返回明文 capability。
- 绑定：授权 scope 为 `sources[]` 与 `personaIds[]`；请求时按单次 `(adapterId, source, personaId)` 校验。`issueCapability(...)` 是测试 helper，不是生产接口；SDK 只做入站提交，不签发 capability。

## 5. 待决与文档修正状态

### 5.1 已决定（2026-12-18）

- 轮换重叠默认已决 **0（立即失效）**；显式配置重叠时旧证保留到 `retireAt` 才失效。
- 文档 `docs/P2-SH010-ADAPTER-PLAN.md` §5.3 已按已决 0 对齐；保留 §12.1 Owner 已裁决的上限/可配置结论不变。

### 5.2 已在后续文档批修正

- `docs-api/p2-extension-points.md`：外部 Stimulus 版本改为 `soul.stimulus.input.v1`；三条管理路由 method/path/响应补全；TTL 与绑定按实；`capabilityId` 位于 `adapter` 下；轮换默认标为已决 0（立即失效）。
- `docs-api/plugin-guide.md`：注册改用管理 Bearer；SDK 仅入站、不签发；外部输入格式为 `soul.stimulus.input.v1`。
- `docs/P2-SH010-ADAPTER-PLAN.md` §5.2：issue 响应示例移除顶层 `capabilityId`，改为 `adapter.capabilityId`。
- `README.md`：SH-010 capability TTL 改为“默认/上限 30 天、可请求更短”。
- SH-012 验收记录/计划状态：P2 集成验收已签署（2026-12-18，PASS）；保留项按要求记录；不修改已签署记录。

## 6. 证据与结论

- 三条管理路由均为管理 Bearer；无匿名管理操作。
- CORS DELETE 真实缺陷已由 F-03 修复，不再作为未决缺陷。
- 轮换默认已按 Owner 决定改为 0；registry 内部默认仍未改，已 surface 给 Owner。
- SH-012 已签署验收记录中“轮换默认待 Owner”的表述是签署时历史口径，未修改；本报告记录 Owner 后续决定。
- 审计发现的文档差异已在文档批中按实修正；SH-012 已签署记录保持不改。
