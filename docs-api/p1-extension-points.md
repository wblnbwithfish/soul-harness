# P1 Runtime 骨架 — 扩展点

> **状态**：当前已实现（SH-005–SH-009）。
> **边界**：P1 无认知循环；Scheduler Handler Map 为空；HTTP/Health 在 SH-009 后实现。
> **生产公开面优先**：只列生产类/导出。测试中的 `startDaemon` / `stopDaemon` / `openMigratedStore` 是测试便利 helper，**非对外扩展面**。
> **签名以代码为准**：见 `apps/soul-daemon/src/`、`packages/runtime/src/`、`packages/persistence/src/`。

## Daemon（`SoulDaemon` 类）

- **生产入口**：`apps/soul-daemon` 进程入口（`main.ts` → `dist/main.js`），装配由 `SoulDaemon` 类驱动。
- **公开方法**（`apps/soul-daemon/src/daemon.ts`）：
  - `SoulDaemon.start(): Promise<StartReport>`
  - `SoulDaemon.stop(reason?: string): Promise<StopReport>`
- **注**：`test/` 的 `startDaemon` / `stopDaemon` 是进程测试 helper（spawn `dist/main.js`），非生产公开面。
- **启动约定**：`RECOVERING` 执行 `normalizeCrashedPersonas` + `recoverRuntime`，incomplete 时 fail closed（不建 Scheduler）；`READY` 建 Ingress + Scheduler 并 start；空库到 `RUNNING`；`bootId` == 锁 `bootToken`。
- **关闭顺序（`#shutdown`）**：
  1. API drain（`#beginApiDrain`）
  2. ingress close（`#closeIngress`）
  3. `scheduler.stop()`（`#stopScheduler`）
  4. notifications stop（`#stopNotifications`：dispatcher + retention）
  5. API close（`#closeApi`：HTTP/WS server）
  6. `Store.close()` → `lock.release()`（`#releaseStoreAndLock`）
  - `Store.close()` 失败时**保留 Instance Lock**（D-E4-LOCK-1）；不强制取消在途 Handler，不声称有界关闭。

## Persona 生命周期（`createPersonaLifecycle`，runtime 导出）

- **7 个状态（大写）**：`CREATED` / `STARTING` / `RUNNING` / `SUSPENDED` / `STOPPING` / `STOPPED` / `FAILED`。
- **合法转换（`planSteps`）**：
  - `start`：`CREATED` / `STOPPED` → `STARTING` → `RUNNING`（其余拒绝）
  - `suspend`：`RUNNING` → `SUSPENDED`
  - `resume`：`SUSPENDED` → `RUNNING`
  - `stop`：`STOPPED` → 幂等 no-op；`STOPPING` → `STOPPED`；其余 → `STOPPING` → `STOPPED`（**所有状态含 `FAILED` 均可 stop**）
  - `normalize`（崩溃恢复）：非本 boot 的 `STARTING`/`STOPPING` → `STOPPED`；`FAILED` 及其他状态不动；**不自动 start**
- **`FAILED` 不能直接 `start`**：需先 `stop` 归 `STOPPED`，再显式 `start`。
- `autoStarted=false`；管理 Bearer 保护。
- **反模式**：不引入认知 Handler；不声称任务派发。

## Ingress

- **生产装配**：daemon 用 `createDaemonIngress`（`apps/soul-daemon`）；runtime 层为 `createStimulusIngress`（`packages/runtime`）。**无 `createIngress` 导出。**
- **约定**：SH-008E 时 `acceptsInput=false`（无 transport）；SH-010 后 `available_adapter_http`。

## Scheduler（`createScheduler`，runtime 导出）

- `handlerKinds=0`，`taskDispatch=unavailable_no_handlers`；不派发真实任务。
- **反模式**：不声称可派发；不注册未授权 Handler。

## Store（`openStore` + `migrate`，persistence 导出）

- **生产 API**：`openStore(options)` + `migrate(...)`（`packages/persistence`）。`openMigratedStore` 仅 `test/helpers/fixture.ts`（无参），**非生产 API**。
- 单写者 Instance Lock；`withRead` / `withWrite`；`PRAGMA` 安全约束（回调内禁 `BEGIN/COMMIT/ROLLBACK`）。
- **迁移（真实文件，0001–0006 齐全）**：
  - `0001_init_core`
  - `0002_event_notifications`
  - `0003_notification_dispositions`
  - `0004_subscriber_audit_grace`
  - `0005_adapter_registry`
  - `0006_adapter_registry_audit`
  - 注：**0004 存在**（subscriber audit grace）；"0004 缺失"为误报。

---

## 变更历史

| 日期 | 变更 | 影响 |
|---|---|---|
| 2026-12-18 | 初始梳理 | P1 扩展点 |
| 2026-12-18 | 准确性修正 | Persona 补全 7 态大写状态机；Daemon 改 `SoulDaemon.start/stop`；ingress 改 `createDaemonIngress`；Store 改 `openStore+migrate`；关闭顺序补 notifications/API close；迁移列真实 6 文件（含 0004） |