import type { ApiOptions, EventView, PersonaView, Readiness, StatusView } from './types';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:18700';

export type ApiErrorKind =
  | 'authentication'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'too_large'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'internal';

const MESSAGES: Readonly<Record<ApiErrorKind, string>> = {
  authentication: '认证失败，请检查管理 Token',
  forbidden: '没有权限执行该操作',
  not_found: '请求的资源不存在',
  invalid: '请求参数无效',
  too_large: '请求体过大',
  rate_limited: '请求过于频繁，请稍后重试',
  unavailable: 'Daemon 暂不可用',
  network: '无法连接 Daemon',
  internal: 'Daemon 返回了无法处理的响应',
};

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;

  constructor(kind: ApiErrorKind, status: number | null = null) {
    super(MESSAGES[kind]);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

function mapStatus(status: number): ApiErrorKind {
  switch (status) {
    case 400:
    case 422:
      return 'invalid';
    case 401:
      return 'authentication';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 413:
      return 'too_large';
    case 429:
      return 'rate_limited';
    case 502:
    case 503:
    case 504:
      return 'unavailable';
    default:
      return 'internal';
  }
}

function baseUrl(options: ApiOptions | undefined): string {
  const candidate = options?.baseUrl ?? import.meta.env['VITE_SOUL_API_BASE'] ?? DEFAULT_BASE_URL;
  return candidate.replace(/\/+$/u, '');
}

async function request<T>(
  token: string | null,
  path: string,
  init: RequestInit,
  options: ApiOptions | undefined,
): Promise<T> {
  if (token === '') {
    throw new ApiError('authentication');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  let response: Response;
  try {
    const headers = new Headers(init.headers);
    headers.set('accept', 'application/json');
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    if (token !== null) headers.set('authorization', `Bearer ${token}`);
    response = await fetchImpl(`${baseUrl(options)}${path}`, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers,
    });
  } catch {
    throw new ApiError('network');
  }
  if (response.status === 401) options?.onUnauthorized?.();
  if (!response.ok) {
    throw new ApiError(mapStatus(response.status), response.status);
  }
  const text = await response.text();
  if (text.length === 0) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError('internal', response.status);
  }
}

function idPath(value: string): string {
  return encodeURIComponent(value);
}

export interface StudioApi {
  getStatus(): Promise<StatusView>;
  getLive(): Promise<{ readonly status: string }>;
  getReadiness(): Promise<Readiness>;
  listPersonas(limit?: number): Promise<readonly PersonaView[]>;
  createPersona(displayName: string): Promise<PersonaView>;
  getPersona(personaId: string): Promise<PersonaView>;
  listEvents(personaId: string, limit?: number): Promise<readonly EventView[]>;
  getEvent(personaId: string, eventId: string): Promise<EventView>;
}

export function createApi(token: string, options?: ApiOptions): StudioApi {
  const opts = options;
  const get = <T>(path: string): Promise<T> => request<T>(token, path, { method: 'GET' }, opts);
  return {
    getStatus: () => get<StatusView>('/v1/status'),
    // Both health probes are public. A Bearer would unnecessarily trigger
    // two extra CORS preflights against the shared loopback rate limit.
    getLive: () => request(null, '/v1/health/live', { method: 'GET' }, opts),
    getReadiness: () => fetchImplReadiness(opts),
    listPersonas: async (limit = 50) => {
      const body = await get<{ readonly personas: readonly PersonaView[] }>(
        `/v1/personas?limit=${encodeURIComponent(String(limit))}`,
      );
      return body.personas;
    },
    createPersona: async (displayName) => {
      const body = await request<{ readonly persona: PersonaView }>(
        token,
        '/v1/personas',
        { method: 'POST', body: JSON.stringify({ displayName }) },
        opts,
      );
      return body.persona;
    },
    getPersona: async (personaId) => {
      const body = await get<{ readonly persona: PersonaView }>(
        `/v1/personas/${idPath(personaId)}`,
      );
      return body.persona;
    },
    listEvents: async (personaId, limit = 50) => {
      const body = await get<{ readonly events: readonly EventView[] }>(
        `/v1/personas/${idPath(personaId)}/events?limit=${encodeURIComponent(String(limit))}`,
      );
      return body.events;
    },
    getEvent: async (personaId, eventId) => {
      const body = await get<{ readonly event: EventView }>(
        `/v1/personas/${idPath(personaId)}/events/${idPath(eventId)}`,
      );
      return body.event;
    },
  };
}

async function fetchImplReadiness(options: ApiOptions | undefined): Promise<Readiness> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl(options)}/v1/health/ready`, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new ApiError('network');
  }
  if (response.status === 200) return { ready: true, status: 'ready' };
  if (response.status === 503) return { ready: false, status: 'not_ready' };
  throw new ApiError(mapStatus(response.status), response.status);
}

export function describeApiError(error: unknown): string {
  return error instanceof ApiError ? error.message : '发生未知错误';
}
