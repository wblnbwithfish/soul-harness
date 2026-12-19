# ADR-MEM-ARCH-001 — 「主观记忆图谱存储决议」
| 字段 | 内容 |
|---|---|
| 状态 | 已接受（Accepted，Owner 2026-12-20 签署） |
| 关联 | TRUST-BOUNDARIES.md（§2/§3 R1-R4/§5.4/§6.1/§6.2/§11）、MODULES.md、DATA-MODEL.md、ADR-001/002/003（冻结）、ADR-MEM-MODE-001（双模式）、ADR-MEM-WEAVER/CONSOLIDATION-001 |
| 起草 | 独立架构审查员（基于 Owner 2026-12-19 确认的双层召回愿景） |
| 解决 | 完整事实存储归属由 ADR-MEM-MODE-001 解决；主观记忆存储/激活归属由 P3 设计细化。 |

## 1. 背景
Owner 愿景：正常聊天注入像人——会忘、有主观偏移；但 agent 若愿意，可主动检索自己完整的事实记忆。
此愿景要求区分"主观召回"与"事实底账"，并决定记忆图谱存储归属（原 A/B 之争）。

## 2. 决议
- D1 存储归属：主观记忆图谱存 Daemon SQLite（密文）
- D2 边界澄清：Daemon 静态持有主观记忆密文片段（§6.1 允许形态），按遗忘流程销毁密钥（§11）。存储≠认知处理≠日志；日志/trace/dump 禁明文（§6.2）。
- D3 主观记忆：（memory-graph）可失真、可真实遗忘（memory-dynamics 销毁内容密钥，§11；旧密文不可解）；召回偏移来自 attention/activation 选择性激活。完整事实是否持久存储由 ADR-MEM-MODE-001 安全模式决定（模式②持久；模式①无完整事实库）。
- D4 双层召回：双安全模式与完整事实检索以 ADR-MEM-MODE-001 为准（模式①主观编织／模式②完整事实检索）。
- D5 模块归属：Daemon＝主观记忆存储＋只读 API；认知在外部适配器；完整事实读取闸门见 MODE-001/M6。

## 3. 与冻结边界一致性
- ADR-001 独立运行时、Daemon 纯基础设施：守住（Daemon 仅存储/读取，无认知/LLM/出境）。
- TRUST-BOUNDARIES R2（模型只交 Proposal）＋§2 Subjective Mind 域；LLM/认知在外部适配器（MODULES：cognition 不直连 Archive）：守住（LLM 在外部适配器）。
- TRUST-BOUNDARIES §6.1（明文禁长期存储）＋§6.2（金丝雀：日志/trace/dump/错误体命中=0）：守住（禁的是日志，非存储；D2 明确）。


## 4. 实施前置（仍须冻结/设计）
- C-OPEN-06 隐私过滤层（脱敏）设计冻结。
- W-OPEN-01..05、C-OPEN-01..02 其余未决。
- 激活扩散算法本体＋归属细节；刻意检索 action 的契约设计。
- 记忆数据模型（P3）＋只读记忆 API 契约。


## 5. 效力
本决议签署冻结后，WEAVER/CONSOLIDATION 据此修订；P3 E0 方可设计。
签署前任何模块不得据此实现。

## 6. Owner 签署
| 角色 | 姓名 | 结论 | 日期 |
|---|---|---|---|
| Owner | wblnn | 通过 | 2026-12-20 |

## 7. 勘误附页（2026-12-20）

本附页仅澄清 C-OPEN 编号，不改变 D1–D5 实质。

- 原 §4 的“C-OPEN-03 隐私过滤层（脱敏）设计冻结”是撞号误引；已更正为 **C-OPEN-06＝隐私过滤层**；**C-OPEN-03＝TTL 核实/微批次窗口定量**（CONSOLIDATION v2 编号）。
- 其余 C-OPEN 编号以 `docs/P3-MEMORY-PLAN.md` §10.1 映射为准；本勘误不改变任何决议内容。
