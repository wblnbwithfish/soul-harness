# P2-SH011 — Soul Studio 最小界面设计（E0）

> **不是实施授权。** 本文只做 SH-011 的设计与分批建议；不写实现、不改代码、不改冻结架构文档、不关闭 CA-OPEN-15 / CA-OPEN-16。
>
> 每个判断尽量标明：**【事实】**（已核对代码/文档）、**【已确认决议】**（Owner 已确认，不得重开）、**【本次建议】**（E0 推荐，待 Owner 选定）、**【Owner 待定】**（需要裁决）。

- **状态**：E0 设计稿；SH-011 未实现。
- **基线**：`e150ae36a7ef785a1fd9efde8b4cc5e62022c3ef`（#347 success）。
- **关联**：SH-011、CA-OPEN-15、ADR-003、ADR-002、SH-010、MODULES、TRUST-BOUNDARIES、OVERVIEW、PLAN。
- **本文件不替代**：ADR-003、TRUST-BOUNDARIES、MODULES、OVERVIEW、验收记录。

---

## 1. 【事实】当前基线

### 1.1 状态

- `apps/soul-studio` **不存在**；没有 Studio 代码、构建或测试。
- SH-011 在 `PLAN.md` 中仍为“未开始”。
- P2 整阶段未完成：剩余 SH-011 Studio、SH-012 集成验收。
- CA-OPEN-15：WS v2 **服务端**已验收（2026-12-10，PASS），但 **仍 OPEN**，关闭待真实客户端端到端。
- CA-OPEN-16 / SH-010：已实现并验收（2026-12-11，PASS），但 **仍 OPEN**，关闭待 Owner 裁决。

### 1.2 已存在的接口（可被 Studio 使用）

HTTP（loopback `127.0.0.1:18700`）：

| 用途 | 路由 |
|---|---|
| 状态 | `GET /v1/status` |
| 健康 | `GET /v1/health/live`、`GET /v1/health/ready` |
| Persona 列表／详情 | `GET /v1/personas`、`GET /v1/personas/:personaId` |
| Persona 创建／生命周期 | `POST /v1/personas`、`POST /v1/personas/:personaId/{start,suspend,resume,stop}` |
| Event 列表／详情 | `GET /v1/personas/:personaId/events`、`GET /v1/personas/:personaId/events/:eventId` |
| Session／Task 只读 | `GET /v1/personas/:personaId/sessions`、`GET /v1/personas/:personaId/tasks` |

WebSocket：

- 端点 `/v1/ws`；v2 子协议 `soul.ws.v2`；
- 首帧 `auth`，字段 `token`，可选 `subscription.personaIds`；
- 服务端消息：`hello`、`snapshot`（Daemon status）、`event_snapshot`、`snapshot_complete`、`event_status`、`projection_membership`、`projection_invalidation`、`error`、`shutting_down`；
- v1 `soul.ws.v1` 保留 status-only pull，不能承载 Event。

### 1.3 浏览器边界

- 管理路由使用 `<SOUL_DATA_DIR>/api.token` 的 Bearer Token；
- Host 精确 `127.0.0.1:18700`；Origin allowlist 精确包含 `http://127.0.0.1:18701`（Studio 开发端口）与同源 `http://127.0.0.1:18700`；
- CORS 允许 `Authorization, Content-Type`；无 Cookie Token、URL query Token 或 Token bootstrap；
- `GET /v1/status` 等管理请求需要 Bearer；`/v1/health/*` 匿名；
- `POST /v1/stimuli` 是 per-adapter capability 路由，**不是** Studio 的管理入口，Studio 不持有 Adapter capability。

### 1.4 冻结边界

- Studio **只能**经 Daemon HTTP/WS 访问数据；不直接读 SQLite、不读文件、不接触 Archive 审计数据、不持有认知状态。
- 关闭 Studio 不影响 Daemon。
- P1 仍是单进程单库；Studio 不是隔离边界。
- Archive Writer / Archive 审计不可由 Studio 查询；Event 视图只有 status 等元数据，不含正文。

---

## 2. 【已确认决议】不得重开

1. **API-only**：Studio 只经 Daemon 受保护 API；不碰数据库文件、不碰 Archive。依据 `MODULES.md` 应用层与 `OVERVIEW.md` §3。
2. **WS v2 Hybrid**：Snapshot + Push + Pull；`soul.ws.v2` 承载；v1 保持 status-only pull，不向 v1 偷渡 Push。依据 ADR-003 §3。
3. **首帧认证**：浏览器通过 WebSocket 首帧 `auth.token`，不把 Token 放 URL query / Cookie。
4. **管理 Bearer 由用户显式提供**；不做 Token bootstrap、不做 Cookie/URL query Token。依据 TRUST-BOUNDARIES §5.1。
5. **外部 Push best-effort**：不承诺断线期间完整送达；客户端必须幂等，重连后以新 Snapshot 校准。依据 ADR-003 §3/§4.9。
6. **Persona-local sequence**：`(personaId, sequence)` 幂等；不定义跨 Persona 全局顺序。
7. **Persona gap 局部恢复**：暂停单个 Persona，局部 Pull 恢复；不无理由阻塞其他 Persona，不默认关闭整个连接。
8. **C6 投影成员边界独立于 Event status sequence**；Event status `H` 不能单独判断投影成员变化是否过时。
9. **dev 运行形态**：Studio dev 在 `127.0.0.1:18701`；生产由 Daemon 托管静态资源是**后续批**，不是本批目标。
10. **P3 未实现**：MEM-WEAVER / MEM-CONSOLIDATION 仍是 DRAFT，不得写成 Studio 能力。

