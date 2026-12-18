# SH-012 — 第一阶段集成验收设计（E0）

> **不是实施授权。** 本文只定义 SH-012 的范围、验收口径、前置选项、集成矩阵、缺口处置、证据方式和分批建议；不修改任何实现、测试、ADR、配置、Migration 或已签署记录，不表示 SH-012 已开始、已完成或已验收。开始任何 E1 实施前须有独立的实施授权。
>
> **SH-012 当前状态（2026-12-18）：** E1–E5＋F-02/F-03 代码已合并；独立审查 PASS（逐批代码级核验）；**Owner 已签署（PASS，2026-12-18）**。最终验收记录见 [SH-012-INTEGRATION-ACCEPTANCE.md](reviews/SH-012-INTEGRATION-ACCEPTANCE.md)。

- **批次**：SH-012 E0（只读设计）
- **日期**：2026-12-16
- **权威来源**：Gitee `wblnn/soul_-harness_2.0`；本文开工时 DSH 实读的 Gitee `main` 见 §0。
- **标注约定**：`【事实】` = 仓库可核对事实；`【已确认决议】` = ADR / 已签署记录 / Owner 已确认；`【本次建议】` = 供审查的建议、尚未批准；`【Owner 待定】` = 不得由实施方自行决定。

---

## 0. 基线、时间与效力

`【事实】` 本文开工时 DSH 实读：

- Gitee `main`：`1e20c5a5da99d7ec13d669c6f4e9da3f4ed3ecda`（PR #79 的 merge commit）；
- 本地 `main` 与 `gitee/main` 已与此 SHA 对齐；
- 该 SHA **不是** STAB-01 的合并态：STAB-01 的提交 `1520a89…`（`test/stab-01-flake-hygiene`）在 Gitee 分支上，但未进入 `main`；Gitee 上另有初始化遗留的 `master`（`e73c87b…`）；
- 审查方以 Gitee 的实际 ref 核验；若 Owner 在 E0 后合并 STAB-01 或产生新的 `main`，须在启动 E1 前重新记录实际 SHA，不能把旧 SHA 写成新基线；
- 本 E0 不合并、不重写、不代 Owner 做前置验收决定。

`【本次建议】` 如果 Owner 认为 `main` 必须包含 STAB-01，应先以正常 merge/PR 流程完成合并，再以新 SHA 重核本计划的基线事实；不应通过 force/rebase 等方式改变已有 SHA。

---

## 1. 范围界定

### 1.1 第一阶段集成验收的定义

`【事实】` `docs/PLAN.md` 的 P1/P2 通过标准是当前阶段门槛：

- **P1 最小运行时骨架**：Monorepo、`soul-daemon`、`contracts`、`persistence`、`runtime`、本地 HTTP/WebSocket、Studio 最小页面、CLI 健康检查、单实例锁。
  - 通过标准：不依赖 DSH 启动；可创建/查询/修改 Persona；数据持久化；Daemon 重启恢复；关闭 Studio 后 Daemon 仍运行。
- **P2 事件接入与 Adapter SDK**：Stimulus Schema、事件接入、事件生命周期、Adapter SDK、CLI Adapter、Mock Adapter、基于 ADR-002 的内部 Event 状态通知、基于 ADR-003 的 `soul.ws.v2` Hybrid 状态同步。
  - 通过标准：外部事件能进入 Daemon 并关联正确 Persona；WebSocket v2 能在权威 Snapshot 之后推送已提交 Event 状态，并支持断线重连后的 Snapshot 校准；不可信来源拿不到权限。

`【本次建议】` **SH-012 的“第一阶段集成验收”＝ P1 + P2 的端到端验收**：

```text
CLI / Mock Adapter
  → POST /v1/stimuli（capability-gated）
  → Ingress（校验、去重、会话、P1 信封、事件提交）
  → Event 状态/内部通知
  → Soul.ws.v2（首帧 auth、Snapshot、H+C6、live Push、Pull）
  → Studio（Connection / Overview / Personas / Events / 真实 Daemon E2E）
  → 关闭 Studio / Daemon 重启后的持久化与恢复
```

不把“某批单元测试通过”或“某批代码已合并”单独当作 SH-012 通过。

### 1.2 明确不含

`【已确认决议】` / `【事实】`：

- **P3 认知**：记忆网络、激活、自主认知、遗忘、睡眠/梦境、外部适配、真实认知 Handler；不在本阶段；
- Scheduler 仍为空 Handler Map，不派发真实任务；`taskDispatch=unavailable_no_handlers`；
- 生产托管、发布、Safari、CSP 生产加固（另列缺口，不作为本阶段默认目标）；
- bootstrap/Cookie / 短时凭证交换（CA-OPEN-17 未裁决）；
- 修改 contracts 的 wire、ADR、Migration、已有验收/审查记录；
- 恢复 GitHub Actions；本阶段证据按 Gitee 桥接期口径执行。

---

## 2. 当前事实与前置遗留

| 事项 | `【事实】` 当前状态 | 对 SH-012 的含义 |
|---|---|---|
| SH-011 Studio | E1（含 E2）/E3/E4/E5a/E5b＋F-01R 已实现，PR #71–#76；各批独立审查 PASS；Owner 2026-12-14 验收签署 PASS；保留项＝E2E 四场景限制/既有 flake/CSP/Ajv 卫生 | Studio 客户端可作为集成端点；其验收不等于 P1/P2 整阶段完成 |
| CA-OPEN-15 | **CLOSED**（2026-12-14，Owner 委托） | 真实客户端 E2E 主证据已指向 SH-011；SH-012 仍须做完整链路集成 |
| CA-OPEN-16 | **CLOSED**（2026-12-14，Owner 委托） | Adapter/入站已有验收；不重复关闭；SH-012 只补端到端集成 |
| SH-008E | E1–E5、AUDIT-001、E6 已实施/合并；**整批验收尚未签署**，等待独立最终验收 | P1 的 Runtime 骨架/恢复/装配整批验收缺口 |
| SH-009 | E1–E4、E5.P0、E5A 已实现；E5B 文档同步已提交，等待独立复审；**整批尚未验收** | P1 的本地 API/WebSocket/Health 整批验收缺口 |
| SH-007B | **未开始**；定义为依赖 SH-008/SH-009 真实组件接入后的 Daemon 集成验收节点，不单独实施代码 | 需要 Owner 决定其与 SH-012 的关系（见 §3） |
| P2 状态 | `docs/PLAN.md` 当前口径：**P2 集成验收已签署（2026-12-18，PASS）** | 本计划是 E0 设计与证据索引；P3 仍 DRAFT/未启动 |
| CA-OPEN-17 | 登记未裁决 | SH-012 不得引入 bootstrap/Cookie |

