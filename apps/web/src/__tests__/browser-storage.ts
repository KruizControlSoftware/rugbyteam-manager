import { vi } from "vite-plus/test";

function memoryStorage(values: Map<string, string>): Storage {
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

// Tabs can share a local store while keeping separate session stores.
export function stubBrowserStorage(
  local: Map<string, string> | null = new Map(),
  session?: Map<string, string>,
) {
  vi.stubGlobal("window", {
    localStorage: local ? memoryStorage(local) : undefined,
    sessionStorage: session ? memoryStorage(session) : undefined,
  });
}