---

## 3. 【本次建议】最小页面集

### 3.1 推荐子集

**推荐首批只做 3 个页面＋一个连接入口：**

| 页面 | 内容 | 数据来源 |
|---|---|---|
| **Overview** | Daemon phase/health、readiness、store/lock、`eventIngress`、`eventBus`、Scheduler/taskDispatch、recovery、WS 连接状态 | `GET /v1/status`、`/v1/health/*`、WS `snapshot` |
| **Personas** | 列表（state/limit）、创建（displayName）、详情 | `GET/POST /v1/personas`、`GET /v1/personas/:id` |
| **Events** | 按 Persona 的 Event 列表/详情（status、reason、receivedAt、archiveState），以及 WS v2 当前投影的实时状态 | `GET /v1/personas/:id/events[...]`、WS `event_snapshot`/`event_status` |
| **Connection** | 粘贴管理 Bearer、API base、连接/重连、清空 Token | 全局入口，不是独立 Settings 页 |

**Runtime** 与 **Settings** 建议延后：

- Runtime 的详细视图先放入 Overview 的状态摘要；独立 Runtime 页面可在 E2 后追加。
- Settings 先只保留 Connection/Token；完整配置写入、并发参数、诊断导出不属于最小界面。

**Personas 的 create 是写操作**；若 Owner 要求首个版本严格只读，可改为“只读列表/详情”，把 create 与生命周期写入留到后续批。

### 3.2 【Owner 待定】页面范围

| 选项 | 内容 | 影响 |
|---|---|---|
| A（推荐） | Overview + Personas（含 create）+ Events + Connection | 覆盖第一条可用管理路径；有最小写操作 |
| B | A ＋独立 Runtime 页 | 更完整，但首版状态机之外增加一个读页面 |
| C | 严格只读：Overview + Personas 只读 + Events + Connection | 风险最低，但不能创建 Persona，需另行创建 |

Owner 选定前，后续批不把 Persona create 写成已定范围。

---

## 4. 【本次建议】技术栈选项

| 选项 | 利 | 弊 |
|---|---|---|
| **Vite + React + TypeScript**（推荐） | 静态构建、无 SSR/服务端；生态成熟；组件与测试工具多；与 Playwright 配合好 | 依赖体积较大；需要约束状态库与渲染边界 |
| **Vite + Svelte + TypeScript** | 运行时小、状态机代码紧凑；构建简单 | 团队/审查熟悉度较低；生态与组件较少 |
| **Vite + Vanilla TypeScript** | 依赖最小、构建最可控 | 手写路由/组件/可访问性成本最高，不适合快速迭代 |

**不推荐 Next.js/SSR**：生产静态托管是非目标；引入 Node 服务端会改变运行形态与信任边界。

### 4.1 共同技术约束（不依赖框架选择）

- 纯静态构建；dev 由 Vite 在 `127.0.0.1:18701` 提供；直接请求 `http://127.0.0.1:18700`，不使用改变 Host/Origin 的反向代理。
- 不引入遥测、第三方字体/脚本；严格 CSP、`Referrer-Policy: no-referrer`。
- 状态机用可单测的纯 reducer/状态模块；UI 不直接持有协议细节。
- 不引入需要服务端运行时的 SSR 框架。

**【Owner 待定】** 框架与构建最终选型；本 E0 只给方案。

---

## 5. 【本次建议】浏览器 Token 处理

### 5.1 输入与使用

- 用户在 Connection 入口**显式粘贴**管理 Bearer；Studio 不读 `api.token` 文件、不自动发现 Token。
- HTTP：`Authorization: Bearer <token>`。
- WS：连接后第一帧

```json
{ "type": "auth", "token": "<token>" }
```

- Token 不进入 URL query、不写 Cookie、不进 `localStorage`（见下）。
- 连接前可用 `GET /v1/status` 验证 Token；401 时显示固定错误，不回显 Token。

### 5.2 存储权衡

| 方案 | 利 | 弊 | 建议 |
|---|---|---|---|
| **仅内存**（严格模式） | 刷新即失效；XSS 可窃取窗口最小；无持久副本 | 刷新/新标签需重新粘贴 | 可选严格模式 |
| **`sessionStorage`** | 同标签刷新可保留；关闭标签即清除 | 同源 XSS 可读；需依赖 CSP/无第三方脚本 | **已裁决：默认** |
| `localStorage` | 跨标签/重启保留 | 长期明文持久化，风险最高 | 不建议 |
| Cookie / URL query | — | **TRUST-BOUNDARIES 已冻结禁止** | 禁止 |

