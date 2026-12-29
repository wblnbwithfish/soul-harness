/** SH-014. Cross the real HTTP, process, SQLite and adapter egress boundaries. */
import { randomBytes } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import type { PersonaId } from '@soul-harness/contracts';
import {
  COMPLETE_RECORD_NOTICE,
  COMPLETE_RECORD_NOTICE_VERSION,
  createFactualRecordService,
} from '@soul-harness/factual-record';
import { createMemoryGraphService, createMemoryKeyProvider } from '@soul-harness/memory-graph';
import { createRepositories, openStore } from '@soul-harness/persistence';
import { beginObservedConsolidation, createMemoryReadService } from '@soul-harness/runtime';
import { beforeAll, expect, it, onTestFinished } from 'vitest';

import { loadConfig } from '../src/config.js';
import { SoulDaemon } from '../src/daemon.js';
import { localReceiver, memoryApi } from './helpers/adapter-memory.js';
import { terminateChild, watchChild } from './helpers/child-watch.js';
import {
  buildDaemonApp,
  createRecordingLogger,
  makeTempDir,
  removeTempDir,
  spawnDaemon,
  TEST_POLICY_ENV,
} from './helpers/harness.js';

const CURRENT = '山路起雾了。';
const FACT = 'SH014-事实原文-出发时刻六点';
const RECALL = 'SH014-主观印象-天快亮了。';
const OTHER = 'SH014-另一个人格的回忆';
const NEW = 'SH014-新代次的回忆';
const PROOF = 'aB2_-'.repeat(8) + 'xY0';
const SESSION = 'studio_' + PROOF;
const secrets = [CURRENT, FACT, RECALL, OTHER, NEW, PROOF, SESSION];
const stale = { code: 'http', status: 409 };
const denied = { code: 'http', status: 403 };

beforeAll(() => buildDaemonApp(), 60_000);

