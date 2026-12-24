async function resolveShellRequest(request, deps) {
  const fetchImpl = deps.fetchImpl;
  const openCache = deps.openCache;
  const match = deps.match;
  const isShell = deps.isShell;
  const fallbackUrl = deps.fallbackUrl;
  const cachedRequest = request.clone();
  try {
    const res = await fetchImpl(request);
    if (res && res.ok && isShell) {
      try {
        const cache = await openCache();
        await cache.put(cachedRequest, res.clone());
      } catch {
        /* Cache write errors must not replace the network response. */
      }
    }
    return res;
  } catch {
    const cached = await match(cachedRequest);
    if (cached) return cached;
    if (fallbackUrl) {
      const fallback = await match(fallbackUrl);
      if (fallback) return fallback;
    }
    return new Response('Offline', {
      status: 503,
      headers: { 'Content-Type': 'text/plain' },
    });
  }
}

function shouldHandleFetch(request, origin) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  return url.origin === origin && request.method === 'GET';
}

function isShellRequest(urlString, shell) {
  const url = new URL(urlString);
  return shell.some((entry) => url.pathname.endsWith(String(entry).replace(/^\.\//, '')));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { resolveShellRequest, shouldHandleFetch, isShellRequest };
}