**【已裁决】** O3：默认使用 `sessionStorage`；取消“仅在此标签页记住”即严格内存模式。

### 5.3 不泄漏规则

- 日志/错误/诊断：不打印 Token、Authorization header、WS 首帧原文。
- UI：错误 toast 只显示固定 code/message；不显示 Token、不显示完整请求头。
- HTTP 错误不把响应正文当 HTML 注入；统一文本渲染。
- 剪贴板/DevTools：产品不承诺阻止用户侧复制，但不主动持久化。
- 可访问性：输入框 `type=password`，可显式“显示/隐藏”。

---

## 6. 【本次建议】WS v2 客户端状态机（最大设计面）

### 6.1 连接生命周期

```text
idle
  └─ connect() → connecting
       └─ open → authenticating  (send auth.token)
            ├─ hello/snapshot/event_snapshot... → syncing (staging)
            │     └─ snapshot_complete + 原子校准 → live
            ├─ auth error/close → auth_failed
            └─ timeout/close → backoff
live
  ├─ event_status / projection_membership → apply
  ├─ gap / invalidation / stale_snapshot → recovering
  ├─ shutting_down / close → backoff (or stopped)
  └─ user disconnect → idle
```

- **只使用 `soul.ws.v2`**；浏览器 WebSocket 必须请求子协议 `soul.ws.v2`（`new WebSocket(url, ['soul.ws.v2'])`）；v1 不承载 Event。v2 协商失败时显示“当前 Daemon 不支持 v2”，不回退到 v1 假装实时。
- 一个连接一个固定订阅；首版不做运行中改订阅，改范围需重连。
- `auth` 后等待服务端 `hello`/`snapshot`/`event_snapshot`；认证超时/失败显示固定错误。
- 服务端 `snapshot` 是 Daemon StatusView；`event_snapshot` 是 Event 当前投影；两者不混用。

### 6.2 消息处理表

| 服务端消息 | 客户端动作 |
|---|---|
| `hello` | 记录 protocol/subscriberId/serverTime；进入等待 snapshot |
| `snapshot` | 更新 status surface；不替换 Event 投影 |
| `event_snapshot` | 按 `snapshotId` 暂存页面；校验 `personaId`、`watermark`、`c6`、`scope`、`page` |
| `snapshot_complete` | 校验所有订阅 Persona 的页面齐全、H/C6 一致；原子提交；进入 live |
| `event_status` | 校准期间进入 pending；live 期间按 sequence 幂等/顺序应用；缺口暂停该 Persona |
| `projection_membership` | 按 C6 应用 enter/exit/tombstone；C6 不匹配或版本跳变 → 暂停该 Persona + 局部 Pull |
| `projection_invalidation` | 标记该 Persona 未校准；停止其状态应用；局部 Pull；其他 Persona 继续 |
| `error` | `stale_snapshot` → 丢弃旧 staging/cursor 重拉；`snapshot_too_large` → 不替换投影；`notification_unavailable` → 降级/重连 |
| `shutting_down` | 停止应用；等待 close；按策略重连 |

### 6.3 每 Persona 状态

建议内存结构（名称可调整，语义固定）：

```text
PersonaState {
  projection: Map<eventId, EventView>
  membership: Set<eventId>          // C6 当前成员
  h: number | null                  // 最近成功校准的 Event status 高水位
  c6: { version, epoch, invalidationToken? } | null
  lastApplied: number | null        // 已连续应用到的 sequence
  calibrated: boolean
  pausedReason: 'gap' | 'membership_inconsistent' | 'stale_boundary' | 'overflow' | null
  pending: EventStatus[]            // 按 sequence 排序，严格有界
}
```

- 不保存 Event 正文；只保存 EventView/status 元数据。
- `projection` 只代表当前 Snapshot 的 `P(t)` 投影；不把 HTTP 历史结果混入。
- 多 Persona 各自独立 H/C6/lastApplied/pending；不共享全局 sequence。

### 6.4 首帧认证

1. WebSocket 打开后立即发送 `auth`，不发送其他消息。
2. `auth.token` 来自内存/已批准的存储；不从 URL/Cookie 读取。
3. `subscription.personaIds` 可选；首版建议**不传**，订阅 Token 可访问的全部 Persona，避免把“收窄”误做成权限系统。
4. 收到 `hello` 前不渲染“已连接”；收到 `snapshot` 前不依赖状态。
5. **认证失败（1008/unauthorized）** → **保留 `TokenStore` 中的 token，不清空**；显示固定错误；**不自动重试登录**，由用户显式重连或重新输入。理由：静默清空用户凭据不可预期；清空与否属于 UX，而不是安全边界（token 本就由用户持有）。

### 6.5 Snapshot 分页与 H+C6 原子校准

**硬规则：没有 H 或没有 C6 边界，不构成完整校准。**

- **H**：该 Persona 在 Snapshot 一致读取边界上的 Event status sequence 高水位。
- **C6**：投影成员边界，至少含 `version` / `epoch` / 可选 `invalidationToken`；它独立于 Event status sequence。
- H 与 C6 必须来自**同一个 Snapshot/Pull 读取边界**；不得分别从不同请求拼接。服务端内部的订阅水位 S（S ≤ H）不由客户端消费，客户端只要求 H/C6 同时成立。

