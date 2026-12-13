import { useEffect, useSyncExternalStore } from 'react';

import { quickShareBridge } from './quickShareBridge';

export function useQuickShareBridge() {
  useEffect(() => {
    void quickShareBridge.init();
  }, []);
  return useSyncExternalStore(quickShareBridge.subscribe, quickShareBridge.getState, quickShareBridge.getState);
}
