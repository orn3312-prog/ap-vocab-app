/* ==========================================================================
   A&P Vocab — Chunked Data Loader
   ---------------------------------------------------------------------------
   Reads the static dataset from `./data/...`:

     ./data/manifest.json   { version, totalCount, chunkSize, chunks[], indexPath,
                              taxonomyPath, stats }
     ./data/taxonomy.json   { subjects[], chapters[] }
     ./data/index.json      [ { i, t, x, y, s[], a, p, k, r, c }, ... ]
     ./data/chunks/<id>.json { "<id>": { id, term, type, expansion, subjects,
                              ataChapter, topic, koMeaning, enDefinition,
                              exampleEn, exampleKo, tier, source }, ... }

   Resolution order for a full word record:
     memory cache  →  IndexedDB `chunks` store  →  network fetch (+ persist)

   If `./data/` does not exist yet (Phase 1 shell preview) the loader reports
   `status: 'empty'` with a friendly warning instead of throwing, so the UI can
   render an empty state.
   ========================================================================== */

import {
  getChunk,
  saveChunk,
  getAllChunks,
  setSetting,
  getSetting,
} from '../db/store.js';

export const DATA_BASE = './data';

export const STATUS = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  EMPTY: 'empty',
  ERROR: 'error',
});

const state = {
  status: STATUS.IDLE,
  available: false,
  manifest: null,
  taxonomy: null,
  index: [],
  stats: null,
  warnings: [],
  errors: [],
  loadedAt: null,
  error: null,
};

/** chunkId -> { chunkId, sha256, data, loadedAt, source } */
const chunkMemory = new Map();
/** chunkId -> in-flight promise (prevents duplicate downloads) */
const chunkInFlight = new Map();
/** id -> compact index entry */
let entryById = new Map();
/** chunkId -> Set(id) */
let idsByChunk = new Map();
/** id -> chunkId */
let chunkOfId = new Map();

const listeners = new Set();

function notify() {
  for (const fn of listeners) {
    try {
      fn(getState());
    } catch (_) {
      /* a broken listener must not break the loader */
    }
  }
}

/* --------------------------------------------------------------------------
   Public state accessors
   -------------------------------------------------------------------------- */

export function getState() {
  return {
    status: state.status,
    available: state.available,
    manifest: state.manifest,
    taxonomy: state.taxonomy,
    index: state.index,
    stats: state.stats,
    warnings: state.warnings.slice(),
    errors: state.errors.slice(),
    loadedAt: state.loadedAt,
    error: state.error,
    totalWords: state.index.length,
    chunkCount: state.manifest?.chunks?.length || 0,
    cachedChunks: chunkMemory.size,
  };
}

export function isReady() {
  return state.status === STATUS.READY;
}

export function isAvailable() {
  return state.available && state.index.length > 0;
}

export function getIndexEntries() {
  return state.index;
}

export function getManifest() {
  return state.manifest;
}

export function getTaxonomy() {
  return state.taxonomy || { subjects: [], chapters: [] };
}

export function getStats() {
  return state.stats || { bySubject: {}, byType: {}, byTier: {}, byAta: {} };
}

export function getEntryById(id) {
  return entryById.get(String(id)) || null;
}

export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* --------------------------------------------------------------------------
   Fetch helpers
   -------------------------------------------------------------------------- */

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { cache: options.cache || 'default' });
  if (!response.ok) {
    const err = new Error(`${url} → HTTP ${response.status}`);
    err.status = response.status;
    err.url = url;
    throw err;
  }
  const text = await response.text();
  if (!text.trim()) {
    const err = new Error(`${url} → 빈 응답`);
    err.url = url;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    const parseErr = new Error(`${url} → JSON 파싱 실패: ${err.message}`);
    parseErr.url = url;
    throw parseErr;
  }
}

const isNotFound = (err) => err && (err.status === 404 || err.status === 0);

/* --------------------------------------------------------------------------
   Loading
   -------------------------------------------------------------------------- */

function normaliseEntry(raw) {
  if (!raw || raw.i === undefined || raw.i === null) return null;
  return {
    i: String(raw.i),
    t: raw.t ?? '',
    x: raw.x ?? null,
    y: raw.y ?? 'term',
    s: Array.isArray(raw.s) ? raw.s.map(String) : raw.s ? [String(raw.s)] : [],
    a: raw.a ?? '',
    p: raw.p ?? '',
    k: raw.k ?? '',
    r: raw.r ?? '',
    c: raw.c ?? '',
  };
}

