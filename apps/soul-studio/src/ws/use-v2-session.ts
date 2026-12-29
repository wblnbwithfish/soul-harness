import { useEffect, useState } from 'react';

import { browserTransportFactory, createV2Controller, wsUrl } from './controller';
import { INITIAL_V2_STATE, type V2State } from './state';

export function useV2Session(token: string | null, baseUrl: string, revision: number): V2State {
  const [state, setState] = useState<V2State>(INITIAL_V2_STATE);

  useEffect(() => {
    if (token === null) {
      setState(INITIAL_V2_STATE);
      return;
    }
    const controller = createV2Controller({
      token,
      url: wsUrl(baseUrl),
      transportFactory: browserTransportFactory,
      onState: setState,
    });
    controller.start();
    return () => controller.stop();
  }, [baseUrl, token, revision]);

  return state;
}
