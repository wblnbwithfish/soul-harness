# SH-009 本地 API/WebSocket/Health 整批验收记录（补签）

- **日期**：2026-12-16
- **状态**：**已签署（PASS，2026-12-16）**
- **记录基线**：Gitee `main` `db98fd1c85cac014db1e742e608c03c2ba764b6c`
- **性质**：补签记录；不修改任何代码、ADR、PLAN、架构文档、Migration 或既有验收/审查记录。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **已合并**：E1–E4/E5.P0/E5A；E5B 文档同步 | 历史合并记录与当前 Gitee `main` |
| 独立审查 | **PASS**：E1–E4/E5.P0/E5A 各子批历史复审 PASS；本轮代码级补签复核；E5B 形式复审见 §4.6 | §4、§5 |
| Owner 验收 | **已签署（PASS，2026-12-16）** | §8 |

> 本记录不把“代码已合并”当成“已验收”；Owner 已于 2026-12-16 签署 PASS。

## 2. 范围

本批验收覆盖 SH-009 的本地 API/WebSocket/Health 范围：

- **E1**：API Token、错误信封、`DaemonApi` 基础、安全边界；
- **E2**：Fastify HTTP server、只读 API、生命周期接线；
- **E3**：Persona 管理路由与 PersonaLifecycle 接入；
- **E4**：WebSocket v1、Health live/ready、status；
- **E5**：加固、真实进程测试、文档；E5A 进程覆盖；E5B 文档同步；
- **E5B**：文档同步（其意图由 DOC-SYNC-05/06 实质承接，见 §4.6）。

不在本记录范围：SH-008E 的 Daemon 装配；SH-010 Adapter SDK/入站；SH-011 Studio；`soul.ws.v2`（CA-OPEN-15 后续批次）。

## 3. 子批与合并事实

| 子批 | 状态 | 说明 |
|---|---|---|
| E1 | 已完成并合并 | Token/安全基础；对应提交链见 Gitee 历史 `b9b8d05`、`875d83b` |
| E2 | 已完成并合并 | Fastify HTTP 只读 API；`0a1a2fb`、`bf423f6` |
| E3 | 已完成并合并 | Persona 管理写 API；`bcf4a16` |
| E4 | 已完成并合并 | WebSocket v1/health/status；`340b858` |
| E5.P0 / E5A | 已完成并合并 | 加固与真实进程覆盖；`b84ab3f`、`8306e0d`、`6518bc8` |
| E5B | 文档同步 | 历史提交 `c68c7d4`、`eda6af8`；形式复审为历史松尾，见 §4.6 |

## 4. 关键项映射

### 4.1 E1 Token 与安全

| 检查项 | 核验摘要 | 结论 |
|---|---|---|
| Token 文件权限 | `apps/soul-daemon/src/api/token.ts`：创建模式 `0600`，每次启动重新校验文件 mode，POSIX 下拒绝 group/other 位 | PASS |
| dataDir 权限 | POSIX 下 dataDir 目标 `0700`，并校验无 group/other 位 | PASS |
| 比较方式 | 使用 `crypto.timingSafeEqual` 比较 token | PASS |
| 公面不可读 | token 不从环境接收、不由 HTTP 返回；health 匿名但只返回健康状态，不返回 token | PASS |
| Windows 不冒充 ACL | 代码/文档明确 Windows 不宣称 ACL，只做功能性权限说明 | PASS |
| 日志/错误 | token 不进入日志、固定错误信封不输出 token | PASS |

### 4.2 E2 HTTP server

| 检查项 | 核验摘要 | 结论 |
|---|---|---|
| 监听范围 | 固定 `127.0.0.1:18700`，不自动换端口 | PASS |
| 只读 API | status、Persona/Event/Task/Session 只读端点经 `DaemonApi`；无直接 SQL | PASS |
| 鉴权 | 管理 API 需 Bearer；health live/ready 匿名 | PASS |
| Host/Origin | 精确 allowlist；拒绝非法 Host/Origin | PASS |
| 错误边界 | 固定错误信封与状态码；不泄露正文/内部异常 | PASS |
| 生命周期接线 | HTTP server 启动/关闭与 Daemon 生命周期同步；关闭失败不破坏 Store/Lock 安全 | PASS |

### 4.3 E3 Persona 路由与生命周期

| 检查项 | 核验摘要 | 结论 |
|---|---|---|
| 路由 | create / start / suspend / resume / stop | PASS |
| 语义 | 只经 PersonaLifecycle；API 层不发 SQL | PASS |
| 输入/错误 | displayName 约束、未知 ID、非法状态、draining 等固定错误 | PASS |
| 鉴权 | 管理 Bearer 保护；Host/Origin 仍生效 | PASS |

### 4.4 E4 WebSocket v1 / Health / Status

| 检查项 | 核验摘要 | 结论 |
|---|---|---|
| v1 首帧鉴权 | `soul.ws.v1` 首帧 `auth`；错误/缺失/超时 token 被关闭 | PASS |
| v1 范围 | 仅 status-only Snapshot/Pull；不含 Event Push、不含 Event Snapshot | PASS |
| 无 URL token | token 仅在首帧 auth 帧，不接受 URL query token | PASS |
| 资源/关闭 | 连接槽上限、认证超时、关闭/队列预算、Daemon 关闭广播 | PASS |
| health | `/v1/health/live`、`/v1/health/ready` 语义固定；ready 不伪造 | PASS |
| status | 需要 Bearer；status 反映真实装配/能力 | PASS |