function indexEntries(entries) {
  state.index = entries;
  entryById = new Map();
  idsByChunk = new Map();
  chunkOfId = new Map();

  for (const entry of entries) {
    entryById.set(entry.i, entry);
    const chunkId = entry.c || '(unknown)';
    chunkOfId.set(entry.i, chunkId);
    let set = idsByChunk.get(chunkId);
    if (!set) {
      set = new Set();
      idsByChunk.set(chunkId, set);
    }
    set.add(entry.i);
  }
}

/**
 * Loads manifest + taxonomy + index. Never throws for a missing `./data/`.
 * @param {{force?: boolean}} [options]
 * @returns {Promise<object>} loader state
 */
export async function loadData(options = {}) {
  state.status = STATUS.LOADING;
  state.warnings = [];
  state.errors = [];
  state.error = null;
  notify();

  try {
    const manifest = await fetchJson(`${DATA_BASE}/manifest.json`, {
      cache: options.force ? 'no-store' : 'default',
    });
    state.manifest = manifest;
    state.stats = manifest.stats || null;

    // Taxonomy is optional.
    try {
      state.taxonomy = await fetchJson(
        `${DATA_BASE}/${manifest.taxonomyPath || 'taxonomy.json'}`
      );
    } catch (err) {
      state.taxonomy = { subjects: [], chapters: [] };
      state.warnings.push(`taxonomy.json 을 불러오지 못했습니다 (${err.message})`);
    }

    // Index is optional but expected.
    let indexRaw = [];
    try {
      indexRaw = await fetchJson(
        `${DATA_BASE}/${manifest.indexPath || 'index.json'}`
      );
    } catch (err) {
      state.warnings.push(`index.json 을 불러오지 못했습니다 (${err.message})`);
      indexRaw = [];
    }

    if (!Array.isArray(indexRaw)) {
      state.warnings.push('index.json 형식이 배열이 아닙니다.');
      indexRaw = [];
    }

    indexEntries(indexRaw.map(normaliseEntry).filter(Boolean));

    state.available = state.index.length > 0;
    state.status = state.available ? STATUS.READY : STATUS.EMPTY;
    state.loadedAt = new Date().toISOString();

    if (!state.available && state.warnings.length === 0) {
      state.warnings.push('단어 데이터가 비어 있습니다.');
    }

    // Remember the version so the UI can warn after a data update.
    if (manifest.version) {
      try {
        await setSetting('cachedDataVersion', manifest.version);
      } catch (_) {
        /* storage may be unavailable */
      }
    }

    // Warm the in-memory chunk cache from IndexedDB in the background.
    warmChunkCacheFromIdb().catch(() => {});

    notify();
    return getState();
  } catch (err) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isNotFound(err) || offline) {
      state.status = STATUS.EMPTY;
      state.available = false;
      state.index = [];
      state.manifest = null;
      state.taxonomy = { subjects: [], chapters: [] };
      indexEntries([]);
      state.warnings.push(
        offline
          ? '오프라인 상태이고 아직 저장된 단어 데이터가 없습니다. 설정 → 오프라인 데이터에서 전체 청크를 먼저 다운로드하세요.'
          : '아직 단어 데이터 폴더(./data)가 없습니다. Phase 1 셸 미리보기 상태입니다 — 데이터가 병합되면 자동으로 표시됩니다.'
      );
      notify();
      return getState();
    }

    state.status = STATUS.ERROR;
    state.error = err;
    state.errors.push(err.message);
    notify();
    return getState();
  }
}

async function warmChunkCacheFromIdb() {
  const map = await getAllChunks();
  for (const [chunkId, data] of map.entries()) {
    if (!chunkMemory.has(chunkId)) {
      chunkMemory.set(chunkId, {
        chunkId,
        sha256: null,
        data,
        loadedAt: new Date().toISOString(),
        source: 'indexeddb',
      });
    }
  }
}

/* --------------------------------------------------------------------------
   Chunk resolution
   -------------------------------------------------------------------------- */

function chunkPathFor(chunkId) {
  const manifest = state.manifest;
  if (manifest && Array.isArray(manifest.chunks)) {
    const found = manifest.chunks.find((c) => c && c.id === chunkId);
    if (found && found.path) {
      return `${DATA_BASE}/${String(found.path).replace(/^\.?\//, '')}`;
    }
  }
  return `${DATA_BASE}/chunks/${encodeURIComponent(chunkId)}.json`;
}

function chunkShaFor(chunkId) {
  const manifest = state.manifest;
  if (manifest && Array.isArray(manifest.chunks)) {
    const found = manifest.chunks.find((c) => c && c.id === chunkId);
    return found && found.sha256 ? found.sha256 : null;
  }
  return null;
}