`【事实】` SH-008E 和 SH-009 的整批验收签署至今未做；SH-007B 原本就依赖二者。**这是开工前必须处理的治理缺口，不得用“代码已合并”替代整批验收。**

---

## 3. 前置遗留处理（Owner 决策）

### 3.1 “补签”的含义

`【本次建议】` 补签不是重新实现，也不是口头说明，而是：

1. 由独立审查方按各批既定验收标准重新核验现有证据；
2. 分别形成 SH-008E、SH-009 的整批验收记录/签署状态（若现有证据不足，记录为未通过并列出缺口）；
3. 不修改已合并代码来“追认”；若发现真实缺陷，停止并按新批次处理；
4. SH-007B 若单列，同样只做既有实现/装配的集成验收，不夹带新功能。

### 3.2 Options（`【Owner 待定】`，不得代选）

| 选项 | 内容 | 优点 | 风险/代价 |
|---|---|---|---|
| **A：两批先补签，再做 SH-012** | SH-008E、SH-009 各自完成整批验收签署；然后按 Owner 决定 SH-007B 单列或并入 SH-012 | 批次责任清晰；不把未验收的 P1 批次隐藏进 P2 集成；SH-007B 的依赖关系自然成立 | 两个额外验收/签署周期；SH-012 延后；需重新收集既有证据 |
| **B：两批整批验收并入 SH-012** | SH-012 E1 同时覆盖 SH-008E/SH-009 的整批验收范围；最终用一份集成验收覆盖 P1/P2 | 只跑一套端到端证据；减少重复流程 | 容易把“各批独立审查/验收”与“阶段集成验收”混为一谈；缺口和责任归属可能被掩盖；不能声称两批已独立验收 |
| **C：混合（建议细分）** | SH-008E 与 SH-009 仍分别完成整批验收；SH-007B 不单独跑，折叠进 SH-012 | 保留两批独立记录；减少 SH-007B 的重复流程 | 需要 Owner 明确 SH-007B 是否不再单独验收；仍需两批补签 |

### 3.3 SH-007B 的单独子选项（`【Owner 待定】`）

| 子选项 | 内容 |
|---|---|
| **A1** | SH-008E、SH-009 补签后，先完成 SH-007B Daemon 集成验收；再做 SH-012 P1+P2 全链路验收 |
| **A2** | SH-008E、SH-009 补签后，SH-007B 折叠进 SH-012，不再单独开验收节点 |
| **B** | 两批整批验收与 SH-007B、SH-012 全部合并；治理风险最高，除非 Owner 明确承担 |

`【本次建议】` 优先 **A/A1 或 A/A2**：保留 SH-008E、SH-009 的独立整批验收责任，避免 SH-012 成为“补签容器”。但这是建议，**不构成选择**。

`【Owner 待定】` 在 Owner 给出明确选项前，SH-012 E1 不得开工；不得以本文作为“先做集成、以后再补签”的授权。

---

## 4. P1 / P2 通过标准逐条映射

### 4.1 P1 标准

| P1 标准 | SH-012 集成证据（建议矩阵） | 验收方式 |
|---|---|---|
| 不依赖 DSH 启动 | 干净环境仅启动 Daemon、Studio、CLI；不启动 DSH 服务；`GET /v1/health/ready` 与 `/v1/status` | M1/M2 的真实进程检查 |
| 可创建/查询/修改 Persona | API create/list/get + start/suspend/resume/stop；Studio 创建与查询；非法输入/未知 ID 固定错误 | M2 |
| 数据持久化 | 事件、Persona、通知/cursor 在 Daemon 重启后仍在；重启恢复不重复提交 | M3 |
| Daemon 重启恢复 | 真实 `dist/main.js` 进程停止/重启；锁/Store 释放；Recovery 路径；不留下悬挂连接 | M3 |
| 关闭 Studio 后 Daemon 仍运行 | 关闭 Studio 页面/浏览器上下文后，Daemon 仍 RUNNING；独立 HTTP/WS 客户端继续工作 | M4 |

### 4.2 P2 标准

| P2 标准 | SH-012 集成证据（建议矩阵） | 验收方式 |
|---|---|---|
| 外部事件能进入 Daemon 并关联正确 Persona | CLI/Mock 通过 capability 提交 `POST /v1/stimuli`；事件落库、关联 persona、事件查询可见；无正文泄露 | M1/M6 |
| WebSocket v2 在权威 Snapshot 后推送已提交 Event 状态 | 首帧 auth；分页 Snapshot；H/C6/`scope.terminalItems`；`snapshot_complete`；live `event_status`；Studio 显示 | M1/M7 |
| 断线重连后的 Snapshot 校准 | 断线→重连→新 auth/新 Snapshot；旧 staging/pending/投影丢弃；重新校准；B Persona 不受阻（在可用故障路径内） | M7 |
| 不可信来源拿不到权限 | 无 Token/错 Token/错 capability/越权 persona → 401/403；管理 Bearer 与 Adapter capability 隔离；Host/Origin 校验；无 URL token | M5 |

`【本次建议】` SH-012 的通过结论必须同时引用 P1/P2 两表；不能只跑 Studio E2E 就宣称 P1 通过，也不能只看 SH-008E/SH-009 单元案例就宣称 P2 通过。

---

## 5. 跨模块集成矩阵（建议）

`【本次建议】` 以下 M1–M8 是 SH-012 的核心验收矩阵；每个场景必须使用**真实 Daemon + 真实 HTTP/WS + 真实 Studio（或真实协议 probe）**，不得用 mock 协议替代。

