// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../src/App';

const TOKEN = 'secret-token-123';
const PERSONA_ID = 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';
const EVENT_ID = 'evt_01JQ8Z3K5M7P9R2T4V6X8Z0ABC';

const STATUS = {
  phase: 'RUNNING',
  pid: 42,
  startedAt: '2026-12-29T00:01:02.000Z',
  bootId: 'boot-1',
  storeOpen: true,
  lockHeld: true,
  personaLifecycleAssembled: true,
  recovery: {},
  scheduler: { state: 'running' },
  components: {
    eventBus: { assembled: true, initialized: true, transport: 'adapter_http', acceptsInput: true },
    httpApi: 'running',
    healthEndpoint: 'running',
  },
  capabilities: {
    eventIngress: 'available_adapter_http',
    eventBus: 'assembled_no_transport',
    taskDispatch: 'unavailable_no_handlers',
  },
};

const PERSONA = {
  id: PERSONA_ID,
  displayName: 'A',
  state: 'RUNNING',
  version: 1,
  createdAt: 1,
  updatedAt: 2,
};

const EVENT = {
  id: EVENT_ID,
  status: 'accepted',
  statusReason: null,
  receivedAt: 3,
  occurredAt: null,
  archiveState: 'none',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface FetchOptions {
  readonly personas?: readonly unknown[];
  readonly events?: readonly unknown[];
  readonly personasStatus?: number;
  readonly eventsStatus?: number;
}

function installFetch(options: FetchOptions = {}): ReturnType<typeof vi.fn> {
  const personas = options.personas ?? [PERSONA];
  const events = options.events ?? [EVENT];
  const personasStatus = options.personasStatus ?? 200;
  const eventsStatus = options.eventsStatus ?? 200;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    if (url.endsWith('/v1/status')) return json(STATUS);
    if (url.endsWith('/v1/health/live')) return json({ status: 'ok' });
    if (url.endsWith('/v1/health/ready')) return json({ status: 'ready' });
    if (url.endsWith('/v1/personas') && method === 'POST') {
      return json(
        { persona: { ...PERSONA, id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD', displayName: 'B' } },
        201,
      );
    }
    if (url.endsWith('/v1/personas?limit=50')) {
      if (personasStatus !== 200) return json({ error: { message: 'server' } }, personasStatus);
      return json({ personas });
    }
    if (url.endsWith(`/v1/personas/${PERSONA_ID}`)) return json({ persona: PERSONA });
    if (url.endsWith('/v1/personas/psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD')) {
      return json({
        persona: { ...PERSONA, id: 'psn_01JQ8Z3K5M7P9R2T4V6X8Z0ABD', displayName: 'B' },
      });
    }
    if (url.endsWith(`/v1/personas/${PERSONA_ID}/events?limit=50`)) {
      if (eventsStatus !== 200) return json({ error: { message: 'server' } }, eventsStatus);
      return json({ events });
    }
    if (url.endsWith(`/v1/personas/${PERSONA_ID}/events/${EVENT_ID}`)) {
      return json({ event: EVENT });
    }
    return json({ error: { message: 'unexpected request' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  sessionStorage.clear();
  window.location.hash = '';
  vi.stubGlobal(
    'WebSocket',
    class FakeWebSocket {
      static readonly OPEN = 1;
      static readonly CLOSED = 3;
      readyState = 0;
      protocol = 'soul.ws.v2';
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((event: { code: number; reason: string }) => void) | null = null;
      send(): void {}
      close(): void {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('Studio E1 shell', () => {
  it('clears a revoked launch session on HTTP 401 even without a live socket', async () => {
    sessionStorage.setItem('soul.studio.session.token', 'studio_' + 'a'.repeat(43));
    vi.stubGlobal('fetch', async () => json({ error: 'not_for_display' }, 401));
    render(<App />);
    expect(await screen.findByText(/本机会话已失效/u)).toBeTruthy();
    expect(screen.getByLabelText('管理 Token')).toBeTruthy();
    expect(sessionStorage.getItem('soul.studio.session.token')).toBeNull();
    expect(document.body.innerHTML).not.toContain('not_for_display');
  });

  it('logs in, reads Overview/Personas/Events, creates a Persona, and does not expose the token', async () => {
    installFetch();
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByLabelText('管理 Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: '连接' }));

    await screen.findByRole('heading', { name: 'Daemon 状态' });
    expect(screen.getByText('启动时间').nextElementSibling?.textContent).toContain('2026');
    expect(screen.getByText('available_adapter_http')).toBeTruthy();
    expect(screen.getByText('assembled_no_transport')).toBeTruthy();
    expect(sessionStorage.getItem('soul.studio.session.token')).toBe(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);

    await user.click(screen.getByRole('link', { name: 'Personas' }));
    await screen.findByRole('heading', { name: '人格' });
    await user.type(screen.getByLabelText('新建 Persona'), 'B');
    await user.click(screen.getByRole('button', { name: '创建' }));
    await screen.findByRole('heading', { name: 'B' });

    await user.click(screen.getByRole('link', { name: 'Events' }));
    await screen.findByRole('heading', { name: '事件' });
    await user.selectOptions(screen.getByLabelText('Persona'), PERSONA_ID);
    await waitFor(() => expect(screen.getByText(EVENT_ID)).toBeTruthy());
    expect(screen.getByText('accepted')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '查看' }));
    await screen.findByRole('heading', { name: EVENT_ID });
    expect(screen.getByText('仅展示 Event 元数据；不渲染正文、摘要或 Archive 内容。')).toBeTruthy();
  });

  it('shows the Personas empty state', async () => {
    installFetch({ personas: [] });
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('管理 Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: '连接' }));
    await user.click(screen.getByRole('link', { name: 'Personas' }));
    expect(await screen.findByText('还没有 Persona。')).toBeTruthy();
  });

  it('shows a fixed Personas error state', async () => {
    installFetch({ personasStatus: 500 });
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('管理 Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: '连接' }));
    await user.click(screen.getByRole('link', { name: 'Personas' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Daemon 返回了无法处理的响应');
  });

  it('shows the Events empty state', async () => {
    installFetch({ events: [] });
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('管理 Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: '连接' }));
    await user.click(screen.getByRole('link', { name: 'Events' }));
    await user.selectOptions(await screen.findByLabelText('Persona'), PERSONA_ID);
    expect(await screen.findByText('该 Persona 没有 Event。')).toBeTruthy();
  });

  it('shows a fixed Events error state', async () => {
    installFetch({ eventsStatus: 500 });
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByLabelText('管理 Token'), TOKEN);
    await user.click(screen.getByRole('button', { name: '连接' }));
    await user.click(screen.getByRole('link', { name: 'Events' }));
    await user.selectOptions(await screen.findByLabelText('Persona'), PERSONA_ID);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Daemon 返回了无法处理的响应');
  });
});
