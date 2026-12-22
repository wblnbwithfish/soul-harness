# @soul-harness/activation

SH-013 E6 数值扩散激活引擎（纯内存、只读、确定性）。

## 边界

- 依赖仅 `@soul-harness/contracts`、`@soul-harness/memory-graph`（MODULES §3）；无 persistence、无文件/网络/模型/日志/HTTP。
- 只处理节点/边 ID、lifecycle、contentEpoch 与数值权重；**不读取片段/节点正文**、不写任何权威表或 `activation_states`。
- 不实现认知策略、入口选择、随机探索、编织渲染、巩固/遗忘；读 API 在 runtime 中用单次无状态 step，P4 连续状态可复用 `createActivationEngine().step(dt)`。

## API

- `stepActivation(input)`：纯函数单步；输入 `personaId/baseEpoch/now/dtMs/seeds/graph/params`，返回活跃节点/边、`budgetHit` 与截断标记。
- `createActivationEngine(options?)`：per-persona 易失状态；`step`、`resetPersona`、`invalidateNode`、`dispose`。
- 默认参数（首版，P4 校准）：`maxHops=2`、`hopDamping=0.5`、`halfLifeMs=60000`、`threshold=0.05`、`hubDegreeThreshold=8`、`propagationBudget=256`、`maxVisitedNodes=128`、`maxActiveNodes=20`（可配 1..128）、`maxActiveEdges=64`、`maxActiveFragments=256`、`maxSeeds=20`、`activationMax=2`。
- 公式：`edgeFactor = clamp01(weight) * max(0,gain) * clamp01(confidence) * clamp01(1-decay)`；`hubFactor = degree<=threshold ? 1 : min(1, threshold/degree)`；`contribution = activation(src) * edgeFactor * hopDamping * hubFactor(src)`；同步按跳迭代最多 `maxHops` 跳；阈值以下过滤；结果按 `activation desc, id asc` 确定性排序。
- 惰性衰减：`activation * 0.5^(dtMs/halfLifeMs)`，仅内存状态，不落盘。

## 基准

`pnpm --filter @soul-harness/activation bench`（先构建 dist）运行 `bench/run.mjs`：确定性 1,000 节点 / 5,000 边图、20 种子、2 跳、活跃节点 ≤20；报告 p50/p95/p99/max，p95 门槛 <10ms（Node 24.21.0 干净复跑由独立验收执行）。默认不纳入 `pnpm run check` 避免 CI 硬件波动。

## 限制

- 数值随机探索/P4 多焦点策略未实现；仅数值引擎，不代表"记忆功能/认知循环已完成"。
- 图快照由调用方提供并受调用方扫描上限约束；不做内容/密钥/向量处理。