### 4.5 E5 进程测试与文档

| 检查项 | 核验摘要 | 结论 |
|---|---|---|
| 真实进程 | `apps/soul-daemon/test/process.test.ts` 使用真实 `dist/main.js`；端口占用、Token 非法、Host/Origin、管理 API、WS、SIGTERM/重启 | PASS（历史） |
| 无残留 | 关闭后无残留 Store/Lock；退出码与固定错误语义 | PASS（历史） |
| 进程边界 | 真实进程测试与 API 单元测试分工；不依赖虚假 DB 状态 | PASS（历史） |
| 文档 | `apps/soul-daemon/README.md`、相关状态/接口同步，不夸大能力 | PASS（历史） |
| E5A | 后续进程覆盖修正已并入 SH-009 历史链 | PASS（历史） |

### 4.6 E5B 承接说明

`【事实】` E5B 文档同步提交存在（`c68c7d4`、`eda6af8`），当时仍未取得 E5B 的形式独立复审。

`【事实】` E5B 的文档同步意图已由 **DOC-SYNC-05/06 实质完成**；DOC-SYNC-06 已在 Gitee `main` 上完成 SH-011/CA-OPEN 状态同步。

`【本次建议】` 将 E5B 的形式复审记录为**历史松尾**：标注 **“由 DOC-SYNC-06 承接”**，不把它写成 E5B 已独立复审。E5B 的文档意图已承接，不因此替代 E1–E5 的代码/进程验收。

## 5. 本轮代码级补签复核

本轮只做**静态代码/测试/文档核验**，不修改代码、不新增测试、不进行新鲜全量复跑：

- Token/安全：`apps/soul-daemon/src/api/token.ts`、`apps/soul-daemon/src/api/http/auth.ts`；
- HTTP 边界：`apps/soul-daemon/src/api/server.ts`、`apps/soul-daemon/src/api/http/host-origin.ts`、`apps/soul-daemon/src/api/http/errors.ts`、`apps/soul-daemon/src/api/routes/**`；
- WebSocket/健康/状态：`apps/soul-daemon/src/api/ws.ts`、`ws-protocol.ts`、`api/routes/health.ts`、`api/routes/status.ts`；
- 测试：`api-token.test.ts`、`api-http.test.ts`、`api-personas.test.ts`、`api-ws.test.ts`、`api-lifecycle.test.ts`、`process.test.ts`；
- 文档：`apps/soul-daemon/README.md`、`docs/SH-009-PLAN.md` 与 DOC-SYNC-05/06 状态记录。

核验结论：

- Token 文件权限、dataDir 权限、恒定时间比较、公面不返回 token 与 Windows ACL 边界均有代码/测试依据；
- HTTP 只读与 Persona 写路由均经 `DaemonApi`/PersonaLifecycle，不在路由内直接 SQL；
- WS v1 仅 status-only；首帧鉴权与关闭/资源限制存在；
- health live/ready 与 status 语义未被混同；
- 以上为静态补签复核，不替代历史子批的实际测试执行。

## 6. 证据边界

- 本轮证据来源＝**代码级补签复核**＋**E1–E4/E5.P0/E5A 历史子批独立复审 PASS**＋**当时 GitHub CI 绿**＋**后续批次稳定性**；
- **未做新鲜全量复跑**：审查环境无 node/pnpm，因此不声称重新执行过 `pnpm run check` 或整套真实进程测试；
- **原始 CI 在 GitHub（已封）**：历史 CI 记录不能在本轮重新打开核验；
- 后续 SH-010/SH-011/F-01R/STAB-01/DOC-SYNC 在既有 API/WS 代码上继续合并且保持稳定，作为**辅助稳定性证据**，不替代本批在原始 CI 上的历史结果；
- 上述边界不改变 §4 的关键项映射；最终仍由 Owner 签署。

## 7. 保留项（已知限制，非本批缺陷）

- **Windows ACL 依赖 dataDir**：SH-009 不把 Node 的 mode 冒充 Windows ACL；Windows 的权限保证依赖 dataDir 及部署环境（与 token.ts 的方法一致）；
- **v1 仅 status**：SH-009 的 WebSocket 是 `soul.ws.v1` status-only；Event Snapshot/Event Push 由后续 CA-OPEN-15 的 `soul.ws.v2` 增加，不是 SH-009 的缺陷；
- E5B 形式复审为历史松尾，已由 DOC-SYNC-06 承接，不写成 E5B 已独立复审。

## 8. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-16 | Owner 书面确认；证据边界见 §6（代码级补签复核＋历史子批复审＋后续批次稳定性；无新鲜全量复跑）；保留项照记录 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-16 的书面确认落盘；审查方未自行作出验收决定。**

> 证据边界见 §6：代码级补签复核＋历史子批复审＋后续批次稳定性；无新鲜全量复跑。保留项照记录，不修改。
