import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { PersonaView } from '../api/types';
import { formatTime, text } from '../components/format';
import { navigate } from '../routing/route';

interface PersonasPageProps {
  readonly api: StudioApi;
  readonly onCreated: () => void;
}

export function PersonasPage({ api, onCreated }: PersonasPageProps): ReactNode {
  const [personas, setPersonas] = useState<readonly PersonaView[] | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      setPersonas(await api.listPersonas());
    } catch (cause) {
      setError(describeApiError(cause));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const name = displayName.trim();
    if (name.length === 0) {
      setError('请输入 Persona 名称');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const persona = await api.createPersona(name);
      // WS v2 takes the default subscription snapshot when the connection starts.
      onCreated();
      setDisplayName('');
      setPersonas((current) => (current === null ? [persona] : [persona, ...current]));
      navigate({ page: 'persona', personaId: persona.id });
    } catch (cause) {
      setError(describeApiError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <header className="page-header">
        <div>
          <p className="eyebrow">Personas</p>
          <h1>人格</h1>
        </div>
      </header>
      <form className="inline-form" onSubmit={create}>
        <label htmlFor="displayName">新建 Persona</label>
        <input
          id="displayName"
          value={displayName}
          onChange={(event) => setDisplayName(event.currentTarget.value)}
          maxLength={128}
          disabled={busy}
          placeholder="displayName"
        />
        <button type="submit" className="button" disabled={busy}>
          {busy ? '创建中…' : '创建'}
        </button>
      </form>
      {error === null ? null : (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {personas === null ? (
        <p className="muted">加载中…</p>
      ) : personas.length === 0 ? (
        <p className="muted">还没有 Persona。</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Display name</th>
                <th>State</th>
                <th>Version</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {personas.map((persona) => (
                <tr key={persona.id}>
                  <td>{persona.displayName}</td>
                  <td>
                    <span className="badge">{text(persona.state)}</span>
                  </td>
                  <td>{text(persona.version)}</td>
                  <td>{formatTime(persona.updatedAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => navigate({ page: 'persona', personaId: persona.id })}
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
