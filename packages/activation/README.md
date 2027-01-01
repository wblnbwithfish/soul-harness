# @soul-harness/activation

SH-013 E6 单次读取和 SH-015 连续联想共用纯内存图计算。相同输入、时间序列和探索种子可复现。

## 边界

- 依赖仅 `@soul-harness/contracts`、`@soul-harness/memory-graph`（MODULES §3）；无 persistence、无文件/网络/模型/日志/HTTP。
- 只处理 ID、代际、枚举和数值特征。没有正文、密钥、持久化缓存或外部模型。
- E6 请求仍通过单次无状态计算读取。SH-015 由受信任的调用方显式建立独立会话，结束时调用 `dispose()`。

## E6 API

- `stepActivation(input)`：纯函数单步；输入 `personaId/baseEpoch/now/dtMs/seeds/graph/params`，返回活跃节点/边、`budgetHit` 与截断标记。
- `createActivationEngine(options?)`：per-persona 易失状态；`step`、`resetPersona`、`invalidateNode`、`dispose`。
- 默认参数（首版，P4 校准）：`maxHops=2`、`hopDamping=0.5`、`halfLifeMs=60000`、`threshold=0.05`、`hubDegreeThreshold=8`、`propagationBudget=256`、`maxVisitedNodes=128`、`maxActiveNodes=20`（可配 1..128）、`maxActiveEdges=64`、`maxActiveFragments=256`、`maxSeeds=20`、`activationMax=2`。
- 公式：`edgeFactor = clamp01(weight) * max(0,gain) * clamp01(confidence) * clamp01(1-decay)`；`hubFactor = degree<=threshold ? 1 : min(1, threshold/degree)`；`contribution = activation(src) * edgeFactor * hopDamping * hubFactor(src)`；同步按跳迭代最多 `maxHops` 跳；阈值以下过滤；结果按 `activation desc, id asc` 确定性排序。
- 惰性衰减：`activation * 0.5^(dtMs/halfLifeMs)`，仅内存状态，不落盘。

## 基准

`pnpm --filter @soul-harness/activation bench`（先构建 dist）运行 `bench/run.mjs`：确定性 1,000 节点 / 5,000 边图、20 种子、2 跳、活跃节点 ≤20；报告 p50/p95/p99/max，p95 门槛 <10ms（Node 24.21.0 干净复跑由独立验收执行）。默认不纳入 `pnpm run check` 避免 CI 硬件波动。

## SH-015 连续联想

`createAssociationSession(graph, { explorationSeed })` 复制单人格的图。每次 `step({ now, semantic?, semanticScores?, emotion?, context?, bindEmotionToEvent? })` 先推进上一帧的有效传播，再接收新线索。`now` 必须是严格递增的毫秒整数。没有新输入时持续推进会自然静息。可省略探索种子关闭随机分支。

`semantic` 用同维非零向量计算余弦。互斥的 `semanticScores` 接受受信任的调用方校准后的 [0, 1] 强度值。两条路径都要验证人格、代次、节点归属、内容代次和唯一性，门槛均为 0.7。数值引擎不接收文本、不加载编码器。跨进程调用方式见 [S1 说明](../../docs/reviews/SH-015-SEMANTIC.md)。

语义与情绪默认独立。两者描述同一件事时可传 `bindEmotionToEvent: true`，优先选择同时符合两条线索的经历。若没有共同命中，尝试保留一条清晰的未标注事件和一条情绪记忆。只有情绪输入时省略开关。

上限、传播顺序和验证方法见 [SH-015 说明](../../docs/reviews/SH-015-ASSOCIATION.md)。纯内存会话无法发现数据库变化。读取真实记忆请使用 runtime 的 `openMemoryAssociation`，它会在计算前后核对快照。调用方负责停止过期会话并丢弃自己的向量和旧输出。
