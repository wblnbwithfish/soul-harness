/** Real loopback fixtures shared by E8 and SH-014. No database or key access. */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import {
  createAdapterClient,
  createAdapterMemoryClient,
  createDelivery,
  type AdapterMemoryProposal,
  type SubjectivePayload,
} from '@soul-harness/adapter-sdk';
import {
  type AdapterEventRef,
  type AdapterId,
  type EmotionJson,
  type PersonaId,
  type SourceId,
} from '@soul-harness/contracts';
import { expect, onTestFinished } from 'vitest';
import { API_TOKEN_FILE_NAME } from '../../src/api/token.js';

const ORIGIN = 'http://127.0.0.1:18700';
const SOURCE = 'cli.chat' as SourceId;

// A real loopback-only recipient. Capture the serialized wire input, not just
// an invocation count or the pre-serialization shape of an SDK test double.
export async function localReceiver() {
  const received: unknown[] = [];
  const auth: unknown[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      auth.push(request.headers.authorization);
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
      response.writeHead(204).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing local receiver');
  const port = address.port;
  async function sink(payload: SubjectivePayload) {
    const response = await fetch('http://127.0.0.1:' + port + '/input', {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      redirect: 'error',
      body: JSON.stringify(payload),
    });
    if (response.status !== 204) throw new Error('test receiver unavailable');
  }
  return { received, auth, sink };
}

export function memoryApi(
  dir: string,
  current: string,
  history: string,
  secrets: readonly string[],
) {
  function verifyDisk(dir: string) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, file.name);
      if (file.isDirectory()) verifyDisk(path);
      if (!file.isFile()) continue;
      const bytes = readFileSync(path);
      for (const text of secrets) expect(bytes.includes(Buffer.from(text)), file.name).toBe(false);
    }
  }

  const token = readFileSync(join(dir, API_TOKEN_FILE_NAME), 'utf8').trim();
  const credentials = [token];

  // Only the test harness administers personas and grants/revokes capabilities.
  async function admin<T>(path: string, body: unknown, status = 200, method = 'POST'): Promise<T> {
    const response = await fetch(ORIGIN + '/v1/' + path, {
      method,
      headers: {
        origin: ORIGIN,
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        connection: 'close',
      },
      body: JSON.stringify(body),
    });
    expect(response.status, path).toBe(status);
    return (await response.json()) as T;
  }

  async function issue(personaId: PersonaId, name: string, scopes: string[]) {
    const adapterId = name as AdapterId;
    const { capability } = await admin<{ capability: string }>(
      'adapters',
      {
        adapterId,
        sources: [SOURCE],
        personaIds: [personaId],
        scopes,
        actor: 'operator',
        reason: 'memory integration',
      },
      201,
    );
    credentials.push(capability);
    const client = createAdapterMemoryClient({ personaId, capability });
    return { personaId, adapterId, client, capability };
  }

  async function admit(
    name: string,
    texts: readonly string[],
    edges: AdapterMemoryProposal['edges'] = [],
    emotions: readonly (EmotionJson | undefined)[] = [],
  ) {
    const {
      persona: { id: personaId },
    } = await admin<{ persona: { id: PersonaId } }>('personas', { displayName: name }, 201);
    await admin('personas/' + personaId + '/start', {});
    const owner = await issue(personaId, name, ['memory:read', 'memory:propose']);
    return encode(owner, texts, edges, emotions);
  }

  async function encode(
    owner: Awaited<ReturnType<typeof issue>>,
    texts: readonly string[],
    edges: AdapterMemoryProposal['edges'] = [],
    emotions: readonly (EmotionJson | undefined)[] = [],
  ) {
    const { personaId, client, adapterId, capability } = owner;
    const { stimulus } = createDelivery({
      personaId,
      adapterId,
      source: SOURCE,
      adapterEventRef: randomUUID() as AdapterEventRef,
      payload: { kind: 'text.plain', version: 1, text: current, history },
    });
    const ingress = createAdapterClient({ endpoint: ORIGIN + '/v1/stimuli', capability });
    const accepted = await ingress.send(stimulus);
    expect(accepted.status).toBe(202);
    const baseline = (await client.read({ personaId })).take();
    expect(baseline.activeSet.fragments).toHaveLength(0);
    const proposal: AdapterMemoryProposal = {
      personaId,
      sourceEventId: accepted.ack.eventId,
      baseVersion: baseline.baseVersion,
      baseEpoch: baseline.activeSet.baseEpoch,
      nodes: texts.map((text, i) => ({
        tempId: 'n' + i,
        kind: 'Experience',
        text,
        ...(emotions[i] ? { emotionJson: emotions[i] } : {}),
      })),
      edges,
    };
    const receipt = await client.propose(proposal);
    expect(receipt.status).toBe('committed');
    expect(receipt.nodeIds).toHaveLength(texts.length);
    expect(receipt.fragmentIds).toHaveLength(texts.length);
    expect(receipt.edgeIds).toHaveLength(proposal.edges.length);
    const request = { personaId, seedNodeIds: receipt.nodeIds };
    const read = (await client.read(request)).take();
    expect(read.activeSet.nodes).toHaveLength(texts.length);
    expect(read.activeSet.fragments.map((f) => f.text).sort()).toEqual([...texts].sort());
    return { ...owner, proposal, request, stimulus, graph: read.activeSet, ingress };
  }

  function verifyDiagnostics(logs: string, ...diagnostics: unknown[]) {
    const diagnostic = logs + inspect(diagnostics, { depth: 10, showHidden: true });
    for (const value of [...secrets, ...credentials, 'subjective:frg.']) {
      expect(diagnostic.includes(value)).toBe(false);
    }
  }

  return { admin, issue, admit, encode, verifyDisk: () => verifyDisk(dir), verifyDiagnostics };
}
