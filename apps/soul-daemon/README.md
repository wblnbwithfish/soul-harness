# soul-daemon

Soul Harness 本地常驻守护进程：运行生命周期装配、SQLite 迁移与本地 HTTP/WebSocket 管理接口。

## 状态

**半成品（half-baked）**：P2 已验收，P3 未实现。仅供预览，不保证稳定性。

已知限制：`dist/main.js` 暂无 shebang，POSIX 环境直接作为 bin 执行可能失败；可先用 `node` 启动，后续版本补齐。

## 安装

```bash
npm install soul-daemon@half-baked
```

## 用法

```bash
SOUL_DATA_DIR=./soul-data \
SOUL_TASK_MAX_ATTEMPTS=3 \
SOUL_TASK_RETRY_BACKOFF_MS=1000 \
npx soul-daemon
```

## 许可

LGPL-3.0-only

## 仓库

https://gitee.com/wblnn/soul_-harness_2.0

---

- **地位**：应用层。只做装配、生命周期与本地管理传输，业务逻辑在 `packages/`（[MODULES](../../docs/architecture/MODULES.md) §4）。
- **状态**：已装配配置、结构化日志、数据目录、单实例锁、API Token、SQLite、Migration（0001–0017）、Schema 校验、Persona 归一、`recoverRuntime`、进程内 Ingress、Scheduler，以及本地 HTTP / WebSocket / Health。**SH-013 E5（编码提交器，提交器侧）已落地**：Scheduler Handler Map 注册 1 个 `stimulus.encode` 处理器（`handlerKinds=1`、`dispatchesTasks=true`、`taskDispatch=available_stimulus_encode`）；Ingress 接受后由 `attention`/`perception` 最小门禁写 `attention_outcome` 并排入 `stimulus.encode`；新增 `POST /v1/memory/propose`（capability `memory:propose`、单 persona 绑定、独立 per-capability 限流；contracts 固定错误面）；`ingressBufferTtlMs` 默认值对齐 60s（S7）。**SH-013 E6（activation 数值引擎＋只读主观召回 API）已落地**：新增 `POST /v1/memory/read`（capability `memory:read`、单 persona 绑定、独立 per-capability 限流、contracts 固定错误面、`Cache-Control: no-store`）；Daemon 使用同一注入式 `KeyProvider` 装配 `memory-graph` 与只读 read service；`seedMode` 默认 `explicit`（仅显式 `seedNodeIds`，无有效种子为空活跃集；旧请求兼容），适配器显式选 `seedMode:'baseline'` 时才用内核确定性基线种子；做单次激活并一次性解密活跃片段；不写权威库、无新 migration；向量索引为 `memory-graph` 进程内易失能力，不参与该 HTTP 读路径。**这不表示认知循环、记忆功能或遗忘已完成**；仅"编码提交器（提交器侧）已落地"和"activation 数值引擎＋只读主观召回 API 已落地"。**E4（已合并；P0 安全复核签署见 `docs/SH-013-E4-PLAN.md` §16）**新增：注入式 `KeyProvider`（装配默认使用 `factual-record` 的 `createEmptyKeyProvider()`，失败关闭；不读文件/env）、`POST /v1/factual/gate`（capability 鉴权、单 persona 绑定、独立 per-capability 限流、contracts 固定错误）、`GET/POST /v1/personas/:personaId/security-mode`（管理 Bearer）与 `PersonaView.securityMode`。生产密钥文件/包裹/轮换未交付（E7/Daemon）。
- **上位文档**：[RUNTIME-LIFECYCLE](../../docs/architecture/RUNTIME-LIFECYCLE.md) §2/§3/§10、[PLAN](../../docs/PLAN.md) §6/§7、[MODULES](../../docs/architecture/MODULES.md) §1/§4、[TRUST-BOUNDARIES](../../docs/architecture/TRUST-BOUNDARIES.md) §5.1。

## 1. 职责与非职责

| 负责 | 不负责 |
|---|---|
| 读取并校验配置（缺项即失败） | 解释配置之外的业务语义 |
| 结构化日志（禁正文/令牌/路径） | 采集遥测或上传 |
| 数据目录、单实例锁、API Token 文件 | 自动回退临时目录、自动 chmod 或迁移目录 |
| 打开 SQLite、Migration、Schema 校验 | 直接写表（必须经 `@soul-harness/persistence`） |
| Persona 归一 + `recoverRuntime` | 自动 start Persona、生成主观记忆或执行扫描 A/B |
| 创建无传输层 Ingress、空 Handler Scheduler、本地 API | 受理外部 Stimulus、派发任务、执行认知循环 |
| 按固定顺序关闭；失败不报成干净成功 | 有界关闭、Handler 取消、Runtime checkpoint |

