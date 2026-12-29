import { useState, type FormEvent, type ReactNode } from 'react';

import { describeApiError } from '../api/client';

interface ConnectionPageProps {
  readonly baseUrl: string;
  readonly notice: string | null;
  readonly onConnect: (token: string, remember: boolean) => Promise<void>;
}

export function ConnectionPage({ baseUrl, onConnect, notice }: ConnectionPageProps): ReactNode {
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
        <p className="eyebrow">Soul Studio</p>
        <h1 id="connection-title">连接 Soul Daemon</h1>
        {notice === null ? (
          <p className="muted">
            双击 start.bat 可自动登录。服务已运行时，在启动窗口按回车即可重新打开。
          </p>
        ) : (
          <p role="status" className="muted">
            {notice}
          </p>
        )}
        <form onSubmit={submit} className="stack">
          <p className="hint">也可以用管理 Token 手动连接。</p>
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
            仅在此标签页记住
          </label>
          <p className="hint">取消勾选后，刷新页面需要重新输入 Token。</p>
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
