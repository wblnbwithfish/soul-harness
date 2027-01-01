# MODULES — 模块边界与依赖规则

- **地位**：模块职责与依赖方向的唯一权威描述。新增跨模块依赖前必须先改本文件。
- **状态**：`contracts`（协议层，SH-004）、`persistence` 的 SH-006A–D 与 `apps/soul-daemon` 的生命周期装配（SH-007A）已实现。`runtime` 包内已有 ID 分配（SH-008A）、进程内 Persona 生命周期（SH-008B）、进程内 P1 Ingress（SH-008C）、P1 `recoverRuntime`（SH-008D D2）和 Scheduler（SH-008D D3）。SH-008D 已完成并通过独立复审与整批验收（D4 `8c10f39`，D4.R1 `4f290e8`）。SH-008E 的 E1–E5、AUDIT-001、E6 已将四者接入 Daemon，整批仍等待最终独立验收签署。SH-009 E1–E4、E5.P0、E5A 已实现本地 HTTP/WebSocket/Health 与 Token，E5B 文档同步已提交，等待独立复审，整批尚未验收。CA-OPEN-01 P2 的 E1–E6b 内部通知基础设施（Outbox 类记录、Dispatcher、Subscriber/cursor、retention、DLQ、resync、G1、projection 边界、Daemon 装配、容量告警）已实现并通过独立审查 PASS，Owner 整批验收已签署 PASS（2026-12-05）。WS v2 **服务端**（E1–E7）已实现，各批独立审查 PASS：v2 协商、Event Snapshot、外部 Push、真实外部 consumer、管理 HTTP API 与按连接订阅注册均已有服务端实现；Owner 整批验收已签署（2026-12-10，PASS）；**CA-OPEN-15 CLOSED（2026-12-14，Owner 委托；真实客户端 E2E 与 SH-011 验收为主证据）**。**P2 集成验收已签署（2026-12-18，PASS；保留项：C6/unavailable 限制、慢读 1013 非目标、running 任务恢复归 SH-008E seeded、轮换默认已决 0（立即失效，2026-12-19；重叠≤24h 可配置，Owner L623）、doc-fix）**；P3 仍 DRAFT/未启动；SH-011 Studio 已实现并验收（各批独立审查 PASS；2026-12-14 PASS；E2 并入 E1）。SH-010 Adapter SDK / 事件接入 E1–E6 已实现（PR #58–#65）＋F-01（PR #68）；各批独立审查 PASS，Owner 整批验收已签署（2026-12-11，PASS；保留项＝既有 ingress flake 已由 PR #66 缓解）；**CA-OPEN-16 CLOSED（2026-12-14，Owner 委托；SH-010＋F-01＋SH-011 证据链）**。扫描 A/B、检查点装载/写出、真实任务 Handler 未实现。全部 L2 认知包 **未实现**；Studio 已实现最小版本并验收（SH-011，2026-12-14 PASS；F-01R wire scope.terminalItems actual＋出站 schema 校验）；`soul-cli` 已实现最小 adapter send。验收记录见 `docs/reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md` 与 `docs/reviews/CA-OPEN-16-SH010-ACCEPTANCE.md`。本文件仍是施工图：某一行标为已实现，只表示该批已交付的基础设施，不表示本行目标职责已经全部完成。
- **原则**：不为目录完整而创建空类。模块目录先有 `README.md` 说明职责与当前状态，代码在对应阶段再写。

---

## 1. 依赖方向

```
        ┌──────────────────────────────────────────────┐
        │                 apps/                        │
        │  soul-daemon   soul-studio   soul-cli        │
        └───────┬──────────────┬───────────────────────┘
                │              │  只能通过 HTTP/WS 访问
                ▼              ▼
        ┌──────────────────────────────────────────────┐
        │              packages/（内核）                │
        │                                              │
        │   L3 编排：runtime                           │
        │   L2 认知：attention perception memory-graph  │
        │            activation cognition               │
        │            memory-dynamics sleep-dream        │
        │            personality models                 │
        │   L1 基建：persistence                       │
        │   L0 契约：contracts                         │
        └──────────────────────────────────────────────┘
                ▲                          ▲
                │                          │
        adapter-sdk（给外部用，不反向依赖内核）
        action-gateway / archive-writer（独立进程，独立权限域）
```

