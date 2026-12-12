import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { EventView } from '../api/types';
import { formatTime, text } from '../components/format';

interface EventDetailPageProps {
  readonly api: StudioApi;
  readonly personaId: string;
  readonly eventId: string;
}

export function EventDetailPage({ api, personaId, eventId }: EventDetailPageProps): ReactNode {
  const [event, setEvent] = useState<EventView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setEvent(await api.getEvent(personaId, eventId));
    } catch (cause) {
      setError(describeApiError(cause));
    } finally {
      setLoading(false);
    }
  }, [api, eventId, personaId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section>
      <header className="page-header">
        <div>
          <p className="eyebrow">Event</p>
          <h1 className="mono">{eventId}</h1>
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
      {event === null ? null : (
        <article className="panel">
          <dl>
            <dt>id</dt>
            <dd className="mono">{event.id}</dd>
            <dt>status</dt>
            <dd>{text(event.status)}</dd>
            <dt>statusReason</dt>
            <dd>{text(event.statusReason)}</dd>
            <dt>receivedAt</dt>
            <dd>{formatTime(event.receivedAt)}</dd>
            <dt>occurredAt</dt>
            <dd>{formatTime(event.occurredAt)}</dd>
            <dt>archiveState</dt>
            <dd>{text(event.archiveState)}</dd>
          </dl>
          <p className="hint">仅展示 Event 元数据；不渲染正文、摘要或 Archive 内容。</p>
        </article>
      )}
    </section>
  );
}
