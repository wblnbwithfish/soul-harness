# @soul-harness/adapter-sdk

为外部适配器提供刺激校验、随机 nonce、能力令牌客户端，以及 SH-013 E8 的主观读取、编码提案、单条事实检索和出境过滤。当前为开发预览版，仓库构建产物与已发布预览包可能不同。

SDK 的仓内依赖只有 `@soul-harness/contracts`。客户端经本机 HTTP 访问 Daemon，不读取 SQLite、Archive、密钥账本或 Daemon 内部模块。能力令牌由 Daemon 签发和验证，客户端不持有生产 Registry。测试替身 `createInMemoryAdapterRegistry` 不签发凭证、不持久化、不参与真实授权。Mock Adapter 保留在 `@soul-harness/adapter-sdk/testing` 子路径。

## 安装

仓库内使用锁文件安装依赖并执行 `pnpm run build`。已发布的预览渠道使用 `npm install @soul-harness/adapter-sdk@half-baked`。本次没有发布 npm 包，使用 E8 时请以此仓库的 SDK 构建产物为准。

## 接入

| 调用 | 本机路由 | 约束 |
| --- | --- | --- |
| `createAdapterClient(...).send(stimulus)` | `POST /v1/stimuli` | 已登记的适配器、人格及来源。沿用入站能力校验 |
| `client.read(request)` | `POST /v1/memory/read` | `memory:read`，只取当前人格激活的主观记忆 |
| `client.associate(input, local)` | `POST /v1/memory/associate` 两次 | S1，单人格 `memory:read`，本地按片段打分，使用限时回执 |
| `client.propose(proposal)` | `POST /v1/memory/propose` | `memory:propose`，原事件、人格版本与代次必须通过提交器校验 |
| `client.readFact(query)` | `POST /v1/factual/gate` | `factual:gate`，模式②，单个记录 ID，Daemon 二次授权并审计 |
| `client.sendSubjective(selection, sink)` | 重新调用 `/v1/memory/read`，再调用显式传入的接收函数 | `memory:read`，同人格、当前文本刺激、显式点选的本次激活片段 |

记忆客户端固定使用 `http://127.0.0.1:18700`。每个实例只绑定一个人格，能力令牌须为适配器令牌。管理令牌不能代替它。客户端预检格式，实际权限、撤销和安全模式由 Daemon 判定。HTTP 请求体上限 64 KiB，响应体上限 2 MiB，主观片段正文合计上限 256 KiB。要求成功响应为 JSON 且包含 `Cache-Control: no-store`。记忆请求超时 5 秒，不自动重试，不跟随重定向。失败写入若已在服务端提交，超时本身不能证明写入未发生。

**兼容性变化**　原刺激客户端与 CLI 的 `--endpoint` 仅接受 IPv4 回环地址 `127.0.0.1` 的 `/v1/stimuli` 路由，可指定本机端口，拒绝凭证、查询串、其他主机和路径。使用原始配置的本机客户端无需修改。SDK 不再把网络、响应解析、时钟或随机源异常附加到错误上。按 `AdapterSdkError.code` 和可选的数字 `status` 处理错误。

## 刺激、提案与选择性出境

以下函数假定调用方已完成本地授权。传入的 `draft` 使用 `text.plain` v1，`text` 是调用方决定编码的必要主观内容。`sink` 是显式授权的接收函数，SDK 不内置供应商或模型密钥。

```ts
import {
  createAdapterClient,
  createAdapterMemoryClient,
  createDelivery,
  type StimulusDraft,
  type SubjectiveSink,
} from '@soul-harness/adapter-sdk';

async function deliver(draft: StimulusDraft, text: string, capability: string, sink: SubjectiveSink) {
  const { stimulus } = createDelivery(draft);
  const { personaId } = stimulus;
  const ingress = createAdapterClient({
    endpoint: 'http://127.0.0.1:18700/v1/stimuli',
    capability,
  });
  const { ack } = await ingress.send(stimulus);
  const client = createAdapterMemoryClient({ personaId, capability });
  const { baseVersion, activeSet } = (await client.read({ personaId })).take();
  const receipt = await client.propose({
    personaId,
    sourceEventId: ack.eventId,
    baseVersion,
    baseEpoch: activeSet.baseEpoch,
    nodes: [{ tempId: 'n1', kind: 'Experience', text }],
    edges: [],
  });
  const [fragmentId] = receipt.fragmentIds;
  if (receipt.status !== 'committed' || !fragmentId) return;
  return client.sendSubjective({
    stimulus,
    request: { personaId, seedNodeIds: receipt.nodeIds },
    fragmentIds: [fragmentId],
  }, sink);
}
```