it('SH-014 keeps a forget across a killed process, fences old deliveries and accepts a new experience', async () => {
  const parent = makeTempDir('sh014-restart-');
  const dir = join(parent, 'data');
  const snapshot = join(parent, 'before-forget.db');
  const file = join(dir, 'soul.db');
  let active: ReturnType<typeof spawnDaemon> | undefined;
  let watch: ReturnType<typeof watchChild> | undefined;
  let output = '';
  async function stop(expectCrash: boolean) {
    if (!active || !watch) return;
    const { child, stderr } = active;
    await terminateChild({ child, watch });
    output += stderr.join('');
    active = undefined;
    if (expectCrash) expect(child.signalCode).toBe('SIGKILL');
  }
  onTestFinished(async () => {
    await stop(false);
    removeTempDir(parent);
  });
  async function boot() {
    const instance = spawnDaemon({ env: { SOUL_DATA_DIR: dir, SOUL_LOG_LEVEL: 'info' } });
    active = instance;
    watch = watchChild(instance.child, { timeoutMs: 45_000 });
    instance.child.stdout?.on('data', (s: string) => {
      output += s;
    });
    const ready = await instance.waitFor(
      (r) => r['event'] === 'daemon_running' || r['event'] === 'boot_failed',
    );
    expect(ready).toMatchObject({ event: 'daemon_running', pid: instance.child.pid });
    return instance;
  }

  await boot();
  const api = memoryApi(dir, CURRENT, FACT, secrets);
  const a = await api.admit('sh014-a', [RECALL, PROOF]);
  const b = await api.admit('sh014-b', [OTHER]);
  const personaId = a.personaId;
  const { received, auth, sink } = await localReceiver();
  const input = {
    stimulus: a.stimulus,
    request: a.request,
    fragmentIds: [a.graph.fragments.find((f) => f.text === PROOF)!.fragmentId],
  };
  expect(await a.client.sendSubjective(input, sink)).toEqual({ redactedFields: 1 });
  expect(received).toStrictEqual([{ stimulus: CURRENT, fragments: ['[REDACTED]'] }]);
  expect(auth).toStrictEqual([undefined]);
  // Replay the delivery after restart and the proposal here, within the HTTP burst.
  expect(await a.client.propose(a.proposal)).toMatchObject({ status: 'duplicate' });
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    await backup(source, snapshot);
  } finally {
    source.close();
  }
  expect(await api.admin('memory/forget', { personaId })).toMatchObject({
    epoch: 2,
    deletedNodes: 2,
    deletedFragments: 2,
  });
  const empty = (await a.client.read(a.request)).take();
  expect(empty.activeSet).toStrictEqual({
    personaId,
    baseEpoch: 2,
    nodes: [],
    edges: [],
    fragments: [],
  });
  // Restamping a proposal with the current counters cannot revive an old event.
  await expect(
    a.client.propose({
      ...a.proposal,
      baseVersion: empty.baseVersion,
      baseEpoch: empty.activeSet.baseEpoch,
    }),
  ).rejects.toMatchObject(stale);
  await expect(b.client.read(b.request).then((h) => h.take().activeSet)).resolves.toEqual(b.graph);
  api.verifyDisk();
  await stop(true);
  // Capture the crashed files before any open can recover/checkpoint the WAL.
  expect(existsSync(file + '-wal')).toBe(true);
  api.verifyDisk();

  await boot();
  expect((await a.client.read(a.request)).take().activeSet).toStrictEqual(empty.activeSet);
  await expect(a.client.sendSubjective(input, sink)).rejects.toMatchObject({
    code: 'invalid_egress',
  });
  await expect(a.client.propose(a.proposal)).rejects.toMatchObject(stale);
  expect(await a.ingress.send(a.stimulus)).toMatchObject({
    status: 200,
    ack: { eventId: a.proposal.sourceEventId },
  });
  // A real process exit must not disable B's recall or its authorized egress.
  expect((await b.client.read(b.request)).take().activeSet).toStrictEqual(b.graph);
  await expect(
    b.client.sendSubjective(
      { stimulus: b.stimulus, request: b.request, fragmentIds: [b.graph.fragments[0]!.fragmentId] },
      sink,
    ),
  ).resolves.toStrictEqual({ redactedFields: 0 });
  expect(received[1]).toStrictEqual({ stimulus: CURRENT, fragments: [OTHER] });
  expect(auth).toStrictEqual([undefined, undefined]);
  const next = await api.encode(a, [NEW]);
  expect(next.graph.baseEpoch).toBe(2);
  expect(next.proposal.sourceEventId).not.toBe(a.proposal.sourceEventId);
  const baseline = (await a.client.read({ personaId, seedMode: 'baseline' })).take().activeSet;
  expect(baseline.fragments.map((f) => f.text)).toEqual([NEW]);
  expect(received).toHaveLength(2);
  await stop(true);
  api.verifyDisk();
  api.verifyDiagnostics(output);

  const store = openStore({ file });
  try {
    const repos = createRepositories(store);
    expect(repos.personas.getById(personaId)).toMatchObject({
      securityMode: 'subjective_forgetting',
      epoch: 2,
    });
    expect(repos.factualRecords.listPageByPersona({ personaId })).toEqual([]);
    expect(repos.memoryNodes.listPageByPersona({ personaId }).map((row) => row.id)).toEqual(
      next.request.seedNodeIds,
    );
    expect(repos.erasureTombstones.listPageByPersona({ personaId })).toHaveLength(2);
    for (const f of a.graph.fragments) {
      expect(repos.erasureTombstones.getById(personaId, f.nodeId)?.eraseEpoch).toBe(2);
      expect(repos.memoryFragments.getById(personaId, f.fragmentId)).toBeNull();
    }
    expect(
      repos.memoryKeyLedger
        .listByPersona(personaId)
        .map((k) => k.state)
        .sort(),
    ).toEqual(['active', 'destroyed', 'destroyed']);
    expect(repos.memoryForgetAftercare.listAll()).toEqual([]);
    expect(
      repos.memoryFragments.getById(b.personaId, b.graph.fragments[0]!.fragmentId),
    ).not.toBeNull();
    expect(repos.erasureTombstones.listPageByPersona({ personaId: b.personaId })).toEqual([]);
  } finally {
    store.close();
  }
  api.verifyDisk();

  // Restore ONLY the pre-forget application DB. Old ciphertext and credentials
  // return, but the external vault has already destroyed A's content keys.
  expect(existsSync(file + '-wal')).toBe(false);
  copyFileSync(snapshot, file);
  const restored = await boot();
  expect((await a.client.read(a.request)).take().activeSet).toStrictEqual({
    ...a.graph,
    fragments: [],
  });
  await restored.waitFor(
    (r) => r['event'] === 'memory_read_fragment_skipped' && r['personaId'] === personaId,
  );
  await expect(a.client.sendSubjective(input, sink)).rejects.toMatchObject({
    code: 'invalid_egress',
  });
  expect((await b.client.read(b.request)).take().activeSet).toStrictEqual(b.graph);
  expect(received).toHaveLength(2);
  await stop(false);
  api.verifyDisk();
  api.verifyDiagnostics(output);
}, 90_000);

