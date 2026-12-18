# SH-012 — 第一阶段集成验收记录

日期：2026-12-18
批次：SH-012 E6（证据收口与验收记录）
基线：Gitee `main` `03a0728c4f09e650d139bcb7e9c41d570e888f4a`
性质：验收记录；**Owner 已签署（PASS，2026-12-18）**。本记录不修改任何代码或 ADR/Migration；验收结论按 Owner 2026-12-18 的书面确认落盘。

## 1. 三态汇总

| 项 | 状态 | 证据 |
|---|---|---|
| 代码 | **已合并**：E1 `#5`、E2 `#6`、F-02 `#7`、E3 `#8`、E4 `#11`、E5 `#13`、F-03 `#14` | Gitee `main` 与 PR |
| 独立审查 | **PASS（逐批代码级核验）**；未做新鲜全量独立复跑 | 本记录 §6；审查环境无 node/pnpm |
| Owner 签署 | **已签署（PASS，2026-12-18）** | 下方签署表 |

说明：E1–E5 是 SH-012 的实施批次；F-02 修复 stimulus 审计 logger 白名单，F-03 修复 adapter DELETE 的 CORS 预检。PR #12（`docs-api`）已在基线后合并，但不属于 E1–E5 的实施批次；其遗留文档差异见 §5。

## 2. 范围与边界

包含：

- P1 + P2 第一阶段集成验收：Persona/事件/通知与 WS 持久化状态、Daemon 重启恢复、管理 API 与 capability 隔离、外部 Stimulus 入站、WS v2 投影/故障路径、Studio 读取面；
- 真实 Daemon、真实 HTTP/WS、真实 Studio、真实 CLI/Mock 与测试侧 fault fixture 的端到端证据；
- M8 证据包、SHA/命令/脱敏/M8 git bundle 快照。

不包含：

- 认知循环、任务 Handler/派发（`taskDispatch=unavailable_no_handlers`）；
- 生产托管、CSP、CA-OPEN-17 bootstrap/Cookie；
- 新增生产 fault seam；
- E6 之外的后续生产加固；
- Owner 签署本身。

## 3. 代码与审查

| 批次 | 内容 | PR | 合并 | 独立审查 |
|---|---|---|---|---|
| E1 | Evidence base、真实 Daemon WS v2 基座、gap/1013 fixture | `#5` | 已合并 | PASS（代码级核验） |
| E2 | M2 Persona 生命周期、M4 Studio 独立、M5 拒权 | `#6` | 已合并 | PASS（代码级核验） |
| F-02 | logger stimulus 审计白名单与受控元数据脱敏 | `#7` | 已合并 | PASS（代码级核验） |
| E3 | M1 Stimulus 全链路、M6 去重/限流/真实审计 | `#8` | 已合并 | PASS（代码级核验） |
| E4 | M7 WS v2 协议与故障路径 | `#11` | 已合并 | PASS（代码级核验） |
| E5 | M3 真实重启/恢复（收窄） | `#13` | 已合并 | PASS（代码级核验） |
| F-03 | adapter DELETE 的 CORS 预检 | `#14` | 已合并 | PASS（代码级核验） |

“独立审查 PASS”指审查方按批次做代码级核验；它不是 Owner 签署，也不替代新鲜环境复跑。

## 4. M1–M8 覆盖汇总

