# SH-013 记忆网络工程核验

本文记录仓库内可复现的实现与测试。设计基线见 [P3 冻结计划](../P3-MEMORY-PLAN.md)，阶段标准见 [总计划](../PLAN.md)。SH-014 仍单列为集成验收。本文不代签 Owner 决议、独立安全审查或生产可用性。

## 运行基线

| 合入基线 | 实际验证 | 证据 |
| --- | --- | --- |
| [E7.R1](https://github.com/wblnbwithfish/soul-harness/pull/11) `ec5dcf2` | 真实遗忘、按人格读取隔离、启动与进程崩溃恢复 | [C-01～C-20 映射及边界](../SH-013-E7-R1-ACCEPTANCE.md) |
| [E7C](https://github.com/wblnbwithfish/soul-harness/pull/12) `167fbab` | Linux 172 个文件、1,952/1,952，Windows 1,943 通过、9 项平台跳过。Studio 6/6，跨包验证通过 | [主线 CI](https://github.com/wblnbwithfish/soul-harness/actions/runs/52300646872) 和 [观察窗口规则](../SH-013-E7C-PLAN.md) |
| [E8](https://github.com/wblnbwithfish/soul-harness/pull/13) `cf07dad` | Linux 176 个文件、2,018/2,018，Windows 2,009 通过、9 项平台跳过。Studio 6/6，跨包验证通过 | [试合并 CI](https://github.com/wblnbwithfish/soul-harness/actions/runs/52360674363) 和 [适配器边界](../SH-013-E8-PLAN.md) |

## 真实链路

- [提案提交](../../apps/soul-daemon/test/e5-memory-encode.test.ts) 和 [只读接口](../../apps/soul-daemon/test/e6-memory-read.test.ts) 走真实 HTTP、SQLite、加密及激活路径。事件重放不新增节点。E6 仅匹配本次激活的片段，受请求预算和人格代次约束。空种子与主动选择基线种子分别处理。
- [SDK 与 Daemon](../../apps/soul-daemon/test/e8-adapter-memory.test.ts) 只用公开协议构造刺激、接收入站事件、取得版本与代次、提交提案、重新读取。检查本机 HTTP 接收端的实际请求、日志、运行中和关闭后的数据目录。未授权的人格、已撤销的能力、失效片段和遗忘前的提案均不能重新交付旧内容。
- [双模式闸门](../../apps/soul-daemon/test/factual-e4-daemon.test.ts) 验证明示告知、单条完整事实及授权边界。模式②同一适配器同时持有事实与主观读取权限时，完整事实仍不进入主观查询或出境载荷。切回模式①后，原闸门请求被拒绝。
- [巩固与衰退](../../packages/memory-dynamics/test/e7c-consolidation.test.ts) 和 [Runtime 确认](../../packages/runtime/test/memory-read-service.test.ts) 验证显式开启、逐次确认、完整观察、去重、版本与代次。普通读取不隐式写库。窗口不完整时放弃结算。迁移与进度的中断窗口见 [持久化事务测试](../../packages/persistence/test/e7c-consolidation.test.ts)。

### 单种子多关系对照

在同一次真实投递中写入五个节点和三条有向边，仅用节点甲作为入口。节点戊与甲含相同关键词，图中无路径。丙与甲共享关键词且有直接弱关联。丁不共享关键词，通过乙可达。按照当前默认增益 1、衰减 0.1、每跳阻尼 0.5、置信度 1，预期结果如下。

| 节点 | 路径 | 权重 | 激活值 | 限制为 3 个节点 |
| --- | --- | --- | --- | --- |
| 甲 | 唯一入口 | — | 1 | 保留 |
| 乙 | 甲 → 乙，Causal | 1 | 0.45 | 保留 |
| 丁 | 甲 → 乙 → 丁，第二条为 Temporal | 1、1 | 0.2025 | 保留 |
| 丙 | 甲 → 丙，Semantic | 0.2 | 0.09 | 截去 |
| 戊 | 无关联 | — | 未激活 | 不返回 |

断言完整结果排序和边类型、截断后的节点与片段、重复读取一致性、反向不可达，以及受限出境。只点选丁时接收端仅取得当前刺激与丁的文本。点选被截去的丙会失败。执行显式遗忘后，旧入口返回新代次的空图。该场景验证当前数值扩散，不包含未来的认知策略或自然语言理解。

Windows 本地在 `cf07dad` 上追加上述测试（测试提交 `d8c414c`）。`pnpm exec vitest run apps/soul-daemon/test/e8-adapter-memory.test.ts apps/soul-daemon/test/factual-e4-daemon.test.ts` 实际通过 2 个文件、4/4 个场景。Daemon 类型检查和两个文件的 ESLint 通过。保留全局与适配器限流，未修改生产代码。

## 隐私与恢复范围

| 对照项 | 已有证据 | 仍需独立核实 |
| --- | --- | --- |
| H03 遗忘 | [库与备份恢复](../../packages/memory-dynamics/test/memory-dynamics.test.ts)、[缓存撤销](../../packages/memory-graph/test/r1c6-cache-isolation.test.ts)、[进程终止与 WAL 恢复](../../apps/soul-daemon/test/r1c7-recovery.test.ts) | 临时库和内存供钥下的恢复。生产密钥托管、备份密钥分离及真实存量库尚未核实 |
| H05 记忆差异 | 主观读取与单条事实闸门分离，回忆不会绕到 Archive | 完整用户纠错、矛盾与不确定性的交互仍需后续认知功能验证 |
| H12 人格隔离 | [跨连接遗忘、延迟销毁和其他人格读取](../../apps/soul-daemon/test/r1c6-read-isolation.test.ts) 以及 E8 交叉凭证与片段拒绝 | 各宿主的会话、排队和外部留存仍需按部署场景验证 |
| H13 过期结果 | E5 拒绝过期提案，E7C 拒绝过期确认，E8 出境前发起新读取 | 模型或音频输出的完整取消、已交付副本撤回不在这些断言中 |
| H16 重复经历 | 提案幂等，巩固不写新来源或事实证据 | 想象、梦境和完整信念更新流程尚未启用 |
| H17 Archive 隔离 | SDK 只用本机接口，不持有 Archive 或 SQLite 读接口 | 不据此推断生产进程、文件句柄及操作系统级权限已物理隔离 |

[隐私过滤测试](../../packages/adapter-sdk/test/e8-subjective.test.ts) 包含 19 组样例的 386 种两段切分。仅提供规则覆盖证据，不保证所有自然语言、罕见格式或特殊编码都能识别。未使用外部模型。部署方还需核实接收端授权、模型密钥保护和供应商留存策略。

[真实存量库审计](../SH-013-E7-R1-B2-P0-AUDIT.md) 仍为 **NOT_VERIFIED**。没有对用户数据执行迁移、回放、遗忘或备份恢复。停用巩固观察和适配器新增调用不恢复已提交的指标或已遗忘的数据。已升级库保留迁移 0016 与对应的结构校验。
