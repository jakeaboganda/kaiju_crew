/**
 * Chrome drops every request in flight when any network interface on the machine comes or goes, even for
 * a server on the same box. The TV loads its models and sounds once, so a dropped one would be missing
 * all game: ask again, and only hand a file over once all of it has arrived.
 */
const TRIES = 5;
const g = globalThis as typeof globalThis & { __steady?: boolean };

if (!g.__steady) {
  g.__steady = true;
  const raw = g.fetch.bind(g);
  g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method !== 'GET' || !new URL(url, location.href).pathname.startsWith('/assets/')) return raw(input, init);
    for (let n = 1; ; n++) {
      try {
        const r = await raw(input, init);
        if (!r.ok) return r;
        return new Response(await r.blob(), { status: r.status, headers: r.headers });
      } catch (e) {
        if (n >= TRIES || init?.signal?.aborted || (input instanceof Request && input.signal.aborted)) throw e;
        await new Promise((done) => setTimeout(done, 150 * 2 ** n));
      }
    }
  };
}
