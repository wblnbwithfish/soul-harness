# 记忆编织器设计（意识渲染分层管线）
# 记忆编织器设计（意识渲染分层管线）

| 字段 | 内容 |
| :--- | :--- |
| **文档编号** | ADR-MEM-WEAVER-001（沿用已提交文件名；编号规范见 W-OPEN-07） |
| **状态** | DRAFT v2（重写稿，整体替换 2026-12-11 版；未接受，不得据此实现） |
| **阶段归属** | P5 认知层（依赖 P3 记忆网络与 activation；两者当前均 DRAFT/未实现） |
| **关联模块** | cognition（承载方）、activation、memory-graph、models、runtime（编排） |
| **起草** | 独立架构审查员 |
| **日期** | 2026-12-20 |

> **待按 P3-MEMORY-PLAN 冻结决议修订/被取代（2026-12-20）；当前仍 DRAFT v2，未接受，不得据此实现。**

## 0.1 与已签 ADR-MEM-ARCH-001 / MODE-001 对齐（仍 DRAFT）

本文仍为 **DRAFT v2，未接受**，不得据此实现；以下仅是安全模式对齐说明，不改变本文 DRAFT 状态。

- **模式①（默认，主观遗忘）**：渲染只从 attention/activation 已选出的主观 `memory-graph` 片段读取；**不得读取完整事实存储**，完整事实库在模式①不存在/不可启用；真实遗忘按 P0。
- **模式②（完整记录）**：主观路径不变；可在通过模式/读取闸门校验后，经 `factual-record` 读取完整事实（`ADR-MEM-MODE-001` D5/M-6）；仍受有限视角、预算、降级约束，**不得变成全量注入**。读取须 AEAD 解密并写访问审计（日志无明文/正文）。
- **两模式均不得经 Sealed Archive、模型或日志旁路**；R1–R4 不变；模式②只放宽经闸门的完整事实读取。模式切换与数据处置按 MODE-001 D6。本文的 `cognition → factual-record` 依赖只在模式②读取路径使用；具体接口随 P3 E0 冻结。

## 0. 重写声明（v1 勘误）

v1 含以下失实内容，本版全部移除：
1. 引用不存在的 `docs/architecture/cognitive-architecture-r1.md`；
2. 虚构模块名 Memory Network / Immediate Cognition / Activation Engine / Context Assembler；
3. 虚构明文列 `narrative_summary` 与自由文本 `emotion_tag`；
4. 硬编码节点/关系枚举（实际为开放注册表）；
5. 润色器直连模型端点（绕过 models 包）。

**证据基线**：`docs/architecture/MODULES.md` §2/§3；`docs/architecture/DATA-MODEL.md` §4/§4.2/§6.1/§7；
`docs/architecture/TRUST-BOUNDARIES.md` R2/§4；`docs/PLAN.md` §3（R01/R02/R03）、§8（H03/H12/H13/H15）、§9；
`docs/architecture/AI-DEVELOPMENT-RULES.md` §3/§8/§10。

## 1. Context

- MODULES.md §2 已将"意识渲染（ActivatedMemorySet → 有限视角）"划归 `cognition`。本 ADR 是该职责的内部实现设计。按 MODE-001，MODULES §3 已增补 `cognition → factual-record`（仅模式②完整事实读取）；本文不新增其他模块或其他跨模块依赖。
- PLAN R01/R02 要求持续自发联想与并行动态激活；H15 要求仅靠意义、情绪或情境即可激活相关经历。渲染是激活结果进入模型的唯一通道（TRUST-BOUNDARIES §4：模型读主观记忆"仅经渲染结果"）。
- Owner 讨论决议（口头，非仓库既有决议）：分层编织；纯代码层保底；小模型润色为可配置项、默认关闭；渲染输出受预算约束。

## 2. Decision

### D1 定位与命名
"Memory Weaver" 仅为 cognition 包内渲染管线的组件名。对外接口属于 cognition 的"线程管理、渲染"职责范围。