- `createDelivery` 为一次投递生成独立随机 nonce，不从内容推导。重试入站时复用同一个 `stimulus`，不要重新生成 nonce。只有 Ingress 可设置 `receivedAt`。提案重放沿用原事件，`duplicate` 不表示本次产生了新片段。外部接收端的幂等和留存由调用方负责。
- `read` 默认使用显式种子。省略种子可取版本与代次，需要按图选取时明确指定 `seedMode: 'baseline'`。提案的 `baseEpoch` 使用 **人格代次** `activeSet.baseEpoch`，不要拿节点内容代次代替。服务端拒绝陈旧提案后不要替换代次强行重放旧内容。
- `read` 和 `readFact` 返回进程内一次性句柄。调用 `take()` 转交结果，或在放弃时调用 `dispose()`。消费或释放后不能再次取值。禁止记录、持久化、加入检查点或转储结果。不要在缓存中复用上次读取。
- 刻意检索只可调用 `(await client.readFact({ personaId, recordId })).take()`。返回完整事实，仅供该次本地受限处理。模式①或权限不足时直接失败。SDK 不提供批量事实出境、主观查询回退或将事实编织进主观记忆的接口。

## 可选语义联想

`createAdapterMemoryClient` 返回 `SemanticMemoryClient`，继承原有 `AdapterMemoryClient`。`client.associate({personaId, selection: {seedMode: 'baseline'}, text}, local)` 会将查询和本次允许读取的正文交给调用方明确传入的本地回调。不能将外部网络服务直接用作回调。SDK 和 Daemon 均不下载模型。

`LocalSemanticScorer` 接收查询、只读正文列表、取消信号，按原顺序返回每段的有限强度值数组，范围 [0, 1]。SDK 核对数量、格式和回执，不传查询或向量给 Daemon。每次读取各消耗一次 E6 额度，回调等待 45 秒，超时或非法分数报 `semantic_unavailable`，没有自动重试。并发时同一凭证的新 `prepare` 会替换上一批。

可选的 `acceptAssociationHit(query, passage)` 是 `LocalSemanticScorer` 函数自身的数据属性。使用 [S2 参考实现](../../tools/association-semantic/scorer.mjs)时，将 `localScorer(home)` 返回的函数原样传入。另包一层箭头函数会丢失此属性。完整响应通过 SDK 校验后，回调逐段同步返回布尔值，可能看到仅靠情绪或传播返回、没有打过分的已授权正文。禁止将这些文本交给其他模型、保存、记录或发送。返回 `false` 只会移除本段，结果的 `truncated` 置为 `true`，不会替补、补发请求或改写原有次序。普通打分回调仍可直接使用。

使用 `take()` 取回最多三条候选，或调用 `dispose()` 丢弃。不要将这些候选视为事实或出境许可。见 [使用边界](../../docs/reviews/SH-015-SEMANTIC.md)、[S2 对照与限制](../../docs/reviews/SH-015-DIRECTION.md)和 [SDK 测试](test/association.test.ts)。

## 已知限制与部署责任

- `sendSubjective` 重新鉴权并校验最新的激活集，拒绝未命中、无正文或重复的片段。仅向接收函数传递 `{ stimulus: string, fragments: readonly string[] }`。不复制其余负载、图结构、身份字段或凭证。最多点选 8 个片段，脱敏前后均检查正文 UTF-8 合计不超过 16 KiB，超限拒绝整次交付。
- 过滤规则对检测副本做 Unicode 归一化，检查常见密码、密钥、令牌、金融标识、电话、邮箱和部分个人标识。本机管理凭证与启动码没有固定前缀，因此连续 43 个及以上的 Base64URL 字符会触发遮盖，普通长标识也可能命中。另行识别 Studio 会话前缀。命中字段以 `[REDACTED]` 整段替换，跨字段命中会遮盖对应字段，边界不明时可能遮盖整组。仅返回 `redactedFields` 计数，不记录匹配内容、长度或指纹。
- 确定性过滤可能误报，也可能漏掉上下文线索、罕见格式、分次传输或经过编码的内容。外部适配器必须确认当前刺激、最小必要片段和接收函数可信。SDK 无法约束自行取出的原文、已经交付的副本或人为塞入正文的历史。JavaScript 字符串不提供物理擦除保证。
- 模型密钥由外部适配器保管，POSIX 使用仅所有者可读写的文件，Windows 限制数据目录 ACL。密钥不得进入命令行参数、日志、Daemon 或刺激正文。供应商对输入的留存、训练使用和删除策略须由部署方核实，未经确认应保持本地处理。实际供钥和备份密钥隔离仍待生产验证。

## 验证

在仓库根目录执行以下命令。真实 HTTP 验证需要空闲的本机端口 18700。使用临时数据目录与合成标记，不需要模型密钥。

```sh
pnpm run build
pnpm --filter @soul-harness/adapter-sdk run typecheck
pnpm exec vitest run packages/adapter-sdk/test apps/soul-daemon/test/e8-adapter-memory.test.ts apps/soul-daemon/test/sh015-semantic.test.ts apps/soul-daemon/test/factual-e4-daemon.test.ts
```

[项目仓库](https://github.com/wblnbwithfish/soul-harness) · [E8 边界与回退](../../docs/SH-013-E8-PLAN.md) · LGPL-3.0-only
