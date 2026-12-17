/**
 * E5 test fixture: runs the real built daemon and sends SIGKILL to itself when
 * the target Persona commits STARTING.
 *
 * This is the test-only way to leave a legal crash-state Persona through the
 * real lifecycle on every OS. It changes no production code and writes no
 * database state directly. `SIGKILL` cannot be handled, so the lock remains for
 * the next daemon start to recover.
 */
import { run } from '../../dist/main.js';

const target = process.env.SOUL_TEST_KILL_PERSONA ?? '*';
if (target.length === 0) {
  throw new Error('SOUL_TEST_KILL_PERSONA must not be empty');
}

let buffer = '';
let killed = false;
const originalWrite = process.stdout.write.bind(process.stdout);

process.stdout.write = (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  const result = originalWrite(chunk, ...rest);
  buffer += text;
  if (
    !killed &&
    buffer.includes('"event":"persona.transition"') &&
    (target === '*' || buffer.includes(`"personaId":"${target}"`)) &&
    buffer.includes('"to":"STARTING"')
  ) {
    killed = true;
    process.kill(process.pid, 'SIGKILL');
  }
  return result;
};

const code = await run();
process.exitCode = code;