| 项 | 覆盖结果 | 真实证据 | 说明 |
|---|---|---|---|
| **M1 全链路** | PASS | `apps/soul-studio/e2e/e3-stimulus-chain.spec.ts` | 管理 API 注册 Adapter；真实 `soul-cli` 子进程与 adapter-sdk testing Mock 均 `POST /v1/stimuli` → 202；HTTP Event Read、WS v2 `event_status`、Studio Overview/Personas/Events 一致；正文不出现；token 不入 URL。 |
| **M2 生命周期** | PASS | `apps/soul-studio/e2e/e2-persona-independence.spec.ts`（M2） | Studio 创建 Persona；HTTP list/get/start/suspend/resume/stop、幂等停止、固定错误；`taskDispatch=unavailable_no_handlers`。 |
| **M3 重启/恢复（收窄）** | PASS（收窄范围） | `apps/soul-daemon/test/e5-restart-m3.test.ts`；`apps/soul-studio/e2e/e5-restart-recalibration.spec.ts` | SIGTERM 顺序/锁释放/重启；SIGKILL 后 Persona 从 STARTING 归一为 STOPPED、活跃事件 `expired`/`buffer_lost`；第二次启动 0 变化；Persona/事件/cursor 持久化；WS/Studio 重连。**running 任务 attempt 不变恢复不在此范围**，见 §5。 |
| **M4 Studio 独立** | PASS | `e2-persona-independence.spec.ts`（M4） | 关闭 Studio context 后 Daemon 仍 RUNNING、pid 不变；独立 WS/HTTP probe 正常；重开 Studio 重新认证/校准。 |
| **M5 拒权** | PASS | `apps/soul-daemon/test/e2-m5-untrusted.test.ts` | 管理 Bearer 401、capability 401/403、越权 scope 403、Host/Origin 403、WS 首帧 1008；管理 Bearer 与 capability 隔离；token 不入日志/URL。 |
| **M6 去重/限流/审计** | PASS | `apps/soul-daemon/test/e3-m6.test.ts`；F-02 logger 测试 | 同 capability+ref 202→200、同 eventId、不新增；既有 per-capability 配置触发 429；真实日志 `adapter_stimulus_accepted/denied` 字段齐全，正文/capability 不出现。 |
| **M7 WS 故障** | PASS（含已决限制） | `apps/soul-daemon/test/e4-ws-v2-m7.test.ts`；`ws-v2-fault-fixtures.test.ts`；`studio.spec.ts` | 首帧 auth、分页 Snapshot/H+C6、live Push、重连新 Snapshot、stale/too_large；E1 fixture 真实触发 gap 与 1013（32 个已认证槽位 `server_busy`）。C6 invalidation / `notification_unavailable` 为已接受限制；慢读 1013 非目标。 |
| **M8 证据** | PASS（本地自报＋证据包） | 本记录 §6；`F:\6\sh012-artifacts\` | 每批 evidence-pack 记录 SHA、命令、完整脱敏输出、M8 snapshot bundle 与 verify；E6 final 见 §6。 |

## 5. 证据边界与保留项

### 5.1 O-5=A 证据边界

本批按 **O-5=A** 口径记录：

- DSH 在本地执行真实 E2E 并做 self-report；
- 审查方逐批做代码级核验；
- 证据包保存命令、完整脱敏输出、环境与 M8 git bundle；
- **审查环境无 node/pnpm，未做新鲜全量独立复跑**；不得把本记录写成“独立 CI/复审复跑已通过”；
- 最终是否验收仍由 Owner 签署决定。

### 5.2 保留项

| 项 | 处置 |
|---|---|
| C6 invalidation / `notification_unavailable` | 按 Owner 2026-12-16 已确认 O-3：接受既有 in-process/reducer 证据并记录为限制；没有新增生产 seam。 |
| 慢读客户端 1013 | 按 O-3 为非目标；E1 的真实 1013 是 32 个已认证槽位耗尽的 `server_busy`，不是慢读溢出。 |
| running 任务 `attempt` 不变恢复 | 按 Owner 2026-12-18 选项 3（§9 O-8、M3 修正）：归 SH-008E 已验收 seeded 证据（`recovery.test.ts`＋`seedRunningTask`）；理由：P1 冻结设计无公开任务创建（`taskDispatch=unavailable_no_handlers`）。不修改 SH-008E 已签署记录。 |
| ROUTE-AUDIT-01：CORS DELETE | 已在 F-03/PR `#14` 修复；测试覆盖允许 Origin＋`Access-Control-Request-Method: DELETE` 返回含 DELETE，坏 Origin 仍 403。 |
| ROUTE-AUDIT-01：轮换默认重叠 | **待 Owner 决定**：0（立即失效）还是 24h（当前实现默认）；本记录不代决。 |
| ROUTE-AUDIT-01：文档差异 | **待 doc-fix**：SH-010 计划 issue 响应顶层 `capabilityId`、§5.3 轮换默认值与实际默认 24h、README“强制 30 天 TTL”等；PR #12 已合并 `docs-api`，但 `p2-extension-points.md` 仍将外部 Stimulus 版本写成 `soul.stimulus.v1`。这些是文档修正，不在 E6 改代码或文档内容之外扩大修改。 |

