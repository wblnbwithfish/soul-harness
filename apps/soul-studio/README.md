# Soul Studio

## 本机启动

Windows 便携包解压到当前用户的私有目录后，双击根目录的 `start.bat`。保留一个启动窗口，等浏览器自动进入 **Overview**。首次使用时，点击「创建第一个人格」，填写名称并创建。Studio 会自动订阅事件，无需刷新。如果从其他客户端创建了首个人格，在 Overview 点击「刷新」即可重新订阅。

源码工作区先安装 [项目指定的 Node](../../.nvmrc) 和 pnpm 11.7.0，然后在仓库根目录执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm start
```

下一次只需 `pnpm start`。它会先构建，再启动本机 Daemon 和 Studio。Windows 已构建的工作区可以直接双击 `start.bat`。打包用 `tools\build-portable.bat`，每次生成新的 ZIP，不覆盖运行中的目录。

| 操作或现象 | 处理方式 |
|---|---|
| 刷新页面 | 当前标签页默认保留会话。禁用浏览器存储后只在内存中保留 |
| 误关标签页、会话过期或需要重新登录 | 在启动窗口按回车。新页面登录成功后旧会话会失效 |
| 主动退出 | 点击右上角「断开」。刷新后仍停留在连接页 |
| 停止服务 | 在启动窗口输入 `q` 并按回车，等待进程退出 |
| 启动页过期 | 在启动窗口按回车，使用新打开的页面 |
| 手动访问地址时出现连接页 | 只有本机启动器打开的页面能自动登录。手动入口仍可输入管理 Token |
| 端口被占用 | 两个服务固定使用 `127.0.0.1:18700` 和 `127.0.0.1:18701`。检查是否已经启动，避免同时运行 Vite |
| 浏览器没有打开 | 检查本机 HTML 文件关联。Windows 的旧 IE 关联会尝试使用已安装的 Edge 或 Chrome |
| 换目录后看不到原有数据 | 停止服务，用原账户将 `SOUL_DATA_DIR` 指向原数据目录。保留该目录下的配对标记和同级密钥库。新包默认使用自己目录下的 `data/` |
| 提示本机记忆密钥库不可用 | 检查原账户、Windows PowerShell、目录权限、`data/.memory-vault-id` 及 `data.memory-keys/`，不要删除或覆盖文件。详见[本机密钥说明](../../docs/reviews/D1-LOCAL-MEMORY-KEYS.md) |

一体启动默认设置 `SOUL_DATA_DIR=<根目录>/data`、`SOUL_TASK_MAX_ATTEMPTS=3`、`SOUL_TASK_RETRY_BACKOFF_MS=1000`、`SOUL_LOG_LEVEL=warn`，显式环境变量优先。不要把数据目录放在共享、公开或会被同步的目录中。

## 连接与权限

本机启动器确认两端就绪后打开私有的临时 HTML 文件。它提交 60 秒内有效的一次性随机码。Studio 只接受顶层表单 POST，校验通过后立即消费，兑换、到期或正常退出时清理临时文件。随机码和会话都不经过 URL、Cookie、命令行或日志。异常退出残留的启动文件无法在下次启动时兑换。

临时会话最多 8 小时有效，默认保存在标签页 `sessionStorage`。服务重启、重新登录或成功断开后失效。它只允许查看状态、列出和创建 Persona、查看 Persona 详情与 Event 元数据，以及接入 WS v2。其它管理接口仍需管理凭证，适配器仍需自己的能力凭证。前端不接触数据库或 Archive。

独立开发时，先运行 [Daemon](../soul-daemon/README.md)，再运行 `pnpm --filter @soul-harness/soul-studio dev`，访问 `http://127.0.0.1:18701`。手动连接使用数据目录内的 `api.token`，具有完整管理权限。取消「仅在此标签页记住」后刷新需要重新输入。请勿在聊天、工单或截图中分享此文件内容。

## 验证

- 运行 `pnpm exec vitest run apps/soul-daemon/test/studio-launch.test.ts apps/soul-studio/test` 检查会话范围、过期、存储和界面行为。
- 运行 `pnpm --filter @soul-harness/soul-studio run test:e2e` 验证真实 Daemon、SQLite 和浏览器。前一组使用 Vite 预览，后一组 [local-launch.scenario.ts](e2e/local-launch.scenario.ts) 独占两个端口，在 Windows 调用 `start.bat`。测试设置 `SOUL_STUDIO_OPEN_BROWSER=0`，由 Playwright 打开同一份临时页面，避免启动桌面浏览器。
