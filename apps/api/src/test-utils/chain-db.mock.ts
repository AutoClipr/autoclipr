/** Chainable, thenable Supabase stand-in for auto-reply specs. Records every call. */
export type Call = { table: string; method: string; args: unknown[] };

export function chainDb(results: Record<string, Array<{ data?: unknown; error?: { message: string } | null; count?: number }>> = {}) {
  const calls: Call[] = [];
  const from = jest.fn((table: string) => {
    const queue = results[table] ?? [];
    const result = queue.length > 1 ? queue.shift()! : (queue[0] ?? { data: null, error: null });
    const proxy: unknown = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
              Promise.resolve({ error: null, ...result }).then(ok, fail);
          }
          return (...args: unknown[]) => {
            calls.push({ table, method: prop, args });
            return proxy;
          };
        },
      },
    );
    return proxy;
  });
  return { client: { from }, calls, admin: { getClient: () => ({ from }) } };
}