### D2 输入契约（对齐真实 Schema）
- 输入为 activation `step(dt)` 产出的**内存活跃集**（MODULES §3）。`activation_states` 表是易失缓存、可重建、非权威（DATA-MODEL §4），渲染不得以其为权威来源。
- 节点主观正文经 memory-graph 公开读取接口获得**解密后的片段**（`payload_enc` / `memory_fragments.content_enc`）。解密接口与密钥归属未定（见 W-OPEN-01；persistence 的密钥指针尚未交付）。
- 节点字段以 `memory_nodes` 实际列为准：`kind`（开放注册表）、`lifecycle`、`emotion_json`（数值向量+枚举标签）、`subjective_time`、`source_impression`（按 §4.2 定案形态）。**不存在明文叙事摘要列**；"叙事摘要"是编码期生成、以密文存储的主观正文，渲染期解密使用。
- 活跃集必须携带 `personaId` 与 `baseEpoch`。

### D3 Layer 1：纯代码渲染（必选）
1. 排序：激活分降序；同分按近期优先。确定性、幂等：同输入同输出。
2. 连接模板按**已注册的关系类型**查表（初始注册表由 P3 contracts 决定，DDL 注释示例：Episodic/Semantic/Emotional）；未注册/未知类型走中性模板，不得抛错。
3. 零新增事实：只使用解密片段与枚举标签，不生成新内容。
4. 有限视角预算：输出长度受配置约束，超限按激活分截断低分节点。此为**输入侧渲染预算**，与 PLAN §9"不以固定 Token 限额截断质量"（针对模型输出侧）不冲突；边界澄清见 W-OPEN-04。
5. 输出 `RenderedMemoryView { text, sourceNodeIds, truncated, personaId, baseEpoch }`：
   - **仅存在于进程内存**，供本次模型调用使用；
   - 禁止写入日志、检查点、`tasks.payload_json`、`events.summary`（DATA-MODEL §3.1 原文旁路禁令）；
   - 禁止作为权威记忆提交（R2）。

### D4 Layer 2：可选润色（默认关闭）
1. 经 `models.propose(kind=渲染润色, input=骨架)` 调用；供应商与档位由 models 质量分层决定，cognition 不自持端点。
2. 输出必须过 contracts JSON Schema 校验（AI-DEVELOPMENT-RULES §十条禁止第 4 条）。
3. 护栏：超时（建议 ≤2s，待实测）、失败、长度比超限（建议 ≤2.0）→ 降级为 Layer 1 输出，记录结构化原因码（不含内容）。
4. 润色结果**只是渲染文本**，永不写回记忆；若未来允许"润色结果固化为记忆"，必须另走提案-提交器全链并新开 ADR。

### D5 生命周期与纪元门禁
- 仅 `lifecycle ∈ {ACTIVE, FADING}` 的节点可渲染；`ERASURE_PENDING / ERASED` 一律排除。
- `baseEpoch` 低于当前 Persona epoch 的活跃集整体丢弃（DATA-MODEL §6.1 第 3 条；H13）。
- 渲染严格按 persona 隔离（H12）。已遗忘内容在渲染输出中命中数必须为 0（H03 金丝雀）。

### D6 情绪上下文
cognition 与 activation 的允许依赖均不含 personality（MODULES §3）。情绪共振所需的当前情绪状态由 **runtime 编排时作为输入参数传入**，不得新增依赖边。若未来需要直连，先改 MODULES 再实现。

### D7 降级
空活跃集 → 空视图；节点正文缺失/解密失败 → 跳过该节点并记结构化警告（不含内容）；任何渲染故障不得阻塞认知循环，最坏情况以无记忆注入继续。

## 3. Consequences

- 正面：渲染路径零权威写入、可降级、可金丝雀测试；与既有模块边界零冲突。
- 代价：Layer 1 表现力受模板限制；Layer 2 增加时延与成本（默认关闭以控险）。
- 性能目标（**建议值，未实测**）：Layer 1 在 ≤20 节点时 <10ms；需结合 PLAN §9 激活 Tick 5–20Hz 实测校准。
- 测试要求（AI-DEVELOPMENT-RULES §8）：
  - 单元：确定性/截断/未知关系类型/空集；
  - 集成：真实 SQLite 读取节点（禁 mock）；
  - 安全：H03 金丝雀（遗忘后渲染命中=0）、H12 双人格隔离、H13 迟到活跃集丢弃；
  - 润色：Schema 负例 fixtures、超时/失败降级路径。

## 4. 被否决的备选

