# SH-013 E7.R1 遗忘安全验收记录

本记录对应 [R10 §6](SH-013-E7-R1-PLAN.md) 的 C-01～C-20，供检查实现和复现测试。Owner 在交接书中确认了以下边界，覆盖 R10 里当时的待裁决标记。本记录不代替合并或发布签署。

## 适用范围

- **OD-18=A**。Daemon 只持久化 `checkpoint` 位，不装配易失向量缓存或词法会话。没有派生对象时记录 `not_applicable`。已有的独立向量缓存 API 保留，C-16 在该库验证隔离，同时验证 HTTP 不查询它。
- **OD-19=A**。按账本中的人格、主观域和精确指针销毁密钥。重试不会扫描整个域做失效。
- **OD-20=A**。运行状态放在内部 `DaemonStatus.maintenance` 和受限的结构化日志。公开 `/v1/status`、HTTP 响应和错误码保持不变。
- **OD-21=A**。内容与有效账本行不一致时，整笔遗忘事务回滚。

沿用 R1-A 的接收代次、B1 的领取及结算协议、B2 的每行密钥独占和人格隔离。迁移仍为 0001～0015。只操作临时测试数据库。[存量审计](SH-013-E7-R1-B2-P0-AUDIT.md) 仍为 **NOT_VERIFIED**。发现真实存量库后，迁移或写入前须重新只读审计。

## 如何判断一次遗忘的结果

1. 提交前失败时，内容、墓碑、账本、后处理和代次一起回滚。
2. 提交后，旧内容已从权威库删除。按密钥、派生对象、WAL 检查点的顺序独立尝试清理。仅检查点失败返回 503，密钥或派生步骤失败返回 500。此时重发遗忘请求会再次推进代次，恢复应由持久任务驱动。
3. 读取在解密前和释放全部临时句柄后复核 `epoch/version`。截至最后一次复核，已提交的代次变化会使整个活跃集作废。仅版本变化时最多重取一次。此前已发送的响应无法撤回。
4. K-A 密钥仅驻留进程内存。进程重启后，默认 provider 对不存在的旧密钥返回 `false`，按既有协议完成结算。生产密钥托管、备份密钥隔离、外部副本和介质物理擦除均不在本次保证范围。

## 验收矩阵

下表的测试入口可在 [持久化](../packages/persistence/test/)、[记忆动力学](../packages/memory-dynamics/test/)、[记忆图](../packages/memory-graph/test/)、[运行时](../packages/runtime/test/) 和 [Daemon](../apps/soul-daemon/test/) 中查找。

| 编号 | 可观察的断言 | 测试入口 |
| --- | --- | --- |
| C-01 | 内容、激活、逐节点墓碑、退役账本、后处理和人格代次在同一事务更新，写入共用时间戳 | [C.1 事务](../packages/persistence/test/r1c1-forget-transaction.test.ts) C-01、C1-11、C1-12 |
| C-02 | 缺行、归属冲突、非 active 行、异常指针或孤立行都使整笔事务回滚 | C.1 事务 C-02a～C-02f |
| C-03 | 入队失败不留下部分删除或退役 | C.1 事务 C-03 |
| C-04 | 多个提交前中断点回滚，真实子进程在生产事务中被强制终止后重开验证 | C.1 事务 C-04 两项 |
| C-05 | 未知人格无写入，HTTP 返回 404 | C.1 事务 C-05、[HTTP 映射](../apps/soul-daemon/test/r1c4-memory-forget-http.test.ts) |
| C-06 | 第二次主动遗忘再次递增 epoch 和 version，保留上一代任务 | C.1 事务 C-06 |
| C-07 | 不更改 staged、abandoned、事实域及其他人格的记录 | C.1 事务 C-07、C1-09 |
| C-08 | D3 步骤不互相短路，记录完整失败集合，结算与实际执行分别验证 | [提交后编排](../packages/memory-dynamics/test/r1c4-post-commit.test.ts)、[回调边界](../packages/memory-dynamics/test/r1c-r2-callback-boundaries.test.ts) |
| C-09 | 部分失败保留已提交删除，返回固有错误信封，成功响应不加字段 | HTTP 映射 D-05～D-14 |
| C-10 | 已退役和孤儿密钥可回收，失效后崩溃留下 destroying，租约到期后新一代幂等结算 | [精确销毁](../packages/memory-dynamics/test/r1c2-key-destruction.test.ts)、[C.5 调度](../apps/soul-daemon/test/r1c5-maintenance.test.ts)、[C.7 崩溃](../apps/soul-daemon/test/r1c7-recovery.test.ts) |
| C-11 | 领取、续租、持久退避、拒绝旧代写入、最后一步条件删除 | [后处理](../packages/memory-dynamics/test/r1c3-aftercare-worker.test.ts) W-01～W-12、C.7 崩溃 |
| C-12 | 启动与运行期共用领取资格，遵守退避，HTTP 就绪不等积压排空 | [精确领取](../packages/persistence/test/r1c-exact-claim.test.ts)、C.5 调度 |
| C-13 | 重复启动只创建一套调度，启动失败和关闭先停调度，取消失败后迟到回调无效 | C.5 调度、C.7 崩溃 |
| C-14 | 提交后未清理即崩溃，启动对账中再次崩溃，重开后任务可续跑，墓碑、epoch 和 version 保持 | C.7 崩溃 C-14/18 |
| C-15 | 真实 E5 写入和 E6 召回，显式与基线读无旧数据。解密中第二连接提交遗忘也不返回旧明文 | [C.6 读取](../apps/soul-daemon/test/r1c6-read-isolation.test.ts)、[读取服务](../packages/runtime/test/memory-read-service.test.ts) |
| C-16 | 在关闭回调执行前撤销旧句柄，重入查询也失败。指纹、密钥或嵌入失败时隔离，重建期间失效不会重新发布旧片段。健康计数仅包内可见。HTTP 仍从权威库读取 | [独立缓存](../packages/memory-graph/test/r1c6-cache-isolation.test.ts)、C.6 读取 |
| C-17 | 旧密钥暂时仍可用时已无旧读取。新一代写入后重试只废弃旧指针，新内容和其他人格仍可解密 | 精确销毁 K-08、K-09、K-12、C.6 读取 |
| C-18 | 真实读事务阻塞 TRUNCATE 后保留任务，到期重试。截断成功但结算前崩溃也能恢复 | 后处理 W-08～W-11、C.6 读取、C.7 崩溃 |
| C-19 | 维护日志白名单、金丝雀、长期失败告警及内部健康采样，公开状态不暴露维护字段 | C.5 调度、HTTP 映射、C.6 读取、C.7 崩溃 |
| C-20 | R1-A、B1、B2、原 E7、缓存一致性、并发回归和按包名消费 | `r1a-event-epoch`、`r1b1`、`r1b2`、`r1b2r3-race`、`e7-memory-forget`、`tools/consumer-check` |