规则：

1. **只能向下依赖。** 同层之间需显式在 §3 声明，未声明即禁止。
2. 所有模块只允许 `import` `contracts` 与下文明确列出的模块。
3. **禁止**通过相对路径读别的模块的数据库、文件或内部符号。跨模块只能走公开接口。
4. **禁止**任何模块 `import` `@deepseek-ai/*`（见 ADR-001）。
5. 循环依赖视为架构错误，必须重新划分职责而不是加中间层糊过去。

## 2. 全模块总表

| 包 | 负责 | 不负责 | 状态 |
|---|---|---|---|
| `contracts` | 协议类型、JSON Schema（**含 Stimulus 信封与 `requestNonce` 校验规则**）、**身份 ID 格式与生成契约**（`IDENTITY-PROTOCOL.md`）、版本与能力常量 | 运行时逻辑、IO、状态、**数据库列映射**、注册表查询、**不实际分配 ID** | **已实现（协议层）**，测试见 `packages/contracts/test/` |
| `persistence` | SQLite 连接、单写入协调器、事务、migration、检查点、密钥指针、**camelCase↔snake_case 映射** | 业务语义；不判断"该不该记" | **SH-006A–D 已完成**：连接、WAL 打开、单写入事务、migration、六表 Repository、字段映射、Runtime checkpoint envelope 存取。密钥指针未交付。无显式 `PRAGMA wal_checkpoint`，不重建 Runtime。其后已合并的代码：SH-008P 键集分页与条件写、SH-008C 会话复用与 P1 信封提交、SH-008D D1 任务条件状态机（D1.R1 已通过独立复审；SH-008D 整批已验收，`4f290e8`） |
| `runtime` | Persona 生命周期、事件总线、任务队列、状态恢复（**pending 归档恢复 + failed 缓冲清理两类扫描**）、提案验证与提交、版本/epoch 控制、**归档决策与冲突审计记录写入**、**六类身份 ID 的分配**（见 `IDENTITY-PROTOCOL.md`）、**入站去重与去重命中后的正文核对**（`compare` 的**唯一**调用方） | 语义解释；不生成回答；**不读 Archive**、不持有 Archive 密钥；不接受外部指定的内部 ID；不负责 Daemon 生命周期装配 | **包内部分有代码**：SH-008A ID 分配；SH-008B 进程内 Persona 生命周期（含崩溃归一函数）；SH-008C 进程内去重（不调用 `compare`，`bodyVerified` 恒为 false）；SH-008D D2 `recoverRuntime`（P1 任务与活跃事件收敛，不是扫描 A/B，不是检查点）；SH-008D D3 Scheduler（`createScheduler`：领取、派发、并发、轮转、失败重试、定时唤醒、`stop` 收口）。SH-008D 整批已验收（`4f290e8`）。SH-008E E1–E5、AUDIT-001、E6 已把 Persona Recovery、Runtime Recovery、Ingress 和 Scheduler 接入 Daemon，整批等待最终独立验收签署。经 persistence 仓储，无裸 SQL。测试见 `packages/runtime/test/`。扫描 A/B、检查点编排、`compare` 调用仍未实现 |
| `personality` | 自我叙事、情绪、关系多维表征、特质缓变 | 不写记忆正文；不授权现实动作 | 未实现 |
| `attention` | 前注意过滤、优先级、唤醒分级、注意结果（ignored/queued/aware） | 不理解内容；不生成回应 | 未实现 |
| `perception` | 感知规范化、选择性编码判定、短暂缓冲（TTL） | 不长期保存原文；不建立关联 | 未实现 |
| `memory-graph` | 节点/边/片段、聚类、FTS 与向量索引抽象、来源分组 | 不决定是否编码；不做遗忘决策 | 未实现 |
| `activation` | 稀疏子图激活迭代、回返抑制、Hub 抑制、随机探索、传播预算 | 不生成回答，不写权威库 | E6 单步激活、[SH-015 独立连续会话](../reviews/SH-015-ASSOCIATION.md)已接入工程验证 |
| `cognition` | **外部认知适配器职责（非 Daemon 内核实现）**：ThoughtProcess、inner/external 通道、意识渲染（ActivatedMemorySet → 有限视角）；内核保留 `activation` 数值引擎 | 不做外部动作；不直连 Archive | 未实现（外部适配器；P3/P5 设计） |
| `memory-dynamics` | 巩固、重构、来源演化、衰退、真实遗忘事务 | 不授权动作；不读 Archive | 未实现 |
| `sleep-dream` | 睡眠功能周期调度、Dream Sandbox、场景生成与体验者隔离、醒后切换 | 无真实工具/网络/文件权限；**不得仅靠 Worker Thread 隔离** | 未实现 |
| `models` | **外部认知适配器职责（非 Daemon 内核实现）**：多供应商路由、质量分层、用量与失败记录、结构化提案解析 | 不校验业务权限；不直接写库 | 未实现（外部适配器） |
| `action-gateway` | 现实权限校验、幂等、执行、回执、撤销。**独立进程**，达门槛才启用 | 不解释意图；不持有主观记忆 | 未实现 |
| `factual-record` | **完整事实记录＋读取闸门（模式②）**：AEAD 密文、按人格内容密钥指针、模式校验、访问审计（日志无明文） | 不读 Sealed Archive；不承载主观记忆/认知/动作；不替代 Archive；模式①不启用 | **未实现（P3 设计；§7 门槛前不启用）** |
| `archive-writer` | 原始记录**加密**落盘（AEAD 独立密钥、HMAC 指纹密钥另置）、密文完整性校验、`expires_at` 有限期保留、按 `eventId` 幂等（**同 ID 重试不得二次 append**）、同 ID 异内容**拒绝覆盖并报冲突**；对外三个接口：**`append`（写）**、**`status`（只回 eventId/state/ref）**、**`compare`（只回 match/conflict/not_found，不回内容；仅 Ingress 去重路径可调，且不解密）**。**唯一写入者 + 独立进程 + 独立权限**，达门槛才启用 | **不向 Brain 提供任何读取接口或密钥**；`status` / `compare` 均不返回原文/密文/指纹/长度；不解释内容；不参与主观记忆 | 未实现 |
| `adapter-sdk` | 适配器协议、可信信封（**含 `requestNonce` 格式约束**）、stimulus 校验、nonce、capability client、`./testing` mock；测试用内存 Registry 替身 | 不含具体平台实现；不持有生产 Registry 或状态；不做 Daemon 授权 | **已实现（SH-010 E1/E5，最小版本）**；主 index 不导出 testing |

