# SH-008E Daemon 装配整批验收记录（补签）

- **日期**：2026-12-16
- **状态**：**已签署（PASS，2026-12-16）**
- **记录基线**：Gitee `main` `db98fd1c85cac014db1e742e608c03c2ba764b6c`
- **性质**：补签记录；不修改任何代码、ADR、PLAN、架构文档、Migration 或既有验收/审查记录。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **已合并**：E1–E6＋AUDIT-001，PR #9–#22 | 历史合并记录与当前 Gitee `main` |
| 独立审查 | **PASS**：各子批历史复审＋本轮代码级补签复核 | §4、§5 |
| Owner 验收 | **已签署（PASS，2026-12-16）** | §8 |

> 本记录不把“代码已合并”当成“已验收”；Owner 已于 2026-12-16 签署 PASS。

## 2. 范围

本批验收覆盖 SH-008E 的 Daemon 装配范围：

- **E1**：配置、错误码、状态模型；
- **E2**：`RECOVERING` 装配（Persona Recovery、Runtime Recovery）；
- **E3**：`READY` 装配（Ingress、Scheduler）；
- **E4**：Shutdown、资源释放、D-E4-LOCK-1；
- **E5**：集成/真实进程测试与重启；
- **E6**：README 与计划文档状态同步；
- **AUDIT-001**：审计修复与 R1 修复。

不在本记录范围：SH-009 本地 API/WS/Health、SH-010 Adapter/入站、SH-011 Studio；这些分别有独立记录或仍在其他批次中处理。

## 3. 子批与合并事实

| 子批 | 状态 | PR / 说明 |
|---|---|---|
| E0 | 已完成并合并 | PR #9 |
| E1 | 已完成并合并 | PR #10 |
| E2 | 已完成并合并 | PR #11 |
| E3 | 已完成并合并 | PR #13 |
| E4 | 已完成并合并 | PR #18 |
| E5 | 已完成并合并 | PR #19 |
| AUDIT-001 | 已完成并合并 | PR #14；R1 修复 PR #20 |
| E6 README 同步 | 已完成并合并 | PR #21，合并提交 `cc00bfb` |
| E6 计划文档状态同步 | 已完成并合并 | PR #22，合并提交 `4ae2e1d` |

## 4. §13 十一项逐条映射与核验结论

| # | §13 验收标准 | 本轮代码级核验摘要 | 结论 |
|---|---|---|---|
| 1 | **代码范围**：生产代码改动只在 `apps/soul-daemon/**`；lockfile 不夹带版本升级；未改 runtime/persistence/contracts/migration | 逐子批合并记录与当前 daemon/runtime 边界核对；SH-008E 子批交付以 daemon 装配为主；无 SH-008E 引入的 contracts/migration 语义改动 | PASS（历史范围） |
| 2 | **启动与能力声明**：空库到 `RUNNING`；RECOVERING 真实 normalize＋`recoverRuntime`；READY 真实创建/启动 Ingress、Scheduler；`StartReport`/`status`/日志同一组声明；`scheduler: running` 不代表可派发任务 | `daemon.ts`/`phases.ts` 装配顺序与 `phases`、`ready`、`daemon`、`config` 测试核对；`handlerKinds=0`、`taskDispatch=unavailable_no_handlers` 保持 | PASS |
| 3 | **恢复与幂等**：崩溃种子收敛；Recovery 抛错/`incomplete` 时 boot 失败且无 Scheduler 残留；部分完成后重跑不重复；`probe_budget_exceeded` 按 21 Persona / `maxRows=22` 场景；`scan_query_budget_exceeded` 无 Daemon 入口不得写成已通过 | `recovery.test.ts`、`daemon.test.ts`、`ready-failure.test.ts` 的恢复/预算/失败路径；`probe_budget_exceeded` 场景存在；`scan_query_budget_exceeded` 明确列为未覆盖，不伪造 | PASS（按既定口径）；`scan_query_budget_exceeded` 不声称覆盖 |
| 4 | **lease**：Recovery 与 Scheduler 不重叠；恢复成功后才创建 Scheduler；Scheduler stop resolve 后才关闭 Store；重启后可创建新 Scheduler | `ready.test.ts`/`ready-failure.test.ts` 的 stop/Store/Lock 顺序；`daemon.ts` 异步释放顺序 | PASS |
| 5 | **关闭**：正常顺序、幂等、空 Handler 无在途任务；不声称有界关闭；Store.close 失败不放锁；D-E4-LOCK-1；`shutdown_failed` 不伪报 | `daemon.ts`、`ready-failure.test.ts`、`process.test.ts`；D-E4-LOCK-1 已实施并测试；`Store.close()` 失败保留 Instance Lock；`shutdown_failed`/退出码 6 路径 | PASS |
| 6 | **配置与契约**：边界/默认/必填；非法值在接触 DB 前失败；两个 policy env 必填且无默认；同一冻结 policy 满足 Runtime 两边签名；兼容退出码 | `config.ts`/`config.test.ts`、`daemon.ts`；`SOUL_TASK_MAX_ATTEMPTS`、`SOUL_TASK_RETRY_BACKOFF_MS` 无默认；配置错误先于 DB/锁；错误码与退出码映射 | PASS |
| 7 | **bootId**：启动报告 `bootId` 与锁文件 `bootToken` 一致；通过 `BOOT_ID_PATTERN`/`isBootId`；PersonaLifecycle 使用同一值；不兼容时停止 | `daemon.ts`/锁协议/`createPersonaLifecycle` 接线；`daemon.test.ts` 启动场景；未修改 contracts 的 bootId 约束 | PASS |
| 8 | **测试**：§12 中由 Daemon 入口验证的用例；daemon/runtime/根检查绿；真实进程 SIGTERM/SIGKILL/双实例；`scan_query_budget_exceeded` 未覆盖前不算本项通过 | 测试文件核对：`daemon.test.ts`、`recovery.test.ts`、`ready.test.ts`、`ready-failure.test.ts`、`phases.test.ts`、`process.test.ts`、`config.test.ts`；真实进程测试存在；`scan_query_budget_exceeded` 仍未覆盖 | PASS（按既定口径，见证据边界）；不声称 `scan_query_budget_exceeded` 已覆盖 |
| 9 | **文档**：daemon README 与实现一致；状态/能力/限制明确；不改其他设计文档；O-0 已完成 | PR #21/#22；README 与 phases/status 说明；未把阶段合并写成整批验收 | PASS |
| 10 | **不夸大**：不声称 HTTP/健康、检查点、Handler 认知、跨进程 lease、运行期监督已完成；不把 `scheduler: running` 写成可派发 | `phases.ts`/`status` 能力字段与测试；`taskDispatch=unavailable_no_handlers`、`eventIngress` 在 SH-008E 当时未接 transport（SH-010 后补） | PASS（保留项见 §6） |
| 11 | **独立复审**：实施报告≠复审结论；CI 以远端为准，不接受“本地通过”替代 | 子批历史独立复审 PASS；本轮做代码级补签复核；不进行新鲜全量复跑；原始 CI 在 GitHub（已封） | PASS（历史＋本轮静态核验）；Owner 已签署（2026-12-16） |

