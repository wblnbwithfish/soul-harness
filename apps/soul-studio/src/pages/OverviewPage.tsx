import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { Readiness, StatusView } from '../api/types';
import { formatTime, objectText, text } from '../components/format';
import { routeHash } from '../routing/route';
import {
  calibratedCount,
  pausedCount,
  pendingCount,
  v2ErrorMessage,
  v2PhaseLabel,
  type V2State,
} from '../ws/state';

interface OverviewPageProps {
  readonly api: StudioApi;
  readonly v2: V2State;
  readonly onResubscribe: () => void;
}

interface Loaded {
  readonly status: StatusView;
  readonly readiness: Readiness;
  readonly live: string;
}

export function OverviewPage({ api, v2, onResubscribe }: OverviewPageProps): ReactNode {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const [status, readiness, live] = await Promise.all([
        api.getStatus(),
        api.getReadiness(),
        api.getLive(),
      ]);
      setData({ status, readiness, live: text(live.status) });
    } catch (cause) {
      setError(describeApiError(cause));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section>
      <header className="page-header">
        <div>
          <p className="eyebrow">Overview</p>
          <h1>Daemon 状态</h1>
        </div>
        <button
          type="button"
          className="button button-quiet"
          onClick={() => {
            if (v2.phase === 'no_personas') onResubscribe();
            void refresh();
          }}
          disabled={loading}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </header>
      {error === null ? null : (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data === null ? (
        <p className="muted">{loading ? '加载中…' : '暂无数据'}</p>
      ) : (
        <>
          <div className="status-grid">
            {v2.phase === 'no_personas' && (
              <article className="panel panel-wide welcome">
                <div>
                  <h2>已连接本机服务</h2>
                  <p>还没有人格。创建后会自动开始同步事件。</p>
                </div>
                <a className="button" href={routeHash({ page: 'personas' })}>
                  创建第一个人格
                </a>
              </article>
            )}
            <article className="panel">
              <h2>生命周期</h2>
              <dl>
                <dt>phase</dt>
                <dd>{text(data.status.phase)}</dd>
                <dt>readiness</dt>
                <dd>{data.readiness.status}</dd>
                <dt>live</dt>
                <dd>{data.live}</dd>
                <dt>pid</dt>
                <dd>{text(data.status.pid)}</dd>
                <dt>boot</dt>
                <dd>{text(data.status.bootId)}</dd>
                <dt>启动时间</dt>
                <dd>{formatTime(data.status.startedAt)}</dd>
              </dl>
            </article>
            <article className="panel">
              <h2>存储 / 恢复</h2>
              <dl>
                <dt>storeOpen</dt>
                <dd>{text(data.status.storeOpen)}</dd>
                <dt>lockHeld</dt>
                <dd>{text(data.status.lockHeld)}</dd>
                <dt>personaLifecycle</dt>
                <dd>{text(data.status.personaLifecycleAssembled)}</dd>
                <dt>scheduler</dt>
                <dd>{objectText(data.status.scheduler, 'state')}</dd>
                <dt>taskDispatch</dt>
                <dd>{text(data.status.capabilities.taskDispatch)}</dd>
              </dl>
            </article>
            {v2.phase !== 'no_personas' && (
              <article className="panel panel-wide">
                <h2>WS v2 校准</h2>
                <dl>
                  <dt>phase</dt>
                  <dd>{v2PhaseLabel(v2.phase)}</dd>
                  <dt>calibrated Personas</dt>
                  <dd>{calibratedCount(v2)}</dd>
                  <dt>paused Personas</dt>
                  <dd>{pausedCount(v2)}</dd>
                  <dt>pending events</dt>
                  <dd>{pendingCount(v2)}</dd>
                  <dt>error</dt>
                  <dd>{v2ErrorMessage(v2.error)}</dd>
                </dl>
                {Object.keys(v2.personas).length === 0 ? (
                  <p className="muted">尚无已校准 Persona。</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Persona</th>
                          <th>校准</th>
                          <th>暂停原因</th>
                          <th>lastApplied</th>
                          <th>pending</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(v2.personas).map(([personaId, persona]) => (
                          <tr key={personaId}>
                            <td className="mono">{personaId}</td>
                            <td>
                              <span className="badge">
                                {persona.calibrated
                                  ? '已校准'
                                  : persona.recovering
                                    ? '校准中'
                                    : '不完整'}
                              </span>
                            </td>
                            <td>{persona.pausedReason ?? '—'}</td>
                            <td>{persona.lastApplied}</td>
                            <td>{(v2.pending[personaId] ?? []).length}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="hint">
                  live Push 按 Persona 严格应用；gap/C6 不一致会暂停该 Persona 并局部 Pull。 没有
                  H/C6/scope 或暂停时不显示“实时已校准”。
                </p>
              </article>
            )}
            <article className="panel panel-wide">
              <h2>Stimulus 入站</h2>
              <dl>
                <dt>eventIngress</dt>
                <dd>{text(data.status.capabilities.eventIngress)}</dd>
                <dt>eventBus capability</dt>
                <dd>{text(data.status.capabilities.eventBus)}</dd>
                <dt>eventBus transport</dt>
                <dd>{text(data.status.components.eventBus?.transport)}</dd>
                <dt>acceptsInput</dt>
                <dd>{text(data.status.components.eventBus?.acceptsInput)}</dd>
              </dl>
              <p className="hint">
                RUNNING 的 available_adapter_http 表示经 capability 鉴权的 HTTP 入站；不是匿名开放。
                eventBus 本体没有直接 transport，事件入站面由 adapter 路由提供。
              </p>
            </article>
          </div>
        </>
      )}
    </section>
  );
}
