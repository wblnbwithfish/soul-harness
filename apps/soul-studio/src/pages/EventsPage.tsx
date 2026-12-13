import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { EventView, PersonaView } from '../api/types';
import type { PersonaId } from '@soul-harness/contracts';
import { formatTime, text } from '../components/format';
import { navigate } from '../routing/route';

interface EventsPageProps {
  readonly api: StudioApi;
  readonly personaId: string | null;
}

export function EventsPage({ api, personaId }: EventsPageProps): ReactNode {
  const [personas, setPersonas] = useState<readonly PersonaView[]>([]);
  const [events, setEvents] = useState<readonly EventView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listPersonas();
      setPersonas(list);
      if (personaId === null) {
        setEvents(null);
      } else {
        setEvents(await api.listEvents(personaId));
      }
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
          <p className="eyebrow">Events</p>
          <h1>事件</h1>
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
      <div className="inline-form">
        <label htmlFor="persona-select">Persona</label>
        <select
          id="persona-select"
          value={personaId ?? ''}
          onChange={(event) => {
            const next = event.currentTarget.value;
            navigate(
              next.length === 0
                ? { page: 'events', personaId: null }
                : { page: 'events', personaId: next as PersonaView['id'] },
            );
          }}
        >
          <option value="">请选择</option>
          {personas.map((persona) => (
            <option key={persona.id} value={persona.id}>
              {persona.displayName}
            </option>
          ))}
        </select>
      </div>
      {error === null ? null : (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {personaId === null ? (
        <p className="muted">选择一个 Persona 查看 Event 元数据。</p>
      ) : events === null ? (
        <p className="muted">加载中…</p>
      ) : events.length === 0 ? (
        <p className="muted">该 Persona 没有 Event。</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Status</th>
                <th>Reason</th>
                <th>Received</th>
                <th>Occurred</th>
                <th>Archive</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id}>
                  <td className="mono">{event.id}</td>
                  <td>
                    <span className="badge">{text(event.status)}</span>
                  </td>
                  <td>{text(event.statusReason)}</td>
                  <td>{formatTime(event.receivedAt)}</td>
                  <td>{formatTime(event.occurredAt)}</td>
                  <td>{text(event.archiveState)}</td>
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        navigate({
                          page: 'event',
                          personaId: personaId as PersonaId,
                          eventId: event.id,
                        })
                      }
                    >
                      查看
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
