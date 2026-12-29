/** Explicit adapter-side egress. Nothing in this module knows a provider or API key. */
import {
  isMemoryFragmentId,
  type MemoryFragmentId,
  type MemoryReadRequest,
  type MemoryReadResponse,
  type PersonaId,
  type StimulusInputV1,
} from '@soul-harness/contracts';

import { AdapterSdkError } from './errors.js';
import { validateStimulusInput } from './stimulus.js';

export interface SubjectiveSelection {
  readonly stimulus: StimulusInputV1;
  readonly request: MemoryReadRequest;
  readonly fragmentIds: readonly MemoryFragmentId[];
}

/** Ephemeral. Only the selected text fields may reach the trusted sink. */
export interface SubjectivePayload {
  readonly stimulus: string;
  readonly fragments: readonly string[];
}

export type SubjectiveSink = (payload: SubjectivePayload) => void | Promise<void>;
export interface RedactionCounts {
  readonly redactedFields: number;
}

const MASK = '[REDACTED]';
const MAX_FRAGMENTS = 8;
const MAX_BYTES = 16 * 1024;

function refused(): never {
  throw new AdapterSdkError('invalid_egress', 'subjective selection rejected');
}

// Normalize a detection copy only. Leave unaffected text byte-for-byte intact.
function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{C}\p{Z}\p{M}]/gu, '');
}

// Each match marks every intersecting field, including across field boundaries.
// Use bounded prefixes, never an unbounded search for a following separator.
const PRIVATE_TEXT = [
  // Match the launcher's prefixed session even across normalized whitespace.
  /studio_[a-z0-9_-]{43}/gu,
  /(?:password|passwd|passcode|passphrase|pwd[:=]|pin[:=]|api[-_]?key|access[-_]?key|secret|token[:=]|(?:access|refresh|auth)[-_]?token|bearer|authorization[:=]|privatekey|密码|口令|密钥|秘钥|私钥|验证码|授权码|令牌)[:=]?[\p{L}\p{Nd}._~+/=!-]*/gu,
  /(?:soul_apt_|sk[-_]|[pr]k_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|(?:akia|asia)[a-z0-9]{16}|eyj[a-z0-9_-]{6,}\.)[a-z0-9._~+/=-]*/gu,
  /(?:身份证|手机号|电话号码|微信号|微信id|姓名[:=是]|住址|家庭地址|银行卡|信用卡|银行账号|护照号|mynameis|(?:ssn|passport|fullname|address|cvv|cvc|iban|wechat)[:=])[:=]?[\p{L}\p{Nd}._~+/=!-]*/gu,
  /(?:psn|evt|ses|thr|run|mem|frg|edg)_[a-z0-9]{26}|subjective:frg\./gu,
  /[a-z0-9._%+-]{0,64}@[a-z0-9.-]*/gu,
  /(?:[0-9]{1,3}\.){3}[0-9]{1,3}/gu,
];
const LOCAL_CREDENTIALS = [/[A-Za-z0-9_-]{43,}/gu];
// No reliance on a checksum, correct issuing country or valid card prefix.
const PRIVATE_NUMBERS = [/\p{Nd}{9,}x?/gu, /[a-z]{2}[0-9]{2}[a-z0-9]{11,30}/gu];

function mark(parts: readonly string[], rules: readonly RegExp[], blocked: boolean[]): void {
  const joined = parts.join('');
  let offset = 0;
  const spans = parts.map((part) => {
    const start = offset;
    offset += part.length;
    return { start, end: offset };
  });
  for (const rule of rules) {
    for (const match of joined.matchAll(rule)) {
      const start = match.index;
      const end = start + match[0].length;
      spans.forEach((span, i) => {
        if (span.start < end && span.end > start) blocked[i] = true;
      });
    }
  }
}

function redact(fields: readonly string[]): string[] {
  const compact = fields.map(fold);
  const blocked = fields.map(() => false);
  mark(compact, PRIVATE_TEXT, blocked);
  // Management tokens and launch proofs are unprefixed 43-character base64url
  // strings. Preserve word boundaries here so normal prose isn't one long token.
  mark(
    fields.map((text) => text.normalize('NFKC').replace(/\p{Cf}/gu, '')),
    LOCAL_CREDENTIALS,
    blocked,
  );
  mark(
    compact.map((part) => part.replace(/[-‐‑‒–—+()._/]/gu, '')),
    PRIVATE_NUMBERS,
    blocked,
  );
  // A PEM envelope or a standalone label can introduce an arbitrary next field.
  // Fail closed when the end of the sensitive value cannot be localized.
  if (
    compact.some(
      (text, i) =>
        blocked[i] &&
        (/-----|^@|@$/u.test(text) ||
          /(?:password|passwd|passcode|api[-_]?key|secret|token|bearer|密码|密钥|口令|验证码|令牌|姓名|住址|手机号|微信号|微信id|身份证|账号|护照号)[:=是]*$/u.test(
            text,
          )),
    )
  )
    blocked.fill(true);
  return fields.map((text, i) => (blocked[i] ? MASK : text));
}

function withinBudget(fields: readonly string[]): boolean {
  return fields.reduce((sum, text) => sum + Buffer.byteLength(text), 0) <= MAX_BYTES;
}

function select(input: SubjectiveSelection, owner: PersonaId) {
  try {
    const { stimulus, request, fragmentIds } = structuredClone(input);
    const { personaId, payload } = validateStimulusInput(stimulus);
    const text = payload['text'];
    if (
      personaId !== owner ||
      payload.kind !== 'text.plain' ||
      payload.version !== 1 ||
      typeof text !== 'string' ||
      Buffer.byteLength(text) > MAX_BYTES ||
      !Array.isArray(fragmentIds) ||
      fragmentIds.length > MAX_FRAGMENTS ||
      new Set(fragmentIds).size !== fragmentIds.length ||
      !fragmentIds.every(isMemoryFragmentId)
    )
      return refused();
    return { text, request, fragmentIds };
  } catch {
    return refused();
  }
}

export async function sendSubjective(
  input: SubjectiveSelection,
  sink: SubjectiveSink,
  owner: PersonaId,
  read: (request: MemoryReadRequest) => Promise<MemoryReadResponse>,
): Promise<RedactionCounts> {
  if (typeof sink !== 'function') return refused();
  const { text, request, fragmentIds } = select(input, owner);
  // Force a new authorized read even when the caller previously read these IDs.
  const { activeSet } = await read(request);
  const available = new Map(activeSet.fragments.map((f) => [f.fragmentId, f.text]));
  const fields = [text];
  for (const id of fragmentIds) {
    const fragment = available.get(id);
    if (typeof fragment !== 'string') return refused();
    fields.push(fragment);
  }
  if (!withinBudget(fields)) return refused();
  const filtered = redact(fields);
  if (!withinBudget(filtered)) return refused();
  const redactedFields = filtered.filter((value, index) => value !== fields[index]).length;
  const payload = Object.freeze({
    stimulus: filtered[0]!,
    fragments: Object.freeze(filtered.slice(1)),
  });
  try {
    await sink(payload);
  } catch {
    throw new AdapterSdkError('egress_failed', 'subjective delivery failed');
  }
  return { redactedFields };
}