> `cognition`/`models` 是外部认知适配器职责，不是 Daemon 内核实现；适配器仅经 HTTP/WS＋`contracts`/`adapter-sdk`，不 import 公开 L2 包、不共享 SQLite。`activation` 数值引擎保留内核（A2a/F-1）。

## 3. 每个模块的允许依赖

| 包 | 允许依赖 | 对外暴露 |
|---|---|---|
| `contracts` | — | 类型、Schema、常量 |
| `persistence` | contracts | `openStore` / `withWrite` / `migrate` / `checkpoint` / 字段映射 |
| `runtime` | contracts, persistence, attention, perception, memory-graph, activation, memory-dynamics, sleep-dream, personality；cognition（HTTP/WS 契约）、models（HTTP/WS 契约） | Persona 与 Task 接口、提案提交入口 |
| `personality` | contracts, persistence | 情绪/关系/自叙事的读写接口 |
| `attention` | contracts | 信封评估 → 注意判定 |
| `perception` | contracts | 规范化、编码判定、TTL 缓冲 |
| `memory-graph` | contracts, persistence | 节点/边 CRUD、查询、索引维护；主观记忆 AEAD、KeyProvider（含按 persona 域失效与内存注入）、一次性明文（EphemeralText） |
| `factual-record` | contracts, persistence, memory-graph | 模式②完整事实写入/读取闸门（模式①拒绝）；复用 memory-graph 的 AEAD/KeyProvider/EphemeralText，采用独立 factual AAD 规范串 |
| `activation` | contracts, memory-graph | `stepActivation` 返回单次活跃集，`createAssociationSession().step` 在同一快照上推进一帧 |
| `cognition` | contracts；activation / memory-graph / models / factual-record（均经 HTTP/WS 契约，不直接 import） | 外部认知适配器接口；模式②经 `factual-record` 闸门读取完整事实 |
| `memory-dynamics` | contracts, persistence, memory-graph | 巩固/重构/遗忘事务 |
| `sleep-dream` | contracts, persistence, memory-graph；models（经 HTTP/WS 契约） | 睡眠周期、梦境会话 |
| `models` | contracts | `propose(kind, input)` → 校验前的原始提案 |
| `action-gateway` | contracts | `request` / `receipt` / `revoke`（独立进程） |
| `archive-writer` | contracts, persistence | `append` / `status` / `compare`（**无 `read`**；`status` 只回三字段、`compare` 只回判定） |
| `adapter-sdk` | contracts | 适配器接口定义与校验工具，含 S1 按需语义评分回调。具体模型在受信任的外部本地适配器中运行 |

