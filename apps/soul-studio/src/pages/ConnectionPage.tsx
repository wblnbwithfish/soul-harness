import { useState, type FormEvent, type ReactNode } from 'react';

import { describeApiError } from '../api/client';

interface ConnectionPageProps {
  readonly baseUrl: string;
  readonly onConnect: (token: string, remember: boolean) => Promise<void>;
}

export function ConnectionPage({ baseUrl, onConnect }: ConnectionPageProps): ReactNode {
  const [token, setToken] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const value = token.trim();
    if (value.length === 0) {
      setError('请输入管理 Token');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConnect(value, remember);
      setToken('');
    } catch (cause) {
      setError(describeApiError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="connection">
      <section className="connection-card" aria-labelledby="connection-title">
        <p className="eyebrow">SH-011 · E1</p>
        <h1 id="connection-title">连接 Soul Daemon</h1>
        <p className="muted">
          管理 Bearer 只会发往 loopback Daemon。它不会进入 URL、Cookie 或日志。
        </p>
        <form onSubmit={submit} className="stack">
          <label htmlFor="token">管理 Token</label>
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.currentTarget.value)}
            disabled={busy}
          />
          <label className="checkbox-row" htmlFor="remember">
            <input
              id="remember"
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.currentTarget.checked)}
              disabled={busy}
            />
            仅在此标签页记住（sessionStorage）
          </label>
          <p className="hint">关闭此选项为严格内存模式：刷新页面后需要重新粘贴 Token。</p>
          <p className="base-url">Daemon: {baseUrl}</p>
          {error === null ? null : (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="button" disabled={busy}>
            {busy ? '连接中…' : '连接'}
          </button>
        </form>
      </section>
    </main>
  );
}
