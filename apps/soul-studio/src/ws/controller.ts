import { INITIAL_V2_STATE, MAX_RECONNECT_ATTEMPTS, V2_PROTOCOL, reduceV2 } from './state';
import type { V2Action, V2State } from './state';

export interface V2TransportHandlers {
  readonly onOpen: (protocol: string) => void;
  readonly onMessage: (data: string) => void;
  readonly onError: () => void;
  readonly onClose: (code: number, reason: string) => void;
}

export interface V2Transport {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type V2TransportFactory = (
  url: string,
  protocol: string,
  handlers: V2TransportHandlers,
) => V2Transport;

/** Injectable timer seam so reconnect tests never depend on wall-clock time. */
export interface V2Timers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface V2BackoffOptions {
  readonly baseDelayMs: number;
  readonly slowClientBaseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}

export interface V2ControllerOptions {
  readonly token: string;
  readonly url: string;
  readonly transportFactory: V2TransportFactory;
  readonly onState: (state: V2State) => void;
  readonly timers?: V2Timers;
  readonly backoff?: Partial<V2BackoffOptions>;
}

export interface V2Controller {
  start(): void;
  stop(): void;
  state(): V2State;
}

const DEFAULT_BACKOFF: V2BackoffOptions = {
  baseDelayMs: 500,
  slowClientBaseDelayMs: 1_000,
  maxDelayMs: 8_000,
  maxAttempts: MAX_RECONNECT_ATTEMPTS,
};

const defaultTimers: V2Timers = {
  setTimeout(callback, delayMs) {
    return globalThis.setTimeout(callback, delayMs);
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export function wsUrl(baseUrl: string): string {
  const url = new URL('/v1/ws', baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export function parseServerMessage(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function reconnectDelay(attempt: number, code: number, options: V2BackoffOptions): number {
  const base = code === 1013 ? options.slowClientBaseDelayMs : options.baseDelayMs;
  const exponent = Math.max(0, attempt - 1);
  return Math.min(base * 2 ** exponent, options.maxDelayMs);
}

export function createV2Controller(options: V2ControllerOptions): V2Controller {
  let current = INITIAL_V2_STATE;
  let transport: V2Transport | null = null;
  let started = false;
  let openedProtocol: string | null = null;
  let authSent = false;
  let connectionEpoch = 0;
  let attempt = 0;
  let retryTimer: unknown = null;
  const backoff: V2BackoffOptions = { ...DEFAULT_BACKOFF, ...options.backoff };
  const timers = options.timers ?? defaultTimers;

  const publish = (next: V2State): void => {
    current = next;
    options.onState(next);
  };

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const flushPulls = (): void => {
    if (transport === null || openedProtocol !== V2_PROTOCOL) return;
    const requests = current.pullRequests;
    if (requests.length === 0) return;
    try {
      for (const request of requests) {
        transport.send(JSON.stringify({ type: 'pull', personaIds: [request.personaId] }));
      }
      publish(
        reduceV2(current, {
          type: 'pull_sent',
          personaIds: requests.map((request) => request.personaId),
        }),
      );
    } catch {
      publish(reduceV2(current, { type: 'transport_error' }));
    }
  };

  const dispatch = (action: V2Action): void => {
    publish(reduceV2(current, action));
    flushPulls();
  };

  const sendAuth = (): void => {
    if (openedProtocol !== V2_PROTOCOL || transport === null || authSent) return;
    authSent = true;
    // E3: only auth on open; subscription is deliberately omitted (O7).
    transport.send(JSON.stringify({ type: 'auth', token: options.token }));
  };

  const scheduleRetry = (code: number): void => {
    clearRetry();
    const delay = reconnectDelay(attempt, code, backoff);
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      if (!started) return;
      openConnection(true);
    }, delay);
  };

  const handleClose = (code: number, reason: string): void => {
    if (!started) return;
    if (current.phase === 'unsupported') return;
    // Any close permanently invalidates this connection's handlers.
    connectionEpoch += 1;
    transport = null;
    clearRetry();
    if (code === 1008) {
      dispatch({
        type: 'transport_closed',
        code,
        reason,
        willRetry: false,
        attempt: 0,
      });
      attempt = 0;
      return;
    }
    if (code === 1000) {
      dispatch({
        type: 'transport_closed',
        code,
        reason,
        willRetry: false,
        attempt: 0,
      });
      return;
    }
    attempt += 1;
    const willRetry = attempt <= backoff.maxAttempts;
    dispatch({ type: 'transport_closed', code, reason, willRetry, attempt });
    if (willRetry && current.phase === 'reconnecting') scheduleRetry(code);
  };

  const openConnection = (reconnecting: boolean): void => {
    connectionEpoch += 1;
    const epoch = connectionEpoch;
    transport = null;
    openedProtocol = null;
    authSent = false;
    dispatch(reconnecting ? { type: 'reconnect' } : { type: 'start' });

    const handlers: V2TransportHandlers = {
      onOpen(protocol) {
        if (epoch !== connectionEpoch) return;
        openedProtocol = protocol;
        dispatch({ type: 'transport_open', protocol });
        if (protocol !== V2_PROTOCOL) {
          try {
            transport?.close(1002, 'unsupported_v2');
          } catch {
            // Transport may not be assigned yet.
          }
          return;
        }
        sendAuth();
      },
      onMessage(data) {
        if (epoch !== connectionEpoch) return;
        dispatch({ type: 'server_message', message: parseServerMessage(data) });
        if (current.phase === 'live') attempt = 0;
      },
      onError() {
        if (epoch !== connectionEpoch) return;
        handleClose(1006, 'transport_error');
      },
      onClose(code, reason) {
        if (epoch !== connectionEpoch) return;
        handleClose(code, reason);
      },
    };

    try {
      transport = options.transportFactory(options.url, V2_PROTOCOL, handlers);
      if (epoch !== connectionEpoch) {
        try {
          transport.close(1002, 'stale_connection');
        } catch {
          // Best effort.
        }
        transport = null;
        return;
      }
      // A test transport may call onOpen synchronously before returning.
      if (openedProtocol !== null && openedProtocol !== V2_PROTOCOL) {
        try {
          transport.close(1002, 'unsupported_v2');
        } catch {
          // Transport may already be closed.
        }
      }
      sendAuth();
    } catch {
      transport = null;
      handleClose(1006, 'transport_error');
    }
  };

  return {
    start(): void {
      if (started) return;
      started = true;
      attempt = 0;
      clearRetry();
      current = INITIAL_V2_STATE;
      openConnection(false);
    },
    stop(): void {
      if (!started) return;
      started = false;
      connectionEpoch += 1;
      clearRetry();
      try {
        transport?.close(1000, 'studio_stop');
      } catch {
        // Socket already closed.
      }
      transport = null;
      attempt = 0;
      dispatch({ type: 'stop' });
    },
    state(): V2State {
      return current;
    },
  };
}

/** Browser adapter; kept outside the reducer so tests can inject transports. */
export const browserTransportFactory: V2TransportFactory = (url, protocol, handlers) => {
  const socket = new WebSocket(url, [protocol]);
  socket.onopen = () => handlers.onOpen(socket.protocol);
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') handlers.onMessage(event.data);
    else handlers.onError();
  };
  socket.onerror = () => handlers.onError();
  socket.onclose = (event) => handlers.onClose(event.code, event.reason);
  return {
    send(data) {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    close(code, reason) {
      socket.close(code, reason);
    },
  };
};
