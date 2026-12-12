import { describe, expect, it } from 'vitest';

import { parseRoute, routeHash } from '../src/routing/route';

describe('Studio hash routing', () => {
  it('parses the E1 routes', () => {
    expect(parseRoute('')).toStrictEqual({ page: 'overview' });
    expect(parseRoute('#/personas')).toStrictEqual({ page: 'personas' });
    expect(parseRoute('#/personas/psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC')).toStrictEqual({
      page: 'persona',
      personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
    });
    expect(parseRoute('#/events')).toStrictEqual({ page: 'events', personaId: null });
    expect(parseRoute('#/events/psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC')).toStrictEqual({
      page: 'events',
      personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
    });
    expect(
      parseRoute('#/events/psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC/evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC'),
    ).toStrictEqual({
      page: 'event',
      personaId: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
      eventId: 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC',
    });
  });

  it('round-trips route hashes and encodes segments', () => {
    expect(routeHash({ page: 'overview' })).toBe('#/overview');
    expect(routeHash({ page: 'personas' })).toBe('#/personas');
    expect(routeHash({ page: 'events', personaId: null })).toBe('#/events');
    expect(
      parseRoute(routeHash({ page: 'event', personaId: 'psn_x' as never, eventId: 'evt_x' })),
    ).toStrictEqual({
      page: 'event',
      personaId: 'psn_x',
      eventId: 'evt_x',
    });
  });
});
