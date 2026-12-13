import { useMemo, useState, type ReactNode } from 'react';

import { createApi, type StudioApi } from './api/client';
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
  return (import.meta.env['VITE_SOUL_API_BASE'] as string | undefined) ?? 'http://127.0.0.1:18700';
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

export function App(): ReactNode {
  const store = useMemo(() => new TokenStore(), []);
  const [token, setToken] = useState<string | null>(() => store.load());
  const route = useRoute();
  const v2 = useV2Session(token, baseUrl());
  const api: StudioApi | null = useMemo(
    () => (token === null ? null : createApi(token, { baseUrl: baseUrl() })),
    [token],
  );

  async function connect(value: string, remember: boolean): Promise<void> {
    const next = createApi(value, { baseUrl: baseUrl() });
    await next.getStatus();
    store.save(value, remember);
    setToken(value);
    navigate({ page: 'overview' });
  }

  function disconnect(): void {
    store.clear();
    setToken(null);
  }

  if (token === null || api === null) {
    return <ConnectionPage baseUrl={baseUrl()} onConnect={connect} />;
  }

  function content(): ReactNode {
    switch (route.page) {
      case 'overview':
        return <OverviewPage api={api as StudioApi} v2={v2} />;
      case 'personas':
        return <PersonasPage api={api as StudioApi} />;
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
