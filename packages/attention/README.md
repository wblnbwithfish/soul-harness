# @soul-harness/attention

Soul Harness 最小注意门禁（SH-013 E5 · DP2 = A）。

## 状态

**半成品（half-baked）**：仅提供 E5 编码门禁所需的最小判定；不是完整注意算法、认知循环或唤醒模型。

## 负责什么

- 使用**事件信封非内容元数据**（`adapterId` / `source` / `salience` / 时间 / 是否有会话）＋受信任配置规则，返回闭集注意结果：
  `not_evaluated` / `ignored` / `queued` / `partially_aware` / `fully_aware` / `forced_control`。
- 提供编码门禁闭集：`ENCODE_ATTENTION_OUTCOMES = ['partially_aware', 'fully_aware', 'forced_control']` 与 `isEncodingAttentionOutcome`。
- 默认普通已接受外部刺激判 `partially_aware`，使 E5 `编码提交器（提交器侧）` 的真实 E2E 可走通；`ignored` / `queued` / `forced_control` 只能由受信任配置规则或调用方显式策略产生。

## 不负责什么

- 不读取刺激正文、事件正文、缓冲内容；`AttentionEnvelopeMeta` 没有正文字段，测试用 getter 证明不触碰 `text`。
- 不做模型调用、不访问 SQLite、不调度任务、不暴露 HTTP。
- 不实现完整注意算法、优先级、唤醒等级或认知循环。
- 不写 `attention_outcome`（写入由 Daemon 经 persistence `events.setAttentionOutcome` 完成）。

## 公开接口

```ts
import {
  createAttentionGate,
  evaluateAttention,
  isEncodingAttentionOutcome,
  ENCODE_ATTENTION_OUTCOMES,
  DEFAULT_ATTENTION_OUTCOME,
  AttentionError,
} from '@soul-harness/attention';

const gate = createAttentionGate({
  defaultOutcome: 'partially_aware',
  rules: [{ adapterId: 'trusted', outcome: 'forced_control' }],
});
gate.evaluate({
  adapterId: 'trusted',
  source: 'trusted.chat',
  salience: 0,
  receivedAt: 1_731_700_000_000,
  occurredAt: null,
  hasSession: true,
}); // 'forced_control'
```

依赖仅 `@soul-harness/contracts`（不依赖 persistence / runtime / memory-graph）。

## 诚实限制

- `not_evaluated` 不可作为配置结果或默认值；门禁不产生该结果。
- 规则匹配顺序为声明顺序，规则至少指定 `source` 或 `adapterId` 之一；空规则回落默认值。
- 本包不持久化判定结果、不提供多来源仲裁或置信度评分。
