# @soul-harness/soul-studio

Soul Studio 的最小 E1 shell：**HTTP-only**，用于连接本地 Daemon、查看状态、Personas 与 Event 元数据。

- 只经 Daemon HTTP API（`127.0.0.1:18700`）；
- 不读数据库/Archive，不持有认知状态；
- 不含 WebSocket v2 客户端（E2/E3）；
- 不含生产静态托管或 bootstrap。

## 开发

```bash
pnpm --filter @soul-harness/soul-studio dev
```

Dev server: `http://127.0.0.1:18701`（Daemon Origin allowlist 已包含）。

## Token

连接页粘贴管理 Bearer。默认保存到当前标签页的 `sessionStorage`；取消“仅在此标签页记住”即严格内存模式。Token 不进入 URL、Cookie、`localStorage` 或错误展示。

## 页面

- Overview：`/v1/status` 与 `/v1/health/*`
- Personas：列表、create、详情
- Events：按 Persona 的列表与详情（仅 Event 元数据）

## 边界

`pnpm run check` 运行 typecheck 与测试。测试覆盖 API 错误映射、Bearer header、Token 存储、无 WebSocket/DB/Archive 依赖。
