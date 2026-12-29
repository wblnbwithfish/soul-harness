// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://127.0.0.1:18701/"}
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initialTokenStore, revokeLocalSession } from '../src/auth/local-session';
import { TOKEN_STORAGE_KEY } from '../src/auth/token-store';

const SESSION = 'studio_' + 'y'.repeat(43);

function marker(path: string, content = SESSION): void {
  history.replaceState(null, '', path);
  const meta = document.createElement('meta');
  meta.name = 'soul-studio-session';
  meta.content = content;
  document.head.append(meta);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
  sessionStorage.clear();
});

describe('local startup', () => {
  it('takes a single launch response before React renders and keeps the session through reload', () => {
    marker('/local/connect');
    sessionStorage.setItem(TOKEN_STORAGE_KEY, 'old-admin');
    expect(initialTokenStore().load()).toBe(SESSION);
    expect(document.head.innerHTML).not.toContain(SESSION);
    expect(location.href).toBe('http://127.0.0.1:18701/#/overview');
    expect(initialTokenStore().load()).toBe(SESSION);
  });

  it('keeps the launch session in memory when browser storage is disabled', () => {
    marker('/local/connect');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('disabled');
    });
    expect(initialTokenStore().load()).toBe(SESSION);
    expect(initialTokenStore().load()).toBeNull();
  });

  it('discards malformed and misplaced markers without restoring previous admin access', () => {
    for (const path of ['/', '/local/connect?extra=1', '/local/connect']) {
      marker(path, path === '/local/connect' ? 'invalid' : SESSION);
      sessionStorage.setItem(TOKEN_STORAGE_KEY, 'old-admin');
      expect(initialTokenStore().load()).toBeNull();
      expect(document.querySelector('meta[name=soul-studio-session]')).toBeNull();
    }
  });

  it('does not forward an admin credential to Studio, including on redirect or failed logout', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', send);
    expect(await revokeLocalSession('x'.repeat(43))).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await revokeLocalSession(SESSION)).toBe(false);
    expect(send).toHaveBeenCalledWith(
      '/local/disconnect',
      expect.objectContaining({
        method: 'POST',
        mode: 'same-origin',
        redirect: 'error',
        credentials: 'omit',
      }),
    );
  });
});