处理步骤：

1. 收到首个 `event_snapshot`：创建 staging，记录 `snapshotId`；旧 staging/pending/cursor 立即失效。
2. 每个页面校验：
   - `snapshotId` 与 staging 一致；
   - `personaId` 在订阅范围内；
   - `watermark` 为非负整数；
   - `c6` 存在，且包含 `version`/`epoch`；
   - `scope.complete` 为 true；`scope` 包含实际 cutoff/数量边界；
   - `page` 有 `cursor`/`hasMore`，页大小有界。
3. 页面只写入 staging，不写 live projection；重复页面按 `(snapshotId, personaId)` 合并，不重复计数。
4. 收到 `snapshot_complete`：
   - `snapshotId` 必须仍是当前；
   - `personas[]` 必须覆盖所有订阅 Persona；
   - 每个 Persona 的页面必须齐全，H 与页面 `watermark` 一致；
   - 同一 Persona 的 C6 必须一致；不同 Persona 的 C6 各自由 page 提供；
   - 若任一 `scope.complete=false`、缺 H、缺 C6、页面不齐或 C6 冲突 → **不替换 live**；标记未校准并重新 Pull/重连。
5. 原子提交（同一内存事务）：
   - 为每个 Persona 建立新 projection（活动 Event + 窗口内终态）；
   - 设置 `h`、`c6`、`lastApplied = h`；
   - 替换 live projection；
   - 清空已过期的 staging。
6. 提交后按每 Persona 排序排出 pending：
   - `sequence <= H` 丢弃；
   - `sequence == H + 1` 首先应用；
   - `sequence > H + 1` 保留并按序处理；缺少 H+1 则暂停该 Persona，局部 Pull。
7. 页面/快照失败时，不得部分替换任何 Persona 的投影；旧投影保持，标记未校准。

### 6.6 Pending watermark 规则

| pending Event status | 规则 |
|---|---|
| `sequence <= H` | Snapshot 已建立到 H；原子校准成功后丢弃 |
| `sequence == H + 1` | 必须保留，首先应用 |
| `sequence > H + 1` | 必须保留，按 Persona sequence 顺序；不得跳过中间 sequence |
| 不属于当前 P(t) 的 Event | 仍占用 Persona Push 流，不因投影过滤而省略；不自动加入 projection |
| 同一 sequence 重复 | 幂等丢弃；不推进 `lastApplied` |
| `sequence <= lastApplied` 的迟到消息 | 丢弃；不回退 UI |

- 校准提交成功前不清空 pending；失败时既不替换投影也不丢 pending。
- pending 必须有界；超过客户端预算时显示降级/暂停，不无限增长；服务端 1013 时重连。

### 6.7 幂等与顺序

- 幂等键：`(personaId, sequence)`；同一 sequence 的重复只应用一次。
- 严格顺序：同一 Persona 不允许 `lastApplied + 2` 越过 `lastApplied + 1`。
- 不同 Persona 可独立推进；UI 不假设 A/B 有全局顺序。
- `event_status` 的 `eventId` 若已在 projection：更新 status/statusReason；若不在 projection：按 C4.5 不自动加入当前投影；可放入只读的“流状态”缓存，但不得伪造成员关系。
- 任何更新不得让 sequence 倒退。

### 6.8 Gap → 暂停该 Persona + 局部 Pull

1. 检测到 `sequence > lastApplied + 1`（且不是重复）→ `pausedReason='gap'`。
2. 该 Persona：停止应用 event_status 与 membership；保留 pending（按 sequence）；UI 标记“同步中”。
3. 发送局部 Pull：

```json
{ "type": "pull", "personaIds": ["psn_..."] }
```

4. 其他 Persona 继续 live；不因 A 的 gap 阻塞 B。
5. 新 snapshot 返回后按 §6.5 校准；校准成功才恢复该 Persona，再排出 pending。
6. 局部 Pull 的 snapshot 仍是新 `snapshotId`；不把局部 Pull 宣称为全连接校准；其他 Persona 不因此丢状态。
7. 重复 gap/失败按退避重试；超过预算显示该 Persona 不可用，不伪造“已校准”。

### 6.9 C6 成员变化与 invalidation

- `projection_membership`：
  - `kind=enter`：仅在 C6 边界匹配时加入当前投影；
  - `kind=exit`：从当前投影移除；`tombstone=true` 只标记，不保留正文；
  - 成员变化不是 Event status 删除，不改 Event status 历史。
- 若 C6 版本/epoch 与当前不连续、invalidationToken 不匹配、或预期成员变化缺失：
  - `pausedReason='membership_inconsistent'`；
  - 暂停该 Persona；
  - 局部 Pull；不关闭其他 Persona。
- `projection_invalidation`（reason: `membership_inconsistent` / `gap` / `overflow` / `stale_boundary`）：
  - 标记该 Persona 未校准；
  - 丢弃该 Persona 未提交的 staging 页面；
  - 暂停应用其 event_status/membership；
  - 立即/退避发起局部 Pull；
  - 不清空其他 Persona。
