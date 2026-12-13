import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { describeApiError, type StudioApi } from '../api/client';
import type { Readiness, StatusView } from '../api/types';
import { formatTime, objectText, text } from '../components/format';
import { calibratedCount, pendingCount, v2ErrorMessage, type V2State } from '../ws/state';

interface OverviewPageProps {
  readonly api: StudioApi;
  readonly v2: V2State;
}

interface Loaded {
  readonly status: StatusView;
  readonly readiness: Readiness;
  readonly live: string;
}

export function OverviewPage({ api, v2 }: OverviewPageProps): ReactNode {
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
          onClick={() => void refresh()}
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
                <dt>started</dt>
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
            <article className="panel panel-wide">
              <h2>WS v2 校准</h2>
              <dl>
                <dt>phase</dt>
                <dd>{v2.phase}</dd>
                <dt>calibrated Personas</dt>
                <dd>{calibratedCount(v2)}</dd>
                <dt>pending events</dt>
                <dd>{pendingCount(v2)}</dd>
                <dt>error</dt>
                <dd>{v2ErrorMessage(v2.error)}</dd>
              </dl>
              <p className="hint">
                E3 只完成首帧、Snapshot 分页与 H+C6 原子校准；同步期间的 event_status 只进入有界
                pending，不应用、不丢弃。live Push/watermark 排出属于 E4。
              </p>
            </article>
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