## 6. 证据包（M8）

最终 E6 证据包：

```text
F:\6\sh012-artifacts\sh012-e6-final-evidence
batch: SH-012 E6 final
baseline/head: 03a0728c4f09e650d139bcb7e9c41d570e888f4a
commands:
  pnpm run check                                      exit 0
  pnpm --filter @soul-harness/soul-studio run test:e2e exit 0
  pnpm run check: 108 test files passed; 1341 passed, 9 skipped
  Studio Playwright E2E: 6 passed
M8 snapshot SHA256:
  ade470672048a643a3818b3ee7da965cf9d7bd1e34f60b6b570eaa55a8f6b014
snapshot verify exit 0
redaction replacements 0
```

E1–E5 最终证据包（均在 `F:\6\sh012-artifacts\`）：

| 批次 | 最终包 | M8 snapshot SHA256 | 结果 |
|---|---|---|---|
| E1 | 无独立 E1 pack；交付 evidence base 脚本文档与 fixture 测试 | — | 首次实际 pack 从 E2 开始；E1 fixture 随 E2–E6 check 运行 |
| E2 | `sh012-e2-evidence` | `9cb9dc18d99088c4ef6434b0eb6b091ec4c6bae9b0630d716d5f07a445094d74` | check / E2E exit 0 |
| E3 | `sh012-e3-evidence-v2` | `468194c154d92ca85453f8d9783cc363981b3430ea6089f8390e8821c74e6c89` | check / E2E exit 0 |
| E4 | `sh012-e4-evidence` | `e1c99d5d82304d4ea4ac40a4d59d626046aada48709838d7a20c85d407aa33d6` | check / E2E exit 0 |
| E5 | `sh012-e5-evidence-v7` | `a528b4c1966d5dbae7401562039e20a77c7da8353a282d5859dee0a9594f5f95` | check / E2E exit 0 |
| E6 | `sh012-e6-final-evidence` | `ade470672048a643a3818b3ee7da965cf9d7bd1e34f60b6b570eaa55a8f6b014` | check / E2E exit 0 |

说明：E3 的 `sh012-e3-evidence` 和 E5 的 `sh012-e5-evidence`～`v6` 是失败/重试目录，保留在 artifacts 中供审计，但不作为最终验收证据；最终验收以表中的成功包为准。E1 未生成独立 pack，其 evidence base 在 E2 起实际使用。

## 7. Owner 签署

| 角色 | 姓名 | 结论 | 日期 | 备注 |
|---|---|---|---|---|
| Owner | wblnn | PASS | 2026-12-18 | Owner 书面确认；本记录如实落盘 |
| 验收人 |  |  |  |  |

**本表内容按 Owner 2026-12-18 的书面确认落盘。**

## 8. 关联记录

- [SH-012 集成计划](../P2-SH012-INTEGRATION-PLAN.md)
- ROUTE-AUDIT-01 核对报告：已以会话报告提交；尚未按 Owner 同意落盘为 `docs/reviews/ROUTE-AUDIT-adapter-management.md`。
- [SH-010 验收记录](CA-OPEN-16-SH010-ACCEPTANCE.md)（已签署，不修改）
- [SH-008E 验收记录](SH-008E-ACCEPTANCE.md)（已签署，不修改）
- [SH-011 Studio 验收记录](SH-011-STUDIO-ACCEPTANCE.md)（已签署，不修改）