| ID | 场景 | 参与模块 | 必须断言 | 备注 |
|---|---|---|---|---|
| **M1** | CLI/Mock → `POST /v1/stimuli` → Ingress → events → 内部通知 → WS v2 → Studio 全链路 | CLI/Mock、Adapter SDK、Daemon HTTP、Ingress、Persistence、Notification、WS v2、Studio | capability 鉴权；事件 accepted；HTTP Event Read 可见且 persona 正确；内部通知产生；WS live `event_status` 到达；Studio 状态可见；不读 DB、不渲染正文 | 用 API/CLI 准备 Persona/Adapter；不直接读 Studio 不该读的 DB |
| **M2** | Persona 创建/查询/生命周期 | Studio、Daemon HTTP、PersonaLifecycle、Persistence | create/list/get；start/suspend/resume/stop 的合法转换；未知/非法输入固定错误；管理 Bearer 保护；Studio 创建后可见 | 不引入认知 Handler；不声称任务派发 |
| **M3** | Daemon 重启恢复 | Daemon 进程、Persistence、Recovery、Notification/WS 订阅 | 真实进程停止/重启；锁/Store 释放；Persona/事件/通知 cursor 持久化；恢复幂等；重启后重新 auth/Snapshot 可继续 | 共享同一临时 data dir；不伪造 DB 状态 |
| **M4** | 关闭 Studio 不影响 Daemon | Studio 浏览器、Daemon HTTP/WS | 关闭 Studio 页面/上下文后 Daemon 仍 RUNNING；独立 HTTP/WS 客户端继续收到合法响应/live 消息；重新打开 Studio 可重连 | 不把浏览器关闭当成 Daemon 关闭 |
| **M5** | 不可信来源拿不到权限 | HTTP/WS 边界、Adapter Registry、Token 文件、Host/Origin | 无/错管理 Token → 401；无/错 capability → 401/403；越权 persona/scope → 403；Host/Origin 拒绝；URL 无 token；日志无 token | 覆盖管理面与 Adapter 面隔离 |
| **M6** | 去重/限流/审计 | Adapter SDK、Adapter Registry、Stimuli 路由、Ingress、审计日志 | 同 `(adapterId, source, adapterEventRef)` 重投不新增事件；重复结果固定；超出 rate 返回 429；允许/拒绝审计有记录且不泄正文 | 不读 DB 改写 fixture；使用 API/CLI 造数据 |
| **M7** | WS v2 完整集成与退避 | Daemon WS v2、Studio Controller、协议 probe | 首帧 `auth`；分页 `event_snapshot`；H/C6/`scope.terminalItems`；`snapshot_complete`；live Push；断线重连新 Snapshot/丢旧；stale/too_large 固定错误 | 复用 SH-011 E5b 的真实 Daemon E2E 基座；不 mock 协议 |
| **M8** | 集成证据快照与独立复跑 | 证据脚本、Gitee 分支、审查方 | 精确 SHA、干净工作区、命令、环境、结果、token 脱敏；审查方在干净 clone 复跑一致 | 见 §7；不含 GitHub Actions |

### 5.1 建议的场景细节

- **M1**：使用 `soul-cli adapter send` 与 Mock Adapter 两条入站路径；Adapter 只授权指定 `source`/`personaId`；事件进入 Ingress 后通过 HTTP Event Read 查询元数据；WS v2 在 Snapshot 后推送 `event_status`；Studio 的 Overview/Personas/Events 显示一致。不得通过 Studio 读 DB 或 Archive。
- **M2**：Persona 生命周期只做既有 P1 API 支持的 create/start/suspend/resume/stop；不引入认知 Handler、不把 `scheduler: running` 写成可派发任务。
- **M3**：重启前要有：已创建 Persona、已提交事件、已收到通知/WS 状态、Studio 已校准；重启后检查数据仍在、恢复幂等、重连新 Snapshot；检查锁/Store 释放。不得通过直接修改 SQLite 制造恢复状态。范围修正（Owner 2026-12-18 选项 3）：`running` 任务 attempt 不变的恢复归 SH-008E 已验收 seeded 证据（`recovery.test.ts`＋`seedRunningTask`），不在 SH-012 真实造态范围；理由：P1 冻结设计无公开任务创建（`taskDispatch=unavailable_no_handlers`）。SH-008E 已签署记录不改。
- **M4**：关闭 Studio 后，用一个独立的真实 WS v2 probe 或 HTTP 客户端继续验证 Daemon；重新打开 Studio 后应重新 auth/Snapshot。
- **M5**：管理 Bearer 与 Adapter capability 不能互换；未授权 capability 不得到 202；错误响应不应回显 token 或正文；Host/Origin 与 WS 首帧鉴权分别覆盖。
- **M6**：去重用同一个 capability + 同一 adapterEventRef；限流需读取既有 Adapter 配置/行为，不以修改生产配置绕过；审计只检查固定字段，不把正文写入日志。
- **M7**：以 SH-011 E5b 的 2 个真实 Daemon 用例为基座；SH-012 增加跨模块链路和可用故障路径；保留 trace/screenshot/video 关闭、`preserveOutput=never`、临时 state teardown、无 token 产物。
- **M8**：SH-012 的每批验收都保存“可复核快照”；Gitee PR 审查与独立复跑是验收的一部分，不以自报替代。

---

## 6. 缺口清单与处置

### 6.1 E5b 真实 Daemon E2E 四场景限制

`【事实】` SH-011 E5b 已记录以下场景没有稳定、可从外部触发的既有 Daemon env/fault 旋钮；未修改 Daemon 造场景，已由 reducer/controller 单元测试覆盖：

| 场景 | 当前证据 | `【本次建议】` SH-012 处置 | 状态 |
|---|---|---|---|
| gap → 单 Persona 暂停 → 局部 Pull | SH-011 reducer/controller 单测 | **P2 核心语义**；E1 已用公开管理/保留路径实现真实 Daemon gap fixture，见 E1 状态注记 | `【已确认决议】E1 已实现测试侧触发` |
| C6 invalidation（membership_inconsistent / stale_boundary） | SH-011 reducer 单测 | 接受既有 reducer/controller 证据并记录为限制；不新增生产 fault seam | `【已确认决议】Owner 2026-12-16：接受限制` |
| 1013 慢客户端 → 暂停/退避重连 | SH-011 controller 单测 | E1 已用 32-slot exhaustion 覆盖真实 Daemon 1013 close-code 路径；慢读 TCP/backpressure 版本列非目标 | `【已确认决议】Owner 2026-12-16：慢读 1013 非目标` |
| `notification_unavailable` | SH-011 reducer 单测 | 接受既有 reducer/controller 证据并记录为限制；不新增生产 fault seam | `【已确认决议】Owner 2026-12-16：接受限制` |

`【已确认决议】Owner 2026-12-16`：C6 invalidation 与 `notification_unavailable` 接受既有 reducer/controller 证据并记录为限制；慢读客户端 TCP/backpressure 版本的 1013 为 SH-012 非目标。E1 的 test-only gap 与 32-slot 1013 close-code fixture 保留。