- **C6 不完整时不得显示“实时已校准”**；UI 显示“校准中/不完整”。

**E4 状态（2026-12-13）：** live `event_status` 严格按 Persona sequence 应用，幂等/迟到丢弃/不越过 `lastApplied+1`；校准后 pending 按 ≤H 丢、H+1 首、>H+1 保序排出；gap 暂停单 Persona 并发出局部 `pull.personaIds=[A]`；局部 Pull 只重设该 Persona 的 H/C6/lastApplied，B 不受阻；C6 enter/exit/tombstone、C6 mismatch、projection_invalidation 已接入；pending 有界，超预算暂停该 Persona。E4 **不含**重连退避、1013 处理与 Playwright 真实 Daemon E2E（E5）。

### 6.10 `stale_snapshot`、资源上限与错误

| 服务端结果 | 客户端 |
|---|---|
| `error.code=stale_snapshot`（带 snapshotId） | 丢弃匹配的 staging/cursor；不清空已 live 投影；重新 Pull；不关闭连接 |
| `error.code=snapshot_too_large` | 不替换投影、不标 complete；显示范围不可用；允许 HTTP Event Read；可重试/要求扩大配置 |
| `error.code=notification_unavailable` | 标记连接未校准；停止推送应用；按策略重连（1011/服务端 close） |
| 500/503 HTTP | 固定错误文案；指数退避；不把错误正文注入 DOM |
| 401 | 认证失败；不自动循环重试；提示重新输入 Token |
| 1008 | 认证/订阅失败；不自动重试 |
| 1003/1009 | 协议/帧错误；记录固定 code；重连前检查配置 |
| 1011 | 内部通知不可用；退避重连 |
| 1013 | 慢客户端；暂停并退避重连 |
| 1001/shutting_down | Daemon 停止；等待 close 后退避重连 |

### 6.11 断线、重连与旧消息

- 断线：停止应用，保留只读 UI 当前投影但标记“离线/未校准”，不把它当作最新。
- 重连：新连接必须重新 `auth`；**旧连接所有 staging/pending/cursor/序列全部丢弃**。
- 新连接先订阅、再 Snapshot；不做无限 replay。
- 旧连接迟到的消息按 connection generation 丢弃，不能写入新状态。
- 退避：指数退避 + jitter；1008 不自动重试；1013/1011/网络错误可重试；用户可手动断开。
- 重连成功后以新 Snapshot 替换；不保证断线期间 Push 完整。

### 6.12 慢客户端与 UI 背压

- 服务端 64 条 / 1 MiB 出站上限，超限 1013；客户端不尝试绕过。
- UI 渲染按帧/批量节流；状态更新不阻塞消息处理。
- pending 有界；超限时显示降级，不静默丢弃已显示状态。
- 不把“连接还开着”当成“状态完整”；只有成功校准且无 gap 才显示“已校准”。

**E5a 状态（2026-12-13）：** transport close（1006/1011/1001/1003/1009 等）进入 `reconnecting`，指数退避（500ms 起，封顶 8s，最多 6 次）后重新 `auth` 并等待**新 Snapshot**；旧 staging/pending/cursor/投影全部丢弃，旧连接消息按 generation 丢弃。1013 进入降级重连（`slow_client`，1s 起、同一上限），UI 显示“重连中/不可用”，有界重试，不无限。1008 仍不自动重试。E5a 不含 Playwright/真实 Daemon E2E（E5b）。

### 6.13 状态机单测边界

纯状态模块应可在无浏览器/无 WebSocket 下测试：

- `applyEventSnapshotPage`
- `commitSnapshot`
- `applyEventStatus`
- `applyMembership`
- `applyInvalidation`
- `applyError`
- `reconnect/reset`
- `token redaction`

UI 只消费导出的 view model，不直接改 protocol state。

---

## 7. 【本次建议】状态机模块归属

### 7.1 选项

| 选项 | 描述 | 评价 |
|---|---|---|
| **A（推荐）** | 状态机在 `apps/soul-studio/src/ws/`，按纯 reducer 组织；UI 同 app | 不改 MODULES，不新增包；符合应用只经 HTTP/WS；后续可抽取 |
| B | 新建 `packages/studio-client` 可复用包 | 潜在复用，但新增包/依赖需改 MODULES 并单独 Owner 批准；E0 不预建空包 |
| C | 复制 Daemon 的协议类型 | 禁止；应从 `contracts` 消费 wire 类型 |

**依据**：MODULES 禁止 app 直接 import 内核；Studio 只能 HTTP/WS。B 若要做，必须先补 MODULES 依赖声明与包职责，不能在本批偷偷创建。

### 7.2 不依赖事项

- 不 import `apps/soul-daemon/src/**`、`packages/persistence`、`packages/runtime` 内部。
- 协议类型优先从 `@soul-harness/contracts` 的 WS v2 类型/Schema 消费；如只读包不足以表达客户端视图，在本 app 内定义 view model。
- 不使用 Daemon 的测试 helper 作为生产依赖。

---

## 8. 【本次建议】页面细节

### 8.1 Overview

