/**
 * A small observable store without Vue: read a snapshot, subscribe to changes.
 * A snapshot is never changed afterwards; every change sets a new one.
 */
export type ReadableStore<T> = {
  getSnapshot(): T;
  /** Calls `listener` after every change; returns the function that ends the subscription. */
  subscribe(listener: (snapshot: T) => void): () => void;
};

export type Store<T> = ReadableStore<T> & {
  set(snapshot: T): void;
};

export function createStore<T>(initial: T): Store<T> {
  let snapshot = initial;
  const listeners = new Set<(snapshot: T) => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next) {
      if (next === snapshot) return;
      snapshot = next;
      for (const listener of [...listeners]) listener(snapshot);
    },
  };
}