`【本次建议】` 严禁为了“补齐 E2E”修改 Daemon 生产语义；若必须修改生产源码才能触发，停止并按真实缺陷/新批次上报。测试级 fixture 是否允许、放在哪个包、是否可进入生产构建，必须由 Owner 明确授权。

### 6.2 其他缺口

| 缺口 | 现状/证据 | SH-012 处置 |
|---|---|---|
| SH-008E 整批验收 | E1–E5、AUDIT-001、E6 已合并；整批未签署 | 见 §3；`【Owner 待定】` |
| SH-009 整批验收 | E1–E4、E5.P0、E5A 已实现；E5B 文档同步；整批未验收 | 见 §3；`【Owner 待定】` |
| SH-007B | 未开始；依赖 SH-008/SH-009 的集成节点 | 见 §3.3；`【Owner 待定】` |
| CSP | E5b 保留项：未设置/验证 CSP | `【本次建议】` 非 SH-012 默认目标；保留为后续生产加固项；若 Owner 要求，另列批次 |
| 生产托管 | O10：非本批；SH-012 或之后由 Owner 决定 | **非目标** |
| CA-OPEN-17 bootstrap/Cookie | 登记未裁决；E1/E2/SH-011 不得引入 | **非目标/未裁决**；不得写成已裁决 |
| GitHub Actions | GitHub 账号不可用；Gitee 桥接期无 GitHub CI | **非目标**；改用 Gitee 证据口径（§7） |
| Ajv 卫生 | F-01R 后 Ajv 仅测试级；daemon devDependency 已声明 | 保持 test-only；无运行时出站校验（当前） |
| STAB-01 基线差异 | `1e20c5a` 不含 STAB-01 `1520a89` | `【事实】`；若 Owner 期望合并态，先完成合并并更新基线；不擅改历史 |

---

## 7. 证据口径（Gitee 桥接期）

### 7.1 原则

`【事实】` 当前 GitHub Actions 不可用；Gitee 是迁移后的远端。

`【本次建议】`：

- **不声称有独立 CI**；所有本地结果明确标注为“本地自报（self-reported）”；
- 真实 Daemon E2E 是强制证据，不以 mock 协议或仅 reducer 单测替代；
- 证据的可信度来自：精确 SHA、干净 clone、独立审查方复跑、可保存的命令输出/快照和 PR 审查；
- 任何 token（管理 Bearer、capability、Gitee token）不得出现在 URL、日志、截图、trace、验收记录或提交中。

### 7.2 每批证据包

`【本次建议】` 每个 E 批（E1…En）至少记录：

1. Gitee PR 的目标/基线/head SHA；
2. 工作区是否干净（`git status --porcelain`）；
3. `pnpm install --frozen-lockfile`；
4. `pnpm run check` 的完整摘要与失败项（若有失败，不写成 pass）；
5. `pnpm --filter @soul-harness/soul-studio run test:e2e` 的真实 Daemon 结果；
6. 相关包测试、原始断言/失败样例（若修复 flake 要说明）；
7. Node/pnpm/OS、端口、data dir 处理、测试是否读 DB（必须 `不读`）；
8. E2E 产物是否关闭 trace/screenshot/video、临时 state 是否删除、token 是否脱敏；
9. 审查方是否独立复跑；复跑结论与批次结论分开记。

### 7.3 独立复跑与快照

`【本次建议】`：

- 审查方从 Gitee 精确 SHA 做干净 clone，按同一命令复跑；不复用实施方的 `node_modules`、缓存或数据目录；
- 复跑者记录自己的 OS/Node/pnpm、命令与结果；若结果不一致，按未通过/待调查处理；
- 验收冻结时保留 Git 快照（例如 `git bundle --all` 的哈希）和证据摘要；快照不包含 token；
- Gitee PR 审查结论与 Owner 签署是独立步骤；实施方自报不能替代。

`【本次建议】` E2E 产物继续沿用 E5b 的约束：trace/screenshot/video 关闭、`preserveOutput=never`、临时 state teardown、测试日志不打印 token；新增测试不得把 token 写入错误信息。

---

## 8. 分批建议（E1…En）

`【本次建议】` 以下是建议分批，**不是实施授权**。每批完成即停；没有 Owner 授权不得开始下一批，不得把一批的完成写成 SH-012 整阶段完成。

| 批次 | 范围 | 主要矩阵 | 入口/出口（建议） | Owner gate |
|---|---|---|---|---|
| **E1** | 前置闭环与验收基座 | M8 | 选定 §3 选项；确认 SH-008E/SH-009/SH-007B 关系；冻结基线；准备可注入测试基座/证据脚本（若需 fixture，先获授权）；不改生产语义 | Owner 明确前置选项与 fixture 边界 |
| **E2** | Persona + HTTP API + Studio 独立性 | M2、M4、M5 | 现有 API/Studio 真实进程 E2E；401/403/scope/Host/Origin；关闭 Studio 后 Daemon 仍运行 | E1 gate |
| **E3** | Stimulus 全链路 | M1、M6 | CLI/Mock→`POST /v1/stimuli`→Ingress→events→通知→WS v2→Studio；去重/限流/审计；不读 DB/不泄正文 | E2 gate |
| **E4** | WS v2 验证与故障路径 | M7 | 复用 E5b 真实 Daemon 基座；auth/分页/H+C6/live/重连/stale/too_large；§6.1 四场景按 Owner 决定补证或列非目标 | E3 gate；Owner 对 §6.1 的处置 |
| **E5** | Daemon 重启/恢复 | M3 | 真实进程 kill/restart；锁/Store、Persona、事件、通知/cursor、订阅重连；重启后幂等 | E4 gate |
| **E6** | 证据收口与验收记录 | M8 | 独立复跑、证据快照、PR 审查、验收记录/保留项；不新增功能 | Owner 验收签署 |

`【本次建议】` 每批的验收应保持“三列分开”：代码已合并、独立审查 PASS、Owner 验收签署；不得用一列替代另一列。

### 8.1 每批共同验收门槛

- 只做该批声明的范围；发现真实缺陷 → 停止并另立批次；
- 不修改 contracts/runtime/persistence 语义来让测试通过；如确需生产改动，停止报告；
- 不改已签署验收/审查记录、ADR、Migration；
- `pnpm run check` 不绿不得写 pass；既有随机 flake 必须记录其独立证据，不能用 blanket testTimeout 或删断言掩盖；
- 真实 Daemon E2E 失败不得用 mock 替代；
- Gitee PR 必须记录基线/head SHA，Owner 合并；禁止 auto-merge。

