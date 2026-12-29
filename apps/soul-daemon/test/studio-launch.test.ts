/** Scope, expiry, file ownership and revocation, without real credentials. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isStudioRoute, StudioSession } from '../src/api/studio-session.js';
import { STUDIO_DEV_ORIGIN } from '../src/api/wire.js';
import { StudioLaunch } from '../src/studio/launch.js';

describe('scoped Studio login', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('revokes connected clients on replacement, expiry and explicit stop', () => {
    const sessions = new StudioSession();
    const a = sessions.issue();
    const signal = sessions.authorize(a);
    expect(signal?.aborted).toBe(false);
    for (const foreign of [
      null,
      1,
      {},
      a.slice(1),
      a + 'x',
      'studio_' + '😶'.repeat(43),
      'x'.repeat(43),
    ]) {
      expect(sessions.authorize(foreign)).toBeNull();
    }
    const b = sessions.issue();
    expect(sessions.authorize(a)).toBeNull();
    expect(signal?.aborted).toBe(true);
    const live = sessions.authorize(b);
    vi.advanceTimersByTime(8 * 60 * 60 * 1000 - 1);
    expect(sessions.authorize(b)).toBe(live);
    vi.advanceTimersByTime(1);
    expect(live?.aborted).toBe(true);
    expect(sessions.authorize(b)).toBeNull();
    const c = sessions.issue();
    const final = sessions.authorize(c);
    sessions.revoke();
    sessions.revoke();
    expect(final?.aborted).toBe(true);
    expect(sessions.authorize(c)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('checks the deadline even when the event loop has not delivered the timer', () => {
    const sessions = new StudioSession();
    const token = sessions.issue();
    const signal = sessions.authorize(token);
    vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000);
    expect(sessions.authorize(token)).toBeNull();
    expect(signal?.aborted).toBe(true);
  });

  it('admits only the Studio route templates and methods at the exact Studio origin', () => {
    const persona = '/v1/personas/:personaId';
    for (const route of [
      '/v1/status',
      '/v1/personas',
      persona,
      persona + '/events',
      persona + '/events/:eventId',
    ]) {
      expect(isStudioRoute(STUDIO_DEV_ORIGIN, 'GET', route)).toBe(true);
      expect(isStudioRoute(STUDIO_DEV_ORIGIN, 'DELETE', route)).toBe(false);
      expect(isStudioRoute(STUDIO_DEV_ORIGIN, 'POST', route)).toBe(route === '/v1/personas');
      expect(isStudioRoute(undefined, 'GET', route)).toBe(false);
      expect(isStudioRoute(STUDIO_DEV_ORIGIN + '/', 'GET', route)).toBe(false);
    }
    for (const denied of [
      undefined,
      '/v1/adapters',
      '/v1/memory/read',
      '/v1/stimuli',
      persona + '/start',
      persona + '/security-mode',
      persona + '/sessions',
      persona + '/events/:eventId/content',
    ]) {
      expect(isStudioRoute(STUDIO_DEV_ORIGIN, 'GET', denied)).toBe(false);
      expect(isStudioRoute(STUDIO_DEV_ORIGIN, 'POST', denied)).toBe(false);
    }
  });

  it('creates private one-time pages and removes unclaimed grants on replacement, timeout or close', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-file-'));
    const launch = new StudioLaunch(dir);
    try {
      const first = launch.prepare();
      if (process.platform !== 'win32') expect(statSync(first).mode & 0o777).toBe(0o600);
      const content = readFileSync(first, 'utf8');
      expect(content).toContain('method="post" action="http://127.0.0.1:18701/local/connect"');
      expect(content).not.toMatch(/api\.token|studio_|[?&#]code=/u);
      const next = launch.prepare();
      expect(existsSync(first)).toBe(false);
      expect(content === readFileSync(next, 'utf8')).toBe(false);
      vi.advanceTimersByTime(59_999);
      expect(existsSync(next)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(existsSync(next)).toBe(false);
      const last = launch.prepare();
      launch.close();
      expect(existsSync(last)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      launch.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