/** Accepts either `{ id: record }` maps or arrays of records. */
function recordFromChunk(chunkData, id) {
  if (!chunkData) return null;
  if (Array.isArray(chunkData)) {
    return chunkData.find((r) => r && String(r.id) === String(id)) || null;
  }
  if (typeof chunkData === 'object') {
    if (Object.prototype.hasOwnProperty.call(chunkData, String(id))) {
      return chunkData[String(id)];
    }
    // Some builds key by term — fall back to a scan.
    for (const value of Object.values(chunkData)) {
      if (value && String(value.id) === String(id)) return value;
    }
  }
  return null;
}

async function loadChunk(chunkId, options = {}) {
  const cached = chunkMemory.get(chunkId);
  if (cached && !options.force) return cached;

  if (chunkInFlight.has(chunkId)) return chunkInFlight.get(chunkId);

  const promise = (async () => {
    // 1) IndexedDB
    if (!options.force) {
      try {
        const stored = await getChunk(chunkId);
        if (stored) {
          const entry = {
            chunkId,
            sha256: chunkShaFor(chunkId),
            data: stored,
            loadedAt: new Date().toISOString(),
            source: 'indexeddb',
          };
          chunkMemory.set(chunkId, entry);
          return entry;
        }
      } catch (_) {
        /* storage unavailable — fall through to the network */
      }
    }

    // 2) Network
    const url = chunkPathFor(chunkId);
    const data = await fetchJson(url, { cache: options.force ? 'no-store' : 'default' });

    const entry = {
      chunkId,
      sha256: chunkShaFor(chunkId),
      data,
      loadedAt: new Date().toISOString(),
      source: 'network',
    };
    chunkMemory.set(chunkId, entry);

    // 3) Persist for offline use
    try {
      await saveChunk(chunkId, data, entry.sha256);
    } catch (_) {
      /* quota or private mode — the memory cache still works */
    }

    return entry;
  })();

  chunkInFlight.set(chunkId, promise);
  try {
    return await promise;
  } finally {
    chunkInFlight.delete(chunkId);
  }
}

/**
 * Full word record for a single id (loads its chunk on demand).
 * @returns {Promise<object|null>}
 */
export async function getWordById(id) {
  const key = String(id);
  const entry = entryById.get(key);
  if (!entry) return null;

  const chunkId = entry.c || '(unknown)';
  try {
    const chunk = await loadChunk(chunkId);
    const record = recordFromChunk(chunk.data, key);
    if (!record) return null;
    return {
      ...entry,
      ...record,
      id: record.id ?? entry.i,
      term: record.term ?? entry.t,
      type: record.type ?? entry.y,
      expansion: record.expansion ?? entry.x ?? null,
      subjects: Array.isArray(record.subjects) ? record.subjects : entry.s,
      ataChapter: record.ataChapter ?? entry.a ?? '',
      topic: record.topic ?? entry.p ?? '',
      koMeaning: record.koMeaning ?? entry.k ?? '',
      tier: record.tier ?? entry.r ?? '',
      _chunkId: chunkId,
    };
  } catch (err) {
    state.errors.push(`chunk ${chunkId} 로드 실패: ${err.message}`);
    notify();
    return null;
  }
}

/**
 * Full word records for many ids — groups them by chunk so each chunk file is
 * fetched (or read from cache) only once.
 * @param {Array<string|number>} ids
 * @returns {Promise<Array<object>>} records in the order requested (missing ids skipped)
 */
export async function getWordsByIds(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(String);
  if (list.length === 0) return [];

  const byChunk = new Map();
  const resolved = new Map();

  for (const id of list) {
    const entry = entryById.get(id);
    if (!entry) continue;
    const chunkId = entry.c || '(unknown)';
    let bucket = byChunk.get(chunkId);
    if (!bucket) {
      bucket = [];
      byChunk.set(chunkId, bucket);
    }
    bucket.push(id);
  }

  const chunks = await Promise.all(
    [...byChunk.entries()].map(async ([chunkId, wordIds]) => {
      try {
        const chunk = await loadChunk(chunkId);
        const out = [];
        for (const id of wordIds) {
          const record = recordFromChunk(chunk.data, id);
          if (!record) continue;
          const entry = entryById.get(id);
          out.push({
            ...entry,
            ...record,
            id: record.id ?? id,
            term: record.term ?? entry?.t,
            type: record.type ?? entry?.y,
            expansion: record.expansion ?? entry?.x ?? null,
            subjects: Array.isArray(record.subjects) ? record.subjects : entry?.s,
            ataChapter: record.ataChapter ?? entry?.a ?? '',
            topic: record.topic ?? entry?.p ?? '',
            koMeaning: record.koMeaning ?? entry?.k ?? '',
            tier: record.tier ?? entry?.r ?? '',
            _chunkId: chunkId,
          });
        }
        return { chunkId, ok: true, records: out };
      } catch (err) {
        state.errors.push(`chunk ${chunkId} 로드 실패: ${err.message}`);
        return { chunkId, ok: false, error: err.message, records: [] };
      }
    })
  );

  for (const result of chunks) {
    for (const record of result.records) resolved.set(String(record.id), record);
  }

  const ordered = [];
  const seen = new Set();
  for (const id of list) {
    if (seen.has(id)) continue;
    const record = resolved.get(id);
    if (record) {
      seen.add(id);
      ordered.push(record);
    }
  }
  return ordered;
}

