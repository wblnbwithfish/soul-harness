# @soul-harness/perception

Soul Harness 最小感知门禁（SH-013 E5 · DP2 = A · S6 = C-A）。

## 状态

**半成品（half-baked）**：只做选择性编码判定、微批次窗口计算与会话清理服务入口；不保存正文、不实现完整感知规范化或内容理解。

## 负责什么

1. **选择性编码判定**：`createPerceptionService().handleAccepted(meta)` 接收已接受刺激的信封元数据（**无正文字段**），通过注入的注意门（`evaluateAttention`）得到注意结果，调用注入端口写 `attention_outcome`；只有 `partially_aware` / `fully_aware` / `forced_control` 才排入 `stimulus.encode` 任务。
2. **微批次窗口（DP4 = A）**：`computeEncodeSchedule({ receivedAt, expiresAt, now })`：
   - 使用**实际 TTL**（`expiresAt - receivedAt`），不硬编码 60s；
   - `windowMs = min(30_000, floor(TTL/2))`；
   - `scheduledAt = min(now + windowMs, expiresAt - 1)`，恒严格 `< expiresAt`。
3. **端口注入**：`writeAttentionOutcome`、`enqueueEncodeTask`、`closeSessionResources` 全部由装配层（Daemon/runtime）提供；本包不直接访问 SQLite、runtime、Scheduler 或 HTTP。
4. **会话关闭服务入口**：`clearSession({ personaId, sessionId })`（S6）。它通过 `closeSessionResources` 端口调用 Ingress 的会话关闭路径（清理 TTL 缓冲正文、按 `expired(ttl_expired)` 标记事件、触发可选 `onSessionClosed` 钩子取消排队/暂停的编码任务并解除等待器）。**没有新增 HTTP 路由**。
5. **任务默认值**：`ENCODE_TASK_KIND = 'stimulus.encode'`、`ENCODE_TASK_PRIORITY = 0`、`ENCODE_WINDOW_MAX_MS = 30_000`。
6. **失败隔离**：写注意结果返回 `false`（事件已非 `accepted`）时不排任务；`enqueueEncodeTask` 抛错被捕获并返回 `enqueueFailed: true`，不使已提交刺激失败；事件已超过 TTL 时不写注意结果、不排任务。

## 不负责什么

- 不读正文、不存正文、不写数据库；依赖仅为 `@soul-harness/contracts`（注意门通过结构化端口注入，不依赖 `@soul-harness/attention` 包）。
- 不创建私有队列；只经端口使用 `tasks` 表与既有 Scheduler。
- 不实现会话关闭的生产调用入口：`clearSession` 是服务入口，当前无生产路径自动调用它（诚实限制，见下）。

## 公开接口

```ts
import {
  createPerceptionService,
  computeEncodeSchedule,
  ENCODE_TASK_KIND,
  isEncodeEligibleOutcome,
  PerceptionError,
} from '@soul-harness/perception';
```

## 诚实限制（SH-013 E5）

- **无生产会话关闭入口（S6）**：`clearSession` 服务入口与 Ingress 可选钩子已落地，但当前 Daemon 没有生产 HTTP/生命周期路径自动触发会话关闭；测试经真实服务入口验证。
- **派生索引刷新为显式 no-op（S5）**：不写任何常驻明文索引/FTS/向量；索引与检索归 E6。
- **无持久 memory Outbox（S3 = O-A）**：提交后仅进程内回调/元数据日志，不写持久通知表。
- **适配器版本来源待 E6（DP7）**：本包不感知 baseVersion/baseEpoch；提交器使用提案构造值（当前即 persona 行版本/epoch）。
- 本包不声称"认知循环/记忆功能/遗忘已完成"；仅配合 E5 `编码提交器（提交器侧）`。