---

## 9. Owner 待定汇总

| ID | 待定事项 | 选项/建议 | 状态 |
|---|---|---|---|
| **O-1** | SH-008E、SH-009 整批验收如何前置 | A：先分别补签；B：并入 SH-012；C：混合（见 §3） | `【Owner 待定】` |
| **O-2** | SH-007B 是否单列 | A1 单列；A2 并入 SH-012；B 全部合并（见 §3.3） | `【Owner 待定】` |
| **O-3** | E5b 四场景是否必须在 SH-012 用真实 Daemon 补证 | C6/unavailable 接受既有证据并记录限制；慢读 1013 为非目标；gap/1013 close-code 已由 E1 test-only fixture 覆盖 | `【已确认决议】Owner 2026-12-16` |
| **O-4** | CSP、生产托管、CA-OPEN-17 的边界 | 建议均不作 SH-012 默认目标；保持未关闭/未裁决 | `【Owner 待定】` |
| **O-5** | SH-012 独立审查/复跑人和验收记录形式 | **A**：self-reported E2E＋代码级核验＋证据包（补 E1 漏项） | `【已确认决议】Owner 2026-12-16：A` |
| **O-6** | STAB-01 是否合并后再冻结基线 | 实际 `main=1e20c5a`；若期望 STAB 合并态，先合并并更新 SHA | `【Owner 待定】` |
| **O-7** | E1…En 的实施授权 | 本文不是实施授权；每批须单独授权 | `【Owner 待定】` |
| **O-8** | M3 `running` 任务恢复是否在 SH-012 真实造态 | 归 SH-008E 已验收 seeded 证据（`recovery.test.ts`＋`seedRunningTask`）；E5 只覆盖可经真实生命周期造态的 SIGTERM/SIGKILL、Persona、活跃事件、持久化、重连 | `【已确认决议】Owner 2026-12-18：选项 3` |

`【本次建议】` 先把 O-1/O-2/O-3/O-6 落盘，再授权 E1；在此之前不启动实现。

---

## 10. 非目标（再次声明）

- P3 认知/记忆/自主行为/真实 Handler；
- 生产托管、CSP 生产加固、Safari、域名/发布；
- CA-OPEN-17 bootstrap/Cookie；
- 修改 contracts wire、ADR、Migration、已签署记录；
- 恢复 GitHub Actions；
- 在本 E0 中修改任何代码、测试、配置或实现；
- 自动合并或替 Owner 签署。

---

## 11. 停止条件

遇到以下任一情况，停止并上报，不自行扩大范围：

1. SH-008E/SH-009/SH-007B 的前置方式需要新的 Owner 裁决，或与冻结决议冲突；
2. 为补 E2E 必须修改 Daemon/runtime/persistence/contracts 的生产语义，且不在已授权范围；
3. 需要新增生产 API、改 wire、改 Migration 或修改已签署验收记录；
4. 独立复跑与实施方结果不一致，且无法用环境/时序解释；
5. 发现真实回归而不是时序 flake；
6. 基线 main 发生变化但未重新记录 SHA；
7. Gitee 仓库/证据链不可用，导致无法完成独立审查或可复核快照；
8. 任何要求把“代码已合并”写成“整批已验收”或把 P1/P2 局部写成 P2 整阶段完成的情况。

---

## 12. 参考

- [`docs/PLAN.md`](PLAN.md) — P1/P2 通过标准、阶段进度、SH-007B/SH-008E/SH-009/SH-012 任务表；
- [`docs/SH-008E-PLAN.md`](SH-008E-PLAN.md) — SH-008E 最终验收标准与 §19 状态；
- [`docs/SH-009-PLAN.md`](SH-009-PLAN.md) — SH-009 分批与测试矩阵；
- [`docs/reviews/SH-011-STUDIO-ACCEPTANCE.md`](reviews/SH-011-STUDIO-ACCEPTANCE.md) — SH-011 验收、保留项与 CA-OPEN 边界；
- [`docs/reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md`](reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md)、[`docs/reviews/CA-OPEN-16-SH010-ACCEPTANCE.md`](reviews/CA-OPEN-16-SH010-ACCEPTANCE.md) — 服务端/Adapter 验收历史；
- [`docs/P2-WSV2-PLAN.md`](P2-WSV2-PLAN.md) — ADR-003 设计、scope 命名裁决；
- [`docs/architecture/TRUST-BOUNDARIES.md`](architecture/TRUST-BOUNDARIES.md) — 信任边界；
- [`docs/reviews/`](reviews/) — 已签署验收/审查记录（只读）。

---

## 13. E1 状态注记（2026-12-16）

`【事实】` E1 开工基线为 Gitee `main` `690957225bf715a02e016e94376103d87d6f68a9`。

`【已确认决议】` 前置闭环已由 Owner 完成/确认：

- SH-008E 整批验收：2026-12-16 签署 PASS（PR #4，`docs/reviews/SH-008E-ACCEPTANCE.md`）；
- SH-009 整批验收：2026-12-16 签署 PASS（PR #4，`docs/reviews/SH-009-ACCEPTANCE.md`）；
- SH-007B：Owner 选择 **A2**，并入 SH-012，不再单独开验收节点。

`【事实】` E1 的验收基座位于 `apps/soul-daemon/test/evidence/`：

- `evidence-pack.mjs`：记录精确 SHA、porcelain、命令完整输出、token 脱敏与 M8 snapshot；
- `README.md`：独立复跑流程、M8 `git bundle` 哈希与恢复方式、O-3 结论；
- E1 运行时的 `--baseline` 固定为上面的开工 SHA。

`【事实】` O-3 的测试侧结论（未改生产 `src`，未把 fixture 放入生产构建）：

- **gap**：可实现。通过公开的 notification subscriber disable/retention/enable/resync 路径触发；E1 fixture 使用现有 `SOUL_NOTIFICATION_PROJECTION_MAX_REORDER=0` 配置，使两条跳过的通知在真实 Daemon 上产生 gap（`projection_invalidation`，reason=`gap`）；
- **1013**：可实现。32 个已认证 v2 槽位耗尽后，第 33 个 auth 得到 close `1013 server_busy`；E1 用升级节奏避开 HTTP 429，不引入新生产语义。慢读 TCP/backpressure 版本未在 E1 实现；
- **C6 invalidation**：未找到稳定的纯测试侧外部触发；需要生产 fault seam 或内部状态注入，停止上报，列入 Owner 决策；
- **notification_unavailable**：未找到健康的公开 API 触发；需要生产 fault seam 或人工 DB 破坏，停止上报，列入 Owner 决策。

