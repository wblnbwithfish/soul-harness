import type { ReactNode } from 'react';

import type { Route } from '../routing/route';
import { routeHash } from '../routing/route';
import { v2PhaseLabel, type V2State } from '../ws/state';

interface LayoutProps {
  readonly route: Route;
  readonly children: ReactNode;
  readonly v2: V2State;
  readonly onDisconnect: () => void;
}

const NAV = [
  ['overview', 'Overview'],
  ['personas', 'Personas'],
  ['events', 'Events'],
] as const;

function active(page: string, route: Route): boolean {
  if (page === 'personas') return route.page === 'personas' || route.page === 'persona';
  if (page === 'events') return route.page === 'events' || route.page === 'event';
  return route.page === 'overview';
}

export function Layout({ route, children, v2, onDisconnect }: LayoutProps): ReactNode {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            S
          </span>
          <span>Soul Studio</span>
        </div>
        <nav aria-label="主导航">
          {NAV.map(([page, label]) => (
            <a
              key={page}
              className={active(page, route) ? 'nav-link nav-link-active' : 'nav-link'}
              href={routeHash(
                page === 'overview'
                  ? { page: 'overview' }
                  : page === 'personas'
                    ? { page: 'personas' }
                    : { page: 'events', personaId: null },
              )}
            >
              {label}
            </a>
          ))}
        </nav>
        <span className="v2-badge" title="soul.ws.v2 连接状态">
          v2: {v2PhaseLabel(v2.phase)}
        </span>
        <button type="button" className="button button-quiet" onClick={onDisconnect}>
          断开
        </button>
      </header>
      <main className="main">{children}</main>
    </div>
  );
}
