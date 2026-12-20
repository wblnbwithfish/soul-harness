import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../apps/soul-studio/dist', import.meta.url)));
const PORT = 18701;
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    const rel = pathname === '/' ? '/index.html' : pathname;
    let file = resolve(ROOT, `.${rel}`);
    if (file !== ROOT && !file.startsWith(ROOT + sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden');
      return;
    }
    let data;
    try {
      data = await readFile(file);
    } catch {
      if (extname(rel) !== '') {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
        return;
      }
      file = join(ROOT, 'index.html');
      data = await readFile(file);
    }
    res.writeHead(200, {
      'Content-Type': types[extname(file).slice(1)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Internal Server Error');
  }
});

server.on('error', (error) => {
  console.error(`Studio server error (${error?.code ?? 'UNKNOWN'}): ${error?.message ?? error}`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => console.log(`Studio UI: http://127.0.0.1:${PORT}`));
