/**
 * Local management HTTP server.
 *
 * The server receives only the narrow DaemonApi facade and the token verifier.
 * It never receives a Store, a Repository collection, or a Runtime handle.
 * Fastify request logging is disabled: request bodies, headers and tokens are
 * not part of the operational log stream.
 */

import type { IncomingMessage } from 'node:http';

import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';

import { DaemonError } from '../errors.js';
import { ApiError, apiErrorEnvelope } from './errors.js';
import type { DaemonApi } from './daemon-api.js';
import { isStudioRoute, type StudioVerifier } from './studio-session.js';
import type { ApiTokenVerifier } from './token.js';
import type { Readiness } from './wire.js';
import { API_BODY_LIMIT_BYTES, API_HOST, API_PORT } from './wire.js';
import { assertBearer } from './http/auth.js';
import { sendHttpError } from './http/errors.js';
import { applyCors, assertHost, assertOrigin } from './http/host-origin.js';
import { TokenBucket } from './http/limits.js';
import { WebSocketHub } from './ws.js';
import type { WsV2Services } from './ws-v2.js';
import { hasSubprotocol, WS_MAX_FRAME_BYTES, WS_SUBPROTOCOL } from './ws-protocol.js';
import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES,
  selectWsSubprotocol,
  WS_V2_SUBPROTOCOL,
} from '@soul-harness/contracts';
import { registerEventReadRoutes } from './routes/events-read.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerPersonaReadRoutes } from './routes/personas-read.js';
import { registerPersonaWriteRoutes } from './routes/personas-write.js';
import { registerSessionReadRoutes } from './routes/sessions-read.js';
import { registerStatusRoute } from './routes/status.js';
import { registerTaskReadRoutes } from './routes/tasks-read.js';
import {
  registerNotificationManagementRoutes,
  type NotificationManagementServices,
} from './routes/notification-management.js';
import {
  registerAdapterManagementRoutes,
  type AdapterManagementServices,
} from './routes/adapter-management.js';
import { registerStimulusRoutes, type StimulusServices } from './routes/stimuli.js';
import { registerFactualGateRoutes, type FactualGateRouteServices } from './routes/factual-gate.js';
import {
  registerMemoryProposeRoutes,
  type MemoryProposeRouteServices,
} from './routes/memory-propose.js';
import { registerMemoryReadRoutes, type MemoryReadRouteServices } from './routes/memory-read.js';
import { registerSecurityModeRoutes, type SecurityModeServices } from './routes/security-mode.js';
import {
  registerMemoryForgetRoutes,
  type MemoryForgetRouteServices,
} from './routes/memory-forget.js';

export type LocalApiState = 'assembled' | 'running' | 'draining' | 'stopped' | 'failed';

export interface LocalApiServer {
  readonly state: LocalApiState;
  readonly listening: boolean;
  /** Exposed for fastify.inject unit tests; Daemon does not use it. */
  readonly app: FastifyInstance;
  listen(): Promise<void>;
  beginDrain(): Promise<void>;
  close(): Promise<void>;
}

export interface LocalApiServerOptions {
  readonly api: DaemonApi;
  readonly token: ApiTokenVerifier;
  readonly studioSession?: StudioVerifier;
  readonly readiness: () => Readiness;
  /** Tests may use 0; production omits this and gets API_PORT. */
  readonly port?: number;
  /** Fake monotonic clock for token-bucket tests. */
  readonly clock?: () => number;
  /** E4b v2 connection services; omitted in v1-only tests. */
  readonly v2?: WsV2Services;
  /** E6 management routes; omitted in v1-only tests. */
  readonly management?: NotificationManagementServices;
  /** E2b adapter management routes; omitted in v1-only tests. */
  readonly adapters?: AdapterManagementServices;
  /** E3 external stimulus transport; omitted in v1-only tests. */
  readonly stimuli?: StimulusServices;
  /** E4 factual reading gate (per-adapter capability, not management Bearer). */
  readonly factualGate?: FactualGateRouteServices;
  /** E5 external memory proposal submission (per-adapter capability). */
  readonly memoryPropose?: MemoryProposeRouteServices;
  /** E6 read-only subjective memory API (per-adapter capability). */
  readonly memoryRead?: MemoryReadRouteServices;
  /** E4 security_mode management routes (management Bearer). */
  readonly securityModes?: SecurityModeServices;
  /** E7 forgetting management route (management Bearer). */
  readonly memoryForget?: MemoryForgetRouteServices;
}

