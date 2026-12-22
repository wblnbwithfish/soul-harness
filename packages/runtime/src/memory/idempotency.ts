/**
 * SH-013 E5 logical idempotency lookup (DP3 = A).
 *
 * No index and no content hash/fingerprint: scans the persona's nodes through
 * the existing keyset page and matches `(persona_id, source_event_id)`.
 */

import type { EventId, MemoryNodeId, PersonaId } from '@soul-harness/contracts';
import { MAX_LIST_LIMIT } from '@soul-harness/persistence';
import type { Repositories } from '@soul-harness/persistence';

const PAGE_SIZE = MAX_LIST_LIMIT;

export function findEncodedNodesForEvent(
  repos: Repositories,
  personaId: PersonaId,
  sourceEventId: EventId,
): readonly MemoryNodeId[] {
  const matches: MemoryNodeId[] = [];
  let afterId: MemoryNodeId | undefined;
  for (;;) {
    const page = repos.memoryNodes.listPageByPersona({
      personaId,
      limit: PAGE_SIZE,
      ...(afterId === undefined ? {} : { afterId }),
    });
    for (const row of page) {
      if (row.sourceEventId === sourceEventId) {
        matches.push(row.id);
      }
    }
    if (page.length < PAGE_SIZE) {
      break;
    }
    const last = page[page.length - 1];
    if (last === undefined) {
      break;
    }
    afterId = last.id;
  }
  return matches;
}
