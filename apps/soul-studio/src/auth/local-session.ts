/** Consume the launcher response once, outside React's render/StrictMode cycle. */

import { TokenStore } from './token-store';

const STUDIO_ORIGIN = 'http://127.0.0.1:18701';

export function isLocalSession(token: string | null): token is `studio_${string}` {
  return token !== null && /^studio_[A-Za-z0-9_-]{43}$/u.test(token);
}

export function initialTokenStore(): TokenStore {
  const store = new TokenStore();
  const marker = document.querySelector<HTMLMetaElement>('meta[name="soul-studio-session"]');
  if (marker !== null) {
    const session = marker.content;
    marker.remove();
    // A failed handoff must not fall through to a previous admin credential.
    store.clear();
    if (
      location.origin === STUDIO_ORIGIN &&
      location.pathname === '/local/connect' &&
      location.search === '' &&
      isLocalSession(session)
    ) {
      history.replaceState(null, '', '/#/overview');
      store.save(session, true);
    }
  }
  return store;
}

export async function revokeLocalSession(token: string): Promise<boolean> {
  if (!isLocalSession(token) || location.origin !== STUDIO_ORIGIN) return false;
  try {
    const response = await fetch('/local/disconnect', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      credentials: 'omit',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      keepalive: true,
    });
    return response.status === 204;
  } catch {
    return false;
  }
}
