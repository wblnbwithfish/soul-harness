import type { PersonaId } from '@soul-harness/contracts';

export type Route =
  | { readonly page: 'overview' }
  | { readonly page: 'personas' }
  | { readonly page: 'persona'; readonly personaId: PersonaId }
  | { readonly page: 'events'; readonly personaId: PersonaId | null }
  | { readonly page: 'event'; readonly personaId: PersonaId; readonly eventId: string }
  | { readonly page: 'not_found' };

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/u, '');
  const parts = raw.split('/').filter((part) => part.length > 0);
  if (parts.length === 0 || parts[0] === 'overview') return { page: 'overview' };
  if (parts[0] === 'personas' && parts.length === 1) return { page: 'personas' };
  if (parts[0] === 'personas' && parts.length === 2) {
    return { page: 'persona', personaId: decodeURIComponent(parts[1] ?? '') as PersonaId };
  }
  if (parts[0] === 'events') {
    if (parts.length === 1) return { page: 'events', personaId: null };
    if (parts.length === 2) {
      return {
        page: 'events',
        personaId: decodeURIComponent(parts[1] ?? '') as PersonaId,
      };
    }
    if (parts.length === 3) {
      return {
        page: 'event',
        personaId: decodeURIComponent(parts[1] ?? '') as PersonaId,
        eventId: decodeURIComponent(parts[2] ?? ''),
      };
    }
  }
  return { page: 'not_found' };
}

export function routeHash(route: Route): string {
  switch (route.page) {
    case 'overview':
      return '#/overview';
    case 'personas':
      return '#/personas';
    case 'persona':
      return `#/personas/${encodeURIComponent(route.personaId)}`;
    case 'events':
      return route.personaId === null
        ? '#/events'
        : `#/events/${encodeURIComponent(route.personaId)}`;
    case 'event':
      return `#/events/${encodeURIComponent(route.personaId)}/${encodeURIComponent(route.eventId)}`;
    case 'not_found':
      return '#/not-found';
  }
}

export function navigate(route: Route): void {
  globalThis.location.hash = routeHash(route);
}