**本进程不伪造未实现的能力。** 进入 `RUNNING` 后，实际能力面是：

- Persona 生命周期：`assembled`，不自动启动；
- Runtime Recovery：`assembled`；
- Event Bus：`assembled_no_transport`；
- Ingress：`available_adapter_http`（`POST /v1/stimuli` 经适配器能力鉴权）；
- Scheduler：`running`，Handler Map 含 1 个 `stimulus.encode`；
- `taskDispatch=available_stimulus_encode`；
- HTTP / WebSocket / Health：running；
- 认知循环：未实现。

「数据库已打开」「Scheduler 在跑」「HTTP 已监听」都不等于「可以派发任务」或「认知循环已运行」。

## 2. 启动与关闭

**升级提示**　`MIGRATING` 会自动应用 [0017](../../packages/persistence/migrations/0017_memory_graph_revisions.sql)，为联想快照建立按人格的失效标记。即使没有调用联想入口也会升级。已升级的库须继续使用包含 0017 的程序。参见[升级与回退](../../docs/reviews/SH-015-ASSOCIATION.md#影响与回退)。

### 2.1 启动顺序

```text
BOOTING → MIGRATING → RECOVERING → READY → RUNNING
```

实际顺序（源码与已验收测试）：

1. 配置校验、日志、数据目录检查；
2. 获取数据目录单实例锁；
3. 加载或首次创建 `<SOUL_DATA_DIR>/api.token`；
4. 打开 SQLite；
5. Migration + Schema 校验；
6. Persona 归一（`runPersonaRecovery`）；
7. `recoverRuntime`；
8. 创建进程内 Ingress（`onAccepted` 接 `perception`，`onSessionClosed` 接会话清理）；
9. 创建并启动注册了 `stimulus.encode` Handler 的 Scheduler；
10. 创建 API facade、组装 HTTP/WebSocket 服务器并 `listen`；
11. Health 随同一 API 服务器可用；
12. 进入 `RUNNING`。

失败即停止装配。Recovery incomplete、Ingress/Scheduler/API 启动失败都不会被报告成 `RUNNING`。Token 创建失败发生在 SQLite 打开之前。

#### E7.R1-C.5 遗忘任务恢复

Daemon 在 READY 装配密钥账本和遗忘后处理两个 worker。进入 RUNNING 后用一次性定时器异步启动首轮对账。`start()` 和 `/v1/health/ready` 均不等待积压任务排空。启动时的 Persona 归一与 Runtime 恢复仍须先完成。

每轮先按账本领取精确指针，处理内容密钥和孤儿密钥，再独立处理 aftercare。K-A 仅配置事务外的 WAL TRUNCATE，没有域级销毁或空的派生索引回调。即时遗忘和后台续跑共用领取条件、租约、代次校验与持久退避。后台只重试已提交的任务，不会再执行遗忘事务或递增 epoch。

- 每轮最多处理 32 个密钥和 1 条 aftercare 任务。正常轮询间隔为 30 秒。成功处理满批密钥或成功完成一条且仍有后处理积压时，下一轮间隔为 250 毫秒。遇到处理失败或丢失领取权时恢复正常间隔。数据库中的租约与退避时间仍然有效。
- worker 同步执行。分批让出事件循环，单次 SQLite 操作仍可能等待锁。WAL TRUNCATE 与 Runtime 退出时的状态快照是独立操作。
- 内部 `daemon.status.maintenance` 保存最近一轮的报告、健康采样、轮数、异常计数和定时器状态。装配前与清理后为 `null`，首轮前或相应采样失败时对应结果为 `null`。沿用 B1 的采样上限，账本按状态统计总数，每种状态最多扫描 500 条告警候选，aftercare 最多采样 500 条。连续失败达到 5 次的采样行会产生告警。排查先看 `memory_maintenance_run`、`memory_maintenance_failed` 及两类长期失败事件。若调度本身失败，`scheduled` 为 `false`，任务留在数据库中等待重启恢复。
- 公开 `/v1/status` 不含维护状态。维护日志仅接收经过校验的元数据，丢弃路径、密钥指针、正文与原始异常。

#### E7.R1-C.6～C.7 读取与恢复验证

`POST /v1/memory/read` 在解密前和释放片段句柄后均复核人格代次与版本。若遗忘已在第二次复核前提交，返回最新代次的空活跃集，连同旧的图元数据一起丢弃。仅版本变化时允许重读一次。显式种子和基线种子都从 SQLite 读取，独立的向量索引不会接入这条路径。

遗忘请求返回 500 或 503 时，删除事务可能已经提交。排查时先核对账本、后处理任务和维护日志。后台续跑不会重复推进代次，再次发送遗忘请求会推进代次。崩溃后依靠账本和任务恢复，WAL 截断不提供备份擦除保证。验证过程见 [R1 验收记录](../../docs/SH-013-E7-R1-ACCEPTANCE.md)。

### 2.2 关闭顺序

```text
RUNNING/READY → DRAINING → CLOSING → STOPPED
```

正常关闭按以下顺序释放资源。

1. 停止遗忘维护调度并使迟到的回调失效。启动失败时 `#releaseAll` 也先完成此步骤。取消失败写入 `memory_maintenance` 步骤并报告 `shutdown_failed`。
2. `API.beginDrain()` 拒绝新管理请求与 Upgrade，向已鉴权 WS 尽力发送 `shutting_down` 并关闭。
3. 关闭 Ingress，等待 Scheduler 停止。
4. 停止通知分发、保留清理与容量监控。
5. 关闭 API 和 Store，最后释放实例锁。

实际实现**不进入 `CHECKPOINTING`**；只记录 `checkpoint_skipped`。Runtime checkpoint 未实现，也不写 `runtime_state.checkpoint_json`。

失败保护：

- `API.beginDrain()` 失败：`#beginApiDrain()` 记录 `http_api` 失败并返回失败结果；`#shutdown()` 立即以 `shutdown_failed` 拒绝关闭。本次关闭流程停在 API Drain 阶段，**不继续执行** `Ingress.close()`、`Scheduler.stop()`、`API.close()`；Store 与 Instance Lock 均不释放。该路径与 `API.close()` 失败后的 sticky failure 保护不同，不能混为一谈。
- `Scheduler.stop()` reject 或一直 pending：不关 Store、不释放 Lock。
- `API.close()` 失败：保留 API 对象与 sticky failure；不关 Store、不释放 Lock；后续 `stop()` 不能绕过。
- `Store.close()` 失败：不调用 `lock.release()`，锁文件留下；`shutdown_failed` / 退出码 6。
- `Ingress.close()` 失败：记录失败，但继续停止 Scheduler、关闭 API/Store、释放 Lock，最终仍为 `shutdown_failed`。
- 没有强制 shutdown 超时；没有用 `process.exit()` 绕过资源保护。

## 3. 配置

全部来自环境变量。必填项缺失/空白直接失败；数值项必须是范围内安全整数，**不做静默夹值**。

| 变量 | 必填 | 默认 | 范围与用途 |
|---|---|---|---|
| `SOUL_DATA_DIR` | ✅ | — | 非空数据目录；相对路径按 cwd 解析。无临时目录回退 |
| `SOUL_LOG_LEVEL` | ❌ | `info` | `debug` / `info` / `warn` / `error` |
| `SOUL_SHUTDOWN_TIMEOUT_MS` | ❌ | `10000` | 100–600000；只校验并记录，不是截止时间 |
| `SOUL_TASK_MAX_ATTEMPTS` | ✅ | — | 1–100；Recovery 与 Scheduler 共用 |
| `SOUL_TASK_RETRY_BACKOFF_MS` | ✅ | — | 0–86400000；Scheduler 固定退避 |
| `SOUL_RECOVERY_BATCH_SIZE` | ❌ | `200` | 1–500 |
| `SOUL_RECOVERY_MAX_ROWS` | ❌ | `10000` | 1–1000000；包含 Persona 枚举行 |
| `SOUL_RECOVERY_MAX_PERSONAS` | ❌ | `200` | 1–10000 |
| `SOUL_SCHEDULER_MAX_TOTAL` | ❌ | `8` | 1–1024 |
| `SOUL_SCHEDULER_PER_UNIT` | ❌ | `1` | 1–64 |
| `SOUL_INGRESS_QUEUE_CAPACITY` | ❌ | `256` | 1–1000000 |
| `SOUL_INGRESS_BUFFER_TTL_MS` | ❌ | `60000` | 1–86400000；SH-013 E5 S7 对齐 P3 §7.2 60s 默认；微批次窗口按实际 TTL 动态算 |
| `SOUL_INGRESS_PERSONA_CAPACITY` | ❌ | `8` | 1–1024 |
| `SOUL_FACTUAL_GATE_RATE_PER_SECOND` | ❌ | `5` | 1–1000；闸门独立 per-capability 桶补充速率 |
| `SOUL_FACTUAL_GATE_RATE_BURST` | ❌ | `10` | 1–1000；闸门独立 per-capability 桶容量 |
| `SOUL_MEMORY_PROPOSE_RATE_PER_SECOND` | ❌ | `5` | 1–1000；SH-013 E5 `POST /v1/memory/propose` 独立 per-capability 桶补充速率 |
| `SOUL_MEMORY_PROPOSE_RATE_BURST` | ❌ | `10` | 1–1000；`POST /v1/memory/propose` 独立 per-capability 桶容量 |
| `SOUL_MEMORY_READ_RATE_PER_SECOND` | ❌ | `5` | 1–1000；SH-013 E6 `POST /v1/memory/read` 独立 per-capability 桶补充速率 |
| `SOUL_MEMORY_READ_RATE_BURST` | ❌ | `10` | 1–1000；`POST /v1/memory/read` 独立 per-capability 桶容量 |

Ingress 配置存在不代表外部输入已接入；Scheduler 并发参数存在不代表有 Handler。

## 4. 数据目录、锁与 Token

```text
<SOUL_DATA_DIR>/
├─ soul.lock     # 单实例锁：pid / bootToken / startedAt / dataDir
├─ api.token     # 32 随机字节 base64url（43 字符 + 换行）
└─ soul.db       # SQLite（WAL）
```

单实例锁要点：

1. `open(..., 'wx')` 原子创建文件。竞争启动时，首次读取和认领复核若遇到刚创建的零字节文件，分别按 1、4、16 毫秒间隔最多复读三次。仍为空则报 `lock_unreadable`，保留原文件；
2. PID 仍存活或无法证明已死 → 拒绝启动；
3. 陈旧锁以快照 + `soul.lock.claim.<sha256>` 唯一认领后删除；
4. 非法锁数据不接管；
5. 释放前比对 `bootToken`；
6. 崩溃残留锁由下次启动按陈旧锁协议处理。

API Token 语义：

- 路径固定为 `<SOUL_DATA_DIR>/api.token`；
- 32 个随机字节，base64url 编码，43 字符，文件带换行（44 字节）；
- POSIX 要求普通文件、当前用户所有、完整 mode 精确 `0600`（含 setuid/setgid/sticky 检查）；dataDir 必须无 group/other 权限且归当前用户；
- 首次创建完成 fd 关闭后再次检查 dataDir 安全条件；
- 不自动 chmod、迁移目录或重生成非法 Token；
- 不通过 HTTP、WebSocket、Status、日志、URL query 或 Cookie 暴露 Token；
- 独立 Daemon 不签发浏览器会话，不分发管理 Token，也没有热轮换；
- Windows 上 Node 的 mode 不等于 ACL；安全边界依赖 dataDir ACL 与同用户信任。

**本机 Studio 登录**　仓库根目录的 `pnpm start` 和 Windows 的 `start.bat` 在同一进程启动两个服务。Studio 端口仅通过一次性表单交接受限会话。Daemon 只接受来自精确 Studio Origin 的状态、Persona 列表/详情/创建、Event 元数据请求以及 WS v2 首帧使用该会话。它不能用于 WS v1、适配器注册、记忆管理或其它管理接口。全局管理 Token 的创建和校验规则不变。见 [Studio 启动与测试](../soul-studio/README.md)。

## 5. 本地 HTTP API

监听固定地址：`http://127.0.0.1:18700`。HTTP 与 WebSocket 共用端口；不自动换端口。

所有请求：

- 只监听 IPv4 loopback；
- Host 必须是精确的 `127.0.0.1:18700`；
- Origin 只能是 `http://127.0.0.1:18701`（Studio 固定来源）或 `http://127.0.0.1:18700`，无 Origin 的 CLI 请求允许；
- 管理路由必须带 `Authorization: Bearer <token>`（仅 `path=/v1/stimuli` 与精确的 `POST /v1/factual/gate`、`POST /v1/memory/propose`、`POST /v1/memory/read`、`POST /v1/memory/associate` 豁免，改由 adapter capability 鉴权；变形路径不豁免）；
- 全局 Token Bucket 为 20 个令牌、每秒补充 2 个（含 Health）；闸门另有独立 per-capability 桶（`SOUL_FACTUAL_GATE_RATE_*`）；`POST /v1/memory/propose` 与 `POST /v1/memory/read` 分别有独立 per-capability 桶（`SOUL_MEMORY_PROPOSE_RATE_*` / `SOUL_MEMORY_READ_RATE_*`）。S1 的两个阶段各占用一次读取额度。
- JSON body 上限 64 KiB；
- 错误使用固定信封：

```json
{"error":{"code":"invalid_request","message":"invalid request"}}
```

当前路由：

| 方法 | 路径 | 鉴权 | 用途 |
|---|---|---|---|
| GET | `/v1/health/live` | 匿名 | 最小存活检查，`{"status":"ok"}` |
| GET | `/v1/health/ready` | 匿名 | 最小就绪检查，`{"status":"ready"}` 或 503 `not_ready` |
| GET | `/v1/status` | Bearer | StatusView 状态查询 |
| GET | `/v1/personas` | Bearer | Persona 列表 |
| GET | `/v1/personas/:personaId` | Bearer | Persona 单查 |
| POST | `/v1/personas` | Bearer | 创建 Persona |
| POST | `/v1/personas/:personaId/start` | Bearer | 启动 |
| POST | `/v1/personas/:personaId/suspend` | Bearer | 挂起 |
| POST | `/v1/personas/:personaId/resume` | Bearer | 恢复 |
| POST | `/v1/personas/:personaId/stop` | Bearer | 停止（STOPPED 为合法 no-op） |
| GET | `/v1/personas/:personaId/events` | Bearer | Event 列表 |
| GET | `/v1/personas/:personaId/events/:eventId` | Bearer | Persona 范围内 Event 单查 |
| GET | `/v1/personas/:personaId/tasks` | Bearer | Task 列表 |
| GET | `/v1/personas/:personaId/sessions` | Bearer | Session 列表；`PersonaView` 含 `securityMode` |
| GET | `/v1/personas/:personaId/security-mode` | Bearer | 读取 `securityMode` 与完整记录告知文案 |
| POST | `/v1/personas/:personaId/security-mode` | Bearer | 切换 `securityMode`（①→② 需告知版本；②→① 需处置；同模式幂等；audit gap 不失败关闭） |
| POST | `/v1/factual/gate` | Adapter capability (`factual:gate`) | 一次性读取 complete record；`Cache-Control: no-store`；契约固定错误信封 |
| POST | `/v1/memory/propose` | Adapter capability (`memory:propose`) | E5 单次记忆编码提案；单 persona 绑定、独立限流；daemon-local 响应 `{status, sourceEventId, nodeIds, edgeIds, fragmentIds}` |
| POST | `/v1/memory/read` | Adapter capability (`memory:read`) | E6 只读主观召回；单 persona 绑定、`seedMode` 默认 `explicit`（仅显式 `seedNodeIds`，无有效种子为空集）或 opt-in `baseline`（确定性基线）；独立限流；响应 `truncated`/`fragmentBudget` additive 字段；`Cache-Control: no-store`；capability 缺失/过期/错 scope → 403 `untrusted_source`，管理 Bearer → 401 `auth_failed`，`schema_invalid` 400、`rate_limited` 429、`internal_error` 500 |
| POST | `/v1/memory/associate` | Adapter capability (`memory:read`) | S1 按需读取。`prepare` 选候选，`resolve` 按原顺序交回分数。两次都限单人格，复核凭证，与 E6 共用限流，响应 `no-store` |
| POST | `/v1/memory/forget` | Bearer | 管理 Bearer 专用。请求体 `{personaId, reasonCode?}`。单事务删除内容、写墓碑、递增 epoch、清理激活状态、退役内容密钥并登记 aftercare。提交后依次尝试精确密钥销毁、已注册的派生失效、WAL TRUNCATE。返回 `Cache-Control: no-store`。错误为 400 `invalid_request` / 404 `not_found` / 503 `unavailable`（仅 checkpoint 失败）/ 500 `internal_error` |

补充事实：

- 非法 Persona ID 在进入 Store/Runtime 前返回 400；合法但不存在的单查保持 404。
- 不存在 Task 写接口、Archive/Action 接口、远程 shutdown 或配置修改接口；`POST /v1/stimuli`（E3）、`POST /v1/factual/gate`（E4）、`POST /v1/memory/propose`（E5）与 `POST /v1/memory/read`（E6）只接受 capability，不改变管理路由的 Bearer 要求。管理 Bearer 不能用于这些 capability 路由。
- `POST /v1/memory/read` 不写权威库、不写激活状态、无新 migration；仅返回活跃子图、一次性解密片段及 additive `truncated`/`fragmentBudget`；跨 persona/不存在 seed 静默不采纳；`seedMode` 默认 `explicit`（仅显式种子，无有效种子空集、旧请求兼容），仅 opt-in `baseline` 用内核确定性基线；`untrusted_source` 403 为固定防探测面（capability 缺失/过期/未知/错 scope、跨 persona seed 过滤、请求 persona 与绑定不符统一拒绝）；管理 Bearer 打 read 返回 401 `auth_failed`；请求不合法由 contracts schema 固定 `schema_invalid` 400；响应不记录正文/密钥/密文日志。
- `/v1/factual/gate` 不提供服务级写入端点；请求/响应失败统一返回 contracts `ErrorResponse` 固定码与文案（401 `auth_failed`、400 `schema_invalid`、403 `factual_gate_denied`、429 `rate_limited`、500 `internal_error`），不记录正文、密文、密钥或 capability；审计只落元数据。
- 闸门 capability 必须含 `factual:gate` 且 `personaIds` 恰为绑定请求的 1 个 persona；无效/无 scope/跨 persona 不写闸门审计。管理切换路由错误仍用本地固定信封（400 `invalid_request` / 404 `not_found` / 409 `conflict` / 500 `internal_error`）。
- Health 只有最小 live/ready；没有完整健康指标、队列深度、最近提交时间或 health loop/supervisor。
- 没有 Cookie Token、URL 凭证或管理 Token 分发端点。
- 没有 HTTP/WS 管理写命令扩展现有 Persona 写接口之外的能力。

错误状态：

| 状态 | 典型 code |
|---|---|
| 400 | `invalid_request` |
| 401 | `unauthorized` |
| 403 | `forbidden` |
| 404 | `not_found` |
| 409 | `conflict` |
| 413 | `too_large` |
| 429 | `rate_limited` |
| 500 | `internal_error` |
| 503 | `unavailable`（draining 或依赖不可用） |

S1 不接收模型地址或查询文本。真实语义编码发生在受信任的本地适配器。回执对发起的那张凭证有效，令牌轮换时不能转给另一张。服务关闭时清理。权限、期限和合成回环验收见 [S1](../../docs/reviews/SH-015-SEMANTIC.md)与 [Daemon 测试](test/sh015-semantic.test.ts)。

## 6. WebSocket

端点：`ws://127.0.0.1:18700/v1/ws`

子协议：`soul.ws.v1`

行为：

- Upgrade 前校验 Host/Origin/全局 Token Bucket/子协议；
- 首帧必须是：

```json
{"type":"auth","token":"<token>"}
```

- 5 秒内未认证关闭 1008 `auth_timeout`；
- 认证成功后发送 `hello`，再发送一次权威 `snapshot`；
- 客户端只可发送 `{"type":"pull"}`，返回新 `snapshot`；
- drain 时尽力发送 `{"type":"shutting_down","reason":"daemon_stop"}`，随后 close 1001；
- 无 URL query Token、Cookie Token、周期性推送、事件流或 replay。

资源限制（源码核对）：

- 未认证连接最多 16；
- 已认证连接最多 32；
- 未认证名额满时 Upgrade 前 HTTP 503；
- 已认证名额满时 1013 `server_busy`；
- 所有入站帧最大 4096 字节（transport `maxPayload`），应用层二次检查；
- 超大帧 transport 以 1009 关闭；
- 每连接出站队列最多 64 条或 1 MiB，超出 1013 `slow_client`；
- 连接关闭、认证失败、超时和 terminate 都释放名额；
- beginDrain/API close 主动清理连接，不等待客户端 close handshake。

其它 close code：非法 JSON 1003、未知消息 1003、错误/缺失 Token 1008、非法 auth 1008。

## 7. 真实测试

| 文件 | 覆盖 |
|---|---|
| `test/api-http.test.ts` | Host/Origin/CORS、Bearer、固定错误信封、body limit、Status/列表/单查、draining |
| `test/api-token.test.ts` | Token 格式/权限、特殊位拒绝、目录复查、符号链接、fd 读取、无效文件 |
| `test/api-personas.test.ts` | Persona 创建与状态动作、鉴权、合法 ID、真实 Daemon 集成 |
| `test/api-ws.test.ts` | 真实 TCP Upgrade、首帧认证、hello/snapshot/pull、关闭码、名额、帧限制、慢客户端、drain |
| `test/api-lifecycle.test.ts` | 真实 Daemon 的 HTTP/WS 生命周期与 Store/Lock 释放 |
| `test/process.test.ts` | 构建产物真实进程：HTTP/WS、Token 创建、非法 Token 启动、marker SIGTERM、SIGKILL/重启、锁与数据库 |
| `test/logger.test.ts` | 结构化日志、敏感字段打码、API Token 错误码 |
| `test/factual-e4.test.ts` | 闸门成功/错误契约 schema（ajv）、capability/scope/模式①拒绝、Host/Origin/精确豁免/管理隔离、全局与独立 per-capability 限流、切换路由与审计、adapter scopes 签发 |
| `test/factual-e4-daemon.test.ts` | 真实 SoulDaemon E2E：模式切换、PersonaView.securityMode、管理签发 scope、闸门读取、②→①后拒绝、/stimuli 回归、数据目录/日志金丝雀=0 |
| `test/e5-memory-encode.test.ts` | SH-013 E5 真实 SoulDaemon E2E：stimulus→perception→attention→`stimulus.encode`→`POST /v1/memory/propose`→加密落库→Scheduler done、路由 401/403/429 固定错误面、独立 per-capability 限流、TTL 窗口<TTL、幂等 duplicate、迟到的 stale 409、盘/日志金丝雀=0；以及真实 SQLite 的 perception.clearSession 会话清理（缓冲清除、事件 expired(ttl_expired)、queued/paused 任务 cancelled、等待器解除、迟到提案 stale、0 记忆行） |
| `test/e6-memory-read.test.ts` | SH-013 E6 真实 SoulDaemon E2E（3 tests）：stimulus→E5 propose 写加密节点/边/片段→`POST /v1/memory/read` 返回活跃子图（seed=1、边贡献 0.45）、旧请求默认 explicit 无 fallback、opt-in `seedMode:'baseline'` 确定性基线、`truncated`/`fragmentBudget`、一次性解密片段、`Cache-Control: no-store`、baseVersion/PersonaEpoch、不写库/不写 activation_states、盘与日志金丝雀=0；以及 DP5 固定错误（capability 缺失/过期/错 scope/persona 不符 403 `untrusted_source`、管理 Bearer 401 `auth_failed`）、跨 persona 隔离、schema 负例、独立 per-capability 限流 429 |
| `test/e7-memory-forget.test.ts` | SH-013 E7 真实 store + memory-dynamics 路由测试：管理 Bearer only（无/错 token 401，capability token 不通过）、body 未知字段/类型 400、缺 persona 404、成功遗忘 200 + DB 行/墓碑/epoch 断言、响应无金丝雀/密钥、`Cache-Control: no-store` |
| `test/r1c5-maintenance.test.ts` | 启动与周期对账、双连接领取、释放和日志边界 |
| `test/r1c6-read-isolation.test.ts` | 真实 E5 写入、E6 召回、并发遗忘、独立索引、延迟销毁及多人格隔离 |
| `test/r1c7-recovery.test.ts` | 子进程崩溃、真实 Daemon 重启、WAL 竞争、持久退避和过期接管 |

进程测试在 `beforeAll` 构建 `dist/` 后运行 `apps/soul-daemon/dist/main.js`，不是 Fastify `inject`。Windows 不能向子进程投递 POSIX SIGTERM，测试使用同进程 `process.emit('SIGTERM')` 路径；这不声称验证了 Windows OS 信号投递。Linux CI 执行同一路径及 POSIX 权限测试。

## 8. 运行与退出码

```bash
SOUL_DATA_DIR=/var/lib/soul \
SOUL_TASK_MAX_ATTEMPTS=3 \
SOUL_TASK_RETRY_BACKOFF_MS=1000 \
node apps/soul-daemon/dist/main.js
```

| 码 | 含义 |
|---|---|
| 0 | 正常停止（含启动中被中止） |
| 2 | 配置缺失/非法 |
| 3 | 数据目录不可用/不可写 |
| 4 | 单实例锁竞争或锁文件不可读 |
| 5 | 启动失败（Token、Migration、Store、Schema、API 等） |
| 6 | 关闭过程中清理失败 |

## 9. 未实现 / 不要误读

| 能力 | 事实 |
|---|---|
| 真实任务派发 | SH-013 E5 起 Handler Map 仅含 1 个 `stimulus.encode` 处理器；其它任务 kind 不派发；这不是认知循环 |
| 外部 Stimulus transport | E3 已接入 `POST /v1/stimuli`（capability 鉴权）；E4 新增只读闸门 `POST /v1/factual/gate`；E5 新增 `POST /v1/memory/propose`（`memory:propose` scope+单 persona 绑定+独立限流）；E6 新增只读主观召回 `POST /v1/memory/read`（`memory:read` scope+单 persona 绑定+默认 explicit 仅显式种子/opt-in baseline+独立限流）；这不是完整记忆功能或自动召回 |
| 生产密钥文件 | 仍只接受注入式 `KeyProvider`；生产默认空 provider（失败关闭）。E7 只对注入 provider 执行 `invalidateDomain(subjective)`，生产文件主密钥/包裹/轮换/备份隔离**未交付**（按任务书不扩围） |
| 遗忘与睡眠巩固 | E7 已落地 `POST /v1/memory/forget` 真实遗忘事务与 `memory-graph.replaceNodeContent` contentEpoch 栅栏；**睡眠巩固行为规格未冻结、未实现**（无空壳）；不存在定时自动遗忘/巩固任务；不涉及梦境/P7、渲染/P5、Archive/P8 |
| 认知循环 | 无主观记忆生成、思维循环、扫描 A/B、检查点编排 |
| 完整健康指标 | 只有最小 live/ready |
| Studio / CLI | 目录不存在；Studio dev port 仅为预留 |
| 管理 Token 热轮换或分发 | 未提供。Studio 本机启动使用另行签发的临时会话 |
| 强制 shutdown timeout | 不存在 |
| Runtime checkpoint | 不写；只记录跳过 |
| 显式 WAL checkpoint | 应用层未实现 |
| 物理隔离 | P1 单 SQLite、同进程；不具备物理隔离 |

### SH-013 E5 编码提交器（提交器侧）诚实限制

- **E5 记忆重启不可解（S4）**：Daemon 提交时每片段生成随机 32B 密钥注入进程内 `KeyProvider`，不持久化；重启后已写密文不可解，持久密钥托管归 E7。
- **无持久 memory Outbox（S3 = O-A）**：提交后仅 `memory_encode_committed` 元数据日志/进程内回调；不写持久通知表。
- **派生索引刷新显式 no-op（S5）**：不建常驻明文索引。
- **无生产会话关闭入口（S6）**：`perception.clearSession` + Ingress `closeSession`/`onSessionClosed` 钩子已落地，但当前没有生产 HTTP/生命周期路径自动调用。
- **幂等无索引 O(N)（DP3 = A）**：逻辑键 `(persona_id, source_event_id)` 预查+事务内复核扫描；无 migration/index；无内容哈希/指纹。
- **适配器版本来源（DP7）**：E5 使用提案构造的 `baseVersion/baseEpoch` 与 persona 行双校验；E6 已在 contracts 澄清 `ActiveMemorySet.baseEpoch` 为 `PersonaEpoch`（线协议 integer 不变）并在只读 API 返回 `baseVersion`/`baseEpoch`；E5 提案仍沿用既有 base 语义。
- **响应为 daemon-local interim（S8）**：`POST /v1/memory/propose` 返回 `{status, sourceEventId, nodeIds, edgeIds, fragmentIds}`（不回正文、不回密钥/密文）；未改 contracts，偏离 contracts 唯一权威，后续可另立契约批。
- 只写"编码提交器（提交器侧）已落地"，不写"记忆功能/认知循环/遗忘已完成"。

### SH-013 E6 activation 数值引擎＋只读主观召回 API 诚实限制

- **仅只读主观召回 API**：`POST /v1/memory/read` 默认 `seedMode:'explicit'`（旧请求不带该字段仍合法），仅使用合法显式 `seedNodeIds`，缺省/空/全无效返回空活跃集，无自动 fallback；仅当适配器显式传 `seedMode:'baseline'` 时才按内核确定性基线种子（ACTIVE/FADING 按 `accessibility×salience`、`vividness`、`updatedAt`、`nodeId` 排序取前 `maxSeeds`）驱动单次 spreading activation；入口策略决定权仍在外部适配器。没有 entry policy、认知策略、自动向量召回、主动遗忘或渲染；`seedNodeIds` 上限 20、唯一、合法节点 ID，格式非法（含非法 `seedMode`）由 contracts schema 返回固定 `schema_invalid`。
- **固定错误防探测（DP5 taskbook）**：管理 Bearer 打 read 返回 401 `auth_failed`；capability 缺失/过期/撤销/未知、无 scope、跨 persona、多 persona 绑定统一 403 `untrusted_source`（不泄露具体原因）；独立限流 429 `rate_limited`；服务内部异常 500 `internal_error`；响应 `Cache-Control: no-store`。
- **单 persona 与隔离**：capability `memory:read` 的 `personaIds` 必须恰为 1 个且等于请求 `personaId`；跨 persona seed 不采纳；图快照按绑定 persona 读取；不回显其它 persona 数据。
- **不写盘/易失**：不写权威记忆表、不写 `activation_states`、不改 persona version/epoch、无新 migration；激活状态只在单次调用内存，向量索引/缓存亦为 `memory-graph` 项目内存易失（不参与 HTTP 读路径）；默认注入式 `KeyProvider` 为空（失败关闭），重启后 E5 密钥不可解（S4，持久密钥归 E7）。
- **一次性明文**：片段经真实 `memoryGraph.getFragment` 返回 `EphemeralText`，读取一次并 `dispose()`；跳过解密失败，日志不记正文/密钥/密文；生产语义嵌入归 E8，P4/自动认知与遗忘不属 E6。
- 只写"activation 数值引擎＋只读主观召回 API 已落地"，不写"记忆功能/认知循环/遗忘已完成"。
