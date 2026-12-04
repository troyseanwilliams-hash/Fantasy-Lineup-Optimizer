// Small JSON fetch helper with a TTL cache and in-flight de-duplication, so
// many users opening the same league or projections cost one upstream call.

export class UpstreamError extends Error {
  constructor(message: string, public status: number, public body?: unknown) {
    super(message);
  }
}

type Entry = { at: number; ttl: number; value: unknown };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const MAX_ENTRIES = 500;

export interface FetchOpts {
  ttlMs: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Cache key override (e.g. to keep cookies out of the key). */
  key?: string;
}

export async function cachedJson<T>(url: string, opts: FetchOpts): Promise<T> {
  const key = opts.key ?? url;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;

  const p = (async () => {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "EliteLineupAI/1.0", ...(opts.headers ?? {}) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!res.ok) throw new UpstreamError(`${new URL(url).host} returned ${res.status}`, res.status, body);
    if (cache.size >= MAX_ENTRIES) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
      for (const [k] of oldest) cache.delete(k);
    }
    cache.set(key, { at: Date.now(), ttl: opts.ttlMs, value: body });
    return body as T;
  })().finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p;
}

export function clearFantasyCache(prefix?: string): void {
  for (const k of [...cache.keys()]) if (!prefix || k.startsWith(prefix)) cache.delete(k);
}
