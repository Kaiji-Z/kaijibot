import { createContext, useContext, type ReactNode } from "react";
import type { AppStores } from "./stores.ts";

// The app's store instance lives once, in main.tsx; components reach it through this context so
// that tests can render a page against its own fresh instance (createAppStores) instead of a
// module singleton (spec 9.5: one connection, one bus, one set of stores per app).

const StoresContext = createContext<AppStores | null>(null);

export function StoresProvider({ value, children }: { value: AppStores; children: ReactNode }) {
  return <StoresContext.Provider value={value}>{children}</StoresContext.Provider>;
}

export function useStores(): AppStores {
  const stores = useContext(StoresContext);
  if (!stores) {
    throw new Error("KaijiBot: stores context is missing — render inside <StoresProvider>");
  }
  return stores;
}

/**
 * The stores when there are any, null otherwise — for a leaf that reads one store as a bonus
 * and must still render on its own (outside the app, in a page's own test).
 */
export function useStoresOptional(): AppStores | null {
  return useContext(StoresContext);
}