| 备选 | 否决理由 |
| **文档编号** | ADR-MEM-WEAVER-001（沿用已提交文件名；编号规范见 W-OPEN-07） |
| **状态** | DRAFT v2（重写稿，整体替换 2026-12-11 版；未接受，不得据此实现） |
| **阶段归属** | P5 认知层（依赖 P3 记忆网络与 activation；两者当前均 DRAFT/未实现） |
| **关联模块** | cognition（承载方）、activation、memory-graph、models、runtime（编排） |
| **起草** | 独立架构审查员 |
| **日期** | 2026-12-20 |

## 0. 重写声明（v1 勘误）

v1 含以下失实内容，本版全部移除：
1. 引用不存在的 `docs/architecture/cognitive-architecture-r1.md`；
2. 虚构模块名 Memory Network / Immediate Cognition / Activation Engine / Context Assembler；
3. 虚构明文列 `narrative_summary` 与自由文本 `emotion_tag`；
4. 硬编码节点/关系枚举（实际为开放注册表）；
5. 润色器直连模型端点（绕过 models 包）。

**证据基线**：`docs/architecture/MODULES.md` §2/§3；`docs/architecture/DATA-MODEL.md` §4/§4.2/§6.1/§7；
`docs/architecture/TRUST-BOUNDARIES.md` R2/§4；`docs/PLAN.md` §3（R01/R02/R03）、§8（H03/H12/H13/H15）、§9；
`docs/architecture/AI-DEVELOPMENT-RULES.md` §3/§8/§10。

## 1. Context

- MODULES.md §2 已将"意识渲染（ActivatedMemorySet → 有限视角）"划归 `cognition`。本 ADR 是该职责的内部实现设计，**不新增模块、不新增跨模块依赖**（MODULES §3 依赖表保持不变）。
- PLAN R01/R02 要求持续自发联想与并行动态激活；H15 要求仅靠意义、情绪或情境即可激活相关经历。渲染是激活结果进入模型的唯一通道（TRUST-BOUNDARIES §4：模型读主观记忆"仅经渲染结果"）。
- Owner 讨论决议（口头，非仓库既有决议）：分层编织；纯代码层保底；小模型润色为可配置项、默认关闭；渲染输出受预算约束。

## 2. Decision

### D1 定位与命名
"Memory Weaver" 仅为 cognition 包内渲染管线的组件名。对外接口属于 cognition 的"线程管理、渲染"职责范围。

### D2 输入契约（对齐真实 Schema）
- 输入为 activation `step(dt)` 产出的**内存活跃集**（MODULES §3）。`activation_states` 表是易失缓存、可重建、非权威（DATA-MODEL §4），渲染不得以其为权威来源。
- 节点主观正文经 memory-graph 公开读取接口获得**解密后的片段**（`payload_enc` / `memory_fragments.content_enc`）。解密接口与密钥归属未定（见 W-OPEN-01；persistence 的密钥指针尚未交付）。
- 节点字段以 `memory_nodes` 实际列为准：`kind`（开放注册表）、`lifecycle`、`emotion_json`（数值向量+枚举标签）、`subjective_time`、`source_impression`（按 §4.2 定案形态）。**不存在明文叙事摘要列**；"叙事摘要"是编码期生成、以密文存储的主观正文，渲染期解密使用。
- 活跃集必须携带 `personaId` 与 `baseEpoch`。

### D3 Layer 1：纯代码渲染（必选）
1. 排序：激活分降序；同分按近期优先。确定性、幂等：同输入同输出。
2. 连接模板按**已注册的关系类型**查表（初始注册表由 P3 contracts 决定，DDL 注释示例：Episodic/Semantic/Emotional）；未注册/未知类型走中性模板，不得抛错。
3. 零新增事实：只使用解密片段与枚举标签，不生成新内容。
4. 有限视角预算：输出长度受配置约束，超限按激活分截断低分节点。此为**输入侧渲染预算**，与 PLAN §9"不以固定 Token 限额截断质量"（针对模型输出侧）不冲突；边界澄清见 W-OPEN-04。
5. 输出 `RenderedMemoryView { text, sourceNodeIds, truncated, personaId, baseEpoch }`：
   - **仅存在于进程内存**，供本次模型调用使用；
   - 禁止写入日志、检查点、`tasks.payload_json`、`events.summary`（DATA-MODEL §3.1 原文旁路禁令）；
   - 禁止作为权威记忆提交（R2）。

