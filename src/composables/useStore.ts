import {type ShallowRef, shallowRef, watch} from 'vue';
import type {ReadableStore} from '../matrix/store';

/**
 * The link between a store without Vue (`src/matrix/store.ts`) and a
 * component: a ref that always holds the latest snapshot of the store that
 * `source` names, and `fallback` while there is none. The subscription ends
 * when the store changes and with the component.
 */
export function useStore<T>(
  source: () => ReadableStore<T> | null | undefined,
  fallback: T,
): Readonly<ShallowRef<T>> {
  const snapshot = shallowRef(fallback);
  watch(
    source,
    (store, _previous, onCleanup) => {
      if (!store) {
        snapshot.value = fallback;
        return;
      }
      snapshot.value = store.getSnapshot();
      onCleanup(store.subscribe((next) => (snapshot.value = next)));
    },
    // `sync`: no change of the store is missed between a switch and the next render.
    {immediate: true, flush: 'sync'},
  );
  return snapshot;
}
