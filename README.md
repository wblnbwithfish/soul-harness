# Soul Harness 2.0

独立认知运行时。人格身份、主观记忆、思维进程与情绪状态由本系统自己持有，不依附任何聊天平台。

DSH / Minecraft / QQ / CLI 都是**可选适配器**；不安装它们，Daemon 也必须能独立运行。

> "自我""意识""睡眠""梦"是系统设计与行为模拟概念，不主张软件具备已被证实的人类意识。

---

## 启动 Soul Studio

**已有数据库请先看[升级与回退](docs/reviews/SH-015-ASSOCIATION.md#影响与回退)。** 本版 Daemon 启动时会自动应用 0017。仅支持到 0016 的程序无法再打开升级后的库。试用离线回放无需启动 Daemon。

**Windows 便携包**　解压到当前用户的私有目录，双击 `start.bat`。浏览器会自动进入 Studio，无需复制 Token。保留启动窗口，按回车可以重新打开，输入 `q` 再按回车能停止两个服务。

**源码运行**　使用 [锁定的 Node 版本](.nvmrc) 和 pnpm 11.7.0。在仓库根目录首次执行 `pnpm install --frozen-lockfile`，随后用 `pnpm start` 构建并启动。已构建的 Windows 工作区也能双击 `start.bat`。

数据默认保存在所在目录的 `data/`。换到新目录前请先确认要使用的数据位置。手动访问端口或分开启动前后端仍显示连接页。详见 [启动说明与故障排查](apps/soul-studio/README.md)。

## 当前状态

**P0：架构冻结与工程规范。** 文档主体已完成；`packages/contracts` 已落地（SH-004）；
Monorepo 根工程化已完成（SH-005）。

**P1 进行中。** `packages/persistence` 的 SH-006A–D 已完成；其后还有已合并的 SH-008P 分页与条件写原语、SH-008C 所用的会话复用与 P1 信封提交，以及 SH-008D D1 任务状态机。这些不另计为 SH-006 的再次验收。`apps/soul-daemon` 的生命周期与装配层（SH-007A）已完成；`packages/runtime` 已有 ID 分配、Persona 生命周期、P1 Ingress、`recoverRuntime`、Scheduler，以及 SH-008E 的 Daemon 装配代码。**SH-008D 已完成并通过独立复审与整批验收。SH-008E 的 E1–E5、AUDIT-001、E6 已实施/合并，但 SH-008E 整批仍等待最终独立验收签署。**

**SH-009 本地管理 API 已落地：** E1–E4、E5.P0、E5A 已分别完成并通过独立复审；E5B 文档同步已提交，等待独立复审。**SH-009 整批尚未正式验收。** Daemon 当前在 `RUNNING` 时已装配 Persona Recovery、Runtime Recovery、Ingress、Scheduler、本地 HTTP/WebSocket/Health 与 Token 保护。Scheduler Handler Map 仍为空，`taskDispatch=unavailable_no_handlers`，不会派发真实任务。

**P2 内部通知基础设施、WS v2 服务端、SH-010 与 SH-011 Studio 均已实现并验收；CA-OPEN-15 / CA-OPEN-16 已 CLOSED（2026-12-14，Owner 委托）。** CA-OPEN-01 P2 的 E1–E6b（Outbox 类记录、Dispatcher、Subscriber/cursor、retention、DLQ、resync、G1、projection 边界、Daemon 装配、容量告警）已合并于 PR #33–#39；Owner 整批验收已签署（2026-12-05，PASS；保留项见验收记录 §5）。WS v2 **服务端**（E1–E7，PR #42–#54）已实现，各批独立审查 PASS；Owner 整批验收已签署（2026-12-10，PASS）；**CA-OPEN-15 CLOSED（2026-12-14，Owner 委托；真实客户端 E2E 与 SH-011 验收为主证据）**。

**SH-010（CA-OPEN-16）已实现并验收：** E1–E6 已合并于 PR #58–#65，F-01 状态修复为 PR #68；各批独立审查 PASS；**Owner 整批验收已签署（2026-12-11，PASS；保留项＝既有 ingress flake 已由 PR #66 缓解）**。已实现 adapter-sdk（stimulus 校验/nonce/client）、Adapter Registry（SQLite 0005）与 capability 生命周期（默认/上限 30 天 TTL、可请求更短，轮换/吊销）、adapters 管理路由（管理 Bearer）、`POST /v1/stimuli`（capability-gated，非匿名开放）、`soul-cli adapter send`、Mock/E2E、审计（0006＋stimulus 元数据日志）。RUNNING 的 `eventIngress` 为 `available_adapter_http`，status 与 `daemon_running` 日志一致；非 RUNNING 面不可用；`eventBus` capability 仍为 `assembled_no_transport`（bus 本体无直接 transport）。**CA-OPEN-16 CLOSED（2026-12-14，Owner 委托；证据链＝SH-010＋F-01＋SH-011 status/event 可见性）。** 验收记录见 [`docs/reviews/CA-OPEN-16-SH010-ACCEPTANCE.md`](docs/reviews/CA-OPEN-16-SH010-ACCEPTANCE.md)。

SH-011 Studio 已实现并验收（E1（含 E2）/E3/E4/E5a/E5b＋F-01R（wire scope.terminalItems actual＋出站 schema 校验），PR #71–#76；各批独立审查 PASS；Owner 整批验收已签署 2026-12-14 PASS；保留项＝E2E 四场景限制/既有 flake/CSP/ajv 卫生；[Studio 验收记录](docs/reviews/SH-011-STUDIO-ACCEPTANCE.md)）。**P2 集成验收已签署（2026-12-18，PASS；[SH-012 验收记录](docs/reviews/SH-012-INTEGRATION-ACCEPTANCE.md)）**。保留项：C6/unavailable 限制、慢读 1013 非目标、running 任务恢复归 SH-008E seeded、轮换默认已决 0（立即失效，2026-12-19；重叠≤24h 可配置，Owner L623）、doc-fix。内部通知、WS v2 服务端、SH-010 或 SH-011 的单独验收不等于 P2 集成验收；P3 现状见下方 SH-013 段落与 P3 行。WS v2 服务端验收记录见 [`docs/reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md`](docs/reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md)。

**SH-013 记忆网络（P3）进行中：** E0 设计已冻结（2026-12-20）；E1 契约、E2 存储底座、E3 memory-graph AEAD/密钥/遗忘原语均已合并并验收；**E4 已合并（2026-12-22，PR #32：`factual-record` 包、migration 0010/0011、`POST /v1/factual/gate` 与 security_mode 切换路由；P0 安全复核签署与 Owner 授权确认见 [`docs/SH-013-E4-PLAN.md`](docs/SH-013-E4-PLAN.md) §16）**。E5 提交器、E6 激活与只读接口、[E7 遗忘与恢复](docs/SH-013-E7-R1-ACCEPTANCE.md)、[E7C 显式巩固窗口](docs/SH-013-E7C-PLAN.md) 和 [E8 外部适配器](docs/SH-013-E8-PLAN.md) 已有实现。当前密钥仅驻留内存，重启后无法仅凭密文恢复旧正文。生产密钥托管、备份密钥隔离和真实存量库核验仍待完成。分批计划见 [`docs/P3-MEMORY-PLAN.md`](docs/P3-MEMORY-PLAN.md) §11。

**P1 Runtime 仍不具备认知循环。** 没有主观记忆生成、思维循环、扫描 A/B、检查点装载/写出或真实任务 Handler。本地管理 API 仍是管理与状态查询；外部 Stimulus 入站只有 capability-gated `POST /v1/stimuli`，它不是匿名或通用 transport。**不得把 SH-008E 的等待最终签署写成“已验收”，也不得把 SH-009 的单批复审写成整批验收。**

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 主计划、ADR、信任边界、数据模型、生命周期、模块边界、身份协议、协作规范 | 文档主体已完成（SH-001 → SH-003.2）；**`packages/contracts` 已实现（SH-004）** |
| P1 | Monorepo 骨架、Daemon 生命周期、Persistence、最小 API | **Monorepo（SH-005）**、**Persistence（SH-006A–D）**、**Daemon 生命周期（SH-007A）**、**SH-008D 整批验收** 已完成。SH-008E 的 E1–E5、AUDIT-001、E6 已实施/合并，整批等待最终独立验收签署。SH-009 E1–E4、E5.P0、E5A 已通过独立复审，E5B 文档同步已提交，等待独立复审，整批未验收。Daemon 已装配 Persona / Runtime Recovery、Ingress、Scheduler 与本地 HTTP/WS/Health；Scheduler Handler Map 为空，P1 认知循环未运行 |
| P2 | 内部 Event 状态通知（E1–E6b）；WS v2 服务端（E1–E7）；SH-010 Adapter SDK / 事件接入；SH-011 Studio | 通知：已实现并验收（PR #33–#39；2026-12-05 PASS）。WS v2 服务端：E1–E7 已实现并验收（2026-12-10 PASS）；**CA-OPEN-15 CLOSED（2026-12-14）**。SH-010：E1–E6（PR #58–#65）＋F-01（PR #68）；Owner 验收已签署（2026-12-11 PASS）；**CA-OPEN-16 CLOSED（2026-12-14）**。SH-011 Studio：E1（含 E2）/E3/E4/E5a/E5b＋F-01R（wire scope.terminalItems actual＋出站 schema 校验）已实现并验收（PR #71–#76；各批独立审查 PASS；2026-12-14 PASS；保留项见 Studio 验收记录）。**SH-012 集成验收已签署（2026-12-18 PASS）**；保留项：C6/unavailable 限制、慢读 1013 非目标、running 任务恢复归 SH-008E seeded、轮换默认已决 0（立即失效，2026-12-19；重叠≤24h 可配置，Owner L623）、doc-fix |
| P3 | 记忆网络（SH-013） | **SH-013：E0 设计已冻结（2026-12-20）；E1–E3 已合并并验收；E4 已合并（2026-12-22，PR #32；P0 安全复核签署见 `docs/SH-013-E4-PLAN.md` §16）；E5–E8 已实现，[SH-014 集成验收](docs/reviews/SH-014-MEMORY-INTEGRATION.md) 已接入工程验证，可运行 `pnpm run test:sh014` 复跑。** |
| P4 | 持续激活与联想 | [SH-015 工程验证](docs/reviews/SH-015-ASSOCIATION.md)覆盖三类线索、跨步扩散、自然静息与按人格失效。可离线回放合成图并做[跨会话盲评](docs/reviews/SH-015-H15.md)，另可用 [S1 真实语义](docs/reviews/SH-015-SEMANTIC.md)在本地重排授权片段。[S2 人物与反义](docs/reviews/SH-015-DIRECTION.md)检查短句中的人物方向、否定和事件结果。未启用常驻调度。 |

目录和文档存在**不代表**功能完成。任何"已实现"必须以测试与验收记录为凭。
目前按当时记录交付的是 `packages/contracts`（SH-004）、`packages/persistence` 的 SH-006A–D、
`apps/soul-daemon` 的生命周期装配（SH-007A），以及 `packages/runtime` 的 ID 分配器（SH-008A）
与进程内 Persona 生命周期（SH-008B）。SH-008C 的代码已合并；SH-008D 已完成并通过独立复审与整批验收。SH-008E 的装配代码已实施/合并，整批等待最终独立验收签署。
这些都不等于 P1 认知循环已经在 Daemon 里运行。Daemon 会创建空的 Handler Map Scheduler；没有真实任务 Handler、主观记忆、思维循环、扫描 A/B 或检查点编排。SH-008E 整批仍等待最终独立验收签署；SH-009 整批仍等待最终验收。

## 文档入口

| 文档 | 内容 |
|---|---|
| **[PLAN](docs/PLAN.md)** | **唯一现行主计划**：R01–R12、H01–H18、阶段路线、质量目标、迁移计划、风险 |
| [ADR-001](docs/adr/ADR-001-independent-runtime.md) | 为什么取消插件形态，及锁定技术栈 |
| [OVERVIEW](docs/architecture/OVERVIEW.md) | 三层组件、分层拓扑、身份层级、端口 |
| [TRUST-BOUNDARIES](docs/architecture/TRUST-BOUNDARIES.md) | 三种权威域、四条红线、威胁模型、遗忘的存储约束 |
| [DATA-MODEL](docs/architecture/DATA-MODEL.md) | 表结构、原文旁路禁令、迁移规则 |
| [RUNTIME-LIFECYCLE](docs/architecture/RUNTIME-LIFECYCLE.md) | Daemon / Persona / Thought / Event / Sleep 状态机、刺激流转 |
| [IDENTITY-PROTOCOL](docs/architecture/IDENTITY-PROTOCOL.md) | 六类核心身份（persona / session / thread / run / event / action）的语义、格式、唯一性与生命周期 |
| [MODULES](docs/architecture/MODULES.md) | 模块职责、依赖方向、隔离门槛 |
| [AI-DEVELOPMENT-RULES](docs/architecture/AI-DEVELOPMENT-RULES.md) | 双 AI 协作规范（动手前必读） |
| [LEGACY-BASELINE](docs/migration/LEGACY-BASELINE.md) | 旧插件冻结基线、数据现状、复用分类 |
| [archive/](docs/archive/README.md) | 历史计划文件（**非现行**，仅作追溯） |

## 仓库结构

```text
.
├─ apps/
│  ├─ soul-daemon/            # 生命周期、Runtime 装配、本地 HTTP/WS/Health、Token、adapter 管理/入站。无认知循环
│  ├─ soul-studio/            # 最小 Studio（SH-011）：Connection/Overview/Personas/Events＋v2 客户端；只经 Daemon API
│  └─ soul-cli/               # 最小 adapter send（SH-010 E4）；无 DB/管理 Bearer
├─ packages/
│  ├─ contracts/              # 协议契约包（SH-004，零运行时依赖）
│  ├─ persistence/            # SQLite 持久化，迁移 0001–0017，含密钥账本、遗忘恢复、巩固进度与联想失效标记
│  ├─ adapter-sdk/            # 刺激接入、单人格记忆客户端、出境脱敏、测试替身
│  ├─ attention/              # E5 注意门禁
│  ├─ perception/             # E5 感知门禁
│  ├─ activation/             # E6 纯内存数值扩散
│  ├─ memory-dynamics/        # E7 遗忘、提交后恢复与主观指标结算
│  ├─ memory-graph/           # 记忆图 AEAD/密钥/遗忘原语（SH-013 E3；E4 增补 factual AAD 与域级密钥失效/注入）
│  ├─ factual-record/         # security_mode 切换/闸门/审计编排（SH-013 E4）
│  └─ runtime/                # ID 分配、Persona 生命周期、进程内 Ingress、recoverRuntime、Scheduler。无检查点编排
├─ tools/consumer-check/      # 跨包导入验证：按包名导入 ESM + d.ts
├─ docs/                      # 架构文档（唯一基线）
├─ .github/workflows/ci.yml   # CI：format / lint / typecheck / test / build / consumer
├─ package.json               # workspace 根（turbo / eslint / prettier / tsc / vitest）
├─ pnpm-workspace.yaml        # workspace 成员 + 构建脚本放行
├─ pnpm-lock.yaml             # 唯一 lockfile
├─ turbo.json                 # 任务图与缓存
├─ tsconfig.base.json         # 统一 TS 配置（各包 extends）
└─ vitest.config.ts           # 统一测试入口（projects: packages/*、apps/*）
```

`apps/soul-studio` 已实现最小版本（SH-011，PR #71–#76）：Connection（token sessionStorage）/Overview/Personas（含 create）/Events 元数据＋`soul.ws.v2` 客户端（首帧/校准/live/gap/C6/重连）＋真实 Daemon E2E；F-01R 对齐 wire `scope.terminalItems` actual＋出站 schema 校验；只经 Daemon HTTP/WS，不碰 DB/Archive。`127.0.0.1:18701` 用于一体启动或开发预览，本机启动登录见 CA-OPEN-17。`soul-cli` 已创建最小版本，只提供 `adapter send`（SH-010 E4）。

| 包 | 内容 | 状态 |
|---|---|---|
| [packages/contracts](packages/contracts/README.md) | 协议类型、32 份已注册 JSON Schema（含 v2、记忆与事实闸门）、枚举与标识符格式；双层信封（适配器输入层 / Ingress 归一化层）、零运行时依赖、无 IO、不生成 ID | **已实现（协议层，SH-004）**，含测试与正反 fixtures |
| [packages/persistence](packages/persistence/README.md) | SQLite（WAL、单写入者）、Migration、事务协调器、六表 Repository、字段映射、Runtime checkpoint envelope 存取；其后另有 SH-008P 的分页与条件写原语、SH-008C 所用的会话复用与 P1 信封提交，以及 SH-008D D1 任务状态机 | **SH-006A–D 已完成**。后续提交不另计为 SH-006 验收。E7.R1 增加显式遗忘后的 WAL 检查点恢复，E7C 增加周期进度 |
| [packages/runtime](packages/runtime/README.md) | 六类核心 ID 与辅助 ID（`tsk` / `cnf`）分配；进程内 Persona 生命周期；进程内 P1 Ingress；P1 `recoverRuntime`；进程内 Scheduler。E5 提案提交、E6 读取、E7C 观察窗口。无裸 SQL | **SH-008D 已完成并通过独立复审与整批验收。** 无扫描 A/B、无检查点编排。SH-008E 已把 Persona Recovery / Runtime Recovery / Ingress / Scheduler 装配到 Daemon；Scheduler Handler Map 仍为空 |
| [packages/adapter-sdk](packages/adapter-sdk/README.md) | 刺激、nonce、能力令牌客户端、`./testing` 测试替身 | SH-013 E8 增加主观读取、提案、单条事实检索与出境过滤。授权在 Daemon 执行 |
| [packages/activation](packages/activation/README.md) | 只读数值扩散和预算 | E6 由 Runtime 调用 |
| [packages/memory-dynamics](packages/memory-dynamics/README.md) | 主观记忆遗忘、恢复与巩固 | E7C 需要上层显式开启完整观察窗口 |
| [packages/memory-graph](packages/memory-graph/README.md) | AEAD、内存注入式 KeyProvider（含域级失效/注入）、记忆图读写、一次性明文句柄、词法/向量索引、片段级遗忘原语 | **SH-013 E3 已合并并验收；E4 增补 factual AAD 与 `invalidateDomain`/`injectKey` 已合并** |
| [packages/factual-record](packages/factual-record/README.md) | `security_mode` 读取/切换编排、complete record 告知、服务级写入、读取闸门、元数据审计、空 KeyProvider 工厂 | **SH-013 E4 已合并（P0 签署见 `docs/SH-013-E4-PLAN.md` §16）**；模式②的生产持久供钥仍待完成 |
| [apps/soul-studio](apps/soul-studio/README.md) | Connection（token sessionStorage）/Overview/Personas（含 create）/Events 元数据＋v2 客户端（首帧/Snapshot 校准/live/gap/C6/重连）＋真实 Daemon E2E | **已实现并验收（SH-011；E1（含 E2）/E3/E4/E5a/E5b＋F-01R（wire scope.terminalItems actual＋出站 schema 校验），PR #71–#76；各批独立审查 PASS；Owner 2026-12-14 PASS；保留项见验收记录）**；API-only、不碰 DB/Archive、本机启动登录见 CA-OPEN-17，无 Cookie |
| [apps/soul-daemon](apps/soul-daemon/README.md) | 配置、结构化日志、数据目录、单实例锁、SQLite/Migration、Persona/Runtime Recovery、Ingress、空 Handler Scheduler、本地 HTTP/WebSocket/Health、Token 文件、Persona 管理、通知 Dispatcher/Retention/Operations/Projection、WS v2 服务端、adapter 管理/入站、事实闸门、安全模式、提案、记忆读取、显式遗忘与后台恢复 | **SH-007A 生命周期完成；SH-008E 装配已实施/合并，整批等待最终独立验收签署；SH-009 E1–E4、E5.P0、E5A 已通过独立复审，整批未验收。WS v2 服务端 E1–E7 已实现并验收（2026-12-10 PASS）。SH-010 已实现并验收（E1–E6 PR #58–#65，F-01 PR #68；Owner 2026-12-11 PASS）；CA-OPEN-16 CLOSED（2026-12-14）。SH-013 E4 已合并（PR #32；P0 签署见方案稿 §16）。** Scheduler 不派发任务；刺激、记忆读取、编码提案与事实闸门使用适配器凭证，显式遗忘使用管理凭证；无认知循环 |
| [apps/soul-cli](apps/soul-cli/README.md) | 最小 `adapter send`：文件/stdin 输入、capability env/文件、SDK send | **已实现（SH-010 E4）**；不读 DB、不读管理 Bearer、capability 不进 argv |

## 旧系统

原 `dsh-soul-core` 插件已冻结：

- 仓库：`F:\6\dsh-agent-dfy\dsh-soul-core`
- tag：`legacy-plugin-frozen-2026-11-15`（指向 `9275c39`）
- 定位：迁移对照基准 + 未来的 DSH Adapter 源。**不再接受认知引擎开发。**

## 技术栈（锁定）

Node.js 24 LTS（`>=24.15.0 <25`）· TypeScript(strict) · pnpm · Turborepo · Fastify · WebSocket ·
SQLite（`node:sqlite`，WAL，单写入者）· JSON Schema · Vitest · React + Vite + Tailwind + shadcn/ui + Zustand

**版本锁定**：开发环境 Node **24.21.0**（`.nvmrc`，已完整跑通全仓检查）；包管理器 pnpm **11.7.0**
（根 `package.json` 的 `packageManager`，Corepack 读取）。改这两项需要 ADR。

无 ORM。细节与变更流程见 [AI-DEVELOPMENT-RULES](docs/architecture/AI-DEVELOPMENT-RULES.md) §3。

## 开发命令

```bash
pnpm install --frozen-lockfile   # 安装（唯一 lockfile 在根）
pnpm run format:check            # Prettier 检查（代码；docs/ 与 fixtures 不参与）
pnpm run lint                    # ESLint（flat config，ts + js）
pnpm run typecheck               # turbo typecheck + 跨包 consumer 类型检查
pnpm test                        # Vitest（根配置 projects: packages/*、apps/*）
pnpm run build                   # turbo build
pnpm run check:consumer          # 按包名导入 ESM + d.ts 的实际验证
```

运行 `pnpm run test:sh015` 验证连续联想和按需语义读取。测试使用临时 Daemon，需要本机 18700 空闲。普通启动、常规测试和 CI 不需要模型。复测中文换说法或使用本地试问工具时，请按[语义联想说明](docs/reviews/SH-015-SEMANTIC.md)单独配置可信的编码器。已经生成的 [S2 对照报告](docs/reviews/SH-015-DIRECTION.md)可直接离线查看。

运行 `pnpm run replay:sh015 ./harbor.html` 后用浏览器打开新生成的文件。它使用独立临时数据库中的合成数据，无需启动 Daemon、登录 Studio 或提供令牌。文件已存在时请用另一个文件名。

运行 `pnpm run review:sh015 ./review.html` 生成[跨会话联想盲评](docs/reviews/SH-015-H15.md)。直接打开文件即可独立评阅 12 道合成题。答完并揭晓后可自愿导出评分，使用 `pnpm run tally:sh015 ./first.json ./second.json` 在本地汇总。真人质量结论仍待独立验证。

用 `pnpm run review:sh015 --emotion ./emotion.html` 生成另一套 12 题，专门对照仅用情绪与同时考虑事件的联想。两套评分分开汇总。运行时需由调用方明确提供属于同一事件的语义和情绪，见[同一事件的情绪](docs/reviews/SH-015-ASSOCIATION.md#同一事件的情绪)。

`pnpm run check` 串联格式、静态检查、测试、构建和跨包检查。GitHub CI 另跑 Studio 端到端测试及 SH-015 离线浏览器验证。配置见
[.github/workflows/ci.yml](.github/workflows/ci.yml)（GitHub Actions 形态）与
[.workflow/pipeline-ci.yml](.workflow/pipeline-ci.yml)（Gitee Go 流水线，为 PR 合并门禁上报状态；
全量测试以 `--maxWorkers=1 --testTimeout=20000` 串行执行，与本仓验证口径一致）。

## 已知限制（必须随发布一起声明）

1. **P1 不具备物理隔离。** 阶段一只有一个 SQLite 文件，三域数据同库同进程，安全边界仅靠接口与代码约束。
   Archive / Action Gateway / Dream Sandbox 需达到各自门槛才启用，未达门槛前不对外声称存在
   （见 [PLAN](docs/PLAN.md) §6.2）。
2. **管理员保留的离线明文副本无法由软件消灭。** 真实遗忘只能保证本系统控制范围内的内容不可恢复
   （含库、派生索引、缓存、思维快照、检查点、备份密文）。备份策略与"诊断日志禁明文"属部署要求。
3. **主观内容不建常驻明文全文索引。** 词法检索临时构建内存索引，用完释放，见 [P3 §3.4](docs/P3-MEMORY-PLAN.md)。
4. **模型仍可能自行推断出"这是梦"。** 梦境设计保证信息隔离与可观察行为，不宣称百分百消除内部推断。
5. **失败不可见时不允许声称成功。** 没有 `ActionReceipt` 就等于没发生。
6. 首期单机单人格为主；多人格并发隔离有测试要求，但非首期目标。
7. Node 24 与历史计划书中的 26.x 不一致，以本仓库锁定为准。
8. **去重只保证"同一条事件"，不保证"同一段正文"。** 只有 `required` 且已归档时才能发现同键异内容
   （`archive.compare` → 409）；`excluded` 与 P1 下**无法发现差异**，重复投递的正文可能被丢弃
   （见 [IDENTITY-PROTOCOL](docs/architecture/IDENTITY-PROTOCOL.md) §4.5.1）。
9. **P1 不保存历史 run。** `tasks.run_id` 只保留当前尝试；放弃的尝试不恢复，复盘靠结构化日志里的 `runId`。
   独立 `runs` 表留到后续阶段（IDENTITY-PROTOCOL OPEN-1，2026-11-20 已决定）。
10. **外部适配器负责最小出境。** [SDK](packages/adapter-sdk/README.md) 提供受限文本选取和确定性脱敏。规则可能漏识别自然语言身份线索或编码内容。当前不内置模型供应商，不提供供应商数据留存保证。部署方未核实服务条款、授权与密钥保管前请保持本地处理。
11. **生产遗忘保证仍有限制。** 在临时库验证的范围见 [E7.R1](docs/SH-013-E7-R1-ACCEPTANCE.md)。真实存量库状态为 [NOT_VERIFIED](docs/SH-013-E7-R1-B2-P0-AUDIT.md)。不保证已交付给外部接收方的副本可撤回。

## 许可

见 [LICENSE](LICENSE)（SPDX: `LGPL-3.0-only`）。
