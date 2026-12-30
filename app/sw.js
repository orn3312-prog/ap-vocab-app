/* ==========================================================================
   A&P Vocab — Service Worker
   - App Shell precache (HTML / CSS / JS modules / icons / manifest)
   - Runtime cache + stale-while-revalidate for ./data/* (manifest, taxonomy,
     index, chunks) so the 10,000-word dataset works fully offline
   - Message API:
       { type: 'SKIP_WAITING' }
       { type: 'PRECACHE_ALL_CHUNKS' }         -> downloads every chunk
       { type: 'PRECACHE_CANCEL' }
       { type: 'GET_CACHE_STATUS' }            -> replies with CACHE_STATUS
       { type: 'CLEAR_DATA_CACHE' }
   Progress is reported back with { type: 'PRECACHE_PROGRESS', ... }
   ========================================================================== */

const VERSION = '1.15.0';
const SHELL_CACHE = `ap-vocab-shell-v${VERSION}`;
const DATA_CACHE = `ap-vocab-data-v${VERSION}`;
const ACTIVE_CACHES = new Set([SHELL_CACHE, DATA_CACHE]);

/* Every asset the shell needs to boot with zero network. */
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/tokens.css',
  './styles/base.css',
  './styles/layout.css',
  './styles/views.css',
  './src/main.js',
  './src/router.js',
  './src/db/store.js',
  './src/data/loader.js',
  './src/engine/srs.js',
  './src/engine/search.js',
  './src/engine/quiz.js',
  './src/engine/dailyPlan.js',
  './src/views/index.js',
  './src/views/shared.js',
  './src/views/dashboard.js',
  './src/views/flashcards.js',
  './src/views/srs.js',
  './src/views/quiz.js',
  './src/views/chapters.js',
  './src/views/search.js',
  './src/views/settings.js',
  './icons/favicon.svg',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

/* Set while a bulk chunk download is running. */
let precacheJob = null;

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Drop every cache from previous versions.
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => !ACTIVE_CACHES.has(k)).map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const source = event.source || null;

  switch (data.type) {
    case 'SKIP_WAITING':
      self.skipWaiting();
      break;

    case 'PRECACHE_ALL_CHUNKS':
      precacheAllChunks(source).catch((err) => {
        source && source.postMessage({
          type: 'PRECACHE_ERROR',
          message: String((err && err.message) || err),
        });
      });
      break;

    case 'PRECACHE_CANCEL':
      if (precacheJob) precacheJob.cancelled = true;
      break;

    case 'GET_CACHE_STATUS':
      reportCacheStatus(source);
      break;

    case 'CLEAR_DATA_CACHE':
      event.waitUntil(
        caches.delete(DATA_CACHE).then(() => reportCacheStatus(source))
      );
      break;

    default:
      break;
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // --- Vocabulary metadata/index: network-first (offline cache fallback) -
  // --- Vocabulary chunks: cache-first + background revalidate (SWR) ------
  if (isDataUrl(url)) {
    if (isDataMetadataUrl(url)) {
      event.respondWith(networkFirstData(request));
    } else {
      event.respondWith(staleWhileRevalidate(request));
    }
    return;
  }

  // --- Navigations: network first, fall back to the cached shell ---------
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // --- Static app shell: cache first -------------------------------------
  event.respondWith(cacheFirst(request));
});

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */

function isDataUrl(url) {
  return url.pathname.includes('/data/');
}

function isDataMetadataUrl(url) {
  return (
    url.pathname.endsWith('/data/manifest.json') ||
    url.pathname.endsWith('/data/index.json') ||
    url.pathname.endsWith('/data/taxonomy.json')
  );
}