### D4 Layer 2：可选润色（默认关闭）
1. 经 `models.propose(kind=渲染润色, input=骨架)` 调用；供应商与档位由 models 质量分层决定，cognition 不自持端点。
2. 输出必须过 contracts JSON Schema 校验（AI-DEVELOPMENT-RULES §十条禁止第 4 条）。
3. 护栏：超时（建议 ≤2s，待实测）、失败、长度比超限（建议 ≤2.0）→ 降级为 Layer 1 输出，记录结构化原因码（不含内容）。
4. 润色结果**只是渲染文本**，永不写回记忆；若未来允许"润色结果固化为记忆"，必须另走提案-提交器全链并新开 ADR。

### D5 生命周期与纪元门禁
- 仅 `lifecycle ∈ {ACTIVE, FADING}` 的节点可渲染；`ERASURE_PENDING / ERASED` 一律排除。
- `baseEpoch` 低于当前 Persona epoch 的活跃集整体丢弃（DATA-MODEL §6.1 第 3 条；H13）。
- 渲染严格按 persona 隔离（H12）。已遗忘内容在渲染输出中命中数必须为 0（H03 金丝雀）。

### D6 情绪上下文
cognition 与 activation 的允许依赖均不含 personality（MODULES §3）。情绪共振所需的当前情绪状态由 **runtime 编排时作为输入参数传入**，不得新增依赖边。若未来需要直连，先改 MODULES 再实现。

### D7 降级
空活跃集 → 空视图；节点正文缺失/解密失败 → 跳过该节点并记结构化警告（不含内容）；任何渲染故障不得阻塞认知循环，最坏情况以无记忆注入继续。

## 3. Consequences

- 正面：渲染路径零权威写入、可降级、可金丝雀测试；与既有模块边界零冲突。
- 代价：Layer 1 表现力受模板限制；Layer 2 增加时延与成本（默认关闭以控险）。
- 性能目标（**建议值，未实测**）：Layer 1 在 ≤20 节点时 <10ms；需结合 PLAN §9 激活 Tick 5–20Hz 实测校准。
- 测试要求（AI-DEVELOPMENT-RULES §8）：
  - 单元：确定性/截断/未知关系类型/空集；
  - 集成：真实 SQLite 读取节点（禁 mock）；
  - 安全：H03 金丝雀（遗忘后渲染命中=0）、H12 双人格隔离、H13 迟到活跃集丢弃；
  - 润色：Schema 负例 fixtures、超时/失败降级路径。

## 4. 被否决的备选

| 备选 | 否决理由 |
| :--- | :--- |
| 长上下文全量注入 | Owner 明确否决；与"有限视角"职责冲突 |
| 日记式摘要注入 | 有损压缩；摘要若明文落盘违反 §3.1/§4.2 |
| 独立 Weaver/Context Assembler 模块 | 违反 MODULES §2（渲染已属 cognition） |
| 润色器直连端点 | 绕过 models 路由与用量/失败记录 |
| 明文 narrative_summary 列 | 违反加密设计与 §4.2 审查清单 |

## 5. 未决问题
| 长上下文全量注入 | Owner 明确否决；与"有限视角"职责冲突 |
| 日记式摘要注入 | 有损压缩；摘要若明文落盘违反 §3.1/§4.2 |
| 独立 Weaver/Context Assembler 模块 | 违反 MODULES §2（渲染已属 cognition） |
| 润色器直连端点 | 绕过 models 路由与用量/失败记录 |
| 明文 narrative_summary 列 | 违反加密设计与 §4.2 审查清单 |

## 5. 未决问题

| 编号 | 问题 | 状态 |
| :--- | :--- | :--- |
| W-OPEN-01 | 解密接口与主观记忆密钥归属（persistence 密钥指针未交付）；渲染明文的生命周期边界 | 待定，P3 前置 |
| W-OPEN-02 | 初始关系模板集合与多语言 | 待定 |
| W-OPEN-03 | 润色档位选择与本地 0.5B 是否可胜任（Owner 判断：服从性差；需实测） | 待定 |
| W-OPEN-04 | 渲染预算与 PLAN §9"不以固定 Token 限额截断质量"的边界澄清 | 待 Owner 裁决 |
| W-OPEN-05 | 活跃集节点上限（建议 ≤20，待 activation 传播预算定案后校准） | 待定 |
| W-OPEN-06 | 渲染结果是否允许易失缓存（仅内存、随 epoch 失效） | 待定 |

## 6. 实施门槛

P3/P5 均 DRAFT/未启动；DATA-MODEL §3 明令"不要提前建记忆表"。