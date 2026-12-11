// Small in-memory cache for search results and fetched pages. Process-wide (one Main process),
// capacity-capped with simple LRU eviction, TTL-based, and dedupes concurrent identical requests.

type Entry<T> = { value: T; expiresAt: number; touchedAt: number }

const SEARCH_TTL_MS = 30 * 60 * 1000
const FETCH_TTL_MS = 60 * 60 * 1000
const MAX_ENTRIES = 200

const searchCache = new Map<string, Entry<unknown>>()
const fetchCache = new Map<string, Entry<unknown>>()
const inflight = new Map<string, Promise<never>>()

function sweep<T>(cache: Map<string, Entry<T>>): void {
  const now = Date.now()
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key)
  }
  if (cache.size <= MAX_ENTRIES) return
  const sorted = [...cache.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt)
  for (const [key] of sorted.slice(0, cache.size - MAX_ENTRIES)) {
    cache.delete(key)
  }
}

function cached<T>(cache: Map<string, Entry<unknown>>, key: string, ttlMs: number, produce: () => Promise<T>): Promise<T> {
  sweep(cache)
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) {
    hit.touchedAt = Date.now()
    return Promise.resolve(hit.value as T)
  }
  const pending = inflight.get(key)
  if (pending) return pending as unknown as Promise<T>
  const promise = produce()
    .then((value) => {
      cache.set(key, { value, expiresAt: Date.now() + ttlMs, touchedAt: Date.now() })
      return value
    })
    .finally(() => {
      inflight.delete(key)
    })
  inflight.set(key, promise as Promise<never>)
  return promise
}

export function cachedSearch<T>(normalizedQuery: string, count: number, produce: () => Promise<T>): Promise<T> {
  return cached(searchCache, `s:${normalizedQuery}:${count}`, SEARCH_TTL_MS, produce)
}

export function cachedFetch<T>(url: string, produce: () => Promise<T>): Promise<T> {
  return cached(fetchCache, `f:${url}`, FETCH_TTL_MS, produce)
}

export function clearWebSearchCaches(): void {
  searchCache.clear()
  fetchCache.clear()
  inflight.clear()
}