**注**：`runtime` 允许依赖很多模块，但**它不被任何模块依赖**（除 apps）。这保证编排逻辑只有一处。

**E4 核准的同层显式依赖**：`factual-record` → `memory-graph` 仅用于复用 AEAD/KeyProvider/一次性明文实现；两域仍严格隔离：主观域使用 `soul.memory.aead.v1` AAD，完整事实域使用 `soul.factual.aead.v1\nfactual\n<personaId>\nfactual_record\n<recordId>\ncontent_enc`；不得跨域取用密钥指针（`subjective:` / `factual:`）。

> **外部认知适配器/能力 scope（P3 文档设计，代码留 E1）**：`cognition`/`models` 不是 Daemon 内核；适配器仅经 HTTP/WS＋contracts/adapter-sdk，不 import 公开 L2 包、不共享 SQLite。新 scope `memory:read` / `memory:propose` / `factual:gate` 由 contracts 定义、由 `adapter_registry.scopes_json` 承载，签发绑定 `personaId`；闸门二次校验 `security_mode`。`activation` 数值引擎保留内核（A2a/A2c）。

## 4. 应用层

| 应用 | 职责 | 约束 |
|---|---|---|
| `soul-daemon` | 生命周承载、bootstrap、supervisor、HTTP/WS、健康检查 | 只做装配与传输，业务逻辑必须下沉到 packages |
| `soul-studio` | Web UI；当前已实现最小版本（Connection / Overview / Personas / Events；Runtime / Settings 延后） | **只**经 Daemon HTTP/WS v2；不碰数据库文件；一体启动时经一次性交接获得临时会话（CA-OPEN-17），无 Cookie |
| `soul-cli` | 最小 `adapter send`：文件/stdin stimulus、capability env/文件、SDK send | 不读 DB、不读管理 Bearer、capability 不进 argv；错误不泄内容 |

**当前代码（不改写上表的目标职责）**：

