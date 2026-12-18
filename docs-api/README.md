# Soul Harness — 插件 / 扩展点文档

> **状态**：维护中。每完成一个大阶段（P1/P2/P3…）追加对应扩展点，不重写。
> **边界**：插件只做协议边界（R1.5 §3.2/§3.3），不承载认知；不读取 Database/Archive；主观内容不进入任何日志、事件元数据或 Adapter 输出。

## 入口

| 阶段 | 文档 | 说明 |
|---|---|---|
| P1 Runtime 骨架 | [p1-extension-points.md](p1-extension-points.md) | Daemon 生命周期、Persona、Ingress、Scheduler、Store |
| P2 事件接入与 WS | [p2-extension-points.md](p2-extension-points.md) | Adapter SDK、Stimulus 入站、WS v2 客户端、Studio |
| P3 认知（DRAFT/未启动） | [p3-extension-points.md](p3-extension-points.md) | 记忆、思维循环、任务 Handler——占位 |

## 插件开发指南

见 [plugin-guide.md](plugin-guide.md)。

## 维护约定

- **追加，不重写**：新扩展点加一节；接口变更加 `## 变更历史`。
- **真实**：只写当前代码里真实存在的扩展点；未实现的不写。
- **约定优先**：每个扩展点写清楚"能做什么、不能做什么、为什么"。
- **示例可运行**：示例必须是当前可运行的最小片段。

---

**维护记录**

| 日期 | 阶段 | 变更 |
|---|---|---|
| 2026-12-18 | 初始 | 骨架建立；P1+P2 扩展点梳理；P3 占位 |