/* --------------------------------------------------------------------------
   Offline bulk download
   -------------------------------------------------------------------------- */

/**
 * Downloads and caches every chunk listed in the manifest.
 * @param {(progress:{loaded:number,total:number,percent:number,chunkId:string,ok:boolean,error?:string,state:string})=>void} [onProgress]
 * @param {{signal?:AbortSignal, force?:boolean}} [options]
 * @returns {Promise<{loaded:number,total:number,failed:Array,bytes:number}>}
 */
export async function downloadAllChunksForOffline(onProgress, options = {}) {
  const manifest = state.manifest;
  if (!manifest || !Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
    const err = new Error('manifest.json 에 청크 목록이 없습니다.');
    if (typeof onProgress === 'function') {
      onProgress({ state: 'error', loaded: 0, total: 0, percent: 0, error: err.message });
    }
    throw err;
  }

  const chunks = manifest.chunks;
  const total = chunks.length;
  let loaded = 0;
  let skipped = 0;
  const failed = [];

  const report = (payload) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(payload);
      } catch (_) {
        /* ignore a broken progress callback */
      }
    }
  };

  report({ state: 'started', loaded: 0, total, percent: 0 });

  const CONCURRENCY = Math.min(4, Math.max(1, total));
  let cursor = 0;

  const worker = async () => {
    while (cursor < total) {
      if (options.signal?.aborted) {
        report({ state: 'cancelled', loaded, total, percent: percent(loaded, total) });
        return;
      }
      const index = cursor++;
      const chunk = chunks[index];
      const chunkId = chunk?.id;
      if (!chunkId) {
        failed.push({ chunkId: '(unknown)', error: 'chunk id 없음' });
        report({
          state: 'progress',
          loaded,
          total,
          percent: percent(index + 1, total),
          chunkId: null,
          ok: false,
          error: 'chunk id 없음',
        });
        continue;
      }

      try {
        const already = chunkMemory.get(chunkId) && !options.force;
        if (already) {
          skipped++;
        } else {
          await loadChunk(chunkId, { force: options.force });
          loaded++;
        }
        report({
          state: 'progress',
          loaded: loaded + skipped,
          total,
          percent: percent(index + 1, total),
          chunkId,
          ok: true,
          cached: Boolean(already),
        });
      } catch (err) {
        failed.push({ chunkId, error: err.message });
        report({
          state: 'progress',
          loaded: loaded + skipped,
          total,
          percent: percent(index + 1, total),
          chunkId,
          ok: false,
          error: err.message,
        });
      }
    }
  };

  await Promise.all(
    Array.from({ length: CONCURRENCY }, worker)
  );

  const summary = {
    loaded,
    skipped,
    total,
    failed,
    bytes: 0,
    completedAt: new Date().toISOString(),
  };

  try {
    const version = manifest.version || null;
    if (version) await setSetting('cachedDataVersion', version);
  } catch (_) {
    /* optional */
  }

  report({ state: failed.length ? 'partial' : 'done', ...summary, percent: 100 });
  notify();
  return summary;
}

function percent(done, total) {
  if (!total) return 100;
  return Math.min(100, Math.round((done / total) * 100));
}

/** Which chunks are already cached (memory or IndexedDB). */
export async function getOfflineStatus() {
  const manifest = state.manifest;
  const chunks = manifest?.chunks || [];
  const stored = new Set();
  try {
    const map = await getAllChunks();
    for (const id of map.keys()) stored.add(String(id));
  } catch (_) {
    /* ignore */
  }
  const cached = [];
  const missing = [];
  for (const chunk of chunks) {
    const id = String(chunk?.id ?? '');
    if (chunkMemory.has(id) || stored.has(id)) cached.push(id);
    else missing.push(id);
  }
  return {
    total: chunks.length,
    cachedCount: cached.length,
    missingCount: missing.length,
    cached,
    missing,
    percent: chunks.length ? Math.round((cached.length / chunks.length) * 100) : 0,
    version: manifest?.version || null,
  };
}

/** Last remembered data version (used by the Settings view). */
export async function getCachedDataVersion() {
  try {
    return await getSetting('cachedDataVersion', null);
  } catch (_) {
    return null;
  }
}

/** Test/dev helper: drops every in-memory chunk. */
export function clearChunkCache() {
  chunkMemory.clear();
}