- 数据：
  - `GET /v1/health/live`、`GET /v1/health/ready`（匿名）；
  - `GET /v1/status`（Bearer）；
  - WS `snapshot` 更新 status。
- 展示：
  - phase、pid、bootId、storeOpen、lockHeld、readiness；
  - `components.eventBus`（`transport`/`acceptsInput`）与 `capabilities.eventIngress`：
    - 明确显示 `available_adapter_http` 表示 **capability-gated** 入站，不是匿名；
    - 非 RUNNING 显示 unavailable；
    - `eventBus` capability `assembled_no_transport` 与 `eventIngress` 分开显示，不合并成“有/无 transport”；
  - scheduler/taskDispatch、recovery 摘要；
  - WS 连接/校准状态。
- 不显示：Token、原始日志或数据库路径（路径是否展示由 Owner 定）。

### 8.2 Personas

- 列表：`GET /v1/personas?limit=...`；显示 displayName/state/version/updatedAt。
- 创建：`POST /v1/personas`，仅 displayName；成功刷新列表；失败固定错误。
- 详情：`GET /v1/personas/:id`；显示 metadata。
- 生命周期 start/suspend/resume/stop：建议**延后**或在后续批加确认对话框；本 E0 不把它们列为最小必需。
- 不做编辑/删除（当前没有接口）。

### 8.3 Events

- 选择 Persona → `GET /v1/personas/:id/events?limit=...&status=...`。
- 详情：`GET /v1/personas/:id/events/:eventId`；只展示 EventView 元数据。
- 实时：WS v2 `event_snapshot` 建立当前投影；`event_status` 更新状态徽标。
- 历史：WS 窗口外通过 HTTP 读取；HTTP 与 WS 的“当前投影”分开标注，不把 HTTP 历史塞回 WS projection。
- 不展示正文、摘要、Archive 审计；不提供 Archive 查询。
- Event ID 只做文本复制；不作为 HTML。

### 8.4 Runtime / Settings

- 独立 Runtime 页建议延后；Overview 已含 status/recovery/scheduler 摘要。
- Settings 只保留 Connection/Token 与 API base；修改 Daemon 配置、容量、runbook 不属于最小 Studio。
- 任何配置写入都不在本设计授权内。

---

## 9. 【事实 + 本次建议】运行形态

- dev：Vite dev server `127.0.0.1:18701`；Origin 已在 allowlist；API/WS 直连 `127.0.0.1:18700`。
- 生产：由 Daemon 托管静态资源是**后续批**（可能属 SH-012）；本批不实现、不假设。
- 不引入独立生产 Web 服务器；不引入 SSR。
- 关闭 Studio（dev server）不影响 Daemon；Daemon 不因 Studio 断线改变状态。
- 不在浏览器里读 `api.token` 文件；Token 只由用户输入。

**CORS/代理注意**：Vite 代理若改变 Host 会触发 Daemon 的精确 Host 校验；建议直连，不做 `/v1` 代理。

---

## 10. 【冲突上报 · Owner 待定】PLAN §5.2 C2 旧句

`docs/PLAN.md` §5.2 C2 仍有一句：

> “第一版不用 ORM，`node:sqlite` + 薄仓储层。**Studio 只读查询亦先走裸 SQL**”

**这与冻结架构冲突：**

- `MODULES.md` 应用层：`soul-studio` **只经 Daemon API**；
- `OVERVIEW.md` §3：Studio 走 Daemon 本地 API，不得接触 Archive；
- 本文与 E0 设计遵循 **API-only**，不采用“Studio 裸 SQL”。

**处理（O8 已裁决，2026-12-13）：**

- PLAN §5.2 C2 的旧句已窄修为“Studio 只读查询只经 Daemon API”，不再走裸 SQL；
- 本节保留为冲突登记，不再有未决项；
- E1 与后续批次均按 API-only 实施。

---

## 11. 【本次建议】分批 E1…E5

### E1 — Studio shell / Connection / HTTP 只读

- app 骨架、路由、布局、Connection/Token；
- Overview（HTTP status/health）、Personas 列表、Events 列表/详情；
- Token 默认 `sessionStorage`（可选仅内存严格模式）、错误固定文案、无 DB；
- 验收：能登录、能读 Overview/Personas/Events；不触碰 DB/Archive；无 Token 泄漏。

### E2 — Persona create / 最小写路径

- `POST /v1/personas`；创建反馈、列表刷新、错误映射；
- 可选 start/stop 留待后续；
- 验收：创建后可见；失败不伪造成功；无 DB。

**E2 账目（2026-12-13）：** Persona create 已并入 E1 交付（PR #71），不再单独开 E2 PR；本节保留为功能范围记录。

### E3 — v2 首帧 + Snapshot H+C6 校准

- v2 connect/auth；解析 `hello`/`snapshot`/`event_snapshot`/`snapshot_complete`；
- staging、分页、H/C6 校验、原子提交；
- 单元测试覆盖缺 H、缺 C6、scope false、页面不齐；
- 验收：真实 Daemon 首帧认证；首屏事件投影来自完整校准；无部分替换。

