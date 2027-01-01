/** Explicit setup only. Run this without access to a daemon, keys or memories. */
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { constants } from 'node:fs';
import { files, readAsset, source, verify } from './assets.mjs';

async function download(file) {
  const response = await globalThis.fetch(new URL(file.path, source), {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: globalThis.AbortSignal.timeout(300000),
  });
  if (!response.ok || !response.body || !response.url.startsWith('https://'))
    throw new Error('asset unavailable');
  const bytes = Buffer.alloc(file.bytes);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > file.bytes) throw new Error('unexpected asset length');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return verify(file, bytes.subarray(0, offset));
}

const [home, local, ...rest] = process.argv.slice(2);
if (!home || !isAbsolute(home) || (local !== undefined && !isAbsolute(local)) || rest.length)
  throw new Error(
    'Supply a new absolute directory, optionally followed by an absolute offline source directory.',
  );
await mkdir(home);
for (const file of ['package.json', 'pnpm-lock.yaml']) {
  await copyFile(
    new URL('./encoder/' + file, import.meta.url),
    join(home, file),
    constants.COPYFILE_EXCL,
  );
}
const dest = join(home, 'assets');
await mkdir(dest);
for (const file of files) {
  const bytes = local ? readAsset(local, file) : await download(file);
  await writeFile(join(dest, file.name), bytes, { flag: 'wx' });
  console.log('Verified', file.name, file.bytes, file.sha256);
}
console.log(
  'Install the isolated dependencies in that directory with pnpm install --frozen-lockfile --ignore-scripts.',
);