`【本次建议】` E1 完成后停止，等待独立审查与 Owner 验收；不得把 E1 基座/两个可实现 fixture 写成 E2 授权，也不得把 C6/unavailable 写成已覆盖。C6/unavailable 的后续路线由 Owner 决定（接受既有 reducer/controller 证据、另批授权生产 fault seam，或记非目标/限制）。

`【事实】` 本 E1 不修改生产 `src`、contracts/runtime/persistence 语义、Migration、已签署记录、ADR；不 auto-merge。

---

## 14. E2 状态注记（2026-12-16）

`【事实】` E2 开工基线为 Gitee `main` `199517d48e59f49e46fcfb6bee3ac137512a6d21`。

`【已确认决议】` Owner 2026-12-16 落盘：

- O-5 = **A**：SH-012 采用 self-reported E2E＋代码级核验＋证据包，补 E1 漏项；
- O-3／§6.1：C6 invalidation 与 `notification_unavailable` **接受限制**；慢读客户端 1013 **为非目标**；E1 的 gap／32-slot 1013 close-code fixture 保留。

`【事实】` E2 实现与真实 E2E（仅测试侧）：

- **M2**：`apps/soul-studio/e2e/e2-persona-independence.spec.ts` 的 M2 测试。Studio UI 创建 Persona 后列表/详情可见；真实 Daemon HTTP 完成 list/get、start/suspend/resume/stop 合法转换、未知/非法输入固定错误；status 保持 `taskDispatch=unavailable_no_handlers`、`scheduler.dispatchesTasks=false`。
- **M4**：同一 spec 的 M4 测试。关闭真实 Studio context 后，真实 Daemon 仍为 RUNNING（pid 不变），独立真实 WS v2 probe 继续完成 Pull/Snapshot，HTTP probe 继续 200；重开 Studio 重新 auth/Snapshot。
- **M5**：`apps/soul-daemon/test/e2-m5-untrusted.test.ts` 使用真实 Daemon。无/错管理 Token→401；无/错 capability→401；越权 persona/source→403；Host/Origin→403；WS 首帧 auth 拒绝；管理 Bearer 与 Adapter capability 隔离；日志/URL 不含 token。
- **证据包**：复用 `apps/soul-daemon/test/evidence/evidence-pack.mjs`，使用 `--batch "SH-012 E2"`、`--baseline 199517d48e59...`；真实 E2E 结果为本地 self-reported，不冒充独立 CI。
- **本地自报（2026-12-16）**：`pnpm run check` exit 0；Studio Playwright E2E 4 passed；M5 真实 Daemon 测试 1 passed；evidence-pack 的两条命令均 exit 0，M8 snapshot verify exit 0。

`【事实】` M2/M4/M5 均使用真实 Daemon/真实 Studio/真实协议 probe；不 mock 协议，不直接改 SQLite 造状态；trace/screenshot/video 关闭、`preserveOutput=never`、临时 state teardown。

`【本次建议】` E2 完成后停止，等待独立审查与 Owner 验收；不得据此授权 E3。E2 的 diff 仅 `apps/soul-daemon/test/**`、`apps/soul-studio/e2e/**` 与本计划的状态/决议注记；未改生产 `src`、contracts/runtime/persistence 语义、Migration、已签署记录、ADR；不 auto-merge。

---

## 15. E3 状态注记（2026-12-16）

`【事实】` E3 开工基线为 Gitee `main` `da41f79d8120520f2d71d7978bdaae911ccee195`（F-02 已合并；E3 未合并，main 未动）。

`【事实】` M1 全链路（真实 Daemon＋真实 CLI/Mock＋真实 WS/Studio）由 `apps/soul-studio/e2e/e3-stimulus-chain.spec.ts` 覆盖：管理 API 注册 Adapter 并取得 capability；真实 soul-cli 子进程和 adapter-sdk testing Mock 分别 POST `/v1/stimuli` 得到 202；HTTP Event Read 列表/详情可见且按 persona 隔离；WS v2 在 Snapshot 之后推送两条 `event_status`；Studio Overview/Personas/Events 与 Daemon 数据一致；API/WS/Studio 页面均不出现正文；Studio 页面只展示 Event 元数据。测试使用 `apps/soul-cli/test/helpers/send-cli.mjs`（真实 `runCli` 子进程）与 `send-mock.mjs`（真实 adapter-sdk Mock），capability 仅从环境变量读取，CLI 输入文件用后删除，Mock 正文不走 argv。

`【事实】` M6 由 `apps/soul-daemon/test/e3-m6.test.ts` 覆盖：同一 capability＋adapterEventRef 重投 202→200、同 eventId、事件数仍为 1；真实 Daemon 使用既有 per-capability 限流配置触发 429；真实 logger 输出 `adapter_stimulus_accepted` / `adapter_stimulus_denied`、`adapterId`/`source` 原值、`reason`、`duplicate`，并确认日志不含正文或 capability。F-02 修复了此前 logger 审计白名单缺陷。

`【事实】` 为在 E2 Playwright 基座上容纳 E3 的两条新 Event 且保留 snapshot-too-large 语义，仅调整测试侧配置：`SOUL_NOTIFICATION_V2_MAX_ITEMS_PER_SNAPSHOT` 3→5；`studio.spec.ts` 的 too-large 用例改为按需创建 4 条额外 Event，使该用例不依赖执行顺序。未改生产配置语义。

`【事实】` E3 仅改测试侧 `apps/soul-daemon/test/**`、`apps/soul-studio/e2e/**`、`apps/soul-cli/test/**` 与本节状态注记；未改生产 `src`、contracts/runtime/persistence/adapter-sdk、Migration、已签署记录、ADR；不直接改 SQLite 造状态；不 mock 协议；trace/screenshot/video 关闭、`preserveOutput=never`、临时 state 与子进程均清理。

`【事实】` E3 本地自报（2026-12-16）：`pnpm run check` exit 0；Studio Playwright E2E 5 passed（含 E3 M1 1 条）；E3 M6 真实 Daemon 测试 2 passed；复用 evidence-pack：`--out F:\6\sh012-artifacts\sh012-e3-evidence-v2 --batch "SH-012 E3" --with-e2e`，check 与 E2E 两条命令均 exit 0；M8 snapshot SHA256 `468194c154d92ca85453f8d9783cc363981b3430ea6089f8390e8821c74e6c89`，verify exit 0，脱敏替换 0。