it('D1 preserves unreadable legacy ciphertext while new writes survive a clean restart', async () => {
  const parent = makeTempDir('d1-upgrade-');
  const dir = join(parent, 'data');
  const config = loadConfig({ SOUL_DATA_DIR: dir, ...TEST_POLICY_ENV }, process.cwd());
  const { logger } = createRecordingLogger();
  let daemon = new SoulDaemon({ config, logger, keyProvider: createMemoryKeyProvider([]) });
  onTestFinished(async () => {
    await daemon.stop('cleanup');
    removeTempDir(parent);
  });
  await daemon.start();
  const api = memoryApi(dir, CURRENT, FACT, secrets);
  const old = await api.admit('legacy', [RECALL]);
  await daemon.stop('upgrade');
  expect(existsSync(dir + '.memory-keys')).toBe(false);

  daemon = new SoulDaemon({ config, logger });
  await daemon.start();
  const missing = { ...old.graph, fragments: [] };
  expect((await old.client.read(old.request)).take().activeSet).toStrictEqual(missing);
  const next = await api.admit('post-upgrade', [NEW]);
  await daemon.stop('clean');
  daemon = new SoulDaemon({ config, logger });
  await daemon.start();
  expect((await old.client.read(old.request)).take().activeSet).toStrictEqual(missing);
  expect((await next.client.read(next.request)).take().activeSet).toStrictEqual(next.graph);
  api.verifyDisk();
}, 60_000);

