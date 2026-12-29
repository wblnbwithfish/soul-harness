/**
 * One revocable browser session per local launcher. This is deliberately not
 * an ApiTokenVerifier: it cannot authorize arbitrary management operations.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';

import { STUDIO_DEV_ORIGIN } from './wire.js';

const SESSION_MS = 8 * 60 * 60 * 1000;
const STUDIO_ROUTES = new Set([
  'GET /v1/status',
  'GET /v1/personas',
  'POST /v1/personas',
  'GET /v1/personas/:personaId',
  'GET /v1/personas/:personaId/events',
  'GET /v1/personas/:personaId/events/:eventId',
]);

/** Use the router's matched template, never a user-controlled path prefix. */
export function isStudioRoute(
  origin: string | undefined,
  method: string,
  route: string | undefined,
): boolean {
  return (
    origin === STUDIO_DEV_ORIGIN && route !== undefined && STUDIO_ROUTES.has(`${method} ${route}`)
  );
}

export type StudioVerifier = Pick<StudioSession, 'authorize'>;

export class StudioSession {
  #current: {
    readonly secret: Buffer;
    readonly deadline: number;
    readonly expiry: NodeJS.Timeout;
    readonly controller: AbortController;
  } | null = null;

  issue(): string {
    this.revoke();
    const token = 'studio_' + randomBytes(32).toString('base64url');
    this.#current = {
      secret: Buffer.from(token),
      deadline: Date.now() + SESSION_MS,
      expiry: setTimeout(() => this.revoke(), SESSION_MS).unref(),
      controller: new AbortController(),
    };
    return token;
  }

  authorize(candidate: unknown): AbortSignal | null {
    const current = this.#current;
    if (current === null || typeof candidate !== 'string') return null;
    if (Date.now() >= current.deadline) {
      this.revoke();
      return null;
    }
    if (!/^studio_[A-Za-z0-9_-]{43}$/u.test(candidate)) return null;
    return timingSafeEqual(current.secret, Buffer.from(candidate))
      ? current.controller.signal
      : null;
  }

  revoke(): void {
    const current = this.#current;
    if (current === null) return;
    this.#current = null;
    clearTimeout(current.expiry);
    current.secret.fill(0);
    current.controller.abort();
  }
}