- `apps/soul-daemon`（SH-007A）已实现配置、结构化日志、数据目录探测、单实例锁、API Token、打开 SQLite、Migration、Schema 校验、启停状态机与资源逆序释放。进程可以进入 `RUNNING`；SH-008E 已装配 Persona 恢复、Runtime 恢复、Event Bus、Scheduler，SH-008E 整批等待最终独立验收签署。SH-010 的 Adapter Registry、管理路由与 `POST /v1/stimuli` 已实现并验收；RUNNING 的 `eventIngress=available_adapter_http`，非 RUNNING 不可用。
- SH-009 E1–E4、E5.P0、E5A 已实现本地 HTTP/WebSocket/Health、Bearer Token 与 Persona 管理接口；E5B 文档同步已提交，等待独立复审，整批尚未验收。管理 API 是管理与状态查询接口，不属于 Adapter SDK；外部 Stimulus 入站是另走的 `POST /v1/stimuli`，使用 per-adapter capability，不是管理 Bearer，也不是匿名开放。Scheduler Handler Map 为空，不派发任务；认知循环没有运行。
- `CHECKPOINTING` 跳过的是 Runtime checkpoint（`runtime_state.checkpoint_json`），不是 SQLite WAL checkpoint。关闭数据库没有显式 `PRAGMA wal_checkpoint`；`DatabaseSync.close()` 可能触发 SQLite 默认自动 checkpoint。
- SH-007B 不是下一代码批次，也不单独实施代码。它依赖 SH-008 与 SH-009 的批次验收完成之后，再验收 Daemon 的启动、就绪、关闭、资源释放与失败处理。细项通过标准不在此预先规定。
- `apps/soul-studio` 已实现最小版本（SH-011，E1（含 E2）/E3/E4/E5a/E5b＋F-01R，PR #71–#76，Owner 2026-12-14 PASS）：Connection/Overview/Personas（含 create）/Events 元数据＋v2 客户端（首帧/校准/live/gap/C6/重连）＋真实 Daemon E2E；API-only，不碰 DB/Archive，本机启动登录见 CA-OPEN-17。上表 Runtime/Settings 仍为后续目标。`soul-cli` 已实现最小 `adapter send`（SH-010 E4）。

## 5. 端口与传输

| 通道 | 地址 | 用途 |
|---|---|---|
| Daemon HTTP | `127.0.0.1:18700` | 命令与查询 |
| Daemon WS | `127.0.0.1:18700` | v1：首帧鉴权的状态快照 pull；v2 服务端：Snapshot + Push + Pull（已实现；Owner 整批验收 2026-12-10 PASS） |
| Studio | `127.0.0.1:18701` | 本机一体启动或开发预览，二者互斥 |

全部只监听 loopback。当前 Daemon HTTP/WS 固定在 `127.0.0.1:18700`，管理路由使用 Bearer Token，Health live/ready 匿名，Host/Origin 精确 allowlist；WS 使用首帧认证。

- **v1（保留）**：`soul.ws.v1`，status-only Snapshot/Pull；不包含 Event Push，也不含 Event Snapshot。
- **v2 服务端（已实现并验收）**：`soul.ws.v2`，Hybrid = 权威初始 Snapshot + 已提交 Event 状态 Push + Pull。v2 的 Push 消费 ADR-002 定义的内部 Event 状态通知，不直接耦合 Persistence 写事务；外部 Push 仅连接期间 best effort，断线重连后重新取得 Snapshot。E1–E7 服务端已合并，各批独立审查 PASS；Owner 整批验收已签署（2026-12-10，PASS）；**CA-OPEN-15 CLOSED（2026-12-14，Owner 委托；真实客户端 E2E 证据见 SH-011 验收记录）**。
- **内部通知（CA-OPEN-01 P2 E1–E6b）**：Outbox 类记录、Dispatcher、Subscriber/cursor、retention、DLQ、resync、G1、projection 边界与容量告警已合并；独立审查 PASS，Owner 整批验收已签署 PASS（2026-12-05）。
- **P2 集成验收已签署（2026-12-18，PASS）**；保留项：C6/unavailable 限制、慢读 1013 非目标、running 任务恢复归 SH-008E seeded、轮换默认已决 0（立即失效，2026-12-19；重叠≤24h 可配置，Owner L623）、doc-fix；P3 仍 DRAFT/未启动；SH-011 Studio 已实现并验收（2026-12-14 PASS；真实 v2 客户端已实现）；**CA-OPEN-15 / CA-OPEN-16 CLOSED（2026-12-14，Owner 委托）**。