`【本次建议】` E3 完成后停止，等待独立审查与 Owner 验收；不得据此授权 E4（M7 WS 故障）或 E5（M3 重启）；不 auto-merge。

---

## 16. F-02 注记（2026-12-16）

`【事实】` F-02 开工基线为 Gitee `main` `3666d206027a5dcebe2b24938e957170bfd4dd3e`；E3 未合并，main 未动。

`【事实】` E3 M6 在真实 Daemon 上发现审计缺陷：`apps/soul-daemon/src/api/routes/stimuli.ts` 调用的 `adapter_stimulus_accepted` / `adapter_stimulus_denied` 未进入 logger 白名单，真实日志输出为 `invalid_event`；`adapterId` 与 `source` 被无条件写成 `[redacted]`；`duplicate` 字段被丢弃。根因是 SH-010 的 Adapter registry 落地后，logger 的审计事件/字段/脱敏边界没有同步更新，而不是审计调用本身缺失。

`【事实】` F-02 仅修改 logger 审计边界：

- `ALLOWED_EVENTS` 增加 `adapter_stimulus_accepted`、`adapter_stimulus_denied`；
- `sanitizeRecord` 对 `adapterId` / `source` 改用 contracts 的 `isAdapterId` / `isSourceId` 校验：匹配才记录原值，非法形状仍为 `[redacted]`；废除“registry 不存在所以无条件 redact”的旧前提；
- `ALLOWED_LOG_KEYS` 增加 `duplicate`；
- `ALLOWED_REASONS` 增加 `unauthorized`、`invalid_stimulus`、`forbidden_scope`、`ingress_rejected`、`backpressure`（`rate_limited` 原已存在）。

`【事实】` 新增真实 logger 测试 `apps/soul-daemon/test/logger-stimulus-audit.test.ts`：`createLogger`＋捕获 sink，走真实 sanitize 路径；断言 accepted/denied 事件名、`adapterId`/`source` 原值、`reason`、`duplicate`；并断言 token/正文/capability/secret/error stack 仍不可见，非法形状 adapterId/source 仍为 `[redacted]`。

`【事实】` SH-010 已签署记录中关于 stimulus 审计的声称不完整；F-02 修复该缺陷，但按 F-01R 先例不改动 SH-010 的历史签署记录。E3 尚需在 F-02 合并后恢复验证，不能把 F-02 当作 E3 已完成。

`【事实】` F-02 本地自报（2026-12-16）：`pnpm run check` exit 0；新增真实 logger 审计测试 2 passed，既有 logger 测试全部通过；未改已签署记录。

`【本次建议】` F-02 完成后停止，等待独立审查与 Owner 验收；不得据此宣称 E3 或 SH-012 完成，也不得扩大修改到 logger 以外的生产代码。

---

---

## 17. E4 状态注记（2026-12-16）

`【事实】` 本次开工请求的基线为 `7c2dc576265a1ee738b6fca02f8ef5eba6cc099b`；查询 Gitee `main` 时实际为 `9c7e730669ec20aa827a3d1f9a13e6ef6a33755c`（LICENSE-01 的 PR #10 merge commit）。两者 tree 相同（`git diff --stat 7c2dc576 9c7e730` 为空）；按实际 `main` 建 E4 分支，并如实记录该基线前进。

`【事实】` E4 新增真实 Daemon 协议测试 `apps/soul-daemon/test/e4-ws-v2-m7.test.ts`（复用 `apps/soul-daemon/test/helpers/ws-v2-fault-fixtures.ts`）：

- 首帧非 auth 帧 → close `1008 invalid_auth`；合法首帧 auth 建立 v2 会话；
- `SOUL_NOTIFICATION_V2_PAGE_SIZE=1` 下收到分页 `event_snapshot`，同一 `snapshotId`，每页含 H/watermark 与 C6，`scope.complete=true`；
- Snapshot 后通过真实 Stimulus 提交收到 `event_status` 实时 Push；
- 断开后重连得到新的 `snapshotId`，新 Snapshot 包含断开期间提交的事件，且不携带旧连接的 `event_status`；
- 旧 snapshot/cursor 的 Pull 返回 `stale_snapshot`；超过 `maxItemsPerSnapshot` 的 Pull 返回 `snapshot_too_large`；两者均不关闭连接。

`【事实】` gap 与 1013 复用既有 E1 真实 Daemon fixture：`apps/soul-daemon/test/ws-v2-fault-fixtures.test.ts` 通过公开 disable → retention prune → enable/resync 触发真实 gap；通过 32 个已认证 v2 槽位触发真实 `1013 server_busy`。E4 不重复实现这两条 fixture，`pnpm run check` 与 E4 evidence-pack 会实际运行它们。

`【事实】` E5b 真实 Studio E2E 基座（`apps/soul-studio/e2e/studio.spec.ts`）继续覆盖 Studio 断线重连/新 Snapshot 与原协议路径（分页、H+C6、live Push、stale_snapshot、snapshot_too_large）；E4 evidence-pack 以 `--with-e2e` 运行该套件。

`【事实】` 已决限制，不在 E4 造生产 seam：

- **C6 invalidation / `notification_unavailable`**：按 Owner 已接受的限制处理；`apps/soul-daemon/test/api-ws-v2.test.ts` 的 in-process/reducer 与故障注入证据保留，不声称真实 E2E 覆盖；
- **慢读客户端 1013**：非目标；E1 的 1013 是 32 个已认证槽位耗尽的 `server_busy`，不是慢读溢出。

`【事实】` E4 本地自报（2026-12-16）：`pnpm run check` exit 0（107 test files passed；1338 passed、9 skipped）；E4 M7 真实 Daemon 协议测试 2 passed；E1 gap/1013 fixture 2 passed；Studio E5b Playwright E2E（`--with-e2e`）5 passed；evidence-pack `--out F:\6\sh012-artifacts\sh012-e4-evidence --batch "SH-012 E4"` 的 check 与 E2E 均 exit 0，M8 snapshot SHA256 `e1c99d5d82304d4ea4ac40a4d59d626046aada48709838d7a20c85d407aa33d6`，verify exit 0，脱敏替换 0。

`【事实】` E4 仅改测试侧 `apps/soul-daemon/test/**` 与本节状态注记；未改生产 `src`、contracts/runtime/persistence、Migration、已签署记录、ADR；不直接改 SQLite 造状态；不 mock 协议；token/正文不写入 URL、日志或产物；trace/screenshot/video 关闭、`preserveOutput=never`、临时 state 与子进程清理。

