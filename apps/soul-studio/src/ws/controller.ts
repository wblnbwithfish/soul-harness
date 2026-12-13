import { V2_PROTOCOL } from './state';
import type { V2State, V2Action } from './state';
import { INITIAL_V2_STATE, reduceV2 } from './state';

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

export interface V2ControllerOptions {
  readonly token: string;
  readonly url: string;
  readonly transportFactory: V2TransportFactory;
  readonly onState: (state: V2State) => void;
}

export interface V2Controller {
  start(): void;
  stop(): void;
  state(): V2State;
}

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

export function createV2Controller(options: V2ControllerOptions): V2Controller {
  let current = INITIAL_V2_STATE;
  let transport: V2Transport | null = null;
  let started = false;
  let openedProtocol: string | null = null;
  let authSent = false;

  const publish = (next: V2State): void => {
    current = next;
    options.onState(next);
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

  return {
    start(): void {
      if (started) return;
      started = true;
      openedProtocol = null;
      authSent = false;
      dispatch({ type: 'start' });
      const handlers: V2TransportHandlers = {
        onOpen(protocol) {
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
          dispatch({ type: 'server_message', message: parseServerMessage(data) });
        },
        onError() {
          dispatch({ type: 'transport_error' });
        },
        onClose(code, reason) {
          if (!started) return;
          dispatch({ type: 'transport_closed', code, reason });
        },
      };
      try {
        transport = options.transportFactory(options.url, V2_PROTOCOL, handlers);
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
        dispatch({ type: 'transport_error' });
      }
    },
    stop(): void {
      if (!started) return;
      started = false;
      try {
        transport?.close(1000, 'studio_stop');
      } catch {
        // Socket already closed.
      }
      transport = null;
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
