import { useMemo } from "react";
import { createStore, type Store } from "#web/platform/store/store.ts";

interface StoredStore<T> extends Store<T> {
  readonly set: (next: T) => boolean;
}

export function createStoredStore<T>(
  key: string,
  decode: (saved: unknown) => T,
  options: { readonly followOtherWindows?: boolean } = {},
): StoredStore<T> {
  const store = createStore(read(key, decode));
  let saved = true;
  const reload = (event: StorageEvent) => {
    if (event.key === key || event.key === null) store.set(read(key, decode));
  };
  let subscribers = 0;
  return {
    getSnapshot: store.getSnapshot,
    subscribe: (listener) => {
      if (subscribers++ === 0 && options.followOtherWindows) {
        store.set(read(key, decode));
        window.addEventListener("storage", reload);
      }
      const unsubscribe = store.subscribe(listener);
      return () => {
        unsubscribe();
        if (--subscribers === 0 && options.followOtherWindows)
          window.removeEventListener("storage", reload);
      };
    },
    set: (next) => {
      if (saved && Object.is(next, store.getSnapshot())) return true;
      store.set(next);
      try {
        if (next === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(next));
        saved = true;
      } catch {
        saved = false;
      }
      return saved;
    },
  };
}

export function useStoredStore<T>(
  key: string,
  decode: (saved: unknown) => T,
): StoredStore<T> {
  return useMemo(() => createStoredStore(key, decode), [key, decode]);
}

function read<T>(key: string, decode: (saved: unknown) => T) {
  try {
    return decode(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return decode(null);
  }
}
