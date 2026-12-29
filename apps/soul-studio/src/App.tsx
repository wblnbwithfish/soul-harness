import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { createApi, DEFAULT_BASE_URL, type StudioApi } from './api/client';
import { isLocalSession, revokeLocalSession } from './auth/local-session';
import { TokenStore } from './auth/token-store';
import { Layout } from './components/Layout';
import { ConnectionPage } from './pages/ConnectionPage';
import { EventDetailPage } from './pages/EventDetailPage';
import { EventsPage } from './pages/EventsPage';
import { OverviewPage } from './pages/OverviewPage';
import { PersonaDetailPage } from './pages/PersonaDetailPage';
import { PersonasPage } from './pages/PersonasPage';
import { navigate } from './routing/route';
import { useRoute } from './routing/use-route';
import { useV2Session } from './ws/use-v2-session';

function baseUrl(): string {
  return (import.meta.env['VITE_SOUL_API_BASE'] as string | undefined) ?? DEFAULT_BASE_URL;
}

function notFound(): ReactNode {
  return (
    <section>
      <p className="eyebrow">Not found</p>
      <h1>页面不存在</h1>
      <p className="muted">使用顶部导航返回 Overview。</p>
    </section>
  );
}

interface AppProps {
  readonly initialStore?: TokenStore;
}

export function App({ initialStore }: AppProps): ReactNode {
  const store = useMemo(() => initialStore ?? new TokenStore(), [initialStore]);
  const [token, setToken] = useState<string | null>(() => store.load());
  const [notice, setNotice] = useState<string | null>(null);
  const route = useRoute();
  const endpoint = isLocalSession(token) ? DEFAULT_BASE_URL : baseUrl();
  const [revision, setRevision] = useState(0);
  const v2 = useV2Session(token, endpoint, revision);
  const resubscribe = (): void => setRevision((previous) => previous + 1);

  const expired = useCallback(() => {
    if (!isLocalSession(token) || store.load() !== token) return;
    store.clear();
    setToken(null);
    setNotice('本机会话已失效，请在启动窗口按回车重新打开 Studio。');
  }, [store, token]);
  useEffect(() => {
    if (v2.error === 'auth_failed') expired();
  }, [v2.error, expired]);

  const api: StudioApi | null = useMemo(
    () =>
      token === null ? null : createApi(token, { baseUrl: endpoint, onUnauthorized: expired }),
    [token, endpoint, expired],
  );

  async function connect(value: string, remember: boolean): Promise<void> {
    const next = createApi(value, {
      baseUrl: isLocalSession(value) ? DEFAULT_BASE_URL : baseUrl(),
    });
    await next.getStatus();
    store.save(value, remember);
    setNotice(null);
    setToken(value);
    navigate({ page: 'overview' });
  }

  function disconnect(): void {
    store.clear();
    setToken(null);
    if (isLocalSession(token)) {
      void revokeLocalSession(token).then((revoked) => {
        if (!revoked && store.load() === null) {
          setNotice('已清除此标签页的会话。未能确认服务端撤销，请关闭启动窗口以结束所有连接。');
        }
      });
    }
  }

  if (token === null || api === null) {
    return <ConnectionPage baseUrl={baseUrl()} onConnect={connect} notice={notice} />;
  }

  function content(): ReactNode {
    switch (route.page) {
      case 'overview':
        return <OverviewPage api={api as StudioApi} v2={v2} onResubscribe={resubscribe} />;
      case 'personas':
        return <PersonasPage api={api as StudioApi} onCreated={resubscribe} />;
      case 'persona':
        return <PersonaDetailPage api={api as StudioApi} personaId={route.personaId} />;
      case 'events':
        return <EventsPage api={api as StudioApi} personaId={route.personaId} />;
      case 'event':
        return (
          <EventDetailPage
            api={api as StudioApi}
            personaId={route.personaId}
            eventId={route.eventId}
          />
        );
      case 'not_found':
        return notFound();
    }
  }

  return (
    <Layout route={route} v2={v2} onDisconnect={disconnect}>
      {content()}
    </Layout>
  );
}