function isShellAsset(url) {
  return SHELL_ASSETS.some((asset) => {
    const resolved = new URL(asset, self.location.href);
    return resolved.href === url.href;
  });
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  // addAll() is atomic; fall back to per-asset caching so a single missing
  // file (e.g. data/ during Phase 1) can never break the whole install.
  try {
    await cache.addAll(SHELL_ASSETS.map((a) => new Request(a, { cache: 'reload' })));
  } catch (err) {
    await Promise.all(
      SHELL_ASSETS.map(async (asset) => {
        try {
          const res = await fetch(asset, { cache: 'reload' });
          if (res && res.ok) await cache.put(asset, res);
        } catch (_) {
          /* ignore individual failures */
        }
      })
    );
  }
  await self.clients.matchAll({ type: 'window' });
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.ok && isShellAsset(new URL(request.url))) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    // Offline and not precached: serve the shell page for navigations.
    const shell = await cache.match('./index.html');
    if (shell && request.mode === 'navigate') return shell;
    throw err;
  }
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put('./index.html', response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached =
      (await cache.match('./index.html')) || (await cache.match('./'));
    if (cached) return cached;
    return new Response(
      '<!DOCTYPE html><meta charset="utf-8"><p style="font-family:sans-serif;padding:24px">오프라인 상태이며 캐시된 앱 셸이 없습니다. 네트워크에 연결 후 다시 시도하세요.</p>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function networkFirstData(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response && response.ok) {
      await cache.put(request, response.clone());
      return response;
    }
  } catch (_) {
    /* offline: fall back to cache */
  }
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  return new Response(JSON.stringify({ error: 'offline' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(DATA_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });

  const network = fetch(request)
    .then(async (response) => {
      if (response && response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    // Serve instantly, refresh in the background (the promise keeps running
    // after respondWith() resolves because the SW stays alive for the task).
    network.catch(() => {});
    return cached;
  }

  const fresh = await network;
  if (fresh) return fresh;
  return new Response(JSON.stringify({ error: 'offline' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function reportCacheStatus(source) {
  if (!source || typeof source.postMessage !== 'function') return;
  const shell = await caches.open(SHELL_CACHE);
  const data = await caches.open(DATA_CACHE);
  const [shellKeys, dataKeys] = await Promise.all([shell.keys(), data.keys()]);
  source.postMessage({
    type: 'CACHE_STATUS',
    shellCount: shellKeys.length,
    dataCount: dataKeys.length,
    dataKeys: dataKeys.map((r) => r.url),
    version: VERSION,
  });
}

async function precacheAllChunks(source) {
  if (precacheJob) {
    source &&
      source.postMessage({
        type: 'PRECACHE_PROGRESS',
        loaded: precacheJob.loaded,
        total: precacheJob.total,
        state: 'already-running',
      });
    return;
  }

  const job = { cancelled: false, loaded: 0, total: 0, failed: [] };
  precacheJob = job;

  const post = (payload) => {
    if (source && typeof source.postMessage === 'function') {
      source.postMessage(Object.assign({ type: 'PRECACHE_PROGRESS' }, payload));
    }
  };

  try {
    const cache = await caches.open(DATA_CACHE);

    const manifestRes = await fetch('./data/manifest.json', { cache: 'no-store' });
    if (!manifestRes.ok) throw new Error('manifest.json 을 받을 수 없습니다 (HTTP ' + manifestRes.status + ')');
    // Clone BEFORE reading the body — a Response body can only be consumed once.
    const manifestClone = manifestRes.clone();
    const manifest = await manifestRes.json();
    await cache.put('./data/manifest.json', manifestClone);

    const chunks = Array.isArray(manifest.chunks) ? manifest.chunks : [];
    job.total = chunks.length;
    post({ state: 'started', total: job.total, loaded: 0 });

    // Small concurrency so we do not hammer the server on mobile networks.
    const CONCURRENCY = 4;
    let cursor = 0;

    const worker = async () => {
      while (cursor < chunks.length && !job.cancelled) {
        const index = cursor++;
        const chunk = chunks[index];
        const path = chunkPath(chunk);
        try {
          const res = await fetch(path, { cache: 'no-store' });
          if (res.ok) {
            await cache.put(path, res);
            job.loaded++;
          } else {
            job.failed.push({ chunk: chunk.id || path, status: res.status });
          }
        } catch (err) {
          job.failed.push({ chunk: chunk.id || path, error: String((err && err.message) || err) });
        }
        post({
          state: 'progress',
          loaded: job.loaded,
          total: job.total,
          current: chunk.id || path,
          percent: job.total ? Math.round(((index + 1) / job.total) * 100) : 100,
        });
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, Math.max(1, chunks.length)) }, worker)
    );

    // Also cache taxonomy + index if present.
    for (const extra of ['./data/taxonomy.json', './data/index.json']) {
      try {
        const res = await fetch(extra, { cache: 'no-store' });
        if (res.ok) await cache.put(extra, res);
      } catch (_) {
        /* optional */
      }
    }

    post({
      state: job.cancelled ? 'cancelled' : 'done',
      loaded: job.loaded,
      total: job.total,
      failed: job.failed,
      cancelled: job.cancelled,
    });
  } catch (err) {
    post({ state: 'error', message: String((err && err.message) || err) });
  } finally {
    precacheJob = null;
  }
}

function chunkPath(chunk) {
  if (!chunk) return './data/chunks/unknown.json';
  if (typeof chunk === 'string') {
    return chunk.startsWith('./') || chunk.startsWith('data/')
      ? './' + chunk.replace(/^\.?\//, '')
      : './data/' + chunk;
  }
  if (chunk.path) {
    return chunk.path.startsWith('./') || chunk.path.startsWith('data/')
      ? './' + chunk.path.replace(/^\.?\//, '')
      : './data/' + chunk.path;
  }
  return `./data/chunks/${chunk.id}.json`;
}