## 故障注入与复现

[C.7 子进程](../apps/soul-daemon/test/fixtures/r1c7-crash.mjs) 使用构建产物，在真实事务提交、密钥失效或 WAL 从非空截断到零字节后同步发出标记。父进程核对 PID，发送 `SIGKILL` 并等待 `close`，再扫描测试库和残留 WAL、重开同一个库。启动对账由新进程的真实 Daemon 和首轮定时器执行。测试时钟分别落在租约等值、超过租约一毫秒、退避到期前一毫秒和到期时刻。没有修改生产超时或直接写入任务状态。

WAL 截断之后，结算事务可以再次写入元数据帧。因此同时检查截断发生时的文件、重启后的账本和后处理、旧行不可见性、金丝雀及新一代解密结果。单独扫描文件无法证明删除。

使用仓库锁定的 Node.js 24.21.0 和 pnpm 11.7.0。在仓库根目录运行，真实 Daemon 测试使用固定的本地端口 18700。

```sh
pnpm run format:check
pnpm run lint
pnpm run typecheck
pnpm run build
pnpm test
pnpm --filter @soul-harness/soul-studio run test:e2e
pnpm run check:consumer
git diff --check
```

## 分阶段验证记录

- C.5 提交 `cda4532` 在 [GitHub 合并验证](https://github.com/wblnbwithfish/soul-harness/actions/runs/52185936448) 中通过 1,896 项测试、Studio 6 项和 consumer 检查。此前的 Runtime T10 与 Studio M2 已由 [独立修复 #8](https://github.com/wblnbwithfish/soul-harness/pull/8) 处理。
- C.6 修复前，解密中提交遗忘的真实 HTTP 测试收到旧明文，两个版本重取测试也失败。修复后的 `938641c` 通过 [Linux 全仓验证](https://github.com/wblnbwithfish/soul-harness/actions/runs/52187223719)，共 1,901 项及 Studio 6 项。
- 独立缓存的 5 个新增用例在修复前全部失败。修复后，Windows 重建全部 13 个构建目标，C.5～C.7、读取服务、原遗忘及索引回归 8 个文件共 48/48 通过，含 3 个真实进程恢复用例。
- Windows 在加入最后的缓存测试前运行全仓 1,904 项，通过 1,893 项，`api-token.test.ts` 的 9 个 POSIX 专属用例按原配置跳过。`notification-retention.test.ts` 和 `stimuli.test.ts` 各有 1 项超过默认 5 秒，原样单独复跑两个文件 19/19 通过。没有调整全局超时、删减断言或改 CI 配置。最新整仓结果以对应 PR 的提交和工作流为准。
- `fd9a651` 的 [Linux 分支验证](https://github.com/wblnbwithfish/soul-harness/actions/runs/52188906685) 和 [合并验证](https://github.com/wblnbwithfish/soul-harness/actions/runs/52189000958) 均通过 1,910 项、Studio 6 项和 consumer 检查。Windows 同一提交全仓 1,895 通过、9 跳过、6 失败，Studio 6/6。失败包括适配器轮换、刺激接入和三处持久化测试超时，以及轮换重叠期收到 401。原样复跑 5 个文件 40/40 通过。
- 补充验证在固定端口上运行两个真实进程，复现了旧测试夹具可能误认已有实例的问题。现在在等待就绪前登记清理，要求本次子进程报告匹配 PID 的启动记录。第二个进程必须因 HTTP 监听失败退出，第一个进程仍响应自己的 PID。相关 6 个文件通过 12/12。独立缓存补充关闭回调重入与公开接口检查，修正前 2 项均失败，修正后含原有索引一致性回归共 17/17 通过。
