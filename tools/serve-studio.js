/**
 * Static-only by default. --launch accepts a single-use local form POST after
 * the co-located daemon is ready. Ordinary navigation always gets a clean SPA.
 */
import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const HOST = '127.0.0.1';
const PORT = 18701;
const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' http://127.0.0.1:18700 ws://127.0.0.1:18700; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

async function serve() {
  const root = await realpath(join(ROOT, 'apps/soul-studio/dist'));
  const index = await readFile(join(root, 'index.html'), 'utf8');
  let login;
  const server = createServer(
    { requestTimeout: 10_000, headersTimeout: 10_000 },
    async (req, res) => {
      function send(status, content = '', type = 'text/plain') {
        res
          .writeHead(status, { ...HEADERS, 'Content-Type': type + '; charset=utf-8' })
          .end(content);
      }
      try {
        if (req.headers.host !== `${HOST}:${PORT}`) return send(403);
        if (req.method === 'POST' && login !== undefined) {
          if (req.url === '/local/connect') {
            const session = await login.redeem(req);
            if (session === null)
              return send(403, '启动链接无效或已过期。请在启动窗口按回车重新打开 Studio。');
            const html = index.replace(
              '<head>',
              `<head><meta name="soul-studio-session" content="${session}">`,
            );
            return send(200, html, 'text/html');
          }
          if (req.url === '/local/disconnect') return send(login.disconnect(req) ? 204 : 403);
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(405);
        if (req.url === '/' || req.url === '/index.html') return send(200, index, 'text/html');
        // The SPA uses hash routes. Only its generated assets need to be public.
        if (!/^\/assets\/[A-Za-z0-9_-]+\.(?:js|css)$/u.test(req.url)) return send(404);
        const file = await realpath(join(root, req.url));
        if (!file.startsWith(root + sep)) return send(403);
        return send(
          200,
          await readFile(file),
          extname(file) === '.js' ? 'text/javascript' : 'text/css',
        );
      } catch {
        return send(404);
      }
    },
  );
  server.listen(PORT, HOST);
  await once(server, 'listening');
  if (!process.argv.includes('--launch')) {
    process.stdout.write(`Studio UI: http://${HOST}:${PORT}\n`);
    return;
  }
  try {
    const { runLocalStudio } = await import('../apps/soul-daemon/dist/studio/start.js');
    await runLocalStudio(
      ROOT,
      (launch) => {
        login = launch;
      },
      process.env.SOUL_STUDIO_OPEN_BROWSER !== '0',
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

serve().catch((error) => {
  const message =
    error?.code === 'EADDRINUSE'
      ? '端口 18701 已被占用。如果已启动，请在原窗口按回车重新打开 Studio。'
      : error?.code === 'memory_vault_unavailable'
        ? '本机记忆密钥库不可用。请使用原 Windows 账户，检查数据目录及其同级的 .memory-keys 目录。请勿删除或覆盖密钥文件。'
        : 'Studio 启动失败，请检查 Node 版本、构建产物、数据目录和端口 18700。';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
