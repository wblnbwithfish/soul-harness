# SH-011 Studio — 验收记录

日期：2026-12-13
批次：SH-011 E5b（Playwright 真实 Daemon E2E ＋ 验收记录）
性质：Studio 客户端验收记录；**不包含**认知、P3、生产托管、bootstrap/Cookie。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | E1 `#71`、E3 `#72`、E4 `#73`、E5a `#74`、E5b `#75`、F-01R `#76` 已合并 | PR 与 CI |
| 审查 | 各批按交付检查 PASS；GitHub PR 未记录独立 review | 本记录与 PR |
| Owner 签署 | **已签署（PASS，2026-12-14）** | 下方签署表 |

> E2（Persona create）已并入 E1 交付（PR `#71`），不再单独开 E2 PR。

## 2. 范围

包含：

- Studio Shell / Harness Connection：Token、状态、Personas（含 create）、Events 元数据；
- `soul.ws.v2` 首帧认证、分页 Snapshot、H+C6 校准；
- live Push、pending、gap/局部 Pull、C6 live 行为；
- 断线重连、有界退避、1013 降级、旧状态丢弃；
- 有界 pending、固定错误文案；
- Playwright 真实 Daemon E2E 基础设施与核心矩阵；
- 单元/组件矩阵（reducer、controller、Personas/Events 空态与错误态）；
- F-01R：`event_snapshot.scope` 与 contracts 对齐（`terminalItems`，actual 语义）＋出站 schema 校验（测试级）。

不包含：

- 认知能力、P3、Runtime/Settings 页面；
- 生产托管、发布、Safari；
- bootstrap/Cookie（CA-OPEN-17 未裁决）；
- 真实 Daemon 的 gap/local Pull、C6 invalidation、1013 fault fixtures（见 §5 限制）。

## 3. 代码与审查

| 批次 | PR | 合并 | 独立审查 |
|---|---|---|---|
| E1 | `#71` | 已合并 | PASS（按批次交付检查） |
| E2 | 并入 E1 | 已合并 | PASS（同一 PR） |
| E3 | `#72` | 已合并 | PASS（按批次交付检查） |
| E4 | `#73` | 已合并 | PASS（按批次交付检查） |
| E5a | `#74` | 已合并 | PASS（按批次交付检查） |
| E5b | `#75` | 已合并 | PASS（按批次交付检查） |
| F-01R | `#76` | 已合并 | PASS（按批次交付检查） |

说明：GitHub PR 页面未记录独立 review 事件；“PASS”指批次交付检查通过，不替代 Owner 签署。

## 4. 真实 Daemon E2E（E5b）

基础设施：

- Playwright 是 Studio 外部 devDependency，不是 daemon workspace 依赖；
- globalSetup 以子进程启动**已构建**的 Daemon（临时 data dir、固定测试 token、真实 WS v2），等 ready；
- globalTeardown 杀进程并删除临时目录；
- webServer 使用 Studio `vite preview`（18701）；
- E2E 在 CI 的 Build 之后运行，root `pnpm test` 顺序不变；
- trace/screenshot/video 关闭；state 文件仅在临时目录，teardown 删除；测试不打印 token。

已覆盖：

- 首帧 `auth`（无 URL/Cookie token）；
- 分页 `event_snapshot`（page size=1）；
- H / C6 / scope 校准；
- `snapshot_complete`；
- live `event_status` Push；
- `stale_snapshot` 错误；
- `snapshot_too_large` 错误；
- Studio UI 校准；
- 断线重连 → 新 Snapshot → 重新校准；
- 旧连接状态/旧消息丢弃（客户端 epoch；单测与 UI 重连覆盖）。

## 5. 限制（如实记录）

以下场景没有既有、可从外部稳定触发的 Daemon env/fault-injection 旋钮；**未改 Daemon 造场景**：

| 场景 | 状态 | 现有证据 |
|---|---|---|
| gap → 局部 Pull | E2E 不可稳定触发 | reducer/controller 单测覆盖 |
| C6 invalidation | E2E 不可稳定触发 | reducer 单测覆盖 |
| 1013 慢客户端 | E2E 不可稳定触发 | E5a controller 单测覆盖退避/上限 |
| `notification_unavailable` | E2E 不可稳定触发 | reducer 单测覆盖 |

`SOUL_NOTIFICATION_V2_*` / `SOUL_NOTIFICATION_PROJECTION_*` 可调容量，但不能从 API 稳定制造乱序/gap/慢客户端；因此不把限制写成已完成。

### 保留项

- **Ajv 卫生**：Ajv 仅在 contracts 测试与 Daemon 出站校验测试中复用 contracts 的 devDependency；Daemon runtime 未新增 Ajv 依赖，未加入运行时出站校验；后续保持 test-only。
- **CSP**：本批未设置或验证 CSP；生产托管与 CSP 头不在 SH-011 范围内，后续批次处理。

## 6. CA-OPEN 边界

| 事项 | 状态 |
|---|---|
| CA-OPEN-15 真实客户端端到端 | 主证据指向本 E2E；wire conform（F-01R）；**不自行关闭**，待 Owner 独立验收 |
| CA-OPEN-16 status/event 可见性 | 由 SH-010 ＋ F-01 承担；Studio 只补 status/event 可见性，**不单独关闭** |
| CA-OPEN-17 bootstrap/Cookie | 未裁决；本批不实施 |

## 7. 本地验证（2026-12-13）

- Studio unit/component：45 passed；
- Playwright real-daemon E2E：2 passed（UI 校准/重连；首帧/paging/H+C6/live/stale/too_large）；
- `format:check` / `lint` / `typecheck` / `build` / `check:consumer`：pass；
- root `pnpm test` 本机出现 1 个既有 SQLite 测试 5s 超时（不同文件复现），与 Studio diff 无关；
- CI #363/#364：**success**，包含 Install Playwright Chromium 与 Studio E2E (real daemon) 步骤；
- E2E 产物：trace/screenshot/video 关闭，`preserveOutput=never`，临时 state 文件 teardown 删除；未检出 token 明文。

## 8. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-14 | Owner 书面确认；本记录如实落盘 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-14 的书面确认落盘；审查方未自行作出验收决定。**
