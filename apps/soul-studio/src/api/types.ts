import type { EventId, PersonaId } from '@soul-harness/contracts';

export interface PersonaView {
  readonly id: PersonaId;
  readonly displayName: string;
  readonly state: string;
  readonly version: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface EventView {
  readonly id: EventId;
  readonly status: string;
  readonly statusReason: string | null;
  readonly receivedAt: number;
  readonly occurredAt: number | null;
  readonly archiveState: string;
}

export interface EventBusView {
  readonly assembled?: boolean;
  readonly initialized?: boolean;
  readonly transport?: string;
  readonly acceptsInput?: boolean;
}

export interface StatusView {
  readonly phase: string;
  readonly pid: number;
  readonly startedAt: string | null;
  readonly bootId: string;
  readonly storeOpen: boolean;
  readonly lockHeld: boolean;
  readonly personaLifecycleAssembled: boolean;
  readonly recovery: unknown;
  readonly scheduler: unknown;
  readonly components: {
    readonly eventBus?: EventBusView;
    readonly scheduler?: unknown;
    readonly httpApi?: string;
    readonly healthEndpoint?: string;
    readonly [key: string]: unknown;
  };
  readonly capabilities: {
    readonly eventIngress?: string;
    readonly eventBus?: string;
    readonly taskDispatch?: string;
    readonly [key: string]: unknown;
  };
}

export interface Readiness {
  readonly ready: boolean;
  readonly status: 'ready' | 'not_ready' | 'unreachable';
}

export interface ApiOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly onUnauthorized?: () => void;
}
