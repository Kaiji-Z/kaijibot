// Test helper: a Storage that the copied `getSafeStorage` accepts under vitest (it only trusts a
// plain data property on globalThis while VITEST is set).

export type InstalledStorage = { storage: Storage; restore: () => void };

export function installFakeStorage(name: "localStorage" | "sessionStorage"): InstalledStorage {
  const entries = new Map<string, string>();
  const storage = {
    get length() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    getItem(key: string) {
      return entries.get(key) ?? null;
    },
    key(index: number) {
      return [...entries.keys()][index] ?? null;
    },
    removeItem(key: string) {
      entries.delete(key);
    },
    setItem(key: string, value: string) {
      entries.set(key, String(value));
    },
  } satisfies Storage;

  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    value: storage,
    configurable: true,
    writable: true,
  });
  return {
    storage,
    restore: () => {
      if (original) {
        Object.defineProperty(globalThis, name, original);
      } else {
        Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}
