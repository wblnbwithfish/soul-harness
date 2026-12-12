import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { PersonaView } from '../api/types';
import { formatTime, text } from '../components/format';
import { navigate } from '../routing/route';

interface PersonaDetailPageProps {
  readonly api: StudioApi;
  readonly personaId: string;
}

export function PersonaDetailPage({ api, personaId }: PersonaDetailPageProps): ReactNode {
  const [persona, setPersona] = useState<PersonaView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setPersona(await api.getPersona(personaId));
    } catch (cause) {
      setError(describeApiError(cause));
    } finally {
      setLoading(false);
    }
  }, [api, personaId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section>
      <header className="page-header">
        <div>
          <p className="eyebrow">Persona</p>
          <h1>{persona?.displayName ?? personaId}</h1>
        </div>
        <button
          type="button"
          className="button button-quiet"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </header>
      {error === null ? null : (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {persona === null ? null : (
        <article className="panel">
          <dl>
            <dt>id</dt>
            <dd className="mono">{persona.id}</dd>
            <dt>state</dt>
            <dd>{text(persona.state)}</dd>
            <dt>version</dt>
            <dd>{text(persona.version)}</dd>
            <dt>created</dt>
            <dd>{formatTime(persona.createdAt)}</dd>
            <dt>updated</dt>
            <dd>{formatTime(persona.updatedAt)}</dd>
          </dl>
          <div className="actions">
            <button
              type="button"
              className="button button-quiet"
              onClick={() => navigate({ page: 'events', personaId: persona.id })}
            >
              查看 Events
            </button>
          </div>
        </article>
      )}
    </section>
  );
}
