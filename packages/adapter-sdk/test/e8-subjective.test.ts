import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SubjectivePayload } from '../src/index.js';
import {
  CANARY,
  CAP,
  NODE,
  OTHER,
  PERSONA,
  READ,
  active,
  fixture,
  fragment,
  json,
  stimulus,
} from './helpers/e8.js';

afterEach(() => vi.unstubAllGlobals());

const MASK = '[REDACTED]';
const LOCAL_TOKEN = 'aB2_-'.repeat(8) + 'xY0';
const STUDIO_TOKEN = 'studio_' + LOCAL_TOKEN;
const invalid = { code: 'invalid_egress' };
function selection(text: string, ...indexes: number[]) {
  return { stimulus: stimulus(text), request: READ, fragmentIds: indexes.map(fragment) };
}

describe('E8 minimal subjective egress', () => {
  it('sends only text and explicitly selected fragments in the requested order', async () => {
    const { client, transport } = fixture();
    const input = selection('现在谈哪本书？', 2, 0);
    const receive = vi.fn<(body: SubjectivePayload) => void>();
    transport.mockResolvedValueOnce(json(active('春天', CANARY, '夏天')));
    const delivery = client.sendSubjective(input, receive);
    input.fragmentIds[0] = fragment(1);
    await expect(delivery).resolves.toStrictEqual({ redactedFields: 0 });
    expect(receive).toHaveBeenCalledTimes(1);
    const payload = receive.mock.calls[0]![0];
    expect(payload).toStrictEqual({ stimulus: '现在谈哪本书？', fragments: ['夏天', '春天'] });
    expect(Object.isFrozen(payload)).toBe(true);
    expect(Object.isFrozen(payload.fragments)).toBe(true);
    for (const secret of [
      PERSONA,
      NODE,
      CAP,
      CANARY,
      fragment(2),
      'history',
      'requestNonce',
      'adapterId',
      'cli.chat',
      'baseEpoch',
    ]) {
      expect(JSON.stringify(payload).includes(secret)).toBe(false);
    }
  });

  it.each([
    '密码是 雪夜',
    'P a s s w o r d = abc',
    'ＡＰＩ＿ＫＥＹ＝demo',
    'Bea\u200Brer synthetic',
    'sk-proj-abcd',
    'github_pat_synthetic',
    'ghp_synthetic',
    '-----BEGIN PRIVATE KEY-----',
    'Authorization: Basic aa==',
    'eyJhbGciOiJI.example.sig',
    '银行账户 4111-1111-1111-1111',
    'DE89 3704 0044 0532 0130 00',
    '地址 alice@example.org',
    'alice＠example．org',
    '+86 (138) 0013-8000',
    '身份证 11010519491231002X',
    '１ ３ ８ ００１３ ８０００',
    '123-45-6789',
    'My name is Ada',
    '住址：示例路',
    '姓名：示例',
    '10.20.30.40',
    CAP,
    LOCAL_TOKEN,
    STUDIO_TOKEN,
    'stu\u200Bdio_' + LOCAL_TOKEN.slice(0, 19) + ' ' + LOCAL_TOKEN.slice(19),
    PERSONA,
    NODE,
    fragment(0),
    'subjective:frg.example',
  ])(
    'removes a matching field deterministically without disclosing the match (%#)',
    async (text) => {
      const { client, transport } = fixture();
      const collected: SubjectivePayload[] = [];
      for (let run = 0; run < 2; run++) {
        transport.mockResolvedValueOnce(json(active('普通故事', text)));
        const report = await client.sendSubjective(selection(text, 1), (payload) => {
          collected.push(payload);
        });
        expect(report).toStrictEqual({ redactedFields: 2 });
      }
      expect(collected).toStrictEqual(
        Array.from({ length: 2 }, () => ({ stimulus: MASK, fragments: [MASK] })),
      );
    },
  );

  it('preserves ordinary words while removing local credentials split across three fields', async () => {
    const { client, transport } = fixture();
    const publicText = 'Today I went to the studio with friends to record a short podcast.';
    transport.mockResolvedValueOnce(
      json(active('stu', 'dio_' + LOCAL_TOKEN.slice(0, 7), LOCAL_TOKEN.slice(7))),
    );
    const sink = vi.fn();
    const result = await client.sendSubjective(selection(publicText, 0, 1, 2), sink);
    expect(result).toStrictEqual({ redactedFields: 3 });
    expect(sink.mock.calls).toStrictEqual([
      [{ stimulus: publicText, fragments: [MASK, MASK, MASK] }],
    ]);
  });

  it('keeps a short public identifier while removing an adjacent standalone launch code', async () => {
    const { client, transport } = fixture();
    const publicId = 'id-' + 'q'.repeat(39);
    transport.mockResolvedValueOnce(json(active('「' + LOCAL_TOKEN + '」')));
    const sink = vi.fn();
    await expect(client.sendSubjective(selection(publicId, 0), sink)).resolves.toEqual({
      redactedFields: 1,
    });
    expect(sink.mock.calls).toStrictEqual([[{ stimulus: publicId, fragments: [MASK] }]]);
  });

  it('keeps unrelated fields intact and does not export raw hashes, lengths or tags', async () => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(
      json(active('明天下午有空', '密码=虚构值', '邮箱 person@example.org')),
    );
    const sink = vi.fn();
    const report = await client.sendSubjective(selection('周末计划', 0, 1, 2), sink);
    expect(report).toStrictEqual({ redactedFields: 2 });
    expect(sink.mock.calls).toStrictEqual([
      [{ stimulus: '周末计划', fragments: ['明天下午有空', MASK, MASK] }],
    ]);
  });

  it.each([
    ['4111 1111', '1111 1111'],
    ['4111 1111 1111', '1111'],
    ['api key =', 'hidden'],
    ['pass', 'word:secret-value'],
    ['Bearer ', 'private-value'],
    ['sk-', 'synthetic-value'],
    ['alice', '@example.org'],
    ['12345', '6789'],
    ['so\u200bul_a', 'pt_' + 'z'.repeat(43)],
  ])('cannot reassemble identifiers split across input fields (%#)', async (left, right) => {
    const { client, transport } = fixture();
    transport.mockResolvedValueOnce(json(active(right)));
    const sink = vi.fn();
    await client.sendSubjective(selection(left, 0), sink);
    expect(sink.mock.calls).toStrictEqual([[{ stimulus: MASK, fragments: [MASK] }]]);
  });
  it('refuses cross-persona requests, unsupported payloads and unknown, duplicate or null fragments', async () => {
    const { client, transport } = fixture();
    const base = selection('同一刺激', 0);
    const sink = vi.fn();
    const payload = base.stimulus.payload;
    for (const input of [
      { ...base, stimulus: { ...base.stimulus, personaId: OTHER } },
      { ...base, stimulus: { ...base.stimulus, payload: { ...payload, kind: 'text.history' } } },
      { ...base, stimulus: { ...base.stimulus, payload: { ...payload, version: 2 } } },
      { ...base, stimulus: { ...base.stimulus, payload: { ...payload, text: 42 } } },
      selection('一', 0, 0),
      selection('二', 0, 1, 2, 3, 4, 5, 6, 7, 8),
    ]) {
      await expect(client.sendSubjective(input, sink)).rejects.toMatchObject(invalid);
    }
    await expect(
      client.sendSubjective({ ...base, request: { ...READ, personaId: OTHER } }, sink),
    ).rejects.toMatchObject({ code: 'invalid_memory_request' });
    expect(transport).not.toHaveBeenCalled();
    transport.mockResolvedValueOnce(json(active())).mockResolvedValueOnce(json(active(null)));
    await expect(client.sendSubjective(base, sink)).rejects.toMatchObject(invalid);
    await expect(client.sendSubjective(base, sink)).rejects.toMatchObject(invalid);
    expect(sink).not.toHaveBeenCalled();
  });

  it('requires a fresh read for each delivery, including a selection of zero fragments', async () => {
    const { client, transport } = fixture();
    const sink = vi.fn();
    transport
      .mockResolvedValueOnce(json(active(CANARY)))
      .mockResolvedValueOnce(new Response(CANARY, { status: 403 }))
      .mockResolvedValueOnce(json(active(CANARY)));
    const held = await client.read(READ);
    await expect(client.sendSubjective(selection('现在', 0), sink)).rejects.toMatchObject({
      code: 'http',
      status: 403,
    });
    expect(sink).not.toHaveBeenCalled();
    held.dispose();
    await client.sendSubjective(selection('现在'), sink);
    expect(sink.mock.calls).toStrictEqual([[{ stimulus: '现在', fragments: [] }]]);
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('bounds UTF-8 before and after masking without partial output', async () => {
    const { client, transport } = fixture();
    const sink = vi.fn();
    const almost = '界'.repeat(5461);
    await expect(client.sendSubjective(selection(almost + 'ab'), sink)).rejects.toMatchObject(
      invalid,
    );
    expect(transport).not.toHaveBeenCalled();
    transport
      .mockResolvedValueOnce(json(active('ab')))
      .mockResolvedValueOnce(json(active('a@b')))
      .mockResolvedValueOnce(json(active('a')));
    await expect(client.sendSubjective(selection(almost, 0), sink)).rejects.toMatchObject(invalid);
    await expect(client.sendSubjective(selection(almost.slice(1), 0), sink)).rejects.toMatchObject(
      invalid,
    );
    expect(sink).not.toHaveBeenCalled();
    await client.sendSubjective(selection(almost, 0), sink);
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it('contains synchronous and asynchronous sink failures without retries or cause chains', async () => {
    const { client, transport } = fixture();
    function fail(): never {
      throw new Error(CANARY + CAP);
    }
    for (const deliver of [fail, async () => fail()]) {
      const sink = vi.fn(deliver);
      transport.mockResolvedValueOnce(json(active(CANARY)));
      const error: unknown = await client
        .sendSubjective(selection('询问', 0), sink)
        .catch((reason: unknown) => reason);
      expect(error).toMatchObject({ code: 'egress_failed' });
      const message = inspect(error, { showHidden: true, depth: 10 });
      expect(message.includes(CANARY) || message.includes(CAP)).toBe(false);
      expect(sink).toHaveBeenCalledOnce();
    }
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('removes both halves of identifiers at every internal UTF-16 split position', async () => {
    const cases = [
      'password=synthetic',
      'API_KEY=synthetic',
      '密码=天空中的云',
      '姓名:示例姓名',
      '138-0013-8000',
      '123-45-6789',
      '4111 1111 1111 1111',
      'synthetic@example.invalid',
      'sk-proj-fictitious-token',
      CAP,
      LOCAL_TOKEN,
      STUDIO_TOKEN,
      '-----BEGIN PRIVATE KEY-----hidden-----END PRIVATE KEY-----',
      PERSONA,
      'DE89 3704 0044 0532 0130 00',
      '11010519491231002X',
      'secret:一段文本',
      'Authorization: Bearer simulated',
      'ghp_synthetic',
      '验证码为123456',
      '微信号:synthetic',
    ];
    const { client, transport } = fixture();
    const misses: number[][] = [];
    for (const [index, text] of cases.entries()) {
      for (let position = 1; position < text.length; position++) {
        transport.mockResolvedValueOnce(json(active(text.slice(position))));
        await client.sendSubjective(
          selection(text.slice(0, position), 0),
          ({ stimulus, fragments }) => {
            if ([stimulus, ...fragments].some((part) => part.trim() && part !== MASK))
              misses.push([index, position]);
          },
        );
      }
    }
    expect(misses).toEqual([]);
  });
});
