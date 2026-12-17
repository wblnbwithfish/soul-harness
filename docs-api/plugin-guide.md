# Soul Harness 插件开发指南

> **状态**：维护中。约定、模式、反模式。
> **边界**：插件不承载认知（R1.5 §3.2/§3.3）；不读取 Database/Archive；不记录主观内容。

## 核心约定

### 1. 插件只做协议边界

插件是**协议适配器**，不是业务逻辑。它：
- 把外部事件以 `soul.stimulus.input.v1`（外部输入格式）提交；Daemon 归一化为内部 `soul.stimulus.v1` 进入 Ingress；
- 通过 `soul.ws.v2` 消费已提交事件状态；
- 不直接读写 Database/Archive；
- 不注入认知决策、不修改 Persona 状态。

### 2. 数据流单向

```
外部事件(soul.stimulus.input.v1) → Adapter SDK 校验 → POST /v1/stimuli
  → Daemon 归一化(soul.stimulus.v1) → Ingress → events → WS v2 → 消费者
```

- **入站**：Adapter 只能提交 `soul.stimulus.input.v1`，不注入状态。
- **出站**：消费者只能读取事件元数据（status / personaId / eventId），不读取正文/主观内容。

### 3. 生命周期明确

- **注册**：通过管理 API（**管理 Bearer**）或代码装配（PersonaLifecycle / Ingress / Scheduler）。
- **启动**：`start()` 后接受输入；`stop()` 后拒绝输入。
- **关闭**：`close()` 释放资源；**不强制取消在途任务**。

### 4. 错误处理

- **固定错误码**：不抛自由文本；用 `code` 字段（如 `statement_blocked`、`rate_limited`、`forbidden_scope`）。
- **不回显秘密**：错误消息不含 token、capability、正文。
- **审计可查**：关键操作记录到日志/审计表，但不记录主观内容。

### 5. Adapter SDK 职责边界

- Adapter SDK **只做入站**：stimulus 校验、nonce 生成、用已有 capability 提交（见 `packages/adapter-sdk` client）。
- **SDK 不签发 capability**；capability 的签发/轮换/吊销走 adapters 管理路由（管理 Bearer）。

## 反模式（禁止）

| 反模式 | 为什么禁止 |
|---|---|
| 插件直接读写 SQLite | 破坏 Persistence 边界（R1.5 §3.3） |
| 插件注入 Persona 状态 | Persona 生命周期只由 PersonaLifecycle 管理 |
| 插件绕过 capability 直接调 stimuli | 破坏安全边界（R1.5 §3.4） |
| 插件用 SDK 签发 capability | 签发属管理面（管理 Bearer），SDK 仅入站 |
| 插件记录主观内容到日志 | 违反日志约束（R1.5 §9.4） |
| 插件假设 Handler Map 非空 | Scheduler Handler 当前为空；`taskDispatch=unavailable_no_handlers` |

## 变更历史格式

每个扩展点文档末尾维护一张变更历史表，格式如下（示意）：

| 日期 | 变更 | 影响 |
|---|---|---|
| YYYY-MM-DD | adapters 管理路由新增 capability 吊销 | 支持吊销已签发 capability |


---

**维护记录**

| 日期 | 变更 |
|---|---|
| 2026-12-18 | 初始：约定、模式、反模式 |
| 2026-12-18 | 准确性修正：注册用管理 Bearer；SDK 仅入站不签发；外部刺激格式为 `soul.stimulus.input.v1` |