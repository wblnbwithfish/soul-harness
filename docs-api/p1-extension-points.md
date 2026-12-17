# P1 Runtime 骨架 — 扩展点

> **状态**：当前已实现（SH-005–SH-009）。
> **边界**：P1 无认知循环；Scheduler Handler Map 为空；HTTP/Health 在 SH-009 后实现。
> **签名以代码为准**：具体函数签名见 `apps/soul-daemon/src/` 与 `packages/runtime/src/`。

## Daemon 生命周期

### `startDaemon(config)`

- **用途**：启动 Daemon，执行配置→数据目录→单实例锁→Persona Recovery→Runtime Recovery→Ingress→Scheduler 装配。
- **约定**：
  - `RECOVERING` 阶段真实执行 `normalizeCrashedPersonas` + `recoverRuntime`；incomplete 时 fail closed（抛 `recovery_incomplete`，不建 Scheduler）。
  - `READY` 阶段创建 Ingress + Scheduler 并 start。
  - 空库启动到 `RUNNING`。
  - `bootId` 与锁文件 `bootToken` 完全一致。
- **反模式**：不假设 HTTP/Health 可用（P1 无）；不假设 Scheduler 可派发任务。

### `stopDaemon(daemon)`

- **用途**：优雅关闭 Daemon。
- **约定**：
  - 关闭顺序：ingress → `scheduler.stop()` → `Store.close()` → `lock.release()`。
  - `Store.close()` 失败时**保留 Instance Lock**（D-E4-LOCK-1）。
  - 不强制取消在途 Handler；不声称有界关闭。
- **反模式**：不声称超时强制关闭。

## Persona 生命周期

### `createPersonaLifecycle(...)`

- **用途**：装配 Persona 生命周期管理（create / start / suspend / resume / stop）。
- **约定**：
  - `autoStarted=false`：不自动启动 Persona。
  - 状态转换：`created → running → suspended → stopped`。
  - 管理 Bearer 保护。
- **反模式**：不引入认知 Handler；不声称任务派发。

## Ingress

### `createIngress(...)`

- **用途**：装配进程内 P1 Ingress（接受归一化事件）。
- **约定**：
  - SH-008E 时 `acceptsInput=false`（无 transport）；SH-010 后为 `available_adapter_http`。
  - 不代表已能接收外部真实输入（需 SH-010 capability）。
- **反模式**：不假设有外部 transport（SH-010 前）。

## Scheduler

### `createScheduler(...)`

- **用途**：装配 Scheduler（空 Handler Map）。
- **约定**：
  - `handlerKinds=0`，`taskDispatch=unavailable_no_handlers`。
  - 不派发真实任务。
- **反模式**：不声称可派发任务；不注册未授权 Handler。

## Store

### `openMigratedStore(dataDir)`

- **用途**：打开 SQLite 数据库（自动迁移）。
- **约定**：
  - 单写者协调（Instance Lock）。
  - 迁移顺序：0001→0006（含 adapter registry 0005、audit 0006）。
  - `PRAGMA` 安全约束（禁止 `BEGIN/COMMIT/ROLLBACK` 于回调）。
- **反模式**：不直接绕过迁移修改 Schema。

---

## 变更历史

| 日期 | 变更 | 影响 |
|---|---|---|
| 2026-12-18 | 初始梳理 | P1 扩展点：Daemon / Persona / Ingress / Scheduler / Store |