`【本次建议】` E4 完成后停止，等待独立审查与 Owner 验收；不得据此授权 E5（M3 重启）或扩大生产修改；不 auto-merge。

---

## 18. E5 状态注记（2026-12-18）

`【事实】` E5 开工基线为 Gitee `main` `3172f5f10afbea39b4345c636246fa111c2eb3bf`。

`【已确认决议】` Owner 2026-12-18 选项 3：M3 收窄为真实生命周期可覆盖部分。`running` 任务 attempt 不变的恢复归 SH-008E 已验收 seeded 证据（`recovery.test.ts`＋`seedRunningTask`），理由：P1 冻结设计无公开任务创建（`taskDispatch=unavailable_no_handlers`）。本批未复用 `seedRunningTask`，不改 SH-008E 已签署记录。

`【事实】` 新增 `apps/soul-daemon/test/e5-restart-m3.test.ts`（真实 `dist/main.js` 基座，复用 process.test 真实进程约束）：

- SIGTERM：使用 `MARKER_SIGNAL_RUNNER` 在测试写 marker 后于进程内触发真实 SIGTERM（Windows 无法跨进程投递 POSIX SIGTERM；沿用 process.test 既有测试夹具）；通过 API 创建 Persona、提交事件、建立 WS v2 订阅并取得 notification cursor；检查 `signal_received`→`scheduler_stopped`→`daemon_stopped` 顺序、退出码 0、无残留锁；重启后 Persona/事件/cursor 仍在，重连得到新 Snapshot。
- SIGKILL：新增测试夹具 `apps/soul-daemon/test/fixtures/transition-kill-runner.mjs`，包装真实 `run()` 并在真实 Persona transition 提交 `STARTING` 后向自身发送 SIGKILL，留下合法 crash-state；未直接改 SQLite、未复用 `seedRunningTask`。重启 Recovery 将 Persona 归一为 `STOPPED`、将活跃事件置为 `expired`/`buffer_lost`，notification cursor 仍在；再次启动 Recovery `normalized=0`、`eventsExpired=0`、`tasksRequeued=0`，已收敛行不重复处理；重连得到新 Snapshot。
- Studio：新增 `apps/soul-studio/e2e/e5-restart-recalibration.spec.ts`，真实 kill 全局 setup 的 Daemon 后用同一 data dir/token 重启，更新测试 state 的 pid 供 teardown 清理；Studio reload/re-auth 后重新显示 `实时` 与 `已校准`，token 不入 URL。
- 测试侧基座维护：E5 重启会使活跃 Event 在 Recovery 中 expired，故 `studio.spec.ts` 的 `snapshot_too_large` 用例将额外 Event 数由 4 增至 6，保持重启后仍能触发该错误；未改生产语义。

`【事实】` 本批仅改 `apps/soul-daemon/test/**`、`apps/soul-studio/e2e/**` 与本计划 §18／M3／§9 O-8 范围修正；未改生产 `src`、contracts/runtime/persistence、Migration、已签署记录、ADR；不直接改 SQLite 造恢复态；不 mock 协议；token/正文不入产物；trace/screenshot/video 关闭、`preserveOutput=never`、临时 data dir/state/子进程清理。

`【事实】` E5 本地自报（2026-12-18）：`pnpm run check` exit 0（108 test files passed；1340 passed、9 skipped）；E5 真实 Daemon 重启/恢复测试 2 passed；Studio E2E 6 passed；evidence-pack `--out F:\6\sh012-artifacts\sh012-e5-evidence-v7 --batch "SH-012 E5" --with-e2e` 的 check 与 E2E 均 exit 0，M8 snapshot SHA256 `a528b4c1966d5dbae7401562039e20a77c7da8353a282d5859dee0a9594f5f95`，verify exit 0，脱敏替换 0。

`【本次建议】` E5 完成后停止，等待独立审查与 Owner 验收；不得据此授权 E6 收口或扩大生产修改；不 auto-merge。

---

## 19. E6 状态注记（2026-12-18）

`【事实】` E6 开工基线为 Gitee `main` `03a0728c4f09e650d139bcb7e9c41d570e888f4a`（E5 PR #13、F-03 PR #14、PR #12 docs-api 均已合并）。

`【事实】` E6 为纯文档收口：未新增功能、未修改代码、未修改已签署记录/ADR/Migration。三态按以下口径记录：代码已合并（E1–E5＋F-02/F-03）；独立审查 PASS（审查方逐批代码级核验，非 Owner 签署）；**Owner 已签署（PASS，2026-12-18）**。

`【事实】` 最终 E6 证据包：`F:\6\sh012-artifacts\sh012-e6-final-evidence`，batch `SH-012 E6 final`，baseline/head `03a0728...`；`pnpm run check` exit 0（108 test files；1341 passed、9 skipped），Studio E2E 6 passed；M8 snapshot SHA256 `ade470672048a643a3818b3ee7da965cf9d7bd1e34f60b6b570eaa55a8f6b014`，verify exit 0，脱敏替换 0。

`【事实】` E1–E5 汇总：E1 无独立 pack（evidence base 于 E2 起实际使用）；E2 `sh012-e2-evidence`、E3 `sh012-e3-evidence-v2`、E4 `sh012-e4-evidence`、E5 `sh012-e5-evidence-v7` 均保留在 `F:\6\sh012-artifacts\`；完整验收记录见 [SH-012-INTEGRATION-ACCEPTANCE.md](reviews/SH-012-INTEGRATION-ACCEPTANCE.md)。

`【事实】` 保留项不变：C6 invalidation／`notification_unavailable` 按 O-3 接受限制；慢读 1013 非目标；running 任务 attempt 不变恢复按 Owner 2026-12-18 选项 3 归 SH-008E seeded 证据；ROUTE-AUDIT-01 的 CORS DELETE 已由 F-03 修复，轮换默认值（0 vs 24h）待 Owner 决定，文档差异待 doc-fix。PR #12 已合并；`docs-api/p2-extension-points.md` 等残留文档差异不在 E6 修改。SH-008E 已签署记录不改。

`【本次建议】` E6 已完成，Owner 已签署（PASS，2026-12-18）；不得把“独立审查 PASS”写成 Owner 验收；不得在 E6 改代码或扩大文档修改范围；不 auto-merge。

> 本文结束。**再次声明：这不是 SH-012 的实施授权，也不替 Owner 决定 §3 的前置选项。**
