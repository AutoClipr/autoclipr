let apiPending = 0;
let navPending = 0;
const listeners = new Set<() => void>();

export function getLoadingPending(): number {
  return apiPending + navPending;
}

/** @deprecated Use getLoadingPending — kept for existing imports */
export function getApiLoadingPending(): number {
  return getLoadingPending();
}

export function subscribeApiLoading(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  listeners.forEach((listener) => listener());
}

export function beginApiLoading(): void {
  apiPending += 1;
  notify();
}

export function endApiLoading(): void {
  apiPending = Math.max(0, apiPending - 1);
  notify();
}

/** Safety net: a navigation that never changes the route can't hold the overlay forever. */
const NAV_TIMEOUT_MS = 10_000;
let navTimer: ReturnType<typeof setTimeout> | null = null;

export function beginNavigationLoading(): void {
  navPending += 1;
  notify();
  if (navTimer) clearTimeout(navTimer);
  navTimer = setTimeout(() => {
    navTimer = null;
    resetNavigationLoading();
  }, NAV_TIMEOUT_MS);
}

export function resetNavigationLoading(): void {
  if (navTimer) {
    clearTimeout(navTimer);
    navTimer = null;
  }
  if (navPending === 0) return;
  navPending = 0;
  notify();
}

/** Start the overlay for a link click, unless the link points at the page we're already on. */
export function beginNavigationLoadingTo(href: string): void {
  if (typeof window !== "undefined") {
    const target = new URL(href, window.location.href);
    if (target.pathname === window.location.pathname && target.search === window.location.search) return;
  }
  beginNavigationLoading();
}
