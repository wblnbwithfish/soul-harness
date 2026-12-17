# P1 Runtime 骨架 — 扩展点

> **状态**：当前已实现（SH-005–SH-009）。
> **边界**：P1 无认知循环；Scheduler Handler Map 为空；HTTP/Health 在 SH-009 后实现。
> **生产公开面优先**：本文只列生产装配/进程入口。测试中出现的 `startDaemon` / `stopDaemon` 等是进程测试便利 helper（spawn `dist/main.js`），**不是对外扩展面**。
> **签名以代码为准**：见 `apps/soul-daemon/src/` 与 `packages/runtime/src/`。

## Daemon 进程入口与装配（生产公开面）

- **生产入口**：`apps/soul-daemon` 的进程入口（`main.ts` → 编译 `dist/main.js`），由进程启动驱动装配；不是某个供外部调用的 `startDaemon()` 函数。
- **装配序列**：配置 → 数据目录 → 单实例锁 → Persona Recovery → Runtime Recovery → Ingress → Scheduler。
- **启动约定**：
  - `RECOVERING` 真实执行 `normalizeCrashedPersonas` + `recoverRuntime`；incomplete 时 fail closed（抛 `recovery_incomplete`，不建 Scheduler）。
  - `READY` 创建 Ingress + Scheduler 并 start。
  - 空库启动到 `RUNNING`；`bootId` 与锁文件 `bootToken` 完全一致。
- **关闭约定**：
  - 顺序：ingress → `scheduler.stop()` → `Store.close()` → `lock.release()`。
  - `Store.close()` 失败时**保留 Instance Lock**（D-E4-LOCK-1）。
  - 不强制取消在途 Handler；不声称有界关闭或超时强制关闭。
- **扩展方式**：通过配置与装配注入，不直接调用测试用 `startDaemon/stopDaemon`（后者仅测试 spawn 便利）。

## Persona 生命周期（生产装配函数）

### `createPersonaLifecycle(...)`

- **用途**：装配 Persona 生命周期管理（create / start / suspend / resume / stop）——生产装配函数，非测试 helper。
- **约定**：
  - `autoStarted=false`：不自动启动 Persona。
  - 状态转换：`created → running → suspended → stopped`。
  - 管理 Bearer 保护。
- **反模式**：不引入认知 Handler；不声称任务派发。

## Ingress（生产装配函数）

### `createIngress(...)`

- **用途**：装配进程内 P1 Ingress（接受归一化事件）。
- **约定**：
  - SH-008E 时 `acceptsInput=false`（无 transport）；SH-010 后为 `available_adapter_http`。
  - 不代表已能接收外部真实输入（需 SH-010 capability）。
- **反模式**：不假设有外部 transport（SH-010 前）。

## Scheduler（生产装配函数）

### `createScheduler(...)`

- **用途**：装配 Scheduler（空 Handler Map）。
- **约定**：
  - `handlerKinds=0`，`taskDispatch=unavailable_no_handlers`。
  - 不派发真实任务。
- **反模式**：不声称可派发任务；不注册未授权 Handler。

## Store（生产装配函数）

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
| 2026-12-18 | 初始梳理 | P1 扩展点：Daemon 进程入口 / Persona / Ingress / Scheduler / Store |
| 2026-12-18 | 准确性修正 | `startDaemon/stopDaemon` 为测试 helper，改以生产进程入口/装配表述 |