外部 Stimulus 入站是 loopback `POST /v1/stimuli`：**per-adapter capability** 鉴权，Registry 是 `adapterId` / `source` / `personaId` scope 的唯一授权源；管理与 Adapter capability 完全隔离，不匿名开放。没有 Token bootstrap、URL query Token 或 Cookie Token。未来可换 Windows 命名管道 / Unix socket，但**语义不变**。

### SH-015 S1 语义联想

[按需语义读取](../reviews/SH-015-SEMANTIC.md)沿用单人格 `memory:read`。适配器两次调用回环 `POST /v1/memory/associate`，在本地为第一步取得的有限片段打分。Daemon 每次检验授权，第二步按同一窗口重新取数，核对顺序、状态和分数。`activation` 只处理数值，`runtime` 负责只读编排和失效。新路径不读取 Archive 或完整事实，不修改 E6 种子策略，不持有模型文件或模型凭证。

示例编码器和合成验收工具位于 `tools/association-semantic`。编码器不依赖内核包。只有测试夹具负责启动隔离的 Daemon、提供临时密钥和构造合成记忆。普通工作区安装与启动不装载推理依赖。长期推理调度、模型网关与自动出境不在本次范围。

## 6. 模块 README 要求

每个模块目录必须有 `README.md`，至少写清：

1. 这个模块负责什么、**不负责什么**。
2. 允许依赖谁、被谁依赖。
3. 对外接口签名（可为草案）。
4. 当前状态：未实现 / 设计中 / 部分实现 / 已实现（附测试路径）。
5. 已知限制。

**状态为"已实现"必须有对应测试与验收记录**，否则一律写"设计中"。

## 7. 隔离门槛与模块启用顺序

P1 只有单库单进程，**不具备物理隔离**（见 `TRUST-BOUNDARIES.md` §5.1）。因此以下模块
虽然定义了接口，但**在门槛达成前不得启用**：

| 模块 | 门槛 | 未达门槛时 |
|---|---|---|
| `archive-writer` | 独立 db 文件 + 独立进程 + Brain 无读权限与无密钥 + 加密存储 + 按 `eventId` 幂等 + 受限 IPC（`append` / `status` / `compare`） + 有限期保留分类 + 句柄审计 | **仍允许接收事件**（P1 决议）：正文随感知缓冲 TTL 删除，`disposition` 为 NULL、`archive_state='none'`、`archive_ref` 为 NULL，**不承诺审计能力** |
| `action-gateway` | 独立进程 + 独立令牌 + 幂等持久化 + 回执校验 + 重复执行=0 测试 | 不执行任何真实外部动作 |
| `sleep-dream`（梦境部分） | **独立进程**（非 Worker）+ 无网络/无文件写/无工具令牌 + 逃逸测试 | 梦境不启用；睡眠的记忆巩固可先做（不涉及执行权限） |
| `factual-record`（完整事实） | P3 设计冻结 + 模式②显式启用 + 读取闸门 / AEAD 按人格密钥 / 访问审计 + P0 安全复核 | 不启用；模式①不存在完整事实库；P3 未实现 |

**Worker Thread 只用于非安全目的的数值计算**（激活传播等），不可作为任何安全边界。

对应阶段：`factual-record` 属 P3；Archive 与 Action Gateway 属 P8；梦境属 P7。在此之前，`runtime` 只装配 mock/空实现，且**不得**对外声称这些能力存在。