**E3 状态（2026-12-13）：** reducer + 可注入 transport、v2-only 首帧认证、staging 校验、H+C6 原子提交、syncing pending 已实现；单测覆盖缺 H/缺 C6/scope false/页面不齐/C6 冲突/snapshotId 过期/重复页/syncing pending/失败不部分替换。**自动真实 Daemon E2E 顺延 E5（Playwright）**：Studio 测试不能新增 daemon workspace 依赖，且 root test 阶段不能保证 daemon build 产物先于测试。**本地手工 smoke（未提交、未纳入 CI）已用构建后的 Daemon 验证 hello/snapshot/event_snapshot/snapshot_complete；不把它写成自动 E2E 已完成。**

### E4 — 实时 Push / pending / gap / C6

- `event_status`、pending watermark、幂等、顺序；
- gap → 单 Persona 暂停 + 局部 Pull；
- `projection_membership`/`projection_invalidation`；
- `stale_snapshot`/`snapshot_too_large`/`notification_unavailable`；
- 验收：≤H/H+1/>H 规则；A gap 不阻塞 B；C6 不一致可见；不伪造 live。

### E5 — 重连 / 慢客户端 / 真实 Daemon E2E / 验收

- 断线重连新 Snapshot；旧状态丢弃；退避；
- 慢客户端 1013 重连；UI 降级；
- Playwright 真实 Daemon E2E；
- 验收：完整测试矩阵；CA-OPEN-15 真实客户端证据；CA-OPEN-16 状态/事件可见性补充证据。
- **不自行关闭** CA-OPEN-15/16；关闭由 Owner 裁决。

### E5a — 重连退避 / 1013 / 单元与组件矩阵

- transport close → 有界指数退避重连 → 重新 auth + 新 Snapshot；
- 旧 staging/pending/cursor/投影丢弃；旧连接消息按 generation 丢弃；
- 1013 降级重连，UI `重连中`，有界重试；
- `stale_snapshot` / `snapshot_too_large` / `notification_unavailable` 处理；
- Personas/Events 空态/错误态组件测试。

**E5a 状态（2026-12-13）：** 重连、1013、三错误码与矩阵缺口已实现；Studio 单测/组件、类型检查、lint、build 通过。本机 root 全量测试出现既有 SQLite/进程测试超时（与 Studio diff 无关），最终以 CI 为准。**Playwright/真实 Daemon E2E/验收记录不在本批（E5b）**。

### E5b — Playwright 真实 Daemon E2E / 验收记录 / doc 收口

- Playwright 外部 devDependency；globalSetup 启动已构建 Daemon（临时 data dir、固定 token、真实 WS v2）；globalTeardown 清理；
- Studio preview webServer；独立 `test:e2e`；CI Build 后安装 Chromium＋运行 E2E；root test 顺序不变；
- E2E 覆盖：首帧 auth、分页 Snapshot、H+C6、live Push、stale_snapshot、snapshot_too_large、Studio 校准、断线重连新 Snapshot/旧状态丢弃；
- gap/局部 Pull、C6 invalidation、1013、notification_unavailable 无稳定外部旋钮，记录为限制，由 reducer/controller 单测覆盖；
- 验收记录：`docs/reviews/SH-011-STUDIO-ACCEPTANCE.md`；Owner 签署留空。

**E5b 状态（2026-12-13）：** E2E 基础设施与核心矩阵已实现并纳入 CI；验收记录三态清晰，不代签 Owner；CA-OPEN-15 主证据指向本 E2E，CA-OPEN-16 仍由 SH-010＋F-01 承担，二者均不自行关闭。

---

## 12. 【本次建议】测试矩阵

| 层 | 覆盖 | 证据 |
|---|---|---|
| 单元 | Token 不进入 URL/错误/日志；auth 帧形状 | state/reducer tests |
| 单元 | snapshot 分页、H/C6 缺失、scope false、重复页 | pure reducer |
| 单元 | pending ≤H / H+1 / >H+1；重复 sequence；乱序 | pure reducer |
| 单元 | gap → paused；局部 Pull；B 不受影响 | reducer |
| 单元 | C6 enter/exit/tombstone/invalidation | reducer |
| 单元 | stale_snapshot、snapshot_too_large、notification_unavailable | reducer |
| 组件 | Personas 列表/创建、Events 列表/详情、错误/空态 | Testing Library |
| 集成 | 真实 Daemon HTTP：status/personas/events；401/403/404 | Playwright |
| E2E | 首帧 auth；v2 snapshot；H+C6 校准 | Playwright + real daemon |
| E2E | 并发 pending；gap/local Pull；C6 invalidation | 真实 Daemon fault fixtures |
| E2E | 断线重连、新 Snapshot、旧状态丢弃 | real daemon |
| E2E | 慢客户端 1013 → 退避；不无限重试 | 可注入 slow client |
| 回归 | v1 仍 status-only，不被 Studio 修改 | daemon tests unchanged |
| 证据 | CA-OPEN-15 真实客户端端到端 | E5 结果 |
| 证据 | CA-OPEN-16 的 status/event 可见性补充 | E5 + SH-010 既有证据，不单独关闭 |

**E5b 矩阵状态（2026-12-13）**：