/** Exact POST paths exempt from management Bearer (capability-authenticated). */
const CAPABILITY_POST_ROUTES: ReadonlySet<string> = new Set([
  '/v1/factual/gate',
  '/v1/memory/propose',
  '/v1/memory/read',
]);

interface ServerRuntime {
  readonly app: FastifyInstance;
  readonly hub: WebSocketHub;
}

function createApp(options: LocalApiServerOptions, getState: () => LocalApiState): ServerRuntime {
  // `logger: false` keeps Fastify from serializing request bodies or headers.
  const app = Fastify({
    logger: false,
    bodyLimit: API_BODY_LIMIT_BYTES,
    connectionTimeout: 30_000,
    keepAliveTimeout: 5_000,
    maxRequestsPerSocket: 1_000,
    trustProxy: false,
  });

  const bucket = new TokenBucket({
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const hub = new WebSocketHub({
    api: options.api,
    token: options.token,
    ...(options.studioSession === undefined ? {} : { studioSession: options.studioSession }),
    ...(options.v2 === undefined ? {} : { v2: options.v2 }),
  });

  app.register(websocket, {
    options: {
      maxPayload: WS_MAX_FRAME_BYTES,
      handleProtocols: (protocols: Set<string>) => {
        const offered = [...protocols].join(',');
        const selected = selectWsSubprotocol(offered);
        if (selected === WS_V2_SUBPROTOCOL) {
          if (options.v2 !== undefined) return WS_V2_SUBPROTOCOL;
          return protocols.has(WS_SUBPROTOCOL) ? WS_SUBPROTOCOL : false;
        }
        return selected === WS_SUBPROTOCOL ? WS_SUBPROTOCOL : false;
      },
      verifyClient: (
        info: { readonly req: IncomingMessage; readonly origin?: string },
        next: (
          accepted: boolean,
          code?: number,
          message?: string,
          headers?: Record<string, string>,
        ) => void,
      ): void => {
        const reject = (code: number, error: ApiError): void => {
          next(false, code, JSON.stringify(apiErrorEnvelope(error)), {
            'Content-Type': 'application/json',
          });
        };
        try {
          assertHost(info.req.headers.host);
          assertOrigin(info.req.headers.origin);
        } catch {
          reject(403, new ApiError('forbidden'));
          return;
        }
        if (!bucket.take()) {
          reject(429, new ApiError('rate_limited'));
          return;
        }
        if (info.req.url?.includes('?')) {
          reject(400, new ApiError('invalid_request'));
          return;
        }
        if (!hasSubprotocol(info.req.headers['sec-websocket-protocol'])) {
          reject(426, new ApiError('invalid_request'));
          return;
        }
        if (!hub.reserve(info.req)) {
          reject(503, new ApiError('unavailable'));
          return;
        }
        next(true);
      },
    },
  });
  app.after(() => {
    hub.register(app);
  });
  if (options.management !== undefined) {
    registerNotificationManagementRoutes(app, options.management);
  }
  if (options.adapters !== undefined) {
    registerAdapterManagementRoutes(app, options.adapters);
  }
  if (options.stimuli !== undefined) {
    registerStimulusRoutes(app, options.stimuli);
  }
  if (options.factualGate !== undefined) {
    registerFactualGateRoutes(app, options.factualGate);
  }
  if (options.memoryPropose !== undefined) {
    registerMemoryProposeRoutes(app, options.memoryPropose);
  }
  if (options.memoryRead !== undefined) {
    registerMemoryReadRoutes(app, options.memoryRead);
  }
  if (options.securityModes !== undefined) {
    registerSecurityModeRoutes(app, options.securityModes);
  }
  if (options.memoryForget !== undefined) {
    registerMemoryForgetRoutes(app, options.memoryForget);
  }

  app.addHook('onRequest', async (request, reply) => {
    // Upgrade validation and reservation happen in the websocket transport's
    // verifyClient hook, before handleUpgrade. A normal HTTP GET to this path
    // still falls through to the management Bearer check.
    if (hub.isUpgrade(request)) {
      return;
    }

    assertHost(request.headers.host);
    const origin = assertOrigin(request.headers.origin);
    applyCors(reply, origin);

    if (!bucket.take()) {
      throw new ApiError('rate_limited');
    }

    if (request.method === 'OPTIONS') {
      return;
    }

    const path = request.url.split('?', 1)[0] ?? '';
    const management = path.startsWith('/v1/') && !path.startsWith('/v1/health/');
    if (management) {
      if (getState() === 'draining') {
        throw new ApiError('unavailable');
      }
      // `/v1/stimuli` and `POST /v1/factual/gate` use their own per-adapter
      // capability verifier; management Bearer must not be accepted there.
      // The gate exemption is exact (method + path), never a prefix.
      const capabilityRoute =
        path === '/v1/stimuli' || (request.method === 'POST' && CAPABILITY_POST_ROUTES.has(path));
      if (!capabilityRoute) {
        const session = options.studioSession;
        const allowStudio =
          session !== undefined && isStudioRoute(origin, request.method, request.routeOptions.url);
        assertBearer(request.headers.authorization, {
          verify: (candidate) =>
            options.token.verify(candidate) ||
            (allowStudio && session.authorize(candidate) !== null),
        });
      }
    }
  });

  app.addHook('onResponse', async (request) => {
    hub.releasePending(request.raw);
  });

  app.setErrorHandler((error, request, reply) => {
    // Parser-level failures (malformed JSON / oversized body) happen before the
    // gate handler runs; keep the contracts fixed ErrorResponse surface there.
    const path = request.url.split('?', 1)[0] ?? '';
    if (
      request.method === 'POST' &&
      (path === '/v1/factual/gate' ||
        path === '/v1/memory/propose' ||
        path === '/v1/memory/read') &&
      !(error instanceof ApiError)
    ) {
      const status = (error as { statusCode?: unknown }).statusCode;
      const code: 'schema_invalid' | 'internal_error' =
        status === 400 || status === 413 || status === 415 ? 'schema_invalid' : 'internal_error';
      return reply
        .code(ERROR_HTTP_STATUS[code])
        .header('cache-control', 'no-store')
        .send({ error: { code, message: ERROR_MESSAGES[code] } });
    }
    return sendHttpError(error, request, reply);
  });

  // Fastify's default 404 object would leak framework text; the method-not-
  // allowed path is normalized to the same fixed not_found envelope.
  app.setNotFoundHandler((_request, reply) => {
    const error = new ApiError('not_found');
    return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
  });

  app.options('/*', async (_request, reply) => reply.code(204).send());

  registerHealthRoutes(app, {
    readiness: options.readiness,
    isDraining: () => getState() === 'draining',
  });
  registerStatusRoute(app, options.api);
  registerPersonaReadRoutes(app, options.api);
  registerPersonaWriteRoutes(app, options.api);
  registerEventReadRoutes(app, options.api);
  registerTaskReadRoutes(app, options.api);
  registerSessionReadRoutes(app, options.api);

  return { app, hub };
}

export function createLocalApiServer(options: LocalApiServerOptions): LocalApiServer {
  let state: LocalApiState = 'assembled';
  const runtime = createApp(options, () => state);
  const port = options.port ?? API_PORT;
  let started = false;
  let closed = false;

  return Object.freeze({
    get state(): LocalApiState {
      return state;
    },

    app: runtime.app,

    get listening(): boolean {
      return state === 'running' || state === 'draining';
    },

    async listen(): Promise<void> {
      if (started) {
        return;
      }
      try {
        await runtime.app.listen({ host: API_HOST, port });
        started = true;
        state = 'running';
      } catch (error) {
        state = 'failed';
        throw new DaemonError('http_api_start_failed', 'local API failed to listen', {
          cause: error,
        });
      }
    },

    async beginDrain(): Promise<void> {
      if (state === 'running' || state === 'assembled') {
        state = 'draining';
        await runtime.hub.beginDrain();
        return;
      }
      if (state === 'draining') {
        return;
      }
      throw new DaemonError('shutdown_failed', 'local API is not in a drainable state');
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }
      try {
        await runtime.hub.close();
        await runtime.app.close();
        closed = true;
        state = 'stopped';
      } catch (error) {
        state = 'failed';
        throw new DaemonError('shutdown_failed', 'local API failed to close', {
          cause: error,
        });
      }
    },
  });
}