## 5. 本轮代码级补签复核

本轮只做**静态代码/测试/文档核验**，不修改代码、不新增测试、不进行新鲜全量复跑：

- 装配与状态：`apps/soul-daemon/src/daemon.ts`、`phases.ts`、`config.ts`、`errors.ts`；
- 相关测试：`daemon.test.ts`、`recovery.test.ts`、`ready.test.ts`、`ready-failure.test.ts`、`phases.test.ts`、`process.test.ts`、`config.test.ts`；
- 文档：`apps/soul-daemon/README.md`、`docs/SH-008E-PLAN.md` §19、PR #21/#22 记录。

核验结论：

- `scheduler: running` 与 `taskDispatch=unavailable_no_handlers` 未被混同；
- Recovery/Scheduler/Store/Lock 的顺序有测试与 D-E4-LOCK-1 支撑；
- `Store.close()` 失败不走“继续放锁”的旧路径；`shutdown_failed` 如实报告；
- `scan_query_budget_exceeded` 没有 Daemon 入口，记录为未覆盖，不把它写成通过。

## 6. 证据边界

- 本轮证据来源＝**代码级补签复核**＋**各子批历史独立复审 PASS**＋**当时 GitHub CI 绿**＋**后续批次稳定性**；
- **未做新鲜全量复跑**：审查环境无 node/pnpm，因此不声称重新执行过 `pnpm run check` 或整套真实进程测试；
- **原始 CI 在 GitHub（已封）**：历史 CI 记录不能在本轮重新打开核验；
- 后续 SH-009/SH-010/SH-011/F-01R/STAB-01/DOC-SYNC 在既有代码上继续合并且保持稳定，作为**辅助稳定性证据**，不替代本批在原始 CI 上的历史结果；
- 上述边界不改变 §13 第 11 项的结论：本记录是补签记录，最终由 Owner 签署。

## 7. 保留项（已知限制，非本批缺陷）

- **无有界关闭/stop 可能无限等待**：在空 Handler 路径无碍；不提供强制终止；
- **空 Handler 不派发任务**：`scheduler` 可 `running` 但 `handlerKinds=0`、`taskDispatch=unavailable_no_handlers`；
- **SH-008E 时 Ingress 无 transport**：`eventIngress` 当时未提供外部 Adapter；该能力由后续 SH-010 增加；
- 这些是已知能力边界，不写成 SH-008E 缺陷，也不写成已实现能力。

## 8. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-16 | Owner 书面确认；证据边界见 §6（代码级补签复核＋历史子批复审＋后续批次稳定性；无新鲜全量复跑）；保留项照记录 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-16 的书面确认落盘；审查方未自行作出验收决定。**

> 证据边界见 §6：代码级补签复核＋历史子批复审＋后续批次稳定性；无新鲜全量复跑。保留项照记录，不修改。