- 单元/组件行：PASS（Studio reducer/controller、Personas/Events 空态/错误态）；
- 真实 Daemon E2E 行：首帧 auth、分页 Snapshot、H+C6、live Push、stale_snapshot、snapshot_too_large、Studio 校准、断线重连新 Snapshot/旧状态丢弃 PASS；
- gap/局部 Pull、C6 invalidation、1013、notification_unavailable：**无稳定外部旋钮，记录为 E2E 限制**；对应逻辑由 reducer/controller 单测覆盖；
- Playwright 不替代 Owner 对 CA-OPEN-15/16 的关闭裁决。

**真实 Daemon E2E 要求**：

- 起真实 Daemon（临时 data dir、固定测试 token、真实 WS v2），不使用 mock 替代协议；
- 通过 API/CLI 准备 Persona 与 Event；不读 Studio 不该读的 DB；
- 至少覆盖：首帧认证、分页 Snapshot、H+C6、pending、gap/local Pull、C6 invalidation、stale snapshot、断连重连、慢客户端；
- 测试产物不得包含 Token 明文。

**CA-OPEN-15/16 边界**：

- CA-OPEN-15 的关闭要求真实客户端端到端；E5 可作为主证据，但需 Owner 独立验收后才能关闭。
- CA-OPEN-16 的关闭由 SH-010 与 F-01 证据承担；Studio E2E 只补充“status 与事件可见”，不单独关闭。

---

## 13. 【已裁决】汇总（2026-12-13）

**已裁决（Owner 委托审查方，2026-12-13）：O1–O10 按下表执行，不再作为待定项。**

| # | 事项 | 裁决 |
|---|---|---|
| O1 | 页面范围 | **A**：Overview + Personas（含 create）+ Events + Connection；Runtime/Settings 延后 |
| O2 | WS 状态机归属 | **app 内** `apps/soul-studio/src/ws/`；不新增 client 包 |
| O3 | Token 存储 | **`sessionStorage` 默认**；取消“仅在此标签页记住”即严格内存模式；`localStorage` 仍禁止 |
| O4 | 技术栈 | **Vite + React + TypeScript** |
| O5 | Runtime/Settings | **延后**；本批不做独立 Runtime/Settings 页 |
| O6 | Persona 写操作 | **仅 create**；生命周期写入不在 E1 |
| O7 | 订阅范围 | **默认全部可访问**；首版不在 UI 收窄 Persona 订阅 |
| O8 | C2 旧句 | **确认 API-only**；PLAN §5.2 C2 旧句已窄修为只经 Daemon API |
| O9 | 浏览器目标 | **最新 Chromium/Firefox**；Safari 不在本批验收 |
| O10 | 生产托管 | **非本批**；由 SH-012 或后续批决定 |

---

## 14. 【事实】非目标

- P3 认知、记忆编织、记忆固化；MEM-WEAVER / MEM-CONSOLIDATION 仍 DRAFT。
- 生产 Daemon 托管静态资源。
- 多用户、角色、细粒度 Persona 权限、SSO。
- Archive 审计/原文/密文查询。
- 直接 SQLite、文件系统、Migration。
- 修改 Daemon / contracts / runtime / persistence。
- v1 行为改变或 v1 迁移。
- 完整 Settings/诊断/导出/运维面板。
- 把 CA-OPEN-15 / CA-OPEN-16 写成已关闭。

---

## 15. 【本次建议】风险与缓解

| 风险 | 缓解 |
|---|---|
| Token 被 XSS 窃取 | `sessionStorage` 默认＋严格内存模式；无第三方脚本；CSP；不写 DOM/日志 |
| 旧 Snapshot 覆盖新 Push | staging + pending + H+C6 原子提交；不得逐页合并 |
| 把未校准状态显示为 live | `calibrated` 显式；缺 H/C6/scope 不提交；UI 标注“校准中” |
| C6 成员变化误判 | 独立 C6 版本/epoch；不匹配即暂停；不把 exit 当 Event status 删除 |
| 单 Persona gap 拖垮全连接 | 局部 Pull；B 独立；只有连接级故障才关闭 |
| 重连风暴/慢客户端 | 指数退避+jitter；1013 不立即重连；上限 |
| Vite 代理改变 Host | 直连 18700，不使用改 Host 的代理 |
| HTTP/WS 数据混用 | WS 只表达当前投影；HTTP 历史单独缓存，不互相删除 |

---

## 16. 参考

- `docs/adr/ADR-003-ca-open-15-websocket-state-sync.md`（Accepted + Clarification）
- `docs/architecture/TRUST-BOUNDARIES.md` §5.1
- `docs/architecture/MODULES.md` §1/§4
- `docs/architecture/OVERVIEW.md` §3/§8/§9
- `docs/reviews/CA-OPEN-15-WSV2-ACCEPTANCE.md`
- `docs/reviews/CA-OPEN-16-SH010-ACCEPTANCE.md`
- `packages/contracts/src/ws/v2.ts`
- `apps/soul-daemon/src/api/ws-v2.ts`
- `docs/PLAN.md` §5.2 C2（遗留表述，见 §10）