// These services run on the trusted side. A second connection lets us check
// durable effects independently of the daemon's HTTP responses and caches.
it.each(['delete_factual_records', 'retain_ciphertext_without_key'] as const)(
  'SH-014 separates subjective recall and deliberate facts across mode changes (%s)',
  async (disposition) => {
    const dir = makeTempDir('sh014-mode-');
    const config = loadConfig({ SOUL_DATA_DIR: dir, ...TEST_POLICY_ENV }, process.cwd());
    const keyProvider = createMemoryKeyProvider([]);
    const { logger, records } = createRecordingLogger();
    const daemon = new SoulDaemon({ config, keyProvider, logger });
    onTestFinished(async () => {
      await daemon.stop('sh014-cleanup');
      keyProvider.destroyAll();
      removeTempDir(dir);
    });
    expect((await daemon.start()).phase).toBe('RUNNING');
    const halves = [SESSION.slice(0, 20), SESSION.slice(20)];
    const api = memoryApi(dir, CURRENT, FACT, [...secrets, ...halves]);
    const {
      persona: { id: personaId },
    } = await api.admin<{ persona: { id: PersonaId } }>('personas', { displayName: 'SH014' }, 201);
    await api.admin('personas/' + personaId + '/start', {});
    const route = 'personas/' + personaId + '/security-mode';
    const mode = {
      targetMode: 'complete_record',
      actor: 'operator',
      disposition: 'new_records_only',
    };
    await api.admin(route, mode, 400);
    const enable = { ...mode, noticeVersion: COMPLETE_RECORD_NOTICE_VERSION };
    expect(await api.admin(route, enable)).toMatchObject({
      securityMode: 'complete_record',
      changed: true,
      auditRecorded: true,
      completeRecordNotice: COMPLETE_RECORD_NOTICE,
    });
    const owner = await api.issue(personaId, 'sh014-mixed', [
      'memory:read',
      'memory:propose',
      'factual:gate',
    ]);
    const { client } = owner;
    const store = openStore({ file: join(dir, 'soul.db') });
    const reader = createMemoryReadService({
      store,
      memoryGraph: createMemoryGraphService({ store, keyProvider }),
    });
    try {
      const repos = createRepositories(store);
      const { proposal, request, stimulus, graph } = await api.encode(owner, [RECALL, ...halves]);
      const fragment = (text: string) => graph.fragments.find((f) => f.text === text)!;
      // The write is service-only. Link a different, complete account to
      // the same real event, without giving the adapter any access to keys.
      const keyPointer = 'factual:sh014-record-0001';
      const key = randomBytes(32);
      try {
        keyProvider.injectKey({ personaId, domain: 'factual', keyPointer, key });
      } finally {
        key.fill(0);
      }
      const facts = createFactualRecordService({ store, keyProvider });
      const { recordId } = facts.createRecord({
        personaId,
        content: FACT,
        keyPointer,
        sourceEventId: proposal.sourceEventId,
      });
      const query = { personaId, recordId };
      const granted = await client.readFact(query);
      expect(granted.take()).toMatchObject({
        ...query,
        content: FACT,
        sourceEventId: proposal.sourceEventId,
      });
      expect(() => granted.take()).toThrow();
      const receiver = await localReceiver();
      const selection = {
        request,
        stimulus,
        fragmentIds: [RECALL, ...halves].map((t) => fragment(t).fragmentId),
      };
      const expected = { stimulus: CURRENT, fragments: [RECALL, '[REDACTED]', '[REDACTED]'] };
      expect(await client.sendSubjective(selection, receiver.sink)).toStrictEqual({
        redactedFields: 2,
      });
      expect(receiver.received).toStrictEqual([expected]);
      api.verifyDisk();

      // The daemon does not run an implicit consolidation timer. Use the real
      // Runtime observer and a deterministic interval on the same committed data.
      let time = Date.now();
      function observe() {
        const window = beginObservedConsolidation({
          store,
          reader,
          personaId,
          now: () => time,
          policy: { cycleMs: 100, halfLifeMs: 100 },
        });
        if (window.status !== 'ready') throw new Error('test window unavailable');
        return window;
      }
      const cycle = observe();
      const node = fragment(RECALL).nodeId;
      for (let i = 0; i < 2; i++) {
        const reading = cycle.read({ boundPersonaId: personaId, body: request });
        expect(reading.response.activeSet).toEqual(graph);
        expect(reading.rendered?.([node])).toBe(true);
      }
      expect(repos.memoryNodes.getById(personaId, node)?.accessibility).toBe(0.5);
      time = cycle.endMs;
      expect(cycle.finish(true)).toEqual({ status: 'committed', updated: 3, skipped: 0 });
      expect(repos.memoryNodes.getById(personaId, node)).toMatchObject({
        sourceEventId: proposal.sourceEventId,
        accessibility: 0.6,
        stability: 0.6,
        stateVersion: 1,
      });
      for (const text of halves) {
        expect(repos.memoryNodes.getById(personaId, fragment(text).nodeId)).toMatchObject({
          accessibility: 0.25,
          stability: 0.5,
          stateVersion: 1,
        });
      }
      expect(repos.memoryConsolidation.snapshot(personaId)).toMatchObject({ throughMs: time });
      expect((await client.readFact(query)).take().content).toBe(FACT);
      const old = observe();
      const late = old.read({ boundPersonaId: personaId, body: request });
      expect(late.rendered?.([node])).toBe(true);

      expect(
        await api.admin(route, {
          targetMode: 'subjective_forgetting',
          actor: 'operator',
          disposition,
        }),
      ).toMatchObject({
        changed: true,
        securityMode: 'subjective_forgetting',
        auditRecorded: true,
        disposition,
      });
      time = old.endMs;
      expect(old.finish(true)).toEqual({ status: 'stale' });
      expect(repos.memoryConsolidation.snapshot(personaId)).toMatchObject({
        throughMs: cycle.endMs,
      });
      await expect(client.readFact(query)).rejects.toMatchObject(denied);
      const kept = repos.factualRecords.getById(personaId, recordId);
      expect(kept !== null).toBe(disposition === 'retain_ciphertext_without_key');
      expect(() => keyProvider.resolveKey({ personaId, domain: 'factual', keyPointer })).toThrow();
      expect(await client.sendSubjective(selection, receiver.sink)).toStrictEqual({
        redactedFields: 2,
      });
      expect(receiver.received).toStrictEqual([expected, expected]);
      expect(receiver.auth).toStrictEqual([undefined, undefined]);

      // Reopening the gate with fresh consent cannot resurrect an old key.
      expect(await api.admin(route, enable)).toMatchObject({
        changed: true,
        securityMode: 'complete_record',
      });
      await expect(client.readFact(query)).rejects.toMatchObject(denied);
      expect(
        repos.factualGateAudits
          .listPageByPersona({ personaId })
          .map((r) => [r.recordId, r.resultCode]),
      ).toEqual([
        [recordId, 'granted'],
        [recordId, 'granted'],
        [recordId, 'denied'],
        [recordId, 'denied'],
      ]);
      expect(
        repos.securityModeAudits.listPageByPersona({ personaId }).map((r) => r.disposition),
      ).toEqual(['new_records_only', disposition, 'new_records_only']);
      expect(await api.admin('memory/forget', { personaId })).toMatchObject({
        deletedNodes: 3,
        deletedFragments: 3,
        epoch: 2,
      });
      expect(repos.memoryConsolidation.snapshot(personaId)).toMatchObject({
        throughMs: null,
        epoch: 2,
      });
      expect(repos.factualRecords.getById(personaId, recordId)).toEqual(kept);
      await expect(client.sendSubjective(selection, receiver.sink)).rejects.toMatchObject({
        code: 'invalid_egress',
      });
      expect(receiver.received).toHaveLength(2);
      api.verifyDisk();
    } finally {
      reader.dispose();
      store.close();
    }
    await daemon.stop('sh014-finished');
    api.verifyDisk();
    api.verifyDiagnostics(JSON.stringify(records));
  },
  30_000,
);
