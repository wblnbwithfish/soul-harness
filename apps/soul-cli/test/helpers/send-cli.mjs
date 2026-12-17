#!/usr/bin/env node
/**
 * E3 test-only runner: invokes the real soul-cli `runCli` entry in a child
 * process. Capability is read from the environment by the CLI; it is never put
 * on this process's command line.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const main = await import(pathToFileURL(resolve(import.meta.dirname, '../../src/main.ts')).href);

let capturedStdout = '';
let capturedStderr = '';
let httpStatus = null;
const code = await main.runCli(process.argv.slice(2), {
  env: process.env,
  stdout: (text) => {
    capturedStdout += text;
  },
  stderr: (text) => {
    capturedStderr += text;
  },
  fetch: async (url, init) => {
    const response = await globalThis.fetch(url, init);
    httpStatus = response.status;
    return response;
  },
});
process.stderr.write(capturedStderr);
if (code === 0) {
  const line = capturedStdout.trim().split(/\r?\n/u).at(-1) ?? '{}';
  const ack = JSON.parse(line);
  process.stdout.write(
    `${JSON.stringify({ httpStatus, eventId: ack.eventId, status: ack.status })}\n`,
  );
} else {
  process.stdout.write(capturedStdout);
}
process.exitCode = code;
